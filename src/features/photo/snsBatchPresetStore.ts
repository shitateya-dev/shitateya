import type {
  SnsBatchDeliveryMode,
  SnsExportImageFormat,
  SnsFitMode,
  SnsVariantConfig,
} from "./snsBatchExportEngine";

export type SnsImportPolicy = "skip" | "overwrite" | "rename";
export type SnsExportFormat = "markdown" | "csv" | "json";

export interface SnsBatchVariantSnapshot {
  labelJa: string;
  width: number;
  height: number;
  enabled: boolean;
  fitMode: SnsFitMode;
  focalX: number;
  focalY: number;
  blurRadiusPx: number;
  backgroundColor: string;
}

export interface SnsBatchBundlePayload {
  format: SnsExportImageFormat;
  quality: number;
  deliveryMode: SnsBatchDeliveryMode;
  variants: SnsBatchVariantSnapshot[];
}

export interface SnsBatchBundlePreset {
  id: string;
  name: string;
  memo: string;
  favorite: boolean;
  builtIn: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  payload: SnsBatchBundlePayload;
}

export interface SnsBatchAbSnapshot {
  label: string;
  capturedAtIso: string;
  payload: SnsBatchBundlePayload;
}

export interface SnsBatchAbDiff {
  enabledDelta: number;
  changedCount: number;
  summary: string;
}

export interface SnsBatchHistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface SnsStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface SnsPresetMutationResult {
  ok: boolean;
  presets: SnsBatchBundlePreset[];
  message: string;
  affectedId?: string;
}

export interface SnsJsonImportResult {
  ok: boolean;
  presets: SnsBatchBundlePreset[];
  added: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  warnings: string[];
  message: string;
}

export const SNS_BUNDLE_STORAGE_KEY = "shitateya.snsBatch.bundles.v1";
export const SNS_PACK_SCHEMA = "shitateya.sns-batch-pack";
export const SNS_PACK_VERSION = 1;
export const MAX_SNS_HISTORY = 50;
export const MAX_SNS_NAME_LEN = 40;
export const MAX_SNS_MEMO_LEN = 120;
export const MAX_SNS_VARIANTS = 24;
export const SNS_DIM_MIN = 64;
export const SNS_DIM_MAX = 8192;
export const SNS_QUALITY_MIN = 10;
export const SNS_QUALITY_MAX = 100;
export const SNS_BLUR_MIN = 8;
export const SNS_BLUR_MAX = 48;
export const DEFAULT_SNS_BG_HEX = "#111827";

const BUILT_IN_TS = "2026-01-01T00:00:00.000Z";
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|char|track|clip|proj|preset|node|asset|sns)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

const VALID_FORMATS = new Set<SnsExportImageFormat>(["png", "jpeg", "webp"]);
const VALID_DELIVERY = new Set<SnsBatchDeliveryMode>(["zip", "individual"]);
const VALID_FIT_MODES = new Set<SnsFitMode>(["cover_crop", "blur_fill", "solid_fill"]);

const FIT_MODE_LABELS: Record<SnsFitMode, string> = {
  cover_crop: "中央クロップ",
  blur_fill: "ぼかし背景",
  solid_fill: "余白カラー",
};

function getDefaultStorage(): SnsStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return (globalThis as { localStorage?: SnsStorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += (code >= 0 && code <= 31) || code === 127 ? " " : raw[i];
  }
  return out;
}

export function sanitizeSnsText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function sanitizeSnsHexColor(raw: unknown, fallback = DEFAULT_SNS_BG_HEX): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toUpperCase();
  return fallback;
}

export function hasSnsInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

