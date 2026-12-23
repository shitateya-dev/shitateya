import {
  AUDIO_AUTOMATION_CURVE_PRESETS,
  type AudioAutomationPoint,
  type AutoDuckingCurveOptions,
  clampAutomationGainDb,
  clampAutomationTimeMs,
  DEFAULT_AUTO_DUCKING_OPTIONS,
  normalizeAutoDuckingOptions,
  resolveAutomationDurationMs,
} from "./audioAutomationEngine";
import { type AutomationLane, clampFinite } from "./audioDspTypes";

export const AUDIO_AUTOMATION_PRESETS_STORAGE_KEY = "shitateya.audio-automation-presets.v1";
export const AUDIO_AUTOMATION_CLIPBOARD_STORAGE_KEY = "shitateya.audio-automation-clipboard.v1";
export const AUDIO_AUTOMATION_EXPORT_SCHEMA = "shitateya.audio-automation-pack" as const;
export const AUDIO_AUTOMATION_EXPORT_VERSION = 1 as const;
export const AUDIO_AUTOMATION_HISTORY_LIMIT = 50 as const;
export const CSV_UTF8_BOM = "\uFEFF";

export interface PortableVolumePoint {
  readonly timeMs: number;
  readonly gainDb: number;
}

export interface PortablePanPoint {
  readonly timeMs: number;
  readonly value: number;
}

export interface AudioAutomationSnapshot {
  readonly volumeEnabled: boolean;
  readonly volumePoints: readonly PortableVolumePoint[];
  readonly panEnabled: boolean;
  readonly panPoints: readonly PortablePanPoint[];
  readonly duckingOptions: Required<AutoDuckingCurveOptions>;
}

export interface AudioAutomationRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly snapshot: AudioAutomationSnapshot;
  readonly updatedAtIso: string;
}

export type AudioAutomationExportFormat = "markdown" | "csv" | "json";
export type AudioAutomationDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface AudioAutomationExportPayload {
  readonly schema: typeof AUDIO_AUTOMATION_EXPORT_SCHEMA;
  readonly version: typeof AUDIO_AUTOMATION_EXPORT_VERSION;
  readonly exportedAtIso: string;
  readonly activeSlotLabel: "案A" | "案B";
  readonly durationSeconds: number;
  readonly volumeEnabled: boolean;
  readonly duckingOptions: Required<AutoDuckingCurveOptions>;
  readonly volumePoints: readonly PortableVolumePoint[];
  readonly panEnabled: boolean;
  readonly panPoints: readonly PortablePanPoint[];
  readonly recipes: readonly {
    readonly name: string;
    readonly note: string;
    readonly favorite: boolean;
    readonly snapshot: AudioAutomationSnapshot;
  }[];
}

export interface AudioRecipeLoadResult {
  readonly recipes: readonly AudioAutomationRecipe[];
  readonly recovered: boolean;
}

