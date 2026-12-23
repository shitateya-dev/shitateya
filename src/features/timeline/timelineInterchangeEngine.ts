/**
 * Pure TypeScript CMX 3600 EDL & FCPXML 1.11 Roundtrip Interchange Engine (Issue #1222 Part 2).
 *
 * Strictly mirrors the security, validation, rational timebase, and metadata contracts of
 * Part 1 (`crates/shitateya-core/src/features/timeline/domain/edl_fcpxml.rs` & `bindings.ts`).
 * - ZERO external dependencies, ZERO DOMParser XXE exposure.
 * - UTF-8 4 MiB limit, XML depth 64, nodes 100,000, attrs/element 64, text 4,096 chars,
 *   events/markers 10,000, DTD/ENTITY/stylesheet rejection, control char & bidi/BOM guards.
 * - Exact DF skipped-frame validation, remote file:// & unsupported URI scheme rejection,
 *   broken percent-escape & invalid UTF-8 rejection, CSV formula defense & path scrubbing.
 */

import {
  durationMsForFrameSpanRational,
  formatRationalFpsLabel,
  formatTimecodeForFrameRational,
  frameIndexForTimeMsRational,
  nominalIntFps,
  normalizeRationalFps,
  type RationalFpsSpec,
  rationalFpsEquals,
  resolveRationalFps,
  supportsDropFrame,
  timeMsForFrameIndexRational,
} from "../../app/timecode";
import type {
  InterchangeSummaryDto,
  SpeedRampSegmentDto,
  SpeedRampSpecDto,
  TimelineClipDto_Serialize,
  TimelineInterchangeFormatDto,
  TimelineMarkerDto_Serialize,
  TimelineMarkerKindDto,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
  TrackKindDto,
  TransitionKindDto,
} from "../../generated/bindings";

export const MAX_INTERCHANGE_BYTES = 4 * 1024 * 1024;
export const MAX_XML_DEPTH = 64;
export const MAX_XML_NODES = 100_000;
export const MAX_XML_ATTRS_PER_ELEMENT = 64;
export const MAX_INTERCHANGE_TEXT_CHARS = 4_096;
export const MAX_INTERCHANGE_EVENTS = 10_000;
export const MAX_INTERCHANGE_MARKERS = 10_000;
export const SUPPORTED_FCPXML_VERSION = "1.11";
export const MAX_START_TIMECODE_FRAME = 4_294_967_295; // u32::MAX parity with Rust IPC
export const MIN_SPEED_MULTIPLIER = 0.05;
export const MAX_SPEED_MULTIPLIER = 16;
export const MAX_TRANSITION_DURATION_MS = 30_000;

const DEFAULT_REEL_NAME = "AX";
const DEFAULT_MARKER_COLOR_HEX = "#38bdf8";
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface InterchangeExportConfig {
  format: TimelineInterchangeFormatDto;
  title: string;
  includeAudio: boolean;
  includeMarkers: boolean;
  startTimecodeFrame: number;
  filename: string;
  /** Empty or null means all eligible tracks (matches IPC contract). */
  targetTrackIds?: string[] | null;
  /** Optional FPS override; when different from sequence, runs local compatibility export. */
  fpsNumOverride?: number | null;
  fpsDenOverride?: number | null;
  dropFrameOverride?: boolean | null;
}

export interface InterchangeExportOutput {
  content: string;
  summary: InterchangeSummaryDto;
  totalDurationMs: number;
  mode: "ipc-compatible" | "local-override";
}

export interface InterchangeImportOptionsLocal {
  format: TimelineInterchangeFormatDto;
  content: string;
  replaceExisting: boolean;
  fallbackFpsNum?: number | null;
  fallbackFpsDen?: number | null;
  dropFrame?: boolean | null;
}

export interface InterchangeDiffSummary {
  mode: "append" | "replace" | "new_sequence";
  addedClipCount: number;
  removedClipCount: number;
  changedClipCount: number;
  unchangedClipCount: number;
  markerDelta: number;
  addedClipNames: string[];
  removedClipNames: string[];
  changedClipNames: string[];
}

export interface InterchangeOfflineAsset {
  rawPath: string;
  normalizedLabel: string;
  clipName: string;
  trackLabel: string;
}

export interface InterchangeImportAnalysisOk {
  ok: true;
  parsedTimeline: TimelineSnapshotDto_Serialize;
  summary: InterchangeSummaryDto;
  totalDurationMs: number;
  fpsMismatch: boolean;
  dropFrameMismatch: boolean;
  currentFpsLabel: string;
  incomingFpsLabel: string;
  isNoOp: boolean;
  diff: InterchangeDiffSummary;
  offlineAssets: InterchangeOfflineAsset[];
}

export interface InterchangeImportAnalysisErr {
  ok: false;
  error: string;
}

export type InterchangeImportAnalysis = InterchangeImportAnalysisOk | InterchangeImportAnalysisErr;

export interface InterchangeHistoryEntry {
  id: string;
  timestamp: string;
  action: "export" | "import";
  outcome: "ok" | "error" | "noop";
  format: TimelineInterchangeFormatDto;
  title: string;
  modeLabel: string;
  clipCount: number;
  markerCount: number;
  transitionCount: number;
  warningCount: number;
  summaryText: string;
}

// ============================================================================
// Validation & Safe Text / Path / URI Helpers
// ============================================================================

function isControlChar(code: number): boolean {
  return (code >= 0x00 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f);
}

function isForbiddenTextCharCode(code: number): boolean {
  return isControlChar(code) || code === 0x2028 || code === 0x2029 || code === 0xfeff;
}

export function getUtf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

export function validateRawInterchangeDocument(raw: string, label: string): void {
  const bytes = getUtf8ByteLength(raw);
  if (bytes > MAX_INTERCHANGE_BYTES) {
    throw new Error(
      `${label} のサイズ (${bytes.toLocaleString()} bytes) が上限 (${MAX_INTERCHANGE_BYTES.toLocaleString()} bytes / 4 MiB) を超えています`,
    );
  }
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      throw new Error(`${label} に禁止された不可視文字または BOM が含まれています`);
    }
    if (isControlChar(code) && code !== 0x09 && code !== 0x0d && code !== 0x0a) {
      throw new Error(`${label} に禁止された制御文字が含まれています`);
    }
  }
}

export function validateFieldText(value: string, label: string, allowEmpty = false): string {
  if (value.length > MAX_INTERCHANGE_TEXT_CHARS) {
    throw new Error(
      `${label} の長さが上限 (${MAX_INTERCHANGE_TEXT_CHARS.toLocaleString()} 文字) を超えています`,
    );
  }
  for (let i = 0; i < value.length; i += 1) {
    if (isForbiddenTextCharCode(value.charCodeAt(i))) {
      throw new Error(`${label} に制御文字または不可視文字は使用できません`);
    }
  }
  if (!allowEmpty && value.trim().length === 0) {
    throw new Error(`${label} を空にすることはできません`);
  }
  return value;
}

export function validateStartTimecodeFrame(value: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error("開始タイムコードのフレーム番号は整数で指定してください");
  }
  if (value < 0 || value > MAX_START_TIMECODE_FRAME) {
    throw new Error(
      `開始タイムコードのフレーム番号は 0〜${MAX_START_TIMECODE_FRAME.toLocaleString()} の範囲で指定してください`,
    );
  }
  return value;
}

function validateSpeed(speed: number, label: string): number {
  if (!Number.isFinite(speed) || speed < MIN_SPEED_MULTIPLIER || speed > MAX_SPEED_MULTIPLIER) {
    throw new Error(
      `${label} の再生速度 (${String(speed)}) は ${MIN_SPEED_MULTIPLIER}〜${MAX_SPEED_MULTIPLIER} の有限値である必要があります`,
    );
  }
  return speed;
}

function isUnitSpeed(speed: number): boolean {
  return Math.abs(speed - 1.0) <= 1e-6;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0n ? 1n : x;
}

export function resolveEffectiveExportTimebase(
  timeline: TimelineSnapshotDto_Serialize,
  config: Pick<InterchangeExportConfig, "fpsNumOverride" | "fpsDenOverride" | "dropFrameOverride">,
): {
  rate: RationalFpsSpec;
  dropFrame: boolean;
  isOverride: boolean;
} {
  const seqRate = resolveRationalFps(timeline.fps, timeline.fpsNum, timeline.fpsDen);
  const seqDf = Boolean(timeline.dropFrameTimecode) && supportsDropFrame(seqRate);

  const hasFpsOverride = config.fpsNumOverride != null || config.fpsDenOverride != null;
  let rate = seqRate;
  if (hasFpsOverride) {
    const n = config.fpsNumOverride ?? 0;
    const d = config.fpsDenOverride ?? 0;
    if (!Number.isFinite(n) || !Number.isFinite(d) || n <= 0 || d <= 0) {
      throw new Error("フレームレートの分子・分母は正の有限整数で指定してください");
    }
    rate = normalizeRationalFps(Math.round(n), Math.round(d));
  }

  const dropFrame = config.dropFrameOverride ?? seqDf;
  if (dropFrame && !supportsDropFrame(rate)) {
    throw new Error(
      `フレームレート ${formatRationalFpsLabel(rate, false)} はドロップフレーム（DF）に対応していません`,
    );
  }

  const isOverride = !rationalFpsEquals(rate, seqRate) || dropFrame !== seqDf;
  return { rate, dropFrame, isOverride };
}

export function isIpcCompatibleExport(
  timeline: TimelineSnapshotDto_Serialize,
  config: InterchangeExportConfig,
): boolean {
  const { isOverride } = resolveEffectiveExportTimebase(timeline, config);
  if (isOverride) return false;
  if (!config.targetTrackIds || config.targetTrackIds.length === 0) return true;
  const eligibleTrackIds = timeline.tracks
    .filter((t) => t.kind !== "subtitle" && (config.includeAudio || !isAudioTrackKind(t.kind)))
    .map((t) => t.id);
  const selected = new Set(config.targetTrackIds);
  return (
    eligibleTrackIds.length > 0 &&
    eligibleTrackIds.every((id) => selected.has(id)) &&
    config.targetTrackIds.every((id) => eligibleTrackIds.includes(id))
  );
}

function isAudioTrackKind(kind: TrackKindDto): boolean {
  return kind === "audio_bgm" || kind === "audio_ambient" || kind === "audio_sfx";
}

function parseTrackKindStrict(raw: string): TrackKindDto {
  switch (raw) {
    case "video":
    case "audio_bgm":
    case "audio_ambient":
    case "audio_sfx":
    case "subtitle":
      return raw;
    default:
      throw new Error(`未対応のトラック種別です: '${raw}'`);
  }
}

function parseMarkerKindStrict(raw: string): TimelineMarkerKindDto {
  switch (raw) {
    case "manual":
    case "beat":
    case "section":
      return raw;
    default:
      throw new Error(`未対応のマーカー種別です: '${raw}'`);
  }
}

function parseTransitionKindStrict(raw: string): TransitionKindDto {
  switch (raw) {
    case "cross_dissolve":
    case "fade":
    case "dip_to_black":
    case "slide":
      return raw;
    default:
      throw new Error(`未対応のトランジション種別です: '${raw}'`);
  }
}

function hexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  throw new Error(`不正な 16 進パーセントエスケープ文字が含まれています`);
}

export function escapeMetaToken(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "%") out += "%25";
    else if (ch === "|") out += "%7C";
    else if (ch === ";") out += "%3B";
    else if (ch === "\r") out += "%0D";
    else if (ch === "\n") out += "%0A";
    else out += ch;
  }
  return out;
}

export function unescapeMetaToken(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x25 /* % */) {
      if (i + 2 >= raw.length) {
        throw new Error("メタデータのパーセントエスケープが途中で切れています");
      }
      const hi = hexNibble(raw.charCodeAt(i + 1));
      const lo = hexNibble(raw.charCodeAt(i + 2));
      bytes.push((hi << 4) | lo);
      i += 2;
    } else if (code < 0x80) {
      bytes.push(code);
    } else {
      // Preserve full Unicode scalar values (including surrogate pairs / emoji)
      const cp = raw.codePointAt(i);
      if (cp === undefined) {
        throw new Error("メタデータに不正な文字が含まれています");
      }
      const ch = String.fromCodePoint(cp);
      if (cp > 0xffff) {
        i += 1;
      }
      const encoded = UTF8_ENCODER.encode(ch);
      for (const b of encoded) bytes.push(b);
    }
  }
  let decoded: string;
  try {
    decoded = UTF8_DECODER.decode(new Uint8Array(bytes));
  } catch {
    throw new Error("メタデータに不正な UTF-8 バイト列が含まれています");
  }
  return validateFieldText(decoded, "メタデータ項目", true);
}