function sanitizeVariantEntry(raw: unknown): SnsBatchVariantSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const labelJa = sanitizeSnsText(rec.labelJa, MAX_SNS_NAME_LEN);
  if (!labelJa) return null;
  const fitRaw = rec.fitMode;
  const fitMode: SnsFitMode =
    typeof fitRaw === "string" && VALID_FIT_MODES.has(fitRaw as SnsFitMode)
      ? (fitRaw as SnsFitMode)
      : "cover_crop";
  return {
    labelJa,
    width: Math.round(clampFinite(rec.width, SNS_DIM_MIN, SNS_DIM_MAX, 1080)),
    height: Math.round(clampFinite(rec.height, SNS_DIM_MIN, SNS_DIM_MAX, 1080)),
    enabled: Boolean(rec.enabled),
    fitMode,
    focalX: Math.round(clampFinite(rec.focalX, 0, 1, 0.5) * 100) / 100,
    focalY: Math.round(clampFinite(rec.focalY, 0, 1, 0.5) * 100) / 100,
    blurRadiusPx: Math.round(clampFinite(rec.blurRadiusPx, SNS_BLUR_MIN, SNS_BLUR_MAX, 24)),
    backgroundColor: sanitizeSnsHexColor(rec.backgroundColor),
  };
}

export function sanitizeSnsBundlePayload(raw: unknown): SnsBatchBundlePayload {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const fmtRaw = obj.format;
  const format: SnsExportImageFormat =
    typeof fmtRaw === "string" && VALID_FORMATS.has(fmtRaw as SnsExportImageFormat)
      ? (fmtRaw as SnsExportImageFormat)
      : "png";
  const delRaw = obj.deliveryMode;
  const deliveryMode: SnsBatchDeliveryMode =
    typeof delRaw === "string" && VALID_DELIVERY.has(delRaw as SnsBatchDeliveryMode)
      ? (delRaw as SnsBatchDeliveryMode)
      : "zip";
  const quality = Math.round(clampFinite(obj.quality, SNS_QUALITY_MIN, SNS_QUALITY_MAX, 90));
  const rawList = Array.isArray(obj.variants) ? obj.variants : [];
  const variants: SnsBatchVariantSnapshot[] = [];
  for (const item of rawList) {
    if (variants.length >= MAX_SNS_VARIANTS) break;
    const cleaned = sanitizeVariantEntry(item);
    if (cleaned) variants.push(cleaned);
  }
  return { format, quality, deliveryMode, variants };
}

export function extractSnsBundlePayload(
  format: SnsExportImageFormat,
  quality: number,
  deliveryMode: SnsBatchDeliveryMode,
  variants: readonly SnsVariantConfig[],
): SnsBatchBundlePayload {
  return sanitizeSnsBundlePayload({
    format,
    quality,
    deliveryMode,
    variants: variants.map((v) => ({
      labelJa: v.labelJa,
      width: v.width,
      height: v.height,
      enabled: v.enabled,
      fitMode: v.fitMode,
      focalX: v.focalX,
      focalY: v.focalY,
      blurRadiusPx: v.blurRadiusPx,
      backgroundColor: v.backgroundColor,
    })),
  });
}

export function applySnsBundleToVariants(
  payload: SnsBatchBundlePayload,
  currentVariants: readonly SnsVariantConfig[],
): SnsVariantConfig[] {
  const matchedIndices = new Set<number>();
  const next = currentVariants.map((current) => {
    const idx = payload.variants.findIndex(
      (entry, i) =>
        !matchedIndices.has(i) &&
        (entry.labelJa === current.labelJa ||
          (entry.width === current.width && entry.height === current.height)),
    );
    if (idx < 0) {
      return { ...current, enabled: false };
    }
    matchedIndices.add(idx);
    const entry = payload.variants[idx];
    return {
      ...current,
      enabled: entry.enabled,
      fitMode: entry.fitMode,
      focalX: entry.focalX,
      focalY: entry.focalY,
      blurRadiusPx: entry.blurRadiusPx,
      backgroundColor: entry.backgroundColor,
    };
  });

  payload.variants.forEach((entry, idx) => {
    if (matchedIndices.has(idx)) return;
    if (next.length >= MAX_SNS_VARIANTS) return;
    const slug = `${entry.width}x${entry.height}-${idx + 1}`;
    next.push({
      id: `custom-${slug}-${Date.now().toString(36)}`,
      labelJa: entry.labelJa,
      platformGroup: "カスタム",
      width: entry.width,
      height: entry.height,
      filenameSuffix: `custom_${entry.width}x${entry.height}`,
      enabled: entry.enabled,
      fitMode: entry.fitMode,
      focalX: entry.focalX,
      focalY: entry.focalY,
      blurRadiusPx: entry.blurRadiusPx,
      backgroundColor: entry.backgroundColor,
      isCustom: true,
    });
  });

  return next;
}

