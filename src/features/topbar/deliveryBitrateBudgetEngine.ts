/**
 * Issue #1381: Multi-Platform Delivery Encode Bitrate, Effective BPP,
 * GOP Interval, File Size Cap, Loudness (LUFS / True Peak) & 10-bit/HDR Budget Engine.
 * Pure TypeScript domain module (zero DOM, zero storage, zero React).
 */

export const DBB_PACK_SCHEMA = "shitateya.delivery_bitrate_budget_pack";
export const DBB_PACK_VERSION = 1;
export const DBB_STORAGE_SCHEMA = "shitateya.delivery_bitrate_budget_storage";
export const DBB_STORAGE_VERSION = 1;
export const DBB_QUARANTINE_SCHEMA = "shitateya.delivery_bitrate_budget_quarantine";
export const DBB_QUARANTINE_VERSION = 1;

export const DBB_MAX_PACK_BYTES = 1_048_576; // 1 MiB
export const DBB_MAX_PACK_NODES = 10_000;
export const DBB_MAX_PACK_DEPTH = 16;

export const DBB_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB
export const DBB_MAX_STORAGE_NODES = 100_000;
export const DBB_MAX_STORAGE_DEPTH = 16;

export const DBB_UNDO_LIMIT = 50;
export const DBB_MAX_LABEL_LENGTH = 80;
export const DBB_CSV_BOM = "\uFEFF";
export const DBB_EPS = 1e-6;
export const DBB_FPS_TOLERANCE = 0.02;
export const DBB_BPP_FAIL_THRESHOLD = 0.04;
export const DBB_BPP_WARN_THRESHOLD = 0.07;

export const DBB_ALLOWED_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;
export type DbbFps = (typeof DBB_ALLOWED_FPS)[number];

export const DBB_PROFILE_IDS = [
  "youtube_4k_sdr",
  "youtube_4k_hdr",
  "tiktok_reels_vertical",
  "broadcast_xdcam_hd422",
  "prores_422_hq_master",
  "web_lightweight_h264",
] as const;
export type DbbProfileId = (typeof DBB_PROFILE_IDS)[number];

export const DBB_SAMPLE_IDS = [
  "yt_4k_master_pass",
  "yt_4k_hdr_10bit_pass",
  "tiktok_short_pass",
  "broadcast_xdcam_pass",
  "low_bpp_gop_warn",
  "size_loudness_hdr_fail",
] as const;
export type DbbSampleId = (typeof DBB_SAMPLE_IDS)[number];

export const DBB_CODECS = ["h264", "hevc", "av1", "xdcam_hd422", "prores_422_hq"] as const;
export type DbbCodec = (typeof DBB_CODECS)[number];

export const DBB_CONTAINERS = ["mp4", "mov", "mxf"] as const;
export type DbbContainer = (typeof DBB_CONTAINERS)[number];

export const DBB_AUDIO_CODECS = ["aac", "pcm"] as const;
export type DbbAudioCodec = (typeof DBB_AUDIO_CODECS)[number];

export const DBB_BIT_DEPTHS = [8, 10] as const;
export type DbbBitDepth = (typeof DBB_BIT_DEPTHS)[number];

export const DBB_COLOR_TRANSFERS = ["sdr_bt709", "bt2020_pq", "bt2020_hlg"] as const;
export type DbbColorTransfer = (typeof DBB_COLOR_TRANSFERS)[number];

export type DbbOverallStatus = "pass" | "warn" | "fail";
export type DbbSeverity = "warn" | "fail";

export type DbbIssueCode =
  | "codec_mismatch"
  | "container_mismatch"
  | "fps_mismatch"
  | "aspect_ratio_mismatch"
  | "resolution_below_target"
  | "bit_depth_low"
  | "hdr_transfer_missing"
  | "hdr_on_sdr_profile"
  | "audio_codec_mismatch"
  | "bpp_critical_fail"
  | "bpp_low_warn"
  | "bitrate_excessive_warn"
  | "gop_intra_required"
  | "open_gop_broadcast"
  | "gop_frames_over"
  | "gop_long_fail"
  | "gop_long_warn"
  | "loudness_out_of_range"
  | "loudness_drift_warn"
  | "true_peak_over"
  | "file_size_over"
  | "file_size_near_limit"
  | "duration_over";

export interface DbbIssue {
  readonly code: DbbIssueCode;
  readonly severity: DbbSeverity;
  readonly category: "video" | "codec" | "gop" | "audio" | "size" | "color";
  readonly title: string;
  readonly detail: string;
}

export interface DbbProfileDefinition {
  readonly id: DbbProfileId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly recommendedWidth: number | null;
  readonly recommendedHeight: number | null;
  readonly requiredAspectRatio: number | null;
  readonly recommendedAspectRatio: number | null;
  readonly requiredFps: readonly DbbFps[] | null;
  readonly allowedCodecs: readonly DbbCodec[];
  readonly allowedContainers: readonly DbbContainer[];
  readonly recommendedVideoMinKbps: number;
  readonly recommendedVideoMaxKbps: number;
  readonly maxEfficientBpp: number;
  readonly requires10Bit: boolean;
  readonly requiresHdr: boolean;
  readonly prefersSdr: boolean;
  readonly requiredAudioCodec: DbbAudioCodec | null;
  readonly preferredAudioCodec: DbbAudioCodec | null;
  readonly targetLufs: number;
  readonly lufsTolerance: number;
  readonly maxTruePeakDbtp: number;
  readonly requiresIntraFrame: boolean;
  readonly requiresClosedGop: boolean;
  readonly maxGopFrames: number | null;
  readonly maxGopSec: number | null;
  readonly maxFileSizeMiB: number | null;
  readonly maxDurationSec: number | null;
}

export const DBB_CONTAINER_OVERHEAD_RATIO: Readonly<Record<DbbContainer, number>> = {
  mp4: 0.015,
  mov: 0.02,
  mxf: 0.03,
};

export const DBB_CODEC_EFFICIENCY_FACTOR: Readonly<Record<DbbCodec, number>> = {
  h264: 1.0,
  hevc: 1.55,
  av1: 1.9,
  xdcam_hd422: 0.85,
  prores_422_hq: 0.35, // Intra-frame conversion factor (no inter-frame prediction)
};

export const DBB_CODEC_LABELS: Readonly<Record<DbbCodec, string>> = {
  h264: "H.264 / AVC",
  hevc: "HEVC / H.265",
  av1: "AV1",
  xdcam_hd422: "MPEG-2 XDCAM HD422",
  prores_422_hq: "ProRes 422 HQ (Intra)",
};

export const DBB_COLOR_TRANSFER_LABELS: Readonly<Record<DbbColorTransfer, string>> = {
  sdr_bt709: "SDR (BT.709)",
  bt2020_pq: "HDR10 (BT.2020 PQ)",
  bt2020_hlg: "HLG (BT.2020 HLG)",
};

export const DBB_PROFILES: readonly DbbProfileDefinition[] = [
  {
    id: "youtube_4k_sdr",
    label: "YouTube 4K SDR (3840×2160)",
    shortLabel: "YouTube 4K SDR",
    description: "35–68 Mbps・H.264/HEVC/AV1・-14 LUFS ±2・≤-1.0 dBTP・GOP ≤2.0s",
    recommendedWidth: 3840,
    recommendedHeight: 2160,
    requiredAspectRatio: null,
    recommendedAspectRatio: 16 / 9,
    requiredFps: null,
    allowedCodecs: ["h264", "hevc", "av1"],
    allowedContainers: ["mp4", "mov"],
    recommendedVideoMinKbps: 35_000,
    recommendedVideoMaxKbps: 68_000,
    maxEfficientBpp: 0.55,
    requires10Bit: false,
    requiresHdr: false,
    prefersSdr: true,
    requiredAudioCodec: null,
    preferredAudioCodec: "aac",
    targetLufs: -14.0,
    lufsTolerance: 2.0,
    maxTruePeakDbtp: -1.0,
    requiresIntraFrame: false,
    requiresClosedGop: false,
    maxGopFrames: null,
    maxGopSec: 2.0,
    maxFileSizeMiB: null,
    maxDurationSec: 43_200,
  },
  {
    id: "youtube_4k_hdr",
    label: "YouTube 4K HDR 10-bit (BT.2020)",
    shortLabel: "YouTube 4K HDR",
    description: "10-bit・PQ/HLG 必須・44–85 Mbps・-14 LUFS ±2・≤-1.0 dBTP・GOP ≤2.0s",
    recommendedWidth: 3840,
    recommendedHeight: 2160,
    requiredAspectRatio: null,
    recommendedAspectRatio: 16 / 9,
    requiredFps: null,
    allowedCodecs: ["h264", "hevc", "av1"],
    allowedContainers: ["mp4", "mov"],
    recommendedVideoMinKbps: 44_000,
    recommendedVideoMaxKbps: 85_000,
    maxEfficientBpp: 0.65,
    requires10Bit: true,
    requiresHdr: true,
    prefersSdr: false,
    requiredAudioCodec: null,
    preferredAudioCodec: "aac",
    targetLufs: -14.0,
    lufsTolerance: 2.0,
    maxTruePeakDbtp: -1.0,
    requiresIntraFrame: false,
    requiresClosedGop: false,
    maxGopFrames: null,
    maxGopSec: 2.0,
    maxFileSizeMiB: null,
    maxDurationSec: 43_200,
  },
  {
    id: "tiktok_reels_vertical",
    label: "TikTok / Reels 縦型 (1080×1920)",
    shortLabel: "TikTok/Reels",
    description: "9:16 必須・上限 287 MiB・最大 600s・-14 LUFS ±2・≤-1.0 dBTP",
    recommendedWidth: 1080,
    recommendedHeight: 1920,
    requiredAspectRatio: 9 / 16,
    recommendedAspectRatio: 9 / 16,
    requiredFps: null,
    allowedCodecs: ["h264", "hevc"],
    allowedContainers: ["mp4", "mov"],
    recommendedVideoMinKbps: 6_000,
    recommendedVideoMaxKbps: 25_000,
    maxEfficientBpp: 0.65,
    requires10Bit: false,
    requiresHdr: false,
    prefersSdr: true,
    requiredAudioCodec: null,
    preferredAudioCodec: "aac",
    targetLufs: -14.0,
    lufsTolerance: 2.0,
    maxTruePeakDbtp: -1.0,
    requiresIntraFrame: false,
    requiresClosedGop: false,
    maxGopFrames: null,
    maxGopSec: 2.0,
    maxFileSizeMiB: 287,
    maxDurationSec: 600,
  },
  {
    id: "broadcast_xdcam_hd422",
    label: "放送 XDCAM HD422 (1080i/p 50M)",
    shortLabel: "放送 XDCAM",
    description: "25/29.97fps・閉 GOP ≤15・PCM・-24 LUFS ±1・≤-2.0 dBTP",
    recommendedWidth: 1920,
    recommendedHeight: 1080,
    requiredAspectRatio: 16 / 9,
    recommendedAspectRatio: 16 / 9,
    requiredFps: [25, 29.97],
    allowedCodecs: ["xdcam_hd422", "h264"],
    allowedContainers: ["mxf", "mov"],
    recommendedVideoMinKbps: 45_000,
    recommendedVideoMaxKbps: 55_000,
    maxEfficientBpp: 0.95,
    requires10Bit: false,
    requiresHdr: false,
    prefersSdr: true,
    requiredAudioCodec: "pcm",
    preferredAudioCodec: "pcm",
    targetLufs: -24.0,
    lufsTolerance: 1.0,
    maxTruePeakDbtp: -2.0,
    requiresIntraFrame: false,
    requiresClosedGop: true,
    maxGopFrames: 15,
    maxGopSec: null,
    maxFileSizeMiB: null,
    maxDurationSec: null,
  },
  {
    id: "prores_422_hq_master",
    label: "ProRes 422 HQ マスター (Intra)",
    shortLabel: "ProRes 422 HQ",
    description: "Intra GOP=1・10-bit・PCM 必須・220 Mbps@1080p30 基準",
    recommendedWidth: null,
    recommendedHeight: null,
    requiredAspectRatio: null,
    recommendedAspectRatio: null,
    requiredFps: null,
    allowedCodecs: ["prores_422_hq"],
    allowedContainers: ["mov", "mxf"],
    recommendedVideoMinKbps: 180_000,
    recommendedVideoMaxKbps: 260_000,
    maxEfficientBpp: 1.55,
    requires10Bit: true,
    requiresHdr: false,
    prefersSdr: false,
    requiredAudioCodec: "pcm",
    preferredAudioCodec: "pcm",
    targetLufs: -24.0,
    lufsTolerance: 2.0,
    maxTruePeakDbtp: -1.0,
    requiresIntraFrame: true,
    requiresClosedGop: false,
    maxGopFrames: 1,
    maxGopSec: null,
    maxFileSizeMiB: null,
    maxDurationSec: null,
  },
  {
    id: "web_lightweight_h264",
    label: "Web 軽量配信 H.264 (上限 50 MiB)",
    shortLabel: "Web 軽量 50M",
    description: "1920×1080・厳格上限 50 MiB・MP4・2–8 Mbps・-14 LUFS ±2",
    recommendedWidth: 1920,
    recommendedHeight: 1080,
    requiredAspectRatio: null,
    recommendedAspectRatio: 16 / 9,
    requiredFps: null,
    allowedCodecs: ["h264", "hevc", "av1"],
    allowedContainers: ["mp4"],
    recommendedVideoMinKbps: 2_000,
    recommendedVideoMaxKbps: 8_000,
    maxEfficientBpp: 0.35,
    requires10Bit: false,
    requiresHdr: false,
    prefersSdr: true,
    requiredAudioCodec: null,
    preferredAudioCodec: "aac",
    targetLufs: -14.0,
    lufsTolerance: 2.0,
    maxTruePeakDbtp: -1.0,
    requiresIntraFrame: false,
    requiresClosedGop: false,
    maxGopFrames: null,
    maxGopSec: 4.0,
    maxFileSizeMiB: 50,
    maxDurationSec: null,
  },
] as const;

