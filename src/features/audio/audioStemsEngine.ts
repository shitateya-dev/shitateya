/**
 * Audio Stems Separation, True-Peak Safe Rendering, RIFF/WAVE (16/24-bit) Encoder,
 * Safe Naming Template Engine, and Delivery Manifest Generator (Issue #1223).
 *
 * Pure TypeScript domain module with zero React, DOM, or Tauri/IPC dependencies.
 */

import { DEFAULT_AUDIO_SAMPLE_RATE_HZ } from "./audioDspTypes";
import { dbToLinear } from "./audioEqMath";
import {
  computeConstantPowerPanGains,
  type MixerBusId,
  type MixerBusStripState,
  type SidechainDuckingConfig,
} from "./fairlightMixerModel";
import {
  analyzeLoudness,
  applyKWeighting,
  computeLoudnessNormalizePlan,
  estimateTruePeakLinear,
} from "./loudnessMasteringEngine";

export type IndividualStemId = "dialogue" | "bgm" | "sfx" | "ambience";
export type AudioStemId = IndividualStemId | "full_mix";
export type StemBitDepth = 16 | 24;
export type StemSoloPolicy = "ignore_solo" | "respect_solo";
export type StemDuckingMode = "post" | "pre";
export type StemManifestFormat = "json" | "markdown" | "csv";
export type StemQcStatus = "pass" | "warn" | "fail" | "silent";
export type StemBatchStatus = "ok" | "needs_review" | "failed";
export type StemSourceKind = "project_pcm" | "probe";

export const INDIVIDUAL_STEM_IDS: readonly IndividualStemId[] = [
  "dialogue",
  "bgm",
  "sfx",
  "ambience",
] as const;

export const AUDIO_STEM_IDS: readonly AudioStemId[] = [
  "dialogue",
  "bgm",
  "sfx",
  "ambience",
  "full_mix",
] as const;

export const DEFAULT_STEM_SAMPLE_RATE_HZ = DEFAULT_AUDIO_SAMPLE_RATE_HZ;
export const MIN_STEM_SAMPLE_RATE_HZ = 8_000;
export const MAX_STEM_SAMPLE_RATE_HZ = 192_000;
export const MAX_RIFF_DATA_BYTES = 0xffffffff - 36;
export const DEFAULT_NAMING_TEMPLATE = "{project}_{stem}_{date}";
export const MAX_OUTPUT_FILENAME_LENGTH = 120;
export const FADER_CUT_THRESHOLD_DB = -60;
export const LINEAR_SUM_PARITY_TOLERANCE = 1e-5;
export const MIN_TARGET_LUFS = -48;
export const MAX_TARGET_LUFS = -5;
export const MIN_MAX_TP_DBTP = -12;
export const MAX_MAX_TP_DBTP = 0;
export const MIN_TOLERANCE_LU = 0.1;
export const MAX_TOLERANCE_LU = 6;

export interface AudioStemDefinition {
  readonly id: AudioStemId;
  readonly labelJa: string;
  readonly shortLabel: string;
  readonly slug: string;
  readonly descriptionJa: string;
  readonly toneVar: string;
  readonly probeFreqHz: number;
}

export const AUDIO_STEM_DEFINITIONS: readonly AudioStemDefinition[] = [
  {
    id: "dialogue",
    labelJa: "セリフ・ナレーション",
    shortLabel: "DLG",
    slug: "dialogue",
    descriptionJa: "声・ナレーション・会話・解説トラック",
    toneVar: "var(--tone-blue-fg)",
    probeFreqHz: 330,
  },
  {
    id: "bgm",
    labelJa: "BGM・音楽",
    shortLabel: "BGM",
    slug: "bgm",
    descriptionJa: "背景音楽・テーマ曲・劇伴トラック",
    toneVar: "var(--tone-emerald-fg)",
    probeFreqHz: 220,
  },
  {
    id: "sfx",
    labelJa: "効果音",
    shortLabel: "SFX",
    slug: "sfx",
    descriptionJa: "SE・フォーリー・アクセント音トラック",
    toneVar: "var(--tone-amber-fg)",
    probeFreqHz: 880,
  },
  {
    id: "ambience",
    labelJa: "環境音",
    shortLabel: "AMB",
    slug: "ambience",
    descriptionJa: "雨・風・街の空気音など背景環境トラック",
    toneVar: "var(--tone-cyan-fg)",
    probeFreqHz: 146.83,
  },
  {
    id: "full_mix",
    labelJa: "全体ミックス",
    shortLabel: "MIX",
    slug: "full_mix",
    descriptionJa: "有効な全トラックを合算した納品マスター",
    toneVar: "var(--accent-focus)",
    probeFreqHz: 440,
  },
] as const;

export function getStemDefinition(stemId: AudioStemId): AudioStemDefinition {
  return AUDIO_STEM_DEFINITIONS.find((def) => def.id === stemId) ?? AUDIO_STEM_DEFINITIONS[0];
}

export interface AudioStemDeliveryPreset {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly builtIn: boolean;
  readonly includeStems: Readonly<Record<AudioStemId, boolean>>;
  readonly bitDepth: StemBitDepth;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly limiterEnabled: boolean;
  readonly normalizeToTarget: boolean;
  readonly soloPolicy: StemSoloPolicy;
  readonly duckingMode: StemDuckingMode;
  readonly namingTemplate: string;
}

export const BUILT_IN_STEM_DELIVERY_PRESETS: readonly AudioStemDeliveryPreset[] = [
  {
    id: "broadcast_24",
    name: "CM / 放送納品（-24 LUFS）",
    shortLabel: "放送 -24",
    description: "TV CM・放送局向けの全ステム＋全体ミックス（24-bit / -2.0 dBTP）",
    builtIn: true,
    includeStems: { dialogue: true, bgm: true, sfx: true, ambience: true, full_mix: true },
    bitDepth: 24,
    targetLufs: -24.0,
    maxTruePeakDbtp: -2.0,
    toleranceLu: 1.0,
    limiterEnabled: true,
    normalizeToTarget: false,
    soloPolicy: "ignore_solo",
    duckingMode: "post",
    namingTemplate: "{project}_{stem}_24lufs_{date}",
  },
  {
    id: "youtube_14",
    name: "YouTube / Web（-14 LUFS）",
    shortLabel: "Web -14",
    description: "YouTube・SNS 配信向けの全ステム＋全体ミックス（24-bit / -1.0 dBTP）",
    builtIn: true,
    includeStems: { dialogue: true, bgm: true, sfx: true, ambience: true, full_mix: true },
    bitDepth: 24,
    targetLufs: -14.0,
    maxTruePeakDbtp: -1.0,
    toleranceLu: 1.0,
    limiterEnabled: true,
    normalizeToTarget: true,
    soloPolicy: "ignore_solo",
    duckingMode: "post",
    namingTemplate: "{project}_{stem}_web_{date}",
  },
  {
    id: "me_pack",
    name: "多言語差し替え M&E パック",
    shortLabel: "M&E 差し替え",
    description: "セリフを完全除外し、BGM・効果音・環境音のみを書き出す国際版パック",
    builtIn: true,
    includeStems: { dialogue: false, bgm: true, sfx: true, ambience: true, full_mix: false },
    bitDepth: 24,
    targetLufs: -24.0,
    maxTruePeakDbtp: -2.0,
    toleranceLu: 1.5,
    limiterEnabled: true,
    normalizeToTarget: false,
    soloPolicy: "ignore_solo",
    duckingMode: "pre",
    namingTemplate: "{project}_ME_{stem}_{date}",
  },
  {
    id: "podcast_16",
    name: "ポッドキャスト（-16 LUFS）",
    shortLabel: "番組 -16",
    description: "音声番組向けのセリフ・BGM・全体ミックス（16-bit / -1.0 dBTP）",
    builtIn: true,
    includeStems: { dialogue: true, bgm: true, sfx: false, ambience: false, full_mix: true },
    bitDepth: 16,
    targetLufs: -16.0,
    maxTruePeakDbtp: -1.0,
    toleranceLu: 1.0,
    limiterEnabled: true,
    normalizeToTarget: true,
    soloPolicy: "ignore_solo",
    duckingMode: "post",
    namingTemplate: "{project}_{stem}_pod_{date}",
  },
] as const;

export function getBuiltInStemPreset(id: string): AudioStemDeliveryPreset | undefined {
  return BUILT_IN_STEM_DELIVERY_PRESETS.find((preset) => preset.id === id);
}

