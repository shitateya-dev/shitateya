import type {
  MediaAssetDto_Serialize,
  SubtitleCueDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";

export const DELIVERY_QC_REPORT_SCHEMA = "shitateya.deliveryQcReport.v1" as const;
export const DELIVERY_QC_PROFILE_PACK_SCHEMA = "shitateya.deliveryQcProfiles.v1" as const;
export const DELIVERY_QC_PROFILE_PACK_VERSION = 1 as const;
export const DELIVERY_QC_MAX_CUSTOM_PROFILES = 64;
export const DELIVERY_QC_MAX_JSON_BYTES = 1_048_576; // 1 MiB UTF-8
export const DELIVERY_QC_MAX_JSON_DEPTH = 16;
export const DELIVERY_QC_MAX_JSON_NODES = 10_000;
export const DELIVERY_QC_CSV_BOM = "\uFEFF";
export const DELIVERY_QC_MICRO_FADE_MS = 15;
export const DELIVERY_QC_MIN_TRIM_DURATION_MS = 100;

export type BuiltInQcPresetId =
  "youtube_standard" | "shorts_vertical" | "web_ad_cm" | "broadcast_arib" | "cinema_dci";

export type QcExpectedAspect = "any" | "16:9" | "9:16";
export type QcCategory = "video" | "subtitle" | "audio";
export type QcSeverity = "warn" | "fail";
export type QcOverallStatus = "pass" | "warn" | "fail";
export type QcDuplicatePolicy = "skip" | "overwrite" | "rename";

export type QcIssueCode =
  | "video_black_gap"
  | "video_clip_overlap"
  | "video_duration_out_of_range"
  | "video_aspect_mismatch"
  | "video_low_res_upscale"
  | "video_missing_media"
  | "video_fps_mismatch"
  | "subtitle_cps_exceeded"
  | "subtitle_lines_exceeded"
  | "subtitle_line_length_exceeded"
  | "subtitle_overlap"
  | "subtitle_duration_bounds"
  | "subtitle_safe_zone"
  | "audio_track_silent"
  | "audio_narration_overlap"
  | "audio_clipping_risk"
  | "audio_missing_fade";

export type QcAutoFixKind =
  | "extend_prev_clip_gap"
  | "shift_head_clip_to_zero"
  | "trim_clip_overlap"
  | "mute_video_clip"
  | "clamp_clip_gain"
  | "add_micro_fade"
  | "trim_subtitle_overlap"
  | "shift_subtitle_safe_zone";

export interface DeliveryQcThresholds {
  readonly expectedAspect: QcExpectedAspect;
  readonly maxAllowedBlackGapMs: number;
  readonly maxCps: number;
  readonly maxSubtitleLines: number;
  readonly maxCharsPerLine: number;
  readonly minSubtitleMs: number;
  readonly maxSubtitleMs: number;
  readonly safeMarginTopPct: number;
  readonly safeMarginBottomPct: number;
  readonly safeMarginLeftPct: number;
  readonly safeMarginRightPct: number;
  readonly maxAudioGainDb: number;
  readonly checkNarrationOverlap: boolean;
  readonly warnSilence: boolean;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxZoomPct: number;
  readonly minDurationSec: number;
  readonly maxDurationSec: number;
  readonly requireMatchingFps: boolean;
}

export interface DeliveryQcProfile {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly isBuiltIn: boolean;
  readonly favorite: boolean;
  readonly thresholds: DeliveryQcThresholds;
}

export interface QcAutoFixPlan {
  readonly kind: QcAutoFixKind;
  readonly label: string;
  readonly trackId: string;
  readonly clipId?: string;
  readonly cueId?: string;
  readonly targetDurationMs?: number;
  readonly targetStartMs?: number;
  readonly targetGainDb?: number;
  readonly targetFadeInMs?: number;
  readonly targetFadeOutMs?: number;
  readonly targetEndMs?: number;
  readonly targetOffsetX?: number;
  readonly targetOffsetY?: number;
  readonly isPrimarySubtitleTrack?: boolean;
}

export interface DeliveryQcIssue {
  readonly id: string;
  readonly code: QcIssueCode;
  readonly category: QcCategory;
  readonly severity: QcSeverity;
  readonly timeMs: number;
  readonly endTimeMs?: number;
  readonly title: string;
  readonly detail: string;
  readonly trackId?: string;
  readonly trackName?: string;
  readonly clipId?: string;
  readonly clipName?: string;
  readonly cueId?: string;
  readonly autoFix: QcAutoFixPlan | null;
  readonly manualReason: string | null;
}

export interface DeliveryQcReport {
  readonly profileId: string;
  readonly profileName: string;
  readonly evaluatedAtIso: string;
  readonly overallStatus: QcOverallStatus;
  readonly blockerCount: number;
  readonly warningCount: number;
  readonly passedCount: number;
  readonly totalCheckCount: number;
  readonly passRatePct: number;
  readonly scorePct: number;
  readonly autoFixableCount: number;
  readonly isEmptyTimeline: boolean;
  readonly issues: readonly DeliveryQcIssue[];
  readonly summaryText: string;
}

export interface EvaluateDeliveryQcOptions {
  readonly mediaAssets?: readonly MediaAssetDto_Serialize[];
  readonly missingAssetIds?: ReadonlySet<string> | readonly string[];
  readonly targetWidth?: number;
  readonly targetHeight?: number;
  readonly targetFps?: number;
  readonly nowIso?: string;
}

export const BUILTIN_DELIVERY_QC_PROFILES: readonly DeliveryQcProfile[] = [
  {
    id: "youtube_standard",
    name: "YouTube / 16:9 標準",
    shortLabel: "YouTube 標準",
    description: "YouTube 通常横型配信（1080p 以上・16:9・読了速度 12 CPS・0dB 上限）",
    isBuiltIn: true,
    favorite: false,
    thresholds: {
      expectedAspect: "16:9",
      maxAllowedBlackGapMs: 34,
      maxCps: 12,
      maxSubtitleLines: 2,
      maxCharsPerLine: 20,
      minSubtitleMs: 800,
      maxSubtitleMs: 7000,
      safeMarginTopPct: 5,
      safeMarginBottomPct: 10,
      safeMarginLeftPct: 5,
      safeMarginRightPct: 5,
      maxAudioGainDb: 0,
      checkNarrationOverlap: true,
      warnSilence: true,
      minWidth: 1920,
      minHeight: 1080,
      maxZoomPct: 150,
      minDurationSec: 1,
      maxDurationSec: 43200,
      requireMatchingFps: true,
    },
  },
  {
    id: "shorts_vertical",
    name: "YouTube Shorts / TikTok / Reels 縦型 (9:16)",
    shortLabel: "縦型 9:16",
    description: "縦型ショート動画（下部・右端 UI 被り安全域、3 分上限、10 CPS）",
    isBuiltIn: true,
    favorite: false,
    thresholds: {
      expectedAspect: "9:16",
      maxAllowedBlackGapMs: 34,
      maxCps: 10,
      maxSubtitleLines: 2,
      maxCharsPerLine: 14,
      minSubtitleMs: 700,
      maxSubtitleMs: 5000,
      safeMarginTopPct: 14,
      safeMarginBottomPct: 22,
      safeMarginLeftPct: 6,
      safeMarginRightPct: 16,
      maxAudioGainDb: 0,
      checkNarrationOverlap: true,
      warnSilence: true,
      minWidth: 1080,
      minHeight: 1920,
      maxZoomPct: 150,
      minDurationSec: 1,
      maxDurationSec: 180,
      requireMatchingFps: true,
    },
  },
  {
    id: "web_ad_cm",
    name: "Web 広告 CM (Google Ads / SmartNews)",
    shortLabel: "Web 広告 CM",
    description: "6〜30 秒の Web 広告入稿基準（短尺厳格・拡大 130% 上限・8 CPS）",
    isBuiltIn: true,
    favorite: false,
    thresholds: {
      expectedAspect: "any",
      maxAllowedBlackGapMs: 17,
      maxCps: 8,
      maxSubtitleLines: 2,
      maxCharsPerLine: 16,
      minSubtitleMs: 800,
      maxSubtitleMs: 6000,
      safeMarginTopPct: 8,
      safeMarginBottomPct: 14,
      safeMarginLeftPct: 8,
      safeMarginRightPct: 8,
      maxAudioGainDb: 0,
      checkNarrationOverlap: true,
      warnSilence: true,
      minWidth: 1280,
      minHeight: 720,
      maxZoomPct: 130,
      minDurationSec: 6,
      maxDurationSec: 30,
      requireMatchingFps: true,
    },
  },
  {
    id: "broadcast_arib",
    name: "テレビ放送基準 (ARIB TR-B32 / EBU R128)",
    shortLabel: "放送基準",
    description: "放送局入稿水準（黒隙間 0ms・ピーク -1dB 上限・安全域 10%・7 CPS）",
    isBuiltIn: true,
    favorite: false,
    thresholds: {
      expectedAspect: "16:9",
      maxAllowedBlackGapMs: 0,
      maxCps: 7,
      maxSubtitleLines: 2,
      maxCharsPerLine: 16,
      minSubtitleMs: 1000,
      maxSubtitleMs: 6000,
      safeMarginTopPct: 10,
      safeMarginBottomPct: 10,
      safeMarginLeftPct: 10,
      safeMarginRightPct: 10,
      maxAudioGainDb: -1,
      checkNarrationOverlap: true,
      warnSilence: true,
      minWidth: 1920,
      minHeight: 1080,
      maxZoomPct: 120,
      minDurationSec: 15,
      maxDurationSec: 3600,
      requireMatchingFps: true,
    },
  },
  {
    id: "cinema_dci",
    name: "上映・映画祭 (DCI)",
    shortLabel: "上映 DCI",
    description: "劇場・映画祭上映向け（黒隙間 0ms・拡大 115% 上限・ゆったり 6 CPS）",
    isBuiltIn: true,
    favorite: false,
    thresholds: {
      expectedAspect: "any",
      maxAllowedBlackGapMs: 0,
      maxCps: 6,
      maxSubtitleLines: 2,
      maxCharsPerLine: 18,
      minSubtitleMs: 1000,
      maxSubtitleMs: 7000,
      safeMarginTopPct: 8,
      safeMarginBottomPct: 8,
      safeMarginLeftPct: 8,
      safeMarginRightPct: 8,
      maxAudioGainDb: 0,
      checkNarrationOverlap: true,
      warnSilence: true,
      minWidth: 1920,
      minHeight: 1080,
      maxZoomPct: 115,
      minDurationSec: 10,
      maxDurationSec: 14400,
      requireMatchingFps: true,
    },
  },
];

const BUILTIN_ID_SET = new Set(BUILTIN_DELIVERY_QC_PROFILES.map((p) => p.id));
const BUILTIN_NAME_SET = new Set(
  BUILTIN_DELIVERY_QC_PROFILES.flatMap((p) => [p.name.toLowerCase(), p.shortLabel.toLowerCase()]),
);
const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_ASPECTS = new Set<QcExpectedAspect>(["any", "16:9", "9:16"]);
const VALID_DUPLICATE_POLICIES = new Set<QcDuplicatePolicy>(["skip", "overwrite", "rename"]);
const NARRATION_NAME_RE = /ナレーション|セリフ|音声解説|声|vo\b|narration|voice|dialog/i;
const NON_NARRATION_NAME_RE = /環境|bgm|音楽|se\b|sfx|効果音|ambience|ambient/i;
const ABS_PATH_RE =
  /(?:file:\/\/[^\s"'|,)]+|\\\\[^\s"'|,)]+|\/Users\/[^\s"'|,)]+|\/home\/[^\s"'|,)]+|[A-Za-z]:[\\/][^\s"'|,)]+)/gi;
const JSON_NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const INTERNAL_ID_RE =
  /\b(?:qc_prof_[a-z0-9_]+|trk_[a-z0-9_]+|clip_[a-z0-9_]+|cue_[a-z0-9_]+|proj_[a-z0-9_]+)\b/gi;
const STILL_EXT_RE = /\.(?:png|jpe?g|webp|avif|gif|bmp|tiff?|psd|svg)(?:$|\?)/i;
const PURE_NUMBER_RE = /^-?\d+(?:\.\d+)?$/;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

export function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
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

export function stripAbsolutePathsAndIds(raw: string, stripIds = false): string {
  let text = raw.replace(ABS_PATH_RE, (match) => {
    const normalized = match.replace(/^file:\/\//i, "").replace(/\\/g, "/");
    return normalized.split("/").filter(Boolean).pop() ?? "ファイル";
  });
  if (stripIds) {
    text = text.replace(INTERNAL_ID_RE, "[要素]");
  }
  return text;
}

export function sanitizeQcText(raw: unknown, maxLen = 120, stripIds = false): string {
  if (typeof raw !== "string") return "";
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)) {
      out += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    }
  }
  return stripAbsolutePathsAndIds(out.replace(/\s+/g, " ").trim(), stripIds).slice(0, maxLen);
}

