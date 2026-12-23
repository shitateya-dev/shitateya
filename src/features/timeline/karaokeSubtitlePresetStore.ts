import {
  KARAOKE_MODE_OPTIONS,
  KARAOKE_STYLE_PRESETS,
  type KaraokeMode,
  type KaraokeSubtitleConfig,
} from "./karaokeSubtitleEngine";

export type KaraokeExportFormat = "markdown" | "csv" | "json";
export type KaraokeDuplicatePolicy = "skip" | "overwrite" | "rename";
export type KaraokeAbSlot = "A" | "B";

export interface KaraokePresetStyleParams {
  readonly karaokeMode: KaraokeMode;
  readonly activeHighlightColor: string;
  readonly activePillColor: string;
  readonly passedColor: string;
  readonly activePillOpacity: number;
  readonly unreachedOpacity: number;
  readonly activeScale: number;
}

export interface KaraokeCustomRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly category: string;
  readonly builtin: boolean;
  readonly params: KaraokePresetStyleParams;
}

export interface KaraokeHistoryState {
  readonly past: readonly KaraokePresetStyleParams[];
  readonly present: KaraokePresetStyleParams;
  readonly future: readonly KaraokePresetStyleParams[];
}

export interface KaraokeAbState {
  readonly slotA: KaraokePresetStyleParams | null;
  readonly slotB: KaraokePresetStyleParams | null;
  readonly activeSlot: KaraokeAbSlot | null;
}

export interface KaraokeSharePayload {
  readonly params: KaraokePresetStyleParams;
  readonly customRecipes: readonly KaraokeCustomRecipe[];
  readonly cueName?: string;
}

export interface KaraokeJsonPackRecipe {
  readonly name: string;
  readonly memo: string;
  readonly category: string;
  readonly karaokeMode: KaraokeMode;
  readonly activeHighlightColor: string;
  readonly activePillColor: string;
  readonly passedColor: string;
  readonly activePillOpacity: number;
  readonly unreachedOpacity: number;
  readonly activeScale: number;
  readonly favorite?: boolean;
}

export interface KaraokeJsonPack {
  readonly format: "shitateya.karaokeStylePack.v1";
  readonly version: 1;
  readonly exportedAt: string;
  readonly recipes: readonly KaraokeJsonPackRecipe[];
}

export interface KaraokeImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly recipes: readonly KaraokeCustomRecipe[];
  readonly importedFavorites: readonly string[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly builtinProtectedCount: number;
  readonly sanitizedCount: number;
}

export const MAX_KARAOKE_HISTORY = 50;
export const KARAOKE_RECIPES_STORAGE_KEY = "shitateya.karaokeSubtitle.recipes.v1";
export const KARAOKE_FAVORITES_STORAGE_KEY = "shitateya.karaokeSubtitle.favorites.v1";
export const KARAOKE_CLIPBOARD_STORAGE_KEY = "shitateya.karaokeSubtitle.clipboard.v1";
export const KARAOKE_AB_STORAGE_KEY = "shitateya.karaokeSubtitle.abSlots.v1";
export const KARAOKE_PACK_FORMAT = "shitateya.karaokeStylePack.v1" as const;

const VALID_MODES: readonly KaraokeMode[] = ["off", "word", "char", "sweep"];

export const DEFAULT_KARAOKE_STYLE_PARAMS: KaraokePresetStyleParams = {
  karaokeMode: "word",
  activeHighlightColor: "#ffdf40",
  activePillColor: "#2563eb",
  passedColor: "#f8fafc",
  activePillOpacity: 0.85,
  unreachedOpacity: 0.62,
  activeScale: 1.05,
};

export const BUILTIN_KARAOKE_RECIPES: readonly KaraokeCustomRecipe[] = KARAOKE_STYLE_PRESETS.map(
  (preset) => ({
    id: `builtin-${preset.id}`,
    name: preset.name,
    memo: preset.description,
    category: preset.category,
    builtin: true,
    params: {
      karaokeMode: preset.karaokeMode,
      activeHighlightColor: preset.activeHighlightColor,
      activePillColor: preset.activePillColor,
      passedColor: preset.passedColor,
      activePillOpacity: Number(preset.activePillOpacity.toFixed(2)),
      unreachedOpacity: Number(preset.unreachedOpacity.toFixed(2)),
      activeScale: Number(preset.activeScale.toFixed(2)),
    },
  }),
);

