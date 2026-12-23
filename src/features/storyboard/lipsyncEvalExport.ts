import type {
  BlinkFrameProposal,
  BlinkProposalParams,
  CelExposureRow,
  ChannelAdoptionStatus,
  DialogueAudioFrame,
  LipsyncEvalDocument,
  MouthFrameProposal,
  MouthProposalParams,
} from "./lipsyncEvalEngine";
import { CHANNEL_ADOPTION_LABELS } from "./lipsyncEvalEngine";

export const LIPSYNC_TIMING_RECIPES_STORAGE_KEY = "shitateya.lipsync-eval-recipes.v1";
export const LIPSYNC_EXPORT_SCHEMA = "shitateya.lipsync-eval-pack" as const;
export const LIPSYNC_EXPORT_VERSION = 1 as const;
export const LIPSYNC_HISTORY_LIMIT = 50 as const;
export const CSV_UTF8_BOM = "\uFEFF";

export const LIPSYNC_TIMING_LIMITS = {
  silenceGateThreshold: { min: 0.02, max: 0.2, decimals: 2, fallback: 0.08 },
  vowelSensitivity: { min: 0.5, max: 1.6, decimals: 1, fallback: 1.0 },
  minHoldFrames: { min: 1, max: 5, step: 1, fallback: 2 },
  minPauseFrames: { min: 4, max: 20, step: 1, fallback: 10 },
  blinkCadenceFrames: { min: 18, max: 72, step: 2, fallback: 36 },
  blinkSensitivity: { min: 0.5, max: 1.5, decimals: 1, fallback: 1.0 },
} as const;

export interface LipsyncTimingParams {
  readonly silenceGateThreshold: number;
  readonly vowelSensitivity: number;
  readonly minHoldFrames: number;
  readonly minPauseFrames: number;
  readonly blinkCadenceFrames: number;
  readonly blinkSensitivity: number;
}

export interface LipsyncTimingRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly params: LipsyncTimingParams;
  readonly updatedAtIso: string;
}

export type LipsyncCelFilter = "all" | "manual" | "locked_hold" | "blink" | "speech";

export const LIPSYNC_CEL_FILTER_OPTIONS: readonly {
  readonly value: LipsyncCelFilter;
  readonly labelJa: string;
}[] = [
  { value: "all", labelJa: "すべて" },
  { value: "manual", labelJa: "手直し済み" },
  { value: "locked_hold", labelJa: "止め固定" },
  { value: "blink", labelJa: "まばたき" },
  { value: "speech", labelJa: "発話中" },
];

export type LipsyncExportFormat = "markdown" | "csv" | "json";
export type LipsyncDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface LipsyncExportCelRow {
  readonly frameNumber: number;
  readonly timecode: string;
  readonly mouthCelLabel: string;
  readonly eyeCelLabel: string;
  readonly originLabel: string;
}

export interface LipsyncExportRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly params: LipsyncTimingParams;
}

export interface LipsyncExportPayload {
  readonly schema: typeof LIPSYNC_EXPORT_SCHEMA;
  readonly version: typeof LIPSYNC_EXPORT_VERSION;
  readonly exportedAtIso: string;
  readonly characterNameJa: string;
  readonly expressionNameJa: string;
  readonly adoptedVersionLabelJa: string;
  readonly cutCodeJa: string;
  readonly activeSlotLabel: "案A" | "案B";
  readonly mouthAdoptionLabelJa: string;
  readonly blinkAdoptionLabelJa: string;
  readonly timingParams: LipsyncTimingParams;
  readonly celRowTotalCount: number;
  readonly celRows: readonly LipsyncExportCelRow[];
  readonly recipes: readonly LipsyncExportRecipe[];
}

export interface LipsyncNormalizedParamsResult {
  readonly params: LipsyncTimingParams;
  readonly adjustedCount: number;
}

export interface LipsyncRecipeLoadResult {
  readonly recipes: readonly LipsyncTimingRecipe[];
  readonly recovered: boolean;
}

