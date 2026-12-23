import type { CubicBezierCurve } from "./bezierMath";
import type {
  CreativePreset,
  PresetColorTemplate,
  PresetEffectTemplate,
  PresetMaskShape,
  PresetMaskTemplate,
  PresetParamValue,
  PresetSubtitleTemplate,
} from "./presetCatalog";

export const TUNER_RECIPE_PACK_SCHEMA = "shitateya.preset-tuner-recipe-pack" as const;
export const TUNER_RECIPE_PACK_VERSION = 1 as const;
export const MAX_TUNER_HISTORY = 50;
export const MAX_RECIPE_NAME_LENGTH = 48;
export const MAX_RECIPE_MEMO_LENGTH = 160;
export const MAX_CUSTOM_RECIPES = 100;
export const DEFAULT_TUNER_RECIPE_STORAGE_KEY = "shitateya.presets.tunerRecipes.v1";

export type TunerRecipeDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface PresetTunerSnapshot {
  readonly durationMs: number | null;
  readonly curve: CubicBezierCurve;
  readonly parameters: Record<string, PresetParamValue>;
  readonly effects: PresetEffectTemplate[];
  readonly colorGrade: PresetColorTemplate | null;
  readonly cropMask: PresetMaskTemplate | null;
  readonly subtitleStyle: PresetSubtitleTemplate | null;
  readonly keyframeCount: number;
}

export interface PresetTunerRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly snapshot: PresetTunerSnapshot;
  readonly updatedAt: string;
}

export interface PresetTunerHistory {
  readonly past: readonly PresetTunerSnapshot[];
  readonly present: PresetTunerSnapshot;
  readonly future: readonly PresetTunerSnapshot[];
}

export interface PresetTunerDiffItem {
  readonly key: string;
  readonly label: string;
  readonly valueA: string;
  readonly valueB: string;
  readonly changed: boolean;
}

export interface PresetTunerPackEntry {
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly snapshot: PresetTunerSnapshot;
}

export interface PresetTunerPackV1 {
  readonly schema: typeof TUNER_RECIPE_PACK_SCHEMA;
  readonly version: typeof TUNER_RECIPE_PACK_VERSION;
  readonly exportedAt: string;
  readonly recipes: readonly PresetTunerPackEntry[];
}

const VALID_MASK_SHAPES = new Set<PresetMaskShape>([
  "rectangle",
  "rounded_rect",
  "circle",
  "ellipse",
  "linear_gradient_fade",
]);

const VALID_SUBTITLE_POSITIONS = new Set<"top" | "center" | "bottom">(["top", "center", "bottom"]);

const INTERNAL_ID_PATTERN =
  /\b(?:builtin|macro|cut|ver|ann|wb|script|beat|scene|char|proj|preset|track|clip|node|layer)_[A-Za-z0-9_-]+\b/gi;
const LOCAL_PATH_PATTERN =
  /(?:\/(?:home|Users|tmp|var|etc|opt|mnt|Volumes)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;
const FORBIDDEN_EXPR_PATTERN = /(?:cubic-bezier\([^)]*\)|t\s*=\s*[\d.]+\s*→\s*y\s*=\s*[\d.]+)/gi;

export const DEFAULT_TUNER_CURVE: CubicBezierCurve = { x1: 0.25, y1: 0.1, x2: 0.25, y2: 1 };

