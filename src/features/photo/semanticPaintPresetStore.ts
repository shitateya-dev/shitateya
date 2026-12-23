/**
 * Pure-TypeScript preset, clipboard, A/B comparison, and 3-format (MD/CSV/JSON)
 * color spec share store for the Semantic Paint (part-based swatch & gap-close
 * fill) panel.
 *
 * Zero React or DOM-rendering dependencies; all storage accesses are guarded
 * for SSR and corrupted-payload recovery. Exported outputs strip internal IDs
 * (`sem_*`, `colorId`, `recipe_*`, `custom-*`, `builtin-*`) and local paths.
 */

import {
  SEMANTIC_EXPAND_PX_DEFAULT,
  SEMANTIC_EXPAND_PX_MAX,
  SEMANTIC_EXPAND_PX_MIN,
  SEMANTIC_GAP_CLOSE_DEFAULT,
  SEMANTIC_GAP_CLOSE_MAX,
  SEMANTIC_GAP_CLOSE_MIN,
  type SemanticPaintProjectState,
} from "./semanticPaintEngine";

export const SEMANTIC_PAINT_PRESETS_STORAGE_KEY = "shitateya.semantic-paint-presets.v1";
export const SEMANTIC_PAINT_CLIPBOARD_STORAGE_KEY = "shitateya.semantic-paint-clipboard.v1";
export const SEMANTIC_PAINT_PACK_FORMAT = "shitateya.semantic-paint-pack";
export const SEMANTIC_PAINT_PACK_VERSION = 1;

export type SemanticPaintImportConflictPolicy = "skip" | "overwrite" | "rename";
export type SemanticPaintExportFormat = "markdown" | "csv" | "json";

export interface SemanticPaintRecipeSwatch {
  readonly group: string;
  readonly part: string;
  readonly hex: string;
}

export interface SemanticPaintRecipeParams {
  readonly gapClosePx: number;
  readonly expandPx: number;
  readonly preserveLineArt: boolean;
  readonly swatches: readonly SemanticPaintRecipeSwatch[];
}

export interface SemanticPaintRecipe {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly params: SemanticPaintRecipeParams;
  readonly isBuiltIn: boolean;
  readonly favorite: boolean;
  readonly updatedAt: number;
}

export interface SemanticPaintPresetStoreState {
  readonly customRecipes: readonly SemanticPaintRecipe[];
  readonly favoriteIds: readonly string[];
  readonly warning: string | null;
}

export interface SemanticPaintPackRecipeItem {
  readonly name: string;
  readonly memo: string;
  readonly gapClosePx: number;
  readonly expandPx: number;
  readonly preserveLineArt: boolean;
  readonly swatches: readonly SemanticPaintRecipeSwatch[];
  readonly favorite: boolean;
}

export interface SemanticPaintPackDocument {
  readonly format: typeof SEMANTIC_PAINT_PACK_FORMAT;
  readonly version: typeof SEMANTIC_PAINT_PACK_VERSION;
  readonly recipes: readonly SemanticPaintPackRecipeItem[];
}

export type SaveSemanticPaintRecipeResult =
  | {
      readonly ok: true;
      readonly state: SemanticPaintPresetStoreState;
      readonly recipe: SemanticPaintRecipe;
    }
  | { readonly ok: false; readonly error: string };

export type DeleteSemanticPaintRecipeResult =
  | { readonly ok: true; readonly state: SemanticPaintPresetStoreState }
  | { readonly ok: false; readonly error: string };

