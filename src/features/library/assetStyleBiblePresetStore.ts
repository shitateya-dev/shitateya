import type { StyleBibleFormat } from "./assetLibraryStyleBible";

export type StyleBibleExportFormat = "markdown" | "csv" | "json";
export type StyleBibleDuplicatePolicy = "skip" | "overwrite" | "rename";
export type StyleBibleAbSlot = "A" | "B";

export interface StyleBibleTemplateParams {
  readonly format: StyleBibleFormat;
  readonly targetTheme: string;
}

export interface StyleBibleTemplate {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly category: string;
  readonly builtin: boolean;
  readonly params: StyleBibleTemplateParams;
}

export interface StyleBibleHistoryState {
  readonly past: readonly StyleBibleTemplateParams[];
  readonly present: StyleBibleTemplateParams;
  readonly future: readonly StyleBibleTemplateParams[];
}

export interface StyleBibleAbState {
  readonly slotA: StyleBibleTemplateParams | null;
  readonly slotB: StyleBibleTemplateParams | null;
  readonly activeSlot: StyleBibleAbSlot | null;
}

export interface StyleBibleSharePayload {
  readonly format: StyleBibleFormat;
  readonly targetTheme: string;
  readonly referenceTitles: readonly string[];
  readonly citationTitles: readonly string[];
  readonly generatedMarkdown: string;
  readonly customTemplates: readonly StyleBibleTemplate[];
}

export interface StyleBibleJsonPackItem {
  readonly name: string;
  readonly memo: string;
  readonly category: string;
  readonly format: StyleBibleFormat;
  readonly targetTheme: string;
  readonly favorite?: boolean;
}

export interface StyleBibleJsonPack {
  readonly format: "shitateya.styleBiblePack.v1";
  readonly version: 1;
  readonly exportedAt: string;
  readonly templates: readonly StyleBibleJsonPackItem[];
}

export interface StyleBibleImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly templates: readonly StyleBibleTemplate[];
  readonly importedFavorites: readonly string[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly builtinProtectedCount: number;
  readonly sanitizedCount: number;
}

export const MAX_STYLE_BIBLE_HISTORY = 50;
export const STYLE_BIBLE_TEMPLATES_STORAGE_KEY = "shitateya.assetStyleBible.templates.v1";
export const STYLE_BIBLE_FAVORITES_STORAGE_KEY = "shitateya.assetStyleBible.favorites.v1";
export const STYLE_BIBLE_AB_STORAGE_KEY = "shitateya.assetStyleBible.abSlots.v1";
export const STYLE_BIBLE_PACK_FORMAT = "shitateya.styleBiblePack.v1" as const;

export const BUILTIN_STYLE_BIBLE_TEMPLATES: readonly StyleBibleTemplate[] = [
  {
    id: "builtin-series-consistent",
    name: "シリーズ一貫制作",
    memo: "既存シリーズと光源・色調・質感を揃える標準ブリーフ",
    category: "標準",
    builtin: true,
    params: {
      format: "standard",
      targetTheme: "同一シリーズの質感・光源・色調を統一して制作",
    },
  },
  {
    id: "builtin-outsource-compact",
    name: "外注ブリーフ（簡潔版）",
    memo: "要点と推奨形式だけを素早く共有するコンパクト指示書",
    category: "外注",
    builtin: true,
    params: {
      format: "compact",
      targetTheme: "要点と必須テイストのみ簡潔に反映して作成",
    },
  },
  {
    id: "builtin-3d-material",
    name: "3D・質感重視",
    memo: "立体素材・金属や木材の表面仕上げ・スタジオ照明を揃える",
    category: "3D",
    builtin: true,
    params: {
      format: "standard",
      targetTheme: "表面質感・エッジの丸み・スタジオ照明を精密に再現",
    },
  },
  {
    id: "builtin-ad-keyvisual",
    name: "広告キービジュアル",
    memo: "文字載せ余白と視認性を重視した広告展開用ブリーフ",
    category: "広告",
    builtin: true,
    params: {
      format: "standard",
      targetTheme: "視認性重視の構図・高コントラストな配色・余白設計",
    },
  },
];

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\bwb_seed_[a-zA-Z0-9_-]+/,
  /\bwb_[a-zA-Z0-9_-]+/,
  /\basset_[a-zA-Z0-9_-]+/,
  /\blib_[a-zA-Z0-9_-]+/,
  /\brecipe_[a-zA-Z0-9_-]+/,
  /\bcustom-[a-zA-Z0-9_-]+/,
  /\bbuiltin-[a-zA-Z0-9_-]+/,
  /"id"\s*:/,
  /"entryId"\s*:/,
  /\/Users\//,
  /\/home\//,
  /[A-Za-z]:\\/,
  /file:\/\//i,
];

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function stripStyleBibleControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    } else if (code === 0x09) {
      out += " ";
    }
  }
  return out;
}

