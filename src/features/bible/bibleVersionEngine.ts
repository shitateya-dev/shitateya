import {
  CASTING_SCOPE_META,
  makeCastingScopeKey,
  type ShotCastingDocument,
  type TimelineCutDescriptor,
} from "./shotCastingEngine";
import {
  cloneLinkedSampleRef,
  type LinkedSampleRef,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
} from "./worldBibleEngine";

/**
 * 1 つの版時点における設定記事の不変スナップショット。
 * 改訂後も旧版の内容（名称・要点・決まり・詳細・見本リンク）を完全に再現する。
 */
export interface BibleEntryRevisionSnapshot {
  readonly kind: WorldBibleEntryKind;
  readonly title: string;
  readonly disambiguationTag: string;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly details: string;
  readonly linkedSamples: readonly LinkedSampleRef[];
}

/**
 * 設定記事ごとの不変版履歴エントリ（Frame.io の版スタック相当）。
 */
export interface BibleEntryRevision {
  readonly versionId: string;
  readonly entryId: string;
  readonly versionNumber: number;
  readonly label: string;
  readonly createdAtIso: string;
  readonly changeReason: string;
  readonly authorLabel: string;
  readonly snapshot: BibleEntryRevisionSnapshot;
}

export type AdoptionScopeKind = "project" | "episode" | "scene" | "cut";

export const ADOPTION_SCOPE_KIND_LABELS: Record<AdoptionScopeKind, string> = {
  project: "作品",
  episode: "各話",
  scene: "場面",
  cut: "カット",
};

export type AdoptionHistoryAction = "initial_adopt" | "upgrade" | "rollback" | "pin_change";

export interface AdoptionHistoryEntry {
  readonly id: string;
  readonly timestampIso: string;
  readonly fromVersionId: string | null;
  readonly fromVersionNumber: number | null;
  readonly toVersionId: string;
  readonly toVersionNumber: number;
  readonly reason: string;
  readonly action: AdoptionHistoryAction;
}

/**
 * 作品・各話・場面・カットごとの「設定採用版バインディング＆承認済み固定」記録。
 * Undo/Redo 履歴とは完全に分離して永続化される。
 */
export interface EpisodeAdoptionRecord {
  readonly recordId: string;
  readonly entryId: string;
  readonly scopeKind: AdoptionScopeKind;
  readonly scopeId: string;
  readonly projectId: string | null;
  readonly projectTitle: string;
  readonly seriesId: string | null;
  readonly episodeId: string | null;
  readonly episodeNumber: number | null;
  readonly scopeTitle: string;
  readonly statusLabel: string;
  readonly adoptedVersionId: string;
  readonly adoptedVersionNumber: number;
  readonly previousVersionId: string | null;
  readonly previousVersionNumber: number | null;
  readonly pinned: boolean;
  readonly approved: boolean;
  readonly approvedAtIso: string | null;
  readonly adoptedAtIso: string;
  readonly adoptedReason: string;
  readonly adoptionHistory: readonly AdoptionHistoryEntry[];
}

export interface BibleVersionDocument {
  readonly version: 1;
  readonly revisionsByEntry: Record<string, BibleEntryRevision[]>;
  readonly adoptions: EpisodeAdoptionRecord[];
}

export interface CreateEntryRevisionInput {
  readonly versionId?: string;
  readonly changeReason: string;
  readonly authorLabel?: string;
  readonly snapshot?: BibleEntryRevisionSnapshot;
  readonly snapshotPatch?: Partial<BibleEntryRevisionSnapshot>;
  readonly nowIso?: string;
}

export interface RegisterAdoptionInput {
  readonly entryId: string;
  readonly scopeKind: AdoptionScopeKind;
  readonly scopeId: string;
  readonly projectId?: string | null;
  readonly projectTitle?: string;
  readonly seriesId?: string | null;
  readonly episodeId?: string | null;
  readonly episodeNumber?: number | null;
  readonly scopeTitle: string;
  readonly statusLabel?: string;
  readonly adoptedVersionId: string;
  readonly pinned?: boolean;
  readonly approved?: boolean;
  readonly adoptedReason?: string;
  readonly nowIso?: string;
}

export interface TextFieldDiff {
  readonly changed: boolean;
  readonly before: string;
  readonly after: string;
}

export interface RulesListDiff {
  readonly changed: boolean;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
}

export interface ChangedSampleRefDiff {
  readonly before: LinkedSampleRef;
  readonly after: LinkedSampleRef;
  readonly changedFields: readonly ("roleLabel" | "note" | "capturedTitle")[];
}

export interface LinkedSamplesDiff {
  readonly changed: boolean;
  readonly added: readonly LinkedSampleRef[];
  readonly removed: readonly LinkedSampleRef[];
  readonly modified: readonly ChangedSampleRefDiff[];
  readonly unchanged: readonly LinkedSampleRef[];
}

export interface BibleRevisionDiff {
  readonly entryId: string;
  readonly fromRevision: BibleEntryRevision;
  readonly toRevision: BibleEntryRevision;
  readonly titleDiff: TextFieldDiff;
  readonly disambiguationDiff: TextFieldDiff;
  readonly summaryDiff: TextFieldDiff;
  readonly detailsDiff: TextFieldDiff;
  readonly rulesDiff: RulesListDiff;
  readonly samplesDiff: LinkedSamplesDiff;
  readonly hasAnyChange: boolean;
  readonly changeSummaryItems: readonly string[];
}

export interface ImpactedSceneSummary {
  readonly sceneId: string;
  readonly title: string;
}

export interface ImpactedCutSummary {
  readonly clipId: string;
  readonly clipName: string;
  readonly sceneId: string | null;
  readonly sceneTitle: string | null;
  readonly hasCutOverride: boolean;
  readonly cutOverrideDetails: readonly string[];
}

export interface RevisionImpactScopeItem {
  readonly record: EpisodeAdoptionRecord;
  readonly currentRevision: BibleEntryRevision | null;
  readonly isAlreadyOnTarget: boolean;
  readonly protectedByPin: boolean;
  readonly defaultSelected: boolean;
  readonly relatedScenes: readonly ImpactedSceneSummary[];
  readonly relatedCuts: readonly ImpactedCutSummary[];
  readonly cutOverrideCount: number;
  readonly willPreserveCutOverrides: boolean;
}

export interface RevisionImpactPreview {
  readonly entryId: string;
  readonly diff: BibleRevisionDiff;
  readonly impactedScopes: readonly RevisionImpactScopeItem[];
  readonly totalScopes: number;
  readonly pinnedScopeCount: number;
  readonly updatableScopeCount: number;
  readonly alreadyLatestCount: number;
  readonly totalCutExceptionsPreserved: number;
}

export interface BuildRevisionImpactPreviewOptions {
  readonly entryId: string;
  readonly fromVersionId: string;
  readonly toVersionId: string;
  readonly castingDoc?: ShotCastingDocument | null;
  readonly timelineCuts?: readonly TimelineCutDescriptor[];
  readonly activeProjectId?: string | null;
}

export interface ApplyRevisionOptions {
  readonly entryId: string;
  readonly targetVersionId: string;
  readonly selectedRecordIds: readonly string[];
  readonly reason?: string;
  readonly allowPinnedOverride?: boolean;
  readonly nowIso?: string;
}

export interface ApplyRevisionResult {
  readonly document: BibleVersionDocument;
  readonly targetRevision: BibleEntryRevision | null;
  readonly appliedRecordIds: readonly string[];
  readonly skippedPinnedRecordIds: readonly string[];
  readonly alreadyOnTargetRecordIds: readonly string[];
}