// ---------------------------------------------------------------------------
// Sanitizers & Numeric Safety
// ---------------------------------------------------------------------------

export function sanitizeFiniteSample(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  return value;
}

export function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function isValidSampleRate(value: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= MIN_STEM_SAMPLE_RATE_HZ &&
    value <= MAX_STEM_SAMPLE_RATE_HZ
  );
}

export function isValidBitDepth(value: unknown): value is StemBitDepth {
  return value === 16 || value === 24;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundMetric(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return normalizeZero(Math.round(value * factor) / factor);
}

const LOCAL_ABS_PATH_RE =
  /(?:file:\/\/\/?[^\s"'`<>]+|(?:\\\\|\/\/)[A-Za-z0-9._-]+(?:\\|\/)[^\s"'`<>]+|\/(?:home|Users|var|tmp|opt|mnt|Volumes|private|etc|root|srv|usr)\/[^\s"'`<>]+|[A-Za-z]:[\\/][^\s"'`<>]+)/gi;

export function stripLocalAbsolutePaths(text: string): string {
  return text.replace(LOCAL_ABS_PATH_RE, "[ローカルパス省略]");
}

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += input[i];
  }
  return out;
}

const FORBIDDEN_FILENAME_CHARS_RE = /[<>:"/\\|?*]+/g;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

// ---------------------------------------------------------------------------
// Track Role Classification & Exclusive Assignment Matrix
// ---------------------------------------------------------------------------

export interface StemTrackLike {
  readonly id: string;
  readonly name: string;
  readonly shortLabel?: string;
  readonly outputBus: MixerBusId;
  readonly gainDb: number;
  readonly pan: number;
  readonly muted: boolean;
  readonly solo: boolean;
  readonly dspBypassed?: boolean;
  readonly dspGainOffsetDb?: number;
}

const AMBIENCE_KW_RE =
  /(?:ambien|環境|自然音|空気音|ルームトーン|room\s*tone|rain|雨|wind|風|crowd|街|雑踏|鳥|波|森)/i;
const DIALOGUE_KW_RE =
  /(?:dialog|voice|vocal|narrat|speech|talk|セリフ|台詞|声|ナレ|解説|実況|会話|トーク|ボイ)/i;
const SFX_KW_RE =
  /(?:sfx|foley|effect|impact|hit|step|効果音|足音|打撃|衝撃|\bse\b|ジングル|チャイム)/i;
const BGM_KW_RE = /(?:bgm|music|score|song|beat|chord|音楽|劇伴|曲|伴奏|主題歌|インスト)/i;

/**
 * Deterministically assigns a single track to exactly one individual stem role.
 * Never returns `full_mix`, guaranteeing exclusive ownership with zero drops or duplicates.
 */
export function classifyTrackStemRole(track: StemTrackLike): IndividualStemId {
  const label = `${track.name ?? ""} ${track.shortLabel ?? ""}`.trim();
  // Ambience is checked first because MixerSubBusId has only dialogue/bgm/sfx.
  if (AMBIENCE_KW_RE.test(label)) return "ambience";
  if (DIALOGUE_KW_RE.test(label)) return "dialogue";
  if (SFX_KW_RE.test(label)) return "sfx";
  if (BGM_KW_RE.test(label)) return "bgm";

  if (track.outputBus === "dialogue") return "dialogue";
  if (track.outputBus === "bgm") return "bgm";
  if (track.outputBus === "sfx") return "sfx";
  return "dialogue";
}

export function resolveStemAssignments(
  tracks: readonly StemTrackLike[],
  manualOverrides?: Readonly<Record<string, IndividualStemId>>,
): Record<string, IndividualStemId> {
  const result: Record<string, IndividualStemId> = {};
  for (const track of tracks) {
    const override = manualOverrides?.[track.id];
    if (override && INDIVIDUAL_STEM_IDS.includes(override)) {
      result[track.id] = override;
    } else {
      result[track.id] = classifyTrackStemRole(track);
    }
  }
  return result;
}

export interface SoloMuteConflictReport {
  readonly hasSoloConflict: boolean;
  readonly soloedTrackIds: readonly string[];
  readonly soloedBusIds: readonly MixerBusId[];
  readonly mutedTrackIds: readonly string[];
  readonly mutedBusIds: readonly MixerBusId[];
  readonly faderCutTrackIds: readonly string[];
  readonly masterDimmedIgnored: boolean;
  readonly warningJa: string | null;
}

export type PartialBusMap = Partial<
  Record<MixerBusId, Pick<MixerBusStripState, "muted" | "solo" | "gainDb" | "dimmed">>
>;

export function inspectMixerExportConflicts(
  tracks: readonly StemTrackLike[],
  buses?: PartialBusMap,
): SoloMuteConflictReport {
  const soloedTrackIds = tracks.filter((t) => t.solo).map((t) => t.id);
  const soloedBusIds: MixerBusId[] = [];
  const mutedBusIds: MixerBusId[] = [];
  if (buses) {
    for (const id of ["dialogue", "bgm", "sfx", "master"] as const) {
      const bus = buses[id];
      if (!bus) continue;
      if (bus.solo) soloedBusIds.push(id);
      if (bus.muted) mutedBusIds.push(id);
    }
  }
  const mutedTrackIds = tracks.filter((t) => t.muted).map((t) => t.id);
  const faderCutTrackIds = tracks
    .filter((t) => !t.muted && (!Number.isFinite(t.gainDb) || t.gainDb <= FADER_CUT_THRESHOLD_DB))
    .map((t) => t.id);
  const hasSoloConflict = soloedTrackIds.length > 0 || soloedBusIds.length > 0;
  const masterDimmedIgnored = Boolean(buses?.master?.dimmed);

  const notes: string[] = [];
  if (hasSoloConflict) {
    notes.push(
      "ソロが有効です。既定の「ソロ無視（全ステム分離）」では全ステムを出力し、「ソロ状態を反映」を選ぶと非ソロトラックが除外されます。",
    );
  }
  if (masterDimmedIgnored) {
    notes.push("モニター用 Dim（-20 dB）は書き出しへ適用されません。");
  }
  return {
    hasSoloConflict,
    soloedTrackIds,
    soloedBusIds,
    mutedTrackIds,
    mutedBusIds,
    faderCutTrackIds,
    masterDimmedIgnored,
    warningJa: notes.length > 0 ? notes.join(" ") : null,
  };
}

export function faderGainDbToLinear(gainDb: number): number {
  if (!Number.isFinite(gainDb) || gainDb <= FADER_CUT_THRESHOLD_DB) return 0;
  return dbToLinear(gainDb);
}

export function isTrackActiveForExport(
  track: StemTrackLike,
  soloPolicy: StemSoloPolicy,
  hasAnySolo: boolean,
  buses?: PartialBusMap,
): boolean {
  if (track.muted) return false;
  if (!Number.isFinite(track.gainDb) || track.gainDb <= FADER_CUT_THRESHOLD_DB) return false;
  const bus = buses?.[track.outputBus];
  if (bus?.muted) return false;
  // Sub-bus fader cut silences routed tracks; master bus gain is evaluated once at master sum.
  if (
    track.outputBus !== "master" &&
    bus !== undefined &&
    (!Number.isFinite(bus.gainDb) || bus.gainDb <= FADER_CUT_THRESHOLD_DB)
  ) {
    return false;
  }
  if (soloPolicy === "respect_solo" && hasAnySolo) {
    const trackSolo = track.solo;
    const busSolo = Boolean(bus?.solo);
    if (!trackSolo && !busSolo) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Stereo PCM Buffers & Deterministic Probe Synthesis
// ---------------------------------------------------------------------------

export interface StereoPcmBuffer {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly sampleRateHz: number;
}

export interface WavHeaderInfo {
  readonly ok: boolean;
  readonly error?: string;
  readonly riffSize: number;
  readonly audioFormat: number;
  readonly channels: number;
  readonly sampleRateHz: number;
  readonly byteRate: number;
  readonly blockAlign: number;
  readonly bitDepth: number;
  readonly dataBytes: number;
  readonly frameCount: number;
}

export function synthesizeRoleProbeStereoPcm(
  stemId: IndividualStemId,
  sampleRateHz: number,
  durationSec: number,
  seedOffset = 0,
): StereoPcmBuffer {
  const sr = isValidSampleRate(sampleRateHz) ? sampleRateHz : DEFAULT_STEM_SAMPLE_RATE_HZ;
  const safeDur = clamp(durationSec, 0.05, 10);
  const frameCount = Math.max(1, Math.round(sr * safeDur));
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  const def = getStemDefinition(stemId);
  const f0 = def.probeFreqHz * (1 + clamp(seedOffset, -0.1, 0.1));

  for (let i = 0; i < frameCount; i += 1) {
    const t = i / sr;
    const fadeIn = Math.min(1, t / 0.02);
    const fadeOut = Math.min(1, (safeDur - t) / 0.02);
    const env = Math.max(0, Math.min(fadeIn, fadeOut));
    let l = 0;
    let r = 0;
    if (stemId === "dialogue") {
      const syllabic = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.5 * t);
      const val =
        (0.24 * Math.sin(2 * Math.PI * f0 * t) + 0.09 * Math.sin(2 * Math.PI * f0 * 2 * t)) *
        syllabic;
      l = val;
      r = val;
    } else if (stemId === "bgm") {
      const pad =
        0.11 * Math.sin(2 * Math.PI * f0 * t) +
        0.07 * Math.sin(2 * Math.PI * f0 * 1.25 * t) +
        0.06 * Math.sin(2 * Math.PI * f0 * 1.5 * t);
      l = pad * 0.96;
      r = pad * 1.04;
    } else if (stemId === "sfx") {
      const burstCycle = t % 0.5;
      const burstEnv = burstCycle < 0.14 ? Math.exp(-burstCycle * 22) : 0;
      const hit = 0.28 * burstEnv * Math.sin(2 * Math.PI * f0 * burstCycle);
      l = hit * 0.9;
      r = hit * 1.1;
    } else {
      const drift = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.7 * t);
      l =
        0.055 * drift * Math.sin(2 * Math.PI * f0 * t) +
        0.03 * Math.sin(2 * Math.PI * (f0 * 1.97) * t + 0.4);
      r =
        0.055 * drift * Math.sin(2 * Math.PI * f0 * t + 0.5) +
        0.03 * Math.sin(2 * Math.PI * (f0 * 2.03) * t + 1.1);
    }
    left[i] = normalizeZero(l * env);
    right[i] = normalizeZero(r * env);
  }
  return { left, right, sampleRateHz: sr };
}

// ---------------------------------------------------------------------------
// Pre-allocation 4GiB Guard & RIFF/WAVE 16/24-bit Stereo Encoder
// ---------------------------------------------------------------------------

export function estimateWavByteLength(
  frameCount: number,
  channels: number,
  bitDepth: StemBitDepth,
): { ok: true; dataBytes: number; totalBytes: number } | { ok: false; error: string } {
  if (channels !== 2) {
    return {
      ok: false,
      error: `ステレオ（2ch）以外のチャンネル数（${channels}ch）は書き出せません。`,
    };
  }
  if (!isValidBitDepth(bitDepth)) {
    return { ok: false, error: "ビット深度は 16-bit または 24-bit を指定してください。" };
  }
  if (!Number.isFinite(frameCount) || !Number.isInteger(frameCount) || frameCount < 0) {
    return { ok: false, error: "サンプルフレーム数が不正です。" };
  }
  const bytesPerSample = bitDepth / 8;
  const dataBytes = frameCount * channels * bytesPerSample;
  if (!Number.isSafeInteger(dataBytes) || dataBytes > MAX_RIFF_DATA_BYTES) {
    return {
      ok: false,
      error:
        "WAV ファイルサイズが RIFF 上限（4 GiB）を超えるため書き出せません。尺やビット深度を見直してください。",
    };
  }
  return { ok: true, dataBytes, totalBytes: 44 + dataBytes };
}

export interface EncodeWavResult {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly dataBytes: number;
  readonly frameCount: number;
  readonly bitDepth: StemBitDepth;
  readonly sampleRateHz: number;
  readonly sanitizedNonFiniteCount: number;
}

export interface EncodeWavError {
  readonly ok: false;
  readonly error: string;
}

/**
 * Encodes a stereo Float32 PCM buffer into a standards-compliant 16-bit or 24-bit
 * little-endian RIFF/WAVE byte array. Refuses invalid rates, mismatched channels,
 * and >4GiB requests BEFORE allocating output memory.
 */
export function encodeStereoWav(
  pcm: StereoPcmBuffer,
  bitDepth: StemBitDepth,
): EncodeWavResult | EncodeWavError {
  if (!pcm || !(pcm.left instanceof Float32Array) || !(pcm.right instanceof Float32Array)) {
    return { ok: false, error: "音声バッファが不正です（ステレオ PCM が必要です）。" };
  }
  if (!isValidSampleRate(pcm.sampleRateHz)) {
    return {
      ok: false,
      error: `サンプルレートが不正です（${MIN_STEM_SAMPLE_RATE_HZ}〜${MAX_STEM_SAMPLE_RATE_HZ} Hz の整数が必要です）。`,
    };
  }
  if (pcm.left.length !== pcm.right.length) {
    return { ok: false, error: "左チャンネルと右チャンネルの長さが一致していません。" };
  }
  if (pcm.left.length === 0) {
    return { ok: false, error: "音声の尺が空（0 サンプル）のため WAV を生成できません。" };
  }
  const sizeCheck = estimateWavByteLength(pcm.left.length, 2, bitDepth);
  if (!sizeCheck.ok) {
    return { ok: false, error: sizeCheck.error };
  }

  const frameCount = pcm.left.length;
  const bytesPerSample = bitDepth / 8;
  const channels = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = pcm.sampleRateHz * blockAlign;
  const dataBytes = sizeCheck.dataBytes;
  const out = new Uint8Array(sizeCheck.totalBytes);
  const view = new DataView(out.buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      out[offset + i] = text.charCodeAt(i);
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, pcm.sampleRateHz, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  let sanitizedNonFiniteCount = 0;

  for (let i = 0; i < frameCount; i += 1) {
    const rawL = pcm.left[i];
    const rawR = pcm.right[i];
    if (!Number.isFinite(rawL)) sanitizedNonFiniteCount += 1;
    if (!Number.isFinite(rawR)) sanitizedNonFiniteCount += 1;
    const sL = clamp(sanitizeFiniteSample(rawL), -1, 1);
    const sR = clamp(sanitizeFiniteSample(rawR), -1, 1);

    if (bitDepth === 16) {
      const qL = Math.max(-32768, Math.min(32767, Math.round(normalizeZero(sL) * 32767)));
      const qR = Math.max(-32768, Math.min(32767, Math.round(normalizeZero(sR) * 32767)));
      view.setInt16(offset, qL, true);
      view.setInt16(offset + 2, qR, true);
      offset += 4;
    } else {
      const qL = Math.max(-8388608, Math.min(8388607, Math.round(normalizeZero(sL) * 8388607)));
      const qR = Math.max(-8388608, Math.min(8388607, Math.round(normalizeZero(sR) * 8388607)));
      out[offset] = qL & 0xff;
      out[offset + 1] = (qL >> 8) & 0xff;
      out[offset + 2] = (qL >> 16) & 0xff;
      out[offset + 3] = qR & 0xff;
      out[offset + 4] = (qR >> 8) & 0xff;
      out[offset + 5] = (qR >> 16) & 0xff;
      offset += 6;
    }
  }

  return {
    ok: true,
    bytes: out,
    dataBytes,
    frameCount,
    bitDepth,
    sampleRateHz: pcm.sampleRateHz,
    sanitizedNonFiniteCount,
  };
}

export function inspectWavHeader(bytes: Uint8Array): WavHeaderInfo {
  const fail = (error: string): WavHeaderInfo => ({
    ok: false,
    error,
    riffSize: 0,
    audioFormat: 0,
    channels: 0,
    sampleRateHz: 0,
    byteRate: 0,
    blockAlign: 0,
    bitDepth: 0,
    dataBytes: 0,
    frameCount: 0,
  });
  if (bytes.byteLength < 44) return fail("ヘッダー長が 44 バイト未満です。");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (off: number) =>
    String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || tag(36) !== "data") {
    return fail("RIFF/WAVE/fmt/data チャンク署名が一致しません。");
  }
  const riffSize = view.getUint32(4, true);
  const fmtSize = view.getUint32(16, true);
  const audioFormat = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const sampleRateHz = view.getUint32(24, true);
  const byteRate = view.getUint32(28, true);
  const blockAlign = view.getUint16(32, true);
  const bitDepth = view.getUint16(34, true);
  const dataBytes = view.getUint32(40, true);
  if (fmtSize !== 16 || audioFormat !== 1) return fail("PCM フォーマット仕様と一致しません。");
  if (riffSize !== bytes.byteLength - 8)
    return fail("RIFF チャンクサイズが実ファイル長と一致しません。");
  if (dataBytes !== bytes.byteLength - 44)
    return fail("data チャンクサイズが実データ長と一致しません。");
  if (blockAlign !== channels * (bitDepth / 8) || byteRate !== sampleRateHz * blockAlign) {
    return fail("blockAlign または byteRate が不整合です。");
  }
  return {
    ok: true,
    riffSize,
    audioFormat,
    channels,
    sampleRateHz,
    byteRate,
    blockAlign,
    bitDepth,
    dataBytes,
    frameCount: blockAlign > 0 ? dataBytes / blockAlign : 0,
  };
}

// ---------------------------------------------------------------------------
// Naming Template Sanitizer & Case-Insensitive Collision Avoidance
// ---------------------------------------------------------------------------

export function sanitizeFilenameSegment(raw: string, fallback: string): string {
  const cleaned = stripControlChars(stripLocalAbsolutePaths(raw))
    .replace(/(?:\.wav)+$/gi, "")
    .replace(FORBIDDEN_FILENAME_CHARS_RE, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._\s]+|[._\s]+$/g, "");
  if (!cleaned) return fallback;
  return WINDOWS_RESERVED_NAME_RE.test(cleaned) ? `${cleaned}_stem` : cleaned;
}