const STANDARD_VARIANT_SEEDS: readonly SnsBatchVariantSnapshot[] = [
  {
    labelJa: "YouTube サムネイル",
    width: 1280,
    height: 720,
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: 24,
    backgroundColor: DEFAULT_SNS_BG_HEX,
  },
  {
    labelJa: "Instagram フィード",
    width: 1080,
    height: 1350,
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: 24,
    backgroundColor: DEFAULT_SNS_BG_HEX,
  },
  {
    labelJa: "ストーリーズ / リール / TikTok",
    width: 1080,
    height: 1920,
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: 24,
    backgroundColor: DEFAULT_SNS_BG_HEX,
  },
  {
    labelJa: "正方形投稿 / アイコン",
    width: 1080,
    height: 1080,
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: 24,
    backgroundColor: DEFAULT_SNS_BG_HEX,
  },
  {
    labelJa: "X / OGP カード",
    width: 1200,
    height: 630,
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: 24,
    backgroundColor: DEFAULT_SNS_BG_HEX,
  },
  {
    labelJa: "X タイムライン横長",
    width: 1600,
    height: 900,
    enabled: false,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: 24,
    backgroundColor: DEFAULT_SNS_BG_HEX,
  },
];

export const BUILT_IN_SNS_BUNDLES: readonly SnsBatchBundlePreset[] = [
  {
    id: "builtin-core5-png",
    name: "主要5種（標準PNG）",
    memo: "定番5媒体を無劣化PNG・ZIP一括で書き出す標準構成",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      format: "png",
      quality: 90,
      deliveryMode: "zip",
      variants: STANDARD_VARIANT_SEEDS.map((v) => ({ ...v })),
    },
  },
  {
    id: "builtin-all-webp",
    name: "全サイズ（軽量WebP）",
    memo: "全6媒体を軽量WebP(82%)・ZIP一括で入稿する構成",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      format: "webp",
      quality: 82,
      deliveryMode: "zip",
      variants: STANDARD_VARIANT_SEEDS.map((v) => ({ ...v, enabled: true })),
    },
  },
  {
    id: "builtin-vertical-blur",
    name: "縦長・正方形（ぼかし背景）",
    memo: "Instagram・縦型ショート・正方形をぼかし背景で崩さず展開",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      format: "png",
      quality: 90,
      deliveryMode: "zip",
      variants: STANDARD_VARIANT_SEEDS.map((v) => ({
        ...v,
        enabled: v.width <= v.height,
        fitMode: "blur_fill",
      })),
    },
  },
  {
    id: "builtin-web-jpeg",
    name: "横長OGP・配信（JPEG）",
    memo: "YouTube・X・OGP横長をJPEG(85%)・余白カラーで個別保存",
    favorite: false,
    builtIn: true,
    createdAtIso: BUILT_IN_TS,
    updatedAtIso: BUILT_IN_TS,
    payload: {
      format: "jpeg",
      quality: 85,
      deliveryMode: "individual",
      variants: STANDARD_VARIANT_SEEDS.map((v) => ({
        ...v,
        enabled: v.width > v.height,
        fitMode: "solid_fill",
        backgroundColor: DEFAULT_SNS_BG_HEX,
      })),
    },
  },
];

const BUILT_IN_NAMES = new Set(BUILT_IN_SNS_BUNDLES.map((p) => p.name.toLowerCase()));

function clonePayload(p: SnsBatchBundlePayload): SnsBatchBundlePayload {
  return {
    format: p.format,
    quality: p.quality,
    deliveryMode: p.deliveryMode,
    variants: p.variants.map((v) => ({ ...v })),
  };
}

