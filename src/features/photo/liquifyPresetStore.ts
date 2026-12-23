import {
  clampLiquifyIntensity,
  clampLiquifyRadius,
  clampLiquifyStrength,
  cloneLiquifyConfig,
  LIQUIFY_BRUSH_MODES,
  LIQUIFY_DEFAULT_INTENSITY,
  LIQUIFY_DEFAULT_RADIUS,
  LIQUIFY_DEFAULT_STRENGTH,
  LIQUIFY_MAX_STROKES,
  LIQUIFY_PRESETS,
  type LiquifyBrushMode,
  type LiquifyConfig,
  type LiquifyStroke,
} from "./liquifyWarpEngine";

export const LIQUIFY_PRESET_PACK_SCHEMA = "shitateya.liquifyPresetPack.v1" as const;
export const LIQUIFY_PRESETS_STORAGE_KEY = "shitateya.photo.liquifyPresets.v1" as const;
export const LIQUIFY_HISTORY_LIMIT = 50;
export const LIQUIFY_MAX_PRESETS = 100;
const MAX_NAME_LENGTH = 48;
const MAX_MEMO_LENGTH = 160;

export type LiquifyDuplicatePolicy = "skip" | "overwrite" | "rename";
export type LiquifyAbSlot = "a" | "b";

export interface LiquifyRecipeSettings {
  readonly mode: LiquifyBrushMode;
  readonly radius: number;
  readonly strength: number;
  readonly config: LiquifyConfig;
}

export interface LiquifyCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly settings: LiquifyRecipeSettings;
}

export interface LiquifyHistoryState {
  readonly past: readonly LiquifyRecipeSettings[];
  readonly present: LiquifyRecipeSettings;
  readonly future: readonly LiquifyRecipeSettings[];
}

export interface LiquifyAbCompareState {
  readonly activeSlot: LiquifyAbSlot;
  readonly slotA: LiquifyRecipeSettings;
  readonly slotB: LiquifyRecipeSettings | null;
}

export interface LiquifyExportStroke {
  readonly mode: LiquifyBrushMode;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly radius: number;
  readonly strength: number;
  readonly pinEdges: boolean;
}

export interface LiquifyExportPreset {
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly mode: LiquifyBrushMode;
  readonly radius: number;
  readonly strength: number;
  readonly intensity: number;
  readonly pinEdges: boolean;
  readonly strokes: readonly LiquifyExportStroke[];
}

export interface LiquifyExportResult {
  readonly ok: boolean;
  readonly json: string;
  readonly exportedCount: number;
  readonly message: string;
}

export interface LiquifyImportResult {
  readonly ok: boolean;
  readonly nextPresets: readonly LiquifyCustomPreset[];
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly message: string;
}

const VALID_MODES = new Set<LiquifyBrushMode>(LIQUIFY_BRUSH_MODES.map((m) => m.id));
const BUILT_IN_PRESET_LABELS = new Set<string>(LIQUIFY_PRESETS.map((p) => p.label));

let localSeq = 0;

function nextLocalKey(): string {
  localSeq += 1;
  return `custom_${Date.now().toString(36)}_${localSeq}`;
}

function nextImportedStrokeId(index: number): string {
  localSeq += 1;
  return `liq_${localSeq}_${index + 1}`;
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function stripControlChars(raw: string): string {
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

export function sanitizeLiquifyText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function sanitizeBrushMode(raw: unknown): LiquifyBrushMode {
  if (typeof raw === "string" && VALID_MODES.has(raw as LiquifyBrushMode)) {
    return raw as LiquifyBrushMode;
  }
  return "push";
}

function sanitizeImportedStroke(raw: unknown, index: number): LiquifyStroke | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.mode !== "string" || !VALID_MODES.has(obj.mode as LiquifyBrushMode)) {
    return null;
  }
  return {
    id: nextImportedStrokeId(index),
    mode: obj.mode as LiquifyBrushMode,
    x: roundTo(clampFinite(obj.x, 0.5, 0, 1), 4),
    y: roundTo(clampFinite(obj.y, 0.5, 0, 1), 4),
    dx: roundTo(clampFinite(obj.dx, 0, -0.5, 0.5), 4),
    dy: roundTo(clampFinite(obj.dy, 0, -0.5, 0.5), 4),
    radius: clampLiquifyRadius(clampFinite(obj.radius, LIQUIFY_DEFAULT_RADIUS, 0.04, 0.5)),
    strength: clampLiquifyStrength(clampFinite(obj.strength, LIQUIFY_DEFAULT_STRENGTH, 1, 100)),
    pinEdges: typeof obj.pinEdges === "boolean" ? obj.pinEdges : true,
  };
}

