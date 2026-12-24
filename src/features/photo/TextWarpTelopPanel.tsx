import {
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Redo2,
  RotateCcw,
  Search,
  Share2,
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
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { JapaneseTypographyStudioPanel } from "./JapaneseTypographyStudioPanel";
import {
  applyTelopStylePreset,
  buildTextGradientCss,
  createDefaultTextWarpTelopConfig,
  hasActiveTextWarpTelop,
  isDefaultTextWarpTelopConfig,
  TELOP_STYLE_PRESETS,
  TEXT_WARP_KINDS,
  type TelopPresetId,
  type TelopStrokeSlotId,
  type TelopStrokeSpec,
  type TextWarpKind,
  type TextWarpTelopConfig,
} from "./textWarpTelopEngine";
import {
  areTelopConfigsEqual,
  cloneTelopConfig,
  copyTelopConfigToClipboard,
  countTelopConfigDiff,
  deleteTelopPreset,
  detectActiveTelopPresetId,
  exportTelopPackJson,
  filterTelopPresets,
  importTelopPackJson,
  loadTelopPresets,
  persistTelopPresets,
  readTelopConfigFromClipboard,
  saveTelopPreset,
  TELOP_PACK_SCHEMA,
  TELOP_PRESET_STORAGE_KEY,
  TELOP_UNDO_LIMIT,
  type TelopImportDuplicatePolicy,
  type TelopPresetStoreState,
  type TelopStyleEntry,
  toggleTelopFavorite,
} from "./textWarpTelopPresetStore";

export interface TextWarpTelopPanelProps {
  config: TextWarpTelopConfig;
  layerName?: string;
  isTextLayer?: boolean;
  disabled?: boolean;
  onChange: (next: TextWarpTelopConfig) => void;
  onReset?: () => void;
  /** Optional layer/project scope key to reset panel-local undo/AB slots on external switch */
  scopeKey?: string;
}

const MAX_NAME_LEN = 48;
const MAX_NOTE_LEN = 120;
const MAX_SEARCH_LEN = 120;
const JSON_MAX_UTF8_BYTES = 1_048_576;
const JSON_MAX_DEPTH = 16;
const JSON_MAX_NODES = 10_000;
const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const textEncoder = new TextEncoder();

type FocusedField = "name" | "note" | "search" | "share" | null;

/** タブ・改行以外の制御文字・不可視文字を検出 */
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

function hasForbiddenKeyInRawJson(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '"') continue;
    let j = i + 1;
    let esc = false;
    while (j < raw.length) {
      const c = raw[j];
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') break;
      j += 1;
    }
    if (j >= raw.length) return false;
    let k = j + 1;
    while (k < raw.length && /\s/.test(raw[k])) k += 1;
    if (raw[k] === ":") {
      try {
        const decoded = JSON.parse(raw.slice(i, j + 1));
        if (typeof decoded === "string" && FORBIDDEN_JSON_KEYS.has(decoded)) {
          return true;
        }
      } catch {
        // 構文破損は JSON.parse に任せる
      }
    }
    i = j;
  }
  return false;
}

function inspectTelopPackJsonStrict(raw: string): string | null {
  if (textEncoder.encode(raw).byteLength > JSON_MAX_UTF8_BYTES) {
    return "共有データが上限（1 MiB）を超えているため取り込めません。";
  }
  if (hasForbiddenKeyInRawJson(raw)) {
    return "共有データに許可されていないキー名が含まれています。";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "JSON の形式が壊れているため取り込めませんでした。";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "共有パックの構造が正しくありません。";
  }
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 1 }];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodeCount += 1;
    if (nodeCount > JSON_MAX_NODES) {
      return `共有データの要素数が上限（${JSON_MAX_NODES}件）を超えています。`;
    }
    const { value, depth } = current;
    if (typeof value === "number" && !Number.isFinite(value)) {
      return "共有データに無限大または非数値（1e309 等）が含まれています。";
    }
    if (!value || typeof value !== "object") continue;
    if (depth > JSON_MAX_DEPTH) {
      return `共有データの入れ子深さが上限（${JSON_MAX_DEPTH}段）を超えています。`;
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
        return "共有データに許可されていないキー名が含まれています。";
      }
      if (hasDisallowedControlChars(key, false)) {
        return "共有データのキー名に使用できない制御文字が含まれています。";
      }
      stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 });
    }
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== TELOP_PACK_SCHEMA) {
    return "対応していない共有パック形式です。";
  }
  if (!Array.isArray(pack.styles)) {
    return "共有パックにスタイル一覧が含まれていません。";
  }
  if (pack.styles.length === 0) {
    return "共有パックのスタイル一覧が空のため、取り込みできる項目がありません。";
  }
  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  let validEntryCount = 0;
  for (const item of pack.styles) {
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
      // ストアの stripTelopControlChars と同じ規則（0x20未満/0x7f除去 + trim + MAX_NAME_LEN）
      let cleaned = "";
      for (let i = 0; i < entry.name.length; i += 1) {
        const code = entry.name.charCodeAt(i);
        if (code >= 0x20 && code !== 0x7f) cleaned += entry.name[i];
      }
      cleaned = cleaned.trim().slice(0, MAX_NAME_LEN);
      const key = cleaned.toLowerCase();
      if (key.length > 0) {
        validEntryCount += 1;
        if (seenNames.has(key)) {
          return `取り込みデータ内に同じ名前（${cleaned}）が重複しています。`;
        }
        seenNames.add(key);
      }
    }
  }
  if (validEntryCount === 0) {
    return "共有パックに有効なスタイル項目がないため取り込めませんでした。";
  }
  return null;
}

/** ストア（getSafeStorage）と同じ解決順（window.localStorage のみ）で読み返し照合 */
function getTelopStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function buildExpectedTelopStoredJson(state: TelopPresetStoreState): string {
  const validIds = new Set(state.styles.map((s) => s.id));
  return JSON.stringify({
    styles: state.styles.map((s) => ({
      id: s.id,
      name: s.name,
      note: s.note,
      config: cloneTelopConfig(s.config),
      updatedAt: s.updatedAt,
    })),
    favoriteIds: state.favoriteIds.filter((id) => validIds.has(id)),
  });
}

function verifyTelopSnapshotPersisted(
  expected: TelopPresetStoreState,
): { ok: true } | { ok: false; reason: string } {
  const storage = getTelopStorageSafe();
  if (!storage) return { ok: true };
  let raw: string | null;
  try {
    raw = storage.getItem(TELOP_PRESET_STORAGE_KEY);
  } catch {
    return { ok: false, reason: "保存領域の読み取りに失敗しました。" };
  }
  if (raw === null) {
    return { ok: false, reason: "保存領域への書き込みが確認できませんでした。" };
  }
  let actualParsed: unknown;
  let expectedParsed: unknown;
  try {
    actualParsed = JSON.parse(raw);
    expectedParsed = JSON.parse(buildExpectedTelopStoredJson(expected));
  } catch {
    return { ok: false, reason: "保存データの検証に失敗しました。" };
  }
  if (JSON.stringify(actualParsed) !== JSON.stringify(expectedParsed)) {
    return { ok: false, reason: "保存後の内容が一致しませんでした。" };
  }
  return { ok: true };
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return `${fallback}（${err.message.trim()}）`;
  }
  return fallback;
}

/**
 * YouTubeサムネイル向けの非破壊ワープ文字変形・二重／三重袋文字縁取り・文字グラデーション塗りパネル。
 * 1280×720 でも崩れない省スペース設計・純日本語表記・単一リセットボタン。
 */
