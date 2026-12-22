import {
  type BibleVersionDocument,
  formatVersionLabel,
  getAdoptionsForEntry,
  getEntryRevisions,
} from "./bibleVersionEngine";
import {
  CASTING_SCOPE_META,
  resolveShotCastingContext,
  type ShotCastingDocument,
  type TimelineCutDescriptor,
} from "./shotCastingEngine";
import {
  getScopedStoryEvents,
  type ResolvedCutStoryTimeline,
  resolveCutStoryTimeline,
  resolveStoryTimelineScopeKey,
  STORY_POINT_PHASE_META,
  type StoryPointPhase,
  type StoryTimelineDocument,
  type StoryTimelineEvent,
} from "./storyTimelineEngine";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

export type ConsistencyFindingCategory =
  | "premature_knowledge"
  | "speech_tone_mismatch"
  | "costume_mismatch"
  | "season_mismatch"
  | "missing_setting";

export const CONSISTENCY_CATEGORY_ORDER: readonly ConsistencyFindingCategory[] = [
  "premature_knowledge",
  "speech_tone_mismatch",
  "costume_mismatch",
  "season_mismatch",
  "missing_setting",
];

export interface ConsistencyCategoryMeta {
  readonly category: ConsistencyFindingCategory;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly badgeClass: string;
}

export const CONSISTENCY_CATEGORY_META: Record<
  ConsistencyFindingCategory,
  ConsistencyCategoryMeta
