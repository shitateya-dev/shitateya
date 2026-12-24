/**
 * Issue #1319: ITU-R BT.1702 / Ofcom / NAB Japan / Strict Kids
 * Photosensitive Epilepsy (PSE) Flash, Saturated Red Flash & Spatial Stripe QC Engine.
 * Pure TypeScript domain module (zero DOM, zero storage, zero React).
 */

export const PSE_PACK_SCHEMA = "shitateya.pse_flash_qc_pack";
export const PSE_PACK_VERSION = 1;
export const PSE_STORAGE_SCHEMA = "shitateya.pse_flash_qc_storage";
export const PSE_STORAGE_VERSION = 1;

export const PSE_MAX_PACK_BYTES = 1_048_576; // 1 MiB
export const PSE_MAX_PACK_NODES = 10_000;
export const PSE_MAX_PACK_DEPTH = 16;

export const PSE_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB
export const PSE_MAX_STORAGE_NODES = 100_000;
export const PSE_MAX_STORAGE_DEPTH = 16;

export const PSE_UNDO_LIMIT = 50;
export const PSE_MIN_FRAMES = 2;
export const PSE_MAX_FRAMES = 600;
export const PSE_MAX_LABEL_LENGTH = 80;
export const PSE_CSV_BOM = "\uFEFF";

export const PSE_ALLOWED_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;
export type PseFps = (typeof PSE_ALLOWED_FPS)[number];

export const PSE_PROFILE_IDS = ["itu_bt1702", "nab_japan", "strict_kids"] as const;
export type PseProfileId = (typeof PSE_PROFILE_IDS)[number];

export const PSE_SAMPLE_IDS = [
  "normal_drama",
  "anime_battle_flash",
  "saturated_red_flash",
  "concert_strobe",
  "high_contrast_stripes",
  "mitigated_safe_cut",
] as const;
export type PseSampleId = (typeof PSE_SAMPLE_IDS)[number];

export type PseOverallStatus = "pass" | "warn" | "fail";
export type PseViolationType =
  "luminance_flash" | "red_flash" | "continuous_strobe" | "spatial_stripe";
export type PseSeverity = "warn" | "fail";

export interface PseProfileDefinition {
  readonly id: PseProfileId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly maxFlashRateHz: number;
  readonly warnFlashRateHz: number;
  readonly minAffectedAreaPct: number;
  readonly minLuminanceDelta: number;
  readonly maxDarkerLuminance: number;
  readonly minRedRatio: number;
  readonly minRedScore: number;
  readonly redWarnFlashes: number;
  readonly redFailFlashes: number;
  readonly redFailInclusive: boolean;
  readonly strobeMinSeconds: number;
  readonly strobeMinRateHz: number;
  readonly strobeRateStrict: boolean;
  readonly consecutiveWarnSeconds: number;
  readonly minStripePairs: number;
  readonly minStripeContrastPct: number;
  readonly minStripeAreaPct: number;
}

export const PSE_PROFILES: readonly PseProfileDefinition[] = [
  {
    id: "itu_bt1702",
    label: "国際放送 ITU-R BT.1702 / Ofcom",
    shortLabel: "ITU-R BT.1702",
    description: "最大 3 flashes/sec・面積 >= 25%・ΔL >= 0.10（暗側 <= 0.80）・飽和赤 >= 0.80",
    maxFlashRateHz: 3,
    warnFlashRateHz: 3,
    minAffectedAreaPct: 25,
    minLuminanceDelta: 0.1,
    maxDarkerLuminance: 0.8,
    minRedRatio: 0.8,
    minRedScore: 20,
    redWarnFlashes: 2,
    redFailFlashes: 3,
    redFailInclusive: false, // > 3 fail
    strobeMinSeconds: 1.5,
    strobeMinRateHz: 3,
    strobeRateStrict: true, // > 3
    consecutiveWarnSeconds: 1.0,
    minStripePairs: 5,
    minStripeContrastPct: 50,
    minStripeAreaPct: 25,
  },
  {
    id: "nab_japan",
    label: "日本民放連 NAB（アニメ・地上波）",
    shortLabel: "日本民放連 NAB",
    description: "最大 3 flashes/sec・面積 >= 20%・飽和赤 >= 0.75（連続監視強化）・縞対比 >= 40%",
    maxFlashRateHz: 3,
    warnFlashRateHz: 2.5,
    minAffectedAreaPct: 20,
    minLuminanceDelta: 0.1,
    maxDarkerLuminance: 0.8,
    minRedRatio: 0.75,
    minRedScore: 18,
    redWarnFlashes: 2,
    redFailFlashes: 3,
    redFailInclusive: true, // >= 3 fail
    strobeMinSeconds: 1.0,
    strobeMinRateHz: 3,
    strobeRateStrict: false, // >= 3
    consecutiveWarnSeconds: 0.75,
    minStripePairs: 5,
    minStripeContrastPct: 40,
    minStripeAreaPct: 20,
  },
  {
    id: "strict_kids",
    label: "キッズ・教育向け厳格基準",
    shortLabel: "キッズ厳格",
    description: "最大 2 flashes/sec・面積 >= 15%・ΔL >= 0.08（暗側 <= 0.85）・飽和赤 >= 0.72",
    maxFlashRateHz: 2,
    warnFlashRateHz: 2,
    minAffectedAreaPct: 15,
    minLuminanceDelta: 0.08,
    maxDarkerLuminance: 0.85,
    minRedRatio: 0.72,
    minRedScore: 15,
    redWarnFlashes: 1,
    redFailFlashes: 2,
    redFailInclusive: true, // >= 2 fail
    strobeMinSeconds: 1.0,
    strobeMinRateHz: 2,
    strobeRateStrict: false, // >= 2
    consecutiveWarnSeconds: 0.5,
    minStripePairs: 4,
    minStripeContrastPct: 35,
    minStripeAreaPct: 15,
  },
] as const;

export const PSE_SAMPLE_DEFINITIONS: readonly {
  readonly id: PseSampleId;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "normal_drama", label: "通常ドラマ", description: "緩やかな輝度変化のみ（合格基準）" },
  {
    id: "anime_battle_flash",
    label: "戦闘エフェクト点滅",
    description: "雷撃・爆発の高頻度明暗反転（輝度違反）",
  },
  {
    id: "saturated_red_flash",
    label: "飽和赤フラッシュ",
    description: "強い赤色の急激な点滅（赤フラッシュ違反）",
  },
  {
    id: "concert_strobe",
    label: "ライブストロボ",
    description: "2.5 秒以上続く高速明滅（連続ストロボ違反）",
  },
  {
    id: "high_contrast_stripes",
    label: "高コントラスト縞模様",
    description: "細密な高対比縞の広面積表示（空間縞違反）",
  },
  {
    id: "mitigated_safe_cut",
    label: "軽減適用済み安全カット",
    description: "元映像は違反・自動軽減適用により合格へ遷移",
  },
] as const;

export interface PseFrameEntry {
  readonly frameIndex: number;
  readonly luminance: number;
  readonly redNorm: number;
  readonly greenNorm: number;
  readonly blueNorm: number;
  readonly affectedAreaPct: number;
  readonly stripePairs: number;
  readonly stripeContrastPct: number;
}

export interface PseMitigationSettings {
  readonly mitigationEnabled: boolean;
  readonly mitigationStrengthPct: number;
  readonly maxLuminanceDelta: number;
  readonly redDesaturatePct: number;
}

export interface PseFlashQcConfig {
  readonly label: string;
  readonly profileId: PseProfileId;
  readonly sampleId: PseSampleId | "custom";
  readonly fps: PseFps;
  readonly frames: readonly PseFrameEntry[];
  readonly mitigation: PseMitigationSettings;
}

export interface PseViolationInterval {
  readonly id: string;
  readonly type: PseViolationType;
  readonly severity: PseSeverity;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly startTimecode: string;
  readonly endTimecode: string;
  readonly peakValue: number;
  readonly maxAffectedAreaPct: number;
  readonly message: string;
}

export interface PseWindowSample {
  readonly frameIndex: number;
  readonly luminance: number;
  readonly flashRateHz: number;
  readonly redFlashRateHz: number;
  readonly isViolation: boolean;
  readonly isWarning: boolean;
}

export interface PsePassResult {
  readonly overallStatus: PseOverallStatus;
  readonly profileId: PseProfileId;
  readonly fps: PseFps;
  readonly frameCount: number;
  readonly durationSec: number;
  readonly maxFlashRateHz: number;
  readonly maxLumFlashRateHz: number;
  readonly maxRedFlashRateHz: number;
  readonly maxAffectedAreaPct: number;
  readonly peakLuminanceDelta: number;
  readonly peakRedScore: number;
  readonly stripeViolationFrames: number;
  readonly failCount: number;
  readonly warnCount: number;
  readonly violations: readonly PseViolationInterval[];
  readonly timeline: readonly PseWindowSample[];
  readonly evaluatedFrames: readonly PseFrameEntry[];
}

