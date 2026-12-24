import {
  ClipboardCopy,
  ClipboardPaste,
  Contrast,
  Download,
  Eye,
  FlipHorizontal2,
  FolderCog,
  Layers,
  Pipette,
  Power,
  Redo2,
  RotateCcw,
  Save,
  ScanEye,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  CHROMA_KEY_PRESET_NAME_MAX,
  CHROMA_KEY_PRESET_NOTE_MAX,
  CHROMA_KEY_PRESET_STORAGE_KEY,
  type ChromaKeyPresetConflictPolicy,
  type CustomKeyerPreset,
  chromaKeyPresetActions,
  filterAndSortCustomPresets,
  getChromaKeyPresetStoreSnapshot,
  useChromaKeyPresetStore,
} from "./chromaKeyPresetStore";
import {
  applyKeyerParamsPreservingView,
  applyKeyerPreset,
  applyKeyerToImageData,
  areKeyerConfigsEqual,
  buildSampleStudioPlate,
  createDefaultKeyerConfig,
  diffKeyerConfigFields,
  KEY_COLOR_SWATCHES,
  KEYER_PRESETS,
  type KeyerBackgroundFill,
  type KeyerConfig,
  type KeyerMode,
  type KeyerParams,
  type KeyerPresetId,
  type KeyerViewMode,
  type LumaKeyMode,
  normalizeKeyerConfig,
  pickKeyerParams,
  type RgbaImageData,
  rgbToHex,
} from "./keyerMath";
import { RotoMatteStudioPanel } from "./RotoMatteStudioPanel";

export type PreviewBackdropId = "checkerboard" | "studio_plate" | "navy" | "amber";

const MAX_KEYER_UNDO_STEPS = 50;
const SEARCH_QUERY_MAX_LEN = 120;
const JSON_MAX_UTF8_BYTES = 1_048_576;
const JSON_MAX_DEPTH = 16;
const JSON_MAX_NODES = 10_000;
const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const textEncoder = new TextEncoder();

export interface ChromaKeyPanelProps {
  /** Controlled keyer configuration */
  value?: KeyerConfig;
  /** Initial configuration for uncontrolled usage */
  defaultValue?: Partial<KeyerConfig>;
  /** Optional project identifier to isolate Roto Matte storage across projects */
  projectId?: string;
  /** Optional clip identifier to isolate Undo/Redo history across clips */
  clipScopeKey?: string;
  /** Initial expanded state for the JSON share/exchange drawer */
  defaultExchangeOpen?: boolean;
  /** Fires on every slider/toggle adjustment */
  onChange?: (next: KeyerConfig) => void;
  /** Fires when a control gesture commits (pointer up / preset click) */
  onCommit?: (next: KeyerConfig) => void;
  /** Optional live source frame for interactive preview */
  sourceImage?: RgbaImageData | null;
  /** Optional live background frame for composite preview */
  backgroundImage?: RgbaImageData | null;
  disabled?: boolean;
  className?: string;
}

const VIEW_MODE_OPTIONS: readonly {
  readonly id: KeyerViewMode;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "composite", label: "合成", description: "背景と合成した最終結果" },
  { id: "matte", label: "マット", description: "アルファマット白黒表示" },
  { id: "status", label: "診断", description: "黒=完全透過 / 灰=半透明境界 / 白=完全不透明" },
];

const LUMA_MODE_OPTIONS: readonly {
  readonly id: LumaKeyMode;
  readonly label: string;
}[] = [
  { id: "black", label: "黒背景抜き" },
  { id: "white", label: "白背景抜き" },
  { id: "band", label: "帯域指定" },
];

const BACKDROP_OPTIONS: readonly {
  readonly id: PreviewBackdropId;
  readonly label: string;
  readonly swatch: string;
}[] = [
  { id: "checkerboard", label: "透過格子", swatch: "checker" },
  { id: "studio_plate", label: "夕景合成", swatch: "#475987" },
  { id: "navy", label: "濃紺", swatch: "#13213c" },
  { id: "amber", label: "暖色", swatch: "#cc6b3d" },
];

type FocusedField = "hex" | "name" | "note" | "search" | "import" | null;

function formatPercent(ratio: number): string {
  return `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(1)}%`;
}

function detectActivePreset(config: KeyerConfig): KeyerPresetId | null {
  if (config.mode === "chroma") {
    if (config.keyColorHex === "#00b140") return "green_screen";
    if (config.keyColorHex === "#0047bb") return "blue_screen";
    return null;
  }
  if (config.lumaMode === "black") return "black_luma";
  if (config.lumaMode === "white") return "white_luma";
  return null;
}

function formatKeyerStatusSummary(config: KeyerConfig): string {
  if (!config.enabled) {
    return "バイパス中（透過オフ・元の映像を表示）";
  }
  if (config.mode === "chroma") {
    const spillPct = Math.round(config.spillSuppression * 100);
    return `クロマキー有効 · キー色 ${config.keyColorHex.toUpperCase()} · スピル抑制 ${spillPct}%`;
  }
  const lumaLabel =
    LUMA_MODE_OPTIONS.find((opt) => opt.id === config.lumaMode)?.label ?? "黒背景抜き";
  return `ルマキー有効 · ${lumaLabel}`;
}

/** 全角英数・全角シャープ・全角スペースを半角へ揃える */
function toHalfWidthBasic(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      out += " ";
    } else {
      out += raw[i];
    }
  }
  return out;
}

/** タブ・改行以外の制御文字・不可視文字を検出する */
function hasDisallowedControlChars(raw: string, allowTabNewline: boolean): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x7f || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      return true;
    }
    if (code < 0x20) {
      if (allowTabNewline && (code === 0x09 || code === 0x0a || code === 0x0d)) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function validateTextInput(
  raw: string,
  maxLen: number,
  label: string,
): { ok: true; normalized: string } | { ok: false; error: string } {
  if (hasDisallowedControlChars(raw, true)) {
    return { ok: false, error: `${label}に使用できない制御文字が含まれています。` };
  }
  const singleLine = raw.replace(/[\t\n\r]+/g, " ");
  if (singleLine.length > maxLen) {
    return {
      ok: false,
      error: `${label}は${maxLen}文字以内で入力してください（現在 ${singleLine.length}文字）。`,
    };
  }
  return { ok: true, normalized: singleLine };
}

function parseStrictHexColor(
  raw: string,
): { ok: true; hex: string } | { ok: false; error: string } {
  if (hasDisallowedControlChars(raw, false)) {
    return { ok: false, error: "キー色に使用できない制御文字が含まれています。" };
  }
  const half = toHalfWidthBasic(raw).trim();
  if (!half) {
    return { ok: false, error: "キー色コードを入力してください（例: #00B140）。" };
  }
  const six = /^#?([0-9a-fA-F]{6})$/.exec(half);
  if (six) {
    return { ok: true, hex: `#${six[1].toLowerCase()}` };
  }
  const three = /^#?([0-9a-fA-F]{3})$/.exec(half);
  if (three) {
    const [r, g, b] = three[1].toLowerCase().split("");
    return { ok: true, hex: `#${r}${r}${g}${g}${b}${b}` };
  }
  return {
    ok: false,
    error: "キー色は #RRGGBB または #RGB 形式で入力してください。",
  };
}

/** 生 JSON テキスト上のオブジェクトキー位置にある危険キー（プロトタイプ汚染）を検出 */
function hasForbiddenKeyInRawJson(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '"') continue;
    // 文字列リテラルの終了位置まで読み進める
    let j = i + 1;
    let esc = false;
    while (j < raw.length) {
      const c = raw[j];
      if (esc) {
        esc = false;
      } else if (c === "\\") {
        esc = true;
      } else if (c === '"') {
        break;
      }
      j += 1;
    }
    if (j >= raw.length) return false;
    // 閉じ引用符の直後が ':'（空白スキップ）ならキー位置
    let k = j + 1;
    while (k < raw.length && /\s/.test(raw[k])) k += 1;
    if (raw[k] === ":") {
      const keyToken = raw.slice(i, j + 1);
      try {
        const decoded = JSON.parse(keyToken);
        if (typeof decoded === "string" && FORBIDDEN_JSON_KEYS.has(decoded)) {
          return true;
        }
      } catch {
        // 構文破損は後段の JSON.parse に任せる
      }
    }
    i = j;
  }
  return false;
}

