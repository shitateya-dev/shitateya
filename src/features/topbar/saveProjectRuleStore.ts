import type { ProductionDeliverableKindDto } from "../../generated/bindings";
import type { SeriesAssignmentDraft } from "../project/SeriesAssignmentControls";

export const SAVE_PROJECT_RULES_STORAGE_KEY = "shitateya.topbar.saveProjectRules.v1";
export const SAVE_PROJECT_RULE_PACK_SCHEMA = "shitateya.saveProjectRulePack.v1";
export const SAVE_PROJECT_RULE_HISTORY_MAX = 50;
export const SAVE_PROJECT_RULE_LABEL_MAX_LEN = 60;
export const SAVE_PROJECT_RULE_MEMO_MAX_LEN = 200;
export const SAVE_PROJECT_RULE_PREFIX_MAX_LEN = 32;

export type SaveProjectRuleSeparator = "_" | "-" | "";
export type SaveProjectRuleImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface SaveProjectRuleStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface SaveProjectNamingConfig {
  readonly prefix: string;
  readonly separator: SaveProjectRuleSeparator;
  readonly includeDate: boolean;
  readonly includeVersion: boolean;
  readonly versionNumber: number;
  readonly assignmentMode: "standalone" | "series";
  readonly deliverableKind: ProductionDeliverableKindDto;
  readonly shareSeriesSettings: boolean;
}

export interface SaveProjectRulePreset extends SaveProjectNamingConfig {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isBuiltIn: boolean;
}

export interface SaveProjectDraftSnapshot extends SaveProjectNamingConfig {
  readonly fileName: string;
}

export interface SaveProjectRuleHistoryState {
  readonly entries: readonly SaveProjectDraftSnapshot[];
  readonly index: number;
}

export interface SaveProjectRuleDiffResult {
  readonly count: number;
  readonly fields: readonly (
    | "fileName"
    | "prefix"
    | "separator"
    | "includeDate"
    | "includeVersion"
    | "assignmentMode"
    | "shareSeriesSettings"
  )[];
}

