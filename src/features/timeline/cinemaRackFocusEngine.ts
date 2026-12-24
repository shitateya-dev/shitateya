export type SensorFormatId = "full_frame" | "super35" | "mft";

export type ApertureBladeShape = "circle" | "hex_6" | "oct_8" | "anamorphic_oval";

export type FocusEasing = "linear" | "ease_in_out" | "ease_out_expo" | "cubic_smooth";

export type CinemaRackFocusPresetId =
  | "portrait_rack_bg"
  | "telephoto_85_bokeh"
  | "anamorphic_oval"
  | "macro_pull"
  | "wide_pan_focus"
  | "thriller_snap_rack";

export interface SensorSpec {
  readonly id: SensorFormatId;
  readonly label: string;
  readonly shortLabel: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly cocMm: number;
}

export const SENSOR_SPECS: readonly SensorSpec[] = [
  {
    id: "full_frame",
    label: "フルサイズ (36×24mm)",
    shortLabel: "FF",
    widthMm: 36,
    heightMm: 24,
    cocMm: 0.03,
  },
  {
    id: "super35",
    label: "Super35 (24.89×18.66mm)",
    shortLabel: "S35",
    widthMm: 24.89,
    heightMm: 18.66,
    cocMm: 0.019,
  },
  {
    id: "mft",
    label: "マイクロフォーサーズ (17.3×13.0mm)",
    shortLabel: "MFT",
    widthMm: 17.3,
    heightMm: 13.0,
    cocMm: 0.015,
  },
] as const;

export const APERTURE_BLADE_OPTIONS: readonly {
  readonly id: ApertureBladeShape;
  readonly label: string;
  readonly sides: number;
}[] = [
  { id: "circle", label: "円形", sides: 0 },
  { id: "hex_6", label: "6角絞り", sides: 6 },
  { id: "oct_8", label: "8角絞り", sides: 8 },
  { id: "anamorphic_oval", label: "アナモルフィック楕円", sides: 0 },
] as const;

export const FOCUS_EASING_OPTIONS: readonly {
  readonly id: FocusEasing;
  readonly label: string;
}[] = [
  { id: "linear", label: "直線" },
  { id: "ease_in_out", label: "緩急" },
  { id: "ease_out_expo", label: "急速減速" },
  { id: "cubic_smooth", label: "3次滑らか" },
] as const;

export const MIN_FOCAL_LENGTH_MM = 14;
export const MAX_FOCAL_LENGTH_MM = 200;
export const MIN_F_STOP = 1.2;
export const MAX_F_STOP = 22;
export const MIN_ANAMORPHIC_SQUEEZE = 1.0;
export const MAX_ANAMORPHIC_SQUEEZE = 2.0;
export const MIN_CAT_EYE_PCT = 0;
export const MAX_CAT_EYE_PCT = 100;
export const MIN_FOCUS_BREATHING_PCT = 0;
export const MAX_FOCUS_BREATHING_PCT = 15;
export const MIN_DISTANCE_M = 0.25;
export const MAX_DISTANCE_M = 50.0;
export const MIN_PLAYHEAD_PCT = 0;
export const MAX_PLAYHEAD_PCT = 100;
export const MIN_CLIP_DURATION_SEC = 0.5;
export const MAX_CLIP_DURATION_SEC = 60.0;
export const DEFAULT_CLIP_DURATION_SEC = 4.0;
export const MAX_FOCUS_KEYFRAMES = 16;
export const MAX_KEYFRAME_LABEL_LENGTH = 64;

export const CSV_UTF8_BOM = "\uFEFF" as const;
export const CINEMA_RACK_FOCUS_PACK_SCHEMA = "shitateya.cinemaRackFocusPack.v1" as const;
export const CINEMA_RACK_FOCUS_PACK_VERSION = 1 as const;

export const MAX_PACK_JSON_BYTES = 1_048_576;
export const MAX_PACK_JSON_NODES = 10_000;
export const MAX_STORAGE_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_STORAGE_JSON_NODES = 100_000;
export const MAX_JSON_DEPTH = 16;

export const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "hasOwnProperty",
  "toString",
  "valueOf",
]);
export const QUARANTINE_MARKER_KEY = "__quarantined" as const;

const VALID_SENSORS: ReadonlySet<string> = new Set(SENSOR_SPECS.map((s) => s.id));
const VALID_BLADES: ReadonlySet<string> = new Set(APERTURE_BLADE_OPTIONS.map((b) => b.id));
const VALID_EASINGS: ReadonlySet<string> = new Set(FOCUS_EASING_OPTIONS.map((e) => e.id));

export interface FocusKeyframe {
  readonly id: string;
  readonly timePct: number;
  readonly focusDistanceM: number;
  readonly easing: FocusEasing;
  readonly label: string;
  readonly locked: boolean;
}

export interface CinemaRackFocusSettings {
  readonly sensor: SensorFormatId;
  readonly focalLengthMm: number;
  readonly fStop: number;
  readonly apertureBladeShape: ApertureBladeShape;
  readonly anamorphicSqueeze: number;
  readonly catEyeVignettePct: number;
  readonly focusBreathingPct: number;
  readonly subjectDistanceM: number;
  readonly playheadPct: number;
  readonly clipDurationSec: number;
  readonly keyframes: readonly FocusKeyframe[];
}

export interface CinemaRackFocusPreset {
  readonly id: CinemaRackFocusPresetId;
  readonly label: string;
  readonly description: string;
  readonly settings: CinemaRackFocusSettings;
}

export interface EvaluatedCinemaOptics {
  readonly sensorSpec: SensorSpec;
  readonly activeFocusDistanceM: number;
  readonly focusSpeedMps: number;
  readonly hyperfocalDistanceM: number;
  readonly nearPointM: number;
  readonly farPointM: number;
  readonly dofWidthM: number;
  readonly subjectCocMm: number;
  readonly isSubjectInFocus: boolean;
  readonly effectiveFocalLengthMm: number;
  readonly baseHorizontalFovDeg: number;
  readonly effectiveHorizontalFovDeg: number;
  readonly fovChangePct: number;
  readonly bokehAspectRatio: number;
  readonly catEyeCompression: number;
  readonly activeSegmentIndex: number;
}

export interface JsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined?: boolean;
}

export const PACK_JSON_LIMITS: JsonScanLimits = {
  maxBytes: MAX_PACK_JSON_BYTES,
  maxNodes: MAX_PACK_JSON_NODES,
  maxDepth: MAX_JSON_DEPTH,
  rejectQuarantined: true,
};

export const STORAGE_JSON_LIMITS: JsonScanLimits = {
  maxBytes: MAX_STORAGE_JSON_BYTES,
  maxNodes: MAX_STORAGE_JSON_NODES,
  maxDepth: MAX_JSON_DEPTH,
  rejectQuarantined: true,
};

export const CINEMA_RACK_FOCUS_PRESETS: readonly CinemaRackFocusPreset[] = [
  {
    id: "portrait_rack_bg",
    label: "人物→背景送り",
    description: "50mm f/1.8・1.2mから8.0mへ滑らかにピントを移す定番演出",
    settings: {
      sensor: "full_frame",
      focalLengthMm: 50,
      fStop: 1.8,
      apertureBladeShape: "circle",
      anamorphicSqueeze: 1.0,
      catEyeVignettePct: 18,
      focusBreathingPct: 3,
      subjectDistanceM: 1.2,
      playheadPct: 0,
      clipDurationSec: 4.0,
      keyframes: [
        {
          id: "kf-portrait-1",
          timePct: 0,
          focusDistanceM: 1.2,
          easing: "ease_in_out",
          label: "人物",
          locked: false,
        },
        {
          id: "kf-portrait-2",
          timePct: 100,
          focusDistanceM: 8.0,
          easing: "linear",
          label: "背景",
          locked: false,
        },
      ],
    },
  },
  {
    id: "telephoto_85_bokeh",
    label: "85mm大口径ポートレート",
    description: "85mm f/1.4・浅い被写界深度と8角絞り・口径食で主役を浮かせる",
    settings: {
      sensor: "full_frame",
      focalLengthMm: 85,
      fStop: 1.4,
      apertureBladeShape: "oct_8",
      anamorphicSqueeze: 1.0,
      catEyeVignettePct: 35,
      focusBreathingPct: 4,
      subjectDistanceM: 1.5,
      playheadPct: 0,
      clipDurationSec: 4.0,
      keyframes: [
        {
          id: "kf-85-1",
          timePct: 0,
          focusDistanceM: 1.5,
          easing: "cubic_smooth",
          label: "主役瞳",
          locked: false,
        },
      ],
    },
  },
  {
    id: "anamorphic_oval",
    label: "アナモルフィック楕円ボケ",
    description: "50mm f/2.0・スクイーズ2.0倍の縦長楕円ボケと強いキャッツアイ",
    settings: {
      sensor: "super35",
      focalLengthMm: 50,
      fStop: 2.0,
      apertureBladeShape: "anamorphic_oval",
      anamorphicSqueeze: 2.0,
      catEyeVignettePct: 55,
      focusBreathingPct: 6,
      subjectDistanceM: 1.8,
      playheadPct: 25,
      clipDurationSec: 5.0,
      keyframes: [
        {
          id: "kf-ana-1",
          timePct: 0,
          focusDistanceM: 1.8,
          easing: "cubic_smooth",
          label: "手前俳優",
          locked: false,
        },
        {
          id: "kf-ana-2",
          timePct: 100,
          focusDistanceM: 6.5,
          easing: "linear",
          label: "街灯背景",
          locked: false,
        },
      ],
    },
  },
  {
    id: "macro_pull",
    label: "マクロ接写送り",
    description: "100mm f/2.8・0.35mから1.2mへの繊細な接写フォーカス送り",
    settings: {
      sensor: "full_frame",
      focalLengthMm: 100,
      fStop: 2.8,
      apertureBladeShape: "hex_6",
      anamorphicSqueeze: 1.0,
      catEyeVignettePct: 22,
      focusBreathingPct: 10,
      subjectDistanceM: 0.35,
      playheadPct: 0,
      clipDurationSec: 5.0,
      keyframes: [
        {
          id: "kf-macro-1",
          timePct: 0,
          focusDistanceM: 0.35,
          easing: "ease_in_out",
          label: "手前水滴",
          locked: false,
        },
        {
          id: "kf-macro-2",
          timePct: 100,
          focusDistanceM: 1.2,
          easing: "linear",
          label: "奥の輪郭",
          locked: false,
        },
      ],
    },
  },
  {
    id: "wide_pan_focus",
    label: "広角パンフォーカス",
    description: "24mm f/8.0・過焦点距離付近で手前から無限遠まで鋭く収める",
    settings: {
      sensor: "full_frame",
      focalLengthMm: 24,
      fStop: 8.0,
      apertureBladeShape: "hex_6",
      anamorphicSqueeze: 1.0,
      catEyeVignettePct: 5,
      focusBreathingPct: 1,
      subjectDistanceM: 3.0,
      playheadPct: 0,
      clipDurationSec: 4.0,
      keyframes: [
        {
          id: "kf-wide-1",
          timePct: 0,
          focusDistanceM: 2.45,
          easing: "linear",
          label: "過焦点付近",
          locked: false,
        },
      ],
    },
  },
  {
    id: "thriller_snap_rack",
    label: "緊張の急速送り",
    description: "35mm f/1.4・急速減速イージングで一瞬にして視線を誘導する",
    settings: {
      sensor: "super35",
      focalLengthMm: 35,
      fStop: 1.4,
      apertureBladeShape: "oct_8",
      anamorphicSqueeze: 1.0,
      catEyeVignettePct: 40,
      focusBreathingPct: 5,
      subjectDistanceM: 0.8,
      playheadPct: 15,
      clipDurationSec: 2.0,
      keyframes: [
        {
          id: "kf-thriller-1",
          timePct: 0,
          focusDistanceM: 0.8,
          easing: "ease_out_expo",
          label: "手元の鍵",
          locked: false,
        },
        {
          id: "kf-thriller-2",
          timePct: 100,
          focusDistanceM: 12.0,
          easing: "linear",
          label: "扉の影",
          locked: false,
        },
      ],
    },
  },
] as const;