export interface PseQcEvaluation {
  readonly profile: PseProfileDefinition;
  readonly before: PsePassResult;
  readonly after: PsePassResult;
  readonly statusTransition: string;
  readonly violationReduction: number;
  readonly flashRateReductionHz: number;
  readonly redScoreReduction: number;
  readonly mitigationActive: boolean;
}

export type PseValidationResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export const PSE_FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

export const PSE_PROTO_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const textEncoder = new TextEncoder();

export const PSE_SVG_COLORS = {
  bgPanel: "#1e2024",
  bgSurface: "#25282e",
  meterWell: "#101216",
  borderDefault: "#343841",
  textPrimary: "#e6e8ec",
  textSecondary: "#b0b6c2",
  accentFocus: "#4b8df8",
  statusOk: "#3fb97a",
  statusWarn: "#d9a441",
  statusDanger: "#e05a5a",
} as const;

export const PSE_NUMERIC_BOUNDS = {
  frameIndex: { min: 0, max: 599, integer: true },
  luminance: { min: 0, max: 1, integer: false },
  redNorm: { min: 0, max: 1, integer: false },
  greenNorm: { min: 0, max: 1, integer: false },
  blueNorm: { min: 0, max: 1, integer: false },
  affectedAreaPct: { min: 0, max: 100, integer: false },
  stripePairs: { min: 0, max: 32, integer: true },
  stripeContrastPct: { min: 0, max: 100, integer: false },
  mitigationStrengthPct: { min: 0, max: 100, integer: false },
  maxLuminanceDelta: { min: 0.05, max: 0.3, integer: false },
  redDesaturatePct: { min: 0, max: 100, integer: false },
} as const;

export type PseNumericField = keyof typeof PSE_NUMERIC_BOUNDS;

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

export function roundTo(n: number, digits = 3): number {
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return normalizeZero(Math.round(n * factor) / factor);
}

export function clampFinite(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return normalizeZero(fallback);
  if (n < min) return normalizeZero(min);
  if (n > max) return normalizeZero(max);
  return normalizeZero(n);
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function isForbiddenPseScopeKey(key: string): boolean {
  return PSE_FORBIDDEN_KEYS.has(key);
}

export function normalizeProjectScopeKey(raw?: string | null): string {
  if (typeof raw !== "string") return "__default__";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "__default__";
  return trimmed;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function hasDisallowedControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

export function validatePseLabel(raw: unknown): PseValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  // Check raw BEFORE trim() to catch leading/trailing control chars & lone surrogates
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに不正な文字（孤立サロゲート）が含まれています。" };
  }
  if (hasDisallowedControlChars(raw)) {
    return { ok: false, error: "ラベルに制御文字や改行を含めることはできません。" };
  }
  if (raw.length > PSE_MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `ラベルは ${PSE_MAX_LABEL_LENGTH} 文字以内で入力してください。`,
    };
  }
  return { ok: true, value: raw };
}

export function validatePseNumericField(
  field: PseNumericField,
  raw: number,
): PseValidationResult<number> {
  const b = PSE_NUMERIC_BOUNDS[field];
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${field} は有限な数値で入力してください。` };
  }
  if (b.integer && !Number.isInteger(raw)) {
    return { ok: false, error: `${field} は整数で入力してください。` };
  }
  if (raw < b.min || raw > b.max) {
    return { ok: false, error: `${field} は ${b.min}〜${b.max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(raw) };
}

export function isValidPseFps(fps: unknown): fps is PseFps {
  return (
    typeof fps === "number" &&
    Number.isFinite(fps) &&
    (PSE_ALLOWED_FPS as readonly number[]).includes(fps)
  );
}

export function isValidPseProfileId(id: unknown): id is PseProfileId {
  return typeof id === "string" && (PSE_PROFILE_IDS as readonly string[]).includes(id);
}

export function isValidPseSampleId(id: unknown): id is PseSampleId {
  return typeof id === "string" && (PSE_SAMPLE_IDS as readonly string[]).includes(id);
}

export function getPseProfile(id: PseProfileId): PseProfileDefinition {
  const found = PSE_PROFILES.find((p) => p.id === id);
  return found ?? PSE_PROFILES[0];
}

export function formatTimecode(frameIndex: number, fps: PseFps): string {
  const safeFrame = Number.isFinite(frameIndex) ? Math.max(0, Math.floor(frameIndex)) : 0;
  const nominalFps = Math.max(1, Math.round(isValidPseFps(fps) ? fps : 24));
  const ff = safeFrame % nominalFps;
  const totalSec = Math.floor(safeFrame / nominalFps);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function clonePseFrame(f: PseFrameEntry): PseFrameEntry {
  return {
    frameIndex: normalizeZero(f.frameIndex),
    luminance: normalizeZero(f.luminance),
    redNorm: normalizeZero(f.redNorm),
    greenNorm: normalizeZero(f.greenNorm),
    blueNorm: normalizeZero(f.blueNorm),
    affectedAreaPct: normalizeZero(f.affectedAreaPct),
    stripePairs: normalizeZero(f.stripePairs),
    stripeContrastPct: normalizeZero(f.stripeContrastPct),
  };
}

export function clonePseConfig(c: PseFlashQcConfig): PseFlashQcConfig {
  return {
    label: c.label,
    profileId: c.profileId,
    sampleId: c.sampleId,
    fps: c.fps,
    frames: c.frames.map(clonePseFrame),
    mitigation: {
      mitigationEnabled: Boolean(c.mitigation.mitigationEnabled),
      mitigationStrengthPct: normalizeZero(c.mitigation.mitigationStrengthPct),
      maxLuminanceDelta: normalizeZero(c.mitigation.maxLuminanceDelta),
      redDesaturatePct: normalizeZero(c.mitigation.redDesaturatePct),
    },
  };
}

export function arePseConfigsEqual(a: PseFlashQcConfig, b: PseFlashQcConfig): boolean {
  if (
    a.label !== b.label ||
    a.profileId !== b.profileId ||
    a.sampleId !== b.sampleId ||
    a.fps !== b.fps ||
    a.mitigation.mitigationEnabled !== b.mitigation.mitigationEnabled ||
    a.mitigation.mitigationStrengthPct !== b.mitigation.mitigationStrengthPct ||
    a.mitigation.maxLuminanceDelta !== b.mitigation.maxLuminanceDelta ||
    a.mitigation.redDesaturatePct !== b.mitigation.redDesaturatePct ||
    a.frames.length !== b.frames.length
  ) {
    return false;
  }
  for (let i = 0; i < a.frames.length; i += 1) {
    const fa = a.frames[i];
    const fb = b.frames[i];
    if (
      fa.frameIndex !== fb.frameIndex ||
      fa.luminance !== fb.luminance ||
      fa.redNorm !== fb.redNorm ||
      fa.greenNorm !== fb.greenNorm ||
      fa.blueNorm !== fb.blueNorm ||
      fa.affectedAreaPct !== fb.affectedAreaPct ||
      fa.stripePairs !== fb.stripePairs ||
      fa.stripeContrastPct !== fb.stripeContrastPct
    ) {
      return false;
    }
  }
  return true;
}

function makeNeutralFrame(frameIndex: number, lum: number, areaPct: number): PseFrameEntry {
  const v = roundTo(clampFinite(lum, 0, 1, 0), 3);
  return {
    frameIndex,
    luminance: v,
    redNorm: v,
    greenNorm: v,
    blueNorm: v,
    affectedAreaPct: roundTo(clampFinite(areaPct, 0, 100, 0), 2),
    stripePairs: 0,
    stripeContrastPct: 0,
  };
}

export function buildSampleFrames(sampleId: PseSampleId): PseFrameEntry[] {
  switch (sampleId) {
    case "normal_drama": {
      const frames: PseFrameEntry[] = [];
      for (let i = 0; i < 48; i += 1) {
        const lum = 0.28 + 0.12 * (0.5 + 0.5 * Math.sin((i / 47) * Math.PI * 2));
        frames.push(makeNeutralFrame(i, lum, 18));
      }
      return frames;
    }
    case "anime_battle_flash": {
      const frames: PseFrameEntry[] = [];
      for (let i = 0; i < 48; i += 1) {
        const active = i >= 4 && i <= 34;
        const lum = active ? (Math.floor(i / 2) % 2 === 0 ? 0.08 : 0.92) : 0.25;
        frames.push(makeNeutralFrame(i, lum, active ? 62 : 10));
      }
      return frames;
    }
    case "saturated_red_flash": {
      const frames: PseFrameEntry[] = [];
      for (let i = 0; i < 48; i += 1) {
        const active = i >= 4 && i <= 36;
        const isRed = active && Math.floor(i / 2) % 2 === 0;
        if (isRed) {
          frames.push({
            frameIndex: i,
            luminance: roundTo(0.2126 * 0.96 + 0.7152 * 0.04 + 0.0722 * 0.04, 3),
            redNorm: 0.96,
            greenNorm: 0.04,
            blueNorm: 0.04,
            affectedAreaPct: 58,
            stripePairs: 0,
            stripeContrastPct: 0,
          });
        } else {
          frames.push(makeNeutralFrame(i, active ? 0.08 : 0.22, active ? 58 : 12));
        }
      }
      return frames;
    }
    case "concert_strobe": {
      const frames: PseFrameEntry[] = [];
      for (let i = 0; i < 96; i += 1) {
        const isBright = Math.floor(i / 2) % 2 === 0;
        frames.push(makeNeutralFrame(i, isBright ? 0.95 : 0.05, 82));
      }
      return frames;
    }
    case "high_contrast_stripes": {
      const frames: PseFrameEntry[] = [];
      for (let i = 0; i < 48; i += 1) {
        const active = i >= 8 && i <= 36;
        frames.push({
          frameIndex: i,
          luminance: 0.48,
          redNorm: 0.48,
          greenNorm: 0.48,
          blueNorm: 0.48,
          affectedAreaPct: active ? 48 : 10,
          stripePairs: active ? 10 : 0,
          stripeContrastPct: active ? 85 : 0,
        });
      }
      return frames;
    }
    case "mitigated_safe_cut": {
      const frames: PseFrameEntry[] = [];
      for (let i = 0; i < 48; i += 1) {
        const active = i >= 6 && i <= 28;
        const lum = active ? (Math.floor(i / 2) % 2 === 0 ? 0.14 : 0.86) : 0.35;
        frames.push(makeNeutralFrame(i, lum, active ? 48 : 10));
      }
      return frames;
    }
  }
}

export function createSampleConfig(
  sampleId: PseSampleId,
  profileId: PseProfileId = "itu_bt1702",
  fps: PseFps = 24,
): PseFlashQcConfig {
  const meta = PSE_SAMPLE_DEFINITIONS.find((s) => s.id === sampleId) ?? PSE_SAMPLE_DEFINITIONS[0];
  const mitigation: PseMitigationSettings =
    sampleId === "mitigated_safe_cut"
      ? {
          mitigationEnabled: true,
          mitigationStrengthPct: 100,
          maxLuminanceDelta: 0.06,
          redDesaturatePct: 80,
        }
      : {
          mitigationEnabled: false,
          mitigationStrengthPct: 75,
          maxLuminanceDelta: 0.08,
          redDesaturatePct: 60,
        };
  return {
    label: meta.label,
    profileId,
    sampleId,
    fps,
    frames: buildSampleFrames(sampleId),
    mitigation,
  };
}

export function createDefaultPseConfig(): PseFlashQcConfig {
  return createSampleConfig("normal_drama", "itu_bt1702", 24);
}

export function validatePseFrame(raw: unknown): PseValidationResult<PseFrameEntry> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "フレームエントリはオブジェクトで指定してください。" };
  }
  const fi = validatePseNumericField("frameIndex", raw.frameIndex as number);
  if (!fi.ok) return fi;
  const lum = validatePseNumericField("luminance", raw.luminance as number);
  if (!lum.ok) return lum;
  const r = validatePseNumericField("redNorm", raw.redNorm as number);
  if (!r.ok) return r;
  const g = validatePseNumericField("greenNorm", raw.greenNorm as number);
  if (!g.ok) return g;
  const b = validatePseNumericField("blueNorm", raw.blueNorm as number);
  if (!b.ok) return b;
  const area = validatePseNumericField("affectedAreaPct", raw.affectedAreaPct as number);
  if (!area.ok) return area;
  const sp = validatePseNumericField("stripePairs", raw.stripePairs as number);
  if (!sp.ok) return sp;
  const sc = validatePseNumericField("stripeContrastPct", raw.stripeContrastPct as number);
  if (!sc.ok) return sc;
  return {
    ok: true,
    value: {
      frameIndex: fi.value,
      luminance: lum.value,
      redNorm: r.value,
      greenNorm: g.value,
      blueNorm: b.value,
      affectedAreaPct: area.value,
      stripePairs: sp.value,
      stripeContrastPct: sc.value,
    },
  };
}