export function isSnsPayloadEqual(a: SnsBatchBundlePayload, b: SnsBatchBundlePayload): boolean {
  if (
    a.format !== b.format ||
    a.quality !== b.quality ||
    a.deliveryMode !== b.deliveryMode ||
    a.variants.length !== b.variants.length
  ) {
    return false;
  }
  return a.variants.every((v, idx) => {
    const o = b.variants[idx];
    return (
      v.labelJa === o.labelJa &&
      v.width === o.width &&
      v.height === o.height &&
      v.enabled === o.enabled &&
      v.fitMode === o.fitMode &&
      v.focalX === o.focalX &&
      v.focalY === o.focalY &&
      v.blurRadiusPx === o.blurRadiusPx &&
      v.backgroundColor === o.backgroundColor
    );
  });
}

export function formatSnsPayloadSummary(payload: SnsBatchBundlePayload): string {
  const count = payload.variants.filter((v) => v.enabled).length;
  const fmt =
    payload.format === "png" ? "PNG" : `${payload.format.toUpperCase()} ${payload.quality}%`;
  return `${count}サイズ · ${fmt} · ${payload.deliveryMode === "zip" ? "ZIP" : "個別"}`;
}

export function createInitialSnsBundles(): SnsBatchBundlePreset[] {
  return BUILT_IN_SNS_BUNDLES.map((p) => ({ ...p, payload: clonePayload(p.payload) }));
}

function makeBundleId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 16);
  return `bundle-${slug || "sns"}-${Date.now().toString(36)}-${idx}`;
}

export function loadSnsBundles(storage?: SnsStorageLike | null): SnsBatchBundlePreset[] {
  const store = storage === undefined ? getDefaultStorage() : storage;
  const base = createInitialSnsBundles();
  if (!store) return base;
  try {
    const raw = store.getItem(SNS_BUNDLE_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return base;
    const data = parsed as { custom?: unknown; favoriteIds?: unknown };
    const favSet = new Set<string>(
      Array.isArray(data.favoriteIds)
        ? data.favoriteIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = base.map((p) => ({ ...p, favorite: favSet.has(p.id) }));
    const customList: SnsBatchBundlePreset[] = [];
    const seen = new Set(BUILT_IN_NAMES);
    if (Array.isArray(data.custom)) {
      data.custom.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const name = sanitizeSnsText(rec.name, MAX_SNS_NAME_LEN);
        if (!name || seen.has(name.toLowerCase())) return;
        seen.add(name.toLowerCase());
        const safeId =
          typeof rec.id === "string" && rec.id.startsWith("bundle-")
            ? rec.id
            : makeBundleId(name, idx);
        const createdAtIso =
          typeof rec.createdAtIso === "string" ? rec.createdAtIso : new Date().toISOString();
        customList.push({
          id: safeId,
          name,
          memo: sanitizeSnsText(rec.memo, MAX_SNS_MEMO_LEN),
          favorite: Boolean(rec.favorite) || favSet.has(safeId),
          builtIn: false,
          createdAtIso,
          updatedAtIso: typeof rec.updatedAtIso === "string" ? rec.updatedAtIso : createdAtIso,
          payload: sanitizeSnsBundlePayload(rec.payload),
        });
      });
    }
    return [...customList, ...mergedBuiltIns];
  } catch {
    return base;
  }
}

export function saveSnsBundles(
  presets: readonly SnsBatchBundlePreset[],
  storage?: SnsStorageLike | null,
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const custom = presets.filter((p) => !p.builtIn);
    const favoriteIds = presets.filter((p) => p.favorite).map((p) => p.id);
    store.setItem(SNS_BUNDLE_STORAGE_KEY, JSON.stringify({ version: 1, custom, favoriteIds }));
    return true;
  } catch {
    return false;
  }
}

