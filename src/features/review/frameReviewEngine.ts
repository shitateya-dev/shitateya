import {
  formatTimecodeForFrameRational,
  frameIndexForTimeMsRational,
  type RationalFpsSpec,
  resolveRationalFps,
  timeMsForFrameIndexRational,
} from "../../app/timecode";

export const FRAME_REVIEW_PACK_SCHEMA = "shitateya.frameReviewAnnotations.v1";
export const FRAME_REVIEW_UNDO_LIMIT = 50;
export const FRAME_REVIEW_MAX_FREEHAND_POINTS = 512;
export const FRAME_REVIEW_MAX_ONION_SKIN_RADIUS = 10;
export const FRAME_REVIEW_MAX_IMPORT_BYTES = 1024 * 1024; // 1 MiB (UTF-8 byte length)
export const FRAME_REVIEW_MAX_JSON_DEPTH = 16;
export const FRAME_REVIEW_MAX_JSON_NODES = 10_000;
export const FRAME_REVIEW_MAX_ANNOTATIONS = 1_000;
export const FRAME_REVIEW_MAX_REPLIES_PER_ANNOTATION = 200;
export const FRAME_REVIEW_MAX_TITLE_LEN = 120;
export const FRAME_REVIEW_MAX_BODY_LEN = 2_000;
export const FRAME_REVIEW_MAX_META_LEN = 80;
export const FRAME_REVIEW_MAX_VERSION_LEN = 32;
export const FRAME_REVIEW_MAX_FRAME_INDEX = 10_000_000;
export const CSV_UTF8_BOM = "\uFEFF";

