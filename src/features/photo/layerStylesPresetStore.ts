import {
  cloneLayerStyleConfig,
  createDefaultLayerStyleConfig,
  LAYER_STYLE_PRESETS,
  type LayerBevelStyle,
  type LayerStrokePosition,
  type LayerStyleBlendMode,
  type LayerStyleConfig,
  type LayerStyleKey,
} from "./layerStylesEngine";

export const CUSTOM_LAYER_STYLES_STORAGE_KEY = "shitateya.photo.customLayerStyles.v1";
export const FAVORITE_LAYER_STYLES_STORAGE_KEY = "shitateya.photo.favoriteLayerStyles.v1";
export const LAYER_STYLE_PACK_FORMAT = "shitateya-layer-styles";
export const LAYER_STYLE_PACK_VERSION = 1;

export const MIN_SCALE_EFFECTS_PCT = 25;
export const MAX_SCALE_EFFECTS_PCT = 400;

export const ALL_LAYER_STYLE_KEYS: readonly LayerStyleKey[] = [
  "dropShadow",
  "stroke",
  "outerGlow",
  "colorOverlay",
  "gradientOverlay",
  "bevelEmboss",
];

export interface CustomLayerStylePreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
  readonly config: LayerStyleConfig;
}

const VALID_BLEND_MODES = new Set<LayerStyleBlendMode>(["normal", "multiply", "screen", "overlay"]);
const VALID_STROKE_POSITIONS = new Set<LayerStrokePosition>(["outside", "center", "inside"]);
const VALID_BEVEL_STYLES = new Set<LayerBevelStyle>(["inner", "outer", "emboss"]);
const BUILTIN_IDS = new Set<string>(LAYER_STYLE_PRESETS.map((p) => p.id));

function normalizedName(value: string): string {
  return value.trim().toLowerCase();
}

function getBuiltinNormalizedNames(): Set<string> {
  return new Set(LAYER_STYLE_PRESETS.map((p) => normalizedName(p.label)));
}