export function validatePseFrames(raw: unknown): PseValidationResult<PseFrameEntry[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "フレーム列は配列で指定してください。" };
  }
  if (raw.length < PSE_MIN_FRAMES) {
    return {
      ok: false,
      error: `フレームは最低 ${PSE_MIN_FRAMES} 件必要です。`,
    };
  }
  if (raw.length > PSE_MAX_FRAMES) {
    return {
      ok: false,
      error: `フレーム数は最大 ${PSE_MAX_FRAMES} 件までです。`,
    };
  }
  const seen = new Set<number>();
  const out: PseFrameEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const res = validatePseFrame(raw[i]);
    if (!res.ok) {
      return { ok: false, error: `フレーム ${i + 1}: ${res.error}` };
    }
    if (seen.has(res.value.frameIndex)) {
      return {
        ok: false,
        error: `フレーム番号 ${res.value.frameIndex} が重複しています。`,
      };
    }
    seen.add(res.value.frameIndex);
    out.push(res.value);
  }
  out.sort((a, b) => a.frameIndex - b.frameIndex);
  return { ok: true, value: out };
}

export function validatePseConfig(raw: unknown): PseValidationResult<PseFlashQcConfig> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "設定オブジェクトの形式が不正です。" };
  }
  const labelRes = validatePseLabel(raw.label);
  if (!labelRes.ok) return labelRes;
  if (!isValidPseProfileId(raw.profileId)) {
    return { ok: false, error: "未知の放送・配信基準プロファイル ID です。" };
  }
  const sampleId = raw.sampleId;
  if (sampleId !== "custom" && !isValidPseSampleId(sampleId)) {
    return { ok: false, error: "未知のシーン見本 ID です。" };
  }
  if (!isValidPseFps(raw.fps)) {
    return { ok: false, error: "対応していないフレームレート（FPS）です。" };
  }
  const framesRes = validatePseFrames(raw.frames);
  if (!framesRes.ok) return framesRes;
  if (!isPlainObject(raw.mitigation)) {
    return { ok: false, error: "軽減設定オブジェクトの形式が不正です。" };
  }
  const mit = raw.mitigation;
  if (typeof mit.mitigationEnabled !== "boolean") {
    return { ok: false, error: "軽減有効フラグは真偽値で指定してください。" };
  }
  const strength = validatePseNumericField(
    "mitigationStrengthPct",
    mit.mitigationStrengthPct as number,
  );
  if (!strength.ok) return strength;
  const maxDelta = validatePseNumericField("maxLuminanceDelta", mit.maxLuminanceDelta as number);
  if (!maxDelta.ok) return maxDelta;
  const redDesat = validatePseNumericField("redDesaturatePct", mit.redDesaturatePct as number);
  if (!redDesat.ok) return redDesat;

  return {
    ok: true,
    value: {
      label: labelRes.value,
      profileId: raw.profileId,
      sampleId,
      fps: raw.fps,
      frames: framesRes.value,
      mitigation: {
        mitigationEnabled: mit.mitigationEnabled,
        mitigationStrengthPct: strength.value,
        maxLuminanceDelta: maxDelta.value,
        redDesaturatePct: redDesat.value,
      },
    },
  };
}

function computeRedRatio(f: PseFrameEntry): number {
  const sum = f.redNorm + f.greenNorm + f.blueNorm;
  if (!Number.isFinite(sum) || sum <= 0) return 0;
  return f.redNorm / sum;
}

function computeRedScore(prev: PseFrameEntry, curr: PseFrameEntry): number {
  const prevTerm = prev.redNorm - prev.greenNorm - prev.blueNorm;
  const currTerm = curr.redNorm - curr.greenNorm - curr.blueNorm;
  return normalizeZero(320 * Math.abs(currTerm - prevTerm));
}

interface TransitionEvent {
  readonly frameIndex: number;
  readonly dir: 1 | -1;
  readonly areaPct: number;
  readonly magnitude: number;
}

function countOpposingFlashes(events: readonly TransitionEvent[]): number {
  if (events.length === 0) return 0;
  let reversals = 0;
  let prevDir = events[0].dir;
  for (let i = 1; i < events.length; i += 1) {
    if (events[i].dir !== prevDir) {
      reversals += 1;
      prevDir = events[i].dir;
    }
  }
  return Math.ceil(reversals / 2);
}

