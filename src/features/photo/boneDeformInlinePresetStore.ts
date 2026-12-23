import type { BoneDeformMethod, BoneMotionPresetId } from "./boneDeformEvalEngine";

export const BONE_DEFORM_INLINE_PRESETS_STORAGE_KEY = "shitateya.bone-deform-inline-presets.v1";
export const BONE_DEFORM_INLINE_PACK_SCHEMA = "shitateya.bone-deform-inline-pack";
export const BONE_DEFORM_INLINE_PACK_VERSION = 1;
export const BONE_DEFORM_MAX_HISTORY = 50;

export type BoneInlineShareFormat = "markdown" | "csv" | "json";
export type BoneInlineDuplicatePolicy = "skip" | "rename" | "overwrite";

const VALID_METHODS: ReadonlySet<BoneDeformMethod> = new Set<BoneDeformMethod>([
  "parent_child",
  "bone",
  "weighted_mesh",
]);
const VALID_MOTIONS: ReadonlySet<BoneMotionPresetId> = new Set<BoneMotionPresetId>([
  "rest",
  "extend",
  "bend",
]);

export const BONE_METHOD_LABELS_JA: Readonly<Record<BoneDeformMethod, string>> = {
  parent_child: "親子階層",
  bone: "簡易ボーン",
  weighted_mesh: "重みメッシュ",
};

export const BONE_MOTION_LABELS_JA: Readonly<Record<BoneMotionPresetId, string>> = {
  rest: "基準姿勢",
  extend: "伸ばし",
  bend: "曲げ",
};

export interface BoneInlineSnapshot {
  readonly method: BoneDeformMethod;
  readonly motionPreset: BoneMotionPresetId;
  readonly verdictLabel: string;
  readonly timeReductionPercent: number;
  readonly totalMinutes: number;
  readonly actualReuseCount: number;
  readonly baseArtworkMatchPercent: number;
  readonly costumeMismatchCount: number;
}

export interface BoneInlinePreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly method: BoneDeformMethod;
  readonly motionPreset: BoneMotionPresetId;
  readonly updatedAt: string;
}

export interface BoneInlineHistoryState {
  readonly entries: readonly {
    readonly method: BoneDeformMethod;
    readonly motionPreset: BoneMotionPresetId;
  }[];
  readonly index: number;
}

export interface BoneInlineComparisonState {
  readonly activeSlot: "A" | "B";
  readonly slotA: BoneInlineSnapshot | null;
  readonly slotB: BoneInlineSnapshot | null;
}

export interface BoneInlinePresetLoadResult {
  readonly presets: BoneInlinePreset[];
  readonly recovered: boolean;
}

export interface BoneInlineExportItem {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly method: BoneDeformMethod;
  readonly motionPreset: BoneMotionPresetId;
}

export interface BoneInlineExportPack {
  readonly schema: typeof BONE_DEFORM_INLINE_PACK_SCHEMA;
  readonly version: typeof BONE_DEFORM_INLINE_PACK_VERSION;
  readonly exportedAt: string;
  readonly summary: {
    readonly method: BoneDeformMethod;
    readonly motionPreset: BoneMotionPresetId;
    readonly verdictLabel: string;
    readonly actualReuseCount: number;
    readonly totalMinutes: number;
    readonly timeReductionPercent: number;
    readonly baseArtworkMatchPercent: number;
    readonly costumeMismatchCount: number;
  };
  readonly presets: BoneInlineExportItem[];
}

export interface BoneInlineImportResult {
  readonly ok: boolean;
  readonly message: string;
  readonly presets: BoneInlinePreset[];
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly sanitizedCount: number;
}