export function cloneLiquifySettings(settings: LiquifyRecipeSettings): LiquifyRecipeSettings {
  return {
    mode: sanitizeBrushMode(settings.mode),
    radius: clampLiquifyRadius(settings.radius),
    strength: clampLiquifyStrength(settings.strength),
    config: cloneLiquifyConfig(settings.config),
  };
}

/**
 * Applies settings onto the active layer while preserving the current bypass (`enabled`) state.
 */
export function applySettingsPreservingEnabled(
  target: LiquifyRecipeSettings,
  currentEnabled: boolean,
): LiquifyRecipeSettings {
  const cloned = cloneLiquifySettings(target);
  return {
    ...cloned,
    config: {
      ...cloned.config,
      enabled: currentEnabled,
    },
  };
}

function areStrokesEquivalent(a: readonly LiquifyStroke[], b: readonly LiquifyStroke[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const sa = a[i];
    const sb = b[i];
    if (
      sa.mode !== sb.mode ||
      Math.abs(sa.x - sb.x) > 1e-3 ||
      Math.abs(sa.y - sb.y) > 1e-3 ||
      Math.abs(sa.dx - sb.dx) > 1e-3 ||
      Math.abs(sa.dy - sb.dy) > 1e-3 ||
      Math.abs(sa.radius - sb.radius) > 1e-3 ||
      Math.abs(sa.strength - sb.strength) >= 1 ||
      Boolean(sa.pinEdges) !== Boolean(sb.pinEdges)
    ) {
      return false;
    }
  }
  return true;
}

export function areLiquifySettingsEquivalent(
  a: LiquifyRecipeSettings,
  b: LiquifyRecipeSettings,
): boolean {
  return countLiquifySettingsDiff(a, b) === 0;
}

/**
 * Counts meaningful parameter differences between two liquify adjustment drafts
 * (brush mode, radius, strength, overall intensity, edge pinning, stroke sequence).
 * Intentionally ignores `enabled` bypass flag and internal stroke IDs.
 */
export function countLiquifySettingsDiff(
  a: LiquifyRecipeSettings,
  b: LiquifyRecipeSettings,
): number {
  let diff = 0;
  if (a.mode !== b.mode) diff += 1;
  if (Math.abs(a.radius - b.radius) > 1e-3) diff += 1;
  if (Math.abs(a.strength - b.strength) >= 1) diff += 1;
  if (Math.abs(a.config.intensity - b.config.intensity) >= 1) diff += 1;
  if (Boolean(a.config.pinEdges) !== Boolean(b.config.pinEdges)) diff += 1;
  if (!areStrokesEquivalent(a.config.strokes, b.config.strokes)) diff += 1;
  return diff;
}

export function isBuiltInLiquifyPresetName(name: string): boolean {
  return BUILT_IN_PRESET_LABELS.has(sanitizeLiquifyText(name, MAX_NAME_LENGTH));
}

export function createLiquifyHistory(initial: LiquifyRecipeSettings): LiquifyHistoryState {
  return {
    past: [],
    present: cloneLiquifySettings(initial),
    future: [],
  };
}

export function pushLiquifyHistory(
  history: LiquifyHistoryState,
  next: LiquifyRecipeSettings,
  limit = LIQUIFY_HISTORY_LIMIT,
): LiquifyHistoryState {
  const clonedNext = cloneLiquifySettings(next);
  if (areLiquifySettingsEquivalent(history.present, clonedNext)) {
    return {
      past: history.past,
      present: clonedNext,
      future: history.future,
    };
  }
  const safeLimit = Math.max(1, Math.round(limit));
  const combinedPast = [...history.past, cloneLiquifySettings(history.present)];
  const trimmedPast =
    combinedPast.length > safeLimit
      ? combinedPast.slice(combinedPast.length - safeLimit)
      : combinedPast;
  return {
    past: trimmedPast,
    present: clonedNext,
    future: [],
  };
}

export function undoLiquifyHistory(
  history: LiquifyHistoryState,
): { history: LiquifyHistoryState; value: LiquifyRecipeSettings } | null {
  if (history.past.length === 0) return null;
  const previous = cloneLiquifySettings(history.past[history.past.length - 1]);
  return {
    history: {
      past: history.past.slice(0, -1),
      present: previous,
      future: [cloneLiquifySettings(history.present), ...history.future].slice(
        0,
        LIQUIFY_HISTORY_LIMIT,
      ),
    },
    value: previous,
  };
}