export const BUILTIN_TUNER_RECIPES: readonly PresetTunerRecipe[] = [
  {
    id: "recipe-builtin-punch-zoom",
    name: "キビキビ強調ズーム",
    memo: "短尺 280ms・立ち上がりの鋭い注目演出向け基準",
    favorite: false,
    builtin: true,
    snapshot: {
      durationMs: 280,
      curve: { x1: 0.16, y1: 1.0, x2: 0.3, y2: 1.0 },
      parameters: {},
      effects: [],
      colorGrade: null,
      cropMask: null,
      subtitleStyle: null,
      keyframeCount: 0,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "recipe-builtin-soft-cinema",
    name: "やわらかシネマフェード",
    memo: "余韻を残す 900ms・映画的な場面転換向け基準",
    favorite: false,
    builtin: true,
    snapshot: {
      durationMs: 900,
      curve: { x1: 0.4, y1: 0.0, x2: 0.2, y2: 1.0 },
      parameters: {},
      effects: [],
      colorGrade: null,
      cropMask: null,
      subtitleStyle: null,
      keyframeCount: 0,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "recipe-builtin-sns-pop",
    name: "SNS短尺テロップ導入",
    memo: "縦型 420ms・弾む動きの冒頭掴み向け基準",
    favorite: false,
    builtin: true,
    snapshot: {
      durationMs: 420,
      curve: { x1: 0.22, y1: 1.25, x2: 0.36, y2: 1.0 },
      parameters: {},
      effects: [],
      colorGrade: null,
      cropMask: null,
      subtitleStyle: null,
      keyframeCount: 0,
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const BUILTIN_RECIPE_IDS = new Set(BUILTIN_TUNER_RECIPES.map((r) => r.id));

function getStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
  }
  return out;
}

export function sanitizeRecipeText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlChars(raw)
    .replace(LOCAL_PATH_PATTERN, "")
    .replace(INTERNAL_ID_PATTERN, "")
    .replace(FORBIDDEN_EXPR_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

export function hasLeakText(text: string): boolean {
  INTERNAL_ID_PATTERN.lastIndex = 0;
  LOCAL_PATH_PATTERN.lastIndex = 0;
  FORBIDDEN_EXPR_PATTERN.lastIndex = 0;
  return (
    INTERNAL_ID_PATTERN.test(text) ||
    LOCAL_PATH_PATTERN.test(text) ||
    FORBIDDEN_EXPR_PATTERN.test(text)
  );
}

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function sanitizeCurve(raw: unknown): CubicBezierCurve {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_TUNER_CURVE };
  const obj = raw as Record<string, unknown>;
  return {
    x1: round(clampFinite(obj.x1, 0, 1, DEFAULT_TUNER_CURVE.x1)),
    y1: round(clampFinite(obj.y1, -2, 2, DEFAULT_TUNER_CURVE.y1)),
    x2: round(clampFinite(obj.x2, 0, 1, DEFAULT_TUNER_CURVE.x2)),
    y2: round(clampFinite(obj.y2, -2, 2, DEFAULT_TUNER_CURVE.y2)),
  };
}

function sanitizeParamValue(raw: unknown): PresetParamValue | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  if (kind === "number") {
    const val = clampFinite(obj.value, -100000, 100000, 0);
    return { kind: "number", value: round(val, 4) };
  }
  if (kind === "range") {
    const min = clampFinite(obj.min, -100000, 100000, 0);
    const max = Math.max(min, clampFinite(obj.max, -100000, 100000, 1));
    const value = round(clampFinite(obj.value, min, max, min), 4);
    const step =
      typeof obj.step === "number" && Number.isFinite(obj.step) && obj.step > 0 ? obj.step : null;
    const unit = typeof obj.unit === "string" ? sanitizeRecipeText(obj.unit, 12) : null;
    return { kind: "range", value, min, max, step, unit };
  }
  if (kind === "color_hex") {
    const hex =
      typeof obj.value === "string" && /^#[0-9a-fA-F]{6}$/.test(obj.value.trim())
        ? obj.value.trim().toLowerCase()
        : "#ffffff";
    return { kind: "color_hex", value: hex };
  }
  if (kind === "bool") {
    return { kind: "bool", value: Boolean(obj.value) };
  }
  if (kind === "text") {
    const value = sanitizeRecipeText(obj.value, 64);
    const options = Array.isArray(obj.options)
      ? obj.options
          .map((opt) => sanitizeRecipeText(opt, 40))
          .filter((opt) => opt.length > 0)
          .slice(0, 24)
      : undefined;
    return options ? { kind: "text", value, options } : { kind: "text", value };
  }
  return null;
}

function sanitizeParameters(raw: unknown): Record<string, PresetParamValue> {
  const out: Record<string, PresetParamValue> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 32);
  for (const [key, val] of entries) {
    const safeKey = key.trim().slice(0, 48);
    if (!safeKey || safeKey === "__proto__" || safeKey === "constructor" || safeKey === "prototype")
      continue;
    const parsed = sanitizeParamValue(val);
    if (parsed) out[safeKey] = parsed;
  }
  return out;
}

function sanitizeEffect(raw: unknown): PresetEffectTemplate | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const kind = sanitizeRecipeText(obj.kind, 48);
  if (!kind) return null;
  const colorHex =
    typeof obj.color_hex === "string" && /^#[0-9a-fA-F]{6}$/.test(obj.color_hex.trim())
      ? obj.color_hex.trim().toLowerCase()
      : null;
  const secondary =
    typeof obj.secondary === "number" && Number.isFinite(obj.secondary)
      ? round(clampFinite(obj.secondary, -1000, 1000, 0), 3)
      : null;
  return {
    kind,
    enabled: obj.enabled !== false,
    intensity: round(clampFinite(obj.intensity, 0, 100, 0.5), 3),
    color_hex: colorHex,
    secondary,
    params: sanitizeParameters(obj.params),
  };
}

