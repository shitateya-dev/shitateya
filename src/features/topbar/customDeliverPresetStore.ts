import type { CustomDeliverPreset } from "./deliverPresetsEngine";
import type { ExportQualityPresetId, LoudnessTargetId, VideoExportFormat } from "./exportEstimator";

export const DELIVER_PRESET_META_STORAGE_KEY = "shitateya.topbar.customDeliverPresetMeta.v1";
export const DELIVER_PRESET_PACK_SCHEMA = "shitateya.customDeliverPresetPack.v1";
export const DELIVER_PRESET_HISTORY_MAX = 50;
export const DELIVER_PRESET_LABEL_MAX_LEN = 60;
export const DELIVER_PRESET_MEMO_MAX_LEN = 200;

export type DeliverImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface DeliverStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface DeliverSpecConfig {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly format: VideoExportFormat;
  readonly qualityPreset: ExportQualityPresetId;
  readonly videoBitrateKbps: number;
  readonly includeSubtitles: boolean;
  readonly loudnessTarget: LoudnessTargetId;
}

export interface DeliverPresetMeta {
  readonly memo: string;
  readonly favorite: boolean;
}

export interface ExtendedDeliverPreset extends CustomDeliverPreset {
  readonly memo: string;
  readonly favorite: boolean;
  readonly isBuiltIn: boolean;
}

export interface DeliverHistoryEntry {
  readonly currentConfig: DeliverSpecConfig;
  readonly presets: readonly CustomDeliverPreset[];
}

export interface DeliverHistoryState {
  readonly entries: readonly DeliverHistoryEntry[];
  readonly index: number;
}

export interface DeliverDiffResult {
  readonly count: number;
  readonly fields: readonly (
    | "resolution"
    | "fps"
    | "format"
    | "qualityPreset"
    | "videoBitrateKbps"
    | "includeSubtitles"
    | "loudnessTarget"
  )[];
}

export interface LoadDeliverMetaResult {
  readonly metaByLabel: Record<string, DeliverPresetMeta>;
  readonly recoveredCorruptCount: number;
  readonly storageCorrupt: boolean;
}

export interface ExportDeliverPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly error?: string;
}

export interface ImportDeliverSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface ImportDeliverPackResult {
  readonly ok: boolean;
  readonly nextPresets: CustomDeliverPreset[];
  readonly nextMetaByLabel: Record<string, DeliverPresetMeta>;
  readonly summary: ImportDeliverSummary;
  readonly error?: string;
}

export const BUILT_IN_DELIVER_PRESETS: readonly ExtendedDeliverPreset[] = [
  {
    id: "builtin_deliver_fhd",
    label: "標準フルHD",
    width: 1920,
    height: 1080,
    fps: 30,
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    videoBitrateKbps: 10000,
    includeSubtitles: false,
    loudnessTarget: "lufs_14",
    createdAtIso: "2026-01-01T00:00:00.000Z",
    isCustom: true,
    memo: "YouTube・Web 標準向けの 1080p30 納品基準",
    favorite: false,
    isBuiltIn: true,
  },
  {
    id: "builtin_deliver_vertical",
    label: "SNS縦ショート",
    width: 1080,
    height: 1920,
    fps: 30,
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    videoBitrateKbps: 8000,
    includeSubtitles: true,
    loudnessTarget: "lufs_14",
    createdAtIso: "2026-01-01T00:00:00.000Z",
    isCustom: true,
    memo: "縦型ショート動画向けの字幕焼き込み基準",
    favorite: false,
    isBuiltIn: true,
  },
  {
    id: "builtin_deliver_4k",
    label: "高画質4K",
    width: 3840,
    height: 2160,
    fps: 60,
    format: "mp4_h264",
    qualityPreset: "master",
    videoBitrateKbps: 35000,
    includeSubtitles: false,
    loudnessTarget: "lufs_16",
    createdAtIso: "2026-01-01T00:00:00.000Z",
    isCustom: true,
    memo: "アーカイブ・高精細納品向けの 4K60 マスター基準",
    favorite: false,
    isBuiltIn: true,
  },
];

const VALID_FORMATS: readonly VideoExportFormat[] = ["mp4_h264", "webm_vp9"];
const VALID_QUALITIES: readonly ExportQualityPresetId[] = [
  "sns_standard",
  "high",
  "master",
  "lightweight",
];
const VALID_LOUDNESS: readonly LoudnessTargetId[] = ["lufs_14", "lufs_16", "off"];

