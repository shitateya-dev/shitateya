/**
 * Pure Broadcast & Streaming Subtitle Timing QC Engine (Issue #1371).
 *
 * Standards:
 * - netflix_ja (4.0 CPS, 13 chars/line, 2 lines, 833..7000 ms, 2f gap, ±2f shot safety)
 * - netflix_en (20.0 CPS, 42 chars/line, 2 lines, 833..7000 ms, 2f gap, ±2f shot safety)
 * - broadcast_nhk_ja (4.0 CPS, 15 chars/line, 2 lines, 1000..6000 ms, 3f gap, ±3f shot safety)
 * - youtube_fast (7.0 ja / 25.0 en CPS, 20 chars/line, 2 lines, 600..8000 ms, 1f gap, ±2f shot safety)
 *
 * Zero DOM / IO / React dependencies. Fully deterministic.
 */

export type SubtitleQcProfileId = "netflix_ja" | "netflix_en" | "broadcast_nhk_ja" | "youtube_fast";

export type SubtitleQcLanguageMode = "ja" | "en";

export type SupportedFps = 23.976 | 24 | 25 | 29.97 | 30 | 60;

export type SubtitleQcSeverity = "pass" | "warn" | "fail";

export type SubtitleQcViolationKind =
  | "overlap"
  | "gap_too_short"
  | "duration_too_short"
  | "duration_too_long"
  | "cps_exceeded"
  | "line_overflow"
  | "shot_cross_unsafe";

export type SubtitleQcSampleId =
  | "ja_drama_clean"
  | "en_doc_clean"
  | "anime_fast_dialogue_warn"
  | "shot_cross_overlap_fail"
  | "broadcast_line_overflow_fail"
  | "bilingual_timing_stress";

export type SubtitleQcSvgTheme = "dark" | "light";

export interface SubtitleQcProfileSpec {
  readonly id: SubtitleQcProfileId;
  readonly label: string;
  readonly defaultLanguageMode: SubtitleQcLanguageMode;
  readonly maxCpsJa: number;
  readonly maxCpsEn: number;
  readonly maxCharsPerLine: number;
  readonly maxLines: number;
  readonly minDurationMs: number;
  readonly maxDurationMs: number;
  readonly minGapFrames: number;
  readonly defaultSnapFrames: number;
}

export interface SubtitleTimingCue {
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface SubtitleTimingQcConfig {
  readonly profileId: SubtitleQcProfileId;
  readonly languageMode: SubtitleQcLanguageMode;
  readonly fps: SupportedFps;
  readonly snapFrames: number;
  readonly cues: readonly SubtitleTimingCue[];
  readonly shotCutMs: readonly number[];
}

export interface SubtitleTimingViolation {
  readonly kind: SubtitleQcViolationKind;
  readonly severity: "warn" | "fail";
  readonly cueId: string;
  readonly relatedCueId?: string;
  readonly shotCutMs?: number;
  readonly actual: number;
  readonly threshold: number;
  readonly message: string;
}

export interface SubtitleCueQcMetrics {
  readonly cueId: string;
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly text: string;
  readonly lineCount: number;
  readonly maxLineChars: number;
  readonly effectiveChars: number;
  readonly cps: number;
  readonly gapPrevMs: number | null;
  readonly severity: SubtitleQcSeverity;
  readonly violations: readonly SubtitleTimingViolation[];
}

export interface SubtitleTimingQcReport {
  readonly profileId: SubtitleQcProfileId;
  readonly languageMode: SubtitleQcLanguageMode;
  readonly fps: SupportedFps;
  readonly snapFrames: number;
  readonly frameMs: number;
  readonly minGapMs: number;
  readonly shotSnapWindowMs: number;
  readonly maxCps: number;
  readonly maxCharsPerLine: number;
  readonly maxLines: number;
  readonly minDurationMs: number;
  readonly maxDurationMs: number;
  readonly totalDurationMs: number;
  readonly shotCutMs: readonly number[];
  readonly cueResults: readonly SubtitleCueQcMetrics[];
  readonly violations: readonly SubtitleTimingViolation[];
  readonly countsByKind: Readonly<Record<SubtitleQcViolationKind, number>>;
  readonly failCount: number;
  readonly warnCount: number;
  readonly passCueCount: number;
  readonly peakCps: number;
  readonly avgCps: number;
  readonly verdict: SubtitleQcSeverity;
}

export interface SubtitleCueRepairChange {
  readonly cueId: string;
  readonly prevStartMs: number;
  readonly prevEndMs: number;
  readonly nextStartMs: number;
  readonly nextEndMs: number;
  readonly deltaStartMs: number;
  readonly deltaEndMs: number;
  readonly reasons: readonly string[];
}

export interface SubtitleAutoRepairResult {
  readonly repairedCues: readonly SubtitleTimingCue[];
  readonly changes: readonly SubtitleCueRepairChange[];
  readonly changedCount: number;
  readonly passesExecuted: number;
  readonly unresolvableCount: number;
  readonly reportBefore: SubtitleTimingQcReport;
  readonly reportAfter: SubtitleTimingQcReport;
}

export interface SubtitleQcSamplePreset {
  readonly id: SubtitleQcSampleId;
  readonly label: string;
  readonly description: string;
  readonly config: SubtitleTimingQcConfig;
}

export interface SubtitleQcPackV1 {
  readonly format: "shitateya.subtitle-timing-qc";
  readonly schemaVersion: 1;
  readonly config: SubtitleTimingQcConfig;
}

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly forbidQuarantinedKey?: boolean;
}

export type ScanResult<T = unknown> =
  | { readonly ok: true; readonly value: T; readonly nodeCount?: number }
  | { readonly ok: false; readonly error: string };

export const SUBTITLE_QC_PACK_FORMAT = "shitateya.subtitle-timing-qc" as const;
export const SUBTITLE_QC_SCHEMA_VERSION = 1 as const;
export const SUBTITLE_QC_MAX_PACK_BYTES = 1_048_576; // 1 MiB
export const SUBTITLE_QC_MAX_PACK_NODES = 10_000;
export const SUBTITLE_QC_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB
export const SUBTITLE_QC_MAX_STORAGE_NODES = 100_000;
export const SUBTITLE_QC_MAX_JSON_DEPTH = 16;

export const SUPPORTED_FPS_LIST: readonly SupportedFps[] = [23.976, 24, 25, 29.97, 30, 60];
export const MAX_SNAP_FRAMES = 6;
export const MAX_CUES = 500;
export const MAX_SHOT_CUTS = 500;
export const MAX_TIMESTAMP_MS = 86_400_000; // 24h
export const MAX_CUE_TEXT_LENGTH = 2_000;
export const MAX_CUE_ID_LENGTH = 128;
export const MIN_REPAIRABLE_MS = 100;
const MAX_REPAIR_PASSES = 12;

export const POLLUTED_OBJECT_KEYS: readonly string[] = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
];
const POLLUTED_KEY_SET = new Set<string>(POLLUTED_OBJECT_KEYS);

const ALL_VIOLATION_KINDS: readonly SubtitleQcViolationKind[] = [
  "overlap",
  "gap_too_short",
  "duration_too_short",
  "duration_too_long",
  "cps_exceeded",
  "line_overflow",
  "shot_cross_unsafe",
];

export const SUBTITLE_QC_PROFILES: Readonly<Record<SubtitleQcProfileId, SubtitleQcProfileSpec>> = {
  netflix_ja: {
    id: "netflix_ja",
    label: "Netflix 日本語配信",
    defaultLanguageMode: "ja",
    maxCpsJa: 4.0,
    maxCpsEn: 4.0,
    maxCharsPerLine: 13,
    maxLines: 2,
    minDurationMs: 833,
    maxDurationMs: 7000,
    minGapFrames: 2,
    defaultSnapFrames: 2,
  },
  netflix_en: {
    id: "netflix_en",
    label: "Netflix 英語配信",
    defaultLanguageMode: "en",
    maxCpsJa: 20.0,
    maxCpsEn: 20.0,
    maxCharsPerLine: 42,
    maxLines: 2,
    minDurationMs: 833,
    maxDurationMs: 7000,
    minGapFrames: 2,
    defaultSnapFrames: 2,
  },
  broadcast_nhk_ja: {
    id: "broadcast_nhk_ja",
    label: "NHK / 国内放送標準",
    defaultLanguageMode: "ja",
    maxCpsJa: 4.0,
    maxCpsEn: 4.0,
    maxCharsPerLine: 15,
    maxLines: 2,
    minDurationMs: 1000,
    maxDurationMs: 6000,
    minGapFrames: 3,
    defaultSnapFrames: 3,
  },
  youtube_fast: {
    id: "youtube_fast",
    label: "YouTube 高速字幕",
    defaultLanguageMode: "ja",
    maxCpsJa: 7.0,
    maxCpsEn: 25.0,
    maxCharsPerLine: 20,
    maxLines: 2,
    minDurationMs: 600,
    maxDurationMs: 8000,
    minGapFrames: 1,
    defaultSnapFrames: 2,
  },
};

export const SUBTITLE_QC_PROFILE_LIST: readonly SubtitleQcProfileSpec[] = [
  SUBTITLE_QC_PROFILES.netflix_ja,
  SUBTITLE_QC_PROFILES.netflix_en,
  SUBTITLE_QC_PROFILES.broadcast_nhk_ja,
  SUBTITLE_QC_PROFILES.youtube_fast,
];

export const VIOLATION_LABEL_JA: Readonly<Record<SubtitleQcViolationKind, string>> = {
  overlap: "時刻重なり",
  gap_too_short: "間隔不足",
  duration_too_short: "最短表示不足",
  duration_too_long: "最長表示超過",
  cps_exceeded: "読字速度超過",
  line_overflow: "行長/行数超過",
  shot_cross_unsafe: "場面跨ぎ危険帯",
};

function normZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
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

export function isProfileId(value: unknown): value is SubtitleQcProfileId {
  return (
    value === "netflix_ja" ||
    value === "netflix_en" ||
    value === "broadcast_nhk_ja" ||
    value === "youtube_fast"
  );
}

export function isLanguageMode(value: unknown): value is SubtitleQcLanguageMode {
  return value === "ja" || value === "en";
}

export function isSupportedFps(value: unknown): value is SupportedFps {
  return typeof value === "number" && SUPPORTED_FPS_LIST.includes(value as SupportedFps);
}

export function resolveMaxCps(
  profile: SubtitleQcProfileSpec,
  languageMode: SubtitleQcLanguageMode,
): number {
  return languageMode === "en" ? profile.maxCpsEn : profile.maxCpsJa;
}

export function countGraphemes(text: string): number {
  if (text.length === 0) return 0;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    let count = 0;
    for (const _ of seg.segment(text)) count += 1;
    return count;
  }
  return Array.from(text).length;
}

export function normalizeShotCuts(shotCutMs: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const v of shotCutMs) {
    if (Number.isFinite(v) && v >= 0 && v <= MAX_TIMESTAMP_MS) {
      unique.add(normZero(Math.round(v)));
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

function compareCues(a: SubtitleTimingCue, b: SubtitleTimingCue): number {
  return a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id);
}

export function cloneSubtitleTimingCue(cue: SubtitleTimingCue): SubtitleTimingCue {
  return {
    id: cue.id,
    startMs: normZero(cue.startMs),
    endMs: normZero(cue.endMs),
    text: cue.text,
  };
}

export function cloneSubtitleTimingQcConfig(cfg: SubtitleTimingQcConfig): SubtitleTimingQcConfig {
  return {
    profileId: cfg.profileId,
    languageMode: cfg.languageMode,
    fps: cfg.fps,
    snapFrames: cfg.snapFrames,
    cues: cfg.cues.map(cloneSubtitleTimingCue),
    shotCutMs: cfg.shotCutMs.map((v) => normZero(v)),
  };
}

export function areConfigsEqual(a: SubtitleTimingQcConfig, b: SubtitleTimingQcConfig): boolean {
  if (
    a.profileId !== b.profileId ||
    a.languageMode !== b.languageMode ||
    a.fps !== b.fps ||
    a.snapFrames !== b.snapFrames ||
    a.cues.length !== b.cues.length ||
    a.shotCutMs.length !== b.shotCutMs.length
  ) {
    return false;
  }
  for (let i = 0; i < a.cues.length; i++) {
    const ca = a.cues[i];
    const cb = b.cues[i];
    if (
      ca.id !== cb.id ||
      ca.startMs !== cb.startMs ||
      ca.endMs !== cb.endMs ||
      ca.text !== cb.text
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.shotCutMs.length; i++) {
    if (a.shotCutMs[i] !== b.shotCutMs[i]) return false;
  }
  return true;
}

export function validateSubtitleTimingQcConfig(raw: unknown): ScanResult<SubtitleTimingQcConfig> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "設定オブジェクトの形式が不正です" };
  }
  const allowedKeys = new Set([
    "profileId",
    "languageMode",
    "fps",
    "snapFrames",
    "cues",
    "shotCutMs",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `未知の設定項目「${key}」が含まれています` };
    }
  }
  for (const req of allowedKeys) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, error: `必須項目「${req}」が不足しています` };
    }
  }
  if (!isProfileId(raw.profileId)) {
    return { ok: false, error: "配信規格プロファイルが不正です" };
  }
  if (!isLanguageMode(raw.languageMode)) {
    return { ok: false, error: "言語モードが不正です" };
  }
  if (!isSupportedFps(raw.fps)) {
    return { ok: false, error: "フレームレートが対応外です" };
  }
  if (
    typeof raw.snapFrames !== "number" ||
    !Number.isInteger(raw.snapFrames) ||
    raw.snapFrames < 0 ||
    raw.snapFrames > MAX_SNAP_FRAMES
  ) {
    return { ok: false, error: `吸着フレーム幅は 0〜${MAX_SNAP_FRAMES} の整数で指定してください` };
  }
  if (!Array.isArray(raw.cues) || raw.cues.length > MAX_CUES) {
    return { ok: false, error: `字幕キュー配列は 0〜${MAX_CUES} 件で指定してください` };
  }
  const cues: SubtitleTimingCue[] = [];
  const seenIds = new Set<string>();
  const cueAllowedKeys = new Set(["id", "startMs", "endMs", "text"]);
  for (let i = 0; i < raw.cues.length; i++) {
    const item = raw.cues[i];
    if (!isPlainRecord(item)) {
      return { ok: false, error: `字幕キュー #${i + 1} の形式が不正です` };
    }
    for (const k of Object.keys(item)) {
      if (!cueAllowedKeys.has(k)) {
        return { ok: false, error: `字幕キュー #${i + 1} に未知の項目「${k}」があります` };
      }
    }
    for (const req of cueAllowedKeys) {
      if (!Object.hasOwn(item, req)) {
        return { ok: false, error: `字幕キュー #${i + 1} に必須項目「${req}」がありません` };
      }
    }
    if (
      typeof item.id !== "string" ||
      item.id.trim().length === 0 ||
      item.id.length > MAX_CUE_ID_LENGTH
    ) {
      return { ok: false, error: `字幕キュー #${i + 1} の ID が不正です` };
    }
    if (seenIds.has(item.id)) {
      return { ok: false, error: `字幕キュー ID「${item.id}」が重複しています` };
    }
    seenIds.add(item.id);
    if (
      typeof item.startMs !== "number" ||
      !Number.isInteger(item.startMs) ||
      item.startMs < 0 ||
      item.startMs > MAX_TIMESTAMP_MS
    ) {
      return { ok: false, error: `字幕キュー「${item.id}」の開始時刻が範囲外です` };
    }
    if (
      typeof item.endMs !== "number" ||
      !Number.isInteger(item.endMs) ||
      item.endMs < 0 ||
      item.endMs > MAX_TIMESTAMP_MS
    ) {
      return { ok: false, error: `字幕キュー「${item.id}」の終了時刻が範囲外です` };
    }
    if (item.startMs >= item.endMs) {
      return {
        ok: false,
        error: `字幕キュー「${item.id}」の開始時刻は終了時刻より前にしてください`,
      };
    }
    if (typeof item.text !== "string" || item.text.length > MAX_CUE_TEXT_LENGTH) {
      return { ok: false, error: `字幕キュー「${item.id}」の本文が不正または長すぎます` };
    }
    cues.push({
      id: item.id,
      startMs: normZero(item.startMs),
      endMs: normZero(item.endMs),
      text: item.text,
    });
  }

  if (!Array.isArray(raw.shotCutMs) || raw.shotCutMs.length > MAX_SHOT_CUTS) {
    return { ok: false, error: `ショットカット配列は 0〜${MAX_SHOT_CUTS} 件で指定してください` };
  }
  const shotCutMs: number[] = [];
  for (let i = 0; i < raw.shotCutMs.length; i++) {
    const cut = raw.shotCutMs[i];
    if (typeof cut !== "number" || !Number.isInteger(cut) || cut < 0 || cut > MAX_TIMESTAMP_MS) {
      return { ok: false, error: `ショットカット #${i + 1} の時刻が範囲外です` };
    }
    shotCutMs.push(normZero(cut));
  }

  return {
    ok: true,
    value: {
      profileId: raw.profileId,
      languageMode: raw.languageMode,
      fps: raw.fps,
      snapFrames: raw.snapFrames,
      cues,
      shotCutMs,
    },
  };
}

// ---------------------------------------------------------------------------
// 6 Real-world Subtitle Sample Presets
// ---------------------------------------------------------------------------

