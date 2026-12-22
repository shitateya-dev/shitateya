import {
  type BibleVersionDocument,
  formatVersionLabel,
  getEntryRevisionById,
} from "./bibleVersionEngine";
import {
  CASTING_SCOPE_META,
  type CastMemberAssignment,
  makeCastingScopeKey,
  SCENE_CONDITION_FIELD_META,
  type ShotCastingDocument,
  type TimelineCutDescriptor,
} from "./shotCastingEngine";
import {
  canUseSeriesScope,
  type WorldBibleContext,
  type WorldBibleEntry,
} from "./worldBibleEngine";

/**
 * 物語年表の出来事カテゴリ。
 * 出会い・所属変更・衣装変更・事実の判明・関係変化・持ち物変化・歴史の節目を区別する。
 */
export type StoryEventCategory =
  | "encounter"
  | "affiliation_change"
  | "costume_change"
  | "knowledge_reveal"
  | "relation_shift"
  | "item_change"
  | "milestone";

export const STORY_EVENT_CATEGORY_ORDER: readonly StoryEventCategory[] = [
  "encounter",
  "affiliation_change",
  "costume_change",
  "knowledge_reveal",
  "relation_shift",
  "item_change",
  "milestone",
];

export interface StoryEventCategoryMeta {
  readonly category: StoryEventCategory;
  readonly labelJa: string;
  readonly badgeClass: string;
}

