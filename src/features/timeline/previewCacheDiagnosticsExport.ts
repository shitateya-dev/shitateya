import type {
  CacheBenchmarkProfile,
  CacheBudgetThresholds,
  PreviewCachePlan,
  PreviewCacheSegmentStatus,
  SegmentSourceDependency,
} from "./previewCacheStore";
import {
  DEFAULT_LONG_FORM_CACHE_BUDGET,
  DEFAULT_SHORT_FORM_CACHE_BUDGET,
} from "./previewCacheStore";

export const PREVIEW_CACHE_RECIPES_STORAGE_KEY = "shitateya.preview-cache-recipes.v1";
export const PREVIEW_CACHE_EXPORT_SCHEMA = "shitateya.preview-cache-diagnostics-pack" as const;
export const PREVIEW_CACHE_EXPORT_VERSION = 1 as const;
export const PREVIEW_CACHE_HISTORY_LIMIT = 50 as const;
export const CSV_UTF8_BOM = "\uFEFF";

export const CACHE_BUDGET_LIMITS = {
  maxDisplayWaitMs: { min: 200, max: 60_000, fallback: 4_000 },
  maxDroppedFrames: { min: 0, max: 60, fallback: 0 },
  maxPeakMemoryMb: { min: 128, max: 16_384, fallback: 1_024 },
  maxExportDurationMs: { min: 1_000, max: 300_000, fallback: 10_000 },
  minCacheHitRatioAfterEdit: { min: 0.1, max: 1.0, fallback: 0.5 },
} as const;

export interface CacheBudgetRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly profile: CacheBenchmarkProfile;
  readonly budgets: CacheBudgetThresholds;
  readonly updatedAtIso: string;
}

export interface CacheDiagnosticsHistorySnapshot {
  readonly selectedProfile: CacheBenchmarkProfile;
  readonly activeRecipeName: string | null;
  readonly customRecipes: readonly CacheBudgetRecipe[];
}

export type CacheSegmentFilter = "all" | "ready" | "invalidated" | "uncached";

export const CACHE_SEGMENT_FILTER_OPTIONS: readonly {
  readonly value: CacheSegmentFilter;
  readonly labelJa: string;
}[] = [
  { value: "all", labelJa: "すべて" },
  { value: "ready", labelJa: "キャッシュ済み" },
  { value: "invalidated", labelJa: "無効化あり" },
  { value: "uncached", labelJa: "未キャッシュ" },
];

export type CacheExportFormat = "markdown" | "csv" | "json";
export type CacheDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface CacheExportMetricRow {
  readonly labelJa: string;
  readonly beforeDisplay: string;
  readonly afterDisplay: string;
  readonly budgetDisplay: string;
  readonly statusLabelJa: string;
}

export interface CacheExportSegmentRow {
  readonly segmentNumber: number;
  readonly timeRange: string;
  readonly sourceLabel: string;
  readonly includesCompoundClip: boolean;
  readonly stateLabelJa: string;
}

export interface CacheExportRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly profile: CacheBenchmarkProfile;
  readonly budgets: CacheBudgetThresholds;
}

export interface CacheDiagnosticsExportPayload {
  readonly schema: typeof PREVIEW_CACHE_EXPORT_SCHEMA;
  readonly version: typeof PREVIEW_CACHE_EXPORT_VERSION;
  readonly exportedAtIso: string;
  readonly activeProfileLabelJa: string;
  readonly activeRecipeLabelJa: string;
  readonly overallVerdictLabelJa: string;
  readonly staleCount: number;
  readonly resolutionLabelJa: string;
  readonly hitRatioPercent: number;
  readonly metrics: readonly CacheExportMetricRow[];
  readonly segmentTotalCount: number;
  readonly segments: readonly CacheExportSegmentRow[];
  readonly recipes: readonly CacheExportRecipe[];
}

export interface CacheNormalizedBudgetsResult {
  readonly budgets: CacheBudgetThresholds;
  readonly adjustedCount: number;
}

export interface CacheRecipeLoadResult {
  readonly recipes: readonly CacheBudgetRecipe[];
  readonly recovered: boolean;
}

