import type { AssetLibraryEntryDto_Serialize, AssetLibraryKindDto } from "../../generated/bindings";

export const ASSET_LIBRARY_CATALOG_SCHEMA = "shitateya.asset-library-catalog.v1" as const;

export type CatalogDuplicateMode = "skip" | "overwrite" | "duplicate";

export type AssetBibleLinkFilter = "all" | "linked" | "unlinked";

export interface CatalogAssetRecord {
  title: string;
  kind: AssetLibraryKindDto;
  originalFilename: string;
  rating: number;
  tags: string[];
  styleSummary: string;
  qualityNotes: string;
  language?: string;
  prompt?: string;
  script?: string;
  favorite?: boolean;
}

export interface AssetLibraryCatalogDocument {
  schema: typeof ASSET_LIBRARY_CATALOG_SCHEMA;
  exportedAtIso: string;
  assets: CatalogAssetRecord[];
}

export interface CatalogImportSummary {
  readonly added: number;
  readonly updated: number;
  readonly skipped: number;
  readonly invalid: number;
}

export type PlannedCatalogOperation =
  | {
      readonly action: "add";
      readonly record: CatalogAssetRecord;
      readonly finalTitle: string;
    }
  | {
      readonly action: "overwrite";
      readonly record: CatalogAssetRecord;
      readonly targetEntry: AssetLibraryEntryDto_Serialize;
    }
  | {
      readonly action: "skip";
      readonly record: CatalogAssetRecord;
      readonly targetEntry: AssetLibraryEntryDto_Serialize;
    };

export interface CatalogImportPlan {
  readonly ok: boolean;
  readonly errorMessage: string | null;
  readonly summary: CatalogImportSummary;
  readonly operations: readonly PlannedCatalogOperation[];
}

const VALID_KINDS = new Set<AssetLibraryKindDto>(["model3d", "image", "video", "audio"]);

const KIND_LABELS_JA: Record<AssetLibraryKindDto, string> = {
  model3d: "3Dモデル",
  image: "画像",
  video: "動画",
  audio: "音声",
};

export function clampCatalogRating(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 4;
  return Math.max(1, Math.min(5, Math.round(raw)));
}

export function normalizeTagList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function parseTagInput(rawText: string): string[] {
  const tokens = rawText.split(/[,、\s\n\r\t]+/);
  return normalizeTagList(tokens);
}

export function computeBatchTagAddition(
  existingTags: readonly string[],
  tagsToAdd: readonly string[],
): { nextTags: string[]; changed: boolean } {
  const seen = new Set(existingTags.map((t) => t.trim().toLowerCase()));
  const next = [...existingTags];
  let changed = false;

  for (const raw of tagsToAdd) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(trimmed);
    changed = true;
  }

  return { nextTags: next, changed };
}

export function computeBatchTagRemoval(
  existingTags: readonly string[],
  tagsToRemove: readonly string[],
): { nextTags: string[]; changed: boolean } {
  const removeKeys = new Set(tagsToRemove.map((t) => t.trim().toLowerCase()).filter(Boolean));
  if (removeKeys.size === 0) {
    return { nextTags: [...existingTags], changed: false };
  }
  const next = existingTags.filter((t) => !removeKeys.has(t.trim().toLowerCase()));
  return { nextTags: next, changed: next.length !== existingTags.length };
}

export function normalizeFavoriteIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function pruneFavoriteIds(
  favoriteIds: readonly string[],
  entries: readonly AssetLibraryEntryDto_Serialize[],
): string[] {
  const validIds = new Set(entries.map((entry) => entry.id));
  return normalizeFavoriteIds(favoriteIds).filter((id) => validIds.has(id));
}

export function sortEntriesWithFavoritesFirst(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  favoriteIdSet: ReadonlySet<string>,
): AssetLibraryEntryDto_Serialize[] {
  if (favoriteIdSet.size === 0) return [...entries];
  const pinned: AssetLibraryEntryDto_Serialize[] = [];
  const rest: AssetLibraryEntryDto_Serialize[] = [];
  for (const entry of entries) {
    if (favoriteIdSet.has(entry.id)) {
      pinned.push(entry);
    } else {
      rest.push(entry);
    }
  }
  return [...pinned, ...rest];
}