function sanitizeText(raw: unknown, maxLen: number): { value: string; changed: boolean } {
  if (typeof raw !== "string") return { value: "", changed: raw !== undefined && raw !== null };
  const stripped = stripStyleBibleControlChars(raw).trim();
  const sliced = stripped.slice(0, maxLen);
  return { value: sliced, changed: stripped !== raw.trim() || sliced.length !== stripped.length };
}

export function redactStyleBibleSensitiveText(raw: string): string {
  return stripStyleBibleControlChars(raw)
    .replace(/`?\bwb_seed_[a-zA-Z0-9_-]+`?/g, "")
    .replace(/`?\bwb_[a-zA-Z0-9_-]+`?/g, "")
    .replace(/`?\basset_[a-zA-Z0-9_-]+`?/g, "")
    .replace(/`?\blib_[a-zA-Z0-9_-]+`?/g, "")
    .replace(/`?\brecipe_[a-zA-Z0-9_-]+`?/g, "")
    .replace(/`?\bcustom-[a-zA-Z0-9_-]+`?/g, "")
    .replace(/`?\bbuiltin-[a-zA-Z0-9_-]+`?/g, "")
    .replace(/(?:file:\/\/)?\/(?:Users|home)\/[^\s|,)]+/gi, "[経路省略]")
    .replace(/[A-Za-z]:\\[^\s|,)]+/g, "[経路省略]")
    .replace(/\(\s*\)/g, "")
    .replace(/（\s*）/g, "");
}

function sanitizeFormat(raw: unknown): { value: StyleBibleFormat; sanitized: boolean } {
  if (raw === "standard" || raw === "compact") return { value: raw, sanitized: false };
  return { value: "standard", sanitized: true };
}

export function sanitizeStyleBibleParams(raw: unknown): {
  params: StyleBibleTemplateParams;
  sanitizedCount: number;
} {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const fmt = sanitizeFormat(src.format);
  const theme = sanitizeText(src.targetTheme ?? "", 200);
  return {
    params: { format: fmt.value, targetTheme: theme.value },
    sanitizedCount: Number(fmt.sanitized) + Number(theme.changed),
  };
}

export function areStyleBibleParamsEqual(
  a: StyleBibleTemplateParams,
  b: StyleBibleTemplateParams,
): boolean {
  return a.format === b.format && a.targetTheme === b.targetTheme;
}

export function isBuiltinStyleBibleName(name: string): boolean {
  const key = name.trim().toLowerCase();
  return BUILTIN_STYLE_BIBLE_TEMPLATES.some((t) => t.name.trim().toLowerCase() === key);
}

function makeCustomTemplateId(existing: readonly StyleBibleTemplate[]): string {
  const used = new Set(existing.map((t) => t.id));
  let i = 1;
  while (used.has(`custom-${i}`)) i += 1;
  return `custom-${i}`;
}

