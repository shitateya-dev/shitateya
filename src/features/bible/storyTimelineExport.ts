import {
  STORY_EVENT_CATEGORY_META,
  STORY_EVENT_CATEGORY_ORDER,
  type StoryEventCategory,
  type StoryTimelineEvent,
  TEMPORAL_FACT_KIND_META,
  TEMPORAL_FACT_KIND_ORDER,
  type TemporalFactKind,
  type TemporalFactSpan,
} from "./storyTimelineEngine";
import type { WorldBibleEntry } from "./worldBibleEngine";

export const STORY_TIMELINE_PACK_FORMAT = "shitateya-story-timeline" as const;
export const STORY_TIMELINE_PACK_VERSION = 1 as const;
export const CSV_UTF8_BOM = "\uFEFF";

export type StoryTimelineExportFormat = "markdown" | "csv" | "json";
export type StoryTimelineImportPolicy = "skip" | "overwrite" | "add_only";

const VALID_EVENT_CATEGORIES = new Set<string>(STORY_EVENT_CATEGORY_ORDER);
const VALID_FACT_KINDS = new Set<string>(TEMPORAL_FACT_KIND_ORDER);
const FORMULA_PREFIX_CHARS = new Set(["=", "+", "-", "@", "\t", "\r"]);

function stripControlChars(raw: string, preserveCsvWhitespace = false): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (preserveCsvWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      out += raw[i];
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    out += raw[i];
  }
  return out;
}

function cleanText(value: unknown): { readonly text: string; readonly corrected: boolean } {
  if (typeof value !== "string") {
    return { text: "", corrected: value !== undefined && value !== null };
  }
  const stripped = stripControlChars(value, false).trim();
  return {
    text: stripped,
    corrected: stripped !== value.trim(),
  };
}

function normalizeKey(raw: string): string {
  return stripControlChars(raw, false).trim().toLowerCase();
}

function escapeMarkdownCell(raw: string): string {
  return stripControlChars(raw, false).trim().replaceAll("|", "\\|").replaceAll("\n", " ");
}

/**
 * CSV セルを安全にエスケープする（UTF-8 BOM と併用）。
 * 数式注入の起点になりうる文字（=, +, -, @, \t, \r）は先頭に単一引用符を付けて無害化する。
 */
export function escapeCsvCell(raw: string): string {
  const cleaned = stripControlChars(raw, true);
  const needsFormulaGuard = cleaned.length > 0 && FORMULA_PREFIX_CHARS.has(cleaned[0] ?? "");
  const guarded = needsFormulaGuard ? `'${cleaned}` : cleaned;
  const needsQuotes =
    guarded.includes(",") ||
    guarded.includes('"') ||
    guarded.includes("\n") ||
    guarded.includes("\r") ||
    guarded.includes("\t");
  if (!needsQuotes) return guarded;
  return `"${guarded.replaceAll('"', '""')}"`;
}

export interface StoryTimelineFilterParams {
  readonly query: string;
  readonly eventCategory: "all" | StoryEventCategory;
  readonly factKind: "all" | TemporalFactKind;
}

export interface StoryTimelineFilterResult {
  readonly isFiltering: boolean;
  readonly filteredEvents: StoryTimelineEvent[];
  readonly filteredFacts: TemporalFactSpan[];
  readonly totalEvents: number;
  readonly totalFacts: number;
}

