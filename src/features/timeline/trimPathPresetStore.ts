import type {
  TrimPathAnchorSpec,
  TrimPathEasingPreset,
  TrimPathLineCap,
  TrimPathLineJoin,
  TrimPathMarkerKind,
  TrimPathOverlaySpec,
} from "./trimPathMath";

export const TRIM_PATH_RECIPES_STORAGE_KEY = "shitateya.trimPathRecipes.v1";
export const TRIM_PATH_FAVORITES_STORAGE_KEY = "shitateya.trimPathFavoriteIds.v1";
export const TRIM_PATH_PACK_FORMAT = "shitateya-trim-path-recipes";
export const TRIM_PATH_PACK_VERSION = 1;
export const MAX_TRIM_PATH_HISTORY = 50;
export const MAX_TRIM_PATH_ANCHORS = 64;

/** 追加ボタンが付ける既定名。自作レシピ名が衝突すると区別できなくなるため予約する。 */
export const TRIM_PATH_RESERVED_NAMES: readonly string[] = [
  "L字ルート",
  "曲線ルート",
  "道順ルート",
  "注釈ライン",
];

const EASINGS: readonly TrimPathEasingPreset[] = [
  "linear",
  "ease_in",
  "ease_out",
  "ease_in_out",
  "hold",
];
const LINE_CAPS: readonly TrimPathLineCap[] = ["round", "butt", "square"];
const LINE_JOINS: readonly TrimPathLineJoin[] = ["round", "miter", "bevel"];
const MARKER_KINDS: readonly TrimPathMarkerKind[] = ["none", "arrow", "pin", "circle", "image"];

const DEFAULT_STROKE_COLOR = "#38bdf8";
const DEFAULT_MARKER_COLOR = "#f97316";

export interface TrimPathMarkerSettings {
  kind: TrimPathMarkerKind;
  sizePx: number;
  colorHex: string;
  borderColorHex: string | null;
  imagePath: string | null;
  orientToPath: boolean;
  rotationOffsetDeg: number;
  visibleAtStart: boolean;
}

/** 名前・表示切替・開始時刻・内部識別子を含まない、経路演出の設定一式。 */
export interface TrimPathRecipeSettings {
  durationMs: number;
  drawDurationMs: number | null;
  trimStartPct: number;
  trimEndPct: number;
  easing: TrimPathEasingPreset;
  anchors: TrimPathAnchorSpec[];
  closed: boolean;
  strokeColorHex: string;
  strokeWidthPx: number;
  lineCap: TrimPathLineCap;
  lineJoin: TrimPathLineJoin;
  opacity: number;
  dashed: boolean;
  dashLengthPx: number;
  dashGapPx: number;
  marker: TrimPathMarkerSettings;
}

export interface TrimPathRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly settings: TrimPathRecipeSettings;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TrimPathRecipeState {
  readonly recipes: readonly TrimPathRecipe[];
  readonly favoriteIds: readonly string[];
}

export type TrimPathDuplicateMode = "skip" | "rename" | "overwrite";

export type SaveTrimPathRecipeResult =
  | { readonly ok: true; readonly state: TrimPathRecipeState; readonly recipe: TrimPathRecipe }
  | { readonly ok: false; readonly error: string };

export type ExportTrimPathPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export interface ImportTrimPathPackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly state: TrimPathRecipeState;
}

export interface TrimPathHistorySnapshot {
  readonly trimPaths: readonly TrimPathOverlaySpec[];
  readonly selectedId: string | null;
}

export interface TrimPathHistoryState {
  readonly past: readonly TrimPathHistorySnapshot[];
  readonly future: readonly TrimPathHistorySnapshot[];
  readonly lastKey: string | null;
}

let nextRecipeSeq = 1;
let sharedClipboard: TrimPathRecipeSettings | null = null;
const clipboardListeners = new Set<() => void>();

function generateRecipeId(): string {
  const seq = nextRecipeSeq;
  nextRecipeSeq += 1;
  return `tpr_${Date.now().toString(36)}_${seq}`;
}

