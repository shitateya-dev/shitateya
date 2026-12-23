import type { ProgressCutFilterMode } from "./productionProgressEngine";

export const PROGRESS_BENCHMARK_PACK_SCHEMA = "shitateya.progress-benchmark-pack" as const;
export const PROGRESS_BENCHMARK_PACK_VERSION = 1 as const;
export const MAX_BENCHMARK_HISTORY = 50;
export const MAX_BENCHMARK_NAME_LENGTH = 48;
export const MAX_BENCHMARK_MEMO_LENGTH = 160;
export const MAX_CUSTOM_BENCHMARKS = 100;

const BENCHMARK_STORAGE_PREFIX = "shitateya.storyboard.benchmarkPresets.v1.";

export const ALLOWED_BENCHMARK_FILTER_MODES: readonly ProgressCutFilterMode[] = [
  "all",
  "has_risk",
  "approved",
  "in_review",
  "changes_requested",
  "draft",
  "rough_board",
];

export const BENCHMARK_FILTER_LABELS: Readonly<Record<ProgressCutFilterMode, string>> = {
  all: "すべて",
  has_risk: "リスクあり",
  approved: "採用済み",
  in_review: "確認中",
  changes_requested: "差し戻し",
  draft: "作業中",
  rough_board: "仮絵残存",
};

export interface ProgressBenchmarkValues {
  readonly targetDurationSeconds: string;
  readonly targetApprovalPercent: number;
  readonly targetFinalizedPercent: number;
  readonly maxOpenAnnotations: number;
  readonly defaultFilterMode: ProgressCutFilterMode;
}

export interface ProgressBenchmarkPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly values: ProgressBenchmarkValues;
  readonly updatedAt: string;
}

export type BenchmarkDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface ProgressBenchmarkHistory {
  readonly past: readonly ProgressBenchmarkValues[];
  readonly present: ProgressBenchmarkValues;
  readonly future: readonly ProgressBenchmarkValues[];
}

export interface ProgressBenchmarkCompareSlot {
  readonly values: ProgressBenchmarkValues;
  readonly capturedAt: string;
}

export interface ProgressBenchmarkDiffItem {
  readonly key: keyof ProgressBenchmarkValues;
  readonly label: string;
  readonly valueA: string;
  readonly valueB: string;
  readonly changed: boolean;
}

export interface ProgressBenchmarkPackEntry {
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly values: ProgressBenchmarkValues;
}

export interface ProgressBenchmarkPackV1 {
  readonly schema: typeof PROGRESS_BENCHMARK_PACK_SCHEMA;
  readonly version: typeof PROGRESS_BENCHMARK_PACK_VERSION;
  readonly exportedAt: string;
  readonly presets: readonly ProgressBenchmarkPackEntry[];
}

export interface BenchmarkAttainmentStatus {
  readonly approvalMet: boolean;
  readonly approvalDiff: number;
  readonly finalizedMet: boolean;
  readonly finalizedDiff: number;
  readonly annotationsMet: boolean;
  readonly annotationsExcess: number;
  readonly allMet: boolean;
}

export const DEFAULT_BENCHMARK_VALUES: ProgressBenchmarkValues = {
  targetDurationSeconds: "",
  targetApprovalPercent: 80,
  targetFinalizedPercent: 80,
  maxOpenAnnotations: 5,
  defaultFilterMode: "all",
};