function mergeContinuousRanges(
  frameIndices: readonly number[],
  maxGap = 1,
): { start: number; end: number }[] {
  if (frameIndices.length === 0) return [];
  const ranges: { start: number; end: number }[] = [];
  let start = frameIndices[0];
  let end = frameIndices[0];
  for (let i = 1; i < frameIndices.length; i += 1) {
    const idx = frameIndices[i];
    if (idx <= end + maxGap) {
      end = idx;
    } else {
      ranges.push({ start, end });
      start = idx;
      end = idx;
    }
  }
  ranges.push({ start, end });
  return ranges;
}

export function applyPseMitigation(
  frames: readonly PseFrameEntry[],
  mitigation: PseMitigationSettings,
  profile: PseProfileDefinition,
): PseFrameEntry[] {
  const sorted = [...frames].map(clonePseFrame).sort((a, b) => a.frameIndex - b.frameIndex);
  const strength = clampFinite(mitigation.mitigationStrengthPct, 0, 100, 0) / 100;
  const desat = clampFinite(mitigation.redDesaturatePct, 0, 100, 0) / 100;
  const maxDelta = clampFinite(mitigation.maxLuminanceDelta, 0.05, 0.3, 0.08);
  const active = mitigation.mitigationEnabled && (strength > 0 || desat > 0);
  if (!active) return sorted;

  const out: PseFrameEntry[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const f = sorted[i];
    let r = f.redNorm;
    let g = f.greenNorm;
    let b = f.blueNorm;
    let lum = f.luminance;
    let stripeContrastPct = f.stripeContrastPct;

    if (desat > 0) {
      const redRatio = computeRedRatio(f);
      if (redRatio >= Math.max(0.45, profile.minRedRatio - 0.15)) {
        const neutral = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = r + (neutral - r) * desat;
        g = g + (neutral - g) * desat;
        b = b + (neutral - b) * desat;
        const bt709 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lum = lum + (bt709 - lum) * desat;
      }
    }

    if (strength > 0) {
      if (out.length > 0) {
        const prev = out[out.length - 1];
        const delta = lum - prev.luminance;
        const clampedDelta = clampFinite(delta, -maxDelta, maxDelta, 0);
        const targetLum = prev.luminance + clampedDelta;
        lum = lum + (targetLum - lum) * strength;
        if (Math.abs(delta) > maxDelta) {
          const rgbScale =
            prev.luminance > 0.001 && f.luminance > 0.001
              ? clampFinite(lum / f.luminance, 0, 2, 1)
              : 1;
          r = clampFinite(r * rgbScale, 0, 1, r);
          g = clampFinite(g * rgbScale, 0, 1, g);
          b = clampFinite(b * rgbScale, 0, 1, b);
        }
      }
      if (f.stripePairs >= profile.minStripePairs) {
        stripeContrastPct = f.stripeContrastPct * (1 - strength * 0.65);
      }
    }

    out.push({
      frameIndex: f.frameIndex,
      luminance: roundTo(clampFinite(lum, 0, 1, f.luminance), 3),
      redNorm: roundTo(clampFinite(r, 0, 1, f.redNorm), 3),
      greenNorm: roundTo(clampFinite(g, 0, 1, f.greenNorm), 3),
      blueNorm: roundTo(clampFinite(b, 0, 1, f.blueNorm), 3),
      affectedAreaPct: f.affectedAreaPct,
      stripePairs: f.stripePairs,
      stripeContrastPct: roundTo(clampFinite(stripeContrastPct, 0, 100, f.stripeContrastPct), 2),
    });
  }
  return out;
}

