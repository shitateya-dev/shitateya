import type { PhotoExportFormatOption } from "../../app/studioTypes";
import type { AudioMixPresetDto } from "../../generated/bindings";
import { DELIVER_SOCIAL_PRESETS } from "./deliverPresetsEngine";
import {
  type AudioSampleRateHz,
  EXPORT_QUALITY_PRESETS,
  type ExportQualityPresetId,
  type ExportRangeMode,
  LOUDNESS_TARGET_OPTIONS,
  type LoudnessTargetId,
  type VideoExportFormat,
} from "./exportEstimator";

export const EXPORT_RECIPE_PACK_SCHEMA = "shitateya.exportRecipePack.v1" as const;
export const EXPORT_RECIPES_STORAGE_KEY = "shitateya.export.recipes.v1" as const;
export const EXPORT_HISTORY_LIMIT = 50;
export const EXPORT_MAX_RECIPES = 100;
export const CSV_UTF8_BOM = "\uFEFF";

export type ExportDuplicatePolicy = "skip" | "overwrite" | "rename";
export type ExportAbSlot = "a" | "b";

export interface ExportSettingsSnapshot {
  readonly target: "photo" | "video";
  readonly photoFormat: PhotoExportFormatOption;
  readonly photoScalePercent: number;
  readonly photoQuality: number;
  readonly photoAvifSpeed?: number;
  readonly videoFormat: VideoExportFormat;
  readonly videoResolutionId: string;
  readonly videoFps: number;
  readonly qualityPreset: ExportQualityPresetId;
  readonly customBitrateKbps: number | null;
  readonly rangeMode: ExportRangeMode;
  readonly loudnessTarget: LoudnessTargetId;
  readonly audioSampleRateHz: AudioSampleRateHz;
  readonly mixPreset: AudioMixPresetDto;
  readonly includeSubtitles: boolean;
}

export interface ExportSavedRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly settings: ExportSettingsSnapshot;
}

export interface ExportHistoryState {
  readonly past: readonly ExportSettingsSnapshot[];
  readonly present: ExportSettingsSnapshot;
  readonly future: readonly ExportSettingsSnapshot[];
}

export interface ExportSlotSnapshot {
  readonly settings: ExportSettingsSnapshot;
  readonly estimatedBytes: number;
}

const VALID_TARGETS = new Set(["photo", "video"]);
const VALID_PHOTO_FORMATS = new Set<PhotoExportFormatOption>([
  "png",
  "jpeg",
  "webp",
  "avif",
  "psd",
]);
const VALID_VIDEO_FORMATS = new Set<VideoExportFormat>(["mp4_h264", "webm_vp9"]);
const VALID_QUALITY_PRESETS = new Set<ExportQualityPresetId>(
  EXPORT_QUALITY_PRESETS.map((p) => p.id),
);
const VALID_RANGE_MODES = new Set<ExportRangeMode>(["full", "io_range"]);
const VALID_LOUDNESS = new Set<LoudnessTargetId>(LOUDNESS_TARGET_OPTIONS.map((o) => o.id));
const VALID_SAMPLE_RATES = new Set<AudioSampleRateHz>([44100, 48000]);
const VALID_MIX_PRESETS = new Set<AudioMixPresetDto>(["full_mix", "voice_only", "music_only"]);

const PROTECTED_BUILTIN_NAMES = new Set<string>([
  ...DELIVER_SOCIAL_PRESETS.map((p) => p.label.toLowerCase()),
  ...DELIVER_SOCIAL_PRESETS.map((p) => p.shortLabel.toLowerCase()),
  ...EXPORT_QUALITY_PRESETS.map((p) => p.label.toLowerCase()),
]);

let seq = 0;

function nextLocalId(): string {
  seq += 1;
  return `exp_rec_${Date.now().toString(36)}_${seq}`;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
  }
  return out;
}