export const STORY_EVENT_CATEGORY_META: Record<StoryEventCategory, StoryEventCategoryMeta> = {
  encounter: {
    category: "encounter",
    labelJa: "出会い",
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
  affiliation_change: {
    category: "affiliation_change",
    labelJa: "所属変更",
    badgeClass:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
  },
  costume_change: {
    category: "costume_change",
    labelJa: "衣装変更",
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  knowledge_reveal: {
    category: "knowledge_reveal",
    labelJa: "事実の判明",
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
  },
  relation_shift: {
    category: "relation_shift",
    labelJa: "関係変化",
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
  item_change: {
    category: "item_change",
    labelJa: "持ち物変化",
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--badge-warn-fg)]",
  },
  milestone: {
    category: "milestone",
    labelJa: "物語の節目",
    badgeClass: "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]",
  },
};

/**
 * 人物や対象の「有効期間付き状態」の種別。
 * 排他属性（所属・衣装・年齢）は同一人物に同時重複すると矛盾検知の対象になる。
 */
export type TemporalFactKind =
  "knowledge" | "affiliation" | "relation" | "costume" | "age" | "item" | "condition";

export const TEMPORAL_FACT_KIND_ORDER: readonly TemporalFactKind[] = [
  "knowledge",
  "affiliation",
  "relation",
  "costume",
  "age",
  "item",
  "condition",
];

export interface TemporalFactKindMeta {
  readonly kind: TemporalFactKind;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly exclusivePerSubject: boolean;
  readonly exclusivePerRelatedPair: boolean;
  readonly badgeClass: string;
  readonly placeholderJa: string;
}

export const TEMPORAL_FACT_KIND_META: Record<TemporalFactKind, TemporalFactKindMeta> = {
  knowledge: {
    kind: "knowledge",
    labelJa: "知っている事実（知識）",
    shortLabelJa: "知識",
    exclusivePerSubject: false,
    exclusivePerRelatedPair: false,
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
    placeholderJa: "例: レンの正体と密輸航路を知っている",
  },
  affiliation: {
    kind: "affiliation",
    labelJa: "所属組織",
    shortLabelJa: "所属",
    exclusivePerSubject: true,
    exclusivePerRelatedPair: false,
    badgeClass:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
    placeholderJa: "例: 港湾警備隊（若手巡察官）",
  },
  relation: {
    kind: "relation",
    labelJa: "関係性",
    shortLabelJa: "関係",
    exclusivePerSubject: false,
    exclusivePerRelatedPair: true,
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
    placeholderJa: "例: 初対面・警戒中 / 共闘する相棒",
  },
  costume: {
    kind: "costume",
    labelJa: "衣装・装い",
    shortLabelJa: "衣装",
    exclusivePerSubject: true,
    exclusivePerRelatedPair: false,
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
    placeholderJa: "例: 港湾警備隊の濃紺制服 / 民間レインコート",
  },
  age: {
    kind: "age",
    labelJa: "年齢・立場",
    shortLabelJa: "年齢",
    exclusivePerSubject: true,
    exclusivePerRelatedPair: false,
    badgeClass: "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]",
    placeholderJa: "例: 19歳（見習い巡察官）",
  },
  item: {
    kind: "item",
    labelJa: "持ち物・装備",
    shortLabelJa: "持ち物",
    exclusivePerSubject: false,
    exclusivePerRelatedPair: false,
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
    placeholderJa: "例: 真鍮の合図灯 / 偽造通行証",
  },
  condition: {
    kind: "condition",
    labelJa: "状態・負傷など",
    shortLabelJa: "状態",
    exclusivePerSubject: false,
    exclusivePerRelatedPair: false,
    badgeClass:
      "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
    placeholderJa: "例: 左腕に包帯 / 無傷",
  },
};

export type StoryPointPhase = "before" | "at" | "after";

export const STORY_POINT_PHASE_META: Record<
  StoryPointPhase,
  { readonly phase: StoryPointPhase; readonly labelJa: string; readonly shortLabelJa: string }
> = {
  before: { phase: "before", labelJa: "この出来事の直前", shortLabelJa: "直前" },
  at: { phase: "at", labelJa: "この出来事の時点", shortLabelJa: "時点" },
  after: { phase: "after", labelJa: "この出来事の直後", shortLabelJa: "直後" },
};

export interface StoryTimelineEvent {
  readonly eventId: string;
  readonly scopeKey: string;
  readonly order: number;
  readonly dateLabel: string;
  readonly eraLabel: string;
  readonly category: StoryEventCategory;
  readonly title: string;
  readonly summary: string;
  readonly involvedEntryIds: readonly string[];
  readonly locationEntryId: string | null;
  readonly prerequisiteEventIds: readonly string[];
  readonly impactSummary: string;
}

export interface TemporalFactSpan {
  readonly factId: string;
  readonly scopeKey: string;
  readonly subjectEntryId: string;
  readonly relatedEntryId: string | null;
  readonly factKind: TemporalFactKind;
  readonly label: string;
  readonly detail: string;
  /** 有効開始となる出来事 ID（null は物語開始前から有効） */
  readonly startEventId: string | null;
  /** 有効終了となる出来事 ID（半開区間 [start, end)。null は以降継続） */
  readonly endEventId: string | null;
}

export type StoryTimeBindingTargetKind = "scene" | "cut";
export type StoryTimeBindingStatus = "confirmed" | "ambiguous" | "unset";

export interface StoryTimeBinding {
  readonly bindingKey: string;
  readonly scopeKey: string;
  readonly targetKind: StoryTimeBindingTargetKind;
  readonly targetId: string;
  readonly status: StoryTimeBindingStatus;
  readonly eventId: string | null;
  readonly phase: StoryPointPhase;
  readonly candidateEventIds: readonly string[];
  readonly note: string;
}

export interface StoryTimelineDocument {
  readonly version: 1;
  readonly events: StoryTimelineEvent[];
  readonly facts: TemporalFactSpan[];
  readonly bindings: Record<string, StoryTimeBinding>;
}

export interface UpsertStoryEventInput {
  readonly eventId?: string;
  readonly scopeKey: string;
  readonly order?: number;
  readonly dateLabel: string;
  readonly eraLabel?: string;
  readonly category: StoryEventCategory;
  readonly title: string;
  readonly summary?: string;
  readonly involvedEntryIds?: readonly string[];
  readonly locationEntryId?: string | null;
  readonly prerequisiteEventIds?: readonly string[];
  readonly impactSummary?: string;
}

export interface UpsertTemporalFactInput {
  readonly factId?: string;
  readonly scopeKey: string;
  readonly subjectEntryId: string;
  readonly relatedEntryId?: string | null;
  readonly factKind: TemporalFactKind;
  readonly label: string;
  readonly detail?: string;
  readonly startEventId?: string | null;
  readonly endEventId?: string | null;
}

export interface SetStoryTimeBindingInput {
  readonly scopeKey: string;
  readonly targetKind: StoryTimeBindingTargetKind;
  readonly targetId: string;
  readonly status: StoryTimeBindingStatus;
  readonly eventId?: string | null;
  readonly phase?: StoryPointPhase;
  readonly candidateEventIds?: readonly string[];
  readonly note?: string;
}

export interface ResolvedTemporalFact {
  readonly fact: TemporalFactSpan;
  readonly subjectTitle: string;
  readonly subjectDisambiguationTag: string;
  readonly relatedTitle: string | null;
  readonly startEvent: StoryTimelineEvent | null;
  readonly endEvent: StoryTimelineEvent | null;
  readonly evidenceSummaryJa: string;
  readonly temporalRelation: "active" | "future" | "ended" | "inverted_span" | "broken_reference";
}

export interface ResolvedSubjectSnapshot {
  readonly subjectEntryId: string;
  readonly subjectTitle: string;
  readonly subjectDisambiguationTag: string;
  readonly activeFacts: readonly ResolvedTemporalFact[];
  readonly futureBlockedFacts: readonly ResolvedTemporalFact[];
  readonly endedFacts: readonly ResolvedTemporalFact[];
}

export interface ResolvedStoryPointSnapshot {
  readonly anchorEvent: StoryTimelineEvent;
  readonly phase: StoryPointPhase;
  readonly coord: number;
  readonly pointLabelJa: string;
  readonly occurredEvents: readonly StoryTimelineEvent[];
  readonly futureEvents: readonly StoryTimelineEvent[];
  readonly subjectSnapshots: readonly ResolvedSubjectSnapshot[];
  readonly totalActiveFacts: number;
  readonly totalFutureBlockedFacts: number;
}

export interface AdoptedVersionSummary {
  readonly entryId: string;
  readonly entryTitle: string;
  readonly scopeTitle: string;
  readonly versionLabel: string;
  readonly pinned: boolean;
  readonly approved: boolean;
  readonly adoptedReason: string;
}

export interface PreservedCutExceptionSummary {
  readonly clipId: string;
  readonly clipName: string;
  readonly labelJa: string;
  readonly mode: "override" | "exclude";
  readonly detailJa: string;
  readonly reason: string;
}

export type CutStoryResolutionStatus = "confirmed" | "ambiguous" | "unset" | "not_used";

export interface ResolvedCutStoryTimeline {
  readonly cut: TimelineCutDescriptor;
  readonly playbackOrder: number;
  readonly sceneId: string | null;
  readonly sceneTitle: string | null;
  readonly bindingSource: "cut" | "scene" | "none";
  readonly binding: StoryTimeBinding | null;
  readonly resolutionStatus: CutStoryResolutionStatus;
  readonly requiresConfirmation: boolean;
  readonly confirmationPromptJa: string | null;
  readonly candidateEvents: readonly StoryTimelineEvent[];
  readonly snapshot: ResolvedStoryPointSnapshot | null;
  readonly adoptedVersions: readonly AdoptedVersionSummary[];
  readonly cutExceptions: readonly PreservedCutExceptionSummary[];
}

export interface StoryTimelineContradiction {
  readonly id: string;
  readonly kind:
    | "inverted_span"
    | "overlapping_exclusive_state"
    | "prerequisite_violation"
    | "knowledge_timeline_shift";
  readonly severity: "error" | "warning";
  readonly titleJa: string;
  readonly detailJa: string;
  readonly relatedEventIds: readonly string[];
  readonly relatedTargetLabels: readonly string[];
}

export interface ReorderAffectedTarget {
  readonly bindingKey: string;
  readonly targetKind: StoryTimeBindingTargetKind;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly storyPointLabelJa: string;
  readonly anchorMoved: boolean;
  readonly gainedFacts: readonly ResolvedTemporalFact[];
  readonly lostFacts: readonly ResolvedTemporalFact[];
}

export interface PreservedPinnedVersionInfo {
  readonly entryId: string;
  readonly entryTitle: string;
  readonly scopeTitle: string;
  readonly versionLabel: string;
}

export interface StoryEventReorderPreview {
  readonly eventId: string;
  readonly eventTitle: string;
  readonly fromOrder: number;
  readonly toOrder: number;
  readonly isNoOp: boolean;
  readonly reorderedEvents: readonly StoryTimelineEvent[];
  readonly affectedTargets: readonly ReorderAffectedTarget[];
  readonly contradictions: readonly StoryTimelineContradiction[];
  readonly errorCount: number;
  readonly warningCount: number;
  readonly hasContradictions: boolean;
  readonly preservedPinnedVersions: readonly PreservedPinnedVersionInfo[];
  readonly preservedCastingExceptions: readonly PreservedCutExceptionSummary[];
}

export interface CutComparisonSubjectDiff {
  readonly subjectEntryId: string;
  readonly subjectTitle: string;
  readonly onlyInCutA: readonly ResolvedTemporalFact[];
  readonly onlyInCutB: readonly ResolvedTemporalFact[];
  readonly sharedInBoth: readonly ResolvedTemporalFact[];
}

export interface ResolvedCutComparison {
  readonly cutA: ResolvedCutStoryTimeline;
  readonly cutB: ResolvedCutStoryTimeline;
  readonly isFlashbackInversion: boolean;
  readonly orderRelationSummaryJa: string;
  readonly subjectDiffs: readonly CutComparisonSubjectDiff[];
}

let storyTimelineIdSequence = 0;

export function generateStoryTimelineId(prefix: "ste" | "stf", nowMs = Date.now()): string {
  storyTimelineIdSequence += 1;
  const seq = storyTimelineIdSequence.toString(36).padStart(3, "0");
  const stamp = Math.max(0, Math.floor(nowMs)).toString(36);
  return `${prefix}_${stamp}_${seq}`;
}

export function resolveStoryTimelineScopeKey(context: WorldBibleContext): string {
  if (canUseSeriesScope(context)) {
    const scopeId = context.sharedScopeId?.trim() || context.seriesId?.trim() || "default";
    return `series:${scopeId}`;
  }
  const projectId = context.projectId?.trim() || "default";
  return `project:${projectId}`;
}

export function makeStoryBindingKey(
  targetKind: StoryTimeBindingTargetKind,
  targetId: string,
): string {
  return `${targetKind}:${targetId.trim()}`;
}

export function createEmptyStoryTimelineDocument(): StoryTimelineDocument {
  return {
    version: 1,
    events: [],
    facts: [],
    bindings: {},
  };
}

export function cloneStoryTimelineEvent(event: StoryTimelineEvent): StoryTimelineEvent {
  return {
    ...event,
    involvedEntryIds: [...event.involvedEntryIds],
    prerequisiteEventIds: [...event.prerequisiteEventIds],
  };
}

export function cloneTemporalFactSpan(fact: TemporalFactSpan): TemporalFactSpan {
  return { ...fact };
}

export function cloneStoryTimeBinding(binding: StoryTimeBinding): StoryTimeBinding {
  return {
    ...binding,
    candidateEventIds: [...binding.candidateEventIds],
  };
}

export function cloneStoryTimelineDocument(doc: StoryTimelineDocument): StoryTimelineDocument {
  const bindings: Record<string, StoryTimeBinding> = {};
  for (const [key, binding] of Object.entries(doc.bindings)) {
    bindings[key] = cloneStoryTimeBinding(binding);
  }
  return {
    version: 1,
    events: doc.events.map(cloneStoryTimelineEvent),
    facts: doc.facts.map(cloneTemporalFactSpan),
    bindings,
  };
}

function isValidEventCategory(value: unknown): value is StoryEventCategory {
  return (
    typeof value === "string" && (STORY_EVENT_CATEGORY_ORDER as readonly string[]).includes(value)
  );
}

function isValidFactKind(value: unknown): value is TemporalFactKind {
  return (
    typeof value === "string" && (TEMPORAL_FACT_KIND_ORDER as readonly string[]).includes(value)
  );
}

function isValidPhase(value: unknown): value is StoryPointPhase {
  return value === "before" || value === "at" || value === "after";
}

function isValidBindingStatus(value: unknown): value is StoryTimeBindingStatus {
  return value === "confirmed" || value === "ambiguous" || value === "unset";
}

function uniqueStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function normalizeStoryTimelineDocument(raw: unknown): StoryTimelineDocument {
  if (!raw || typeof raw !== "object") {
    return createEmptyStoryTimelineDocument();
  }
  const obj = raw as Record<string, unknown>;
  const events: StoryTimelineEvent[] = [];
  if (Array.isArray(obj.events)) {
    for (const item of obj.events) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const eventId = typeof rec.eventId === "string" ? rec.eventId.trim() : "";
      const scopeKey = typeof rec.scopeKey === "string" ? rec.scopeKey.trim() : "";
      const title = typeof rec.title === "string" ? rec.title.trim() : "";
      if (!eventId || !scopeKey || !title) continue;
      events.push({
        eventId,
        scopeKey,
        order:
          typeof rec.order === "number" && Number.isFinite(rec.order) ? rec.order : events.length,
        dateLabel: typeof rec.dateLabel === "string" ? rec.dateLabel.trim() : "",
        eraLabel: typeof rec.eraLabel === "string" ? rec.eraLabel.trim() : "",
        category: isValidEventCategory(rec.category) ? rec.category : "milestone",
        title,
        summary: typeof rec.summary === "string" ? rec.summary.trim() : "",
        involvedEntryIds: uniqueStringList(rec.involvedEntryIds),
        locationEntryId:
          typeof rec.locationEntryId === "string" && rec.locationEntryId.trim()
            ? rec.locationEntryId.trim()
            : null,
        prerequisiteEventIds: uniqueStringList(rec.prerequisiteEventIds),
        impactSummary: typeof rec.impactSummary === "string" ? rec.impactSummary.trim() : "",
      });
    }
  }

  const facts: TemporalFactSpan[] = [];
  if (Array.isArray(obj.facts)) {
    for (const item of obj.facts) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const factId = typeof rec.factId === "string" ? rec.factId.trim() : "";
      const scopeKey = typeof rec.scopeKey === "string" ? rec.scopeKey.trim() : "";
      const subjectEntryId =
        typeof rec.subjectEntryId === "string" ? rec.subjectEntryId.trim() : "";
      const label = typeof rec.label === "string" ? rec.label.trim() : "";
      if (!factId || !scopeKey || !subjectEntryId || !label) continue;
      facts.push({
        factId,
        scopeKey,
        subjectEntryId,
        relatedEntryId:
          typeof rec.relatedEntryId === "string" && rec.relatedEntryId.trim()
            ? rec.relatedEntryId.trim()
            : null,
        factKind: isValidFactKind(rec.factKind) ? rec.factKind : "knowledge",
        label,
        detail: typeof rec.detail === "string" ? rec.detail.trim() : "",
        startEventId:
          typeof rec.startEventId === "string" && rec.startEventId.trim()
            ? rec.startEventId.trim()
            : null,
        endEventId:
          typeof rec.endEventId === "string" && rec.endEventId.trim()
            ? rec.endEventId.trim()
            : null,
      });
    }
  }

  const bindings: Record<string, StoryTimeBinding> = {};
  if (obj.bindings && typeof obj.bindings === "object") {
    for (const value of Object.values(obj.bindings as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const rec = value as Record<string, unknown>;
      const targetKind =
        rec.targetKind === "scene" || rec.targetKind === "cut" ? rec.targetKind : null;
      const targetId = typeof rec.targetId === "string" ? rec.targetId.trim() : "";
      const scopeKey = typeof rec.scopeKey === "string" ? rec.scopeKey.trim() : "";
      if (!targetKind || !targetId || !scopeKey) continue;
      const bindingKey = makeStoryBindingKey(targetKind, targetId);
      const status: StoryTimeBindingStatus = isValidBindingStatus(rec.status)
        ? rec.status
        : "unset";
      bindings[bindingKey] = {
        bindingKey,
        scopeKey,
        targetKind,
        targetId,
        status,
        eventId:
          status === "confirmed" && typeof rec.eventId === "string" && rec.eventId.trim()
            ? rec.eventId.trim()
            : null,
        phase: isValidPhase(rec.phase) ? rec.phase : "at",
        candidateEventIds: uniqueStringList(rec.candidateEventIds),
        note: typeof rec.note === "string" ? rec.note.trim() : "",
      };
    }
  }

  return normalizeOrdersPerScope({ version: 1, events, facts, bindings });
}