export const BUILTIN_PROGRESS_BENCHMARKS: readonly ProgressBenchmarkPreset[] = [
  {
    id: "builtin-cm-15s",
    name: "15秒 CM・広告",
    memo: "完パケ納品前提の厳格基準（未解決修正0件・本番率100%）",
    favorite: false,
    builtin: true,
    values: {
      targetDurationSeconds: "15",
      targetApprovalPercent: 100,
      targetFinalizedPercent: 100,
      maxOpenAnnotations: 0,
      defaultFilterMode: "has_risk",
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "builtin-short-60s",
    name: "60秒 縦型ショート",
    memo: "SNS 配信向け標準基準（承認90%・本番85%・修正上限3件）",
    favorite: false,
    builtin: true,
    values: {
      targetDurationSeconds: "60",
      targetApprovalPercent: 90,
      targetFinalizedPercent: 85,
      maxOpenAnnotations: 3,
      defaultFilterMode: "all",
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "builtin-episode-24m",
    name: "24分 本編",
    memo: "長尺編集の中間点検基準（承認80%・本番70%・仮絵確認優先）",
    favorite: false,
    builtin: true,
    values: {
      targetDurationSeconds: "1440",
      targetApprovalPercent: 80,
      targetFinalizedPercent: 70,
      maxOpenAnnotations: 15,
      defaultFilterMode: "rough_board",
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const BUILTIN_ID_SET = new Set(BUILTIN_PROGRESS_BENCHMARKS.map((item) => item.id));

const INTERNAL_ID_LEAK_PATTERN =
  /\b(?:cut|ver|ann|wb|script|beat|scene|char|proj|preset|track|clip|node|layer)_[A-Za-z0-9_-]+\b/gi;
const LOCAL_PATH_LEAK_PATTERN =
  /(?:\/(?:home|Users|tmp|var|etc|opt|mnt|Volumes)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;

function getStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function getProgressBenchmarkStorageKey(projectId?: string | null): string {
  const normalized = projectId?.trim() || "__default__";
  return `${BENCHMARK_STORAGE_PREFIX}${normalized}`;
}

export function stripControlCharacters(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    }
  }
  return out;
}

export function sanitizeBenchmarkText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlCharacters(raw)
    .replace(LOCAL_PATH_LEAK_PATTERN, "")
    .replace(INTERNAL_ID_LEAK_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

export function hasInternalOrPathLeak(text: string): boolean {
  INTERNAL_ID_LEAK_PATTERN.lastIndex = 0;
  LOCAL_PATH_LEAK_PATTERN.lastIndex = 0;
  return INTERNAL_ID_LEAK_PATTERN.test(text) || LOCAL_PATH_LEAK_PATTERN.test(text);
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

export function normalizeTargetDurationString(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const str = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!str) return "";
  const parsed = Number(str);
  if (!Number.isFinite(parsed) || parsed <= 0) return "";
  const clamped = roundOneDecimal(Math.max(0.1, Math.min(86_400, parsed)));
  return Number.isInteger(clamped) ? String(clamped) : clamped.toFixed(1);
}

function clampPercent(raw: unknown, fallback: number): number {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return roundOneDecimal(Math.max(0, Math.min(100, num)));
}

function clampMaxOpenAnnotations(raw: unknown, fallback: number): number {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(999, Math.round(num)));
}

function normalizeFilterMode(raw: unknown, fallback: ProgressCutFilterMode): ProgressCutFilterMode {
  if (typeof raw === "string") {
    for (const mode of ALLOWED_BENCHMARK_FILTER_MODES) {
      if (mode === raw) return mode;
    }
  }
  return fallback;
}

export function sanitizeBenchmarkValues(
  raw: unknown,
  fallback: ProgressBenchmarkValues = DEFAULT_BENCHMARK_VALUES,
): ProgressBenchmarkValues {
  if (!raw || typeof raw !== "object") {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  return {
    targetDurationSeconds:
      "targetDurationSeconds" in obj
        ? normalizeTargetDurationString(obj.targetDurationSeconds)
        : fallback.targetDurationSeconds,
    targetApprovalPercent: clampPercent(obj.targetApprovalPercent, fallback.targetApprovalPercent),
    targetFinalizedPercent: clampPercent(
      obj.targetFinalizedPercent,
      fallback.targetFinalizedPercent,
    ),
    maxOpenAnnotations: clampMaxOpenAnnotations(
      obj.maxOpenAnnotations,
      fallback.maxOpenAnnotations,
    ),
    defaultFilterMode: normalizeFilterMode(obj.defaultFilterMode, fallback.defaultFilterMode),
  };
}

export function benchmarkValuesEqual(
  a: ProgressBenchmarkValues,
  b: ProgressBenchmarkValues,
): boolean {
  return (
    normalizeTargetDurationString(a.targetDurationSeconds) ===
      normalizeTargetDurationString(b.targetDurationSeconds) &&
    a.targetApprovalPercent === b.targetApprovalPercent &&
    a.targetFinalizedPercent === b.targetFinalizedPercent &&
    a.maxOpenAnnotations === b.maxOpenAnnotations &&
    a.defaultFilterMode === b.defaultFilterMode
  );
}

interface StoredBenchmarkPayload {
  readonly version: 1;
  readonly favoriteIds: readonly string[];
  readonly custom: readonly ProgressBenchmarkPreset[];
}

function mergeBuiltinsAndCustom(
  customList: readonly ProgressBenchmarkPreset[],
  favoriteIds: ReadonlySet<string>,
): ProgressBenchmarkPreset[] {
  const builtins = BUILTIN_PROGRESS_BENCHMARKS.map((item) => ({
    ...item,
    values: { ...item.values },
    favorite: favoriteIds.has(item.id),
    builtin: true,
  }));
  const seenIds = new Set<string>(BUILTIN_ID_SET);
  const custom: ProgressBenchmarkPreset[] = [];
  for (const item of customList) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    custom.push({
      ...item,
      values: { ...item.values },
      favorite: favoriteIds.has(item.id) || item.favorite,
      builtin: false,
    });
  }
  return [...builtins, ...custom];
}

function generateCustomId(existing: ReadonlySet<string>): string {
  let seq = 1;
  while (existing.has(`bm-${Date.now().toString(36)}-${seq}`)) {
    seq += 1;
  }
  return `bm-${Date.now().toString(36)}-${seq}`;
}

export function loadProgressBenchmarks(
  projectId?: string | null,
  explicitStorage?: Storage | null,
): ProgressBenchmarkPreset[] {
  const storage = getStorage(explicitStorage);
  if (!storage) {
    return mergeBuiltinsAndCustom([], new Set());
  }
  try {
    const raw = storage.getItem(getProgressBenchmarkStorageKey(projectId));
    if (!raw) {
      return mergeBuiltinsAndCustom([], new Set());
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return mergeBuiltinsAndCustom([], new Set());
    }
    const obj = parsed as Record<string, unknown>;
    const favoriteIds = new Set<string>();
    if (Array.isArray(obj.favoriteIds)) {
      for (const id of obj.favoriteIds) {
        if (typeof id === "string" && id.trim().length > 0 && id.length <= 80) {
          favoriteIds.add(id.trim());
        }
      }
    }
    const custom: ProgressBenchmarkPreset[] = [];
    if (Array.isArray(obj.custom)) {
      for (const entry of obj.custom) {
        if (custom.length >= MAX_CUSTOM_BENCHMARKS) break;
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const name = sanitizeBenchmarkText(rec.name, MAX_BENCHMARK_NAME_LENGTH);
        if (!name) continue;
        const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!rawId || BUILTIN_ID_SET.has(rawId) || rawId.length > 80) continue;
        custom.push({
          id: rawId,
          name,
          memo: sanitizeBenchmarkText(rec.memo, MAX_BENCHMARK_MEMO_LENGTH),
          favorite: Boolean(rec.favorite) || favoriteIds.has(rawId),
          builtin: false,
          values: sanitizeBenchmarkValues(rec.values),
          updatedAt:
            typeof rec.updatedAt === "string" && rec.updatedAt.trim()
              ? rec.updatedAt.trim()
              : new Date(0).toISOString(),
        });
      }
    }
    return mergeBuiltinsAndCustom(custom, favoriteIds);
  } catch {
    return mergeBuiltinsAndCustom([], new Set());
  }
}

export function saveProgressBenchmarks(
  projectId: string | null | undefined,
  presets: readonly ProgressBenchmarkPreset[],
  explicitStorage?: Storage | null,
): void {
  const storage = getStorage(explicitStorage);
  if (!storage) return;
  const favoriteIds = presets.filter((item) => item.favorite).map((item) => item.id);
  const custom = presets
    .filter((item) => !item.builtin && !BUILTIN_ID_SET.has(item.id))
    .slice(0, MAX_CUSTOM_BENCHMARKS)
    .map((item) => ({
      ...item,
      name: sanitizeBenchmarkText(item.name, MAX_BENCHMARK_NAME_LENGTH),
      memo: sanitizeBenchmarkText(item.memo, MAX_BENCHMARK_MEMO_LENGTH),
      values: sanitizeBenchmarkValues(item.values),
      builtin: false,
    }));
  const payload: StoredBenchmarkPayload = {
    version: 1,
    favoriteIds,
    custom,
  };
  try {
    storage.setItem(getProgressBenchmarkStorageKey(projectId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode failures safely.
  }
}

export function saveCustomBenchmark(
  presets: readonly ProgressBenchmarkPreset[],
  input: {
    name: string;
    memo?: string;
    favorite?: boolean;
    values: ProgressBenchmarkValues;
  },
): {
  presets: ProgressBenchmarkPreset[];
  saved: ProgressBenchmarkPreset | null;
  error?: string;
} {
  const name = sanitizeBenchmarkText(input.name, MAX_BENCHMARK_NAME_LENGTH);
  if (!name) {
    return {
      presets: [...presets],
      saved: null,
      error: "プロフィール名を入力してください",
    };
  }
  const memo = sanitizeBenchmarkText(input.memo ?? "", MAX_BENCHMARK_MEMO_LENGTH);
  const values = sanitizeBenchmarkValues(input.values);
  const existingCustomCount = presets.filter((p) => !p.builtin).length;
  const existingIds = new Set(presets.map((p) => p.id));
  const now = new Date().toISOString();

  const matchingCustom = presets.find(
    (p) => !p.builtin && p.name.toLowerCase() === name.toLowerCase(),
  );
  if (matchingCustom) {
    const updated: ProgressBenchmarkPreset = {
      ...matchingCustom,
      name,
      memo,
      favorite: input.favorite ?? matchingCustom.favorite,
      values,
      updatedAt: now,
    };
    return {
      presets: presets.map((p) => (p.id === matchingCustom.id ? updated : p)),
      saved: updated,
    };
  }

  if (existingCustomCount >= MAX_CUSTOM_BENCHMARKS) {
    return {
      presets: [...presets],
      saved: null,
      error: `独自プロフィールは最大 ${MAX_CUSTOM_BENCHMARKS} 件まで保存できます`,
    };
  }

  const created: ProgressBenchmarkPreset = {
    id: generateCustomId(existingIds),
    name,
    memo,
    favorite: Boolean(input.favorite),
    builtin: false,
    values,
    updatedAt: now,
  };
  return {
    presets: [...presets, created],
    saved: created,
  };
}

export function deleteCustomBenchmark(
  presets: readonly ProgressBenchmarkPreset[],
  id: string,
): {
  presets: ProgressBenchmarkPreset[];
  deleted: boolean;
  error?: string;
} {
  const target = presets.find((item) => item.id === id);
  if (!target) {
    return { presets: [...presets], deleted: false, error: "対象のプロフィールが見つかりません" };
  }
  if (target.builtin || BUILTIN_ID_SET.has(target.id)) {
    return {
      presets: [...presets],
      deleted: false,
      error: "組み込みの既定プロフィールは削除できません",
    };
  }
  return {
    presets: presets.filter((item) => item.id !== id),
    deleted: true,
  };
}

export function toggleBenchmarkFavorite(
  presets: readonly ProgressBenchmarkPreset[],
  id: string,
): ProgressBenchmarkPreset[] {
  return presets.map((item) => (item.id === id ? { ...item, favorite: !item.favorite } : item));
}

export function filterAndSortBenchmarks(
  presets: readonly ProgressBenchmarkPreset[],
  query: string,
): ProgressBenchmarkPreset[] {
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = normalizedQuery
    ? presets.filter(
        (item) =>
          item.name.toLowerCase().includes(normalizedQuery) ||
          item.memo.toLowerCase().includes(normalizedQuery),
      )
    : [...presets];

  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    return a.name.localeCompare(b.name, "ja");
  });
}

export function createBenchmarkHistory(initial: ProgressBenchmarkValues): ProgressBenchmarkHistory {
  return {
    past: [],
    present: sanitizeBenchmarkValues(initial),
    future: [],
  };
}

export function pushBenchmarkHistory(
  history: ProgressBenchmarkHistory,
  nextRaw: ProgressBenchmarkValues,
): ProgressBenchmarkHistory {
  const next = sanitizeBenchmarkValues(nextRaw);
  if (benchmarkValuesEqual(history.present, next)) {
    return history;
  }
  const nextPast = [...history.past, history.present];
  const trimmedPast =
    nextPast.length > MAX_BENCHMARK_HISTORY
      ? nextPast.slice(nextPast.length - MAX_BENCHMARK_HISTORY)
      : nextPast;
  return {
    past: trimmedPast,
    present: next,
    future: [],
  };
}

export function undoBenchmarkHistory(history: ProgressBenchmarkHistory): ProgressBenchmarkHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_BENCHMARK_HISTORY),
  };
}