export interface DbbConfig {
  readonly label: string;
  readonly profileId: DbbProfileId;
  readonly sampleId: DbbSampleId | "custom";
  readonly width: number;
  readonly height: number;
  readonly fps: DbbFps;
  readonly codec: DbbCodec;
  readonly container: DbbContainer;
  readonly audioCodec: DbbAudioCodec;
  readonly durationSec: number;
  readonly videoBitrateKbps: number;
  readonly audioBitrateKbps: number;
  readonly gopFrames: number;
  readonly closedGop: boolean;
  readonly bitDepth: DbbBitDepth;
  readonly colorTransfer: DbbColorTransfer;
  readonly integratedLufs: number;
  readonly truePeakDbtp: number;
  readonly customMaxFileSizeMiB: number | null;
}

export interface DbbSampleDefinition {
  readonly id: DbbSampleId;
  readonly label: string;
  readonly description: string;
  readonly config: DbbConfig;
}

export const DBB_SAMPLE_DEFINITIONS: readonly DbbSampleDefinition[] = [
  {
    id: "yt_4k_master_pass",
    label: "YouTube 4K SDR 合格",
    description: "45 Mbps H.264 / 30fps / 10分 / -14 LUFS（全項目合格）",
    config: {
      label: "YouTube 4K SDR 合格",
      profileId: "youtube_4k_sdr",
      sampleId: "yt_4k_master_pass",
      width: 3840,
      height: 2160,
      fps: 30,
      codec: "h264",
      container: "mp4",
      audioCodec: "aac",
      durationSec: 600,
      videoBitrateKbps: 45_000,
      audioBitrateKbps: 320,
      gopFrames: 30,
      closedGop: true,
      bitDepth: 8,
      colorTransfer: "sdr_bt709",
      integratedLufs: -14.0,
      truePeakDbtp: -1.5,
      customMaxFileSizeMiB: null,
    },
  },
  {
    id: "yt_4k_hdr_10bit_pass",
    label: "YouTube 4K HDR 10-bit 合格",
    description: "55 Mbps HEVC / 10-bit PQ / 5分（HDR 適合合格）",
    config: {
      label: "YouTube 4K HDR 10-bit 合格",
      profileId: "youtube_4k_hdr",
      sampleId: "yt_4k_hdr_10bit_pass",
      width: 3840,
      height: 2160,
      fps: 30,
      codec: "hevc",
      container: "mp4",
      audioCodec: "aac",
      durationSec: 300,
      videoBitrateKbps: 55_000,
      audioBitrateKbps: 384,
      gopFrames: 30,
      closedGop: true,
      bitDepth: 10,
      colorTransfer: "bt2020_pq",
      integratedLufs: -14.0,
      truePeakDbtp: -1.5,
      customMaxFileSizeMiB: null,
    },
  },
  {
    id: "tiktok_short_pass",
    label: "TikTok/Reels 9:16 60秒合格",
    description: "1080×1920 / 12 Mbps / 60秒 / 88.5 MiB（上限 287 MiB 内）",
    config: {
      label: "TikTok/Reels 9:16 60秒合格",
      profileId: "tiktok_reels_vertical",
      sampleId: "tiktok_short_pass",
      width: 1080,
      height: 1920,
      fps: 30,
      codec: "h264",
      container: "mp4",
      audioCodec: "aac",
      durationSec: 60,
      videoBitrateKbps: 12_000,
      audioBitrateKbps: 192,
      gopFrames: 30,
      closedGop: true,
      bitDepth: 8,
      colorTransfer: "sdr_bt709",
      integratedLufs: -14.0,
      truePeakDbtp: -1.2,
      customMaxFileSizeMiB: null,
    },
  },
  {
    id: "broadcast_xdcam_pass",
    label: "放送 XDCAM HD422 -24LKFS 合格",
    description: "29.97fps / 50M MXF / 閉GOP 15 / PCM / -24 LUFS",
    config: {
      label: "放送 XDCAM HD422 -24LKFS 合格",
      profileId: "broadcast_xdcam_hd422",
      sampleId: "broadcast_xdcam_pass",
      width: 1920,
      height: 1080,
      fps: 29.97,
      codec: "xdcam_hd422",
      container: "mxf",
      audioCodec: "pcm",
      durationSec: 180,
      videoBitrateKbps: 50_000,
      audioBitrateKbps: 2_304,
      gopFrames: 15,
      closedGop: true,
      bitDepth: 8,
      colorTransfer: "sdr_bt709",
      integratedLufs: -24.0,
      truePeakDbtp: -2.5,
      customMaxFileSizeMiB: null,
    },
  },
  {
    id: "low_bpp_gop_warn",
    label: "低 BPP・長 GOP 警告テスト",
    description: "14 Mbps 4K（effBPP≈0.056）＋ GOP 90（3.0s > 2.0s）",
    config: {
      label: "低 BPP・長 GOP 警告テスト",
      profileId: "youtube_4k_sdr",
      sampleId: "low_bpp_gop_warn",
      width: 3840,
      height: 2160,
      fps: 30,
      codec: "h264",
      container: "mp4",
      audioCodec: "aac",
      durationSec: 180,
      videoBitrateKbps: 14_000,
      audioBitrateKbps: 256,
      gopFrames: 90,
      closedGop: true,
      bitDepth: 8,
      colorTransfer: "sdr_bt709",
      integratedLufs: -14.0,
      truePeakDbtp: -1.5,
      customMaxFileSizeMiB: null,
    },
  },
  {
    id: "size_loudness_hdr_fail",
    label: "容量超過＋TP超過＋10-bit欠落",
    description: "HDR 規格に 8-bit SDR・+0.5dBTP・-9LUFS・875.8 MiB/500 MiB",
    config: {
      label: "容量超過＋TP超過＋10-bit欠落",
      profileId: "youtube_4k_hdr",
      sampleId: "size_loudness_hdr_fail",
      width: 3840,
      height: 2160,
      fps: 30,
      codec: "h264",
      container: "mp4",
      audioCodec: "aac",
      durationSec: 120,
      videoBitrateKbps: 60_000,
      audioBitrateKbps: 320,
      gopFrames: 30,
      closedGop: true,
      bitDepth: 8,
      colorTransfer: "sdr_bt709",
      integratedLufs: -9.0,
      truePeakDbtp: 0.5,
      customMaxFileSizeMiB: 500,
    },
  },
] as const;

export interface DbbEvaluation {
  readonly profile: DbbProfileDefinition;
  readonly overallStatus: DbbOverallStatus;
  readonly failCount: number;
  readonly warnCount: number;
  readonly issues: readonly DbbIssue[];
  readonly containerOverheadRatio: number;
  readonly payloadBitrateKbps: number;
  readonly containerOverheadKbps: number;
  readonly totalBitrateKbps: number;
  readonly videoSizeMiB: number;
  readonly audioSizeMiB: number;
  readonly containerSizeMiB: number;
  readonly estimatedFileSizeMiB: number;
  readonly effectiveMaxFileSizeMiB: number | null;
  readonly fileSizeUsagePct: number | null;
  readonly rawBpp: number;
  readonly codecEfficiencyFactor: number;
  readonly effectiveBpp: number;
  readonly gopIntervalSec: number;
  readonly lufsDelta: number;
  readonly aspectRatio: number;
}

export type DbbValidationResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export const DBB_FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

const DBB_ALLOWED_CONFIG_KEYS = new Set([
  "label",
  "profileId",
  "sampleId",
  "width",
  "height",
  "fps",
  "codec",
  "container",
  "audioCodec",
  "durationSec",
  "videoBitrateKbps",
  "audioBitrateKbps",
  "gopFrames",
  "closedGop",
  "bitDepth",
  "colorTransfer",
  "integratedLufs",
  "truePeakDbtp",
  "customMaxFileSizeMiB",
]);