export function isBuiltInQcPresetId(id: string): boolean {
  return BUILTIN_ID_SET.has(id);
}

export function isBuiltInQcPresetName(name: string): boolean {
  return BUILTIN_NAME_SET.has(sanitizeQcText(name, 80).toLowerCase());
}

export function getBuiltInQcPreset(id: BuiltInQcPresetId): DeliveryQcProfile {
  return BUILTIN_DELIVERY_QC_PROFILES.find((p) => p.id === id) ?? BUILTIN_DELIVERY_QC_PROFILES[0];
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampNumber(raw, fallback, min, max));
}

export function cloneQcProfile(profile: DeliveryQcProfile): DeliveryQcProfile {
  return {
    ...profile,
    thresholds: { ...profile.thresholds },
  };
}

export function areQcThresholdsEqual(a: DeliveryQcThresholds, b: DeliveryQcThresholds): boolean {
  return (
    a.expectedAspect === b.expectedAspect &&
    a.maxAllowedBlackGapMs === b.maxAllowedBlackGapMs &&
    a.maxCps === b.maxCps &&
    a.maxSubtitleLines === b.maxSubtitleLines &&
    a.maxCharsPerLine === b.maxCharsPerLine &&
    a.minSubtitleMs === b.minSubtitleMs &&
    a.maxSubtitleMs === b.maxSubtitleMs &&
    a.safeMarginTopPct === b.safeMarginTopPct &&
    a.safeMarginBottomPct === b.safeMarginBottomPct &&
    a.safeMarginLeftPct === b.safeMarginLeftPct &&
    a.safeMarginRightPct === b.safeMarginRightPct &&
    a.maxAudioGainDb === b.maxAudioGainDb &&
    a.checkNarrationOverlap === b.checkNarrationOverlap &&
    a.warnSilence === b.warnSilence &&
    a.minWidth === b.minWidth &&
    a.minHeight === b.minHeight &&
    a.maxZoomPct === b.maxZoomPct &&
    a.minDurationSec === b.minDurationSec &&
    a.maxDurationSec === b.maxDurationSec &&
    a.requireMatchingFps === b.requireMatchingFps
  );
}

export function sanitizeThresholdsStrict(
  raw: unknown,
): { ok: true; value: DeliveryQcThresholds } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "基準しきい値の形式が不正です" };
  }
  const obj = raw as Record<string, unknown>;
  const checkNum = (key: string, min: number, max: number, label: string): number | string => {
    const val = obj[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return `${label}は有限の数値で指定してください`;
    }
    if (val < min || val > max) {
      return `${label}は ${min}〜${max} の範囲で指定してください（入力: ${val}）`;
    }
    return val;
  };
  const checkBool = (key: string, label: string): boolean | string => {
    if (typeof obj[key] !== "boolean") {
      return `${label}は真偽値で指定してください`;
    }
    return obj[key] as boolean;
  };

  if (
    typeof obj.expectedAspect !== "string" ||
    !VALID_ASPECTS.has(obj.expectedAspect as QcExpectedAspect)
  ) {
    return {
      ok: false,
      error: "想定アスペクト比は any / 16:9 / 9:16 のいずれかで指定してください",
    };
  }
  const maxAllowedBlackGapMs = checkNum("maxAllowedBlackGapMs", 0, 5000, "最大許容黒隙間(ms)");
  if (typeof maxAllowedBlackGapMs === "string") return { ok: false, error: maxAllowedBlackGapMs };
  const maxCps = checkNum("maxCps", 1, 40, "字幕 CPS 上限");
  if (typeof maxCps === "string") return { ok: false, error: maxCps };
  const maxSubtitleLines = checkNum("maxSubtitleLines", 1, 6, "最大字幕行数");
  if (typeof maxSubtitleLines === "string") return { ok: false, error: maxSubtitleLines };
  const maxCharsPerLine = checkNum("maxCharsPerLine", 4, 80, "1行最大文字数");
  if (typeof maxCharsPerLine === "string") return { ok: false, error: maxCharsPerLine };
  const minSubtitleMs = checkNum("minSubtitleMs", 100, 10000, "字幕最短表示(ms)");
  if (typeof minSubtitleMs === "string") return { ok: false, error: minSubtitleMs };
  const maxSubtitleMs = checkNum("maxSubtitleMs", 500, 60000, "字幕最長表示(ms)");
  if (typeof maxSubtitleMs === "string") return { ok: false, error: maxSubtitleMs };
  if (minSubtitleMs >= maxSubtitleMs) {
    return { ok: false, error: "字幕最短表示時間は最長表示時間より短くしてください" };
  }
  const safeMarginTopPct = checkNum("safeMarginTopPct", 0, 45, "上安全域(%)");
  if (typeof safeMarginTopPct === "string") return { ok: false, error: safeMarginTopPct };
  const safeMarginBottomPct = checkNum("safeMarginBottomPct", 0, 45, "下安全域(%)");
  if (typeof safeMarginBottomPct === "string") return { ok: false, error: safeMarginBottomPct };
  const safeMarginLeftPct = checkNum("safeMarginLeftPct", 0, 45, "左安全域(%)");
  if (typeof safeMarginLeftPct === "string") return { ok: false, error: safeMarginLeftPct };
  const safeMarginRightPct = checkNum("safeMarginRightPct", 0, 45, "右安全域(%)");
  if (typeof safeMarginRightPct === "string") return { ok: false, error: safeMarginRightPct };
  if (
    safeMarginTopPct + safeMarginBottomPct >= 90 ||
    safeMarginLeftPct + safeMarginRightPct >= 90
  ) {
    return { ok: false, error: "上下または左右の安全域合計は 90% 未満にしてください" };
  }
  const maxAudioGainDb = checkNum("maxAudioGainDb", -30, 12, "音声ピーク上限(dB)");
  if (typeof maxAudioGainDb === "string") return { ok: false, error: maxAudioGainDb };
  const checkNarrationOverlap = checkBool("checkNarrationOverlap", "ナレーション重複検査");
  if (typeof checkNarrationOverlap === "string") return { ok: false, error: checkNarrationOverlap };
  const warnSilence = checkBool("warnSilence", "無音警告");
  if (typeof warnSilence === "string") return { ok: false, error: warnSilence };
  const minWidth = checkNum("minWidth", 160, 15360, "最小幅(px)");
  if (typeof minWidth === "string") return { ok: false, error: minWidth };
  const minHeight = checkNum("minHeight", 160, 8640, "最小高さ(px)");
  if (typeof minHeight === "string") return { ok: false, error: minHeight };
  const maxZoomPct = checkNum("maxZoomPct", 100, 400, "最大拡大率(%)");
  if (typeof maxZoomPct === "string") return { ok: false, error: maxZoomPct };
  const minDurationSec = checkNum("minDurationSec", 0, 86400, "最小尺(秒)");
  if (typeof minDurationSec === "string") return { ok: false, error: minDurationSec };
  const maxDurationSec = checkNum("maxDurationSec", 1, 86400, "最大尺(秒)");
  if (typeof maxDurationSec === "string") return { ok: false, error: maxDurationSec };
  if (minDurationSec >= maxDurationSec) {
    return { ok: false, error: "最小尺は最大尺より短くしてください" };
  }
  const requireMatchingFps = checkBool("requireMatchingFps", "FPS 一致検査");
  if (typeof requireMatchingFps === "string") return { ok: false, error: requireMatchingFps };

  return {
    ok: true,
    value: {
      expectedAspect: obj.expectedAspect as QcExpectedAspect,
      maxAllowedBlackGapMs: Math.round(maxAllowedBlackGapMs),
      maxCps: Math.round(maxCps * 10) / 10,
      maxSubtitleLines: Math.round(maxSubtitleLines),
      maxCharsPerLine: Math.round(maxCharsPerLine),
      minSubtitleMs: Math.round(minSubtitleMs),
      maxSubtitleMs: Math.round(maxSubtitleMs),
      safeMarginTopPct: Math.round(safeMarginTopPct),
      safeMarginBottomPct: Math.round(safeMarginBottomPct),
      safeMarginLeftPct: Math.round(safeMarginLeftPct),
      safeMarginRightPct: Math.round(safeMarginRightPct),
      maxAudioGainDb: Math.round(maxAudioGainDb * 10) / 10,
      checkNarrationOverlap,
      warnSilence,
      minWidth: Math.round(minWidth),
      minHeight: Math.round(minHeight),
      maxZoomPct: Math.round(maxZoomPct),
      minDurationSec: Math.round(minDurationSec * 10) / 10,
      maxDurationSec: Math.round(maxDurationSec * 10) / 10,
      requireMatchingFps,
    },
  };
}

