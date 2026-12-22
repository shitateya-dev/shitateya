import type { BibleVersionDocument } from "./bibleVersionEngine";
import { getAdoptionsForEntry, getEntryRevisions } from "./bibleVersionEngine";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

export type BibleVisibility = "public" | "internal" | "restricted";

export type BibleProposalOperation =
  "create_entry" | "update_entry" | "set_adoption" | "add_casting_override";

export type BibleProposalStatus = "pending" | "conflicted" | "applied" | "rejected" | "undone";

export type BibleProposalDecision = "apply" | "reject" | "undo" | "rebase_accept";

export const BIBLE_VISIBILITY_LABEL_JA: Record<BibleVisibility, string> = {
  public: "公開可",
  internal: "内部メモ",
  restricted: "未公開・制限",
};

export const BIBLE_PROPOSAL_STATUS_LABEL_JA: Record<BibleProposalStatus, string> = {
  pending: "確認待ち",
  conflicted: "要再確認（競合）",
  applied: "採用済み",
  rejected: "却下済み",
  undone: "取り消し済み",
};

export const BIBLE_PROPOSAL_OP_LABEL_JA: Record<BibleProposalOperation, string> = {
  create_entry: "新規登録",
  update_entry: "内容改訂",
  set_adoption: "採用版変更",
  add_casting_override: "場面・カット例外",
};

export interface BibleFieldDiff {
  readonly field: string;
  readonly labelJa: string;
  readonly before: string;
  readonly after: string;
}

export interface BibleSyncEntrySnapshot {
  readonly entryId: string;
  readonly title: string;
  readonly disambiguationTag: string;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly details: string;
  readonly visibility: BibleVisibility;
  readonly adoptedVersionNumber: number;
  readonly adoptionSourceLabelJa: string;
  readonly pinned: boolean;
  readonly approved: boolean;
  readonly belongsToActiveScope: boolean;
  readonly projectLabel: string;
  readonly revisionHash: string;
}

export interface BibleSyncUndoSnapshot {
  readonly previousTitle?: string;
  readonly previousSummary?: string;
  readonly previousDetails?: string;
  readonly previousRules?: readonly string[];
  readonly previousVersionNumber?: number;
}

export interface BibleSyncProposal {
  readonly proposalId: string;
  readonly idempotencyKey: string;
  readonly operation: BibleProposalOperation;
  readonly targetEntryId: string | null;
  readonly targetTitle: string;
  readonly targetScopeLabelJa: string;
  readonly baseRevisionHash: string | null;
  readonly proposedTitle?: string;
  readonly proposedSummary?: string;
  readonly proposedRules?: readonly string[];
  readonly proposedDetails?: string;
  readonly proposedVersionNumber?: number;
  readonly reason: string;
  readonly sourceLabel: string;
  readonly status: BibleProposalStatus;
  readonly diffFields: readonly BibleFieldDiff[];
  readonly conflictFields: readonly string[];
  readonly conflictDetail: string | null;
  readonly decisionNote: string | null;
  readonly undoSnapshot: BibleSyncUndoSnapshot | null;
  readonly createdAtIso: string;
  readonly resolvedAtIso: string | null;
}

export interface BibleSyncEffectiveContext {
  readonly entries: readonly BibleSyncEntrySnapshot[];
  readonly filteredOutCount: number;
  readonly crossProjectFiltered: number;
  readonly internalFiltered: number;
  readonly restrictedFiltered: number;
}

export interface BibleExternalSendExcluded {
  readonly title: string;
  readonly reason: "cross_project" | "restricted_unreleased" | "internal_excluded" | "not_selected";
  readonly labelJa: string;
}

export interface BibleExternalSendPreview {
  readonly allowExternalSend: boolean;
  readonly externalSendPerformed: false;
  readonly outgoingEntries: readonly BibleSyncEntrySnapshot[];
  readonly excludedItems: readonly BibleExternalSendExcluded[];
}

export function fnv1aHex(parts: readonly string[]): string {
  let hash = 0xcbf29ce484222325n;
  const mask = 0xffffffffffffffffn;
  const prime = 0x0100000001b3n;
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      hash ^= BigInt(part.charCodeAt(i) & 0xff);
      hash = (hash * prime) & mask;
    }
    hash ^= 0xffn;
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function computeEntryRevisionHash(entry: {
  entryId: string;
  title: string;
  disambiguationTag?: string;
  summary: string;
  rules: readonly string[];
  details: string;
  visibility?: BibleVisibility;
  adoptedVersionNumber?: number;
}): string {
  return fnv1aHex([
    entry.entryId,
    entry.title,
    entry.disambiguationTag ?? "",
    entry.summary,
    entry.rules.join("\n"),
    entry.details,
    entry.visibility ?? "public",
    String(entry.adoptedVersionNumber ?? 1),
  ]);
}

