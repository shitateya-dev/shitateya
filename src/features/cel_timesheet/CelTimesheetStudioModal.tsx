import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  Film,
  Layers,
  Palette,
  Pause,
  Pin,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { blurFocusedTextEntryInModal } from "../../app/modalFocusGuards";
import {
  isImeComposingStudioKey,
  useStudioBackdropCloseGuard,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { saveXdtsSession, XDTS_SESSION_STORAGE_KEY } from "../timesheet/xdtsSession";
import { CelLightTablePanel, type LightTableExternalFeedback } from "./CelLightTablePanel";
import { CelPaletteStudioPanel, type PaletteExternalFeedback } from "./CelPaletteStudioPanel";
import { celLightTableActions, useCelLightTableState } from "./celLightTableStore";
import { buildCellColorMap, resolvePaletteVariation } from "./celPaletteEngine";
import {
  celPaletteActions,
  normalizePaletteProjectId,
  useCelPaletteState,
} from "./celPaletteStore";
import {
  CEL_RECIPE_STORAGE_KEY,
  type CelExportFormat,
  type CelFilterStatus,
  type CelImportPolicy,
  type CelTimingRecipe,
  celRecipeToXdtsText,
  deleteCustomCelRecipe,
  exportCelSheetCsv,
  exportCelSheetJson,
  exportCelSheetMarkdown,
  extractCelRecipeLayers,
  filterCelRecipes,
  filterCelSheetLayers,
  getAllCelRecipes,
  importCelSheetPack,
  isReservedCelRecipeName,
  loadCustomCelRecipes,
  saveCustomCelRecipes,
  toggleFavoriteCelRecipe,
  upsertCustomCelRecipe,
} from "./celTimesheetExport";
import {
  celTimesheetActions,
  countCellUsages,
  getCelTimesheetState,
  resolveSourceFrameAtOutput,
  resolveVisibleCellAtFrame,
  useCelTimesheetState,
} from "./celTimesheetStore";
import { celTimesheetToXdts } from "./celXdtsBridge";

export interface CelTimesheetStudioModalProps {
  open: boolean;
  onClose: () => void;
  projectId?: string | null;
}

type DrawerId = "recipes" | "share";

const SPEED_OPTIONS = [0.5, 1.0, 1.5] as const;
const BLANK_OPTION = "__BLANK__";
const MAX_PAYLOAD_BYTES = 1_048_576;
const MAX_JSON_DEPTH = 24;
const MAX_JSON_NODES = 10_000;
const MAX_RECIPE_NAME_LEN = 60;
const MAX_RECIPE_NOTE_LEN = 200;
const MAX_CELL_KEY_LEN = 40;
const MAX_CELL_LABEL_LEN = 60;
const MAX_SEARCH_LEN = 200;
const XDTS_HEADER = "exchangeDigitalTimeSheet Save Data";
const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const USE_ISO_LAYOUT_EFFECT = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const OPAQUE_DISABLED_BTN =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function withStableDupKeys<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Array<{ readonly item: T; readonly key: string }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = keyOf(item);
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return { item, key: n === 1 ? base : `${base}::dup${n}` };
  });
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function getEventRepeat(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  return Boolean(event.repeat || ("nativeEvent" in event && event.nativeEvent?.repeat));
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

function hasSingleLineControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeFullWidthInt(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const code = raw.charCodeAt(i);
    if (code >= 0xff10 && code <= 0xff19) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (ch === "\u3000") {
      out += " ";
    } else if (ch === "－" || ch === "−") {
      out += "-";
    } else {
      out += ch;
    }
  }
  return out.trim();
}

