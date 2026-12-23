import {
  type CornerPinKey,
  clampBarrelDistortion,
  clampChromaticAberration,
  clampKeystone,
  clampNormalizedCoord,
  createDefaultCorners,
  LENS_PERSPECTIVE_PRESETS,
  type LensPerspectiveConfig,
  type PerspectiveCornerQuad,
} from "./lensPerspectiveEngine";

export const LENS_PROFILE_STORAGE_KEY = "shitateya.lensPerspectiveProfiles.v1";
export const LENS_PROFILE_FAVORITES_STORAGE_KEY = "shitateya.lensPerspectiveFavoriteIds.v1";
export const LENS_PROFILE_PACK_FORMAT = "shitateya-lens-perspective-profiles" as const;
export const LENS_PROFILE_PACK_VERSION = 1 as const;
export const MAX_LENS_HISTORY = 50;

export const LENS_RESERVED_NAMES: ReadonlySet<string> = new Set(
  LENS_PERSPECTIVE_PRESETS.map((p) => p.label.trim().toLowerCase()),
);

/**
 * `enabled`（バイパス／元画像比較）を除いた全 15 項目のコア補正値。
 * - barrelDistortion / verticalKeystone / horizontalKeystone / autoScaleToFill
 * - chromaticRedCyan / chromaticBlueYellow / cornerPinEnabled (7)
 * - corners.{tl,tr,br,bl}.{x,y} (8)
 */
export interface LensPerspectiveCoreParams {
  readonly barrelDistortion: number;
  readonly chromaticRedCyan: number;
  readonly chromaticBlueYellow: number;
  readonly verticalKeystone: number;
  readonly horizontalKeystone: number;
  readonly autoScaleToFill: boolean;
  readonly cornerPinEnabled: boolean;
  readonly corners: PerspectiveCornerQuad;
}

export interface LensPerspectiveProfile {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly params: LensPerspectiveCoreParams;
  readonly updatedAtIso: string;
}

export type LensImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface LensProfilePackItem {
  readonly name: string;
  readonly memo: string;
  readonly params: LensPerspectiveCoreParams;
}

export interface LensProfilePack {
  readonly format: typeof LENS_PROFILE_PACK_FORMAT;
  readonly version: typeof LENS_PROFILE_PACK_VERSION;
  readonly exportedAtIso: string;
  readonly profiles: LensProfilePackItem[];
}

export interface LensImportStats {
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly corrected: number;
}

const CORNER_KEYS: readonly CornerPinKey[] = ["tl", "tr", "br", "bl"];

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(
  value: unknown,
  maxLen: number,
): {
  readonly text: string;
  readonly corrected: boolean;
} {
  if (typeof value !== "string") {
    return { text: "", corrected: value !== undefined && value !== null };
  }
  const stripped = stripControlChars(value).trim();
  const sliced = stripped.slice(0, maxLen);
  return {
    text: sliced,
    corrected: sliced !== value.trim(),
  };
}

function createProfileId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `lpp_${Date.now().toString(36)}_${rand}`;
}

export function extractLensCoreParams(config: LensPerspectiveConfig): LensPerspectiveCoreParams {
  return {
    barrelDistortion: clampBarrelDistortion(config.barrelDistortion),
    chromaticRedCyan: clampChromaticAberration(config.chromaticRedCyan),
    chromaticBlueYellow: clampChromaticAberration(config.chromaticBlueYellow),
    verticalKeystone: clampKeystone(config.verticalKeystone),
    horizontalKeystone: clampKeystone(config.horizontalKeystone),
    autoScaleToFill: Boolean(config.autoScaleToFill),
    cornerPinEnabled: Boolean(config.cornerPinEnabled),
    corners: {
      tl: {
        x: clampNormalizedCoord(config.corners.tl.x),
        y: clampNormalizedCoord(config.corners.tl.y),
      },
      tr: {
        x: clampNormalizedCoord(config.corners.tr.x),
        y: clampNormalizedCoord(config.corners.tr.y),
      },
      br: {
        x: clampNormalizedCoord(config.corners.br.x),
        y: clampNormalizedCoord(config.corners.br.y),
      },
      bl: {
        x: clampNormalizedCoord(config.corners.bl.x),
        y: clampNormalizedCoord(config.corners.bl.y),
      },
    },
  };
}

