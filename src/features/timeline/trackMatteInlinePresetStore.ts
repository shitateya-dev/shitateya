import {
  findTrackMatteModeMeta,
  MAX_TRACK_MATTE_FEATHER_PX,
  type TrackMatteMode,
} from "./trackMatteMath";

export const TRACK_MATTE_INLINE_STORAGE_KEY = "shitateya.timeline.trackMatteInlineRecipes.v1";
export const TRACK_MATTE_INLINE_PACK_SCHEMA = "shitateya.trackMatteInlineRecipePack.v1";
export const MAX_TRACK_MATTE_INLINE_HISTORY = 50;

export type TrackMatteImportPolicy = "skip" | "overwrite" | "rename";
export type TrackMatteShareFormat = "markdown" | "csv" | "json";

const VALID_MODES: readonly TrackMatteMode[] = ["alpha", "alpha_inverted", "luma", "luma_inverted"];

export interface TrackMatteInlineRecipe {
  id: string;
  name: string;
  mode: TrackMatteMode;
  featherPx: number;
  hideMatteSource: boolean;
  memo: string;
  starred: boolean;
  isBuiltIn: boolean;
  createdAt: string;
}

export interface TrackMatteInlineSnapshot {
  mode: TrackMatteMode;
  featherPx: number;
  hideMatteSource: boolean;
  enabled: boolean;
  activeCount: number;
}

export interface TrackMatteInlineHistoryState {
  past: TrackMatteInlineSnapshot[];
  future: TrackMatteInlineSnapshot[];
}

export interface TrackMatteInlineSummaryRow {
  clipLabel: string;
  matteSourceLabel: string;
  mode: TrackMatteMode;
  featherPx: number;
  hideMatteSource: boolean;
  enabled: boolean;
}

export interface TrackMatteSnapshotDiff {
  diffCount: number;
  changedLabels: string[];
}

export interface TrackMatteJsonPackBuildResult {
  ok: boolean;
  text: string;
  error: string | null;
}

export interface TrackMatteImportResult {
  ok: boolean;
  recipes: TrackMatteInlineRecipe[];
  addedCount: number;
  overwrittenCount: number;
  renamedCount: number;
  skippedCount: number;
  message: string;
}

export const BUILT_IN_TRACK_MATTE_RECIPES: readonly TrackMatteInlineRecipe[] = [
  {
    id: "builtin-title-alpha",
    name: "タイトル文字抜き",
    mode: "alpha",
    featherPx: 0,
    hideMatteSource: true,
    memo: "動く文字や題字の内側に別映像を重ねる定番設定",
    starred: false,
    isBuiltIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "builtin-circle-luma",
    name: "円形ワイプ抜き",
    mode: "luma",
    featherPx: 6,
    hideMatteSource: true,
    memo: "白黒の円形やグラデーション素材で柔らかな輪郭抜きを作る設定",
    starred: false,
    isBuiltIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "builtin-invert-silhouette",
    name: "反転シルエット抜き",
    mode: "alpha_inverted",
    featherPx: 2,
    hideMatteSource: true,
    memo: "人物や図形の内側をくり抜き外側だけを見せる演出設定",
    starred: false,
    isBuiltIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

export function isValidTrackMatteMode(value: unknown): value is TrackMatteMode {
  return typeof value === "string" && (VALID_MODES as readonly string[]).includes(value);
}

export function clampFeatherPx(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(MAX_TRACK_MATTE_FEATHER_PX, value)) * 10) / 10;
}