export type ExportSemanticPaintResult =
  | { readonly ok: true; readonly text: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export type ImportSemanticPaintPackResult =
  | {
      readonly ok: true;
      readonly state: SemanticPaintPresetStoreState;
      readonly addedCount: number;
      readonly overwrittenCount: number;
      readonly renamedCount: number;
      readonly skippedCount: number;
      readonly protectedCount: number;
      readonly sanitizedCount: number;
      readonly summary: string;
    }
  | { readonly ok: false; readonly error: string };

const MAX_LABEL_LENGTH = 40;
const MAX_MEMO_LENGTH = 120;
const MAX_TOKEN_LENGTH = 32;
const MAX_CUSTOM_RECIPES = 100;
const MAX_PACK_RECIPES = 100;
const MAX_SWATCHES_PER_RECIPE = 80;
const DEFAULT_FALLBACK_HEX = "#3B82F6";

const BUILTIN_SEED: readonly Omit<SemanticPaintRecipe, "favorite">[] = [
  {
    id: "builtin-daylight-standard",
    label: "昼・通常仕上げ",
    memo: "標準的な自然光カット向けの基本色指定",
    params: {
      gapClosePx: 3,
      expandPx: 1,
      preserveLineArt: true,
      swatches: [
        { group: "主人公", part: "服", hex: "#3B82F6" },
        { group: "主人公", part: "肌", hex: "#F6D5B8" },
        { group: "主人公", part: "髪", hex: "#2B3242" },
        { group: "別キャラ", part: "服", hex: "#64748B" },
        { group: "背景", part: "壁", hex: "#CBD5E1" },
      ],
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-sunset-backlight",
    label: "夕方・逆光仕上げ",
    memo: "赤み寄りの逆光シーン向けの色指定",
    params: {
      gapClosePx: 4,
      expandPx: 1,
      preserveLineArt: true,
      swatches: [
        { group: "主人公", part: "服", hex: "#6D5B7B" },
        { group: "主人公", part: "肌", hex: "#EBB696" },
        { group: "主人公", part: "髪", hex: "#4A2C2A" },
        { group: "別キャラ", part: "服", hex: "#8B6F61" },
        { group: "背景", part: "壁", hex: "#C89578" },
      ],
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-night-moonlight",
    label: "夜・月光仕上げ",
    memo: "低彩度ブルー寄りの夜景カット向け色指定",
    params: {
      gapClosePx: 3,
      expandPx: 1,
      preserveLineArt: true,
      swatches: [
        { group: "主人公", part: "服", hex: "#263B59" },
        { group: "主人公", part: "肌", hex: "#C8B8BE" },
        { group: "主人公", part: "髪", hex: "#1B2230" },
        { group: "別キャラ", part: "服", hex: "#334155" },
        { group: "背景", part: "壁", hex: "#3B4A62" },
      ],
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-flashback-sepia",
    label: "回想・セピア仕上げ",
    memo: "記憶・回想カット向けの穏やかなセピア配色",
    params: {
      gapClosePx: 4,
      expandPx: 2,
      preserveLineArt: true,
      swatches: [
        { group: "主人公", part: "服", hex: "#7A6A58" },
        { group: "主人公", part: "肌", hex: "#DFC8AF" },
        { group: "主人公", part: "髪", hex: "#473D34" },
        { group: "別キャラ", part: "服", hex: "#8B7D6B" },
        { group: "背景", part: "壁", hex: "#B9AA96" },
      ],
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
];

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

function sanitizeText(value: unknown, maxLength: number): { text: string; changed: boolean } {
  if (typeof value !== "string") return { text: "", changed: true };
  const stripped = stripControlChars(value).trim();
  const truncated = stripped.slice(0, maxLength);
  return { text: truncated, changed: truncated !== value.trim() };
}

function sanitizeHexColor(value: unknown): { hex: string; sanitized: boolean } {
  if (typeof value !== "string") return { hex: DEFAULT_FALLBACK_HEX, sanitized: true };
  const cleaned = stripControlChars(value).trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(cleaned)) {
    return { hex: cleaned, sanitized: cleaned !== value.trim().toUpperCase() };
  }
  if (/^[0-9A-F]{6}$/.test(cleaned)) {
    return { hex: `#${cleaned}`, sanitized: true };
  }
  if (/^#[0-9A-F]{3}$/.test(cleaned)) {
    const r = cleaned[1];
    const g = cleaned[2];
    const b = cleaned[3];
    return { hex: `#${r}${r}${g}${g}${b}${b}`, sanitized: true };
  }
  return { hex: DEFAULT_FALLBACK_HEX, sanitized: true };
}

function clampRounded(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; sanitized: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: fallback, sanitized: true };
  }
  const rounded = Math.round(value);
  if (rounded < min) return { value: min, sanitized: true };
  if (rounded > max) return { value: max, sanitized: true };
  return { value: rounded, sanitized: rounded !== value };
}

function swatchKey(group: string, part: string): string {
  return `${group}\u0000${part}`;
}

function sanitizeSwatches(raw: unknown): {
  swatches: SemanticPaintRecipeSwatch[];
  sanitized: boolean;
} {
  if (!Array.isArray(raw)) return { swatches: [], sanitized: raw !== undefined };
  const swatches: SemanticPaintRecipeSwatch[] = [];
  const seen = new Set<string>();
  let sanitized = raw.length > MAX_SWATCHES_PER_RECIPE;
  for (const entry of raw.slice(0, MAX_SWATCHES_PER_RECIPE)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      sanitized = true;
      continue;
    }
    const item = entry as Record<string, unknown>;
    const grp = sanitizeText(item.group, MAX_TOKEN_LENGTH);
    const prt = sanitizeText(item.part, MAX_TOKEN_LENGTH);
    if (!grp.text || !prt.text) {
      sanitized = true;
      continue;
    }
    const key = swatchKey(grp.text, prt.text);
    if (seen.has(key)) {
      sanitized = true;
      continue;
    }
    seen.add(key);
    const hex = sanitizeHexColor(item.hex);
    if (grp.changed || prt.changed || hex.sanitized) sanitized = true;
    swatches.push({ group: grp.text, part: prt.text, hex: hex.hex });
  }
  return { swatches, sanitized };
}

export function extractSemanticPaintParams(
  projectState: Pick<
    SemanticPaintProjectState,
    "gapClosePx" | "expandPx" | "preserveLineArt" | "palette"
  >,
): SemanticPaintRecipeParams {
  return {
    gapClosePx: Math.round(projectState.gapClosePx),
    expandPx: Math.round(projectState.expandPx),
    preserveLineArt: Boolean(projectState.preserveLineArt),
    swatches: projectState.palette.swatches.map((swatch) => ({
      group: swatch.group,
      part: swatch.part,
      hex: swatch.hex.toUpperCase(),
    })),
  };
}

export function sanitizeSemanticPaintParams(raw: unknown): {
  params: SemanticPaintRecipeParams;
  sanitized: boolean;
} {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const gap = clampRounded(
    rec.gapClosePx,
    SEMANTIC_GAP_CLOSE_MIN,
    SEMANTIC_GAP_CLOSE_MAX,
    SEMANTIC_GAP_CLOSE_DEFAULT,
  );
  const expand = clampRounded(
    rec.expandPx,
    SEMANTIC_EXPAND_PX_MIN,
    SEMANTIC_EXPAND_PX_MAX,
    SEMANTIC_EXPAND_PX_DEFAULT,
  );
  const preserveOk = typeof rec.preserveLineArt === "boolean";
  const swatches = sanitizeSwatches(rec.swatches);
  return {
    params: {
      gapClosePx: gap.value,
      expandPx: expand.value,
      preserveLineArt: preserveOk ? (rec.preserveLineArt as boolean) : true,
      swatches: swatches.swatches,
    },
    sanitized: gap.sanitized || expand.sanitized || !preserveOk || swatches.sanitized,
  };
}

export function countSemanticPaintDiffs(
  a: SemanticPaintRecipeParams | null | undefined,
  b: SemanticPaintRecipeParams | null | undefined,
): number {
  if (!a || !b) return 0;
  let diffs = 0;
  if (Math.round(a.gapClosePx) !== Math.round(b.gapClosePx)) diffs += 1;
  if (Math.round(a.expandPx) !== Math.round(b.expandPx)) diffs += 1;
  if (Boolean(a.preserveLineArt) !== Boolean(b.preserveLineArt)) diffs += 1;
  const mapA = new Map(a.swatches.map((s) => [swatchKey(s.group, s.part), s.hex.toUpperCase()]));
  const mapB = new Map(b.swatches.map((s) => [swatchKey(s.group, s.part), s.hex.toUpperCase()]));
  const keys = new Set([...mapA.keys(), ...mapB.keys()]);
  for (const key of keys) {
    if (mapA.get(key) !== mapB.get(key)) diffs += 1;
  }
  return diffs;
}

export function formatSemanticPaintParamsSummary(params: SemanticPaintRecipeParams): string {
  const line = params.preserveLineArt ? "線保持ON" : "線保持OFF";
  return `隙間${params.gapClosePx}px / 拡張${params.expandPx}px / ${line} / ${params.swatches.length}色`;
}

export function createEmptySemanticPaintPresetStore(): SemanticPaintPresetStoreState {
  return { customRecipes: [], favoriteIds: [], warning: null };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function listAllSemanticPaintRecipes(
  store: SemanticPaintPresetStoreState,
): readonly SemanticPaintRecipe[] {
  const favSet = new Set(store.favoriteIds);
  const builtIns: SemanticPaintRecipe[] = BUILTIN_SEED.map((item) => ({
    ...item,
    favorite: favSet.has(item.id),
  }));
  const customs: SemanticPaintRecipe[] = store.customRecipes.map((item) => ({
    ...item,
    favorite: favSet.has(item.id) || item.favorite,
  }));
  return sortSemanticPaintRecipes([...builtIns, ...customs]);
}

export function sortSemanticPaintRecipes(
  recipes: readonly SemanticPaintRecipe[],
): readonly SemanticPaintRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    if (!a.isBuiltIn && !b.isBuiltIn && a.updatedAt !== b.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.label.localeCompare(b.label, "ja");
  });
}

export function filterSemanticPaintRecipes(
  recipes: readonly SemanticPaintRecipe[],
  query: string,
): readonly SemanticPaintRecipe[] {
  const needle = stripControlChars(query).trim().toLowerCase();
  if (!needle) return recipes;
  return recipes.filter((recipe) => {
    const swatchesText = recipe.params.swatches
      .map((s) => `${s.group} ${s.part} ${s.hex}`)
      .join(" ");
    const haystack = `${recipe.label} ${recipe.memo} ${swatchesText}`.toLowerCase();
    return haystack.includes(needle);
  });
}

function generateCustomRecipeId(existing: readonly SemanticPaintRecipe[]): string {
  const used = new Set(existing.map((r) => r.id));
  const base = Date.now().toString(36);
  let seq = 1;
  while (used.has(`custom-${base}-${seq}`)) {
    seq += 1;
  }
  return `custom-${base}-${seq}`;
}

function persistPresetStore(store: SemanticPaintPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(
      SEMANTIC_PAINT_PRESETS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        customRecipes: store.customRecipes,
        favoriteIds: store.favoriteIds,
      }),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadSemanticPaintPresetStore(): SemanticPaintPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptySemanticPaintPresetStore();
  let raw: string | null = null;
  try {
    raw = storage.getItem(SEMANTIC_PAINT_PRESETS_STORAGE_KEY);
  } catch {
    return createEmptySemanticPaintPresetStore();
  }
  if (!raw) return createEmptySemanticPaintPresetStore();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        customRecipes: [],
        favoriteIds: [],
        warning: "保存済みレシピの形式が破損していたため、既定パレットのみで復旧しました。",
      };
    }
    const rec = parsed as Record<string, unknown>;
    if (!Array.isArray(rec.customRecipes)) {
      return {
        customRecipes: [],
        favoriteIds: [],
        warning: "保存済みレシピ一覧を読み込めなかったため、既定パレットのみで復旧しました。",
      };
    }
    const builtInNames = new Set(BUILTIN_SEED.map((b) => b.label));
    const customRecipes: SemanticPaintRecipe[] = [];
    let droppedCount = 0;
    for (const entry of rec.customRecipes) {
      if (!entry || typeof entry !== "object") {
        droppedCount += 1;
        continue;
      }
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : null;
      const { text: label } = sanitizeText(item.label, MAX_LABEL_LENGTH);
      if (!id || !label || builtInNames.has(label)) {
        droppedCount += 1;
        continue;
      }
      const { text: memo } = sanitizeText(
        typeof item.memo === "string" ? item.memo : "",
        MAX_MEMO_LENGTH,
      );
      const { params } = sanitizeSemanticPaintParams(item.params);
      const updatedAt =
        typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
      customRecipes.push({
        id,
        label,
        memo,
        params,
        isBuiltIn: false,
        favorite: Boolean(item.favorite),
        updatedAt,
      });
      if (customRecipes.length >= MAX_CUSTOM_RECIPES) break;
    }
    const favoriteIds = Array.isArray(rec.favoriteIds)
      ? rec.favoriteIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    return {
      customRecipes,
      favoriteIds,
      warning:
        droppedCount > 0 ? `不正なレシピ項目 ${droppedCount}件 をスキップして復旧しました。` : null,
    };
  } catch {
    return {
      customRecipes: [],
      favoriteIds: [],
      warning: "保存済みレシピが破損していたため、既定パレットのみで復旧しました。",
    };
  }
}

