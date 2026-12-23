import {
  Bookmark,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  Plus,
  Power,
  Redo2,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  Waves,
} from "lucide-react";
import {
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
  AUDIO_AUTOMATION_CURVE_PRESETS,
  AUTOMATION_DB_GRID_TICKS,
  type AudioAutomationCurvePresetId,
  type AudioAutomationPoint,
  type AudioSpeechRange,
  type AutoDuckingCurveOptions,
  buildAudioAutomationPreset,
  buildFallbackSpeechSampleRanges,
  clampAutomationGainDb,
  clampAutomationTimeMs,
  DEFAULT_AUTO_DUCKING_OPTIONS,
  generateAutoDuckingCurve,
  MAX_AUTOMATION_GAIN_DB,
  MIN_AUTOMATION_GAIN_DB,
  moveAutomationPoint,
  normalizeAutoDuckingOptions,
  normalizeAutomationPoints,
  removeAutomationPoint,
  resolveAutomationDurationMs,
  upsertAutomationPoint,
} from "./audioAutomationEngine";
import {
  AUDIO_AUTOMATION_EXPORT_SCHEMA,
  AUDIO_AUTOMATION_EXPORT_VERSION,
  AUDIO_AUTOMATION_HISTORY_LIMIT,
  AUDIO_AUTOMATION_PRESETS_STORAGE_KEY,
  type AudioAutomationDuplicatePolicy,
  type AudioAutomationExportFormat,
  type AudioAutomationRecipe,
  type AudioAutomationSnapshot,
  buildAudioAutomationExportPayload,
  countAudioAutomationDiffs,
  createAudioAutomationSnapshot,
  deleteCustomAudioRecipe,
  exportAudioAutomationByFormat,
  filterAndSortAudioRecipes,
  formatDuckingSummary,
  importAudioAutomationJson,
  loadAudioAutomationClipboard,
  loadCustomAudioRecipes,
  materializeVolumePoints,
  saveAudioAutomationClipboard,
  saveCustomAudioRecipes,
  toggleFavoriteAudioRecipe,
  upsertCustomAudioRecipe,
} from "./audioAutomationPresetsStore";
import { type AutomationLane, clampFinite } from "./audioDspTypes";
import { buildAutomationSvgPath, formatSignedDb } from "./audioEqMath";

export type EnvelopeLaneMode = "volume" | "pan";

export interface AudioAutomationEnvelopePanelProps {
  durationMs: number;
  volumeEnabled: boolean;
  volumePoints: readonly AudioAutomationPoint[];
  onVolumeChange: (
    nextPoints: AudioAutomationPoint[],
    enabled: boolean,
    meta?: { immediate?: boolean },
  ) => void;
  panLane?: AutomationLane;
  onPanLaneChange?: (nextLane: AutomationLane) => void;
  speechRanges?: readonly AudioSpeechRange[];
  duckingOptions?: AutoDuckingCurveOptions;
  onDuckingOptionsChange?: (next: Required<AutoDuckingCurveOptions>) => void;
  disabled?: boolean;
  className?: string;
  /** Optional clip/track identifier for resetting drafts, drawers, and dedicated history on target switch */
  scopeKey?: string;
}

const DISABLED_CONTROL_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const MAX_SHARE_JSON_BYTES = 1_048_576; // UTF-8 1 MiB
const MAX_SHARE_JSON_DEPTH = 32;
const MAX_SHARE_JSON_NODES = 10_000;
const MAX_RECIPE_NAME_UTF16 = 48;
const MAX_RECIPE_NOTE_UTF16 = 160;
const MAX_RECIPE_SEARCH_UTF16 = 120;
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

function normalizeNameForDupCheck(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
  }
  return out.trim().toLowerCase();
}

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
  const readStringToken = (): string | null => {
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
          return JSON.parse(token) as string;
        } catch {
          return null;
        }
      }
      i += 1;
    }
    return null;
  };
  while (i < n) {
    if (raw[i] === '"') {
      const key = readStringToken();
      if (key === null) return null;
      skipWs();
      if (raw[i] === ":") {
        if (DANGEROUS_PROTO_KEYS.has(key)) {
          return `禁止されたキー「${key}」が含まれているため取り込めません。`;
        }
        if (hasControlOrInvisibleChars(key)) {
          return "キー名に制御文字または不可視文字が含まれているため取り込めません。";
        }
      }
      continue;
    }
    i += 1;
  }
  return null;
}

function validateAudioShareJsonStrict(rawText: string): string | null {
  if (!rawText.trim()) {
    return "取り込む JSON が空です。";
  }
  if (getUtf8ByteLength(rawText) > MAX_SHARE_JSON_BYTES) {
    return "JSON が 1 MiB の上限を超えているため取り込めません。";
  }
  const keyErr = inspectRawJsonObjectKeys(rawText);
  if (keyErr) return keyErr;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return "JSON の形式が破損しているため取り込みを中止しました。";
  }

  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > MAX_SHARE_JSON_NODES) {
      return `JSON の要素数が上限（${MAX_SHARE_JSON_NODES}）を超えているため取り込めません。`;
    }
    const { value, depth } = current;
    if (typeof value === "number" && !Number.isFinite(value)) {
      return "非有限の数値が含まれているため取り込めません。";
    }
    if (value === null || typeof value !== "object") continue;
    if (depth >= MAX_SHARE_JSON_DEPTH) {
      return `JSON の入れ子深さが上限（${MAX_SHARE_JSON_DEPTH}）を超えているため取り込めません。`;
    }
    if (Array.isArray(value)) {
      for (let idx = value.length - 1; idx >= 0; idx -= 1) {
        stack.push({ value: value[idx], depth: depth + 1 });
      }
    } else {
      const rec = value as Record<string, unknown>;
      for (const key of Object.getOwnPropertyNames(value)) {
        if (DANGEROUS_PROTO_KEYS.has(key)) {
          return `禁止されたキー「${key}」が含まれているため取り込めません。`;
        }
        if (hasControlOrInvisibleChars(key)) {
          return "キー名に制御文字または不可視文字が含まれているため取り込めません。";
        }
        stack.push({ value: rec[key], depth: depth + 1 });
      }
    }
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "JSON ルートがオブジェクト形式ではありません。";
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.schema !== AUDIO_AUTOMATION_EXPORT_SCHEMA ||
    obj.version !== AUDIO_AUTOMATION_EXPORT_VERSION
  ) {
    return "音量オートメーション共有パックの形式と一致しません。";
  }
  if (!Array.isArray(obj.recipes) || obj.recipes.length === 0) {
    return "取り込み対象の独自レシピが含まれていません（0件）。";
  }

  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  for (const item of obj.recipes) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const normName = normalizeNameForDupCheck(rec.name);
    if (normName) {
      if (seenNames.has(normName)) {
        return `パック内に重複したレシピ名「${normName}」が含まれているため取り込めません。`;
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

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function readRawStoredRecipes(): string | null | undefined {
  const storage = getSafeStorage();
  if (!storage) return undefined;
  try {
    return storage.getItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY);
  } catch {
    return undefined;
  }
}

function restoreRawStoredRecipes(prevRaw: string | null | undefined): void {
  if (prevRaw === undefined) return;
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    if (prevRaw === null) storage.removeItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY);
    else storage.setItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY, prevRaw);
  } catch {
    // Ignore storage rollback errors
  }
}

