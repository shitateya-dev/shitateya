import {
  isHoldFrameAtIndex,
  ONION_SKIN_COUNT_MAX,
  ONION_SKIN_COUNT_MIN,
  ONION_SKIN_DEFAULT_AFTER_COLOR,
  ONION_SKIN_DEFAULT_BEFORE_COLOR,
  ONION_SKIN_PEN_WIDTH_MAX,
  ONION_SKIN_PEN_WIDTH_MIN,
  ONION_SKIN_STABILIZATION_MAX,
  ONION_SKIN_STABILIZATION_MIN,
  type OnionSkinConfig,
  type OnionSkinDrawing,
  type OnionSkinFrameSlot,
  type OnionSkinPenSettings,
} from "./onionSkinEngine";

export const ONION_SKIN_PRESETS_STORAGE_KEY = "shitateya.onion-skin-presets.v1";
export const ONION_SKIN_EXPORT_SCHEMA = "shitateya.onion-skin-pack" as const;
export const ONION_SKIN_EXPORT_VERSION = 1 as const;
export const ONION_SKIN_HISTORY_LIMIT = 50 as const;
export const CSV_UTF8_BOM = "\uFEFF";

export const ONION_SKIN_SLIDER_OPACITY_MIN = 0.1;
export const ONION_SKIN_SLIDER_OPACITY_MAX = 0.85;

export interface OnionSkinPresetParams {
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly startOpacity: number;
  readonly beforeColor: string;
  readonly afterColor: string;
  readonly skipHoldFrames: boolean;
  readonly baseWidthPx: number;
  readonly stabilization: number;
}

export interface OnionSkinPresetRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly params: OnionSkinPresetParams;
  readonly updatedAtIso: string;
}

export type OnionSkinFrameFilter = "all" | "drawing" | "hold";

export const ONION_SKIN_FRAME_FILTER_OPTIONS: readonly {
  readonly value: OnionSkinFrameFilter;
  readonly labelJa: string;
}[] = [
  { value: "all", labelJa: "すべて" },
  { value: "drawing", labelJa: "作画コマ" },
  { value: "hold", labelJa: "止めコマ" },
];

export type OnionSkinExportFormat = "markdown" | "csv" | "json";
export type OnionSkinDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface OnionSkinExportFrameRow {
  readonly frameNumber: number;
  readonly drawingLabelJa: string;
  readonly kindLabelJa: string;
  readonly baseStrokeCount: number;
  readonly addedStrokeCount: number;
}

export interface OnionSkinExportRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly params: OnionSkinPresetParams;
}

export interface OnionSkinExportPayload {
  readonly schema: typeof ONION_SKIN_EXPORT_SCHEMA;
  readonly version: typeof ONION_SKIN_EXPORT_VERSION;
  readonly exportedAtIso: string;
  readonly activeSlotLabel: "案A" | "案B";
  readonly onionEnabledLabelJa: string;
  readonly currentParams: OnionSkinPresetParams;
  readonly frameTotalCount: number;
  readonly frames: readonly OnionSkinExportFrameRow[];
  readonly recipes: readonly OnionSkinExportRecipe[];
}

export interface OnionSkinNormalizedParamsResult {
  readonly params: OnionSkinPresetParams;
  readonly adjustedCount: number;
}

export interface OnionSkinRecipeLoadResult {
  readonly recipes: readonly OnionSkinPresetRecipe[];
  readonly recovered: boolean;
}

