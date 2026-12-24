import {
  ArrowLeftRight,
  BookmarkPlus,
  Camera,
  ClipboardCopy,
  ClipboardPaste,
  Columns2,
  Download,
  Eye,
  EyeOff,
  Pipette,
  Redo2,
  RotateCcw,
  Rows2,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingKeyEvent, normalizeNumericDraftText } from "../../app/pointerImeGuards";
import {
  attachActiveDragWindowGuards,
  createStudioDragSessionController,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  analyzeShotColorStats,
  applyShotColorMatchToRgbaBuffer,
  applyWhiteBalanceToRgbaBuffer,
  buildColorMatchTestPlate,
  type ColorStatsLab,
  compositeSplitScreenWipe,
  createNeutralWhiteBalanceSolution,
  formatSignedColorDelta,
  type RgbaFrameBuffer,
  solveAutoWhiteBalanceGrayWorld,
  solveWhiteBalanceFromWhitePoint,
  type TestPlateVariant,
  type WhiteBalanceSolution,
  type WipeOrientation,
} from "./colorMatchEngine";
import {
  areCoreSettingsEqual,
  COLOR_MATCH_PACK_SCHEMA,
  COLOR_MATCH_PRESET_STORAGE_KEY,
  COLOR_MATCH_UNDO_LIMIT,
  type ColorMatchCoreSettings,
  type ColorMatchImportDuplicatePolicy,
  type ColorMatchPreset,
  type ColorMatchPresetStoreState,
  copyColorMatchSettingsToClipboard,
  countCoreSettingsDiff,
  deleteColorMatchPreset,
  exportColorMatchPackJson,
  extractCoreSettings,
  filterColorMatchPresets,
  importColorMatchPackJson,
  loadColorMatchPresets,
  mergeCoreSettingsWithWipe,
  readColorMatchSettingsFromClipboard,
  saveColorMatchPreset,
  toggleColorMatchFavorite,
} from "./colorMatchPresetStore";

export type WhiteBalanceMode = "none" | "gray-world" | "white-point";

export type WipeCompareMode = "before-after" | "reference-current";

export interface ReferenceShotProfile {
  readonly id: string;
  readonly label: string;
  readonly source: "capture" | "upload" | "preset";
  readonly stats: ColorStatsLab;
  readonly previewRgba?: RgbaFrameBuffer;
}

export interface ColorMatchWipeConfig {
  readonly whiteBalance: WhiteBalanceSolution;
  /** Auto WB blend factor in [0, 1] */
  readonly whiteBalanceStrength: number;
  /** Sampled white-point sRGB pixel [0..255] */
  readonly whitePointRgb: readonly [number, number, number];
  /** Most recently applied white-balance solver */
  readonly whiteBalanceMode: WhiteBalanceMode;
  /** Registered Reference Shot for Reinhard CIE Lab color transfer */
  readonly referenceShot: ReferenceShotProfile | null;
  /** Shot color match blend factor in [0, 1] */
  readonly matchStrength: number;
  /** Whether the interactive split-screen wipe overlay is active */
  readonly wipeEnabled: boolean;
  /** Wipe divider position in [0, 100] */
  readonly wipePositionPct: number;
  /** Vertical (左右分割) or Horizontal (上下分割) */
  readonly wipeOrientation: WipeOrientation;
  /** Compare Before/After or Reference/Current */
  readonly wipeCompareMode: WipeCompareMode;
}

export interface ColorMatchWipePanelProps {
  readonly config: ColorMatchWipeConfig;
  readonly onChange: (next: ColorMatchWipeConfig) => void;
  readonly onRunAutoWb?: (
    mode: Exclude<WhiteBalanceMode, "none">,
    solution: WhiteBalanceSolution,
  ) => void;
  readonly onCaptureReference?: (reference: ReferenceShotProfile) => void;
  readonly onReset?: () => void;
  /** Optional live RGBA buffer for auto-WB analysis, reference capture, and wipe preview */
  readonly sourceImage?: RgbaFrameBuffer | null;
  readonly disabled?: boolean;
  readonly className?: string;
  /** Optional clip/layer identifier used to reset panel-local undo/AB state on scope switch */
  readonly scopeKey?: string;
}

export interface AutoWbTransitionResult {
  readonly nextConfig: ColorMatchWipeConfig;
  readonly solution: WhiteBalanceSolution;
}

const PREVIEW_WIDTH = 224;
const PREVIEW_HEIGHT = 112;

interface BuiltinReferencePresetSpec {
  readonly id: string;
  readonly label: string;
  readonly variant: TestPlateVariant;
}

const BUILTIN_REFERENCE_SPECS: readonly BuiltinReferencePresetSpec[] = [
  { id: "ref-daylight", label: "昼光ニュートラル", variant: "daylight" },
  { id: "ref-golden", label: "夕景ウォーム", variant: "golden-hour" },
  { id: "ref-cinema", label: "夜景クール", variant: "cool-cinema" },
  { id: "ref-contrast", label: "スタジオ硬調", variant: "studio-contrast" },
];

let cachedBuiltinReferences: readonly ReferenceShotProfile[] | null = null;

/** Returns curated built-in Reference Shots with pre-analyzed CIE Lab distributions. */
export function getBuiltinReferenceShots(): readonly ReferenceShotProfile[] {
  if (cachedBuiltinReferences) return cachedBuiltinReferences;
  cachedBuiltinReferences = BUILTIN_REFERENCE_SPECS.map((spec) => {
    const plate = buildColorMatchTestPlate(PREVIEW_WIDTH, PREVIEW_HEIGHT, spec.variant);
    return {
      id: spec.id,
      label: spec.label,
      source: "preset",
      stats: analyzeShotColorStats(plate.data),
      previewRgba: plate,
    };
  });
  return cachedBuiltinReferences;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 255;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function createDefaultColorMatchWipeConfig(): ColorMatchWipeConfig {
  return {
    whiteBalance: createNeutralWhiteBalanceSolution(),
    whiteBalanceStrength: 1,
    whitePointRgb: [255, 255, 255],
    whiteBalanceMode: "none",
    referenceShot: null,
    matchStrength: 1,
    wipeEnabled: true,
    wipePositionPct: 50,
    wipeOrientation: "vertical",
    wipeCompareMode: "before-after",
  };
}

/**
 * Pure state transition that runs Gray-World or White-Point Auto White Balance
 * and returns the updated panel configuration alongside the solved gains.
 */
export function applyAutoWbToConfig(
  config: ColorMatchWipeConfig,
  rgba: Uint8ClampedArray,
  mode: Exclude<WhiteBalanceMode, "none">,
  whitePointRgb?: readonly [number, number, number],
): AutoWbTransitionResult {
  const sampledRgb: readonly [number, number, number] = whitePointRgb
    ? [clampByte(whitePointRgb[0]), clampByte(whitePointRgb[1]), clampByte(whitePointRgb[2])]
    : config.whitePointRgb;

  const solution =
    mode === "gray-world"
      ? solveAutoWhiteBalanceGrayWorld(rgba)
      : solveWhiteBalanceFromWhitePoint(sampledRgb[0], sampledRgb[1], sampledRgb[2]);

  const nextStrength =
    config.whiteBalanceStrength <= 0 ? 1 : clampUnit(config.whiteBalanceStrength);

  return {
    solution,
    nextConfig: {
      ...config,
      whiteBalance: solution,
      whiteBalanceStrength: nextStrength,
      whitePointRgb: sampledRgb,
      whiteBalanceMode: mode,
    },
  };
}

/** Pure state transition for registering (or clearing) a Reference Shot for CIE Lab matching. */
export function registerReferenceShotInConfig(
  config: ColorMatchWipeConfig,
  reference: ReferenceShotProfile | null,
): ColorMatchWipeConfig {
  if (!reference) {
    return {
      ...config,
      referenceShot: null,
      wipeCompareMode:
        config.wipeCompareMode === "reference-current" ? "before-after" : config.wipeCompareMode,
    };
  }
  return {
    ...config,
    referenceShot: reference,
    matchStrength: config.matchStrength <= 0 ? 1 : clampUnit(config.matchStrength),
  };
}

/** Pure state transition for updating Split-Screen Wipe position, orientation, and compare mode. */
export function updateWipeSettingsInConfig(
  config: ColorMatchWipeConfig,
  patch: Partial<
    Pick<
      ColorMatchWipeConfig,
      "wipeEnabled" | "wipePositionPct" | "wipeOrientation" | "wipeCompareMode"
    >
  >,
): ColorMatchWipeConfig {
  const nextCompareMode =
    patch.wipeCompareMode === "reference-current" && !config.referenceShot
      ? "before-after"
      : (patch.wipeCompareMode ?? config.wipeCompareMode);

  return {
    ...config,
    wipeEnabled: patch.wipeEnabled ?? config.wipeEnabled,
    wipePositionPct:
      patch.wipePositionPct !== undefined
        ? clampPct(patch.wipePositionPct)
        : clampPct(config.wipePositionPct),
    wipeOrientation: patch.wipeOrientation ?? config.wipeOrientation,
    wipeCompareMode: nextCompareMode,
  };
}

/**
 * Executes the full non-destructive Color Match pixel pipeline:
 * 1. Auto White Balance (if active and strength > 0)
 * 2. Reinhard CIE Lab Shot Color Match (if a Reference Shot is registered and strength > 0)
 */
export function applyFullColorMatchPipeline(
  sourceRgba: Uint8ClampedArray,
  config: ColorMatchWipeConfig,
): Uint8ClampedArray {
  let working = sourceRgba;
  if (config.whiteBalanceMode !== "none" && config.whiteBalanceStrength > 0) {
    working = applyWhiteBalanceToRgbaBuffer(
      working,
      config.whiteBalance,
      config.whiteBalanceStrength,
    );
  }
  if (config.referenceShot && config.matchStrength > 0) {
    working = applyShotColorMatchToRgbaBuffer(
      working,
      config.referenceShot.stats,
      config.matchStrength,
    );
  }
  if (working === sourceRgba) {
    return new Uint8ClampedArray(sourceRgba);
  }
  return working;
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

function parseHexToRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  const r = Number.parseInt(cleaned.slice(0, 2), 16);
  const g = Number.parseInt(cleaned.slice(2, 4), 16);
  const b = Number.parseInt(cleaned.slice(4, 6), 16);
  return [r, g, b];
}

function resizeRgbaNearest(
  src: RgbaFrameBuffer,
  targetWidth: number,
  targetHeight: number,
): Uint8ClampedArray {
  if (src.width === targetWidth && src.height === targetHeight) {
    return src.data;
  }
  const out = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  for (let y = 0; y < targetHeight; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y / targetHeight) * src.height));
    for (let x = 0; x < targetWidth; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x / targetWidth) * src.width));
      const srcOffset = (sy * src.width + sx) * 4;
      const dstOffset = (y * targetWidth + x) * 4;
      out[dstOffset] = src.data[srcOffset];
      out[dstOffset + 1] = src.data[srcOffset + 1];
      out[dstOffset + 2] = src.data[srcOffset + 2];
      out[dstOffset + 3] = src.data[srcOffset + 3];
    }
  }
  return out;
}

function formatLabChip(mean: number, std: number, signed: boolean): string {
  const meanStr = signed && mean > 0 ? `+${mean.toFixed(1)}` : mean.toFixed(1);
  return `${meanStr} ±${std.toFixed(1)}`;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const MAX_PACK_JSON_BYTES = 1_048_576; // UTF-8 1 MiB
const MAX_PACK_JSON_DEPTH = 32;
const MAX_PACK_JSON_NODES = 10_000;
const MAX_PRESET_NAME_UTF16 = 48;
const MAX_PRESET_NOTE_UTF16 = 120;
const MAX_SEARCH_QUERY_UTF16 = 120;
const DANGEROUS_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlOrInvisibleChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function normalizeControlForCompare(text: unknown): string {
  if (typeof text !== "string") return "";
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += text[i];
  }
  return out.trim().toLowerCase();
}