export const SUBTITLE_QC_SAMPLES: readonly SubtitleQcSamplePreset[] = [
  {
    id: "ja_drama_clean",
    label: "日本語ドラマ合格見本",
    description: "Netflix 日本語基準（4.0 CPS・13 字・2 行）に完全適合する合格見本",
    config: {
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 23.976,
      snapFrames: 2,
      cues: [
        { id: "ja_d1", startMs: 1000, endMs: 4000, text: "今夜も冷え込みますね" },
        { id: "ja_d2", startMs: 4500, endMs: 8000, text: "温かいお茶を\n淹れましょうか" },
        { id: "ja_d3", startMs: 8600, endMs: 11600, text: "ありがとう\n助かります" },
        { id: "ja_d4", startMs: 12400, endMs: 15400, text: "明日も早いですね" },
      ],
      shotCutMs: [4250, 8300, 12000],
    },
  },
  {
    id: "en_doc_clean",
    label: "英語ドキュメンタリー合格見本",
    description: "Netflix 英語基準（20.0 CPS・42 字・2 行）に完全適合する合格見本",
    config: {
      profileId: "netflix_en",
      languageMode: "en",
      fps: 24,
      snapFrames: 2,
      cues: [
        {
          id: "en_d1",
          startMs: 1000,
          endMs: 4600,
          text: "The deep ocean hides vast ecosystems\nfar beneath the sunlit surface.",
        },
        {
          id: "en_d2",
          startMs: 5000,
          endMs: 8600,
          text: "Pressure rises with every single meter\nof descent into the trench.",
        },
        {
          id: "en_d3",
          startMs: 9000,
          endMs: 12000,
          text: "Yet life adapts with remarkable grace.",
        },
      ],
      shotCutMs: [4800, 8800],
    },
  },
  {
    id: "anime_fast_dialogue_warn",
    label: "早口アニメ台詞 CPS 警告見本",
    description: "時刻・ギャップは安全だが読字速度が 4.0〜5.0 CPS の警告帯に入る見本",
    config: {
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 24,
      snapFrames: 2,
      cues: [
        { id: "an_1", startMs: 1000, endMs: 4200, text: "待ってよ急いで\n行かないと遅れる" }, // 15 chars / 3.2s = 4.69 CPS (warn)
        { id: "an_2", startMs: 4600, endMs: 7100, text: "わかった今すぐ向かう" }, // 10 chars / 2.5s = 4.00 CPS (pass)
        { id: "an_3", startMs: 7500, endMs: 9700, text: "走れば間に合うよ" }, // 8 chars / 2.2s = 3.64 CPS (pass)
      ],
      shotCutMs: [4400, 7300],
    },
  },
  {
    id: "shot_cross_overlap_fail",
    label: "時刻重なり＋ショット跨ぎ＋ギャップ不足",
    description: "複合タイミング違反を含む見本。自動整列後に重なり/ギャップ/跨ぎ 0 件へ収束",
    config: {
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 24,
      snapFrames: 2,
      cues: [
        { id: "ov_1", startMs: 1000, endMs: 3200, text: "もう時間がないよ" },
        { id: "ov_2", startMs: 2950, endMs: 5040, text: "次の駅で降りよう" }, // overlaps ov_1 + endMs 40ms from cut 5000
        { id: "ov_3", startMs: 5060, endMs: 7500, text: "改札はすぐそこだ" }, // gap_too_short from ov_2 + startMs 60ms from cut 5000
        { id: "ov_4", startMs: 7530, endMs: 9950, text: "急いで切符を買おう" }, // gap_too_short from ov_3 + endMs 50ms from cut 10000
      ],
      shotCutMs: [5000, 10000],
    },
  },
  {
    id: "broadcast_line_overflow_fail",
    label: "3 行・行長超過・瞬間表示テスト",
    description: "NHK 放送標準に対する行数・文字数・最短表示時間の違反検出見本",
    config: {
      profileId: "broadcast_nhk_ja",
      languageMode: "ja",
      fps: 29.97,
      snapFrames: 3,
      cues: [
        {
          id: "nhk_1",
          startMs: 1000,
          endMs: 3500,
          text: "一行目が十六文字を超える長いセリフ\n二行目の文章です\n三行目が入っています",
        },
        { id: "nhk_2", startMs: 4000, endMs: 4450, text: "短すぎ" },
        { id: "nhk_3", startMs: 5000, endMs: 7600, text: "正常な長さの字幕" },
      ],
      shotCutMs: [3800, 4800],
    },
  },
  {
    id: "bilingual_timing_stress",
    label: "高密度 29.97fps タイムコード境界テスト",
    description: "29.97fps 境界での高密度連続キューと近接カットのストレステスト",
    config: {
      profileId: "youtube_fast",
      languageMode: "ja",
      fps: 29.97,
      snapFrames: 2,
      cues: [
        { id: "bi_1", startMs: 33, endMs: 1001, text: "開始テスト" },
        { id: "bi_2", startMs: 1034, endMs: 2002, text: "次へ進むよ" },
        { id: "bi_3", startMs: 2010, endMs: 2980, text: "カット直前です" },
        { id: "bi_4", startMs: 3000, endMs: 4500, text: "切替直後の台詞" },
        { id: "bi_5", startMs: 4520, endMs: 5600, text: "高密度連続配置" },
        { id: "bi_6", startMs: 5650, endMs: 6800, text: "最終確認字幕" },
      ],
      shotCutMs: [1001, 3000, 4500],
    },
  },
];

export function getSubtitleQcSample(id: SubtitleQcSampleId): SubtitleQcSamplePreset {
  return SUBTITLE_QC_SAMPLES.find((s) => s.id === id) ?? SUBTITLE_QC_SAMPLES[0];
}

export function createDefaultSubtitleTimingQcConfig(): SubtitleTimingQcConfig {
  return cloneSubtitleTimingQcConfig(SUBTITLE_QC_SAMPLES[0].config);
}

// ---------------------------------------------------------------------------
// QC Evaluation (7 violation types, non-adjacent overlap aware)
// ---------------------------------------------------------------------------

function createEmptyCounts(): Record<SubtitleQcViolationKind, number> {
  return {
    overlap: 0,
    gap_too_short: 0,
    duration_too_short: 0,
    duration_too_long: 0,
    cps_exceeded: 0,
    line_overflow: 0,
    shot_cross_unsafe: 0,
  };
}

function formatCpsForMsg(cps: number): string {
  return Number.isFinite(cps) ? `${cps.toFixed(2)}` : "—";
}