function encodeUriPathBytes(path: string, keepColon = true): string {
  const bytes = UTF8_ENCODER.encode(path);
  let out = "";
  for (const b of bytes) {
    const isAlnum =
      (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
    const isSafe =
      isAlnum ||
      b === 0x2d || // -
      b === 0x5f || // _
      b === 0x2e || // .
      b === 0x7e || // ~
      b === 0x2f || // /
      (keepColon && b === 0x3a); // :
    if (isSafe) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

function hasTraversalSegment(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return normalized.split("/").some((seg) => seg === "..");
}

function isWindowsDrivePath(path: string): boolean {
  return path.length >= 3 && /^[A-Za-z]:[\\/]/.test(path);
}

export function validateSourcePathSafety(raw: string, label = "素材パス"): string {
  const checked = validateFieldText(raw, label, false).trim();
  if (checked.includes("\0")) {
    throw new Error(`${label} に NUL 文字は使用できません`);
  }
  const lower = checked.toLowerCase();
  if (lower.startsWith("shitateya://")) {
    const rest = checked.slice("shitateya://".length);
    const decodedRest = rest.includes("%") ? unescapeMetaToken(rest) : rest;
    if (decodedRest.includes("\0") || hasTraversalSegment(decodedRest)) {
      throw new Error(`${label} にパストラバーサル ('..') または不正文字は使用できません`);
    }
    return checked;
  }
  if (lower.startsWith("file://")) {
    const rest = checked.slice("file://".length);
    let pathPart: string;
    if (rest.startsWith("/")) {
      pathPart = rest;
    } else if (rest.toLowerCase().startsWith("localhost/")) {
      pathPart = rest.slice("localhost".length);
    } else {
      throw new Error(
        `${label} の file:// URI はローカル（file:/// または file://localhost/）のみ許可されます`,
      );
    }
    const decoded = unescapeMetaToken(pathPart);
    if (decoded.includes("\0") || hasTraversalSegment(decoded)) {
      throw new Error(`${label} の file:// パスに不正な文字または '..' が含まれています`);
    }
    // Strip leading slash before Windows drive letter (file:///C:/foo -> C:/foo)
    if (/^\/[A-Za-z]:\//.test(decoded)) {
      return decoded.slice(1);
    }
    return decoded;
  }
  // Reject any URI scheme (http:, https:, ftp:, javascript:, data:, vbscript:, etc.) except Windows drive letter
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(checked);
  if (schemeMatch && !isWindowsDrivePath(checked)) {
    throw new Error(`${label} の未対応 URI スキームです: '${schemeMatch[1]}:'`);
  }
  if (checked.startsWith("\\\\")) {
    // Reject UNC network paths for safety
    throw new Error(`${label} に UNC ネットワークパスは使用できません`);
  }
  const decoded = checked.includes("%") ? unescapeMetaToken(checked) : checked;
  if (decoded.includes("\0") || hasTraversalSegment(decoded)) {
    throw new Error(`${label} にパストラバーサル ('..') は使用できません`);
  }
  return decoded;
}

function sourcePathToFcpxmlSrc(path: string): string {
  const checked = validateFieldText(path, "素材パス", false);
  const lower = checked.toLowerCase();
  if (lower.startsWith("shitateya://")) {
    return checked;
  }
  if (lower.startsWith("file://")) {
    const normalized = validateSourcePathSafety(checked, "素材パス");
    return normalized.startsWith("/")
      ? `file://${encodeUriPathBytes(normalized, true)}`
      : `file:///${encodeUriPathBytes(normalized.replace(/\\/g, "/"), true)}`;
  }
  if (checked.includes("://")) {
    throw new Error(`未対応の素材 URI スキームです: '${checked}'`);
  }
  if (checked.startsWith("/")) {
    return `file://${encodeUriPathBytes(checked, true)}`;
  }
  if (isWindowsDrivePath(checked)) {
    return `file:///${encodeUriPathBytes(checked.replace(/\\/g, "/"), true)}`;
  }
  return encodeUriPathBytes(checked, false);
}

/**
 * Strips local filesystem paths, file:// URIs, percent-encoded absolute paths, and UNC paths
 * for safe public diagnostics reports & history logs.
 */
export function sanitizePublicPathText(raw: string): string {
  if (!raw) return "";
  let s = raw;
  // Percent-encoded file:///Users/... or file:///C:/... or /Users/...
  s = s.replace(/file:\/\/(?:localhost)?\/[^\s"',;|)]+/gi, (match) => {
    try {
      const dec = decodeURIComponent(match);
      const parts = dec.replace(/\\/g, "/").split("/").filter(Boolean);
      const base = parts[parts.length - 1] || "asset";
      return `<local>/${base}`;
    } catch {
      return "<local>/asset";
    }
  });
  // UNC paths \\server\share\...
  s = s.replace(/\\\\[^\s"',;|)]+/g, (match) => {
    const parts = match.split("\\").filter(Boolean);
    const base = parts[parts.length - 1] || "asset";
    return `<network>/${base}`;
  });
  // Percent-encoded Windows drive paths (e.g. C%3A%2FUsers%2F...)
  s = s.replace(/[A-Za-z]%3[aA]%2[fF][^\s"',;|)]*/gi, () => "<local>/asset");
  // Windows drive paths C:\... or C:/...
  s = s.replace(/[A-Za-z]:[\\/][^\s"',;|)]+/g, (match) => {
    const parts = match.replace(/\\/g, "/").split("/").filter(Boolean);
    const base = parts[parts.length - 1] || "asset";
    return `<local>/${base}`;
  });
  // POSIX absolute paths (/Users/..., /home/..., /etc/..., /private/..., /usr/..., /tmp/..., /var/..., /mnt/..., /Volumes/...)
  s = s.replace(
    /(?:\/(?:Users|home|etc|private|usr|tmp|var|mnt|Volumes|opt|root))\/[^\s"',;|)]*/gi,
    (match) => {
      const parts = match.split("/").filter(Boolean);
      const base = parts[parts.length - 1] || "asset";
      return `<local>/${base}`;
    },
  );
  // Also catch percent-encoded POSIX absolute paths (%2FUsers%2F...)
  s = s.replace(
    /%2[fF](?:Users|home|etc|private|usr|tmp|var|mnt|Volumes|opt|root)%2[fF][^\s"',;|)]*/gi,
    () => {
      return "<local>/asset";
    },
  );
  return s;
}

export function sanitizeDownloadFilename(rawName: string, extension: string): string {
  const ext = extension.startsWith(".") ? extension.toLowerCase() : `.${extension.toLowerCase()}`;
  let cleaned = rawName.trim();
  // Strip any path prefix
  cleaned = cleaned.replace(/^.*[\\/]/, "");
  // Strip control chars, reserved chars, and traversal tokens
  let out = "";
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (isForbiddenTextCharCode(code)) continue;
    const ch = cleaned[i];
    if ('<>:"/\\|?*'.includes(ch)) continue;
    out += ch;
  }
  out = out.replace(/\.\.+/g, "_").replace(/^\.+/, "").trim();
  if (!out) {
    out = "timeline_interchange";
  }
  if (!out.toLowerCase().endsWith(ext)) {
    out = out.replace(/\.(edl|fcpxml|xml|json|md|csv)$/i, "");
    out = `${out || "timeline_interchange"}${ext}`;
  }
  return out;
}

export function neutralizeCsvFormulaCell(raw: string): string {
  const scrubbed = sanitizePublicPathText(raw)
    .replace(/\r\n/g, " ")
    .replace(/[\r\n]/g, " ");
  const firstNonSpace = scrubbed.trimStart()[0];
  const needsPrefix =
    scrubbed.startsWith("=") ||
    scrubbed.startsWith("+") ||
    scrubbed.startsWith("-") ||
    scrubbed.startsWith("@") ||
    scrubbed.startsWith("\t") ||
    scrubbed.startsWith("\r") ||
    firstNonSpace === "=" ||
    firstNonSpace === "+" ||
    firstNonSpace === "-" ||
    firstNonSpace === "@";
  const safe = needsPrefix ? `'${scrubbed}` : scrubbed;
  return `"${safe.replace(/"/g, '""')}"`;
}

// ============================================================================
// Strict SMPTE Timecode Parsing (including DF skipped-frame check)
// ============================================================================

export function parseTimecodeToFrameStrict(
  tc: string,
  rate: RationalFpsSpec,
  expectedDropFrame: boolean,
): number {
  validateFieldText(tc, "タイムコード", false);
  const trimmed = tc.trim();
  if (trimmed.length !== 11) {
    throw new Error(
      `不正なタイムコード形式です: '${trimmed}'（HH:MM:SS:FF または HH:MM:SS;FF が必要）`,
    );
  }
  const sep1 = trimmed[2];
  const sep2 = trimmed[5];
  const sep3 = trimmed[8];
  let isDfSep: boolean;
  if (sep1 === ":" && sep2 === ":" && sep3 === ":") {
    isDfSep = false;
  } else if (
    (sep1 === ";" && sep2 === ";" && sep3 === ";") ||
    (sep1 === ":" && sep2 === ":" && sep3 === ";")
  ) {
    isDfSep = true;
  } else {
    throw new Error(`不正なタイムコード区切り文字です: '${trimmed}'`);
  }

  if (isDfSep && !supportsDropFrame(rate)) {
    throw new Error(
      `フレームレート ${formatRationalFpsLabel(rate, false)} ではドロップフレーム表記 ';' は使用できません: '${trimmed}'`,
    );
  }
  if (expectedDropFrame && !isDfSep) {
    throw new Error(`DROP FRAME 設定とノンドロップ表記 ':' が矛盾しています: '${trimmed}'`);
  }
  if (!expectedDropFrame && isDfSep) {
    throw new Error(`NON-DROP FRAME 設定とドロップ表記 ';' が矛盾しています: '${trimmed}'`);
  }

  const parse2Digits = (s: string, label: string): number => {
    if (!/^\d{2}$/.test(s)) {
      throw new Error(`タイムコードの ${label} が数字 2 桁ではありません: '${trimmed}'`);
    }
    return Number.parseInt(s, 10);
  };

  const hh = parse2Digits(trimmed.slice(0, 2), "時");
  const mm = parse2Digits(trimmed.slice(3, 5), "分");
  const ss = parse2Digits(trimmed.slice(6, 8), "秒");
  const ff = parse2Digits(trimmed.slice(9, 11), "フレーム");

  const nominal = nominalIntFps(rate);
  if (mm >= 60) {
    throw new Error(`タイムコードの分 (${mm}) が 0〜59 の範囲外です: '${trimmed}'`);
  }
  if (ss >= 60) {
    throw new Error(`タイムコードの秒 (${ss}) が 0〜59 の範囲外です: '${trimmed}'`);
  }
  if (ff >= nominal) {
    throw new Error(
      `タイムコードのフレーム (${ff}) が名目 fps (${nominal}) の範囲外です: '${trimmed}'`,
    );
  }

  const totalMinutes = hh * 60 + mm;
  const rawFrame = (totalMinutes * 60 + ss) * nominal + ff;

  if (expectedDropFrame) {
    const dropFrames = nominal >= 60 ? 4 : 2;
    if (mm % 10 !== 0 && ss === 0 && ff < dropFrames) {
      throw new Error(`ドロップフレームの欠番タイムコードです（存在しない時刻）: '${trimmed}'`);
    }
    const dropped = dropFrames * (totalMinutes - Math.floor(totalMinutes / 10));
    return rawFrame - dropped;
  }
  return rawFrame;
}

function parseRationalFpsPair(raw: string): RationalFpsSpec {
  const parts = raw.trim().split("/");
  if (parts.length !== 2) {
    throw new Error(`不正な FPS 指定です: '${raw}'（分子/分母が必要）`);
  }
  if (!/^\d+$/.test(parts[0].trim()) || !/^\d+$/.test(parts[1].trim())) {
    throw new Error(`FPS の分子・分母が正の整数ではありません: '${raw}'`);
  }
  const num = Number.parseInt(parts[0].trim(), 10);
  const den = Number.parseInt(parts[1].trim(), 10);
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0) {
    throw new Error(`FPS はゼロ除算不可かつ正の有限整数である必要があります: '${raw}'`);
  }
  return normalizeRationalFps(num, den);
}

// ============================================================================
// Metadata Helpers
// ============================================================================

function sanitizeReelName(raw: string): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 8)
    .toUpperCase();
  return cleaned.length > 0 ? cleaned : DEFAULT_REEL_NAME;
}

function hexToEdlLocColor(hex: string): string {
  switch (hex.trim().toLowerCase()) {
    case "#ef4444":
    case "#e04f5f":
      return "RED";
    case "#22c55e":
    case "#2fbf71":
      return "GREEN";
    case "#3b82f6":
    case "#2b7fff":
      return "BLUE";
    case "#f59e0b":
    case "#e5c138":
      return "YELLOW";
    case "#ec4899":
    case "#e86ba8":
      return "MAGENTA";
    case "#f8fafc":
    case "#ffffff":
      return "WHITE";
    default:
      return "CYAN";
  }
}

function edlLocColorToHex(color: string): string {
  switch (color.trim().toUpperCase()) {
    case "RED":
      return "#ef4444";
    case "GREEN":
      return "#22c55e";
    case "BLUE":
      return "#3b82f6";
    case "YELLOW":
      return "#f59e0b";
    case "MAGENTA":
      return "#ec4899";
    case "WHITE":
      return "#f8fafc";
    default:
      return DEFAULT_MARKER_COLOR_HEX;
  }
}

function formatFcpxmlFormatName(height: number, rate: RationalFpsSpec): string {
  const norm = normalizeRationalFps(rate.num, rate.den);
  let tag = `${nominalIntFps(norm)}`;
  if (norm.num === 24_000 && norm.den === 1_001) tag = "2398";
  else if (norm.num === 30_000 && norm.den === 1_001) tag = "2997";
  else if (norm.num === 60_000 && norm.den === 1_001) tag = "5994";
  else if (norm.den === 1) tag = `${norm.num}`;
  return `FFVideoFormat${height}p${tag}`;
}

function formatReducedRationalSec(numer: bigint, denom: bigint): string {
  if (denom === 0n) throw new Error("有理数時刻の分母が 0 です");
  if (numer === 0n) return "0s";
  const g = gcdBigInt(numer, denom);
  const n = numer / g;
  const d = denom / g;
  return d === 1n ? `${n}s` : `${n}/${d}s`;
}

function formatFcpxmlFramesSec(frames: number, rate: RationalFpsSpec): string {
  const norm = normalizeRationalFps(rate.num, rate.den);
  return formatReducedRationalSec(
    BigInt(Math.max(0, Math.round(frames))) * BigInt(norm.den),
    BigInt(norm.num),
  );
}

function formatFcpxmlMsSec(ms: number): string {
  return formatReducedRationalSec(BigInt(Math.max(0, Math.round(ms))), 1000n);
}

function xmlEscape(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function extractClipSpeed(
  clip: TimelineClipDto_Serialize,
  speedRamps: SpeedRampSpecDto[] | undefined,
): { speed: number; ramp: SpeedRampSpecDto | null } {
  const ramp = speedRamps?.find((r) => r.clipId === clip.id) ?? null;
  if (ramp && ramp.segments.length > 0) {
    let totalOut = 0;
    let totalSrc = 0;
    for (const seg of ramp.segments) {
      const outMs = seg.endMs - seg.startMs;
      if (!Number.isFinite(outMs) || outMs <= 0) {
        throw new Error(`クリップ '${clip.name}' の速度ランプ区間が不正です`);
      }
      const sp = validateSpeed(seg.speed ?? 1, clip.name);
      totalOut += outMs;
      totalSrc += outMs * sp;
    }
    const avg = totalOut > 0 ? totalSrc / totalOut : 1.0;
    return { speed: validateSpeed(avg, clip.name), ramp };
  }
  const speedFx = clip.effects.find((fx) => fx.kind === "speed");
  const rawSpeed = speedFx?.intensity ?? 1.0;
  return { speed: validateSpeed(rawSpeed, clip.name), ramp: null };
}

function makeDefaultClip(params: {
  id: string;
  name: string;
  sourcePath: string;
  startFrame: number;
  durationFrames: number;
  sourceInFrame: number;
  rate: RationalFpsSpec;
  speed?: number;
}): TimelineClipDto_Serialize {
  if (!Number.isFinite(params.durationFrames) || params.durationFrames <= 0) {
    throw new Error(`クリップ '${params.name}' の尺は 1 フレーム以上必要です`);
  }
  if (!Number.isFinite(params.startFrame) || params.startFrame < 0) {
    throw new Error(`クリップ '${params.name}' の開始フレームが負数です`);
  }
  if (!Number.isFinite(params.sourceInFrame) || params.sourceInFrame < 0) {
    throw new Error(`クリップ '${params.name}' の素材イン点が負数です`);
  }
  const startMs = timeMsForFrameIndexRational(params.startFrame, params.rate);
  const durationMs = durationMsForFrameSpanRational(
    params.startFrame,
    params.durationFrames,
    params.rate,
  );
  const sourceInMs = timeMsForFrameIndexRational(params.sourceInFrame, params.rate);
  const effects =
    params.speed != null && !isUnitSpeed(params.speed)
      ? [
          {
            id: `fx_speed_${params.id}`,
            kind: "speed" as const,
            enabled: true,
            intensity: validateSpeed(params.speed, params.name),
            secondary: null,
            colorHex: null,
          },
        ]
      : [];

  return {
    id: params.id,
    name: params.name,
    sourcePath: params.sourcePath,
    startMs,
    durationMs,
    sourceInMs,
    startFrame: params.startFrame,
    durationFrames: params.durationFrames,
    sourceInFrame: params.sourceInFrame,
    transform: {
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    transitionIn: null,
    keyframes: [],
    effects,
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
  };
}

function createTrack(id: string, name: string, kind: TrackKindDto): TimelineTrackDto_Serialize {
  return {
    id,
    name,
    kind,
    muted: false,
    solo: false,
    visible: true,
    volumeDb: 0,
    gainDb: 0,
    pan: 0,
    clips: [],
    subtitleCues: [],
  };
}

export function computeTimelineTotalDurationMs(tracks: TimelineTrackDto_Serialize[]): number {
  let maxEnd = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      maxEnd = Math.max(maxEnd, clip.startMs + clip.durationMs);
    }
    for (const cue of track.subtitleCues) {
      maxEnd = Math.max(maxEnd, cue.endMs);
    }
  }
  return maxEnd;
}

interface ExportableClip {
  trackOrder: number;
  trackId: string;
  trackName: string;
  trackKind: TrackKindDto;
  isAudio: boolean;
  clip: TimelineClipDto_Serialize;
  startFrame: number;
  durationFrames: number;
  sourceInFrame: number;
  speed: number;
  speedRamp: SpeedRampSpecDto | null;
}

function collectExportableData(
  timeline: TimelineSnapshotDto_Serialize,
  config: InterchangeExportConfig,
  rate: RationalFpsSpec,
  warnings: string[],
): {
  activeTracks: TimelineTrackDto_Serialize[];
  items: ExportableClip[];
  markers: TimelineMarkerDto_Serialize[];
  videoTrackCount: number;
  audioTrackCount: number;
} {
  const filterSet =
    config.targetTrackIds && config.targetTrackIds.length > 0
      ? new Set(config.targetTrackIds)
      : null;

  let subtitleSkipped = 0;
  const activeTracks: TimelineTrackDto_Serialize[] = [];
  const items: ExportableClip[] = [];
  let videoIdx = 0;
  let audioIdx = 0;
  let simplifiedEffectCount = 0;

  for (const track of timeline.tracks) {
    if (track.kind === "subtitle") {
      if (track.subtitleCues.length > 0) subtitleSkipped += 1;
      continue;
    }
    if (isAudioTrackKind(track.kind) && !config.includeAudio) {
      continue;
    }
    if (filterSet && !filterSet.has(track.id)) {
      continue;
    }
    validateFieldText(track.id, "トラック ID", false);
    validateFieldText(track.name, "トラック名", false);
    activeTracks.push(track);

    const isAudio = isAudioTrackKind(track.kind);
    const order = isAudio ? audioIdx++ : videoIdx++;

    for (const clip of track.clips) {
      validateFieldText(clip.id, "クリップ ID", false);
      validateFieldText(clip.name, "クリップ名", false);
      validateFieldText(clip.sourcePath, "素材パス", false);
      if (
        (!Number.isFinite(clip.durationMs) || clip.durationMs <= 0) &&
        (clip.durationFrames == null || clip.durationFrames <= 0)
      ) {
        throw new Error(`クリップ '${clip.name}' の尺が 0 以下です`);
      }

      const startFrame =
        clip.startFrame != null && Number.isFinite(clip.startFrame) && clip.startFrame >= 0
          ? Math.floor(clip.startFrame)
          : frameIndexForTimeMsRational(clip.startMs, rate);
      let durationFrames =
        clip.durationFrames != null &&
        Number.isFinite(clip.durationFrames) &&
        clip.durationFrames > 0
          ? Math.floor(clip.durationFrames)
          : frameIndexForTimeMsRational(clip.durationMs, rate);
      if (durationFrames <= 0) {
        warnings.push(
          `クリップ '${clip.name}' の尺 (${clip.durationMs}ms) が 1 フレーム未満のため 1 フレームへ切り上げました`,
        );
        durationFrames = 1;
      }
      const sourceInFrame =
        clip.sourceInFrame != null && Number.isFinite(clip.sourceInFrame) && clip.sourceInFrame >= 0
          ? Math.floor(clip.sourceInFrame)
          : frameIndexForTimeMsRational(clip.sourceInMs, rate);

      const { speed, ramp } = extractClipSpeed(clip, timeline.speedRamps);
      const nonSpeedEffects = clip.effects.filter((fx) => fx.kind !== "speed" && fx.enabled);
      if (nonSpeedEffects.length > 0 || clip.keyframes.length > 0) {
        simplifiedEffectCount += 1;
      }

      items.push({
        trackOrder: order,
        trackId: track.id,
        trackName: track.name,
        trackKind: track.kind,
        isAudio,
        clip,
        startFrame,
        durationFrames,
        sourceInFrame,
        speed,
        speedRamp: ramp,
      });
    }
  }

  if (items.length > MAX_INTERCHANGE_EVENTS) {
    throw new Error(
      `クリップ数 (${items.length}) が上限 (${MAX_INTERCHANGE_EVENTS.toLocaleString()}) を超えています`,
    );
  }

  // Match Rust Part 1 deterministic export order: (isAudio, trackOrder, startFrame, clip.id)
  items.sort((a, b) => {
    if (a.isAudio !== b.isAudio) return a.isAudio ? 1 : -1;
    if (a.trackOrder !== b.trackOrder) return a.trackOrder - b.trackOrder;
    if (a.startFrame !== b.startFrame) return a.startFrame - b.startFrame;
    return a.clip.id.localeCompare(b.clip.id);
  });

  if (subtitleSkipped > 0) {
    warnings.push(
      `字幕トラック (${subtitleSkipped} 件) は EDL/FCPXML 交換対象外のため除外されました（SRT 書き出しを利用してください）`,
    );
  }
  if (config.format === "edl" && videoIdx > 1) {
    warnings.push(
      `CMX 3600 EDL では複数映像トラック (${videoIdx} トラック) を補助メタデータ付きで出力します（外部ソフトでは V1 以外が簡易表示される場合があります）`,
    );
  }
  if (simplifiedEffectCount > 0) {
    warnings.push(
      `${simplifiedEffectCount} 件のクリップに含まれる特殊エフェクト／キーフレームは標準交換形式では簡易化・省略されます`,
    );
  }

  const markers: TimelineMarkerDto_Serialize[] = config.includeMarkers
    ? (timeline.markers ?? []).slice()
    : [];
  if (markers.length > MAX_INTERCHANGE_MARKERS) {
    throw new Error(
      `マーカー数 (${markers.length}) が上限 (${MAX_INTERCHANGE_MARKERS.toLocaleString()}) を超えています`,
    );
  }
  for (const m of markers) {
    validateFieldText(m.id, "マーカー ID", false);
    validateFieldText(m.label, "マーカー名", false);
    validateFieldText(m.colorHex, "マーカー色", false);
    if (!Number.isFinite(m.timeMs) || m.timeMs < 0) {
      throw new Error(`マーカー '${m.label}' の時刻が不正です`);
    }
  }

  return {
    activeTracks,
    items,
    markers,
    videoTrackCount: videoIdx,
    audioTrackCount: audioIdx,
  };
}

// ============================================================================
// Exporters (CMX 3600 EDL & FCPXML 1.11)
// ============================================================================

export function exportTimelineInterchangeLocal(
  timeline: TimelineSnapshotDto_Serialize,
  config: InterchangeExportConfig,
): InterchangeExportOutput {
  const title = validateFieldText(
    config.title.trim() || timeline.projectId || "Untitled",
    "タイトル",
  );
  const startTcFrame = validateStartTimecodeFrame(config.startTimecodeFrame);
  const { rate, dropFrame, isOverride } = resolveEffectiveExportTimebase(timeline, config);
  const hasTrackFilter =
    Boolean(config.targetTrackIds && config.targetTrackIds.length > 0) &&
    !isIpcCompatibleExport(timeline, config);

  const warnings: string[] = [];
  if (isOverride) {
    warnings.push(
      `シーケンス既定と異なる時間基準（${formatRationalFpsLabel(rate, dropFrame)}）でローカル互換出力します`,
    );
  }
  if (hasTrackFilter) {
    warnings.push("選択したトラックのみを対象にローカル互換出力します");
  }

  const { activeTracks, items, markers, videoTrackCount, audioTrackCount } = collectExportableData(
    timeline,
    config,
    rate,
    warnings,
  );

  let content: string;
  let transitionCount = 0;
  let speedModifiedCount = 0;

  if (config.format === "edl") {
    const out = buildEdlDocument({
      timeline,
      title,
      rate,
      dropFrame,
      startTcFrame,
      activeTracks,
      items,
      markers,
      warnings,
    });
    content = out.content;
    transitionCount = out.transitionCount;
    speedModifiedCount = out.speedModifiedCount;
  } else {
    const out = buildFcpxmlDocument({
      timeline,
      title,
      rate,
      dropFrame,
      startTcFrame,
      activeTracks,
      items,
      markers,
      warnings,
    });
    content = out.content;
    transitionCount = out.transitionCount;
    speedModifiedCount = out.speedModifiedCount;
  }

  validateRawInterchangeDocument(content, config.format === "edl" ? "EDL 出力" : "FCPXML 出力");

  let maxEndFrame = 0;
  for (const item of items) {
    maxEndFrame = Math.max(maxEndFrame, item.startFrame + item.durationFrames);
  }
  for (const m of markers) {
    maxEndFrame = Math.max(maxEndFrame, frameIndexForTimeMsRational(m.timeMs, rate));
  }
  const totalDurationMs = maxEndFrame > 0 ? timeMsForFrameIndexRational(maxEndFrame, rate) : 0;

  return {
    content,
    summary: {
      format: config.format,
      title,
      fpsNum: rate.num,
      fpsDen: rate.den,
      dropFrame,
      videoTrackCount,
      audioTrackCount,
      clipCount: items.length,
      markerCount: markers.length,
      transitionCount,
      speedModifiedCount,
      warnings,
    },
    totalDurationMs,
    mode: isOverride || hasTrackFilter ? "local-override" : "ipc-compatible",
  };
}

function buildEdlDocument(params: {
  timeline: TimelineSnapshotDto_Serialize;
  title: string;
  rate: RationalFpsSpec;
  dropFrame: boolean;
  startTcFrame: number;
  activeTracks: TimelineTrackDto_Serialize[];
  items: ExportableClip[];
  markers: TimelineMarkerDto_Serialize[];
  warnings: string[];
}): { content: string; transitionCount: number; speedModifiedCount: number } {
  const { timeline, title, rate, dropFrame, startTcFrame, activeTracks, items, markers, warnings } =
    params;
  const lines: string[] = [];
  lines.push(`TITLE: ${title}`);
  lines.push(`FCM: ${dropFrame ? "DROP FRAME" : "NON-DROP FRAME"}`);
  lines.push(`* SHITATEYA_FPS: ${rate.num}/${rate.den}`);
  lines.push(`* SHITATEYA_SIZE: ${timeline.width}x${timeline.height}`);
  if (startTcFrame > 0) {
    lines.push(`* SHITATEYA_START_FRAME: ${startTcFrame}`);
  }
  for (const track of activeTracks) {
    lines.push(
      `* SHITATEYA_TRACK: ${escapeMetaToken(track.id)}|${escapeMetaToken(track.name)}|${track.kind}`,
    );
  }
  lines.push("");

  let transitionCount = 0;
  let speedModifiedCount = 0;
  let clampedTransitionWarned = false;
  let speedRampWarned = false;

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const eventNum = String(idx + 1).padStart(3, "0");
    const reel = sanitizeReelName(item.clip.name).padEnd(8, " ");
    const channel = (
      item.isAudio
        ? item.trackOrder === 0
          ? "A"
          : `A${item.trackOrder + 1}`
        : item.trackOrder === 0
          ? "V"
          : `V${item.trackOrder + 1}`
    ).padEnd(5, " ");

    let editCol = "C       ";
    let transitionMeta: string | null = null;
    if (item.clip.transitionIn) {
      transitionCount += 1;
      const rawTrFrames = Math.max(
        1,
        frameIndexForTimeMsRational(item.clip.transitionIn.durationMs, rate),
      );
      if (rawTrFrames > 999 && !clampedTransitionWarned) {
        clampedTransitionWarned = true;
        warnings.push(
          "CMX 3600 EDL のディゾルブ尺は 999 フレーム上限に丸められます（詳細尺は補助メタデータで保持）",
        );
      }
      const trFrames = Math.min(999, rawTrFrames);
      editCol = `D    ${String(trFrames).padStart(3, "0")}`;
      transitionMeta = `${item.clip.transitionIn.kind}|${item.clip.transitionIn.durationMs}`;
    }

    const recInFrame = startTcFrame + item.startFrame;
    const recOutFrame = recInFrame + item.durationFrames;
    const srcDurFrames = Math.max(1, Math.round(item.durationFrames * item.speed));
    const srcOutFrame = item.sourceInFrame + srcDurFrames;

    const srcInTc = formatTimecodeForFrameRational(item.sourceInFrame, rate, dropFrame);
    const srcOutTc = formatTimecodeForFrameRational(srcOutFrame, rate, dropFrame);
    const recInTc = formatTimecodeForFrameRational(recInFrame, rate, dropFrame);
    const recOutTc = formatTimecodeForFrameRational(recOutFrame, rate, dropFrame);

    lines.push(
      `${eventNum}  ${reel} ${channel} ${editCol} ${srcInTc} ${srcOutTc} ${recInTc} ${recOutTc}`,
    );

    if (item.speedRamp || !isUnitSpeed(item.speed)) {
      speedModifiedCount += 1;
    }
    if (!isUnitSpeed(item.speed)) {
      const m2Fps = ((rate.num / rate.den) * item.speed).toFixed(3).padStart(7, "0");
      lines.push(`M2   ${reel} ${m2Fps}                ${srcInTc}`);
    }
    lines.push(`* FROM CLIP NAME: ${item.clip.name}`);
    lines.push(`* SOURCE FILE: ${item.clip.sourcePath}`);
    lines.push(
      `* SHITATEYA_CLIP: ${escapeMetaToken(item.clip.id)}|${escapeMetaToken(item.trackId)}|${item.startFrame}|${item.durationFrames}|${item.sourceInFrame}|${item.speed}`,
    );
    if (item.speedRamp && item.speedRamp.segments.length > 0) {
      if (!speedRampWarned) {
        speedRampWarned = true;
        warnings.push(
          "速度ランプは外部の素の EDL では一定速度（M2）へ簡易化されます（Shitateya 往復時は補助メタデータで保持）",
        );
      }
      const segs = item.speedRamp.segments
        .map((s) => `${s.startMs}:${s.endMs}:${s.speed}`)
        .join(",");
      lines.push(`* SHITATEYA_SPEED_RAMP: ${segs}`);
    }
    if (transitionMeta) {
      lines.push(`* SHITATEYA_TRANSITION: ${transitionMeta}`);
    }
  }

  for (const marker of markers) {
    const markerFrame = startTcFrame + frameIndexForTimeMsRational(marker.timeMs, rate);
    const tc = formatTimecodeForFrameRational(markerFrame, rate, dropFrame);
    const locColor = hexToEdlLocColor(marker.colorHex);
    lines.push(`* COMMENT: ${marker.label}`);
    lines.push(`* LOC: ${tc} ${locColor} ${marker.label}`);
    lines.push(
      `* SHITATEYA_MARKER: ${marker.timeMs}|${marker.kind ?? "manual"}|${escapeMetaToken(marker.colorHex)}|${escapeMetaToken(marker.id)}|${escapeMetaToken(marker.label)}|${marker.beatInBar ?? ""}|${marker.barNumber ?? ""}`,
    );
  }

  return {
    content: `${lines.join("\n")}\n`,
    transitionCount,
    speedModifiedCount,
  };
}

function buildFcpxmlDocument(params: {
  timeline: TimelineSnapshotDto_Serialize;
  title: string;
  rate: RationalFpsSpec;
  dropFrame: boolean;
  startTcFrame: number;
  activeTracks: TimelineTrackDto_Serialize[];
  items: ExportableClip[];
  markers: TimelineMarkerDto_Serialize[];
  warnings: string[];
}): { content: string; transitionCount: number; speedModifiedCount: number } {
  const { timeline, title, rate, dropFrame, startTcFrame, activeTracks, items, markers } = params;
  const assetIds = new Map<string, string>();
  const assets: { id: string; name: string; src: string; hasVideo: boolean; hasAudio: boolean }[] =
    [];

  for (const item of items) {
    const srcUri = sourcePathToFcpxmlSrc(item.clip.sourcePath);
    const existing = assets.find((a) => a.src === srcUri);
    if (existing) {
      assetIds.set(item.clip.sourcePath, existing.id);
      if (item.isAudio) existing.hasAudio = true;
      else existing.hasVideo = true;
    } else {
      const aid = `r${assets.length + 2}`;
      assetIds.set(item.clip.sourcePath, aid);
      assets.push({
        id: aid,
        name: item.clip.name,
        src: srcUri,
        hasVideo: !item.isAudio,
        hasAudio: item.isAudio,
      });
    }
  }

  const primary = items
    .filter((i) => !i.isAudio && i.trackOrder === 0)
    .sort((a, b) => a.startFrame - b.startFrame || a.clip.id.localeCompare(b.clip.id));
  const connected = items.filter((i) => i.isAudio || i.trackOrder > 0);

  let maxEndFrame = 0;
  for (const i of items) maxEndFrame = Math.max(maxEndFrame, i.startFrame + i.durationFrames);
  for (const m of markers) {
    maxEndFrame = Math.max(maxEndFrame, frameIndexForTimeMsRational(m.timeMs, rate) + 1);
  }

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(`<fcpxml version="${SUPPORTED_FCPXML_VERSION}">`);
  lines.push("  <resources>");
  lines.push(
    `    <format id="r1" name="${xmlEscape(formatFcpxmlFormatName(timeline.height, rate))}" frameDuration="${formatReducedRationalSec(BigInt(rate.den), BigInt(rate.num))}" width="${timeline.width}" height="${timeline.height}"/>`,
  );
  for (const a of assets) {
    lines.push(
      `    <asset id="${a.id}" name="${xmlEscape(a.name)}" src="${xmlEscape(a.src)}" hasVideo="${a.hasVideo ? "1" : "0"}" hasAudio="${a.hasAudio ? "1" : "0"}" format="r1"/>`,
    );
  }
  lines.push("  </resources>");
  lines.push("  <library>");
  lines.push(`    <event name="${xmlEscape(title)}">`);
  lines.push(`      <project name="${xmlEscape(title)}">`);
  lines.push(
    `        <sequence format="r1" duration="${formatFcpxmlFramesSec(maxEndFrame, rate)}" tcStart="${formatFcpxmlFramesSec(startTcFrame, rate)}" tcFormat="${dropFrame ? "DF" : "NDF"}">`,
  );
  // Store active track list safely inside sequence note so empty tracks roundtrip too
  if (activeTracks.length > 0) {
    const trackMeta = activeTracks
      .map((t) => `${escapeMetaToken(t.id)}:${escapeMetaToken(t.name)}:${t.kind}`)
      .join(",");
    lines.push(`          <note>SHITATEYA_TRACKS:${xmlEscape(trackMeta)}</note>`);
  }
  lines.push("          <spine>");

  let transitionCount = 0;
  let speedModifiedCount = 0;
  let attachedConnected = false;
  let attachedMarkers = false;
  let cursorFrame = 0;

  const writeMarker = (indent: string, m: TimelineMarkerDto_Serialize) => {
    const startSec = formatFcpxmlMsSec(m.timeMs);
    const frameDur = formatFcpxmlFramesSec(1, rate);
    const note = `shitateya_marker:${Math.round(m.timeMs)}|${m.kind ?? "manual"}|${escapeMetaToken(m.colorHex)}|${escapeMetaToken(m.id)}|${m.beatInBar ?? ""}|${m.barNumber ?? ""}`;
    lines.push(
      `${indent}<marker start="${startSec}" duration="${frameDur}" value="${xmlEscape(m.label)}" note="${xmlEscape(note)}"/>`,
    );
  };

  const writeTimeMap = (indent: string, item: ExportableClip) => {
    if (item.speedRamp && item.speedRamp.segments.length > 0) {
      lines.push(`${indent}<timeMap>`);
      lines.push(`${indent}  <timept time="0s" value="0s" interp="linear"/>`);
      let srcAccUs = 0n;
      for (const seg of item.speedRamp.segments) {
        const durMs = Math.max(0, seg.endMs - seg.startMs);
        const deltaUs = BigInt(Math.round(durMs * 1000 * (seg.speed ?? 1)));
        srcAccUs += deltaUs;
        lines.push(
          `${indent}  <timept time="${formatFcpxmlMsSec(seg.endMs)}" value="${formatReducedRationalSec(srcAccUs, 1_000_000n)}" interp="linear"/>`,
        );
      }
      lines.push(`${indent}</timeMap>`);
    } else if (!isUnitSpeed(item.speed)) {
      const outUs =
        (BigInt(item.durationFrames) * BigInt(rate.den) * 1_000_000n + BigInt(rate.num) / 2n) /
        BigInt(rate.num);
      const srcUs = BigInt(Math.max(1, Math.round(Number(outUs) * item.speed)));
      lines.push(`${indent}<timeMap>`);
      lines.push(`${indent}  <timept time="0s" value="0s" interp="linear"/>`);
      lines.push(
        `${indent}  <timept time="${formatReducedRationalSec(outUs, 1_000_000n)}" value="${formatReducedRationalSec(srcUs, 1_000_000n)}" interp="linear"/>`,
      );
      lines.push(`${indent}</timeMap>`);
    }
  };

  const formatSignedFcpxmlFramesSec = (signedFrames: number): string => {
    if (signedFrames < 0) {
      return `-${formatFcpxmlFramesSec(-signedFrames, rate)}`;
    }
    return formatFcpxmlFramesSec(signedFrames, rate);
  };

  const formatClipNote = (item: ExportableClip, includeTransition: boolean): string => {
    let note = `shitateya_clip:${escapeMetaToken(item.clip.id)}|${escapeMetaToken(item.trackId)}|${escapeMetaToken(item.trackName)}|${item.trackKind}|${item.startFrame}|${item.durationFrames}|${item.sourceInFrame}`;
    if (includeTransition && item.clip.transitionIn) {
      note += `;tr:${item.clip.transitionIn.kind}|${item.clip.transitionIn.durationMs}`;
    }
    return note;
  };

  const writeConnectedClip = (
    indent: string,
    item: ExportableClip,
    anchorStartFrame: number,
    anchorAbsStartFrame: number,
  ) => {
    const ref = assetIds.get(item.clip.sourcePath) ?? "r2";
    const lane = item.isAudio ? -(item.trackOrder + 1) : item.trackOrder;
    // FCPXML 1.11 rule: child offset = anchor.start + (child_abs_start - anchor_abs_start)
    const relOffsetFrames = anchorStartFrame + (item.startFrame - anchorAbsStartFrame);
    const role = `${item.trackKind}.${item.trackId}`;
    if (item.clip.transitionIn) transitionCount += 1;
    if (item.speedRamp || !isUnitSpeed(item.speed)) speedModifiedCount += 1;
    const note = formatClipNote(item, true);
    lines.push(
      `${indent}<asset-clip ref="${ref}" lane="${lane}" name="${xmlEscape(item.clip.name)}" offset="${formatSignedFcpxmlFramesSec(relOffsetFrames)}" start="${formatFcpxmlFramesSec(item.sourceInFrame, rate)}" duration="${formatFcpxmlFramesSec(item.durationFrames, rate)}" role="${xmlEscape(role)}">`,
    );
    lines.push(`${indent}  <note>${xmlEscape(note)}</note>`);
    writeTimeMap(`${indent}  `, item);
    lines.push(`${indent}</asset-clip>`);
  };

  const writePrimaryClip = (item: ExportableClip, attachExtras: boolean) => {
    const ref = assetIds.get(item.clip.sourcePath) ?? "r2";
    const clipOffset = startTcFrame + item.startFrame;
    const role = `${item.trackKind}.${item.trackId}`;
    if (item.speedRamp || !isUnitSpeed(item.speed)) speedModifiedCount += 1;
    const note = formatClipNote(item, false);
    lines.push(
      `            <asset-clip ref="${ref}" name="${xmlEscape(item.clip.name)}" offset="${formatFcpxmlFramesSec(clipOffset, rate)}" start="${formatFcpxmlFramesSec(item.sourceInFrame, rate)}" duration="${formatFcpxmlFramesSec(item.durationFrames, rate)}" role="${xmlEscape(role)}">`,
    );
    lines.push(`              <note>${xmlEscape(note)}</note>`);
    writeTimeMap("              ", item);
    if (attachExtras) {
      if (!attachedConnected && connected.length > 0) {
        for (const c of connected) {
          writeConnectedClip("              ", c, item.sourceInFrame, item.startFrame);
        }
        attachedConnected = true;
      }
      if (!attachedMarkers && markers.length > 0) {
        for (const m of markers) writeMarker("              ", m);
        attachedMarkers = true;
      }
    }
    lines.push("            </asset-clip>");
  };

  for (const item of primary) {
    if (item.startFrame > cursorFrame) {
      const gapDur = item.startFrame - cursorFrame;
      const gapOffset = startTcFrame + cursorFrame;
      const needAttach =
        (!attachedConnected && connected.length > 0) || (!attachedMarkers && markers.length > 0);
      if (needAttach) {
        lines.push(
          `            <gap name="Gap" offset="${formatFcpxmlFramesSec(gapOffset, rate)}" duration="${formatFcpxmlFramesSec(gapDur, rate)}" start="0s">`,
        );
        if (!attachedConnected) {
          for (const c of connected) {
            writeConnectedClip("              ", c, 0, cursorFrame);
          }
          attachedConnected = true;
        }
        if (!attachedMarkers) {
          for (const m of markers) writeMarker("              ", m);
          attachedMarkers = true;
        }
        lines.push("            </gap>");
      } else {
        lines.push(
          `            <gap name="Gap" offset="${formatFcpxmlFramesSec(gapOffset, rate)}" duration="${formatFcpxmlFramesSec(gapDur, rate)}" start="0s"/>`,
        );
      }
      cursorFrame = item.startFrame;
    }

    if (item.clip.transitionIn) {
      transitionCount += 1;
      const trDurFrames = Math.max(
        1,
        frameIndexForTimeMsRational(item.clip.transitionIn.durationMs, rate),
      );
      lines.push(
        `            <transition name="${xmlEscape(item.clip.transitionIn.kind)}" offset="${formatFcpxmlFramesSec(startTcFrame + item.startFrame, rate)}" duration="${formatFcpxmlFramesSec(trDurFrames, rate)}">`,
      );
      lines.push(
        `              <note>shitateya_transition:${item.clip.transitionIn.kind}|${item.clip.transitionIn.durationMs}</note>`,
      );
      lines.push("            </transition>");
    }

    const needAttachHere =
      (!attachedConnected && connected.length > 0) || (!attachedMarkers && markers.length > 0);
    writePrimaryClip(item, needAttachHere);
    cursorFrame = Math.max(cursorFrame, item.startFrame + item.durationFrames);
  }

  // If no primary clips existed, emit a spine gap to hold connected clips and/or markers
  if ((!attachedConnected && connected.length > 0) || (!attachedMarkers && markers.length > 0)) {
    const gapDur = Math.max(1, maxEndFrame);
    lines.push(
      `            <gap name="Gap" offset="${formatFcpxmlFramesSec(startTcFrame, rate)}" duration="${formatFcpxmlFramesSec(gapDur, rate)}" start="0s">`,
    );
    if (!attachedConnected) {
      for (const c of connected) {
        writeConnectedClip("              ", c, 0, 0);
      }
    }
    if (!attachedMarkers) {
      for (const m of markers) writeMarker("              ", m);
    }
    lines.push("            </gap>");
  }

  lines.push("          </spine>");
  lines.push("        </sequence>");
  lines.push("      </project>");
  lines.push("    </event>");
  lines.push("  </library>");
  lines.push("</fcpxml>");

  return {
    content: `${lines.join("\n")}\n`,
    transitionCount,
    speedModifiedCount,
  };
}

// ============================================================================
// Pure TS Safe XML Parser (DTD / ENTITY / stylesheet / depth / node guards)
// ============================================================================

interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&([^;]*);|&/g, (_whole, body: string | undefined) => {
    if (body === undefined) {
      throw new Error("XML 内に不正な '&' があります");
    }
    switch (body) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        if (body.startsWith("#x") || body.startsWith("#X")) {
          const hex = body.slice(2);
          if (!/^[0-9A-Fa-f]+$/.test(hex)) {
            throw new Error(`不正な 16 進 XML 文字参照です: '&${body};'`);
          }
          const code = Number.parseInt(hex, 16);
          if (
            !Number.isFinite(code) ||
            code <= 0 ||
            code > 0x10ffff ||
            (code >= 0xd800 && code <= 0xdfff) ||
            isForbiddenTextCharCode(code)
          ) {
            throw new Error(`許可されていない XML 文字参照です: '&${body};'`);
          }
          return String.fromCodePoint(code);
        }
        if (body.startsWith("#")) {
          const dec = body.slice(1);
          if (!/^[0-9]+$/.test(dec)) {
            throw new Error(`不正な 10 進 XML 文字参照です: '&${body};'`);
          }
          const code = Number.parseInt(dec, 10);
          if (
            !Number.isFinite(code) ||
            code <= 0 ||
            code > 0x10ffff ||
            (code >= 0xd800 && code <= 0xdfff) ||
            isForbiddenTextCharCode(code)
          ) {
            throw new Error(`許可されていない XML 文字参照です: '&${body};'`);
          }
          return String.fromCodePoint(code);
        }
        throw new Error(`未対応の XML 実体参照です（XXE 防御）: '&${body};'`);
      }
    }
  });
}

