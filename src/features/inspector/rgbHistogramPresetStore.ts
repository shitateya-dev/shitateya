import type { HistogramBuckets } from "../../app/studioTypes";

export const HISTOGRAM_PRESETS_STORAGE_KEY = "shitateya.inspector.rgbHistogramPresets.v1";
export const HISTOGRAM_PRESET_PACK_SCHEMA = "shitateya.rgbHistogramPresetPack.v1";
export const HISTOGRAM_HISTORY_MAX = 50;
export const HISTOGRAM_LABEL_MAX_LEN = 60;
export const HISTOGRAM_MEMO_MAX_LEN = 200;

export type HistogramViewMode = "rgb" | "luma";
export type HistogramScaleMode = "linear" | "log";
export type HistogramImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface HistogramStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface HistogramTargetConfig {
  readonly viewMode: HistogramViewMode;
  readonly scaleMode: HistogramScaleMode;
  readonly shadowClipPct: number;
  readonly highlightClipPct: number;
  readonly targetLumaMin: number;
  readonly targetLumaMax: number;
}

export interface HistogramTargetPreset extends HistogramTargetConfig {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly updatedAt: number;
  readonly isBuiltIn: boolean;
}

export interface HistogramSnapshot extends HistogramTargetConfig {
  readonly meanLuma: number;
  readonly meanRgb: readonly [number, number, number];
  readonly shadowClipRatioPct: number;
  readonly highlightClipRatioPct: number;
}

export interface HistogramHistoryState {
  readonly entries: readonly HistogramTargetConfig[];
  readonly index: number;
}

export interface HistogramDiffResult {
  readonly count: number;
  readonly lumaDelta: number;
  readonly fields: readonly (
    | "viewMode"
    | "scaleMode"
    | "shadowClipPct"
    | "highlightClipPct"
    | "targetLumaMin"
    | "targetLumaMax"
  )[];
}

export interface LoadHistogramPresetsResult {
  readonly presets: HistogramTargetPreset[];
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface ExportHistogramPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportHistogramSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportHistogramPackResult {
  readonly ok: boolean;
  readonly nextCustomPresets: HistogramTargetPreset[];
  readonly summary: ImportHistogramSummary;
  readonly error?: string;
}

export interface HistogramExposureStats {
  readonly meanRgb: readonly [number, number, number];
  readonly meanLuma: number;
  readonly shadowClipRatioPct: number;
  readonly highlightClipRatioPct: number;
  readonly shadowWarning: boolean;
  readonly highlightWarning: boolean;
  readonly lumaStatus: "ok" | "low" | "high" | "empty";
}

export const BUILT_IN_HISTOGRAM_PRESETS: readonly HistogramTargetPreset[] = [
  {
    id: "builtin_broadcast_safe",
    label: "放送安全",
    memo: "白飛び・黒潰れを抑えた標準的な放送納品向け基準",
    viewMode: "rgb",
    scaleMode: "linear",
    shadowClipPct: 1.0,
    highlightClipPct: 0.5,
    targetLumaMin: 40,
    targetLumaMax: 210,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_web_standard",
    label: "Web標準",
    memo: "SNS・Web 公開画像向けのバランス重視基準",
    viewMode: "rgb",
    scaleMode: "linear",
    shadowClipPct: 1.5,
    highlightClipPct: 1.5,
    targetLumaMin: 55,
    targetLumaMax: 205,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_high_key",
    label: "ハイキー",
    memo: "明るく爽やかな表現向けの露出目標基準",
    viewMode: "luma",
    scaleMode: "linear",
    shadowClipPct: 1.0,
    highlightClipPct: 3.0,
    targetLumaMin: 130,
    targetLumaMax: 230,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
  {
    id: "builtin_low_key",
    label: "ローキー",
    memo: "暗部の階調を重視する重厚な表現向け基準",
    viewMode: "luma",
    scaleMode: "log",
    shadowClipPct: 4.0,
    highlightClipPct: 0.5,
    targetLumaMin: 20,
    targetLumaMax: 120,
    favorite: false,
    updatedAt: 0,
    isBuiltIn: true,
  },
];

export const DEFAULT_HISTOGRAM_TARGET_CONFIG: HistogramTargetConfig = {
  viewMode: "rgb",
  scaleMode: "linear",
  shadowClipPct: 1.5,
  highlightClipPct: 1.5,
  targetLumaMin: 55,
  targetLumaMax: 205,
};

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryCustomPresets: HistogramTargetPreset[] = [];

function resolveStorage(explicit?: HistogramStorageLike | null): HistogramStorageLike | null {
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

export function sanitizeHistogramText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isValidViewMode(raw: unknown): raw is HistogramViewMode {
  return raw === "rgb" || raw === "luma";
}

export function isValidScaleMode(raw: unknown): raw is HistogramScaleMode {
  return raw === "linear" || raw === "log";
}

export function isBuiltInHistogramPresetId(id: string): boolean {
  return BUILT_IN_HISTOGRAM_PRESETS.some((p) => p.id === id);
}

export function isBuiltInHistogramPresetLabel(label: string): boolean {
  const norm = label.trim().toLowerCase();
  return BUILT_IN_HISTOGRAM_PRESETS.some((p) => p.label.trim().toLowerCase() === norm);
}

function parseStrictPct(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 100) return null;
  return Math.round(raw * 10) / 10;
}

function parseStrictLuma(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 255) return null;
  return Math.round(raw);
}

export function sortHistogramPresets(
  presets: readonly HistogramTargetPreset[],
): HistogramTargetPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    return 0;
  });
}