export interface LoadSaveProjectRulesResult {
  readonly rules: SaveProjectRulePreset[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface ExportSaveProjectRulePackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportSaveProjectRuleSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportSaveProjectRulePackResult {
  readonly ok: boolean;
  readonly nextCustomRules: SaveProjectRulePreset[];
  readonly summary: ImportSaveProjectRuleSummary;
  readonly error?: string;
}

export const BUILT_IN_SAVE_PROJECT_RULES: readonly SaveProjectRulePreset[] = [
  {
    id: "builtin_standard",
    label: "標準保存",
    memo: "接頭辞なしの標準的な単発作品保存ルール",
    prefix: "",
    separator: "_",
    includeDate: false,
    includeVersion: false,
    versionNumber: 1,
    assignmentMode: "standalone",
    deliverableKind: "standalone",
    shareSeriesSettings: false,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_dated_delivery",
    label: "日付付き納品",
    memo: "日付と版数を付与して提出版を整理するルール",
    prefix: "DLV",
    separator: "_",
    includeDate: true,
    includeVersion: true,
    versionNumber: 1,
    assignmentMode: "standalone",
    deliverableKind: "standalone",
    shareSeriesSettings: false,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_episode_serial",
    label: "話数連番管理",
    memo: "シリーズ紐づけと共通設定共有を前提とした話数ルール",
    prefix: "EP",
    separator: "-",
    includeDate: false,
    includeVersion: true,
    versionNumber: 1,
    assignmentMode: "series",
    deliverableKind: "main",
    shareSeriesSettings: true,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
];

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

const VALID_DELIVERABLE_KINDS: readonly ProductionDeliverableKindDto[] = [
  "standalone",
  "main",
  "trailer",
  "teaser",
  "digest",
  "bonus",
];

let memoryCustomRules: SaveProjectRulePreset[] = [];

function resolveStorage(
  explicit?: SaveProjectRuleStorageLike | null,
): SaveProjectRuleStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to in-memory store
  }
  return null;
}

export function stripControlChars(raw: string): string {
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

export function scrubAbsolutePaths(raw: string): string {
  let next = raw;
  for (const pattern of ABSOLUTE_PATH_PATTERNS) {
    next = next.replace(pattern, (match) => {
      const leading = match.startsWith(" ") || match.startsWith("(") ? match[0] : "";
      return `${leading}[path]`;
    });
  }
  return next;
}

export function sanitizeRuleText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function sanitizeRulePrefix(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let next = stripControlChars(raw)
    .replaceAll("..", "")
    .replace(/[/\\:*?"<>|]/g, "")
    .replace(/\s+/g, "_")
    .trim();
  if (next.length > SAVE_PROJECT_RULE_PREFIX_MAX_LEN) {
    next = next.slice(0, SAVE_PROJECT_RULE_PREFIX_MAX_LEN);
  }
  return next;
}

export function hasDangerousFilenameChars(raw: string): boolean {
  return raw.includes("/") || raw.includes("\\") || raw.includes("..") || /[:*?"<>|]/.test(raw);
}

export function isValidSeparator(raw: unknown): raw is SaveProjectRuleSeparator {
  return raw === "_" || raw === "-" || raw === "";
}

export function isValidDeliverableKind(raw: unknown): raw is ProductionDeliverableKindDto {
  return (
    typeof raw === "string" && VALID_DELIVERABLE_KINDS.includes(raw as ProductionDeliverableKindDto)
  );
}

export function isBuiltInSaveProjectRuleId(id: string): boolean {
  return BUILT_IN_SAVE_PROJECT_RULES.some((rule) => rule.id === id);
}

export function isBuiltInSaveProjectRuleLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase();
  return BUILT_IN_SAVE_PROJECT_RULES.some((rule) => rule.label.trim().toLowerCase() === normalized);
}

export function clampVersionNumber(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
  return Math.min(999, Math.max(1, Math.round(raw)));
}

export function sortSaveProjectRules(
  rules: readonly SaveProjectRulePreset[],
): SaveProjectRulePreset[] {
  return [...rules].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    return 0;
  });
}

export function formatRuleDateStamp(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function applyNamingRuleToFileName(
  currentFileName: string,
  config: SaveProjectNamingConfig,
  now: Date = new Date(),
): string {
  const rawStem = stripControlChars(currentFileName)
    .replace(/\.sht$/i, "")
    .replaceAll("..", "")
    .replace(/[/\\:*?"<>|]/g, "")
    .trim();
  const safeBase = rawStem || "project";
  const sep = config.separator;
  const parts: string[] = [];
  const safePrefix = sanitizeRulePrefix(config.prefix);
  if (safePrefix) parts.push(safePrefix);
  parts.push(safeBase);
  if (config.includeDate) parts.push(formatRuleDateStamp(now));
  if (config.includeVersion) {
    const v = String(clampVersionNumber(config.versionNumber)).padStart(2, "0");
    parts.push(`v${v}`);
  }
  return `${parts.join(sep)}.sht`;
}

export function buildSaveProjectDraftSnapshot(
  fileName: string,
  config: SaveProjectNamingConfig,
): SaveProjectDraftSnapshot {
  return {
    fileName,
    prefix: sanitizeRulePrefix(config.prefix),
    separator: isValidSeparator(config.separator) ? config.separator : "_",
    includeDate: config.includeDate,
    includeVersion: config.includeVersion,
    versionNumber: clampVersionNumber(config.versionNumber),
    assignmentMode: config.assignmentMode,
    deliverableKind: isValidDeliverableKind(config.deliverableKind)
      ? config.deliverableKind
      : "standalone",
    shareSeriesSettings: config.shareSeriesSettings,
  };
}

export function buildSaveProjectNamingConfigFromAssignment(
  assignment: SeriesAssignmentDraft,
  prefix: string,
  separator: SaveProjectRuleSeparator,
  includeDate: boolean,
  includeVersion: boolean,
  versionNumber: number,
): SaveProjectNamingConfig {
  return {
    prefix: sanitizeRulePrefix(prefix),
    separator,
    includeDate,
    includeVersion,
    versionNumber: clampVersionNumber(versionNumber),
    assignmentMode: assignment.mode,
    deliverableKind: assignment.deliverableKind,
    shareSeriesSettings: assignment.shareSeriesSettings,
  };
}

export function areSaveProjectSnapshotsEqual(
  a: SaveProjectDraftSnapshot,
  b: SaveProjectDraftSnapshot,
): boolean {
  return (
    a.fileName === b.fileName &&
    a.prefix === b.prefix &&
    a.separator === b.separator &&
    a.includeDate === b.includeDate &&
    a.includeVersion === b.includeVersion &&
    a.versionNumber === b.versionNumber &&
    a.assignmentMode === b.assignmentMode &&
    a.deliverableKind === b.deliverableKind &&
    a.shareSeriesSettings === b.shareSeriesSettings
  );
}

export function createSaveProjectRuleHistory(
  initial: SaveProjectDraftSnapshot,
): SaveProjectRuleHistoryState {
  return { entries: [initial], index: 0 };
}

export function pushSaveProjectRuleHistory(
  history: SaveProjectRuleHistoryState,
  next: SaveProjectDraftSnapshot,
): SaveProjectRuleHistoryState {
  const current = history.entries[history.index];
  if (current && areSaveProjectSnapshotsEqual(current, next)) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(next);
  if (sliced.length > SAVE_PROJECT_RULE_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - SAVE_PROJECT_RULE_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoSaveProjectRuleHistory(
  history: SaveProjectRuleHistoryState,
): SaveProjectRuleHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoSaveProjectRuleHistory(
  history: SaveProjectRuleHistoryState,
): SaveProjectRuleHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeSaveProjectRuleDiff(
  a: SaveProjectDraftSnapshot | null,
  b: SaveProjectDraftSnapshot | null,
): SaveProjectRuleDiffResult {
  if (!a || !b) return { count: 0, fields: [] };
  const fields: SaveProjectRuleDiffResult["fields"][number][] = [];
  if (a.fileName !== b.fileName) fields.push("fileName");
  if (a.prefix !== b.prefix) fields.push("prefix");
  if (a.separator !== b.separator) fields.push("separator");
  if (a.includeDate !== b.includeDate) fields.push("includeDate");
  if (a.includeVersion !== b.includeVersion || a.versionNumber !== b.versionNumber) {
    fields.push("includeVersion");
  }
  if (a.assignmentMode !== b.assignmentMode || a.deliverableKind !== b.deliverableKind) {
    fields.push("assignmentMode");
  }
  if (a.shareSeriesSettings !== b.shareSeriesSettings) fields.push("shareSeriesSettings");
  return { count: fields.length, fields };
}

function generateRuleId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `save_rule_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `save_rule_custom_${seq}`;
  }
  return candidate;
}

export function filterSaveProjectRules(
  rules: readonly SaveProjectRulePreset[],
  query: string,
): SaveProjectRulePreset[] {
  const ordered = sortSaveProjectRules(rules);
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((item) => {
    const modeLabel = item.assignmentMode === "series" ? "シリーズ" : "単発";
    const dateLabel = item.includeDate ? "日付" : "";
    const verLabel = item.includeVersion ? "版数" : "";
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      item.prefix.toLowerCase().includes(q) ||
      modeLabel.includes(q) ||
      dateLabel.includes(q) ||
      verLabel.includes(q)
    );
  });
}

export function loadSaveProjectCustomRules(
  storage?: SaveProjectRuleStorageLike | null,
): LoadSaveProjectRulesResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      rules: sortSaveProjectRules(memoryCustomRules.map((item) => ({ ...item }))),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(SAVE_PROJECT_RULES_STORAGE_KEY);
    if (!raw) {
      return { rules: [], recoveredCorruptCount: 0, storageCorrupt: false };
    }
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { rules?: unknown }).rules)
        ? (parsed as { rules: unknown[] }).rules
        : null;
    if (!rawList) {
      return { rules: [], recoveredCorruptCount: 0, storageCorrupt: true };
    }
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const restored: SaveProjectRulePreset[] = [];
    let corruptCount = 0;

    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        corruptCount += 1;
        continue;
      }
      const obj = rawItem as Record<string, unknown>;
      const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
      const label = sanitizeRuleText(obj.label, SAVE_PROJECT_RULE_LABEL_MAX_LEN);
      if (
        !id ||
        isBuiltInSaveProjectRuleId(id) ||
        !label ||
        isBuiltInSaveProjectRuleLabel(label) ||
        seenIds.has(id) ||
        seenLabels.has(label.toLowerCase()) ||
        (obj.separator !== undefined && !isValidSeparator(obj.separator))
      ) {
        corruptCount += 1;
        continue;
      }
      if (typeof obj.prefix === "string" && hasDangerousFilenameChars(obj.prefix)) {
        corruptCount += 1;
        continue;
      }
      const mode = obj.assignmentMode === "series" ? "series" : "standalone";
      const deliverableKind = isValidDeliverableKind(obj.deliverableKind)
        ? obj.deliverableKind
        : mode === "series"
          ? "main"
          : "standalone";
      seenIds.add(id);
      seenLabels.add(label.toLowerCase());
      restored.push({
        id,
        label,
        memo: sanitizeRuleText(obj.memo, SAVE_PROJECT_RULE_MEMO_MAX_LEN),
        prefix: sanitizeRulePrefix(obj.prefix ?? ""),
        separator: isValidSeparator(obj.separator) ? obj.separator : "_",
        includeDate: obj.includeDate === true,
        includeVersion: obj.includeVersion === true,
        versionNumber: clampVersionNumber(obj.versionNumber),
        assignmentMode: mode,
        deliverableKind,
        shareSeriesSettings: mode === "series" ? obj.shareSeriesSettings === true : false,
        favorite: obj.favorite === true,
        updatedAt:
          typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.round(obj.updatedAt)
            : 0,
        isBuiltIn: false,
      });
    }
    return {
      rules: sortSaveProjectRules(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { rules: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveSaveProjectCustomRules(
  customRules: readonly SaveProjectRulePreset[],
  storage?: SaveProjectRuleStorageLike | null,
): void {
  const onlyCustom = sortSaveProjectRules(customRules.filter((r) => !r.isBuiltIn));
  memoryCustomRules = onlyCustom.map((item) => ({ ...item }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      SAVE_PROJECT_RULES_STORAGE_KEY,
      JSON.stringify({ version: 1, rules: onlyCustom }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export interface CreateSaveProjectRuleInput extends SaveProjectNamingConfig {
  readonly label: string;
  readonly memo?: string;
  readonly favorite?: boolean;
}

export type CreateSaveProjectRuleResult =
  | {
      readonly ok: true;
      readonly rule: SaveProjectRulePreset;
      readonly nextCustomRules: SaveProjectRulePreset[];
    }
  | { readonly ok: false; readonly error: string };

export function createSaveProjectCustomRule(
  input: CreateSaveProjectRuleInput,
  existingCustomRules: readonly SaveProjectRulePreset[],
  nowMs: number = Date.now(),
): CreateSaveProjectRuleResult {
  const label = sanitizeRuleText(input.label, SAVE_PROJECT_RULE_LABEL_MAX_LEN);
  if (!label) {
    return { ok: false, error: "ルール名を入力してください。" };
  }
  if (hasDangerousFilenameChars(input.prefix)) {
    return { ok: false, error: "接頭辞に危険なファイル名文字（/ \\ .. など）は使えません。" };
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInSaveProjectRuleLabel(label) ||
    existingCustomRules.some((r) => r.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingCustomRules.map((r) => r.id));
  const rule: SaveProjectRulePreset = {
    id: generateRuleId(existingIds),
    label,
    memo: sanitizeRuleText(input.memo ?? "", SAVE_PROJECT_RULE_MEMO_MAX_LEN),
    prefix: sanitizeRulePrefix(input.prefix),
    separator: isValidSeparator(input.separator) ? input.separator : "_",
    includeDate: input.includeDate,
    includeVersion: input.includeVersion,
    versionNumber: clampVersionNumber(input.versionNumber),
    assignmentMode: input.assignmentMode,
    deliverableKind: isValidDeliverableKind(input.deliverableKind)
      ? input.deliverableKind
      : input.assignmentMode === "series"
        ? "main"
        : "standalone",
    shareSeriesSettings: input.assignmentMode === "series" ? input.shareSeriesSettings : false,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isBuiltIn: false,
  };
  return {
    ok: true,
    rule,
    nextCustomRules: sortSaveProjectRules([...existingCustomRules, rule]),
  };
}

export function toggleSaveProjectRuleFavorite(
  customRules: readonly SaveProjectRulePreset[],
  ruleId: string,
): SaveProjectRulePreset[] {
  if (isBuiltInSaveProjectRuleId(ruleId)) return sortSaveProjectRules(customRules);
  return sortSaveProjectRules(
    customRules.map((item) => (item.id === ruleId ? { ...item, favorite: !item.favorite } : item)),
  );
}

export function removeSaveProjectCustomRule(
  customRules: readonly SaveProjectRulePreset[],
  ruleId: string,
): SaveProjectRulePreset[] {
  if (isBuiltInSaveProjectRuleId(ruleId)) return sortSaveProjectRules(customRules);
  return sortSaveProjectRules(customRules.filter((item) => item.id !== ruleId));
}

export function escapeCsvFormulaCell(raw: string): string {
  const cleaned = stripControlChars(raw);
  const needsGuard =
    cleaned.length > 0 &&
    (cleaned[0] === "=" ||
      cleaned[0] === "+" ||
      cleaned[0] === "-" ||
      cleaned[0] === "@" ||
      raw.startsWith("\t") ||
      raw.startsWith("\r"));
  const guarded = needsGuard ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function escapeMarkdownCell(raw: string): string {
  return scrubAbsolutePaths(stripControlChars(raw)).replace(/\|/g, "\\|").trim() || "-";
}

function formatSeparatorLabel(sep: SaveProjectRuleSeparator): string {
  if (sep === "_") return "アンダースコア (_)";
  if (sep === "-") return "ハイフン (-)";
  return "区切りなし";
}

export function formatSaveProjectRulesMarkdown(
  current: SaveProjectDraftSnapshot,
  customRules: readonly SaveProjectRulePreset[],
): string {
  const lines: string[] = [
    "# 作品ファイル命名・保存ルール仕様書",
    "",
    "## 現在の設定",
    `- ファイル名: ${escapeMarkdownCell(current.fileName)}`,
    `- 接頭辞: ${escapeMarkdownCell(current.prefix || "なし")}`,
    `- 区切り: ${formatSeparatorLabel(current.separator)}`,
    `- 日付付与: ${current.includeDate ? "オン" : "オフ"}`,
    `- 版数付与: ${current.includeVersion ? `オン (v${String(current.versionNumber).padStart(2, "0")})` : "オフ"}`,
    `- 登録方針: ${current.assignmentMode === "series" ? "シリーズ紐づけ" : "単発作品"}`,
    `- 共通設定共有: ${current.shareSeriesSettings ? "オン" : "オフ"}`,
    "",
    `## 保存済み独自ルール（${customRules.length}件）`,
  ];
  const ordered = sortSaveProjectRules(customRules);
  if (ordered.length === 0) {
    lines.push("保存済みの独自ルールはありません。");
  } else {
    lines.push("| 固定 | ルール名 | 接頭辞 | 区切り | 日付 | 版数 | 方針 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const item of ordered) {
      lines.push(
        `| ${item.favorite ? "★" : "-"} | ${escapeMarkdownCell(item.label)} | ${escapeMarkdownCell(item.prefix || "なし")} | ${item.separator || "なし"} | ${item.includeDate ? "あり" : "なし"} | ${item.includeVersion ? `v${String(item.versionNumber).padStart(2, "0")}` : "なし"} | ${item.assignmentMode === "series" ? "シリーズ" : "単発"} | ${escapeMarkdownCell(item.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatSaveProjectRulesCsv(
  current: SaveProjectDraftSnapshot,
  customRules: readonly SaveProjectRulePreset[],
): string {
  const header = ["区分", "固定", "ルール名", "接頭辞", "区切り", "日付", "版数", "方針", "メモ"]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [
    [
      "現在設定",
      "-",
      scrubAbsolutePaths(current.fileName),
      scrubAbsolutePaths(current.prefix),
      current.separator || "なし",
      current.includeDate ? "あり" : "なし",
      current.includeVersion ? `v${String(current.versionNumber).padStart(2, "0")}` : "なし",
      current.assignmentMode === "series" ? "シリーズ" : "単発",
      "",
    ]
      .map(escapeCsvFormulaCell)
      .join(","),
  ];
  for (const item of sortSaveProjectRules(customRules)) {
    rows.push(
      [
        "独自ルール",
        item.favorite ? "★" : "",
        scrubAbsolutePaths(item.label),
        scrubAbsolutePaths(item.prefix),
        item.separator || "なし",
        item.includeDate ? "あり" : "なし",
        item.includeVersion ? `v${String(item.versionNumber).padStart(2, "0")}` : "なし",
        item.assignmentMode === "series" ? "シリーズ" : "単発",
        scrubAbsolutePaths(item.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatSaveProjectRulePackJson(
  customRules: readonly SaveProjectRulePreset[],
  exportedAtIso: string = new Date().toISOString(),
): ExportSaveProjectRulePackResult {
  const ordered = sortSaveProjectRules(customRules.filter((r) => !r.isBuiltIn));
  if (ordered.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自ルールが0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: SAVE_PROJECT_RULE_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    rules: ordered.map((item) => ({
      label: sanitizeRuleText(item.label, SAVE_PROJECT_RULE_LABEL_MAX_LEN),
      memo: sanitizeRuleText(item.memo, SAVE_PROJECT_RULE_MEMO_MAX_LEN),
      prefix: sanitizeRulePrefix(item.prefix),
      separator: item.separator,
      includeDate: item.includeDate,
      includeVersion: item.includeVersion,
      versionNumber: item.versionNumber,
      assignmentMode: item.assignmentMode,
      deliverableKind: item.deliverableKind,
      shareSeriesSettings: item.shareSeriesSettings,
      favorite: item.favorite,
    })),
  };
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

function makeUniqueRenamedLabel(baseLabel: string, takenLabels: ReadonlySet<string>): string {
  let seq = 2;
  let candidate = `${baseLabel} (${seq})`;
  while (
    isBuiltInSaveProjectRuleLabel(candidate) ||
    takenLabels.has(candidate.trim().toLowerCase())
  ) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(
      0,
      Math.max(1, SAVE_PROJECT_RULE_LABEL_MAX_LEN - suffix.length),
    );
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importSaveProjectRulePackJson(
  rawJson: string,
  existingCustomRules: readonly SaveProjectRulePreset[],
  policy: SaveProjectRuleImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportSaveProjectRulePackResult {
  const emptySummary: ImportSaveProjectRuleSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextCustomRules: sortSaveProjectRules(existingCustomRules),
      summary: emptySummary,
      error: "取り込むJSONデータを入力または選択してください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      nextCustomRules: sortSaveProjectRules(existingCustomRules),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextCustomRules: sortSaveProjectRules(existingCustomRules),
      summary: emptySummary,
      error: "保存ルールパック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.schema !== SAVE_PROJECT_RULE_PACK_SCHEMA ||
    obj.version !== 1 ||
    !Array.isArray(obj.rules)
  ) {
    return {
      ok: false,
      nextCustomRules: sortSaveProjectRules(existingCustomRules),
      summary: emptySummary,
      error: `対応形式（${SAVE_PROJECT_RULE_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextRules = existingCustomRules.filter((r) => !r.isBuiltIn).map((r) => ({ ...r }));
  const existingIds = new Set(nextRules.map((r) => r.id));
  const takenLabels = new Set(nextRules.map((r) => r.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.rules) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizeRuleText(entry.label, SAVE_PROJECT_RULE_LABEL_MAX_LEN);
    if (!rawLabel) {
      rejected += 1;
      continue;
    }
    if (typeof entry.prefix === "string" && hasDangerousFilenameChars(entry.prefix)) {
      rejected += 1;
      continue;
    }
    if (entry.separator !== undefined && !isValidSeparator(entry.separator)) {
      rejected += 1;
      continue;
    }
    const mode = entry.assignmentMode === "series" ? "series" : "standalone";
    const ruleBody = {
      memo: sanitizeRuleText(entry.memo ?? "", SAVE_PROJECT_RULE_MEMO_MAX_LEN),
      prefix: sanitizeRulePrefix(entry.prefix ?? ""),
      separator: isValidSeparator(entry.separator) ? entry.separator : ("_" as const),
      includeDate: entry.includeDate === true,
      includeVersion: entry.includeVersion === true,
      versionNumber: clampVersionNumber(entry.versionNumber),
      assignmentMode: mode as "standalone" | "series",
      deliverableKind: isValidDeliverableKind(entry.deliverableKind)
        ? entry.deliverableKind
        : mode === "series"
          ? ("main" as const)
          : ("standalone" as const),
      shareSeriesSettings: mode === "series" ? entry.shareSeriesSettings === true : false,
      favorite: entry.favorite === true,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isBuiltIn: false,
    };

    const builtInConflict = isBuiltInSaveProjectRuleLabel(rawLabel);
    const existingIdx = nextRules.findIndex(
      (r) => r.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );

    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generateRuleId(existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextRules.push({ id, label: finalLabel, ...ruleBody });
        renamed += 1;
      } else {
        skipped += 1;
      }
      continue;
    }

    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        const cur = nextRules[existingIdx];
        nextRules[existingIdx] = { ...cur, label: rawLabel, ...ruleBody };
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generateRuleId(existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextRules.push({ id, label: finalLabel, ...ruleBody });
      renamed += 1;
      continue;
    }

    const id = generateRuleId(existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextRules.push({ id, label: rawLabel, ...ruleBody });
    added += 1;
  }

  return {
    ok: true,
    nextCustomRules: sortSaveProjectRules(nextRules),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