const ABSOLUTE_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>]+/gi,
  /(?:^|[\s(])(?:\/(?:Users|home|mnt|tmp|var|etc|opt|root)\/[^\s"'`<>),;]+)/g,
  /[A-Za-z]:\\[^\s"'`<>),;]+/g,
];

let memoryMeta: Record<string, DeliverPresetMeta> = {};

function resolveStorage(explicit?: DeliverStorageLike | null): DeliverStorageLike | null {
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

export function sanitizeDeliverText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = scrubAbsolutePaths(stripControlChars(raw)).replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function isBuiltInDeliverPresetId(id: string): boolean {
  return BUILT_IN_DELIVER_PRESETS.some((p) => p.id === id);
}

export function isBuiltInDeliverPresetLabel(label: string): boolean {
  const norm = label.trim().toLowerCase();
  return BUILT_IN_DELIVER_PRESETS.some((p) => p.label.trim().toLowerCase() === norm);
}

function isValidFormat(raw: unknown): raw is VideoExportFormat {
  return typeof raw === "string" && VALID_FORMATS.includes(raw as VideoExportFormat);
}

function isValidQuality(raw: unknown): raw is ExportQualityPresetId {
  return typeof raw === "string" && VALID_QUALITIES.includes(raw as ExportQualityPresetId);
}

function isValidLoudness(raw: unknown): raw is LoudnessTargetId {
  return typeof raw === "string" && VALID_LOUDNESS.includes(raw as LoudnessTargetId);
}

function parseStrictIntRange(raw: unknown, min: number, max: number): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < min || raw > max) return null;
  return Math.round(raw);
}

function parseStrictFps(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < 1 || raw > 240) return null;
  return Math.round(raw * 1000) / 1000;
}

export function loadDeliverPresetMeta(storage?: DeliverStorageLike | null): LoadDeliverMetaResult {
  const target = resolveStorage(storage);
  if (!target) {
    return { metaByLabel: { ...memoryMeta }, recoveredCorruptCount: 0, storageCorrupt: false };
  }
  try {
    const raw = target.getItem(DELIVER_PRESET_META_STORAGE_KEY);
    if (!raw) return { metaByLabel: {}, recoveredCorruptCount: 0, storageCorrupt: false };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { metaByLabel: {}, recoveredCorruptCount: 0, storageCorrupt: true };
    }
    const obj = parsed as Record<string, unknown>;
    const next: Record<string, DeliverPresetMeta> = {};
    let corruptCount = 0;
    for (const [k, v] of Object.entries(obj)) {
      const key = sanitizeDeliverText(k, DELIVER_PRESET_LABEL_MAX_LEN).toLowerCase();
      if (!key || !v || typeof v !== "object" || Array.isArray(v)) {
        corruptCount += 1;
        continue;
      }
      const meta = v as Record<string, unknown>;
      next[key] = {
        memo: sanitizeDeliverText(meta.memo ?? "", DELIVER_PRESET_MEMO_MAX_LEN),
        favorite: meta.favorite === true,
      };
    }
    return { metaByLabel: next, recoveredCorruptCount: corruptCount, storageCorrupt: false };
  } catch {
    return { metaByLabel: {}, recoveredCorruptCount: 0, storageCorrupt: true };
  }
}

export function saveDeliverPresetMeta(
  metaByLabel: Record<string, DeliverPresetMeta>,
  storage?: DeliverStorageLike | null,
): void {
  memoryMeta = { ...metaByLabel };
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(DELIVER_PRESET_META_STORAGE_KEY, JSON.stringify(metaByLabel));
  } catch {
    // Ignore storage quota errors
  }
}

export function mergeDeliverPresetsWithMeta(
  customPresets: readonly CustomDeliverPreset[],
  metaByLabel: Record<string, DeliverPresetMeta>,
): ExtendedDeliverPreset[] {
  const customExt: ExtendedDeliverPreset[] = customPresets.map((p) => {
    const key = p.label.trim().toLowerCase();
    const meta = metaByLabel[key];
    return {
      ...p,
      memo: meta?.memo ?? "",
      favorite: meta?.favorite === true,
      isBuiltIn: false,
    };
  });
  return [...BUILT_IN_DELIVER_PRESETS, ...customExt].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    return 0;
  });
}