function sanitizeColorGrade(raw: unknown): PresetColorTemplate | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  return {
    exposure: round(clampFinite(obj.exposure, -3, 3, 0), 2),
    contrast: round(clampFinite(obj.contrast, -1, 1, 0), 2),
    highlights: round(clampFinite(obj.highlights, -1, 1, 0), 2),
    shadows: round(clampFinite(obj.shadows, -1, 1, 0), 2),
    saturation: round(clampFinite(obj.saturation, -1, 1, 0), 2),
    temperature: round(clampFinite(obj.temperature, -1, 1, 0), 2),
    tint: round(clampFinite(obj.tint, -1, 1, 0), 2),
  };
}

function sanitizeCropMask(raw: unknown): PresetMaskTemplate | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const shapeCandidate = obj.shape as PresetMaskShape;
  const shape: PresetMaskShape = VALID_MASK_SHAPES.has(shapeCandidate)
    ? shapeCandidate
    : "rectangle";
  return {
    shape,
    aspect_ratio:
      typeof obj.aspect_ratio === "string" ? sanitizeRecipeText(obj.aspect_ratio, 16) : null,
    x: round(clampFinite(obj.x, 0, 1, 0.5), 3),
    y: round(clampFinite(obj.y, 0, 1, 0.5), 3),
    width: round(clampFinite(obj.width, 0.01, 1, 1), 3),
    height: round(clampFinite(obj.height, 0.01, 1, 1), 3),
    corner_radius: round(clampFinite(obj.corner_radius, 0, 0.5, 0), 3),
    feather: round(clampFinite(obj.feather, 0, 1, 0), 3),
    gradient_angle_deg: round(clampFinite(obj.gradient_angle_deg, -360, 360, 0), 1),
    invert: Boolean(obj.invert),
    fit_cover: Boolean(obj.fit_cover),
  };
}

function sanitizeSubtitleStyle(raw: unknown): PresetSubtitleTemplate | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const positionCandidate = obj.position as "top" | "center" | "bottom";
  const position: "top" | "center" | "bottom" = VALID_SUBTITLE_POSITIONS.has(positionCandidate)
    ? positionCandidate
    : "bottom";
  const sanitizeHex = (v: unknown, fb: string) =>
    typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toLowerCase() : fb;
  return {
    font_family: sanitizeRecipeText(obj.font_family, 48) || "sans-serif",
    font_size: Math.round(clampFinite(obj.font_size, 14, 160, 48)),
    font_weight: Math.round(clampFinite(obj.font_weight, 100, 900, 700)),
    color_hex: sanitizeHex(obj.color_hex, "#ffffff"),
    outline_color_hex: sanitizeHex(obj.outline_color_hex, "#000000"),
    outline_width: round(clampFinite(obj.outline_width, 0, 24, 2), 1),
    background_hex: sanitizeHex(obj.background_hex, "#000000"),
    background_opacity: round(clampFinite(obj.background_opacity, 0, 1, 0), 2),
    position,
    offset_x: round(clampFinite(obj.offset_x, -2000, 2000, 0), 1),
    offset_y: round(clampFinite(obj.offset_y, -2000, 2000, 0), 1),
    letter_spacing: round(clampFinite(obj.letter_spacing, -10, 40, 0), 1),
    animation: sanitizeRecipeText(obj.animation, 24) || "none",
  };
}