export function clampThresholdsForDraft(raw: Partial<DeliveryQcThresholds>): DeliveryQcThresholds {
  const base = BUILTIN_DELIVERY_QC_PROFILES[0].thresholds;
  const minSub = clampInt(raw.minSubtitleMs, base.minSubtitleMs, 100, 10000);
  const maxSub = Math.max(
    minSub + 100,
    clampInt(raw.maxSubtitleMs, base.maxSubtitleMs, 500, 60000),
  );
  const minDur = clampNumber(raw.minDurationSec, base.minDurationSec, 0, 86400);
  const maxDur = Math.max(
    minDur + 1,
    clampNumber(raw.maxDurationSec, base.maxDurationSec, 1, 86400),
  );
  return {
    expectedAspect:
      raw.expectedAspect && VALID_ASPECTS.has(raw.expectedAspect)
        ? raw.expectedAspect
        : base.expectedAspect,
    maxAllowedBlackGapMs: clampInt(raw.maxAllowedBlackGapMs, base.maxAllowedBlackGapMs, 0, 5000),
    maxCps: Math.round(clampNumber(raw.maxCps, base.maxCps, 1, 40) * 10) / 10,
    maxSubtitleLines: clampInt(raw.maxSubtitleLines, base.maxSubtitleLines, 1, 6),
    maxCharsPerLine: clampInt(raw.maxCharsPerLine, base.maxCharsPerLine, 4, 80),
    minSubtitleMs: minSub,
    maxSubtitleMs: maxSub,
    safeMarginTopPct: clampInt(raw.safeMarginTopPct, base.safeMarginTopPct, 0, 44),
    safeMarginBottomPct: clampInt(raw.safeMarginBottomPct, base.safeMarginBottomPct, 0, 44),
    safeMarginLeftPct: clampInt(raw.safeMarginLeftPct, base.safeMarginLeftPct, 0, 44),
    safeMarginRightPct: clampInt(raw.safeMarginRightPct, base.safeMarginRightPct, 0, 44),
    maxAudioGainDb:
      Math.round(clampNumber(raw.maxAudioGainDb, base.maxAudioGainDb, -30, 12) * 10) / 10,
    checkNarrationOverlap:
      typeof raw.checkNarrationOverlap === "boolean"
        ? raw.checkNarrationOverlap
        : base.checkNarrationOverlap,
    warnSilence: typeof raw.warnSilence === "boolean" ? raw.warnSilence : base.warnSilence,
    minWidth: clampInt(raw.minWidth, base.minWidth, 160, 15360),
    minHeight: clampInt(raw.minHeight, base.minHeight, 160, 8640),
    maxZoomPct: clampInt(raw.maxZoomPct, base.maxZoomPct, 100, 400),
    minDurationSec: minDur,
    maxDurationSec: maxDur,
    requireMatchingFps:
      typeof raw.requireMatchingFps === "boolean"
        ? raw.requireMatchingFps
        : base.requireMatchingFps,
  };
}

/**
 * Strict pre-JSON.parse recursive-descent scanner guarding against:
 * - UTF-8 byte length > 1 MiB
 * - nesting depth > 16
 * - total JSON nodes > 10,000
 * - duplicate object keys
 * - control characters in object keys
 * - literal or \uXXXX-escaped prototype pollution keys (__proto__, constructor, prototype)
 * - non-finite numbers
 */
export function prevalidateJsonSafety(
  rawText: string,
): { ok: true; cleanText: string } | { ok: false; error: string } {
  const withoutBom = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (withoutBom.trim().length === 0) {
    return { ok: false, error: "取り込む JSON データを入力してください" };
  }
  const bytes = utf8ByteLength(rawText);
  if (bytes > DELIVERY_QC_MAX_JSON_BYTES) {
    return {
      ok: false,
      error: `JSON データが上限（1 MiB / ${DELIVERY_QC_MAX_JSON_BYTES} バイト）を超えています（現在 ${bytes} バイト）`,
    };
  }

  let i = 0;
  let nodes = 0;
  const len = withoutBom.length;

  const skipWs = () => {
    while (i < len) {
      const ch = withoutBom.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        i += 1;
      } else {
        break;
      }
    }
  };

  const countNode = (): string | null => {
    nodes += 1;
    if (nodes > DELIVERY_QC_MAX_JSON_NODES) {
      return `JSON の要素数が上限（${DELIVERY_QC_MAX_JSON_NODES} 件）を超えています`;
    }
    return null;
  };

  const parseString = (): { ok: true; value: string } | { ok: false; error: string } => {
    if (withoutBom[i] !== '"') return { ok: false, error: "JSON の文字列形式が不正です" };
    i += 1;
    let out = "";
    while (i < len) {
      const ch = withoutBom[i];
      if (ch === '"') {
        i += 1;
        return { ok: true, value: out };
      }
      const code = withoutBom.charCodeAt(i);
      if (code < 0x20) {
        return { ok: false, error: "JSON 文字列内に制御文字が含まれています" };
      }
      if (ch === "\\") {
        i += 1;
        if (i >= len) return { ok: false, error: "JSON のエスケープが途中で終わっています" };
        const esc = withoutBom[i];
        i += 1;
        switch (esc) {
          case '"':
          case "\\":
          case "/":
            out += esc;
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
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
            const hex = withoutBom.slice(i, i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              return { ok: false, error: "JSON の Unicode エスケープが不正です" };
            }
            out += String.fromCharCode(Number.parseInt(hex, 16));
            i += 4;
            break;
          }
          default:
            return { ok: false, error: "JSON に不正なエスケープ文字が含まれています" };
        }
      } else {
        out += ch;
        i += 1;
      }
    }
    return { ok: false, error: "JSON 文字列が閉じられていません" };
  };

  const parseValue = (depth: number): string | null => {
    skipWs();
    if (i >= len) return "JSON が途中で終わっています";
    const nodeErr = countNode();
    if (nodeErr) return nodeErr;

    const ch = withoutBom[i];
    if (ch === "{") {
      if (depth + 1 > DELIVERY_QC_MAX_JSON_DEPTH) {
        return `JSON の入れ子が深すぎます（上限 ${DELIVERY_QC_MAX_JSON_DEPTH} 階層）`;
      }
      i += 1;
      skipWs();
      if (withoutBom[i] === "}") {
        i += 1;
        return null;
      }
      const seenKeys = new Set<string>();
      while (i < len) {
        skipWs();
        const keyRes = parseString();
        if (!keyRes.ok) return keyRes.error;
        const key = keyRes.value;
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          return `許可されていないキー「${key}」が含まれています`;
        }
        if (hasControlChar(key)) {
          return "JSON オブジェクトのキーに制御文字が含まれています";
        }
        if (seenKeys.has(key)) {
          return `JSON オブジェクトに重複キー「${sanitizeQcText(key, 40)}」が含まれています`;
        }
        seenKeys.add(key);
        skipWs();
        if (withoutBom[i] !== ":") return "JSON オブジェクトの区切り ':' が不足しています";
        i += 1;
        const err = parseValue(depth + 1);
        if (err) return err;
        skipWs();
        if (withoutBom[i] === "}") {
          i += 1;
          return null;
        }
        if (withoutBom[i] !== ",") return "JSON オブジェクトの区切り ',' が不足しています";
        i += 1;
      }
      return "JSON オブジェクトが閉じられていません";
    }
    if (ch === "[") {
      if (depth + 1 > DELIVERY_QC_MAX_JSON_DEPTH) {
        return `JSON の入れ子が深すぎます（上限 ${DELIVERY_QC_MAX_JSON_DEPTH} 階層）`;
      }
      i += 1;
      skipWs();
      if (withoutBom[i] === "]") {
        i += 1;
        return null;
      }
      while (i < len) {
        const err = parseValue(depth + 1);
        if (err) return err;
        skipWs();
        if (withoutBom[i] === "]") {
          i += 1;
          return null;
        }
        if (withoutBom[i] !== ",") return "JSON 配列の区切り ',' が不足しています";
        i += 1;
      }
      return "JSON 配列が閉じられていません";
    }
    if (ch === '"') {
      const strRes = parseString();
      return strRes.ok ? null : strRes.error;
    }
    if (withoutBom.startsWith("true", i)) {
      i += 4;
      return null;
    }
    if (withoutBom.startsWith("false", i)) {
      i += 5;
      return null;
    }
    if (withoutBom.startsWith("null", i)) {
      i += 4;
      return null;
    }
    JSON_NUMBER_RE.lastIndex = i;
    const numMatch = JSON_NUMBER_RE.exec(withoutBom);
    if (numMatch) {
      const numVal = Number(numMatch[0]);
      if (!Number.isFinite(numVal)) {
        return "JSON 内に非有限の数値（Infinity / NaN）が含まれています";
      }
      i += numMatch[0].length;
      return null;
    }
    return "JSON の形式が正しくありません";
  };

  const rootErr = parseValue(0);
  if (rootErr) return { ok: false, error: rootErr };
  skipWs();
  if (i !== len) return { ok: false, error: "JSON の末尾に不正な文字があります" };
  return { ok: true, cleanText: withoutBom };
}

function resolveEffectiveFps(
  fps: number | null | undefined,
  fpsNum: number | null | undefined,
  fpsDen: number | null | undefined,
): number | null {
  if (
    typeof fpsNum === "number" &&
    typeof fpsDen === "number" &&
    Number.isFinite(fpsNum) &&
    Number.isFinite(fpsDen) &&
    fpsNum > 0 &&
    fpsDen > 0
  ) {
    return fpsNum / fpsDen;
  }
  if (typeof fps === "number" && Number.isFinite(fps) && fps > 0) {
    return fps;
  }
  return null;
}

function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, "/").trim().toLowerCase();
}