export function cloneLensCoreParams(params: LensPerspectiveCoreParams): LensPerspectiveCoreParams {
  return {
    barrelDistortion: params.barrelDistortion,
    chromaticRedCyan: params.chromaticRedCyan,
    chromaticBlueYellow: params.chromaticBlueYellow,
    verticalKeystone: params.verticalKeystone,
    horizontalKeystone: params.horizontalKeystone,
    autoScaleToFill: params.autoScaleToFill,
    cornerPinEnabled: params.cornerPinEnabled,
    corners: {
      tl: { x: params.corners.tl.x, y: params.corners.tl.y },
      tr: { x: params.corners.tr.x, y: params.corners.tr.y },
      br: { x: params.corners.br.x, y: params.corners.br.y },
      bl: { x: params.corners.bl.x, y: params.corners.bl.y },
    },
  };
}

export function applyLensCoreParams(
  base: LensPerspectiveConfig,
  params: LensPerspectiveCoreParams,
): LensPerspectiveConfig {
  const safe = cloneLensCoreParams(params);
  return {
    ...base,
    enabled: base.enabled, // Preserve independent bypass state
    barrelDistortion: safe.barrelDistortion,
    chromaticRedCyan: safe.chromaticRedCyan,
    chromaticBlueYellow: safe.chromaticBlueYellow,
    verticalKeystone: safe.verticalKeystone,
    horizontalKeystone: safe.horizontalKeystone,
    autoScaleToFill: safe.autoScaleToFill,
    cornerPinEnabled: safe.cornerPinEnabled,
    corners: safe.corners,
  };
}

export function lensCoreParamsSignature(params: LensPerspectiveCoreParams): string {
  const c = params.corners;
  return [
    params.barrelDistortion,
    params.chromaticRedCyan,
    params.chromaticBlueYellow,
    params.verticalKeystone,
    params.horizontalKeystone,
    params.autoScaleToFill ? 1 : 0,
    params.cornerPinEnabled ? 1 : 0,
    c.tl.x,
    c.tl.y,
    c.tr.x,
    c.tr.y,
    c.br.x,
    c.br.y,
    c.bl.x,
    c.bl.y,
  ].join("|");
}

/**
 * バイパス状態（`enabled`）を除いた全 15 項目の差分件数を返す。
 */
export function countLensPerspectiveDiffItems(
  a: LensPerspectiveCoreParams,
  b: LensPerspectiveCoreParams,
): number {
  let diff = 0;
  if (Math.abs(a.barrelDistortion - b.barrelDistortion) > 1e-6) diff += 1;
  if (Math.abs(a.chromaticRedCyan - b.chromaticRedCyan) > 1e-6) diff += 1;
  if (Math.abs(a.chromaticBlueYellow - b.chromaticBlueYellow) > 1e-6) diff += 1;
  if (Math.abs(a.verticalKeystone - b.verticalKeystone) > 1e-6) diff += 1;
  if (Math.abs(a.horizontalKeystone - b.horizontalKeystone) > 1e-6) diff += 1;
  if (a.autoScaleToFill !== b.autoScaleToFill) diff += 1;
  if (a.cornerPinEnabled !== b.cornerPinEnabled) diff += 1;
  for (const k of CORNER_KEYS) {
    if (Math.abs(a.corners[k].x - b.corners[k].x) > 1e-6) diff += 1;
    if (Math.abs(a.corners[k].y - b.corners[k].y) > 1e-6) diff += 1;
  }
  return diff;
}

