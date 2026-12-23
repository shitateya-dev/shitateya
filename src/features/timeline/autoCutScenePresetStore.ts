export type AutoCutExportFormat = "markdown" | "csv" | "json";
export type AutoCutDuplicatePolicy = "skip" | "overwrite" | "rename";
export type AutoCutAbSlot = "A" | "B";

export interface AutoCutPresetParams {
  readonly thresholdDb: number;
  readonly minSilenceMs: number;
  readonly paddingMs: number;
  readonly sensitivityPct: number;
  readonly minShotMs: number;
}

export interface AutoCutRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly tags: readonly string[];
  readonly builtin: boolean;
  readonly params: AutoCutPresetParams;
}

export interface AutoCutHistoryState {
  readonly past: readonly AutoCutPresetParams[];
  readonly present: AutoCutPresetParams;
  readonly future: readonly AutoCutPresetParams[];
}

export interface AutoCutAbState {
  readonly slotA: AutoCutPresetParams | null;
  readonly slotB: AutoCutPresetParams | null;
  readonly activeSlot: AutoCutAbSlot | null;
}

export interface AutoCutShareSilenceItem {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly avgDb: number;
}

export interface AutoCutShareSceneCutItem {
  readonly offsetMs: number;
  readonly confidence: number;
  readonly enabled: boolean;
}

export interface AutoCutSharePayload {
  readonly params: AutoCutPresetParams;
  readonly activeMode: "silence" | "scene";
  readonly clipName?: string;
  readonly clipDurationMs?: number;
  readonly silenceSegments?: readonly AutoCutShareSilenceItem[];
  readonly sceneCuts?: readonly AutoCutShareSceneCutItem[];
  readonly customRecipes: readonly AutoCutRecipe[];
}

export interface AutoCutJsonPackRecipe {
  readonly name: string;
  readonly memo: string;
  readonly tags: readonly string[];
  readonly thresholdDb: number;
  readonly minSilenceMs: number;
  readonly paddingMs: number;
  readonly sensitivityPct: number;
  readonly minShotMs: number;
  readonly favorite?: boolean;
}

export interface AutoCutJsonPack {
  readonly format: "shitateya.autoCutScenePack.v1";
  readonly version: 1;
  readonly exportedAt: string;
  readonly recipes: readonly AutoCutJsonPackRecipe[];
}

export interface AutoCutImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly recipes: readonly AutoCutRecipe[];
  readonly importedFavorites: readonly string[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly builtinProtectedCount: number;
  readonly sanitizedCount: number;
}

export const MAX_AUTO_CUT_HISTORY = 50;
export const AUTO_CUT_RECIPES_STORAGE_KEY = "shitateya.autoCutScene.recipes.v1";
export const AUTO_CUT_FAVORITES_STORAGE_KEY = "shitateya.autoCutScene.favorites.v1";
export const AUTO_CUT_AB_STORAGE_KEY = "shitateya.autoCutScene.abSlots.v1";
export const AUTO_CUT_PACK_FORMAT = "shitateya.autoCutScenePack.v1" as const;

export const AUTO_CUT_PARAM_LIMITS = {
  thresholdDb: { min: -50, max: -10, defaultValue: -32 },
  minSilenceMs: { min: 150, max: 2000, defaultValue: 450 },
  paddingMs: { min: 0, max: 300, defaultValue: 80 },
  sensitivityPct: { min: 10, max: 95, defaultValue: 55 },
  minShotMs: { min: 250, max: 3000, defaultValue: 600 },
} as const;

export const DEFAULT_AUTO_CUT_PRESET_PARAMS: AutoCutPresetParams = {
  thresholdDb: AUTO_CUT_PARAM_LIMITS.thresholdDb.defaultValue,
  minSilenceMs: AUTO_CUT_PARAM_LIMITS.minSilenceMs.defaultValue,
  paddingMs: AUTO_CUT_PARAM_LIMITS.paddingMs.defaultValue,
  sensitivityPct: AUTO_CUT_PARAM_LIMITS.sensitivityPct.defaultValue,
  minShotMs: AUTO_CUT_PARAM_LIMITS.minShotMs.defaultValue,
};

