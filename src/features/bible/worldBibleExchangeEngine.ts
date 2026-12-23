/**
 * 設定資料（World Bible）の外部配布用書き出し（Markdown 仕様書・RFC4180 CSV 台帳・JSON パック）、
 * 重複解決付き JSON 一括取り込み、および複数選択一括操作のための純粋エンジン（Issue #688）。
 *
 * 内部識別子（entryId / wb_...）は外部配布出力へ一切含めない。
 */
import {
  canUseSeriesScope,
  cloneWorldBibleEntry,
  createWorldBibleEntry,
  getWorldBibleScopeLabel,
  normalizeWorldBibleTags,
  WORLD_BIBLE_KIND_META,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
  type WorldBibleScope,
} from "./worldBibleEngine";

export type BibleImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface BibleExportEntryPayload {
  readonly kind: WorldBibleEntryKind;
  readonly title: string;
  readonly disambiguationTag: string;
  readonly scope: WorldBibleScope;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly details: string;
  readonly tags: readonly string[];
  readonly linkedSampleCount: number;
}

export interface BibleImportResult {
  readonly ok: boolean;
  readonly entries: WorldBibleEntry[];
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly invalidCount: number;
  readonly error?: string;
}

const VALID_KINDS = new Set<string>(WORLD_BIBLE_KIND_ORDER);

function escapeMarkdownCell(raw: string): string {
  return raw
    .replace(/\|/g, "\\|")
    .replace(/\r?\n+/g, " ")
    .trim();
}

