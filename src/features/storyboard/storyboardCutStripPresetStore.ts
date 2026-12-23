import type { CutReviewAnnotation } from "./cutReviewEngine";
import type { StoryboardCut } from "./storyboardEngine";

export const STRIP_PRESET_PACK_SCHEMA = "shitateya.storyboard-strip-preset-pack" as const;
export const STRIP_PRESET_PACK_VERSION = 1 as const;
export const MAX_STRIP_HISTORY = 50;
export const MAX_STRIP_PRESET_NAME_LENGTH = 48;
export const MAX_STRIP_PRESET_MEMO_LENGTH = 160;
export const MAX_STRIP_SEARCH_LENGTH = 64;
export const MAX_CUSTOM_STRIP_PRESETS = 100;
export const DEFAULT_STRIP_PRESET_STORAGE_KEY = "shitateya.storyboard.cutStripPresets.v1";

export type CutStripFilterMode =
  "all" | "has_annotations" | "rough_board" | "flashback" | "final_media";

export type CutStripDensity = "comfortable" | "compact";

export type CutStripDuplicatePolicy = "skip" | "overwrite" | "rename";

export const STRIP_FILTER_MODES: readonly CutStripFilterMode[] = [
  "all",
  "has_annotations",
  "rough_board",
  "flashback",
  "final_media",
];

export const STRIP_FILTER_LABELS: Readonly<Record<CutStripFilterMode, string>> = {
  all: "全件",
  has_annotations: "指示あり",
  rough_board: "仮絵残存",
  flashback: "回想のみ",
  final_media: "本番のみ",
};

export const STRIP_DENSITY_LABELS: Readonly<Record<CutStripDensity, string>> = {
  comfortable: "標準幅",
  compact: "コンパクト",
};

export interface CutStripViewSettings {
  readonly filterMode: CutStripFilterMode;
  readonly searchQuery: string;
  readonly density: CutStripDensity;
}

export interface CutStripPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly settings: CutStripViewSettings;
  readonly updatedAt: string;
}

export interface CutStripHistory {
  readonly past: readonly CutStripViewSettings[];
  readonly present: CutStripViewSettings;
  readonly future: readonly CutStripViewSettings[];
}

export interface CutStripCompareSlot {
  readonly settings: CutStripViewSettings;
  readonly matchedCount: number;
  readonly totalDurationMs: number;
  readonly capturedAt: string;
}

export interface CutStripDiffItem {
  readonly key: string;
  readonly label: string;
  readonly valueA: string;
  readonly valueB: string;
  readonly changed: boolean;
}

export interface CutStripPackEntry {
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly settings: CutStripViewSettings;
}

export interface CutStripPackV1 {
  readonly schema: typeof STRIP_PRESET_PACK_SCHEMA;
  readonly version: typeof STRIP_PRESET_PACK_VERSION;
  readonly exportedAt: string;
  readonly presets: readonly CutStripPackEntry[];
}

export const DEFAULT_STRIP_VIEW_SETTINGS: CutStripViewSettings = {
  filterMode: "all",
  searchQuery: "",
  density: "comfortable",
};

export const BUILTIN_STRIP_PRESETS: readonly CutStripPreset[] = [
  {
    id: "strip-builtin-all",
    name: "全カット標準",
    memo: "全カットを標準幅で一覧表示する基本設定",
    favorite: false,
    builtin: true,
    settings: { filterMode: "all", searchQuery: "", density: "comfortable" },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "strip-builtin-annotations",
    name: "未解決指示優先",
    memo: "修正指示が付いているカットのみを集中確認",
    favorite: false,
    builtin: true,
    settings: { filterMode: "has_annotations", searchQuery: "", density: "comfortable" },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "strip-builtin-rough",
    name: "仮絵差し替え確認",
    memo: "本番素材が未反映のカットをコンパクト幅で点検",
    favorite: false,
    builtin: true,
    settings: { filterMode: "rough_board", searchQuery: "", density: "compact" },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const BUILTIN_IDS = new Set(BUILTIN_STRIP_PRESETS.map((p) => p.id));

const INTERNAL_ID_PATTERN =
  /\b(?:cut|ver|ann|wb|script|beat|scene|char|proj|preset|track|clip|node|layer|builtin|macro)_[A-Za-z0-9_-]+\b/gi;
const LOCAL_PATH_PATTERN =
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

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
  }
  return out;
}