export function resolveVisibilityForEntry(
  entryId: string,
  visibilityByEntryId: Readonly<Record<string, BibleVisibility>>,
): BibleVisibility {
  return visibilityByEntryId[entryId] ?? "public";
}

export function isEntryInActiveScope(entry: WorldBibleEntry, context: WorldBibleContext): boolean {
  if (entry.scope === "project") {
    return entry.projectId === context.projectId;
  }
  if (!entry.sharedScopeId && !entry.seriesId) {
    return entry.projectId === context.projectId;
  }
  const sharedOk = Boolean(
    entry.sharedScopeId && context.sharedScopeId && entry.sharedScopeId === context.sharedScopeId,
  );
  const seriesOk = Boolean(
    entry.seriesId && context.seriesId && entry.seriesId === context.seriesId,
  );
  return sharedOk || seriesOk || entry.projectId === context.projectId;
}

export function buildBibleSyncContext(params: {
  entries: readonly WorldBibleEntry[];
  context: WorldBibleContext;
  versionDoc: BibleVersionDocument;
  visibilityByEntryId: Readonly<Record<string, BibleVisibility>>;
  includeInternal?: boolean;
}): BibleSyncEffectiveContext {
  const { entries, context, versionDoc, visibilityByEntryId, includeInternal = false } = params;
  const visible: BibleSyncEntrySnapshot[] = [];
  let crossProjectFiltered = 0;
  let internalFiltered = 0;
  let restrictedFiltered = 0;

  for (const entry of entries) {
    const inScope = isEntryInActiveScope(entry, context);
    if (!inScope) {
      crossProjectFiltered += 1;
      continue;
    }
    const vis = resolveVisibilityForEntry(entry.entryId, visibilityByEntryId);
    if (vis === "restricted") {
      restrictedFiltered += 1;
      continue;
    }
    if (vis === "internal" && !includeInternal) {
      internalFiltered += 1;
      continue;
    }
    const revs = getEntryRevisions(versionDoc, entry.entryId);
    const adoptions = getAdoptionsForEntry(versionDoc, entry.entryId);
    const epAdopt = context.episodeId
      ? adoptions.find((a) => a.scopeKind === "episode" && a.scopeId === context.episodeId)
      : undefined;
    const projAdopt = adoptions.find(
      (a) => a.scopeKind === "project" && a.scopeId === context.projectId,
    );
    const activeAdopt = epAdopt ?? projAdopt;
    const versionNumber =
      activeAdopt?.adoptedVersionNumber ?? revs[revs.length - 1]?.versionNumber ?? 1;
    const revSnap = revs.find((r) => r.versionNumber === versionNumber)?.snapshot;
    const title = revSnap?.title ?? entry.title;
    const summary = revSnap?.summary ?? entry.summary;
    const rules = revSnap?.rules ?? entry.rules;
    const details = revSnap?.details ?? entry.details;
    const disambiguationTag = revSnap?.disambiguationTag ?? entry.disambiguationTag;
    const snap: BibleSyncEntrySnapshot = {
      entryId: entry.entryId,
      title,
      disambiguationTag,
      summary,
      rules,
      details,
      visibility: vis,
      adoptedVersionNumber: versionNumber,
      adoptionSourceLabelJa: activeAdopt
        ? activeAdopt.scopeKind === "episode"
          ? context.episodeTitle || "各話指定"
          : "作品既定"
        : "最新改訂版",
      pinned: Boolean(activeAdopt?.pinned),
      approved: Boolean(activeAdopt?.approved),
      belongsToActiveScope: true,
      projectLabel:
        entry.scope === "series"
          ? context.seriesTitle || "シリーズ共通"
          : context.projectTitle || "現在の作品",
      revisionHash: computeEntryRevisionHash({
        entryId: entry.entryId,
        title,
        disambiguationTag,
        summary,
        rules,
        details,
        visibility: vis,
        adoptedVersionNumber: versionNumber,
      }),
    };
    visible.push(snap);
  }

  return {
    entries: visible,
    filteredOutCount: crossProjectFiltered + internalFiltered + restrictedFiltered,
    crossProjectFiltered,
    internalFiltered,
    restrictedFiltered,
  };
}