export function sanitizeExportText(raw: unknown, maxLength = 120): string {
  if (typeof raw !== "string") return "";
  let cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
  cleaned = cleaned.replace(
    /(?:file:\/\/\/?|\/Users\/[^\s"'|]+|\/home\/[^\s"'|]+|[A-Za-z]:\\[^\s"'|]+)/g,
    (match) => {
      const normalized = match.replace(/^file:\/\//i, "").replace(/\\/g, "/");
      return normalized.split("/").filter(Boolean).pop() ?? "ファイル";
    },
  );
  return cleaned.slice(0, maxLength);
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function escapeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function escapeMdCell(value: unknown): string {
  return sanitizeExportText(String(value ?? ""), 200).replace(/\|/g, "\\|");
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function sanitizeExportSettings(raw: unknown): ExportSettingsSnapshot {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    target:
      typeof obj.target === "string" && VALID_TARGETS.has(obj.target)
        ? (obj.target as "photo" | "video")
        : "video",
    photoFormat:
      typeof obj.photoFormat === "string" &&
      VALID_PHOTO_FORMATS.has(obj.photoFormat as PhotoExportFormatOption)
        ? (obj.photoFormat as PhotoExportFormatOption)
        : "png",
    photoScalePercent: clampFinite(obj.photoScalePercent, 100, 25, 400),
    photoQuality: clampFinite(obj.photoQuality, 90, 1, 100),
    photoAvifSpeed: clampFinite(obj.photoAvifSpeed, 6, 1, 10),
    videoFormat:
      typeof obj.videoFormat === "string" &&
      VALID_VIDEO_FORMATS.has(obj.videoFormat as VideoExportFormat)
        ? (obj.videoFormat as VideoExportFormat)
        : "mp4_h264",
    videoResolutionId: sanitizeExportText(obj.videoResolutionId, 48) || "landscape_16_9",
    videoFps: clampFinite(obj.videoFps, 30, 12, 120),
    qualityPreset:
      typeof obj.qualityPreset === "string" &&
      VALID_QUALITY_PRESETS.has(obj.qualityPreset as ExportQualityPresetId)
        ? (obj.qualityPreset as ExportQualityPresetId)
        : "sns_standard",
    customBitrateKbps:
      typeof obj.customBitrateKbps === "number" && Number.isFinite(obj.customBitrateKbps)
        ? clampFinite(obj.customBitrateKbps, 8000, 250, 200000)
        : null,
    rangeMode:
      typeof obj.rangeMode === "string" && VALID_RANGE_MODES.has(obj.rangeMode as ExportRangeMode)
        ? (obj.rangeMode as ExportRangeMode)
        : "full",
    loudnessTarget:
      typeof obj.loudnessTarget === "string" &&
      VALID_LOUDNESS.has(obj.loudnessTarget as LoudnessTargetId)
        ? (obj.loudnessTarget as LoudnessTargetId)
        : "lufs_14",
    audioSampleRateHz:
      typeof obj.audioSampleRateHz === "number" &&
      VALID_SAMPLE_RATES.has(obj.audioSampleRateHz as AudioSampleRateHz)
        ? (obj.audioSampleRateHz as AudioSampleRateHz)
        : 48000,
    mixPreset:
      typeof obj.mixPreset === "string" && VALID_MIX_PRESETS.has(obj.mixPreset as AudioMixPresetDto)
        ? (obj.mixPreset as AudioMixPresetDto)
        : "full_mix",
    includeSubtitles: typeof obj.includeSubtitles === "boolean" ? obj.includeSubtitles : true,
  };
}

export function cloneExportSettings(settings: ExportSettingsSnapshot): ExportSettingsSnapshot {
  return { ...settings };
}

export function countExportSettingsDiff(
  a: ExportSettingsSnapshot,
  b: ExportSettingsSnapshot,
): number {
  let diff = 0;
  if (a.target !== b.target) diff += 1;
  if (a.photoFormat !== b.photoFormat) diff += 1;
  if (a.photoScalePercent !== b.photoScalePercent) diff += 1;
  if (a.photoQuality !== b.photoQuality) diff += 1;
  if ((a.photoAvifSpeed ?? 6) !== (b.photoAvifSpeed ?? 6)) diff += 1;
  if (a.videoFormat !== b.videoFormat) diff += 1;
  if (a.videoResolutionId !== b.videoResolutionId) diff += 1;
  if (a.videoFps !== b.videoFps) diff += 1;
  if (a.qualityPreset !== b.qualityPreset) diff += 1;
  if (a.customBitrateKbps !== b.customBitrateKbps) diff += 1;
  if (a.rangeMode !== b.rangeMode) diff += 1;
  if (a.loudnessTarget !== b.loudnessTarget) diff += 1;
  if (a.audioSampleRateHz !== b.audioSampleRateHz) diff += 1;
  if (a.mixPreset !== b.mixPreset) diff += 1;
  if (a.includeSubtitles !== b.includeSubtitles) diff += 1;
  return diff;
}

export function isProtectedBuiltinExportName(name: string): boolean {
  return PROTECTED_BUILTIN_NAMES.has(sanitizeExportText(name, 64).toLowerCase());
}

export function createExportHistory(initial: ExportSettingsSnapshot): ExportHistoryState {
  return {
    past: [],
    present: cloneExportSettings(initial),
    future: [],
  };
}

export function pushExportHistory(
  history: ExportHistoryState,
  next: ExportSettingsSnapshot,
  limit = EXPORT_HISTORY_LIMIT,
): ExportHistoryState {
  const clean = cloneExportSettings(next);
  if (countExportSettingsDiff(history.present, clean) === 0) return history;
  const safeLimit = Math.max(1, Math.round(limit));
  const past = [...history.past, cloneExportSettings(history.present)];
  return {
    past: past.length > safeLimit ? past.slice(past.length - safeLimit) : past,
    present: clean,
    future: [],
  };
}

export function undoExportHistory(
  history: ExportHistoryState,
): { history: ExportHistoryState; value: ExportSettingsSnapshot } | null {
  if (history.past.length === 0) return null;
  const previous = cloneExportSettings(history.past[history.past.length - 1]);
  return {
    history: {
      past: history.past.slice(0, -1),
      present: previous,
      future: [cloneExportSettings(history.present), ...history.future].slice(
        0,
        EXPORT_HISTORY_LIMIT,
      ),
    },
    value: previous,
  };
}

export function redoExportHistory(
  history: ExportHistoryState,
): { history: ExportHistoryState; value: ExportSettingsSnapshot } | null {
  if (history.future.length === 0) return null;
  const next = cloneExportSettings(history.future[0]);
  return {
    history: {
      past: [...history.past, cloneExportSettings(history.present)].slice(-EXPORT_HISTORY_LIMIT),
      present: next,
      future: history.future.slice(1),
    },
    value: next,
  };
}

export function saveExportRecipe(
  existing: readonly ExportSavedRecipe[],
  input: { name: string; memo?: string; favorite?: boolean; settings: ExportSettingsSnapshot },
): { ok: boolean; nextRecipes: readonly ExportSavedRecipe[]; message: string } {
  const name = sanitizeExportText(input.name, 48);
  if (!name) {
    return { ok: false, nextRecipes: existing, message: "レシピ名を入力してください。" };
  }
  if (isProtectedBuiltinExportName(name)) {
    return {
      ok: false,
      nextRecipes: existing,
      message: "既定の納品設定と同名のため保存できません。別の名前を付けてください。",
    };
  }
  const memo = sanitizeExportText(input.memo ?? "", 140);
  const now = new Date().toISOString();
  const cleanSettings = sanitizeExportSettings(input.settings);
  const idx = existing.findIndex((r) => r.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    const nextRecipes = existing.map((r, i) =>
      i === idx
        ? {
            ...r,
            name,
            memo,
            favorite: input.favorite ?? r.favorite,
            updatedAt: now,
            settings: cleanSettings,
          }
        : r,
    );
    return { ok: true, nextRecipes, message: `納品レシピ「${name}」を更新しました。` };
  }
  if (existing.length >= EXPORT_MAX_RECIPES) {
    return {
      ok: false,
      nextRecipes: existing,
      message: `自作レシピの上限（${EXPORT_MAX_RECIPES}件）に達しています。`,
    };
  }
  const created: ExportSavedRecipe = {
    id: nextLocalId(),
    name,
    memo,
    favorite: Boolean(input.favorite),
    updatedAt: now,
    settings: cleanSettings,
  };
  return {
    ok: true,
    nextRecipes: [created, ...existing],
    message: `納品レシピ「${name}」を保存しました。`,
  };
}

export function toggleExportRecipeFavorite(
  recipes: readonly ExportSavedRecipe[],
  recipeId: string,
): readonly ExportSavedRecipe[] {
  return recipes.map((r) =>
    r.id === recipeId ? { ...r, favorite: !r.favorite, updatedAt: new Date().toISOString() } : r,
  );
}

export function deleteExportRecipe(
  recipes: readonly ExportSavedRecipe[],
  recipeId: string,
): readonly ExportSavedRecipe[] {
  return recipes.filter((r) => r.id !== recipeId);
}

export function filterAndSortExportRecipes(
  recipes: readonly ExportSavedRecipe[],
  options: { query: string; favoriteOnly: boolean },
): readonly ExportSavedRecipe[] {
  const q = sanitizeExportText(options.query, 64).toLowerCase();
  const filtered = recipes.filter((r) => {
    if (options.favoriteOnly && !r.favorite) return false;
    if (!q) return true;
    return r.name.toLowerCase().includes(q) || r.memo.toLowerCase().includes(q);
  });
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.name.localeCompare(b.name, "ja");
  });
}

