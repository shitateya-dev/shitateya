import type {
  StoryboardCut,
  StoryboardCutLayoutEntry,
  StoryboardRoughMotif,
  StoryboardStoryContext,
} from "./storyboardEngine";

export type CutVersionStatus = "draft" | "in_review" | "approved" | "changes_requested";

export type CutReviewAnnotationStatus = "open" | "in_progress" | "resolved" | "needs_attention";

export type CutReviewFilterMode = "all" | "active_cut" | "open" | "out_of_range";

export interface CutVersionReferenceSnapshot {
  settingVersionLabel: string;
  scriptVersionLabel: string;
  settingNote?: string;
  /** Frozen copy of the cut's script & worldbuilding context at the time of this version. */
  storyContextSnapshot: StoryboardStoryContext | null;
}

export interface CutVersionTake {
  readonly versionId: string;
  versionLabel: string;
  title: string;
  mediaUrl: string;
  mediaName: string;
  sourcePath: string | null;
  assetId?: string | null;
  isFinalMedia: boolean;
  createdAt: string;
  summary: string;
  status: CutVersionStatus;
  referenceSnapshot: CutVersionReferenceSnapshot;
}

export type CutAnnotationMarkupKind = "pin" | "box" | "arrow";

export type CutAnnotationMarkup =
  | {
      readonly kind: "box";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | {
      readonly kind: "arrow";
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
    };

export interface CutReviewReply {
  readonly replyId: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export type CutVersionActionKind = "active" | "rollback" | "adopt";

export interface CutAnnotationPin {
  /** Normalized horizontal coordinate [0..1] on the cut frame. */
  readonly x: number;
  /** Normalized vertical coordinate [0..1] on the cut frame. */
  readonly y: number;
}

export interface CutReviewAnnotation {
  readonly annotationId: string;
  /** Immutable cut identity — preserved across cut insertions and reordering. */
  readonly cutId: string;
  /** 0-based frame index relative to the start of the cut (never global timeline time). */
  localFrameIndex: number;
  targetVersionId: string;
  locationPin: CutAnnotationPin;
  /** Optional visual markup shape (box / arrow) anchored on the cut frame. */
  markup?: CutAnnotationMarkup;
  assignee: string;
  instruction: string;
  status: CutReviewAnnotationStatus;
  /** Optional discussion thread replies on this annotation. */
  replies?: CutReviewReply[];
  createdAt: string;
  updatedAt: string;
}

export interface CutReviewAnnotationVisibility {
  readonly state: "visible" | "out_of_range" | "missing_cut";
  readonly reason: string;
  readonly localFrameIndex: number;
  readonly cutFrameCount: number;
  readonly localTimeMs: number;
  readonly globalTimeMs: number | null;
  readonly screeningOrder: number | null;
  readonly targetVersionLabel: string | null;
}

export interface CutReviewJumpTarget {
  readonly annotationId: string;
  readonly cutId: string;
  readonly cutCode: string;
  readonly screeningOrder: number;
  readonly localFrameIndex: number;
  readonly localTimeMs: number;
  readonly globalTimeMs: number;
  readonly targetVersionId: string;
  readonly visibility: CutReviewAnnotationVisibility;
}

export interface CutVersionReferenceDiff {
  readonly settingVersionChanged: boolean;
  readonly scriptVersionChanged: boolean;
  readonly scriptExcerptChanged: boolean;
  readonly locationChanged: boolean;
  readonly storyTimeChanged: boolean;
  readonly continuityExceptionChanged: boolean;
  readonly charactersChanged: boolean;
  readonly changedFields: readonly string[];
  readonly hasAnyDiff: boolean;
}

export interface StoryboardSharedReferenceMaster {
  latestSettingVersionLabel: string;
  latestScriptVersionLabel: string;
  latestSettingSummary: string;
  latestScriptSummary: string;
  updatedAt: string;
}

export interface RegisterCutVersionInput {
  versionId?: string;
  versionLabel?: string;
  title?: string;
  mediaUrl: string;
  mediaName: string;
  sourcePath?: string | null;
  assetId?: string | null;
  isFinalMedia?: boolean;
  summary?: string;
  status?: CutVersionStatus;
  createdAt?: string;
  activate?: boolean;
  markApproved?: boolean;
  referenceSnapshot?: Partial<CutVersionReferenceSnapshot>;
}

export interface CreateCutReviewAnnotationInput {
  annotationId?: string;
  cutId: string;
  localFrameIndex: number;
  targetVersionId: string;
  locationPin: { x: number; y: number };
  markup?: CutAnnotationMarkup;
  assignee: string;
  instruction: string;
  status?: CutReviewAnnotationStatus;
  replies?: readonly CutReviewReply[];
  createdAt?: string;
}

export type CutReviewAnnotationPatch = Partial<
  Omit<CutReviewAnnotation, "annotationId" | "cutId" | "createdAt">
>;

const MIN_CUT_DURATION_MS = 300;
const MAX_CUT_DURATION_MS = 600_000;
const DEFAULT_CUT_DURATION_MS = 4_000;

export const CUT_VERSION_STATUS_LABELS: Record<CutVersionStatus, string> = {
  draft: "作業中",
  in_review: "確認中",
  approved: "採用済み",
  changes_requested: "差し戻し",
};

export const CUT_ANNOTATION_STATUS_LABELS: Record<CutReviewAnnotationStatus, string> = {
  open: "未対応",
  in_progress: "対応中",
  resolved: "確認済み",
  needs_attention: "要確認",
};

function sanitizeFps(fps: number): number {
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

function clampDurationMs(durationMs: number): number {
  if (!Number.isFinite(durationMs)) return DEFAULT_CUT_DURATION_MS;
  return Math.max(MIN_CUT_DURATION_MS, Math.min(MAX_CUT_DURATION_MS, Math.round(durationMs)));
}

export function clampPinCoordinate(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.round(Math.max(0, Math.min(1, value)) * 1000) / 1000;
}

export function normalizeAnnotationPin(pin: { x: number; y: number }): CutAnnotationPin {
  return {
    x: clampPinCoordinate(pin.x),
    y: clampPinCoordinate(pin.y),
  };
}

/**
 * 囲み枠・矢印マークアップを正規化 [0..1] へクランプし、
 * 0 幅・0 距離の不完全入力でも視認可能な最小サイズへ安全に補正する。
 */
export function normalizeAnnotationMarkup(
  raw: CutAnnotationMarkup | null | undefined,
): CutAnnotationMarkup | undefined {
  if (!raw) return undefined;
  if (raw.kind === "box") {
    const minSize = 0.08;
    const rawW = Number.isFinite(raw.w) ? Math.abs(raw.w) : minSize;
    const rawH = Number.isFinite(raw.h) ? Math.abs(raw.h) : minSize;
    const w = Math.round(Math.max(minSize, Math.min(1, rawW)) * 1000) / 1000;
    const h = Math.round(Math.max(minSize, Math.min(1, rawH)) * 1000) / 1000;
    const x = Math.round(Math.max(0, Math.min(1 - w, clampPinCoordinate(raw.x))) * 1000) / 1000;
    const y = Math.round(Math.max(0, Math.min(1 - h, clampPinCoordinate(raw.y))) * 1000) / 1000;
    return { kind: "box", x, y, w, h };
  }
  if (raw.kind === "arrow") {
    const fromX = clampPinCoordinate(raw.fromX);
    const fromY = clampPinCoordinate(raw.fromY);
    let toX = clampPinCoordinate(raw.toX);
    let toY = clampPinCoordinate(raw.toY);
    if (Math.hypot(toX - fromX, toY - fromY) < 0.03) {
      toX = clampPinCoordinate(fromX + (fromX > 0.85 ? -0.1 : 0.1));
      toY = clampPinCoordinate(fromY + (fromY < 0.15 ? 0.08 : -0.08));
    }
    return { kind: "arrow", fromX, fromY, toX, toY };
  }
  return undefined;
}

/**
 * 選択カットの尺に対する有効なカット内コマ番号（0 .. cutFrameCount - 1）へ安全クランプする。
 */
export function clampReviewLocalFrame(localFrameIndex: number, cutFrameCount: number): number {
  const maxFrame = Math.max(0, Math.floor(cutFrameCount) - 1);
  if (!Number.isFinite(localFrameIndex)) return 0;
  return Math.max(0, Math.min(maxFrame, Math.floor(localFrameIndex)));
}

/**
 * 表示スロット（左/右）ではなく、版の履歴順に基づいて
 * 採用中（active）・差し戻し（rollback）・採用承認（adopt）を厳密判定する。
 */
export function resolveCutVersionActionKind(
  versions: readonly CutVersionTake[],
  activeVersionId: string,
  targetVersionId: string,
): CutVersionActionKind {
  if (activeVersionId === targetVersionId) return "active";
  const activeIdx = versions.findIndex((v) => v.versionId === activeVersionId);
  const targetIdx = versions.findIndex((v) => v.versionId === targetVersionId);
  if (activeIdx >= 0 && targetIdx >= 0 && targetIdx < activeIdx) {
    return "rollback";
  }
  return "adopt";
}

export function getCutFrameCount(durationMs: number, fps = 30): number {
  const safeMs = clampDurationMs(durationMs);
  const safeFps = sanitizeFps(fps);
  return Math.max(1, Math.round((safeMs / 1000) * safeFps));
}

export function localFrameIndexToMs(localFrameIndex: number, fps = 30): number {
  const safeFps = sanitizeFps(fps);
  const safeFrame = Math.max(0, Math.floor(Number.isFinite(localFrameIndex) ? localFrameIndex : 0));
  if (safeFrame === 0) return 0;
  return Math.ceil((safeFrame * 1000) / safeFps - 1e-9);
}

export function msToLocalFrameIndex(localTimeMs: number, fps = 30): number {
  const safeFps = sanitizeFps(fps);
  const safeMs = Math.max(0, Number.isFinite(localTimeMs) ? localTimeMs : 0);
  return Math.max(0, Math.floor((safeMs / 1000) * safeFps));
}

export function cloneStoryContextSnapshot(
  ctx: StoryboardStoryContext | null | undefined,
): StoryboardStoryContext | null {
  if (!ctx) return null;
  return {
    ...ctx,
    characters: ctx.characters.map((ch) => ({ ...ch })),
  };
}

export function cloneCutVersionTake(take: CutVersionTake): CutVersionTake {
  return {
    ...take,
    referenceSnapshot: {
      ...take.referenceSnapshot,
      storyContextSnapshot: cloneStoryContextSnapshot(take.referenceSnapshot.storyContextSnapshot),
    },
  };
}

export function cloneCutReviewAnnotation(annotation: CutReviewAnnotation): CutReviewAnnotation {
  return {
    ...annotation,
    locationPin: { ...annotation.locationPin },
    markup: annotation.markup ? { ...annotation.markup } : undefined,
    replies: annotation.replies ? annotation.replies.map((r) => ({ ...r })) : undefined,
  };
}

export function createDefaultSharedReferenceMaster(): StoryboardSharedReferenceMaster {
  return {
    latestSettingVersionLabel: "設定 v2.0（共通最新）",
    latestScriptVersionLabel: "脚本 rev.2（共通最新）",
    latestSettingSummary:
      "アオイ：白シャツ・紺カーディガン・ショルダーバッグ（現在）／ 3年前は夏制服",
    latestScriptSummary: "第1〜3場 改訂v2（語尾・決意表現を統一）",
    updatedAt: "2026-12-22T09:00:00.000Z",
  };
}

export function createCutVersionReferenceSnapshot(
  storyContext: StoryboardStoryContext | null,
  overrides?: Partial<CutVersionReferenceSnapshot>,
): CutVersionReferenceSnapshot {
  const snapshotContext =
    overrides?.storyContextSnapshot !== undefined
      ? cloneStoryContextSnapshot(overrides.storyContextSnapshot)
      : cloneStoryContextSnapshot(storyContext);
  const defaultSettingLabel = snapshotContext
    ? snapshotContext.isFlashback
      ? `設定 v1.0（${snapshotContext.storyTimeLabel || "回想時点"}）`
      : `設定 v1.0（${snapshotContext.characters[0]?.costume || snapshotContext.location || "標準"}）`
    : "設定未紐づけ（絵先行）";
  const defaultScriptLabel = snapshotContext
    ? snapshotContext.scriptRevisionNote?.includes("v2")
      ? "脚本 rev.2"
      : "脚本 rev.1"
    : "脚本なし";

  return {
    settingVersionLabel: overrides?.settingVersionLabel?.trim() || defaultSettingLabel,
    scriptVersionLabel: overrides?.scriptVersionLabel?.trim() || defaultScriptLabel,
    settingNote: overrides?.settingNote?.trim() || undefined,
    storyContextSnapshot: snapshotContext,
  };
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Builds a visually distinct SVG revision placeholder for version comparison demos and quick takes.
 */
export function createRevisedBoardVariantDataUrl(params: {
  cutCode: string;
  versionLabel: string;
  subtitle?: string;
  motif?: StoryboardRoughMotif;
  accentHex?: string;
}): string {
  const safeCode = escapeXml(params.cutCode.trim() || "C-002");
  const safeVer = escapeXml(params.versionLabel.trim() || "v2");
  const safeSubtitle = escapeXml(params.subtitle?.trim() || "表情・目線修正版");
  const accent = params.accentHex ?? "#59bf8f";
  const isCloseup = (params.motif ?? "closeup") === "closeup";

  const mainFigure = isCloseup
    ? [
        '<radialGradient id="revLight" cx="68%" cy="32%" r="60%"><stop offset="0%" stop-color="#f6d186" stop-opacity="0.28"/><stop offset="100%" stop-color="#141923" stop-opacity="0"/></radialGradient>',
        '<rect width="640" height="360" fill="url(#revLight)"/>',
        '<ellipse cx="320" cy="148" rx="68" ry="82" fill="#2d3648" stroke="#e4ecf8" stroke-width="2.5"/>',
        '<path d="M220,310 Q245,228 320,228 Q395,228 420,310" fill="#263042" stroke="#e4ecf8" stroke-width="2.5"/>',
        '<path d="M250,248 L302,310" stroke="#7fb2ff" stroke-width="6" opacity="0.8"/>',
        // Sharper determined brows + right-shifted gaze + confident smile arc
        '<path d="M266,115 L306,124 M334,124 L374,115" fill="none" stroke="#f5f7fb" stroke-width="3" stroke-linecap="round"/>',
        '<circle cx="301" cy="144" r="7.5" fill="#f5f7fb"/>',
        '<circle cx="355" cy="144" r="7.5" fill="#f5f7fb"/>',
        '<circle cx="303" cy="142" r="2.2" fill="#4b8df8"/>',
        '<circle cx="357" cy="142" r="2.2" fill="#4b8df8"/>',
        '<path d="M300,190 Q322,199 344,185" fill="none" stroke="#f5f7fb" stroke-width="2.8" stroke-linecap="round"/>',
        `<path d="M424,142 L538,142 M538,142 L520,131 M538,142 L520,153" stroke="${accent}" stroke-width="3.2" fill="none"/>`,
        `<text x="424" y="126" fill="${accent}" font-size="12" font-weight="700" font-family="sans-serif">目線・決意強化 →</text>`,
      ].join("")
    : [
        `<rect x="64" y="48" width="512" height="264" rx="8" fill="#1e2736" stroke="${accent}" stroke-width="2.5"/>`,
        `<circle cx="320" cy="176" r="56" fill="#2b3a52" stroke="${accent}" stroke-width="2.5"/>`,
        `<text x="320" y="182" text-anchor="middle" fill="#eef4ff" font-size="18" font-weight="700" font-family="sans-serif">${safeCode} ${safeVer}</text>`,
      ].join("");

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">',
    `<title>${safeCode} ${safeVer}</title>`,
    '<rect width="640" height="360" fill="#171d27"/>',
    '<line x1="213" y1="0" x2="213" y2="360" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    '<line x1="426" y1="0" x2="426" y2="360" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    '<line x1="0" y1="120" x2="640" y2="120" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    '<line x1="0" y1="240" x2="640" y2="240" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    mainFigure,
    `<rect x="20" y="18" width="196" height="24" rx="4" fill="#0d1118" fill-opacity="0.86" stroke="${accent}" stroke-width="1.2"/>`,
    `<text x="30" y="34" fill="${accent}" font-size="11" font-weight="700" font-family="sans-serif">${safeVer} · ${safeSubtitle}</text>`,
    '<path d="M16,32 L16,16 L32,16 M608,16 L624,16 L624,32 M16,328 L16,344 L32,344 M608,344 L624,344 L624,328" fill="none" stroke="#8ea0bc" stroke-width="1.5" opacity="0.65"/>',
    "</svg>",
  ].join("");
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createNextVersionLabel(versions: readonly CutVersionTake[]): string {
  let maxVersion = 0;
  for (const take of versions) {
    const match = take.versionLabel.match(/v?(\d+)/i);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxVersion) {
        maxVersion = parsed;
      }
    }
  }
  return `v${Math.max(maxVersion + 1, versions.length + 1)}`;
}

function findLastVersionBy(
  versions: readonly CutVersionTake[],
  predicate: (take: CutVersionTake) => boolean,
): CutVersionTake | undefined {
  for (let i = versions.length - 1; i >= 0; i -= 1) {
    if (predicate(versions[i])) return versions[i];
  }
  return undefined;
}

export function resolveActiveCutVersion(cut: StoryboardCut): CutVersionTake | null {
  if (!cut.versions || cut.versions.length === 0) return null;
  return (
    cut.versions.find((take) => take.versionId === cut.activeVersionId) ?? cut.versions[0] ?? null
  );
}

export function resolveApprovedCutVersion(cut: StoryboardCut): CutVersionTake | null {
  if (!cut.versions || cut.versions.length === 0 || !cut.approvedVersionId) return null;
  return cut.versions.find((take) => take.versionId === cut.approvedVersionId) ?? null;
}

function applyVersionVisualToCut(
  cut: StoryboardCut,
  targetVersion: CutVersionTake,
  restoreReferenceContext: boolean,
): StoryboardCut {
  const nextStoryContext = restoreReferenceContext
    ? cloneStoryContextSnapshot(targetVersion.referenceSnapshot.storyContextSnapshot)
    : cloneStoryContextSnapshot(cut.storyContext);

  if (targetVersion.isFinalMedia) {
    const finalPath = targetVersion.sourcePath ?? targetVersion.mediaUrl;
    return {
      ...cut,
      finalMediaPath: finalPath,
      finalMediaName: targetVersion.mediaName,
      finalMediaAssetId: targetVersion.assetId ?? null,
      useFinalMedia: true,
      storyContext: nextStoryContext,
    };
  }

  return {
    ...cut,
    roughBoardUrl: targetVersion.mediaUrl,
    roughBoardName: targetVersion.mediaName,
    useFinalMedia: false,
    storyContext: nextStoryContext,
  };
}

/**
 * Registers a new version take exclusively on the specified cut without touching other cuts.
 */
export function registerCutVersionTake(
  cuts: readonly StoryboardCut[],
  cutId: string,
  input: RegisterCutVersionInput,
): { cuts: StoryboardCut[]; addedVersion: CutVersionTake | null } {
  let addedVersion: CutVersionTake | null = null;
  const nextCuts = cuts.map((cut) => {
    const clonedVersions = cut.versions.map(cloneCutVersionTake);
    if (cut.cutId !== cutId) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const versionLabel = input.versionLabel?.trim() || createNextVersionLabel(clonedVersions);
    const versionId =
      input.versionId?.trim() ||
      `ver_${cut.cutId}_${versionLabel}_${Date.now().toString(36).slice(-4)}`;
    const isFinalMedia = Boolean(input.isFinalMedia);
    const shouldActivate = input.activate !== false;
    const markApproved = Boolean(input.markApproved);
    const status: CutVersionStatus =
      input.status ?? (markApproved ? "approved" : shouldActivate ? "in_review" : "draft");
    const referenceSnapshot = createCutVersionReferenceSnapshot(
      cut.storyContext,
      input.referenceSnapshot,
    );

    const newTake: CutVersionTake = {
      versionId,
      versionLabel,
      title: input.title?.trim() || `${versionLabel} ${isFinalMedia ? "本番素材" : "修正版"}`,
      mediaUrl: input.mediaUrl,
      mediaName: input.mediaName.trim() || `${cut.cutCode}_${versionLabel}`,
      sourcePath: input.sourcePath ?? (isFinalMedia ? input.mediaUrl : null),
      assetId: input.assetId ?? null,
      isFinalMedia,
      createdAt: input.createdAt ?? new Date().toISOString(),
      summary: input.summary?.trim() || "新版を登録",
      status,
      referenceSnapshot,
    };
    addedVersion = newTake;

    const updatedVersions = clonedVersions.map((take) =>
      markApproved && take.status === "approved"
        ? { ...take, status: "in_review" as CutVersionStatus }
        : take,
    );
    updatedVersions.push(newTake);

    const baseCut: StoryboardCut = {
      ...cut,
      versions: updatedVersions,
      activeVersionId: shouldActivate ? newTake.versionId : cut.activeVersionId,
      approvedVersionId: markApproved ? newTake.versionId : cut.approvedVersionId,
      audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
      storyContext: cloneStoryContextSnapshot(cut.storyContext),
    };

    if (!shouldActivate) {
      return baseCut;
    }

    return applyVersionVisualToCut(
      baseCut,
      newTake,
      input.referenceSnapshot?.storyContextSnapshot !== undefined,
    );
  });

  return { cuts: nextCuts, addedVersion };
}

/**
 * Adopts (and optionally approves) a specific version exclusively for one cut.
 * Restores that version's setting/script reference snapshot together with its visual.
 */
export function adoptCutVersion(
  cuts: readonly StoryboardCut[],
  cutId: string,
  versionId: string,
  options?: { markApproved?: boolean; restoreReferenceContext?: boolean },
): StoryboardCut[] {
  const markApproved = options?.markApproved !== false;
  const restoreReferenceContext = options?.restoreReferenceContext !== false;

  return cuts.map((cut) => {
    const clonedVersions = cut.versions.map(cloneCutVersionTake);
    if (cut.cutId !== cutId) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const target = clonedVersions.find((take) => take.versionId === versionId);
    if (!target) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const nextVersions = clonedVersions.map((take) => {
      if (take.versionId === versionId) {
        return {
          ...take,
          status: markApproved ? ("approved" as CutVersionStatus) : take.status,
        };
      }
      if (markApproved && take.status === "approved") {
        return { ...take, status: "in_review" as CutVersionStatus };
      }
      return take;
    });

    const nextTarget = nextVersions.find((take) => take.versionId === versionId) ?? target;

    const updatedCut: StoryboardCut = {
      ...cut,
      versions: nextVersions,
      activeVersionId: nextTarget.versionId,
      approvedVersionId: markApproved ? nextTarget.versionId : cut.approvedVersionId,
      audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
      storyContext: cloneStoryContextSnapshot(cut.storyContext),
    };

    return applyVersionVisualToCut(updatedCut, nextTarget, restoreReferenceContext);
  });
}

/**
 * Rolls back a single cut to an earlier/target version.
 * Marks the previously active version as `changes_requested`, adopts the target version's picture
 * AND restores the target version's setting/script reference snapshot, while guaranteeing that
 * every other cut's active/approved version and context remain completely untouched.
 */
export function rollbackCutToVersion(
  cuts: readonly StoryboardCut[],
  cutId: string,
  targetVersionId: string,
  rollbackNote?: string,
): StoryboardCut[] {
  return cuts.map((cut) => {
    const clonedVersions = cut.versions.map(cloneCutVersionTake);
    if (cut.cutId !== cutId) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const target = clonedVersions.find((take) => take.versionId === targetVersionId);
    if (!target) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const previousActiveId = cut.activeVersionId;
    const nextVersions = clonedVersions.map((take) => {
      if (take.versionId === targetVersionId) {
        return {
          ...take,
          status: "approved" as CutVersionStatus,
        };
      }
      if (take.versionId === previousActiveId && previousActiveId !== targetVersionId) {
        return {
          ...take,
          status: "changes_requested" as CutVersionStatus,
          summary: rollbackNote?.trim()
            ? `${take.summary}（差し戻し: ${rollbackNote.trim()}）`
            : take.summary,
        };
      }
      if (take.status === "approved") {
        return { ...take, status: "in_review" as CutVersionStatus };
      }
      return take;
    });

    const adoptedTarget = nextVersions.find((take) => take.versionId === targetVersionId) ?? target;

    const rolledBackCut: StoryboardCut = {
      ...cut,
      versions: nextVersions,
      activeVersionId: adoptedTarget.versionId,
      approvedVersionId: adoptedTarget.versionId,
      audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
      storyContext: cloneStoryContextSnapshot(cut.storyContext),
    };

    return applyVersionVisualToCut(rolledBackCut, adoptedTarget, true);
  });
}

export function updateCutVersionStatus(
  cuts: readonly StoryboardCut[],
  cutId: string,
  versionId: string,
  status: CutVersionStatus,
): StoryboardCut[] {
  return cuts.map((cut) => {
    const clonedVersions = cut.versions.map(cloneCutVersionTake);
    if (cut.cutId !== cutId) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const exists = clonedVersions.some((take) => take.versionId === versionId);
    if (!exists) {
      return {
        ...cut,
        versions: clonedVersions,
        audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
        storyContext: cloneStoryContextSnapshot(cut.storyContext),
      };
    }

    const nextVersions = clonedVersions.map((take) => {
      if (take.versionId === versionId) {
        return { ...take, status };
      }
      if (status === "approved" && take.status === "approved") {
        return { ...take, status: "in_review" as CutVersionStatus };
      }
      return take;
    });
    const nextApprovedId =
      status === "approved"
        ? versionId
        : cut.approvedVersionId === versionId
          ? null
          : cut.approvedVersionId;

    return {
      ...cut,
      versions: nextVersions,
      approvedVersionId: nextApprovedId,
      audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
      storyContext: cloneStoryContextSnapshot(cut.storyContext),
    };
  });
}

function serializeCharactersForDiff(ctx: StoryboardStoryContext | null): string {
  if (!ctx) return "";
  return ctx.characters.map((ch) => `${ch.name}|${ch.costume}|${ch.stateNote ?? ""}`).join(";");
}

/**
 * Compares the referenced setting and script versions between two cut takes.
 */
export function compareCutVersionReferences(
  left: CutVersionTake | null,
  right: CutVersionTake | null,
): CutVersionReferenceDiff {
  if (!left || !right) {
    return {
      settingVersionChanged: false,
      scriptVersionChanged: false,
      scriptExcerptChanged: false,
      locationChanged: false,
      storyTimeChanged: false,
      continuityExceptionChanged: false,
      charactersChanged: false,
      changedFields: [],
      hasAnyDiff: false,
    };
  }

  const lRef = left.referenceSnapshot;
  const rRef = right.referenceSnapshot;
  const lCtx = lRef.storyContextSnapshot;
  const rCtx = rRef.storyContextSnapshot;

  const settingVersionChanged = lRef.settingVersionLabel !== rRef.settingVersionLabel;
  const scriptVersionChanged = lRef.scriptVersionLabel !== rRef.scriptVersionLabel;
  const scriptExcerptChanged = (lCtx?.scriptExcerpt ?? "") !== (rCtx?.scriptExcerpt ?? "");
  const locationChanged = (lCtx?.location ?? "") !== (rCtx?.location ?? "");
  const storyTimeChanged = (lCtx?.storyTimeLabel ?? "") !== (rCtx?.storyTimeLabel ?? "");
  const continuityExceptionChanged =
    (lCtx?.continuityException ?? "") !== (rCtx?.continuityException ?? "");
  const charactersChanged = serializeCharactersForDiff(lCtx) !== serializeCharactersForDiff(rCtx);

  const changedFields: string[] = [];
  if (settingVersionChanged) changedFields.push("設定版");
  if (scriptVersionChanged) changedFields.push("脚本版");
  if (scriptExcerptChanged) changedFields.push("脚本抜粋");
  if (locationChanged) changedFields.push("場所");
  if (storyTimeChanged) changedFields.push("物語時点");
  if (charactersChanged) changedFields.push("人物・衣装");
  if (continuityExceptionChanged) changedFields.push("例外・特記");

  return {
    settingVersionChanged,
    scriptVersionChanged,
    scriptExcerptChanged,
    locationChanged,
    storyTimeChanged,
    continuityExceptionChanged,
    charactersChanged,
    changedFields,
    hasAnyDiff: changedFields.length > 0,
  };
}

export function createCutReviewAnnotation(
  input: CreateCutReviewAnnotationInput,
): CutReviewAnnotation {
  const now = input.createdAt ?? new Date().toISOString();
  const safeFrame = Math.max(
    0,
    Math.floor(Number.isFinite(input.localFrameIndex) ? input.localFrameIndex : 0),
  );
  const normalizedMarkup = normalizeAnnotationMarkup(input.markup);
  const normalizedReplies = input.replies
    ?.filter((r) => r.body.trim().length > 0)
    .map((r) => ({ ...r, author: r.author.trim() || "担当者", body: r.body.trim() }));
  return {
    annotationId:
      input.annotationId?.trim() ||
      `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    cutId: input.cutId,
    localFrameIndex: safeFrame,
    targetVersionId: input.targetVersionId,
    locationPin: normalizeAnnotationPin(input.locationPin),
    ...(normalizedMarkup ? { markup: normalizedMarkup } : {}),
    assignee: input.assignee.trim() || "未割当",
    instruction: input.instruction.trim(),
    status: input.status ?? "open",
    ...(normalizedReplies && normalizedReplies.length > 0 ? { replies: normalizedReplies } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export function updateCutReviewAnnotation(
  annotations: readonly CutReviewAnnotation[],
  annotationId: string,
  patch: CutReviewAnnotationPatch,
): CutReviewAnnotation[] {
  const now = new Date().toISOString();
  return annotations.map((ann) => {
    if (ann.annotationId !== annotationId) return cloneCutReviewAnnotation(ann);
    return {
      ...cloneCutReviewAnnotation(ann),
      ...patch,
      annotationId: ann.annotationId,
      cutId: ann.cutId,
      localFrameIndex:
        patch.localFrameIndex !== undefined
          ? Math.max(
              0,
              Math.floor(
                Number.isFinite(patch.localFrameIndex)
                  ? patch.localFrameIndex
                  : ann.localFrameIndex,
              ),
            )
          : ann.localFrameIndex,
      locationPin: patch.locationPin
        ? normalizeAnnotationPin(patch.locationPin)
        : { ...ann.locationPin },
      markup:
        patch.markup !== undefined
          ? normalizeAnnotationMarkup(patch.markup)
          : ann.markup
            ? { ...ann.markup }
            : undefined,
      replies:
        patch.replies !== undefined
          ? patch.replies.map((r) => ({ ...r }))
          : ann.replies
            ? ann.replies.map((r) => ({ ...r }))
            : undefined,
      assignee: patch.assignee !== undefined ? patch.assignee.trim() || "未割当" : ann.assignee,
      instruction: patch.instruction !== undefined ? patch.instruction.trim() : ann.instruction,
      updatedAt: patch.updatedAt ?? now,
    };
  });
}

/**
 * 修正指示の文面を更新する（空文面は拒否して元データを保護する）。
 */
export function updateCutReviewInstruction(
  annotations: readonly CutReviewAnnotation[],
  annotationId: string,
  nextInstruction: string,
): { readonly updated: boolean; readonly annotations: CutReviewAnnotation[] } {
  const trimmed = nextInstruction.trim();
  if (!trimmed) {
    return { updated: false, annotations: annotations.map(cloneCutReviewAnnotation) };
  }
  const exists = annotations.some((a) => a.annotationId === annotationId);
  if (!exists) {
    return { updated: false, annotations: annotations.map(cloneCutReviewAnnotation) };
  }
  return {
    updated: true,
    annotations: updateCutReviewAnnotation(annotations, annotationId, { instruction: trimmed }),
  };
}

/**
 * 修正指示カードへ担当者・監督からの返信スレッドを追記する（空返信は拒否）。
 */
export function appendCutReviewReply(
  annotations: readonly CutReviewAnnotation[],
  annotationId: string,
  input: { readonly author: string; readonly body: string; readonly createdAt?: string },
): {
  readonly added: CutReviewReply | null;
  readonly annotations: CutReviewAnnotation[];
} {
  const trimmedBody = input.body.trim();
  if (!trimmedBody) {
    return { added: null, annotations: annotations.map(cloneCutReviewAnnotation) };
  }
  const target = annotations.find((a) => a.annotationId === annotationId);
  if (!target) {
    return { added: null, annotations: annotations.map(cloneCutReviewAnnotation) };
  }
  const now = input.createdAt ?? new Date().toISOString();
  const reply: CutReviewReply = {
    replyId: `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    author: input.author.trim() || "担当者",
    body: trimmedBody,
    createdAt: now,
  };
  const nextReplies = [...(target.replies ?? []), reply];
  return {
    added: reply,
    annotations: updateCutReviewAnnotation(annotations, annotationId, {
      replies: nextReplies,
      updatedAt: now,
    }),
  };
}

/**
 * 未完了の修正指示（open / in_progress / needs_attention）を前後巡回する。
 */
export function resolveNextOpenAnnotationId(
  annotations: readonly CutReviewAnnotation[],
  currentAnnotationId: string | null,
  direction: -1 | 1,
): string | null {
  const openList = annotations.filter(
    (ann) =>
      ann.status === "open" || ann.status === "in_progress" || ann.status === "needs_attention",
  );
  if (openList.length === 0) return null;
  const currIdx = currentAnnotationId
    ? openList.findIndex((ann) => ann.annotationId === currentAnnotationId)
    : -1;
  if (currIdx < 0) {
    return direction === 1 ? openList[0].annotationId : openList[openList.length - 1].annotationId;
  }
  const nextIdx = (currIdx + direction + openList.length) % openList.length;
  return openList[nextIdx].annotationId;
}

/**
 * 担当者別残件と各修正指示を含む日本語確認サマリーを生成する（内部 ID を一切含めない）。
 */
export function buildCutReviewSummaryMarkdown(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps = 30,
): string {
  const entries = computeCutEntries(cuts);
  const entryMap = new Map(entries.map((e) => [e.cut.cutId, e]));
  const openAnnotations = annotations.filter(
    (a) => a.status === "open" || a.status === "in_progress" || a.status === "needs_attention",
  );
  const byAssignee = new Map<string, number>();
  for (const ann of openAnnotations) {
    byAssignee.set(ann.assignee, (byAssignee.get(ann.assignee) ?? 0) + 1);
  }

  const lines: string[] = [
    "# 絵コンテ版比較・修正指示サマリー",
    `- 総指示数: ${annotations.length} 件（未完了 ${openAnnotations.length} 件 ／ 確認済み ${annotations.length - openAnnotations.length} 件）`,
  ];

  if (byAssignee.size > 0) {
    const assigneeSummary = Array.from(byAssignee.entries())
      .map(([name, count]) => `${name}: ${count}件`)
      .join(" ／ ");
    lines.push(`- 担当者別の未完了残件: ${assigneeSummary}`);
  }

  lines.push("", "## 修正指示一覧");
  if (annotations.length === 0) {
    lines.push("- 現在登録されている修正指示はありません。");
  } else {
    annotations.forEach((ann, idx) => {
      const entry = entryMap.get(ann.cutId);
      const vis = resolveAnnotationVisibility(ann, entry?.cut, fps, entry);
      const cutLabel = entry
        ? `${entry.cut.cutCode}（上映 #${entry.index + 1}）`
        : "削除済みカット";
      const verLabel = vis.targetVersionLabel ?? "版不明";
      const markupLabel =
        ann.markup?.kind === "box" ? "囲み枠" : ann.markup?.kind === "arrow" ? "矢印" : "ピン";
      lines.push(
        `${idx + 1}. [${CUT_ANNOTATION_STATUS_LABELS[ann.status]}] ${cutLabel} ${verLabel} ${ann.localFrameIndex}f（担当: ${ann.assignee} ／ ${markupLabel}）: ${ann.instruction}`,
      );
      if (ann.replies && ann.replies.length > 0) {
        const latest = ann.replies[ann.replies.length - 1];
        lines.push(`   - 最新返信（${latest.author}）: ${latest.body}`);
      }
    });
  }

  return lines.join("\n");
}

export function removeCutReviewAnnotation(
  annotations: readonly CutReviewAnnotation[],
  annotationId: string,
): CutReviewAnnotation[] {
  return annotations
    .filter((ann) => ann.annotationId !== annotationId)
    .map(cloneCutReviewAnnotation);
}

/**
 * Pure visibility evaluator for a cut-bound review annotation.
 * When a cut is shortened so `localFrameIndex >= cutFrameCount`, the annotation is NEVER
 * moved to another frame or deleted; instead it is flagged `out_of_range` for review and
 * automatically recovers to `visible` if the cut is lengthened back.
 */
export function resolveAnnotationVisibility(
  annotation: CutReviewAnnotation,
  cut: StoryboardCut | undefined,
  fps = 30,
  layoutEntry?: StoryboardCutLayoutEntry,
): CutReviewAnnotationVisibility {
  const localTimeMs = localFrameIndexToMs(annotation.localFrameIndex, fps);
  if (!cut) {
    return {
      state: "missing_cut",
      reason: "対象カットが見つかりません — 要確認",
      localFrameIndex: annotation.localFrameIndex,
      cutFrameCount: 0,
      localTimeMs,
      globalTimeMs: null,
      screeningOrder: null,
      targetVersionLabel: null,
    };
  }

  const cutFrameCount = getCutFrameCount(cut.durationMs, fps);
  const targetVersion = cut.versions.find((v) => v.versionId === annotation.targetVersionId);
  const targetVersionLabel = targetVersion?.versionLabel ?? null;
  const screeningOrder = layoutEntry ? layoutEntry.index + 1 : null;

  if (annotation.localFrameIndex >= cutFrameCount) {
    return {
      state: "out_of_range",
      reason: `対象コマ ${annotation.localFrameIndex}f が短縮（現在 0〜${cutFrameCount - 1}f）により範囲外 — 要確認`,
      localFrameIndex: annotation.localFrameIndex,
      cutFrameCount,
      localTimeMs,
      globalTimeMs: null,
      screeningOrder,
      targetVersionLabel,
    };
  }

  return {
    state: "visible",
    reason: "",
    localFrameIndex: annotation.localFrameIndex,
    cutFrameCount,
    localTimeMs,
    globalTimeMs: layoutEntry ? layoutEntry.startMs + localTimeMs : null,
    screeningOrder,
    targetVersionLabel,
  };
}

function computeCutEntries(cuts: readonly StoryboardCut[]): StoryboardCutLayoutEntry[] {
  let cursorMs = 0;
  return cuts.map((cut, index) => {
    const durationMs = clampDurationMs(cut.durationMs);
    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    cursorMs = endMs;
    return { cut, index, startMs, endMs, durationMs };
  });
}

/**
 * Resolves the exact cut, screening order, local frame, and global playhead position
 * for jumping to a review annotation, even after arbitrary cut insertions or reordering.
 */
export function resolveAnnotationJumpTarget(
  annotation: CutReviewAnnotation,
  cuts: readonly StoryboardCut[],
  fps = 30,
): CutReviewJumpTarget | null {
  const entries = computeCutEntries(cuts);
  const entry = entries.find((item) => item.cut.cutId === annotation.cutId);
  if (!entry) return null;

  const visibility = resolveAnnotationVisibility(annotation, entry.cut, fps, entry);
  const globalTimeMs =
    visibility.state === "visible" && visibility.globalTimeMs !== null
      ? visibility.globalTimeMs
      : entry.startMs;

  return {
    annotationId: annotation.annotationId,
    cutId: entry.cut.cutId,
    cutCode: entry.cut.cutCode,
    screeningOrder: entry.index + 1,
    localFrameIndex: annotation.localFrameIndex,
    localTimeMs: visibility.localTimeMs,
    globalTimeMs,
    targetVersionId: annotation.targetVersionId,
    visibility,
  };
}

export function countOutOfRangeAnnotations(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps = 30,
): number {
  const cutMap = new Map(cuts.map((c) => [c.cutId, c]));
  let count = 0;
  for (const ann of annotations) {
    const vis = resolveAnnotationVisibility(ann, cutMap.get(ann.cutId), fps);
    if (vis.state === "out_of_range" || vis.state === "missing_cut") {
      count += 1;
    }
  }
  return count;
}

export function filterReviewAnnotations(
  annotations: readonly CutReviewAnnotation[],
  cuts: readonly StoryboardCut[],
  fps: number,
  options: { filter: CutReviewFilterMode; selectedCutId?: string | null; assignee?: string | null },
): CutReviewAnnotation[] {
  const entries = computeCutEntries(cuts);
  const entryMap = new Map(entries.map((e) => [e.cut.cutId, e]));
  const targetAssignee = options.assignee?.trim();

  return annotations.filter((ann) => {
    if (targetAssignee && targetAssignee !== "all" && ann.assignee !== targetAssignee) {
      return false;
    }
    const entry = entryMap.get(ann.cutId);
    const vis = resolveAnnotationVisibility(ann, entry?.cut, fps, entry);
    switch (options.filter) {
      case "active_cut":
        return Boolean(options.selectedCutId) && ann.cutId === options.selectedCutId;
      case "open":
        return (
          ann.status === "open" || ann.status === "in_progress" || ann.status === "needs_attention"
        );
      case "out_of_range":
        return vis.state === "out_of_range" || vis.state === "missing_cut";
      default:
        return true;
    }
  });
}

export function createDefaultReviewAnnotations(
  cuts: readonly StoryboardCut[],
): CutReviewAnnotation[] {
  const c002 = cuts.find((c) => c.cutId === "cut_closeup_002") ?? cuts[1];
  if (!c002 || c002.versions.length === 0) return [];

  const v1 = c002.versions[0];
  const v2 = c002.versions[1] ?? v1;
  return [
    createCutReviewAnnotation({
      annotationId: "ann_default_c002_expression",
      cutId: c002.cutId,
      localFrameIndex: 45,
      targetVersionId: v1.versionId,
      locationPin: { x: 0.52, y: 0.41 },
      assignee: "作画・佐藤",
      instruction: "目線をもう少し右へ寄せて、決意が伝わる眉の角度に修正してください。",
      status: "in_progress",
      createdAt: "2026-12-22T09:15:00.000Z",
    }),
    createCutReviewAnnotation({
      annotationId: "ann_default_c002_bag",
      cutId: c002.cutId,
      localFrameIndex: 90,
      targetVersionId: v2.versionId,
      locationPin: { x: 0.43, y: 0.78 },
      assignee: "仕上・高橋",
      instruction: "設定 v2.0 に合わせてショルダーバッグの紐のハイライトを追加確認。",
      status: "open",
      createdAt: "2026-12-22T09:30:00.000Z",
    }),
  ];
}

function normalizeVersionStatus(raw: unknown): CutVersionStatus {
  if (raw === "draft" || raw === "in_review" || raw === "approved" || raw === "changes_requested") {
    return raw;
  }
  return "draft";
}

function normalizeAnnotationStatus(raw: unknown): CutReviewAnnotationStatus {
  if (raw === "open" || raw === "in_progress" || raw === "resolved" || raw === "needs_attention") {
    return raw;
  }
  return "open";
}

export function normalizeCutVersions(
  rawVersions: unknown,
  fallback: {
    cutId: string;
    cutCode: string;
    roughBoardUrl: string;
    roughBoardName: string;
    finalMediaPath: string | null;
    finalMediaName: string | null;
    finalMediaAssetId: string | null;
    useFinalMedia: boolean;
    storyContext: StoryboardStoryContext | null;
  },
  normalizeStoryContextFn: (raw: unknown) => StoryboardStoryContext | null,
): { versions: CutVersionTake[]; activeVersionId: string; approvedVersionId: string | null } {
  const parsed: CutVersionTake[] = [];
  const seenIds = new Set<string>();

  if (Array.isArray(rawVersions)) {
    for (let idx = 0; idx < rawVersions.length; idx += 1) {
      const item = rawVersions[idx];
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const versionId =
        typeof rec.versionId === "string" && rec.versionId.trim()
          ? rec.versionId.trim()
          : `ver_${fallback.cutId}_v${idx + 1}`;
      if (seenIds.has(versionId)) continue;
      seenIds.add(versionId);

      const versionLabel =
        typeof rec.versionLabel === "string" && rec.versionLabel.trim()
          ? rec.versionLabel.trim()
          : `v${idx + 1}`;
      const isFinalMedia = Boolean(rec.isFinalMedia);
      const mediaUrl =
        typeof rec.mediaUrl === "string" && rec.mediaUrl.trim()
          ? rec.mediaUrl
          : isFinalMedia && fallback.finalMediaPath
            ? fallback.finalMediaPath
            : fallback.roughBoardUrl;
      const mediaName =
        typeof rec.mediaName === "string" && rec.mediaName.trim()
          ? rec.mediaName
          : `${fallback.cutCode}_${versionLabel}`;
      const refRaw =
        rec.referenceSnapshot && typeof rec.referenceSnapshot === "object"
          ? (rec.referenceSnapshot as Record<string, unknown>)
          : null;
      const refStoryCtx = refRaw
        ? normalizeStoryContextFn(refRaw.storyContextSnapshot)
        : cloneStoryContextSnapshot(fallback.storyContext);

      parsed.push({
        versionId,
        versionLabel,
        title: typeof rec.title === "string" && rec.title.trim() ? rec.title : `${versionLabel} 版`,
        mediaUrl,
        mediaName,
        sourcePath:
          typeof rec.sourcePath === "string" && rec.sourcePath.trim() ? rec.sourcePath : null,
        assetId: typeof rec.assetId === "string" ? rec.assetId : null,
        isFinalMedia,
        createdAt:
          typeof rec.createdAt === "string" && rec.createdAt.trim()
            ? rec.createdAt
            : "2026-12-22T09:00:00.000Z",
        summary: typeof rec.summary === "string" ? rec.summary : "",
        status: normalizeVersionStatus(rec.status),
        referenceSnapshot: createCutVersionReferenceSnapshot(refStoryCtx, {
          settingVersionLabel:
            typeof refRaw?.settingVersionLabel === "string"
              ? refRaw.settingVersionLabel
              : undefined,
          scriptVersionLabel:
            typeof refRaw?.scriptVersionLabel === "string" ? refRaw.scriptVersionLabel : undefined,
          settingNote: typeof refRaw?.settingNote === "string" ? refRaw.settingNote : undefined,
          storyContextSnapshot: refStoryCtx,
        }),
      });
    }
  }

  if (parsed.length === 0) {
    const v1: CutVersionTake = {
      versionId: `ver_${fallback.cutId}_v1`,
      versionLabel: "v1",
      title: "v1 ラフ絵",
      mediaUrl: fallback.roughBoardUrl,
      mediaName: fallback.roughBoardName,
      sourcePath: null,
      assetId: null,
      isFinalMedia: false,
      createdAt: "2026-12-22T09:00:00.000Z",
      summary: "初期ラフコンテ",
      status: fallback.useFinalMedia ? "in_review" : "draft",
      referenceSnapshot: createCutVersionReferenceSnapshot(fallback.storyContext),
    };
    parsed.push(v1);

    if (fallback.finalMediaPath) {
      parsed.push({
        versionId: `ver_${fallback.cutId}_v2_final`,
        versionLabel: "v2",
        title: "v2 本番素材",
        mediaUrl: fallback.finalMediaPath,
        mediaName: fallback.finalMediaName ?? `${fallback.cutCode}_本番素材`,
        sourcePath: fallback.finalMediaPath,
        assetId: fallback.finalMediaAssetId,
        isFinalMedia: true,
        createdAt: "2026-12-22T09:10:00.000Z",
        summary: "完成素材へ差し替え",
        status: fallback.useFinalMedia ? "approved" : "in_review",
        referenceSnapshot: createCutVersionReferenceSnapshot(fallback.storyContext),
      });
    }
  }

  const defaultActive = fallback.useFinalMedia
    ? (findLastVersionBy(parsed, (v) => v.isFinalMedia) ?? parsed[parsed.length - 1])
    : parsed[0];
  const approvedTake = parsed.find((v) => v.status === "approved") ?? null;

  return {
    versions: parsed,
    activeVersionId: defaultActive.versionId,
    approvedVersionId: approvedTake?.versionId ?? null,
  };
}

export function normalizeCutReviewAnnotations(raw: unknown): CutReviewAnnotation[] {
  if (!Array.isArray(raw)) return [];
  const result: CutReviewAnnotation[] = [];
  const seenIds = new Set<string>();

  for (let idx = 0; idx < raw.length; idx += 1) {
    const item = raw[idx];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const cutId = typeof rec.cutId === "string" && rec.cutId.trim() ? rec.cutId.trim() : "";
    if (!cutId) continue;
    const annotationId =
      typeof rec.annotationId === "string" && rec.annotationId.trim()
        ? rec.annotationId.trim()
        : `ann_restored_${idx}`;
    if (seenIds.has(annotationId)) continue;
    seenIds.add(annotationId);

    const pinRaw =
      rec.locationPin && typeof rec.locationPin === "object"
        ? (rec.locationPin as Record<string, unknown>)
        : {};

    const rawMarkup =
      rec.markup && typeof rec.markup === "object"
        ? normalizeAnnotationMarkup(rec.markup as CutAnnotationMarkup)
        : undefined;
    const rawReplies: CutReviewReply[] = [];
    if (Array.isArray(rec.replies)) {
      for (let rIdx = 0; rIdx < rec.replies.length; rIdx += 1) {
        const rItem = rec.replies[rIdx];
        if (!rItem || typeof rItem !== "object") continue;
        const rObj = rItem as Record<string, unknown>;
        const body = typeof rObj.body === "string" ? rObj.body.trim() : "";
        if (!body) continue;
        rawReplies.push({
          replyId:
            typeof rObj.replyId === "string" && rObj.replyId.trim()
              ? rObj.replyId.trim()
              : `rep_restored_${idx}_${rIdx}`,
          author:
            typeof rObj.author === "string" && rObj.author.trim() ? rObj.author.trim() : "担当者",
          body,
          createdAt:
            typeof rObj.createdAt === "string" && rObj.createdAt.trim()
              ? rObj.createdAt
              : "2026-12-22T09:00:00.000Z",
        });
      }
    }

    result.push({
      annotationId,
      cutId,
      localFrameIndex:
        typeof rec.localFrameIndex === "number" && Number.isFinite(rec.localFrameIndex)
          ? Math.max(0, Math.floor(rec.localFrameIndex))
          : 0,
      targetVersionId:
        typeof rec.targetVersionId === "string" ? rec.targetVersionId : `ver_${cutId}_v1`,
      locationPin: normalizeAnnotationPin({
        x: typeof pinRaw.x === "number" ? pinRaw.x : 0.5,
        y: typeof pinRaw.y === "number" ? pinRaw.y : 0.5,
      }),
      ...(rawMarkup ? { markup: rawMarkup } : {}),
      assignee: typeof rec.assignee === "string" && rec.assignee.trim() ? rec.assignee : "未割当",
      instruction: typeof rec.instruction === "string" ? rec.instruction : "",
      status: normalizeAnnotationStatus(rec.status),
      ...(rawReplies.length > 0 ? { replies: rawReplies } : {}),
      createdAt:
        typeof rec.createdAt === "string" && rec.createdAt.trim()
          ? rec.createdAt
          : "2026-12-22T09:00:00.000Z",
      updatedAt:
        typeof rec.updatedAt === "string" && rec.updatedAt.trim()
          ? rec.updatedAt
          : "2026-12-22T09:00:00.000Z",
    });
  }

  return result;
}

export function normalizeSharedReferenceMaster(raw: unknown): StoryboardSharedReferenceMaster {
  const defaults = createDefaultSharedReferenceMaster();
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;
  return {
    latestSettingVersionLabel:
      typeof obj.latestSettingVersionLabel === "string" && obj.latestSettingVersionLabel.trim()
        ? obj.latestSettingVersionLabel
        : defaults.latestSettingVersionLabel,
    latestScriptVersionLabel:
      typeof obj.latestScriptVersionLabel === "string" && obj.latestScriptVersionLabel.trim()
        ? obj.latestScriptVersionLabel
        : defaults.latestScriptVersionLabel,
    latestSettingSummary:
      typeof obj.latestSettingSummary === "string"
        ? obj.latestSettingSummary
        : defaults.latestSettingSummary,
    latestScriptSummary:
      typeof obj.latestScriptSummary === "string"
        ? obj.latestScriptSummary
        : defaults.latestScriptSummary,
    updatedAt:
      typeof obj.updatedAt === "string" && obj.updatedAt.trim()
        ? obj.updatedAt
        : defaults.updatedAt,
  };
}