export function filterStoryTimeline(params: {
  readonly events: readonly StoryTimelineEvent[];
  readonly facts: readonly TemporalFactSpan[];
  readonly entryLookup: ReadonlyMap<string, WorldBibleEntry>;
  readonly filter: StoryTimelineFilterParams;
}): StoryTimelineFilterResult {
  const lowerQuery = params.filter.query.trim().toLowerCase();
  const isFiltering =
    Boolean(lowerQuery) ||
    params.filter.eventCategory !== "all" ||
    params.filter.factKind !== "all";

  const eventById = new Map<string, StoryTimelineEvent>();
  for (const ev of params.events) {
    eventById.set(ev.eventId, ev);
  }

  const filteredEvents = params.events.filter((ev) => {
    if (params.filter.eventCategory !== "all" && ev.category !== params.filter.eventCategory) {
      return false;
    }
    if (lowerQuery) {
      const catLabel = STORY_EVENT_CATEGORY_META[ev.category].labelJa;
      const involvedNames = ev.involvedEntryIds
        .map((id) => params.entryLookup.get(id)?.title ?? "")
        .join(" ");
      const locName = ev.locationEntryId
        ? (params.entryLookup.get(ev.locationEntryId)?.title ?? "")
        : "";
      const haystack = [
        ev.title,
        ev.dateLabel,
        ev.eraLabel,
        ev.summary,
        catLabel,
        involvedNames,
        locName,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(lowerQuery)) return false;
    }
    return true;
  });

  const filteredFacts = params.facts.filter((fact) => {
    if (params.filter.factKind !== "all" && fact.factKind !== params.filter.factKind) {
      return false;
    }
    if (lowerQuery) {
      const kindLabel = TEMPORAL_FACT_KIND_META[fact.factKind].labelJa;
      const subj = params.entryLookup.get(fact.subjectEntryId)?.title ?? "";
      const rel = fact.relatedEntryId
        ? (params.entryLookup.get(fact.relatedEntryId)?.title ?? "")
        : "";
      const startTitle = fact.startEventId ? (eventById.get(fact.startEventId)?.title ?? "") : "";
      const endTitle = fact.endEventId ? (eventById.get(fact.endEventId)?.title ?? "") : "";
      const haystack = [fact.label, fact.detail, kindLabel, subj, rel, startTitle, endTitle]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(lowerQuery)) return false;
    }
    return true;
  });

  return {
    isFiltering,
    filteredEvents,
    filteredFacts,
    totalEvents: params.events.length,
    totalFacts: params.facts.length,
  };
}

export interface StoryTimelinePackEvent {
  readonly order: number;
  readonly dateLabel: string;
  readonly eraLabel: string;
  readonly category: StoryEventCategory;
  readonly categoryLabel: string;
  readonly title: string;
  readonly summary: string;
  readonly involvedTitles: string[];
  readonly locationTitle: string | null;
}

export interface StoryTimelinePackFact {
  readonly subjectTitle: string;
  readonly relatedTitle: string | null;
  readonly factKind: TemporalFactKind;
  readonly factKindLabel: string;
  readonly label: string;
  readonly detail: string;
  readonly startEventTitle: string | null;
  readonly endEventTitle: string | null;
}

export interface StoryTimelinePack {
  readonly format: typeof STORY_TIMELINE_PACK_FORMAT;
  readonly version: typeof STORY_TIMELINE_PACK_VERSION;
  readonly exportedAtIso: string;
  readonly events: StoryTimelinePackEvent[];
  readonly facts: StoryTimelinePackFact[];
}

/**
 * 内部識別子（evt_/fact_/wb_/cut_/scene_/rev_ 等）を含まない年表共有パックを生成する。
 */
export function buildStoryTimelinePack(params: {
  readonly events: readonly StoryTimelineEvent[];
  readonly facts: readonly TemporalFactSpan[];
  readonly entryLookup: ReadonlyMap<string, WorldBibleEntry>;
  readonly allEventsForLabels?: readonly StoryTimelineEvent[];
  readonly nowIso?: string;
}): StoryTimelinePack {
  const labelEvents = params.allEventsForLabels ?? params.events;
  const eventTitleById = new Map<string, string>();
  for (const ev of labelEvents) {
    eventTitleById.set(ev.eventId, stripControlChars(ev.title, false).trim());
  }

  const events: StoryTimelinePackEvent[] = params.events.map((ev, idx) => ({
    order: idx + 1,
    dateLabel: stripControlChars(ev.dateLabel, false).trim(),
    eraLabel: stripControlChars(ev.eraLabel, false).trim(),
    category: VALID_EVENT_CATEGORIES.has(ev.category) ? ev.category : "milestone",
    categoryLabel: STORY_EVENT_CATEGORY_META[ev.category].labelJa,
    title: stripControlChars(ev.title, false).trim(),
    summary: stripControlChars(ev.summary, false).trim(),
    involvedTitles: ev.involvedEntryIds
      .map((id) => params.entryLookup.get(id)?.title)
      .filter((t): t is string => Boolean(t))
      .map((t) => stripControlChars(t, false).trim()),
    locationTitle: ev.locationEntryId
      ? stripControlChars(params.entryLookup.get(ev.locationEntryId)?.title ?? "", false).trim() ||
        null
      : null,
  }));

  const facts: StoryTimelinePackFact[] = params.facts.map((fact) => ({
    subjectTitle: stripControlChars(
      params.entryLookup.get(fact.subjectEntryId)?.title ?? "",
      false,
    ).trim(),
    relatedTitle: fact.relatedEntryId
      ? stripControlChars(params.entryLookup.get(fact.relatedEntryId)?.title ?? "", false).trim() ||
        null
      : null,
    factKind: VALID_FACT_KINDS.has(fact.factKind) ? fact.factKind : "condition",
    factKindLabel: TEMPORAL_FACT_KIND_META[fact.factKind].labelJa,
    label: stripControlChars(fact.label, false).trim(),
    detail: stripControlChars(fact.detail, false).trim(),
    startEventTitle: fact.startEventId ? (eventTitleById.get(fact.startEventId) ?? null) : null,
    endEventTitle: fact.endEventId ? (eventTitleById.get(fact.endEventId) ?? null) : null,
  }));

  return {
    format: STORY_TIMELINE_PACK_FORMAT,
    version: STORY_TIMELINE_PACK_VERSION,
    exportedAtIso: params.nowIso ?? new Date().toISOString(),
    events,
    facts,
  };
}