export const DBB_NUMERIC_BOUNDS = {
  width: { min: 160, max: 7_680, integer: true, label: "幅(px)" },
  height: { min: 160, max: 4_320, integer: true, label: "高さ(px)" },
  durationSec: { min: 1, max: 86_400, integer: false, label: "再生尺(秒)" },
  videoBitrateKbps: { min: 100, max: 2_000_000, integer: false, label: "映像ビットレート(kbps)" },
  audioBitrateKbps: { min: 0, max: 20_000, integer: false, label: "音声ビットレート(kbps)" },
  gopFrames: { min: 1, max: 600, integer: true, label: "GOP(フレーム)" },
  integratedLufs: { min: -70, max: 0, integer: false, label: "ラウドネス(LUFS)" },
  truePeakDbtp: { min: -30, max: 6, integer: false, label: "True Peak(dBTP)" },
  customMaxFileSizeMiB: { min: 1, max: 1_000_000, integer: false, label: "容量上限(MiB)" },
} as const;

export type DbbNumericField = keyof typeof DBB_NUMERIC_BOUNDS;

// Resolved HEX palette for standalone SVG exports (zero var(), zero url())
export const DBB_SVG_COLORS = {
  bgPanel: "#1e2024",
  bgSurface: "#25282e",
  meterWell: "#101216",
  borderDefault: "#343841",
  textPrimary: "#e6e8ec",
  textSecondary: "#b0b6c2",
  accentBlue: "#4b8df8",
  accentCyan: "#38bdf8",
  accentPurple: "#a855f7",
  statusOk: "#3fb97a",
  statusWarn: "#d9a441",
  statusDanger: "#e05a5a",
} as const;

const textEncoder = new TextEncoder();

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

export function safeSvgNumber(n: number, fallback = 0, digits = 2): number {
  if (!Number.isFinite(n)) return fallback;
  return roundTo(n, digits);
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

export function isForbiddenScopeKey(key: string): boolean {
  return DBB_FORBIDDEN_KEYS.has(key);
}

/**
 * Reversible tagged encoding for projectId scoping so "", "__default__", "a", "a ",
 * and prototype pollution names ("__proto__", "constructor", etc.) never collide.
 */
export function encodeProjectScopeKey(raw?: string | null): string {
  if (raw === null || raw === undefined) return "n:__default__";
  if (typeof raw !== "string") return "n:__default__";
  if (raw.length === 0) return "e:";
  return `s:${raw}`;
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

export function validateDbbLabel(raw: unknown): DbbValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに不正な文字（孤立サロゲート）が含まれています。" };
  }
  if (hasDisallowedControlChars(raw)) {
    return { ok: false, error: "ラベルに制御文字や改行を含めることはできません。" };
  }
  if (raw.length > DBB_MAX_LABEL_LENGTH) {
    return { ok: false, error: `ラベルは ${DBB_MAX_LABEL_LENGTH} 文字以内で入力してください。` };
  }
  return { ok: true, value: raw };
}

export function validateDbbNumericField(
  field: DbbNumericField,
  raw: number,
): DbbValidationResult<number> {
  const b = DBB_NUMERIC_BOUNDS[field];
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${b.label} は有限な数値で入力してください。` };
  }
  if (b.integer && !Number.isInteger(raw)) {
    return { ok: false, error: `${b.label} は整数で入力してください。` };
  }
  if (raw < b.min || raw > b.max) {
    return { ok: false, error: `${b.label} は ${b.min}〜${b.max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(raw) };
}

export function isValidDbbFps(v: unknown): v is DbbFps {
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    (DBB_ALLOWED_FPS as readonly number[]).includes(v)
  );
}

export function isValidDbbProfileId(v: unknown): v is DbbProfileId {
  return typeof v === "string" && (DBB_PROFILE_IDS as readonly string[]).includes(v);
}

export function isValidDbbSampleId(v: unknown): v is DbbSampleId {
  return typeof v === "string" && (DBB_SAMPLE_IDS as readonly string[]).includes(v);
}

export function isValidDbbCodec(v: unknown): v is DbbCodec {
  return typeof v === "string" && (DBB_CODECS as readonly string[]).includes(v);
}

export function isValidDbbContainer(v: unknown): v is DbbContainer {
  return typeof v === "string" && (DBB_CONTAINERS as readonly string[]).includes(v);
}

export function isValidDbbAudioCodec(v: unknown): v is DbbAudioCodec {
  return typeof v === "string" && (DBB_AUDIO_CODECS as readonly string[]).includes(v);
}

export function isValidDbbBitDepth(v: unknown): v is DbbBitDepth {
  return v === 8 || v === 10;
}

export function isValidDbbColorTransfer(v: unknown): v is DbbColorTransfer {
  return typeof v === "string" && (DBB_COLOR_TRANSFERS as readonly string[]).includes(v);
}

export function getDbbProfile(id: DbbProfileId): DbbProfileDefinition {
  return DBB_PROFILES.find((p) => p.id === id) ?? DBB_PROFILES[0];
}

export function cloneDbbConfig(c: DbbConfig): DbbConfig {
  return {
    label: c.label,
    profileId: c.profileId,
    sampleId: c.sampleId,
    width: normalizeZero(c.width),
    height: normalizeZero(c.height),
    fps: c.fps,
    codec: c.codec,
    container: c.container,
    audioCodec: c.audioCodec,
    durationSec: normalizeZero(c.durationSec),
    videoBitrateKbps: normalizeZero(c.videoBitrateKbps),
    audioBitrateKbps: normalizeZero(c.audioBitrateKbps),
    gopFrames: normalizeZero(c.gopFrames),
    closedGop: Boolean(c.closedGop),
    bitDepth: c.bitDepth,
    colorTransfer: c.colorTransfer,
    integratedLufs: normalizeZero(c.integratedLufs),
    truePeakDbtp: normalizeZero(c.truePeakDbtp),
    customMaxFileSizeMiB:
      c.customMaxFileSizeMiB === null ? null : normalizeZero(c.customMaxFileSizeMiB),
  };
}

export function createSampleDbbConfig(sampleId: DbbSampleId): DbbConfig {
  const found = DBB_SAMPLE_DEFINITIONS.find((s) => s.id === sampleId);
  return cloneDbbConfig((found ?? DBB_SAMPLE_DEFINITIONS[0]).config);
}

export function createDefaultDbbConfig(): DbbConfig {
  return createSampleDbbConfig("yt_4k_master_pass");
}

export function areDbbConfigsEqual(a: DbbConfig, b: DbbConfig): boolean {
  return (
    a.label === b.label &&
    a.profileId === b.profileId &&
    a.sampleId === b.sampleId &&
    a.width === b.width &&
    a.height === b.height &&
    a.fps === b.fps &&
    a.codec === b.codec &&
    a.container === b.container &&
    a.audioCodec === b.audioCodec &&
    a.durationSec === b.durationSec &&
    a.videoBitrateKbps === b.videoBitrateKbps &&
    a.audioBitrateKbps === b.audioBitrateKbps &&
    a.gopFrames === b.gopFrames &&
    a.closedGop === b.closedGop &&
    a.bitDepth === b.bitDepth &&
    a.colorTransfer === b.colorTransfer &&
    a.integratedLufs === b.integratedLufs &&
    a.truePeakDbtp === b.truePeakDbtp &&
    a.customMaxFileSizeMiB === b.customMaxFileSizeMiB
  );
}

export function validateDbbConfig(raw: unknown): DbbValidationResult<DbbConfig> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "設定オブジェクトの形式が不正です。" };
  }
  const keys = Object.keys(raw);
  for (const key of keys) {
    if (!DBB_ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `未知の設定項目「${key}」が含まれています。` };
    }
  }
  for (const reqKey of DBB_ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(raw, reqKey)) {
      return { ok: false, error: `必須の設定項目「${reqKey}」が不足しています。` };
    }
  }

  const label = validateDbbLabel(raw.label);
  if (!label.ok) return label;
  if (!isValidDbbProfileId(raw.profileId)) {
    return { ok: false, error: "未知の納品先規格プロファイル ID です。" };
  }
  if (raw.sampleId !== "custom" && !isValidDbbSampleId(raw.sampleId)) {
    return { ok: false, error: "未知の納品見本 ID です。" };
  }
  const width = validateDbbNumericField("width", raw.width as number);
  if (!width.ok) return width;
  const height = validateDbbNumericField("height", raw.height as number);
  if (!height.ok) return height;
  if (!isValidDbbFps(raw.fps)) {
    return { ok: false, error: "対応していないフレームレート（FPS）です。" };
  }
  if (!isValidDbbCodec(raw.codec)) {
    return { ok: false, error: "未知の映像コーデックです。" };
  }
  if (!isValidDbbContainer(raw.container)) {
    return { ok: false, error: "未知のコンテナ形式です。" };
  }
  if (!isValidDbbAudioCodec(raw.audioCodec)) {
    return { ok: false, error: "未知の音声方式です。" };
  }
  const durationSec = validateDbbNumericField("durationSec", raw.durationSec as number);
  if (!durationSec.ok) return durationSec;
  const videoBitrateKbps = validateDbbNumericField(
    "videoBitrateKbps",
    raw.videoBitrateKbps as number,
  );
  if (!videoBitrateKbps.ok) return videoBitrateKbps;
  const audioBitrateKbps = validateDbbNumericField(
    "audioBitrateKbps",
    raw.audioBitrateKbps as number,
  );
  if (!audioBitrateKbps.ok) return audioBitrateKbps;
  const gopFrames = validateDbbNumericField("gopFrames", raw.gopFrames as number);
  if (!gopFrames.ok) return gopFrames;
  if (typeof raw.closedGop !== "boolean") {
    return { ok: false, error: "閉 GOP フラグは真偽値で指定してください。" };
  }
  if (!isValidDbbBitDepth(raw.bitDepth)) {
    return { ok: false, error: "色深度は 8 または 10 を指定してください。" };
  }
  if (!isValidDbbColorTransfer(raw.colorTransfer)) {
    return { ok: false, error: "未知の色転送方式（SDR/HDR）です。" };
  }
  const integratedLufs = validateDbbNumericField("integratedLufs", raw.integratedLufs as number);
  if (!integratedLufs.ok) return integratedLufs;
  const truePeakDbtp = validateDbbNumericField("truePeakDbtp", raw.truePeakDbtp as number);
  if (!truePeakDbtp.ok) return truePeakDbtp;

  let customMaxFileSizeMiB: number | null = null;
  if (raw.customMaxFileSizeMiB !== null) {
    const capRes = validateDbbNumericField(
      "customMaxFileSizeMiB",
      raw.customMaxFileSizeMiB as number,
    );
    if (!capRes.ok) return capRes;
    customMaxFileSizeMiB = capRes.value;
  }

  return {
    ok: true,
    value: {
      label: label.value,
      profileId: raw.profileId,
      sampleId: raw.sampleId,
      width: width.value,
      height: height.value,
      fps: raw.fps,
      codec: raw.codec,
      container: raw.container,
      audioCodec: raw.audioCodec,
      durationSec: durationSec.value,
      videoBitrateKbps: videoBitrateKbps.value,
      audioBitrateKbps: audioBitrateKbps.value,
      gopFrames: gopFrames.value,
      closedGop: raw.closedGop,
      bitDepth: raw.bitDepth,
      colorTransfer: raw.colorTransfer,
      integratedLufs: integratedLufs.value,
      truePeakDbtp: truePeakDbtp.value,
      customMaxFileSizeMiB,
    },
  };
}