const PARAM_LABELS: readonly (readonly [keyof KaraokePresetStyleParams, string])[] = [
  ["karaokeMode", "進行方式"],
  ["activeHighlightColor", "強調文字色"],
  ["activePillColor", "強調背景帯色"],
  ["passedColor", "進行済み色"],
  ["activePillOpacity", "背景帯の濃さ"],
  ["unreachedOpacity", "未到来文字の濃さ"],
  ["activeScale", "拡大率"],
];

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\bcue_[a-zA-Z0-9_-]+/,
  /\bclip_[a-zA-Z0-9_-]+/,
  /\btrack_[a-zA-Z0-9_-]+/,
  /\bsub_[a-zA-Z0-9_-]+/,
  /\brecipe_[a-zA-Z0-9_-]+/,
  /\bcustom-[a-zA-Z0-9_-]+/,
  /\bbuiltin-[a-zA-Z0-9_-]+/,
  /"id"\s*:/,
  /"presetId"\s*:/,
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

export function stripKaraokeControlChars(input: string): string {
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
  const stripped = stripKaraokeControlChars(raw).trim();
  const sliced = stripped.slice(0, maxLen);
  return { value: sliced, changed: stripped !== raw.trim() || sliced.length !== stripped.length };
}

function normalizeHex(raw: unknown, fallback: string): { value: string; sanitized: boolean } {
  if (typeof raw !== "string") return { value: fallback, sanitized: true };
  const clean = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(clean)) {
    return { value: clean, sanitized: clean !== raw.trim() };
  }
  if (/^#[0-9a-f]{3}$/.test(clean)) {
    const expanded = `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`;
    return { value: expanded, sanitized: false };
  }
  return { value: fallback, sanitized: true };
}

function clampUnitNumber(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, sanitized: true };
  }
  const clamped = Number(Math.max(min, Math.min(max, raw)).toFixed(2));
  return { value: clamped, sanitized: Math.abs(clamped - raw) > 1e-6 };
}

function isValidMode(raw: unknown): raw is KaraokeMode {
  return typeof raw === "string" && (VALID_MODES as readonly string[]).includes(raw);
}

export function extractKaraokeStyleParams(config: KaraokeSubtitleConfig): KaraokePresetStyleParams {
  return sanitizeKaraokeStyleParams(config).params;
}

export function sanitizeKaraokeStyleParams(raw: unknown): {
  params: KaraokePresetStyleParams;
  sanitizedCount: number;
} {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const modeOk = isValidMode(src.karaokeMode);
  const karaokeMode: KaraokeMode = isValidMode(src.karaokeMode)
    ? src.karaokeMode
    : DEFAULT_KARAOKE_STYLE_PARAMS.karaokeMode;
  const hi = normalizeHex(
    src.activeHighlightColor,
    DEFAULT_KARAOKE_STYLE_PARAMS.activeHighlightColor,
  );
  const pill = normalizeHex(src.activePillColor, DEFAULT_KARAOKE_STYLE_PARAMS.activePillColor);
  const passed = normalizeHex(src.passedColor, DEFAULT_KARAOKE_STYLE_PARAMS.passedColor);
  const pillOp = clampUnitNumber(
    src.activePillOpacity,
    0,
    1,
    DEFAULT_KARAOKE_STYLE_PARAMS.activePillOpacity,
  );
  const unreachOp = clampUnitNumber(
    src.unreachedOpacity,
    0.2,
    1,
    DEFAULT_KARAOKE_STYLE_PARAMS.unreachedOpacity,
  );
  const scale = clampUnitNumber(src.activeScale, 1, 1.25, DEFAULT_KARAOKE_STYLE_PARAMS.activeScale);

  const sanitizedCount =
    Number(!modeOk) +
    Number(hi.sanitized) +
    Number(pill.sanitized) +
    Number(passed.sanitized) +
    Number(pillOp.sanitized) +
    Number(unreachOp.sanitized) +
    Number(scale.sanitized);

  return {
    params: {
      karaokeMode,
      activeHighlightColor: hi.value,
      activePillColor: pill.value,
      passedColor: passed.value,
      activePillOpacity: pillOp.value,
      unreachedOpacity: unreachOp.value,
      activeScale: scale.value,
    },
    sanitizedCount,
  };
}