/** 非再帰走査で深さ・ノード数・キー制御文字・危険キー・非有限数値を厳密検証 */
function inspectJsonStructureStrict(raw: string): string | null {
  if (textEncoder.encode(raw).byteLength > JSON_MAX_UTF8_BYTES) {
    return "設定データが上限（1 MiB）を超えているため取り込めません。";
  }
  if (hasForbiddenKeyInRawJson(raw)) {
    return "設定データに許可されていないキー名が含まれています。";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "設定データの形式を読み取れませんでした（JSON が破損しています）。";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "設定データの形式が正しくありません。";
  }

  // 非再帰スタック: [値, 深さ]（ルートオブジェクトが深さ 1）
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 1 }];
  let nodeCount = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > JSON_MAX_NODES) {
      return `設定データの要素数が上限（${JSON_MAX_NODES}件）を超えています。`;
    }
    const { value, depth } = current;
    if (typeof value === "number" && !Number.isFinite(value)) {
      return "設定データに無限大または非数値（1e309 等）が含まれています。";
    }
    if (!value || typeof value !== "object") continue;
    if (depth > JSON_MAX_DEPTH) {
      return `設定データの入れ子深さが上限（${JSON_MAX_DEPTH}段）を超えています。`;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    const keys = Object.keys(value as Record<string, unknown>);
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i];
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        return "設定データに許可されていないキー名が含まれています。";
      }
      if (hasDisallowedControlChars(key, false)) {
        return "設定データのキー名に使用できない制御文字が含まれています。";
      }
      stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 });
    }
  }

  // 配列空・重複 ID / 名前の厳密確認
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.presets)) {
    return "設定データに設定一覧が含まれていません。";
  }
  if (record.presets.length === 0) {
    return "設定一覧が空のため、取り込みできる項目がありません。";
  }
  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  for (const item of record.presets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id === "string" && entry.id.trim().length > 0) {
      const id = entry.id.trim();
      if (seenIds.has(id)) {
        return `取り込みデータ内に重複したID（${id}）が含まれています。`;
      }
      seenIds.add(id);
    }
    if (typeof entry.name === "string") {
      const cleaned = entry.name
        .replace(/[\t\n\r]+/g, " ")
        .trim()
        .slice(0, CHROMA_KEY_PRESET_NAME_MAX);
      const nameKey = cleaned.toLocaleLowerCase("ja-JP");
      if (nameKey.length > 0) {
        if (seenNames.has(nameKey)) {
          return `取り込みデータ内に同じ名前（${cleaned}）が重複しています。`;
        }
        seenNames.add(nameKey);
      }
    }
  }
  return null;
}

/** ストアと同じ解決順（localStorage → sessionStorage）で記憶域を取得 */
function resolvePresetStorageSafe(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // sessionStorage へフォールバック
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // 記憶域なし
  }
  return null;
}

function arePresetsSnapshotPersisted(
  expectedPresets: readonly CustomKeyerPreset[],
  expectedFavoriteIds: readonly string[],
): { ok: true } | { ok: false; hadStorage: boolean; reason: string } {
  const storage = resolvePresetStorageSafe();
  if (!storage) {
    return { ok: true };
  }
  let raw: string | null;
  try {
    raw = storage.getItem(CHROMA_KEY_PRESET_STORAGE_KEY);
  } catch {
    return { ok: false, hadStorage: true, reason: "保存領域の読み取りに失敗しました。" };
  }
  if (raw === null) {
    return { ok: false, hadStorage: true, reason: "保存領域への書き込みが確認できませんでした。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, hadStorage: true, reason: "保存データの検証に失敗しました。" };
  }
  const expectedJson = JSON.stringify({
    version: 1,
    presets: expectedPresets,
    favoriteIds: expectedFavoriteIds,
  });
  let expectedParsed: unknown;
  try {
    expectedParsed = JSON.parse(expectedJson);
  } catch {
    return { ok: false, hadStorage: true, reason: "期待データの生成に失敗しました。" };
  }
  if (JSON.stringify(parsed) !== JSON.stringify(expectedParsed)) {
    return { ok: false, hadStorage: true, reason: "保存後の内容が一致しませんでした。" };
  }
  return { ok: true };
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return `${fallback}（${err.message.trim()}）`;
  }
  return fallback;
}