export function sanitizeLensCoreParamsWithStats(raw: unknown): {
  readonly params: LensPerspectiveCoreParams;
  readonly corrected: number;
} {
  const defaultCorners = createDefaultCorners();
  let corrected = 0;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      params: {
        barrelDistortion: 0,
        chromaticRedCyan: 0,
        chromaticBlueYellow: 0,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        autoScaleToFill: true,
        cornerPinEnabled: false,
        corners: defaultCorners,
      },
      corrected: 1,
    };
  }
  const obj = raw as Record<string, unknown>;

  const sanitizeNum = (
    value: unknown,
    fallback: number,
    clampFn: (n: number) => number,
  ): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      corrected += 1;
      return fallback;
    }
    const clamped = clampFn(value);
    if (Math.abs(clamped - value) > 1e-6) corrected += 1;
    return clamped;
  };

  const sanitizeBool = (value: unknown, fallback: boolean): boolean => {
    if (typeof value !== "boolean") {
      if (value !== undefined) corrected += 1;
      return fallback;
    }
    return value;
  };

  const rawCorners =
    obj.corners && typeof obj.corners === "object" && !Array.isArray(obj.corners)
      ? (obj.corners as Record<string, unknown>)
      : null;
  if (!rawCorners && obj.corners !== undefined) corrected += 1;

  const parseCorner = (key: CornerPinKey): { readonly x: number; readonly y: number } => {
    const fb = defaultCorners[key];
    const entry = rawCorners?.[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      if (entry !== undefined) corrected += 1;
      return { x: fb.x, y: fb.y };
    }
    const pt = entry as Record<string, unknown>;
    return {
      x: sanitizeNum(pt.x, fb.x, clampNormalizedCoord),
      y: sanitizeNum(pt.y, fb.y, clampNormalizedCoord),
    };
  };

  return {
    params: {
      barrelDistortion: sanitizeNum(obj.barrelDistortion, 0, clampBarrelDistortion),
      chromaticRedCyan: sanitizeNum(obj.chromaticRedCyan, 0, clampChromaticAberration),
      chromaticBlueYellow: sanitizeNum(obj.chromaticBlueYellow, 0, clampChromaticAberration),
      verticalKeystone: sanitizeNum(obj.verticalKeystone, 0, clampKeystone),
      horizontalKeystone: sanitizeNum(obj.horizontalKeystone, 0, clampKeystone),
      autoScaleToFill: sanitizeBool(obj.autoScaleToFill, true),
      cornerPinEnabled: sanitizeBool(obj.cornerPinEnabled, false),
      corners: {
        tl: parseCorner("tl"),
        tr: parseCorner("tr"),
        br: parseCorner("br"),
        bl: parseCorner("bl"),
      },
    },
    corrected,
  };
}

// Shared deep-copy clipboard across layers/photos in this session
let sharedLensClipboard: LensPerspectiveCoreParams | null = null;

export function copyLensCoreParamsToClipboard(params: LensPerspectiveCoreParams): void {
  sharedLensClipboard = cloneLensCoreParams(params);
}

export function readLensCoreParamsFromClipboard(): LensPerspectiveCoreParams | null {
  return sharedLensClipboard ? cloneLensCoreParams(sharedLensClipboard) : null;
}

export function clearLensClipboardForTests(): void {
  sharedLensClipboard = null;
}

