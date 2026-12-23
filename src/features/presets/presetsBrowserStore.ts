/**
 * プリセット・マクロ一覧パネル向けの純粋ドメイン補助層（Issue #913）。
 *
 * - ★お気に入り・メモ・比較案スナップショットの永続化（破損復旧付き、名前基準で内部 ID 非依存）
 * - ★お気に入り先頭固定＆並び替え（おすすめ／名前順／尺順）
 * - Markdown / CSV（UTF-8 BOM＋RFC4180＋数式注入防御）/ JSON の 3 形式書き出し（内部 ID 非露出）
 * - JSON 共有パックの安全読み込み計画（重複 3 方針・列挙/数値/制御文字サニタイズ・破損防御）
 */

import { type CreativePreset, formatCategoryLabel } from "./presetCatalog";

export const PRESET_CATALOG_PACK_FORMAT = "shitateya-preset-catalog-pack" as const;
export const PRESET_CATALOG_PACK_VERSION = 1 as const;
export const PRESET_FAVORITES_STORAGE_KEY = "shitateya.presetsBrowser.favorites.v1";
export const PRESET_NOTES_STORAGE_KEY = "shitateya.presetsBrowser.notes.v1";
export const PRESET_SAVED_PACKS_STORAGE_KEY = "shitateya.presetsBrowser.curatedPacks.v1";
export const CSV_UTF8_BOM = "\uFEFF";

export type PresetSortMode = "recommended" | "name" | "duration";
export type PresetExportFormat = "markdown" | "csv" | "json";
export type PresetImportConflictPolicy = "skip" | "overwrite" | "rename";

export const PRESET_SORT_OPTIONS: ReadonlyArray<{
  readonly id: PresetSortMode;
  readonly label: string;
}> = [
  { id: "recommended", label: "おすすめ順" },
  { id: "name", label: "名前順" },
  { id: "duration", label: "尺順" },
];

export interface PresetCatalogEntry {
  readonly name: string;
  readonly categoryLabel: string;
  readonly originLabel: "標準" | "独自";
  readonly durationMs: number | null;
  readonly paramCount: number;
  readonly effectCount: number;
  readonly keyframeCount: number;
  readonly favorite: boolean;
  readonly description: string;
  readonly note: string;
}

export interface PresetCatalogPackV1 {
  readonly format: typeof PRESET_CATALOG_PACK_FORMAT;
  readonly version: typeof PRESET_CATALOG_PACK_VERSION;
  readonly titleJa: string;
  readonly items: readonly PresetCatalogEntry[];
}

export interface PresetSavedPackSnapshot {
  readonly titleJa: string;
  readonly itemCount: number;
  readonly favoriteCount: number;
  readonly savedAtIso: string;
}

export interface PresetImportStats {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly unmatched: number;
  readonly sanitizedCount: number;
  readonly invalidEntries: number;
  readonly savedPackAction: "added" | "renamed" | "overwritten" | "skipped";
  readonly savedTitleJa: string;
}

export type PresetImportPlanResult =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly pack: PresetCatalogPackV1;
      readonly nextFavoriteNames: string[];
      readonly nextNotesByName: Record<string, string>;
      readonly savedPacks: PresetSavedPackSnapshot[];
      readonly stats: PresetImportStats;
    };

/** 制御文字を安全に除去（Biome noControlCharactersInRegex 回避のためコード値ループ） */
export function stripControlChars(input: string, preserveNewlines = false): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (preserveNewlines && (code === 0x09 || code === 0x0a)) {
      out += input[i];
      continue;
    }
    if (code <= 0x1f || code === 0x7f) continue;
    out += input[i];
  }
  return out;
}

/** RFC4180 エスケープ + CSV 数式注入防御（=, +, -, @, \t, \r 先頭文字） */
export function escapeCsvCell(raw: string | number | boolean): string {
  const str = stripControlChars(String(raw), true).replace(/\r\n/g, " ").replace(/\n/g, " ");
  const formulaRisk = /^[=+\-@\t\r]/.test(str);
  const safe = formulaRisk ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

export function loadPresetFavoriteNames(storage: Storage | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PRESET_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const clean = stripControlChars(item, false).trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
}

export function savePresetFavoriteNames(
  names: readonly string[],
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PRESET_FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(new Set(names))));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