export function TextWarpTelopPanel({
  config,
  layerName,
  isTextLayer = true,
  disabled = false,
  onChange,
  onReset,
  scopeKey,
}: TextWarpTelopPanelProps) {
  const idPrefix = useId();
  const nameErrorId = `${idPrefix}-name-error`;
  const noteErrorId = `${idPrefix}-note-error`;
  const searchErrorId = `${idPrefix}-search-error`;
  const shareErrorId = `${idPrefix}-share-error`;

  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const isActive = hasActiveTextWarpTelop(config);
  const isDefault = isDefaultTextWarpTelopConfig(config);
  const matchedPresetId = useMemo(() => detectActiveTelopPresetId(config), [config]);

  // Custom styles, shared clipboard, A/B comparison, dedicated Undo/Redo & JSON share drawer
  const [presetStore, setPresetStore] = useState<TelopPresetStoreState>(() => loadTelopPresets());
  const [styleNameInput, setStyleNameInput] = useState("");
  const [styleNoteInput, setStyleNoteInput] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [lastValidSearchQuery, setLastValidSearchQuery] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(() => readTelopConfigFromClipboard() !== null);
  const [undoStack, setUndoStack] = useState<TextWarpTelopConfig[]>([]);
  const [redoStack, setRedoStack] = useState<TextWarpTelopConfig[]>([]);
  const [slotA, setSlotA] = useState<TextWarpTelopConfig | null>(null);
  const [slotB, setSlotB] = useState<TextWarpTelopConfig | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("B");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareJson, setShareJson] = useState("");
  const [lastExportedJson, setLastExportedJson] = useState("");
  const [shareError, setShareError] = useState<string | null>(null);
  const [duplicatePolicy, setDuplicatePolicy] = useState<TelopImportDuplicatePolicy>("skip");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const lastEmittedRef = useRef<TextWarpTelopConfig>(cloneTelopConfig(config));
  const prevScopeRef = useRef<string | undefined>(scopeKey);
  const prevLayerRef = useRef<string | undefined>(layerName);
  const focusedFieldRef = useRef<FocusedField>(null);
  const revertingRef = useRef<boolean>(false);
  const opLocksRef = useRef<Set<string>>(new Set());
  const pendingObjectUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const warpDisabled = disabled || config.warp.kind === "none";
  const shadowSliderDisabled = disabled || !config.shadow.enabled;
  const gradientSliderDisabled = disabled || !config.gradientFill.enabled;
  const innerOutline = config.outlines[0];
  const middleOutline = config.outlines[1];
  const outerOutline = config.outlines[2];

  const latestRef = useRef({
    disabled,
    styleNameInput,
    styleNoteInput,
    searchQuery,
    lastValidSearchQuery,
    shareOpen,
  });
  latestRef.current = {
    disabled,
    styleNameInput,
    styleNoteInput,
    searchQuery,
    lastValidSearchQuery,
    shareOpen,
  };

  // disabled 遷移時にフォーカス追跡を解除（下書きは保持し、Escape で即ドロワー閉鎖可能にする）
  useEffect(() => {
    if (disabled) {
      focusedFieldRef.current = null;
    }
  }, [disabled]);

  // アンマウント時に Object URL とタイマーを回収
  useEffect(() => {
    const urls = pendingObjectUrlsRef.current;
    const timers = pendingTimersRef.current;
    return () => {
      for (const url of urls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // 解放済み無視
        }
      }
      urls.clear();
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const prevRef = useRef({
    layerName,
    disabled,
    warpKind: config.warp.kind,
    warpDisabled,
    shadowSliderDisabled,
    gradientSliderDisabled,
    innerEnabled: innerOutline.enabled,
    middleEnabled: middleOutline.enabled,
    outerEnabled: outerOutline.enabled,
    bendPercent: config.warp.bendPercent,
    horizontalDistort: config.warp.horizontalDistort,
    verticalDistort: config.warp.verticalDistort,
    innerWidth: innerOutline.widthPx,
    middleWidth: middleOutline.widthPx,
    outerWidth: outerOutline.widthPx,
    shadowBlur: config.shadow.blurPx,
    gradientAngle: config.gradientFill.angleDeg,
  });

  useEffect(() => {
    const prev = prevRef.current;
    const disabledChanged =
      prev.warpKind !== config.warp.kind ||
      (disabled && !prev.disabled) ||
      (warpDisabled && !prev.warpDisabled) ||
      (shadowSliderDisabled && !prev.shadowSliderDisabled) ||
      (gradientSliderDisabled && !prev.gradientSliderDisabled) ||
      (sliderDrafts.isKeyDragging("outline:inner") && !innerOutline.enabled) ||
      (sliderDrafts.isKeyDragging("outline:middle") && !middleOutline.enabled) ||
      (sliderDrafts.isKeyDragging("outline:outer") && !outerOutline.enabled);
    const draggedChanged =
      prev.layerName !== layerName ||
      (sliderDrafts.isKeyDragging("warp:bend") && prev.bendPercent !== config.warp.bendPercent) ||
      (sliderDrafts.isKeyDragging("warp:hdistort") &&
        prev.horizontalDistort !== config.warp.horizontalDistort) ||
      (sliderDrafts.isKeyDragging("warp:vdistort") &&
        prev.verticalDistort !== config.warp.verticalDistort) ||
      (sliderDrafts.isKeyDragging("outline:inner") && prev.innerWidth !== innerOutline.widthPx) ||
      (sliderDrafts.isKeyDragging("outline:middle") &&
        prev.middleWidth !== middleOutline.widthPx) ||
      (sliderDrafts.isKeyDragging("outline:outer") && prev.outerWidth !== outerOutline.widthPx) ||
      (sliderDrafts.isKeyDragging("shadow:blur") && prev.shadowBlur !== config.shadow.blurPx) ||
      (sliderDrafts.isKeyDragging("gradient:angle") &&
        prev.gradientAngle !== config.gradientFill.angleDeg);
    if (disabledChanged || draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevRef.current = {
      layerName,
      disabled,
      warpKind: config.warp.kind,
      warpDisabled,
      shadowSliderDisabled,
      gradientSliderDisabled,
      innerEnabled: innerOutline.enabled,
      middleEnabled: middleOutline.enabled,
      outerEnabled: outerOutline.enabled,
      bendPercent: config.warp.bendPercent,
      horizontalDistort: config.warp.horizontalDistort,
      verticalDistort: config.warp.verticalDistort,
      innerWidth: innerOutline.widthPx,
      middleWidth: middleOutline.widthPx,
      outerWidth: outerOutline.widthPx,
      shadowBlur: config.shadow.blurPx,
      gradientAngle: config.gradientFill.angleDeg,
    };
  }, [
    layerName,
    disabled,
    config.warp.kind,
    warpDisabled,
    shadowSliderDisabled,
    gradientSliderDisabled,
    innerOutline.enabled,
    innerOutline.widthPx,
    middleOutline.enabled,
    middleOutline.widthPx,
    outerOutline.enabled,
    outerOutline.widthPx,
    config.warp.bendPercent,
    config.warp.horizontalDistort,
    config.warp.verticalDistort,
    config.shadow.blurPx,
    config.gradientFill.angleDeg,
    sliderDrafts,
  ]);

  const displayBend = Math.round(sliderDrafts.getValue("warp:bend", config.warp.bendPercent));
  const displayHDistort = Math.round(
    sliderDrafts.getValue("warp:hdistort", config.warp.horizontalDistort),
  );
  const displayVDistort = Math.round(
    sliderDrafts.getValue("warp:vdistort", config.warp.verticalDistort),
  );
  const displayShadowBlur = Math.round(sliderDrafts.getValue("shadow:blur", config.shadow.blurPx));
  const displayGradientAngle = Math.round(
    sliderDrafts.getValue("gradient:angle", config.gradientFill.angleDeg),
  );

  const stops = config.gradientFill.stops;
  const startColor = stops[0]?.color ?? "#fff7b2";
  const midColor = stops[1]?.color ?? "#ffbe1a";
  const endColor = stops[2]?.color ?? stops[stops.length - 1]?.color ?? "#c96a00";

  // scopeKey 指定時は scopeKey 変更時のみ全初期化（layerName リネームで誤爆しない）
  useEffect(() => {
    const scopeChanged =
      scopeKey !== undefined
        ? prevScopeRef.current !== scopeKey
        : prevScopeRef.current !== scopeKey || prevLayerRef.current !== layerName;
    const externalChanged = !areTelopConfigsEqual(config, lastEmittedRef.current);

    if (scopeChanged) {
      prevScopeRef.current = scopeKey;
      prevLayerRef.current = layerName;
      lastEmittedRef.current = cloneTelopConfig(config);
      sliderDrafts.cancelActive(undefined, false);
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot("B");
      setStyleNameInput("");
      setStyleNoteInput("");
      setNameError(null);
      setNoteError(null);
      setSearchQuery("");
      setLastValidSearchQuery("");
      setSearchError(null);
      setFavoritesOnly(false);
      setShareJson("");
      setLastExportedJson("");
      setShareError(null);
      setFeedback(null);
      focusedFieldRef.current = null;
      return;
    }

    prevLayerRef.current = layerName;
    if (externalChanged) {
      lastEmittedRef.current = cloneTelopConfig(config);
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot("B");
      // 同一対象の外部更新では編集中下書きを破壊しない
    }
  }, [scopeKey, layerName, config, sliderDrafts]);

  const revertFocusedField = useCallback((): boolean => {
    if (latestRef.current.disabled) return false;
    const field = focusedFieldRef.current;
    const latest = latestRef.current;
    if (field === "name" && latest.styleNameInput.length > 0) {
      revertingRef.current = true;
      setStyleNameInput("");
      setNameError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    if (field === "note" && latest.styleNoteInput.length > 0) {
      revertingRef.current = true;
      setStyleNoteInput("");
      setNoteError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    if (field === "search" && latest.searchQuery !== latest.lastValidSearchQuery) {
      revertingRef.current = true;
      setSearchQuery(latest.lastValidSearchQuery);
      setSearchError(null);
      queueMicrotask(() => {
        revertingRef.current = false;
      });
      return true;
    }
    return false;
  }, []);

  // 共有ドロワー開放中のみ window capture 経路の Escape LIFO ハンドラへ登録
  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      if (revertFocusedField()) return;
      setShareOpen(false);
    });
  }, [shareOpen, revertFocusedField]);

  const acquireOpLock = (op: string, targetId = "default"): (() => void) | null => {
    const key = `${op}\u0000${targetId}`;
    if (opLocksRef.current.has(key)) return null;
    opLocksRef.current.add(key);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      queueMicrotask(() => {
        opLocksRef.current.delete(key);
      });
    };
  };

  /** 最新ストアを記憶域から読み合わせて複数マウント間の消失更新を防ぐ */
  const readLatestStore = (): TelopPresetStoreState => {
    return getTelopStorageSafe() ? loadTelopPresets() : presetStore;
  };

  /** コールバック例外を検知して履歴・A/B・ref を完全ロールバック */
  const emitCoreChange = (
    nextConfig: TextWarpTelopConfig,
    options?: {
      recordUndo?: boolean;
      nextUndoStack?: TextWarpTelopConfig[];
      nextRedoStack?: TextWarpTelopConfig[];
      nextSlotA?: TextWarpTelopConfig | null;
      nextSlotB?: TextWarpTelopConfig | null;
      nextActiveSlot?: "A" | "B";
      feedback?: { kind: "ok" | "error"; text: string };
    },
  ): boolean => {
    const prevSnapshot = cloneTelopConfig(config);
    const prevLastEmitted = lastEmittedRef.current;
    const prevUndo = undoStack;
    const prevRedo = redoStack;
    const prevSlotA = slotA;
    const prevSlotB = slotB;
    const prevActiveSlot = activeSlot;

    const normalizedNext: TextWarpTelopConfig = {
      ...nextConfig,
      presetId: detectActiveTelopPresetId(nextConfig),
    };
    const nextUndo =
      options?.nextUndoStack ??
      (options?.recordUndo !== false && !areTelopConfigsEqual(prevSnapshot, normalizedNext)
        ? [...undoStack.slice(-(TELOP_UNDO_LIMIT - 1)), prevSnapshot]
        : undoStack);
    const nextRedo =
      options?.nextRedoStack ??
      (options?.recordUndo !== false && !areTelopConfigsEqual(prevSnapshot, normalizedNext)
        ? []
        : redoStack);

    lastEmittedRef.current = cloneTelopConfig(normalizedNext);
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    if (options?.nextSlotA !== undefined) setSlotA(options.nextSlotA);
    if (options?.nextSlotB !== undefined) setSlotB(options.nextSlotB);
    if (options?.nextActiveSlot !== undefined) setActiveSlot(options.nextActiveSlot);

    try {
      onChange(normalizedNext);
    } catch (err) {
      lastEmittedRef.current = prevLastEmitted;
      setUndoStack(prevUndo);
      setRedoStack(prevRedo);
      setSlotA(prevSlotA);
      setSlotB(prevSlotB);
      setActiveSlot(prevActiveSlot);
      setFeedback({
        kind: "error",
        text: formatErrorMessage(err, "スタイルの反映に失敗したため直前の状態へ戻しました。"),
      });
      return false;
    }

    if (options?.feedback) {
      setFeedback(options.feedback);
    }
    return true;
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

  const handleToggleEnabled = () => {
    if (disabled) return;
    const release = acquireOpLock("toggleEnabled");
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      emitCoreChange({
        ...config,
        enabled: !config.enabled,
      });
    } finally {
      release();
    }
  };

  const handleReset = () => {
    if (disabled) return;
    const release = acquireOpLock("reset");
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      const defaults = createDefaultTextWarpTelopConfig();
      if (onReset) {
        const prevLastEmitted = lastEmittedRef.current;
        const prevUndo = undoStack;
        const prevRedo = redoStack;
        lastEmittedRef.current = cloneTelopConfig(defaults);
        if (!areTelopConfigsEqual(config, defaults)) {
          setUndoStack((prev) => [
            ...prev.slice(-(TELOP_UNDO_LIMIT - 1)),
            cloneTelopConfig(config),
          ]);
          setRedoStack([]);
        }
        try {
          onReset();
        } catch (err) {
          lastEmittedRef.current = prevLastEmitted;
          setUndoStack(prevUndo);
          setRedoStack(prevRedo);
          setFeedback({
            kind: "error",
            text: formatErrorMessage(err, "リセットの反映に失敗したため直前の状態へ戻しました。"),
          });
        }
        return;
      }
      emitCoreChange(defaults);
    } finally {
      release();
    }
  };

  const handleApplyPreset = (presetId: TelopPresetId) => {
    if (disabled || (config.enabled && matchedPresetId === presetId)) return;
    const release = acquireOpLock("preset", presetId);
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      emitCoreChange(applyTelopStylePreset(presetId));
    } finally {
      release();
    }
  };

  const handleSelectWarpKind = (kind: TextWarpKind) => {
    if (disabled) return;
    if (config.warp.kind === kind && (kind === "none" || config.enabled)) return;
    const release = acquireOpLock("warpKind", kind);
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      const nextBend =
        kind === "none" ? 0 : config.warp.bendPercent === 0 ? 25 : config.warp.bendPercent;
      emitCoreChange({
        ...config,
        enabled: kind === "none" ? config.enabled : true,
        presetId: null,
        warp: {
          ...config.warp,
          kind,
          bendPercent: nextBend,
        },
      });
    } finally {
      release();
    }
  };

  const handleWarpField = (
    field: "bendPercent" | "horizontalDistort" | "verticalDistort",
    value: number,
  ) => {
    if (disabled || !Number.isFinite(value)) return;
    const rounded = Math.round(value);
    if (config.enabled && config.warp[field] === rounded) return;
    emitCoreChange({
      ...config,
      enabled: true,
      presetId: null,
      warp: {
        ...config.warp,
        [field]: rounded,
      },
    });
  };

  const handleOutlinePatch = (
    slotId: TelopStrokeSlotId,
    patch: Partial<Pick<TelopStrokeSpec, "enabled" | "color" | "widthPx">>,
  ) => {
    if (disabled) return;
    const current = config.outlines.find((stroke) => stroke.id === slotId);
    if (!current) return;
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
    const nextColor = patch.color !== undefined ? patch.color : current.color;
    const nextWidth = patch.widthPx !== undefined ? Math.round(patch.widthPx) : current.widthPx;
    if (
      config.enabled &&
      nextEnabled === current.enabled &&
      nextColor.toLowerCase() === current.color.toLowerCase() &&
      nextWidth === current.widthPx
    ) {
      return;
    }
    const nextOutlines = config.outlines.map((stroke) =>
      stroke.id === slotId
        ? { ...stroke, enabled: nextEnabled, color: nextColor, widthPx: nextWidth }
        : stroke,
    ) as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];
    emitCoreChange({
      ...config,
      enabled: true,
      presetId: null,
      outlines: nextOutlines,
    });
  };

  const handleGradientStopColor = (stopIndex: 0 | 1 | 2, color: string) => {
    if (disabled) return;
    const nextColors: [string, string, string] = [startColor, midColor, endColor];
    if (
      config.enabled &&
      config.gradientFill.enabled &&
      nextColors[stopIndex].toLowerCase() === color.toLowerCase()
    ) {
      return;
    }
    nextColors[stopIndex] = color;
    emitCoreChange({
      ...config,
      enabled: true,
      presetId: null,
      gradientFill: {
        ...config.gradientFill,
        enabled: true,
        stops: [
          { offset: 0, color: nextColors[0] },
          { offset: 0.5, color: nextColors[1] },
          { offset: 1, color: nextColors[2] },
        ],
      },
    });
  };

  const handleUndo = () => {
    if (disabled || undoStack.length === 0) return;
    const release = acquireOpLock("undo");
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      const target = undoStack[undoStack.length - 1];
      const currentSnapshot = cloneTelopConfig(config);
      emitCoreChange(target, {
        recordUndo: false,
        nextUndoStack: undoStack.slice(0, -1),
        nextRedoStack: [...redoStack.slice(-(TELOP_UNDO_LIMIT - 1)), currentSnapshot],
        feedback: { kind: "ok", text: "スタイル操作を元に戻しました。" },
      });
    } finally {
      release();
    }
  };

  const handleRedo = () => {
    if (disabled || redoStack.length === 0) return;
    const release = acquireOpLock("redo");
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      const target = redoStack[redoStack.length - 1];
      const currentSnapshot = cloneTelopConfig(config);
      emitCoreChange(target, {
        recordUndo: false,
        nextRedoStack: redoStack.slice(0, -1),
        nextUndoStack: [...undoStack.slice(-(TELOP_UNDO_LIMIT - 1)), currentSnapshot],
        feedback: { kind: "ok", text: "スタイル操作をやり直しました。" },
      });
    } finally {
      release();
    }
  };

  const handleCopy = () => {
    if (disabled) return;
    const release = acquireOpLock("copy");
    if (!release) return;
    try {
      copyTelopConfigToClipboard(config);
      setHasClipboard(true);
      setFeedback({ kind: "ok", text: "現在のワープ・袋文字設定をコピーしました。" });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: formatErrorMessage(err, "スタイル設定のコピーに失敗しました。"),
      });
    } finally {
      release();
    }
  };

  const handlePaste = () => {
    if (disabled) return;
    const release = acquireOpLock("paste");
    if (!release) return;
    try {
      const copied = readTelopConfigFromClipboard();
      if (!copied) {
        setHasClipboard(false);
        setFeedback({ kind: "error", text: "貼り付けできるコピー設定がありません。" });
        return;
      }
      sliderDrafts.cancelActive(undefined, false);
      emitCoreChange(copied, {
        feedback: { kind: "ok", text: "コピー済みのスタイル設定を貼り付けました。" },
      });
    } finally {
      release();
    }
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA(cloneTelopConfig(config));
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "現在のデザインを案Aに記録しました。" });
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    const release = acquireOpLock("toggleAB");
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      if (activeSlot === "B") {
        emitCoreChange(slotA, {
          recordUndo: false,
          nextSlotB: cloneTelopConfig(config),
          nextActiveSlot: "A",
        });
      } else {
        const targetB = slotB ?? config;
        emitCoreChange(targetB, {
          recordUndo: false,
          nextActiveSlot: "B",
        });
      }
    } finally {
      release();
    }
  };

  const handleClearAb = () => {
    setSlotA(null);
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "比較用の案A控えを解除しました。" });
  };

  const applyPersistedTelopTransition = (
    baseState: TelopPresetStoreState,
    nextState: TelopPresetStoreState,
    actionLabel: string,
  ): boolean => {
    const verified = verifyTelopSnapshotPersisted(nextState);
    if (!verified.ok) {
      persistTelopPresets(baseState);
      setPresetStore(baseState);
      setFeedback({
        kind: "error",
        text: `${actionLabel}の保存を確認できなかったため直前の状態へ戻しました（${verified.reason}）。`,
      });
      return false;
    }
    setPresetStore(nextState);
    return true;
  };

  const handleSaveStyle = () => {
    if (disabled) return;
    const release = acquireOpLock("saveStyle");
    if (!release) return;
    try {
      const nameCheck = validateTextInput(styleNameInput, MAX_NAME_LEN, "スタイル名");
      if (!nameCheck.ok) {
        setNameError(nameCheck.error);
        setFeedback({ kind: "error", text: nameCheck.error });
        return;
      }
      const noteCheck = validateTextInput(styleNoteInput, MAX_NOTE_LEN, "用途メモ");
      if (!noteCheck.ok) {
        setNoteError(noteCheck.error);
        setFeedback({ kind: "error", text: noteCheck.error });
        return;
      }
      setNameError(null);
      setNoteError(null);

      const baseState = readLatestStore();
      const res = saveTelopPreset(baseState, {
        name: nameCheck.normalized,
        note: noteCheck.normalized,
        config,
      });
      if (res.error || !res.savedStyle) {
        const msg = res.error ?? "保存に失敗しました。";
        setNameError(msg);
        setFeedback({ kind: "error", text: msg });
        return;
      }
      if (!applyPersistedTelopTransition(baseState, res.nextState, "自作スタイル")) {
        return;
      }
      setStyleNameInput("");
      setStyleNoteInput("");
      setFeedback({
        kind: "ok",
        text: res.updatedExisting
          ? `「${res.savedStyle.name}」を更新しました。`
          : `「${res.savedStyle.name}」を保存しました。`,
      });
    } finally {
      release();
    }
  };

  const handleApplyStyle = (style: TelopStyleEntry) => {
    if (disabled) return;
    const release = acquireOpLock("applyStyle", style.id);
    if (!release) return;
    try {
      sliderDrafts.cancelActive(undefined, false);
      emitCoreChange(style.config, {
        feedback: { kind: "ok", text: `「${style.name}」を適用しました。` },
      });
    } finally {
      release();
    }
  };

  const handleToggleFavorite = (styleId: string) => {
    if (disabled) return;
    const release = acquireOpLock("toggleFavorite", styleId);
    if (!release) return;
    try {
      const baseState = readLatestStore();
      const nextState = toggleTelopFavorite(baseState, styleId);
      if (nextState === baseState) {
        setPresetStore(baseState);
        return;
      }
      applyPersistedTelopTransition(baseState, nextState, "お気に入り変更");
    } finally {
      release();
    }
  };

  const handleDeleteStyle = (style: TelopStyleEntry) => {
    if (disabled) return;
    const release = acquireOpLock("deleteStyle", style.id);
    if (!release) return;
    try {
      const baseState = readLatestStore();
      const nextState = deleteTelopPreset(baseState, style.id);
      if (nextState === baseState) {
        setPresetStore(baseState);
        return;
      }
      if (!applyPersistedTelopTransition(baseState, nextState, "スタイル削除")) {
        return;
      }
      setFeedback({ kind: "ok", text: `「${style.name}」を削除しました。` });
    } finally {
      release();
    }
  };

  const handleExportPack = () => {
    if (disabled) return;
    const release = acquireOpLock("exportPack");
    if (!release) return;
    try {
      const baseState = readLatestStore();
      setPresetStore(baseState);
      const res = exportTelopPackJson(baseState);
      if (res.error || !res.json) {
        if (shareJson === lastExportedJson) setShareJson("");
        setLastExportedJson("");
        setFeedback({ kind: "error", text: res.error ?? "書き出しに失敗しました。" });
        return;
      }
      setShareJson(res.json);
      setLastExportedJson(res.json);
      setShareError(null);
      setFeedback({ kind: "ok", text: `自作スタイル ${res.count}件を共有用に書き出しました。` });
    } finally {
      release();
    }
  };

  const handleCopyShareJson = async () => {
    if (disabled || !lastExportedJson) return;
    const release = acquireOpLock("copyJson");
    if (!release) return;
    try {
      const writeText = navigator.clipboard?.writeText;
      if (typeof writeText !== "function") {
        setFeedback({
          kind: "error",
          text: "この環境ではクリップボードへの自動コピーに対応していません。下の欄から選択してコピーしてください。",
        });
        return;
      }
      await writeText.call(navigator.clipboard, lastExportedJson);
      setFeedback({ kind: "ok", text: "共有パック JSON をクリップボードへコピーしました。" });
    } catch {
      setFeedback({
        kind: "error",
        text: "クリップボードへコピーできませんでした。下の欄から選択してコピーしてください。",
      });
    } finally {
      release();
    }
  };

  const handleDownloadShareJson = () => {
    if (disabled) return;
    if (!lastExportedJson) {
      setFeedback({
        kind: "error",
        text: "先に「書出」を実行して共有データを作成してください。",
      });
      return;
    }
    const release = acquireOpLock("downloadJson");
    if (!release) return;
    let createdUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([lastExportedJson], { type: "application/json;charset=utf-8" });
      if (typeof URL.createObjectURL !== "function") {
        setFeedback({
          kind: "error",
          text: "この環境ではファイル保存を開始できません。下の欄からコピーしてください。",
        });
        return;
      }
      createdUrl = URL.createObjectURL(blob);
      pendingObjectUrlsRef.current.add(createdUrl);
      anchor = document.createElement("a");
      anchor.href = createdUrl;
      anchor.download = "telop-styles.json";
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
      createdUrl = null;
      setFeedback({ kind: "ok", text: "共有データ（JSON）のダウンロードを開始しました。" });
    } catch (err) {
      setFeedback({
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

  const handleImportPack = () => {
    if (disabled) return;
    const release = acquireOpLock("importPack");
    if (!release) return;
    try {
      const rawInput = shareJson;
      const trimmed = rawInput.trim();
      if (!trimmed) {
        const msg = "取り込む共有 JSON を入力してください。";
        setShareError(msg);
        setFeedback(null);
        return;
      }
      const structuralError = inspectTelopPackJsonStrict(rawInput);
      if (structuralError) {
        setShareError(structuralError);
        setFeedback(null);
        return;
      }

      const baseState = readLatestStore();
      const res = importTelopPackJson(baseState, shareJson, duplicatePolicy);
      if (res.error) {
        setShareError(res.error);
        setFeedback(null);
        return;
      }
      if (res.addedCount > 0 || res.overwrittenCount > 0 || res.renamedCount > 0) {
        const verified = verifyTelopSnapshotPersisted(res.nextState);
        if (!verified.ok) {
          persistTelopPresets(baseState);
          setPresetStore(baseState);
          setShareError(
            `スタイルの取り込みの保存を確認できなかったため直前の状態へ戻しました（${verified.reason}）。`,
          );
          setFeedback(null);
          return;
        }
      }
      setPresetStore(res.nextState);
      setShareError(null);
      const warnings: string[] = [];
      if (res.adjustedCount > 0) warnings.push(`補正 ${res.adjustedCount}件`);
      const summary =
        warnings.length > 0 ? `${res.summary}（警告: ${warnings.join("・")}）` : res.summary;
      setFeedback({ kind: "ok", text: summary });
    } finally {
      release();
    }
  };

  const handleSearchChange = (nextRaw: string) => {
    setSearchQuery(nextRaw);
    const checked = validateTextInput(nextRaw, MAX_SEARCH_LEN, "検索語");
    if (!checked.ok) {
      setSearchError(checked.error);
      return;
    }
    setSearchError(null);
    setLastValidSearchQuery(checked.normalized);
  };

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    return activeSlot === "A"
      ? slotB
        ? countTelopConfigDiff(slotA, slotB)
        : 0
      : countTelopConfigDiff(slotA, config);
  }, [slotA, slotB, activeSlot, config]);

  const filteredStyles = useMemo(
    () => filterTelopPresets(presetStore, lastValidSearchQuery, favoritesOnly),
    [presetStore, lastValidSearchQuery, favoritesOnly],
  );
  const keyedStyles = useMemo(() => {
    const counts = new Map<string, number>();
    return filteredStyles.map((style) => {
      const seen = counts.get(style.id) ?? 0;
      counts.set(style.id, seen + 1);
      return { style, renderKey: seen === 0 ? style.id : `${style.id}__dup${seen}` };
    });
  }, [filteredStyles]);
  const favoriteSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);

  const willOverwriteExistingName = useMemo(() => {
    const trimmed = styleNameInput
      .replace(/[\t\n\r]+/g, " ")
      .trim()
      .toLowerCase();
    if (!trimmed) return false;
    return presetStore.styles.some((s) => s.name.toLowerCase() === trimmed);
  }, [styleNameInput, presetStore.styles]);

  const bendBinding = warpDisabled
    ? undefined
    : sliderDrafts.bindRange("warp:bend", config.warp.bendPercent, undefined, (nextVal) =>
        handleWarpField("bendPercent", nextVal),
      );
  const hDistortBinding = warpDisabled
    ? undefined
    : sliderDrafts.bindRange("warp:hdistort", config.warp.horizontalDistort, undefined, (nextVal) =>
        handleWarpField("horizontalDistort", nextVal),
      );
  const vDistortBinding = warpDisabled
    ? undefined
    : sliderDrafts.bindRange("warp:vdistort", config.warp.verticalDistort, undefined, (nextVal) =>
        handleWarpField("verticalDistort", nextVal),
      );
  const shadowBlurBinding = shadowSliderDisabled
    ? undefined
    : sliderDrafts.bindRange("shadow:blur", config.shadow.blurPx, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const rounded = Math.round(nextVal);
        if (config.enabled && config.shadow.blurPx === rounded) return;
        emitCoreChange({
          ...config,
          enabled: true,
          presetId: null,
          shadow: { ...config.shadow, blurPx: rounded },
        });
      });
  const gradientAngleBinding = gradientSliderDisabled
    ? undefined
    : sliderDrafts.bindRange(
        "gradient:angle",
        config.gradientFill.angleDeg,
        undefined,
        (nextVal) => {
          if (!Number.isFinite(nextVal)) return;
          const rounded = Math.round(nextVal);
          if (config.enabled && config.gradientFill.angleDeg === rounded) return;
          emitCoreChange({
            ...config,
            enabled: true,
            presetId: null,
            gradientFill: {
              ...config.gradientFill,
              angleDeg: rounded,
            },
          });
        },
      );

  return (
    <section
      data-testid="text-warp-telop-panel"
      aria-label="ワープ文字・多重縁取り装飾"
      className="min-w-0 space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* ヘッダー行：対象レイヤー・状態・有効切替・リセット */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1 text-[11px] font-semibold leading-tight">
            <span className="break-words">ワープ・袋文字</span>
            {isActive && (
              <span
                data-testid="text-warp-telop-active-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--text-primary)]"
              >
                適用中
              </span>
            )}
          </div>
          {layerName && (
            <div className="break-words text-[10px] text-[var(--text-muted)]">{layerName}</div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="text-warp-telop-enabled-toggle"
            aria-pressed={config.enabled}
            aria-label="ワープ文字・多重縁取りの有効切替"
            onKeyDown={guardButtonRepeat}
            onClick={handleToggleEnabled}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.enabled ? (
              <Eye className="h-3 w-3 shrink-0" />
            ) : (
              <EyeOff className="h-3 w-3 shrink-0" />
            )}
            <span>{config.enabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || isDefault}
            data-testid="text-warp-telop-reset-btn"
            aria-label="ワープ文字・多重縁取りをリセット"
            title="ワープ変形・多重縁取り・文字グラデーションを初期状態へ戻す"
            onKeyDown={guardButtonRepeat}
            onClick={handleReset}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!isTextLayer && (
        <div
          data-testid="text-warp-telop-non-text-hint"
          className="break-words rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-muted)]"
        >
          テキストレイヤーを選択するとキャンバスへリアルタイム反映されます。
        </div>
      )}

      {/* 操作バー：戻す・進む・コピー・貼付・2案比較・共有 */}
      <div
        data-testid="telop-ops-bar"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="telop-undo-btn"
            onKeyDown={guardButtonRepeat}
            onClick={handleUndo}
            title="直前のスタイル操作を元に戻す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="telop-redo-btn"
            onKeyDown={guardButtonRepeat}
            onClick={handleRedo}
            title="取り消したスタイル操作をやり直す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            進む
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-copy-btn"
            onKeyDown={guardButtonRepeat}
            onClick={handleCopy}
            title="現在のワープ・袋文字設定をコピー"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="telop-paste-btn"
            onKeyDown={guardButtonRepeat}
            onClick={handlePaste}
            title="コピー済みのスタイル設定を貼り付け"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            貼付
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-ab-capture-a-btn"
            onKeyDown={guardButtonRepeat}
            onClick={handleCaptureSlotA}
            className={`flex h-[22px] flex-1 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            案A控え
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="telop-ab-toggle-btn"
            aria-pressed={slotA !== null && activeSlot === "A"}
            onKeyDown={guardButtonRepeat}
            onClick={handleToggleAb}
            className={`flex h-[22px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              slotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            {slotA ? (activeSlot === "A" ? "案A中" : "案B中") : "A/B"}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-share-toggle-btn"
            aria-expanded={shareOpen}
            onKeyDown={guardButtonRepeat}
            onClick={() => setShareOpen((v) => !v)}
            className={`flex h-[22px] shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            共有
          </button>
        </div>

        {slotA && (
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span
              data-testid="telop-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="telop-ab-clear-btn"
              onKeyDown={guardButtonRepeat}
              onClick={handleClearAb}
              className={`rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}

        {feedback && (
          <p
            data-testid="telop-feedback"
            role={feedback.kind === "error" ? "alert" : "status"}
            className={`m-0 block break-words rounded-[2px] border px-1.5 py-1 text-[10px] ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
            }`}
          >
            {feedback.text}
          </p>
        )}

        {shareOpen && (
          <div
            data-testid="telop-share-drawer"
            className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                スタイルパック共有
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="telop-export-btn"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleExportPack}
                  className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  書出
                </button>
                <button
                  type="button"
                  disabled={disabled || !lastExportedJson}
                  data-testid="telop-copy-json-btn"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleCopyShareJson}
                  className={`whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                >
                  複製
                </button>
                <button
                  type="button"
                  disabled={disabled || !lastExportedJson}
                  data-testid="telop-download-json-btn"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleDownloadShareJson}
                  className={`whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                >
                  ファイル保存
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="telop-import-btn"
                  onKeyDown={guardButtonRepeat}
                  onClick={handleImportPack}
                  className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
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
                    data-testid={`telop-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onKeyDown={guardButtonRepeat}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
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
              data-testid="telop-share-textarea"
              aria-label="共有スタイルパック JSON"
              aria-invalid={shareError ? true : undefined}
              aria-describedby={shareError ? shareErrorId : undefined}
              value={shareJson}
              disabled={disabled}
              onFocus={() => {
                focusedFieldRef.current = "share";
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "share") focusedFieldRef.current = null;
              }}
              onChange={(e) => {
                const next = e.currentTarget.value;
                setShareJson(next);
                if (!next.trim() && lastExportedJson) setLastExportedJson("");
                if (shareError) setShareError(null);
              }}
              onKeyDown={(e) => handleEditingInputKeyDown(e)}
              placeholder="書き出し結果または取り込む JSON を貼り付け"
              rows={4}
              className={`w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS} ${
                shareError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
              }`}
            />
            {shareError && (
              <p
                id={shareErrorId}
                role="alert"
                data-testid="telop-share-error"
                className="m-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {shareError}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 定番サムネ文字スタイルプリセット（6種） */}
      <div className="space-y-1">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          定番サムネ文字プリセット
        </div>
        <div className="grid grid-cols-2 gap-1">
          {TELOP_STYLE_PRESETS.map((preset) => {
            const selected = matchedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`telop-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onKeyDown={guardButtonRepeat}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex min-w-0 items-center gap-1 rounded-[2px] border px-1 py-1 text-left transition-colors ${DISABLED_BTN_CLASS} ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border text-[10px] font-black leading-none"
                  style={{
                    background: preset.previewBgCss,
                    borderColor: preset.previewStrokeColor,
                  }}
                >
                  <span
                    style={{
                      backgroundImage: preset.previewTextGradientCss,
                      WebkitBackgroundClip: "text",
                      backgroundClip: "text",
                      color: "transparent",
                    }}
                  >
                    あ
                  </span>
                </span>
                <span className="min-w-0 break-words text-[10px] font-medium">{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ワープ変形 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--text-secondary)]">
          <span>ワープ変形</span>
          <span
            data-testid="telop-warp-bend-header-value"
            className={`tabular-nums ${
              warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
            }`}
          >
            {displayBend > 0 ? `+${displayBend}%` : `${displayBend}%`}
          </span>
        </div>

        <fieldset aria-label="ワープ形状" className="m-0 grid grid-cols-4 gap-1 border-0 p-0">
          {TEXT_WARP_KINDS.map((kind) => {
            const active = config.warp.kind === kind.id;
            return (
              <button
                key={kind.id}
                type="button"
                disabled={disabled}
                data-testid={`telop-warp-kind-${kind.id}`}
                aria-pressed={active}
                onKeyDown={guardButtonRepeat}
                onClick={() => handleSelectWarpKind(kind.id)}
                className={`min-h-[22px] min-w-0 rounded-[2px] border px-1 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="block break-words">{kind.label}</span>
              </button>
            );
          })}
        </fieldset>

        <div className="space-y-0.5">
          <div
            className={`flex items-center justify-between text-[10px] ${
              warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
            }`}
          >
            <span>曲がり強さ</span>
            <span
              data-testid="telop-warp-bend-value"
              className={`tabular-nums ${
                warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
              }`}
            >
              {displayBend}%
            </span>
          </div>
          <div className="relative flex h-4 items-center">
            <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
              <span
                aria-hidden="true"
                className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
              />
              <span
                className={`absolute top-0 h-[2px] ${
                  warpDisabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
                }`}
                style={{
                  left: `${Math.min(50, ((displayBend + 100) / 200) * 100)}%`,
                  width: `${Math.abs(((displayBend + 100) / 200) * 100 - 50)}%`,
                }}
              />
            </div>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              disabled={warpDisabled}
              data-testid="telop-warp-bend-slider"
              aria-label="曲がり強さ"
              value={displayBend}
              onPointerDown={bendBinding?.onPointerDown}
              onChange={bendBinding?.onChange}
              onPointerUp={bendBinding?.onPointerUp}
              onPointerCancel={bendBinding?.onPointerCancel}
              onLostPointerCapture={bendBinding?.onLostPointerCapture}
              onKeyDown={bendBinding?.onKeyDown}
              className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between text-[10px] ${
                warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
              }`}
            >
              <span>水平歪み</span>
              <span data-testid="telop-warp-hdistort-value" className="tabular-nums">
                {displayHDistort}%
              </span>
            </div>
            <div className="relative flex h-4 items-center">
              <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                <span
                  aria-hidden="true"
                  className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
                />
                <span
                  className={`absolute top-0 h-[2px] ${
                    warpDisabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    left: `${Math.min(50, ((displayHDistort + 50) / 100) * 100)}%`,
                    width: `${Math.abs(((displayHDistort + 50) / 100) * 100 - 50)}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={-50}
                max={50}
                step={1}
                disabled={warpDisabled}
                data-testid="telop-warp-hdistort-slider"
                aria-label="水平歪み"
                value={displayHDistort}
                onPointerDown={hDistortBinding?.onPointerDown}
                onChange={hDistortBinding?.onChange}
                onPointerUp={hDistortBinding?.onPointerUp}
                onPointerCancel={hDistortBinding?.onPointerCancel}
                onLostPointerCapture={hDistortBinding?.onLostPointerCapture}
                onKeyDown={hDistortBinding?.onKeyDown}
                className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
          </div>

          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between text-[10px] ${
                warpDisabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
              }`}
            >
              <span>垂直歪み</span>
              <span data-testid="telop-warp-vdistort-value" className="tabular-nums">
                {displayVDistort}%
              </span>
            </div>
            <div className="relative flex h-4 items-center">
              <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                <span
                  aria-hidden="true"
                  className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
                />
                <span
                  className={`absolute top-0 h-[2px] ${
                    warpDisabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    left: `${Math.min(50, ((displayVDistort + 50) / 100) * 100)}%`,
                    width: `${Math.abs(((displayVDistort + 50) / 100) * 100 - 50)}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={-50}
                max={50}
                step={1}
                disabled={warpDisabled}
                data-testid="telop-warp-vdistort-slider"
                aria-label="垂直歪み"
                value={displayVDistort}
                onPointerDown={vDistortBinding?.onPointerDown}
                onChange={vDistortBinding?.onChange}
                onPointerUp={vDistortBinding?.onPointerUp}
                onPointerCancel={vDistortBinding?.onPointerCancel}
                onLostPointerCapture={vDistortBinding?.onLostPointerCapture}
                onKeyDown={vDistortBinding?.onKeyDown}
                className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 多重縁取り（袋文字：内側・中間・外側） */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          多重縁取り（袋文字）
        </div>
        <div className="space-y-1.5">
          {config.outlines.map((stroke) => {
            const strokeDisabled = disabled || !stroke.enabled;
            const draftKey = `outline:${stroke.id}`;
            const displayWidth = Math.round(sliderDrafts.getValue(draftKey, stroke.widthPx));
            const widthBinding = strokeDisabled
              ? undefined
              : sliderDrafts.bindRange(draftKey, stroke.widthPx, undefined, (nextVal) =>
                  handleOutlinePatch(stroke.id, { widthPx: nextVal }),
                );
            return (
              <div
                key={stroke.id}
                data-testid={`telop-outline-row-${stroke.id}`}
                className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label
                    className={`flex items-center gap-1 text-[10px] font-medium ${
                      disabled
                        ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                        : "cursor-pointer text-[var(--text-primary)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      data-testid={`telop-outline-toggle-${stroke.id}`}
                      checked={stroke.enabled}
                      onChange={(e) => {
                        if (disabled) return;
                        if (!e.target.checked) sliderDrafts.cancelActive(undefined, false);
                        handleOutlinePatch(stroke.id, { enabled: e.target.checked });
                      }}
                      className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                    />
                    <span className="whitespace-nowrap">{stroke.label}</span>
                  </label>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      disabled={disabled}
                      data-testid={`telop-outline-color-${stroke.id}`}
                      aria-label={`${stroke.label}の色`}
                      value={stroke.color}
                      onChange={(e) =>
                        handleOutlinePatch(stroke.id, { color: e.target.value, enabled: true })
                      }
                      className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
                    />
                    <span
                      data-testid={`telop-outline-width-value-${stroke.id}`}
                      className={`w-7 text-right tabular-nums text-[10px] ${
                        strokeDisabled
                          ? "text-[var(--select-fg-disabled)]"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      {displayWidth}px
                    </span>
                  </div>
                </div>

                <div className="relative flex h-4 items-center">
                  <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                    <span
                      className={`absolute top-0 left-0 h-[2px] ${
                        strokeDisabled
                          ? "bg-[var(--select-fg-disabled)]"
                          : "bg-[var(--accent-focus)]"
                      }`}
                      style={{ width: `${Math.max(0, Math.min(100, (displayWidth / 32) * 100))}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={1}
                    disabled={strokeDisabled}
                    data-testid={`telop-outline-width-${stroke.id}`}
                    aria-label={`${stroke.label}の太さ`}
                    value={displayWidth}
                    onPointerDown={widthBinding?.onPointerDown}
                    onChange={widthBinding?.onChange}
                    onPointerUp={widthBinding?.onPointerUp}
                    onPointerCancel={widthBinding?.onPointerCancel}
                    onLostPointerCapture={widthBinding?.onLostPointerCapture}
                    onKeyDown={widthBinding?.onKeyDown}
                    className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* 影（ドロップシャドウ） */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
          <label
            className={`flex items-center gap-1 text-[10px] font-medium ${
              disabled
                ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                : "cursor-pointer text-[var(--text-secondary)]"
            }`}
          >
            <input
              type="checkbox"
              disabled={disabled}
              data-testid="telop-shadow-toggle"
              checked={config.shadow.enabled}
              onChange={(e) => {
                if (disabled || (config.enabled && e.target.checked === config.shadow.enabled)) {
                  return;
                }
                if (!e.target.checked) sliderDrafts.cancelActive(undefined, false);
                emitCoreChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, enabled: e.target.checked },
                });
              }}
              className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="whitespace-nowrap">影を落とす</span>
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              disabled={disabled}
              data-testid="telop-shadow-color"
              aria-label="影の色"
              value={config.shadow.color}
              onChange={(e) => {
                if (
                  disabled ||
                  (config.enabled &&
                    config.shadow.enabled &&
                    e.target.value.toLowerCase() === config.shadow.color.toLowerCase())
                ) {
                  return;
                }
                emitCoreChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, enabled: true, color: e.target.value },
                });
              }}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
            <div className="relative flex h-4 w-16 items-center">
              <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                <span
                  className={`absolute top-0 left-0 h-[2px] ${
                    shadowSliderDisabled
                      ? "bg-[var(--select-fg-disabled)]"
                      : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    width: `${Math.max(0, Math.min(100, (displayShadowBlur / 32) * 100))}%`,
                  }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={32}
                step={1}
                disabled={shadowSliderDisabled}
                data-testid="telop-shadow-blur"
                aria-label="影のぼかし"
                value={displayShadowBlur}
                onPointerDown={shadowBlurBinding?.onPointerDown}
                onChange={shadowBlurBinding?.onChange}
                onPointerUp={shadowBlurBinding?.onPointerUp}
                onPointerCancel={shadowBlurBinding?.onPointerCancel}
                onLostPointerCapture={shadowBlurBinding?.onLostPointerCapture}
                onKeyDown={shadowBlurBinding?.onKeyDown}
                className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
            <span
              data-testid="telop-shadow-blur-value"
              className={`w-6 text-right tabular-nums text-[10px] ${
                shadowSliderDisabled
                  ? "text-[var(--select-fg-disabled)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {displayShadowBlur}px
            </span>
          </div>
        </div>
      </div>

      {/* 文字グラデーション塗り */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1.5">
          <label
            className={`flex items-center gap-1 text-[10px] font-semibold ${
              disabled
                ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                : "cursor-pointer text-[var(--text-secondary)]"
            }`}
          >
            <input
              type="checkbox"
              disabled={disabled}
              data-testid="telop-gradient-toggle"
              checked={config.gradientFill.enabled}
              onChange={(e) => {
                if (
                  disabled ||
                  (config.enabled && e.target.checked === config.gradientFill.enabled)
                ) {
                  return;
                }
                if (!e.target.checked) sliderDrafts.cancelActive(undefined, false);
                emitCoreChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  gradientFill: {
                    ...config.gradientFill,
                    enabled: e.target.checked,
                  },
                });
              }}
              className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="whitespace-nowrap">文字グラデーション塗り</span>
          </label>
          <span
            data-testid="telop-gradient-angle-header-value"
            className={`tabular-nums text-[10px] ${
              gradientSliderDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-muted)]"
            }`}
          >
            {displayGradientAngle}°
          </span>
        </div>

        <div
          aria-hidden="true"
          data-testid="telop-gradient-preview-bar"
          className="h-2.5 w-full rounded-[2px] border border-[var(--border-default)]"
          style={{
            background: buildTextGradientCss({
              ...config.gradientFill,
              angleDeg: displayGradientAngle,
            }),
          }}
        />

        <div className="space-y-0.5">
          <div
            className={`flex items-center justify-between text-[10px] ${
              gradientSliderDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-muted)]"
            }`}
          >
            <span>グラデーション角度</span>
            <span data-testid="telop-gradient-angle-value" className="tabular-nums">
              {displayGradientAngle}°
            </span>
          </div>
          <div className="relative flex h-4 items-center">
            <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
              <span
                className={`absolute top-0 left-0 h-[2px] ${
                  gradientSliderDisabled
                    ? "bg-[var(--select-fg-disabled)]"
                    : "bg-[var(--accent-focus)]"
                }`}
                style={{
                  width: `${Math.max(0, Math.min(100, (displayGradientAngle / 360) * 100))}%`,
                }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={360}
              step={5}
              disabled={gradientSliderDisabled}
              data-testid="telop-gradient-angle-slider"
              aria-label="グラデーション角度"
              value={displayGradientAngle}
              onPointerDown={gradientAngleBinding?.onPointerDown}
              onChange={gradientAngleBinding?.onChange}
              onPointerUp={gradientAngleBinding?.onPointerUp}
              onPointerCancel={gradientAngleBinding?.onPointerCancel}
              onLostPointerCapture={gradientAngleBinding?.onLostPointerCapture}
              onKeyDown={gradientAngleBinding?.onKeyDown}
              className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { idx: 0 as const, label: "開始色", color: startColor, testId: "telop-grad-start" },
              { idx: 1 as const, label: "中間色", color: midColor, testId: "telop-grad-mid" },
              { idx: 2 as const, label: "終了色", color: endColor, testId: "telop-grad-end" },
            ] as const
          ).map((item) => (
            <label
              key={item.testId}
              className={`flex min-w-0 flex-col items-center gap-0.5 rounded-[2px] border py-1 text-[10px] ${
                disabled
                  ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
              }`}
            >
              <span className="break-words text-center">{item.label}</span>
              <input
                type="color"
                disabled={disabled}
                data-testid={item.testId}
                aria-label={item.label}
                value={item.color}
                onChange={(e) => handleGradientStopColor(item.idx, e.target.value)}
                className="h-4 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
              />
            </label>
          ))}
        </div>
      </div>

      {/* 自作テロップスタイル管理 */}
      <div
        data-testid="telop-custom-styles-section"
        className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
            自作テロップスタイル
          </span>
          <span
            data-testid="telop-custom-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {presetStore.styles.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            value={styleNameInput}
            disabled={disabled}
            data-testid="telop-style-name-input"
            aria-label="自作スタイル名"
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? nameErrorId : undefined}
            onFocus={() => {
              focusedFieldRef.current = "name";
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "name") focusedFieldRef.current = null;
            }}
            onChange={(e) => {
              setStyleNameInput(e.currentTarget.value);
              if (nameError) setNameError(null);
            }}
            onKeyDown={(e) =>
              handleEditingInputKeyDown(e, handleSaveStyle, () => {
                revertingRef.current = true;
                setStyleNameInput("");
                setNameError(null);
                queueMicrotask(() => {
                  revertingRef.current = false;
                });
              })
            }
            placeholder="スタイル名（例: 衝撃見出し赤）"
            className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS} ${
              nameError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
            }`}
          />
          {nameError && (
            <p
              id={nameErrorId}
              role="alert"
              data-testid="telop-style-name-error"
              className="m-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {nameError}
            </p>
          )}
          {willOverwriteExistingName && !nameError && (
            <p
              data-testid="telop-overwrite-warning"
              className="m-0 break-words rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
            >
              同名の既存スタイルを上書きします。
            </p>
          )}
          <input
            type="text"
            value={styleNoteInput}
            disabled={disabled}
            data-testid="telop-style-note-input"
            aria-label="用途メモ"
            aria-invalid={noteError ? true : undefined}
            aria-describedby={noteError ? noteErrorId : undefined}
            onFocus={() => {
              focusedFieldRef.current = "note";
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "note") focusedFieldRef.current = null;
            }}
            onChange={(e) => {
              setStyleNoteInput(e.currentTarget.value);
              if (noteError) setNoteError(null);
            }}
            onKeyDown={(e) =>
              handleEditingInputKeyDown(e, undefined, () => {
                revertingRef.current = true;
                setStyleNoteInput("");
                setNoteError(null);
                queueMicrotask(() => {
                  revertingRef.current = false;
                });
              })
            }
            placeholder="用途メモ（例: 解説サムネメイン）"
            className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS} ${
              noteError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
            }`}
          />
          {noteError && (
            <p
              id={noteErrorId}
              role="alert"
              data-testid="telop-style-note-error"
              className="m-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {noteError}
            </p>
          )}
          <button
            type="button"
            disabled={disabled || !styleNameInput.trim()}
            data-testid="telop-style-save-btn"
            onKeyDown={guardButtonRepeat}
            onClick={handleSaveStyle}
            className={`flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--status-ok-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            現在のスタイルを保存
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              disabled={disabled}
              data-testid="telop-style-search-input"
              aria-label="自作スタイルを検索"
              aria-invalid={searchError ? true : undefined}
              aria-describedby={searchError ? searchErrorId : undefined}
              onFocus={() => {
                focusedFieldRef.current = "search";
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "search") focusedFieldRef.current = null;
              }}
              onChange={(e) => handleSearchChange(e.currentTarget.value)}
              onKeyDown={(e) =>
                handleEditingInputKeyDown(e, undefined, () => {
                  revertingRef.current = true;
                  setSearchQuery(lastValidSearchQuery);
                  setSearchError(null);
                  queueMicrotask(() => {
                    revertingRef.current = false;
                  });
                })
              }
              placeholder="名前・メモ検索"
              className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] py-1 pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS} ${
                searchError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
              }`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="telop-style-fav-filter-btn"
            aria-pressed={favoritesOnly}
            onKeyDown={guardButtonRepeat}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            のみ
          </button>
        </div>
        {searchError && (
          <p
            id={searchErrorId}
            role="alert"
            data-testid="telop-style-search-error"
            className="m-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
          >
            {searchError}
          </p>
        )}

        {filteredStyles.length > 0 ? (
          <div className="space-y-1" data-testid="telop-style-list">
            {keyedStyles.map(({ style, renderKey }) => {
              const isFav = favoriteSet.has(style.id);
              const isMatched = areTelopConfigsEqual(style.config, config);
              return (
                <div
                  key={renderKey}
                  data-testid="telop-style-card"
                  aria-current={isMatched ? "true" : undefined}
                  className={`min-w-0 space-y-1 rounded-[2px] border px-2 py-1.5 ${
                    isMatched
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="break-words text-[10px] font-semibold text-[var(--text-primary)]">
                      {isFav ? "★ " : ""}
                      {style.name}
                    </div>
                    {style.note && (
                      <div className="break-words text-[10px] text-[var(--text-secondary)]">
                        {style.note}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      onKeyDown={guardButtonRepeat}
                      onClick={() => handleApplyStyle(style)}
                      className={`whitespace-nowrap rounded-[2px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-ok)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${style.name}のお気に入り切り替え`}
                      aria-pressed={isFav}
                      onKeyDown={guardButtonRepeat}
                      onClick={() => handleToggleFavorite(style.id)}
                      className={`flex items-center justify-center rounded-[2px] border px-1 py-0.5 text-[10px] ${
                        isFav
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className="h-2.5 w-2.5 shrink-0" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${style.name}を削除`}
                      onKeyDown={guardButtonRepeat}
                      onClick={() => handleDeleteStyle(style)}
                      className={`flex items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0.5 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5 shrink-0" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="break-words rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]">
            {presetStore.styles.length === 0
              ? "よく使う見出しデザインを保存して連作で再利用できます。"
              : "条件に一致する自作スタイルがありません。"}
          </div>
        )}
      </div>
      <JapaneseTypographyStudioPanel projectId={scopeKey} disabled={disabled} />
    </section>
  );
}