export function normalizeZero(value: number): number {
  return Object.is(value, -0) || value === 0 ? 0 : value;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  if (value < min) return normalizeZero(min);
  if (value > max) return normalizeZero(max);
  return normalizeZero(value);
}

export function roundFinite(value: number, digits = 3): number {
  if (!Number.isFinite(value)) return value;
  const scale = 10 ** digits;
  return normalizeZero(Math.round(value * scale) / scale);
}

export function getSensorSpec(id: SensorFormatId): SensorSpec {
  return SENSOR_SPECS.find((s) => s.id === id) ?? SENSOR_SPECS[0];
}

export function getApertureBladeLabel(shape: ApertureBladeShape): string {
  return APERTURE_BLADE_OPTIONS.find((b) => b.id === shape)?.label ?? "円形";
}

export function getFocusEasingLabel(easing: FocusEasing): string {
  return FOCUS_EASING_OPTIONS.find((e) => e.id === easing)?.label ?? "直線";
}

export function cloneCinemaRackFocusSettings(
  settings: CinemaRackFocusSettings,
): CinemaRackFocusSettings {
  return {
    sensor: settings.sensor,
    focalLengthMm: normalizeZero(settings.focalLengthMm),
    fStop: normalizeZero(settings.fStop),
    apertureBladeShape: settings.apertureBladeShape,
    anamorphicSqueeze: normalizeZero(settings.anamorphicSqueeze),
    catEyeVignettePct: normalizeZero(settings.catEyeVignettePct),
    focusBreathingPct: normalizeZero(settings.focusBreathingPct),
    subjectDistanceM: normalizeZero(settings.subjectDistanceM),
    playheadPct: normalizeZero(settings.playheadPct),
    clipDurationSec: normalizeZero(settings.clipDurationSec),
    keyframes: settings.keyframes.map((kf) => ({
      id: kf.id,
      timePct: normalizeZero(kf.timePct),
      focusDistanceM: normalizeZero(kf.focusDistanceM),
      easing: kf.easing,
      label: kf.label,
      locked: Boolean(kf.locked),
    })),
  };
}

export function createDefaultCinemaRackFocusSettings(): CinemaRackFocusSettings {
  return cloneCinemaRackFocusSettings(CINEMA_RACK_FOCUS_PRESETS[0].settings);
}

export function getCinemaRackFocusPreset(presetId: CinemaRackFocusPresetId): CinemaRackFocusPreset {
  return CINEMA_RACK_FOCUS_PRESETS.find((p) => p.id === presetId) ?? CINEMA_RACK_FOCUS_PRESETS[0];
}

export function areCinemaRackFocusSettingsEqual(
  a: CinemaRackFocusSettings,
  b: CinemaRackFocusSettings,
): boolean {
  if (
    a.sensor !== b.sensor ||
    a.focalLengthMm !== b.focalLengthMm ||
    a.fStop !== b.fStop ||
    a.apertureBladeShape !== b.apertureBladeShape ||
    a.anamorphicSqueeze !== b.anamorphicSqueeze ||
    a.catEyeVignettePct !== b.catEyeVignettePct ||
    a.focusBreathingPct !== b.focusBreathingPct ||
    a.subjectDistanceM !== b.subjectDistanceM ||
    a.playheadPct !== b.playheadPct ||
    a.clipDurationSec !== b.clipDurationSec ||
    a.keyframes.length !== b.keyframes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.keyframes.length; i += 1) {
    const ka = a.keyframes[i];
    const kb = b.keyframes[i];
    if (
      ka.id !== kb.id ||
      ka.timePct !== kb.timePct ||
      ka.focusDistanceM !== kb.focusDistanceM ||
      ka.easing !== kb.easing ||
      ka.label !== kb.label ||
      ka.locked !== kb.locked
    ) {
      return false;
    }
  }
  return true;
}

export function hasControlOrInvalidChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