export type FrameReviewTool = "select" | "arrow" | "rect" | "ellipse" | "freehand" | "pin";
export type FrameReviewDrawingTool = Exclude<FrameReviewTool, "select">;
export type FrameReviewPriority = "high" | "medium" | "low";
export type FrameReviewStatus = "open" | "in_progress" | "resolved";
export type FrameReviewColorToken = "danger" | "warn" | "info" | "ok" | "accent";
export type FrameReviewImportMode = "replace" | "merge";

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export type FrameReviewShape =
  | {
      readonly kind: "arrow";
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
    }
  | {
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | {
      readonly kind: "ellipse";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | {
      readonly kind: "freehand";
      readonly points: readonly NormalizedPoint[];
    }
  | {
      readonly kind: "pin";
      readonly x: number;
      readonly y: number;
    };

export interface FrameReviewReply {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface FrameReviewAnnotation {
  readonly id: string;
  readonly pinNumber: number;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly shape: FrameReviewShape;
  readonly colorToken: FrameReviewColorToken;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly assignee: string;
  readonly priority: FrameReviewPriority;
  readonly status: FrameReviewStatus;
  readonly versionTag: string;
  readonly replies: readonly FrameReviewReply[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FrameReviewFilterState {
  readonly status: "all" | FrameReviewStatus;
  readonly versionTag: "all" | string;
  readonly query: string;
}

export interface FrameReviewOnionSkinConfig {
  readonly enabled: boolean;
  readonly radiusFrames: number;
}

export interface VisibleFrameReviewItem {
  readonly annotation: FrameReviewAnnotation;
  readonly mode: "current" | "onion";
  readonly distanceFrames: number;
  readonly opacity: number;
}

export interface FrameReviewPackPayload {
  readonly schema: typeof FRAME_REVIEW_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly fps: number;
  readonly fpsNum: number;
  readonly fpsDen: number;
  readonly dropFrameTimecode: boolean;
  readonly nextPinNumber: number;
  readonly annotations: readonly FrameReviewAnnotation[];
}

export interface FrameReviewDraftInput {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly shape: FrameReviewShape;
  readonly colorToken: FrameReviewColorToken;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly assignee: string;
  readonly priority: FrameReviewPriority;
  readonly versionTag: string;
}

export interface FrameReviewValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

export interface FrameReviewTimelineRate {
  readonly fps: number;
  readonly fpsNum?: number | null;
  readonly fpsDen?: number | null;
  readonly dropFrameTimecode?: boolean | null;
}

export const FRAME_REVIEW_PRIORITY_LABELS: Record<FrameReviewPriority, string> = {
  high: "高",
  medium: "中",
  low: "低",
};

export const FRAME_REVIEW_STATUS_LABELS: Record<FrameReviewStatus, string> = {
  open: "未対応",
  in_progress: "対応中",
  resolved: "解決済み",
};

export const FRAME_REVIEW_TOOL_LABELS: Record<FrameReviewTool, string> = {
  select: "選択",
  arrow: "矢印",
  rect: "矩形",
  ellipse: "楕円",
  freehand: "手描き",
  pin: "番号ピン",
};

export const FRAME_REVIEW_SHAPE_LABELS: Record<FrameReviewShape["kind"], string> = {
  arrow: "矢印",
  rect: "矩形",
  ellipse: "楕円",
  freehand: "手描き",
  pin: "番号ピン",
};

export const FRAME_REVIEW_COLOR_OPTIONS: readonly {
  readonly id: FrameReviewColorToken;
  readonly label: string;
  readonly cssVar: string;
  readonly exportHex: string;
}[] = [
  { id: "danger", label: "赤", cssVar: "var(--status-danger)", exportHex: "#e05a5a" },
  { id: "warn", label: "黄", cssVar: "var(--status-warn)", exportHex: "#d9a441" },
  { id: "info", label: "青", cssVar: "var(--tone-cyan-fg)", exportHex: "#38bdf8" },
  { id: "ok", label: "緑", cssVar: "var(--status-ok)", exportHex: "#3fb97a" },
  { id: "accent", label: "強調", cssVar: "var(--accent-focus)", exportHex: "#4b8df8" },
];

const VALID_PRIORITIES = new Set<string>(["high", "medium", "low"]);
const VALID_STATUSES = new Set<string>(["open", "in_progress", "resolved"]);
const VALID_COLORS = new Set<string>(["danger", "warn", "info", "ok", "accent"]);
const FORBIDDEN_POLLUTION_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);
const utf8Encoder = new TextEncoder();

export function isDrawingTool(tool: FrameReviewTool): tool is FrameReviewDrawingTool {
  return tool !== "select";
}

export function resolveColorCssVar(token: FrameReviewColorToken): string {
  return (
    FRAME_REVIEW_COLOR_OPTIONS.find((item) => item.id === token)?.cssVar ?? "var(--status-danger)"
  );
}

export function resolveColorExportHex(token: FrameReviewColorToken): string {
  return FRAME_REVIEW_COLOR_OPTIONS.find((item) => item.id === token)?.exportHex ?? "#e05a5a";
}

export function getUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function resolveReviewRationalFps(rate?: FrameReviewTimelineRate | null): {
  readonly rational: RationalFpsSpec;
  readonly dropFrame: boolean;
} {
  const fps = rate?.fps && Number.isFinite(rate.fps) && rate.fps > 0 ? rate.fps : 30;
  const rational = resolveRationalFps(fps, rate?.fpsNum ?? undefined, rate?.fpsDen ?? undefined);
  return { rational, dropFrame: Boolean(rate?.dropFrameTimecode) };
}

export function frameIndexFromPlayheadMs(
  playheadMs: number,
  rate?: FrameReviewTimelineRate | null,
): number {
  const { rational } = resolveReviewRationalFps(rate);
  if (!Number.isFinite(playheadMs) || playheadMs <= 0) return 0;
  return frameIndexForTimeMsRational(playheadMs, rational);
}

export function playheadMsFromFrameIndex(
  frameIndex: number,
  rate?: FrameReviewTimelineRate | null,
): number {
  const { rational } = resolveReviewRationalFps(rate);
  const safeFrame = Number.isFinite(frameIndex) ? Math.max(0, Math.floor(frameIndex)) : 0;
  return timeMsForFrameIndexRational(safeFrame, rational);
}

export function formatReviewFrameTimecode(
  frameIndex: number,
  rate?: FrameReviewTimelineRate | null,
): string {
  const { rational, dropFrame } = resolveReviewRationalFps(rate);
  const safeFrame = Number.isFinite(frameIndex) ? Math.max(0, Math.floor(frameIndex)) : 0;
  return formatTimecodeForFrameRational(safeFrame, rational, dropFrame);
}

export function formatFrameRangeLabel(
  startFrame: number,
  endFrame: number,
  rate?: FrameReviewTimelineRate | null,
): string {
  const startTc = formatReviewFrameTimecode(startFrame, rate);
  if (endFrame <= startFrame) {
    return `${startTc} (${startFrame}F)`;
  }
  return `${startTc} (${startFrame}–${endFrame}F)`;
}

function roundNorm(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  const rounded = Math.round(clamped * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampNormalizedCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return roundNorm(value);
}

export function isStrictNormalizedCoord(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function isStrictNonNegativeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= FRAME_REVIEW_MAX_FRAME_INDEX
  );
}

function hasControlChars(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function stripControlChars(text: string, allowNewlines: boolean): string {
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

/**
 * Redacts local absolute filesystem paths (`file://`, `/Users/...`, `/home/...`,
 * Windows drive paths, UNC paths) before sharing reports externally.
 */
export function redactLocalPaths(text: string): string {
  if (!text) return "";
  return text
    .replace(/file:\/\/[^\s"'<>|)\]、。，．」』）]+/gi, "[ローカルパス除去]")
    .replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'<>|)\]、。，．」』）]+/g, "[ローカルパス除去]")
    .replace(
      /[A-Za-z]:(?:\\|\/)(?:[^\\\s"'<>|)\]、。，．」』）]+(?:\\|\/))*[^\\\s"'<>|)\]、。，．」』）]*/g,
      "[ローカルパス除去]",
    )
    .replace(
      /\/(?:Users|home|private\/var|var\/folders|tmp|opt|etc|mnt|media|Volumes)\/[^\s"'<>|)\]、。，．」』）]+/g,
      "[ローカルパス除去]",
    );
}

function perpendicularDistance(
  point: NormalizedPoint,
  lineStart: NormalizedPoint,
  lineEnd: NormalizedPoint,
): number {
  const dx = lineEnd.x - lineStart.x;
  const dy = lineEnd.y - lineStart.y;
  const denom = Math.hypot(dx, dy);
  if (denom < 1e-9) {
    return Math.hypot(point.x - lineStart.x, point.y - lineStart.y);
  }
  return (
    Math.abs(dy * point.x - dx * point.y + lineEnd.x * lineStart.y - lineEnd.y * lineStart.x) /
    denom
  );
}

/** Iterative Douglas-Peucker simplification (safe against call-stack overflow on long strokes). */
function simplifyDouglasPeuckerIterative(
  points: readonly NormalizedPoint[],
  epsilon: number,
  keep: Uint8Array,
): void {
  const stack: Array<readonly [number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const pair = stack.pop();
    if (!pair) continue;
    const [startIdx, endIdx] = pair;
    if (endIdx - startIdx <= 1) continue;
    let maxDist = -1;
    let splitIdx = -1;
    const start = points[startIdx];
    const end = points[endIdx];
    for (let i = startIdx + 1; i < endIdx; i += 1) {
      const dist = perpendicularDistance(points[i], start, end);
      if (dist > maxDist) {
        maxDist = dist;
        splitIdx = i;
      }
    }
    if (maxDist > epsilon && splitIdx > startIdx && splitIdx < endIdx) {
      keep[splitIdx] = 1;
      stack.push([startIdx, splitIdx]);
      stack.push([splitIdx, endIdx]);
    }
  }
}

export function decimateFreehandDeterministically(
  points: readonly NormalizedPoint[],
  maxPoints: number = FRAME_REVIEW_MAX_FREEHAND_POINTS,
): NormalizedPoint[] {
  const limit = Math.max(2, Math.floor(maxPoints));
  if (points.length <= limit) return points.map((p) => ({ x: p.x, y: p.y }));
  const result: NormalizedPoint[] = [];
  const lastIdx = points.length - 1;
  for (let i = 0; i < limit; i += 1) {
    const idx = i === limit - 1 ? lastIdx : Math.round((i * lastIdx) / (limit - 1));
    result.push({ x: points[idx].x, y: points[idx].y });
  }
  return result;
}

/**
 * Cleans finite `[0..1]` points, removes duplicate consecutive samples, applies
 * Douglas-Peucker simplification, and deterministically enforces `maxPoints`.
 */
export function simplifyFreehandPoints(
  rawPoints: readonly NormalizedPoint[],
  epsilon = 0.0025,
  maxPoints: number = FRAME_REVIEW_MAX_FREEHAND_POINTS,
): NormalizedPoint[] {
  const cleaned: NormalizedPoint[] = [];
  for (const pt of rawPoints) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const norm = { x: roundNorm(pt.x), y: roundNorm(pt.y) };
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(norm.x - prev.x, norm.y - prev.y) >= 0.0008) {
      cleaned.push(norm);
    }
  }
  if (cleaned.length < 2) return [];
  const safeEpsilon = Number.isFinite(epsilon) && epsilon > 0 ? epsilon : 0;
  let simplified: NormalizedPoint[];
  if (safeEpsilon > 0 && cleaned.length > 2) {
    const keep = new Uint8Array(cleaned.length);
    keep[0] = 1;
    keep[cleaned.length - 1] = 1;
    simplifyDouglasPeuckerIterative(cleaned, safeEpsilon, keep);
    simplified = cleaned.filter((_, i) => keep[i] === 1);
  } else {
    simplified = cleaned;
  }
  if (simplified.length < 2) return [];
  return decimateFreehandDeterministically(simplified, maxPoints);
}

export function normalizeDrawnShape(
  tool: FrameReviewDrawingTool,
  start: NormalizedPoint,
  end: NormalizedPoint,
  freehandPoints?: readonly NormalizedPoint[],
): FrameReviewShape | null {
  if (!Number.isFinite(start.x) || !Number.isFinite(start.y)) return null;
  if (!Number.isFinite(end.x) || !Number.isFinite(end.y)) return null;

  if (tool === "pin") {
    return {
      kind: "pin",
      x: roundNorm(start.x),
      y: roundNorm(start.y),
    };
  }

  if (tool === "freehand") {
    const points = simplifyFreehandPoints(freehandPoints ?? [start, end]);
    if (points.length < 2) return null;
    let totalLen = 0;
    for (let i = 1; i < points.length; i += 1) {
      totalLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    if (totalLen < 0.008) return null;
    return { kind: "freehand", points };
  }

  const sx = roundNorm(start.x);
  const sy = roundNorm(start.y);
  const ex = roundNorm(end.x);
  const ey = roundNorm(end.y);

  if (tool === "arrow") {
    if (Math.hypot(ex - sx, ey - sy) < 0.015) return null;
    return { kind: "arrow", fromX: sx, fromY: sy, toX: ex, toY: ey };
  }

  const x = Math.min(sx, ex);
  const y = Math.min(sy, ey);
  const w = roundNorm(Math.abs(ex - sx));
  const h = roundNorm(Math.abs(ey - sy));
  if (w < 0.012 || h < 0.012) return null;
  // Clamp width/height so x + w <= 1 and y + h <= 1 strictly even after rounding.
  const safeW = Math.min(w, roundNorm(1 - x));
  const safeH = Math.min(h, roundNorm(1 - y));
  if (safeW <= 0 || safeH <= 0) return null;

  return { kind: tool, x, y, w: safeW, h: safeH };
}

export function validateStrictShape(raw: unknown): FrameReviewValidationResult<FrameReviewShape> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "図形データが不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  if (kind === "pin") {
    if (!isStrictNormalizedCoord(obj.x) || !isStrictNormalizedCoord(obj.y)) {
      return { ok: false, error: "番号ピンの座標が 0..1 の範囲外または不正です。" };
    }
    return { ok: true, value: { kind: "pin", x: obj.x, y: obj.y } };
  }
  if (kind === "arrow") {
    if (
      !isStrictNormalizedCoord(obj.fromX) ||
      !isStrictNormalizedCoord(obj.fromY) ||
      !isStrictNormalizedCoord(obj.toX) ||
      !isStrictNormalizedCoord(obj.toY)
    ) {
      return { ok: false, error: "矢印の座標が 0..1 の範囲外または不正です。" };
    }
    if (Math.hypot(obj.toX - obj.fromX, obj.toY - obj.fromY) < 0.001) {
      return { ok: false, error: "矢印の長さがゼロです。" };
    }
    return {
      ok: true,
      value: {
        kind: "arrow",
        fromX: obj.fromX,
        fromY: obj.fromY,
        toX: obj.toX,
        toY: obj.toY,
      },
    };
  }
  if (kind === "rect" || kind === "ellipse") {
    if (
      !isStrictNormalizedCoord(obj.x) ||
      !isStrictNormalizedCoord(obj.y) ||
      !isStrictNormalizedCoord(obj.w) ||
      !isStrictNormalizedCoord(obj.h)
    ) {
      return { ok: false, error: "矩形・楕円の座標が 0..1 の範囲外または不正です。" };
    }
    if (obj.w <= 0 || obj.h <= 0) {
      return { ok: false, error: "矩形・楕円の幅・高さは正の値である必要があります。" };
    }
    if (obj.x + obj.w > 1 || obj.y + obj.h > 1) {
      return { ok: false, error: "矩形・楕円がフレーム境界（0..1）をはみ出しています。" };
    }
    return { ok: true, value: { kind, x: obj.x, y: obj.y, w: obj.w, h: obj.h } };
  }
  if (kind === "freehand") {
    if (!Array.isArray(obj.points)) {
      return { ok: false, error: "手描き線の点列が不正です。" };
    }
    if (obj.points.length < 2 || obj.points.length > FRAME_REVIEW_MAX_FREEHAND_POINTS) {
      return {
        ok: false,
        error: `手描き線の点数は 2〜${FRAME_REVIEW_MAX_FREEHAND_POINTS} 点である必要があります。`,
      };
    }
    const points: NormalizedPoint[] = [];
    for (const pt of obj.points) {
      if (!pt || typeof pt !== "object" || Array.isArray(pt)) {
        return { ok: false, error: "手描き線の座標要素が不正です。" };
      }
      const p = pt as Record<string, unknown>;
      if (!isStrictNormalizedCoord(p.x) || !isStrictNormalizedCoord(p.y)) {
        return { ok: false, error: "手描き線の座標が 0..1 の範囲外または不正です。" };
      }
      points.push({ x: p.x, y: p.y });
    }
    let totalLen = 0;
    for (let i = 1; i < points.length; i += 1) {
      totalLen += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    if (totalLen < 0.001) {
      return { ok: false, error: "手描き線の長さがゼロ（退化線）です。" };
    }
    return { ok: true, value: { kind: "freehand", points } };
  }
  return { ok: false, error: "未対応の図形種別が含まれています。" };
}

export function validateDraftInput(
  input: FrameReviewDraftInput,
): FrameReviewValidationResult<FrameReviewDraftInput> {
  if (!isStrictNonNegativeInt(input.startFrame) || !isStrictNonNegativeInt(input.endFrame)) {
    return { ok: false, error: "フレーム番号は 0 以上の整数で指定してください。" };
  }
  if (input.startFrame > input.endFrame) {
    return { ok: false, error: "開始フレームは終了フレーム以下で指定してください。" };
  }
  const shapeRes = validateStrictShape(input.shape);
  if (!shapeRes.ok || !shapeRes.value) {
    return { ok: false, error: shapeRes.error ?? "図形データが不正です。" };
  }
  if (!VALID_COLORS.has(input.colorToken)) {
    return { ok: false, error: "注釈色の指定が不正です。" };
  }
  if (!VALID_PRIORITIES.has(input.priority)) {
    return { ok: false, error: "優先度の指定が不正です。" };
  }
  const title = input.title.trim();
  if (!title) {
    return { ok: false, error: "タイトルを入力してください。" };
  }
  if (title.length > FRAME_REVIEW_MAX_TITLE_LEN) {
    return {
      ok: false,
      error: `タイトルは ${FRAME_REVIEW_MAX_TITLE_LEN} 文字以内で入力してください。`,
    };
  }
  if (hasControlChars(title, false)) {
    return { ok: false, error: "タイトルに制御文字は使用できません。" };
  }
  const body = input.body.trim();
  if (!body) {
    return { ok: false, error: "修正コメント本文を入力してください。" };
  }
  if (body.length > FRAME_REVIEW_MAX_BODY_LEN) {
    return { ok: false, error: `本文は ${FRAME_REVIEW_MAX_BODY_LEN} 文字以内で入力してください。` };
  }
  if (hasControlChars(body, true)) {
    return { ok: false, error: "本文に不正な制御文字が含まれています。" };
  }
  const author = input.author.trim() || "確認者";
  const assignee = input.assignee.trim() || "未割当";
  const versionTag = input.versionTag.trim() || "v1";
  if (author.length > FRAME_REVIEW_MAX_META_LEN || hasControlChars(author, false)) {
    return {
      ok: false,
      error: `作成者は ${FRAME_REVIEW_MAX_META_LEN} 文字以内で入力してください。`,
    };
  }
  if (assignee.length > FRAME_REVIEW_MAX_META_LEN || hasControlChars(assignee, false)) {
    return {
      ok: false,
      error: `担当者は ${FRAME_REVIEW_MAX_META_LEN} 文字以内で入力してください。`,
    };
  }
  if (versionTag.length > FRAME_REVIEW_MAX_VERSION_LEN || hasControlChars(versionTag, false)) {
    return {
      ok: false,
      error: `版タグは ${FRAME_REVIEW_MAX_VERSION_LEN} 文字以内で入力してください。`,
    };
  }

  return {
    ok: true,
    value: {
      startFrame: input.startFrame,
      endFrame: input.endFrame,
      shape: shapeRes.value,
      colorToken: input.colorToken,
      title,
      body,
      author,
      assignee,
      priority: input.priority,
      versionTag,
    },
  };
}

/**
 * Computes distance from frame `f` to inclusive range `[startFrame, endFrame]`:
 * 0 if inside, otherwise `min(|f - startFrame|, |f - endFrame|)`.
 */
export function frameDistanceToRange(frame: number, startFrame: number, endFrame: number): number {
  if (frame >= startFrame && frame <= endFrame) return 0;
  if (frame < startFrame) return startFrame - frame;
  return frame - endFrame;
}

export function resolveVisibleAnnotationsAtFrame(
  annotations: readonly FrameReviewAnnotation[],
  currentFrame: number,
  onionSkin: FrameReviewOnionSkinConfig,
): VisibleFrameReviewItem[] {
  const safeFrame = Math.max(0, Math.floor(Number.isFinite(currentFrame) ? currentFrame : 0));
  const clampedRadius = onionSkin.enabled
    ? Math.max(1, Math.min(FRAME_REVIEW_MAX_ONION_SKIN_RADIUS, Math.round(onionSkin.radiusFrames)))
    : 0;
  const visible: VisibleFrameReviewItem[] = [];
  for (const annotation of annotations) {
    const distance = frameDistanceToRange(safeFrame, annotation.startFrame, annotation.endFrame);
    if (distance === 0) {
      visible.push({ annotation, mode: "current", distanceFrames: 0, opacity: 1 });
    } else if (clampedRadius > 0 && distance <= clampedRadius) {
      const ratio = 1 - distance / (clampedRadius + 1);
      const opacity = Math.round(Math.max(0.12, Math.min(0.55, ratio * 0.6)) * 100) / 100;
      visible.push({ annotation, mode: "onion", distanceFrames: distance, opacity });
    }
  }
  // Draw onion-skin ghosts behind current-frame annotations so active items stay sharp.
  visible.sort((a, b) => {
    if (a.mode !== b.mode) return a.mode === "onion" ? -1 : 1;
    if (a.distanceFrames !== b.distanceFrames) return b.distanceFrames - a.distanceFrames;
    return a.annotation.pinNumber - b.annotation.pinNumber;
  });
  return visible;
}

export function filterFrameReviewAnnotations(
  annotations: readonly FrameReviewAnnotation[],
  filter: FrameReviewFilterState,
): FrameReviewAnnotation[] {
  const q = filter.query.trim().toLowerCase();
  return annotations.filter((ann) => {
    if (filter.status !== "all" && ann.status !== filter.status) return false;
    if (filter.versionTag !== "all" && ann.versionTag !== filter.versionTag) return false;
    if (!q) return true;
    const repliesText = ann.replies.map((r) => `${r.author} ${r.body}`).join(" ");
    const haystack = [
      `#${ann.pinNumber}`,
      ann.title,
      ann.body,
      ann.author,
      ann.assignee,
      ann.versionTag,
      FRAME_REVIEW_STATUS_LABELS[ann.status],
      FRAME_REVIEW_PRIORITY_LABELS[ann.priority],
      FRAME_REVIEW_SHAPE_LABELS[ann.shape.kind],
      String(ann.startFrame),
      repliesText,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function listUniqueVersionTags(annotations: readonly FrameReviewAnnotation[]): string[] {
  const set = new Set<string>();
  for (const ann of annotations) {
    if (ann.versionTag) set.add(ann.versionTag);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
}

function sanitizeExportText(raw: string, allowNewlines = false): string {
  const noCtrl = stripControlChars(raw, allowNewlines);
  return redactLocalPaths(noCtrl).trim();
}

/**
 * RFC 4180 CSV cell escaping with formula-injection neutralization.
 * Guards leading `=`, `+`, `-`, `@`, tab, CR, including after leading whitespace/newlines,
 * while leaving plain numeric values (e.g. `12`, `-3`, `0.5`) untouched.
 */
function hasFormulaInjectionPrefix(raw: string): boolean {
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code <= 0x20 || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n") {
      if (raw[i] === "\t" || raw[i] === "\r") return true;
      i += 1;
      continue;
    }
    const ch = raw[i];
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

export function escapeReviewCsvCell(raw: string): string {
  // Check plain numeric strictly against untrimmed raw so leading \t/\r/-/+ are never bypassed
  const isPlainNumber = /^-?\d+(?:\.\d+)?$/.test(raw);
  const safe = !isPlainNumber && hasFormulaInjectionPrefix(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeReviewMarkdownCell(raw: string): string {
  return raw
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function clampSanitizedText(raw: string, maxLen: number, allowNewlines: boolean): string {
  const cleaned = sanitizeExportText(raw, allowNewlines);
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function buildSanitizedExportAnnotation(ann: FrameReviewAnnotation): FrameReviewAnnotation {
  return {
    ...ann,
    title: clampSanitizedText(ann.title, FRAME_REVIEW_MAX_TITLE_LEN, false) || "[ローカルパス除去]",
    body: clampSanitizedText(ann.body, FRAME_REVIEW_MAX_BODY_LEN, true) || "[ローカルパス除去]",
    author: clampSanitizedText(ann.author, FRAME_REVIEW_MAX_META_LEN, false) || "確認者",
    assignee: clampSanitizedText(ann.assignee, FRAME_REVIEW_MAX_META_LEN, false) || "未割当",
    versionTag: clampSanitizedText(ann.versionTag, FRAME_REVIEW_MAX_VERSION_LEN, false) || "v1",
    replies: ann.replies.map((reply) => ({
      ...reply,
      author: clampSanitizedText(reply.author, FRAME_REVIEW_MAX_META_LEN, false) || "確認者",
      body: clampSanitizedText(reply.body, FRAME_REVIEW_MAX_BODY_LEN, true) || "[ローカルパス除去]",
    })),
  };
}

/**
 * Serializes annotations for INTERNAL persistence WITHOUT mutating user text
 * via `redactLocalPaths` (which would expand text length and cause reload failure).
 */
export function serializeFrameReviewStoragePack(
  annotations: readonly FrameReviewAnnotation[],
  nextPinNumber: number,
  rate?: FrameReviewTimelineRate | null,
): string {
  const { rational, dropFrame } = resolveReviewRationalFps(rate);
  const payload: FrameReviewPackPayload = {
    schema: FRAME_REVIEW_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    fps: rational.num / rational.den,
    fpsNum: rational.num,
    fpsDen: rational.den,
    dropFrameTimecode: dropFrame,
    nextPinNumber: Math.max(
      1,
      nextPinNumber,
      annotations.reduce((max, a) => Math.max(max, a.pinNumber + 1), 1),
    ),
    annotations,
  };
  return JSON.stringify(payload);
}

export function exportFrameReviewJson(
  annotations: readonly FrameReviewAnnotation[],
  nextPinNumber: number,
  rate?: FrameReviewTimelineRate | null,
): string {
  const { rational, dropFrame } = resolveReviewRationalFps(rate);
  const sanitized = annotations.map(buildSanitizedExportAnnotation);
  const payload: FrameReviewPackPayload = {
    schema: FRAME_REVIEW_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    fps: rational.num / rational.den,
    fpsNum: rational.num,
    fpsDen: rational.den,
    dropFrameTimecode: dropFrame,
    nextPinNumber: Math.max(
      1,
      nextPinNumber,
      sanitized.reduce((max, a) => Math.max(max, a.pinNumber + 1), 1),
    ),
    annotations: sanitized,
  };
  return JSON.stringify(payload, null, 2);
}

export function exportFrameReviewMarkdown(
  annotations: readonly FrameReviewAnnotation[],
  rate?: FrameReviewTimelineRate | null,
): string {
  const items = annotations.map(buildSanitizedExportAnnotation);
  const openCount = items.filter((it) => it.status !== "resolved").length;
  const { rational } = resolveReviewRationalFps(rate);
  const fpsDisplay =
    rational.den === 1 ? `${rational.num}` : (rational.num / rational.den).toFixed(3);
  const lines: string[] = [
    "# フレーム注釈・差し戻し確認シート",
    "",
    `- 総件数: ${items.length} 件（未解決: ${openCount} 件）`,
    `- 基準フレームレート: ${fpsDisplay} fps`,
    "",
    "| # | タイムコード | フレーム | 版 | 優先度 | 状態 | 種別 | タイトル | 内容 | 作成者 | 担当者 | 返信 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const it of items) {
    const tc = formatReviewFrameTimecode(it.startFrame, rate);
    const frameSpan =
      it.endFrame > it.startFrame ? `${it.startFrame}–${it.endFrame}F` : `${it.startFrame}F`;
    const replySummary =
      it.replies.length > 0 ? it.replies.map((r) => `${r.author}: ${r.body}`).join(" / ") : "—";
    lines.push(
      `| #${it.pinNumber} | ${tc} | ${frameSpan} | ${escapeReviewMarkdownCell(it.versionTag)} | ${FRAME_REVIEW_PRIORITY_LABELS[it.priority]} | ${FRAME_REVIEW_STATUS_LABELS[it.status]} | ${FRAME_REVIEW_SHAPE_LABELS[it.shape.kind]} | ${escapeReviewMarkdownCell(it.title)} | ${escapeReviewMarkdownCell(it.body)} | ${escapeReviewMarkdownCell(it.author)} | ${escapeReviewMarkdownCell(it.assignee)} | ${escapeReviewMarkdownCell(replySummary)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function exportFrameReviewCsv(
  annotations: readonly FrameReviewAnnotation[],
  rate?: FrameReviewTimelineRate | null,
): string {
  const items = annotations.map(buildSanitizedExportAnnotation);
  const rows: string[] = [
    "番号,タイムコード,開始フレーム,終了フレーム,版,優先度,状態,種別,タイトル,内容,作成者,担当者,返信",
  ];
  for (const it of items) {
    const tc = formatReviewFrameTimecode(it.startFrame, rate);
    const replySummary = it.replies.map((r) => `${r.author}: ${r.body}`).join(" / ");
    rows.push(
      [
        String(it.pinNumber),
        tc,
        String(it.startFrame),
        String(it.endFrame),
        it.versionTag,
        FRAME_REVIEW_PRIORITY_LABELS[it.priority],
        FRAME_REVIEW_STATUS_LABELS[it.status],
        FRAME_REVIEW_SHAPE_LABELS[it.shape.kind],
        it.title,
        it.body,
        it.author,
        it.assignee,
        replySummary,
      ]
        .map((cell) => escapeReviewCsvCell(cell))
        .join(","),
    );
  }
  return `${CSV_UTF8_BOM}${rows.join("\n")}`;
}

function decodeJsonStringLiteralKey(rawKeyToken: string): string | null {
  try {
    const decoded: unknown = JSON.parse(rawKeyToken);
    return typeof decoded === "string" ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Scans raw JSON text BEFORE `JSON.parse` so `\uXXXX`-escaped prototype-pollution
 * keys (`__proto__`, `constructor`, `prototype`), control-character keys, excessive
 * nesting depth, and excessive node count are rejected atomically.
 */
export function scanRawJsonSafety(rawJson: string): FrameReviewValidationResult<true> {
  if (getUtf8ByteLength(rawJson) > FRAME_REVIEW_MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: `JSON サイズが上限（1 MiB / ${FRAME_REVIEW_MAX_IMPORT_BYTES} bytes）を超えています。`,
    };
  }
  const len = rawJson.length;
  let i = 0;
  let nodeCount = 0;
  const stack: Array<{ readonly kind: "object" | "array"; expectKey: boolean }> = [];

  const bumpNode = (): boolean => {
    nodeCount += 1;
    return nodeCount <= FRAME_REVIEW_MAX_JSON_NODES;
  };

  while (i < len) {
    const ch = rawJson[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }

    if (ch === "{") {
      if (stack.length >= FRAME_REVIEW_MAX_JSON_DEPTH) {
        return {
          ok: false,
          error: `JSON の入れ子が上限（深さ ${FRAME_REVIEW_MAX_JSON_DEPTH}）を超えています。`,
        };
      }
      if (!bumpNode()) {
        return {
          ok: false,
          error: `JSON のノード数が上限（${FRAME_REVIEW_MAX_JSON_NODES}）を超えています。`,
        };
      }
      stack.push({ kind: "object", expectKey: true });
      i += 1;
      continue;
    }

    if (ch === "[") {
      if (stack.length >= FRAME_REVIEW_MAX_JSON_DEPTH) {
        return {
          ok: false,
          error: `JSON の入れ子が上限（深さ ${FRAME_REVIEW_MAX_JSON_DEPTH}）を超えています。`,
        };
      }
      if (!bumpNode()) {
        return {
          ok: false,
          error: `JSON のノード数が上限（${FRAME_REVIEW_MAX_JSON_NODES}）を超えています。`,
        };
      }
      stack.push({ kind: "array", expectKey: false });
      i += 1;
      continue;
    }

    if (ch === "}" || ch === "]") {
      const top = stack.pop();
      const expected = ch === "}" ? "object" : "array";
      if (!top || top.kind !== expected) {
        return { ok: false, error: "JSON の括弧対応が不正です。" };
      }
      i += 1;
      continue;
    }

    if (ch === ",") {
      const top = stack[stack.length - 1];
      if (!top) {
        return { ok: false, error: "JSON のカンマ位置が不正です。" };
      }
      if (top.kind === "object") {
        top.expectKey = true;
      }
      i += 1;
      continue;
    }

    if (ch === ":") {
      const top = stack[stack.length - 1];
      if (top?.kind !== "object") {
        return { ok: false, error: "JSON のコロン位置が不正です。" };
      }
      top.expectKey = false;
      i += 1;
      continue;
    }

    if (ch === '"') {
      const start = i;
      i += 1;
      let escaped = false;
      let closed = false;
      while (i < len) {
        const sc = rawJson[i];
        if (escaped) {
          escaped = false;
          i += 1;
          continue;
        }
        if (sc === "\\") {
          escaped = true;
          i += 1;
          continue;
        }
        if (sc === '"') {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { ok: false, error: "閉じられていない JSON 文字列が含まれています。" };
      }
      const token = rawJson.slice(start, i);
      const decoded = decodeJsonStringLiteralKey(token);
      if (decoded === null) {
        return { ok: false, error: "JSON 文字列またはエスケープ形式が不正です。" };
      }
      const top = stack[stack.length - 1];
      if (top && top.kind === "object" && top.expectKey) {
        if (FORBIDDEN_POLLUTION_KEYS.has(decoded)) {
          return {
            ok: false,
            error: `セキュリティ上禁止されたキー（${decoded}）が含まれているため取り込めません。`,
          };
        }
        if (hasControlChars(decoded, false)) {
          return {
            ok: false,
            error: "制御文字を含むキーが含まれているため取り込めません。",
          };
        }
      }
      if (!bumpNode()) {
        return {
          ok: false,
          error: `JSON のノード数が上限（${FRAME_REVIEW_MAX_JSON_NODES}）を超えています。`,
        };
      }
      continue;
    }

    // Primitive literal (number / true / false / null)
    while (i < len && !/[\s,\]}:]/.test(rawJson[i])) {
      i += 1;
    }
    if (!bumpNode()) {
      return {
        ok: false,
        error: `JSON のノード数が上限（${FRAME_REVIEW_MAX_JSON_NODES}）を超えています。`,
      };
    }
  }

  if (stack.length !== 0) {
    return { ok: false, error: "閉じられていない JSON オブジェクトまたは配列があります。" };
  }

  return { ok: true, value: true };
}

function validateStrictAnnotationRecord(
  raw: unknown,
  seenIds: Set<string>,
): FrameReviewValidationResult<FrameReviewAnnotation> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "注釈レコードが不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim() || obj.id.length > 128) {
    return { ok: false, error: "注釈 ID が不正です。" };
  }
  if (hasControlChars(obj.id, false)) {
    return { ok: false, error: "注釈 ID に制御文字が含まれています。" };
  }
  if (seenIds.has(obj.id)) {
    return { ok: false, error: `重複した注釈 ID（${obj.id}）が含まれています。` };
  }
  seenIds.add(obj.id);

  if (
    typeof obj.pinNumber !== "number" ||
    !Number.isSafeInteger(obj.pinNumber) ||
    obj.pinNumber < 1
  ) {
    return { ok: false, error: "番号ピンの番号（pinNumber）は 1 以上の整数である必要があります。" };
  }
  if (!isStrictNonNegativeInt(obj.startFrame) || !isStrictNonNegativeInt(obj.endFrame)) {
    return { ok: false, error: "フレーム範囲が負数・非整数・上限超過です。" };
  }
  if (obj.startFrame > obj.endFrame) {
    return { ok: false, error: "開始フレームが終了フレームより大きいレコードが含まれています。" };
  }
  const shapeRes = validateStrictShape(obj.shape);
  if (!shapeRes.ok || !shapeRes.value) {
    return { ok: false, error: shapeRes.error ?? "図形データが不正です。" };
  }
  if (typeof obj.colorToken !== "string" || !VALID_COLORS.has(obj.colorToken)) {
    return { ok: false, error: "未対応の注釈色トークンが含まれています。" };
  }
  if (typeof obj.priority !== "string" || !VALID_PRIORITIES.has(obj.priority)) {
    return { ok: false, error: "未対応の優先度が含まれています。" };
  }
  if (typeof obj.status !== "string" || !VALID_STATUSES.has(obj.status)) {
    return { ok: false, error: "未対応の対応状態が含まれています。" };
  }

  const checkText = (
    value: unknown,
    label: string,
    maxLen: number,
    allowNewlines: boolean,
    required: boolean,
  ): FrameReviewValidationResult<string> => {
    if (typeof value !== "string") {
      return { ok: false, error: `${label}が文字列ではありません。` };
    }
    if (hasControlChars(value, allowNewlines)) {
      return { ok: false, error: `${label}に不正な制御文字が含まれています。` };
    }
    if (value.length > maxLen) {
      return { ok: false, error: `${label}が上限文字数（${maxLen}）を超えています。` };
    }
    if (required && !value.trim()) {
      return { ok: false, error: `${label}が空です。` };
    }
    return { ok: true, value };
  };

  const titleRes = checkText(obj.title, "タイトル", FRAME_REVIEW_MAX_TITLE_LEN, false, true);
  if (!titleRes.ok || titleRes.value === undefined) return { ok: false, error: titleRes.error };
  const bodyRes = checkText(obj.body, "本文", FRAME_REVIEW_MAX_BODY_LEN, true, true);
  if (!bodyRes.ok || bodyRes.value === undefined) return { ok: false, error: bodyRes.error };
  const authorRes = checkText(obj.author, "作成者", FRAME_REVIEW_MAX_META_LEN, false, true);
  if (!authorRes.ok || authorRes.value === undefined) return { ok: false, error: authorRes.error };
  const assigneeRes = checkText(obj.assignee, "担当者", FRAME_REVIEW_MAX_META_LEN, false, true);
  if (!assigneeRes.ok || assigneeRes.value === undefined)
    return { ok: false, error: assigneeRes.error };
  const versionRes = checkText(obj.versionTag, "版タグ", FRAME_REVIEW_MAX_VERSION_LEN, false, true);
  if (!versionRes.ok || versionRes.value === undefined)
    return { ok: false, error: versionRes.error };
  const createdRes = checkText(obj.createdAt, "作成日時", 64, false, true);
  if (!createdRes.ok || createdRes.value === undefined)
    return { ok: false, error: createdRes.error };
  const updatedRes = checkText(obj.updatedAt, "更新日時", 64, false, true);
  if (!updatedRes.ok || updatedRes.value === undefined)
    return { ok: false, error: updatedRes.error };

  if (!Array.isArray(obj.replies)) {
    return { ok: false, error: "返信スレッドが配列ではありません。" };
  }
  if (obj.replies.length > FRAME_REVIEW_MAX_REPLIES_PER_ANNOTATION) {
    return {
      ok: false,
      error: `返信件数が上限（${FRAME_REVIEW_MAX_REPLIES_PER_ANNOTATION} 件）を超えています。`,
    };
  }
  const replies: FrameReviewReply[] = [];
  const replyIds = new Set<string>();
  for (const rawReply of obj.replies) {
    if (!rawReply || typeof rawReply !== "object" || Array.isArray(rawReply)) {
      return { ok: false, error: "返信要素が不正です。" };
    }
    const r = rawReply as Record<string, unknown>;
    if (
      typeof r.id !== "string" ||
      !r.id.trim() ||
      r.id.length > 128 ||
      hasControlChars(r.id, false)
    ) {
      return { ok: false, error: "返信 ID が不正です。" };
    }
    if (replyIds.has(r.id)) {
      return { ok: false, error: "重複した返信 ID が含まれています。" };
    }
    replyIds.add(r.id);
    const rAuthor = checkText(r.author, "返信作成者", FRAME_REVIEW_MAX_META_LEN, false, true);
    if (!rAuthor.ok || rAuthor.value === undefined) return { ok: false, error: rAuthor.error };
    const rBody = checkText(r.body, "返信本文", FRAME_REVIEW_MAX_BODY_LEN, true, true);
    if (!rBody.ok || rBody.value === undefined) return { ok: false, error: rBody.error };
    const rCreated = checkText(r.createdAt, "返信日時", 64, false, true);
    if (!rCreated.ok || rCreated.value === undefined) return { ok: false, error: rCreated.error };
    replies.push({
      id: r.id,
      author: rAuthor.value,
      body: rBody.value,
      createdAt: rCreated.value,
    });
  }

  return {
    ok: true,
    value: {
      id: obj.id,
      pinNumber: obj.pinNumber,
      startFrame: obj.startFrame,
      endFrame: obj.endFrame,
      shape: shapeRes.value,
      colorToken: obj.colorToken as FrameReviewColorToken,
      title: titleRes.value,
      body: bodyRes.value,
      author: authorRes.value,
      assignee: assigneeRes.value,
      priority: obj.priority as FrameReviewPriority,
      status: obj.status as FrameReviewStatus,
      versionTag: versionRes.value,
      replies,
      createdAt: createdRes.value,
      updatedAt: updatedRes.value,
    },
  };
}

export function parseAndValidateFrameReviewPack(
  rawJson: string,
): FrameReviewValidationResult<FrameReviewPackPayload> {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    return { ok: false, error: "取り込む JSON データを入力してください。" };
  }
  const byteLength = getUtf8ByteLength(rawJson);
  if (byteLength > FRAME_REVIEW_MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: `JSON サイズが上限（1 MiB / ${FRAME_REVIEW_MAX_IMPORT_BYTES} bytes）を超えています（現在 ${byteLength} bytes）。`,
    };
  }
  const scanRes = scanRawJsonSafety(rawJson);
  if (!scanRes.ok) {
    return { ok: false, error: scanRes.error };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の構文が正しくありません。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "共有パックのルート形式が不正です。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== FRAME_REVIEW_PACK_SCHEMA) {
    return { ok: false, error: "未対応のフレーム注釈パック形式です。" };
  }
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
  if (
    typeof obj.exportedAt !== "string" ||
    !obj.exportedAt.trim() ||
    obj.exportedAt.length > 64 ||
    hasControlChars(obj.exportedAt, false)
  ) {
    return { ok: false, error: "書き出し日時（exportedAt）が不正です。" };
  }
  if (
    typeof obj.nextPinNumber !== "number" ||
    !Number.isSafeInteger(obj.nextPinNumber) ||
    obj.nextPinNumber < 1
  ) {
    return { ok: false, error: "次回番号（nextPinNumber）が不正です。" };
  }
  if (!Array.isArray(obj.annotations)) {
    return { ok: false, error: "注釈一覧（annotations）が配列ではありません。" };
  }
  if (obj.annotations.length > FRAME_REVIEW_MAX_ANNOTATIONS) {
    return {
      ok: false,
      error: `注釈件数が上限（${FRAME_REVIEW_MAX_ANNOTATIONS} 件）を超えています。`,
    };
  }

  const seenIds = new Set<string>();
  const seenPinNumbers = new Set<number>();
  const annotations: FrameReviewAnnotation[] = [];
  let maxPin = 0;
  for (const rawAnn of obj.annotations) {
    const annRes = validateStrictAnnotationRecord(rawAnn, seenIds);
    if (!annRes.ok || !annRes.value) {
      return { ok: false, error: annRes.error ?? "注釈レコードの検証に失敗しました。" };
    }
    if (seenPinNumbers.has(annRes.value.pinNumber)) {
      return {
        ok: false,
        error: `重複した番号ピン（#${annRes.value.pinNumber}）が含まれています。`,
      };
    }
    seenPinNumbers.add(annRes.value.pinNumber);
    annotations.push(annRes.value);
    if (annRes.value.pinNumber > maxPin) maxPin = annRes.value.pinNumber;
  }

  return {
    ok: true,
    value: {
      schema: FRAME_REVIEW_PACK_SCHEMA,
      exportedAt: obj.exportedAt,
      fps: obj.fps,
      fpsNum: obj.fpsNum,
      fpsDen: obj.fpsDen,
      dropFrameTimecode: obj.dropFrameTimecode,
      nextPinNumber: Math.max(obj.nextPinNumber, maxPin + 1),
      annotations,
    },
  };
}

export function drawAnnotationShapeToCanvas(
  ctx: CanvasRenderingContext2D,
  ann: FrameReviewAnnotation,
  width: number,
  height: number,
  opacity = 1,
): void {
  const color = resolveColorExportHex(ann.colorToken);
  const strokeW = Math.max(2, Math.round(Math.min(width, height) * 0.0045));
  const pinRadius = Math.max(11, Math.round(Math.min(width, height) * 0.019));

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeW;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const drawBadge = (px: number, py: number) => {
    const bx = Math.max(pinRadius + 2, Math.min(width - pinRadius - 2, px));
    const by = Math.max(pinRadius + 2, Math.min(height - pinRadius - 2, py));
    ctx.beginPath();
    ctx.arc(bx, by, pinRadius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, strokeW * 0.6);
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${Math.round(pinRadius * 1.1)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(ann.pinNumber), bx, by + 0.5);
  };

  if (ann.shape.kind === "arrow") {
    const x1 = ann.shape.fromX * width;
    const y1 = ann.shape.fromY * height;
    const x2 = ann.shape.toX * width;
    const y2 = ann.shape.toY * height;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(12, strokeW * 4.5);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();
    drawBadge(x1, y1);
  } else if (ann.shape.kind === "rect") {
    const x = ann.shape.x * width;
    const y = ann.shape.y * height;
    const w = ann.shape.w * width;
    const h = ann.shape.h * height;
    ctx.strokeRect(x, y, w, h);
    drawBadge(x, y);
  } else if (ann.shape.kind === "ellipse") {
    const cx = (ann.shape.x + ann.shape.w / 2) * width;
    const cy = (ann.shape.y + ann.shape.h / 2) * height;
    const rx = (ann.shape.w / 2) * width;
    const ry = (ann.shape.h / 2) * height;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
    ctx.stroke();
    drawBadge(ann.shape.x * width, ann.shape.y * height);
  } else if (ann.shape.kind === "freehand") {
    const pts = ann.shape.points;
    if (pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x * width, pts[0].y * height);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i].x * width, pts[i].y * height);
      }
      ctx.stroke();
      drawBadge(pts[0].x * width, pts[0].y * height);
    }
  } else if (ann.shape.kind === "pin") {
    drawBadge(ann.shape.x * width, ann.shape.y * height);
  }

  ctx.restore();
}

export type FrameReviewMediaSource =
  | { readonly kind: "video"; readonly element: HTMLVideoElement }
  | { readonly kind: "image"; readonly element: HTMLImageElement }
  | { readonly kind: "canvas"; readonly element: HTMLCanvasElement }
  | null;

export interface ExportAnnotatedPngParams {
  readonly mediaSource: FrameReviewMediaSource;
  readonly width: number;
  readonly height: number;
  readonly currentFrame: number;
  readonly rate?: FrameReviewTimelineRate | null;
  readonly annotations: readonly FrameReviewAnnotation[];
}

export async function renderAnnotatedFramePngBlob(
  params: ExportAnnotatedPngParams,
): Promise<FrameReviewValidationResult<Blob>> {
  if (typeof document === "undefined") {
    return { ok: false, error: "この環境では画像書き出しに対応していません。" };
  }
  const safeW = Math.max(320, Math.min(3840, Math.round(params.width || 1280)));
  const safeH = Math.max(180, Math.min(2160, Math.round(params.height || 720)));
  const bannerH = 44;

  const canvas = document.createElement("canvas");
  canvas.width = safeW;
  canvas.height = safeH + bannerH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { ok: false, error: "描画コンテキストを初期化できませんでした。" };
  }

  // Fallback studio background frame when no live media frame is present
  ctx.fillStyle = "#141518";
  ctx.fillRect(0, 0, safeW, safeH);

  if (params.mediaSource) {
    try {
      ctx.drawImage(params.mediaSource.element, 0, 0, safeW, safeH);
    } catch {
      return {
        ok: false,
        error: "プレビュー画像の読み取りに失敗しました（権限または形式制約）。",
      };
    }
  }

  // Only bake current-frame annotations (never Onion-Skin ghosts)
  const currentAnnotations = params.annotations.filter(
    (ann) => params.currentFrame >= ann.startFrame && params.currentFrame <= ann.endFrame,
  );
  for (const ann of currentAnnotations) {
    drawAnnotationShapeToCanvas(ctx, ann, safeW, safeH, 1);
  }

  // Info strip below frame
  ctx.fillStyle = "#1e2024";
  ctx.fillRect(0, safeH, safeW, bannerH);
  ctx.fillStyle = "#e6e8ec";
  ctx.font = "600 16px sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const tc = formatReviewFrameTimecode(params.currentFrame, params.rate);
  ctx.fillText(
    `確認フレーム: ${tc} (${params.currentFrame}F) ／ 注釈 ${currentAnnotations.length} 件`,
    16,
    safeH + bannerH / 2,
  );

  // Detect tainted canvas before toBlob so we never emit a blank/silent failure
  try {
    ctx.getImageData(0, 0, 1, 1);
  } catch {
    return {
      ok: false,
      error: "クロスオリジン制約によりプレビュー画像を焼き込めません。",
    };
  }

  return await new Promise<FrameReviewValidationResult<Blob>>((resolve) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          resolve({ ok: false, error: "PNG 画像の生成に失敗しました。" });
          return;
        }
        resolve({ ok: true, value: blob });
      }, "image/png");
    } catch {
      resolve({
        ok: false,
        error: "クロスオリジン制約により PNG 書き出しを実行できませんでした。",
      });
    }
  });
}