function escapeCsvCell(raw: string): string {
  const needsQuotes = /[",\r\n]/.test(raw);
  if (!needsQuotes) return raw;
  return `"${raw.replace(/"/g, '""')}"`;
}

function entryConflictKey(title: string, kind: WorldBibleEntryKind): string {
  return `${kind}::${title.trim().toLowerCase()}`;
}

function buildUniqueRenamedTitle(
  baseTitle: string,
  kind: WorldBibleEntryKind,
  existingKeys: ReadonlySet<string>,
  suffix = "取込",
): string {
  const cleanBase = baseTitle.trim() || "名称未設定";
  const candidate1 = `${cleanBase}（${suffix}）`;
  if (!existingKeys.has(entryConflictKey(candidate1, kind))) {
    return candidate1;
  }
  for (let i = 2; i <= 999; i += 1) {
    const candidate = `${cleanBase}（${suffix} ${i}）`;
    if (!existingKeys.has(entryConflictKey(candidate, kind))) {
      return candidate;
    }
  }
  return `${cleanBase}（${suffix} ${Date.now()}）`;
}

export function exportWorldBibleToMarkdown(
  entries: readonly WorldBibleEntry[],
  documentTitle = "設定資料仕様書",
): string {
  const lines: string[] = [`# ${documentTitle}`, ""];
  if (entries.length === 0) {
    lines.push("登録されている設定資料はありません。");
    return lines.join("\n");
  }

  lines.push(`全 ${entries.length} 件`, "");
  lines.push("## 一覧サマリー", "");
  lines.push("| 種別 | 適用範囲 | 名称 | 区別メモ | タグ | 見本数 |");
  lines.push("| --- | --- | --- | --- | --- | ---: |");
  for (const entry of entries) {
    const kindLabel = escapeMarkdownCell(WORLD_BIBLE_KIND_META[entry.kind].shortLabelJa);
    const scopeLabel = escapeMarkdownCell(getWorldBibleScopeLabel(entry.scope));
    const title = escapeMarkdownCell(entry.title);
    const disambig = escapeMarkdownCell(entry.disambiguationTag || "-");
    const tags = escapeMarkdownCell(normalizeWorldBibleTags(entry.tags).join(", ") || "-");
    lines.push(
      `| ${kindLabel} | ${scopeLabel} | ${title} | ${disambig} | ${tags} | ${entry.linkedSamples.length} |`,
    );
  }

  lines.push("", "## 詳細", "");
  for (const entry of entries) {
    const kindLabel = WORLD_BIBLE_KIND_META[entry.kind].labelJa;
    const scopeLabel = getWorldBibleScopeLabel(entry.scope);
    const tags = normalizeWorldBibleTags(entry.tags);
    lines.push(`### ${entry.title.replace(/\r?\n+/g, " ").trim()}`, "");
    lines.push(`- **種別**: ${kindLabel}`);
    lines.push(`- **適用範囲**: ${scopeLabel}`);
    if (entry.disambiguationTag.trim()) {
      lines.push(`- **区別メモ**: ${entry.disambiguationTag.trim()}`);
    }
    if (tags.length > 0) {
      lines.push(`- **タグ**: ${tags.join(", ")}`);
    }
    lines.push(`- **見本リンク件数**: ${entry.linkedSamples.length} 件`);
    if (entry.summary.trim()) {
      lines.push("", `**要点**: ${entry.summary.trim()}`);
    }
    if (entry.rules.length > 0) {
      lines.push("", "**守るべき決まり**:");
      for (const rule of entry.rules) {
        lines.push(`- ${rule.replace(/\r?\n+/g, " ").trim()}`);
      }
    }
    if (entry.details.trim()) {
      lines.push("", "**詳細メモ**:", "", entry.details.trim());
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

export const WORLD_BIBLE_CSV_HEADERS = [
  "種別",
  "適用範囲",
  "名称",
  "区別メモ",
  "要点",
  "守るべき決まり",
  "詳細メモ",
  "タグ",
  "見本リンク件数",
] as const;

export function exportWorldBibleToCsv(
  entries: readonly WorldBibleEntry[],
  options?: { readonly includeBom?: boolean },
): string {
  const rows: string[] = [WORLD_BIBLE_CSV_HEADERS.map(escapeCsvCell).join(",")];
  for (const entry of entries) {
    const cells = [
      WORLD_BIBLE_KIND_META[entry.kind].shortLabelJa,
      getWorldBibleScopeLabel(entry.scope),
      entry.title,
      entry.disambiguationTag,
      entry.summary,
      entry.rules.join(" / "),
      entry.details,
      normalizeWorldBibleTags(entry.tags).join(", "),
      String(entry.linkedSamples.length),
    ];
    rows.push(cells.map(escapeCsvCell).join(","));
  }
  const body = rows.join("\r\n");
  return (options?.includeBom ?? true) ? `\uFEFF${body}` : body;
}

/**
 * RFC4180 準拠の CSV パーサー（テスト・検証用）。
 */
export function parseWorldBibleCsvRecords(rawCsv: string): string[][] {
  const input = rawCsv.startsWith("\uFEFF") ? rawCsv.slice(1) : rawCsv;
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && input[i + 1] === "\n") {
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n") {
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  return records;
}

export function exportWorldBibleToJson(
  entries: readonly WorldBibleEntry[],
  packName = "設定資料引き継ぎパック",
): string {
  const payload: {
    version: 1;
    name: string;
    entries: BibleExportEntryPayload[];
  } = {
    version: 1,
    name: packName,
    entries: entries.map((entry) => ({
      kind: entry.kind,
      title: entry.title,
      disambiguationTag: entry.disambiguationTag,
      scope: entry.scope,
      summary: entry.summary,
      rules: [...entry.rules],
      details: entry.details,
      tags: normalizeWorldBibleTags(entry.tags),
      linkedSampleCount: entry.linkedSamples.length,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function importWorldBibleFromJson(
  rawJson: string,
  existingEntries: readonly WorldBibleEntry[],
  context: WorldBibleContext,
  policy: BibleImportConflictPolicy,
  nowIso = new Date().toISOString(),
): BibleImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      entries: existingEntries.map(cloneWorldBibleEntry),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount: 0,
      error: "JSON テキストが空です",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      entries: existingEntries.map(cloneWorldBibleEntry),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount: 1,
      error: "JSON の構文が正しくありません",
    };
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.entries)) {
      list = rec.entries;
    }
  }

  if (!list) {
    return {
      ok: false,
      entries: existingEntries.map(cloneWorldBibleEntry),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount: 1,
      error: "JSON は配列または entries 配列を含むオブジェクトにしてください",
    };
  }

  const nextEntries = existingEntries.map(cloneWorldBibleEntry);
  const indexByConflictKey = new Map<string, number>();
  const existingKeys = new Set<string>();
  for (let i = 0; i < nextEntries.length; i += 1) {
    const key = entryConflictKey(nextEntries[i].title, nextEntries[i].kind);
    existingKeys.add(key);
    if (!indexByConflictKey.has(key)) {
      indexByConflictKey.set(key, i);
    }
  }

  const canSeries = canUseSeriesScope(context);
  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let invalidCount = 0;

  for (const item of list) {
    if (!item || typeof item !== "object") {
      invalidCount += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawTitle = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!rawTitle) {
      invalidCount += 1;
      continue;
    }
    const rawKind = typeof rec.kind === "string" ? rec.kind.trim() : "";
    const kind: WorldBibleEntryKind = VALID_KINDS.has(rawKind)
      ? (rawKind as WorldBibleEntryKind)
      : "custom";
    if (rawKind && !VALID_KINDS.has(rawKind)) {
      invalidCount += 1;
      continue;
    }

    const requestedScope: WorldBibleScope =
      rec.scope === "series" && canSeries ? "series" : "project";
    const disambiguationTag =
      typeof rec.disambiguationTag === "string" ? rec.disambiguationTag.trim() : "";
    const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
    const details = typeof rec.details === "string" ? rec.details.trim() : "";
    const rules = Array.isArray(rec.rules)
      ? rec.rules
          .filter((r): r is string => typeof r === "string")
          .map((r) => r.trim())
          .filter((r) => r.length > 0)
      : [];
    const tags = normalizeWorldBibleTags(rec.tags);

    const key = entryConflictKey(rawTitle, kind);
    const conflictIdx = indexByConflictKey.get(key);

    if (conflictIdx !== undefined) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextEntries[conflictIdx];
        // 不変 entryId / linkedSamples / createdAtIso を厳密に保護する
        nextEntries[conflictIdx] = {
          ...existing,
          disambiguationTag,
          scope: requestedScope,
          seriesId: requestedScope === "series" ? (context.seriesId ?? null) : null,
          sharedScopeId: requestedScope === "series" ? (context.sharedScopeId ?? null) : null,
          projectId: requestedScope === "project" ? (context.projectId ?? null) : null,
          summary,
          rules,
          details,
          tags,
          updatedAtIso: nowIso,
        };
        updatedCount += 1;
        continue;
      }
      // policy === "rename"
      const renamedTitle = buildUniqueRenamedTitle(rawTitle, kind, existingKeys, "取込");
      const created = createWorldBibleEntry({
        kind,
        title: renamedTitle,
        disambiguationTag,
        scope: requestedScope,
        seriesId: requestedScope === "series" ? (context.seriesId ?? null) : null,
        sharedScopeId: requestedScope === "series" ? (context.sharedScopeId ?? null) : null,
        projectId: requestedScope === "project" ? (context.projectId ?? null) : null,
        summary,
        rules,
        details,
        tags,
        nowIso,
      });
      nextEntries.unshift(created);
      existingKeys.add(entryConflictKey(created.title, created.kind));
      addedCount += 1;
      continue;
    }

    const created = createWorldBibleEntry({
      kind,
      title: rawTitle,
      disambiguationTag,
      scope: requestedScope,
      seriesId: requestedScope === "series" ? (context.seriesId ?? null) : null,
      sharedScopeId: requestedScope === "series" ? (context.sharedScopeId ?? null) : null,
      projectId: requestedScope === "project" ? (context.projectId ?? null) : null,
      summary,
      rules,
      details,
      tags,
      nowIso,
    });
    nextEntries.unshift(created);
    existingKeys.add(key);
    indexByConflictKey.set(key, 0);
    // Re-index existing positions shifted by unshift
    for (let i = 1; i < nextEntries.length; i += 1) {
      const k = entryConflictKey(nextEntries[i].title, nextEntries[i].kind);
      indexByConflictKey.set(k, i);
    }
    addedCount += 1;
  }

  if (addedCount === 0 && updatedCount === 0 && skippedCount === 0) {
    return {
      ok: false,
      entries: existingEntries.map(cloneWorldBibleEntry),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount,
      error: "有効な設定資料が見つかりませんでした",
    };
  }

  return {
    ok: true,
    entries: nextEntries,
    addedCount,
    updatedCount,
    skippedCount,
    invalidCount,
  };
}

export function bulkSetScopeWorldBibleEntries(
  entries: readonly WorldBibleEntry[],
  targetIds: ReadonlySet<string>,
  scope: WorldBibleScope,
  context: WorldBibleContext,
  nowIso = new Date().toISOString(),
): { entries: WorldBibleEntry[]; changedCount: number } {
  if (scope === "series" && !canUseSeriesScope(context)) {
    return { entries: [...entries], changedCount: 0 };
  }
  let changedCount = 0;
  const next = entries.map((entry) => {
    if (!targetIds.has(entry.entryId)) return entry;
    const nextSeriesId = scope === "series" ? (context.seriesId ?? null) : null;
    const nextSharedScopeId = scope === "series" ? (context.sharedScopeId ?? null) : null;
    const nextProjectId = scope === "project" ? (context.projectId ?? null) : null;
    if (
      entry.scope === scope &&
      entry.seriesId === nextSeriesId &&
      entry.sharedScopeId === nextSharedScopeId &&
      entry.projectId === nextProjectId
    ) {
      return entry;
    }
    changedCount += 1;
    return {
      ...entry,
      scope,
      seriesId: nextSeriesId,
      sharedScopeId: nextSharedScopeId,
      projectId: nextProjectId,
      updatedAtIso: nowIso,
    };
  });
  return { entries: next, changedCount };
}

export function bulkUpdateTagsWorldBibleEntries(
  entries: readonly WorldBibleEntry[],
  targetIds: ReadonlySet<string>,
  rawTag: string,
  mode: "add" | "remove",
  nowIso = new Date().toISOString(),
): { entries: WorldBibleEntry[]; changedCount: number } {
  const tag = rawTag.trim().slice(0, 24);
  if (!tag) return { entries: [...entries], changedCount: 0 };
  const key = tag.toLowerCase();
  let changedCount = 0;
  const next = entries.map((entry) => {
    if (!targetIds.has(entry.entryId)) return entry;
    const currentTags = normalizeWorldBibleTags(entry.tags);
    const hasTag = currentTags.some((t) => t.toLowerCase() === key);
    if (mode === "add") {
      if (hasTag) return entry;
      changedCount += 1;
      return {
        ...entry,
        tags: normalizeWorldBibleTags([...currentTags, tag]),
        updatedAtIso: nowIso,
      };
    }
    if (!hasTag) return entry;
    changedCount += 1;
    return {
      ...entry,
      tags: currentTags.filter((t) => t.toLowerCase() !== key),
      updatedAtIso: nowIso,
    };
  });
  return { entries: next, changedCount };
}

export function bulkDuplicateWorldBibleEntries(
  entries: readonly WorldBibleEntry[],
  targetIds: ReadonlySet<string>,
  nowIso = new Date().toISOString(),
): { entries: WorldBibleEntry[]; created: WorldBibleEntry[] } {
  const existingKeys = new Set<string>(
    entries.map((entry) => entryConflictKey(entry.title, entry.kind)),
  );
  const created: WorldBibleEntry[] = [];
  for (const entry of entries) {
    if (!targetIds.has(entry.entryId)) continue;
    const title = buildUniqueRenamedTitle(entry.title, entry.kind, existingKeys, "複製");
    const copy = createWorldBibleEntry({
      kind: entry.kind,
      title,
      disambiguationTag: entry.disambiguationTag,
      scope: entry.scope,
      seriesId: entry.seriesId,
      sharedScopeId: entry.sharedScopeId,
      projectId: entry.projectId,
      summary: entry.summary,
      rules: [...entry.rules],
      details: entry.details,
      tags: normalizeWorldBibleTags(entry.tags),
      linkedSamples: entry.linkedSamples,
      nowIso,
    });
    existingKeys.add(entryConflictKey(copy.title, copy.kind));
    created.push(copy);
  }
  if (created.length === 0) {
    return { entries: [...entries], created: [] };
  }
  return {
    entries: [...created, ...entries],
    created,
  };
}

export function bulkRemoveWorldBibleEntries(
  entries: readonly WorldBibleEntry[],
  targetIds: ReadonlySet<string>,
): { entries: WorldBibleEntry[]; removedCount: number } {
  const next = entries.filter((entry) => !targetIds.has(entry.entryId));
  return { entries: next, removedCount: entries.length - next.length };
}
