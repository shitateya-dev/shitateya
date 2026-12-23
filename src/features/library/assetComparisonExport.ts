import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import { buildAssetComparisonReport } from "./assetLibraryStyleBible";

export const ASSET_COMP_MEMOS_STORAGE_KEY = "shitateya.assetLibrary.comparisonMemos.v1";
export const ASSET_COMP_SHARE_SCHEMA = "shitateya.asset-comparison-pack";
export const ASSET_COMP_SHARE_VERSION = 1;
export const ASSET_COMP_HISTORY_LIMIT = 50;

export const COMP_TITLE_MAX_LEN = 60;
export const COMP_NOTE_MAX_LEN = 240;
export const COMP_LABEL_MAX_LEN = 80;

export type ComparisonVerdict = "adopt_a" | "adopt_b" | "hold" | "revisit";
export type AssetComparisonShareFormat = "markdown" | "csv" | "json";
export type AssetComparisonImportPolicy = "skip" | "overwrite" | "rename";

export const COMPARISON_VERDICT_OPTIONS: readonly {
  readonly id: ComparisonVerdict;
  readonly labelJa: string;
}[] = [
  { id: "adopt_a", labelJa: "候補 A 採用" },
  { id: "adopt_b", labelJa: "候補 B 採用" },
  { id: "hold", labelJa: "保留" },
  { id: "revisit", labelJa: "再検討" },
];

export function getComparisonVerdictLabel(verdict: ComparisonVerdict): string {
  return COMPARISON_VERDICT_OPTIONS.find((opt) => opt.id === verdict)?.labelJa ?? "保留";
}

export function isValidComparisonVerdict(value: unknown): value is ComparisonVerdict {
  return value === "adopt_a" || value === "adopt_b" || value === "hold" || value === "revisit";
}

export interface ComparisonMemoRecord {
  readonly id: string;
  readonly title: string;
  readonly leftTitle: string;
  readonly rightTitle: string;
  readonly leftFilename: string;
  readonly rightFilename: string;
  readonly verdict: ComparisonVerdict;
  readonly note: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
}

export interface ComparisonDraftState {
  readonly title: string;
  readonly verdict: ComparisonVerdict;
  readonly note: string;
}

export interface ComparisonHistorySnapshot {
  readonly draft: ComparisonDraftState;
  readonly memos: readonly ComparisonMemoRecord[];
  readonly swapCount: number;
}

export interface ComparisonHistoryStack {
  readonly past: readonly ComparisonHistorySnapshot[];
  readonly future: readonly ComparisonHistorySnapshot[];
}

export interface ComparisonStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AssetComparisonShareMemoPayload {
  readonly title: string;
  readonly leftTitle: string;
  readonly rightTitle: string;
  readonly leftFilename: string;
  readonly rightFilename: string;
  readonly verdict: ComparisonVerdict;
  readonly note: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
}

export interface AssetComparisonSharePayload {
  readonly schema: typeof ASSET_COMP_SHARE_SCHEMA;
  readonly version: typeof ASSET_COMP_SHARE_VERSION;
  readonly exportedAt: string;
  readonly pair: {
    readonly leftTitle: string;
    readonly rightTitle: string;
    readonly ratingVerdictJa: string;
    readonly commonTags: readonly string[];
    readonly commonalities: readonly string[];
    readonly differences: readonly string[];
    readonly draftVerdict: ComparisonVerdict;
    readonly draftNote: string;
  };
  readonly memos: readonly AssetComparisonShareMemoPayload[];
}