export interface CacheRecipeMutationResult {
  readonly ok: boolean;
  readonly recipes: readonly CacheBudgetRecipe[];
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export interface CacheJsonImportResult {
  readonly ok: boolean;
  readonly recipes: readonly CacheBudgetRecipe[];
  readonly importedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly protectedCount: number;
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export const BUILT_IN_CACHE_RECIPES: readonly CacheBudgetRecipe[] = [
  {
    name: "短尺基準（10秒）",
    note: "10秒前後の短尺カット向け既定目標（保護対象）。",
    favorite: false,
    builtIn: true,
    profile: "short_form",
    budgets: { ...DEFAULT_SHORT_FORM_CACHE_BUDGET },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
  {
    name: "長尺基準（60秒）",
    note: "60秒前後の長尺シーケンス向け既定目標（保護対象）。",
    favorite: false,
    builtIn: true,
    profile: "long_form",
    budgets: { ...DEFAULT_LONG_FORM_CACHE_BUDGET },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
];

const BUILT_IN_NAME_SET = new Set([
  ...BUILT_IN_CACHE_RECIPES.map((r) => r.name.trim().toLowerCase()),
  "短尺基準",
  "長尺基準",
]);

export function isBuiltInCacheRecipeName(name: string): boolean {
  return BUILT_IN_NAME_SET.has(name.trim().toLowerCase());
}

/**
 * Removes ASCII control characters (0x00–0x1F, 0x7F) using a char-code loop
 * so linter rules banning control-character regexes stay clean.
 */
export function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Ensures UI labels and exports never leak local absolute file paths.
 */
export function stripAbsolutePathsFromLabel(raw: string): string {
  const cleaned = stripControlChars(raw).trim();
  if (!cleaned) return "";
  if (
    /^file:\/\//i.test(cleaned) ||
    /^\/(?:home|Users|tmp|var|opt|etc|mnt|media|root)\//.test(cleaned) ||
    /^[A-Za-z]:\\/.test(cleaned)
  ) {
    const parts = cleaned.split(/[\\/]/).filter(Boolean);
    const tail = parts[parts.length - 1] ?? "";
    return tail && !/^[A-Za-z]:$/.test(tail) ? tail : "（ローカル素材）";
  }
  return cleaned
    .replace(/file:\/\/\S+/gi, "（ローカル素材）")
    .replace(/\/(?:home|Users|tmp|var|opt|etc|mnt|media|root)\/\S+/g, "（ローカル素材）")
    .replace(/[A-Za-z]:\\[^\s,;"|]+/g, "（ローカル素材）");
}

function sanitizeText(raw: unknown, maxLen: number): { value: string; adjusted: boolean } {
  if (typeof raw !== "string") {
    return { value: "", adjusted: raw !== undefined && raw !== null };
  }
  const stripped = stripAbsolutePathsFromLabel(raw);
  const sliced = stripped.length > maxLen ? stripped.slice(0, maxLen) : stripped;
  const adjusted = stripped !== raw.trim() || sliced !== stripped;
  return { value: sliced, adjusted };
}

function normalizeInt(
  raw: unknown,
  spec: { readonly min: number; readonly max: number; readonly fallback: number },
): { value: number; adjusted: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: spec.fallback, adjusted: true };
  }
  const clamped = Math.max(spec.min, Math.min(spec.max, Math.round(raw)));
  return { value: clamped, adjusted: Math.abs(clamped - raw) > 1e-9 };
}

function normalizeRatio(
  raw: unknown,
  spec: { readonly min: number; readonly max: number; readonly fallback: number },
): { value: number; adjusted: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: spec.fallback, adjusted: true };
  }
  const clamped = Math.max(spec.min, Math.min(spec.max, raw));
  const rounded = Math.round(clamped * 100) / 100;
  return { value: rounded, adjusted: Math.abs(rounded - raw) > 1e-9 };
}

export function normalizeCacheBudgets(
  input: unknown,
  fallback: CacheBudgetThresholds = DEFAULT_SHORT_FORM_CACHE_BUDGET,
): CacheNormalizedBudgetsResult {
  const obj = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const wait = normalizeInt(obj.maxDisplayWaitMs, {
    ...CACHE_BUDGET_LIMITS.maxDisplayWaitMs,
    fallback: fallback.maxDisplayWaitMs,
  });
  const drops = normalizeInt(obj.maxDroppedFrames, {
    ...CACHE_BUDGET_LIMITS.maxDroppedFrames,
    fallback: fallback.maxDroppedFrames,
  });
  const mem = normalizeInt(obj.maxPeakMemoryMb, {
    ...CACHE_BUDGET_LIMITS.maxPeakMemoryMb,
    fallback: fallback.maxPeakMemoryMb,
  });
  const exp = normalizeInt(obj.maxExportDurationMs, {
    ...CACHE_BUDGET_LIMITS.maxExportDurationMs,
    fallback: fallback.maxExportDurationMs,
  });
  const hit = normalizeRatio(obj.minCacheHitRatioAfterEdit, {
    ...CACHE_BUDGET_LIMITS.minCacheHitRatioAfterEdit,
    fallback: fallback.minCacheHitRatioAfterEdit,
  });
  const reqImprove =
    typeof obj.requireWaitImprovement === "boolean"
      ? obj.requireWaitImprovement
      : fallback.requireWaitImprovement;

  const adjustedCount =
    (wait.adjusted ? 1 : 0) +
    (drops.adjusted ? 1 : 0) +
    (mem.adjusted ? 1 : 0) +
    (exp.adjusted ? 1 : 0) +
    (hit.adjusted ? 1 : 0) +
    (obj.requireWaitImprovement !== undefined && typeof obj.requireWaitImprovement !== "boolean"
      ? 1
      : 0);

  return {
    budgets: {
      maxDisplayWaitMs: wait.value,
      maxDroppedFrames: drops.value,
      maxPeakMemoryMb: mem.value,
      maxExportDurationMs: exp.value,
      minCacheHitRatioAfterEdit: hit.value,
      requireWaitImprovement: reqImprove,
    },
    adjustedCount,
  };
}

export function formatBudgetSummary(budgets: CacheBudgetThresholds): string {
  return `待ち<=${budgets.maxDisplayWaitMs}ms / コマ落ち<=${budgets.maxDroppedFrames} / メモリ<=${budgets.maxPeakMemoryMb}MB / 書出<=${budgets.maxExportDurationMs}ms / 再利用>=${Math.round(budgets.minCacheHitRatioAfterEdit * 100)}%`;
}

function getStorageSafe(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

export function loadCustomCacheRecipes(storageOverride?: Storage | null): CacheRecipeLoadResult {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return { recipes: [], recovered: false };
  try {
    const raw = storage.getItem(PREVIEW_CACHE_RECIPES_STORAGE_KEY);
    if (!raw) return { recipes: [], recovered: false };
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      storage.removeItem(PREVIEW_CACHE_RECIPES_STORAGE_KEY);
      return { recipes: [], recovered: true };
    }
    const result: CacheBudgetRecipe[] = [];
    const seen = new Set<string>(BUILT_IN_NAME_SET);
    let recovered = false;
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) {
        recovered = true;
        continue;
      }
      const rec = item as Record<string, unknown>;
      const nameClean = sanitizeText(rec.name, 48);
      if (!nameClean.value) {
        recovered = true;
        continue;
      }
      const lower = nameClean.value.toLowerCase();
      if (seen.has(lower)) {
        recovered = true;
        continue;
      }
      seen.add(lower);
      const profile: CacheBenchmarkProfile =
        rec.profile === "long_form" ? "long_form" : "short_form";
      if (
        rec.profile !== undefined &&
        rec.profile !== "short_form" &&
        rec.profile !== "long_form"
      ) {
        recovered = true;
      }
      const fallback =
        profile === "long_form" ? DEFAULT_LONG_FORM_CACHE_BUDGET : DEFAULT_SHORT_FORM_CACHE_BUDGET;
      const noteClean = sanitizeText(rec.note ?? "", 160);
      const norm = normalizeCacheBudgets(rec.budgets, fallback);
      if (nameClean.adjusted || noteClean.adjusted || norm.adjustedCount > 0) {
        recovered = true;
      }
      const updatedAt =
        typeof rec.updatedAtIso === "string" && rec.updatedAtIso.trim()
          ? stripControlChars(rec.updatedAtIso).trim().slice(0, 40)
          : new Date().toISOString();
      result.push({
        name: nameClean.value,
        note: noteClean.value,
        favorite: rec.favorite === true,
        builtIn: false,
        profile,
        budgets: norm.budgets,
        updatedAtIso: updatedAt,
      });
    }
    return { recipes: result, recovered };
  } catch {
    try {
      storage.removeItem(PREVIEW_CACHE_RECIPES_STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return { recipes: [], recovered: true };
  }
}

export function saveCustomCacheRecipes(
  recipes: readonly CacheBudgetRecipe[],
  storageOverride?: Storage | null,
): void {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return;
  try {
    const clean = recipes
      .filter((r) => !r.builtIn && !isBuiltInCacheRecipeName(r.name))
      .map((r) => ({
        name: sanitizeText(r.name, 48).value,
        note: sanitizeText(r.note, 160).value,
        favorite: r.favorite === true,
        profile: r.profile,
        budgets: normalizeCacheBudgets(r.budgets).budgets,
        updatedAtIso: r.updatedAtIso,
      }));
    storage.setItem(PREVIEW_CACHE_RECIPES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota / private browsing errors.
  }
}

export function listAllCacheRecipes(
  customRecipes: readonly CacheBudgetRecipe[],
): readonly CacheBudgetRecipe[] {
  const customs = [...customRecipes]
    .filter((r) => !r.builtIn && !isBuiltInCacheRecipeName(r.name))
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.updatedAtIso.localeCompare(a.updatedAtIso);
    });
  return [
    ...customs.filter((r) => r.favorite),
    ...customs.filter((r) => !r.favorite),
    ...BUILT_IN_CACHE_RECIPES,
  ];
}

export function filterCacheRecipes(
  recipes: readonly CacheBudgetRecipe[],
  query: string,
): readonly CacheBudgetRecipe[] {
  const q = stripControlChars(query).trim().toLowerCase();
  const base = !q
    ? recipes
    : recipes.filter((r) => r.name.toLowerCase().includes(q) || r.note.toLowerCase().includes(q));
  return [...base].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return b.updatedAtIso.localeCompare(a.updatedAtIso);
  });
}