function normalizeOrdersPerScope(doc: StoryTimelineDocument): StoryTimelineDocument {
  const byScope = new Map<string, StoryTimelineEvent[]>();
  for (const ev of doc.events) {
    const list = byScope.get(ev.scopeKey) ?? [];
    list.push(ev);
    byScope.set(ev.scopeKey, list);
  }
  const normalizedEvents: StoryTimelineEvent[] = [];
  for (const list of byScope.values()) {
    list.sort((a, b) => a.order - b.order || a.eventId.localeCompare(b.eventId));
    for (let idx = 0; idx < list.length; idx += 1) {
      const ev = list[idx];
      if (!ev) continue;
      normalizedEvents.push({ ...ev, order: idx });
    }
  }
  return {
    ...doc,
    events: normalizedEvents,
  };
}

export function getScopedStoryEvents(
  doc: StoryTimelineDocument,
  scopeKey: string,
): StoryTimelineEvent[] {
  return doc.events
    .filter((ev) => ev.scopeKey === scopeKey)
    .sort((a, b) => a.order - b.order || a.eventId.localeCompare(b.eventId));
}

export function getScopedTemporalFacts(
  doc: StoryTimelineDocument,
  scopeKey: string,
): TemporalFactSpan[] {
  return doc.facts.filter((fact) => fact.scopeKey === scopeKey);
}

export function hasStoryTimelineConfigured(doc: StoryTimelineDocument, scopeKey: string): boolean {
  return doc.events.some((ev) => ev.scopeKey === scopeKey);
}

