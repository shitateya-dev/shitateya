import {
  ADOPTION_SCOPE_KIND_LABELS,
  type AdoptionScopeKind,
  type BibleEntryRevision,
  type BibleVersionDocument,
  canDeleteRevision,
  cloneBibleVersionDocument,
  type EpisodeAdoptionRecord,
  formatVersionLabel,
  getAdoptionsForEntry,
  getEntryRevisions,
} from "./bibleVersionEngine";
import type { WorldBibleEntry } from "./worldBibleEngine";

export const BIBLE_VERSION_PACK_SCHEMA = "shitateya.bibleVersionReport.v1" as const;
export const BIBLE_VERSION_HISTORY_LIMIT = 50;
export const CSV_UTF8_BOM = "\uFEFF";

export type BibleVersionFilterStatus = "all" | "adopted" | "unadopted" | "protected";
export type BibleVersionDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface BibleVersionUndoEntry {
  readonly doc: BibleVersionDocument;
  readonly label: string;
}

export interface BibleVersionUndoStack {
  readonly past: readonly BibleVersionUndoEntry[];
  readonly future: readonly BibleVersionUndoEntry[];
}

export function createEmptyBibleVersionUndoStack(): BibleVersionUndoStack {
  return { past: [], future: [] };
}

export function pushBibleVersionUndo(
  stack: BibleVersionUndoStack,
  previousDoc: BibleVersionDocument,
  label: string,
  limit = BIBLE_VERSION_HISTORY_LIMIT,
): BibleVersionUndoStack {
  const safeLimit = Math.max(1, Math.round(limit));
  const entry: BibleVersionUndoEntry = {
    doc: cloneBibleVersionDocument(previousDoc),
    label: sanitizeBibleText(label, 80) || "版管理操作",
  };
  const nextPast = [...stack.past, entry];
  return {
    past: nextPast.length > safeLimit ? nextPast.slice(nextPast.length - safeLimit) : nextPast,
    future: [],
  };
}

export function undoBibleVersion(
  stack: BibleVersionUndoStack,
  currentDoc: BibleVersionDocument,
): {
  nextStack: BibleVersionUndoStack;
  nextDoc: BibleVersionDocument;
  label: string;
} | null {
  if (stack.past.length === 0) return null;
  const target = stack.past[stack.past.length - 1];
  const currentEntry: BibleVersionUndoEntry = {
    doc: cloneBibleVersionDocument(currentDoc),
    label: target.label,
  };
  return {
    nextStack: {
      past: stack.past.slice(0, -1),
      future: [currentEntry, ...stack.future].slice(0, BIBLE_VERSION_HISTORY_LIMIT),
    },
    nextDoc: cloneBibleVersionDocument(target.doc),
    label: target.label,
  };
}

export function redoBibleVersion(
  stack: BibleVersionUndoStack,
  currentDoc: BibleVersionDocument,
): {
  nextStack: BibleVersionUndoStack;
  nextDoc: BibleVersionDocument;
  label: string;
} | null {
  if (stack.future.length === 0) return null;
  const target = stack.future[0];
  const currentEntry: BibleVersionUndoEntry = {
    doc: cloneBibleVersionDocument(currentDoc),
    label: target.label,
  };
  return {
    nextStack: {
      past: [...stack.past, currentEntry].slice(-BIBLE_VERSION_HISTORY_LIMIT),
      future: stack.future.slice(1),
    },
    nextDoc: cloneBibleVersionDocument(target.doc),
    label: target.label,
  };
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    }
  }
  return out;
}

/**
 * Strips control chars, trims whitespace, and strips local absolute path prefixes
 * so no `/Users/`, `/home/`, `C:\`, or `file://` ever leaks into exports or UI.
 */