export function exportStoryTimelineJson(params: {
  readonly events: readonly StoryTimelineEvent[];
  readonly facts: readonly TemporalFactSpan[];
  readonly entryLookup: ReadonlyMap<string, WorldBibleEntry>;
  readonly allEventsForLabels?: readonly StoryTimelineEvent[];
  readonly nowIso?: string;
}): string {
  return JSON.stringify(buildStoryTimelinePack(params), null, 2);
}

export function exportStoryTimelineMarkdown(params: {
  readonly events: readonly StoryTimelineEvent[];
  readonly facts: readonly TemporalFactSpan[];
  readonly entryLookup: ReadonlyMap<string, WorldBibleEntry>;
  readonly allEventsForLabels?: readonly StoryTimelineEvent[];
}): string {
  const pack = buildStoryTimelinePack(params);
  const lines: string[] = [
    "# 年表・時系列 一覧",
    "",
    `- 出来事数: ${pack.events.length}`,
    `- 状態・知識履歴数: ${pack.facts.length}`,
    "",
    "## 出来事一覧",
    "",
    "| 順序 | 時期 | 時代・章 | 種別 | 見出し | 要約 | 関連設定 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  if (pack.events.length === 0) {
    lines.push("| - | （該当なし） | - | - | - | - | - |");
  } else {
    for (const ev of pack.events) {
      lines.push(
        `| #${ev.order} | ${escapeMarkdownCell(ev.dateLabel)} | ${escapeMarkdownCell(ev.eraLabel || "-")} | ${escapeMarkdownCell(ev.categoryLabel)} | ${escapeMarkdownCell(ev.title)} | ${escapeMarkdownCell(ev.summary || "-")} | ${escapeMarkdownCell(ev.involvedTitles.join("・") || "-")} |`,
      );
    }
  }

  lines.push(
    "",
    "## 有効期間付き状態・知識履歴",
    "",
    "| 対象設定 | 種別 | 内容 | 関連相手 | 開始出来事 | 終了出来事 | 補足 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );

  if (pack.facts.length === 0) {
    lines.push("| （該当なし） | - | - | - | - | - | - |");
  } else {
    for (const fact of pack.facts) {
      lines.push(
        `| ${escapeMarkdownCell(fact.subjectTitle || "未指定")} | ${escapeMarkdownCell(fact.factKindLabel)} | ${escapeMarkdownCell(fact.label)} | ${escapeMarkdownCell(fact.relatedTitle ?? "-")} | ${escapeMarkdownCell(fact.startEventTitle ?? "開始前")} | ${escapeMarkdownCell(fact.endEventTitle ?? "継続")} | ${escapeMarkdownCell(fact.detail || "-")} |`,
      );
    }
  }

  return lines.join("\n");
}

export function exportStoryTimelineCsv(params: {
  readonly events: readonly StoryTimelineEvent[];
  readonly facts: readonly TemporalFactSpan[];
  readonly entryLookup: ReadonlyMap<string, WorldBibleEntry>;
  readonly allEventsForLabels?: readonly StoryTimelineEvent[];
}): string {
  const pack = buildStoryTimelinePack(params);
  const rows: string[] = [
    [
      "区分",
      "順序・対象",
      "作中時期",
      "種別",
      "見出し・内容",
      "要約・補足",
      "関連設定",
      "開始・終了出来事",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];

  for (const ev of pack.events) {
    rows.push(
      [
        "出来事",
        `#${ev.order}`,
        ev.dateLabel,
        ev.categoryLabel,
        ev.title,
        ev.summary,
        ev.involvedTitles.join("・"),
        ev.locationTitle ?? "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const fact of pack.facts) {
    const span = `${fact.startEventTitle ?? "開始前"} 〜 ${fact.endEventTitle ?? "継続"}`;
    rows.push(
      [
        "状態履歴",
        fact.subjectTitle,
        "",
        fact.factKindLabel,
        fact.label,
        fact.detail,
        fact.relatedTitle ?? "",
        span,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  return `${CSV_UTF8_BOM}${rows.join("\r\n")}`;
}

export function exportStoryTimelineContent(
  format: StoryTimelineExportFormat,
  params: {
    readonly events: readonly StoryTimelineEvent[];
    readonly facts: readonly TemporalFactSpan[];
    readonly entryLookup: ReadonlyMap<string, WorldBibleEntry>;
    readonly allEventsForLabels?: readonly StoryTimelineEvent[];
  },
): string {
  if (format === "markdown") return exportStoryTimelineMarkdown(params);
  if (format === "csv") return exportStoryTimelineCsv(params);
  return exportStoryTimelineJson(params);
}

export interface PlannedEventImport {
  readonly existingEventId?: string;
  readonly title: string;
  readonly dateLabel: string;
  readonly eraLabel: string;
  readonly category: StoryEventCategory;
  readonly summary: string;
  readonly involvedEntryIds: string[];
  readonly locationEntryId: string | null;
}

export interface PlannedFactImport {
  readonly existingFactId?: string;
  readonly subjectEntryId: string;
  readonly relatedEntryId: string | null;
  readonly factKind: TemporalFactKind;
  readonly label: string;
  readonly detail: string;
  readonly startEventTitle: string | null;
  readonly endEventTitle: string | null;
}

export interface StoryTimelineImportStats {
  readonly addedEvents: number;
  readonly updatedEvents: number;
  readonly skippedEvents: number;
  readonly addedFacts: number;
  readonly updatedFacts: number;
  readonly skippedFacts: number;
  readonly correctedCount: number;
  readonly unknownNames: string[];
}

export interface StoryTimelineImportPlan {
  readonly ok: true;
  readonly eventsToUpsert: PlannedEventImport[];
  readonly factsToUpsert: PlannedFactImport[];
  readonly stats: StoryTimelineImportStats;
}

export interface StoryTimelineImportError {
  readonly ok: false;
  readonly errorMessage: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 年表共有パック JSON を検証・サニタイズし、現在の正本設定・既存年表に対する取り込み計画を組み立てる。
 * 破損 JSON・未対応形式・未知種別・未登録設定でも例外を投げず安全に処理する。
 */
export function planStoryTimelineImport(params: {
  readonly rawJson: string;
  readonly visibleEntries: readonly WorldBibleEntry[];
  readonly existingEvents: readonly StoryTimelineEvent[];
  readonly existingFacts: readonly TemporalFactSpan[];
  readonly policy: StoryTimelineImportPolicy;
}): StoryTimelineImportPlan | StoryTimelineImportError {
  const trimmed = params.rawJson.trim();
  if (!trimmed) {
    return { ok: false, errorMessage: "取り込む JSON を入力またはファイル選択してください。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, errorMessage: "JSON の構文が正しくありません。内容を確認してください。" };
  }

  if (!isRecord(parsed)) {
    return { ok: false, errorMessage: "年表共有パックの形式が正しくありません。" };
  }

  if (
    parsed.format !== STORY_TIMELINE_PACK_FORMAT ||
    parsed.version !== STORY_TIMELINE_PACK_VERSION
  ) {
    return {
      ok: false,
      errorMessage: "未対応の共有ファイル形式です（shitateya-story-timeline v1 のみ対応）。",
    };
  }

  const entryByTitle = new Map<string, WorldBibleEntry>();
  for (const entry of params.visibleEntries) {
    const key = normalizeKey(entry.title);
    if (key && !entryByTitle.has(key)) entryByTitle.set(key, entry);
  }

  const existingEventByTitle = new Map<string, StoryTimelineEvent>();
  for (const ev of params.existingEvents) {
    const key = normalizeKey(ev.title);
    if (key && !existingEventByTitle.has(key)) existingEventByTitle.set(key, ev);
  }

  const existingFactByKey = new Map<string, TemporalFactSpan>();
  const existingFactBySubjectLabel = new Map<string, TemporalFactSpan>();
  for (const fact of params.existingFacts) {
    const exactKey = `${fact.subjectEntryId}\u0000${fact.factKind}\u0000${normalizeKey(fact.label)}`;
    existingFactByKey.set(exactKey, fact);
    const looseKey = `${fact.subjectEntryId}\u0000${normalizeKey(fact.label)}`;
    if (!existingFactBySubjectLabel.has(looseKey)) {
      existingFactBySubjectLabel.set(looseKey, fact);
    }
  }

  const unknownNamesSet = new Set<string>();
  const recordUnknown = (name: string) => {
    const cleaned = stripControlChars(name, false).trim();
    if (cleaned) unknownNamesSet.add(cleaned);
  };

  let correctedCount = 0;
  let addedEvents = 0;
  let updatedEvents = 0;
  let skippedEvents = 0;
  const eventsToUpsert: PlannedEventImport[] = [];

  if (Array.isArray(parsed.events)) {
    for (const rawItem of parsed.events) {
      if (!isRecord(rawItem)) {
        correctedCount += 1;
        continue;
      }
      const titleRes = cleanText(rawItem.title);
      const dateRes = cleanText(rawItem.dateLabel);
      const eraRes = cleanText(rawItem.eraLabel);
      const sumRes = cleanText(rawItem.summary);
      if (titleRes.corrected || dateRes.corrected || eraRes.corrected || sumRes.corrected) {
        correctedCount += 1;
      }
      if (!titleRes.text) {
        correctedCount += 1;
        skippedEvents += 1;
        continue;
      }

      let category: StoryEventCategory = "milestone";
      if (typeof rawItem.category === "string" && VALID_EVENT_CATEGORIES.has(rawItem.category)) {
        category = rawItem.category as StoryEventCategory;
      } else {
        correctedCount += 1;
      }

      const involvedEntryIds: string[] = [];
      if (Array.isArray(rawItem.involvedTitles)) {
        for (const rawTitle of rawItem.involvedTitles) {
          const tRes = cleanText(rawTitle);
          if (tRes.corrected) correctedCount += 1;
          if (!tRes.text) continue;
          const entry = entryByTitle.get(normalizeKey(tRes.text));
          if (entry) {
            if (!involvedEntryIds.includes(entry.entryId)) involvedEntryIds.push(entry.entryId);
          } else {
            recordUnknown(tRes.text);
          }
        }
      }

      let locationEntryId: string | null = null;
      const locRes = cleanText(rawItem.locationTitle);
      if (locRes.corrected) correctedCount += 1;
      if (locRes.text) {
        const entry = entryByTitle.get(normalizeKey(locRes.text));
        if (entry) locationEntryId = entry.entryId;
        else recordUnknown(locRes.text);
      }

      const existing = existingEventByTitle.get(normalizeKey(titleRes.text));
      if (existing) {
        if (params.policy === "skip" || params.policy === "add_only") {
          skippedEvents += 1;
          continue;
        }
        eventsToUpsert.push({
          existingEventId: existing.eventId,
          title: titleRes.text,
          dateLabel: dateRes.text || existing.dateLabel,
          eraLabel: eraRes.text,
          category,
          summary: sumRes.text,
          involvedEntryIds,
          locationEntryId,
        });
        updatedEvents += 1;
      } else {
        eventsToUpsert.push({
          title: titleRes.text,
          dateLabel: dateRes.text || `出来事 ${params.existingEvents.length + addedEvents + 1}`,
          eraLabel: eraRes.text,
          category,
          summary: sumRes.text,
          involvedEntryIds,
          locationEntryId,
        });
        addedEvents += 1;
      }
    }
  } else if (parsed.events !== undefined) {
    correctedCount += 1;
  }

  let addedFacts = 0;
  let updatedFacts = 0;
  let skippedFacts = 0;
  const factsToUpsert: PlannedFactImport[] = [];

  if (Array.isArray(parsed.facts)) {
    for (const rawItem of parsed.facts) {
      if (!isRecord(rawItem)) {
        correctedCount += 1;
        continue;
      }
      const subjRes = cleanText(rawItem.subjectTitle);
      const relRes = cleanText(rawItem.relatedTitle);
      const labelRes = cleanText(rawItem.label);
      const detailRes = cleanText(rawItem.detail);
      const startRes = cleanText(rawItem.startEventTitle);
      const endRes = cleanText(rawItem.endEventTitle);
      if (
        subjRes.corrected ||
        relRes.corrected ||
        labelRes.corrected ||
        detailRes.corrected ||
        startRes.corrected ||
        endRes.corrected
      ) {
        correctedCount += 1;
      }

      if (!subjRes.text || !labelRes.text) {
        correctedCount += 1;
        skippedFacts += 1;
        continue;
      }

      const subjectEntry = entryByTitle.get(normalizeKey(subjRes.text));
      if (!subjectEntry) {
        recordUnknown(subjRes.text);
        skippedFacts += 1;
        continue;
      }

      let relatedEntryId: string | null = null;
      if (relRes.text) {
        const relEntry = entryByTitle.get(normalizeKey(relRes.text));
        if (relEntry) relatedEntryId = relEntry.entryId;
        else recordUnknown(relRes.text);
      }

      let factKind: TemporalFactKind = "condition";
      if (typeof rawItem.factKind === "string" && VALID_FACT_KINDS.has(rawItem.factKind)) {
        factKind = rawItem.factKind as TemporalFactKind;
      } else {
        correctedCount += 1;
      }

      const exactKey = `${subjectEntry.entryId}\u0000${factKind}\u0000${normalizeKey(labelRes.text)}`;
      const looseKey = `${subjectEntry.entryId}\u0000${normalizeKey(labelRes.text)}`;
      const existing =
        params.policy === "add_only" || params.policy === "overwrite"
          ? (existingFactByKey.get(exactKey) ?? existingFactBySubjectLabel.get(looseKey))
          : existingFactByKey.get(exactKey);

      if (existing) {
        if (params.policy === "skip" || params.policy === "add_only") {
          skippedFacts += 1;
          continue;
        }
        factsToUpsert.push({
          existingFactId: existing.factId,
          subjectEntryId: subjectEntry.entryId,
          relatedEntryId,
          factKind,
          label: labelRes.text,
          detail: detailRes.text,
          startEventTitle: startRes.text || null,
          endEventTitle: endRes.text || null,
        });
        updatedFacts += 1;
      } else {
        factsToUpsert.push({
          subjectEntryId: subjectEntry.entryId,
          relatedEntryId,
          factKind,
          label: labelRes.text,
          detail: detailRes.text,
          startEventTitle: startRes.text || null,
          endEventTitle: endRes.text || null,
        });
        addedFacts += 1;
      }
    }
  } else if (parsed.facts !== undefined) {
    correctedCount += 1;
  }

  return {
    ok: true,
    eventsToUpsert,
    factsToUpsert,
    stats: {
      addedEvents,
      updatedEvents,
      skippedEvents,
      addedFacts,
      updatedFacts,
      skippedFacts,
      correctedCount,
      unknownNames: Array.from(unknownNamesSet),
    },
  };
}

export function formatStoryTimelineImportSummary(stats: StoryTimelineImportStats): string {
  const parts: string[] = [];
  const totalAdded = stats.addedEvents + stats.addedFacts;
  const totalUpdated = stats.updatedEvents + stats.updatedFacts;
  const totalSkipped = stats.skippedEvents + stats.skippedFacts;
  if (totalAdded > 0) parts.push(`追加 ${totalAdded}件`);
  if (totalUpdated > 0) parts.push(`上書き ${totalUpdated}件`);
  if (totalSkipped > 0) parts.push(`スキップ ${totalSkipped}件`);
  if (stats.correctedCount > 0) parts.push(`補正 ${stats.correctedCount}件`);
  if (stats.unknownNames.length > 0) {
    const sample = stats.unknownNames.slice(0, 2).join("・");
    const suffix = stats.unknownNames.length > 2 ? " ほか" : "";
    parts.push(`未登録 ${stats.unknownNames.length}件（${sample}${suffix}）`);
  }
  return parts.length > 0
    ? `取り込み完了: ${parts.join("・")}`
    : "取り込み完了: 変更対象はありませんでした";
}