export function saveCustomSemanticPaintRecipe(
  store: SemanticPaintPresetStoreState,
  input: { label: string; memo?: string; params: SemanticPaintRecipeParams },
  now = Date.now(),
): SaveSemanticPaintRecipeResult {
  const { text: label } = sanitizeText(input.label, MAX_LABEL_LENGTH);
  if (!label) {
    return { ok: false, error: "レシピ名を入力してください。" };
  }
  if (BUILTIN_SEED.some((item) => item.label === label)) {
    return { ok: false, error: "既定パレットと同名は使用できません。別の名前を入力してください。" };
  }
  if (store.customRecipes.length >= MAX_CUSTOM_RECIPES) {
    return { ok: false, error: `独自レシピは最大 ${MAX_CUSTOM_RECIPES}件 まで保存できます。` };
  }
  const { text: memo } = sanitizeText(input.memo ?? "", MAX_MEMO_LENGTH);
  const { params } = sanitizeSemanticPaintParams(input.params);
  const recipe: SemanticPaintRecipe = {
    id: generateCustomRecipeId(store.customRecipes),
    label,
    memo,
    params,
    isBuiltIn: false,
    favorite: false,
    updatedAt: now,
  };
  const nextState: SemanticPaintPresetStoreState = {
    customRecipes: [recipe, ...store.customRecipes],
    favoriteIds: store.favoriteIds,
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState, recipe };
}