function kbpsToMiB(kbps: number, durationSec: number): number {
  return ((kbps * 1000) / 8) * (durationSec / (1024 * 1024));
}

export function evaluateDeliveryBitrateBudget(config: DbbConfig): DbbEvaluation {
  const valid = validateDbbConfig(config);
  const safeCfg = valid.ok ? valid.value : createDefaultDbbConfig();
  const profile = getDbbProfile(safeCfg.profileId);

  const containerOverheadRatio = DBB_CONTAINER_OVERHEAD_RATIO[safeCfg.container];
  const payloadBitrateKbps = safeCfg.videoBitrateKbps + safeCfg.audioBitrateKbps;
  const containerOverheadKbps = payloadBitrateKbps * containerOverheadRatio;
  const totalBitrateKbps = payloadBitrateKbps + containerOverheadKbps;

  const videoSizeMiB = kbpsToMiB(safeCfg.videoBitrateKbps, safeCfg.durationSec);
  const audioSizeMiB = kbpsToMiB(safeCfg.audioBitrateKbps, safeCfg.durationSec);
  const containerSizeMiB = kbpsToMiB(containerOverheadKbps, safeCfg.durationSec);
  const estimatedFileSizeMiB = kbpsToMiB(totalBitrateKbps, safeCfg.durationSec);

  const effectiveMaxFileSizeMiB =
    profile.maxFileSizeMiB !== null && safeCfg.customMaxFileSizeMiB !== null
      ? Math.min(profile.maxFileSizeMiB, safeCfg.customMaxFileSizeMiB)
      : (safeCfg.customMaxFileSizeMiB ?? profile.maxFileSizeMiB);
  const fileSizeUsagePct =
    effectiveMaxFileSizeMiB !== null && effectiveMaxFileSizeMiB > 0
      ? (estimatedFileSizeMiB / effectiveMaxFileSizeMiB) * 100
      : null;

  const pixelsPerSec = safeCfg.width * safeCfg.height * safeCfg.fps;
  const rawBpp = pixelsPerSec > 0 ? (safeCfg.videoBitrateKbps * 1000) / pixelsPerSec : 0;
  const codecEfficiencyFactor = DBB_CODEC_EFFICIENCY_FACTOR[safeCfg.codec];
  const effectiveBpp = rawBpp * codecEfficiencyFactor;
  const gopIntervalSec = safeCfg.fps > 0 ? safeCfg.gopFrames / safeCfg.fps : 0;
  const lufsDelta = Math.abs(safeCfg.integratedLufs - profile.targetLufs);
  const aspectRatio = safeCfg.height > 0 ? safeCfg.width / safeCfg.height : 0;

  const issues: DbbIssue[] = [];

  if (!valid.ok) {
    issues.push({
      code: "codec_mismatch",
      severity: "fail",
      category: "codec",
      title: "設定値が不正です",
      detail: valid.error,
    });
  }

  // Codec & Container
  if (!profile.allowedCodecs.includes(safeCfg.codec)) {
    issues.push({
      code: "codec_mismatch",
      severity: "fail",
      category: "codec",
      title: "非対応の映像コーデック",
      detail: `${profile.shortLabel} の許可方式は ${profile.allowedCodecs.join(" / ")} です（現在: ${safeCfg.codec}）。`,
    });
  }
  if (!profile.allowedContainers.includes(safeCfg.container)) {
    issues.push({
      code: "container_mismatch",
      severity: "fail",
      category: "codec",
      title: "非対応のコンテナ形式",
      detail: `${profile.shortLabel} の許可形式は ${profile.allowedContainers.map((c) => c.toUpperCase()).join(" / ")} です（現在: ${safeCfg.container.toUpperCase()}）。`,
    });
  }

  // FPS
  if (
    profile.requiredFps !== null &&
    !profile.requiredFps.some((f) => Math.abs(safeCfg.fps - f) <= DBB_FPS_TOLERANCE)
  ) {
    issues.push({
      code: "fps_mismatch",
      severity: "fail",
      category: "video",
      title: "必須フレームレート不一致",
      detail: `${profile.shortLabel} は ${profile.requiredFps.join(" / ")} fps が必須です（現在: ${safeCfg.fps} fps）。`,
    });
  }

  // Aspect ratio & resolution
  if (
    profile.requiredAspectRatio !== null &&
    Math.abs(aspectRatio - profile.requiredAspectRatio) > 0.03
  ) {
    issues.push({
      code: "aspect_ratio_mismatch",
      severity: "fail",
      category: "video",
      title: "必須縦横比不一致",
      detail: `${profile.shortLabel} の縦横比（${profile.requiredAspectRatio < 1 ? "9:16" : "16:9"}）と現在の ${safeCfg.width}×${safeCfg.height} が一致しません。`,
    });
  } else if (
    profile.recommendedAspectRatio !== null &&
    Math.abs(aspectRatio - profile.recommendedAspectRatio) > 0.03
  ) {
    issues.push({
      code: "aspect_ratio_mismatch",
      severity: "warn",
      category: "video",
      title: "推奨縦横比との差異",
      detail: `${profile.shortLabel} の推奨縦横比（${profile.recommendedAspectRatio < 1 ? "9:16" : "16:9"}）と異なります。`,
    });
  }

  if (
    profile.recommendedWidth !== null &&
    profile.recommendedHeight !== null &&
    (safeCfg.width < profile.recommendedWidth || safeCfg.height < profile.recommendedHeight)
  ) {
    issues.push({
      code: "resolution_below_target",
      severity: "warn",
      category: "video",
      title: "推奨解像度未満",
      detail: `推奨 ${profile.recommendedWidth}×${profile.recommendedHeight} 未満の出力です（現在: ${safeCfg.width}×${safeCfg.height}）。`,
    });
  }

  // 10-bit & HDR color transfer (allowlist)
  if (profile.requires10Bit && safeCfg.bitDepth < 10) {
    issues.push({
      code: "bit_depth_low",
      severity: "fail",
      category: "color",
      title: "色深度 10-bit 不足",
      detail: `${profile.shortLabel} は 10-bit 出力が必須です（現在: ${safeCfg.bitDepth}-bit）。`,
    });
  }
  const isHdrTransfer =
    safeCfg.colorTransfer === "bt2020_pq" || safeCfg.colorTransfer === "bt2020_hlg";
  if (profile.requiresHdr && !isHdrTransfer) {
    issues.push({
      code: "hdr_transfer_missing",
      severity: "fail",
      category: "color",
      title: "HDR 色転送規格が未設定",
      detail: `${profile.shortLabel} は BT.2020 PQ または HLG が必須です（現在: ${DBB_COLOR_TRANSFER_LABELS[safeCfg.colorTransfer]}）。`,
    });
  } else if (profile.prefersSdr && isHdrTransfer) {
    issues.push({
      code: "hdr_on_sdr_profile",
      severity: "warn",
      category: "color",
      title: "SDR 規格への HDR 指定",
      detail: `${profile.shortLabel} は SDR (BT.709) 推奨のため、HDR 変換時の色崩れを確認してください。`,
    });
  }

  // Audio codec
  if (profile.requiredAudioCodec !== null && safeCfg.audioCodec !== profile.requiredAudioCodec) {
    issues.push({
      code: "audio_codec_mismatch",
      severity: "fail",
      category: "audio",
      title: "必須音声方式不一致",
      detail: `${profile.shortLabel} は ${profile.requiredAudioCodec.toUpperCase()} 音声が必須です（現在: ${safeCfg.audioCodec.toUpperCase()}）。`,
    });
  } else if (
    profile.preferredAudioCodec !== null &&
    safeCfg.audioCodec !== profile.preferredAudioCodec
  ) {
    issues.push({
      code: "audio_codec_mismatch",
      severity: "warn",
      category: "audio",
      title: "推奨音声方式との差異",
      detail: `${profile.shortLabel} は ${profile.preferredAudioCodec.toUpperCase()} 推奨です（現在: ${safeCfg.audioCodec.toUpperCase()}）。`,
    });
  }

  // Effective BPP
  if (effectiveBpp < DBB_BPP_FAIL_THRESHOLD - DBB_EPS) {
    issues.push({
      code: "bpp_critical_fail",
      severity: "fail",
      category: "video",
      title: "深刻な低 BPP（ブロックノイズ危険）",
      detail: `実効 BPP ${effectiveBpp.toFixed(4)} が危険域（< ${DBB_BPP_FAIL_THRESHOLD}）です。ビットレート引き上げまたは HEVC/AV1 への変更を推奨します。`,
    });
  } else if (effectiveBpp < DBB_BPP_WARN_THRESHOLD - DBB_EPS) {
    issues.push({
      code: "bpp_low_warn",
      severity: "warn",
      category: "video",
      title: "低 BPP（画質密度低下警告）",
      detail: `実効 BPP ${effectiveBpp.toFixed(4)} が推奨下限（${DBB_BPP_WARN_THRESHOLD}）を下回っています。バンディング・細部破綻に注意してください。`,
    });
  } else if (
    effectiveBpp > profile.maxEfficientBpp + DBB_EPS &&
    safeCfg.videoBitrateKbps > profile.recommendedVideoMaxKbps + DBB_EPS
  ) {
    issues.push({
      code: "bitrate_excessive_warn",
      severity: "warn",
      category: "video",
      title: "過剰ビットレート（容量無駄警告）",
      detail: `実効 BPP ${effectiveBpp.toFixed(4)} が効率上限（${profile.maxEfficientBpp}）および推奨上限 ${(profile.recommendedVideoMaxKbps / 1000).toFixed(0)} Mbps を超過しています。`,
    });
  }

  // GOP
  if (profile.requiresIntraFrame && safeCfg.gopFrames !== 1) {
    issues.push({
      code: "gop_intra_required",
      severity: "fail",
      category: "gop",
      title: "Intra-frame (GOP=1) 必須",
      detail: `${profile.shortLabel} は全フレーム独立（GOP=1）が必須です（現在: GOP=${safeCfg.gopFrames}）。`,
    });
  }
  if (profile.requiresClosedGop && !safeCfg.closedGop) {
    issues.push({
      code: "open_gop_broadcast",
      severity: "fail",
      category: "gop",
      title: "放送規格では閉 GOP 必須",
      detail: `${profile.shortLabel} で開放 GOP は受理されません。閉 GOP を有効化してください。`,
    });
  }
  if (
    !profile.requiresIntraFrame &&
    profile.maxGopFrames !== null &&
    safeCfg.gopFrames > profile.maxGopFrames
  ) {
    issues.push({
      code: "gop_frames_over",
      severity: "fail",
      category: "gop",
      title: "最大 GOP フレーム数超過",
      detail: `${profile.shortLabel} は GOP ≤ ${profile.maxGopFrames} フレームが必須です（現在: ${safeCfg.gopFrames}）。`,
    });
  }
  if (profile.maxGopSec !== null) {
    if (gopIntervalSec > profile.maxGopSec * 2 + DBB_EPS) {
      issues.push({
        code: "gop_long_fail",
        severity: "fail",
        category: "gop",
        title: "キーフレーム間隔の大幅超過",
        detail: `GOP 秒数 ${gopIntervalSec.toFixed(2)}s が許容上限の 2 倍（${(profile.maxGopSec * 2).toFixed(1)}s）を超えています。`,
      });
    } else if (gopIntervalSec > profile.maxGopSec + DBB_EPS) {
      issues.push({
        code: "gop_long_warn",
        severity: "warn",
        category: "gop",
        title: "キーフレーム間隔超過",
        detail: `GOP 秒数 ${gopIntervalSec.toFixed(2)}s が推奨上限 ${profile.maxGopSec.toFixed(1)}s を超えています。`,
      });
    }
  }

  // Loudness & True Peak
  if (lufsDelta > profile.lufsTolerance * 2 + DBB_EPS) {
    issues.push({
      code: "loudness_out_of_range",
      severity: "fail",
      category: "audio",
      title: "ラウドネス基準大幅逸脱",
      detail: `測定値 ${safeCfg.integratedLufs.toFixed(1)} LUFS（目標 ${profile.targetLufs.toFixed(1)} ±${profile.lufsTolerance.toFixed(1)} LUFS、偏差 ${lufsDelta.toFixed(1)} LU）。`,
    });
  } else if (lufsDelta > profile.lufsTolerance + DBB_EPS) {
    issues.push({
      code: "loudness_drift_warn",
      severity: "warn",
      category: "audio",
      title: "ラウドネス許容範囲逸脱",
      detail: `測定値 ${safeCfg.integratedLufs.toFixed(1)} LUFS（目標 ${profile.targetLufs.toFixed(1)} ±${profile.lufsTolerance.toFixed(1)} LUFS、偏差 ${lufsDelta.toFixed(1)} LU）。`,
    });
  }
  if (safeCfg.truePeakDbtp > profile.maxTruePeakDbtp + DBB_EPS) {
    issues.push({
      code: "true_peak_over",
      severity: "fail",
      category: "audio",
      title: "True Peak 上限超過",
      detail: `True Peak ${safeCfg.truePeakDbtp.toFixed(1)} dBTP が上限 ${profile.maxTruePeakDbtp.toFixed(1)} dBTP を超過しています。`,
    });
  }

  // File size & duration
  if (effectiveMaxFileSizeMiB !== null) {
    if (estimatedFileSizeMiB > effectiveMaxFileSizeMiB + DBB_EPS) {
      issues.push({
        code: "file_size_over",
        severity: "fail",
        category: "size",
        title: "ファイル容量上限超過",
        detail: `予想容量 ${estimatedFileSizeMiB.toFixed(2)} MiB が上限 ${effectiveMaxFileSizeMiB.toFixed(0)} MiB を超過しています。`,
      });
    } else if (estimatedFileSizeMiB >= effectiveMaxFileSizeMiB * 0.9 - DBB_EPS) {
      issues.push({
        code: "file_size_near_limit",
        severity: "warn",
        category: "size",
        title: "ファイル容量上限接近（90% 以上）",
        detail: `予想容量 ${estimatedFileSizeMiB.toFixed(2)} MiB が上限 ${effectiveMaxFileSizeMiB.toFixed(0)} MiB の ${((estimatedFileSizeMiB / effectiveMaxFileSizeMiB) * 100).toFixed(1)}% に達しています。`,
      });
    }
  }
  if (profile.maxDurationSec !== null && safeCfg.durationSec > profile.maxDurationSec + DBB_EPS) {
    issues.push({
      code: "duration_over",
      severity: "fail",
      category: "size",
      title: "最大再生尺上限超過",
      detail: `再生尺 ${safeCfg.durationSec}s が上限 ${profile.maxDurationSec}s を超過しています。`,
    });
  }

  let failCount = 0;
  let warnCount = 0;
  for (const item of issues) {
    if (item.severity === "fail") failCount += 1;
    else warnCount += 1;
  }
  const overallStatus: DbbOverallStatus = failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass";

  return {
    profile,
    overallStatus,
    failCount,
    warnCount,
    issues,
    containerOverheadRatio,
    payloadBitrateKbps,
    containerOverheadKbps,
    totalBitrateKbps,
    videoSizeMiB,
    audioSizeMiB,
    containerSizeMiB,
    estimatedFileSizeMiB,
    effectiveMaxFileSizeMiB,
    fileSizeUsagePct,
    rawBpp,
    codecEfficiencyFactor,
    effectiveBpp,
    gopIntervalSec,
    lufsDelta,
    aspectRatio,
  };
}