export function ChromaKeyPanel({
  value,
  defaultValue,
  projectId,
  clipScopeKey,
  defaultExchangeOpen = false,
  onChange,
  onCommit,
  sourceImage,
  backgroundImage,
  disabled = false,
  className = "",
}: ChromaKeyPanelProps) {
  const idPrefix = useId();
  const hexErrorId = `${idPrefix}-hex-error`;
  const nameErrorId = `${idPrefix}-name-error`;
  const noteErrorId = `${idPrefix}-note-error`;
  const searchErrorId = `${idPrefix}-search-error`;
  const importPolicyId = `${idPrefix}-import-policy`;
  const importErrorId = `${idPrefix}-import-error`;

  const [internalConfig, setInternalConfig] = useState<KeyerConfig>(() =>
    normalizeKeyerConfig(defaultValue),
  );
  const [backdropId, setBackdropId] = useState<PreviewBackdropId>("studio_plate");
  const [splitPercent, setSplitPercent] = useState<number>(50);
  const [eyedropperActive, setEyedropperActive] = useState<boolean>(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const [hexError, setHexError] = useState<string | null>(null);

  // Dedicated per-clip Undo / Redo history & A/B snapshot slots
  const [undoPast, setUndoPast] = useState<readonly KeyerParams[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly KeyerParams[]>([]);
  const [slotA, setSlotA] = useState<KeyerParams | null>(null);
  const [slotB, setSlotB] = useState<KeyerParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom preset manager state
  const presetStore = useChromaKeyPresetStore();
  const [presetNameDraft, setPresetNameDraft] = useState<string>("");
  const [presetNoteDraft, setPresetNoteDraft] = useState<string>("");
  const [presetNameError, setPresetNameError] = useState<string | null>(null);
  const [presetNoteError, setPresetNoteError] = useState<string | null>(null);
  const [presetFavDraft, setPresetFavDraft] = useState<boolean>(false);
  const [presetSearchQuery, setPresetSearchQuery] = useState<string>("");
  const [lastValidSearchQuery, setLastValidSearchQuery] = useState<string>("");
  const [presetSearchError, setPresetSearchError] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);
  const [presetFeedback, setPresetFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON pack share / exchange drawer state
  const [exchangeOpen, setExchangeOpen] = useState<boolean>(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState<string>("");
  const [importJsonText, setImportJsonText] = useState<string>("");
  const [importError, setImportError] = useState<string | null>(null);
  const [importPolicy, setImportPolicy] = useState<ChromaKeyPresetConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gestureBaseRef = useRef<KeyerConfig | null>(null);
  const lastEmittedRef = useRef<KeyerConfig | null>(null);
  const prevClipScopeRef = useRef<string | undefined>(clipScopeKey);
  const focusedFieldRef = useRef<FocusedField>(null);
  const revertingRef = useRef<boolean>(false);
  const opLocksRef = useRef<Set<string>>(new Set());
  const pendingObjectUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const config = value ? normalizeKeyerConfig(value) : internalConfig;
  const activePreset = detectActivePreset(config);

  // 毎レンダー最新値を指す参照（capture 経路 Escape の stale closure 回避）
  const latestRef = useRef({
    disabled,
    hexDraft,
    hexError,
    presetNameDraft,
    presetNoteDraft,
    presetSearchQuery,
    lastValidSearchQuery,
    importJsonText,
    exchangeOpen,
    eyedropperActive,
  });
  latestRef.current = {
    disabled,
    hexDraft,
    hexError,
    presetNameDraft,
    presetNoteDraft,
    presetSearchQuery,
    lastValidSearchQuery,
    importJsonText,
    exchangeOpen,
    eyedropperActive,
  };

  // アンマウント時に Object URL と保留タイマーを回収
  useEffect(() => {
    const urls = pendingObjectUrlsRef.current;
    const timers = pendingTimersRef.current;
    return () => {
      for (const url of urls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // 既に解放済みの場合は無視
        }
      }
      urls.clear();
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  // disabled 遷移時に進行中スポイト・ドラッグ基準・フォーカス追跡を解除（下書きは保持）
  useEffect(() => {
    if (disabled) {
      setEyedropperActive(false);
      gestureBaseRef.current = null;
      focusedFieldRef.current = null;
    }
  }, [disabled]);

  // Reset per-clip Undo/Redo history, drafts, errors and A/B snapshots when switching clips externally
  useEffect(() => {
    const scopeChanged = prevClipScopeRef.current !== clipScopeKey;
    prevClipScopeRef.current = clipScopeKey;

    if (scopeChanged) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setEyedropperActive(false);
      setHexDraft(null);
      setHexError(null);
      setPresetNameDraft("");
      setPresetNoteDraft("");
      setPresetNameError(null);
      setPresetNoteError(null);
      setPresetFavDraft(false);
      setPresetSearchQuery("");
      setLastValidSearchQuery("");
      setPresetSearchError(null);
      setFavoritesOnly(false);
      setPresetFeedback(null);
      setExportJsonText("");
      setImportJsonText("");
      setImportError(null);
      setExchangeFeedback(null);
      gestureBaseRef.current = null;
      focusedFieldRef.current = null;
      lastEmittedRef.current = value ? normalizeKeyerConfig(value) : null;
      return;
    }

    if (!value) return;
    const incoming = normalizeKeyerConfig(value);
    if (
      lastEmittedRef.current !== null &&
      !areKeyerConfigsEqual(incoming, lastEmittedRef.current, { includeViewMode: true })
    ) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      gestureBaseRef.current = null;
      // 同一対象の外部更新では編集中下書きを破壊しない
    }
    lastEmittedRef.current = incoming;
  }, [value, clipScopeKey]);

  const revertFocusedField = useCallback((): boolean => {
    if (latestRef.current.disabled) return false;
    const field = focusedFieldRef.current;
    const latest = latestRef.current;
    if (field === "hex" && (latest.hexDraft !== null || latest.hexError !== null)) {
      revertingRef.current = true;
      setHexDraft(null);
      setHexError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    if (field === "name" && latest.presetNameDraft.length > 0) {
      revertingRef.current = true;
      setPresetNameDraft("");
      setPresetNameError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    if (field === "note" && latest.presetNoteDraft.length > 0) {
      revertingRef.current = true;
      setPresetNoteDraft("");
      setPresetNoteError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    if (field === "search" && latest.presetSearchQuery !== latest.lastValidSearchQuery) {
      revertingRef.current = true;
      setPresetSearchQuery(latest.lastValidSearchQuery);
      setPresetSearchError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    return false;
  }, []);

  // 共有ドロワー開放中のみ window capture 経路の Escape LIFO ハンドラへ登録
  useEffect(() => {
    if (!exchangeOpen) return;
    return registerModalEscapeHandler(() => {
      if (revertFocusedField()) return;
      if (latestRef.current.eyedropperActive) {
        setEyedropperActive(false);
        return;
      }
      setExchangeOpen(false);
    });
  }, [exchangeOpen, revertFocusedField]);

  const acquireOpLock = (op: string, targetId = "default"): (() => void) | null => {
    const key = `${op}\u0000${targetId}`;
    if (opLocksRef.current.has(key)) return null;
    opLocksRef.current.add(key);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      queueMicrotask(() => {
        opLocksRef.current.delete(key);
      });
    };
    return release;
  };

  /** 同期コールバック例外を検知して全状態をロールバックし、必要なら親へ補償通知 */
  const runConfigTransition = (
    next: KeyerConfig,
    options: {
      commit: boolean;
      recordUndo: boolean;
      nextUndoPast?: readonly KeyerParams[];
      nextUndoFuture?: readonly KeyerParams[];
      nextSlotA?: KeyerParams | null;
      nextSlotB?: KeyerParams | null;
      nextActiveSlot?: "A" | "B" | null;
      clearHexDraft?: boolean;
      feedback?: string;
    },
  ): boolean => {
    const normalized = normalizeKeyerConfig(next);
    const prevConfig = config;
    const prevLastEmitted = lastEmittedRef.current;
    const prevGestureBase = gestureBaseRef.current;
    const prevUndoPast = undoPast;
    const prevUndoFuture = undoFuture;
    const prevSlotA = slotA;
    const prevSlotB = slotB;
    const prevActiveSlot = activeSlot;
    const prevHexDraft = hexDraft;

    let computedPast = options.nextUndoPast ?? undoPast;
    let computedFuture = options.nextUndoFuture ?? undoFuture;
    if (options.recordUndo && options.nextUndoPast === undefined) {
      const base = prevGestureBase ?? prevConfig;
      if (!areKeyerConfigsEqual(base, normalized, { includeViewMode: false })) {
        const snapshot = pickKeyerParams(base);
        const appended = [...undoPast, snapshot];
        computedPast =
          appended.length > MAX_KEYER_UNDO_STEPS
            ? appended.slice(appended.length - MAX_KEYER_UNDO_STEPS)
            : appended;
        computedFuture = [];
      }
    }

    lastEmittedRef.current = normalized;
    if (!value) setInternalConfig(normalized);
    if (options.commit) gestureBaseRef.current = null;
    else if (gestureBaseRef.current === null) gestureBaseRef.current = prevConfig;
    if (options.recordUndo || options.nextUndoPast !== undefined) setUndoPast(computedPast);
    if (options.recordUndo || options.nextUndoFuture !== undefined) setUndoFuture(computedFuture);
    if (options.nextSlotA !== undefined) setSlotA(options.nextSlotA);
    if (options.nextSlotB !== undefined) setSlotB(options.nextSlotB);
    if (options.nextActiveSlot !== undefined) setActiveSlot(options.nextActiveSlot);
    if (options.clearHexDraft) {
      setHexDraft(null);
      setHexError(null);
    }

    let changeSucceeded = false;
    try {
      onChange?.(normalized);
      changeSucceeded = true;
      if (options.commit) {
        onCommit?.(normalized);
      }
    } catch (err) {
      // 完全ロールバック
      lastEmittedRef.current = prevLastEmitted;
      gestureBaseRef.current = prevGestureBase;
      if (!value) setInternalConfig(prevConfig);
      setUndoPast(prevUndoPast);
      setUndoFuture(prevUndoFuture);
      setSlotA(prevSlotA);
      setSlotB(prevSlotB);
      setActiveSlot(prevActiveSlot);
      if (options.clearHexDraft) setHexDraft(prevHexDraft);

      let compensationFailed = false;
      if (changeSucceeded && options.commit && onChange) {
        try {
          onChange(prevConfig);
        } catch {
          compensationFailed = true;
        }
      }
      const baseMsg = formatErrorMessage(err, "設定の反映に失敗したため直前の状態へ戻しました。");
      setPresetFeedback({
        kind: "error",
        text: compensationFailed ? `${baseMsg}（親画面への復旧通知にも失敗しました。）` : baseMsg,
      });
      return false;
    }

    if (options.feedback) {
      setPresetFeedback({ kind: "ok", text: options.feedback });
    }
    return true;
  };

  const updateConfig = (patch: Partial<KeyerConfig>, commit = false) => {
    if (disabled) return;
    const next = normalizeKeyerConfig({ ...config, ...patch });
    runConfigTransition(next, { commit, recordUndo: commit });
  };

  const applyWithUndo = (
    next: KeyerConfig,
    feedback?: string,
    extra?: {
      nextSlotA?: KeyerParams | null;
      nextSlotB?: KeyerParams | null;
      nextActiveSlot?: "A" | "B" | null;
    },
  ) => {
    if (disabled) return false;
    return runConfigTransition(next, {
      commit: true,
      recordUndo: true,
      clearHexDraft: true,
      feedback,
      ...extra,
    });
  };

  const handleSelectPreset = (presetId: KeyerPresetId) => {
    if (disabled) return;
    const release = acquireOpLock("preset", presetId);
    if (!release) return;
    try {
      const next = applyKeyerPreset(config, presetId);
      applyWithUndo(next);
    } finally {
      release();
    }
  };

  const handleReset = () => {
    if (disabled) return;
    const release = acquireOpLock("reset");
    if (!release) return;
    try {
      const next = applyKeyerParamsPreservingView(config, createDefaultKeyerConfig());
      applyWithUndo(next, "キー設定を初期値へ戻しました。");
    } finally {
      release();
    }
  };

  const handleUndo = () => {
    if (disabled || undoPast.length === 0) return;
    const release = acquireOpLock("undo");
    if (!release) return;
    try {
      const targetParams = undoPast[undoPast.length - 1];
      const currentParams = pickKeyerParams(config);
      const nextPast = undoPast.slice(0, -1);
      const nextFuture = [...undoFuture, currentParams].slice(-MAX_KEYER_UNDO_STEPS);
      const restored = applyKeyerParamsPreservingView(config, targetParams);
      runConfigTransition(restored, {
        commit: true,
        recordUndo: false,
        nextUndoPast: nextPast,
        nextUndoFuture: nextFuture,
        clearHexDraft: true,
        feedback: "直前の操作を取り消しました。",
      });
    } finally {
      release();
    }
  };

  const handleRedo = () => {
    if (disabled || undoFuture.length === 0) return;
    const release = acquireOpLock("redo");
    if (!release) return;
    try {
      const targetParams = undoFuture[undoFuture.length - 1];
      const currentParams = pickKeyerParams(config);
      const nextFuture = undoFuture.slice(0, -1);
      const nextPast = [...undoPast, currentParams].slice(-MAX_KEYER_UNDO_STEPS);
      const restored = applyKeyerParamsPreservingView(config, targetParams);
      runConfigTransition(restored, {
        commit: true,
        recordUndo: false,
        nextUndoPast: nextPast,
        nextUndoFuture: nextFuture,
        clearHexDraft: true,
        feedback: "取り消した操作をやり直しました。",
      });
    } finally {
      release();
    }
  };

  const handleCopyConfig = () => {
    if (disabled) return;
    const release = acquireOpLock("copyConfig");
    if (!release) return;
    try {
      chromaKeyPresetActions.copyConfig(config);
      setPresetFeedback({ kind: "ok", text: "現在の切り抜き設定をコピーしました。" });
    } catch (err) {
      setPresetFeedback({
        kind: "error",
        text: formatErrorMessage(err, "設定のコピーに失敗しました。"),
      });
    } finally {
      release();
    }
  };

  const handlePasteConfig = () => {
    if (disabled) return;
    const release = acquireOpLock("pasteConfig");
    if (!release) return;
    try {
      const pasted = chromaKeyPresetActions.pasteOntoConfig(config);
      if (!pasted) {
        setPresetFeedback({ kind: "error", text: "コピー済みの設定がありません。" });
        return;
      }
      applyWithUndo(pasted, "コピー済みの設定を一括貼り付けしました。");
    } finally {
      release();
    }
  };

  const handleSaveSlotA = () => {
    if (disabled) return;
    setSlotA(pickKeyerParams(config));
    setActiveSlot("A");
    setPresetFeedback({ kind: "ok", text: "現在の設定を案Aに控えました。" });
  };

  const handleSaveSlotB = () => {
    if (disabled) return;
    setSlotB(pickKeyerParams(config));
    setActiveSlot("B");
    setPresetFeedback({ kind: "ok", text: "現在の設定を案Bに控えました。" });
  };

  const handleToggleAB = () => {
    if (disabled || !slotA) return;
    const release = acquireOpLock("toggleAB");
    if (!release) return;
    try {
      const currentParams = pickKeyerParams(config);
      if (!slotB) {
        const next = applyKeyerParamsPreservingView(config, slotA);
        applyWithUndo(next, "案Aへ切り替えました（調整後を案Bに控え済み）。", {
          nextSlotB: currentParams,
          nextActiveSlot: "A",
        });
        return;
      }
      if (activeSlot === "A") {
        const next = applyKeyerParamsPreservingView(config, slotB);
        applyWithUndo(next, "案Bへ切り替えました。", { nextActiveSlot: "B" });
      } else {
        const next = applyKeyerParamsPreservingView(config, slotA);
        applyWithUndo(next, "案Aへ切り替えました。", { nextActiveSlot: "A" });
      }
    } finally {
      release();
    }
  };

  const verifyPersistOrRollback = (
    prevSnapshot: { readonly presets: readonly CustomKeyerPreset[] },
    nextSnapshot: {
      readonly presets: readonly CustomKeyerPreset[];
      readonly favoriteIds: readonly string[];
    },
    setFeedbackFn: (fb: { readonly kind: "ok" | "error"; readonly text: string }) => void,
    actionLabel: string,
  ): boolean => {
    const verified = arePresetsSnapshotPersisted(nextSnapshot.presets, nextSnapshot.favoriteIds);
    if (verified.ok) return true;
    const prevIds = new Set(prevSnapshot.presets.map((p) => p.id));
    chromaKeyPresetActions.reloadFromStorage();
    const afterIds = new Set(getChromaKeyPresetStoreSnapshot().presets.map((p) => p.id));
    let lostCount = 0;
    for (const id of prevIds) {
      if (!afterIds.has(id)) lostCount += 1;
    }
    const lostNotice =
      lostCount > 0
        ? `（記憶域に未保存だった過去項目 ${lostCount}件も再同期で除外されました）`
        : "";
    setFeedbackFn({
      kind: "error",
      text: `${actionLabel}の保存を確認できなかったため、保存領域の内容へ戻しました（${verified.reason}）${lostNotice}。`,
    });
    return false;
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const release = acquireOpLock("savePreset");
    if (!release) return;
    try {
      const nameCheck = validateTextInput(presetNameDraft, CHROMA_KEY_PRESET_NAME_MAX, "設定名");
      if (!nameCheck.ok) {
        setPresetNameError(nameCheck.error);
        setPresetFeedback({ kind: "error", text: nameCheck.error });
        return;
      }
      const noteCheck = validateTextInput(presetNoteDraft, CHROMA_KEY_PRESET_NOTE_MAX, "撮影メモ");
      if (!noteCheck.ok) {
        setPresetNoteError(noteCheck.error);
        setPresetFeedback({ kind: "error", text: noteCheck.error });
        return;
      }
      setPresetNameError(null);
      setPresetNoteError(null);

      const prevSnap = getChromaKeyPresetStoreSnapshot();
      const result = chromaKeyPresetActions.savePreset({
        name: nameCheck.normalized,
        note: noteCheck.normalized,
        config,
        favorite: presetFavDraft,
      });
      if (!result.ok || !result.preset) {
        const msg = result.error ?? "設定を保存できませんでした。";
        setPresetNameError(msg);
        setPresetFeedback({ kind: "error", text: msg });
        return;
      }
      const nextSnap = getChromaKeyPresetStoreSnapshot();
      if (!verifyPersistOrRollback(prevSnap, nextSnap, setPresetFeedback, "自作設定")) {
        return;
      }
      setPresetNameDraft("");
      setPresetNoteDraft("");
      setPresetFavDraft(false);
      setPresetFeedback({ kind: "ok", text: `「${result.preset.name}」を保存しました。` });
    } finally {
      release();
    }
  };

  const handleApplyCustomPreset = (preset: CustomKeyerPreset) => {
    if (disabled) return;
    const release = acquireOpLock("applyPreset", preset.id);
    if (!release) return;
    try {
      const next = applyKeyerParamsPreservingView(config, preset.params);
      applyWithUndo(next, `「${preset.name}」を適用しました。`);
    } finally {
      release();
    }
  };

  const handleToggleFavorite = (preset: CustomKeyerPreset) => {
    if (disabled) return;
    const release = acquireOpLock("toggleFavorite", preset.id);
    if (!release) return;
    try {
      const prevSnap = getChromaKeyPresetStoreSnapshot();
      chromaKeyPresetActions.toggleFavorite(preset.id);
      const nextSnap = getChromaKeyPresetStoreSnapshot();
      verifyPersistOrRollback(prevSnap, nextSnap, setPresetFeedback, "お気に入り変更");
    } finally {
      release();
    }
  };

  const handleDeleteCustomPreset = (preset: CustomKeyerPreset) => {
    if (disabled) return;
    const release = acquireOpLock("deletePreset", preset.id);
    if (!release) return;
    try {
      const prevSnap = getChromaKeyPresetStoreSnapshot();
      chromaKeyPresetActions.deletePreset(preset.id);
      const nextSnap = getChromaKeyPresetStoreSnapshot();
      if (!verifyPersistOrRollback(prevSnap, nextSnap, setPresetFeedback, "設定の削除")) {
        return;
      }
      setPresetFeedback({ kind: "ok", text: `「${preset.name}」を削除しました。` });
    } finally {
      release();
    }
  };

  const handleExportPresetsJson = () => {
    if (disabled) return;
    const release = acquireOpLock("exportJson");
    if (!release) return;
    try {
      const res = chromaKeyPresetActions.exportToJson();
      if (!res.ok) {
        setExportJsonText("");
        setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
        return;
      }
      setExportJsonText(res.json);
      setExchangeFeedback({
        kind: "ok",
        text: `自作設定 ${res.count}件の共有データを書き出しました。`,
      });
    } finally {
      release();
    }
  };

  const handleCopyExportJson = async () => {
    if (disabled || !exportJsonText) return;
    const release = acquireOpLock("copyJson");
    if (!release) return;
    try {
      const writeText = navigator.clipboard?.writeText;
      if (typeof writeText !== "function") {
        setExchangeFeedback({
          kind: "error",
          text: "この環境ではクリップボードへの自動コピーに対応していません。下の欄から選択してコピーしてください。",
        });
        return;
      }
      await writeText.call(navigator.clipboard, exportJsonText);
      setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへコピーしました。" });
    } catch {
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへコピーできませんでした。下の欄から選択してコピーしてください。",
      });
    } finally {
      release();
    }
  };

  const handleDownloadExportJson = () => {
    if (disabled) return;
    if (!exportJsonText) {
      setExchangeFeedback({
        kind: "error",
        text: "先に「書き出し」を実行して保存データを作成してください。",
      });
      return;
    }
    const release = acquireOpLock("downloadJson");
    let createdUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    if (!release) return;
    try {
      const blob = new Blob([exportJsonText], { type: "application/json;charset=utf-8" });
      if (typeof URL.createObjectURL !== "function") {
        setExchangeFeedback({
          kind: "error",
          text: "この環境ではファイル保存を開始できません。下の欄からコピーしてください。",
        });
        return;
      }
      createdUrl = URL.createObjectURL(blob);
      pendingObjectUrlsRef.current.add(createdUrl);
      anchor = document.createElement("a");
      anchor.href = createdUrl;
      anchor.download = "chroma-key-presets.json";
      document.body.appendChild(anchor);
      anchor.click();
      const urlToRevoke = createdUrl;
      const timer = setTimeout(() => {
        pendingTimersRef.current.delete(timer);
        if (pendingObjectUrlsRef.current.delete(urlToRevoke)) {
          try {
            URL.revokeObjectURL(urlToRevoke);
          } catch {
            // 解放済み無視
          }
        }
      }, 1000);
      pendingTimersRef.current.add(timer);
      createdUrl = null; // 正常経路は遅延回収へ引き渡し
      setExchangeFeedback({
        kind: "ok",
        text: "共有データ（JSON）のダウンロードを開始しました。",
      });
    } catch (err) {
      setExchangeFeedback({
        kind: "error",
        text: formatErrorMessage(err, "ファイルのダウンロード開始に失敗しました。"),
      });
    } finally {
      if (anchor?.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
      if (createdUrl !== null) {
        pendingObjectUrlsRef.current.delete(createdUrl);
        try {
          URL.revokeObjectURL(createdUrl);
        } catch {
          // 解放済み無視
        }
      }
      release();
    }
  };

  const handleImportPresetsJson = () => {
    if (disabled) return;
    const release = acquireOpLock("importJson");
    if (!release) return;
    try {
      const rawInput = importJsonText;
      const trimmed = rawInput.trim();
      if (!trimmed) {
        const msg = "取り込む設定データを入力してください。";
        setImportError(msg);
        setExchangeFeedback(null);
        return;
      }
      const structuralError = inspectJsonStructureStrict(rawInput);
      if (structuralError) {
        setImportError(structuralError);
        setExchangeFeedback(null);
        return;
      }

      const prevSnap = getChromaKeyPresetStoreSnapshot();
      const res = chromaKeyPresetActions.importFromJson(importJsonText, importPolicy);
      if (!res.ok) {
        const msg = res.error ?? res.summary;
        setImportError(msg);
        setExchangeFeedback(null);
        return;
      }

      if (res.addedCount > 0 || res.overwrittenCount > 0 || res.renamedCount > 0) {
        const nextSnap = getChromaKeyPresetStoreSnapshot();
        if (
          !verifyPersistOrRollback(prevSnap, nextSnap, setImportErrorFeedback, "設定の取り込み")
        ) {
          return;
        }
      }

      setImportError(null);
      const warnings: string[] = [];
      if (res.sanitizedCount > 0) warnings.push(`補正 ${res.sanitizedCount}件`);
      if (res.invalidCount > 0) warnings.push(`除外 ${res.invalidCount}件`);
      if (res.defaultConflictCount > 0) warnings.push(`既定名衝突 ${res.defaultConflictCount}件`);
      const summary =
        warnings.length > 0 ? `${res.summary}（警告: ${warnings.join("・")}）` : res.summary;
      setExchangeFeedback({ kind: "ok", text: summary });
    } finally {
      release();
    }
  };

  const handleSearchChange = (nextRaw: string) => {
    setPresetSearchQuery(nextRaw);
    const checked = validateTextInput(nextRaw, SEARCH_QUERY_MAX_LEN, "検索語");
    if (!checked.ok) {
      setPresetSearchError(checked.error);
      return;
    }
    setPresetSearchError(null);
    setLastValidSearchQuery(checked.normalized);
  };

  const filteredCustomPresets = useMemo(
    () =>
      filterAndSortCustomPresets(
        presetStore.presets,
        presetStore.favoriteIds,
        lastValidSearchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, lastValidSearchQuery, favoritesOnly],
  );

  const keyedCustomPresets = useMemo(() => {
    const counts = new Map<string, number>();
    return filteredCustomPresets.map((preset) => {
      const seen = counts.get(preset.id) ?? 0;
      counts.set(preset.id, seen + 1);
      return { preset, renderKey: seen === 0 ? preset.id : `${preset.id}__dup${seen}` };
    });
  }, [filteredCustomPresets]);

  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);

  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    const rightConfig = normalizeKeyerConfig(slotB ?? config);
    return diffKeyerConfigFields(normalizeKeyerConfig(slotA), rightConfig).length;
  }, [slotA, slotB, config]);

  const hasClipboard = presetStore.clipboard !== null;

  const samplePlate = useMemo(() => buildSampleStudioPlate(config, 160, 96), [config]);

  const activeSource = sourceImage ?? samplePlate.foreground;

  const activeBackground = useMemo<KeyerBackgroundFill>(() => {
    if (backdropId === "checkerboard") {
      return { kind: "checkerboard", cellSize: 8 };
    }
    if (backdropId === "navy") {
      return { kind: "solid", rgba: [19, 33, 60, 255] };
    }
    if (backdropId === "amber") {
      return { kind: "solid", rgba: [204, 107, 61, 255] };
    }
    return { kind: "image", image: backgroundImage ?? samplePlate.background };
  }, [backdropId, backgroundImage, samplePlate.background]);

  const previewResult = useMemo(
    () => applyKeyerToImageData(activeSource, config, activeBackground),
    [activeSource, config, activeBackground],
  );

  const statusSummary = useMemo(() => formatKeyerStatusSummary(config), [config]);

  // Paint interactive Before / After split preview onto the HTML5 canvas in browser sessions
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height } = activeSource;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const splitX = Math.round((splitPercent / 100) * width);
    const out = ctx.createImageData(width, height);
    const dst = out.data;
    const srcBefore = activeSource.data;
    const srcAfter = previewResult.display.data;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const src = x < splitX ? srcBefore : srcAfter;
        dst[idx] = src[idx];
        dst[idx + 1] = src[idx + 1];
        dst[idx + 2] = src[idx + 2];
        dst[idx + 3] = src[idx + 3];
      }
    }

    ctx.putImageData(out, 0, 0);
  }, [activeSource, previewResult.display, splitPercent]);

  const handleCanvasClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!eyedropperActive || disabled || config.mode !== "chroma") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = Math.min(
      activeSource.width - 1,
      Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * activeSource.width)),
    );
    const py = Math.min(
      activeSource.height - 1,
      Math.max(0, Math.floor(((event.clientY - rect.top) / rect.height) * activeSource.height)),
    );
    const idx = (py * activeSource.width + px) * 4;
    const sampledHex = rgbToHex(
      activeSource.data[idx] / 255,
      activeSource.data[idx + 1] / 255,
      activeSource.data[idx + 2] / 255,
    );
    setEyedropperActive(false);
    applyWithUndo({ ...config, keyColorHex: sampledHex });
  };

  const setImportErrorFeedback = (fb: { readonly kind: "ok" | "error"; readonly text: string }) => {
    setImportError(fb.text);
    setExchangeFeedback(null);
  };

  /** Enter: 不正値は下書き保持＋aria-invalid＋alert、有効値は確定＋履歴1手積載 */
  const commitHexOnEnter = () => {
    if (disabled || hexDraft === null) return;
    const parsed = parseStrictHexColor(hexDraft);
    if (!parsed.ok) {
      setHexError(parsed.error);
      return;
    }
    setHexError(null);
    setHexDraft(null);
    updateConfig({ keyColorHex: parsed.hex }, true);
  };

  /** blur: 不正値は直前有効色へ復帰（下書きクリア）しつつ理由を alert で残す */
  const commitHexOnBlur = () => {
    if (disabled || revertingRef.current) return;
    if (hexDraft === null) return;
    const parsed = parseStrictHexColor(hexDraft);
    if (!parsed.ok) {
      setHexDraft(null);
      setHexError(
        `${parsed.error} 直前の有効なキー色（${config.keyColorHex.toUpperCase()}）へ戻しました。`,
      );
      return;
    }
    setHexError(null);
    setHexDraft(null);
    updateConfig({ keyColorHex: parsed.hex }, true);
  };

  const guardButtonRepeat = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.repeat) {
      e.preventDefault();
    }
  };

  const handleEditingInputKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
    onEscape?: () => void,
  ) => {
    if (isImeComposingKeyEvent(e)) {
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace" || e.key === "Escape" || e.key === "Enter") {
      e.stopPropagation();
    }
    if (e.key === "Enter") {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      if (onEnter) {
        e.preventDefault();
        onEnter();
      }
      return;
    }
    if (e.key === "Escape") {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      if (onEscape) {
        e.preventDefault();
        onEscape();
      }
    }
  };

  const handleModeChange = (mode: KeyerMode) => {
    const release = acquireOpLock("mode", mode);
    if (!release) return;
    try {
      updateConfig({ mode }, true);
    } finally {
      release();
    }
  };

  const handleToggleEnabled = () => {
    const release = acquireOpLock("toggleEnabled");
    if (!release) return;
    try {
      updateConfig({ enabled: !config.enabled }, true);
    } finally {
      release();
    }
  };

  const handleToggleInvert = () => {
    const release = acquireOpLock("toggleInvert");
    if (!release) return;
    try {
      updateConfig({ invertMatte: !config.invertMatte }, true);
    } finally {
      release();
    }
  };

  return (
    <section
      data-testid="chroma-key-panel"
      aria-label="クロマキー・ルマキー設定パネル"
      className={`flex min-w-0 flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.75}
          />
          <h3 className="m-0 break-words text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            クロマキー / ルマキー
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-enable-toggle"
            aria-pressed={config.enabled}
            onKeyDown={guardButtonRepeat}
            onClick={handleToggleEnabled}
            title={config.enabled ? "キーイング有効（クリックでバイパス）" : "バイパス中"}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              config.enabled
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            <Power className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
            {config.enabled ? "ON" : "OFF"}
          </button>

          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-reset-button"
            onKeyDown={guardButtonRepeat}
            onClick={handleReset}
            title="キー設定を初期値へ戻す"
            aria-label="キー設定をリセット"
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div
        role="tablist"
        aria-label="背景透過の方式"
        className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={config.mode === "chroma"}
          data-keyer-mode="chroma"
          title="クロマキー（色抜き）"
          disabled={disabled}
          onKeyDown={guardButtonRepeat}
          onClick={() => handleModeChange("chroma")}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[11px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
            config.mode === "chroma"
              ? "border-transparent bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Pipette className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          クロマキー
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={config.mode === "luma"}
          data-keyer-mode="luma"
          title="ルマキー（輝度抜き）"
          disabled={disabled}
          onKeyDown={guardButtonRepeat}
          onClick={() => handleModeChange("luma")}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[11px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
            config.mode === "luma"
              ? "border-transparent bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Contrast className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          ルマキー
        </button>
      </div>

      {/* Quick Actions: Copy/Paste, Undo/Redo, A/B Snapshot Compare */}
      <div
        data-testid="keyer-quick-actions"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-copy-button"
            onKeyDown={guardButtonRepeat}
            onClick={handleCopyConfig}
            title="現在の背景透過設定をコピー（別クリップへ貼り付け可能）"
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <ClipboardCopy className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="keyer-paste-button"
            onKeyDown={guardButtonRepeat}
            onClick={handlePasteConfig}
            title={
              hasClipboard
                ? "コピー済みの切り抜き設定を一括貼り付け"
                : "先にコピーを実行してください"
            }
            className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              hasClipboard
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            貼付
          </button>
          <button
            type="button"
            disabled={disabled || undoPast.length === 0}
            data-testid="keyer-undo-button"
            onKeyDown={guardButtonRepeat}
            onClick={handleUndo}
            title="直前の背景透過調整を取り消す"
            aria-label="元に戻す"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Undo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || undoFuture.length === 0}
            data-testid="keyer-redo-button"
            onKeyDown={guardButtonRepeat}
            onClick={handleRedo}
            title="取り消した背景透過調整をやり直す"
            aria-label="やり直す"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            やり直す
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1.5">
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-save-a-button"
            aria-pressed={activeSlot === "A"}
            onKeyDown={guardButtonRepeat}
            onClick={handleSaveSlotA}
            title="現在の設定を比較基準（案A）に控える"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            案A保存{slotA ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-save-b-button"
            aria-pressed={activeSlot === "B"}
            onKeyDown={guardButtonRepeat}
            onClick={handleSaveSlotB}
            title="現在の設定を比較案（案B）に控える"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            案B保存{slotB ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="keyer-ab-toggle"
            aria-pressed={activeSlot === "B"}
            onKeyDown={guardButtonRepeat}
            onClick={handleToggleAB}
            title={
              slotA
                ? "控えた案Aと案Bをワンクリックで切り替え比較"
                : "先に「案A保存」を実行してください"
            }
            className={`flex flex-1 items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              slotA
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {slotA
              ? activeSlot === "A"
                ? "比較切替（案A）"
                : activeSlot === "B"
                  ? "比較切替（案B）"
                  : "A/B切替"
              : "A/B（未保存）"}
          </button>
          {abDiffCount !== null && (
            <span
              data-testid="keyer-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}項目`}
            </span>
          )}
        </div>
      </div>

      {/* One-Click Presets */}
      <div className="flex flex-col gap-1">
        <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
          定番プリセット
        </span>
        <div className="grid grid-cols-2 gap-1">
          {KEYER_PRESETS.map((preset) => {
            const isActive = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-keyer-preset={preset.id}
                title={preset.description}
                onKeyDown={guardButtonRepeat}
                onClick={() => handleSelectPreset(preset.id)}
                className={`flex min-w-0 items-center gap-1.5 rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                  style={{ backgroundColor: preset.swatchHex }}
                />
                <span className="min-w-0 break-words">{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Before / After Composite Preview */}
      <div
        data-testid="keyer-preview-stage"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex items-center gap-1 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
            <ScanEye className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            <span>透過プレビュー</span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
            {VIEW_MODE_OPTIONS.map((opt) => {
              const selected = config.viewMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-keyer-view={opt.id}
                  aria-pressed={selected}
                  title={opt.description}
                  onKeyDown={guardButtonRepeat}
                  onClick={() => updateConfig({ viewMode: opt.id }, true)}
                  className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                    selected
                      ? "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Preview Stage Frame */}
        <div className="checkerboard-bg relative aspect-[5/3] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]">
          <canvas
            ref={canvasRef}
            width={activeSource.width}
            height={activeSource.height}
            data-testid="keyer-preview-canvas"
            onClick={handleCanvasClick}
            className={`h-full w-full object-cover ${
              eyedropperActive ? "cursor-crosshair" : "cursor-default"
            }`}
          />

          {/* Before / After Wipe Divider */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-[1px] bg-[var(--canvas-hud-fg)]"
            style={{ left: `${splitPercent}%` }}
          />
          <span
            data-testid="keyer-preview-before-badge"
            className="pointer-events-none absolute top-1 left-1 whitespace-nowrap rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
          >
            適用前
          </span>
          <span
            data-testid="keyer-preview-after-badge"
            className="pointer-events-none absolute top-1 right-1 whitespace-nowrap rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
          >
            適用後（{VIEW_MODE_OPTIONS.find((v) => v.id === config.viewMode)?.label}）
          </span>
        </div>

        {/* Before / After Wipe Slider & Backdrop Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
            <span className="shrink-0">比較</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={splitPercent}
              disabled={disabled}
              aria-label="ビフォー・アフター比較位置"
              onChange={(e) => setSplitPercent(Number(e.target.value))}
              className="st-range h-3 w-full disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="w-7 text-right tabular-nums text-[var(--text-primary)]">
              {splitPercent}%
            </span>
          </label>

          {config.viewMode === "composite" && (
            <fieldset
              className="m-0 flex items-center gap-1 border-0 p-0"
              aria-label="合成背景プリセット"
            >
              {BACKDROP_OPTIONS.map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  disabled={disabled}
                  data-keyer-backdrop={bg.id}
                  title={`背景: ${bg.label}`}
                  aria-label={`背景 ${bg.label}`}
                  onKeyDown={guardButtonRepeat}
                  onClick={() => setBackdropId(bg.id)}
                  className={`h-3.5 w-3.5 rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                    backdropId === bg.id
                      ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]"
                      : "border-[var(--border-default)]"
                  } ${bg.swatch === "checker" ? "checkerboard-bg" : ""}`}
                  style={bg.swatch === "checker" ? undefined : { backgroundColor: bg.swatch }}
                />
              ))}
            </fieldset>
          )}
        </div>
      </div>

      {/* Mode-Specific Controls */}
      {config.mode === "chroma" ? (
        <div
          data-testid="keyer-chroma-controls"
          className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          {/* Key Color Picker & Swatches */}
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="whitespace-nowrap text-[11px] text-[var(--text-secondary)]">
                キー色
              </span>
              <div className="flex items-center gap-1">
                <input
                  type="color"
                  disabled={disabled}
                  value={config.keyColorHex}
                  data-testid="keyer-color-picker"
                  aria-label="キー色ピッカー"
                  onChange={(e) => {
                    setHexDraft(null);
                    setHexError(null);
                    updateConfig({ keyColorHex: e.target.value }, true);
                  }}
                  className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                />
                <input
                  type="text"
                  disabled={disabled}
                  value={hexDraft ?? config.keyColorHex}
                  data-testid="keyer-color-hex-input"
                  aria-label="キー色 HEX 入力"
                  aria-invalid={hexDraft !== null && hexError !== null ? true : undefined}
                  aria-describedby={hexError ? hexErrorId : undefined}
                  onFocus={() => {
                    focusedFieldRef.current = "hex";
                  }}
                  onChange={(e) => {
                    setHexDraft(e.target.value);
                    if (hexError) setHexError(null);
                  }}
                  onBlur={() => {
                    if (focusedFieldRef.current === "hex") focusedFieldRef.current = null;
                    commitHexOnBlur();
                  }}
                  onKeyDown={(e) =>
                    handleEditingInputKeyDown(e, commitHexOnEnter, () => {
                      revertingRef.current = true;
                      setHexDraft(null);
                      setHexError(null);
                      queueMicrotask(() => {
                        revertingRef.current = false;
                      });
                    })
                  }
                  className={`font-timecode w-[72px] rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] uppercase text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                    hexDraft !== null && hexError !== null
                      ? "border-[var(--status-danger)]"
                      : "border-[var(--border-default)]"
                  }`}
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="keyer-eyedropper-toggle"
                  aria-pressed={eyedropperActive}
                  title="プレビューからキー色をスポイト採取"
                  onKeyDown={guardButtonRepeat}
                  onClick={() => setEyedropperActive((prev) => !prev)}
                  className={`flex h-5 w-5 items-center justify-center rounded-[2px] border transition-colors ${DISABLED_CONTROL_CLS} ${
                    eyedropperActive
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Pipette className="h-3 w-3" strokeWidth={1.75} />
                </button>
              </div>
            </div>

            {hexError && (
              <p
                id={hexErrorId}
                role="alert"
                data-testid="keyer-color-hex-error"
                className="m-0 break-words rounded-[2px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-1.5 py-1 text-[10px] font-medium leading-snug text-[var(--status-danger-on-solid)]"
              >
                {hexError}
              </p>
            )}

            <fieldset
              className="m-0 flex items-center gap-1 border-0 p-0"
              aria-label="キー色スウォッチ"
            >
              {KEY_COLOR_SWATCHES.map((swatch) => {
                const selected = config.keyColorHex === swatch.hex;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    disabled={disabled}
                    data-keyer-swatch={swatch.hex}
                    title={`${swatch.label} (${swatch.hex})`}
                    aria-label={swatch.label}
                    onKeyDown={guardButtonRepeat}
                    onClick={() => {
                      setHexDraft(null);
                      setHexError(null);
                      updateConfig({ keyColorHex: swatch.hex }, true);
                    }}
                    className={`h-4 flex-1 rounded-[2px] border transition-transform ${DISABLED_CONTROL_CLS} ${
                      selected
                        ? "border-[var(--canvas-hud-fg)] ring-1 ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)] hover:scale-[1.04]"
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                );
              })}
            </fieldset>
          </div>

          <PrecisionSlider
            label="色の許容幅"
            value={config.similarity}
            min={0}
            max={0.8}
            step={0.01}
            defaultValue={0.28}
            precision={2}
            disabled={disabled}
            onChange={(next) => updateConfig({ similarity: next })}
            onCommit={(next) => updateConfig({ similarity: next }, true)}
          />

          <PrecisionSlider
            label="エッジフェザー"
            value={config.smoothness}
            min={0}
            max={0.5}
            step={0.01}
            defaultValue={0.07}
            precision={2}
            disabled={disabled}
            onChange={(next) => updateConfig({ smoothness: next })}
            onCommit={(next) => updateConfig({ smoothness: next }, true)}
          />

          <PrecisionSlider
            label="スピル抑制"
            value={Math.round(config.spillSuppression * 100)}
            min={0}
            max={100}
            step={1}
            defaultValue={65}
            unit="%"
            precision={0}
            disabled={disabled}
            onChange={(next) => updateConfig({ spillSuppression: next / 100 })}
            onCommit={(next) => updateConfig({ spillSuppression: next / 100 }, true)}
          />
        </div>
      ) : (
        <div
          data-testid="keyer-luma-controls"
          className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          <div className="grid grid-cols-3 gap-1">
            {LUMA_MODE_OPTIONS.map((opt) => {
              const selected = config.lumaMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-luma-mode={opt.id}
                  aria-pressed={selected}
                  onKeyDown={guardButtonRepeat}
                  onClick={() => updateConfig({ lumaMode: opt.id }, true)}
                  className={`whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                    selected
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {(config.lumaMode === "black" || config.lumaMode === "band") && (
            <PrecisionSlider
              label="暗部しきい値"
              value={config.lumaLowThreshold}
              min={0}
              max={1}
              step={0.01}
              defaultValue={0.12}
              precision={2}
              disabled={disabled}
              onChange={(next) => updateConfig({ lumaLowThreshold: next })}
              onCommit={(next) => updateConfig({ lumaLowThreshold: next }, true)}
            />
          )}

          {(config.lumaMode === "white" || config.lumaMode === "band") && (
            <PrecisionSlider
              label="明部しきい値"
              value={config.lumaHighThreshold}
              min={0}
              max={1}
              step={0.01}
              defaultValue={0.88}
              precision={2}
              disabled={disabled}
              onChange={(next) => updateConfig({ lumaHighThreshold: next })}
              onCommit={(next) => updateConfig({ lumaHighThreshold: next }, true)}
            />
          )}

          <PrecisionSlider
            label="エッジフェザー"
            value={config.lumaSoftness}
            min={0}
            max={0.5}
            step={0.01}
            defaultValue={0.08}
            precision={2}
            disabled={disabled}
            onChange={(next) => updateConfig({ lumaSoftness: next })}
            onCommit={(next) => updateConfig({ lumaSoftness: next }, true)}
          />
        </div>
      )}

      {/* Shared Matte Refinement Controls */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
          <Layers className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          <span>マット補正</span>
        </div>

        <PrecisionSlider
          label="マット収縮・拡張"
          value={config.matteChoke}
          min={-1}
          max={1}
          step={0.05}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(next) => updateConfig({ matteChoke: next })}
          onCommit={(next) => updateConfig({ matteChoke: next }, true)}
        />

        <PrecisionSlider
          label="境界ぼかし"
          value={config.edgeFeather ?? 0}
          min={0}
          max={1}
          step={0.05}
          defaultValue={0}
          precision={2}
          disabled={disabled}
          onChange={(next) => updateConfig({ edgeFeather: next })}
          onCommit={(next) => updateConfig({ edgeFeather: next }, true)}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5">
          <span className="flex items-center gap-1 whitespace-nowrap text-[11px] text-[var(--text-secondary)]">
            <FlipHorizontal2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            マット反転
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-invert-toggle"
            aria-pressed={config.invertMatte}
            onKeyDown={guardButtonRepeat}
            onClick={handleToggleInvert}
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              config.invertMatte
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.invertMatte ? "反転中" : "通常"}
          </button>
        </div>
      </div>

      {/* Matte Telemetry & User-Facing Status Summary */}
      <div
        data-testid="keyer-matte-stats"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--text-secondary)]">
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap font-medium">
            <Eye className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            マット診断
          </span>
          <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {!config.enabled ? "バイパス中" : config.mode === "chroma" ? "クロマキー" : "ルマキー"}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-center tabular-nums">
          <div className="flex flex-col">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">透過</span>
            <span className="text-[10px] font-medium text-[var(--text-primary)]">
              {formatPercent(previewResult.stats.transparentRatio)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">境界</span>
            <span className="text-[10px] font-medium text-[var(--text-primary)]">
              {formatPercent(previewResult.stats.partialRatio)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">不透明</span>
            <span className="text-[10px] font-medium text-[var(--text-primary)]">
              {formatPercent(previewResult.stats.opaqueRatio)}
            </span>
          </div>
        </div>

        <div className="flex h-1.5 w-full overflow-hidden rounded-[1px] bg-[var(--bg-surface)]">
          <span
            className="bg-[var(--meter-well-bg)]"
            style={{ width: `${previewResult.stats.transparentRatio * 100}%` }}
          />
          <span
            className="bg-[var(--status-warn)]"
            style={{ width: `${previewResult.stats.partialRatio * 100}%` }}
          />
          <span
            className="bg-[var(--canvas-hud-fg)]"
            style={{ width: `${previewResult.stats.opaqueRatio * 100}%` }}
          />
        </div>

        <p
          data-testid="keyer-status-summary"
          className="m-0 break-words border-t border-[var(--border-subtle)] pt-1 text-[10px] leading-snug text-[var(--text-secondary)]"
        >
          {statusSummary}
        </p>
      </div>

      {/* Custom Shooting-Environment Presets */}
      <div
        data-testid="keyer-custom-presets-section"
        className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
            <FolderCog className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            自作設定（{presetStore.presets.length}）
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-exchange-toggle"
            aria-expanded={exchangeOpen}
            onKeyDown={guardButtonRepeat}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            共有・入出力
          </button>
        </div>

        {/* Save Current Config as Custom Preset */}
        <div className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              disabled={disabled}
              value={presetNameDraft}
              data-testid="keyer-preset-name-input"
              placeholder="設定名（例: スタジオ緑・髪優先）"
              aria-label="自作設定の名前"
              aria-invalid={presetNameError ? true : undefined}
              aria-describedby={presetNameError ? nameErrorId : undefined}
              onFocus={() => {
                focusedFieldRef.current = "name";
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "name") focusedFieldRef.current = null;
              }}
              onChange={(e) => {
                setPresetNameDraft(e.target.value);
                if (presetNameError) setPresetNameError(null);
              }}
              onKeyDown={(e) =>
                handleEditingInputKeyDown(e, handleSaveCustomPreset, () => {
                  setPresetNameDraft("");
                  setPresetNameError(null);
                })
              }
              className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                presetNameError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
              }`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="keyer-preset-draft-fav-toggle"
              aria-pressed={presetFavDraft}
              title="保存時にお気に入り固定"
              aria-label="保存時にお気に入り固定"
              onKeyDown={guardButtonRepeat}
              onClick={() => setPresetFavDraft((prev) => !prev)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${DISABLED_CONTROL_CLS} ${
                presetFavDraft
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" strokeWidth={1.75} />
            </button>
          </div>
          {presetNameError && (
            <p
              id={nameErrorId}
              role="alert"
              data-testid="keyer-preset-name-error"
              className="m-0 break-words rounded-[2px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-1.5 py-0.5 text-[10px] font-medium leading-snug text-[var(--status-danger-on-solid)]"
            >
              {presetNameError}
            </p>
          )}
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              disabled={disabled}
              value={presetNoteDraft}
              data-testid="keyer-preset-note-input"
              placeholder="撮影メモ（照明条件・注意点など）"
              aria-label="撮影メモ"
              aria-invalid={presetNoteError ? true : undefined}
              aria-describedby={presetNoteError ? noteErrorId : undefined}
              onFocus={() => {
                focusedFieldRef.current = "note";
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "note") focusedFieldRef.current = null;
              }}
              onChange={(e) => {
                setPresetNoteDraft(e.target.value);
                if (presetNoteError) setPresetNoteError(null);
              }}
              onKeyDown={(e) =>
                handleEditingInputKeyDown(e, undefined, () => {
                  setPresetNoteDraft("");
                  setPresetNoteError(null);
                })
              }
              className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                presetNoteError ? "border-[var(--status-danger)]" : "border-[var(--border-subtle)]"
              }`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="keyer-preset-save-button"
              onKeyDown={guardButtonRepeat}
              onClick={handleSaveCustomPreset}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] transition-opacity ${DISABLED_CONTROL_CLS}`}
            >
              <Save className="h-3 w-3 shrink-0" strokeWidth={1.75} />
              保存
            </button>
          </div>
          {presetNoteError && (
            <p
              id={noteErrorId}
              role="alert"
              data-testid="keyer-preset-note-error"
              className="m-0 break-words rounded-[2px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-1.5 py-0.5 text-[10px] font-medium leading-snug text-[var(--status-danger-on-solid)]"
            >
              {presetNoteError}
            </p>
          )}
        </div>

        {presetFeedback && (
          <p
            data-testid="keyer-preset-feedback"
            role={presetFeedback.kind === "error" ? "alert" : "status"}
            className={`m-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              presetFeedback.kind === "error"
                ? "border-[var(--status-danger)] bg-[var(--status-danger)] font-medium text-[var(--status-danger-on-solid)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {presetFeedback.text}
          </p>
        )}

        {/* Search & Favorites Filter */}
        <div className="flex flex-wrap items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
              strokeWidth={1.75}
            />
            <input
              type="search"
              disabled={disabled}
              value={presetSearchQuery}
              data-testid="keyer-preset-search-input"
              placeholder="設定名・メモ・色で検索"
              aria-label="自作設定を検索"
              aria-invalid={presetSearchError ? true : undefined}
              aria-describedby={presetSearchError ? searchErrorId : undefined}
              onFocus={() => {
                focusedFieldRef.current = "search";
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "search") focusedFieldRef.current = null;
              }}
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={(e) =>
                handleEditingInputKeyDown(e, undefined, () => {
                  setPresetSearchQuery(lastValidSearchQuery);
                  setPresetSearchError(null);
                })
              }
              className={`w-full rounded-[2px] border bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                presetSearchError
                  ? "border-[var(--status-danger)]"
                  : "border-[var(--border-subtle)]"
              }`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="keyer-preset-fav-filter"
            aria-pressed={favoritesOnly}
            onKeyDown={guardButtonRepeat}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
              favoritesOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            お気に入り
          </button>
        </div>
        {presetSearchError && (
          <p
            id={searchErrorId}
            role="alert"
            data-testid="keyer-preset-search-error"
            className="m-0 break-words rounded-[2px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-1.5 py-0.5 text-[10px] font-medium leading-snug text-[var(--status-danger-on-solid)]"
          >
            {presetSearchError}
          </p>
        )}

        {/* Custom Preset List */}
        {filteredCustomPresets.length === 0 ? (
          <p
            data-testid="keyer-custom-presets-empty"
            className="m-0 break-words rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "まだ自作設定がありません。現在の調整を名前付きで保存できます。"
              : "条件に一致する自作設定はありません。"}
          </p>
        ) : (
          <ul
            data-testid="keyer-custom-presets-list"
            className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto p-0"
          >
            {keyedCustomPresets.map(({ preset, renderKey }) => {
              const isFav = favoriteIdSet.has(preset.id);
              const modeBadge = preset.params.mode === "chroma" ? "クロマ" : "ルマ";
              return (
                <li
                  key={renderKey}
                  data-testid="keyer-custom-preset-item"
                  className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                      style={{
                        backgroundColor:
                          preset.params.mode === "chroma"
                            ? preset.params.keyColorHex
                            : preset.params.lumaMode === "white"
                              ? "var(--text-primary)"
                              : "var(--bg-canvas)",
                      }}
                    />
                    <span className="min-w-0 flex-1 break-words text-[10px] font-medium text-[var(--text-primary)]">
                      {preset.name}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
                      {modeBadge}
                    </span>
                  </div>
                  {preset.note && (
                    <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-muted)]">
                      {preset.note}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="keyer-custom-preset-fav-button"
                      aria-pressed={isFav}
                      title={isFav ? "お気に入り固定を解除" : "お気に入り固定する"}
                      aria-label={`${preset.name}をお気に入り切替`}
                      onKeyDown={guardButtonRepeat}
                      onClick={() => handleToggleFavorite(preset)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border transition-colors ${DISABLED_CONTROL_CLS} ${
                        isFav
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="keyer-custom-preset-apply-button"
                      onKeyDown={guardButtonRepeat}
                      onClick={() => handleApplyCustomPreset(preset)}
                      className={`whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="keyer-custom-preset-delete-button"
                      title={`${preset.name}を削除`}
                      aria-label={`${preset.name}を削除`}
                      onKeyDown={guardButtonRepeat}
                      onClick={() => handleDeleteCustomPreset(preset)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition-colors hover:border-[var(--status-danger)] hover:bg-[var(--status-danger)] hover:text-[var(--status-danger-on-solid)] ${DISABLED_CONTROL_CLS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* JSON Pack Export / Import Drawer */}
        {exchangeOpen && (
          <div
            data-testid="keyer-exchange-drawer"
            className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                設定集の共有データ（JSON）
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="keyer-export-json-button"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleExportPresetsJson}
                  className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  書き出し
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="keyer-copy-json-button"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleCopyExportJson}
                  className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  複製
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="keyer-download-json-button"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleDownloadExportJson}
                  className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  ファイル保存
                </button>
              </div>
            </div>

            {exportJsonText && (
              <textarea
                readOnly
                rows={4}
                disabled={disabled}
                value={exportJsonText}
                data-testid="keyer-export-json-textarea"
                aria-label="書き出した設定データ"
                className={`font-timecode w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none ${DISABLED_CONTROL_CLS}`}
              />
            )}

            <div className="flex min-w-0 flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor={importPolicyId}
                  className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id={importPolicyId}
                  disabled={disabled}
                  value={importPolicy}
                  data-testid="keyer-import-policy-select"
                  onChange={(e) => setImportPolicy(e.target.value as ChromaKeyPresetConflictPolicy)}
                  className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </div>
              <textarea
                rows={3}
                disabled={disabled}
                value={importJsonText}
                data-testid="keyer-import-json-textarea"
                placeholder="受け取った JSON 設定データを貼り付け"
                aria-label="取り込む設定データ"
                aria-invalid={importError ? true : undefined}
                aria-describedby={importError ? importErrorId : undefined}
                onFocus={() => {
                  focusedFieldRef.current = "import";
                }}
                onBlur={() => {
                  if (focusedFieldRef.current === "import") focusedFieldRef.current = null;
                }}
                onChange={(e) => {
                  setImportJsonText(e.target.value);
                  if (importError) setImportError(null);
                }}
                onKeyDown={(e) => handleEditingInputKeyDown(e)}
                className={`font-timecode w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                  importError ? "border-[var(--status-danger)]" : "border-[var(--border-subtle)]"
                }`}
              />
              {importError && (
                <p
                  id={importErrorId}
                  role="alert"
                  data-testid="keyer-import-error"
                  className="m-0 break-words rounded-[2px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-1.5 py-1 text-[10px] font-medium leading-snug text-[var(--status-danger-on-solid)]"
                >
                  {importError}
                </p>
              )}
              <button
                type="button"
                disabled={disabled}
                data-testid="keyer-import-json-button"
                onKeyDown={guardButtonRepeat}
                onClick={handleImportPresetsJson}
                className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
              >
                <Upload className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                設定を取り込む
              </button>
            </div>

            {exchangeFeedback && (
              <p
                data-testid="keyer-exchange-feedback"
                role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                className={`m-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  exchangeFeedback.kind === "error"
                    ? "border-[var(--status-danger)] bg-[var(--status-danger)] font-medium text-[var(--status-danger-on-solid)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {exchangeFeedback.text}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Rotoscope Garbage & Holdout Matte Studio */}
      <RotoMatteStudioPanel projectId={projectId} clipId={clipScopeKey} disabled={disabled} />
    </section>
  );
}
