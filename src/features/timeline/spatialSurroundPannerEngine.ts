/**
 * Pure 3D Spatial Audio Surround Panner & ITU-R BS.775 Downmix Engine (Issue #1358).
 *
 * Local frontend-only spatial audio simulation (no real audio file/device rendering).
 * Guarantees:
 * - Constant-power energy conservation (sum of squared main linear gains = 1.0 ± 1e-4)
 *   across Stereo 2.0, Surround 5.1, and Atmos 7.1.4 at every coordinate, spread, and phase.
 * - Independent LFE gain (strictly 0 on stereo_2_0 or when lfeSendDb <= -60 dB).
 * - Deterministic 5-preset trajectory evaluation with exact endpoints and closure.
 * - Coherent ITU-R BS.775 stereo/mono fold-down, phase correlation, and warn/fail rules.
 * - Strict non-recursive O(N) JSON scanner + hardened JSON/CSV/Markdown/SVG exports.
 */

export const SPATIAL_SIMULATION_NOTICE =
  "ローカル空間音響シミュレーション（実音声ファイル・再生デバイスの多チャンネル出力非接続）";

export const SPATIAL_PACK_FORMAT = "shitateya.spatial-surround-panner";
export const SPATIAL_PACK_VERSION = 1;

export const SPATIAL_MAX_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const SPATIAL_MAX_PACK_NODES = 10_000;
export const SPATIAL_MAX_PACK_DEPTH = 16;

export const SPATIAL_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const SPATIAL_MAX_STORAGE_NODES = 100_000;
export const SPATIAL_MAX_STORAGE_DEPTH = 16;

export const SPATIAL_MAX_LABEL_LENGTH = 80;
export const SPATIAL_LFE_MUTE_DB = -60;
export const SPATIAL_LFE_WARN_DB = -3;
export const SPATIAL_MONO_FAIL_DB = -9;
export const SPATIAL_MONO_WARN_DB = -4;
export const SPATIAL_CORR_FAIL = -0.2;
export const SPATIAL_CORR_WARN = 0.25;
export const SPATIAL_REAR_WARN_RATIO = 0.75;

const INV_SQRT2 = Math.SQRT1_2;
const ENERGY_EPS = 1e-12;
const POWER_FLOOR = 1e-6; // -60 dB

export type SpatialChannelLayout = "stereo_2_0" | "surround_5_1" | "atmos_7_1_4";

export type SpatialTrajectoryPreset =
  "static_point" | "orbit_360" | "flyby_front_to_rear" | "lr_pendulum" | "height_rise";

export type SpatialPresetId =
  | "cinema_dialogue_center"
  | "jet_flyby_atmos"
  | "anime_magic_orbit"
  | "wide_bgm_stereo"
  | "lfe_explosion_warn"
  | "phase_cancel_stress";

export type SpatialDownmixStatus = "pass" | "warn" | "fail";

export type SpatialSpeakerId =
  | "L"
  | "R"
  | "C"
  | "LFE"
  | "Ls"
  | "Rs"
  | "Lss"
  | "Rss"
  | "Lrs"
  | "Rrs"
  | "Ltf"
  | "Rtf"
  | "Ltr"
  | "Rtr";

export interface SpatialPannerConfig {
  readonly label: string;
  readonly presetId: SpatialPresetId | null;
  readonly channelLayout: SpatialChannelLayout;
  readonly panX: number; // -1 (Left) .. +1 (Right)
  readonly panY: number; // -1 (Rear) .. +1 (Front)
  readonly elevationZ: number; // 0 (Floor) .. 1 (Ceiling)
  readonly spreadPct: number; // 0 .. 100
  readonly centerDivergencePct: number; // 0 (Discrete C) .. 100 (Phantom L/R)
  readonly lfeSendDb: number; // -60 (Mute) .. 0
  readonly trajectoryPreset: SpatialTrajectoryPreset;
  readonly trajectoryPhase: number; // 0 .. 1
  readonly phaseInvert: boolean;
}

export interface SpatialSpeakerMeta {
  readonly id: SpatialSpeakerId;
  readonly label: string;
  readonly layer: "bed" | "top" | "lfe";
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SpatialSpeakerOutput {
  readonly id: SpatialSpeakerId;
  readonly label: string;
  readonly layer: "bed" | "top" | "lfe";
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly linearGain: number;
  readonly energy: number;
  readonly db: number;
}

export interface SpatialPoint3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SpatialEvaluationResult {
  readonly channelLayout: SpatialChannelLayout;
  readonly position: SpatialPoint3D;
  readonly trajectorySamples: ReadonlyArray<SpatialPoint3D>;
  readonly speakers: ReadonlyArray<SpatialSpeakerOutput>;
  readonly mainSpeakerCount: number;
  readonly mainEnergySum: number;
  readonly bedEnergySum: number;
  readonly topEnergySum: number;
  readonly rearEnergyRatio: number;
  readonly maxSpeakerEnergy: number;
  readonly lfeLinearGain: number;
  readonly lfeDb: number;
  readonly stereoLeftDownmix: number;
  readonly stereoRightDownmix: number;
  readonly stereoFolddownDeltaDb: number;
  readonly monoFolddownDeltaDb: number;
  readonly downmixPhaseCorrelation: number;
  readonly downmixStatus: SpatialDownmixStatus;
  readonly warnings: ReadonlyArray<string>;
}

export interface SpatialPresetDefinition {
  readonly id: SpatialPresetId;
  readonly label: string;
  readonly description: string;
  readonly config: SpatialPannerConfig;
}

export const SPATIAL_LAYOUT_LABELS: Readonly<Record<SpatialChannelLayout, string>> = {
  stereo_2_0: "ステレオ 2.0",
  surround_5_1: "サラウンド 5.1",
  atmos_7_1_4: "立体 7.1.4",
};

export const SPATIAL_TRAJECTORY_LABELS: Readonly<Record<SpatialTrajectoryPreset, string>> = {
  static_point: "固定点",
  orbit_360: "360°周回",
  flyby_front_to_rear: "前方→頭上→後方通過",
  lr_pendulum: "左右スイープ",
  height_rise: "床→天井上昇",
};

const ALL_SPEAKERS: Readonly<Record<SpatialSpeakerId, SpatialSpeakerMeta>> = {
  L: { id: "L", label: "L", layer: "bed", x: -0.78, y: 0.78, z: 0 },
  R: { id: "R", label: "R", layer: "bed", x: 0.78, y: 0.78, z: 0 },
  C: { id: "C", label: "C", layer: "bed", x: 0, y: 0.92, z: 0 },
  LFE: { id: "LFE", label: "LFE", layer: "lfe", x: -0.28, y: 0.85, z: 0 },
  Ls: { id: "Ls", label: "Ls", layer: "bed", x: -0.88, y: -0.45, z: 0 },
  Rs: { id: "Rs", label: "Rs", layer: "bed", x: 0.88, y: -0.45, z: 0 },
  Lss: { id: "Lss", label: "Lss", layer: "bed", x: -0.94, y: 0.0, z: 0 },
  Rss: { id: "Rss", label: "Rss", layer: "bed", x: 0.94, y: 0.0, z: 0 },
  Lrs: { id: "Lrs", label: "Lrs", layer: "bed", x: -0.68, y: -0.82, z: 0 },
  Rrs: { id: "Rrs", label: "Rrs", layer: "bed", x: 0.68, y: -0.82, z: 0 },
  Ltf: { id: "Ltf", label: "Ltf", layer: "top", x: -0.62, y: 0.56, z: 1 },
  Rtf: { id: "Rtf", label: "Rtf", layer: "top", x: 0.62, y: 0.56, z: 1 },
  Ltr: { id: "Ltr", label: "Ltr", layer: "top", x: -0.62, y: -0.56, z: 1 },
  Rtr: { id: "Rtr", label: "Rtr", layer: "top", x: 0.62, y: -0.56, z: 1 },
};

const LAYOUT_SPEAKERS: Readonly<Record<SpatialChannelLayout, ReadonlyArray<SpatialSpeakerId>>> = {
  stereo_2_0: ["L", "R"],
  surround_5_1: ["L", "R", "C", "LFE", "Ls", "Rs"],
  atmos_7_1_4: ["L", "R", "C", "LFE", "Lss", "Rss", "Lrs", "Rrs", "Ltf", "Rtf", "Ltr", "Rtr"],
};

const LAYOUT_MAIN_SPEAKERS: Readonly<
  Record<SpatialChannelLayout, ReadonlyArray<SpatialSpeakerId>>
> = {
  stereo_2_0: ["L", "R"],
  surround_5_1: ["L", "R", "C", "Ls", "Rs"],
  atmos_7_1_4: ["L", "R", "C", "Lss", "Rss", "Lrs", "Rrs", "Ltf", "Rtf", "Ltr", "Rtr"],
};

const VALID_LAYOUTS = new Set<string>(["stereo_2_0", "surround_5_1", "atmos_7_1_4"]);
const VALID_TRAJECTORIES = new Set<string>([
  "static_point",
  "orbit_360",
  "flyby_front_to_rear",
  "lr_pendulum",
  "height_rise",
]);
const VALID_PRESET_IDS = new Set<string>([
  "cinema_dialogue_center",
  "jet_flyby_atmos",
  "anime_magic_orbit",
  "wide_bgm_stereo",
  "lfe_explosion_warn",
  "phase_cancel_stress",
]);

const ALLOWED_CONFIG_KEYS = new Set<string>([
  "label",
  "presetId",
  "channelLayout",
  "panX",
  "panY",
  "elevationZ",
  "spreadPct",
  "centerDivergencePct",
  "lfeSendDb",
  "trajectoryPreset",
  "trajectoryPhase",
  "phaseInvert",
]);

const ALLOWED_PACK_KEYS = new Set<string>(["format", "version", "simulationNotice", "config"]);

export const POLLUTED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

export const QUARANTINE_MARKER_KEY = "__quarantined";

export function getLayoutSpeakerIds(layout: SpatialChannelLayout): ReadonlyArray<SpatialSpeakerId> {
  return LAYOUT_SPEAKERS[layout];
}

export function getLayoutMainSpeakerIds(
  layout: SpatialChannelLayout,
): ReadonlyArray<SpatialSpeakerId> {
  return LAYOUT_MAIN_SPEAKERS[layout];
}

export function roundTo(value: number, digits = 3): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  const out = Math.round(value * factor) / factor;
  return Object.is(out, -0) ? 0 : out;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return clamp(value, min, max);
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function stripUnsafeChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += text[i];
  }
  return out;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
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