export function sanitizeStripText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlChars(raw)
    .replace(LOCAL_PATH_PATTERN, "")
    .replace(INTERNAL_ID_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

export function hasStripLeak(text: string): boolean {
  INTERNAL_ID_PATTERN.lastIndex = 0;
  LOCAL_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_PATTERN.test(text) || LOCAL_PATH_PATTERN.test(text);
}

export function sanitizeStripSettings(raw: unknown): CutStripViewSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_STRIP_VIEW_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const filterMode: CutStripFilterMode = STRIP_FILTER_MODES.includes(
    obj.filterMode as CutStripFilterMode,
  )
    ? (obj.filterMode as CutStripFilterMode)
    : "all";
  const density: CutStripDensity = obj.density === "compact" ? "compact" : "comfortable";
  const searchQuery = sanitizeStripText(obj.searchQuery, MAX_STRIP_SEARCH_LENGTH);
  return { filterMode, searchQuery, density };
}

export function stripSettingsEqual(a: CutStripViewSettings, b: CutStripViewSettings): boolean {
  return (
    a.filterMode === b.filterMode &&
    a.searchQuery.trim() === b.searchQuery.trim() &&
    a.density === b.density
  );
}

export function matchesStripSettings(
  cut: StoryboardCut,
  annotationCount: number,
  settings: CutStripViewSettings,
): boolean {
  const isFinal = cut.useFinalMedia && Boolean(cut.finalMediaPath?.trim());
  if (settings.filterMode === "has_annotations" && annotationCount === 0) return false;
  if (settings.filterMode === "rough_board" && isFinal) return false;
  if (settings.filterMode === "final_media" && !isFinal) return false;
  if (settings.filterMode === "flashback" && !cut.storyContext?.isFlashback) return false;

  const q = settings.searchQuery.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    cut.cutCode,
    cut.title,
    cut.dialogue,
    cut.directionNotes,
    cut.storyContext?.storyTimeLabel ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

interface StoredPayload {
  readonly version: 1;
  readonly favoriteIds: readonly string[];
  readonly custom: readonly CutStripPreset[];
}

function mergeBuiltinsAndCustom(
  customList: readonly CutStripPreset[],
  favoriteIds: ReadonlySet<string>,
): CutStripPreset[] {
  const builtins = BUILTIN_STRIP_PRESETS.map((p) => ({
    ...p,
    settings: { ...p.settings },
    favorite: favoriteIds.has(p.id),
    builtin: true,
  }));
  const seen = new Set<string>(BUILTIN_IDS);
  const custom: CutStripPreset[] = [];
  for (const item of customList) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    custom.push({
      ...item,
      settings: sanitizeStripSettings(item.settings),
      favorite: favoriteIds.has(item.id) || item.favorite,
      builtin: false,
    });
  }
  return [...builtins, ...custom];
}

function generateId(usedIds: ReadonlySet<string>): string {
  let seq = 1;
  while (usedIds.has(`stp-${Date.now().toString(36)}-${seq}`)) seq += 1;
  return `stp-${Date.now().toString(36)}-${seq}`;
}