function clampFinite(raw: unknown, fallback: number, min: number, max: number): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function sanitizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates and clamps every field of a LayerStyleConfig from untrusted JSON/storage. */
export function sanitizeLayerStyleConfig(raw: unknown): LayerStyleConfig | null {
  if (!isObject(raw)) return null;
  const base = createDefaultLayerStyleConfig();

  const ds = isObject(raw.dropShadow) ? raw.dropShadow : null;
  const st = isObject(raw.stroke) ? raw.stroke : null;
  const og = isObject(raw.outerGlow) ? raw.outerGlow : null;
  const co = isObject(raw.colorOverlay) ? raw.colorOverlay : null;
  const go = isObject(raw.gradientOverlay) ? raw.gradientOverlay : null;
  const be = isObject(raw.bevelEmboss) ? raw.bevelEmboss : null;

  if (!ds && !st && !og && !co && !go && !be) return null;

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
    dropShadow: {
      enabled: ds && typeof ds.enabled === "boolean" ? ds.enabled : base.dropShadow.enabled,
      colorHex: sanitizeHex(ds?.colorHex, base.dropShadow.colorHex),
      opacity: clampFinite(ds?.opacity, base.dropShadow.opacity, 0, 1),
      angleDeg: Math.round(clampFinite(ds?.angleDeg, base.dropShadow.angleDeg, -180, 180)),
      distancePx: Math.round(clampFinite(ds?.distancePx, base.dropShadow.distancePx, 0, 128)),
      spreadPct: Math.round(clampFinite(ds?.spreadPct, base.dropShadow.spreadPct, 0, 100)),
      blurPx: Math.round(clampFinite(ds?.blurPx, base.dropShadow.blurPx, 0, 128)),
    },
    stroke: {
      enabled: st && typeof st.enabled === "boolean" ? st.enabled : base.stroke.enabled,
      colorHex: sanitizeHex(st?.colorHex, base.stroke.colorHex),
      opacity: clampFinite(st?.opacity, base.stroke.opacity, 0, 1),
      sizePx: Math.round(clampFinite(st?.sizePx, base.stroke.sizePx, 1, 64)),
      position:
        st &&
        typeof st.position === "string" &&
        VALID_STROKE_POSITIONS.has(st.position as LayerStrokePosition)
          ? (st.position as LayerStrokePosition)
          : base.stroke.position,
    },
    outerGlow: {
      enabled: og && typeof og.enabled === "boolean" ? og.enabled : base.outerGlow.enabled,
      colorHex: sanitizeHex(og?.colorHex, base.outerGlow.colorHex),
      opacity: clampFinite(og?.opacity, base.outerGlow.opacity, 0, 1),
      spreadPct: Math.round(clampFinite(og?.spreadPct, base.outerGlow.spreadPct, 0, 100)),
      blurPx: Math.round(clampFinite(og?.blurPx, base.outerGlow.blurPx, 0, 128)),
    },
    colorOverlay: {
      enabled: co && typeof co.enabled === "boolean" ? co.enabled : base.colorOverlay.enabled,
      colorHex: sanitizeHex(co?.colorHex, base.colorOverlay.colorHex),
      opacity: clampFinite(co?.opacity, base.colorOverlay.opacity, 0, 1),
      blendMode:
        co &&
        typeof co.blendMode === "string" &&
        VALID_BLEND_MODES.has(co.blendMode as LayerStyleBlendMode)
          ? (co.blendMode as LayerStyleBlendMode)
          : base.colorOverlay.blendMode,
    },
    gradientOverlay: {
      enabled: go && typeof go.enabled === "boolean" ? go.enabled : base.gradientOverlay.enabled,
      startHex: sanitizeHex(go?.startHex, base.gradientOverlay.startHex),
      endHex: sanitizeHex(go?.endHex, base.gradientOverlay.endHex),
      angleDeg: Math.round(clampFinite(go?.angleDeg, base.gradientOverlay.angleDeg, -180, 180)),
      opacity: clampFinite(go?.opacity, base.gradientOverlay.opacity, 0, 1),
      blendMode:
        go &&
        typeof go.blendMode === "string" &&
        VALID_BLEND_MODES.has(go.blendMode as LayerStyleBlendMode)
          ? (go.blendMode as LayerStyleBlendMode)
          : base.gradientOverlay.blendMode,
    },
    bevelEmboss: {
      enabled: be && typeof be.enabled === "boolean" ? be.enabled : base.bevelEmboss.enabled,
      depthPx: Math.round(clampFinite(be?.depthPx, base.bevelEmboss.depthPx, 1, 48)),
      angleDeg: Math.round(clampFinite(be?.angleDeg, base.bevelEmboss.angleDeg, -180, 180)),
      highlightOpacity: clampFinite(be?.highlightOpacity, base.bevelEmboss.highlightOpacity, 0, 1),
      shadowOpacity: clampFinite(be?.shadowOpacity, base.bevelEmboss.shadowOpacity, 0, 1),
      style:
        be && typeof be.style === "string" && VALID_BEVEL_STYLES.has(be.style as LayerBevelStyle)
          ? (be.style as LayerBevelStyle)
          : base.bevelEmboss.style,
    },
  };
}

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