export interface RollbackScopeOptions {
  readonly entryId: string;
  readonly recordId: string;
  readonly targetVersionId?: string | null;
  readonly reason?: string;
  readonly allowPinnedOverride?: boolean;
  readonly nowIso?: string;
}

export interface RollbackScopeResult {
  readonly ok: boolean;
  readonly reasonCode:
    | "ok"
    | "record_not_found"
    | "pinned_protected"
    | "no_previous_version"
    | "target_revision_not_found"
    | "already_on_target";
  readonly messageJa: string;
  readonly document: BibleVersionDocument;
  readonly updatedRecord: EpisodeAdoptionRecord | null;
}

export interface RevisionDeleteCheck {
  readonly allowed: boolean;
  readonly reasonCode: "ok" | "referenced_by_scopes" | "last_remaining_revision" | "not_found";
  readonly messageJa: string;
  readonly referencingRecords: readonly EpisodeAdoptionRecord[];
}

export interface DeleteRevisionResult {
  readonly ok: boolean;
  readonly check: RevisionDeleteCheck;
  readonly document: BibleVersionDocument;
}

export interface ResolvedAdoptedEntry {
  readonly entry: WorldBibleEntry;
  readonly revision: BibleEntryRevision | null;
  readonly record: EpisodeAdoptionRecord | null;
  readonly isFallbackToLive: boolean;
}

let versionSequenceCounter = 0;

export function generateBibleVersionId(prefix: "rev" | "hist", nowMs = Date.now()): string {
  versionSequenceCounter += 1;
  const seq = versionSequenceCounter.toString(36).padStart(3, "0");
  const stamp = Math.max(0, Math.floor(nowMs)).toString(36);
  return `${prefix}_${stamp}_${seq}`;
}

export function makeAdoptionRecordId(
  entryId: string,
  scopeKind: AdoptionScopeKind,
  scopeId: string,
): string {
  return `${entryId.trim()}::${scopeKind}:${scopeId.trim()}`;
}

export function formatVersionLabel(versionNumber: number): string {
  return `v${Math.max(1, Math.floor(versionNumber))}`;
}

export function createEmptyBibleVersionDocument(): BibleVersionDocument {
  return {
    version: 1,
    revisionsByEntry: {},
    adoptions: [],
  };
}

export function cloneBibleEntryRevisionSnapshot(
  snapshot: BibleEntryRevisionSnapshot,
): BibleEntryRevisionSnapshot {
  return {
    kind: snapshot.kind,
    title: snapshot.title,
    disambiguationTag: snapshot.disambiguationTag,
    summary: snapshot.summary,
    rules: [...snapshot.rules],
    details: snapshot.details,
    linkedSamples: snapshot.linkedSamples.map(cloneLinkedSampleRef),
  };
}

export function cloneBibleEntryRevision(rev: BibleEntryRevision): BibleEntryRevision {
  return {
    ...rev,
    snapshot: cloneBibleEntryRevisionSnapshot(rev.snapshot),
  };
}

export function cloneEpisodeAdoptionRecord(record: EpisodeAdoptionRecord): EpisodeAdoptionRecord {
  return {
    ...record,
    adoptionHistory: record.adoptionHistory.map((item) => ({ ...item })),
  };
}

export function cloneBibleVersionDocument(doc: BibleVersionDocument): BibleVersionDocument {
  const revisionsByEntry: Record<string, BibleEntryRevision[]> = {};
  for (const [entryId, list] of Object.entries(doc.revisionsByEntry)) {
    revisionsByEntry[entryId] = list.map(cloneBibleEntryRevision);
  }
  return {
    version: 1,
    revisionsByEntry,
    adoptions: doc.adoptions.map(cloneEpisodeAdoptionRecord),
  };
}

export function snapshotFromBibleEntry(entry: WorldBibleEntry): BibleEntryRevisionSnapshot {
  return {
    kind: entry.kind,
    title: entry.title,
    disambiguationTag: entry.disambiguationTag,
    summary: entry.summary,
    rules: [...entry.rules],
    details: entry.details,
    linkedSamples: entry.linkedSamples.map(cloneLinkedSampleRef),
  };
}

export function getEntryRevisions(
  doc: BibleVersionDocument,
  entryId: string,
): BibleEntryRevision[] {
  const list = doc.revisionsByEntry[entryId] ?? [];
  return [...list].sort((a, b) => a.versionNumber - b.versionNumber);
}

export function getLatestEntryRevision(
  doc: BibleVersionDocument,
  entryId: string,
): BibleEntryRevision | null {
  const sorted = getEntryRevisions(doc, entryId);
  return sorted[sorted.length - 1] ?? null;
}

export function getEntryRevisionById(
  doc: BibleVersionDocument,
  entryId: string,
  versionId: string,
): BibleEntryRevision | null {
  const list = doc.revisionsByEntry[entryId] ?? [];
  return list.find((rev) => rev.versionId === versionId) ?? null;
}

export function getAdoptionsForEntry(
  doc: BibleVersionDocument,
  entryId: string,
): EpisodeAdoptionRecord[] {
  return doc.adoptions.filter((record) => record.entryId === entryId);
}

/**
 * 設定記事にまだ版履歴が無い場合のみ初版（v1）を作成する。
 * すでに版が存在する場合は一切変更しない。
 */
export function ensureBaselineRevision(
  doc: BibleVersionDocument,
  entry: WorldBibleEntry,
  options?: {
    readonly versionId?: string;
    readonly changeReason?: string;
    readonly authorLabel?: string;
    readonly nowIso?: string;
  },
): { readonly document: BibleVersionDocument; readonly revision: BibleEntryRevision } {
  const existing = getEntryRevisions(doc, entry.entryId);
  if (existing.length > 0) {
    return { document: doc, revision: existing[0] };
  }

  const nowIso = options?.nowIso ?? entry.createdAtIso ?? new Date().toISOString();
  const baseline: BibleEntryRevision = {
    versionId: options?.versionId?.trim() || generateBibleVersionId("rev"),
    entryId: entry.entryId,
    versionNumber: 1,
    label: "v1",
    createdAtIso: nowIso,
    changeReason: options?.changeReason?.trim() || "初版（ベースライン）",
    authorLabel: options?.authorLabel?.trim() || "制作責任者",
    snapshot: snapshotFromBibleEntry(entry),
  };

  return {
    document: {
      ...doc,
      revisionsByEntry: {
        ...doc.revisionsByEntry,
        [entry.entryId]: [baseline],
      },
    },
    revision: baseline,
  };
}

/**
 * 設定記事の新しい不変版（v2, v3...）を作成する。
 * 重要: 新版を作成するだけであり、各話・場面の採用記録（`adoptions`）は一切変更しない。
 */
