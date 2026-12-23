import {
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  type StabilizationConfig,
  type StabilizationMode,
  type StabilizationSmoothingKernel,
  type TrackingFollowAttachment,
  type TrackingFollowTargetKind,
  type TrackingMatchMetric,
  type TrackingRegion,
} from "./motionTrackingMath";

export const MOTION_TRACKING_RECIPE_STORAGE_KEY = "shitateya.motion-tracking-recipes.v1";
export const MOTION_TRACKING_PACK_SCHEMA = "shitateya.motion-tracking-preset-pack";
export const MOTION_TRACKING_PACK_VERSION = 1;
export const MOTION_TRACKING_HISTORY_LIMIT = 50;
export const MOTION_TRACKING_CORE_FIELD_COUNT = 18;

export type MotionTrackingImportPolicy = "skip" | "overwrite" | "rename";

export interface MotionTrackingRecipeSettings {
  readonly tracking: {
    readonly region: TrackingRegion;
    readonly searchRadius: number;
    readonly matchMetric: TrackingMatchMetric;
    readonly subpixelRefinement: boolean;
    readonly targetKind: TrackingFollowTargetKind;
    readonly offsetX: number;
    readonly offsetY: number;
    readonly mosaicBlockPx: number;
    readonly scaleMultiplier: number;
  };
  readonly stabilization: {
    readonly mode: StabilizationMode;
    readonly strength: number;
    readonly maxZoom: number;
    readonly autoCrop: boolean;
    readonly cameraLock: boolean;
    readonly smoothingKernel: StabilizationSmoothingKernel;
  };
}

export interface MotionTrackingRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly builtIn: boolean;
  readonly settings: MotionTrackingRecipeSettings;
}

export interface MotionTrackingPresetImportSummary {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly renamed: number;
  readonly normalized: number;
  readonly invalid: number;
  readonly protectedBuiltIn: number;
}

export type MotionTrackingPresetExportResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly message: string };

export type MotionTrackingPresetImportResult =
  | {
      readonly ok: true;
      readonly recipes: readonly MotionTrackingRecipe[];
      readonly summary: MotionTrackingPresetImportSummary;
    }
  | { readonly ok: false; readonly message: string };

const VALID_MATCH_METRICS = new Set<TrackingMatchMetric>(["hybrid", "ncc", "sad"]);
const VALID_TARGET_KINDS = new Set<TrackingFollowTargetKind>([
  "caption",
  "mosaic_blur",
  "sticker_image",
]);
const VALID_STAB_MODES = new Set<StabilizationMode>(["perspective", "translation", "camera_lock"]);
const VALID_KERNELS = new Set<StabilizationSmoothingKernel>(["gaussian", "moving_average"]);

export const DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS: MotionTrackingRecipeSettings = {
  tracking: {
    region: { x: 40, y: 30, width: 32, height: 32 },
    searchRadius: 18,
    matchMetric: "hybrid",
    subpixelRefinement: true,
    targetKind: "mosaic_blur",
    offsetX: 0,
    offsetY: 0,
    mosaicBlockPx: 12,
    scaleMultiplier: 1.15,
  },
  stabilization: {
    mode: "perspective",
    strength: 65,
    maxZoom: 1.25,
    autoCrop: true,
    cameraLock: false,
    smoothingKernel: "gaussian",
  },
};