function getStorageSafe(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadLensProfiles(storage?: Storage | null): LensPerspectiveProfile[] {
  const s = getStorageSafe(storage);
  if (!s) return [];
  try {
    const raw = s.getItem(LENS_PROFILE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: LensPerspectiveProfile[] = [];
    const seenNames = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const nameRes = cleanText(obj.name, 48);
      if (!nameRes.text) continue;
      const lower = nameRes.text.toLowerCase();
      if (LENS_RESERVED_NAMES.has(lower) || seenNames.has(lower)) continue;
      seenNames.add(lower);
      const memoRes = cleanText(obj.memo, 120);
      const { params } = sanitizeLensCoreParamsWithStats(obj.params);
      const id =
        typeof obj.id === "string" && obj.id.startsWith("lpp_") ? obj.id : createProfileId();
      const updatedAtIso =
        typeof obj.updatedAtIso === "string" ? obj.updatedAtIso : new Date().toISOString();
      out.push({ id, name: nameRes.text, memo: memoRes.text, params, updatedAtIso });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveLensProfiles(
  profiles: readonly LensPerspectiveProfile[],
  storage?: Storage | null,
): void {
  const s = getStorageSafe(storage);
  if (!s) return;
  try {
    s.setItem(LENS_PROFILE_STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore quota / privacy errors safely
  }
}

export function loadLensFavoriteIds(
  validIds: ReadonlySet<string>,
  storage?: Storage | null,
): string[] {
  const s = getStorageSafe(storage);
  if (!s) return [];
  try {
    const raw = s.getItem(LENS_PROFILE_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of parsed) {
      if (typeof id === "string" && validIds.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveLensFavoriteIds(ids: readonly string[], storage?: Storage | null): void {
  const s = getStorageSafe(storage);
  if (!s) return;
  try {
    s.setItem(LENS_PROFILE_FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore quota / privacy errors safely
  }
}

export function validateNewLensProfileName(
  rawName: string,
  existing: readonly LensPerspectiveProfile[],
): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly error: string } {
  const { text: name } = cleanText(rawName, 48);
  if (!name) {
    return { ok: false, error: "プロファイル名を入力してください。" };
  }
  const lower = name.toLowerCase();
  if (LENS_RESERVED_NAMES.has(lower)) {
    return {
      ok: false,
      error: `「${name}」は既定プリセット名のため使用できません。別の名前を付けてください。`,
    };
  }
  if (existing.some((p) => p.name.toLowerCase() === lower)) {
    return {
      ok: false,
      error: `「${name}」はすでに登録されています。別の名前を付けてください。`,
    };
  }
  return { ok: true, name };
}

export function addLensProfile(
  existing: readonly LensPerspectiveProfile[],
  rawName: string,
  rawMemo: string,
  params: LensPerspectiveCoreParams,
  nowIso = new Date().toISOString(),
):
  | {
      readonly ok: true;
      readonly profiles: LensPerspectiveProfile[];
      readonly added: LensPerspectiveProfile;
    }
  | { readonly ok: false; readonly error: string } {
  const check = validateNewLensProfileName(rawName, existing);
  if (!check.ok) return check;
  const { text: memo } = cleanText(rawMemo, 120);
  const added: LensPerspectiveProfile = {
    id: createProfileId(),
    name: check.name,
    memo,
    params: cloneLensCoreParams(params),
    updatedAtIso: nowIso,
  };
  return { ok: true, profiles: [...existing, added], added };
}

export function filterAndSortLensProfiles(
  profiles: readonly LensPerspectiveProfile[],
  favoriteIds: ReadonlySet<string>,
  query: string,
): LensPerspectiveProfile[] {
  const lowerQuery = query.trim().toLowerCase();
  const filtered = lowerQuery
    ? profiles.filter(
        (p) =>
          p.name.toLowerCase().includes(lowerQuery) || p.memo.toLowerCase().includes(lowerQuery),
      )
    : [...profiles];
  return filtered.sort((a, b) => {
    const af = favoriteIds.has(a.id) ? 0 : 1;
    const bf = favoriteIds.has(b.id) ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.name.localeCompare(b.name, "ja");
  });
}

/**
 * 内部識別子（`lpp_`, `"id"`）を含まない共有 JSON パックを生成する。
 */
export function exportLensProfilePack(
  profiles: readonly LensPerspectiveProfile[],
  nowIso = new Date().toISOString(),
): { readonly ok: true; readonly json: string } | { readonly ok: false; readonly error: string } {
  if (profiles.length === 0) {
    return {
      ok: false,
      error: "書き出せる自作プロファイルがありません。先に 1 件以上保存してください。",
    };
  }
  const pack: LensProfilePack = {
    format: LENS_PROFILE_PACK_FORMAT,
    version: LENS_PROFILE_PACK_VERSION,
    exportedAtIso: nowIso,
    profiles: profiles.map((p) => ({
      name: stripControlChars(p.name).trim(),
      memo: stripControlChars(p.memo).trim(),
      params: cloneLensCoreParams(p.params),
    })),
  };
  return { ok: true, json: JSON.stringify(pack, null, 2) };
}

function makeUniqueRename(baseName: string, usedLowerNames: ReadonlySet<string>): string {
  for (let i = 2; i < 999; i += 1) {
    const candidate = `${baseName} (${i})`.slice(0, 48);
    if (
      !usedLowerNames.has(candidate.toLowerCase()) &&
      !LENS_RESERVED_NAMES.has(candidate.toLowerCase())
    ) {
      return candidate;
    }
  }
  return `${baseName.slice(0, 40)}_${Date.now().toString(36).slice(-4)}`;
}

export function importLensProfilePack(
  rawJson: string,
  existing: readonly LensPerspectiveProfile[],
  policy: LensImportConflictPolicy,
  nowIso = new Date().toISOString(),
):
  | {
      readonly ok: true;
      readonly profiles: LensPerspectiveProfile[];
      readonly stats: LensImportStats;
    }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "取り込む JSON を入力またはファイル選択してください。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "JSON の構文が正しくありません。内容を確認してください。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "レンズプロファイル共有パックの形式が正しくありません。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== LENS_PROFILE_PACK_FORMAT || obj.version !== LENS_PROFILE_PACK_VERSION) {
    return {
      ok: false,
      error: "未対応の共有ファイル形式です（shitateya-lens-perspective-profiles v1 のみ対応）。",
    };
  }
  if (!Array.isArray(obj.profiles)) {
    return { ok: false, error: "プロファイル一覧（profiles）が見つかりません。" };
  }

  const next = [...existing];
  const usedLower = new Set(next.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let rejected = 0;
  let corrected = 0;

  for (const rawItem of obj.profiles) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      rejected += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const nameRes = cleanText(item.name, 48);
    if (nameRes.corrected) corrected += 1;
    if (!nameRes.text) {
      rejected += 1;
      continue;
    }
    const lower = nameRes.text.toLowerCase();
    if (LENS_RESERVED_NAMES.has(lower)) {
      rejected += 1;
      continue;
    }

    const memoRes = cleanText(item.memo, 120);
    if (memoRes.corrected) corrected += 1;
    const sanitized = sanitizeLensCoreParamsWithStats(item.params);
    corrected += sanitized.corrected;

    const existingIdx = next.findIndex((p) => p.name.toLowerCase() === lower);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        const current = next[existingIdx];
        if (!current) continue;
        // Preserve existing internal ID and favorite membership
        next[existingIdx] = {
          id: current.id,
          name: current.name,
          memo: memoRes.text,
          params: sanitized.params,
          updatedAtIso: nowIso,
        };
        overwritten += 1;
        continue;
      }
      // policy === "rename"
      const renamed = makeUniqueRename(nameRes.text, usedLower);
      usedLower.add(renamed.toLowerCase());
      next.push({
        id: createProfileId(),
        name: renamed,
        memo: memoRes.text,
        params: sanitized.params,
        updatedAtIso: nowIso,
      });
      added += 1;
      continue;
    }

    usedLower.add(lower);
    next.push({
      id: createProfileId(),
      name: nameRes.text,
      memo: memoRes.text,
      params: sanitized.params,
      updatedAtIso: nowIso,
    });
    added += 1;
  }

  return {
    ok: true,
    profiles: next,
    stats: { added, overwritten, skipped, rejected, corrected },
  };
}

export function formatLensImportSummary(stats: LensImportStats): string {
  const parts: string[] = [];
  if (stats.added > 0) parts.push(`追加 ${stats.added}件`);
  if (stats.overwritten > 0) parts.push(`上書き ${stats.overwritten}件`);
  if (stats.skipped > 0) parts.push(`スキップ ${stats.skipped}件`);
  if (stats.corrected > 0) parts.push(`補正 ${stats.corrected}件`);
  if (stats.rejected > 0) parts.push(`除外 ${stats.rejected}件`);
  return parts.length > 0
    ? `取り込み完了: ${parts.join("・")}`
    : "取り込み完了: 変更対象はありませんでした";
}