export function redoBenchmarkHistory(history: ProgressBenchmarkHistory): ProgressBenchmarkHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present].slice(-MAX_BENCHMARK_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

function formatDurationValue(raw: string): string {
  const normalized = normalizeTargetDurationString(raw);
  return normalized ? `${normalized}秒` : "未設定";
}

export function compareBenchmarks(
  a: ProgressBenchmarkValues,
  b: ProgressBenchmarkValues,
): {
  diffCount: number;
  items: ProgressBenchmarkDiffItem[];
} {
  const items: ProgressBenchmarkDiffItem[] = [
    {
      key: "targetDurationSeconds",
      label: "目標尺",
      valueA: formatDurationValue(a.targetDurationSeconds),
      valueB: formatDurationValue(b.targetDurationSeconds),
      changed:
        normalizeTargetDurationString(a.targetDurationSeconds) !==
        normalizeTargetDurationString(b.targetDurationSeconds),
    },
    {
      key: "targetApprovalPercent",
      label: "目標承認率",
      valueA: `${a.targetApprovalPercent.toFixed(1)}%`,
      valueB: `${b.targetApprovalPercent.toFixed(1)}%`,
      changed: a.targetApprovalPercent !== b.targetApprovalPercent,
    },
    {
      key: "targetFinalizedPercent",
      label: "目標本番率",
      valueA: `${a.targetFinalizedPercent.toFixed(1)}%`,
      valueB: `${b.targetFinalizedPercent.toFixed(1)}%`,
      changed: a.targetFinalizedPercent !== b.targetFinalizedPercent,
    },
    {
      key: "maxOpenAnnotations",
      label: "未完了修正上限",
      valueA: `${a.maxOpenAnnotations}件`,
      valueB: `${b.maxOpenAnnotations}件`,
      changed: a.maxOpenAnnotations !== b.maxOpenAnnotations,
    },
    {
      key: "defaultFilterMode",
      label: "既定フィルタ",
      valueA: BENCHMARK_FILTER_LABELS[a.defaultFilterMode],
      valueB: BENCHMARK_FILTER_LABELS[b.defaultFilterMode],
      changed: a.defaultFilterMode !== b.defaultFilterMode,
    },
  ];
  return {
    diffCount: items.filter((item) => item.changed).length,
    items,
  };
}

export function evaluateBenchmarkAttainment(
  actual: {
    approvalRatePercent: number;
    finalizedRatePercent: number;
    unresolvedAnnotationCount: number;
  },
  target: ProgressBenchmarkValues,
): BenchmarkAttainmentStatus {
  const approvalDiff = roundOneDecimal(actual.approvalRatePercent - target.targetApprovalPercent);
  const finalizedDiff = roundOneDecimal(
    actual.finalizedRatePercent - target.targetFinalizedPercent,
  );
  const annotationsExcess = actual.unresolvedAnnotationCount - target.maxOpenAnnotations;
  const approvalMet = approvalDiff >= 0;
  const finalizedMet = finalizedDiff >= 0;
  const annotationsMet = annotationsExcess <= 0;
  return {
    approvalMet,
    approvalDiff,
    finalizedMet,
    finalizedDiff,
    annotationsMet,
    annotationsExcess,
    allMet: approvalMet && finalizedMet && annotationsMet,
  };
}

export function exportBenchmarkPackJson(presets: readonly ProgressBenchmarkPreset[]): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const customEntries: ProgressBenchmarkPackEntry[] = presets
    .filter((item) => !item.builtin && !BUILTIN_ID_SET.has(item.id))
    .map((item) => ({
      name: sanitizeBenchmarkText(item.name, MAX_BENCHMARK_NAME_LENGTH),
      memo: sanitizeBenchmarkText(item.memo, MAX_BENCHMARK_MEMO_LENGTH),
      favorite: Boolean(item.favorite),
      values: sanitizeBenchmarkValues(item.values),
    }))
    .filter((entry) => entry.name.length > 0);

  const pack: ProgressBenchmarkPackV1 = {
    schema: PROGRESS_BENCHMARK_PACK_SCHEMA,
    version: PROGRESS_BENCHMARK_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    presets: customEntries,
  };

  const warning =
    customEntries.length === 0
      ? "独自プロフィールが 0 件のため、空の基準パックになります。先にプロフィールを保存してください。"
      : null;

  return {
    json: JSON.stringify(pack, null, 2),
    customCount: customEntries.length,
    warning,
  };
}