export function normalizeTrimPathRecipeNameKey(name: string): string {
  return name.trim().toLocaleLowerCase("ja");
}

function cleanText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  let out = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    out += ch;
  }
  return out.trim().slice(0, maxLength);
}

function isReservedName(name: string): boolean {
  const key = normalizeTrimPathRecipeNameKey(name);
  return TRIM_PATH_RESERVED_NAMES.some(
    (reserved) => normalizeTrimPathRecipeNameKey(reserved) === key,
  );
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function readFinite(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

function readEnum<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback;
}

function readBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

function readColor(raw: unknown, fallback: string): string {
  if (typeof raw === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw.trim())) {
    return raw.trim().toLowerCase();
  }
  return fallback;
}

function readOptionalColor(raw: unknown): string | null {
  if (typeof raw === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw.trim())) {
    return raw.trim().toLowerCase();
  }
  return null;
}

function readOptionalHandle(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return clamp(raw, -0.5, 1.5);
}

function sanitizeAnchor(raw: unknown): TrimPathAnchorSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  return {
    x: clamp(readFinite(obj.x, 0), 0, 1),
    y: clamp(readFinite(obj.y, 0), 0, 1),
    handleInX: readOptionalHandle(obj.handleInX),
    handleInY: readOptionalHandle(obj.handleInY),
    handleOutX: readOptionalHandle(obj.handleOutX),
    handleOutY: readOptionalHandle(obj.handleOutY),
  };
}

