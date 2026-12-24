import {
  formatTimecodeForFrameRational,
  type RationalFpsSpec,
  resolveRationalFps,
  supportsDropFrame,
} from "../../app/timecode";

export const RVS_PACK_SCHEMA = "shitateya.reviewVersionStack.v1";
export const RVS_STORAGE_SCHEMA = "shitateya.reviewVersionStackStorage.v1";
export const RVS_MAX_VERSIONS = 32;
export const RVS_MAX_NOTES = 256;
export const RVS_MAX_REPLIES_PER_NOTE = 16;
export const RVS_UNDO_LIMIT = 50;

export const RVS_MAX_IMPORT_BYTES = 1_048_576; // 1 MiB UTF-8
export const RVS_MAX_JSON_NODES = 10_000;
export const RVS_MAX_JSON_DEPTH = 16;

export const RVS_MAX_STORAGE_BYTES = 4 * 1024 * 1024; // 4 MiB UTF-8
export const RVS_MAX_STORAGE_NODES = 100_000;
export const RVS_MAX_STORAGE_DEPTH = 16;

export const RVS_MAX_VERSION_LABEL_LEN = 32;
export const RVS_MAX_META_LEN = 80;
export const RVS_MAX_SUMMARY_LEN = 500;
export const RVS_MAX_BODY_LEN = 2_000;
export const RVS_MAX_ID_LEN = 128;
export const RVS_MAX_FRAME_INDEX = 10_000_000;
export const RVS_CSV_BOM = "\uFEFF";

export const RVS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export type ReviewRole = "director" | "editor" | "audio" | "client" | "legal";
export type ReviewApprovalStatus = "in_review" | "needs_changes" | "approved" | "locked_master";
export type ReviewNoteCategory = "direction" | "color" | "audio" | "subtitle" | "legal" | "qc";
export type ReviewNoteSeverity = "blocker" | "major" | "minor";
export type ReviewNoteStatus = "open" | "in_progress" | "resolved" | "verified";
export type ReviewImportMode = "replace" | "merge";

export interface ReviewFpsOption {
  readonly key: string;
  readonly label: string;
  readonly fps: number;
  readonly fpsNum: number;
  readonly fpsDen: number;
  readonly dropFrameTimecode: boolean;
}

export const RVS_SUPPORTED_FPS_OPTIONS: readonly ReviewFpsOption[] = [
  {
    key: "23.976",
    label: "23.976 fps",
    fps: 24,
    fpsNum: 24_000,
    fpsDen: 1_001,
    dropFrameTimecode: false,
  },
  { key: "24", label: "24 fps", fps: 24, fpsNum: 24, fpsDen: 1, dropFrameTimecode: false },
  { key: "25", label: "25 fps", fps: 25, fpsNum: 25, fpsDen: 1, dropFrameTimecode: false },
  {
    key: "29.97DF",
    label: "29.97 DF",
    fps: 30,
    fpsNum: 30_000,
    fpsDen: 1_001,
    dropFrameTimecode: true,
  },
  { key: "30", label: "30 fps", fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false },
  {
    key: "59.94DF",
    label: "59.94 DF",
    fps: 60,
    fpsNum: 60_000,
    fpsDen: 1_001,
    dropFrameTimecode: true,
  },
  { key: "60", label: "60 fps", fps: 60, fpsNum: 60, fpsDen: 1, dropFrameTimecode: false },
] as const;

export const RVS_ROLE_LABELS: Record<ReviewRole, string> = {
  director: "監督",
  editor: "編集",
  audio: "音響",
  client: "クライアント",
  legal: "法務",
};

export const RVS_APPROVAL_STATUS_LABELS: Record<ReviewApprovalStatus, string> = {
  in_review: "確認中",
  needs_changes: "差し戻し",
  approved: "承認済み",
  locked_master: "最終ロック",
};

export const RVS_CATEGORY_LABELS: Record<ReviewNoteCategory, string> = {
  direction: "演出",
  color: "色調",
  audio: "音声",
  subtitle: "テロップ",
  legal: "権利・法務",
  qc: "技術QC",
};

export const RVS_SEVERITY_LABELS: Record<ReviewNoteSeverity, string> = {
  blocker: "重大",
  major: "主要",
  minor: "軽微",
};

export const RVS_NOTE_STATUS_LABELS: Record<ReviewNoteStatus, string> = {
  open: "未対応",
  in_progress: "対応中",
  resolved: "解決済み",
  verified: "確認済み",
};

export interface ReviewTimelineRate {
  readonly fps: number;
  readonly fpsNum?: number | null;
  readonly fpsDen?: number | null;
  readonly dropFrameTimecode?: boolean | null;
}

