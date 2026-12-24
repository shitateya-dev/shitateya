import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Palette,
  Pencil,
  Redo2,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { ColorTransferLutPanel } from "./ColorTransferLutPanel";
import {
  applyLutToRgbaBuffer,
  buildStudioLutTestPlate,
  computeLutPreviewSwatches,
  getStudioLutPack,
  type LutCategory,
  type ParsedLut,
  parseCubeLut,
  STUDIO_LUT_CATALOG,
  serializeCubeLut,
} from "./lutCubeEngine";
import {
  exportLutCollectionToJson,
  filterAndSortLuts,
  isBuiltinLutId,
  type LutCollectionDuplicateMode,
  type LutSortMode,
  lutPresetActions,
  mergeParentAndStoreCustomLuts,
  useLutPresetState,
} from "./lutPresetStore";
import {
  areLutSelectionsEqual,
  copyLutSelectionToClipboard,
  countLutSelectionDiff,
  readLutSelectionFromClipboard,
} from "./lutSelectionClipboardStore";

export type LutCategoryFilter = "all" | LutCategory;

export interface LutGradingState {
  readonly selectedLutId: string | null;
  /** Blend factor in [0, 1] */
  readonly intensity: number;
  /** When true, bypasses LUT output for instant Before/After comparison */
  readonly bypassed: boolean;
}

export interface LutImportOutcome {
  readonly ok: boolean;
  readonly nextState: LutGradingState;
  readonly nextCustomLuts: readonly ParsedLut[];
  readonly importedLut?: ParsedLut;
  readonly errorMessage: string | null;
}

export interface LutBrowserPanelProps {
  readonly selectedLutId: string | null;
  readonly intensity: number;
  readonly bypassed: boolean;
  readonly customLuts?: readonly ParsedLut[];
  readonly onChange: (next: LutGradingState) => void;
  readonly onImportLut?: (lut: ParsedLut) => void;
  readonly onClear?: () => void;
  readonly onExportLut?: (lut: ParsedLut, cubeText: string) => void;
  /** Optional live frame for canvas Before/After preview */
  readonly sourceImage?: {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
  } | null;
  readonly disabled?: boolean;
  readonly className?: string;
  /** Optional externally-managed import diagnostic banner (e.g. store-level validation error) */
  readonly importError?: string | null;
  readonly onDismissImportError?: () => void;
  /** Optional clip/layer identifier used to reset panel-local A/B slots on scope switch */
  readonly scopeKey?: string;
}

export const LUT_CATEGORY_FILTERS: readonly {
  readonly id: LutCategoryFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "すべて" },
  { id: "film", label: "フィルム" },
  { id: "cinema", label: "シネマ" },
  { id: "monochrome", label: "モノクロ" },
  { id: "portrait", label: "ポートレート" },
  { id: "commercial", label: "商用" },
  { id: "custom", label: "カスタム" },
];

const BUILTIN_LABELS = new Map<string, string>(
  STUDIO_LUT_CATALOG.map((meta) => [meta.id, meta.label]),
);

export function clampLutIntensity(intensity: number): number {
  if (!Number.isFinite(intensity)) return 1;
  return Math.max(0, Math.min(1, Math.round(intensity * 100) / 100));
}

export interface LutPreviewSourceImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/**
 * 破損・空・非整数寸法・バイト長不足のプレビュー元画像を検出し、
 * 安全にデフォルトプレートへフォールバックできるよう判定する。
 */
export function isValidLutPreviewSourceImage(
  source: LutPreviewSourceImage | null | undefined,
): source is LutPreviewSourceImage {
  if (!source) return false;
  if (!Number.isInteger(source.width) || !Number.isInteger(source.height)) return false;
  if (source.width <= 0 || source.height <= 0) return false;
  const expectedBytes = source.width * source.height * 4;
  if (!Number.isSafeInteger(expectedBytes)) return false;
  if (!source.data || typeof source.data.length !== "number") return false;
  return source.data.length >= expectedBytes;
}

/**
 * `.cube` ファイルダウンロード時の安全なファイル名幹を生成する。
 */
export function sanitizeLutDownloadFilename(rawId: string, extension = "cube"): string {
  const withoutControls = Array.from(rawId.trim(), (ch) => (ch.charCodeAt(0) < 32 ? "_" : ch)).join(
    "",
  );
  const cleaned = withoutControls
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 80);
  const extSuffix = `.${extension.toLowerCase()}`;
  const stem =
    (cleaned.toLowerCase().endsWith(extSuffix) ? cleaned.slice(0, -extSuffix.length) : cleaned) ||
    "lut";
  return `${stem}.${extension}`;
}

/**
 * `file.text()` を優先しつつ非対応環境では `FileReader` へフォールバックし、
 * 同期例外・onerror・onabort・reject を一貫して失敗結果として返す。
 */
export async function readLutTextFileSafely(
  file: Pick<File, "text"> & Partial<Blob>,
  options?: { readonly signal?: AbortSignal },
): Promise<
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly message: string; readonly aborted?: boolean }
> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return { ok: false, message: "ファイルの読み取りが中断されました。", aborted: true };
  }
  try {
    if (typeof file.text === "function") {
      const text = await file.text();
      if (signal?.aborted) {
        return { ok: false, message: "ファイルの読み取りが中断されました。", aborted: true };
      }
      return { ok: true, text };
    }
    if (typeof FileReader !== "undefined" && typeof file === "object" && file !== null) {
      return await new Promise((resolve) => {
        let settled = false;
        let reader: FileReader | null = null;
        const finish = (
          res:
            | { readonly ok: true; readonly text: string }
            | { readonly ok: false; readonly message: string; readonly aborted?: boolean },
        ) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(res);
        };
        const onAbort = () => {
          if (reader) {
            try {
              reader.abort();
            } catch {
              // Ignore synchronous abort failures on mock/restricted FileReader implementations
            }
          }
          finish({ ok: false, message: "ファイルの読み取りが中断されました。", aborted: true });
        };
        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) {
            onAbort();
            return;
          }
        }
        try {
          reader = new FileReader();
          reader.onload = () => {
            if (signal?.aborted) return;
            finish({
              ok: true,
              text: typeof reader?.result === "string" ? reader.result : "",
            });
          };
          reader.onerror = () => {
            if (signal?.aborted) return;
            finish({ ok: false, message: "ファイルの読み取り中にエラーが発生しました。" });
          };
          reader.onabort = () => {
            finish({ ok: false, message: "ファイルの読み取りが中断されました。", aborted: true });
          };
          reader.readAsText(file as Blob);
        } catch {
          finish({ ok: false, message: "ファイルの読み取りを開始できませんでした。" });
        }
      });
    }
    return { ok: false, message: "この環境ではファイル内容を読み取れません。" };
  } catch {
    if (signal?.aborted) {
      return { ok: false, message: "ファイルの読み取りが中断されました。", aborted: true };
    }
    return {
      ok: false,
      message: "ファイルの読み取り中にエラーが発生しました。アクセス権限と形式を確認してください。",
    };
  }
}