export function toggleSemanticPaintRecipeFavorite(
  store: SemanticPaintPresetStoreState,
  recipeId: string,
): SemanticPaintPresetStoreState {
  const favSet = new Set(store.favoriteIds);
  const existsCustom = store.customRecipes.find((item) => item.id === recipeId);
  const existsBuiltIn = BUILTIN_SEED.some((item) => item.id === recipeId);
  if (!existsCustom && !existsBuiltIn) return store;

  const isCurrentlyFav = favSet.has(recipeId) || Boolean(existsCustom?.favorite);
  if (isCurrentlyFav) {
    favSet.delete(recipeId);
  } else {
    favSet.add(recipeId);
  }
  const nextCustom = existsCustom
    ? store.customRecipes.map((item) =>
        item.id === recipeId ? { ...item, favorite: !isCurrentlyFav } : item,
      )
    : store.customRecipes;
  const nextState: SemanticPaintPresetStoreState = {
    customRecipes: nextCustom,
    favoriteIds: Array.from(favSet),
    warning: null,
  };
  persistPresetStore(nextState);
  return nextState;
}

export function deleteCustomSemanticPaintRecipe(
  store: SemanticPaintPresetStoreState,
  recipeId: string,
): DeleteSemanticPaintRecipeResult {
  if (BUILTIN_SEED.some((item) => item.id === recipeId)) {
    return { ok: false, error: "既定の色指定パレットは削除できません。" };
  }
  const exists = store.customRecipes.some((item) => item.id === recipeId);
  if (!exists) {
    return { ok: false, error: "対象の独自レシピが見つかりません。" };
  }
  const nextState: SemanticPaintPresetStoreState = {
    customRecipes: store.customRecipes.filter((item) => item.id !== recipeId),
    favoriteIds: store.favoriteIds.filter((id) => id !== recipeId),
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState };
}