export function evaluatePseFrames(
  frames: readonly PseFrameEntry[],
  profile: PseProfileDefinition,
  fps: PseFps,
): PsePassResult {
  const sorted = [...frames].map(clonePseFrame).sort((a, b) => a.frameIndex - b.frameIndex);
  const safeFps: PseFps = isValidPseFps(fps) ? fps : 24;
  const nominalFps = Math.max(1, Math.round(safeFps));
  const windowFrames = nominalFps;

  const lumEvents: TransitionEvent[] = [];
  const redEvents: TransitionEvent[] = [];
  const mergedEventsByFrame = new Map<number, TransitionEvent>();

  let lastLumDir: 1 | -1 | 0 = 0;
  let lastRedDir: 1 | -1 | 0 = 0;
  let peakLumDelta = 0;
  let peakRedScore = 0;
  let maxAreaPct = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const curr = sorted[i];
    if (curr.affectedAreaPct > maxAreaPct) maxAreaPct = curr.affectedAreaPct;
    if (i === 0) continue;
    const prev = sorted[i - 1];
    const areaPct = Math.max(prev.affectedAreaPct, curr.affectedAreaPct);

    const deltaL = curr.luminance - prev.luminance;
    const absDeltaL = Math.abs(deltaL);
    if (absDeltaL > peakLumDelta) peakLumDelta = absDeltaL;
    const darker = Math.min(prev.luminance, curr.luminance);
    if (
      absDeltaL >= profile.minLuminanceDelta &&
      darker <= profile.maxDarkerLuminance &&
      areaPct >= profile.minAffectedAreaPct
    ) {
      const dir: 1 | -1 = deltaL > 0 ? 1 : -1;
      // Preserve lastLumDir across flat frames to prevent false-pass gaps
      if (dir !== lastLumDir || lumEvents.length === 0) {
        const ev: TransitionEvent = {
          frameIndex: curr.frameIndex,
          dir,
          areaPct,
          magnitude: absDeltaL,
        };
        lumEvents.push(ev);
        mergedEventsByFrame.set(curr.frameIndex, ev);
        lastLumDir = dir;
      }
    }

    const prevRedRatio = computeRedRatio(prev);
    const currRedRatio = computeRedRatio(curr);
    const redScore = computeRedScore(prev, curr);
    const hasSaturatedRed =
      prevRedRatio >= profile.minRedRatio || currRedRatio >= profile.minRedRatio;
    if (hasSaturatedRed && redScore > peakRedScore) peakRedScore = redScore;
    if (
      hasSaturatedRed &&
      redScore >= profile.minRedScore &&
      areaPct >= profile.minAffectedAreaPct
    ) {
      const dRgb =
        curr.redNorm -
        curr.greenNorm -
        curr.blueNorm -
        (prev.redNorm - prev.greenNorm - prev.blueNorm);
      const redDir: 1 | -1 = dRgb >= 0 ? 1 : -1;
      if (redDir !== lastRedDir || redEvents.length === 0) {
        const ev: TransitionEvent = {
          frameIndex: curr.frameIndex,
          dir: redDir,
          areaPct,
          magnitude: redScore,
        };
        redEvents.push(ev);
        if (!mergedEventsByFrame.has(curr.frameIndex)) {
          mergedEventsByFrame.set(curr.frameIndex, ev);
        }
        lastRedDir = redDir;
      }
    }
  }

  const mergedEvents = Array.from(mergedEventsByFrame.values()).sort(
    (a, b) => a.frameIndex - b.frameIndex,
  );

  const timeline: PseWindowSample[] = [];
  let maxLumFlashRate = 0;
  let maxRedFlashRate = 0;
  let maxCombinedFlashRate = 0;

  const lumFailFrames: number[] = [];
  const lumWarnFrames: number[] = [];
  const redFailFrames: number[] = [];
  const redWarnFrames: number[] = [];
  const strobeQualifyingFrames: number[] = [];
  const highDensityWarnFrames: number[] = [];

  for (const frame of sorted) {
    const wEnd = frame.frameIndex;
    const wStartExclusive = wEnd - windowFrames;
    const winLum = lumEvents.filter((e) => e.frameIndex > wStartExclusive && e.frameIndex <= wEnd);
    const winRed = redEvents.filter((e) => e.frameIndex > wStartExclusive && e.frameIndex <= wEnd);
    const winMerged = mergedEvents.filter(
      (e) => e.frameIndex > wStartExclusive && e.frameIndex <= wEnd,
    );

    const lumFlashes = countOpposingFlashes(winLum);
    const redFlashes = countOpposingFlashes(winRed);
    const mergedFlashes = countOpposingFlashes(winMerged);
    const combinedFlashes = Math.max(lumFlashes, redFlashes, mergedFlashes);

    if (lumFlashes > maxLumFlashRate) maxLumFlashRate = lumFlashes;
    if (redFlashes > maxRedFlashRate) maxRedFlashRate = redFlashes;
    if (combinedFlashes > maxCombinedFlashRate) maxCombinedFlashRate = combinedFlashes;

    const lumFail = lumFlashes > profile.maxFlashRateHz;
    const lumWarn = !lumFail && lumFlashes >= profile.warnFlashRateHz;
    const redFail = profile.redFailInclusive
      ? redFlashes >= profile.redFailFlashes
      : redFlashes > profile.redFailFlashes;
    const redWarn = !redFail && redFlashes >= profile.redWarnFlashes;

    if (lumFail) lumFailFrames.push(wEnd);
    else if (lumWarn) lumWarnFrames.push(wEnd);

    if (redFail) redFailFrames.push(wEnd);
    else if (redWarn) redWarnFrames.push(wEnd);

    const strobeHit = profile.strobeRateStrict
      ? combinedFlashes > profile.strobeMinRateHz
      : combinedFlashes >= profile.strobeMinRateHz;
    if (strobeHit) strobeQualifyingFrames.push(wEnd);
    if (combinedFlashes >= profile.warnFlashRateHz) highDensityWarnFrames.push(wEnd);

    timeline.push({
      frameIndex: wEnd,
      luminance: frame.luminance,
      flashRateHz: combinedFlashes,
      redFlashRateHz: redFlashes,
      isViolation: lumFail || redFail,
      isWarning: !lumFail && !redFail && (lumWarn || redWarn),
    });
  }

  const violations: PseViolationInterval[] = [];
  let seq = 1;

  for (const r of mergeContinuousRanges(lumFailFrames, 2)) {
    const area = Math.max(
      ...sorted
        .filter((f) => f.frameIndex >= r.start && f.frameIndex <= r.end)
        .map((f) => f.affectedAreaPct),
    );
    const peak = Math.max(
      ...timeline
        .filter((t) => t.frameIndex >= r.start && t.frameIndex <= r.end)
        .map((t) => t.flashRateHz),
    );
    violations.push({
      id: `v-${seq++}`,
      type: "luminance_flash",
      severity: "fail",
      startFrame: r.start,
      endFrame: r.end,
      startTimecode: formatTimecode(r.start, safeFps),
      endTimecode: formatTimecode(r.end, safeFps),
      peakValue: normalizeZero(peak),
      maxAffectedAreaPct: roundTo(area, 1),
      message: `輝度点滅が上限（${profile.maxFlashRateHz} Hz）を超過（最大 ${peak} Hz）`,
    });
  }

  for (const r of mergeContinuousRanges(lumWarnFrames, 2)) {
    const area = Math.max(
      ...sorted
        .filter((f) => f.frameIndex >= r.start && f.frameIndex <= r.end)
        .map((f) => f.affectedAreaPct),
    );
    const peak = Math.max(
      ...timeline
        .filter((t) => t.frameIndex >= r.start && t.frameIndex <= r.end)
        .map((t) => t.flashRateHz),
    );
    violations.push({
      id: `v-${seq++}`,
      type: "luminance_flash",
      severity: "warn",
      startFrame: r.start,
      endFrame: r.end,
      startTimecode: formatTimecode(r.start, safeFps),
      endTimecode: formatTimecode(r.end, safeFps),
      peakValue: normalizeZero(peak),
      maxAffectedAreaPct: roundTo(area, 1),
      message: `輝度点滅が警戒水準（${profile.warnFlashRateHz} Hz 以上）に接近（最大 ${peak} Hz）`,
    });
  }

  for (const r of mergeContinuousRanges(redFailFrames, 2)) {
    const area = Math.max(
      ...sorted
        .filter((f) => f.frameIndex >= r.start && f.frameIndex <= r.end)
        .map((f) => f.affectedAreaPct),
    );
    const peak = Math.max(
      ...timeline
        .filter((t) => t.frameIndex >= r.start && t.frameIndex <= r.end)
        .map((t) => t.redFlashRateHz),
    );
    violations.push({
      id: `v-${seq++}`,
      type: "red_flash",
      severity: "fail",
      startFrame: r.start,
      endFrame: r.end,
      startTimecode: formatTimecode(r.start, safeFps),
      endTimecode: formatTimecode(r.end, safeFps),
      peakValue: normalizeZero(peak),
      maxAffectedAreaPct: roundTo(area, 1),
      message: `飽和赤フラッシュ違反（最大 ${peak} Hz・赤遷移スコア ${roundTo(peakRedScore, 1)}）`,
    });
  }

  for (const r of mergeContinuousRanges(redWarnFrames, 2)) {
    const area = Math.max(
      ...sorted
        .filter((f) => f.frameIndex >= r.start && f.frameIndex <= r.end)
        .map((f) => f.affectedAreaPct),
    );
    const peak = Math.max(
      ...timeline
        .filter((t) => t.frameIndex >= r.start && t.frameIndex <= r.end)
        .map((t) => t.redFlashRateHz),
    );
    violations.push({
      id: `v-${seq++}`,
      type: "red_flash",
      severity: "warn",
      startFrame: r.start,
      endFrame: r.end,
      startTimecode: formatTimecode(r.start, safeFps),
      endTimecode: formatTimecode(r.end, safeFps),
      peakValue: normalizeZero(peak),
      maxAffectedAreaPct: roundTo(area, 1),
      message: `飽和赤フラッシュ警戒（最大 ${peak} Hz・基準超過に注意）`,
    });
  }

  const minStrobeSpan = Math.max(1, Math.round(safeFps * profile.strobeMinSeconds));
  for (const r of mergeContinuousRanges(strobeQualifyingFrames, 2)) {
    const span = r.end - r.start + 1;
    if (span >= minStrobeSpan) {
      const area = Math.max(
        ...sorted
          .filter((f) => f.frameIndex >= r.start && f.frameIndex <= r.end)
          .map((f) => f.affectedAreaPct),
      );
      const peak = Math.max(
        ...timeline
          .filter((t) => t.frameIndex >= r.start && t.frameIndex <= r.end)
          .map((t) => t.flashRateHz),
      );
      violations.push({
        id: `v-${seq++}`,
        type: "continuous_strobe",
        severity: "fail",
        startFrame: r.start,
        endFrame: r.end,
        startTimecode: formatTimecode(r.start, safeFps),
        endTimecode: formatTimecode(r.end, safeFps),
        peakValue: normalizeZero(peak),
        maxAffectedAreaPct: roundTo(area, 1),
        message: `連続ストロボ超過（${roundTo(span / safeFps, 2)} 秒継続・最大 ${peak} Hz）`,
      });
    }
  }

  const stripeFrames = sorted
    .filter(
      (f) =>
        f.stripePairs >= profile.minStripePairs &&
        f.stripeContrastPct >= profile.minStripeContrastPct &&
        f.affectedAreaPct >= profile.minStripeAreaPct,
    )
    .map((f) => f.frameIndex);

  for (const r of mergeContinuousRanges(stripeFrames, 1)) {
    const slice = sorted.filter((f) => f.frameIndex >= r.start && f.frameIndex <= r.end);
    const area = Math.max(...slice.map((f) => f.affectedAreaPct));
    const maxContrast = Math.max(...slice.map((f) => f.stripeContrastPct));
    const maxPairs = Math.max(...slice.map((f) => f.stripePairs));
    violations.push({
      id: `v-${seq++}`,
      type: "spatial_stripe",
      severity: "fail",
      startFrame: r.start,
      endFrame: r.end,
      startTimecode: formatTimecode(r.start, safeFps),
      endTimecode: formatTimecode(r.end, safeFps),
      peakValue: roundTo(maxContrast, 1),
      maxAffectedAreaPct: roundTo(area, 1),
      message: `空間縞模様違反（最大 ${maxPairs} 対・コントラスト ${roundTo(maxContrast, 1)}%）`,
    });
  }

  const minConsecutiveWarn = Math.max(1, Math.round(safeFps * profile.consecutiveWarnSeconds));
  const hasConsecutiveWarn = mergeContinuousRanges(highDensityWarnFrames, 1).some(
    (r) => r.end - r.start + 1 >= minConsecutiveWarn,
  );

  const failCount = violations.filter((v) => v.severity === "fail").length;
  const warnCount = violations.filter((v) => v.severity === "warn").length;
  const overallStatus: PseOverallStatus =
    failCount > 0 ? "fail" : warnCount > 0 || hasConsecutiveWarn ? "warn" : "pass";

  const minIdx = sorted[0]?.frameIndex ?? 0;
  const maxIdx = sorted[sorted.length - 1]?.frameIndex ?? 0;
  const durationSec = roundTo(Math.max(0, maxIdx - minIdx + 1) / safeFps, 3);

  return {
    overallStatus,
    profileId: profile.id,
    fps: safeFps,
    frameCount: sorted.length,
    durationSec,
    maxFlashRateHz: normalizeZero(maxCombinedFlashRate),
    maxLumFlashRateHz: normalizeZero(maxLumFlashRate),
    maxRedFlashRateHz: normalizeZero(maxRedFlashRate),
    maxAffectedAreaPct: roundTo(maxAreaPct, 1),
    peakLuminanceDelta: roundTo(peakLumDelta, 3),
    peakRedScore: roundTo(peakRedScore, 1),
    stripeViolationFrames: stripeFrames.length,
    failCount,
    warnCount,
    violations,
    timeline,
    evaluatedFrames: sorted,
  };
}