export function loadStripPresets(
  storageKey = DEFAULT_STRIP_PRESET_STORAGE_KEY,
  explicitStorage?: Storage | null,
): CutStripPreset[] {
  const storage = getStorage(explicitStorage);
  if (!storage) return mergeBuiltinsAndCustom([], new Set());
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return mergeBuiltinsAndCustom([], new Set());
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return mergeBuiltinsAndCustom([], new Set());
    const obj = parsed as Record<string, unknown>;
    const favoriteIds = new Set<string>();
    if (Array.isArray(obj.favoriteIds)) {
      for (const id of obj.favoriteIds) {
        if (typeof id === "string" && id.trim().length > 0 && id.length <= 80) {
          favoriteIds.add(id.trim());
        }
      }
    }
    const custom: CutStripPreset[] = [];
    if (Array.isArray(obj.custom)) {
      for (const entry of obj.custom) {
        if (custom.length >= MAX_CUSTOM_STRIP_PRESETS) break;
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id || BUILTIN_IDS.has(id) || id.length > 80) continue;
        const name = sanitizeStripText(rec.name, MAX_STRIP_PRESET_NAME_LENGTH);
        if (!name) continue;
        custom.push({
          id,
          name,
          memo: sanitizeStripText(rec.memo, MAX_STRIP_PRESET_MEMO_LENGTH),
          favorite: Boolean(rec.favorite) || favoriteIds.has(id),
          builtin: false,
          settings: sanitizeStripSettings(rec.settings),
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

export function saveStripPresets(
  presets: readonly CutStripPreset[],
  storageKey = DEFAULT_STRIP_PRESET_STORAGE_KEY,
  explicitStorage?: Storage | null,
): void {
  const storage = getStorage(explicitStorage);
  if (!storage) return;
  const payload: StoredPayload = {
    version: 1,
    favoriteIds: presets.filter((p) => p.favorite).map((p) => p.id),
    custom: presets
      .filter((p) => !p.builtin && !BUILTIN_IDS.has(p.id))
      .slice(0, MAX_CUSTOM_STRIP_PRESETS)
      .map((p) => ({
        ...p,
        name: sanitizeStripText(p.name, MAX_STRIP_PRESET_NAME_LENGTH),
        memo: sanitizeStripText(p.memo, MAX_STRIP_PRESET_MEMO_LENGTH),
        settings: sanitizeStripSettings(p.settings),
        builtin: false,
      })),
  };
  try {
    storage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
}

export function saveCustomStripPreset(
  presets: readonly CutStripPreset[],
  input: { name: string; memo?: string; favorite?: boolean; settings: CutStripViewSettings },
): { presets: CutStripPreset[]; saved: CutStripPreset | null; error?: string } {
  const name = sanitizeStripText(input.name, MAX_STRIP_PRESET_NAME_LENGTH);
  if (!name) {
    return { presets: [...presets], saved: null, error: "表示基準名を入力してください" };
  }
  const memo = sanitizeStripText(input.memo ?? "", MAX_STRIP_PRESET_MEMO_LENGTH);
  const settings = sanitizeStripSettings(input.settings);
  const now = new Date().toISOString();

  const existing = presets.find((p) => !p.builtin && p.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    const updated: CutStripPreset = {
      ...existing,
      name,
      memo,
      favorite: input.favorite ?? existing.favorite,
      settings,
      updatedAt: now,
    };
    return { presets: presets.map((p) => (p.id === existing.id ? updated : p)), saved: updated };
  }

  if (presets.filter((p) => !p.builtin).length >= MAX_CUSTOM_STRIP_PRESETS) {
    return {
      presets: [...presets],
      saved: null,
      error: `独自基準は最大 ${MAX_CUSTOM_STRIP_PRESETS} 件まで保存できます`,
    };
  }
  const created: CutStripPreset = {
    id: generateId(new Set(presets.map((p) => p.id))),
    name,
    memo,
    favorite: Boolean(input.favorite),
    builtin: false,
    settings,
    updatedAt: now,
  };
  return { presets: [...presets, created], saved: created };
}

export function deleteCustomStripPreset(
  presets: readonly CutStripPreset[],
  id: string,
): { presets: CutStripPreset[]; deleted: boolean; error?: string } {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { presets: [...presets], deleted: false, error: "対象の表示基準が見つかりません" };
  }
  if (target.builtin || BUILTIN_IDS.has(target.id)) {
    return {
      presets: [...presets],
      deleted: false,
      error: "既定の表示基準は削除保護されています",
    };
  }
  return { presets: presets.filter((p) => p.id !== id), deleted: true };
}

export function toggleStripPresetFavorite(
  presets: readonly CutStripPreset[],
  id: string,
): CutStripPreset[] {
  return presets.map((p) => (p.id === id ? { ...p, favorite: !p.favorite } : p));
}

export function filterAndSortStripPresets(
  presets: readonly CutStripPreset[],
  query: string,
): CutStripPreset[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? presets.filter((p) => p.name.toLowerCase().includes(q) || p.memo.toLowerCase().includes(q))
    : [...presets];
  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    return a.name.localeCompare(b.name, "ja");
  });
}

export function createStripHistory(initial: CutStripViewSettings): CutStripHistory {
  return { past: [], present: sanitizeStripSettings(initial), future: [] };
}

export function pushStripHistory(
  history: CutStripHistory,
  nextRaw: CutStripViewSettings,
): CutStripHistory {
  const next = sanitizeStripSettings(nextRaw);
  if (stripSettingsEqual(history.present, next)) return history;
  const nextPast = [...history.past, history.present];
  return {
    past:
      nextPast.length > MAX_STRIP_HISTORY
        ? nextPast.slice(nextPast.length - MAX_STRIP_HISTORY)
        : nextPast,
    present: next,
    future: [],
  };
}

export function undoStripHistory(history: CutStripHistory): CutStripHistory {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future].slice(0, MAX_STRIP_HISTORY),
  };
}