/** 端末固有の絶対パス（POSIX / Windows / UNC）を共有出力から除去する */
export function scrubAbsolutePaths(input: string): string {
  return input
    .replace(/(?:\/(?:Users|home|tmp|var|opt|private|Volumes)\/[^\s"'`,;)\]]+)/g, "[パス省略]")
    .replace(/[A-Za-z]:\\[^\s"'`,;)\]]+/g, "[パス省略]")
    .replace(/\\\\[^\s"'`,;)\]]+/g, "[パス省略]");
}

/** 表計算ソフトでの数式誤解釈を防ぐ CSV セル整形 */
export function escapeCsvCell(value: string): string {
  const scrubbed = scrubAbsolutePaths(value).replace(/\r?\n/g, " ");
  const first = scrubbed.charAt(0);
  const safe =
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r"
      ? `'${scrubbed}`
      : scrubbed;
  return `"${safe.replace(/"/g, '""')}"`;
}

function escapeMarkdownCell(value: string): string {
  return scrubAbsolutePaths(value).replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

export function createEmptyInlineHistory(): TrackMatteInlineHistoryState {
  return { past: [], future: [] };
}

export function areSnapshotsEqual(
  a: TrackMatteInlineSnapshot,
  b: TrackMatteInlineSnapshot,
): boolean {
  return (
    a.mode === b.mode &&
    Math.abs(a.featherPx - b.featherPx) < 0.05 &&
    a.hideMatteSource === b.hideMatteSource &&
    a.enabled === b.enabled &&
    a.activeCount === b.activeCount
  );
}

export function recordInlineHistory(
  history: TrackMatteInlineHistoryState,
  prevSnapshot: TrackMatteInlineSnapshot,
  nextSnapshot: TrackMatteInlineSnapshot,
): TrackMatteInlineHistoryState {
  if (areSnapshotsEqual(prevSnapshot, nextSnapshot)) {
    return history;
  }
  const nextPast = [...history.past, prevSnapshot];
  if (nextPast.length > MAX_TRACK_MATTE_INLINE_HISTORY) {
    nextPast.splice(0, nextPast.length - MAX_TRACK_MATTE_INLINE_HISTORY);
  }
  return { past: nextPast, future: [] };
}

export function undoInlineHistory(
  history: TrackMatteInlineHistoryState,
  currentSnapshot: TrackMatteInlineSnapshot,
): { history: TrackMatteInlineHistoryState; target: TrackMatteInlineSnapshot | null } {
  if (history.past.length === 0) {
    return { history, target: null };
  }
  const target = history.past[history.past.length - 1];
  const nextPast = history.past.slice(0, -1);
  const nextFuture = [currentSnapshot, ...history.future].slice(0, MAX_TRACK_MATTE_INLINE_HISTORY);
  return {
    history: { past: nextPast, future: nextFuture },
    target,
  };
}

export function redoInlineHistory(
  history: TrackMatteInlineHistoryState,
  currentSnapshot: TrackMatteInlineSnapshot,
): { history: TrackMatteInlineHistoryState; target: TrackMatteInlineSnapshot | null } {
  if (history.future.length === 0) {
    return { history, target: null };
  }
  const target = history.future[0];
  const nextFuture = history.future.slice(1);
  const nextPast = [...history.past, currentSnapshot];
  if (nextPast.length > MAX_TRACK_MATTE_INLINE_HISTORY) {
    nextPast.splice(0, nextPast.length - MAX_TRACK_MATTE_INLINE_HISTORY);
  }
  return {
    history: { past: nextPast, future: nextFuture },
    target,
  };
}

export function compareTrackMatteSnapshots(
  a: TrackMatteInlineSnapshot | null,
  b: TrackMatteInlineSnapshot | null,
): TrackMatteSnapshotDiff {
  if (!a || !b) {
    return { diffCount: 0, changedLabels: [] };
  }
  const changedLabels: string[] = [];
  if (a.mode !== b.mode) changedLabels.push("方式");
  if (Math.abs(a.featherPx - b.featherPx) >= 0.05) changedLabels.push("境界ぼかし");
  if (a.hideMatteSource !== b.hideMatteSource) changedLabels.push("型素材非表示");
  if (a.enabled !== b.enabled) changedLabels.push("適用状態");
  if (a.activeCount !== b.activeCount) changedLabels.push("適用件数");
  return { diffCount: changedLabels.length, changedLabels };
}

export function sortTrackMatteRecipes(
  recipes: readonly TrackMatteInlineRecipe[],
): TrackMatteInlineRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? 1 : -1;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export function filterTrackMatteRecipes(
  recipes: readonly TrackMatteInlineRecipe[],
  query: string,
): TrackMatteInlineRecipe[] {
  const sorted = sortTrackMatteRecipes(recipes);
  const needle = query.trim().toLocaleLowerCase("ja-JP");
  if (!needle) return sorted;
  return sorted.filter((r) => {
    const modeMeta = findTrackMatteModeMeta(r.mode);
    const haystack =
      `${r.name} ${r.memo} ${modeMeta.label} ${modeMeta.shortLabel} ${r.featherPx}px`.toLocaleLowerCase(
        "ja-JP",
      );
    return haystack.includes(needle);
  });
}

function makeRecipeId(): string {
  return `tmr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function addCustomTrackMatteRecipe(
  recipes: readonly TrackMatteInlineRecipe[],
  input: {
    name: string;
    mode: TrackMatteMode;
    featherPx: number;
    hideMatteSource: boolean;
    memo: string;
  },
  nowIso: string = new Date().toISOString(),
): {
  ok: boolean;
  recipes: TrackMatteInlineRecipe[];
  recipe?: TrackMatteInlineRecipe;
  error?: string;
} {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    return { ok: false, recipes: [...recipes], error: "レシピ名を入力してください。" };
  }
  const recipe: TrackMatteInlineRecipe = {
    id: makeRecipeId(),
    name: scrubAbsolutePaths(trimmedName),
    mode: input.mode,
    featherPx: clampFeatherPx(input.featherPx),
    hideMatteSource: Boolean(input.hideMatteSource),
    memo: scrubAbsolutePaths(input.memo.trim()),
    starred: false,
    isBuiltIn: false,
    createdAt: nowIso,
  };
  return {
    ok: true,
    recipes: sortTrackMatteRecipes([recipe, ...recipes]),
    recipe,
  };
}

export function toggleStarTrackMatteRecipe(
  recipes: readonly TrackMatteInlineRecipe[],
  recipeId: string,
): TrackMatteInlineRecipe[] {
  return sortTrackMatteRecipes(
    recipes.map((r) => (r.id === recipeId ? { ...r, starred: !r.starred } : r)),
  );
}

export function deleteCustomTrackMatteRecipe(
  recipes: readonly TrackMatteInlineRecipe[],
  recipeId: string,
): { ok: boolean; recipes: TrackMatteInlineRecipe[]; error?: string } {
  const target = recipes.find((r) => r.id === recipeId);
  if (!target) {
    return { ok: false, recipes: [...recipes], error: "対象のレシピが見つかりませんでした。" };
  }
  if (target.isBuiltIn) {
    return {
      ok: false,
      recipes: [...recipes],
      error: "既定の定番型抜き見本は削除できません。",
    };
  }
  return {
    ok: true,
    recipes: recipes.filter((r) => r.id !== recipeId),
  };
}

export function loadTrackMatteInlineRecipes(): TrackMatteInlineRecipe[] {
  const defaults = BUILT_IN_TRACK_MATTE_RECIPES.map((r) => ({ ...r }));
  if (typeof window === "undefined" || !window.localStorage) {
    return defaults;
  }
  try {
    const raw = window.localStorage.getItem(TRACK_MATTE_INLINE_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaults;

    const starOverrides = new Map<string, boolean>();
    const custom: TrackMatteInlineRecipe[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (obj.isBuiltIn === true && typeof obj.id === "string") {
        starOverrides.set(obj.id, Boolean(obj.starred));
        continue;
      }
      if (
        typeof obj.name !== "string" ||
        !obj.name.trim() ||
        !isValidTrackMatteMode(obj.mode) ||
        typeof obj.featherPx !== "number" ||
        !Number.isFinite(obj.featherPx)
      ) {
        continue;
      }
      custom.push({
        id: typeof obj.id === "string" && obj.id.trim() ? obj.id : makeRecipeId(),
        name: scrubAbsolutePaths(obj.name.trim()),
        mode: obj.mode,
        featherPx: clampFeatherPx(obj.featherPx),
        hideMatteSource: typeof obj.hideMatteSource === "boolean" ? obj.hideMatteSource : true,
        memo: typeof obj.memo === "string" ? scrubAbsolutePaths(obj.memo.trim()) : "",
        starred: Boolean(obj.starred),
        isBuiltIn: false,
        createdAt: typeof obj.createdAt === "string" ? obj.createdAt : new Date().toISOString(),
      });
    }
    const mergedBuiltIns = defaults.map((b) =>
      starOverrides.has(b.id) ? { ...b, starred: Boolean(starOverrides.get(b.id)) } : b,
    );
    return sortTrackMatteRecipes([...custom, ...mergedBuiltIns]);
  } catch {
    return defaults;
  }
}

export function saveTrackMatteInlineRecipes(recipes: readonly TrackMatteInlineRecipe[]): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(TRACK_MATTE_INLINE_STORAGE_KEY, JSON.stringify(recipes));
  } catch {
    // ストレージ容量超過時は画面操作を継続する
  }
}

export function buildTrackMatteMarkdownReport(params: {
  rows: readonly TrackMatteInlineSummaryRow[];
  recipes: readonly TrackMatteInlineRecipe[];
  exportedAt?: string;
}): string {
  const exportedAt = params.exportedAt ?? new Date().toISOString();
  const lines: string[] = [
    "# トラックマット設計仕様表",
    "",
    `- 出力日時: ${exportedAt}`,
    `- 適用中件数: ${params.rows.filter((r) => r.enabled).length} 件`,
    `- 登録レシピ数: ${params.recipes.length} 件`,
    "",
    "## 現在の適用状況",
    "",
    "| 対象素材 | 型素材 | 型抜き方式 | 境界ぼかし | 型素材非表示 | 状態 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  if (params.rows.length === 0) {
    lines.push("| （適用なし） | - | - | - | - | - |");
  } else {
    for (const row of params.rows) {
      const modeMeta = findTrackMatteModeMeta(row.mode);
      lines.push(
        `| ${escapeMarkdownCell(row.clipLabel)} | ${escapeMarkdownCell(row.matteSourceLabel)} | ${modeMeta.shortLabel} | ${clampFeatherPx(row.featherPx).toFixed(1)}px | ${row.hideMatteSource ? "非表示" : "表示"} | ${row.enabled ? "有効" : "停止"} |`,
      );
    }
  }
  lines.push(
    "",
    "## レシピ一覧",
    "",
    "| 種別 | 名前 | 型抜き方式 | 境界ぼかし | 型素材非表示 | メモ |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const r of sortTrackMatteRecipes(params.recipes)) {
    const modeMeta = findTrackMatteModeMeta(r.mode);
    lines.push(
      `| ${r.isBuiltIn ? "既定" : "独自"} | ${escapeMarkdownCell(r.starred ? `★ ${r.name}` : r.name)} | ${modeMeta.shortLabel} | ${clampFeatherPx(r.featherPx).toFixed(1)}px | ${r.hideMatteSource ? "非表示" : "表示"} | ${escapeMarkdownCell(r.memo || "-")} |`,
    );
  }
  return lines.join("\n");
}

export function buildTrackMatteCsvReport(params: {
  rows: readonly TrackMatteInlineSummaryRow[];
  recipes: readonly TrackMatteInlineRecipe[];
}): string {
  const lines: string[] = [
    [
      "区分",
      "対象または名前",
      "型素材または種別",
      "型抜き方式",
      "境界ぼかし(px)",
      "型素材非表示",
      "状態またはメモ",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];
  for (const row of params.rows) {
    const modeMeta = findTrackMatteModeMeta(row.mode);
    lines.push(
      [
        "適用状況",
        row.clipLabel,
        row.matteSourceLabel,
        modeMeta.shortLabel,
        clampFeatherPx(row.featherPx).toFixed(1),
        row.hideMatteSource ? "非表示" : "表示",
        row.enabled ? "有効" : "停止",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const r of sortTrackMatteRecipes(params.recipes)) {
    const modeMeta = findTrackMatteModeMeta(r.mode);
    lines.push(
      [
        "レシピ",
        r.name,
        r.isBuiltIn ? "既定" : "独自",
        modeMeta.shortLabel,
        clampFeatherPx(r.featherPx).toFixed(1),
        r.hideMatteSource ? "非表示" : "表示",
        r.memo,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\n")}`;
}

export function buildTrackMatteJsonPack(params: {
  recipes: readonly TrackMatteInlineRecipe[];
  exportedAt?: string;
}): TrackMatteJsonPackBuildResult {
  const customRecipes = params.recipes.filter((r) => !r.isBuiltIn);
  if (customRecipes.length === 0) {
    return {
      ok: false,
      text: "",
      error: "独自レシピが 0 件のため JSON パックを書き出せません。先にレシピを保存してください。",
    };
  }
  const exportedAt = params.exportedAt ?? new Date().toISOString();
  const payload = {
    schema: TRACK_MATTE_INLINE_PACK_SCHEMA,
    version: 1,
    exportedAt,
    recipes: sortTrackMatteRecipes(customRecipes).map((r) => ({
      name: scrubAbsolutePaths(r.name),
      mode: r.mode,
      featherPx: clampFeatherPx(r.featherPx),
      hideMatteSource: Boolean(r.hideMatteSource),
      memo: scrubAbsolutePaths(r.memo),
      starred: Boolean(r.starred),
    })),
  };
  return {
    ok: true,
    text: JSON.stringify(payload, null, 2),
    error: null,
  };
}

function makeUniqueRecipeName(baseName: string, existingNames: ReadonlySet<string>): string {
  let index = 2;
  let candidate = `${baseName} (${index})`;
  while (existingNames.has(candidate)) {
    index += 1;
    candidate = `${baseName} (${index})`;
  }
  return candidate;
}

export function importTrackMatteJsonPack(
  rawText: string,
  existingRecipes: readonly TrackMatteInlineRecipe[],
  policy: TrackMatteImportPolicy,
  nowIso: string = new Date().toISOString(),
): TrackMatteImportResult {
  if (!rawText.trim()) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      message: "取り込む JSON テキストを貼り付けるかファイルを選択してください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      recipes: [...existingRecipes],
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      message: "JSON の形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      recipes: [...existingRecipes],
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      message: "型抜きレシピパックの構造が不正です。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== TRACK_MATTE_INLINE_PACK_SCHEMA) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      message: "未対応のレシピパック形式です。",
    };
  }
  if (!Array.isArray(obj.recipes) || obj.recipes.length === 0) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      message: "取り込み対象のレシピが含まれていません。",
    };
  }

  let next = [...existingRecipes];
  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let rejectedCount = 0;

  for (const item of obj.recipes) {
    if (!item || typeof item !== "object") {
      rejectedCount += 1;
      continue;
    }
    const r = item as Record<string, unknown>;
    if (
      typeof r.name !== "string" ||
      !r.name.trim() ||
      !isValidTrackMatteMode(r.mode) ||
      typeof r.featherPx !== "number" ||
      !Number.isFinite(r.featherPx)
    ) {
      rejectedCount += 1;
      continue;
    }
    const cleanName = scrubAbsolutePaths(r.name.trim());
    const cleanFeather = clampFeatherPx(r.featherPx);
    const cleanHide = typeof r.hideMatteSource === "boolean" ? r.hideMatteSource : true;
    const cleanMemo = typeof r.memo === "string" ? scrubAbsolutePaths(r.memo.trim()) : "";
    const cleanStarred = Boolean(r.starred);

    const existingIndex = next.findIndex((x) => x.name === cleanName);
    if (existingIndex === -1) {
      next.push({
        id: makeRecipeId(),
        name: cleanName,
        mode: r.mode,
        featherPx: cleanFeather,
        hideMatteSource: cleanHide,
        memo: cleanMemo,
        starred: cleanStarred,
        isBuiltIn: false,
        createdAt: nowIso,
      });
      addedCount += 1;
      continue;
    }

    const existing = next[existingIndex];
    if (policy === "skip") {
      skippedCount += 1;
    } else if (policy === "overwrite" && !existing.isBuiltIn) {
      next[existingIndex] = {
        ...existing,
        mode: r.mode,
        featherPx: cleanFeather,
        hideMatteSource: cleanHide,
        memo: cleanMemo,
        starred: cleanStarred,
      };
      overwrittenCount += 1;
    } else {
      const names = new Set(next.map((x) => x.name));
      const uniqueName = makeUniqueRecipeName(cleanName, names);
      next.push({
        id: makeRecipeId(),
        name: uniqueName,
        mode: r.mode,
        featherPx: cleanFeather,
        hideMatteSource: cleanHide,
        memo: cleanMemo,
        starred: cleanStarred,
        isBuiltIn: false,
        createdAt: nowIso,
      });
      renamedCount += 1;
    }
  }

  next = sortTrackMatteRecipes(next);
  const changed = addedCount + overwrittenCount + renamedCount;
  if (changed === 0 && skippedCount === 0) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      message: "有効なレシピがなかったため取り込めませんでした（未対応方式・空名・不正値）。",
    };
  }
  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount} 件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount} 件`);
  if (renamedCount > 0) parts.push(`別名保存 ${renamedCount} 件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount} 件`);
  if (rejectedCount > 0) parts.push(`不正除外 ${rejectedCount} 件`);
  return {
    ok: true,
    recipes: next,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    message: `取り込み完了: ${parts.join(" / ")}`,
  };
}