export const SPATIAL_PRESETS: ReadonlyArray<SpatialPresetDefinition> = [
  {
    id: "cinema_dialogue_center",
    label: "映画台詞センター固定",
    description: "5.1 のセンター（C）へ明瞭に固定定位し、ダウンミックス時も音量落ちゼロを維持",
    config: {
      label: "映画台詞センター固定",
      presetId: "cinema_dialogue_center",
      channelLayout: "surround_5_1",
      panX: 0,
      panY: 1,
      elevationZ: 0,
      spreadPct: 0,
      centerDivergencePct: 0,
      lfeSendDb: -60,
      trajectoryPreset: "static_point",
      trajectoryPhase: 0,
      phaseInvert: false,
    },
  },
  {
    id: "jet_flyby_atmos",
    label: "戦闘機頭上通過",
    description: "7.1.4 で前方から天井を経て後方へ通過する立体移動軌跡と控えめな LFE",
    config: {
      label: "戦闘機頭上通過",
      presetId: "jet_flyby_atmos",
      channelLayout: "atmos_7_1_4",
      panX: 0,
      panY: 0,
      elevationZ: 0.8,
      spreadPct: 15,
      centerDivergencePct: 30,
      lfeSendDb: -10,
      trajectoryPreset: "flyby_front_to_rear",
      trajectoryPhase: 0.45,
      phaseInvert: false,
    },
  },
  {
    id: "anime_magic_orbit",
    label: "魔法陣360°周回",
    description: "7.1.4 の水平円周上を 360°周回させながら高さ層へも薄く広げる演出",
    config: {
      label: "魔法陣360°周回",
      presetId: "anime_magic_orbit",
      channelLayout: "atmos_7_1_4",
      panX: 0,
      panY: 0,
      elevationZ: 0.45,
      spreadPct: 20,
      centerDivergencePct: 40,
      lfeSendDb: -18,
      trajectoryPreset: "orbit_360",
      trajectoryPhase: 0.22,
      phaseInvert: false,
    },
  },
  {
    id: "wide_bgm_stereo",
    label: "ステレオ広帯域BGM",
    description: "ステレオ 2.0 基準の自然な広がりで音楽ベッドを安定再生",
    config: {
      label: "ステレオ広帯域BGM",
      presetId: "wide_bgm_stereo",
      channelLayout: "stereo_2_0",
      panX: 0,
      panY: 1,
      elevationZ: 0,
      spreadPct: 40,
      centerDivergencePct: 100,
      lfeSendDb: -60,
      trajectoryPreset: "static_point",
      trajectoryPhase: 0,
      phaseInvert: false,
    },
  },
  {
    id: "lfe_explosion_warn",
    label: "爆発LFE過大警告",
    description: "LFE 送りを過大（-1.5 dB）にして警告閾値（> -3 dB）検知を確認する見本",
    config: {
      label: "爆発LFE過大警告",
      presetId: "lfe_explosion_warn",
      channelLayout: "surround_5_1",
      panX: 0,
      panY: 0.85,
      elevationZ: 0,
      spreadPct: 25,
      centerDivergencePct: 20,
      lfeSendDb: -1.5,
      trajectoryPreset: "static_point",
      trajectoryPhase: 0,
      phaseInvert: false,
    },
  },
  {
    id: "phase_cancel_stress",
    label: "逆位相ダウンミックス危険",
    description: "右側系の仮想位相反転でモノラル打ち消し（fail）を再現する検査見本",
    config: {
      label: "逆位相ダウンミックス危険",
      presetId: "phase_cancel_stress",
      channelLayout: "surround_5_1",
      panX: 0,
      panY: 1,
      elevationZ: 0,
      spreadPct: 0,
      centerDivergencePct: 100,
      lfeSendDb: -12,
      trajectoryPreset: "static_point",
      trajectoryPhase: 0,
      phaseInvert: true,
    },
  },
];

export function cloneSpatialConfig(cfg: SpatialPannerConfig): SpatialPannerConfig {
  return {
    label: cfg.label,
    presetId: cfg.presetId,
    channelLayout: cfg.channelLayout,
    panX: normalizeZero(cfg.panX),
    panY: normalizeZero(cfg.panY),
    elevationZ: normalizeZero(cfg.elevationZ),
    spreadPct: normalizeZero(cfg.spreadPct),
    centerDivergencePct: normalizeZero(cfg.centerDivergencePct),
    lfeSendDb: normalizeZero(cfg.lfeSendDb),
    trajectoryPreset: cfg.trajectoryPreset,
    trajectoryPhase: normalizeZero(cfg.trajectoryPhase),
    phaseInvert: cfg.phaseInvert,
  };
}

export function createDefaultSpatialConfig(): SpatialPannerConfig {
  return cloneSpatialConfig(SPATIAL_PRESETS[0].config);
}