// ============================================================
// Strict Non-Recursive JSON Scanner (RFC 8259 hardened)
// ============================================================

export interface ScanStrictJsonOptions {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly allowTopLevelQuarantine?: boolean;
}

type JsonParseError = { readonly ok: false; readonly error: string };
type JsonParseOk = { readonly ok: true; readonly value: unknown };
export type StrictJsonResult = JsonParseOk | JsonParseError;

type JsonContainerFrame =
  | {
      kind: "object";
      obj: Record<string, unknown>;
      seenKeys: Set<string>;
      state: "key_or_end" | "key" | "colon" | "value" | "comma_or_end";
      pendingKey: string | null;
      depth: number;
    }
  | {
      kind: "array";
      arr: unknown[];
      state: "value_or_end" | "value" | "comma_or_end";
      depth: number;
    };

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function isDisallowedDecodedChar(code: number): boolean {
  return (
    (code >= 0x00 && code <= 0x1f) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0xfeff
  );
}

function isDisallowedDecodedValueChar(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return isDisallowedDecodedChar(code);
}

export function scanStrictJsonText(raw: string, opts: ScanStrictJsonOptions): StrictJsonResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません。" };
  }
  // Check UTF-8 byte length BEFORE stripping single leading BOM
  if (utf8ByteLength(raw) > opts.maxBytes) {
    return { ok: false, error: `JSON サイズが上限（${opts.maxBytes} バイト）を超えています。` };
  }
  if (raw.length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }

  // Allow stripping at most ONE leading raw \uFEFF BOM; reject BOM-only or double BOM
  let pos = 0;
  if (raw.charCodeAt(0) === 0xfeff) {
    pos = 1;
    if (pos >= raw.length) {
      return { ok: false, error: "BOM のみの JSON は読み込めません。" };
    }
    if (raw.charCodeAt(pos) === 0xfeff) {
      return { ok: false, error: "二重 BOM を含む JSON は読み込めません。" };
    }
  }

  const n = raw.length;
  const stack: JsonContainerFrame[] = [];
  let nodeCount = 0;
  let rootValue: unknown;
  let hasRoot = false;

  const skipWs = () => {
    while (pos < n) {
      const c = raw.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const countNode = (): JsonParseError | null => {
    nodeCount += 1;
    if (nodeCount > opts.maxNodes) {
      return { ok: false, error: `JSON ノード数が上限（${opts.maxNodes}）を超えています。` };
    }
    return null;
  };

  const parseString = (isKey: boolean): { ok: true; value: string } | JsonParseError => {
    if (raw.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不足しています。" };
    }
    pos += 1;
    let out = "";
    while (pos < n) {
      const c = raw.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= n) return { ok: false, error: "不正なエスケープ終端です。" };
        const esc = raw.charCodeAt(pos);
        pos += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62) {
          return {
            ok: false,
            error: isKey ? "キー内の \\b は禁止されています。" : "値内の \\b は禁止されています。",
          };
        } else if (esc === 0x66) {
          return {
            ok: false,
            error: isKey ? "キー内の \\f は禁止されています。" : "値内の \\f は禁止されています。",
          };
        } else if (esc === 0x6e) {
          if (isKey) return { ok: false, error: "キー内の \\n は禁止されています。" };
          out += "\n";
        } else if (esc === 0x72) {
          if (isKey) return { ok: false, error: "キー内の \\r は禁止されています。" };
          out += "\r";
        } else if (esc === 0x74) {
          if (isKey) return { ok: false, error: "キー内の \\t は禁止されています。" };
          out += "\t";
        } else if (esc === 0x75) {
          if (
            pos + 4 > n ||
            !isHexDigit(raw.charCodeAt(pos)) ||
            !isHexDigit(raw.charCodeAt(pos + 1)) ||
            !isHexDigit(raw.charCodeAt(pos + 2)) ||
            !isHexDigit(raw.charCodeAt(pos + 3))
          ) {
            return { ok: false, error: "不正な \\uXXXX エスケープです。" };
          }
          const hi = Number.parseInt(raw.slice(pos, pos + 4), 16);
          pos += 4;
          if (hi === 0xfeff) {
            return { ok: false, error: "エスケープされた \\uFEFF は禁止されています。" };
          }
          if (hi >= 0xd800 && hi <= 0xdbff) {
            if (
              pos + 6 > n ||
              raw.charCodeAt(pos) !== 0x5c ||
              raw.charCodeAt(pos + 1) !== 0x75 ||
              !isHexDigit(raw.charCodeAt(pos + 2)) ||
              !isHexDigit(raw.charCodeAt(pos + 3)) ||
              !isHexDigit(raw.charCodeAt(pos + 4)) ||
              !isHexDigit(raw.charCodeAt(pos + 5))
            ) {
              return { ok: false, error: "孤立上位サロゲートが検出されました。" };
            }
            const lo = Number.parseInt(raw.slice(pos + 2, pos + 6), 16);
            if (lo < 0xdc00 || lo > 0xdfff) {
              return { ok: false, error: "不正なサロゲートペアです。" };
            }
            pos += 6;
            const codePoint = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
            out += String.fromCodePoint(codePoint);
          } else if (hi >= 0xdc00 && hi <= 0xdfff) {
            return { ok: false, error: "孤立下位サロゲートが検出されました。" };
          } else {
            if (isKey ? isDisallowedDecodedChar(hi) : isDisallowedDecodedValueChar(hi)) {
              return {
                ok: false,
                error: isKey
                  ? "キーに禁止制御文字が含まれています。"
                  : "文字列に禁止制御文字が含まれています。",
              };
            }
            out += String.fromCharCode(hi);
          }
        } else {
          return { ok: false, error: "未対応のエスケープ文字です。" };
        }
        continue;
      }
      if (c === 0xfeff) {
        return { ok: false, error: "文字列内の \\uFEFF は禁止されています。" };
      }
      if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) {
        return { ok: false, error: "文字列に生の制御文字が含まれています。" };
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = pos + 1 < n ? raw.charCodeAt(pos + 1) : Number.NaN;
        if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "孤立上位サロゲートが検出されました。" };
        }
        out += raw.slice(pos, pos + 2);
        pos += 2;
        continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        return { ok: false, error: "孤立下位サロゲートが検出されました。" };
      }
      out += raw[pos];
      pos += 1;
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): { ok: true; value: number } | JsonParseError => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= n) return { ok: false, error: "不正な数値です。" };
    const first = raw.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
      if (pos < n) {
        const next = raw.charCodeAt(pos);
        if (next >= 0x30 && next <= 0x39) {
          return { ok: false, error: "先頭ゼロの数値は禁止されています。" };
        }
      }
    } else if (first >= 0x31 && first <= 0x39) {
      pos += 1;
      while (pos < n) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    } else {
      return { ok: false, error: "不正な数値です。" };
    }
    if (pos < n && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      const fracStart = pos;
      while (pos < n) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
      if (pos === fracStart) return { ok: false, error: "小数点以下の桁が不足しています。" };
    }
    if (pos < n && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < n && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos += 1;
      const expStart = pos;
      while (pos < n) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
      if (pos === expStart) return { ok: false, error: "指数部の桁が不足しています。" };
    }
    const token = raw.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: "非有限またはオーバーフロー数値は許可されません。" };
    }
    return { ok: true, value: normalizeZero(num) };
  };

  const attachValue = (val: unknown): JsonParseError | null => {
    if (stack.length === 0) {
      if (hasRoot) return { ok: false, error: "複数のルート値が検出されました。" };
      rootValue = val;
      hasRoot = true;
      return null;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      if (top.pendingKey === null) return { ok: false, error: "オブジェクトキーが不正です。" };
      top.obj[top.pendingKey] = val;
      top.pendingKey = null;
      top.state = "comma_or_end";
    } else {
      top.arr.push(val);
      top.state = "comma_or_end";
    }
    return null;
  };

  const startValue = (): { ok: true; pushed: boolean } | JsonParseError => {
    skipWs();
    if (pos >= n) return { ok: false, error: "JSON 値が不足しています。" };
    const c = raw.charCodeAt(pos);
    if (c === 0x7b) {
      const nextDepth = stack.length + 1;
      if (nextDepth > opts.maxDepth) {
        return { ok: false, error: `JSON ネスト深さが上限（${opts.maxDepth}）を超えています。` };
      }
      const nErr = countNode();
      if (nErr) return nErr;
      pos += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        seenKeys: new Set<string>(),
        state: "key_or_end",
        pendingKey: null,
        depth: nextDepth,
      });
      return { ok: true, pushed: true };
    }
    if (c === 0x5b) {
      const nextDepth = stack.length + 1;
      if (nextDepth > opts.maxDepth) {
        return { ok: false, error: `JSON ネスト深さが上限（${opts.maxDepth}）を超えています。` };
      }
      const nErr = countNode();
      if (nErr) return nErr;
      pos += 1;
      stack.push({
        kind: "array",
        arr: [],
        state: "value_or_end",
        depth: nextDepth,
      });
      return { ok: true, pushed: true };
    }
    const nErr = countNode();
    if (nErr) return nErr;
    if (c === 0x22) {
      const str = parseString(false);
      if (!str.ok) return str;
      const aErr = attachValue(str.value);
      if (aErr) return aErr;
      return { ok: true, pushed: false };
    }
    if (c === 0x74 && raw.startsWith("true", pos)) {
      pos += 4;
      const aErr = attachValue(true);
      if (aErr) return aErr;
      return { ok: true, pushed: false };
    }
    if (c === 0x66 && raw.startsWith("false", pos)) {
      pos += 5;
      const aErr = attachValue(false);
      if (aErr) return aErr;
      return { ok: true, pushed: false };
    }
    if (c === 0x6e && raw.startsWith("null", pos)) {
      pos += 4;
      const aErr = attachValue(null);
      if (aErr) return aErr;
      return { ok: true, pushed: false };
    }
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) {
      const num = parseNumber();
      if (!num.ok) return num;
      const aErr = attachValue(num.value);
      if (aErr) return aErr;
      return { ok: true, pushed: false };
    }
    return { ok: false, error: "不正な JSON トークンが検出されました。" };
  };

  const firstVal = startValue();
  if (!firstVal.ok) return firstVal;

  while (stack.length > 0) {
    skipWs();
    if (pos >= n) {
      return { ok: false, error: "JSON コンテナが閉じられていません。" };
    }
    const top = stack[stack.length - 1];
    const c = raw.charCodeAt(pos);

    if (top.kind === "object") {
      if (top.state === "key_or_end") {
        if (c === 0x7d) {
          pos += 1;
          stack.pop();
          const aErr = attachValue(top.obj);
          if (aErr) return aErr;
          continue;
        }
        top.state = "key";
      }
      if (top.state === "key") {
        if (c !== 0x22)
          return { ok: false, error: "オブジェクトキーは文字列である必要があります。" };
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes;
        const key = keyRes.value;
        if (DBB_FORBIDDEN_KEYS.has(key)) {
          return { ok: false, error: `禁止キー「${key}」が含まれています。` };
        }
        if (key === "__quarantined" && !(opts.allowTopLevelQuarantine && top.depth === 1)) {
          return { ok: false, error: "不正な隔離マーカーキーが検出されました。" };
        }
        if (top.seenKeys.has(key)) {
          return { ok: false, error: `重複キー「${key}」が検出されました。` };
        }
        top.seenKeys.add(key);
        top.pendingKey = key;
        top.state = "colon";
        continue;
      }
      if (top.state === "colon") {
        if (c !== 0x3a) return { ok: false, error: "キーの後にコロン ':' が必要です。" };
        pos += 1;
        top.state = "value";
        continue;
      }
      if (top.state === "value") {
        const res = startValue();
        if (!res.ok) return res;
        continue;
      }
      if (top.state === "comma_or_end") {
        if (c === 0x2c) {
          pos += 1;
          top.state = "key";
          continue;
        }
        if (c === 0x7d) {
          pos += 1;
          stack.pop();
          const aErr = attachValue(top.obj);
          if (aErr) return aErr;
          continue;
        }
        return { ok: false, error: "オブジェクトの区切り ',' または '}' が必要です。" };
      }
    } else {
      if (top.state === "value_or_end") {
        if (c === 0x5d) {
          pos += 1;
          stack.pop();
          const aErr = attachValue(top.arr);
          if (aErr) return aErr;
          continue;
        }
        top.state = "value";
      }
      if (top.state === "value") {
        const res = startValue();
        if (!res.ok) return res;
        continue;
      }
      if (top.state === "comma_or_end") {
        if (c === 0x2c) {
          pos += 1;
          top.state = "value";
          continue;
        }
        if (c === 0x5d) {
          pos += 1;
          stack.pop();
          const aErr = attachValue(top.arr);
          if (aErr) return aErr;
          continue;
        }
        return { ok: false, error: "配列の区切り ',' または ']' が必要です。" };
      }
    }
  }

  skipWs();
  if (pos !== n) {
    return { ok: false, error: "JSON の末尾に余分な文字が存在します。" };
  }
  return { ok: true, value: rootValue };
}