export function evaluateSubtitleTimingQc(config: SubtitleTimingQcConfig): SubtitleTimingQcReport {
  const valid = validateSubtitleTimingQcConfig(config);
  if (!valid.ok) {
    throw new Error(valid.error);
  }
  const cfg = valid.value;
  const profile = SUBTITLE_QC_PROFILES[cfg.profileId];
  const frameMs = 1000 / cfg.fps;
  const minGapMs = Math.ceil(profile.minGapFrames * frameMs);
  const shotSnapWindowMs = cfg.snapFrames === 0 ? 0 : Math.round(cfg.snapFrames * frameMs);
  const maxCps = resolveMaxCps(profile, cfg.languageMode);

  const sortedCues = cfg.cues.map(cloneSubtitleTimingCue).sort(compareCues);
  const cuts = normalizeShotCuts(cfg.shotCutMs);

  const allViolations: SubtitleTimingViolation[] = [];
  const counts = createEmptyCounts();
  const cueResults: SubtitleCueQcMetrics[] = [];

  let activeMaxEndMs = -1;
  let activeMaxCueId = "";
  let totalDurationMs = 0;
  let totalCpsSum = 0;
  let finiteCpsCount = 0;
  let peakCps = 0;
  let passCueCount = 0;

  for (let i = 0; i < sortedCues.length; i++) {
    const cue = sortedCues[i];
    const durationMs = cue.endMs - cue.startMs;
    if (cue.endMs > totalDurationMs) totalDurationMs = cue.endMs;

    const lines = cue.text.split(/\r?\n/);
    const lineCount = lines.length;
    let maxLineChars = 0;
    let effectiveChars = 0;
    for (const line of lines) {
      const n = countGraphemes(line.trim());
      if (n > maxLineChars) maxLineChars = n;
      effectiveChars += n;
    }

    const cps = durationMs > 0 ? normZero(effectiveChars / (durationMs / 1000)) : Infinity;
    if (Number.isFinite(cps)) {
      totalCpsSum += cps;
      finiteCpsCount += 1;
      if (cps > peakCps) peakCps = cps;
    } else {
      peakCps = Infinity;
    }

    const cueViolations: SubtitleTimingViolation[] = [];
    const addViolation = (v: SubtitleTimingViolation) => {
      cueViolations.push(v);
      allViolations.push(v);
      counts[v.kind] += 1;
    };

    const prevCue = i > 0 ? sortedCues[i - 1] : null;
    const gapPrevMs = prevCue ? normZero(cue.startMs - prevCue.endMs) : null;

    // 1. overlap (checks non-adjacent preceding cues via activeMaxEndMs + all overlapping earlier cues)
    if (i > 0 && activeMaxEndMs > cue.startMs) {
      const overlapMs = activeMaxEndMs - cue.startMs;
      addViolation({
        kind: "overlap",
        severity: "fail",
        cueId: cue.id,
        relatedCueId: activeMaxCueId,
        actual: normZero(overlapMs),
        threshold: 0,
        message: `先行キュー「${activeMaxCueId}」と ${overlapMs}ms 重なっています`,
      });
    } else if (prevCue && gapPrevMs !== null && gapPrevMs >= 0 && gapPrevMs < minGapMs) {
      // 2. gap_too_short (only when not overlapping)
      const sev: "fail" | "warn" = gapPrevMs === 0 || gapPrevMs < minGapMs / 2 ? "fail" : "warn";
      addViolation({
        kind: "gap_too_short",
        severity: sev,
        cueId: cue.id,
        relatedCueId: prevCue.id,
        actual: gapPrevMs,
        threshold: minGapMs,
        message: `前キューとの間隔 ${gapPrevMs}ms が最小 ${minGapMs}ms 未満です`,
      });
    }

    // 3. duration_too_short
    if (durationMs < profile.minDurationMs) {
      addViolation({
        kind: "duration_too_short",
        severity: "fail",
        cueId: cue.id,
        actual: durationMs,
        threshold: profile.minDurationMs,
        message: `表示時間 ${durationMs}ms が最短 ${profile.minDurationMs}ms 未満です`,
      });
    }

    // 4. duration_too_long
    if (durationMs > profile.maxDurationMs) {
      addViolation({
        kind: "duration_too_long",
        severity: "warn",
        cueId: cue.id,
        actual: durationMs,
        threshold: profile.maxDurationMs,
        message: `表示時間 ${durationMs}ms が最長 ${profile.maxDurationMs}ms を超えています`,
      });
    }

    // 5. cps_exceeded
    if (cps > maxCps) {
      const sev: "fail" | "warn" = !Number.isFinite(cps) || cps > maxCps * 1.25 ? "fail" : "warn";
      addViolation({
        kind: "cps_exceeded",
        severity: sev,
        cueId: cue.id,
        actual: Number.isFinite(cps) ? normZero(cps) : Number.POSITIVE_INFINITY,
        threshold: maxCps,
        message: `読字速度 ${formatCpsForMsg(cps)} CPS が上限 ${maxCps.toFixed(1)} を超えています`,
      });
    }

    // 6. line_overflow
    if (lineCount > profile.maxLines || maxLineChars > profile.maxCharsPerLine) {
      addViolation({
        kind: "line_overflow",
        severity: "fail",
        cueId: cue.id,
        actual: Math.max(maxLineChars, lineCount > profile.maxLines ? maxLineChars : 0),
        threshold: profile.maxCharsPerLine,
        message: `行数 ${lineCount}/${profile.maxLines}、最大行長 ${maxLineChars}/${profile.maxCharsPerLine} 文字を超過`,
      });
    }

    // 7. shot_cross_unsafe
    if (shotSnapWindowMs > 0) {
      for (const cut of cuts) {
        const dStart = Math.abs(cue.startMs - cut);
        if (dStart > 0 && dStart < shotSnapWindowMs) {
          addViolation({
            kind: "shot_cross_unsafe",
            severity: "warn",
            cueId: cue.id,
            shotCutMs: cut,
            actual: dStart,
            threshold: shotSnapWindowMs,
            message: `開始時刻がカット ${cut}ms に ${dStart}ms 近接しています`,
          });
        }
        const dEnd = Math.abs(cue.endMs - cut);
        if (dEnd > 0 && dEnd < shotSnapWindowMs) {
          addViolation({
            kind: "shot_cross_unsafe",
            severity: "warn",
            cueId: cue.id,
            shotCutMs: cut,
            actual: dEnd,
            threshold: shotSnapWindowMs,
            message: `終了時刻がカット ${cut}ms に ${dEnd}ms 近接しています`,
          });
        }
      }
    }

    if (cue.endMs > activeMaxEndMs) {
      activeMaxEndMs = cue.endMs;
      activeMaxCueId = cue.id;
    }

    let cueSeverity: SubtitleQcSeverity = "pass";
    for (const v of cueViolations) {
      if (v.severity === "fail") {
        cueSeverity = "fail";
        break;
      }
      cueSeverity = "warn";
    }
    if (cueSeverity === "pass") passCueCount += 1;

    cueResults.push({
      cueId: cue.id,
      index: i,
      startMs: cue.startMs,
      endMs: cue.endMs,
      durationMs,
      text: cue.text,
      lineCount,
      maxLineChars,
      effectiveChars,
      cps,
      gapPrevMs,
      severity: cueSeverity,
      violations: cueViolations,
    });
  }

  let failCount = 0;
  let warnCount = 0;
  for (const v of allViolations) {
    if (v.severity === "fail") failCount += 1;
    else warnCount += 1;
  }

  const verdict: SubtitleQcSeverity = failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass";
  const avgCps =
    finiteCpsCount > 0 && Number.isFinite(peakCps) ? normZero(totalCpsSum / finiteCpsCount) : 0;

  return {
    profileId: cfg.profileId,
    languageMode: cfg.languageMode,
    fps: cfg.fps,
    snapFrames: cfg.snapFrames,
    frameMs: normZero(frameMs),
    minGapMs,
    shotSnapWindowMs,
    maxCps,
    maxCharsPerLine: profile.maxCharsPerLine,
    maxLines: profile.maxLines,
    minDurationMs: profile.minDurationMs,
    maxDurationMs: profile.maxDurationMs,
    totalDurationMs,
    shotCutMs: cuts,
    cueResults,
    violations: allViolations,
    countsByKind: counts,
    failCount,
    warnCount,
    passCueCount,
    peakCps,
    avgCps,
    verdict,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Auto-Alignment & Shot-Cut Safe Repair
// ---------------------------------------------------------------------------

function isEdgeSafeFromCuts(
  edgeMs: number,
  cuts: readonly number[],
  snapWindowMs: number,
): boolean {
  if (snapWindowMs <= 0) return true;
  for (const cut of cuts) {
    const d = Math.abs(edgeMs - cut);
    if (d > 0 && d < snapWindowMs) return false;
  }
  return true;
}

function findUnsafeCut(
  edgeMs: number,
  cuts: readonly number[],
  snapWindowMs: number,
): number | null {
  if (snapWindowMs <= 0) return null;
  for (const cut of cuts) {
    const d = Math.abs(edgeMs - cut);
    if (d > 0 && d < snapWindowMs) return cut;
  }
  return null;
}

function nextSafeStartAtOrAfter(
  minMs: number,
  cuts: readonly number[],
  snapWindowMs: number,
): number {
  let candidate = Math.max(0, Math.round(minMs));
  if (snapWindowMs <= 0) return Math.min(MAX_TIMESTAMP_MS - 1, candidate);
  for (let step = 0; step < cuts.length + 4; step++) {
    const cut = findUnsafeCut(candidate, cuts, snapWindowMs);
    if (cut === null) return Math.min(MAX_TIMESTAMP_MS - 1, candidate);
    if (candidate < cut && cut >= minMs && isEdgeSafeFromCuts(cut, cuts, snapWindowMs)) {
      return Math.min(MAX_TIMESTAMP_MS - 1, cut);
    }
    const after = cut + snapWindowMs;
    if (after > candidate) candidate = after;
    else break;
  }
  return Math.min(MAX_TIMESTAMP_MS - 1, candidate);
}

function snapStartSafely(
  startMs: number,
  minAllowed: number,
  cuts: readonly number[],
  snapWindowMs: number,
): number {
  const clamped = Math.max(minAllowed, startMs);
  const cut = findUnsafeCut(clamped, cuts, snapWindowMs);
  if (cut === null) return normZero(clamped);
  const candidates: number[] = [];
  if (cut >= minAllowed) candidates.push(cut);
  if (cut - snapWindowMs >= minAllowed) candidates.push(cut - snapWindowMs);
  candidates.push(cut + snapWindowMs);
  for (const c of candidates) {
    if (c >= minAllowed && c <= MAX_TIMESTAMP_MS - 1 && isEdgeSafeFromCuts(c, cuts, snapWindowMs)) {
      return normZero(c);
    }
  }
  return normZero(nextSafeStartAtOrAfter(clamped, cuts, snapWindowMs));
}

function snapEndSafely(
  endMs: number,
  minAllowed: number,
  maxAllowed: number | null,
  cuts: readonly number[],
  snapWindowMs: number,
  minGapMs: number,
): number {
  const upperOk = (v: number) => maxAllowed === null || v <= maxAllowed;
  const clamped = Math.max(minAllowed, endMs);
  if (isEdgeSafeFromCuts(clamped, cuts, snapWindowMs) && upperOk(clamped)) {
    return normZero(clamped);
  }
  const cut =
    findUnsafeCut(clamped, cuts, snapWindowMs) ?? findUnsafeCut(endMs, cuts, snapWindowMs);
  if (cut === null) {
    if (maxAllowed !== null && clamped > maxAllowed && maxAllowed >= minAllowed) {
      return normZero(maxAllowed);
    }
    return normZero(clamped);
  }
  // Candidate order prefers safe pre-cut edges, then cut exact, then cut - minGapMs (if safe), then post-cut edge
  const ordered = [cut - snapWindowMs, cut, cut - minGapMs, cut + snapWindowMs];
  for (const c of ordered) {
    if (
      c >= minAllowed &&
      c <= MAX_TIMESTAMP_MS &&
      upperOk(c) &&
      isEdgeSafeFromCuts(c, cuts, snapWindowMs)
    ) {
      return normZero(c);
    }
  }
  // Fallback ignoring upper cap (subsequent gap pass will shift next cue cleanly)
  for (const c of ordered) {
    if (c >= minAllowed && c <= MAX_TIMESTAMP_MS && isEdgeSafeFromCuts(c, cuts, snapWindowMs)) {
      return normZero(c);
    }
  }
  if (
    maxAllowed !== null &&
    maxAllowed >= minAllowed &&
    isEdgeSafeFromCuts(maxAllowed, cuts, snapWindowMs)
  ) {
    return normZero(maxAllowed);
  }
  return normZero(Math.max(minAllowed, Math.min(MAX_TIMESTAMP_MS, clamped)));
}

function maxSafeExtensionEnd(
  startMs: number,
  targetEndMs: number,
  nextStartMs: number | null,
  cuts: readonly number[],
  snapWindowMs: number,
  minGapMs: number,
): number {
  let cap = Math.min(MAX_TIMESTAMP_MS, targetEndMs);
  if (nextStartMs !== null) {
    cap = Math.min(cap, nextStartMs - minGapMs);
  }
  if (cap <= startMs) return startMs;
  // Do not extend into a shot cut danger zone; stop at cut - snapWindowMs (or cut if earlier unsafe)
  if (snapWindowMs > 0) {
    for (const cut of cuts) {
      if (cut > startMs && cut <= cap + snapWindowMs) {
        const beforeZone = cut - snapWindowMs;
        if (beforeZone > startMs && cap > beforeZone && cap < cut) {
          cap = beforeZone;
        }
      }
    }
    const unsafe = findUnsafeCut(cap, cuts, snapWindowMs);
    if (unsafe !== null) {
      const beforeZone = unsafe - snapWindowMs;
      if (beforeZone >= startMs && isEdgeSafeFromCuts(beforeZone, cuts, snapWindowMs)) {
        cap = beforeZone;
      } else if (
        unsafe <= (nextStartMs !== null ? nextStartMs - minGapMs : MAX_TIMESTAMP_MS) &&
        isEdgeSafeFromCuts(unsafe, cuts, snapWindowMs)
      ) {
        cap = unsafe;
      } else {
        return startMs;
      }
    }
  }
  return Math.max(startMs, cap);
}

export function autoRepairSubtitleCues(config: SubtitleTimingQcConfig): SubtitleAutoRepairResult {
  const reportBefore = evaluateSubtitleTimingQc(config);
  const needsRepair =
    reportBefore.countsByKind.overlap > 0 ||
    reportBefore.countsByKind.gap_too_short > 0 ||
    reportBefore.countsByKind.shot_cross_unsafe > 0 ||
    reportBefore.countsByKind.duration_too_short > 0;

  if (!needsRepair) {
    // 100% invariant when no repairable violations exist (keep exact order & ms)
    const cloned = config.cues.map(cloneSubtitleTimingCue);
    return {
      repairedCues: cloned,
      changes: [],
      changedCount: 0,
      passesExecuted: 0,
      unresolvableCount: 0,
      reportBefore,
      reportAfter: evaluateSubtitleTimingQc({ ...config, cues: cloned }),
    };
  }

  const profile = SUBTITLE_QC_PROFILES[config.profileId];
  const minGapMs = reportBefore.minGapMs;
  const snapWindowMs = reportBefore.shotSnapWindowMs;
  const cuts = reportBefore.shotCutMs;

  const originals = config.cues.map(cloneSubtitleTimingCue).sort(compareCues);
  const work = originals.map((c) => ({
    id: c.id,
    startMs: c.startMs,
    endMs: c.endMs,
    text: c.text,
    reasons: new Set<string>(),
  }));
  const origDurationById = new Map<string, number>();
  for (const c of originals) {
    origDurationById.set(c.id, c.endMs - c.startMs);
  }

  let passesExecuted = 0;

  for (let pass = 0; pass < MAX_REPAIR_PASSES; pass++) {
    let changedInPass = false;
    passesExecuted += 1;

    // Step 1: Forward pass — resolve unsafe start edges, overlaps, min gaps, unsafe end edges, short durations
    let activeMaxEndMs = -1;
    for (let i = 0; i < work.length; i++) {
      const cur = work[i];
      const origDur = origDurationById.get(cur.id) ?? cur.endMs - cur.startMs;
      const minSafeDur = Math.min(origDur, Math.max(MIN_REPAIRABLE_MS, 1));
      const desiredMinDur = Math.min(profile.minDurationMs, Math.max(origDur, minSafeDur));

      // 1a. Snap unsafe start edge
      if (!isEdgeSafeFromCuts(cur.startMs, cuts, snapWindowMs)) {
        const minAllowed = activeMaxEndMs >= 0 ? activeMaxEndMs + minGapMs : 0;
        const snappedStart = snapStartSafely(cur.startMs, minAllowed, cuts, snapWindowMs);
        if (snappedStart !== cur.startMs) {
          const prevDur = cur.endMs - cur.startMs;
          cur.startMs = snappedStart;
          if (cur.endMs <= cur.startMs) {
            cur.endMs = Math.min(MAX_TIMESTAMP_MS, cur.startMs + Math.max(prevDur, minSafeDur));
          }
          cur.reasons.add("shot_snap_start");
          changedInPass = true;
        }
      }

      // 1b. Resolve overlap / min gap with activeMaxEndMs
      if (i > 0 && activeMaxEndMs >= 0 && cur.startMs - activeMaxEndMs < minGapMs) {
        const prev = work[i - 1];
        const prevOrigDur = origDurationById.get(prev.id) ?? prev.endMs - prev.startMs;
        const prevMinDur = Math.min(prevOrigDur, Math.max(MIN_REPAIRABLE_MS, 1));
        const trimTarget = cur.startMs - minGapMs;

        // First try trimming prev.endMs if prev alone holds activeMaxEndMs and stays >= prev.startMs + prevMinDur
        const canTrimPrev =
          prev.endMs === activeMaxEndMs &&
          trimTarget >= prev.startMs + prevMinDur &&
          (i < 2 || trimTarget >= work[i - 2].endMs + minGapMs);
        let trimmed = false;
        if (canTrimPrev) {
          const safeTrim = snapEndSafely(
            trimTarget,
            prev.startMs + prevMinDur,
            trimTarget,
            cuts,
            snapWindowMs,
            minGapMs,
          );
          if (
            safeTrim >= prev.startMs + prevMinDur &&
            safeTrim <= trimTarget &&
            safeTrim < prev.endMs &&
            isEdgeSafeFromCuts(safeTrim, cuts, snapWindowMs)
          ) {
            prev.endMs = safeTrim;
            prev.reasons.add("overlap_gap_trim");
            activeMaxEndMs = prev.endMs;
            trimmed = true;
            changedInPass = true;
          }
        }
        if (!trimmed) {
          const reqStart = activeMaxEndMs + minGapMs;
          const nextStart = nextSafeStartAtOrAfter(reqStart, cuts, snapWindowMs);
          if (nextStart > cur.startMs) {
            const dur = Math.max(cur.endMs - cur.startMs, desiredMinDur);
            cur.startMs = nextStart;
            cur.endMs = Math.min(MAX_TIMESTAMP_MS, nextStart + dur);
            cur.reasons.add("overlap_gap_shift");
            changedInPass = true;
          }
        }
      }

      // 1c. Snap unsafe end edge
      if (!isEdgeSafeFromCuts(cur.endMs, cuts, snapWindowMs)) {
        const nextStart = i + 1 < work.length ? work[i + 1].startMs : null;
        const maxAllowed = nextStart !== null ? nextStart - minGapMs : null;
        const snappedEnd = snapEndSafely(
          cur.endMs,
          cur.startMs + minSafeDur,
          maxAllowed,
          cuts,
          snapWindowMs,
          minGapMs,
        );
        if (snappedEnd !== cur.endMs && snappedEnd > cur.startMs) {
          cur.endMs = snappedEnd;
          cur.reasons.add("shot_snap_end");
          changedInPass = true;
        }
      }

      // 1d. Extend duration_too_short safely within room before next cue and cut safety
      if (cur.endMs - cur.startMs < profile.minDurationMs) {
        const nextStart = i + 1 < work.length ? work[i + 1].startMs : null;
        const targetEnd = cur.startMs + profile.minDurationMs;
        const extEnd = maxSafeExtensionEnd(
          cur.startMs,
          targetEnd,
          nextStart,
          cuts,
          snapWindowMs,
          minGapMs,
        );
        if (extEnd > cur.endMs && isEdgeSafeFromCuts(extEnd, cuts, snapWindowMs)) {
          cur.endMs = extEnd;
          cur.reasons.add("duration_extend");
          changedInPass = true;
        }
      }

      if (cur.endMs > activeMaxEndMs) activeMaxEndMs = cur.endMs;
    }

    if (!changedInPass) break;
  }

  const repairedCues: SubtitleTimingCue[] = work.map((w) => ({
    id: w.id,
    startMs: normZero(Math.max(0, Math.round(w.startMs))),
    endMs: normZero(Math.max(Math.max(0, Math.round(w.startMs)) + 1, Math.round(w.endMs))),
    text: w.text,
  }));

  const changes: SubtitleCueRepairChange[] = [];
  for (let i = 0; i < originals.length; i++) {
    const orig = originals[i];
    const next = repairedCues[i];
    if (orig.startMs !== next.startMs || orig.endMs !== next.endMs) {
      changes.push({
        cueId: orig.id,
        prevStartMs: orig.startMs,
        prevEndMs: orig.endMs,
        nextStartMs: next.startMs,
        nextEndMs: next.endMs,
        deltaStartMs: normZero(next.startMs - orig.startMs),
        deltaEndMs: normZero(next.endMs - orig.endMs),
        reasons: Array.from(work[i].reasons),
      });
    }
  }

  const reportAfter = evaluateSubtitleTimingQc({
    ...config,
    cues: repairedCues,
  });

  const unresolvableCount =
    reportAfter.countsByKind.overlap +
    reportAfter.countsByKind.gap_too_short +
    reportAfter.countsByKind.shot_cross_unsafe;

  return {
    repairedCues,
    changes,
    changedCount: changes.length,
    passesExecuted,
    unresolvableCount,
    reportBefore,
    reportAfter,
  };
}

// ---------------------------------------------------------------------------
// Strict Iterative JSON Scanner (Non-recursive, DoS / Prototype-Pollution Safe)
// ---------------------------------------------------------------------------

const SHORT_KEY_ESCAPE_SET = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);

export function isPollutedObjectKey(key: string): boolean {
  return POLLUTED_KEY_SET.has(key);
}

interface ScannerFrame {
  readonly kind: "object" | "array";
  readonly obj: Record<string, unknown> | null;
  readonly arr: unknown[] | null;
  readonly keys: Set<string> | null;
  expect: "key_or_end" | "colon" | "value" | "comma_or_end";
  currentKey: string;
}

export function scanStrictSubtitleQcJson(
  rawInput: string,
  limits: StrictJsonLimits = {
    maxBytes: SUBTITLE_QC_MAX_PACK_BYTES,
    maxNodes: SUBTITLE_QC_MAX_PACK_NODES,
    maxDepth: SUBTITLE_QC_MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  },
): ScanResult<unknown> {
  if (typeof rawInput !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません" };
  }
  // Check UTF-8 byte length BEFORE stripping BOM
  if (utf8ByteLength(rawInput) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString()} bytes）を超えています`,
    };
  }
  if (rawInput.length === 0) {
    return { ok: false, error: "JSON 入力が空です" };
  }

  let s = rawInput;
  // Strip AT MOST ONE leading UTF-8 BOM
  if (s.charCodeAt(0) === 0xfeff) {
    s = s.slice(1);
    if (s.length === 0) {
      return { ok: false, error: "BOM のみの JSON は無効です" };
    }
    if (s.charCodeAt(0) === 0xfeff) {
      return { ok: false, error: "二重 BOM は無効です" };
    }
  }

  // Check raw BOM anywhere inside body
  if (s.indexOf("\uFEFF") !== -1) {
    return { ok: false, error: "先頭以外の BOM 文字は許可されていません" };
  }

  let pos = 0;
  const len = s.length;
  let nodes = 0;

  const bumpNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes.toLocaleString()}）を超えています`;
    }
    return null;
  };

  const skipWs = () => {
    while (pos < len) {
      const c = s.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const readString = (isKey: boolean): ScanResult<string> => {
    if (s.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列開始引用符がありません" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const c = s.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if (c < 0x20) {
        return { ok: false, error: "文字列内に未エスケープ制御文字が含まれています" };
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = pos + 1 < len ? s.charCodeAt(pos + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "孤立サロゲート（上位）が含まれています" };
        }
        out += s[pos] + s[pos + 1];
        pos += 2;
        continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        return { ok: false, error: "孤立サロゲート（下位）が含まれています" };
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) return { ok: false, error: "エスケープが途中で終了しています" };
        const esc = s[pos];
        if (isKey && SHORT_KEY_ESCAPE_SET.has(esc)) {
          return { ok: false, error: "オブジェクトキー内の短縮エスケープは禁止されています" };
        }
        if (esc === "b" || esc === "f") {
          return { ok: false, error: "制御エスケープ \\b / \\f は禁止されています" };
        }
        if (esc === '"' || esc === "\\" || esc === "/") {
          out += esc;
          pos += 1;
        } else if (esc === "n") {
          out += "\n";
          pos += 1;
        } else if (esc === "r") {
          out += "\r";
          pos += 1;
        } else if (esc === "t") {
          out += "\t";
          pos += 1;
        } else if (esc === "u") {
          const hex = s.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { ok: false, error: "不正な Unicode エスケープです" };
          }
          const code = Number.parseInt(hex, 16);
          pos += 5;
          if (code === 0xfeff) {
            return { ok: false, error: "\\uFEFF エスケープは禁止されています" };
          }
          if (code < 0x20) {
            return { ok: false, error: "制御文字 Unicode エスケープは禁止されています" };
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (s[pos] !== "\\" || s[pos + 1] !== "u") {
              return { ok: false, error: "エスケープ孤立サロゲート（上位）が含まれています" };
            }
            const lowHex = s.slice(pos + 2, pos + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(lowHex)) {
              return { ok: false, error: "不正な下位サロゲートエスケープです" };
            }
            const lowCode = Number.parseInt(lowHex, 16);
            if (lowCode < 0xdc00 || lowCode > 0xdfff) {
              return { ok: false, error: "不正なサロゲートペアです" };
            }
            out += String.fromCharCode(code, lowCode);
            pos += 6;
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            return { ok: false, error: "エスケープ孤立サロゲート（下位）が含まれています" };
          } else {
            out += String.fromCharCode(code);
          }
        } else {
          return { ok: false, error: `未知のエスケープシーケンス \\${esc} です` };
        }
        continue;
      }
      out += s[pos];
      pos += 1;
    }
    return { ok: false, error: "文字列が閉じられていません" };
  };

  const readNumber = (): ScanResult<number> => {
    const start = pos;
    if (s[pos] === "-") pos += 1;
    if (pos >= len) return { ok: false, error: "不正な数値です" };
    if (s[pos] === "0") {
      pos += 1;
    } else if (s[pos] >= "1" && s[pos] <= "9") {
      while (pos < len && s[pos] >= "0" && s[pos] <= "9") pos += 1;
    } else {
      return { ok: false, error: "不正な数値です" };
    }
    if (s[pos] === ".") {
      pos += 1;
      if (pos >= len || s[pos] < "0" || s[pos] > "9") {
        return { ok: false, error: "小数部のない不正な数値です" };
      }
      while (pos < len && s[pos] >= "0" && s[pos] <= "9") pos += 1;
    }
    if (s[pos] === "e" || s[pos] === "E") {
      pos += 1;
      if (s[pos] === "+" || s[pos] === "-") pos += 1;
      if (pos >= len || s[pos] < "0" || s[pos] > "9") {
        return { ok: false, error: "指数部のない不正な数値です" };
      }
      while (pos < len && s[pos] >= "0" && s[pos] <= "9") pos += 1;
    }
    const token = s.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `非有限数値（${token}）は許可されていません` };
    }
    return { ok: true, value: normZero(num) };
  };

  const stack: ScannerFrame[] = [];
  let rootAssigned = false;
  let rootValue: unknown;

  const attachValue = (val: unknown): string | null => {
    if (stack.length === 0) {
      if (rootAssigned) return "ルート値が複数存在します";
      rootAssigned = true;
      rootValue = val;
      return null;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object" && top.obj) {
      Object.defineProperty(top.obj, top.currentKey, {
        value: val,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      top.expect = "comma_or_end";
      return null;
    }
    if (top.kind === "array" && top.arr) {
      top.arr.push(val);
      top.expect = "comma_or_end";
      return null;
    }
    return "内部パース状態が不正です";
  };

  while (true) {
    skipWs();
    if (stack.length === 0 && rootAssigned) {
      if (pos !== len) {
        return { ok: false, error: "JSON 末尾に不要なゴミ文字があります" };
      }
      return { ok: true, value: rootValue, nodeCount: nodes };
    }
    if (pos >= len) {
      return { ok: false, error: "JSON が途中で終了しています" };
    }

    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      const ch = s[pos];
      if (top.kind === "object") {
        if (top.expect === "key_or_end") {
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            const err = attachValue(finished?.obj);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch !== '"') return { ok: false, error: "オブジェクトキーが期待されています" };
          const keyRes = readString(true);
          if (!keyRes.ok) return keyRes;
          const key = keyRes.value;
          if (isPollutedObjectKey(key)) {
            return { ok: false, error: `禁止キー「${key}」は許可されていません` };
          }
          if (limits.forbidQuarantinedKey && key === "__quarantined") {
            return { ok: false, error: "隔離マーカーキー「__quarantined」は禁止されています" };
          }
          if (top.keys?.has(key)) {
            return { ok: false, error: `重複キー「${key}」が検出されました` };
          }
          top.keys?.add(key);
          top.currentKey = key;
          top.expect = "colon";
          continue;
        }
        if (top.expect === "colon") {
          if (ch !== ":") return { ok: false, error: "コロン ':' が期待されています" };
          pos += 1;
          top.expect = "value";
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            const err = attachValue(finished?.obj);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch === ",") {
            pos += 1;
            skipWs();
            if (pos >= len || s[pos] === "}") {
              return { ok: false, error: "末尾カンマは許可されていません" };
            }
            top.expect = "key_or_end";
            continue;
          }
          return { ok: false, error: "オブジェクト区切り ',' または '}' が期待されています" };
        }
      } else if (top.kind === "array") {
        if (top.expect === "value" && ch === "]") {
          if ((top.arr?.length ?? 0) > 0) {
            return { ok: false, error: "末尾カンマは許可されていません" };
          }
          pos += 1;
          const finished = stack.pop();
          const err = attachValue(finished?.arr);
          if (err) return { ok: false, error: err };
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === "]") {
            pos += 1;
            const finished = stack.pop();
            const err = attachValue(finished?.arr);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch === ",") {
            pos += 1;
            skipWs();
            if (pos >= len || s[pos] === "]") {
              return { ok: false, error: "末尾カンマは許可されていません" };
            }
            top.expect = "value";
            continue;
          }
          return { ok: false, error: "配列区切り ',' または ']' が期待されています" };
        }
      }
    }

    // Parse a value
    const nodeErr = bumpNode();
    if (nodeErr) return { ok: false, error: nodeErr };

    const ch = s[pos];
    if (ch === "{") {
      if (stack.length + 1 > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています` };
      }
      pos += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        arr: null,
        keys: new Set<string>(),
        expect: "key_or_end",
        currentKey: "",
      });
      continue;
    }
    if (ch === "[") {
      if (stack.length + 1 > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています` };
      }
      pos += 1;
      stack.push({
        kind: "array",
        obj: null,
        arr: [],
        keys: null,
        expect: "value",
        currentKey: "",
      });
      continue;
    }
    if (ch === '"') {
      const strRes = readString(false);
      if (!strRes.ok) return strRes;
      const err = attachValue(strRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "t" && s.startsWith("true", pos)) {
      pos += 4;
      const err = attachValue(true);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "f" && s.startsWith("false", pos)) {
      pos += 5;
      const err = attachValue(false);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "n" && s.startsWith("null", pos)) {
      pos += 4;
      const err = attachValue(null);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const numRes = readNumber();
      if (!numRes.ok) return numRes;
      const err = attachValue(numRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    return { ok: false, error: `予期しないトークン '${ch}' が検出されました` };
  }
}

// ---------------------------------------------------------------------------
// Sanitization Helpers (Local Paths, CSV Formula, HTML Entities, XML/SVG)
// ---------------------------------------------------------------------------

const LOCAL_PATH_REDACT_RE =
  /https?:\/\/[^\s"'<>]*|file:\/\/[^\s"'<>]*|\\\\[a-zA-Z0-9._-]+\\[a-zA-Z0-9._$-]+(?:\\[^\s"'<>]*)*|[a-zA-Z]:[\\/][^\s"'<>]*|(?:\/(?:Users|home|tmp|var|etc|opt|root|mnt|media|private)\/[^\s"'<>]*)|(?:~\/[^\s"'<>]*)/gi;