export const BUILTIN_AUTO_CUT_RECIPES: readonly AutoCutRecipe[] = [
  {
    id: "builtin-youtube-talk",
    name: "YouTube トーク（標準）",
    memo: "解説・雑談のテンポを整えつつ語頭切れを防ぐ標準値",
    tags: ["トーク", "解説", "YouTube"],
    builtin: true,
    params: {
      thresholdDb: -32,
      minSilenceMs: 450,
      paddingMs: 80,
      sensitivityPct: 55,
      minShotMs: 600,
    },
  },
  {
    id: "builtin-podcast-talk",
    name: "ポッドキャスト・音声配信",
    memo: "息継ぎを自然に残し、会話の聴き心地を優先する緩め設定",
    tags: ["ポッドキャスト", "音声", "対談"],
    builtin: true,
    params: {
      thresholdDb: -38,
      minSilenceMs: 650,
      paddingMs: 120,
      sensitivityPct: 40,
      minShotMs: 1200,
    },
  },
  {
    id: "builtin-action-mv",
    name: "アクション MV・高速カット",
    memo: "短い間や素早い場面転換を逃さず拾う高感度設定",
    tags: ["MV", "音楽", "高速"],
    builtin: true,
    params: {
      thresholdDb: -24,
      minSilenceMs: 250,
      paddingMs: 40,
      sensitivityPct: 80,
      minShotMs: 300,
    },
  },
  {
    id: "builtin-meeting-archive",
    name: "会議・配信アーカイブ",
    memo: "長尺アーカイブの明確な空白と大きな転換だけを抽出",
    tags: ["会議", "配信", "アーカイブ"],
    builtin: true,
    params: {
      thresholdDb: -36,
      minSilenceMs: 800,
      paddingMs: 140,
      sensitivityPct: 45,
      minShotMs: 1500,
    },
  },
];

const PARAM_LABELS: readonly (readonly [keyof AutoCutPresetParams, string])[] = [
  ["thresholdDb", "無音しきい値"],
  ["minSilenceMs", "最短無音時間"],
  ["paddingMs", "発話の前後余白"],
  ["sensitivityPct", "検出感度"],
  ["minShotMs", "最短カット長"],
];

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\bclip_[a-zA-Z0-9_-]+/,
  /\btrack_[a-zA-Z0-9_-]+/,
  /\bsil_[a-zA-Z0-9_-]+/,
  /\bcut_[a-zA-Z0-9_-]+/,
  /\brecipe_[a-zA-Z0-9_-]+/,
  /\bcustom-[a-zA-Z0-9_-]+/,
  /\bbuiltin-[a-zA-Z0-9_-]+/,
  /"sourcePath"\s*:/,
  /"clipId"\s*:/,
  /"id"\s*:/,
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

export function stripAutoCutControlChars(input: string): string {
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

function sanitizeDisplayText(raw: unknown, maxLen: number): { value: string; changed: boolean } {
  if (typeof raw !== "string") return { value: "", changed: raw !== undefined && raw !== null };
  const stripped = stripAutoCutControlChars(raw).trim();
  const sliced = stripped.slice(0, maxLen);
  return { value: sliced, changed: stripped !== raw.trim() || sliced.length !== stripped.length };
}

function sanitizeClipDisplayName(raw?: string): string {
  if (!raw) return "対象クリップ";
  const cleaned = stripAutoCutControlChars(raw).replace(/^file:\/\//i, "");
  const normalized = cleaned.replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? normalized;
  const trimmed = base.trim();
  if (!trimmed) return "対象クリップ";
  return trimmed
    .replace(/\b(?:clip|track|sil|cut|recipe)_[a-zA-Z0-9_-]+/g, "対象")
    .replace(/\b(?:custom|builtin)-[a-zA-Z0-9_-]+/g, "対象")
    .slice(0, 64);
}

function clampSteppedNumber(
  raw: unknown,
  min: number,
  max: number,
  defaultValue: number,
  step: number,
): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: defaultValue, sanitized: true };
  }
  const clamped = Math.max(min, Math.min(max, raw));
  const stepped = Math.round(clamped / step) * step;
  const finalValue = Math.max(min, Math.min(max, stepped));
  return { value: finalValue, sanitized: finalValue !== raw };
}