function findMatchingAsset(
  clip: TimelineClipDto_Serialize,
  assets: readonly MediaAssetDto_Serialize[],
): MediaAssetDto_Serialize | null {
  const normSource = normalizePathKey(clip.sourcePath);
  if (!normSource) return null;
  const sourceBase = normSource.split("/").filter(Boolean).pop() ?? "";
  for (const asset of assets) {
    const normAsset = normalizePathKey(asset.path);
    if (normAsset && normAsset === normSource) return asset;
  }
  for (const asset of assets) {
    const normAsset = normalizePathKey(asset.path);
    const assetBase = normAsset.split("/").filter(Boolean).pop() ?? "";
    if (
      (asset.name && asset.name.trim().toLowerCase() === sourceBase) ||
      (assetBase && assetBase === sourceBase)
    ) {
      return asset;
    }
  }
  return null;
}

function isTrackAudible(
  track: TimelineTrackDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  hasSoloTrack: boolean,
): boolean {
  if (track.kind === "subtitle") return false;
  if (track.muted) return false;
  if (hasSoloTrack && !track.solo) return false;
  if (timeline.audibleTrackIds.length > 0 && !timeline.audibleTrackIds.includes(track.id)) {
    return false;
  }
  if (timeline.activeMixPreset === "music_only" && track.kind !== "audio_bgm") {
    return false;
  }
  if (timeline.activeMixPreset === "voice_only" && track.kind === "audio_bgm") {
    return false;
  }
  return true;
}

function isNarrationTrack(
  track: TimelineTrackDto_Serialize,
  duckingTriggerIds: ReadonlySet<string>,
): boolean {
  if (track.kind === "video" || track.kind === "subtitle" || track.kind === "audio_bgm") {
    return false;
  }
  if (duckingTriggerIds.has(track.id)) return true;
  if (NARRATION_NAME_RE.test(track.name)) return true;
  if (track.kind === "audio_ambient" && !NON_NARRATION_NAME_RE.test(track.name)) {
    return true;
  }
  return false;
}

function splitSubtitleLines(text: string): string[] {
  return text.split(/\r\n|\r|\n|\|/).map((line) => line.trim());
}

function countUnicodeChars(text: string): number {
  return Array.from(text).length;
}

function countSubtitleReadingChars(lines: readonly string[]): number {
  return countUnicodeChars(lines.join("").replace(/[\s\u3000]+/g, ""));
}

function formatMsShort(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const sec = Math.floor(safe / 1000);
  const remMs = safe % 1000;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  return `${String(min).padStart(2, "0")}:${String(remSec).padStart(2, "0")}.${String(remMs).padStart(3, "0")}`;
}

function isAspectMatching(width: number, height: number, expected: QcExpectedAspect): boolean {
  if (expected === "any") return true;
  const actualRatio = width / Math.max(1, height);
  const targetRatio = expected === "16:9" ? 16 / 9 : 9 / 16;
  return Math.abs(actualRatio - targetRatio) / Math.max(actualRatio, targetRatio) <= 0.05;
}

function computeSubtitleBoxPct(
  cue: SubtitleCueDto_Serialize,
  lines: readonly string[],
  canvasWidth: number,
  canvasHeight: number,
): { leftPct: number; rightPct: number; topPct: number; bottomPct: number } {
  const maxLineLen = Math.max(1, ...lines.map((l) => countUnicodeChars(l)));
  const fontSizePx =
    typeof cue.style.fontSize === "number" && Number.isFinite(cue.style.fontSize)
      ? Math.max(12, cue.style.fontSize)
      : Math.round(canvasHeight * 0.04);
  const estWidthPx = maxLineLen * fontSizePx * 0.92;
  const estHeightPx = Math.max(1, lines.length) * fontSizePx * 1.3;
  const widthPct = (estWidthPx / Math.max(1, canvasWidth)) * 100;
  const heightPct = (estHeightPx / Math.max(1, canvasHeight)) * 100;

  const rawOffX = cue.style.offsetX ?? 0;
  const rawOffY = cue.style.offsetY ?? 0;
  const offXPct =
    Math.abs(rawOffX) <= 2 ? rawOffX * 100 : (rawOffX / Math.max(1, canvasWidth)) * 100;
  const offYPct =
    Math.abs(rawOffY) <= 2 ? rawOffY * 100 : (rawOffY / Math.max(1, canvasHeight)) * 100;

  const centerXPct = 50 + offXPct;
  const leftPct = centerXPct - widthPct / 2;
  const rightPct = 100 - (centerXPct + widthPct / 2);

  let topPct = 0;
  let bottomPct = 0;
  if (cue.style.position === "top") {
    topPct = 4 + offYPct;
    bottomPct = 100 - (topPct + heightPct);
  } else if (cue.style.position === "center") {
    const centerYPct = 50 + offYPct;
    topPct = centerYPct - heightPct / 2;
    bottomPct = 100 - (centerYPct + heightPct / 2);
  } else {
    bottomPct = 4 - offYPct;
    topPct = 100 - (bottomPct + heightPct);
  }
  return { leftPct, rightPct, topPct, bottomPct };
}

function isLikelyStillClip(
  clip: TimelineClipDto_Serialize,
  asset: MediaAssetDto_Serialize | null,
): boolean {
  if (asset?.kind === "image" || asset?.kind === "psd") return true;
  return STILL_EXT_RE.test(clip.sourcePath);
}

/**
 * Deterministic broadcast/ad-grade timeline preflight QC evaluator.
 */