export function loadCustomStyleBibleTemplates(): readonly StyleBibleTemplate[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STYLE_BIBLE_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: StyleBibleTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const name = sanitizeText(rec.name, 40).value;
      if (!name || isBuiltinStyleBibleName(name)) continue;
      if (list.some((t) => t.name.toLowerCase() === name.toLowerCase())) continue;
      const memo = sanitizeText(rec.memo, 120).value;
      const category = sanitizeText(rec.category, 16).value || "独自";
      const { params } = sanitizeStyleBibleParams(rec.params ?? rec);
      const idRaw = typeof rec.id === "string" && rec.id.startsWith("custom-") ? rec.id : "";
      const id = idRaw && !list.some((t) => t.id === idRaw) ? idRaw : makeCustomTemplateId(list);
      list.push({ id, name, memo, category, builtin: false, params });
    }
    return list;
  } catch {
    return [];
  }
}

export function saveCustomStyleBibleTemplates(templates: readonly StyleBibleTemplate[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(
      STYLE_BIBLE_TEMPLATES_STORAGE_KEY,
      JSON.stringify(templates.filter((t) => !t.builtin)),
    );
  } catch {
    // ignore
  }
}

export function loadFavoriteStyleBibleIds(): readonly string[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STYLE_BIBLE_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is string => typeof v === "string" && v.length > 0 && v.length <= 64,
    );
  } catch {
    return [];
  }
}