export function filterHistogramPresets(
  presets: readonly HistogramTargetPreset[],
  query: string,
): HistogramTargetPreset[] {
  const ordered = sortHistogramPresets(presets);
  const q = query.trim().toLowerCase();
  if (!q) return ordered;
  return ordered.filter((item) => {
    const modeText = item.viewMode === "rgb" ? "rgb" : "輝度";
    const scaleText = item.scaleMode === "linear" ? "線形" : "対数";
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      modeText.includes(q) ||
      scaleText.includes(q)
    );
  });
}

export function computeHistogramExposureStats(
  histogram: HistogramBuckets | null,
  config: HistogramTargetConfig,
): HistogramExposureStats {
  if (!histogram) {
    return {
      meanRgb: [0, 0, 0],
      meanLuma: 0,
      shadowClipRatioPct: 0,
      highlightClipRatioPct: 0,
      shadowWarning: false,
      highlightWarning: false,
      lumaStatus: "empty",
    };
  }
  const meanRgb: readonly [number, number, number] = [
    histogram.meanRgb[0],
    histogram.meanRgb[1],
    histogram.meanRgb[2],
  ];
  const meanLuma = Math.round(0.2126 * meanRgb[0] + 0.7152 * meanRgb[1] + 0.0722 * meanRgb[2]);
  let total = 0;
  for (let i = 0; i < 256; i += 1) total += histogram.luma[i] ?? 0;
  const denom = Math.max(1, total);
  const shadowRatio = (((histogram.luma[0] ?? 0) + (histogram.luma[1] ?? 0)) / denom) * 100;
  const highlightRatio = (((histogram.luma[254] ?? 0) + (histogram.luma[255] ?? 0)) / denom) * 100;
  const shadowClipRatioPct = Math.round(shadowRatio * 10) / 10;
  const highlightClipRatioPct = Math.round(highlightRatio * 10) / 10;
  const lowBound = Math.min(config.targetLumaMin, config.targetLumaMax);
  const highBound = Math.max(config.targetLumaMin, config.targetLumaMax);
  const lumaStatus = meanLuma < lowBound ? "low" : meanLuma > highBound ? "high" : "ok";
  return {
    meanRgb,
    meanLuma,
    shadowClipRatioPct,
    highlightClipRatioPct,
    shadowWarning: shadowClipRatioPct > config.shadowClipPct || histogram.shadowClipped,
    highlightWarning: highlightClipRatioPct > config.highlightClipPct || histogram.highlightClipped,
    lumaStatus,
  };
}

