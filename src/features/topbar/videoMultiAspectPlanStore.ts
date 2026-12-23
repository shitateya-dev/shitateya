import type { VideoAspectReframeModeDto } from "../../generated/bindings";
import {
  buildMultiAspectVariantTargets,
  buildVariantPreviewFilename,
  VIDEO_MULTI_ASPECT_PRESETS,
  VIDEO_REFRAME_MODE_OPTIONS,
  type VideoMultiAspectPresetId,
} from "./videoMultiAspectPlan";

export const MULTI_ASPECT_PLANS_STORAGE_KEY = "shitateya.topbar.videoMultiAspectPlans.v1";
export const MULTI_ASPECT_PLAN_PACK_SCHEMA = "shitateya.videoMultiAspectPlanPack.v1";
export const MULTI_ASPECT_HISTORY_MAX = 50;
export const MULTI_ASPECT_LABEL_MAX_LEN = 60;
export const MULTI_ASPECT_MEMO_MAX_LEN = 200;

export type MultiAspectImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface MultiAspectStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface MultiAspectPlanConfig {
  readonly selectedIds: readonly VideoMultiAspectPresetId[];
  readonly reframeMode: VideoAspectReframeModeDto;
  readonly subtitleSafeReflow: boolean;
}

export interface MultiAspectPlanPreset extends MultiAspectPlanConfig {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isBuiltIn: boolean;
}

export interface MultiAspectHistoryState {
  readonly entries: readonly MultiAspectPlanConfig[];
  readonly index: number;
}

export interface MultiAspectDiffResult {
  readonly count: number;
  readonly variantCountDelta: number;
  readonly fields: readonly ("selectedIds" | "reframeMode" | "subtitleSafeReflow")[];
}