// ============================================================
// Sanitization & 4-Format Exports (JSON / CSV / Markdown / SVG)
// ============================================================

const LOCAL_PATH_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/[^\s"'<>]*|[a-zA-Z]:\\[^\s"'<>]+|\\\\[^\s"'<>]+|\/(?:Users|home|root|var|tmp|etc|opt|mnt|media|private|Volumes)(?:\/[^\s"'<>]*)+)/gi;

export function stripLocalPathsPreservingUrls(raw: string): string {
  return raw.replace(LOCAL_PATH_RE, (_m, httpUrl: string | undefined) =>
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

const PURE_NEGATIVE_NUMBER_RE = /^-(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

function stripLeadingInvisibleForCsv(raw: string): string {
  let idx = 0;
  while (idx < raw.length) {
    const c = raw.charCodeAt(idx);
    // Do NOT skip \t (0x09), \r (0x0d), \n (0x0a) so formula-injection checks catch them.
    // Skip spaces & invisible format chars including 0x0020 and 0x2060..0x2069.
    const isSkippable =
      c === 0x0020 ||
      c === 0x00a0 ||
      c === 0x3000 ||
      c === 0x2028 ||
      c === 0x2029 ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2060 && c <= 0x2069) ||
      (c >= 0x00 && c <= 0x08) ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f);
    if (!isSkippable) break;
    idx += 1;
  }
  return raw.slice(idx);
}

export function escapeDbbCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return '""';
    return String(normalizeZero(raw));
  }
  let text = typeof raw === "string" ? raw : "";
  text = text.replace(/\ufeff/g, "");
  text = stripLocalPathsPreservingUrls(text);

  const strippedLeading = stripLeadingInvisibleForCsv(text);
  const firstChar = strippedLeading[0] ?? "";
  const isPureNegative = text.length > 0 && text[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(text);
  if (
    !isPureNegative &&
    (firstChar === "=" ||
      firstChar === "+" ||
      firstChar === "-" ||
      firstChar === "@" ||
      firstChar === "\t" ||
      firstChar === "\r" ||
      firstChar === "\n")
  ) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function decodeHtmlEntitiesOnce(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
      if (code >= 0xd800 && code <= 0xdfff) return "";
      return String.fromCodePoint(code);
    })
    .replace(/&#0*([0-9]+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
      if (code >= 0xd800 && code <= 0xdfff) return "";
      return String.fromCodePoint(code);
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function stripInvisibleForScheme(raw: string): string {
  return stripCharsByPredicate(
    raw,
    (c) =>
      (c >= 0x00 && c <= 0x20) ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x00a0 ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2028 && c <= 0x202f) ||
      (c >= 0x2060 && c <= 0x2069) ||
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

  // Decode HTML entities + strip invisibles up to 8 iterations (fail-closed if still changing)
  let collapsed = pathCleaned;
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = stripInvisibleForScheme(decodeHtmlEntitiesOnce(collapsed));
    if (next === collapsed) {
      converged = true;
      break;
    }
    collapsed = next;
  }
  if (!converged || DANGEROUS_SCHEME_RE.test(collapsed)) {
    return "\\[危険スキーム遮断\\]";
  }

  let safe = pathCleaned.replace(/`{3,}|~{3,}/g, "'''").replace(/[\r\n]+/g, " ");
  safe = stripCharsByPredicate(
    safe,
    (c) =>
      (c >= 0x00 && c <= 0x1f) ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x2060 && c <= 0x2069) ||
      c === 0xfeff,
  );
  // Single-pass Markdown escape incl. '<', '>', '|', brackets, parens, backticks, '*', '_'
  return safe.replace(/[\\|<>[\]()`*_]/g, (ch) => `\\${ch}`);
}

export function escapeXmlText(raw: string): string {
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : Number.NaN;
      if (!Number.isNaN(next) && next >= 0xdc00 && next <= 0xdfff) {
        cleaned += raw.slice(i, i + 2);
        i += 1;
      }
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if (
      (c >= 0x00 && c <= 0x08) ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f) ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0xfeff ||
      c === 0xfffe ||
      c === 0xffff
    ) {
      continue;
    }
    cleaned += raw[i];
  }
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function exportDeliveryBitrateBudgetJson(config: DbbConfig): DbbValidationResult<string> {
  const valid = validateDbbConfig(config);
  if (!valid.ok) return valid;
  const payload = Object.create(null) as Record<string, unknown>;
  payload.schema = DBB_PACK_SCHEMA;
  payload.version = DBB_PACK_VERSION;
  payload.config = {
    ...cloneDbbConfig(valid.value),
    label: stripLocalPathsPreservingUrls(valid.value.label),
  };
  const json = JSON.stringify(payload, null, 2);
  if (utf8ByteLength(json) > DBB_MAX_PACK_BYTES) {
    return { ok: false, error: "書き出し JSON が上限（1 MiB）を超えています。" };
  }
  return { ok: true, value: json };
}

