import {
  createDefaultTelopOutlines,
  createDefaultTelopShadow,
  createDefaultTextGradientFill,
  normalizeHexColor,
  TELOP_STYLE_PRESETS,
  TEXT_WARP_KINDS,
  type TelopPresetId,
  type TelopStrokeSpec,
  type TextGradientStop,
  type TextWarpKind,
  type TextWarpTelopConfig,
} from "./textWarpTelopEngine";

export const TELOP_PRESET_STORAGE_KEY = "shitateya.photo.telopStyles.v1";
export const TELOP_PACK_SCHEMA = "shitateya.textWarpTelopStyles.v1";
export const TELOP_UNDO_LIMIT = 50;

const INTERNAL_ID_PREFIX = "twp_";
const MAX_NAME_LEN = 48;
const MAX_NOTE_LEN = 120;
const VALID_WARP_KIND_SET = new Set<TextWarpKind>(TEXT_WARP_KINDS.map((k) => k.id));
const RESERVED_PRESET_LABELS = new Set(
  TELOP_STYLE_PRESETS.map((p) => p.label.trim().toLowerCase()),
);

export interface TelopStyleEntry {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly config: TextWarpTelopConfig;
  readonly updatedAt: string;
}

export interface TelopPresetStoreState {
  readonly styles: readonly TelopStyleEntry[];
  readonly favoriteIds: readonly string[];
}

export type TelopImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface TelopSaveResult {
  readonly nextState: TelopPresetStoreState;
  readonly savedStyle: TelopStyleEntry | null;
  readonly updatedExisting: boolean;
  readonly error: string | null;
}

export interface TelopExportResult {
  readonly json: string | null;
  readonly count: number;
  readonly error: string | null;
}