function resolveUniqueName(base: string, existingNames: ReadonlySet<string>): string {
  const cleaned = sanitizeExportText(base, 48) || "納品レシピ";
  if (!existingNames.has(cleaned.toLowerCase())) return cleaned;
  for (let n = 2; n <= 999; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${cleaned.slice(0, 48 - suffix.length)}${suffix}`;
    if (!existingNames.has(candidate.toLowerCase())) return candidate;
  }
  return `${cleaned.slice(0, 44)} (別)`;
}

export interface DeliverySpecExportInput {
  readonly projectTitle: string;
  readonly currentSettings: ExportSettingsSnapshot;
  readonly estimatedBytes: number;
  readonly recipes: readonly ExportSavedRecipe[];
}

function buildDeliveryPayload(input: DeliverySpecExportInput) {
  return {
    schema: EXPORT_RECIPE_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    projectTitle: sanitizeExportText(input.projectTitle, 80) || "書き出し仕様",
    current: {
      ...sanitizeExportSettings(input.currentSettings),
      estimatedSize: formatBytesCompact(input.estimatedBytes),
    },
    recipes: input.recipes.map((r) => ({
      name: sanitizeExportText(r.name, 48),
      memo: sanitizeExportText(r.memo, 140),
      favorite: Boolean(r.favorite),
      settings: sanitizeExportSettings(r.settings),
    })),
  };
}

export function exportDeliverySpecMarkdown(input: DeliverySpecExportInput): string {
  const p = buildDeliveryPayload(input);
  const c = p.current;
  const lines = [
    `# 納品仕様書: ${p.projectTitle}`,
    "",
    `- 対象: ${c.target === "photo" ? "静止画" : "動画"}`,
    `- 形式: ${c.target === "photo" ? c.photoFormat.toUpperCase() : c.videoFormat === "webm_vp9" ? "WebM (VP9)" : "MP4 (H.264)"}`,
    ...(c.target === "photo" && (c.photoFormat === "jpeg" || c.photoFormat === "avif")
      ? [`- 画像品質: ${c.photoQuality}%`]
      : []),
    ...(c.target === "photo" && c.photoFormat === "avif"
      ? [`- AVIF エンコード速度: ${c.photoAvifSpeed ?? 6} / 10`]
      : []),
    `- 品質設定: ${c.qualityPreset}`,
    `- 推定容量: ${c.estimatedSize}`,
    `- 音声設定: ${c.audioSampleRateHz}Hz / ${c.mixPreset}`,
    `- 字幕焼き込み: ${c.includeSubtitles ? "あり" : "なし"}`,
    "",
    "## 自作納品レシピ一覧",
    "",
    "| 名前 | お気に入り | 対象 | 形式 | メモ |",
    "| --- | --- | --- | --- | --- |",
  ];
  if (p.recipes.length === 0) {
    lines.push("| 保存済みレシピなし | - | - | - | - |");
  } else {
    for (const r of p.recipes) {
      const fmt =
        r.settings.target === "photo"
          ? r.settings.photoFormat.toUpperCase()
          : r.settings.videoFormat === "webm_vp9"
            ? "WebM"
            : "MP4";
      lines.push(
        `| ${escapeMdCell(r.name)} | ${r.favorite ? "★" : "-"} | ${r.settings.target === "photo" ? "静止画" : "動画"} | ${escapeMdCell(fmt)} | ${escapeMdCell(r.memo)} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportDeliverySpecCsv(input: DeliverySpecExportInput): string {
  const p = buildDeliveryPayload(input);
  const rows: string[][] = [["種別", "名前", "対象", "形式", "倍率/FPS", "品質/推定容量", "メモ"]];
  rows.push([
    "現在設定",
    p.projectTitle,
    p.current.target === "photo" ? "静止画" : "動画",
    p.current.target === "photo" ? p.current.photoFormat.toUpperCase() : p.current.videoFormat,
    p.current.target === "photo" ? `${p.current.photoScalePercent}%` : `${p.current.videoFps}fps`,
    p.current.target === "photo" && p.current.photoFormat === "avif"
      ? `q=${p.current.photoQuality} speed=${p.current.photoAvifSpeed ?? 6} (${p.current.estimatedSize})`
      : p.current.target === "photo" && p.current.photoFormat === "jpeg"
        ? `q=${p.current.photoQuality} (${p.current.estimatedSize})`
        : p.current.estimatedSize,
    p.current.includeSubtitles ? "字幕あり" : "字幕なし",
  ]);
  for (const r of p.recipes) {
    rows.push([
      "自作レシピ",
      r.name,
      r.settings.target === "photo" ? "静止画" : "動画",
      r.settings.target === "photo" ? r.settings.photoFormat.toUpperCase() : r.settings.videoFormat,
      r.settings.target === "photo"
        ? `${r.settings.photoScalePercent}%`
        : `${r.settings.videoFps}fps`,
      r.settings.target === "photo" && r.settings.photoFormat === "avif"
        ? `${r.settings.qualityPreset} (q=${r.settings.photoQuality}, speed=${r.settings.photoAvifSpeed ?? 6})`
        : r.settings.target === "photo" && r.settings.photoFormat === "jpeg"
          ? `${r.settings.qualityPreset} (q=${r.settings.photoQuality})`
          : r.settings.qualityPreset,
      r.memo,
    ]);
  }
  return `${CSV_UTF8_BOM}${rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(",")).join("\r\n")}`;
}

export function exportDeliverySpecJson(input: DeliverySpecExportInput): string {
  return JSON.stringify(buildDeliveryPayload(input), null, 2);
}

export function importExportRecipePack(
  existing: readonly ExportSavedRecipe[],
  rawText: string,
  policy: ExportDuplicatePolicy,
): {
  ok: boolean;
  nextRecipes: readonly ExportSavedRecipe[];
  added: number;
  overwritten: number;
  skipped: number;
  message: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      nextRecipes: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "読み込む JSON テキストが空です。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      nextRecipes: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "JSON の形式が壊れているため読み込めませんでした。既存レシピは保持しています。",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      nextRecipes: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "共有データの形式が正しくないため読み込めませんでした。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== EXPORT_RECIPE_PACK_SCHEMA || !Array.isArray(obj.recipes)) {
    return {
      ok: false,
      nextRecipes: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "納品レシピ共有パック形式と一致しないため読み込みを中止しました。",
    };
  }

  const next = [...existing];
  const names = new Set(next.map((r) => r.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let skipped = 0;

  for (const rawItem of obj.recipes.slice(0, EXPORT_MAX_RECIPES)) {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const baseName = sanitizeExportText(item.name, 48);
    if (!baseName || isProtectedBuiltinExportName(baseName)) {
      skipped += 1;
      continue;
    }
    const memo = sanitizeExportText(item.memo, 140);
    const favorite = Boolean(item.favorite);
    const settings = sanitizeExportSettings(item.settings);
    const matchIdx = next.findIndex((r) => r.name.toLowerCase() === baseName.toLowerCase());

    if (matchIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        next[matchIdx] = {
          ...next[matchIdx],
          memo,
          favorite,
          updatedAt: new Date().toISOString(),
          settings,
        };
        overwritten += 1;
        continue;
      }
      const unique = resolveUniqueName(baseName, names);
      names.add(unique.toLowerCase());
      if (next.length >= EXPORT_MAX_RECIPES) {
        skipped += 1;
        continue;
      }
      next.unshift({
        id: nextLocalId(),
        name: unique,
        memo,
        favorite,
        updatedAt: new Date().toISOString(),
        settings,
      });
      added += 1;
      continue;
    }

    if (next.length >= EXPORT_MAX_RECIPES) {
      skipped += 1;
      continue;
    }
    names.add(baseName.toLowerCase());
    next.unshift({
      id: nextLocalId(),
      name: baseName,
      memo,
      favorite,
      updatedAt: new Date().toISOString(),
      settings,
    });
    added += 1;
  }

  return {
    ok: true,
    nextRecipes: next,
    added,
    overwritten,
    skipped,
    message: `読み込み完了: 追加 ${added}件・上書き ${overwritten}件・スキップ ${skipped}件`,
  };
}

function getStorageSafe(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export function loadExportRecipesFromStorage(storage: Storage | null = getStorageSafe()): {
  recipes: readonly ExportSavedRecipe[];
  recovered: boolean;
} {
  if (!storage) return { recipes: [], recovered: false };
  let raw: string | null = null;
  try {
    raw = storage.getItem(EXPORT_RECIPES_STORAGE_KEY);
  } catch {
    return { recipes: [], recovered: false };
  }
  if (!raw) return { recipes: [], recovered: false };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { recipes: [], recovered: true };
    const clean: ExportSavedRecipe[] = [];
    const seen = new Set<string>();
    for (const item of parsed.slice(0, EXPORT_MAX_RECIPES)) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name = sanitizeExportText(obj.name, 48);
      if (!name || isProtectedBuiltinExportName(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      clean.push({
        id: nextLocalId(),
        name,
        memo: sanitizeExportText(obj.memo, 140),
        favorite: Boolean(obj.favorite),
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
        settings: sanitizeExportSettings(obj.settings),
      });
    }
    return { recipes: clean, recovered: false };
  } catch {
    return { recipes: [], recovered: true };
  }
}

export function saveExportRecipesToStorage(
  recipes: readonly ExportSavedRecipe[],
  storage: Storage | null = getStorageSafe(),
): boolean {
  if (!storage) return false;
  try {
    const serialized = recipes.map((r) => ({
      name: r.name,
      memo: r.memo,
      favorite: r.favorite,
      updatedAt: r.updatedAt,
      settings: sanitizeExportSettings(r.settings),
    }));
    storage.setItem(EXPORT_RECIPES_STORAGE_KEY, JSON.stringify(serialized));
    return true;
  } catch {
    return false;
  }
}