export function sanitizeBibleText(raw: unknown, maxLength = 200): string {
  if (typeof raw !== "string") return "";
  let cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
  cleaned = cleaned.replace(
    /(?:file:\/\/\/?|\/Users\/[^\s"'|]+|\/home\/[^\s"'|]+|[A-Za-z]:\\[^\s"'|]+)/g,
    (match) => {
      const normalized = match.replace(/^file:\/\//i, "").replace(/\\/g, "/");
      return normalized.split("/").filter(Boolean).pop() ?? "ファイル";
    },
  );
  return cleaned.slice(0, maxLength);
}

/**
 * RFC4180 CSV escaping with spreadsheet formula-injection neutralization.
 */
export function escapeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function escapeMdCell(value: unknown): string {
  return sanitizeBibleText(String(value ?? ""), 240).replace(/\|/g, "\\|");
}

function isRevisionProtected(
  doc: BibleVersionDocument,
  entryId: string,
  versionId: string,
): boolean {
  return !canDeleteRevision(doc, entryId, versionId).allowed;
}

export function filterBibleVersionEntries(
  entries: readonly WorldBibleEntry[],
  doc: BibleVersionDocument,
  options: {
    query: string;
    status: BibleVersionFilterStatus;
  },
): readonly WorldBibleEntry[] {
  const q = sanitizeBibleText(options.query, 80).toLowerCase();
  return entries.filter((entry) => {
    const revs = getEntryRevisions(doc, entry.entryId);
    const adoptions = getAdoptionsForEntry(doc, entry.entryId);

    if (options.status === "adopted" && adoptions.length === 0) return false;
    if (options.status === "unadopted" && adoptions.length > 0) return false;
    if (
      options.status === "protected" &&
      !revs.some((r) => isRevisionProtected(doc, entry.entryId, r.versionId))
    ) {
      return false;
    }

    if (!q) return true;
    const haystack = [
      entry.title,
      entry.summary,
      entry.disambiguationTag,
      ...revs.map((r) => r.changeReason),
      ...revs.flatMap((r) => r.snapshot.linkedSamples.map((s) => `${s.capturedTitle} ${s.note}`)),
      ...adoptions.map((a) => `${a.scopeTitle} ${a.adoptedReason}`),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function filterBibleRevisions(
  revisions: readonly BibleEntryRevision[],
  adoptions: readonly EpisodeAdoptionRecord[],
  doc: BibleVersionDocument,
  entryId: string,
  options: {
    query: string;
    status: BibleVersionFilterStatus;
  },
): readonly BibleEntryRevision[] {
  const q = sanitizeBibleText(options.query, 80).toLowerCase();
  return revisions.filter((rev) => {
    const adopting = adoptions.filter((a) => a.adoptedVersionId === rev.versionId);
    const protectedFlag = isRevisionProtected(doc, entryId, rev.versionId);

    if (options.status === "adopted" && adopting.length === 0) return false;
    if (options.status === "unadopted" && adopting.length > 0) return false;
    if (options.status === "protected" && !protectedFlag) return false;

    if (!q) return true;
    const haystack = [
      rev.label,
      rev.changeReason,
      rev.snapshot.title,
      rev.snapshot.summary,
      ...rev.snapshot.linkedSamples.map((s) => `${s.capturedTitle} ${s.roleLabel} ${s.note}`),
      ...adopting.map((a) => a.scopeTitle),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export interface BibleVersionReportInput {
  readonly entry: WorldBibleEntry;
  readonly doc: BibleVersionDocument;
}

export interface ExportedBibleRevision {
  readonly label: string;
  readonly createdAt: string;
  readonly changeReason: string;
  readonly title: string;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly details: string;
  readonly samples: readonly {
    readonly title: string;
    readonly role: string;
    readonly note: string;
  }[];
  readonly adoptionCount: number;
  readonly protected: boolean;
}

export interface ExportedBibleAdoption {
  readonly scopeKind: AdoptionScopeKind;
  readonly scopeKindLabel: string;
  readonly scopeTitle: string;
  readonly adoptedVersion: string;
  readonly statusLabel: string;
  readonly pinned: boolean;
  readonly approved: boolean;
  readonly reason: string;
}

export function buildBibleVersionReportPayload(input: BibleVersionReportInput) {
  const { entry, doc } = input;
  const revisions = getEntryRevisions(doc, entry.entryId);
  const adoptions = getAdoptionsForEntry(doc, entry.entryId);

  const exportedRevisions: ExportedBibleRevision[] = revisions.map((rev) => {
    const count = adoptions.filter((a) => a.adoptedVersionId === rev.versionId).length;
    return {
      label: sanitizeBibleText(rev.label, 24),
      createdAt: sanitizeBibleText(rev.createdAtIso.replace("T", " ").slice(0, 16), 32),
      changeReason: sanitizeBibleText(rev.changeReason, 160),
      title: sanitizeBibleText(rev.snapshot.title, 100),
      summary: sanitizeBibleText(rev.snapshot.summary, 240),
      rules: rev.snapshot.rules.map((rule) => sanitizeBibleText(rule, 160)).filter(Boolean),
      details: sanitizeBibleText(rev.snapshot.details, 400),
      samples: rev.snapshot.linkedSamples.map((s) => ({
        title: sanitizeBibleText(s.capturedTitle || "見本素材", 100),
        role: sanitizeBibleText(s.roleLabel, 48),
        note: sanitizeBibleText(s.note, 120),
      })),
      adoptionCount: count,
      protected: isRevisionProtected(doc, entry.entryId, rev.versionId),
    };
  });

  const exportedAdoptions: ExportedBibleAdoption[] = adoptions.map((a) => ({
    scopeKind: a.scopeKind,
    scopeKindLabel: ADOPTION_SCOPE_KIND_LABELS[a.scopeKind] ?? "各話",
    scopeTitle: sanitizeBibleText(a.scopeTitle, 100),
    adoptedVersion: formatVersionLabel(a.adoptedVersionNumber),
    statusLabel: sanitizeBibleText(a.statusLabel || (a.pinned ? "承認済み固定" : "作業中"), 64),
    pinned: Boolean(a.pinned),
    approved: Boolean(a.approved),
    reason: sanitizeBibleText(a.adoptedReason, 160),
  }));

  return {
    schema: BIBLE_VERSION_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    entryTitle: sanitizeBibleText(entry.title, 100),
    revisions: exportedRevisions,
    adoptions: exportedAdoptions,
  };
}

/**
 * Exports clean Markdown version ledger with zero internal IDs or absolute paths.
 */
export function exportBibleVersionMarkdown(input: BibleVersionReportInput): string {
  const payload = buildBibleVersionReportPayload(input);
  const lines: string[] = [
    `# 設定資料・版台帳: ${payload.entryTitle}`,
    "",
    `- 登録版数: ${payload.revisions.length} 版`,
    `- 採用範囲数: ${payload.adoptions.length} 件`,
    "",
    "## 版スタック",
    "",
    "| 版 | 日時 | 変更理由 | 見本数 | 採用件数 | 保護 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];

  if (payload.revisions.length === 0) {
    lines.push("| 版なし | - | - | 0 | 0 | - |");
  } else {
    for (const r of payload.revisions) {
      lines.push(
        `| ${escapeMdCell(r.label)} | ${escapeMdCell(r.createdAt)} | ${escapeMdCell(r.changeReason)} | ${r.samples.length} | ${r.adoptionCount} | ${r.protected ? "削除保護" : "削除可"} |`,
      );
    }
  }

  lines.push(
    "",
    "## 各話・作品への採用状況",
    "",
    "| 範囲 | 対象名 | 採用版 | 保護 | 理由 |",
    "| --- | --- | --- | --- | --- |",
  );
  if (payload.adoptions.length === 0) {
    lines.push("| - | 採用記録なし | - | - | - |");
  } else {
    for (const a of payload.adoptions) {
      lines.push(
        `| ${escapeMdCell(a.scopeKindLabel)} | ${escapeMdCell(a.scopeTitle)} | ${escapeMdCell(a.adoptedVersion)} | ${a.pinned ? "承認固定" : "未固定"} | ${escapeMdCell(a.reason)} |`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Exports UTF-8 BOM RFC4180 CSV with formula-injection neutralization,
 * zero internal IDs, and zero local absolute paths.
 */
export function exportBibleVersionCsv(input: BibleVersionReportInput): string {
  const payload = buildBibleVersionReportPayload(input);
  const rows: string[][] = [
    ["種別", "版・範囲", "名称・対象", "日時・状態", "保護", "見本・採用", "理由・メモ"],
  ];
  for (const r of payload.revisions) {
    rows.push([
      "版履歴",
      r.label,
      r.title,
      r.createdAt,
      r.protected ? "削除保護" : "削除可",
      `見本${r.samples.length}/採用${r.adoptionCount}`,
      r.changeReason,
    ]);
  }
  for (const a of payload.adoptions) {
    rows.push([
      "採用範囲",
      `${a.scopeKindLabel}・${a.adoptedVersion}`,
      a.scopeTitle,
      a.statusLabel,
      a.pinned ? "承認固定" : "未固定",
      a.approved ? "承認済み" : "未承認",
      a.reason,
    ]);
  }
  return `${CSV_UTF8_BOM}${rows.map((r) => r.map((cell) => escapeCsvCell(cell)).join(",")).join("\r\n")}`;
}

/**
 * Exports clean JSON sharing pack with zero internal IDs or absolute paths.
 */
export function exportBibleVersionJson(input: BibleVersionReportInput): string {
  return JSON.stringify(buildBibleVersionReportPayload(input), null, 2);
}

const VALID_SCOPE_KINDS = new Set<AdoptionScopeKind>(["project", "episode", "scene", "cut"]);

function resolveUniqueScopeTitle(base: string, existingTitles: ReadonlySet<string>): string {
  const cleaned = sanitizeBibleText(base, 80) || "採用範囲";
  if (!existingTitles.has(cleaned.toLowerCase())) return cleaned;
  for (let n = 2; n <= 999; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${cleaned.slice(0, 80 - suffix.length)}${suffix}`;
    if (!existingTitles.has(candidate.toLowerCase())) return candidate;
  }
  return `${cleaned.slice(0, 76)} (別)`;
}

export interface BibleVersionImportResult {
  readonly ok: boolean;
  readonly message: string;
  readonly nextDoc: BibleVersionDocument;
  readonly addedRevisions: number;
  readonly addedAdoptions: number;
  readonly updatedAdoptions: number;
  readonly skippedCount: number;
}

/**
 * Safely imports a shared Bible Version JSON pack with duplicate policy
 * (`skip` / `overwrite` / `rename`), enum/text sanitization, pinned-adoption
 * protection, and malformed-input defense.
 */
export function importBibleVersionPack(
  currentDoc: BibleVersionDocument,
  entry: WorldBibleEntry,
  rawText: string,
  policy: BibleVersionDuplicatePolicy,
): BibleVersionImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: "読み込む JSON テキストが空です。",
      nextDoc: currentDoc,
      addedRevisions: 0,
      addedAdoptions: 0,
      updatedAdoptions: 0,
      skippedCount: 0,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      message: "JSON の形式が壊れているため読み込めませんでした。既存データは保持しています。",
      nextDoc: currentDoc,
      addedRevisions: 0,
      addedAdoptions: 0,
      updatedAdoptions: 0,
      skippedCount: 0,
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      message: "共有データの構造が正しくないため読み込めませんでした。",
      nextDoc: currentDoc,
      addedRevisions: 0,
      addedAdoptions: 0,
      updatedAdoptions: 0,
      skippedCount: 0,
    };
  }

  const payload = parsed as Record<string, unknown>;
  if (payload.schema !== BIBLE_VERSION_PACK_SCHEMA || !Array.isArray(payload.revisions)) {
    return {
      ok: false,
      message: "設定資料の版台帳共有パック形式と一致しないため読み込みを中止しました。",
      nextDoc: currentDoc,
      addedRevisions: 0,
      addedAdoptions: 0,
      updatedAdoptions: 0,
      skippedCount: 0,
    };
  }

  const nextDoc = cloneBibleVersionDocument(currentDoc);
  const existingRevs = nextDoc.revisionsByEntry[entry.entryId] ?? [];
  const nextRevs = [...existingRevs];
  const revReasonSet = new Set(existingRevs.map((r) => r.changeReason.toLowerCase()));
  let nextVerNum = existingRevs.reduce((max, r) => Math.max(max, r.versionNumber), 0) + 1;

  let addedRevisions = 0;
  let addedAdoptions = 0;
  let updatedAdoptions = 0;
  let skippedCount = 0;
  let seq = 0;

  for (const rawRev of payload.revisions.slice(0, 50)) {
    if (!rawRev || typeof rawRev !== "object") {
      skippedCount += 1;
      continue;
    }
    const r = rawRev as Record<string, unknown>;
    const reason = sanitizeBibleText(r.changeReason, 160) || "共有データから取り込み";
    const dupIdx = nextRevs.findIndex(
      (item) => item.changeReason.toLowerCase() === reason.toLowerCase(),
    );
    if (dupIdx >= 0 && policy === "skip") {
      skippedCount += 1;
      continue;
    }
    const finalReason =
      dupIdx >= 0 && policy === "rename" ? resolveUniqueScopeTitle(reason, revReasonSet) : reason;

    if (dupIdx >= 0 && policy === "overwrite") {
      const target = nextRevs[dupIdx];
      nextRevs[dupIdx] = {
        ...target,
        changeReason: finalReason,
        snapshot: {
          ...target.snapshot,
          title: sanitizeBibleText(r.title, 100) || target.snapshot.title,
          summary: sanitizeBibleText(r.summary, 240) || target.snapshot.summary,
          rules: Array.isArray(r.rules)
            ? r.rules.map((x) => sanitizeBibleText(x, 160)).filter(Boolean)
            : target.snapshot.rules,
          details: sanitizeBibleText(r.details, 400) || target.snapshot.details,
        },
      };
      addedRevisions += 1;
      continue;
    }

    seq += 1;
    const verNum = nextVerNum;
    nextVerNum += 1;
    revReasonSet.add(finalReason.toLowerCase());
    nextRevs.push({
      versionId: `rev_imp_${Date.now().toString(36)}_${seq}`,
      entryId: entry.entryId,
      versionNumber: verNum,
      label: formatVersionLabel(verNum),
      createdAtIso: new Date().toISOString(),
      changeReason: finalReason,
      authorLabel: "共有取り込み",
      snapshot: {
        kind: entry.kind,
        title: sanitizeBibleText(r.title, 100) || entry.title,
        disambiguationTag: entry.disambiguationTag,
        summary: sanitizeBibleText(r.summary, 240) || entry.summary,
        rules: Array.isArray(r.rules)
          ? r.rules.map((x) => sanitizeBibleText(x, 160)).filter(Boolean)
          : [...entry.rules],
        details: sanitizeBibleText(r.details, 400) || entry.details,
        linkedSamples: [],
      },
    });
    addedRevisions += 1;
  }

  nextDoc.revisionsByEntry[entry.entryId] = nextRevs;
  const fallbackRev = nextRevs[nextRevs.length - 1];
  const rawAdoptions = Array.isArray(payload.adoptions) ? payload.adoptions : [];
  const existingTitles = new Set(
    nextDoc.adoptions
      .filter((a) => a.entryId === entry.entryId)
      .map((a) => a.scopeTitle.toLowerCase()),
  );

  for (const rawAdopt of rawAdoptions.slice(0, 100)) {
    if (!rawAdopt || typeof rawAdopt !== "object" || !fallbackRev) {
      skippedCount += 1;
      continue;
    }
    const a = rawAdopt as Record<string, unknown>;
    const rawTitle = sanitizeBibleText(a.scopeTitle, 80);
    if (!rawTitle) {
      skippedCount += 1;
      continue;
    }
    const scopeKind: AdoptionScopeKind =
      typeof a.scopeKind === "string" && VALID_SCOPE_KINDS.has(a.scopeKind as AdoptionScopeKind)
        ? (a.scopeKind as AdoptionScopeKind)
        : "episode";
    const wantPinned = typeof a.pinned === "boolean" ? a.pinned : false;
    const reason = sanitizeBibleText(a.reason, 160) || "共有データから取り込み";
    const matchIdx = nextDoc.adoptions.findIndex(
      (item) =>
        item.entryId === entry.entryId && item.scopeTitle.toLowerCase() === rawTitle.toLowerCase(),
    );

    if (matchIdx >= 0) {
      const existing = nextDoc.adoptions[matchIdx];
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        // Strictly protect approved / pinned adoptions from unpinning or silent downgrade
        if (existing.pinned || existing.approved) {
          skippedCount += 1;
          continue;
        }
        nextDoc.adoptions[matchIdx] = {
          ...existing,
          adoptedReason: reason,
          pinned: existing.pinned || wantPinned,
        };
        updatedAdoptions += 1;
        continue;
      }
    }

    const finalTitle =
      matchIdx >= 0 && policy === "rename"
        ? resolveUniqueScopeTitle(rawTitle, existingTitles)
        : rawTitle;
    existingTitles.add(finalTitle.toLowerCase());
    seq += 1;
    const slug = `imp_${Date.now().toString(36)}_${seq}`;
    nextDoc.adoptions.push({
      recordId: `${entry.entryId}::${scopeKind}:${slug}`,
      entryId: entry.entryId,
      scopeKind,
      scopeId: slug,
      projectId: null,
      projectTitle: finalTitle,
      seriesId: null,
      episodeId: scopeKind === "episode" ? slug : null,
      episodeNumber: null,
      scopeTitle: finalTitle,
      statusLabel: wantPinned ? "承認済み固定" : "作業中",
      adoptedVersionId: fallbackRev.versionId,
      adoptedVersionNumber: fallbackRev.versionNumber,
      previousVersionId: null,
      previousVersionNumber: null,
      pinned: wantPinned,
      approved: wantPinned,
      approvedAtIso: wantPinned ? new Date().toISOString() : null,
      adoptedAtIso: new Date().toISOString(),
      adoptedReason: reason,
      adoptionHistory: [],
    });
    addedAdoptions += 1;
  }

  return {
    ok: true,
    message: `読み込み完了: 版 ${addedRevisions}件・採用追加 ${addedAdoptions}件・更新 ${updatedAdoptions}件・スキップ ${skippedCount}件`,
    nextDoc,
    addedRevisions,
    addedAdoptions,
    updatedAdoptions,
    skippedCount,
  };
}