export function loadPresetNotesByName(
  storage: Storage | null = defaultStorage(),
): Record<string, string> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(PRESET_NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val !== "string") continue;
      const k = stripControlChars(key, false).trim();
      const v = stripControlChars(val, false).trim().slice(0, 200);
      if (k && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function savePresetNotesByName(
  notes: Readonly<Record<string, string>>,
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PRESET_NOTES_STORAGE_KEY, JSON.stringify(notes));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

export function loadSavedPresetPacks(
  storage: Storage | null = defaultStorage(),
): PresetSavedPackSnapshot[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PRESET_SAVED_PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PresetSavedPackSnapshot[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.titleJa !== "string" || obj.titleJa.trim().length === 0) continue;
      out.push({
        titleJa: stripControlChars(obj.titleJa, false).trim().slice(0, 80),
        itemCount:
          typeof obj.itemCount === "number" && Number.isFinite(obj.itemCount)
            ? Math.max(0, Math.floor(obj.itemCount))
            : 0,
        favoriteCount:
          typeof obj.favoriteCount === "number" && Number.isFinite(obj.favoriteCount)
            ? Math.max(0, Math.floor(obj.favoriteCount))
            : 0,
        savedAtIso: typeof obj.savedAtIso === "string" ? obj.savedAtIso : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveSavedPresetPacks(
  packs: readonly PresetSavedPackSnapshot[],
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PRESET_SAVED_PACKS_STORAGE_KEY, JSON.stringify(packs));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

/** ★お気に入りを常に先頭へ固定しつつ指定順序で並び替え */
export function sortPresetsFavoritesFirst(
  presets: readonly CreativePreset[],
  favoriteSet: ReadonlySet<string>,
  sortMode: PresetSortMode,
): CreativePreset[] {
  const copy = [...presets];
  copy.sort((a, b) => {
    const favA = favoriteSet.has(a.name) ? 1 : 0;
    const favB = favoriteSet.has(b.name) ? 1 : 0;
    if (favA !== favB) return favB - favA;
    if (sortMode === "name") {
      return a.name.localeCompare(b.name, "ja");
    }
    if (sortMode === "duration") {
      const durA = a.duration_ms ?? Number.MAX_SAFE_INTEGER;
      const durB = b.duration_ms ?? Number.MAX_SAFE_INTEGER;
      if (durA !== durB) return durA - durB;
      return a.name.localeCompare(b.name, "ja");
    }
    return 0;
  });
  return copy;
}

/** 内部識別子（id / presetId / is_builtin 等）を含まないカタログパックを生成 */
export function buildPresetCatalogPack(
  presets: readonly CreativePreset[],
  favoriteSet: ReadonlySet<string>,
  notesByName: Readonly<Record<string, string>>,
  titleJa = "プリセット厳選カタログ",
): PresetCatalogPackV1 {
  const cleanTitle =
    stripControlChars(titleJa, false).trim().slice(0, 80) || "プリセット厳選カタログ";
  const items: PresetCatalogEntry[] = presets.map((preset) => ({
    name: preset.name,
    categoryLabel: formatCategoryLabel(preset.category),
    originLabel: preset.is_builtin ? "標準" : "独自",
    durationMs: preset.duration_ms,
    paramCount: Object.keys(preset.parameters).length,
    effectCount: preset.effects.length,
    keyframeCount: preset.keyframes.length,
    favorite: favoriteSet.has(preset.name),
    description: stripControlChars(preset.description, false).slice(0, 200),
    note: stripControlChars(notesByName[preset.name] ?? "", false).slice(0, 200),
  }));
  return {
    format: PRESET_CATALOG_PACK_FORMAT,
    version: PRESET_CATALOG_PACK_VERSION,
    titleJa: cleanTitle,
    items,
  };
}

export function exportPresetsJson(
  presets: readonly CreativePreset[],
  favoriteSet: ReadonlySet<string>,
  notesByName: Readonly<Record<string, string>>,
  titleJa?: string,
): string {
  return JSON.stringify(
    buildPresetCatalogPack(presets, favoriteSet, notesByName, titleJa),
    null,
    2,
  );
}

export function exportPresetsCsv(
  presets: readonly CreativePreset[],
  favoriteSet: ReadonlySet<string>,
  notesByName: Readonly<Record<string, string>>,
  titleJa?: string,
): string {
  const pack = buildPresetCatalogPack(presets, favoriteSet, notesByName, titleJa);
  const header = [
    "カタログ名",
    "プリセット名",
    "種別",
    "区分",
    "お気に入り",
    "尺(ms)",
    "調整項目数",
    "効果数",
    "キー数",
    "説明",
    "メモ",
  ].map(escapeCsvCell);

  const lines: string[] = [header.join(",")];
  for (const item of pack.items) {
    lines.push(
      [
        pack.titleJa,
        item.name,
        item.categoryLabel,
        item.originLabel,
        item.favorite ? "★" : "-",
        item.durationMs ?? "-",
        item.paramCount,
        item.effectCount,
        item.keyframeCount,
        item.description,
        item.note,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `${CSV_UTF8_BOM}${lines.join("\n")}`;
}

export function exportPresetsMarkdown(
  presets: readonly CreativePreset[],
  favoriteSet: ReadonlySet<string>,
  notesByName: Readonly<Record<string, string>>,
  titleJa?: string,
): string {
  const pack = buildPresetCatalogPack(presets, favoriteSet, notesByName, titleJa);
  const favCount = pack.items.filter((i) => i.favorite).length;
  const lines: string[] = [
    `# ${pack.titleJa}`,
    "",
    `- 件数: ${pack.items.length} 件`,
    `- お気に入り: ${favCount} 件`,
    "",
    "| ★ | プリセット名 | 種別 | 区分 | 尺 | 項目数 | メモ |",
    "| --- | --- | --- | --- | ---: | ---: | --- |",
  ];
  for (const item of pack.items) {
    const cleanName = item.name.replace(/\|/g, "\\|");
    const cleanNote = (item.note || "-").replace(/\|/g, "\\|");
    lines.push(
      `| ${item.favorite ? "★" : "-"} | ${cleanName} | ${item.categoryLabel} | ${item.originLabel} | ${item.durationMs !== null ? `${item.durationMs}ms` : "-"} | ${item.paramCount} | ${cleanNote} |`,
    );
  }
  return lines.join("\n");
}

function sanitizeText(
  raw: unknown,
  fallback: string,
  maxLen: number,
  bumpSanitized: () => void,
): string {
  if (typeof raw !== "string") {
    if (raw !== undefined) bumpSanitized();
    return fallback;
  }
  const clean = stripControlChars(raw, false).trim().slice(0, maxLen);
  if (clean !== raw) bumpSanitized();
  return clean;
}

function buildUniquePackTitle(baseTitle: string, existingTitles: ReadonlySet<string>): string {
  let n = 2;
  while (existingTitles.has(`${baseTitle}（別名 ${n}）`)) {
    n += 1;
  }
  return `${baseTitle}（別名 ${n}）`;
}

/** 共有 JSON カタログを検証・サニタイズし、重複 3 方針で安全取込計画を作成 */
export function planPresetCatalogImport(
  rawJson: string,
  allPresets: readonly CreativePreset[],
  existingFavoriteNames: readonly string[],
  existingNotesByName: Readonly<Record<string, string>>,
  existingSavedPacks: readonly PresetSavedPackSnapshot[],
  policy: PresetImportConflictPolicy,
): PresetImportPlanResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "取り込む JSON を入力またはファイル選択してください。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "JSON の形式が破損しているため読み込めませんでした。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "プリセットカタログパックの形式が正しくありません。" };
  }

  const root = parsed as Record<string, unknown>;
  if (root.format !== PRESET_CATALOG_PACK_FORMAT || root.version !== PRESET_CATALOG_PACK_VERSION) {
    return {
      ok: false,
      error: "未対応の形式です（shitateya-preset-catalog-pack v1 が必要です）。",
    };
  }
  if (!Array.isArray(root.items) || root.items.length === 0) {
    return { ok: false, error: "取り込み対象のプリセット項目が含まれていません。" };
  }

  let sanitizedCount = 0;
  let invalidEntries = 0;
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let unmatched = 0;
  const bumpSanitized = () => {
    sanitizedCount += 1;
  };

  const baseTitle = sanitizeText(root.titleJa, "取込カタログ", 80, bumpSanitized) || "取込カタログ";
  const knownNames = new Set(allPresets.map((p) => p.name));
  const nextFavSet = new Set(existingFavoriteNames);
  const nextNotes: Record<string, string> = { ...existingNotesByName };
  const sanitizedItems: PresetCatalogEntry[] = [];

  for (const rawItem of root.items) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      invalidEntries += 1;
      continue;
    }
    const obj = rawItem as Record<string, unknown>;
    const name = sanitizeText(obj.name, "", 80, bumpSanitized);
    if (!name) {
      invalidEntries += 1;
      continue;
    }

    const categoryLabel = sanitizeText(obj.categoryLabel, "その他", 40, bumpSanitized) || "その他";
    const originLabel: "標準" | "独自" = obj.originLabel === "独自" ? "独自" : "標準";
    if (obj.originLabel !== undefined && obj.originLabel !== "標準" && obj.originLabel !== "独自") {
      bumpSanitized();
    }

    let durationMs: number | null = null;
    if (typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)) {
      const clamped = Math.max(0, Math.min(600000, Math.round(obj.durationMs)));
      if (clamped !== obj.durationMs) bumpSanitized();
      durationMs = clamped;
    } else if (obj.durationMs !== null && obj.durationMs !== undefined) {
      bumpSanitized();
    }

    const favorite = typeof obj.favorite === "boolean" ? obj.favorite : false;
    if (obj.favorite !== undefined && typeof obj.favorite !== "boolean") bumpSanitized();

    const description = sanitizeText(obj.description, "", 200, bumpSanitized);
    const note = sanitizeText(obj.note, "", 200, bumpSanitized);

    sanitizedItems.push({
      name,
      categoryLabel,
      originLabel,
      durationMs,
      paramCount:
        typeof obj.paramCount === "number" && Number.isFinite(obj.paramCount)
          ? Math.max(0, Math.floor(obj.paramCount))
          : 0,
      effectCount:
        typeof obj.effectCount === "number" && Number.isFinite(obj.effectCount)
          ? Math.max(0, Math.floor(obj.effectCount))
          : 0,
      keyframeCount:
        typeof obj.keyframeCount === "number" && Number.isFinite(obj.keyframeCount)
          ? Math.max(0, Math.floor(obj.keyframeCount))
          : 0,
      favorite,
      description,
      note,
    });

    if (!knownNames.has(name)) {
      unmatched += 1;
      continue;
    }

    if (policy === "rename") {
      skipped += 1;
      continue;
    }

    const hasExisting = nextFavSet.has(name) || Boolean(nextNotes[name]);
    if (policy === "skip" && hasExisting) {
      skipped += 1;
      continue;
    }

    if (favorite) nextFavSet.add(name);
    else if (policy === "overwrite") nextFavSet.delete(name);

    if (note) nextNotes[name] = note;
    else if (policy === "overwrite") delete nextNotes[name];

    if (hasExisting) overwritten += 1;
    else added += 1;
  }

  if (sanitizedItems.length === 0) {
    return { ok: false, error: "有効なプリセット項目が見つかりませんでした。" };
  }

  const sanitizedPack: PresetCatalogPackV1 = {
    format: PRESET_CATALOG_PACK_FORMAT,
    version: PRESET_CATALOG_PACK_VERSION,
    titleJa: baseTitle,
    items: sanitizedItems,
  };

  const snapshot: PresetSavedPackSnapshot = {
    titleJa: baseTitle,
    itemCount: sanitizedItems.length,
    favoriteCount: sanitizedItems.filter((i) => i.favorite).length,
    savedAtIso: new Date().toISOString().slice(0, 16).replace("T", " "),
  };

  const existingTitles = new Set(existingSavedPacks.map((p) => p.titleJa));
  const duplicateIndex = existingSavedPacks.findIndex((p) => p.titleJa === baseTitle);
  const nextSaved = [...existingSavedPacks];
  let savedPackAction: PresetImportStats["savedPackAction"] = "added";
  let savedTitleJa = baseTitle;

  if (duplicateIndex >= 0) {
    if (policy === "skip") {
      savedPackAction = "skipped";
    } else if (policy === "overwrite") {
      nextSaved[duplicateIndex] = snapshot;
      savedPackAction = "overwritten";
    } else {
      savedTitleJa = buildUniquePackTitle(baseTitle, existingTitles);
      nextSaved.unshift({ ...snapshot, titleJa: savedTitleJa });
      savedPackAction = "renamed";
    }
  } else {
    nextSaved.unshift(snapshot);
    savedPackAction = "added";
  }

  return {
    ok: true,
    pack: sanitizedPack,
    nextFavoriteNames: Array.from(nextFavSet),
    nextNotesByName: nextNotes,
    savedPacks: nextSaved,
    stats: {
      added,
      overwritten,
      skipped,
      unmatched,
      sanitizedCount,
      invalidEntries,
      savedPackAction,
      savedTitleJa,
    },
  };
}

export function formatPresetImportSummary(stats: PresetImportStats): string {
  const parts = [
    `適用 ${stats.added}件`,
    `上書き ${stats.overwritten}件`,
    `スキップ ${stats.skipped}件`,
  ];
  if (stats.unmatched > 0) parts.push(`未登録 ${stats.unmatched}件`);
  if (stats.sanitizedCount > 0) parts.push(`補正 ${stats.sanitizedCount}件`);
  if (stats.invalidEntries > 0) parts.push(`無効 ${stats.invalidEntries}件`);
  const actionLabel =
    stats.savedPackAction === "renamed"
      ? `別名保存「${stats.savedTitleJa}」`
      : stats.savedPackAction === "overwritten"
        ? `カタログ更新「${stats.savedTitleJa}」`
        : stats.savedPackAction === "skipped"
          ? "カタログ維持"
          : `カタログ追加「${stats.savedTitleJa}」`;
  return `取り込み完了（${actionLabel}）: ${parts.join("・")}`;
}