export function saveFavoriteStyleBibleIds(ids: readonly string[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(STYLE_BIBLE_FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

export function loadStyleBibleAbSlots(): StyleBibleAbState {
  const empty: StyleBibleAbState = { slotA: null, slotB: null, activeSlot: null };
  const storage = getSafeStorage();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(STYLE_BIBLE_AB_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return empty;
    const rec = parsed as Record<string, unknown>;
    const slotA =
      rec.slotA && typeof rec.slotA === "object"
        ? sanitizeStyleBibleParams(rec.slotA).params
        : null;
    const slotB =
      rec.slotB && typeof rec.slotB === "object"
        ? sanitizeStyleBibleParams(rec.slotB).params
        : null;
    const activeSlot: StyleBibleAbSlot | null =
      rec.activeSlot === "A" && slotA ? "A" : rec.activeSlot === "B" && slotB ? "B" : null;
    return { slotA, slotB, activeSlot };
  } catch {
    return empty;
  }
}

export function saveStyleBibleAbSlots(state: StyleBibleAbState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(STYLE_BIBLE_AB_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function createStyleBibleTemplate(
  existingCustom: readonly StyleBibleTemplate[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly category?: string;
    readonly params: StyleBibleTemplateParams;
  },
):
  | { ok: true; template: StyleBibleTemplate; templates: readonly StyleBibleTemplate[] }
  | { ok: false; error: string } {
  const name = sanitizeText(input.name, 40).value;
  if (!name) return { ok: false, error: "ひな形名を入力してください。" };
  if (isBuiltinStyleBibleName(name)) {
    return { ok: false, error: "既定のひな形と同じ名前は使用できません。" };
  }
  if (existingCustom.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: `「${name}」はすでに登録されています。別名を入力してください。` };
  }
  const memo = sanitizeText(input.memo ?? "", 120).value;
  const category = sanitizeText(input.category ?? "独自", 16).value || "独自";
  const { params } = sanitizeStyleBibleParams(input.params);
  const template: StyleBibleTemplate = {
    id: makeCustomTemplateId(existingCustom),
    name,
    memo,
    category,
    builtin: false,
    params,
  };
  return { ok: true, template, templates: [template, ...existingCustom] };
}

export function deleteStyleBibleTemplate(
  existingCustom: readonly StyleBibleTemplate[],
  templateId: string,
): { ok: true; templates: readonly StyleBibleTemplate[] } | { ok: false; error: string } {
  if (BUILTIN_STYLE_BIBLE_TEMPLATES.some((t) => t.id === templateId)) {
    return { ok: false, error: "既定のひな形は保護されているため削除できません。" };
  }
  const next = existingCustom.filter((t) => t.id !== templateId);
  if (next.length === existingCustom.length) {
    return { ok: false, error: "削除対象のひな形が見つかりませんでした。" };
  }
  return { ok: true, templates: next };
}

export function toggleFavoriteStyleBibleId(
  favoriteIds: readonly string[],
  templateId: string,
): readonly string[] {
  if (favoriteIds.includes(templateId)) return favoriteIds.filter((id) => id !== templateId);
  return [templateId, ...favoriteIds];
}

export function filterAndSortStyleBibleTemplates(
  customTemplates: readonly StyleBibleTemplate[],
  favoriteIds: readonly string[],
  query: string,
): { readonly items: readonly StyleBibleTemplate[]; readonly totalCount: number } {
  const all = [...customTemplates, ...BUILTIN_STYLE_BIBLE_TEMPLATES];
  const q = stripStyleBibleControlChars(query).trim().toLowerCase();
  const favSet = new Set(favoriteIds);
  const matched = q
    ? all.filter((item) =>
        [item.name, item.memo, item.category, item.params.targetTheme]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : all;
  const sorted = [...matched].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    if (aFav !== bFav) return aFav - bFav;
    if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
    return 0;
  });
  return { items: sorted, totalCount: all.length };
}

export function createStyleBibleHistory(initial: StyleBibleTemplateParams): StyleBibleHistoryState {
  return {
    past: [],
    present: sanitizeStyleBibleParams(initial).params,
    future: [],
  };
}

export function pushStyleBibleHistory(
  history: StyleBibleHistoryState,
  nextRaw: StyleBibleTemplateParams,
): StyleBibleHistoryState {
  const next = sanitizeStyleBibleParams(nextRaw).params;
  if (areStyleBibleParamsEqual(history.present, next)) return history;
  const past = [...history.past, history.present];
  const trimmed =
    past.length > MAX_STYLE_BIBLE_HISTORY
      ? past.slice(past.length - MAX_STYLE_BIBLE_HISTORY)
      : past;
  return { past: trimmed, present: next, future: [] };
}

export function undoStyleBibleHistory(history: StyleBibleHistoryState): StyleBibleHistoryState {
  if (history.past.length === 0) return history;
  const prev = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: prev,
    future: [history.present, ...history.future].slice(0, MAX_STYLE_BIBLE_HISTORY),
  };
}

export function redoStyleBibleHistory(history: StyleBibleHistoryState): StyleBibleHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present].slice(-MAX_STYLE_BIBLE_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

export function countStyleBibleParamDiffs(
  a: StyleBibleTemplateParams | null,
  b: StyleBibleTemplateParams | null,
): number {
  if (!a || !b) return 0;
  let diffs = 0;
  if (a.format !== b.format) diffs += 1;
  if (a.targetTheme !== b.targetTheme) diffs += 1;
  return diffs;
}

export function listStyleBibleParamDiffLabels(
  a: StyleBibleTemplateParams | null,
  b: StyleBibleTemplateParams | null,
): readonly string[] {
  if (!a || !b) return [];
  const labels: string[] = [];
  if (a.format !== b.format) labels.push("出力形式");
  if (a.targetTheme !== b.targetTheme) labels.push("制作テーマ");
  return labels;
}

export function formatStyleBibleModeLabel(format: StyleBibleFormat): string {
  return format === "compact" ? "コンパクト版" : "標準（日英併記）";
}

function escapeCsvCell(raw: string): string {
  const cleaned = redactStyleBibleSensitiveText(raw);
  const guarded = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function escapeMdPipe(raw: string): string {
  return redactStyleBibleSensitiveText(raw).replace(/\|/g, "｜");
}

export function formatStyleBibleMarkdown(payload: StyleBibleSharePayload): string {
  const lines: string[] = [
    "# 統一スタイルバイブル 仕様書",
    "",
    `- 出力形式: ${formatStyleBibleModeLabel(payload.format)}`,
    `- 制作テーマ: ${escapeMdPipe(payload.targetTheme || "（未指定）")}`,
    `- 参照素材: ${payload.referenceTitles.map(escapeMdPipe).join(" / ") || "なし"}`,
    `- 出典資料: ${payload.citationTitles.map(escapeMdPipe).join(" / ") || "なし"}`,
    "",
    "## 保存済み独自ひな形",
  ];
  if (payload.customTemplates.length === 0) {
    lines.push("（保存済みの独自ひな形はありません）");
  } else {
    lines.push("| 名前 | 形式 | 制作テーマ | メモ |", "| --- | --- | --- | --- |");
    for (const t of payload.customTemplates) {
      lines.push(
        `| ${escapeMdPipe(t.name)} | ${formatStyleBibleModeLabel(t.params.format)} | ${escapeMdPipe(t.params.targetTheme || "-")} | ${escapeMdPipe(t.memo || "-")} |`,
      );
    }
  }
  lines.push(
    "",
    "## 生成済み指示書本文",
    "",
    redactStyleBibleSensitiveText(payload.generatedMarkdown),
  );
  return lines.join("\n");
}

export function formatStyleBibleCsv(payload: StyleBibleSharePayload): string {
  const rows: string[][] = [
    ["種別", "名称", "出力形式", "制作テーマ", "メモ"],
    [
      "現在の指示書",
      payload.referenceTitles.join(" / ") || "統一スタイルバイブル",
      formatStyleBibleModeLabel(payload.format),
      payload.targetTheme,
      `出典: ${payload.citationTitles.join(" / ") || "なし"}`,
    ],
  ];
  for (const t of payload.customTemplates) {
    rows.push([
      "独自ひな形",
      t.name,
      formatStyleBibleModeLabel(t.params.format),
      t.params.targetTheme,
      t.memo,
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
}

export function formatStyleBibleJsonPack(
  customTemplates: readonly StyleBibleTemplate[],
  favoriteIds: readonly string[] = [],
  exportedAt = new Date().toISOString(),
): { ok: true; text: string; pack: StyleBibleJsonPack } | { ok: false; error: string } {
  const onlyCustom = customTemplates.filter((t) => !t.builtin);
  if (onlyCustom.length === 0) {
    return {
      ok: false,
      error: "書き出す独自ひな形が 0 件です。先にひな形を保存してください。",
    };
  }
  const favSet = new Set(favoriteIds);
  const pack: StyleBibleJsonPack = {
    format: STYLE_BIBLE_PACK_FORMAT,
    version: 1,
    exportedAt,
    templates: onlyCustom.map((t) => ({
      name: redactStyleBibleSensitiveText(t.name),
      memo: redactStyleBibleSensitiveText(t.memo),
      category: redactStyleBibleSensitiveText(t.category),
      format: t.params.format,
      targetTheme: redactStyleBibleSensitiveText(t.params.targetTheme),
      favorite: favSet.has(t.id),
    })),
  };
  return { ok: true, text: JSON.stringify(pack, null, 2), pack };
}

function makeRenamedName(baseName: string, usedLower: Set<string>): string {
  const c1 = `${baseName} (取込)`;
  if (!usedLower.has(c1.toLowerCase())) return c1.slice(0, 40);
  let i = 2;
  while (i < 1000) {
    const c = `${baseName} (取込 ${i})`.slice(0, 40);
    if (!usedLower.has(c.toLowerCase())) return c;
    i += 1;
  }
  return `${baseName.slice(0, 32)} (${Date.now().toString().slice(-5)})`;
}

export function importStyleBibleJsonPack(
  rawJson: string,
  existingCustom: readonly StyleBibleTemplate[],
  existingFavoriteIds: readonly string[],
  policy: StyleBibleDuplicatePolicy,
): StyleBibleImportResult {
  const fail = (error: string): StyleBibleImportResult => ({
    ok: false,
    error,
    templates: existingCustom,
    importedFavorites: existingFavoriteIds,
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    builtinProtectedCount: 0,
    sanitizedCount: 0,
  });

  if (!rawJson.trim()) return fail("取り込む JSON データを入力してください。");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("JSON の形式が破損しているため取り込めませんでした。");
  }
  if (!parsed || typeof parsed !== "object") {
    return fail("ひな形パック形式の JSON オブジェクトではありません。");
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== STYLE_BIBLE_PACK_FORMAT || !Array.isArray(doc.templates)) {
    return fail("対応していないひな形パック形式です。");
  }
  if (doc.templates.length === 0) {
    return fail("取り込み対象のひな形が含まれていません（0 件）。");
  }

  const nextTemplates = [...existingCustom];
  const nextFavs = new Set(existingFavoriteIds);
  const usedLower = new Set(nextTemplates.map((t) => t.name.toLowerCase()));
  for (const b of BUILTIN_STYLE_BIBLE_TEMPLATES) usedLower.add(b.name.toLowerCase());

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let builtinProtectedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of doc.templates) {
    if (!rawItem || typeof rawItem !== "object") {
      sanitizedCount += 1;
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    const nameRes = sanitizeText(rec.name, 40);
    if (nameRes.changed) sanitizedCount += 1;
    if (!nameRes.value) {
      sanitizedCount += 1;
      continue;
    }
    const memoRes = sanitizeText(rec.memo ?? "", 120);
    if (memoRes.changed) sanitizedCount += 1;
    const categoryRes = sanitizeText(rec.category ?? "独自", 16);
    if (categoryRes.changed) sanitizedCount += 1;
    const category = categoryRes.value || "独自";
    const paramRes = sanitizeStyleBibleParams(rec.params ?? rec);
    sanitizedCount += paramRes.sanitizedCount;
    const isFav = rec.favorite === true;

    if (isBuiltinStyleBibleName(nameRes.value)) {
      builtinProtectedCount += 1;
      skippedCount += 1;
      continue;
    }

    const idx = nextTemplates.findIndex(
      (t) => t.name.toLowerCase() === nameRes.value.toLowerCase(),
    );
    if (idx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const target = nextTemplates[idx];
        nextTemplates[idx] = { ...target, memo: memoRes.value, category, params: paramRes.params };
        if (isFav) nextFavs.add(target.id);
        overwrittenCount += 1;
        continue;
      }
      const renamed = makeRenamedName(nameRes.value, usedLower);
      const id = makeCustomTemplateId(nextTemplates);
      nextTemplates.unshift({
        id,
        name: renamed,
        memo: memoRes.value,
        category,
        builtin: false,
        params: paramRes.params,
      });
      usedLower.add(renamed.toLowerCase());
      if (isFav) nextFavs.add(id);
      renamedCount += 1;
      continue;
    }

    const id = makeCustomTemplateId(nextTemplates);
    nextTemplates.unshift({
      id,
      name: nameRes.value,
      memo: memoRes.value,
      category,
      builtin: false,
      params: paramRes.params,
    });
    usedLower.add(nameRes.value.toLowerCase());
    if (isFav) nextFavs.add(id);
    addedCount += 1;
  }

  if (addedCount === 0 && overwrittenCount === 0 && renamedCount === 0 && skippedCount === 0) {
    return fail("有効なひな形項目が見つかりませんでした。");
  }

  return {
    ok: true,
    templates: nextTemplates,
    importedFavorites: [...nextFavs],
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    builtinProtectedCount,
    sanitizedCount,
  };
}

export function findStyleBibleSensitiveLeaks(text: string): readonly string[] {
  const leaks: string[] = [];
  for (const pat of SENSITIVE_PATTERNS) {
    const m = text.match(pat);
    if (m) leaks.push(m[0]);
  }
  return leaks;
}