export function sanitizeTunerSnapshot(raw: unknown): PresetTunerSnapshot {
  if (!raw || typeof raw !== "object") {
    return {
      durationMs: null,
      curve: { ...DEFAULT_TUNER_CURVE },
      parameters: {},
      effects: [],
      colorGrade: null,
      cropMask: null,
      subtitleStyle: null,
      keyframeCount: 0,
    };
  }
  const obj = raw as Record<string, unknown>;
  const durationMs =
    obj.durationMs === null || obj.durationMs === undefined
      ? null
      : Math.round(clampFinite(obj.durationMs, 80, 5000, 500));
  const effects: PresetEffectTemplate[] = [];
  if (Array.isArray(obj.effects)) {
    for (const item of obj.effects.slice(0, 16)) {
      const sanitized = sanitizeEffect(item);
      if (sanitized) effects.push(sanitized);
    }
  }
  const keyframeCount = Math.round(clampFinite(obj.keyframeCount, 0, 200, 0));
  return {
    durationMs,
    curve: sanitizeCurve(obj.curve),
    parameters: sanitizeParameters(obj.parameters),
    effects,
    colorGrade: sanitizeColorGrade(obj.colorGrade),
    cropMask: sanitizeCropMask(obj.cropMask),
    subtitleStyle: sanitizeSubtitleStyle(obj.subtitleStyle),
    keyframeCount,
  };
}

export function snapshotFromPreset(preset: CreativePreset): PresetTunerSnapshot {
  return sanitizeTunerSnapshot({
    durationMs: preset.duration_ms,
    curve: preset.curve,
    parameters: preset.parameters,
    effects: preset.effects,
    colorGrade: preset.color_grade,
    cropMask: preset.crop_mask,
    subtitleStyle: preset.subtitle_style,
    keyframeCount: preset.keyframes.length,
  });
}

function stableSignature(snapshot: PresetTunerSnapshot): string {
  const sortedParams = Object.keys(snapshot.parameters)
    .sort()
    .map((k) => [k, snapshot.parameters[k]]);
  return JSON.stringify({
    d: snapshot.durationMs,
    c: snapshot.curve,
    p: sortedParams,
    e: snapshot.effects,
    g: snapshot.colorGrade,
    m: snapshot.cropMask,
    s: snapshot.subtitleStyle,
    k: snapshot.keyframeCount,
  });
}

export function tunerSnapshotsEqual(a: PresetTunerSnapshot, b: PresetTunerSnapshot): boolean {
  return stableSignature(a) === stableSignature(b);
}

interface StoredRecipesPayload {
  readonly version: 1;
  readonly favoriteIds: readonly string[];
  readonly custom: readonly PresetTunerRecipe[];
}

function mergeBuiltinsAndCustom(
  customList: readonly PresetTunerRecipe[],
  favoriteIds: ReadonlySet<string>,
): PresetTunerRecipe[] {
  const builtins = BUILTIN_TUNER_RECIPES.map((r) => ({
    ...r,
    snapshot: sanitizeTunerSnapshot(r.snapshot),
    favorite: favoriteIds.has(r.id),
    builtin: true,
  }));
  const seen = new Set<string>(BUILTIN_RECIPE_IDS);
  const custom: PresetTunerRecipe[] = [];
  for (const item of customList) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    custom.push({
      ...item,
      snapshot: sanitizeTunerSnapshot(item.snapshot),
      favorite: favoriteIds.has(item.id) || item.favorite,
      builtin: false,
    });
  }
  return [...builtins, ...custom];
}

function generateRecipeId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  while (existingIds.has(`rcp-${Date.now().toString(36)}-${seq}`)) seq += 1;
  return `rcp-${Date.now().toString(36)}-${seq}`;
}

export function loadTunerRecipes(
  storageKey = DEFAULT_TUNER_RECIPE_STORAGE_KEY,
  explicitStorage?: Storage | null,
): PresetTunerRecipe[] {
  const storage = getStorage(explicitStorage);
  if (!storage) return mergeBuiltinsAndCustom([], new Set());
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return mergeBuiltinsAndCustom([], new Set());
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return mergeBuiltinsAndCustom([], new Set());
    const obj = parsed as Record<string, unknown>;
    const favoriteIds = new Set<string>();
    if (Array.isArray(obj.favoriteIds)) {
      for (const id of obj.favoriteIds) {
        if (typeof id === "string" && id.trim().length > 0 && id.length <= 80) {
          favoriteIds.add(id.trim());
        }
      }
    }
    const custom: PresetTunerRecipe[] = [];
    if (Array.isArray(obj.custom)) {
      for (const entry of obj.custom) {
        if (custom.length >= MAX_CUSTOM_RECIPES) break;
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id || BUILTIN_RECIPE_IDS.has(id) || id.length > 80) continue;
        const name = sanitizeRecipeText(rec.name, MAX_RECIPE_NAME_LENGTH);
        if (!name) continue;
        custom.push({
          id,
          name,
          memo: sanitizeRecipeText(rec.memo, MAX_RECIPE_MEMO_LENGTH),
          favorite: Boolean(rec.favorite) || favoriteIds.has(id),
          builtin: false,
          snapshot: sanitizeTunerSnapshot(rec.snapshot),
          updatedAt:
            typeof rec.updatedAt === "string" && rec.updatedAt.trim()
              ? rec.updatedAt.trim()
              : new Date(0).toISOString(),
        });
      }
    }
    return mergeBuiltinsAndCustom(custom, favoriteIds);
  } catch {
    return mergeBuiltinsAndCustom([], new Set());
  }
}