export function upsertStoryEvent(
  doc: StoryTimelineDocument,
  input: UpsertStoryEventInput,
): { readonly document: StoryTimelineDocument; readonly event: StoryTimelineEvent | null } {
  const title = input.title.trim();
  const scopeKey = input.scopeKey.trim();
  if (!title || !scopeKey) {
    return { document: doc, event: null };
  }

  const next = cloneStoryTimelineDocument(doc);
  const existingIdx = input.eventId
    ? next.events.findIndex((ev) => ev.eventId === input.eventId)
    : -1;
  const scopedCount = next.events.filter((ev) => ev.scopeKey === scopeKey).length;
  const eventId =
    existingIdx >= 0
      ? (next.events[existingIdx]?.eventId ?? generateStoryTimelineId("ste"))
      : input.eventId?.trim() || generateStoryTimelineId("ste");
  const defaultOrder =
    existingIdx >= 0 ? (next.events[existingIdx]?.order ?? scopedCount) : scopedCount;
  const order =
    typeof input.order === "number" && Number.isFinite(input.order) ? input.order : defaultOrder;

  const created: StoryTimelineEvent = {
    eventId,
    scopeKey,
    order,
    dateLabel: input.dateLabel.trim(),
    eraLabel: input.eraLabel?.trim() ?? "",
    category: input.category,
    title,
    summary: input.summary?.trim() ?? "",
    involvedEntryIds: uniqueStringList(input.involvedEntryIds ?? []),
    locationEntryId: input.locationEntryId?.trim() || null,
    prerequisiteEventIds: uniqueStringList(input.prerequisiteEventIds ?? []).filter(
      (id) => id !== eventId,
    ),
    impactSummary: input.impactSummary?.trim() ?? "",
  };

  if (existingIdx >= 0) {
    next.events[existingIdx] = created;
  } else {
    next.events.push(created);
  }
  const normalized = normalizeOrdersPerScope(next);
  const finalEvent = normalized.events.find((ev) => ev.eventId === created.eventId) ?? created;
  return { document: normalized, event: finalEvent };
}

export function removeStoryEvent(
  doc: StoryTimelineDocument,
  eventId: string,
): StoryTimelineDocument {
  const next = cloneStoryTimelineDocument(doc);
  const events = next.events
    .filter((ev) => ev.eventId !== eventId)
    .map((ev) => ({
      ...ev,
      prerequisiteEventIds: ev.prerequisiteEventIds.filter((id) => id !== eventId),
    }));

  // 削除された出来事を指していた確定バインディングは推測適用せず、安全に曖昧/要再確定へ落とす
  for (const [key, binding] of Object.entries(next.bindings)) {
    if (binding.eventId === eventId) {
      next.bindings[key] = {
        ...binding,
        status: "ambiguous",
        eventId: null,
        candidateEventIds: binding.candidateEventIds.filter((id) => id !== eventId),
        note: binding.note
          ? `${binding.note}（参照していた出来事が削除されたため再確定が必要です）`
          : "参照していた出来事が削除されたため再確定が必要です",
      };
    } else if (binding.candidateEventIds.includes(eventId)) {
      next.bindings[key] = {
        ...binding,
        candidateEventIds: binding.candidateEventIds.filter((id) => id !== eventId),
      };
    }
  }
  return normalizeOrdersPerScope({ ...next, events });
}

export function upsertTemporalFact(
  doc: StoryTimelineDocument,
  input: UpsertTemporalFactInput,
): { readonly document: StoryTimelineDocument; readonly fact: TemporalFactSpan | null } {
  const scopeKey = input.scopeKey.trim();
  const subjectEntryId = input.subjectEntryId.trim();
  const label = input.label.trim();
  if (!scopeKey || !subjectEntryId || !label) {
    return { document: doc, fact: null };
  }

  const next = cloneStoryTimelineDocument(doc);
  const existingIdx = input.factId
    ? next.facts.findIndex((item) => item.factId === input.factId)
    : -1;
  const factId =
    existingIdx >= 0
      ? (next.facts[existingIdx]?.factId ?? generateStoryTimelineId("stf"))
      : input.factId?.trim() || generateStoryTimelineId("stf");

  const created: TemporalFactSpan = {
    factId,
    scopeKey,
    subjectEntryId,
    relatedEntryId: input.relatedEntryId?.trim() || null,
    factKind: input.factKind,
    label,
    detail: input.detail?.trim() ?? "",
    startEventId: input.startEventId?.trim() || null,
    endEventId: input.endEventId?.trim() || null,
  };

  if (existingIdx >= 0) {
    next.facts[existingIdx] = created;
  } else {
    next.facts.push(created);
  }
  return { document: next, fact: created };
}

export function removeTemporalFact(
  doc: StoryTimelineDocument,
  factId: string,
): StoryTimelineDocument {
  const next = cloneStoryTimelineDocument(doc);
  return {
    ...next,
    facts: next.facts.filter((fact) => fact.factId !== factId),
  };
}

export function setStoryTimeBinding(
  doc: StoryTimelineDocument,
  input: SetStoryTimeBindingInput,
): { readonly document: StoryTimelineDocument; readonly binding: StoryTimeBinding | null } {
  const scopeKey = input.scopeKey.trim();
  const targetId = input.targetId.trim();
  if (!scopeKey || !targetId) {
    return { document: doc, binding: null };
  }

  const next = cloneStoryTimelineDocument(doc);
  const bindingKey = makeStoryBindingKey(input.targetKind, targetId);
  const status = input.status;
  const eventId = status === "confirmed" ? input.eventId?.trim() || null : null;
  const effectiveStatus: StoryTimeBindingStatus =
    status === "confirmed" && !eventId ? "unset" : status;

  const binding: StoryTimeBinding = {
    bindingKey,
    scopeKey,
    targetKind: input.targetKind,
    targetId,
    status: effectiveStatus,
    eventId,
    phase: input.phase ?? "at",
    candidateEventIds:
      effectiveStatus === "ambiguous" ? uniqueStringList(input.candidateEventIds ?? []) : [],
    note: input.note?.trim() ?? "",
  };

  next.bindings[bindingKey] = binding;
  return { document: next, binding };
}

export function clearStoryTimeBinding(
  doc: StoryTimelineDocument,
  targetKind: StoryTimeBindingTargetKind,
  targetId: string,
): StoryTimelineDocument {
  const next = cloneStoryTimelineDocument(doc);
  const bindingKey = makeStoryBindingKey(targetKind, targetId);
  delete next.bindings[bindingKey];
  return next;
}

export function computeStoryPointCoord(order: number, phase: StoryPointPhase): number {
  if (phase === "before") return order - 0.25;
  if (phase === "after") return order + 0.25;
  return order;
}

function buildEntryLookup(
  visibleEntries: readonly WorldBibleEntry[],
): Map<string, WorldBibleEntry> {
  const map = new Map<string, WorldBibleEntry>();
  for (const entry of visibleEntries) {
    map.set(entry.entryId, entry);
  }
  return map;
}

function buildEventLookup(scopedEvents: readonly StoryTimelineEvent[]): {
  readonly byId: Map<string, StoryTimelineEvent>;
  readonly orderById: Map<string, number>;
} {
  const byId = new Map<string, StoryTimelineEvent>();
  const orderById = new Map<string, number>();
  for (const ev of scopedEvents) {
    byId.set(ev.eventId, ev);
    orderById.set(ev.eventId, ev.order);
  }
  return { byId, orderById };
}

function evaluateFactAtCoord(
  fact: TemporalFactSpan,
  coord: number,
  eventOrderMap: Map<string, number>,
): "active" | "future" | "ended" | "inverted_span" | "broken_reference" {
  const startOrder =
    fact.startEventId === null ? Number.NEGATIVE_INFINITY : eventOrderMap.get(fact.startEventId);
  const endOrder =
    fact.endEventId === null ? Number.POSITIVE_INFINITY : eventOrderMap.get(fact.endEventId);

  if (startOrder === undefined || endOrder === undefined) {
    return "broken_reference";
  }
  if (startOrder >= endOrder) {
    return "inverted_span";
  }
  if (coord < startOrder) {
    return "future";
  }
  if (coord >= endOrder) {
    return "ended";
  }
  return "active";
}