export function saveSemanticPaintClipboard(
  params: SemanticPaintRecipeParams,
): SemanticPaintRecipeParams {
  const { params: safe } = sanitizeSemanticPaintParams(params);
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(SEMANTIC_PAINT_CLIPBOARD_STORAGE_KEY, JSON.stringify(safe));
    } catch {
      // Ignore storage errors.
    }
  }
  return safe;
}

export function loadSemanticPaintClipboard(): SemanticPaintRecipeParams | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SEMANTIC_PAINT_CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return sanitizeSemanticPaintParams(parsed).params;
  } catch {
    return null;
  }
}

function escapeCsvCell(value: string): string {
  const cleaned = stripControlChars(value);
  const guarded = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  if (guarded.includes('"') || guarded.includes(",") || guarded.includes("\n")) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function exportSemanticPaintMarkdown(
  params: SemanticPaintRecipeParams,
): ExportSemanticPaintResult {
  if (params.swatches.length === 0) {
    return { ok: false, error: "書き出す色見本がありません。" };
  }
  const lines = [
    "# 部位別色指定表",
    "",
    `- 線の隙間閉じ: ${params.gapClosePx}px`,
    `- 縁の隙間拡張: ${params.expandPx}px`,
    `- 線画保持: ${params.preserveLineArt ? "有効" : "無効"}`,
    "",
    "| 対象 | 部位 | 色コード |",
    "| --- | --- | --- |",
    ...params.swatches.map((s) => `| ${s.group} | ${s.part} | ${s.hex.toUpperCase()} |`),
  ];
  return { ok: true, text: lines.join("\n"), count: params.swatches.length };
}

export function exportSemanticPaintCsv(
  params: SemanticPaintRecipeParams,
): ExportSemanticPaintResult {
  if (params.swatches.length === 0) {
    return { ok: false, error: "書き出す色見本がありません。" };
  }
  const header = ["対象", "部位", "色コード", "隙間閉じpx", "隙間拡張px", "線画保持"].join(",");
  const rows = params.swatches.map((s) =>
    [
      escapeCsvCell(s.group),
      escapeCsvCell(s.part),
      escapeCsvCell(s.hex.toUpperCase()),
      String(params.gapClosePx),
      String(params.expandPx),
      params.preserveLineArt ? "有効" : "無効",
    ].join(","),
  );
  return { ok: true, text: `\uFEFF${[header, ...rows].join("\n")}`, count: params.swatches.length };
}

export function exportSemanticPaintPackJson(
  customRecipes: readonly SemanticPaintRecipe[],
): ExportSemanticPaintResult {
  if (customRecipes.length === 0) {
    return { ok: false, error: "書き出す独自レシピがありません。先にレシピを保存してください。" };
  }
  const doc: SemanticPaintPackDocument = {
    format: SEMANTIC_PAINT_PACK_FORMAT,
    version: SEMANTIC_PAINT_PACK_VERSION,
    recipes: customRecipes.map((recipe) => ({
      name: sanitizeText(recipe.label, MAX_LABEL_LENGTH).text,
      memo: sanitizeText(recipe.memo, MAX_MEMO_LENGTH).text,
      gapClosePx: Math.round(recipe.params.gapClosePx),
      expandPx: Math.round(recipe.params.expandPx),
      preserveLineArt: Boolean(recipe.params.preserveLineArt),
      swatches: recipe.params.swatches.map((s) => ({
        group: sanitizeText(s.group, MAX_TOKEN_LENGTH).text,
        part: sanitizeText(s.part, MAX_TOKEN_LENGTH).text,
        hex: sanitizeHexColor(s.hex).hex,
      })),
      favorite: Boolean(recipe.favorite),
    })),
  };
  return { ok: true, text: JSON.stringify(doc, null, 2), count: doc.recipes.length };
}

function buildUniqueRecipeName(baseName: string, usedNames: Set<string>): string {
  let seq = 2;
  let candidate = `${baseName} (${seq})`.slice(0, MAX_LABEL_LENGTH);
  while (usedNames.has(candidate)) {
    seq += 1;
    const suffix = ` (${seq})`;
    candidate = `${baseName.slice(0, Math.max(1, MAX_LABEL_LENGTH - suffix.length))}${suffix}`;
  }
  return candidate;
}

export function importSemanticPaintPackJson(
  store: SemanticPaintPresetStoreState,
  jsonText: string,
  policy: SemanticPaintImportConflictPolicy,
  now = Date.now(),
): ImportSemanticPaintPackResult {
  if (!jsonText.trim()) {
    return { ok: false, error: "取り込む設定データを入力または選択してください。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "設定データの形式が正しくありません（JSON 構文エラー）。" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "設定データの構造が不正です。" };
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== SEMANTIC_PAINT_PACK_FORMAT || doc.version !== SEMANTIC_PAINT_PACK_VERSION) {
    return { ok: false, error: "対応していない設定データ形式またはバージョンです。" };
  }
  if (!Array.isArray(doc.recipes)) {
    return { ok: false, error: "設定データ内にレシピ一覧が見つかりません。" };
  }

  const builtInNames = new Set(BUILTIN_SEED.map((item) => item.label));
  let nextCustom = [...store.customRecipes];
  const favSet = new Set(store.favoriteIds);
  const usedNames = new Set<string>([...builtInNames, ...nextCustom.map((item) => item.label)]);

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let protectedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of doc.recipes.slice(0, MAX_PACK_RECIPES)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const nameResult = sanitizeText(item.name, MAX_LABEL_LENGTH);
    if (!nameResult.text) {
      skippedCount += 1;
      continue;
    }
    const memoResult = sanitizeText(
      typeof item.memo === "string" ? item.memo : "",
      MAX_MEMO_LENGTH,
    );
    const paramResult = sanitizeSemanticPaintParams(item);
    if (nameResult.changed || memoResult.changed || paramResult.sanitized) {
      sanitizedCount += 1;
    }
    const favorite = Boolean(item.favorite);

    if (builtInNames.has(nameResult.text)) {
      if (policy === "rename") {
        if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
          skippedCount += 1;
          continue;
        }
        const renamed = buildUniqueRecipeName(nameResult.text, usedNames);
        const recipe: SemanticPaintRecipe = {
          id: generateCustomRecipeId(nextCustom),
          label: renamed,
          memo: memoResult.text,
          params: paramResult.params,
          isBuiltIn: false,
          favorite,
          updatedAt: now,
        };
        nextCustom = [recipe, ...nextCustom];
        usedNames.add(renamed);
        if (favorite) favSet.add(recipe.id);
        renamedCount += 1;
      } else {
        protectedCount += 1;
      }
      continue;
    }

    const existingIdx = nextCustom.findIndex((entry) => entry.label === nameResult.text);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextCustom[existingIdx];
        nextCustom[existingIdx] = {
          ...existing,
          memo: memoResult.text,
          params: paramResult.params,
          favorite,
          updatedAt: now,
        };
        if (favorite) favSet.add(existing.id);
        else favSet.delete(existing.id);
        overwrittenCount += 1;
        continue;
      }
      if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniqueRecipeName(nameResult.text, usedNames);
      const recipe: SemanticPaintRecipe = {
        id: generateCustomRecipeId(nextCustom),
        label: renamed,
        memo: memoResult.text,
        params: paramResult.params,
        isBuiltIn: false,
        favorite,
        updatedAt: now,
      };
      nextCustom = [recipe, ...nextCustom];
      usedNames.add(renamed);
      if (favorite) favSet.add(recipe.id);
      renamedCount += 1;
      continue;
    }

    if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
      skippedCount += 1;
      continue;
    }
    const recipe: SemanticPaintRecipe = {
      id: generateCustomRecipeId(nextCustom),
      label: nameResult.text,
      memo: memoResult.text,
      params: paramResult.params,
      isBuiltIn: false,
      favorite,
      updatedAt: now,
    };
    nextCustom = [recipe, ...nextCustom];
    usedNames.add(nameResult.text);
    if (favorite) favSet.add(recipe.id);
    addedCount += 1;
  }

  const totalApplied = addedCount + overwrittenCount + renamedCount;
  if (totalApplied === 0 && skippedCount === 0 && protectedCount === 0) {
    return { ok: false, error: "取り込める有効なレシピが見つかりませんでした。" };
  }

  const nextState: SemanticPaintPresetStoreState = {
    customRecipes: nextCustom,
    favoriteIds: Array.from(favSet),
    warning: null,
  };
  persistPresetStore(nextState);

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名保存 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (protectedCount > 0) parts.push(`既定保護 ${protectedCount}件`);
  if (sanitizedCount > 0) parts.push(`安全補正 ${sanitizedCount}件`);

  return {
    ok: true,
    state: nextState,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    protectedCount,
    sanitizedCount,
    summary: parts.length > 0 ? `取り込み完了: ${parts.join(" / ")}` : "変更はありませんでした。",
  };
}

export function detectSemanticPaintSensitiveLeak(text: string): readonly string[] {
  const leaks: string[] = [];
  if (/sem_|recipe_|custom-|builtin-/i.test(text)) leaks.push("internal-id");
  if (/"colorId"\s*:|"id"\s*:/i.test(text)) leaks.push("id-field");
  if (/\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\//i.test(text)) leaks.push("local-path");
  return leaks;
}