export interface LoadMultiAspectPlansResult {
  readonly plans: MultiAspectPlanPreset[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface ExportMultiAspectPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportMultiAspectSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportMultiAspectPackResult {
  readonly ok: boolean;
  readonly nextCustomPlans: MultiAspectPlanPreset[];
  readonly summary: ImportMultiAspectSummary;
  readonly error?: string;
}

export const BUILT_IN_MULTI_ASPECT_PLANS: readonly MultiAspectPlanPreset[] = [
  {
    id: "builtin_all_media",
    label: "全媒体フル展開",
    memo: "横長・縦型・正方形・Instagram 4:5 を一括出力",
    selectedIds: ["youtube_16_9", "shorts_9_16", "sns_square_1_1", "instagram_feed_4_5"],
    reframeMode: "blur_fill",
    subtitleSafeReflow: true,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_vertical_focus",
    label: "縦型ショート集中",
    memo: "Shorts / リール / TikTok と 4:5 フィード特化",
    selectedIds: ["shorts_9_16", "instagram_feed_4_5"],
    reframeMode: "cover_crop",
    subtitleSafeReflow: true,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_wide_square",
    label: "横長＋正方形標準",
    memo: "本編 16:9 と SNS 正方形 1:1 の標準組合せ",
    selectedIds: ["youtube_16_9", "sns_square_1_1"],
    reframeMode: "contain_letterbox",
    subtitleSafeReflow: false,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
];

const VALID_TARGET_IDS: ReadonlySet<string> = new Set(VIDEO_MULTI_ASPECT_PRESETS.map((p) => p.id));
const VALID_REFRAME_MODES: ReadonlySet<string> = new Set(
  VIDEO_REFRAME_MODE_OPTIONS.map((o) => o.id),
);

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryCustomPlans: MultiAspectPlanPreset[] = [];

function resolveStorage(explicit?: MultiAspectStorageLike | null): MultiAspectStorageLike | null {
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

export function sanitizePlanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isValidTargetId(raw: unknown): raw is VideoMultiAspectPresetId {
  return typeof raw === "string" && VALID_TARGET_IDS.has(raw);
}

export function isValidReframeMode(raw: unknown): raw is VideoAspectReframeModeDto {
  return typeof raw === "string" && VALID_REFRAME_MODES.has(raw);
}

export function isBuiltInMultiAspectPlanId(id: string): boolean {
  return BUILT_IN_MULTI_ASPECT_PLANS.some((p) => p.id === id);
}

export function isBuiltInMultiAspectPlanLabel(label: string): boolean {
  const norm = label.trim().toLowerCase();
  return BUILT_IN_MULTI_ASPECT_PLANS.some((p) => p.label.trim().toLowerCase() === norm);
}

function parseStrictTargetIds(raw: unknown): VideoMultiAspectPresetId[] | null {
  if (!Array.isArray(raw)) return null;
  const unique = new Set<VideoMultiAspectPresetId>();
  for (const item of raw) {
    if (!isValidTargetId(item)) return null;
    unique.add(item);
  }
  return [...unique];
}

function normalizeTargetKey(ids: readonly VideoMultiAspectPresetId[]): string {
  return [...new Set(ids)].sort().join("|");
}

export function sortMultiAspectPlans(
  plans: readonly MultiAspectPlanPreset[],
): MultiAspectPlanPreset[] {
  return [...plans].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    return 0;
  });
}

export function filterMultiAspectPlans(
  plans: readonly MultiAspectPlanPreset[],
  query: string,
): MultiAspectPlanPreset[] {
  const ordered = sortMultiAspectPlans(plans);
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((item) => {
    const modeLabel =
      VIDEO_REFRAME_MODE_OPTIONS.find((o) => o.id === item.reframeMode)?.label ?? "";
    const aspects = item.selectedIds
      .map((id) => VIDEO_MULTI_ASPECT_PRESETS.find((p) => p.id === id)?.aspectLabel ?? "")
      .join(" ");
    const countText = `${item.selectedIds.length}本`;
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      modeLabel.toLowerCase().includes(q) ||
      aspects.toLowerCase().includes(q) ||
      countText.includes(q)
    );
  });
}

export function areMultiAspectConfigsEqual(
  a: MultiAspectPlanConfig,
  b: MultiAspectPlanConfig,
): boolean {
  return (
    a.reframeMode === b.reframeMode &&
    a.subtitleSafeReflow === b.subtitleSafeReflow &&
    normalizeTargetKey(a.selectedIds) === normalizeTargetKey(b.selectedIds)
  );
}

export function createMultiAspectHistory(initial: MultiAspectPlanConfig): MultiAspectHistoryState {
  return { entries: [{ ...initial, selectedIds: [...initial.selectedIds] }], index: 0 };
}

export function pushMultiAspectHistory(
  history: MultiAspectHistoryState,
  next: MultiAspectPlanConfig,
): MultiAspectHistoryState {
  const cur = history.entries[history.index];
  if (cur && areMultiAspectConfigsEqual(cur, next)) return history;
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push({ ...next, selectedIds: [...next.selectedIds] });
  if (sliced.length > MULTI_ASPECT_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - MULTI_ASPECT_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoMultiAspectHistory(history: MultiAspectHistoryState): MultiAspectHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoMultiAspectHistory(history: MultiAspectHistoryState): MultiAspectHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeMultiAspectDiff(
  a: MultiAspectPlanConfig | null,
  b: MultiAspectPlanConfig | null,
): MultiAspectDiffResult {
  if (!a || !b) return { count: 0, variantCountDelta: 0, fields: [] };
  const fields: MultiAspectDiffResult["fields"][number][] = [];
  if (normalizeTargetKey(a.selectedIds) !== normalizeTargetKey(b.selectedIds)) {
    fields.push("selectedIds");
  }
  if (a.reframeMode !== b.reframeMode) fields.push("reframeMode");
  if (a.subtitleSafeReflow !== b.subtitleSafeReflow) fields.push("subtitleSafeReflow");
  return {
    count: fields.length,
    variantCountDelta: b.selectedIds.length - a.selectedIds.length,
    fields,
  };
}

function generatePlanId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `aspect_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `aspect_custom_${seq}`;
  }
  return candidate;
}

export function loadMultiAspectCustomPlans(
  storage?: MultiAspectStorageLike | null,
): LoadMultiAspectPlansResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      plans: sortMultiAspectPlans(memoryCustomPlans.map((p) => ({ ...p }))),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(MULTI_ASPECT_PLANS_STORAGE_KEY);
    if (!raw) return { plans: [], recoveredCorruptCount: 0, storageCorrupt: false };
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { plans?: unknown }).plans)
        ? (parsed as { plans: unknown[] }).plans
        : null;
    if (!rawList) return { plans: [], recoveredCorruptCount: 0, storageCorrupt: true };

    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const restored: MultiAspectPlanPreset[] = [];
    let corruptCount = 0;

    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        corruptCount += 1;
        continue;
      }
      const obj = rawItem as Record<string, unknown>;
      const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
      const label = sanitizePlanText(obj.label, MULTI_ASPECT_LABEL_MAX_LEN);
      const selectedIds = parseStrictTargetIds(obj.selectedIds);
      if (
        !id ||
        isBuiltInMultiAspectPlanId(id) ||
        !label ||
        isBuiltInMultiAspectPlanLabel(label) ||
        seenIds.has(id) ||
        seenLabels.has(label.toLowerCase()) ||
        !selectedIds ||
        !isValidReframeMode(obj.reframeMode)
      ) {
        corruptCount += 1;
        continue;
      }
      seenIds.add(id);
      seenLabels.add(label.toLowerCase());
      restored.push({
        id,
        label,
        memo: sanitizePlanText(obj.memo ?? "", MULTI_ASPECT_MEMO_MAX_LEN),
        selectedIds,
        reframeMode: obj.reframeMode,
        subtitleSafeReflow: obj.subtitleSafeReflow !== false,
        favorite: obj.favorite === true,
        updatedAt:
          typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.round(obj.updatedAt)
            : 0,
        isBuiltIn: false,
      });
    }
    return {
      plans: sortMultiAspectPlans(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { plans: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveMultiAspectCustomPlans(
  customPlans: readonly MultiAspectPlanPreset[],
  storage?: MultiAspectStorageLike | null,
): void {
  const onlyCustom = sortMultiAspectPlans(customPlans.filter((p) => !p.isBuiltIn));
  memoryCustomPlans = onlyCustom.map((p) => ({ ...p }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      MULTI_ASPECT_PLANS_STORAGE_KEY,
      JSON.stringify({ version: 1, plans: onlyCustom }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export interface CreateMultiAspectPlanInput extends MultiAspectPlanConfig {
  readonly label: string;
  readonly memo?: string;
  readonly favorite?: boolean;
}

export type CreateMultiAspectPlanResult =
  | {
      readonly ok: true;
      readonly plan: MultiAspectPlanPreset;
      readonly nextCustomPlans: MultiAspectPlanPreset[];
    }
  | { readonly ok: false; readonly error: string };

export function createMultiAspectCustomPlan(
  input: CreateMultiAspectPlanInput,
  existingCustomPlans: readonly MultiAspectPlanPreset[],
  nowMs: number = Date.now(),
): CreateMultiAspectPlanResult {
  const label = sanitizePlanText(input.label, MULTI_ASPECT_LABEL_MAX_LEN);
  if (!label) return { ok: false, error: "プラン名を入力してください。" };
  const selectedIds = parseStrictTargetIds(input.selectedIds);
  if (!selectedIds) {
    return { ok: false, error: "未対応の縦横比ターゲットが含まれています。" };
  }
  if (!isValidReframeMode(input.reframeMode)) {
    return { ok: false, error: "未対応のリフレーム方式です。" };
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInMultiAspectPlanLabel(label) ||
    existingCustomPlans.some((p) => p.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingCustomPlans.map((p) => p.id));
  const plan: MultiAspectPlanPreset = {
    id: generatePlanId(existingIds),
    label,
    memo: sanitizePlanText(input.memo ?? "", MULTI_ASPECT_MEMO_MAX_LEN),
    selectedIds,
    reframeMode: input.reframeMode,
    subtitleSafeReflow: input.subtitleSafeReflow,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isBuiltIn: false,
  };
  return {
    ok: true,
    plan,
    nextCustomPlans: sortMultiAspectPlans([...existingCustomPlans, plan]),
  };
}

export function toggleMultiAspectPlanFavorite(
  customPlans: readonly MultiAspectPlanPreset[],
  planId: string,
): MultiAspectPlanPreset[] {
  if (isBuiltInMultiAspectPlanId(planId)) return sortMultiAspectPlans(customPlans);
  return sortMultiAspectPlans(
    customPlans.map((p) => (p.id === planId ? { ...p, favorite: !p.favorite } : p)),
  );
}

export function removeMultiAspectCustomPlan(
  customPlans: readonly MultiAspectPlanPreset[],
  planId: string,
): MultiAspectPlanPreset[] {
  if (isBuiltInMultiAspectPlanId(planId)) return sortMultiAspectPlans(customPlans);
  return sortMultiAspectPlans(customPlans.filter((p) => p.id !== planId));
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

function getReframeLabel(mode: VideoAspectReframeModeDto): string {
  return VIDEO_REFRAME_MODE_OPTIONS.find((o) => o.id === mode)?.label ?? mode;
}

export function formatMultiAspectPlanMarkdown(
  baseFileName: string,
  config: MultiAspectPlanConfig,
  customPlans: readonly MultiAspectPlanPreset[],
): string {
  const variants = buildMultiAspectVariantTargets(
    config.selectedIds,
    config.reframeMode,
    config.subtitleSafeReflow,
  );
  const lines: string[] = [
    "# マルチアスペクト展開計画表",
    "",
    `## 現在の展開設定（${variants.length}本 / ${getReframeLabel(config.reframeMode)} / 字幕自動調整:${config.subtitleSafeReflow ? "オン" : "オフ"}）`,
  ];
  if (variants.length === 0) {
    lines.push("書き出し対象の縦横比が選択されていません。");
  } else {
    lines.push("| 縦横比 | 解像度 | 生成ファイル名 |");
    lines.push("| :--- | :--- | :--- |");
    for (const v of variants) {
      const preset = VIDEO_MULTI_ASPECT_PRESETS.find((p) => p.id === v.id);
      lines.push(
        `| ${preset?.aspectLabel ?? "-"} | ${v.width}×${v.height} | ${escapeMarkdownCell(buildVariantPreviewFilename(baseFileName, v.outputSuffix))} |`,
      );
    }
  }
  lines.push("");
  const onlyCustom = sortMultiAspectPlans(customPlans.filter((p) => !p.isBuiltIn));
  lines.push(`## 保存済み独自展開プラン（${onlyCustom.length}件）`);
  if (onlyCustom.length === 0) {
    lines.push("保存済みの独自展開プランはありません。");
  } else {
    lines.push("| 固定 | プラン名 | 本数 | 比率 | 収め方 | 字幕調整 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const p of onlyCustom) {
      const aspects = p.selectedIds
        .map((id) => VIDEO_MULTI_ASPECT_PRESETS.find((pr) => pr.id === id)?.aspectLabel ?? "")
        .filter(Boolean)
        .join(", ");
      lines.push(
        `| ${p.favorite ? "★" : "-"} | ${escapeMarkdownCell(p.label)} | ${p.selectedIds.length}本 | ${aspects || "なし"} | ${getReframeLabel(p.reframeMode)} | ${p.subtitleSafeReflow ? "オン" : "オフ"} | ${escapeMarkdownCell(p.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatMultiAspectPlanCsv(
  baseFileName: string,
  config: MultiAspectPlanConfig,
  customPlans: readonly MultiAspectPlanPreset[],
): string {
  const header = ["区分", "固定", "名前", "本数/比率", "収め方", "字幕調整", "ファイル名", "メモ"]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [];
  const variants = buildMultiAspectVariantTargets(
    config.selectedIds,
    config.reframeMode,
    config.subtitleSafeReflow,
  );
  for (const v of variants) {
    const preset = VIDEO_MULTI_ASPECT_PRESETS.find((p) => p.id === v.id);
    rows.push(
      [
        "現在展開",
        "-",
        `${v.width}×${v.height}`,
        preset?.aspectLabel ?? "-",
        getReframeLabel(config.reframeMode),
        config.subtitleSafeReflow ? "オン" : "オフ",
        scrubAbsolutePaths(buildVariantPreviewFilename(baseFileName, v.outputSuffix)),
        "",
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  for (const p of sortMultiAspectPlans(customPlans.filter((x) => !x.isBuiltIn))) {
    const aspects = p.selectedIds
      .map((id) => VIDEO_MULTI_ASPECT_PRESETS.find((pr) => pr.id === id)?.aspectLabel ?? "")
      .filter(Boolean)
      .join(" / ");
    rows.push(
      [
        "独自プラン",
        p.favorite ? "★" : "",
        scrubAbsolutePaths(p.label),
        `${p.selectedIds.length}本 (${aspects || "なし"})`,
        getReframeLabel(p.reframeMode),
        p.subtitleSafeReflow ? "オン" : "オフ",
        "",
        scrubAbsolutePaths(p.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatMultiAspectPackJson(
  customPlans: readonly MultiAspectPlanPreset[],
  exportedAtIso: string = new Date().toISOString(),
): ExportMultiAspectPackResult {
  const onlyCustom = sortMultiAspectPlans(customPlans.filter((p) => !p.isBuiltIn));
  if (onlyCustom.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自展開プランが0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: MULTI_ASPECT_PLAN_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    plans: onlyCustom.map((item) => ({
      label: sanitizePlanText(item.label, MULTI_ASPECT_LABEL_MAX_LEN),
      memo: sanitizePlanText(item.memo, MULTI_ASPECT_MEMO_MAX_LEN),
      favorite: item.favorite,
      selectedIds: [...item.selectedIds],
      reframeMode: item.reframeMode,
      subtitleSafeReflow: item.subtitleSafeReflow,
    })),
  };
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

function makeUniqueRenamedLabel(baseLabel: string, takenLabels: ReadonlySet<string>): string {
  let seq = 2;
  let candidate = `${baseLabel} (${seq})`;
  while (
    isBuiltInMultiAspectPlanLabel(candidate) ||
    takenLabels.has(candidate.trim().toLowerCase())
  ) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, MULTI_ASPECT_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importMultiAspectPackJson(
  rawJson: string,
  existingCustomPlans: readonly MultiAspectPlanPreset[],
  policy: MultiAspectImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportMultiAspectPackResult {
  const emptySummary: ImportMultiAspectSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextCustomPlans: sortMultiAspectPlans(existingCustomPlans),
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
      nextCustomPlans: sortMultiAspectPlans(existingCustomPlans),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextCustomPlans: sortMultiAspectPlans(existingCustomPlans),
      summary: emptySummary,
      error: "展開プランパック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.schema !== MULTI_ASPECT_PLAN_PACK_SCHEMA ||
    obj.version !== 1 ||
    !Array.isArray(obj.plans)
  ) {
    return {
      ok: false,
      nextCustomPlans: sortMultiAspectPlans(existingCustomPlans),
      summary: emptySummary,
      error: `対応形式（${MULTI_ASPECT_PLAN_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextPlans = existingCustomPlans.filter((p) => !p.isBuiltIn).map((p) => ({ ...p }));
  const existingIds = new Set(nextPlans.map((p) => p.id));
  const takenLabels = new Set(nextPlans.map((p) => p.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.plans) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizePlanText(entry.label, MULTI_ASPECT_LABEL_MAX_LEN);
    const selectedIds = parseStrictTargetIds(entry.selectedIds);
    if (!rawLabel || !selectedIds || !isValidReframeMode(entry.reframeMode)) {
      rejected += 1;
      continue;
    }
    const body = {
      memo: sanitizePlanText(entry.memo ?? "", MULTI_ASPECT_MEMO_MAX_LEN),
      selectedIds,
      reframeMode: entry.reframeMode,
      subtitleSafeReflow: entry.subtitleSafeReflow !== false,
      favorite: entry.favorite === true,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isBuiltIn: false,
    };
    const builtInConflict = isBuiltInMultiAspectPlanLabel(rawLabel);
    const existingIdx = nextPlans.findIndex(
      (p) => p.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );
    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generatePlanId(existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextPlans.push({ id, label: finalLabel, ...body });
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
        const cur = nextPlans[existingIdx];
        nextPlans[existingIdx] = { ...cur, label: rawLabel, ...body };
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generatePlanId(existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextPlans.push({ id, label: finalLabel, ...body });
      renamed += 1;
      continue;
    }
    const id = generatePlanId(existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextPlans.push({ id, label: rawLabel, ...body });
    added += 1;
  }

  return {
    ok: true,
    nextCustomPlans: sortMultiAspectPlans(nextPlans),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