export function evaluatePseFlashQc(config: PseFlashQcConfig): PseQcEvaluation {
  const profile = getPseProfile(config.profileId);
  const before = evaluatePseFrames(config.frames, profile, config.fps);
  const strength = clampFinite(config.mitigation.mitigationStrengthPct, 0, 100, 0);
  const desat = clampFinite(config.mitigation.redDesaturatePct, 0, 100, 0);
  const mitigationActive = config.mitigation.mitigationEnabled && (strength > 0 || desat > 0);
  const afterFrames = applyPseMitigation(config.frames, config.mitigation, profile);
  const after = mitigationActive ? evaluatePseFrames(afterFrames, profile, config.fps) : before;

  const statusLabel = (s: PseOverallStatus) =>
    s === "pass" ? "PASS" : s === "warn" ? "WARN" : "FAIL";

  return {
    profile,
    before,
    after,
    statusTransition: `${statusLabel(before.overallStatus)} -> ${statusLabel(after.overallStatus)}`,
    violationReduction: normalizeZero(before.failCount - after.failCount),
    flashRateReductionHz: roundTo(before.maxFlashRateHz - after.maxFlashRateHz, 2),
    redScoreReduction: roundTo(before.peakRedScore - after.peakRedScore, 1),
    mitigationActive,
  };
}

// ============================================================
// Strict JSON Scanner (BOM-before-byte-check, key escapes,
// control/0x7F..0x9F/0xFEFF, lone surrogates, dup decoded keys,
// pollution keys, overflow 1e309, __quarantined policy separation)
// ============================================================

export interface StrictJsonScanOptions {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly allowTopLevelQuarantine: boolean;
}

export function scanStrictJsonText(
  rawText: string,
  options: StrictJsonScanOptions,
): PseValidationResult<unknown> {
  if (typeof rawText !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません。" };
  }
  // Check UTF-8 byte boundary BEFORE stripping BOM
  if (utf8ByteLength(rawText) > options.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${options.maxBytes} バイト）を超えています。`,
    };
  }
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  if (text.trim().length === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }

  let pos = 0;
  let nodes = 0;
  const len = text.length;

  const bumpNode = (): string | null => {
    nodes += 1;
    if (nodes > options.maxNodes) {
      return `JSON 要素数が上限（${options.maxNodes}）を超えています。`;
    }
    return null;
  };

  const skipWs = () => {
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const parseString = (isKey: boolean): PseValidationResult<string> => {
    if (text.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符がありません。" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if ((ch >= 0x00 && ch <= 0x1f) || (ch >= 0x7f && ch <= 0x9f) || ch === 0xfeff) {
        return { ok: false, error: "文字列内に禁止された制御文字または BOM が含まれています。" };
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) return { ok: false, error: "エスケープが途中で終了しています。" };
        const esc = text.charCodeAt(pos);
        if (esc === 0x22 || esc === 0x5c || esc === 0x2f) {
          out += String.fromCharCode(esc);
          pos += 1;
        } else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          if (isKey) {
            return { ok: false, error: "オブジェクトキー内に短縮エスケープは使用できません。" };
          }
          const map: Record<number, string> = {
            98: "\b",
            102: "\f",
            110: "\n",
            114: "\r",
            116: "\t",
          };
          out += map[esc];
          pos += 1;
        } else if (esc === 0x75) {
          const hex = text.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { ok: false, error: "不正な \\u エスケープが含まれています。" };
          }
          const code = Number.parseInt(hex, 16);
          pos += 5;
          if ((code >= 0x00 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
            return {
              ok: false,
              error: "エスケープされた禁止制御文字または BOM が含まれています。",
            };
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            // Must be followed by valid low surrogate \uXXXX
            if (text.charCodeAt(pos) === 0x5c && text.charCodeAt(pos + 1) === 0x75) {
              const lowHex = text.slice(pos + 2, pos + 6);
              if (/^[0-9a-fA-F]{4}$/.test(lowHex)) {
                const low = Number.parseInt(lowHex, 16);
                if (low >= 0xdc00 && low <= 0xdfff) {
                  out += String.fromCharCode(code, low);
                  pos += 6;
                  continue;
                }
              }
            }
            return { ok: false, error: "孤立サロゲートが検出されました。" };
          }
          if (code >= 0xdc00 && code <= 0xdfff) {
            return { ok: false, error: "不正な下位孤立サロゲートが検出されました。" };
          }
          out += String.fromCharCode(code);
        } else {
          return { ok: false, error: "未定義の JSON エスケープが含まれています。" };
        }
      } else {
        if (ch >= 0xd800 && ch <= 0xdbff) {
          const next = text.charCodeAt(pos + 1);
          if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
            return { ok: false, error: "生の孤立サロゲートが検出されました。" };
          }
          out += text.slice(pos, pos + 2);
          pos += 2;
        } else if (ch >= 0xdc00 && ch <= 0xdfff) {
          return { ok: false, error: "生の孤立下位サロゲートが検出されました。" };
        } else {
          out += text[pos];
          pos += 1;
        }
      }
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): PseValidationResult<number> => {
    const start = pos;
    if (text[pos] === "-") pos += 1;
    if (text[pos] === "0") {
      pos += 1;
    } else if (text[pos] >= "1" && text[pos] <= "9") {
      while (pos < len && text[pos] >= "0" && text[pos] <= "9") pos += 1;
    } else {
      return { ok: false, error: "数値形式が不正です。" };
    }
    if (text[pos] === ".") {
      pos += 1;
      if (!(text[pos] >= "0" && text[pos] <= "9")) {
        return { ok: false, error: "小数部の数値が不足しています。" };
      }
      while (pos < len && text[pos] >= "0" && text[pos] <= "9") pos += 1;
    }
    if (text[pos] === "e" || text[pos] === "E") {
      pos += 1;
      if (text[pos] === "+" || text[pos] === "-") pos += 1;
      if (!(text[pos] >= "0" && text[pos] <= "9")) {
        return { ok: false, error: "指数部の数値が不足しています。" };
      }
      while (pos < len && text[pos] >= "0" && text[pos] <= "9") pos += 1;
    }
    const rawNum = text.slice(start, pos);
    const val = Number(rawNum);
    if (!Number.isFinite(val)) {
      return { ok: false, error: "有限範囲を超える数値が含まれています。" };
    }
    return { ok: true, value: normalizeZero(val) };
  };

  const parseValue = (depth: number): PseValidationResult<unknown> => {
    skipWs();
    if (pos >= len) return { ok: false, error: "JSON 値が途中で終了しています。" };
    const ch = text[pos];

    if (ch === "{") {
      const nextDepth = depth + 1;
      if (nextDepth > options.maxDepth) {
        return { ok: false, error: `JSON ネスト深さが上限（${options.maxDepth}）を超えています。` };
      }
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      pos += 1;
      skipWs();
      const obj = Object.create(null) as Record<string, unknown>;
      const seenKeys = new Set<string>();
      if (text[pos] === "}") {
        pos += 1;
        return { ok: true, value: obj };
      }
      while (pos < len) {
        skipWs();
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes;
        const key = keyRes.value;
        if (PSE_PROTO_POLLUTION_KEYS.has(key)) {
          return { ok: false, error: `禁止された予約キー「${key}」が含まれています。` };
        }
        if (key === "__quarantined" && !(options.allowTopLevelQuarantine && depth === 0)) {
          return {
            ok: false,
            error: "外部パックに内部隔離マーカー（__quarantined）は含められません。",
          };
        }
        if (seenKeys.has(key)) {
          return { ok: false, error: `同一オブジェクト内でキー「${key}」が重複しています。` };
        }
        seenKeys.add(key);
        skipWs();
        if (text[pos] !== ":")
          return { ok: false, error: "オブジェクトの区切りコロンがありません。" };
        pos += 1;
        const valRes = parseValue(nextDepth);
        if (!valRes.ok) return valRes;
        obj[key] = valRes.value;
        skipWs();
        if (text[pos] === "}") {
          pos += 1;
          return { ok: true, value: obj };
        }
        if (text[pos] !== ",")
          return { ok: false, error: "オブジェクトの区切りカンマまたは終了括弧がありません。" };
        pos += 1;
      }
      return { ok: false, error: "オブジェクトが閉じられていません。" };
    }

    if (ch === "[") {
      const nextDepth = depth + 1;
      if (nextDepth > options.maxDepth) {
        return { ok: false, error: `JSON ネスト深さが上限（${options.maxDepth}）を超えています。` };
      }
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      pos += 1;
      skipWs();
      const arr: unknown[] = [];
      if (text[pos] === "]") {
        pos += 1;
        return { ok: true, value: arr };
      }
      while (pos < len) {
        const valRes = parseValue(nextDepth);
        if (!valRes.ok) return valRes;
        arr.push(valRes.value);
        skipWs();
        if (text[pos] === "]") {
          pos += 1;
          return { ok: true, value: arr };
        }
        if (text[pos] !== ",")
          return { ok: false, error: "配列の区切りカンマまたは終了括弧がありません。" };
        pos += 1;
      }
      return { ok: false, error: "配列が閉じられていません。" };
    }

    if (ch === '"') {
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      return parseString(false);
    }

    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      return parseNumber();
    }

    if (text.startsWith("true", pos)) {
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      pos += 4;
      return { ok: true, value: true };
    }
    if (text.startsWith("false", pos)) {
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      pos += 5;
      return { ok: true, value: false };
    }
    if (text.startsWith("null", pos)) {
      const nErr = bumpNode();
      if (nErr) return { ok: false, error: nErr };
      pos += 4;
      return { ok: true, value: null };
    }

    return { ok: false, error: "不正な JSON トークンが含まれています。" };
  };

  const rootRes = parseValue(0);
  if (!rootRes.ok) return rootRes;
  skipWs();
  if (pos !== len) {
    return { ok: false, error: "JSON ルートの末尾に余剰文字があります。" };
  }
  return rootRes;
}

// ============================================================
// Export / Import Sanitizers (JSON / CSV / Markdown / SVG)
// ============================================================

const LOCAL_PATH_AND_HTTP_RE =
  /(https?:\/\/[^\s"'<>)]+)|(?:file:\/\/(?:localhost)?\/[^\s"'<>)]+|\/(?:Users|home)\/[^\s"'<>)]+|[A-Za-z]:[\\/][^\s"'<>)]+)/gi;

export function stripLocalPathsPreservingUrls(raw: string): string {
  return raw.replace(LOCAL_PATH_AND_HTTP_RE, (_match, httpUrl: string | undefined) =>
    httpUrl ? httpUrl : "[パス除去]",
  );
}

function stripCharsByPredicate(raw: string, shouldStrip: (code: number) => boolean): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (!shouldStrip(code)) out += raw[i];
  }
  return out;
}

function stripLeadingInvisibleForCsv(raw: string): string {
  let idx = 0;
  while (idx < raw.length) {
    const c = raw.charCodeAt(idx);
    // Do NOT skip \t (0x09) or \r (0x0d) so formula injection check catches them
    const isSkippable =
      c === 0x20 ||
      c === 0x0a ||
      c === 0xa0 ||
      c === 0x3000 ||
      c === 0x2028 ||
      c === 0x2029 ||
      (c >= 0x200b && c <= 0x200d) ||
      (c >= 0x00 && c <= 0x08) ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f);
    if (!isSkippable) break;
    idx += 1;
  }
  return raw.slice(idx);
}

function stripInvisibleForScheme(raw: string): string {
  let out = raw;
  // Decode named & numeric HTML character references (including arbitrary chains & zero-padded)
  for (let pass = 0; pass < 4; pass += 1) {
    const decoded = out
      .replace(/&#x([0-9a-fA-F]+);?/gi, (_m, hex: string) => {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "";
      })
      .replace(/&#0*([0-9]+);?/g, (_m, dec: string) => {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "";
      })
      .replace(/&colon;/gi, ":")
      .replace(/&tab;/gi, "\t")
      .replace(/&newline;/gi, "\n")
      .replace(/&nbsp;/gi, " ");
    if (decoded === out) break;
    out = decoded;
  }
  // Remove whitespace, control chars, BOM, zero-width chars
  return stripCharsByPredicate(
    out,
    (c) =>
      (c >= 0x00 && c <= 0x20) ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0xa0 ||
      (c >= 0x200b && c <= 0x200f) ||
      c === 0x2028 ||
      c === 0x2029 ||
      c === 0x3000 ||
      c === 0xfeff,
  );
}

const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file):/i;

export function neutralizeMarkdownText(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  if (typeof raw !== "string") return "—";
  const pathCleaned = stripLocalPathsPreservingUrls(raw);
  const schemeCollapsed = stripInvisibleForScheme(pathCleaned);
  let safe = pathCleaned;
  if (DANGEROUS_SCHEME_RE.test(schemeCollapsed)) {
    safe = "[危険スキーム遮断]";
  }
  // Flatten newlines & strip control chars
  safe = stripCharsByPredicate(
    safe.replace(/[\r\n]+/g, " "),
    (c) => (c >= 0x00 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f) || c === 0xfeff,
  );
  // Single-pass Markdown escape (no double escaping of internal markers)
  return safe.replace(/[\\|<>[\]()`*_]/g, (ch) => `\\${ch}`);
}