export function sanitizeAutoCutParams(raw: unknown): {
  params: AutoCutPresetParams;
  sanitizedCount: number;
} {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const threshold = clampSteppedNumber(
    src.thresholdDb,
    AUTO_CUT_PARAM_LIMITS.thresholdDb.min,
    AUTO_CUT_PARAM_LIMITS.thresholdDb.max,
    AUTO_CUT_PARAM_LIMITS.thresholdDb.defaultValue,
    1,
  );
  const minSilence = clampSteppedNumber(
    src.minSilenceMs,
    AUTO_CUT_PARAM_LIMITS.minSilenceMs.min,
    AUTO_CUT_PARAM_LIMITS.minSilenceMs.max,
    AUTO_CUT_PARAM_LIMITS.minSilenceMs.defaultValue,
    50,
  );
  const padding = clampSteppedNumber(
    src.paddingMs,
    AUTO_CUT_PARAM_LIMITS.paddingMs.min,
    AUTO_CUT_PARAM_LIMITS.paddingMs.max,
    AUTO_CUT_PARAM_LIMITS.paddingMs.defaultValue,
    10,
  );
  const sensitivity = clampSteppedNumber(
    src.sensitivityPct,
    AUTO_CUT_PARAM_LIMITS.sensitivityPct.min,
    AUTO_CUT_PARAM_LIMITS.sensitivityPct.max,
    AUTO_CUT_PARAM_LIMITS.sensitivityPct.defaultValue,
    5,
  );
  const minShot = clampSteppedNumber(
    src.minShotMs,
    AUTO_CUT_PARAM_LIMITS.minShotMs.min,
    AUTO_CUT_PARAM_LIMITS.minShotMs.max,
    AUTO_CUT_PARAM_LIMITS.minShotMs.defaultValue,
    50,
  );
  const sanitizedCount =
    Number(threshold.sanitized) +
    Number(minSilence.sanitized) +
    Number(padding.sanitized) +
    Number(sensitivity.sanitized) +
    Number(minShot.sanitized);

  return {
    params: {
      thresholdDb: threshold.value,
      minSilenceMs: minSilence.value,
      paddingMs: padding.value,
      sensitivityPct: sensitivity.value,
      minShotMs: minShot.value,
    },
    sanitizedCount,
  };
}

export function areAutoCutParamsEqual(a: AutoCutPresetParams, b: AutoCutPresetParams): boolean {
  return (
    a.thresholdDb === b.thresholdDb &&
    a.minSilenceMs === b.minSilenceMs &&
    a.paddingMs === b.paddingMs &&
    a.sensitivityPct === b.sensitivityPct &&
    a.minShotMs === b.minShotMs
  );
}

export function isBuiltinAutoCutName(name: string): boolean {
  const key = name.trim().toLowerCase();
  return BUILTIN_AUTO_CUT_RECIPES.some((item) => item.name.trim().toLowerCase() === key);
}

function makeCustomRecipeId(existing: readonly AutoCutRecipe[]): string {
  const used = new Set(existing.map((r) => r.id));
  let counter = 1;
  while (used.has(`custom-${counter}`)) {
    counter += 1;
  }
  return `custom-${counter}`;
}

export function sanitizeAutoCutTags(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const tags: string[] = [];
  for (const item of raw) {
    const clean = sanitizeDisplayText(item, 16).value;
    if (clean && !tags.includes(clean)) {
      tags.push(clean);
      if (tags.length >= 6) break;
    }
  }
  return tags;
}

export function loadCustomAutoCutRecipes(): readonly AutoCutRecipe[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(AUTO_CUT_RECIPES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: AutoCutRecipe[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const nameClean = sanitizeDisplayText(rec.name, 40).value;
      if (!nameClean || isBuiltinAutoCutName(nameClean)) continue;
      if (list.some((r) => r.name.toLowerCase() === nameClean.toLowerCase())) continue;
      const memoClean = sanitizeDisplayText(rec.memo, 120).value;
      const { params } = sanitizeAutoCutParams(rec.params ?? rec);
      const idRaw = typeof rec.id === "string" && rec.id.startsWith("custom-") ? rec.id : "";
      const id = idRaw && !list.some((r) => r.id === idRaw) ? idRaw : makeCustomRecipeId(list);
      list.push({
        id,
        name: nameClean,
        memo: memoClean,
        tags: sanitizeAutoCutTags(rec.tags),
        builtin: false,
        params,
      });
    }
    return list;
  } catch {
    return [];
  }
}