export function redoLiquifyHistory(
  history: LiquifyHistoryState,
): { history: LiquifyHistoryState; value: LiquifyRecipeSettings } | null {
  if (history.future.length === 0) return null;
  const next = cloneLiquifySettings(history.future[0]);
  return {
    history: {
      past: [...history.past, cloneLiquifySettings(history.present)].slice(-LIQUIFY_HISTORY_LIMIT),
      present: next,
      future: history.future.slice(1),
    },
    value: next,
  };
}

export function resolveUniquePresetName(
  baseName: string,
  existingNames: ReadonlySet<string>,
): string {
  const cleaned = sanitizeLiquifyText(baseName, MAX_NAME_LENGTH) || "ゆがみレシピ";
  if (!existingNames.has(cleaned.toLowerCase())) {
    return cleaned;
  }
  for (let n = 2; n <= 999; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${cleaned.slice(0, MAX_NAME_LENGTH - suffix.length)}${suffix}`;
    if (!existingNames.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${cleaned.slice(0, MAX_NAME_LENGTH - 4)} (別)`;
}

export function saveCustomLiquifyPreset(
  existing: readonly LiquifyCustomPreset[],
  input: {
    name: string;
    memo?: string;
    favorite?: boolean;
    settings: LiquifyRecipeSettings;
  },
): {
  ok: boolean;
  nextPresets: readonly LiquifyCustomPreset[];
  message: string;
  saved?: LiquifyCustomPreset;
} {
  const name = sanitizeLiquifyText(input.name, MAX_NAME_LENGTH);
  if (!name) {
    return {
      ok: false,
      nextPresets: existing,
      message: "レシピ名を入力してください。",
    };
  }
  if (isBuiltInLiquifyPresetName(name)) {
    return {
      ok: false,
      nextPresets: existing,
      message: "既定プリセットと同名のため保存できません。別の名前を付けてください。",
    };
  }
  const memo = sanitizeLiquifyText(input.memo ?? "", MAX_MEMO_LENGTH);
  const now = new Date().toISOString();
  const clonedSettings = applySettingsPreservingEnabled(input.settings, true);
  const matchIdx = existing.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());

  if (matchIdx >= 0) {
    const updated: LiquifyCustomPreset = {
      ...existing[matchIdx],
      name,
      memo,
      favorite: input.favorite ?? existing[matchIdx].favorite,
      updatedAt: now,
      settings: clonedSettings,
    };
    const nextPresets = existing.map((p, i) => (i === matchIdx ? updated : p));
    return {
      ok: true,
      nextPresets,
      saved: updated,
      message: `レシピ「${name}」を更新しました。`,
    };
  }

  if (existing.length >= LIQUIFY_MAX_PRESETS) {
    return {
      ok: false,
      nextPresets: existing,
      message: `自作レシピの上限（${LIQUIFY_MAX_PRESETS}件）に達しています。不要な項目を削除してください。`,
    };
  }

  const created: LiquifyCustomPreset = {
    id: nextLocalKey(),
    name,
    memo,
    favorite: Boolean(input.favorite),
    updatedAt: now,
    settings: clonedSettings,
  };
  return {
    ok: true,
    nextPresets: [created, ...existing],
    saved: created,
    message: `レシピ「${name}」を保存しました。`,
  };
}

export function toggleLiquifyPresetFavorite(
  presets: readonly LiquifyCustomPreset[],
  presetId: string,
): readonly LiquifyCustomPreset[] {
  return presets.map((p) =>
    p.id === presetId ? { ...p, favorite: !p.favorite, updatedAt: new Date().toISOString() } : p,
  );
}

export function deleteLiquifyPreset(
  presets: readonly LiquifyCustomPreset[],
  presetId: string,
): readonly LiquifyCustomPreset[] {
  return presets.filter((p) => p.id !== presetId);
}

export function filterAndSortLiquifyPresets(
  presets: readonly LiquifyCustomPreset[],
  options: { query: string; favoriteOnly: boolean },
): readonly LiquifyCustomPreset[] {
  const q = sanitizeLiquifyText(options.query, MAX_NAME_LENGTH).toLowerCase();
  const filtered = presets.filter((p) => {
    if (options.favoriteOnly && !p.favorite) return false;
    if (!q) return true;
    return p.name.toLowerCase().includes(q) || p.memo.toLowerCase().includes(q);
  });
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.name.localeCompare(b.name, "ja");
  });
}