export function evaluateDeliveryQc(
  timeline: TimelineSnapshotDto_Serialize | null,
  profile: DeliveryQcProfile,
  options: EvaluateDeliveryQcOptions = {},
): DeliveryQcReport {
  const th = profile.thresholds;
  const evaluatedAtIso = options.nowIso ?? new Date().toISOString();
  const issues: DeliveryQcIssue[] = [];
  let passedCount = 0;

  if (!timeline) {
    const issue: DeliveryQcIssue = {
      id: "qc_missing_timeline",
      code: "video_duration_out_of_range",
      category: "video",
      severity: "fail",
      timeMs: 0,
      title: "タイムラインが未作成または空です",
      detail: "検査対象のタイムラインが存在しません。クリップを配置してから再検査してください。",
      autoFix: null,
      manualReason: "クリップをタイムラインへ配置してください",
    };
    return {
      profileId: profile.id,
      profileName: profile.name,
      evaluatedAtIso,
      overallStatus: "fail",
      blockerCount: 1,
      warningCount: 0,
      passedCount: 0,
      totalCheckCount: 1,
      passRatePct: 0,
      scorePct: 0,
      autoFixableCount: 0,
      isEmptyTimeline: true,
      issues: [issue],
      summaryText: "不合格（ブロッカー 1 件・タイムライン未作成）",
    };
  }

  const assets = options.mediaAssets ?? [];
  const missingSet = new Set<string>(
    Array.isArray(options.missingAssetIds)
      ? options.missingAssetIds
      : options.missingAssetIds
        ? Array.from(options.missingAssetIds)
        : [],
  );
  const canvasWidth =
    options.targetWidth && options.targetWidth > 0 ? options.targetWidth : timeline.width;
  const canvasHeight =
    options.targetHeight && options.targetHeight > 0 ? options.targetHeight : timeline.height;
  const timelineFps =
    options.targetFps && options.targetFps > 0
      ? options.targetFps
      : (resolveEffectiveFps(timeline.fps, timeline.fpsNum, timeline.fpsDen) ?? 30);
  const frameMs = 1000 / Math.max(1, timelineFps);

  const videoTracks = timeline.tracks.filter((t) => t.kind === "video");
  const audioTracks = timeline.tracks.filter(
    (t) => t.kind === "audio_bgm" || t.kind === "audio_ambient" || t.kind === "audio_sfx",
  );
  const subtitleTracks = timeline.tracks.filter((t) => t.kind === "subtitle");
  const primarySubtitleTrackId = subtitleTracks[0]?.id ?? null;

  const totalClips = timeline.tracks.reduce((acc, t) => acc + t.clips.length, 0);
  const totalCues = subtitleTracks.reduce((acc, t) => acc + t.subtitleCues.length, 0);
  const isEmptyTimeline = totalClips === 0 && totalCues === 0;

  // --- 1. VIDEO & COMPOSITION CHECKS ---
  const durationSec = Math.max(0, timeline.totalDurationMs) / 1000;
  if (isEmptyTimeline || durationSec <= 0) {
    issues.push({
      id: "qc_duration_empty",
      code: "video_duration_out_of_range",
      category: "video",
      severity: "fail",
      timeMs: 0,
      title: "タイムラインの尺が 0 秒（空）です",
      detail: "クリップおよび字幕が配置されていません。",
      autoFix: null,
      manualReason: "タイムラインへ素材を配置してください",
    });
  } else if (durationSec < th.minDurationSec || durationSec > th.maxDurationSec) {
    issues.push({
      id: "qc_duration_bounds",
      code: "video_duration_out_of_range",
      category: "video",
      severity: "fail",
      timeMs: 0,
      endTimeMs: timeline.totalDurationMs,
      title:
        durationSec < th.minDurationSec
          ? `総尺が規定下限未満です（${durationSec.toFixed(1)}秒 < ${th.minDurationSec}秒）`
          : `総尺が規定上限を超えています（${durationSec.toFixed(1)}秒 > ${th.maxDurationSec}秒）`,
      detail: `${profile.shortLabel} の推奨尺は ${th.minDurationSec}〜${th.maxDurationSec} 秒です。`,
      autoFix: null,
      manualReason: "タイムライン尺または書き出し範囲を調整してください",
    });
  } else {
    passedCount += 1;
  }

  // Aspect ratio
  if (!isAspectMatching(canvasWidth, canvasHeight, th.expectedAspect)) {
    issues.push({
      id: "qc_aspect_mismatch",
      code: "video_aspect_mismatch",
      category: "video",
      severity: "fail",
      timeMs: 0,
      title: `アスペクト比不一致（${canvasWidth}×${canvasHeight} / 想定 ${th.expectedAspect}）`,
      detail: `${profile.shortLabel} は ${th.expectedAspect} 比率を要求します。`,
      autoFix: null,
      manualReason: "プロジェクト設定または出力解像度を変更してください",
    });
  } else if (!isEmptyTimeline) {
    passedCount += 1;
  }

  // Canvas minimum resolution
  let resolutionOk = true;
  if (canvasWidth < th.minWidth || canvasHeight < th.minHeight) {
    resolutionOk = false;
    issues.push({
      id: "qc_canvas_low_res",
      code: "video_low_res_upscale",
      category: "video",
      severity: "warn",
      timeMs: 0,
      title: `出力解像度が基準未満です（${canvasWidth}×${canvasHeight} < ${th.minWidth}×${th.minHeight}）`,
      detail: `${profile.shortLabel} の最小推奨解像度は ${th.minWidth}×${th.minHeight} px です。`,
      autoFix: null,
      manualReason: "プロジェクト解像度または書き出し解像度を見直してください",
    });
  }

  let hasAnyGapOrOverlap = false;
  let hasMissingMedia = false;
  let hasFpsMismatch = false;
  let hasClipUpscale = false;

  for (const track of videoTracks) {
    const sorted = [...track.clips].sort(
      (a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id),
    );
    // Head gap on main video track
    if (sorted.length > 0 && sorted[0].startMs > 0) {
      const first = sorted[0];
      const headGapMs = first.startMs;
      if (headGapMs > th.maxAllowedBlackGapMs || headGapMs <= Math.max(frameMs * 2, 250)) {
        hasAnyGapOrOverlap = true;
        issues.push({
          id: `qc_head_gap_${track.id}_${first.id}`,
          code: "video_black_gap",
          category: "video",
          severity: headGapMs > th.maxAllowedBlackGapMs ? "fail" : "warn",
          timeMs: 0,
          endTimeMs: headGapMs,
          title: `冒頭に黒隙間（${headGapMs}ms）があります`,
          detail: `${track.name} の先頭クリップ「${sanitizeQcText(first.name, 40)}」開始前に意図しない無画区間があります。`,
          trackId: track.id,
          trackName: track.name,
          clipId: first.id,
          clipName: first.name,
          autoFix: {
            kind: "shift_head_clip_to_zero",
            label: "先頭クリップを 0:00 へ詰める",
            trackId: track.id,
            clipId: first.id,
            targetStartMs: 0,
          },
          manualReason: null,
        });
      }
    }

    for (let i = 0; i < sorted.length; i += 1) {
      const clip = sorted[i];
      const asset = findMatchingAsset(clip, assets);
      const isCompound = Boolean(clip.compoundClipId);

      // Clip overlap / black gap with next clip
      if (i > 0) {
        const prev = sorted[i - 1];
        const prevEnd = prev.startMs + prev.durationMs;
        const deltaMs = clip.startMs - prevEnd;
        if (deltaMs < 0) {
          hasAnyGapOrOverlap = true;
          const overlapMs = -deltaMs;
          const targetDurationMs = Math.max(0, clip.startMs - prev.startMs);
          const canTrim = targetDurationMs >= DELIVERY_QC_MIN_TRIM_DURATION_MS;
          const hasTransition = Boolean(clip.transitionIn);
          issues.push({
            id: `qc_overlap_${track.id}_${prev.id}_${clip.id}`,
            code: "video_clip_overlap",
            category: "video",
            severity: hasTransition ? "warn" : "fail",
            timeMs: clip.startMs,
            endTimeMs: prevEnd,
            title: `映像クリップが ${overlapMs}ms 重なっています`,
            detail: `${track.name} 上で「${sanitizeQcText(prev.name, 32)}」と「${sanitizeQcText(clip.name, 32)}」が重複しています。`,
            trackId: track.id,
            trackName: track.name,
            clipId: prev.id,
            clipName: prev.name,
            autoFix: canTrim
              ? {
                  kind: "trim_clip_overlap",
                  label: `直前クリップを ${overlapMs}ms トリム`,
                  trackId: track.id,
                  clipId: prev.id,
                  targetDurationMs,
                }
              : null,
            manualReason: canTrim ? null : "トリム後が 100ms 未満となるため手動調整してください",
          });
        } else if (deltaMs > 0) {
          const isMicroGap = deltaMs <= Math.max(frameMs * 3, 250);
          if (deltaMs > th.maxAllowedBlackGapMs || isMicroGap) {
            hasAnyGapOrOverlap = true;
            const targetDurationMs = prev.durationMs + deltaMs;
            const prevAsset = findMatchingAsset(prev, assets);
            const assetMaxMs =
              prevAsset &&
              typeof prevAsset.durationMs === "number" &&
              Number.isFinite(prevAsset.durationMs) &&
              prevAsset.durationMs > 0
                ? prevAsset.durationMs
                : null;
            const exceedsSource =
              assetMaxMs !== null ? prev.sourceInMs + targetDurationMs > assetMaxMs + 1 : false;
            issues.push({
              id: `qc_gap_${track.id}_${prev.id}_${clip.id}`,
              code: "video_black_gap",
              category: "video",
              severity: deltaMs > th.maxAllowedBlackGapMs ? "fail" : "warn",
              timeMs: prevEnd,
              endTimeMs: clip.startMs,
              title: `極短黒隙間・黒フラッシュ（${deltaMs}ms）を検出`,
              detail: `${track.name} の ${formatMsShort(prevEnd)} 〜 ${formatMsShort(clip.startMs)} に映像のない隙間があります。`,
              trackId: track.id,
              trackName: track.name,
              clipId: prev.id,
              clipName: prev.name,
              autoFix: !exceedsSource
                ? {
                    kind: "extend_prev_clip_gap",
                    label: `直前クリップを ${deltaMs}ms 延長して埋める`,
                    trackId: track.id,
                    clipId: prev.id,
                    targetDurationMs,
                  }
                : null,
              manualReason: exceedsSource
                ? "素材尺上限を超えるため自動延長不可（手動で詰めてください）"
                : null,
            });
          }
        }
      }

      // Missing / offline / 0-byte media check (skip compound clips)
      if (!isCompound) {
        const srcTrimmed = clip.sourcePath.trim();
        const isPathFlaggedMissing =
          srcTrimmed === "" ||
          /(?:^|[/\\])(?:missing|offline)(?:[/\\._-]|$)/i.test(srcTrimmed) ||
          missingSet.has(clip.id) ||
          (asset ? missingSet.has(asset.id) : false);
        const isZeroByte =
          asset !== null && typeof asset.fileSizeBytes === "number" && asset.fileSizeBytes === 0;
        const isUnregisteredAbsPath =
          assets.length > 0 &&
          asset === null &&
          !/^data:/i.test(srcTrimmed) &&
          (srcTrimmed.startsWith("/") ||
            srcTrimmed.startsWith("\\\\") ||
            /^file:\/\//i.test(srcTrimmed) ||
            /^[A-Za-z]:[\\/]/.test(srcTrimmed));

        if (isPathFlaggedMissing || isZeroByte || isUnregisteredAbsPath) {
          hasMissingMedia = true;
          issues.push({
            id: `qc_missing_${track.id}_${clip.id}`,
            code: "video_missing_media",
            category: "video",
            severity: "fail",
            timeMs: clip.startMs,
            endTimeMs: clip.startMs + clip.durationMs,
            title: isZeroByte
              ? `0 バイトの破損素材: ${sanitizeQcText(clip.name, 40)}`
              : `リンク切れ・欠損素材: ${sanitizeQcText(clip.name, 40)}`,
            detail: `${track.name} の素材「${sanitizeQcText(clip.sourcePath || "未指定", 60)}」を参照できません。`,
            trackId: track.id,
            trackName: track.name,
            clipId: clip.id,
            clipName: clip.name,
            autoFix: null,
            manualReason: "メディアプールから素材を再リンクまたは差し替えてください",
          });
        }
      }

      // Upscale check
      const zoomPct = Math.round(((clip.transform.zoom ?? 1) || 1) * 100);
      const effAssetLowRes =
        asset &&
        typeof asset.width === "number" &&
        typeof asset.height === "number" &&
        asset.width > 0 &&
        asset.height > 0 &&
        (asset.width < th.minWidth || asset.height < th.minHeight);
      if (zoomPct > th.maxZoomPct || effAssetLowRes) {
        hasClipUpscale = true;
        issues.push({
          id: `qc_upscale_${track.id}_${clip.id}`,
          code: "video_low_res_upscale",
          category: "video",
          severity: zoomPct > th.maxZoomPct * 1.25 ? "fail" : "warn",
          timeMs: clip.startMs,
          endTimeMs: clip.startMs + clip.durationMs,
          title:
            zoomPct > th.maxZoomPct
              ? `過度拡大（${zoomPct}% > 上限 ${th.maxZoomPct}%）`
              : `低解像度素材（${asset?.width}×${asset?.height}）`,
          detail: `${track.name} の「${sanitizeQcText(clip.name, 40)}」で画質劣化の恐れがあります。`,
          trackId: track.id,
          trackName: track.name,
          clipId: clip.id,
          clipName: clip.name,
          autoFix: null,
          manualReason: "拡大率の調整または高解像度素材への差し替えを行ってください",
        });
      }

      // FPS mismatch check (rational FPS comparison, tolerance 0.01 fps, skip still images)
      if (th.requireMatchingFps && !isCompound && !isLikelyStillClip(clip, asset)) {
        const clipFps =
          resolveEffectiveFps(null, clip.sourceFpsNum, clip.sourceFpsDen) ??
          (asset && typeof asset.fps === "number" && Number.isFinite(asset.fps) && asset.fps > 0
            ? asset.fps
            : null);
        if (clipFps !== null && Math.abs(clipFps - timelineFps) > 0.01) {
          hasFpsMismatch = true;
          issues.push({
            id: `qc_fps_${track.id}_${clip.id}`,
            code: "video_fps_mismatch",
            category: "video",
            severity: "warn",
            timeMs: clip.startMs,
            endTimeMs: clip.startMs + clip.durationMs,
            title: `FPS 不一致（素材 ${clipFps.toFixed(3)} / タイムライン ${timelineFps.toFixed(3)} fps）`,
            detail: `${track.name} の「${sanitizeQcText(clip.name, 40)}」でカクつきや音ズレの恐れがあります。`,
            trackId: track.id,
            trackName: track.name,
            clipId: clip.id,
            clipName: clip.name,
            autoFix: null,
            manualReason: "プロジェクト FPS 統一または素材変換を検討してください",
          });
        }
      }
    }
  }
  if (!isEmptyTimeline && resolutionOk && !hasClipUpscale) passedCount += 1;
  if (!isEmptyTimeline && !hasAnyGapOrOverlap) passedCount += 1;
  if (!isEmptyTimeline && !hasMissingMedia) passedCount += 1;
  if (!isEmptyTimeline && !hasFpsMismatch) passedCount += 1;

  // --- 2. SUBTITLE CHECKS ---
  let hasSubIssues = false;
  for (const track of subtitleTracks) {
    const isPrimary = track.id === primarySubtitleTrackId;
    const cues = [...track.subtitleCues].sort(
      (a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id),
    );
    for (let i = 0; i < cues.length; i += 1) {
      const cue = cues[i];
      const durMs = Math.max(0, cue.endMs - cue.startMs);
      const lines = splitSubtitleLines(cue.text);
      const readingChars = countSubtitleReadingChars(lines);
      const cps = readingChars / Math.max(0.05, durMs / 1000);

      // CPS
      if (cps > th.maxCps) {
        hasSubIssues = true;
        issues.push({
          id: `qc_sub_cps_${track.id}_${cue.id}`,
          code: "subtitle_cps_exceeded",
          category: "subtitle",
          severity: cps > th.maxCps * 1.35 ? "fail" : "warn",
          timeMs: cue.startMs,
          endTimeMs: cue.endMs,
          title: `字幕読了速度超過（${cps.toFixed(1)} CPS > 上限 ${th.maxCps}）`,
          detail: `「${sanitizeQcText(cue.text, 30)}」（${readingChars}文字 / ${(durMs / 1000).toFixed(2)}秒）`,
          trackId: track.id,
          trackName: track.name,
          cueId: cue.id,
          autoFix: null,
          manualReason: "文面を短縮するか表示時間を延ばしてください",
        });
      }

      // Max lines
      if (lines.length > th.maxSubtitleLines) {
        hasSubIssues = true;
        issues.push({
          id: `qc_sub_lines_${track.id}_${cue.id}`,
          code: "subtitle_lines_exceeded",
          category: "subtitle",
          severity: "warn",
          timeMs: cue.startMs,
          endTimeMs: cue.endMs,
          title: `字幕行数超過（${lines.length}行 > 上限 ${th.maxSubtitleLines}行）`,
          detail: `「${sanitizeQcText(cue.text, 30)}」`,
          trackId: track.id,
          trackName: track.name,
          cueId: cue.id,
          autoFix: null,
          manualReason: "字幕を分割または改行数を減らしてください",
        });
      }

      // Max chars per line
      const longestLine = Math.max(0, ...lines.map((l) => countUnicodeChars(l)));
      if (longestLine > th.maxCharsPerLine) {
        hasSubIssues = true;
        issues.push({
          id: `qc_sub_len_${track.id}_${cue.id}`,
          code: "subtitle_line_length_exceeded",
          category: "subtitle",
          severity: "warn",
          timeMs: cue.startMs,
          endTimeMs: cue.endMs,
          title: `1行文字数超過（${longestLine}文字 > 上限 ${th.maxCharsPerLine}文字）`,
          detail: `「${sanitizeQcText(cue.text, 30)}」`,
          trackId: track.id,
          trackName: track.name,
          cueId: cue.id,
          autoFix: null,
          manualReason: "改行を入れるか文面を簡潔にしてください",
        });
      }

      // Duration bounds (too short OR too long)
      if (durMs < th.minSubtitleMs || durMs > th.maxSubtitleMs) {
        hasSubIssues = true;
        const tooShort = durMs < th.minSubtitleMs;
        issues.push({
          id: `qc_sub_dur_${track.id}_${cue.id}`,
          code: "subtitle_duration_bounds",
          category: "subtitle",
          severity: "warn",
          timeMs: cue.startMs,
          endTimeMs: cue.endMs,
          title: tooShort
            ? `字幕表示が短すぎます（${durMs}ms < 下限 ${th.minSubtitleMs}ms）`
            : `字幕表示が長すぎます（${(durMs / 1000).toFixed(1)}秒 > 上限 ${(th.maxSubtitleMs / 1000).toFixed(1)}秒）`,
          detail: `「${sanitizeQcText(cue.text, 30)}」`,
          trackId: track.id,
          trackName: track.name,
          cueId: cue.id,
          autoFix: null,
          manualReason: tooShort
            ? "表示時間を延ばすか前後と結合してください"
            : "字幕を 2 つに分割してください",
        });
      }

      // Overlap with next cue
      if (i > 0) {
        const prev = cues[i - 1];
        if (prev.endMs > cue.startMs) {
          hasSubIssues = true;
          const overlapMs = prev.endMs - cue.startMs;
          const targetEndMs = cue.startMs;
          const remainingDur = targetEndMs - prev.startMs;
          const canTrim = isPrimary && remainingDur >= DELIVERY_QC_MIN_TRIM_DURATION_MS;
          issues.push({
            id: `qc_sub_ov_${track.id}_${prev.id}_${cue.id}`,
            code: "subtitle_overlap",
            category: "subtitle",
            severity: "fail",
            timeMs: cue.startMs,
            endTimeMs: prev.endMs,
            title: `字幕が ${overlapMs}ms 時間重複しています`,
            detail: `「${sanitizeQcText(prev.text, 18)}」と「${sanitizeQcText(cue.text, 18)}」が重なっています。`,
            trackId: track.id,
            trackName: track.name,
            cueId: prev.id,
            autoFix: canTrim
              ? {
                  kind: "trim_subtitle_overlap",
                  label: `先行字幕の終了を ${formatMsShort(targetEndMs)} へトリム`,
                  trackId: track.id,
                  cueId: prev.id,
                  isPrimarySubtitleTrack: isPrimary,
                  targetEndMs,
                }
              : null,
            manualReason: !isPrimary
              ? "先頭字幕トラック以外は手動確認してください"
              : remainingDur < DELIVERY_QC_MIN_TRIM_DURATION_MS
                ? "トリム後に 100ms 未満となるため手動調整してください"
                : null,
          });
        }
      }

      // Safe zone check
      const box = computeSubtitleBoxPct(cue, lines, canvasWidth, canvasHeight);
      const breachedEdges: string[] = [];
      if (box.topPct < th.safeMarginTopPct) breachedEdges.push("上");
      if (box.bottomPct < th.safeMarginBottomPct) breachedEdges.push("下");
      if (box.leftPct < th.safeMarginLeftPct) breachedEdges.push("左");
      if (box.rightPct < th.safeMarginRightPct) breachedEdges.push("右");
      if (breachedEdges.length > 0) {
        hasSubIssues = true;
        // Compute safe offset adjustment in normalized ratio (-0.5..0.5)
        let nextOffsetY =
          typeof cue.style.offsetY === "number" && Math.abs(cue.style.offsetY) <= 2
            ? cue.style.offsetY
            : (cue.style.offsetY ?? 0) / Math.max(1, canvasHeight);
        let nextOffsetX =
          typeof cue.style.offsetX === "number" && Math.abs(cue.style.offsetX) <= 2
            ? cue.style.offsetX
            : (cue.style.offsetX ?? 0) / Math.max(1, canvasWidth);
        if (box.bottomPct < th.safeMarginBottomPct) {
          nextOffsetY -= (th.safeMarginBottomPct - box.bottomPct + 1) / 100;
        }
        if (box.topPct < th.safeMarginTopPct) {
          nextOffsetY += (th.safeMarginTopPct - box.topPct + 1) / 100;
        }
        if (box.rightPct < th.safeMarginRightPct) {
          nextOffsetX -= (th.safeMarginRightPct - box.rightPct + 1) / 100;
        }
        if (box.leftPct < th.safeMarginLeftPct) {
          nextOffsetX += (th.safeMarginLeftPct - box.leftPct + 1) / 100;
        }
        nextOffsetX = Math.max(-0.45, Math.min(0.45, Math.round(nextOffsetX * 1000) / 1000));
        nextOffsetY = Math.max(-0.45, Math.min(0.45, Math.round(nextOffsetY * 1000) / 1000));
        issues.push({
          id: `qc_sub_safe_${track.id}_${cue.id}`,
          code: "subtitle_safe_zone",
          category: "subtitle",
          severity: th.expectedAspect === "9:16" ? "fail" : "warn",
          timeMs: cue.startMs,
          endTimeMs: cue.endMs,
          title: `字幕が安全域（${breachedEdges.join("・")}）へはみ出しています`,
          detail: `UI 被りリスク（「${sanitizeQcText(cue.text, 22)}」）。推奨余白 上${th.safeMarginTopPct}%/下${th.safeMarginBottomPct}%/左${th.safeMarginLeftPct}%/右${th.safeMarginRightPct}%。`,
          trackId: track.id,
          trackName: track.name,
          cueId: cue.id,
          autoFix: isPrimary
            ? {
                kind: "shift_subtitle_safe_zone",
                label: "安全域内側へ位置補正",
                trackId: track.id,
                cueId: cue.id,
                isPrimarySubtitleTrack: true,
                targetOffsetX: nextOffsetX,
                targetOffsetY: nextOffsetY,
              }
            : null,
          manualReason: isPrimary ? null : "先頭字幕トラック以外は手動確認してください",
        });
      }
    }
  }
  if (!isEmptyTimeline && !hasSubIssues) passedCount += 1;

  // --- 3. AUDIO & MIX CHECKS ---
  const hasSoloTrack = timeline.tracks.some((t) => t.kind !== "subtitle" && t.solo);
  const duckingTriggerIds = new Set(timeline.duckingRules.map((r) => r.triggerTrackId));
  const narrationRanges: Array<{ startMs: number; endMs: number; trackName: string }> = [];
  let audibleClipCount = 0;
  let hasClipping = false;
  let hasMissingFade = false;
  let hasNarrationOverlap = false;

  for (const track of [...videoTracks, ...audioTracks]) {
    const audible = isTrackAudible(track, timeline, hasSoloTrack);
    const trackGainDb = track.gainDb ?? track.volumeDb ?? 0;
    const isNarration = audible && isNarrationTrack(track, duckingTriggerIds);
    const sorted = [...track.clips].sort(
      (a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id),
    );

    for (let i = 0; i < sorted.length; i += 1) {
      const clip = sorted[i];
      if (track.kind === "video" && isLikelyStillClip(clip, findMatchingAsset(clip, assets))) {
        continue;
      }
      const clipEnd = clip.startMs + clip.durationMs;
      const clipGainDb = clip.audioGainDb ?? clip.volumeDb ?? 0;
      const effectiveGainDb = clipGainDb + trackGainDb;
      const isClipAudible = audible && !clip.muted && effectiveGainDb > -60;

      if (isClipAudible) {
        audibleClipCount += 1;
        if (isNarration) {
          narrationRanges.push({ startMs: clip.startMs, endMs: clipEnd, trackName: track.name });
        }

        // Clipping / over-gain risk (clip alone OR track+clip sum)
        if (clipGainDb > th.maxAudioGainDb || effectiveGainDb > th.maxAudioGainDb) {
          hasClipping = true;
          const clampedTargetGainDb = Math.min(
            0,
            th.maxAudioGainDb,
            Math.round((th.maxAudioGainDb - Math.max(0, trackGainDb)) * 10) / 10,
          );
          issues.push({
            id: `qc_clip_gain_${track.id}_${clip.id}`,
            code: "audio_clipping_risk",
            category: "audio",
            severity: "fail",
            timeMs: clip.startMs,
            endTimeMs: clipEnd,
            title: `音割れ恐れ（実効 ${effectiveGainDb.toFixed(1)} dB > 上限 ${th.maxAudioGainDb} dB）`,
            detail: `${track.name} の「${sanitizeQcText(clip.name, 36)}」（クリップ ${clipGainDb.toFixed(1)} dB / トラック ${trackGainDb.toFixed(1)} dB）`,
            trackId: track.id,
            trackName: track.name,
            clipId: clip.id,
            clipName: clip.name,
            autoFix: {
              kind: "clamp_clip_gain",
              label: `ゲインを ${clampedTargetGainDb.toFixed(1)} dB へ安全クランプ`,
              trackId: track.id,
              clipId: clip.id,
              targetGainDb: clampedTargetGainDb,
            },
            manualReason: null,
          });
        }

        // Pop noise risk: missing micro-fade on short or cut/gap boundaries
        const prev = i > 0 ? sorted[i - 1] : null;
        const next = i + 1 < sorted.length ? sorted[i + 1] : null;
        const hasCutBoundary = prev !== null || next !== null;
        const fadeIn = clip.fadeInMs ?? 0;
        const fadeOut = clip.fadeOutMs ?? 0;
        const maxFade = Math.floor(clip.durationMs / 4);
        const microFade = Math.min(DELIVERY_QC_MICRO_FADE_MS, Math.max(0, maxFade));
        if (
          microFade > 0 &&
          (clip.durationMs < 2000 || hasCutBoundary) &&
          (fadeIn <= 0 || fadeOut <= 0)
        ) {
          hasMissingFade = true;
          issues.push({
            id: `qc_fade_${track.id}_${clip.id}`,
            code: "audio_missing_fade",
            category: "audio",
            severity: "warn",
            timeMs: clip.startMs,
            endTimeMs: clipEnd,
            title: `カット境界のフェード未設定（ポップノイズ恐れ）`,
            detail: `${track.name} の「${sanitizeQcText(clip.name, 36)}」にフェードがありません（現在 In ${fadeIn}ms / Out ${fadeOut}ms）。`,
            trackId: track.id,
            trackName: track.name,
            clipId: clip.id,
            clipName: clip.name,
            autoFix: {
              kind: "add_micro_fade",
              label: `${microFade}ms マイクロフェードを追加`,
              trackId: track.id,
              clipId: clip.id,
              targetFadeInMs: Math.max(fadeIn, microFade),
              targetFadeOutMs: Math.max(fadeOut, microFade),
            },
            manualReason: null,
          });
        }
      }
    }
  }

  // Narration overlap with unmuted video clip camera audio
  if (th.checkNarrationOverlap && narrationRanges.length > 0) {
    for (const track of videoTracks) {
      if (!isTrackAudible(track, timeline, hasSoloTrack)) continue;
      for (const clip of track.clips) {
        if (clip.muted) continue;
        const asset = findMatchingAsset(clip, assets);
        if (isLikelyStillClip(clip, asset)) continue;
        const clipEnd = clip.startMs + clip.durationMs;
        const hit = narrationRanges.find((r) => r.startMs < clipEnd && r.endMs > clip.startMs);
        if (hit) {
          hasNarrationOverlap = true;
          issues.push({
            id: `qc_narration_ov_${track.id}_${clip.id}`,
            code: "audio_narration_overlap",
            category: "audio",
            severity: "fail",
            timeMs: Math.max(clip.startMs, hit.startMs),
            endTimeMs: Math.min(clipEnd, hit.endMs),
            title: `ナレーション裏で映像クリップの現場音が未消音です`,
            detail: `${track.name} の「${sanitizeQcText(clip.name, 32)}」が「${hit.trackName}」と重複して鳴っています。`,
            trackId: track.id,
            trackName: track.name,
            clipId: clip.id,
            clipName: clip.name,
            autoFix: {
              kind: "mute_video_clip",
              label: "映像クリップ音声を消音（映像は維持）",
              trackId: track.id,
              clipId: clip.id,
            },
            manualReason: null,
          });
        }
      }
    }
  }

  // Silent timeline check
  let audioSilent = false;
  if (th.warnSilence && !isEmptyTimeline && durationSec > 0 && audibleClipCount === 0) {
    audioSilent = true;
    issues.push({
      id: "qc_audio_silent",
      code: "audio_track_silent",
      category: "audio",
      severity: profile.id === "broadcast_arib" || profile.id === "web_ad_cm" ? "fail" : "warn",
      timeMs: 0,
      endTimeMs: timeline.totalDurationMs,
      title: "音声トラックが完全に無音です",
      detail:
        "有効な音声クリップまたは未消音の動画音声がありません（ミュート・ソロ・ミックス設定を確認してください）。",
      autoFix: null,
      manualReason: "音声トラックのミュート解除または音声素材の配置を確認してください",
    });
  }

  if (!isEmptyTimeline && !audioSilent) passedCount += 1;
  if (!isEmptyTimeline && !hasNarrationOverlap) passedCount += 1;
  if (!isEmptyTimeline && !hasClipping) passedCount += 1;
  if (!isEmptyTimeline && !hasMissingFade) passedCount += 1;

  // Deterministic ordering: fail -> warn, timeMs asc, category, id
  const severityRank: Record<QcSeverity, number> = { fail: 0, warn: 1 };
  const categoryRank: Record<QcCategory, number> = { video: 0, subtitle: 1, audio: 2 };
  issues.sort(
    (a, b) =>
      severityRank[a.severity] - severityRank[b.severity] ||
      a.timeMs - b.timeMs ||
      categoryRank[a.category] - categoryRank[b.category] ||
      a.id.localeCompare(b.id),
  );

  const blockerCount = issues.filter((i) => i.severity === "fail").length;
  const warningCount = issues.filter((i) => i.severity === "warn").length;
  const totalCheckCount = passedCount + blockerCount + warningCount;
  const passRatePct = isEmptyTimeline
    ? 0
    : Math.round((passedCount / Math.max(1, totalCheckCount)) * 100);
  const overallStatus: QcOverallStatus =
    blockerCount > 0 ? "fail" : warningCount > 0 ? "warn" : "pass";
  const autoFixableCount = issues.filter((i) => i.autoFix !== null).length;

  const summaryText =
    overallStatus === "pass"
      ? `合格（${passedCount}/${totalCheckCount} 通過・100%）`
      : overallStatus === "warn"
        ? `要確認（警告 ${warningCount} 件・合格率 ${passRatePct}%）`
        : `不合格（ブロッカー ${blockerCount} 件 / 警告 ${warningCount} 件・合格率 ${passRatePct}%）`;

  return {
    profileId: profile.id,
    profileName: profile.name,
    evaluatedAtIso,
    overallStatus,
    blockerCount,
    warningCount,
    passedCount,
    totalCheckCount,
    passRatePct,
    scorePct: passRatePct,
    autoFixableCount,
    isEmptyTimeline,
    issues,
    summaryText,
  };
}

