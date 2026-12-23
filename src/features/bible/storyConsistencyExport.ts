import {
  CONSISTENCY_CATEGORY_META,
  CONSISTENCY_CATEGORY_ORDER,
  type ConsistencyDisposition,
  type ConsistencyFinding,
  type ConsistencyFindingCategory,
} from "./storyConsistencyEngine";
import type { ConsistencyKindFilter } from "./storyConsistencyStore";

export const CONSISTENCY_PACK_FORMAT = "shitateya-consistency-decisions" as const;
export const CONSISTENCY_PACK_VERSION = 1 as const;
export const CSV_UTF8_BOM = "\uFEFF";

export type ConsistencyExportFormat = "markdown" | "csv" | "json";
export type ConsistencyImportPolicy = "skip" | "overwrite" | "open_only";
export type ConsistencyDispositionFilter = "all" | ConsistencyDisposition;

export const DISPOSITION_LABEL_JA: Record<ConsistencyDisposition, string> = {
  open: "未対応",
  intentional_exception: "意図的例外（除外）",
  deferred: "保留（判断待ち）",
  acknowledged_for_manual_fix: "確認済み（手動修正予定）",
};

const VALID_DISPOSITIONS = new Set<string>([
  "open",
  "intentional_exception",
  "deferred",
  "acknowledged_for_manual_fix",
]);

const VALID_CATEGORIES = new Set<string>(CONSISTENCY_CATEGORY_ORDER);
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

export interface ConsistencyFilterParams {
  readonly kindFilter: ConsistencyKindFilter;
  readonly categoryFilter: "all" | ConsistencyFindingCategory;
  readonly dispositionFilter: ConsistencyDispositionFilter;
  readonly query: string;
}

export interface ConsistencyFilterResult {
  readonly filtered: ConsistencyFinding[];
  readonly totalCount: number;
  readonly filteredCount: number;
  readonly isFiltering: boolean;
}

export function filterConsistencyFindings(
  allFindings: readonly ConsistencyFinding[],
  params: ConsistencyFilterParams,
): ConsistencyFilterResult {
  const lowerQuery = params.query.trim().toLowerCase();
  const isFiltering =
    params.kindFilter !== "all" ||
    params.categoryFilter !== "all" ||
    params.dispositionFilter !== "all" ||
    Boolean(lowerQuery);

  const filtered = allFindings.filter((item) => {
    if (params.kindFilter === "contradiction_suspect") {
      if (item.kind !== "contradiction_suspect" || item.disposition === "intentional_exception") {
        return false;
      }
    } else if (params.kindFilter === "missing_setting") {
      if (item.kind !== "missing_setting" || item.disposition === "intentional_exception") {
        return false;
      }
    } else if (params.kindFilter === "excluded_exception") {
      if (item.disposition !== "intentional_exception") {
        return false;
      }
    }
    if (params.categoryFilter !== "all" && item.category !== params.categoryFilter) {
      return false;
    }
    if (params.dispositionFilter !== "all" && item.disposition !== params.dispositionFilter) {
      return false;
    }
    if (lowerQuery) {
      const catMeta = CONSISTENCY_CATEGORY_META[item.category];
      const haystack = [
        item.titleJa,
        item.detailJa,
        item.evidence.cutTitle,
        item.evidence.entryTitle ?? "",
        item.evidence.quotedSourceJa,
        catMeta.labelJa,
        DISPOSITION_LABEL_JA[item.disposition],
        item.exceptionReason,
        item.decisionNote,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(lowerQuery)) return false;
    }
    return true;
  });

  return {
    filtered,
    totalCount: allFindings.length,
    filteredCount: filtered.length,
    isFiltering,
  };
}

export interface ConsistencyDecisionPackItem {
  readonly kindLabel: string;
  readonly category: ConsistencyFindingCategory;
  readonly categoryLabel: string;
  readonly titleJa: string;
  readonly cutTitle: string;
  readonly entryTitle: string | null;
  readonly disposition: ConsistencyDisposition;
  readonly exceptionReason: string;
  readonly decisionNote: string;
}