export function areSpatialConfigsEqual(a: SpatialPannerConfig, b: SpatialPannerConfig): boolean {
  return (
    a.label === b.label &&
    a.presetId === b.presetId &&
    a.channelLayout === b.channelLayout &&
    a.panX === b.panX &&
    a.panY === b.panY &&
    a.elevationZ === b.elevationZ &&
    a.spreadPct === b.spreadPct &&
    a.centerDivergencePct === b.centerDivergencePct &&
    a.lfeSendDb === b.lfeSendDb &&
    a.trajectoryPreset === b.trajectoryPreset &&
    a.trajectoryPhase === b.trajectoryPhase &&
    a.phaseInvert === b.phaseInvert
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateSpatialConfig(
  raw: unknown,
): { ok: true; value: SpatialPannerConfig } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "設定データがオブジェクト形式ではありません。" };
  }
  const keys = Object.keys(raw);
  for (const k of keys) {
    if (POLLUTED_KEYS.has(k) || k === QUARANTINE_MARKER_KEY) {
      return { ok: false, error: `禁止キーが含まれています: ${k}` };
    }
    if (!ALLOWED_CONFIG_KEYS.has(k)) {
      return { ok: false, error: `未知の設定キーが含まれています: ${k}` };
    }
  }
  for (const req of ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, error: `必須キーが欠落しています: ${req}` };
    }
  }

  const label = raw.label;
  if (typeof label !== "string" || hasControlOrLoneSurrogate(label)) {
    return { ok: false, error: "設定ラベルが不正な文字列です。" };
  }
  const trimmedLabel = label.trim();
  if (trimmedLabel.length === 0 || trimmedLabel.length > SPATIAL_MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `設定ラベルは 1〜${SPATIAL_MAX_LABEL_LENGTH} 文字で指定してください。`,
    };
  }

  const presetId = raw.presetId;
  if (presetId !== null && (typeof presetId !== "string" || !VALID_PRESET_IDS.has(presetId))) {
    return { ok: false, error: "見本 ID が不正です。" };
  }

  const channelLayout = raw.channelLayout;
  if (typeof channelLayout !== "string" || !VALID_LAYOUTS.has(channelLayout)) {
    return { ok: false, error: "チャンネル構成が不正です。" };
  }

  const trajectoryPreset = raw.trajectoryPreset;
  if (typeof trajectoryPreset !== "string" || !VALID_TRAJECTORIES.has(trajectoryPreset)) {
    return { ok: false, error: "移動軌跡プリセットが不正です。" };
  }

  const checkRange = (key: string, min: number, max: number): number | null => {
    const v = raw[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
      return null;
    }
    return normalizeZero(v);
  };

  const panX = checkRange("panX", -1, 1);
  if (panX === null)
    return { ok: false, error: "左右位置 panX は -1〜1 の有限数値で指定してください。" };

  const panY = checkRange("panY", -1, 1);
  if (panY === null)
    return { ok: false, error: "前後位置 panY は -1〜1 の有限数値で指定してください。" };

  const elevationZ = checkRange("elevationZ", 0, 1);
  if (elevationZ === null) {
    return { ok: false, error: "高さ elevationZ は 0〜1 の有限数値で指定してください。" };
  }

  const spreadPct = checkRange("spreadPct", 0, 100);
  if (spreadPct === null) {
    return { ok: false, error: "広がり spreadPct は 0〜100 の有限数値で指定してください。" };
  }

  const centerDivergencePct = checkRange("centerDivergencePct", 0, 100);
  if (centerDivergencePct === null) {
    return {
      ok: false,
      error: "センター寄与 centerDivergencePct は 0〜100 の有限数値で指定してください。",
    };
  }

  const lfeSendDb = checkRange("lfeSendDb", SPATIAL_LFE_MUTE_DB, 0);
  if (lfeSendDb === null) {
    return {
      ok: false,
      error: `LFE 送信 lfeSendDb は ${SPATIAL_LFE_MUTE_DB}〜0 dB の有限数値で指定してください。`,
    };
  }

  const trajectoryPhase = checkRange("trajectoryPhase", 0, 1);
  if (trajectoryPhase === null) {
    return {
      ok: false,
      error: "移動位相 trajectoryPhase は 0〜1 の有限数値で指定してください。",
    };
  }

  const phaseInvert = raw.phaseInvert;
  if (typeof phaseInvert !== "boolean") {
    return { ok: false, error: "逆位相シミュレーション指定は真偽値で指定してください。" };
  }

  return {
    ok: true,
    value: {
      label: trimmedLabel,
      presetId: presetId as SpatialPresetId | null,
      channelLayout: channelLayout as SpatialChannelLayout,
      panX,
      panY,
      elevationZ,
      spreadPct,
      centerDivergencePct,
      lfeSendDb,
      trajectoryPreset: trajectoryPreset as SpatialTrajectoryPreset,
      trajectoryPhase,
      phaseInvert,
    },
  };
}

/** Deterministic 3D position on the selected trajectory preset at phase t in [0, 1]. */
export function evaluateTrajectoryPoint(
  config: Pick<SpatialPannerConfig, "panX" | "panY" | "elevationZ" | "trajectoryPreset">,
  phase: number,
): SpatialPoint3D {
  const t = clampFinite(phase, 0, 1, 0);
  const baseX = clampFinite(config.panX, -1, 1, 0);
  const baseY = clampFinite(config.panY, -1, 1, 0);
  const baseZ = clampFinite(config.elevationZ, 0, 1, 0);

  switch (config.trajectoryPreset) {
    case "static_point":
      return { x: normalizeZero(baseX), y: normalizeZero(baseY), z: normalizeZero(baseZ) };
    case "orbit_360": {
      const angle = 2 * Math.PI * t;
      const radius = 0.85;
      return {
        x: normalizeZero(roundTo(radius * Math.sin(angle), 12)),
        y: normalizeZero(roundTo(radius * Math.cos(angle), 12)),
        z: normalizeZero(baseZ),
      };
    }
    case "flyby_front_to_rear":
      return {
        x: normalizeZero(roundTo(baseX * 0.2, 12)),
        y: normalizeZero(roundTo(1 - 2 * t, 12)),
        z: normalizeZero(roundTo(Math.sin(Math.PI * t), 12)),
      };
    case "lr_pendulum":
      return {
        x: normalizeZero(roundTo(-Math.cos(2 * Math.PI * t), 12)),
        y: normalizeZero(baseY),
        z: normalizeZero(baseZ),
      };
    case "height_rise":
      return {
        x: normalizeZero(baseX),
        y: normalizeZero(baseY),
        z: normalizeZero(roundTo(t, 12)),
      };
  }
}

function gainToDb(linearGain: number): number {
  if (!Number.isFinite(linearGain) || linearGain <= 1e-6) return -60;
  return clamp(20 * Math.log10(linearGain), -60, 12);
}

function powerToDb(power: number): number {
  if (!Number.isFinite(power) || power <= POWER_FLOOR) return -60;
  return clamp(10 * Math.log10(power), -60, 24);
}

