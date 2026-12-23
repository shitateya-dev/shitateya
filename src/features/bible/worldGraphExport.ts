import { WORLD_BIBLE_KIND_META, type WorldBibleEntry } from "./worldBibleEngine";
import {
  type ResolvedGraphNode,
  type ResolvedGraphRelation,
  type ResolvedWorldGraphView,
  type UpsertAffiliationInput,
  type UpsertRelationInput,
  WORLD_RELATION_CATEGORY_META,
  WORLD_RELATION_CATEGORY_ORDER,
  type WorldAffiliationLink,
  type WorldGraphMapDocument,
  type WorldGraphNodePosition,
  type WorldRelationCategory,
  type WorldRelationDirection,
  type WorldRelationEdge,
} from "./worldGraphMapEngine";

export const WORLD_GRAPH_PACK_FORMAT = "shitateya-world-graph" as const;
export const WORLD_GRAPH_PACK_VERSION = 1 as const;
export const WORLD_GRAPH_MIN_X = 24;
export const WORLD_GRAPH_MIN_Y = 40;
export const WORLD_GRAPH_MAX_COORD = 4000;
export const CSV_UTF8_BOM = "\uFEFF";

export type WorldGraphExportFormat = "markdown" | "csv" | "json";
export type WorldGraphImportConflictPolicy = "skip" | "overwrite" | "add_only";

export interface WorldGraphFilterState {
  readonly query: string;
  readonly category: "all" | WorldRelationCategory;
  readonly evidenceOnly: boolean;
}

export interface WorldGraphFilterResult {
  readonly isFiltering: boolean;
  readonly matchedNodeIds: ReadonlySet<string>;
  readonly matchedRelationIds: ReadonlySet<string>;
  readonly matchedNodesCount: number;
  readonly totalNodesCount: number;
  readonly matchedEdgesCount: number;
  readonly totalEdgesCount: number;
}

export interface WorldGraphPackNodePosition {
  readonly title: string;
  readonly kindLabel: string;
  readonly x: number;
  readonly y: number;
}

export interface WorldGraphPackAffiliation {
  readonly memberTitle: string;
  readonly groupTitle: string;
  readonly roleLabel: string;
  readonly evidenceTitle: string | null;
  readonly evidenceNote: string;
}

export interface WorldGraphPackRelation {
  readonly sourceTitle: string;
  readonly targetTitle: string;
  readonly label: string;
  readonly direction: WorldRelationDirection;
  readonly category: WorldRelationCategory;
  readonly evidenceTitle: string | null;
  readonly evidenceNote: string;
}

export interface WorldGraphPack {
  readonly format: typeof WORLD_GRAPH_PACK_FORMAT;
  readonly version: typeof WORLD_GRAPH_PACK_VERSION;
  readonly exportedAtIso: string;
  readonly nodePositions: WorldGraphPackNodePosition[];
  readonly affiliations: WorldGraphPackAffiliation[];
  readonly relations: WorldGraphPackRelation[];
}

export interface WorldGraphImportStats {
  readonly addedRelations: number;
  readonly updatedRelations: number;
  readonly skippedRelations: number;
  readonly addedAffiliations: number;
  readonly updatedAffiliations: number;
  readonly skippedAffiliations: number;
  readonly movedNodes: number;
  readonly skippedPositions: number;
  readonly correctedCount: number;
  readonly unknownNames: string[];
}

export interface WorldGraphImportPlan {
  readonly ok: true;
  readonly relationsToUpsert: UpsertRelationInput[];
  readonly affiliationsToUpsert: UpsertAffiliationInput[];
  readonly positionsToApply: Array<{
    readonly entryId: string;
    readonly position: WorldGraphNodePosition;
  }>;
  readonly stats: WorldGraphImportStats;
}

export interface WorldGraphImportError {
  readonly ok: false;
  readonly errorMessage: string;
}

const VALID_CATEGORIES = new Set<string>(WORLD_RELATION_CATEGORY_ORDER);
const FORMULA_PREFIX_CHARS = new Set(["=", "+", "-", "@", "\t", "\r"]);