export function createEntryRevision(
  doc: BibleVersionDocument,
  entry: WorldBibleEntry,
  input: CreateEntryRevisionInput,
): { readonly document: BibleVersionDocument; readonly revision: BibleEntryRevision } {
  const ensured = ensureBaselineRevision(doc, entry, {
    nowIso: entry.createdAtIso,
  });
  const baseDoc = ensured.document;
  const existing = getEntryRevisions(baseDoc, entry.entryId);
  const latest = existing[existing.length - 1];
  const nextNumber = (latest?.versionNumber ?? 0) + 1;
  const nowIso = input.nowIso ?? new Date().toISOString();

  const baseSnapshot = input.snapshot
    ? cloneBibleEntryRevisionSnapshot(input.snapshot)
    : snapshotFromBibleEntry(entry);

  const mergedSnapshot: BibleEntryRevisionSnapshot = input.snapshotPatch
    ? cloneBibleEntryRevisionSnapshot({
        kind: input.snapshotPatch.kind ?? baseSnapshot.kind,
        title: input.snapshotPatch.title ?? baseSnapshot.title,
        disambiguationTag: input.snapshotPatch.disambiguationTag ?? baseSnapshot.disambiguationTag,
        summary: input.snapshotPatch.summary ?? baseSnapshot.summary,
        rules: input.snapshotPatch.rules ?? baseSnapshot.rules,
        details: input.snapshotPatch.details ?? baseSnapshot.details,
        linkedSamples: input.snapshotPatch.linkedSamples ?? baseSnapshot.linkedSamples,
      })
    : baseSnapshot;

  const newRevision: BibleEntryRevision = {
    versionId: input.versionId?.trim() || generateBibleVersionId("rev"),
    entryId: entry.entryId,
    versionNumber: nextNumber,
    label: formatVersionLabel(nextNumber),
    createdAtIso: nowIso,
    changeReason: input.changeReason.trim() || `${formatVersionLabel(nextNumber)} 改訂`,
    authorLabel: input.authorLabel?.trim() || "制作責任者",
    snapshot: mergedSnapshot,
  };

  return {
    document: {
      ...baseDoc,
      revisionsByEntry: {
        ...baseDoc.revisionsByEntry,
        [entry.entryId]: [...existing, newRevision],
      },
    },
    revision: newRevision,
  };
}

/**
 * 作品・各話・場面・カットに対して設定記事の採用版を登録する。
 */