export function filterExtendedDeliverPresets(
  presets: readonly ExtendedDeliverPreset[],
  query: string,
): ExtendedDeliverPreset[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...presets];
  return presets.filter((item) => {
    const spec = `${item.width}x${item.height} ${item.width}×${item.height} ${item.fps}fps ${item.format}`;
    return (
      item.label.toLowerCase().includes(q) ||
      item.memo.toLowerCase().includes(q) ||
      spec.toLowerCase().includes(q)
    );
  });
}

export function areDeliverConfigsEqual(a: DeliverSpecConfig, b: DeliverSpecConfig): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.fps === b.fps &&
    a.format === b.format &&
    a.qualityPreset === b.qualityPreset &&
    a.videoBitrateKbps === b.videoBitrateKbps &&
    a.includeSubtitles === b.includeSubtitles &&
    a.loudnessTarget === b.loudnessTarget
  );
}

function arePresetListsEqual(
  a: readonly CustomDeliverPreset[],
  b: readonly CustomDeliverPreset[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id || a[i].label !== b[i].label || !areDeliverConfigsEqual(a[i], b[i])) {
      return false;
    }
  }
  return true;
}

export function createDeliverHistory(initial: DeliverHistoryEntry): DeliverHistoryState {
  return {
    entries: [{ currentConfig: { ...initial.currentConfig }, presets: [...initial.presets] }],
    index: 0,
  };
}

export function pushDeliverHistory(
  history: DeliverHistoryState,
  next: DeliverHistoryEntry,
): DeliverHistoryState {
  const cur = history.entries[history.index];
  if (
    cur &&
    areDeliverConfigsEqual(cur.currentConfig, next.currentConfig) &&
    arePresetListsEqual(cur.presets, next.presets)
  ) {
    return history;
  }
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push({ currentConfig: { ...next.currentConfig }, presets: [...next.presets] });
  if (sliced.length > DELIVER_PRESET_HISTORY_MAX) {
    const trimmed = sliced.slice(sliced.length - DELIVER_PRESET_HISTORY_MAX);
    return { entries: trimmed, index: trimmed.length - 1 };
  }
  return { entries: sliced, index: sliced.length - 1 };
}

export function undoDeliverHistory(history: DeliverHistoryState): DeliverHistoryState {
  if (history.index <= 0) return history;
  return { entries: history.entries, index: history.index - 1 };
}

export function redoDeliverHistory(history: DeliverHistoryState): DeliverHistoryState {
  if (history.index >= history.entries.length - 1) return history;
  return { entries: history.entries, index: history.index + 1 };
}