const AUTO_FIX_ORDER: Record<QcAutoFixKind, number> = {
  trim_clip_overlap: 1,
  shift_head_clip_to_zero: 2,
  extend_prev_clip_gap: 3,
  mute_video_clip: 4,
  clamp_clip_gain: 5,
  add_micro_fade: 6,
  trim_subtitle_overlap: 7,
  shift_subtitle_safe_zone: 8,
};

export function orderBatchAutoFixPlans(issues: readonly DeliveryQcIssue[]): QcAutoFixPlan[] {
  const plans = issues.map((i) => i.autoFix).filter((f): f is QcAutoFixPlan => f !== null);
  plans.sort(
    (a, b) =>
      AUTO_FIX_ORDER[a.kind] - AUTO_FIX_ORDER[b.kind] ||
      (a.trackId ?? "").localeCompare(b.trackId ?? "") ||
      (a.clipId ?? a.cueId ?? "").localeCompare(b.clipId ?? b.cueId ?? ""),
  );
  return plans;
}

/**
 * CSV formula-injection defense:
 * - Prefixes leading '=', '+', '-', '@', '\t', '\r' (including after leading whitespace/newlines)
 *   with a single quote.
 * - Preserves pure numeric values (e.g. "-1", "-14", "100") unmodified.
 */