export interface ConsistencyDecisionPack {
  readonly format: typeof CONSISTENCY_PACK_FORMAT;
  readonly version: typeof CONSISTENCY_PACK_VERSION;
  readonly exportedAtIso: string;
  readonly items: ConsistencyDecisionPackItem[];
}

function getKindLabel(item: ConsistencyFinding): string {
  if (item.disposition === "intentional_exception") return "意図的例外";
  if (item.kind === "missing_setting") return "設定不足（保留）";
  return "矛盾の疑い";
}

function getCombinedNote(item: ConsistencyFinding): string {
  return stripControlChars(item.exceptionReason || item.decisionNote || "", false).trim();
}

/**
 * 内部識別子（wb_/cut_/scene_/rev_/evt_/draft_ 等）を含まない共有判断パックを生成する。
 */
export function buildConsistencyDecisionPack(
  findings: readonly ConsistencyFinding[],
  nowIso = new Date().toISOString(),
): ConsistencyDecisionPack {
  const items: ConsistencyDecisionPackItem[] = findings.map((item) => ({
    kindLabel: getKindLabel(item),
    category: item.category,
    categoryLabel: CONSISTENCY_CATEGORY_META[item.category].labelJa,
    titleJa: stripControlChars(item.titleJa, false).trim(),
    cutTitle: stripControlChars(item.evidence.cutTitle, false).trim(),
    entryTitle: item.evidence.entryTitle
      ? stripControlChars(item.evidence.entryTitle, false).trim()
      : null,
    disposition: item.disposition,
    exceptionReason: stripControlChars(item.exceptionReason, false).trim(),
    decisionNote: stripControlChars(item.decisionNote, false).trim(),
  }));

  return {
    format: CONSISTENCY_PACK_FORMAT,
    version: CONSISTENCY_PACK_VERSION,
    exportedAtIso: nowIso,
    items,
  };
}

export function exportConsistencyJson(
  findings: readonly ConsistencyFinding[],
  nowIso = new Date().toISOString(),
): string {
  return JSON.stringify(buildConsistencyDecisionPack(findings, nowIso), null, 2);
}

export function exportConsistencyMarkdown(findings: readonly ConsistencyFinding[]): string {
  const counts = {
    open: 0,
    deferred: 0,
    acknowledged_for_manual_fix: 0,
    intentional_exception: 0,
  };
  for (const item of findings) {
    counts[item.disposition] += 1;
  }

  const lines: string[] = [
    "# 整合性検査レポート",
    "",
    `- 対象件数: ${findings.length}`,
    `- 未対応: ${counts.open} / 保留: ${counts.deferred} / 確認済み: ${counts.acknowledged_for_manual_fix} / 意図的例外: ${counts.intentional_exception}`,
    "",
    "## 指摘・判断一覧",
    "",
    "| 種別 | 観点 | 見出し | 対象カット | 対象設定 | 対応状況 | 理由・メモ |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  if (findings.length === 0) {
    lines.push("| （該当なし） | - | - | - | - | - | - |");
  } else {
    for (const item of findings) {
      lines.push(
        `| ${escapeMarkdownCell(getKindLabel(item))} | ${escapeMarkdownCell(CONSISTENCY_CATEGORY_META[item.category].labelJa)} | ${escapeMarkdownCell(item.titleJa)} | ${escapeMarkdownCell(item.evidence.cutTitle)} | ${escapeMarkdownCell(item.evidence.entryTitle ?? "未登録")} | ${escapeMarkdownCell(DISPOSITION_LABEL_JA[item.disposition])} | ${escapeMarkdownCell(getCombinedNote(item) || "-")} |`,
      );
    }
  }

  return lines.join("\n");
}