export function evaluateSpatialPanner(config: SpatialPannerConfig): SpatialEvaluationResult {
  const layout = config.channelLayout;
  const pos = evaluateTrajectoryPoint(config, config.trajectoryPhase);
  const u = (pos.x + 1) * 0.5; // 0 (Left) .. 1 (Right)
  const v = (pos.y + 1) * 0.5; // 0 (Rear) .. 1 (Front)
  const z = pos.z; // 0 (Floor) .. 1 (Ceiling)
  const spread = clampFinite(config.spreadPct, 0, 100, 0) / 100;
  const div = clampFinite(config.centerDivergencePct, 0, 100, 0) / 100;
  const centerWeight = (1 - Math.abs(pos.x)) * (1 - div);

  const energies = new Map<SpatialSpeakerId, number>();
  const mainIds = LAYOUT_MAIN_SPEAKERS[layout];
  for (const id of mainIds) energies.set(id, 0);

  if (layout === "stereo_2_0") {
    energies.set("L", 1 - u);
    energies.set("R", u);
  } else if (layout === "surround_5_1") {
    const front = v;
    const rear = 1 - v;
    energies.set("C", front * centerWeight);
    energies.set("L", front * (1 - centerWeight) * (1 - u));
    energies.set("R", front * (1 - centerWeight) * u);
    energies.set("Ls", rear * (1 - u));
    energies.set("Rs", rear * u);
  } else {
    // atmos_7_1_4
    const wF = v >= 0.5 ? 2 * v - 1 : 0;
    const wS = v >= 0.5 ? 2 - 2 * v : 2 * v;
    const wB = v < 0.5 ? 1 - 2 * v : 0;
    const bedMix = 1 - z;
    const topMix = z;

    energies.set("C", bedMix * wF * centerWeight);
    energies.set("L", bedMix * wF * (1 - centerWeight) * (1 - u));
    energies.set("R", bedMix * wF * (1 - centerWeight) * u);
    energies.set("Lss", bedMix * wS * (1 - u));
    energies.set("Rss", bedMix * wS * u);
    energies.set("Lrs", bedMix * wB * (1 - u));
    energies.set("Rrs", bedMix * wB * u);

    energies.set("Ltf", topMix * v * (1 - u));
    energies.set("Rtf", topMix * v * u);
    energies.set("Ltr", topMix * (1 - v) * (1 - u));
    energies.set("Rtr", topMix * (1 - v) * u);
  }

  // Spread blends energy uniformly toward 1 / N_main while strictly preserving sum = 1.0
  const uniformEnergy = 1 / mainIds.length;
  let mainEnergySum = 0;
  let bedEnergySum = 0;
  let topEnergySum = 0;
  let maxSpeakerEnergy = 0;

  const gains = new Map<SpatialSpeakerId, number>();
  for (const id of mainIds) {
    const rawEnergy = energies.get(id) ?? 0;
    const blended = Math.max(0, (1 - spread) * rawEnergy + spread * uniformEnergy);
    energies.set(id, blended);
    mainEnergySum += blended;
    const meta = ALL_SPEAKERS[id];
    if (meta.layer === "top") topEnergySum += blended;
    else bedEnergySum += blended;
    if (blended > maxSpeakerEnergy) maxSpeakerEnergy = blended;
    gains.set(id, Math.sqrt(blended));
  }

  // Independent LFE gain (strictly 0 on stereo_2_0 or when lfeSendDb <= -60)
  const clampedLfeDb = clampFinite(config.lfeSendDb, SPATIAL_LFE_MUTE_DB, 0, SPATIAL_LFE_MUTE_DB);
  const lfeLinearGain =
    layout === "stereo_2_0" || clampedLfeDb <= SPATIAL_LFE_MUTE_DB ? 0 : 10 ** (clampedLfeDb / 20);
  const lfeDb = lfeLinearGain === 0 ? -60 : clampedLfeDb;

  const getG = (id: SpatialSpeakerId): number => gains.get(id) ?? 0;
  const getE = (id: SpatialSpeakerId): number => energies.get(id) ?? 0;

  // Rear / surround energy ratio (for extreme rear concentration warning)
  const rearEnergyRatio =
    layout === "stereo_2_0"
      ? 0
      : layout === "surround_5_1"
        ? getE("Ls") + getE("Rs")
        : getE("Lss") + getE("Rss") + getE("Lrs") + getE("Rrs");

  // ITU-R BS.775 coherent stereo/mono downmix (LFE excluded)
  const rightSign = config.phaseInvert ? -1 : 1;
  let leftDown = 0;
  let rightDown = 0;
  if (layout === "stereo_2_0") {
    leftDown = getG("L");
    rightDown = rightSign * getG("R");
  } else if (layout === "surround_5_1") {
    leftDown = getG("L") + INV_SQRT2 * getG("C") + INV_SQRT2 * getG("Ls");
    rightDown = rightSign * (getG("R") + INV_SQRT2 * getG("Rs")) + INV_SQRT2 * getG("C");
  } else {
    leftDown =
      getG("L") +
      INV_SQRT2 * getG("C") +
      INV_SQRT2 * getG("Lss") +
      INV_SQRT2 * getG("Lrs") +
      INV_SQRT2 * getG("Ltf") +
      INV_SQRT2 * getG("Ltr");
    rightDown =
      rightSign *
        (getG("R") +
          INV_SQRT2 * getG("Rss") +
          INV_SQRT2 * getG("Rrs") +
          INV_SQRT2 * getG("Rtf") +
          INV_SQRT2 * getG("Rtr")) +
      INV_SQRT2 * getG("C");
  }

  const stereoPower = leftDown * leftDown + rightDown * rightDown;
  const monoSample = (leftDown + rightDown) * INV_SQRT2;
  const monoPower = monoSample * monoSample;

  const stereoFolddownDeltaDb = normalizeZero(powerToDb(stereoPower));
  const monoFolddownDeltaDb = normalizeZero(powerToDb(monoPower));
  const downmixPhaseCorrelation =
    stereoPower < ENERGY_EPS ? 0 : clamp((2 * leftDown * rightDown) / stereoPower, -1, 1);

  const failReasons: string[] = [];
  const warnReasons: string[] = [];

  if (downmixPhaseCorrelation < SPATIAL_CORR_FAIL) {
    failReasons.push(
      `逆位相による重大な打ち消しを検出（位相相関 ${roundTo(downmixPhaseCorrelation, 2)}）`,
    );
  }
  if (monoFolddownDeltaDb < SPATIAL_MONO_FAIL_DB) {
    failReasons.push(`モノラル変換で重大な音量落ちを検出（${roundTo(monoFolddownDeltaDb, 1)} dB）`);
  }
  if (layout !== "stereo_2_0" && clampedLfeDb > SPATIAL_LFE_WARN_DB) {
    warnReasons.push(
      `LFE 送りが過大です（${roundTo(clampedLfeDb, 1)} dB > ${SPATIAL_LFE_WARN_DB} dB）`,
    );
  }
  if (
    downmixPhaseCorrelation >= SPATIAL_CORR_FAIL &&
    downmixPhaseCorrelation < SPATIAL_CORR_WARN &&
    Math.abs(leftDown) > 1e-6 &&
    Math.abs(rightDown) > 1e-6
  ) {
    warnReasons.push(`ダウンミックス位相相関が低めです（${roundTo(downmixPhaseCorrelation, 2)}）`);
  }
  if (monoFolddownDeltaDb >= SPATIAL_MONO_FAIL_DB && monoFolddownDeltaDb < SPATIAL_MONO_WARN_DB) {
    warnReasons.push(
      `モノラル変換で中程度の音量落ちがあります（${roundTo(monoFolddownDeltaDb, 1)} dB）`,
    );
  }
  if (layout !== "stereo_2_0" && rearEnergyRatio > SPATIAL_REAR_WARN_RATIO) {
    warnReasons.push(
      `サラウンド後方／側面への集中が高い状態です（${Math.round(rearEnergyRatio * 100)}%）`,
    );
  }

  const downmixStatus: SpatialDownmixStatus =
    failReasons.length > 0 ? "fail" : warnReasons.length > 0 ? "warn" : "pass";

  const speakers: SpatialSpeakerOutput[] = LAYOUT_SPEAKERS[layout].map((id) => {
    const meta = ALL_SPEAKERS[id];
    if (id === "LFE") {
      return {
        ...meta,
        linearGain: lfeLinearGain,
        energy: lfeLinearGain * lfeLinearGain,
        db: normalizeZero(lfeDb),
      };
    }
    const g = getG(id);
    const e = getE(id);
    return {
      ...meta,
      linearGain: g,
      energy: e,
      db: normalizeZero(gainToDb(g)),
    };
  });

  const trajectorySamples: SpatialPoint3D[] = [];
  if (config.trajectoryPreset !== "static_point") {
    const steps = 48;
    for (let i = 0; i <= steps; i += 1) {
      trajectorySamples.push(evaluateTrajectoryPoint(config, i / steps));
    }
  } else {
    trajectorySamples.push(pos);
  }

  return {
    channelLayout: layout,
    position: pos,
    trajectorySamples,
    speakers,
    mainSpeakerCount: mainIds.length,
    mainEnergySum: normalizeZero(mainEnergySum),
    bedEnergySum: normalizeZero(bedEnergySum),
    topEnergySum: normalizeZero(topEnergySum),
    rearEnergyRatio: normalizeZero(rearEnergyRatio),
    maxSpeakerEnergy: normalizeZero(maxSpeakerEnergy),
    lfeLinearGain: normalizeZero(lfeLinearGain),
    lfeDb: normalizeZero(lfeDb),
    stereoLeftDownmix: normalizeZero(leftDown),
    stereoRightDownmix: normalizeZero(rightDown),
    stereoFolddownDeltaDb,
    monoFolddownDeltaDb,
    downmixPhaseCorrelation: normalizeZero(downmixPhaseCorrelation),
    downmixStatus,
    warnings: [...failReasons, ...warnReasons],
  };
}