export function importDeliveryBitrateBudgetJson(rawText: string): DbbValidationResult<DbbConfig> {
  const scanned = scanStrictJsonText(rawText, {
    maxBytes: DBB_MAX_PACK_BYTES,
    maxNodes: DBB_MAX_PACK_NODES,
    maxDepth: DBB_MAX_PACK_DEPTH,
    allowTopLevelQuarantine: false,
  });
  if (!scanned.ok) return scanned;
  if (!isPlainObject(scanned.value)) {
    return { ok: false, error: "設定パックのルートがオブジェクトではありません。" };
  }
  const root = scanned.value;
  const rootKeys = Object.keys(root);
  for (const k of rootKeys) {
    if (k !== "schema" && k !== "version" && k !== "config") {
      return { ok: false, error: `未知のパック項目「${k}」が含まれています。` };
    }
  }
  if (
    !Object.hasOwn(root, "schema") ||
    !Object.hasOwn(root, "version") ||
    !Object.hasOwn(root, "config")
  ) {
    return { ok: false, error: "設定パックの必須項目が不足しています。" };
  }
  if (root.schema !== DBB_PACK_SCHEMA || root.version !== DBB_PACK_VERSION) {
    return { ok: false, error: "未対応の設定パック形式またはバージョンです。" };
  }
  return validateDbbConfig(root.config);
}

export function exportDeliveryBitrateBudgetCsv(config: DbbConfig, ev: DbbEvaluation): string {
  const rows: string[] = [];
  rows.push(
    [
      "区分",
      "ラベル",
      "納品先規格",
      "総合判定",
      "解像度",
      "FPS",
      "コーデック",
      "コンテナ",
      "再生尺(秒)",
      "映像(kbps)",
      "音声(kbps)",
      "コンテナ(kbps)",
      "総ビットレート(kbps)",
      "予想容量(MiB)",
      "容量上限(MiB)",
      "実効BPP",
      "GOP(秒)",
      "LUFS",
      "TruePeak(dBTP)",
      "コード",
      "重大度",
      "内容",
    ]
      .map(escapeDbbCsvCell)
      .join(","),
  );

  rows.push(
    [
      "サマリー",
      config.label,
      ev.profile.shortLabel,
      ev.overallStatus,
      `${config.width}x${config.height}`,
      config.fps,
      config.codec,
      config.container,
      config.durationSec,
      config.videoBitrateKbps,
      config.audioBitrateKbps,
      roundTo(ev.containerOverheadKbps, 2),
      roundTo(ev.totalBitrateKbps, 2),
      roundTo(ev.estimatedFileSizeMiB, 3),
      ev.effectiveMaxFileSizeMiB ?? "",
      roundTo(ev.effectiveBpp, 4),
      roundTo(ev.gopIntervalSec, 3),
      String(config.integratedLufs),
      String(config.truePeakDbtp),
      "",
      "",
      `違反:${ev.failCount} 警告:${ev.warnCount}`,
    ]
      .map(escapeDbbCsvCell)
      .join(","),
  );

  for (const issue of ev.issues) {
    rows.push(
      [
        "指摘",
        config.label,
        ev.profile.shortLabel,
        ev.overallStatus,
        `${config.width}x${config.height}`,
        config.fps,
        config.codec,
        config.container,
        config.durationSec,
        config.videoBitrateKbps,
        config.audioBitrateKbps,
        roundTo(ev.containerOverheadKbps, 2),
        roundTo(ev.totalBitrateKbps, 2),
        roundTo(ev.estimatedFileSizeMiB, 3),
        ev.effectiveMaxFileSizeMiB ?? "",
        roundTo(ev.effectiveBpp, 4),
        roundTo(ev.gopIntervalSec, 3),
        String(config.integratedLufs),
        String(config.truePeakDbtp),
        issue.code,
        issue.severity,
        issue.detail,
      ]
        .map(escapeDbbCsvCell)
        .join(","),
    );
  }

  return `${DBB_CSV_BOM}${rows.join("\r\n")}\r\n`;
}