export interface AssetComparisonImportResult {
  readonly ok: boolean;
  readonly memos: readonly ComparisonMemoRecord[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly sanitizedCount: number;
  readonly error: string | null;
}

function resolveStorage(storage?: ComparisonStorageLike | null): ComparisonStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

export function sanitizeComparisonText(raw: string, maxLen: number): string {
  const withoutControls = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  return withoutControls.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function stripAbsolutePaths(raw: string): string {
  return raw
    .replace(/file:\/\/[^\s,"'|]+/gi, "[保存先]")
    .replace(/\/Users\/[^\s,"'|]+/g, "[保存先]")
    .replace(/\/home\/[^\s,"'|]+/g, "[保存先]")
    .replace(/[A-Za-z]:\\[^\s,"'|]+/g, "[保存先]");
}

function cleanDisplayText(raw: string, maxLen: number): string {
  return sanitizeComparisonText(stripAbsolutePaths(raw), maxLen);
}

function makeInternalMemoId(existingIds: ReadonlySet<string>): string {
  let seq = existingIds.size + 1;
  let candidate = `cmp_${Date.now().toString(36)}_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `cmp_${Date.now().toString(36)}_${seq}`;
  }
  return candidate;
}

function normalizeMemoRecord(raw: unknown): ComparisonMemoRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" ? sanitizeComparisonText(rec.id, 80) : "";
  const title =
    typeof rec.title === "string" ? cleanDisplayText(rec.title, COMP_TITLE_MAX_LEN) : "";
  if (!id || !title) return null;
  const leftTitle =
    typeof rec.leftTitle === "string" ? cleanDisplayText(rec.leftTitle, COMP_LABEL_MAX_LEN) : "";
  const rightTitle =
    typeof rec.rightTitle === "string" ? cleanDisplayText(rec.rightTitle, COMP_LABEL_MAX_LEN) : "";
  const leftFilename =
    typeof rec.leftFilename === "string"
      ? cleanDisplayText(rec.leftFilename, COMP_LABEL_MAX_LEN)
      : "";
  const rightFilename =
    typeof rec.rightFilename === "string"
      ? cleanDisplayText(rec.rightFilename, COMP_LABEL_MAX_LEN)
      : "";
  const verdict: ComparisonVerdict = isValidComparisonVerdict(rec.verdict) ? rec.verdict : "hold";
  const note = typeof rec.note === "string" ? cleanDisplayText(rec.note, COMP_NOTE_MAX_LEN) : "";
  const updatedAt =
    typeof rec.updatedAt === "string" && rec.updatedAt.trim()
      ? rec.updatedAt
      : new Date().toISOString();
  return {
    id,
    title,
    leftTitle: leftTitle || "候補 A",
    rightTitle: rightTitle || "候補 B",
    leftFilename,
    rightFilename,
    verdict,
    note,
    favorite: Boolean(rec.favorite),
    updatedAt,
  };
}

export function loadComparisonMemos(
  storage?: ComparisonStorageLike | null,
): ComparisonMemoRecord[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(ASSET_COMP_MEMOS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    const seenTitles = new Set<string>();
    const out: ComparisonMemoRecord[] = [];
    for (const item of parsed) {
      const normalized = normalizeMemoRecord(item);
      if (!normalized) continue;
      const tKey = normalized.title.toLowerCase();
      if (seenIds.has(normalized.id) || seenTitles.has(tKey)) continue;
      seenIds.add(normalized.id);
      seenTitles.add(tKey);
      out.push(normalized);
    }
    return out;
  } catch {
    return [];
  }
}

export function saveComparisonMemos(
  memos: readonly ComparisonMemoRecord[],
  storage?: ComparisonStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(ASSET_COMP_MEMOS_STORAGE_KEY, JSON.stringify(memos));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function addComparisonMemo(
  memos: readonly ComparisonMemoRecord[],
  input: {
    readonly title: string;
    readonly leftTitle: string;
    readonly rightTitle: string;
    readonly leftFilename: string;
    readonly rightFilename: string;
    readonly verdict: ComparisonVerdict;
    readonly note: string;
    readonly favorite?: boolean;
  },
  options?: { readonly nowIso?: string },
): {
  readonly ok: boolean;
  readonly memos: ComparisonMemoRecord[];
  readonly memo: ComparisonMemoRecord | null;
  readonly reason: "empty_title" | "duplicate_title" | null;
} {
  const title = cleanDisplayText(input.title, COMP_TITLE_MAX_LEN);
  if (!title) return { ok: false, memos: [...memos], memo: null, reason: "empty_title" };
  if (memos.some((m) => m.title.trim().toLowerCase() === title.toLowerCase())) {
    return { ok: false, memos: [...memos], memo: null, reason: "duplicate_title" };
  }
  const existingIds = new Set(memos.map((m) => m.id));
  const memo: ComparisonMemoRecord = {
    id: makeInternalMemoId(existingIds),
    title,
    leftTitle: cleanDisplayText(input.leftTitle, COMP_LABEL_MAX_LEN) || "候補 A",
    rightTitle: cleanDisplayText(input.rightTitle, COMP_LABEL_MAX_LEN) || "候補 B",
    leftFilename: cleanDisplayText(input.leftFilename, COMP_LABEL_MAX_LEN),
    rightFilename: cleanDisplayText(input.rightFilename, COMP_LABEL_MAX_LEN),
    verdict: isValidComparisonVerdict(input.verdict) ? input.verdict : "hold",
    note: cleanDisplayText(input.note, COMP_NOTE_MAX_LEN),
    favorite: Boolean(input.favorite),
    updatedAt: options?.nowIso ?? new Date().toISOString(),
  };
  return { ok: true, memos: [memo, ...memos], memo, reason: null };
}

export function toggleComparisonMemoFavorite(
  memos: readonly ComparisonMemoRecord[],
  memoId: string,
): ComparisonMemoRecord[] {
  return memos.map((m) => (m.id === memoId ? { ...m, favorite: !m.favorite } : m));
}

export function deleteComparisonMemo(
  memos: readonly ComparisonMemoRecord[],
  memoId: string,
): ComparisonMemoRecord[] {
  return memos.filter((m) => m.id !== memoId);
}

export function filterAndSortComparisonMemos(
  memos: readonly ComparisonMemoRecord[],
  query = "",
): ComparisonMemoRecord[] {
  const needle = query.trim().toLowerCase();
  const filtered = memos.filter((m) => {
    if (!needle) return true;
    const hay = [
      m.title,
      m.leftTitle,
      m.rightTitle,
      m.leftFilename,
      m.rightFilename,
      getComparisonVerdictLabel(m.verdict),
      m.note,
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(needle);
  });
  return filtered
    .map((memo, idx) => ({ memo, idx }))
    .sort((a, b) => {
      if (a.memo.favorite !== b.memo.favorite) return a.memo.favorite ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((item) => item.memo);
}

export function createEmptyComparisonHistory(): ComparisonHistoryStack {
  return { past: [], future: [] };
}

export function pushComparisonHistory(
  stack: ComparisonHistoryStack,
  snapshot: ComparisonHistorySnapshot,
  limit = ASSET_COMP_HISTORY_LIMIT,
): ComparisonHistoryStack {
  const nextPast = [...stack.past, snapshot];
  return {
    past: nextPast.length > limit ? nextPast.slice(nextPast.length - limit) : nextPast,
    future: [],
  };
}

export function undoComparisonHistory(
  stack: ComparisonHistoryStack,
  current: ComparisonHistorySnapshot,
): { readonly stack: ComparisonHistoryStack; readonly snapshot: ComparisonHistorySnapshot | null } {
  if (stack.past.length === 0) return { stack, snapshot: null };
  const prev = stack.past[stack.past.length - 1];
  return {
    stack: {
      past: stack.past.slice(0, stack.past.length - 1),
      future: [current, ...stack.future].slice(0, ASSET_COMP_HISTORY_LIMIT),
    },
    snapshot: prev,
  };
}

export function redoComparisonHistory(
  stack: ComparisonHistoryStack,
  current: ComparisonHistorySnapshot,
): { readonly stack: ComparisonHistoryStack; readonly snapshot: ComparisonHistorySnapshot | null } {
  if (stack.future.length === 0) return { stack, snapshot: null };
  const next = stack.future[0];
  return {
    stack: {
      past: [...stack.past, current].slice(-ASSET_COMP_HISTORY_LIMIT),
      future: stack.future.slice(1),
    },
    snapshot: next,
  };
}

function escapeMarkdownCell(raw: string): string {
  return stripAbsolutePaths(raw).replace(/\|/g, "｜").replace(/\r?\n/g, " ");
}

function escapeCsvCell(raw: string | number | boolean): string {
  let str = stripAbsolutePaths(String(raw));
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportAssetComparisonMarkdown(
  leftEntry: AssetLibraryEntryDto_Serialize,
  rightEntry: AssetLibraryEntryDto_Serialize,
  draft: ComparisonDraftState,
  memos: readonly ComparisonMemoRecord[],
): string {
  const report = buildAssetComparisonReport(leftEntry, rightEntry);
  const lines: string[] = [
    "# 共有素材 2 件比較・控えレポート",
    "",
    `- 候補 A: ${escapeMarkdownCell(report.left.title)}（${escapeMarkdownCell(report.left.kindLabelJa)}・評価 ${report.left.rating}/5）`,
    `- 候補 B: ${escapeMarkdownCell(report.right.title)}（${escapeMarkdownCell(report.right.kindLabelJa)}・評価 ${report.right.rating}/5）`,
    `- 評価判定: ${escapeMarkdownCell(report.ratingVerdictJa)}`,
    `- 現在の採否メモ: ${getComparisonVerdictLabel(draft.verdict)}${draft.note ? `（${escapeMarkdownCell(draft.note)}）` : ""}`,
    `- 共通タグ: ${report.commonTags.length > 0 ? report.commonTags.map(escapeMarkdownCell).join(", ") : "なし"}`,
    "",
    "## 共通点と相違点",
    "",
    `- 共通点: ${report.commonalities.length > 0 ? report.commonalities.map(escapeMarkdownCell).join(" / ") : "特筆すべき共通点なし"}`,
    `- 相違点: ${report.differences.length > 0 ? report.differences.map(escapeMarkdownCell).join(" / ") : "主な仕様は一致"}`,
    "",
    "## 保存済み比較控え",
    "",
  ];
  if (memos.length === 0) {
    lines.push("（保存済みの比較控えはまだありません）");
  } else {
    lines.push(
      "| ★ | 控えタイトル | 候補 A | 候補 B | 採否判断 | メモ |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const m of memos) {
      lines.push(
        `| ${m.favorite ? "★" : ""} | ${escapeMarkdownCell(m.title)} | ${escapeMarkdownCell(m.leftTitle)} | ${escapeMarkdownCell(m.rightTitle)} | ${getComparisonVerdictLabel(m.verdict)} | ${escapeMarkdownCell(m.note)} |`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export function exportAssetComparisonCsv(
  leftEntry: AssetLibraryEntryDto_Serialize,
  rightEntry: AssetLibraryEntryDto_Serialize,
  draft: ComparisonDraftState,
  memos: readonly ComparisonMemoRecord[],
): string {
  const report = buildAssetComparisonReport(leftEntry, rightEntry);
  const header = ["区分", "タイトル", "★お気に入り", "候補A", "候補B", "採否判断", "メモ・要約"]
    .map(escapeCsvCell)
    .join(",");

  const lines: string[] = [
    header,
    [
      "現在比較中",
      draft.title || "現在の比較",
      "",
      report.left.title,
      report.right.title,
      getComparisonVerdictLabel(draft.verdict),
      draft.note || report.ratingVerdictJa,
    ]
      .map(escapeCsvCell)
      .join(","),
  ];

  for (const m of memos) {
    lines.push(
      [
        "比較控え",
        m.title,
        m.favorite ? "あり" : "",
        m.leftTitle,
        m.rightTitle,
        getComparisonVerdictLabel(m.verdict),
        m.note,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function exportAssetComparisonJson(
  leftEntry: AssetLibraryEntryDto_Serialize,
  rightEntry: AssetLibraryEntryDto_Serialize,
  draft: ComparisonDraftState,
  memos: readonly ComparisonMemoRecord[],
  options?: { readonly nowIso?: string },
): string {
  const report = buildAssetComparisonReport(leftEntry, rightEntry);
  const payload: AssetComparisonSharePayload = {
    schema: ASSET_COMP_SHARE_SCHEMA,
    version: ASSET_COMP_SHARE_VERSION,
    exportedAt: options?.nowIso ?? new Date().toISOString(),
    pair: {
      leftTitle: stripAbsolutePaths(report.left.title),
      rightTitle: stripAbsolutePaths(report.right.title),
      ratingVerdictJa: stripAbsolutePaths(report.ratingVerdictJa),
      commonTags: report.commonTags.map(stripAbsolutePaths),
      commonalities: report.commonalities.map(stripAbsolutePaths),
      differences: report.differences.map(stripAbsolutePaths),
      draftVerdict: draft.verdict,
      draftNote: cleanDisplayText(draft.note, COMP_NOTE_MAX_LEN),
    },
    memos: memos.map((m) => ({
      title: stripAbsolutePaths(m.title),
      leftTitle: stripAbsolutePaths(m.leftTitle),
      rightTitle: stripAbsolutePaths(m.rightTitle),
      leftFilename: stripAbsolutePaths(m.leftFilename),
      rightFilename: stripAbsolutePaths(m.rightFilename),
      verdict: m.verdict,
      note: stripAbsolutePaths(m.note),
      favorite: m.favorite,
      updatedAt: m.updatedAt,
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function exportAssetComparisonByFormat(
  format: AssetComparisonShareFormat,
  leftEntry: AssetLibraryEntryDto_Serialize,
  rightEntry: AssetLibraryEntryDto_Serialize,
  draft: ComparisonDraftState,
  memos: readonly ComparisonMemoRecord[],
  options?: { readonly nowIso?: string },
): string {
  if (format === "markdown")
    return exportAssetComparisonMarkdown(leftEntry, rightEntry, draft, memos);
  if (format === "csv") return exportAssetComparisonCsv(leftEntry, rightEntry, draft, memos);
  return exportAssetComparisonJson(leftEntry, rightEntry, draft, memos, options);
}

function makeUniqueMemoTitle(base: string, usedLower: ReadonlySet<string>): string {
  const clean = cleanDisplayText(base, COMP_TITLE_MAX_LEN - 4) || "取込控え";
  let n = 2;
  let candidate = `${clean} (${n})`;
  while (usedLower.has(candidate.toLowerCase())) {
    n += 1;
    candidate = `${clean} (${n})`;
  }
  return candidate.slice(0, COMP_TITLE_MAX_LEN);
}

export function importAssetComparisonJson(
  existingMemos: readonly ComparisonMemoRecord[],
  rawJson: string,
  policy: AssetComparisonImportPolicy,
  options?: { readonly nowIso?: string },
): AssetComparisonImportResult {
  const fail = (error: string): AssetComparisonImportResult => ({
    ok: false,
    memos: [...existingMemos],
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    sanitizedCount: 0,
    error,
  });

  if (!rawJson.trim()) {
    return fail("読み込む共有 JSON を入力するかファイルを選択してください。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("共有 JSON の形式が正しくないため読み込めませんでした。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("共有データの構造が正しくないため読み込めませんでした。");
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.schema !== ASSET_COMP_SHARE_SCHEMA || !Array.isArray(rec.memos)) {
    return fail("対応していない共有データ形式です（memos 一覧が見つかりません）。");
  }

  const nowIso = options?.nowIso ?? new Date().toISOString();
  const nextMemos = [...existingMemos];
  const existingIds = new Set(nextMemos.map((m) => m.id));
  const usedTitlesLower = new Set(nextMemos.map((m) => m.title.trim().toLowerCase()));

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let sanitizedCount = 0;

  for (const item of rec.memos) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedCount += 1;
      continue;
    }
    const entry = item as Record<string, unknown>;
    const rawTitle = typeof entry.title === "string" ? entry.title : "";
    const title = cleanDisplayText(rawTitle, COMP_TITLE_MAX_LEN);
    if (!title) {
      skippedCount += 1;
      continue;
    }
    if (title !== rawTitle.trim()) sanitizedCount += 1;

    const rawNote = typeof entry.note === "string" ? entry.note : "";
    const note = cleanDisplayText(rawNote, COMP_NOTE_MAX_LEN);
    if (note !== rawNote.trim()) sanitizedCount += 1;

    const rawVerdict = entry.verdict;
    const verdict: ComparisonVerdict = isValidComparisonVerdict(rawVerdict) ? rawVerdict : "hold";
    if (!isValidComparisonVerdict(rawVerdict)) sanitizedCount += 1;

    const leftTitle =
      typeof entry.leftTitle === "string"
        ? cleanDisplayText(entry.leftTitle, COMP_LABEL_MAX_LEN) || "候補 A"
        : "候補 A";
    const rightTitle =
      typeof entry.rightTitle === "string"
        ? cleanDisplayText(entry.rightTitle, COMP_LABEL_MAX_LEN) || "候補 B"
        : "候補 B";
    const leftFilename =
      typeof entry.leftFilename === "string"
        ? cleanDisplayText(entry.leftFilename, COMP_LABEL_MAX_LEN)
        : "";
    const rightFilename =
      typeof entry.rightFilename === "string"
        ? cleanDisplayText(entry.rightFilename, COMP_LABEL_MAX_LEN)
        : "";

    const key = title.toLowerCase();
    const matchIdx = nextMemos.findIndex((m) => m.title.trim().toLowerCase() === key);
    if (matchIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const prev = nextMemos[matchIdx];
        nextMemos[matchIdx] = {
          ...prev,
          title,
          leftTitle,
          rightTitle,
          leftFilename,
          rightFilename,
          verdict,
          note,
          favorite: Boolean(entry.favorite),
          updatedAt: nowIso,
        };
        overwrittenCount += 1;
        continue;
      }
      const renamed = makeUniqueMemoTitle(title, usedTitlesLower);
      const id = makeInternalMemoId(existingIds);
      existingIds.add(id);
      usedTitlesLower.add(renamed.toLowerCase());
      nextMemos.unshift({
        id,
        title: renamed,
        leftTitle,
        rightTitle,
        leftFilename,
        rightFilename,
        verdict,
        note,
        favorite: Boolean(entry.favorite),
        updatedAt: nowIso,
      });
      renamedCount += 1;
      continue;
    }

    const id = makeInternalMemoId(existingIds);
    existingIds.add(id);
    usedTitlesLower.add(key);
    nextMemos.unshift({
      id,
      title,
      leftTitle,
      rightTitle,
      leftFilename,
      rightFilename,
      verdict,
      note,
      favorite: Boolean(entry.favorite),
      updatedAt: nowIso,
    });
    addedCount += 1;
  }

  return {
    ok: true,
    memos: nextMemos,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    sanitizedCount,
    error: null,
  };
}

const FORBIDDEN_COMP_LEAK_PATTERNS: readonly RegExp[] = [
  /\bentryId\b/,
  /\bleftId\b/,
  /\brightId\b/,
  /\brecordId\b/,
  /\bprojectId\b/,
  /\bassetId\b/,
  /\bcmp_/,
  /\/Users\//,
  /\/home\//,
  /[A-Za-z]:\\/,
  /file:\/\//i,
];

export function detectAssetComparisonLeak(text: string): string[] {
  const hits: string[] = [];
  for (const pat of FORBIDDEN_COMP_LEAK_PATTERNS) {
    if (pat.test(text)) hits.push(pat.source);
  }
  return hits;
}