export function escapeQcCsvCell(value: unknown): string {
  const raw =
    value === null || value === undefined ? "" : stripAbsolutePathsAndIds(String(value), true);
  let text = raw;
  const trimmedStart = text.replace(/^[\s\u3000\r\n]+/, "");
  if (!PURE_NUMBER_RE.test(trimmedStart) && /^[=+\-@\t\r]/.test(trimmedStart)) {
    text = `'${text}`;
  } else if (/^[\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function escapeMdCell(value: unknown): string {
  return sanitizeQcText(String(value ?? ""), 240, true).replace(/\|/g, "\\|");
}

export function exportDeliveryQcReportJson(projectTitle: string, report: DeliveryQcReport): string {
  return JSON.stringify(
    {
      schema: DELIVERY_QC_REPORT_SCHEMA,
      projectTitle: sanitizeQcText(projectTitle, 120, true),
      profileName: sanitizeQcText(report.profileName, 120, true),
      evaluatedAt: report.evaluatedAtIso,
      overallStatus: report.overallStatus,
      blockerCount: report.blockerCount,
      warningCount: report.warningCount,
      passedCount: report.passedCount,
      passRatePct: report.passRatePct,
      issues: report.issues.map((issue) => ({
        category: issue.category,
        severity: issue.severity,
        timecode: formatMsShort(issue.timeMs),
        title: sanitizeQcText(issue.title, 160, true),
        detail: sanitizeQcText(issue.detail, 240, true),
        fixable: issue.autoFix !== null,
        manualReason: issue.manualReason ? sanitizeQcText(issue.manualReason, 160, true) : null,
      })),
    },
    null,
    2,
  );
}

export function exportDeliveryQcReportMarkdown(
  projectTitle: string,
  report: DeliveryQcReport,
): string {
  const safeTitle = sanitizeQcText(projectTitle, 120, true) || "無題プロジェクト";
  const statusJa =
    report.overallStatus === "pass"
      ? "合格"
      : report.overallStatus === "warn"
        ? "要確認"
        : "不合格";
  const lines = [
    `# 納品前 QC 検査レポート: ${safeTitle}`,
    "",
    `- 検査基準: ${escapeMdCell(report.profileName)}`,
    `- 検査日時: ${escapeMdCell(report.evaluatedAtIso)}`,
    `- 総合判定: **${statusJa}**（合格率 ${report.passRatePct}%）`,
    `- ブロッカー: ${report.blockerCount} 件 / 警告: ${report.warningCount} 件 / 通過: ${report.passedCount} 件`,
    "",
  ];
  if (report.issues.length === 0) {
    lines.push("検出された不備はありません。");
  } else {
    lines.push("| 重要度 | 分野 | 位置 | 内容 | 詳細 | 対応 |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const issue of report.issues) {
      lines.push(
        `| ${issue.severity === "fail" ? "不合格" : "警告"} | ${issue.category} | ${formatMsShort(issue.timeMs)} | ${escapeMdCell(issue.title)} | ${escapeMdCell(issue.detail)} | ${issue.autoFix ? "自動修正可" : escapeMdCell(issue.manualReason ?? "手動確認")} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportDeliveryQcReportCsv(projectTitle: string, report: DeliveryQcReport): string {
  const rows = [
    [
      "プロジェクト",
      "基準名",
      "総合判定",
      "合格率",
      "重要度",
      "分野",
      "時刻",
      "内容",
      "詳細",
      "対応",
    ].map(escapeQcCsvCell),
  ];
  if (report.issues.length === 0) {
    rows.push(
      [
        sanitizeQcText(projectTitle, 120, true),
        sanitizeQcText(report.profileName, 120, true),
        report.overallStatus,
        report.passRatePct,
        "pass",
        "-",
        "00:00.000",
        "不備なし",
        "",
        "",
      ].map(escapeQcCsvCell),
    );
  } else {
    for (const issue of report.issues) {
      rows.push(
        [
          sanitizeQcText(projectTitle, 120, true),
          sanitizeQcText(report.profileName, 120, true),
          report.overallStatus,
          report.passRatePct,
          issue.severity,
          issue.category,
          formatMsShort(issue.timeMs),
          sanitizeQcText(issue.title, 160, true),
          sanitizeQcText(issue.detail, 240, true),
          issue.autoFix
            ? "自動修正可"
            : sanitizeQcText(issue.manualReason ?? "手動確認", 160, true),
        ].map(escapeQcCsvCell),
      );
    }
  }
  return `${DELIVERY_QC_CSV_BOM}${rows.map((r) => r.join(",")).join("\r\n")}`;
}

export function exportDeliveryQcProfilePackJson(
  customProfiles: readonly DeliveryQcProfile[],
  nowIso = new Date().toISOString(),
): { ok: true; json: string } | { ok: false; error: string } {
  if (customProfiles.length === 0) {
    return { ok: false, error: "書き出す独自基準がありません。先に独自基準を作成してください。" };
  }
  const payload = {
    schema: DELIVERY_QC_PROFILE_PACK_SCHEMA,
    version: DELIVERY_QC_PROFILE_PACK_VERSION,
    exportedAt: nowIso,
    profiles: customProfiles.map((p) => ({
      name: sanitizeQcText(p.name, 80, true),
      shortLabel: sanitizeQcText(p.shortLabel, 24, true),
      description: sanitizeQcText(p.description, 200, true),
      favorite: Boolean(p.favorite),
      thresholds: { ...p.thresholds },
    })),
  };
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

export interface ImportQcProfilesResult {
  readonly ok: boolean;
  readonly message: string;
  readonly nextProfiles: readonly DeliveryQcProfile[];
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
}

let importSeq = 0;

function makeCustomProfileId(): string {
  importSeq += 1;
  return `qc_prof_${Date.now().toString(36)}_${importSeq}`;
}

function makeUniqueProfileName(baseName: string, taken: ReadonlySet<string>): string {
  for (let n = 2; n < 10_000; n += 1) {
    const candidate = `${baseName} (${n})`.slice(0, 80);
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${baseName.slice(0, 68)}_${Date.now().toString(36)}`;
}

/**
 * Atomic JSON pack importer:
 * - Pre-validates raw JSON text BEFORE JSON.parse (1 MiB, depth 16, nodes 10,000,
 *   duplicate keys, control chars in keys, \uXXXX-escaped prototype pollution keys).
 * - Validates EVERY profile strictly BEFORE modifying any existing profile.
 * - Rejects entire pack atomically on any schema violation, built-in overwrite collision,
 *   or exceeding the 64 custom profile ceiling (including rename results).
 */
export function importDeliveryQcProfilePackJson(
  existingProfiles: readonly DeliveryQcProfile[],
  rawText: string,
  policy: QcDuplicatePolicy,
): ImportQcProfilesResult {
  const safePolicy: QcDuplicatePolicy = VALID_DUPLICATE_POLICIES.has(policy) ? policy : "skip";
  const fail = (message: string): ImportQcProfilesResult => ({
    ok: false,
    message,
    nextProfiles: existingProfiles,
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
  });

  const safety = prevalidateJsonSafety(rawText);
  if (!safety.ok) return fail(safety.error);

  let parsed: unknown;
  try {
    parsed = JSON.parse(safety.cleanText);
  } catch {
    return fail("JSON の解析に失敗しました");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("共有パックの形式が正しくありません");
  }
  const root = parsed as Record<string, unknown>;
  if (root.schema !== DELIVERY_QC_PROFILE_PACK_SCHEMA) {
    return fail("未対応の共有パック形式です");
  }
  if (root.version !== DELIVERY_QC_PROFILE_PACK_VERSION) {
    return fail("未対応の共有パックバージョンです");
  }
  if (!Array.isArray(root.profiles) || root.profiles.length === 0) {
    return fail("共有パック内に基準が含まれていません");
  }
  if (root.profiles.length > DELIVERY_QC_MAX_CUSTOM_PROFILES) {
    return fail(`1 回に取り込める基準数は上限 ${DELIVERY_QC_MAX_CUSTOM_PROFILES} 件です`);
  }

  // Phase 1: atomic validation of every entry before mutating anything
  const validated: Array<{
    name: string;
    shortLabel: string;
    description: string;
    favorite: boolean;
    thresholds: DeliveryQcThresholds;
  }> = [];

  for (let idx = 0; idx < root.profiles.length; idx += 1) {
    const item = root.profiles[idx];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return fail(`${idx + 1} 件目の基準データの形式が不正です`);
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== "string" || hasControlChar(rec.name)) {
      return fail(`${idx + 1} 件目の基準名が不正です`);
    }
    const name = sanitizeQcText(rec.name, 80, true);
    if (!name) {
      return fail(`${idx + 1} 件目の基準名が空です`);
    }
    if (safePolicy === "overwrite" && isBuiltInQcPresetName(name)) {
      return fail(`既定基準「${name}」は上書きできません`);
    }
    const shortLabelRaw = typeof rec.shortLabel === "string" ? rec.shortLabel : name;
    if (hasControlChar(shortLabelRaw)) {
      return fail(`${idx + 1} 件目の短縮ラベルに制御文字が含まれています`);
    }
    const descriptionRaw = typeof rec.description === "string" ? rec.description : "";
    if (hasControlChar(descriptionRaw)) {
      return fail(`${idx + 1} 件目の説明に制御文字が含まれています`);
    }
    const thRes = sanitizeThresholdsStrict(rec.thresholds);
    if (!thRes.ok) {
      return fail(`${idx + 1} 件目の基準（${name}）: ${thRes.error}`);
    }
    validated.push({
      name,
      shortLabel: sanitizeQcText(shortLabelRaw, 24, true) || name.slice(0, 24),
      description: sanitizeQcText(descriptionRaw, 200, true),
      favorite: Boolean(rec.favorite),
      thresholds: thRes.value,
    });
  }

  // Phase 2: simulate merge & enforce 64 ceiling atomically
  const next = existingProfiles.map(cloneQcProfile);
  const takenNames = new Set<string>([
    ...BUILTIN_NAME_SET,
    ...next.map((p) => p.name.toLowerCase()),
  ]);
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;

  for (const entry of validated) {
    const lowerName = entry.name.toLowerCase();
    const existingIdx = next.findIndex((p) => p.name.toLowerCase() === lowerName);
    const collidesBuiltIn = isBuiltInQcPresetName(entry.name);

    if (existingIdx >= 0 || collidesBuiltIn) {
      if (safePolicy === "skip") {
        skipped += 1;
        continue;
      }
      if (safePolicy === "overwrite" && existingIdx >= 0 && !collidesBuiltIn) {
        next[existingIdx] = {
          ...next[existingIdx],
          name: entry.name,
          shortLabel: entry.shortLabel,
          description: entry.description,
          favorite: entry.favorite,
          thresholds: { ...entry.thresholds },
        };
        overwritten += 1;
        continue;
      }
      if (safePolicy === "rename") {
        const renamedName = makeUniqueProfileName(entry.name, takenNames);
        next.push({
          id: makeCustomProfileId(),
          name: renamedName,
          shortLabel: entry.shortLabel.slice(0, 24),
          description: entry.description,
          isBuiltIn: false,
          favorite: entry.favorite,
          thresholds: { ...entry.thresholds },
        });
        takenNames.add(renamedName.toLowerCase());
        renamed += 1;
        continue;
      }
      return fail(`既定基準「${entry.name}」と名前が衝突しました`);
    }

    next.push({
      id: makeCustomProfileId(),
      name: entry.name,
      shortLabel: entry.shortLabel,
      description: entry.description,
      isBuiltIn: false,
      favorite: entry.favorite,
      thresholds: { ...entry.thresholds },
    });
    takenNames.add(lowerName);
    added += 1;
  }

  if (next.length > DELIVERY_QC_MAX_CUSTOM_PROFILES) {
    return fail(
      `独自基準の上限（${DELIVERY_QC_MAX_CUSTOM_PROFILES} 件）を超えるため取り込みを中止しました（取込後 ${next.length} 件）`,
    );
  }

  return {
    ok: true,
    message: `基準パックを取り込みました（追加 ${added} / 上書き ${overwritten} / 別名 ${renamed} / スキップ ${skipped}）`,
    nextProfiles: next,
    added,
    overwritten,
    renamed,
    skipped,
  };
}