/**
 * Scans raw JSON text and validates only object KEY positions for prototype-pollution
 * names and control/invisible characters (leaving string values untouched for #801 compat).
 */
function inspectRawJsonObjectKeys(raw: string): string | null {
  let i = 0;
  const n = raw.length;
  const skipWs = () => {
    while (i < n) {
      const ch = raw.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) i += 1;
      else break;
    }
  };
  const readJsonStringToken = (): { decoded: string; end: number } | null => {
    if (raw[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < n) {
      const ch = raw[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        const token = raw.slice(start, i + 1);
        i += 1;
        try {
          return { decoded: JSON.parse(token) as string, end: i };
        } catch {
          return null;
        }
      }
      i += 1;
    }
    return null;
  };

  while (i < n) {
    const ch = raw[i];
    if (ch === '"') {
      const parsed = readJsonStringToken();
      if (!parsed) return null;
      skipWs();
      if (raw[i] === ":") {
        if (DANGEROUS_PROTO_KEYS.has(parsed.decoded)) {
          return `禁止されたキー「${parsed.decoded}」が含まれているため取り込めません。`;
        }
        if (hasControlOrInvisibleChars(parsed.decoded)) {
          return "キー名に制御文字または不可視文字が含まれているため取り込めません。";
        }
      }
      continue;
    }
    i += 1;
  }
  return null;
}

function validateColorMatchPackJsonStrict(rawText: string): string | null {
  if (!rawText.trim()) {
    return "取り込む共有 JSON を入力してください。";
  }
  if (getUtf8ByteLength(rawText) > MAX_PACK_JSON_BYTES) {
    return "共有 JSON が 1 MiB の上限を超えているため取り込めません。";
  }
  const keyScanErr = inspectRawJsonObjectKeys(rawText);
  if (keyScanErr) return keyScanErr;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return "JSON の形式が壊れているため取り込めませんでした。";
  }

  // Non-recursive structural walk (depth, node count, proto keys, key control chars, non-finite numbers)
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > MAX_PACK_JSON_NODES) {
      return `共有 JSON の要素数が上限（${MAX_PACK_JSON_NODES}）を超えているため取り込めません。`;
    }
    const { value, depth } = current;
    if (typeof value === "number" && !Number.isFinite(value)) {
      return "非有限の数値が含まれているため取り込めません。";
    }
    if (value === null || typeof value !== "object") continue;
    if (depth >= MAX_PACK_JSON_DEPTH) {
      return `共有 JSON の入れ子深さが上限（${MAX_PACK_JSON_DEPTH}）を超えているため取り込めません。`;
    }
    if (Array.isArray(value)) {
      for (let idx = value.length - 1; idx >= 0; idx -= 1) {
        stack.push({ value: value[idx], depth: depth + 1 });
      }
    } else {
      const keys = Object.getOwnPropertyNames(value);
      const record = value as Record<string, unknown>;
      for (const key of keys) {
        if (DANGEROUS_PROTO_KEYS.has(key)) {
          return `禁止されたキー「${key}」が含まれているため取り込めません。`;
        }
        if (hasControlOrInvisibleChars(key)) {
          return "キー名に制御文字または不可視文字が含まれているため取り込めません。";
        }
        stack.push({ value: record[key], depth: depth + 1 });
      }
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "共有パックの構造が正しくありません。";
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== COLOR_MATCH_PACK_SCHEMA) {
    return "対応していない共有パック形式です。";
  }
  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return "取り込める色合わせ設定が含まれていません（0件）。";
  }

  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  for (const item of pack.presets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const normName = normalizeControlForCompare(rec.name);
    if (normName) {
      if (seenNames.has(normName)) {
        return `パック内に重複した設定名「${normName}」が含まれているため取り込めません。`;
      }
      seenNames.add(normName);
    }
    if (typeof rec.id === "string" && rec.id.trim()) {
      const idKey = rec.id.trim();
      if (seenIds.has(idKey)) {
        return `パック内に重複した識別子「${idKey}」が含まれているため取り込めません。`;
      }
      seenIds.add(idKey);
    }
  }
  return null;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readRawStoredPresets(): string | null | undefined {
  const storage = getSafeLocalStorage();
  if (!storage) return undefined;
  try {
    return storage.getItem(COLOR_MATCH_PRESET_STORAGE_KEY);
  } catch {
    return undefined;
  }
}

function restoreRawStoredPresets(prevRaw: string | null | undefined): void {
  if (prevRaw === undefined) return;
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    if (prevRaw === null) storage.removeItem(COLOR_MATCH_PRESET_STORAGE_KEY);
    else storage.setItem(COLOR_MATCH_PRESET_STORAGE_KEY, prevRaw);
  } catch {
    // Ignore rollback storage failures
  }
}