function parseStrictPositiveInt(
  raw: string,
  min: number,
  max: number,
  label: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (hasSingleLineControlChars(raw)) {
    return { ok: false, error: `${label}に制御文字は使用できません。` };
  }
  const normalized = normalizeFullWidthInt(raw);
  if (!normalized) {
    return { ok: false, error: `${label}を入力してください。` };
  }
  if (!/^-?\d+$/.test(normalized)) {
    return { ok: false, error: `${label}は整数で入力してください（小数・文字は不可）。` };
  }
  const num = Number(normalized);
  if (!Number.isSafeInteger(num) || !Number.isFinite(num)) {
    return { ok: false, error: `${label}が有効な整数範囲を超えています。` };
  }
  if (num < min || num > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で入力してください。` };
  }
  return { ok: true, value: num };
}

function stripOptionalXdtsHeader(rawText: string): string {
  const trimmedStart = rawText.replace(/^\uFEFF/, "").trimStart();
  if (trimmedStart.startsWith(XDTS_HEADER)) {
    const newlineIdx = trimmedStart.indexOf("\n");
    return newlineIdx >= 0 ? trimmedStart.slice(newlineIdx + 1) : "";
  }
  return rawText;
}

function validateSafeJsonTree(
  rawText: string,
  options: { readonly stripXdtsHeader?: boolean; readonly checkRecipeDuplicates?: boolean } = {},
):
  | { readonly ok: true; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  if (!rawText.trim()) {
    return { ok: false, error: "取り込むデータが空です。" };
  }
  if (utf8ByteLength(rawText) > MAX_PAYLOAD_BYTES) {
    return { ok: false, error: "データが上限（UTF-8 1 MiB）を超えています。" };
  }
  const body = options.stripXdtsHeader ? stripOptionalXdtsHeader(rawText) : rawText;
  if (!body.trim()) {
    return { ok: false, error: "JSON 本体が含まれていません。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, error: "JSON の形式が壊れています。内容を確認してください。" };
  }

  // 非再帰スタック走査で深さ・ノード数・プロトタイプ汚染・キー制御文字・非有限数値を検査
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let nodeCount = 0;
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) break;
    nodeCount += 1;
    if (nodeCount > MAX_JSON_NODES) {
      return { ok: false, error: `データの項目数が上限（${MAX_JSON_NODES}）を超えています。` };
    }
    const { value, depth } = cur;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          error: "非有限数値（Infinity / NaN 相当）が含まれているため拒否しました。",
        };
      }
      continue;
    }
    if (value === null || typeof value !== "object") continue;
    if (depth >= MAX_JSON_DEPTH) {
      return { ok: false, error: `データの入れ子深さが上限（${MAX_JSON_DEPTH}）を超えています。` };
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i];
      if (POLLUTION_KEYS.has(key)) {
        return { ok: false, error: `安全でないキー「${key}」が含まれているため拒否しました。` };
      }
      if (hasSingleLineControlChars(key)) {
        return { ok: false, error: "オブジェクトのキーに制御文字が含まれているため拒否しました。" };
      }
      stack.push({ value: rec[key], depth: depth + 1 });
    }
  }

  const warnings: string[] = [];
  if (
    options.checkRecipeDuplicates &&
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed)
  ) {
    const rawRecipes = (parsed as Record<string, unknown>).recipes;
    if (Array.isArray(rawRecipes)) {
      const seen = new Set<string>();
      const dupes = new Set<string>();
      for (const item of rawRecipes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const name =
          typeof (item as Record<string, unknown>).name === "string"
            ? ((item as Record<string, unknown>).name as string).trim()
            : "";
        if (!name) continue;
        if (seen.has(name)) dupes.add(name);
        else seen.add(name);
      }
      if (dupes.size > 0) {
        warnings.push(`入力内に重複レシピ名: ${[...dupes].join("・")}`);
      }
    }
  }
  return { ok: true, warnings };
}

function serializeExpectedRecipes(recipes: readonly CelTimingRecipe[]) {
  return recipes
    .filter((r) => !r.builtIn && !isReservedCelRecipeName(r.name))
    .map((r) => ({
      name: r.name.trim().slice(0, MAX_RECIPE_NAME_LEN),
      note: r.note.trim().slice(0, MAX_RECIPE_NOTE_LEN),
      favorite: Boolean(r.favorite),
      fps: r.fps,
      totalFrames: r.totalFrames,
      layers: r.layers.map((l) => ({
        name: l.name,
        exposures: l.exposures.map((e) => ({
          startFrame: e.startFrame,
          durationFrames: e.durationFrames,
          cellLabel: e.cellLabel ?? null,
          hold: Boolean(e.hold),
        })),
      })),
    }));
}

function verifyPersistedRecipesEqual(
  rawReadback: string,
  expected: ReturnType<typeof serializeExpectedRecipes>,
): boolean {
  if (expected.length === 0 && rawReadback.trim() === "[]") return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawReadback);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed) || parsed.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    const exp = expected[i];
    const got = parsed[i];
    if (!got || typeof got !== "object" || Array.isArray(got)) return false;
    const rec = got as Record<string, unknown>;
    if (
      rec.name !== exp.name ||
      rec.note !== exp.note ||
      Boolean(rec.favorite) !== exp.favorite ||
      rec.fps !== exp.fps ||
      rec.totalFrames !== exp.totalFrames
    ) {
      return false;
    }
    if (!Array.isArray(rec.layers) || rec.layers.length !== exp.layers.length) return false;
    for (let li = 0; li < exp.layers.length; li += 1) {
      const expLayer = exp.layers[li];
      const gotLayer = rec.layers[li];
      if (!gotLayer || typeof gotLayer !== "object" || Array.isArray(gotLayer)) return false;
      const lRec = gotLayer as Record<string, unknown>;
      if (lRec.name !== expLayer.name) return false;
      if (!Array.isArray(lRec.exposures) || lRec.exposures.length !== expLayer.exposures.length) {
        return false;
      }
      for (let ei = 0; ei < expLayer.exposures.length; ei += 1) {
        const expExp = expLayer.exposures[ei];
        const gotExp = lRec.exposures[ei];
        if (!gotExp || typeof gotExp !== "object" || Array.isArray(gotExp)) return false;
        const eRec = gotExp as Record<string, unknown>;
        if (
          eRec.startFrame !== expExp.startFrame ||
          eRec.durationFrames !== expExp.durationFrames ||
          (eRec.cellLabel ?? null) !== expExp.cellLabel ||
          Boolean(eRec.hold) !== expExp.hold
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

export function CelTimesheetStudioModal({
  open,
  onClose,
  projectId,
}: CelTimesheetStudioModalProps) {
  const normProjectId = normalizePaletteProjectId(projectId);
  const [activeTab, setActiveTab] = useState<"timesheet" | "palette" | "lighttable">("timesheet");
  const paletteState = useCelPaletteState(normProjectId);
  const lightTableState = useCelLightTableState(normProjectId);
  const [lightTableExtFeedback, setLightTableExtFeedback] =
    useState<LightTableExternalFeedback | null>(null);
  const [stopFlipbookSignal, setStopFlipbookSignal] = useState(0);
  const lightTableFeedbackSeqRef = useRef(0);
  const emitLightTableFeedback = useCallback((tone: "ok" | "error", message: string) => {
    lightTableFeedbackSeqRef.current += 1;
    setLightTableExtFeedback({ seq: lightTableFeedbackSeqRef.current, tone, message });
  }, []);
  const handleFlipbookPlayingChange = useCallback((playing: boolean) => {
    if (playing) setIsPlaying(false);
  }, []);
  const [paletteExtFeedback, setPaletteExtFeedback] = useState<PaletteExternalFeedback | null>(
    null,
  );
  const paletteFeedbackSeqRef = useRef(0);
  const emitPaletteFeedback = useCallback((tone: "ok" | "error", message: string) => {
    paletteFeedbackSeqRef.current += 1;
    setPaletteExtFeedback({ seq: paletteFeedbackSeqRef.current, tone, message });
  }, []);
  const uid = useId();
  const editStartId = `${uid}-edit-start`;
  const editStartErrId = `${uid}-edit-start-err`;
  const editDurId = `${uid}-edit-dur`;
  const editDurErrId = `${uid}-edit-dur-err`;
  const editNewKeyId = `${uid}-new-key`;
  const editNewKeyErrId = `${uid}-new-key-err`;
  const editNewLabelId = `${uid}-new-label`;
  const editNewLabelErrId = `${uid}-new-label-err`;
  const pasteStartId = `${uid}-paste-start`;
  const pasteStartErrId = `${uid}-paste-start-err`;
  const mouthInputId = `${uid}-mouth`;
  const mouthErrId = `${uid}-mouth-err`;
  const recipeNameId = `${uid}-recipe-name`;
  const recipeNameErrId = `${uid}-recipe-name-err`;
  const recipeNoteId = `${uid}-recipe-note`;
  const recipeNoteErrId = `${uid}-recipe-note-err`;
  const recipeSearchId = `${uid}-recipe-search`;
  const recipeSearchErrId = `${uid}-recipe-search-err`;
  const filterSearchId = `${uid}-filter-search`;
  const filterSearchErrId = `${uid}-filter-search-err`;
  const shareTextId = `${uid}-share-text`;
  const xdtsTextId = `${uid}-xdts-text`;
  const toolsFbId = `${uid}-tools-fb`;
  const xdtsStatusId = `${uid}-xdts-status`;

  const sheet = useCelTimesheetState();
  const [mouthDraft, setMouthDraft] = useState("口A（修正版・笑顔）");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; message: string } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  const [selected, setSelected] = useState<{ layerId: string; runId: string }>({
    layerId: "mouth",
    runId: "m_0",
  });
  const [editStart, setEditStart] = useState("1");
  const [editDuration, setEditDuration] = useState("3");
  const [editCellChoice, setEditCellChoice] = useState("0");
  const [editNewKey, setEditNewKey] = useState("");
  const [editNewLabel, setEditNewLabel] = useState("");
  const [editHold, setEditHold] = useState(false);

  const [pasteLayerId, setPasteLayerId] = useState("mouth");
  const [pasteStart, setPasteStart] = useState("16");

  const [xdtsText, setXdtsText] = useState("");
  const [xdtsStatus, setXdtsStatus] = useState<{ tone: "ok" | "error"; message: string } | null>(
    null,
  );
  const [filterQuery, setFilterQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<CelFilterStatus>("all");
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [customRecipes, setCustomRecipes] = useState<readonly CelTimingRecipe[]>(() =>
    loadCustomCelRecipes(),
  );
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [exportFormat, setExportFormat] = useState<CelExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<CelImportPolicy>("rename");
  const [shareText, setShareText] = useState("");
  const [toolsFeedback, setToolsFeedback] = useState<{
    readonly tone: "ok" | "warn" | "error";
    readonly message: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const backdropGuard = useStudioBackdropCloseGuard(open, onCloseRef);

  const mountedRef = useRef(true);
  const activeReaderRef = useRef<FileReader | null>(null);
  const fileLoadTokenRef = useRef(0);
  const opLocksRef = useRef(new Set<string>());
  const pendingDownloadsRef = useRef<
    Array<{ timerId: ReturnType<typeof setTimeout>; url: string }>
  >([]);
  const drawerStackRef = useRef<DrawerId[]>([]);
  const focusedFieldRef = useRef<string | null>(null);
  const dirtyFieldsRef = useRef(new Set<string>());
  const lastValidRef = useRef<Record<string, string>>({});

  const syncDrawerStack = useCallback((id: DrawerId, isOpen: boolean) => {
    const stack = drawerStackRef.current.filter((item) => item !== id);
    if (isOpen) stack.push(id);
    drawerStackRef.current = stack;
  }, []);

  // アンマウント時の全リソース回収（ダウンロード Blob URL は保存直後の閉鎖で中断しないようここで回収）
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileLoadTokenRef.current += 1;
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // ignore
        }
        activeReaderRef.current = null;
      }
      for (const item of pendingDownloadsRef.current) {
        clearTimeout(item.timerId);
        try {
          URL.revokeObjectURL(item.url);
        } catch {
          // ignore
        }
      }
      pendingDownloadsRef.current = [];
    };
  }, []);

  // モーダル閉鎖時の進行中 FileReader 中断・再生停止
  useEffect(() => {
    if (!open) {
      setIsPlaying(false);
      fileLoadTokenRef.current += 1;
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // ignore
        }
        activeReaderRef.current = null;
      }
    }
  }, [open]);

  const setFieldError = useCallback((key: string, msg: string | null) => {
    setFieldErrors((prev) => {
      if (msg === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === msg) return prev;
      return { ...prev, [key]: msg };
    });
  }, []);

  const clearEditorDrafts = useCallback(() => {
    for (const k of [
      "edit-start",
      "edit-duration",
      "edit-new-key",
      "edit-new-label",
      "paste-start",
    ]) {
      dirtyFieldsRef.current.delete(k);
      delete lastValidRef.current[k];
    }
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next["edit-start"];
      delete next["edit-duration"];
      delete next["edit-new-key"];
      delete next["edit-new-label"];
      delete next["paste-start"];
      return next;
    });
  }, []);

  const runLockedSync = useCallback((op: string, targetId: string, fn: () => void) => {
    const lockKey = `${op}:${targetId}`;
    if (opLocksRef.current.has(lockKey)) return;
    opLocksRef.current.add(lockKey);
    let threw = false;
    try {
      fn();
    } catch (err) {
      threw = true;
      opLocksRef.current.delete(lockKey);
      if (mountedRef.current) {
        setFeedback({ tone: "error", message: formatErrorMessage(err, "操作に失敗しました。") });
      }
    } finally {
      if (!threw) {
        queueMicrotask(() => {
          opLocksRef.current.delete(lockKey);
        });
      }
    }
  }, []);

  const runLockedAsync = useCallback(
    async (op: string, targetId: string, fn: () => Promise<void>) => {
      const lockKey = `${op}:${targetId}`;
      if (opLocksRef.current.has(lockKey)) return;
      opLocksRef.current.add(lockKey);
      try {
        await fn();
      } catch (err) {
        if (mountedRef.current) {
          setFeedback({ tone: "error", message: formatErrorMessage(err, "操作に失敗しました。") });
        }
      } finally {
        queueMicrotask(() => {
          opLocksRef.current.delete(lockKey);
        });
      }
    },
    [],
  );

  const selectedLayer =
    sheet.layers.find((l) => l.id === selected.layerId) ?? sheet.layers[0] ?? null;
  const selectedRun =
    selectedLayer?.exposures.find((r) => r.id === selected.runId) ??
    selectedLayer?.exposures[0] ??
    null;

  const syncEditorFromRun = useCallback(
    (layerId: string, runId: string, clearMsg = true) => {
      const layer = sheet.layers.find((l) => l.id === layerId);
      const run = layer?.exposures.find((r) => r.id === runId);
      if (!layer || !run) return;
      clearEditorDrafts();
      setSelected({ layerId, runId });
      setEditStart(String(run.startFrame + 1));
      setEditDuration(String(run.durationFrames));
      const cellEntries = Object.entries(layer.cellLabels);
      const cellIdx = run.cellKey === null ? -1 : cellEntries.findIndex(([k]) => k === run.cellKey);
      setEditCellChoice(cellIdx >= 0 ? String(cellIdx) : BLANK_OPTION);
      setEditNewKey("");
      setEditNewLabel("");
      setEditHold(run.hold);
      setPasteLayerId(layerId);
      setPasteStart(String(Math.min(sheet.totalFrames, run.startFrame + run.durationFrames + 1)));
      if (clearMsg) setFeedback(null);
    },
    [clearEditorDrafts, sheet.layers, sheet.totalFrames],
  );

  // 外部更新・XDTS取込・削除で selected / pasteLayerId が消失した際に安全に再アンカーし、同一対象外部更新時は編集中下書きを保護する
  useEffect(() => {
    const exactLayer = sheet.layers.find((l) => l.id === selected.layerId);
    const exactRun = exactLayer?.exposures.find((r) => r.id === selected.runId);
    const pasteLayerExists = sheet.layers.some((l) => l.id === pasteLayerId);
    if (!pasteLayerExists && sheet.layers.length > 0) {
      setPasteLayerId(sheet.layers[0].id);
    }
    if (!exactLayer || !exactRun) {
      const nextLayer = exactLayer ?? sheet.layers[0] ?? null;
      const nextRun = nextLayer?.exposures[0] ?? null;
      if (nextLayer && nextRun) {
        if (selected.layerId !== nextLayer.id || selected.runId !== nextRun.id) {
          clearEditorDrafts();
          setSelected({ layerId: nextLayer.id, runId: nextRun.id });
          setEditStart(String(nextRun.startFrame + 1));
          setEditDuration(String(nextRun.durationFrames));
          const entries = Object.entries(nextLayer.cellLabels);
          const idx =
            nextRun.cellKey === null ? -1 : entries.findIndex(([k]) => k === nextRun.cellKey);
          setEditCellChoice(idx >= 0 ? String(idx) : BLANK_OPTION);
          setEditNewKey("");
          setEditNewLabel("");
          setEditHold(nextRun.hold);
          setPasteLayerId(nextLayer.id);
          setPasteStart(
            String(Math.min(sheet.totalFrames, nextRun.startFrame + nextRun.durationFrames + 1)),
          );
        }
      }
      return;
    }

    if (!dirtyFieldsRef.current.has("edit-start") && focusedFieldRef.current !== "edit-start") {
      setEditStart(String(exactRun.startFrame + 1));
    }
    if (
      !dirtyFieldsRef.current.has("edit-duration") &&
      focusedFieldRef.current !== "edit-duration"
    ) {
      setEditDuration(String(exactRun.durationFrames));
    }
    if (
      !dirtyFieldsRef.current.has("edit-new-key") &&
      !dirtyFieldsRef.current.has("edit-new-label")
    ) {
      const entries = Object.entries(exactLayer.cellLabels);
      const cellIdx =
        exactRun.cellKey === null ? -1 : entries.findIndex(([k]) => k === exactRun.cellKey);
      setEditCellChoice(cellIdx >= 0 ? String(cellIdx) : BLANK_OPTION);
    }
    setEditHold(exactRun.hold);
  }, [
    clearEditorDrafts,
    pasteLayerId,
    selected.layerId,
    selected.runId,
    sheet.layers,
    sheet.totalFrames,
  ]);

  const blurActiveEl = () => {
    if (typeof document !== "undefined") {
      const active = document.activeElement as { blur?: () => void } | null;
      if (active && typeof active.blur === "function") active.blur();
    }
  };

  const handleFieldFocus = (fieldKey: string, currentValue: string) => {
    focusedFieldRef.current = fieldKey;
    if (!(fieldKey in lastValidRef.current)) {
      lastValidRef.current[fieldKey] = currentValue;
    }
  };

  const handleFieldBlur = (fieldKey: string) => {
    if (focusedFieldRef.current === fieldKey) {
      focusedFieldRef.current = null;
    }
  };

  const revertField = (fieldKey: string): boolean => {
    const isDirty = dirtyFieldsRef.current.has(fieldKey) || Boolean(fieldErrors[fieldKey]);
    if (!isDirty) return false;
    const fallback = lastValidRef.current[fieldKey];
    dirtyFieldsRef.current.delete(fieldKey);
    setFieldError(fieldKey, null);
    if (fieldKey === "edit-start") {
      setEditStart(fallback ?? (selectedRun ? String(selectedRun.startFrame + 1) : "1"));
    } else if (fieldKey === "edit-duration") {
      setEditDuration(fallback ?? (selectedRun ? String(selectedRun.durationFrames) : "1"));
    } else if (fieldKey === "edit-new-key") {
      setEditNewKey(fallback ?? "");
    } else if (fieldKey === "edit-new-label") {
      setEditNewLabel(fallback ?? "");
    } else if (fieldKey === "paste-start") {
      setPasteStart(fallback ?? "1");
    } else if (fieldKey === "mouth-draft") {
      setMouthDraft(fallback ?? "口A（修正版・笑顔）");
    } else if (fieldKey === "recipe-name") {
      setRecipeNameDraft(fallback ?? "");
    } else if (fieldKey === "recipe-note") {
      setRecipeNoteDraft(fallback ?? "");
    } else if (fieldKey === "recipe-search") {
      setRecipeSearchQuery(fallback ?? "");
    } else if (fieldKey === "filter-search") {
      setFilterQuery(fallback ?? "");
    } else if (fieldKey === "share-text") {
      setShareText(fallback ?? "");
    } else if (fieldKey === "xdts-text") {
      setXdtsText(fallback ?? "");
    } else {
      return false;
    }
    delete lastValidRef.current[fieldKey];
    focusedFieldRef.current = null;
    blurActiveEl();
    return true;
  };

  // 毎レンダー更新して capture 経路 Escape の stale closure を排除
  const revertActiveDraftRef = useRef<() => boolean>(() => false);
  revertActiveDraftRef.current = () => {
    const key = focusedFieldRef.current;
    if (!key) return false;
    return revertField(key);
  };

  const handleEscapeRef = useRef<() => void>(() => {});
  handleEscapeRef.current = () => {
    if (
      typeof window !== "undefined" &&
      (window.event as KeyboardEvent | undefined)?.repeat === true
    ) {
      return;
    }
    if (revertActiveDraftRef.current()) return;
    if (blurFocusedTextEntryInModal(modalRef.current)) return;
    const topDrawer = drawerStackRef.current.pop();
    if (topDrawer === "recipes" && recipesOpen) {
      setRecipesOpen(false);
      return;
    }
    if (topDrawer === "share" && shareOpen) {
      setShareOpen(false);
      return;
    }
    if (recipesOpen) {
      syncDrawerStack("recipes", false);
      setRecipesOpen(false);
      return;
    }
    if (shareOpen) {
      syncDrawerStack("share", false);
      setShareOpen(false);
      return;
    }
    onCloseRef.current();
  };

  USE_ISO_LAYOUT_EFFECT(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      handleEscapeRef.current();
    });
  }, [open]);

  const handleUndo = useCallback(() => {
    const scope =
      activeTab === "palette" ? "palette" : activeTab === "lighttable" ? "lighttable" : "sheet";
    runLockedSync("undo", scope, () => {
      if (activeTab === "palette") {
        const res = celPaletteActions.undo(normProjectId);
        emitPaletteFeedback(
          res.ok ? "ok" : "error",
          res.ok ? "パレット操作を元に戻しました" : (res.error ?? "これ以上元に戻せません"),
        );
        return;
      }
      if (activeTab === "lighttable") {
        const res = celLightTableActions.undo(normProjectId);
        emitLightTableFeedback(
          res.ok ? "ok" : "error",
          res.ok ? "ライトテーブル操作を元に戻しました" : (res.error ?? "これ以上元に戻せません"),
        );
        return;
      }
      const res = celTimesheetActions.undo();
      if (res.ok) clearEditorDrafts();
      setFeedback(
        res.ok
          ? { tone: "ok", message: "直前の操作を元に戻しました" }
          : { tone: "error", message: res.error ?? "これ以上元に戻せません" },
      );
    });
  }, [
    activeTab,
    clearEditorDrafts,
    emitLightTableFeedback,
    emitPaletteFeedback,
    normProjectId,
    runLockedSync,
  ]);

  const handleRedo = useCallback(() => {
    const scope =
      activeTab === "palette" ? "palette" : activeTab === "lighttable" ? "lighttable" : "sheet";
    runLockedSync("redo", scope, () => {
      if (activeTab === "palette") {
        const res = celPaletteActions.redo(normProjectId);
        emitPaletteFeedback(
          res.ok ? "ok" : "error",
          res.ok ? "パレット操作をやり直しました" : (res.error ?? "やり直す操作がありません"),
        );
        return;
      }
      if (activeTab === "lighttable") {
        const res = celLightTableActions.redo(normProjectId);
        emitLightTableFeedback(
          res.ok ? "ok" : "error",
          res.ok ? "ライトテーブル操作をやり直しました" : (res.error ?? "やり直す操作がありません"),
        );
        return;
      }
      const res = celTimesheetActions.redo();
      if (res.ok) clearEditorDrafts();
      setFeedback(
        res.ok
          ? { tone: "ok", message: "操作をやり直しました" }
          : { tone: "error", message: res.error ?? "やり直す操作がありません" },
      );
    });
  }, [
    activeTab,
    clearEditorDrafts,
    emitLightTableFeedback,
    emitPaletteFeedback,
    normProjectId,
    runLockedSync,
  ]);

  // Capture-phase Undo/Redo shortcut handler (repeat 保護＋二重発火防止)
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingStudioKey(event)) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "z") return;
      if (isEditableElement(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (getEventRepeat(event)) return;
      if (event.shiftKey) handleRedo();
      else handleUndo();
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [open, handleUndo, handleRedo]);

  // Playback loop
  useEffect(() => {
    if (!open || !isPlaying) return;
    const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, sheet.fps)));
    const timer = window.setInterval(() => {
      const next = (sheet.currentFrame + 1) % sheet.totalFrames;
      celTimesheetActions.setCurrentFrame(next);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [open, isPlaying, sheet.fps, sheet.currentFrame, sheet.totalFrames]);

  const filteredSheet = useMemo(
    () => filterCelSheetLayers(sheet.layers, filterQuery.replace(/\u3000/g, " "), filterStatus),
    [sheet.layers, filterQuery, filterStatus],
  );
  const allRecipes = useMemo(() => getAllCelRecipes(customRecipes), [customRecipes]);
  const filteredRecipes = useMemo(
    () => filterCelRecipes(allRecipes, recipeSearchQuery.replace(/\u3000/g, " ")),
    [allRecipes, recipeSearchQuery],
  );
  const { existingCellKeys, cellDisplayLabels } = useMemo(() => {
    const keys: string[] = [];
    const seen = new Set<string>();
    const labels: Record<string, string> = {};
    for (const layer of sheet.layers) {
      for (const [k, label] of Object.entries(layer.cellLabels)) {
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
        labels[k] = `${layer.name}: ${label}`;
      }
      for (const run of layer.exposures) {
        if (run.cellKey && !seen.has(run.cellKey)) {
          seen.add(run.cellKey);
          keys.push(run.cellKey);
          labels[run.cellKey] = `${layer.name}: ${layer.cellLabels[run.cellKey] ?? "登録セル"}`;
        }
      }
    }
    return { existingCellKeys: keys, cellDisplayLabels: labels };
  }, [sheet.layers]);
  const activePalette = useMemo(
    () =>
      paletteState.palettes.find((p) => p.paletteId === paletteState.activePaletteId) ??
      paletteState.palettes[0],
    [paletteState.palettes, paletteState.activePaletteId],
  );
  const resolvedActivePalette = useMemo(
    () => resolvePaletteVariation(activePalette, activePalette.activeVariationId),
    [activePalette],
  );
  const liveCellColors = useMemo(
    () => buildCellColorMap(resolvedActivePalette, existingCellKeys).cellColors,
    [resolvedActivePalette, existingCellKeys],
  );

  if (!open) return null;

  const persistRecipesWithRollback = (
    nextRecipes: readonly CelTimingRecipe[],
    prevRecipes: readonly CelTimingRecipe[],
  ): boolean => {
    if (typeof window === "undefined") return true;
    let prevRaw: string | null = null;
    try {
      prevRaw = window.localStorage.getItem(CEL_RECIPE_STORAGE_KEY);
    } catch {
      setCustomRecipes(prevRecipes);
      setToolsFeedback({
        tone: "error",
        message: "保存領域の読み取りに失敗したため、レシピの変更を取り消しました。",
      });
      return false;
    }

    const rollback = (message: string) => {
      setCustomRecipes(prevRecipes);
      try {
        if (prevRaw === null) window.localStorage.removeItem(CEL_RECIPE_STORAGE_KEY);
        else window.localStorage.setItem(CEL_RECIPE_STORAGE_KEY, prevRaw);
      } catch {
        // ignore rollback storage error
      }
      setToolsFeedback({ tone: "error", message });
    };

    try {
      saveCustomCelRecipes(nextRecipes);
      const afterRaw = window.localStorage.getItem(CEL_RECIPE_STORAGE_KEY);
      if (afterRaw === null) {
        rollback("レシピの保存を確認できなかったため直前の状態へ戻しました。");
        return false;
      }
      const expected = serializeExpectedRecipes(nextRecipes);
      if (!verifyPersistedRecipesEqual(afterRaw, expected)) {
        rollback("レシピ保存内容の照合に失敗したため直前の状態へ戻しました。");
        return false;
      }
      return true;
    } catch {
      rollback("レシピの保存に失敗したため直前の状態へ戻しました。");
      return false;
    }
  };

  const triggerDownloadSafe = (filename: string, text: string): boolean => {
    if (
      typeof document === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      setXdtsStatus({ tone: "error", message: "この環境ではファイル保存に対応していません。" });
      return false;
    }
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([text], { type: "application/json;charset=utf-8" });
      url = URL.createObjectURL(blob);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      const createdUrl = url;
      const timerId = setTimeout(() => {
        try {
          URL.revokeObjectURL(createdUrl);
        } catch {
          // ignore
        }
        pendingDownloadsRef.current = pendingDownloadsRef.current.filter(
          (entry) => entry.url !== createdUrl,
        );
      }, 1000);
      pendingDownloadsRef.current.push({ timerId, url: createdUrl });
      return true;
    } catch {
      if (anchor) {
        try {
          anchor.remove();
        } catch {
          // ignore
        }
      }
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      setXdtsStatus({ tone: "error", message: "XDTS ファイルの保存に失敗しました。" });
      return false;
    }
  };

  const guardInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
    onEscape?: () => void,
  ) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (getEventRepeat(event)) {
      if (
        event.key === "Enter" ||
        event.key === "Escape" ||
        event.key === "Delete" ||
        event.key === "Backspace"
      ) {
        if (event.key === "Enter" || event.key === "Escape") event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape?.();
      return;
    }
    if (event.key === "Enter") {
      event.stopPropagation();
      if (onEnter) {
        event.preventDefault();
        onEnter();
      }
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.stopPropagation();
    }
  };

  const guardButtonKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (getEventRepeat(event) && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const mouthLayer = sheet.layers.find((l) => l.id === "mouth");
  const mouthAUsages = mouthLayer ? countCellUsages(mouthLayer, "M_a") : 0;
  const resolvedSource = resolveSourceFrameAtOutput(
    sheet.currentFrame,
    sheet.speedFactor,
    sheet.totalFrames,
  );
  const secondsTotal = Math.round((sheet.totalFrames / Math.max(1, sheet.fps)) * 10) / 10;

  const handleStep = (delta: number) => {
    runLockedSync("step", String(delta), () => {
      setStopFlipbookSignal((n) => n + 1);
      setIsPlaying(false);
      const next = (sheet.currentFrame + delta + sheet.totalFrames) % sheet.totalFrames;
      celTimesheetActions.setCurrentFrame(next);
    });
  };

  const validateNewCellKeyLabel = ():
    | { readonly ok: true; readonly useNew: boolean; readonly key: string; readonly label: string }
    | { readonly ok: false; readonly error: string } => {
    const rawKey = editNewKey;
    const rawLabel = editNewLabel;
    if (hasSingleLineControlChars(rawKey)) {
      setFieldError("edit-new-key", "新しい絵の番号に制御文字は使用できません。");
      return { ok: false, error: "新しい絵の番号に制御文字は使用できません。" };
    }
    if (hasSingleLineControlChars(rawLabel)) {
      setFieldError("edit-new-label", "絵名に制御文字は使用できません。");
      return { ok: false, error: "絵名に制御文字は使用できません。" };
    }
    const trimmedKey = rawKey.trim();
    const trimmedLabel = rawLabel.trim();
    if (rawKey.length > 0 && !trimmedKey) {
      const msg = "新しい絵の番号は空白のみでは指定できません。";
      setFieldError("edit-new-key", msg);
      return { ok: false, error: msg };
    }
    if (rawLabel.length > 0 && !trimmedLabel) {
      const msg = "絵名は空白のみでは指定できません。";
      setFieldError("edit-new-label", msg);
      return { ok: false, error: msg };
    }
    if (!trimmedKey && trimmedLabel) {
      const msg = "絵名を指定する場合は新しい絵の番号も入力してください。";
      setFieldError("edit-new-key", msg);
      return { ok: false, error: msg };
    }
    if (trimmedKey && POLLUTION_KEYS.has(trimmedKey)) {
      const msg = `「${trimmedKey}」は安全のため絵の番号に使用できません。`;
      setFieldError("edit-new-key", msg);
      return { ok: false, error: msg };
    }
    if (rawKey.length > MAX_CELL_KEY_LEN) {
      const msg = `新しい絵の番号は ${MAX_CELL_KEY_LEN} 文字以内で入力してください。`;
      setFieldError("edit-new-key", msg);
      return { ok: false, error: msg };
    }
    if (rawLabel.length > MAX_CELL_LABEL_LEN) {
      const msg = `絵名は ${MAX_CELL_LABEL_LEN} 文字以内で入力してください。`;
      setFieldError("edit-new-label", msg);
      return { ok: false, error: msg };
    }
    setFieldError("edit-new-key", null);
    setFieldError("edit-new-label", null);
    return { ok: true, useNew: trimmedKey.length > 0, key: trimmedKey, label: trimmedLabel };
  };

  const handleApplyEdit = () => {
    if (!selectedLayer || !selectedRun) return;
    const startRes = parseStrictPositiveInt(editStart, 1, sheet.totalFrames, "開始コマ");
    if (!startRes.ok) {
      setFieldError("edit-start", startRes.error);
      setFeedback({ tone: "error", message: startRes.error });
      return;
    }
    const durRes = parseStrictPositiveInt(editDuration, 1, sheet.totalFrames, "尺（コマ数）");
    if (!durRes.ok) {
      setFieldError("edit-duration", durRes.error);
      setFeedback({ tone: "error", message: durRes.error });
      return;
    }
    // 1 始まり境界: start=120, duration=1 や start=1, duration=120 は正当受理
    if (startRes.value + durRes.value - 1 > sheet.totalFrames) {
      const msg = `開始コマ ${startRes.value} と尺 ${durRes.value} の終端が総コマ数（${sheet.totalFrames}）を超えています。`;
      setFieldError("edit-duration", msg);
      setFeedback({ tone: "error", message: msg });
      return;
    }
    setFieldError("edit-start", null);
    setFieldError("edit-duration", null);
    const keyLabelRes = validateNewCellKeyLabel();
    if (!keyLabelRes.ok) {
      setFeedback({ tone: "error", message: keyLabelRes.error });
      return;
    }

    runLockedSync("update-exposure", `${selectedLayer.id}:${selectedRun.id}`, () => {
      const cellEntries = Object.entries(selectedLayer.cellLabels);
      const selectedCellIdx =
        editCellChoice === BLANK_OPTION ? -1 : Number.parseInt(editCellChoice, 10);
      const chosenExistingKey =
        selectedCellIdx >= 0 && selectedCellIdx < cellEntries.length
          ? cellEntries[selectedCellIdx][0]
          : null;
      const cellKey = keyLabelRes.useNew ? keyLabelRes.key : chosenExistingKey;
      const res = celTimesheetActions.updateExposure(selectedLayer.id, selectedRun.id, {
        startFrame: startRes.value - 1,
        durationFrames: durRes.value,
        cellKey,
        cellLabel: keyLabelRes.useNew ? keyLabelRes.label || keyLabelRes.key : undefined,
        hold: editHold,
      });
      if (res.ok) {
        clearEditorDrafts();
        const latestLayer = getCelTimesheetState().layers.find((l) => l.id === selectedLayer.id);
        if (latestLayer) {
          const entries = Object.entries(latestLayer.cellLabels);
          const idx = cellKey === null ? -1 : entries.findIndex(([k]) => k === cellKey);
          setEditCellChoice(idx >= 0 ? String(idx) : BLANK_OPTION);
        }
        setEditStart(String(startRes.value));
        setEditDuration(String(durRes.value));
        setEditNewKey("");
        setEditNewLabel("");
        setFeedback({ tone: "ok", message: "区間を更新しました" });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "更新に失敗しました" });
      }
    });
  };

  const handlePresetDuration = (duration: 1 | 2 | 3) => {
    if (!selectedLayer || !selectedRun) return;
    runLockedSync("preset-duration", `${selectedLayer.id}:${selectedRun.id}:${duration}`, () => {
      const res = celTimesheetActions.setExposureDurationPreset(
        selectedLayer.id,
        selectedRun.id,
        duration,
        false,
      );
      if (res.ok) {
        dirtyFieldsRef.current.delete("edit-duration");
        delete lastValidRef.current["edit-duration"];
        setFieldError("edit-duration", null);
        setEditDuration(String(duration));
        setEditHold(false);
        setFeedback({ tone: "ok", message: `${duration} コマ打ちに変更しました` });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "尺を変更できませんでした" });
      }
    });
  };

  const handleAddAfter = () => {
    if (!selectedLayer) return;
    const durRes = parseStrictPositiveInt(editDuration, 1, sheet.totalFrames, "尺（コマ数）");
    if (!durRes.ok) {
      setFieldError("edit-duration", durRes.error);
      setFeedback({ tone: "error", message: durRes.error });
      return;
    }
    const start = selectedRun
      ? selectedRun.startFrame + selectedRun.durationFrames
      : sheet.currentFrame;
    runLockedSync("add-exposure", selectedLayer.id, () => {
      const cellEntries = Object.entries(selectedLayer.cellLabels);
      const selectedCellIdx =
        editCellChoice === BLANK_OPTION ? -1 : Number.parseInt(editCellChoice, 10);
      const cellKey =
        selectedCellIdx >= 0 && selectedCellIdx < cellEntries.length
          ? cellEntries[selectedCellIdx][0]
          : null;
      const res = celTimesheetActions.addExposure(selectedLayer.id, {
        startFrame: start,
        durationFrames: durRes.value,
        cellKey,
        hold: false,
      });
      if (res.ok && res.runId) {
        clearEditorDrafts();
        setSelected({ layerId: selectedLayer.id, runId: res.runId });
        setEditStart(String(start + 1));
        setEditDuration(String(durRes.value));
        setEditHold(false);
        setPasteStart(String(Math.min(sheet.totalFrames, start + durRes.value + 1)));
        setFeedback({ tone: "ok", message: "新しい区間を追加しました" });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "区間を追加できませんでした" });
      }
    });
  };

  const handleDuplicate = () => {
    if (!selectedLayer || !selectedRun) return;
    runLockedSync("duplicate-exposure", `${selectedLayer.id}:${selectedRun.id}`, () => {
      const res = celTimesheetActions.duplicateExposure(selectedLayer.id, selectedRun.id);
      if (res.ok && res.runId) {
        clearEditorDrafts();
        const nextStart = selectedRun.startFrame + selectedRun.durationFrames;
        setSelected({ layerId: selectedLayer.id, runId: res.runId });
        setEditStart(String(nextStart + 1));
        setEditDuration(String(selectedRun.durationFrames));
        setEditHold(selectedRun.hold);
        setFeedback({ tone: "ok", message: "区間を直後へ複製しました" });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "複製できませんでした" });
      }
    });
  };

  const handleDelete = () => {
    if (!selectedLayer || !selectedRun) return;
    runLockedSync("delete-exposure", `${selectedLayer.id}:${selectedRun.id}`, () => {
      const targetLayerId = selectedLayer.id;
      const targetRunId = selectedRun.id;
      const res = celTimesheetActions.deleteExposure(targetLayerId, targetRunId);
      if (res.ok) {
        const remaining = selectedLayer.exposures.filter((r) => r.id !== targetRunId);
        const fallbackRun = remaining[0];
        clearEditorDrafts();
        if (fallbackRun) {
          setSelected({ layerId: targetLayerId, runId: fallbackRun.id });
          setEditStart(String(fallbackRun.startFrame + 1));
          setEditDuration(String(fallbackRun.durationFrames));
          const entries = Object.entries(selectedLayer.cellLabels);
          const idx =
            fallbackRun.cellKey === null
              ? -1
              : entries.findIndex(([k]) => k === fallbackRun.cellKey);
          setEditCellChoice(idx >= 0 ? String(idx) : BLANK_OPTION);
          setEditHold(fallbackRun.hold);
        }
        setFeedback({ tone: "ok", message: "区間を削除しました" });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "削除できませんでした" });
      }
    });
  };

  const handleCopy = () => {
    if (!selectedLayer || !selectedRun) return;
    runLockedSync("copy-exposure", `${selectedLayer.id}:${selectedRun.id}`, () => {
      const res = celTimesheetActions.copyExposure(selectedLayer.id, selectedRun.id);
      setFeedback(
        res.ok
          ? { tone: "ok", message: "区間をコピーしました" }
          : { tone: "error", message: res.error ?? "コピーできませんでした" },
      );
    });
  };

  const handlePaste = () => {
    const startRes = parseStrictPositiveInt(pasteStart, 1, sheet.totalFrames, "貼付開始コマ");
    if (!startRes.ok) {
      setFieldError("paste-start", startRes.error);
      setFeedback({ tone: "error", message: startRes.error });
      return;
    }
    runLockedSync("paste-exposure", `${pasteLayerId}:${startRes.value}`, () => {
      const clip = sheet.clipboard;
      const res = celTimesheetActions.pasteExposure(pasteLayerId, startRes.value - 1);
      if (res.ok && res.runId) {
        clearEditorDrafts();
        setSelected({ layerId: pasteLayerId, runId: res.runId });
        setEditStart(String(startRes.value));
        setPasteStart(String(startRes.value));
        if (clip) {
          setEditDuration(String(clip.durationFrames));
          setEditHold(clip.hold);
          const targetLayer = getCelTimesheetState().layers.find((l) => l.id === pasteLayerId);
          if (clip.cellKey === null) {
            setEditCellChoice(BLANK_OPTION);
          } else if (targetLayer) {
            const entries = Object.entries(targetLayer.cellLabels);
            const idx = entries.findIndex(([k]) => k === clip.cellKey);
            setEditCellChoice(idx >= 0 ? String(idx) : BLANK_OPTION);
          }
        }
        setFeedback({ tone: "ok", message: "コピーした区間を貼り付けました" });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "貼り付けできませんでした" });
      }
    });
  };

  const handleUpdateMouth = () => {
    if (hasSingleLineControlChars(mouthDraft)) {
      const msg = "絵名に制御文字は使用できません。";
      setFieldError("mouth-draft", msg);
      setFeedback({ tone: "error", message: msg });
      return;
    }
    if (!mouthDraft.trim()) {
      const msg = "セルの絵名を入力してください。";
      setFieldError("mouth-draft", msg);
      setFeedback({ tone: "error", message: msg });
      return;
    }
    if (mouthDraft.length > MAX_CELL_LABEL_LEN) {
      const msg = `絵名は ${MAX_CELL_LABEL_LEN} 文字以内で入力してください。`;
      setFieldError("mouth-draft", msg);
      setFeedback({ tone: "error", message: msg });
      return;
    }
    runLockedSync("update-mouth", "mouth", () => {
      const res = celTimesheetActions.updateCellLabel("mouth", "M_a", mouthDraft);
      if (res.ok) {
        dirtyFieldsRef.current.delete("mouth-draft");
        delete lastValidRef.current["mouth-draft"];
        setFieldError("mouth-draft", null);
        setFeedback({ tone: "ok", message: "口Aの絵名を一括反映しました" });
      } else {
        setFeedback({ tone: "error", message: res.error ?? "更新に失敗しました" });
      }
    });
  };

  const handleShiftBlink = (delta: number) => {
    runLockedSync("shift-blink", String(delta), () => {
      const res = celTimesheetActions.shiftExposure("eye", "e_1", delta);
      setFeedback(
        res.ok
          ? { tone: "ok", message: `まばたきを ${delta > 0 ? "+1" : "-1"} コマ移動しました` }
          : { tone: "error", message: res.error ?? "移動できませんでした" },
      );
    });
  };

  const handleSaveRecipe = () => {
    if (hasSingleLineControlChars(recipeNameDraft)) {
      const msg = "レシピ名に制御文字は使用できません。";
      setFieldError("recipe-name", msg);
      setToolsFeedback({ tone: "error", message: msg });
      return;
    }
    if (recipeNameDraft.length > MAX_RECIPE_NAME_LEN) {
      const msg = `レシピ名は ${MAX_RECIPE_NAME_LEN} 文字以内で入力してください。`;
      setFieldError("recipe-name", msg);
      setToolsFeedback({ tone: "error", message: msg });
      return;
    }
    if (hasSingleLineControlChars(recipeNoteDraft)) {
      const msg = "用途メモに制御文字は使用できません。";
      setFieldError("recipe-note", msg);
      setToolsFeedback({ tone: "error", message: msg });
      return;
    }
    if (recipeNoteDraft.length > MAX_RECIPE_NOTE_LEN) {
      const msg = `用途メモは ${MAX_RECIPE_NOTE_LEN} 文字以内で入力してください。`;
      setFieldError("recipe-note", msg);
      setToolsFeedback({ tone: "error", message: msg });
      return;
    }
    runLockedSync("save-recipe", recipeNameDraft.trim() || "empty", () => {
      const prevRecipes = customRecipes;
      const res = upsertCustomCelRecipe(customRecipes, {
        name: recipeNameDraft,
        note: recipeNoteDraft,
        fps: sheet.fps,
        totalFrames: sheet.totalFrames,
        layers: extractCelRecipeLayers(sheet),
      });
      if (!res.ok) {
        setFieldError("recipe-name", res.message);
        setToolsFeedback({ tone: "error", message: res.message });
        return;
      }
      setCustomRecipes(res.recipes);
      if (!persistRecipesWithRollback(res.recipes, prevRecipes)) return;
      dirtyFieldsRef.current.delete("recipe-name");
      dirtyFieldsRef.current.delete("recipe-note");
      delete lastValidRef.current["recipe-name"];
      delete lastValidRef.current["recipe-note"];
      setFieldError("recipe-name", null);
      setFieldError("recipe-note", null);
      setRecipeNameDraft("");
      setRecipeNoteDraft("");
      setToolsFeedback({
        tone: "ok",
        message: res.updated
          ? `定番レシピ「${res.recipe.name}」を更新しました`
          : `定番レシピ「${res.recipe.name}」を保存しました`,
      });
    });
  };

  const handleApplyRecipe = (recipe: CelTimingRecipe) => {
    runLockedSync("apply-recipe", recipe.name, () => {
      const xdts = celRecipeToXdtsText(recipe.layers, recipe.fps, recipe.totalFrames);
      const res = celTimesheetActions.importFromXdtsText(xdts);
      if (res.ok) {
        clearEditorDrafts();
        setToolsFeedback({
          tone: "ok",
          message: `定番レシピ「${recipe.name}」を適用しました（元に戻すで復帰可能）`,
        });
      } else {
        setToolsFeedback({ tone: "error", message: res.error ?? "レシピ適用に失敗しました" });
      }
    });
  };

  const handleToggleFavoriteRecipe = (name: string) => {
    runLockedSync("fav-recipe", name, () => {
      const prevRecipes = customRecipes;
      const next = toggleFavoriteCelRecipe(customRecipes, name);
      setCustomRecipes(next);
      persistRecipesWithRollback(next, prevRecipes);
    });
  };

  const handleDeleteRecipe = (name: string) => {
    runLockedSync("delete-recipe", name, () => {
      const prevRecipes = customRecipes;
      const res = deleteCustomCelRecipe(customRecipes, name);
      if (!res.deleted) {
        setToolsFeedback({ tone: "warn", message: "既定レシピは削除できません" });
        return;
      }
      setCustomRecipes(res.recipes);
      if (!persistRecipesWithRollback(res.recipes, prevRecipes)) return;
      setToolsFeedback({ tone: "ok", message: `定番レシピ「${name}」を削除しました` });
    });
  };

  const buildProgressExport = (fmt: CelExportFormat) => {
    if (fmt === "markdown") return exportCelSheetMarkdown(sheet);
    if (fmt === "csv") return exportCelSheetCsv(sheet);
    return exportCelSheetJson(sheet, customRecipes);
  };

  const handleExportProgress = (fmt: CelExportFormat = exportFormat) => {
    runLockedSync("export-progress", fmt, () => {
      const res = buildProgressExport(fmt);
      if (!res.ok) {
        setToolsFeedback({ tone: "warn", message: res.message });
        return;
      }
      setShareText(res.text);
      setFieldError("share-text", null);
      const label =
        fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV（BOM・数式防御）" : "JSON";
      setToolsFeedback({
        tone: "ok",
        message: `${res.count} 区間を ${label} 形式で書き出しました（内部IDなし）`,
      });
    });
  };

  const handleCopyShareText = () => {
    void runLockedAsync("copy-share", exportFormat, async () => {
      const res = buildProgressExport(exportFormat);
      const text = shareText.trim() || (res.ok ? res.text : "");
      if (!text) {
        if (mountedRef.current) {
          setToolsFeedback({
            tone: "error",
            message: res.ok ? "コピーする内容がありません" : res.message,
          });
        }
        return;
      }
      if (!shareText.trim() && res.ok && mountedRef.current) setShareText(res.text);
      if (
        typeof navigator === "undefined" ||
        typeof navigator.clipboard?.writeText !== "function"
      ) {
        if (mountedRef.current) {
          setToolsFeedback({
            tone: "error",
            message:
              "クリップボードに非対応のためコピーできませんでした。テキストを手動で選択してください。",
          });
        }
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        if (mountedRef.current) {
          setToolsFeedback({
            tone: "ok",
            message: "進行表テキストをクリップボードへコピーしました",
          });
        }
      } catch {
        if (mountedRef.current) {
          setToolsFeedback({
            tone: "error",
            message:
              "クリップボードへのコピーが拒否されたか失敗しました。手動でコピーしてください。",
          });
        }
      }
    });
  };

  const handleImportPack = () => {
    runLockedSync("import-pack", importPolicy, () => {
      const guard = validateSafeJsonTree(shareText, { checkRecipeDuplicates: true });
      if (!guard.ok) {
        setFieldError("share-text", guard.error);
        setToolsFeedback({ tone: "error", message: guard.error });
        return;
      }
      const prevRecipes = customRecipes;
      let prevRaw: string | null = null;
      if (typeof window !== "undefined") {
        try {
          prevRaw = window.localStorage.getItem(CEL_RECIPE_STORAGE_KEY);
        } catch {
          const msg = "保存領域の読み取りに失敗したため取り込みを中止しました。";
          setFieldError("share-text", msg);
          setToolsFeedback({ tone: "error", message: msg });
          return;
        }
      }
      const res = importCelSheetPack(shareText, customRecipes, sheet.totalFrames, importPolicy);
      if (!res.ok) {
        setFieldError("share-text", res.message);
        setToolsFeedback({ tone: "error", message: res.message });
        return;
      }
      const s = res.summary;
      const warnings = [...guard.warnings];
      if (s.normalized > 0) warnings.push(`補正 ${s.normalized}箇所`);
      if (s.invalid > 0) warnings.push(`無効 ${s.invalid}件`);
      if (s.protectedBuiltIn > 0) warnings.push(`既定保護 ${s.protectedBuiltIn}件`);
      if (s.skipped > 0) warnings.push(`スキップ ${s.skipped}件`);

      if (s.added === 0 && s.overwritten === 0 && s.renamed === 0 && !res.appliedLayers) {
        const msg = [
          "取り込める新規・更新データが 0 件のため反映しませんでした（下書きを保持）",
          ...warnings,
        ].join("・");
        setFieldError("share-text", msg);
        setToolsFeedback({ tone: "error", message: msg });
        return;
      }

      setCustomRecipes(res.recipes);
      if (!persistRecipesWithRollback(res.recipes, prevRecipes)) {
        setFieldError("share-text", "レシピの保存確認に失敗しました。");
        return;
      }
      if (res.appliedLayers && res.appliedLayers.length > 0) {
        const xdts = celRecipeToXdtsText(res.appliedLayers, res.appliedFps, res.appliedTotalFrames);
        const applied = celTimesheetActions.importFromXdtsText(xdts);
        if (!applied.ok) {
          setCustomRecipes(prevRecipes);
          if (typeof window !== "undefined") {
            try {
              if (prevRaw === null) window.localStorage.removeItem(CEL_RECIPE_STORAGE_KEY);
              else window.localStorage.setItem(CEL_RECIPE_STORAGE_KEY, prevRaw);
            } catch {
              // ignore
            }
          }
          const msg = applied.error ?? "層データの反映に失敗したため取り込みを取り消しました。";
          setFieldError("share-text", msg);
          setToolsFeedback({ tone: "error", message: msg });
          return;
        }
        clearEditorDrafts();
      }
      dirtyFieldsRef.current.delete("share-text");
      delete lastValidRef.current["share-text"];
      setFieldError("share-text", null);
      const parts = [`追加 ${s.added}件`, `上書き ${s.overwritten}件`];
      if (s.renamed > 0) parts.push(`別名 ${s.renamed}件`);
      const allParts = [...parts, ...warnings];
      setToolsFeedback({
        tone: warnings.length > 0 ? "warn" : "ok",
        message: `取り込み完了: ${allParts.join("・")}`,
      });
    });
  };

  const handleReset = () => {
    if (activeTab === "palette") {
      runLockedSync("reset", "palette", () => {
        const res = celPaletteActions.resetProjectPalette(normProjectId);
        emitPaletteFeedback(
          res.ok ? "ok" : "error",
          res.ok
            ? "現在の作品の連動パレットを初期状態に戻しました"
            : (res.error ?? "初期化できませんでした"),
        );
      });
      return;
    }
    if (activeTab === "lighttable") {
      runLockedSync("reset", "lighttable", () => {
        setStopFlipbookSignal((n) => n + 1);
        const res = celLightTableActions.resetProject(normProjectId);
        emitLightTableFeedback(
          res.ok ? "ok" : "error",
          res.ok
            ? (res.summary ?? "現在の作品のライトテーブルを初期状態に戻しました")
            : (res.error ?? "初期化できませんでした"),
        );
      });
      return;
    }
    runLockedSync("reset", "sheet", () => {
      setIsPlaying(false);
      celTimesheetActions.resetToDefault();
      dirtyFieldsRef.current.clear();
      lastValidRef.current = {};
      focusedFieldRef.current = null;
      setFieldErrors({});
      setMouthDraft("口A（修正版・笑顔）");
      setSelected({ layerId: "mouth", runId: "m_0" });
      setEditStart("1");
      setEditDuration("3");
      setEditCellChoice("0");
      setEditNewKey("");
      setEditNewLabel("");
      setEditHold(false);
      setPasteLayerId("mouth");
      setPasteStart("16");
      setFilterQuery("");
      setFilterStatus("all");
      setRecipeNameDraft("");
      setRecipeNoteDraft("");
      setRecipeSearchQuery("");
      setToolsFeedback(null);
      setFeedback(null);
      setXdtsStatus(null);
    });
  };

  const handleExportXdts = () => {
    runLockedSync("export-xdts", "sheet", () => {
      const text = celTimesheetToXdts(sheet);
      setXdtsText(text);
      setFieldError("xdts-text", null);
      setXdtsStatus({
        tone: "ok",
        message: "現在のセル・タイムシートを XDTS 形式で書き出しました",
      });
    });
  };

  const handleCopyXdts = () => {
    void runLockedAsync("copy-xdts", "sheet", async () => {
      const text = xdtsText.trim() || celTimesheetToXdts(sheet);
      if (mountedRef.current) setXdtsText(text);
      if (
        typeof navigator === "undefined" ||
        typeof navigator.clipboard?.writeText !== "function"
      ) {
        if (mountedRef.current) {
          setXdtsStatus({
            tone: "error",
            message:
              "クリップボードに非対応のためコピーできませんでした。手動でコピーしてください。",
          });
        }
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        if (mountedRef.current) {
          setXdtsStatus({ tone: "ok", message: "XDTS をクリップボードへコピーしました" });
        }
      } catch {
        if (mountedRef.current) {
          setXdtsStatus({
            tone: "error",
            message: "書き出し欄のテキストをコピーできませんでした。手動でコピーしてください。",
          });
        }
      }
    });
  };

  const handleDownloadXdts = () => {
    runLockedSync("download-xdts", "sheet", () => {
      const text = celTimesheetToXdts(sheet);
      setXdtsText(text);
      if (triggerDownloadSafe("cel-sheet.xdts", text)) {
        setXdtsStatus({ tone: "ok", message: "XDTS ファイル（cel-sheet.xdts）を保存しました" });
      }
    });
  };

  const handleOpenInXdtsStudio = () => {
    runLockedSync("open-xdts-studio", "sheet", () => {
      const text = celTimesheetToXdts(sheet);
      setXdtsText(text);
      try {
        const payload = { rawText: text, edits: [], availableByLabel: {} };
        const expected = JSON.stringify(payload);
        saveXdtsSession(payload);
        if (typeof window !== "undefined") {
          const readback = window.localStorage.getItem(XDTS_SESSION_STORAGE_KEY);
          if (readback !== expected) {
            setXdtsStatus({
              tone: "error",
              message: "XDTS スタジオへの引き渡し保存を確認できませんでした。",
            });
            return;
          }
        }
        setXdtsStatus({
          tone: "ok",
          message: "XDTS スタジオへ引き渡しました（上部バーの「タイムシート」で開けます）",
        });
      } catch {
        setXdtsStatus({
          tone: "error",
          message: "XDTS スタジオへの引き渡し保存に失敗しました。",
        });
      }
    });
  };

  const applyXdtsImportText = (content: string, sourceLabel?: string) => {
    const guard = validateSafeJsonTree(content, { stripXdtsHeader: true });
    if (!guard.ok) {
      setFieldError("xdts-text", guard.error);
      setXdtsStatus({
        tone: "error",
        message: `取り込みを中止しました（既存シートは保持）: ${guard.error}`,
      });
      return;
    }
    const res = celTimesheetActions.importFromXdtsText(content);
    if (res.ok) {
      clearEditorDrafts();
      dirtyFieldsRef.current.delete("xdts-text");
      delete lastValidRef.current["xdts-text"];
      setFieldError("xdts-text", null);
      setXdtsStatus({
        tone: "ok",
        message: sourceLabel
          ? `${sourceLabel} から取り込みました`
          : "XDTS から層・区間・空セルを取り込みました",
      });
      setFeedback({ tone: "ok", message: "XDTS 取り込みを完了しました（元に戻すで復帰可能）" });
    } else {
      const msg = res.error ?? "不正な形式です";
      setFieldError("xdts-text", msg);
      setXdtsStatus({
        tone: "error",
        message: `取り込みを中止しました（既存シートは保持）: ${msg}`,
      });
    }
  };

  const handleImportXdts = () => {
    runLockedSync("import-xdts", "sheet", () => {
      applyXdtsImportText(xdtsText);
    });
  };

  const handleXdtsFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_PAYLOAD_BYTES) {
      setXdtsStatus({
        tone: "error",
        message: "ファイルサイズが上限（UTF-8 1 MiB）を超えているため取り込みを中止しました。",
      });
      return;
    }
    const token = fileLoadTokenRef.current + 1;
    fileLoadTokenRef.current = token;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore
      }
      activeReaderRef.current = null;
    }
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (!mountedRef.current || fileLoadTokenRef.current !== token) return;
      activeReaderRef.current = null;
      const content = typeof reader.result === "string" ? reader.result : "";
      if (utf8ByteLength(content) > MAX_PAYLOAD_BYTES) {
        setXdtsStatus({
          tone: "error",
          message: "ファイル内容が上限（UTF-8 1 MiB）を超えているため取り込みを中止しました。",
        });
        return;
      }
      setXdtsText(content);
      runLockedSync("import-xdts-file", file.name, () => {
        applyXdtsImportText(content, file.name);
      });
    };
    reader.onerror = () => {
      if (!mountedRef.current || fileLoadTokenRef.current !== token) return;
      activeReaderRef.current = null;
      setXdtsStatus({ tone: "error", message: "ファイルの読み込み中にエラーが発生しました。" });
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) {
        activeReaderRef.current = null;
      }
      if (mountedRef.current && fileLoadTokenRef.current === token) {
        setXdtsStatus({ tone: "error", message: "ファイルの読み込みが中断されました。" });
      }
    };
    try {
      reader.readAsText(file);
    } catch {
      activeReaderRef.current = null;
      setXdtsStatus({ tone: "error", message: "ファイルの読み込みを開始できませんでした。" });
    }
  };

  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="セル・タイムシート"
      data-testid="cel-timesheet-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-1.5 sm:p-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          backdropGuard.onMouseDown(event);
        }
      }}
      onPointerDown={backdropGuard.onPointerDown}
      onPointerUp={backdropGuard.onPointerUp}
      onPointerCancel={backdropGuard.onPointerCancel}
    >
      <div className="flex max-h-[92vh] w-full max-w-[1260px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Film className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <h2 className="text-[13px] font-semibold">セル・タイムシート</h2>
            <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums">
              {sheet.fps}fps / {sheet.totalFrames} コマ（{secondsTotal}秒）
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
              表示コマ {resolvedSource + 1}（補間なし）
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="cel-undo-btn"
              disabled={
                activeTab === "palette"
                  ? paletteState.undoCount === 0
                  : activeTab === "lighttable"
                    ? lightTableState.undoCount === 0
                    : sheet.undoCount === 0
              }
              onKeyDown={guardButtonKeyDown}
              onClick={handleUndo}
              title="元に戻す (Ctrl/Cmd+Z)"
              className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
            >
              <Undo2 className="h-3 w-3" />
              <span>元に戻す</span>
            </button>
            <button
              type="button"
              data-testid="cel-redo-btn"
              disabled={
                activeTab === "palette"
                  ? paletteState.redoCount === 0
                  : activeTab === "lighttable"
                    ? lightTableState.redoCount === 0
                    : sheet.redoCount === 0
              }
              onKeyDown={guardButtonKeyDown}
              onClick={handleRedo}
              title="やり直す (Ctrl/Cmd+Shift+Z)"
              className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
            >
              <Redo2 className="h-3 w-3" />
              <span>やり直す</span>
            </button>
            <div className="flex items-center gap-1 text-[11px]">
              <span className="text-[var(--text-secondary)]">速度:</span>
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  data-testid={`cel-speed-${sp}`}
                  aria-pressed={sheet.speedFactor === sp}
                  onKeyDown={guardButtonKeyDown}
                  onClick={() =>
                    runLockedSync("speed", String(sp), () => {
                      celTimesheetActions.setSpeedFactor(sp);
                    })
                  }
                  className={`rounded-[2px] border px-1.5 py-0.5 font-semibold tabular-nums ${
                    sheet.speedFactor === sp
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="cel-reset-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleReset}
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>初期状態に戻す</span>
            </button>
            <button
              type="button"
              onKeyDown={guardButtonKeyDown}
              onClick={onClose}
              aria-label="閉じる"
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Playback & Live Preview Bar */}
        <div
          data-testid="cel-live-preview"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-[11px] sm:px-4"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cel-step-prev-btn"
              aria-label="1コマ戻る"
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleStep(-1)}
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="cel-play-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                setStopFlipbookSignal((n) => n + 1);
                setIsPlaying((prev) => !prev);
              }}
              className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
            >
              {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>{isPlaying ? "停止" : "再生"}</span>
            </button>
            <button
              type="button"
              data-testid="cel-step-next-btn"
              aria-label="1コマ進む"
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleStep(1)}
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            type="range"
            data-testid="cel-scrubber"
            aria-label="表示コマ位置"
            min={0}
            max={Math.max(0, sheet.totalFrames - 1)}
            value={sheet.currentFrame}
            onChange={(e) => {
              setStopFlipbookSignal((n) => n + 1);
              setIsPlaying(false);
              celTimesheetActions.setCurrentFrame(Number(e.target.value));
            }}
            className="min-w-[120px] flex-1 accent-[var(--accent-focus)]"
          />
          <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-secondary)]">
            出力 {sheet.currentFrame + 1}/{sheet.totalFrames} → 参照 {resolvedSource + 1}
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {withStableDupKeys(sheet.layers, (l) => l.id).map(({ item: layer, key: lKey }) => {
              const info = resolveVisibleCellAtFrame(layer, resolvedSource);
              const liveHex = info.cellKey ? liveCellColors[info.cellKey] : undefined;
              return (
                <span
                  key={lKey}
                  data-testid={`cel-live-${layer.id}`}
                  className="inline-flex min-w-0 flex-wrap items-center gap-1 break-words rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                >
                  {liveHex && (
                    <span
                      data-testid={`cel-live-color-${layer.id}`}
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                      style={{ backgroundColor: liveHex }}
                    />
                  )}
                  <span className="font-semibold text-[var(--text-secondary)]">{layer.name}:</span>
                  <span>{info.label}</span>
                </span>
              );
            })}
          </div>
        </div>

        {/* Studio Mode Tabs */}
        <div
          role="tablist"
          aria-label="セル・タイムシート表示切替"
          className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 sm:px-4"
        >
          <button
            type="button"
            role="tab"
            data-testid="cel-tab-timesheet"
            aria-selected={activeTab === "timesheet"}
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              setActiveTab("timesheet");
              setPaletteExtFeedback(null);
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1 rounded-[2px] border px-2.5 py-1 text-[11px] font-medium ${
              activeTab === "timesheet"
                ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Layers className="h-3 w-3 shrink-0" />
            <span>タイムシート</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="cel-tab-palette"
            aria-selected={activeTab === "palette"}
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              setRecipesOpen(false);
              setShareOpen(false);
              syncDrawerStack("recipes", false);
              syncDrawerStack("share", false);
              setActiveTab("palette");
              setPaletteExtFeedback(null);
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1 rounded-[2px] border px-2.5 py-1 text-[11px] font-medium ${
              activeTab === "palette"
                ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Palette className="h-3 w-3 shrink-0" />
            <span>連動パレット</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
              {resolvedActivePalette.variation.name}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="cel-tab-lighttable"
            aria-selected={activeTab === "lighttable"}
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              setIsPlaying(false);
              setRecipesOpen(false);
              setShareOpen(false);
              syncDrawerStack("recipes", false);
              syncDrawerStack("share", false);
              setActiveTab("lighttable");
              setPaletteExtFeedback(null);
              setLightTableExtFeedback(null);
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1 rounded-[2px] border px-2.5 py-1 text-[11px] font-medium ${
              activeTab === "lighttable"
                ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Pin className="h-3 w-3 shrink-0" />
            <span>ライトテーブル</span>
            {lightTableState.pins.length > 0 && (
              <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                {lightTableState.pins.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        {activeTab === "palette" ? (
          <CelPaletteStudioPanel
            projectId={normProjectId}
            existingCellKeys={existingCellKeys}
            cellDisplayLabels={cellDisplayLabels}
            externalFeedback={paletteExtFeedback}
          />
        ) : activeTab === "lighttable" ? (
          <CelLightTablePanel
            projectId={normProjectId}
            layers={sheet.layers}
            totalFrames={sheet.totalFrames}
            currentSourceFrame={resolvedSource}
            externalFeedback={lightTableExtFeedback}
            stopFlipbookSignal={stopFlipbookSignal}
            onFlipbookPlayingChange={handleFlipbookPlayingChange}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[11px] lg:flex-row">
            {/* Left: Layer sheet grid */}
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <div className="min-w-0 break-words rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[var(--text-secondary)]">
                {sheet.statusMessage}
              </div>

              {feedback && (
                <div
                  role={feedback.tone === "error" ? "alert" : "status"}
                  data-testid="cel-feedback"
                  className={`min-w-0 break-words rounded-[3px] border px-3 py-1.5 ${
                    feedback.tone === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--status-ok)] bg-[var(--bg-surface)] text-[var(--status-ok)]"
                  }`}
                >
                  {feedback.message}
                </div>
              )}

              {/* Search, Status Filter, Timing Recipes & 3-Format Progress Share Bar */}
              <div
                data-testid="cel-filter-bar"
                className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative min-w-[140px] flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                    <input
                      id={filterSearchId}
                      type="text"
                      data-testid="cel-filter-search-input"
                      aria-label="列名・絵名・コマ番号で検索"
                      aria-invalid={Boolean(fieldErrors["filter-search"]) || undefined}
                      aria-describedby={
                        fieldErrors["filter-search"] ? filterSearchErrId : undefined
                      }
                      placeholder="列名・絵名・コマ番号で検索"
                      value={filterQuery}
                      onFocus={() => handleFieldFocus("filter-search", filterQuery)}
                      onBlur={() => handleFieldBlur("filter-search")}
                      onChange={(e) => {
                        const next = e.target.value;
                        dirtyFieldsRef.current.add("filter-search");
                        setFilterQuery(next);
                        if (hasSingleLineControlChars(next)) {
                          setFieldError("filter-search", "検索語に制御文字は使用できません。");
                        } else if (next.length > MAX_SEARCH_LEN) {
                          setFieldError(
                            "filter-search",
                            `検索語は ${MAX_SEARCH_LEN} 文字以内で入力してください。`,
                          );
                        } else {
                          setFieldError("filter-search", null);
                        }
                      }}
                      onKeyDown={(e) =>
                        guardInputKeyDown(e, undefined, () => {
                          revertField("filter-search");
                        })
                      }
                      className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pr-2 pl-6 text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        ["all", "すべて"],
                        ["active", "作画区間"],
                        ["hold", "止め"],
                        ["blank", "空セル"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        data-testid={`cel-filter-status-${id}`}
                        aria-pressed={filterStatus === id}
                        onKeyDown={guardButtonKeyDown}
                        onClick={() => setFilterStatus(id)}
                        className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                          filterStatus === id
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span
                    data-testid="cel-filter-count"
                    className="shrink-0 font-timecode text-[10px] tabular-nums text-[var(--text-secondary)]"
                  >
                    表示 {filteredSheet.matchedCount} / {filteredSheet.totalCount} 区間
                  </span>
                  {(filterQuery || filterStatus !== "all") && (
                    <button
                      type="button"
                      data-testid="cel-filter-clear-btn"
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => {
                        dirtyFieldsRef.current.delete("filter-search");
                        delete lastValidRef.current["filter-search"];
                        setFieldError("filter-search", null);
                        setFilterQuery("");
                        setFilterStatus("all");
                      }}
                      className="inline-flex h-[24px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <X className="h-2.5 w-2.5" />
                      解除
                    </button>
                  )}
                </div>
                {fieldErrors["filter-search"] && (
                  <div
                    id={filterSearchErrId}
                    role="alert"
                    className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {fieldErrors["filter-search"]}
                  </div>
                )}

                <div
                  data-testid="cel-tools-bar"
                  className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
                >
                  <button
                    type="button"
                    data-testid="cel-recipes-toggle"
                    aria-expanded={recipesOpen}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => {
                      const nextOpen = !recipesOpen;
                      syncDrawerStack("recipes", nextOpen);
                      setRecipesOpen(nextOpen);
                    }}
                    className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
                      recipesOpen
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Bookmark className="h-3 w-3" />
                    定番レシピ ({allRecipes.length})
                  </button>
                  <button
                    type="button"
                    data-testid="cel-share-toggle"
                    aria-expanded={shareOpen}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => {
                      const nextOpen = !shareOpen;
                      syncDrawerStack("share", nextOpen);
                      setShareOpen(nextOpen);
                      if (nextOpen && !shareText.trim()) {
                        const res = buildProgressExport(exportFormat);
                        if (res.ok) setShareText(res.text);
                      }
                    }}
                    className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
                      shareOpen
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Share2 className="h-3 w-3" />
                    進行表書出・共有
                  </button>
                </div>

                {recipesOpen ? (
                  <div
                    data-testid="cel-recipes-drawer"
                    className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        id={recipeNameId}
                        type="text"
                        data-testid="cel-recipe-name-input"
                        aria-label="レシピ名"
                        aria-invalid={Boolean(fieldErrors["recipe-name"]) || undefined}
                        aria-describedby={fieldErrors["recipe-name"] ? recipeNameErrId : undefined}
                        placeholder="レシピ名（例：会話まばたき）"
                        value={recipeNameDraft}
                        onFocus={() => handleFieldFocus("recipe-name", recipeNameDraft)}
                        onBlur={() => handleFieldBlur("recipe-name")}
                        onChange={(e) => {
                          dirtyFieldsRef.current.add("recipe-name");
                          setRecipeNameDraft(e.target.value);
                          if (fieldErrors["recipe-name"]) setFieldError("recipe-name", null);
                        }}
                        onKeyDown={(e) =>
                          guardInputKeyDown(e, handleSaveRecipe, () => {
                            revertField("recipe-name");
                          })
                        }
                        className="h-[24px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                      />
                      <input
                        id={recipeNoteId}
                        type="text"
                        data-testid="cel-recipe-note-input"
                        aria-label="用途メモ"
                        aria-invalid={Boolean(fieldErrors["recipe-note"]) || undefined}
                        aria-describedby={fieldErrors["recipe-note"] ? recipeNoteErrId : undefined}
                        placeholder="用途メモ（任意）"
                        value={recipeNoteDraft}
                        onFocus={() => handleFieldFocus("recipe-note", recipeNoteDraft)}
                        onBlur={() => handleFieldBlur("recipe-note")}
                        onChange={(e) => {
                          dirtyFieldsRef.current.add("recipe-note");
                          setRecipeNoteDraft(e.target.value);
                          if (fieldErrors["recipe-note"]) setFieldError("recipe-note", null);
                        }}
                        onKeyDown={(e) =>
                          guardInputKeyDown(e, handleSaveRecipe, () => {
                            revertField("recipe-note");
                          })
                        }
                        className="h-[24px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                      />
                      <button
                        type="button"
                        data-testid="cel-recipe-save-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleSaveRecipe}
                        className="inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                      >
                        <Save className="h-3 w-3" />
                        保存
                      </button>
                    </div>
                    {fieldErrors["recipe-name"] && (
                      <div
                        id={recipeNameErrId}
                        role="alert"
                        className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["recipe-name"]}
                      </div>
                    )}
                    {fieldErrors["recipe-note"] && (
                      <div
                        id={recipeNoteErrId}
                        role="alert"
                        className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["recipe-note"]}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="relative min-w-[120px] flex-1">
                        <Search className="pointer-events-none absolute top-1/2 left-2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                        <input
                          id={recipeSearchId}
                          type="text"
                          data-testid="cel-recipe-search-input"
                          aria-label="レシピ名・メモで検索"
                          aria-invalid={Boolean(fieldErrors["recipe-search"]) || undefined}
                          aria-describedby={
                            fieldErrors["recipe-search"] ? recipeSearchErrId : undefined
                          }
                          placeholder="レシピ名・メモで検索"
                          value={recipeSearchQuery}
                          onFocus={() => handleFieldFocus("recipe-search", recipeSearchQuery)}
                          onBlur={() => handleFieldBlur("recipe-search")}
                          onChange={(e) => {
                            const next = e.target.value;
                            dirtyFieldsRef.current.add("recipe-search");
                            setRecipeSearchQuery(next);
                            if (hasSingleLineControlChars(next)) {
                              setFieldError("recipe-search", "検索語に制御文字は使用できません。");
                            } else if (next.length > MAX_SEARCH_LEN) {
                              setFieldError(
                                "recipe-search",
                                `検索語は ${MAX_SEARCH_LEN} 文字以内で入力してください。`,
                              );
                            } else {
                              setFieldError("recipe-search", null);
                            }
                          }}
                          onKeyDown={(e) =>
                            guardInputKeyDown(e, undefined, () => {
                              revertField("recipe-search");
                            })
                          }
                          className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                        />
                      </div>
                      <span className="shrink-0 font-timecode text-[10px] tabular-nums text-[var(--text-secondary)]">
                        {filteredRecipes.length}/{allRecipes.length}件
                      </span>
                    </div>
                    {fieldErrors["recipe-search"] && (
                      <div
                        id={recipeSearchErrId}
                        role="alert"
                        className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["recipe-search"]}
                      </div>
                    )}
                    <div className="grid max-h-[140px] grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
                      {filteredRecipes.length === 0 ? (
                        <p className="col-span-full m-0 py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                          一致するレシピはありません
                        </p>
                      ) : (
                        withStableDupKeys(
                          filteredRecipes,
                          (r) => `${r.builtIn ? "bi" : "cu"}:${r.name}`,
                        ).map(({ item: recipe, key: rKey }) => (
                          <div
                            key={rKey}
                            data-testid={`cel-recipe-item-${recipe.name}`}
                            className="flex items-start justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
                          >
                            <button
                              type="button"
                              onKeyDown={guardButtonKeyDown}
                              onClick={() => handleApplyRecipe(recipe)}
                              className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
                            >
                              <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
                                <span className="min-w-0 break-words text-[10px] font-semibold text-[var(--text-primary)]">
                                  {recipe.name}
                                </span>
                                {recipe.builtIn ? (
                                  <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                                    既定
                                  </span>
                                ) : null}
                              </span>
                              {recipe.note ? (
                                <span className="w-full min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
                                  {recipe.note}
                                </span>
                              ) : null}
                            </button>
                            {!recipe.builtIn ? (
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  aria-label={`${recipe.name} をお気に入り切替`}
                                  aria-pressed={recipe.favorite}
                                  onKeyDown={guardButtonKeyDown}
                                  onClick={() => handleToggleFavoriteRecipe(recipe.name)}
                                  className={`inline-flex h-5 w-5 items-center justify-center rounded-[2px] border ${
                                    recipe.favorite
                                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                  }`}
                                >
                                  <Star
                                    className="h-2.5 w-2.5"
                                    fill={recipe.favorite ? "currentColor" : "none"}
                                  />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`${recipe.name} を削除`}
                                  onKeyDown={guardButtonKeyDown}
                                  onClick={() => handleDeleteRecipe(recipe.name)}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                                >
                                  <Trash2 className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ) : null}

                {shareOpen ? (
                  <div
                    data-testid="cel-share-drawer"
                    className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {(["markdown", "csv", "json"] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            data-testid={`cel-export-format-${fmt}`}
                            aria-pressed={exportFormat === fmt}
                            onKeyDown={guardButtonKeyDown}
                            onClick={() => {
                              setExportFormat(fmt);
                              const res = buildProgressExport(fmt);
                              if (res.ok) setShareText(res.text);
                            }}
                            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
                              exportFormat === fmt
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            {fmt === "markdown" ? "Markdown" : fmt.toUpperCase()}
                          </button>
                        ))}
                      </div>
                      <label className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <span>重複時の扱い</span>
                        <select
                          data-testid="cel-import-policy-select"
                          value={importPolicy}
                          onChange={(e) => setImportPolicy(e.target.value as CelImportPolicy)}
                          className="h-[22px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none"
                        >
                          <option value="rename">別名追加</option>
                          <option value="overwrite">上書き</option>
                          <option value="skip">スキップ</option>
                        </select>
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="cel-export-progress-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={() => handleExportProgress(exportFormat)}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Download className="h-3 w-3" />
                        書き出し
                      </button>
                      <button
                        type="button"
                        data-testid="cel-share-copy-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleCopyShareText}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Copy className="h-3 w-3" />
                        コピー
                      </button>
                      <button
                        type="button"
                        data-testid="cel-share-import-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleImportPack}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                      >
                        <Upload className="h-3 w-3" />
                        JSON取り込み
                      </button>
                    </div>
                    <textarea
                      id={shareTextId}
                      data-testid="cel-share-textarea"
                      aria-label="進行表・共有データ"
                      aria-invalid={Boolean(fieldErrors["share-text"]) || undefined}
                      aria-describedby={toolsFeedback?.tone === "error" ? toolsFbId : undefined}
                      rows={4}
                      placeholder="書き出した進行表、または受け取った共有 JSON を貼り付け"
                      value={shareText}
                      onFocus={() => handleFieldFocus("share-text", shareText)}
                      onBlur={() => handleFieldBlur("share-text")}
                      onChange={(e) => {
                        dirtyFieldsRef.current.add("share-text");
                        setShareText(e.target.value);
                        if (fieldErrors["share-text"]) setFieldError("share-text", null);
                      }}
                      onKeyDown={(e) =>
                        guardInputKeyDown(e, undefined, () => {
                          revertField("share-text");
                        })
                      }
                      className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                    />
                  </div>
                ) : null}

                {toolsFeedback ? (
                  <div
                    id={toolsFbId}
                    role={toolsFeedback.tone === "error" ? "alert" : "status"}
                    data-testid="cel-tools-feedback"
                    className={`min-w-0 break-words rounded-[2px] border px-2 py-1 text-[10px] ${
                      toolsFeedback.tone === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : toolsFeedback.tone === "warn"
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {toolsFeedback.message}
                  </div>
                ) : null}
              </div>

              {filteredSheet.matchedCount === 0 ? (
                <div
                  data-testid="cel-filter-empty"
                  className="flex flex-col items-center justify-center gap-1.5 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]"
                >
                  <span>条件に一致するセル区間が見つかりませんでした。</span>
                  <button
                    type="button"
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => {
                      dirtyFieldsRef.current.delete("filter-search");
                      delete lastValidRef.current["filter-search"];
                      setFieldError("filter-search", null);
                      setFilterQuery("");
                      setFilterStatus("all");
                    }}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    絞り込みを解除
                  </button>
                </div>
              ) : (
                <div
                  data-testid="cel-timesheet-grid"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4"
                >
                  {withStableDupKeys(filteredSheet.layers, (l) => l.id).map(
                    ({ item: layer, key: lKey }) => (
                      <section
                        key={lKey}
                        data-testid={`cel-layer-${layer.id}`}
                        className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] pb-1">
                          <span className="inline-flex min-w-0 items-center gap-1 font-semibold text-[var(--text-primary)]">
                            <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                            <span className="min-w-0 break-words">{layer.name}</span>
                          </span>
                          <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                            {layer.exposures.length} 区間
                          </span>
                        </div>
                        <div className="flex flex-col gap-1">
                          {withStableDupKeys(layer.exposures, (r) => r.id).map(
                            ({ item: run, key: rKey }) => {
                              const label = run.cellKey
                                ? (layer.cellLabels[run.cellKey] ?? "未登録")
                                : "空セル（透過）";
                              const isSelected =
                                selectedLayer?.id === layer.id && selectedRun?.id === run.id;
                              const isCurrent =
                                resolvedSource >= run.startFrame &&
                                resolvedSource < run.startFrame + run.durationFrames;
                              return (
                                <button
                                  key={rKey}
                                  type="button"
                                  data-testid={`cel-run-${run.id}`}
                                  onKeyDown={guardButtonKeyDown}
                                  onClick={() => syncEditorFromRun(layer.id, run.id)}
                                  className={`flex w-full min-w-0 flex-col gap-0.5 rounded-[2px] border px-2 py-1 text-left text-[11px] transition-colors ${
                                    isSelected
                                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                      : run.cellKey === null
                                        ? "border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)]"
                                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1 tabular-nums">
                                    <span className="font-semibold">
                                      {isCurrent ? "▸ " : ""}
                                      {run.startFrame + 1}〜{run.startFrame + run.durationFrames}{" "}
                                      コマ
                                    </span>
                                    <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                      {run.hold ? "止め" : `${run.durationFrames}コマ打ち`}
                                    </span>
                                  </div>
                                  <div className="min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
                                    {label}
                                  </div>
                                </button>
                              );
                            },
                          )}
                        </div>
                      </section>
                    ),
                  )}
                </div>
              )}

              {/* Quick Operations (preserved from #490) */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
                    同じ口の絵を一括で更新（{mouthAUsages} 箇所に反映）
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      id={mouthInputId}
                      type="text"
                      value={mouthDraft}
                      aria-label="口Aの新しい絵名"
                      aria-invalid={Boolean(fieldErrors["mouth-draft"]) || undefined}
                      aria-describedby={fieldErrors["mouth-draft"] ? mouthErrId : undefined}
                      onFocus={() => handleFieldFocus("mouth-draft", mouthDraft)}
                      onBlur={() => handleFieldBlur("mouth-draft")}
                      onChange={(e) => {
                        dirtyFieldsRef.current.add("mouth-draft");
                        setMouthDraft(e.target.value);
                        if (fieldErrors["mouth-draft"]) setFieldError("mouth-draft", null);
                      }}
                      onKeyDown={(e) =>
                        guardInputKeyDown(e, handleUpdateMouth, () => {
                          revertField("mouth-draft");
                        })
                      }
                      className="min-w-[120px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid="cel-update-mouth-btn"
                      onKeyDown={guardButtonKeyDown}
                      onClick={handleUpdateMouth}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>一括反映</span>
                    </button>
                  </div>
                  {fieldErrors["mouth-draft"] && (
                    <div
                      id={mouthErrId}
                      role="alert"
                      className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {fieldErrors["mouth-draft"]}
                    </div>
                  )}
                </div>

                <div className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
                    まばたきを 1 コマだけ独立移動（体・口は不変）
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="cel-blink-prev-btn"
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => handleShiftBlink(-1)}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ArrowLeft className="h-3 w-3" />
                      <span>1コマ前へ</span>
                    </button>
                    <button
                      type="button"
                      data-testid="cel-blink-next-btn"
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => handleShiftBlink(1)}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <span>1コマ後へ</span>
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Selected Exposure Inspector & XDTS Bridge */}
            <aside className="flex w-full min-w-0 shrink-0 flex-col gap-2.5 lg:w-[360px]">
              {/* Exposure Editor */}
              <section
                data-testid="cel-editor-panel"
                className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] pb-1">
                  <span className="font-semibold text-[var(--text-primary)]">選択区間の編集</span>
                  {selectedLayer && selectedRun && (
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      {selectedLayer.name} / {selectedRun.startFrame + 1}〜
                      {selectedRun.startFrame + selectedRun.durationFrames} コマ
                    </span>
                  )}
                </div>

                {selectedLayer && selectedRun ? (
                  <>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      <label
                        htmlFor={editStartId}
                        className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        <span>開始コマ</span>
                        <input
                          id={editStartId}
                          type="text"
                          inputMode="numeric"
                          data-testid="cel-edit-start"
                          aria-invalid={Boolean(fieldErrors["edit-start"]) || undefined}
                          aria-describedby={fieldErrors["edit-start"] ? editStartErrId : undefined}
                          value={editStart}
                          onFocus={() => handleFieldFocus("edit-start", editStart)}
                          onBlur={() => handleFieldBlur("edit-start")}
                          onChange={(e) => {
                            dirtyFieldsRef.current.add("edit-start");
                            setEditStart(e.target.value);
                            if (fieldErrors["edit-start"]) setFieldError("edit-start", null);
                          }}
                          onKeyDown={(e) =>
                            guardInputKeyDown(e, handleApplyEdit, () => {
                              revertField("edit-start");
                            })
                          }
                          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                      </label>
                      <label
                        htmlFor={editDurId}
                        className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        <span>尺（コマ数）</span>
                        <input
                          id={editDurId}
                          type="text"
                          inputMode="numeric"
                          data-testid="cel-edit-duration"
                          aria-invalid={Boolean(fieldErrors["edit-duration"]) || undefined}
                          aria-describedby={fieldErrors["edit-duration"] ? editDurErrId : undefined}
                          value={editDuration}
                          onFocus={() => handleFieldFocus("edit-duration", editDuration)}
                          onBlur={() => handleFieldBlur("edit-duration")}
                          onChange={(e) => {
                            dirtyFieldsRef.current.add("edit-duration");
                            setEditDuration(e.target.value);
                            if (fieldErrors["edit-duration"]) setFieldError("edit-duration", null);
                          }}
                          onKeyDown={(e) =>
                            guardInputKeyDown(e, handleApplyEdit, () => {
                              revertField("edit-duration");
                            })
                          }
                          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                      </label>
                    </div>
                    {fieldErrors["edit-start"] && (
                      <div
                        id={editStartErrId}
                        role="alert"
                        className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["edit-start"]}
                      </div>
                    )}
                    {fieldErrors["edit-duration"] && (
                      <div
                        id={editDurErrId}
                        role="alert"
                        className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["edit-duration"]}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1">
                      {([1, 2, 3] as const).map((n) => (
                        <button
                          key={n}
                          type="button"
                          data-testid={`cel-preset-${n}`}
                          onKeyDown={guardButtonKeyDown}
                          onClick={() => handlePresetDuration(n)}
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] font-medium hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          {n}コマ打ち
                        </button>
                      ))}
                      <label className="ml-auto inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          data-testid="cel-edit-hold"
                          checked={editHold}
                          onChange={(e) => setEditHold(e.target.checked)}
                        />
                        <span>止め</span>
                      </label>
                    </div>

                    <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                      <span>絵の割り当て</span>
                      <select
                        data-testid="cel-edit-cell-select"
                        value={editCellChoice}
                        onChange={(e) => setEditCellChoice(e.target.value)}
                        className="min-w-0 max-w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1 text-[11px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                      >
                        <option value={BLANK_OPTION}>空セル（透過）</option>
                        {withStableDupKeys(
                          Object.entries(selectedLayer.cellLabels),
                          ([k]) => k,
                        ).map(({ item: [, label], key: optKey }, idx) => (
                          <option key={optKey} value={String(idx)}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      <input
                        id={editNewKeyId}
                        type="text"
                        data-testid="cel-edit-new-key"
                        aria-label="新しい絵の番号"
                        aria-invalid={Boolean(fieldErrors["edit-new-key"]) || undefined}
                        aria-describedby={fieldErrors["edit-new-key"] ? editNewKeyErrId : undefined}
                        placeholder="新しい絵の番号（例: 3）"
                        value={editNewKey}
                        onFocus={() => handleFieldFocus("edit-new-key", editNewKey)}
                        onBlur={() => handleFieldBlur("edit-new-key")}
                        onChange={(e) => {
                          dirtyFieldsRef.current.add("edit-new-key");
                          setEditNewKey(e.target.value);
                          if (fieldErrors["edit-new-key"]) setFieldError("edit-new-key", null);
                        }}
                        onKeyDown={(e) =>
                          guardInputKeyDown(e, handleApplyEdit, () => {
                            revertField("edit-new-key");
                          })
                        }
                        className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                      <input
                        id={editNewLabelId}
                        type="text"
                        data-testid="cel-edit-new-label"
                        aria-label="新しい絵名"
                        aria-invalid={Boolean(fieldErrors["edit-new-label"]) || undefined}
                        aria-describedby={
                          fieldErrors["edit-new-label"] ? editNewLabelErrId : undefined
                        }
                        placeholder="絵名（例: 口C（う））"
                        value={editNewLabel}
                        onFocus={() => handleFieldFocus("edit-new-label", editNewLabel)}
                        onBlur={() => handleFieldBlur("edit-new-label")}
                        onChange={(e) => {
                          dirtyFieldsRef.current.add("edit-new-label");
                          setEditNewLabel(e.target.value);
                          if (fieldErrors["edit-new-label"]) setFieldError("edit-new-label", null);
                        }}
                        onKeyDown={(e) =>
                          guardInputKeyDown(e, handleApplyEdit, () => {
                            revertField("edit-new-label");
                          })
                        }
                        className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </div>
                    {fieldErrors["edit-new-key"] && (
                      <div
                        id={editNewKeyErrId}
                        role="alert"
                        className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["edit-new-key"]}
                      </div>
                    )}
                    {fieldErrors["edit-new-label"] && (
                      <div
                        id={editNewLabelErrId}
                        role="alert"
                        className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["edit-new-label"]}
                      </div>
                    )}

                    <button
                      type="button"
                      data-testid="cel-edit-apply-btn"
                      onKeyDown={guardButtonKeyDown}
                      onClick={handleApplyEdit}
                      className="w-full rounded-[3px] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                    >
                      この内容で区間を更新
                    </button>

                    <div className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] pt-2 sm:grid-cols-4">
                      <button
                        type="button"
                        data-testid="cel-add-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleAddAfter}
                        className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>追加</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cel-dup-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleDuplicate}
                        className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>複製</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cel-copy-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleCopy}
                        className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        <ClipboardCopy className="h-3 w-3" />
                        <span>コピー</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cel-delete-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handleDelete}
                        className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>削除</span>
                      </button>
                    </div>

                    {/* Paste target controls */}
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <select
                        data-testid="cel-paste-layer"
                        aria-label="貼り付け先の層"
                        value={pasteLayerId}
                        onChange={(e) => setPasteLayerId(e.target.value)}
                        className="min-w-0 max-w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[11px] text-[var(--select-fg)]"
                      >
                        {withStableDupKeys(sheet.layers, (l) => l.id).map(
                          ({ item: l, key: lKey }) => (
                            <option key={lKey} value={l.id}>
                              {l.name}
                            </option>
                          ),
                        )}
                      </select>
                      <input
                        id={pasteStartId}
                        type="text"
                        inputMode="numeric"
                        data-testid="cel-paste-start"
                        aria-label="貼り付け開始コマ"
                        aria-invalid={Boolean(fieldErrors["paste-start"]) || undefined}
                        aria-describedby={fieldErrors["paste-start"] ? pasteStartErrId : undefined}
                        value={pasteStart}
                        onFocus={() => handleFieldFocus("paste-start", pasteStart)}
                        onBlur={() => handleFieldBlur("paste-start")}
                        onChange={(e) => {
                          dirtyFieldsRef.current.add("paste-start");
                          setPasteStart(e.target.value);
                          if (fieldErrors["paste-start"]) setFieldError("paste-start", null);
                        }}
                        onKeyDown={(e) =>
                          guardInputKeyDown(e, handlePaste, () => {
                            revertField("paste-start");
                          })
                        }
                        className="w-[62px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-center text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                      <button
                        type="button"
                        data-testid="cel-paste-btn"
                        onKeyDown={guardButtonKeyDown}
                        onClick={handlePaste}
                        className="inline-flex min-w-[104px] flex-1 items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                      >
                        <ClipboardPaste className="h-3 w-3 shrink-0" />
                        <span>指定位置に貼付</span>
                      </button>
                    </div>
                    {fieldErrors["paste-start"] && (
                      <div
                        id={pasteStartErrId}
                        role="alert"
                        className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {fieldErrors["paste-start"]}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    左の表から編集したい区間をクリックしてください。
                  </p>
                )}
              </section>

              {/* XDTS Bidirectional Bridge */}
              <section
                data-testid="cel-xdts-bridge"
                className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="font-semibold text-[var(--text-primary)]">
                  標準タイムシート（XDTS）双方向変換
                </div>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  <button
                    type="button"
                    data-testid="cel-xdts-export-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleExportXdts}
                    className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--bg-active)]"
                  >
                    <span>XDTS へ書き出し</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cel-xdts-copy-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleCopyXdts}
                    className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
                  >
                    <ClipboardCopy className="h-3 w-3" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cel-xdts-download-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleDownloadXdts}
                    className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>ファイル保存</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cel-xdts-open-studio-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleOpenInXdtsStudio}
                    className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>スタジオへ渡す</span>
                  </button>
                </div>
                <textarea
                  id={xdtsTextId}
                  data-testid="cel-xdts-textarea"
                  aria-label="XDTS データ"
                  aria-invalid={Boolean(fieldErrors["xdts-text"]) || undefined}
                  aria-describedby={xdtsStatus?.tone === "error" ? xdtsStatusId : undefined}
                  rows={4}
                  value={xdtsText}
                  onFocus={() => handleFieldFocus("xdts-text", xdtsText)}
                  onBlur={() => handleFieldBlur("xdts-text")}
                  onChange={(e) => {
                    dirtyFieldsRef.current.add("xdts-text");
                    setXdtsText(e.target.value);
                    if (fieldErrors["xdts-text"]) setFieldError("xdts-text", null);
                  }}
                  onKeyDown={(e) =>
                    guardInputKeyDown(e, undefined, () => {
                      revertField("xdts-text");
                    })
                  }
                  placeholder="XDTS 形式のデータを貼り付けるか「XDTS へ書き出し」を押してください"
                  className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="cel-xdts-import-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleImportXdts}
                    className="inline-flex min-w-[120px] flex-1 items-center justify-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    <Upload className="h-3 w-3" />
                    <span>XDTS から取り込む</span>
                  </button>
                  <button
                    type="button"
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                  >
                    <span>ファイル選択</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xdts,.json,.txt"
                    data-testid="cel-xdts-file-input"
                    onChange={handleXdtsFileChange}
                    className="hidden"
                  />
                </div>
                {xdtsStatus && (
                  <p
                    id={xdtsStatusId}
                    role={xdtsStatus.tone === "error" ? "alert" : "status"}
                    data-testid="cel-xdts-status"
                    className={`m-0 min-w-0 break-words text-[10px] leading-snug ${
                      xdtsStatus.tone === "error"
                        ? "text-[var(--btn-danger-fg)]"
                        : "text-[var(--status-ok)]"
                    }`}
                  >
                    {xdtsStatus.message}
                  </p>
                )}
              </section>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