export function areKaraokeParamsEqual(
  a: KaraokePresetStyleParams,
  b: KaraokePresetStyleParams,
): boolean {
  return (
    a.karaokeMode === b.karaokeMode &&
    a.activeHighlightColor === b.activeHighlightColor &&
    a.activePillColor === b.activePillColor &&
    a.passedColor === b.passedColor &&
    Math.abs(a.activePillOpacity - b.activePillOpacity) < 0.005 &&
    Math.abs(a.unreachedOpacity - b.unreachedOpacity) < 0.005 &&
    Math.abs(a.activeScale - b.activeScale) < 0.005
  );
}

export function isBuiltinKaraokeName(name: string): boolean {
  const key = name.trim().toLowerCase();
  return BUILTIN_KARAOKE_RECIPES.some((item) => item.name.trim().toLowerCase() === key);
}

function makeCustomRecipeId(existing: readonly KaraokeCustomRecipe[]): string {
  const used = new Set(existing.map((r) => r.id));
  let i = 1;
  while (used.has(`custom-${i}`)) i += 1;
  return `custom-${i}`;
}

export function loadCustomKaraokeRecipes(): readonly KaraokeCustomRecipe[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(KARAOKE_RECIPES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: KaraokeCustomRecipe[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const name = sanitizeText(rec.name, 40).value;
      if (!name || isBuiltinKaraokeName(name)) continue;
      if (list.some((r) => r.name.toLowerCase() === name.toLowerCase())) continue;
      const memo = sanitizeText(rec.memo, 120).value;
      const category = sanitizeText(rec.category, 16).value || "独自";
      const { params } = sanitizeKaraokeStyleParams(rec.params ?? rec);
      const idRaw = typeof rec.id === "string" && rec.id.startsWith("custom-") ? rec.id : "";
      const id = idRaw && !list.some((r) => r.id === idRaw) ? idRaw : makeCustomRecipeId(list);
      list.push({ id, name, memo, category, builtin: false, params });
    }
    return list;
  } catch {
    return [];
  }
}

export function saveCustomKaraokeRecipes(recipes: readonly KaraokeCustomRecipe[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(KARAOKE_RECIPES_STORAGE_KEY, JSON.stringify(recipes.filter((r) => !r.builtin)));
  } catch {
    // ignore
  }
}