export function areHistogramConfigsEqual(
  a: HistogramTargetConfig,
  b: HistogramTargetConfig,
): boolean {
  return (
    a.viewMode === b.viewMode &&
    a.scaleMode === b.scaleMode &&
    a.shadowClipPct === b.shadowClipPct &&
    a.highlightClipPct === b.highlightClipPct &&
    a.targetLumaMin === b.targetLumaMin &&
    a.targetLumaMax === b.targetLumaMax
  );
}

export function createHistogramHistory(initial: HistogramTargetConfig): HistogramHistoryState {
  return { entries: [{ ...initial }], index: 0 };
}

export function pushHistogramHistory(
  history: HistogramHistoryState,
  next: HistogramTargetConfig,
): HistogramHistoryState {
  const cur = history.entries[history.index];
  if (cur && areHistogramConfigsEqual(cur, next)) return history;
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push({ ...next });
  if (sliced.length > HISTOGRAM_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - HISTOGRAM_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoHistogramHistory(history: HistogramHistoryState): HistogramHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoHistogramHistory(history: HistogramHistoryState): HistogramHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeHistogramSnapshotDiff(
  a: HistogramSnapshot | null,
  b: HistogramSnapshot | null,
): HistogramDiffResult {
  if (!a || !b) return { count: 0, lumaDelta: 0, fields: [] };
  const fields: HistogramDiffResult["fields"][number][] = [];
  if (a.viewMode !== b.viewMode) fields.push("viewMode");
  if (a.scaleMode !== b.scaleMode) fields.push("scaleMode");
  if (a.shadowClipPct !== b.shadowClipPct) fields.push("shadowClipPct");
  if (a.highlightClipPct !== b.highlightClipPct) fields.push("highlightClipPct");
  if (a.targetLumaMin !== b.targetLumaMin) fields.push("targetLumaMin");
  if (a.targetLumaMax !== b.targetLumaMax) fields.push("targetLumaMax");
  return { count: fields.length, lumaDelta: b.meanLuma - a.meanLuma, fields };
}

function generatePresetId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `hist_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `hist_custom_${seq}`;
  }
  return candidate;
}

export function loadHistogramCustomPresets(
  storage?: HistogramStorageLike | null,
): LoadHistogramPresetsResult {
  const target = resolveStorage(storage);
  if (!target) {
    return {
      presets: sortHistogramPresets(memoryCustomPresets.map((item) => ({ ...item }))),
      recoveredCorruptCount: 0,
      storageCorrupt: false,
    };
  }
  try {
    const raw = target.getItem(HISTOGRAM_PRESETS_STORAGE_KEY);
    if (!raw) return { presets: [], recoveredCorruptCount: 0, storageCorrupt: false };
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { presets?: unknown }).presets)
        ? (parsed as { presets: unknown[] }).presets
        : null;
    if (!rawList) return { presets: [], recoveredCorruptCount: 0, storageCorrupt: true };

    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const restored: HistogramTargetPreset[] = [];
    let corruptCount = 0;

    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        corruptCount += 1;
        continue;
      }
      const obj = rawItem as Record<string, unknown>;
      const id = typeof obj.id === "string" ? stripControlChars(obj.id).trim() : "";
      const label = sanitizeHistogramText(obj.label, HISTOGRAM_LABEL_MAX_LEN);
      const shadowClipPct = parseStrictPct(obj.shadowClipPct);
      const highlightClipPct = parseStrictPct(obj.highlightClipPct);
      const targetLumaMin = parseStrictLuma(obj.targetLumaMin);
      const targetLumaMax = parseStrictLuma(obj.targetLumaMax);
      if (
        !id ||
        isBuiltInHistogramPresetId(id) ||
        !label ||
        isBuiltInHistogramPresetLabel(label) ||
        seenIds.has(id) ||
        seenLabels.has(label.toLowerCase()) ||
        !isValidViewMode(obj.viewMode) ||
        !isValidScaleMode(obj.scaleMode) ||
        shadowClipPct === null ||
        highlightClipPct === null ||
        targetLumaMin === null ||
        targetLumaMax === null ||
        targetLumaMin > targetLumaMax
      ) {
        corruptCount += 1;
        continue;
      }
      seenIds.add(id);
      seenLabels.add(label.toLowerCase());
      restored.push({
        id,
        label,
        memo: sanitizeHistogramText(obj.memo, HISTOGRAM_MEMO_MAX_LEN),
        viewMode: obj.viewMode,
        scaleMode: obj.scaleMode,
        shadowClipPct,
        highlightClipPct,
        targetLumaMin,
        targetLumaMax,
        favorite: obj.favorite === true,
        updatedAt:
          typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.round(obj.updatedAt)
            : 0,
        isBuiltIn: false,
      });
    }
    return {
      presets: sortHistogramPresets(restored),
      recoveredCorruptCount: corruptCount,
      storageCorrupt: false,
    };
  } catch {
    return { presets: [], recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveHistogramCustomPresets(
  customPresets: readonly HistogramTargetPreset[],
  storage?: HistogramStorageLike | null,
): void {
  const onlyCustom = sortHistogramPresets(customPresets.filter((p) => !p.isBuiltIn));
  memoryCustomPresets = onlyCustom.map((item) => ({ ...item }));
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      HISTOGRAM_PRESETS_STORAGE_KEY,
      JSON.stringify({ version: 1, presets: onlyCustom }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export interface CreateHistogramPresetInput extends HistogramTargetConfig {
  readonly label: string;
  readonly memo?: string;
  readonly favorite?: boolean;
}

export type CreateHistogramPresetResult =
  | {
      readonly ok: true;
      readonly preset: HistogramTargetPreset;
      readonly nextCustomPresets: HistogramTargetPreset[];
    }
  | { readonly ok: false; readonly error: string };

export function createHistogramCustomPreset(
  input: CreateHistogramPresetInput,
  existingCustomPresets: readonly HistogramTargetPreset[],
  nowMs: number = Date.now(),
): CreateHistogramPresetResult {
  const label = sanitizeHistogramText(input.label, HISTOGRAM_LABEL_MAX_LEN);
  if (!label) return { ok: false, error: "基準名を入力してください。" };
  const shadowClipPct = parseStrictPct(input.shadowClipPct);
  const highlightClipPct = parseStrictPct(input.highlightClipPct);
  const targetLumaMin = parseStrictLuma(input.targetLumaMin);
  const targetLumaMax = parseStrictLuma(input.targetLumaMax);
  if (shadowClipPct === null || highlightClipPct === null) {
    return { ok: false, error: "警告しきい値は 0〜100% の範囲で指定してください。" };
  }
  if (targetLumaMin === null || targetLumaMax === null || targetLumaMin > targetLumaMax) {
    return { ok: false, error: "目標輝度帯は 0〜255（下限≦上限）で指定してください。" };
  }
  const normalized = label.toLowerCase();
  if (
    isBuiltInHistogramPresetLabel(label) ||
    existingCustomPresets.some((p) => p.label.trim().toLowerCase() === normalized)
  ) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingCustomPresets.map((p) => p.id));
  const preset: HistogramTargetPreset = {
    id: generatePresetId(existingIds),
    label,
    memo: sanitizeHistogramText(input.memo ?? "", HISTOGRAM_MEMO_MAX_LEN),
    viewMode: input.viewMode,
    scaleMode: input.scaleMode,
    shadowClipPct,
    highlightClipPct,
    targetLumaMin,
    targetLumaMax,
    favorite: input.favorite === true,
    updatedAt: Math.max(0, Math.round(nowMs)),
    isBuiltIn: false,
  };
  return {
    ok: true,
    preset,
    nextCustomPresets: sortHistogramPresets([...existingCustomPresets, preset]),
  };
}

export function toggleHistogramPresetFavorite(
  customPresets: readonly HistogramTargetPreset[],
  presetId: string,
): HistogramTargetPreset[] {
  if (isBuiltInHistogramPresetId(presetId)) return sortHistogramPresets(customPresets);
  return sortHistogramPresets(
    customPresets.map((item) =>
      item.id === presetId ? { ...item, favorite: !item.favorite } : item,
    ),
  );
}

export function removeHistogramCustomPreset(
  customPresets: readonly HistogramTargetPreset[],
  presetId: string,
): HistogramTargetPreset[] {
  if (isBuiltInHistogramPresetId(presetId)) return sortHistogramPresets(customPresets);
  return sortHistogramPresets(customPresets.filter((item) => item.id !== presetId));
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

export function formatHistogramReportMarkdown(
  config: HistogramTargetConfig,
  stats: HistogramExposureStats,
  customPresets: readonly HistogramTargetPreset[],
): string {
  const lumaJudge =
    stats.lumaStatus === "empty"
      ? "計測なし"
      : stats.lumaStatus === "ok"
        ? "範囲内"
        : stats.lumaStatus === "low"
          ? "暗め"
          : "明るめ";
  const lines: string[] = [
    "# 露出・ヒストグラム検品表",
    "",
    "## 現在の計測・目標設定",
    `- 表示/目盛: ${config.viewMode === "rgb" ? "RGB" : "輝度"} / ${config.scaleMode === "linear" ? "線形" : "対数"}`,
    `- 平均 RGB / L: R${stats.meanRgb[0]} G${stats.meanRgb[1]} B${stats.meanRgb[2]} / L${stats.meanLuma}（${lumaJudge}）`,
    `- 暗部クリッピング: ${stats.shadowClipRatioPct}%（上限 ${config.shadowClipPct}% / ${stats.shadowWarning ? "警告" : "良好"}）`,
    `- 明部クリッピング: ${stats.highlightClipRatioPct}%（上限 ${config.highlightClipPct}% / ${stats.highlightWarning ? "警告" : "良好"}）`,
    `- 目標平均輝度帯: ${config.targetLumaMin}〜${config.targetLumaMax}`,
    "",
    `## 保存済み独自露出基準（${customPresets.length}件）`,
  ];
  const ordered = sortHistogramPresets(customPresets);
  if (ordered.length === 0) {
    lines.push("保存済みの独自露出基準はありません。");
  } else {
    lines.push("| 固定 | 基準名 | 表示/目盛 | 暗部上限 | 明部上限 | 輝度帯 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const item of ordered) {
      lines.push(
        `| ${item.favorite ? "★" : "-"} | ${escapeMarkdownCell(item.label)} | ${item.viewMode === "rgb" ? "RGB" : "輝度"}/${item.scaleMode === "linear" ? "線形" : "対数"} | ${item.shadowClipPct}% | ${item.highlightClipPct}% | ${item.targetLumaMin}-${item.targetLumaMax} | ${escapeMarkdownCell(item.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatHistogramReportCsv(
  config: HistogramTargetConfig,
  stats: HistogramExposureStats,
  customPresets: readonly HistogramTargetPreset[],
): string {
  const header = [
    "区分",
    "固定",
    "基準名",
    "表示",
    "目盛",
    "暗部上限%",
    "明部上限%",
    "輝度下限",
    "輝度上限",
    "メモ",
  ]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [
    [
      "現在設定",
      "-",
      `平均L${stats.meanLuma}`,
      config.viewMode === "rgb" ? "RGB" : "輝度",
      config.scaleMode === "linear" ? "線形" : "対数",
      String(config.shadowClipPct),
      String(config.highlightClipPct),
      String(config.targetLumaMin),
      String(config.targetLumaMax),
      `R${stats.meanRgb[0]} G${stats.meanRgb[1]} B${stats.meanRgb[2]}`,
    ]
      .map(escapeCsvFormulaCell)
      .join(","),
  ];
  for (const item of sortHistogramPresets(customPresets)) {
    rows.push(
      [
        "独自基準",
        item.favorite ? "★" : "",
        scrubAbsolutePaths(item.label),
        item.viewMode === "rgb" ? "RGB" : "輝度",
        item.scaleMode === "linear" ? "線形" : "対数",
        String(item.shadowClipPct),
        String(item.highlightClipPct),
        String(item.targetLumaMin),
        String(item.targetLumaMax),
        scrubAbsolutePaths(item.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatHistogramPackJson(
  customPresets: readonly HistogramTargetPreset[],
  exportedAtIso: string = new Date().toISOString(),
): ExportHistogramPackResult {
  const ordered = sortHistogramPresets(customPresets.filter((p) => !p.isBuiltIn));
  if (ordered.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自露出基準が0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: HISTOGRAM_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    presets: ordered.map((item) => ({
      label: sanitizeHistogramText(item.label, HISTOGRAM_LABEL_MAX_LEN),
      memo: sanitizeHistogramText(item.memo, HISTOGRAM_MEMO_MAX_LEN),
      viewMode: item.viewMode,
      scaleMode: item.scaleMode,
      shadowClipPct: item.shadowClipPct,
      highlightClipPct: item.highlightClipPct,
      targetLumaMin: item.targetLumaMin,
      targetLumaMax: item.targetLumaMax,
      favorite: item.favorite,
    })),
  };
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

function makeUniqueRenamedLabel(baseLabel: string, takenLabels: ReadonlySet<string>): string {
  let seq = 2;
  let candidate = `${baseLabel} (${seq})`;
  while (
    isBuiltInHistogramPresetLabel(candidate) ||
    takenLabels.has(candidate.trim().toLowerCase())
  ) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, HISTOGRAM_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importHistogramPackJson(
  rawJson: string,
  existingCustomPresets: readonly HistogramTargetPreset[],
  policy: HistogramImportConflictPolicy,
  nowMs: number = Date.now(),
): ImportHistogramPackResult {
  const emptySummary: ImportHistogramSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextCustomPresets: sortHistogramPresets(existingCustomPresets),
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
      nextCustomPresets: sortHistogramPresets(existingCustomPresets),
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextCustomPresets: sortHistogramPresets(existingCustomPresets),
      summary: emptySummary,
      error: "露出基準パック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.schema !== HISTOGRAM_PRESET_PACK_SCHEMA ||
    obj.version !== 1 ||
    !Array.isArray(obj.presets)
  ) {
    return {
      ok: false,
      nextCustomPresets: sortHistogramPresets(existingCustomPresets),
      summary: emptySummary,
      error: `対応形式（${HISTOGRAM_PRESET_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextPresets = existingCustomPresets.filter((p) => !p.isBuiltIn).map((p) => ({ ...p }));
  const existingIds = new Set(nextPresets.map((p) => p.id));
  const takenLabels = new Set(nextPresets.map((p) => p.label.trim().toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;

  for (const rawEntry of obj.presets) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      rejected += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const rawLabel = sanitizeHistogramText(entry.label, HISTOGRAM_LABEL_MAX_LEN);
    const shadowClipPct = parseStrictPct(entry.shadowClipPct);
    const highlightClipPct = parseStrictPct(entry.highlightClipPct);
    const targetLumaMin = parseStrictLuma(entry.targetLumaMin);
    const targetLumaMax = parseStrictLuma(entry.targetLumaMax);
    if (
      !rawLabel ||
      !isValidViewMode(entry.viewMode) ||
      !isValidScaleMode(entry.scaleMode) ||
      shadowClipPct === null ||
      highlightClipPct === null ||
      targetLumaMin === null ||
      targetLumaMax === null ||
      targetLumaMin > targetLumaMax
    ) {
      rejected += 1;
      continue;
    }
    const body = {
      memo: sanitizeHistogramText(entry.memo ?? "", HISTOGRAM_MEMO_MAX_LEN),
      viewMode: entry.viewMode,
      scaleMode: entry.scaleMode,
      shadowClipPct,
      highlightClipPct,
      targetLumaMin,
      targetLumaMax,
      favorite: entry.favorite === true,
      updatedAt: Math.max(0, Math.round(nowMs)),
      isBuiltIn: false,
    };
    const builtInConflict = isBuiltInHistogramPresetLabel(rawLabel);
    const existingIdx = nextPresets.findIndex(
      (p) => p.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );
    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generatePresetId(existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextPresets.push({ id, label: finalLabel, ...body });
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
        const cur = nextPresets[existingIdx];
        nextPresets[existingIdx] = { ...cur, label: rawLabel, ...body };
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generatePresetId(existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextPresets.push({ id, label: finalLabel, ...body });
      renamed += 1;
      continue;
    }
    const id = generatePresetId(existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextPresets.push({ id, label: rawLabel, ...body });
    added += 1;
  }

  return {
    ok: true,
    nextCustomPresets: sortHistogramPresets(nextPresets),
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