function stripControlChars(raw: string, preserveNewlines = false): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (preserveNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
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

function cleanSingleLineText(value: unknown): {
  readonly text: string;
  readonly corrected: boolean;
} {
  if (typeof value !== "string") {
    return { text: "", corrected: value !== undefined && value !== null };
  }
  const stripped = stripControlChars(value, false).trim();
  return {
    text: stripped,
    corrected: stripped !== value.trim(),
  };
}

function normalizeLookupKey(title: string): string {
  return stripControlChars(title, false).trim().toLowerCase();
}

function clampCoord(
  value: unknown,
  min: number,
  max: number,
): { readonly coord: number | null; readonly corrected: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { coord: null, corrected: true };
  }
  const rounded = Math.round(value);
  const clamped = Math.max(min, Math.min(max, rounded));
  return { coord: clamped, corrected: clamped !== value };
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

function edgeMatchesQuery(rel: ResolvedGraphRelation, lowerQuery: string): boolean {
  if (!lowerQuery) return true;
  const catLabel = WORLD_RELATION_CATEGORY_META[rel.edge.category].labelJa;
  const haystack = [
    rel.edge.label,
    catLabel,
    rel.sourceEntry.title,
    rel.targetEntry.title,
    rel.evidenceEntry?.title ?? "",
    rel.edge.evidenceNote,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(lowerQuery);
}

function nodeMatchesQuery(node: ResolvedGraphNode, lowerQuery: string): boolean {
  if (!lowerQuery) return true;
  const kindLabel = WORLD_BIBLE_KIND_META[node.entry.kind].shortLabelJa;
  const affText = node.affiliations
    .map((a) => `${a.groupEntry.title} ${a.link.roleLabel}`)
    .join(" ");
  const haystack = [
    node.entry.title,
    kindLabel,
    node.entry.disambiguationTag ?? "",
    node.entry.summary ?? "",
    affText,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(lowerQuery);
}

export function filterWorldGraphView(
  graphView: ResolvedWorldGraphView,
  filter: WorldGraphFilterState,
): WorldGraphFilterResult {
  const lowerQuery = filter.query.trim().toLowerCase();
  const hasRelationOnlyFilter = filter.category !== "all" || filter.evidenceOnly;
  const isFiltering = Boolean(lowerQuery) || hasRelationOnlyFilter;

  if (!isFiltering) {
    return {
      isFiltering: false,
      matchedNodeIds: new Set(graphView.nodes.map((n) => n.entry.entryId)),
      matchedRelationIds: new Set(graphView.edges.map((e) => e.edge.relationId)),
      matchedNodesCount: graphView.nodes.length,
      totalNodesCount: graphView.nodes.length,
      matchedEdgesCount: graphView.edges.length,
      totalEdgesCount: graphView.edges.length,
    };
  }

  const matchedRelationIds = new Set<string>();
  const edgeParticipantIds = new Set<string>();

  for (const rel of graphView.edges) {
    if (filter.category !== "all" && rel.edge.category !== filter.category) continue;
    if (filter.evidenceOnly && rel.evidenceEntry === null) continue;
    if (!edgeMatchesQuery(rel, lowerQuery)) continue;
    matchedRelationIds.add(rel.edge.relationId);
    edgeParticipantIds.add(rel.sourceEntry.entryId);
    edgeParticipantIds.add(rel.targetEntry.entryId);
  }

  const matchedNodeIds = new Set<string>();
  for (const node of graphView.nodes) {
    const id = node.entry.entryId;
    if (edgeParticipantIds.has(id)) {
      matchedNodeIds.add(id);
      continue;
    }
    if (!hasRelationOnlyFilter && nodeMatchesQuery(node, lowerQuery)) {
      matchedNodeIds.add(id);
    }
  }

  return {
    isFiltering: true,
    matchedNodeIds,
    matchedRelationIds,
    matchedNodesCount: matchedNodeIds.size,
    totalNodesCount: graphView.nodes.length,
    matchedEdgesCount: matchedRelationIds.size,
    totalEdgesCount: graphView.edges.length,
  };
}

function collectUniqueAffiliations(graphView: ResolvedWorldGraphView): Array<{
  readonly memberTitle: string;
  readonly groupTitle: string;
  readonly roleLabel: string;
  readonly evidenceTitle: string | null;
  readonly evidenceNote: string;
}> {
  const seen = new Set<string>();
  const items: Array<{
    readonly memberTitle: string;
    readonly groupTitle: string;
    readonly roleLabel: string;
    readonly evidenceTitle: string | null;
    readonly evidenceNote: string;
  }> = [];

  for (const node of graphView.nodes) {
    for (const aff of node.affiliations) {
      if (seen.has(aff.link.affiliationId)) continue;
      seen.add(aff.link.affiliationId);
      items.push({
        memberTitle: stripControlChars(aff.memberEntry.title, false).trim(),
        groupTitle: stripControlChars(aff.groupEntry.title, false).trim(),
        roleLabel: stripControlChars(aff.link.roleLabel, false).trim(),
        evidenceTitle: aff.evidenceEntry
          ? stripControlChars(aff.evidenceEntry.title, false).trim()
          : null,
        evidenceNote: stripControlChars(aff.link.evidenceNote, false).trim(),
      });
    }
  }
  return items;
}

/**
 * 内部識別子（wb_/rel_/aff_/cut_/pin_ 等）を含まない共有パック JSON を生成する。
 */
export function buildWorldGraphPack(
  graphView: ResolvedWorldGraphView,
  nowIso = new Date().toISOString(),
): WorldGraphPack {
  const nodePositions: WorldGraphPackNodePosition[] = graphView.nodes.map((node) => ({
    title: stripControlChars(node.entry.title, false).trim(),
    kindLabel: WORLD_BIBLE_KIND_META[node.entry.kind].shortLabelJa,
    x: Math.round(node.position.x),
    y: Math.round(node.position.y),
  }));

  const affiliations: WorldGraphPackAffiliation[] = collectUniqueAffiliations(graphView);

  const relations: WorldGraphPackRelation[] = graphView.edges.map((rel) => ({
    sourceTitle: stripControlChars(rel.sourceEntry.title, false).trim(),
    targetTitle: stripControlChars(rel.targetEntry.title, false).trim(),
    label: stripControlChars(rel.edge.label, false).trim(),
    direction: rel.edge.direction === "bidirectional" ? "bidirectional" : "directed",
    category: VALID_CATEGORIES.has(rel.edge.category) ? rel.edge.category : "custom",
    evidenceTitle: rel.evidenceEntry
      ? stripControlChars(rel.evidenceEntry.title, false).trim()
      : null,
    evidenceNote: stripControlChars(rel.edge.evidenceNote, false).trim(),
  }));

  return {
    format: WORLD_GRAPH_PACK_FORMAT,
    version: WORLD_GRAPH_PACK_VERSION,
    exportedAtIso: nowIso,
    nodePositions,
    affiliations,
    relations,
  };
}

export function exportWorldGraphJson(
  graphView: ResolvedWorldGraphView,
  nowIso = new Date().toISOString(),
): string {
  return JSON.stringify(buildWorldGraphPack(graphView, nowIso), null, 2);
}

export function exportWorldGraphMarkdown(graphView: ResolvedWorldGraphView): string {
  const affiliations = collectUniqueAffiliations(graphView);
  const lines: string[] = [
    "# 人物・組織相関図 一覧",
    "",
    `- 登録ノード数: ${graphView.nodes.length}`,
    `- 関係数: ${graphView.edges.length}`,
    `- 所属数: ${affiliations.length}`,
    "",
    "## 関係一覧",
    "",
    "| 起点 | 向き | 終点 | 種別 | ラベル | 根拠設定 | 根拠メモ |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  if (graphView.edges.length === 0) {
    lines.push("| （登録なし） | - | - | - | - | - | - |");
  } else {
    for (const rel of graphView.edges) {
      const dirText = rel.edge.direction === "bidirectional" ? "双方向（↔）" : "一方向（→）";
      const catText = WORLD_RELATION_CATEGORY_META[rel.edge.category].labelJa;
      lines.push(
        `| ${escapeMarkdownCell(rel.sourceEntry.title)} | ${dirText} | ${escapeMarkdownCell(rel.targetEntry.title)} | ${catText} | ${escapeMarkdownCell(rel.edge.label)} | ${escapeMarkdownCell(rel.evidenceEntry?.title ?? "なし")} | ${escapeMarkdownCell(rel.edge.evidenceNote || "-")} |`,
      );
    }
  }

  lines.push(
    "",
    "## 所属一覧",
    "",
    "| メンバー | 所属先 | 役職・立場 | 根拠設定 | 根拠メモ |",
    "| --- | --- | --- | --- | --- |",
  );

  if (affiliations.length === 0) {
    lines.push("| （登録なし） | - | - | - | - |");
  } else {
    for (const aff of affiliations) {
      lines.push(
        `| ${escapeMarkdownCell(aff.memberTitle)} | ${escapeMarkdownCell(aff.groupTitle)} | ${escapeMarkdownCell(aff.roleLabel || "-")} | ${escapeMarkdownCell(aff.evidenceTitle ?? "なし")} | ${escapeMarkdownCell(aff.evidenceNote || "-")} |`,
      );
    }
  }

  return lines.join("\n");
}

export function exportWorldGraphCsv(graphView: ResolvedWorldGraphView): string {
  const affiliations = collectUniqueAffiliations(graphView);
  const rows: string[] = [
    [
      "区分",
      "起点・メンバー",
      "向き",
      "終点・所属先",
      "種別",
      "ラベル・立場",
      "根拠設定",
      "根拠メモ",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];

  for (const rel of graphView.edges) {
    const dirText = rel.edge.direction === "bidirectional" ? "双方向" : "一方向";
    const catText = WORLD_RELATION_CATEGORY_META[rel.edge.category].labelJa;
    rows.push(
      [
        "関係",
        rel.sourceEntry.title,
        dirText,
        rel.targetEntry.title,
        catText,
        rel.edge.label,
        rel.evidenceEntry?.title ?? "",
        rel.edge.evidenceNote,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  for (const aff of affiliations) {
    rows.push(
      [
        "所属",
        aff.memberTitle,
        "所属",
        aff.groupTitle,
        "所属グループ",
        aff.roleLabel,
        aff.evidenceTitle ?? "",
        aff.evidenceNote,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  return `${CSV_UTF8_BOM}${rows.join("\r\n")}`;
}

export function exportWorldGraphContent(
  format: WorldGraphExportFormat,
  graphView: ResolvedWorldGraphView,
): string {
  if (format === "markdown") return exportWorldGraphMarkdown(graphView);
  if (format === "csv") return exportWorldGraphCsv(graphView);
  return exportWorldGraphJson(graphView);
}

function findExistingRelation(
  relations: readonly WorldRelationEdge[],
  sourceEntryId: string,
  targetEntryId: string,
  label: string,
  matchPairOnly: boolean,
): WorldRelationEdge | undefined {
  const lowerLabel = label.trim().toLowerCase();
  const exact = relations.find(
    (r) =>
      r.sourceEntryId === sourceEntryId &&
      r.targetEntryId === targetEntryId &&
      r.label.trim().toLowerCase() === lowerLabel,
  );
  if (exact) return exact;
  if (!matchPairOnly) return undefined;
  return relations.find(
    (r) => r.sourceEntryId === sourceEntryId && r.targetEntryId === targetEntryId,
  );
}

function findExistingAffiliation(
  affiliations: readonly WorldAffiliationLink[],
  memberEntryId: string,
  groupEntryId: string,
): WorldAffiliationLink | undefined {
  return affiliations.find(
    (a) => a.memberEntryId === memberEntryId && a.groupEntryId === groupEntryId,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 共有パック JSON を検証・サニタイズし、現在の正本エントリと既存ドキュメントに対する取り込み計画を組み立てる。
 * 破損 JSON や不正形式では例外を投げず日本語エラーを返す。
 */
export function planWorldGraphPackImport(params: {
  readonly rawJson: string;
  readonly visibleEntries: readonly WorldBibleEntry[];
  readonly currentDocument: WorldGraphMapDocument;
  readonly policy: WorldGraphImportConflictPolicy;
}): WorldGraphImportPlan | WorldGraphImportError {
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
    return { ok: false, errorMessage: "相関図共有パックの形式が正しくありません。" };
  }

  if (parsed.format !== WORLD_GRAPH_PACK_FORMAT || parsed.version !== WORLD_GRAPH_PACK_VERSION) {
    return {
      ok: false,
      errorMessage: "未対応の共有ファイル形式です（shitateya-world-graph v1 のみ対応）。",
    };
  }

  const entryByTitle = new Map<string, WorldBibleEntry>();
  for (const entry of params.visibleEntries) {
    const key = normalizeLookupKey(entry.title);
    if (key && !entryByTitle.has(key)) {
      entryByTitle.set(key, entry);
    }
  }

  const unknownNamesSet = new Set<string>();
  const recordUnknown = (name: string) => {
    const cleaned = stripControlChars(name, false).trim();
    if (cleaned) unknownNamesSet.add(cleaned);
  };

  let correctedCount = 0;
  let movedNodes = 0;
  let skippedPositions = 0;
  const positionsToApply: Array<{
    readonly entryId: string;
    readonly position: WorldGraphNodePosition;
  }> = [];

  if (Array.isArray(parsed.nodePositions)) {
    for (const item of parsed.nodePositions) {
      if (!isRecord(item)) {
        correctedCount += 1;
        continue;
      }
      const titleRes = cleanSingleLineText(item.title);
      if (titleRes.corrected) correctedCount += 1;
      if (!titleRes.text) {
        skippedPositions += 1;
        continue;
      }
      const entry = entryByTitle.get(normalizeLookupKey(titleRes.text));
      if (!entry) {
        recordUnknown(titleRes.text);
        skippedPositions += 1;
        continue;
      }
      const xRes = clampCoord(item.x, WORLD_GRAPH_MIN_X, WORLD_GRAPH_MAX_COORD);
      const yRes = clampCoord(item.y, WORLD_GRAPH_MIN_Y, WORLD_GRAPH_MAX_COORD);
      if (xRes.corrected) correctedCount += 1;
      if (yRes.corrected) correctedCount += 1;
      if (xRes.coord === null || yRes.coord === null) {
        skippedPositions += 1;
        continue;
      }
      const hasExistingPos = Object.hasOwn(params.currentDocument.nodePositions, entry.entryId);
      if (hasExistingPos && (params.policy === "skip" || params.policy === "add_only")) {
        skippedPositions += 1;
        continue;
      }
      positionsToApply.push({
        entryId: entry.entryId,
        position: { x: xRes.coord, y: yRes.coord },
      });
      movedNodes += 1;
    }
  } else if (parsed.nodePositions !== undefined) {
    correctedCount += 1;
  }

  let addedAffiliations = 0;
  let updatedAffiliations = 0;
  let skippedAffiliations = 0;
  const affiliationsToUpsert: UpsertAffiliationInput[] = [];

  if (Array.isArray(parsed.affiliations)) {
    for (const item of parsed.affiliations) {
      if (!isRecord(item)) {
        correctedCount += 1;
        continue;
      }
      const memberRes = cleanSingleLineText(item.memberTitle);
      const groupRes = cleanSingleLineText(item.groupTitle);
      const roleRes = cleanSingleLineText(item.roleLabel);
      const evTitleRes = cleanSingleLineText(item.evidenceTitle);
      const evNoteRes = cleanSingleLineText(item.evidenceNote);
      if (
        memberRes.corrected ||
        groupRes.corrected ||
        roleRes.corrected ||
        evTitleRes.corrected ||
        evNoteRes.corrected
      ) {
        correctedCount += 1;
      }

      const memberEntry = entryByTitle.get(normalizeLookupKey(memberRes.text));
      const groupEntry = entryByTitle.get(normalizeLookupKey(groupRes.text));
      if (!memberEntry) recordUnknown(memberRes.text);
      if (!groupEntry) recordUnknown(groupRes.text);
      if (!memberEntry || !groupEntry || memberEntry.entryId === groupEntry.entryId) {
        skippedAffiliations += 1;
        continue;
      }

      let evidenceEntryId: string | null = null;
      if (evTitleRes.text) {
        const evEntry = entryByTitle.get(normalizeLookupKey(evTitleRes.text));
        if (evEntry) {
          evidenceEntryId = evEntry.entryId;
        } else {
          recordUnknown(evTitleRes.text);
        }
      }

      const existing = findExistingAffiliation(
        params.currentDocument.affiliations,
        memberEntry.entryId,
        groupEntry.entryId,
      );

      if (existing) {
        if (params.policy === "skip" || params.policy === "add_only") {
          skippedAffiliations += 1;
          continue;
        }
        affiliationsToUpsert.push({
          affiliationId: existing.affiliationId,
          memberEntryId: memberEntry.entryId,
          groupEntryId: groupEntry.entryId,
          roleLabel: roleRes.text,
          evidenceEntryId,
          evidenceNote: evNoteRes.text,
        });
        updatedAffiliations += 1;
      } else {
        affiliationsToUpsert.push({
          memberEntryId: memberEntry.entryId,
          groupEntryId: groupEntry.entryId,
          roleLabel: roleRes.text,
          evidenceEntryId,
          evidenceNote: evNoteRes.text,
        });
        addedAffiliations += 1;
      }
    }
  } else if (parsed.affiliations !== undefined) {
    correctedCount += 1;
  }

  let addedRelations = 0;
  let updatedRelations = 0;
  let skippedRelations = 0;
  const relationsToUpsert: UpsertRelationInput[] = [];

  if (Array.isArray(parsed.relations)) {
    for (const item of parsed.relations) {
      if (!isRecord(item)) {
        correctedCount += 1;
        continue;
      }
      const srcRes = cleanSingleLineText(item.sourceTitle);
      const dstRes = cleanSingleLineText(item.targetTitle);
      const labelRes = cleanSingleLineText(item.label);
      const evTitleRes = cleanSingleLineText(item.evidenceTitle);
      const evNoteRes = cleanSingleLineText(item.evidenceNote);
      if (
        srcRes.corrected ||
        dstRes.corrected ||
        labelRes.corrected ||
        evTitleRes.corrected ||
        evNoteRes.corrected
      ) {
        correctedCount += 1;
      }

      const sourceEntry = entryByTitle.get(normalizeLookupKey(srcRes.text));
      const targetEntry = entryByTitle.get(normalizeLookupKey(dstRes.text));
      if (!sourceEntry) recordUnknown(srcRes.text);
      if (!targetEntry) recordUnknown(dstRes.text);
      if (!sourceEntry || !targetEntry || sourceEntry.entryId === targetEntry.entryId) {
        skippedRelations += 1;
        continue;
      }

      let category: WorldRelationCategory = "custom";
      if (typeof item.category === "string" && VALID_CATEGORIES.has(item.category)) {
        category = item.category as WorldRelationCategory;
      } else {
        correctedCount += 1;
      }

      let direction: WorldRelationDirection = "directed";
      if (item.direction === "directed" || item.direction === "bidirectional") {
        direction = item.direction;
      } else {
        correctedCount += 1;
      }

      const finalLabel = labelRes.text || WORLD_RELATION_CATEGORY_META[category].labelJa;
      let evidenceEntryId: string | null = null;
      if (evTitleRes.text) {
        const evEntry = entryByTitle.get(normalizeLookupKey(evTitleRes.text));
        if (evEntry) {
          evidenceEntryId = evEntry.entryId;
        } else {
          recordUnknown(evTitleRes.text);
        }
      }

      const matchPairOnly = params.policy === "overwrite" || params.policy === "add_only";
      const existing = findExistingRelation(
        params.currentDocument.relations,
        sourceEntry.entryId,
        targetEntry.entryId,
        finalLabel,
        matchPairOnly,
      );

      if (existing) {
        if (params.policy === "skip" || params.policy === "add_only") {
          skippedRelations += 1;
          continue;
        }
        relationsToUpsert.push({
          relationId: existing.relationId,
          sourceEntryId: sourceEntry.entryId,
          targetEntryId: targetEntry.entryId,
          label: finalLabel,
          direction,
          category,
          evidenceEntryId,
          evidenceNote: evNoteRes.text,
        });
        updatedRelations += 1;
      } else {
        relationsToUpsert.push({
          sourceEntryId: sourceEntry.entryId,
          targetEntryId: targetEntry.entryId,
          label: finalLabel,
          direction,
          category,
          evidenceEntryId,
          evidenceNote: evNoteRes.text,
        });
        addedRelations += 1;
      }
    }
  } else if (parsed.relations !== undefined) {
    correctedCount += 1;
  }

  return {
    ok: true,
    relationsToUpsert,
    affiliationsToUpsert,
    positionsToApply,
    stats: {
      addedRelations,
      updatedRelations,
      skippedRelations,
      addedAffiliations,
      updatedAffiliations,
      skippedAffiliations,
      movedNodes,
      skippedPositions,
      correctedCount,
      unknownNames: Array.from(unknownNamesSet),
    },
  };
}

export function formatWorldGraphImportSummary(stats: WorldGraphImportStats): string {
  const parts: string[] = [];
  const totalAdded = stats.addedRelations + stats.addedAffiliations;
  const totalUpdated = stats.updatedRelations + stats.updatedAffiliations;
  const totalSkipped = stats.skippedRelations + stats.skippedAffiliations;
  if (totalAdded > 0) parts.push(`追加 ${totalAdded}件`);
  if (totalUpdated > 0) parts.push(`上書き ${totalUpdated}件`);
  if (totalSkipped > 0) parts.push(`スキップ ${totalSkipped}件`);
  if (stats.movedNodes > 0) parts.push(`配置更新 ${stats.movedNodes}件`);
  if (stats.correctedCount > 0) parts.push(`補正 ${stats.correctedCount}件`);
  if (stats.unknownNames.length > 0) {
    const sample = stats.unknownNames.slice(0, 3).join("・");
    const suffix = stats.unknownNames.length > 3 ? " ほか" : "";
    parts.push(`未登録 ${stats.unknownNames.length}件（${sample}${suffix}）`);
  }
  return parts.length > 0
    ? `取り込み完了: ${parts.join("・")}`
    : "取り込み完了: 変更対象はありませんでした";
}