export function addSnsBundle(
  presets: readonly SnsBatchBundlePreset[],
  input: { name: string; memo: string; payload: SnsBatchBundlePayload },
): SnsPresetMutationResult {
  const name = sanitizeSnsText(input.name, MAX_SNS_NAME_LEN);
  if (!name) {
    return { ok: false, presets: [...presets], message: "バンドル名を入力してください。" };
  }
  if (BUILT_IN_NAMES.has(name.toLowerCase())) {
    return {
      ok: false,
      presets: [...presets],
      message: `「${name}」は既定バンドル名のため上書きできません。`,
    };
  }
  const memo = sanitizeSnsText(input.memo, MAX_SNS_MEMO_LEN);
  const payload = sanitizeSnsBundlePayload(input.payload);
  const nowIso = new Date().toISOString();
  const idx = presets.findIndex((p) => !p.builtIn && p.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0) {
    const existing = presets[idx];
    return {
      ok: true,
      presets: presets.map((p, i) =>
        i === idx ? { ...existing, name, memo, payload, updatedAtIso: nowIso } : p,
      ),
      affectedId: existing.id,
      message: `展開バンドル「${name}」を更新しました。`,
    };
  }
  const created: SnsBatchBundlePreset = {
    id: makeBundleId(name, presets.length + 1),
    name,
    memo,
    favorite: false,
    builtIn: false,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    payload,
  };
  return {
    ok: true,
    presets: [created, ...presets],
    affectedId: created.id,
    message: `展開バンドル「${name}」を保存しました。`,
  };
}

export function toggleFavoriteSnsBundle(
  presets: readonly SnsBatchBundlePreset[],
  id: string,
): SnsPresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象バンドルが見つかりません。" };
  }
  const nextFav = !target.favorite;
  return {
    ok: true,
    presets: presets.map((p) => (p.id === id ? { ...p, favorite: nextFav } : p)),
    affectedId: id,
    message: nextFav
      ? `「${target.name}」を★先頭固定しました。`
      : `「${target.name}」の★固定を解除しました。`,
  };
}

export function deleteSnsBundle(
  presets: readonly SnsBatchBundlePreset[],
  id: string,
): SnsPresetMutationResult {
  const target = presets.find((p) => p.id === id);
  if (!target) {
    return { ok: false, presets: [...presets], message: "対象バンドルが見つかりません。" };
  }
  if (target.builtIn) {
    return {
      ok: false,
      presets: [...presets],
      message: `既定「${target.name}」は保護されているため削除できません。`,
    };
  }
  return {
    ok: true,
    presets: presets.filter((p) => p.id !== id),
    affectedId: id,
    message: `展開バンドル「${target.name}」を削除しました。`,
  };
}

export function filterAndSortSnsBundles(
  presets: readonly SnsBatchBundlePreset[],
  query: string,
): SnsBatchBundlePreset[] {
  const q = sanitizeSnsText(query, MAX_SNS_NAME_LEN).toLowerCase();
  const filtered = q
    ? presets.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.memo.toLowerCase().includes(q) ||
          p.payload.variants.some((v) => v.enabled && v.labelJa.toLowerCase().includes(q)),
      )
    : [...presets];
  return [...filtered].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? 1 : -1;
    return 0;
  });
}

export function captureSnsSnapshot(
  label: string,
  payload: SnsBatchBundlePayload,
): SnsBatchAbSnapshot {
  return {
    label: sanitizeSnsText(label, 16) || "案",
    capturedAtIso: new Date().toISOString(),
    payload: clonePayload(sanitizeSnsBundlePayload(payload)),
  };
}