export function redactLocalPaths(input: string): string {
  return input.replace(LOCAL_PATH_REDACT_RE, (match) =>
    /^https?:\/\//i.test(match) ? match : "[local-path]",
  );
}

const CSV_INVISIBLE_SKIP_RE =
  /[\u0020\u00A0\u1680\u2000-\u200F\u2028-\u202F\u205F\u2060-\u206F\u3000\uFEFF]/;

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normZero(raw)) : "";
  }
  const str = redactLocalPaths(String(raw ?? ""));
  // Pure negative numbers are exempted ONLY when there are zero leading invisibles or whitespace/controls
  if (str.length > 0 && str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)) {
    return str;
  }
  // Skip leading invisibles INCLUDING ASCII space 0x0020 and 0x2060, while NOT skipping \t/\r/\n
  let idx = 0;
  while (idx < str.length && CSV_INVISIBLE_SKIP_RE.test(str[idx])) {
    idx += 1;
  }
  const head = idx < str.length ? str[idx] : "";
  const isFormulaRisk =
    head === "=" ||
    head === "+" ||
    head === "-" ||
    head === "@" ||
    head === "\t" ||
    head === "\r" ||
    head === "\n";
  const guarded = isFormulaRisk ? `'${str}` : str;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replaceAll('"', '""')}"`;
  }
  return guarded;
}

function stripInvisibleChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (
      (c >= 0x0000 && c <= 0x0008) ||
      c === 0x000b ||
      c === 0x000c ||
      (c >= 0x000e && c <= 0x001f) ||
      (c >= 0x007f && c <= 0x009f) ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2060 && c <= 0x2069) ||
      c === 0xfeff
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

const NAMED_ENTITY_MAP: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
};

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g, (match, body: string) => {
    const lower = body.toLowerCase();
    if (Object.hasOwn(NAMED_ENTITY_MAP, lower)) {
      return NAMED_ENTITY_MAP[lower];
    }
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return ""; // Strip surrogate references
      if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return ""; // Strip C0/C1 controls
      return String.fromCodePoint(cp);
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return "";
      return String.fromCodePoint(cp);
    }
    return match;
  });
}

const DANGEROUS_SCHEME_RE =
  /(?:j[\s\t\r\n]*a[\s\t\r\n]*v[\s\t\r\n]*a[\s\t\r\n]*s[\s\t\r\n]*c[\s\t\r\n]*r[\s\t\r\n]*i[\s\t\r\n]*p[\s\t\r\n]*t|v[\s\t\r\n]*b[\s\t\r\n]*s[\s\t\r\n]*c[\s\t\r\n]*r[\s\t\r\n]*i[\s\t\r\n]*p[\s\t\r\n]*t|d[\s\t\r\n]*a[\s\t\r\n]*t[\s\t\r\n]*a)[\s\t\r\n]*:/gi;