export function escapePseCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return '""';
    return String(normalizeZero(raw));
  }
  let text = typeof raw === "string" ? raw : "";
  // Remove embedded BOM
  text = text.replace(/\ufeff/g, "");
  // Single-pass local path stripping (preserves leading http(s):// and trailing v1.0 / 1/2)
  text = stripLocalPathsPreservingUrls(text);
  // Check formula injection after stripping invisible leading spaces (NOT skipping \t / \r)
  const strippedLeading = stripLeadingInvisibleForCsv(text);
  const firstChar = strippedLeading[0] ?? "";
  if (
    firstChar === "=" ||
    firstChar === "+" ||
    firstChar === "-" ||
    firstChar === "@" ||
    firstChar === "\t" ||
    firstChar === "\r"
  ) {
    text = `'${text}`;
  }
  const escaped = text.replace(/"/g, '""');
  return `"${escaped}"`;
}

function escapeXml(raw: string): string {
  return stripCharsByPredicate(
    raw,
    (c) =>
      (c >= 0x00 && c <= 0x08) ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f) ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0xfeff,
  )
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function exportPsePackJson(config: PseFlashQcConfig): PseValidationResult<string> {
  const valid = validatePseConfig(config);
  if (!valid.ok) return valid;
  const payload = {
    schema: PSE_PACK_SCHEMA,
    version: PSE_PACK_VERSION,
    config: {
      ...clonePseConfig(valid.value),
      label: stripLocalPathsPreservingUrls(valid.value.label),
    },
  };
  const json = JSON.stringify(payload, null, 2);
  if (utf8ByteLength(json) > PSE_MAX_PACK_BYTES) {
    return { ok: false, error: "書き出し JSON が上限（1 MiB）を超えています。" };
  }
  return { ok: true, value: json };
}

export function importPsePackJson(rawText: string): PseValidationResult<PseFlashQcConfig> {
  const scanned = scanStrictJsonText(rawText, {
    maxBytes: PSE_MAX_PACK_BYTES,
    maxNodes: PSE_MAX_PACK_NODES,
    maxDepth: PSE_MAX_PACK_DEPTH,
    allowTopLevelQuarantine: false,
  });
  if (!scanned.ok) return scanned;
  if (!isPlainObject(scanned.value)) {
    return { ok: false, error: "設定パックのルートがオブジェクトではありません。" };
  }
  if (scanned.value.schema !== PSE_PACK_SCHEMA || scanned.value.version !== PSE_PACK_VERSION) {
    return { ok: false, error: "未対応の設定パック形式またはバージョンです。" };
  }
  return validatePseConfig(scanned.value.config);
}

export function exportPseReportCsv(config: PseFlashQcConfig, evaluation: PseQcEvaluation): string {
  const rows: string[] = [];
  rows.push(
    [
      "区分",
      "ラベル",
      "基準規格",
      "FPS",
      "適用前合否",
      "適用後合否",
      "違反種別",
      "重大度",
      "開始TC",
      "終了TC",
      "ピーク値",
      "最大影響面積%",
      "内容",
    ]
      .map(escapePseCsvCell)
      .join(","),
  );

  rows.push(
    [
      "サマリー",
      config.label,
      evaluation.profile.shortLabel,
      config.fps,
      evaluation.before.overallStatus,
      evaluation.after.overallStatus,
      "",
      "",
      "",
      "",
      evaluation.after.maxFlashRateHz,
      evaluation.after.maxAffectedAreaPct,
      `軽減:${evaluation.mitigationActive ? "有効" : "無効"} 違反削減:${evaluation.violationReduction}`,
    ]
      .map(escapePseCsvCell)
      .join(","),
  );

  for (const v of evaluation.after.violations) {
    rows.push(
      [
        "適用後違反",
        config.label,
        evaluation.profile.shortLabel,
        config.fps,
        evaluation.before.overallStatus,
        evaluation.after.overallStatus,
        v.type,
        v.severity,
        v.startTimecode,
        v.endTimecode,
        v.peakValue,
        v.maxAffectedAreaPct,
        v.message,
      ]
        .map(escapePseCsvCell)
        .join(","),
    );
  }

  for (const v of evaluation.before.violations) {
    rows.push(
      [
        "適用前違反",
        config.label,
        evaluation.profile.shortLabel,
        config.fps,
        evaluation.before.overallStatus,
        evaluation.after.overallStatus,
        v.type,
        v.severity,
        v.startTimecode,
        v.endTimecode,
        v.peakValue,
        v.maxAffectedAreaPct,
        v.message,
      ]
        .map(escapePseCsvCell)
        .join(","),
    );
  }

  return `${PSE_CSV_BOM}${rows.join("\r\n")}\r\n`;
}

