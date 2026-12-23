import {
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  Lock,
  PaintBucket,
  Plus,
  Redo2,
  RotateCcw,
  ScanSearch,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  resolveEffectiveSwatchColorForLayer,
  SEMANTIC_EXPAND_PX_MAX,
  SEMANTIC_EXPAND_PX_MIN,
  SEMANTIC_GAP_CLOSE_MAX,
  SEMANTIC_GAP_CLOSE_MIN,
  type SemanticPaintProjectState,
  summarizeSwatchUsage,
} from "./semanticPaintEngine";
import {
  countSemanticPaintDiffs,
  createEmptySemanticPaintPresetStore,
  deleteCustomSemanticPaintRecipe,
  exportSemanticPaintCsv,
  exportSemanticPaintMarkdown,
  exportSemanticPaintPackJson,
  extractSemanticPaintParams,
  filterSemanticPaintRecipes,
  formatSemanticPaintParamsSummary,
  importSemanticPaintPackJson,
  listAllSemanticPaintRecipes,
  loadSemanticPaintClipboard,
  loadSemanticPaintPresetStore,
  SEMANTIC_PAINT_PACK_FORMAT,
  SEMANTIC_PAINT_PACK_VERSION,
  SEMANTIC_PAINT_PRESETS_STORAGE_KEY,
  type SemanticPaintExportFormat,
  type SemanticPaintImportConflictPolicy,
  type SemanticPaintPresetStoreState,
  type SemanticPaintRecipeParams,
  saveCustomSemanticPaintRecipe,
  saveSemanticPaintClipboard,
  toggleSemanticPaintRecipeFavorite,
} from "./semanticPaintPresetStore";
import {
  resolveProjectSemanticHistory,
  semanticPaintActions,
  useSemanticPaintState,
} from "./semanticPaintStore";

const COMPACT_BTN_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const COMPACT_BTN_ACTIVE_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const MAX_IMPORT_JSON_BYTES = 1_048_576;
const MAX_IMPORT_JSON_DEPTH = 16;
const MAX_IMPORT_JSON_NODES = 10_000;
const MAX_RECIPE_LABEL_LEN = 40;
const MAX_RECIPE_MEMO_LEN = 120;
const MAX_TOKEN_LEN = 32;
const PROTO_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeFullwidthAscii(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x3000) {
      out += " ";
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x2212 || code === 0x30fc) {
      out += "-";
    } else {
      out += raw[i];
    }
  }
  return out;
}

function parseBoundedIntDraft(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (hasControlChars(raw)) {
    return { ok: false, error: `${label}に制御文字が含まれています。` };
  }
  const normalized = normalizeFullwidthAscii(raw).trim();
  if (!normalized) {
    return { ok: false, error: `${label}を ${min}〜${max} の整数で入力してください。` };
  }
  if (!/^[+-]?\d+$/.test(normalized)) {
    return { ok: false, error: `${label}は ${min}〜${max} の整数で入力してください。` };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return { ok: false, error: `${label}は有限な整数で入力してください。` };
  }
  if (parsed < min || parsed > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: parsed };
}

function parseHexColorDraft(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (hasControlChars(raw)) {
    return { ok: false, error: "色コードに制御文字が含まれています。" };
  }
  const normalized = normalizeFullwidthAscii(raw).trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(normalized)) {
    return { ok: true, value: normalized };
  }
  if (/^[0-9A-F]{6}$/.test(normalized)) {
    return { ok: true, value: `#${normalized}` };
  }
  if (/^#[0-9A-F]{3}$/.test(normalized)) {
    const r = normalized[1];
    const g = normalized[2];
    const b = normalized[3];
    return { ok: true, value: `#${r}${r}${g}${g}${b}${b}` };
  }
  if (/^[0-9A-F]{3}$/.test(normalized)) {
    const r = normalized[0];
    const g = normalized[1];
    const b = normalized[2];
    return { ok: true, value: `#${r}${r}${g}${g}${b}${b}` };
  }
  return { ok: false, error: "色コードは #RRGGBB または #RGB 形式で入力してください。" };
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return Buffer.byteLength(text, "utf8");
}

function validateSemanticPaintImportJson(
  rawText: string,
): { ok: true } | { ok: false; error: string } {
  if (!rawText?.trim()) {
    return { ok: false, error: "取り込む設定データを入力または選択してください。" };
  }
  if (measureUtf8Bytes(rawText) > MAX_IMPORT_JSON_BYTES) {
    return { ok: false, error: "設定データが上限（1 MiB）を超えています。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "設定データの形式が正しくありません（JSON 構文エラー）。" };
  }

  // 非再帰スタック走査: 深さ / ノード数 / プロトタイプ汚染キー / キー制御文字 / 非有限数値
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodes += 1;
    if (nodes > MAX_IMPORT_JSON_NODES) {
      return {
        ok: false,
        error: `JSON の要素数が上限（${MAX_IMPORT_JSON_NODES}）を超えています。`,
      };
    }
    if (current.depth > MAX_IMPORT_JSON_DEPTH) {
      return {
        ok: false,
        error: `JSON の入れ子深さが上限（${MAX_IMPORT_JSON_DEPTH}）を超えています。`,
      };
    }
    const val = current.value;
    if (typeof val === "number" && !Number.isFinite(val)) {
      return { ok: false, error: "JSON 内に有限でない数値が含まれています。" };
    }
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i -= 1) {
        stack.push({ value: val[i], depth: current.depth + 1 });
      }
    } else if (val !== null && typeof val === "object") {
      const keys = Object.keys(val as Record<string, unknown>);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (PROTO_POLLUTION_KEYS.has(key)) {
          return { ok: false, error: `許可されていないキー「${key}」が含まれています。` };
        }
        if (hasControlChars(key)) {
          return { ok: false, error: "JSON のキーに制御文字が含まれています。" };
        }
        stack.push({ value: (val as Record<string, unknown>)[key], depth: current.depth + 1 });
      }
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "設定データの構造が不正です。" };
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== SEMANTIC_PAINT_PACK_FORMAT || doc.version !== SEMANTIC_PAINT_PACK_VERSION) {
    return { ok: false, error: "対応していない設定データ形式またはバージョンです。" };
  }
  if (!Array.isArray(doc.recipes)) {
    return { ok: false, error: "設定データ内にレシピ一覧が見つかりません。" };
  }
  if (doc.recipes.length === 0) {
    return { ok: false, error: "取り込むレシピが 0 件のため、下書きを保持して中止しました。" };
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (let i = 0; i < doc.recipes.length; i += 1) {
    const item = doc.recipes[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id === "string" && rec.id.trim().length > 0) {
      const idKey = rec.id.trim();
      if (seenIds.has(idKey)) {
        return { ok: false, error: `取り込みデータ内に重複した ID「${idKey}」が含まれています。` };
      }
      seenIds.add(idKey);
    }
    if (typeof rec.name === "string") {
      const normName = rec.name.trim().toLowerCase();
      if (normName.length > 0) {
        if (seenNames.has(normName)) {
          return {
            ok: false,
            error: `取り込みデータ内に重複した名前「${rec.name.trim()}」が含まれています。`,
          };
        }
        seenNames.add(normName);
      }
    }
  }
  return { ok: true };
}

function verifySemanticPaintPersisted(expected: SemanticPaintPresetStoreState): boolean {
  if (typeof window === "undefined") return true;
  try {
    if (typeof localStorage === "undefined") return true;
    const raw = localStorage.getItem(SEMANTIC_PAINT_PRESETS_STORAGE_KEY);
    if (!raw) return false;
    const expectedJson = JSON.stringify({
      version: 1,
      customRecipes: expected.customRecipes,
      favoriteIds: expected.favoriteIds,
    });
    return raw === expectedJson;
  } catch {
    return false;
  }
}

function safeRevokeObjectUrl(url: string | null | undefined): void {
  if (!url || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // 既に解放済みの例外を吸収
  }
}

function guardButtonKeyRepeat(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function isEditableElementFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active || typeof (active as HTMLElement).tagName !== "string") return false;
  const tag = (active as HTMLElement).tagName.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean((active as HTMLElement).isContentEditable)
  );
}