function neutralizeDangerousSchemes(text: string): string {
  return text.replace(DANGEROUS_SCHEME_RE, (m) => `${m.replace(/[\s\t\r\n:]/g, "")}_blocked:`);
}

export function sanitizeMarkdownText(raw: string): string {
  // 1. Local path redaction FIRST
  let cur = redactLocalPaths(raw);
  // 2. Iterative HTML entity decoding + invisible char stripping (max 8 iterations, fail-closed)
  let converged = false;
  for (let i = 0; i < 8; i++) {
    const next = stripInvisibleChars(decodeHtmlEntitiesOnce(cur));
    if (next === cur) {
      converged = true;
      break;
    }
    cur = next;
  }
  if (!converged) {
    return "[sanitized]";
  }
  // 3. Re-redact local paths revealed by entity decoding (e.g. file&#x3a;//) & neutralize dangerous schemes
  cur = neutralizeDangerousSchemes(redactLocalPaths(cur));
  // 4. Escape '<', neutralize code-fence backticks, and flatten CR/LF for single-cell table safety
  return cur
    .replaceAll("<", "&lt;")
    .replaceAll("```", "'''")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
}

function sanitizeSrtPreviewLine(raw: string): string {
  return sanitizeMarkdownText(raw).replaceAll("```", "'''");
}

function escapeXmlText(raw: string): string {
  // Strip XML 1.0 illegal control chars and lone surrogates before escaping 5 XML chars
  let cleaned = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        cleaned += raw[i] + raw[i + 1];
        i += 1;
      }
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if ((c >= 0x00 && c <= 0x08) || c === 0x0b || c === 0x0c || (c >= 0x0e && c <= 0x1f)) {
      continue;
    }
    cleaned += raw[i];
  }
  return cleaned
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatNumMd(value: number, digits = 2): string {
  return Number.isFinite(value) ? normZero(value).toFixed(digits) : "—";
}

function formatSrtTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const rem = safe % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(rem).padStart(3, "0")}`;
}

export function sanitizeExportFilename(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_{2,}/g, "_");
  return safe.length > 0 ? safe.slice(0, 120) : "subtitle-timing-qc";
}

// ---------------------------------------------------------------------------
// 2 Live HEX-Resolved SVGs (No var(, url(, <clipPath, <script, on*=)
// ---------------------------------------------------------------------------

interface SvgHexPalette {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly textPrimary: string;
  readonly textMuted: string;
  readonly ok: string;
  readonly warn: string;
  readonly fail: string;
  readonly accent: string;
  readonly shotLine: string;
  readonly shotZone: string;
}

const SVG_PALETTES: Readonly<Record<SubtitleQcSvgTheme, SvgHexPalette>> = {
  dark: {
    bg: "#141518",
    surface: "#1e2024",
    border: "#343841",
    textPrimary: "#e6e8ec",
    textMuted: "#939aa9",
    ok: "#3fb97a",
    warn: "#d9a441",
    fail: "#e05a5a",
    accent: "#4b8df8",
    shotLine: "#7dd3fc",
    shotZone: "#38bdf8",
  },
  light: {
    bg: "#eef1f6",
    surface: "#ffffff",
    border: "#cbd5e1",
    textPrimary: "#0f172a",
    textMuted: "#475569",
    ok: "#065f46",
    warn: "#92400e",
    fail: "#991b1b",
    accent: "#1d4ed8",
    shotLine: "#0284c7",
    shotZone: "#0284c7",
  },
};

export function renderTimelineShotCutSvg(
  reportBefore: SubtitleTimingQcReport,
  reportAfter: SubtitleTimingQcReport | null = null,
  theme: SubtitleQcSvgTheme = "dark",
): string {
  const pal = SVG_PALETTES[theme];
  const width = 640;
  const height = reportAfter ? 196 : 122;
  const padL = 56;
  const padR = 16;
  const plotW = width - padL - padR;

  const maxEnd = Math.max(
    reportBefore.totalDurationMs,
    reportAfter?.totalDurationMs ?? 0,
    ...(reportBefore.shotCutMs.length > 0 ? reportBefore.shotCutMs : [0]),
    1000,
  );
  const scaleX = (ms: number) => padL + (Math.max(0, Math.min(maxEnd, ms)) / maxEnd) * plotW;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="字幕タイムライン配置とショットカット図">`,
    `<rect x="0" y="0" width="${width}" height="${height}" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1"/>`,
    `<text x="12" y="20" font-size="11" font-family="sans-serif" font-weight="600" fill="${pal.textPrimary}">${escapeXmlText(`タイムライン配置 / カット安全帯 (±${reportBefore.snapFrames}f)`)}</text>`,
  ];

  // Time grid ticks
  for (let t = 0; t <= 4; t++) {
    const ms = Math.round((maxEnd * t) / 4);
    const x = scaleX(ms);
    parts.push(
      `<line x1="${x.toFixed(1)}" y1="28" x2="${x.toFixed(1)}" y2="${height - 20}" stroke="${pal.border}" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${x.toFixed(1)}" y="${height - 6}" font-size="10" font-family="monospace" text-anchor="middle" fill="${pal.textMuted}">${escapeXmlText(`${(ms / 1000).toFixed(1)}s`)}</text>`,
    );
  }

  // Shot cut danger zones and dashed vertical lines
  for (const cut of reportBefore.shotCutMs) {
    const cx = scaleX(cut);
    if (reportBefore.shotSnapWindowMs > 0) {
      const z0 = scaleX(cut - reportBefore.shotSnapWindowMs);
      const z1 = scaleX(cut + reportBefore.shotSnapWindowMs);
      parts.push(
        `<rect x="${z0.toFixed(1)}" y="30" width="${Math.max(2, z1 - z0).toFixed(1)}" height="${height - 52}" fill="${pal.shotZone}" fill-opacity="0.16"/>`,
      );
    }
    parts.push(
      `<line x1="${cx.toFixed(1)}" y1="30" x2="${cx.toFixed(1)}" y2="${height - 22}" stroke="${pal.shotLine}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    );
  }

  const drawRow = (label: string, report: SubtitleTimingQcReport, yTop: number) => {
    parts.push(
      `<text x="12" y="${yTop + 26}" font-size="10" font-family="sans-serif" font-weight="600" fill="${pal.textMuted}">${escapeXmlText(label)}</text>`,
    );
    parts.push(
      `<rect x="${padL}" y="${yTop + 4}" width="${plotW}" height="38" rx="2" fill="${pal.surface}" stroke="${pal.border}" stroke-width="1"/>`,
    );
    if (report.cueResults.length === 0) {
      parts.push(
        `<text x="${padL + plotW / 2}" y="${yTop + 27}" font-size="10" font-family="sans-serif" text-anchor="middle" fill="${pal.textMuted}">${escapeXmlText("字幕キューなし")}</text>`,
      );
      return;
    }
    for (const c of report.cueResults) {
      const x0 = scaleX(c.startMs);
      const x1 = scaleX(c.endMs);
      const barW = Math.max(4, x1 - x0);
      const color = c.severity === "fail" ? pal.fail : c.severity === "warn" ? pal.warn : pal.ok;
      const yOffset = c.index % 2 === 0 ? yTop + 7 : yTop + 23;
      parts.push(
        `<rect x="${x0.toFixed(1)}" y="${yOffset}" width="${barW.toFixed(1)}" height="14" rx="2" fill="${color}" fill-opacity="0.88" stroke="${pal.bg}" stroke-width="0.7"><title>${escapeXmlText(`${c.cueId}: ${c.startMs}-${c.endMs}ms (${c.severity})`)}</title></rect>`,
      );
    }
  };

  drawRow(reportAfter ? "修復前" : "現在", reportBefore, 34);
  if (reportAfter) {
    drawRow("修復後", reportAfter, 108);
  }

  parts.push("</svg>");
  return parts.join("");
}

export function renderCpsBarChartSvg(
  report: SubtitleTimingQcReport,
  theme: SubtitleQcSvgTheme = "dark",
): string {
  const pal = SVG_PALETTES[theme];
  const width = 640;
  const height = 160;
  const padL = 44;
  const padR = 16;
  const padT = 28;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const finiteCps = report.cueResults
    .map((c) => (Number.isFinite(c.cps) ? c.cps : 0))
    .filter((v) => v >= 0);
  const maxVal = Math.max(report.maxCps * 1.4, ...finiteCps, 1);
  const scaleY = (v: number) => padT + plotH - (Math.min(maxVal, Math.max(0, v)) / maxVal) * plotH;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="キュー別 CPS 読字速度棒グラフ">`,
    `<rect x="0" y="0" width="${width}" height="${height}" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1"/>`,
    `<text x="12" y="18" font-size="11" font-family="sans-serif" font-weight="600" fill="${pal.textPrimary}">${escapeXmlText(`キュー別 CPS 読字速度 (上限 ${report.maxCps.toFixed(1)} CPS)`)}</text>`,
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${pal.surface}" stroke="${pal.border}" stroke-width="1"/>`,
  ];

  if (report.cueResults.length === 0) {
    parts.push(
      `<text x="${padL + plotW / 2}" y="${padT + plotH / 2 + 4}" font-size="10" font-family="sans-serif" text-anchor="middle" fill="${pal.textMuted}">${escapeXmlText("字幕キューなし")}</text>`,
    );
  } else {
    const slotW = plotW / report.cueResults.length;
    const barW = Math.max(6, Math.min(48, slotW * 0.65));
    for (let i = 0; i < report.cueResults.length; i++) {
      const c = report.cueResults[i];
      const val = Number.isFinite(c.cps) ? c.cps : maxVal;
      const yTop = scaleY(val);
      const barH = Math.max(2, padT + plotH - yTop);
      const x = padL + slotW * i + (slotW - barW) / 2;
      const hasCpsFail = c.violations.some(
        (v) => v.kind === "cps_exceeded" && v.severity === "fail",
      );
      const hasCpsWarn = c.violations.some(
        (v) => v.kind === "cps_exceeded" && v.severity === "warn",
      );
      const color = hasCpsFail ? pal.fail : hasCpsWarn ? pal.warn : pal.accent;
      const label = Number.isFinite(c.cps) ? c.cps.toFixed(1) : "—";
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${color}"><title>${escapeXmlText(`${c.cueId}: ${label} CPS`)}</title></rect>`,
      );
      parts.push(
        `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 10}" font-size="10" font-family="monospace" text-anchor="middle" fill="${pal.textMuted}">${escapeXmlText(`#${i + 1}`)}</text>`,
      );
      if (report.cueResults.length <= 12) {
        parts.push(
          `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(padT + 10, yTop - 3).toFixed(1)}" font-size="10" font-family="monospace" text-anchor="middle" fill="${pal.textPrimary}">${escapeXmlText(label)}</text>`,
        );
      }
    }
  }

  // Max CPS threshold dashed line
  const limitY = scaleY(report.maxCps);
  parts.push(
    `<line x1="${padL}" y1="${limitY.toFixed(1)}" x2="${padL + plotW}" y2="${limitY.toFixed(1)}" stroke="${pal.fail}" stroke-width="1.5" stroke-dasharray="5 3"/>`,
  );
  parts.push(
    `<text x="${padL - 4}" y="${(limitY + 3).toFixed(1)}" font-size="10" font-family="monospace" text-anchor="end" fill="${pal.fail}">${escapeXmlText(report.maxCps.toFixed(1))}</text>`,
  );
  parts.push(
    `<text x="${padL - 4}" y="${padT + plotH}" font-size="10" font-family="monospace" text-anchor="end" fill="${pal.textMuted}">0</text>`,
  );

  parts.push("</svg>");
  return parts.join("");
}