export function exportConsistencyCsv(findings: readonly ConsistencyFinding[]): string {
  const rows: string[] = [
    ["種別", "観点", "見出し", "対象カット", "対象設定", "対応状況", "理由・メモ"]
      .map(escapeCsvCell)
      .join(","),
  ];

  for (const item of findings) {
    rows.push(
      [
        getKindLabel(item),
        CONSISTENCY_CATEGORY_META[item.category].labelJa,
        item.titleJa,
        item.evidence.cutTitle,
        item.evidence.entryTitle ?? "",
        DISPOSITION_LABEL_JA[item.disposition],
        getCombinedNote(item),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  return `${CSV_UTF8_BOM}${rows.join("\r\n")}`;
}

export function exportConsistencyContent(
  format: ConsistencyExportFormat,
  findings: readonly ConsistencyFinding[],
): string {
  if (format === "markdown") return exportConsistencyMarkdown(findings);
  if (format === "csv") return exportConsistencyCsv(findings);
  return exportConsistencyJson(findings);
}

export type PlannedConsistencyAction =
  | {
      readonly type: "set_exception";
      readonly findingKey: string;
      readonly cutTitle: string;
      readonly category: ConsistencyFindingCategory;
      readonly reason: string;
      readonly replacedExisting: boolean;
    }
  | {
      readonly type: "set_decision";
      readonly findingKey: string;
      readonly status: "deferred" | "acknowledged_for_manual_fix";
      readonly note: string;
      readonly replacedExisting: boolean;
    }
  | {
      readonly type: "clear_to_open";
      readonly findingKey: string;
      readonly replacedExisting: boolean;
    };

export interface ConsistencyImportStats {
  readonly appliedCount: number;
  readonly overwrittenCount: number;
  readonly skippedCount: number;
  readonly protectedCastingCount: number;
  readonly correctedCount: number;
  readonly unmatchedCount: number;
  readonly unmatchedSamples: string[];
}

export interface ConsistencyImportPlan {
  readonly ok: true;
  readonly actions: PlannedConsistencyAction[];
  readonly stats: ConsistencyImportStats;
}

export interface ConsistencyImportError {
  readonly ok: false;
  readonly errorMessage: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 共有判断パック JSON を検証・サニタイズし、現在の指摘一覧に対する反映計画を組み立てる。
 * 破損 JSON・不正形式・列挙値違反でも例外を投げず安全に処理する。
 */
export function planConsistencyDecisionImport(params: {
  readonly rawJson: string;
  readonly allFindings: readonly ConsistencyFinding[];
  readonly policy: ConsistencyImportPolicy;
}): ConsistencyImportPlan | ConsistencyImportError {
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
    return { ok: false, errorMessage: "判断共有パックの形式が正しくありません。" };
  }

  if (parsed.format !== CONSISTENCY_PACK_FORMAT || parsed.version !== CONSISTENCY_PACK_VERSION) {
    return {
      ok: false,
      errorMessage: "未対応の共有ファイル形式です（shitateya-consistency-decisions v1 のみ対応）。",
    };
  }

  if (!Array.isArray(parsed.items)) {
    return { ok: false, errorMessage: "判断一覧（items）が見つかりません。" };
  }

  const byExactKey = new Map<string, ConsistencyFinding>();
  const byCutAndCat = new Map<string, ConsistencyFinding[]>();
  for (const finding of params.allFindings) {
    const exactKey = `${normalizeKey(finding.evidence.cutTitle)}\u0000${finding.category}\u0000${normalizeKey(finding.titleJa)}`;
    byExactKey.set(exactKey, finding);
    const pairKey = `${normalizeKey(finding.evidence.cutTitle)}\u0000${finding.category}`;
    const list = byCutAndCat.get(pairKey) ?? [];
    list.push(finding);
    byCutAndCat.set(pairKey, list);
  }

  const actions: PlannedConsistencyAction[] = [];
  let appliedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;
  let protectedCastingCount = 0;
  let correctedCount = 0;
  const unmatchedSet = new Set<string>();

  for (const rawItem of parsed.items) {
    if (!isRecord(rawItem)) {
      correctedCount += 1;
      continue;
    }

    const cutRes = cleanSingleLineText(rawItem.cutTitle);
    const titleRes = cleanSingleLineText(rawItem.titleJa);
    const reasonRes = cleanSingleLineText(rawItem.exceptionReason);
    const noteRes = cleanSingleLineText(rawItem.decisionNote);
    if (cutRes.corrected || titleRes.corrected || reasonRes.corrected || noteRes.corrected) {
      correctedCount += 1;
    }

    if (typeof rawItem.category !== "string" || !VALID_CATEGORIES.has(rawItem.category)) {
      correctedCount += 1;
      continue;
    }
    const category = rawItem.category as ConsistencyFindingCategory;

    if (typeof rawItem.disposition !== "string" || !VALID_DISPOSITIONS.has(rawItem.disposition)) {
      correctedCount += 1;
      continue;
    }
    const disposition = rawItem.disposition as ConsistencyDisposition;

    const exactKey = `${normalizeKey(cutRes.text)}\u0000${category}\u0000${normalizeKey(titleRes.text)}`;
    let target = byExactKey.get(exactKey);
    if (!target) {
      const pairKey = `${normalizeKey(cutRes.text)}\u0000${category}`;
      const pairMatches = byCutAndCat.get(pairKey) ?? [];
      if (pairMatches.length === 1) {
        target = pairMatches[0];
      }
    }

    if (!target) {
      const label = titleRes.text || cutRes.text || "（名称なし）";
      unmatchedSet.add(label);
      continue;
    }

    // 場面割り当て（#508）由来のカット固有例外は常に保護し、外部 JSON で上書きしない
    if (target.exceptionSource === "shot_casting_508") {
      protectedCastingCount += 1;
      skippedCount += 1;
      continue;
    }

    const hasExistingDecision = target.disposition !== "open";
    if (hasExistingDecision && (params.policy === "skip" || params.policy === "open_only")) {
      skippedCount += 1;
      continue;
    }

    if (disposition === "intentional_exception") {
      let reason = reasonRes.text;
      if (!reason) {
        reason = "共有判断ファイルから意図的例外として引継ぎ";
        correctedCount += 1;
      }
      actions.push({
        type: "set_exception",
        findingKey: target.findingKey,
        cutTitle: target.evidence.cutTitle,
        category: target.category,
        reason,
        replacedExisting: hasExistingDecision,
      });
    } else if (disposition === "deferred" || disposition === "acknowledged_for_manual_fix") {
      actions.push({
        type: "set_decision",
        findingKey: target.findingKey,
        status: disposition,
        note: noteRes.text,
        replacedExisting: hasExistingDecision,
      });
    } else {
      if (!hasExistingDecision) {
        skippedCount += 1;
        continue;
      }
      actions.push({
        type: "clear_to_open",
        findingKey: target.findingKey,
        replacedExisting: true,
      });
    }

    if (hasExistingDecision) overwrittenCount += 1;
    else appliedCount += 1;
  }

  const unmatchedSamples = Array.from(unmatchedSet);
  return {
    ok: true,
    actions,
    stats: {
      appliedCount,
      overwrittenCount,
      skippedCount,
      protectedCastingCount,
      correctedCount,
      unmatchedCount: unmatchedSamples.length,
      unmatchedSamples,
    },
  };
}

export function formatConsistencyImportSummary(stats: ConsistencyImportStats): string {
  const parts: string[] = [];
  if (stats.appliedCount > 0) parts.push(`反映 ${stats.appliedCount}件`);
  if (stats.overwrittenCount > 0) parts.push(`上書き ${stats.overwrittenCount}件`);
  if (stats.skippedCount > 0) parts.push(`スキップ ${stats.skippedCount}件`);
  if (stats.protectedCastingCount > 0)
    parts.push(`カット例外保護 ${stats.protectedCastingCount}件`);
  if (stats.correctedCount > 0) parts.push(`補正 ${stats.correctedCount}件`);
  if (stats.unmatchedCount > 0) {
    const sample = stats.unmatchedSamples.slice(0, 2).join("・");
    const suffix = stats.unmatchedCount > 2 ? " ほか" : "";
    parts.push(`該当なし ${stats.unmatchedCount}件（${sample}${suffix}）`);
  }
  return parts.length > 0
    ? `取り込み完了: ${parts.join("・")}`
    : "取り込み完了: 変更対象はありませんでした";
}