function parseSafeXml(raw: string): XmlElement {
  validateRawInterchangeDocument(raw, "FCPXML 入力");
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith("<")) {
    throw new Error("選択形式は FCPXML ですが、入力が XML 形式ではありません");
  }

  // Reject dangerous declarations before tokenizing (case-insensitive check)
  if (/<!\s*(DOCTYPE|ENTITY|ATTLIST|NOTATION)\b/i.test(raw)) {
    throw new Error("セキュリティ防御のため DTD / ENTITY 宣言を含む XML は読み込めません");
  }
  if (/<\?\s*xml-stylesheet\b/i.test(raw)) {
    throw new Error("セキュリティ防御のため xml-stylesheet 処理命令を含む XML は読み込めません");
  }

  const len = raw.length;
  let pos = 0;
  let nodeCount = 0;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const isNameChar = (ch: string) => /[A-Za-z0-9_.:-]/.test(ch);
  const skipWs = () => {
    while (pos < len && /\s/.test(raw[pos])) pos += 1;
  };

  while (pos < len) {
    const lt = raw.indexOf("<", pos);
    if (lt === -1) {
      const tail = raw.slice(pos);
      if (stack.length === 0) {
        if (tail.trim().length > 0)
          throw new Error("XML ルート要素の外側に不正なテキストがあります");
        break;
      }
      stack[stack.length - 1].text += decodeXmlEntities(tail);
      break;
    }

    if (lt > pos) {
      const textChunk = raw.slice(pos, lt);
      if (stack.length > 0) {
        // Ignore pure formatting whitespace between elements so large indented FCPXML files never trip text limit
        if (textChunk.trim().length > 0) {
          const decoded = decodeXmlEntities(textChunk);
          const parent = stack[stack.length - 1];
          parent.text += decoded;
          if (parent.text.length > MAX_INTERCHANGE_TEXT_CHARS) {
            throw new Error(`XML テキスト長が上限 (${MAX_INTERCHANGE_TEXT_CHARS}) を超えています`);
          }
        }
      } else if (textChunk.trim().length > 0) {
        throw new Error("XML ルート要素の外側に不正なテキストがあります");
      }
    }

    pos = lt;
    if (raw.startsWith("<!--", pos)) {
      const end = raw.indexOf("-->", pos + 4);
      if (end === -1) throw new Error("XML コメントが閉じられていません");
      pos = end + 3;
      continue;
    }
    if (raw.startsWith("<![CDATA[", pos)) {
      const end = raw.indexOf("]]>", pos + 9);
      if (end === -1) throw new Error("XML CDATA が閉じられていません");
      if (stack.length > 0) {
        const cdataText = raw.slice(pos + 9, end);
        const parent = stack[stack.length - 1];
        parent.text += cdataText;
        if (parent.text.length > MAX_INTERCHANGE_TEXT_CHARS) {
          throw new Error(
            `XML CDATA テキスト長が上限 (${MAX_INTERCHANGE_TEXT_CHARS}) を超えています`,
          );
        }
      }
      pos = end + 3;
      continue;
    }
    if (raw.startsWith("<?", pos)) {
      const end = raw.indexOf("?>", pos + 2);
      if (end === -1) throw new Error("XML 宣言／処理命令が閉じられていません");
      const pi = raw.slice(pos + 2, end).trim();
      if (!/^xml(\s|$)/i.test(pi)) {
        throw new Error(`未許可の XML 処理命令が含まれています: '<?${pi.slice(0, 24)}?>'`);
      }
      pos = end + 2;
      continue;
    }
    if (raw.startsWith("<!", pos)) {
      throw new Error("セキュリティ防御のため XML 宣言（<!...）は許可されません");
    }

    // Closing tag
    if (raw.startsWith("</", pos)) {
      pos += 2;
      const startName = pos;
      while (pos < len && isNameChar(raw[pos])) pos += 1;
      const tag = raw.slice(startName, pos);
      skipWs();
      if (raw[pos] !== ">") throw new Error(`XML 終了タグ '</${tag}' が不正です`);
      pos += 1;
      const open = stack.pop();
      if (!open || open.tag !== tag) {
        throw new Error(`XML タグの対応が一致しません: '</${tag}>'`);
      }
      if (stack.length === 0) {
        root = open;
      }
      continue;
    }

    // Opening tag
    pos += 1;
    const startName = pos;
    while (pos < len && isNameChar(raw[pos])) pos += 1;
    const tag = raw.slice(startName, pos);
    if (!tag) throw new Error("XML 要素名が空です");

    nodeCount += 1;
    if (nodeCount > MAX_XML_NODES) {
      throw new Error(`XML ノード数が上限 (${MAX_XML_NODES.toLocaleString()}) を超えています`);
    }
    if (stack.length + 1 > MAX_XML_DEPTH) {
      throw new Error(`XML 入れ子深さが上限 (${MAX_XML_DEPTH}) を超えています`);
    }

    const attrs: Record<string, string> = Object.create(null);
    let attrCount = 0;
    let selfClosing = false;

    while (pos < len) {
      skipWs();
      if (raw.startsWith("/>", pos)) {
        selfClosing = true;
        pos += 2;
        break;
      }
      if (raw[pos] === ">") {
        pos += 1;
        break;
      }
      const attrStart = pos;
      while (pos < len && isNameChar(raw[pos])) pos += 1;
      const attrName = raw.slice(attrStart, pos);
      if (!attrName) throw new Error(`XML 要素 '<${tag}>' に不正な属性があります`);
      if (attrName === "__proto__" || attrName === "constructor" || attrName === "prototype") {
        throw new Error(`XML 要素 '<${tag}>' に禁止された属性名が含まれています`);
      }
      attrCount += 1;
      if (attrCount > MAX_XML_ATTRS_PER_ELEMENT) {
        throw new Error(
          `XML 要素 '<${tag}>' の属性数が上限 (${MAX_XML_ATTRS_PER_ELEMENT}) を超えています`,
        );
      }
      if (Object.hasOwn(attrs, attrName)) {
        throw new Error(`XML 要素 '<${tag}>' に重複属性 '${attrName}' があります`);
      }
      skipWs();
      if (raw[pos] !== "=") throw new Error(`XML 属性 '${attrName}' に '=' がありません`);
      pos += 1;
      skipWs();
      const quote = raw[pos];
      if (quote !== '"' && quote !== "'") {
        throw new Error(`XML 属性 '${attrName}' の値が引用符で囲まれていません`);
      }
      pos += 1;
      const valEnd = raw.indexOf(quote, pos);
      if (valEnd === -1) throw new Error(`XML 属性 '${attrName}' の値が閉じられていません`);
      const decodedVal = decodeXmlEntities(raw.slice(pos, valEnd));
      if (decodedVal.length > MAX_INTERCHANGE_TEXT_CHARS) {
        throw new Error(`XML 属性 '${attrName}' の値が長すぎます`);
      }
      attrs[attrName] = decodedVal;
      pos = valEnd + 1;
    }

    const elem: XmlElement = { tag, attrs, children: [], text: "" };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(elem);
    } else if (root !== null) {
      throw new Error("XML ルート要素が複数存在します");
    }

    if (selfClosing) {
      if (stack.length === 0) root = elem;
    } else {
      stack.push(elem);
    }
  }

  if (stack.length > 0) {
    throw new Error(`XML 要素 '<${stack[stack.length - 1].tag}>' が閉じられていません`);
  }
  if (!root) {
    throw new Error("XML ルート要素が見つかりません");
  }
  return root;
}