export function computeSnsAbDiff(
  a: SnsBatchAbSnapshot | null,
  b: SnsBatchAbSnapshot | null,
): SnsBatchAbDiff | null {
  if (!a || !b) return null;
  const countA = a.payload.variants.filter((v) => v.enabled).length;
  const countB = b.payload.variants.filter((v) => v.enabled).length;
  const enabledDelta = countB - countA;

  const sig = (
    list: readonly SnsBatchVariantSnapshot[],
    fn: (v: SnsBatchVariantSnapshot) => string,
  ) =>
    list
      .filter((v) => v.enabled)
      .map(fn)
      .join("|");

  const sizesChanged =
    sig(a.payload.variants, (v) => `${v.labelJa}:${v.width}x${v.height}`) !==
    sig(b.payload.variants, (v) => `${v.labelJa}:${v.width}x${v.height}`);
  const fitChanged =
    sig(
      a.payload.variants,
      (v) => `${v.labelJa}:${v.fitMode}:${v.blurRadiusPx}:${v.backgroundColor}`,
    ) !==
    sig(
      b.payload.variants,
      (v) => `${v.labelJa}:${v.fitMode}:${v.blurRadiusPx}:${v.backgroundColor}`,
    );
  const focalChanged =
    sig(a.payload.variants, (v) => `${v.labelJa}:${v.focalX.toFixed(2)},${v.focalY.toFixed(2)}`) !==
    sig(b.payload.variants, (v) => `${v.labelJa}:${v.focalX.toFixed(2)},${v.focalY.toFixed(2)}`);

  const changedCount =
    (sizesChanged ? 1 : 0) +
    (a.payload.format !== b.payload.format ? 1 : 0) +
    (a.payload.quality !== b.payload.quality ? 1 : 0) +
    (a.payload.deliveryMode !== b.payload.deliveryMode ? 1 : 0) +
    (fitChanged || focalChanged ? 1 : 0);

  return {
    enabledDelta,
    changedCount,
    summary: `サイズ数差 ${enabledDelta >= 0 ? "+" : ""}${enabledDelta} / 変更${changedCount}項目`,
  };
}

export function createSnsHistory<T>(initial: T): SnsBatchHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushSnsHistory(
  history: SnsBatchHistoryState<SnsBatchBundlePayload>,
  next: SnsBatchBundlePayload,
  maxSteps: number = MAX_SNS_HISTORY,
): SnsBatchHistoryState<SnsBatchBundlePayload> {
  const safeNext = sanitizeSnsBundlePayload(next);
  if (isSnsPayloadEqual(history.present, safeNext)) return history;
  const limit = Math.max(1, Math.floor(clampFinite(maxSteps, 1, 200, MAX_SNS_HISTORY)));
  const past = [...history.past, clonePayload(history.present)];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, present: safeNext, future: [] };
}

export function undoSnsHistory<T>(history: SnsBatchHistoryState<T>): SnsBatchHistoryState<T> {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoSnsHistory<T>(history: SnsBatchHistoryState<T>): SnsBatchHistoryState<T> {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
  };
}

function escapeCsvCell(raw: string): string {
  const cleaned = stripControlChars(raw).replace(INTERNAL_ID_OR_PATH_PATTERN, "");
  const safe = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export interface SnsExportInput {
  baseFileName: string;
  payload: SnsBatchBundlePayload;
  presets: readonly SnsBatchBundlePreset[];
  snapshotA?: SnsBatchAbSnapshot | null;
  snapshotB?: SnsBatchAbSnapshot | null;
}

function formatRatio(w: number, h: number): string {
  if (Math.abs(w / h - 1200 / 630) < 0.015) return "1.91:1";
  const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y));
  const d = gcd(w, h);
  return `${Math.round(w / d)}:${Math.round(h / d)}`;
}

