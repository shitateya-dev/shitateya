import {
  ClipboardCopy,
  ClipboardPaste,
  Download,
  FileDown,
  FolderCog,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  normalizeNumericDraftText,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildColorCurvesPresetSpec,
  buildQuickHueAnchorPoints,
  COLOR_CURVE_CHANNELS,
  COLOR_CURVE_QUICK_ANCHORS,
  COLOR_CURVES_PRESETS,
  type ColorCurveKind,
  type ColorCurvePoint,
  type ColorCurvesPresetId,
  type ColorCurvesSpec,
  createDefaultColorCurvesSpec,
  evaluateColorCurve,
  hueDegToUnit,
  hueUnitToDeg,
  isColorCurvesDefault,
  isCurveFlat,
  isPeriodicHueCurve,
  MAX_HUE_VS_HUE_SHIFT_DEG,
  MAX_HUE_VS_LUM_SHIFT,
  removeColorCurvePoint,
  upsertColorCurvePoint,
  wrapHueUnit,
} from "./colorCurvesEngine";
import {
  ALL_COLOR_CURVE_KINDS,
  areColorCurvesSpecsEqual,
  COLOR_CURVES_PRESET_NAME_MAX,
  COLOR_CURVES_PRESET_NOTE_MAX,
  COLOR_CURVES_PRESET_PACK_SCHEMA,
  COLOR_CURVES_PRESET_PACK_VERSION,
  COLOR_CURVES_PRESET_STORAGE_KEY,
  type ColorCurvesConflictPolicy,
  type ColorCurvesCustomPreset,
  cloneColorCurvesSpec,
  colorCurvesPresetActions,
  diffColorCurveChannels,
  filterAndSortColorCurvesPresets,
  getColorCurvesPresetStoreSnapshot,
  MAX_COLOR_CURVE_POINTS_PER_CHANNEL,
  matchColorCurvesPresetId,
  useColorCurvesPresetStore,
} from "./colorCurvesPresetStore";

export interface ColorCurvesPanelProps {
  readonly spec: ColorCurvesSpec;
  readonly disabled?: boolean;
  readonly nodeBypassed?: boolean;
  readonly initialCurveKind?: ColorCurveKind;
  readonly onChange: (next: ColorCurvesSpec) => void;
  readonly onApplyPreset?: (presetId: ColorCurvesPresetId) => void;
  readonly onResetCurve?: (kind: ColorCurveKind) => void;
  readonly onResetAll: () => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly onUndo?: () => void;
  readonly onRedo?: () => void;
  /** Optional clip identifier to isolate Undo/Redo fallback and A/B snapshots across clips */
  readonly clipScopeKey?: string;
  /** Optional initial expanded state for the JSON share/exchange drawer */
  readonly defaultExchangeOpen?: boolean;
}

const MAX_UNDO_STEPS = 50;
const SEARCH_MAX_LEN = 120;
const JSON_MAX_UTF8_BYTES = 1_048_576;
const JSON_MAX_DEPTH = 16;
const JSON_MAX_CONTAINER_NODES = 10_000;
const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const MIN_POINT_SEPARATION = 1e-4;

const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const SVG_WIDTH = 240;
const SVG_HEIGHT = 148;
const PLOT_LEFT = 10;
const PLOT_RIGHT = 230;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 122;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;
const PLOT_MID_Y = PLOT_TOP + PLOT_HEIGHT * 0.5;
const BAR_TOP = 128;
const BAR_HEIGHT = 10;
const CURVE_SAMPLES = 96;

type FocusedFieldId =
  "ptX" | "ptY" | "name" | "note" | "search" | "importJson" | "exportJson" | null;