export function createDefaultLutGradingState(): LutGradingState {
  return {
    selectedLutId: null,
    intensity: 1,
    bypassed: false,
  };
}

/**
 * Pure state transition for importing a `.cube` file text into the LUT browser.
 * On malformed input, returns a clear Japanese diagnostic while preserving
 * `currentState` and `existingCustomLuts` untouched.
 */
export function applyImportedCubeText(
  rawText: string,
  fileName: string,
  currentState: LutGradingState,
  existingCustomLuts: readonly ParsedLut[],
): LutImportOutcome {
  const parsed = parseCubeLut(rawText, {
    fileName,
    source: "custom",
    category: "custom",
    description: `読み込み済み .cube (${fileName})`,
  });

  if (!parsed.ok) {
    return {
      ok: false,
      nextState: { ...currentState },
      nextCustomLuts: existingCustomLuts,
      errorMessage: parsed.message,
    };
  }

  // Ensure imported ID stays unique if multiple files share a title
  let uniqueId = parsed.lut.id;
  let suffix = 2;
  const takenIds = new Set(existingCustomLuts.map((item) => item.id));
  while (takenIds.has(uniqueId)) {
    uniqueId = `${parsed.lut.id}-${suffix}`;
    suffix += 1;
  }

  const importedLut: ParsedLut =
    uniqueId === parsed.lut.id ? parsed.lut : { ...parsed.lut, id: uniqueId };

  return {
    ok: true,
    nextState: {
      selectedLutId: importedLut.id,
      intensity: clampLutIntensity(currentState.intensity),
      bypassed: false,
    },
    nextCustomLuts: [importedLut, ...existingCustomLuts],
    importedLut,
    errorMessage: null,
  };
}

export function filterLutCatalog(
  allLuts: readonly ParsedLut[],
  filter: LutCategoryFilter,
): readonly ParsedLut[] {
  if (filter === "all") return allLuts;
  return allLuts.filter((lut) => lut.category === filter);
}

function formatLutDimensionBadge(lut: ParsedLut): string {
  return lut.kind === "3d" ? `${lut.size}³ 3D` : `${lut.size} 1D`;
}

function getLutDisplayLabel(lut: ParsedLut): string {
  return BUILTIN_LABELS.get(lut.id) ?? lut.title;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const DISABLED_INPUT_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

/**
 * フォーカス中かつ非 disabled 時のみ LIFO の Escape 先取りを登録し、
 * blur・disabled 化・アンマウントで即座に解放する。
 */
function useFocusOnlyEscape(active: boolean, disabled: boolean, onEscape: () => void) {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active || disabled) return;
    return registerModalEscapeHandler(() => {
      onEscapeRef.current();
    });
  }, [active, disabled]);
}