export interface AudioRecipeMutationResult {
  readonly ok: boolean;
  readonly recipes: readonly AudioAutomationRecipe[];
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export interface AudioJsonImportResult {
  readonly ok: boolean;
  readonly recipes: readonly AudioAutomationRecipe[];
  readonly importedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly protectedCount: number;
  readonly adjustedCount: number;
  readonly messageJa: string;
}

const BUILT_IN_NAME_SET = new Set(
  AUDIO_AUTOMATION_CURVE_PRESETS.map((p) => p.label.trim().toLowerCase()),
);

export function isBuiltInAudioCurveName(name: string): boolean {
  return BUILT_IN_NAME_SET.has(name.trim().toLowerCase());
}

/**
 * Strips ASCII control characters (0x00–0x1F, 0x7F) using a char-code loop
 * so linter rules forbidding control-character regexes stay clean.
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

export function stripAbsolutePathsFromLabel(raw: string): string {
  const cleaned = stripControlChars(raw).trim();
  if (!cleaned) return "";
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
  return { value: sliced, adjusted: stripped !== raw.trim() || sliced !== stripped };
}

function normalizeDuckingWithCount(raw: unknown): {
  options: Required<AutoDuckingCurveOptions>;
  adjustedCount: number;
} {
  const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  let adjustedCount = 0;
  const pick = (key: keyof Required<AutoDuckingCurveOptions>, min: number, max: number) => {
    const val = obj[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      adjustedCount += 1;
      return DEFAULT_AUTO_DUCKING_OPTIONS[key];
    }
    const clamped = Math.max(min, Math.min(max, val));
    if (Math.abs(clamped - val) > 1e-6) adjustedCount += 1;
    return clamped;
  };
  const normalized = normalizeAutoDuckingOptions({
    duckDepthDb: pick("duckDepthDb", -36, 0),
    attackMs: Math.round(pick("attackMs", 10, 1_000)),
    releaseMs: Math.round(pick("releaseMs", 50, 2_000)),
    holdMs: Math.round(pick("holdMs", 0, 1_500)),
  });
  return { options: normalized, adjustedCount };
}

function normalizePortableVolumePoints(
  raw: unknown,
  durationMs: number,
): { points: PortableVolumePoint[]; adjustedCount: number } {
  const safeDuration = resolveAutomationDurationMs(durationMs);
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      points: [
        { timeMs: 0, gainDb: 0 },
        { timeMs: safeDuration, gainDb: 0 },
      ],
      adjustedCount: raw === undefined ? 0 : 1,
    };
  }
  let adjustedCount = 0;
  const out: PortableVolumePoint[] = [];
  for (const item of raw.slice(0, 256)) {
    if (typeof item !== "object" || item === null) {
      adjustedCount += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawT = rec.timeMs;
    const rawG = rec.gainDb;
    if (typeof rawT !== "number" || !Number.isFinite(rawT)) {
      adjustedCount += 1;
      continue;
    }
    if (typeof rawG !== "number" || !Number.isFinite(rawG)) {
      adjustedCount += 1;
      continue;
    }
    const timeMs = clampAutomationTimeMs(rawT, safeDuration);
    const gainDb = Number(clampAutomationGainDb(rawG, 0).toFixed(1));
    if (Math.abs(timeMs - rawT) > 1e-6 || Math.abs(gainDb - rawG) > 1e-6) {
      adjustedCount += 1;
    }
    out.push({ timeMs, gainDb });
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  if (out.length === 0) {
    return {
      points: [
        { timeMs: 0, gainDb: 0 },
        { timeMs: safeDuration, gainDb: 0 },
      ],
      adjustedCount: adjustedCount + 1,
    };
  }
  return { points: out, adjustedCount };
}

function normalizePortablePanPoints(
  raw: unknown,
  durationMs: number,
): { points: PortablePanPoint[]; adjustedCount: number } {
  const safeDuration = resolveAutomationDurationMs(durationMs);
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      points: [
        { timeMs: 0, value: 0 },
        { timeMs: safeDuration, value: 0 },
      ],
      adjustedCount: raw === undefined ? 0 : 1,
    };
  }
  let adjustedCount = 0;
  const out: PortablePanPoint[] = [];
  for (const item of raw.slice(0, 256)) {
    if (typeof item !== "object" || item === null) {
      adjustedCount += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawT = rec.timeMs;
    const rawV = rec.value;
    if (
      typeof rawT !== "number" ||
      !Number.isFinite(rawT) ||
      typeof rawV !== "number" ||
      !Number.isFinite(rawV)
    ) {
      adjustedCount += 1;
      continue;
    }
    const timeMs = clampAutomationTimeMs(rawT, safeDuration);
    const value = Number(clampFinite(rawV, -1, 1, 0).toFixed(2));
    if (Math.abs(timeMs - rawT) > 1e-6 || Math.abs(value - rawV) > 1e-6) {
      adjustedCount += 1;
    }
    out.push({ timeMs, value });
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  if (out.length === 0) {
    return {
      points: [
        { timeMs: 0, value: 0 },
        { timeMs: safeDuration, value: 0 },
      ],
      adjustedCount: adjustedCount + 1,
    };
  }
  return { points: out, adjustedCount };
}

export function createAudioAutomationSnapshot(input: {
  readonly volumeEnabled: boolean;
  readonly volumePoints: readonly AudioAutomationPoint[];
  readonly panLane: AutomationLane;
  readonly duckingOptions: AutoDuckingCurveOptions;
}): AudioAutomationSnapshot {
  return {
    volumeEnabled: input.volumeEnabled,
    volumePoints: input.volumePoints.map((p) => ({
      timeMs: Math.round(p.timeMs),
      gainDb: Number(p.gainDb.toFixed(1)),
    })),
    panEnabled: input.panLane.enabled,
    panPoints: input.panLane.points.map((p) => ({
      timeMs: Math.round(p.timeMs),
      value: Number(p.value.toFixed(2)),
    })),
    duckingOptions: normalizeAutoDuckingOptions(input.duckingOptions),
  };
}

export function materializeVolumePoints(
  points: readonly PortableVolumePoint[],
  durationMs: number,
): AudioAutomationPoint[] {
  const safeDuration = resolveAutomationDurationMs(durationMs);
  return points.map((p, idx) => ({
    id: `auto-pt-${idx}-${Math.round(p.timeMs)}`,
    timeMs: clampAutomationTimeMs(p.timeMs, safeDuration),
    gainDb: Number(clampAutomationGainDb(p.gainDb, 0).toFixed(1)),
  }));
}

export function normalizeAudioAutomationSnapshot(
  raw: unknown,
  durationMs: number,
): { snapshot: AudioAutomationSnapshot; adjustedCount: number } {
  const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const volPts = normalizePortableVolumePoints(obj.volumePoints, durationMs);
  const panPts = normalizePortablePanPoints(obj.panPoints, durationMs);
  const duck = normalizeDuckingWithCount(obj.duckingOptions);
  return {
    snapshot: {
      volumeEnabled: obj.volumeEnabled === true,
      volumePoints: volPts.points,
      panEnabled: obj.panEnabled === true,
      panPoints: panPts.points,
      duckingOptions: duck.options,
    },
    adjustedCount: volPts.adjustedCount + panPts.adjustedCount + duck.adjustedCount,
  };
}

export function countAudioAutomationDiffs(
  a: AudioAutomationSnapshot,
  b: AudioAutomationSnapshot,
): number {
  let diffs = 0;
  if (a.volumeEnabled !== b.volumeEnabled) diffs += 1;
  if (
    a.volumePoints.length !== b.volumePoints.length ||
    a.volumePoints.some(
      (pt, i) =>
        pt.timeMs !== b.volumePoints[i]?.timeMs ||
        Math.abs(pt.gainDb - (b.volumePoints[i]?.gainDb ?? 0)) > 0.05,
    )
  ) {
    diffs += 1;
  }
  if (a.panEnabled !== b.panEnabled) diffs += 1;
  if (
    a.panPoints.length !== b.panPoints.length ||
    a.panPoints.some(
      (pt, i) =>
        pt.timeMs !== b.panPoints[i]?.timeMs ||
        Math.abs(pt.value - (b.panPoints[i]?.value ?? 0)) > 0.01,
    )
  ) {
    diffs += 1;
  }
  if (a.duckingOptions.duckDepthDb !== b.duckingOptions.duckDepthDb) diffs += 1;
  if (a.duckingOptions.attackMs !== b.duckingOptions.attackMs) diffs += 1;
  if (a.duckingOptions.releaseMs !== b.duckingOptions.releaseMs) diffs += 1;
  if (a.duckingOptions.holdMs !== b.duckingOptions.holdMs) diffs += 1;
  return diffs;
}

export function formatDuckingSummary(ducking: Required<AutoDuckingCurveOptions>): string {
  return `下げ${ducking.duckDepthDb.toFixed(1)}dB / 立${ducking.attackMs}ms / 戻${ducking.releaseMs}ms / 保${ducking.holdMs}ms`;
}

function getStorageSafe(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

let inMemoryClipboard: AudioAutomationSnapshot | null = null;

export function saveAudioAutomationClipboard(
  snapshot: AudioAutomationSnapshot,
  storageOverride?: Storage | null,
): void {
  inMemoryClipboard = snapshot;
  const storage = getStorageSafe(storageOverride);
  if (!storage) return;
  try {
    storage.setItem(AUDIO_AUTOMATION_CLIPBOARD_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage errors.
  }
}

export function loadAudioAutomationClipboard(
  durationMs: number,
  storageOverride?: Storage | null,
): AudioAutomationSnapshot | null {
  const storage = getStorageSafe(storageOverride);
  if (storage) {
    try {
      const raw = storage.getItem(AUDIO_AUTOMATION_CLIPBOARD_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        return normalizeAudioAutomationSnapshot(parsed, durationMs).snapshot;
      }
    } catch {
      // Fall through to in-memory clipboard.
    }
  }
  return inMemoryClipboard;
}

export function loadCustomAudioRecipes(
  durationMs: number,
  storageOverride?: Storage | null,
): AudioRecipeLoadResult {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return { recipes: [], recovered: false };
  try {
    const raw = storage.getItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY);
    if (!raw) return { recipes: [], recovered: false };
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      storage.removeItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY);
      return { recipes: [], recovered: true };
    }
    const result: AudioAutomationRecipe[] = [];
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
      const noteClean = sanitizeText(rec.note ?? "", 160);
      const norm = normalizeAudioAutomationSnapshot(rec.snapshot, durationMs);
      if (nameClean.adjusted || noteClean.adjusted || norm.adjustedCount > 0) {
        recovered = true;
      }
      result.push({
        name: nameClean.value,
        note: noteClean.value,
        favorite: rec.favorite === true,
        builtIn: false,
        snapshot: norm.snapshot,
        updatedAtIso:
          typeof rec.updatedAtIso === "string" && rec.updatedAtIso.trim()
            ? stripControlChars(rec.updatedAtIso).trim().slice(0, 40)
            : new Date().toISOString(),
      });
    }
    return { recipes: result, recovered };
  } catch {
    try {
      storage.removeItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return { recipes: [], recovered: true };
  }
}

export function saveCustomAudioRecipes(
  recipes: readonly AudioAutomationRecipe[],
  storageOverride?: Storage | null,
): void {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return;
  try {
    const clean = recipes
      .filter((r) => !r.builtIn && !isBuiltInAudioCurveName(r.name))
      .map((r) => ({
        name: sanitizeText(r.name, 48).value,
        note: sanitizeText(r.note, 160).value,
        favorite: r.favorite === true,
        snapshot: r.snapshot,
        updatedAtIso: r.updatedAtIso,
      }));
    storage.setItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage errors.
  }
}

export function filterAndSortAudioRecipes(
  recipes: readonly AudioAutomationRecipe[],
  query: string,
): readonly AudioAutomationRecipe[] {
  const q = stripControlChars(query).trim().toLowerCase();
  const base = !q
    ? recipes
    : recipes.filter((r) => r.name.toLowerCase().includes(q) || r.note.toLowerCase().includes(q));
  return [...base].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return b.updatedAtIso.localeCompare(a.updatedAtIso);
  });
}

export function upsertCustomAudioRecipe(
  existing: readonly AudioAutomationRecipe[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly snapshot: AudioAutomationSnapshot;
    readonly favorite?: boolean;
  },
): AudioRecipeMutationResult {
  const nameClean = sanitizeText(input.name, 48);
  if (!nameClean.value) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "レシピ名を入力してください。",
    };
  }
  if (isBuiltInAudioCurveName(nameClean.value)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${nameClean.value}」は保護対象の既定カーブと同名のため保存できません。`,
    };
  }
  const noteClean = sanitizeText(input.note, 160);
  const adjustedCount = (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);
  const nowIso = new Date().toISOString();
  const lower = nameClean.value.toLowerCase();
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);

  if (idx >= 0) {
    const prev = existing[idx];
    return {
      ok: true,
      recipes: existing.map((r, i) =>
        i === idx
          ? {
              name: nameClean.value,
              note: noteClean.value,
              favorite: input.favorite ?? prev.favorite,
              builtIn: false,
              snapshot: input.snapshot,
              updatedAtIso: nowIso,
            }
          : r,
      ),
      adjustedCount,
      messageJa: `独自レシピ「${nameClean.value}」を更新しました。`,
    };
  }

  return {
    ok: true,
    recipes: [
      {
        name: nameClean.value,
        note: noteClean.value,
        favorite: input.favorite ?? false,
        builtIn: false,
        snapshot: input.snapshot,
        updatedAtIso: nowIso,
      },
      ...existing,
    ],
    adjustedCount,
    messageJa: `独自レシピ「${nameClean.value}」を保存しました。`,
  };
}

export function toggleFavoriteAudioRecipe(
  existing: readonly AudioAutomationRecipe[],
  name: string,
): AudioRecipeMutationResult {
  const lower = name.trim().toLowerCase();
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "対象のレシピが見つかりませんでした。",
    };
  }
  const nextFav = !existing[idx].favorite;
  return {
    ok: true,
    recipes: existing.map((r, i) =>
      i === idx ? { ...r, favorite: nextFav, updatedAtIso: new Date().toISOString() } : r,
    ),
    adjustedCount: 0,
    messageJa: nextFav
      ? `「${existing[idx].name}」を★先頭固定しました。`
      : `「${existing[idx].name}」の先頭固定を解除しました。`,
  };
}

export function deleteCustomAudioRecipe(
  existing: readonly AudioAutomationRecipe[],
  name: string,
): AudioRecipeMutationResult {
  const lower = name.trim().toLowerCase();
  if (isBuiltInAudioCurveName(lower)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${name.trim()}」は保護対象の既定カーブのため削除できません。`,
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "削除対象のレシピが見つかりませんでした。",
    };
  }
  return {
    ok: true,
    recipes: existing.filter((_, i) => i !== idx),
    adjustedCount: 0,
    messageJa: `独自レシピ「${existing[idx].name}」を削除しました。`,
  };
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

export function buildAudioAutomationExportPayload(input: {
  readonly activeSlotLabel: "案A" | "案B";
  readonly durationMs: number;
  readonly snapshot: AudioAutomationSnapshot;
  readonly customRecipes: readonly AudioAutomationRecipe[];
  readonly exportedAtIso?: string;
}): AudioAutomationExportPayload {
  const cleanLabel = (s: string, max: number) => sanitizeText(s, max).value;
  return {
    schema: AUDIO_AUTOMATION_EXPORT_SCHEMA,
    version: AUDIO_AUTOMATION_EXPORT_VERSION,
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    activeSlotLabel: input.activeSlotLabel,
    durationSeconds: Number((resolveAutomationDurationMs(input.durationMs) / 1_000).toFixed(2)),
    volumeEnabled: input.snapshot.volumeEnabled,
    duckingOptions: input.snapshot.duckingOptions,
    volumePoints: input.snapshot.volumePoints,
    panEnabled: input.snapshot.panEnabled,
    panPoints: input.snapshot.panPoints,
    recipes: input.customRecipes
      .filter((r) => !r.builtIn && !isBuiltInAudioCurveName(r.name))
      .map((r) => ({
        name: cleanLabel(r.name, 48),
        note: cleanLabel(r.note, 160),
        favorite: r.favorite === true,
        snapshot: r.snapshot,
      })),
  };
}

export function exportAudioAutomationMarkdown(payload: AudioAutomationExportPayload): string {
  const lines: string[] = [
    "# 音量オートメーション＆自動ダッキング キューシート",
    "",
    `- 参照案: ${payload.activeSlotLabel}`,
    `- 尺: ${payload.durationSeconds.toFixed(2)} 秒`,
    `- 音量曲線: ${payload.volumeEnabled ? "有効" : "無効"}`,
    `- 自動ダッキング: ${formatDuckingSummary(payload.duckingOptions)}`,
    `- 出力日時: ${payload.exportedAtIso}`,
    "",
    `## 独自レシピ（${payload.recipes.length}件）`,
    "",
  ];
  if (payload.recipes.length === 0) {
    lines.push("- 登録なし");
  } else {
    for (const r of payload.recipes) {
      const star = r.favorite ? "★ " : "";
      lines.push(
        `- ${star}${r.name}: ${formatDuckingSummary(r.snapshot.duckingOptions)} / 点数 ${r.snapshot.volumePoints.length}${r.note ? ` — ${r.note}` : ""}`,
      );
    }
  }
  lines.push(
    "",
    `## 音量キーフレーム表（${payload.volumePoints.length}点）`,
    "",
    "| # | 時刻(秒) | 音量(dB) |",
    "| --- | --- | --- |",
  );
  payload.volumePoints.forEach((pt, idx) => {
    lines.push(`| ${idx + 1} | ${(pt.timeMs / 1_000).toFixed(2)} | ${pt.gainDb.toFixed(1)} |`);
  });
  return lines.join("\n");
}

export function exportAudioAutomationCsv(payload: AudioAutomationExportPayload): string {
  const header = ["点番号", "時刻(秒)", "音量(dB)", "参照案", "音量曲線状態", "下げ幅(dB)"]
    .map(escapeCsvCell)
    .join(",");
  const body = payload.volumePoints.map((pt, idx) =>
    [
      idx + 1,
      (pt.timeMs / 1_000).toFixed(2),
      pt.gainDb.toFixed(1),
      payload.activeSlotLabel,
      payload.volumeEnabled ? "有効" : "無効",
      payload.duckingOptions.duckDepthDb.toFixed(1),
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  return `${CSV_UTF8_BOM}${[header, ...body].join("\n")}`;
}

export function exportAudioAutomationJson(payload: AudioAutomationExportPayload): string {
  return JSON.stringify(payload, null, 2);
}

export function exportAudioAutomationByFormat(
  payload: AudioAutomationExportPayload,
  format: AudioAutomationExportFormat,
): string {
  switch (format) {
    case "csv":
      return exportAudioAutomationCsv(payload);
    case "json":
      return exportAudioAutomationJson(payload);
    default:
      return exportAudioAutomationMarkdown(payload);
  }
}

function buildUniqueRecipeName(baseName: string, takenLower: Set<string>): string {
  const trimmed = baseName.slice(0, 40).trim() || "取込レシピ";
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${trimmed} (${idx})`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
    idx += 1;
  }
  return `${trimmed} (別名)`;
}

export function importAudioAutomationJson(
  rawText: string,
  existingCustomRecipes: readonly AudioAutomationRecipe[],
  policy: AudioAutomationDuplicatePolicy,
  durationMs: number,
): AudioJsonImportResult {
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
      messageJa: "取り込む JSON が空です。",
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
      messageJa: "JSON の形式が破損しているため取り込みを中止しました。",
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
  if (
    obj.schema !== AUDIO_AUTOMATION_EXPORT_SCHEMA ||
    obj.version !== AUDIO_AUTOMATION_EXPORT_VERSION
  ) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "音量オートメーション共有パックの形式と一致しません。",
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
      messageJa: "取り込み対象の独自レシピ一覧（recipes）が見つかりません。",
    };
  }

  const next = [...existingCustomRecipes];
  const takenLower = new Set<string>(BUILT_IN_NAME_SET);
  for (const r of next) takenLower.add(r.name.trim().toLowerCase());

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
    const norm = normalizeAudioAutomationSnapshot(rec.snapshot, durationMs);
    adjustedCount +=
      norm.adjustedCount + (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);

    const lower = nameClean.value.toLowerCase();
    const hitsBuiltIn = isBuiltInAudioCurveName(lower);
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
          snapshot: norm.snapshot,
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
          snapshot: norm.snapshot,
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
        snapshot: norm.snapshot,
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
      snapshot: norm.snapshot,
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
        : "取り込み対象の新しいレシピはありませんでした。",
  };
}