export function redoStripHistory(history: CutStripHistory): CutStripHistory {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present].slice(-MAX_STRIP_HISTORY),
    present: history.future[0],
    future: history.future.slice(1),
  };
}

export function compareStripSlots(
  slotA: CutStripCompareSlot,
  slotB: CutStripCompareSlot,
): { diffCount: number; items: CutStripDiffItem[] } {
  const items: CutStripDiffItem[] = [
    {
      key: "filterMode",
      label: "絞り込み",
      valueA: STRIP_FILTER_LABELS[slotA.settings.filterMode],
      valueB: STRIP_FILTER_LABELS[slotB.settings.filterMode],
      changed: slotA.settings.filterMode !== slotB.settings.filterMode,
    },
    {
      key: "searchQuery",
      label: "検索語",
      valueA: slotA.settings.searchQuery || "なし",
      valueB: slotB.settings.searchQuery || "なし",
      changed: slotA.settings.searchQuery.trim() !== slotB.settings.searchQuery.trim(),
    },
    {
      key: "density",
      label: "表示密度",
      valueA: STRIP_DENSITY_LABELS[slotA.settings.density],
      valueB: STRIP_DENSITY_LABELS[slotB.settings.density],
      changed: slotA.settings.density !== slotB.settings.density,
    },
    {
      key: "matchedCount",
      label: "該当カット数",
      valueA: `${slotA.matchedCount}件`,
      valueB: `${slotB.matchedCount}件`,
      changed: slotA.matchedCount !== slotB.matchedCount,
    },
    {
      key: "totalDurationMs",
      label: "合計尺",
      valueA: `${(slotA.totalDurationMs / 1000).toFixed(1)}秒`,
      valueB: `${(slotB.totalDurationMs / 1000).toFixed(1)}秒`,
      changed: slotA.totalDurationMs !== slotB.totalDurationMs,
    },
  ];
  return { diffCount: items.filter((i) => i.changed).length, items };
}

export function sanitizeCsvFormulaCell(raw: string): string {
  if (/^[\t\r=+\-@]/.test(raw)) return `'${raw}`;
  return raw;
}