export function registerEpisodeAdoption(
  doc: BibleVersionDocument,
  input: RegisterAdoptionInput,
): { readonly document: BibleVersionDocument; readonly record: EpisodeAdoptionRecord | null } {
  const revision = getEntryRevisionById(doc, input.entryId, input.adoptedVersionId);
  if (!revision) {
    return { document: doc, record: null };
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const recordId = makeAdoptionRecordId(input.entryId, input.scopeKind, input.scopeId);
  const pinned = Boolean(input.pinned ?? input.approved ?? false);
  const approved = Boolean(input.approved ?? input.pinned ?? false);
  const statusLabel = input.statusLabel?.trim() || (pinned ? "承認済み・公開済" : "作業中");
  const adoptedReason =
    input.adoptedReason?.trim() ||
    (pinned ? `${revision.label} で承認・固定` : `${revision.label} を採用`);

  const existing = doc.adoptions.find((item) => item.recordId === recordId);

  if (existing) {
    const historyItem: AdoptionHistoryEntry = {
      id: generateBibleVersionId("hist"),
      timestampIso: nowIso,
      fromVersionId: existing.adoptedVersionId,
      fromVersionNumber: existing.adoptedVersionNumber,
      toVersionId: revision.versionId,
      toVersionNumber: revision.versionNumber,
      reason: adoptedReason,
      action:
        revision.versionId === existing.adoptedVersionId
          ? "pin_change"
          : revision.versionNumber >= existing.adoptedVersionNumber
            ? "upgrade"
            : "rollback",
    };

    const updated: EpisodeAdoptionRecord = {
      ...existing,
      projectId: input.projectId !== undefined ? input.projectId : existing.projectId,
      projectTitle: input.projectTitle?.trim() || existing.projectTitle,
      seriesId: input.seriesId !== undefined ? input.seriesId : existing.seriesId,
      episodeId: input.episodeId !== undefined ? input.episodeId : existing.episodeId,
      episodeNumber:
        input.episodeNumber !== undefined ? input.episodeNumber : existing.episodeNumber,
      scopeTitle: input.scopeTitle.trim() || existing.scopeTitle,
      statusLabel,
      adoptedVersionId: revision.versionId,
      adoptedVersionNumber: revision.versionNumber,
      previousVersionId:
        revision.versionId !== existing.adoptedVersionId
          ? existing.adoptedVersionId
          : existing.previousVersionId,
      previousVersionNumber:
        revision.versionId !== existing.adoptedVersionId
          ? existing.adoptedVersionNumber
          : existing.previousVersionNumber,
      pinned,
      approved,
      approvedAtIso: pinned ? (existing.approvedAtIso ?? nowIso) : null,
      adoptedAtIso: nowIso,
      adoptedReason,
      adoptionHistory: [...existing.adoptionHistory, historyItem],
    };

    return {
      document: {
        ...doc,
        adoptions: doc.adoptions.map((item) => (item.recordId === recordId ? updated : item)),
      },
      record: updated,
    };
  }

  const initialHistory: AdoptionHistoryEntry = {
    id: generateBibleVersionId("hist"),
    timestampIso: nowIso,
    fromVersionId: null,
    fromVersionNumber: null,
    toVersionId: revision.versionId,
    toVersionNumber: revision.versionNumber,
    reason: adoptedReason,
    action: "initial_adopt",
  };

  const created: EpisodeAdoptionRecord = {
    recordId,
    entryId: input.entryId,
    scopeKind: input.scopeKind,
    scopeId: input.scopeId.trim(),
    projectId: input.projectId ?? null,
    projectTitle: input.projectTitle?.trim() || input.scopeTitle.trim(),
    seriesId: input.seriesId ?? null,
    episodeId:
      input.episodeId !== undefined
        ? input.episodeId
        : input.scopeKind === "episode"
          ? input.scopeId.trim()
          : null,
    episodeNumber: input.episodeNumber ?? null,
    scopeTitle: input.scopeTitle.trim(),
    statusLabel,
    adoptedVersionId: revision.versionId,
    adoptedVersionNumber: revision.versionNumber,
    previousVersionId: null,
    previousVersionNumber: null,
    pinned,
    approved,
    approvedAtIso: pinned ? nowIso : null,
    adoptedAtIso: nowIso,
    adoptedReason,
    adoptionHistory: [initialHistory],
  };

  return {
    document: {
      ...doc,
      adoptions: [...doc.adoptions, created],
    },
    record: created,
  };
}

/**
 * 採用記録の承認済み固定（保護ロック）を切り替える。
 */
export function setAdoptionPinned(
  doc: BibleVersionDocument,
  recordId: string,
  pinned: boolean,
  reason?: string,
  nowIso = new Date().toISOString(),
): BibleVersionDocument {
  return {
    ...doc,
    adoptions: doc.adoptions.map((record) => {
      if (record.recordId !== recordId) return record;
      if (record.pinned === pinned && record.approved === pinned) return record;

      const note =
        reason?.trim() ||
        (pinned ? "承認済み・公開済として採用版を固定" : "承認済み固定を解除して改訂対象を許可");

      const nextStatusLabel = pinned
        ? record.statusLabel === "作業中"
          ? "承認済み・固定"
          : record.statusLabel
        : record.statusLabel.includes("承認")
          ? "作業中（固定解除）"
          : record.statusLabel;

      const historyItem: AdoptionHistoryEntry = {
        id: generateBibleVersionId("hist"),
        timestampIso: nowIso,
        fromVersionId: record.adoptedVersionId,
        fromVersionNumber: record.adoptedVersionNumber,
        toVersionId: record.adoptedVersionId,
        toVersionNumber: record.adoptedVersionNumber,
        reason: note,
        action: "pin_change",
      };

      return {
        ...record,
        pinned,
        approved: pinned,
        approvedAtIso: pinned ? nowIso : null,
        statusLabel: nextStatusLabel,
        adoptionHistory: [...record.adoptionHistory, historyItem],
      };
    }),
  };
}

/**
 * 2 つの版の差分（名称・区別メモ・要点・決まり・詳細・見本カード）を構造化比較する。
 */
export function compareBibleRevisions(
  fromRevision: BibleEntryRevision,
  toRevision: BibleEntryRevision,
): BibleRevisionDiff {
  const before = fromRevision.snapshot;
  const after = toRevision.snapshot;

  const titleDiff: TextFieldDiff = {
    changed: before.title !== after.title,
    before: before.title,
    after: after.title,
  };
  const disambiguationDiff: TextFieldDiff = {
    changed: before.disambiguationTag !== after.disambiguationTag,
    before: before.disambiguationTag,
    after: after.disambiguationTag,
  };
  const summaryDiff: TextFieldDiff = {
    changed: before.summary !== after.summary,
    before: before.summary,
    after: after.summary,
  };
  const detailsDiff: TextFieldDiff = {
    changed: before.details !== after.details,
    before: before.details,
    after: after.details,
  };

  const beforeRuleSet = new Set(before.rules);
  const afterRuleSet = new Set(after.rules);
  const addedRules = after.rules.filter((r) => !beforeRuleSet.has(r));
  const removedRules = before.rules.filter((r) => !afterRuleSet.has(r));
  const unchangedRules = after.rules.filter((r) => beforeRuleSet.has(r));
  const rulesDiff: RulesListDiff = {
    changed: addedRules.length > 0 || removedRules.length > 0,
    added: addedRules,
    removed: removedRules,
    unchanged: unchangedRules,
  };

  const beforeSamplesById = new Map(before.linkedSamples.map((ref) => [ref.assetId, ref]));
  const afterSamplesById = new Map(after.linkedSamples.map((ref) => [ref.assetId, ref]));

  const addedSamples: LinkedSampleRef[] = [];
  const removedSamples: LinkedSampleRef[] = [];
  const modifiedSamples: ChangedSampleRefDiff[] = [];
  const unchangedSamples: LinkedSampleRef[] = [];

  for (const afterRef of after.linkedSamples) {
    const prevRef = beforeSamplesById.get(afterRef.assetId);
    if (!prevRef) {
      addedSamples.push(afterRef);
      continue;
    }
    const changedFields: ("roleLabel" | "note" | "capturedTitle")[] = [];
    if (prevRef.roleLabel !== afterRef.roleLabel) changedFields.push("roleLabel");
    if (prevRef.note !== afterRef.note) changedFields.push("note");
    if (prevRef.capturedTitle !== afterRef.capturedTitle) changedFields.push("capturedTitle");
    if (changedFields.length > 0) {
      modifiedSamples.push({ before: prevRef, after: afterRef, changedFields });
    } else {
      unchangedSamples.push(afterRef);
    }
  }

  for (const prevRef of before.linkedSamples) {
    if (!afterSamplesById.has(prevRef.assetId)) {
      removedSamples.push(prevRef);
    }
  }

  const samplesDiff: LinkedSamplesDiff = {
    changed: addedSamples.length > 0 || removedSamples.length > 0 || modifiedSamples.length > 0,
    added: addedSamples,
    removed: removedSamples,
    modified: modifiedSamples,
    unchanged: unchangedSamples,
  };

  const changeSummaryItems: string[] = [];
  if (titleDiff.changed) changeSummaryItems.push("名称変更");
  if (disambiguationDiff.changed) changeSummaryItems.push("区別メモ変更");
  if (summaryDiff.changed) changeSummaryItems.push("要点変更");
  if (rulesDiff.changed) {
    const parts: string[] = [];
    if (rulesDiff.added.length > 0) parts.push(`+${rulesDiff.added.length}`);
    if (rulesDiff.removed.length > 0) parts.push(`-${rulesDiff.removed.length}`);
    changeSummaryItems.push(`決まり ${parts.join(" / ")}`);
  }
  if (detailsDiff.changed) changeSummaryItems.push("詳細説明変更");
  if (samplesDiff.changed) {
    const parts: string[] = [];
    if (samplesDiff.added.length > 0) parts.push(`追加 ${samplesDiff.added.length}`);
    if (samplesDiff.removed.length > 0) parts.push(`削除 ${samplesDiff.removed.length}`);
    if (samplesDiff.modified.length > 0) parts.push(`メモ更新 ${samplesDiff.modified.length}`);
    changeSummaryItems.push(`見本（${parts.join("・")}）`);
  }

  const hasAnyChange =
    titleDiff.changed ||
    disambiguationDiff.changed ||
    summaryDiff.changed ||
    detailsDiff.changed ||
    rulesDiff.changed ||
    samplesDiff.changed;

  return {
    entryId: toRevision.entryId,
    fromRevision,
    toRevision,
    titleDiff,
    disambiguationDiff,
    summaryDiff,
    detailsDiff,
    rulesDiff,
    samplesDiff,
    hasAnyChange,
    changeSummaryItems,
  };
}

function summarizeCutLayerOverrides(castingDoc: ShotCastingDocument, clipId: string): string[] {
  const layer = castingDoc.layers[makeCastingScopeKey("cut", clipId)];
  if (!layer) return [];

  const details: string[] = [];
  for (const member of Object.values(layer.castMembers)) {
    const subjectName = member.fallbackTitle || member.entryId;
    if (member.costumeOrColor.mode === "override") {
      details.push(
        `${subjectName}の衣装・色: ${member.costumeOrColor.value}${member.costumeOrColor.reason ? `（${member.costumeOrColor.reason}）` : ""}`,
      );
    } else if (member.costumeOrColor.mode === "exclude") {
      details.push(`${subjectName}の衣装・色: 意図的除外`);
    }
    if (member.ageOrVariant.mode === "override") {
      details.push(`${subjectName}の年齢・版: ${member.ageOrVariant.value}`);
    }
    if (member.props.mode === "override") {
      details.push(`${subjectName}の小物: ${member.props.value}`);
    } else if (member.props.mode === "exclude") {
      details.push(`${subjectName}の小物: 意図的除外`);
    }
    if (member.presence.mode === "exclude") {
      details.push(`${subjectName}: 登場を意図的除外`);
    }
  }

  const condLabels: readonly { key: keyof typeof layer.conditions; label: string }[] = [
    { key: "locationEntryId", label: "場所" },
    { key: "timeOfDay", label: "時間帯" },
    { key: "weather", label: "天候" },
    { key: "brandNote", label: "ブランド特記" },
  ];
  for (const { key, label } of condLabels) {
    const field = layer.conditions[key];
    if (field.mode === "override") {
      details.push(`${label}: ${field.value}`);
    } else if (field.mode === "exclude") {
      details.push(`${label}: 意図的除外`);
    }
  }

  return details;
}

function collectRelatedCastingForAdoption(
  record: EpisodeAdoptionRecord,
  castingDoc: ShotCastingDocument | null | undefined,
  timelineCuts: readonly TimelineCutDescriptor[],
  activeProjectId: string | null | undefined,
): {
  readonly relatedScenes: ImpactedSceneSummary[];
  readonly relatedCuts: ImpactedCutSummary[];
  readonly cutOverrideCount: number;
} {
  if (!castingDoc) {
    return { relatedScenes: [], relatedCuts: [], cutOverrideCount: 0 };
  }

  const matchedScenes = castingDoc.scenes.filter((scene) => {
    if (record.scopeKind === "scene") return scene.sceneId === record.scopeId;
    if (record.projectId) return scene.projectId === record.projectId;
    return false;
  });
  const sceneMap = new Map(matchedScenes.map((s) => [s.sceneId, s]));
  const allSceneMap = new Map(castingDoc.scenes.map((s) => [s.sceneId, s]));

  const cutDescriptors = new Map<string, { clipId: string; clipName: string }>();

  for (const manualCut of castingDoc.manualCuts) {
    const matchesProject = Boolean(record.projectId && manualCut.projectId === record.projectId);
    const matchesCutScope = record.scopeKind === "cut" && manualCut.clipId === record.scopeId;
    const mappedSceneId = castingDoc.clipToSceneMap[manualCut.clipId];
    const matchesSceneScope = record.scopeKind === "scene" && mappedSceneId === record.scopeId;
    if (matchesProject || matchesCutScope || matchesSceneScope) {
      cutDescriptors.set(manualCut.clipId, {
        clipId: manualCut.clipId,
        clipName: manualCut.name,
      });
    }
  }

  if (
    timelineCuts.length > 0 &&
    record.projectId &&
    activeProjectId &&
    record.projectId === activeProjectId
  ) {
    for (const cut of timelineCuts) {
      if (record.scopeKind === "cut" && cut.clipId !== record.scopeId) continue;
      if (
        record.scopeKind === "scene" &&
        castingDoc.clipToSceneMap[cut.clipId] !== record.scopeId
      ) {
        continue;
      }
      if (!cutDescriptors.has(cut.clipId)) {
        cutDescriptors.set(cut.clipId, {
          clipId: cut.clipId,
          clipName: cut.clipName,
        });
      }
    }
  }

  // Also include cuts assigned to any matched scene in clipToSceneMap
  for (const [clipId, sceneId] of Object.entries(castingDoc.clipToSceneMap)) {
    if (sceneMap.has(sceneId) && !cutDescriptors.has(clipId)) {
      cutDescriptors.set(clipId, {
        clipId,
        clipName: clipId,
      });
    }
  }

  const relatedCuts: ImpactedCutSummary[] = [];
  let cutOverrideCount = 0;

  for (const cut of cutDescriptors.values()) {
    const sceneId = castingDoc.clipToSceneMap[cut.clipId] ?? null;
    const sceneTitle = sceneId ? (allSceneMap.get(sceneId)?.title ?? null) : null;
    const overrideDetails = summarizeCutLayerOverrides(castingDoc, cut.clipId);
    const hasCutOverride = overrideDetails.length > 0;
    if (hasCutOverride) {
      cutOverrideCount += overrideDetails.length;
    }
    relatedCuts.push({
      clipId: cut.clipId,
      clipName: cut.clipName,
      sceneId,
      sceneTitle,
      hasCutOverride,
      cutOverrideDetails: overrideDetails,
    });
  }

  return {
    relatedScenes: matchedScenes.map((s) => ({ sceneId: s.sceneId, title: s.title })),
    relatedCuts,
    cutOverrideCount,
  };
}

/**
 * 更新前の「変更前後比較（説明・見本）」と「影響する作品・話・場面・カット・採用版一覧」を構築する。
 * クローズ条件 1 の中核計算。
 */
export function buildRevisionImpactPreview(
  doc: BibleVersionDocument,
  options: BuildRevisionImpactPreviewOptions,
): RevisionImpactPreview | null {
  const fromRev = getEntryRevisionById(doc, options.entryId, options.fromVersionId);
  const toRev = getEntryRevisionById(doc, options.entryId, options.toVersionId);
  if (!fromRev || !toRev) return null;

  const diff = compareBibleRevisions(fromRev, toRev);
  const entryAdoptions = getAdoptionsForEntry(doc, options.entryId);
  const timelineCuts = options.timelineCuts ?? [];

  let pinnedScopeCount = 0;
  let updatableScopeCount = 0;
  let alreadyLatestCount = 0;
  let totalCutExceptionsPreserved = 0;

  const impactedScopes: RevisionImpactScopeItem[] = entryAdoptions.map((record) => {
    const currentRevision = getEntryRevisionById(doc, options.entryId, record.adoptedVersionId);
    const isAlreadyOnTarget = record.adoptedVersionId === toRev.versionId;
    const protectedByPin = record.pinned || record.approved;
    const defaultSelected = !isAlreadyOnTarget && !protectedByPin;

    if (protectedByPin) pinnedScopeCount += 1;
    if (isAlreadyOnTarget) alreadyLatestCount += 1;
    if (defaultSelected) updatableScopeCount += 1;

    const castingImpact = collectRelatedCastingForAdoption(
      record,
      options.castingDoc,
      timelineCuts,
      options.activeProjectId,
    );
    totalCutExceptionsPreserved += castingImpact.cutOverrideCount;

    return {
      record,
      currentRevision,
      isAlreadyOnTarget,
      protectedByPin,
      defaultSelected,
      relatedScenes: castingImpact.relatedScenes,
      relatedCuts: castingImpact.relatedCuts,
      cutOverrideCount: castingImpact.cutOverrideCount,
      willPreserveCutOverrides: castingImpact.cutOverrideCount > 0,
    };
  });

  return {
    entryId: options.entryId,
    diff,
    impactedScopes,
    totalScopes: impactedScopes.length,
    pinnedScopeCount,
    updatableScopeCount,
    alreadyLatestCount,
    totalCutExceptionsPreserved,
  };
}

/**
 * 制作責任者が明示選択した作品・話・場面だけへ指定版（例: v2）を反映する。
 * - 承認済み固定（`pinned`）の対象は `allowPinnedOverride` が明示されない限り絶対に上書きしない。
 * - 選択されていない対象（例: 承認済み第1話）は旧版のまま 1 ミリも変えない。
 * - `#508` のカット固有例外データには一切触れないため、第2話のカット例外もそのまま保持される。
 */
export function applyRevisionToSelectedScopes(
  doc: BibleVersionDocument,
  options: ApplyRevisionOptions,
): ApplyRevisionResult {
  const targetRevision = getEntryRevisionById(doc, options.entryId, options.targetVersionId);
  if (!targetRevision) {
    return {
      document: doc,
      targetRevision: null,
      appliedRecordIds: [],
      skippedPinnedRecordIds: [],
      alreadyOnTargetRecordIds: [],
    };
  }

  const selectedSet = new Set(options.selectedRecordIds);
  const allowPinnedOverride = Boolean(options.allowPinnedOverride);
  const nowIso = options.nowIso ?? new Date().toISOString();
  const reasonText =
    options.reason?.trim() ||
    `${targetRevision.label} を選択反映（${targetRevision.changeReason}）`;

  const appliedRecordIds: string[] = [];
  const skippedPinnedRecordIds: string[] = [];
  const alreadyOnTargetRecordIds: string[] = [];

  const nextAdoptions = doc.adoptions.map((record) => {
    if (record.entryId !== options.entryId || !selectedSet.has(record.recordId)) {
      return record;
    }

    if (record.adoptedVersionId === targetRevision.versionId) {
      alreadyOnTargetRecordIds.push(record.recordId);
      return record;
    }

    if ((record.pinned || record.approved) && !allowPinnedOverride) {
      skippedPinnedRecordIds.push(record.recordId);
      return record;
    }

    appliedRecordIds.push(record.recordId);

    const historyItem: AdoptionHistoryEntry = {
      id: generateBibleVersionId("hist"),
      timestampIso: nowIso,
      fromVersionId: record.adoptedVersionId,
      fromVersionNumber: record.adoptedVersionNumber,
      toVersionId: targetRevision.versionId,
      toVersionNumber: targetRevision.versionNumber,
      reason: reasonText,
      action: targetRevision.versionNumber >= record.adoptedVersionNumber ? "upgrade" : "rollback",
    };

    return {
      ...record,
      adoptedVersionId: targetRevision.versionId,
      adoptedVersionNumber: targetRevision.versionNumber,
      previousVersionId: record.adoptedVersionId,
      previousVersionNumber: record.adoptedVersionNumber,
      adoptedAtIso: nowIso,
      adoptedReason: reasonText,
      adoptionHistory: [...record.adoptionHistory, historyItem],
    };
  });

  return {
    document: {
      ...doc,
      adoptions: nextAdoptions,
    },
    targetRevision,
    appliedRecordIds,
    skippedPinnedRecordIds,
    alreadyOnTargetRecordIds,
  };
}

/**
 * 選んだ話・場面だけを前の版（または指定した旧版）へ戻す。
 * クローズ条件 3 のロールバック操作。
 */
export function rollbackScopeToVersion(
  doc: BibleVersionDocument,
  options: RollbackScopeOptions,
): RollbackScopeResult {
  const targetRecord = doc.adoptions.find(
    (item) => item.entryId === options.entryId && item.recordId === options.recordId,
  );
  if (!targetRecord) {
    return {
      ok: false,
      reasonCode: "record_not_found",
      messageJa: "対象の作品・話の採用記録が見つかりません。",
      document: doc,
      updatedRecord: null,
    };
  }

  if ((targetRecord.pinned || targetRecord.approved) && !options.allowPinnedOverride) {
    return {
      ok: false,
      reasonCode: "pinned_protected",
      messageJa: `「${targetRecord.scopeTitle}」は承認済み固定のため戻せません。先に固定を解除してください。`,
      document: doc,
      updatedRecord: null,
    };
  }

  let resolvedTargetVersionId = options.targetVersionId?.trim() || targetRecord.previousVersionId;
  if (!resolvedTargetVersionId) {
    for (let i = targetRecord.adoptionHistory.length - 1; i >= 0; i -= 1) {
      const candidateId = targetRecord.adoptionHistory[i].fromVersionId;
      if (
        candidateId &&
        candidateId !== targetRecord.adoptedVersionId &&
        getEntryRevisionById(doc, options.entryId, candidateId)
      ) {
        resolvedTargetVersionId = candidateId;
        break;
      }
    }
  }

  if (!resolvedTargetVersionId) {
    return {
      ok: false,
      reasonCode: "no_previous_version",
      messageJa: `「${targetRecord.scopeTitle}」に戻せる前の版がありません。`,
      document: doc,
      updatedRecord: null,
    };
  }

  if (resolvedTargetVersionId === targetRecord.adoptedVersionId) {
    return {
      ok: false,
      reasonCode: "already_on_target",
      messageJa: `「${targetRecord.scopeTitle}」はすでに指定の版を採用しています。`,
      document: doc,
      updatedRecord: targetRecord,
    };
  }

  const targetRevision = getEntryRevisionById(doc, options.entryId, resolvedTargetVersionId);
  if (!targetRevision) {
    return {
      ok: false,
      reasonCode: "target_revision_not_found",
      messageJa: "戻し先の版スナップショットが見つかりません。",
      document: doc,
      updatedRecord: null,
    };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const reasonText =
    options.reason?.trim() ||
    `${formatVersionLabel(targetRecord.adoptedVersionNumber)} から ${targetRevision.label} へロールバック`;

  const historyItem: AdoptionHistoryEntry = {
    id: generateBibleVersionId("hist"),
    timestampIso: nowIso,
    fromVersionId: targetRecord.adoptedVersionId,
    fromVersionNumber: targetRecord.adoptedVersionNumber,
    toVersionId: targetRevision.versionId,
    toVersionNumber: targetRevision.versionNumber,
    reason: reasonText,
    action: "rollback",
  };

  const updatedRecord: EpisodeAdoptionRecord = {
    ...targetRecord,
    adoptedVersionId: targetRevision.versionId,
    adoptedVersionNumber: targetRevision.versionNumber,
    previousVersionId: targetRecord.adoptedVersionId,
    previousVersionNumber: targetRecord.adoptedVersionNumber,
    adoptedAtIso: nowIso,
    adoptedReason: reasonText,
    adoptionHistory: [...targetRecord.adoptionHistory, historyItem],
  };

  return {
    ok: true,
    reasonCode: "ok",
    messageJa: `「${targetRecord.scopeTitle}」だけを ${targetRevision.label} へ戻しました。`,
    document: {
      ...doc,
      adoptions: doc.adoptions.map((item) =>
        item.recordId === updatedRecord.recordId ? updatedRecord : item,
      ),
    },
    updatedRecord,
  };
}

/**
 * 指定された版を削除できるかを厳格に判定する。
 * どの作品・話・場面・カットからでも採用参照されている版は絶対に削除を許可しない。
 */
export function canDeleteRevision(
  doc: BibleVersionDocument,
  entryId: string,
  versionId: string,
): RevisionDeleteCheck {
  const revisions = getEntryRevisions(doc, entryId);
  const target = revisions.find((rev) => rev.versionId === versionId);
  if (!target) {
    return {
      allowed: false,
      reasonCode: "not_found",
      messageJa: "指定された版が見つかりません。",
      referencingRecords: [],
    };
  }

  const referencingRecords = doc.adoptions.filter(
    (record) => record.entryId === entryId && record.adoptedVersionId === versionId,
  );
  if (referencingRecords.length > 0) {
    const scopeNames = referencingRecords.map((r) => `「${r.scopeTitle}」`).join("・");
    return {
      allowed: false,
      reasonCode: "referenced_by_scopes",
      messageJa: `${target.label} は ${scopeNames}（計 ${referencingRecords.length} 件）で採用参照中のため削除できません。参照中の版は保護されています。`,
      referencingRecords,
    };
  }

  if (revisions.length <= 1) {
    return {
      allowed: false,
      reasonCode: "last_remaining_revision",
      messageJa: `${target.label} はこの設定に残る唯一の基準版のため削除できません。`,
      referencingRecords: [],
    };
  }

  return {
    allowed: true,
    reasonCode: "ok",
    messageJa: `${target.label} はどの話・場面からも参照されていないため削除できます。`,
    referencingRecords: [],
  };
}

/**
 * 参照中版の削除禁止ガード付きで版を削除する。
 */
export function deleteRevisionGuarded(
  doc: BibleVersionDocument,
  entryId: string,
  versionId: string,
): DeleteRevisionResult {
  const check = canDeleteRevision(doc, entryId, versionId);
  if (!check.allowed) {
    return {
      ok: false,
      check,
      document: doc,
    };
  }

  const remainingRevisions = getEntryRevisions(doc, entryId).filter(
    (rev) => rev.versionId !== versionId,
  );
  const remainingIds = new Set(remainingRevisions.map((r) => r.versionId));

  // Clear stale previousVersionId pointers if they pointed to the deleted unreferenced revision
  const nextAdoptions = doc.adoptions.map((record) => {
    if (record.entryId !== entryId || record.previousVersionId !== versionId) {
      return record;
    }
    let fallbackPrev: BibleEntryRevision | null = null;
    for (let i = record.adoptionHistory.length - 1; i >= 0; i -= 1) {
      const candidateId = record.adoptionHistory[i].fromVersionId;
      if (candidateId && candidateId !== record.adoptedVersionId && remainingIds.has(candidateId)) {
        fallbackPrev = remainingRevisions.find((r) => r.versionId === candidateId) ?? null;
        if (fallbackPrev) break;
      }
    }
    return {
      ...record,
      previousVersionId: fallbackPrev?.versionId ?? null,
      previousVersionNumber: fallbackPrev?.versionNumber ?? null,
    };
  });

  return {
    ok: true,
    check,
    document: {
      ...doc,
      revisionsByEntry: {
        ...doc.revisionsByEntry,
        [entryId]: remainingRevisions,
      },
      adoptions: nextAdoptions,
    },
  };
}

/**
 * 指定された作品・話・場面における設定記事の「実際に採用されている版の内容」を解決する。
 * 承認済み第1話（v1採用）は、v2作成後や第2話v2反映後も常に v1 のスナップショットを返す。
 */
export function resolveAdoptedEntrySnapshot(
  doc: BibleVersionDocument,
  entry: WorldBibleEntry,
  scopeKind: AdoptionScopeKind,
  scopeId: string,
): ResolvedAdoptedEntry {
  const recordId = makeAdoptionRecordId(entry.entryId, scopeKind, scopeId);
  const record = doc.adoptions.find((item) => item.recordId === recordId) ?? null;
  if (!record) {
    return {
      entry,
      revision: getLatestEntryRevision(doc, entry.entryId),
      record: null,
      isFallbackToLive: true,
    };
  }

  const revision = getEntryRevisionById(doc, entry.entryId, record.adoptedVersionId);
  if (!revision) {
    return {
      entry,
      revision: null,
      record,
      isFallbackToLive: true,
    };
  }

  const snap = cloneBibleEntryRevisionSnapshot(revision.snapshot);
  const resolvedEntry: WorldBibleEntry = {
    ...entry,
    kind: snap.kind,
    title: snap.title,
    disambiguationTag: snap.disambiguationTag,
    summary: snap.summary,
    rules: [...snap.rules],
    details: snap.details,
    linkedSamples: snap.linkedSamples.map(cloneLinkedSampleRef),
    updatedAtIso: revision.createdAtIso,
  };

  return {
    entry: resolvedEntry,
    revision,
    record,
    isFallbackToLive: false,
  };
}

/**
 * 版管理データ全体を安全に正規化・復元する（localStorage 再読込時）。
 */
export function normalizeBibleVersionDocument(raw: unknown): BibleVersionDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<BibleVersionDocument>;

  const revisionsByEntry: Record<string, BibleEntryRevision[]> = {};
  if (candidate.revisionsByEntry && typeof candidate.revisionsByEntry === "object") {
    for (const [entryId, rawList] of Object.entries(candidate.revisionsByEntry)) {
      if (!entryId.trim() || !Array.isArray(rawList)) continue;
      const seenVersionIds = new Set<string>();
      const validList: BibleEntryRevision[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const rev = item as Partial<BibleEntryRevision>;
        const versionId = typeof rev.versionId === "string" ? rev.versionId.trim() : "";
        if (!versionId || seenVersionIds.has(versionId)) continue;
        seenVersionIds.add(versionId);
        const snap = rev.snapshot as Partial<BibleEntryRevisionSnapshot> | undefined;
        if (!snap || typeof snap !== "object") continue;
        const versionNumber =
          typeof rev.versionNumber === "number" && Number.isFinite(rev.versionNumber)
            ? Math.max(1, Math.floor(rev.versionNumber))
            : validList.length + 1;
        const linkedSamples: LinkedSampleRef[] = Array.isArray(snap.linkedSamples)
          ? snap.linkedSamples
              .filter((r): r is LinkedSampleRef => Boolean(r && typeof r === "object"))
              .map((r) => ({
                assetId: typeof r.assetId === "string" ? r.assetId.trim() : "",
                roleLabel: typeof r.roleLabel === "string" ? r.roleLabel : "見本",
                capturedTitle: typeof r.capturedTitle === "string" ? r.capturedTitle : "",
                capturedKind: typeof r.capturedKind === "string" ? r.capturedKind : "image",
                note: typeof r.note === "string" ? r.note : "",
                linkedAtIso:
                  typeof r.linkedAtIso === "string" ? r.linkedAtIso : new Date().toISOString(),
              }))
              .filter((r) => r.assetId.length > 0)
          : [];

        validList.push({
          versionId,
          entryId:
            typeof rev.entryId === "string" && rev.entryId.trim() ? rev.entryId.trim() : entryId,
          versionNumber,
          label:
            typeof rev.label === "string" && rev.label.trim()
              ? rev.label.trim()
              : formatVersionLabel(versionNumber),
          createdAtIso:
            typeof rev.createdAtIso === "string" ? rev.createdAtIso : new Date().toISOString(),
          changeReason: typeof rev.changeReason === "string" ? rev.changeReason : "",
          authorLabel: typeof rev.authorLabel === "string" ? rev.authorLabel : "制作責任者",
          snapshot: {
            kind: (typeof snap.kind === "string" ? snap.kind : "custom") as WorldBibleEntryKind,
            title: typeof snap.title === "string" ? snap.title : "名称未設定",
            disambiguationTag:
              typeof snap.disambiguationTag === "string" ? snap.disambiguationTag : "",
            summary: typeof snap.summary === "string" ? snap.summary : "",
            rules: Array.isArray(snap.rules)
              ? snap.rules.filter((r): r is string => typeof r === "string")
              : [],
            details: typeof snap.details === "string" ? snap.details : "",
            linkedSamples,
          },
        });
      }
      if (validList.length > 0) {
        revisionsByEntry[entryId] = validList.sort((a, b) => a.versionNumber - b.versionNumber);
      }
    }
  }

  const adoptions: EpisodeAdoptionRecord[] = [];
  const seenRecordIds = new Set<string>();
  if (Array.isArray(candidate.adoptions)) {
    for (const item of candidate.adoptions) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<EpisodeAdoptionRecord>;
      const entryId = typeof rec.entryId === "string" ? rec.entryId.trim() : "";
      const scopeId = typeof rec.scopeId === "string" ? rec.scopeId.trim() : "";
      const scopeKind: AdoptionScopeKind =
        rec.scopeKind === "project" ||
        rec.scopeKind === "episode" ||
        rec.scopeKind === "scene" ||
        rec.scopeKind === "cut"
          ? rec.scopeKind
          : "episode";
      if (!entryId || !scopeId) continue;
      const recordId =
        typeof rec.recordId === "string" && rec.recordId.trim()
          ? rec.recordId.trim()
          : makeAdoptionRecordId(entryId, scopeKind, scopeId);
      if (seenRecordIds.has(recordId)) continue;
      seenRecordIds.add(recordId);

      const adoptedVersionId =
        typeof rec.adoptedVersionId === "string" ? rec.adoptedVersionId.trim() : "";
      if (!adoptedVersionId) continue;

      const history: AdoptionHistoryEntry[] = Array.isArray(rec.adoptionHistory)
        ? rec.adoptionHistory
            .filter((h): h is AdoptionHistoryEntry => Boolean(h && typeof h === "object"))
            .map((h) => ({
              id: typeof h.id === "string" && h.id ? h.id : generateBibleVersionId("hist"),
              timestampIso:
                typeof h.timestampIso === "string" ? h.timestampIso : new Date().toISOString(),
              fromVersionId: typeof h.fromVersionId === "string" ? h.fromVersionId : null,
              fromVersionNumber:
                typeof h.fromVersionNumber === "number" ? h.fromVersionNumber : null,
              toVersionId: typeof h.toVersionId === "string" ? h.toVersionId : adoptedVersionId,
              toVersionNumber:
                typeof h.toVersionNumber === "number"
                  ? h.toVersionNumber
                  : typeof rec.adoptedVersionNumber === "number"
                    ? rec.adoptedVersionNumber
                    : 1,
              reason: typeof h.reason === "string" ? h.reason : "",
              action:
                h.action === "initial_adopt" ||
                h.action === "upgrade" ||
                h.action === "rollback" ||
                h.action === "pin_change"
                  ? h.action
                  : "initial_adopt",
            }))
        : [];

      const pinned = Boolean(rec.pinned);
      adoptions.push({
        recordId,
        entryId,
        scopeKind,
        scopeId,
        projectId: typeof rec.projectId === "string" ? rec.projectId : null,
        projectTitle: typeof rec.projectTitle === "string" ? rec.projectTitle : "",
        seriesId: typeof rec.seriesId === "string" ? rec.seriesId : null,
        episodeId: typeof rec.episodeId === "string" ? rec.episodeId : null,
        episodeNumber: typeof rec.episodeNumber === "number" ? rec.episodeNumber : null,
        scopeTitle: typeof rec.scopeTitle === "string" ? rec.scopeTitle : scopeId,
        statusLabel:
          typeof rec.statusLabel === "string"
            ? rec.statusLabel
            : pinned
              ? "承認済み・公開済"
              : "作業中",
        adoptedVersionId,
        adoptedVersionNumber:
          typeof rec.adoptedVersionNumber === "number" ? rec.adoptedVersionNumber : 1,
        previousVersionId: typeof rec.previousVersionId === "string" ? rec.previousVersionId : null,
        previousVersionNumber:
          typeof rec.previousVersionNumber === "number" ? rec.previousVersionNumber : null,
        pinned,
        approved: Boolean(rec.approved ?? pinned),
        approvedAtIso: typeof rec.approvedAtIso === "string" ? rec.approvedAtIso : null,
        adoptedAtIso:
          typeof rec.adoptedAtIso === "string" ? rec.adoptedAtIso : new Date().toISOString(),
        adoptedReason: typeof rec.adoptedReason === "string" ? rec.adoptedReason : "",
        adoptionHistory: history,
      });
    }
  }

  return {
    version: 1,
    revisionsByEntry,
    adoptions,
  };
}