export function LutBrowserPanel({
  selectedLutId,
  intensity,
  bypassed,
  customLuts = [],
  onChange,
  onImportLut,
  onClear,
  onExportLut,
  sourceImage = null,
  disabled = false,
  className = "",
  importError: externalImportError = null,
  onDismissImportError,
  scopeKey,
}: LutBrowserPanelProps) {
  const presetState = useLutPresetState();
  const [categoryFilter, setCategoryFilter] = useState<LutCategoryFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<LutSortMode>("default");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [collectionTab, setCollectionTab] = useState<"export" | "import">("export");
  const [duplicateMode, setDuplicateMode] = useState<LutCollectionDuplicateMode>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [copiedCollection, setCopiedCollection] = useState(false);
  const [localImportError, setLocalImportError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [focusedInput, setFocusedInput] = useState<"rename" | "note" | "search" | null>(null);
  const [hasClipboard, setHasClipboard] = useState(() => readLutSelectionFromClipboard() !== null);
  const [slotA, setSlotA] = useState<LutGradingState | null>(null);
  const [slotB, setSlotB] = useState<LutGradingState | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("B");
  const importError = localImportError ?? externalImportError ?? null;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const collectionFileInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mountedRef = useRef(true);
  const fileTokenRef = useRef(0);
  const copyTokenRef = useRef(0);
  const fileAbortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const revokeTimersRef = useRef<Map<number, string>>(new Map());
  const fileLockRef = useRef(false);
  const copyLockRef = useRef(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const skipRenameBlurRef = useRef(false);
  const skipNoteBlurRef = useRef(false);
  const lastEmittedSelectionRef = useRef<LutGradingState>({
    selectedLutId,
    intensity: clampLutIntensity(intensity),
    bypassed,
  });
  const prevScopeKeyRef = useRef<string | undefined>(scopeKey);
  const renderPrevScopeKeyRef = useRef<string | undefined>(scopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== scopeKey) {
    renderPrevScopeKeyRef.current = scopeKey;
    scopeEpochRef.current += 1;
  }
  const scopeKeyRef = useRef<string | undefined>(scopeKey);
  scopeKeyRef.current = scopeKey;
  const prevActiveLutIdRef = useRef<string | null>(null);

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileTokenRef.current += 1;
      copyTokenRef.current += 1;
      fileAbortRef.current?.abort();
      fileAbortRef.current = null;
      fileLockRef.current = false;
      copyLockRef.current = false;
      clearCopiedTimer();
      if (typeof window !== "undefined") {
        for (const [id, url] of revokeTimersRef.current) {
          window.clearTimeout(id);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures on detached URLs
          }
        }
        revokeTimersRef.current.clear();
      }
    };
  }, [clearCopiedTimer]);

  useEffect(() => {
    lutPresetActions.ensureInitialized();
  }, []);

  // Refresh clipboard availability whenever window regains focus
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncClipboard = () => {
      if (mountedRef.current) {
        setHasClipboard(readLutSelectionFromClipboard() !== null);
      }
    };
    window.addEventListener("focus", syncClipboard);
    return () => window.removeEventListener("focus", syncClipboard);
  }, []);

  const normalizedIntensity = clampLutIntensity(intensity);
  const studioPack = useMemo(() => getStudioLutPack(), []);
  const mergedCustomLuts = useMemo(
    () => mergeParentAndStoreCustomLuts(customLuts, presetState),
    [customLuts, presetState],
  );
  const allLuts = useMemo(
    () => [...mergedCustomLuts, ...studioPack],
    [mergedCustomLuts, studioPack],
  );
  const validLutIdSet = useMemo(() => new Set(allLuts.map((lut) => lut.id)), [allLuts]);
  const favoriteIdSet = useMemo(
    () => new Set(presetState.favoriteIds.filter((id) => validLutIdSet.has(id))),
    [presetState.favoriteIds, validLutIdSet],
  );
  const visibleLuts = useMemo(
    () =>
      filterAndSortLuts(allLuts, {
        category: categoryFilter,
        searchQuery,
        sortBy,
        onlyFavorites,
        favoriteIdSet,
        recentUsedAt: presetState.recentUsedAt,
        usageNotes: presetState.usageNotes,
      }),
    [
      allLuts,
      categoryFilter,
      searchQuery,
      sortBy,
      onlyFavorites,
      favoriteIdSet,
      presetState.recentUsedAt,
      presetState.usageNotes,
    ],
  );
  const activeLut = useMemo(() => {
    if (!selectedLutId) return null;
    return allLuts.find((lut) => lut.id === selectedLutId) ?? null;
  }, [selectedLutId, allLuts]);

  const activeLutId = activeLut?.id ?? null;

  // Reset rename/note drafts only when switching active LUT id or scopeKey (do NOT clobber while typing on unrelated store updates)
  useEffect(() => {
    if (prevActiveLutIdRef.current === activeLutId) return;
    prevActiveLutIdRef.current = activeLutId;
    setNoteDraft(activeLutId ? (presetState.usageNotes[activeLutId] ?? "") : "");
    setRenameDraft(activeLut ? activeLut.title : "");
    setRenaming(false);
    setFocusedInput((cur) => (cur === "rename" || cur === "note" ? null : cur));
    skipRenameBlurRef.current = false;
    skipNoteBlurRef.current = false;
  }, [activeLutId, activeLut, presetState.usageNotes]);

  // Auto-close rename, cancel pending reads & release focus guards if panel becomes disabled
  useEffect(() => {
    if (!disabled) return;
    fileTokenRef.current += 1;
    fileAbortRef.current?.abort();
    fileAbortRef.current = null;
    fileLockRef.current = false;
    setFileBusy(false);
    setRenaming(false);
    setFocusedInput(null);
    skipRenameBlurRef.current = false;
    skipNoteBlurRef.current = false;
  }, [disabled]);

  const collectionJsonPreview = useMemo(
    () =>
      exportLutCollectionToJson({
        customLuts: mergedCustomLuts,
        favoriteIds: Array.from(favoriteIdSet),
        usageNotes: presetState.usageNotes,
      }),
    [mergedCustomLuts, favoriteIdSet, presetState.usageNotes],
  );

  const defaultPlate = useMemo(() => buildStudioLutTestPlate(192, 76), []);
  const activePlate = isValidLutPreviewSourceImage(sourceImage) ? sourceImage : defaultPlate;

  const effectiveIntensity = activeLut && !bypassed ? normalizedIntensity : 0;

  // Render real-time Before (left) / After (right) split preview onto HTML5 canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    try {
      const { width, height, data } = activePlate;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      const graded =
        activeLut && effectiveIntensity > 0
          ? applyLutToRgbaBuffer(data, activeLut, effectiveIntensity)
          : data;

      const splitX = Math.floor(width * 0.5);
      const frame = ctx.createImageData(width, height);
      const dst = frame.data;

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const idx = (y * width + x) * 4;
          const src = x < splitX ? data : graded;
          dst[idx] = src[idx];
          dst[idx + 1] = src[idx + 1];
          dst[idx + 2] = src[idx + 2];
          dst[idx + 3] = src[idx + 3];
        }
      }

      ctx.putImageData(frame, 0, 0);
    } catch {
      // Ignore malformed frame / restricted canvas context errors safely
    }
  }, [activePlate, activeLut, effectiveIntensity]);

  const emitChange = (patch: Partial<LutGradingState>) => {
    if (disabled) return;
    const nextState: LutGradingState = {
      selectedLutId,
      intensity: normalizedIntensity,
      bypassed,
      ...patch,
    };
    lastEmittedSelectionRef.current = nextState;
    onChange(nextState);
  };

  const currentSelection = useMemo<LutGradingState>(
    () => ({
      selectedLutId,
      intensity: normalizedIntensity,
      bypassed,
    }),
    [selectedLutId, normalizedIntensity, bypassed],
  );

  // Reset A/B slots and panel-local drafts/notices on external scope switch or non-echo parent selection change
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    const externalChanged = !areLutSelectionsEqual(
      currentSelection,
      lastEmittedSelectionRef.current,
    );
    if (scopeChanged) {
      fileTokenRef.current += 1;
      copyTokenRef.current += 1;
      fileAbortRef.current?.abort();
      fileAbortRef.current = null;
      clearCopiedTimer();
      setCategoryFilter("all");
      setSearchQuery("");
      setSortBy("default");
      setOnlyFavorites(false);
      setCopiedCollection(false);
      setLocalImportError(null);
      setExportNotice(null);
      setRenaming(false);
      setRenameDraft(activeLut ? activeLut.title : "");
      setNoteDraft(activeLut ? (presetState.usageNotes[activeLut.id] ?? "") : "");
      setImportJsonText("");
      setCollectionOpen(false);
      setCollectionTab("export");
      setDuplicateMode("skip");
      setFocusedInput(null);
      setFileBusy(false);
      setCopyBusy(false);
      fileLockRef.current = false;
      copyLockRef.current = false;
      skipRenameBlurRef.current = false;
      skipNoteBlurRef.current = false;
      prevActiveLutIdRef.current = activeLut?.id ?? null;
    }
    if (scopeChanged || externalChanged) {
      prevScopeKeyRef.current = scopeKey;
      lastEmittedSelectionRef.current = currentSelection;
      setSlotA(null);
      setSlotB(null);
      setActiveSlot("B");
    }
  }, [scopeKey, currentSelection, activeLut, presetState.usageNotes, clearCopiedTimer]);

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    return activeSlot === "A"
      ? slotB
        ? countLutSelectionDiff(slotA, slotB)
        : 0
      : countLutSelectionDiff(slotA, currentSelection);
  }, [slotA, slotB, activeSlot, currentSelection]);

  const applyValidatedSelection = (target: LutGradingState, actionLabel: string): boolean => {
    if (target.selectedLutId !== null && !validLutIdSet.has(target.selectedLutId)) {
      setLocalImportError(
        `${actionLabel}先のカスタム LUT が一覧に見つかりません。先に .cube を読み込んでください。`,
      );
      return false;
    }
    setLocalImportError(null);
    onDismissImportError?.();
    if (target.selectedLutId === null) {
      onClear?.();
    } else {
      lutPresetActions.recordUsed(target.selectedLutId);
    }
    lastEmittedSelectionRef.current = {
      selectedLutId: target.selectedLutId,
      intensity: clampLutIntensity(target.intensity),
      bypassed: Boolean(target.bypassed),
    };
    onChange(lastEmittedSelectionRef.current);
    return true;
  };

  const handleCopySelection = () => {
    if (disabled) return;
    copyLutSelectionToClipboard(currentSelection);
    setHasClipboard(true);
    setLocalImportError(null);
    setExportNotice("選択中の LUT 設定（強度・バイパス含む）をコピーしました");
  };

  const handlePasteSelection = () => {
    if (disabled) return;
    const copied = readLutSelectionFromClipboard();
    if (!copied) {
      setHasClipboard(false);
      setLocalImportError("貼り付けできる LUT コピー設定がありません。");
      return;
    }
    if (applyValidatedSelection(copied, "貼り付け")) {
      setExportNotice("コピー済みの LUT 設定を貼り付けました");
    }
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA(currentSelection);
    setSlotB(null);
    setActiveSlot("B");
    setLocalImportError(null);
    setExportNotice("現在の LUT 設定を案Aに記録しました");
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    if (activeSlot === "B") {
      const snapshotB = currentSelection;
      if (applyValidatedSelection(slotA, "案A切替")) {
        setSlotB(snapshotB);
        setActiveSlot("A");
      }
    } else {
      const targetB = slotB ?? currentSelection;
      if (applyValidatedSelection(targetB, "案B切替")) {
        setActiveSlot("B");
      }
    }
  };

  const handleClearAb = () => {
    if (disabled) return;
    setSlotA(null);
    setSlotB(null);
    setActiveSlot("B");
    setExportNotice("比較用の案A控えを解除しました");
  };

  const handleSelectLut = (lutId: string | null) => {
    if (disabled) return;
    setLocalImportError(null);
    onDismissImportError?.();
    setExportNotice(null);
    if (lutId === null) {
      onClear?.();
      emitChange({ selectedLutId: null, bypassed: false });
      return;
    }
    lutPresetActions.recordUsed(lutId);
    emitChange({ selectedLutId: lutId, bypassed: false });
  };

  const handleReset = () => {
    if (disabled) return;
    setLocalImportError(null);
    onDismissImportError?.();
    setExportNotice(null);
    onClear?.();
    const defaults = createDefaultLutGradingState();
    lastEmittedSelectionRef.current = defaults;
    onChange(defaults);
  };

  const handleToggleBypass = () => {
    if (disabled || !activeLut) return;
    emitChange({ bypassed: !bypassed });
  };

  const handleIntensityPercentChange = (percent: number) => {
    if (disabled) return;
    emitChange({ intensity: clampLutIntensity(percent / 100) });
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || disabled || fileBusy || fileLockRef.current) return;

    fileAbortRef.current?.abort();
    const controller = new AbortController();
    fileAbortRef.current = controller;
    fileLockRef.current = true;
    const token = ++fileTokenRef.current;
    const startScope = scopeKeyRef.current;
    const startEpoch = scopeEpochRef.current;
    setFileBusy(true);
    try {
      const read = await readLutTextFileSafely(file, { signal: controller.signal });
      if (
        !mountedRef.current ||
        disabledRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch ||
        scopeKeyRef.current !== startScope
      ) {
        return;
      }
      if (!read.ok) {
        if (!read.aborted) {
          setExportNotice(null);
          setLocalImportError(read.message);
        }
        return;
      }
      const outcome = applyImportedCubeText(
        read.text,
        file.name,
        {
          selectedLutId,
          intensity: normalizedIntensity,
          bypassed,
        },
        customLuts,
      );

      if (!outcome.ok || !outcome.importedLut) {
        setLocalImportError(outcome.errorMessage ?? ".cube ファイルの読み込みに失敗しました。");
        return;
      }

      setLocalImportError(null);
      onDismissImportError?.();
      setExportNotice(null);
      lutPresetActions.registerImportedCustomLut(outcome.importedLut);
      lutPresetActions.recordUsed(outcome.importedLut.id);
      onImportLut?.(outcome.importedLut);
      lastEmittedSelectionRef.current = outcome.nextState;
      onChange(outcome.nextState);
    } catch {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch ||
        scopeKeyRef.current !== startScope
      ) {
        return;
      }
      setLocalImportError(
        ".cube ファイルの読み取り中にエラーが発生しました。ファイルのアクセス権限と形式を確認してください。",
      );
    } finally {
      if (fileAbortRef.current === controller) {
        fileAbortRef.current = null;
      }
      if (fileTokenRef.current === token) {
        fileLockRef.current = false;
      }
      if (mountedRef.current && fileTokenRef.current === token) {
        setFileBusy(false);
      }
    }
  };

  const triggerDeferredDownload = (
    content: string,
    filename: string,
    mimeType: string,
  ): boolean => {
    if (
      typeof window === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      return false;
    }
    try {
      const blob = new Blob([content], { type: mimeType });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      const timerId = window.setTimeout(() => {
        revokeTimersRef.current.delete(timerId);
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke failures on detached URLs
        }
      }, 1000);
      revokeTimersRef.current.set(timerId, objectUrl);
      return true;
    } catch {
      return false;
    }
  };

  const handleExportActiveLut = () => {
    if (disabled || !activeLut) return;
    try {
      const cubeText = serializeCubeLut(activeLut);
      onExportLut?.(activeLut, cubeText);
      const ok = triggerDeferredDownload(
        cubeText,
        sanitizeLutDownloadFilename(activeLut.id, "cube"),
        "text/plain;charset=utf-8",
      );
      if (!ok) {
        setExportNotice(null);
        setLocalImportError(
          "ファイルの書き出しを開始できませんでした。ブラウザ環境を確認してください。",
        );
        return;
      }
      setLocalImportError(null);
      setExportNotice(`${activeLut.title}.cube を書き出しました`);
    } catch {
      setExportNotice(null);
      setLocalImportError("LUT の書き出し中にエラーが発生しました。");
    }
  };

  const handleSaveNote = () => {
    if (!activeLut || disabled) return;
    lutPresetActions.setUsageNote(activeLut.id, noteDraft);
    setExportNotice("用途メモを保存しました");
    setLocalImportError(null);
  };

  const handleCancelRename = useCallback(() => {
    skipRenameBlurRef.current = true;
    setRenameDraft(activeLut ? activeLut.title : "");
    setRenaming(false);
    renameInputRef.current?.blur();
  }, [activeLut]);

  const handleCancelNote = useCallback(() => {
    skipNoteBlurRef.current = true;
    setNoteDraft(activeLut ? (presetState.usageNotes[activeLut.id] ?? "") : "");
    noteInputRef.current?.blur();
  }, [activeLut, presetState.usageNotes]);

  const handleClearSearch = useCallback(() => {
    setSearchQuery("");
    searchInputRef.current?.blur();
  }, []);

  useFocusOnlyEscape(
    focusedInput === "rename" &&
      renaming &&
      Boolean(activeLut) &&
      !isBuiltinLutId(activeLut?.id ?? ""),
    disabled,
    handleCancelRename,
  );
  useFocusOnlyEscape(focusedInput === "note" && Boolean(activeLut), disabled, handleCancelNote);
  useFocusOnlyEscape(focusedInput === "search", disabled, handleClearSearch);

  const handleCommitRename = () => {
    if (!activeLut || disabled) return;
    const outcome = lutPresetActions.renameCustomLut(activeLut.id, renameDraft, mergedCustomLuts);
    if (!outcome.ok) {
      setExportNotice(null);
      setLocalImportError(outcome.message);
      return;
    }
    setLocalImportError(null);
    setExportNotice(outcome.message);
    setRenaming(false);
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled || isImeComposingStudioKey(event) || event.repeat) return;
    const inputEl = event.currentTarget;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      skipRenameBlurRef.current = true;
      handleCommitRename();
      inputEl.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      skipRenameBlurRef.current = true;
      setRenameDraft(activeLut ? activeLut.title : "");
      setRenaming(false);
      inputEl.blur();
    }
  };

  const handleNoteKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled || isImeComposingStudioKey(event) || event.repeat) return;
    const inputEl = event.currentTarget;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      skipNoteBlurRef.current = true;
      handleSaveNote();
      inputEl.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      skipNoteBlurRef.current = true;
      setNoteDraft(activeLut ? (presetState.usageNotes[activeLut.id] ?? "") : "");
      inputEl.blur();
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled || isImeComposingStudioKey(event) || event.repeat) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setSearchQuery("");
      event.currentTarget.blur();
    }
  };

  const handleDuplicateActive = () => {
    if (!activeLut || disabled) return;
    const outcome = lutPresetActions.duplicateCustomLut(activeLut, mergedCustomLuts);
    if (!outcome.ok || !outcome.lut) {
      setExportNotice(null);
      setLocalImportError(outcome.message);
      return;
    }
    setLocalImportError(null);
    setExportNotice(outcome.message);
    onImportLut?.(outcome.lut);
    emitChange({ selectedLutId: outcome.lut.id, bypassed: false });
  };

  const handleDeleteActive = () => {
    if (!activeLut || disabled) return;
    const outcome = lutPresetActions.deleteCustomLut(activeLut.id, mergedCustomLuts);
    if (!outcome.ok) {
      setExportNotice(null);
      setLocalImportError(outcome.message);
      return;
    }
    setLocalImportError(null);
    setExportNotice(outcome.message);
    onClear?.();
    emitChange({ selectedLutId: null, bypassed: false });
  };

  const handleCopyCollection = async () => {
    if (disabled || copyBusy || copyLockRef.current) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setExportNotice(null);
      setLocalImportError("クリップボード機能が利用できません。");
      return;
    }
    copyLockRef.current = true;
    const token = ++copyTokenRef.current;
    const startScope = scopeKeyRef.current;
    const startEpoch = scopeEpochRef.current;
    setCopyBusy(true);
    try {
      await navigator.clipboard.writeText(collectionJsonPreview);
      if (
        !mountedRef.current ||
        disabledRef.current ||
        copyTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch ||
        scopeKeyRef.current !== startScope
      ) {
        return;
      }
      setCopiedCollection(true);
      setLocalImportError(null);
      setExportNotice("LUT コレクション JSON をコピーしました");
      clearCopiedTimer();
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        if (
          mountedRef.current &&
          copyTokenRef.current === token &&
          scopeEpochRef.current === startEpoch
        ) {
          setCopiedCollection(false);
        }
      }, 1800);
    } catch {
      if (
        !mountedRef.current ||
        copyTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch ||
        scopeKeyRef.current !== startScope
      ) {
        return;
      }
      setExportNotice(null);
      setLocalImportError("クリップボードへのコピーに失敗しました。");
    } finally {
      if (copyTokenRef.current === token) {
        copyLockRef.current = false;
      }
      if (mountedRef.current && copyTokenRef.current === token) {
        setCopyBusy(false);
      }
    }
  };

  const handleDownloadCollection = () => {
    if (disabled) return;
    const ok = triggerDeferredDownload(
      collectionJsonPreview,
      "shitateya-lut-collection.json",
      "application/json;charset=utf-8",
    );
    if (!ok) {
      setExportNotice(null);
      setLocalImportError("JSON ファイルの保存を開始できませんでした。");
      return;
    }
    setLocalImportError(null);
    setExportNotice("LUT コレクション JSON を書き出しました");
  };

  const handleCollectionFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || disabled || fileBusy || fileLockRef.current) return;

    fileAbortRef.current?.abort();
    const controller = new AbortController();
    fileAbortRef.current = controller;
    fileLockRef.current = true;
    const token = ++fileTokenRef.current;
    const startScope = scopeKeyRef.current;
    const startEpoch = scopeEpochRef.current;
    setFileBusy(true);
    try {
      const read = await readLutTextFileSafely(file, { signal: controller.signal });
      if (
        !mountedRef.current ||
        disabledRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch ||
        scopeKeyRef.current !== startScope
      ) {
        return;
      }
      if (!read.ok) {
        if (!read.aborted) {
          setExportNotice(null);
          setLocalImportError(read.message);
        }
        return;
      }
      setImportJsonText(read.text);
      setLocalImportError(null);
      setExportNotice(`「${file.name}」を読み込みました`);
    } catch {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch ||
        scopeKeyRef.current !== startScope
      ) {
        return;
      }
      setExportNotice(null);
      setLocalImportError("JSON ファイルの読み取りに失敗しました。");
    } finally {
      if (fileAbortRef.current === controller) {
        fileAbortRef.current = null;
      }
      if (fileTokenRef.current === token) {
        fileLockRef.current = false;
      }
      if (mountedRef.current && fileTokenRef.current === token) {
        setFileBusy(false);
      }
    }
  };

  const handleImportCollection = () => {
    if (disabled) return;
    const outcome = lutPresetActions.importCollectionPack(
      importJsonText,
      duplicateMode,
      mergedCustomLuts,
    );
    if (!outcome.ok) {
      setExportNotice(null);
      setLocalImportError(outcome.message);
      return;
    }
    setLocalImportError(null);
    setExportNotice(outcome.message);
  };

  const intensityPercent = Math.round(normalizedIntensity * 100);

  return (
    <section
      data-testid="lut-browser-panel"
      aria-label="3D LUT カラーグレーディングパネル"
      className={`flex flex-col gap-2.5 rounded-[4px] border p-2.5 text-[var(--text-primary)] ${
        disabled
          ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
          : "border-[var(--border-default)] bg-[var(--bg-panel)]"
      } ${className}`}
    >
      {/* Studio Panel Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.75} />
          <h3 className="m-0 truncate text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            カラー LUT
          </h3>
          <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
            3D .cube
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled || !activeLut}
            data-testid="lut-bypass-toggle"
            aria-pressed={Boolean(activeLut && !bypassed)}
            onClick={handleToggleBypass}
            title={
              !activeLut
                ? "LUT を選択すると前後比較できます"
                : bypassed
                  ? "元画像を表示中（クリックで LUT を再適用）"
                  : "LUT 適用中（クリックで元画像と比較）"
            }
            className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              activeLut && !bypassed
                ? "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            {bypassed || !activeLut ? (
              <EyeOff className="h-2.5 w-2.5" strokeWidth={1.9} />
            ) : (
              <Eye className="h-2.5 w-2.5" strokeWidth={1.9} />
            )}
            {activeLut && !bypassed ? "適用中" : "バイパス"}
          </button>

          <button
            type="button"
            disabled={disabled || (!activeLut && normalizedIntensity === 1 && !bypassed)}
            data-testid="lut-reset-button"
            onClick={handleReset}
            title="LUT 選択と適用強度をリセット"
            aria-label="LUT をリセット"
            className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Quick Cross-Clip Copy/Paste & 2-Slot A/B Compare */}
      <div
        data-testid="lut-quick-ops-bar"
        className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="lut-selection-copy-btn"
            onClick={handleCopySelection}
            title="選択中の LUT・適用強度・バイパス状態をコピー"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="lut-selection-paste-btn"
            onClick={handlePasteSelection}
            title="コピー済みの LUT 設定を貼り付け"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            貼付
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="lut-ab-capture-a-btn"
            onClick={handleCaptureSlotA}
            title="現在の LUT 設定を案Aとして記録"
            className={`flex items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            案A控え
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="lut-ab-toggle-btn"
            aria-pressed={slotA !== null && activeSlot === "A"}
            onClick={handleToggleAb}
            title="案Aと案Bの LUT 設定を切り替え比較"
            className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1 py-0.5 text-[10px] font-medium transition-colors ${
              slotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
            {slotA ? (activeSlot === "A" ? "案A中" : "案B中") : "A/B"}
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1.5">
            <span
              data-testid="lut-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="lut-ab-clear-btn"
              onClick={handleClearAb}
              className={`rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}
      </div>

      {/* Live Before / After Split Preview Monitor */}
      <div
        data-testid="lut-preview-stage"
        className="relative overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
      >
        <canvas
          ref={previewCanvasRef}
          width={activePlate.width}
          height={activePlate.height}
          data-testid="lut-preview-canvas"
          aria-label="LUT 適用前後の比較プレビュー"
          className="block h-[76px] w-full object-cover"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/2 w-[1px] bg-[var(--canvas-hud-fg)]"
        />
        <span
          data-testid="lut-preview-before-badge"
          className="pointer-events-none absolute top-1 left-1.5 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
        >
          元画像
        </span>
        <span
          data-testid="lut-preview-after-badge"
          className="pointer-events-none absolute top-1 right-1.5 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)]"
        >
          {activeLut ? (bypassed ? "バイパス中" : `適用後 ${intensityPercent}%`) : "未適用"}
        </span>
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
          <span
            data-testid="lut-active-name"
            className="truncate font-medium text-[var(--text-primary)]"
          >
            {activeLut ? getLutDisplayLabel(activeLut) : "なし（無補正）"}
          </span>
          <span className="shrink-0 font-timecode text-[10px] text-[var(--text-secondary)]">
            {activeLut ? formatLutDimensionBadge(activeLut) : "—"}
          </span>
        </div>
      </div>

      {/* Intensity Control & .cube Import / Export Actions */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div data-testid="lut-intensity-control">
          <PrecisionSlider
            label="適用強度"
            value={intensityPercent}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            unit="%"
            precision={0}
            disabled={disabled || !activeLut}
            onChange={handleIntensityPercentChange}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            disabled={disabled || fileBusy}
            accept=".cube,.CUBE,text/plain"
            data-testid="lut-file-input"
            aria-label=".cube LUT ファイルを選択"
            onChange={handleFileChange}
            className="sr-only"
          />
          <button
            type="button"
            disabled={disabled || fileBusy}
            data-testid="lut-import-button"
            onClick={() => {
              if (disabled || fileBusy) return;
              fileInputRef.current?.click();
            }}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Upload className="h-3 w-3 text-[var(--accent-focus)]" strokeWidth={1.75} />
            {fileBusy ? "読込中..." : ".cube 読み込み"}
          </button>

          <button
            type="button"
            disabled={disabled || !activeLut}
            data-testid="lut-export-button"
            onClick={handleExportActiveLut}
            title="現在選択中の LUT を標準 .cube 形式で書き出す"
            className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <Download className="h-3 w-3" strokeWidth={1.75} />
            書き出し
          </button>
        </div>
      </div>

      {/* Diagnostic Error Banner (preserves active LUT state on malformed .cube) */}
      {importError && (
        <div
          role="alert"
          data-testid="lut-import-error"
          className="flex items-start justify-between gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--btn-danger-fg)]"
              strokeWidth={1.75}
            />
            <p className="m-0 leading-snug">{importError}</p>
          </div>
          <button
            type="button"
            aria-label="エラー表示を閉じる"
            onClick={() => {
              setLocalImportError(null);
              onDismissImportError?.();
            }}
            className="shrink-0 rounded-[2px] p-0.5 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {exportNotice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="lut-export-notice"
          className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--status-ok)]"
        >
          <span>{exportNotice}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setExportNotice(null)}
            className="rounded-[2px] p-0.5 text-[var(--status-ok)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-2.5 w-2.5" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {/* Active LUT Usage Note & Custom LUT Organize Controls */}
      {activeLut && (
        <div
          data-testid="lut-active-meta-panel"
          className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              用途メモ・整理
            </span>
            {isBuiltinLutId(activeLut.id) ? (
              <div className="flex items-center gap-1">
                <span
                  data-testid="lut-builtin-protected-badge"
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                >
                  標準保護
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="lut-duplicate-btn"
                  onClick={handleDuplicateActive}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>複製</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="lut-rename-toggle-btn"
                  onClick={() => {
                    if (disabled) return;
                    setRenameDraft(activeLut.title);
                    setRenaming((v) => !v);
                  }}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Pencil className="h-2.5 w-2.5" />
                  <span>改名</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="lut-duplicate-btn"
                  onClick={handleDuplicateActive}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>複製</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="lut-delete-btn"
                  onClick={handleDeleteActive}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>削除</span>
                </button>
              </div>
            )}
          </div>

          {renaming && !isBuiltinLutId(activeLut.id) && (
            <div className="flex items-center gap-1">
              <input
                ref={renameInputRef}
                type="text"
                disabled={disabled}
                data-testid="lut-rename-input"
                aria-label="新しいルック名"
                value={renameDraft}
                onFocus={() => setFocusedInput("rename")}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={handleRenameKeyDown}
                onBlur={(_e: FocusEvent<HTMLInputElement>) => {
                  setFocusedInput((cur) => (cur === "rename" ? null : cur));
                  if (skipRenameBlurRef.current) {
                    skipRenameBlurRef.current = false;
                  }
                }}
                className={`h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLASS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="lut-rename-save-btn"
                onClick={handleCommitRename}
                className={`h-[24px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                変更
              </button>
            </div>
          )}

          <div className="flex items-center gap-1">
            <input
              ref={noteInputRef}
              type="text"
              disabled={disabled}
              data-testid="lut-note-input"
              aria-label="用途メモ"
              placeholder="撮影素材・案件名などの用途メモ"
              value={noteDraft}
              onFocus={() => setFocusedInput("note")}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={handleNoteKeyDown}
              onBlur={(_e: FocusEvent<HTMLInputElement>) => {
                setFocusedInput((cur) => (cur === "note" ? null : cur));
                if (skipNoteBlurRef.current) {
                  skipNoteBlurRef.current = false;
                }
              }}
              className={`h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLASS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="lut-note-save-btn"
              onClick={handleSaveNote}
              className={`h-[24px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              保存
            </button>
          </div>
        </div>
      )}

      {/* Search, Sort, Favorites Filter & Collection Share Bar */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <div className="relative min-w-[120px] flex-1">
            <Search
              className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
              strokeWidth={1.75}
            />
            <input
              ref={searchInputRef}
              type="search"
              disabled={disabled}
              data-testid="lut-search-input"
              aria-label="ルック名や用途メモを検索"
              placeholder="名称・用途メモ検索"
              value={searchQuery}
              onFocus={() => setFocusedInput("search")}
              onBlur={() => setFocusedInput((cur) => (cur === "search" ? null : cur))}
              onKeyDown={handleSearchKeyDown}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLASS}`}
            />
          </div>
          <select
            aria-label="ルック並び替え"
            disabled={disabled}
            data-testid="lut-sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as LutSortMode)}
            className={`h-[24px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLASS}`}
          >
            <option value="default">既定順</option>
            <option value="name_asc">名前順</option>
            <option value="recent_desc">最近使った順</option>
            <option value="favorite_first">お気に入り優先</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={onlyFavorites}
              data-testid="lut-filter-favorites-btn"
              onClick={() => {
                if (disabled) return;
                setOnlyFavorites((v) => !v);
              }}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                onlyFavorites
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <Star className={`h-2.5 w-2.5 ${onlyFavorites ? "fill-current" : ""}`} />
              <span>お気に入り ({favoriteIdSet.size})</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={collectionOpen}
              data-testid="lut-collection-toggle-btn"
              onClick={() => {
                if (disabled) return;
                setCollectionOpen((v) => !v);
              }}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                collectionOpen
                  ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <FileJson className="h-2.5 w-2.5" />
              <span>共有</span>
            </button>
          </div>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="lut-undo-btn"
              disabled={disabled || presetState.historyPast.length === 0}
              onClick={() => {
                if (disabled) return;
                if (lutPresetActions.undo()) {
                  setExportNotice("直前の LUT 操作を元に戻しました");
                }
              }}
              aria-label="LUT 操作を元に戻す"
              title="LUT 操作を元に戻す"
              className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="lut-redo-btn"
              disabled={disabled || presetState.historyFuture.length === 0}
              onClick={() => {
                if (disabled) return;
                if (lutPresetActions.redo()) {
                  setExportNotice("LUT 操作をやり直しました");
                }
              }}
              aria-label="LUT 操作をやり直す"
              title="LUT 操作をやり直す"
              className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
            </button>
          </div>
        </div>

        {collectionOpen && (
          <div
            data-testid="lut-collection-panel"
            className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="lut-collection-tab-export"
                  aria-pressed={collectionTab === "export"}
                  onClick={() => {
                    if (disabled) return;
                    setCollectionTab("export");
                  }}
                  className={`h-[20px] rounded-[2px] border px-1.5 text-[10px] font-medium ${
                    collectionTab === "export"
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  JSON 書出
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="lut-collection-tab-import"
                  aria-pressed={collectionTab === "import"}
                  onClick={() => {
                    if (disabled) return;
                    setCollectionTab("import");
                  }}
                  className={`h-[20px] rounded-[2px] border px-1.5 text-[10px] font-medium ${
                    collectionTab === "import"
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  JSON 取込
                </button>
              </div>
              {collectionTab === "export" && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={disabled || copyBusy}
                    data-testid="lut-collection-copy-btn"
                    onClick={() => void handleCopyCollection()}
                    className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <ClipboardCopy className="h-2.5 w-2.5" />
                    <span>{copiedCollection ? "済" : "コピー"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid="lut-collection-download-btn"
                    onClick={handleDownloadCollection}
                    className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <Download className="h-2.5 w-2.5" />
                    <span>保存</span>
                  </button>
                </div>
              )}
            </div>

            {collectionTab === "export" ? (
              <pre
                data-testid="lut-collection-preview"
                className="max-h-[84px] w-full overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
              >
                {collectionJsonPreview}
              </pre>
            ) : (
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-1">
                  <select
                    aria-label="重複ルックの扱い"
                    disabled={disabled}
                    data-testid="lut-collection-duplicate-mode"
                    value={duplicateMode}
                    onChange={(e) => setDuplicateMode(e.target.value as LutCollectionDuplicateMode)}
                    className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] ${DISABLED_INPUT_CLASS}`}
                  >
                    <option value="skip">重複: スキップ</option>
                    <option value="overwrite">重複: 上書き</option>
                    <option value="duplicate">重複: 別名追加</option>
                  </select>
                  <input
                    ref={collectionFileInputRef}
                    type="file"
                    disabled={disabled || fileBusy}
                    accept=".json,application/json"
                    onChange={(e) => void handleCollectionFileChange(e)}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    disabled={disabled || fileBusy}
                    data-testid="lut-collection-file-btn"
                    onClick={() => {
                      if (disabled || fileBusy) return;
                      collectionFileInputRef.current?.click();
                    }}
                    className={`h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    ファイル
                  </button>
                </div>
                <textarea
                  disabled={disabled}
                  data-testid="lut-collection-import-textarea"
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  placeholder="コレクション JSON を貼り付け"
                  className={`h-[58px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLASS}`}
                />
                <button
                  type="button"
                  disabled={disabled || importJsonText.trim().length === 0}
                  data-testid="lut-collection-import-submit"
                  onClick={handleImportCollection}
                  className="h-[24px] w-full rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  コレクションを取り込む
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Color Transfer & 3D LUT Auto-Distillation Studio (Issue #1305) */}
      <ColorTransferLutPanel
        scopeKey={scopeKey}
        sourceImage={sourceImage}
        disabled={disabled}
        onImportLut={onImportLut}
      />

      {/* Category Filter Tabs */}
      <div
        role="tablist"
        aria-label="LUT カテゴリ絞り込み"
        className="flex flex-wrap gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
      >
        {LUT_CATEGORY_FILTERS.map((cat) => {
          const isSelected = categoryFilter === cat.id;
          const count =
            cat.id === "all"
              ? allLuts.length
              : allLuts.filter((lut) => lut.category === cat.id).length;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-lut-category={cat.id}
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                setCategoryFilter(cat.id);
              }}
              className={`flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                isSelected
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <span>{cat.label}</span>
              <span className="tabular-nums text-[10px] text-[var(--text-muted)]">{count}</span>
            </button>
          );
        })}
      </div>

      {/* LUT Browser Card Grid */}
      <div data-testid="lut-card-grid" className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={disabled}
          data-lut-card="none"
          aria-pressed={activeLut === null}
          onClick={() => handleSelectLut(null)}
          className={`col-span-2 flex items-center justify-between rounded-[3px] border px-2 py-1.5 text-left transition-colors ${
            activeLut === null
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${DISABLED_BTN_CLASS}`}
        >
          <span className="text-[11px] font-medium">なし（元の色を維持）</span>
          {activeLut === null && (
            <Check className="h-3 w-3 text-[var(--accent-focus)]" strokeWidth={2.2} />
          )}
        </button>

        {visibleLuts.map((lut) => {
          const isSelected = activeLut?.id === lut.id;
          const isFavorite = favoriteIdSet.has(lut.id);
          const hasNote = Boolean(presetState.usageNotes[lut.id]?.trim());
          const swatches = computeLutPreviewSwatches(lut, 1);
          return (
            <div
              key={lut.id}
              className={`group relative flex flex-col gap-1.5 rounded-[3px] border p-1.5 text-left transition-colors ${
                isSelected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <button
                type="button"
                disabled={disabled}
                data-lut-card={lut.id}
                aria-pressed={isSelected}
                onClick={() => handleSelectLut(lut.id)}
                title={presetState.usageNotes[lut.id] || lut.description || lut.title}
                className={`flex w-full flex-col gap-1.5 rounded-[2px] border border-transparent text-left ${DISABLED_BTN_CLASS}`}
              >
                {/* 6-chip live graded studio color swatch strip */}
                <div
                  data-lut-swatches={lut.id}
                  className="flex h-5 w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]"
                >
                  {swatches.map((swatch) => (
                    <span
                      key={swatch.label}
                      className="h-full flex-1"
                      style={{ backgroundColor: swatch.outputHex }}
                      title={`${swatch.label}: ${swatch.outputHex}`}
                    />
                  ))}
                </div>

                <div className="flex items-start justify-between gap-1 pr-5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                      {getLutDisplayLabel(lut)}
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="truncate text-[10px] text-[var(--text-muted)]">
                        {lut.title}
                      </span>
                      {hasNote && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 text-[10px] text-[var(--tone-blue-fg)]">
                          メモ
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </button>

              <button
                type="button"
                disabled={disabled}
                aria-pressed={isFavorite}
                aria-label={
                  isFavorite
                    ? `${getLutDisplayLabel(lut)}のお気に入り解除`
                    : `${getLutDisplayLabel(lut)}をお気に入り固定`
                }
                title={isFavorite ? "お気に入り固定を解除" : "お気に入り固定"}
                data-testid={`lut-fav-${lut.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (disabled) return;
                  lutPresetActions.toggleFavorite(lut.id);
                }}
                className={`absolute bottom-1.5 right-1.5 flex h-[18px] w-[18px] items-center justify-center rounded-[2px] border transition-colors ${
                  isFavorite
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-transparent bg-transparent text-[var(--text-muted)] hover:border-[var(--border-default)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                <Star className={`h-2.5 w-2.5 ${isFavorite ? "fill-current" : ""}`} />
              </button>
            </div>
          );
        })}

        {visibleLuts.length === 0 && (
          <div
            data-testid="lut-empty-category"
            className="col-span-2 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-4 text-center text-[11px] text-[var(--text-muted)]"
          >
            このカテゴリに該当する LUT はまだありません。「.cube 読み込み」から追加できます。
          </div>
        )}
      </div>
    </section>
  );
}