export function exportDeliveryBitrateBudgetMarkdown(config: DbbConfig, ev: DbbEvaluation): string {
  const statusJa = (s: DbbOverallStatus) =>
    s === "pass" ? "合格 (PASS)" : s === "warn" ? "要確認 (WARN)" : "不合格 (FAIL)";
  const fmt = (n: number, digits: number) =>
    Number.isFinite(n) ? neutralizeMarkdownText(n.toFixed(digits)) : "—";

  const lines: string[] = [
    "# 納品エンコード仕様書（ビットレート・BPP・容量・音量予算）",
    "",
    `- **対象ラベル**: ${neutralizeMarkdownText(config.label)}`,
    `- **納品先規格**: ${neutralizeMarkdownText(ev.profile.label)}`,
    `- **総合判定**: ${neutralizeMarkdownText(statusJa(ev.overallStatus))}（違反 ${neutralizeMarkdownText(ev.failCount)} / 警告 ${neutralizeMarkdownText(ev.warnCount)}）`,
    `- **映像仕様**: ${neutralizeMarkdownText(config.width)}×${neutralizeMarkdownText(config.height)} / ${neutralizeMarkdownText(config.fps)} fps / ${neutralizeMarkdownText(DBB_CODEC_LABELS[config.codec])} / ${neutralizeMarkdownText(config.container.toUpperCase())} / ${neutralizeMarkdownText(config.bitDepth)}-bit / ${neutralizeMarkdownText(DBB_COLOR_TRANSFER_LABELS[config.colorTransfer])}`,
    `- **再生尺 / GOP**: ${fmt(config.durationSec, 1)} 秒 / ${neutralizeMarkdownText(config.gopFrames)} フレーム（${fmt(ev.gopIntervalSec, 2)} 秒・${config.closedGop ? "閉 GOP" : "開放 GOP"}）`,
    "",
    "## ビットレート・予想容量・画質密度・音量",
    "",
    "| 項目 | 値 | 備考 |",
    "| :--- | ---: | :--- |",
    `| 映像ビットレート | ${fmt(config.videoBitrateKbps, 0)} kbps | 推奨 ${(ev.profile.recommendedVideoMinKbps / 1000).toFixed(0)}–${(ev.profile.recommendedVideoMaxKbps / 1000).toFixed(0)} Mbps |`,
    `| 音声ビットレート | ${fmt(config.audioBitrateKbps, 0)} kbps | ${neutralizeMarkdownText(config.audioCodec.toUpperCase())} |`,
    `| コンテナオーバーヘッド | ${fmt(ev.containerOverheadKbps, 1)} kbps | 比率 ${fmt(ev.containerOverheadRatio * 100, 1)}% |`,
    `| 総ビットレート | ${fmt(ev.totalBitrateKbps, 1)} kbps | 合計 |`,
    `| 予想ファイル容量 | ${fmt(ev.estimatedFileSizeMiB, 2)} MiB | ${ev.effectiveMaxFileSizeMiB !== null ? `上限 ${fmt(ev.effectiveMaxFileSizeMiB, 0)} MiB` : "上限なし"} |`,
    `| 実効 BPP (Effective) | ${fmt(ev.effectiveBpp, 4)} | 係数 ${fmt(ev.codecEfficiencyFactor, 2)} / 危険 < 0.04 / 警告 < 0.07 |`,
    `| ラウドネス (LUFS) | ${fmt(config.integratedLufs, 1)} LUFS | 目標 ${fmt(ev.profile.targetLufs, 1)} ±${fmt(ev.profile.lufsTolerance, 1)} |`,
    `| True Peak | ${fmt(config.truePeakDbtp, 1)} dBTP | 上限 ≤ ${fmt(ev.profile.maxTruePeakDbtp, 1)} dBTP |`,
    "",
    "## 適合判定指摘一覧",
    "",
  ];

  if (ev.issues.length === 0) {
    lines.push("検出された違反・警告はありません。");
  } else {
    lines.push("| 重大度 | コード | 内容 |");
    lines.push("| :--- | :--- | :--- |");
    for (const issue of ev.issues) {
      lines.push(
        `| ${neutralizeMarkdownText(issue.severity)} | ${neutralizeMarkdownText(issue.code)} | ${neutralizeMarkdownText(issue.detail)} |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function exportDeliveryBudgetComparisonSvg(
  config: DbbConfig,
  ev: DbbEvaluation,
  width = 540,
  height = 148,
): string {
  const w = Number.isFinite(width) && width > 120 ? Math.round(width) : 540;
  const h = Number.isFinite(height) && height > 80 ? Math.round(height) : 148;
  const padL = 16;
  const padR = 16;
  const barW = Math.max(40, w - padL - padR);
  const barY = 54;
  const barH = 34;

  const est = Number.isFinite(ev.estimatedFileSizeMiB) ? Math.max(0, ev.estimatedFileSizeMiB) : 0;
  const cap =
    ev.effectiveMaxFileSizeMiB !== null &&
    Number.isFinite(ev.effectiveMaxFileSizeMiB) &&
    ev.effectiveMaxFileSizeMiB > 0
      ? ev.effectiveMaxFileSizeMiB
      : null;
  const axisMax = Math.max(est * 1.15, cap !== null ? cap * 1.15 : 0, 1);

  const pxOf = (mib: number) => safeSvgNumber(clampFinite((mib / axisMax) * barW, 0, barW, 0), 0);
  const vidW = pxOf(ev.videoSizeMiB);
  const audW = pxOf(ev.audioSizeMiB);
  const conW = pxOf(ev.containerSizeMiB);

  const title = escapeXmlText(
    `予想ファイル容量内訳（${stripLocalPathsPreservingUrls(config.label)}）`,
  );
  const summaryText = escapeXmlText(
    cap !== null
      ? `${safeSvgNumber(est, 0, 2)} MiB / 上限 ${safeSvgNumber(cap, 0, 0)} MiB`
      : `${safeSvgNumber(est, 0, 2)} MiB（上限なし）`,
  );
  const capLine =
    cap !== null
      ? (() => {
          const cx = safeSvgNumber(padL + pxOf(cap), padL);
          const wx = safeSvgNumber(padL + pxOf(cap * 0.9), padL);
          return (
            `<line x1="${wx}" y1="${barY - 6}" x2="${wx}" y2="${barY + barH + 6}" stroke="${DBB_SVG_COLORS.statusWarn}" stroke-width="1.5" stroke-dasharray="3,3" />` +
            `<line x1="${cx}" y1="${barY - 10}" x2="${cx}" y2="${barY + barH + 10}" stroke="${DBB_SVG_COLORS.statusDanger}" stroke-width="2" />` +
            `<text x="${cx}" y="${barY - 14}" text-anchor="end" fill="${DBB_SVG_COLORS.statusDanger}" font-size="10" font-family="sans-serif">上限 ${safeSvgNumber(cap, 0, 0)} MiB</text>`
          );
        })()
      : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${DBB_SVG_COLORS.bgPanel}" />`,
    `<text x="${padL}" y="22" fill="${DBB_SVG_COLORS.textPrimary}" font-size="12" font-weight="600" font-family="sans-serif">${title}</text>`,
    `<text x="${w - padR}" y="22" text-anchor="end" fill="${DBB_SVG_COLORS.textSecondary}" font-size="11" font-family="sans-serif">${summaryText}</text>`,
    `<rect x="${padL}" y="${barY}" width="${barW}" height="${barH}" rx="4" fill="${DBB_SVG_COLORS.meterWell}" stroke="${DBB_SVG_COLORS.borderDefault}" stroke-width="1" />`,
    `<rect x="${padL}" y="${barY + 2}" width="${vidW}" height="${barH - 4}" fill="${DBB_SVG_COLORS.accentBlue}" />`,
    `<rect x="${safeSvgNumber(padL + vidW, padL)}" y="${barY + 2}" width="${audW}" height="${barH - 4}" fill="${DBB_SVG_COLORS.statusOk}" />`,
    `<rect x="${safeSvgNumber(padL + vidW + audW, padL)}" y="${barY + 2}" width="${conW}" height="${barH - 4}" fill="${DBB_SVG_COLORS.accentPurple}" />`,
    capLine,
    `<rect x="${padL}" y="110" width="10" height="10" fill="${DBB_SVG_COLORS.accentBlue}" />`,
    `<text x="${padL + 14}" y="119" fill="${DBB_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">映像 ${safeSvgNumber(ev.videoSizeMiB, 0, 2)} MiB</text>`,
    `<rect x="${padL + 150}" y="110" width="10" height="10" fill="${DBB_SVG_COLORS.statusOk}" />`,
    `<text x="${padL + 164}" y="119" fill="${DBB_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">音声 ${safeSvgNumber(ev.audioSizeMiB, 0, 2)} MiB</text>`,
    `<rect x="${padL + 290}" y="110" width="10" height="10" fill="${DBB_SVG_COLORS.accentPurple}" />`,
    `<text x="${padL + 304}" y="119" fill="${DBB_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">コンテナ ${safeSvgNumber(ev.containerSizeMiB, 0, 2)} MiB (${safeSvgNumber(ev.containerOverheadRatio * 100, 0, 1)}%)</text>`,
    `</svg>`,
  ].join("");
}

export function exportDeliveryQualityLoudnessSvg(
  config: DbbConfig,
  ev: DbbEvaluation,
  width = 540,
  height = 176,
): string {
  const w = Number.isFinite(width) && width > 120 ? Math.round(width) : 540;
  const h = Number.isFinite(height) && height > 120 ? Math.round(height) : 176;
  const padL = 16;
  const padR = 16;
  const barW = Math.max(40, w - padL - padR);

  // 1. Effective BPP gauge
  const bppMax = Math.max(ev.profile.maxEfficientBpp * 1.15, ev.effectiveBpp * 1.1, 0.25);
  const bppX = (v: number) =>
    safeSvgNumber(padL + clampFinite((v / bppMax) * barW, 0, barW, 0), padL);
  const bppMarker = bppX(ev.effectiveBpp);
  const bppColor =
    ev.effectiveBpp < DBB_BPP_FAIL_THRESHOLD
      ? DBB_SVG_COLORS.statusDanger
      : ev.effectiveBpp < DBB_BPP_WARN_THRESHOLD
        ? DBB_SVG_COLORS.statusWarn
        : DBB_SVG_COLORS.statusOk;

  // 2. Loudness gauge (-32..0 LUFS)
  const lMin = -32;
  const lMax = 0;
  const lX = (v: number) =>
    safeSvgNumber(padL + clampFinite(((v - lMin) / (lMax - lMin)) * barW, 0, barW, 0), padL);
  const lBandX = lX(ev.profile.targetLufs - ev.profile.lufsTolerance);
  const lBandW = safeSvgNumber(
    Math.max(2, lX(ev.profile.targetLufs + ev.profile.lufsTolerance) - lBandX),
    2,
  );
  const lMarker = lX(config.integratedLufs);
  const lColor =
    ev.lufsDelta > ev.profile.lufsTolerance * 2
      ? DBB_SVG_COLORS.statusDanger
      : ev.lufsDelta > ev.profile.lufsTolerance
        ? DBB_SVG_COLORS.statusWarn
        : DBB_SVG_COLORS.statusOk;

  // 3. True Peak gauge (-12..+3 dBTP)
  const tpMin = -12;
  const tpMax = 3;
  const tpX = (v: number) =>
    safeSvgNumber(padL + clampFinite(((v - tpMin) / (tpMax - tpMin)) * barW, 0, barW, 0), padL);
  const tpLimitX = tpX(ev.profile.maxTruePeakDbtp);
  const tpMarker = tpX(config.truePeakDbtp);
  const tpColor =
    config.truePeakDbtp > ev.profile.maxTruePeakDbtp + DBB_EPS
      ? DBB_SVG_COLORS.statusDanger
      : DBB_SVG_COLORS.statusOk;

  const title = escapeXmlText(
    `実効 BPP・ラウドネス・True Peak 適合ゲージ（${ev.profile.shortLabel}）`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${DBB_SVG_COLORS.bgPanel}" />`,
    `<text x="${padL}" y="20" fill="${DBB_SVG_COLORS.textPrimary}" font-size="12" font-weight="600" font-family="sans-serif">${title}</text>`,
    // BPP row
    `<text x="${padL}" y="42" fill="${DBB_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">実効 BPP（係数 ${safeSvgNumber(ev.codecEfficiencyFactor, 1, 2)}）: ${safeSvgNumber(ev.effectiveBpp, 0, 4)}</text>`,
    `<rect x="${padL}" y="48" width="${barW}" height="14" rx="3" fill="${DBB_SVG_COLORS.meterWell}" stroke="${DBB_SVG_COLORS.borderDefault}" stroke-width="1" />`,
    `<rect x="${padL}" y="49" width="${safeSvgNumber(Math.max(0, bppX(DBB_BPP_FAIL_THRESHOLD) - padL), 0)}" height="12" fill="${DBB_SVG_COLORS.statusDanger}" fill-opacity="0.35" />`,
    `<rect x="${bppX(DBB_BPP_FAIL_THRESHOLD)}" y="49" width="${safeSvgNumber(Math.max(0, bppX(DBB_BPP_WARN_THRESHOLD) - bppX(DBB_BPP_FAIL_THRESHOLD)), 0)}" height="12" fill="${DBB_SVG_COLORS.statusWarn}" fill-opacity="0.35" />`,
    `<rect x="${bppX(DBB_BPP_WARN_THRESHOLD)}" y="49" width="${safeSvgNumber(Math.max(0, bppX(ev.profile.maxEfficientBpp) - bppX(DBB_BPP_WARN_THRESHOLD)), 0)}" height="12" fill="${DBB_SVG_COLORS.statusOk}" fill-opacity="0.28" />`,
    `<line x1="${bppMarker}" y1="45" x2="${bppMarker}" y2="65" stroke="${bppColor}" stroke-width="3" />`,
    // LUFS row
    `<text x="${padL}" y="86" fill="${DBB_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">ラウドネス: ${safeSvgNumber(config.integratedLufs, 0, 1)} LUFS（目標 ${safeSvgNumber(ev.profile.targetLufs, 0, 1)} ±${safeSvgNumber(ev.profile.lufsTolerance, 0, 1)}）</text>`,
    `<rect x="${padL}" y="92" width="${barW}" height="14" rx="3" fill="${DBB_SVG_COLORS.meterWell}" stroke="${DBB_SVG_COLORS.borderDefault}" stroke-width="1" />`,
    `<rect x="${lBandX}" y="93" width="${lBandW}" height="12" fill="${DBB_SVG_COLORS.statusOk}" fill-opacity="0.35" />`,
    `<line x1="${lMarker}" y1="89" x2="${lMarker}" y2="109" stroke="${lColor}" stroke-width="3" />`,
    // True Peak row
    `<text x="${padL}" y="130" fill="${DBB_SVG_COLORS.textSecondary}" font-size="10" font-family="sans-serif">True Peak: ${safeSvgNumber(config.truePeakDbtp, 0, 1)} dBTP（上限 ≤ ${safeSvgNumber(ev.profile.maxTruePeakDbtp, 0, 1)} dBTP）</text>`,
    `<rect x="${padL}" y="136" width="${barW}" height="14" rx="3" fill="${DBB_SVG_COLORS.meterWell}" stroke="${DBB_SVG_COLORS.borderDefault}" stroke-width="1" />`,
    `<rect x="${tpLimitX}" y="137" width="${safeSvgNumber(Math.max(0, padL + barW - tpLimitX), 0)}" height="12" fill="${DBB_SVG_COLORS.statusDanger}" fill-opacity="0.3" />`,
    `<line x1="${tpLimitX}" y1="133" x2="${tpLimitX}" y2="153" stroke="${DBB_SVG_COLORS.statusDanger}" stroke-width="1.5" stroke-dasharray="3,2" />`,
    `<line x1="${tpMarker}" y1="133" x2="${tpMarker}" y2="153" stroke="${tpColor}" stroke-width="3" />`,
    `</svg>`,
  ].join("");
}