function parseFcpxmlTimeSec(raw: string, label: string): { num: bigint; den: bigint } {
  validateFieldText(raw, label, false);
  const t = raw.trim();
  if (!t.endsWith("s")) {
    throw new Error(`${label} の末尾に 's' がありません: '${t}'`);
  }
  const body = t.slice(0, -1);
  if (body.includes("/")) {
    const parts = body.split("/");
    if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
      throw new Error(`${label} の有理数時刻が不正です: '${t}'`);
    }
    const num = BigInt(parts[0]);
    const den = BigInt(parts[1]);
    if (den <= 0n) throw new Error(`${label} の分母が 0 です: '${t}'`);
    const g = gcdBigInt(num, den);
    return { num: num / g, den: den / g };
  }
  if (!/^\d+(\.\d+)?$/.test(body)) {
    throw new Error(`${label} が非負の有限時刻ではありません: '${t}'`);
  }
  const dot = body.indexOf(".");
  if (dot === -1) {
    return { num: BigInt(body), den: 1n };
  }
  const intPart = body.slice(0, dot);
  const fracPart = body.slice(dot + 1);
  const den = 10n ** BigInt(fracPart.length);
  const num = BigInt(intPart + fracPart);
  const g = gcdBigInt(num, den);
  return { num: num / g, den: den / g };
}