function buildEvidenceSummaryJa(
  startEvent: StoryTimelineEvent | null,
  endEvent: StoryTimelineEvent | null,
): string {
  const startText = startEvent ? `「${startEvent.title}」から有効` : "物語開始前から有効";
  const endText = endEvent ? `（「${endEvent.title}」で終了・切替）` : "（継続）";
  return `${startText}${endText}`;
}

/**
 * 任意の物語時点（出来事 + 直前/時点/直後）における人物ごとのスナップショットを解決する。
 * 未来の出来事・事実は `futureBlockedFacts` として明示的に分離し、過去場面への混入を防ぐ。
 */
export function resolveStoryPointSnapshot(
  doc: StoryTimelineDocument,
  scopeKey: string,
  eventId: string,
  phase: StoryPointPhase,
  visibleEntries: readonly WorldBibleEntry[],
): ResolvedStoryPointSnapshot | null {
  const scopedEvents = getScopedStoryEvents(doc, scopeKey);
  const { byId, orderById } = buildEventLookup(scopedEvents);
  const anchorEvent = byId.get(eventId);
  if (!anchorEvent) return null;

  const coord = computeStoryPointCoord(anchorEvent.order, phase);
  const entryLookup = buildEntryLookup(visibleEntries);
  const scopedFacts = getScopedTemporalFacts(doc, scopeKey);

  const bySubject = new Map<
    string,
    {
      active: ResolvedTemporalFact[];
      future: ResolvedTemporalFact[];
      ended: ResolvedTemporalFact[];
    }
  >();

  for (const fact of scopedFacts) {
    const relation = evaluateFactAtCoord(fact, coord, orderById);
    const subjectEntry = entryLookup.get(fact.subjectEntryId);
    const relatedEntry = fact.relatedEntryId ? entryLookup.get(fact.relatedEntryId) : null;
    const startEvent = fact.startEventId ? (byId.get(fact.startEventId) ?? null) : null;
    const endEvent = fact.endEventId ? (byId.get(fact.endEventId) ?? null) : null;

    const resolved: ResolvedTemporalFact = {
      fact,
      subjectTitle: subjectEntry?.title ?? "設定記事（未登録）",
      subjectDisambiguationTag: subjectEntry?.disambiguationTag ?? "",
      relatedTitle: relatedEntry?.title ?? null,
      startEvent,
      endEvent,
      evidenceSummaryJa: buildEvidenceSummaryJa(startEvent, endEvent),
      temporalRelation: relation,
    };

    const bucket = bySubject.get(fact.subjectEntryId) ?? {
      active: [],
      future: [],
      ended: [],
    };
    if (relation === "active") {
      bucket.active.push(resolved);
    } else if (relation === "future") {
      bucket.future.push(resolved);
    } else if (relation === "ended") {
      bucket.ended.push(resolved);
    }
    bySubject.set(fact.subjectEntryId, bucket);
  }

  const factKindIndex = (kind: TemporalFactKind): number => TEMPORAL_FACT_KIND_ORDER.indexOf(kind);
  const subjectSnapshots: ResolvedSubjectSnapshot[] = [];
  let totalActiveFacts = 0;
  let totalFutureBlockedFacts = 0;

  for (const [subjectEntryId, bucket] of bySubject.entries()) {
    const entry = entryLookup.get(subjectEntryId);
    bucket.active.sort((a, b) => factKindIndex(a.fact.factKind) - factKindIndex(b.fact.factKind));
    bucket.future.sort((a, b) => factKindIndex(a.fact.factKind) - factKindIndex(b.fact.factKind));
    bucket.ended.sort((a, b) => factKindIndex(a.fact.factKind) - factKindIndex(b.fact.factKind));
    totalActiveFacts += bucket.active.length;
    totalFutureBlockedFacts += bucket.future.length;
    subjectSnapshots.push({
      subjectEntryId,
      subjectTitle: entry?.title ?? "設定記事（未登録）",
      subjectDisambiguationTag: entry?.disambiguationTag ?? "",
      activeFacts: bucket.active,
      futureBlockedFacts: bucket.future,
      endedFacts: bucket.ended,
    });
  }

  subjectSnapshots.sort((a, b) => a.subjectTitle.localeCompare(b.subjectTitle, "ja"));

  const occurredEvents = scopedEvents.filter((ev) => ev.order <= coord);
  const futureEvents = scopedEvents.filter((ev) => ev.order > coord);
  const phaseLabel = STORY_POINT_PHASE_META[phase].shortLabelJa;
  const datePart = anchorEvent.dateLabel ? `${anchorEvent.dateLabel} · ` : "";

  return {
    anchorEvent,
    phase,
    coord,
    pointLabelJa: `${datePart}${anchorEvent.title}（${phaseLabel}）`,
    occurredEvents,
    futureEvents,
    subjectSnapshots,
    totalActiveFacts,
    totalFutureBlockedFacts,
  };
}

function collectCutExceptionsForClip(
  clipId: string,
  clipName: string,
  castingDoc: ShotCastingDocument | null | undefined,
  entryLookup: Map<string, WorldBibleEntry>,
): PreservedCutExceptionSummary[] {
  if (!castingDoc) return [];
  const cutLayer = castingDoc.layers[makeCastingScopeKey("cut", clipId)];
  if (!cutLayer) return [];

  const results: PreservedCutExceptionSummary[] = [];
  const condKeys = Object.keys(SCENE_CONDITION_FIELD_META) as Array<
    keyof typeof SCENE_CONDITION_FIELD_META
  >;
  for (const key of condKeys) {
    const field = cutLayer.conditions[key];
    if (!field || field.mode === "inherit") continue;
    const meta = SCENE_CONDITION_FIELD_META[key];
    const detailJa =
      field.mode === "exclude"
        ? `${meta.labelJa}: 意図的に非適用`
        : `${meta.labelJa}: ${
            key === "locationEntryId"
              ? (entryLookup.get(field.value)?.title ?? field.value)
              : field.value
          }`;
    results.push({
      clipId,
      clipName,
      labelJa: `${CASTING_SCOPE_META.cut.shortLabelJa}（${meta.labelJa}）`,
      mode: field.mode,
      detailJa,
      reason: field.reason,
    });
  }

  for (const member of Object.values(cutLayer.castMembers) as CastMemberAssignment[]) {
    const subjectTitle = entryLookup.get(member.entryId)?.title ?? member.fallbackTitle;
    const fieldPairs: readonly [string, typeof member.ageOrVariant | typeof member.presence][] = [
      ["登場有無", member.presence],
      ["年齢・状態", member.ageOrVariant],
      ["衣装・色", member.costumeOrColor],
      ["持ち物・小物", member.props],
    ];
    for (const [fieldLabel, field] of fieldPairs) {
      if (field.mode === "inherit") continue;
      const valueText =
        field.mode === "exclude"
          ? "意図的除外"
          : typeof field.value === "boolean"
            ? field.value
              ? "登場"
              : "非登場"
            : field.value;
      results.push({
        clipId,
        clipName,
        labelJa: `${subjectTitle}（${fieldLabel}）`,
        mode: field.mode,
        detailJa: `${subjectTitle} / ${fieldLabel}: ${valueText}`,
        reason: field.reason,
      });
    }
  }
  return results;
}