export function buildSnsMarkdownReport(input: SnsExportInput): string {
  const safeBase = sanitizeSnsText(input.baseFileName, 40) || "shitateya_sns";
  const p = sanitizeSnsBundlePayload(input.payload);
  const enabled = p.variants.filter((v) => v.enabled);
  const ext = p.format === "jpeg" ? "jpg" : p.format;
  const lines: string[] = [
    `# SNS 一括展開 納品仕様書：${safeBase}`,
    "",
    `- 出力形式: ${p.format.toUpperCase()}${p.format === "png" ? "" : `（画質 ${p.quality}%）`}`,
    `- 保存形式: ${p.deliveryMode === "zip" ? "ZIP 一括アーカイブ" : "個別ファイル"}`,
    `- 選択サイズ数: ${enabled.length} 件`,
  ];
  const diff = computeSnsAbDiff(input.snapshotA ?? null, input.snapshotB ?? null);
  if (diff) {
    lines.push(`- 2案比較 (A→B): ${diff.summary}`);
  }
  lines.push("", "## 展開サイズ一覧", "");
  if (enabled.length === 0) {
    lines.push("- （現在選択中のサイズはありません）");
  } else {
    for (const v of enabled) {
      const fx = Math.round(v.focalX * 100);
      const fy = Math.round(v.focalY * 100);
      const extra =
        v.fitMode === "blur_fill"
          ? ` / ぼかし ${v.blurRadiusPx}px`
          : v.fitMode === "solid_fill"
            ? ` / 余白 ${v.backgroundColor}`
            : "";
      lines.push(
        `- ${v.labelJa}（${v.width}×${v.height} / ${formatRatio(v.width, v.height)}）— ${FIT_MODE_LABELS[v.fitMode]}（基準 ${fx}%×${fy}%${extra}）— 出力名: ${safeBase}_${v.width}x${v.height}.${ext}`,
      );
    }
  }
  const custom = input.presets.filter((x) => !x.builtIn);
  if (custom.length > 0) {
    lines.push("", "## 独自展開バンドル", "");
    for (const item of custom) {
      lines.push(
        `- ${item.favorite ? "★ " : ""}${item.name}（${formatSnsPayloadSummary(item.payload)}）${item.memo ? ` — ${item.memo}` : ""}`,
      );
    }
  }
  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildSnsCsvReport(input: SnsExportInput): string {
  const safeBase = sanitizeSnsText(input.baseFileName, 40) || "shitateya_sns";
  const p = sanitizeSnsBundlePayload(input.payload);
  const ext = p.format === "jpeg" ? "jpg" : p.format;
  const rows: string[] = [
    ["種別", "名称", "寸法", "比率", "形式", "収め方", "備考"].map(escapeCsvCell).join(","),
  ];
  for (const v of p.variants.filter((x) => x.enabled)) {
    rows.push(
      [
        "展開サイズ",
        v.labelJa,
        `${v.width}x${v.height}`,
        formatRatio(v.width, v.height),
        p.format === "png" ? "PNG" : `${p.format.toUpperCase()} ${p.quality}%`,
        FIT_MODE_LABELS[v.fitMode],
        `基準 ${Math.round(v.focalX * 100)}%x${Math.round(v.focalY * 100)}% / ${safeBase}_${v.width}x${v.height}.${ext}`,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const item of input.presets.filter((x) => !x.builtIn)) {
    rows.push(
      [
        "独自バンドル",
        item.name,
        `${item.payload.variants.filter((v) => v.enabled).length}サイズ`,
        "-",
        item.payload.format === "png"
          ? "PNG"
          : `${item.payload.format.toUpperCase()} ${item.payload.quality}%`,
        item.payload.deliveryMode === "zip" ? "ZIP一括" : "個別",
        item.memo,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildSnsJsonPack(input: SnsExportInput): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const customBundles = input.presets
    .filter((p) => !p.builtIn)
    .map((p) => ({
      name: sanitizeSnsText(p.name, MAX_SNS_NAME_LEN),
      memo: sanitizeSnsText(p.memo, MAX_SNS_MEMO_LEN),
      favorite: Boolean(p.favorite),
      payload: sanitizeSnsBundlePayload(p.payload),
    }));
  const pack = {
    schema: SNS_PACK_SCHEMA,
    version: SNS_PACK_VERSION,
    exportedAtIso: new Date().toISOString(),
    baseFileName: sanitizeSnsText(input.baseFileName, 40) || "shitateya_sns",
    currentPlan: sanitizeSnsBundlePayload(input.payload),
    bundles: customBundles,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: customBundles.length,
    warning:
      customBundles.length === 0
        ? "独自展開バンドルが 0 件のため、現在の展開プランのみ書き出しました。"
        : null,
  };
}

function makeUniqueRenameName(baseName: string, taken: Set<string>): string {
  const trimmed = baseName.slice(0, MAX_SNS_NAME_LEN - 4).trim() || "バンドル";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${trimmed} (${n})`.slice(0, MAX_SNS_NAME_LEN);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} 新規`.slice(0, MAX_SNS_NAME_LEN);
}

export function importSnsJsonPack(
  rawJson: string,
  existingPresets: readonly SnsBatchBundlePreset[],
  policy: SnsImportPolicy,
): SnsJsonImportResult {
  const warnings: string[] = [];
  if (!rawJson?.trim()) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "取り込む JSON データを貼り付けてください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "JSON の形式が破損しているため取り込めませんでした。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックの形式が正しくありません。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== SNS_PACK_SCHEMA || obj.version !== SNS_PACK_VERSION) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "未対応の共有パック形式またはバージョンです。",
    };
  }
  if (!Array.isArray(obj.bundles)) {
    return {
      ok: false,
      presets: [...existingPresets],
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      warnings,
      message: "共有パックに展開バンドル一覧が含まれていません。",
    };
  }

  let next = [...existingPresets];
  const taken = new Set(next.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  obj.bundles.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== "object") {
      skipped += 1;
      warnings.push(`${idx + 1}件目の不正データを除外しました。`);
      return;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawName = sanitizeSnsText(rec.name, MAX_SNS_NAME_LEN);
    if (!rawName) {
      skipped += 1;
      warnings.push(`${idx + 1}件目は名前が空のため除外しました。`);
      return;
    }
    const memo = sanitizeSnsText(rec.memo, MAX_SNS_MEMO_LEN);
    const payload = sanitizeSnsBundlePayload(rec.payload);
    const favorite = Boolean(rec.favorite);

    if (BUILT_IN_NAMES.has(rawName.toLowerCase())) {
      if (policy === "rename") {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeBundleId(finalName, idx),
            name: finalName,
            memo,
            favorite,
            builtIn: false,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            payload,
          },
          ...next,
        ];
        renamed += 1;
        warnings.push(`既定名「${rawName}」と重複したため「${finalName}」で保存しました。`);
      } else {
        skipped += 1;
        warnings.push(`既定「${rawName}」は保護されているためスキップしました。`);
      }
      return;
    }

    const existingIdx = next.findIndex(
      (p) => !p.builtIn && p.name.toLowerCase() === rawName.toLowerCase(),
    );
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
      } else if (policy === "overwrite") {
        const existing = next[existingIdx];
        next = next.map((p, i) =>
          i === existingIdx ? { ...existing, memo, favorite, payload, updatedAtIso: nowIso } : p,
        );
        overwritten += 1;
      } else {
        const finalName = makeUniqueRenameName(rawName, taken);
        taken.add(finalName.toLowerCase());
        next = [
          {
            id: makeBundleId(finalName, idx),
            name: finalName,
            memo,
            favorite,
            builtIn: false,
            createdAtIso: nowIso,
            updatedAtIso: nowIso,
            payload,
          },
          ...next,
        ];
        renamed += 1;
      }
      return;
    }

    taken.add(rawName.toLowerCase());
    next = [
      {
        id: makeBundleId(rawName, idx),
        name: rawName,
        memo,
        favorite,
        builtIn: false,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        payload,
      },
      ...next,
    ];
    added += 1;
  });

  const parts: string[] = [];
  if (added > 0) parts.push(`追加 ${added}件`);
  if (overwritten > 0) parts.push(`上書き ${overwritten}件`);
  if (renamed > 0) parts.push(`別名保存 ${renamed}件`);
  if (skipped > 0) parts.push(`スキップ ${skipped}件`);
  return {
    ok: true,
    presets: next,
    added,
    overwritten,
    renamed,
    skipped,
    warnings,
    message:
      parts.length > 0
        ? `JSON 取り込み完了：${parts.join("・")}。`
        : "取り込む対象バンドルはありませんでした。",
  };
}