function parseSignedFcpxmlTimeSec(raw: string, label: string): { num: bigint; den: bigint } {
  validateFieldText(raw, label, false);
  const t = raw.trim();
  if (t.startsWith("-")) {
    const pos = parseFcpxmlTimeSec(t.slice(1), label);
    return { num: -pos.num, den: pos.den };
  }
  return parseFcpxmlTimeSec(t, label);
}

function signedRationalSecToFrames(
  sec: { num: bigint; den: bigint },
  rate: RationalFpsSpec,
): number {
  const isNeg = sec.num < 0n;
  const absNum = (isNeg ? -sec.num : sec.num) * BigInt(rate.num);
  const den = sec.den * BigInt(rate.den);
  const rounded = Number((absNum + den / 2n) / den);
  if (!Number.isSafeInteger(rounded)) {
    throw new Error("フレーム変換が安全な整数範囲を超えました");
  }
  return isNeg ? -rounded : rounded;
}

function rationalSecToFrames(sec: { num: bigint; den: bigint }, rate: RationalFpsSpec): number {
  const num = sec.num * BigInt(rate.num);
  const den = sec.den * BigInt(rate.den);
  const rounded = (num + den / 2n) / den;
  const val = Number(rounded);
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new Error("フレーム変換が安全な整数範囲を超えました");
  }
  return val;
}

function rationalSecToMs(sec: { num: bigint; den: bigint }): number {
  const num = sec.num * 1000n;
  const rounded = (num + sec.den / 2n) / sec.den;
  const val = Number(rounded);
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new Error("ミリ秒変換が安全な整数範囲を超えました");
  }
  return val;
}

// ============================================================================
// Importers (CMX 3600 EDL & FCPXML 1.11)
// ============================================================================

interface PendingEdlEvent {
  channel: string;
  editType: string;
  dissolveFrames: number | null;
  srcInTc: string;
  srcOutTc: string;
  recInTc: string;
  recOutTc: string;
  clipName: string | null;
  sourcePath: string | null;
  clipIdOverride: string | null;
  trackIdOverride: string | null;
  startFrameOverride: number | null;
  durationFrameOverride: number | null;
  sourceInFrameOverride: number | null;
  speedOverride: number | null;
  speedRamp: SpeedRampSegmentDto[] | null;
  m2Fps: number | null;
  transitionOverride: { kind: TransitionKindDto; durationMs: number } | null;
}