export interface LipsyncRecipeMutationResult {
  readonly ok: boolean;
  readonly recipes: readonly LipsyncTimingRecipe[];
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export interface LipsyncJsonImportResult {
  readonly ok: boolean;
  readonly recipes: readonly LipsyncTimingRecipe[];
  readonly importedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly protectedCount: number;
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export const BUILT_IN_LIPSYNC_RECIPES: readonly LipsyncTimingRecipe[] = [
  {
    name: "標準バランス",
    note: "一般的な会話カット向けの既定バランス設定です。",
    favorite: false,
    builtIn: true,
    params: {
      silenceGateThreshold: 0.08,
      vowelSensitivity: 1.0,
      minHoldFrames: 2,
      minPauseFrames: 10,
      blinkCadenceFrames: 36,
      blinkSensitivity: 1.0,
    },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
  {
    name: "静かな会話（繊細）",
    note: "ささやき声や小さな息遣いを拾い、まばたき間隔を少しゆったり取ります。",
    favorite: false,
    builtIn: true,
    params: {
      silenceGateThreshold: 0.05,
      vowelSensitivity: 1.2,
      minHoldFrames: 2,
      minPauseFrames: 8,
      blinkCadenceFrames: 42,
      blinkSensitivity: 1.1,
    },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
  {
    name: "賑やかな掛け合い（強防誤）",
    note: "環境音や被り声による無音誤開閉を抑え、口形のばたつきを減らします。",
    favorite: false,
    builtIn: true,
    params: {
      silenceGateThreshold: 0.13,
      vowelSensitivity: 0.9,
      minHoldFrames: 3,
      minPauseFrames: 12,
      blinkCadenceFrames: 30,
      blinkSensitivity: 0.9,
    },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
];

const BUILT_IN_NAME_SET = new Set(BUILT_IN_LIPSYNC_RECIPES.map((r) => r.name.trim().toLowerCase()));

export function isBuiltInLipsyncRecipeName(name: string): boolean {
  return BUILT_IN_NAME_SET.has(name.trim().toLowerCase());
}

/**
 * Strips ASCII control characters (0x00–0x1F, 0x7F) using a char-code loop
 * so linter rules forbid control-character regexes stay clean.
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

function sanitizeText(raw: unknown, maxLen: number): { value: string; adjusted: boolean } {
  if (typeof raw !== "string") {
    return { value: "", adjusted: raw !== undefined && raw !== null };
  }
  const stripped = stripControlChars(raw).trim();
  const sliced = stripped.length > maxLen ? stripped.slice(0, maxLen) : stripped;
  const adjusted = stripped !== raw.trim() || sliced !== stripped;
  return { value: sliced, adjusted };
}

function roundDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeDecimalParam(
  raw: unknown,
  spec: {
    readonly min: number;
    readonly max: number;
    readonly decimals: number;
    readonly fallback: number;
  },
): { value: number; adjusted: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: spec.fallback, adjusted: true };
  }
  const clamped = Math.max(spec.min, Math.min(spec.max, raw));
  const rounded = roundDecimals(clamped, spec.decimals);
  return { value: rounded, adjusted: Math.abs(rounded - raw) > 1e-9 };
}

function normalizeStepParam(
  raw: unknown,
  spec: {
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly fallback: number;
  },
): { value: number; adjusted: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: spec.fallback, adjusted: true };
  }
  const clamped = Math.max(spec.min, Math.min(spec.max, raw));
  const stepped = Math.round((clamped - spec.min) / spec.step) * spec.step + spec.min;
  const bounded = Math.max(spec.min, Math.min(spec.max, stepped));
  return { value: bounded, adjusted: Math.abs(bounded - raw) > 1e-9 };
}

export function extractLipsyncTimingParams(
  mouth: MouthProposalParams,
  blink: BlinkProposalParams,
): LipsyncTimingParams {
  return normalizeLipsyncTimingParams({
    silenceGateThreshold: mouth.silenceGateThreshold,
    vowelSensitivity: mouth.vowelSensitivity,
    minHoldFrames: mouth.minHoldFrames,
    minPauseFrames: blink.minPauseFrames,
    blinkCadenceFrames: blink.blinkCadenceFrames,
    blinkSensitivity: blink.blinkSensitivity,
  }).params;
}

export function normalizeLipsyncTimingParams(input: unknown): LipsyncNormalizedParamsResult {
  const obj = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const silenceGate = normalizeDecimalParam(
    obj.silenceGateThreshold,
    LIPSYNC_TIMING_LIMITS.silenceGateThreshold,
  );
  const vowelSens = normalizeDecimalParam(
    obj.vowelSensitivity,
    LIPSYNC_TIMING_LIMITS.vowelSensitivity,
  );
  const minHold = normalizeStepParam(obj.minHoldFrames, LIPSYNC_TIMING_LIMITS.minHoldFrames);
  const minPause = normalizeStepParam(obj.minPauseFrames, LIPSYNC_TIMING_LIMITS.minPauseFrames);
  const cadence = normalizeStepParam(
    obj.blinkCadenceFrames,
    LIPSYNC_TIMING_LIMITS.blinkCadenceFrames,
  );
  const blinkSens = normalizeDecimalParam(
    obj.blinkSensitivity,
    LIPSYNC_TIMING_LIMITS.blinkSensitivity,
  );

  const adjustedCount =
    (silenceGate.adjusted ? 1 : 0) +
    (vowelSens.adjusted ? 1 : 0) +
    (minHold.adjusted ? 1 : 0) +
    (minPause.adjusted ? 1 : 0) +
    (cadence.adjusted ? 1 : 0) +
    (blinkSens.adjusted ? 1 : 0);

  return {
    params: {
      silenceGateThreshold: silenceGate.value,
      vowelSensitivity: vowelSens.value,
      minHoldFrames: minHold.value,
      minPauseFrames: minPause.value,
      blinkCadenceFrames: cadence.value,
      blinkSensitivity: blinkSens.value,
    },
    adjustedCount,
  };
}

export function countLipsyncTimingDiffs(a: LipsyncTimingParams, b: LipsyncTimingParams): number {
  const na = normalizeLipsyncTimingParams(a).params;
  const nb = normalizeLipsyncTimingParams(b).params;
  let diffs = 0;
  if (na.silenceGateThreshold !== nb.silenceGateThreshold) diffs += 1;
  if (na.vowelSensitivity !== nb.vowelSensitivity) diffs += 1;
  if (na.minHoldFrames !== nb.minHoldFrames) diffs += 1;
  if (na.minPauseFrames !== nb.minPauseFrames) diffs += 1;
  if (na.blinkCadenceFrames !== nb.blinkCadenceFrames) diffs += 1;
  if (na.blinkSensitivity !== nb.blinkSensitivity) diffs += 1;
  return diffs;
}

export function formatTimingParamsSummary(params: LipsyncTimingParams): string {
  const p = normalizeLipsyncTimingParams(params).params;
  return `口[無音${p.silenceGateThreshold.toFixed(2)}/母音${p.vowelSensitivity.toFixed(1)}/保持${p.minHoldFrames}F] 目[間${p.minPauseFrames}F/間隔${p.blinkCadenceFrames}F/感度${p.blinkSensitivity.toFixed(1)}]`;
}

function getStorageSafe(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

export function loadCustomLipsyncRecipes(
  storageOverride?: Storage | null,
): LipsyncRecipeLoadResult {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return { recipes: [], recovered: false };
  try {
    const raw = storage.getItem(LIPSYNC_TIMING_RECIPES_STORAGE_KEY);
    if (!raw) return { recipes: [], recovered: false };
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      storage.removeItem(LIPSYNC_TIMING_RECIPES_STORAGE_KEY);
      return { recipes: [], recovered: true };
    }
    const result: LipsyncTimingRecipe[] = [];
    const seenNames = new Set<string>(BUILT_IN_NAME_SET);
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
      const lowered = nameClean.value.toLowerCase();
      if (seenNames.has(lowered)) {
        recovered = true;
        continue;
      }
      seenNames.add(lowered);
      const noteClean = sanitizeText(rec.note ?? "", 160);
      const norm = normalizeLipsyncTimingParams(rec.params);
      if (nameClean.adjusted || noteClean.adjusted || norm.adjustedCount > 0) {
        recovered = true;
      }
      const updatedAt =
        typeof rec.updatedAtIso === "string" && rec.updatedAtIso.trim()
          ? stripControlChars(rec.updatedAtIso).trim().slice(0, 40)
          : new Date().toISOString();
      result.push({
        name: nameClean.value,
        note: noteClean.value,
        favorite: rec.favorite === true,
        builtIn: false,
        params: norm.params,
        updatedAtIso: updatedAt,
      });
    }
    return { recipes: result, recovered };
  } catch {
    try {
      storage.removeItem(LIPSYNC_TIMING_RECIPES_STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return { recipes: [], recovered: true };
  }
}

export function saveCustomLipsyncRecipes(
  recipes: readonly LipsyncTimingRecipe[],
  storageOverride?: Storage | null,
): void {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return;
  try {
    const clean = recipes
      .filter((r) => !r.builtIn && !isBuiltInLipsyncRecipeName(r.name))
      .map((r) => ({
        name: sanitizeText(r.name, 48).value,
        note: sanitizeText(r.note, 160).value,
        favorite: r.favorite === true,
        params: normalizeLipsyncTimingParams(r.params).params,
        updatedAtIso: r.updatedAtIso,
      }));
    storage.setItem(LIPSYNC_TIMING_RECIPES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore quota / private browsing failures.
  }
}

export function listAllLipsyncRecipes(
  customRecipes: readonly LipsyncTimingRecipe[],
): readonly LipsyncTimingRecipe[] {
  const customs = [...customRecipes]
    .filter((r) => !r.builtIn && !isBuiltInLipsyncRecipeName(r.name))
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.updatedAtIso.localeCompare(a.updatedAtIso);
    });
  return [
    ...customs.filter((r) => r.favorite),
    ...customs.filter((r) => !r.favorite),
    ...BUILT_IN_LIPSYNC_RECIPES,
  ];
}

export function filterLipsyncRecipes(
  recipes: readonly LipsyncTimingRecipe[],
  query: string,
): readonly LipsyncTimingRecipe[] {
  const q = stripControlChars(query).trim().toLowerCase();
  const base = !q
    ? recipes
    : recipes.filter((r) => r.name.toLowerCase().includes(q) || r.note.toLowerCase().includes(q));
  return [...base].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return b.updatedAtIso.localeCompare(a.updatedAtIso);
  });
}

export function upsertCustomLipsyncRecipe(
  existing: readonly LipsyncTimingRecipe[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly params: unknown;
    readonly favorite?: boolean;
  },
): LipsyncRecipeMutationResult {
  const nameClean = sanitizeText(input.name, 48);
  if (!nameClean.value) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "レシピ名を入力してください。",
    };
  }
  if (isBuiltInLipsyncRecipeName(nameClean.value)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${nameClean.value}」は保護対象の既定レシピと同名のため上書き・保存できません。`,
    };
  }
  const noteClean = sanitizeText(input.note, 160);
  const norm = normalizeLipsyncTimingParams(input.params);
  const adjustedCount =
    norm.adjustedCount + (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);
  const nowIso = new Date().toISOString();
  const lowered = nameClean.value.toLowerCase();
  const existingIdx = existing.findIndex((r) => r.name.trim().toLowerCase() === lowered);

  if (existingIdx >= 0) {
    const prev = existing[existingIdx];
    const updated: LipsyncTimingRecipe = {
      name: nameClean.value,
      note: noteClean.value,
      favorite: input.favorite ?? prev.favorite,
      builtIn: false,
      params: norm.params,
      updatedAtIso: nowIso,
    };
    const next = existing.map((r, i) => (i === existingIdx ? updated : r));
    return {
      ok: true,
      recipes: next,
      adjustedCount,
      messageJa:
        adjustedCount > 0
          ? `自作レシピ「${nameClean.value}」を更新しました（安全補正 ${adjustedCount} 件）。`
          : `自作レシピ「${nameClean.value}」を更新しました。`,
    };
  }

  const created: LipsyncTimingRecipe = {
    name: nameClean.value,
    note: noteClean.value,
    favorite: input.favorite ?? false,
    builtIn: false,
    params: norm.params,
    updatedAtIso: nowIso,
  };
  return {
    ok: true,
    recipes: [created, ...existing],
    adjustedCount,
    messageJa:
      adjustedCount > 0
        ? `自作レシピ「${nameClean.value}」を保存しました（安全補正 ${adjustedCount} 件）。`
        : `自作レシピ「${nameClean.value}」を保存しました。`,
  };
}

export function toggleFavoriteLipsyncRecipe(
  existing: readonly LipsyncTimingRecipe[],
  name: string,
): LipsyncRecipeMutationResult {
  const lowered = name.trim().toLowerCase();
  if (isBuiltInLipsyncRecipeName(lowered)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "既定レシピは保護対象のためお気に入り状態を編集できません。",
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lowered);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "対象の自作レシピが見つかりませんでした。",
    };
  }
  const nextFav = !existing[idx].favorite;
  const next = existing.map((r, i) =>
    i === idx ? { ...r, favorite: nextFav, updatedAtIso: new Date().toISOString() } : r,
  );
  return {
    ok: true,
    recipes: next,
    adjustedCount: 0,
    messageJa: nextFav
      ? `「${existing[idx].name}」を★お気に入りに登録し、一覧先頭へ固定しました。`
      : `「${existing[idx].name}」のお気に入り固定を解除しました。`,
  };
}

export function deleteCustomLipsyncRecipe(
  existing: readonly LipsyncTimingRecipe[],
  name: string,
): LipsyncRecipeMutationResult {
  const lowered = name.trim().toLowerCase();
  if (isBuiltInLipsyncRecipeName(lowered)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${name.trim()}」は保護対象の既定レシピのため削除できません。`,
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lowered);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "削除対象の自作レシピが見つかりませんでした。",
    };
  }
  const targetName = existing[idx].name;
  const next = existing.filter((_, i) => i !== idx);
  return {
    ok: true,
    recipes: next,
    adjustedCount: 0,
    messageJa: `自作レシピ「${targetName}」を削除しました。`,
  };
}

export function filterCelExposureRows(
  rows: readonly CelExposureRow[],
  _mouthFrames: readonly MouthFrameProposal[],
  blinkFrames: readonly BlinkFrameProposal[],
  audioFrames: readonly DialogueAudioFrame[],
  filter: LipsyncCelFilter,
): readonly CelExposureRow[] {
  if (filter === "all") return rows;
  return rows.filter((row) => {
    switch (filter) {
      case "manual":
        return row.mouthSource === "manual_edit" || row.eyeSource === "manual_edit";
      case "locked_hold":
        return row.isLockedHold;
      case "blink": {
        const blink = blinkFrames[row.frameIndex];
        return Boolean(blink && blink.blinkState !== "open");
      }
      case "speech": {
        const audio = audioFrames[row.frameIndex];
        return Boolean(audio?.isGroundTruthSpeech);
      }
      default:
        return true;
    }
  });
}

function rowOriginLabel(row: CelExposureRow): string {
  if (row.isLockedHold) return "手決め止め保護";
  if (row.mouthSource === "manual_edit" || row.eyeSource === "manual_edit") return "手動修正保護";
  if (row.mouthSource === "adopted_proposal" || row.eyeSource === "adopted_proposal") {
    return "採用候補を変換";
  }
  return "待機";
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

export function buildLipsyncExportPayload(input: {
  readonly doc: LipsyncEvalDocument;
  readonly characterNameJa: string;
  readonly expressionNameJa: string;
  readonly adoptedVersionLabelJa: string;
  readonly cutCodeJa: string;
  readonly activeSlotLabel: "案A" | "案B";
  readonly rows: readonly CelExposureRow[];
  readonly customRecipes: readonly LipsyncTimingRecipe[];
  readonly exportedAtIso?: string;
}): LipsyncExportPayload {
  const { doc } = input;
  const cleanLabel = (s: string, max: number) => sanitizeText(s, max).value;
  const adoptionLabel = (status: ChannelAdoptionStatus) => CHANNEL_ADOPTION_LABELS[status];

  return {
    schema: LIPSYNC_EXPORT_SCHEMA,
    version: LIPSYNC_EXPORT_VERSION,
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    characterNameJa: cleanLabel(input.characterNameJa, 64),
    expressionNameJa: cleanLabel(input.expressionNameJa, 64),
    adoptedVersionLabelJa: cleanLabel(input.adoptedVersionLabelJa, 48),
    cutCodeJa: cleanLabel(input.cutCodeJa, 32),
    activeSlotLabel: input.activeSlotLabel,
    mouthAdoptionLabelJa: adoptionLabel(doc.mouthAdoption),
    blinkAdoptionLabelJa: adoptionLabel(doc.blinkAdoption),
    timingParams: extractLipsyncTimingParams(doc.mouthParams, doc.blinkParams),
    celRowTotalCount: input.rows.length,
    celRows: input.rows.map((row) => ({
      frameNumber: row.frameNumber,
      timecode: cleanLabel(row.timecodeJa, 24),
      mouthCelLabel: row.mouthCelLabelJa ? cleanLabel(row.mouthCelLabelJa, 64) : "未適用（未採用）",
      eyeCelLabel: row.eyeCelLabelJa ? cleanLabel(row.eyeCelLabelJa, 64) : "未適用（未採用）",
      originLabel: rowOriginLabel(row),
    })),
    recipes: input.customRecipes
      .filter((r) => !r.builtIn && !isBuiltInLipsyncRecipeName(r.name))
      .map((r) => ({
        name: cleanLabel(r.name, 48),
        note: cleanLabel(r.note, 160),
        favorite: r.favorite === true,
        params: normalizeLipsyncTimingParams(r.params).params,
      })),
  };
}

export function exportLipsyncMarkdown(payload: LipsyncExportPayload): string {
  const p = payload.timingParams;
  const lines: string[] = [
    "# 口パク・まばたき検品・セル露出表",
    "",
    `- 対象人物: ${payload.characterNameJa}（${payload.adoptedVersionLabelJa}）`,
    `- 許可表情: ${payload.expressionNameJa}`,
    `- 対象カット: ${payload.cutCodeJa}`,
    `- 参照案: ${payload.activeSlotLabel}`,
    `- 口の採否: ${payload.mouthAdoptionLabelJa}`,
    `- 目の採否: ${payload.blinkAdoptionLabelJa}`,
    `- 出力日時: ${payload.exportedAtIso}`,
    "",
    "## 現在のタイミング設定（6項目）",
    "",
    `- 無音ゲート: ${p.silenceGateThreshold.toFixed(2)}`,
    `- 母音感度: ${p.vowelSensitivity.toFixed(1)}`,
    `- 最小保持: ${p.minHoldFrames} コマ`,
    `- 最小無音間: ${p.minPauseFrames} コマ`,
    `- まばたき間隔: ${p.blinkCadenceFrames} コマ`,
    `- まばたき感度: ${p.blinkSensitivity.toFixed(1)}`,
    "",
    `## 自作レシピ（${payload.recipes.length}件）`,
    "",
  ];

  if (payload.recipes.length === 0) {
    lines.push("- 登録なし");
  } else {
    for (const r of payload.recipes) {
      const star = r.favorite ? "★ " : "";
      lines.push(
        `- ${star}${r.name}: ${formatTimingParamsSummary(r.params)}${r.note ? ` — ${r.note}` : ""}`,
      );
    }
  }

  lines.push(
    "",
    `## セル露出指定一覧（${payload.celRows.length} / ${payload.celRowTotalCount} コマ）`,
    "",
    "| コマ | タイムコード | 口セル指定 | 目セル指定 | 保護・由来 |",
    "| --- | --- | --- | --- | --- |",
  );

  for (const row of payload.celRows) {
    lines.push(
      `| ${row.frameNumber}F | ${row.timecode} | ${row.mouthCelLabel} | ${row.eyeCelLabel} | ${row.originLabel} |`,
    );
  }

  return lines.join("\n");
}

export function exportLipsyncCsv(payload: LipsyncExportPayload): string {
  const header = [
    "対象人物",
    "許可表情",
    "対象カット",
    "参照案",
    "コマ",
    "タイムコード",
    "口セル指定",
    "目セル指定",
    "保護・由来",
    "口の採否",
    "目の採否",
  ]
    .map(escapeCsvCell)
    .join(",");

  const body = payload.celRows.map((row) =>
    [
      payload.characterNameJa,
      payload.expressionNameJa,
      payload.cutCodeJa,
      payload.activeSlotLabel,
      `${row.frameNumber}F`,
      row.timecode,
      row.mouthCelLabel,
      row.eyeCelLabel,
      row.originLabel,
      payload.mouthAdoptionLabelJa,
      payload.blinkAdoptionLabelJa,
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  return `${CSV_UTF8_BOM}${[header, ...body].join("\n")}`;
}

export function exportLipsyncJson(payload: LipsyncExportPayload): string {
  return JSON.stringify(payload, null, 2);
}

export function exportLipsyncByFormat(
  payload: LipsyncExportPayload,
  format: LipsyncExportFormat,
): string {
  switch (format) {
    case "csv":
      return exportLipsyncCsv(payload);
    case "json":
      return exportLipsyncJson(payload);
    default:
      return exportLipsyncMarkdown(payload);
  }
}

function buildUniqueRecipeName(baseName: string, takenLower: Set<string>): string {
  const trimmed = baseName.slice(0, 40).trim() || "取込レシピ";
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${trimmed} (${idx})`;
    if (!takenLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    idx += 1;
  }
  return `${trimmed} (別名)`;
}

export function importLipsyncJson(
  rawText: string,
  existingCustomRecipes: readonly LipsyncTimingRecipe[],
  policy: LipsyncDuplicatePolicy,
): LipsyncJsonImportResult {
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
      messageJa: "取り込む JSON が空です。内容を確認してください。",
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
      messageJa:
        "JSON の形式が破損しているため取り込みを中止しました（既存データは維持されます）。",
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
  if (obj.schema !== LIPSYNC_EXPORT_SCHEMA || obj.version !== LIPSYNC_EXPORT_VERSION) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "口パク・まばたき評価パックの形式（schema / version）と一致しません。",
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
      messageJa: "取り込み対象のレシピ一覧（recipes）が見つかりません。",
    };
  }

  const next = [...existingCustomRecipes];
  const takenLower = new Set<string>(BUILT_IN_NAME_SET);
  for (const r of next) {
    takenLower.add(r.name.trim().toLowerCase());
  }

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
    const norm = normalizeLipsyncTimingParams(rec.params);
    adjustedCount +=
      norm.adjustedCount + (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);

    const lower = nameClean.value.toLowerCase();
    const hitsBuiltIn = isBuiltInLipsyncRecipeName(lower);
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
          params: norm.params,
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
          params: norm.params,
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
        params: norm.params,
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
      params: norm.params,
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
