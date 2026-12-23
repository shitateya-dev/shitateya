import type { PortableMissingAssetItem } from "./portableAssetsStore";

export const PORTABLE_ASSETS_PRESETS_STORAGE_KEY = "shitateya.portable-assets-presets.v1";
export const PORTABLE_ASSETS_PACK_SCHEMA = "shitateya.portable-assets-policy-pack";
export const PORTABLE_ASSETS_PACK_VERSION = 1;
export const MAX_PORTABLE_HISTORY = 50;
export const MAX_PORTABLE_PRESETS = 64;
export const MAX_PORTABLE_NAME_LENGTH = 48;
export const MAX_PORTABLE_NOTE_LENGTH = 160;
export const MAX_REL_FOLDER_LENGTH = 80;

export type UsageKindFilter =
  "all" | "layer" | "media_asset" | "timeline_clip" | "audio_split_edit";

export type PortablePolicyCategory = "アーカイブ" | "引き渡し" | "点検" | "カスタム";
export type PortableDuplicatePolicy = "skip" | "overwrite" | "rename";
export type PortableShareFormat = "markdown" | "csv" | "json";

export interface PortableAssetPolicySnapshot {
  usageKindFilter: UsageKindFilter;
  relinkBaseFolder: string;
  excludeUnused: boolean;
  visibleMissingCount: number;
  totalMissingCount: number;
}

export interface PortableAssetPolicyPreset {
  id: string;
  name: string;
  note: string;
  category: PortablePolicyCategory;
  builtIn: boolean;
  favorite: boolean;
  updatedAt: string;
  usageKindFilter: UsageKindFilter;
  relinkBaseFolder: string;
  excludeUnused: boolean;
}

export interface PortablePolicyHistoryState {
  entries: PortableAssetPolicySnapshot[];
  index: number;
}

export interface PortablePolicyComparisonState {
  slotA: PortableAssetPolicySnapshot | null;
  slotB: PortableAssetPolicySnapshot | null;
  activeSlot: "A" | "B" | null;
}

export interface PortableExportResult {
  ok: boolean;
  content: string;
  error?: string;
}

export interface PortableImportResult {
  ok: boolean;
  presets: PortableAssetPolicyPreset[];
  addedCount: number;
  overwrittenCount: number;
  skippedCount: number;
  sanitizedCount: number;
  message: string;
}

export interface PortableStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const USAGE_KIND_FILTER_OPTIONS: ReadonlyArray<{
  value: UsageKindFilter;
  label: string;
}> = [
  { value: "all", label: "すべて" },
  { value: "timeline_clip", label: "クリップ" },
  { value: "media_asset", label: "素材プール" },
  { value: "layer", label: "レイヤー" },
  { value: "audio_split_edit", label: "別音声" },
];

const USAGE_KIND_SET = new Set<string>(USAGE_KIND_FILTER_OPTIONS.map((o) => o.value));
const ALLOWED_CATEGORIES: readonly PortablePolicyCategory[] = [
  "アーカイブ",
  "引き渡し",
  "点検",
  "カスタム",
];