> = {
  premature_knowledge: {
    category: "premature_knowledge",
    labelJa: "出会う前の知識",
    shortLabelJa: "知識",
    badgeClass:
      "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
  },
  speech_tone_mismatch: {
    category: "speech_tone_mismatch",
    labelJa: "口調の不一致",
    shortLabelJa: "口調",
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
  costume_mismatch: {
    category: "costume_mismatch",
    labelJa: "衣装の不一致",
    shortLabelJa: "衣装",
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  season_mismatch: {
    category: "season_mismatch",
    labelJa: "季節の不一致",
    shortLabelJa: "季節",
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
  },
  missing_setting: {
    category: "missing_setting",
    labelJa: "設定不足（保留）",
    shortLabelJa: "設定不足",
    badgeClass:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
  },
};

export type ConsistencyFindingKind = "contradiction_suspect" | "missing_setting";

export type ConsistencyDisposition =
  "open" | "intentional_exception" | "deferred" | "acknowledged_for_manual_fix";

export type ConsistencyExceptionSource = "none" | "shot_casting_508" | "director_rule";

export type BenchmarkLicenseStatus = "licensed" | "restricted" | "unlicensed";

export const BENCHMARK_LICENSE_META: Record<
  BenchmarkLicenseStatus,
  {
    readonly status: BenchmarkLicenseStatus;
    readonly labelJa: string;
    readonly allowedForBenchmark: boolean;
    readonly badgeClass: string;
  }
> = {
  licensed: {
    status: "licensed",
    labelJa: "使用許可済み",
    allowedForBenchmark: true,
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
  restricted: {
    status: "restricted",
    labelJa: "社内限定（評価登録不可）",
    allowedForBenchmark: false,
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
  unlicensed: {
    status: "unlicensed",
    labelJa: "未許可（評価登録不可）",
    allowedForBenchmark: false,
    badgeClass:
      "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
  },
};

export type AdoptionVerdict = "adopt" | "conditional_adopt" | "reject";

export interface ConsistencyCutDraft {
  readonly draftId: string;
  readonly scopeKey: string;
  readonly clipId: string;
  readonly cutTitle: string;
  readonly sceneId: string | null;
  readonly sceneTitle: string | null;
  readonly speakerEntryId: string | null;
  readonly speakerFallbackName: string;
  readonly dialogueText: string;
  readonly actionNote: string;
  readonly depictedCostume: string;
  readonly depictedSeason: string;
  readonly visualNote: string;
}

export interface ConsistencyEvidenceChain {
  readonly cutId: string;
  readonly cutTitle: string;
  readonly sceneId: string | null;
  readonly sceneTitle: string | null;
  readonly entryId: string | null;
  readonly entryTitle: string | null;
  readonly versionId: string | null;
  readonly versionLabel: string | null;
  readonly versionPinned: boolean;
  readonly eventId: string | null;
  readonly eventTitle: string | null;
  readonly eventDateLabel: string | null;
  readonly phase: StoryPointPhase | null;
  readonly storyPointLabelJa: string | null;
  readonly factLabel: string | null;
  readonly quotedSourceJa: string;
  readonly ruleBasisJa: string;
  readonly traceable: boolean;
}

export interface ConsistencyFinding {
  readonly findingKey: string;
  readonly kind: ConsistencyFindingKind;
  readonly category: ConsistencyFindingCategory;
  readonly severity: "high" | "medium" | "info";
  readonly titleJa: string;
  readonly detailJa: string;
  readonly advisoryFixMemoJa: string;
  readonly evidence: ConsistencyEvidenceChain;
  readonly disposition: ConsistencyDisposition;
  readonly exceptionSource: ConsistencyExceptionSource;
  readonly exceptionReason: string;
  readonly decisionNote: string;
}

export interface IntentionalExceptionRule {
  readonly findingKey: string;
  readonly scopeKey: string;
  readonly cutTitle: string;
  readonly category: ConsistencyFindingCategory;
  readonly reason: string;
  readonly createdAtIso: string;
}

export interface FindingDecisionRecord {
  readonly findingKey: string;
  readonly scopeKey: string;
  readonly status: "deferred" | "acknowledged_for_manual_fix";
  readonly note: string;
  readonly updatedAtIso: string;
}

export interface ConsistencyBenchmarkSampleMeta {
  readonly sampleId: string;
  readonly title: string;
  readonly licenseStatus: BenchmarkLicenseStatus;
  readonly licenseNote: string;
  readonly expectedContradictionCount: number;
}

export interface EvaluationRunMetrics {
  readonly missedCount: number;
  readonly falsePositiveCount: number;
  readonly reviewMinutes: number;
  readonly fixMinutes: number;
  readonly totalMinutes: number;
}

export interface AssistedEvaluationMetrics extends EvaluationRunMetrics {
  readonly evidenceTraceableCount: number;
  readonly totalEvaluatedFindings: number;
}

export interface ConsistencyComparisonRecord {
  readonly recordId: string;
  readonly scopeKey: string;
  readonly sampleId: string;
  readonly sampleTitle: string;
  readonly licenseStatus: BenchmarkLicenseStatus;
  readonly licenseNote: string;
  readonly recordedAtIso: string;
  readonly manualBaseline: EvaluationRunMetrics;
  readonly assistedResult: AssistedEvaluationMetrics;
  readonly directorMemo: string;
}

export interface ConsistencyComparisonInput {
  readonly sampleId: string;
  readonly sampleTitle: string;
  readonly licenseStatus: BenchmarkLicenseStatus;
  readonly licenseNote: string;
  readonly manualMissedCount: number;
  readonly manualFalsePositiveCount: number;
  readonly manualReviewMinutes: number;
  readonly manualFixMinutes: number;
  readonly assistedMissedCount: number;
  readonly assistedFalsePositiveCount: number;
  readonly assistedReviewMinutes: number;
  readonly assistedFixMinutes: number;
  readonly assistedEvidenceTraceableCount: number;
  readonly assistedTotalEvaluatedFindings: number;
  readonly directorMemo?: string;
  readonly expectedSampleId?: string | null;
  readonly nowIso?: string;
}

export interface ConsistencyEvaluationReport {
  readonly sampleId: string | null;
  readonly sampleTitle: string;
  readonly eligibleRecordCount: number;
  readonly blockedRecordCount: number;
  readonly manualTotals: EvaluationRunMetrics;
  readonly assistedTotals: AssistedEvaluationMetrics;
  readonly missedDelta: number;
  readonly falsePositiveDelta: number;
  readonly totalMinutesSaved: number;
  readonly timeReductionPercent: number;
  readonly evidenceTraceablePercent: number;
  readonly verdict: AdoptionVerdict;
  readonly verdictLabelJa: string;
  readonly verdictReasonJa: string;
  readonly adoptionConditionsJa: readonly string[];
  readonly cautionNotesJa: readonly string[];
}

export interface SourceIntegritySnapshot {
  readonly combinedHash: string;
  readonly draftsHash: string;
  readonly entriesHash: string;
  readonly castingHash: string;
  readonly versionsHash: string;
  readonly timelineHash: string;
  readonly draftCount: number;
}

export interface SourceIntegrityComparison {
  readonly unchanged: boolean;
  readonly changedDomains: readonly string[];
  readonly summaryJa: string;
}

export interface StoryConsistencyDocument {
  readonly version: 1;
  readonly drafts: ConsistencyCutDraft[];
  readonly exceptionRules: IntentionalExceptionRule[];
  readonly decisions: FindingDecisionRecord[];
  readonly sampleMetaByScope: Record<string, ConsistencyBenchmarkSampleMeta>;
  readonly comparisonRecords: ConsistencyComparisonRecord[];
}

export interface UpsertConsistencyCutDraftInput {
  readonly draftId?: string;
  readonly scopeKey: string;
  readonly clipId: string;
  readonly cutTitle: string;
  readonly sceneId?: string | null;
  readonly sceneTitle?: string | null;
  readonly speakerEntryId?: string | null;
  readonly speakerFallbackName?: string;
  readonly dialogueText?: string;
  readonly actionNote?: string;
  readonly depictedCostume?: string;
  readonly depictedSeason?: string;
  readonly visualNote?: string;
}

export interface StoryConsistencyCheckInput {
  readonly document: StoryConsistencyDocument;
  readonly scopeKey: string;
  readonly context: WorldBibleContext;
  readonly visibleEntries: readonly WorldBibleEntry[];
  readonly castingDoc: ShotCastingDocument;
  readonly versionDoc: BibleVersionDocument;
  readonly timelineDoc: StoryTimelineDocument;
  readonly timelineCuts: readonly TimelineCutDescriptor[];
}

export interface StoryConsistencyCheckResult {
  readonly contradictionSuspects: readonly ConsistencyFinding[];
  readonly missingSettings: readonly ConsistencyFinding[];
  readonly excludedByException: readonly ConsistencyFinding[];
  readonly deferredFindings: readonly ConsistencyFinding[];
  readonly acknowledgedFindings: readonly ConsistencyFinding[];
  readonly allFindings: readonly ConsistencyFinding[];
  readonly blockedUntraceableCount: number;
  readonly evidenceTraceablePercent: number;
  readonly integritySnapshot: SourceIntegritySnapshot;
}

export function generateConsistencyId(prefix: "scd" | "scr"): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function resolveConsistencyScopeKey(context: WorldBibleContext): string {
  return resolveStoryTimelineScopeKey(context);
}

export function createEmptyStoryConsistencyDocument(): StoryConsistencyDocument {
  return {
    version: 1,
    drafts: [],
    exceptionRules: [],
    decisions: [],
    sampleMetaByScope: {},
    comparisonRecords: [],
  };
}

export function cloneStoryConsistencyDocument(
  doc: StoryConsistencyDocument,
): StoryConsistencyDocument {
  const sampleMetaByScope: Record<string, ConsistencyBenchmarkSampleMeta> = {};
  for (const [k, v] of Object.entries(doc.sampleMetaByScope)) {
    sampleMetaByScope[k] = { ...v };
  }
  return {
    version: 1,
    drafts: doc.drafts.map((d) => ({ ...d })),
    exceptionRules: doc.exceptionRules.map((r) => ({ ...r })),
    decisions: doc.decisions.map((d) => ({ ...d })),
    sampleMetaByScope,
    comparisonRecords: doc.comparisonRecords.map((r) => ({
      ...r,
      manualBaseline: { ...r.manualBaseline },
      assistedResult: { ...r.assistedResult },
    })),
  };
}

export function normalizeStoryConsistencyDocument(raw: unknown): StoryConsistencyDocument {
  if (!raw || typeof raw !== "object") return createEmptyStoryConsistencyDocument();
  const obj = raw as Record<string, unknown>;
  const drafts: ConsistencyCutDraft[] = Array.isArray(obj.drafts)
    ? obj.drafts
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
        .map((d) => ({
          draftId:
            typeof d.draftId === "string" && d.draftId ? d.draftId : generateConsistencyId("scd"),
          scopeKey: typeof d.scopeKey === "string" ? d.scopeKey : "project:default",
          clipId: typeof d.clipId === "string" ? d.clipId : "",
          cutTitle: typeof d.cutTitle === "string" ? d.cutTitle : "",
          sceneId: typeof d.sceneId === "string" ? d.sceneId : null,
          sceneTitle: typeof d.sceneTitle === "string" ? d.sceneTitle : null,
          speakerEntryId: typeof d.speakerEntryId === "string" ? d.speakerEntryId : null,
          speakerFallbackName:
            typeof d.speakerFallbackName === "string" ? d.speakerFallbackName : "",
          dialogueText: typeof d.dialogueText === "string" ? d.dialogueText : "",
          actionNote: typeof d.actionNote === "string" ? d.actionNote : "",
          depictedCostume: typeof d.depictedCostume === "string" ? d.depictedCostume : "",
          depictedSeason: typeof d.depictedSeason === "string" ? d.depictedSeason : "",
          visualNote: typeof d.visualNote === "string" ? d.visualNote : "",
        }))
        .filter((d) => d.clipId.length > 0)
    : [];

  const validCategories = new Set<string>(CONSISTENCY_CATEGORY_ORDER);
  const exceptionRules: IntentionalExceptionRule[] = Array.isArray(obj.exceptionRules)
    ? obj.exceptionRules
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((r) => ({
          findingKey: typeof r.findingKey === "string" ? r.findingKey : "",
          scopeKey: typeof r.scopeKey === "string" ? r.scopeKey : "project:default",
          cutTitle: typeof r.cutTitle === "string" ? r.cutTitle : "",
          category: (typeof r.category === "string" && validCategories.has(r.category)
            ? r.category
            : "costume_mismatch") as ConsistencyFindingCategory,
          reason: typeof r.reason === "string" ? r.reason : "",
          createdAtIso: typeof r.createdAtIso === "string" ? r.createdAtIso : "",
        }))
        .filter((r) => r.findingKey.length > 0)
    : [];

  const decisions: FindingDecisionRecord[] = Array.isArray(obj.decisions)
    ? obj.decisions
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
        .map((d) => ({
          findingKey: typeof d.findingKey === "string" ? d.findingKey : "",
          scopeKey: typeof d.scopeKey === "string" ? d.scopeKey : "project:default",
          status: (d.status === "acknowledged_for_manual_fix"
            ? "acknowledged_for_manual_fix"
            : "deferred") as "deferred" | "acknowledged_for_manual_fix",
          note: typeof d.note === "string" ? d.note : "",
          updatedAtIso: typeof d.updatedAtIso === "string" ? d.updatedAtIso : "",
        }))
        .filter((d) => d.findingKey.length > 0)
    : [];

  const sampleMetaByScope: Record<string, ConsistencyBenchmarkSampleMeta> = {};
  if (obj.sampleMetaByScope && typeof obj.sampleMetaByScope === "object") {
    for (const [k, v] of Object.entries(obj.sampleMetaByScope as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const meta = v as Record<string, unknown>;
      const status =
        meta.licenseStatus === "licensed" ||
        meta.licenseStatus === "restricted" ||
        meta.licenseStatus === "unlicensed"
          ? meta.licenseStatus
          : "unlicensed";
      sampleMetaByScope[k] = {
        sampleId: typeof meta.sampleId === "string" ? meta.sampleId : "",
        title: typeof meta.title === "string" ? meta.title : "",
        licenseStatus: status,
        licenseNote: typeof meta.licenseNote === "string" ? meta.licenseNote : "",
        expectedContradictionCount:
          typeof meta.expectedContradictionCount === "number"
            ? Math.max(0, Math.round(meta.expectedContradictionCount))
            : 0,
      };
    }
  }

  const comparisonRecords: ConsistencyComparisonRecord[] = Array.isArray(obj.comparisonRecords)
    ? obj.comparisonRecords
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((r) => {
          const mb = (r.manualBaseline ?? {}) as Record<string, unknown>;
          const ar = (r.assistedResult ?? {}) as Record<string, unknown>;
          const mRev = Math.max(0, Number(mb.reviewMinutes) || 0);
          const mFix = Math.max(0, Number(mb.fixMinutes) || 0);
          const aRev = Math.max(0, Number(ar.reviewMinutes) || 0);
          const aFix = Math.max(0, Number(ar.fixMinutes) || 0);
          const status: BenchmarkLicenseStatus =
            r.licenseStatus === "licensed" ||
            r.licenseStatus === "restricted" ||
            r.licenseStatus === "unlicensed"
              ? r.licenseStatus
              : "unlicensed";
          return {
            recordId:
              typeof r.recordId === "string" && r.recordId
                ? r.recordId
                : generateConsistencyId("scr"),
            scopeKey: typeof r.scopeKey === "string" ? r.scopeKey : "project:default",
            sampleId: typeof r.sampleId === "string" ? r.sampleId : "",
            sampleTitle: typeof r.sampleTitle === "string" ? r.sampleTitle : "",
            licenseStatus: status,
            licenseNote: typeof r.licenseNote === "string" ? r.licenseNote : "",
            recordedAtIso: typeof r.recordedAtIso === "string" ? r.recordedAtIso : "",
            manualBaseline: {
              missedCount: Math.max(0, Math.round(Number(mb.missedCount) || 0)),
              falsePositiveCount: Math.max(0, Math.round(Number(mb.falsePositiveCount) || 0)),
              reviewMinutes: mRev,
              fixMinutes: mFix,
              totalMinutes: Math.round((mRev + mFix) * 10) / 10,
            },
            assistedResult: {
              missedCount: Math.max(0, Math.round(Number(ar.missedCount) || 0)),
              falsePositiveCount: Math.max(0, Math.round(Number(ar.falsePositiveCount) || 0)),
              reviewMinutes: aRev,
              fixMinutes: aFix,
              totalMinutes: Math.round((aRev + aFix) * 10) / 10,
              evidenceTraceableCount: Math.max(
                0,
                Math.round(Number(ar.evidenceTraceableCount) || 0),
              ),
              totalEvaluatedFindings: Math.max(
                0,
                Math.round(Number(ar.totalEvaluatedFindings) || 0),
              ),
            },
            directorMemo: typeof r.directorMemo === "string" ? r.directorMemo : "",
          };
        })
        .filter((r) => r.sampleId.length > 0)
    : [];

  return {
    version: 1,
    drafts,
    exceptionRules,
    decisions,
    sampleMetaByScope,
    comparisonRecords,
  };
}

export function getScopedConsistencyDrafts(
  doc: StoryConsistencyDocument,
  scopeKey: string,
): ConsistencyCutDraft[] {
  return doc.drafts.filter((d) => d.scopeKey === scopeKey);
}

export function getScopedExceptionRules(
  doc: StoryConsistencyDocument,
  scopeKey: string,
): IntentionalExceptionRule[] {
  return doc.exceptionRules.filter((r) => r.scopeKey === scopeKey);
}

export function getScopedDecisions(
  doc: StoryConsistencyDocument,
  scopeKey: string,
): FindingDecisionRecord[] {
  return doc.decisions.filter((d) => d.scopeKey === scopeKey);
}

export function getScopedComparisonRecords(
  doc: StoryConsistencyDocument,
  scopeKey: string,
): ConsistencyComparisonRecord[] {
  return doc.comparisonRecords.filter((r) => r.scopeKey === scopeKey);
}

export function hasConsistencyConfigured(doc: StoryConsistencyDocument, scopeKey: string): boolean {
  return (
    doc.drafts.some((d) => d.scopeKey === scopeKey) ||
    doc.comparisonRecords.some((r) => r.scopeKey === scopeKey)
  );
}

export function upsertConsistencyCutDraft(
  doc: StoryConsistencyDocument,
  input: UpsertConsistencyCutDraftInput,
): { readonly document: StoryConsistencyDocument; readonly draft: ConsistencyCutDraft | null } {
  const clipId = input.clipId.trim();
  const cutTitle = input.cutTitle.trim();
  if (!clipId || !cutTitle) {
    return { document: doc, draft: null };
  }
  const next = cloneStoryConsistencyDocument(doc);
  const existingIdx = input.draftId
    ? next.drafts.findIndex((d) => d.draftId === input.draftId)
    : next.drafts.findIndex((d) => d.scopeKey === input.scopeKey && d.clipId === clipId);

  const prev = existingIdx >= 0 ? next.drafts[existingIdx] : null;
  const draft: ConsistencyCutDraft = {
    draftId: prev?.draftId ?? input.draftId ?? generateConsistencyId("scd"),
    scopeKey: input.scopeKey,
    clipId,
    cutTitle,
    sceneId: input.sceneId !== undefined ? input.sceneId : (prev?.sceneId ?? null),
    sceneTitle: input.sceneTitle !== undefined ? input.sceneTitle : (prev?.sceneTitle ?? null),
    speakerEntryId:
      input.speakerEntryId !== undefined ? input.speakerEntryId : (prev?.speakerEntryId ?? null),
    speakerFallbackName:
      input.speakerFallbackName !== undefined
        ? input.speakerFallbackName.trim()
        : (prev?.speakerFallbackName ?? ""),
    dialogueText:
      input.dialogueText !== undefined ? input.dialogueText.trim() : (prev?.dialogueText ?? ""),
    actionNote: input.actionNote !== undefined ? input.actionNote.trim() : (prev?.actionNote ?? ""),
    depictedCostume:
      input.depictedCostume !== undefined
        ? input.depictedCostume.trim()
        : (prev?.depictedCostume ?? ""),
    depictedSeason:
      input.depictedSeason !== undefined
        ? input.depictedSeason.trim()
        : (prev?.depictedSeason ?? ""),
    visualNote: input.visualNote !== undefined ? input.visualNote.trim() : (prev?.visualNote ?? ""),
  };

  if (existingIdx >= 0) {
    next.drafts[existingIdx] = draft;
  } else {
    next.drafts.push(draft);
  }
  return { document: next, draft };
}

export function removeConsistencyCutDraft(
  doc: StoryConsistencyDocument,
  draftId: string,
): StoryConsistencyDocument {
  const next = cloneStoryConsistencyDocument(doc);
  return {
    ...next,
    drafts: next.drafts.filter((d) => d.draftId !== draftId),
  };
}

export function setIntentionalExceptionRule(
  doc: StoryConsistencyDocument,
  input: {
    readonly scopeKey: string;
    readonly findingKey: string;
    readonly cutTitle: string;
    readonly category: ConsistencyFindingCategory;
    readonly reason: string;
    readonly nowIso?: string;
  },
): {
  readonly document: StoryConsistencyDocument;
  readonly ok: boolean;
  readonly errorJa?: string;
} {
  const reason = input.reason.trim();
  if (!reason) {
    return {
      document: doc,
      ok: false,
      errorJa: "意図的例外として除外するには理由を1文字以上入力してください",
    };
  }
  const next = cloneStoryConsistencyDocument(doc);
  const rule: IntentionalExceptionRule = {
    findingKey: input.findingKey,
    scopeKey: input.scopeKey,
    cutTitle: input.cutTitle,
    category: input.category,
    reason,
    createdAtIso: input.nowIso ?? new Date().toISOString(),
  };
  const idx = next.exceptionRules.findIndex(
    (r) => r.scopeKey === input.scopeKey && r.findingKey === input.findingKey,
  );
  if (idx >= 0) {
    next.exceptionRules[idx] = rule;
  } else {
    next.exceptionRules.push(rule);
  }
  // Remove any pending/acknowledged decision for the same findingKey
  return {
    document: {
      ...next,
      decisions: next.decisions.filter(
        (d) => !(d.scopeKey === input.scopeKey && d.findingKey === input.findingKey),
      ),
    },
    ok: true,
  };
}

export function removeIntentionalExceptionRule(
  doc: StoryConsistencyDocument,
  scopeKey: string,
  findingKey: string,
): StoryConsistencyDocument {
  const next = cloneStoryConsistencyDocument(doc);
  return {
    ...next,
    exceptionRules: next.exceptionRules.filter(
      (r) => !(r.scopeKey === scopeKey && r.findingKey === findingKey),
    ),
  };
}

export function setFindingDecision(
  doc: StoryConsistencyDocument,
  input: {
    readonly scopeKey: string;
    readonly findingKey: string;
    readonly status: "deferred" | "acknowledged_for_manual_fix";
    readonly note?: string;
    readonly nowIso?: string;
  },
): StoryConsistencyDocument {
  const next = cloneStoryConsistencyDocument(doc);
  const rec: FindingDecisionRecord = {
    findingKey: input.findingKey,
    scopeKey: input.scopeKey,
    status: input.status,
    note: (input.note ?? "").trim(),
    updatedAtIso: input.nowIso ?? new Date().toISOString(),
  };
  const idx = next.decisions.findIndex(
    (d) => d.scopeKey === input.scopeKey && d.findingKey === input.findingKey,
  );
  if (idx >= 0) {
    next.decisions[idx] = rec;
  } else {
    next.decisions.push(rec);
  }
  // If explicitly moved to deferred/acknowledged, clear director exception rule
  return {
    ...next,
    exceptionRules: next.exceptionRules.filter(
      (r) => !(r.scopeKey === input.scopeKey && r.findingKey === input.findingKey),
    ),
  };
}

export function clearFindingDecision(
  doc: StoryConsistencyDocument,
  scopeKey: string,
  findingKey: string,
): StoryConsistencyDocument {
  const next = cloneStoryConsistencyDocument(doc);
  return {
    ...next,
    decisions: next.decisions.filter(
      (d) => !(d.scopeKey === scopeKey && d.findingKey === findingKey),
    ),
  };
}

/**
 * 決定論的 FNV-1a 32-bit ハッシュ。
 * 検査・再確認・例外操作の前後で脚本・セリフ・設定・場面割り当て・固定版・年表が
 * 1 文字も自動改変されていないことを検証するために使用する。
 */
function fnv1aHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function computeSourceIntegritySnapshot(input: {
  readonly drafts: readonly ConsistencyCutDraft[];
  readonly visibleEntries: readonly WorldBibleEntry[];
  readonly castingDoc: ShotCastingDocument;
  readonly versionDoc: BibleVersionDocument;
  readonly timelineDoc: StoryTimelineDocument;
}): SourceIntegritySnapshot {
  const draftsHash = fnv1aHash(JSON.stringify(input.drafts));
  const entriesHash = fnv1aHash(JSON.stringify(input.visibleEntries));
  const castingHash = fnv1aHash(JSON.stringify(input.castingDoc));
  const versionsHash = fnv1aHash(JSON.stringify(input.versionDoc));
  const timelineHash = fnv1aHash(JSON.stringify(input.timelineDoc));
  const combinedHash = fnv1aHash(
    `${draftsHash}|${entriesHash}|${castingHash}|${versionsHash}|${timelineHash}`,
  );
  return {
    combinedHash,
    draftsHash,
    entriesHash,
    castingHash,
    versionsHash,
    timelineHash,
    draftCount: input.drafts.length,
  };
}

export function compareSourceIntegrity(
  before: SourceIntegritySnapshot,
  after: SourceIntegritySnapshot,
): SourceIntegrityComparison {
  const changedDomains: string[] = [];
  if (before.draftsHash !== after.draftsHash) changedDomains.push("カットのセリフ・描写");
  if (before.entriesHash !== after.entriesHash) changedDomains.push("設定資料記事");
  if (before.castingHash !== after.castingHash) changedDomains.push("場面割り当て・カット例外");
  if (before.versionsHash !== after.versionsHash) changedDomains.push("採用版・承認固定版");
  if (before.timelineHash !== after.timelineHash) changedDomains.push("作中時系列の年表");

  if (changedDomains.length === 0) {
    return {
      unchanged: true,
      changedDomains,
      summaryJa: "自動改変ゼロを確認済み（脚本・セリフ・描写・設定・固定版・年表すべて不変）",
    };
  }
  return {
    unchanged: false,
    changedDomains,
    summaryJa: `予期しない変更を検知しました: ${changedDomains.join("・")}`,
  };
}

/**
 * 根拠に戻れる指摘だけを評価対象とするゲート（Sudowrite Story Bible 級評価基準）。
 * 矛盾の疑いは「該当カット・根拠設定・採用版・作中時点」の4経路すべてが揃っている必要がある。
 */
export function isEvidenceTraceableForContradiction(evidence: ConsistencyEvidenceChain): boolean {
  return Boolean(
    evidence.cutId.trim() &&
      evidence.cutTitle.trim() &&
      evidence.entryId &&
      evidence.entryTitle &&
      evidence.versionLabel &&
      evidence.eventId &&
      evidence.eventTitle &&
      evidence.storyPointLabelJa &&
      evidence.quotedSourceJa.trim() &&
      evidence.ruleBasisJa.trim(),
  );
}

export function filterEvaluatableContradictions(candidates: readonly ConsistencyFinding[]): {
  readonly evaluatable: readonly ConsistencyFinding[];
  readonly blockedUntraceable: readonly ConsistencyFinding[];
} {
  const evaluatable: ConsistencyFinding[] = [];
  const blockedUntraceable: ConsistencyFinding[] = [];
  for (const item of candidates) {
    if (item.kind !== "contradiction_suspect") {
      continue;
    }
    if (item.evidence.traceable && isEvidenceTraceableForContradiction(item.evidence)) {
      evaluatable.push(item);
    } else {
      blockedUntraceable.push(item);
    }
  }
  return { evaluatable, blockedUntraceable };
}

type SeasonKind = "spring" | "summer" | "autumn" | "winter";

const SEASON_LABEL_JA: Record<SeasonKind, string> = {
  spring: "春",
  summer: "夏",
  autumn: "秋",
  winter: "冬",
};

function detectSeasonFromText(text: string): SeasonKind | null {
  const src = text.trim();
  if (!src) return null;
  if (/(真夏|夏服|半袖|入道雲|蝉|猛暑|盛夏|海水浴|7月|8月|6月|夏)/.test(src)) {
    return "summer";
  }
  if (/(真冬|冬服|雪|吹雪|白い息|ダウンコート|マフラー|厳冬|12月|1月|2月|冬)/.test(src)) {
    return "winter";
  }
  if (/(桜|新学期|菜の花|春服|3月|4月|5月|春)/.test(src)) {
    return "spring";
  }
  if (/(紅葉|落ち葉|秋風|彼岸|9月|10月|11月|秋)/.test(src)) {
    return "autumn";
  }
  return null;
}

interface ResolvedEntryVersionBasis {
  readonly entryId: string;
  readonly entryTitle: string;
  readonly versionId: string | null;
  readonly versionLabel: string;
  readonly pinned: boolean;
  readonly rulesText: string;
  readonly summaryText: string;
}

function resolveEntryVersionBasis(
  entry: WorldBibleEntry,
  versionDoc: BibleVersionDocument,
  context: WorldBibleContext,
): ResolvedEntryVersionBasis {
  const revisions = getEntryRevisions(versionDoc, entry.entryId);
  const adoptions = getAdoptionsForEntry(versionDoc, entry.entryId);

  const matchingAdoption =
    adoptions.find(
      (a) =>
        (context.episodeId && a.episodeId === context.episodeId) ||
        (context.projectId && a.projectId === context.projectId),
    ) ??
    adoptions.find((a) => a.pinned) ??
    adoptions[0] ??
    null;

  if (matchingAdoption) {
    const rev = revisions.find((r) => r.versionId === matchingAdoption.adoptedVersionId) ?? null;
    const baseLabel = rev ? rev.label : formatVersionLabel(matchingAdoption.adoptedVersionNumber);
    const pinSuffix = matchingAdoption.pinned ? "（承認済み・固定）" : "（採用版）";
    return {
      entryId: entry.entryId,
      entryTitle: rev?.snapshot.title ?? entry.title,
      versionId: rev?.versionId ?? matchingAdoption.adoptedVersionId,
      versionLabel: `${baseLabel}${pinSuffix}`,
      pinned: matchingAdoption.pinned,
      rulesText: (rev?.snapshot.rules ?? entry.rules).join(" / "),
      summaryText: `${rev?.snapshot.summary ?? entry.summary} ${rev?.snapshot.details ?? entry.details}`,
    };
  }

  const latest = revisions[revisions.length - 1] ?? null;
  if (latest) {
    return {
      entryId: entry.entryId,
      entryTitle: latest.snapshot.title,
      versionId: latest.versionId,
      versionLabel: `${latest.label}（最新保存版）`,
      pinned: false,
      rulesText: latest.snapshot.rules.join(" / "),
      summaryText: `${latest.snapshot.summary} ${latest.snapshot.details}`,
    };
  }

  return {
    entryId: entry.entryId,
    entryTitle: entry.title,
    versionId: null,
    versionLabel: "現行設定（初期版）",
    pinned: false,
    rulesText: entry.rules.join(" / "),
    summaryText: `${entry.summary} ${entry.details}`,
  };
}

function extractShortCharacterAliases(entryTitle: string): string[] {
  const trimmed = entryTitle.trim();
  if (!trimmed) return [];
  const parts = trimmed
    .split(/[\s　・/／（()）]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  const aliases = new Set<string>([trimmed]);
  const last = parts[parts.length - 1];
  if (last && last.length >= 2) {
    aliases.add(last);
  }
  return Array.from(aliases);
}

function extractKnowledgeKeywords(
  label: string,
  detail: string,
  relatedTitle: string | null,
): string[] {
  const keywords = new Set<string>();
  if (relatedTitle) {
    for (const alias of extractShortCharacterAliases(relatedTitle)) {
      keywords.add(alias);
    }
  }
  const combined = `${label} ${detail}`;
  const phrasePatterns = [
    /裏取引/g,
    /密輸航路/g,
    /帳簿/g,
    /偽造通行証/g,
    /自由船団/g,
    /正体/g,
    /密会/g,
    /離反/g,
    /黒幕/g,
    /隠し扉/g,
    /秘密基地/g,
  ];
  for (const pat of phrasePatterns) {
    const matches = combined.match(pat);
    if (matches) {
      for (const m of matches) keywords.add(m);
    }
  }
  // Extract quoted terms like 「...」
  for (const m of combined.matchAll(/「([^」]{2,18})」/g)) {
    const term = m[1]?.trim();
    if (term && !/(未面識|知らない)/.test(term)) {
      keywords.add(term);
    }
  }
  return Array.from(keywords);
}

const ROUGH_SPEECH_PATTERNS: readonly { readonly regex: RegExp; readonly sample: string }[] = [
  { regex: /俺/, sample: "一人称「俺」" },
  { regex: /てめえ|てめぇ/, sample: "「てめえ」" },
  { regex: /お前/, sample: "「お前」" },
  { regex: /任せな/, sample: "「任せな」" },
  { regex: /やるぜ|だぜ|いくぜ/, sample: "語尾「〜ぜ」" },
  { regex: /じゃねえ|じゃねぇ/, sample: "「じゃねえ」" },
  { regex: /だろ[うぅ]?[。！？\s$]/, sample: "語尾「〜だろ」" },
];

const POLITE_SPEECH_PATTERNS: readonly { readonly regex: RegExp; readonly sample: string }[] = [
  { regex: /ございます/, sample: "「ございます」" },
  { regex: /いたします/, sample: "「いたします」" },
  { regex: /恐れ入ります/, sample: "「恐れ入ります」" },
  { regex: /存じ上げます/, sample: "「存じ上げます」" },
];

function detectSpeechToneRule(
  rulesText: string,
  summaryText: string,
): { readonly expected: "polite" | "rough" | null; readonly matchedRuleExcerpt: string } {
  const combined = `${rulesText} ${summaryText}`;
  if (/(丁寧語|敬語|一人称は「私」|一人称「私」|乱暴な口調.*禁止|砕けた.*禁止)/.test(combined)) {
    return {
      expected: "polite",
      matchedRuleExcerpt: rulesText || summaryText.slice(0, 80),
    };
  }
  if (/(タメ口|敬語を使わない|敬語禁止|一人称は「俺」|一人称「俺」|砕けた口調)/.test(combined)) {
    return {
      expected: "rough",
      matchedRuleExcerpt: rulesText || summaryText.slice(0, 80),
    };
  }
  return { expected: null, matchedRuleExcerpt: "" };
}

function costumeLabelsMatch(depicted: string, expected: string): boolean {
  const a = depicted.trim();
  const b = expected.trim();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  // Compare core costume nouns
  const coreTerms = [
    "濃紺制服",
    "警備隊制服",
    "制服",
    "レインコート",
    "スーツ",
    "着物",
    "ドレス",
    "白衣",
    "作業着",
  ];
  for (const term of coreTerms) {
    if (a.includes(term) && b.includes(term)) return true;
  }
  return false;
}

function formatStoryPointJa(event: StoryTimelineEvent, phase: StoryPointPhase): string {
  const phaseLabel = STORY_POINT_PHASE_META[phase].shortLabelJa;
  const datePart = event.dateLabel ? `（${event.dateLabel}）` : "";
  return `${event.title}${datePart}・${phaseLabel}`;
}

export function runStoryConsistencyCheck(
  input: StoryConsistencyCheckInput,
): StoryConsistencyCheckResult {
  const {
    document: doc,
    scopeKey,
    context,
    visibleEntries,
    castingDoc,
    versionDoc,
    timelineDoc,
    timelineCuts,
  } = input;

  const scopedDrafts = getScopedConsistencyDrafts(doc, scopeKey);
  const scopedExceptionRules = getScopedExceptionRules(doc, scopeKey);
  const scopedDecisions = getScopedDecisions(doc, scopeKey);
  const scopedEvents = getScopedStoryEvents(timelineDoc, scopeKey);

  const exceptionRuleMap = new Map<string, IntentionalExceptionRule>();
  for (const rule of scopedExceptionRules) {
    exceptionRuleMap.set(rule.findingKey, rule);
  }
  const decisionMap = new Map<string, FindingDecisionRecord>();
  for (const dec of scopedDecisions) {
    decisionMap.set(dec.findingKey, dec);
  }

  const entryMap = new Map<string, WorldBibleEntry>();
  for (const entry of visibleEntries) {
    entryMap.set(entry.entryId, entry);
  }

  const cutMap = new Map<string, TimelineCutDescriptor>();
  for (const cut of timelineCuts) {
    cutMap.set(cut.clipId, cut);
  }

  const rawFindings: ConsistencyFinding[] = [];
  const excludedByException: ConsistencyFinding[] = [];
  let blockedUntraceableCount = 0;

  const pushFinding = (candidate: ConsistencyFinding) => {
    const dirRule = exceptionRuleMap.get(candidate.findingKey);
    if (dirRule) {
      excludedByException.push({
        ...candidate,
        disposition: "intentional_exception",
        exceptionSource: "director_rule",
        exceptionReason: dirRule.reason,
      });
      return;
    }

    if (candidate.kind === "contradiction_suspect") {
      if (
        !candidate.evidence.traceable ||
        !isEvidenceTraceableForContradiction(candidate.evidence)
      ) {
        blockedUntraceableCount += 1;
        return;
      }
    }

    const dec = decisionMap.get(candidate.findingKey);
    if (dec) {
      rawFindings.push({
        ...candidate,
        disposition: dec.status,
        decisionNote: dec.note,
      });
      return;
    }
    rawFindings.push(candidate);
  };

  for (const draft of scopedDrafts) {
    const cutDescriptor: TimelineCutDescriptor = cutMap.get(draft.clipId) ?? {
      clipId: draft.clipId,
      clipName: draft.cutTitle,
      trackId: "manual_consistency",
      trackName: "絵コンテ前カット",
      trackKind: "video",
      startMs: 0,
      durationMs: 4000,
      orderIndex: 0,
      isManualPreStoryboard: true,
    };

    const resolvedCut: ResolvedCutStoryTimeline = resolveCutStoryTimeline(
      timelineDoc,
      scopeKey,
      cutDescriptor,
      {
        visibleEntries,
        castingDoc,
        versionDoc,
        context,
      },
    );

    const resolvedCasting = resolveShotCastingContext(
      castingDoc,
      {
        targetLevel: "cut",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId ?? null,
        sceneId: resolvedCut.sceneId ?? draft.sceneId ?? null,
        clipId: draft.clipId,
        seriesSharingDisabled: context.sharedScopeId === null,
      },
      visibleEntries,
    );

    const speakerEntry =
      (draft.speakerEntryId ? entryMap.get(draft.speakerEntryId) : null) ??
      visibleEntries.find((e) => e.kind === "character" && e.title === draft.speakerFallbackName) ??
      null;
    const speakerBasis = speakerEntry
      ? resolveEntryVersionBasis(speakerEntry, versionDoc, context)
      : null;

    const cutTitle = draft.cutTitle || cutDescriptor.clipName;
    const sceneId = resolvedCut.sceneId ?? draft.sceneId ?? null;
    const sceneTitle = resolvedCut.sceneTitle ?? draft.sceneTitle ?? null;

    // Surface honored #508 cut-level exceptions so directors see they are respected and not falsely flagged
    for (const exc of resolvedCut.cutExceptions) {
      const findingKey = `exc508:${draft.clipId}:${exc.labelJa}:${exc.mode}`;
      const excEvent = resolvedCut.snapshot?.anchorEvent ?? scopedEvents[0] ?? null;
      const excPhase = resolvedCut.snapshot?.phase ?? "at";
      excludedByException.push({
        findingKey,
        kind: "contradiction_suspect",
        category: exc.labelJa.includes("衣装") ? "costume_mismatch" : "premature_knowledge",
        severity: "info",
        titleJa: `場面割り当てのカット例外を尊重: ${exc.labelJa}`,
        detailJa: `場面割り当て（${CASTING_SCOPE_META.cut.labelJa}）に「${exc.detailJa}」が登録されているため、矛盾として誤指摘せず意図的例外として除外しました。`,
        advisoryFixMemoJa: "演出意図に基づくカット固有例外のため修正不要です。",
        evidence: {
          cutId: draft.clipId,
          cutTitle,
          sceneId,
          sceneTitle,
          entryId: speakerBasis?.entryId ?? null,
          entryTitle: speakerBasis?.entryTitle ?? (draft.speakerFallbackName || null),
          versionId: speakerBasis?.versionId ?? null,
          versionLabel: speakerBasis?.versionLabel ?? "現行設定",
          versionPinned: speakerBasis?.pinned ?? false,
          eventId: excEvent?.eventId ?? null,
          eventTitle: excEvent?.title ?? null,
          eventDateLabel: excEvent?.dateLabel ?? null,
          phase: excEvent ? excPhase : null,
          storyPointLabelJa: excEvent ? formatStoryPointJa(excEvent, excPhase) : null,
          factLabel: exc.detailJa,
          quotedSourceJa: draft.depictedCostume || draft.dialogueText || exc.detailJa,
          ruleBasisJa: exc.reason || exc.detailJa,
          traceable: true,
        },
        disposition: "intentional_exception",
        exceptionSource: "shot_casting_508",
        exceptionReason: exc.reason || `${exc.labelJa}: ${exc.detailJa}`,
        decisionNote: "",
      });
    }

    // 1. Check story point readiness: unset or ambiguous -> missing_setting (NEVER contradiction)
    if (
      resolvedCut.resolutionStatus === "unset" ||
      resolvedCut.resolutionStatus === "ambiguous" ||
      !resolvedCut.snapshot
    ) {
      const statusDetail =
        resolvedCut.resolutionStatus === "ambiguous"
          ? `このカットは作中時点の候補が ${resolvedCut.candidateEvents.length} 件あり未確定（曖昧）のため、知識・衣装・季節の矛盾判定を保留しました。`
          : "このカットには物語上の作中時点がまだ紐づけられていないため、時系列に基づく矛盾判定を保留しました。";
      pushFinding({
        findingKey: `missing_time:${draft.clipId}`,
        kind: "missing_setting",
        category: "missing_setting",
        severity: "info",
        titleJa:
          resolvedCut.resolutionStatus === "ambiguous"
            ? "設定不足: 作中時点が曖昧（複数候補あり）のため照合を保留"
            : "設定不足: 作中時点が未定のため時系列照合を保留",
        detailJa: statusDetail,
        advisoryFixMemoJa:
          "年表・時系列タブでこのカットの作中時点を1つ確定すると、当時の知識・衣装・季節で再照合できます（自動変更は行いません）。",
        evidence: {
          cutId: draft.clipId,
          cutTitle,
          sceneId,
          sceneTitle,
          entryId: speakerBasis?.entryId ?? null,
          entryTitle: speakerBasis?.entryTitle ?? (draft.speakerFallbackName || null),
          versionId: speakerBasis?.versionId ?? null,
          versionLabel: speakerBasis?.versionLabel ?? null,
          versionPinned: speakerBasis?.pinned ?? false,
          eventId: resolvedCut.candidateEvents[0]?.eventId ?? null,
          eventTitle: resolvedCut.candidateEvents[0]?.title ?? null,
          eventDateLabel: resolvedCut.candidateEvents[0]?.dateLabel ?? null,
          phase: null,
          storyPointLabelJa:
            resolvedCut.resolutionStatus === "ambiguous"
              ? `候補 ${resolvedCut.candidateEvents.length} 件（要確定）`
              : "作中時点 未定",
          factLabel: null,
          quotedSourceJa: draft.dialogueText || draft.actionNote || cutTitle,
          ruleBasisJa:
            resolvedCut.confirmationPromptJa ??
            "作中時点が未確定の場面には未来や現在の設定を推測適用しません",
          traceable: false,
        },
        disposition: "open",
        exceptionSource: "none",
        exceptionReason: "",
        decisionNote: "",
      });
      continue;
    }

    const snapshot = resolvedCut.snapshot;
    const anchorEvent = snapshot.anchorEvent;
    const storyPointLabelJa = formatStoryPointJa(anchorEvent, snapshot.phase);

    // 2. Premature knowledge check (出会う前の知識)
    if (speakerEntry && speakerBasis && (draft.dialogueText || draft.actionNote)) {
      const subjectSnap = snapshot.subjectSnapshots.find(
        (s) => s.subjectEntryId === speakerEntry.entryId,
      );
      const combinedCutText = `${draft.dialogueText} ${draft.actionNote}`;
      if (subjectSnap) {
        for (const futureFact of subjectSnap.futureBlockedFacts) {
          if (
            futureFact.fact.factKind !== "knowledge" &&
            futureFact.fact.factKind !== "item" &&
            futureFact.fact.factKind !== "relation"
          ) {
            continue;
          }
          const keywords = extractKnowledgeKeywords(
            futureFact.fact.label,
            futureFact.fact.detail,
            futureFact.relatedTitle,
          );
          const matchedKeywords = keywords.filter((kw) => combinedCutText.includes(kw));
          if (matchedKeywords.length > 0) {
            const startEventTitle = futureFact.startEvent?.title ?? "未来の出来事";
            const evidence: ConsistencyEvidenceChain = {
              cutId: draft.clipId,
              cutTitle,
              sceneId,
              sceneTitle,
              entryId: speakerBasis.entryId,
              entryTitle: speakerBasis.entryTitle,
              versionId: speakerBasis.versionId,
              versionLabel: speakerBasis.versionLabel,
              versionPinned: speakerBasis.pinned,
              eventId: anchorEvent.eventId,
              eventTitle: anchorEvent.title,
              eventDateLabel: anchorEvent.dateLabel,
              phase: snapshot.phase,
              storyPointLabelJa,
              factLabel: futureFact.fact.label,
              quotedSourceJa: draft.dialogueText || draft.actionNote,
              ruleBasisJa: `「${futureFact.fact.label}」は「${startEventTitle}」以降に有効。このカット時点（${storyPointLabelJa}）では未発生。`,
              traceable: true,
            };
            pushFinding({
              findingKey: `knowledge:${draft.clipId}:${speakerEntry.entryId}:${futureFact.fact.factId}`,
              kind: "contradiction_suspect",
              category: "premature_knowledge",
              severity: "high",
              titleJa: `出会う前の知識がセリフに混入している疑い（${matchedKeywords.join("・")}）`,
              detailJa: `「${speakerBasis.entryTitle}」は「${storyPointLabelJa}」の時点では「${futureFact.fact.label}」をまだ知りませんが、セリフ・行動に「${matchedKeywords.join("」「")}」が含まれています。`,
              advisoryFixMemoJa: `参考案（自動適用なし）: 出会い前の認識に合わせて「${matchedKeywords[0]}」への言及を外すか、演出意図（先取りナレーション等）なら意図的例外として除外してください。`,
              evidence,
              disposition: "open",
              exceptionSource: "none",
              exceptionReason: "",
              decisionNote: "",
            });
            break; // One clear premature-knowledge finding per cut+speaker
          }
        }
      }
    }

    // 3. Speech tone check (口調の不一致) vs missing tone setting
    if (draft.dialogueText) {
      if (!speakerEntry || !speakerBasis) {
        pushFinding({
          findingKey: `missing_speaker:${draft.clipId}`,
          kind: "missing_setting",
          category: "missing_setting",
          severity: "info",
          titleJa: "設定不足: 話し手の人物設定が未登録のため口調照合を保留",
          detailJa: `「${draft.speakerFallbackName || "未指定の話し手"}」は設定資料に登録されていないため、口調や知識の矛盾判定を保留しました。`,
          advisoryFixMemoJa:
            "設定一覧タブで話し手の人物設定と口調ルールを登録すると照合できるようになります。",
          evidence: {
            cutId: draft.clipId,
            cutTitle,
            sceneId,
            sceneTitle,
            entryId: null,
            entryTitle: draft.speakerFallbackName || null,
            versionId: null,
            versionLabel: null,
            versionPinned: false,
            eventId: anchorEvent.eventId,
            eventTitle: anchorEvent.title,
            eventDateLabel: anchorEvent.dateLabel,
            phase: snapshot.phase,
            storyPointLabelJa,
            factLabel: null,
            quotedSourceJa: draft.dialogueText,
            ruleBasisJa: "話し手の設定記事が未登録です",
            traceable: false,
          },
          disposition: "open",
          exceptionSource: "none",
          exceptionReason: "",
          decisionNote: "",
        });
      } else {
        const toneRule = detectSpeechToneRule(speakerBasis.rulesText, speakerBasis.summaryText);
        if (!toneRule.expected) {
          pushFinding({
            findingKey: `missing_tone:${draft.clipId}:${speakerEntry.entryId}`,
            kind: "missing_setting",
            category: "missing_setting",
            severity: "info",
            titleJa: `設定不足: 「${speakerBasis.entryTitle}」の口調ルールが未登録のため保留`,
            detailJa: `「${speakerBasis.entryTitle}」の設定資料に一人称や敬語・口調の決まりが記載されていないため、矛盾と断定せず設定不足として保留しました。`,
            advisoryFixMemoJa: `「${speakerBasis.entryTitle}」の設定記事へ口調の決まり（例: 一人称や敬語ルール）を追記すると口調検査が有効になります。`,
            evidence: {
              cutId: draft.clipId,
              cutTitle,
              sceneId,
              sceneTitle,
              entryId: speakerBasis.entryId,
              entryTitle: speakerBasis.entryTitle,
              versionId: speakerBasis.versionId,
              versionLabel: speakerBasis.versionLabel,
              versionPinned: speakerBasis.pinned,
              eventId: anchorEvent.eventId,
              eventTitle: anchorEvent.title,
              eventDateLabel: anchorEvent.dateLabel,
              phase: snapshot.phase,
              storyPointLabelJa,
              factLabel: null,
              quotedSourceJa: draft.dialogueText,
              ruleBasisJa: "口調・一人称の決まりが未記載のため判断保留",
              traceable: false,
            },
            disposition: "open",
            exceptionSource: "none",
            exceptionReason: "",
            decisionNote: "",
          });
        } else if (toneRule.expected === "polite") {
          const hits = ROUGH_SPEECH_PATTERNS.filter((p) => p.regex.test(draft.dialogueText));
          if (hits.length > 0) {
            const evidence: ConsistencyEvidenceChain = {
              cutId: draft.clipId,
              cutTitle,
              sceneId,
              sceneTitle,
              entryId: speakerBasis.entryId,
              entryTitle: speakerBasis.entryTitle,
              versionId: speakerBasis.versionId,
              versionLabel: speakerBasis.versionLabel,
              versionPinned: speakerBasis.pinned,
              eventId: anchorEvent.eventId,
              eventTitle: anchorEvent.title,
              eventDateLabel: anchorEvent.dateLabel,
              phase: snapshot.phase,
              storyPointLabelJa,
              factLabel: "口調の決まり（丁寧語・一人称「私」）",
              quotedSourceJa: draft.dialogueText,
              ruleBasisJa: `${speakerBasis.versionLabel} の設定決まり: ${toneRule.matchedRuleExcerpt}`,
              traceable: true,
            };
            pushFinding({
              findingKey: `tone:${draft.clipId}:${speakerEntry.entryId}`,
              kind: "contradiction_suspect",
              category: "speech_tone_mismatch",
              severity: "high",
              titleJa: `口調が設定と食い違っている疑い（${hits.map((h) => h.sample).join("・")}）`,
              detailJa: `「${speakerBasis.entryTitle}」（${speakerBasis.versionLabel}）は丁寧語・一人称「私」が基準ですが、このカットのセリフに砕けた表現（${hits.map((h) => h.sample).join("、")}）が含まれています。`,
              advisoryFixMemoJa:
                "参考案（自動適用なし）: 「私にお任せください」などの丁寧表現へ手動修正するか、感情爆発など意図的演出なら理由を添えて意図的例外にしてください。",
              evidence,
              disposition: "open",
              exceptionSource: "none",
              exceptionReason: "",
              decisionNote: "",
            });
          }
        } else if (toneRule.expected === "rough") {
          const hits = POLITE_SPEECH_PATTERNS.filter((p) => p.regex.test(draft.dialogueText));
          if (hits.length > 0) {
            const evidence: ConsistencyEvidenceChain = {
              cutId: draft.clipId,
              cutTitle,
              sceneId,
              sceneTitle,
              entryId: speakerBasis.entryId,
              entryTitle: speakerBasis.entryTitle,
              versionId: speakerBasis.versionId,
              versionLabel: speakerBasis.versionLabel,
              versionPinned: speakerBasis.pinned,
              eventId: anchorEvent.eventId,
              eventTitle: anchorEvent.title,
              eventDateLabel: anchorEvent.dateLabel,
              phase: snapshot.phase,
              storyPointLabelJa,
              factLabel: "口調の決まり（砕けた口調・敬語不使用）",
              quotedSourceJa: draft.dialogueText,
              ruleBasisJa: `${speakerBasis.versionLabel} の設定決まり: ${toneRule.matchedRuleExcerpt}`,
              traceable: true,
            };
            pushFinding({
              findingKey: `tone:${draft.clipId}:${speakerEntry.entryId}`,
              kind: "contradiction_suspect",
              category: "speech_tone_mismatch",
              severity: "medium",
              titleJa: `口調が設定と食い違っている疑い（${hits.map((h) => h.sample).join("・")}）`,
              detailJa: `「${speakerBasis.entryTitle}」（${speakerBasis.versionLabel}）は砕けた口調が基準ですが、丁寧すぎる表現（${hits.map((h) => h.sample).join("、")}）が含まれています。`,
              advisoryFixMemoJa:
                "参考案（自動適用なし）: 人物らしい砕けた言い回しへ直すか、皮肉・変装などの意図的演出なら意図的例外として除外してください。",
              evidence,
              disposition: "open",
              exceptionSource: "none",
              exceptionReason: "",
              decisionNote: "",
            });
          }
        }
      }
    }

    // 4. Costume check (衣装の不一致) respecting #508 cut exceptions
    if (draft.depictedCostume && speakerEntry && speakerBasis) {
      const castMember = resolvedCasting.castMembers.find(
        (m) => m.entryId === speakerEntry.entryId,
      );
      const hasCutCostumeException = Boolean(
        castMember &&
          (castMember.costumeOrColor.sourceLevel === "cut" ||
            castMember.costumeOrColor.isExcludedAtTarget),
      );
      const subjectSnap = snapshot.subjectSnapshots.find(
        (s) => s.subjectEntryId === speakerEntry.entryId,
      );
      const activeCostumes =
        subjectSnap?.activeFacts.filter((f) => f.fact.factKind === "costume") ?? [];
      const nonActiveCostumes = [
        ...(subjectSnap?.futureBlockedFacts.filter((f) => f.fact.factKind === "costume") ?? []),
        ...(subjectSnap?.endedFacts.filter((f) => f.fact.factKind === "costume") ?? []),
      ];

      if (activeCostumes.length === 0 && !hasCutCostumeException) {
        pushFinding({
          findingKey: `missing_costume:${draft.clipId}:${speakerEntry.entryId}`,
          kind: "missing_setting",
          category: "missing_setting",
          severity: "info",
          titleJa: `設定不足: 「${speakerBasis.entryTitle}」の当時衣装が年表に未登録のため保留`,
          detailJa: `カット描写に衣装「${draft.depictedCostume}」がありますが、時点（${storyPointLabelJa}）の基準衣装が未登録のため矛盾と断定せず保留しました。`,
          advisoryFixMemoJa:
            "年表・時系列タブで人物の有効期間付き衣装を登録すると、時点ごとの衣装照合が可能になります。",
          evidence: {
            cutId: draft.clipId,
            cutTitle,
            sceneId,
            sceneTitle,
            entryId: speakerBasis.entryId,
            entryTitle: speakerBasis.entryTitle,
            versionId: speakerBasis.versionId,
            versionLabel: speakerBasis.versionLabel,
            versionPinned: speakerBasis.pinned,
            eventId: anchorEvent.eventId,
            eventTitle: anchorEvent.title,
            eventDateLabel: anchorEvent.dateLabel,
            phase: snapshot.phase,
            storyPointLabelJa,
            factLabel: null,
            quotedSourceJa: draft.depictedCostume,
            ruleBasisJa: "該当時点の基準衣装が年表に未登録です",
            traceable: false,
          },
          disposition: "open",
          exceptionSource: "none",
          exceptionReason: "",
          decisionNote: "",
        });
      } else if (!hasCutCostumeException && activeCostumes.length > 0) {
        const matchesActive = activeCostumes.some((f) =>
          costumeLabelsMatch(draft.depictedCostume, f.fact.label),
        );
        if (!matchesActive) {
          const matchedWrong = nonActiveCostumes.find((f) =>
            costumeLabelsMatch(draft.depictedCostume, f.fact.label),
          );
          const expectedCostume = activeCostumes[0];
          const evidence: ConsistencyEvidenceChain = {
            cutId: draft.clipId,
            cutTitle,
            sceneId,
            sceneTitle,
            entryId: speakerBasis.entryId,
            entryTitle: speakerBasis.entryTitle,
            versionId: speakerBasis.versionId,
            versionLabel: speakerBasis.versionLabel,
            versionPinned: speakerBasis.pinned,
            eventId: anchorEvent.eventId,
            eventTitle: anchorEvent.title,
            eventDateLabel: anchorEvent.dateLabel,
            phase: snapshot.phase,
            storyPointLabelJa,
            factLabel: expectedCostume.fact.label,
            quotedSourceJa: draft.depictedCostume,
            ruleBasisJa: matchedWrong
              ? `「${storyPointLabelJa}」時点の有効衣装は「${expectedCostume.fact.label}」。「${matchedWrong.fact.label}」はこの時点では非適用（${matchedWrong.evidenceSummaryJa}）。`
              : `「${storyPointLabelJa}」時点の有効衣装は「${expectedCostume.fact.label}」（${expectedCostume.evidenceSummaryJa}）。`,
            traceable: true,
          };
          pushFinding({
            findingKey: `costume:${draft.clipId}:${speakerEntry.entryId}`,
            kind: "contradiction_suspect",
            category: "costume_mismatch",
            severity: "high",
            titleJa: `衣装が作中時点の設定と食い違っている疑い（描写: ${draft.depictedCostume}）`,
            detailJa: `「${storyPointLabelJa}」の時点で「${speakerBasis.entryTitle}」の有効衣装は「${expectedCostume.fact.label}」ですが、このカットでは「${draft.depictedCostume}」が指定されています。`,
            advisoryFixMemoJa: `参考案（自動適用なし）: 衣装を「${expectedCostume.fact.label}」へ合わせるか、回想演出など意図的な変更であれば場面割り当てのカット例外または意図的例外へ登録してください。`,
            evidence,
            disposition: "open",
            exceptionSource: "none",
            exceptionReason: "",
            decisionNote: "",
          });
        }
      }
    }

    // 5. Season check (季節の不一致)
    const depictedSeasonSource = [
      draft.depictedSeason,
      draft.visualNote,
      draft.actionNote,
      draft.dialogueText,
    ]
      .filter(Boolean)
      .join(" ");
    const depictedSeason = detectSeasonFromText(depictedSeasonSource);
    const expectedSeason =
      detectSeasonFromText(`${anchorEvent.dateLabel} ${anchorEvent.eraLabel}`) ??
      detectSeasonFromText(resolvedCasting.conditions.weather.effectiveValue ?? "");

    if (depictedSeason && expectedSeason && depictedSeason !== expectedSeason) {
      const locationEntry =
        (anchorEvent.locationEntryId ? entryMap.get(anchorEvent.locationEntryId) : null) ??
        visibleEntries.find((e) => e.kind === "location") ??
        speakerEntry;
      const seasonBasis = locationEntry
        ? resolveEntryVersionBasis(locationEntry, versionDoc, context)
        : speakerBasis;

      if (seasonBasis) {
        const evidence: ConsistencyEvidenceChain = {
          cutId: draft.clipId,
          cutTitle,
          sceneId,
          sceneTitle,
          entryId: seasonBasis.entryId,
          entryTitle: seasonBasis.entryTitle,
          versionId: seasonBasis.versionId,
          versionLabel: seasonBasis.versionLabel,
          versionPinned: seasonBasis.pinned,
          eventId: anchorEvent.eventId,
          eventTitle: anchorEvent.title,
          eventDateLabel: anchorEvent.dateLabel,
          phase: snapshot.phase,
          storyPointLabelJa,
          factLabel: `作中時期: ${anchorEvent.dateLabel || SEASON_LABEL_JA[expectedSeason]}`,
          quotedSourceJa: draft.depictedSeason || draft.visualNote || draft.dialogueText,
          ruleBasisJa: `年表の出来事「${anchorEvent.title}」の時期は「${anchorEvent.dateLabel}（${SEASON_LABEL_JA[expectedSeason]}）」ですが、カット描写は「${SEASON_LABEL_JA[depictedSeason]}」を示しています。`,
          traceable: true,
        };
        pushFinding({
          findingKey: `season:${draft.clipId}:${anchorEvent.eventId}`,
          kind: "contradiction_suspect",
          category: "season_mismatch",
          severity: "high",
          titleJa: `季節が作中時点と食い違っている疑い（設定: ${SEASON_LABEL_JA[expectedSeason]} ／ 描写: ${SEASON_LABEL_JA[depictedSeason]}）`,
          detailJa: `このカットの作中時点（${storyPointLabelJa}）は「${SEASON_LABEL_JA[expectedSeason]}」ですが、背景・服装・セリフに「${SEASON_LABEL_JA[depictedSeason]}」の描写が含まれています。`,
          advisoryFixMemoJa: `参考案（自動適用なし）: 季節描写を「${SEASON_LABEL_JA[expectedSeason]}」に合わせて手動修正するか、異常気象や心象風景などの演出意図なら意図的例外として除外してください。`,
          evidence,
          disposition: "open",
          exceptionSource: "none",
          exceptionReason: "",
          decisionNote: "",
        });
      }
    } else if (draft.depictedSeason && !expectedSeason) {
      pushFinding({
        findingKey: `missing_season:${draft.clipId}`,
        kind: "missing_setting",
        category: "missing_setting",
        severity: "info",
        titleJa: "設定不足: 年表の時期・季節が未設定のため季節照合を保留",
        detailJa: `カットに季節描写「${draft.depictedSeason}」がありますが、紐づく出来事「${anchorEvent.title}」の時期ラベルに季節情報が無いため矛盾と断定せず保留しました。`,
        advisoryFixMemoJa:
          "年表・時系列タブで出来事の時期（例: 第2年 冬 2月）を記入すると季節照合が可能になります。",
        evidence: {
          cutId: draft.clipId,
          cutTitle,
          sceneId,
          sceneTitle,
          entryId: speakerBasis?.entryId ?? null,
          entryTitle: speakerBasis?.entryTitle ?? null,
          versionId: speakerBasis?.versionId ?? null,
          versionLabel: speakerBasis?.versionLabel ?? null,
          versionPinned: speakerBasis?.pinned ?? false,
          eventId: anchorEvent.eventId,
          eventTitle: anchorEvent.title,
          eventDateLabel: anchorEvent.dateLabel,
          phase: snapshot.phase,
          storyPointLabelJa,
          factLabel: null,
          quotedSourceJa: draft.depictedSeason,
          ruleBasisJa: "年表の出来事に季節・月情報が未登録のため判断保留",
          traceable: false,
        },
        disposition: "open",
        exceptionSource: "none",
        exceptionReason: "",
        decisionNote: "",
      });
    }
  }

  const contradictionSuspects = rawFindings.filter((f) => f.kind === "contradiction_suspect");
  const missingSettings = rawFindings.filter((f) => f.kind === "missing_setting");
  const deferredFindings = rawFindings.filter((f) => f.disposition === "deferred");
  const acknowledgedFindings = rawFindings.filter(
    (f) => f.disposition === "acknowledged_for_manual_fix",
  );
  const allFindings = [...contradictionSuspects, ...missingSettings, ...excludedByException];

  const totalContradictionEvaluated = contradictionSuspects.length + blockedUntraceableCount;
  const evidenceTraceablePercent =
    totalContradictionEvaluated === 0
      ? 100
      : Math.round((contradictionSuspects.length / totalContradictionEvaluated) * 1000) / 10;

  const integritySnapshot = computeSourceIntegritySnapshot({
    drafts: scopedDrafts,
    visibleEntries,
    castingDoc,
    versionDoc,
    timelineDoc,
  });

  return {
    contradictionSuspects,
    missingSettings,
    excludedByException,
    deferredFindings,
    acknowledgedFindings,
    allFindings,
    blockedUntraceableCount,
    evidenceTraceablePercent,
    integritySnapshot,
  };
}

/**
 * 比較評価記録の検証と生成（使用許可済みかつ同一見本であることを強制する）。
 */
export function buildValidatedComparisonRecord(
  scopeKey: string,
  input: ConsistencyComparisonInput,
): {
  readonly ok: boolean;
  readonly record?: ConsistencyComparisonRecord;
  readonly errorJa?: string;
} {
  const sampleId = input.sampleId.trim();
  const sampleTitle = input.sampleTitle.trim();
  if (!sampleId || !sampleTitle) {
    return { ok: false, errorJa: "評価対象の見本名を指定してください" };
  }
  if (input.licenseStatus !== "licensed") {
    const label = BENCHMARK_LICENSE_META[input.licenseStatus].labelJa;
    return {
      ok: false,
      errorJa: `使用許可のない見本（${label}）は比較評価へ登録できません。使用許可済みの同一見本のみ記録してください。`,
    };
  }
  if (input.expectedSampleId && input.expectedSampleId !== sampleId) {
    return {
      ok: false,
      errorJa:
        "比較基準と異なる見本が指定されました。人だけの確認と整合性検査支援は必ず同一の見本で比較してください。",
    };
  }

  const mRev = Math.max(0, Number(input.manualReviewMinutes) || 0);
  const mFix = Math.max(0, Number(input.manualFixMinutes) || 0);
  const aRev = Math.max(0, Number(input.assistedReviewMinutes) || 0);
  const aFix = Math.max(0, Number(input.assistedFixMinutes) || 0);
  const totalEval = Math.max(0, Math.round(Number(input.assistedTotalEvaluatedFindings) || 0));
  const traceable = Math.min(
    totalEval,
    Math.max(0, Math.round(Number(input.assistedEvidenceTraceableCount) || 0)),
  );

  const record: ConsistencyComparisonRecord = {
    recordId: generateConsistencyId("scr"),
    scopeKey,
    sampleId,
    sampleTitle,
    licenseStatus: "licensed",
    licenseNote: input.licenseNote.trim() || "使用許可済み見本",
    recordedAtIso: input.nowIso ?? new Date().toISOString(),
    manualBaseline: {
      missedCount: Math.max(0, Math.round(Number(input.manualMissedCount) || 0)),
      falsePositiveCount: Math.max(0, Math.round(Number(input.manualFalsePositiveCount) || 0)),
      reviewMinutes: Math.round(mRev * 10) / 10,
      fixMinutes: Math.round(mFix * 10) / 10,
      totalMinutes: Math.round((mRev + mFix) * 10) / 10,
    },
    assistedResult: {
      missedCount: Math.max(0, Math.round(Number(input.assistedMissedCount) || 0)),
      falsePositiveCount: Math.max(0, Math.round(Number(input.assistedFalsePositiveCount) || 0)),
      reviewMinutes: Math.round(aRev * 10) / 10,
      fixMinutes: Math.round(aFix * 10) / 10,
      totalMinutes: Math.round((aRev + aFix) * 10) / 10,
      evidenceTraceableCount: traceable,
      totalEvaluatedFindings: totalEval,
    },
    directorMemo: (input.directorMemo ?? "").trim(),
  };

  return { ok: true, record };
}

/**
 * 使用許可のある同一見本の比較記録を集計し、根拠に基づく採否（採用／条件付き採用／見送り）と理由を返す。
 */
export function evaluateConsistencyBenchmark(
  records: readonly ConsistencyComparisonRecord[],
  expectedSample?: ConsistencyBenchmarkSampleMeta | null,
): ConsistencyEvaluationReport {
  const targetSampleId = expectedSample?.sampleId ?? records[0]?.sampleId ?? null;
  const eligible = records.filter(
    (r) => r.licenseStatus === "licensed" && (!targetSampleId || r.sampleId === targetSampleId),
  );
  const blockedRecordCount = records.length - eligible.length;

  const manualTotals: EvaluationRunMetrics = eligible.reduce(
    (acc, r) => ({
      missedCount: acc.missedCount + r.manualBaseline.missedCount,
      falsePositiveCount: acc.falsePositiveCount + r.manualBaseline.falsePositiveCount,
      reviewMinutes: Math.round((acc.reviewMinutes + r.manualBaseline.reviewMinutes) * 10) / 10,
      fixMinutes: Math.round((acc.fixMinutes + r.manualBaseline.fixMinutes) * 10) / 10,
      totalMinutes: Math.round((acc.totalMinutes + r.manualBaseline.totalMinutes) * 10) / 10,
    }),
    { missedCount: 0, falsePositiveCount: 0, reviewMinutes: 0, fixMinutes: 0, totalMinutes: 0 },
  );

  const assistedTotals: AssistedEvaluationMetrics = eligible.reduce(
    (acc, r) => ({
      missedCount: acc.missedCount + r.assistedResult.missedCount,
      falsePositiveCount: acc.falsePositiveCount + r.assistedResult.falsePositiveCount,
      reviewMinutes: Math.round((acc.reviewMinutes + r.assistedResult.reviewMinutes) * 10) / 10,
      fixMinutes: Math.round((acc.fixMinutes + r.assistedResult.fixMinutes) * 10) / 10,
      totalMinutes: Math.round((acc.totalMinutes + r.assistedResult.totalMinutes) * 10) / 10,
      evidenceTraceableCount: acc.evidenceTraceableCount + r.assistedResult.evidenceTraceableCount,
      totalEvaluatedFindings: acc.totalEvaluatedFindings + r.assistedResult.totalEvaluatedFindings,
    }),
    {
      missedCount: 0,
      falsePositiveCount: 0,
      reviewMinutes: 0,
      fixMinutes: 0,
      totalMinutes: 0,
      evidenceTraceableCount: 0,
      totalEvaluatedFindings: 0,
    },
  );

  const sampleTitle =
    expectedSample?.title ?? eligible[0]?.sampleTitle ?? "評価対象の見本（未登録）";

  if (eligible.length === 0) {
    return {
      sampleId: targetSampleId,
      sampleTitle,
      eligibleRecordCount: 0,
      blockedRecordCount,
      manualTotals,
      assistedTotals,
      missedDelta: 0,
      falsePositiveDelta: 0,
      totalMinutesSaved: 0,
      timeReductionPercent: 0,
      evidenceTraceablePercent: 0,
      verdict: "reject",
      verdictLabelJa: "見送り（評価記録なし）",
      verdictReasonJa:
        "使用許可済みの同一見本による比較記録がまだ無いため、採用を判断できません。人だけの確認と検査支援の計測結果を記録してください。",
      adoptionConditionsJa: [],
      cautionNotesJa: [
        "未許可・社内限定の見本は評価集計に含めません",
        "必ず同一見本で人だけの確認と検査支援を比較してください",
      ],
    };
  }

  const missedDelta = assistedTotals.missedCount - manualTotals.missedCount;
  const falsePositiveDelta = assistedTotals.falsePositiveCount - manualTotals.falsePositiveCount;
  const totalMinutesSaved =
    Math.round((manualTotals.totalMinutes - assistedTotals.totalMinutes) * 10) / 10;
  const timeReductionPercent =
    manualTotals.totalMinutes > 0
      ? Math.round((totalMinutesSaved / manualTotals.totalMinutes) * 1000) / 10
      : 0;
  const evidenceTraceablePercent =
    assistedTotals.totalEvaluatedFindings > 0
      ? Math.round(
          (assistedTotals.evidenceTraceableCount / assistedTotals.totalEvaluatedFindings) * 1000,
        ) / 10
      : 100;

  const adoptionConditionsJa: string[] = [
    "すべての矛盾指摘が該当カット・根拠設定・採用版・作中時点の4経路へ戻れること",
    "設定不足（時点未定・曖昧・未登録）を矛盾と混ぜず判断保留として扱うこと",
    "意図的例外を除外でき、再確認時も脚本・絵・固定版を自動改変しないこと",
  ];
  const cautionNotesJa: string[] = [];

  // Verdict decision rules grounded in evidence traceability, misses, false positives, and total time with fixes
  const missesReduced = missedDelta < 0;
  const missesWorsened = missedDelta > 0;
  const fpExcessive = falsePositiveDelta >= 3 || assistedTotals.falsePositiveCount >= 4;
  const timeReduced = totalMinutesSaved > 0;
  const timeWorsened = totalMinutesSaved < 0;
  const traceableOk = evidenceTraceablePercent >= 95;

  let verdict: AdoptionVerdict;
  let verdictLabelJa: string;
  let verdictReasonJa: string;

  if (
    !traceableOk ||
    missesWorsened ||
    (fpExcessive && !missesReduced) ||
    (timeWorsened && !missesReduced)
  ) {
    verdict = "reject";
    verdictLabelJa = "見送り";
    const reasons: string[] = [];
    if (!traceableOk) {
      reasons.push(
        `根拠へ戻れる指摘の割合が ${evidenceTraceablePercent}% と基準（95%以上）を下回っています`,
      );
    }
    if (missesWorsened) {
      reasons.push(`見落としが人単独より ${missedDelta} 件増加しました`);
    }
    if (fpExcessive) {
      reasons.push(
        `誤指摘が ${assistedTotals.falsePositiveCount} 件（人単独比 ${falsePositiveDelta >= 0 ? `+${falsePositiveDelta}` : falsePositiveDelta} 件）と多く確認負荷が高い状態です`,
      );
    }
    if (timeWorsened) {
      reasons.push(`修正込みの総時間が人単独より ${Math.abs(totalMinutesSaved)} 分増加しました`);
    }
    if (!missesReduced && !missesWorsened) {
      reasons.push("見落とし削減効果が確認できていません");
    }
    verdictReasonJa = `同一見本での比較結果により見送りと判定しました。理由: ${reasons.join("／")}。`;
    cautionNotesJa.push("誤指摘の抑制と根拠照合ルールの調整後に同一見本で再評価が必要です");
  } else if (
    missesReduced &&
    timeReductionPercent >= 20 &&
    falsePositiveDelta <= 1 &&
    assistedTotals.falsePositiveCount <= 2
  ) {
    verdict = "adopt";
    verdictLabelJa = "採用";
    verdictReasonJa = `使用許可済みの同一見本で、人だけの確認と比べて見落としを ${Math.abs(missedDelta)} 件削減（${manualTotals.missedCount}件→${assistedTotals.missedCount}件）し、修正込みの総時間も ${totalMinutesSaved} 分短縮（${timeReductionPercent}%減）しました。誤指摘も ${assistedTotals.falsePositiveCount} 件に抑えられ、根拠追跡率 ${evidenceTraceablePercent}% を満たすため実務採用と判断します。`;
    cautionNotesJa.push("監督が最終判断と手動修正を行う運用（自動改変なし）を維持してください");
  } else {
    verdict = "conditional_adopt";
    verdictLabelJa = "条件付き採用";
    verdictReasonJa = `使用許可済みの同一見本で、根拠追跡率 ${evidenceTraceablePercent}% を満たし、見落とし（${manualTotals.missedCount}件→${assistedTotals.missedCount}件）または修正込み総時間（${manualTotals.totalMinutes}分→${assistedTotals.totalMinutes}分、${timeReduced ? `${timeReductionPercent}%短縮` : "同等"}）に改善が見られます。誤指摘（${assistedTotals.falsePositiveCount}件）を意図的例外で抑える運用を前提に条件付き採用と判断します。`;
    cautionNotesJa.push("意図的例外の登録と設定不足の事前補完を併用してください");
  }

  return {
    sampleId: targetSampleId,
    sampleTitle,
    eligibleRecordCount: eligible.length,
    blockedRecordCount,
    manualTotals,
    assistedTotals,
    missedDelta,
    falsePositiveDelta,
    totalMinutesSaved,
    timeReductionPercent,
    evidenceTraceablePercent,
    verdict,
    verdictLabelJa,
    verdictReasonJa,
    adoptionConditionsJa,
    cautionNotesJa,
  };
}