function importEdlToTimelineLocal(
  raw: string,
  baseProjectId: string,
  baseWidth: number,
  baseHeight: number,
  options: InterchangeImportOptionsLocal,
): { timeline: TimelineSnapshotDto_Serialize; summary: InterchangeSummaryDto } {
  validateRawInterchangeDocument(raw, "EDL 入力");
  const trimmedHead = raw.trimStart();
  if (trimmedHead.startsWith("<?xml") || trimmedHead.startsWith("<fcpxml")) {
    throw new Error(
      "選択形式は EDL ですが、入力内容が XML（FCPXML）です。形式を FCPXML に切り替えてください",
    );
  }

  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let title = baseProjectId || "Imported EDL";
  let fcmDropFrame: boolean | null = null;
  let metaFps: RationalFpsSpec | null = null;
  let width = baseWidth || 1920;
  let height = baseHeight || 1080;
  let startTcFrame = 0;
  const declaredTracks: { id: string; name: string; kind: TrackKindDto }[] = [];
  const events: PendingEdlEvent[] = [];
  const markers: TimelineMarkerDto_Serialize[] = [];
  const pendingLocs: string[] = [];
  const warnings: string[] = [];

  let currentEvent: PendingEdlEvent | null = null;
  const flushEvent = () => {
    if (currentEvent) {
      events.push(currentEvent);
      currentEvent = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("TITLE:")) {
      title = validateFieldText(line.slice("TITLE:".length).trim(), "EDL タイトル", false);
      continue;
    }
    if (line.startsWith("FCM:")) {
      const fcm = line.slice("FCM:".length).trim().toUpperCase();
      if (fcm === "DROP FRAME") fcmDropFrame = true;
      else if (fcm === "NON-DROP FRAME") fcmDropFrame = false;
      else throw new Error(`未対応の FCM 指定です: '${fcm}'`);
      continue;
    }
    if (line.startsWith("*")) {
      const body = line.slice(1).trim();
      if (body.startsWith("SHITATEYA_FPS:")) {
        metaFps = parseRationalFpsPair(body.slice("SHITATEYA_FPS:".length));
      } else if (body.startsWith("SHITATEYA_SIZE:")) {
        const sizeParts = body.slice("SHITATEYA_SIZE:".length).trim().split("x");
        if (sizeParts.length === 2 && /^\d+$/.test(sizeParts[0]) && /^\d+$/.test(sizeParts[1])) {
          const w = Number.parseInt(sizeParts[0], 10);
          const h = Number.parseInt(sizeParts[1], 10);
          if (w > 0 && h > 0 && w <= 16384 && h <= 16384) {
            width = w;
            height = h;
          }
        }
      } else if (body.startsWith("SHITATEYA_START_FRAME:")) {
        const sf = Number(body.slice("SHITATEYA_START_FRAME:".length).trim());
        startTcFrame = validateStartTimecodeFrame(sf);
      } else if (body.startsWith("SHITATEYA_TRACK:")) {
        const toks = body.slice("SHITATEYA_TRACK:".length).trim().split("|");
        if (toks.length === 3) {
          declaredTracks.push({
            id: validateFieldText(unescapeMetaToken(toks[0]), "トラック ID", false),
            name: validateFieldText(unescapeMetaToken(toks[1]), "トラック名", false),
            kind: parseTrackKindStrict(toks[2].trim()),
          });
        }
      } else if (body.startsWith("FROM CLIP NAME:")) {
        if (currentEvent) {
          currentEvent.clipName = validateFieldText(
            body.slice("FROM CLIP NAME:".length).trim(),
            "クリップ名",
            false,
          );
        }
      } else if (body.startsWith("SOURCE FILE:")) {
        if (currentEvent) {
          const sp = validateSourcePathSafety(body.slice("SOURCE FILE:".length).trim(), "素材パス");
          currentEvent.sourcePath = sp;
        }
      } else if (body.startsWith("SHITATEYA_CLIP:")) {
        if (currentEvent) {
          const toks = body.slice("SHITATEYA_CLIP:".length).trim().split("|");
          if (toks.length !== 6) {
            throw new Error("SHITATEYA_CLIP メタデータの項目数が不正です");
          }
          currentEvent.clipIdOverride = validateFieldText(
            unescapeMetaToken(toks[0]),
            "クリップ ID",
            false,
          );
          currentEvent.trackIdOverride = validateFieldText(
            unescapeMetaToken(toks[1]),
            "トラック ID",
            false,
          );
          const sf = Number(toks[2]);
          const df = Number(toks[3]);
          const sif = Number(toks[4]);
          const sp = Number(toks[5]);
          if (!Number.isInteger(sf) || sf < 0)
            throw new Error("SHITATEYA_CLIP start_frame が不正です");
          if (!Number.isInteger(df) || df <= 0)
            throw new Error("SHITATEYA_CLIP duration_frames が不正です");
          if (!Number.isInteger(sif) || sif < 0)
            throw new Error("SHITATEYA_CLIP source_in_frame が不正です");
          currentEvent.startFrameOverride = sf;
          currentEvent.durationFrameOverride = df;
          currentEvent.sourceInFrameOverride = sif;
          currentEvent.speedOverride = validateSpeed(sp, currentEvent.clipName ?? "EDL clip");
        }
      } else if (body.startsWith("SHITATEYA_SPEED_RAMP:")) {
        if (currentEvent) {
          const segRaw = body.slice("SHITATEYA_SPEED_RAMP:".length).trim();
          if (segRaw) {
            const segs: SpeedRampSegmentDto[] = segRaw.split(",").map((part) => {
              const p = part.split(":");
              if (p.length !== 3) throw new Error("SHITATEYA_SPEED_RAMP 形式が不正です");
              const startMs = Number(p[0]);
              const endMs = Number(p[1]);
              const speed = validateSpeed(Number(p[2]), "速度ランプ");
              if (
                !Number.isFinite(startMs) ||
                !Number.isFinite(endMs) ||
                startMs < 0 ||
                endMs <= startMs
              ) {
                throw new Error("SHITATEYA_SPEED_RAMP の時刻区間が不正です");
              }
              return { startMs, endMs, speed };
            });
            currentEvent.speedRamp = segs;
          }
        }
      } else if (body.startsWith("SHITATEYA_TRANSITION:")) {
        if (currentEvent) {
          const toks = body.slice("SHITATEYA_TRANSITION:".length).trim().split("|");
          if (toks.length !== 2) throw new Error("SHITATEYA_TRANSITION 形式が不正です");
          const kind = parseTransitionKindStrict(toks[0].trim());
          const durMs = Number(toks[1]);
          if (!Number.isFinite(durMs) || durMs <= 0 || durMs > MAX_TRANSITION_DURATION_MS) {
            throw new Error("SHITATEYA_TRANSITION の尺が不正です");
          }
          currentEvent.transitionOverride = { kind, durationMs: Math.round(durMs) };
        }
      } else if (body.startsWith("SHITATEYA_MARKER:")) {
        const toks = body.slice("SHITATEYA_MARKER:".length).trim().split("|");
        if (toks.length !== 7) throw new Error("SHITATEYA_MARKER 形式が不正です");
        const timeMs = Number(toks[0]);
        if (!Number.isFinite(timeMs) || timeMs < 0) throw new Error("マーカー時刻が不正です");
        const kind = parseMarkerKindStrict(toks[1].trim());
        const colorHex = validateFieldText(unescapeMetaToken(toks[2]), "マーカー色", false);
        const id = validateFieldText(unescapeMetaToken(toks[3]), "マーカー ID", false);
        const label = validateFieldText(unescapeMetaToken(toks[4]), "マーカー名", false);
        const beatInBar = toks[5].trim() ? Number.parseInt(toks[5].trim(), 10) : undefined;
        const barNumber = toks[6].trim() ? Number.parseInt(toks[6].trim(), 10) : undefined;
        markers.push({
          id,
          timeMs: Math.round(timeMs),
          kind,
          colorHex,
          label,
          beatInBar: Number.isFinite(beatInBar) ? beatInBar : undefined,
          barNumber: Number.isFinite(barNumber) ? barNumber : undefined,
        });
        if (markers.length > MAX_INTERCHANGE_MARKERS) {
          throw new Error(
            `マーカー数が上限 (${MAX_INTERCHANGE_MARKERS.toLocaleString()}) を超えています`,
          );
        }
      } else if (body.startsWith("LOC:")) {
        // Fallback plain EDL LOC marker (handled only after loop if no SHITATEYA_MARKER follows)
        pendingLocs.push(body.slice("LOC:".length).trim());
      }
      continue;
    }

    if (line.startsWith("M2 ")) {
      if (currentEvent) {
        const m2Parts = line.split(/\s+/);
        if (m2Parts.length >= 3) {
          const fpsVal = Number.parseFloat(m2Parts[2]);
          if (!Number.isFinite(fpsVal) || fpsVal <= 0) {
            throw new Error(`M2 行の速度値が不正です: '${line}'`);
          }
          currentEvent.m2Fps = fpsVal;
        }
      }
      continue;
    }

    // Event line: 001  AX       V     C        00:00:00:00 00:00:05:00 00:00:00:00 00:00:05:00
    const evMatch =
      /^(\d{3,6})\s+(\S+)\s+([A-Za-z0-9/]+)\s+(C|D|W\d+)(?:\s+(\d{1,3}))?\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)$/.exec(
        line,
      );
    if (evMatch) {
      flushEvent();
      const dissolveFrames = evMatch[5] != null ? Number.parseInt(evMatch[5], 10) : null;
      currentEvent = {
        channel: evMatch[3].toUpperCase(),
        editType: evMatch[4].toUpperCase(),
        dissolveFrames:
          dissolveFrames != null && Number.isFinite(dissolveFrames) ? dissolveFrames : null,
        srcInTc: evMatch[6],
        srcOutTc: evMatch[7],
        recInTc: evMatch[8],
        recOutTc: evMatch[9],
        clipName: null,
        sourcePath: null,
        clipIdOverride: null,
        trackIdOverride: null,
        startFrameOverride: null,
        durationFrameOverride: null,
        sourceInFrameOverride: null,
        speedOverride: null,
        speedRamp: null,
        m2Fps: null,
        transitionOverride: null,
      };
      if (events.length >= MAX_INTERCHANGE_EVENTS) {
        throw new Error(
          `EDL イベント数が上限 (${MAX_INTERCHANGE_EVENTS.toLocaleString()}) を超えています`,
        );
      }
      continue;
    }

    // Unknown non-empty non-comment line
    if (!line.startsWith("AUD")) {
      throw new Error(`EDL 構文を解釈できません: '${line.slice(0, 64)}'`);
    }
  }
  flushEvent();

  // Resolve rational FPS
  const rate =
    metaFps ??
    (options.fallbackFpsNum && options.fallbackFpsDen
      ? normalizeRationalFps(options.fallbackFpsNum, options.fallbackFpsDen)
      : { num: 30, den: 1 });
  if (!Number.isFinite(rate.num) || !Number.isFinite(rate.den) || rate.num <= 0 || rate.den <= 0) {
    throw new Error("フレームレートが不正です");
  }
  const dropFrame = options.dropFrame ?? fcmDropFrame ?? false;
  if (dropFrame && !supportsDropFrame(rate)) {
    throw new Error(
      `フレームレート ${formatRationalFpsLabel(rate, false)} はドロップフレーム（DF）に対応していません`,
    );
  }
  if (fcmDropFrame !== null && options.dropFrame != null && fcmDropFrame !== options.dropFrame) {
    throw new Error("EDL ヘッダーの FCM 設定と指定したドロップフレーム設定が矛盾しています");
  }

  // Fallback plain EDL LOC markers when no SHITATEYA_MARKER lines existed
  if (markers.length === 0 && pendingLocs.length > 0) {
    for (let i = 0; i < pendingLocs.length; i += 1) {
      if (markers.length >= MAX_INTERCHANGE_MARKERS) {
        throw new Error(
          `マーカー数が上限 (${MAX_INTERCHANGE_MARKERS.toLocaleString()}) を超えています`,
        );
      }
      const m = /^(\S+)\s+(\S+)\s+(.+)$/.exec(pendingLocs[i]);
      if (!m) continue;
      const frame = parseTimecodeToFrameStrict(m[1], rate, dropFrame);
      const relFrame = Math.max(0, frame - startTcFrame);
      markers.push({
        id: `edl_loc_${i + 1}`,
        timeMs: timeMsForFrameIndexRational(relFrame, rate),
        kind: "manual",
        colorHex: edlLocColorToHex(m[2]),
        label: validateFieldText(m[3].trim(), "LOC マーカー名", false),
      });
    }
    if (markers.length > 0) {
      warnings.push("外部素 EDL の LOC マーカーを読み込みました（種類は手動マーカーとして復元）");
    }
  }

  // Build tracks
  const tracksById = new Map<string, TimelineTrackDto_Serialize>();
  const ensureTrack = (
    id: string,
    name: string,
    kind: TrackKindDto,
  ): TimelineTrackDto_Serialize => {
    const existing = tracksById.get(id);
    if (existing) return existing;
    const t = createTrack(id, name, kind);
    tracksById.set(id, t);
    return t;
  };
  for (const dt of declaredTracks) {
    ensureTrack(dt.id, dt.name, dt.kind);
  }

  const speedRamps: SpeedRampSpecDto[] = [];
  let transitionCount = 0;
  let speedModifiedCount = 0;
  let usedPlainFallback = false;

  for (let idx = 0; idx < events.length; idx += 1) {
    const ev = events[idx];
    const srcIn = parseTimecodeToFrameStrict(ev.srcInTc, rate, dropFrame);
    const srcOut = parseTimecodeToFrameStrict(ev.srcOutTc, rate, dropFrame);
    const recIn = parseTimecodeToFrameStrict(ev.recInTc, rate, dropFrame);
    const recOut = parseTimecodeToFrameStrict(ev.recOutTc, rate, dropFrame);
    if (recOut <= recIn) {
      throw new Error(
        `イベント ${idx + 1} の記録タイムコード尺が 0 以下です (${ev.recInTc} -> ${ev.recOutTc})`,
      );
    }
    if (srcOut <= srcIn) {
      throw new Error(
        `イベント ${idx + 1} の素材タイムコード尺が 0 以下です (${ev.srcInTc} -> ${ev.srcOutTc})`,
      );
    }

    const startFrame = ev.startFrameOverride ?? Math.max(0, recIn - startTcFrame);
    const durationFrames = ev.durationFrameOverride ?? recOut - recIn;
    const sourceInFrame = ev.sourceInFrameOverride ?? srcIn;

    let speed = ev.speedOverride ?? 1.0;
    if (ev.speedOverride == null && ev.m2Fps != null) {
      speed = validateSpeed(ev.m2Fps / (rate.num / rate.den), ev.clipName ?? `Event ${idx + 1}`);
      usedPlainFallback = true;
    }

    const isAudio = ev.channel.startsWith("A");
    const defaultTrackId =
      ev.channel === "V" ? "v1" : ev.channel === "A" ? "a1" : ev.channel.toLowerCase();
    const trackId = ev.trackIdOverride ?? defaultTrackId;
    const trackKind: TrackKindDto = isAudio ? "audio_bgm" : "video";
    const track = ensureTrack(trackId, trackId.toUpperCase(), trackKind);

    const clipId = ev.clipIdOverride ?? `edl_clip_${idx + 1}`;
    const clipName = ev.clipName ?? `EDL Clip ${idx + 1}`;
    const sourcePath = ev.sourcePath ?? `${sanitizeReelName(clipName)}.mov`;
    if (!ev.clipIdOverride) usedPlainFallback = true;

    const clip = makeDefaultClip({
      id: clipId,
      name: clipName,
      sourcePath,
      startFrame,
      durationFrames,
      sourceInFrame,
      rate,
      speed,
    });

    if (ev.transitionOverride) {
      clip.transitionIn = {
        kind: ev.transitionOverride.kind,
        durationMs: ev.transitionOverride.durationMs,
      };
      transitionCount += 1;
    } else if (ev.editType === "D" && ev.dissolveFrames && ev.dissolveFrames > 0) {
      clip.transitionIn = {
        kind: "cross_dissolve",
        durationMs: durationMsForFrameSpanRational(0, ev.dissolveFrames, rate),
      };
      transitionCount += 1;
    }

    if (ev.speedRamp && ev.speedRamp.length > 0) {
      speedRamps.push({ clipId: clip.id, segments: ev.speedRamp });
      speedModifiedCount += 1;
    } else if (!isUnitSpeed(speed)) {
      speedModifiedCount += 1;
    }

    track.clips.push(clip);
  }

  if (usedPlainFallback && events.length > 0) {
    warnings.push(
      "外部ソフト由来の素の EDL として取り込みました（詳細トラック種別や速度ランプは標準仕様の範囲で復元されます）",
    );
  }

  const tracks = Array.from(tracksById.values());
  let videoTrackCount = 0;
  let audioTrackCount = 0;
  for (const t of tracks) {
    t.clips.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
    if (isAudioTrackKind(t.kind)) audioTrackCount += 1;
    else if (t.kind === "video") videoTrackCount += 1;
  }

  const timeline: TimelineSnapshotDto_Serialize = {
    projectId: baseProjectId,
    width,
    height,
    fps: nominalIntFps(rate),
    fpsNum: rate.num,
    fpsDen: rate.den,
    dropFrameTimecode: dropFrame,
    totalDurationMs: computeTimelineTotalDurationMs(tracks),
    activeMixPreset: "full_mix",
    audibleTrackIds: tracks.filter((t) => !t.muted).map((t) => t.id),
    tracks,
    duckingRules: [],
    speedRamps,
    markers,
    revision: 1,
  };

  return {
    timeline,
    summary: {
      format: "edl",
      title,
      fpsNum: rate.num,
      fpsDen: rate.den,
      dropFrame,
      videoTrackCount,
      audioTrackCount,
      clipCount: events.length,
      markerCount: markers.length,
      transitionCount,
      speedModifiedCount,
      warnings,
    },
  };
}

function importEdlClean(
  raw: string,
  baseProjectId: string,
  baseWidth: number,
  baseHeight: number,
  options: InterchangeImportOptionsLocal,
): { timeline: TimelineSnapshotDto_Serialize; summary: InterchangeSummaryDto } {
  return importEdlToTimelineLocal(raw, baseProjectId, baseWidth, baseHeight, options);
}