export function exportPseCertificateMarkdown(
  config: PseFlashQcConfig,
  evaluation: PseQcEvaluation,
): string {
  const statusJa = (s: PseOverallStatus) =>
    s === "pass" ? "合格 (PASS)" : s === "warn" ? "要修正 (WARN)" : "不合格 (FAIL)";

  const lines: string[] = [
    "# 放送安全・光点滅（PSE）納品適合証書",
    "",
    `- **対象ラベル**: ${neutralizeMarkdownText(config.label)}`,
    `- **適用基準**: ${neutralizeMarkdownText(evaluation.profile.label)}`,
    `- **フレームレート**: ${neutralizeMarkdownText(config.fps)} fps`,
    `- **フレーム数 / 尺**: ${neutralizeMarkdownText(evaluation.before.frameCount)} フレーム / ${neutralizeMarkdownText(evaluation.before.durationSec)} 秒`,
    `- **自動軽減**: ${evaluation.mitigationActive ? "有効" : "無効"}`,
    `- **合否遷移**: ${neutralizeMarkdownText(statusJa(evaluation.before.overallStatus))} → ${neutralizeMarkdownText(statusJa(evaluation.after.overallStatus))}`,
    "",
    "## 定量比較サマリー",
    "",
    "| 指標 | 適用前 (Before) | 適用後 (After) | 差分 |",
    "| :--- | ---: | ---: | ---: |",
    `| 最大フラッシュ率 (Hz) | ${neutralizeMarkdownText(evaluation.before.maxFlashRateHz)} | ${neutralizeMarkdownText(evaluation.after.maxFlashRateHz)} | ${neutralizeMarkdownText(evaluation.flashRateReductionHz)} |`,
    `| 最大赤フラッシュ率 (Hz) | ${neutralizeMarkdownText(evaluation.before.maxRedFlashRateHz)} | ${neutralizeMarkdownText(evaluation.after.maxRedFlashRateHz)} | ${neutralizeMarkdownText(roundTo(evaluation.before.maxRedFlashRateHz - evaluation.after.maxRedFlashRateHz, 2))} |`,
    `| ピーク赤遷移スコア | ${neutralizeMarkdownText(evaluation.before.peakRedScore)} | ${neutralizeMarkdownText(evaluation.after.peakRedScore)} | ${neutralizeMarkdownText(evaluation.redScoreReduction)} |`,
    `| 違反件数 (fail) | ${neutralizeMarkdownText(evaluation.before.failCount)} | ${neutralizeMarkdownText(evaluation.after.failCount)} | ${neutralizeMarkdownText(evaluation.violationReduction)} |`,
    `| 警告件数 (warn) | ${neutralizeMarkdownText(evaluation.before.warnCount)} | ${neutralizeMarkdownText(evaluation.after.warnCount)} | — |`,
    "",
    "## 適用後 違反・警告タイムコード一覧",
    "",
  ];

  if (evaluation.after.violations.length === 0) {
    lines.push("検出された違反・警告はありません。");
  } else {
    lines.push("| 重大度 | 種別 | 開始 | 終了 | ピーク | 面積% | 内容 |");
    lines.push("| :--- | :--- | :--- | :--- | ---: | ---: | :--- |");
    for (const v of evaluation.after.violations) {
      lines.push(
        `| ${neutralizeMarkdownText(v.severity)} | ${neutralizeMarkdownText(v.type)} | ${neutralizeMarkdownText(v.startTimecode)} | ${neutralizeMarkdownText(v.endTimecode)} | ${neutralizeMarkdownText(v.peakValue)} | ${neutralizeMarkdownText(v.maxAffectedAreaPct)} | ${neutralizeMarkdownText(v.message)} |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function exportPseTimelineSvg(
  config: PseFlashQcConfig,
  evaluation: PseQcEvaluation,
  width = 760,
  height = 240,
): string {
  const w = Number.isFinite(width) && width > 100 ? Math.round(width) : 760;
  const h = Number.isFinite(height) && height > 100 ? Math.round(height) : 240;
  const padL = 42;
  const padR = 20;
  const padT = 30;
  const padB = 34;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = Math.max(10, h - padT - padB);

  const before = evaluation.before.timeline;
  const after = evaluation.after.timeline;
  const count = Math.max(1, before.length);
  const minIdx = before[0]?.frameIndex ?? 0;
  const maxIdx = Math.max(minIdx + 1, before[before.length - 1]?.frameIndex ?? minIdx + 1);
  const maxRateAxis = Math.max(
    evaluation.profile.maxFlashRateHz + 2,
    evaluation.before.maxFlashRateHz,
    evaluation.after.maxFlashRateHz,
    4,
  );

  const xOf = (frameIdx: number) =>
    roundTo(padL + ((frameIdx - minIdx) / (maxIdx - minIdx)) * plotW, 2);
  const yLum = (lum: number) => roundTo(padT + (1 - clampFinite(lum, 0, 1, 0)) * plotH, 2);
  const yRate = (rate: number) =>
    roundTo(padT + (1 - clampFinite(rate / maxRateAxis, 0, 1, 0)) * plotH, 2);

  const beforePoints = before.map((p) => `${xOf(p.frameIndex)},${yLum(p.luminance)}`).join(" ");
  const afterPoints = after.map((p) => `${xOf(p.frameIndex)},${yLum(p.luminance)}`).join(" ");
  const limitY = yRate(evaluation.profile.maxFlashRateHz);
  const barW = Math.max(2, roundTo(plotW / count - 1, 2));

  const violationRects = evaluation.before.violations
    .filter((v) => v.severity === "fail")
    .map((v) => {
      const vx = xOf(v.startFrame);
      const vx2 = xOf(v.endFrame);
      const rw = Math.max(4, roundTo(vx2 - vx, 2));
      return `<rect x="${vx}" y="${padT}" width="${rw}" height="${plotH}" fill="${PSE_SVG_COLORS.statusDanger}" fill-opacity="0.16" />`;
    })
    .join("");

  const densityBars = before
    .map((p) => {
      const by = yRate(p.flashRateHz);
      const bh = roundTo(padT + plotH - by, 2);
      const fill = p.isViolation
        ? PSE_SVG_COLORS.statusDanger
        : p.isWarning
          ? PSE_SVG_COLORS.statusWarn
          : PSE_SVG_COLORS.accentFocus;
      return `<rect x="${roundTo(xOf(p.frameIndex) - barW / 2, 2)}" y="${by}" width="${barW}" height="${Math.max(0, bh)}" fill="${fill}" fill-opacity="0.35" />`;
    })
    .join("");

  const title = escapeXml(
    `${stripLocalPathsPreservingUrls(config.label)} / ${evaluation.profile.shortLabel} (${evaluation.statusTransition})`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${PSE_SVG_COLORS.bgPanel}" />`,
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${PSE_SVG_COLORS.meterWell}" stroke="${PSE_SVG_COLORS.borderDefault}" stroke-width="1" />`,
    violationRects,
    densityBars,
    `<line x1="${padL}" y1="${limitY}" x2="${padL + plotW}" y2="${limitY}" stroke="${PSE_SVG_COLORS.statusDanger}" stroke-width="1.5" stroke-dasharray="5,4" />`,
    `<polyline fill="none" stroke="${PSE_SVG_COLORS.textSecondary}" stroke-width="1.5" points="${beforePoints}" />`,
    `<polyline fill="none" stroke="${PSE_SVG_COLORS.statusOk}" stroke-width="2" points="${afterPoints}" />`,
    `<text x="${padL}" y="19" fill="${PSE_SVG_COLORS.textPrimary}" font-size="12" font-family="sans-serif">${title}</text>`,
    `<text x="${padL + plotW}" y="${Math.max(padT + 12, limitY - 4)}" text-anchor="end" fill="${PSE_SVG_COLORS.statusDanger}" font-size="10" font-family="sans-serif">上限 ${evaluation.profile.maxFlashRateHz} Hz</text>`,
    `<text x="${padL}" y="${h - 10}" fill="${PSE_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">${escapeXml(formatTimecode(minIdx, config.fps))}</text>`,
    `<text x="${padL + plotW}" y="${h - 10}" text-anchor="end" fill="${PSE_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">${escapeXml(formatTimecode(maxIdx, config.fps))}</text>`,
    `<text x="8" y="${padT + 10}" fill="${PSE_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">1.0</text>`,
    `<text x="8" y="${padT + plotH}" fill="${PSE_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">0.0</text>`,
    `</svg>`,
  ].join("");
}