export interface OnionSkinRecipeMutationResult {
  readonly ok: boolean;
  readonly recipes: readonly OnionSkinPresetRecipe[];
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export interface OnionSkinJsonImportResult {
  readonly ok: boolean;
  readonly recipes: readonly OnionSkinPresetRecipe[];
  readonly importedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly protectedCount: number;
  readonly adjustedCount: number;
  readonly messageJa: string;
}

export const BUILT_IN_ONION_SKIN_RECIPES: readonly OnionSkinPresetRecipe[] = [
  {
    name: "標準原画",
    note: "前後1枚・青/緑の色分けで原画の繋がりを確認する既定設定。",
    favorite: false,
    builtIn: true,
    params: {
      beforeCount: 1,
      afterCount: 1,
      startOpacity: 0.4,
      beforeColor: ONION_SKIN_DEFAULT_BEFORE_COLOR,
      afterColor: ONION_SKIN_DEFAULT_AFTER_COLOR,
      skipHoldFrames: true,
      baseWidthPx: 4,
      stabilization: 45,
    },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
  {
    name: "中割り密確認",
    note: "前後2〜3枚を薄く重ねて中割りの軌跡を細かく見る設定。",
    favorite: false,
    builtIn: true,
    params: {
      beforeCount: 2,
      afterCount: 2,
      startOpacity: 0.5,
      beforeColor: "#06B6D4",
      afterColor: "#F97316",
      skipHoldFrames: true,
      baseWidthPx: 3,
      stabilization: 55,
    },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
  {
    name: "止め無視チェック",
    note: "止めコマも含めて連続コマの間隔をそのまま確かめる設定。",
    favorite: false,
    builtIn: true,
    params: {
      beforeCount: 1,
      afterCount: 1,
      startOpacity: 0.35,
      beforeColor: "#8B5CF6",
      afterColor: "#EC4899",
      skipHoldFrames: false,
      baseWidthPx: 5,
      stabilization: 30,
    },
    updatedAtIso: "2026-01-01T00:00:00.000Z",
  },
];

const BUILT_IN_NAME_SET = new Set(
  BUILT_IN_ONION_SKIN_RECIPES.map((r) => r.name.trim().toLowerCase()),
);

export function isBuiltInOnionSkinRecipeName(name: string): boolean {
  return BUILT_IN_NAME_SET.has(name.trim().toLowerCase());
}

/**
 * Removes ASCII control characters (0x00–0x1F, 0x7F) using a char-code loop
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
  if (
    /^file:\/\//i.test(cleaned) ||
    /^\/(?:home|Users|tmp|var|opt|etc|mnt|media|root)\//.test(cleaned) ||
    /^[A-Za-z]:\\/.test(cleaned)
  ) {
    const parts = cleaned.split(/[\\/]/).filter(Boolean);
    const tail = parts[parts.length - 1] ?? "";
    return tail && !/^[A-Za-z]:$/.test(tail) ? tail : "（ローカル絵）";
  }
  return cleaned
    .replace(/file:\/\/\S+/gi, "（ローカル絵）")
    .replace(/\/(?:home|Users|tmp|var|opt|etc|mnt|media|root)\/\S+/g, "（ローカル絵）")
    .replace(/[A-Za-z]:\\[^\s,;"|]+/g, "（ローカル絵）");
}

function sanitizeText(raw: unknown, maxLen: number): { value: string; adjusted: boolean } {
  if (typeof raw !== "string") {
    return { value: "", adjusted: raw !== undefined && raw !== null };
  }
  const stripped = stripAbsolutePathsFromLabel(raw);
  const sliced = stripped.length > maxLen ? stripped.slice(0, maxLen) : stripped;
  const adjusted = stripped !== raw.trim() || sliced !== stripped;
  return { value: sliced, adjusted };
}

function normalizeHexColor(raw: unknown, fallback: string): { value: string; adjusted: boolean } {
  if (typeof raw !== "string") {
    return { value: fallback.toUpperCase(), adjusted: true };
  }
  const trimmed = stripControlChars(raw).trim();
  const match = trimmed.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) {
    return { value: fallback.toUpperCase(), adjusted: true };
  }
  const expanded =
    match[1].length === 3
      ? match[1]
          .split("")
          .map((c) => c + c)
          .join("")
      : match[1];
  const normalized = `#${expanded.toUpperCase()}`;
  return { value: normalized, adjusted: normalized !== trimmed.toUpperCase() };
}

function normalizeInt(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
  step = 1,
): { value: number; adjusted: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, adjusted: true };
  }
  const clamped = Math.max(min, Math.min(max, raw));
  const stepped = Math.round((clamped - min) / step) * step + min;
  const bounded = Math.max(min, Math.min(max, stepped));
  return { value: bounded, adjusted: Math.abs(bounded - raw) > 1e-9 };
}

function normalizeOpacity(raw: unknown, fallback: number): { value: number; adjusted: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, adjusted: true };
  }
  const clamped = Math.max(
    ONION_SKIN_SLIDER_OPACITY_MIN,
    Math.min(ONION_SKIN_SLIDER_OPACITY_MAX, raw),
  );
  const rounded = Math.round(clamped * 20) / 20;
  return { value: rounded, adjusted: Math.abs(rounded - raw) > 1e-9 };
}

export function extractOnionSkinPresetParams(
  config: OnionSkinConfig,
  pen: OnionSkinPenSettings,
): OnionSkinPresetParams {
  return normalizeOnionSkinPresetParams({
    beforeCount: config.beforeCount,
    afterCount: config.afterCount,
    startOpacity: config.startOpacity,
    beforeColor: config.beforeColor,
    afterColor: config.afterColor,
    skipHoldFrames: config.skipHoldFrames,
    baseWidthPx: pen.baseWidthPx,
    stabilization: pen.stabilization,
  }).params;
}

export function normalizeOnionSkinPresetParams(input: unknown): OnionSkinNormalizedParamsResult {
  const obj = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const beforeCount = normalizeInt(obj.beforeCount, ONION_SKIN_COUNT_MIN, ONION_SKIN_COUNT_MAX, 1);
  const afterCount = normalizeInt(obj.afterCount, ONION_SKIN_COUNT_MIN, ONION_SKIN_COUNT_MAX, 1);
  const startOpacity = normalizeOpacity(obj.startOpacity, 0.4);
  const beforeColor = normalizeHexColor(obj.beforeColor, ONION_SKIN_DEFAULT_BEFORE_COLOR);
  const afterColor = normalizeHexColor(obj.afterColor, ONION_SKIN_DEFAULT_AFTER_COLOR);
  const skipHoldFrames = typeof obj.skipHoldFrames === "boolean" ? obj.skipHoldFrames : true;
  const skipAdjusted = obj.skipHoldFrames !== undefined && typeof obj.skipHoldFrames !== "boolean";
  const baseWidthPx = normalizeInt(
    obj.baseWidthPx,
    ONION_SKIN_PEN_WIDTH_MIN,
    ONION_SKIN_PEN_WIDTH_MAX,
    4,
  );
  const stabilization = normalizeInt(
    obj.stabilization,
    ONION_SKIN_STABILIZATION_MIN,
    ONION_SKIN_STABILIZATION_MAX,
    45,
    5,
  );

  const adjustedCount =
    (beforeCount.adjusted ? 1 : 0) +
    (afterCount.adjusted ? 1 : 0) +
    (startOpacity.adjusted ? 1 : 0) +
    (beforeColor.adjusted ? 1 : 0) +
    (afterColor.adjusted ? 1 : 0) +
    (skipAdjusted ? 1 : 0) +
    (baseWidthPx.adjusted ? 1 : 0) +
    (stabilization.adjusted ? 1 : 0);

  return {
    params: {
      beforeCount: beforeCount.value,
      afterCount: afterCount.value,
      startOpacity: startOpacity.value,
      beforeColor: beforeColor.value,
      afterColor: afterColor.value,
      skipHoldFrames,
      baseWidthPx: baseWidthPx.value,
      stabilization: stabilization.value,
    },
    adjustedCount,
  };
}

export function countOnionSkinPresetDiffs(
  a: OnionSkinPresetParams,
  b: OnionSkinPresetParams,
): number {
  const na = normalizeOnionSkinPresetParams(a).params;
  const nb = normalizeOnionSkinPresetParams(b).params;
  let diffs = 0;
  if (na.beforeCount !== nb.beforeCount) diffs += 1;
  if (na.afterCount !== nb.afterCount) diffs += 1;
  if (na.startOpacity !== nb.startOpacity) diffs += 1;
  if (na.beforeColor.toUpperCase() !== nb.beforeColor.toUpperCase()) diffs += 1;
  if (na.afterColor.toUpperCase() !== nb.afterColor.toUpperCase()) diffs += 1;
  if (na.skipHoldFrames !== nb.skipHoldFrames) diffs += 1;
  if (na.baseWidthPx !== nb.baseWidthPx) diffs += 1;
  if (na.stabilization !== nb.stabilization) diffs += 1;
  return diffs;
}

export function formatOnionSkinParamsSummary(params: OnionSkinPresetParams): string {
  const p = normalizeOnionSkinPresetParams(params).params;
  return `前${p.beforeCount}/次${p.afterCount}枚・${Math.round(p.startOpacity * 100)}%・止め${p.skipHoldFrames ? "跳" : "含"}・線${p.baseWidthPx}px/補正${p.stabilization}%`;
}

function getStorageSafe(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

export function loadCustomOnionSkinRecipes(
  storageOverride?: Storage | null,
): OnionSkinRecipeLoadResult {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return { recipes: [], recovered: false };
  try {
    const raw = storage.getItem(ONION_SKIN_PRESETS_STORAGE_KEY);
    if (!raw) return { recipes: [], recovered: false };
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      storage.removeItem(ONION_SKIN_PRESETS_STORAGE_KEY);
      return { recipes: [], recovered: true };
    }
    const result: OnionSkinPresetRecipe[] = [];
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
      const norm = normalizeOnionSkinPresetParams(rec.params);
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
      storage.removeItem(ONION_SKIN_PRESETS_STORAGE_KEY);
    } catch {
      // Ignore cleanup errors.
    }
    return { recipes: [], recovered: true };
  }
}

export function saveCustomOnionSkinRecipes(
  recipes: readonly OnionSkinPresetRecipe[],
  storageOverride?: Storage | null,
): void {
  const storage = getStorageSafe(storageOverride);
  if (!storage) return;
  try {
    const clean = recipes
      .filter((r) => !r.builtIn && !isBuiltInOnionSkinRecipeName(r.name))
      .map((r) => ({
        name: sanitizeText(r.name, 48).value,
        note: sanitizeText(r.note, 160).value,
        favorite: r.favorite === true,
        params: normalizeOnionSkinPresetParams(r.params).params,
        updatedAtIso: r.updatedAtIso,
      }));
    storage.setItem(ONION_SKIN_PRESETS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage errors.
  }
}

export function listAllOnionSkinRecipes(
  customRecipes: readonly OnionSkinPresetRecipe[],
): readonly OnionSkinPresetRecipe[] {
  const customs = [...customRecipes]
    .filter((r) => !r.builtIn && !isBuiltInOnionSkinRecipeName(r.name))
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.updatedAtIso.localeCompare(a.updatedAtIso);
    });
  return [
    ...customs.filter((r) => r.favorite),
    ...customs.filter((r) => !r.favorite),
    ...BUILT_IN_ONION_SKIN_RECIPES,
  ];
}

export function filterOnionSkinRecipes(
  recipes: readonly OnionSkinPresetRecipe[],
  query: string,
): readonly OnionSkinPresetRecipe[] {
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

export function upsertCustomOnionSkinRecipe(
  existing: readonly OnionSkinPresetRecipe[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly params: unknown;
    readonly favorite?: boolean;
  },
): OnionSkinRecipeMutationResult {
  const nameClean = sanitizeText(input.name, 48);
  if (!nameClean.value) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "設定名を入力してください。",
    };
  }
  if (isBuiltInOnionSkinRecipeName(nameClean.value)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${nameClean.value}」は保護対象の既定設定と同名のため保存できません。`,
    };
  }
  const noteClean = sanitizeText(input.note, 160);
  const norm = normalizeOnionSkinPresetParams(input.params);
  const adjustedCount =
    norm.adjustedCount + (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);
  const nowIso = new Date().toISOString();
  const lower = nameClean.value.toLowerCase();
  const existingIdx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);

  if (existingIdx >= 0) {
    const prev = existing[existingIdx];
    const updated: OnionSkinPresetRecipe = {
      name: nameClean.value,
      note: noteClean.value,
      favorite: input.favorite ?? prev.favorite,
      builtIn: false,
      params: norm.params,
      updatedAtIso: nowIso,
    };
    return {
      ok: true,
      recipes: existing.map((r, i) => (i === existingIdx ? updated : r)),
      adjustedCount,
      messageJa:
        adjustedCount > 0
          ? `自作設定「${nameClean.value}」を更新しました（安全補正 ${adjustedCount}件）。`
          : `自作設定「${nameClean.value}」を更新しました。`,
    };
  }

  const created: OnionSkinPresetRecipe = {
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
        ? `自作設定「${nameClean.value}」を保存しました（安全補正 ${adjustedCount}件）。`
        : `自作設定「${nameClean.value}」を保存しました。`,
  };
}

export function toggleFavoriteOnionSkinRecipe(
  existing: readonly OnionSkinPresetRecipe[],
  name: string,
): OnionSkinRecipeMutationResult {
  const lower = name.trim().toLowerCase();
  if (isBuiltInOnionSkinRecipeName(lower)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "既定設定は保護対象のためお気に入り状態を編集できません。",
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "対象の自作設定が見つかりませんでした。",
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
      ? `「${existing[idx].name}」を★先頭固定しました。`
      : `「${existing[idx].name}」の先頭固定を解除しました。`,
  };
}

export function deleteCustomOnionSkinRecipe(
  existing: readonly OnionSkinPresetRecipe[],
  name: string,
): OnionSkinRecipeMutationResult {
  const lower = name.trim().toLowerCase();
  if (isBuiltInOnionSkinRecipeName(lower)) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: `「${name.trim()}」は保護対象の既定設定のため削除できません。`,
    };
  }
  const idx = existing.findIndex((r) => r.name.trim().toLowerCase() === lower);
  if (idx < 0) {
    return {
      ok: false,
      recipes: existing,
      adjustedCount: 0,
      messageJa: "削除対象の自作設定が見つかりませんでした。",
    };
  }
  const targetName = existing[idx].name;
  return {
    ok: true,
    recipes: existing.filter((_, i) => i !== idx),
    adjustedCount: 0,
    messageJa: `自作設定「${targetName}」を削除しました。`,
  };
}

export interface FilteredOnionSkinFrameEntry {
  readonly frame: OnionSkinFrameSlot;
  readonly index: number;
  readonly isHold: boolean;
  readonly drawingLabelJa: string;
}

export function filterOnionSkinFrames(
  frames: readonly OnionSkinFrameSlot[],
  drawings: Readonly<Record<string, OnionSkinDrawing>>,
  query: string,
  filter: OnionSkinFrameFilter,
): readonly FilteredOnionSkinFrameEntry[] {
  const q = stripControlChars(query).trim().toLowerCase();
  const out: FilteredOnionSkinFrameEntry[] = [];
  for (let idx = 0; idx < frames.length; idx += 1) {
    const frame = frames[idx];
    const isHold = isHoldFrameAtIndex(frames, idx);
    if (filter === "drawing" && isHold) continue;
    if (filter === "hold" && !isHold) continue;
    const rawLabel = drawings[frame.drawingId]?.label ?? frame.label ?? `絵${idx + 1}`;
    const safeLabel = stripAbsolutePathsFromLabel(rawLabel) || `絵${idx + 1}`;
    if (q) {
      const compactLabel = safeLabel.replaceAll(" ", "").toLowerCase();
      const numText = `f${idx + 1}`;
      if (
        !safeLabel.toLowerCase().includes(q) &&
        !compactLabel.includes(q.replaceAll(" ", "")) &&
        !numText.includes(q)
      ) {
        continue;
      }
    }
    out.push({ frame, index: idx, isHold, drawingLabelJa: safeLabel });
  }
  return out;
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

export function buildOnionSkinExportPayload(input: {
  readonly enabled: boolean;
  readonly config: OnionSkinConfig;
  readonly pen: OnionSkinPenSettings;
  readonly activeSlotLabel: "案A" | "案B";
  readonly frames: readonly OnionSkinFrameSlot[];
  readonly drawings: Readonly<Record<string, OnionSkinDrawing>>;
  readonly customRecipes: readonly OnionSkinPresetRecipe[];
  readonly exportedAtIso?: string;
}): OnionSkinExportPayload {
  const cleanLabel = (s: string, max: number) => sanitizeText(s, max).value;
  return {
    schema: ONION_SKIN_EXPORT_SCHEMA,
    version: ONION_SKIN_EXPORT_VERSION,
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    activeSlotLabel: input.activeSlotLabel,
    onionEnabledLabelJa: input.enabled ? "ON（書き出し時は自動除外）" : "OFF",
    currentParams: extractOnionSkinPresetParams(input.config, input.pen),
    frameTotalCount: input.frames.length,
    frames: input.frames.map((frame, idx) => {
      const drawing = input.drawings[frame.drawingId];
      const isHold = isHoldFrameAtIndex(input.frames, idx);
      return {
        frameNumber: idx + 1,
        drawingLabelJa: cleanLabel(drawing?.label ?? frame.label ?? `絵${idx + 1}`, 40),
        kindLabelJa: isHold ? "止めコマ" : "作画コマ",
        baseStrokeCount: drawing?.baseStrokes.length ?? 0,
        addedStrokeCount: drawing?.strokes.length ?? 0,
      };
    }),
    recipes: input.customRecipes
      .filter((r) => !r.builtIn && !isBuiltInOnionSkinRecipeName(r.name))
      .map((r) => ({
        name: cleanLabel(r.name, 48),
        note: cleanLabel(r.note, 160),
        favorite: r.favorite === true,
        params: normalizeOnionSkinPresetParams(r.params).params,
      })),
  };
}

export function exportOnionSkinMarkdown(payload: OnionSkinExportPayload): string {
  const p = payload.currentParams;
  const lines: string[] = [
    "# オニオンスキン コマ進行表・透過設定集",
    "",
    `- 参照案: ${payload.activeSlotLabel}`,
    `- 透過表示: ${payload.onionEnabledLabelJa}`,
    `- 現在設定: ${formatOnionSkinParamsSummary(p)}（前色 ${p.beforeColor} / 次色 ${p.afterColor}）`,
    `- 出力日時: ${payload.exportedAtIso}`,
    "",
    `## 自作透過設定（${payload.recipes.length}件）`,
    "",
  ];
  if (payload.recipes.length === 0) {
    lines.push("- 登録なし");
  } else {
    for (const r of payload.recipes) {
      const star = r.favorite ? "★ " : "";
      lines.push(
        `- ${star}${r.name}: ${formatOnionSkinParamsSummary(r.params)}（前${r.params.beforeColor}/次${r.params.afterColor}）${r.note ? ` — ${r.note}` : ""}`,
      );
    }
  }
  lines.push(
    "",
    `## コマ進行表（${payload.frames.length} / ${payload.frameTotalCount} コマ）`,
    "",
    "| コマ | 絵名 | 種別 | 元絵線数 | 追記線数 |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const row of payload.frames) {
    lines.push(
      `| F${row.frameNumber} | ${row.drawingLabelJa} | ${row.kindLabelJa} | ${row.baseStrokeCount} | ${row.addedStrokeCount} |`,
    );
  }
  return lines.join("\n");
}

export function exportOnionSkinCsv(payload: OnionSkinExportPayload): string {
  const header = ["コマ", "絵名", "種別", "元絵線数", "追記線数", "参照案", "透過表示"]
    .map(escapeCsvCell)
    .join(",");
  const body = payload.frames.map((row) =>
    [
      `F${row.frameNumber}`,
      row.drawingLabelJa,
      row.kindLabelJa,
      row.baseStrokeCount,
      row.addedStrokeCount,
      payload.activeSlotLabel,
      payload.onionEnabledLabelJa,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  return `${CSV_UTF8_BOM}${[header, ...body].join("\n")}`;
}

export function exportOnionSkinJson(payload: OnionSkinExportPayload): string {
  return JSON.stringify(payload, null, 2);
}

export function exportOnionSkinByFormat(
  payload: OnionSkinExportPayload,
  format: OnionSkinExportFormat,
): string {
  switch (format) {
    case "csv":
      return exportOnionSkinCsv(payload);
    case "json":
      return exportOnionSkinJson(payload);
    default:
      return exportOnionSkinMarkdown(payload);
  }
}

function buildUniqueRecipeName(baseName: string, takenLower: Set<string>): string {
  const trimmed = baseName.slice(0, 40).trim() || "取込設定";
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

export function importOnionSkinJson(
  rawText: string,
  existingCustomRecipes: readonly OnionSkinPresetRecipe[],
  policy: OnionSkinDuplicatePolicy,
): OnionSkinJsonImportResult {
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
  if (obj.schema !== ONION_SKIN_EXPORT_SCHEMA || obj.version !== ONION_SKIN_EXPORT_VERSION) {
    return {
      ok: false,
      recipes: existingCustomRecipes,
      importedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      protectedCount: 0,
      adjustedCount: 0,
      messageJa: "オニオンスキン共有パックの形式と一致しません。",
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
      messageJa: "取り込み対象の自作設定一覧（recipes）が見つかりません。",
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
    const norm = normalizeOnionSkinPresetParams(rec.params);
    adjustedCount +=
      norm.adjustedCount + (nameClean.adjusted ? 1 : 0) + (noteClean.adjusted ? 1 : 0);

    const lower = nameClean.value.toLowerCase();
    const hitsBuiltIn = isBuiltInOnionSkinRecipeName(lower);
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
        : "取り込み対象の新しい設定はありませんでした。",
  };
}