export function computeDeliverSpecDiff(
  a: DeliverSpecConfig | null,
  b: DeliverSpecConfig | null,
): DeliverDiffResult {
  if (!a || !b) return { count: 0, fields: [] };
  const fields: DeliverDiffResult["fields"][number][] = [];
  if (a.width !== b.width || a.height !== b.height) fields.push("resolution");
  if (a.fps !== b.fps) fields.push("fps");
  if (a.format !== b.format) fields.push("format");
  if (a.qualityPreset !== b.qualityPreset) fields.push("qualityPreset");
  if (a.videoBitrateKbps !== b.videoBitrateKbps) fields.push("videoBitrateKbps");
  if (a.includeSubtitles !== b.includeSubtitles) fields.push("includeSubtitles");
  if (a.loudnessTarget !== b.loudnessTarget) fields.push("loudnessTarget");
  return { count: fields.length, fields };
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

function formatFormatLabel(fmt: VideoExportFormat): string {
  return fmt === "mp4_h264" ? "MP4 (H.264)" : "WebM (VP9)";
}

function formatLoudnessLabel(id: LoudnessTargetId): string {
  if (id === "lufs_14") return "-14 LUFS";
  if (id === "lufs_16") return "-16 LUFS";
  return "オフ";
}

export function formatDeliverPlanMarkdown(
  current: DeliverSpecConfig,
  customExtended: readonly ExtendedDeliverPreset[],
): string {
  const lines: string[] = [
    "# 動画納品規格仕様表",
    "",
    "## 現在の書き出し設定",
    `- 解像度 / FPS: ${current.width}×${current.height} / ${current.fps}fps`,
    `- 形式 / 画質: ${formatFormatLabel(current.format)} / ${current.qualityPreset}`,
    `- ビットレート: ${current.videoBitrateKbps} kbps`,
    `- 字幕: ${current.includeSubtitles ? "あり" : "なし"} / ラウドネス: ${formatLoudnessLabel(current.loudnessTarget)}`,
    "",
    `## 保存済み独自納品プリセット（${customExtended.length}件）`,
  ];
  const onlyCustom = customExtended.filter((p) => !p.isBuiltIn);
  if (onlyCustom.length === 0) {
    lines.push("保存済みの独自納品プリセットはありません。");
  } else {
    lines.push("| 固定 | プリセット名 | 解像度 | FPS | 形式 | kbps | 字幕 | 音量 | メモ |");
    lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |");
    for (const item of onlyCustom) {
      lines.push(
        `| ${item.favorite ? "★" : "-"} | ${escapeMarkdownCell(item.label)} | ${item.width}×${item.height} | ${item.fps} | ${formatFormatLabel(item.format)} | ${item.videoBitrateKbps} | ${item.includeSubtitles ? "あり" : "なし"} | ${formatLoudnessLabel(item.loudnessTarget)} | ${escapeMarkdownCell(item.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function formatDeliverPlanCsv(
  current: DeliverSpecConfig,
  customExtended: readonly ExtendedDeliverPreset[],
): string {
  const header = [
    "区分",
    "固定",
    "プリセット名",
    "幅",
    "高さ",
    "FPS",
    "形式",
    "ビットレートkbps",
    "字幕",
    "ラウドネス",
    "メモ",
  ]
    .map(escapeCsvFormulaCell)
    .join(",");
  const rows: string[] = [
    [
      "現在設定",
      "-",
      "現在の書き出し設定",
      String(current.width),
      String(current.height),
      String(current.fps),
      formatFormatLabel(current.format),
      String(current.videoBitrateKbps),
      current.includeSubtitles ? "あり" : "なし",
      formatLoudnessLabel(current.loudnessTarget),
      "",
    ]
      .map(escapeCsvFormulaCell)
      .join(","),
  ];
  for (const item of customExtended.filter((p) => !p.isBuiltIn)) {
    rows.push(
      [
        "独自プリセット",
        item.favorite ? "★" : "",
        scrubAbsolutePaths(item.label),
        String(item.width),
        String(item.height),
        String(item.fps),
        formatFormatLabel(item.format),
        String(item.videoBitrateKbps),
        item.includeSubtitles ? "あり" : "なし",
        formatLoudnessLabel(item.loudnessTarget),
        scrubAbsolutePaths(item.memo),
      ]
        .map(escapeCsvFormulaCell)
        .join(","),
    );
  }
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function formatDeliverPackJson(
  customExtended: readonly ExtendedDeliverPreset[],
  exportedAtIso: string = new Date().toISOString(),
): ExportDeliverPackResult {
  const onlyCustom = customExtended.filter((p) => !p.isBuiltIn);
  if (onlyCustom.length === 0) {
    return {
      ok: false,
      json: "",
      error: "保存済みの独自納品プリセットが0件のためJSON書き出しはできません。",
    };
  }
  const payload = {
    schema: DELIVER_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: exportedAtIso,
    presets: onlyCustom.map((item) => ({
      label: sanitizeDeliverText(item.label, DELIVER_PRESET_LABEL_MAX_LEN),
      memo: sanitizeDeliverText(item.memo, DELIVER_PRESET_MEMO_MAX_LEN),
      favorite: item.favorite,
      width: item.width,
      height: item.height,
      fps: item.fps,
      format: item.format,
      qualityPreset: item.qualityPreset,
      videoBitrateKbps: item.videoBitrateKbps,
      includeSubtitles: item.includeSubtitles,
      loudnessTarget: item.loudnessTarget,
    })),
  };
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

function generateCustomId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  let candidate = `deliver_custom_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `deliver_custom_${seq}`;
  }
  return candidate;
}

function makeUniqueRenamedLabel(baseLabel: string, takenLabels: ReadonlySet<string>): string {
  let seq = 2;
  let candidate = `${baseLabel} (${seq})`;
  while (
    isBuiltInDeliverPresetLabel(candidate) ||
    takenLabels.has(candidate.trim().toLowerCase())
  ) {
    seq += 1;
    const suffix = ` (${seq})`;
    const truncated = baseLabel.slice(0, Math.max(1, DELIVER_PRESET_LABEL_MAX_LEN - suffix.length));
    candidate = `${truncated}${suffix}`;
  }
  return candidate;
}

export function importDeliverPackJson(
  rawJson: string,
  existingPresets: readonly CustomDeliverPreset[],
  existingMeta: Record<string, DeliverPresetMeta>,
  policy: DeliverImportConflictPolicy,
  nowIso: string = new Date().toISOString(),
): ImportDeliverPackResult {
  const emptySummary: ImportDeliverSummary = {
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  };
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      nextPresets: [...existingPresets],
      nextMetaByLabel: { ...existingMeta },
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
      nextPresets: [...existingPresets],
      nextMetaByLabel: { ...existingMeta },
      summary: emptySummary,
      error: "JSONの形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      nextPresets: [...existingPresets],
      nextMetaByLabel: { ...existingMeta },
      summary: emptySummary,
      error: "納品プリセットパック形式（オブジェクト）ではありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  const isNewSchema = obj.schema === DELIVER_PRESET_PACK_SCHEMA && obj.version === 1;
  const isLegacySchema = obj.schema === undefined && obj.version === 1;
  if ((!isNewSchema && !isLegacySchema) || !Array.isArray(obj.presets)) {
    return {
      ok: false,
      nextPresets: [...existingPresets],
      nextMetaByLabel: { ...existingMeta },
      summary: emptySummary,
      error: `対応形式（${DELIVER_PRESET_PACK_SCHEMA} v1）ではないため取り込めませんでした。`,
    };
  }

  const nextPresets = existingPresets.map((p) => ({ ...p }));
  const nextMeta: Record<string, DeliverPresetMeta> = { ...existingMeta };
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
    const rawLabel = sanitizeDeliverText(entry.label, DELIVER_PRESET_LABEL_MAX_LEN);
    const width = parseStrictIntRange(entry.width, 64, 16384);
    const height = parseStrictIntRange(entry.height, 64, 16384);
    const fps = parseStrictFps(entry.fps);
    const videoBitrateKbps = parseStrictIntRange(entry.videoBitrateKbps, 100, 500000);
    if (
      !rawLabel ||
      width === null ||
      height === null ||
      fps === null ||
      videoBitrateKbps === null ||
      !isValidFormat(entry.format) ||
      !isValidQuality(entry.qualityPreset) ||
      !isValidLoudness(entry.loudnessTarget)
    ) {
      rejected += 1;
      continue;
    }
    const meta: DeliverPresetMeta = {
      memo: sanitizeDeliverText(entry.memo ?? "", DELIVER_PRESET_MEMO_MAX_LEN),
      favorite: entry.favorite === true,
    };
    const body = {
      width,
      height,
      fps,
      format: entry.format,
      qualityPreset: entry.qualityPreset,
      videoBitrateKbps,
      includeSubtitles: entry.includeSubtitles === true,
      loudnessTarget: entry.loudnessTarget,
      createdAtIso: nowIso,
      isCustom: true as const,
    };
    const builtInConflict = isBuiltInDeliverPresetLabel(rawLabel);
    const existingIdx = nextPresets.findIndex(
      (p) => p.label.trim().toLowerCase() === rawLabel.toLowerCase(),
    );

    if (builtInConflict) {
      if (policy === "rename") {
        const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
        const id = generateCustomId(existingIds);
        existingIds.add(id);
        takenLabels.add(finalLabel.toLowerCase());
        nextPresets.push({ id, label: finalLabel, ...body });
        nextMeta[finalLabel.toLowerCase()] = meta;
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
        nextMeta[rawLabel.toLowerCase()] = meta;
        overwritten += 1;
        continue;
      }
      const finalLabel = makeUniqueRenamedLabel(rawLabel, takenLabels);
      const id = generateCustomId(existingIds);
      existingIds.add(id);
      takenLabels.add(finalLabel.toLowerCase());
      nextPresets.push({ id, label: finalLabel, ...body });
      nextMeta[finalLabel.toLowerCase()] = meta;
      renamed += 1;
      continue;
    }

    const id = generateCustomId(existingIds);
    existingIds.add(id);
    takenLabels.add(rawLabel.toLowerCase());
    nextPresets.push({ id, label: rawLabel, ...body });
    nextMeta[rawLabel.toLowerCase()] = meta;
    added += 1;
  }

  return {
    ok: true,
    nextPresets,
    nextMetaByLabel: nextMeta,
    summary: { added, overwritten, renamed, skipped, rejected },
  };
}