function collectAdoptedVersionsForContext(
  versionDoc: BibleVersionDocument | null | undefined,
  visibleEntries: readonly WorldBibleEntry[],
  context: WorldBibleContext,
  clipId: string,
  sceneId: string | null,
): AdoptedVersionSummary[] {
  if (!versionDoc || versionDoc.adoptions.length === 0) return [];
  const entryLookup = buildEntryLookup(visibleEntries);
  const matching: AdoptedVersionSummary[] = [];

  for (const record of versionDoc.adoptions) {
    const entry = entryLookup.get(record.entryId);
    if (!entry) continue;
    const matchesCut = record.scopeKind === "cut" && record.scopeId === clipId;
    const matchesScene =
      record.scopeKind === "scene" && sceneId !== null && record.scopeId === sceneId;
    const matchesEpisode =
      record.scopeKind === "episode" &&
      Boolean(context.episodeId && record.episodeId === context.episodeId);
    const matchesProject =
      record.scopeKind === "project" &&
      Boolean(context.projectId && record.projectId === context.projectId);
    if (!matchesCut && !matchesScene && !matchesEpisode && !matchesProject) continue;

    const rev = getEntryRevisionById(versionDoc, record.entryId, record.adoptedVersionId);
    matching.push({
      entryId: record.entryId,
      entryTitle: entry.title,
      scopeTitle: record.scopeTitle,
      versionLabel: rev?.label ?? formatVersionLabel(record.adoptedVersionNumber),
      pinned: record.pinned,
      approved: record.approved,
      adoptedReason: record.adoptedReason,
    });
  }
  return matching;
}

/**
 * 1 つの上映カットに対して、3 つの時間軸（上映順・物語上の時点・設定資料の改訂版）を独立解決する。
 * 時点が未定・曖昧な場合は推測で未来/現在を適用せず、確定を促す結果を返す（Ambiguous Time Guard）。
 */
export function resolveCutStoryTimeline(
  doc: StoryTimelineDocument,
  scopeKey: string,
  cut: TimelineCutDescriptor,
  options: {
    readonly visibleEntries: readonly WorldBibleEntry[];
    readonly castingDoc?: ShotCastingDocument | null;
    readonly versionDoc?: BibleVersionDocument | null;
    readonly context: WorldBibleContext;
  },
): ResolvedCutStoryTimeline {
  const scopedEvents = getScopedStoryEvents(doc, scopeKey);
  const { byId } = buildEventLookup(scopedEvents);
  const entryLookup = buildEntryLookup(options.visibleEntries);

  const sceneId = options.castingDoc?.clipToSceneMap[cut.clipId] ?? null;
  const sceneTitle =
    sceneId && options.castingDoc
      ? (options.castingDoc.scenes.find((s) => s.sceneId === sceneId)?.title ?? null)
      : null;

  const adoptedVersions = collectAdoptedVersionsForContext(
    options.versionDoc,
    options.visibleEntries,
    options.context,
    cut.clipId,
    sceneId,
  );
  const cutExceptions = collectCutExceptionsForClip(
    cut.clipId,
    cut.clipName,
    options.castingDoc,
    entryLookup,
  );

  // 年表を使わない作品では既存編集へノイズを出さない（後方互換）
  if (scopedEvents.length === 0) {
    return {
      cut,
      playbackOrder: cut.orderIndex + 1,
      sceneId,
      sceneTitle,
      bindingSource: "none",
      binding: null,
      resolutionStatus: "not_used",
      requiresConfirmation: false,
      confirmationPromptJa: null,
      candidateEvents: [],
      snapshot: null,
      adoptedVersions,
      cutExceptions,
    };
  }

  const cutBinding = doc.bindings[makeStoryBindingKey("cut", cut.clipId)] ?? null;
  const sceneBinding = sceneId
    ? (doc.bindings[makeStoryBindingKey("scene", sceneId)] ?? null)
    : null;
  const activeBinding =
    cutBinding && cutBinding.scopeKey === scopeKey
      ? cutBinding
      : sceneBinding && sceneBinding.scopeKey === scopeKey
        ? sceneBinding
        : null;
  const bindingSource: "cut" | "scene" | "none" =
    cutBinding && cutBinding.scopeKey === scopeKey
      ? "cut"
      : sceneBinding && sceneBinding.scopeKey === scopeKey
        ? "scene"
        : "none";

  if (!activeBinding || activeBinding.status === "unset") {
    return {
      cut,
      playbackOrder: cut.orderIndex + 1,
      sceneId,
      sceneTitle,
      bindingSource,
      binding: activeBinding,
      resolutionStatus: "unset",
      requiresConfirmation: true,
      confirmationPromptJa:
        "時点が未定です — 推測で現在・未来の設定を適用していません。年表のどの出来事・時点に置くか確定してください。",
      candidateEvents: scopedEvents,
      snapshot: null,
      adoptedVersions,
      cutExceptions,
    };
  }

  if (activeBinding.status === "ambiguous") {
    const candidates = activeBinding.candidateEventIds
      .map((id) => byId.get(id))
      .filter((ev): ev is StoryTimelineEvent => ev !== undefined);
    const effectiveCandidates = candidates.length > 0 ? candidates : scopedEvents;
    return {
      cut,
      playbackOrder: cut.orderIndex + 1,
      sceneId,
      sceneTitle,
      bindingSource,
      binding: activeBinding,
      resolutionStatus: "ambiguous",
      requiresConfirmation: true,
      confirmationPromptJa:
        candidates.length > 0
          ? `時点が曖昧です（候補 ${candidates.length} 件）— 推測で未来や現在の設定を適用していません。年表のどの出来事・時点に置くか確定してください。`
          : "時点が曖昧です — 推測で未来や現在の設定を適用していません。年表のどの出来事・時点に置くか確定してください。",
      candidateEvents: effectiveCandidates,
      snapshot: null,
      adoptedVersions,
      cutExceptions,
    };
  }

  // status === "confirmed" だが参照先イベントが存在しない場合も安全に再確定要求へ倒す
  const snapshot = activeBinding.eventId
    ? resolveStoryPointSnapshot(
        doc,
        scopeKey,
        activeBinding.eventId,
        activeBinding.phase,
        options.visibleEntries,
      )
    : null;

  if (!snapshot) {
    return {
      cut,
      playbackOrder: cut.orderIndex + 1,
      sceneId,
      sceneTitle,
      bindingSource,
      binding: activeBinding,
      resolutionStatus: "ambiguous",
      requiresConfirmation: true,
      confirmationPromptJa:
        "参照していた出来事が見つかりません — 推測で最新設定を適用していません。年表のどの出来事・時点に置くか再確定してください。",
      candidateEvents: scopedEvents,
      snapshot: null,
      adoptedVersions,
      cutExceptions,
    };
  }

  return {
    cut,
    playbackOrder: cut.orderIndex + 1,
    sceneId,
    sceneTitle,
    bindingSource,
    binding: activeBinding,
    resolutionStatus: "confirmed",
    requiresConfirmation: false,
    confirmationPromptJa: null,
    candidateEvents: [],
    snapshot,
    adoptedVersions,
    cutExceptions,
  };
}

function buildReorderedDocument(
  doc: StoryTimelineDocument,
  scopeKey: string,
  eventId: string,
  targetOrder: number,
): {
  readonly nextDoc: StoryTimelineDocument;
  readonly fromOrder: number;
  readonly toOrder: number;
  readonly event: StoryTimelineEvent | null;
} {
  const scoped = getScopedStoryEvents(doc, scopeKey);
  const fromOrder = scoped.findIndex((ev) => ev.eventId === eventId);
  if (fromOrder < 0) {
    return { nextDoc: doc, fromOrder: -1, toOrder: -1, event: null };
  }
  const toOrder = Math.max(0, Math.min(scoped.length - 1, Math.round(targetOrder)));
  const movedEvent = scoped[fromOrder] ?? null;
  if (!movedEvent || fromOrder === toOrder) {
    return { nextDoc: doc, fromOrder, toOrder, event: movedEvent };
  }

  const reordered = [...scoped];
  const [removed] = reordered.splice(fromOrder, 1);
  if (removed) {
    reordered.splice(toOrder, 0, removed);
  }
  const updatedScoped = reordered.map((ev, idx) => ({ ...ev, order: idx }));
  const otherEvents = doc.events.filter((ev) => ev.scopeKey !== scopeKey);
  const nextDoc: StoryTimelineDocument = {
    ...cloneStoryTimelineDocument(doc),
    events: [...otherEvents, ...updatedScoped],
  };
  return { nextDoc, fromOrder, toOrder, event: movedEvent };
}