function sanitizeStoredPresetEntry(raw: unknown): LiquifyCustomPreset | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const name = sanitizeLiquifyText(obj.name, MAX_NAME_LENGTH);
  if (!name || isBuiltInLiquifyPresetName(name)) return null;

  const nested =
    obj.settings && typeof obj.settings === "object"
      ? (obj.settings as Record<string, unknown>)
      : obj;
  const nestedConfig =
    nested.config && typeof nested.config === "object"
      ? (nested.config as Record<string, unknown>)
      : nested;

  const rawStrokes = Array.isArray(nestedConfig.strokes) ? nestedConfig.strokes : [];
  const strokes: LiquifyStroke[] = [];
  const strokeLimit = Math.min(rawStrokes.length, LIQUIFY_MAX_STROKES);
  for (let i = 0; i < strokeLimit; i += 1) {
    const clean = sanitizeImportedStroke(rawStrokes[i], i);
    if (clean) strokes.push(clean);
  }

  return {
    id: nextLocalKey(),
    name,
    memo: sanitizeLiquifyText(obj.memo, MAX_MEMO_LENGTH),
    favorite: Boolean(obj.favorite),
    updatedAt:
      typeof obj.updatedAt === "string" && obj.updatedAt.length > 0
        ? obj.updatedAt
        : new Date().toISOString(),
    settings: {
      mode: sanitizeBrushMode(nested.mode),
      radius: clampLiquifyRadius(clampFinite(nested.radius, LIQUIFY_DEFAULT_RADIUS, 0.04, 0.5)),
      strength: clampLiquifyStrength(
        clampFinite(nested.strength, LIQUIFY_DEFAULT_STRENGTH, 1, 100),
      ),
      config: {
        enabled: true,
        intensity: clampLiquifyIntensity(
          clampFinite(nestedConfig.intensity, LIQUIFY_DEFAULT_INTENSITY, 0, 100),
        ),
        pinEdges: typeof nestedConfig.pinEdges === "boolean" ? nestedConfig.pinEdges : true,
        strokes,
      },
    },
  };
}

/**
 * Exports custom liquify presets as clean JSON with zero internal identifiers.
 */
export function exportLiquifyPresetsJson(
  presets: readonly LiquifyCustomPreset[],
): LiquifyExportResult {
  if (presets.length === 0) {
    return {
      ok: false,
      json: "",
      exportedCount: 0,
      message: "保存済みの自作レシピが 0 件のため書き出せません。",
    };
  }
  const cleanPresets: LiquifyExportPreset[] = presets.map((p) => ({
    name: sanitizeLiquifyText(p.name, MAX_NAME_LENGTH),
    memo: sanitizeLiquifyText(p.memo, MAX_MEMO_LENGTH),
    favorite: Boolean(p.favorite),
    mode: sanitizeBrushMode(p.settings.mode),
    radius: clampLiquifyRadius(p.settings.radius),
    strength: clampLiquifyStrength(p.settings.strength),
    intensity: clampLiquifyIntensity(p.settings.config.intensity),
    pinEdges: Boolean(p.settings.config.pinEdges),
    strokes: p.settings.config.strokes.map((s) => ({
      mode: sanitizeBrushMode(s.mode),
      x: roundTo(clampFinite(s.x, 0.5, 0, 1), 4),
      y: roundTo(clampFinite(s.y, 0.5, 0, 1), 4),
      dx: roundTo(clampFinite(s.dx, 0, -0.5, 0.5), 4),
      dy: roundTo(clampFinite(s.dy, 0, -0.5, 0.5), 4),
      radius: clampLiquifyRadius(clampFinite(s.radius, LIQUIFY_DEFAULT_RADIUS, 0.04, 0.5)),
      strength: clampLiquifyStrength(clampFinite(s.strength, LIQUIFY_DEFAULT_STRENGTH, 1, 100)),
      pinEdges: Boolean(s.pinEdges),
    })),
  }));

  const payload = {
    schema: LIQUIFY_PRESET_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: cleanPresets,
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    exportedCount: cleanPresets.length,
    message: `共有データ（${cleanPresets.length}件・内部識別子なし）を書き出しました。`,
  };
}