export function computeProposalDiffFields(
  target: BibleSyncEntrySnapshot | null,
  proposal: {
    operation: BibleProposalOperation;
    proposedTitle?: string;
    proposedSummary?: string;
    proposedRules?: readonly string[];
    proposedDetails?: string;
    proposedVersionNumber?: number;
  },
): BibleFieldDiff[] {
  const diffs: BibleFieldDiff[] = [];
  if (proposal.operation === "create_entry") {
    if (proposal.proposedTitle) {
      diffs.push({
        field: "title",
        labelJa: "名称（新規）",
        before: "（未登録）",
        after: proposal.proposedTitle,
      });
    }
    if (proposal.proposedSummary) {
      diffs.push({
        field: "summary",
        labelJa: "要点",
        before: "",
        after: proposal.proposedSummary,
      });
    }
    return diffs;
  }
  if (!target) return diffs;
  if (proposal.operation === "set_adoption" && proposal.proposedVersionNumber !== undefined) {
    diffs.push({
      field: "adoptedVersionNumber",
      labelJa: "採用版",
      before: `v${target.adoptedVersionNumber}`,
      after: `v${proposal.proposedVersionNumber}`,
    });
    return diffs;
  }
  if (proposal.proposedTitle !== undefined && proposal.proposedTitle !== target.title) {
    diffs.push({
      field: "title",
      labelJa: "名称",
      before: target.title,
      after: proposal.proposedTitle,
    });
  }
  if (proposal.proposedSummary !== undefined && proposal.proposedSummary !== target.summary) {
    diffs.push({
      field: "summary",
      labelJa: "要点",
      before: target.summary,
      after: proposal.proposedSummary,
    });
  }
  if (
    proposal.proposedRules !== undefined &&
    proposal.proposedRules.join("\n") !== target.rules.join("\n")
  ) {
    diffs.push({
      field: "rules",
      labelJa: "決まり",
      before: target.rules.join(" / "),
      after: proposal.proposedRules.join(" / "),
    });
  }
  if (proposal.proposedDetails !== undefined && proposal.proposedDetails !== target.details) {
    diffs.push({
      field: "details",
      labelJa: "詳細説明",
      before: target.details,
      after: proposal.proposedDetails,
    });
  }
  return diffs;
}

export function buildExternalSendPreview(params: {
  entries: readonly WorldBibleEntry[];
  context: WorldBibleContext;
  versionDoc: BibleVersionDocument;
  visibilityByEntryId: Readonly<Record<string, BibleVisibility>>;
  selectedEntryIds: readonly string[];
  includeInternalNotes: boolean;
}): { error?: string; preview?: BibleExternalSendPreview } {
  const {
    entries,
    context,
    versionDoc,
    visibilityByEntryId,
    selectedEntryIds,
    includeInternalNotes,
  } = params;
  if (selectedEntryIds.length === 0) {
    return { error: "外部送信の対象が 0 件です。送信する項目を 1 件以上選択してください。" };
  }
  const selected = new Set(selectedEntryIds);
  const outgoingEntries: BibleSyncEntrySnapshot[] = [];
  const excludedItems: BibleExternalSendExcluded[] = [];

  for (const entry of entries) {
    const isSelected = selected.has(entry.entryId);
    if (!isEntryInActiveScope(entry, context)) {
      excludedItems.push({
        title: entry.title,
        reason: "cross_project",
        labelJa: "別作品の資料のため送信不可",
      });
      continue;
    }
    const vis = resolveVisibilityForEntry(entry.entryId, visibilityByEntryId);
    if (vis === "restricted") {
      excludedItems.push({
        title: entry.title,
        reason: "restricted_unreleased",
        labelJa: "未公開・制限設定のため送信不可",
      });
      continue;
    }
    if (vis === "internal" && !includeInternalNotes) {
      excludedItems.push({
        title: entry.title,
        reason: "internal_excluded",
        labelJa: "内部メモ除外（既定オフ）",
      });
      continue;
    }
    if (!isSelected) {
      excludedItems.push({
        title: entry.title,
        reason: "not_selected",
        labelJa: "未選択",
      });
      continue;
    }
    const revs = getEntryRevisions(versionDoc, entry.entryId);
    const adoptions = getAdoptionsForEntry(versionDoc, entry.entryId);
    const activeAdopt = context.episodeId
      ? adoptions.find((a) => a.scopeKind === "episode" && a.scopeId === context.episodeId)
      : undefined;
    const versionNumber =
      activeAdopt?.adoptedVersionNumber ?? revs[revs.length - 1]?.versionNumber ?? 1;
    outgoingEntries.push({
      entryId: entry.entryId,
      title: entry.title,
      disambiguationTag: entry.disambiguationTag,
      summary: entry.summary,
      rules: entry.rules,
      details: entry.details,
      visibility: vis,
      adoptedVersionNumber: versionNumber,
      adoptionSourceLabelJa: activeAdopt ? context.episodeTitle || "各話指定" : "最新改訂版",
      pinned: Boolean(activeAdopt?.pinned),
      approved: Boolean(activeAdopt?.approved),
      belongsToActiveScope: true,
      projectLabel: context.projectTitle || "現在の作品",
      revisionHash: computeEntryRevisionHash({
        entryId: entry.entryId,
        title: entry.title,
        disambiguationTag: entry.disambiguationTag,
        summary: entry.summary,
        rules: entry.rules,
        details: entry.details,
        visibility: vis,
        adoptedVersionNumber: versionNumber,
      }),
    });
  }

  return {
    preview: {
      allowExternalSend: outgoingEntries.length > 0,
      externalSendPerformed: false,
      outgoingEntries,
      excludedItems,
    },
  };
}