export type BibleVersionPresetKind = "costume_revision" | "product_rename";

/**
 * 設定資料ワークスペースで「v1（第1話承認済み固定） vs v2（第2話のみ選択反映）」を
 * 即座に確認できる実戦プリセットを構築する。
 */
export function buildBibleVersionPreset(
  doc: BibleVersionDocument,
  entry: WorldBibleEntry,
  preset: BibleVersionPresetKind,
  context: WorldBibleContext,
): {
  readonly document: BibleVersionDocument;
  readonly v1: BibleEntryRevision;
  readonly v2: BibleEntryRevision;
  readonly ep1RecordId: string;
  readonly ep2RecordId: string;
} {
  const nowBase = "2026-12-20T10:00:00.000Z";
  const nowRev2 = "2026-12-22T14:30:00.000Z";
  const seriesId = context.seriesId ?? "series_demo_main";
  const project1Id = context.projectId ? `${context.projectId}_ep1` : "proj_ep01_approved";
  const project2Id = context.projectId || "proj_ep02_wip";

  let next = cloneBibleVersionDocument(doc);
  // Ensure clean v1 from current entry
  const ensured = ensureBaselineRevision(next, entry, {
    changeReason:
      preset === "costume_revision"
        ? "初版：第1話 公開・承認済みの標準衣装仕様"
        : "初版：第1弾CM 承認済みの製品正式名称・標準見本",
    authorLabel: "制作責任者",
    nowIso: nowBase,
  });
  next = ensured.document;
  const v1 = ensured.revision;

  const existingRevs = getEntryRevisions(next, entry.entryId);
  let v2: BibleEntryRevision;
  if (existingRevs.length >= 2) {
    v2 = existingRevs[existingRevs.length - 1];
  } else if (preset === "costume_revision") {
    const created = createEntryRevision(next, entry, {
      changeReason: "第2話以降の夏期設定に合わせて衣装の要点と見本画像を改訂",
      authorLabel: "制作責任者",
      nowIso: nowRev2,
      snapshotPatch: {
        disambiguationTag: "第2話以降・夏期改訂版",
        summary: `${v1.snapshot.summary ? `${v1.snapshot.summary} ` : ""}第2話からは薄手リネンジャケット＋白インナーへ切替（袖まくり基準を追加）。`,
        rules: [
          ...v1.snapshot.rules,
          "第2話以降は薄手リネンジャケットを基本とし、襟元に銀ピンを必ず残す",
        ],
        details: `${v1.snapshot.details ? `${v1.snapshot.details}\n` : ""}【v2 改訂メモ】第1話の公開済みカットには適用せず、第2話以降のみ選択反映する。`,
        linkedSamples: [
          ...v1.snapshot.linkedSamples,
          {
            assetId: "lib_neon_city_03",
            roleLabel: "第2話 改訂衣装ライティング見本",
            capturedTitle: "ネオン都市背景 (PNG)",
            capturedKind: "image",
            note: "v2で追加された夏期生地の色味基準",
            linkedAtIso: nowRev2,
          },
        ],
      },
    });
    next = created.document;
    v2 = created.revision;
  } else {
    const created = createEntryRevision(next, entry, {
      changeReason: "第2弾CMより正式商品名とブランド見本を刷新（第1弾CMは旧表記を保全）",
      authorLabel: "制作責任者",
      nowIso: nowRev2,
      snapshotPatch: {
        title: `${v1.snapshot.title} Pro Mk-II`,
        disambiguationTag: "2027春・正式名称改訂版",
        summary:
          "第2弾CM主役機。正式名称へ「Pro Mk-II」を追記し、筐体エッジの面取りハイライトと新ロゴ余白規定を適用。",
        rules: [
          ...v1.snapshot.rules.slice(0, Math.max(0, v1.snapshot.rules.length - 1)),
          "テロップ・パッケージ表記は必ず「Pro Mk-II」まで省略せず記載する",
          "右端LEDは暖色アンバーまたはシャンパンゴールドのみ許可",
        ],
        details:
          "第1弾CM（承認・公開済）は旧製品名のまま保全し、第2弾CMのみ新版へ切り替える。第2弾の限定カラーカット例外は維持する。",
        linkedSamples: [
          ...v1.snapshot.linkedSamples.slice(0, 1),
          {
            assetId: "lib_desk_lamp_02",
            roleLabel: "v2 新質感・暖色ハイライト見本",
            capturedTitle: "スタジオ卓上ランプ (GLTF)",
            capturedKind: "model3d",
            note: "v2で差し替えた真鍮・アンバー反射基準",
            linkedAtIso: nowRev2,
          },
        ],
      },
    });
    next = created.document;
    v2 = created.revision;
  }

  const ep1 = registerEpisodeAdoption(next, {
    entryId: entry.entryId,
    scopeKind: "episode",
    scopeId: "ep_01_approved",
    projectId: project1Id,
    projectTitle:
      preset === "costume_revision" ? "第1話 雨の記憶（公開済）" : "第1弾CM 本編（公開済）",
    seriesId,
    episodeId: "ep_01_approved",
    episodeNumber: 1,
    scopeTitle: preset === "costume_revision" ? "第1話 雨の記憶" : "第1弾CM 公開版",
    statusLabel: "承認済み・公開済",
    adoptedVersionId: v1.versionId,
    pinned: true,
    approved: true,
    adoptedReason: "最終承認・納品済みのため v1 で固定保護",
    nowIso: nowBase,
  });
  next = ep1.document;

  const ep2 = registerEpisodeAdoption(next, {
    entryId: entry.entryId,
    scopeKind: "episode",
    scopeId: "ep_02_wip",
    projectId: project2Id,
    projectTitle:
      preset === "costume_revision" ? "第2話 夏の足音（制作中）" : "第2弾CM 制作版（制作中）",
    seriesId,
    episodeId: "ep_02_wip",
    episodeNumber: 2,
    scopeTitle: preset === "costume_revision" ? "第2話 夏の足音" : "第2弾CM 制作版",
    statusLabel: "作業中",
    adoptedVersionId: v1.versionId,
    pinned: false,
    approved: false,
    adoptedReason: "第1話と同じ基準版 v1 から制作開始（改訂反映待ち）",
    nowIso: nowBase,
  });
  next = ep2.document;

  return {
    document: next,
    v1,
    v2,
    ep1RecordId:
      ep1.record?.recordId ?? makeAdoptionRecordId(entry.entryId, "episode", "ep_01_approved"),
    ep2RecordId:
      ep2.record?.recordId ?? makeAdoptionRecordId(entry.entryId, "episode", "ep_02_wip"),
  };
}

export function formatCastingLevelBadgeLabel(level: keyof typeof CASTING_SCOPE_META): string {
  return CASTING_SCOPE_META[level].shortLabelJa;
}