/** 未知の入力から設定一式を安全に復元する。頂点が 2 点に満たなければ null。 */
export function sanitizeTrimPathSettings(raw: unknown): TrimPathRecipeSettings | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.anchors)) return null;
  const anchors = obj.anchors
    .map(sanitizeAnchor)
    .filter((a): a is TrimPathAnchorSpec => a !== null)
    .slice(0, MAX_TRIM_PATH_ANCHORS);
  if (anchors.length < 2) return null;

  const durationMs = Math.round(clamp(readFinite(obj.durationMs, 2600), 100, 600000));
  const drawDurationMs =
    typeof obj.drawDurationMs === "number" && Number.isFinite(obj.drawDurationMs)
      ? Math.round(clamp(obj.drawDurationMs, 50, durationMs))
      : null;
  const trimStartPct = roundTo(clamp(readFinite(obj.trimStartPct, 0), 0, 1), 4);
  const trimEndPct = roundTo(clamp(readFinite(obj.trimEndPct, 1), trimStartPct, 1), 4);

  const markerRaw =
    obj.marker && typeof obj.marker === "object" && !Array.isArray(obj.marker)
      ? (obj.marker as Record<string, unknown>)
      : {};
  const imagePath = cleanText(markerRaw.imagePath, 260) || null;
  let kind = readEnum(markerRaw.kind, MARKER_KINDS, "arrow");
  if (kind === "image" && !imagePath) kind = "none";

  return {
    durationMs,
    drawDurationMs,
    trimStartPct,
    trimEndPct,
    easing: readEnum(obj.easing, EASINGS, "ease_in_out"),
    anchors,
    closed: readBool(obj.closed, false),
    strokeColorHex: readColor(obj.strokeColorHex, DEFAULT_STROKE_COLOR),
    strokeWidthPx: roundTo(clamp(readFinite(obj.strokeWidthPx, 8), 1, 200), 2),
    lineCap: readEnum(obj.lineCap, LINE_CAPS, "round"),
    lineJoin: readEnum(obj.lineJoin, LINE_JOINS, "round"),
    opacity: roundTo(clamp(readFinite(obj.opacity, 1), 0, 1), 3),
    dashed: readBool(obj.dashed, false),
    dashLengthPx: roundTo(clamp(readFinite(obj.dashLengthPx, 18), 2, 200), 2),
    dashGapPx: roundTo(clamp(readFinite(obj.dashGapPx, 12), 2, 200), 2),
    marker: {
      kind,
      sizePx: roundTo(clamp(readFinite(markerRaw.sizePx, 28), 4, 512), 2),
      colorHex: readColor(markerRaw.colorHex, DEFAULT_MARKER_COLOR),
      borderColorHex: readOptionalColor(markerRaw.borderColorHex),
      imagePath,
      orientToPath: readBool(markerRaw.orientToPath, true),
      rotationOffsetDeg: roundTo(clamp(readFinite(markerRaw.rotationOffsetDeg, 0), -360, 360), 2),
      visibleAtStart: readBool(markerRaw.visibleAtStart, true),
    },
  };
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  const rounded = Math.round((Number.isFinite(value) ? value : 0) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function cloneSettings(settings: TrimPathRecipeSettings): TrimPathRecipeSettings {
  return {
    ...settings,
    anchors: settings.anchors.map((a) => ({ ...a })),
    marker: { ...settings.marker },
  };
}

/** 経路から設定一式を取り出す（ディープコピー・範囲補正済み）。 */
export function extractTrimPathSettings(spec: TrimPathOverlaySpec): TrimPathRecipeSettings {
  const sanitized = sanitizeTrimPathSettings(spec);
  if (sanitized) return sanitized;
  // 頂点が 2 点未満の壊れた経路は、最小限の 2 点へ補って取り出す。
  const first = spec.anchors[0] ?? { x: 0.2, y: 0.5 };
  return (
    sanitizeTrimPathSettings({
      ...spec,
      anchors: [first, { x: Math.min(1, first.x + 0.4), y: first.y }],
    }) ?? {
      durationMs: 2600,
      drawDurationMs: null,
      trimStartPct: 0,
      trimEndPct: 1,
      easing: "ease_in_out",
      anchors: [
        { x: 0.2, y: 0.5 },
        { x: 0.6, y: 0.5 },
      ],
      closed: false,
      strokeColorHex: DEFAULT_STROKE_COLOR,
      strokeWidthPx: 8,
      lineCap: "round",
      lineJoin: "round",
      opacity: 1,
      dashed: false,
      dashLengthPx: 18,
      dashGapPx: 12,
      marker: {
        kind: "arrow",
        sizePx: 28,
        colorHex: DEFAULT_MARKER_COLOR,
        borderColorHex: null,
        imagePath: null,
        orientToPath: true,
        rotationOffsetDeg: 0,
        visibleAtStart: true,
      },
    }
  );
}

/** 経路の名前・表示切替・開始時刻・識別子を保ったまま、設定一式だけを置き換える。 */
export function applyTrimPathSettings(
  spec: TrimPathOverlaySpec,
  settings: TrimPathRecipeSettings,
): TrimPathOverlaySpec {
  const clean = cloneSettings(settings);
  const samePath = (spec.marker.imagePath ?? null) === clean.marker.imagePath;
  return {
    ...spec,
    durationMs: clean.durationMs,
    drawDurationMs: clean.drawDurationMs,
    trimStartPct: clean.trimStartPct,
    trimEndPct: clean.trimEndPct,
    easing: clean.easing,
    anchors: clean.anchors,
    closed: clean.closed,
    strokeColorHex: clean.strokeColorHex,
    strokeWidthPx: clean.strokeWidthPx,
    lineCap: clean.lineCap,
    lineJoin: clean.lineJoin,
    opacity: clean.opacity,
    dashed: clean.dashed,
    dashLengthPx: clean.dashLengthPx,
    dashGapPx: clean.dashGapPx,
    marker: {
      ...clean.marker,
      imagePreviewUrl: samePath ? (spec.marker.imagePreviewUrl ?? null) : null,
    },
  };
}

export function cloneTrimPathSpec(spec: TrimPathOverlaySpec): TrimPathOverlaySpec {
  return {
    ...spec,
    anchors: spec.anchors.map((a) => ({ ...a })),
    marker: { ...spec.marker },
  };
}

function specSignatureObject(spec: TrimPathOverlaySpec): unknown {
  return {
    id: spec.id,
    name: spec.name,
    enabled: spec.enabled,
    startMs: Math.max(0, Math.round(spec.startMs)),
    durationMs: Math.max(100, Math.round(spec.durationMs)),
    drawDurationMs: spec.drawDurationMs != null ? Math.round(spec.drawDurationMs) : null,
    trimStartPct: spec.trimStartPct ?? 0,
    trimEndPct: spec.trimEndPct ?? 1,
    easing: spec.easing,
    anchors: spec.anchors.map((a) => ({
      x: a.x ?? 0,
      y: a.y ?? 0,
      handleInX: a.handleInX ?? null,
      handleInY: a.handleInY ?? null,
      handleOutX: a.handleOutX ?? null,
      handleOutY: a.handleOutY ?? null,
    })),
    closed: spec.closed,
    strokeColorHex: spec.strokeColorHex,
    strokeWidthPx: spec.strokeWidthPx ?? 8,
    lineCap: spec.lineCap,
    lineJoin: spec.lineJoin,
    opacity: spec.opacity ?? 1,
    dashed: spec.dashed,
    dashLengthPx: spec.dashLengthPx ?? 18,
    dashGapPx: spec.dashGapPx ?? 12,
    marker: {
      kind: spec.marker.kind,
      sizePx: spec.marker.sizePx ?? 28,
      colorHex: spec.marker.colorHex,
      borderColorHex: spec.marker.borderColorHex ?? null,
      imagePath: spec.marker.imagePath ?? null,
      orientToPath: spec.marker.orientToPath,
      rotationOffsetDeg: spec.marker.rotationOffsetDeg ?? 0,
      visibleAtStart: spec.marker.visibleAtStart,
    },
  };
}

/** 数値を 4 桁へ丸め、プレビュー専用の画像データを除いた比較用の文字列。 */
export function trimPathListSignature(list: readonly TrimPathOverlaySpec[]): string {
  return JSON.stringify(list.map(specSignatureObject), (_key, value) =>
    typeof value === "number" ? Math.round(value * 1e4) / 1e4 : value,
  );
}

export function areTrimPathSettingsEqual(
  a: TrimPathRecipeSettings,
  b: TrimPathRecipeSettings,
): boolean {
  return JSON.stringify(roundSettings(a)) === JSON.stringify(roundSettings(b));
}

function roundSettings(settings: TrimPathRecipeSettings): unknown {
  return JSON.parse(
    JSON.stringify(settings, (_key, value) =>
      typeof value === "number" ? Math.round(value * 1e4) / 1e4 : value,
    ),
  );
}

// ---------------------------------------------------------------------------
// 自作レシピ（永続化）
// ---------------------------------------------------------------------------

export function createEmptyTrimPathRecipeState(): TrimPathRecipeState {
  return { recipes: [], favoriteIds: [] };
}

export function countActiveTrimPathFavorites(state: TrimPathRecipeState): number {
  const valid = new Set(state.recipes.map((r) => r.id));
  const seen = new Set<string>();
  let count = 0;
  for (const id of state.favoriteIds) {
    if (valid.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

function cloneRecipe(recipe: TrimPathRecipe): TrimPathRecipe {
  return { ...recipe, settings: cloneSettings(recipe.settings) };
}

export function loadTrimPathRecipeState(storage?: Storage | null): TrimPathRecipeState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptyTrimPathRecipeState();
  try {
    const rawRecipes = target.getItem(TRIM_PATH_RECIPES_STORAGE_KEY);
    const parsedRecipes: unknown = rawRecipes ? JSON.parse(rawRecipes) : [];
    const recipes: TrimPathRecipe[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    const now = new Date().toISOString();

    if (Array.isArray(parsedRecipes)) {
      for (const item of parsedRecipes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = cleanText(rec.name, 64);
        if (!name) continue;
        const key = normalizeTrimPathRecipeNameKey(name);
        if (seenNames.has(key)) continue;
        const settings = sanitizeTrimPathSettings(rec.settings);
        if (!settings) continue;
        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !seenIds.has(rawId) ? rawId : generateRecipeId();
        seenIds.add(id);
        seenNames.add(key);
        recipes.push({
          id,
          name,
          memo: cleanText(rec.memo, 240),
          settings,
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawFavs = target.getItem(TRIM_PATH_FAVORITES_STORAGE_KEY);
    const parsedFavs: unknown = rawFavs ? JSON.parse(rawFavs) : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    if (Array.isArray(parsedFavs)) {
      for (const id of parsedFavs) {
        if (typeof id === "string" && seenIds.has(id) && !seenFavs.has(id)) {
          seenFavs.add(id);
          favoriteIds.push(id);
        }
      }
    }
    return { recipes, favoriteIds };
  } catch {
    return createEmptyTrimPathRecipeState();
  }
}

export function saveTrimPathRecipeState(
  state: TrimPathRecipeState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set(state.recipes.map((r) => r.id));
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(TRIM_PATH_RECIPES_STORAGE_KEY, JSON.stringify(state.recipes));
    target.setItem(TRIM_PATH_FAVORITES_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // 保存容量超過・プライベートモードの失敗は画面を止めずに無視する。
  }
}

export function saveTrimPathRecipe(
  state: TrimPathRecipeState,
  input: { name: string; memo?: string; spec: TrimPathOverlaySpec | null },
): SaveTrimPathRecipeResult {
  if (!input.spec) {
    return { ok: false, error: "保存する経路がありません。先に経路を追加してください" };
  }
  const name = cleanText(input.name, 64);
  if (!name) return { ok: false, error: "レシピ名を入力してください" };
  if (isReservedName(name)) {
    return { ok: false, error: `「${name}」は追加ボタンの既定名のため使えません` };
  }
  const key = normalizeTrimPathRecipeNameKey(name);
  if (state.recipes.some((r) => normalizeTrimPathRecipeNameKey(r.name) === key)) {
    return { ok: false, error: `同じ名前のレシピ「${name}」が既に存在します` };
  }
  const now = new Date().toISOString();
  const recipe: TrimPathRecipe = {
    id: generateRecipeId(),
    name,
    memo: cleanText(input.memo, 240),
    settings: extractTrimPathSettings(input.spec),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    recipe: cloneRecipe(recipe),
    state: { recipes: [recipe, ...state.recipes], favoriteIds: state.favoriteIds },
  };
}

export function deleteTrimPathRecipe(
  state: TrimPathRecipeState,
  recipeId: string,
): TrimPathRecipeState {
  const next = state.recipes.filter((r) => r.id !== recipeId);
  if (next.length === state.recipes.length) return state;
  return { recipes: next, favoriteIds: state.favoriteIds.filter((id) => id !== recipeId) };
}

export function toggleTrimPathFavorite(
  state: TrimPathRecipeState,
  recipeId: string,
): TrimPathRecipeState {
  if (!state.recipes.some((r) => r.id === recipeId)) return state;
  const exists = state.favoriteIds.includes(recipeId);
  return {
    recipes: state.recipes,
    favoriteIds: exists
      ? state.favoriteIds.filter((id) => id !== recipeId)
      : [...state.favoriteIds, recipeId],
  };
}

export function filterAndSortTrimPathRecipes(
  state: TrimPathRecipeState,
  query: string,
  favoritesOnly: boolean,
): TrimPathRecipe[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLocaleLowerCase("ja");
  return state.recipes
    .filter((r) => {
      if (favoritesOnly && !favSet.has(r.id)) return false;
      if (!q) return true;
      return (
        r.name.toLocaleLowerCase("ja").includes(q) || r.memo.toLocaleLowerCase("ja").includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      const af = favSet.has(a.id) ? 1 : 0;
      const bf = favSet.has(b.id) ? 1 : 0;
      if (af !== bf) return bf - af;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      return a.name.localeCompare(b.name, "ja");
    });
}

function generateUniqueRecipeName(baseName: string, takenKeys: ReadonlySet<string>): string {
  const clean = baseName.trim().slice(0, 56) || "レシピ";
  let suffix = 2;
  while (takenKeys.has(normalizeTrimPathRecipeNameKey(`${clean} (${suffix})`))) {
    suffix += 1;
  }
  return `${clean} (${suffix})`;
}

/** 経路の複製名。「○○ コピー」、重なれば「○○ コピー 2」と連番を付ける。 */
export function generateUniqueTrimPathName(
  baseName: string,
  existingNames: readonly string[],
): string {
  const taken = new Set(existingNames.map(normalizeTrimPathRecipeNameKey));
  const base = baseName.trim().slice(0, 48) || "経路";
  const first = `${base} コピー`;
  if (!taken.has(normalizeTrimPathRecipeNameKey(first))) return first;
  let suffix = 2;
  while (taken.has(normalizeTrimPathRecipeNameKey(`${first} ${suffix}`))) suffix += 1;
  return `${first} ${suffix}`;
}

// ---------------------------------------------------------------------------
// JSON パック（内部識別子は書き出さない）
// ---------------------------------------------------------------------------

export function exportTrimPathPackJson(
  recipes: readonly TrimPathRecipe[],
): ExportTrimPathPackResult {
  if (recipes.length === 0) {
    return { ok: false, error: "書き出す自作レシピがまだありません" };
  }
  const payload = {
    format: TRIM_PATH_PACK_FORMAT,
    version: TRIM_PATH_PACK_VERSION,
    recipes: recipes.map((r) => ({
      name: r.name,
      memo: r.memo,
      settings: cloneSettings(r.settings),
    })),
  };
  return { ok: true, count: recipes.length, json: JSON.stringify(payload, null, 2) };
}

export function importTrimPathPackJson(
  state: TrimPathRecipeState,
  rawJson: string,
  duplicateMode: TrimPathDuplicateMode,
): ImportTrimPathPackResult {
  const fail = (error: string): ImportTrimPathPackResult => ({
    ok: false,
    error,
    added: 0,
    overwritten: 0,
    skipped: 0,
    rejected: 0,
    state,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) return fail("取り込む JSON データを入力してください");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return fail("JSON の形式が正しくありません");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("レシピパックの構造が正しくありません");
  }
  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.recipes)) return fail("レシピ一覧が見つかりません");

  const nextRecipes = state.recipes.map(cloneRecipe);
  const idxByName = new Map<string, number>();
  const takenKeys = new Set<string>();
  nextRecipes.forEach((r, i) => {
    const k = normalizeTrimPathRecipeNameKey(r.name);
    idxByName.set(k, i);
    takenKeys.add(k);
  });

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let rejected = 0;
  const now = new Date().toISOString();

  for (const item of root.recipes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      rejected += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawName = cleanText(rec.name, 64);
    const settings = sanitizeTrimPathSettings(rec.settings);
    if (!rawName || !settings || isReservedName(rawName)) {
      rejected += 1;
      continue;
    }
    const memo = cleanText(rec.memo, 240);
    const key = normalizeTrimPathRecipeNameKey(rawName);
    const existingIdx = idxByName.get(key);

    if (existingIdx !== undefined) {
      if (duplicateMode === "skip") {
        skipped += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        // 既存の識別子を保ち、お気に入り状態を維持する。
        nextRecipes[existingIdx] = { ...nextRecipes[existingIdx], memo, settings, updatedAt: now };
        overwritten += 1;
        continue;
      }
      const uniqueName = generateUniqueRecipeName(rawName, takenKeys);
      const uniqueKey = normalizeTrimPathRecipeNameKey(uniqueName);
      idxByName.set(uniqueKey, nextRecipes.length);
      takenKeys.add(uniqueKey);
      nextRecipes.push({
        id: generateRecipeId(),
        name: uniqueName,
        memo,
        settings,
        createdAt: now,
        updatedAt: now,
      });
      added += 1;
      continue;
    }

    idxByName.set(key, nextRecipes.length);
    takenKeys.add(key);
    nextRecipes.push({
      id: generateRecipeId(),
      name: rawName,
      memo,
      settings,
      createdAt: now,
      updatedAt: now,
    });
    added += 1;
  }

  return {
    ok: true,
    added,
    overwritten,
    skipped,
    rejected,
    state: { recipes: nextRecipes, favoriteIds: state.favoriteIds },
  };
}

// ---------------------------------------------------------------------------
// 設定一式の共有クリップボード
// ---------------------------------------------------------------------------

function notifyClipboardListeners(): void {
  for (const listener of clipboardListeners) listener();
}

export function copyTrimPathSettingsToClipboard(settings: TrimPathRecipeSettings): void {
  const clean = sanitizeTrimPathSettings(settings);
  if (!clean) return;
  sharedClipboard = clean;
  notifyClipboardListeners();
}

export function getTrimPathClipboard(): TrimPathRecipeSettings | null {
  return sharedClipboard ? cloneSettings(sharedClipboard) : null;
}

export function hasTrimPathClipboard(): boolean {
  return sharedClipboard !== null;
}

export function subscribeTrimPathClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

export function clearTrimPathClipboard(): void {
  sharedClipboard = null;
  notifyClipboardListeners();
}

// ---------------------------------------------------------------------------
// 経路編集専用の Undo / Redo 履歴
// ---------------------------------------------------------------------------

export function createTrimPathHistory(): TrimPathHistoryState {
  return { past: [], future: [], lastKey: null };
}

function cloneHistorySnapshot(snapshot: TrimPathHistorySnapshot): TrimPathHistorySnapshot {
  return { trimPaths: snapshot.trimPaths.map(cloneTrimPathSpec), selectedId: snapshot.selectedId };
}

/**
 * 編集前後を履歴へ積む。内容が同じなら何もしない。
 * 同じ coalesceKey が連続した場合は最初の編集前の状態だけを保ち、1 つの取り消し単位にまとめる。
 */
export function recordTrimPathHistory(
  history: TrimPathHistoryState,
  prev: TrimPathHistorySnapshot,
  next: TrimPathHistorySnapshot,
  coalesceKey: string | null = null,
  maxEntries: number = MAX_TRIM_PATH_HISTORY,
): TrimPathHistoryState {
  if (trimPathListSignature(prev.trimPaths) === trimPathListSignature(next.trimPaths)) {
    return history;
  }
  if (coalesceKey && history.lastKey === coalesceKey && history.past.length > 0) {
    return { past: history.past, future: [], lastKey: coalesceKey };
  }
  const nextPast = [...history.past, cloneHistorySnapshot(prev)];
  if (nextPast.length > maxEntries) nextPast.splice(0, nextPast.length - maxEntries);
  return { past: nextPast, future: [], lastKey: coalesceKey };
}

export function undoTrimPathHistory(
  history: TrimPathHistoryState,
  current: TrimPathHistorySnapshot,
): { history: TrimPathHistoryState; snapshot: TrimPathHistorySnapshot | null } {
  if (history.past.length === 0) return { history, snapshot: null };
  const target = history.past[history.past.length - 1];
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, cloneHistorySnapshot(current)],
      lastKey: null,
    },
    snapshot: cloneHistorySnapshot(target),
  };
}

export function redoTrimPathHistory(
  history: TrimPathHistoryState,
  current: TrimPathHistorySnapshot,
): { history: TrimPathHistoryState; snapshot: TrimPathHistorySnapshot | null } {
  if (history.future.length === 0) return { history, snapshot: null };
  const target = history.future[history.future.length - 1];
  return {
    history: {
      past: [...history.past, cloneHistorySnapshot(current)],
      future: history.future.slice(0, -1),
      lastKey: null,
    },
    snapshot: cloneHistorySnapshot(target),
  };
}