export function loadCustomLayerStyles(explicitStorage?: Storage | null): CustomLayerStylePreset[] {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_LAYER_STYLES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    const results: CustomLayerStylePreset[] = [];
    for (const item of parsed) {
      if (!isObject(item)) continue;
      if (typeof item.id !== "string" || !item.id.trim() || BUILTIN_IDS.has(item.id.trim())) {
        continue;
      }
      if (typeof item.name !== "string" || !item.name.trim()) continue;
      const config = sanitizeLayerStyleConfig(item.config);
      if (!config) continue;
      const id = item.id.trim();
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      results.push({
        id,
        name: item.name.trim().slice(0, 64),
        description:
          typeof item.description === "string" && item.description.trim()
            ? item.description.trim().slice(0, 120)
            : "保存済みの自作レイヤースタイル",
        createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
        config,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export function persistCustomLayerStyles(
  presets: readonly CustomLayerStylePreset[],
  explicitStorage?: Storage | null,
): void {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.setItem(CUSTOM_LAYER_STYLES_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota errors
  }
}

function buildUniquePresetId(existingIds: ReadonlySet<string>): string {
  let seq = 1;
  const stamp = Date.now().toString(36);
  let candidate = `lstyle_${stamp}_${Math.random().toString(36).slice(2, 6)}`;
  while (existingIds.has(candidate) || BUILTIN_IDS.has(candidate)) {
    candidate = `lstyle_${stamp}_${seq}`;
    seq += 1;
  }
  return candidate;
}

export interface SaveCustomStyleResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly preset?: CustomLayerStylePreset;
  readonly presets?: CustomLayerStylePreset[];
}

export function saveCustomLayerStyle(
  rawName: string,
  config: LayerStyleConfig,
  existing: readonly CustomLayerStylePreset[],
  explicitStorage?: Storage | null,
): SaveCustomStyleResult {
  const name = rawName.trim().slice(0, 64);
  if (!name) {
    return { ok: false, error: "スタイル名を入力してください。" };
  }
  const key = normalizedName(name);
  if (getBuiltinNormalizedNames().has(key)) {
    return { ok: false, error: "既定プリセットと同じ名前は使用できません。" };
  }
  if (existing.some((p) => normalizedName(p.name) === key)) {
    return { ok: false, error: "同じ名前の自作スタイルがすでに存在します。" };
  }
  const id = buildUniquePresetId(new Set(existing.map((p) => p.id)));
  const preset: CustomLayerStylePreset = {
    id,
    name,
    description: "現在の装飾設定から保存した自作スタイル",
    createdAt: new Date().toISOString(),
    config: cloneLayerStyleConfig(config),
  };
  const next = [preset, ...existing];
  persistCustomLayerStyles(next, explicitStorage);
  return { ok: true, preset, presets: next };
}

export function deleteCustomLayerStyle(
  id: string,
  existing: readonly CustomLayerStylePreset[],
  explicitStorage?: Storage | null,
): { readonly ok: boolean; readonly error?: string; readonly presets: CustomLayerStylePreset[] } {
  if (BUILTIN_IDS.has(id)) {
    return {
      ok: false,
      error: "既定プリセットは削除できません。",
      presets: [...existing],
    };
  }
  const next = existing.filter((p) => p.id !== id);
  persistCustomLayerStyles(next, explicitStorage);
  return { ok: true, presets: next };
}

export function loadFavoriteLayerStyleIds(explicitStorage?: Storage | null): string[] {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(FAVORITE_LAYER_STYLES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim() && !seen.has(item.trim())) {
        seen.add(item.trim());
        out.push(item.trim());
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveFavoriteLayerStyleIds(
  ids: readonly string[],
  explicitStorage?: Storage | null,
): string[] {
  const unique = [...new Set(ids.map((i) => i.trim()).filter(Boolean))];
  const storage = resolveStorage(explicitStorage);
  if (storage) {
    try {
      storage.setItem(FAVORITE_LAYER_STYLES_STORAGE_KEY, JSON.stringify(unique));
    } catch {
      // Ignore quota errors
    }
  }
  return unique;
}

export function toggleFavoriteLayerStyleId(
  id: string,
  currentIds: readonly string[],
  explicitStorage?: Storage | null,
): string[] {
  const trimmed = id.trim();
  if (!trimmed) return [...currentIds];
  const next = currentIds.includes(trimmed)
    ? currentIds.filter((i) => i !== trimmed)
    : [trimmed, ...currentIds];
  return saveFavoriteLayerStyleIds(next, explicitStorage);
}

/** Counts only favorite IDs that match an existing built-in or custom style (excludes orphans). */
export function countActiveFavoriteLayerStyles(
  customPresets: readonly CustomLayerStylePreset[],
  favoriteIds: readonly string[],
): number {
  const validIds = new Set<string>([...BUILTIN_IDS, ...customPresets.map((p) => p.id)]);
  const seen = new Set<string>();
  let count = 0;
  for (const id of favoriteIds) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

export interface SelectivePasteResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly config: LayerStyleConfig;
  readonly appliedCount: number;
}

/** Pastes only the selected style keys from source into target, leaving unselected keys intact. */
export function pasteLayerStyleSelective(
  target: LayerStyleConfig,
  source: LayerStyleConfig | null | undefined,
  selectedKeys: readonly LayerStyleKey[],
): SelectivePasteResult {
  if (!source) {
    return {
      ok: false,
      error: "先にスタイルをコピーしてください。",
      config: cloneLayerStyleConfig(target),
      appliedCount: 0,
    };
  }
  const uniqueKeys = [...new Set(selectedKeys)].filter((k) => ALL_LAYER_STYLE_KEYS.includes(k));
  if (uniqueKeys.length === 0) {
    return {
      ok: false,
      error: "貼り付ける項目を 1 つ以上選択してください。",
      config: cloneLayerStyleConfig(target),
      appliedCount: 0,
    };
  }
  const next = cloneLayerStyleConfig(target);
  for (const key of uniqueKeys) {
    switch (key) {
      case "dropShadow":
        next.dropShadow = { ...source.dropShadow };
        break;
      case "stroke":
        next.stroke = { ...source.stroke };
        break;
      case "outerGlow":
        next.outerGlow = { ...source.outerGlow };
        break;
      case "colorOverlay":
        next.colorOverlay = { ...source.colorOverlay };
        break;
      case "gradientOverlay":
        next.gradientOverlay = { ...source.gradientOverlay };
        break;
      case "bevelEmboss":
        next.bevelEmboss = { ...source.bevelEmboss };
        break;
    }
  }
  next.enabled = true;
  return { ok: true, config: next, appliedCount: uniqueKeys.length };
}

/** Synchronizes light angle & altitude across lighting-dependent effects (drop shadow & bevel). */
export function applyGlobalLight(
  config: LayerStyleConfig,
  rawAngleDeg: number,
  rawAltitudeDeg: number,
  linked = true,
): { readonly config: LayerStyleConfig; readonly angleDeg: number; readonly altitudeDeg: number } {
  const angleDeg = Math.round(clampFinite(rawAngleDeg, 135, -180, 180));
  const altitudeDeg = Math.round(clampFinite(rawAltitudeDeg, 30, 0, 90));
  if (!linked) {
    return { config: cloneLayerStyleConfig(config), angleDeg, altitudeDeg };
  }
  const next = cloneLayerStyleConfig(config);
  next.dropShadow = { ...next.dropShadow, angleDeg };
  next.bevelEmboss = { ...next.bevelEmboss, angleDeg };
  return { config: next, angleDeg, altitudeDeg };
}

/**
 * Scales pixel-sized parameters of ENABLED effects by `scalePct` (clamped 25%..400%).
 * Disabled effects are never modified or enabled.
 */
export function scaleLayerStyles(
  config: LayerStyleConfig,
  rawScalePct: number,
): { readonly config: LayerStyleConfig; readonly scalePct: number; readonly scaledCount: number } {
  const scalePct = clampFinite(rawScalePct, 100, MIN_SCALE_EFFECTS_PCT, MAX_SCALE_EFFECTS_PCT);
  const factor = scalePct / 100;
  const next = cloneLayerStyleConfig(config);
  let scaledCount = 0;

  if (next.dropShadow.enabled) {
    next.dropShadow = {
      ...next.dropShadow,
      distancePx: Math.round(clampFinite(next.dropShadow.distancePx * factor, 0, 0, 128)),
      blurPx: Math.round(clampFinite(next.dropShadow.blurPx * factor, 0, 0, 128)),
    };
    scaledCount += 1;
  }
  if (next.stroke.enabled) {
    next.stroke = {
      ...next.stroke,
      sizePx: Math.round(clampFinite(next.stroke.sizePx * factor, 1, 1, 64)),
    };
    scaledCount += 1;
  }
  if (next.outerGlow.enabled) {
    next.outerGlow = {
      ...next.outerGlow,
      blurPx: Math.round(clampFinite(next.outerGlow.blurPx * factor, 0, 0, 128)),
    };
    scaledCount += 1;
  }
  if (next.bevelEmboss.enabled) {
    next.bevelEmboss = {
      ...next.bevelEmboss,
      depthPx: Math.round(clampFinite(next.bevelEmboss.depthPx * factor, 1, 1, 48)),
    };
    scaledCount += 1;
  }

  return { config: next, scalePct, scaledCount };
}

export interface LayerStylePackExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count: number;
  readonly error?: string;
}

export function exportCustomLayerStylesJson(
  customPresets: readonly CustomLayerStylePreset[],
): LayerStylePackExportResult {
  if (customPresets.length === 0) {
    return {
      ok: false,
      count: 0,
      error: "書き出す自作スタイルがありません。先に名前を付けて保存してください。",
    };
  }
  const payload = {
    format: LAYER_STYLE_PACK_FORMAT,
    version: LAYER_STYLE_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    styles: customPresets,
  };
  return {
    ok: true,
    count: customPresets.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export interface LayerStylePackImportResult {
  readonly ok: boolean;
  readonly imported: CustomLayerStylePreset[];
  readonly skippedInvalid: number;
  readonly skippedDuplicate: number;
  readonly renamedCount: number;
  readonly error?: string;
}

export function importCustomLayerStylesJson(
  rawJson: string,
  existingCustom: readonly CustomLayerStylePreset[],
  duplicateMode: "skip" | "rename" = "rename",
): LayerStylePackImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      imported: [],
      skippedInvalid: 0,
      skippedDuplicate: 0,
      renamedCount: 0,
      error: "JSON テキストを入力またはファイルを選択してください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      imported: [],
      skippedInvalid: 0,
      skippedDuplicate: 0,
      renamedCount: 0,
      error: "JSON の形式が正しくありません。既存スタイルは保持されています。",
    };
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (isObject(parsed) && Array.isArray(parsed.styles)) {
    list = parsed.styles;
  } else if (isObject(parsed) && Array.isArray(parsed.templates)) {
    list = parsed.templates;
  }
  if (!list) {
    return {
      ok: false,
      imported: [],
      skippedInvalid: 0,
      skippedDuplicate: 0,
      renamedCount: 0,
      error: "スタイル一覧が見つかりません。共有用 JSON を確認してください。",
    };
  }

  const usedIds = new Set(existingCustom.map((p) => p.id));
  const usedNames = new Set([
    ...getBuiltinNormalizedNames(),
    ...existingCustom.map((p) => normalizedName(p.name)),
  ]);
  const imported: CustomLayerStylePreset[] = [];
  let skippedInvalid = 0;
  let skippedDuplicate = 0;
  let renamedCount = 0;

  for (const rawItem of list) {
    if (!isObject(rawItem)) {
      skippedInvalid += 1;
      continue;
    }
    const rawName = typeof rawItem.name === "string" ? rawItem.name.trim().slice(0, 64) : "";
    const config = sanitizeLayerStyleConfig(rawItem.config);
    if (!rawName || !config) {
      skippedInvalid += 1;
      continue;
    }

    let nextName = rawName;
    if (usedNames.has(normalizedName(nextName))) {
      if (duplicateMode === "skip") {
        skippedDuplicate += 1;
        continue;
      }
      let seq = 2;
      while (usedNames.has(normalizedName(`${rawName}（${seq}）`))) {
        seq += 1;
      }
      nextName = `${rawName}（${seq}）`;
      renamedCount += 1;
    }

    const rawId = typeof rawItem.id === "string" ? rawItem.id.trim() : "";
    const nextId =
      rawId && !usedIds.has(rawId) && !BUILTIN_IDS.has(rawId)
        ? rawId
        : buildUniquePresetId(usedIds);

    usedIds.add(nextId);
    usedNames.add(normalizedName(nextName));
    imported.push({
      id: nextId,
      name: nextName,
      description:
        typeof rawItem.description === "string" && rawItem.description.trim()
          ? rawItem.description.trim().slice(0, 120)
          : "読み込んだ自作レイヤースタイル",
      createdAt:
        typeof rawItem.createdAt === "string" ? rawItem.createdAt : new Date().toISOString(),
      config,
    });
  }

  if (imported.length === 0) {
    return {
      ok: false,
      imported: [],
      skippedInvalid,
      skippedDuplicate,
      renamedCount: 0,
      error:
        skippedDuplicate > 0 && skippedInvalid === 0
          ? "すべて既存スタイルと名前が重複していたためスキップしました。"
          : "有効なスタイルが見つかりませんでした。既存スタイルは保持されています。",
    };
  }

  return {
    ok: true,
    imported,
    skippedInvalid,
    skippedDuplicate,
    renamedCount,
  };
}