export function hasLoneSurrogate(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : -1;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function validateKeyframeLabel(
  raw: string,
):
  | { readonly ok: true; readonly label: string }
  | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: "キーフレームのラベルは文字列である必要があります。" };
  }
  // Check control chars and lone surrogates BEFORE trim().
  if (hasControlOrInvalidChar(raw)) {
    return { ok: false, message: "ラベルに制御文字・改行・BOM は使用できません。" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, message: "ラベルに孤立したサロゲート文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (Array.from(trimmed).length > MAX_KEYFRAME_LABEL_LENGTH) {
    return {
      ok: false,
      message: `ラベルは ${MAX_KEYFRAME_LABEL_LENGTH} 文字以内で入力してください。`,
    };
  }
  return { ok: true, label: trimmed };
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

// ============================================================================
// Thin-Lens Optical Math & Focus Easing Interpolation
// ============================================================================

const EXPO_NORM = 1 - 2 ** -10;

export function evaluateFocusEasing(
  easing: FocusEasing,
  uRaw: number,
): {
  readonly value: number;
  readonly derivative: number;
} {
  const u = clampFinite(uRaw, 0, 1, 0);
  switch (easing) {
    case "linear":
      return { value: u, derivative: 1 };
    case "ease_in_out":
      return {
        value: normalizeZero(0.5 - 0.5 * Math.cos(Math.PI * u)),
        derivative: normalizeZero(0.5 * Math.PI * Math.sin(Math.PI * u)),
      };
    case "ease_out_expo": {
      if (u <= 0) return { value: 0, derivative: normalizeZero((10 * Math.LN2) / EXPO_NORM) };
      if (u >= 1) return { value: 1, derivative: 0 };
      const decay = 2 ** (-10 * u);
      return {
        value: normalizeZero((1 - decay) / EXPO_NORM),
        derivative: normalizeZero((10 * Math.LN2 * decay) / EXPO_NORM),
      };
    }
    case "cubic_smooth":
      return {
        value: normalizeZero(u * u * (3 - 2 * u)),
        derivative: normalizeZero(6 * u * (1 - u)),
      };
  }
}

export function interpolateFocusAtPlayhead(
  keyframes: readonly FocusKeyframe[],
  playheadPct: number,
  clipDurationSec: number,
  fallbackDistanceM: number,
): {
  readonly focusDistanceM: number;
  readonly focusSpeedMps: number;
  readonly activeSegmentIndex: number;
} {
  const safePlayhead = clampFinite(playheadPct, MIN_PLAYHEAD_PCT, MAX_PLAYHEAD_PCT, 0);
  const safeDuration = clampFinite(
    clipDurationSec,
    MIN_CLIP_DURATION_SEC,
    MAX_CLIP_DURATION_SEC,
    DEFAULT_CLIP_DURATION_SEC,
  );
  const safeFallback = clampFinite(fallbackDistanceM, MIN_DISTANCE_M, MAX_DISTANCE_M, 1.2);

  if (keyframes.length === 0) {
    return { focusDistanceM: safeFallback, focusSpeedMps: 0, activeSegmentIndex: -1 };
  }
  if (keyframes.length === 1) {
    return {
      focusDistanceM: clampFinite(
        keyframes[0].focusDistanceM,
        MIN_DISTANCE_M,
        MAX_DISTANCE_M,
        safeFallback,
      ),
      focusSpeedMps: 0,
      activeSegmentIndex: 0,
    };
  }

  const first = keyframes[0];
  const last = keyframes[keyframes.length - 1];
  if (safePlayhead <= first.timePct) {
    return {
      focusDistanceM: clampFinite(
        first.focusDistanceM,
        MIN_DISTANCE_M,
        MAX_DISTANCE_M,
        safeFallback,
      ),
      focusSpeedMps: 0,
      activeSegmentIndex: 0,
    };
  }
  if (safePlayhead >= last.timePct) {
    return {
      focusDistanceM: clampFinite(
        last.focusDistanceM,
        MIN_DISTANCE_M,
        MAX_DISTANCE_M,
        safeFallback,
      ),
      focusSpeedMps: 0,
      activeSegmentIndex: keyframes.length - 1,
    };
  }

  for (let i = 0; i < keyframes.length - 1; i += 1) {
    const k0 = keyframes[i];
    const k1 = keyframes[i + 1];
    if (safePlayhead >= k0.timePct && safePlayhead <= k1.timePct) {
      const spanPct = k1.timePct - k0.timePct;
      if (spanPct <= 0) {
        return {
          focusDistanceM: clampFinite(
            k0.focusDistanceM,
            MIN_DISTANCE_M,
            MAX_DISTANCE_M,
            safeFallback,
          ),
          focusSpeedMps: 0,
          activeSegmentIndex: i,
        };
      }
      const u = (safePlayhead - k0.timePct) / spanPct;
      const eased = evaluateFocusEasing(k0.easing, u);
      const d0 = clampFinite(k0.focusDistanceM, MIN_DISTANCE_M, MAX_DISTANCE_M, safeFallback);
      const d1 = clampFinite(k1.focusDistanceM, MIN_DISTANCE_M, MAX_DISTANCE_M, safeFallback);
      const distanceM = clampFinite(
        d0 + (d1 - d0) * eased.value,
        MIN_DISTANCE_M,
        MAX_DISTANCE_M,
        safeFallback,
      );
      const dtSec = (spanPct / 100) * safeDuration;
      const speedMps =
        dtSec > 0 && Number.isFinite(dtSec)
          ? normalizeZero(((d1 - d0) * eased.derivative) / dtSec)
          : 0;
      return {
        focusDistanceM: distanceM,
        focusSpeedMps: Number.isFinite(speedMps) ? speedMps : 0,
        activeSegmentIndex: i,
      };
    }
  }

  return {
    focusDistanceM: clampFinite(last.focusDistanceM, MIN_DISTANCE_M, MAX_DISTANCE_M, safeFallback),
    focusSpeedMps: 0,
    activeSegmentIndex: keyframes.length - 1,
  };
}

export function computeCircleOfConfusionMm(params: {
  readonly focalLengthMm: number;
  readonly fStop: number;
  readonly focusDistanceM: number;
  readonly subjectDistanceM: number;
}): number {
  const f = clampFinite(params.focalLengthMm, MIN_FOCAL_LENGTH_MM, MAX_FOCAL_LENGTH_MM, 50);
  const n = clampFinite(params.fStop, MIN_F_STOP, MAX_F_STOP, 1.8);
  const sM = clampFinite(params.focusDistanceM, MIN_DISTANCE_M, MAX_DISTANCE_M, 1.2);
  const dM = params.subjectDistanceM;
  if (!Number.isFinite(dM) || dM <= 0) return 0;
  const sMm = sM * 1000;
  const dMm = dM * 1000;
  if (Math.abs(dMm - sMm) < 1e-9) return 0;
  const sMinusF = Math.max(sMm - f, 0.001);
  const coc = ((f * f) / (n * sMinusF)) * (Math.abs(dMm - sMm) / dMm);
  return Number.isFinite(coc) ? normalizeZero(coc) : 0;
}

export function evaluateCinemaOptics(settings: CinemaRackFocusSettings): EvaluatedCinemaOptics {
  const sensorSpec = getSensorSpec(settings.sensor);
  const f = clampFinite(settings.focalLengthMm, MIN_FOCAL_LENGTH_MM, MAX_FOCAL_LENGTH_MM, 50);
  const n = clampFinite(settings.fStop, MIN_F_STOP, MAX_F_STOP, 1.8);
  const squeeze = clampFinite(
    settings.anamorphicSqueeze,
    MIN_ANAMORPHIC_SQUEEZE,
    MAX_ANAMORPHIC_SQUEEZE,
    1.0,
  );
  const catEyePct = clampFinite(settings.catEyeVignettePct, MIN_CAT_EYE_PCT, MAX_CAT_EYE_PCT, 0);
  const breathingPct = clampFinite(
    settings.focusBreathingPct,
    MIN_FOCUS_BREATHING_PCT,
    MAX_FOCUS_BREATHING_PCT,
    0,
  );
  const subjectM = clampFinite(settings.subjectDistanceM, MIN_DISTANCE_M, MAX_DISTANCE_M, 1.2);

  const interp = interpolateFocusAtPlayhead(
    settings.keyframes,
    settings.playheadPct,
    settings.clipDurationSec,
    subjectM,
  );
  const sM = interp.focusDistanceM;
  const sMm = sM * 1000;
  const c = sensorSpec.cocMm;

  // Exact thin-lens formulas in mm, then converted to m for distance outputs.
  const hyperfocalMm = (f * f) / (n * c) + f;
  const sMinusF = Math.max(sMm - f, 0.001);
  const nearMm = (hyperfocalMm * sMm) / (hyperfocalMm + sMinusF);
  const farMm =
    sMm < hyperfocalMm ? (hyperfocalMm * sMm) / Math.max(hyperfocalMm - sMinusF, 1e-6) : Infinity;

  const hyperfocalDistanceM = normalizeZero(hyperfocalMm / 1000);
  const nearPointM = normalizeZero(Math.max(0, nearMm / 1000));
  const farPointM = Number.isFinite(farMm) ? normalizeZero(farMm / 1000) : Infinity;
  const dofWidthM = Number.isFinite(farPointM)
    ? normalizeZero(Math.max(0, farPointM - nearPointM))
    : Infinity;

  const subjectCocMm = computeCircleOfConfusionMm({
    focalLengthMm: f,
    fStop: n,
    focusDistanceM: sM,
    subjectDistanceM: subjectM,
  });

  // Breathing: 0% when breathingPct===0 or at far end (50m), monotonically negative down to -breathingPct% at 0.25m.
  const invSpan = 1 / MIN_DISTANCE_M - 1 / MAX_DISTANCE_M;
  const closeRatio = clampFinite((1 / sM - 1 / MAX_DISTANCE_M) / invSpan, 0, 1, 0);
  const fovChangePct = breathingPct === 0 ? 0 : normalizeZero(-breathingPct * closeRatio);
  const effectiveFocalLengthMm = normalizeZero(f * (1 + (breathingPct / 100) * closeRatio));
  const baseHorizontalFovDeg = normalizeZero(
    2 * Math.atan((sensorSpec.widthMm * squeeze) / (2 * f)) * (180 / Math.PI),
  );
  const effectiveHorizontalFovDeg = normalizeZero(
    2 * Math.atan((sensorSpec.widthMm * squeeze) / (2 * effectiveFocalLengthMm)) * (180 / Math.PI),
  );

  const bokehAspectRatio =
    settings.apertureBladeShape === "anamorphic_oval"
      ? normalizeZero(Math.max(1.35, squeeze))
      : squeeze > 1.05
        ? squeeze
        : 1.0;

  return {
    sensorSpec,
    activeFocusDistanceM: sM,
    focusSpeedMps: interp.focusSpeedMps,
    hyperfocalDistanceM,
    nearPointM,
    farPointM,
    dofWidthM,
    subjectCocMm,
    isSubjectInFocus: subjectCocMm <= c + 1e-6,
    effectiveFocalLengthMm,
    baseHorizontalFovDeg,
    effectiveHorizontalFovDeg,
    fovChangePct,
    bokehAspectRatio,
    catEyeCompression: normalizeZero(1 - (catEyePct / 100) * 0.58),
    activeSegmentIndex: interp.activeSegmentIndex,
  };
}

export function formatDistanceM(value: number, digits = 2): string {
  if (value === Infinity) return "∞";
  if (!Number.isFinite(value) || value < 0) return "—";
  return `${normalizeZero(value).toFixed(digits)} m`;
}

export function formatOpticalNumber(value: number, digits = 2): string {
  if (value === Infinity) return "∞";
  if (!Number.isFinite(value)) return "—";
  return normalizeZero(value).toFixed(digits);
}

// ============================================================================
// Keyframe CRUD with Strict Ascending Time Constraint
// ============================================================================

export function addFocusKeyframe(
  existing: readonly FocusKeyframe[],
  candidate: Omit<FocusKeyframe, "id"> & { readonly id?: string },
):
  | { readonly ok: true; readonly keyframes: readonly FocusKeyframe[]; readonly addedId: string }
  | { readonly ok: false; readonly message: string } {
  if (existing.length >= MAX_FOCUS_KEYFRAMES) {
    return {
      ok: false,
      message: `キーフレームは最大 ${MAX_FOCUS_KEYFRAMES} 点までです。`,
    };
  }
  const timePct = candidate.timePct;
  const distM = candidate.focusDistanceM;
  if (!Number.isFinite(timePct) || timePct < MIN_PLAYHEAD_PCT || timePct > MAX_PLAYHEAD_PCT) {
    return { ok: false, message: "時刻は 0〜100% の範囲で指定してください。" };
  }
  if (!Number.isFinite(distM) || distM < MIN_DISTANCE_M || distM > MAX_DISTANCE_M) {
    return {
      ok: false,
      message: `ピント距離は ${MIN_DISTANCE_M}〜${MAX_DISTANCE_M}m の範囲で指定してください。`,
    };
  }
  if (!VALID_EASINGS.has(candidate.easing)) {
    return { ok: false, message: "イージング方式が不正です。" };
  }
  const labelRes = validateKeyframeLabel(candidate.label);
  if (!labelRes.ok) return labelRes;

  const normTime = roundFinite(timePct, 2);
  if (existing.some((kf) => Math.abs(kf.timePct - normTime) < 1e-6)) {
    return {
      ok: false,
      message: `時刻 ${normTime.toFixed(1)}% は既に登録されています。別の時刻を指定してください。`,
    };
  }
  const id =
    candidate.id &&
    candidate.id.trim().length > 0 &&
    !hasControlOrInvalidChar(candidate.id) &&
    !hasLoneSurrogate(candidate.id) &&
    !existing.some((kf) => kf.id === candidate.id)
      ? candidate.id.trim()
      : `kf-${Math.round(normTime * 100)}-${existing.length + 1}`;
  const uniqueId = existing.some((kf) => kf.id === id) ? `${id}-${Date.now()}` : id;
  const nextItem: FocusKeyframe = {
    id: uniqueId,
    timePct: normTime,
    focusDistanceM: roundFinite(distM, 2),
    easing: candidate.easing,
    label: labelRes.label,
    locked: Boolean(candidate.locked),
  };
  const next = [...existing, nextItem].sort((a, b) => a.timePct - b.timePct);
  return { ok: true, keyframes: next, addedId: uniqueId };
}

export function updateFocusKeyframe(
  existing: readonly FocusKeyframe[],
  id: string,
  patch: Partial<Pick<FocusKeyframe, "timePct" | "focusDistanceM" | "easing" | "label" | "locked">>,
):
  | { readonly ok: true; readonly keyframes: readonly FocusKeyframe[] }
  | { readonly ok: false; readonly message: string } {
  const target = existing.find((kf) => kf.id === id);
  if (!target) {
    return { ok: false, message: "対象のキーフレームが見つかりません。" };
  }
  // Allow toggling lock off/on; block other edits when locked.
  const editsOther =
    patch.timePct !== undefined ||
    patch.focusDistanceM !== undefined ||
    patch.easing !== undefined ||
    patch.label !== undefined;
  if (target.locked && editsOther) {
    return {
      ok: false,
      message: "ロック中のキーフレームは編集できません。先にロックを解除してください。",
    };
  }

  let nextTime = target.timePct;
  if (patch.timePct !== undefined) {
    if (
      !Number.isFinite(patch.timePct) ||
      patch.timePct < MIN_PLAYHEAD_PCT ||
      patch.timePct > MAX_PLAYHEAD_PCT
    ) {
      return { ok: false, message: "時刻は 0〜100% の範囲で指定してください。" };
    }
    nextTime = roundFinite(patch.timePct, 2);
    if (existing.some((kf) => kf.id !== id && Math.abs(kf.timePct - nextTime) < 1e-6)) {
      return {
        ok: false,
        message: `時刻 ${nextTime.toFixed(1)}% は他のキーフレームと重複しています。`,
      };
    }
  }

  let nextDist = target.focusDistanceM;
  if (patch.focusDistanceM !== undefined) {
    if (
      !Number.isFinite(patch.focusDistanceM) ||
      patch.focusDistanceM < MIN_DISTANCE_M ||
      patch.focusDistanceM > MAX_DISTANCE_M
    ) {
      return {
        ok: false,
        message: `ピント距離は ${MIN_DISTANCE_M}〜${MAX_DISTANCE_M}m の範囲で指定してください。`,
      };
    }
    nextDist = roundFinite(patch.focusDistanceM, 2);
  }

  let nextEasing = target.easing;
  if (patch.easing !== undefined) {
    if (!VALID_EASINGS.has(patch.easing)) {
      return { ok: false, message: "イージング方式が不正です。" };
    }
    nextEasing = patch.easing;
  }

  let nextLabel = target.label;
  if (patch.label !== undefined) {
    const labelRes = validateKeyframeLabel(patch.label);
    if (!labelRes.ok) return labelRes;
    nextLabel = labelRes.label;
  }

  const nextLocked = patch.locked !== undefined ? Boolean(patch.locked) : target.locked;
  const updated = existing
    .map((kf) =>
      kf.id === id
        ? {
            id: kf.id,
            timePct: nextTime,
            focusDistanceM: nextDist,
            easing: nextEasing,
            label: nextLabel,
            locked: nextLocked,
          }
        : kf,
    )
    .sort((a, b) => a.timePct - b.timePct);

  return { ok: true, keyframes: updated };
}

export function deleteFocusKeyframe(
  existing: readonly FocusKeyframe[],
  id: string,
):
  | { readonly ok: true; readonly keyframes: readonly FocusKeyframe[] }
  | { readonly ok: false; readonly message: string } {
  const target = existing.find((kf) => kf.id === id);
  if (!target) {
    return { ok: false, message: "対象のキーフレームが見つかりません。" };
  }
  if (target.locked) {
    return {
      ok: false,
      message: "ロック中のキーフレームは削除できません。先にロックを解除してください。",
    };
  }
  return { ok: true, keyframes: existing.filter((kf) => kf.id !== id) };
}

// ============================================================================
// Strict Pre-JSON.parse Lexer/Parser Scanner (RFC 8259 + Security Invariants)
// ============================================================================

interface ScannerState {
  readonly src: string;
  pos: number;
  nodes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined: boolean;
}

function skipWs(st: ScannerState): void {
  while (st.pos < st.src.length) {
    const ch = st.src.charCodeAt(st.pos);
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      st.pos += 1;
    } else {
      break;
    }
  }
}

function hasInvalidJsonControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

function parseHex4(
  st: ScannerState,
): { readonly ok: true; readonly code: number } | { readonly ok: false; readonly message: string } {
  if (st.pos + 4 > st.src.length) {
    return { ok: false, message: "JSON の Unicode エスケープが途中で切れています。" };
  }
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const c = st.src.charCodeAt(st.pos + i);
    let digit: number;
    if (c >= 0x30 && c <= 0x39) digit = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) digit = c - 0x41 + 10;
    else if (c >= 0x61 && c <= 0x66) digit = c - 0x61 + 10;
    else return { ok: false, message: "JSON の Unicode エスケープに不正な文字が含まれています。" };
    value = (value << 4) | digit;
  }
  st.pos += 4;
  return { ok: true, code: value };
}

function readJsonString(
  st: ScannerState,
  isKey: boolean,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string } {
  if (st.src.charCodeAt(st.pos) !== 0x22) {
    return { ok: false, message: "JSON 文字列の開始引用符がありません。" };
  }
  st.pos += 1;
  let out = "";
  while (st.pos < st.src.length) {
    const code = st.src.charCodeAt(st.pos);
    if (code === 0x22) {
      st.pos += 1;
      if (isKey) {
        if (hasControlOrInvalidChar(out)) {
          return { ok: false, message: "JSON のキー名に制御文字・BOM は使用できません。" };
        }
        if (FORBIDDEN_JSON_KEYS.has(out)) {
          return { ok: false, message: "JSON に安全でないキー名が含まれています。" };
        }
        if (st.rejectQuarantined && out === QUARANTINE_MARKER_KEY) {
          return { ok: false, message: "隔離マーカーを含むデータは読み込めません。" };
        }
      }
      return { ok: true, value: out };
    }
    if (code === 0x5c) {
      st.pos += 1;
      if (st.pos >= st.src.length) {
        return { ok: false, message: "JSON のエスケープシーケンスが途中で切れています。" };
      }
      const esc = st.src.charCodeAt(st.pos);
      st.pos += 1;
      switch (esc) {
        case 0x22:
          out += '"';
          break;
        case 0x5c:
          out += "\\";
          break;
        case 0x2f:
          out += "/";
          break;
        case 0x62:
        case 0x66:
        case 0x6e:
        case 0x72:
        case 0x74:
          if (isKey) {
            return {
              ok: false,
              message: "JSON オブジェクトのキーに短縮制御エスケープは使用できません。",
            };
          }
          if (esc === 0x62) out += "\b";
          else if (esc === 0x66) out += "\f";
          else if (esc === 0x6e) out += "\n";
          else if (esc === 0x72) out += "\r";
          else out += "\t";
          break;
        case 0x75: {
          const h1 = parseHex4(st);
          if (!h1.ok) return h1;
          if (h1.code >= 0xd800 && h1.code <= 0xdbff) {
            if (st.src.charCodeAt(st.pos) !== 0x5c || st.src.charCodeAt(st.pos + 1) !== 0x75) {
              return { ok: false, message: "JSON に孤立した上位サロゲートが含まれています。" };
            }
            st.pos += 2;
            const h2 = parseHex4(st);
            if (!h2.ok) return h2;
            if (h2.code < 0xdc00 || h2.code > 0xdfff) {
              return { ok: false, message: "JSON に不正なサロゲートペアが含まれています。" };
            }
            out += String.fromCharCode(h1.code, h2.code);
          } else if (h1.code >= 0xdc00 && h1.code <= 0xdfff) {
            return { ok: false, message: "JSON に孤立した下位サロゲートが含まれています。" };
          } else if (
            h1.code <= 0x1f ||
            h1.code === 0x7f ||
            (h1.code >= 0x80 && h1.code <= 0x9f) ||
            h1.code === 0xfeff
          ) {
            return { ok: false, message: "JSON 文字列に制御文字・BOM が含まれています。" };
          } else {
            out += String.fromCharCode(h1.code);
          }
          break;
        }
        default:
          return { ok: false, message: "JSON に不正なエスケープ文字が含まれています。" };
      }
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0xfeff) {
      return { ok: false, message: "JSON 文字列に未エスケープの制御文字・BOM が含まれています。" };
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      if (st.pos + 1 >= st.src.length) {
        return { ok: false, message: "JSON に孤立した上位サロゲートが含まれています。" };
      }
      const next = st.src.charCodeAt(st.pos + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return { ok: false, message: "JSON に孤立した上位サロゲートが含まれています。" };
      }
      out += st.src[st.pos] + st.src[st.pos + 1];
      st.pos += 2;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return { ok: false, message: "JSON に孤立した下位サロゲートが含まれています。" };
    }
    out += st.src[st.pos];
    st.pos += 1;
  }
  return { ok: false, message: "JSON 文字列が閉じられていません。" };
}

function readJsonNumber(
  st: ScannerState,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  const start = st.pos;
  if (st.src[st.pos] === "-") st.pos += 1;
  if (st.pos >= st.src.length) {
    return { ok: false, message: "JSON の数値が不正です。" };
  }
  if (st.src[st.pos] === "0") {
    st.pos += 1;
    const next = st.src[st.pos];
    if (next !== undefined && next >= "0" && next <= "9") {
      return { ok: false, message: "JSON の数値に先頭ゼロは使用できません。" };
    }
  } else if (st.src[st.pos] >= "1" && st.src[st.pos] <= "9") {
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
  } else {
    return { ok: false, message: "JSON の数値形式が不正です。" };
  }
  if (st.src[st.pos] === ".") {
    st.pos += 1;
    const fracStart = st.pos;
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
    if (st.pos === fracStart) {
      return { ok: false, message: "JSON の小数部が不正です。" };
    }
  }
  if (st.src[st.pos] === "e" || st.src[st.pos] === "E") {
    st.pos += 1;
    if (st.src[st.pos] === "+" || st.src[st.pos] === "-") st.pos += 1;
    const expStart = st.pos;
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
    if (st.pos === expStart) {
      return { ok: false, message: "JSON の指数部が不正です。" };
    }
  }
  const value = Number(st.src.slice(start, st.pos));
  if (!Number.isFinite(value)) {
    return { ok: false, message: "JSON 内に非有限の数値が含まれています。" };
  }
  return { ok: true, value: normalizeZero(value) };
}

type ParserFrame =
  | {
      readonly kind: "object";
      readonly obj: Record<string, unknown>;
      readonly seenKeys: Set<string>;
      expect: "first_key_or_end" | "key" | "value" | "comma_or_end";
      pendingKey: string;
    }
  | {
      readonly kind: "array";
      readonly arr: unknown[];
      expect: "first_value_or_end" | "value" | "comma_or_end";
    };