type PanelNotice = {
  readonly kind: "ok" | "error";
  readonly text: string;
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundTo(v: number, digits: number): number {
  const safe = Number.isFinite(v) ? v : 0;
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function containsControlOrInvisibleChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

function makeUniqueKeyCounter() {
  const counts = new Map<string, number>();
  return (base: string): string => {
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return next === 1 ? base : `${base}__dup_${next}`;
  };
}

function validateTextField(
  raw: string,
  label: string,
  maxLen: number,
  required = false,
): string | null {
  if (containsControlOrInvisibleChar(raw)) {
    return `${label}に制御文字・不可視文字は使用できません。`;
  }
  if (raw.length > maxLen) {
    return `${label}は ${maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  if (required && raw.trim().length === 0) {
    return `${label}を入力してください。`;
  }
  return null;
}

function hasRawJsonKeyHazard(raw: string): string | null {
  let i = 0;
  const len = raw.length;
  const stack: ("object" | "array")[] = [];
  let expectKey = false;
  let containerCount = 0;

  while (i < len) {
    const ch = raw[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      containerCount += 1;
      if (containerCount > JSON_MAX_CONTAINER_NODES) {
        return `JSON の構造ノード数が上限（${JSON_MAX_CONTAINER_NODES.toLocaleString()}）を超えています。`;
      }
      stack.push("object");
      if (stack.length > JSON_MAX_DEPTH) {
        return `JSON のネスト深さが上限（${JSON_MAX_DEPTH}）を超えています。`;
      }
      expectKey = true;
      i += 1;
      continue;
    }
    if (ch === "[") {
      containerCount += 1;
      if (containerCount > JSON_MAX_CONTAINER_NODES) {
        return `JSON の構造ノード数が上限（${JSON_MAX_CONTAINER_NODES.toLocaleString()}）を超えています。`;
      }
      stack.push("array");
      if (stack.length > JSON_MAX_DEPTH) {
        return `JSON のネスト深さが上限（${JSON_MAX_DEPTH}）を超えています。`;
      }
      expectKey = false;
      i += 1;
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
      i += 1;
      continue;
    }
    if (ch === ":") {
      expectKey = false;
      i += 1;
      continue;
    }
    if (ch === ",") {
      expectKey = stack[stack.length - 1] === "object";
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      let escaped = false;
      while (i < len) {
        const c = raw[i];
        if (escaped) {
          escaped = false;
          i += 1;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          i += 1;
          continue;
        }
        if (c === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      if (expectKey) {
        let j = i;
        while (
          j < len &&
          (raw[j] === " " || raw[j] === "\t" || raw[j] === "\r" || raw[j] === "\n")
        ) {
          j += 1;
        }
        if (raw[j] === ":") {
          let decoded = "";
          try {
            decoded = JSON.parse(raw.slice(start, i)) as string;
          } catch {
            return "JSON のキー文字列が不正です。";
          }
          if (POLLUTION_KEYS.has(decoded)) {
            return `危険なキー「${decoded}」を含む共有データは取り込めません。`;
          }
          if (containsControlOrInvisibleChar(decoded)) {
            return "JSON のキーに制御文字・不可視文字が含まれているため取り込めません。";
          }
        }
        expectKey = false;
      }
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const start = i;
      i += 1;
      while (i < len && /[0-9eE+\-.]/.test(raw[i])) {
        i += 1;
      }
      const token = raw.slice(start, i);
      const num = Number(token);
      if (!Number.isFinite(num)) {
        return `有限でない数値（${token}）が含まれているため取り込めません。`;
      }
      expectKey = false;
      continue;
    }
    i += 1;
  }
  return null;
}

function validateParsedJsonStructure(root: unknown): string | null {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }];
  let containerCount = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { value, depth } = current;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return "非有限の数値（NaN / Infinity）が含まれているため取り込めません。";
      }
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const nextDepth = depth + 1;
    if (nextDepth > JSON_MAX_DEPTH) {
      return `JSON のネスト深さが上限（${JSON_MAX_DEPTH}）を超えています。`;
    }
    containerCount += 1;
    if (containerCount > JSON_MAX_CONTAINER_NODES) {
      return `JSON の構造ノード数が上限（${JSON_MAX_CONTAINER_NODES.toLocaleString()}）を超えています。`;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: nextDepth });
      }
    } else {
      const keys = Object.keys(value);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (POLLUTION_KEYS.has(key)) {
          return `危険なキー「${key}」を含む共有データは取り込めません。`;
        }
        if (containsControlOrInvisibleChar(key)) {
          return "JSON のキーに制御文字・不可視文字が含まれているため取り込めません。";
        }
        stack.push({
          value: (value as Record<string, unknown>)[key],
          depth: nextDepth,
        });
      }
    }
  }
  return null;
}

function stripCurveLabelControlChars(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || code === 0x7f) {
      continue;
    }
    cleaned += raw[i];
  }
  return cleaned.trim();
}

function validateCurvesPackJsonStrict(rawText: string): { ok: boolean; error?: string } {
  if (!rawText.trim()) {
    return { ok: false, error: "取り込む共有データを貼り付けてください。" };
  }
  const bytes = utf8ByteLength(rawText);
  if (bytes > JSON_MAX_UTF8_BYTES) {
    return {
      ok: false,
      error: `共有データのサイズ（${bytes.toLocaleString()} バイト）が上限（1 MiB / ${JSON_MAX_UTF8_BYTES.toLocaleString()} バイト）を超えています。`,
    };
  }
  const rawHazard = hasRawJsonKeyHazard(rawText);
  if (rawHazard) {
    return { ok: false, error: rawHazard };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "共有データの形式が正しくありません。読み込みを中止しました。" };
  }
  const structError = validateParsedJsonStructure(parsed);
  if (structError) {
    return { ok: false, error: structError };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "共有データの構造を解釈できませんでした。" };
  }
  const pack = parsed as { schema?: unknown; version?: unknown; presets?: unknown };
  if (pack.schema !== COLOR_CURVES_PRESET_PACK_SCHEMA) {
    return { ok: false, error: "色相・彩度・輝度カーブの共有データではありません。" };
  }
  if (pack.version !== COLOR_CURVES_PRESET_PACK_VERSION || !Array.isArray(pack.presets)) {
    return { ok: false, error: "対応していないバージョンの共有データです。" };
  }
  if (pack.presets.length === 0) {
    return { ok: false, error: "取り込むルック項目が空です（0件）。" };
  }
  const seenNames = new Set<string>();
  let validCount = 0;
  for (const item of pack.presets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as { name?: unknown; spec?: unknown };
    if (!rec.spec || typeof rec.spec !== "object" || Array.isArray(rec.spec)) continue;
    const cleaned = stripCurveLabelControlChars(rec.name).slice(0, COLOR_CURVES_PRESET_NAME_MAX);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seenNames.has(lower)) {
      return {
        ok: false,
        error: `パック内に重複するルック名「${cleaned}」が含まれています。`,
      };
    }
    seenNames.add(lower);
    validCount += 1;
  }
  if (validCount === 0) {
    return {
      ok: false,
      error: "検証の結果、取り込める有効なルックが 0 件でした（全件除外）。",
    };
  }
  return { ok: true };
}

function getCurvesStorageLikeStore(): Storage | null {
  // colorCurvesPresetStore.ts の getStorage() と同じく localStorage のみ解決する
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

function verifyCurvesPersistedState(
  expectedPresets: readonly ColorCurvesCustomPreset[],
  expectedFavoriteIds: readonly string[],
): string | null {
  const storage = getCurvesStorageLikeStore();
  if (!storage) {
    return null;
  }
  let raw: string | null = null;
  try {
    raw = storage.getItem(COLOR_CURVES_PRESET_STORAGE_KEY);
  } catch {
    return "保存先の読み戻しに失敗したため、直前に保存できた状態へ戻しました（未保存の変更は失われました）。";
  }
  if (!raw) {
    return "保存先へ書き込みを確認できなかったため、直前に保存できた状態へ戻しました（未保存の変更は失われました）。";
  }
  try {
    const parsed = JSON.parse(raw);
    const expected = JSON.parse(
      JSON.stringify({
        version: COLOR_CURVES_PRESET_PACK_VERSION,
        presets: expectedPresets,
        favoriteIds: expectedFavoriteIds,
      }),
    );
    if (JSON.stringify(parsed) !== JSON.stringify(expected)) {
      return "保存先の内容が最新状態と一致しなかったため、直前に保存できた状態へ戻しました（未保存の変更は失われました）。";
    }
  } catch {
    return "保存先のデータが破損していたため、直前に保存できた状態へ戻しました（未保存の変更は失われました）。";
  }
  return null;
}

function guardButtonRepeat(e: ReactKeyboardEvent<HTMLButtonElement>): boolean {
  if (isImeComposingKeyEvent(e)) {
    return true;
  }
  if (e.repeat && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  return false;
}

function pointToSvgX(x: number): number {
  return PLOT_LEFT + clamp(x, 0, 1) * PLOT_WIDTH;
}

function pointToSvgY(y: number): number {
  return PLOT_MID_Y - clamp(y, -1, 1) * (PLOT_HEIGHT * 0.5);
}

function clientToPlotPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
  periodic: boolean,
): ColorCurvePoint {
  const rect = svg.getBoundingClientRect();
  const safeW = rect.width > 1 ? rect.width : SVG_WIDTH;
  const safeH = rect.height > 1 ? rect.height : SVG_HEIGHT;
  const svgX = ((clientX - rect.left) / safeW) * SVG_WIDTH;
  const svgY = ((clientY - rect.top) / safeH) * SVG_HEIGHT;
  const rawX = clamp((svgX - PLOT_LEFT) / PLOT_WIDTH, 0, periodic ? 0.999 : 1);
  const rawY = clamp((PLOT_MID_Y - svgY) / (PLOT_HEIGHT * 0.5), -1, 1);
  return {
    x: Number(rawX.toFixed(4)),
    y: Number(rawY.toFixed(3)),
  };
}

function formatHuePointSwatch(kind: ColorCurveKind, x: number): string {
  if (isPeriodicHueCurve(kind)) {
    const deg = Math.round(hueUnitToDeg(x));
    return `hsl(${deg}, 88%, 56%)`;
  }
  const lum = Math.round(clamp(x, 0, 1) * 230 + 18);
  return `rgb(${lum}, ${lum}, ${lum})`;
}

function formatCurveReadout(kind: ColorCurveKind, point: ColorCurvePoint | null): string {
  if (!point) {
    return "クリックで点追加・ドラッグ移動・ダブルクリック／Delete削除";
  }
  if (kind === "hue_vs_hue") {
    const deg = Math.round(hueUnitToDeg(point.x));
    const shift = Math.round(point.y * MAX_HUE_VS_HUE_SHIFT_DEG);
    return `色相 ${deg}° → ${shift >= 0 ? `+${shift}` : `${shift}`}°`;
  }
  if (kind === "hue_vs_sat") {
    const deg = Math.round(hueUnitToDeg(point.x));
    const pct = Math.round((1 + point.y) * 100);
    return `色相 ${deg}° → 彩度 ${pct}%`;
  }
  if (kind === "hue_vs_lum") {
    const deg = Math.round(hueUnitToDeg(point.x));
    const lumPct = Math.round(point.y * MAX_HUE_VS_LUM_SHIFT * 100);
    return `色相 ${deg}° → 輝度 ${lumPct >= 0 ? `+${lumPct}` : `${lumPct}`}%`;
  }
  const lumaPct = Math.round(clamp(point.x, 0, 1) * 100);
  const satPct = Math.round((1 + point.y) * 100);
  return `輝度 ${lumaPct}% → 彩度 ${satPct}%`;
}

function formatPointXDisplay(kind: ColorCurveKind, x: number): string {
  if (isPeriodicHueCurve(kind)) {
    return String(roundTo(hueUnitToDeg(x), 1));
  }
  return String(roundTo(clamp(x, 0, 1) * 100, 1));
}

function formatPointYDisplay(y: number): string {
  return String(roundTo(clamp(y, -1, 1) * 100, 1));
}

function findNearestPointIndex(
  points: readonly ColorCurvePoint[],
  targetX: number,
  periodic: boolean,
): number {
  let bestIdx = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const raw = Math.abs(points[i].x - targetX);
    const dist = periodic ? Math.min(raw, 1 - raw) : raw;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function haveCurvePointsChanged(
  a: readonly ColorCurvePoint[],
  b: readonly ColorCurvePoint[],
): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs(a[i].x - b[i].x) > 1e-5 || Math.abs(a[i].y - b[i].y) > 1e-5) {
      return true;
    }
  }
  return false;
}

export function haveColorCurvesChanged(a: ColorCurvesSpec, b: ColorCurvesSpec): boolean {
  return (
    haveCurvePointsChanged(a.hue_vs_hue, b.hue_vs_hue) ||
    haveCurvePointsChanged(a.hue_vs_sat, b.hue_vs_sat) ||
    haveCurvePointsChanged(a.hue_vs_lum, b.hue_vs_lum) ||
    haveCurvePointsChanged(a.lum_vs_sat, b.lum_vs_sat)
  );
}

interface ActiveCurveDrag {
  clipScopeKey: string | undefined;
  pointerId: number;
  kind: ColorCurveKind;
  index: number;
  startSpec: ColorCurvesSpec;
  latestSpec: ColorCurvesSpec;
}

export function ColorCurvesPanel({
  spec,
  disabled = false,
  nodeBypassed = false,
  initialCurveKind = "hue_vs_hue",
  onChange,
  onApplyPreset: _onApplyPreset,
  onResetCurve,
  onResetAll,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  clipScopeKey,
  defaultExchangeOpen = false,
}: ColorCurvesPanelProps) {
  const uid = useId().replace(/:/g, "");
  const [activeKind, setActiveKind] = useState<ColorCurveKind>(initialCurveKind);
  const [selectedPointIndex, setSelectedPointIndex] = useState<number | null>(null);
  const [draftSpec, setDraftSpec] = useState<ColorCurvesSpec | null>(null);

  const [pointXDraft, setPointXDraft] = useState<string | null>(null);
  const [pointXError, setPointXError] = useState<string | null>(null);
  const [pointYDraft, setPointYDraft] = useState<string | null>(null);
  const [pointYError, setPointYError] = useState<string | null>(null);

  // Per-clip Undo/Redo fallback (used only when parent does not provide onUndo/onRedo) & A/B compare
  const [localPast, setLocalPast] = useState<readonly ColorCurvesSpec[]>([]);
  const [localFuture, setLocalFuture] = useState<readonly ColorCurvesSpec[]>([]);
  const [slotA, setSlotA] = useState<ColorCurvesSpec | null>(null);
  const [slotB, setSlotB] = useState<ColorCurvesSpec | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom looks store & UI state
  const presetStore = useColorCurvesPresetStore();
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [favDraft, setFavDraft] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [appliedSearchQuery, setAppliedSearchQuery] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [feedback, setFeedback] = useState<PanelNotice | null>(null);

  // JSON share drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importJsonError, setImportJsonError] = useState<string | null>(null);
  const [importPolicy, setImportPolicy] = useState<ColorCurvesConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<PanelNotice | null>(null);
  const [focusedField, setFocusedField] = useState<FocusedFieldId>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const ptXInputRef = useRef<HTMLInputElement | null>(null);
  const ptYInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const importTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const exportTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const dragStateRef = useRef<ActiveCurveDrag | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const specRef = useRef(spec);
  const onChangeRef = useRef(onChange);
  const onResetCurveRef = useRef(onResetCurve);
  const onResetAllRef = useRef(onResetAll);
  const onUndoRef = useRef(onUndo);
  const onRedoRef = useRef(onRedo);
  const lastEmittedRef = useRef<ColorCurvesSpec | null>(null);
  const prevClipScopeRef = useRef<string | undefined>(clipScopeKey);
  const clipScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  clipScopeKeyRef.current = clipScopeKey;
  const scopeEpochRef = useRef(0);
  const pointXDraftScopeRef = useRef<string | undefined>(clipScopeKey);
  const pointYDraftScopeRef = useRef<string | undefined>(clipScopeKey);
  const latestLocalPastRef = useRef(localPast);
  const latestLocalFutureRef = useRef(localFuture);
  const latestSlotARef = useRef(slotA);
  const latestSlotBRef = useRef(slotB);
  const latestActiveSlotRef = useRef(activeSlot);
  const latestSelectedIdxRef = useRef(selectedPointIndex);
  const latestActiveKindRef = useRef(activeKind);
  const latestPointXDraftRef = useRef(pointXDraft);
  const latestPointYDraftRef = useRef(pointYDraft);
  const latestExportJsonRef = useRef(exportJsonText);
  const latestImportJsonRef = useRef(importJsonText);
  const latestAppliedSearchRef = useRef(appliedSearchQuery);
  const latestNameDraftRef = useRef(nameDraft);
  const latestNoteDraftRef = useRef(noteDraft);

  specRef.current = spec;
  onChangeRef.current = onChange;
  onResetCurveRef.current = onResetCurve;
  onResetAllRef.current = onResetAll;
  onUndoRef.current = onUndo;
  onRedoRef.current = onRedo;
  latestLocalPastRef.current = localPast;
  latestLocalFutureRef.current = localFuture;
  latestSlotARef.current = slotA;
  latestSlotBRef.current = slotB;
  latestActiveSlotRef.current = activeSlot;
  latestSelectedIdxRef.current = selectedPointIndex;
  latestActiveKindRef.current = activeKind;
  latestPointXDraftRef.current = pointXDraft;
  latestPointYDraftRef.current = pointYDraft;
  latestExportJsonRef.current = exportJsonText;
  latestImportJsonRef.current = importJsonText;
  latestAppliedSearchRef.current = appliedSearchQuery;
  latestNameDraftRef.current = nameDraft;
  latestNoteDraftRef.current = noteDraft;

  const focusedFieldRef = useRef<FocusedFieldId>(null);
  const revertingRef = useRef(false);
  const mountedRef = useRef(true);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const activeLocksRef = useRef<Set<string>>(new Set());
  const pendingObjectUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const hasParentUndo = Boolean(onUndo);
  const hasParentRedo = Boolean(onRedo);
  const effectiveCanUndo = hasParentUndo ? canUndo : localPast.length > 0;
  const effectiveCanRedo = hasParentRedo ? canRedo : localFuture.length > 0;

  const revokeObjectUrlNow = useCallback((url: string) => {
    pendingObjectUrlsRef.current.delete(url);
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const timer of pendingTimersRef.current) {
        clearTimeout(timer);
      }
      pendingTimersRef.current.clear();
      for (const url of pendingObjectUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors
        }
      }
      pendingObjectUrlsRef.current.clear();
    };
  }, []);

  const runLocked = useCallback((op: string, targetId: string, fn: () => void): boolean => {
    const key = `${op}::${targetId}`;
    if (activeLocksRef.current.has(key)) return false;
    activeLocksRef.current.add(key);
    try {
      fn();
    } finally {
      queueMicrotask(() => {
        activeLocksRef.current.delete(key);
      });
    }
    return true;
  }, []);

  const runLockedAsync = useCallback(
    async (op: string, targetId: string, fn: () => Promise<void>): Promise<boolean> => {
      const key = `${op}::${targetId}`;
      if (activeLocksRef.current.has(key)) return false;
      activeLocksRef.current.add(key);
      try {
        await fn();
      } finally {
        queueMicrotask(() => {
          activeLocksRef.current.delete(key);
        });
      }
      return true;
    },
    [],
  );

  const clearPointDraftsAndErrors = useCallback(() => {
    latestPointXDraftRef.current = null;
    latestPointYDraftRef.current = null;
    setPointXDraft(null);
    setPointXError(null);
    setPointYDraft(null);
    setPointYError(null);
  }, []);

  const commitSpec = (
    next: ColorCurvesSpec,
    options?: {
      recordUndo?: boolean;
      overridePast?: readonly ColorCurvesSpec[];
      overrideFuture?: readonly ColorCurvesSpec[];
      overrideSlotA?: ColorCurvesSpec | null;
      overrideSlotB?: ColorCurvesSpec | null;
      overrideActiveSlot?: "A" | "B" | null;
      overrideSelectedIdx?: number | null;
      successFeedback?: string;
    },
  ): boolean => {
    const recordUndo = options?.recordUndo ?? true;
    const current = specRef.current;
    const clonedNext = cloneColorCurvesSpec(next);
    const prevPast = latestLocalPastRef.current;
    const prevFuture = latestLocalFutureRef.current;
    const prevSlotA = latestSlotARef.current;
    const prevSlotB = latestSlotBRef.current;
    const prevActiveSlot = latestActiveSlotRef.current;
    const prevSelectedIdx = latestSelectedIdxRef.current;
    const prevLastEmitted = lastEmittedRef.current;

    const changed = !areColorCurvesSpecsEqual(clonedNext, current);
    const nextPast =
      options?.overridePast ??
      (!hasParentUndo && recordUndo && changed
        ? [...prevPast, cloneColorCurvesSpec(current)].slice(-MAX_UNDO_STEPS)
        : prevPast);
    const nextFuture =
      options?.overrideFuture ?? (!hasParentUndo && recordUndo && changed ? [] : prevFuture);
    const nextSlotA = options?.overrideSlotA !== undefined ? options.overrideSlotA : prevSlotA;
    const nextSlotB = options?.overrideSlotB !== undefined ? options.overrideSlotB : prevSlotB;
    const nextActiveSlot =
      options?.overrideActiveSlot !== undefined ? options.overrideActiveSlot : prevActiveSlot;

    if (changed) {
      lastEmittedRef.current = clonedNext;
    }
    specRef.current = clonedNext;
    setLocalPast(nextPast);
    setLocalFuture(nextFuture);
    setSlotA(nextSlotA);
    setSlotB(nextSlotB);
    setActiveSlot(nextActiveSlot);
    latestLocalPastRef.current = nextPast;
    latestLocalFutureRef.current = nextFuture;
    latestSlotARef.current = nextSlotA;
    latestSlotBRef.current = nextSlotB;
    latestActiveSlotRef.current = nextActiveSlot;
    if (options?.overrideSelectedIdx !== undefined) {
      latestSelectedIdxRef.current = options.overrideSelectedIdx;
      setSelectedPointIndex(options.overrideSelectedIdx);
    }

    try {
      onChangeRef.current(clonedNext);
    } catch {
      lastEmittedRef.current = prevLastEmitted ? cloneColorCurvesSpec(prevLastEmitted) : null;
      specRef.current = cloneColorCurvesSpec(current);
      latestLocalPastRef.current = prevPast;
      latestLocalFutureRef.current = prevFuture;
      latestSlotARef.current = prevSlotA;
      latestSlotBRef.current = prevSlotB;
      latestActiveSlotRef.current = prevActiveSlot;
      latestSelectedIdxRef.current = prevSelectedIdx;
      setLocalPast(prevPast);
      setLocalFuture(prevFuture);
      setSlotA(prevSlotA);
      setSlotB(prevSlotB);
      setActiveSlot(prevActiveSlot);
      setSelectedPointIndex(prevSelectedIdx);
      let compNote = "";
      try {
        onChangeRef.current(cloneColorCurvesSpec(current));
      } catch {
        compNote = "（親状態の補償通知も失敗しました）";
      }
      setFeedback({
        kind: "error",
        text: `カーブ変更の反映に失敗したため、直前の状態へ戻しました。${compNote}`,
      });
      return false;
    }

    if (options?.successFeedback) {
      setFeedback({ kind: "ok", text: options.successFeedback });
    }
    return true;
  };
  const commitSpecRef = useRef(commitSpec);
  commitSpecRef.current = commitSpec;

  const clearAbortListeners = () => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelActiveDrag = () => {
    const drag = dragStateRef.current;
    if (!drag) return;
    dragStateRef.current = null;
    clearAbortListeners();
    latestSelectedIdxRef.current = null;
    setDraftSpec(null);
    setSelectedPointIndex(null);
    clearPointDraftsAndErrors();
    releasePointerCaptureSafely(svgRef.current, drag.pointerId);
  };
  const cancelActiveDragRef = useRef(cancelActiveDrag);
  cancelActiveDragRef.current = cancelActiveDrag;

  // Reset all state on clipScopeKey change; isolate Undo/Redo & A/B on external spec change
  useEffect(() => {
    const scopeChanged = prevClipScopeRef.current !== clipScopeKey;
    prevClipScopeRef.current = clipScopeKey;

    if (scopeChanged) {
      scopeEpochRef.current += 1;
      pointXDraftScopeRef.current = clipScopeKey;
      pointYDraftScopeRef.current = clipScopeKey;
      cancelActiveDragRef.current();
      latestSelectedIdxRef.current = null;
      latestLocalPastRef.current = [];
      latestLocalFutureRef.current = [];
      latestSlotARef.current = null;
      latestSlotBRef.current = null;
      latestActiveSlotRef.current = null;
      latestNameDraftRef.current = "";
      latestNoteDraftRef.current = "";
      latestAppliedSearchRef.current = "";
      latestExportJsonRef.current = "";
      latestImportJsonRef.current = "";
      setSelectedPointIndex(null);
      clearPointDraftsAndErrors();
      setLocalPast([]);
      setLocalFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setNameDraft("");
      setNameError(null);
      setNoteDraft("");
      setNoteError(null);
      setFavDraft(false);
      setSearchQuery("");
      setAppliedSearchQuery("");
      setSearchError(null);
      setFavoritesOnly(false);
      setFeedback(null);
      setExchangeOpen(defaultExchangeOpen);
      setExportJsonText("");
      setImportJsonText("");
      setImportJsonError(null);
      setImportPolicy("skip");
      setExchangeFeedback(null);
      focusedFieldRef.current = null;
      setFocusedField(null);
      lastEmittedRef.current = cloneColorCurvesSpec(spec);
      return;
    }

    if (
      lastEmittedRef.current !== null &&
      !areColorCurvesSpecsEqual(spec, lastEmittedRef.current)
    ) {
      setLocalPast([]);
      setLocalFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      if (focusedFieldRef.current !== "ptX") {
        latestPointXDraftRef.current = null;
        setPointXDraft(null);
        setPointXError(null);
      }
      if (focusedFieldRef.current !== "ptY") {
        latestPointYDraftRef.current = null;
        setPointYDraft(null);
        setPointYError(null);
      }
    }
    lastEmittedRef.current = cloneColorCurvesSpec(spec);
  }, [spec, clipScopeKey, clearPointDraftsAndErrors, defaultExchangeOpen]);

  // Cancel active drag and release isolated field focus Escape registration when disabled
  useEffect(() => {
    if (!disabled) return;
    cancelActiveDragRef.current();
    if (focusedFieldRef.current !== null) {
      focusedFieldRef.current = null;
      setFocusedField(null);
    }
  }, [disabled]);

  const revertFocusedField = useCallback((field: FocusedFieldId) => {
    if (!field) return;
    revertingRef.current = true;
    try {
      if (field === "ptX") {
        latestPointXDraftRef.current = null;
        setPointXDraft(null);
        setPointXError(null);
        ptXInputRef.current?.blur();
      } else if (field === "ptY") {
        latestPointYDraftRef.current = null;
        setPointYDraft(null);
        setPointYError(null);
        ptYInputRef.current?.blur();
      } else if (field === "name") {
        setNameError(null);
        nameInputRef.current?.blur();
      } else if (field === "note") {
        setNoteError(null);
        noteInputRef.current?.blur();
      } else if (field === "search") {
        setSearchQuery(latestAppliedSearchRef.current);
        setSearchError(null);
        searchInputRef.current?.blur();
      } else if (field === "importJson") {
        setImportJsonError(null);
        importTextareaRef.current?.blur();
      } else if (field === "exportJson") {
        exportTextareaRef.current?.blur();
      }
      focusedFieldRef.current = null;
      setFocusedField(null);
    } finally {
      queueMicrotask(() => {
        revertingRef.current = false;
      });
    }
  }, []);
  const revertFocusedFieldRef = useRef(revertFocusedField);
  revertFocusedFieldRef.current = revertFocusedField;

  // LIFO Escape registration: 1) exchange drawer
  useEffect(() => {
    if (!exchangeOpen) return;
    return registerModalEscapeHandler(() => {
      setExchangeOpen(false);
    });
  }, [exchangeOpen]);

  // LIFO Escape registration: 2) focused input field (above drawer)
  useEffect(() => {
    if (!focusedField) return;
    return registerModalEscapeHandler(() => {
      revertFocusedFieldRef.current(focusedFieldRef.current);
    });
  }, [focusedField]);

  const effectiveSpec = draftSpec ?? spec;
  const activeChannel =
    COLOR_CURVE_CHANNELS.find((ch) => ch.kind === activeKind) ?? COLOR_CURVE_CHANNELS[0];
  const activePoints = effectiveSpec[activeKind];
  const activeCurveFlat = isCurveFlat(activePoints);
  const isDefault = isColorCurvesDefault(effectiveSpec);
  const periodic = activeChannel.isPeriodicHue;
  const matchedPresetId = useMemo(() => matchColorCurvesPresetId(effectiveSpec), [effectiveSpec]);

  const finishActiveDrag = (pointerId: number) => {
    const drag = dragStateRef.current;
    if (!drag || !matchesActivePointerId(drag.pointerId, pointerId)) return;
    if (drag.clipScopeKey !== clipScopeKeyRef.current) {
      cancelActiveDragRef.current();
      return;
    }
    dragStateRef.current = null;
    clearAbortListeners();
    setDraftSpec(null);
    releasePointerCaptureSafely(svgRef.current, drag.pointerId);
    if (disabledRef.current) return;
    if (haveColorCurvesChanged(drag.startSpec, drag.latestSpec)) {
      const ok = commitSpecRef.current(drag.latestSpec);
      if (!ok) {
        latestSelectedIdxRef.current = null;
        setSelectedPointIndex(null);
        clearPointDraftsAndErrors();
      }
    }
  };
  const finishActiveDragRef = useRef(finishActiveDrag);
  finishActiveDragRef.current = finishActiveDrag;

  useEffect(() => () => cancelActiveDragRef.current(), []);

  const selectedPoint =
    selectedPointIndex !== null &&
    selectedPointIndex >= 0 &&
    selectedPointIndex < activePoints.length
      ? activePoints[selectedPointIndex]
      : null;

  // Release orphaned ptX/ptY focus and stale drafts when selectedPoint disappears externally
  useEffect(() => {
    if (selectedPoint) return;
    if (focusedFieldRef.current === "ptX" || focusedFieldRef.current === "ptY") {
      focusedFieldRef.current = null;
      setFocusedField(null);
    }
    if (latestPointXDraftRef.current !== null || latestPointYDraftRef.current !== null) {
      clearPointDraftsAndErrors();
    } else {
      setPointXError(null);
      setPointYError(null);
    }
  }, [selectedPoint, clearPointDraftsAndErrors]);

  const { curvePathD, areaPathD } = useMemo(() => {
    const cmds: string[] = [];
    for (let i = 0; i <= CURVE_SAMPLES; i += 1) {
      const x = i / CURVE_SAMPLES;
      const y = evaluateColorCurve(activeKind, activePoints, x);
      const sx = pointToSvgX(x);
      const sy = pointToSvgY(y);
      cmds.push(`${i === 0 ? "M" : "L"}${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    const lineD = cmds.join(" ");
    const fillD = `${lineD} L${PLOT_RIGHT.toFixed(1)},${PLOT_MID_Y.toFixed(1)} L${PLOT_LEFT.toFixed(1)},${PLOT_MID_Y.toFixed(1)} Z`;
    return { curvePathD: lineD, areaPathD: fillD };
  }, [activeKind, activePoints]);

  useEffect(() => {
    const handleWindowPointerMove = (event: PointerEvent) => {
      if (disabledRef.current) return;
      const drag = dragStateRef.current;
      const svg = svgRef.current;
      if (!drag || !svg || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
      if (drag.clipScopeKey !== clipScopeKeyRef.current) {
        cancelActiveDragRef.current();
        return;
      }
      const currentPoints = drag.latestSpec[drag.kind];
      if (drag.index < 0 || drag.index >= currentPoints.length) return;
      const isPeriodic = isPeriodicHueCurve(drag.kind);
      const nextPt = clientToPlotPoint(svg, event.clientX, event.clientY, isPeriodic);
      const nextPoints = upsertColorCurvePoint(drag.kind, currentPoints, nextPt, drag.index);
      const nextIdx = findNearestPointIndex(nextPoints, nextPt.x, isPeriodic);
      const nextSpec: ColorCurvesSpec = {
        ...drag.latestSpec,
        enabled: true,
        presetId: null,
        [drag.kind]: nextPoints,
      };
      dragStateRef.current = {
        ...drag,
        index: nextIdx,
        latestSpec: nextSpec,
      };
      setSelectedPointIndex(nextIdx);
      setDraftSpec(nextSpec);
    };

    const handleWindowPointerUp = (event: PointerEvent) => {
      finishActiveDragRef.current(event.pointerId);
    };

    const handleWindowPointerCancel = (event: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
      cancelActiveDragRef.current();
    };

    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerCancel);
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerCancel);
    };
  }, []);

  const scopeKeyForLock = clipScopeKey ?? "__default__";

  const handleToggleEnabled = (enabled: boolean) => {
    runLocked("toggleEnabled", scopeKeyForLock, () => {
      commitSpec({
        ...specRef.current,
        enabled,
      });
    });
  };

  const handleUndoClick = () => {
    runLocked("undo", scopeKeyForLock, () => {
      if (disabled) return;
      if (onUndoRef.current) {
        try {
          const result: unknown = onUndoRef.current();
          if (result === false) {
            setFeedback({ kind: "error", text: "取り消し操作を実行できませんでした。" });
            return;
          }
          clearPointDraftsAndErrors();
        } catch {
          setFeedback({ kind: "error", text: "取り消し操作中にエラーが発生しました。" });
        }
        return;
      }
      const past = latestLocalPastRef.current;
      if (past.length === 0) return;
      const target = past[past.length - 1];
      const currentClone = cloneColorCurvesSpec(specRef.current);
      const nextPast = past.slice(0, -1);
      const nextFuture = [...latestLocalFutureRef.current, currentClone].slice(-MAX_UNDO_STEPS);
      const ok = commitSpec(cloneColorCurvesSpec(target), {
        recordUndo: false,
        overridePast: nextPast,
        overrideFuture: nextFuture,
        overrideSelectedIdx: null,
        successFeedback: "直前のカーブ変更を取り消しました。",
      });
      if (ok) clearPointDraftsAndErrors();
    });
  };

  const handleRedoClick = () => {
    runLocked("redo", scopeKeyForLock, () => {
      if (disabled) return;
      if (onRedoRef.current) {
        try {
          const result: unknown = onRedoRef.current();
          if (result === false) {
            setFeedback({ kind: "error", text: "やり直し操作を実行できませんでした。" });
            return;
          }
          clearPointDraftsAndErrors();
        } catch {
          setFeedback({ kind: "error", text: "やり直し操作中にエラーが発生しました。" });
        }
        return;
      }
      const future = latestLocalFutureRef.current;
      if (future.length === 0) return;
      const target = future[future.length - 1];
      const currentClone = cloneColorCurvesSpec(specRef.current);
      const nextFuture = future.slice(0, -1);
      const nextPast = [...latestLocalPastRef.current, currentClone].slice(-MAX_UNDO_STEPS);
      const ok = commitSpec(cloneColorCurvesSpec(target), {
        recordUndo: false,
        overridePast: nextPast,
        overrideFuture: nextFuture,
        overrideSelectedIdx: null,
        successFeedback: "取り消したカーブ変更をやり直しました。",
      });
      if (ok) clearPointDraftsAndErrors();
    });
  };

  const handleResetActiveCurve = () => {
    runLocked("resetCurve", activeKind, () => {
      if (disabled) return;
      const prevSelected = latestSelectedIdxRef.current;
      const prevLastEmitted = lastEmittedRef.current;
      setSelectedPointIndex(null);
      clearPointDraftsAndErrors();
      if (onResetCurveRef.current) {
        lastEmittedRef.current = cloneColorCurvesSpec({
          ...specRef.current,
          presetId: null,
          [activeKind]: [],
        });
        try {
          onResetCurveRef.current(activeKind);
        } catch {
          lastEmittedRef.current = prevLastEmitted ? cloneColorCurvesSpec(prevLastEmitted) : null;
          setSelectedPointIndex(prevSelected);
          setFeedback({
            kind: "error",
            text: "カーブのリセットに失敗したため、直前の状態を維持しました。",
          });
        }
        return;
      }
      commitSpec({
        ...specRef.current,
        presetId: null,
        [activeKind]: Object.freeze([]),
      });
    });
  };

  const handleResetAllClick = () => {
    runLocked("resetAll", scopeKeyForLock, () => {
      if (disabled) return;
      const prevPast = latestLocalPastRef.current;
      const prevFuture = latestLocalFutureRef.current;
      const prevSelected = latestSelectedIdxRef.current;
      const prevLastEmitted = lastEmittedRef.current;
      const shouldPushPast = !hasParentUndo && !isColorCurvesDefault(specRef.current);
      if (shouldPushPast) {
        const nextPast = [...prevPast, cloneColorCurvesSpec(specRef.current)].slice(
          -MAX_UNDO_STEPS,
        );
        latestLocalPastRef.current = nextPast;
        latestLocalFutureRef.current = [];
        setLocalPast(nextPast);
        setLocalFuture([]);
      }
      lastEmittedRef.current = cloneColorCurvesSpec(createDefaultColorCurvesSpec());
      latestSelectedIdxRef.current = null;
      setSelectedPointIndex(null);
      clearPointDraftsAndErrors();
      try {
        const result: unknown = onResetAllRef.current();
        if (result === false) {
          lastEmittedRef.current = prevLastEmitted ? cloneColorCurvesSpec(prevLastEmitted) : null;
          latestLocalPastRef.current = prevPast;
          latestLocalFutureRef.current = prevFuture;
          latestSelectedIdxRef.current = prevSelected;
          setLocalPast(prevPast);
          setLocalFuture(prevFuture);
          setSelectedPointIndex(prevSelected);
          setFeedback({ kind: "error", text: "全体リセットを実行できませんでした。" });
        }
      } catch {
        lastEmittedRef.current = prevLastEmitted ? cloneColorCurvesSpec(prevLastEmitted) : null;
        latestLocalPastRef.current = prevPast;
        latestLocalFutureRef.current = prevFuture;
        latestSelectedIdxRef.current = prevSelected;
        setLocalPast(prevPast);
        setLocalFuture(prevFuture);
        setSelectedPointIndex(prevSelected);
        setFeedback({
          kind: "error",
          text: "全体リセットに失敗したため、直前の履歴を維持しました。",
        });
      }
    });
  };

  const handlePresetClick = (presetId: ColorCurvesPresetId) => {
    runLocked("applyPreset", presetId, () => {
      if (disabled) return;
      const next = buildColorCurvesPresetSpec(presetId);
      const label = COLOR_CURVES_PRESETS.find((p) => p.id === presetId)?.label ?? "";
      const ok = commitSpec(next, {
        overrideSelectedIdx: null,
        successFeedback: `「${label}」を適用しました。`,
      });
      if (ok) clearPointDraftsAndErrors();
    });
  };

  const handleQuickHueAnchorClick = (hueDeg: number) => {
    runLocked("quickAnchor", String(hueDeg), () => {
      if (disabled) return;
      const targetKind: ColorCurveKind = isPeriodicHueCurve(activeKind) ? activeKind : "hue_vs_sat";
      if (targetKind !== activeKind) {
        setActiveKind(targetKind);
      }
      const nextPoints = buildQuickHueAnchorPoints(specRef.current[targetKind], hueDeg);
      if (nextPoints.length > MAX_COLOR_CURVE_POINTS_PER_CHANNEL) {
        setFeedback({
          kind: "error",
          text: `1系統あたり最大 ${MAX_COLOR_CURVE_POINTS_PER_CHANNEL} 点までのためアンカーを追加できません。不要な点を削除してください。`,
        });
        return;
      }
      const centerIdx = findNearestPointIndex(nextPoints, hueDegToUnit(hueDeg), true);
      const ok = commitSpec(
        {
          ...specRef.current,
          enabled: true,
          presetId: null,
          [targetKind]: nextPoints,
        },
        { overrideSelectedIdx: centerIdx >= 0 ? centerIdx : null },
      );
      if (ok) clearPointDraftsAndErrors();
    });
  };

  const handleCopy = () => {
    runLocked("copySpec", scopeKeyForLock, () => {
      if (disabled) return;
      colorCurvesPresetActions.copySpec(specRef.current);
      setFeedback({ kind: "ok", text: "現在の4系統カーブ設定をコピーしました。" });
    });
  };

  const handlePaste = () => {
    runLocked("pasteSpec", scopeKeyForLock, () => {
      if (disabled) return;
      const pasted = colorCurvesPresetActions.pasteSpec();
      if (!pasted) {
        setFeedback({ kind: "error", text: "コピー済みのカーブ設定がありません。" });
        return;
      }
      const ok = commitSpec(
        {
          ...pasted,
          presetId: matchColorCurvesPresetId(pasted),
        },
        {
          overrideSelectedIdx: null,
          successFeedback: "コピー済みの4系統カーブ設定を貼り付けました。",
        },
      );
      if (ok) clearPointDraftsAndErrors();
    });
  };

  const handleSaveSlotA = () => {
    runLocked("saveSlotA", scopeKeyForLock, () => {
      if (disabled) return;
      setSlotA(cloneColorCurvesSpec(specRef.current));
      setActiveSlot("A");
      setFeedback({ kind: "ok", text: "現在のカーブを案Aに控えました。" });
    });
  };

  const handleSaveSlotB = () => {
    runLocked("saveSlotB", scopeKeyForLock, () => {
      if (disabled) return;
      setSlotB(cloneColorCurvesSpec(specRef.current));
      setActiveSlot("B");
      setFeedback({ kind: "ok", text: "現在のカーブを案Bに控えました。" });
    });
  };

  const handleToggleAB = () => {
    runLocked("toggleAB", scopeKeyForLock, () => {
      const currentA = latestSlotARef.current;
      if (disabled || !currentA) return;
      if (!latestSlotBRef.current) {
        const ok = commitSpec(currentA, {
          overrideSlotB: cloneColorCurvesSpec(specRef.current),
          overrideActiveSlot: "A",
          overrideSelectedIdx: null,
          successFeedback: "案Aへ切り替えました（調整後を案Bに控え済み）。",
        });
        if (ok) clearPointDraftsAndErrors();
        return;
      }
      if (latestActiveSlotRef.current === "A") {
        const ok = commitSpec(latestSlotBRef.current, {
          overrideActiveSlot: "B",
          overrideSelectedIdx: null,
          successFeedback: "案Bへ切り替えました。",
        });
        if (ok) clearPointDraftsAndErrors();
      } else {
        const ok = commitSpec(currentA, {
          overrideActiveSlot: "A",
          overrideSelectedIdx: null,
          successFeedback: "案Aへ切り替えました。",
        });
        if (ok) clearPointDraftsAndErrors();
      }
    });
  };

  const handleSaveCustomPreset = () => {
    runLocked("savePreset", scopeKeyForLock, () => {
      if (disabled) return;
      const curName = latestNameDraftRef.current;
      const curNote = latestNoteDraftRef.current;
      const nErr = validateTextField(curName, "ルック名", COLOR_CURVES_PRESET_NAME_MAX, true);
      const ntErr = validateTextField(curNote, "用途メモ", COLOR_CURVES_PRESET_NOTE_MAX, false);
      setNameError(nErr);
      setNoteError(ntErr);
      if (nErr || ntErr) {
        setFeedback({ kind: "error", text: nErr ?? ntErr ?? "入力内容を確認してください。" });
        return;
      }
      const res = colorCurvesPresetActions.savePreset({
        name: curName,
        note: curNote,
        spec: specRef.current,
        favorite: favDraft,
      });
      if (!res.ok || !res.preset) {
        setFeedback({ kind: "error", text: res.error ?? "ルックを保存できませんでした。" });
        return;
      }
      const snapAfter = getColorCurvesPresetStoreSnapshot();
      const persistErr = verifyCurvesPersistedState(snapAfter.presets, snapAfter.favoriteIds);
      if (persistErr) {
        colorCurvesPresetActions.reloadFromStorage();
        setFeedback({ kind: "error", text: persistErr });
        return;
      }
      latestNameDraftRef.current = "";
      latestNoteDraftRef.current = "";
      setNameDraft("");
      setNoteDraft("");
      setNameError(null);
      setNoteError(null);
      setFavDraft(false);
      setFeedback({ kind: "ok", text: `「${res.preset.name}」を保存しました。` });
    });
  };

  const handleApplyCustomPreset = (preset: ColorCurvesCustomPreset) => {
    runLocked("applyCustomPreset", preset.id, () => {
      if (disabled) return;
      const cloned = cloneColorCurvesSpec(preset.spec);
      const ok = commitSpec(
        {
          ...cloned,
          presetId: matchColorCurvesPresetId(cloned),
        },
        {
          overrideSelectedIdx: null,
          successFeedback: `「${preset.name}」を適用しました。`,
        },
      );
      if (ok) clearPointDraftsAndErrors();
    });
  };

  const handleToggleFavorite = (preset: ColorCurvesCustomPreset) => {
    runLocked("toggleFavorite", preset.id, () => {
      if (disabled) return;
      colorCurvesPresetActions.toggleFavorite(preset.id);
      const snapAfter = getColorCurvesPresetStoreSnapshot();
      const persistErr = verifyCurvesPersistedState(snapAfter.presets, snapAfter.favoriteIds);
      if (persistErr) {
        colorCurvesPresetActions.reloadFromStorage();
        setFeedback({ kind: "error", text: persistErr });
      }
    });
  };

  const handleDeletePreset = (preset: ColorCurvesCustomPreset) => {
    runLocked("deletePreset", preset.id, () => {
      if (disabled) return;
      if (colorCurvesPresetActions.deletePreset(preset.id)) {
        const snapAfter = getColorCurvesPresetStoreSnapshot();
        const persistErr = verifyCurvesPersistedState(snapAfter.presets, snapAfter.favoriteIds);
        if (persistErr) {
          colorCurvesPresetActions.reloadFromStorage();
          setFeedback({ kind: "error", text: persistErr });
          return;
        }
        setFeedback({
          kind: "ok",
          text: `「${preset.name}」を削除しました。`,
        });
      }
    });
  };

  const handleExportJson = () => {
    runLocked("exportJson", scopeKeyForLock, () => {
      if (disabled) return;
      const res = colorCurvesPresetActions.exportToJson();
      if (!res.ok) {
        latestExportJsonRef.current = "";
        setExportJsonText("");
        setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
        return;
      }
      const bytes = utf8ByteLength(res.json);
      if (bytes > JSON_MAX_UTF8_BYTES) {
        latestExportJsonRef.current = "";
        setExportJsonText("");
        setExchangeFeedback({
          kind: "error",
          text: `書き出しデータ（${bytes.toLocaleString()} バイト）が取り込み上限（1 MiB）を超えています。`,
        });
        return;
      }
      const hazard = hasRawJsonKeyHazard(res.json);
      if (hazard) {
        latestExportJsonRef.current = "";
        setExportJsonText("");
        setExchangeFeedback({ kind: "error", text: hazard });
        return;
      }
      latestExportJsonRef.current = res.json;
      setExportJsonText(res.json);
      setExchangeFeedback({
        kind: "ok",
        text: `自作ルック ${res.count}件の共有データを書き出しました。`,
      });
    });
  };

  const handleCopyExportJson = () => {
    void runLockedAsync("copyExportJson", scopeKeyForLock, async () => {
      if (disabled) return;
      const text = latestExportJsonRef.current;
      if (!text.trim()) {
        setExchangeFeedback({
          kind: "error",
          text: "複製する共有データがありません。先に「書き出し」を行ってください。",
        });
        return;
      }
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        setExchangeFeedback({
          kind: "error",
          text: "お使いの環境はクリップボード複製に対応していません。下の欄から選択してコピーしてください。",
        });
        return;
      }
      const startScopeKey = clipScopeKeyRef.current;
      const startEpoch = scopeEpochRef.current;
      try {
        await clipboard.writeText(text);
        if (
          !mountedRef.current ||
          clipScopeKeyRef.current !== startScopeKey ||
          scopeEpochRef.current !== startEpoch
        ) {
          return;
        }
        setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへ複製しました。" });
      } catch {
        if (
          !mountedRef.current ||
          clipScopeKeyRef.current !== startScopeKey ||
          scopeEpochRef.current !== startEpoch
        ) {
          return;
        }
        setExchangeFeedback({
          kind: "error",
          text: "クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。",
        });
      }
    });
  };

  const handleDownloadExportJson = () => {
    runLocked("downloadExportJson", scopeKeyForLock, () => {
      if (disabled) {
        setExchangeFeedback({
          kind: "error",
          text: "クリップ未選択のためファイル保存できません。",
        });
        return;
      }
      const text = latestExportJsonRef.current;
      if (!text.trim()) {
        setExchangeFeedback({
          kind: "error",
          text: "保存する共有データがありません。先に「書き出し」を行ってください。",
        });
        return;
      }
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setExchangeFeedback({
          kind: "error",
          text: "お使いの環境はファイル保存に対応していません。",
        });
        return;
      }
      let objectUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      let started = false;
      try {
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        objectUrl = URL.createObjectURL(blob);
        pendingObjectUrlsRef.current.add(objectUrl);
        anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = "color-curves-presets.json";
        anchor.rel = "noopener";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        started = true;
        const urlToRevoke = objectUrl;
        const timer = setTimeout(() => {
          pendingTimersRef.current.delete(timer);
          revokeObjectUrlNow(urlToRevoke);
        }, 1000);
        pendingTimersRef.current.add(timer);
        setExchangeFeedback({ kind: "ok", text: "共有データのダウンロードを開始しました。" });
      } catch {
        if (objectUrl && !started) {
          revokeObjectUrlNow(objectUrl);
        }
        setExchangeFeedback({ kind: "error", text: "ファイル保存の開始に失敗しました。" });
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore remove errors
          }
        }
      }
    });
  };

  const handleImportJson = () => {
    runLocked("importJson", scopeKeyForLock, () => {
      if (disabled) return;
      const gate = validateCurvesPackJsonStrict(latestImportJsonRef.current);
      if (!gate.ok) {
        const err = gate.error ?? "共有データの検証に失敗しました。";
        setImportJsonError(err);
        setExchangeFeedback({ kind: "error", text: err });
        return;
      }
      const res = colorCurvesPresetActions.importFromJson(
        latestImportJsonRef.current,
        importPolicy,
      );
      if (!res.ok || (res.added + res.overwritten + res.skipped === 0 && res.invalid > 0)) {
        const err =
          res.error ??
          (res.added + res.overwritten + res.skipped === 0 && res.invalid > 0
            ? `検証の結果、取り込める有効なルックが 0 件でした（除外 ${res.invalid}件）。`
            : res.summary);
        setImportJsonError(err);
        setExchangeFeedback({ kind: "error", text: err });
        return;
      }
      const snapAfter = getColorCurvesPresetStoreSnapshot();
      const persistErr = verifyCurvesPersistedState(snapAfter.presets, snapAfter.favoriteIds);
      if (persistErr) {
        colorCurvesPresetActions.reloadFromStorage();
        setImportJsonError(persistErr);
        setExchangeFeedback({ kind: "error", text: persistErr });
        return;
      }
      const warnings: string[] = [];
      if (res.skipped > 0) warnings.push(`スキップ ${res.skipped}件`);
      if (res.clamped > 0) warnings.push(`範囲補正 ${res.clamped}件`);
      if (res.invalid > 0) warnings.push(`除外 ${res.invalid}件`);
      const suffix = warnings.length > 0 ? `（警告: ${warnings.join(" / ")}）` : "";
      setImportJsonError(null);
      setExchangeFeedback({ kind: "ok", text: `${res.summary}${suffix}` });
    });
  };

  const commitPointAxis = (axis: "x" | "y", rawDraft: string): boolean => {
    const draftScopeRef = axis === "x" ? pointXDraftScopeRef : pointYDraftScopeRef;
    if (draftScopeRef.current !== clipScopeKeyRef.current) {
      return false;
    }
    const idx = latestSelectedIdxRef.current;
    const kind = latestActiveKindRef.current;
    const points = specRef.current[kind];
    if (disabled || idx === null || idx < 0 || idx >= points.length) return false;

    const setErr = axis === "x" ? setPointXError : setPointYError;
    const setDraft = axis === "x" ? setPointXDraft : setPointYDraft;

    if (containsControlOrInvisibleChar(rawDraft)) {
      setErr("制御文字・不可視文字は入力できません。");
      return false;
    }
    const normalized = normalizeNumericDraftText(rawDraft);
    if (!normalized || !STRICT_NUMBER_RE.test(normalized)) {
      setErr("有効な数値を入力してください。");
      return false;
    }
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed)) {
      setErr("有限な数値を入力してください。");
      return false;
    }

    const currentPt = points[idx];
    const isPeriodic = isPeriodicHueCurve(kind);
    let nextX = currentPt.x;
    let nextY = currentPt.y;

    if (axis === "x") {
      if (isPeriodic) {
        if (parsed < 0 || parsed >= 360) {
          setErr("色相位置は 0 以上 360 未満の度で入力してください。");
          return false;
        }
        nextX = roundTo(hueDegToUnit(parsed), 4);
        if (nextX >= 1) {
          setErr("色相位置が 360° に丸められるため、359.95° 未満で入力してください。");
          return false;
        }
      } else {
        if (parsed < 0 || parsed > 100) {
          setErr("輝度位置は 0〜100% の範囲で入力してください。");
          return false;
        }
        nextX = roundTo(parsed / 100, 4);
      }
      for (let i = 0; i < points.length; i += 1) {
        if (i === idx) continue;
        const rawDist = Math.abs(points[i].x - nextX);
        const dist = isPeriodic ? Math.min(rawDist, 1 - rawDist) : rawDist;
        if (dist < MIN_POINT_SEPARATION) {
          setErr("他の制御点と位置が近すぎます（重複不可）。");
          return false;
        }
      }
    } else {
      if (parsed < -100 || parsed > 100) {
        setErr("カーブ値は -100〜100% の範囲で入力してください。");
        return false;
      }
      nextY = roundTo(parsed / 100, 3);
    }

    setErr(null);
    const nextPt: ColorCurvePoint = { x: nextX, y: nextY };
    // Avoid upsertColorCurvePoint's internal 0.004 merge epsilon silently dropping nearby points
    const nextPoints = points.map((p, i) => (i === idx ? nextPt : p)).sort((a, b) => a.x - b.x);
    const nextIdx = nextPoints.findIndex(
      (p) => Math.abs(p.x - nextX) < 1e-9 && Math.abs(p.y - nextY) < 1e-9,
    );
    const ok = commitSpec(
      {
        ...specRef.current,
        enabled: true,
        presetId: null,
        [kind]: nextPoints,
      },
      { overrideSelectedIdx: nextIdx >= 0 ? nextIdx : null },
    );
    if (!ok) return false;
    if (axis === "x") latestPointXDraftRef.current = null;
    else latestPointYDraftRef.current = null;
    setDraft(null);
    return true;
  };

  const handlePointAxisBlur = (axis: "x" | "y") => {
    const field: FocusedFieldId = axis === "x" ? "ptX" : "ptY";
    if (focusedFieldRef.current === field) {
      focusedFieldRef.current = null;
      setFocusedField(null);
    }
    if (revertingRef.current) return;
    const draft = axis === "x" ? latestPointXDraftRef.current : latestPointYDraftRef.current;
    if (draft === null) return;
    const draftScopeRef = axis === "x" ? pointXDraftScopeRef : pointYDraftScopeRef;
    if (draftScopeRef.current !== clipScopeKeyRef.current) {
      if (axis === "x") {
        latestPointXDraftRef.current = null;
        setPointXDraft(null);
        setPointXError(null);
      } else {
        latestPointYDraftRef.current = null;
        setPointYDraft(null);
        setPointYError(null);
      }
      return;
    }
    const ok = commitPointAxis(axis, draft);
    if (!ok) {
      if (axis === "x") {
        latestPointXDraftRef.current = null;
        setPointXDraft(null);
        setPointXError(null);
      } else {
        latestPointYDraftRef.current = null;
        setPointYDraft(null);
        setPointYError(null);
      }
    }
  };

  const handlePointAxisKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>, axis: "x" | "y") => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const idx = latestSelectedIdxRef.current;
      const pt = idx !== null ? specRef.current[latestActiveKindRef.current][idx] : null;
      const fallback = pt
        ? axis === "x"
          ? formatPointXDisplay(latestActiveKindRef.current, pt.x)
          : formatPointYDisplay(pt.y)
        : "";
      const draft =
        (axis === "x" ? latestPointXDraftRef.current : latestPointYDraftRef.current) ?? fallback;
      commitPointAxis(axis, draft);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      revertFocusedField(axis === "x" ? "ptX" : "ptY");
    }
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (disabled || event.button !== 0 || dragStateRef.current) return;
    const svg = svgRef.current;
    if (!svg) return;
    const startSpec = specRef.current;
    if (startSpec[activeKind].length >= MAX_COLOR_CURVE_POINTS_PER_CHANNEL) {
      setFeedback({
        kind: "error",
        text: `1系統あたり最大 ${MAX_COLOR_CURVE_POINTS_PER_CHANNEL} 点までです。不要な点を削除してから追加してください。`,
      });
      return;
    }
    const pt = clientToPlotPoint(svg, event.clientX, event.clientY, periodic);
    const nextPoints = upsertColorCurvePoint(activeKind, startSpec[activeKind], pt);
    const insertedIdx = findNearestPointIndex(nextPoints, pt.x, periodic);
    const nextSpec: ColorCurvesSpec = {
      ...startSpec,
      enabled: true,
      presetId: null,
      [activeKind]: nextPoints,
    };
    dragStateRef.current = {
      clipScopeKey: clipScopeKeyRef.current,
      pointerId: event.pointerId,
      kind: activeKind,
      index: insertedIdx,
      startSpec,
      latestSpec: nextSpec,
    };
    trySetPointerCapture(svg, event.pointerId);
    abortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelActiveDragRef.current(),
    });
    setSelectedPointIndex(insertedIdx);
    clearPointDraftsAndErrors();
    setDraftSpec(nextSpec);
  };

  const handlePointPointerDown = (event: React.PointerEvent<SVGCircleElement>, index: number) => {
    if (disabled || event.button !== 0 || dragStateRef.current) return;
    event.stopPropagation();
    const startSpec = specRef.current;
    dragStateRef.current = {
      clipScopeKey: clipScopeKeyRef.current,
      pointerId: event.pointerId,
      kind: activeKind,
      index,
      startSpec,
      latestSpec: startSpec,
    };
    trySetPointerCapture(svgRef.current, event.pointerId);
    abortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelActiveDragRef.current(),
    });
    setSelectedPointIndex(index);
    clearPointDraftsAndErrors();
    setDraftSpec(startSpec);
  };

  const removePointAtIndex = (index: number) => {
    if (disabled) return;
    cancelActiveDrag();
    const nextPoints = removeColorCurvePoint(activeKind, specRef.current[activeKind], index);
    const ok = commitSpec(
      {
        ...specRef.current,
        presetId: null,
        [activeKind]: nextPoints,
      },
      { overrideSelectedIdx: null },
    );
    if (ok) clearPointDraftsAndErrors();
  };

  const handlePointDoubleClick = (event: React.MouseEvent<SVGCircleElement>, index: number) => {
    if (disabled) return;
    event.stopPropagation();
    removePointAtIndex(index);
  };

  const handlePointKeyDown = (event: ReactKeyboardEvent<SVGCircleElement>, index: number) => {
    if (disabled || isImeComposingKeyEvent(event)) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      runLocked("deletePoint", `${activeKind}:${index}`, () => {
        removePointAtIndex(index);
      });
    }
  };

  const filteredPresets = useMemo(
    () =>
      filterAndSortColorCurvesPresets(
        presetStore.presets,
        presetStore.favoriteIds,
        appliedSearchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, appliedSearchQuery, favoritesOnly],
  );
  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);
  const hasClipboard = presetStore.clipboard !== null;
  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    return diffColorCurveChannels(slotA, slotB ?? spec).length;
  }, [slotA, slotB, spec]);

  const ids = {
    hueGradient: `color-curves-hue-grad-${uid}`,
    lumGradient: `color-curves-lum-grad-${uid}`,
    importPolicy: `color-curves-import-policy-${uid}`,
    ptXErr: `cc-ptx-err-${uid}`,
    ptYErr: `cc-pty-err-${uid}`,
    nameErr: `cc-name-err-${uid}`,
    noteErr: `cc-note-err-${uid}`,
    searchErr: `cc-search-err-${uid}`,
    importErr: `cc-import-err-${uid}`,
  };

  return (
    <div
      data-testid="color-curves-panel"
      className="min-w-0 space-y-2 text-[10px] text-[var(--text-primary)]"
    >
      {/* Top Bar: Enable Toggle + Reset Active Curve / Reset All */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label
          className={`flex shrink-0 items-center gap-1 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="color-curves-enabled-toggle"
            checked={effectiveSpec.enabled}
            disabled={disabled}
            onChange={(e) => handleToggleEnabled(e.target.checked)}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              if (e.repeat && (e.key === " " || e.key === "Enter")) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            className={`h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
          />
          <span className="text-[10px] font-medium text-[var(--text-primary)]">
            {effectiveSpec.enabled ? "有効" : "無効"}
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="color-curves-undo-btn"
            aria-label="トーンカーブ操作を元に戻す"
            disabled={disabled || !effectiveCanUndo}
            onClick={handleUndoClick}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            title="カーブ操作を元に戻す"
            className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Undo2 className="h-2.5 w-2.5" />
          </button>
          <button
            type="button"
            data-testid="color-curves-redo-btn"
            aria-label="トーンカーブ操作をやり直す"
            disabled={disabled || !effectiveCanRedo}
            onClick={handleRedoClick}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            title="カーブ操作をやり直す"
            className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Redo2 className="h-2.5 w-2.5" />
          </button>
          <button
            type="button"
            data-testid="color-curves-reset-curve-btn"
            disabled={disabled || (activeCurveFlat && activePoints.length === 0)}
            onClick={handleResetActiveCurve}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            title={`「${activeChannel.label}」カーブをフラットに戻す`}
            className={`min-h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            このカーブを戻す
          </button>
          <button
            type="button"
            data-testid="color-curves-reset-all-btn"
            disabled={disabled || isDefault}
            onClick={handleResetAllClick}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            title="4つの色相・彩度・輝度カーブをすべて初期状態に戻す"
            className={`flex min-h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>すべて戻す</span>
          </button>
        </div>
      </div>

      {/* Quick Ops Bar: Copy / Paste / A-B Compare */}
      <div
        data-testid="color-curves-quick-ops-bar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
      >
        <button
          type="button"
          disabled={disabled}
          data-testid="color-curves-copy-btn"
          onClick={handleCopy}
          onKeyDown={(e) => {
            guardButtonRepeat(e);
          }}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span>コピー</span>
        </button>
        <button
          type="button"
          disabled={disabled || !hasClipboard}
          data-testid="color-curves-paste-btn"
          onClick={handlePaste}
          onKeyDown={(e) => {
            guardButtonRepeat(e);
          }}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
            hasClipboard && !disabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
          }`}
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span>貼付</span>
        </button>
        <div className="flex w-full flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-save-a-btn"
            aria-pressed={activeSlot === "A"}
            onClick={handleSaveSlotA}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案A保存{slotA ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-save-b-btn"
            aria-pressed={activeSlot === "B"}
            onClick={handleSaveSlotB}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案B保存{slotB ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="color-curves-ab-toggle"
            aria-pressed={activeSlot === "B"}
            onClick={handleToggleAB}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`min-w-0 flex-1 rounded-[2px] border px-1.5 py-0.5 text-center text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              slotA && !disabled
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {slotA
              ? activeSlot === "A"
                ? "案A中"
                : activeSlot === "B"
                  ? "案B中"
                  : "A/B切替"
              : "A/B（未保存）"}
          </button>
          {abDiffCount !== null && (
            <span
              data-testid="color-curves-ab-diff-badge"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}系統`}
            </span>
          )}
        </div>
      </div>

      {nodeBypassed && effectiveSpec.enabled && (
        <div
          data-testid="color-curves-node-bypass-notice"
          className="break-words rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          カラーノード「特定色キー」がバイパス中のため出力が停止しています
        </div>
      )}

      {/* 4 DaVinci Curve Mode Tabs */}
      <div
        role="tablist"
        aria-label="色相・彩度・輝度カーブ種別"
        data-testid="color-curves-mode-tabs"
        className="grid grid-cols-2 gap-1"
      >
        {COLOR_CURVE_CHANNELS.map((channel) => {
          const isSelected = activeKind === channel.kind;
          const isModified = !isCurveFlat(effectiveSpec[channel.kind]);
          return (
            <button
              key={channel.kind}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`color-curves-tab-${channel.kind}`}
              disabled={disabled}
              onClick={() => {
                setActiveKind(channel.kind);
                setSelectedPointIndex(null);
                clearPointDraftsAndErrors();
              }}
              onKeyDown={(e) => {
                guardButtonRepeat(e);
              }}
              title={channel.description}
              className={`flex min-h-[22px] min-w-0 items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                isSelected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="break-words">{channel.label}</span>
              {isModified && (
                <span
                  aria-hidden="true"
                  data-testid={`color-curves-tab-dot-${channel.kind}`}
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: channel.accentColor }}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Interactive SVG Spline Editor */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          data-testid="color-curves-svg"
          data-curve-kind={activeKind}
          role="application"
          aria-label={`${activeChannel.label} インタラクティブカーブ`}
          onPointerDown={handleCanvasPointerDown}
          onPointerCancel={(event) => {
            const drag = dragStateRef.current;
            if (!drag || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
            cancelActiveDrag();
          }}
          onLostPointerCapture={(event) => {
            const drag = dragStateRef.current;
            if (!drag || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
            cancelActiveDrag();
          }}
          className={`block h-auto w-full select-none touch-none ${
            disabled ? "cursor-not-allowed" : "cursor-crosshair"
          }`}
        >
          <defs>
            <linearGradient id={ids.hueGradient} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#ff2d2d" />
              <stop offset="16.67%" stopColor="#f5e027" />
              <stop offset="33.33%" stopColor="#22d352" />
              <stop offset="50%" stopColor="#14d4e0" />
              <stop offset="66.67%" stopColor="#3b82f6" />
              <stop offset="83.33%" stopColor="#d946ef" />
              <stop offset="100%" stopColor="#ff2d2d" />
            </linearGradient>
            <linearGradient id={ids.lumGradient} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#0b0c10" />
              <stop offset="50%" stopColor="#7f8594" />
              <stop offset="100%" stopColor="#f4f6fa" />
            </linearGradient>
          </defs>

          {/* Plot Background */}
          <rect
            x={PLOT_LEFT}
            y={PLOT_TOP}
            width={PLOT_WIDTH}
            height={PLOT_HEIGHT}
            rx={2}
            fill="var(--bg-surface)"
            stroke="var(--border-default)"
            strokeWidth={1}
          />

          {/* Vertical Grid Guides */}
          {(periodic ? [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6] : [0.25, 0.5, 0.75]).map((gx) => {
            const xPos = pointToSvgX(gx);
            return (
              <line
                key={gx}
                x1={xPos}
                y1={PLOT_TOP}
                x2={xPos}
                y2={PLOT_BOTTOM}
                stroke="var(--border-subtle)"
                strokeWidth={0.8}
              />
            );
          })}

          {/* Horizontal Grid Guides (+50%, 0%, -50%) */}
          <line
            x1={PLOT_LEFT}
            y1={pointToSvgY(0.5)}
            x2={PLOT_RIGHT}
            y2={pointToSvgY(0.5)}
            stroke="var(--border-subtle)"
            strokeWidth={0.75}
            strokeDasharray="2 2"
          />
          <line
            x1={PLOT_LEFT}
            y1={PLOT_MID_Y}
            x2={PLOT_RIGHT}
            y2={PLOT_MID_Y}
            stroke="var(--border-default)"
            strokeWidth={1}
            strokeDasharray="3 2"
          />
          <line
            x1={PLOT_LEFT}
            y1={pointToSvgY(-0.5)}
            x2={PLOT_RIGHT}
            y2={pointToSvgY(-0.5)}
            stroke="var(--border-subtle)"
            strokeWidth={0.75}
            strokeDasharray="2 2"
          />

          {/* Shaded Deviation Area */}
          {!activeCurveFlat && (
            <path d={areaPathD} fill={activeChannel.accentColor} fillOpacity={0.18} />
          )}

          {/* Smooth Spline Curve */}
          <path
            d={curvePathD}
            data-testid="color-curves-path"
            fill="none"
            stroke={activeCurveFlat ? "var(--text-muted)" : activeChannel.accentColor}
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Hue Spectrum or Luminance Reference Gradient Bar */}
          <rect
            x={PLOT_LEFT}
            y={BAR_TOP}
            width={PLOT_WIDTH}
            height={BAR_HEIGHT}
            rx={1.5}
            fill={periodic ? `url(#${ids.hueGradient})` : `url(#${ids.lumGradient})`}
            stroke="var(--border-default)"
            strokeWidth={0.75}
          />

          {/* Interactive Draggable Control Points */}
          {(() => {
            const uniquePtKey = makeUniqueKeyCounter();
            return activePoints.map((pt, idx) => {
              const cx = pointToSvgX(periodic ? wrapHueUnit(pt.x) : pt.x);
              const cy = pointToSvgY(pt.y);
              const isSelected = selectedPointIndex === idx;
              return (
                <g key={uniquePtKey(`pt-${pt.x.toFixed(4)}-${pt.y.toFixed(3)}`)}>
                  {isSelected && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={7.5}
                      fill="none"
                      stroke="var(--accent-focus)"
                      strokeWidth={1.2}
                      strokeOpacity={0.9}
                      pointerEvents="none"
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={4.6}
                    role="slider"
                    tabIndex={disabled ? -1 : 0}
                    aria-label={formatCurveReadout(activeKind, pt)}
                    aria-valuemin={-100}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(pt.y * 100)}
                    data-testid={`color-curve-point-${idx}`}
                    data-point-x={pt.x.toFixed(4)}
                    data-point-y={pt.y.toFixed(3)}
                    fill={formatHuePointSwatch(activeKind, pt.x)}
                    stroke={isSelected ? "var(--text-primary)" : "var(--border-default)"}
                    strokeWidth={isSelected ? 1.8 : 1.3}
                    onPointerDown={(e) => handlePointPointerDown(e, idx)}
                    onDoubleClick={(e) => handlePointDoubleClick(e, idx)}
                    onKeyDown={(e) => handlePointKeyDown(e, idx)}
                    className={
                      disabled ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing"
                    }
                  />
                </g>
              );
            });
          })()}
        </svg>

        <div
          data-testid="color-curves-readout"
          className="min-w-0 break-words px-1 text-center font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          {formatCurveReadout(activeKind, selectedPoint)}
        </div>

        {/* Precision Numeric Inputs for Selected Point */}
        {selectedPoint && selectedPointIndex !== null && (
          <div
            data-testid="color-curves-point-precision"
            className="space-y-1 border-t border-[var(--border-subtle)] px-1 pt-1"
          >
            <div className="grid grid-cols-2 gap-1">
              <label className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] text-[var(--text-muted)]">
                  {periodic ? "位置 (度 0〜360未満)" : "輝度位置 (%)"}
                </span>
                <input
                  ref={ptXInputRef}
                  type="text"
                  inputMode="decimal"
                  disabled={disabled}
                  data-testid="color-curves-point-x-input"
                  value={pointXDraft ?? formatPointXDisplay(activeKind, selectedPoint.x)}
                  aria-label={periodic ? "選択点の色相位置（度）" : "選択点の輝度位置（%）"}
                  aria-invalid={pointXError ? "true" : undefined}
                  aria-describedby={pointXError ? ids.ptXErr : undefined}
                  onFocus={() => {
                    pointXDraftScopeRef.current = clipScopeKeyRef.current;
                    focusedFieldRef.current = "ptX";
                    setFocusedField("ptX");
                  }}
                  onChange={(e) => {
                    const nextVal = e.currentTarget.value;
                    pointXDraftScopeRef.current = clipScopeKeyRef.current;
                    latestPointXDraftRef.current = nextVal;
                    setPointXDraft(nextVal);
                    if (pointXError) setPointXError(null);
                  }}
                  onBlur={() => handlePointAxisBlur("x")}
                  onKeyDown={(e) => handlePointAxisKeyDown(e, "x")}
                  className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-1 font-timecode text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] [appearance:textfield] ${
                    pointXError
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${DISABLED_CONTROL_CLS}`}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] text-[var(--text-muted)]">値 (-100〜100%)</span>
                <input
                  ref={ptYInputRef}
                  type="text"
                  inputMode="decimal"
                  disabled={disabled}
                  data-testid="color-curves-point-y-input"
                  value={pointYDraft ?? formatPointYDisplay(selectedPoint.y)}
                  aria-label="選択点のカーブ値（%）"
                  aria-invalid={pointYError ? "true" : undefined}
                  aria-describedby={pointYError ? ids.ptYErr : undefined}
                  onFocus={() => {
                    pointYDraftScopeRef.current = clipScopeKeyRef.current;
                    focusedFieldRef.current = "ptY";
                    setFocusedField("ptY");
                  }}
                  onChange={(e) => {
                    const nextVal = e.currentTarget.value;
                    pointYDraftScopeRef.current = clipScopeKeyRef.current;
                    latestPointYDraftRef.current = nextVal;
                    setPointYDraft(nextVal);
                    if (pointYError) setPointYError(null);
                  }}
                  onBlur={() => handlePointAxisBlur("y")}
                  onKeyDown={(e) => handlePointAxisKeyDown(e, "y")}
                  className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-1 font-timecode text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)] [appearance:textfield] ${
                    pointYError
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)]"
                  } ${DISABLED_CONTROL_CLS}`}
                />
              </label>
            </div>
            {pointXError && (
              <p
                id={ids.ptXErr}
                role="alert"
                className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
              >
                {pointXError}
              </p>
            )}
            {pointYError && (
              <p
                id={ids.ptYErr}
                role="alert"
                className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
              >
                {pointYError}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 6 DaVinci Quick Color Anchor Dots */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
          <span className="min-w-0 break-words">クイック色相アンカー（3点固定）</span>
          <span className="font-mono text-[10px]">±25°</span>
        </div>
        <div data-testid="color-curves-quick-anchors" className="grid grid-cols-3 gap-1">
          {(() => {
            const uniqueAnchorKey = makeUniqueKeyCounter();
            return COLOR_CURVE_QUICK_ANCHORS.map((anchor) => (
              <button
                key={uniqueAnchorKey(anchor.id)}
                type="button"
                data-testid={`color-curves-anchor-${anchor.id}`}
                disabled={disabled}
                onClick={() => handleQuickHueAnchorClick(anchor.hueDeg)}
                onKeyDown={(e) => {
                  guardButtonRepeat(e);
                }}
                title={`${anchor.label} (${anchor.hueDeg}°) の前後 ±25° を固定する3点アンカーを追加`}
                className={`flex min-h-[22px] min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-default)]"
                  style={{ backgroundColor: anchor.swatchColor }}
                />
                <span className="break-words">{anchor.label}</span>
              </button>
            ));
          })()}
        </div>
      </div>

      {/* 5 Curated Cinema Presets */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="break-words">シネマカーブプリセット</span>
        </div>
        <div data-testid="color-curves-presets" className="grid grid-cols-2 gap-1">
          {(() => {
            const uniquePresetKey = makeUniqueKeyCounter();
            return COLOR_CURVES_PRESETS.map((preset, idx) => {
              const active = matchedPresetId === preset.id;
              const spanFull =
                idx === COLOR_CURVES_PRESETS.length - 1 && COLOR_CURVES_PRESETS.length % 2 === 1;
              return (
                <button
                  key={uniquePresetKey(preset.id)}
                  type="button"
                  data-testid={`color-curves-preset-${preset.id}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => handlePresetClick(preset.id)}
                  onKeyDown={(e) => {
                    guardButtonRepeat(e);
                  }}
                  title={preset.description}
                  className={`flex min-h-[28px] min-w-0 flex-col items-stretch justify-center gap-1 rounded-[2px] border px-1.5 py-1 text-left transition-colors ${DISABLED_CONTROL_CLS} ${
                    spanFull ? "col-span-2" : ""
                  } ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="block h-[3px] w-full rounded-[1px]"
                    style={{
                      background: `linear-gradient(to right, ${preset.swatchColors[0]} 0%, ${preset.swatchColors[1]} 52%, ${preset.swatchColors[2]} 100%)`,
                    }}
                  />
                  <span className="block break-words text-center text-[10px] font-medium leading-tight">
                    {preset.label}
                  </span>
                </button>
              );
            });
          })()}
        </div>
      </div>

      {/* Custom 4-Curve Looks & JSON Share */}
      <div
        data-testid="color-curves-custom-presets-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
            <FolderCog className="h-3 w-3 shrink-0" />
            <span className="break-words">自作ルック（{presetStore.presets.length}）</span>
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            共有・入出力
          </button>
        </div>

        <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <input
              ref={nameInputRef}
              type="text"
              disabled={disabled}
              value={nameDraft}
              data-testid="color-curves-preset-name-input"
              placeholder="ルック名（例: 夕景ティール強調）"
              aria-label="自作ルックの名前"
              aria-invalid={nameError ? "true" : undefined}
              aria-describedby={nameError ? ids.nameErr : undefined}
              onFocus={() => {
                focusedFieldRef.current = "name";
                setFocusedField("name");
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "name") {
                  focusedFieldRef.current = null;
                  setFocusedField(null);
                }
              }}
              onChange={(e) => {
                const value = e.currentTarget.value;
                latestNameDraftRef.current = value;
                setNameDraft(value);
                setNameError(
                  validateTextField(value, "ルック名", COLOR_CURVES_PRESET_NAME_MAX, false),
                );
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Delete" || e.key === "Backspace") {
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.repeat) return;
                  handleSaveCustomPreset();
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.repeat) return;
                  revertFocusedField("name");
                }
              }}
              className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                nameError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
              } ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="color-curves-preset-draft-fav-toggle"
              aria-pressed={favDraft}
              aria-label="保存時にお気に入り固定"
              onClick={() => setFavDraft((prev) => !prev)}
              onKeyDown={(e) => {
                guardButtonRepeat(e);
              }}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                favDraft
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" />
            </button>
          </div>
          {nameError && (
            <p
              id={ids.nameErr}
              role="alert"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {nameError}
            </p>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <input
              ref={noteInputRef}
              type="text"
              disabled={disabled}
              value={noteDraft}
              data-testid="color-curves-preset-note-input"
              placeholder="用途メモ（番組本編・夕景カットなど）"
              aria-label="用途メモ"
              aria-invalid={noteError ? "true" : undefined}
              aria-describedby={noteError ? ids.noteErr : undefined}
              onFocus={() => {
                focusedFieldRef.current = "note";
                setFocusedField("note");
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "note") {
                  focusedFieldRef.current = null;
                  setFocusedField(null);
                }
              }}
              onChange={(e) => {
                const value = e.currentTarget.value;
                latestNoteDraftRef.current = value;
                setNoteDraft(value);
                setNoteError(
                  validateTextField(value, "用途メモ", COLOR_CURVES_PRESET_NOTE_MAX, false),
                );
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Delete" || e.key === "Backspace") {
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.repeat) return;
                  handleSaveCustomPreset();
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.repeat) return;
                  revertFocusedField("note");
                }
              }}
              className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                noteError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-subtle)]"
              } ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="color-curves-preset-save-btn"
              onClick={handleSaveCustomPreset}
              onKeyDown={(e) => {
                guardButtonRepeat(e);
              }}
              className={`flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_CONTROL_CLS}`}
            >
              <Save className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>
          {noteError && (
            <p
              id={ids.noteErr}
              role="alert"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {noteError}
            </p>
          )}
        </div>

        {feedback && (
          <p
            data-testid="color-curves-preset-feedback"
            role={feedback.kind === "error" ? "alert" : "status"}
            className={`m-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {feedback.text}
          </p>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              ref={searchInputRef}
              type="search"
              disabled={disabled}
              value={searchQuery}
              data-testid="color-curves-preset-search-input"
              placeholder="ルック名・メモで検索"
              aria-label="自作ルックを検索"
              aria-invalid={searchError ? "true" : undefined}
              aria-describedby={searchError ? ids.searchErr : undefined}
              onFocus={() => {
                focusedFieldRef.current = "search";
                setFocusedField("search");
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "search") {
                  focusedFieldRef.current = null;
                  setFocusedField(null);
                }
              }}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setSearchQuery(value);
                const err = validateTextField(value, "検索語", SEARCH_MAX_LEN, false);
                setSearchError(err);
                if (!err) setAppliedSearchQuery(value);
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Delete" || e.key === "Backspace" || e.key === "Enter") {
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.repeat) return;
                  revertFocusedField("search");
                }
              }}
              className={`w-full rounded-[2px] border bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                searchError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-subtle)]"
              } ${DISABLED_CONTROL_CLS}`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-preset-fav-filter"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              favoritesOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" />
            <span>お気に入り</span>
          </button>
        </div>
        {searchError && (
          <p
            id={ids.searchErr}
            role="alert"
            className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
          >
            {searchError}
          </p>
        )}

        {filteredPresets.length === 0 ? (
          <p
            data-testid="color-curves-custom-presets-empty"
            className="m-0 break-words rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "まだ自作ルックがありません。現在の4系統カーブを名前付きで保存できます。"
              : "条件に一致する自作ルックはありません。"}
          </p>
        ) : (
          <ul
            data-testid="color-curves-custom-presets-list"
            className="m-0 flex max-h-44 list-none flex-col gap-1 overflow-y-auto p-0"
          >
            {(() => {
              const uniqueCustomKey = makeUniqueKeyCounter();
              return filteredPresets.map((preset) => {
                const isFav = favoriteIdSet.has(preset.id);
                const activeCurves = ALL_COLOR_CURVE_KINDS.filter(
                  (kind) => !isCurveFlat(preset.spec[kind]),
                ).length;
                return (
                  <li
                    key={uniqueCustomKey(preset.id)}
                    data-testid="color-curves-custom-preset-item"
                    className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                      <span className="min-w-0 flex-1 break-words text-[10px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                        {activeCurves}系統
                      </span>
                    </div>
                    {preset.note && (
                      <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-muted)]">
                        {preset.note}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="color-curves-custom-preset-fav-btn"
                        aria-pressed={isFav}
                        aria-label={`${preset.name}をお気に入り切替`}
                        onClick={() => handleToggleFavorite(preset)}
                        onKeyDown={(e) => {
                          guardButtonRepeat(e);
                        }}
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                          isFav
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-2.5 w-2.5" />
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="color-curves-custom-preset-apply-btn"
                        onClick={() => handleApplyCustomPreset(preset)}
                        onKeyDown={(e) => {
                          guardButtonRepeat(e);
                        }}
                        className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="color-curves-custom-preset-delete-btn"
                        aria-label={`${preset.name}を削除`}
                        onClick={() => handleDeletePreset(preset)}
                        onKeyDown={(e) => {
                          guardButtonRepeat(e);
                        }}
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </li>
                );
              });
            })()}
          </ul>
        )}

        {exchangeOpen && (
          <div
            data-testid="color-curves-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="min-w-0 break-words text-[10px] font-medium text-[var(--text-secondary)]">
                カーブルック共有データ（JSON）
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-curves-export-json-btn"
                  onClick={handleExportJson}
                  onKeyDown={(e) => {
                    guardButtonRepeat(e);
                  }}
                  className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>書き出し</span>
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="color-curves-copy-json-btn"
                  onClick={handleCopyExportJson}
                  onKeyDown={(e) => {
                    guardButtonRepeat(e);
                  }}
                  className={`rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  複製
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="color-curves-download-json-btn"
                  onClick={handleDownloadExportJson}
                  onKeyDown={(e) => {
                    guardButtonRepeat(e);
                  }}
                  className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  <FileDown className="h-3 w-3 shrink-0" />
                  <span>保存</span>
                </button>
              </div>
            </div>

            {exportJsonText && (
              <textarea
                ref={exportTextareaRef}
                readOnly
                rows={4}
                value={exportJsonText}
                disabled={disabled}
                data-testid="color-curves-export-json-textarea"
                aria-label="書き出した共有データ"
                onFocus={() => {
                  focusedFieldRef.current = "exportJson";
                  setFocusedField("exportJson");
                }}
                onBlur={() => {
                  if (focusedFieldRef.current === "exportJson") {
                    focusedFieldRef.current = null;
                    setFocusedField(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat) return;
                    revertFocusedField("exportJson");
                  }
                }}
                className={`font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none ${DISABLED_CONTROL_CLS}`}
              />
            )}

            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor={ids.importPolicy}
                  className="text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id={ids.importPolicy}
                  disabled={disabled}
                  value={importPolicy}
                  data-testid="color-curves-import-policy-select"
                  onChange={(e) => setImportPolicy(e.target.value as ColorCurvesConflictPolicy)}
                  className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </div>
              <textarea
                ref={importTextareaRef}
                rows={3}
                disabled={disabled}
                value={importJsonText}
                data-testid="color-curves-import-json-textarea"
                placeholder="受け取った共有データを貼り付け"
                aria-label="取り込む共有データ"
                aria-invalid={importJsonError ? "true" : undefined}
                aria-describedby={importJsonError ? ids.importErr : undefined}
                onFocus={() => {
                  focusedFieldRef.current = "importJson";
                  setFocusedField("importJson");
                }}
                onBlur={() => {
                  if (focusedFieldRef.current === "importJson") {
                    focusedFieldRef.current = null;
                    setFocusedField(null);
                  }
                }}
                onChange={(e) => {
                  const nextVal = e.currentTarget.value;
                  latestImportJsonRef.current = nextVal;
                  setImportJsonText(nextVal);
                  if (importJsonError) setImportJsonError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Delete" || e.key === "Backspace") {
                    e.stopPropagation();
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat) return;
                    revertFocusedField("importJson");
                  }
                }}
                className={`font-timecode w-full resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${
                  importJsonError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-subtle)]"
                } ${DISABLED_CONTROL_CLS}`}
              />
              {importJsonError && (
                <p
                  id={ids.importErr}
                  role="alert"
                  className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {importJsonError}
                </p>
              )}
              <button
                type="button"
                disabled={disabled}
                data-testid="color-curves-import-json-btn"
                onClick={handleImportJson}
                onKeyDown={(e) => {
                  guardButtonRepeat(e);
                }}
                className={`flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>ルックを取り込む</span>
              </button>
            </div>

            {exchangeFeedback && (
              <p
                data-testid="color-curves-exchange-feedback"
                role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                className={`m-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  exchangeFeedback.kind === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {exchangeFeedback.text}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