export interface ReviewVersionEntry {
  readonly id: string;
  readonly versionLabel: string;
  readonly author: string;
  readonly role: ReviewRole;
  readonly summary: string;
  readonly approvalStatus: ReviewApprovalStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReviewNoteReply {
  readonly id: string;
  readonly author: string;
  readonly role: ReviewRole;
  readonly body: string;
  readonly createdAt: string;
}

export interface ReviewThreadNote {
  readonly id: string;
  readonly versionId: string;
  readonly frameIndex: number;
  readonly author: string;
  readonly role: ReviewRole;
  readonly category: ReviewNoteCategory;
  readonly severity: ReviewNoteSeverity;
  readonly assignee: string;
  readonly status: ReviewNoteStatus;
  readonly body: string;
  readonly replies: readonly ReviewNoteReply[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReviewVersionStackPack {
  readonly schema: typeof RVS_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly fps: number;
  readonly fpsNum: number;
  readonly fpsDen: number;
  readonly dropFrameTimecode: boolean;
  readonly versions: readonly ReviewVersionEntry[];
  readonly notes: readonly ReviewThreadNote[];
}

export interface ReviewValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

export interface JsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface ReviewVersionDraftInput {
  readonly versionLabel: string;
  readonly author: string;
  readonly role: ReviewRole;
  readonly summary: string;
}

export interface ReviewNoteDraftInput {
  readonly versionId: string;
  readonly frameIndex: number;
  readonly author: string;
  readonly role: ReviewRole;
  readonly category: ReviewNoteCategory;
  readonly severity: ReviewNoteSeverity;
  readonly assignee: string;
  readonly body: string;
}

export interface ReviewNoteFilter {
  readonly versionId: "all" | string;
  readonly status: "all" | ReviewNoteStatus;
  readonly severity: "all" | ReviewNoteSeverity;
  readonly role: "all" | ReviewRole;
}

export interface ApprovalGateResult {
  readonly versionId: string;
  readonly canApprove: boolean;
  readonly totalCount: number;
  readonly openBlockerCount: number;
  readonly openMajorCount: number;
  readonly openMinorCount: number;
  readonly resolvedOrVerifiedCount: number;
  readonly resolutionPercent: number | null;
  readonly resolutionPercentLabel: string;
}

export interface VersionCompareDiff {
  readonly baseVersionId: string;
  readonly targetVersionId: string;
  readonly baseLabel: string;
  readonly targetLabel: string;
  readonly baseTotal: number;
  readonly targetTotal: number;
  readonly totalDelta: number;
  readonly baseOpenBlockers: number;
  readonly targetOpenBlockers: number;
  readonly openBlockerDelta: number;
  readonly baseResolutionPercent: number | null;
  readonly targetResolutionPercent: number | null;
  readonly baseResolutionLabel: string;
  readonly targetResolutionLabel: string;
  readonly resolutionDeltaLabel: string;
  readonly baseStatus: ReviewApprovalStatus;
  readonly targetStatus: ReviewApprovalStatus;
  readonly statusTransitionLabel: string;
}

const VALID_ROLES = new Set<string>(["director", "editor", "audio", "client", "legal"]);
const VALID_APPROVAL_STATUSES = new Set<string>([
  "in_review",
  "needs_changes",
  "approved",
  "locked_master",
]);
const VALID_CATEGORIES = new Set<string>([
  "direction",
  "color",
  "audio",
  "subtitle",
  "legal",
  "qc",
]);
const VALID_SEVERITIES = new Set<string>(["blocker", "major", "minor"]);
const VALID_NOTE_STATUSES = new Set<string>(["open", "in_progress", "resolved", "verified"]);

const utf8Encoder = new TextEncoder();

export const SINGLE_PACK_JSON_LIMITS: JsonScanLimits = {
  maxBytes: RVS_MAX_IMPORT_BYTES,
  maxNodes: RVS_MAX_JSON_NODES,
  maxDepth: RVS_MAX_JSON_DEPTH,
};

export const AGGREGATE_STORAGE_JSON_LIMITS: JsonScanLimits = {
  maxBytes: RVS_MAX_STORAGE_BYTES,
  maxNodes: RVS_MAX_STORAGE_NODES,
  maxDepth: RVS_MAX_STORAGE_DEPTH,
};

export function getUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function isForbiddenPollutionKey(key: string): boolean {
  return RVS_FORBIDDEN_KEYS.has(key);
}

export function normalizeReviewProjectId(projectId: string | null | undefined): string {
  if (typeof projectId !== "string") return "__default__";
  const trimmed = projectId.trim();
  return trimmed ? trimmed : "__default__";
}

export function normalizeVersionLabelKey(label: string): string {
  return label.trim().toLowerCase();
}

export function isNoteUnresolved(status: ReviewNoteStatus): boolean {
  return status === "open" || status === "in_progress";
}

export function isNoteClosed(status: ReviewNoteStatus): boolean {
  return status === "resolved" || status === "verified";
}

export function isApprovalGatedStatus(status: ReviewApprovalStatus): boolean {
  return status === "approved" || status === "locked_master";
}

export function formatSafeMetric(value: number | null | undefined, suffix = ""): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value}${suffix}`;
}

export function formatSignedDelta(delta: number): string {
  if (!Number.isFinite(delta)) return "—";
  if (delta > 0) return `+${delta}`;
  return String(delta);
}

export function resolveReviewStackRationalFps(rate?: ReviewTimelineRate | null): {
  readonly rational: RationalFpsSpec;
  readonly dropFrame: boolean;
} {
  const fps = rate?.fps && Number.isFinite(rate.fps) && rate.fps > 0 ? rate.fps : 30;
  const rational = resolveRationalFps(fps, rate?.fpsNum ?? undefined, rate?.fpsDen ?? undefined);
  const dropFrame = Boolean(rate?.dropFrameTimecode) && supportsDropFrame(rational);
  return { rational, dropFrame };
}

function nominalRateInt(rational: RationalFpsSpec): number {
  return Math.max(
    1,
    Math.floor((rational.num + Math.floor(rational.den / 2)) / Math.max(1, rational.den)),
  );
}

/** Formats frame index using exact repository timecode rules (`HH;MM;SS;FF` for DF, `HH:MM:SS:FF` for NDF). */
export function formatReviewStackTimecode(
  frameIndex: number,
  rate?: ReviewTimelineRate | null,
): string {
  const { rational, dropFrame } = resolveReviewStackRationalFps(rate);
  const safeFrame = Number.isFinite(frameIndex)
    ? Math.max(0, Math.min(RVS_MAX_FRAME_INDEX, Math.floor(frameIndex)))
    : 0;
  return formatTimecodeForFrameRational(safeFrame, rational, dropFrame);
}

/**
 * Strictly parses a timecode string aligned with `src/app/timecode.ts`.
 * - Non-drop-frame: `HH:MM:SS:FF` (all colons).
 * - Drop-frame (29.97 DF / 59.94 DF): `HH;MM;SS;FF` (all semicolons).
 * Rejects mixed separators, wrong separator for the active rate, out-of-range MM/SS/FF,
 * dropped frame labels on non-10th minutes, negative values, and non-finite results.
 */
export function parseStrictReviewTimecode(
  raw: string,
  rate?: ReviewTimelineRate | null,
): ReviewValidationResult<number> {
  if (typeof raw !== "string") {
    return { ok: false, error: "タイムコードは文字列で入力してください。" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "タイムコードを入力してください。" };
  }
  const { rational, dropFrame } = resolveReviewStackRationalFps(rate);
  const expectedSep = dropFrame ? ";" : ":";
  const pattern = dropFrame
    ? /^(\d{2,});(\d{2});(\d{2});(\d{2})$/
    : /^(\d{2,}):(\d{2}):(\d{2}):(\d{2})$/;
  const match = pattern.exec(trimmed);
  if (!match) {
    const sample = dropFrame ? "00;00;00;00" : "00:00:00:00";
    return {
      ok: false,
      error: `タイムコード形式が不正です（現在レートでは「${expectedSep}」区切りの ${sample} 形式で入力してください）。`,
    };
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const frames = Number(match[4]);
  const nominal = nominalRateInt(rational);

  if (
    !Number.isSafeInteger(hours) ||
    !Number.isSafeInteger(minutes) ||
    !Number.isSafeInteger(seconds) ||
    !Number.isSafeInteger(frames)
  ) {
    return { ok: false, error: "タイムコードの数値が範囲外です。" };
  }
  if (minutes >= 60 || seconds >= 60) {
    return { ok: false, error: "分（MM）・秒（SS）は 00〜59 の範囲で入力してください。" };
  }
  if (frames >= nominal) {
    return {
      ok: false,
      error: `フレーム番号（FF）は 00〜${String(nominal - 1).padStart(2, "0")} の範囲で入力してください。`,
    };
  }

  let frameIndex: number;
  if (dropFrame) {
    const dropFrames = nominal >= 60 ? 4 : 2;
    if (seconds === 0 && minutes % 10 !== 0 && frames < dropFrames) {
      return {
        ok: false,
        error: `ドロップフレーム形式では 10 の倍数分以外の「;00;0${dropFrames - 1}」以下は存在しないフレームです。`,
      };
    }
    const totalMinutes = hours * 60 + minutes;
    const droppedCount = dropFrames * (totalMinutes - Math.floor(totalMinutes / 10));
    frameIndex = (hours * 3600 + minutes * 60 + seconds) * nominal + frames - droppedCount;
  } else {
    frameIndex = (hours * 3600 + minutes * 60 + seconds) * nominal + frames;
  }

  if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > RVS_MAX_FRAME_INDEX) {
    return {
      ok: false,
      error: `タイムコードが上限フレーム（${RVS_MAX_FRAME_INDEX}F）を超えています。`,
    };
  }

  return { ok: true, value: frameIndex };
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true;
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function hasForbiddenControlChars(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function stripAllControlChars(text: string, allowNewlines: boolean): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      out += text[i];
      continue;
    }
    if (code >= 0x20 && code !== 0x7f) {
      out += text[i];
    }
  }
  return out;
}

export function flattenSingleLineText(raw: string): string {
  return stripAllControlChars(raw.replace(/[\r\n\t]+/g, " "), false)
    .replace(/\s+/g, " ")
    .trim();
}

function isValidStrictText(
  value: unknown,
  label: string,
  minLen: number,
  maxLen: number,
  allowNewlines: boolean,
): ReviewValidationResult<string> {
  if (typeof value !== "string") {
    return { ok: false, error: `${label}が文字列ではありません。` };
  }
  if (hasLoneSurrogate(value)) {
    return { ok: false, error: `${label}に不正な孤立サロゲート文字が含まれています。` };
  }
  if (hasForbiddenControlChars(value, allowNewlines)) {
    return { ok: false, error: `${label}に禁止された制御文字が含まれています。` };
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) {
    return { ok: false, error: `${label}を入力してください。` };
  }
  if (value.length > maxLen) {
    return { ok: false, error: `${label}は ${maxLen} 文字以内で入力してください。` };
  }
  return { ok: true, value };
}

export function validateVersionDraft(
  draft: ReviewVersionDraftInput,
  existingVersions: readonly ReviewVersionEntry[],
): ReviewValidationResult<ReviewVersionDraftInput> {
  if (existingVersions.length >= RVS_MAX_VERSIONS) {
    return { ok: false, error: `改訂版の登録上限（${RVS_MAX_VERSIONS} 版）に達しています。` };
  }
  if (!VALID_ROLES.has(draft.role)) {
    return { ok: false, error: "担当者役割の指定が不正です。" };
  }
  const labelRes = isValidStrictText(
    draft.versionLabel,
    "版番号",
    1,
    RVS_MAX_VERSION_LABEL_LEN,
    false,
  );
  if (!labelRes.ok || labelRes.value === undefined) return { ok: false, error: labelRes.error };
  const trimmedLabel = labelRes.value.trim();
  const normKey = normalizeVersionLabelKey(trimmedLabel);
  if (existingVersions.some((v) => normalizeVersionLabelKey(v.versionLabel) === normKey)) {
    return { ok: false, error: `同じ版番号（${trimmedLabel}）はすでに登録されています。` };
  }
  const authorRes = isValidStrictText(draft.author, "作成者名", 1, RVS_MAX_META_LEN, false);
  if (!authorRes.ok || authorRes.value === undefined) return { ok: false, error: authorRes.error };
  const summaryRes = isValidStrictText(draft.summary, "変更要約", 0, RVS_MAX_SUMMARY_LEN, true);
  if (!summaryRes.ok || summaryRes.value === undefined) {
    return { ok: false, error: summaryRes.error };
  }

  return {
    ok: true,
    value: {
      versionLabel: trimmedLabel,
      author: authorRes.value.trim(),
      role: draft.role,
      summary: summaryRes.value.trim(),
    },
  };
}

export function validateNoteDraft(
  draft: ReviewNoteDraftInput,
  existingVersions: readonly ReviewVersionEntry[],
  existingNotes: readonly ReviewThreadNote[],
): ReviewValidationResult<ReviewNoteDraftInput> {
  if (existingNotes.length >= RVS_MAX_NOTES) {
    return { ok: false, error: `指摘件数の作品上限（${RVS_MAX_NOTES} 件）に達しています。` };
  }
  if (!existingVersions.some((v) => v.id === draft.versionId)) {
    return { ok: false, error: "紐付け先の改訂版が見つかりません。" };
  }
  if (
    typeof draft.frameIndex !== "number" ||
    !Number.isSafeInteger(draft.frameIndex) ||
    draft.frameIndex < 0 ||
    draft.frameIndex > RVS_MAX_FRAME_INDEX
  ) {
    return {
      ok: false,
      error: `フレーム番号は 0〜${RVS_MAX_FRAME_INDEX} の整数で指定してください。`,
    };
  }
  if (!VALID_ROLES.has(draft.role)) {
    return { ok: false, error: "指摘者の役割が不正です。" };
  }
  if (!VALID_CATEGORIES.has(draft.category)) {
    return { ok: false, error: "指摘カテゴリが不正です。" };
  }
  if (!VALID_SEVERITIES.has(draft.severity)) {
    return { ok: false, error: "指摘の重要度が不正です。" };
  }
  const authorRes = isValidStrictText(draft.author, "指摘者名", 1, RVS_MAX_META_LEN, false);
  if (!authorRes.ok || authorRes.value === undefined) return { ok: false, error: authorRes.error };
  const assigneeRes = isValidStrictText(draft.assignee, "担当者名", 1, RVS_MAX_META_LEN, false);
  if (!assigneeRes.ok || assigneeRes.value === undefined) {
    return { ok: false, error: assigneeRes.error };
  }
  const bodyRes = isValidStrictText(draft.body, "指摘本文", 1, RVS_MAX_BODY_LEN, true);
  if (!bodyRes.ok || bodyRes.value === undefined) return { ok: false, error: bodyRes.error };

  return {
    ok: true,
    value: {
      versionId: draft.versionId,
      frameIndex: draft.frameIndex,
      author: authorRes.value.trim(),
      role: draft.role,
      category: draft.category,
      severity: draft.severity,
      assignee: assigneeRes.value.trim(),
      body: bodyRes.value.trim(),
    },
  };
}

export function validateReplyDraft(
  authorRaw: string,
  role: ReviewRole,
  bodyRaw: string,
  existingReplyCount: number,
): ReviewValidationResult<{
  readonly author: string;
  readonly role: ReviewRole;
  readonly body: string;
}> {
  if (existingReplyCount >= RVS_MAX_REPLIES_PER_NOTE) {
    return {
      ok: false,
      error: `この指摘の返信上限（${RVS_MAX_REPLIES_PER_NOTE} 件）に達しています。`,
    };
  }
  if (!VALID_ROLES.has(role)) {
    return { ok: false, error: "返信者の役割が不正です。" };
  }
  const authorRes = isValidStrictText(authorRaw, "返信者名", 1, RVS_MAX_META_LEN, false);
  if (!authorRes.ok || authorRes.value === undefined) return { ok: false, error: authorRes.error };
  const bodyRes = isValidStrictText(bodyRaw, "返信本文", 1, RVS_MAX_BODY_LEN, true);
  if (!bodyRes.ok || bodyRes.value === undefined) return { ok: false, error: bodyRes.error };
  return {
    ok: true,
    value: {
      author: authorRes.value.trim(),
      role,
      body: bodyRes.value.trim(),
    },
  };
}

/**
 * Generates a collision-free ID outside `existingIds` even across remounts/imports.
 */
export function allocateUniqueId(
  prefix: string,
  existingIds: ReadonlySet<string>,
  seq: number,
): string {
  const base = `${prefix}_${Date.now().toString(36)}_${Math.max(1, Math.floor(seq)).toString(36)}`;
  if (!existingIds.has(base)) return base;
  let suffix = 1;
  while (existingIds.has(`${base}_${suffix}`)) {
    suffix += 1;
  }
  return `${base}_${suffix}`;
}

export function sortNotesByTimecode(notes: readonly ReviewThreadNote[]): ReviewThreadNote[] {
  return [...notes].sort((a, b) => {
    if (a.frameIndex !== b.frameIndex) return a.frameIndex - b.frameIndex;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function filterReviewNotes(
  notes: readonly ReviewThreadNote[],
  filter: ReviewNoteFilter,
): ReviewThreadNote[] {
  const matched = notes.filter((note) => {
    if (filter.versionId !== "all" && note.versionId !== filter.versionId) return false;
    if (filter.status !== "all" && note.status !== filter.status) return false;
    if (filter.severity !== "all" && note.severity !== filter.severity) return false;
    if (filter.role !== "all" && note.role !== filter.role) return false;
    return true;
  });
  return sortNotesByTimecode(matched);
}

/**
 * Evaluates approval gate strictly over ALL notes belonging to `versionId` (ignoring UI filters).
 */
export function evaluateApprovalGate(
  versionId: string,
  allNotes: readonly ReviewThreadNote[],
): ApprovalGateResult {
  let totalCount = 0;
  let openBlockerCount = 0;
  let openMajorCount = 0;
  let openMinorCount = 0;
  let resolvedOrVerifiedCount = 0;

  for (const note of allNotes) {
    if (note.versionId !== versionId) continue;
    totalCount += 1;
    if (isNoteClosed(note.status)) {
      resolvedOrVerifiedCount += 1;
    } else if (note.severity === "blocker") {
      openBlockerCount += 1;
    } else if (note.severity === "major") {
      openMajorCount += 1;
    } else {
      openMinorCount += 1;
    }
  }

  const resolutionPercent =
    totalCount === 0 ? null : Math.round((resolvedOrVerifiedCount / totalCount) * 100);
  return {
    versionId,
    canApprove: openBlockerCount === 0,
    totalCount,
    openBlockerCount,
    openMajorCount,
    openMinorCount,
    resolvedOrVerifiedCount,
    resolutionPercent,
    resolutionPercentLabel: resolutionPercent === null ? "—" : `${resolutionPercent}%`,
  };
}

export function checkApprovalTransitionAllowed(
  targetStatus: ReviewApprovalStatus,
  gate: ApprovalGateResult,
): ReviewValidationResult<true> {
  if (!VALID_APPROVAL_STATUSES.has(targetStatus)) {
    return { ok: false, error: "承認ステータスの指定が不正です。" };
  }
  if (isApprovalGatedStatus(targetStatus) && !gate.canApprove) {
    return {
      ok: false,
      error: `未解決の重大指摘（blocker）が ${gate.openBlockerCount} 件残っているため、「${RVS_APPROVAL_STATUS_LABELS[targetStatus]}」へ変更できません。すべて解決済みまたは確認済みに更新してください。`,
    };
  }
  return { ok: true, value: true };
}

/**
 * Forces any `approved` or `locked_master` version back to `needs_changes`
 * if an unresolved `blocker` exists on it.
 */
export function enforceBlockerRevertInvariant(
  versions: readonly ReviewVersionEntry[],
  notes: readonly ReviewThreadNote[],
  nowIso: string,
): { readonly versions: ReviewVersionEntry[]; readonly revertedLabels: string[] } {
  const revertedLabels: string[] = [];
  const nextVersions = versions.map((version) => {
    if (!isApprovalGatedStatus(version.approvalStatus)) return version;
    const gate = evaluateApprovalGate(version.id, notes);
    if (gate.openBlockerCount > 0) {
      revertedLabels.push(version.versionLabel);
      return {
        ...version,
        approvalStatus: "needs_changes" as const,
        updatedAt: nowIso,
      };
    }
    return version;
  });
  return { versions: nextVersions, revertedLabels };
}

export function computeVersionCompareDiff(
  base: ReviewVersionEntry,
  target: ReviewVersionEntry,
  allNotes: readonly ReviewThreadNote[],
): VersionCompareDiff {
  const baseGate = evaluateApprovalGate(base.id, allNotes);
  const targetGate = evaluateApprovalGate(target.id, allNotes);

  let resolutionDeltaLabel = "—";
  if (baseGate.resolutionPercent !== null && targetGate.resolutionPercent !== null) {
    const pctDelta = targetGate.resolutionPercent - baseGate.resolutionPercent;
    if (Number.isFinite(pctDelta)) {
      resolutionDeltaLabel = `${pctDelta > 0 ? `+${pctDelta}` : String(pctDelta)}%`;
    }
  }

  return {
    baseVersionId: base.id,
    targetVersionId: target.id,
    baseLabel: base.versionLabel,
    targetLabel: target.versionLabel,
    baseTotal: baseGate.totalCount,
    targetTotal: targetGate.totalCount,
    totalDelta: targetGate.totalCount - baseGate.totalCount,
    baseOpenBlockers: baseGate.openBlockerCount,
    targetOpenBlockers: targetGate.openBlockerCount,
    openBlockerDelta: targetGate.openBlockerCount - baseGate.openBlockerCount,
    baseResolutionPercent: baseGate.resolutionPercent,
    targetResolutionPercent: targetGate.resolutionPercent,
    baseResolutionLabel: baseGate.resolutionPercentLabel,
    targetResolutionLabel: targetGate.resolutionPercentLabel,
    resolutionDeltaLabel,
    baseStatus: base.approvalStatus,
    targetStatus: target.approvalStatus,
    statusTransitionLabel: `${RVS_APPROVAL_STATUS_LABELS[base.approvalStatus]} → ${RVS_APPROVAL_STATUS_LABELS[target.approvalStatus]}`,
  };
}

/**
 * Redacts local filesystem paths (including extensioned `file://` URLs) while preserving
 * ordinary URLs (`http://`/`https://`), versions (`v1.0`), fractions (`1/2`), and
 * extensionless text after `file:///`.
 */
export function redactLocalPathsSafe(text: string): string {
  if (!text) return "";
  return text
    .replace(
      /file:\/\/[^\s"'<>|)\]、。，．」』）]*\.[A-Za-z0-9]{1,12}(?=$|[\s"'<>|)\]、。，．」』）])/gi,
      "[ローカルパス除去]",
    )
    .replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'<>|)\]、。，．」』）]+/g, "[ローカルパス除去]")
    .replace(
      /(?<![A-Za-z0-9_])[A-Za-z]:(?:\\|\/(?!\/))(?:[^\\\s"'<>|)\]、。，．」』）]+(?:\\|\/))*[^\\\s"'<>|)\]、。，．」』）]*/g,
      "[ローカルパス除去]",
    )
    .replace(
      /(?<!\w)\/(?:Users|home|private\/var|var\/folders|tmp|opt|etc|mnt|media|Volumes)\/[^\s"'<>|)\]、。，．」』）]+/g,
      "[ローカルパス除去]",
    );
}

function isInvisibleOrWhitespacePrefix(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x7f ||
    code === 0x00a0 || // NBSP
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200f) || // spaces & ZWSP/ZWNJ/ZWJ/LRM/RLM
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x2060 ||
    code === 0x3000 || // fullwidth space
    code === 0xfeff // BOM
  );
}

function hasCsvFormulaRisk(raw: string): boolean {
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0d) {
      // Never skip leading TAB or CR
      return true;
    }
    if (isInvisibleOrWhitespacePrefix(code)) {
      i += 1;
      continue;
    }
    const ch = raw[i];
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

export function escapeCsvCellSafe(raw: string): string {
  // Check plain numeric strictly against untrimmed raw string
  const isPlainNumber = /^-?\d+(?:\.\d+)?$/.test(raw);
  const safe = !isPlainNumber && hasCsvFormulaRisk(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data)\s*:/gi;

function neutralizeDangerousSchemes(raw: string): string {
  // Strip BOM / zero-width characters solely for scheme detection, and replace matches
  const stripped = raw.replace(/[\uFEFF\u200B-\u200F\u2060]/g, "");
  if (!DANGEROUS_SCHEME_RE.test(stripped)) {
    return raw;
  }
  DANGEROUS_SCHEME_RE.lastIndex = 0;
  return stripped.replace(DANGEROUS_SCHEME_RE, "[危険スキーム遮断]:");
}

/**
 * Single-pass Markdown table cell escaper: neutralizes dangerous schemes (even with BOM),
 * redacts local paths, flattens newlines, and escapes Markdown/HTML metacharacters once.
 */
export function escapeMarkdownCellSafe(raw: string): string {
  const noCtrl = stripAllControlChars(raw.replace(/\r\n|\r|\n/g, " "), false);
  const noSchemes = neutralizeDangerousSchemes(noCtrl);
  const redacted = redactLocalPathsSafe(noSchemes);
  return redacted
    .replace(/[&<>|\\]/g, (ch) => {
      switch (ch) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case "|":
          return "\\|";
        case "\\":
          return "\\\\";
        default:
          return ch;
      }
    })
    .trim();
}

function sanitizeExportText(raw: string, allowNewlines: boolean): string {
  const noCtrl = stripAllControlChars(raw, allowNewlines);
  return redactLocalPathsSafe(noCtrl).trim();
}

function clampExportField(raw: string, maxLen: number, allowNewlines: boolean): string {
  const cleaned = sanitizeExportText(raw, allowNewlines);
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function serializeReviewStackStoragePack(
  versions: readonly ReviewVersionEntry[],
  notes: readonly ReviewThreadNote[],
  rate?: ReviewTimelineRate | null,
): ReviewVersionStackPack {
  const { rational, dropFrame } = resolveReviewStackRationalFps(rate);
  return {
    schema: RVS_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    fps: rational.num / rational.den,
    fpsNum: rational.num,
    fpsDen: rational.den,
    dropFrameTimecode: dropFrame,
    versions,
    notes,
  };
}

export function exportReviewVersionStackJson(
  versions: readonly ReviewVersionEntry[],
  notes: readonly ReviewThreadNote[],
  rate?: ReviewTimelineRate | null,
): string {
  const sanitizedVersions: ReviewVersionEntry[] = versions.map((v) => ({
    ...v,
    versionLabel: clampExportField(v.versionLabel, RVS_MAX_VERSION_LABEL_LEN, false) || "v1",
    author: clampExportField(v.author, RVS_MAX_META_LEN, false) || "確認者",
    summary: clampExportField(v.summary, RVS_MAX_SUMMARY_LEN, true),
  }));
  const sanitizedNotes: ReviewThreadNote[] = notes.map((n) => ({
    ...n,
    author: clampExportField(n.author, RVS_MAX_META_LEN, false) || "確認者",
    assignee: clampExportField(n.assignee, RVS_MAX_META_LEN, false) || "未割当",
    body: clampExportField(n.body, RVS_MAX_BODY_LEN, true) || "[ローカルパス除去]",
    replies: n.replies.map((r) => ({
      ...r,
      author: clampExportField(r.author, RVS_MAX_META_LEN, false) || "確認者",
      body: clampExportField(r.body, RVS_MAX_BODY_LEN, true) || "[ローカルパス除去]",
    })),
  }));
  return JSON.stringify(
    serializeReviewStackStoragePack(sanitizedVersions, sanitizedNotes, rate),
    null,
    2,
  );
}

export function exportReviewVersionStackCsv(
  versions: readonly ReviewVersionEntry[],
  notes: readonly ReviewThreadNote[],
  rate?: ReviewTimelineRate | null,
): string {
  const versionMap = new Map<string, ReviewVersionEntry>();
  for (const v of versions) versionMap.set(v.id, v);
  const sorted = sortNotesByTimecode(notes);

  const rows: string[] = [
    "版,版承認状態,タイムコード,フレーム,カテゴリ,重要度,状態,指摘者,役割,担当者,本文,返信数,返信内容",
  ];
  for (const note of sorted) {
    const version = versionMap.get(note.versionId);
    const tc = formatReviewStackTimecode(note.frameIndex, rate);
    const replyText = note.replies
      .map(
        (r) =>
          `${redactLocalPathsSafe(stripAllControlChars(r.author, false))}(${RVS_ROLE_LABELS[r.role]}): ${redactLocalPathsSafe(stripAllControlChars(r.body, true))}`,
      )
      .join(" / ");
    const cells = [
      version
        ? redactLocalPathsSafe(stripAllControlChars(version.versionLabel, false))
        : note.versionId,
      version ? RVS_APPROVAL_STATUS_LABELS[version.approvalStatus] : "—",
      tc,
      String(note.frameIndex),
      RVS_CATEGORY_LABELS[note.category],
      RVS_SEVERITY_LABELS[note.severity],
      RVS_NOTE_STATUS_LABELS[note.status],
      redactLocalPathsSafe(stripAllControlChars(note.author, false)),
      RVS_ROLE_LABELS[note.role],
      redactLocalPathsSafe(stripAllControlChars(note.assignee, false)),
      redactLocalPathsSafe(stripAllControlChars(note.body, true)),
      String(note.replies.length),
      replyText,
    ];
    rows.push(cells.map((c) => escapeCsvCellSafe(c)).join(","));
  }
  return `${RVS_CSV_BOM}${rows.join("\n")}`;
}

export function exportReviewVersionStackMarkdown(
  versions: readonly ReviewVersionEntry[],
  notes: readonly ReviewThreadNote[],
  rate?: ReviewTimelineRate | null,
  compareDiff?: VersionCompareDiff | null,
): string {
  const { rational, dropFrame } = resolveReviewStackRationalFps(rate);
  const fpsText =
    rational.den === 1
      ? `${rational.num}`
      : formatSafeMetric(Number((rational.num / rational.den).toFixed(3)));
  const versionMap = new Map<string, ReviewVersionEntry>();
  for (const v of versions) versionMap.set(v.id, v);

  const lines: string[] = [
    "# 改訂版スタック・差し戻し・承認記録シート",
    "",
    `- 基準フレームレート: ${fpsText} fps${dropFrame ? " (DF)" : ""}`,
    `- 改訂版数: ${versions.length} 版`,
    `- 総指摘数: ${notes.length} 件`,
  ];

  if (compareDiff) {
    lines.push(
      "",
      "## 2版比較サマリー",
      "",
      `| 項目 | ${escapeMarkdownCellSafe(compareDiff.baseLabel)} | ${escapeMarkdownCellSafe(compareDiff.targetLabel)} | 差分 (target - base) |`,
      "| --- | --- | --- | --- |",
      `| 総指摘件数 | ${formatSafeMetric(compareDiff.baseTotal)} | ${formatSafeMetric(compareDiff.targetTotal)} | ${formatSignedDelta(compareDiff.totalDelta)} |`,
      `| 未解決重大指摘 | ${formatSafeMetric(compareDiff.baseOpenBlockers)} | ${formatSafeMetric(compareDiff.targetOpenBlockers)} | ${formatSignedDelta(compareDiff.openBlockerDelta)} |`,
      `| 解決・確認済み率 | ${escapeMarkdownCellSafe(compareDiff.baseResolutionLabel)} | ${escapeMarkdownCellSafe(compareDiff.targetResolutionLabel)} | ${escapeMarkdownCellSafe(compareDiff.resolutionDeltaLabel)} |`,
      `| 承認状態変化 | ${escapeMarkdownCellSafe(RVS_APPROVAL_STATUS_LABELS[compareDiff.baseStatus])} | ${escapeMarkdownCellSafe(RVS_APPROVAL_STATUS_LABELS[compareDiff.targetStatus])} | ${escapeMarkdownCellSafe(compareDiff.statusTransitionLabel)} |`,
    );
  }

  lines.push(
    "",
    "## 改訂版一覧",
    "",
    "| 版 | 承認状態 | 作成者 | 役割 | 未解決重大 | 解決率 | 変更要約 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const v of versions) {
    const gate = evaluateApprovalGate(v.id, notes);
    lines.push(
      `| ${escapeMarkdownCellSafe(v.versionLabel)} | ${RVS_APPROVAL_STATUS_LABELS[v.approvalStatus]} | ${escapeMarkdownCellSafe(v.author)} | ${RVS_ROLE_LABELS[v.role]} | ${formatSafeMetric(gate.openBlockerCount)} | ${gate.resolutionPercentLabel} | ${escapeMarkdownCellSafe(v.summary || "—")} |`,
    );
  }

  lines.push(
    "",
    "## タイムコード連動指摘一覧",
    "",
    "| 版 | タイムコード | F | カテゴリ | 重要度 | 状態 | 指摘者 | 役割 | 担当 | 内容 | 返信 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const n of sortNotesByTimecode(notes)) {
    const vLabel = versionMap.get(n.versionId)?.versionLabel ?? n.versionId;
    const tc = formatReviewStackTimecode(n.frameIndex, rate);
    const replySummary =
      n.replies.length > 0
        ? n.replies.map((r) => `${r.author}(${RVS_ROLE_LABELS[r.role]}): ${r.body}`).join(" / ")
        : "—";
    lines.push(
      `| ${escapeMarkdownCellSafe(vLabel)} | ${tc} | ${formatSafeMetric(n.frameIndex)} | ${RVS_CATEGORY_LABELS[n.category]} | ${RVS_SEVERITY_LABELS[n.severity]} | ${RVS_NOTE_STATUS_LABELS[n.status]} | ${escapeMarkdownCellSafe(n.author)} | ${RVS_ROLE_LABELS[n.role]} | ${escapeMarkdownCellSafe(n.assignee)} | ${escapeMarkdownCellSafe(n.body)} | ${escapeMarkdownCellSafe(replySummary)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function severityToEdlColor(severity: ReviewNoteSeverity): string {
  switch (severity) {
    case "blocker":
      return "ResolveColorRed";
    case "major":
      return "ResolveColorYellow";
    default:
      return "ResolveColorBlue";
  }
}

export function exportReviewVersionStackEdl(
  versions: readonly ReviewVersionEntry[],
  notes: readonly ReviewThreadNote[],
  rate?: ReviewTimelineRate | null,
  options?: { readonly title?: string; readonly versionId?: "all" | string },
): string {
  const { dropFrame } = resolveReviewStackRationalFps(rate);
  const title =
    flattenSingleLineText(redactLocalPathsSafe(options?.title ?? "SHITATEYA REVIEW")) ||
    "SHITATEYA REVIEW";
  const versionMap = new Map<string, ReviewVersionEntry>();
  for (const v of versions) versionMap.set(v.id, v);

  const selectedNotes = sortNotesByTimecode(
    options?.versionId && options.versionId !== "all"
      ? notes.filter((n) => n.versionId === options.versionId)
      : notes,
  );

  const lines: string[] = [
    `TITLE: ${title}`,
    `FCM: ${dropFrame ? "DROP FRAME" : "NON-DROP FRAME"}`,
    "",
  ];

  selectedNotes.forEach((note, idx) => {
    const eventNo = String(idx + 1).padStart(3, "0");
    const tcIn = formatReviewStackTimecode(note.frameIndex, rate);
    const tcOut = formatReviewStackTimecode(note.frameIndex + 1, rate);
    const vLabel = flattenSingleLineText(
      redactLocalPathsSafe(versionMap.get(note.versionId)?.versionLabel ?? note.versionId),
    );
    const author = flattenSingleLineText(redactLocalPathsSafe(note.author));
    const assignee = flattenSingleLineText(redactLocalPathsSafe(note.assignee));
    const body = flattenSingleLineText(redactLocalPathsSafe(note.body));
    const comment = `[${vLabel}][${RVS_CATEGORY_LABELS[note.category]}][${RVS_SEVERITY_LABELS[note.severity]}][${RVS_NOTE_STATUS_LABELS[note.status]}] ${author}(${RVS_ROLE_LABELS[note.role]}) -> ${assignee}: ${body}`;
    lines.push(
      `${eventNo}  AX       V     C        ${tcIn} ${tcOut} ${tcIn} ${tcOut}`,
      `* FROM CLIP NAME: ${vLabel}`,
      `* LOC: ${tcIn} ${severityToEdlColor(note.severity)} ${comment}`,
      "",
    );
  });

  return lines.join("\n");
}

function isJsonWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

/**
 * Strict RFC 8259 raw JSON scanner executed BEFORE `JSON.parse`:
 * - Enforces UTF-8 byte length, max depth (`depth + 1 > maxDepth` on `{`/`[`), and max JSON value nodes.
 * - Rejects trailing characters, malformed array/object commas & colons, non-single root.
 * - Rejects pollution keys (`__proto__`, `constructor`, `prototype`, including `\uXXXX` escapes).
 * - Rejects duplicate decoded keys within the same object.
 * - Rejects unescaped control chars/`0x7F`, raw and `\uXXXX` lone/reversed surrogates (accepting valid pairs).
 * - Rejects non-finite numbers (including overflowing exponents like `1e400`).
 */
export function scanStrictJsonText(
  rawJson: string,
  limits: JsonScanLimits = SINGLE_PACK_JSON_LIMITS,
): ReviewValidationResult<true> {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    return { ok: false, error: "JSON データが空です。" };
  }
  const byteLen = getUtf8ByteLength(rawJson);
  if (byteLen > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes} bytes）を超えています（現在 ${byteLen} bytes）。`,
    };
  }

  const len = rawJson.length;
  let pos = 0;
  let nodeCount = 0;

  const skipWs = () => {
    while (pos < len && isJsonWhitespace(rawJson.charCodeAt(pos))) {
      pos += 1;
    }
  };

  const bumpNode = (): ReviewValidationResult<true> => {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      return {
        ok: false,
        error: `JSON のノード数が上限（${limits.maxNodes}）を超えています。`,
      };
    }
    return { ok: true, value: true };
  };

  const readHex4 = (startPos: number): number | null => {
    if (startPos + 4 > len) return null;
    for (let k = 0; k < 4; k += 1) {
      if (!isHexDigit(rawJson.charCodeAt(startPos + k))) return null;
    }
    return Number.parseInt(rawJson.slice(startPos, startPos + 4), 16);
  };

  const readStrictString = (isKey: boolean): ReviewValidationResult<string> => {
    if (rawJson.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "JSON 文字列の開始引用符がありません。" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const code = rawJson.charCodeAt(pos);
      if (code === 0x22) {
        pos += 1;
        if (isKey) {
          if (isForbiddenPollutionKey(out)) {
            return {
              ok: false,
              error: `セキュリティ上禁止されたキー（${out}）が含まれています。`,
            };
          }
          if (hasForbiddenControlChars(out, false)) {
            return { ok: false, error: "制御文字を含む JSON キーは許可されません。" };
          }
        }
        return { ok: true, value: out };
      }
      if (code <= 0x1f || code === 0x7f) {
        return { ok: false, error: "JSON 文字列内に生の制御文字または DEL が含まれています。" };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        if (pos + 1 >= len) {
          return { ok: false, error: "JSON 文字列内に孤立した上位サロゲートが含まれています。" };
        }
        const nextCode = rawJson.charCodeAt(pos + 1);
        if (nextCode < 0xdc00 || nextCode > 0xdfff) {
          return { ok: false, error: "JSON 文字列内に不正なサロゲートペアが含まれています。" };
        }
        out += rawJson[pos] + rawJson[pos + 1];
        pos += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "JSON 文字列内に孤立した下位サロゲートが含まれています。" };
      }
      if (code === 0x5c) {
        pos += 1;
        if (pos >= len) {
          return { ok: false, error: "JSON 文字列のエスケープが途中で終了しています。" };
        }
        const esc = rawJson[pos];
        pos += 1;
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
          case "b":
            return {
              ok: false,
              error: "JSON 文字列内に禁止された制御文字エスケープ（\\b）があります。",
            };
          case "f":
            return {
              ok: false,
              error: "JSON 文字列内に禁止された制御文字エスケープ（\\f）があります。",
            };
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
            const unit = readHex4(pos);
            if (unit === null) {
              return { ok: false, error: "JSON の \\uXXXX エスケープ形式が不正です。" };
            }
            pos += 4;
            if (unit >= 0xd800 && unit <= 0xdbff) {
              if (pos + 6 > len || rawJson[pos] !== "\\" || rawJson[pos + 1] !== "u") {
                return {
                  ok: false,
                  error: "JSON の \\uXXXX に孤立した上位サロゲートが含まれています。",
                };
              }
              const lowUnit = readHex4(pos + 2);
              if (lowUnit === null || lowUnit < 0xdc00 || lowUnit > 0xdfff) {
                return {
                  ok: false,
                  error: "JSON の \\uXXXX に不正なサロゲートペアが含まれています。",
                };
              }
              pos += 6;
              out += String.fromCharCode(unit, lowUnit);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              return {
                ok: false,
                error: "JSON の \\uXXXX に孤立した下位サロゲートが含まれています。",
              };
            } else {
              if (
                unit === 0x7f ||
                (unit <= 0x1f && unit !== 0x09 && unit !== 0x0a && unit !== 0x0d)
              ) {
                return {
                  ok: false,
                  error: "JSON 文字列に禁止された制御文字エスケープが含まれています。",
                };
              }
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            return { ok: false, error: `不正な JSON エスケープ（\\${esc}）が含まれています。` };
        }
        continue;
      }
      out += rawJson[pos];
      pos += 1;
    }
    return { ok: false, error: "閉じられていない JSON 文字列が含まれています。" };
  };

  const readNumber = (): ReviewValidationResult<true> => {
    const start = pos;
    if (rawJson[pos] === "-") pos += 1;
    if (pos >= len) return { ok: false, error: "不正な JSON 数値です。" };
    if (rawJson[pos] === "0") {
      pos += 1;
    } else if (rawJson[pos] >= "1" && rawJson[pos] <= "9") {
      while (pos < len && rawJson[pos] >= "0" && rawJson[pos] <= "9") pos += 1;
    } else {
      return { ok: false, error: "不正な JSON 数値です。" };
    }
    if (pos < len && rawJson[pos] === ".") {
      pos += 1;
      if (pos >= len || rawJson[pos] < "0" || rawJson[pos] > "9") {
        return { ok: false, error: "小数部がない不正な JSON 数値です。" };
      }
      while (pos < len && rawJson[pos] >= "0" && rawJson[pos] <= "9") pos += 1;
    }
    if (pos < len && (rawJson[pos] === "e" || rawJson[pos] === "E")) {
      pos += 1;
      if (pos < len && (rawJson[pos] === "+" || rawJson[pos] === "-")) pos += 1;
      if (pos >= len || rawJson[pos] < "0" || rawJson[pos] > "9") {
        return { ok: false, error: "指数部が不正な JSON 数値です。" };
      }
      while (pos < len && rawJson[pos] >= "0" && rawJson[pos] <= "9") pos += 1;
    }
    const token = rawJson.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return {
        ok: false,
        error: `有限数でない JSON 数値（${token.slice(0, 24)}）が含まれています。`,
      };
    }
    return { ok: true, value: true };
  };

  type ContainerFrame =
    | {
        readonly kind: "object";
        state: "key_or_end" | "key" | "colon" | "value" | "comma_or_end";
        seenKeys: Set<string>;
      }
    | { readonly kind: "array"; state: "value_or_end" | "value" | "comma_or_end" };

  const stack: ContainerFrame[] = [];
  let rootDone = false;

  const afterValue = (): ReviewValidationResult<true> => {
    const top = stack[stack.length - 1];
    if (!top) {
      rootDone = true;
      return { ok: true, value: true };
    }
    top.state = "comma_or_end";
    return { ok: true, value: true };
  };

  while (true) {
    skipWs();
    if (pos >= len) break;

    const top = stack[stack.length - 1];
    if (rootDone) {
      return { ok: false, error: "JSON ルートの後ろに余分な文字が存在します。" };
    }

    const ch = rawJson[pos];

    if (top?.kind === "object") {
      if (top.state === "key_or_end") {
        if (ch === "}") {
          stack.pop();
          pos += 1;
          afterValue();
          continue;
        }
        if (ch !== '"') {
          return { ok: false, error: "JSON オブジェクトのキーが文字列ではありません。" };
        }
        const keyRes = readStrictString(true);
        if (!keyRes.ok || keyRes.value === undefined) return { ok: false, error: keyRes.error };
        if (top.seenKeys.has(keyRes.value)) {
          return {
            ok: false,
            error: `同一オブジェクト内に重複したキー（${keyRes.value}）が含まれています。`,
          };
        }
        top.seenKeys.add(keyRes.value);
        top.state = "colon";
        continue;
      }
      if (top.state === "key") {
        if (ch !== '"') {
          return { ok: false, error: "末尾カンマまたは不正な JSON オブジェクトキーがあります。" };
        }
        const keyRes = readStrictString(true);
        if (!keyRes.ok || keyRes.value === undefined) return { ok: false, error: keyRes.error };
        if (top.seenKeys.has(keyRes.value)) {
          return {
            ok: false,
            error: `同一オブジェクト内に重複したキー（${keyRes.value}）が含まれています。`,
          };
        }
        top.seenKeys.add(keyRes.value);
        top.state = "colon";
        continue;
      }
      if (top.state === "colon") {
        if (ch !== ":") {
          return { ok: false, error: "JSON オブジェクトのキー後にコロンがありません。" };
        }
        pos += 1;
        top.state = "value";
        continue;
      }
      if (top.state === "comma_or_end") {
        if (ch === ",") {
          pos += 1;
          top.state = "key";
          continue;
        }
        if (ch === "}") {
          stack.pop();
          pos += 1;
          afterValue();
          continue;
        }
        return { ok: false, error: "JSON オブジェクトの区切り文字（, または }）が不正です。" };
      }
    } else if (top?.kind === "array") {
      if (top.state === "value_or_end" && ch === "]") {
        stack.pop();
        pos += 1;
        afterValue();
        continue;
      }
      if (top.state === "comma_or_end") {
        if (ch === ",") {
          pos += 1;
          top.state = "value";
          continue;
        }
        if (ch === "]") {
          stack.pop();
          pos += 1;
          afterValue();
          continue;
        }
        return { ok: false, error: "JSON 配列の区切り文字（, または ]）が不正です。" };
      }
    }

    // Parse a JSON value
    if (ch === "{") {
      if (stack.length + 1 > limits.maxDepth) {
        return {
          ok: false,
          error: `JSON の入れ子が上限（深さ ${limits.maxDepth}）を超えています。`,
        };
      }
      const nr = bumpNode();
      if (!nr.ok) return nr;
      pos += 1;
      stack.push({ kind: "object", state: "key_or_end", seenKeys: new Set() });
      continue;
    }
    if (ch === "[") {
      if (stack.length + 1 > limits.maxDepth) {
        return {
          ok: false,
          error: `JSON の入れ子が上限（深さ ${limits.maxDepth}）を超えています。`,
        };
      }
      const nr = bumpNode();
      if (!nr.ok) return nr;
      pos += 1;
      stack.push({ kind: "array", state: "value_or_end" });
      continue;
    }
    if (ch === '"') {
      const strRes = readStrictString(false);
      if (!strRes.ok) return { ok: false, error: strRes.error };
      const nr = bumpNode();
      if (!nr.ok) return nr;
      afterValue();
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const numRes = readNumber();
      if (!numRes.ok) return numRes;
      const nr = bumpNode();
      if (!nr.ok) return nr;
      afterValue();
      continue;
    }
    if (rawJson.startsWith("true", pos)) {
      pos += 4;
      const nr = bumpNode();
      if (!nr.ok) return nr;
      afterValue();
      continue;
    }
    if (rawJson.startsWith("false", pos)) {
      pos += 5;
      const nr = bumpNode();
      if (!nr.ok) return nr;
      afterValue();
      continue;
    }
    if (rawJson.startsWith("null", pos)) {
      pos += 4;
      const nr = bumpNode();
      if (!nr.ok) return nr;
      afterValue();
      continue;
    }

    return { ok: false, error: "JSON の構文が不正です。" };
  }

  if (stack.length > 0 || !rootDone) {
    return { ok: false, error: "JSON が途中で終了しているか、ルート値がありません。" };
  }

  return { ok: true, value: true };
}

function validateStrictId(raw: unknown, label: string): ReviewValidationResult<string> {
  if (typeof raw !== "string") return { ok: false, error: `${label}が文字列ではありません。` };
  if (hasLoneSurrogate(raw) || hasForbiddenControlChars(raw, false)) {
    return { ok: false, error: `${label}に不正な文字が含まれています。` };
  }
  const trimmed = raw.trim();
  if (!trimmed || raw.length > RVS_MAX_ID_LEN) {
    return { ok: false, error: `${label}が空または長さ上限超過です。` };
  }
  return { ok: true, value: raw };
}

function validateIsoTimestamp(raw: unknown, label: string): ReviewValidationResult<string> {
  if (typeof raw !== "string") return { ok: false, error: `${label}が文字列ではありません。` };
  if (hasLoneSurrogate(raw) || hasForbiddenControlChars(raw, false)) {
    return { ok: false, error: `${label}に不正な文字が含まれています。` };
  }
  if (!raw.trim() || raw.length > 64) {
    return { ok: false, error: `${label}の形式が不正です。` };
  }
  return { ok: true, value: raw };
}

export function validateReviewStackPayloadObject(
  parsed: unknown,
): ReviewValidationResult<ReviewVersionStackPack> {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "レビューパックのルート形式が不正です。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== RVS_PACK_SCHEMA) {
    return { ok: false, error: "未対応のレビュー版スタックパック形式です。" };
  }
  const exportedRes = validateIsoTimestamp(obj.exportedAt, "書き出し日時");
  if (!exportedRes.ok || exportedRes.value === undefined)
    return { ok: false, error: exportedRes.error };

  if (typeof obj.fps !== "number" || !Number.isFinite(obj.fps) || obj.fps <= 0) {
    return { ok: false, error: "フレームレート（fps）が正の有限数ではありません。" };
  }
  if (
    typeof obj.fpsNum !== "number" ||
    !Number.isSafeInteger(obj.fpsNum) ||
    obj.fpsNum <= 0 ||
    typeof obj.fpsDen !== "number" ||
    !Number.isSafeInteger(obj.fpsDen) ||
    obj.fpsDen <= 0
  ) {
    return { ok: false, error: "有理数フレームレート（fpsNum/fpsDen）が不正です。" };
  }
  if (typeof obj.dropFrameTimecode !== "boolean") {
    return { ok: false, error: "ドロップフレーム指定（dropFrameTimecode）が不正です。" };
  }
  const rational = resolveRationalFps(obj.fps, obj.fpsNum, obj.fpsDen);
  if (obj.dropFrameTimecode && !supportsDropFrame(rational)) {
    return { ok: false, error: "非対応フレームレートでドロップフレームが指定されています。" };
  }

  if (!Array.isArray(obj.versions)) {
    return { ok: false, error: "改訂版一覧（versions）が配列ではありません。" };
  }
  if (obj.versions.length > RVS_MAX_VERSIONS) {
    return { ok: false, error: `改訂版件数が上限（${RVS_MAX_VERSIONS} 版）を超えています。` };
  }
  if (!Array.isArray(obj.notes)) {
    return { ok: false, error: "指摘一覧（notes）が配列ではありません。" };
  }
  if (obj.notes.length > RVS_MAX_NOTES) {
    return { ok: false, error: `指摘件数が上限（${RVS_MAX_NOTES} 件）を超えています。` };
  }

  const versionIds = new Set<string>();
  const versionLabels = new Set<string>();
  const versions: ReviewVersionEntry[] = [];
  for (const rawV of obj.versions) {
    if (!rawV || typeof rawV !== "object" || Array.isArray(rawV)) {
      return { ok: false, error: "改訂版レコードが不正です。" };
    }
    const v = rawV as Record<string, unknown>;
    const idRes = validateStrictId(v.id, "版 ID");
    if (!idRes.ok || idRes.value === undefined) return { ok: false, error: idRes.error };
    if (versionIds.has(idRes.value)) {
      return { ok: false, error: `重複した版 ID（${idRes.value}）が含まれています。` };
    }
    const labelRes = isValidStrictText(
      v.versionLabel,
      "版番号",
      1,
      RVS_MAX_VERSION_LABEL_LEN,
      false,
    );
    if (!labelRes.ok || labelRes.value === undefined) return { ok: false, error: labelRes.error };
    const normLabel = normalizeVersionLabelKey(labelRes.value);
    if (versionLabels.has(normLabel)) {
      return { ok: false, error: `重複した版番号（${labelRes.value}）が含まれています。` };
    }
    const authorRes = isValidStrictText(v.author, "版作成者", 1, RVS_MAX_META_LEN, false);
    if (!authorRes.ok || authorRes.value === undefined)
      return { ok: false, error: authorRes.error };
    if (typeof v.role !== "string" || !VALID_ROLES.has(v.role)) {
      return { ok: false, error: "未対応の役割が含まれています。" };
    }
    const summaryRes = isValidStrictText(v.summary, "変更要約", 0, RVS_MAX_SUMMARY_LEN, true);
    if (!summaryRes.ok || summaryRes.value === undefined)
      return { ok: false, error: summaryRes.error };
    if (typeof v.approvalStatus !== "string" || !VALID_APPROVAL_STATUSES.has(v.approvalStatus)) {
      return { ok: false, error: "未対応の承認ステータスが含まれています。" };
    }
    const createdRes = validateIsoTimestamp(v.createdAt, "版作成日時");
    if (!createdRes.ok || createdRes.value === undefined)
      return { ok: false, error: createdRes.error };
    const updatedRes = validateIsoTimestamp(v.updatedAt, "版更新日時");
    if (!updatedRes.ok || updatedRes.value === undefined)
      return { ok: false, error: updatedRes.error };

    versionIds.add(idRes.value);
    versionLabels.add(normLabel);
    versions.push({
      id: idRes.value,
      versionLabel: labelRes.value.trim(),
      author: authorRes.value.trim(),
      role: v.role as ReviewRole,
      summary: summaryRes.value,
      approvalStatus: v.approvalStatus as ReviewApprovalStatus,
      createdAt: createdRes.value,
      updatedAt: updatedRes.value,
    });
  }

  const noteIds = new Set<string>();
  const replyIds = new Set<string>();
  const notes: ReviewThreadNote[] = [];
  for (const rawN of obj.notes) {
    if (!rawN || typeof rawN !== "object" || Array.isArray(rawN)) {
      return { ok: false, error: "指摘レコードが不正です。" };
    }
    const n = rawN as Record<string, unknown>;
    const idRes = validateStrictId(n.id, "指摘 ID");
    if (!idRes.ok || idRes.value === undefined) return { ok: false, error: idRes.error };
    if (noteIds.has(idRes.value)) {
      return { ok: false, error: `重複した指摘 ID（${idRes.value}）が含まれています。` };
    }
    if (typeof n.versionId !== "string" || !versionIds.has(n.versionId)) {
      return { ok: false, error: "存在しない版 ID を参照する孤立指摘が含まれています。" };
    }
    if (
      typeof n.frameIndex !== "number" ||
      !Number.isSafeInteger(n.frameIndex) ||
      n.frameIndex < 0 ||
      n.frameIndex > RVS_MAX_FRAME_INDEX
    ) {
      return { ok: false, error: "指摘のフレーム番号が負数・非整数・上限超過です。" };
    }
    const authorRes = isValidStrictText(n.author, "指摘者名", 1, RVS_MAX_META_LEN, false);
    if (!authorRes.ok || authorRes.value === undefined)
      return { ok: false, error: authorRes.error };
    if (typeof n.role !== "string" || !VALID_ROLES.has(n.role)) {
      return { ok: false, error: "未対応の指摘者役割が含まれています。" };
    }
    if (typeof n.category !== "string" || !VALID_CATEGORIES.has(n.category)) {
      return { ok: false, error: "未対応の指摘カテゴリが含まれています。" };
    }
    if (typeof n.severity !== "string" || !VALID_SEVERITIES.has(n.severity)) {
      return { ok: false, error: "未対応の重要度が含まれています。" };
    }
    const assigneeRes = isValidStrictText(n.assignee, "担当者名", 1, RVS_MAX_META_LEN, false);
    if (!assigneeRes.ok || assigneeRes.value === undefined)
      return { ok: false, error: assigneeRes.error };
    if (typeof n.status !== "string" || !VALID_NOTE_STATUSES.has(n.status)) {
      return { ok: false, error: "未対応の指摘ステータスが含まれています。" };
    }
    const bodyRes = isValidStrictText(n.body, "指摘本文", 1, RVS_MAX_BODY_LEN, true);
    if (!bodyRes.ok || bodyRes.value === undefined) return { ok: false, error: bodyRes.error };
    const createdRes = validateIsoTimestamp(n.createdAt, "指摘作成日時");
    if (!createdRes.ok || createdRes.value === undefined)
      return { ok: false, error: createdRes.error };
    const updatedRes = validateIsoTimestamp(n.updatedAt, "指摘更新日時");
    if (!updatedRes.ok || updatedRes.value === undefined)
      return { ok: false, error: updatedRes.error };

    if (!Array.isArray(n.replies)) {
      return { ok: false, error: "返信スレッドが配列ではありません。" };
    }
    if (n.replies.length > RVS_MAX_REPLIES_PER_NOTE) {
      return {
        ok: false,
        error: `返信件数が上限（${RVS_MAX_REPLIES_PER_NOTE} 件）を超えています。`,
      };
    }
    const replies: ReviewNoteReply[] = [];
    for (const rawR of n.replies) {
      if (!rawR || typeof rawR !== "object" || Array.isArray(rawR)) {
        return { ok: false, error: "返信要素が不正です。" };
      }
      const r = rawR as Record<string, unknown>;
      const rIdRes = validateStrictId(r.id, "返信 ID");
      if (!rIdRes.ok || rIdRes.value === undefined) return { ok: false, error: rIdRes.error };
      if (replyIds.has(rIdRes.value)) {
        return { ok: false, error: `重複した返信 ID（${rIdRes.value}）が含まれています。` };
      }
      const rAuthorRes = isValidStrictText(r.author, "返信者名", 1, RVS_MAX_META_LEN, false);
      if (!rAuthorRes.ok || rAuthorRes.value === undefined)
        return { ok: false, error: rAuthorRes.error };
      if (typeof r.role !== "string" || !VALID_ROLES.has(r.role)) {
        return { ok: false, error: "未対応の返信者役割が含まれています。" };
      }
      const rBodyRes = isValidStrictText(r.body, "返信本文", 1, RVS_MAX_BODY_LEN, true);
      if (!rBodyRes.ok || rBodyRes.value === undefined) return { ok: false, error: rBodyRes.error };
      const rCreatedRes = validateIsoTimestamp(r.createdAt, "返信作成日時");
      if (!rCreatedRes.ok || rCreatedRes.value === undefined)
        return { ok: false, error: rCreatedRes.error };

      replyIds.add(rIdRes.value);
      replies.push({
        id: rIdRes.value,
        author: rAuthorRes.value.trim(),
        role: r.role as ReviewRole,
        body: rBodyRes.value,
        createdAt: rCreatedRes.value,
      });
    }

    noteIds.add(idRes.value);
    notes.push({
      id: idRes.value,
      versionId: n.versionId,
      frameIndex: n.frameIndex,
      author: authorRes.value.trim(),
      role: n.role as ReviewRole,
      category: n.category as ReviewNoteCategory,
      severity: n.severity as ReviewNoteSeverity,
      assignee: assigneeRes.value.trim(),
      status: n.status as ReviewNoteStatus,
      body: bodyRes.value,
      replies,
      createdAt: createdRes.value,
      updatedAt: updatedRes.value,
    });
  }

  // Reject contradictory packs: approved / locked_master with unresolved blocker
  for (const version of versions) {
    if (isApprovalGatedStatus(version.approvalStatus)) {
      const gate = evaluateApprovalGate(version.id, notes);
      if (gate.openBlockerCount > 0) {
        return {
          ok: false,
          error: `改訂版「${version.versionLabel}」は「${RVS_APPROVAL_STATUS_LABELS[version.approvalStatus]}」状態ですが未解決の重大指摘が ${gate.openBlockerCount} 件残っているため矛盾データとして拒否しました。`,
        };
      }
    }
  }

  return {
    ok: true,
    value: {
      schema: RVS_PACK_SCHEMA,
      exportedAt: exportedRes.value,
      fps: obj.fps,
      fpsNum: obj.fpsNum,
      fpsDen: obj.fpsDen,
      dropFrameTimecode: obj.dropFrameTimecode,
      versions,
      notes,
    },
  };
}

export function parseAndValidateReviewStackPack(
  rawJson: string,
  limits: JsonScanLimits = SINGLE_PACK_JSON_LIMITS,
): ReviewValidationResult<ReviewVersionStackPack> {
  const scanRes = scanStrictJsonText(rawJson, limits);
  if (!scanRes.ok) return { ok: false, error: scanRes.error };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の構文解析に失敗しました。" };
  }
  return validateReviewStackPayloadObject(parsed);
}