/**
 * Safely imports a shared liquify preset JSON pack with duplicate policies,
 * numeric clamping, enum validation, control-character sanitization, and
 * malformed-input protection.
 */
export function importLiquifyPresetsJson(
  existing: readonly LiquifyCustomPreset[],
  rawText: string,
  policy: LiquifyDuplicatePolicy,
): LiquifyImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      nextPresets: existing,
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
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "JSON の形式が壊れているため読み込めませんでした。既存レシピは保持しています。",
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "設定パックの形式が正しくないため読み込めませんでした。",
    };
  }

  const doc = parsed as Record<string, unknown>;
  if (doc.schema !== LIQUIFY_PRESET_PACK_SCHEMA || !Array.isArray(doc.presets)) {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "ゆがみ補正の設定パック形式と一致しないため読み込みを中止しました。",
    };
  }

  const nextList = [...existing];
  const existingNames = new Set(nextList.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let skipped = 0;

  for (const rawItem of doc.presets.slice(0, LIQUIFY_MAX_PRESETS)) {
    const clean = sanitizeStoredPresetEntry(rawItem);
    if (!clean) {
      skipped += 1;
      continue;
    }

    const matchIdx = nextList.findIndex((p) => p.name.toLowerCase() === clean.name.toLowerCase());

    if (matchIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        nextList[matchIdx] = {
          ...clean,
          id: nextList[matchIdx].id,
          updatedAt: new Date().toISOString(),
        };
        overwritten += 1;
        continue;
      }
      const uniqueName = resolveUniquePresetName(clean.name, existingNames);
      existingNames.add(uniqueName.toLowerCase());
      if (nextList.length >= LIQUIFY_MAX_PRESETS) {
        skipped += 1;
        continue;
      }
      nextList.unshift({
        ...clean,
        name: uniqueName,
        updatedAt: new Date().toISOString(),
      });
      added += 1;
      continue;
    }

    if (nextList.length >= LIQUIFY_MAX_PRESETS) {
      skipped += 1;
      continue;
    }
    existingNames.add(clean.name.toLowerCase());
    nextList.unshift(clean);
    added += 1;
  }

  if (added === 0 && overwritten === 0 && skipped === 0) {
    return {
      ok: false,
      nextPresets: existing,
      added: 0,
      overwritten: 0,
      skipped: 0,
      message: "読み込めるレシピ項目が含まれていませんでした。",
    };
  }

  return {
    ok: true,
    nextPresets: nextList,
    added,
    overwritten,
    skipped,
    message: `読み込み完了: 追加 ${added}件・上書き ${overwritten}件・スキップ ${skipped}件`,
  };
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export function loadLiquifyPresetsFromStorage(storage: Storage | null = getDefaultStorage()): {
  presets: readonly LiquifyCustomPreset[];
  recovered: boolean;
} {
  if (!storage) return { presets: [], recovered: false };
  let raw: string | null = null;
  try {
    raw = storage.getItem(LIQUIFY_PRESETS_STORAGE_KEY);
  } catch {
    return { presets: [], recovered: false };
  }
  if (!raw) return { presets: [], recovered: false };

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { presets: [], recovered: true };
    }
    const clean: LiquifyCustomPreset[] = [];
    const seen = new Set<string>();
    for (const entry of parsed.slice(0, LIQUIFY_MAX_PRESETS)) {
      const sanitized = sanitizeStoredPresetEntry(entry);
      if (!sanitized) continue;
      const key = sanitized.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      clean.push(sanitized);
    }
    return { presets: clean, recovered: false };
  } catch {
    return { presets: [], recovered: true };
  }
}

export function saveLiquifyPresetsToStorage(
  presets: readonly LiquifyCustomPreset[],
  storage: Storage | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const serialized = presets.map((p) => ({
      name: p.name,
      memo: p.memo,
      favorite: p.favorite,
      updatedAt: p.updatedAt,
      mode: p.settings.mode,
      radius: p.settings.radius,
      strength: p.settings.strength,
      intensity: p.settings.config.intensity,
      pinEdges: p.settings.config.pinEdges,
      strokes: p.settings.config.strokes.map((s) => ({
        mode: s.mode,
        x: s.x,
        y: s.y,
        dx: s.dx,
        dy: s.dy,
        radius: s.radius,
        strength: s.strength,
        pinEdges: s.pinEdges,
      })),
    }));
    storage.setItem(LIQUIFY_PRESETS_STORAGE_KEY, JSON.stringify(serialized));
    return true;
  } catch {
    return false;
  }
}