export function upsertCustomCacheRecipe(
  existing: readonly CacheBudgetRecipe[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly profile: CacheBenchmarkProfile;
    readonly budgets: unknown;
    readonly favorite?: boolean;
  },
): CacheRecipeMutationResult {
  const nameClean = sanitizeText(input.name, 48);
  if (!nameClean.value) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "診断基準名を入力してください。",
    };
  }
  if (isBuiltInCacheRecipeName(nameClean.value)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${nameClean.value}」は保護対象の既定基準と同名のため上書き・保存できません。`,
    };
  }
  const fallback =
    input.profile === "long_form"
      ? DEFAULT_LONG_FORM_CACHE_BUDGET
      : DEFAULT_SHORT_FORM_CACHE_BUDGET;
  const noteClean = sanitizeText(input.note, 160);
  const norm = normalizeCacheBudgets(input.budgets, fallback);
  const adjustedCount =
    norm.adjustedCount + (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);
  const nowIso = new Date().toISOString();
  const lower = nameClean.value.toLowerCase();
  const existingIdx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);

  if (existingIdx >= 0) {
    const prev = existing[existingIdx];
    const updated: CacheBudgetRecipe = {
      name: nameClean.value,
      note: noteClean.value,
      favorite: input.favorite ?? prev.favorite,
      builtIn: false,
      profile: input.profile,
      budgets: norm.budgets,
      updatedAtIso: nowIso,
    };
    return {
      ok: true,
      recipes: existing.map((r, i) => (i === existingIdx ? updated : r)),
      adjustedCount,
      messageJa:
        adjustedCount > 0
          ? `自作基準「${nameClean.value}」を更新しました（安全補正 ${adjustedCount} 件）。`
          : `自作基準「${nameClean.value}」を更新しました。`,
    };
  }

  const created: CacheBudgetRecipe = {
    name: nameClean.value,
    note: noteClean.value,
    favorite: input.favorite ?? false,
    builtIn: false,
    profile: input.profile,
    budgets: norm.budgets,
    updatedAtIso: nowIso,
  };
  return {
    ok: true,
    recipes: [created, ...existing],
    adjustedCount,
    messageJa:
      adjustedCount > 0
        ? `自作基準「${nameClean.value}」を保存しました（安全補正 ${adjustedCount} 件）。`
        : `自作基準「${nameClean.value}」を保存しました。`,
  };
}

export function toggleFavoriteCacheRecipe(
  existing: readonly CacheBudgetRecipe[],
  name: string,
): CacheRecipeMutationResult {
  const lower = name.trim().toLowerCase();
  if (isBuiltInCacheRecipeName(lower)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "既定基準は保護対象のため編集できません。",
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "対象の自作基準が見つかりませんでした。",
    };
  }
  const nextFav = !existing[idx].favorite;
  const next = existing.map((r, i) =>
    i === idx ? { ...r, favorite: nextFav, updatedAtIso: new Date().toISOString() } : r,
  );
  return {
    ok: true,
    recipes: next,
    adjustedCount: 0,
    messageJa: nextFav
      ? `「${existing[idx].name}」を★お気に入りに登録し、一覧先頭へ固定しました。`
      : `「${existing[idx].name}」のお気に入り固定を解除しました。`,
  };
}

export function deleteCustomCacheRecipe(
  existing: readonly CacheBudgetRecipe[],
  name: string,
): CacheRecipeMutationResult {
  const lower = name.trim().toLowerCase();
  if (isBuiltInCacheRecipeName(lower)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${name.trim()}」は保護対象の既定基準のため削除できません。`,
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "削除対象の自作基準が見つかりませんでした。",
    };
  }
  const targetName = existing[idx].name;
  return {
    ok: true,
    recipes: existing.filter((_, i) => i !== idx),
    adjustedCount: 0,
    messageJa: `自作基準「${targetName}」を削除しました。`,
  };
}