const LOCAL_PATH_RE =
  /(?:file:\/\/\/?[^\s"'`]+|\/(?:home|Users|var|tmp|opt|mnt|Volumes|private)\/[^\s"'`]+|[A-Za-z]:[\\/][^\s"'`]+)/g;
const INTERNAL_ID_RE =
  /\b(?:proj|clip|trk|track|asset|media|wb|scn|seq|missing)[_-][A-Za-z0-9_-]{3,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;
const DRIVE_PREFIX_RE = /^[A-Za-z]:[\\/]/;
const BUILT_IN_UPDATED_AT = "2026-01-01T00:00:00.000Z";

export const BUILT_IN_PORTABLE_POLICY_PRESETS: readonly PortableAssetPolicyPreset[] = [
  {
    id: "pa_builtin_archive",
    name: "納品アーカイブ標準",
    note: "全種別を確認し未使用素材を除いて最終保存する基準",
    category: "アーカイブ",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    usageKindFilter: "all",
    relinkBaseFolder: "archive/media",
    excludeUnused: true,
  },
  {
    id: "pa_builtin_handoff",
    name: "外部編集引き渡し",
    note: "他拠点の編集環境へ相対配置で渡すときの方針",
    category: "引き渡し",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    usageKindFilter: "all",
    relinkBaseFolder: "handoff/assets",
    excludeUnused: true,
  },
  {
    id: "pa_builtin_timeline",
    name: "タイムライン優先確認",
    note: "本編クリップで使用中の不足素材だけを先に点検",
    category: "点検",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    usageKindFilter: "timeline_clip",
    relinkBaseFolder: "timeline/footage",
    excludeUnused: false,
  },
  {
    id: "pa_builtin_audio",
    name: "音声素材点検",
    note: "別音声・効果音の再リンク先を優先的に確認",
    category: "点検",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    usageKindFilter: "audio_split_edit",
    relinkBaseFolder: "audio/stems",
    excludeUnused: false,
  },
];

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : raw[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

export function sanitizePublicPortableText(raw: string, maxLength: number): string {
  return stripControlChars(raw)
    .replace(LOCAL_PATH_RE, "[経路省略]")
    .replace(INTERNAL_ID_RE, "[識別子省略]")
    .slice(0, maxLength)
    .trim();
}

export function formatUsageKindFilterLabel(filter: UsageKindFilter): string {
  return USAGE_KIND_FILTER_OPTIONS.find((o) => o.value === filter)?.label ?? "すべて";
}

export function validateRelativeFolderRule(raw: string): {
  ok: boolean;
  value: string;
  sanitized: boolean;
  error?: string;
} {
  const cleaned = stripControlChars(raw).replace(/\\/g, "/");
  if (!cleaned) {
    return { ok: true, value: "", sanitized: cleaned !== raw.trim() };
  }
  if (/^file:/i.test(cleaned) || DRIVE_PREFIX_RE.test(cleaned) || cleaned.startsWith("/")) {
    return {
      ok: false,
      value: "",
      sanitized: true,
      error: "相対フォルダ規則には絶対経路ではなく相対パスを指定してください。",
    };
  }
  const segments = cleaned.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.some((s) => s === "..")) {
    return {
      ok: false,
      value: "",
      sanitized: true,
      error: "親フォルダへさかのぼる経路 (..) は指定できません。",
    };
  }
  if (segments.length === 0) {
    return { ok: true, value: "", sanitized: true };
  }
  const joined = segments.join("/").slice(0, MAX_REL_FOLDER_LENGTH);
  return {
    ok: true,
    value: joined,
    sanitized: joined !== raw.trim(),
  };
}

export function maskRelinkTargetForExport(raw: string | null): string {
  if (!raw) return "-";
  const cleaned = stripControlChars(raw).replace(/\\/g, "/");
  if (!cleaned) return "-";
  if (
    /^file:/i.test(cleaned) ||
    DRIVE_PREFIX_RE.test(cleaned) ||
    /^\/(?:home|Users|var|tmp|opt|mnt|Volumes|private)\//i.test(cleaned)
  ) {
    const parts = cleaned.split("/").filter(Boolean);
    const tail = parts.length > 0 ? parts[parts.length - 1] : "file";
    return sanitizePublicPortableText(`[相対化] ${tail}`, MAX_REL_FOLDER_LENGTH);
  }
  return sanitizePublicPortableText(cleaned, MAX_REL_FOLDER_LENGTH);
}

function sanitizeUsageKindFilter(raw: unknown): { value: UsageKindFilter; sanitized: boolean } {
  if (typeof raw === "string" && USAGE_KIND_SET.has(raw)) {
    return { value: raw as UsageKindFilter, sanitized: false };
  }
  return { value: "all", sanitized: raw !== undefined };
}

function sanitizeCategory(raw: unknown): PortablePolicyCategory {
  if (typeof raw === "string" && ALLOWED_CATEGORIES.includes(raw as PortablePolicyCategory)) {
    return raw as PortablePolicyCategory;
  }
  return "カスタム";
}

export function filterMissingItemsByPolicy(
  items: readonly PortableMissingAssetItem[],
  usageKindFilter: UsageKindFilter,
): PortableMissingAssetItem[] {
  if (usageKindFilter === "all") return [...items];
  return items.filter((item) => item.usages.some((u) => u.kind === usageKindFilter));
}

export function cloneBuiltInPortablePresets(): PortableAssetPolicyPreset[] {
  return BUILT_IN_PORTABLE_POLICY_PRESETS.map((p) => ({ ...p }));
}

export function clonePortableSnapshot(
  snap: PortableAssetPolicySnapshot,
): PortableAssetPolicySnapshot {
  return { ...snap };
}

export function arePortableSnapshotsEqual(
  a: PortableAssetPolicySnapshot,
  b: PortableAssetPolicySnapshot,
): boolean {
  return (
    a.usageKindFilter === b.usageKindFilter &&
    a.relinkBaseFolder === b.relinkBaseFolder &&
    a.excludeUnused === b.excludeUnused &&
    a.visibleMissingCount === b.visibleMissingCount
  );
}

export function createPortableHistory(
  initial: PortableAssetPolicySnapshot,
): PortablePolicyHistoryState {
  return { entries: [clonePortableSnapshot(initial)], index: 0 };
}

export function pushPortableHistory(
  history: PortablePolicyHistoryState,
  nextSnapshot: PortableAssetPolicySnapshot,
): PortablePolicyHistoryState {
  const current = history.entries[history.index];
  const cloned = clonePortableSnapshot(nextSnapshot);
  if (current && arePortableSnapshotsEqual(current, cloned)) return history;
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(cloned);
  const trimmed =
    sliced.length > MAX_PORTABLE_HISTORY
      ? sliced.slice(sliced.length - MAX_PORTABLE_HISTORY)
      : sliced;
  return { entries: trimmed, index: trimmed.length - 1 };
}

export function undoPortableHistory(history: PortablePolicyHistoryState): {
  history: PortablePolicyHistoryState;
  snapshot: PortableAssetPolicySnapshot | null;
} {
  if (history.index <= 0) return { history, snapshot: null };
  const nextIndex = history.index - 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: clonePortableSnapshot(history.entries[nextIndex]),
  };
}

export function redoPortableHistory(history: PortablePolicyHistoryState): {
  history: PortablePolicyHistoryState;
  snapshot: PortableAssetPolicySnapshot | null;
} {
  if (history.index >= history.entries.length - 1) return { history, snapshot: null };
  const nextIndex = history.index + 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: clonePortableSnapshot(history.entries[nextIndex]),
  };
}

export function computePortableSnapshotDiff(
  a: PortableAssetPolicySnapshot | null,
  b: PortableAssetPolicySnapshot | null,
): { count: number; details: string[] } {
  if (!a || !b) return { count: 0, details: [] };
  const details: string[] = [];
  if (a.usageKindFilter !== b.usageKindFilter) {
    details.push(
      `対象種別: ${formatUsageKindFilterLabel(a.usageKindFilter)} → ${formatUsageKindFilterLabel(b.usageKindFilter)}`,
    );
  }
  if (a.relinkBaseFolder !== b.relinkBaseFolder) {
    details.push(`配置先: ${a.relinkBaseFolder || "未指定"} → ${b.relinkBaseFolder || "未指定"}`);
  }
  if (a.excludeUnused !== b.excludeUnused) {
    details.push(
      `未使用除外: ${a.excludeUnused ? "ON" : "OFF"} → ${b.excludeUnused ? "ON" : "OFF"}`,
    );
  }
  if (a.visibleMissingCount !== b.visibleMissingCount) {
    details.push(`表示不足件数: ${a.visibleMissingCount} → ${b.visibleMissingCount} 件`);
  }
  return { count: details.length, details };
}

export function sortPortablePresets(
  presets: readonly PortableAssetPolicyPreset[],
): PortableAssetPolicyPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
  });
}

export function filterPortablePresets(
  presets: readonly PortableAssetPolicyPreset[],
  query: string,
): PortableAssetPolicyPreset[] {
  const sorted = sortPortablePresets(presets);
  const needle = stripControlChars(query).toLocaleLowerCase("ja-JP");
  if (!needle) return sorted;
  return sorted.filter((p) => {
    const kindLabel = formatUsageKindFilterLabel(p.usageKindFilter);
    const hay =
      `${p.name} ${p.note} ${p.category} ${p.relinkBaseFolder} ${kindLabel}`.toLocaleLowerCase(
        "ja-JP",
      );
    return hay.includes(needle);
  });
}

export function createCustomPortablePreset(params: {
  name: string;
  note?: string;
  policy: PortableAssetPolicySnapshot;
  existingPresets: readonly PortableAssetPolicyPreset[];
  nowIso?: string;
}): { ok: boolean; preset?: PortableAssetPolicyPreset; error?: string } {
  const cleanName = sanitizePublicPortableText(params.name, MAX_PORTABLE_NAME_LENGTH);
  if (!cleanName) {
    return { ok: false, error: "収集方針名を入力してください。" };
  }
  const customCount = params.existingPresets.filter((p) => !p.builtIn).length;
  if (customCount >= MAX_PORTABLE_PRESETS) {
    return { ok: false, error: `独自方針は最大 ${MAX_PORTABLE_PRESETS} 件まで保存できます。` };
  }
  const folderRes = validateRelativeFolderRule(params.policy.relinkBaseFolder);
  if (!folderRes.ok) {
    return { ok: false, error: folderRes.error };
  }
  const cleanNote = sanitizePublicPortableText(params.note ?? "", MAX_PORTABLE_NOTE_LENGTH);
  const now = params.nowIso ?? new Date().toISOString();
  const id = `pa_custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    ok: true,
    preset: {
      id,
      name: cleanName,
      note: cleanNote,
      category: "カスタム",
      builtIn: false,
      favorite: false,
      updatedAt: now,
      usageKindFilter: params.policy.usageKindFilter,
      relinkBaseFolder: folderRes.value,
      excludeUnused: Boolean(params.policy.excludeUnused),
    },
  };
}