/** Verifies full persisted contents (name, note, favorite, updatedAtIso, and full snapshot) to catch silent write failures. */
function verifyPersistedAudioRecipes(expected: readonly AudioAutomationRecipe[]): boolean {
  const storage = getSafeStorage();
  if (!storage) return false;
  try {
    const raw = storage.getItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return false;
    const expectedClean = expected.filter((r) => !r.builtIn);
    if (parsed.length !== expectedClean.length) return false;
    for (let i = 0; i < expectedClean.length; i += 1) {
      const exp = expectedClean[i];
      const act = parsed[i] as Partial<AudioAutomationRecipe> | null;
      if (!act || typeof act !== "object") return false;
      if (
        act.name !== exp.name ||
        act.note !== exp.note ||
        Boolean(act.favorite) !== Boolean(exp.favorite) ||
        act.updatedAtIso !== exp.updatedAtIso
      ) {
        return false;
      }
      if (!act.snapshot || countAudioAutomationDiffs(act.snapshot, exp.snapshot) !== 0) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function validateDecimalRangeDraft(
  raw: string,
  min: number,
  max: number,
  label: string,
): { value: number | null; error: string | null } {
  if (hasControlOrInvisibleChars(raw)) {
    return { value: null, error: `${label}に制御文字は入力できません。` };
  }
  const normalized = normalizeNumericDraftText(raw);
  if (normalized.length === 0) {
    return { value: null, error: `${min}〜${max} の数値を入力してください。` };
  }
  if (
    normalized === "-" ||
    normalized === "+" ||
    normalized === "." ||
    normalized === "-." ||
    normalized === "+." ||
    /^[+-]?\d+\.$/.test(normalized)
  ) {
    return { value: null, error: "数値の入力途中です。" };
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
    return { value: null, error: `${label}は有効な数値のみ入力できます。` };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { value: null, error: `${label}に非有限の値は入力できません。` };
  }
  if (parsed < min || parsed > max) {
    return { value: null, error: `${label}は ${min}〜${max} の範囲で入力してください。` };
  }
  return { value: Object.is(parsed, -0) ? 0 : parsed, error: null };
}

function validateRecipeTextDraft(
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

function formatPointTimeDraft(pt: AudioAutomationPoint | null): string {
  return pt ? String(Number((pt.timeMs / 1_000).toFixed(2))) : "0";
}

function formatPointGainDraft(pt: AudioAutomationPoint | null): string {
  return pt ? String(Number(pt.gainDb.toFixed(1))) : "0";
}

export const ENVELOPE_SVG_WIDTH = 560;
export const ENVELOPE_SVG_HEIGHT = 156;
export const ENVELOPE_PAD_LEFT = 36;
export const ENVELOPE_PAD_RIGHT = 14;
export const ENVELOPE_PAD_TOP = 12;
export const ENVELOPE_PAD_BOTTOM = 24;

function areAutomationPointsEqual(
  a: readonly AudioAutomationPoint[],
  b: readonly AudioAutomationPoint[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].timeMs !== b[i].timeMs ||
      Math.abs(a[i].gainDb - b[i].gainDb) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

function arePanLanesEqual(a: AutomationLane, b: AutomationLane): boolean {
  if (a.enabled !== b.enabled || a.points.length !== b.points.length) return false;
  for (let i = 0; i < a.points.length; i += 1) {
    if (
      a.points[i].timeMs !== b.points[i].timeMs ||
      Math.abs(a.points[i].value - b.points[i].value) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

const PAN_SVG_MIN = -1;
const PAN_SVG_MAX = 1;

export function automationTimeToSvgX(timeMs: number, durationMs: number): number {
  const safeDuration = resolveAutomationDurationMs(durationMs, 1);
  const innerW = ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT;
  return ENVELOPE_PAD_LEFT + clampFinite(timeMs / safeDuration, 0, 1, 0) * innerW;
}

export function automationGainDbToSvgY(gainDb: number): number {
  const innerH = ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM;
  const clamped = clampAutomationGainDb(gainDb, 0);
  const span = MAX_AUTOMATION_GAIN_DB - MIN_AUTOMATION_GAIN_DB;
  return ENVELOPE_PAD_TOP + ((MAX_AUTOMATION_GAIN_DB - clamped) / span) * innerH;
}

export function computeAutomationPointFromPointer(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  durationMs: number,
): { timeMs: number; gainDb: number } {
  const safeDuration = resolveAutomationDurationMs(durationMs, 1);
  const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * ENVELOPE_SVG_WIDTH;
  const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * ENVELOPE_SVG_HEIGHT;

  const innerW = ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT;
  const innerH = ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM;

  const normX = clampFinite((svgX - ENVELOPE_PAD_LEFT) / innerW, 0, 1, 0);
  const normY = clampFinite((svgY - ENVELOPE_PAD_TOP) / innerH, 0, 1, 0.2);

  const rawTimeMs = normX * safeDuration;
  const rawGainDb =
    MAX_AUTOMATION_GAIN_DB - normY * (MAX_AUTOMATION_GAIN_DB - MIN_AUTOMATION_GAIN_DB);

  return {
    timeMs: clampAutomationTimeMs(rawTimeMs, safeDuration),
    gainDb: Number(clampAutomationGainDb(rawGainDb, 0).toFixed(1)),
  };
}

function buildVolumeEnvelopeSvgPaths(
  points: readonly AudioAutomationPoint[],
  durationMs: number,
): { strokePath: string; fillPath: string } {
  const safeDuration = resolveAutomationDurationMs(durationMs, 1);
  const normalized =
    points.length > 0
      ? normalizeAutomationPoints(points, safeDuration)
      : [
          { id: "fallback-0", timeMs: 0, gainDb: 0 },
          { id: "fallback-1", timeMs: safeDuration, gainDb: 0 },
        ];

  const coords = normalized.map((pt) => ({
    x: automationTimeToSvgX(pt.timeMs, safeDuration),
    y: automationGainDbToSvgY(pt.gainDb),
  }));

  const first = coords[0];
  const last = coords[coords.length - 1];
  const leftEdgeX = automationTimeToSvgX(0, safeDuration);
  const rightEdgeX = automationTimeToSvgX(safeDuration, safeDuration);
  const bottomY = automationGainDbToSvgY(MIN_AUTOMATION_GAIN_DB);

  const strokeSegments: string[] = [];
  if (first.x > leftEdgeX + 0.5) {
    strokeSegments.push(`M ${leftEdgeX.toFixed(2)} ${first.y.toFixed(2)}`);
    strokeSegments.push(`L ${first.x.toFixed(2)} ${first.y.toFixed(2)}`);
  } else {
    strokeSegments.push(`M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`);
  }
  for (let i = 1; i < coords.length; i += 1) {
    strokeSegments.push(`L ${coords[i].x.toFixed(2)} ${coords[i].y.toFixed(2)}`);
  }
  if (last.x < rightEdgeX - 0.5) {
    strokeSegments.push(`L ${rightEdgeX.toFixed(2)} ${last.y.toFixed(2)}`);
  }

  const strokePath = strokeSegments.join(" ");
  const fillPath = `${strokePath} L ${rightEdgeX.toFixed(2)} ${bottomY.toFixed(2)} L ${leftEdgeX.toFixed(2)} ${bottomY.toFixed(2)} Z`;
  return { strokePath, fillPath };
}

function buildPanPresetPoints(shape: "flat" | "sweep", durationMs: number) {
  const total = resolveAutomationDurationMs(durationMs);
  if (shape === "sweep") {
    return [
      { timeMs: 0, value: -0.75 },
      { timeMs: Math.round(total * 0.5), value: 0 },
      { timeMs: total, value: 0.75 },
    ];
  }
  return [
    { timeMs: 0, value: 0 },
    { timeMs: total, value: 0 },
  ];
}

export function AudioAutomationEnvelopePanel({
  durationMs,
  volumeEnabled,
  volumePoints,
  onVolumeChange,
  panLane,
  onPanLaneChange,
  speechRanges = [],
  duckingOptions: controlledDuckingOptions,
  onDuckingOptionsChange,
  disabled = false,
  className = "",
  scopeKey,
}: AudioAutomationEnvelopePanelProps) {
  const baseId = useId();
  const safeDurationMs = resolveAutomationDurationMs(durationMs);
  const maxDurationSec = Number((safeDurationMs / 1_000).toFixed(2));
  const [laneMode, setLaneMode] = useState<EnvelopeLaneMode>("volume");
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [internalDuckingOptions, setInternalDuckingOptions] = useState<
    Required<AutoDuckingCurveOptions>
  >(() => normalizeAutoDuckingOptions(controlledDuckingOptions ?? DEFAULT_AUTO_DUCKING_OPTIONS));
  const [lastDuckingNotice, setLastDuckingNotice] = useState<string | null>(null);
  const [lastDuckingTone, setLastDuckingTone] = useState<"ok" | "error">("ok");
  const [draftVolumePoints, setDraftVolumePoints] = useState<AudioAutomationPoint[] | null>(null);

  // Raw numeric drafts & individual field errors (preserving "1.", "-", "－６．５")
  const [timeDraft, setTimeDraft] = useState("0");
  const [gainDraft, setGainDraft] = useState("0");
  const [timeError, setTimeError] = useState<string | null>(null);
  const [gainError, setGainError] = useState<string | null>(null);

  // Custom recipes (persisted with safe recovery) & built-in 4 curve protection
  const [recipeLoadState] = useState(() => loadCustomAudioRecipes(safeDurationMs));
  const [customRecipes, setCustomRecipes] = useState<readonly AudioAutomationRecipe[]>(
    recipeLoadState.recipes,
  );
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [effectiveRecipeSearchQuery, setEffectiveRecipeSearchQuery] = useState("");
  const [recipeSearchError, setRecipeSearchError] = useState<string | null>(null);
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
  const [recipeNameError, setRecipeNameError] = useState<string | null>(null);
  const [recipeNoteError, setRecipeNoteError] = useState<string | null>(null);
  const [recipeFeedback, setRecipeFeedback] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly message: string;
  } | null>(() =>
    recipeLoadState.recovered
      ? { tone: "warning", message: "破損した保存レシピを安全な初期状態へ復旧しました。" }
      : null,
  );

  // Dedicated Undo/Redo history (max 50 steps) + A/B compare slots
  const [historyPast, setHistoryPast] = useState<readonly AudioAutomationSnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<readonly AudioAutomationSnapshot[]>([]);
  const [abSlot, setAbSlot] = useState<"A" | "B">("A");
  const [slotA, setSlotA] = useState<AudioAutomationSnapshot | null>(null);
  const [slotB, setSlotB] = useState<AudioAutomationSnapshot | null>(null);

  // 3-format Share / Export / Safe JSON Import drawer
  const [shareOpen, setShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<AudioAutomationExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<AudioAutomationDuplicatePolicy>("skip");
  const [shareText, setShareText] = useState("");
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareFeedback, setShareFeedback] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly message: string;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const dragSessionRef = useRef<{
    pointId: string;
    pointerId: number;
    originPoints: AudioAutomationPoint[];
    draftPoints: AudioAutomationPoint[];
    target: SVGSVGElement;
  } | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const latestOnVolumeChangeRef = useRef(onVolumeChange);
  const latestOnPanLaneChangeRef = useRef(onPanLaneChange);
  const latestOnDuckingOptionsChangeRef = useRef(onDuckingOptionsChange);
  latestOnVolumeChangeRef.current = onVolumeChange;
  latestOnPanLaneChangeRef.current = onPanLaneChange;
  latestOnDuckingOptionsChangeRef.current = onDuckingOptionsChange;

  const isMountedRef = useRef(true);
  const prevScopeKeyRef = useRef<string | undefined>(scopeKey);
  const prevDurationMsRef = useRef(safeDurationMs);
  const opLocksRef = useRef<Map<string, boolean>>(new Map());
  const pendingObjectUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const historyPastRef = useRef<readonly AudioAutomationSnapshot[]>(historyPast);
  const historyFutureRef = useRef<readonly AudioAutomationSnapshot[]>(historyFuture);
  const abSlotRef = useRef<"A" | "B">(abSlot);
  const slotARef = useRef<AudioAutomationSnapshot | null>(slotA);
  const slotBRef = useRef<AudioAutomationSnapshot | null>(slotB);
  const internalDuckingRef = useRef(internalDuckingOptions);
  const selectedPointIdRef = useRef<string | null>(selectedPointId);
  const customRecipesRef = useRef(customRecipes);

  historyPastRef.current = historyPast;
  historyFutureRef.current = historyFuture;
  abSlotRef.current = abSlot;
  slotARef.current = slotA;
  slotBRef.current = slotB;
  internalDuckingRef.current = internalDuckingOptions;
  selectedPointIdRef.current = selectedPointId;
  customRecipesRef.current = customRecipes;

  const timeFocusedRef = useRef(false);
  const gainFocusedRef = useRef(false);
  const focusedEscapeHandlerRef = useRef<(() => boolean) | null>(null);
  const skipNextTimeBlurRef = useRef(false);
  const skipNextGainBlurRef = useRef(false);
  const timeOriginRef = useRef("0");
  const gainOriginRef = useRef("0");
  const recipeNameOriginRef = useRef("");
  const recipeNoteOriginRef = useRef("");
  const recipeSearchOriginRef = useRef("");
  const shareTextOriginRef = useRef("");
  const skipNextRecipeNameBlurRef = useRef(false);
  const skipNextRecipeNoteBlurRef = useRef(false);
  const skipNextRecipeSearchBlurRef = useRef(false);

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

  const setHistorySynced = useCallback(
    (
      nextPast: readonly AudioAutomationSnapshot[],
      nextFuture: readonly AudioAutomationSnapshot[],
    ) => {
      historyPastRef.current = nextPast;
      historyFutureRef.current = nextFuture;
      setHistoryPast(nextPast);
      setHistoryFuture(nextFuture);
    },
    [],
  );

  const setAbSynced = useCallback(
    (
      nextSlot: "A" | "B",
      nextA: AudioAutomationSnapshot | null,
      nextB: AudioAutomationSnapshot | null,
    ) => {
      abSlotRef.current = nextSlot;
      slotARef.current = nextA;
      slotBRef.current = nextB;
      setAbSlot(nextSlot);
      setSlotA(nextA);
      setSlotB(nextB);
    },
    [],
  );

  const setSelectedPointIdSynced = useCallback((nextId: string | null) => {
    selectedPointIdRef.current = nextId;
    setSelectedPointId(nextId);
  }, []);

  const setCustomRecipesSynced = useCallback((next: readonly AudioAutomationRecipe[]) => {
    customRecipesRef.current = next;
    setCustomRecipes(next);
  }, []);

  const setNoticeSafe = useCallback((text: string | null, tone: "ok" | "error" = "ok") => {
    if (!isMountedRef.current) return;
    setLastDuckingTone(tone);
    setLastDuckingNotice(text);
  }, []);

  const clearPointDraftErrors = useCallback((nextPt: AudioAutomationPoint | null) => {
    const tStr = formatPointTimeDraft(nextPt);
    const gStr = formatPointGainDraft(nextPt);
    timeOriginRef.current = tStr;
    gainOriginRef.current = gStr;
    setTimeDraft(tStr);
    setGainDraft(gStr);
    setTimeError(null);
    setGainError(null);
  }, []);

  const clearAbortListeners = useCallback(() => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  }, []);

  const cancelActivePointDrag = useCallback(() => {
    const active = dragSessionRef.current;
    if (!active) return;
    dragSessionRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(active.target, active.pointerId);
    setDraftVolumePoints(null);
  }, [clearAbortListeners]);

  // 閉鎖時は Escape 非消費、開いた順で LIFO 1 枚閉鎖（ドラッグ→入力復帰→ドロワー閉鎖の順を capture 経路でも保証）
  useEffect(() => {
    if (!recipesOpen) return;
    return registerModalEscapeHandler(() => {
      if (dragSessionRef.current) {
        cancelActivePointDrag();
        return;
      }
      const focusedEsc = focusedEscapeHandlerRef.current;
      if (focusedEsc?.()) {
        focusedEscapeHandlerRef.current = null;
        return;
      }
      setRecipesOpen(false);
    });
  }, [recipesOpen, cancelActivePointDrag]);

  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      if (dragSessionRef.current) {
        cancelActivePointDrag();
        return;
      }
      const focusedEsc = focusedEscapeHandlerRef.current;
      if (focusedEsc?.()) {
        focusedEscapeHandlerRef.current = null;
        return;
      }
      setShareOpen(false);
    });
  }, [shareOpen, cancelActivePointDrag]);

  useEffect(() => {
    if (disabled || laneMode !== "volume") {
      cancelActivePointDrag();
    }
  }, [cancelActivePointDrag, disabled, laneMode]);

  useEffect(() => {
    if (prevDurationMsRef.current !== safeDurationMs) {
      prevDurationMsRef.current = safeDurationMs;
      cancelActivePointDrag();
    }
  }, [cancelActivePointDrag, safeDurationMs]);

  useEffect(() => {
    isMountedRef.current = true;
    const urls = pendingObjectUrlsRef.current;
    const timers = pendingTimersRef.current;
    return () => {
      isMountedRef.current = false;
      cancelActivePointDrag();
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
  }, [cancelActivePointDrag]);

  const resolvedDuckingOptions = useMemo(
    () =>
      controlledDuckingOptions
        ? normalizeAutoDuckingOptions(controlledDuckingOptions)
        : internalDuckingOptions,
    [controlledDuckingOptions, internalDuckingOptions],
  );

  const committedVolumePoints = useMemo(
    () =>
      volumePoints.length > 0
        ? normalizeAutomationPoints(volumePoints, safeDurationMs)
        : buildAudioAutomationPreset("flat_reset", safeDurationMs),
    [safeDurationMs, volumePoints],
  );
  const normalizedVolumePoints = draftVolumePoints ?? committedVolumePoints;

  const selectedPoint = useMemo(() => {
    if (normalizedVolumePoints.length === 0) return null;
    if (selectedPointId) {
      const found = normalizedVolumePoints.find((pt) => pt.id === selectedPointId);
      if (found) return found;
    }
    return normalizedVolumePoints[0];
  }, [normalizedVolumePoints, selectedPointId]);

  const prevSelectedPointIdRef = useRef<string | null>(selectedPoint?.id ?? null);

  // Sync numeric drafts from external updates WITHOUT clobbering focused/errored draft on same point
  useEffect(() => {
    const nextId = selectedPoint?.id ?? null;
    const pointSwitched = prevSelectedPointIdRef.current !== nextId;
    prevSelectedPointIdRef.current = nextId;
    if (pointSwitched) {
      clearPointDraftErrors(selectedPoint);
      return;
    }
    if (!timeFocusedRef.current && timeError === null) {
      const tStr = formatPointTimeDraft(selectedPoint);
      timeOriginRef.current = tStr;
      setTimeDraft(tStr);
    }
    if (!gainFocusedRef.current && gainError === null) {
      const gStr = formatPointGainDraft(selectedPoint);
      gainOriginRef.current = gStr;
      setGainDraft(gStr);
    }
  }, [selectedPoint, timeError, gainError, clearPointDraftErrors]);

  // Full state reset on scopeKey switch
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    cancelActivePointDrag();
    setLaneMode("volume");
    setSelectedPointIdSynced(null);
    setInternalDuckingOptions(
      normalizeAutoDuckingOptions(controlledDuckingOptions ?? DEFAULT_AUTO_DUCKING_OPTIONS),
    );
    internalDuckingRef.current = normalizeAutoDuckingOptions(
      controlledDuckingOptions ?? DEFAULT_AUTO_DUCKING_OPTIONS,
    );
    setHistorySynced([], []);
    setAbSynced("A", null, null);
    setRecipesOpen(false);
    setRecipeSearchQuery("");
    setEffectiveRecipeSearchQuery("");
    setRecipeSearchError(null);
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setRecipeNameError(null);
    setRecipeNoteError(null);
    setRecipeFeedback(null);
    setShareOpen(false);
    setShareText("");
    setShareError(null);
    setShareFeedback(null);
    setNoticeSafe(null, "ok");
    timeFocusedRef.current = false;
    gainFocusedRef.current = false;
    skipNextTimeBlurRef.current = false;
    skipNextGainBlurRef.current = false;
    skipNextRecipeNameBlurRef.current = false;
    skipNextRecipeNoteBlurRef.current = false;
    skipNextRecipeSearchBlurRef.current = false;
    recipeNameOriginRef.current = "";
    recipeNoteOriginRef.current = "";
    recipeSearchOriginRef.current = "";
    shareTextOriginRef.current = "";
    clearPointDraftErrors(committedVolumePoints[0] ?? null);
    opLocksRef.current.clear();
  }, [
    scopeKey,
    cancelActivePointDrag,
    clearPointDraftErrors,
    committedVolumePoints,
    controlledDuckingOptions,
    setAbSynced,
    setHistorySynced,
    setNoticeSafe,
    setSelectedPointIdSynced,
  ]);

  const selectedPointIndex = useMemo(() => {
    if (!selectedPoint) return -1;
    return normalizedVolumePoints.findIndex((pt) => pt.id === selectedPoint.id);
  }, [normalizedVolumePoints, selectedPoint]);

  const hasRealSpeechRanges = speechRanges.length > 0;
  const displaySpeechRanges = useMemo(
    () => (hasRealSpeechRanges ? speechRanges : buildFallbackSpeechSampleRanges(safeDurationMs)),
    [hasRealSpeechRanges, safeDurationMs, speechRanges],
  );

  const volumePaths = useMemo(
    () => buildVolumeEnvelopeSvgPaths(normalizedVolumePoints, safeDurationMs),
    [normalizedVolumePoints, safeDurationMs],
  );

  const effectivePanLane: AutomationLane = panLane ?? {
    enabled: false,
    points: buildPanPresetPoints("flat", safeDurationMs),
  };

  const panSvgPath = useMemo(
    () =>
      buildAutomationSvgPath(
        effectivePanLane,
        safeDurationMs,
        PAN_SVG_MIN,
        PAN_SVG_MAX,
        ENVELOPE_SVG_WIDTH,
        ENVELOPE_SVG_HEIGHT,
        ENVELOPE_PAD_LEFT,
        ENVELOPE_PAD_TOP,
      ),
    [effectivePanLane, safeDurationMs],
  );

  const timeTicks = useMemo(() => {
    const count = 4;
    const out: Array<{ timeMs: number; label: string; x: number }> = [];
    for (let i = 0; i <= count; i += 1) {
      const timeMs = Math.round((safeDurationMs * i) / count);
      out.push({
        timeMs,
        label: `${(timeMs / 1_000).toFixed(1)}秒`,
        x: automationTimeToSvgX(timeMs, safeDurationMs),
      });
    }
    return out;
  }, [safeDurationMs]);

  const zeroDbY = automationGainDbToSvgY(0);

  const latestSnapshotRef = useRef<AudioAutomationSnapshot>(
    createAudioAutomationSnapshot({
      volumeEnabled,
      volumePoints: committedVolumePoints,
      panLane: effectivePanLane,
      duckingOptions: resolvedDuckingOptions,
    }),
  );

  const currentSnapshot = useMemo(
    () =>
      createAudioAutomationSnapshot({
        volumeEnabled,
        volumePoints: committedVolumePoints,
        panLane: effectivePanLane,
        duckingOptions: resolvedDuckingOptions,
      }),
    [volumeEnabled, committedVolumePoints, effectivePanLane, resolvedDuckingOptions],
  );
  latestSnapshotRef.current = currentSnapshot;

  const pushHistoryValues = useCallback(() => {
    const prevPast = historyPastRef.current;
    const prevFuture = historyFutureRef.current;
    const nextPast = [...prevPast, latestSnapshotRef.current].slice(
      -AUDIO_AUTOMATION_HISTORY_LIMIT,
    );
    setHistorySynced(nextPast, []);
    return { prevPast, prevFuture };
  }, [setHistorySynced]);

  const executeVolumeMutation = useCallback(
    (
      nextPoints: AudioAutomationPoint[],
      nextEnabled: boolean,
      options?: {
        recordHistory?: boolean;
        nextSelectedId?: string | null;
        resetDraftsForPt?: AudioAutomationPoint | null;
        onSuccess?: () => void;
        errorFallback?: string;
      },
    ): boolean => {
      const prevPast = historyPastRef.current;
      const prevFuture = historyFutureRef.current;
      const prevSelected = selectedPointIdRef.current;
      const prevAbSlot = abSlotRef.current;
      const prevSlotA = slotARef.current;
      const prevSlotB = slotBRef.current;
      const prevDucking = internalDuckingRef.current;

      if (options?.recordHistory !== false) {
        const nextPast = [...prevPast, latestSnapshotRef.current].slice(
          -AUDIO_AUTOMATION_HISTORY_LIMIT,
        );
        setHistorySynced(nextPast, []);
      }
      if (options?.nextSelectedId !== undefined) {
        setSelectedPointIdSynced(options.nextSelectedId);
      }
      try {
        latestOnVolumeChangeRef.current(nextPoints, nextEnabled, { immediate: true });
        if (options?.resetDraftsForPt !== undefined) {
          clearPointDraftErrors(options.resetDraftsForPt);
        }
        options?.onSuccess?.();
        return true;
      } catch (err) {
        setHistorySynced(prevPast, prevFuture);
        setSelectedPointIdSynced(prevSelected);
        setAbSynced(prevAbSlot, prevSlotA, prevSlotB);
        internalDuckingRef.current = prevDucking;
        setInternalDuckingOptions(prevDucking);
        setNoticeSafe(
          formatErrorMessage(err, options?.errorFallback ?? "音量設定の適用に失敗しました"),
          "error",
        );
        return false;
      }
    },
    [clearPointDraftErrors, setAbSynced, setHistorySynced, setNoticeSafe, setSelectedPointIdSynced],
  );

  const commitDuckingOptions = (patch: Partial<AutoDuckingCurveOptions>) => {
    if (disabled || !acquireOpLock("ducking", Object.keys(patch).join(",") || "patch")) return;
    const next = normalizeAutoDuckingOptions({
      ...resolvedDuckingOptions,
      ...patch,
    });
    if (
      next.duckDepthDb === resolvedDuckingOptions.duckDepthDb &&
      next.attackMs === resolvedDuckingOptions.attackMs &&
      next.releaseMs === resolvedDuckingOptions.releaseMs &&
      next.holdMs === resolvedDuckingOptions.holdMs
    ) {
      return;
    }
    const prevPast = historyPastRef.current;
    const prevFuture = historyFutureRef.current;
    const prevDucking = internalDuckingRef.current;
    if (!controlledDuckingOptions) {
      internalDuckingRef.current = next;
      setInternalDuckingOptions(next);
    }
    setHistorySynced(
      [...prevPast, latestSnapshotRef.current].slice(-AUDIO_AUTOMATION_HISTORY_LIMIT),
      [],
    );
    try {
      latestOnDuckingOptionsChangeRef.current?.(next);
    } catch (err) {
      releaseOpLock("ducking", Object.keys(patch).join(",") || "patch");
      setHistorySynced(prevPast, prevFuture);
      if (!controlledDuckingOptions) {
        internalDuckingRef.current = prevDucking;
        setInternalDuckingOptions(prevDucking);
      }
      setNoticeSafe(formatErrorMessage(err, "自動ダッキング設定の適用に失敗しました"), "error");
    }
  };

  const commitDraggedPoints = (
    originPoints: AudioAutomationPoint[],
    nextPoints: AudioAutomationPoint[],
  ) => {
    if (areAutomationPointsEqual(originPoints, nextPoints)) return;
    const movedPt =
      nextPoints.find((pt) => pt.id === selectedPointIdRef.current) ?? nextPoints[0] ?? null;
    executeVolumeMutation(nextPoints, true, {
      recordHistory: true,
      resetDraftsForPt: movedPt,
      errorFallback: "選択点の移動確定に失敗しました",
    });
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || laneMode !== "volume" || e.button !== 0 || !svgRef.current) return;
    if (dragSessionRef.current) return;
    if ((e.target as Element | null)?.getAttribute("data-automation-handle") === "true") {
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const coords = computeAutomationPointFromPointer(e.clientX, e.clientY, rect, safeDurationMs);
    const nextPoints = upsertAutomationPoint(committedVolumePoints, coords, safeDurationMs);
    if (areAutomationPointsEqual(committedVolumePoints, nextPoints) && volumeEnabled) {
      return;
    }
    const created = nextPoints.find((pt) => pt.timeMs === coords.timeMs) ?? nextPoints[0];
    executeVolumeMutation(nextPoints, true, {
      recordHistory: true,
      nextSelectedId: created?.id ?? null,
      resetDraftsForPt: created ?? null,
      errorFallback: "キーフレームの追加に失敗しました",
    });
  };

  const handlePointPointerDown = (e: ReactPointerEvent<SVGGElement>, pointId: string) => {
    if (disabled || laneMode !== "volume" || e.button !== 0 || !svgRef.current) return;
    if (dragSessionRef.current) return;
    e.stopPropagation();
    const targetPt = committedVolumePoints.find((pt) => pt.id === pointId) ?? null;
    if (selectedPointIdRef.current !== pointId) {
      setSelectedPointIdSynced(pointId);
      clearPointDraftErrors(targetPt);
    }
    const svgEl = svgRef.current;
    const pointerId = e.pointerId;
    const originPoints = committedVolumePoints.map((pt) => ({ ...pt }));
    dragSessionRef.current = {
      pointId,
      pointerId,
      originPoints,
      draftPoints: originPoints,
      target: svgEl,
    };
    const captured = trySetPointerCapture(svgEl, pointerId);
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => cancelActivePointDrag(),
    });
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        const active = dragSessionRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
        const rect = active.target.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const coords = computeAutomationPointFromPointer(
          ev.clientX,
          ev.clientY,
          rect,
          safeDurationMs,
        );
        const nextPoints = moveAutomationPoint(
          active.originPoints,
          active.pointId,
          coords,
          safeDurationMs,
        );
        active.draftPoints = nextPoints;
        setDraftVolumePoints(nextPoints);
      };
      const onWinUp = (ev: PointerEvent) => {
        const active = dragSessionRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        dragSessionRef.current = null;
        clearAbortListeners();
        releasePointerCaptureSafely(active.target, active.pointerId);
        setDraftVolumePoints(null);
        commitDraggedPoints(active.originPoints, active.draftPoints);
      };
      const onWinCancel = (ev: PointerEvent) => {
        const active = dragSessionRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        cancelActivePointDrag();
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      abortCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
        cleanupAbort();
      };
    } else {
      abortCleanupRef.current = cleanupAbort;
    }
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    if (disabled || laneMode !== "volume" || !svgRef.current) {
      cancelActivePointDrag();
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const coords = computeAutomationPointFromPointer(e.clientX, e.clientY, rect, safeDurationMs);
    const nextPoints = moveAutomationPoint(
      active.originPoints,
      active.pointId,
      coords,
      safeDurationMs,
    );
    active.draftPoints = nextPoints;
    setDraftVolumePoints(nextPoints);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    dragSessionRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(active.target, active.pointerId);
    setDraftVolumePoints(null);
    commitDraggedPoints(active.originPoints, active.draftPoints);
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    cancelActivePointDrag();
  };

  const handleButtonKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.repeat && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const revertNumericField = (field: "time" | "gain") => {
    if (field === "time") {
      setTimeDraft(timeOriginRef.current);
      setTimeError(null);
    } else {
      setGainDraft(gainOriginRef.current);
      setGainError(null);
    }
  };

  const handleNumericInputKeyDown = (
    field: "time" | "gain",
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (field === "time") skipNextTimeBlurRef.current = true;
      else skipNextGainBlurRef.current = true;
      revertNumericField(field);
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const raw = field === "time" ? timeDraft : gainDraft;
      const res =
        field === "time"
          ? validateDecimalRangeDraft(raw, 0, maxDurationSec, "時刻 (秒)")
          : validateDecimalRangeDraft(
              raw,
              MIN_AUTOMATION_GAIN_DB,
              MAX_AUTOMATION_GAIN_DB,
              "音量 (dB)",
            );
      if (res.value === null) {
        if (field === "time") setTimeError(res.error);
        else setGainError(res.error);
        return;
      }
      if (field === "time") {
        const canon = String(Number(res.value.toFixed(2)));
        timeOriginRef.current = canon;
        setTimeDraft(canon);
        setTimeError(null);
        skipNextTimeBlurRef.current = true;
      } else {
        const canon = String(Number(res.value.toFixed(1)));
        gainOriginRef.current = canon;
        setGainDraft(canon);
        setGainError(null);
        skipNextGainBlurRef.current = true;
      }
      e.currentTarget.blur();
    }
  };

  const handleNumericInputChange = (field: "time" | "gain", rawValue: string) => {
    if (disabled || !selectedPoint) return;
    if (field === "time") {
      setTimeDraft(rawValue);
      const res = validateDecimalRangeDraft(rawValue, 0, maxDurationSec, "時刻 (秒)");
      setTimeError(res.error);
      if (res.value === null) return;
      const ok = handleUpdateSelectedPoint({ timeMs: Math.round(res.value * 1_000) });
      if (ok) {
        timeOriginRef.current = String(Number(res.value.toFixed(2)));
      }
    } else {
      setGainDraft(rawValue);
      const res = validateDecimalRangeDraft(
        rawValue,
        MIN_AUTOMATION_GAIN_DB,
        MAX_AUTOMATION_GAIN_DB,
        "音量 (dB)",
      );
      setGainError(res.error);
      if (res.value === null) return;
      const ok = handleUpdateSelectedPoint({ gainDb: Number(res.value.toFixed(1)) });
      if (ok) {
        gainOriginRef.current = String(Number(res.value.toFixed(1)));
      }
    }
  };

  const handleNumericInputBlur = (field: "time" | "gain") => {
    focusedEscapeHandlerRef.current = null;
    if (field === "time") {
      timeFocusedRef.current = false;
      if (skipNextTimeBlurRef.current) {
        skipNextTimeBlurRef.current = false;
        return;
      }
      const res = validateDecimalRangeDraft(timeDraft, 0, maxDurationSec, "時刻 (秒)");
      if (res.value === null) {
        revertNumericField("time");
      } else {
        const canon = String(Number(res.value.toFixed(2)));
        timeOriginRef.current = canon;
        setTimeDraft(canon);
        setTimeError(null);
      }
    } else {
      gainFocusedRef.current = false;
      if (skipNextGainBlurRef.current) {
        skipNextGainBlurRef.current = false;
        return;
      }
      const res = validateDecimalRangeDraft(
        gainDraft,
        MIN_AUTOMATION_GAIN_DB,
        MAX_AUTOMATION_GAIN_DB,
        "音量 (dB)",
      );
      if (res.value === null) {
        revertNumericField("gain");
      } else {
        const canon = String(Number(res.value.toFixed(1)));
        gainOriginRef.current = canon;
        setGainDraft(canon);
        setGainError(null);
      }
    }
  };

  const handleRecipeTextKeyDown = (
    field: "name" | "note" | "search",
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace" || e.key === "Enter") {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      const hasErr =
        field === "name"
          ? recipeNameError !== null
          : field === "note"
            ? recipeNoteError !== null
            : recipeSearchError !== null;
      const val =
        field === "name" ? recipeNameDraft : field === "note" ? recipeNoteDraft : recipeSearchQuery;
      if (hasErr || val.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        if (field === "name") {
          skipNextRecipeNameBlurRef.current = true;
          setRecipeNameDraft(recipeNameOriginRef.current);
          setRecipeNameError(null);
        } else if (field === "note") {
          skipNextRecipeNoteBlurRef.current = true;
          setRecipeNoteDraft(recipeNoteOriginRef.current);
          setRecipeNoteError(null);
        } else {
          skipNextRecipeSearchBlurRef.current = true;
          setRecipeSearchQuery(recipeSearchOriginRef.current);
          setEffectiveRecipeSearchQuery(recipeSearchOriginRef.current);
          setRecipeSearchError(null);
        }
        e.currentTarget.blur();
      }
    }
  };

  const handleShareTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace" || e.key === "Enter") {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && shareError !== null) {
      e.preventDefault();
      e.stopPropagation();
      setShareText(shareTextOriginRef.current);
      setShareError(null);
      e.currentTarget.blur();
    }
  };

  const handleAddMidpoint = () => {
    if (disabled || !acquireOpLock("addPoint", "volume")) return;
    const targetTimeMs = selectedPoint
      ? clampAutomationTimeMs(
          Math.min(safeDurationMs, selectedPoint.timeMs + Math.round(safeDurationMs * 0.12)),
          safeDurationMs,
        )
      : Math.round(safeDurationMs * 0.5);
    const nextPoints = upsertAutomationPoint(
      normalizedVolumePoints,
      { timeMs: targetTimeMs, gainDb: 0 },
      safeDurationMs,
    );
    const added = nextPoints.find((pt) => pt.timeMs === targetTimeMs) ?? nextPoints[0];
    executeVolumeMutation(nextPoints, true, {
      recordHistory: true,
      nextSelectedId: added?.id ?? null,
      resetDraftsForPt: added ?? null,
      errorFallback: "キーフレームの追加に失敗しました",
    });
  };

  const handleUpdateSelectedPoint = (patch: { timeMs?: number; gainDb?: number }): boolean => {
    if (disabled || !selectedPoint) return false;
    const nextPoints = moveAutomationPoint(
      committedVolumePoints,
      selectedPoint.id,
      patch,
      safeDurationMs,
    );
    if (areAutomationPointsEqual(committedVolumePoints, nextPoints) && volumeEnabled) return true;
    return executeVolumeMutation(nextPoints, true, {
      recordHistory: true,
      errorFallback: "選択点の更新に失敗しました",
    });
  };

  const handleDeleteSelectedPoint = () => {
    if (
      disabled ||
      !selectedPoint ||
      committedVolumePoints.length <= 1 ||
      !acquireOpLock("deletePoint", selectedPoint.id)
    ) {
      return;
    }
    const nextPoints = removeAutomationPoint(committedVolumePoints, selectedPoint.id);
    const nextSel = nextPoints[0] ?? null;
    executeVolumeMutation(nextPoints, volumeEnabled, {
      recordHistory: true,
      nextSelectedId: nextSel?.id ?? null,
      resetDraftsForPt: nextSel,
      errorFallback: "選択点の削除に失敗しました",
    });
  };

  const handleApplyPreset = (presetId: AudioAutomationCurvePresetId) => {
    if (disabled || !acquireOpLock("applyPreset", presetId)) return;
    const nextPoints = buildAudioAutomationPreset(presetId, safeDurationMs, speechRanges);
    const nextEnabled = presetId !== "flat_reset";
    if (
      nextEnabled === volumeEnabled &&
      areAutomationPointsEqual(committedVolumePoints, nextPoints)
    ) {
      return;
    }
    const nextSel = nextPoints[0] ?? null;
    executeVolumeMutation(nextPoints, nextEnabled, {
      recordHistory: true,
      nextSelectedId: nextSel?.id ?? null,
      resetDraftsForPt: nextSel,
      errorFallback: "カーブプリセットの適用に失敗しました",
      onSuccess: () => {
        setNoticeSafe(
          presetId === "talk_ducking"
            ? hasRealSpeechRanges
              ? `声区間 ${speechRanges.length} 件から自動ダッキングを生成しました`
              : "声クリップ未配置のためサンプル声区間から生成しました"
            : null,
          "ok",
        );
      },
    });
  };

  const handleGenerateAutoDucking = () => {
    if (disabled || !acquireOpLock("autoDucking", "generate")) return;
    const ranges = hasRealSpeechRanges
      ? speechRanges
      : buildFallbackSpeechSampleRanges(safeDurationMs);
    const nextPoints = generateAutoDuckingCurve(ranges, safeDurationMs, resolvedDuckingOptions);
    const nextSel = nextPoints[1] ?? nextPoints[0] ?? null;
    executeVolumeMutation(nextPoints, true, {
      recordHistory: true,
      nextSelectedId: nextSel?.id ?? null,
      resetDraftsForPt: nextSel,
      errorFallback: "自動ダッキング曲線の生成に失敗しました",
      onSuccess: () => {
        setNoticeSafe(
          hasRealSpeechRanges
            ? `タイムラインの声区間 (${speechRanges.length}件) から自動ダッキング生成済み`
            : "声クリップ未配置のためサンプル声区間から生成しました",
          "ok",
        );
      },
    });
  };

  const activeLaneEnabled = laneMode === "volume" ? volumeEnabled : effectivePanLane.enabled;

  const effectiveSlotA = slotA ?? currentSnapshot;
  const effectiveSlotB = slotB ?? currentSnapshot;
  const abDiffCount = useMemo(
    () => countAudioAutomationDiffs(effectiveSlotA, effectiveSlotB),
    [effectiveSlotA, effectiveSlotB],
  );
  const filteredRecipes = useMemo(
    () => filterAndSortAudioRecipes(customRecipes, effectiveRecipeSearchQuery),
    [customRecipes, effectiveRecipeSearchQuery],
  );
  const filteredRecipeRenderKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return filteredRecipes.map((recipe) => {
      const count = (seen.get(recipe.name) ?? 0) + 1;
      seen.set(recipe.name, count);
      return count === 1 ? recipe.name : `${recipe.name}#dup${count}`;
    });
  }, [filteredRecipes]);
  const speechRangeRenderKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return displaySpeechRanges.map((range) => {
      const base = `speech-${range.startMs}-${range.endMs}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return count === 1 ? base : `${base}#dup${count}`;
    });
  }, [displaySpeechRanges]);
  const timeTickRenderKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return timeTicks.map((tick) => {
      const base = `time-${tick.timeMs}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return count === 1 ? base : `${base}#dup${count}`;
    });
  }, [timeTicks]);
  const volumePointRenderKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return normalizedVolumePoints.map((pt) => {
      const count = (seen.get(pt.id) ?? 0) + 1;
      seen.set(pt.id, count);
      return count === 1 ? pt.id : `${pt.id}#dup${count}`;
    });
  }, [normalizedVolumePoints]);

  const applySnapshot = (
    snap: AudioAutomationSnapshot,
    options?: {
      recordHist?: boolean;
      nextHistoryPast?: readonly AudioAutomationSnapshot[];
      nextHistoryFuture?: readonly AudioAutomationSnapshot[];
      nextAb?: {
        slot: "A" | "B";
        a: AudioAutomationSnapshot | null;
        b: AudioAutomationSnapshot | null;
      };
      onSuccess?: () => void;
      errorFallback?: string;
    },
  ): boolean => {
    const prevPast = historyPastRef.current;
    const prevFuture = historyFutureRef.current;
    const prevAbSlot = abSlotRef.current;
    const prevSlotA = slotARef.current;
    const prevSlotB = slotBRef.current;
    const prevDucking = internalDuckingRef.current;
    const prevSel = selectedPointIdRef.current;
    const prevVolPoints = committedVolumePoints.map((p) => ({ ...p }));
    const prevVolEnabled = volumeEnabled;
    const prevPanLane: AutomationLane = {
      enabled: effectivePanLane.enabled,
      points: effectivePanLane.points.map((p) => ({ timeMs: p.timeMs, value: p.value })),
    };

    const recordHist = options?.recordHist ?? true;
    const targetPast =
      options?.nextHistoryPast ??
      (recordHist
        ? [...prevPast, latestSnapshotRef.current].slice(-AUDIO_AUTOMATION_HISTORY_LIMIT)
        : prevPast);
    const targetFuture = options?.nextHistoryFuture ?? (recordHist ? [] : prevFuture);

    setHistorySynced(targetPast, targetFuture);
    if (options?.nextAb) {
      setAbSynced(options.nextAb.slot, options.nextAb.a, options.nextAb.b);
    }
    const nextVol = materializeVolumePoints(snap.volumePoints, safeDurationMs);
    const nextSel = nextVol[0] ?? null;

    let volumeCommitted = false;
    let panCommitted = false;
    try {
      latestOnVolumeChangeRef.current(nextVol, snap.volumeEnabled, { immediate: true });
      volumeCommitted = true;
      if (latestOnPanLaneChangeRef.current) {
        latestOnPanLaneChangeRef.current({
          enabled: snap.panEnabled,
          points: snap.panPoints.map((p) => ({ timeMs: p.timeMs, value: p.value })),
        });
        panCommitted = true;
      }
      if (!controlledDuckingOptions) {
        internalDuckingRef.current = snap.duckingOptions;
        setInternalDuckingOptions(snap.duckingOptions);
      }
      latestOnDuckingOptionsChangeRef.current?.(snap.duckingOptions);
      setSelectedPointIdSynced(nextSel?.id ?? null);
      clearPointDraftErrors(nextSel);
      options?.onSuccess?.();
      return true;
    } catch (err) {
      // Compensate already-succeeded parent callbacks to prevent torn state across volume/pan/ducking
      if (panCommitted && latestOnPanLaneChangeRef.current) {
        try {
          latestOnPanLaneChangeRef.current(prevPanLane);
        } catch {
          // Ignore secondary rollback callback failure
        }
      }
      if (volumeCommitted) {
        try {
          latestOnVolumeChangeRef.current(prevVolPoints, prevVolEnabled, { immediate: true });
        } catch {
          // Ignore secondary rollback callback failure
        }
      }
      setHistorySynced(prevPast, prevFuture);
      setAbSynced(prevAbSlot, prevSlotA, prevSlotB);
      setSelectedPointIdSynced(prevSel);
      if (!controlledDuckingOptions) {
        internalDuckingRef.current = prevDucking;
        setInternalDuckingOptions(prevDucking);
      }
      setNoticeSafe(
        formatErrorMessage(
          err,
          options?.errorFallback ?? "設定の適用途中で失敗したため履歴を直前状態へ戻しました",
        ),
        "error",
      );
      return false;
    }
  };

  const handleUndo = () => {
    const prevPast = historyPastRef.current;
    const prevFuture = historyFutureRef.current;
    if (disabled || prevPast.length === 0 || !acquireOpLock("undo", "panel")) return;
    const prevSnap = prevPast[prevPast.length - 1];
    const nextPast = prevPast.slice(0, -1);
    const nextFuture = [latestSnapshotRef.current, ...prevFuture].slice(
      0,
      AUDIO_AUTOMATION_HISTORY_LIMIT,
    );
    applySnapshot(prevSnap, {
      recordHist: false,
      nextHistoryPast: nextPast,
      nextHistoryFuture: nextFuture,
      errorFallback: "元に戻す処理に失敗しました",
      onSuccess: () => {
        setNoticeSafe(`1手戻しました（残り ${nextPast.length} 手）`, "ok");
      },
    });
  };

  const handleRedo = () => {
    const prevPast = historyPastRef.current;
    const prevFuture = historyFutureRef.current;
    if (disabled || prevFuture.length === 0 || !acquireOpLock("redo", "panel")) return;
    const nextSnap = prevFuture[0];
    const nextPast = [...prevPast, latestSnapshotRef.current].slice(
      -AUDIO_AUTOMATION_HISTORY_LIMIT,
    );
    const nextFuture = prevFuture.slice(1);
    applySnapshot(nextSnap, {
      recordHist: false,
      nextHistoryPast: nextPast,
      nextHistoryFuture: nextFuture,
      errorFallback: "やり直し処理に失敗しました",
      onSuccess: () => {
        setNoticeSafe(`1手やり直しました（残り ${nextFuture.length} 手）`, "ok");
      },
    });
  };

  const handleSwitchAbSlot = (target: "A" | "B") => {
    if (disabled || abSlotRef.current === target || !acquireOpLock("abSwitch", target)) return;
    const curA = slotARef.current ?? latestSnapshotRef.current;
    const curB = slotBRef.current ?? latestSnapshotRef.current;
    const nextA = abSlotRef.current === "A" ? latestSnapshotRef.current : curA;
    const nextB = abSlotRef.current === "B" ? latestSnapshotRef.current : curB;
    applySnapshot(target === "A" ? nextA : nextB, {
      recordHist: true,
      nextAb: { slot: target, a: nextA, b: nextB },
      errorFallback: `案${target}への切り替えに失敗しました`,
      onSuccess: () => {
        setNoticeSafe(
          `比較案「案${target}」へ切り替えました（差分 ${countAudioAutomationDiffs(nextA, nextB)}項目）`,
          "ok",
        );
      },
    });
  };

  const handleCopySettings = () => {
    if (disabled || !acquireOpLock("copy", "settings")) return;
    try {
      saveAudioAutomationClipboard(latestSnapshotRef.current);
      setNoticeSafe(
        "現在の曲線・自動ダッキング設定をコピーしました（別トラックへ貼付可能）。",
        "ok",
      );
    } catch (err) {
      releaseOpLock("copy", "settings");
      setNoticeSafe(formatErrorMessage(err, "設定のコピーに失敗しました"), "error");
    }
  };

  const handlePasteSettings = () => {
    if (disabled || !acquireOpLock("paste", "settings")) return;
    const clip = loadAudioAutomationClipboard(safeDurationMs);
    if (!clip) {
      setNoticeSafe("先に「コピー」で曲線・自動ダッキング設定を控えてください。", "error");
      return;
    }
    applySnapshot(clip, {
      recordHist: true,
      errorFallback: "設定の貼り付けに失敗しました",
      onSuccess: () => {
        setNoticeSafe("コピー済みの曲線・自動ダッキング設定を貼り付けました。", "ok");
      },
    });
  };

  const commitRecipesPersistence = (
    prevRaw: string | null | undefined,
    prevRecipes: readonly AudioAutomationRecipe[],
    nextRecipes: readonly AudioAutomationRecipe[],
    successTone: "success" | "warning",
    successMessage: string,
    onSuccess?: () => void,
    target?: "recipe" | "share",
  ): boolean => {
    try {
      saveCustomAudioRecipes(nextRecipes);
    } catch {
      // Fall through to verification rollback
    }
    if (!verifyPersistedAudioRecipes(nextRecipes)) {
      restoreRawStoredRecipes(prevRaw);
      setCustomRecipesSynced(prevRecipes);
      const errMsg = "保存先への書き込みに失敗したため直前の状態へ戻しました。";
      if (target === "share") setShareFeedback({ tone: "danger", message: errMsg });
      else setRecipeFeedback({ tone: "danger", message: errMsg });
      return false;
    }
    setCustomRecipesSynced(nextRecipes);
    onSuccess?.();
    if (target === "share") setShareFeedback({ tone: successTone, message: successMessage });
    else setRecipeFeedback({ tone: successTone, message: successMessage });
    return true;
  };

  const handleSaveRecipe = () => {
    if (disabled || !acquireOpLock("saveRecipe", "form")) return;
    const nameErr = validateRecipeTextDraft(
      recipeNameDraft,
      MAX_RECIPE_NAME_UTF16,
      "レシピ名",
      false,
    );
    const noteErr = validateRecipeTextDraft(
      recipeNoteDraft,
      MAX_RECIPE_NOTE_UTF16,
      "用途メモ",
      true,
    );
    setRecipeNameError(nameErr);
    setRecipeNoteError(noteErr);
    if (nameErr || noteErr) {
      setRecipeFeedback({
        tone: "danger",
        message: nameErr ?? noteErr ?? "入力内容を確認してください。",
      });
      return;
    }
    const prevRecipes = customRecipesRef.current;
    const prevRaw = readRawStoredRecipes();
    const res = upsertCustomAudioRecipe(prevRecipes, {
      name: recipeNameDraft,
      note: recipeNoteDraft,
      snapshot: latestSnapshotRef.current,
    });
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    commitRecipesPersistence(
      prevRaw,
      prevRecipes,
      res.recipes,
      "success",
      res.messageJa,
      () => {
        setRecipeNameDraft("");
        setRecipeNoteDraft("");
        recipeNameOriginRef.current = "";
        recipeNoteOriginRef.current = "";
        setRecipeNameError(null);
        setRecipeNoteError(null);
      },
      "recipe",
    );
  };

  const handleToggleFavorite = (name: string) => {
    if (disabled || !acquireOpLock("toggleFavorite", name)) return;
    const prevRecipes = customRecipesRef.current;
    const prevRaw = readRawStoredRecipes();
    const res = toggleFavoriteAudioRecipe(prevRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    commitRecipesPersistence(
      prevRaw,
      prevRecipes,
      res.recipes,
      "success",
      res.messageJa,
      undefined,
      "recipe",
    );
  };

  const handleDeleteRecipe = (name: string) => {
    if (disabled || !acquireOpLock("deleteRecipe", name)) return;
    const prevRecipes = customRecipesRef.current;
    const prevRaw = readRawStoredRecipes();
    const res = deleteCustomAudioRecipe(prevRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    commitRecipesPersistence(
      prevRaw,
      prevRecipes,
      res.recipes,
      "success",
      res.messageJa,
      undefined,
      "recipe",
    );
  };

  const handleGenerateExport = (fmt: AudioAutomationExportFormat) => {
    if (disabled || !acquireOpLock("export", fmt)) return;
    const payload = buildAudioAutomationExportPayload({
      activeSlotLabel: abSlotRef.current === "A" ? "案A" : "案B",
      durationMs: safeDurationMs,
      snapshot: latestSnapshotRef.current,
      customRecipes: customRecipesRef.current,
    });
    const text = exportAudioAutomationByFormat(payload, fmt);
    setShareText(text);
    shareTextOriginRef.current = text;
    setShareError(null);
    const label = fmt === "csv" ? "CSV（UTF-8 BOM付）" : fmt === "json" ? "JSON" : "Markdown";
    setShareFeedback({
      tone: "success",
      message: `${label} 形式で書き出しました（内部ID・絶対パス非露出）。`,
    });
  };

  const handleCopyShareText = async () => {
    if (disabled || !acquireOpLock("copyShare", "share")) return;
    if (!shareText.trim()) {
      const msg = "先に「書出」を実行してください。";
      setShareError(msg);
      setShareFeedback({ tone: "danger", message: msg });
      return;
    }
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      if (isMountedRef.current) {
        setShareFeedback({
          tone: "danger",
          message:
            "この環境はクリップボード複製に対応していません。欄から選択してコピーしてください。",
        });
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(shareText);
      if (isMountedRef.current) {
        setShareFeedback({ tone: "success", message: "出力内容をコピーしました。" });
      }
    } catch {
      if (isMountedRef.current) {
        setShareFeedback({
          tone: "danger",
          message: "クリップボードへのコピーに失敗しました。欄から選択してコピーしてください。",
        });
      }
    } finally {
      releaseOpLock("copyShare", "share");
    }
  };

  const handleDownloadShareText = () => {
    if (disabled || !acquireOpLock("downloadShare", exportFormat)) return;
    if (!shareText.trim()) {
      const msg = "先に「書出」を実行してください。";
      setShareError(msg);
      setShareFeedback({ tone: "danger", message: msg });
      return;
    }
    if (
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function" ||
      typeof document === "undefined"
    ) {
      setShareFeedback({
        tone: "danger",
        message: "この環境ではファイル保存に対応していません。",
      });
      return;
    }
    let objectUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const ext = exportFormat === "csv" ? "csv" : exportFormat === "json" ? "json" : "md";
      const mime =
        exportFormat === "csv"
          ? "text/csv;charset=utf-8"
          : exportFormat === "json"
            ? "application/json;charset=utf-8"
            : "text/markdown;charset=utf-8";
      const blob = new Blob([shareText], { type: mime });
      objectUrl = URL.createObjectURL(blob);
      pendingObjectUrlsRef.current.add(objectUrl);
      anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `shitateya-audio-automation.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      setShareFeedback({ tone: "success", message: `ファイルを保存しました（.${ext}）。` });
    } catch (err) {
      setShareFeedback({
        tone: "danger",
        message: formatErrorMessage(err, "ファイルの保存に失敗しました"),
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
      releaseOpLock("downloadShare", exportFormat);
    }
  };

  const handleImportJson = () => {
    if (disabled || !acquireOpLock("importJson", "share")) return;
    const strictErr = validateAudioShareJsonStrict(shareText);
    if (strictErr) {
      setShareError(strictErr);
      setShareFeedback({ tone: "danger", message: strictErr });
      return;
    }
    const prevRecipes = customRecipesRef.current;
    const prevRaw = readRawStoredRecipes();
    const res = importAudioAutomationJson(shareText, prevRecipes, importPolicy, safeDurationMs);
    if (!res.ok) {
      setShareError(res.messageJa);
      setShareFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    const ok = commitRecipesPersistence(
      prevRaw,
      prevRecipes,
      res.recipes,
      res.adjustedCount > 0 || res.protectedCount > 0 ? "warning" : "success",
      res.messageJa,
      () => {
        setShareError(null);
        shareTextOriginRef.current = shareText;
      },
      "share",
    );
    if (!ok) {
      setShareError("保存先への書き込みに失敗したため取り込みを中止しました。");
    }
  };

  const handleToggleActiveLane = () => {
    if (disabled || !acquireOpLock("toggleLane", laneMode)) return;
    if (laneMode === "volume") {
      executeVolumeMutation(normalizedVolumePoints, !volumeEnabled, {
        recordHistory: true,
        errorFallback: "音量オートメーション有効切替に失敗しました",
      });
      return;
    }
    if (!latestOnPanLaneChangeRef.current) return;
    const { prevPast, prevFuture } = pushHistoryValues();
    try {
      latestOnPanLaneChangeRef.current({
        ...effectivePanLane,
        enabled: !effectivePanLane.enabled,
      });
    } catch (err) {
      setHistorySynced(prevPast, prevFuture);
      setNoticeSafe(formatErrorMessage(err, "パン有効切替に失敗しました"), "error");
    }
  };

  const handleApplyPanPreset = (shape: "flat" | "sweep") => {
    if (disabled || !acquireOpLock("panPreset", shape)) return;
    const nextLane: AutomationLane = {
      enabled: shape === "sweep",
      points: buildPanPresetPoints(shape, safeDurationMs),
    };
    if (arePanLanesEqual(effectivePanLane, nextLane)) return;
    if (!latestOnPanLaneChangeRef.current) return;
    const { prevPast, prevFuture } = pushHistoryValues();
    try {
      latestOnPanLaneChangeRef.current(nextLane);
    } catch (err) {
      setHistorySynced(prevPast, prevFuture);
      setNoticeSafe(formatErrorMessage(err, "パン設定の適用に失敗しました"), "error");
    }
  };

  return (
    <section
      aria-label="音量オートメーション＆自動ダッキング"
      data-testid="audio-automation-envelope-panel"
      data-automation-lane={laneMode}
      data-volume-automation-enabled={volumeEnabled ? "true" : "false"}
      data-point-count={normalizedVolumePoints.length}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Waves className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="text-[10px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
            音量オートメーション＆自動ダッキング
          </span>
          <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-secondary)] sm:inline">
            オートメーション曲線
          </span>

          <div
            role="tablist"
            aria-label="オートメーション種別"
            className="ml-0.5 flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              disabled={disabled}
              aria-selected={laneMode === "volume"}
              onClick={() => setLaneMode("volume")}
              onKeyDown={handleButtonKeyDown}
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                laneMode === "volume"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              } ${DISABLED_CONTROL_CLASS}`}
            >
              音量 (dB)
            </button>
            <button
              type="button"
              role="tab"
              disabled={disabled}
              aria-selected={laneMode === "pan"}
              onClick={() => setLaneMode("pan")}
              onKeyDown={handleButtonKeyDown}
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                laneMode === "pan"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              } ${DISABLED_CONTROL_CLASS}`}
            >
              パン (L/R)
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            data-testid="automation-point-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            キーフレーム {normalizedVolumePoints.length} 点
          </span>
          <button
            type="button"
            data-testid="automation-lane-toggle"
            aria-label={`${laneMode === "volume" ? "音量" : "パン"}オートメーション有効切替`}
            aria-pressed={activeLaneEnabled}
            disabled={disabled}
            onClick={handleToggleActiveLane}
            onKeyDown={handleButtonKeyDown}
            className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold ${
              activeLaneEnabled
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
          >
            <Power className="h-2.5 w-2.5" />
            <span>{activeLaneEnabled ? "有効" : "無効"}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="space-y-2 p-2">
        {/* Compact Operations Bar: Undo/Redo, A/B Compare, Copy/Paste, Recipes, Share */}
        <div
          data-testid="automation-ops-bar"
          className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px]"
        >
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="automation-undo-btn"
              disabled={disabled || historyPast.length === 0}
              onClick={handleUndo}
              onKeyDown={handleButtonKeyDown}
              className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="automation-redo-btn"
              disabled={disabled || historyFuture.length === 0}
              onClick={handleRedo}
              onKeyDown={handleButtonKeyDown}
              className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              <span>やり直す</span>
            </button>
            <span
              data-testid="automation-history-count"
              className="font-timecode shrink-0 whitespace-nowrap text-[var(--text-secondary)]"
            >
              {historyPast.length}/{AUDIO_AUTOMATION_HISTORY_LIMIT}
            </span>
            <fieldset
              aria-label="二案比較"
              className="m-0 ml-0.5 flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
            >
              <button
                type="button"
                data-testid="automation-ab-a-btn"
                disabled={disabled}
                onClick={() => handleSwitchAbSlot("A")}
                onKeyDown={handleButtonKeyDown}
                className={`h-[16px] whitespace-nowrap rounded-[2px] px-1.5 font-semibold disabled:opacity-100 ${
                  abSlot === "A"
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                } ${DISABLED_CONTROL_CLASS}`}
              >
                案A
              </button>
              <button
                type="button"
                data-testid="automation-ab-b-btn"
                disabled={disabled}
                onClick={() => handleSwitchAbSlot("B")}
                onKeyDown={handleButtonKeyDown}
                className={`h-[16px] whitespace-nowrap rounded-[2px] px-1.5 font-semibold disabled:opacity-100 ${
                  abSlot === "B"
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                } ${DISABLED_CONTROL_CLASS}`}
              >
                案B
              </button>
            </fieldset>
            <span
              data-testid="automation-ab-diff-badge"
              className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] font-timecode font-semibold ${
                abDiffCount > 0
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              差分 {abDiffCount}項目
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="automation-copy-btn"
              disabled={disabled}
              onClick={handleCopySettings}
              onKeyDown={handleButtonKeyDown}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="automation-paste-btn"
              disabled={disabled}
              onClick={handlePasteSettings}
              onKeyDown={handleButtonKeyDown}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
              <span>貼付</span>
            </button>
            <button
              type="button"
              data-testid="automation-recipes-toggle-btn"
              disabled={disabled}
              aria-expanded={recipesOpen}
              onClick={() => setRecipesOpen((prev) => !prev)}
              onKeyDown={handleButtonKeyDown}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 font-semibold ${
                recipesOpen
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              } ${DISABLED_CONTROL_CLASS}`}
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>レシピ ({customRecipes.length})</span>
            </button>
            <button
              type="button"
              data-testid="automation-share-toggle-btn"
              disabled={disabled}
              aria-expanded={shareOpen}
              onClick={() => setShareOpen((prev) => !prev)}
              onKeyDown={handleButtonKeyDown}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 font-semibold ${
                shareOpen
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              } ${DISABLED_CONTROL_CLASS}`}
            >
              <Share2 className="h-2.5 w-2.5 shrink-0" />
              <span>共有</span>
            </button>
          </div>
        </div>

        {/* Collapsible Custom Recipes Drawer */}
        {recipesOpen && (
          <div
            data-testid="automation-recipes-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-semibold text-[var(--text-primary)]">
                独自レシピ（既定4種カーブ保護）
              </span>
              <div className="flex w-full min-w-0 flex-wrap items-center gap-1 sm:w-auto">
                <div className="relative flex min-w-0 flex-1 items-center sm:flex-none">
                  <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
                  <input
                    id={`${baseId}-recipe-search`}
                    type="text"
                    disabled={disabled}
                    data-testid="automation-recipe-search-input"
                    aria-label="レシピ名・メモで検索"
                    aria-invalid={recipeSearchError ? "true" : undefined}
                    aria-errormessage={
                      recipeSearchError ? `${baseId}-recipe-search-err` : undefined
                    }
                    value={recipeSearchQuery}
                    onFocus={() => {
                      if (recipeSearchError === null)
                        recipeSearchOriginRef.current = recipeSearchQuery;
                      focusedEscapeHandlerRef.current = () => {
                        if (recipeSearchError !== null || recipeSearchQuery.length > 0) {
                          skipNextRecipeSearchBlurRef.current = true;
                          setRecipeSearchQuery(recipeSearchOriginRef.current);
                          setEffectiveRecipeSearchQuery(recipeSearchOriginRef.current);
                          setRecipeSearchError(null);
                          if (typeof document !== "undefined") {
                            (document.activeElement as { blur?: () => void } | null)?.blur?.();
                          }
                          return true;
                        }
                        return false;
                      };
                    }}
                    onBlur={() => {
                      focusedEscapeHandlerRef.current = null;
                      if (skipNextRecipeSearchBlurRef.current) {
                        skipNextRecipeSearchBlurRef.current = false;
                      }
                    }}
                    onKeyDown={(e) => handleRecipeTextKeyDown("search", e)}
                    onChange={(e) => {
                      const v = e.target.value;
                      setRecipeSearchQuery(v);
                      const err = validateRecipeTextDraft(
                        v,
                        MAX_RECIPE_SEARCH_UTF16,
                        "検索語",
                        true,
                      );
                      setRecipeSearchError(err);
                      if (!err) {
                        setEffectiveRecipeSearchQuery(v);
                        recipeSearchOriginRef.current = v;
                      }
                    }}
                    placeholder="名前・メモ検索"
                    className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[132px] ${
                      recipeSearchError
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)]"
                    } ${DISABLED_CONTROL_CLASS}`}
                  />
                </div>
                {recipeSearchQuery && (
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid="automation-recipe-search-clear-btn"
                    onClick={() => {
                      setRecipeSearchQuery("");
                      setEffectiveRecipeSearchQuery("");
                      setRecipeSearchError(null);
                      recipeSearchOriginRef.current = "";
                    }}
                    onKeyDown={handleButtonKeyDown}
                    className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    解除
                  </button>
                )}
                <span
                  data-testid="automation-recipe-match-count"
                  className="font-timecode whitespace-nowrap text-[var(--text-secondary)]"
                >
                  表示 {filteredRecipes.length}/{customRecipes.length}
                </span>
              </div>
            </div>
            {recipeSearchError && (
              <div
                id={`${baseId}-recipe-search-err`}
                role="alert"
                data-testid="automation-recipe-search-error"
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)]"
              >
                {recipeSearchError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                id={`${baseId}-recipe-name`}
                type="text"
                disabled={disabled}
                data-testid="automation-recipe-name-input"
                aria-label="保存するレシピ名"
                aria-invalid={recipeNameError ? "true" : undefined}
                aria-errormessage={recipeNameError ? `${baseId}-recipe-name-err` : undefined}
                value={recipeNameDraft}
                onFocus={() => {
                  if (recipeNameError === null) recipeNameOriginRef.current = recipeNameDraft;
                  focusedEscapeHandlerRef.current = () => {
                    if (recipeNameError !== null || recipeNameDraft.length > 0) {
                      skipNextRecipeNameBlurRef.current = true;
                      setRecipeNameDraft(recipeNameOriginRef.current);
                      setRecipeNameError(null);
                      if (typeof document !== "undefined") {
                        (document.activeElement as { blur?: () => void } | null)?.blur?.();
                      }
                      return true;
                    }
                    return false;
                  };
                }}
                onBlur={() => {
                  focusedEscapeHandlerRef.current = null;
                  if (skipNextRecipeNameBlurRef.current) {
                    skipNextRecipeNameBlurRef.current = false;
                    return;
                  }
                  if (recipeNameError !== null) {
                    setRecipeNameError(
                      validateRecipeTextDraft(
                        recipeNameDraft,
                        MAX_RECIPE_NAME_UTF16,
                        "レシピ名",
                        true,
                      ),
                    );
                  }
                }}
                onKeyDown={(e) => handleRecipeTextKeyDown("name", e)}
                onChange={(e) => {
                  const v = e.target.value;
                  setRecipeNameDraft(v);
                  setRecipeNameError(
                    validateRecipeTextDraft(v, MAX_RECIPE_NAME_UTF16, "レシピ名", true),
                  );
                }}
                placeholder="レシピ名（例: 対談BGM控えめ）"
                className={`h-[24px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[180px] ${
                  recipeNameError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                } ${DISABLED_CONTROL_CLASS}`}
              />
              <input
                id={`${baseId}-recipe-note`}
                type="text"
                disabled={disabled}
                data-testid="automation-recipe-note-input"
                aria-label="レシピのメモ"
                aria-invalid={recipeNoteError ? "true" : undefined}
                aria-errormessage={recipeNoteError ? `${baseId}-recipe-note-err` : undefined}
                value={recipeNoteDraft}
                onFocus={() => {
                  if (recipeNoteError === null) recipeNoteOriginRef.current = recipeNoteDraft;
                  focusedEscapeHandlerRef.current = () => {
                    if (recipeNoteError !== null || recipeNoteDraft.length > 0) {
                      skipNextRecipeNoteBlurRef.current = true;
                      setRecipeNoteDraft(recipeNoteOriginRef.current);
                      setRecipeNoteError(null);
                      if (typeof document !== "undefined") {
                        (document.activeElement as { blur?: () => void } | null)?.blur?.();
                      }
                      return true;
                    }
                    return false;
                  };
                }}
                onBlur={() => {
                  focusedEscapeHandlerRef.current = null;
                  if (skipNextRecipeNoteBlurRef.current) {
                    skipNextRecipeNoteBlurRef.current = false;
                    return;
                  }
                  if (recipeNoteError !== null) {
                    setRecipeNoteError(
                      validateRecipeTextDraft(
                        recipeNoteDraft,
                        MAX_RECIPE_NOTE_UTF16,
                        "用途メモ",
                        true,
                      ),
                    );
                  }
                }}
                onKeyDown={(e) => handleRecipeTextKeyDown("note", e)}
                onChange={(e) => {
                  const v = e.target.value;
                  setRecipeNoteDraft(v);
                  setRecipeNoteError(
                    validateRecipeTextDraft(v, MAX_RECIPE_NOTE_UTF16, "用途メモ", true),
                  );
                }}
                placeholder="用途メモ（任意）"
                className={`h-[24px] w-full min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-auto sm:min-w-[140px] ${
                  recipeNoteError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                } ${DISABLED_CONTROL_CLASS}`}
              />
              <button
                type="button"
                disabled={disabled || recipeNameError !== null || recipeNoteError !== null}
                data-testid="automation-recipe-save-btn"
                onClick={handleSaveRecipe}
                onKeyDown={handleButtonKeyDown}
                className={`flex h-[24px] w-full shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-2 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] sm:w-auto ${DISABLED_CONTROL_CLASS}`}
              >
                <Bookmark className="h-3 w-3 shrink-0" />
                <span>保存</span>
              </button>
            </div>
            {recipeNameError && (
              <div
                id={`${baseId}-recipe-name-err`}
                role="alert"
                data-testid="automation-recipe-name-error"
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)]"
              >
                {recipeNameError}
              </div>
            )}
            {recipeNoteError && (
              <div
                id={`${baseId}-recipe-note-err`}
                role="alert"
                data-testid="automation-recipe-note-error"
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)]"
              >
                {recipeNoteError}
              </div>
            )}

            {recipeFeedback && (
              <div
                role={recipeFeedback.tone === "danger" ? "alert" : "status"}
                data-testid="automation-recipe-feedback"
                className={`rounded-[2px] border px-2 py-1 font-medium ${
                  recipeFeedback.tone === "success"
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : recipeFeedback.tone === "warning"
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                }`}
              >
                {recipeFeedback.message}
              </div>
            )}

            {filteredRecipes.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-center text-[var(--text-secondary)]">
                独自レシピはありません。現在の曲線・自動ダッキング設定を保存できます。
              </div>
            ) : (
              <div className="grid max-h-[140px] grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
                {filteredRecipes.map((recipe, idx) => (
                  <div
                    key={filteredRecipeRenderKeys[idx]}
                    data-testid="automation-recipe-card"
                    className="flex flex-col justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1">
                        {recipe.favorite && (
                          <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0 font-semibold text-[var(--tone-amber-fg)]">
                            ★ 固定
                          </span>
                        )}
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {recipe.name}
                        </span>
                      </div>
                      {recipe.note && (
                        <div className="truncate text-[var(--text-secondary)]">{recipe.note}</div>
                      )}
                      <div className="font-timecode text-[var(--text-secondary)]">
                        {formatDuckingSummary(recipe.snapshot.duckingOptions)}
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="automation-recipe-fav-btn"
                        onClick={() => handleToggleFavorite(recipe.name)}
                        onKeyDown={handleButtonKeyDown}
                        className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                      >
                        <Star className="h-2.5 w-2.5 shrink-0" />
                        <span>{recipe.favorite ? "解除" : "★固定"}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="automation-recipe-apply-btn"
                        disabled={disabled}
                        onClick={() => {
                          if (!acquireOpLock("applyRecipe", recipe.name)) return;
                          applySnapshot(recipe.snapshot, {
                            recordHist: true,
                            errorFallback: `「${recipe.name}」の適用に失敗しました`,
                            onSuccess: () => {
                              setRecipeFeedback({
                                tone: "success",
                                message: `「${recipe.name}」を適用しました。`,
                              });
                            },
                          });
                        }}
                        onKeyDown={handleButtonKeyDown}
                        className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                      >
                        <Check className="h-2.5 w-2.5 shrink-0" />
                        <span>適用</span>
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="automation-recipe-delete-btn"
                        onClick={() => handleDeleteRecipe(recipe.name)}
                        onKeyDown={handleButtonKeyDown}
                        className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLASS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5 shrink-0" />
                        <span>削除</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Collapsible 3-Format Queue Sheet & Recipe Pack Share Drawer */}
        {shareOpen && (
          <div
            data-testid="automation-share-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-[var(--text-primary)]">
                  キューシート・レシピ共有（内部ID非露出）
                </span>
                <div
                  role="tablist"
                  aria-label="書き出し形式"
                  className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
                >
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      role="tab"
                      disabled={disabled}
                      aria-selected={exportFormat === fmt.id}
                      data-testid={`automation-export-format-${fmt.id}`}
                      onClick={() => setExportFormat(fmt.id)}
                      onKeyDown={handleButtonKeyDown}
                      className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 font-semibold ${
                        exportFormat === fmt.id
                          ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_CONTROL_CLASS}`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1 text-[var(--text-secondary)]">
                  <span>重複時の扱い</span>
                  <select
                    disabled={disabled}
                    data-testid="automation-import-policy-select"
                    value={importPolicy}
                    onChange={(e) =>
                      setImportPolicy(e.target.value as AudioAutomationDuplicatePolicy)
                    }
                    className={`h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="automation-export-generate-btn"
                  onClick={() => handleGenerateExport(exportFormat)}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>書出</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="automation-export-copy-btn"
                  onClick={() => void handleCopyShareText()}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="automation-export-download-btn"
                  onClick={handleDownloadShareText}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>DL</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="automation-import-json-btn"
                  onClick={handleImportJson}
                  onKeyDown={handleButtonKeyDown}
                  className={`flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  <span>読込</span>
                </button>
              </div>
            </div>
            <textarea
              id={`${baseId}-share-text`}
              disabled={disabled}
              data-testid="automation-share-textarea"
              aria-label="音量指示表とレシピパックの入出力内容"
              aria-invalid={shareError ? "true" : undefined}
              aria-errormessage={shareError ? `${baseId}-share-err` : undefined}
              rows={4}
              value={shareText}
              onFocus={() => {
                if (shareError === null) shareTextOriginRef.current = shareText;
                focusedEscapeHandlerRef.current = () => {
                  if (shareError !== null) {
                    setShareText(shareTextOriginRef.current);
                    setShareError(null);
                    if (typeof document !== "undefined") {
                      (document.activeElement as { blur?: () => void } | null)?.blur?.();
                    }
                    return true;
                  }
                  return false;
                };
              }}
              onBlur={() => {
                focusedEscapeHandlerRef.current = null;
              }}
              onChange={(e) => {
                setShareText(e.target.value);
                if (shareError !== null) setShareError(null);
              }}
              onKeyDown={handleShareTextareaKeyDown}
              placeholder="「書出」で生成。JSONを貼って「読込」で安全取込。"
              className={`w-full rounded-[2px] border bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${
                shareError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
              } ${DISABLED_CONTROL_CLASS}`}
            />
            {shareError && (
              <div
                id={`${baseId}-share-err`}
                role="alert"
                data-testid="automation-share-error"
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 font-medium text-[var(--btn-danger-fg)]"
              >
                {shareError}
              </div>
            )}
            {shareFeedback && shareFeedback.message !== shareError && (
              <div
                role={shareFeedback.tone === "danger" ? "alert" : "status"}
                data-testid="automation-share-feedback"
                className={`rounded-[2px] border px-2 py-1 font-medium ${
                  shareFeedback.tone === "success"
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : shareFeedback.tone === "warning"
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                }`}
              >
                {shareFeedback.message}
              </div>
            )}
          </div>
        )}

        {/* Interactive SVG Curve Canvas */}
        <div className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1 px-1 text-[10px] text-[var(--text-secondary)]">
            <span>
              {laneMode === "volume"
                ? "グラフをクリックで点を追加・ドラッグで時刻と音量(dB)を調整"
                : "左右パン (L/R) の時間変化カーブ"}
            </span>
            {laneMode === "volume" && selectedPoint && (
              <span
                data-testid="automation-selected-readout"
                className="font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                選択点 #{selectedPointIndex + 1}: {(selectedPoint.timeMs / 1_000).toFixed(2)}秒 /{" "}
                <strong className="text-[var(--status-ok)]">
                  {formatSignedDb(selectedPoint.gainDb, 1)}
                </strong>
              </span>
            )}
          </div>

          <svg
            ref={svgRef}
            data-testid="fairlight-automation-svg"
            viewBox={`0 0 ${ENVELOPE_SVG_WIDTH} ${ENVELOPE_SVG_HEIGHT}`}
            role="img"
            aria-label={`${laneMode === "volume" ? "音量" : "パン"}オートメーションカーブエディタ`}
            onPointerDown={handleSvgPointerDown}
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            onPointerCancel={handleSvgPointerCancel}
            onLostPointerCapture={handleSvgPointerCancel}
            style={{ aspectRatio: `${ENVELOPE_SVG_WIDTH} / ${ENVELOPE_SVG_HEIGHT}` }}
            className={`block h-auto max-h-[170px] w-full rounded-[2px] select-none ${
              laneMode === "volume" && !disabled ? "cursor-crosshair" : "cursor-default"
            }`}
          >
            {/* Theme-adaptive instrument face for crisp contrast in both Dark & Light themes */}
            <rect
              x={0}
              y={0}
              width={ENVELOPE_SVG_WIDTH}
              height={ENVELOPE_SVG_HEIGHT}
              fill="var(--bg-panel)"
            />

            {/* Plot background */}
            <rect
              x={ENVELOPE_PAD_LEFT}
              y={ENVELOPE_PAD_TOP}
              width={ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT}
              height={ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM}
              fill="var(--bg-canvas)"
              stroke="var(--border-default)"
              strokeWidth="1"
            />

            {laneMode === "volume" ? (
              <>
                {/* Speech regions overlay */}
                {displaySpeechRanges.map((range, idx) => {
                  const x1 = automationTimeToSvgX(range.startMs, safeDurationMs);
                  const x2 = automationTimeToSvgX(range.endMs, safeDurationMs);
                  const width = Math.max(2, x2 - x1);
                  return (
                    <rect
                      key={speechRangeRenderKeys[idx]}
                      data-speech-range-index={idx}
                      x={x1}
                      y={ENVELOPE_PAD_TOP + 1}
                      width={width}
                      height={ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM - 2}
                      fill="var(--tone-blue-bg)"
                      fillOpacity={hasRealSpeechRanges ? 0.75 : 0.45}
                    />
                  );
                })}

                {/* Horizontal dB grid (-48 .. +12 dB) */}
                {AUTOMATION_DB_GRID_TICKS.map((dbTick) => {
                  const y = automationGainDbToSvgY(dbTick);
                  const isZero = dbTick === 0;
                  return (
                    <g key={`db-${dbTick}`}>
                      <line
                        x1={ENVELOPE_PAD_LEFT}
                        y1={y}
                        x2={ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_RIGHT}
                        y2={y}
                        stroke={isZero ? "var(--text-secondary)" : "var(--border-subtle)"}
                        strokeWidth={isZero ? "1.1" : "0.75"}
                        strokeDasharray={isZero ? "4 3" : undefined}
                      />
                      <text
                        x={ENVELOPE_PAD_LEFT - 4}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize="10"
                        fill={isZero ? "var(--text-primary)" : "var(--text-secondary)"}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                      >
                        {dbTick > 0 ? `+${dbTick}` : `${dbTick}`}
                      </text>
                    </g>
                  );
                })}

                {/* Vertical time ticks */}
                {timeTicks.map((tick, idx) => (
                  <g key={timeTickRenderKeys[idx]}>
                    <line
                      x1={tick.x}
                      y1={ENVELOPE_PAD_TOP}
                      x2={tick.x}
                      y2={ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_BOTTOM}
                      stroke="var(--border-subtle)"
                      strokeWidth="0.75"
                    />
                    <text
                      x={tick.x}
                      y={ENVELOPE_SVG_HEIGHT - 7}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--text-secondary)"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                {/* Filled envelope area */}
                <path
                  d={volumePaths.fillPath}
                  fill={volumeEnabled && !disabled ? "var(--status-ok)" : "var(--text-secondary)"}
                  fillOpacity={volumeEnabled && !disabled ? 0.14 : 0.08}
                />

                {/* Envelope curve line */}
                <path
                  data-testid="fairlight-automation-path"
                  d={volumePaths.strokePath}
                  fill="none"
                  stroke={volumeEnabled && !disabled ? "var(--status-ok)" : "var(--text-secondary)"}
                  strokeWidth="2"
                  strokeLinejoin="round"
                />

                {/* Draggable keyframe nodes */}
                {normalizedVolumePoints.map((pt, idx) => {
                  const cx = automationTimeToSvgX(pt.timeMs, safeDurationMs);
                  const cy = automationGainDbToSvgY(pt.gainDb);
                  const isSelected = selectedPoint?.id === pt.id;
                  return (
                    <g
                      key={volumePointRenderKeys[idx]}
                      data-automation-point-id={pt.id}
                      data-selected={isSelected ? "true" : "false"}
                      onPointerDown={(e) => handlePointPointerDown(e, pt.id)}
                      className={disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing"}
                    >
                      {isSelected && (
                        <circle
                          cx={cx}
                          cy={cy}
                          r="7"
                          fill="var(--status-ok)"
                          fillOpacity={0.22}
                          stroke="var(--status-ok)"
                          strokeWidth="1"
                        />
                      )}
                      <circle
                        data-automation-handle="true"
                        cx={cx}
                        cy={cy}
                        r={isSelected ? "4.5" : "3.6"}
                        fill={isSelected ? "var(--bg-canvas)" : "var(--status-ok)"}
                        stroke="var(--text-primary)"
                        strokeWidth="1.2"
                      />
                    </g>
                  );
                })}
              </>
            ) : (
              <>
                <line
                  x1={ENVELOPE_PAD_LEFT}
                  y1={zeroDbY}
                  x2={ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_RIGHT}
                  y2={zeroDbY}
                  stroke="var(--border-default)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <path
                  data-testid="fairlight-automation-path"
                  d={panSvgPath}
                  fill="none"
                  stroke={
                    effectivePanLane.enabled && !disabled
                      ? "var(--tone-cyan-fg)"
                      : "var(--text-secondary)"
                  }
                  strokeWidth="2"
                />
              </>
            )}
          </svg>
        </div>

        {laneMode === "volume" ? (
          <>
            {/* Selected Keyframe Editor & 4 Studio Curve Presets */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  選択点編集
                </span>

                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>時刻 (秒)</span>
                  <input
                    id={`${baseId}-point-time`}
                    type="text"
                    inputMode="decimal"
                    data-testid="automation-point-time-input"
                    aria-label="選択点の時刻 (秒)"
                    aria-invalid={timeError ? "true" : undefined}
                    aria-errormessage={timeError ? `${baseId}-point-time-err` : undefined}
                    min={0}
                    max={maxDurationSec}
                    disabled={disabled || !selectedPoint}
                    value={timeDraft}
                    onFocus={() => {
                      timeFocusedRef.current = true;
                      if (timeError === null)
                        timeOriginRef.current = formatPointTimeDraft(selectedPoint);
                      focusedEscapeHandlerRef.current = () => {
                        timeFocusedRef.current = false;
                        skipNextTimeBlurRef.current = true;
                        revertNumericField("time");
                        if (typeof document !== "undefined") {
                          (document.activeElement as { blur?: () => void } | null)?.blur?.();
                        }
                        return true;
                      };
                    }}
                    onBlur={() => handleNumericInputBlur("time")}
                    onKeyDown={(e) => handleNumericInputKeyDown("time", e)}
                    onChange={(e) => handleNumericInputChange("time", e.target.value)}
                    className={`h-[20px] w-[62px] rounded-[2px] border bg-[var(--bg-subbar)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${
                      timeError
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)]"
                    } ${DISABLED_CONTROL_CLASS}`}
                  />
                </label>

                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>音量 (dB)</span>
                  <input
                    id={`${baseId}-point-gain`}
                    type="text"
                    inputMode="decimal"
                    data-testid="automation-point-gain-input"
                    aria-label="選択点の音量 (dB)"
                    aria-invalid={gainError ? "true" : undefined}
                    aria-errormessage={gainError ? `${baseId}-point-gain-err` : undefined}
                    min={MIN_AUTOMATION_GAIN_DB}
                    max={MAX_AUTOMATION_GAIN_DB}
                    disabled={disabled || !selectedPoint}
                    value={gainDraft}
                    onFocus={() => {
                      gainFocusedRef.current = true;
                      if (gainError === null)
                        gainOriginRef.current = formatPointGainDraft(selectedPoint);
                      focusedEscapeHandlerRef.current = () => {
                        gainFocusedRef.current = false;
                        skipNextGainBlurRef.current = true;
                        revertNumericField("gain");
                        if (typeof document !== "undefined") {
                          (document.activeElement as { blur?: () => void } | null)?.blur?.();
                        }
                        return true;
                      };
                    }}
                    onBlur={() => handleNumericInputBlur("gain")}
                    onKeyDown={(e) => handleNumericInputKeyDown("gain", e)}
                    onChange={(e) => handleNumericInputChange("gain", e.target.value)}
                    className={`h-[20px] w-[62px] rounded-[2px] border bg-[var(--bg-subbar)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${
                      gainError
                        ? "border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)]"
                    } ${DISABLED_CONTROL_CLASS}`}
                  />
                </label>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="automation-point-add-btn"
                  disabled={disabled}
                  onClick={handleAddMidpoint}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>点を追加</span>
                </button>
                <button
                  type="button"
                  data-testid="automation-point-delete-btn"
                  disabled={disabled || !selectedPoint || normalizedVolumePoints.length <= 1}
                  onClick={handleDeleteSelectedPoint}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>選択点を削除</span>
                </button>
              </div>
            </div>
            {(timeError || gainError) && (
              <div className="flex flex-col gap-0.5">
                {timeError && (
                  <div
                    id={`${baseId}-point-time-err`}
                    role="alert"
                    data-testid="automation-point-time-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {timeError}
                  </div>
                )}
                {gainError && (
                  <div
                    id={`${baseId}-point-gain-err`}
                    role="alert"
                    data-testid="automation-point-gain-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {gainError}
                  </div>
                )}
              </div>
            )}

            {/* 4 Studio Curve Presets */}
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-0.5 flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>カーブプリセット</span>
              </span>
              {AUDIO_AUTOMATION_CURVE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`automation-preset-${preset.id}`}
                  title={preset.description}
                  disabled={disabled}
                  onClick={() => handleApplyPreset(preset.id)}
                  onKeyDown={handleButtonKeyDown}
                  className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Speech Auto-Ducking Generator */}
            <div
              data-testid="audio-auto-ducking-section"
              className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Wand2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                  <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                    声区間からの自動BGMダッキング
                  </span>
                  <span
                    data-testid="audio-auto-ducking-source-badge"
                    className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-secondary)]"
                  >
                    {hasRealSpeechRanges
                      ? `声区間 ${speechRanges.length} 件検出`
                      : "サンプル声区間を使用"}
                  </span>
                </div>

                <button
                  type="button"
                  data-testid="audio-auto-ducking-generate-btn"
                  disabled={disabled}
                  onClick={handleGenerateAutoDucking}
                  onKeyDown={handleButtonKeyDown}
                  className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--status-ok)] px-2 text-[10px] font-semibold text-[var(--status-ok-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Wand2 className="h-3 w-3" />
                  <span>声区間から自動ダッキング生成</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
                <PrecisionSlider
                  label="下げ幅 (dB)"
                  value={resolvedDuckingOptions.duckDepthDb}
                  min={-36}
                  max={0}
                  step={0.5}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.duckDepthDb}
                  unit=" dB"
                  precision={1}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ duckDepthDb: next })}
                />
                <PrecisionSlider
                  label="立ち上がり (ms)"
                  value={resolvedDuckingOptions.attackMs}
                  min={10}
                  max={1_000}
                  step={10}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.attackMs}
                  unit=" ms"
                  precision={0}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ attackMs: next })}
                />
                <PrecisionSlider
                  label="戻り (ms)"
                  value={resolvedDuckingOptions.releaseMs}
                  min={50}
                  max={2_000}
                  step={10}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.releaseMs}
                  unit=" ms"
                  precision={0}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ releaseMs: next })}
                />
                <PrecisionSlider
                  label="保持 (ms)"
                  value={resolvedDuckingOptions.holdMs}
                  min={0}
                  max={1_500}
                  step={10}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.holdMs}
                  unit=" ms"
                  precision={0}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ holdMs: next })}
                />
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleApplyPanPreset("flat")}
              onKeyDown={handleButtonKeyDown}
              className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
            >
              中央固定
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleApplyPanPreset("sweep")}
              onKeyDown={handleButtonKeyDown}
              className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
            >
              L → R パン移動
            </button>
          </div>
        )}
        {lastDuckingNotice && (
          <div
            role={lastDuckingTone === "error" ? "alert" : "status"}
            data-testid="audio-auto-ducking-notice"
            className={`text-[10px] ${
              lastDuckingTone === "error"
                ? "rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 font-medium text-[var(--btn-danger-fg)]"
                : "text-[var(--status-ok)]"
            }`}
          >
            {lastDuckingNotice}
          </div>
        )}
      </div>
    </section>
  );
}