// ---------------------------------------------------------------------------
// 4 Export Formats (JSON Pack / CSV / Markdown+SRT / SVG)
// ---------------------------------------------------------------------------

export function exportSubtitleQcPackJson(config: SubtitleTimingQcConfig): ScanResult<string> {
  const valid = validateSubtitleTimingQcConfig(config);
  if (!valid.ok) return valid;
  const pack: SubtitleQcPackV1 = {
    format: SUBTITLE_QC_PACK_FORMAT,
    schemaVersion: SUBTITLE_QC_SCHEMA_VERSION,
    config: cloneSubtitleTimingQcConfig(valid.value),
  };
  const json = JSON.stringify(pack, null, 2);
  const scan = scanStrictSubtitleQcJson(json, {
    maxBytes: SUBTITLE_QC_MAX_PACK_BYTES,
    maxNodes: SUBTITLE_QC_MAX_PACK_NODES,
    maxDepth: SUBTITLE_QC_MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  });
  if (!scan.ok) return scan;
  return { ok: true, value: json };
}

export function parseSubtitleQcPackJson(rawJson: string): ScanResult<SubtitleTimingQcConfig> {
  const scan = scanStrictSubtitleQcJson(rawJson, {
    maxBytes: SUBTITLE_QC_MAX_PACK_BYTES,
    maxNodes: SUBTITLE_QC_MAX_PACK_NODES,
    maxDepth: SUBTITLE_QC_MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  });
  if (!scan.ok) return scan;
  const root = scan.value;
  if (!isPlainRecord(root)) {
    return { ok: false, error: "パック JSON のルートはオブジェクトである必要があります" };
  }
  const allowed = new Set(["format", "schemaVersion", "config"]);
  for (const k of Object.keys(root)) {
    if (!allowed.has(k)) return { ok: false, error: `未知のパック項目「${k}」があります` };
  }
  if (root.format !== SUBTITLE_QC_PACK_FORMAT) {
    return { ok: false, error: "未対応のパックフォーマットです" };
  }
  if (root.schemaVersion !== SUBTITLE_QC_SCHEMA_VERSION) {
    return { ok: false, error: "未対応のスキーマバージョンです" };
  }
  return validateSubtitleTimingQcConfig(root.config);
}

export function exportSubtitleQcCsv(report: SubtitleTimingQcReport): string {
  const header = [
    "cue_id",
    "start_ms",
    "end_ms",
    "duration_ms",
    "effective_chars",
    "cps",
    "lines",
    "max_line_chars",
    "gap_prev_ms",
    "severity",
    "violations",
    "text",
  ];
  const rows: string[] = [header.map(sanitizeCsvCell).join(",")];
  for (const c of report.cueResults) {
    rows.push(
      [
        c.cueId,
        c.startMs,
        c.endMs,
        c.durationMs,
        c.effectiveChars,
        Number.isFinite(c.cps) ? c.cps.toFixed(2) : "",
        c.lineCount,
        c.maxLineChars,
        c.gapPrevMs ?? "",
        c.severity,
        c.violations.map((v) => v.kind).join("|"),
        c.text.replace(/\r?\n/g, " "),
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

export function exportSubtitleQcMarkdown(
  config: SubtitleTimingQcConfig,
  report: SubtitleTimingQcReport,
): string {
  const profile = SUBTITLE_QC_PROFILES[report.profileId];
  const lines: string[] = [
    "# 配信字幕タイミング QC 仕様書",
    "",
    `- **配信規格**: ${sanitizeMarkdownText(profile.label)} (${report.profileId})`,
    `- **言語モード**: ${report.languageMode}`,
    `- **FPS / 吸着幅**: ${report.fps} fps / ±${report.snapFrames}f (±${report.shotSnapWindowMs}ms)`,
    `- **最小ギャップ**: ${report.minGapMs}ms (${profile.minGapFrames}f)`,
    `- **基準上限**: CPS ${formatNumMd(report.maxCps, 1)} / 行長 ${report.maxCharsPerLine} / 行数 ${report.maxLines} / 尺 ${report.minDurationMs}〜${report.maxDurationMs}ms`,
    `- **総合判定**: ${report.verdict.toUpperCase()}（重大 ${report.failCount} 件 / 警告 ${report.warnCount} 件 / 合格キュー ${report.passCueCount}/${report.cueResults.length}）`,
    `- **読字速度**: 平均 ${formatNumMd(report.avgCps)} CPS / 最大 ${formatNumMd(report.peakCps)} CPS`,
    "",
    "## キュー検査一覧",
    "",
    "| # | ID | 開始(ms) | 終了(ms) | 尺(ms) | CPS | 判定 | 違反種別 | 本文 |",
    "| ---: | :--- | ---: | ---: | ---: | ---: | :--- | :--- | :--- |",
  ];

  for (const c of report.cueResults) {
    const kinds =
      c.violations.length > 0
        ? c.violations.map((v) => VIOLATION_LABEL_JA[v.kind]).join(" / ")
        : "—";
    lines.push(
      `| ${c.index + 1} | ${sanitizeMarkdownText(c.cueId)} | ${c.startMs} | ${c.endMs} | ${c.durationMs} | ${formatNumMd(c.cps)} | ${c.severity} | ${sanitizeMarkdownText(kinds)} | ${sanitizeMarkdownText(c.text)} |`,
    );
  }

  lines.push("", "## SRT プレビュー", "", "```srt");
  const sorted = config.cues.map(cloneSubtitleTimingCue).sort(compareCues);
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    lines.push(String(i + 1));
    lines.push(`${formatSrtTime(c.startMs)} --> ${formatSrtTime(c.endMs)}`);
    for (const textLine of c.text.split(/\r?\n/)) {
      lines.push(sanitizeSrtPreviewLine(textLine));
    }
    lines.push("");
  }
  lines.push("```", "");
  return lines.join("\n");
}

export function getViolationKindsList(): readonly SubtitleQcViolationKind[] {
  return ALL_VIOLATION_KINDS;
}