const BUILT_IN_PRESETS: readonly BoneInlinePreset[] = [
  {
    id: "bone_builtin_joint_bend",
    name: "関節折れ重点確認",
    note: "重みメッシュ＋曲げ動作で肘や袖口の折れ・潰れを確認",
    favorite: false,
    builtIn: true,
    method: "weighted_mesh",
    motionPreset: "bend",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "bone_builtin_costume_check",
    name: "衣装切替検品",
    note: "簡易ボーン＋伸ばし動作で衣装差し替え時の破綻を点検",
    favorite: false,
    builtIn: true,
    method: "bone",
    motionPreset: "extend",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "bone_builtin_standard_rest",
    name: "標準バランス確認",
    note: "親子階層＋基準姿勢で元絵との一致・分離保護を基準確認",
    favorite: false,
    builtIn: true,
    method: "parent_child",
    motionPreset: "rest",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += value[i];
    }
  }
  return out;
}

export function sanitizeBoneInlineText(raw: string, maxLen: number): string {
  let cleaned = stripControlChars(raw);
  // Strip local absolute paths and internal identifier-like tokens
  cleaned = cleaned.replace(/[A-Za-z]:\\[^\s"'`]+/g, "");
  cleaned = cleaned.replace(/file:\/\/[^\s"'`]+/gi, "");
  cleaned = cleaned.replace(/\/(?:Users|home|tmp|var|etc|opt|mnt)\/[^\s"'`]+/g, "");
  cleaned = cleaned.replace(
    /\b(?:proj|clip|asset|layer|pose|costume|scene|bone_custom|bone_builtin)_[A-Za-z0-9_-]+/gi,
    "",
  );
  return cleaned.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function normalizeMethod(raw: unknown): { value: BoneDeformMethod; sanitized: boolean } {
  if (typeof raw === "string" && VALID_METHODS.has(raw as BoneDeformMethod)) {
    return { value: raw as BoneDeformMethod, sanitized: false };
  }
  return { value: "weighted_mesh", sanitized: true };
}

function normalizeMotion(raw: unknown): { value: BoneMotionPresetId; sanitized: boolean } {
  if (typeof raw === "string" && VALID_MOTIONS.has(raw as BoneMotionPresetId)) {
    return { value: raw as BoneMotionPresetId, sanitized: false };
  }
  return { value: "rest", sanitized: true };
}

function safeFinite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function generateCustomId(existing: readonly BoneInlinePreset[], nowIso: string): string {
  const existingIds = new Set(existing.map((p) => p.id));
  const stamp = nowIso.replace(/[^0-9]/g, "").slice(0, 14) || "0";
  let seq = existing.length + 1;
  while (existingIds.has(`bone_custom_${stamp}_${seq}`)) {
    seq += 1;
  }
  return `bone_custom_${stamp}_${seq}`;
}

export function cloneBuiltInBonePresets(): BoneInlinePreset[] {
  return BUILT_IN_PRESETS.map((p) => ({ ...p }));
}

export function sortBonePresets(presets: readonly BoneInlinePreset[]): BoneInlinePreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
  });
}

export function filterBonePresets(
  presets: readonly BoneInlinePreset[],
  query: string,
): BoneInlinePreset[] {
  const q = sanitizeBoneInlineText(query, 64).toLowerCase();
  const sorted = sortBonePresets(presets);
  if (!q) return sorted;
  return sorted.filter((p) => {
    const methodLabel = BONE_METHOD_LABELS_JA[p.method].toLowerCase();
    const motionLabel = BONE_MOTION_LABELS_JA[p.motionPreset].toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.note.toLowerCase().includes(q) ||
      methodLabel.includes(q) ||
      motionLabel.includes(q)
    );
  });
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadBoneInlinePresets(storage?: Storage | null): BoneInlinePresetLoadResult {
  const builtIns = cloneBuiltInBonePresets();
  const target = storage === undefined ? getSafeStorage() : storage;
  if (!target) return { presets: builtIns, recovered: false };
  try {
    const raw = target.getItem(BONE_DEFORM_INLINE_PRESETS_STORAGE_KEY);
    if (!raw) return { presets: builtIns, recovered: false };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { presets: builtIns, recovered: true };
    const builtInFav = new Map<string, boolean>();
    const customs: BoneInlinePreset[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.id === "string" ? obj.id : "";
      if (builtIns.some((b) => b.id === id)) {
        builtInFav.set(id, Boolean(obj.favorite));
        continue;
      }
      if (obj.builtIn === true) continue;
      const name = sanitizeBoneInlineText(typeof obj.name === "string" ? obj.name : "", 48);
      if (!name) continue;
      const note = sanitizeBoneInlineText(typeof obj.note === "string" ? obj.note : "", 120);
      const method = normalizeMethod(obj.method).value;
      const motionPreset = normalizeMotion(obj.motionPreset).value;
      const updatedAt =
        typeof obj.updatedAt === "string" && obj.updatedAt
          ? obj.updatedAt
          : "2026-01-01T00:00:00.000Z";
      customs.push({
        id: id.startsWith("bone_custom_")
          ? id
          : generateCustomId([...builtIns, ...customs], updatedAt),
        name,
        note,
        favorite: Boolean(obj.favorite),
        builtIn: false,
        method,
        motionPreset,
        updatedAt,
      });
    }
    const mergedBuiltIns = builtIns.map((b) => ({
      ...b,
      favorite: builtInFav.get(b.id) ?? b.favorite,
    }));
    return { presets: sortBonePresets([...mergedBuiltIns, ...customs]), recovered: false };
  } catch {
    return { presets: builtIns, recovered: true };
  }
}

export function saveBoneInlinePresets(
  presets: readonly BoneInlinePreset[],
  storage?: Storage | null,
): boolean {
  const target = storage === undefined ? getSafeStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(BONE_DEFORM_INLINE_PRESETS_STORAGE_KEY, JSON.stringify(presets));
    return true;
  } catch {
    return false;
  }
}

export function createCustomBonePreset(params: {
  name: string;
  note?: string;
  method: BoneDeformMethod;
  motionPreset: BoneMotionPresetId;
  existingPresets: readonly BoneInlinePreset[];
  nowIso?: string;
}): { ok: boolean; message: string; preset?: BoneInlinePreset; presets: BoneInlinePreset[] } {
  const cleanName = sanitizeBoneInlineText(params.name, 48);
  if (!cleanName) {
    return {
      ok: false,
      message: "検証基準名を入力してください",
      presets: [...params.existingPresets],
    };
  }
  const nowIso = params.nowIso ?? new Date().toISOString();
  const cleanNote = sanitizeBoneInlineText(params.note ?? "", 120);
  const preset: BoneInlinePreset = {
    id: generateCustomId(params.existingPresets, nowIso),
    name: cleanName,
    note: cleanNote,
    favorite: false,
    builtIn: false,
    method: normalizeMethod(params.method).value,
    motionPreset: normalizeMotion(params.motionPreset).value,
    updatedAt: nowIso,
  };
  const presets = sortBonePresets([...params.existingPresets, preset]);
  return { ok: true, message: `「${cleanName}」を保存しました`, preset, presets };
}

export function toggleFavoriteBonePreset(
  presets: readonly BoneInlinePreset[],
  id: string,
): BoneInlinePreset[] {
  return sortBonePresets(presets.map((p) => (p.id === id ? { ...p, favorite: !p.favorite } : p)));
}

export function deleteBonePreset(
  presets: readonly BoneInlinePreset[],
  id: string,
): { ok: boolean; message: string; presets: BoneInlinePreset[] } {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, message: "対象の検証基準が見つかりません", presets: [...presets] };
  }
  if (target.builtIn) {
    return { ok: false, message: "既定の標準検証基準は削除できません", presets: [...presets] };
  }
  return {
    ok: true,
    message: `「${target.name}」を削除しました`,
    presets: sortBonePresets(presets.filter((p) => p.id !== id)),
  };
}

export function createInitialBoneHistory(
  method: BoneDeformMethod,
  motionPreset: BoneMotionPresetId,
): BoneInlineHistoryState {
  return {
    entries: [{ method, motionPreset }],
    index: 0,
  };
}

export function pushBoneHistory(
  history: BoneInlineHistoryState,
  method: BoneDeformMethod,
  motionPreset: BoneMotionPresetId,
): BoneInlineHistoryState {
  const current = history.entries[history.index];
  if (current && current.method === method && current.motionPreset === motionPreset) {
    return history;
  }
  const nextEntries = [...history.entries.slice(0, history.index + 1), { method, motionPreset }];
  const trimmed =
    nextEntries.length > BONE_DEFORM_MAX_HISTORY
      ? nextEntries.slice(nextEntries.length - BONE_DEFORM_MAX_HISTORY)
      : nextEntries;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

export function undoBoneHistory(history: BoneInlineHistoryState): BoneInlineHistoryState {
  if (history.index <= 0) return history;
  return { ...history, index: history.index - 1 };
}

export function redoBoneHistory(history: BoneInlineHistoryState): BoneInlineHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { ...history, index: history.index + 1 };
}

export function countBoneComparisonDiffs(
  slotA: BoneInlineSnapshot | null,
  slotB: BoneInlineSnapshot | null,
): number {
  if (!slotA || !slotB) return 0;
  let diffs = 0;
  if (slotA.method !== slotB.method) diffs += 1;
  if (slotA.motionPreset !== slotB.motionPreset) diffs += 1;
  if (slotA.verdictLabel !== slotB.verdictLabel) diffs += 1;
  if (Math.round(slotA.timeReductionPercent) !== Math.round(slotB.timeReductionPercent)) {
    diffs += 1;
  }
  return diffs;
}

export function describeBoneComparisonDiff(
  slotA: BoneInlineSnapshot | null,
  slotB: BoneInlineSnapshot | null,
): string {
  if (!slotA || !slotB) return "A案とB案を記録すると差分を表示します";
  const parts: string[] = [];
  if (slotA.method !== slotB.method) {
    parts.push(
      `方式: ${BONE_METHOD_LABELS_JA[slotA.method]} → ${BONE_METHOD_LABELS_JA[slotB.method]}`,
    );
  }
  if (slotA.motionPreset !== slotB.motionPreset) {
    parts.push(
      `動作: ${BONE_MOTION_LABELS_JA[slotA.motionPreset]} → ${BONE_MOTION_LABELS_JA[slotB.motionPreset]}`,
    );
  }
  if (slotA.verdictLabel !== slotB.verdictLabel) {
    parts.push(`判定: ${slotA.verdictLabel} → ${slotB.verdictLabel}`);
  }
  const deltaRed = Math.round(slotB.timeReductionPercent - slotA.timeReductionPercent);
  if (deltaRed !== 0) {
    parts.push(`削減率差: ${deltaRed > 0 ? "+" : ""}${deltaRed}%`);
  }
  return parts.length > 0 ? parts.join(" / ") : "A案とB案は同一条件です";
}

function escapeCsvCell(raw: string): string {
  const safe = stripControlChars(raw);
  const formulaSafe = /^[=+\-@\t\r]/.test(safe) ? `'${safe}` : safe;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function formatBoneEvalMarkdown(
  snapshot: BoneInlineSnapshot,
  presets: readonly BoneInlinePreset[],
): string {
  const customs = presets.filter((p) => !p.builtIn);
  const lines = [
    "# 変形方式評価レポート",
    "",
    "## 現在の方式評価",
    `- 変形方式: ${BONE_METHOD_LABELS_JA[snapshot.method]}`,
    `- 動作見本: ${BONE_MOTION_LABELS_JA[snapshot.motionPreset]}`,
    `- 評価判定: ${sanitizeBoneInlineText(snapshot.verdictLabel, 64) || "未定"}`,
    `- 実再利用: ${safeFinite(snapshot.actualReuseCount)}回`,
    `- 合計時間: ${safeFinite(snapshot.totalMinutes)}分 (${snapshot.timeReductionPercent >= 0 ? "+" : ""}${safeFinite(snapshot.timeReductionPercent)}%)`,
    `- 元絵保護: ${safeFinite(snapshot.baseArtworkMatchPercent)}%`,
    `- 衣装取り違え: ${safeFinite(snapshot.costumeMismatchCount)}件`,
    "",
    `## 独自検証基準 (${customs.length}件)`,
  ];
  if (customs.length === 0) {
    lines.push("- （保存済みの独自検証基準はありません）");
  } else {
    for (const p of customs) {
      const star = p.favorite ? "★ " : "";
      const note = p.note ? ` — ${p.note}` : "";
      lines.push(
        `- ${star}${p.name}（${BONE_METHOD_LABELS_JA[p.method]} / ${BONE_MOTION_LABELS_JA[p.motionPreset]}）${note}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatBoneEvalCsv(
  snapshot: BoneInlineSnapshot,
  presets: readonly BoneInlinePreset[],
): string {
  const header = ["種別", "名称", "変形方式", "動作見本", "評価・メモ", "お気に入り"].join(",");
  const currentRow = [
    "現在評価",
    "現在の方式評価",
    BONE_METHOD_LABELS_JA[snapshot.method],
    BONE_MOTION_LABELS_JA[snapshot.motionPreset],
    `判定:${sanitizeBoneInlineText(snapshot.verdictLabel, 40)} / 再利用:${safeFinite(snapshot.actualReuseCount)}回 / ${safeFinite(snapshot.totalMinutes)}分(${safeFinite(snapshot.timeReductionPercent)}%) / 保護:${safeFinite(snapshot.baseArtworkMatchPercent)}% / 不整合:${safeFinite(snapshot.costumeMismatchCount)}件`,
    "",
  ]
    .map((c) => escapeCsvCell(c))
    .join(",");

  const presetRows = presets.map((p) =>
    [
      p.builtIn ? "既定基準" : "独自基準",
      p.name,
      BONE_METHOD_LABELS_JA[p.method],
      BONE_MOTION_LABELS_JA[p.motionPreset],
      p.note,
      p.favorite ? "あり" : "なし",
    ]
      .map((c) => escapeCsvCell(c))
      .join(","),
  );
  return `\uFEFF${[header, currentRow, ...presetRows].join("\n")}`;
}

export function buildBoneInlineExportPack(
  snapshot: BoneInlineSnapshot,
  presets: readonly BoneInlinePreset[],
  nowIso?: string,
): BoneInlineExportPack | null {
  const customs = presets.filter((p) => !p.builtIn);
  if (customs.length === 0) return null;
  return {
    schema: BONE_DEFORM_INLINE_PACK_SCHEMA,
    version: BONE_DEFORM_INLINE_PACK_VERSION,
    exportedAt: nowIso ?? new Date().toISOString(),
    summary: {
      method: snapshot.method,
      motionPreset: snapshot.motionPreset,
      verdictLabel: sanitizeBoneInlineText(snapshot.verdictLabel, 64),
      actualReuseCount: safeFinite(snapshot.actualReuseCount),
      totalMinutes: safeFinite(snapshot.totalMinutes),
      timeReductionPercent: safeFinite(snapshot.timeReductionPercent),
      baseArtworkMatchPercent: safeFinite(snapshot.baseArtworkMatchPercent),
      costumeMismatchCount: safeFinite(snapshot.costumeMismatchCount),
    },
    presets: customs.map((p) => ({
      name: sanitizeBoneInlineText(p.name, 48),
      note: sanitizeBoneInlineText(p.note, 120),
      favorite: Boolean(p.favorite),
      method: p.method,
      motionPreset: p.motionPreset,
    })),
  };
}

export function formatBoneEvalJson(
  snapshot: BoneInlineSnapshot,
  presets: readonly BoneInlinePreset[],
  nowIso?: string,
): string {
  const pack = buildBoneInlineExportPack(snapshot, presets, nowIso);
  if (!pack) return "";
  return JSON.stringify(pack, null, 2);
}

function makeUniqueName(baseName: string, existingNames: ReadonlySet<string>): string {
  let idx = 2;
  let candidate = `${baseName} (${idx})`;
  while (existingNames.has(candidate)) {
    idx += 1;
    candidate = `${baseName} (${idx})`;
  }
  return candidate;
}

export function importBoneInlinePack(params: {
  rawJson: string;
  existingPresets: readonly BoneInlinePreset[];
  policy: BoneInlineDuplicatePolicy;
  nowIso?: string;
}): BoneInlineImportResult {
  const raw = params.rawJson.trim();
  const basePresets = [...params.existingPresets];
  if (!raw) {
    return {
      ok: false,
      message: "取り込む JSON パックを貼り付けてください",
      presets: basePresets,
      addedCount: 0,
      updatedCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      sanitizedCount: 0,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      message: "JSON 形式が破損しているため取り込めませんでした",
      presets: basePresets,
      addedCount: 0,
      updatedCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      sanitizedCount: 0,
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      message: "JSON パックの構造が不正です",
      presets: basePresets,
      addedCount: 0,
      updatedCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      sanitizedCount: 0,
    };
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== BONE_DEFORM_INLINE_PACK_SCHEMA) {
    return {
      ok: false,
      message: "未対応の検証基準パック形式です",
      presets: basePresets,
      addedCount: 0,
      updatedCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      sanitizedCount: 0,
    };
  }
  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return {
      ok: false,
      message: "取り込む検証基準が 0 件のため処理を中止しました",
      presets: basePresets,
      addedCount: 0,
      updatedCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      sanitizedCount: 0,
    };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  const working = [...basePresets];
  let addedCount = 0;
  let updatedCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of pack.presets) {
    if (!rawItem || typeof rawItem !== "object") {
      sanitizedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const cleanName = sanitizeBoneInlineText(typeof item.name === "string" ? item.name : "", 48);
    if (!cleanName) {
      sanitizedCount += 1;
      continue;
    }
    const cleanNote = sanitizeBoneInlineText(typeof item.note === "string" ? item.note : "", 120);
    const methodRes = normalizeMethod(item.method);
    const motionRes = normalizeMotion(item.motionPreset);
    if (methodRes.sanitized) sanitizedCount += 1;
    if (motionRes.sanitized) sanitizedCount += 1;
    const fav = Boolean(item.favorite);

    const existingIdx = working.findIndex((p) => p.name === cleanName);
    if (existingIdx >= 0) {
      const existing = working[existingIdx];
      if (params.policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (params.policy === "overwrite" && !existing.builtIn) {
        working[existingIdx] = {
          ...existing,
          note: cleanNote,
          favorite: fav,
          method: methodRes.value,
          motionPreset: motionRes.value,
          updatedAt: nowIso,
        };
        updatedCount += 1;
        continue;
      }
      // For rename policy or built-in name collision under overwrite, save under a unique name
      const uniqueName = makeUniqueName(cleanName, new Set(working.map((p) => p.name)));
      working.push({
        id: generateCustomId(working, nowIso),
        name: uniqueName,
        note: cleanNote,
        favorite: fav,
        builtIn: false,
        method: methodRes.value,
        motionPreset: motionRes.value,
        updatedAt: nowIso,
      });
      renamedCount += 1;
      continue;
    }

    working.push({
      id: generateCustomId(working, nowIso),
      name: cleanName,
      note: cleanNote,
      favorite: fav,
      builtIn: false,
      method: methodRes.value,
      motionPreset: motionRes.value,
      updatedAt: nowIso,
    });
    addedCount += 1;
  }

  const totalApplied = addedCount + updatedCount + renamedCount;
  if (totalApplied === 0 && skippedCount === 0) {
    return {
      ok: false,
      message: "有効な検証基準が見つからず取り込めませんでした",
      presets: basePresets,
      addedCount: 0,
      updatedCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      sanitizedCount,
    };
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加${addedCount}`);
  if (updatedCount > 0) parts.push(`上書き${updatedCount}`);
  if (renamedCount > 0) parts.push(`別名${renamedCount}`);
  if (skippedCount > 0) parts.push(`スキップ${skippedCount}`);
  if (sanitizedCount > 0) parts.push(`補正${sanitizedCount}`);
  return {
    ok: true,
    message: `基準パックを取込完了（${parts.join("・")}）`,
    presets: sortBonePresets(working),
    addedCount,
    updatedCount,
    renamedCount,
    skippedCount,
    sanitizedCount,
  };
}