// ============================================================================
// Strict non-recursive O(N) JSON scanner (no stack overflow, strict escapes)
// ============================================================================

export interface StrictJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export type StrictJsonScanResult =
  { ok: true; value: unknown; nodeCount: number; maxDepth: number } | { ok: false; error: string };

const KEY_FORBIDDEN_SHORT_ESCAPE = new Set(["b", "f", "n", "r", "t"]);
const VALUE_FORBIDDEN_SHORT_ESCAPE = new Set(["b", "f"]);

interface ObjectFrame {
  readonly kind: "object";
  readonly obj: Record<string, unknown>;
  readonly keys: Set<string>;
  state: "keyOrEnd" | "colon" | "value" | "commaOrEnd";
  pendingKey: string;
}

interface ArrayFrame {
  readonly kind: "array";
  readonly arr: unknown[];
  state: "valueOrEnd" | "commaOrEnd";
}

type ParserFrame = ObjectFrame | ArrayFrame;

export function scanStrictJson(
  rawInput: unknown,
  limits: StrictJsonScanLimits = {
    maxBytes: SPATIAL_MAX_PACK_BYTES,
    maxNodes: SPATIAL_MAX_PACK_NODES,
    maxDepth: SPATIAL_MAX_PACK_DEPTH,
  },
): StrictJsonScanResult {
  if (typeof rawInput !== "string") {
    return { ok: false, error: "JSON 入力は文字列である必要があります。" };
  }
  if (rawInput.length === 0) {
    return { ok: false, error: "空の JSON 入力は読み込めません。" };
  }
  // Check UTF-8 byte length BEFORE stripping any leading BOM
  if (utf8ByteLength(rawInput) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes} B UTF-8）を超えています。`,
    };
  }

  // Strip ONLY a single leading U+FEFF BOM
  const src = rawInput.charCodeAt(0) === 0xfeff ? rawInput.slice(1) : rawInput;
  if (src.length === 0) {
    return { ok: false, error: "BOM のみの入力は読み込めません。" };
  }
  if (src.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "二重 BOM は許可されていません。" };
  }

  const len = src.length;
  let i = 0;
  let nodeCount = 0;
  let maxDepthSeen = 0;
  const stack: ParserFrame[] = [];
  let hasRoot = false;
  let rootValue: unknown;

  const isWs = (code: number): boolean =>
    code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

  const skipWs = (): void => {
    while (i < len && isWs(src.charCodeAt(i))) i += 1;
  };

  const countNode = (delta = 1): string | null => {
    nodeCount += delta;
    if (nodeCount > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes}）を超えています。`;
    }
    return null;
  };

  const readHex4 = (): number | null => {
    if (i + 4 > len) return null;
    let val = 0;
    for (let k = 0; k < 4; k += 1) {
      const c = src.charCodeAt(i + k);
      let d = -1;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x37;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x57;
      if (d < 0) return null;
      val = (val << 4) | d;
    }
    i += 4;
    return val;
  };

  const parseString = (
    isKey: boolean,
  ): { ok: true; value: string } | { ok: false; error: string } => {
    if (src.charCodeAt(i) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符がありません。" };
    }
    i += 1;
    let out = "";
    while (i < len) {
      const code = src.charCodeAt(i);
      if (code === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
        return { ok: false, error: "文字列内に許可されない制御文字または内部 BOM があります。" };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < len ? src.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "文字列内に孤立サロゲートがあります。" };
        }
        out += src[i] + src[i + 1];
        i += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "文字列内に孤立サロゲートがあります。" };
      }
      if (code === 0x5c) {
        i += 1;
        if (i >= len) return { ok: false, error: "不完全なエスケープシーケンスです。" };
        const esc = src[i];
        i += 1;
        if (isKey && KEY_FORBIDDEN_SHORT_ESCAPE.has(esc)) {
          return { ok: false, error: `キー内の短縮エスケープ \\${esc} は禁止されています。` };
        }
        if (!isKey && VALUE_FORBIDDEN_SHORT_ESCAPE.has(esc)) {
          return { ok: false, error: `値内の短縮エスケープ \\${esc} は禁止されています。` };
        }
        switch (esc) {
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "/":
            out += "/";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            const cu = readHex4();
            if (cu === null) {
              return { ok: false, error: "不正な \\uXXXX エスケープです。" };
            }
            if (cu <= 0x1f || (cu >= 0x7f && cu <= 0x9f) || cu === 0xfeff) {
              return {
                ok: false,
                error: "エスケープされた制御文字または内部 BOM は禁止されています。",
              };
            }
            if (cu >= 0xd800 && cu <= 0xdbff) {
              if (i + 2 > len || src[i] !== "\\" || src[i + 1] !== "u") {
                return { ok: false, error: "孤立上位サロゲートエスケープは禁止されています。" };
              }
              i += 2;
              const low = readHex4();
              if (low === null || low < 0xdc00 || low > 0xdfff) {
                return { ok: false, error: "不正なサロゲートペアエスケープです。" };
              }
              out += String.fromCharCode(cu, low);
            } else if (cu >= 0xdc00 && cu <= 0xdfff) {
              return { ok: false, error: "孤立下位サロゲートエスケープは禁止されています。" };
            } else {
              out += String.fromCharCode(cu);
            }
            break;
          }
          default:
            return { ok: false, error: `未知のエスケープシーケンス \\${esc} です。` };
        }
        continue;
      }
      out += src[i];
      i += 1;
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): { ok: true; value: number } | { ok: false; error: string } => {
    const start = i;
    if (src[i] === "-") i += 1;
    if (i >= len) return { ok: false, error: "数値が途中で終了しています。" };
    if (src[i] === "0") {
      i += 1;
      if (i < len && src[i] >= "0" && src[i] <= "9") {
        return { ok: false, error: "先頭ゼロ数値は許可されていません。" };
      }
    } else if (src[i] >= "1" && src[i] <= "9") {
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    } else {
      return { ok: false, error: "数値形式が不正です。" };
    }
    if (i < len && src[i] === ".") {
      i += 1;
      if (i >= len || src[i] < "0" || src[i] > "9") {
        return { ok: false, error: "小数部がありません。" };
      }
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    }
    if (i < len && (src[i] === "e" || src[i] === "E")) {
      i += 1;
      if (i < len && (src[i] === "+" || src[i] === "-")) i += 1;
      if (i >= len || src[i] < "0" || src[i] > "9") {
        return { ok: false, error: "指数部がありません。" };
      }
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    }
    const token = src.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `有限でない数値は許可されていません: ${token}` };
    }
    return { ok: true, value: normalizeZero(num) };
  };

  const attachValue = (val: unknown): string | null => {
    if (stack.length === 0) {
      rootValue = val;
      hasRoot = true;
      return null;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      top.obj[top.pendingKey] = val;
      top.state = "commaOrEnd";
    } else {
      top.arr.push(val);
      top.state = "commaOrEnd";
    }
    return null;
  };

  const startValue = (): { ok: true } | { ok: false; error: string } => {
    skipWs();
    if (i >= len) return { ok: false, error: "値が期待される位置で入力が終了しています。" };
    const ch = src[i];
    if (ch === "{") {
      const nextDepth = stack.length + 1;
      if (nextDepth > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        keys: new Set(),
        state: "keyOrEnd",
        pendingKey: "",
      });
      return { ok: true };
    }
    if (ch === "[") {
      const nextDepth = stack.length + 1;
      if (nextDepth > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 1;
      stack.push({ kind: "array", arr: [], state: "valueOrEnd" });
      return { ok: true };
    }
    if (ch === '"') {
      const s = parseString(false);
      if (!s.ok) return s;
      const err = countNode();
      if (err) return { ok: false, error: err };
      attachValue(s.value);
      return { ok: true };
    }
    if (ch === "t" && src.startsWith("true", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 4;
      attachValue(true);
      return { ok: true };
    }
    if (ch === "f" && src.startsWith("false", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 5;
      attachValue(false);
      return { ok: true };
    }
    if (ch === "n" && src.startsWith("null", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 4;
      attachValue(null);
      return { ok: true };
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const n = parseNumber();
      if (!n.ok) return n;
      const err = countNode();
      if (err) return { ok: false, error: err };
      attachValue(n.value);
      return { ok: true };
    }
    return { ok: false, error: `予期しないトークン '${ch}' が検出されました。` };
  };

  const first = startValue();
  if (!first.ok) return first;

  while (stack.length > 0) {
    skipWs();
    if (i >= len) return { ok: false, error: "JSON が閉じられる前に入力が終了しました。" };
    const top = stack[stack.length - 1];
    const ch = src[i];

    if (top.kind === "object") {
      if (top.state === "keyOrEnd") {
        if (ch === "}") {
          i += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (ch !== '"') {
          return { ok: false, error: "オブジェクトキーが文字列ではありません。" };
        }
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes;
        const decodedKey = keyRes.value;
        if (POLLUTED_KEYS.has(decodedKey) || decodedKey === QUARANTINE_MARKER_KEY) {
          return { ok: false, error: `禁止キーが含まれています: ${decodedKey}` };
        }
        if (top.keys.has(decodedKey)) {
          return { ok: false, error: `重複キーが検出されました: ${decodedKey}` };
        }
        top.keys.add(decodedKey);
        top.pendingKey = decodedKey;
        top.state = "colon";
        continue;
      }
      if (top.state === "colon") {
        if (ch !== ":") return { ok: false, error: "キーの後に ':' がありません。" };
        i += 1;
        top.state = "value";
        const valRes = startValue();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.state === "commaOrEnd") {
        if (ch === "}") {
          i += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (ch === ",") {
          i += 1;
          skipWs();
          if (i >= len || src[i] === "}") {
            return { ok: false, error: "末尾カンマは許可されていません。" };
          }
          top.state = "keyOrEnd";
          continue;
        }
        return { ok: false, error: "オブジェクト内に ',' または '}' が必要です。" };
      }
    } else {
      if (top.state === "valueOrEnd") {
        if (ch === "]") {
          i += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        const valRes = startValue();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.state === "commaOrEnd") {
        if (ch === "]") {
          i += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        if (ch === ",") {
          i += 1;
          skipWs();
          if (i >= len || src[i] === "]") {
            return { ok: false, error: "末尾カンマは許可されていません。" };
          }
          top.state = "valueOrEnd";
          continue;
        }
        return { ok: false, error: "配列内に ',' または ']' が必要です。" };
      }
    }
  }

  skipWs();
  if (i !== len || !hasRoot) {
    return { ok: false, error: "JSON 末尾に不要な文字が存在します。" };
  }

  return { ok: true, value: rootValue, nodeCount, maxDepth: maxDepthSeen };
}

// ============================================================================
// Pack import / export (JSON, CSV, Markdown, SVG)
// ============================================================================

export function exportSpatialPackJson(config: SpatialPannerConfig, scopeKey: string): string {
  const safeCfg = cloneSpatialConfig(config);
  const safeScope = stripUnsafeChars(scopeKey).slice(0, 256) || "__default__";
  const payload = {
    format: SPATIAL_PACK_FORMAT,
    version: SPATIAL_PACK_VERSION,
    simulationNotice: SPATIAL_SIMULATION_NOTICE,
    scopeKey: safeScope,
    config: safeCfg,
  };
  return JSON.stringify(payload, null, 2);
}

export function importSpatialPackJson(
  rawJson: unknown,
): { ok: true; value: SpatialPannerConfig } | { ok: false; error: string } {
  const scan = scanStrictJson(rawJson, {
    maxBytes: SPATIAL_MAX_PACK_BYTES,
    maxNodes: SPATIAL_MAX_PACK_NODES,
    maxDepth: SPATIAL_MAX_PACK_DEPTH,
  });
  if (!scan.ok) return scan;
  if (!isPlainObject(scan.value)) {
    return { ok: false, error: "設定パックはオブジェクト形式である必要があります。" };
  }
  const obj = scan.value;
  for (const k of Object.keys(obj)) {
    if (k !== "scopeKey" && !ALLOWED_PACK_KEYS.has(k)) {
      return { ok: false, error: `設定パックに未知のキーがあります: ${k}` };
    }
  }
  if (obj.format !== SPATIAL_PACK_FORMAT) {
    return { ok: false, error: "設定パックの format が一致しません。" };
  }
  if (obj.version !== SPATIAL_PACK_VERSION) {
    return { ok: false, error: "設定パックの version が一致しません。" };
  }
  if (typeof obj.simulationNotice !== "string" || obj.simulationNotice.length === 0) {
    return { ok: false, error: "シミュレーション注記が欠落しています。" };
  }
  if (Object.hasOwn(obj, "scopeKey") && typeof obj.scopeKey !== "string") {
    return { ok: false, error: "scopeKey が文字列ではありません。" };
  }
  return validateSpatialConfig(obj.config);
}

// Single-pass regex protecting leading https?://... while scrubbing local paths
const SINGLE_PASS_PATH_SCRUB_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/(?:localhost)?\/[^\s"'<>]*|\/Users\/[^\s"'<>]*|\/home\/[^\s"'<>]*|[A-Za-z]:[\\/][^\s"'<>]*)/gi;

export function scrubLocalPaths(text: string): string {
  return text.replace(SINGLE_PASS_PATH_SCRUB_RE, (_full, urlGroup: string | undefined) =>
    urlGroup ? urlGroup : "[path]",
  );
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

function isInvisibleOrCtrlCode(code: number, includeExtendedMd: boolean): boolean {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (
    code === 0x00a0 ||
    (code >= 0x200b && code <= 0x200d) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  ) {
    return true;
  }
  if (
    includeExtendedMd &&
    (code === 0x00ad ||
      code === 0x034f ||
      code === 0x1680 ||
      code === 0x180e ||
      (code >= 0x2061 && code <= 0x2064))
  ) {
    return true;
  }
  return false;
}

function stripLeadingInvisibleOrCtrl(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // Never skip TAB (0x09), LF (0x0a), or CR (0x0d)
    if (code === 0x09 || code === 0x0a || code === 0x0d) break;
    if (code === 0x20 || isInvisibleOrCtrlCode(code, false)) {
      idx += 1;
    } else {
      break;
    }
  }
  return text.slice(idx);
}

function stripMarkdownInvisibleChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (!isInvisibleOrCtrlCode(code, true)) {
      out += text[i];
    }
  }
  return out;
}

function formatMetric(val: number, digits = 2): string {
  return Number.isFinite(val) ? String(roundTo(val, digits)) : "—";
}

function escapeCsvCell(raw: string): string {
  const withoutBom = raw.replace(/\uFEFF/g, "");
  const scrubbed = scrubLocalPaths(withoutBom);
  const needsFormulaGuard = (() => {
    if (scrubbed.length === 0) return false;
    if (PURE_NEGATIVE_NUMBER_RE.test(scrubbed)) return false;
    const lead = scrubbed[0];
    if (lead === "\t" || lead === "\r" || lead === "\n") return true;
    const stripped = stripLeadingInvisibleOrCtrl(scrubbed);
    if (stripped.length === 0) return false;
    const eff = stripped[0];
    return (
      eff === "\t" ||
      eff === "\r" ||
      eff === "\n" ||
      eff === "=" ||
      eff === "+" ||
      eff === "-" ||
      eff === "@"
    );
  })();
  const guarded = needsFormulaGuard ? `'${scrubbed}` : scrubbed;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function exportSpatialCsv(
  config: SpatialPannerConfig,
  evaluation: SpatialEvaluationResult,
  scopeKey: string,
): string {
  const rows: string[][] = [
    ["項目", "値", "単位 / 注記"],
    ["注記", SPATIAL_SIMULATION_NOTICE, ""],
    ["スコープ", scopeKey, ""],
    ["設定ラベル", config.label, ""],
    ["チャンネル構成", SPATIAL_LAYOUT_LABELS[config.channelLayout], config.channelLayout],
    ["移動軌跡", SPATIAL_TRAJECTORY_LABELS[config.trajectoryPreset], config.trajectoryPreset],
    ["移動位相", formatMetric(config.trajectoryPhase, 3), "0..1"],
    ["現在座標 X", formatMetric(evaluation.position.x, 3), "-1..1"],
    ["現在座標 Y", formatMetric(evaluation.position.y, 3), "-1..1"],
    ["現在座標 Z", formatMetric(evaluation.position.z, 3), "0..1"],
    ["広がり", formatMetric(config.spreadPct, 1), "%"],
    ["センター寄与", formatMetric(config.centerDivergencePct, 1), "%"],
    ["LFE 送信", formatMetric(config.lfeSendDb, 1), "dB"],
    ["逆位相テスト", config.phaseInvert ? "有効" : "無効", ""],
    ["メイン二乗和", formatMetric(evaluation.mainEnergySum, 4), "期待値 1.0"],
    ["ステレオ変換レベル変化", formatMetric(evaluation.stereoFolddownDeltaDb, 2), "dB"],
    ["モノラル変換レベル変化", formatMetric(evaluation.monoFolddownDeltaDb, 2), "dB"],
    ["ダウンミックス位相相関", formatMetric(evaluation.downmixPhaseCorrelation, 3), "-1..1"],
    ["ダウンミックス判定", evaluation.downmixStatus, evaluation.warnings.join(" / ") || "正常"],
    [],
    ["スピーカー", "層", "線形ゲイン", "エネルギー", "出力(dB)"],
  ];
  for (const sp of evaluation.speakers) {
    rows.push([
      sp.label,
      sp.layer,
      formatMetric(sp.linearGain, 4),
      formatMetric(sp.energy, 4),
      formatMetric(sp.db, 2),
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  colon: ":",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const MD_DANGEROUS_SCHEME_RE = /(?:javascript|data|vbscript|file)\s*:/i;

function decodeEntitiesOnce(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code >= 0xd800 && code <= 0xdfff) return "";
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code >= 0xd800 && code <= 0xdfff) return "";
        return String.fromCodePoint(code);
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower] : full;
  });
}

function sanitizeMarkdownText(
  raw: string,
): { ok: true; text: string } | { ok: false; error: string } {
  // 1. Scrub local paths FIRST
  let cur = scrubLocalPaths(raw);
  // 2. Iteratively decode HTML entities + strip invisible/C0/C1/surrogates (max 8 iterations)
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const decoded = decodeEntitiesOnce(cur);
    const cleaned = stripMarkdownInvisibleChars(decoded);
    if (MD_DANGEROUS_SCHEME_RE.test(cleaned)) {
      return {
        ok: false,
        error: "Markdown 書き出しで危険なスキームが検出されたため遮断しました。",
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
      error: "Markdown 書き出しの文字参照正規化が収束しなかったため遮断しました。",
    };
  }
  // 3. Neutralize newlines & escape markdown/HTML special characters including < and >
  const flat = cur.replace(/[\r\n]+/g, " ");
  const escaped = flat.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (ch) => `\\${ch}`);
  return { ok: true, text: escaped };
}

export function exportSpatialMarkdown(
  config: SpatialPannerConfig,
  evaluation: SpatialEvaluationResult,
  scopeKey: string,
): { ok: true; markdown: string } | { ok: false; error: string } {
  const safeLabel = sanitizeMarkdownText(config.label);
  if (!safeLabel.ok) return safeLabel;
  const safeScope = sanitizeMarkdownText(scopeKey);
  if (!safeScope.ok) return safeScope;

  const warningText =
    evaluation.warnings.length > 0 ? evaluation.warnings.join(" / ") : "警告なし（正常）";
  const safeWarning = sanitizeMarkdownText(warningText);
  if (!safeWarning.ok) return safeWarning;

  const lines: string[] = [
    "# 空間オーディオ 3D サラウンドパンナー 仕様書",
    "",
    `- 注記: ${SPATIAL_SIMULATION_NOTICE}`,
    `- スコープ: ${safeScope.text}`,
    `- 設定ラベル: ${safeLabel.text}`,
    `- チャンネル構成: ${SPATIAL_LAYOUT_LABELS[config.channelLayout]}`,
    `- 移動軌跡: ${SPATIAL_TRAJECTORY_LABELS[config.trajectoryPreset]}（位相 ${formatMetric(config.trajectoryPhase, 3)}）`,
    `- 現在座標 (X/Y/Z): ${formatMetric(evaluation.position.x, 3)} / ${formatMetric(evaluation.position.y, 3)} / ${formatMetric(evaluation.position.z, 3)}`,
    `- 広がり: ${formatMetric(config.spreadPct, 1)}% / センター寄与: ${formatMetric(config.centerDivergencePct, 1)}% / LFE: ${formatMetric(config.lfeSendDb, 1)} dB`,
    `- 逆位相シミュレーション: ${config.phaseInvert ? "有効" : "無効"}`,
    `- メイン二乗和（エネルギー保存）: ${formatMetric(evaluation.mainEnergySum, 4)}`,
    `- ステレオ変換レベル変化: ${formatMetric(evaluation.stereoFolddownDeltaDb, 2)} dB`,
    `- モノラル変換レベル変化: ${formatMetric(evaluation.monoFolddownDeltaDb, 2)} dB`,
    `- ダウンミックス位相相関: ${formatMetric(evaluation.downmixPhaseCorrelation, 3)}`,
    `- ダウンミックス判定: ${evaluation.downmixStatus}（${safeWarning.text}）`,
    "",
    "| スピーカー | 層 | 線形ゲイン | エネルギー | 出力(dB) |",
    "| :--- | :--- | ---: | ---: | ---: |",
  ];
  for (const sp of evaluation.speakers) {
    lines.push(
      `| ${sp.label} | ${sp.layer} | ${formatMetric(sp.linearGain, 4)} | ${formatMetric(sp.energy, 4)} | ${formatMetric(sp.db, 2)} |`,
    );
  }
  return { ok: true, markdown: lines.join("\n") };
}

function escapeXml(raw: string): string {
  return stripUnsafeChars(scrubLocalPaths(raw))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildSvgPath(points: ReadonlyArray<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  return points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${roundTo(pt.x, 1)},${roundTo(pt.y, 1)}`)
    .join(" ");
}

export const SPATIAL_SVG_WIDTH = 640;
export const SPATIAL_SVG_HEIGHT = 280;

/**
 * Exports a self-contained SVG combining Top-Down (X/Y) and Elevation (Y/Z) stage views.
 * Strictly resolved HEX colors only (zero `var(--`, zero `url(`, zero `<clipPath`).
 */
export function exportSpatialStageSvg(
  config: SpatialPannerConfig,
  evaluation: SpatialEvaluationResult,
  theme: "dark" | "light" = "dark",
): string {
  const palette =
    theme === "light"
      ? {
          bg: "#f6f8fb",
          card: "#ffffff",
          border: "#cbd5e1",
          grid: "#e2e8f0",
          text: "#0f172a",
          muted: "#475569",
          bed: "#1d4ed8",
          top: "#6d28d9",
          lfe: "#b45309",
          traj: "#0284c7",
          source: "#dc2626",
          ok: "#15803d",
          warn: "#b45309",
          fail: "#b91c1c",
        }
      : {
          bg: "#101216",
          card: "#1e2024",
          border: "#343841",
          grid: "#2b2f37",
          text: "#e6e8ec",
          muted: "#939aa9",
          bed: "#4b8df8",
          top: "#c084fc",
          lfe: "#d9a441",
          traj: "#38bdf8",
          source: "#f07171",
          ok: "#3fb97a",
          warn: "#d9a441",
          fail: "#e05a5a",
        };

  const statusColor =
    evaluation.downmixStatus === "fail"
      ? palette.fail
      : evaluation.downmixStatus === "warn"
        ? palette.warn
        : palette.ok;

  // Top-down box: x=20..300, y=54..254 (size 280x200)
  const tdX0 = 36;
  const tdY0 = 56;
  const tdW = 248;
  const tdH = 192;
  const mapTopX = (x: number) => tdX0 + (clampFinite(x, -1, 1, 0) + 1) * 0.5 * tdW;
  const mapTopY = (y: number) => tdY0 + (1 - clampFinite(y, -1, 1, 0)) * 0.5 * tdH;

  // Elevation side box: x=336..620, y=56..248
  const elX0 = 356;
  const elY0 = 56;
  const elW = 248;
  const elH = 192;
  const mapElX = (y: number) => elX0 + (clampFinite(y, -1, 1, 0) + 1) * 0.5 * elW; // Rear->Front
  const mapElY = (z: number) => elY0 + (1 - clampFinite(z, 0, 1, 0)) * elH;

  const tdTraj = buildSvgPath(
    evaluation.trajectorySamples.map((p) => ({ x: mapTopX(p.x), y: mapTopY(p.y) })),
  );
  const elTraj = buildSvgPath(
    evaluation.trajectorySamples.map((p) => ({ x: mapElX(p.y), y: mapElY(p.z) })),
  );

  const spColor = (layer: "bed" | "top" | "lfe") =>
    layer === "top" ? palette.top : layer === "lfe" ? palette.lfe : palette.bed;

  const tdSpeakers = evaluation.speakers
    .map((sp) => {
      const cx = roundTo(mapTopX(sp.x), 1);
      const cy = roundTo(mapTopY(sp.y), 1);
      const ringR = roundTo(6 + sp.linearGain * 14, 1);
      const c = spColor(sp.layer);
      return `<circle cx="${cx}" cy="${cy}" r="${ringR}" fill="none" stroke="${c}" stroke-width="1.2" opacity="${roundTo(0.25 + sp.linearGain * 0.7, 2)}" /><circle cx="${cx}" cy="${cy}" r="3.5" fill="${c}" /><text x="${cx}" y="${roundTo(cy - 8, 1)}" text-anchor="middle" fill="${palette.text}" font-size="10" font-family="sans-serif">${escapeXml(sp.label)}</text>`;
    })
    .join("");

  const elSpeakers = evaluation.speakers
    .map((sp) => {
      const cx = roundTo(mapElX(sp.y), 1);
      const cy = roundTo(mapElY(sp.z), 1);
      const ringR = roundTo(5 + sp.linearGain * 11, 1);
      const c = spColor(sp.layer);
      return `<circle cx="${cx}" cy="${cy}" r="${ringR}" fill="none" stroke="${c}" stroke-width="1.2" opacity="${roundTo(0.25 + sp.linearGain * 0.7, 2)}" /><circle cx="${cx}" cy="${cy}" r="3" fill="${c}" />`;
    })
    .join("");

  const srcTdX = roundTo(mapTopX(evaluation.position.x), 1);
  const srcTdY = roundTo(mapTopY(evaluation.position.y), 1);
  const srcElX = roundTo(mapElX(evaluation.position.y), 1);
  const srcElY = roundTo(mapElY(evaluation.position.z), 1);

  const ariaLabel = escapeXml(`${config.label} - ${SPATIAL_SIMULATION_NOTICE}`);
  const titleText = escapeXml(
    `${config.label} (${SPATIAL_LAYOUT_LABELS[config.channelLayout]}) / 判定: ${evaluation.downmixStatus.toUpperCase()}`,
  );
  const noticeText = escapeXml(SPATIAL_SIMULATION_NOTICE);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SPATIAL_SVG_WIDTH} ${SPATIAL_SVG_HEIGHT}" width="${SPATIAL_SVG_WIDTH}" height="${SPATIAL_SVG_HEIGHT}" role="img" aria-label="${ariaLabel}">`,
    `<title>${titleText} - ${noticeText}</title>`,
    `<rect x="0" y="0" width="${SPATIAL_SVG_WIDTH}" height="${SPATIAL_SVG_HEIGHT}" fill="${palette.bg}" />`,
    `<text x="20" y="22" fill="${palette.text}" font-size="12" font-family="sans-serif" font-weight="600">${titleText}</text>`,
    `<text x="20" y="38" fill="${palette.muted}" font-size="10" font-family="sans-serif">${noticeText}</text>`,
    `<circle cx="604" cy="20" r="6" fill="${statusColor}" />`,
    `<rect x="20" y="48" width="280" height="212" rx="4" fill="${palette.card}" stroke="${palette.border}" stroke-width="1" />`,
    `<line x1="${tdX0}" y1="${roundTo(tdY0 + tdH / 2, 1)}" x2="${tdX0 + tdW}" y2="${roundTo(tdY0 + tdH / 2, 1)}" stroke="${palette.grid}" stroke-dasharray="3 3" />`,
    `<line x1="${roundTo(tdX0 + tdW / 2, 1)}" y1="${tdY0}" x2="${roundTo(tdX0 + tdW / 2, 1)}" y2="${tdY0 + tdH}" stroke="${palette.grid}" stroke-dasharray="3 3" />`,
    `<text x="${tdX0}" y="256" fill="${palette.muted}" font-size="10" font-family="sans-serif">俯瞰 (X/Y) FRONT↑</text>`,
    evaluation.trajectorySamples.length > 1
      ? `<path d="${tdTraj}" fill="none" stroke="${palette.traj}" stroke-width="1.5" stroke-dasharray="4 3" />`
      : "",
    tdSpeakers,
    `<circle cx="${srcTdX}" cy="${srcTdY}" r="6" fill="${palette.source}" stroke="${palette.text}" stroke-width="1.5" />`,
    `<rect x="340" y="48" width="280" height="212" rx="4" fill="${palette.card}" stroke="${palette.border}" stroke-width="1" />`,
    `<line x1="${elX0}" y1="${roundTo(elY0 + elH / 2, 1)}" x2="${elX0 + elW}" y2="${roundTo(elY0 + elH / 2, 1)}" stroke="${palette.grid}" stroke-dasharray="3 3" />`,
    `<line x1="${roundTo(elX0 + elW / 2, 1)}" y1="${elY0}" x2="${roundTo(elX0 + elW / 2, 1)}" y2="${elY0 + elH}" stroke="${palette.grid}" stroke-dasharray="3 3" />`,
    `<text x="${elX0}" y="256" fill="${palette.muted}" font-size="10" font-family="sans-serif">側面高さ (Y/Z) REAR← →FRONT</text>`,
    evaluation.trajectorySamples.length > 1
      ? `<path d="${elTraj}" fill="none" stroke="${palette.traj}" stroke-width="1.5" stroke-dasharray="4 3" />`
      : "",
    elSpeakers,
    `<circle cx="${srcElX}" cy="${srcElY}" r="6" fill="${palette.source}" stroke="${palette.text}" stroke-width="1.5" />`,
    `<text x="20" y="274" fill="${palette.muted}" font-size="10" font-family="sans-serif">Σg²=${formatMetric(evaluation.mainEnergySum, 4)} / Stereo ${formatMetric(evaluation.stereoFolddownDeltaDb, 1)} dB / Mono ${formatMetric(evaluation.monoFolddownDeltaDb, 1)} dB / 相関 ${formatMetric(evaluation.downmixPhaseCorrelation, 2)}</text>`,
    `</svg>`,
  ].join("");
}