/** Verifies full persisted contents (not only counts/IDs) to catch silent write failures. */
function verifyPersistedColorMatchStore(expected: ColorMatchPresetStoreState): boolean {
  const storage = getSafeLocalStorage();
  if (!storage) return false;
  try {
    const raw = storage.getItem(COLOR_MATCH_PRESET_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<ColorMatchPresetStoreState> | null;
    if (!parsed || !Array.isArray(parsed.presets) || !Array.isArray(parsed.favoriteIds)) {
      return false;
    }
    if (parsed.presets.length !== expected.presets.length) return false;
    const validIds = new Set(expected.presets.map((p) => p.id));
    const expectedFavs = expected.favoriteIds.filter((id) => validIds.has(id));
    if (parsed.favoriteIds.length !== expectedFavs.length) return false;
    for (let i = 0; i < expectedFavs.length; i += 1) {
      if (parsed.favoriteIds[i] !== expectedFavs[i]) return false;
    }
    for (let i = 0; i < expected.presets.length; i += 1) {
      const exp = expected.presets[i];
      const act = parsed.presets[i];
      if (!act || act.id !== exp.id || act.name !== exp.name || act.note !== exp.note) return false;
      if (act.updatedAt !== exp.updatedAt) return false;
      if (!act.settings || !areCoreSettingsEqual(act.settings, exp.settings)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function validateWhitePointDraft(raw: string): { value: number | null; error: string | null } {
  if (hasControlOrInvisibleChars(raw)) {
    return { value: null, error: "制御文字は入力できません。" };
  }
  const normalized = normalizeNumericDraftText(raw);
  if (normalized.length === 0) {
    return { value: null, error: "0〜255 の整数を入力してください。" };
  }
  if (/^[+-]?\d+\.$/.test(normalized)) {
    return { value: null, error: "小数点以下の入力途中です（0〜255 の整数）。" };
  }
  if (!/^[+-]?\d+$/.test(normalized)) {
    return { value: null, error: "0〜255 の整数のみ入力できます。" };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return { value: null, error: "有効な整数を入力してください。" };
  }
  if (parsed < 0 || parsed > 255) {
    return { value: null, error: "0〜255 の範囲で入力してください。" };
  }
  return { value: Object.is(parsed, -0) ? 0 : parsed, error: null };
}

function validateTextDraft(
  raw: string,
  maxLen: number,
  label: string,
  allowEmpty: boolean,
): string | null {
  if (hasControlOrInvisibleChars(raw)) {
    return `${label}に制御文字または不可視文字は使用できません。`;
  }
  if (raw.length > maxLen) {
    return `${label}は ${maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  if (!allowEmpty && !raw.trim()) {
    return `${label}を入力してください。`;
  }
  return null;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return `${fallback}: ${err.message.trim()}`;
  }
  return fallback;
}

function rgbDraftTuple(rgb: readonly [number, number, number]): [string, string, string] {
  return [String(clampByte(rgb[0])), String(clampByte(rgb[1])), String(clampByte(rgb[2]))];
}

export function ColorMatchWipePanel({
  config,
  onChange,
  onRunAutoWb,
  onCaptureReference,
  onReset,
  sourceImage = null,
  disabled = false,
  className = "",
  scopeKey,
}: ColorMatchWipePanelProps) {
  const baseId = useId();
  const [eyedropperArmed, setEyedropperArmed] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [draftWipePct, setDraftWipePct] = useState<number | null>(null);

  // Raw string drafts & per-field validation errors (preserving partial input like "1.")
  const [wpDrafts, setWpDrafts] = useState<[string, string, string]>(() =>
    rgbDraftTuple(config.whitePointRgb),
  );
  const [wpErrors, setWpErrors] = useState<[string | null, string | null, string | null]>([
    null,
    null,
    null,
  ]);
  const [presetNameError, setPresetNameError] = useState<string | null>(null);
  const [presetNoteError, setPresetNoteError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [effectiveSearchQuery, setEffectiveSearchQuery] = useState("");
  const [shareError, setShareError] = useState<string | null>(null);

  // Preset store, shared clipboard, A/B compare, dedicated Undo/Redo & JSON share drawer
  const [presetStore, setPresetStore] = useState(() => loadColorMatchPresets());
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetNoteInput, setPresetNoteInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(
    () => readColorMatchSettingsFromClipboard() !== null,
  );
  const [undoStack, setUndoStack] = useState<ColorMatchCoreSettings[]>([]);
  const [redoStack, setRedoStack] = useState<ColorMatchCoreSettings[]>([]);
  const [slotA, setSlotA] = useState<ColorMatchCoreSettings | null>(null);
  const [slotB, setSlotB] = useState<ColorMatchCoreSettings | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("B");
  const [shareDrawerOpen, setShareDrawerOpen] = useState(false);
  const [shareJsonText, setShareJsonText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<ColorMatchImportDuplicatePolicy>("skip");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const configRef = useRef(config);
  const onChangeRef = useRef(onChange);
  const onRunAutoWbRef = useRef(onRunAutoWb);
  const onCaptureReferenceRef = useRef(onCaptureReference);
  const onResetRef = useRef(onReset);
  const disabledRef = useRef(disabled);
  const lastMoveEventRef = useRef<Event | null>(null);
  const lastEmittedCoreRef = useRef<ColorMatchCoreSettings>(extractCoreSettings(config));
  const prevScopeKeyRef = useRef<string | undefined>(scopeKey);
  const renderPrevScopeKeyRef = useRef<string | undefined>(scopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== scopeKey) {
    renderPrevScopeKeyRef.current = scopeKey;
    scopeEpochRef.current += 1;
  }
  const wipeDragEpochRef = useRef<number | null>(null);
  const focusedEpochRef = useRef<number | null>(null);
  const undoStackRef = useRef<ColorMatchCoreSettings[]>([]);
  const redoStackRef = useRef<ColorMatchCoreSettings[]>([]);
  const slotARef = useRef<ColorMatchCoreSettings | null>(null);
  const slotBRef = useRef<ColorMatchCoreSettings | null>(null);
  const activeSlotRef = useRef<"A" | "B">("B");
  const presetStoreRef = useRef(presetStore);
  const opLocksRef = useRef<Map<string, boolean>>(new Map());
  const uploadGenRef = useRef(0);
  const isMountedRef = useRef(true);
  const pendingObjectUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const wpFocusedRef = useRef<[boolean, boolean, boolean]>([false, false, false]);
  const skipNextWpBlurRef = useRef<[boolean, boolean, boolean]>([false, false, false]);
  const wpOriginRef = useRef<[string, string, string]>(rgbDraftTuple(config.whitePointRgb));
  const eyedropperArmedRef = useRef(eyedropperArmed);
  const focusedFieldRef = useRef<
    { kind: "wp"; channel: 0 | 1 | 2 } | { kind: "name" | "note" | "search" | "share" } | null
  >(null);
  const tryEscapeFocusedFieldRef = useRef<() => boolean>(() => false);
  const presetNameOriginRef = useRef("");
  const presetNoteOriginRef = useRef("");
  const searchOriginRef = useRef("");
  const shareJsonOriginRef = useRef("");
  const skipNextPresetNameBlurRef = useRef(false);
  const skipNextPresetNoteBlurRef = useRef(false);
  const skipNextSearchBlurRef = useRef(false);

  configRef.current = config;
  onChangeRef.current = onChange;
  onRunAutoWbRef.current = onRunAutoWb;
  onCaptureReferenceRef.current = onCaptureReference;
  onResetRef.current = onReset;
  disabledRef.current = disabled;
  presetStoreRef.current = presetStore;
  eyedropperArmedRef.current = eyedropperArmed;

  const acquireOpLock = useCallback((op: string, targetId = "panel"): boolean => {
    const key = `${op}:${targetId}`;
    if (opLocksRef.current.get(key)) return false;
    opLocksRef.current.set(key, true);
    queueMicrotask(() => {
      opLocksRef.current.delete(key);
    });
    return true;
  }, []);

  const releaseOpLock = useCallback((op: string, targetId = "panel") => {
    opLocksRef.current.delete(`${op}:${targetId}`);
  }, []);

  const setUndoRedoSynced = useCallback(
    (nextUndo: ColorMatchCoreSettings[], nextRedo: ColorMatchCoreSettings[]) => {
      undoStackRef.current = nextUndo;
      redoStackRef.current = nextRedo;
      setUndoStack(nextUndo);
      setRedoStack(nextRedo);
    },
    [],
  );

  const setAbSynced = useCallback(
    (
      nextSlotA: ColorMatchCoreSettings | null,
      nextSlotB: ColorMatchCoreSettings | null,
      nextActive: "A" | "B",
    ) => {
      slotARef.current = nextSlotA;
      slotBRef.current = nextSlotB;
      activeSlotRef.current = nextActive;
      setSlotA(nextSlotA);
      setSlotB(nextSlotB);
      setActiveSlot(nextActive);
    },
    [],
  );

  const setPresetStoreSynced = useCallback((next: ColorMatchPresetStoreState) => {
    presetStoreRef.current = next;
    setPresetStore(next);
  }, []);

  const safeShowFeedback = useCallback((next: { kind: "ok" | "error"; text: string } | null) => {
    if (!isMountedRef.current) return;
    setFeedback(next);
  }, []);

  const wipeDragRef = useRef<StudioDragSessionController<
    { wipeEnabled: boolean; wipePositionPct: number },
    { wipePositionPct: number }
  > | null>(null);

  const builtinReferences = useMemo(() => getBuiltinReferenceShots(), []);
  const defaultPlate = useMemo(
    () => buildColorMatchTestPlate(PREVIEW_WIDTH, PREVIEW_HEIGHT, "warm-cast"),
    [],
  );
  const activePlate = sourceImage ?? defaultPlate;

  const wbStrengthPct = Math.round(clampUnit(config.whiteBalanceStrength) * 100);
  const matchStrengthPct = Math.round(clampUnit(config.matchStrength) * 100);
  const wipePct = clampPct(config.wipePositionPct);
  const displayWipePct = draftWipePct ?? wipePct;
  const displayWipeEnabled = draftWipePct !== null ? true : config.wipeEnabled;
  const effectiveCompareMode: WipeCompareMode =
    config.wipeCompareMode === "reference-current" && config.referenceShot
      ? "reference-current"
      : "before-after";

  const tempReadout = formatSignedColorDelta(config.whiteBalance.temperatureDelta);
  const tintReadout = formatSignedColorDelta(config.whiteBalance.tintDelta);
  const wbReadoutLabel = `色温度 ${tempReadout} / 色かぶり ${tintReadout}`;

  const gradedBuffer = useMemo(
    () => applyFullColorMatchPipeline(activePlate.data, config),
    [activePlate.data, config],
  );

  // Render live interactive Split-Screen Wipe canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height, data } = activePlate;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    let leftOrBefore = data;
    if (effectiveCompareMode === "reference-current" && config.referenceShot?.previewRgba) {
      leftOrBefore = resizeRgbaNearest(config.referenceShot.previewRgba, width, height);
    }

    const composited = displayWipeEnabled
      ? compositeSplitScreenWipe(
          leftOrBefore,
          gradedBuffer,
          width,
          height,
          displayWipePct,
          config.wipeOrientation,
        )
      : gradedBuffer;

    const frame = ctx.createImageData(width, height);
    frame.data.set(composited);
    ctx.putImageData(frame, 0, 0);
  }, [
    activePlate,
    gradedBuffer,
    displayWipeEnabled,
    config.wipeOrientation,
    config.referenceShot,
    effectiveCompareMode,
    displayWipePct,
  ]);

  // 共有ドロワー開時のみ Escape を LIFO 登録（ドラッグ→スポイト→入力復帰→ドロワー閉鎖の順を capture 経路でも保証）
  useEffect(() => {
    if (!shareDrawerOpen) return;
    return registerModalEscapeHandler(() => {
      if (wipeDragRef.current?.isActive()) {
        wipeDragRef.current.cancel();
        return;
      }
      if (eyedropperArmedRef.current) {
        setEyedropperArmed(false);
        return;
      }
      if (tryEscapeFocusedFieldRef.current()) {
        focusedFieldRef.current = null;
        return;
      }
      setShareDrawerOpen(false);
    });
  }, [shareDrawerOpen]);

  // スポイト待機中は非変換中 Escape / window blur / disabled で安全に解除し、共有ドロワーより先取りする
  useEffect(() => {
    if (disabled && eyedropperArmed) {
      setEyedropperArmed(false);
      return;
    }
    if (!eyedropperArmed) return;
    return attachActiveDragWindowGuards({
      preemptModalEscape: true,
      onEscapeCancel: () => setEyedropperArmed(false),
      onBlurCancel: () => setEyedropperArmed(false),
    });
  }, [disabled, eyedropperArmed]);

  useEffect(() => {
    if (disabled) {
      uploadGenRef.current += 1;
      wipeDragRef.current?.cancel();
    }
  }, [disabled]);

  useEffect(() => {
    isMountedRef.current = true;
    const urls = pendingObjectUrlsRef.current;
    const timers = pendingTimersRef.current;
    return () => {
      isMountedRef.current = false;
      uploadGenRef.current += 1;
      wipeDragRef.current?.dispose();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        for (const url of urls) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures on unmount
          }
        }
      }
      urls.clear();
    };
  }, []);

  const currentCore = useMemo(() => extractCoreSettings(config), [config]);

  // Sync white-point drafts from external config updates WITHOUT clobbering focused/errored drafts on same scope
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    if (scopeChanged) return;
    const incoming = rgbDraftTuple(config.whitePointRgb);
    setWpDrafts((prev) => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      let changed = false;
      for (let i = 0; i < 3; i += 1) {
        if (!wpFocusedRef.current[i] && wpErrors[i] === null && prev[i] !== incoming[i]) {
          next[i] = incoming[i];
          wpOriginRef.current[i] = incoming[i];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [config.whitePointRgb, scopeKey, wpErrors]);

  // Reset panel-local state fully on scope change; reset only undo/redo/AB on external non-echo core change
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    const externalCoreChanged = !areCoreSettingsEqual(currentCore, lastEmittedCoreRef.current);
    if (scopeChanged) {
      prevScopeKeyRef.current = scopeKey;
      lastEmittedCoreRef.current = currentCore;
      uploadGenRef.current += 1;
      wipeDragRef.current?.cancel();
      setUndoRedoSynced([], []);
      setAbSynced(null, null, "B");
      setEyedropperArmed(false);
      setUploadError(null);
      setDraftWipePct(null);
      const freshWp = rgbDraftTuple(config.whitePointRgb);
      wpOriginRef.current = [...freshWp];
      wpFocusedRef.current = [false, false, false];
      skipNextWpBlurRef.current = [false, false, false];
      focusedFieldRef.current = null;
      setWpDrafts(freshWp);
      setWpErrors([null, null, null]);
      setPresetNameInput("");
      setPresetNoteInput("");
      presetNameOriginRef.current = "";
      presetNoteOriginRef.current = "";
      skipNextPresetNameBlurRef.current = false;
      skipNextPresetNoteBlurRef.current = false;
      setPresetNameError(null);
      setPresetNoteError(null);
      setSearchQuery("");
      setEffectiveSearchQuery("");
      searchOriginRef.current = "";
      skipNextSearchBlurRef.current = false;
      setSearchError(null);
      setFavoritesOnly(false);
      setShareDrawerOpen(false);
      setShareJsonText("");
      setDuplicatePolicy("skip");
      shareJsonOriginRef.current = "";
      setShareError(null);
      setFeedback(null);
      wipeDragEpochRef.current = null;
      focusedEpochRef.current = -1;
      opLocksRef.current.clear();
      return;
    }
    if (externalCoreChanged) {
      lastEmittedCoreRef.current = currentCore;
      setUndoRedoSynced([], []);
      setAbSynced(null, null, "B");
    }
  }, [scopeKey, currentCore, config.whitePointRgb, setAbSynced, setUndoRedoSynced]);

  const emitCoreChange = (
    nextConfig: ColorMatchWipeConfig,
    options?: {
      recordUndo?: boolean;
      afterCommit?: () => void;
      nextUndo?: ColorMatchCoreSettings[];
      nextRedo?: ColorMatchCoreSettings[];
      nextAb?: {
        slotA: ColorMatchCoreSettings | null;
        slotB: ColorMatchCoreSettings | null;
        active: "A" | "B";
      };
    },
  ): boolean => {
    const prevConfig = configRef.current;
    const prevCore = extractCoreSettings(prevConfig);
    const prevLastEmitted = lastEmittedCoreRef.current;
    const prevUndo = undoStackRef.current;
    const prevRedo = redoStackRef.current;
    const prevSlotA = slotARef.current;
    const prevSlotB = slotBRef.current;
    const prevActive = activeSlotRef.current;
    const nextCore = extractCoreSettings(nextConfig);

    const recordUndo = options?.recordUndo !== false && !areCoreSettingsEqual(prevCore, nextCore);
    const targetUndo =
      options?.nextUndo ??
      (recordUndo ? [...prevUndo.slice(-(COLOR_MATCH_UNDO_LIMIT - 1)), prevCore] : prevUndo);
    const targetRedo = options?.nextRedo ?? (recordUndo ? [] : prevRedo);

    lastEmittedCoreRef.current = nextCore;
    if (targetUndo !== prevUndo || targetRedo !== prevRedo) {
      setUndoRedoSynced(targetUndo, targetRedo);
    }
    if (options?.nextAb) {
      setAbSynced(options.nextAb.slotA, options.nextAb.slotB, options.nextAb.active);
    }
    let onChangeSucceeded = false;
    try {
      onChangeRef.current(nextConfig);
      onChangeSucceeded = true;
      options?.afterCommit?.();
      return true;
    } catch (err) {
      if (onChangeSucceeded) {
        try {
          onChangeRef.current(prevConfig);
        } catch {
          // Ignore secondary rollback callback failure
        }
      }
      lastEmittedCoreRef.current = prevLastEmitted;
      setUndoRedoSynced(prevUndo, prevRedo);
      setAbSynced(prevSlotA, prevSlotB, prevActive);
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "色合わせ設定の適用に失敗したため直前の状態へ戻しました"),
      });
      return false;
    }
  };

  const commitPresetStoreMutation = (
    prevRaw: string | null | undefined,
    prevStore: ColorMatchPresetStoreState,
    nextStore: ColorMatchPresetStoreState,
    okText: string,
    onSuccess?: () => void,
  ): boolean => {
    if (!verifyPersistedColorMatchStore(nextStore)) {
      restoreRawStoredPresets(prevRaw);
      setPresetStoreSynced(prevStore);
      safeShowFeedback({
        kind: "error",
        text: "保存先への書き込みに失敗したため直前の状態へ戻しました。",
      });
      return false;
    }
    setPresetStoreSynced(nextStore);
    onSuccess?.();
    safeShowFeedback({ kind: "ok", text: okText });
    return true;
  };

  const handleRunGrayWorld = () => {
    if (disabled || !acquireOpLock("autoWb", "gray-world")) return;
    try {
      setEyedropperArmed(false);
      const { nextConfig, solution } = applyAutoWbToConfig(config, activePlate.data, "gray-world");
      emitCoreChange(nextConfig, {
        afterCommit: () => {
          onRunAutoWbRef.current?.("gray-world", solution);
        },
      });
    } catch (err) {
      releaseOpLock("autoWb", "gray-world");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "自動ホワイトバランスの実行に失敗しました"),
      });
    }
  };

  const handleRunWhitePoint = (rgb: readonly [number, number, number]) => {
    if (disabled || !acquireOpLock("autoWb", "white-point")) return;
    try {
      const { nextConfig, solution } = applyAutoWbToConfig(
        config,
        activePlate.data,
        "white-point",
        rgb,
      );
      const ok = emitCoreChange(nextConfig, {
        afterCommit: () => {
          onRunAutoWbRef.current?.("white-point", solution);
        },
      });
      if (ok) {
        const fresh = rgbDraftTuple(nextConfig.whitePointRgb);
        wpOriginRef.current = [...fresh];
        setWpDrafts(fresh);
        setWpErrors([null, null, null]);
      }
    } catch (err) {
      releaseOpLock("autoWb", "white-point");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "白点補正の実行に失敗しました"),
      });
    }
  };

  const revertWhitePointChannel = (channelIndex: 0 | 1 | 2) => {
    const fallback =
      wpOriginRef.current[channelIndex] ?? String(clampByte(config.whitePointRgb[channelIndex]));
    setWpDrafts((prev) => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      next[channelIndex] = fallback;
      return next;
    });
    setWpErrors((prev) => {
      const next: [string | null, string | null, string | null] = [prev[0], prev[1], prev[2]];
      next[channelIndex] = null;
      return next;
    });
  };

  const handleWhitePointChannelChange = (channelIndex: 0 | 1 | 2, rawValue: string) => {
    if (disabled) return;
    setWpDrafts((prev) => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      next[channelIndex] = rawValue;
      return next;
    });
    const validated = validateWhitePointDraft(rawValue);
    setWpErrors((prev) => {
      const next: [string | null, string | null, string | null] = [prev[0], prev[1], prev[2]];
      next[channelIndex] = validated.error;
      return next;
    });
    if (validated.value === null) return;
    const nextRgb: [number, number, number] = [
      config.whitePointRgb[0],
      config.whitePointRgb[1],
      config.whitePointRgb[2],
    ];
    nextRgb[channelIndex] = validated.value;
    const ok = emitCoreChange({ ...config, whitePointRgb: nextRgb });
    if (ok) {
      wpOriginRef.current[channelIndex] = String(validated.value);
    }
  };

  const handleWhitePointFocus = (channelIndex: 0 | 1 | 2) => {
    wpFocusedRef.current[channelIndex] = true;
    wpOriginRef.current[channelIndex] = String(clampByte(config.whitePointRgb[channelIndex]));
    focusedFieldRef.current = { kind: "wp", channel: channelIndex };
    focusedEpochRef.current = scopeEpochRef.current;
  };

  const handleWhitePointBlur = (channelIndex: 0 | 1 | 2) => {
    const startEpoch = focusedEpochRef.current;
    wpFocusedRef.current[channelIndex] = false;
    if (skipNextWpBlurRef.current[channelIndex]) {
      skipNextWpBlurRef.current[channelIndex] = false;
      if (
        focusedFieldRef.current?.kind === "wp" &&
        focusedFieldRef.current.channel === channelIndex
      ) {
        focusedFieldRef.current = null;
      }
      return;
    }
    if (startEpoch !== null && startEpoch !== scopeEpochRef.current) {
      return;
    }
    if (
      focusedFieldRef.current?.kind === "wp" &&
      focusedFieldRef.current.channel === channelIndex
    ) {
      focusedFieldRef.current = null;
      focusedEpochRef.current = null;
    }
    const validated = validateWhitePointDraft(wpDrafts[channelIndex]);
    if (validated.value === null) {
      revertWhitePointChannel(channelIndex);
      return;
    }
    const canon = String(validated.value);
    wpOriginRef.current[channelIndex] = canon;
    setWpDrafts((prev) => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      next[channelIndex] = canon;
      return next;
    });
    setWpErrors((prev) => {
      const next: [string | null, string | null, string | null] = [prev[0], prev[1], prev[2]];
      next[channelIndex] = null;
      return next;
    });
  };

  const handleWhitePointKeyDown = (
    channelIndex: 0 | 1 | 2,
    event: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      skipNextWpBlurRef.current[channelIndex] = true;
      revertWhitePointChannel(channelIndex);
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const validated = validateWhitePointDraft(wpDrafts[channelIndex]);
      if (validated.value === null) {
        setWpErrors((prev) => {
          const next: [string | null, string | null, string | null] = [prev[0], prev[1], prev[2]];
          next[channelIndex] = validated.error;
          return next;
        });
        return;
      }
      const canon = String(validated.value);
      wpOriginRef.current[channelIndex] = canon;
      setWpDrafts((prev) => {
        const next: [string, string, string] = [prev[0], prev[1], prev[2]];
        next[channelIndex] = canon;
        return next;
      });
      skipNextWpBlurRef.current[channelIndex] = true;
      event.currentTarget.blur();
    }
  };

  const handleButtonKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handleTextInputKeyDown = (
    field: "name" | "note" | "search",
    event: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace" || event.key === "Enter") {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      const hasErr =
        field === "name"
          ? presetNameError !== null
          : field === "note"
            ? presetNoteError !== null
            : searchError !== null;
      const value =
        field === "name" ? presetNameInput : field === "note" ? presetNoteInput : searchQuery;
      if (hasErr || value.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        if (field === "name") {
          skipNextPresetNameBlurRef.current = true;
          setPresetNameInput(presetNameOriginRef.current);
          setPresetNameError(null);
        } else if (field === "note") {
          skipNextPresetNoteBlurRef.current = true;
          setPresetNoteInput(presetNoteOriginRef.current);
          setPresetNoteError(null);
        } else {
          skipNextSearchBlurRef.current = true;
          setSearchQuery(searchOriginRef.current);
          setEffectiveSearchQuery(searchOriginRef.current);
          setSearchError(null);
        }
        event.currentTarget.blur();
      }
    }
  };

  // Always read latest state when capture-phase Escape fires while an input is focused
  tryEscapeFocusedFieldRef.current = () => {
    const field = focusedFieldRef.current;
    if (!field) return false;
    const blurActive = () => {
      if (typeof document !== "undefined") {
        (document.activeElement as { blur?: () => void } | null)?.blur?.();
      }
    };
    if (field.kind === "wp") {
      wpFocusedRef.current[field.channel] = false;
      skipNextWpBlurRef.current[field.channel] = true;
      revertWhitePointChannel(field.channel);
      blurActive();
      return true;
    }
    if (field.kind === "name") {
      if (presetNameError === null && presetNameInput.length === 0) return false;
      skipNextPresetNameBlurRef.current = true;
      setPresetNameInput(presetNameOriginRef.current);
      setPresetNameError(null);
      blurActive();
      return true;
    }
    if (field.kind === "note") {
      if (presetNoteError === null && presetNoteInput.length === 0) return false;
      skipNextPresetNoteBlurRef.current = true;
      setPresetNoteInput(presetNoteOriginRef.current);
      setPresetNoteError(null);
      blurActive();
      return true;
    }
    if (field.kind === "search") {
      if (searchError === null && searchQuery.length === 0) return false;
      skipNextSearchBlurRef.current = true;
      setSearchQuery(searchOriginRef.current);
      setEffectiveSearchQuery(searchOriginRef.current);
      setSearchError(null);
      blurActive();
      return true;
    }
    if (field.kind === "share") {
      if (shareError === null) return false;
      setShareJsonText(shareJsonOriginRef.current);
      setShareError(null);
      blurActive();
      return true;
    }
    return false;
  };

  const handleShareTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace" || event.key === "Enter") {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && shareError !== null) {
      event.preventDefault();
      event.stopPropagation();
      setShareJsonText(shareJsonOriginRef.current);
      setShareError(null);
      event.currentTarget.blur();
    }
  };

  const handleWhitePointColorInput = (event: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const rgb = parseHexToRgb(event.currentTarget.value);
    if (!rgb) return;
    handleRunWhitePoint(rgb);
  };

  const handleCaptureCurrentAsReference = () => {
    if (disabled || !acquireOpLock("captureRef", "current")) return;
    try {
      setUploadError(null);
      const snapshot = new Uint8ClampedArray(activePlate.data);
      const captured: ReferenceShotProfile = {
        id: `capture-${Date.now()}`,
        label: "現在のフレーム（基準登録）",
        source: "capture",
        stats: analyzeShotColorStats(snapshot),
        previewRgba: {
          width: activePlate.width,
          height: activePlate.height,
          data: snapshot,
        },
      };
      emitCoreChange(registerReferenceShotInConfig(config, captured), {
        afterCommit: () => {
          onCaptureReferenceRef.current?.(captured);
        },
      });
    } catch (err) {
      releaseOpLock("captureRef", "current");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "現在画の基準登録に失敗しました"),
      });
    }
  };

  const handleSelectBuiltinReference = (preset: ReferenceShotProfile) => {
    if (disabled || !acquireOpLock("selectRef", preset.id)) return;
    try {
      setUploadError(null);
      emitCoreChange(registerReferenceShotInConfig(config, preset), {
        afterCommit: () => {
          onCaptureReferenceRef.current?.(preset);
        },
      });
    } catch (err) {
      releaseOpLock("selectRef", preset.id);
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "基準カットの適用に失敗しました"),
      });
    }
  };

  const handleUploadReferenceFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || disabled) return;

    const myGen = ++uploadGenRef.current;
    const startEpoch = scopeEpochRef.current;
    const isStale = () =>
      !isMountedRef.current ||
      disabledRef.current ||
      uploadGenRef.current !== myGen ||
      scopeEpochRef.current !== startEpoch;

    if (typeof window === "undefined" || typeof createImageBitmap !== "function") {
      setUploadError("この環境では基準画像のデコードに対応していません。");
      return;
    }

    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      if (isStale()) return;
      const offscreen = document.createElement("canvas");
      offscreen.width = PREVIEW_WIDTH;
      offscreen.height = PREVIEW_HEIGHT;
      const ctx = offscreen.getContext("2d");
      if (!ctx) {
        if (!isStale()) {
          setUploadError("画像解析用のキャンバスを初期化できませんでした。");
        }
        return;
      }
      ctx.drawImage(bitmap, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
      const imgData = ctx.getImageData(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
      if (isStale()) return;
      const uploadedRef: ReferenceShotProfile = {
        id: `upload-${Date.now()}`,
        label: file.name,
        source: "upload",
        stats: analyzeShotColorStats(imgData.data),
        previewRgba: {
          width: PREVIEW_WIDTH,
          height: PREVIEW_HEIGHT,
          data: new Uint8ClampedArray(imgData.data),
        },
      };
      setUploadError(null);
      emitCoreChange(registerReferenceShotInConfig(configRef.current, uploadedRef), {
        afterCommit: () => {
          onCaptureReferenceRef.current?.(uploadedRef);
        },
      });
    } catch {
      if (!isStale()) {
        setUploadError("基準画像の読み込みに失敗しました。PNG / JPEG / WebP を選択してください。");
      }
    } finally {
      if (bitmap) {
        try {
          bitmap.close();
        } catch {
          // Ignore close failures
        }
      }
    }
  };

  const handleResetAll = () => {
    if (disabled || !acquireOpLock("reset", "all")) return;
    try {
      setEyedropperArmed(false);
      setUploadError(null);
      const nextCfg = createDefaultColorMatchWipeConfig();
      const ok = emitCoreChange(nextCfg, {
        afterCommit: () => {
          onResetRef.current?.();
        },
      });
      if (ok) {
        const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
        wpOriginRef.current = [...fresh];
        setWpDrafts(fresh);
        setWpErrors([null, null, null]);
      }
    } catch (err) {
      releaseOpLock("reset", "all");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "リセットに失敗しました"),
      });
    }
  };

  const handleUndo = () => {
    const prevUndo = undoStackRef.current;
    const prevRedo = redoStackRef.current;
    if (disabled || prevUndo.length === 0 || !acquireOpLock("undo", "panel")) return;
    try {
      const targetCore = prevUndo[prevUndo.length - 1];
      const currentSnapshot = extractCoreSettings(configRef.current);
      const nextUndo = prevUndo.slice(0, -1);
      const nextRedo = [...prevRedo.slice(-(COLOR_MATCH_UNDO_LIMIT - 1)), currentSnapshot];
      const nextCfg = mergeCoreSettingsWithWipe(targetCore, configRef.current, builtinReferences);
      const ok = emitCoreChange(nextCfg, {
        recordUndo: false,
        nextUndo,
        nextRedo,
      });
      if (ok) {
        const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
        wpOriginRef.current = [...fresh];
        setWpDrafts(fresh);
        setWpErrors([null, null, null]);
        safeShowFeedback({ kind: "ok", text: "色合わせ操作を元に戻しました。" });
      }
    } catch (err) {
      releaseOpLock("undo", "panel");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "元に戻す処理に失敗しました"),
      });
    }
  };

  const handleRedo = () => {
    const prevUndo = undoStackRef.current;
    const prevRedo = redoStackRef.current;
    if (disabled || prevRedo.length === 0 || !acquireOpLock("redo", "panel")) return;
    try {
      const targetCore = prevRedo[prevRedo.length - 1];
      const currentSnapshot = extractCoreSettings(configRef.current);
      const nextRedo = prevRedo.slice(0, -1);
      const nextUndo = [...prevUndo.slice(-(COLOR_MATCH_UNDO_LIMIT - 1)), currentSnapshot];
      const nextCfg = mergeCoreSettingsWithWipe(targetCore, configRef.current, builtinReferences);
      const ok = emitCoreChange(nextCfg, {
        recordUndo: false,
        nextUndo,
        nextRedo,
      });
      if (ok) {
        const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
        wpOriginRef.current = [...fresh];
        setWpDrafts(fresh);
        setWpErrors([null, null, null]);
        safeShowFeedback({ kind: "ok", text: "色合わせ操作をやり直しました。" });
      }
    } catch (err) {
      releaseOpLock("redo", "panel");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "やり直し処理に失敗しました"),
      });
    }
  };

  const handleCopySettings = () => {
    if (disabled || !acquireOpLock("copy", "settings")) return;
    try {
      copyColorMatchSettingsToClipboard(currentCore);
      setHasClipboard(true);
      safeShowFeedback({ kind: "ok", text: "現在の色合わせ設定をコピーしました。" });
    } catch (err) {
      releaseOpLock("copy", "settings");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "色合わせ設定のコピーに失敗しました"),
      });
    }
  };

  const handlePasteSettings = () => {
    if (disabled || !acquireOpLock("paste", "settings")) return;
    try {
      const copied = readColorMatchSettingsFromClipboard();
      if (!copied) {
        setHasClipboard(false);
        safeShowFeedback({ kind: "error", text: "貼り付けできるコピー設定がありません。" });
        return;
      }
      const nextCfg = mergeCoreSettingsWithWipe(copied, configRef.current, builtinReferences);
      const ok = emitCoreChange(nextCfg);
      if (ok) {
        const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
        wpOriginRef.current = [...fresh];
        setWpDrafts(fresh);
        setWpErrors([null, null, null]);
        safeShowFeedback({ kind: "ok", text: "コピー済みの色合わせ設定を貼り付けました。" });
      }
    } catch (err) {
      releaseOpLock("paste", "settings");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "色合わせ設定の貼り付けに失敗しました"),
      });
    }
  };

  const handleCaptureSlotA = () => {
    if (disabled || !acquireOpLock("abCapture", "A")) return;
    setAbSynced(currentCore, null, "B");
    safeShowFeedback({ kind: "ok", text: "現在の状態を案Aに記録しました。" });
  };

  const handleToggleAb = () => {
    const curSlotA = slotARef.current;
    if (disabled || !curSlotA || !acquireOpLock("abToggle", "panel")) return;
    try {
      if (activeSlotRef.current === "B") {
        const nextCfg = mergeCoreSettingsWithWipe(curSlotA, configRef.current, builtinReferences);
        const ok = emitCoreChange(nextCfg, {
          recordUndo: false,
          nextAb: { slotA: curSlotA, slotB: currentCore, active: "A" },
        });
        if (ok) {
          const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
          wpOriginRef.current = [...fresh];
          setWpDrafts(fresh);
          setWpErrors([null, null, null]);
        }
      } else {
        const targetB = slotBRef.current ?? currentCore;
        const nextCfg = mergeCoreSettingsWithWipe(targetB, configRef.current, builtinReferences);
        const ok = emitCoreChange(nextCfg, {
          recordUndo: false,
          nextAb: { slotA: curSlotA, slotB: slotBRef.current, active: "B" },
        });
        if (ok) {
          const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
          wpOriginRef.current = [...fresh];
          setWpDrafts(fresh);
          setWpErrors([null, null, null]);
        }
      }
    } catch (err) {
      releaseOpLock("abToggle", "panel");
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "案A/案Bの切り替えに失敗しました"),
      });
    }
  };

  const handleClearAb = () => {
    if (disabled || !acquireOpLock("abClear", "panel")) return;
    setAbSynced(null, null, "B");
    safeShowFeedback({ kind: "ok", text: "比較用の案A控えを解除しました。" });
  };

  const handleSavePreset = () => {
    if (disabled || !acquireOpLock("savePreset", "form")) return;
    const nameErr = validateTextDraft(presetNameInput, MAX_PRESET_NAME_UTF16, "設定名", false);
    const noteErr = validateTextDraft(presetNoteInput, MAX_PRESET_NOTE_UTF16, "用途メモ", true);
    setPresetNameError(nameErr);
    setPresetNoteError(noteErr);
    if (nameErr || noteErr) {
      safeShowFeedback({
        kind: "error",
        text: nameErr ?? noteErr ?? "入力内容を確認してください。",
      });
      return;
    }
    const prevStore = presetStoreRef.current;
    const prevRaw = readRawStoredPresets();
    const result = saveColorMatchPreset(prevStore, {
      name: presetNameInput,
      note: presetNoteInput,
      settings: currentCore,
    });
    if (result.error || !result.savedPreset) {
      safeShowFeedback({ kind: "error", text: result.error ?? "保存に失敗しました。" });
      return;
    }
    commitPresetStoreMutation(
      prevRaw,
      prevStore,
      result.nextState,
      result.updatedExisting
        ? `「${result.savedPreset.name}」を更新しました。`
        : `「${result.savedPreset.name}」を保存しました。`,
      () => {
        setPresetNameInput("");
        setPresetNoteInput("");
        presetNameOriginRef.current = "";
        presetNoteOriginRef.current = "";
        setPresetNameError(null);
        setPresetNoteError(null);
      },
    );
  };

  const handleApplyPreset = (preset: ColorMatchPreset) => {
    if (disabled || !acquireOpLock("applyPreset", preset.id)) return;
    try {
      setUploadError(null);
      const nextCfg = mergeCoreSettingsWithWipe(
        preset.settings,
        configRef.current,
        builtinReferences,
      );
      const ok = emitCoreChange(nextCfg);
      if (ok) {
        const fresh = rgbDraftTuple(nextCfg.whitePointRgb);
        wpOriginRef.current = [...fresh];
        setWpDrafts(fresh);
        setWpErrors([null, null, null]);
        safeShowFeedback({ kind: "ok", text: `「${preset.name}」を適用しました。` });
      }
    } catch (err) {
      releaseOpLock("applyPreset", preset.id);
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, `「${preset.name}」の適用に失敗しました`),
      });
    }
  };

  const handleToggleFavorite = (presetId: string) => {
    if (disabled || !acquireOpLock("toggleFavorite", presetId)) return;
    const prevStore = presetStoreRef.current;
    const prevRaw = readRawStoredPresets();
    const nextStore = toggleColorMatchFavorite(prevStore, presetId);
    if (nextStore === prevStore) return;
    const isNowFav = nextStore.favoriteIds.includes(presetId);
    commitPresetStoreMutation(
      prevRaw,
      prevStore,
      nextStore,
      isNowFav ? "お気に入りに登録しました。" : "お気に入りを解除しました。",
    );
  };

  const handleDeletePreset = (preset: ColorMatchPreset) => {
    if (disabled || !acquireOpLock("deletePreset", preset.id)) return;
    const prevStore = presetStoreRef.current;
    const prevRaw = readRawStoredPresets();
    const nextStore = deleteColorMatchPreset(prevStore, preset.id);
    if (nextStore === prevStore) return;
    commitPresetStoreMutation(prevRaw, prevStore, nextStore, `「${preset.name}」を削除しました。`);
  };

  const handleExportPack = () => {
    if (disabled || !acquireOpLock("exportPack", "share")) return;
    const res = exportColorMatchPackJson(presetStoreRef.current);
    if (res.error || !res.json) {
      setShareError(res.error ?? "書き出しに失敗しました。");
      safeShowFeedback({ kind: "error", text: res.error ?? "書き出しに失敗しました。" });
      return;
    }
    setShareError(null);
    setShareJsonText(res.json);
    shareJsonOriginRef.current = res.json;
    safeShowFeedback({
      kind: "ok",
      text: `自作設定 ${res.count}件を共有用データに書き出しました。`,
    });
  };

  const handleCopyShareJson = async () => {
    if (disabled || !acquireOpLock("copyShare", "share")) return;
    if (!shareJsonText.trim()) {
      const msg = "先に「書出」を実行してください。";
      setShareError(msg);
      safeShowFeedback({ kind: "error", text: msg });
      return;
    }
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      safeShowFeedback({
        kind: "error",
        text: "この環境はクリップボード複製に対応していません。欄から選択してコピーしてください。",
      });
      return;
    }
    const startEpoch = scopeEpochRef.current;
    try {
      await navigator.clipboard.writeText(shareJsonText);
      if (!isMountedRef.current || scopeEpochRef.current !== startEpoch) return;
      safeShowFeedback({ kind: "ok", text: "共有 JSON をクリップボードへコピーしました。" });
    } catch {
      if (!isMountedRef.current || scopeEpochRef.current !== startEpoch) return;
      safeShowFeedback({
        kind: "error",
        text: "クリップボードへのコピーに失敗しました。欄から選択してコピーしてください。",
      });
    } finally {
      if (scopeEpochRef.current === startEpoch) {
        releaseOpLock("copyShare", "share");
      }
    }
  };

  const handleDownloadShareJson = () => {
    if (disabled || !acquireOpLock("downloadShare", "share")) return;
    if (!shareJsonText.trim()) {
      const msg = "先に「書出」を実行してください。";
      setShareError(msg);
      safeShowFeedback({ kind: "error", text: msg });
      return;
    }
    if (
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function" ||
      typeof document === "undefined"
    ) {
      safeShowFeedback({
        kind: "error",
        text: "この環境ではファイル保存に対応していません。",
      });
      return;
    }
    let objectUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([shareJsonText], { type: "application/json;charset=utf-8" });
      objectUrl = URL.createObjectURL(blob);
      pendingObjectUrlsRef.current.add(objectUrl);
      anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = "shitateya-color-match-presets.json";
      document.body.appendChild(anchor);
      anchor.click();
      safeShowFeedback({ kind: "ok", text: "共有 JSON ファイルを保存しました。" });
    } catch (err) {
      safeShowFeedback({
        kind: "error",
        text: formatErrorMessage(err, "共有 JSON ファイルの保存に失敗しました"),
      });
    } finally {
      if (anchor?.parentNode) {
        try {
          anchor.parentNode.removeChild(anchor);
        } catch {
          // Ignore detach failures
        }
      }
      if (objectUrl) {
        pendingObjectUrlsRef.current.delete(objectUrl);
        if (typeof URL.revokeObjectURL === "function") {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore revoke failures
          }
        }
      }
      releaseOpLock("downloadShare", "share");
    }
  };

  const handleImportPack = () => {
    if (disabled || !acquireOpLock("importPack", "share")) return;
    const strictErr = validateColorMatchPackJsonStrict(shareJsonText);
    if (strictErr) {
      setShareError(strictErr);
      safeShowFeedback({ kind: "error", text: strictErr });
      return;
    }
    const prevStore = presetStoreRef.current;
    const prevRaw = readRawStoredPresets();
    const res = importColorMatchPackJson(prevStore, shareJsonText, duplicatePolicy);
    if (res.error) {
      setShareError(res.error);
      safeShowFeedback({ kind: "error", text: res.error });
      return;
    }
    const ok = commitPresetStoreMutation(prevRaw, prevStore, res.nextState, res.summary, () => {
      setShareError(null);
      shareJsonOriginRef.current = shareJsonText;
    });
    if (!ok) {
      setShareError("保存先への書き込みに失敗したため取り込みを中止しました。");
    }
  };

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    return activeSlot === "A"
      ? slotB
        ? countCoreSettingsDiff(slotA, slotB)
        : 0
      : countCoreSettingsDiff(slotA, currentCore);
  }, [slotA, slotB, activeSlot, currentCore]);

  const filteredPresets = useMemo(
    () => filterColorMatchPresets(presetStore, effectiveSearchQuery, favoritesOnly),
    [presetStore, effectiveSearchQuery, favoritesOnly],
  );
  const filteredPresetRenderKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return filteredPresets.map((preset) => {
      const count = (seen.get(preset.id) ?? 0) + 1;
      seen.set(preset.id, count);
      return count === 1 ? preset.id : `${preset.id}#dup${count}`;
    });
  }, [filteredPresets]);
  const favoriteSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);

  const computeWipePctFromPointer = (clientX: number, clientY: number): number | null => {
    const stage = previewStageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ratio =
      configRef.current.wipeOrientation === "vertical"
        ? (clientX - rect.left) / rect.width
        : (clientY - rect.top) / rect.height;
    return clampPct(Math.round(Math.max(0, Math.min(1, ratio)) * 100));
  };

  if (!wipeDragRef.current) {
    wipeDragRef.current = createStudioDragSessionController({
      hasChanged: (origin, draft) => draft.wipePositionPct !== origin.wipePositionPct,
      onWindowPointerMove: (event) => {
        if (event === lastMoveEventRef.current) return;
        if (wipeDragEpochRef.current !== scopeEpochRef.current) {
          wipeDragRef.current?.cancel();
          return;
        }
        const nextPct = computeWipePctFromPointer(event.clientX, event.clientY);
        if (nextPct === null) return;
        wipeDragRef.current?.update(event.pointerId, { wipePositionPct: nextPct });
        setDraftWipePct(nextPct);
      },
      onCommit: (draft) => {
        const dragEpoch = wipeDragEpochRef.current;
        wipeDragEpochRef.current = null;
        setDraftWipePct(null);
        if (dragEpoch === null || dragEpoch !== scopeEpochRef.current) return;
        try {
          onChangeRef.current(
            updateWipeSettingsInConfig(configRef.current, {
              wipeEnabled: true,
              wipePositionPct: draft.wipePositionPct,
            }),
          );
        } catch (err) {
          safeShowFeedback({
            kind: "error",
            text: formatErrorMessage(err, "ワイプ位置の更新に失敗しました"),
          });
        }
      },
      onCancel: () => {
        wipeDragEpochRef.current = null;
        setDraftWipePct(null);
      },
      onRestore: () => {
        wipeDragEpochRef.current = null;
        setDraftWipePct(null);
      },
    });
  }

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !isPrimaryPointerEvent(event)) return;
    const stage = previewStageRef.current;
    if (!stage) return;

    if (eyedropperArmed) {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nx = Math.max(0, Math.min(0.9999, (event.clientX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(0.9999, (event.clientY - rect.top) / rect.height));
        const px = Math.floor(nx * activePlate.width);
        const py = Math.floor(ny * activePlate.height);
        const offset = (py * activePlate.width + px) * 4;
        const sampled: readonly [number, number, number] = [
          activePlate.data[offset] ?? 255,
          activePlate.data[offset + 1] ?? 255,
          activePlate.data[offset + 2] ?? 255,
        ];
        setEyedropperArmed(false);
        handleRunWhitePoint(sampled);
      }
      return;
    }

    const controller = wipeDragRef.current;
    if (!controller || controller.isActive()) return;
    const nextPct = computeWipePctFromPointer(event.clientX, event.clientY) ?? wipePct;
    const started = controller.begin({
      pointerId: event.pointerId,
      button: event.button,
      origin: { wipeEnabled: config.wipeEnabled, wipePositionPct: wipePct },
      initialDraft: { wipePositionPct: nextPct },
      target: event.currentTarget,
    });
    if (!started) return;
    wipeDragEpochRef.current = scopeEpochRef.current;
    setDraftWipePct(nextPct);
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const controller = wipeDragRef.current;
    const active = controller?.getActive();
    if (!controller || !active || active.pointerId !== event.pointerId || disabled) return;
    if (wipeDragEpochRef.current !== scopeEpochRef.current) {
      controller.cancel(event.pointerId);
      return;
    }
    lastMoveEventRef.current = event.nativeEvent;
    const nextPct = computeWipePctFromPointer(event.clientX, event.clientY);
    if (nextPct === null) return;
    controller.update(event.pointerId, { wipePositionPct: nextPct });
    setDraftWipePct(nextPct);
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (wipeDragEpochRef.current !== scopeEpochRef.current) {
      wipeDragRef.current?.cancel(event.pointerId);
      return;
    }
    wipeDragRef.current?.commit(event.pointerId);
  };

  const handleStagePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    wipeDragRef.current?.cancel(event.pointerId);
  };

  const firstSideLabel = effectiveCompareMode === "reference-current" ? "基準カット" : "補正前";
  const isDirty =
    config.whiteBalanceMode !== "none" ||
    config.referenceShot !== null ||
    wipePct !== 50 ||
    config.wipeOrientation !== "vertical";

  return (
    <section
      data-testid="color-match-wipe-panel"
      aria-label="カラーマッチと分割比較ワイプパネル"
      className={`flex flex-col gap-2.5 rounded-[4px] border p-2.5 text-[var(--text-primary)] ${
        disabled
          ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
          : "border-[var(--border-default)] bg-[var(--bg-panel)]"
      } ${className}`}
    >
      {/* Studio Panel Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.75}
          />
          <h3 className="m-0 whitespace-nowrap text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            色合わせ・比較
          </h3>
          <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
            WB / Lab
          </span>
        </div>

        <button
          type="button"
          disabled={disabled || !isDirty}
          data-testid="color-match-reset-button"
          onClick={handleResetAll}
          onKeyDown={handleButtonKeyDown}
          title="自動ホワイトバランス・ショットマッチ・ワイプをすべてリセット"
          aria-label="カラーマッチをリセット"
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
        >
          <RotateCcw className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          リセット
        </button>
      </div>

      {/* Quick Ops Toolbar: Undo / Redo / Copy / Paste / A/B Compare / JSON Share */}
      <div
        data-testid="color-match-ops-bar"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="color-match-undo-button"
            onClick={handleUndo}
            onKeyDown={handleButtonKeyDown}
            title="色合わせ操作を元に戻す"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="color-match-redo-button"
            onClick={handleRedo}
            onKeyDown={handleButtonKeyDown}
            title="色合わせ操作をやり直す"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            進む
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-match-copy-button"
            onClick={handleCopySettings}
            onKeyDown={handleButtonKeyDown}
            title="現在の色合わせ設定をコピー"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="color-match-paste-button"
            onClick={handlePasteSettings}
            onKeyDown={handleButtonKeyDown}
            title="コピー済みの色合わせ設定を貼り付け"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            貼付
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="color-match-capture-slot-a"
            onClick={handleCaptureSlotA}
            onKeyDown={handleButtonKeyDown}
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            案A控え
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="color-match-ab-toggle"
            aria-pressed={slotA !== null && activeSlot === "A"}
            onClick={handleToggleAb}
            onKeyDown={handleButtonKeyDown}
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              slotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            {slotA ? (activeSlot === "A" ? "案A中" : "案B中") : "A/B"}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-match-share-toggle"
            aria-expanded={shareDrawerOpen}
            onClick={() => setShareDrawerOpen((prev) => !prev)}
            onKeyDown={handleButtonKeyDown}
            className={`flex shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              shareDrawerOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            共有
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1.5">
            <span
              data-testid="color-match-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="color-match-ab-clear"
              onClick={handleClearAb}
              onKeyDown={handleButtonKeyDown}
              className={`rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}

        {feedback &&
          (feedback.kind === "error" ? (
            <div
              role="alert"
              data-testid="color-match-feedback"
              className="block rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {feedback.text}
            </div>
          ) : (
            <output
              data-testid="color-match-feedback"
              className="block rounded-[2px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--status-ok)]"
            >
              {feedback.text}
            </output>
          ))}

        {shareDrawerOpen && (
          <div
            data-testid="color-match-share-drawer"
            className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                設定パック共有
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-match-export-button"
                  onClick={handleExportPack}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                  書出
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-match-share-copy-button"
                  onClick={() => void handleCopyShareJson()}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <ClipboardCopy className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                  複製
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-match-share-download-button"
                  onClick={handleDownloadShareJson}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                  DL
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-match-import-button"
                  onClick={handleImportPack}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                  取込
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-[var(--text-secondary)]">重複時:</span>
              {(
                [
                  { id: "skip", label: "スキップ" },
                  { id: "overwrite", label: "上書き" },
                  { id: "rename", label: "別名追加" },
                ] as const
              ).map((opt) => {
                const selected = duplicatePolicy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`color-match-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    onKeyDown={handleButtonKeyDown}
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <textarea
              id={`${baseId}-share-json`}
              data-testid="color-match-share-textarea"
              aria-label="共有パック JSON"
              aria-invalid={shareError ? "true" : undefined}
              aria-errormessage={shareError ? `${baseId}-share-err` : undefined}
              value={shareJsonText}
              disabled={disabled}
              onFocus={() => {
                if (shareError === null) shareJsonOriginRef.current = shareJsonText;
                focusedFieldRef.current = { kind: "share" };
              }}
              onBlur={() => {
                if (focusedFieldRef.current?.kind === "share") focusedFieldRef.current = null;
              }}
              onChange={(e) => {
                setShareJsonText(e.currentTarget.value);
                if (shareError !== null) setShareError(null);
              }}
              onKeyDown={handleShareTextareaKeyDown}
              placeholder="書き出し結果または JSON を貼付"
              rows={4}
              className={`w-full resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${
                shareError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
              } ${DISABLED_BTN_CLASS}`}
            />
            {shareError && (
              <div
                id={`${baseId}-share-err`}
                role="alert"
                data-testid="color-match-share-error"
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {shareError}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Section 1: Interactive Split-Screen Reference Wipe Preview */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            分割比較ワイプ
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="wipe-enabled-toggle"
            aria-pressed={config.wipeEnabled}
            onClick={() =>
              emitCoreChange(
                updateWipeSettingsInConfig(config, { wipeEnabled: !config.wipeEnabled }),
                { recordUndo: false },
              )
            }
            onKeyDown={handleButtonKeyDown}
            className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              config.wipeEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            {config.wipeEnabled ? (
              <Eye className="h-2.5 w-2.5" strokeWidth={1.8} />
            ) : (
              <EyeOff className="h-2.5 w-2.5" strokeWidth={1.8} />
            )}
            {displayWipeEnabled ? `ワイプ ${displayWipePct}%` : "ワイプ OFF"}
          </button>
        </div>

        {/* Interactive Wipe Monitor Stage */}
        <div
          ref={previewStageRef}
          data-testid="wipe-preview-stage"
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerCancel}
          onLostPointerCapture={handleStagePointerCancel}
          title={
            eyedropperArmed
              ? "画像内の白い被写体をクリックしてホワイトバランスを取得"
              : "ドラッグして分割ワイプ境界を移動"
          }
          className={`relative select-none overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${
            eyedropperArmed
              ? "cursor-crosshair ring-1 ring-[var(--accent-focus)]"
              : config.wipeOrientation === "vertical"
                ? "cursor-ew-resize"
                : "cursor-ns-resize"
          }`}
        >
          <canvas
            ref={previewCanvasRef}
            width={activePlate.width}
            height={activePlate.height}
            data-testid="wipe-preview-canvas"
            aria-label="分割比較ワイププレビュー"
            className="block h-[112px] w-full object-cover"
          />

          {/* Crisp Split Divider Overlay */}
          {displayWipeEnabled && (
            <div
              data-testid="wipe-divider-overlay"
              data-orientation={config.wipeOrientation}
              aria-hidden="true"
              style={
                config.wipeOrientation === "vertical"
                  ? { left: `${displayWipePct}%` }
                  : { top: `${displayWipePct}%` }
              }
              className={
                config.wipeOrientation === "vertical"
                  ? "pointer-events-none absolute inset-y-0 -ml-[0.5px] w-[1px] bg-[var(--canvas-hud-fg)]"
                  : "pointer-events-none absolute inset-x-0 -mt-[0.5px] h-[1px] bg-[var(--canvas-hud-fg)]"
              }
            >
              <span
                className={
                  config.wipeOrientation === "vertical"
                    ? "absolute top-1/2 -left-[7px] flex h-5 w-3.5 -translate-y-1/2 items-center justify-center rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)]"
                    : "absolute left-1/2 -top-[7px] flex h-3.5 w-5 -translate-x-1/2 items-center justify-center rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)]"
                }
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]" />
              </span>
            </div>
          )}

          {/* Side Labels */}
          <span
            data-testid="wipe-first-side-badge"
            className="pointer-events-none absolute top-1.5 left-1.5 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-muted)]"
          >
            {firstSideLabel}
          </span>
          <span
            data-testid="wipe-second-side-badge"
            className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
          >
            補正後
          </span>
        </div>

        {/* Orientation & Compare Mode Toggles (stacked into 2 crisp rows so labels never clip at 284px) */}
        <div className="grid grid-cols-1 gap-1">
          <fieldset
            aria-label="分割方向"
            className="m-0 grid min-w-0 grid-cols-2 gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            <button
              type="button"
              disabled={disabled}
              data-testid="wipe-orientation-vertical"
              aria-pressed={config.wipeOrientation === "vertical"}
              onClick={() =>
                emitCoreChange(
                  updateWipeSettingsInConfig(config, { wipeOrientation: "vertical" }),
                  {
                    recordUndo: false,
                  },
                )
              }
              onKeyDown={handleButtonKeyDown}
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                config.wipeOrientation === "vertical"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <Columns2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
              左右分割
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="wipe-orientation-horizontal"
              aria-pressed={config.wipeOrientation === "horizontal"}
              onClick={() =>
                emitCoreChange(
                  updateWipeSettingsInConfig(config, { wipeOrientation: "horizontal" }),
                  { recordUndo: false },
                )
              }
              onKeyDown={handleButtonKeyDown}
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                config.wipeOrientation === "horizontal"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <Rows2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
              上下分割
            </button>
          </fieldset>

          <fieldset
            aria-label="比較対象"
            className="m-0 grid min-w-0 grid-cols-2 gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            <button
              type="button"
              disabled={disabled}
              data-testid="wipe-compare-before-after"
              aria-pressed={effectiveCompareMode === "before-after"}
              onClick={() =>
                emitCoreChange(
                  updateWipeSettingsInConfig(config, { wipeCompareMode: "before-after" }),
                  { recordUndo: false },
                )
              }
              onKeyDown={handleButtonKeyDown}
              className={`whitespace-nowrap rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                effectiveCompareMode === "before-after"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              補正前後
            </button>
            <button
              type="button"
              disabled={disabled || !config.referenceShot}
              data-testid="wipe-compare-reference-current"
              aria-pressed={effectiveCompareMode === "reference-current"}
              title={
                config.referenceShot
                  ? "基準カットと補正後を比較"
                  : "基準カットを登録すると比較できます"
              }
              onClick={() =>
                emitCoreChange(
                  updateWipeSettingsInConfig(config, { wipeCompareMode: "reference-current" }),
                  { recordUndo: false },
                )
              }
              onKeyDown={handleButtonKeyDown}
              className={`whitespace-nowrap rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                effectiveCompareMode === "reference-current"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              基準カット比較
            </button>
          </fieldset>
        </div>

        {/* Draggable Wipe Position Slider */}
        <div data-testid="wipe-position-control">
          <PrecisionSlider
            label="ワイプ位置"
            value={wipePct}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            unit="%"
            precision={0}
            disabled={disabled || !config.wipeEnabled}
            onChange={(nextPct) =>
              emitCoreChange(updateWipeSettingsInConfig(config, { wipePositionPct: nextPct }), {
                recordUndo: false,
              })
            }
          />
        </div>
      </div>

      {/* Section 2: Auto White Balance (Gray-World + White-Point Pick) */}
      <div
        data-testid="auto-wb-section"
        className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="whitespace-nowrap text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            自動ホワイトバランス
          </span>
          <span
            data-testid="wb-temp-tint-readout"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-timecode text-[10px] tabular-nums text-[var(--text-primary)]"
          >
            {wbReadoutLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            data-testid="auto-wb-gray-world-button"
            onClick={handleRunGrayWorld}
            onKeyDown={handleButtonKeyDown}
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Wand2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.75} />
            自動ホワイトバランス（全体解析）
          </button>

          <button
            type="button"
            disabled={disabled}
            data-testid="wb-eyedropper-toggle"
            aria-pressed={eyedropperArmed}
            onClick={() => setEyedropperArmed((prev) => !prev)}
            onKeyDown={handleButtonKeyDown}
            title="プレビュー上の白い被写体をクリックして白点を取得"
            className={`flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-medium transition-colors ${
              eyedropperArmed
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Pipette className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            スポイト
          </button>
        </div>

        {/* White-Point RGB Picker & Direct Sample Input */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
          <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
            <span>白点</span>
            <input
              type="color"
              disabled={disabled}
              data-testid="wb-white-point-color-picker"
              aria-label="白点カラーピッカー"
              value={rgbToHex(config.whitePointRgb)}
              onChange={handleWhitePointColorInput}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed"
            />
          </label>

          {(["R", "G", "B"] as const).map((label, idx) => {
            const chIdx = idx as 0 | 1 | 2;
            const chErr = wpErrors[chIdx];
            const errId = `${baseId}-wp-err-${label.toLowerCase()}`;
            return (
              <label
                key={label}
                className="flex items-center gap-0.5 text-[10px] text-[var(--text-secondary)]"
              >
                <span>{label}</span>
                <input
                  id={`${baseId}-wp-${label.toLowerCase()}`}
                  type="text"
                  inputMode="numeric"
                  disabled={disabled}
                  data-testid={`wb-white-point-${label.toLowerCase()}`}
                  aria-label={`白点 ${label}`}
                  aria-invalid={chErr ? "true" : undefined}
                  aria-errormessage={chErr ? errId : undefined}
                  value={wpDrafts[chIdx]}
                  onFocus={() => handleWhitePointFocus(chIdx)}
                  onBlur={() => handleWhitePointBlur(chIdx)}
                  onKeyDown={(e) => handleWhitePointKeyDown(chIdx, e)}
                  onChange={(e) => handleWhitePointChannelChange(chIdx, e.currentTarget.value)}
                  className={`w-11 min-w-[44px] rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-0.5 text-right font-timecode text-[10px] tabular-nums text-[var(--text-primary)] outline-none [appearance:textfield] focus:border-[var(--accent-focus)] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${
                    chErr ? "border-[var(--btn-danger-border)]" : "border-[var(--border-subtle)]"
                  } ${DISABLED_BTN_CLASS}`}
                />
              </label>
            );
          })}

          <button
            type="button"
            disabled={disabled}
            data-testid="wb-apply-white-point-button"
            onClick={() => handleRunWhitePoint(config.whitePointRgb)}
            onKeyDown={handleButtonKeyDown}
            className={`ml-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            白点補正
          </button>
        </div>

        {(wpErrors[0] || wpErrors[1] || wpErrors[2]) && (
          <div className="flex flex-col gap-0.5">
            {(["R", "G", "B"] as const).map((label, idx) => {
              const err = wpErrors[idx as 0 | 1 | 2];
              if (!err) return null;
              return (
                <div
                  key={`wp-err-${label}`}
                  id={`${baseId}-wp-err-${label.toLowerCase()}`}
                  role="alert"
                  data-testid={`wb-white-point-${label.toLowerCase()}-error`}
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  白点 {label}: {err}
                </div>
              );
            })}
          </div>
        )}

        {/* RGB Linear Gain Readout */}
        <div
          data-testid="wb-gains-readout"
          className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-timecode tabular-nums text-[var(--text-secondary)]"
        >
          <span>
            ゲイン R {config.whiteBalance.rGain.toFixed(2)} / G{" "}
            {config.whiteBalance.gGain.toFixed(2)} / B {config.whiteBalance.bGain.toFixed(2)}
          </span>
          <span>
            {config.whiteBalanceMode === "gray-world"
              ? "全体解析"
              : config.whiteBalanceMode === "white-point"
                ? "白点指定"
                : "未補正"}
          </span>
        </div>

        <div data-testid="wb-strength-control">
          <PrecisionSlider
            label="ホワイトバランス強度"
            value={wbStrengthPct}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            unit="%"
            precision={0}
            disabled={disabled || config.whiteBalanceMode === "none"}
            onChange={(nextPct) =>
              emitCoreChange({ ...config, whiteBalanceStrength: clampUnit(nextPct / 100) })
            }
          />
        </div>
      </div>

      {/* Section 3: Reinhard CIE Lab Shot-to-Shot Color Match */}
      <div
        data-testid="shot-match-section"
        className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            ショットカラーマッチ（基準カット合わせ）
          </span>
          {config.referenceShot && (
            <button
              type="button"
              disabled={disabled}
              data-testid="shot-match-clear-reference"
              onClick={() => emitCoreChange(registerReferenceShotInConfig(config, null))}
              onKeyDown={handleButtonKeyDown}
              aria-label="基準カットを解除"
              className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              <X className="h-2.5 w-2.5" strokeWidth={1.8} />
              解除
            </button>
          )}
        </div>

        {/* Register / Load Reference Actions */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            data-testid="shot-match-capture-reference"
            onClick={handleCaptureCurrentAsReference}
            onKeyDown={handleButtonKeyDown}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Camera className="h-3 w-3 text-[var(--accent-focus)]" strokeWidth={1.75} />
            現在画を基準登録
          </button>

          <input
            ref={fileInputRef}
            type="file"
            disabled={disabled}
            accept="image/png,image/jpeg,image/webp"
            data-testid="shot-match-reference-file-input"
            aria-label="基準カット画像を読み込み"
            onChange={handleUploadReferenceFile}
            className="sr-only"
          />
          <button
            type="button"
            disabled={disabled}
            data-testid="shot-match-upload-reference"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={handleButtonKeyDown}
            className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <Upload className="h-3 w-3" strokeWidth={1.75} />
            画像読込
          </button>
        </div>

        {/* Built-in Reference Shot Presets */}
        <div className="grid grid-cols-2 gap-1">
          {builtinReferences.map((preset) => {
            const isSelected = config.referenceShot?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`shot-match-preset-${preset.id}`}
                aria-pressed={isSelected}
                onClick={() => handleSelectBuiltinReference(preset)}
                onKeyDown={handleButtonKeyDown}
                className={`truncate rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {uploadError && (
          <div
            role="alert"
            data-testid="shot-match-upload-error"
            className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
          >
            {uploadError}
          </div>
        )}

        {/* Reference CIE Lab Summary Chips */}
        {config.referenceShot ? (
          <div
            data-testid="shot-match-lab-summary"
            className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="truncate font-medium text-[var(--text-primary)]">
                基準: {config.referenceShot.label}
              </span>
              <span className="shrink-0 text-[10px] text-[var(--status-ok)]">CIE Lab 解析済</span>
            </div>
            <div className="grid grid-cols-3 gap-1 font-timecode text-[10px] tabular-nums">
              <span
                data-testid="ref-lab-chip-l"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-center text-[var(--text-secondary)]"
              >
                L*{" "}
                {formatLabChip(
                  config.referenceShot.stats.meanL,
                  config.referenceShot.stats.stdL,
                  false,
                )}
              </span>
              <span
                data-testid="ref-lab-chip-a"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-center text-[var(--text-secondary)]"
              >
                a*{" "}
                {formatLabChip(
                  config.referenceShot.stats.meanA,
                  config.referenceShot.stats.stdA,
                  true,
                )}
              </span>
              <span
                data-testid="ref-lab-chip-b"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-center text-[var(--text-secondary)]"
              >
                b*{" "}
                {formatLabChip(
                  config.referenceShot.stats.meanB,
                  config.referenceShot.stats.stdB,
                  true,
                )}
              </span>
            </div>
          </div>
        ) : (
          <div
            data-testid="shot-match-empty-hint"
            className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]"
          >
            基準カットを登録または選択すると、明るさと色分布（CIE Lab）を自動転写します。
          </div>
        )}

        {/* Shot Match Strength Slider */}
        <div data-testid="shot-match-strength-control">
          <PrecisionSlider
            label="カラーマッチ強度"
            value={matchStrengthPct}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            unit="%"
            precision={0}
            disabled={disabled || !config.referenceShot}
            onChange={(nextPct) =>
              emitCoreChange({ ...config, matchStrength: clampUnit(nextPct / 100) })
            }
          />
        </div>
      </div>

      {/* Section 4: Custom Color Match Presets */}
      <div
        data-testid="color-match-custom-presets-section"
        className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            自作色合わせ設定
          </span>
          <span
            data-testid="color-match-preset-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {presetStore.presets.length} 件
          </span>
        </div>

        <div className="flex flex-col gap-1">
          <input
            id={`${baseId}-preset-name`}
            type="text"
            value={presetNameInput}
            disabled={disabled}
            data-testid="color-match-preset-name-input"
            aria-label="自作設定名"
            aria-invalid={presetNameError ? "true" : undefined}
            aria-errormessage={presetNameError ? `${baseId}-preset-name-err` : undefined}
            onFocus={() => {
              if (presetNameError === null) presetNameOriginRef.current = presetNameInput;
              focusedFieldRef.current = { kind: "name" };
              focusedEpochRef.current = scopeEpochRef.current;
            }}
            onBlur={() => {
              const startEpoch = focusedEpochRef.current;
              if (skipNextPresetNameBlurRef.current) {
                skipNextPresetNameBlurRef.current = false;
                if (focusedFieldRef.current?.kind === "name") {
                  focusedFieldRef.current = null;
                }
                return;
              }
              if (startEpoch !== null && startEpoch !== scopeEpochRef.current) return;
              if (focusedFieldRef.current?.kind === "name") {
                focusedFieldRef.current = null;
                focusedEpochRef.current = null;
              }
              if (presetNameError !== null) {
                setPresetNameError(
                  validateTextDraft(presetNameInput, MAX_PRESET_NAME_UTF16, "設定名", true),
                );
              }
            }}
            onKeyDown={(e) => handleTextInputKeyDown("name", e)}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setPresetNameInput(v);
              setPresetNameError(validateTextDraft(v, MAX_PRESET_NAME_UTF16, "設定名", true));
            }}
            placeholder="設定名（例: 夕方室内フラット）"
            className={`w-full rounded-[2px] border bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${
              presetNameError
                ? "border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)]"
            } ${DISABLED_BTN_CLASS}`}
          />
          {presetNameError && (
            <div
              id={`${baseId}-preset-name-err`}
              role="alert"
              data-testid="color-match-preset-name-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {presetNameError}
            </div>
          )}
          <input
            id={`${baseId}-preset-note`}
            type="text"
            value={presetNoteInput}
            disabled={disabled}
            data-testid="color-match-preset-note-input"
            aria-label="用途メモ"
            aria-invalid={presetNoteError ? "true" : undefined}
            aria-errormessage={presetNoteError ? `${baseId}-preset-note-err` : undefined}
            onFocus={() => {
              if (presetNoteError === null) presetNoteOriginRef.current = presetNoteInput;
              focusedFieldRef.current = { kind: "note" };
              focusedEpochRef.current = scopeEpochRef.current;
            }}
            onBlur={() => {
              const startEpoch = focusedEpochRef.current;
              if (skipNextPresetNoteBlurRef.current) {
                skipNextPresetNoteBlurRef.current = false;
                if (focusedFieldRef.current?.kind === "note") {
                  focusedFieldRef.current = null;
                }
                return;
              }
              if (startEpoch !== null && startEpoch !== scopeEpochRef.current) return;
              if (focusedFieldRef.current?.kind === "note") {
                focusedFieldRef.current = null;
                focusedEpochRef.current = null;
              }
              if (presetNoteError !== null) {
                setPresetNoteError(
                  validateTextDraft(presetNoteInput, MAX_PRESET_NOTE_UTF16, "用途メモ", true),
                );
              }
            }}
            onKeyDown={(e) => handleTextInputKeyDown("note", e)}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setPresetNoteInput(v);
              setPresetNoteError(validateTextDraft(v, MAX_PRESET_NOTE_UTF16, "用途メモ", true));
            }}
            placeholder="用途メモ（例: 第3話キッチン向け）"
            className={`w-full rounded-[2px] border bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${
              presetNoteError
                ? "border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)]"
            } ${DISABLED_BTN_CLASS}`}
          />
          {presetNoteError && (
            <div
              id={`${baseId}-preset-note-err`}
              role="alert"
              data-testid="color-match-preset-note-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {presetNoteError}
            </div>
          )}
          <button
            type="button"
            disabled={
              disabled ||
              !presetNameInput.trim() ||
              presetNameError !== null ||
              presetNoteError !== null
            }
            data-testid="color-match-preset-save-button"
            onClick={handleSavePreset}
            onKeyDown={handleButtonKeyDown}
            className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--status-ok-on-solid)] transition-colors enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" strokeWidth={1.8} />
            現在の設定を保存
          </button>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search
                className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-secondary)]"
                strokeWidth={1.8}
              />
              <input
                id={`${baseId}-preset-search`}
                type="text"
                value={searchQuery}
                disabled={disabled}
                data-testid="color-match-preset-search-input"
                aria-label="自作色合わせ設定を検索"
                aria-invalid={searchError ? "true" : undefined}
                aria-errormessage={searchError ? `${baseId}-preset-search-err` : undefined}
                onFocus={() => {
                  if (searchError === null) searchOriginRef.current = searchQuery;
                  focusedFieldRef.current = { kind: "search" };
                }}
                onBlur={() => {
                  if (focusedFieldRef.current?.kind === "search") focusedFieldRef.current = null;
                  if (skipNextSearchBlurRef.current) {
                    skipNextSearchBlurRef.current = false;
                    return;
                  }
                }}
                onKeyDown={(e) => handleTextInputKeyDown("search", e)}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  setSearchQuery(v);
                  const err = validateTextDraft(v, MAX_SEARCH_QUERY_UTF16, "検索語", true);
                  setSearchError(err);
                  if (!err) {
                    setEffectiveSearchQuery(v);
                    searchOriginRef.current = v;
                  }
                }}
                placeholder="名前・メモ検索"
                className={`w-full rounded-[2px] border bg-[var(--bg-panel)] py-1 pr-2 pl-6 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${
                  searchError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                } ${DISABLED_BTN_CLASS}`}
              />
            </div>
            <button
              type="button"
              disabled={disabled}
              data-testid="color-match-preset-fav-filter"
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly((prev) => !prev)}
              onKeyDown={handleButtonKeyDown}
              className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                favoritesOnly
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <Star className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
              のみ
            </button>
          </div>
          {searchError && (
            <div
              id={`${baseId}-preset-search-err`}
              role="alert"
              data-testid="color-match-preset-search-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {searchError}
            </div>
          )}
        </div>

        {filteredPresets.length > 0 ? (
          <div className="flex flex-col gap-1" data-testid="color-match-preset-list">
            {filteredPresets.map((preset, idx) => {
              const isFav = favoriteSet.has(preset.id);
              const isMatched = areCoreSettingsEqual(preset.settings, currentCore);
              return (
                <div
                  key={filteredPresetRenderKeys[idx]}
                  data-testid="color-match-preset-card"
                  aria-current={isMatched ? "true" : undefined}
                  className={`flex flex-col gap-1 rounded-[2px] border px-2 py-1.5 ${
                    isMatched
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {isFav ? "★ " : ""}
                        {preset.name}
                      </div>
                      {preset.note && (
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {preset.note}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleApplyPreset(preset)}
                      onKeyDown={handleButtonKeyDown}
                      className={`rounded-[2px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-ok)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${preset.name}のお気に入り切り替え`}
                      aria-pressed={isFav}
                      onClick={() => handleToggleFavorite(preset.id)}
                      onKeyDown={handleButtonKeyDown}
                      className={`flex items-center justify-center rounded-[2px] border px-1 py-0.5 text-[10px] transition-colors ${
                        isFav
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${preset.name}を削除`}
                      onClick={() => handleDeletePreset(preset)}
                      onKeyDown={handleButtonKeyDown}
                      className={`flex items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0.5 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
            {presetStore.presets.length === 0
              ? "よく使う色合わせ設定を保存してカット間で再利用できます。"
              : "条件に一致する自作設定がありません。"}
          </div>
        )}
      </div>
    </section>
  );
}