export interface TelopImportResult {
  readonly nextState: TelopPresetStoreState;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

interface ExportedTelopOutlineSlot {
  readonly enabled: boolean;
  readonly color: string;
  readonly widthPx: number;
}

interface ExportedTelopConfig {
  readonly enabled: boolean;
  readonly warp: TextWarpTelopConfig["warp"];
  readonly outlines: readonly [
    ExportedTelopOutlineSlot,
    ExportedTelopOutlineSlot,
    ExportedTelopOutlineSlot,
  ];
  readonly gradientFill: TextWarpTelopConfig["gradientFill"];
  readonly shadow: TextWarpTelopConfig["shadow"];
}

interface ExportedTelopStyle {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly config: ExportedTelopConfig;
}

interface TelopPackPayload {
  readonly schema: typeof TELOP_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly styles: readonly ExportedTelopStyle[];
}

let sharedTelopClipboard: TextWarpTelopConfig | null = null;
let idCounter = 0;

function nextInternalId(): string {
  idCounter += 1;
  return `${INTERNAL_ID_PREFIX}${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

export function stripTelopControlChars(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out.trim().slice(0, maxLen);
}

function isReservedBuiltinTelopName(name: string): boolean {
  return RESERVED_PRESET_LABELS.has(name.trim().toLowerCase());
}

function clampFinite(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  decimals: number,
): { value: number; adjusted: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: fallback, adjusted: value !== undefined };
  }
  const clamped = Math.max(min, Math.min(max, value));
  const factor = 10 ** decimals;
  const rounded = Math.round(clamped * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return { value: normalized, adjusted: clamped !== value };
}

function sanitizeHexWithStat(raw: unknown, fallback: string): { value: string; adjusted: boolean } {
  if (typeof raw !== "string") {
    return { value: fallback, adjusted: raw !== undefined };
  }
  const normalized = normalizeHexColor(raw, fallback);
  const trimmedLower = raw.trim().toLowerCase();
  const isValidInput = /^#([0-9a-f]{6}|[0-9a-f]{3})$/.test(trimmedLower);
  return { value: normalized, adjusted: !isValidInput };
}

export function cloneTelopConfig(config: TextWarpTelopConfig): TextWarpTelopConfig {
  return {
    enabled: Boolean(config.enabled),
    presetId: config.presetId,
    warp: {
      kind: config.warp.kind,
      bendPercent: config.warp.bendPercent,
      horizontalDistort: config.warp.horizontalDistort,
      verticalDistort: config.warp.verticalDistort,
    },
    outlines: [
      { ...config.outlines[0] },
      { ...config.outlines[1] },
      { ...config.outlines[2] },
    ] as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec],
    gradientFill: {
      enabled: Boolean(config.gradientFill.enabled),
      angleDeg: config.gradientFill.angleDeg,
      stops: config.gradientFill.stops.map((stop) => ({
        offset: stop.offset,
        color: stop.color,
      })),
    },
    shadow: {
      enabled: Boolean(config.shadow.enabled),
      color: config.shadow.color,
      offsetX: config.shadow.offsetX,
      offsetY: config.shadow.offsetY,
      blurPx: config.shadow.blurPx,
      opacity: config.shadow.opacity,
    },
  };
}

function compareCoreFields(a: TextWarpTelopConfig, b: TextWarpTelopConfig): boolean {
  if (Boolean(a.enabled) !== Boolean(b.enabled)) return false;
  if (a.warp.kind !== b.warp.kind) return false;
  if (Math.round(a.warp.bendPercent) !== Math.round(b.warp.bendPercent)) return false;
  if (Math.round(a.warp.horizontalDistort) !== Math.round(b.warp.horizontalDistort)) return false;
  if (Math.round(a.warp.verticalDistort) !== Math.round(b.warp.verticalDistort)) return false;

  for (let i = 0; i < 3; i += 1) {
    const oa = a.outlines[i];
    const ob = b.outlines[i];
    if (Boolean(oa.enabled) !== Boolean(ob.enabled)) return false;
    if (oa.color.toLowerCase() !== ob.color.toLowerCase()) return false;
    if (Math.round(oa.widthPx) !== Math.round(ob.widthPx)) return false;
  }

  if (Boolean(a.gradientFill.enabled) !== Boolean(b.gradientFill.enabled)) return false;
  if (Math.round(a.gradientFill.angleDeg) !== Math.round(b.gradientFill.angleDeg)) return false;
  if (a.gradientFill.stops.length !== b.gradientFill.stops.length) return false;
  for (let i = 0; i < a.gradientFill.stops.length; i += 1) {
    const sa = a.gradientFill.stops[i];
    const sb = b.gradientFill.stops[i];
    if (Math.abs(sa.offset - sb.offset) >= 0.005) return false;
    if (sa.color.toLowerCase() !== sb.color.toLowerCase()) return false;
  }

  if (Boolean(a.shadow.enabled) !== Boolean(b.shadow.enabled)) return false;
  if (a.shadow.color.toLowerCase() !== b.shadow.color.toLowerCase()) return false;
  if (Math.round(a.shadow.offsetX) !== Math.round(b.shadow.offsetX)) return false;
  if (Math.round(a.shadow.offsetY) !== Math.round(b.shadow.offsetY)) return false;
  if (Math.round(a.shadow.blurPx) !== Math.round(b.shadow.blurPx)) return false;
  if (Math.abs(a.shadow.opacity - b.shadow.opacity) >= 0.01) return false;
  return true;
}

/**
 * Strictly checks whether `config` matches one of the 6 built-in presets by value
 * so highlights never falsely stay lit after manual edits, paste, or custom apply.
 */
export function detectActiveTelopPresetId(config: TextWarpTelopConfig): TelopPresetId | null {
  if (!config.enabled) return null;
  for (const preset of TELOP_STYLE_PRESETS) {
    if (compareCoreFields(config, preset.config)) {
      return preset.id;
    }
  }
  return null;
}

export function areTelopConfigsEqual(a: TextWarpTelopConfig, b: TextWarpTelopConfig): boolean {
  return compareCoreFields(a, b);
}

export function countTelopConfigDiff(a: TextWarpTelopConfig, b: TextWarpTelopConfig): number {
  let diff = 0;
  if (Boolean(a.enabled) !== Boolean(b.enabled)) diff += 1;
  if (
    a.warp.kind !== b.warp.kind ||
    Math.round(a.warp.bendPercent) !== Math.round(b.warp.bendPercent) ||
    Math.round(a.warp.horizontalDistort) !== Math.round(b.warp.horizontalDistort) ||
    Math.round(a.warp.verticalDistort) !== Math.round(b.warp.verticalDistort)
  ) {
    diff += 1;
  }
  for (let i = 0; i < 3; i += 1) {
    const oa = a.outlines[i];
    const ob = b.outlines[i];
    if (
      Boolean(oa.enabled) !== Boolean(ob.enabled) ||
      oa.color.toLowerCase() !== ob.color.toLowerCase() ||
      Math.round(oa.widthPx) !== Math.round(ob.widthPx)
    ) {
      diff += 1;
    }
  }
  if (Boolean(a.gradientFill.enabled) !== Boolean(b.gradientFill.enabled)) diff += 1;
  if (Math.round(a.gradientFill.angleDeg) !== Math.round(b.gradientFill.angleDeg)) diff += 1;
  let stopsDiffer = a.gradientFill.stops.length !== b.gradientFill.stops.length;
  if (!stopsDiffer) {
    for (let i = 0; i < a.gradientFill.stops.length; i += 1) {
      if (
        Math.abs(a.gradientFill.stops[i].offset - b.gradientFill.stops[i].offset) >= 0.005 ||
        a.gradientFill.stops[i].color.toLowerCase() !== b.gradientFill.stops[i].color.toLowerCase()
      ) {
        stopsDiffer = true;
        break;
      }
    }
  }
  if (stopsDiffer) diff += 1;
  if (
    Boolean(a.shadow.enabled) !== Boolean(b.shadow.enabled) ||
    a.shadow.color.toLowerCase() !== b.shadow.color.toLowerCase() ||
    Math.round(a.shadow.offsetX) !== Math.round(b.shadow.offsetX) ||
    Math.round(a.shadow.offsetY) !== Math.round(b.shadow.offsetY) ||
    Math.round(a.shadow.blurPx) !== Math.round(b.shadow.blurPx) ||
    Math.abs(a.shadow.opacity - b.shadow.opacity) >= 0.01
  ) {
    diff += 1;
  }
  return diff;
}

export function sanitizeTelopConfigWithStats(raw: unknown): {
  config: TextWarpTelopConfig;
  adjustedCount: number;
} {
  let adjustedCount = 0;
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const defaultOutlines = createDefaultTelopOutlines();
  const defaultGrad = createDefaultTextGradientFill();
  const defaultShadow = createDefaultTelopShadow();

  const warpObj =
    obj.warp && typeof obj.warp === "object" && !Array.isArray(obj.warp)
      ? (obj.warp as Record<string, unknown>)
      : {};
  const rawKind = warpObj.kind;
  let warpKind: TextWarpKind = "none";
  if (typeof rawKind === "string" && VALID_WARP_KIND_SET.has(rawKind as TextWarpKind)) {
    warpKind = rawKind as TextWarpKind;
  } else if (rawKind !== undefined) {
    adjustedCount += 1;
  }

  const bend = clampFinite(warpObj.bendPercent, -100, 100, 0, 0);
  const hDistort = clampFinite(warpObj.horizontalDistort, -50, 50, 0, 0);
  const vDistort = clampFinite(warpObj.verticalDistort, -50, 50, 0, 0);
  for (const res of [bend, hDistort, vDistort]) {
    if (res.adjusted) adjustedCount += 1;
  }

  const outlinesArr = Array.isArray(obj.outlines) ? obj.outlines : [];
  const outlines = defaultOutlines.map((def, idx) => {
    const rawStroke =
      outlinesArr[idx] && typeof outlinesArr[idx] === "object"
        ? (outlinesArr[idx] as Record<string, unknown>)
        : {};
    const color = sanitizeHexWithStat(rawStroke.color, def.color);
    const widthPx = clampFinite(rawStroke.widthPx, 0, 32, def.widthPx, 0);
    if (color.adjusted) adjustedCount += 1;
    if (widthPx.adjusted) adjustedCount += 1;
    return {
      id: def.id,
      label: def.label,
      enabled: rawStroke.enabled === true,
      color: color.value,
      widthPx: widthPx.value,
    };
  }) as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];

  const gradObj =
    obj.gradientFill && typeof obj.gradientFill === "object" && !Array.isArray(obj.gradientFill)
      ? (obj.gradientFill as Record<string, unknown>)
      : {};
  const angleDeg = clampFinite(gradObj.angleDeg, 0, 360, defaultGrad.angleDeg, 0);
  if (angleDeg.adjusted) adjustedCount += 1;
  const rawStops = Array.isArray(gradObj.stops) ? gradObj.stops : [];
  const stops: TextGradientStop[] = defaultGrad.stops.map((def, idx) => {
    const rs =
      rawStops[idx] && typeof rawStops[idx] === "object"
        ? (rawStops[idx] as Record<string, unknown>)
        : {};
    const offset = clampFinite(rs.offset, 0, 1, def.offset, 2);
    const color = sanitizeHexWithStat(rs.color, def.color);
    if (offset.adjusted) adjustedCount += 1;
    if (color.adjusted) adjustedCount += 1;
    return { offset: offset.value, color: color.value };
  });

  const shadowObj =
    obj.shadow && typeof obj.shadow === "object" && !Array.isArray(obj.shadow)
      ? (obj.shadow as Record<string, unknown>)
      : {};
  const sColor = sanitizeHexWithStat(shadowObj.color, defaultShadow.color);
  const offsetX = clampFinite(shadowObj.offsetX, -40, 40, defaultShadow.offsetX, 0);
  const offsetY = clampFinite(shadowObj.offsetY, -40, 40, defaultShadow.offsetY, 0);
  const blurPx = clampFinite(shadowObj.blurPx, 0, 48, defaultShadow.blurPx, 0);
  const opacity = clampFinite(shadowObj.opacity, 0, 1, defaultShadow.opacity, 2);
  for (const res of [sColor, offsetX, offsetY, blurPx, opacity]) {
    if (res.adjusted) adjustedCount += 1;
  }

  const baseConfig: TextWarpTelopConfig = {
    enabled: obj.enabled === true,
    presetId: null,
    warp: {
      kind: warpKind,
      bendPercent: bend.value,
      horizontalDistort: hDistort.value,
      verticalDistort: vDistort.value,
    },
    outlines,
    gradientFill: {
      enabled: gradObj.enabled === true,
      angleDeg: angleDeg.value,
      stops,
    },
    shadow: {
      enabled: shadowObj.enabled === true,
      color: sColor.value,
      offsetX: offsetX.value,
      offsetY: offsetY.value,
      blurPx: blurPx.value,
      opacity: opacity.value,
    },
  };

  return {
    config: {
      ...baseConfig,
      presetId: detectActiveTelopPresetId(baseConfig),
    },
    adjustedCount,
  };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function createEmptyTelopPresetStore(): TelopPresetStoreState {
  return { styles: [], favoriteIds: [] };
}

export function loadTelopPresets(): TelopPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptyTelopPresetStore();
  try {
    const rawText = storage.getItem(TELOP_PRESET_STORAGE_KEY);
    if (!rawText) return createEmptyTelopPresetStore();
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.styles)) {
      return createEmptyTelopPresetStore();
    }
    const styles: TelopStyleEntry[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const item of parsed.styles) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = stripTelopControlChars(entry.name, MAX_NAME_LEN);
      if (!name || isReservedBuiltinTelopName(name)) continue;
      const lowerName = name.toLowerCase();
      if (seenNames.has(lowerName)) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : nextInternalId();
      const id = seenIds.has(rawId) ? nextInternalId() : rawId;
      seenIds.add(id);
      seenNames.add(lowerName);
      const { config } = sanitizeTelopConfigWithStats(entry.config);
      styles.push({
        id,
        name,
        note: stripTelopControlChars(entry.note, MAX_NOTE_LEN),
        config,
        updatedAt:
          typeof entry.updatedAt === "string" && entry.updatedAt
            ? entry.updatedAt
            : new Date().toISOString(),
      });
    }
    const rawFavs = Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds : [];
    const favoriteIds = Array.from(
      new Set(rawFavs.filter((fid): fid is string => typeof fid === "string" && seenIds.has(fid))),
    );
    return { styles, favoriteIds };
  } catch {
    return createEmptyTelopPresetStore();
  }
}

export function persistTelopPresets(state: TelopPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const validIds = new Set(state.styles.map((s) => s.id));
    const cleanState: TelopPresetStoreState = {
      styles: state.styles.map((s) => ({
        id: s.id,
        name: s.name,
        note: s.note,
        config: cloneTelopConfig(s.config),
        updatedAt: s.updatedAt,
      })),
      favoriteIds: state.favoriteIds.filter((id) => validIds.has(id)),
    };
    storage.setItem(TELOP_PRESET_STORAGE_KEY, JSON.stringify(cleanState));
  } catch {
    // Ignore quota/privacy errors gracefully
  }
}

export function saveTelopPreset(
  state: TelopPresetStoreState,
  input: { name: string; note: string; config: TextWarpTelopConfig },
): TelopSaveResult {
  const name = stripTelopControlChars(input.name, MAX_NAME_LEN);
  if (!name) {
    return {
      nextState: state,
      savedStyle: null,
      updatedExisting: false,
      error: "保存するスタイル名を入力してください。",
    };
  }
  if (isReservedBuiltinTelopName(name)) {
    return {
      nextState: state,
      savedStyle: null,
      updatedExisting: false,
      error: "標準の6種の見本名は予約されているため上書きできません。",
    };
  }
  const note = stripTelopControlChars(input.note, MAX_NOTE_LEN);
  const { config } = sanitizeTelopConfigWithStats(input.config);
  const nowIso = new Date().toISOString();
  const existingIdx = state.styles.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());

  if (existingIdx >= 0) {
    const existing = state.styles[existingIdx];
    const updated: TelopStyleEntry = {
      ...existing,
      name,
      note,
      config,
      updatedAt: nowIso,
    };
    const nextStyles = state.styles.slice();
    nextStyles[existingIdx] = updated;
    const nextState: TelopPresetStoreState = {
      styles: nextStyles,
      favoriteIds: state.favoriteIds,
    };
    persistTelopPresets(nextState);
    return { nextState, savedStyle: updated, updatedExisting: true, error: null };
  }

  const created: TelopStyleEntry = {
    id: nextInternalId(),
    name,
    note,
    config,
    updatedAt: nowIso,
  };
  const nextState: TelopPresetStoreState = {
    styles: [created, ...state.styles],
    favoriteIds: state.favoriteIds,
  };
  persistTelopPresets(nextState);
  return { nextState, savedStyle: created, updatedExisting: false, error: null };
}

export function toggleTelopFavorite(
  state: TelopPresetStoreState,
  styleId: string,
): TelopPresetStoreState {
  if (!state.styles.some((s) => s.id === styleId)) return state;
  const isFav = state.favoriteIds.includes(styleId);
  const nextFavs = isFav
    ? state.favoriteIds.filter((id) => id !== styleId)
    : [...state.favoriteIds, styleId];
  const nextState: TelopPresetStoreState = {
    styles: state.styles,
    favoriteIds: nextFavs,
  };
  persistTelopPresets(nextState);
  return nextState;
}

export function deleteTelopPreset(
  state: TelopPresetStoreState,
  styleId: string,
): TelopPresetStoreState {
  const target = state.styles.find((s) => s.id === styleId);
  if (!target || isReservedBuiltinTelopName(target.name)) return state;
  const nextState: TelopPresetStoreState = {
    styles: state.styles.filter((s) => s.id !== styleId),
    favoriteIds: state.favoriteIds.filter((id) => id !== styleId),
  };
  persistTelopPresets(nextState);
  return nextState;
}

export function filterTelopPresets(
  state: TelopPresetStoreState,
  query: string,
  favoritesOnly: boolean,
): readonly TelopStyleEntry[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLowerCase();
  const filtered = state.styles.filter((style) => {
    if (favoritesOnly && !favSet.has(style.id)) return false;
    if (!q) return true;
    return style.name.toLowerCase().includes(q) || style.note.toLowerCase().includes(q);
  });
  return filtered.sort((a, b) => {
    const fa = favSet.has(a.id) ? 0 : 1;
    const fb = favSet.has(b.id) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function copyTelopConfigToClipboard(config: TextWarpTelopConfig): TextWarpTelopConfig {
  const cloned = cloneTelopConfig(config);
  sharedTelopClipboard = cloned;
  return cloned;
}

export function readTelopConfigFromClipboard(): TextWarpTelopConfig | null {
  return sharedTelopClipboard ? cloneTelopConfig(sharedTelopClipboard) : null;
}

export function clearTelopClipboard(): void {
  sharedTelopClipboard = null;
}

export function exportTelopPackJson(state: TelopPresetStoreState): TelopExportResult {
  if (state.styles.length === 0) {
    return {
      json: null,
      count: 0,
      error: "書き出せる自作テロップスタイルがありません。",
    };
  }
  const favSet = new Set(state.favoriteIds);
  const payload: TelopPackPayload = {
    schema: TELOP_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    styles: state.styles.map((style) => {
      const cloned = cloneTelopConfig(style.config);
      return {
        name: style.name,
        note: style.note,
        favorite: favSet.has(style.id),
        updatedAt: style.updatedAt,
        config: {
          enabled: cloned.enabled,
          warp: cloned.warp,
          outlines: [
            {
              enabled: cloned.outlines[0].enabled,
              color: cloned.outlines[0].color,
              widthPx: cloned.outlines[0].widthPx,
            },
            {
              enabled: cloned.outlines[1].enabled,
              color: cloned.outlines[1].color,
              widthPx: cloned.outlines[1].widthPx,
            },
            {
              enabled: cloned.outlines[2].enabled,
              color: cloned.outlines[2].color,
              widthPx: cloned.outlines[2].widthPx,
            },
          ],
          gradientFill: cloned.gradientFill,
          shadow: cloned.shadow,
        },
      };
    }),
  };
  return {
    json: JSON.stringify(payload, null, 2),
    count: payload.styles.length,
    error: null,
  };
}

function makeUniqueStyleName(baseName: string, usedLower: Set<string>): string {
  const cleanBase = baseName.slice(0, MAX_NAME_LEN - 6).trim() || "スタイル";
  let n = 2;
  while (n < 1000) {
    const candidate = `${cleanBase} (${n})`.slice(0, MAX_NAME_LEN);
    if (!usedLower.has(candidate.toLowerCase()) && !isReservedBuiltinTelopName(candidate)) {
      return candidate;
    }
    n += 1;
  }
  return `${cleanBase} (${Date.now().toString(36).slice(-3)})`;
}

export function importTelopPackJson(
  state: TelopPresetStoreState,
  jsonText: string,
  policy: TelopImportDuplicatePolicy,
): TelopImportResult {
  const trimmed = jsonText.trim();
  if (!trimmed) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "取り込む共有 JSON を入力してください。",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "JSON の形式が壊れているため取り込めませんでした。",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "共有パックの構造が正しくありません。",
    };
  }

  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== TELOP_PACK_SCHEMA) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "対応していない共有パック形式です。",
    };
  }

  if (!Array.isArray(pack.styles) || pack.styles.length === 0) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "取り込めるテロップスタイルが含まれていません。",
    };
  }

  const nextStyles = state.styles.slice();
  const nextFavSet = new Set(state.favoriteIds);
  const usedLower = new Set(nextStyles.map((s) => s.name.toLowerCase()));

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let adjustedCount = 0;

  for (const rawItem of pack.styles) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = stripTelopControlChars(item.name, MAX_NAME_LEN);
    if (!rawName) {
      skippedCount += 1;
      continue;
    }
    if (typeof item.name === "string" && rawName !== item.name.trim()) {
      adjustedCount += 1;
    }
    const note = stripTelopControlChars(item.note, MAX_NOTE_LEN);
    if (typeof item.note === "string" && note !== item.note.trim()) {
      adjustedCount += 1;
    }

    const sanitized = sanitizeTelopConfigWithStats(item.config);
    adjustedCount += sanitized.adjustedCount;
    const isIncomingFav = item.favorite === true;
    const updatedAt =
      typeof item.updatedAt === "string" && item.updatedAt
        ? item.updatedAt
        : new Date().toISOString();

    if (isReservedBuiltinTelopName(rawName)) {
      if (policy === "rename") {
        const uniqueName = makeUniqueStyleName(rawName, usedLower);
        const created: TelopStyleEntry = {
          id: nextInternalId(),
          name: uniqueName,
          note,
          config: sanitized.config,
          updatedAt,
        };
        nextStyles.unshift(created);
        usedLower.add(uniqueName.toLowerCase());
        if (isIncomingFav) nextFavSet.add(created.id);
        renamedCount += 1;
      } else {
        skippedCount += 1;
      }
      continue;
    }

    const existingIdx = nextStyles.findIndex((s) => s.name.toLowerCase() === rawName.toLowerCase());
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextStyles[existingIdx];
        // Preserve internal ID and favorite flag on overwrite
        nextStyles[existingIdx] = {
          ...existing,
          name: rawName,
          note,
          config: sanitized.config,
          updatedAt,
        };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = makeUniqueStyleName(rawName, usedLower);
      const created: TelopStyleEntry = {
        id: nextInternalId(),
        name: uniqueName,
        note,
        config: sanitized.config,
        updatedAt,
      };
      nextStyles.unshift(created);
      usedLower.add(uniqueName.toLowerCase());
      if (isIncomingFav) nextFavSet.add(created.id);
      renamedCount += 1;
      continue;
    }

    const created: TelopStyleEntry = {
      id: nextInternalId(),
      name: rawName,
      note,
      config: sanitized.config,
      updatedAt,
    };
    nextStyles.unshift(created);
    usedLower.add(rawName.toLowerCase());
    if (isIncomingFav) nextFavSet.add(created.id);
    addedCount += 1;
  }

  const nextState: TelopPresetStoreState = {
    styles: nextStyles,
    favoriteIds: Array.from(nextFavSet),
  };
  persistTelopPresets(nextState);

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名追加 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (adjustedCount > 0) parts.push(`値補正 ${adjustedCount}箇所`);
  const summary = parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み対象なし";

  return {
    nextState,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    adjustedCount,
    summary,
    error: null,
  };
}