export function saveTunerRecipes(
  recipes: readonly PresetTunerRecipe[],
  storageKey = DEFAULT_TUNER_RECIPE_STORAGE_KEY,
  explicitStorage?: Storage | null,
): void {
  const storage = getStorage(explicitStorage);
  if (!storage) return;
  const payload: StoredRecipesPayload = {
    version: 1,
    favoriteIds: recipes.filter((r) => r.favorite).map((r) => r.id),
    custom: recipes
      .filter((r) => !r.builtin && !BUILTIN_RECIPE_IDS.has(r.id))
      .slice(0, MAX_CUSTOM_RECIPES)
      .map((r) => ({
        ...r,
        name: sanitizeRecipeText(r.name, MAX_RECIPE_NAME_LENGTH),
        memo: sanitizeRecipeText(r.memo, MAX_RECIPE_MEMO_LENGTH),
        snapshot: sanitizeTunerSnapshot(r.snapshot),
        builtin: false,
      })),
  };
  try {
    storage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
}

export function saveCustomTunerRecipe(
  recipes: readonly PresetTunerRecipe[],
  input: {
    name: string;
    memo?: string;
    favorite?: boolean;
    snapshot: PresetTunerSnapshot;
  },
): {
  recipes: PresetTunerRecipe[];
  saved: PresetTunerRecipe | null;
  error?: string;
} {
  const name = sanitizeRecipeText(input.name, MAX_RECIPE_NAME_LENGTH);
  if (!name) {
    return {
      recipes: [...recipes],
      saved: null,
      error: "レシピ名を入力してください",
    };
  }
  const memo = sanitizeRecipeText(input.memo ?? "", MAX_RECIPE_MEMO_LENGTH);
  const snapshot = sanitizeTunerSnapshot(input.snapshot);
  const now = new Date().toISOString();

  const matchingCustom = recipes.find(
    (r) => !r.builtin && r.name.toLowerCase() === name.toLowerCase(),
  );
  if (matchingCustom) {
    const updated: PresetTunerRecipe = {
      ...matchingCustom,
      name,
      memo,
      favorite: input.favorite ?? matchingCustom.favorite,
      snapshot,
      updatedAt: now,
    };
    return {
      recipes: recipes.map((r) => (r.id === matchingCustom.id ? updated : r)),
      saved: updated,
    };
  }

  const customCount = recipes.filter((r) => !r.builtin).length;
  if (customCount >= MAX_CUSTOM_RECIPES) {
    return {
      recipes: [...recipes],
      saved: null,
      error: `独自レシピは最大 ${MAX_CUSTOM_RECIPES} 件まで保存できます`,
    };
  }

  const created: PresetTunerRecipe = {
    id: generateRecipeId(new Set(recipes.map((r) => r.id))),
    name,
    memo,
    favorite: Boolean(input.favorite),
    builtin: false,
    snapshot,
    updatedAt: now,
  };
  return {
    recipes: [...recipes, created],
    saved: created,
  };
}

export function deleteCustomTunerRecipe(
  recipes: readonly PresetTunerRecipe[],
  id: string,
): {
  recipes: PresetTunerRecipe[];
  deleted: boolean;
  error?: string;
} {
  const target = recipes.find((r) => r.id === id);
  if (!target) {
    return { recipes: [...recipes], deleted: false, error: "対象のレシピが見つかりません" };
  }
  if (target.builtin || BUILTIN_RECIPE_IDS.has(target.id)) {
    return {
      recipes: [...recipes],
      deleted: false,
      error: "標準の調整見本は削除保護されています",
    };
  }
  return {
    recipes: recipes.filter((r) => r.id !== id),
    deleted: true,
  };
}

export function toggleTunerRecipeFavorite(
  recipes: readonly PresetTunerRecipe[],
  id: string,
): PresetTunerRecipe[] {
  return recipes.map((r) => (r.id === id ? { ...r, favorite: !r.favorite } : r));
}

export function filterAndSortTunerRecipes(
  recipes: readonly PresetTunerRecipe[],
  query: string,
): PresetTunerRecipe[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? recipes.filter((r) => r.name.toLowerCase().includes(q) || r.memo.toLowerCase().includes(q))
    : [...recipes];
  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    return a.name.localeCompare(b.name, "ja");
  });
}