export function scanStrictJsonText(
  rawJson: string,
  limits: JsonScanLimits,
):
  | { readonly ok: true; readonly value: unknown; readonly nodes: number }
  | { readonly ok: false; readonly message: string } {
  if (typeof rawJson !== "string") {
    return { ok: false, message: "JSON データが文字列ではありません。" };
  }
  // Check UTF-8 byte boundary BEFORE BOM removal/trim.
  if (utf8ByteLength(rawJson) > limits.maxBytes) {
    const label = limits.maxBytes === MAX_PACK_JSON_BYTES ? "1 MiB" : "4 MiB";
    return { ok: false, message: `JSON データが上限サイズ（${label}）を超えています。` };
  }
  if (rawJson.length === 0 || rawJson.trim().length === 0) {
    return { ok: false, message: "JSON データが空です。" };
  }
  if (hasInvalidJsonControlChars(rawJson)) {
    return { ok: false, message: "JSON に使用できない制御文字または BOM が含まれています。" };
  }
  if (hasLoneSurrogate(rawJson)) {
    return { ok: false, message: "JSON に孤立したサロゲートが含まれています。" };
  }

  const st: ScannerState = {
    src: rawJson,
    pos: 0,
    nodes: 0,
    maxNodes: limits.maxNodes,
    maxDepth: limits.maxDepth,
    rejectQuarantined: limits.rejectQuarantined ?? true,
  };

  const stack: ParserFrame[] = [];
  let hasRoot = false;
  let rootValue: unknown;

  const bumpNode = (): boolean => {
    st.nodes += 1;
    return st.nodes <= st.maxNodes;
  };

  const assignValue = (
    val: unknown,
  ): { readonly ok: true } | { readonly ok: false; readonly message: string } => {
    if (stack.length === 0) {
      if (hasRoot) return { ok: false, message: "JSON のルート要素が複数存在します。" };
      hasRoot = true;
      rootValue = val;
      return { ok: true };
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      top.obj[top.pendingKey] = val;
      top.pendingKey = "";
      top.expect = "comma_or_end";
      return { ok: true };
    }
    top.arr.push(val);
    top.expect = "comma_or_end";
    return { ok: true };
  };

  const parseValueStart = ():
    | { readonly ok: true }
    | { readonly ok: false; readonly message: string } => {
    skipWs(st);
    if (st.pos >= st.src.length) {
      return { ok: false, message: "JSON が途中で終了しています。" };
    }
    if (!bumpNode()) {
      return {
        ok: false,
        message: `JSON の項目数が上限（${st.maxNodes.toLocaleString()} 件）を超えています。`,
      };
    }
    const ch = st.src[st.pos];
    if (ch === "{") {
      if (stack.length + 1 > st.maxDepth) {
        return {
          ok: false,
          message: `JSON の入れ子が上限（${st.maxDepth} 階層）を超えています。`,
        };
      }
      st.pos += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        seenKeys: new Set(),
        expect: "first_key_or_end",
        pendingKey: "",
      });
      return { ok: true };
    }
    if (ch === "[") {
      if (stack.length + 1 > st.maxDepth) {
        return {
          ok: false,
          message: `JSON の入れ子が上限（${st.maxDepth} 階層）を超えています。`,
        };
      }
      st.pos += 1;
      stack.push({
        kind: "array",
        arr: [],
        expect: "first_value_or_end",
      });
      return { ok: true };
    }
    if (ch === '"') {
      const str = readJsonString(st, false);
      if (!str.ok) return str;
      return assignValue(str.value);
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const num = readJsonNumber(st);
      if (!num.ok) return num;
      return assignValue(num.value);
    }
    if (st.src.startsWith("true", st.pos)) {
      st.pos += 4;
      return assignValue(true);
    }
    if (st.src.startsWith("false", st.pos)) {
      st.pos += 5;
      return assignValue(false);
    }
    if (st.src.startsWith("null", st.pos)) {
      st.pos += 4;
      return assignValue(null);
    }
    return { ok: false, message: "JSON の構文が正しくありません。" };
  };

  const initial = parseValueStart();
  if (!initial.ok) return initial;

  while (stack.length > 0) {
    skipWs(st);
    if (st.pos >= st.src.length) {
      return { ok: false, message: "JSON の括弧が閉じられていません。" };
    }
    const top = stack[stack.length - 1];
    const ch = st.src[st.pos];

    if (top.kind === "object") {
      if (top.expect === "first_key_or_end" && ch === "}") {
        st.pos += 1;
        stack.pop();
        const res = assignValue(top.obj);
        if (!res.ok) return res;
        continue;
      }
      if (top.expect === "first_key_or_end" || top.expect === "key") {
        if (ch !== '"') {
          return {
            ok: false,
            message:
              top.expect === "key"
                ? "JSON オブジェクトの末尾カンマまたは不正なキーがあります。"
                : "JSON オブジェクトのキーが不正です。",
          };
        }
        const keyRes = readJsonString(st, true);
        if (!keyRes.ok) return keyRes;
        if (top.seenKeys.has(keyRes.value)) {
          return { ok: false, message: "JSON に重複したキーが含まれています。" };
        }
        top.seenKeys.add(keyRes.value);
        skipWs(st);
        if (st.src[st.pos] !== ":") {
          return { ok: false, message: "JSON オブジェクトにコロンがありません。" };
        }
        st.pos += 1;
        top.pendingKey = keyRes.value;
        top.expect = "value";
        const valRes = parseValueStart();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.expect === "comma_or_end") {
        if (ch === ",") {
          st.pos += 1;
          top.expect = "key";
          continue;
        }
        if (ch === "}") {
          st.pos += 1;
          stack.pop();
          const res = assignValue(top.obj);
          if (!res.ok) return res;
          continue;
        }
        return { ok: false, message: "JSON オブジェクトの区切り文字が不正です。" };
      }
      return { ok: false, message: "JSON オブジェクトの値が不正です。" };
    }

    if (top.expect === "first_value_or_end") {
      if (ch === "]") {
        st.pos += 1;
        stack.pop();
        const res = assignValue(top.arr);
        if (!res.ok) return res;
        continue;
      }
      top.expect = "value";
      const valRes = parseValueStart();
      if (!valRes.ok) return valRes;
      continue;
    }
    if (top.expect === "value") {
      if (ch === "]") {
        return { ok: false, message: "JSON 配列に末尾カンマが含まれています。" };
      }
      const valRes = parseValueStart();
      if (!valRes.ok) return valRes;
      continue;
    }
    if (top.expect === "comma_or_end") {
      if (ch === ",") {
        st.pos += 1;
        top.expect = "value";
        continue;
      }
      if (ch === "]") {
        st.pos += 1;
        stack.pop();
        const res = assignValue(top.arr);
        if (!res.ok) return res;
        continue;
      }
      return { ok: false, message: "JSON 配列の区切り文字が不正です。" };
    }
  }

  skipWs(st);
  if (st.pos !== st.src.length) {
    return { ok: false, message: "JSON の末尾に余分な文字が含まれています。" };
  }
  if (!hasRoot) {
    return { ok: false, message: "JSON のルート要素がありません。" };
  }
  return { ok: true, value: rootValue, nodes: st.nodes };
}