export const BUILT_IN_MOTION_TRACKING_RECIPES: readonly MotionTrackingRecipe[] = [
  {
    name: "歩き撮り標準",
    note: "手持ち歩き撮りの揺れを抑えつつ自然な視野を維持",
    favorite: false,
    builtIn: true,
    settings: {
      tracking: {
        region: { x: 40, y: 30, width: 32, height: 32 },
        searchRadius: 20,
        matchMetric: "hybrid",
        subpixelRefinement: true,
        targetKind: "caption",
        offsetX: 0,
        offsetY: -36,
        mosaicBlockPx: 12,
        scaleMultiplier: 1,
      },
      stabilization: {
        mode: "perspective",
        strength: 70,
        maxZoom: 1.22,
        autoCrop: true,
        cameraLock: false,
        smoothingKernel: "gaussian",
      },
    },
  },
  {
    name: "人物モザイク追従",
    note: "明暗変化に強い照合で人物のモザイク余白を広めに確保",
    favorite: false,
    builtIn: true,
    settings: {
      tracking: {
        region: { x: 40, y: 30, width: 36, height: 36 },
        searchRadius: 24,
        matchMetric: "ncc",
        subpixelRefinement: true,
        targetKind: "mosaic_blur",
        offsetX: 0,
        offsetY: 0,
        mosaicBlockPx: 16,
        scaleMultiplier: 1.25,
      },
      stabilization: {
        mode: "translation",
        strength: 55,
        maxZoom: 1.18,
        autoCrop: true,
        cameraLock: false,
        smoothingKernel: "gaussian",
      },
    },
  },
  {
    name: "三脚風カメラ固定",
    note: "定点撮影風に画面位置を基準点へ固定して揺れを低減",
    favorite: false,
    builtIn: true,
    settings: {
      tracking: {
        region: { x: 40, y: 30, width: 32, height: 32 },
        searchRadius: 16,
        matchMetric: "hybrid",
        subpixelRefinement: true,
        targetKind: "sticker_image",
        offsetX: 0,
        offsetY: -24,
        mosaicBlockPx: 12,
        scaleMultiplier: 1,
      },
      stabilization: {
        mode: "camera_lock",
        strength: 92,
        maxZoom: 1.35,
        autoCrop: true,
        cameraLock: true,
        smoothingKernel: "moving_average",
      },
    },
  },
];

const RESERVED_RECIPE_NAMES = new Set(BUILT_IN_MOTION_TRACKING_RECIPES.map((r) => r.name));

export function isReservedMotionTrackingRecipeName(name: string): boolean {
  return RESERVED_RECIPE_NAMES.has(name.trim());
}

/** 制御文字をコードループで安全に除去する（Biome の正規表現警告回避） */
export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += raw[i];
    }
  }
  return out;
}

function sanitizeText(raw: unknown, maxLen: number): { value: string; changed: boolean } {
  if (typeof raw !== "string") return { value: "", changed: raw !== undefined && raw !== null };
  const stripped = stripControlChars(raw).trim();
  const sliced = stripped.slice(0, maxLen);
  return { value: sliced, changed: sliced !== raw };
}

function clampInt(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; changed: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, changed: true };
  }
  const rounded = Math.round(raw);
  const clamped = Math.max(min, Math.min(max, rounded));
  return { value: clamped, changed: clamped !== raw };
}

function clampFloat2(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; changed: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, changed: true };
  }
  const clamped = Math.max(min, Math.min(max, raw));
  const rounded = Number(clamped.toFixed(2));
  return { value: rounded, changed: Math.abs(rounded - raw) > 1e-6 };
}

function normalizeBool(raw: unknown, fallback: boolean): { value: boolean; changed: boolean } {
  if (typeof raw !== "boolean") return { value: fallback, changed: true };
  return { value: raw, changed: false };
}