function makeRenamedName(baseName: string, usedNamesLower: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const truncated = baseName.slice(0, Math.max(1, MAX_BENCHMARK_NAME_LENGTH - suffix.length));
    const candidate = `${truncated}${suffix}`;
    if (!usedNamesLower.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${baseName.slice(0, MAX_BENCHMARK_NAME_LENGTH - 4)} (取込)`;
}

export function importBenchmarkPackJson(
  rawJson: string,
  existingPresets: readonly ProgressBenchmarkPreset[],
  policy: BenchmarkDuplicatePolicy,
): {
  ok: boolean;
  presets: ProgressBenchmarkPreset[];
  imported: number;
  overwritten: number;
  skipped: number;
  renamed: number;
  error?: string;
} {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      skipped: 0,
      renamed: 0,
      error: "取り込む JSON を貼り付けるかファイルを選択してください",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      skipped: 0,
      renamed: 0,
      error: "JSON の形式が正しくありません",
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      skipped: 0,
      renamed: 0,
      error: "基準パックの構造が正しくありません",
    };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== PROGRESS_BENCHMARK_PACK_SCHEMA) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      skipped: 0,
      renamed: 0,
      error: "対応していない基準パック形式です",
    };
  }
  if (obj.version !== PROGRESS_BENCHMARK_PACK_VERSION) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      skipped: 0,
      renamed: 0,
      error: "対応していない基準パックのバージョンです",
    };
  }
  if (!Array.isArray(obj.presets)) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      skipped: 0,
      renamed: 0,
      error: "基準パック内のプロフィール一覧が不正です",
    };
  }

  let nextPresets = [...existingPresets];
  const existingIds = new Set(nextPresets.map((p) => p.id));
  const usedNamesLower = new Set(nextPresets.map((p) => p.name.toLowerCase()));
  let imported = 0;
  let overwritten = 0;
  let skipped = 0;
  let renamed = 0;
  const now = new Date().toISOString();

  for (const rawEntry of obj.presets) {
    if (!rawEntry || typeof rawEntry !== "object") {
      skipped += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const cleanName = sanitizeBenchmarkText(entry.name, MAX_BENCHMARK_NAME_LENGTH);
    if (!cleanName) {
      skipped += 1;
      continue;
    }
    const cleanMemo = sanitizeBenchmarkText(entry.memo, MAX_BENCHMARK_MEMO_LENGTH);
    const cleanValues = sanitizeBenchmarkValues(entry.values);
    const cleanFav = Boolean(entry.favorite);

    const existingIdx = nextPresets.findIndex(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase(),
    );

    if (existingIdx >= 0) {
      const existing = nextPresets[existingIdx];
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite" && !existing.builtin) {
        nextPresets[existingIdx] = {
          ...existing,
          name: cleanName,
          memo: cleanMemo,
          favorite: cleanFav,
          values: cleanValues,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      // Built-in profiles can never be overwritten — rename instead when overwriting a built-in name.
      const newName = makeRenamedName(cleanName, usedNamesLower);
      const customCount = nextPresets.filter((p) => !p.builtin).length;
      if (customCount >= MAX_CUSTOM_BENCHMARKS) {
        skipped += 1;
        continue;
      }
      const newId = generateCustomId(existingIds);
      existingIds.add(newId);
      usedNamesLower.add(newName.toLowerCase());
      nextPresets = [
        ...nextPresets,
        {
          id: newId,
          name: newName,
          memo: cleanMemo,
          favorite: cleanFav,
          builtin: false,
          values: cleanValues,
          updatedAt: now,
        },
      ];
      renamed += 1;
      continue;
    }

    const customCount = nextPresets.filter((p) => !p.builtin).length;
    if (customCount >= MAX_CUSTOM_BENCHMARKS) {
      skipped += 1;
      continue;
    }
    const newId = generateCustomId(existingIds);
    existingIds.add(newId);
    usedNamesLower.add(cleanName.toLowerCase());
    nextPresets = [
      ...nextPresets,
      {
        id: newId,
        name: cleanName,
        memo: cleanMemo,
        favorite: cleanFav,
        builtin: false,
        values: cleanValues,
        updatedAt: now,
      },
    ];
    imported += 1;
  }

  return {
    ok: true,
    presets: nextPresets,
    imported,
    overwritten,
    skipped,
    renamed,
  };
}

/** Neutralizes spreadsheet formula triggers (=, +, -, @, tab, CR) on a CSV cell. */
export function sanitizeCsvFormulaCell(raw: string): string {
  if (/^[\t\r=+\-@]/.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

function escapeCsvField(raw: string): string {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

function parseRfc4180Rows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;

  while (i < csv.length) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        cell += ch;
        i += 1;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i += 1;
    } else if (ch === "\r" && csv[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 2;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else {
      cell += ch;
      i += 1;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Re-serializes RFC4180 CSV with spreadsheet formula neutralization on every cell. */
export function neutralizeCsvForExport(csv: string): string {
  const rows = parseRfc4180Rows(csv);
  return rows
    .map((row) => row.map((cell) => escapeCsvField(sanitizeCsvFormulaCell(cell))).join(","))
    .join("\r\n");
}