function readOwn(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

export function validateCinemaRackFocusSettingsObject(
  raw: unknown,
):
  | { readonly ok: true; readonly settings: CinemaRackFocusSettings }
  | { readonly ok: false; readonly message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "シネマ光学設定データがオブジェクト形式ではありません。" };
  }
  const rec = raw as Record<string, unknown>;

  const sensor = readOwn(rec, "sensor");
  if (typeof sensor !== "string" || !VALID_SENSORS.has(sensor)) {
    return { ok: false, message: "センサー規格の指定が許可値以外です。" };
  }
  const focalLengthMm = readOwn(rec, "focalLengthMm");
  if (
    typeof focalLengthMm !== "number" ||
    !Number.isFinite(focalLengthMm) ||
    focalLengthMm < MIN_FOCAL_LENGTH_MM ||
    focalLengthMm > MAX_FOCAL_LENGTH_MM
  ) {
    return {
      ok: false,
      message: `焦点距離は ${MIN_FOCAL_LENGTH_MM}〜${MAX_FOCAL_LENGTH_MM}mm の範囲である必要があります。`,
    };
  }
  const fStop = readOwn(rec, "fStop");
  if (
    typeof fStop !== "number" ||
    !Number.isFinite(fStop) ||
    fStop < MIN_F_STOP ||
    fStop > MAX_F_STOP
  ) {
    return {
      ok: false,
      message: `F値は ${MIN_F_STOP}〜${MAX_F_STOP} の範囲である必要があります。`,
    };
  }
  const apertureBladeShape = readOwn(rec, "apertureBladeShape");
  if (typeof apertureBladeShape !== "string" || !VALID_BLADES.has(apertureBladeShape)) {
    return { ok: false, message: "絞り羽根形状の指定が許可値以外です。" };
  }
  const anamorphicSqueeze = readOwn(rec, "anamorphicSqueeze");
  if (
    typeof anamorphicSqueeze !== "number" ||
    !Number.isFinite(anamorphicSqueeze) ||
    anamorphicSqueeze < MIN_ANAMORPHIC_SQUEEZE ||
    anamorphicSqueeze > MAX_ANAMORPHIC_SQUEEZE
  ) {
    return {
      ok: false,
      message: `アナモルフィック比は ${MIN_ANAMORPHIC_SQUEEZE}〜${MAX_ANAMORPHIC_SQUEEZE} の範囲である必要があります。`,
    };
  }
  const catEyeVignettePct = readOwn(rec, "catEyeVignettePct");
  if (
    typeof catEyeVignettePct !== "number" ||
    !Number.isFinite(catEyeVignettePct) ||
    catEyeVignettePct < MIN_CAT_EYE_PCT ||
    catEyeVignettePct > MAX_CAT_EYE_PCT
  ) {
    return { ok: false, message: "口径食は 0〜100% の範囲である必要があります。" };
  }
  const focusBreathingPct = readOwn(rec, "focusBreathingPct");
  if (
    typeof focusBreathingPct !== "number" ||
    !Number.isFinite(focusBreathingPct) ||
    focusBreathingPct < MIN_FOCUS_BREATHING_PCT ||
    focusBreathingPct > MAX_FOCUS_BREATHING_PCT
  ) {
    return { ok: false, message: "フォーカスブリージングは 0〜15% の範囲である必要があります。" };
  }
  const subjectDistanceM = readOwn(rec, "subjectDistanceM");
  if (
    typeof subjectDistanceM !== "number" ||
    !Number.isFinite(subjectDistanceM) ||
    subjectDistanceM < MIN_DISTANCE_M ||
    subjectDistanceM > MAX_DISTANCE_M
  ) {
    return {
      ok: false,
      message: `被写体評価距離は ${MIN_DISTANCE_M}〜${MAX_DISTANCE_M}m の範囲である必要があります。`,
    };
  }
  const playheadPct = readOwn(rec, "playheadPct");
  if (
    typeof playheadPct !== "number" ||
    !Number.isFinite(playheadPct) ||
    playheadPct < MIN_PLAYHEAD_PCT ||
    playheadPct > MAX_PLAYHEAD_PCT
  ) {
    return { ok: false, message: "現在時刻は 0〜100% の範囲である必要があります。" };
  }
  const clipDurationSec = readOwn(rec, "clipDurationSec");
  if (
    typeof clipDurationSec !== "number" ||
    !Number.isFinite(clipDurationSec) ||
    clipDurationSec < MIN_CLIP_DURATION_SEC ||
    clipDurationSec > MAX_CLIP_DURATION_SEC
  ) {
    return {
      ok: false,
      message: `基準クリップ尺は ${MIN_CLIP_DURATION_SEC}〜${MAX_CLIP_DURATION_SEC}秒 の範囲である必要があります。`,
    };
  }

  const rawKfs = readOwn(rec, "keyframes");
  if (!Array.isArray(rawKfs)) {
    return { ok: false, message: "キーフレーム一覧が配列ではありません。" };
  }
  if (rawKfs.length > MAX_FOCUS_KEYFRAMES) {
    return {
      ok: false,
      message: `キーフレームは最大 ${MAX_FOCUS_KEYFRAMES} 点までである必要があります。`,
    };
  }

  const keyframes: FocusKeyframe[] = [];
  const seenIds = new Set<string>();
  let prevTime = -Infinity;
  for (let i = 0; i < rawKfs.length; i += 1) {
    const item = rawKfs[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, message: `キーフレーム #${i + 1} の形式が不正です。` };
    }
    const kfRec = item as Record<string, unknown>;
    const id = readOwn(kfRec, "id");
    if (
      typeof id !== "string" ||
      id.trim().length === 0 ||
      hasControlOrInvalidChar(id) ||
      hasLoneSurrogate(id) ||
      seenIds.has(id)
    ) {
      return { ok: false, message: `キーフレーム #${i + 1} の識別子が不正または重複しています。` };
    }
    seenIds.add(id);

    const timePct = readOwn(kfRec, "timePct");
    if (
      typeof timePct !== "number" ||
      !Number.isFinite(timePct) ||
      timePct < MIN_PLAYHEAD_PCT ||
      timePct > MAX_PLAYHEAD_PCT
    ) {
      return { ok: false, message: `キーフレーム #${i + 1} の時刻が範囲外です。` };
    }
    if (timePct <= prevTime) {
      return {
        ok: false,
        message: "キーフレーム時刻は厳密な昇順で重複なく並んでいる必要があります。",
      };
    }
    prevTime = timePct;

    const focusDistanceM = readOwn(kfRec, "focusDistanceM");
    if (
      typeof focusDistanceM !== "number" ||
      !Number.isFinite(focusDistanceM) ||
      focusDistanceM < MIN_DISTANCE_M ||
      focusDistanceM > MAX_DISTANCE_M
    ) {
      return { ok: false, message: `キーフレーム #${i + 1} のピント距離が範囲外です。` };
    }
    const easing = readOwn(kfRec, "easing");
    if (typeof easing !== "string" || !VALID_EASINGS.has(easing)) {
      return { ok: false, message: `キーフレーム #${i + 1} のイージングが許可値以外です。` };
    }
    const labelRaw = readOwn(kfRec, "label");
    if (typeof labelRaw !== "string") {
      return { ok: false, message: `キーフレーム #${i + 1} のラベルが文字列ではありません。` };
    }
    const labelRes = validateKeyframeLabel(labelRaw);
    if (!labelRes.ok) return labelRes;

    const locked = readOwn(kfRec, "locked");
    if (typeof locked !== "boolean") {
      return { ok: false, message: `キーフレーム #${i + 1} のロック状態が不正です。` };
    }

    keyframes.push({
      id,
      timePct: normalizeZero(timePct),
      focusDistanceM: normalizeZero(focusDistanceM),
      easing: easing as FocusEasing,
      label: labelRes.label,
      locked,
    });
  }

  return {
    ok: true,
    settings: {
      sensor: sensor as SensorFormatId,
      focalLengthMm: normalizeZero(focalLengthMm),
      fStop: normalizeZero(fStop),
      apertureBladeShape: apertureBladeShape as ApertureBladeShape,
      anamorphicSqueeze: normalizeZero(anamorphicSqueeze),
      catEyeVignettePct: normalizeZero(catEyeVignettePct),
      focusBreathingPct: normalizeZero(focusBreathingPct),
      subjectDistanceM: normalizeZero(subjectDistanceM),
      playheadPct: normalizeZero(playheadPct),
      clipDurationSec: normalizeZero(clipDurationSec),
      keyframes,
    },
  };
}

// ============================================================================
// Export Sanitization (Single-pass Path Scrub, CSV, Markdown, XML/SVG)
// ============================================================================

const LOCAL_PATH_SCRUB_RE =
  /(https?:\/\/[^\s"'<>)\]]+)|(\bfile:\/\/(?:localhost)?\/[^\s"'<>)\]]+|\b[A-Za-z]:[\\/][^\s"'<>)\]]+|(?:(?<=^)|(?<=[\s"'([,=]))\/(?:Users|home|tmp|var|private|opt|etc|mnt|media|Volumes)\/[^\s"'<>)\]]+)/gi;

/**
 * Single-pass scrubber that preserves leading http(s):// URLs and ordinary tokens
 * like `v1.0` / `1/2`, while replacing file:// URIs and local absolute paths.
 */
export function stripLocalAbsolutePaths(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw.replace(LOCAL_PATH_SCRUB_RE, (_match, httpUrl: string | undefined) => {
    if (httpUrl) return httpUrl;
    return "[path]";
  });
}

function isPureNegativeNumberString(text: string): boolean {
  return /^-\d+(?:\.\d+)?$/.test(text);
}

function isDangerousCsvLead(ch: string): boolean {
  return ch === "=" || ch === "+" || ch === "-" || ch === "@" || ch === "\t" || ch === "\r";
}

function isSkippableCsvPrefix(code: number): boolean {
  // Intentionally do NOT skip \t (0x09) or \r (0x0d) because spreadsheet apps treat them as formula leads.
  return (
    code === 0x20 ||
    code === 0x0a ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff ||
    (code >= 0x200b && code <= 0x200d) ||
    (code >= 0x00 && code <= 0x08) ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    (code >= 0x7f && code <= 0x9f)
  );
}

export function sanitizeCsvCell(raw: unknown): string {
  const text =
    typeof raw === "number"
      ? raw === Infinity
        ? "∞"
        : Number.isFinite(raw)
          ? String(normalizeZero(raw))
          : ""
      : typeof raw === "string"
        ? raw
        : raw === null || raw === undefined
          ? ""
          : String(raw);

  const scrubbed = stripLocalAbsolutePaths(text).replaceAll("\uFEFF", "");
  let cleaned = "";
  for (let i = 0; i < scrubbed.length; i += 1) {
    const code = scrubbed.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f))
    ) {
      cleaned += scrubbed[i];
    }
  }

  let idx = 0;
  while (idx < cleaned.length && isSkippableCsvPrefix(cleaned.charCodeAt(idx))) {
    idx += 1;
  }
  const firstRaw = cleaned[0] ?? "";
  const firstSignificant = cleaned[idx] ?? "";
  const isPureNeg = isPureNegativeNumberString(cleaned);
  const needsPrefix =
    !isPureNeg && (isDangerousCsvLead(firstRaw) || isDangerousCsvLead(firstSignificant));
  const neutralized = needsPrefix ? `'${cleaned}` : cleaned;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replaceAll('"', '""')}"`;
  }
  return neutralized;
}

const INVISIBLE_MD_CHARS_RE =
  /(?:\u034f|[\u00ad\u1680\u180e\u200b-\u200d\u202a-\u202f\u205f\u2060-\u2064\ufeff])/g;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = Object.assign(Object.create(null), {
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  sol: "/",
  lpar: "(",
  rpar: ")",
  lsqb: "[",
  rsqb: "]",
});

function decodeHtmlEntitiesOnce(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      return String.fromCodePoint(cp);
    })
    .replace(/&#([0-9]+);?/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      return String.fromCodePoint(cp);
    })
    .replace(/&([a-z]+);/gi, (m, name: string) => {
      const lower = name.toLowerCase();
      return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower] : m;
    });
}

const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data)\s*:/gi;
const BLOCKED_MARKER = "\u0000BLK\u0000";