export function loadFavoriteKaraokeRecipeIds(): readonly string[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(KARAOKE_FAVORITES_STORAGE_KEY);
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

export function saveFavoriteKaraokeRecipeIds(ids: readonly string[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(KARAOKE_FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

export function loadKaraokeClipboard(): KaraokePresetStyleParams | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(KARAOKE_CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return sanitizeKaraokeStyleParams(parsed).params;
  } catch {
    return null;
  }
}

export function saveKaraokeClipboard(params: KaraokePresetStyleParams): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(KARAOKE_CLIPBOARD_STORAGE_KEY, JSON.stringify(params));
  } catch {
    // ignore
  }
}

export function loadKaraokeAbSlots(): KaraokeAbState {
  const empty: KaraokeAbState = { slotA: null, slotB: null, activeSlot: null };
  const storage = getSafeStorage();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(KARAOKE_AB_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return empty;
    const rec = parsed as Record<string, unknown>;
    const slotA =
      rec.slotA && typeof rec.slotA === "object"
        ? sanitizeKaraokeStyleParams(rec.slotA).params
        : null;
    const slotB =
      rec.slotB && typeof rec.slotB === "object"
        ? sanitizeKaraokeStyleParams(rec.slotB).params
        : null;
    const activeSlot: KaraokeAbSlot | null =
      rec.activeSlot === "A" && slotA ? "A" : rec.activeSlot === "B" && slotB ? "B" : null;
    return { slotA, slotB, activeSlot };
  } catch {
    return empty;
  }
}

export function saveKaraokeAbSlots(state: KaraokeAbState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(KARAOKE_AB_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function createKaraokeRecipe(
  existingCustom: readonly KaraokeCustomRecipe[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly category?: string;
    readonly params: KaraokePresetStyleParams;
  },
):
  | { ok: true; recipe: KaraokeCustomRecipe; recipes: readonly KaraokeCustomRecipe[] }
  | { ok: false; error: string } {
  const name = sanitizeText(input.name, 40).value;
  if (!name) return { ok: false, error: "レシピ名を入力してください。" };
  if (isBuiltinKaraokeName(name)) {
    return { ok: false, error: "既定の6種見本と同じ名前は使用できません。" };
  }
  if (existingCustom.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: `「${name}」はすでに登録されています。別名を入力してください。` };
  }
  const memo = sanitizeText(input.memo ?? "", 120).value;
  const category = sanitizeText(input.category ?? "独自", 16).value || "独自";
  const { params } = sanitizeKaraokeStyleParams(input.params);
  const recipe: KaraokeCustomRecipe = {
    id: makeCustomRecipeId(existingCustom),
    name,
    memo,
    category,
    builtin: false,
    params,
  };
  return { ok: true, recipe, recipes: [recipe, ...existingCustom] };
}

export function deleteKaraokeRecipe(
  existingCustom: readonly KaraokeCustomRecipe[],
  recipeId: string,
): { ok: true; recipes: readonly KaraokeCustomRecipe[] } | { ok: false; error: string } {
  if (BUILTIN_KARAOKE_RECIPES.some((r) => r.id === recipeId)) {
    return { ok: false, error: "既定の6種見本は保護されているため削除できません。" };
  }
  const next = existingCustom.filter((r) => r.id !== recipeId);
  if (next.length === existingCustom.length) {
    return { ok: false, error: "削除対象のレシピが見つかりませんでした。" };
  }
  return { ok: true, recipes: next };
}

export function toggleFavoriteKaraokeRecipe(
  favoriteIds: readonly string[],
  recipeId: string,
): readonly string[] {
  if (favoriteIds.includes(recipeId)) {
    return favoriteIds.filter((id) => id !== recipeId);
  }
  return [recipeId, ...favoriteIds];
}

export function filterAndSortKaraokeRecipes(
  customRecipes: readonly KaraokeCustomRecipe[],
  favoriteIds: readonly string[],
  query: string,
): { readonly items: readonly KaraokeCustomRecipe[]; readonly totalCount: number } {
  const all = [...customRecipes, ...BUILTIN_KARAOKE_RECIPES];
  const q = stripKaraokeControlChars(query).trim().toLowerCase();
  const favSet = new Set(favoriteIds);
  const matched = q
    ? all.filter((item) =>
        [item.name, item.memo, item.category].join(" ").toLowerCase().includes(q),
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

export function createKaraokeHistory(initial: KaraokePresetStyleParams): KaraokeHistoryState {
  return {
    past: [],
    present: sanitizeKaraokeStyleParams(initial).params,
    future: [],
  };
}

export function pushKaraokeHistory(
  history: KaraokeHistoryState,
  nextRaw: KaraokePresetStyleParams,
): KaraokeHistoryState {
  const next = sanitizeKaraokeStyleParams(nextRaw).params;
  if (areKaraokeParamsEqual(history.present, next)) return history;
  const past = [...history.past, history.present];
  const trimmed =
    past.length > MAX_KARAOKE_HISTORY ? past.slice(past.length - MAX_KARAOKE_HISTORY) : past;
  return { past: trimmed, present: next, future: [] };
}

export function undoKaraokeHistory(history: KaraokeHistoryState): KaraokeHistoryState {
  if (history.past.length === 0) return history;
  const prev = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: prev,
    future: [history.present, ...history.future].slice(0, MAX_KARAOKE_HISTORY),
  };
}

export function redoKaraokeHistory(history: KaraokeHistoryState): KaraokeHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present].slice(-MAX_KARAOKE_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

export function countKaraokeParamDiffs(
  a: KaraokePresetStyleParams | null,
  b: KaraokePresetStyleParams | null,
): number {
  if (!a || !b) return 0;
  let count = 0;
  for (const [key] of PARAM_LABELS) {
    if (key === "activePillOpacity" || key === "unreachedOpacity" || key === "activeScale") {
      if (Math.abs(a[key] - b[key]) >= 0.005) count += 1;
    } else if (a[key] !== b[key]) {
      count += 1;
    }
  }
  return count;
}

export function listKaraokeParamDiffLabels(
  a: KaraokePresetStyleParams | null,
  b: KaraokePresetStyleParams | null,
): readonly string[] {
  if (!a || !b) return [];
  const labels: string[] = [];
  for (const [key, label] of PARAM_LABELS) {
    if (key === "activePillOpacity" || key === "unreachedOpacity" || key === "activeScale") {
      if (Math.abs(a[key] - b[key]) >= 0.005) labels.push(label);
    } else if (a[key] !== b[key]) {
      labels.push(label);
    }
  }
  return labels;
}

export function getKaraokeModeLabel(mode: KaraokeMode): string {
  return KARAOKE_MODE_OPTIONS.find((opt) => opt.id === mode)?.label ?? mode;
}

export function formatKaraokeRecipeSummary(params: KaraokePresetStyleParams): string {
  return `${getKaraokeModeLabel(params.karaokeMode)} · 帯${Math.round(params.activePillOpacity * 100)}% / 未${Math.round(params.unreachedOpacity * 100)}% / ${Math.round(params.activeScale * 100)}%`;
}

function escapeCsvCell(raw: string): string {
  const cleaned = stripKaraokeControlChars(raw);
  const guarded = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function escapeMdPipe(raw: string): string {
  return stripKaraokeControlChars(raw).replace(/\|/g, "｜");
}

function sanitizeCueLabel(raw?: string): string {
  if (!raw) return "現在のスタイル";
  const cleaned = stripKaraokeControlChars(raw)
    .replace(/\b(?:cue|clip|track|sub|recipe)_[a-zA-Z0-9_-]+/g, "字幕")
    .replace(/\b(?:custom|builtin)-[a-zA-Z0-9_-]+/g, "見本")
    .replace(/\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\//gi, "")
    .trim();
  return cleaned.slice(0, 48) || "現在のスタイル";
}

export function formatKaraokeMarkdown(payload: KaraokeSharePayload): string {
  const p = payload.params;
  const lines: string[] = [
    "# カラオケ字幕 スタイル仕様表",
    "",
    `- 対象: ${escapeMdPipe(sanitizeCueLabel(payload.cueName))}`,
    "",
    "## 現在のスタイル設定",
    "| 項目 | 設定値 |",
    "| --- | --- |",
    `| 進行方式 | ${getKaraokeModeLabel(p.karaokeMode)} |`,
    `| 強調文字色 | ${p.activeHighlightColor.toUpperCase()} |`,
    `| 強調背景帯色 | ${p.activePillColor.toUpperCase()} |`,
    `| 進行済み色 | ${p.passedColor.toUpperCase()} |`,
    `| 強調背景帯の濃さ | ${Math.round(p.activePillOpacity * 100)}% |`,
    `| 未到来文字の濃さ | ${Math.round(p.unreachedOpacity * 100)}% |`,
    `| 強調語句の拡大率 | ${Math.round(p.activeScale * 100)}% |`,
    "",
    "## 保存済み独自レシピ",
  ];
  if (payload.customRecipes.length === 0) {
    lines.push("（保存済みの独自レシピはありません）");
  } else {
    lines.push(
      "| 名前 | 進行方式 | 強調色 | 背景帯色 | 進行済色 | 帯% | 未到来% | 拡大% | メモ |",
      "| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |",
    );
    for (const r of payload.customRecipes) {
      lines.push(
        `| ${escapeMdPipe(r.name)} | ${getKaraokeModeLabel(r.params.karaokeMode)} | ${r.params.activeHighlightColor.toUpperCase()} | ${r.params.activePillColor.toUpperCase()} | ${r.params.passedColor.toUpperCase()} | ${Math.round(r.params.activePillOpacity * 100)} | ${Math.round(r.params.unreachedOpacity * 100)} | ${Math.round(r.params.activeScale * 100)} | ${escapeMdPipe(r.memo || "-")} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatKaraokeCsv(payload: KaraokeSharePayload): string {
  const p = payload.params;
  const rows: string[][] = [
    [
      "種別",
      "名称",
      "進行方式",
      "強調文字色",
      "強調背景帯色",
      "進行済み色",
      "背景帯%",
      "未到来%",
      "拡大%",
      "メモ",
    ],
    [
      "現在の設定",
      sanitizeCueLabel(payload.cueName),
      getKaraokeModeLabel(p.karaokeMode),
      p.activeHighlightColor.toUpperCase(),
      p.activePillColor.toUpperCase(),
      p.passedColor.toUpperCase(),
      String(Math.round(p.activePillOpacity * 100)),
      String(Math.round(p.unreachedOpacity * 100)),
      String(Math.round(p.activeScale * 100)),
      "",
    ],
  ];
  for (const r of payload.customRecipes) {
    rows.push([
      "独自レシピ",
      r.name,
      getKaraokeModeLabel(r.params.karaokeMode),
      r.params.activeHighlightColor.toUpperCase(),
      r.params.activePillColor.toUpperCase(),
      r.params.passedColor.toUpperCase(),
      String(Math.round(r.params.activePillOpacity * 100)),
      String(Math.round(r.params.unreachedOpacity * 100)),
      String(Math.round(r.params.activeScale * 100)),
      r.memo,
    ]);
  }
  return `\uFEFF${rows.map((row) => row.map(escapeCsvCell).join(",")).join("\n")}`;
}

export function formatKaraokeJsonPack(
  customRecipes: readonly KaraokeCustomRecipe[],
  favoriteIds: readonly string[] = [],
  exportedAt = new Date().toISOString(),
): { ok: true; text: string; pack: KaraokeJsonPack } | { ok: false; error: string } {
  const onlyCustom = customRecipes.filter((r) => !r.builtin);
  if (onlyCustom.length === 0) {
    return {
      ok: false,
      error: "書き出す独自レシピが 0 件です。先にレシピを保存してください。",
    };
  }
  const favSet = new Set(favoriteIds);
  const pack: KaraokeJsonPack = {
    format: KARAOKE_PACK_FORMAT,
    version: 1,
    exportedAt,
    recipes: onlyCustom.map((r) => ({
      name: stripKaraokeControlChars(r.name),
      memo: stripKaraokeControlChars(r.memo),
      category: stripKaraokeControlChars(r.category),
      karaokeMode: r.params.karaokeMode,
      activeHighlightColor: r.params.activeHighlightColor,
      activePillColor: r.params.activePillColor,
      passedColor: r.params.passedColor,
      activePillOpacity: r.params.activePillOpacity,
      unreachedOpacity: r.params.unreachedOpacity,
      activeScale: r.params.activeScale,
      favorite: favSet.has(r.id),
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

export function importKaraokeJsonPack(
  rawJson: string,
  existingCustom: readonly KaraokeCustomRecipe[],
  existingFavoriteIds: readonly string[],
  policy: KaraokeDuplicatePolicy,
): KaraokeImportResult {
  const fail = (error: string): KaraokeImportResult => ({
    ok: false,
    error,
    recipes: existingCustom,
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
    return fail("レシピパック形式の JSON オブジェクトではありません。");
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== KARAOKE_PACK_FORMAT || !Array.isArray(doc.recipes)) {
    return fail("対応していないレシピパック形式です。");
  }
  if (doc.recipes.length === 0) {
    return fail("取り込み対象のレシピが含まれていません（0 件）。");
  }

  const nextRecipes = [...existingCustom];
  const nextFavs = new Set(existingFavoriteIds);
  const usedLower = new Set(nextRecipes.map((r) => r.name.toLowerCase()));
  for (const b of BUILTIN_KARAOKE_RECIPES) usedLower.add(b.name.toLowerCase());

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let builtinProtectedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of doc.recipes) {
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
    const paramRes = sanitizeKaraokeStyleParams(rec.params ?? rec);
    sanitizedCount += paramRes.sanitizedCount;
    const isFav = rec.favorite === true;

    if (isBuiltinKaraokeName(nameRes.value)) {
      builtinProtectedCount += 1;
      skippedCount += 1;
      continue;
    }

    const idx = nextRecipes.findIndex((r) => r.name.toLowerCase() === nameRes.value.toLowerCase());
    if (idx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const target = nextRecipes[idx];
        nextRecipes[idx] = {
          ...target,
          memo: memoRes.value,
          category,
          params: paramRes.params,
        };
        if (isFav) nextFavs.add(target.id);
        overwrittenCount += 1;
        continue;
      }
      const renamed = makeRenamedName(nameRes.value, usedLower);
      const id = makeCustomRecipeId(nextRecipes);
      nextRecipes.unshift({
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

    const id = makeCustomRecipeId(nextRecipes);
    nextRecipes.unshift({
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
    return fail("有効なレシピ項目が見つかりませんでした。");
  }

  return {
    ok: true,
    recipes: nextRecipes,
    importedFavorites: [...nextFavs],
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    builtinProtectedCount,
    sanitizedCount,
  };
}

export function findKaraokeSensitiveLeaks(text: string): readonly string[] {
  const leaks: string[] = [];
  for (const pat of SENSITIVE_PATTERNS) {
    const m = text.match(pat);
    if (m) leaks.push(m[0]);
  }
  return leaks;
}