export interface SemanticPaintLayerRgbaSample {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export interface SemanticPaintPanelProps {
  readonly projectId: string | null;
  readonly layerId: string | null;
  readonly layerName?: string;
  readonly disabled?: boolean;
  readonly onCaptureLayerBaseRgba?: () => SemanticPaintLayerRgbaSample | null;
}

function resolveActiveSwatch(projectState: SemanticPaintProjectState) {
  return (
    projectState.palette.swatches.find(
      (swatch) => swatch.colorId === projectState.palette.activeColorId,
    ) ?? projectState.palette.swatches[0]
  );
}

/**
 * 部位別セマンティック色見本パレット・隙間閉じ塗り・塗り残し検査・
 * 承認済み話/カット固有色保護を操作する Photo Studio 右インスペクタパネル。
 */
export function SemanticPaintPanel({
  projectId,
  layerId,
  layerName,
  disabled = false,
  onCaptureLayerBaseRgba,
}: SemanticPaintPanelProps) {
  const storeState = useSemanticPaintState();
  const scopeKey = projectId && projectId.trim().length > 0 ? projectId.trim() : "__default__";
  const projectState = storeState.byProject[scopeKey] ?? {
    palette: {
      swatches: [],
      activeColorId: "",
      settingDocTitle: null,
      settingRevision: null,
    },
    layers: {},
    gapClosePx: 3,
    expandPx: 1,
    lineThreshold: 160,
    preserveLineArt: true,
  };
  const resolvedProjectState = useMemo(
    () =>
      projectState.palette.swatches.length > 0
        ? projectState
        : semanticPaintActions.exportProjectSnapshot(projectId),
    [projectState, projectId],
  );
  const history = resolveProjectSemanticHistory(storeState, projectId);
  const layerMap = layerId ? resolvedProjectState.layers[layerId] : undefined;
  const activeSwatch = resolveActiveSwatch(resolvedProjectState);
  const activeCutOverride =
    activeSwatch && layerMap ? (layerMap.cutColorOverrides[activeSwatch.colorId] ?? null) : null;

  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const idBase = useId();
  const gapInputId = `${idBase}-gap-input`;
  const gapErrorId = `${idBase}-gap-error`;
  const expandInputId = `${idBase}-expand-input`;
  const expandErrorId = `${idBase}-expand-error`;
  const addHexTextId = `${idBase}-add-hex-text`;
  const addHexErrorId = `${idBase}-add-hex-error`;
  const cutHexTextId = `${idBase}-cut-hex-text`;
  const cutHexErrorId = `${idBase}-cut-hex-error`;
  const recipeSearchId = `${idBase}-recipe-search`;
  const recipeNameId = `${idBase}-recipe-name`;
  const recipeMemoId = `${idBase}-recipe-memo`;
  const importPolicyId = `${idBase}-import-policy`;
  const importTextareaId = `${idBase}-import-textarea`;
  const statusNoticeId = `${idBase}-status-notice`;
  const shareNoticeId = `${idBase}-share-notice`;
  const recipesDrawerId = `${idBase}-recipes-drawer`;
  const shareDrawerId = `${idBase}-share-drawer`;

  const mountedRef = useRef(true);
  const activeObjectUrlsRef = useRef<Set<string>>(new Set());
  const activeFileReaderRef = useRef<FileReader | null>(null);
  const fileReadGenRef = useRef(0);
  const actionLocksRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    const urls = activeObjectUrlsRef.current;
    const locks = actionLocksRef.current;
    return () => {
      mountedRef.current = false;
      fileReadGenRef.current += 1;
      if (activeFileReaderRef.current) {
        try {
          activeFileReaderRef.current.abort();
        } catch {
          // 既に終了済みの例外を吸収
        }
        activeFileReaderRef.current = null;
      }
      for (const url of urls) {
        safeRevokeObjectUrl(url);
      }
      urls.clear();
      locks.clear();
    };
  }, []);

  const runLockedSync = (lockKey: string, action: () => void, onError?: (msg: string) => void) => {
    if (actionLocksRef.current.has(lockKey)) return;
    actionLocksRef.current.add(lockKey);
    try {
      action();
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : "予期しないエラーが発生しました。";
      onError?.(`操作に失敗しました（${msg}）`);
    } finally {
      queueMicrotask(() => {
        actionLocksRef.current.delete(lockKey);
      });
    }
  };

  const runLockedAsync = async (
    lockKey: string,
    action: () => Promise<void>,
    onError?: (msg: string) => void,
  ) => {
    if (actionLocksRef.current.has(lockKey)) return;
    actionLocksRef.current.add(lockKey);
    try {
      await action();
    } catch (err) {
      if (mountedRef.current) {
        const msg =
          err instanceof Error && err.message ? err.message : "予期しないエラーが発生しました。";
        onError?.(`操作に失敗しました（${msg}）`);
      }
    } finally {
      actionLocksRef.current.delete(lockKey);
    }
  };

  const [selectedGroup, setSelectedGroup] = useState<string>("すべて");
  const [newGroupDraft, setNewGroupDraft] = useState("");
  const [newPartDraft, setNewPartDraft] = useState("");
  const [newHexDraft, setNewHexDraft] = useState("#10B981");
  const [newHexTextDraft, setNewHexTextDraft] = useState("#10B981");
  const [newHexError, setNewHexError] = useState<string | null>(null);
  const [settingDocDraft, setSettingDocDraft] = useState(
    resolvedProjectState.palette.settingDocTitle ?? "第1話 キャラクター色指定",
  );
  const [settingRevDraft, setSettingRevDraft] = useState(
    resolvedProjectState.palette.settingRevision ?? "採用版 v1",
  );
  const [settingDocInvalid, setSettingDocInvalid] = useState(false);
  const [settingRevInvalid, setSettingRevInvalid] = useState(false);
  const [addGroupInvalid, setAddGroupInvalid] = useState(false);
  const [addPartInvalid, setAddPartInvalid] = useState(false);
  const [cutLabelInvalid, setCutLabelInvalid] = useState(false);
  const [cutOverrideLabelDraft, setCutOverrideLabelDraft] = useState(
    activeCutOverride?.label ?? "回想用",
  );
  const [cutOverrideHexDraft, setCutOverrideHexDraft] = useState(
    activeCutOverride?.hex ?? "#9A7B56",
  );
  const [cutOverrideHexTextDraft, setCutOverrideHexTextDraft] = useState(
    activeCutOverride?.hex ?? "#9A7B56",
  );
  const [cutOverrideHexError, setCutOverrideHexError] = useState<string | null>(null);
  const [gapDraftText, setGapDraftText] = useState(() =>
    String(Math.round(resolvedProjectState.gapClosePx)),
  );
  const [gapError, setGapError] = useState<string | null>(null);
  const [expandDraftText, setExpandDraftText] = useState(() =>
    String(Math.round(resolvedProjectState.expandPx)),
  );
  const [expandError, setExpandError] = useState<string | null>(null);

  const settingDocDirtyRef = useRef(false);
  const settingRevDirtyRef = useRef(false);
  const cutLabelDirtyRef = useRef(false);
  const cutHexDirtyRef = useRef(false);
  const gapDirtyRef = useRef(false);
  const expandDirtyRef = useRef(false);

  const [statusNotice, setStatusNotice] = useState<{
    readonly text: string;
    readonly tone: "status" | "alert";
  } | null>(null);
  const preserveNoticeOnNextColorIdRef = useRef<string | null>(null);

  // 独自色指定レシピ・コピー貼付・A/B比較・3形式色指定表共有（SSR 安全に useEffect で復元）
  const [presetStore, setPresetStore] = useState(createEmptySemanticPaintPresetStore);
  const presetStoreRef = useRef(presetStore);
  presetStoreRef.current = presetStore;
  const [clipboardParams, setClipboardParams] = useState<SemanticPaintRecipeParams | null>(null);
  const [slotA, setSlotA] = useState<SemanticPaintRecipeParams | null>(null);
  const [slotB, setSlotB] = useState<SemanticPaintRecipeParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeQuery, setRecipeQuery] = useState("");
  const [newRecipeName, setNewRecipeName] = useState("");
  const [newRecipeMemo, setNewRecipeMemo] = useState("");
  const [recipeNameInvalid, setRecipeNameInvalid] = useState(false);
  const [recipeMemoInvalid, setRecipeMemoInvalid] = useState(false);
  const [exportFormat, setExportFormat] = useState<SemanticPaintExportFormat>("json");
  const [conflictPolicy, setConflictPolicy] = useState<SemanticPaintImportConflictPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [importInvalid, setImportInvalid] = useState(false);
  const [shareNotice, setShareNotice] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const loaded = loadSemanticPaintPresetStore();
    presetStoreRef.current = loaded;
    setPresetStore(loaded);
    setClipboardParams(loadSemanticPaintClipboard());
  }, []);

  // Register Escape handler ONLY while recipes/share drawer is open (LIFO: share -> recipes)
  useEffect(() => {
    if (!shareOpen && !recipesOpen) return;
    return registerModalEscapeHandler(() => {
      if (sliderDrafts.isKeyDragging("gapClosePx") || sliderDrafts.isKeyDragging("expandPx")) {
        return;
      }
      if (isEditableElementFocused()) return;
      if (shareOpen) {
        setShareOpen(false);
      } else if (recipesOpen) {
        setRecipesOpen(false);
      }
    });
  }, [shareOpen, recipesOpen, sliderDrafts]);

  const currentParams = useMemo(
    () =>
      extractSemanticPaintParams({
        gapClosePx: resolvedProjectState.gapClosePx,
        expandPx: resolvedProjectState.expandPx,
        preserveLineArt: resolvedProjectState.preserveLineArt,
        palette: resolvedProjectState.palette,
      }),
    [
      resolvedProjectState.gapClosePx,
      resolvedProjectState.expandPx,
      resolvedProjectState.preserveLineArt,
      resolvedProjectState.palette,
    ],
  );

  const showStatus = (text: string) => {
    if (mountedRef.current) setStatusNotice({ text, tone: "status" });
  };
  const showAlert = (text: string) => {
    if (mountedRef.current) setStatusNotice({ text, tone: "alert" });
  };

  const commitPresetStoreWithVerify = (
    prev: SemanticPaintPresetStoreState,
    next: SemanticPaintPresetStoreState,
    onFail: (msg: string) => void,
  ): boolean => {
    if (!verifySemanticPaintPersisted(next)) {
      presetStoreRef.current = prev;
      setPresetStore(prev);
      onFail("レシピの永続化に失敗しました（ストレージ書込エラー）。直前の状態に戻しました。");
      return false;
    }
    presetStoreRef.current = next;
    setPresetStore(next);
    return true;
  };

  const applyRecipeParams = (target: SemanticPaintRecipeParams): boolean => {
    sliderDrafts.cancelActive(undefined, false);
    try {
      if (
        target.gapClosePx !== resolvedProjectState.gapClosePx ||
        target.expandPx !== resolvedProjectState.expandPx ||
        target.preserveLineArt !== resolvedProjectState.preserveLineArt
      ) {
        semanticPaintActions.setFillParams(
          {
            gapClosePx: target.gapClosePx,
            expandPx: target.expandPx,
            preserveLineArt: target.preserveLineArt,
          },
          projectId,
        );
      }
      const existingByKey = new Map(
        resolvedProjectState.palette.swatches.map((sw) => [`${sw.group}\u0000${sw.part}`, sw]),
      );
      for (const incoming of target.swatches) {
        const existing = existingByKey.get(`${incoming.group}\u0000${incoming.part}`);
        if (existing) {
          if (existing.hex.toUpperCase() !== incoming.hex.toUpperCase()) {
            semanticPaintActions.updateSwatchColor(existing.colorId, incoming.hex, projectId);
          }
        } else {
          semanticPaintActions.addSwatch(
            {
              group: incoming.group,
              part: incoming.part,
              hex: incoming.hex,
              settingRef: resolvedProjectState.palette.settingDocTitle
                ? {
                    docTitle: resolvedProjectState.palette.settingDocTitle,
                    revisionLabel: resolvedProjectState.palette.settingRevision ?? "採用版 v1",
                    syncedAt: new Date().toISOString(),
                  }
                : null,
            },
            projectId,
          );
        }
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "適用エラー";
      showAlert(`設定の適用途中でエラーが発生しました（${msg}）。処理を中断しました。`);
      return false;
    }
  };

  const handleCopySettings = () => {
    runLockedSync(
      "copy-settings",
      () => {
        const saved = saveSemanticPaintClipboard(currentParams);
        setClipboardParams(saved);
        showStatus("現在の色指定と隙間閉じ設定をコピーしました");
      },
      showAlert,
    );
  };

  const handlePasteSettings = () => {
    if (!clipboardParams || disabled) return;
    runLockedSync(
      "paste-settings",
      () => {
        setActiveSlot(null);
        if (applyRecipeParams(clipboardParams)) {
          showStatus("コピー済みの色指定と設定を貼り付けました");
        }
      },
      showAlert,
    );
  };

  const handleSaveSlot = (slot: "A" | "B") => {
    runLockedSync(
      `save-slot-${slot}`,
      () => {
        if (slot === "A") setSlotA(currentParams);
        else setSlotB(currentParams);
        setActiveSlot(slot);
        showStatus(`${slot}案に現在の配色設定を記録しました`);
      },
      showAlert,
    );
  };

  const handleApplySlot = (slot: "A" | "B") => {
    const target = slot === "A" ? slotA : slotB;
    if (!target || disabled) return;
    runLockedSync(
      `apply-slot-${slot}`,
      () => {
        setActiveSlot(slot);
        if (applyRecipeParams(target)) {
          showStatus(`${slot}案の配色設定に切り替えました`);
        }
      },
      showAlert,
    );
  };

  const handleSaveRecipe = () => {
    runLockedSync(
      "save-recipe",
      () => {
        if (hasControlChars(newRecipeName)) {
          setRecipeNameInvalid(true);
          setRecipeMemoInvalid(false);
          showAlert("レシピ名に制御文字を含められません。");
          return;
        }
        if (hasControlChars(newRecipeMemo)) {
          setRecipeNameInvalid(false);
          setRecipeMemoInvalid(true);
          showAlert("レシピのメモに制御文字を含められません。");
          return;
        }
        const trimmedName = newRecipeName.trim();
        if (!trimmedName) {
          setRecipeNameInvalid(true);
          setRecipeMemoInvalid(false);
          showAlert("レシピ名を入力してください。");
          return;
        }
        if (trimmedName.length > MAX_RECIPE_LABEL_LEN) {
          setRecipeNameInvalid(true);
          setRecipeMemoInvalid(false);
          showAlert(`レシピ名は ${MAX_RECIPE_LABEL_LEN} 文字以内で入力してください。`);
          return;
        }
        if (newRecipeMemo.trim().length > MAX_RECIPE_MEMO_LEN) {
          setRecipeNameInvalid(false);
          setRecipeMemoInvalid(true);
          showAlert(`レシピのメモは ${MAX_RECIPE_MEMO_LEN} 文字以内で入力してください。`);
          return;
        }
        const prev = presetStoreRef.current;
        const res = saveCustomSemanticPaintRecipe(prev, {
          label: newRecipeName,
          memo: newRecipeMemo,
          params: currentParams,
        });
        if (!res.ok) {
          setRecipeNameInvalid(true);
          setRecipeMemoInvalid(false);
          showAlert(res.error);
          return;
        }
        if (!commitPresetStoreWithVerify(prev, res.state, showAlert)) {
          setRecipeNameInvalid(false);
          setRecipeMemoInvalid(false);
          return;
        }
        setRecipeNameInvalid(false);
        setRecipeMemoInvalid(false);
        setNewRecipeName("");
        setNewRecipeMemo("");
        showStatus(`「${res.recipe.label}」を保存しました`);
      },
      showAlert,
    );
  };

  const handleToggleFavorite = (recipeId: string) => {
    runLockedSync(
      `fav-recipe-${recipeId}`,
      () => {
        const prev = presetStoreRef.current;
        const next = toggleSemanticPaintRecipeFavorite(prev, recipeId);
        if (next === prev) return;
        commitPresetStoreWithVerify(prev, next, showAlert);
      },
      showAlert,
    );
  };

  const handleDeleteRecipe = (recipeId: string, label: string) => {
    runLockedSync(
      `delete-recipe-${recipeId}`,
      () => {
        const prev = presetStoreRef.current;
        const res = deleteCustomSemanticPaintRecipe(prev, recipeId);
        if (!res.ok) {
          showAlert(res.error);
          return;
        }
        if (commitPresetStoreWithVerify(prev, res.state, showAlert)) {
          showStatus(`「${label}」を削除しました`);
        }
      },
      showAlert,
    );
  };

  const exportResult = useMemo(() => {
    if (exportFormat === "markdown") return exportSemanticPaintMarkdown(currentParams);
    if (exportFormat === "csv") return exportSemanticPaintCsv(currentParams);
    return exportSemanticPaintPackJson(presetStore.customRecipes);
  }, [exportFormat, currentParams, presetStore.customRecipes]);

  const handleCopyExport = () =>
    runLockedAsync(
      "copy-export",
      async () => {
        if (!exportResult.ok) {
          if (mountedRef.current) setShareNotice({ kind: "error", text: exportResult.error });
          return;
        }
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
          if (mountedRef.current) {
            setShareNotice({ kind: "error", text: "クリップボードへ書き込めませんでした。" });
          }
          return;
        }
        try {
          await navigator.clipboard.writeText(exportResult.text);
          if (mountedRef.current) {
            setShareNotice({ kind: "info", text: "プレビュー内容をコピーしました。" });
          }
        } catch {
          if (mountedRef.current) {
            setShareNotice({ kind: "error", text: "クリップボードへのコピーに失敗しました。" });
          }
        }
      },
      (msg) => setShareNotice({ kind: "error", text: msg }),
    );

  const handleDownloadExport = () => {
    runLockedSync(
      "download-export",
      () => {
        if (!exportResult.ok) {
          setShareNotice({ kind: "error", text: exportResult.error });
          return;
        }
        if (
          typeof document === "undefined" ||
          typeof URL === "undefined" ||
          typeof URL.createObjectURL !== "function"
        ) {
          setShareNotice({
            kind: "error",
            text: "この環境ではファイル書き出しを利用できません。",
          });
          return;
        }
        const mime =
          exportFormat === "markdown"
            ? "text/markdown;charset=utf-8"
            : exportFormat === "csv"
              ? "text/csv;charset=utf-8"
              : "application/json;charset=utf-8";
        const ext = exportFormat === "markdown" ? "md" : exportFormat === "csv" ? "csv" : "json";
        let url: string | null = null;
        let anchor: HTMLAnchorElement | null = null;
        try {
          const blob = new Blob([exportResult.text], { type: mime });
          url = URL.createObjectURL(blob);
          activeObjectUrlsRef.current.add(url);
          anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = `semantic-paint-spec.${ext}`;
          document.body.appendChild(anchor);
          anchor.click();
          setShareNotice({ kind: "info", text: `色指定データを書き出しました（.${ext}）。` });
        } catch (err) {
          const reason = err instanceof Error && err.message ? `（${err.message}）` : "";
          setShareNotice({ kind: "error", text: `ファイルの書き出しに失敗しました${reason}。` });
        } finally {
          if (anchor?.parentNode) {
            try {
              anchor.parentNode.removeChild(anchor);
            } catch {
              // 既に切断済み
            }
          }
          if (url) {
            activeObjectUrlsRef.current.delete(url);
            safeRevokeObjectUrl(url);
          }
        }
      },
      (msg) => setShareNotice({ kind: "error", text: msg }),
    );
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // 同じファイルの再選択を常に可能にする
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_JSON_BYTES) {
      setImportInvalid(true);
      setShareNotice({
        kind: "error",
        text: "ファイルサイズが上限（1 MiB）を超えています。既存の下書きは保持しました。",
      });
      return;
    }
    if (activeFileReaderRef.current) {
      try {
        activeFileReaderRef.current.abort();
      } catch {
        // 既に終了済み
      }
      activeFileReaderRef.current = null;
    }
    const gen = fileReadGenRef.current + 1;
    fileReadGenRef.current = gen;
    let reader: FileReader;
    try {
      reader = new FileReader();
    } catch {
      setImportInvalid(true);
      setShareNotice({ kind: "error", text: "ファイルの読み込みを開始できませんでした。" });
      return;
    }
    activeFileReaderRef.current = reader;
    reader.onload = () => {
      if (!mountedRef.current || fileReadGenRef.current !== gen) return;
      activeFileReaderRef.current = null;
      const text = typeof reader.result === "string" ? reader.result : "";
      if (typeof reader.result !== "string") {
        setImportInvalid(true);
        setShareNotice({
          kind: "error",
          text: "ファイル内容を文字列として読み込めませんでした。既存の下書きは保持しました。",
        });
        return;
      }
      if (measureUtf8Bytes(text) > MAX_IMPORT_JSON_BYTES) {
        setImportInvalid(true);
        setShareNotice({
          kind: "error",
          text: "読み込んだファイル内容が上限（1 MiB）を超えています。既存の下書きは保持しました。",
        });
        return;
      }
      setImportInvalid(false);
      setImportText(text);
      setShareNotice({
        kind: "info",
        text: "ファイルを読み込みました。取り込みを押してください。",
      });
    };
    reader.onerror = () => {
      if (!mountedRef.current || fileReadGenRef.current !== gen) return;
      activeFileReaderRef.current = null;
      setImportInvalid(true);
      setShareNotice({
        kind: "error",
        text: "ファイルの読み込みに失敗しました。既存の下書きは保持しました。",
      });
    };
    reader.onabort = () => {
      if (activeFileReaderRef.current === reader) {
        activeFileReaderRef.current = null;
      }
    };
    try {
      reader.readAsText(file);
    } catch {
      if (activeFileReaderRef.current === reader) activeFileReaderRef.current = null;
      setImportInvalid(true);
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    }
  };

  const handleImportJson = () => {
    runLockedSync(
      "import-json",
      () => {
        const precheck = validateSemanticPaintImportJson(importText);
        if (!precheck.ok) {
          setImportInvalid(true);
          setShareNotice({ kind: "error", text: precheck.error });
          return;
        }
        const prev = presetStoreRef.current;
        const res = importSemanticPaintPackJson(prev, importText, conflictPolicy);
        if (!res.ok) {
          setImportInvalid(true);
          setShareNotice({ kind: "error", text: res.error });
          return;
        }
        if (res.addedCount + res.overwrittenCount + res.renamedCount === 0) {
          setImportInvalid(true);
          setShareNotice({
            kind: "error",
            text: `取り込み反映件数が 0 件のため下書きを保持しました（${res.summary}）。`,
          });
          return;
        }
        if (
          !commitPresetStoreWithVerify(prev, res.state, (msg) => {
            setImportInvalid(true);
            setShareNotice({ kind: "error", text: msg });
          })
        ) {
          return;
        }
        setImportInvalid(false);
        setShareNotice({ kind: "info", text: res.summary });
      },
      (msg) => {
        setImportInvalid(true);
        setShareNotice({ kind: "error", text: msg });
      },
    );
  };

  const allRecipes = useMemo(() => listAllSemanticPaintRecipes(presetStore), [presetStore]);
  const filteredRecipes = useMemo(
    () => filterSemanticPaintRecipes(allRecipes, recipeQuery),
    [allRecipes, recipeQuery],
  );
  const abDiffCount = useMemo(() => countSemanticPaintDiffs(slotA, slotB), [slotA, slotB]);
  const customCount = presetStore.customRecipes.length;

  const groups = useMemo(() => {
    const unique = new Set<string>();
    for (const swatch of resolvedProjectState.palette.swatches) {
      unique.add(swatch.group);
    }
    return ["すべて", ...Array.from(unique)];
  }, [resolvedProjectState.palette.swatches]);

  const effectiveSelectedGroup = groups.includes(selectedGroup) ? selectedGroup : "すべて";

  const filteredSwatches = useMemo(() => {
    if (effectiveSelectedGroup === "すべて") {
      return resolvedProjectState.palette.swatches;
    }
    return resolvedProjectState.palette.swatches.filter(
      (swatch) => swatch.group === effectiveSelectedGroup,
    );
  }, [resolvedProjectState.palette.swatches, effectiveSelectedGroup]);

  const usageByColorId = useMemo(
    () => summarizeSwatchUsage(resolvedProjectState),
    [resolvedProjectState],
  );

  const isInspectingCurrentLayer = Boolean(
    storeState.inspection.active &&
      layerId &&
      storeState.inspection.layerId === layerId &&
      storeState.inspection.projectScope === scopeKey,
  );
  const candidates = isInspectingCurrentLayer ? storeState.inspection.candidates : [];
  const activeCandidate =
    candidates.length > 0
      ? candidates[Math.min(storeState.inspection.activeIndex, candidates.length - 1)]
      : null;

  const isApproved = layerMap?.approvalStatus === "approved";
  const layerRegionCount = layerMap?.regions.length ?? 0;
  const excludedRegions = layerMap?.excludedRegions ?? [];

  const displayGapClosePx = Math.round(
    sliderDrafts.getValue("gapClosePx", resolvedProjectState.gapClosePx),
  );
  const displayExpandPx = Math.round(
    sliderDrafts.getValue("expandPx", resolvedProjectState.expandPx),
  );

  const gapCloseBinding = disabled
    ? undefined
    : sliderDrafts.bindRange(
        "gapClosePx",
        resolvedProjectState.gapClosePx,
        undefined,
        (nextVal) => {
          if (!Number.isFinite(nextVal)) return;
          const rounded = Math.round(nextVal);
          if (rounded === resolvedProjectState.gapClosePx) return;
          semanticPaintActions.setFillParams({ gapClosePx: rounded }, projectId);
        },
      );

  const expandBinding = disabled
    ? undefined
    : sliderDrafts.bindRange("expandPx", resolvedProjectState.expandPx, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const rounded = Math.round(nextVal);
        if (rounded === resolvedProjectState.expandPx) return;
        semanticPaintActions.setFillParams({ expandPx: rounded }, projectId);
      });

  const prevFillRef = useRef({
    scopeKey,
    layerId,
    gapClosePx: resolvedProjectState.gapClosePx,
    expandPx: resolvedProjectState.expandPx,
  });

  useEffect(() => {
    if (disabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [disabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevFillRef.current;
    const contextChanged = prev.scopeKey !== scopeKey || prev.layerId !== layerId;
    const draggedChanged =
      (sliderDrafts.isKeyDragging("gapClosePx") &&
        prev.gapClosePx !== resolvedProjectState.gapClosePx) ||
      (sliderDrafts.isKeyDragging("expandPx") && prev.expandPx !== resolvedProjectState.expandPx);
    if (contextChanged || draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    if (contextChanged) {
      setStatusNotice(null);
      setGapError(null);
      setExpandError(null);
      gapDirtyRef.current = false;
      expandDirtyRef.current = false;
      setGapDraftText(String(Math.round(resolvedProjectState.gapClosePx)));
      setExpandDraftText(String(Math.round(resolvedProjectState.expandPx)));
      setNewHexError(null);
      setNewHexTextDraft(newHexDraft);
      setCutOverrideHexError(null);
      setSettingDocInvalid(false);
      setSettingRevInvalid(false);
      setAddGroupInvalid(false);
      setAddPartInvalid(false);
      setCutLabelInvalid(false);
      settingDocDirtyRef.current = false;
      settingRevDirtyRef.current = false;
      cutLabelDirtyRef.current = false;
      cutHexDirtyRef.current = false;
      if (prev.scopeKey !== scopeKey) {
        setActiveSlot(null);
      }
    } else {
      if (!gapDirtyRef.current && !gapError) {
        setGapDraftText(String(Math.round(resolvedProjectState.gapClosePx)));
      }
      if (!expandDirtyRef.current && !expandError) {
        setExpandDraftText(String(Math.round(resolvedProjectState.expandPx)));
      }
    }
    prevFillRef.current = {
      scopeKey,
      layerId,
      gapClosePx: resolvedProjectState.gapClosePx,
      expandPx: resolvedProjectState.expandPx,
    };
  }, [
    scopeKey,
    layerId,
    resolvedProjectState.gapClosePx,
    resolvedProjectState.expandPx,
    sliderDrafts,
    gapError,
    expandError,
    newHexDraft,
  ]);

  const settingSyncKey = `${scopeKey}::${resolvedProjectState.palette.settingDocTitle ?? ""}::${resolvedProjectState.palette.settingRevision ?? ""}`;
  const prevSettingSyncKeyRef = useRef(settingSyncKey);
  const prevSettingScopeRef = useRef(scopeKey);
  useEffect(() => {
    const scopeSwitched = prevSettingScopeRef.current !== scopeKey;
    prevSettingScopeRef.current = scopeKey;
    if (prevSettingSyncKeyRef.current === settingSyncKey) return;
    prevSettingSyncKeyRef.current = settingSyncKey;
    if (scopeSwitched || !settingDocDirtyRef.current) {
      settingDocDirtyRef.current = false;
      setSettingDocInvalid(false);
      setSettingDocDraft(
        resolvedProjectState.palette.settingDocTitle ?? "第1話 キャラクター色指定",
      );
    }
    if (scopeSwitched || !settingRevDirtyRef.current) {
      settingRevDirtyRef.current = false;
      setSettingRevDraft(resolvedProjectState.palette.settingRevision ?? "採用版 v1");
    }
  }, [
    scopeKey,
    settingSyncKey,
    resolvedProjectState.palette.settingDocTitle,
    resolvedProjectState.palette.settingRevision,
  ]);

  const activeColorId = activeSwatch?.colorId ?? null;
  const activeCutOverrideHex = activeCutOverride?.hex ?? null;
  const activeCutOverrideLabel = activeCutOverride?.label ?? null;
  const cutOverrideSyncKey = `${scopeKey}::${layerId ?? ""}::${activeColorId ?? ""}::${activeCutOverrideHex ?? ""}::${activeCutOverrideLabel ?? ""}`;
  const prevCutOverrideSyncKeyRef = useRef(cutOverrideSyncKey);
  const prevCutContextRef = useRef(`${scopeKey}::${layerId ?? ""}::${activeColorId ?? ""}`);

  const prevColorIdRef = useRef(activeColorId);
  useEffect(() => {
    if (prevColorIdRef.current === activeColorId) return;
    prevColorIdRef.current = activeColorId;
    if (preserveNoticeOnNextColorIdRef.current === activeColorId) {
      preserveNoticeOnNextColorIdRef.current = null;
      return;
    }
    preserveNoticeOnNextColorIdRef.current = null;
    setStatusNotice(null);
  }, [activeColorId]);

  useEffect(() => {
    const nextCtx = `${scopeKey}::${layerId ?? ""}::${activeColorId ?? ""}`;
    const ctxChanged = prevCutContextRef.current !== nextCtx;
    prevCutContextRef.current = nextCtx;
    if (prevCutOverrideSyncKeyRef.current === cutOverrideSyncKey) return;
    prevCutOverrideSyncKeyRef.current = cutOverrideSyncKey;
    if (ctxChanged || !cutHexDirtyRef.current) {
      cutHexDirtyRef.current = false;
      const nextHex = activeCutOverrideHex ?? "#9A7B56";
      setCutOverrideHexDraft(nextHex);
      setCutOverrideHexTextDraft(nextHex);
      setCutOverrideHexError(null);
    }
    if (ctxChanged || !cutLabelDirtyRef.current) {
      cutLabelDirtyRef.current = false;
      setCutOverrideLabelDraft(activeCutOverrideLabel ?? "回想用");
    }
    setStatusNotice((prev) => (prev?.tone === "alert" ? null : prev));
  }, [
    scopeKey,
    layerId,
    activeColorId,
    cutOverrideSyncKey,
    activeCutOverrideHex,
    activeCutOverrideLabel,
  ]);

  const handleTextInputKeyDown = (
    e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEscape?: () => void,
  ) => {
    if (isImeComposingKeyEvent(e)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onEscape?.();
      e.currentTarget.blur();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
    } else if (e.key === "Enter") {
      if (e.repeat) {
        e.preventDefault();
      }
      e.stopPropagation();
    }
  };

  const handleGapDraftChange = (raw: string) => {
    gapDirtyRef.current = true;
    setGapDraftText(raw);
    const parsed = parseBoundedIntDraft(
      raw,
      SEMANTIC_GAP_CLOSE_MIN,
      SEMANTIC_GAP_CLOSE_MAX,
      "線の隙間閉じ幅",
    );
    if (!parsed.ok) {
      setGapError(parsed.error);
      return;
    }
    setGapError(null);
    if (parsed.value !== resolvedProjectState.gapClosePx) {
      semanticPaintActions.setFillParams({ gapClosePx: parsed.value }, projectId);
    }
  };

  const revertGapDraft = () => {
    gapDirtyRef.current = false;
    setGapError(null);
    setGapDraftText(String(Math.round(resolvedProjectState.gapClosePx)));
  };

  const handleExpandDraftChange = (raw: string) => {
    expandDirtyRef.current = true;
    setExpandDraftText(raw);
    const parsed = parseBoundedIntDraft(
      raw,
      SEMANTIC_EXPAND_PX_MIN,
      SEMANTIC_EXPAND_PX_MAX,
      "縁の隙間拡張幅",
    );
    if (!parsed.ok) {
      setExpandError(parsed.error);
      return;
    }
    setExpandError(null);
    if (parsed.value !== resolvedProjectState.expandPx) {
      semanticPaintActions.setFillParams({ expandPx: parsed.value }, projectId);
    }
  };

  const revertExpandDraft = () => {
    expandDirtyRef.current = false;
    setExpandError(null);
    setExpandDraftText(String(Math.round(resolvedProjectState.expandPx)));
  };

  const handleAddHexTextChange = (raw: string) => {
    setNewHexTextDraft(raw);
    const parsed = parseHexColorDraft(raw);
    if (!parsed.ok) {
      setNewHexError(parsed.error);
      return;
    }
    setNewHexError(null);
    setNewHexDraft(parsed.value);
  };

  const revertAddHexText = () => {
    setNewHexError(null);
    setNewHexTextDraft(newHexDraft);
  };

  const handleCutHexTextChange = (raw: string) => {
    cutHexDirtyRef.current = true;
    setCutOverrideHexTextDraft(raw);
    const parsed = parseHexColorDraft(raw);
    if (!parsed.ok) {
      setCutOverrideHexError(parsed.error);
      return;
    }
    setCutOverrideHexError(null);
    setCutOverrideHexDraft(parsed.value);
  };

  const revertCutHexText = () => {
    cutHexDirtyRef.current = false;
    setCutOverrideHexError(null);
    setCutOverrideHexTextDraft(cutOverrideHexDraft);
  };

  const handleAddSwatch = () => {
    if (disabled) return;
    runLockedSync(
      "add-swatch",
      () => {
        const groupHasCtrl = hasControlChars(newGroupDraft);
        const partHasCtrl = hasControlChars(newPartDraft);
        if (groupHasCtrl || partHasCtrl) {
          setAddGroupInvalid(groupHasCtrl);
          setAddPartInvalid(partHasCtrl);
          showAlert("対象グループ名・部位名に制御文字を含められません");
          return;
        }
        const group = newGroupDraft.trim() || "主人公";
        const part = newPartDraft.trim() || "小物";
        const groupTooLong = group.length > MAX_TOKEN_LEN;
        const partTooLong = part.length > MAX_TOKEN_LEN;
        if (groupTooLong || partTooLong) {
          setAddGroupInvalid(groupTooLong);
          setAddPartInvalid(partTooLong);
          showAlert(`対象グループ名・部位名は ${MAX_TOKEN_LEN} 文字以内で入力してください`);
          return;
        }
        setAddGroupInvalid(false);
        setAddPartInvalid(false);
        const hexCheck = parseHexColorDraft(newHexTextDraft);
        if (!hexCheck.ok) {
          setNewHexError(hexCheck.error);
          showAlert(hexCheck.error);
          return;
        }
        setNewHexError(null);
        setNewHexDraft(hexCheck.value);
        setNewHexTextDraft(hexCheck.value);
        const created = semanticPaintActions.addSwatch(
          {
            group,
            part,
            hex: hexCheck.value,
            settingRef: resolvedProjectState.palette.settingDocTitle
              ? {
                  docTitle: resolvedProjectState.palette.settingDocTitle,
                  revisionLabel: resolvedProjectState.palette.settingRevision ?? "採用版 v1",
                  syncedAt: new Date().toISOString(),
                }
              : null,
          },
          projectId,
        );
        setNewPartDraft("");
        preserveNoticeOnNextColorIdRef.current = created.colorId;
        showStatus(`「${created.group}・${created.part}」(${created.hex}) を追加しました`);
      },
      showAlert,
    );
  };

  const handleRunInspection = () => {
    if (disabled) return;
    runLockedSync(
      "run-inspection",
      () => {
        if (!layerId) {
          showAlert("検査するレイヤーを選択してください");
          return;
        }
        let sample: SemanticPaintLayerRgbaSample | null = null;
        try {
          sample = onCaptureLayerBaseRgba?.() ?? null;
        } catch (err) {
          const msg = err instanceof Error && err.message ? err.message : "取得エラー";
          showAlert(`キャンバス画像の取得に失敗しました（${msg}）`);
          return;
        }
        if (!sample) {
          showAlert("キャンバス画像を取得できませんでした");
          return;
        }
        const found = semanticPaintActions.runUnpaintedInspection(
          {
            layerId,
            sourceRgba: sample.data,
            width: sample.width,
            height: sample.height,
          },
          projectId,
        );
        showStatus(
          found.length > 0
            ? `未着色候補を ${found.length} 件検出しました（プレビューのみ表示）`
            : "閉領域の塗り残しはありません",
        );
      },
      showAlert,
    );
  };

  const handleFillActiveCandidate = () => {
    if (disabled || !layerId || !activeCandidate || !activeSwatch) return;
    runLockedSync(
      "fill-candidate",
      () => {
        semanticPaintActions.fillUnpaintedCandidate(
          {
            layerId,
            candidate: activeCandidate,
            width: storeState.inspection.width,
            height: storeState.inspection.height,
            colorId: activeSwatch.colorId,
          },
          projectId,
        );
        showStatus(`未着色候補を「${activeSwatch.group}・${activeSwatch.part}」で着色しました`);
      },
      showAlert,
    );
  };

  const handleExcludeActiveCandidate = () => {
    if (disabled || !layerId || !activeCandidate) return;
    runLockedSync(
      "exclude-candidate",
      () => {
        semanticPaintActions.excludeUnpaintedCandidate(
          {
            layerId,
            candidate: activeCandidate,
            width: storeState.inspection.width,
            height: storeState.inspection.height,
            reason: "意図した透明",
          },
          projectId,
        );
        showStatus("選択中の候補を「意図した透明」として除外しました");
      },
      showAlert,
    );
  };

  return (
    <section
      data-testid="semantic-paint-panel"
      aria-label="部位別色見本・隙間閉じ塗り"
      className="min-w-0 max-w-full space-y-2 overflow-hidden px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* 上部バー：対象レイヤー・有効切替・Undo/Redo */}
      <div className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
        <div className="flex min-w-0 items-center gap-1">
          <PaintBucket className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          {layerRegionCount > 0 && (
            <span
              data-testid="semantic-paint-region-count"
              className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
            >
              {layerRegionCount}領域
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="semantic-paint-undo-btn"
            disabled={disabled || history.past.length === 0}
            onClick={() =>
              runLockedSync(
                "undo",
                () => {
                  sliderDrafts.cancelActive(undefined, false);
                  semanticPaintActions.undo(projectId);
                  showStatus("直前の色指定・塗り操作を元に戻しました");
                },
                showAlert,
              )
            }
            onKeyDown={guardButtonKeyRepeat}
            title="色指定・塗りを元に戻す"
            aria-label="色指定・塗りを元に戻す"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-2.5 w-2.5" />
          </button>
          <button
            type="button"
            data-testid="semantic-paint-redo-btn"
            disabled={disabled || history.future.length === 0}
            onClick={() =>
              runLockedSync(
                "redo",
                () => {
                  sliderDrafts.cancelActive(undefined, false);
                  semanticPaintActions.redo(projectId);
                  showStatus("やり直しました");
                },
                showAlert,
              )
            }
            onKeyDown={guardButtonKeyRepeat}
            title="色指定・塗りをやり直す"
            aria-label="色指定・塗りをやり直す"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-2.5 w-2.5" />
          </button>
          {layerId && layerMap && (
            <button
              type="button"
              data-testid="semantic-paint-layer-toggle"
              aria-pressed={layerMap.enabled}
              disabled={disabled}
              onClick={() =>
                runLockedSync(
                  "layer-toggle",
                  () => semanticPaintActions.setLayerEnabled(layerId, !layerMap.enabled, projectId),
                  showAlert,
                )
              }
              onKeyDown={guardButtonKeyRepeat}
              title={layerMap.enabled ? "この絵の塗りを一時非表示" : "この絵の塗りを表示"}
              className="flex h-5 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {layerMap.enabled ? (
                <Eye className="h-2.5 w-2.5" />
              ) : (
                <EyeOff className="h-2.5 w-2.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* 1. 隙間閉じバケツ塗りモード＆設定 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
        <button
          type="button"
          data-testid="semantic-paint-bucket-toggle"
          aria-pressed={storeState.bucketPaintActive}
          disabled={disabled || !layerId}
          onClick={() => {
            if (disabled || !layerId) return;
            runLockedSync(
              "bucket-toggle",
              () => semanticPaintActions.toggleBucketPaintActive(),
              showAlert,
            );
          }}
          onKeyDown={guardButtonKeyRepeat}
          className={`flex w-full items-center justify-center gap-1.5 rounded-[2px] border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            storeState.bucketPaintActive
              ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
              : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
          }`}
        >
          <PaintBucket className="h-3 w-3 shrink-0" />
          <span className="truncate">
            {storeState.bucketPaintActive && !disabled && layerId
              ? "隙間閉じ塗り中（キャンバスをクリック）"
              : "選択中の部位色でキャンバスを塗る"}
          </span>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between gap-1 text-[10px] ${
                disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
              }`}
            >
              <label htmlFor={gapInputId} className="truncate">
                線の隙間閉じ
              </label>
              <span
                data-testid="semantic-paint-gap-value"
                className={`shrink-0 rounded-[2px] border px-1 font-mono text-[10px] tabular-nums ${
                  disabled
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    : "border-transparent text-[var(--text-primary)]"
                }`}
              >
                {displayGapClosePx}px
              </span>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="range"
                data-testid="semantic-paint-gap-slider"
                aria-label="線の隙間閉じ幅"
                min={SEMANTIC_GAP_CLOSE_MIN}
                max={SEMANTIC_GAP_CLOSE_MAX}
                step={1}
                value={displayGapClosePx}
                disabled={disabled}
                onPointerDown={gapCloseBinding?.onPointerDown}
                onChange={gapCloseBinding?.onChange}
                onPointerUp={gapCloseBinding?.onPointerUp}
                onPointerCancel={gapCloseBinding?.onPointerCancel}
                onLostPointerCapture={gapCloseBinding?.onLostPointerCapture}
                onKeyDown={gapCloseBinding?.onKeyDown}
                className="st-range h-3 min-w-0 flex-1 cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
              <input
                id={gapInputId}
                type="text"
                inputMode="numeric"
                data-testid="semantic-paint-gap-input"
                aria-label="線の隙間閉じ幅数値"
                aria-invalid={Boolean(gapError)}
                aria-describedby={gapError ? gapErrorId : undefined}
                disabled={disabled}
                value={gapDraftText}
                onChange={(e) => handleGapDraftChange(e.target.value)}
                onBlur={() => {
                  const p = parseBoundedIntDraft(
                    gapDraftText,
                    SEMANTIC_GAP_CLOSE_MIN,
                    SEMANTIC_GAP_CLOSE_MAX,
                    "線の隙間閉じ幅",
                  );
                  if (!p.ok) revertGapDraft();
                  else {
                    gapDirtyRef.current = false;
                    setGapDraftText(String(p.value));
                  }
                }}
                onKeyDown={(e) => handleTextInputKeyDown(e, revertGapDraft)}
                className={`h-[18px] w-9 shrink-0 rounded-[2px] border bg-[var(--bg-surface)] px-1 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  gapError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
            </div>
            {gapError && (
              <div
                id={gapErrorId}
                role="alert"
                aria-live="assertive"
                data-testid="semantic-paint-gap-error"
                className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
              >
                {gapError}
              </div>
            )}
          </div>

          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between gap-1 text-[10px] ${
                disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
              }`}
            >
              <label htmlFor={expandInputId} className="truncate">
                縁の隙間拡張
              </label>
              <span
                data-testid="semantic-paint-expand-value"
                className={`shrink-0 rounded-[2px] border px-1 font-mono text-[10px] tabular-nums ${
                  disabled
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    : "border-transparent text-[var(--text-primary)]"
                }`}
              >
                {displayExpandPx}px
              </span>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="range"
                data-testid="semantic-paint-expand-slider"
                aria-label="縁の隙間拡張"
                min={SEMANTIC_EXPAND_PX_MIN}
                max={SEMANTIC_EXPAND_PX_MAX}
                step={1}
                value={displayExpandPx}
                disabled={disabled}
                onPointerDown={expandBinding?.onPointerDown}
                onChange={expandBinding?.onChange}
                onPointerUp={expandBinding?.onPointerUp}
                onPointerCancel={expandBinding?.onPointerCancel}
                onLostPointerCapture={expandBinding?.onLostPointerCapture}
                onKeyDown={expandBinding?.onKeyDown}
                className="st-range h-3 min-w-0 flex-1 cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
              <input
                id={expandInputId}
                type="text"
                inputMode="numeric"
                data-testid="semantic-paint-expand-input"
                aria-label="縁の隙間拡張幅数値"
                aria-invalid={Boolean(expandError)}
                aria-describedby={expandError ? expandErrorId : undefined}
                disabled={disabled}
                value={expandDraftText}
                onChange={(e) => handleExpandDraftChange(e.target.value)}
                onBlur={() => {
                  const p = parseBoundedIntDraft(
                    expandDraftText,
                    SEMANTIC_EXPAND_PX_MIN,
                    SEMANTIC_EXPAND_PX_MAX,
                    "縁の隙間拡張幅",
                  );
                  if (!p.ok) revertExpandDraft();
                  else {
                    expandDirtyRef.current = false;
                    setExpandDraftText(String(p.value));
                  }
                }}
                onKeyDown={(e) => handleTextInputKeyDown(e, revertExpandDraft)}
                className={`h-[18px] w-9 shrink-0 rounded-[2px] border bg-[var(--bg-surface)] px-1 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  expandError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
            </div>
            {expandError && (
              <div
                id={expandErrorId}
                role="alert"
                aria-live="assertive"
                data-testid="semantic-paint-expand-error"
                className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
              >
                {expandError}
              </div>
            )}
          </div>
        </div>

        <label
          className={`flex items-center gap-1.5 text-[10px] ${
            disabled
              ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
              : "cursor-pointer text-[var(--text-secondary)]"
          }`}
        >
          <input
            type="checkbox"
            data-testid="semantic-paint-preserve-lines"
            checked={resolvedProjectState.preserveLineArt}
            disabled={disabled}
            onChange={(e) => {
              if (disabled || e.target.checked === resolvedProjectState.preserveLineArt) return;
              semanticPaintActions.setFillParams({ preserveLineArt: e.target.checked }, projectId);
            }}
            className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
          <span className="truncate">主線を潰さずに塗る（線画保持）</span>
        </label>
      </div>

      {/* 2. 対象・部位ごとの色見本パレット */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
          <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
            人物・部位ごとの色見本
          </span>
          <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
            色変更で同一部位を一括更新
          </span>
        </div>

        {/* グループ絞り込みチップ */}
        <div className="flex flex-wrap gap-1">
          {(() => {
            const seenGroups = new Map<string, number>();
            return groups.map((group) => {
              const occ = seenGroups.get(group) ?? 0;
              seenGroups.set(group, occ + 1);
              const active = effectiveSelectedGroup === group;
              return (
                <button
                  key={`${group}::${occ}`}
                  type="button"
                  data-testid={`semantic-group-filter-${group}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => {
                    if (disabled || active) return;
                    setSelectedGroup(group);
                  }}
                  onKeyDown={guardButtonKeyRepeat}
                  className={`h-[19px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {group}
                </button>
              );
            });
          })()}
        </div>

        {/* 部位別色見本一覧 */}
        <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
          {(() => {
            const seenSwatches = new Map<string, number>();
            return filteredSwatches.map((swatch) => {
              const occ = seenSwatches.get(swatch.colorId) ?? 0;
              seenSwatches.set(swatch.colorId, occ + 1);
              const isSelected = swatch.colorId === resolvedProjectState.palette.activeColorId;
              const usage = usageByColorId[swatch.colorId];
              const effective = resolveEffectiveSwatchColorForLayer(
                resolvedProjectState.palette,
                layerMap,
                swatch.colorId,
              );
              const hasSpecialLayerColor =
                effective && effective.source !== "palette" && effective.hex !== swatch.hex;
              return (
                <div
                  key={`${swatch.colorId}::${occ}`}
                  data-testid={`semantic-swatch-row-${swatch.colorId}`}
                  className={`flex items-center gap-1.5 rounded-[2px] border px-1.5 py-1 transition-colors ${
                    disabled
                      ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
                      : isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <input
                    type="color"
                    data-testid={`semantic-swatch-color-${swatch.colorId}`}
                    aria-label={`${swatch.group}・${swatch.part} の色を一括変更`}
                    value={swatch.hex}
                    disabled={disabled}
                    onChange={(e) => {
                      if (disabled || e.target.value.toUpperCase() === swatch.hex.toUpperCase()) {
                        return;
                      }
                      semanticPaintActions.updateSwatchColor(
                        swatch.colorId,
                        e.target.value,
                        projectId,
                      );
                      showStatus(
                        `「${swatch.group}・${swatch.part}」を ${e.target.value.toUpperCase()} へ一括更新`,
                      );
                    }}
                    className="h-5 w-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                  />
                  <button
                    type="button"
                    data-testid={`semantic-swatch-select-${swatch.colorId}`}
                    disabled={disabled}
                    onClick={() => {
                      if (disabled || isSelected) return;
                      preserveNoticeOnNextColorIdRef.current = null;
                      setStatusNotice(null);
                      semanticPaintActions.setActiveColorId(swatch.colorId, projectId);
                    }}
                    onKeyDown={guardButtonKeyRepeat}
                    className="flex min-w-0 flex-1 flex-col text-left disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <span
                      className={`truncate text-[10px] font-medium ${
                        disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-primary)]"
                      }`}
                    >
                      {swatch.group}・{swatch.part}
                    </span>
                    <span
                      className={`flex items-center gap-1 font-mono text-[10px] ${
                        disabled
                          ? "text-[var(--select-fg-disabled)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <span>{swatch.hex}</span>
                      {usage && usage.regionCount > 0 && (
                        <span
                          className={`truncate font-sans text-[10px] ${
                            disabled
                              ? "text-[var(--select-fg-disabled)]"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {usage.layerIds.length}枚/{usage.regionCount}箇所
                        </span>
                      )}
                      {hasSpecialLayerColor && (
                        <span className="rounded-[2px] bg-[var(--tone-amber-bg)] px-1 font-sans text-[10px] text-[var(--tone-amber-fg)]">
                          {effective.source === "cut_override" ? "個別色" : "固定中"}
                        </span>
                      )}
                    </span>
                  </button>
                  {resolvedProjectState.palette.swatches.length > 1 && (
                    <button
                      type="button"
                      data-testid={`semantic-swatch-delete-${swatch.colorId}`}
                      aria-label={`${swatch.group}・${swatch.part} を削除`}
                      disabled={disabled}
                      onClick={() =>
                        runLockedSync(
                          `delete-swatch-${swatch.colorId}`,
                          () => semanticPaintActions.removeSwatch(swatch.colorId, projectId),
                          showAlert,
                        )
                      }
                      onKeyDown={guardButtonKeyRepeat}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
              );
            });
          })()}
        </div>

        {/* 新規色見本の追加 */}
        <div className="space-y-1 pt-0.5">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-1">
            <input
              type="text"
              data-testid="semantic-add-group-input"
              aria-label="追加する対象グループ名"
              aria-invalid={addGroupInvalid}
              aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
              placeholder="人物/対象"
              value={newGroupDraft}
              disabled={disabled}
              onChange={(e) => {
                setNewGroupDraft(e.target.value);
                if (addGroupInvalid) setAddGroupInvalid(false);
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              className={`min-w-0 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                addGroupInvalid
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <input
              type="text"
              data-testid="semantic-add-part-input"
              aria-label="追加する部位名"
              aria-invalid={addPartInvalid}
              aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
              placeholder="部位名"
              value={newPartDraft}
              disabled={disabled}
              onChange={(e) => {
                setNewPartDraft(e.target.value);
                if (addPartInvalid) setAddPartInvalid(false);
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              className={`min-w-0 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                addPartInvalid
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
          </div>
          <div className="flex items-center gap-1">
            <input
              type="color"
              data-testid="semantic-add-hex-input"
              aria-label="追加する色"
              value={newHexDraft}
              disabled={disabled}
              onChange={(e) => {
                if (disabled) return;
                const upper = e.target.value.toUpperCase();
                setNewHexDraft(upper);
                setNewHexTextDraft(upper);
                setNewHexError(null);
              }}
              className="h-5 w-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
            />
            <input
              id={addHexTextId}
              type="text"
              data-testid="semantic-add-hex-text"
              aria-label="追加する色コード"
              aria-invalid={Boolean(newHexError)}
              aria-describedby={newHexError ? addHexErrorId : undefined}
              placeholder="#RRGGBB"
              value={newHexTextDraft}
              disabled={disabled}
              onChange={(e) => handleAddHexTextChange(e.target.value)}
              onBlur={() => {
                const p = parseHexColorDraft(newHexTextDraft);
                if (!p.ok) revertAddHexText();
                else {
                  setNewHexError(null);
                  setNewHexDraft(p.value);
                  setNewHexTextDraft(p.value);
                }
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e, revertAddHexText)}
              className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                newHexError
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <button
              type="button"
              data-testid="semantic-add-swatch-btn"
              disabled={disabled}
              onClick={handleAddSwatch}
              onKeyDown={guardButtonKeyRepeat}
              className="flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Plus className="h-2.5 w-2.5" />
              <span>追加</span>
            </button>
          </div>
          {newHexError && (
            <div
              id={addHexErrorId}
              role="alert"
              aria-live="assertive"
              data-testid="semantic-add-hex-error"
              className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {newHexError}
            </div>
          )}
        </div>
      </div>

      {/* 3. 未着色（塗り残し）検査・順次確認・意図した透明除外 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
            <ScanSearch className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate">塗り残し検査</span>
          </span>
          <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">書き出し非混入</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="semantic-inspect-run-btn"
            disabled={disabled || !layerId}
            onClick={handleRunInspection}
            onKeyDown={guardButtonKeyRepeat}
            className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span className="truncate">未着色候補を検出</span>
          </button>
          {isInspectingCurrentLayer && (
            <button
              type="button"
              data-testid="semantic-inspect-close-btn"
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                semanticPaintActions.clearInspection();
              }}
              onKeyDown={guardButtonKeyRepeat}
              className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              枠を消す
            </button>
          )}
        </div>

        {isInspectingCurrentLayer && (
          <div
            data-testid="semantic-inspect-results"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span data-testid="semantic-inspect-counter" className="font-medium tabular-nums">
                {candidates.length > 0
                  ? `候補 ${storeState.inspection.activeIndex + 1} / ${candidates.length} 件`
                  : "塗り残し候補なし"}
              </span>
              {candidates.length > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="semantic-inspect-prev-btn"
                    aria-label="前の塗り残しへ"
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      semanticPaintActions.stepUnpaintedCandidate(-1);
                    }}
                    onKeyDown={guardButtonKeyRepeat}
                    className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    data-testid="semantic-inspect-next-btn"
                    aria-label="次の塗り残しへ"
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      semanticPaintActions.stepUnpaintedCandidate(1);
                    }}
                    onKeyDown={guardButtonKeyRepeat}
                    className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            {activeCandidate && (
              <>
                <div className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  位置 ({activeCandidate.centroidX}, {activeCandidate.centroidY}) ・面積{" "}
                  {activeCandidate.pixelCount}px
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    data-testid="semantic-inspect-fill-btn"
                    disabled={disabled || !activeSwatch}
                    onClick={handleFillActiveCandidate}
                    onKeyDown={guardButtonKeyRepeat}
                    className="truncate rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    ここを塗る
                  </button>
                  <button
                    type="button"
                    data-testid="semantic-inspect-exclude-btn"
                    disabled={disabled}
                    onClick={handleExcludeActiveCandidate}
                    onKeyDown={guardButtonKeyRepeat}
                    className="truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    透明として除外
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {excludedRegions.length > 0 && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              意図した透明として除外 ({excludedRegions.length}件)
            </div>
            <div className="space-y-0.5">
              {(() => {
                const seenExcluded = new Map<string, number>();
                return excludedRegions.map((item) => {
                  const occ = seenExcluded.get(item.candidateId) ?? 0;
                  seenExcluded.set(item.candidateId, occ + 1);
                  return (
                    <div
                      key={`${item.candidateId}::${occ}`}
                      data-testid={`semantic-excluded-row-${item.candidateId}`}
                      className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px]"
                    >
                      <span className="truncate text-[var(--text-secondary)] tabular-nums">
                        {item.reason} ({item.centroidX},{item.centroidY})
                      </span>
                      <button
                        type="button"
                        data-testid={`semantic-excluded-restore-${item.candidateId}`}
                        disabled={disabled || !layerId}
                        onClick={() => {
                          if (!layerId) return;
                          runLockedSync(
                            `restore-excl-${item.candidateId}`,
                            () => {
                              semanticPaintActions.restoreExcludedRegion(
                                layerId,
                                item.candidateId,
                                projectId,
                              );
                              showStatus("除外を解除しました");
                            },
                            showAlert,
                          );
                        }}
                        onKeyDown={guardButtonKeyRepeat}
                        className="shrink-0 rounded-[2px] border border-transparent px-1 text-[10px] text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 disabled:no-underline"
                      >
                        復元
                      </button>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        )}
      </div>

      {/* 4. 作品設定の採用版リンク・承認済み話/回想カット保護（任意） */}
      <details
        data-testid="semantic-setting-protection-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-secondary)] select-none hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 items-center gap-1">
            <BookOpen className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate">設定資料リンク・承認済み/回想保護</span>
          </span>
          {(isApproved || activeCutOverride || resolvedProjectState.palette.settingDocTitle) && (
            <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--tone-blue-fg)]">
              {isApproved ? "承認固定" : activeCutOverride ? activeCutOverride.label : "連携中"}
            </span>
          )}
        </summary>

        <div className="space-y-2 border-t border-[var(--border-subtle)] p-1.5 text-[10px]">
          {/* レイヤー承認済み固定トグル */}
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[var(--text-secondary)]">
              この絵を承認済みとして固定
            </span>
            <button
              type="button"
              data-testid="semantic-layer-approval-toggle"
              aria-pressed={isApproved}
              disabled={disabled || !layerId}
              onClick={() => {
                if (!layerId) return;
                runLockedSync(
                  "layer-approval",
                  () => {
                    semanticPaintActions.setLayerApprovalStatus(
                      layerId,
                      isApproved ? "editing" : "approved",
                      projectId,
                    );
                    showStatus(
                      isApproved
                        ? "承認固定を解除しました（パレット改訂に追従）"
                        : "この絵を承認済みとして固定しました（以後の色改訂から保護）",
                    );
                  },
                  showAlert,
                );
              }}
              onKeyDown={guardButtonKeyRepeat}
              className={`flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                isApproved
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {isApproved ? <Lock className="h-2.5 w-2.5" /> : <Unlock className="h-2.5 w-2.5" />}
              <span>{isApproved ? "承認固定中" : "編集追従"}</span>
            </button>
          </div>

          {/* 回想用などカット固有色上書き */}
          {activeSwatch && layerId && (
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="truncate text-[10px] text-[var(--text-secondary)]">
                「{activeSwatch.group}・{activeSwatch.part}」のこの絵専用色（回想用など）
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  data-testid="semantic-cut-override-label"
                  aria-label="カット個別色の用途名"
                  aria-invalid={cutLabelInvalid}
                  aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
                  disabled={disabled}
                  value={cutOverrideLabelDraft}
                  onChange={(e) => {
                    cutLabelDirtyRef.current = true;
                    if (cutLabelInvalid) setCutLabelInvalid(false);
                    setCutOverrideLabelDraft(e.target.value);
                  }}
                  onKeyDown={(e) => handleTextInputKeyDown(e)}
                  className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    cutLabelInvalid
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                  }`}
                />
                <input
                  type="color"
                  data-testid="semantic-cut-override-hex"
                  aria-label="カット個別色"
                  disabled={disabled}
                  value={cutOverrideHexDraft}
                  onChange={(e) => {
                    if (disabled) return;
                    cutHexDirtyRef.current = true;
                    const upper = e.target.value.toUpperCase();
                    setCutOverrideHexDraft(upper);
                    setCutOverrideHexTextDraft(upper);
                    setCutOverrideHexError(null);
                  }}
                  className="h-5 w-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                />
              </div>
              <div className="flex items-center gap-1">
                <input
                  id={cutHexTextId}
                  type="text"
                  data-testid="semantic-cut-override-hex-text"
                  aria-label="カット個別色コード"
                  aria-invalid={Boolean(cutOverrideHexError)}
                  aria-describedby={cutOverrideHexError ? cutHexErrorId : undefined}
                  placeholder="#RRGGBB"
                  disabled={disabled}
                  value={cutOverrideHexTextDraft}
                  onChange={(e) => handleCutHexTextChange(e.target.value)}
                  onBlur={() => {
                    const p = parseHexColorDraft(cutOverrideHexTextDraft);
                    if (!p.ok) revertCutHexText();
                    else {
                      cutHexDirtyRef.current = false;
                      setCutOverrideHexError(null);
                      setCutOverrideHexDraft(p.value);
                      setCutOverrideHexTextDraft(p.value);
                    }
                  }}
                  onKeyDown={(e) => handleTextInputKeyDown(e, revertCutHexText)}
                  className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    cutOverrideHexError
                      ? "border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                  }`}
                />
                <button
                  type="button"
                  data-testid="semantic-cut-override-apply-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    runLockedSync(
                      "cut-override-apply",
                      () => {
                        if (hasControlChars(cutOverrideLabelDraft)) {
                          setCutLabelInvalid(true);
                          showAlert("個別色の用途名に制御文字を含められません");
                          return;
                        }
                        setCutLabelInvalid(false);
                        const hexCheck = parseHexColorDraft(cutOverrideHexTextDraft);
                        if (!hexCheck.ok) {
                          setCutOverrideHexError(hexCheck.error);
                          showAlert(hexCheck.error);
                          return;
                        }
                        const nextLabel = cutOverrideLabelDraft.trim() || "回想用";
                        const nextHex = hexCheck.value;
                        cutHexDirtyRef.current = false;
                        cutLabelDirtyRef.current = false;
                        setCutOverrideHexError(null);
                        setCutOverrideHexDraft(nextHex);
                        setCutOverrideHexTextDraft(nextHex);
                        if (
                          activeCutOverride &&
                          activeCutOverride.hex.toUpperCase() === nextHex &&
                          activeCutOverride.label === nextLabel
                        ) {
                          return;
                        }
                        semanticPaintActions.setLayerCutColorOverride(
                          layerId,
                          activeSwatch.colorId,
                          { hex: nextHex, label: nextLabel },
                          projectId,
                        );
                        showStatus(
                          `この絵の「${activeSwatch.group}・${activeSwatch.part}」へ個別色を設定しました`,
                        );
                      },
                      showAlert,
                    );
                  }}
                  onKeyDown={guardButtonKeyRepeat}
                  className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  設定
                </button>
              </div>
              {cutOverrideHexError && (
                <div
                  id={cutHexErrorId}
                  role="alert"
                  aria-live="assertive"
                  data-testid="semantic-cut-override-hex-error"
                  className="min-w-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {cutOverrideHexError}
                </div>
              )}
              {activeCutOverride && (
                <button
                  type="button"
                  data-testid="semantic-cut-override-clear-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    runLockedSync(
                      "cut-override-clear",
                      () => {
                        semanticPaintActions.setLayerCutColorOverride(
                          layerId,
                          activeSwatch.colorId,
                          null,
                          projectId,
                        );
                        showStatus("この絵の個別色を解除しました");
                      },
                      showAlert,
                    );
                  }}
                  onKeyDown={guardButtonKeyRepeat}
                  className="rounded-[2px] border border-transparent text-[10px] text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 disabled:no-underline"
                >
                  個別色「{activeCutOverride.label}」({activeCutOverride.hex}) を解除
                </button>
              )}
            </div>
          )}

          {/* 任意の設定資料採用版リンク */}
          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="text-[10px] text-[var(--text-secondary)]">
              作品設定資料の採用版リンク（任意・未連携でも利用可）
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_64px] gap-1">
              <input
                type="text"
                data-testid="semantic-setting-doc-input"
                aria-label="設定資料名"
                aria-invalid={settingDocInvalid}
                aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
                disabled={disabled}
                value={settingDocDraft}
                onChange={(e) => {
                  settingDocDirtyRef.current = true;
                  setSettingDocInvalid(false);
                  setSettingDocDraft(e.target.value);
                  setStatusNotice((prev) => (prev?.tone === "alert" ? null : prev));
                }}
                onKeyDown={(e) => handleTextInputKeyDown(e)}
                className={`min-w-0 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  settingDocInvalid
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                }`}
              />
              <input
                type="text"
                data-testid="semantic-setting-rev-input"
                aria-label="採用版ラベル"
                aria-invalid={settingRevInvalid}
                aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
                disabled={disabled}
                value={settingRevDraft}
                onChange={(e) => {
                  settingRevDirtyRef.current = true;
                  if (settingRevInvalid) setSettingRevInvalid(false);
                  setSettingRevDraft(e.target.value);
                }}
                onKeyDown={(e) => handleTextInputKeyDown(e)}
                className={`min-w-0 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  settingRevInvalid
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="semantic-setting-link-btn"
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  runLockedSync(
                    "setting-link",
                    () => {
                      const docHasCtrl = hasControlChars(settingDocDraft);
                      const revHasCtrl = hasControlChars(settingRevDraft);
                      if (docHasCtrl || revHasCtrl) {
                        setSettingDocInvalid(docHasCtrl);
                        setSettingRevInvalid(revHasCtrl);
                        showAlert("設定資料名・採用版ラベルに制御文字を含められません");
                        return;
                      }
                      const nextDoc = settingDocDraft.trim();
                      if (nextDoc.length === 0) {
                        setSettingDocInvalid(true);
                        setSettingRevInvalid(false);
                        showAlert("設定資料名を入力してください");
                        return;
                      }
                      setSettingDocInvalid(false);
                      setSettingRevInvalid(false);
                      settingDocDirtyRef.current = false;
                      settingRevDirtyRef.current = false;
                      const nextRev = settingRevDraft.trim() || "採用版 v1";
                      if (settingRevDraft !== nextRev) {
                        setSettingRevDraft(nextRev);
                      }
                      if (
                        nextDoc === resolvedProjectState.palette.settingDocTitle &&
                        nextRev === (resolvedProjectState.palette.settingRevision ?? "採用版 v1")
                      ) {
                        setStatusNotice((prev) => (prev?.tone === "alert" ? null : prev));
                        return;
                      }
                      semanticPaintActions.linkSettingDocument(nextDoc, nextRev, projectId);
                      showStatus(`設定資料「${nextDoc} (${nextRev})」へ関連付けました`);
                    },
                    showAlert,
                  );
                }}
                onKeyDown={guardButtonKeyRepeat}
                className="flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                採用版を紐づけ
              </button>
              {resolvedProjectState.palette.settingDocTitle && (
                <button
                  type="button"
                  data-testid="semantic-setting-unlink-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    runLockedSync(
                      "setting-unlink",
                      () => {
                        semanticPaintActions.linkSettingDocument(null, null, projectId);
                        showStatus("設定資料との連携を解除しました（単独パレットとして継続）");
                      },
                      showAlert,
                    );
                  }}
                  onKeyDown={guardButtonKeyRepeat}
                  className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  解除
                </button>
              )}
            </div>
          </div>
        </div>
      </details>

      {/* レイヤー塗りリセット・状態通知 */}
      <div className="flex items-start justify-between gap-1 text-[10px]">
        <span
          id={statusNoticeId}
          data-testid="semantic-paint-status-notice"
          role={statusNotice?.tone ?? "status"}
          aria-live={statusNotice?.tone === "alert" ? "assertive" : "polite"}
          className={`min-w-0 flex-1 break-words ${
            statusNotice?.tone === "alert"
              ? "font-medium text-[var(--btn-danger-fg)]"
              : "text-[var(--text-secondary)]"
          }`}
        >
          {statusNotice?.text ??
            (activeSwatch
              ? `選択中: ${activeSwatch.group}・${activeSwatch.part} (${activeSwatch.hex})`
              : "色見本を選択してください")}
        </span>
        {layerId && (layerRegionCount > 0 || excludedRegions.length > 0) && (
          <button
            type="button"
            data-testid="semantic-paint-clear-layer-btn"
            disabled={disabled}
            onClick={() =>
              runLockedSync(
                "clear-layer",
                () => {
                  sliderDrafts.cancelActive(undefined, false);
                  semanticPaintActions.clearLayerPaint(layerId, projectId);
                  showStatus("この絵の部位塗りをクリアしました");
                },
                showAlert,
              )
            }
            onKeyDown={guardButtonKeyRepeat}
            className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-transparent px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>塗りを消去</span>
          </button>
        )}
      </div>

      {/* 5. 独自色指定レシピ・コピー貼付・2案（A/B）比較・3形式色指定表共有 */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="semantic-paint-copy-btn"
            onClick={handleCopySettings}
            onKeyDown={guardButtonKeyRepeat}
            className={COMPACT_BTN_CLASS}
          >
            <Copy className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">設定をコピー</span>
          </button>
          <button
            type="button"
            disabled={disabled || !clipboardParams}
            data-testid="semantic-paint-paste-btn"
            onClick={handlePasteSettings}
            onKeyDown={guardButtonKeyRepeat}
            className={COMPACT_BTN_CLASS}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">貼付</span>
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="semantic-paint-slot-a-save-btn"
            onClick={() => handleSaveSlot("A")}
            onKeyDown={guardButtonKeyRepeat}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">A記録</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="semantic-paint-slot-a-apply-btn"
            onClick={() => handleApplySlot("A")}
            onKeyDown={guardButtonKeyRepeat}
            className={activeSlot === "A" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">A案</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="semantic-paint-slot-b-save-btn"
            onClick={() => handleSaveSlot("B")}
            onKeyDown={guardButtonKeyRepeat}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">B記録</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="semantic-paint-slot-b-apply-btn"
            onClick={() => handleApplySlot("B")}
            onKeyDown={guardButtonKeyRepeat}
            className={activeSlot === "B" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">B案</span>
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            aria-expanded={recipesOpen}
            aria-controls={recipesDrawerId}
            data-testid="semantic-paint-recipes-toggle-btn"
            onClick={() => setRecipesOpen((prev) => !prev)}
            onKeyDown={guardButtonKeyRepeat}
            className={`flex-1 ${recipesOpen ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}`}
          >
            <Bookmark className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">レシピ ({allRecipes.length})</span>
            {recipesOpen ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
          <button
            type="button"
            aria-expanded={shareOpen}
            aria-controls={shareDrawerId}
            data-testid="semantic-paint-share-toggle-btn"
            onClick={() => setShareOpen((prev) => !prev)}
            onKeyDown={guardButtonKeyRepeat}
            className={`flex-1 ${shareOpen ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">共有</span>
            {shareOpen ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
          <span
            data-testid="semantic-paint-ab-diff-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium tabular-nums ${
              abDiffCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}
          </span>
        </div>

        {presetStore.warning && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="semantic-paint-store-warning"
            className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
          >
            {presetStore.warning}
          </div>
        )}
      </div>

      {recipesOpen && (
        <div
          id={recipesDrawerId}
          data-testid="semantic-paint-recipe-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center gap-1">
            <input
              id={recipeSearchId}
              type="text"
              value={recipeQuery}
              data-testid="semantic-paint-recipe-search-input"
              aria-label="レシピ検索"
              placeholder="レシピ名・メモ・部位を検索"
              onChange={(e) => setRecipeQuery(e.target.value)}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {recipeQuery && (
              <button
                type="button"
                aria-label="検索をクリア"
                data-testid="semantic-paint-recipe-search-clear-btn"
                onClick={() => setRecipeQuery("")}
                onKeyDown={guardButtonKeyRepeat}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div
            data-testid="semantic-paint-recipe-count"
            className="text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            表示 {filteredRecipes.length} / {allRecipes.length} 件（独自 {customCount}件）
          </div>

          <div
            data-testid="semantic-paint-recipe-list"
            className="max-h-48 space-y-1 overflow-y-auto pr-0.5"
          >
            {filteredRecipes.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                該当するレシピがありません。
              </div>
            ) : (
              (() => {
                const seenRecipes = new Map<string, number>();
                return filteredRecipes.map((recipe) => {
                  const occ = seenRecipes.get(recipe.id) ?? 0;
                  seenRecipes.set(recipe.id, occ + 1);
                  return (
                    <div
                      key={`${recipe.id}::${occ}`}
                      data-testid={`semantic-paint-recipe-row-${recipe.label}`}
                      className="flex min-w-0 items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={recipe.favorite}
                        aria-label={`${recipe.label}をお気に入りに切替`}
                        data-testid={`semantic-paint-recipe-fav-${recipe.label}`}
                        onClick={() => handleToggleFavorite(recipe.id)}
                        onKeyDown={guardButtonKeyRepeat}
                        className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                          recipe.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star
                          className="h-2.5 w-2.5"
                          fill={recipe.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid={`semantic-paint-recipe-apply-${recipe.label}`}
                        onClick={() =>
                          runLockedSync(
                            `apply-recipe-${recipe.id}`,
                            () => {
                              setActiveSlot(null);
                              if (applyRecipeParams(recipe.params)) {
                                showStatus(`「${recipe.label}」を適用しました`);
                              }
                            },
                            showAlert,
                          )
                        }
                        onKeyDown={guardButtonKeyRepeat}
                        className="min-w-0 flex-1 rounded-[2px] border border-transparent px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <div className="flex min-w-0 items-center gap-1">
                          <span
                            className={`truncate text-[10px] font-medium ${
                              disabled
                                ? "text-[var(--select-fg-disabled)]"
                                : "text-[var(--text-primary)]"
                            }`}
                          >
                            {recipe.label}
                          </span>
                          {recipe.isBuiltIn && (
                            <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-secondary)]">
                              既定
                            </span>
                          )}
                        </div>
                        <div
                          className={`truncate text-[10px] ${
                            disabled
                              ? "text-[var(--select-fg-disabled)]"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {formatSemanticPaintParamsSummary(recipe.params)}
                        </div>
                        {recipe.memo && (
                          <div
                            className={`truncate text-[10px] ${
                              disabled
                                ? "text-[var(--select-fg-disabled)]"
                                : "text-[var(--text-secondary)]"
                            }`}
                          >
                            {recipe.memo}
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={recipe.isBuiltIn}
                        aria-label={
                          recipe.isBuiltIn
                            ? `${recipe.label}は既定のため削除不可`
                            : `${recipe.label}を削除`
                        }
                        title={recipe.isBuiltIn ? "既定パレットは削除できません" : "削除"}
                        data-testid={`semantic-paint-recipe-delete-${recipe.label}`}
                        onClick={() => handleDeleteRecipe(recipe.id, recipe.label)}
                        onKeyDown={guardButtonKeyRepeat}
                        className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  );
                });
              })()
            )}
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <input
              id={recipeNameId}
              type="text"
              value={newRecipeName}
              aria-invalid={recipeNameInvalid}
              aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
              data-testid="semantic-paint-recipe-name-input"
              aria-label="保存するレシピ名"
              placeholder="新しいレシピ名（例: 第3話・雨天）"
              onChange={(e) => {
                setNewRecipeName(e.target.value);
                if (recipeNameInvalid) setRecipeNameInvalid(false);
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                recipeNameInvalid
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <input
              id={recipeMemoId}
              type="text"
              value={newRecipeMemo}
              aria-invalid={recipeMemoInvalid}
              aria-describedby={statusNotice?.tone === "alert" ? statusNoticeId : undefined}
              data-testid="semantic-paint-recipe-memo-input"
              aria-label="保存するレシピのメモ"
              placeholder="メモ（任意）"
              onChange={(e) => {
                setNewRecipeMemo(e.target.value);
                if (recipeMemoInvalid) setRecipeMemoInvalid(false);
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                recipeMemoInvalid
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <button
              type="button"
              data-testid="semantic-paint-recipe-save-btn"
              onClick={handleSaveRecipe}
              onKeyDown={guardButtonKeyRepeat}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>現在設定を保存</span>
            </button>
          </div>
        </div>
      )}

      {shareOpen && (
        <div
          id={shareDrawerId}
          data-testid="semantic-paint-share-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">色指定表・設定の共有</span>
            <span className="tabular-nums">独自 {customCount}件</span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {(["markdown", "csv", "json"] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                aria-pressed={exportFormat === fmt}
                data-testid={`semantic-paint-export-fmt-${fmt}`}
                onClick={() => setExportFormat(fmt)}
                onKeyDown={guardButtonKeyRepeat}
                className={exportFormat === fmt ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
              >
                {fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV" : "JSON"}
              </button>
            ))}
          </div>

          <pre
            data-testid="semantic-paint-export-preview"
            className="max-h-28 w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
          >
            {exportResult.ok ? exportResult.text : exportResult.error}
          </pre>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="semantic-paint-export-copy-btn"
              onClick={() => void handleCopyExport()}
              onKeyDown={guardButtonKeyRepeat}
              className={COMPACT_BTN_CLASS}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">コピー</span>
            </button>
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="semantic-paint-export-download-btn"
              onClick={handleDownloadExport}
              onKeyDown={guardButtonKeyRepeat}
              className={COMPACT_BTN_CLASS}
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">書き出し</span>
            </button>
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <label
                htmlFor={importPolicyId}
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id={importPolicyId}
                data-testid="semantic-paint-import-policy-select"
                value={conflictPolicy}
                onChange={(e) =>
                  setConflictPolicy(e.target.value as SemanticPaintImportConflictPolicy)
                }
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
              <button
                type="button"
                data-testid="semantic-paint-import-file-btn"
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={guardButtonKeyRepeat}
                className={`${COMPACT_BTN_CLASS} shrink-0 px-1.5`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>読込</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleFileChange}
              />
            </div>

            <textarea
              id={importTextareaId}
              rows={3}
              value={importText}
              aria-invalid={importInvalid}
              aria-describedby={shareNotice ? shareNoticeId : undefined}
              data-testid="semantic-paint-import-textarea"
              aria-label="取り込む設定データ"
              placeholder="JSON形式のレシピデータを貼り付け"
              onChange={(e) => {
                setImportText(e.target.value);
                if (importInvalid) setImportInvalid(false);
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              className={`w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                importInvalid
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />

            <button
              type="button"
              data-testid="semantic-paint-import-apply-btn"
              onClick={handleImportJson}
              onKeyDown={guardButtonKeyRepeat}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>取り込み</span>
            </button>
          </div>

          {shareNotice && (
            <div
              id={shareNoticeId}
              role={shareNotice.kind === "error" ? "alert" : "status"}
              aria-live={shareNotice.kind === "error" ? "assertive" : "polite"}
              data-testid="semantic-paint-share-notice"
              className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                shareNotice.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              }`}
            >
              {shareNotice.text}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