export function formatCacheTimeRangeLabel(startMs: number, endMs: number): string {
  const fmt = (ms: number) => {
    const totalSec = Math.max(0, Math.floor(ms / 1_000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  };
  return `${fmt(startMs)} – ${fmt(endMs)}`;
}

export function classifyCacheSegmentStatus(
  seg: PreviewCacheSegmentStatus,
  invalidatedSet: ReadonlySet<number>,
): Exclude<CacheSegmentFilter, "all"> {
  if (invalidatedSet.has(seg.index) || seg.state === "error") {
    return "invalidated";
  }
  if (seg.state === "ready") {
    return "ready";
  }
  return "uncached";
}

export function segmentStateDisplayLabel(
  seg: PreviewCacheSegmentStatus,
  invalidatedSet: ReadonlySet<number>,
): string {
  if (seg.state === "ready" && !invalidatedSet.has(seg.index)) return "キャッシュ済（ヒット）";
  if (seg.state === "rendering") return "再生成中";
  if (seg.state === "error") return "再生成エラー";
  if (invalidatedSet.has(seg.index)) return "再生成対象（無効化）";
  return "未キャッシュ";
}

export function formatSafeSegmentSourceLabel(dep?: SegmentSourceDependency): string {
  if (!dep || dep.sourceLabels.length === 0) return "背景のみ";
  const cleaned = dep.sourceLabels.map(stripAbsolutePathsFromLabel).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join(" / ") : "背景のみ";
}

export function filterCacheSegments(
  segments: readonly PreviewCacheSegmentStatus[],
  dependencies: readonly SegmentSourceDependency[],
  invalidatedSet: ReadonlySet<number>,
  query: string,
  statusFilter: CacheSegmentFilter,
): readonly PreviewCacheSegmentStatus[] {
  const q = stripControlChars(query).trim().toLowerCase();
  return segments.filter((seg) => {
    if (
      statusFilter !== "all" &&
      classifyCacheSegmentStatus(seg, invalidatedSet) !== statusFilter
    ) {
      return false;
    }
    if (!q) return true;
    const dep = dependencies[seg.index];
    const sourceText = formatSafeSegmentSourceLabel(dep).toLowerCase();
    const rangeText = formatCacheTimeRangeLabel(seg.startMs, seg.endMs).toLowerCase();
    const compactRange = rangeText.replaceAll(" – ", "-");
    const numText = `区間 ${seg.index + 1}`;
    return (
      sourceText.includes(q) ||
      rangeText.includes(q) ||
      compactRange.includes(q) ||
      numText.includes(q)
    );
  });
}

function neutralizeFormulaPrefix(text: string): string {
  if (text.length === 0) return text;
  const first = text[0];
  if (
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r"
  ) {
    return `'${text}`;
  }
  return text;
}

export function escapeCsvCell(raw: string | number | null | undefined): string {
  const base = raw === null || raw === undefined ? "" : stripControlChars(String(raw));
  const safe = neutralizeFormulaPrefix(base);
  if (safe.includes(",") || safe.includes('"') || safe.includes("\n") || safe.includes("\r")) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildCacheDiagnosticsExportPayload(input: {
  readonly plan: PreviewCachePlan | null;
  readonly activeProfile: CacheBenchmarkProfile;
  readonly activeRecipeName: string | null;
  readonly overallVerdictLabelJa: string;
  readonly staleCount: number;
  readonly hitRatioPercent: number;
  readonly metricRows: readonly CacheExportMetricRow[];
  readonly segments: readonly PreviewCacheSegmentStatus[];
  readonly dependencies: readonly SegmentSourceDependency[];
  readonly invalidatedSet: ReadonlySet<number>;
  readonly customRecipes: readonly CacheBudgetRecipe[];
  readonly exportedAtIso?: string;
}): CacheDiagnosticsExportPayload {
  const cleanLabel = (s: string, max: number) => sanitizeText(s, max).value;
  return {
    schema: PREVIEW_CACHE_EXPORT_SCHEMA,
    version: PREVIEW_CACHE_EXPORT_VERSION,
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    activeProfileLabelJa:
      input.activeProfile === "long_form" ? "長尺基準（60秒）" : "短尺基準（10秒）",
    activeRecipeLabelJa: input.activeRecipeName
      ? cleanLabel(input.activeRecipeName, 48)
      : input.activeProfile === "long_form"
        ? "長尺基準（60秒）"
        : "短尺基準（10秒）",
    overallVerdictLabelJa: cleanLabel(input.overallVerdictLabelJa, 48),
    staleCount: Math.max(0, Math.round(input.staleCount)),
    resolutionLabelJa: input.plan
      ? `${input.plan.width}×${input.plan.height} / ${input.plan.fps}fps / ${(input.plan.totalDurationMs / 1_000).toFixed(1)}秒`
      : "未計測",
    hitRatioPercent: Math.round(input.hitRatioPercent * 10) / 10,
    metrics: input.metricRows.map((m) => ({
      labelJa: cleanLabel(m.labelJa, 40),
      beforeDisplay: cleanLabel(m.beforeDisplay, 24),
      afterDisplay: cleanLabel(m.afterDisplay, 24),
      budgetDisplay: cleanLabel(m.budgetDisplay, 32),
      statusLabelJa: cleanLabel(m.statusLabelJa, 16),
    })),
    segmentTotalCount: input.plan?.segments.length ?? 0,
    segments: input.segments.map((seg) => ({
      segmentNumber: seg.index + 1,
      timeRange: formatCacheTimeRangeLabel(seg.startMs, seg.endMs),
      sourceLabel: formatSafeSegmentSourceLabel(input.dependencies[seg.index]),
      includesCompoundClip: Boolean(input.dependencies[seg.index]?.includesCompoundClip),
      stateLabelJa: segmentStateDisplayLabel(seg, input.invalidatedSet),
    })),
    recipes: input.customRecipes
      .filter((r) => !r.builtIn && !isBuiltInCacheRecipeName(r.name))
      .map((r) => ({
        name: cleanLabel(r.name, 48),
        note: cleanLabel(r.note, 160),
        favorite: r.favorite === true,
        profile: r.profile,
        budgets: normalizeCacheBudgets(r.budgets).budgets,
      })),
  };
}

export function exportCacheDiagnosticsMarkdown(payload: CacheDiagnosticsExportPayload): string {
  const lines: string[] = [
    "# プレビューキャッシュ整合・性能診断レポート",
    "",
    `- 総合判定: ${payload.overallVerdictLabelJa}`,
    `- 適用基準: ${payload.activeRecipeLabelJa}（${payload.activeProfileLabelJa}）`,
    `- 古い絵検出: ${payload.staleCount} コマ`,
    `- 再生解像度・速度: ${payload.resolutionLabelJa}`,
    `- 再利用率: ${payload.hitRatioPercent.toFixed(1)}%`,
    `- 出力日時: ${payload.exportedAtIso}`,
    "",
    "## 5 指標比較",
    "",
    "| 評価指標 | 修正前 | 修正後 | 目標上限 | 判定 |",
    "| --- | --- | --- | --- | --- |",
  ];

  for (const m of payload.metrics) {
    lines.push(
      `| ${m.labelJa} | ${m.beforeDisplay} | ${m.afterDisplay} | ${m.budgetDisplay} | ${m.statusLabelJa} |`,
    );
  }

  lines.push("", `## 自作診断基準（${payload.recipes.length}件）`, "");
  if (payload.recipes.length === 0) {
    lines.push("- 登録なし");
  } else {
    for (const r of payload.recipes) {
      const star = r.favorite ? "★ " : "";
      lines.push(
        `- ${star}${r.name}（${r.profile === "long_form" ? "長尺" : "短尺"}）: ${formatBudgetSummary(r.budgets)}${r.note ? ` — ${r.note}` : ""}`,
      );
    }
  }

  lines.push(
    "",
    `## 区間ごとのキャッシュ状態（${payload.segments.length} / ${payload.segmentTotalCount} 区間）`,
    "",
    "| 区間 | 時刻 | 使用素材 | 複合クリップ | 状態 |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const seg of payload.segments) {
    lines.push(
      `| 区間 ${seg.segmentNumber} | ${seg.timeRange} | ${seg.sourceLabel} | ${seg.includesCompoundClip ? "あり" : "—"} | ${seg.stateLabelJa} |`,
    );
  }

  return lines.join("\n");
}

export function exportCacheDiagnosticsCsv(payload: CacheDiagnosticsExportPayload): string {
  const header = [
    "総合判定",
    "適用基準",
    "再利用率(%)",
    "区間",
    "時刻",
    "使用素材",
    "複合クリップ",
    "状態",
  ]
    .map(escapeCsvCell)
    .join(",");

  const body = payload.segments.map((seg) =>
    [
      payload.overallVerdictLabelJa,
      payload.activeRecipeLabelJa,
      payload.hitRatioPercent.toFixed(1),
      `区間 ${seg.segmentNumber}`,
      seg.timeRange,
      seg.sourceLabel,
      seg.includesCompoundClip ? "あり" : "なし",
      seg.stateLabelJa,
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  return `${CSV_UTF8_BOM}${[header, ...body].join("\n")}`;
}

export function exportCacheDiagnosticsJson(payload: CacheDiagnosticsExportPayload): string {
  return JSON.stringify(payload, null, 2);
}

export function exportCacheDiagnosticsByFormat(
  payload: CacheDiagnosticsExportPayload,
  format: CacheExportFormat,
): string {
  switch (format) {
    case "csv":
      return exportCacheDiagnosticsCsv(payload);
    case "json":
      return exportCacheDiagnosticsJson(payload);
    default:
      return exportCacheDiagnosticsMarkdown(payload);
  }
}

function buildUniqueRecipeName(baseName: string, takenLower: Set<string>): string {
  const trimmed = baseName.slice(0, 40).trim() || "取込基準";
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${trimmed} (${idx})`;
    if (!takenLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    idx += 1;
  }
  return `${trimmed} (別名)`;
}

export function importCacheDiagnosticsJson(
  rawText: string,
  existingCustomRecipes: readonly CacheBudgetRecipe[],
  policy: CacheDuplicatePolicy,
): CacheJsonImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "取り込む JSON が空です。内容を確認してください。",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa:
        "JSON の形式が破損しているため取り込みを中止しました（既存データは維持されます）。",
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "JSON ルートがオブジェクト形式ではありません。",
    };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== PREVIEW_CACHE_EXPORT_SCHEMA || obj.version !== PREVIEW_CACHE_EXPORT_VERSION) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "プレビューキャッシュ診断パックの形式（schema / version）と一致しません。",
    };
  }

  if (!Array.isArray(obj.recipes)) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "取り込み対象の自作診断基準一覧（recipes）が見つかりません。",
    };
  }

  const next = [...existingCustomRecipes];
  const takenLower = new Set<string>(BUILT_IN_NAME_SET);
  for (const r of next) {
    takenLower.add(r.name.trim().toLowerCase());
  }

  let importedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let protectedCount = 0;
  let adjustedCount = 0;
  const nowIso = new Date().toISOString();

  for (const item of obj.recipes) {
    if (typeof item !== "object" || item === null) {
      skippedCount += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const nameClean = sanitizeText(rec.name, 48);
    if (!nameClean.value) {
      skippedCount += 1;
      continue;
    }
    const noteClean = sanitizeText(rec.note ?? "", 160);
    const profile: CacheBenchmarkProfile = rec.profile === "long_form" ? "long_form" : "short_form";
    const profileAdjusted =
      rec.profile !== undefined && rec.profile !== "short_form" && rec.profile !== "long_form"
        ? 1
        : 0;
    const fallback =
      profile === "long_form" ? DEFAULT_LONG_FORM_CACHE_BUDGET : DEFAULT_SHORT_FORM_CACHE_BUDGET;
    const norm = normalizeCacheBudgets(rec.budgets, fallback);
    adjustedCount +=
      norm.adjustedCount +
      profileAdjusted +
      (nameClean.adjusted ? 1 : 0) +
      (noteClean.adjusted ? 1 : 0);

    const lower = nameClean.value.toLowerCase();
    const hitsBuiltIn = isBuiltInCacheRecipeName(lower);
    const existingIdx = next.findIndex((r) => r.name.trim().toLowerCase() === lower);

    if (hitsBuiltIn) {
      if (policy === "rename") {
        const uniqueName = buildUniqueRecipeName(nameClean.value, takenLower);
        takenLower.add(uniqueName.toLowerCase());
        next.unshift({
          name: uniqueName,
          note: noteClean.value,
          favorite: rec.favorite === true,
          builtIn: false,
          profile,
          budgets: norm.budgets,
          updatedAtIso: nowIso,
        });
        renamedCount += 1;
        importedCount += 1;
      } else {
        protectedCount += 1;
        skippedCount += 1;
      }
      continue;
    }

    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        next[existingIdx] = {
          name: nameClean.value,
          note: noteClean.value,
          favorite: rec.favorite === true,
          builtIn: false,
          profile,
          budgets: norm.budgets,
          updatedAtIso: nowIso,
        };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = buildUniqueRecipeName(nameClean.value, takenLower);
      takenLower.add(uniqueName.toLowerCase());
      next.unshift({
        name: uniqueName,
        note: noteClean.value,
        favorite: rec.favorite === true,
        builtIn: false,
        profile,
        budgets: norm.budgets,
        updatedAtIso: nowIso,
      });
      renamedCount += 1;
      importedCount += 1;
      continue;
    }

    takenLower.add(lower);
    next.unshift({
      name: nameClean.value,
      note: noteClean.value,
      favorite: rec.favorite === true,
      builtIn: false,
      profile,
      budgets: norm.budgets,
      updatedAtIso: nowIso,
    });
    importedCount += 1;
  }

  const parts: string[] = [];
  if (importedCount > 0) parts.push(`新規 ${importedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (protectedCount > 0) parts.push(`既定保護 ${protectedCount}件`);
  if (adjustedCount > 0) parts.push(`安全補正 ${adjustedCount}件`);

  return {
    ok: true,
    recipes: next,
    importedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    protectedCount,
    adjustedCount,
    messageJa:
      parts.length > 0
        ? `JSON 取り込み完了：${parts.join("・")}。`
        : "取り込み対象の新しい診断基準はありませんでした。",
  };
}