export function filterEntriesByBibleAndFavorite(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  options: {
    onlyFavorites: boolean;
    favoriteIdSet: ReadonlySet<string>;
    bibleLinkFilter: AssetBibleLinkFilter;
    bibleLinkedIdSet: ReadonlySet<string>;
  },
): AssetLibraryEntryDto_Serialize[] {
  return entries.filter((entry) => {
    if (options.onlyFavorites && !options.favoriteIdSet.has(entry.id)) {
      return false;
    }
    if (options.bibleLinkFilter === "linked" && !options.bibleLinkedIdSet.has(entry.id)) {
      return false;
    }
    if (options.bibleLinkFilter === "unlinked" && options.bibleLinkedIdSet.has(entry.id)) {
      return false;
    }
    return true;
  });
}

function formatByteLabel(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function escapeCsvCell(raw: string | number): string {
  const text = String(raw);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

/**
 * Exports shared asset library entries as an RFC4180 CSV ledger without internal IDs.
 */
export function exportAssetLibraryToCsv(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  options: {
    favoriteIdSet?: ReadonlySet<string>;
    bibleLinkedIdSet?: ReadonlySet<string>;
    includeBom?: boolean;
  } = {},
): string {
  const headers = [
    "タイトル",
    "種別",
    "元ファイル名",
    "星評価",
    "お気に入り",
    "設定資料紐付け",
    "タグ",
    "スタイル要約",
    "品質メモ",
    "使用作品数",
    "使用作品",
    "容量",
    "更新日時",
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(",")];

  for (const entry of entries) {
    const isFav = options.favoriteIdSet?.has(entry.id) ?? false;
    const isLinked = options.bibleLinkedIdSet?.has(entry.id) ?? false;
    const row: (string | number)[] = [
      entry.title,
      KIND_LABELS_JA[entry.kind],
      entry.originalFilename,
      entry.recipe.rating,
      isFav ? "はい" : "いいえ",
      isLinked ? "紐付け済み" : "未紐付け",
      entry.recipe.tags.join(" / "),
      entry.recipe.styleSummary ?? "",
      entry.recipe.qualityNotes ?? "",
      entry.usedInProjects.length,
      entry.usedInProjects.join(" / "),
      formatByteLabel(entry.fileSizeBytes),
      entry.updatedAtIso,
    ];
    lines.push(row.map(escapeCsvCell).join(","));
  }

  const body = lines.join("\r\n");
  return options.includeBom ? `\uFEFF${body}` : body;
}

/**
 * Exports shared asset library entries as a portable JSON catalog pack without internal IDs.
 */
export function exportAssetLibraryToCatalogJson(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  options: {
    favoriteIdSet?: ReadonlySet<string>;
    exportedAtIso?: string;
  } = {},
): string {
  const doc: AssetLibraryCatalogDocument = {
    schema: ASSET_LIBRARY_CATALOG_SCHEMA,
    exportedAtIso: options.exportedAtIso ?? new Date().toISOString(),
    assets: entries.map((entry) => {
      const record: CatalogAssetRecord = {
        title: entry.title,
        kind: entry.kind,
        originalFilename: entry.originalFilename,
        rating: clampCatalogRating(entry.recipe.rating),
        tags: normalizeTagList(entry.recipe.tags),
        styleSummary: entry.recipe.styleSummary ?? "",
        qualityNotes: entry.recipe.qualityNotes ?? "",
        favorite: options.favoriteIdSet?.has(entry.id) ?? false,
      };
      if (entry.recipe.language?.trim()) record.language = entry.recipe.language.trim();
      if (entry.recipe.prompt?.trim()) record.prompt = entry.recipe.prompt.trim();
      if (entry.recipe.script?.trim()) record.script = entry.recipe.script;
      return record;
    }),
  };
  return JSON.stringify(doc, null, 2);
}

function buildDuplicateKey(kind: AssetLibraryKindDto, title: string, filename: string): string {
  return `${kind}|${title.trim().toLowerCase()}|${filename.trim().toLowerCase()}`;
}

function buildUniqueCopyTitle(
  baseTitle: string,
  kind: AssetLibraryKindDto,
  filename: string,
  usedKeys: Set<string>,
): string {
  let candidate = `${baseTitle}（コピー）`;
  let counter = 2;
  while (usedKeys.has(buildDuplicateKey(kind, candidate, filename))) {
    candidate = `${baseTitle}（コピー ${counter}）`;
    counter += 1;
  }
  return candidate;
}

export function parseAndPlanCatalogImport(
  rawJson: string,
  existingEntries: readonly AssetLibraryEntryDto_Serialize[],
  duplicateMode: CatalogDuplicateMode,
): CatalogImportPlan {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorMessage: "取り込む JSON データが空です。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      operations: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      errorMessage: "JSON の形式が正しくありません。括弧や引用符を確認してください。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      operations: [],
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      errorMessage: "カタログ JSON の形式が正しくありません。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      operations: [],
    };
  }

  const doc = parsed as Record<string, unknown>;
  if (doc.schema !== ASSET_LIBRARY_CATALOG_SCHEMA) {
    return {
      ok: false,
      errorMessage:
        "対応していないカタログ形式です。共有ライブラリから書き出した JSON を使用してください。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      operations: [],
    };
  }

  if (!Array.isArray(doc.assets)) {
    return {
      ok: false,
      errorMessage: "素材一覧（assets）が見つかりません。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      operations: [],
    };
  }

  if (doc.assets.length === 0) {
    return {
      ok: false,
      errorMessage: "取り込み対象の素材が 0 件です。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      operations: [],
    };
  }

  const existingByKey = new Map<string, AssetLibraryEntryDto_Serialize>();
  const usedKeys = new Set<string>();
  for (const entry of existingEntries) {
    const key = buildDuplicateKey(entry.kind, entry.title, entry.originalFilename);
    existingByKey.set(key, entry);
    usedKeys.add(key);
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let invalid = 0;
  const operations: PlannedCatalogOperation[] = [];

  for (const item of doc.assets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      invalid += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const originalFilename =
      typeof rec.originalFilename === "string" ? rec.originalFilename.trim() : "";
    const kind = rec.kind as AssetLibraryKindDto;

    if (!title || !originalFilename || !VALID_KINDS.has(kind)) {
      invalid += 1;
      continue;
    }

    const record: CatalogAssetRecord = {
      title,
      kind,
      originalFilename,
      rating: clampCatalogRating(rec.rating),
      tags: normalizeTagList(rec.tags),
      styleSummary: typeof rec.styleSummary === "string" ? rec.styleSummary.trim() : "",
      qualityNotes: typeof rec.qualityNotes === "string" ? rec.qualityNotes.trim() : "",
      language:
        typeof rec.language === "string" && rec.language.trim() ? rec.language.trim() : undefined,
      prompt: typeof rec.prompt === "string" && rec.prompt.trim() ? rec.prompt.trim() : undefined,
      script: typeof rec.script === "string" && rec.script.trim() ? rec.script : undefined,
      favorite: rec.favorite === true,
    };

    const key = buildDuplicateKey(record.kind, record.title, record.originalFilename);
    const existing = existingByKey.get(key);

    if (!existing) {
      usedKeys.add(key);
      operations.push({ action: "add", record, finalTitle: record.title });
      added += 1;
      continue;
    }

    if (duplicateMode === "skip") {
      operations.push({ action: "skip", record, targetEntry: existing });
      skipped += 1;
    } else if (duplicateMode === "overwrite") {
      operations.push({ action: "overwrite", record, targetEntry: existing });
      updated += 1;
    } else {
      const uniqueTitle = buildUniqueCopyTitle(
        record.title,
        record.kind,
        record.originalFilename,
        usedKeys,
      );
      usedKeys.add(buildDuplicateKey(record.kind, uniqueTitle, record.originalFilename));
      operations.push({ action: "add", record, finalTitle: uniqueTitle });
      added += 1;
    }
  }

  if (operations.length === 0) {
    return {
      ok: false,
      errorMessage: `有効な素材データがありませんでした（無効 ${invalid} 件）。`,
      summary: { added: 0, updated: 0, skipped: 0, invalid },
      operations: [],
    };
  }

  return {
    ok: true,
    errorMessage: null,
    summary: { added, updated, skipped, invalid },
    operations,
  };
}