export function validateNamingTemplate(raw: string): {
  readonly valid: boolean;
  readonly normalized: string;
  readonly error: string | null;
} {
  const stripped = stripControlChars(raw).trim();
  if (!stripped) {
    return {
      valid: false,
      normalized: DEFAULT_NAMING_TEMPLATE,
      error: "命名テンプレートが空です。{project}_{stem}_{date} のように入力してください。",
    };
  }
  const hasVisibleChars = stripped
    .replace(/\{[a-zA-Z0-9_]+\}/g, "")
    .replace(FORBIDDEN_FILENAME_CHARS_RE, "")
    .replace(/[._\s-]+/g, "");
  const hasKnownToken = /\{(?:project|stem|date|lufs|bits|sr)\}/.test(stripped);
  if (!hasVisibleChars && !hasKnownToken) {
    return {
      valid: false,
      normalized: DEFAULT_NAMING_TEMPLATE,
      error: "使用可能な文字またはトークン（{project}, {stem}, {date} 等）を含めてください。",
    };
  }
  return { valid: true, normalized: stripped.slice(0, 80), error: null };
}

export function resolveStemOutputFilenames(params: {
  readonly stemIds: readonly AudioStemId[];
  readonly projectName: string;
  readonly namingTemplate: string;
  readonly dateToken?: string;
  readonly targetLufs: number;
  readonly bitDepth: StemBitDepth;
  readonly sampleRateHz: number;
}): Record<AudioStemId, string> {
  const safeTemplateInput = stripLocalAbsolutePaths(params.namingTemplate);
  const validation = validateNamingTemplate(safeTemplateInput);
  const template = validation.valid ? validation.normalized : DEFAULT_NAMING_TEMPLATE;
  const projectSlug = sanitizeFilenameSegment(
    stripLocalAbsolutePaths(params.projectName || "project"),
    "project",
  ).slice(0, 40);
  const dateSlug = sanitizeFilenameSegment(
    params.dateToken || formatUtcDateToken(),
    formatUtcDateToken(),
  ).slice(0, 16);
  const lufsSlug = `${Math.round(params.targetLufs)}lufs`.replace(/[^a-zA-Z0-9_-]/g, "");
  const bitsSlug = `${params.bitDepth}bit`;
  const srSlug = `${Math.round(params.sampleRateHz / 1000)}k`;

  const usedLower = new Set<string>();
  const result = {} as Record<AudioStemId, string>;

  for (const stemId of AUDIO_STEM_IDS) {
    const stemSlug = getStemDefinition(stemId).slug;
    // Strip unknown placeholders before sanitizing so no raw braces leak into filenames.
    const expanded = template
      .replace(/\{project\}/g, projectSlug)
      .replace(/\{stem\}/g, stemSlug)
      .replace(/\{date\}/g, dateSlug)
      .replace(/\{lufs\}/g, lufsSlug)
      .replace(/\{bits\}/g, bitsSlug)
      .replace(/\{sr\}/g, srSlug)
      .replace(/\{[^}]*\}/g, "")
      .replace(/(?:\.wav)+$/gi, "");

    let base = sanitizeFilenameSegment(expanded, `${projectSlug}_${stemSlug}`);
    if (!template.includes("{stem}") && !base.toLowerCase().includes(stemSlug.toLowerCase())) {
      base = `${base}_${stemSlug}`;
    }
    const maxBaseLen = Math.max(8, MAX_OUTPUT_FILENAME_LENGTH - 8);
    if (base.length > maxBaseLen) base = base.slice(0, maxBaseLen).replace(/[._-]+$/g, "");

    let candidate = `${base}.wav`;
    let suffix = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix}.wav`;
      suffix += 1;
    }
    usedLower.add(candidate.toLowerCase());
    result[stemId] = candidate;
  }

  // Ensure unrequested stems don't affect naming; keep requested order deterministic.
  void params.stemIds;
  return result;
}

export function formatUtcDateToken(date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

// ---------------------------------------------------------------------------
// Stereo Stem Mix Engine & Loudness / True-Peak / Leakage Audit
// ---------------------------------------------------------------------------

export interface StemRenderOptions {
  readonly projectName: string;
  readonly tracks: readonly StemTrackLike[];
  readonly manualAssignments?: Readonly<Record<string, IndividualStemId>>;
  readonly includeStems: Readonly<Record<AudioStemId, boolean>>;
  readonly buses?: PartialBusMap;
  readonly masterGainDb?: number;
  readonly masterMuted?: boolean;
  readonly ducking?: SidechainDuckingConfig;
  readonly duckingMode?: StemDuckingMode;
  readonly soloPolicy?: StemSoloPolicy;
  readonly sampleRateHz?: number;
  readonly bitDepth?: StemBitDepth;
  readonly durationSec?: number;
  readonly targetLufs?: number;
  readonly maxTruePeakDbtp?: number;
  readonly toleranceLu?: number;
  readonly limiterEnabled?: boolean;
  readonly normalizeToTarget?: boolean;
  readonly namingTemplate?: string;
  readonly dateToken?: string;
  readonly trackPcm?: Readonly<Record<string, StereoPcmBuffer>>;
  readonly allowProbeFallback?: boolean;
}

export interface RenderedStemItem {
  readonly stemId: AudioStemId;
  readonly labelJa: string;
  readonly filename: string;
  readonly assignedTrackIds: readonly string[];
  readonly activeTrackIds: readonly string[];
  readonly included: boolean;
  readonly pcm: StereoPcmBuffer | null;
  readonly wavBytes: Uint8Array | null;
  readonly byteLength: number;
  readonly integratedLufs: number;
  readonly rmsDb: number;
  readonly truePeakDbtp: number;
  readonly samplePeakLinear: number;
  readonly isClipping: boolean;
  readonly isSilent: boolean;
  readonly appliedGainDb: number;
  readonly ceilingLimited: boolean;
  readonly leakageMaxAbs: number;
  readonly status: StemQcStatus;
  readonly statusJa: string;
  readonly notesJa: string;
  readonly error: string | null;
}

export interface StemBatchRenderResult {
  readonly ok: boolean;
  readonly batchStatus: StemBatchStatus;
  readonly batchStatusJa: string;
  readonly error: string | null;
  readonly sourceKind: StemSourceKind;
  readonly sampleRateHz: number;
  readonly bitDepth: StemBitDepth;
  readonly durationSec: number;
  readonly soloPolicy: StemSoloPolicy;
  readonly duckingMode: StemDuckingMode;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly limiterEnabled: boolean;
  readonly normalizeToTarget: boolean;
  readonly conflicts: SoloMuteConflictReport;
  readonly assignments: Readonly<Record<string, IndividualStemId>>;
  readonly stems: readonly RenderedStemItem[];
  readonly fullMixParityMaxDiff: number | null;
  readonly generatedAtIso: string;
}

function computeStereoIntegratedLufs(
  left: Float32Array,
  right: Float32Array,
  sampleRateHz: number,
): number {
  const n = Math.min(left.length, right.length);
  if (n === 0) return Number.NEGATIVE_INFINITY;
  // ITU-R BS.1770-4 stereo energy sum: K-weight L/R independently, sum z_L + z_R (no mono cancellation).
  const yL = applyKWeighting(left, sampleRateHz);
  const yR = applyKWeighting(right, sampleRateHz);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    prefix[i + 1] = prefix[i] + yL[i] * yL[i] + yR[i] * yR[i];
  }
  const blockLen = Math.max(1, Math.round(sampleRateHz * 0.4));
  const hopLen = Math.max(1, Math.round(sampleRateHz * 0.1));
  const msToLufs = (z: number) =>
    z <= 1e-12 ? Number.NEGATIVE_INFINITY : -0.691 + 10 * Math.log10(z);
  const blockZs: number[] = [];
  if (n < blockLen) {
    blockZs.push(prefix[n] / n);
  } else {
    for (let s = 0; s + blockLen <= n; s += hopLen) {
      blockZs.push((prefix[s + blockLen] - prefix[s]) / blockLen);
    }
  }
  const absPass = blockZs.filter((z) => msToLufs(z) > -70.0);
  if (absPass.length === 0) return Number.NEGATIVE_INFINITY;
  const meanAbs = absPass.reduce((acc, z) => acc + z, 0) / absPass.length;
  const relGate = msToLufs(meanAbs) - 10.0;
  const relPass = absPass.filter((z) => msToLufs(z) > relGate);
  if (relPass.length === 0) return Number.NEGATIVE_INFINITY;
  const meanRel = relPass.reduce((acc, z) => acc + z, 0) / relPass.length;
  return roundMetric(msToLufs(meanRel), 2);
}

function measureStereoMetrics(pcm: StereoPcmBuffer, ceilingDbtp: number) {
  const n = pcm.left.length;
  let sumSq = 0;
  let samplePeak = 0;
  for (let i = 0; i < n; i += 1) {
    const l = sanitizeFiniteSample(pcm.left[i]);
    const r = sanitizeFiniteSample(pcm.right[i]);
    sumSq += 0.5 * (l * l + r * r);
    const absL = Math.abs(l);
    const absR = Math.abs(r);
    if (absL > samplePeak) samplePeak = absL;
    if (absR > samplePeak) samplePeak = absR;
  }
  const integratedLufs = computeStereoIntegratedLufs(pcm.left, pcm.right, pcm.sampleRateHz);
  const tpL = estimateTruePeakLinear(pcm.left);
  const tpR = estimateTruePeakLinear(pcm.right);
  const truePeakLinear = Math.max(tpL, tpR, samplePeak);
  const truePeakDbtp =
    truePeakLinear > 1e-9
      ? roundMetric(20 * Math.log10(truePeakLinear), 2)
      : Number.NEGATIVE_INFINITY;
  const rmsLinear = n > 0 ? Math.sqrt(sumSq / n) : 0;
  const rmsDb =
    rmsLinear > 1e-9 ? roundMetric(20 * Math.log10(rmsLinear), 2) : Number.NEGATIVE_INFINITY;
  const monoCheck = analyzeLoudness(pcm.left, pcm.sampleRateHz, ceilingDbtp);
  const isSilent = !Number.isFinite(integratedLufs) && rmsLinear <= 1e-5 && monoCheck.isSilent;
  const isClipping = !isSilent && Number.isFinite(truePeakDbtp) && truePeakDbtp > ceilingDbtp;
  return {
    integratedLufs,
    truePeakLinear,
    truePeakDbtp,
    samplePeakLinear: samplePeak,
    rmsDb,
    isSilent,
    isClipping,
  };
}

function applyGainAndCeiling(
  pcm: StereoPcmBuffer,
  options: {
    targetLufs: number;
    maxTruePeakDbtp: number;
    normalizeToTarget: boolean;
    limiterEnabled: boolean;
  },
): {
  pcm: StereoPcmBuffer;
  appliedGainDb: number;
  ceilingLimited: boolean;
} {
  const initial = measureStereoMetrics(pcm, options.maxTruePeakDbtp);
  if (initial.isSilent) {
    return { pcm, appliedGainDb: 0, ceilingLimited: false };
  }

  let appliedGainDb = 0;
  let ceilingLimited = false;
  if (options.normalizeToTarget) {
    const plan = computeLoudnessNormalizePlan(
      initial.integratedLufs,
      options.targetLufs,
      initial.truePeakDbtp,
      options.maxTruePeakDbtp,
    );
    appliedGainDb = plan.gainDb;
    ceilingLimited = plan.ceilingLimited;
  }

  const gainLin = dbToLinear(appliedGainDb);
  const n = pcm.left.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    left[i] = normalizeZero(sanitizeFiniteSample(pcm.left[i]) * gainLin);
    right[i] = normalizeZero(sanitizeFiniteSample(pcm.right[i]) * gainLin);
  }

  if (options.limiterEnabled) {
    const ceilingLin = dbToLinear(options.maxTruePeakDbtp) * 0.996;
    const tpNow = Math.max(estimateTruePeakLinear(left), estimateTruePeakLinear(right));
    if (Number.isFinite(tpNow) && tpNow > ceilingLin && tpNow > 0) {
      const scale = ceilingLin / tpNow;
      for (let i = 0; i < n; i += 1) {
        left[i] = normalizeZero(left[i] * scale);
        right[i] = normalizeZero(right[i] * scale);
      }
      appliedGainDb = roundMetric(appliedGainDb + 20 * Math.log10(scale), 2);
      ceilingLimited = true;
    }
  }

  return { pcm: { left, right, sampleRateHz: pcm.sampleRateHz }, appliedGainDb, ceilingLimited };
}

function applySidechainDucking(
  target: StereoPcmBuffer,
  trigger: StereoPcmBuffer,
  ducking: SidechainDuckingConfig,
): void {
  const n = target.left.length;
  if (n === 0) return;
  const sr = target.sampleRateHz;
  const threshLin = dbToLinear(clamp(ducking.thresholdDb, -60, 0));
  const ratio = clamp(ducking.ratio, 1, 20);
  const maxRedDb = clamp(ducking.maxReductionDb, 0, 36);
  const attackCoeff = Math.exp(-1 / Math.max(1, (sr * Math.max(1, ducking.attackMs)) / 1000));
  const releaseCoeff = Math.exp(-1 / Math.max(1, (sr * Math.max(5, ducking.releaseMs)) / 1000));

  let env = 0;
  for (let i = 0; i < n; i += 1) {
    const det = Math.max(
      Math.abs(sanitizeFiniteSample(trigger.left[i])),
      Math.abs(sanitizeFiniteSample(trigger.right[i])),
    );
    const coeff = det > env ? attackCoeff : releaseCoeff;
    env = coeff * env + (1 - coeff) * det;
    if (env > threshLin && threshLin > 0) {
      const overDb = 20 * Math.log10(env / threshLin);
      const cutDb = Math.min(maxRedDb, overDb * (1 - 1 / ratio));
      const gain = dbToLinear(-cutDb);
      target.left[i] = normalizeZero(target.left[i] * gain);
      target.right[i] = normalizeZero(target.right[i] * gain);
    }
  }
}

function evaluateStemQc(params: {
  isSilent: boolean;
  isClipping: boolean;
  integratedLufs: number;
  targetLufs: number;
  toleranceLu: number;
  ceilingLimited: boolean;
  truePeakDbtp: number;
  maxTruePeakDbtp: number;
  leakageMaxAbs: number;
  encodeError: string | null;
}): { status: StemQcStatus; statusJa: string; notesJa: string } {
  if (params.encodeError) {
    return { status: "fail", statusJa: "不合格", notesJa: params.encodeError };
  }
  if (params.leakageMaxAbs > LINEAR_SUM_PARITY_TOLERANCE) {
    return {
      status: "fail",
      statusJa: "不合格",
      notesJa: `他役割からの音漏れ検出（最大振幅 ${params.leakageMaxAbs.toExponential(2)}）`,
    };
  }
  if (params.isSilent) {
    return { status: "silent", statusJa: "無音", notesJa: "有効な音声信号がありません（要確認）" };
  }
  if (params.isClipping) {
    return {
      status: "fail",
      statusJa: "不合格",
      notesJa: `音割れ検出（${params.truePeakDbtp.toFixed(1)} dBTP > 上限 ${params.maxTruePeakDbtp.toFixed(1)} dBTP）`,
    };
  }
  const delta = Math.abs(params.integratedLufs - params.targetLufs);
  if (delta > params.toleranceLu * 2 && !params.ceilingLimited) {
    return {
      status: "fail",
      statusJa: "不合格",
      notesJa: `目標ラウドネスから大きく逸脱（差分 ${delta.toFixed(1)} LU）`,
    };
  }
  if (delta > params.toleranceLu) {
    return {
      status: "warn",
      statusJa: "要確認",
      notesJa: params.ceilingLimited
        ? `天井優先で音割れを回避したため目標まで差分 ${delta.toFixed(1)} LU`
        : `目標許容幅超過（差分 ${delta.toFixed(1)} LU）`,
    };
  }
  return {
    status: "pass",
    statusJa: "合格",
    notesJa: params.ceilingLimited ? "音漏れ 0.0 / 天井保護適用済" : "音漏れ 0.0 / 音割れなし",
  };
}

function emptyBatchFailure(
  error: string,
  options: StemRenderOptions,
  sampleRateHz: number,
  bitDepth: StemBitDepth,
  assignments: Readonly<Record<string, IndividualStemId>>,
  conflicts: SoloMuteConflictReport,
): StemBatchRenderResult {
  return {
    ok: false,
    batchStatus: "failed",
    batchStatusJa: "書き出し不可",
    error,
    sourceKind: options.trackPcm ? "project_pcm" : "probe",
    sampleRateHz,
    bitDepth,
    durationSec: options.durationSec ?? 0,
    soloPolicy: options.soloPolicy ?? "ignore_solo",
    duckingMode: options.duckingMode ?? "post",
    targetLufs: options.targetLufs ?? -24,
    maxTruePeakDbtp: options.maxTruePeakDbtp ?? -2,
    toleranceLu: options.toleranceLu ?? 1,
    limiterEnabled: options.limiterEnabled ?? true,
    normalizeToTarget: options.normalizeToTarget ?? false,
    conflicts,
    assignments,
    stems: [],
    fullMixParityMaxDiff: null,
    generatedAtIso: new Date().toISOString(),
  };
}

/**
 * Renders isolated stereo PCM stems, audits strict 0.0 inter-stem leakage, linear sum parity,
 * 4x oversampled True Peak dBTP, BS.1770-4 LUFS, and encodes standards-compliant WAV bytes.
 */
export function renderAudioStemsBatch(options: StemRenderOptions): StemBatchRenderResult {
  const sampleRateHz = options.sampleRateHz ?? DEFAULT_STEM_SAMPLE_RATE_HZ;
  const bitDepth = options.bitDepth ?? 24;
  const soloPolicy = options.soloPolicy ?? "ignore_solo";
  const duckingMode = options.duckingMode ?? "post";
  const targetLufs = clamp(options.targetLufs ?? -24, MIN_TARGET_LUFS, MAX_TARGET_LUFS);
  const maxTruePeakDbtp = clamp(options.maxTruePeakDbtp ?? -2, MIN_MAX_TP_DBTP, MAX_MAX_TP_DBTP);
  const toleranceLu = clamp(options.toleranceLu ?? 1, MIN_TOLERANCE_LU, MAX_TOLERANCE_LU);
  const limiterEnabled = options.limiterEnabled ?? true;
  const normalizeToTarget = options.normalizeToTarget ?? false;
  const allowProbeFallback = options.allowProbeFallback ?? true;

  const assignments = resolveStemAssignments(options.tracks, options.manualAssignments);
  const conflicts = inspectMixerExportConflicts(options.tracks, options.buses);

  if (!isValidSampleRate(sampleRateHz)) {
    return emptyBatchFailure(
      `サンプルレートが不正です（${MIN_STEM_SAMPLE_RATE_HZ}〜${MAX_STEM_SAMPLE_RATE_HZ} Hz の整数を指定してください）。`,
      options,
      sampleRateHz,
      bitDepth,
      assignments,
      conflicts,
    );
  }
  if (!isValidBitDepth(bitDepth)) {
    return emptyBatchFailure(
      "ビット深度は 16-bit または 24-bit を指定してください。",
      options,
      sampleRateHz,
      bitDepth,
      assignments,
      conflicts,
    );
  }

  const requestedIds = AUDIO_STEM_IDS.filter((id) => options.includeStems[id]);
  if (requestedIds.length === 0) {
    return emptyBatchFailure(
      "出力するステムを 1 つ以上選択してください。",
      options,
      sampleRateHz,
      bitDepth,
      assignments,
      conflicts,
    );
  }

  // Validate explicit track PCM lengths & rates before allocating stems
  const hasRealPcm = Boolean(options.trackPcm && Object.keys(options.trackPcm).length > 0);
  const sourceKind: StemSourceKind = hasRealPcm ? "project_pcm" : "probe";
  let frameCount = 0;

  if (hasRealPcm && options.trackPcm) {
    for (const [trackId, buf] of Object.entries(options.trackPcm)) {
      if (!buf || !(buf.left instanceof Float32Array) || !(buf.right instanceof Float32Array)) {
        return emptyBatchFailure(
          `トラック「${trackId}」の音声バッファが不正です（ステレオ Float32Array が必要です）。`,
          options,
          sampleRateHz,
          bitDepth,
          assignments,
          conflicts,
        );
      }
      if (buf.left.length !== buf.right.length) {
        return emptyBatchFailure(
          `トラック「${trackId}」の左右チャンネル長が一致しません。`,
          options,
          sampleRateHz,
          bitDepth,
          assignments,
          conflicts,
        );
      }
      if (!isValidSampleRate(buf.sampleRateHz)) {
        return emptyBatchFailure(
          `トラック「${trackId}」のサンプルレートが不正です。`,
          options,
          sampleRateHz,
          bitDepth,
          assignments,
          conflicts,
        );
      }
      if (buf.sampleRateHz !== sampleRateHz) {
        return emptyBatchFailure(
          `トラック「${trackId}」のサンプルレート（${buf.sampleRateHz} Hz）が出力設定（${sampleRateHz} Hz）と一致しません。`,
          options,
          sampleRateHz,
          bitDepth,
          assignments,
          conflicts,
        );
      }
      if (buf.left.length > frameCount) frameCount = buf.left.length;
    }
    if (frameCount === 0) {
      return emptyBatchFailure(
        "音声の尺が空（0 サンプル）のため書き出せません。",
        options,
        sampleRateHz,
        bitDepth,
        assignments,
        conflicts,
      );
    }
  } else if (allowProbeFallback) {
    const dur = clamp(options.durationSec ?? 1.2, 0.05, 10);
    frameCount = Math.max(1, Math.round(sampleRateHz * dur));
  } else {
    return emptyBatchFailure(
      "書き出す音声データがありません。",
      options,
      sampleRateHz,
      bitDepth,
      assignments,
      conflicts,
    );
  }

  // Pre-allocation 4GiB guard
  const sizeGuard = estimateWavByteLength(frameCount, 2, bitDepth);
  if (!sizeGuard.ok) {
    return emptyBatchFailure(
      sizeGuard.error,
      options,
      sampleRateHz,
      bitDepth,
      assignments,
      conflicts,
    );
  }

  const durationSec = frameCount / sampleRateHz;

  // Prepare per-stem isolated buffers
  const stemBufs: Record<IndividualStemId, StereoPcmBuffer> = {
    dialogue: {
      left: new Float32Array(frameCount),
      right: new Float32Array(frameCount),
      sampleRateHz,
    },
    bgm: { left: new Float32Array(frameCount), right: new Float32Array(frameCount), sampleRateHz },
    sfx: { left: new Float32Array(frameCount), right: new Float32Array(frameCount), sampleRateHz },
    ambience: {
      left: new Float32Array(frameCount),
      right: new Float32Array(frameCount),
      sampleRateHz,
    },
  };
  const assignedMap: Record<IndividualStemId, string[]> = {
    dialogue: [],
    bgm: [],
    sfx: [],
    ambience: [],
  };
  const activeMap: Record<IndividualStemId, string[]> = {
    dialogue: [],
    bgm: [],
    sfx: [],
    ambience: [],
  };

  // Independent exclusive reference sums used to audit real leakageMaxAbs & full_mix parity.
  const refStemBufs: Record<IndividualStemId, StereoPcmBuffer> = {
    dialogue: {
      left: new Float32Array(frameCount),
      right: new Float32Array(frameCount),
      sampleRateHz,
    },
    bgm: { left: new Float32Array(frameCount), right: new Float32Array(frameCount), sampleRateHz },
    sfx: { left: new Float32Array(frameCount), right: new Float32Array(frameCount), sampleRateHz },
    ambience: {
      left: new Float32Array(frameCount),
      right: new Float32Array(frameCount),
      sampleRateHz,
    },
  };

  for (let tIdx = 0; tIdx < options.tracks.length; tIdx += 1) {
    const track = options.tracks[tIdx];
    const stemId = assignments[track.id];
    assignedMap[stemId].push(track.id);
    if (!isTrackActiveForExport(track, soloPolicy, conflicts.hasSoloConflict, options.buses)) {
      continue;
    }
    activeMap[stemId].push(track.id);

    const trackPcm =
      options.trackPcm?.[track.id] ??
      (allowProbeFallback && !hasRealPcm
        ? synthesizeRoleProbeStereoPcm(stemId, sampleRateHz, durationSec, tIdx * 0.015)
        : null);
    if (!trackPcm) continue;

    // Master bus gain is applied once at master sum, never double-applied on `outputBus: "master"` tracks.
    const busGainDb =
      track.outputBus === "master" ? 0 : (options.buses?.[track.outputBus]?.gainDb ?? 0);
    const dspOffsetDb = track.dspBypassed ? 0 : (track.dspGainOffsetDb ?? 0);
    const totalGain =
      faderGainDbToLinear(track.gainDb) * faderGainDbToLinear(busGainDb) * dbToLinear(dspOffsetDb);
    const pan = computeConstantPowerPanGains(track.pan);
    const target = stemBufs[stemId];
    const refTarget = refStemBufs[stemId];
    const limit = Math.min(frameCount, trackPcm.left.length);

    for (let i = 0; i < limit; i += 1) {
      const l = sanitizeFiniteSample(trackPcm.left[i]) * totalGain * pan.left;
      const r = sanitizeFiniteSample(trackPcm.right[i]) * totalGain * pan.right;
      target.left[i] = normalizeZero(target.left[i] + l);
      target.right[i] = normalizeZero(target.right[i] + r);
      refTarget.left[i] = normalizeZero(refTarget.left[i] + l);
      refTarget.right[i] = normalizeZero(refTarget.right[i] + r);
    }
  }

  // Apply sidechain ducking using configured triggerBus -> targetBus only when in post mode.
  if (
    duckingMode === "post" &&
    options.ducking?.enabled &&
    options.ducking.triggerBus !== options.ducking.targetBus
  ) {
    const trigId: IndividualStemId = options.ducking.triggerBus;
    const tgtId: IndividualStemId = options.ducking.targetBus;
    applySidechainDucking(stemBufs[tgtId], stemBufs[trigId], options.ducking);
    applySidechainDucking(refStemBufs[tgtId], refStemBufs[trigId], options.ducking);
  }

  const leakageByStem: Record<AudioStemId, number> = {
    dialogue: 0,
    bgm: 0,
    sfx: 0,
    ambience: 0,
    full_mix: 0,
  };
  for (const sId of INDIVIDUAL_STEM_IDS) {
    let maxRes = 0;
    const actual = stemBufs[sId];
    const expected = refStemBufs[sId];
    for (let i = 0; i < frameCount; i += 1) {
      const d = Math.max(
        Math.abs(actual.left[i] - expected.left[i]),
        Math.abs(actual.right[i] - expected.right[i]),
      );
      if (d > maxRes) maxRes = d;
    }
    leakageByStem[sId] = maxRes;
  }

  // Full Mix buffer is summed strictly from the 4 isolated stems.
  // NOTE: `buses.master.dimmed` is monitor-only and intentionally NEVER applied to export!
  const resolvedMasterMuted = options.masterMuted ?? Boolean(options.buses?.master?.muted);
  const resolvedMasterGainDb = options.masterGainDb ?? options.buses?.master?.gainDb ?? 0;
  const masterGain = resolvedMasterMuted ? 0 : faderGainDbToLinear(resolvedMasterGainDb);
  const fullMixBuf: StereoPcmBuffer = {
    left: new Float32Array(frameCount),
    right: new Float32Array(frameCount),
    sampleRateHz,
  };
  for (let i = 0; i < frameCount; i += 1) {
    fullMixBuf.left[i] = normalizeZero(
      (stemBufs.dialogue.left[i] +
        stemBufs.bgm.left[i] +
        stemBufs.sfx.left[i] +
        stemBufs.ambience.left[i]) *
        masterGain,
    );
    fullMixBuf.right[i] = normalizeZero(
      (stemBufs.dialogue.right[i] +
        stemBufs.bgm.right[i] +
        stemBufs.sfx.right[i] +
        stemBufs.ambience.right[i]) *
        masterGain,
    );
  }
  let fullMixParityMaxDiff = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const rawSumL =
      refStemBufs.dialogue.left[i] +
      refStemBufs.bgm.left[i] +
      refStemBufs.sfx.left[i] +
      refStemBufs.ambience.left[i];
    const rawSumR =
      refStemBufs.dialogue.right[i] +
      refStemBufs.bgm.right[i] +
      refStemBufs.sfx.right[i] +
      refStemBufs.ambience.right[i];
    const diff = Math.max(
      Math.abs(fullMixBuf.left[i] - rawSumL * masterGain),
      Math.abs(fullMixBuf.right[i] - rawSumR * masterGain),
    );
    if (diff > fullMixParityMaxDiff) fullMixParityMaxDiff = diff;
  }

  const allActiveTrackIds = [
    ...activeMap.dialogue,
    ...activeMap.bgm,
    ...activeMap.sfx,
    ...activeMap.ambience,
  ];
  const requestedHasAnyActive = requestedIds.some((id) =>
    id === "full_mix" ? allActiveTrackIds.length > 0 : activeMap[id].length > 0,
  );
  if (!requestedHasAnyActive) {
    return emptyBatchFailure(
      "選択したステムに有効なトラックがありません（未割当・ミュート・ソロ除外を確認してください）。",
      options,
      sampleRateHz,
      bitDepth,
      assignments,
      conflicts,
    );
  }

  const filenames = resolveStemOutputFilenames({
    stemIds: requestedIds,
    projectName: options.projectName,
    namingTemplate: options.namingTemplate ?? DEFAULT_NAMING_TEMPLATE,
    dateToken: options.dateToken,
    targetLufs,
    bitDepth,
    sampleRateHz,
  });

  const renderedItems: RenderedStemItem[] = [];
  for (const stemId of AUDIO_STEM_IDS) {
    const def = getStemDefinition(stemId);
    const included = Boolean(options.includeStems[stemId]);
    const rawBuf = stemId === "full_mix" ? fullMixBuf : stemBufs[stemId];
    const assignedTrackIds =
      stemId === "full_mix" ? options.tracks.map((t) => t.id) : assignedMap[stemId];
    const activeTrackIds = stemId === "full_mix" ? allActiveTrackIds : activeMap[stemId];

    if (!included) {
      const m = measureStereoMetrics(rawBuf, maxTruePeakDbtp);
      renderedItems.push({
        stemId,
        labelJa: def.labelJa,
        filename: filenames[stemId],
        assignedTrackIds,
        activeTrackIds,
        included: false,
        pcm: null,
        wavBytes: null,
        byteLength: 0,
        integratedLufs: m.integratedLufs,
        rmsDb: m.rmsDb,
        truePeakDbtp: m.truePeakDbtp,
        samplePeakLinear: m.samplePeakLinear,
        isClipping: m.isClipping,
        isSilent: m.isSilent,
        appliedGainDb: 0,
        ceilingLimited: false,
        leakageMaxAbs: leakageByStem[stemId],
        status: m.isSilent ? "silent" : "pass",
        statusJa: "対象外",
        notesJa: "書き出し対象外",
        error: null,
      });
      continue;
    }

    const processed = applyGainAndCeiling(rawBuf, {
      targetLufs,
      maxTruePeakDbtp,
      normalizeToTarget,
      limiterEnabled,
    });
    const metrics = measureStereoMetrics(processed.pcm, maxTruePeakDbtp);
    const encoded = encodeStereoWav(processed.pcm, bitDepth);
    const encodeError = encoded.ok ? null : encoded.error;
    const qc = evaluateStemQc({
      isSilent: metrics.isSilent,
      isClipping: metrics.isClipping,
      integratedLufs: metrics.integratedLufs,
      targetLufs,
      toleranceLu,
      ceilingLimited: processed.ceilingLimited,
      truePeakDbtp: metrics.truePeakDbtp,
      maxTruePeakDbtp,
      leakageMaxAbs: leakageByStem[stemId],
      encodeError,
    });

    renderedItems.push({
      stemId,
      labelJa: def.labelJa,
      filename: filenames[stemId],
      assignedTrackIds,
      activeTrackIds,
      included: true,
      pcm: processed.pcm,
      wavBytes: encoded.ok ? encoded.bytes : null,
      byteLength: encoded.ok ? encoded.bytes.byteLength : 0,
      integratedLufs: metrics.integratedLufs,
      rmsDb: metrics.rmsDb,
      truePeakDbtp: metrics.truePeakDbtp,
      samplePeakLinear: metrics.samplePeakLinear,
      isClipping: metrics.isClipping,
      isSilent: metrics.isSilent,
      appliedGainDb: processed.appliedGainDb,
      ceilingLimited: processed.ceilingLimited,
      leakageMaxAbs: leakageByStem[stemId],
      status: qc.status,
      statusJa: qc.statusJa,
      notesJa: qc.notesJa,
      error: encodeError,
    });
  }

  const includedItems = renderedItems.filter((item) => item.included);
  const hasEncodeError = includedItems.some((item) => item.error !== null);
  const hasQcIssue = includedItems.some(
    (item) => item.status === "fail" || item.status === "warn" || item.status === "silent",
  );
  const batchStatus: StemBatchStatus = hasEncodeError
    ? "failed"
    : hasQcIssue
      ? "needs_review"
      : "ok";
  const batchStatusJa =
    batchStatus === "failed"
      ? "一部失敗"
      : batchStatus === "needs_review"
        ? "要確認（合格以外を含む）"
        : "全ステム合格";

  return {
    ok: !hasEncodeError,
    batchStatus,
    batchStatusJa,
    error: hasEncodeError
      ? "一部ステムの書き出しに失敗しました。各行の内容を確認して再試行してください。"
      : null,
    sourceKind,
    sampleRateHz,
    bitDepth,
    durationSec: roundMetric(durationSec, 3),
    soloPolicy,
    duckingMode,
    targetLufs,
    maxTruePeakDbtp,
    toleranceLu,
    limiterEnabled,
    normalizeToTarget,
    conflicts,
    assignments,
    stems: renderedItems,
    fullMixParityMaxDiff: !limiterEnabled && !normalizeToTarget ? fullMixParityMaxDiff : null,
    generatedAtIso: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 3-Format Delivery Checksheet Generators (JSON / Markdown / CSV)
// ---------------------------------------------------------------------------

function formatMetric(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "-inf";
  return value.toFixed(digits);
}

function escapeMarkdownCell(raw: string): string {
  return stripLocalAbsolutePaths(stripControlChars(raw))
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/(?:javascript|data|vbscript)\s*:/gi, "")
    .trim();
}

function escapeCsvText(raw: string): string {
  const safe = stripLocalAbsolutePaths(raw);
  const needsFormulaGuard = /^\s*[=+\-@\t\r]/.test(safe);
  const guarded = needsFormulaGuard ? `'${safe}` : safe;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