export function createTunerHistory(initial: PresetTunerSnapshot): PresetTunerHistory {
  return {
    past: [],
    present: sanitizeTunerSnapshot(initial),
    future: [],
  };
}

export function pushTunerHistory(
  history: PresetTunerHistory,
  nextRaw: PresetTunerSnapshot,
): PresetTunerHistory {
  const next = sanitizeTunerSnapshot(nextRaw);
  if (tunerSnapshotsEqual(history.present, next)) return history;
  const nextPast = [...history.past, history.present];
  return {
    past:
      nextPast.length > MAX_TUNER_HISTORY
        ? nextPast.slice(nextPast.length - MAX_TUNER_HISTORY)
        : nextPast,
    present: next,
    future: [],
  };
}

export function undoTunerHistory(history: PresetTunerHistory): PresetTunerHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_TUNER_HISTORY),
  };
}

export function redoTunerHistory(history: PresetTunerHistory): PresetTunerHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present].slice(-MAX_TUNER_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

export function formatCurveSummaryJa(curve: CubicBezierCurve): string {
  return `始(${curve.x1.toFixed(2)}, ${curve.y1.toFixed(2)}) 終(${curve.x2.toFixed(2)}, ${curve.y2.toFixed(2)})`;
}

export function compareTunerSnapshots(
  a: PresetTunerSnapshot,
  b: PresetTunerSnapshot,
): {
  diffCount: number;
  items: PresetTunerDiffItem[];
} {
  const paramA = JSON.stringify(
    Object.keys(a.parameters)
      .sort()
      .map((k) => [k, a.parameters[k]]),
  );
  const paramB = JSON.stringify(
    Object.keys(b.parameters)
      .sort()
      .map((k) => [k, b.parameters[k]]),
  );
  const effSigA = a.effects.map((e) => `${e.kind}:${e.enabled ? 1 : 0}:${e.intensity}`).join(",");
  const effSigB = b.effects.map((e) => `${e.kind}:${e.enabled ? 1 : 0}:${e.intensity}`).join(",");

  const items: PresetTunerDiffItem[] = [
    {
      key: "durationMs",
      label: "尺",
      valueA: a.durationMs === null ? "未指定" : `${a.durationMs}ms`,
      valueB: b.durationMs === null ? "未指定" : `${b.durationMs}ms`,
      changed: a.durationMs !== b.durationMs,
    },
    {
      key: "curve",
      label: "加減速制御点",
      valueA: formatCurveSummaryJa(a.curve),
      valueB: formatCurveSummaryJa(b.curve),
      changed: formatCurveSummaryJa(a.curve) !== formatCurveSummaryJa(b.curve),
    },
    {
      key: "parameters",
      label: "分解パラメータ",
      valueA: `${Object.keys(a.parameters).length}項目`,
      valueB: `${Object.keys(b.parameters).length}項目`,
      changed: paramA !== paramB,
    },
    {
      key: "effects",
      label: "エフェクト段",
      valueA: `${a.effects.length}段`,
      valueB: `${b.effects.length}段`,
      changed: effSigA !== effSigB,
    },
    {
      key: "colorGrade",
      label: "色調グレード",
      valueA: a.colorGrade ? `露出${a.colorGrade.exposure}` : "なし",
      valueB: b.colorGrade ? `露出${b.colorGrade.exposure}` : "なし",
      changed: JSON.stringify(a.colorGrade) !== JSON.stringify(b.colorGrade),
    },
    {
      key: "cropMask",
      label: "マスク構成",
      valueA: a.cropMask ? `角丸${a.cropMask.corner_radius}` : "なし",
      valueB: b.cropMask ? `角丸${b.cropMask.corner_radius}` : "なし",
      changed: JSON.stringify(a.cropMask) !== JSON.stringify(b.cropMask),
    },
    {
      key: "subtitleStyle",
      label: "字幕スタイル",
      valueA: a.subtitleStyle ? `${a.subtitleStyle.font_size}px` : "なし",
      valueB: b.subtitleStyle ? `${b.subtitleStyle.font_size}px` : "なし",
      changed: JSON.stringify(a.subtitleStyle) !== JSON.stringify(b.subtitleStyle),
    },
    {
      key: "keyframeCount",
      label: "キーフレーム",
      valueA: `${a.keyframeCount}点`,
      valueB: `${b.keyframeCount}点`,
      changed: a.keyframeCount !== b.keyframeCount,
    },
  ];
  return {
    diffCount: items.filter((item) => item.changed).length,
    items,
  };
}

export function sanitizeCsvFormulaCell(raw: string): string {
  if (/^[\t\r=+\-@]/.test(raw)) return `'${raw}`;
  return raw;
}

function escapeCsvCell(raw: string | number): string {
  const safe = sanitizeCsvFormulaCell(String(raw));
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

function escapeMdCell(raw: string | number): string {
  return sanitizeRecipeText(String(raw), 160).replaceAll("|", "\\|");
}

export function exportTunerSpecMarkdown(
  presetName: string,
  categoryLabel: string,
  snapshot: PresetTunerSnapshot,
  recipes: readonly PresetTunerRecipe[],
): string {
  const safeName = sanitizeRecipeText(presetName, 60) || "調整中プリセット";
  const safeCat = sanitizeRecipeText(categoryLabel, 32) || "未分類";
  const lines = [
    "# プリセット演出調整仕様書",
    "",
    "| 項目 | 設定値 |",
    "| --- | --- |",
    `| プリセット名 | ${escapeMdCell(safeName)} |`,
    `| 分類 | ${escapeMdCell(safeCat)} |`,
    `| 尺 | ${snapshot.durationMs === null ? "未指定" : `${snapshot.durationMs} ms`} |`,
    `| 加減速制御点 | ${formatCurveSummaryJa(snapshot.curve)} |`,
    `| 分解パラメータ数 | ${Object.keys(snapshot.parameters).length} |`,
    `| 構成エフェクト段数 | ${snapshot.effects.length} |`,
    `| キーフレーム点数 | ${snapshot.keyframeCount} |`,
    "",
    "## 保存済み独自調整レシピ",
    "",
  ];
  const customs = recipes.filter((r) => !r.builtin);
  if (customs.length === 0) {
    lines.push("保存済みの独自調整レシピはありません。");
  } else {
    lines.push(
      "| お気に入り | レシピ名 | 尺 | 制御点 | メモ |",
      "| --- | --- | ---: | --- | --- |",
    );
    for (const r of customs) {
      lines.push(
        `| ${r.favorite ? "★" : "-"} | ${escapeMdCell(r.name)} | ${r.snapshot.durationMs === null ? "未指定" : `${r.snapshot.durationMs}ms`} | ${formatCurveSummaryJa(r.snapshot.curve)} | ${escapeMdCell(r.memo || "-")} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportTunerSpecCsv(
  presetName: string,
  categoryLabel: string,
  snapshot: PresetTunerSnapshot,
  recipes: readonly PresetTunerRecipe[],
): string {
  const header = [
    "種別",
    "名称",
    "分類またはメモ",
    "お気に入り",
    "尺(ms)",
    "制御点",
    "パラメータ数",
    "エフェクト段数",
  ];
  const rows: (string | number)[][] = [
    header,
    [
      "現行調整",
      sanitizeRecipeText(presetName, 60) || "調整中プリセット",
      sanitizeRecipeText(categoryLabel, 32) || "未分類",
      "-",
      snapshot.durationMs === null ? "未指定" : snapshot.durationMs,
      formatCurveSummaryJa(snapshot.curve),
      Object.keys(snapshot.parameters).length,
      snapshot.effects.length,
    ],
  ];
  for (const r of recipes.filter((item) => !item.builtin)) {
    rows.push([
      "独自レシピ",
      r.name,
      r.memo || "-",
      r.favorite ? "★" : "-",
      r.snapshot.durationMs === null ? "未指定" : r.snapshot.durationMs,
      formatCurveSummaryJa(r.snapshot.curve),
      Object.keys(r.snapshot.parameters).length,
      r.snapshot.effects.length,
    ]);
  }
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}

export function exportTunerRecipePackJson(recipes: readonly PresetTunerRecipe[]): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const customEntries: PresetTunerPackEntry[] = recipes
    .filter((r) => !r.builtin && !BUILTIN_RECIPE_IDS.has(r.id))
    .map((r) => ({
      name: sanitizeRecipeText(r.name, MAX_RECIPE_NAME_LENGTH),
      memo: sanitizeRecipeText(r.memo, MAX_RECIPE_MEMO_LENGTH),
      favorite: Boolean(r.favorite),
      snapshot: sanitizeTunerSnapshot(r.snapshot),
    }))
    .filter((entry) => entry.name.length > 0);
  const pack: PresetTunerPackV1 = {
    schema: TUNER_RECIPE_PACK_SCHEMA,
    version: TUNER_RECIPE_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    recipes: customEntries,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: customEntries.length,
    warning:
      customEntries.length === 0
        ? "独自レシピが 0 件のため空のレシピパックになります。先にレシピを保存してください。"
        : null,
  };
}

function makeRenamedRecipeName(baseName: string, usedLower: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${baseName.slice(0, Math.max(1, MAX_RECIPE_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${baseName.slice(0, MAX_RECIPE_NAME_LENGTH - 4)} (取込)`;
}

export function importTunerRecipePackJson(
  rawJson: string,
  existingRecipes: readonly PresetTunerRecipe[],
  policy: TunerRecipeDuplicatePolicy,
): {
  ok: boolean;
  recipes: PresetTunerRecipe[];
  imported: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  error?: string;
} {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "取り込む JSON を入力してください",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      recipes: [...existingRecipes],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "JSON の形式が正しくありません",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      recipes: [...existingRecipes],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "レシピパックの構造が正しくありません",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== TUNER_RECIPE_PACK_SCHEMA) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していないレシピパック形式です",
    };
  }
  if (obj.version !== TUNER_RECIPE_PACK_VERSION) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していないレシピパックのバージョンです",
    };
  }
  if (!Array.isArray(obj.recipes)) {
    return {
      ok: false,
      recipes: [...existingRecipes],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "レシピ一覧が不正です",
    };
  }

  let next = [...existingRecipes];
  const usedIds = new Set(next.map((r) => r.id));
  const usedNamesLower = new Set(next.map((r) => r.name.toLowerCase()));
  let imported = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const rawEntry of obj.recipes) {
    if (!rawEntry || typeof rawEntry !== "object") {
      skipped += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const name = sanitizeRecipeText(entry.name, MAX_RECIPE_NAME_LENGTH);
    if (!name) {
      skipped += 1;
      continue;
    }
    const memo = sanitizeRecipeText(entry.memo, MAX_RECIPE_MEMO_LENGTH);
    const snapshot = sanitizeTunerSnapshot(entry.snapshot);
    const favorite = Boolean(entry.favorite);

    const existingIdx = next.findIndex((r) => r.name.toLowerCase() === name.toLowerCase());
    if (existingIdx >= 0) {
      const existing = next[existingIdx];
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite" && !existing.builtin) {
        next[existingIdx] = { ...existing, name, memo, favorite, snapshot, updatedAt: now };
        overwritten += 1;
        continue;
      }
      if (next.filter((r) => !r.builtin).length >= MAX_CUSTOM_RECIPES) {
        skipped += 1;
        continue;
      }
      const newName = makeRenamedRecipeName(name, usedNamesLower);
      const newId = generateRecipeId(usedIds);
      usedIds.add(newId);
      usedNamesLower.add(newName.toLowerCase());
      next = [
        ...next,
        { id: newId, name: newName, memo, favorite, builtin: false, snapshot, updatedAt: now },
      ];
      renamed += 1;
      continue;
    }

    if (next.filter((r) => !r.builtin).length >= MAX_CUSTOM_RECIPES) {
      skipped += 1;
      continue;
    }
    const newId = generateRecipeId(usedIds);
    usedIds.add(newId);
    usedNamesLower.add(name.toLowerCase());
    next = [...next, { id: newId, name, memo, favorite, builtin: false, snapshot, updatedAt: now }];
    imported += 1;
  }

  return {
    ok: true,
    recipes: next,
    imported,
    overwritten,
    renamed,
    skipped,
  };
}