function importFcpxmlToTimelineLocal(
  raw: string,
  baseProjectId: string,
  baseWidth: number,
  baseHeight: number,
  options: InterchangeImportOptionsLocal,
): { timeline: TimelineSnapshotDto_Serialize; summary: InterchangeSummaryDto } {
  const root = parseSafeXml(raw);
  if (root.tag !== "fcpxml") {
    throw new Error(`ルート要素が <fcpxml> ではありません: '<${root.tag}>'`);
  }
  const version = root.attrs.version;
  if (version !== SUPPORTED_FCPXML_VERSION) {
    throw new Error(
      `未対応の FCPXML バージョンです: '${version ?? "(未指定)"}'（${SUPPORTED_FCPXML_VERSION} のみ対応）`,
    );
  }

  const warnings: string[] = [];
  const resourcesEl = root.children.find((c) => c.tag === "resources");
  const formats = new Map<string, { rate: RationalFpsSpec; width: number; height: number }>();
  const assets = new Map<
    string,
    { name: string; src: string; hasVideo: boolean; hasAudio: boolean }
  >();

  if (resourcesEl) {
    for (const child of resourcesEl.children) {
      if (child.tag === "format" && child.attrs.id) {
        const fdRaw = child.attrs.frameDuration;
        if (!fdRaw)
          throw new Error(`FCPXML format '${child.attrs.id}' に frameDuration がありません`);
        const fd = parseFcpxmlTimeSec(fdRaw, "frameDuration");
        if (fd.num <= 0n) throw new Error(`frameDuration が 0 以下です: '${fdRaw}'`);
        const rate = normalizeRationalFps(Number(fd.den), Number(fd.num));
        const w = Number.parseInt(child.attrs.width || String(baseWidth || 1920), 10);
        const h = Number.parseInt(child.attrs.height || String(baseHeight || 1080), 10);
        formats.set(child.attrs.id, {
          rate,
          width: Number.isFinite(w) && w > 0 ? w : baseWidth || 1920,
          height: Number.isFinite(h) && h > 0 ? h : baseHeight || 1080,
        });
      } else if (child.tag === "asset" && child.attrs.id) {
        const name = validateFieldText(child.attrs.name || child.attrs.id, "asset name", false);
        const rawSrc = child.attrs.src || "";
        const src = rawSrc ? validateSourcePathSafety(rawSrc, "asset src") : `${name}.mov`;
        assets.set(child.attrs.id, {
          name,
          src,
          hasVideo: child.attrs.hasVideo !== "0",
          hasAudio: child.attrs.hasAudio === "1",
        });
      }
    }
  }

  const libraryEl = root.children.find((c) => c.tag === "library");
  const eventEl =
    libraryEl?.children.find((c) => c.tag === "event") ??
    root.children.find((c) => c.tag === "event");
  const projectEl =
    eventEl?.children.find((c) => c.tag === "project") ??
    root.children.find((c) => c.tag === "project");
  const sequenceEl = projectEl?.children.find((c) => c.tag === "sequence");
  if (!sequenceEl) {
    throw new Error("FCPXML 内に <sequence> 要素が見つかりません");
  }

  const title = validateFieldText(
    projectEl?.attrs.name || eventEl?.attrs.name || baseProjectId || "Imported FCPXML",
    "FCPXML タイトル",
    false,
  );
  const fmt = sequenceEl.attrs.format
    ? formats.get(sequenceEl.attrs.format)
    : formats.values().next().value;
  const rate =
    fmt?.rate ??
    (options.fallbackFpsNum && options.fallbackFpsDen
      ? normalizeRationalFps(options.fallbackFpsNum, options.fallbackFpsDen)
      : { num: 30, den: 1 });
  const width = fmt?.width ?? (baseWidth || 1920);
  const height = fmt?.height ?? (baseHeight || 1080);

  const tcFormat = (sequenceEl.attrs.tcFormat || "NDF").toUpperCase();
  const seqDropFrame = tcFormat === "DF";
  if (seqDropFrame && !supportsDropFrame(rate)) {
    throw new Error(
      `フレームレート ${formatRationalFpsLabel(rate, false)} はドロップフレーム（DF）に対応していません`,
    );
  }
  const dropFrame = options.dropFrame ?? seqDropFrame;
  const tcStartFrame = sequenceEl.attrs.tcStart
    ? rationalSecToFrames(parseFcpxmlTimeSec(sequenceEl.attrs.tcStart, "tcStart"), rate)
    : 0;

  const tracksById = new Map<string, TimelineTrackDto_Serialize>();
  const ensureTrack = (
    id: string,
    name: string,
    kind: TrackKindDto,
  ): TimelineTrackDto_Serialize => {
    const existing = tracksById.get(id);
    if (existing) return existing;
    const t = createTrack(id, name, kind);
    tracksById.set(id, t);
    return t;
  };

  // Restore declared tracks from sequence note if present
  for (const child of sequenceEl.children) {
    if (child.tag === "note" && child.text.startsWith("SHITATEYA_TRACKS:")) {
      const body = child.text.slice("SHITATEYA_TRACKS:".length).trim();
      if (body) {
        for (const item of body.split(",")) {
          const p = item.split(":");
          if (p.length === 3) {
            ensureTrack(
              unescapeMetaToken(p[0]),
              unescapeMetaToken(p[1]),
              parseTrackKindStrict(p[2]),
            );
          }
        }
      }
    }
  }

  const spineEl = sequenceEl.children.find((c) => c.tag === "spine");
  if (!spineEl) {
    throw new Error("FCPXML <sequence> 内に <spine> 要素が見つかりません");
  }

  const markers: TimelineMarkerDto_Serialize[] = [];
  const speedRamps: SpeedRampSpecDto[] = [];
  let clipCount = 0;
  let transitionCount = 0;
  let speedModifiedCount = 0;
  let pendingTransition: { kind: TransitionKindDto; durationMs: number } | null = null;
  let spineCursorFrame = 0;

  interface ParsedClipNoteMeta {
    clipId: string;
    trackId: string;
    trackName: string;
    trackKind: TrackKindDto;
    startFrame: number;
    durationFrames: number;
    sourceInFrame: number;
    transition: { kind: TransitionKindDto; durationMs: number } | null;
  }

  const parseClipNote = (noteText: string): ParsedClipNoteMeta | null => {
    const trimmedNote = noteText.trim();
    if (!trimmedNote.startsWith("shitateya_clip:")) return null;
    const body = trimmedNote.slice("shitateya_clip:".length);
    const trIdx = body.indexOf(";tr:");
    const mainPart = trIdx >= 0 ? body.slice(0, trIdx) : body;
    const trPart = trIdx >= 0 ? body.slice(trIdx + ";tr:".length) : null;
    const cols = mainPart.split("|");
    if (cols.length !== 7) {
      throw new Error("FCPXML の shitateya_clip note 形式が不正です");
    }
    const clipId = validateFieldText(unescapeMetaToken(cols[0]), "クリップ ID", false);
    const trackId = validateFieldText(unescapeMetaToken(cols[1]), "トラック ID", false);
    const trackName = validateFieldText(unescapeMetaToken(cols[2]), "トラック名", false);
    const trackKind = parseTrackKindStrict(cols[3].trim());
    const startFrame = Number(cols[4]);
    const durationFrames = Number(cols[5]);
    const sourceInFrame = Number(cols[6]);
    if (!Number.isInteger(startFrame) || startFrame < 0) {
      throw new Error("FCPXML note start_frame が不正です");
    }
    if (!Number.isInteger(durationFrames) || durationFrames <= 0) {
      throw new Error("FCPXML note duration_frames が不正です");
    }
    if (!Number.isInteger(sourceInFrame) || sourceInFrame < 0) {
      throw new Error("FCPXML note source_in_frame が不正です");
    }
    let transition: { kind: TransitionKindDto; durationMs: number } | null = null;
    if (trPart) {
      const trCols = trPart.split("|");
      if (trCols.length !== 2) {
        throw new Error("FCPXML note トランジション形式が不正です");
      }
      const kind = parseTransitionKindStrict(trCols[0].trim());
      const durMs = Number(trCols[1]);
      if (!Number.isInteger(durMs) || durMs <= 0 || durMs > MAX_TRANSITION_DURATION_MS) {
        throw new Error("FCPXML note トランジション尺が不正です");
      }
      transition = { kind, durationMs: durMs };
    }
    return {
      clipId,
      trackId,
      trackName,
      trackKind,
      startFrame,
      durationFrames,
      sourceInFrame,
      transition,
    };
  };

  const ingestMarker = (el: XmlElement) => {
    const startMs = el.attrs.start
      ? rationalSecToMs(parseFcpxmlTimeSec(el.attrs.start, "marker start"))
      : 0;
    const label = validateFieldText(el.attrs.value || "Marker", "マーカー名", false);
    const note = (el.attrs.note || "").trim();
    if (note.startsWith("shitateya_marker:")) {
      const cols = note.slice("shitateya_marker:".length).split("|");
      if (cols.length !== 6) {
        throw new Error("FCPXML の shitateya_marker note 形式が不正です");
      }
      const rawTime = Number(cols[0]);
      if (!Number.isFinite(rawTime) || !Number.isInteger(rawTime) || rawTime < 0) {
        throw new Error("FCPXML marker time_ms が非負整数ではありません");
      }
      const kind = parseMarkerKindStrict(cols[1].trim());
      const colorHex = validateFieldText(unescapeMetaToken(cols[2]), "マーカー色", false);
      const id = validateFieldText(unescapeMetaToken(cols[3]), "マーカー ID", false);
      const beatInBar = cols[4].trim() ? Number.parseInt(cols[4].trim(), 10) : undefined;
      const barNumber = cols[5].trim() ? Number.parseInt(cols[5].trim(), 10) : undefined;
      markers.push({
        id,
        timeMs: rawTime,
        kind,
        colorHex,
        label,
        beatInBar: Number.isFinite(beatInBar) ? beatInBar : undefined,
        barNumber: Number.isFinite(barNumber) ? barNumber : undefined,
      });
      return;
    }
    markers.push({
      id: `fcpxml_marker_${markers.length + 1}`,
      timeMs: startMs,
      kind: "manual",
      colorHex: DEFAULT_MARKER_COLOR_HEX,
      label,
    });
  };

  const ingestClip = (
    el: XmlElement,
    fallbackStartFrame: number,
    isConnected: boolean,
    anchorStartFrame = 0,
    anchorAbsStartFrame = 0,
  ) => {
    if (clipCount >= MAX_INTERCHANGE_EVENTS) {
      throw new Error(
        `FCPXML クリップ数が上限 (${MAX_INTERCHANGE_EVENTS.toLocaleString()}) を超えています`,
      );
    }
    const noteEl = el.children.find(
      (c) => c.tag === "note" && c.text.trim().startsWith("shitateya_clip:"),
    );
    const meta = noteEl ? parseClipNote(noteEl.text) : null;

    const refId = el.attrs.ref || "";
    const asset = assets.get(refId);
    const clipName = validateFieldText(
      el.attrs.name || asset?.name || `Clip ${clipCount + 1}`,
      "クリップ名",
      false,
    );
    const sourcePath = asset?.src
      ? validateSourcePathSafety(asset.src, "asset src")
      : validateSourcePathSafety(`${clipName}.mov`, "素材パス");

    const laneNum = el.attrs.lane != null ? Number.parseInt(el.attrs.lane, 10) : 0;
    const isAudio = laneNum < 0 || (asset ? !asset.hasVideo && asset.hasAudio : false);

    let parsedStartFrame: number;
    if (meta) {
      parsedStartFrame = meta.startFrame;
    } else if (el.attrs.offset) {
      if (isConnected) {
        // FCPXML 1.11 connected clip offset is relative to anchor.start:
        // child_abs_start = anchor_abs_start + (offset - anchor_start)
        const offsetFrames = signedRationalSecToFrames(
          parseSignedFcpxmlTimeSec(el.attrs.offset, "clip offset"),
          rate,
        );
        parsedStartFrame = Math.max(0, anchorAbsStartFrame + (offsetFrames - anchorStartFrame));
      } else {
        parsedStartFrame = Math.max(
          0,
          rationalSecToFrames(parseFcpxmlTimeSec(el.attrs.offset, "clip offset"), rate) -
            tcStartFrame,
        );
      }
    } else {
      parsedStartFrame = fallbackStartFrame;
    }
    const parsedDurFrames = meta
      ? meta.durationFrames
      : el.attrs.duration
        ? rationalSecToFrames(parseFcpxmlTimeSec(el.attrs.duration, "clip duration"), rate)
        : 0;
    if (parsedDurFrames <= 0) {
      throw new Error(`クリップ '${clipName}' の尺が 0 以下です`);
    }
    const parsedSrcInFrame = meta
      ? meta.sourceInFrame
      : el.attrs.start
        ? rationalSecToFrames(parseFcpxmlTimeSec(el.attrs.start, "clip start"), rate)
        : 0;

    let speed = 1.0;
    let parsedRamp: SpeedRampSegmentDto[] | null = null;
    const tm = el.children.find((c) => c.tag === "timeMap");
    const pts = tm?.children.filter((c) => c.tag === "timept") ?? [];
    if (pts.length >= 3) {
      const segs: SpeedRampSegmentDto[] = [];
      for (let i = 0; i < pts.length - 1; i += 1) {
        const t0 = rationalSecToMs(parseFcpxmlTimeSec(pts[i].attrs.time || "0s", "timept time"));
        const t1 = rationalSecToMs(
          parseFcpxmlTimeSec(pts[i + 1].attrs.time || "0s", "timept time"),
        );
        const v0 = rationalSecToMs(parseFcpxmlTimeSec(pts[i].attrs.value || "0s", "timept value"));
        const v1 = rationalSecToMs(
          parseFcpxmlTimeSec(pts[i + 1].attrs.value || "0s", "timept value"),
        );
        if (t1 > t0 && v1 >= v0) {
          const segSpeed = validateSpeed((v1 - v0) / (t1 - t0), clipName);
          segs.push({ startMs: t0, endMs: t1, speed: segSpeed });
        }
      }
      if (segs.length > 0) {
        parsedRamp = segs;
        let totalOut = 0;
        let totalSrc = 0;
        for (const s of segs) {
          const dur = s.endMs - s.startMs;
          totalOut += dur;
          totalSrc += dur * (s.speed ?? 1);
        }
        if (totalOut > 0) speed = validateSpeed(totalSrc / totalOut, clipName);
      }
    } else if (pts.length === 2) {
      const t0 = parseFcpxmlTimeSec(pts[0].attrs.time || "0s", "timept time");
      const t1 = parseFcpxmlTimeSec(pts[1].attrs.time || "0s", "timept time");
      const v0 = parseFcpxmlTimeSec(pts[0].attrs.value || "0s", "timept value");
      const v1 = parseFcpxmlTimeSec(pts[1].attrs.value || "0s", "timept value");
      const dt = Number(t1.num) / Number(t1.den) - Number(t0.num) / Number(t0.den);
      const dv = Number(v1.num) / Number(v1.den) - Number(v0.num) / Number(v0.den);
      if (dt > 0 && dv > 0) {
        speed = validateSpeed(dv / dt, clipName);
      }
    }

    const trackId = meta
      ? meta.trackId
      : isAudio
        ? `a${Math.max(1, Math.abs(laneNum))}`
        : laneNum > 0
          ? `v${laneNum + 1}`
          : "v1";
    const trackName = meta ? meta.trackName : trackId.toUpperCase();
    const trackKind = meta ? meta.trackKind : isAudio ? "audio_bgm" : "video";
    const track = ensureTrack(trackId, trackName, trackKind);

    const clipId = meta ? meta.clipId : `fcpxml_clip_${clipCount + 1}`;
    const clip = makeDefaultClip({
      id: clipId,
      name: clipName,
      sourcePath,
      startFrame: parsedStartFrame,
      durationFrames: parsedDurFrames,
      sourceInFrame: parsedSrcInFrame,
      rate,
      speed,
    });

    if (meta?.transition) {
      clip.transitionIn = {
        kind: meta.transition.kind,
        durationMs: meta.transition.durationMs,
      };
      transitionCount += 1;
    } else if (!isConnected && pendingTransition) {
      clip.transitionIn = pendingTransition;
      pendingTransition = null;
      transitionCount += 1;
    }

    if (parsedRamp && parsedRamp.length > 0) {
      speedRamps.push({ clipId: clip.id, segments: parsedRamp });
      speedModifiedCount += 1;
    } else if (!isUnitSpeed(speed)) {
      speedModifiedCount += 1;
    }

    track.clips.push(clip);
    clipCount += 1;

    // Nested connected clips & markers (anchor = this clip's start & abs start)
    for (const child of el.children) {
      if (child.tag === "asset-clip") {
        ingestClip(child, parsedStartFrame, true, parsedSrcInFrame, parsedStartFrame);
      } else if (child.tag === "marker") {
        if (markers.length >= MAX_INTERCHANGE_MARKERS) {
          throw new Error(
            `マーカー数が上限 (${MAX_INTERCHANGE_MARKERS.toLocaleString()}) を超えています`,
          );
        }
        ingestMarker(child);
      }
    }

    if (!isConnected) {
      spineCursorFrame = Math.max(spineCursorFrame, parsedStartFrame + parsedDurFrames);
    }
  };

  for (const child of spineEl.children) {
    if (child.tag === "transition") {
      const trNote = child.children.find(
        (c) => c.tag === "note" && c.text.trim().startsWith("shitateya_transition:"),
      );
      if (trNote) {
        const cols = trNote.text.trim().slice("shitateya_transition:".length).split("|");
        if (cols.length !== 2) {
          throw new Error("FCPXML の shitateya_transition note 形式が不正です");
        }
        const kind = parseTransitionKindStrict(cols[0].trim());
        const durMs = Number(cols[1]);
        if (!Number.isInteger(durMs) || durMs <= 0 || durMs > MAX_TRANSITION_DURATION_MS) {
          throw new Error("FCPXML の shitateya_transition 尺が不正です");
        }
        pendingTransition = { kind, durationMs: durMs };
      } else {
        const durMs = child.attrs.duration
          ? Math.max(
              1,
              rationalSecToMs(parseFcpxmlTimeSec(child.attrs.duration, "transition duration")),
            )
          : 500;
        const rawName = (child.attrs.name || "cross_dissolve").toLowerCase();
        let kind: TransitionKindDto = "cross_dissolve";
        if (rawName === "fade" || rawName === "dip_to_black" || rawName === "slide") {
          kind = rawName;
        }
        pendingTransition = { kind, durationMs: Math.min(durMs, MAX_TRANSITION_DURATION_MS) };
      }
    } else if (child.tag === "gap") {
      const gapDur = child.attrs.duration
        ? rationalSecToFrames(parseFcpxmlTimeSec(child.attrs.duration, "gap duration"), rate)
        : 0;
      for (const inner of child.children) {
        if (inner.tag === "asset-clip") {
          ingestClip(inner, spineCursorFrame, true, 0, spineCursorFrame);
        } else if (inner.tag === "marker") {
          if (markers.length >= MAX_INTERCHANGE_MARKERS) {
            throw new Error(
              `マーカー数が上限 (${MAX_INTERCHANGE_MARKERS.toLocaleString()}) を超えています`,
            );
          }
          ingestMarker(inner);
        }
      }
      spineCursorFrame += gapDur;
    } else if (child.tag === "asset-clip") {
      ingestClip(child, spineCursorFrame, false);
    } else if (child.tag === "marker") {
      if (markers.length >= MAX_INTERCHANGE_MARKERS) {
        throw new Error(
          `マーカー数が上限 (${MAX_INTERCHANGE_MARKERS.toLocaleString()}) を超えています`,
        );
      }
      ingestMarker(child);
    }
  }

  const tracks = Array.from(tracksById.values());
  let videoTrackCount = 0;
  let audioTrackCount = 0;
  for (const t of tracks) {
    t.clips.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
    if (isAudioTrackKind(t.kind)) audioTrackCount += 1;
    else if (t.kind === "video") videoTrackCount += 1;
  }

  const timeline: TimelineSnapshotDto_Serialize = {
    projectId: baseProjectId,
    width,
    height,
    fps: nominalIntFps(rate),
    fpsNum: rate.num,
    fpsDen: rate.den,
    dropFrameTimecode: dropFrame,
    totalDurationMs: computeTimelineTotalDurationMs(tracks),
    activeMixPreset: "full_mix",
    audibleTrackIds: tracks.filter((t) => !t.muted).map((t) => t.id),
    tracks,
    duckingRules: [],
    speedRamps,
    markers,
    revision: 1,
  };

  return {
    timeline,
    summary: {
      format: "fcpxml",
      title,
      fpsNum: rate.num,
      fpsDen: rate.den,
      dropFrame,
      videoTrackCount,
      audioTrackCount,
      clipCount,
      markerCount: markers.length,
      transitionCount,
      speedModifiedCount,
      warnings,
    },
  };
}

// ============================================================================
// Merge, Analysis (Preview / Diff / Offline Assets), & Safe Diagnostics
// ============================================================================