export function saveCustomAutoCutRecipes(recipes: readonly AutoCutRecipe[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const onlyCustom = recipes.filter((r) => !r.builtin);
    storage.setItem(AUTO_CUT_RECIPES_STORAGE_KEY, JSON.stringify(onlyCustom));
  } catch {
    // ストレージ満杯・制限環境では例外を伝播させない
  }
}

export function loadFavoriteAutoCutRecipeIds(): readonly string[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(AUTO_CUT_FAVORITES_STORAGE_KEY);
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

export function saveFavoriteAutoCutRecipeIds(ids: readonly string[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(AUTO_CUT_FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

export function loadAutoCutAbSlots(): AutoCutAbState {
  const empty: AutoCutAbState = { slotA: null, slotB: null, activeSlot: null };
  const storage = getSafeStorage();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(AUTO_CUT_AB_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return empty;
    const rec = parsed as Record<string, unknown>;
    const slotA =
      rec.slotA && typeof rec.slotA === "object" ? sanitizeAutoCutParams(rec.slotA).params : null;
    const slotB =
      rec.slotB && typeof rec.slotB === "object" ? sanitizeAutoCutParams(rec.slotB).params : null;
    const activeSlot: AutoCutAbSlot | null =
      rec.activeSlot === "A" && slotA ? "A" : rec.activeSlot === "B" && slotB ? "B" : null;
    return { slotA, slotB, activeSlot };
  } catch {
    return empty;
  }
}

export function saveAutoCutAbSlots(state: AutoCutAbState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(AUTO_CUT_AB_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function createAutoCutRecipe(
  existingCustom: readonly AutoCutRecipe[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly tags?: readonly string[];
    readonly params: AutoCutPresetParams;
  },
):
  | { ok: true; recipe: AutoCutRecipe; recipes: readonly AutoCutRecipe[] }
  | { ok: false; error: string } {
  const name = sanitizeDisplayText(input.name, 40).value;
  if (!name) {
    return { ok: false, error: "レシピ名を入力してください。" };
  }
  if (isBuiltinAutoCutName(name)) {
    return { ok: false, error: "既定レシピと同じ名前は使用できません。" };
  }
  if (existingCustom.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: `「${name}」はすでに登録されています。別名を入力してください。` };
  }
  const memo = sanitizeDisplayText(input.memo ?? "", 120).value;
  const { params } = sanitizeAutoCutParams(input.params);
  const recipe: AutoCutRecipe = {
    id: makeCustomRecipeId(existingCustom),
    name,
    memo,
    tags: sanitizeAutoCutTags(input.tags ?? ["独自"]),
    builtin: false,
    params,
  };
  return {
    ok: true,
    recipe,
    recipes: [recipe, ...existingCustom],
  };
}

export function deleteAutoCutRecipe(
  existingCustom: readonly AutoCutRecipe[],
  recipeId: string,
): { ok: true; recipes: readonly AutoCutRecipe[] } | { ok: false; error: string } {
  if (BUILTIN_AUTO_CUT_RECIPES.some((r) => r.id === recipeId)) {
    return { ok: false, error: "既定の検出レシピは保護されているため削除できません。" };
  }
  const next = existingCustom.filter((r) => r.id !== recipeId);
  if (next.length === existingCustom.length) {
    return { ok: false, error: "削除対象のレシピが見つかりませんでした。" };
  }
  return { ok: true, recipes: next };
}

export function toggleFavoriteAutoCutRecipe(
  favoriteIds: readonly string[],
  recipeId: string,
): readonly string[] {
  if (favoriteIds.includes(recipeId)) {
    return favoriteIds.filter((id) => id !== recipeId);
  }
  return [recipeId, ...favoriteIds];
}

export function filterAndSortAutoCutRecipes(
  customRecipes: readonly AutoCutRecipe[],
  favoriteIds: readonly string[],
  query: string,
): {
  readonly items: readonly AutoCutRecipe[];
  readonly totalCount: number;
} {
  const all = [...customRecipes, ...BUILTIN_AUTO_CUT_RECIPES];
  const q = stripAutoCutControlChars(query).trim().toLowerCase();
  const favSet = new Set(favoriteIds);
  const matched = q
    ? all.filter((item) => {
        const haystack = [item.name, item.memo, ...item.tags].join(" ").toLowerCase();
        return haystack.includes(q);
      })
    : all;

  const sorted = [...matched].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    if (aFav !== bFav) return aFav - bFav;
    if (a.builtin !== b.builtin) return a.builtin ? 1 : -1;
    return 0;
  });

  return {
    items: sorted,
    totalCount: all.length,
  };
}

export function createAutoCutHistory(initial: AutoCutPresetParams): AutoCutHistoryState {
  return {
    past: [],
    present: sanitizeAutoCutParams(initial).params,
    future: [],
  };
}

export function pushAutoCutHistory(
  history: AutoCutHistoryState,
  nextRaw: AutoCutPresetParams,
): AutoCutHistoryState {
  const next = sanitizeAutoCutParams(nextRaw).params;
  if (areAutoCutParamsEqual(history.present, next)) return history;
  const past = [...history.past, history.present];
  const trimmed =
    past.length > MAX_AUTO_CUT_HISTORY ? past.slice(past.length - MAX_AUTO_CUT_HISTORY) : past;
  return {
    past: trimmed,
    present: next,
    future: [],
  };
}

export function undoAutoCutHistory(history: AutoCutHistoryState): AutoCutHistoryState {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_AUTO_CUT_HISTORY),
  };
}

export function redoAutoCutHistory(history: AutoCutHistoryState): AutoCutHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present].slice(-MAX_AUTO_CUT_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

export function countAutoCutParamDiffs(
  a: AutoCutPresetParams | null,
  b: AutoCutPresetParams | null,
): number {
  if (!a || !b) return 0;
  let diff = 0;
  for (const [key] of PARAM_LABELS) {
    if (a[key] !== b[key]) diff += 1;
  }
  return diff;
}

export function listAutoCutParamDiffLabels(
  a: AutoCutPresetParams | null,
  b: AutoCutPresetParams | null,
): readonly string[] {
  if (!a || !b) return [];
  const diffs: string[] = [];
  for (const [key, label] of PARAM_LABELS) {
    if (a[key] !== b[key]) diffs.push(label);
  }
  return diffs;
}

export function formatAutoCutParamSummary(params: AutoCutPresetParams): string {
  return `${params.thresholdDb}dB / ${params.minSilenceMs}ms / ±${params.paddingMs}ms · 感度${params.sensitivityPct}% / ${params.minShotMs}ms`;
}

function escapeCsvFormulaCell(raw: string): string {
  const cleaned = stripAutoCutControlChars(raw);
  const guarded = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function formatSec(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(2);
}

function escapeMarkdownPipe(raw: string): string {
  return stripAutoCutControlChars(raw).replace(/\|/g, "｜");
}

export function formatAutoCutMarkdown(payload: AutoCutSharePayload): string {
  const clipLabel = sanitizeClipDisplayName(payload.clipName);
  const durationLabel =
    typeof payload.clipDurationMs === "number" && Number.isFinite(payload.clipDurationMs)
      ? `${formatSec(payload.clipDurationMs)}秒`
      : "未計測";
  const modeLabel = payload.activeMode === "silence" ? "無音自動カット" : "シーン自動分割";
  const lines: string[] = [
    "# 無音カット・シーン自動分割 指示表",
    "",
    `- 対象: ${escapeMarkdownPipe(clipLabel)}（${durationLabel}）`,
    `- 表示モード: ${modeLabel}`,
    "",
    "## 現在の検出条件",
    "| 項目 | 設定値 |",
    "| --- | --- |",
    `| 無音しきい値 | ${payload.params.thresholdDb} dB |`,
    `| 最短無音時間 | ${payload.params.minSilenceMs} ms |`,
    `| 発話の前後余白 | ${payload.params.paddingMs} ms |`,
    `| 検出感度 | ${payload.params.sensitivityPct}% |`,
    `| 最短カット長 | ${payload.params.minShotMs} ms |`,
  ];

  if (payload.silenceSegments && payload.silenceSegments.length > 0) {
    lines.push(
      "",
      "## 検出された無音区間",
      "| 番号 | 開始(秒) | 終了(秒) | 長さ(秒) | 平均(dB) |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    payload.silenceSegments.forEach((seg, idx) => {
      lines.push(
        `| 無音 ${idx + 1} | ${formatSec(seg.startMs)} | ${formatSec(seg.endMs)} | ${formatSec(seg.durationMs)} | ${seg.avgDb.toFixed(1)} |`,
      );
    });
  }

  if (payload.sceneCuts && payload.sceneCuts.length > 0) {
    lines.push(
      "",
      "## 検出されたシーン切替点",
      "| 番号 | 位置(秒) | 信頼度 | 分割対象 |",
      "| --- | ---: | ---: | --- |",
    );
    payload.sceneCuts.forEach((cut, idx) => {
      lines.push(
        `| 切替 ${idx + 1} | ${formatSec(cut.offsetMs)} | ${Math.round(cut.confidence * 100)}% | ${cut.enabled ? "有効" : "除外"} |`,
      );
    });
  }

  lines.push("", "## 保存済み独自レシピ");
  if (payload.customRecipes.length === 0) {
    lines.push("（保存済みの独自レシピはありません）");
  } else {
    lines.push(
      "| 名前 | しきい値(dB) | 最短無音(ms) | 前後余白(ms) | 感度(%) | 最短カット(ms) | メモ |",
      "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    );
    for (const r of payload.customRecipes) {
      lines.push(
        `| ${escapeMarkdownPipe(r.name)} | ${r.params.thresholdDb} | ${r.params.minSilenceMs} | ${r.params.paddingMs} | ${r.params.sensitivityPct} | ${r.params.minShotMs} | ${escapeMarkdownPipe(r.memo || "-")} |`,
      );
    }
  }

  return lines.join("\n");
}

export function formatAutoCutCsv(payload: AutoCutSharePayload): string {
  const rows: string[][] = [
    [
      "種別",
      "名称",
      "しきい値dB",
      "最短無音ms",
      "前後余白ms",
      "検出感度%",
      "最短カットms",
      "開始秒",
      "終了秒",
      "メモ",
    ],
    [
      "現在の検出条件",
      sanitizeClipDisplayName(payload.clipName),
      String(payload.params.thresholdDb),
      String(payload.params.minSilenceMs),
      String(payload.params.paddingMs),
      String(payload.params.sensitivityPct),
      String(payload.params.minShotMs),
      "",
      "",
      payload.activeMode === "silence" ? "無音自動カット" : "シーン自動分割",
    ],
  ];

  if (payload.silenceSegments && payload.silenceSegments.length > 0) {
    payload.silenceSegments.forEach((seg, idx) => {
      rows.push([
        "無音区間",
        `無音 ${idx + 1}`,
        seg.avgDb.toFixed(1),
        "",
        "",
        "",
        "",
        formatSec(seg.startMs),
        formatSec(seg.endMs),
        `長さ ${formatSec(seg.durationMs)}秒`,
      ]);
    });
  }

  if (payload.sceneCuts && payload.sceneCuts.length > 0) {
    payload.sceneCuts.forEach((cut, idx) => {
      rows.push([
        "シーン切替",
        `切替 ${idx + 1}`,
        "",
        "",
        "",
        String(Math.round(cut.confidence * 100)),
        "",
        formatSec(cut.offsetMs),
        "",
        cut.enabled ? "有効" : "除外",
      ]);
    });
  }

  for (const r of payload.customRecipes) {
    rows.push([
      "独自レシピ",
      r.name,
      String(r.params.thresholdDb),
      String(r.params.minSilenceMs),
      String(r.params.paddingMs),
      String(r.params.sensitivityPct),
      String(r.params.minShotMs),
      "",
      "",
      r.memo,
    ]);
  }

  const csvBody = rows.map((row) => row.map(escapeCsvFormulaCell).join(",")).join("\n");
  return `\uFEFF${csvBody}`;
}

export function formatAutoCutJsonPack(
  customRecipes: readonly AutoCutRecipe[],
  favoriteIds: readonly string[] = [],
  exportedAt = new Date().toISOString(),
): { ok: true; text: string; pack: AutoCutJsonPack } | { ok: false; error: string } {
  const onlyCustom = customRecipes.filter((r) => !r.builtin);
  if (onlyCustom.length === 0) {
    return {
      ok: false,
      error: "書き出す独自レシピが 0 件です。先にレシピを保存してください。",
    };
  }
  const favSet = new Set(favoriteIds);
  const pack: AutoCutJsonPack = {
    format: AUTO_CUT_PACK_FORMAT,
    version: 1,
    exportedAt,
    recipes: onlyCustom.map((r) => ({
      name: stripAutoCutControlChars(r.name),
      memo: stripAutoCutControlChars(r.memo),
      tags: r.tags.map((t) => stripAutoCutControlChars(t)),
      thresholdDb: r.params.thresholdDb,
      minSilenceMs: r.params.minSilenceMs,
      paddingMs: r.params.paddingMs,
      sensitivityPct: r.params.sensitivityPct,
      minShotMs: r.params.minShotMs,
      favorite: favSet.has(r.id),
    })),
  };
  return {
    ok: true,
    text: JSON.stringify(pack, null, 2),
    pack,
  };
}

function makeRenamedRecipeName(baseName: string, usedLower: Set<string>): string {
  const candidate1 = `${baseName} (取込)`;
  if (!usedLower.has(candidate1.toLowerCase())) return candidate1.slice(0, 40);
  let i = 2;
  while (i < 1000) {
    const candidate = `${baseName} (取込 ${i})`.slice(0, 40);
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
    i += 1;
  }
  return `${baseName.slice(0, 32)} (${Date.now().toString().slice(-5)})`;
}

export function importAutoCutJsonPack(
  rawJson: string,
  existingCustom: readonly AutoCutRecipe[],
  existingFavoriteIds: readonly string[],
  policy: AutoCutDuplicatePolicy,
): AutoCutImportResult {
  const baseFail = (error: string): AutoCutImportResult => ({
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

  if (!rawJson.trim()) {
    return baseFail("取り込む JSON データを入力してください。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return baseFail("JSON の形式が破損しているため取り込めませんでした。");
  }

  if (!parsed || typeof parsed !== "object") {
    return baseFail("レシピパック形式の JSON オブジェクトではありません。");
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== AUTO_CUT_PACK_FORMAT || !Array.isArray(doc.recipes)) {
    return baseFail("対応していないレシピパック形式です。");
  }
  if (doc.recipes.length === 0) {
    return baseFail("取り込み対象のレシピが含まれていません（0 件）。");
  }

  const nextRecipes = [...existingCustom];
  const nextFavs = new Set(existingFavoriteIds);
  const usedLower = new Set(nextRecipes.map((r) => r.name.toLowerCase()));
  for (const b of BUILTIN_AUTO_CUT_RECIPES) {
    usedLower.add(b.name.toLowerCase());
  }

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
    const nameRes = sanitizeDisplayText(rec.name, 40);
    if (nameRes.changed) sanitizedCount += 1;
    if (!nameRes.value) {
      sanitizedCount += 1;
      continue;
    }

    const memoRes = sanitizeDisplayText(rec.memo ?? "", 120);
    if (memoRes.changed) sanitizedCount += 1;

    const paramRes = sanitizeAutoCutParams(rec.params ?? rec);
    sanitizedCount += paramRes.sanitizedCount;

    const tags = sanitizeAutoCutTags(rec.tags);
    const isFav = rec.favorite === true;

    if (isBuiltinAutoCutName(nameRes.value)) {
      builtinProtectedCount += 1;
      skippedCount += 1;
      continue;
    }

    const existingIdx = nextRecipes.findIndex(
      (r) => r.name.toLowerCase() === nameRes.value.toLowerCase(),
    );
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const target = nextRecipes[existingIdx];
        nextRecipes[existingIdx] = {
          ...target,
          memo: memoRes.value,
          tags,
          params: paramRes.params,
        };
        if (isFav) nextFavs.add(target.id);
        overwrittenCount += 1;
        continue;
      }
      const renamed = makeRenamedRecipeName(nameRes.value, usedLower);
      const id = makeCustomRecipeId(nextRecipes);
      nextRecipes.unshift({
        id,
        name: renamed,
        memo: memoRes.value,
        tags,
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
      tags,
      builtin: false,
      params: paramRes.params,
    });
    usedLower.add(nameRes.value.toLowerCase());
    if (isFav) nextFavs.add(id);
    addedCount += 1;
  }

  if (addedCount === 0 && overwrittenCount === 0 && renamedCount === 0 && skippedCount === 0) {
    return baseFail("有効なレシピ項目が見つかりませんでした。");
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

export function findAutoCutSensitiveLeaks(text: string): readonly string[] {
  const leaks: string[] = [];
  for (const pattern of SENSITIVE_PATTERNS) {
    const match = text.match(pattern);
    if (match) leaks.push(match[0]);
  }
  return leaks;
}