export function sanitizeMarkdownCell(raw: unknown): string {
  if (typeof raw === "number") {
    if (raw === Infinity) return "∞";
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  if (typeof raw !== "string") {
    return raw === null || raw === undefined ? "—" : sanitizeMarkdownCell(String(raw));
  }
  // 1) Scrub local paths FIRST.
  let s = stripLocalAbsolutePaths(raw);
  // 2) Bounded loop: strip invisible chars, flatten whitespace/newlines, decode HTML entities,
  //    and neutralize dangerous schemes. If still mutating at the bound, block safely.
  let changed = true;
  let iterations = 0;
  const maxIterations = 8;
  while (changed && iterations < maxIterations) {
    const before = s;
    const stripped = s.replace(INVISIBLE_MD_CHARS_RE, "").replace(/[\r\n\t]+/g, " ");
    const decoded = decodeHtmlEntitiesOnce(stripped)
      .replace(INVISIBLE_MD_CHARS_RE, "")
      .replace(/[\r\n\t ]+/g, (m) => (m.includes(" ") ? " " : ""));
    if (DANGEROUS_SCHEME_RE.test(decoded.replace(/\s+/g, ""))) {
      s = stripped.replace(/[\s]+/g, " ");
      DANGEROUS_SCHEME_RE.lastIndex = 0;
      const compacted = decodeHtmlEntitiesOnce(s)
        .replace(INVISIBLE_MD_CHARS_RE, "")
        .replace(/\s+/g, "");
      if (DANGEROUS_SCHEME_RE.test(compacted)) {
        return "[blocked-scheme]";
      }
      s = s.replace(DANGEROUS_SCHEME_RE, `${BLOCKED_MARKER}`);
    } else {
      s = stripped;
    }
    DANGEROUS_SCHEME_RE.lastIndex = 0;
    changed = s !== before;
    iterations += 1;
  }
  if (changed) {
    // Bounded re-check exhausted without stabilizing -> fail closed.
    return "[blocked-scheme]";
  }
  // Re-verify compacted text has no lingering dangerous scheme.
  DANGEROUS_SCHEME_RE.lastIndex = 0;
  if (
    DANGEROUS_SCHEME_RE.test(
      decodeHtmlEntitiesOnce(s).replace(INVISIBLE_MD_CHARS_RE, "").replace(/\s+/g, ""),
    )
  ) {
    return "[blocked-scheme]";
  }
  // 3) Single-pass escape without double-escaping internal marker.
  const escaped = s
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .replaceAll("\t", " ")
    .replace(INVISIBLE_MD_CHARS_RE, "")
    .replace(/[\\|<>[\]()_`*]/g, (ch) => `\\${ch}`)
    .replaceAll(BLOCKED_MARKER, "[blocked-scheme]:");

  const trimmed = escaped.trim();
  if (trimmed === "NaN" || trimmed === "Infinity" || trimmed === "-Infinity") return "—";
  return escaped;
}

export function escapeXml(raw: string): string {
  const cleaned = raw.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: XML export explicitly strips forbidden control chars.
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufeff]/g,
    "",
  );
  return cleaned
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function fmtCoord(value: number, fallback = 0): string {
  return Number.isFinite(value) ? normalizeZero(value).toFixed(2) : String(fallback);
}

// ============================================================================
// Geometry Helpers (shared by live inline SVG and standalone SVG export)
// ============================================================================

export function buildBokehPolygonPoints(params: {
  readonly cx: number;
  readonly cy: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly shape: ApertureBladeShape;
  readonly rotationRad?: number;
}): string {
  const { cx, cy, radiusX, radiusY, shape, rotationRad = 0 } = params;
  const rx = Number.isFinite(radiusX) && radiusX > 0 ? radiusX : 1;
  const ry = Number.isFinite(radiusY) && radiusY > 0 ? radiusY : 1;
  const sides = shape === "hex_6" ? 6 : shape === "oct_8" ? 8 : 36;
  const points: string[] = [];
  for (let i = 0; i < sides; i += 1) {
    const angle = rotationRad + (Math.PI * 2 * i) / sides - Math.PI / 2;
    const px = cx + Math.cos(angle) * rx;
    const py = cy + Math.sin(angle) * ry;
    points.push(`${fmtCoord(px)},${fmtCoord(py)}`);
  }
  return points.join(" ");
}

export function buildRackFocusCurvePath(params: {
  readonly keyframes: readonly FocusKeyframe[];
  readonly fallbackDistanceM: number;
  readonly clipDurationSec: number;
  readonly x0: number;
  readonly y0: number;
  readonly width: number;
  readonly height: number;
  readonly maxDisplayDistanceM: number;
}): string {
  const { keyframes, fallbackDistanceM, clipDurationSec, x0, y0, width, height } = params;
  const maxD = Math.max(
    1,
    Number.isFinite(params.maxDisplayDistanceM) ? params.maxDisplayDistanceM : 15,
  );
  const steps = 48;
  const segments: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const pct = (i / steps) * 100;
    const res = interpolateFocusAtPlayhead(keyframes, pct, clipDurationSec, fallbackDistanceM);
    const normD = clampFinite(res.focusDistanceM / maxD, 0, 1, 0);
    const x = x0 + (pct / 100) * width;
    const y = y0 + (1 - normD) * height;
    segments.push(`${i === 0 ? "M" : "L"}${fmtCoord(x)} ${fmtCoord(y)}`);
  }
  return segments.join(" ");
}

// ============================================================================
// 4-Format Exporters (JSON / CSV / Markdown / Standalone HEX SVG)
// ============================================================================

export function exportCinemaRackFocusPackJson(
  settings: CinemaRackFocusSettings,
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  const validated = validateCinemaRackFocusSettingsObject(settings);
  if (!validated.ok) return validated;
  const optics = evaluateCinemaOptics(validated.settings);
  const cleanKeyframes = validated.settings.keyframes.map((kf) => ({
    ...kf,
    label: Array.from(stripLocalAbsolutePaths(kf.label))
      .slice(0, MAX_KEYFRAME_LABEL_LENGTH)
      .join(""),
  }));
  const payload = {
    schema: CINEMA_RACK_FOCUS_PACK_SCHEMA,
    version: CINEMA_RACK_FOCUS_PACK_VERSION,
    settings: {
      ...validated.settings,
      keyframes: cleanKeyframes,
    },
    summary: {
      activeFocusDistanceM: roundFinite(optics.activeFocusDistanceM, 3),
      focusSpeedMps: roundFinite(optics.focusSpeedMps, 3),
      hyperfocalDistanceM: roundFinite(optics.hyperfocalDistanceM, 3),
      nearPointM: roundFinite(optics.nearPointM, 3),
      farPointM: Number.isFinite(optics.farPointM) ? roundFinite(optics.farPointM, 3) : null,
      farPointIsInfinity: !Number.isFinite(optics.farPointM),
      dofWidthM: Number.isFinite(optics.dofWidthM) ? roundFinite(optics.dofWidthM, 3) : null,
      dofIsInfinity: !Number.isFinite(optics.dofWidthM),
      subjectCocMm: roundFinite(optics.subjectCocMm, 5),
      fovChangePct: roundFinite(optics.fovChangePct, 3),
    },
  };
  return {
    ok: true,
    content: JSON.stringify(payload, null, 2),
    filename: "cinema-rack-focus-pack.json",
  };
}

export function parseCinemaRackFocusPackJson(
  rawJson: string,
):
  | { readonly ok: true; readonly settings: CinemaRackFocusSettings }
  | { readonly ok: false; readonly message: string } {
  const scanned = scanStrictJsonText(rawJson, PACK_JSON_LIMITS);
  if (!scanned.ok) return scanned;
  if (!scanned.value || typeof scanned.value !== "object" || Array.isArray(scanned.value)) {
    return { ok: false, message: "取り込む JSON のルートはオブジェクトである必要があります。" };
  }
  const root = scanned.value as Record<string, unknown>;
  if (
    readOwn(root, "schema") !== CINEMA_RACK_FOCUS_PACK_SCHEMA ||
    readOwn(root, "version") !== CINEMA_RACK_FOCUS_PACK_VERSION
  ) {
    return {
      ok: false,
      message: "シネマ光学・フォーカス送りパックの形式または版数が一致しません。",
    };
  }
  return validateCinemaRackFocusSettingsObject(readOwn(root, "settings"));
}

export function exportCinemaRackFocusCsv(
  settings: CinemaRackFocusSettings,
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  const validated = validateCinemaRackFocusSettingsObject(settings);
  if (!validated.ok) return validated;
  const s = validated.settings;
  const optics = evaluateCinemaOptics(s);

  const rows: string[] = [
    ["セクション", "項目", "値", "単位・備考"].map(sanitizeCsvCell).join(","),
    ["光学設定", "センサー規格", optics.sensorSpec.label, `CoC ${optics.sensorSpec.cocMm}mm`]
      .map(sanitizeCsvCell)
      .join(","),
    ["光学設定", "焦点距離", s.focalLengthMm, "mm"].map(sanitizeCsvCell).join(","),
    ["光学設定", "F値", s.fStop, "N"].map(sanitizeCsvCell).join(","),
    ["光学設定", "絞り羽根形状", getApertureBladeLabel(s.apertureBladeShape), s.apertureBladeShape]
      .map(sanitizeCsvCell)
      .join(","),
    ["光学設定", "アナモルフィック比", s.anamorphicSqueeze, "x"].map(sanitizeCsvCell).join(","),
    ["光学設定", "口径食", s.catEyeVignettePct, "%"].map(sanitizeCsvCell).join(","),
    ["光学設定", "フォーカスブリージング", s.focusBreathingPct, "%"].map(sanitizeCsvCell).join(","),
    ["光学設定", "被写体評価距離", s.subjectDistanceM, "m"].map(sanitizeCsvCell).join(","),
    ["光学設定", "現在時刻", s.playheadPct, "%"].map(sanitizeCsvCell).join(","),
    ["光学設定", "基準クリップ尺", s.clipDurationSec, "秒"].map(sanitizeCsvCell).join(","),
    ["算出指標", "現在ピント距離", roundFinite(optics.activeFocusDistanceM, 3), "m"]
      .map(sanitizeCsvCell)
      .join(","),
    ["算出指標", "移動速度", roundFinite(optics.focusSpeedMps, 3), "m/s"]
      .map(sanitizeCsvCell)
      .join(","),
    ["算出指標", "過焦点距離", roundFinite(optics.hyperfocalDistanceM, 3), "m"]
      .map(sanitizeCsvCell)
      .join(","),
    ["算出指標", "近点", roundFinite(optics.nearPointM, 3), "m"].map(sanitizeCsvCell).join(","),
    [
      "算出指標",
      "遠点",
      Number.isFinite(optics.farPointM) ? roundFinite(optics.farPointM, 3) : "∞",
      "m",
    ]
      .map(sanitizeCsvCell)
      .join(","),
    [
      "算出指標",
      "被写界深度幅",
      Number.isFinite(optics.dofWidthM) ? roundFinite(optics.dofWidthM, 3) : "∞",
      "m",
    ]
      .map(sanitizeCsvCell)
      .join(","),
    ["算出指標", "被写体錯乱円径", roundFinite(optics.subjectCocMm, 5), "mm"]
      .map(sanitizeCsvCell)
      .join(","),
    ["算出指標", "実効画角変化率", roundFinite(optics.fovChangePct, 3), "%"]
      .map(sanitizeCsvCell)
      .join(","),
    ["キーフレーム", "時刻(%)", "距離(m)", "イージング / ラベル / ロック"]
      .map(sanitizeCsvCell)
      .join(","),
  ];

  for (const kf of s.keyframes) {
    rows.push(
      [
        "KF",
        kf.timePct,
        kf.focusDistanceM,
        `${getFocusEasingLabel(kf.easing)} / ${kf.label} / ${kf.locked ? "ロック" : "編集可"}`,
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }

  return {
    ok: true,
    content: `${CSV_UTF8_BOM}${rows.join("\r\n")}\r\n`,
    filename: "cinema-rack-focus-spec.csv",
  };
}

export function exportCinemaRackFocusMarkdown(
  settings: CinemaRackFocusSettings,
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  const validated = validateCinemaRackFocusSettingsObject(settings);
  if (!validated.ok) return validated;
  const s = validated.settings;
  const optics = evaluateCinemaOptics(s);

  const lines: string[] = [
    "# シネマレンズ光学ボケ・フォーカス送り設計表",
    "",
    "| 項目 | 設定値 |",
    "| :--- | :--- |",
    `| センサー規格 | ${sanitizeMarkdownCell(optics.sensorSpec.label)} (CoC ${sanitizeMarkdownCell(optics.sensorSpec.cocMm)} mm) |`,
    `| 焦点距離 / F値 | ${sanitizeMarkdownCell(formatOpticalNumber(s.focalLengthMm, 1))} mm / f/${sanitizeMarkdownCell(formatOpticalNumber(s.fStop, 1))} |`,
    `| 絞り羽根形状 | ${sanitizeMarkdownCell(getApertureBladeLabel(s.apertureBladeShape))} |`,
    `| アナモルフィック比 | ${sanitizeMarkdownCell(formatOpticalNumber(s.anamorphicSqueeze, 2))}x |`,
    `| 口径食 / ブリージング | ${sanitizeMarkdownCell(formatOpticalNumber(s.catEyeVignettePct, 0))}% / ${sanitizeMarkdownCell(formatOpticalNumber(s.focusBreathingPct, 1))}% |`,
    `| 被写体評価距離 | ${sanitizeMarkdownCell(formatDistanceM(s.subjectDistanceM, 2))} |`,
    `| 現在時刻 / 基準尺 | ${sanitizeMarkdownCell(formatOpticalNumber(s.playheadPct, 1))}% / ${sanitizeMarkdownCell(formatOpticalNumber(s.clipDurationSec, 1))} s |`,
    "",
    "## 算出光学指標",
    "",
    "| 指標 | 値 |",
    "| :--- | :--- |",
    `| 現在ピント距離 | ${sanitizeMarkdownCell(formatDistanceM(optics.activeFocusDistanceM, 2))} |`,
    `| ピント移動速度 | ${sanitizeMarkdownCell(formatOpticalNumber(optics.focusSpeedMps, 2))} m/s |`,
    `| 過焦点距離 H | ${sanitizeMarkdownCell(formatDistanceM(optics.hyperfocalDistanceM, 2))} |`,
    `| 近点 Dn | ${sanitizeMarkdownCell(formatDistanceM(optics.nearPointM, 2))} |`,
    `| 遠点 Df | ${sanitizeMarkdownCell(formatDistanceM(optics.farPointM, 2))} |`,
    `| 被写界深度幅 | ${sanitizeMarkdownCell(formatDistanceM(optics.dofWidthM, 2))} |`,
    `| 被写体錯乱円径 | ${sanitizeMarkdownCell(formatOpticalNumber(optics.subjectCocMm, 4))} mm |`,
    `| 実効画角変化率 | ${sanitizeMarkdownCell(formatOpticalNumber(optics.fovChangePct, 2))}% |`,
    "",
    "## フォーカス送りキーフレーム",
    "",
    "| # | 時刻 (%) | ピント距離 (m) | イージング | ラベル | ロック |",
    "| ---: | ---: | ---: | :--- | :--- | :--- |",
  ];

  for (let i = 0; i < s.keyframes.length; i += 1) {
    const kf = s.keyframes[i];
    lines.push(
      `| ${i + 1} | ${sanitizeMarkdownCell(formatOpticalNumber(kf.timePct, 1))} | ${sanitizeMarkdownCell(formatOpticalNumber(kf.focusDistanceM, 2))} | ${sanitizeMarkdownCell(getFocusEasingLabel(kf.easing))} | ${sanitizeMarkdownCell(kf.label || "—")} | ${kf.locked ? "ロック" : "—"} |`,
    );
  }

  return {
    ok: true,
    content: `${lines.join("\n")}\n`,
    filename: "cinema-rack-focus-spec.md",
  };
}

// Standalone SVG HEX palettes resolved directly from src/styles/theme.css (zero var(--...) refs).
const SVG_PALETTE_DARK = {
  bg: "#141518",
  panel: "#1e2024",
  surface: "#25282e",
  border: "#343841",
  fg: "#e6e8ec",
  muted: "#b0b6c2",
  accent: "#4b8df8",
  dof: "#3fb97a",
  warn: "#d9a441",
  danger: "#e05a5a",
} as const;

const SVG_PALETTE_LIGHT = {
  bg: "#eef1f6",
  panel: "#f6f8fb",
  surface: "#ffffff",
  border: "#cbd5e1",
  fg: "#0f172a",
  muted: "#334155",
  accent: "#1d4ed8",
  dof: "#065f46",
  warn: "#92400e",
  danger: "#991b1b",
} as const;

export function exportCinemaRackFocusSvg(
  settings: CinemaRackFocusSettings,
  theme: "dark" | "light" = "dark",
):
  | { readonly ok: true; readonly content: string; readonly filename: string }
  | { readonly ok: false; readonly message: string } {
  const validated = validateCinemaRackFocusSettingsObject(settings);
  if (!validated.ok) return validated;
  const s = validated.settings;
  const optics = evaluateCinemaOptics(s);
  const p = theme === "light" ? SVG_PALETTE_LIGHT : SVG_PALETTE_DARK;

  const width = 680;
  const height = 280;
  const chartX = 28;
  const chartY = 86;
  const chartW = 390;
  const chartH = 152;

  const maxKfDist = s.keyframes.reduce(
    (m, kf) => Math.max(m, kf.focusDistanceM),
    s.subjectDistanceM,
  );
  const maxDisplayD = Math.max(
    10,
    Math.min(MAX_DISTANCE_M, Math.ceil(Math.max(maxKfDist, optics.activeFocusDistanceM) * 1.25)),
  );
  const curvePath = buildRackFocusCurvePath({
    keyframes: s.keyframes,
    fallbackDistanceM: s.subjectDistanceM,
    clipDurationSec: s.clipDurationSec,
    x0: chartX,
    y0: chartY,
    width: chartW,
    height: chartH,
    maxDisplayDistanceM: maxDisplayD,
  });

  const playheadX = chartX + (s.playheadPct / 100) * chartW;
  const nearRatio = clampFinite(optics.nearPointM / maxDisplayD, 0, 1, 0);
  const farRatio = Number.isFinite(optics.farPointM)
    ? clampFinite(optics.farPointM / maxDisplayD, 0, 1, 1)
    : 1;
  const dofYTop = chartY + (1 - farRatio) * chartH;
  const dofYBot = chartY + (1 - nearRatio) * chartH;
  const dofH = Math.max(2, dofYBot - dofYTop);

  // Bokeh preview (right card)
  const bokehCx = 548;
  const bokehCy = 162;
  const baseR = 44;
  const rxCenter =
    s.apertureBladeShape === "anamorphic_oval"
      ? baseR / Math.max(1.25, s.anamorphicSqueeze * 0.8)
      : baseR;
  const ryCenter = baseR;
  const centerPoints = buildBokehPolygonPoints({
    cx: bokehCx,
    cy: bokehCy,
    radiusX: rxCenter,
    radiusY: ryCenter,
    shape: s.apertureBladeShape,
  });
  const cornerPoints = buildBokehPolygonPoints({
    cx: bokehCx + 52,
    cy: bokehCy - 36,
    radiusX: rxCenter * 0.42 * optics.catEyeCompression,
    radiusY: ryCenter * 0.42,
    shape: s.apertureBladeShape,
    rotationRad: -0.45,
  });

  const kfDots = s.keyframes.map((kf) => {
    const kx = chartX + (kf.timePct / 100) * chartW;
    const ky = chartY + (1 - clampFinite(kf.focusDistanceM / maxDisplayD, 0, 1, 0)) * chartH;
    return `<circle cx="${fmtCoord(kx)}" cy="${fmtCoord(ky)}" r="4" fill="${kf.locked ? p.warn : p.accent}" stroke="${p.bg}" stroke-width="1.5" />`;
  });

  const title = escapeXml(
    `シネマ光学・フォーカス送り (${optics.sensorSpec.shortLabel} ${formatOpticalNumber(s.focalLengthMm, 0)}mm f/${formatOpticalNumber(s.fStop, 1)})`,
  );
  const subtitle = escapeXml(
    `H ${formatDistanceM(optics.hyperfocalDistanceM)} / Dn ${formatDistanceM(optics.nearPointM)} / Df ${formatDistanceM(optics.farPointM)} / CoC ${formatOpticalNumber(optics.subjectCocMm, 4)}mm / 画角 ${formatOpticalNumber(optics.fovChangePct, 2)}%`,
  );
  const bokehLabel = escapeXml(
    `${getApertureBladeLabel(s.apertureBladeShape)} · 口径食 ${formatOpticalNumber(s.catEyeVignettePct, 0)}%`,
  );

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${p.bg}" />`,
    `<rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="6" fill="${p.panel}" stroke="${p.border}" stroke-width="1" />`,
    `<text x="28" y="38" fill="${p.fg}" font-family="sans-serif" font-size="14" font-weight="600">${title}</text>`,
    `<text x="28" y="58" fill="${p.muted}" font-family="sans-serif" font-size="11">${subtitle}</text>`,
    `<rect x="${chartX}" y="${chartY}" width="${chartW}" height="${chartH}" rx="4" fill="${p.surface}" stroke="${p.border}" stroke-width="1" />`,
    `<rect x="${chartX + 1}" y="${fmtCoord(dofYTop)}" width="${chartW - 2}" height="${fmtCoord(dofH)}" fill="${p.dof}" fill-opacity="0.22" />`,
    `<path d="${curvePath}" fill="none" stroke="${p.accent}" stroke-width="2.5" stroke-linejoin="round" />`,
    `<line x1="${fmtCoord(playheadX)}" y1="${chartY}" x2="${fmtCoord(playheadX)}" y2="${chartY + chartH}" stroke="${p.danger}" stroke-width="1.5" stroke-dasharray="4 3" />`,
    ...kfDots,
    `<text x="${chartX}" y="${chartY + chartH + 18}" fill="${p.muted}" font-family="sans-serif" font-size="10">0%</text>`,
    `<text x="${chartX + chartW - 26}" y="${chartY + chartH + 18}" fill="${p.muted}" font-family="sans-serif" font-size="10">100%</text>`,
    `<rect x="440" y="${chartY}" width="212" height="${chartH}" rx="4" fill="${p.surface}" stroke="${p.border}" stroke-width="1" />`,
    `<polygon points="${centerPoints}" fill="${p.accent}" fill-opacity="0.35" stroke="${p.accent}" stroke-width="2" />`,
    `<polygon points="${cornerPoints}" fill="${p.warn}" fill-opacity="0.35" stroke="${p.warn}" stroke-width="1.5" />`,
    `<text x="454" y="${chartY + chartH + 18}" fill="${p.muted}" font-family="sans-serif" font-size="10">${bokehLabel}</text>`,
    `</svg>`,
  ].join("\n");

  return {
    ok: true,
    content: svg,
    filename: "cinema-rack-focus-diagram.svg",
  };
}