export function mergeInterchangeSequence(
  current: TimelineSnapshotDto_Serialize,
  incoming: TimelineSnapshotDto_Serialize,
): TimelineSnapshotDto_Serialize {
  const nextTracks: TimelineTrackDto_Serialize[] = current.tracks.map((t) => ({
    ...t,
    clips: t.clips.map((c) => ({ ...c })),
    subtitleCues: t.subtitleCues.map((s) => ({ ...s })),
  }));
  const existingClipIds = new Set<string>();
  for (const t of nextTracks) {
    for (const c of t.clips) existingClipIds.add(c.id);
  }

  const clipIdRemap = new Map<string, string>();

  for (const incTrack of incoming.tracks) {
    let target = nextTracks.find((t) => t.id === incTrack.id);
    if (!target) {
      target = createTrack(incTrack.id, incTrack.name, incTrack.kind);
      nextTracks.push(target);
    }
    for (const incClip of incTrack.clips) {
      let assignedId = incClip.id;
      let suffix = 2;
      while (existingClipIds.has(assignedId)) {
        assignedId = `${incClip.id}_${suffix}`;
        suffix += 1;
      }
      existingClipIds.add(assignedId);
      clipIdRemap.set(incClip.id, assignedId);
      target.clips.push({ ...incClip, id: assignedId });
    }
    target.clips.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  }

  const nextMarkers = [...(current.markers ?? [])];
  const markerIds = new Set(nextMarkers.map((m) => m.id));
  for (const m of incoming.markers ?? []) {
    if (!markerIds.has(m.id)) {
      markerIds.add(m.id);
      nextMarkers.push({ ...m });
    }
  }
  nextMarkers.sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));

  const nextRamps = [...(current.speedRamps ?? [])];
  for (const ramp of incoming.speedRamps ?? []) {
    const mappedId = clipIdRemap.get(ramp.clipId) ?? ramp.clipId;
    nextRamps.push({
      clipId: mappedId,
      segments: ramp.segments.map((s) => ({ ...s })),
    });
  }

  return {
    ...current,
    tracks: nextTracks,
    markers: nextMarkers,
    speedRamps: nextRamps,
    totalDurationMs: computeTimelineTotalDurationMs(nextTracks),
    audibleTrackIds: nextTracks.filter((t) => !t.muted).map((t) => t.id),
    revision: current.revision + 1,
  };
}

export function importTimelineInterchangeLocal(
  current: TimelineSnapshotDto_Serialize,
  options: InterchangeImportOptionsLocal,
): { timeline: TimelineSnapshotDto_Serialize; summary: InterchangeSummaryDto; isNoOp: boolean } {
  const parsed =
    options.format === "edl"
      ? importEdlClean(options.content, current.projectId, current.width, current.height, options)
      : importFcpxmlToTimelineLocal(
          options.content,
          current.projectId,
          current.width,
          current.height,
          options,
        );

  const targetRate = resolveRationalFps(current.fps, current.fpsNum, current.fpsDen);
  const incomingRate = resolveRationalFps(
    parsed.timeline.fps,
    parsed.timeline.fpsNum,
    parsed.timeline.fpsDen,
  );
  const targetDf = Boolean(current.dropFrameTimecode);
  const incomingDf = Boolean(parsed.timeline.dropFrameTimecode);

  if (!options.replaceExisting) {
    if (!rationalFpsEquals(targetRate, incomingRate)) {
      throw new Error(
        `追記先のフレームレート (${formatRationalFpsLabel(targetRate, targetDf)}) と取り込みデータ (${formatRationalFpsLabel(incomingRate, incomingDf)}) が一致しません（「現在のタイムラインを置換」または「新規シーケンスとして取込」を選択してください）`,
      );
    }
    if (targetDf !== incomingDf) {
      throw new Error(
        "追記先のドロップフレーム設定と取り込みデータが一致しません（「現在のタイムラインを置換」または「新規シーケンスとして取込」を選択してください）",
      );
    }
    const hasNewTracks = parsed.timeline.tracks.some(
      (inc) => !current.tracks.some((cur) => cur.id === inc.id),
    );
    const isEmptyImport =
      !hasNewTracks &&
      (parsed.timeline.markers?.length ?? 0) === 0 &&
      parsed.summary.clipCount === 0;
    if (isEmptyImport) {
      const warnings =
        parsed.summary.warnings.length > 0
          ? parsed.summary.warnings
          : ["取り込み対象が 0 件のため既存タイムラインを変更しませんでした"];
      return {
        timeline: current,
        summary: { ...parsed.summary, warnings },
        isNoOp: true,
      };
    }
    const merged = mergeInterchangeSequence(current, parsed.timeline);
    return {
      timeline: merged,
      summary: parsed.summary,
      isNoOp: false,
    };
  }

  return {
    timeline: {
      ...parsed.timeline,
      projectId: current.projectId,
      revision: current.revision + 1,
    },
    summary: parsed.summary,
    isNoOp: false,
  };
}

function normalizeAssetKey(rawPath: string): string {
  let s = rawPath.trim();
  if (s.toLowerCase().startsWith("file://localhost/")) {
    s = s.slice("file://localhost".length);
  } else if (s.toLowerCase().startsWith("file:///")) {
    s = s.slice("file://".length);
  } else if (s.toLowerCase().startsWith("file://")) {
    s = s.slice("file://".length);
  }
  try {
    s = decodeURIComponent(s);
  } catch {
    // leave raw if undecodable
  }
  s = s.replace(/\\/g, "/");
  if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
  return s.toLowerCase();
}

function clipFallbackKey(
  trackKind: TrackKindDto,
  clip: TimelineClipDto_Serialize,
  rate: RationalFpsSpec,
): string {
  const sf = clip.startFrame ?? frameIndexForTimeMsRational(clip.startMs, rate);
  const df = clip.durationFrames ?? frameIndexForTimeMsRational(clip.durationMs, rate);
  const nameOrPath = normalizeAssetKey(clip.sourcePath || clip.name);
  return `${trackKind}|${sf}|${df}|${nameOrPath}`;
}

export function analyzeInterchangeImport(params: {
  currentTimeline: TimelineSnapshotDto_Serialize;
  mediaSourcePaths: readonly string[];
  format: TimelineInterchangeFormatDto;
  content: string;
  mode: "append" | "replace" | "new_sequence";
  fallbackFpsNum?: number | null;
  fallbackFpsDen?: number | null;
  dropFrame?: boolean | null;
}): InterchangeImportAnalysis {
  const { currentTimeline, mediaSourcePaths, format, content, mode } = params;
  if (!content.trim()) {
    return { ok: false, error: "取り込む EDL または FCPXML の内容を入力してください" };
  }
  try {
    const parsed =
      format === "edl"
        ? importEdlClean(
            content,
            currentTimeline.projectId,
            currentTimeline.width,
            currentTimeline.height,
            {
              format,
              content,
              replaceExisting: mode === "replace",
              fallbackFpsNum: params.fallbackFpsNum,
              fallbackFpsDen: params.fallbackFpsDen,
              dropFrame: params.dropFrame,
            },
          )
        : importFcpxmlToTimelineLocal(
            content,
            currentTimeline.projectId,
            currentTimeline.width,
            currentTimeline.height,
            {
              format,
              content,
              replaceExisting: mode === "replace",
              fallbackFpsNum: params.fallbackFpsNum,
              fallbackFpsDen: params.fallbackFpsDen,
              dropFrame: params.dropFrame,
            },
          );

    const curRate = resolveRationalFps(
      currentTimeline.fps,
      currentTimeline.fpsNum,
      currentTimeline.fpsDen,
    );
    const incRate = resolveRationalFps(
      parsed.timeline.fps,
      parsed.timeline.fpsNum,
      parsed.timeline.fpsDen,
    );
    const curDf = Boolean(currentTimeline.dropFrameTimecode);
    const incDf = Boolean(parsed.timeline.dropFrameTimecode);
    const fpsMismatch = !rationalFpsEquals(curRate, incRate);
    const dropFrameMismatch = curDf !== incDf;

    const hasNewTracks = parsed.timeline.tracks.some(
      (inc) => !currentTimeline.tracks.some((cur) => cur.id === inc.id),
    );
    const isNoOp =
      mode === "append" &&
      !hasNewTracks &&
      (parsed.timeline.markers?.length ?? 0) === 0 &&
      parsed.summary.clipCount === 0;

    // Diff computation (primary: clip.id, fallback: trackKind|startFrame|durFrames|sourceOrName)
    const curById = new Map<string, { clip: TimelineClipDto_Serialize; kind: TrackKindDto }>();
    const curByFallback = new Map<
      string,
      { clip: TimelineClipDto_Serialize; kind: TrackKindDto }
    >();
    for (const t of currentTimeline.tracks) {
      if (t.kind === "subtitle") continue;
      for (const c of t.clips) {
        curById.set(c.id, { clip: c, kind: t.kind });
        curByFallback.set(clipFallbackKey(t.kind, c, curRate), { clip: c, kind: t.kind });
      }
    }

    const matchedCurIds = new Set<string>();
    const addedClipNames: string[] = [];
    const changedClipNames: string[] = [];
    let unchangedClipCount = 0;

    for (const t of parsed.timeline.tracks) {
      for (const c of t.clips) {
        const hit =
          curById.get(c.id) ?? curByFallback.get(clipFallbackKey(t.kind, c, incRate)) ?? null;
        if (!hit) {
          addedClipNames.push(c.name);
        } else {
          matchedCurIds.add(hit.clip.id);
          const sameSpan = hit.clip.startMs === c.startMs && hit.clip.durationMs === c.durationMs;
          const sameSrc =
            normalizeAssetKey(hit.clip.sourcePath) === normalizeAssetKey(c.sourcePath);
          if (sameSpan && sameSrc) {
            unchangedClipCount += 1;
          } else {
            changedClipNames.push(c.name);
          }
        }
      }
    }

    const removedClipNames: string[] = [];
    if (mode === "replace") {
      for (const [id, entry] of curById) {
        if (!matchedCurIds.has(id)) {
          removedClipNames.push(entry.clip.name);
        }
      }
    }

    const markerDelta =
      mode === "replace"
        ? (parsed.timeline.markers?.length ?? 0) - (currentTimeline.markers?.length ?? 0)
        : (parsed.timeline.markers?.length ?? 0);

    // Unresolved / offline asset detection
    const knownAssets = new Set<string>();
    for (const p of mediaSourcePaths) {
      if (p) knownAssets.add(normalizeAssetKey(p));
    }
    for (const t of currentTimeline.tracks) {
      for (const c of t.clips) {
        if (c.sourcePath) knownAssets.add(normalizeAssetKey(c.sourcePath));
      }
    }

    const offlineAssets: InterchangeOfflineAsset[] = [];
    const seenOffline = new Set<string>();
    for (const t of parsed.timeline.tracks) {
      for (const c of t.clips) {
        const key = normalizeAssetKey(c.sourcePath);
        if (!knownAssets.has(key) && !seenOffline.has(key)) {
          seenOffline.add(key);
          offlineAssets.push({
            rawPath: sanitizePublicPathText(c.sourcePath),
            normalizedLabel: sanitizePublicPathText(c.sourcePath),
            clipName: c.name,
            trackLabel: t.name,
          });
        }
      }
    }

    return {
      ok: true,
      parsedTimeline: parsed.timeline,
      summary: parsed.summary,
      totalDurationMs: parsed.timeline.totalDurationMs,
      fpsMismatch,
      dropFrameMismatch,
      currentFpsLabel: formatRationalFpsLabel(curRate, curDf),
      incomingFpsLabel: formatRationalFpsLabel(incRate, incDf),
      isNoOp,
      diff: {
        mode,
        addedClipCount: addedClipNames.length,
        removedClipCount: mode === "append" ? 0 : removedClipNames.length,
        changedClipCount: changedClipNames.length,
        unchangedClipCount,
        markerDelta,
        addedClipNames: addedClipNames.slice(0, 12),
        removedClipNames: mode === "append" ? [] : removedClipNames.slice(0, 12),
        changedClipNames: changedClipNames.slice(0, 12),
      },
      offlineAssets,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "編集リストの解析に失敗しました",
    };
  }
}

// ============================================================================
// Safe Diagnostics Report Builders (JSON / Markdown / CSV with BOM + Guards)
// ============================================================================

export function buildDiagnosticsReportJson(params: {
  projectId: string;
  history: readonly InterchangeHistoryEntry[];
  latestSummary?: InterchangeSummaryDto | null;
}): string {
  const payload = {
    schema: "shitateya.timeline-interchange-diagnostics.v1",
    projectId: sanitizePublicPathText(params.projectId),
    generatedAt: new Date().toISOString(),
    latestSummary: params.latestSummary
      ? {
          ...params.latestSummary,
          title: sanitizePublicPathText(params.latestSummary.title),
          warnings: params.latestSummary.warnings.map(sanitizePublicPathText),
        }
      : null,
    history: params.history.map((entry) => ({
      ...entry,
      title: sanitizePublicPathText(entry.title),
      summaryText: sanitizePublicPathText(entry.summaryText),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function buildDiagnosticsReportMarkdown(params: {
  projectId: string;
  history: readonly InterchangeHistoryEntry[];
  latestSummary?: InterchangeSummaryDto | null;
}): string {
  const lines: string[] = [];
  lines.push("# タイムライン往復交換（EDL / FCPXML）診断レポート");
  lines.push("");
  lines.push(`- 作品 ID: ${sanitizePublicPathText(params.projectId)}`);
  lines.push(`- 出力日時: ${new Date().toISOString()}`);
  lines.push(`- 履歴件数: ${params.history.length}`);
  lines.push("");

  if (params.latestSummary) {
    const s = params.latestSummary;
    lines.push("## 最新サマリー");
    lines.push(`- 形式: ${s.format.toUpperCase()}`);
    lines.push(`- タイトル: ${sanitizePublicPathText(s.title)}`);
    lines.push(`- 時間基準: ${s.fpsNum}/${s.fpsDen} (${s.dropFrame ? "DF" : "NDF"})`);
    lines.push(`- トラック: 映像 ${s.videoTrackCount} / 音声 ${s.audioTrackCount}`);
    lines.push(
      `- クリップ: ${s.clipCount} / マーカー: ${s.markerCount} / 場面転換: ${s.transitionCount} / 速度変更: ${s.speedModifiedCount}`,
    );
    if (s.warnings.length > 0) {
      lines.push("- 互換警告:");
      for (const w of s.warnings) lines.push(`  - ${sanitizePublicPathText(w)}`);
    }
    lines.push("");
  }

  lines.push("## 往復履歴");
  lines.push("");
  lines.push(
    "| 日時 | 操作 | 結果 | 形式 | モード | タイトル | クリップ | マーカー | 警告 | 概要 |",
  );
  lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- |");
  for (const h of params.history) {
    lines.push(
      `| ${h.timestamp} | ${h.action} | ${h.outcome} | ${h.format.toUpperCase()} | ${sanitizePublicPathText(h.modeLabel)} | ${sanitizePublicPathText(h.title).replace(/\|/g, "\\|")} | ${h.clipCount} | ${h.markerCount} | ${h.warningCount} | ${sanitizePublicPathText(h.summaryText).replace(/\|/g, "\\|")} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function buildDiagnosticsReportCsv(params: {
  projectId: string;
  history: readonly InterchangeHistoryEntry[];
}): string {
  const header = [
    "日時",
    "操作",
    "結果",
    "形式",
    "モード",
    "タイトル",
    "クリップ数",
    "マーカー数",
    "場面転換数",
    "警告数",
    "概要",
  ];
  const rows = params.history.map((h) => [
    h.timestamp,
    h.action,
    h.outcome,
    h.format.toUpperCase(),
    h.modeLabel,
    h.title,
    String(h.clipCount),
    String(h.markerCount),
    String(h.transitionCount),
    String(h.warningCount),
    h.summaryText,
  ]);
  const csvLines = [header, ...rows].map((row) => row.map(neutralizeCsvFormulaCell).join(","));
  // UTF-8 BOM for Excel Japanese compatibility
  return `\uFEFF${csvLines.join("\r\n")}\r\n`;
}