function detectReorderedContradictions(
  nextDoc: StoryTimelineDocument,
  scopeKey: string,
  visibleEntries: readonly WorldBibleEntry[],
  affectedTargets: readonly ReorderAffectedTarget[],
): StoryTimelineContradiction[] {
  const contradictions: StoryTimelineContradiction[] = [];
  const scopedEvents = getScopedStoryEvents(nextDoc, scopeKey);
  const scopedFacts = getScopedTemporalFacts(nextDoc, scopeKey);
  const { byId, orderById } = buildEventLookup(scopedEvents);
  const entryLookup = buildEntryLookup(visibleEntries);

  // 1. 有効期間の逆転（startOrder >= endOrder）
  for (const fact of scopedFacts) {
    if (!fact.startEventId || !fact.endEventId) continue;
    const startOrder = orderById.get(fact.startEventId);
    const endOrder = orderById.get(fact.endEventId);
    if (startOrder === undefined || endOrder === undefined) continue;
    if (startOrder >= endOrder) {
      const subjectTitle = entryLookup.get(fact.subjectEntryId)?.title ?? "対象設定";
      const startTitle = byId.get(fact.startEventId)?.title ?? "開始出来事";
      const endTitle = byId.get(fact.endEventId)?.title ?? "終了出来事";
      const kindLabel = TEMPORAL_FACT_KIND_META[fact.factKind].shortLabelJa;
      contradictions.push({
        id: `inv_${fact.factId}`,
        kind: "inverted_span",
        severity: "error",
        titleJa: `${subjectTitle}の${kindLabel}「${fact.label}」の有効期間が逆転します`,
        detailJa: `開始出来事「${startTitle}」が終了出来事「${endTitle}」より後（または同時）になり、この状態が一度も成立しなくなります。`,
        relatedEventIds: [fact.startEventId, fact.endEventId],
        relatedTargetLabels: affectedTargets.map((t) => t.targetLabel),
      });
    }
  }

  // 2. 前提となる出来事との前後逆転（prerequisiteEventIds）
  for (const ev of scopedEvents) {
    for (const prereqId of ev.prerequisiteEventIds) {
      const prereq = byId.get(prereqId);
      if (!prereq) continue;
      if (ev.order <= prereq.order) {
        contradictions.push({
          id: `pre_${ev.eventId}_${prereqId}`,
          kind: "prerequisite_violation",
          severity: "error",
          titleJa: `出来事「${ev.title}」が前提の「${prereq.title}」より前になります`,
          detailJa: `「${ev.title}」は「${prereq.title}」の後に起こる前提ですが、順序変更により前後が逆転します。`,
          relatedEventIds: [ev.eventId, prereqId],
          relatedTargetLabels: affectedTargets.map((t) => t.targetLabel),
        });
      }
    }
  }

  // 3. 排他属性（所属・衣装・年齢・同ペア関係）の同時重複
  const factInterval = (fact: TemporalFactSpan): [number, number] | null => {
    const start =
      fact.startEventId === null ? Number.NEGATIVE_INFINITY : orderById.get(fact.startEventId);
    const end =
      fact.endEventId === null ? Number.POSITIVE_INFINITY : orderById.get(fact.endEventId);
    if (start === undefined || end === undefined || start >= end) return null;
    return [start, end];
  };

  for (let i = 0; i < scopedFacts.length; i += 1) {
    const a = scopedFacts[i];
    if (!a) continue;
    const metaA = TEMPORAL_FACT_KIND_META[a.factKind];
    if (!metaA.exclusivePerSubject && !metaA.exclusivePerRelatedPair) continue;
    const rangeA = factInterval(a);
    if (!rangeA) continue;

    for (let j = i + 1; j < scopedFacts.length; j += 1) {
      const b = scopedFacts[j];
      if (!b || b.subjectEntryId !== a.subjectEntryId || b.factKind !== a.factKind) continue;
      if (metaA.exclusivePerRelatedPair && a.relatedEntryId !== b.relatedEntryId) continue;
      const rangeB = factInterval(b);
      if (!rangeB) continue;

      const overlapStart = Math.max(rangeA[0], rangeB[0]);
      const overlapEnd = Math.min(rangeA[1], rangeB[1]);
      if (overlapStart < overlapEnd) {
        const subjectTitle = entryLookup.get(a.subjectEntryId)?.title ?? "対象設定";
        contradictions.push({
          id: `ovl_${a.factId}_${b.factId}`,
          kind: "overlapping_exclusive_state",
          severity: "warning",
          titleJa: `${subjectTitle}の${metaA.shortLabelJa}が同時重複する可能性があります`,
          detailJa: `「${a.label}」と「${b.label}」の有効期間が重なり、同じ時点で 2 つの${metaA.shortLabelJa}が同時に有効になります。`,
          relatedEventIds: [a.startEventId, a.endEventId, b.startEventId, b.endEventId].filter(
            (id): id is string => Boolean(id),
          ),
          relatedTargetLabels: affectedTargets.map((t) => t.targetLabel),
        });
      }
    }
  }

  // 4. 確定済み場面・カットにおける知識・所属の変化警告
  for (const target of affectedTargets) {
    const knowledgeShifts = [...target.gainedFacts, ...target.lostFacts].filter(
      (f) => f.fact.factKind === "knowledge" || f.fact.factKind === "affiliation",
    );
    if (knowledgeShifts.length > 0) {
      const gainedNames = target.gainedFacts.map((f) => `＋${f.fact.label}`);
      const lostNames = target.lostFacts.map((f) => `－${f.fact.label}`);
      contradictions.push({
        id: `ksh_${target.bindingKey}`,
        kind: "knowledge_timeline_shift",
        severity: "warning",
        titleJa: `「${target.targetLabel}」で人物の知識・所属が変化します`,
        detailJa: `順序変更により「${target.targetLabel}」の解決内容が変わります（${[...gainedNames, ...lostNames].join(" / ")}）。セリフや演出と矛盾しないか確認してください。`,
        relatedEventIds: [],
        relatedTargetLabels: [target.targetLabel],
      });
    }
  }

  return contradictions;
}

/**
 * 出来事の順序を変更する前に、影響する場面・カット、矛盾の可能性、
 * および勝手に書き換わらない承認固定版（#509）・カット固有例外（#508）を一覧プレビューする。
 */