export function togglePortableFavorite(
  presets: readonly PortableAssetPolicyPreset[],
  presetId: string,
): PortableAssetPolicyPreset[] {
  return presets.map((p) => (p.id === presetId ? { ...p, favorite: !p.favorite } : p));
}

export function deletePortablePreset(
  presets: readonly PortableAssetPolicyPreset[],
  presetId: string,
): { ok: boolean; presets: PortableAssetPolicyPreset[]; error?: string } {
  const target = presets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, presets: [...presets], error: "対象の収集方針が見つかりませんでした。" };
  }
  if (target.builtIn) {
    return { ok: false, presets: [...presets], error: "既定の標準収集方針は削除できません。" };
  }
  return { ok: true, presets: presets.filter((p) => p.id !== presetId) };
}

function getDefaultStorage(): PortableStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadPortablePresets(storage?: PortableStorageLike | null): {
  presets: PortableAssetPolicyPreset[];
  recoveredFromCorruption: boolean;
} {
  const builtIns = cloneBuiltInPortablePresets();
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return { presets: builtIns, recoveredFromCorruption: false };
  let raw: string | null = null;
  try {
    raw = target.getItem(PORTABLE_ASSETS_PRESETS_STORAGE_KEY);
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
  if (!raw) return { presets: builtIns, recoveredFromCorruption: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { presets: builtIns, recoveredFromCorruption: true };
    }
    const rec = parsed as { favoriteBuiltInIds?: unknown; customPresets?: unknown };
    const favIds = new Set<string>(
      Array.isArray(rec.favoriteBuiltInIds)
        ? rec.favoriteBuiltInIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = builtIns.map((p) => ({ ...p, favorite: favIds.has(p.id) }));
    const customList: PortableAssetPolicyPreset[] = [];
    if (Array.isArray(rec.customPresets)) {
      for (const item of rec.customPresets.slice(0, MAX_PORTABLE_PRESETS)) {
        if (!item || typeof item !== "object") continue;
        const c = item as Record<string, unknown>;
        const name = sanitizePublicPortableText(
          typeof c.name === "string" ? c.name : "",
          MAX_PORTABLE_NAME_LENGTH,
        );
        const folderRes = validateRelativeFolderRule(
          typeof c.relinkBaseFolder === "string" ? c.relinkBaseFolder : "",
        );
        if (!name || !folderRes.ok) continue;
        customList.push({
          id:
            typeof c.id === "string" && c.id.trim()
              ? c.id
              : `pa_custom_restored_${customList.length}`,
          name,
          note: sanitizePublicPortableText(
            typeof c.note === "string" ? c.note : "",
            MAX_PORTABLE_NOTE_LENGTH,
          ),
          category: sanitizeCategory(c.category),
          builtIn: false,
          favorite: Boolean(c.favorite),
          updatedAt:
            typeof c.updatedAt === "string" && c.updatedAt.trim()
              ? c.updatedAt
              : BUILT_IN_UPDATED_AT,
          usageKindFilter: sanitizeUsageKindFilter(c.usageKindFilter).value,
          relinkBaseFolder: folderRes.value,
          excludeUnused: Boolean(c.excludeUnused),
        });
      }
    }
    return { presets: [...mergedBuiltIns, ...customList], recoveredFromCorruption: false };
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
}

export function savePortablePresets(
  presets: readonly PortableAssetPolicyPreset[],
  storage?: PortableStorageLike | null,
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  try {
    const favoriteBuiltInIds = presets.filter((p) => p.builtIn && p.favorite).map((p) => p.id);
    const customPresets = presets.filter((p) => !p.builtIn).slice(0, MAX_PORTABLE_PRESETS);
    target.setItem(
      PORTABLE_ASSETS_PRESETS_STORAGE_KEY,
      JSON.stringify({ favoriteBuiltInIds, customPresets }),
    );
    return true;
  } catch {
    return false;
  }
}

export function escapeCsvCell(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, " ");
  const safe = FORMULA_PREFIX_RE.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportPortableMarkdown(
  policy: PortableAssetPolicySnapshot,
  missingItems: readonly PortableMissingAssetItem[],
  restoredItems: readonly PortableMissingAssetItem[],
  presets: readonly PortableAssetPolicyPreset[],
): PortableExportResult {
  const customPresets = sortPortablePresets(presets.filter((p) => !p.builtIn));
  const lines: string[] = [
    "# 素材収集・不足検品台帳",
    "",
    `- 優先使用箇所: ${formatUsageKindFilterLabel(policy.usageKindFilter)}`,
    `- 再リンク先の相対フォルダ規則: ${policy.relinkBaseFolder || "未指定"}`,
    `- 未使用素材の除外: ${policy.excludeUnused ? "有効" : "無効"}`,
    `- 未復旧の不足素材: ${missingItems.length} 件 / 復旧済み: ${restoredItems.length} 件`,
    `- 保存済み独自方針: ${customPresets.length} 件`,
  ];

  if (missingItems.length > 0 || restoredItems.length > 0) {
    lines.push(
      "",
      "## 素材ステータス一覧（端末固有経路は自動マスク済み）",
      "",
      "| 状態 | 素材名 | 使用箇所数 | 再リンク先 |",
      "| --- | --- | --- | --- |",
    );
    for (const item of missingItems) {
      lines.push(
        `| 不足 | ${sanitizePublicPortableText(item.displayName, MAX_PORTABLE_NAME_LENGTH)} | ${item.usages.length} | - |`,
      );
    }
    for (const item of restoredItems) {
      lines.push(
        `| 復旧済 | ${sanitizePublicPortableText(item.displayName, MAX_PORTABLE_NAME_LENGTH)} | ${item.usages.length} | ${maskRelinkTargetForExport(item.relinkedTo)} |`,
      );
    }
  }

  if (customPresets.length > 0) {
    lines.push(
      "",
      "## 独自収集・再リンク方針",
      "",
      "| 名前 | お気に入り | 対象種別 | 相対フォルダ | 未使用除外 | メモ |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const p of customPresets) {
      lines.push(
        `| ${sanitizePublicPortableText(p.name, MAX_PORTABLE_NAME_LENGTH)} | ${p.favorite ? "★" : "-"} | ${formatUsageKindFilterLabel(p.usageKindFilter)} | ${p.relinkBaseFolder || "-"} | ${p.excludeUnused ? "ON" : "OFF"} | ${sanitizePublicPortableText(p.note, MAX_PORTABLE_NOTE_LENGTH) || "-"} |`,
      );
    }
  }
  return { ok: true, content: lines.join("\n") };
}

export function exportPortableCsv(
  policy: PortableAssetPolicySnapshot,
  missingItems: readonly PortableMissingAssetItem[],
  restoredItems: readonly PortableMissingAssetItem[],
  presets: readonly PortableAssetPolicyPreset[],
): PortableExportResult {
  const header = [
    "種別",
    "名前",
    "状態またはメモ",
    "対象種別",
    "相対フォルダまたは再リンク先",
    "未使用除外",
    "使用箇所数",
  ]
    .map(escapeCsvCell)
    .join(",");

  const rows: string[] = [header];
  rows.push(
    [
      "現行方針",
      "現在の収集・点検設定",
      "端末固有経路は出力しません",
      formatUsageKindFilterLabel(policy.usageKindFilter),
      policy.relinkBaseFolder || "",
      policy.excludeUnused ? "ON" : "OFF",
      String(missingItems.length),
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  for (const item of missingItems) {
    rows.push(
      [
        "素材台帳",
        sanitizePublicPortableText(item.displayName, MAX_PORTABLE_NAME_LENGTH),
        "不足",
        formatUsageKindFilterLabel(policy.usageKindFilter),
        "",
        "",
        String(item.usages.length),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const item of restoredItems) {
    rows.push(
      [
        "素材台帳",
        sanitizePublicPortableText(item.displayName, MAX_PORTABLE_NAME_LENGTH),
        "復旧済",
        formatUsageKindFilterLabel(policy.usageKindFilter),
        maskRelinkTargetForExport(item.relinkedTo),
        "",
        String(item.usages.length),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const p of sortPortablePresets(presets.filter((item) => !item.builtIn))) {
    rows.push(
      [
        "独自方針",
        sanitizePublicPortableText(p.name, MAX_PORTABLE_NAME_LENGTH),
        sanitizePublicPortableText(p.note, MAX_PORTABLE_NOTE_LENGTH),
        formatUsageKindFilterLabel(p.usageKindFilter),
        p.relinkBaseFolder,
        p.excludeUnused ? "ON" : "OFF",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return { ok: true, content: `\uFEFF${rows.join("\n")}` };
}

export function exportPortableJson(
  presets: readonly PortableAssetPolicyPreset[],
  nowIso?: string,
): PortableExportResult {
  const customPresets = sortPortablePresets(presets.filter((p) => !p.builtIn));
  if (customPresets.length === 0) {
    return {
      ok: false,
      content: "",
      error: "書き出す独自方針がありません。先に現在の収集方針を保存してください。",
    };
  }
  const payload = {
    schema: PORTABLE_ASSETS_PACK_SCHEMA,
    version: PORTABLE_ASSETS_PACK_VERSION,
    exportedAt: nowIso ?? new Date().toISOString(),
    presets: customPresets.map((p) => ({
      name: sanitizePublicPortableText(p.name, MAX_PORTABLE_NAME_LENGTH),
      note: sanitizePublicPortableText(p.note, MAX_PORTABLE_NOTE_LENGTH),
      category: p.category,
      favorite: p.favorite,
      updatedAt: p.updatedAt,
      usageKindFilter: p.usageKindFilter,
      relinkBaseFolder: p.relinkBaseFolder,
      excludeUnused: p.excludeUnused,
    })),
  };
  return { ok: true, content: JSON.stringify(payload, null, 2) };
}

function makeUniqueName(base: string, existingNames: ReadonlySet<string>): string {
  for (let i = 1; i <= 99; i += 1) {
    const suffix = ` (取込${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_PORTABLE_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${base.slice(0, MAX_PORTABLE_NAME_LENGTH - 5)} (別名)`;
}

export function importPortableJson(
  rawJson: string,
  existingPresets: readonly PortableAssetPolicyPreset[],
  policy: PortableDuplicatePolicy,
  nowIso?: string,
): PortableImportResult {
  const fail = (message: string): PortableImportResult => ({
    ok: false,
    presets: [...existingPresets],
    addedCount: 0,
    overwrittenCount: 0,
    skippedCount: 0,
    sanitizedCount: 0,
    message,
  });

  if (!rawJson.trim()) {
    return fail("取り込む JSON データを貼り付けてください。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("JSON 形式が正しくありません。括弧や引用符を確認してください。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("収集方針パックの形式が正しくありません。");
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== PORTABLE_ASSETS_PACK_SCHEMA) {
    return fail("収集方針パック以外のデータです。");
  }
  if (pack.version !== PORTABLE_ASSETS_PACK_VERSION) {
    return fail("未対応のバージョンです。最新の収集方針パックを使用してください。");
  }
  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return fail("取り込める収集方針が含まれていません。");
  }

  const next = existingPresets.map((p) => ({ ...p }));
  const existingNames = new Set(next.map((p) => p.name));
  const now = nowIso ?? new Date().toISOString();

  let addedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of pack.presets.slice(0, MAX_PORTABLE_PRESETS)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name : "";
    const cleanName = sanitizePublicPortableText(rawName, MAX_PORTABLE_NAME_LENGTH);
    const folderRes = validateRelativeFolderRule(
      typeof item.relinkBaseFolder === "string" ? item.relinkBaseFolder : "",
    );
    if (!cleanName || !folderRes.ok) {
      skippedCount += 1;
      sanitizedCount += 1;
      continue;
    }
    if (cleanName !== rawName.trim()) sanitizedCount += 1;
    const rawNote = typeof item.note === "string" ? item.note : "";
    const cleanNote = sanitizePublicPortableText(rawNote, MAX_PORTABLE_NOTE_LENGTH);
    if (cleanNote !== rawNote.trim()) sanitizedCount += 1;

    const kindRes = sanitizeUsageKindFilter(item.usageKindFilter);
    if (kindRes.sanitized || folderRes.sanitized) sanitizedCount += 1;

    const dupIdx = next.findIndex((p) => p.name === cleanName);
    const data = {
      note: cleanNote,
      category: sanitizeCategory(item.category),
      favorite: Boolean(item.favorite),
      updatedAt: now,
      usageKindFilter: kindRes.value,
      relinkBaseFolder: folderRes.value,
      excludeUnused: Boolean(item.excludeUnused),
    };

    if (dupIdx >= 0) {
      const target = next[dupIdx];
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite" && !target.builtIn) {
        next[dupIdx] = { ...target, ...data };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = makeUniqueName(cleanName, existingNames);
      existingNames.add(uniqueName);
      next.push({
        id: `pa_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
        name: uniqueName,
        builtIn: false,
        ...data,
      });
      addedCount += 1;
      continue;
    }

    existingNames.add(cleanName);
    next.push({
      id: `pa_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      builtIn: false,
      ...data,
    });
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount} 件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount} 件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount} 件`);
  if (sanitizedCount > 0) parts.push(`補正/除外 ${sanitizedCount} 件`);

  if (addedCount === 0 && overwrittenCount === 0 && skippedCount > 0) {
    return {
      ok: false,
      presets: next,
      addedCount,
      overwrittenCount,
      skippedCount,
      sanitizedCount,
      message: `取り込める有効な方針がありませんでした（${parts.join("・")}）。`,
    };
  }

  return {
    ok: true,
    presets: next,
    addedCount,
    overwrittenCount,
    skippedCount,
    sanitizedCount,
    message: parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み完了",
  };
}