function escapeCsvCell(raw: string | number): string {
  const safe = sanitizeCsvFormulaCell(String(raw));
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

function escapeMdCell(raw: string | number): string {
  return sanitizeStripText(String(raw), 120).replaceAll("|", "\\|");
}

function countAnnsByCut(annotations: readonly CutReviewAnnotation[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const ann of annotations) {
    map.set(ann.cutId, (map.get(ann.cutId) ?? 0) + 1);
  }
  return map;
}

export function exportStripCutsMarkdown(
  visibleCuts: readonly StoryboardCut[],
  annotations: readonly CutReviewAnnotation[],
  fps: number,
  presets: readonly CutStripPreset[],
): string {
  const annCounts = countAnnsByCut(annotations);
  const totalSec = visibleCuts.reduce((acc, c) => acc + c.durationMs, 0) / 1000;
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const lines = [
    "# 絵コンテカット進行一覧表",
    "",
    `- 表示カット数: ${visibleCuts.length} カット`,
    `- 合計尺: ${totalSec.toFixed(1)} 秒 (${Math.round(totalSec * safeFps)}f / ${safeFps}fps)`,
    "",
    "| 順序 | カット番号 | 見出し | 尺(秒) | 素材 | 指示件数 | セリフ |",
    "| ---: | --- | --- | ---: | --- | ---: | --- |",
  ];
  visibleCuts.forEach((cut, idx) => {
    const isFinal = cut.useFinalMedia && Boolean(cut.finalMediaPath?.trim());
    lines.push(
      `| ${idx + 1} | ${escapeMdCell(cut.cutCode)} | ${escapeMdCell(cut.title)} | ${(cut.durationMs / 1000).toFixed(1)} | ${isFinal ? "本番" : "仮絵"} | ${annCounts.get(cut.cutId) ?? 0} | ${escapeMdCell(cut.dialogue || "-")} |`,
    );
  });
  const customs = presets.filter((p) => !p.builtin);
  lines.push("", "## 保存済み独自表示基準", "");
  if (customs.length === 0) {
    lines.push("保存済みの独自表示基準はありません。");
  } else {
    lines.push("| お気に入り | 名称 | 絞込 | 密度 | メモ |", "| --- | --- | --- | --- | --- |");
    for (const p of customs) {
      lines.push(
        `| ${p.favorite ? "★" : "-"} | ${escapeMdCell(p.name)} | ${STRIP_FILTER_LABELS[p.settings.filterMode]} | ${STRIP_DENSITY_LABELS[p.settings.density]} | ${escapeMdCell(p.memo || "-")} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportStripCutsCsv(
  visibleCuts: readonly StoryboardCut[],
  annotations: readonly CutReviewAnnotation[],
  fps: number,
  presets: readonly CutStripPreset[],
): string {
  const annCounts = countAnnsByCut(annotations);
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const rows: (string | number)[][] = [
    [
      "順序",
      "カット番号",
      "見出し",
      "尺(秒)",
      "フレーム数",
      "素材状態",
      "指示件数",
      "セリフ",
      "演出指示",
    ],
  ];
  visibleCuts.forEach((cut, idx) => {
    const isFinal = cut.useFinalMedia && Boolean(cut.finalMediaPath?.trim());
    const sec = cut.durationMs / 1000;
    rows.push([
      idx + 1,
      sanitizeStripText(cut.cutCode, 32),
      sanitizeStripText(cut.title, 80),
      sec.toFixed(1),
      Math.round(sec * safeFps),
      isFinal ? "本番" : "仮絵",
      annCounts.get(cut.cutId) ?? 0,
      sanitizeStripText(cut.dialogue, 120),
      sanitizeStripText(cut.directionNotes, 120),
    ]);
  });
  for (const p of presets.filter((item) => !item.builtin)) {
    rows.push([
      "基準",
      p.name,
      p.memo || "-",
      "-",
      "-",
      STRIP_FILTER_LABELS[p.settings.filterMode],
      "-",
      STRIP_DENSITY_LABELS[p.settings.density],
      p.favorite ? "★" : "-",
    ]);
  }
  return rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n");
}

export function exportStripPresetPackJson(presets: readonly CutStripPreset[]): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const entries: CutStripPackEntry[] = presets
    .filter((p) => !p.builtin && !BUILTIN_IDS.has(p.id))
    .map((p) => ({
      name: sanitizeStripText(p.name, MAX_STRIP_PRESET_NAME_LENGTH),
      memo: sanitizeStripText(p.memo, MAX_STRIP_PRESET_MEMO_LENGTH),
      favorite: Boolean(p.favorite),
      settings: sanitizeStripSettings(p.settings),
    }))
    .filter((e) => e.name.length > 0);
  const pack: CutStripPackV1 = {
    schema: STRIP_PRESET_PACK_SCHEMA,
    version: STRIP_PRESET_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    presets: entries,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: entries.length,
    warning:
      entries.length === 0
        ? "独自表示基準が 0 件のため空のパックになります。先に基準を保存してください。"
        : null,
  };
}

function makeRenamedName(base: string, usedLower: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_STRIP_PRESET_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${base.slice(0, MAX_STRIP_PRESET_NAME_LENGTH - 4)} (取込)`;
}

export function importStripPresetPackJson(
  rawJson: string,
  existingPresets: readonly CutStripPreset[],
  policy: CutStripDuplicatePolicy,
): {
  ok: boolean;
  presets: CutStripPreset[];
  imported: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  error?: string;
} {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "取り込む JSON を入力してください",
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
      renamed: 0,
      skipped: 0,
      error: "JSON の形式が正しくありません",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "表示基準パックの構造が不正です",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== STRIP_PRESET_PACK_SCHEMA) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していない表示基準パック形式です",
    };
  }
  if (obj.version !== STRIP_PRESET_PACK_VERSION) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していないバージョンです",
    };
  }
  if (!Array.isArray(obj.presets)) {
    return {
      ok: false,
      presets: [...existingPresets],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "基準一覧が不正です",
    };
  }

  let next = [...existingPresets];
  const usedIds = new Set(next.map((p) => p.id));
  const usedLower = new Set(next.map((p) => p.name.toLowerCase()));
  let imported = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const rawEntry of obj.presets) {
    if (!rawEntry || typeof rawEntry !== "object") {
      skipped += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const name = sanitizeStripText(entry.name, MAX_STRIP_PRESET_NAME_LENGTH);
    if (!name) {
      skipped += 1;
      continue;
    }
    const memo = sanitizeStripText(entry.memo, MAX_STRIP_PRESET_MEMO_LENGTH);
    const settings = sanitizeStripSettings(entry.settings);
    const favorite = Boolean(entry.favorite);

    const idx = next.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    if (idx >= 0) {
      const existing = next[idx];
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite" && !existing.builtin) {
        next[idx] = { ...existing, name, memo, favorite, settings, updatedAt: now };
        overwritten += 1;
        continue;
      }
      if (next.filter((p) => !p.builtin).length >= MAX_CUSTOM_STRIP_PRESETS) {
        skipped += 1;
        continue;
      }
      const newName = makeRenamedName(name, usedLower);
      const newId = generateId(usedIds);
      usedIds.add(newId);
      usedLower.add(newName.toLowerCase());
      next = [
        ...next,
        { id: newId, name: newName, memo, favorite, builtin: false, settings, updatedAt: now },
      ];
      renamed += 1;
      continue;
    }

    if (next.filter((p) => !p.builtin).length >= MAX_CUSTOM_STRIP_PRESETS) {
      skipped += 1;
      continue;
    }
    const newId = generateId(usedIds);
    usedIds.add(newId);
    usedLower.add(name.toLowerCase());
    next = [...next, { id: newId, name, memo, favorite, builtin: false, settings, updatedAt: now }];
    imported += 1;
  }

  return { ok: true, presets: next, imported, overwritten, renamed, skipped };
}