function normalizeEnum<T extends string>(
  raw: unknown,
  valid: ReadonlySet<T>,
  fallback: T,
): { value: T; changed: boolean } {
  if (typeof raw === "string" && valid.has(raw as T)) {
    return { value: raw as T, changed: false };
  }
  return { value: fallback, changed: true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cloneMotionTrackingSettings(
  settings: MotionTrackingRecipeSettings,
): MotionTrackingRecipeSettings {
  return {
    tracking: {
      region: {
        x: settings.tracking.region.x,
        y: settings.tracking.region.y,
        width: settings.tracking.region.width,
        height: settings.tracking.region.height,
      },
      searchRadius: settings.tracking.searchRadius,
      matchMetric: settings.tracking.matchMetric,
      subpixelRefinement: settings.tracking.subpixelRefinement,
      targetKind: settings.tracking.targetKind,
      offsetX: settings.tracking.offsetX,
      offsetY: settings.tracking.offsetY,
      mosaicBlockPx: settings.tracking.mosaicBlockPx,
      scaleMultiplier: settings.tracking.scaleMultiplier,
    },
    stabilization: {
      mode: settings.stabilization.mode,
      strength: settings.stabilization.strength,
      maxZoom: settings.stabilization.maxZoom,
      autoCrop: settings.stabilization.autoCrop,
      cameraLock: settings.stabilization.cameraLock,
      smoothingKernel: settings.stabilization.smoothingKernel,
    },
  };
}

export function normalizeMotionTrackingSettingsWithMeta(raw: unknown): {
  readonly settings: MotionTrackingRecipeSettings;
  readonly normalizedCount: number;
} {
  const def = DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS;
  const root = isRecord(raw) ? raw : {};
  const tr = isRecord(root.tracking) ? root.tracking : {};
  const reg = isRecord(tr.region) ? tr.region : {};
  const st = isRecord(root.stabilization) ? root.stabilization : {};

  let normalizedCount = 0;
  const bump = <T extends { changed: boolean }>(res: T): T => {
    if (res.changed) normalizedCount += 1;
    return res;
  };

  const rx = bump(clampInt(reg.x, 0, 8192, def.tracking.region.x)).value;
  const ry = bump(clampInt(reg.y, 0, 8192, def.tracking.region.y)).value;
  const rw = bump(clampInt(reg.width, 4, 8192, def.tracking.region.width)).value;
  const rh = bump(clampInt(reg.height, 4, 8192, def.tracking.region.height)).value;
  const searchRadius = bump(clampInt(tr.searchRadius, 4, 64, def.tracking.searchRadius)).value;
  const matchMetric = bump(
    normalizeEnum(tr.matchMetric, VALID_MATCH_METRICS, def.tracking.matchMetric),
  ).value;
  const subpixelRefinement = bump(
    normalizeBool(tr.subpixelRefinement, def.tracking.subpixelRefinement),
  ).value;
  const targetKind = bump(
    normalizeEnum(tr.targetKind, VALID_TARGET_KINDS, def.tracking.targetKind),
  ).value;
  const offsetX = bump(clampInt(tr.offsetX, -300, 300, def.tracking.offsetX)).value;
  const offsetY = bump(clampInt(tr.offsetY, -300, 300, def.tracking.offsetY)).value;
  const mosaicBlockPx = bump(clampInt(tr.mosaicBlockPx, 4, 48, def.tracking.mosaicBlockPx)).value;
  const scaleMultiplier = bump(
    clampFloat2(tr.scaleMultiplier, 0.5, 2.5, def.tracking.scaleMultiplier),
  ).value;

  const mode = bump(normalizeEnum(st.mode, VALID_STAB_MODES, def.stabilization.mode)).value;
  const strength = bump(clampInt(st.strength, 0, 100, def.stabilization.strength)).value;
  const maxZoom = bump(clampFloat2(st.maxZoom, 1.0, 2.0, def.stabilization.maxZoom)).value;
  const autoCrop = bump(normalizeBool(st.autoCrop, def.stabilization.autoCrop)).value;
  const cameraLock = bump(normalizeBool(st.cameraLock, def.stabilization.cameraLock)).value;
  const smoothingKernel = bump(
    normalizeEnum(st.smoothingKernel, VALID_KERNELS, def.stabilization.smoothingKernel),
  ).value;

  return {
    settings: {
      tracking: {
        region: { x: rx, y: ry, width: rw, height: rh },
        searchRadius,
        matchMetric,
        subpixelRefinement,
        targetKind,
        offsetX,
        offsetY,
        mosaicBlockPx,
        scaleMultiplier,
      },
      stabilization: {
        mode,
        strength,
        maxZoom,
        autoCrop,
        cameraLock,
        smoothingKernel,
      },
    },
    normalizedCount,
  };
}

export function normalizeMotionTrackingSettings(raw: unknown): MotionTrackingRecipeSettings {
  return normalizeMotionTrackingSettingsWithMeta(raw).settings;
}

export function extractMotionTrackingSettings(input: {
  readonly region: TrackingRegion;
  readonly searchRadius: number;
  readonly matchMetric: TrackingMatchMetric;
  readonly subpixelRefinement: boolean;
  readonly attachment: TrackingFollowAttachment;
  readonly stabilization: StabilizationConfig;
}): MotionTrackingRecipeSettings {
  return normalizeMotionTrackingSettings({
    tracking: {
      region: {
        x: input.region.x,
        y: input.region.y,
        width: input.region.width,
        height: input.region.height,
      },
      searchRadius: input.searchRadius,
      matchMetric: input.matchMetric,
      subpixelRefinement: input.subpixelRefinement,
      targetKind: input.attachment.targetKind,
      offsetX: input.attachment.offsetX,
      offsetY: input.attachment.offsetY,
      mosaicBlockPx: input.attachment.mosaicBlockPx,
      scaleMultiplier: input.attachment.scaleMultiplier,
    },
    stabilization: {
      mode: input.stabilization.mode,
      strength: input.stabilization.strength,
      maxZoom: input.stabilization.maxZoom,
      autoCrop: input.stabilization.autoCrop,
      cameraLock: input.stabilization.cameraLock,
      smoothingKernel: input.stabilization.smoothingKernel,
    },
  });
}

/** 既存の targetClipId を保護したまま 5 追従パラメータのみ反映する */
export function applySettingsToAttachment(
  settings: MotionTrackingRecipeSettings,
  current: TrackingFollowAttachment,
): TrackingFollowAttachment {
  const base = createDefaultFollowAttachment(settings.tracking.targetKind);
  return {
    ...base,
    ...current,
    targetKind: settings.tracking.targetKind,
    offsetX: settings.tracking.offsetX,
    offsetY: settings.tracking.offsetY,
    mosaicBlockPx: settings.tracking.mosaicBlockPx,
    scaleMultiplier: settings.tracking.scaleMultiplier,
    targetClipId: current.targetClipId,
  };
}

/** 既存の enabled（バイパス状態）を保護したまま 6 手ブレ補正パラメータのみ反映する */
export function applySettingsToStabilization(
  settings: MotionTrackingRecipeSettings,
  current: StabilizationConfig,
): StabilizationConfig {
  const base = createDefaultStabilizationConfig();
  return {
    ...base,
    ...current,
    enabled: current.enabled,
    mode: settings.stabilization.mode,
    strength: settings.stabilization.strength,
    maxZoom: settings.stabilization.maxZoom,
    autoCrop: settings.stabilization.autoCrop,
    cameraLock: settings.stabilization.cameraLock,
    smoothingKernel: settings.stabilization.smoothingKernel,
  };
}

/** コア 18 項目（targetClipId・enabled 非依存）の差分項目数を返す */
export function countMotionTrackingDiffs(
  a: MotionTrackingRecipeSettings,
  b: MotionTrackingRecipeSettings,
): number {
  let diffs = 0;
  if (a.tracking.region.x !== b.tracking.region.x) diffs += 1;
  if (a.tracking.region.y !== b.tracking.region.y) diffs += 1;
  if (a.tracking.region.width !== b.tracking.region.width) diffs += 1;
  if (a.tracking.region.height !== b.tracking.region.height) diffs += 1;
  if (a.tracking.searchRadius !== b.tracking.searchRadius) diffs += 1;
  if (a.tracking.matchMetric !== b.tracking.matchMetric) diffs += 1;
  if (a.tracking.subpixelRefinement !== b.tracking.subpixelRefinement) diffs += 1;
  if (a.tracking.targetKind !== b.tracking.targetKind) diffs += 1;
  if (a.tracking.offsetX !== b.tracking.offsetX) diffs += 1;
  if (a.tracking.offsetY !== b.tracking.offsetY) diffs += 1;
  if (a.tracking.mosaicBlockPx !== b.tracking.mosaicBlockPx) diffs += 1;
  if (Math.abs(a.tracking.scaleMultiplier - b.tracking.scaleMultiplier) > 1e-6) diffs += 1;

  if (a.stabilization.mode !== b.stabilization.mode) diffs += 1;
  if (a.stabilization.strength !== b.stabilization.strength) diffs += 1;
  if (Math.abs(a.stabilization.maxZoom - b.stabilization.maxZoom) > 1e-6) diffs += 1;
  if (a.stabilization.autoCrop !== b.stabilization.autoCrop) diffs += 1;
  if (a.stabilization.cameraLock !== b.stabilization.cameraLock) diffs += 1;
  if (a.stabilization.smoothingKernel !== b.stabilization.smoothingKernel) diffs += 1;

  return diffs;
}

export function isSameMotionTrackingSettings(
  a: MotionTrackingRecipeSettings,
  b: MotionTrackingRecipeSettings,
): boolean {
  return countMotionTrackingDiffs(a, b) === 0;
}

/** クリップ横断コピー＆ペースト用のメモリ上ディープコピー控え */
let clipboardSettings: MotionTrackingRecipeSettings | null = null;

export function copyMotionTrackingSettings(settings: MotionTrackingRecipeSettings): void {
  clipboardSettings = cloneMotionTrackingSettings(normalizeMotionTrackingSettings(settings));
}

export function readMotionTrackingClipboard(): MotionTrackingRecipeSettings | null {
  return clipboardSettings ? cloneMotionTrackingSettings(clipboardSettings) : null;
}

export function clearMotionTrackingClipboard(): void {
  clipboardSettings = null;
}

export function getAllMotionTrackingRecipes(
  customRecipes: readonly MotionTrackingRecipe[],
): readonly MotionTrackingRecipe[] {
  const favs: MotionTrackingRecipe[] = [];
  const rest: MotionTrackingRecipe[] = [];
  for (const r of customRecipes) {
    if (r.builtIn) continue;
    if (r.favorite) favs.push(r);
    else rest.push(r);
  }
  return [...favs, ...BUILT_IN_MOTION_TRACKING_RECIPES, ...rest];
}

export function filterMotionTrackingRecipes(
  recipes: readonly MotionTrackingRecipe[],
  query: string,
): readonly MotionTrackingRecipe[] {
  const q = stripControlChars(query).trim().toLowerCase();
  if (!q) return recipes;
  return recipes.filter(
    (r) => r.name.toLowerCase().includes(q) || r.note.toLowerCase().includes(q),
  );
}

export function detectActiveMotionTrackingRecipeName(
  recipes: readonly MotionTrackingRecipe[],
  current: MotionTrackingRecipeSettings,
): string | null {
  for (const r of recipes) {
    if (isSameMotionTrackingSettings(r.settings, current)) return r.name;
  }
  return null;
}

function makeUniqueRecipeName(baseName: string, existingNames: ReadonlySet<string>): string {
  let idx = 2;
  while (idx < 1000) {
    const candidate = `${baseName} (${idx})`;
    if (!existingNames.has(candidate)) return candidate;
    idx += 1;
  }
  return `${baseName} (${Date.now()})`;
}

export function loadCustomMotionTrackingRecipes(): readonly MotionTrackingRecipe[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(MOTION_TRACKING_RECIPE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: MotionTrackingRecipe[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!isRecord(item)) continue;
      const nameRes = sanitizeText(item.name, 60);
      if (!nameRes.value || isReservedMotionTrackingRecipeName(nameRes.value)) continue;
      if (seen.has(nameRes.value)) continue;
      seen.add(nameRes.value);
      const noteRes = sanitizeText(item.note, 200);
      const favorite = item.favorite === true;
      const settings = normalizeMotionTrackingSettings(item.settings);
      out.push({
        name: nameRes.value,
        note: noteRes.value,
        favorite,
        builtIn: false,
        settings,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomMotionTrackingRecipes(recipes: readonly MotionTrackingRecipe[]): void {
  if (typeof window === "undefined") return;
  try {
    const clean = recipes
      .filter((r) => !r.builtIn && !isReservedMotionTrackingRecipeName(r.name))
      .map((r) => ({
        name: stripControlChars(r.name).trim().slice(0, 60),
        note: stripControlChars(r.note).trim().slice(0, 200),
        favorite: Boolean(r.favorite),
        settings: cloneMotionTrackingSettings(r.settings),
      }));
    window.localStorage.setItem(MOTION_TRACKING_RECIPE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ストレージ容量超過や無効環境ではメモリ状態のみ維持する
  }
}

export function upsertCustomMotionTrackingRecipe(
  customRecipes: readonly MotionTrackingRecipe[],
  input: {
    readonly name: string;
    readonly note: string;
    readonly settings: MotionTrackingRecipeSettings;
    readonly favorite?: boolean;
  },
):
  | {
      readonly ok: true;
      readonly recipes: readonly MotionTrackingRecipe[];
      readonly updated: boolean;
      readonly recipe: MotionTrackingRecipe;
    }
  | { readonly ok: false; readonly message: string } {
  const cleanName = stripControlChars(input.name).trim().slice(0, 60);
  if (!cleanName) {
    return { ok: false, message: "レシピ名を入力してください。" };
  }
  if (isReservedMotionTrackingRecipeName(cleanName)) {
    return {
      ok: false,
      message: `「${cleanName}」は既定レシピ名のため上書きできません。別の名前を付けてください。`,
    };
  }
  const cleanNote = stripControlChars(input.note).trim().slice(0, 200);
  const existingIdx = customRecipes.findIndex((r) => r.name === cleanName);
  const recipe: MotionTrackingRecipe = {
    name: cleanName,
    note: cleanNote,
    favorite: input.favorite ?? (existingIdx >= 0 ? customRecipes[existingIdx].favorite : false),
    builtIn: false,
    settings: cloneMotionTrackingSettings(normalizeMotionTrackingSettings(input.settings)),
  };
  if (existingIdx >= 0) {
    const next = [...customRecipes];
    next[existingIdx] = recipe;
    return { ok: true, recipes: next, updated: true, recipe };
  }
  return { ok: true, recipes: [...customRecipes, recipe], updated: false, recipe };
}

export function toggleFavoriteMotionTrackingRecipe(
  customRecipes: readonly MotionTrackingRecipe[],
  name: string,
): readonly MotionTrackingRecipe[] {
  return customRecipes.map((r) =>
    r.name === name && !r.builtIn ? { ...r, favorite: !r.favorite } : r,
  );
}

export function deleteCustomMotionTrackingRecipe(
  customRecipes: readonly MotionTrackingRecipe[],
  name: string,
): { readonly recipes: readonly MotionTrackingRecipe[]; readonly deleted: boolean } {
  if (isReservedMotionTrackingRecipeName(name)) {
    return { recipes: customRecipes, deleted: false };
  }
  const next = customRecipes.filter((r) => r.name !== name);
  return { recipes: next, deleted: next.length !== customRecipes.length };
}

/** 内部識別子を含まない共有用 JSON パックを書き出す（0 件ガード付き） */
export function exportMotionTrackingPresetPack(
  customRecipes: readonly MotionTrackingRecipe[],
): MotionTrackingPresetExportResult {
  const userOnly = customRecipes.filter((r) => !r.builtIn);
  if (userOnly.length === 0) {
    return {
      ok: false,
      message: "書き出せる自作レシピがありません。先に名前を付けて保存してください。",
    };
  }
  const payload = {
    schema: MOTION_TRACKING_PACK_SCHEMA,
    version: MOTION_TRACKING_PACK_VERSION,
    presets: userOnly.map((r) => {
      const s = normalizeMotionTrackingSettings(r.settings);
      return {
        name: stripControlChars(r.name).trim().slice(0, 60),
        note: stripControlChars(r.note).trim().slice(0, 200),
        favorite: Boolean(r.favorite),
        settings: {
          tracking: {
            region: {
              x: s.tracking.region.x,
              y: s.tracking.region.y,
              width: s.tracking.region.width,
              height: s.tracking.region.height,
            },
            searchRadius: s.tracking.searchRadius,
            matchMetric: s.tracking.matchMetric,
            subpixelRefinement: s.tracking.subpixelRefinement,
            targetKind: s.tracking.targetKind,
            offsetX: s.tracking.offsetX,
            offsetY: s.tracking.offsetY,
            mosaicBlockPx: s.tracking.mosaicBlockPx,
            scaleMultiplier: s.tracking.scaleMultiplier,
          },
          stabilization: {
            mode: s.stabilization.mode,
            strength: s.stabilization.strength,
            maxZoom: s.stabilization.maxZoom,
            autoCrop: s.stabilization.autoCrop,
            cameraLock: s.stabilization.cameraLock,
            smoothingKernel: s.stabilization.smoothingKernel,
          },
        },
      };
    }),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: payload.presets.length,
  };
}

/** 共有用 JSON パックを取り込む（重複 3 方針・範囲/列挙/制御文字サニタイズ・破損防御） */
export function importMotionTrackingPresetPack(
  rawJson: string,
  existingCustom: readonly MotionTrackingRecipe[],
  policy: MotionTrackingImportPolicy,
): MotionTrackingPresetImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, message: "取り込む JSON テキストが空です。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, message: "JSON の形式が壊れています。内容を確認してください。" };
  }
  if (!isRecord(parsed)) {
    return { ok: false, message: "設定パックの形式が不正です。" };
  }
  if (
    parsed.schema !== MOTION_TRACKING_PACK_SCHEMA ||
    parsed.version !== MOTION_TRACKING_PACK_VERSION
  ) {
    return {
      ok: false,
      message:
        "対応していない設定パック形式です（被写体追従・手ブレ補正パック v1 を指定してください）。",
    };
  }
  if (!Array.isArray(parsed.presets)) {
    return { ok: false, message: "設定パック内の presets 配列が見つかりません。" };
  }

  const next = [...existingCustom];
  const usedNames = new Set<string>([...RESERVED_RECIPE_NAMES, ...next.map((r) => r.name)]);

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let renamed = 0;
  let normalized = 0;
  let invalid = 0;
  let protectedBuiltIn = 0;

  for (const rawItem of parsed.presets) {
    if (!isRecord(rawItem)) {
      invalid += 1;
      continue;
    }
    const nameRes = sanitizeText(rawItem.name, 60);
    if (!nameRes.value) {
      invalid += 1;
      continue;
    }
    if (nameRes.changed) normalized += 1;
    const noteRes = sanitizeText(rawItem.note, 200);
    if (noteRes.changed) normalized += 1;
    const fav = rawItem.favorite === true;
    if (rawItem.favorite !== undefined && typeof rawItem.favorite !== "boolean") {
      normalized += 1;
    }
    const settingsRes = normalizeMotionTrackingSettingsWithMeta(rawItem.settings);
    normalized += settingsRes.normalizedCount;

    const baseName = nameRes.value;
    if (isReservedMotionTrackingRecipeName(baseName)) {
      if (policy === "rename") {
        const uniqueName = makeUniqueRecipeName(baseName, usedNames);
        usedNames.add(uniqueName);
        next.push({
          name: uniqueName,
          note: noteRes.value,
          favorite: fav,
          builtIn: false,
          settings: settingsRes.settings,
        });
        renamed += 1;
        added += 1;
      } else {
        protectedBuiltIn += 1;
        skipped += 1;
      }
      continue;
    }

    const existingIdx = next.findIndex((r) => r.name === baseName);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        next[existingIdx] = {
          name: baseName,
          note: noteRes.value,
          favorite: fav,
          builtIn: false,
          settings: settingsRes.settings,
        };
        overwritten += 1;
        continue;
      }
      const uniqueName = makeUniqueRecipeName(baseName, usedNames);
      usedNames.add(uniqueName);
      next.push({
        name: uniqueName,
        note: noteRes.value,
        favorite: fav,
        builtIn: false,
        settings: settingsRes.settings,
      });
      renamed += 1;
      added += 1;
      continue;
    }

    usedNames.add(baseName);
    next.push({
      name: baseName,
      note: noteRes.value,
      favorite: fav,
      builtIn: false,
      settings: settingsRes.settings,
    });
    added += 1;
  }

  return {
    ok: true,
    recipes: next,
    summary: { added, overwritten, skipped, renamed, normalized, invalid, protectedBuiltIn },
  };
}