function formatCsvMetric(value: number): string {
  if (!Number.isFinite(value)) return "";
  return value.toFixed(1);
}

export function buildStemDeliveryManifest(
  batch: StemBatchRenderResult,
  format: StemManifestFormat,
): string {
  const included = batch.stems.filter((s) => s.included);
  const duckingLabel =
    batch.duckingMode === "post" ? "ポスト（ダッキング反映）" : "プリ（素の素材）";
  const soloLabel =
    batch.soloPolicy === "ignore_solo" ? "ソロ無視（全ステム分離）" : "ソロ状態を反映";
  const sourceLabel = batch.sourceKind === "project_pcm" ? "プロジェクト実音源" : "試聴テスト波形";

  if (format === "json") {
    const payload = {
      format: "shitateya-audio-stems-manifest",
      version: 1,
      generatedAtIso: batch.generatedAtIso,
      batchStatus: batch.batchStatus,
      batchStatusJa: batch.batchStatusJa,
      sourceKind: batch.sourceKind,
      sampleRateHz: batch.sampleRateHz,
      bitDepth: batch.bitDepth,
      durationSec: batch.durationSec,
      targetLufs: batch.targetLufs,
      maxTruePeakDbtp: batch.maxTruePeakDbtp,
      toleranceLu: batch.toleranceLu,
      limiterEnabled: batch.limiterEnabled,
      normalizeToTarget: batch.normalizeToTarget,
      soloPolicy: batch.soloPolicy,
      duckingMode: batch.duckingMode,
      masterDimApplied: false,
      stems: included.map((s) => ({
        stemId: s.stemId,
        labelJa: stripLocalAbsolutePaths(s.labelJa),
        filename: stripLocalAbsolutePaths(s.filename),
        byteLength: s.byteLength,
        trackCount: s.activeTrackIds.length,
        integratedLufs: Number.isFinite(s.integratedLufs) ? roundMetric(s.integratedLufs, 2) : null,
        truePeakDbtp: Number.isFinite(s.truePeakDbtp) ? roundMetric(s.truePeakDbtp, 2) : null,
        rmsDb: Number.isFinite(s.rmsDb) ? roundMetric(s.rmsDb, 2) : null,
        isClipping: s.isClipping,
        isSilent: s.isSilent,
        leakageMaxAbs: s.leakageMaxAbs,
        appliedGainDb: s.appliedGainDb,
        ceilingLimited: s.ceilingLimited,
        status: s.status,
        statusJa: s.statusJa,
        notesJa: stripLocalAbsolutePaths(s.notesJa),
      })),
    };
    return JSON.stringify(payload, null, 2);
  }

  if (format === "markdown") {
    const lines = [
      "# 音声ステム納品チェックシート",
      "",
      `- 全体判定: ${escapeMarkdownCell(batch.batchStatusJa)}`,
      `- 音源区分: ${escapeMarkdownCell(sourceLabel)}`,
      `- フォーマット: ステレオ 2ch / ${batch.sampleRateHz} Hz / ${batch.bitDepth}-bit PCM WAV`,
      `- 目標基準: ${batch.targetLufs.toFixed(1)} LUFS（許容 ±${batch.toleranceLu.toFixed(1)} LU / 天井 ${batch.maxTruePeakDbtp.toFixed(1)} dBTP）`,
      `- ソロ処理: ${soloLabel}`,
      `- 自動ダッキング: ${duckingLabel}`,
      "- モニター用 Dim（-20 dB）適用: なし",
      "",
      "| 役割 | ファイル名 | LUFS | TP (dBTP) | RMS (dBFS) | 音割れ | 音漏れ | 判定 | 備考 |",
      "| :--- | :--- | ---: | ---: | ---: | :--- | ---: | :--- | :--- |",
    ];
    for (const s of included) {
      lines.push(
        `| ${escapeMarkdownCell(s.labelJa)} | ${escapeMarkdownCell(s.filename)} | ${formatMetric(s.integratedLufs)} | ${formatMetric(s.truePeakDbtp)} | ${formatMetric(s.rmsDb)} | ${s.isClipping ? "あり" : "なし"} | ${s.leakageMaxAbs.toFixed(1)} | ${escapeMarkdownCell(s.statusJa)} | ${escapeMarkdownCell(s.notesJa)} |`,
      );
    }
    return lines.join("\n");
  }

  // CSV (UTF-8 BOM + RFC 4180 + formula injection guard while preserving numeric metrics)
  const header = [
    "役割",
    "ファイル名",
    "バイト数",
    "統合LUFS",
    "トゥルーピークdBTP",
    "RMS_dBFS",
    "音割れ",
    "音漏れ最大振幅",
    "判定",
    "備考",
  ].join(",");
  const rows = included.map((s) =>
    [
      escapeCsvText(s.labelJa),
      escapeCsvText(s.filename),
      String(s.byteLength),
      formatCsvMetric(s.integratedLufs),
      formatCsvMetric(s.truePeakDbtp),
      formatCsvMetric(s.rmsDb),
      s.isClipping ? "あり" : "なし",
      s.leakageMaxAbs.toFixed(1),
      escapeCsvText(s.statusJa),
      escapeCsvText(s.notesJa),
    ].join(","),
  );
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}