export function previewStoryEventReorder(
  doc: StoryTimelineDocument,
  scopeKey: string,
  eventId: string,
  targetOrder: number,
  options: {
    readonly visibleEntries: readonly WorldBibleEntry[];
    readonly cuts?: readonly TimelineCutDescriptor[];
    readonly castingDoc?: ShotCastingDocument | null;
    readonly versionDoc?: BibleVersionDocument | null;
  },
): StoryEventReorderPreview | null {
  const { nextDoc, fromOrder, toOrder, event } = buildReorderedDocument(
    doc,
    scopeKey,
    eventId,
    targetOrder,
  );
  if (!event || fromOrder < 0) return null;

  const entryLookup = buildEntryLookup(options.visibleEntries);
  const cutNameById = new Map<string, string>();
  for (const cut of options.cuts ?? []) {
    cutNameById.set(cut.clipId, cut.clipName);
  }
  const sceneTitleById = new Map<string, string>();
  for (const scene of options.castingDoc?.scenes ?? []) {
    sceneTitleById.set(scene.sceneId, scene.title);
  }

  const affectedTargets: ReorderAffectedTarget[] = [];
  const bindings = Object.values(doc.bindings).filter(
    (b) => b.scopeKey === scopeKey && b.status === "confirmed" && b.eventId,
  );

  for (const binding of bindings) {
    if (!binding.eventId) continue;
    const beforeSnap = resolveStoryPointSnapshot(
      doc,
      scopeKey,
      binding.eventId,
      binding.phase,
      options.visibleEntries,
    );
    const afterSnap = resolveStoryPointSnapshot(
      nextDoc,
      scopeKey,
      binding.eventId,
      binding.phase,
      options.visibleEntries,
    );
    if (!beforeSnap || !afterSnap) continue;

    const beforeFacts = beforeSnap.subjectSnapshots.flatMap((s) => s.activeFacts);
    const afterFacts = afterSnap.subjectSnapshots.flatMap((s) => s.activeFacts);
    const beforeIds = new Set(beforeFacts.map((f) => f.fact.factId));
    const afterIds = new Set(afterFacts.map((f) => f.fact.factId));

    const gainedFacts = afterFacts.filter((f) => !beforeIds.has(f.fact.factId));
    const lostFacts = beforeFacts.filter((f) => !afterIds.has(f.fact.factId));
    const anchorMoved = binding.eventId === eventId;

    if (anchorMoved || gainedFacts.length > 0 || lostFacts.length > 0) {
      const targetLabel =
        binding.targetKind === "cut"
          ? (cutNameById.get(binding.targetId) ?? "対象カット")
          : (sceneTitleById.get(binding.targetId) ?? "対象場面");
      affectedTargets.push({
        bindingKey: binding.bindingKey,
        targetKind: binding.targetKind,
        targetId: binding.targetId,
        targetLabel,
        storyPointLabelJa: afterSnap.pointLabelJa,
        anchorMoved,
        gainedFacts,
        lostFacts,
      });
    }
  }

  const contradictions =
    fromOrder === toOrder
      ? []
      : detectReorderedContradictions(nextDoc, scopeKey, options.visibleEntries, affectedTargets);

  // 勝手に変更されない保護対象（#509 承認済み固定版・#508 カット固有例外）を集計して明示する
  const preservedPinnedVersions: PreservedPinnedVersionInfo[] = [];
  if (options.versionDoc) {
    for (const record of options.versionDoc.adoptions) {
      if (!record.pinned) continue;
      const entry = entryLookup.get(record.entryId);
      if (!entry) continue;
      const rev = getEntryRevisionById(options.versionDoc, record.entryId, record.adoptedVersionId);
      preservedPinnedVersions.push({
        entryId: record.entryId,
        entryTitle: entry.title,
        scopeTitle: record.scopeTitle,
        versionLabel: rev?.label ?? formatVersionLabel(record.adoptedVersionNumber),
      });
    }
  }

  const preservedCastingExceptions: PreservedCutExceptionSummary[] = [];
  if (options.castingDoc) {
    for (const cut of options.cuts ?? []) {
      preservedCastingExceptions.push(
        ...collectCutExceptionsForClip(cut.clipId, cut.clipName, options.castingDoc, entryLookup),
      );
    }
  }

  const errorCount = contradictions.filter((c) => c.severity === "error").length;
  const warningCount = contradictions.filter((c) => c.severity === "warning").length;

  return {
    eventId,
    eventTitle: event.title,
    fromOrder,
    toOrder,
    isNoOp: fromOrder === toOrder,
    reorderedEvents: getScopedStoryEvents(nextDoc, scopeKey),
    affectedTargets,
    contradictions,
    errorCount,
    warningCount,
    hasContradictions: contradictions.length > 0,
    preservedPinnedVersions,
    preservedCastingExceptions,
  };
}

/**
 * 出来事の順序を確定適用する。
 * 純粋関数として StoryTimelineDocument のみ更新するため、#509 の固定版や #508 のカット例外は構造上一切変更しない。
 */
export function reorderStoryEvent(
  doc: StoryTimelineDocument,
  scopeKey: string,
  eventId: string,
  targetOrder: number,
): StoryTimelineDocument {
  return buildReorderedDocument(doc, scopeKey, eventId, targetOrder).nextDoc;
}

/**
 * 2 つのカットを比較し、上映順と物語順の逆転（回想構成）および人物ごとの知識・所属・衣装の差分を返す。
 */
export function compareCutStoryStates(
  cutA: ResolvedCutStoryTimeline,
  cutB: ResolvedCutStoryTimeline,
): ResolvedCutComparison {
  const coordA = cutA.snapshot?.coord ?? null;
  const coordB = cutB.snapshot?.coord ?? null;

  let isFlashbackInversion = false;
  let orderRelationSummaryJa = "いずれかのカットの物語時点が未確定のため時系列比較はできません。";

  if (coordA !== null && coordB !== null) {
    const playbackDiff = cutA.playbackOrder - cutB.playbackOrder;
    const storyDiff = coordA - coordB;
    isFlashbackInversion =
      (playbackDiff < 0 && storyDiff > 0) || (playbackDiff > 0 && storyDiff < 0);

    if (isFlashbackInversion) {
      orderRelationSummaryJa =
        "上映順と物語上の時系列が逆転しています（回想・先出し構成）。各カットは当時の状態だけを独立保持しています。";
    } else if (storyDiff === 0) {
      orderRelationSummaryJa = "2 つのカットは物語上の同じ時点に配置されています。";
    } else if (storyDiff < 0) {
      orderRelationSummaryJa = `「${cutA.cut.clipName}」のほうが物語上の過去時点です。`;
    } else {
      orderRelationSummaryJa = `「${cutB.cut.clipName}」のほうが物語上の過去時点です。`;
    }
  }

  const subjects = new Map<
    string,
    {
      title: string;
      aFacts: readonly ResolvedTemporalFact[];
      bFacts: readonly ResolvedTemporalFact[];
    }
  >();

  for (const snap of cutA.snapshot?.subjectSnapshots ?? []) {
    subjects.set(snap.subjectEntryId, {
      title: snap.subjectTitle,
      aFacts: snap.activeFacts,
      bFacts: [],
    });
  }
  for (const snap of cutB.snapshot?.subjectSnapshots ?? []) {
    const existing = subjects.get(snap.subjectEntryId);
    if (existing) {
      subjects.set(snap.subjectEntryId, { ...existing, bFacts: snap.activeFacts });
    } else {
      subjects.set(snap.subjectEntryId, {
        title: snap.subjectTitle,
        aFacts: [],
        bFacts: snap.activeFacts,
      });
    }
  }

  const subjectDiffs: CutComparisonSubjectDiff[] = [];
  for (const [subjectEntryId, item] of subjects.entries()) {
    const aIds = new Set(item.aFacts.map((f) => f.fact.factId));
    const bIds = new Set(item.bFacts.map((f) => f.fact.factId));
    subjectDiffs.push({
      subjectEntryId,
      subjectTitle: item.title,
      onlyInCutA: item.aFacts.filter((f) => !bIds.has(f.fact.factId)),
      onlyInCutB: item.bFacts.filter((f) => !aIds.has(f.fact.factId)),
      sharedInBoth: item.aFacts.filter((f) => bIds.has(f.fact.factId)),
    });
  }
  subjectDiffs.sort((a, b) => a.subjectTitle.localeCompare(b.subjectTitle, "ja"));

  return {
    cutA,
    cutB,
    isFlashbackInversion,
    orderRelationSummaryJa,
    subjectDiffs,
  };
}
