import {
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  Copy,
  Download,
  FileJson,
  Lock,
  Maximize2,
  Redo2,
  Search,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
  createLifoSubEditorStack,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent, normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { LayerTransformDto, ProjectSnapshotDto_Serialize } from "../../generated/bindings";
import {
  type AnchorGridArrowState,
  CANVAS_FILL_MODE_OPTIONS,
  CANVAS_SCALE_SHORTCUTS,
  CANVAS_SOLID_QUICK_SWATCHES,
  type CanvasAnchor,
  type CanvasExtensionFillMode,
  type CanvasResizePlan,
  type CanvasSizePreset,
  clampCanvasDimension,
  computeAnchorGridDirectionArrows,
  computeCanvasResizePlan,
  computeScaledCanvasDimensions,
  computeShiftedLayerTransform,
  DEFAULT_BLUR_FIT_RADIUS_PX,
  DEFAULT_CANVAS_FILL_HEX,
  findMatchingCanvasSizePreset,
  formatCanvasAspectRatio,
  getCanvasAnchorFactors,
  getCanvasAnchorMeta,
  MAX_CANVAS_SIZE_PX,
  MIN_CANVAS_SIZE_PX,
  normalizeCanvasFillHex,
  PHOTO_CANVAS_SIZE_PRESETS,
} from "./canvasSizeEngine";
import {
  CANVAS_SIZE_HISTORY_MAX,
  type CanvasSizeCustomSpec,
  type CanvasSizeDraftState,
  type CanvasSizeHistoryState,
  type CanvasSizeImportConflictPolicy,
  type CanvasSizeSnapshot,
  computeCanvasSizeDiff,
  createCanvasSizeHistory,
  createCanvasSizeSpec,
  filterCanvasSizeSpecs,
  formatCanvasSizePackJson,
  formatCanvasSizePlanCsv,
  formatCanvasSizePlanMarkdown,
  getFillModeLabel,
  importCanvasSizePackJson,
  loadCanvasSizeSpecs,
  pushCanvasSizeHistory,
  redoCanvasSizeHistory,
  removeCanvasSizeSpec,
  saveCanvasSizeSpecs,
  toggleCanvasSizeSpecFavorite,
  undoCanvasSizeHistory,
} from "./canvasSizePresetStore";
import { executeSetLayerTransform } from "./photoLayerCommands";
import {
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerTransform,
  resolveProjectCanvasExtensionFill,
} from "./photoProStore";

export interface ApplyCanvasResizeResult {
  readonly plan: CanvasResizePlan;
  readonly shiftedLayerCount: number;
}

export async function executeApplyCanvasResize(
  studio: StudioStateController,
  project: ProjectSnapshotDto_Serialize | null,
  plan: CanvasResizePlan,
  options?: {
    onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  },
): Promise<ApplyCanvasResizeResult> {
  if (!project) {
    return { plan, shiftedLayerCount: 0 };
  }

  const proState = getPhotoProState();
  const layersToShift = project.layers.filter((layer) => !layer.locked);
  const precomputedTransforms = layersToShift.map((layer) => ({
    layer,
    nextTransform: computeShiftedLayerTransform(
      resolveEffectiveLayerTransform(layer, proState),
      plan.offsetX,
      plan.offsetY,
    ),
  }));

  if (studio.updateProjectSettings) {
    await studio.updateProjectSettings({
      width: plan.targetWidth,
      height: plan.targetHeight,
      fps: project.canvas.fps || 30,
      ...(plan.fillMode === "solid" ? { backgroundHex: plan.fillHex } : {}),
    });
  }

  photoProActions.setProjectCanvasExtensionFill(project.id, {
    mode: plan.fillMode,
    fillHex: plan.fillHex,
    blurRadiusPx: DEFAULT_BLUR_FIT_RADIUS_PX,
  });

  let shiftedLayerCount = 0;
  if (plan.offsetX !== 0 || plan.offsetY !== 0) {
    for (const item of precomputedTransforms) {
      await executeSetLayerTransform(
        studio,
        item.layer,
        item.nextTransform,
        options?.onSetLayerTransform,
      );
      shiftedLayerCount += 1;
    }
  }

  return { plan, shiftedLayerCount };
}

export interface CanvasSizeModalProps {
  open: boolean;
  studio: StudioStateController;
  project: ProjectSnapshotDto_Serialize | null;
  onClose: () => void;
  onApply?: (plan: CanvasResizePlan) => void | Promise<void>;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  initialAnchor?: CanvasAnchor;
  initialFillMode?: CanvasExtensionFillMode;
  initialRelativeMode?: boolean;
}

export function isCanvasSizeChangeNoop(params: {
  readonly plan: CanvasResizePlan;
  readonly savedFillMode: CanvasExtensionFillMode;
  readonly savedFillHex: string;
}): boolean {
  if (!params.plan.isUnchanged) return false;
  if (params.plan.fillMode !== params.savedFillMode) return false;
  if (params.plan.fillMode !== "solid") return true;
  return (
    normalizeCanvasFillHex(params.plan.fillHex, DEFAULT_CANVAS_FILL_HEX) ===
    normalizeCanvasFillHex(params.savedFillHex, DEFAULT_CANVAS_FILL_HEX)
  );
}

function renderAnchorCellGlyph(cell: AnchorGridArrowState) {
  if (cell.isAnchor) {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 rounded-[2px] bg-[var(--accent-focus)] ring-2 ring-[var(--accent-tint)]"
      />
    );
  }
  if (cell.kind === "none" || (cell.dx === 0 && cell.dy === 0)) {
    return <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--border-default)]" />;
  }
  const angleDeg = (Math.atan2(cell.dy, cell.dx) * 180) / Math.PI;
  const strokeClass =
    cell.kind === "shrink" ? "text-[var(--tone-amber-fg)]" : "text-[var(--text-secondary)]";
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`h-3.5 w-3.5 ${strokeClass}`}
      style={{ transform: `rotate(${angleDeg}deg)` }}
    >
      <path
        d="M2.5 8h10M9 4.5 12.5 8 9 11.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function formatSignedPx(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

type ShareExportFormat = "markdown" | "csv" | "json";

const MAX_CANVAS_LABEL_BYTES = 180;
const MAX_CANVAS_MEMO_BYTES = 600;
const MAX_CANVAS_QUERY_BYTES = 240;
const MAX_CANVAS_IMPORT_BYTES = 512 * 1024;
const MAX_CANVAS_JSON_DEPTH = 32;
const STRICT_NUMBER_TEXT_RE = /^[+-]?\d+(?:\.\d+)?$/;
const UTF8_ENCODER = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

interface PendingCanvasRevokeEntry {
  url: string;
  timer: ReturnType<typeof setTimeout>;
}

function getUtf8ByteLength(text: string): number {
  if (UTF8_ENCODER) return UTF8_ENCODER.encode(text).byteLength;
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

function hasForbiddenControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function validateSingleLineText(
  raw: string,
  fieldLabel: string,
  maxBytes: number,
  options?: { allowEmpty?: boolean },
): { ok: true; value: string } | { ok: false; error: string } {
  if (hasForbiddenControlChar(raw)) {
    return { ok: false, error: `${fieldLabel}に制御文字を含めることはできません。` };
  }
  if (getUtf8ByteLength(raw) > maxBytes) {
    return {
      ok: false,
      error: `${fieldLabel}は UTF-8 で ${maxBytes} バイト以内で入力してください。`,
    };
  }
  if (!options?.allowEmpty && raw.trim().length === 0) {
    return { ok: false, error: `${fieldLabel}を入力してください。` };
  }
  return { ok: true, value: raw };
}

function parseStrictBoundedInteger(
  rawText: string,
  fieldLabel: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = normalizeNumericDraftText(rawText);
  if (normalized.length === 0) {
    return { ok: false, error: `${fieldLabel}を入力してください。` };
  }
  if (!STRICT_NUMBER_TEXT_RE.test(normalized)) {
    return { ok: false, error: `${fieldLabel}には有効な整数を入力してください。` };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `${fieldLabel}には有限の数値を入力してください。` };
  }
  if (parsed < min || parsed > max) {
    return { ok: false, error: `${fieldLabel}は ${min}〜${max} px の範囲で入力してください。` };
  }
  if (!Number.isInteger(parsed)) {
    return { ok: false, error: `${fieldLabel}は小数を含まない整数で入力してください。` };
  }
  return { ok: true, value: parsed };
}

function validateJsonImportText(raw: string): { ok: true } | { ok: false; error: string } {
  if (!raw.trim()) {
    return { ok: false, error: "取り込むJSONデータを入力または選択してください。" };
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "先頭のBOM文字を除去したJSONを入力してください。" };
  }
  if (getUtf8ByteLength(raw) > MAX_CANVAS_IMPORT_BYTES) {
    return {
      ok: false,
      error: `JSONデータが上限（${MAX_CANVAS_IMPORT_BYTES / 1024} KB）を超えています。`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "JSONの形式が破損しているため取り込めませんでした。" };
  }
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { value, depth } = current;
    if (depth > MAX_CANVAS_JSON_DEPTH) {
      return { ok: false, error: "JSONの入れ子が深すぎるため取り込めませんでした。" };
    }
    if (typeof value === "string") {
      if (hasForbiddenControlChar(value)) {
        return {
          ok: false,
          error: "JSON内の文字列に制御文字が含まれているため取り込めませんでした。",
        };
      }
      continue;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (hasForbiddenControlChar(k)) {
          return {
            ok: false,
            error: "JSONのキーに制御文字が含まれているため取り込めませんでした。",
          };
        }
        stack.push({ value: v, depth: depth + 1 });
      }
    }
  }
  return { ok: true };
}

function isAllowedJsonFile(file: File): { ok: true } | { ok: false; error: string } {
  const lowerName = file.name.trim().toLowerCase();
  if (!lowerName.endsWith(".json")) {
    return { ok: false, error: "拡張子が .json のファイルを選択してください。" };
  }
  const mime = (file.type || "").split(";")[0].trim().toLowerCase();
  if (
    mime.length > 0 &&
    mime !== "application/json" &&
    mime !== "text/json" &&
    !(mime.startsWith("application/") && mime.endsWith("+json"))
  ) {
    return { ok: false, error: "JSON形式（application/json）のファイルを選択してください。" };
  }
  if (file.size <= 0) {
    return { ok: false, error: "空のファイル（0バイト）は読み込めません。" };
  }
  if (file.size > MAX_CANVAS_IMPORT_BYTES) {
    return {
      ok: false,
      error: `ファイルサイズが上限（${MAX_CANVAS_IMPORT_BYTES / 1024} KB）を超えています。`,
    };
  }
  return { ok: true };
}

function createUniqueKeyTracker(): (rawKey: string) => string {
  const counts = new Map<string, number>();
  return (rawKey: string) => {
    const seen = counts.get(rawKey) ?? 0;
    counts.set(rawKey, seen + 1);
    return seen === 0 ? rawKey : `${rawKey}__dup${seen}`;
  };
}

function triggerTextDownload(
  content: string,
  filename: string,
  mimeType: string,
  pendingRevokes: Set<PendingCanvasRevokeEntry>,
): { ok: true } | { ok: false; error: string } {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function" ||
    typeof URL.revokeObjectURL !== "function"
  ) {
    return { ok: false, error: "この環境ではファイルダウンロードを利用できません。" };
  }
  let url: string | null = null;
  let link: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([content], { type: mimeType });
    url = URL.createObjectURL(blob);
    link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    const urlToRevoke = url;
    const entry: PendingCanvasRevokeEntry = {
      url: urlToRevoke,
      timer: setTimeout(() => {
        pendingRevokes.delete(entry);
        try {
          URL.revokeObjectURL(urlToRevoke);
        } catch {
          // Ignore revoke failures on detached blobs
        }
      }, 1500),
    };
    pendingRevokes.add(entry);
    url = null;
    return { ok: true };
  } catch {
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore cleanup failures
      }
    }
    return { ok: false, error: "ファイルのダウンロードを開始できませんでした。" };
  } finally {
    if (link?.parentNode) {
      link.parentNode.removeChild(link);
    }
  }
}

function makeInitialDraft(params: {
  currentWidth: number;
  currentHeight: number;
  anchor: CanvasAnchor;
  fillMode: CanvasExtensionFillMode;
  fillHex: string;
  relativeMode: boolean;
}): CanvasSizeDraftState {
  return {
    relativeMode: params.relativeMode,
    targetWidth: params.currentWidth,
    targetHeight: params.currentHeight,
    deltaW: 0,
    deltaH: 0,
    aspectLocked: false,
    anchor: params.anchor,
    fillMode: params.fillMode,
    fillHex: params.fillHex,
  };
}

export function CanvasSizeModal({
  open,
  studio,
  project,
  onClose,
  onApply,
  onSetLayerTransform,
  initialAnchor = "center",
  initialFillMode,
  initialRelativeMode = false,
}: CanvasSizeModalProps) {
  const currentWidth = clampCanvasDimension(project?.canvas.width ?? 1920, 1920);
  const currentHeight = clampCanvasDimension(project?.canvas.height ?? 1080, 1080);
  const existingFillConfig = resolveProjectCanvasExtensionFill(getPhotoProState(), project?.id);
  const defaultFillMode: CanvasExtensionFillMode =
    initialFillMode ?? existingFillConfig?.mode ?? "solid";
  const defaultFillHex = normalizeCanvasFillHex(
    existingFillConfig?.fillHex ?? project?.canvas.backgroundHex,
    DEFAULT_CANVAS_FILL_HEX,
  );

  const [relativeMode, setRelativeMode] = useState<boolean>(initialRelativeMode);
  const [targetWidth, setTargetWidth] = useState<number>(currentWidth);
  const [targetHeight, setTargetHeight] = useState<number>(currentHeight);
  const [deltaW, setDeltaW] = useState<number>(0);
  const [deltaH, setDeltaH] = useState<number>(0);
  const [widthInputText, setWidthInputText] = useState<string>(String(currentWidth));
  const [heightInputText, setHeightInputText] = useState<string>(String(currentHeight));
  const [deltaWInputText, setDeltaWInputText] = useState<string>("0");
  const [deltaHInputText, setDeltaHInputText] = useState<string>("0");
  const [dimensionError, setDimensionError] = useState<string | null>(null);
  const [aspectLocked, setAspectLocked] = useState<boolean>(false);
  const [lockedRatio, setLockedRatio] = useState<number>(
    () => currentWidth / Math.max(1, currentHeight),
  );
  const [anchor, setAnchor] = useState<CanvasAnchor>(initialAnchor);
  const [fillMode, setFillMode] = useState<CanvasExtensionFillMode>(defaultFillMode);
  const [fillHex, setFillHex] = useState<string>(defaultFillHex);
  const [busy, setBusy] = useState<boolean>(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const scopeEpochRef = useRef(0);
  const applyRunIdRef = useRef(0);
  const copyRunIdRef = useRef(0);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileReadRunIdRef = useRef(0);
  const activeFileReaderRef = useRef<FileReader | null>(null);
  const pendingRevokesRef = useRef<Set<PendingCanvasRevokeEntry>>(new Set());
  const actionLockRef = useRef<Set<string>>(new Set());
  const escapeKeyHeldRef = useRef(false);
  const suppressDimensionBlurRef = useRef(false);
  const drawerStackRef = useRef(createLifoSubEditorStack<"specs" | "share">());
  const backdropMouseDownRef = useRef(false);
  const [customPresets, setCustomPresets] = useState<CanvasSizeCustomSpec[]>(
    () => loadCanvasSizeSpecs().specs,
  );
  const [storageNotice, setStorageNotice] = useState<string | null>(() => {
    const loaded = loadCanvasSizeSpecs();
    if (loaded.storageCorrupt) {
      return "保存されていた独自規格データが破損していたため、初期状態で読み込みました。";
    }
    if (loaded.recoveredCorruptCount > 0) {
      return `破損・範囲外の独自規格 ${loaded.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });
  const [customPresetName, setCustomPresetName] = useState<string>("");
  const [customPresetMemo, setCustomPresetMemo] = useState<string>("");
  const [customPresetError, setCustomPresetError] = useState<string | null>(null);
  const [customPresetNameInvalid, setCustomPresetNameInvalid] = useState<boolean>(false);
  const [customPresetMemoInvalid, setCustomPresetMemoInvalid] = useState<boolean>(false);
  const [specsDrawerOpen, setSpecsDrawerOpen] = useState<boolean>(false);
  const [specsQuery, setSpecsQuery] = useState<string>("");
  const [specsQueryError, setSpecsQueryError] = useState<string | null>(null);
  const [effectiveSpecsQuery, setEffectiveSpecsQuery] = useState<string>("");
  const [shareDrawerOpen, setShareDrawerOpen] = useState<boolean>(false);
  const [shareFormat, setShareFormat] = useState<ShareExportFormat>("markdown");
  const [conflictPolicy, setConflictPolicy] = useState<CanvasSizeImportConflictPolicy>("skip");
  const [importText, setImportText] = useState<string>("");
  const [shareNotice, setShareNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [snapshotA, setSnapshotA] = useState<CanvasSizeSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<CanvasSizeSnapshot | null>(null);
  const [history, setHistory] = useState<CanvasSizeHistoryState>(() =>
    createCanvasSizeHistory(
      makeInitialDraft({
        currentWidth,
        currentHeight,
        anchor: initialAnchor,
        fillMode: defaultFillMode,
        fillHex: defaultFillHex,
        relativeMode: initialRelativeMode,
      }),
    ),
  );
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const abortActiveFileReader = () => {
    fileReadRunIdRef.current += 1;
    const reader = activeFileReaderRef.current;
    activeFileReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on finished readers
      }
    }
  };

  const clearCopyResetTimer = () => {
    if (copyResetTimerRef.current !== null) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
  };

  const runWithSyncLock = (key: string, action: () => void) => {
    if (actionLockRef.current.has(key)) return;
    actionLockRef.current.add(key);
    try {
      action();
    } finally {
      queueMicrotask(() => {
        actionLockRef.current.delete(key);
      });
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    const revokes = pendingRevokesRef.current;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      copyRunIdRef.current += 1;
      fileReadRunIdRef.current += 1;
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      const reader = activeFileReaderRef.current;
      activeFileReaderRef.current = null;
      if (reader) {
        try {
          reader.abort();
        } catch {
          // Ignore abort errors on unmount
        }
      }
      escapeKeyHeldRef.current = false;
      for (const entry of revokes) {
        clearTimeout(entry.timer);
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // Ignore revoke failures on unmount
        }
      }
      revokes.clear();
    };
  }, []);

  const scopeKey = `${open ? "open" : "closed"}:${project?.id ?? ""}`;
  useEffect(() => {
    if (!scopeKey) return;
    scopeEpochRef.current += 1;
    copyRunIdRef.current += 1;
    fileReadRunIdRef.current += 1;
    if (copyResetTimerRef.current !== null) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    const reader = activeFileReaderRef.current;
    activeFileReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on scope switch
      }
    }
    escapeKeyHeldRef.current = false;
    suppressDimensionBlurRef.current = false;
    actionLockRef.current.clear();
    drawerStackRef.current.clear();
    busyRef.current = false;
    setBusy(false);
    setApplyError(null);
    setDimensionError(null);
    setCustomPresetName("");
    setCustomPresetMemo("");
    setCustomPresetError(null);
    setCustomPresetNameInvalid(false);
    setCustomPresetMemoInvalid(false);
    setSpecsDrawerOpen(false);
    setSpecsQuery("");
    setSpecsQueryError(null);
    setEffectiveSpecsQuery("");
    setShareDrawerOpen(false);
    setImportText("");
    setShareNotice(null);
    backdropGuardRef.current.reset();
  }, [scopeKey]);

  useEffect(() => {
    if (!open || busyRef.current) return;
    const saved = resolveProjectCanvasExtensionFill(getPhotoProState(), project?.id);
    const resolvedFillMode = initialFillMode ?? saved?.mode ?? "solid";
    const resolvedFillHex = normalizeCanvasFillHex(
      saved?.fillHex ?? project?.canvas.backgroundHex,
      DEFAULT_CANVAS_FILL_HEX,
    );
    setRelativeMode(initialRelativeMode);
    setTargetWidth(currentWidth);
    setTargetHeight(currentHeight);
    setDeltaW(0);
    setDeltaH(0);
    setWidthInputText(String(currentWidth));
    setHeightInputText(String(currentHeight));
    setDeltaWInputText("0");
    setDeltaHInputText("0");
    setDimensionError(null);
    setAspectLocked(false);
    setLockedRatio(currentWidth / Math.max(1, currentHeight));
    setAnchor(initialAnchor);
    setFillMode(resolvedFillMode);
    setFillHex(resolvedFillHex);
    setHistory(
      createCanvasSizeHistory(
        makeInitialDraft({
          currentWidth,
          currentHeight,
          anchor: initialAnchor,
          fillMode: resolvedFillMode,
          fillHex: resolvedFillHex,
          relativeMode: initialRelativeMode,
        }),
      ),
    );
    setSnapshotA(null);
    setSnapshotB(null);
    const loaded = loadCanvasSizeSpecs();
    setCustomPresets(loaded.specs);
    if (loaded.storageCorrupt) {
      setStorageNotice(
        "保存されていた独自規格データが破損していたため、初期状態で読み込みました。",
      );
    } else if (loaded.recoveredCorruptCount > 0) {
      setStorageNotice(
        `破損・範囲外の独自規格 ${loaded.recoveredCorruptCount} 件を除外して復旧しました。`,
      );
    } else {
      setStorageNotice(null);
    }
    setCustomPresetName("");
    setCustomPresetMemo("");
    setCustomPresetError(null);
    setCustomPresetNameInvalid(false);
    setCustomPresetMemoInvalid(false);
  }, [
    open,
    project?.id,
    project?.canvas.backgroundHex,
    currentWidth,
    currentHeight,
    initialAnchor,
    initialFillMode,
    initialRelativeMode,
  ]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () => busyRef.current,
      onClose: () => {
        if (!busyRef.current) onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  const targetWidthRef = useRef(targetWidth);
  targetWidthRef.current = targetWidth;
  const targetHeightRef = useRef(targetHeight);
  targetHeightRef.current = targetHeight;
  const deltaWRef = useRef(deltaW);
  deltaWRef.current = deltaW;
  const deltaHRef = useRef(deltaH);
  deltaHRef.current = deltaH;

  // Clear Escape hold latch on capture keyup / window blur / visibilitychange(hidden)
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeKeyHeldRef.current = false;
      }
    };
    const onBlur = () => {
      escapeKeyHeldRef.current = false;
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        escapeKeyHeldRef.current = false;
      }
    };
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      escapeKeyHeldRef.current = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current || escapeKeyHeldRef.current) return;
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      const activeTestId =
        activeEl instanceof HTMLElement ? activeEl.getAttribute("data-testid") : null;
      if (
        activeTestId === "canvas-size-width-input" ||
        activeTestId === "canvas-size-height-input" ||
        activeTestId === "canvas-size-delta-width" ||
        activeTestId === "canvas-size-delta-height"
      ) {
        suppressDimensionBlurRef.current = true;
        setWidthInputText(String(targetWidthRef.current));
        setHeightInputText(String(targetHeightRef.current));
        setDeltaWInputText(String(deltaWRef.current));
        setDeltaHInputText(String(deltaHRef.current));
        setDimensionError(null);
      }
      if (blurFocusedTextEntryInModal(dialogRef.current)) return;
      const latestDrawer = drawerStackRef.current.popLatest();
      if (latestDrawer === "specs") {
        setSpecsDrawerOpen(false);
        return;
      }
      if (latestDrawer === "share") {
        setShareDrawerOpen(false);
        return;
      }
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    const guard = backdropGuardRef.current;
    return () => {
      guard.reset();
    };
  }, []);

  const plan = useMemo(
    () =>
      computeCanvasResizePlan({
        currentWidth,
        currentHeight,
        targetWidth,
        targetHeight,
        anchor,
        relativeMode,
        deltaW,
        deltaH,
        fillMode,
        fillHex,
      }),
    [
      currentWidth,
      currentHeight,
      targetWidth,
      targetHeight,
      anchor,
      relativeMode,
      deltaW,
      deltaH,
      fillMode,
      fillHex,
    ],
  );

  const anchorArrows = useMemo(
    () => computeAnchorGridDirectionArrows(anchor, plan.deltaWidth, plan.deltaHeight),
    [anchor, plan.deltaWidth, plan.deltaHeight],
  );

  const activePreset = useMemo(
    () => findMatchingCanvasSizePreset(plan.targetWidth, plan.targetHeight),
    [plan.targetWidth, plan.targetHeight],
  );

  const filteredSpecs = useMemo(
    () => filterCanvasSizeSpecs(customPresets, effectiveSpecsQuery),
    [customPresets, effectiveSpecsQuery],
  );

  const abDiff = useMemo(() => computeCanvasSizeDiff(snapshotA, snapshotB), [snapshotA, snapshotB]);

  const sharePreview = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatCanvasSizePlanMarkdown(plan, customPresets);
    }
    if (shareFormat === "csv") {
      return formatCanvasSizePlanCsv(plan, customPresets);
    }
    const packed = formatCanvasSizePackJson(customPresets);
    return packed.ok ? packed.json : (packed.error ?? "");
  }, [shareFormat, plan, customPresets]);

  const savedFillMode: CanvasExtensionFillMode = existingFillConfig?.mode ?? "solid";
  const savedFillHex = normalizeCanvasFillHex(
    existingFillConfig?.fillHex ?? project?.canvas.backgroundHex,
    DEFAULT_CANVAS_FILL_HEX,
  );
  const isNoopApply = isCanvasSizeChangeNoop({
    plan,
    savedFillMode,
    savedFillHex,
  });

  if (!open) {
    return null;
  }

  const anchorMeta = getCanvasAnchorMeta(anchor);
  const { ax, ay } = getCanvasAnchorFactors(anchor);
  const unlockedLayerCount = (project?.layers ?? []).filter((layer) => !layer.locked).length;
  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const currentDraft = (): CanvasSizeDraftState => ({
    relativeMode,
    targetWidth,
    targetHeight,
    deltaW,
    deltaH,
    aspectLocked,
    anchor,
    fillMode,
    fillHex,
  });

  const applyDraftWithoutHistory = (draft: CanvasSizeDraftState) => {
    setRelativeMode(draft.relativeMode);
    setTargetWidth(draft.targetWidth);
    setTargetHeight(draft.targetHeight);
    setDeltaW(draft.deltaW);
    setDeltaH(draft.deltaH);
    setWidthInputText(String(draft.targetWidth));
    setHeightInputText(String(draft.targetHeight));
    setDeltaWInputText(String(draft.deltaW));
    setDeltaHInputText(String(draft.deltaH));
    setDimensionError(null);
    setAspectLocked(draft.aspectLocked);
    setAnchor(draft.anchor);
    setFillMode(draft.fillMode);
    setFillHex(draft.fillHex);
    setLockedRatio(draft.targetWidth / Math.max(1, draft.targetHeight));
  };

  const commitDraftPatch = (patch: Partial<CanvasSizeDraftState>) => {
    if (busyRef.current) return;
    const nextDraft: CanvasSizeDraftState = { ...currentDraft(), ...patch };
    applyDraftWithoutHistory(nextDraft);
    setHistory((prev) => pushCanvasSizeHistory(prev, nextDraft));
  };

  const handleUndo = () => {
    if (busyRef.current || !canUndo) return;
    runWithSyncLock("undo", () => {
      const nextHistory = undoCanvasSizeHistory(history);
      const entry = nextHistory.entries[nextHistory.index];
      if (!entry) return;
      setHistory(nextHistory);
      applyDraftWithoutHistory(entry);
    });
  };

  const handleRedo = () => {
    if (busyRef.current || !canRedo) return;
    runWithSyncLock("redo", () => {
      const nextHistory = redoCanvasSizeHistory(history);
      const entry = nextHistory.entries[nextHistory.index];
      if (!entry) return;
      setHistory(nextHistory);
      applyDraftWithoutHistory(entry);
    });
  };

  const captureSnapshot = (): CanvasSizeSnapshot => ({
    width: plan.targetWidth,
    height: plan.targetHeight,
    relativeMode,
    deltaW: plan.deltaWidth,
    deltaH: plan.deltaHeight,
    aspectLocked,
    anchor,
    fillMode,
    fillHex: plan.fillHex,
  });

  const handleApplySnapshot = (snap: CanvasSizeSnapshot | null) => {
    if (busyRef.current || !snap) return;
    runWithSyncLock("apply-snap", () => {
      commitDraftPatch({
        relativeMode: false,
        targetWidth: snap.width,
        targetHeight: snap.height,
        deltaW: snap.width - currentWidth,
        deltaH: snap.height - currentHeight,
        aspectLocked: snap.aspectLocked,
        anchor: snap.anchor,
        fillMode: snap.fillMode,
        fillHex: snap.fillHex,
      });
    });
  };

  const handleSelectPreset = (preset: Pick<CanvasSizePreset, "width" | "height">) => {
    if (busyRef.current) return;
    runWithSyncLock(`preset:${preset.width}x${preset.height}`, () => {
      commitDraftPatch({
        relativeMode: false,
        targetWidth: preset.width,
        targetHeight: preset.height,
        deltaW: preset.width - currentWidth,
        deltaH: preset.height - currentHeight,
      });
    });
  };

  const handleApplyCustomSpec = (spec: CanvasSizeCustomSpec) => {
    if (busyRef.current) return;
    runWithSyncLock(`spec:${spec.id}`, () => {
      if (spec.hasExtendedSpec) {
        commitDraftPatch({
          relativeMode: false,
          targetWidth: spec.width,
          targetHeight: spec.height,
          deltaW: spec.width - currentWidth,
          deltaH: spec.height - currentHeight,
          anchor: spec.anchor,
          fillMode: spec.fillMode,
          fillHex: spec.fillHex,
        });
      } else {
        commitDraftPatch({
          relativeMode: false,
          targetWidth: spec.width,
          targetHeight: spec.height,
          deltaW: spec.width - currentWidth,
          deltaH: spec.height - currentHeight,
        });
      }
    });
  };

  const handleApplyScaleShortcut = (scalePct: number) => {
    if (busyRef.current) return;
    runWithSyncLock(`scale:${scalePct}`, () => {
      const scaled = computeScaledCanvasDimensions(currentWidth, currentHeight, scalePct);
      commitDraftPatch({
        relativeMode: false,
        targetWidth: scaled.width,
        targetHeight: scaled.height,
        deltaW: scaled.width - currentWidth,
        deltaH: scaled.height - currentHeight,
      });
    });
  };

  const handleSaveCustomPreset = () => {
    if (busyRef.current) return;
    runWithSyncLock("save-spec", () => {
      const nameCheck = validateSingleLineText(customPresetName, "規格名", MAX_CANVAS_LABEL_BYTES);
      if (!nameCheck.ok) {
        setCustomPresetNameInvalid(true);
        setCustomPresetError(nameCheck.error);
        return;
      }
      setCustomPresetNameInvalid(false);
      const memoCheck = validateSingleLineText(
        customPresetMemo,
        "用途メモ",
        MAX_CANVAS_MEMO_BYTES,
        {
          allowEmpty: true,
        },
      );
      if (!memoCheck.ok) {
        setCustomPresetMemoInvalid(true);
        setCustomPresetError(memoCheck.error);
        return;
      }
      setCustomPresetMemoInvalid(false);
      const result = createCanvasSizeSpec(
        {
          label: nameCheck.value,
          memo: memoCheck.value,
          width: plan.targetWidth,
          height: plan.targetHeight,
          anchor,
          fillMode,
          fillHex: plan.fillHex,
        },
        customPresets,
      );
      if (!result.ok) {
        setCustomPresetNameInvalid(true);
        setCustomPresetError(result.error);
        return;
      }
      setCustomPresets(result.nextSpecs);
      saveCanvasSizeSpecs(result.nextSpecs);
      setCustomPresetName("");
      setCustomPresetMemo("");
      setCustomPresetNameInvalid(false);
      setCustomPresetMemoInvalid(false);
      setCustomPresetError(null);
    });
  };

  const handleToggleFavoriteSpec = (specId: string) => {
    if (busyRef.current) return;
    runWithSyncLock(`fav-spec:${specId}`, () => {
      const next = toggleCanvasSizeSpecFavorite(customPresets, specId);
      setCustomPresets(next);
      saveCanvasSizeSpecs(next);
    });
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    if (busyRef.current) return;
    runWithSyncLock(`del-spec:${presetId}`, () => {
      const next = removeCanvasSizeSpec(customPresets, presetId);
      setCustomPresets(next);
      saveCanvasSizeSpecs(next);
    });
  };

  const handleCopySharePreview = async () => {
    if (busyRef.current) return;
    clearCopyResetTimer();
    const epoch = scopeEpochRef.current;
    const runId = copyRunIdRef.current + 1;
    copyRunIdRef.current = runId;
    const isCurrentCopy = () =>
      mountedRef.current &&
      openRef.current &&
      scopeEpochRef.current === epoch &&
      copyRunIdRef.current === runId;

    if (shareFormat === "json" && customPresets.length === 0) {
      setShareNotice({
        kind: "error",
        text: "保存済みの独自規格が0件のためJSONコピーはできません。",
      });
      return;
    }
    setShareNotice(null);
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setShareNotice({
        kind: "error",
        text: "クリップボードへアクセスできません。プレビュー欄から手動でコピーしてください。",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(sharePreview);
      if (!isCurrentCopy()) return;
      setShareNotice({ kind: "ok", text: "プレビュー内容をコピーしました。" });
      copyResetTimerRef.current = setTimeout(() => {
        if (!isCurrentCopy()) return;
        setShareNotice((prev) => (prev?.text === "プレビュー内容をコピーしました。" ? null : prev));
        copyResetTimerRef.current = null;
      }, 3000);
    } catch {
      if (!isCurrentCopy()) return;
      setShareNotice({
        kind: "error",
        text: "クリップボードへのコピーに失敗しました。プレビュー欄から手動でコピーしてください。",
      });
    }
  };

  const handleDownloadSharePreview = () => {
    if (busyRef.current) return;
    runWithSyncLock("download-share", () => {
      clearCopyResetTimer();
      if (shareFormat === "markdown") {
        const md = formatCanvasSizePlanMarkdown(plan, customPresets);
        const dl = triggerTextDownload(
          md,
          "canvas-size-spec.md",
          "text/markdown;charset=utf-8",
          pendingRevokesRef.current,
        );
        setShareNotice(
          dl.ok
            ? { kind: "ok", text: "仕様書（Markdown）を書き出しました。" }
            : { kind: "error", text: dl.error },
        );
        return;
      }
      if (shareFormat === "csv") {
        const csv = formatCanvasSizePlanCsv(plan, customPresets);
        const dl = triggerTextDownload(
          csv,
          "canvas-size-spec.csv",
          "text/csv;charset=utf-8",
          pendingRevokesRef.current,
        );
        setShareNotice(
          dl.ok
            ? { kind: "ok", text: "仕様書（CSV）を書き出しました。" }
            : { kind: "error", text: dl.error },
        );
        return;
      }
      const packed = formatCanvasSizePackJson(customPresets);
      if (!packed.ok) {
        setShareNotice({
          kind: "error",
          text: packed.error ?? "保存済みの独自規格が0件のためJSON書き出しはできません。",
        });
        return;
      }
      const dl = triggerTextDownload(
        packed.json,
        "canvas-size-pack.json",
        "application/json;charset=utf-8",
        pendingRevokesRef.current,
      );
      setShareNotice(
        dl.ok
          ? { kind: "ok", text: "独自規格パック（JSON）を書き出しました。" }
          : { kind: "error", text: dl.error },
      );
    });
  };

  const handleImportJson = () => {
    if (busyRef.current) return;
    runWithSyncLock("import-json", () => {
      clearCopyResetTimer();
      const jsonCheck = validateJsonImportText(importText);
      if (!jsonCheck.ok) {
        setShareNotice({ kind: "error", text: jsonCheck.error });
        return;
      }
      const result = importCanvasSizePackJson(importText, customPresets, conflictPolicy);
      if (!result.ok) {
        setShareNotice({ kind: "error", text: result.error ?? "JSON取り込みに失敗しました。" });
        return;
      }
      const { added, overwritten, renamed, skipped, rejected } = result.summary;
      const appliedCount = added + overwritten + renamed;
      if (appliedCount === 0) {
        setShareNotice({
          kind: "error",
          text: `取り込み可能な規格が0件でした（スキップ ${skipped} / 除外 ${rejected}）。下書きを保持しました。`,
        });
        return;
      }
      setCustomPresets(result.nextSpecs);
      saveCanvasSizeSpecs(result.nextSpecs);
      if (rejected > 0) {
        setShareNotice({
          kind: "error",
          text: `一部除外あり（下書き保持）: 追加 ${added} / 上書き ${overwritten} / 別名 ${renamed} / スキップ ${skipped} / 除外 ${rejected}`,
        });
        return;
      }
      setShareNotice({
        kind: "ok",
        text: `取り込み完了: 追加 ${added} / 上書き ${overwritten} / 別名 ${renamed} / スキップ ${skipped} / 除外 ${rejected}`,
      });
      setImportText("");
    });
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || busyRef.current) return;
    clearCopyResetTimer();
    const fileCheck = isAllowedJsonFile(file);
    if (!fileCheck.ok) {
      setShareNotice({ kind: "error", text: fileCheck.error });
      return;
    }
    if (typeof FileReader === "undefined") {
      setShareNotice({ kind: "error", text: "この環境ではファイル読み込みを利用できません。" });
      return;
    }
    abortActiveFileReader();
    const epoch = scopeEpochRef.current;
    const runId = fileReadRunIdRef.current;
    const isCurrentRead = () =>
      mountedRef.current &&
      openRef.current &&
      scopeEpochRef.current === epoch &&
      fileReadRunIdRef.current === runId;

    const reader = new FileReader();
    activeFileReaderRef.current = reader;
    reader.onload = () => {
      if (!isCurrentRead()) return;
      activeFileReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setShareNotice({
          kind: "error",
          text: "ファイル内容を文字列として読み込めませんでした。",
        });
        return;
      }
      const textCheck = validateJsonImportText(reader.result);
      if (!textCheck.ok) {
        setShareNotice({ kind: "error", text: textCheck.error });
        return;
      }
      setImportText(reader.result);
      setShareNotice({ kind: "ok", text: `ファイル「${file.name}」を読み込みました。` });
    };
    reader.onerror = () => {
      if (!isCurrentRead()) return;
      activeFileReaderRef.current = null;
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    };
    reader.onabort = () => {
      if (!isCurrentRead()) return;
      activeFileReaderRef.current = null;
      setShareNotice({ kind: "error", text: "ファイルの読み込みが中断されました。" });
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (isCurrentRead()) {
        activeFileReaderRef.current = null;
        setShareNotice({ kind: "error", text: "ファイルの読み込みを開始できませんでした。" });
      }
    }
  };

  const handleSwitchMode = (nextRelative: boolean) => {
    if (busyRef.current || nextRelative === relativeMode) return;
    runWithSyncLock(`mode:${nextRelative ? "rel" : "abs"}`, () => {
      if (nextRelative) {
        commitDraftPatch({
          relativeMode: true,
          deltaW: plan.targetWidth - currentWidth,
          deltaH: plan.targetHeight - currentHeight,
        });
      } else {
        commitDraftPatch({
          relativeMode: false,
          targetWidth: plan.targetWidth,
          targetHeight: plan.targetHeight,
        });
      }
    });
  };

  const handleAbsoluteWidthDraftChange = (rawText: string) => {
    if (busyRef.current) return;
    setWidthInputText(rawText);
    const parsed = parseStrictBoundedInteger(rawText, "幅", MIN_CANVAS_SIZE_PX, MAX_CANVAS_SIZE_PX);
    if (!parsed.ok) {
      setDimensionError(parsed.error);
      return;
    }
    setDimensionError(null);
    const nextW = parsed.value;
    if (aspectLocked) {
      const nextH = clampCanvasDimension(nextW / Math.max(0.01, lockedRatio), currentHeight);
      commitDraftPatch({ targetWidth: nextW, targetHeight: nextH });
    } else {
      commitDraftPatch({ targetWidth: nextW });
    }
  };

  const handleAbsoluteHeightDraftChange = (rawText: string) => {
    if (busyRef.current) return;
    setHeightInputText(rawText);
    const parsed = parseStrictBoundedInteger(
      rawText,
      "高さ",
      MIN_CANVAS_SIZE_PX,
      MAX_CANVAS_SIZE_PX,
    );
    if (!parsed.ok) {
      setDimensionError(parsed.error);
      return;
    }
    setDimensionError(null);
    const nextH = parsed.value;
    if (aspectLocked) {
      const nextW = clampCanvasDimension(nextH * Math.max(0.01, lockedRatio), currentWidth);
      commitDraftPatch({ targetWidth: nextW, targetHeight: nextH });
    } else {
      commitDraftPatch({ targetHeight: nextH });
    }
  };

  const handleDeltaWidthDraftChange = (rawText: string) => {
    if (busyRef.current) return;
    setDeltaWInputText(rawText);
    const parsed = parseStrictBoundedInteger(
      rawText,
      "幅の増減",
      -(currentWidth - MIN_CANVAS_SIZE_PX),
      MAX_CANVAS_SIZE_PX - currentWidth,
    );
    if (!parsed.ok) {
      setDimensionError(parsed.error);
      return;
    }
    setDimensionError(null);
    commitDraftPatch({ deltaW: parsed.value });
  };

  const handleDeltaHeightDraftChange = (rawText: string) => {
    if (busyRef.current) return;
    setDeltaHInputText(rawText);
    const parsed = parseStrictBoundedInteger(
      rawText,
      "高さの増減",
      -(currentHeight - MIN_CANVAS_SIZE_PX),
      MAX_CANVAS_SIZE_PX - currentHeight,
    );
    if (!parsed.ok) {
      setDimensionError(parsed.error);
      return;
    }
    setDimensionError(null);
    commitDraftPatch({ deltaH: parsed.value });
  };

  const handleSwapDimensions = () => {
    if (busyRef.current) return;
    runWithSyncLock("swap", () => {
      const nextW = plan.targetHeight;
      const nextH = plan.targetWidth;
      commitDraftPatch({
        relativeMode: false,
        targetWidth: nextW,
        targetHeight: nextH,
        deltaW: nextW - currentWidth,
        deltaH: nextH - currentHeight,
      });
    });
  };

  const handleToggleAspectLock = () => {
    if (busyRef.current) return;
    runWithSyncLock("aspect-lock", () => {
      const next = !aspectLocked;
      commitDraftPatch({ aspectLocked: next });
    });
  };

  const handleApply = async () => {
    if (busyRef.current || isNoopApply || dimensionError) return;
    const epoch = scopeEpochRef.current;
    const runId = applyRunIdRef.current + 1;
    applyRunIdRef.current = runId;
    const isCurrent = () =>
      mountedRef.current &&
      openRef.current &&
      scopeEpochRef.current === epoch &&
      applyRunIdRef.current === runId;

    busyRef.current = true;
    setBusy(true);
    setApplyError(null);
    try {
      if (onApply) {
        await onApply(plan);
      } else {
        await executeApplyCanvasResize(studio, project, plan, { onSetLayerTransform });
      }
      if (isCurrent()) {
        onCloseRef.current();
      }
    } catch (err) {
      if (isCurrent()) {
        setApplyError(
          err instanceof Error ? err.message : "キャンバスサイズの適用に失敗しました。",
        );
      }
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  // Map normalized [0, 1] boxes into the SVG preview viewport with safe inner margin
  const svgW = 220;
  const svgH = 122;
  const plotPad = 12;
  const plotSize = Math.min(svgW - plotPad * 2, svgH - plotPad * 2);
  const plotLeft = (svgW - plotSize) / 2;
  const plotTop = (svgH - plotSize) / 2;

  const toSvgRect = (box: CanvasResizePlan["oldBox"]) => ({
    x: plotLeft + box.x * plotSize,
    y: plotTop + box.y * plotSize,
    width: Math.max(4, box.width * plotSize),
    height: Math.max(4, box.height * plotSize),
  });

  const oldRect = toSvgRect(plan.oldBox);
  const newRect = toSvgRect(plan.newBox);
  const anchorDotX = oldRect.x + oldRect.width * ax;
  const anchorDotY = oldRect.y + oldRect.height * ay;
  const nextSpecCardKey = createUniqueKeyTracker();
  const nextCustomChipKey = createUniqueKeyTracker();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-2 sm:p-3"
      role="dialog"
      aria-modal="true"
      aria-label="キャンバスサイズ・余白変更"
      data-testid="canvas-size-modal"
      onKeyDownCapture={(event) => {
        if (event.key === "Escape" && !isImeComposingKeyEvent(event) && event.repeat) {
          escapeKeyHeldRef.current = true;
        }
      }}
      onPointerDown={(event) => {
        backdropGuardRef.current.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current.pointerCancel(event.pointerId);
      }}
      onMouseDown={(event) => {
        backdropMouseDownRef.current =
          event.button === 0 && event.target === event.currentTarget && !busy;
        backdropGuardRef.current.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget &&
          !busy
        ) {
          backdropGuardRef.current.mouseUp({
            button: event.button,
            isBackdropTarget: event.target === event.currentTarget,
          });
        } else {
          backdropGuardRef.current.mouseUp({
            button: event.button,
            isBackdropTarget: false,
          });
        }
      }}
    >
      <div
        ref={dialogRef}
        className="relative z-10 flex max-h-[calc(100vh-24px)] w-full max-w-[680px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-default)] px-3.5 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Maximize2
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.8}
            />
            <span className="truncate">キャンバスサイズ・余白変更</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-secondary)] tabular-nums">
              現在 {currentWidth}×{currentHeight} px (
              {formatCanvasAspectRatio(currentWidth, currentHeight)})
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-label="閉じる"
            className="flex h-6 w-6 items-center justify-center rounded-[3px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Dedicated 1-Row Operations Toolbar: History / A-B Compare / Drawers */}
        <div
          data-testid="canvas-size-ops-toolbar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="canvas-size-undo-btn"
              disabled={busy || !canUndo}
              onClick={handleUndo}
              title="1つ前の設定に戻す"
              className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="canvas-size-redo-btn"
              disabled={busy || !canRedo}
              onClick={handleRedo}
              title="戻した設定をやり直す"
              className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>進む</span>
            </button>
            <span
              data-testid="canvas-size-history-count"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              履歴 {history.index + 1}/{CANVAS_SIZE_HISTORY_MAX}
            </span>

            <span className="mx-0.5 h-3.5 w-px bg-[var(--border-default)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="canvas-size-record-a-btn"
              disabled={busy}
              onClick={() => setSnapshotA(captureSnapshot())}
              className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              案A記録
            </button>
            {snapshotA && (
              <button
                type="button"
                data-testid="canvas-size-apply-a-btn"
                disabled={busy}
                onClick={() => handleApplySnapshot(snapshotA)}
                className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                案A
              </button>
            )}
            <button
              type="button"
              data-testid="canvas-size-record-b-btn"
              disabled={busy}
              onClick={() => setSnapshotB(captureSnapshot())}
              className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              案B記録
            </button>
            {snapshotB && (
              <button
                type="button"
                data-testid="canvas-size-apply-b-btn"
                disabled={busy}
                onClick={() => handleApplySnapshot(snapshotB)}
                className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                案B
              </button>
            )}
            {snapshotA && snapshotB && (
              <span
                data-testid="canvas-size-ab-diff"
                title={`案A→案B 寸法差 ${abDiff.dimensionLabel}`}
                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums"
              >
                差分 {abDiff.count}項目 ({abDiff.dimensionLabel})
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="canvas-size-specs-toggle"
              aria-expanded={specsDrawerOpen}
              disabled={busy}
              onClick={() => {
                if (busyRef.current) return;
                const next = !specsDrawerOpen;
                drawerStackRef.current.syncOpen("specs", next);
                setSpecsDrawerOpen(next);
              }}
              className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                specsDrawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" />
              <span>独自規格 ({customPresets.length})</span>
            </button>
            <button
              type="button"
              data-testid="canvas-size-share-toggle"
              aria-expanded={shareDrawerOpen}
              disabled={busy}
              onClick={() => {
                if (busyRef.current) return;
                const next = !shareDrawerOpen;
                drawerStackRef.current.syncOpen("share", next);
                setShareDrawerOpen(next);
              }}
              className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                shareDrawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FileJson className="h-3 w-3" />
              <span>仕様・共有</span>
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="space-y-2.5 overflow-y-auto p-3">
          {storageNotice && (
            <div
              role="status"
              aria-live="polite"
              data-testid="canvas-size-storage-notice"
              className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
            >
              <span className="min-w-0 flex-1 break-words">{storageNotice}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!busyRef.current) setStorageNotice(null);
                }}
                className="shrink-0 whitespace-nowrap underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                閉じる
              </button>
            </div>
          )}

          {/* Collapsible Custom Specs Manager Drawer */}
          {specsDrawerOpen && (
            <div
              data-testid="canvas-size-specs-drawer"
              className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-primary)]">
                  独自規格管理（メモ・検索・★先頭固定）
                </span>
                <label className="flex w-full min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 sm:w-auto">
                  <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                  <input
                    type="search"
                    disabled={busy}
                    aria-label="独自規格を検索"
                    aria-invalid={specsQueryError ? "true" : undefined}
                    data-testid="canvas-size-specs-search"
                    value={specsQuery}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.currentTarget.blur();
                      }
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setSpecsQuery(raw);
                      const check = validateSingleLineText(raw, "検索語", MAX_CANVAS_QUERY_BYTES, {
                        allowEmpty: true,
                      });
                      if (!check.ok) {
                        setSpecsQueryError(check.error);
                        return;
                      }
                      setSpecsQueryError(null);
                      setEffectiveSpecsQuery(raw);
                    }}
                    placeholder="名前・メモ・寸法で検索"
                    className="w-full min-w-0 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 sm:w-44"
                  />
                </label>
              </div>
              {specsQueryError && (
                <div
                  data-testid="canvas-size-specs-search-error"
                  role="alert"
                  aria-live="assertive"
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {specsQueryError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1.4fr_auto]">
                <input
                  type="text"
                  disabled={busy}
                  aria-label="独自規格名（詳細）"
                  aria-invalid={customPresetNameInvalid ? "true" : undefined}
                  data-testid="canvas-size-spec-name-input"
                  value={customPresetName}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!busy) handleSaveCustomPreset();
                    }
                  }}
                  onChange={(e) => {
                    setCustomPresetName(e.target.value);
                    if (customPresetNameInvalid) setCustomPresetNameInvalid(false);
                    if (customPresetError) setCustomPresetError(null);
                  }}
                  placeholder="規格名（例: LPメインバナー）"
                  className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
                <input
                  type="text"
                  disabled={busy}
                  aria-label="独自規格メモ"
                  aria-invalid={customPresetMemoInvalid ? "true" : undefined}
                  data-testid="canvas-size-spec-memo-input"
                  value={customPresetMemo}
                  onChange={(e) => {
                    setCustomPresetMemo(e.target.value);
                    if (customPresetMemoInvalid) setCustomPresetMemoInvalid(false);
                    if (customPresetError) setCustomPresetError(null);
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!busy) handleSaveCustomPreset();
                    }
                  }}
                  placeholder="用途メモ（任意: 例 上部余白広め）"
                  className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-spec-save-btn"
                  onClick={handleSaveCustomPreset}
                  className="inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>現在設定を保存</span>
                </button>
              </div>
              {customPresetError && (
                <div
                  data-testid="canvas-size-spec-error"
                  role="alert"
                  aria-live="assertive"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {customPresetError}
                </div>
              )}

              {filteredSpecs.length === 0 ? (
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--text-secondary)]">
                  {customPresets.length === 0
                    ? "保存済みの独自規格はありません。現在の寸法・基準位置・余白設定を名前付きで保存できます。"
                    : "検索条件に一致する独自規格がありません。"}
                </div>
              ) : (
                <div className="max-h-[168px] space-y-1 overflow-y-auto pr-0.5">
                  {filteredSpecs.map((spec) => (
                    <div
                      key={nextSpecCardKey(spec.id)}
                      data-testid={`canvas-size-spec-card-${spec.id}`}
                      className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1"
                    >
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-spec-fav-${spec.id}`}
                        aria-pressed={spec.favorite}
                        aria-label={
                          spec.favorite
                            ? `${spec.label} のお気に入り解除`
                            : `${spec.label} をお気に入り登録`
                        }
                        onClick={() => handleToggleFavoriteSpec(spec.id)}
                        className={`shrink-0 rounded-[2px] border border-transparent p-0.5 hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          spec.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        <Star className="h-3 w-3" fill={spec.favorite ? "currentColor" : "none"} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-spec-apply-${spec.id}`}
                        onClick={() => handleApplyCustomSpec(spec)}
                        className="min-w-0 flex-1 rounded-[2px] border border-transparent text-left hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {spec.label}
                          </span>
                          <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] tabular-nums">
                            {spec.width}×{spec.height}
                          </span>
                          <span className="text-[10px] text-[var(--text-secondary)]">
                            {getCanvasAnchorMeta(spec.anchor).label} /{" "}
                            {getFillModeLabel(spec.fillMode)}
                          </span>
                          {spec.fillMode === "solid" && (
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-[2px] border border-[var(--border-default)]"
                              style={{ backgroundColor: spec.fillHex }}
                              title={spec.fillHex}
                            />
                          )}
                        </div>
                        {spec.memo && (
                          <div className="truncate text-[10px] text-[var(--text-secondary)]">
                            {spec.memo}
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-spec-delete-${spec.id}`}
                        aria-label={`${spec.label} を削除`}
                        onClick={() => handleDeleteCustomPreset(spec.id)}
                        className="shrink-0 rounded-[2px] border border-transparent p-1 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Collapsible 3-Format Spec Export & Safe JSON Import Drawer */}
          {shareDrawerOpen && (
            <div
              data-testid="canvas-size-share-drawer"
              className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      disabled={busy}
                      data-testid={`canvas-size-share-tab-${tab.id}`}
                      aria-pressed={shareFormat === tab.id}
                      onClick={() => {
                        setShareFormat(tab.id);
                        setShareNotice(null);
                      }}
                      className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                        shareFormat === tab.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="canvas-size-share-copy-btn"
                    onClick={() => void handleCopySharePreview()}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Copy className="h-3 w-3" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="canvas-size-share-export-btn"
                    onClick={handleDownloadSharePreview}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>書き出し</span>
                  </button>
                </div>
              </div>

              <textarea
                readOnly
                aria-label="仕様・共有プレビュー"
                data-testid="canvas-size-share-preview"
                rows={4}
                value={sharePreview}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none"
              />

              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-[10px] font-medium text-[var(--text-primary)]">
                    JSON規格パック取り込み
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span>重複時の扱い:</span>
                      <select
                        disabled={busy}
                        data-testid="canvas-size-conflict-policy"
                        value={conflictPolicy}
                        onChange={(e) =>
                          setConflictPolicy(e.target.value as CanvasSizeImportConflictPolicy)
                        }
                        className="h-[22px] rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <option value="skip">スキップ</option>
                        <option value="overwrite">上書き</option>
                        <option value="rename">別名保存</option>
                      </select>
                    </label>
                    <input
                      ref={importFileRef}
                      type="file"
                      disabled={busy}
                      data-testid="canvas-size-import-file-input"
                      accept=".json,application/json"
                      onChange={handleImportFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      data-testid="canvas-size-import-file-btn"
                      onClick={() => importFileRef.current?.click()}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Upload className="h-3 w-3" />
                      <span>ファイル選択</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      data-testid="canvas-size-import-run-btn"
                      onClick={handleImportJson}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <span>取り込み</span>
                    </button>
                  </div>
                </div>
                <textarea
                  disabled={busy}
                  aria-label="取り込むJSONデータ"
                  data-testid="canvas-size-import-input"
                  rows={2}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder="ここにJSON規格パックを貼り付けるかファイルを選択してください"
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
              </div>

              {shareNotice && (
                <div
                  role={shareNotice.kind === "error" ? "alert" : "status"}
                  aria-live={shareNotice.kind === "error" ? "assertive" : "polite"}
                  data-testid="canvas-size-share-notice"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    shareNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareNotice.text}
                </div>
              )}
            </div>
          )}
          {/* 1. Curated SNS / Design Presets */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                SNS・定番サイズプリセット
              </span>
              <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                変換後比率 {formatCanvasAspectRatio(plan.targetWidth, plan.targetHeight)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {PHOTO_CANVAS_SIZE_PRESETS.map((preset) => {
                const selected = activePreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={busy}
                    data-testid={`canvas-size-preset-${preset.id}`}
                    data-canvas-preset={preset.id}
                    aria-pressed={selected}
                    onClick={() => handleSelectPreset(preset)}
                    className={`flex items-center justify-between gap-1.5 whitespace-nowrap rounded-[3px] border px-2 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="truncate text-[11px] font-medium">{preset.label}</span>
                    <span
                      className={`shrink-0 text-[10px] tabular-nums ${
                        selected ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {preset.width}×{preset.height}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Scale Shortcuts & Custom Canvas Presets */}
            <div className="mt-1.5 space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                    倍率指定:
                  </span>
                  {CANVAS_SCALE_SHORTCUTS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      disabled={busy}
                      data-testid={`canvas-size-scale-${pct}`}
                      onClick={() => handleApplyScaleShortcut(pct)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] tabular-nums hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      {pct}%
                    </button>
                  ))}
                </div>

                <div className="flex w-full min-w-0 items-center justify-end gap-1 sm:w-auto sm:max-w-[280px] sm:flex-1">
                  <input
                    type="text"
                    disabled={busy}
                    aria-label="カスタムプリセット名"
                    aria-invalid={customPresetNameInvalid ? "true" : undefined}
                    data-testid="canvas-size-custom-name-input"
                    value={customPresetName}
                    onChange={(e) => {
                      setCustomPresetName(e.target.value);
                      if (customPresetNameInvalid) setCustomPresetNameInvalid(false);
                      if (customPresetError) setCustomPresetError(null);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (!busy) handleSaveCustomPreset();
                      }
                    }}
                    placeholder="現在サイズを保存（例: 記事見出し）"
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="canvas-size-custom-save-btn"
                    onClick={handleSaveCustomPreset}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>保存</span>
                  </button>
                </div>
              </div>

              {customPresetError && (
                <div
                  data-testid="canvas-size-custom-error"
                  role="alert"
                  aria-live="assertive"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {customPresetError}
                </div>
              )}

              {customPresets.length > 0 && (
                <div
                  data-testid="canvas-size-custom-list"
                  className="flex flex-wrap items-center gap-1"
                >
                  {customPresets.map((preset) => (
                    <div
                      key={nextCustomChipKey(preset.id)}
                      data-testid={`canvas-size-custom-preset-${preset.id}`}
                      className="inline-flex items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleApplyCustomSpec(preset)}
                        className="flex items-center gap-1 border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        {preset.favorite && (
                          <Star
                            className="h-2.5 w-2.5 shrink-0 text-[var(--tone-amber-fg)]"
                            fill="currentColor"
                            aria-hidden="true"
                          />
                        )}
                        <span className="max-w-[140px] truncate font-medium">{preset.label}</span>
                        <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                          {preset.width}×{preset.height}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-custom-delete-${preset.id}`}
                        aria-label={`${preset.label} を削除`}
                        onClick={() => handleDeleteCustomPreset(preset.id)}
                        className="flex h-full items-center border border-transparent border-l-[var(--border-subtle)] px-1 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 2. Mode Toggle + Numeric Dimensions + Lock + Swap */}
          <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <fieldset
                className="m-0 inline-flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
                aria-label="サイズ入力モード"
              >
                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-mode-absolute"
                  aria-pressed={!relativeMode}
                  onClick={() => handleSwitchMode(false)}
                  className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    !relativeMode
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  絶対サイズ (px)
                </button>
                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-mode-relative"
                  aria-pressed={relativeMode}
                  onClick={() => handleSwitchMode(true)}
                  className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    relativeMode
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  余白追加 (±px)
                </button>
              </fieldset>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="canvas-size-aspect-lock"
                  aria-pressed={aspectLocked}
                  disabled={busy || relativeMode}
                  onClick={handleToggleAspectLock}
                  className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    aspectLocked
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {aspectLocked ? (
                    <Lock className="h-3 w-3 text-[var(--accent-focus)]" />
                  ) : (
                    <Unlock className="h-3 w-3" />
                  )}
                  <span>縦横比を維持</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-swap"
                  onClick={handleSwapDimensions}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                  <span>縦横入替</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {relativeMode ? (
                <>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      幅の増減 (±px)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={busy}
                      aria-label="幅の増減"
                      aria-invalid={dimensionError ? "true" : undefined}
                      data-testid="canvas-size-delta-width"
                      value={deltaWInputText}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        if (suppressDimensionBlurRef.current) {
                          suppressDimensionBlurRef.current = false;
                          return;
                        }
                        const parsed = parseStrictBoundedInteger(
                          deltaWInputText,
                          "幅の増減",
                          -(currentWidth - MIN_CANVAS_SIZE_PX),
                          MAX_CANVAS_SIZE_PX - currentWidth,
                        );
                        if (parsed.ok) {
                          setDeltaWInputText(String(parsed.value));
                        } else {
                          setDimensionError(parsed.error);
                        }
                      }}
                      onChange={(e) => handleDeltaWidthDraftChange(e.target.value)}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      高さの増減 (±px)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={busy}
                      aria-label="高さの増減"
                      aria-invalid={dimensionError ? "true" : undefined}
                      data-testid="canvas-size-delta-height"
                      value={deltaHInputText}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        if (suppressDimensionBlurRef.current) {
                          suppressDimensionBlurRef.current = false;
                          return;
                        }
                        const parsed = parseStrictBoundedInteger(
                          deltaHInputText,
                          "高さの増減",
                          -(currentHeight - MIN_CANVAS_SIZE_PX),
                          MAX_CANVAS_SIZE_PX - currentHeight,
                        );
                        if (parsed.ok) {
                          setDeltaHInputText(String(parsed.value));
                        } else {
                          setDimensionError(parsed.error);
                        }
                      }}
                      onChange={(e) => handleDeltaHeightDraftChange(e.target.value)}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      幅 (px)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={busy}
                      aria-label="キャンバス幅"
                      aria-invalid={dimensionError ? "true" : undefined}
                      data-testid="canvas-size-width-input"
                      value={widthInputText}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        if (suppressDimensionBlurRef.current) {
                          suppressDimensionBlurRef.current = false;
                          return;
                        }
                        const parsed = parseStrictBoundedInteger(
                          widthInputText,
                          "幅",
                          MIN_CANVAS_SIZE_PX,
                          MAX_CANVAS_SIZE_PX,
                        );
                        if (parsed.ok) {
                          setWidthInputText(String(parsed.value));
                        } else {
                          setDimensionError(parsed.error);
                        }
                      }}
                      onChange={(e) => handleAbsoluteWidthDraftChange(e.target.value)}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      高さ (px)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      disabled={busy}
                      aria-label="キャンバス高さ"
                      aria-invalid={dimensionError ? "true" : undefined}
                      data-testid="canvas-size-height-input"
                      value={heightInputText}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        if (suppressDimensionBlurRef.current) {
                          suppressDimensionBlurRef.current = false;
                          return;
                        }
                        const parsed = parseStrictBoundedInteger(
                          heightInputText,
                          "高さ",
                          MIN_CANVAS_SIZE_PX,
                          MAX_CANVAS_SIZE_PX,
                        );
                        if (parsed.ok) {
                          setHeightInputText(String(parsed.value));
                        } else {
                          setDimensionError(parsed.error);
                        }
                      }}
                      onChange={(e) => handleAbsoluteHeightDraftChange(e.target.value)}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </>
              )}
            </div>
            {dimensionError && (
              <div
                data-testid="canvas-size-dimension-error"
                role="alert"
                aria-live="assertive"
                className="mt-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {dimensionError}
              </div>
            )}
          </div>

          {/* 3. 9-Point Anchor Grid + Live SVG Before/After Bounds Preview */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[196px_1fr]">
            {/* 9-Point Anchor Grid */}
            <div className="flex flex-col justify-between rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  9点基準位置
                </span>
                <span
                  data-testid="canvas-anchor-label"
                  className="rounded-[2px] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                >
                  {anchorMeta.label}
                </span>
              </div>

              <fieldset
                className="mx-auto grid w-[132px] grid-cols-3 gap-1 border-0 p-0"
                aria-label="9点基準アンカー"
              >
                {anchorArrows.map((cell) => (
                  <button
                    key={cell.id}
                    type="button"
                    disabled={busy}
                    data-testid={`canvas-anchor-${cell.id}`}
                    data-canvas-anchor={cell.id}
                    aria-label={`基準位置: ${cell.label}`}
                    aria-pressed={cell.isAnchor}
                    title={`基準位置: ${cell.label}`}
                    onClick={() => commitDraftPatch({ anchor: cell.id })}
                    className={`flex h-[36px] items-center justify-center rounded-[3px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      cell.isAnchor
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {renderAnchorCellGlyph(cell)}
                  </button>
                ))}
              </fieldset>

              <div
                data-testid="canvas-offset-readout"
                className="mt-2 text-center text-[10px] text-[var(--text-secondary)] tabular-nums"
              >
                移動量 X:{formatSignedPx(plan.offsetX)} / Y:{formatSignedPx(plan.offsetY)} px
              </div>
            </div>

            {/* Live Before/After Bounds Preview Diagram */}
            <div className="flex flex-col justify-between rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  変更前後の領域図
                </span>
                <span
                  data-testid="canvas-size-dimension-summary"
                  className="text-[10px] font-medium text-[var(--text-primary)] tabular-nums"
                >
                  現在 {plan.currentWidth}×{plan.currentHeight} → 変更後 {plan.targetWidth}×
                  {plan.targetHeight}
                </span>
              </div>

              <div className="flex items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1">
                <svg
                  data-testid="canvas-size-preview-svg"
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="h-[116px] w-full max-w-[240px]"
                  role="img"
                  aria-label={`キャンバスサイズ変更プレビュー: 現在 ${plan.currentWidth}×${plan.currentHeight} から 変更後 ${plan.targetWidth}×${plan.targetHeight}`}
                >
                  <defs>
                    <pattern
                      id="canvas-size-checker"
                      width="8"
                      height="8"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect
                        data-testid="canvas-checker-base"
                        width="8"
                        height="8"
                        style={{ fill: "var(--bg-surface)" }}
                      />
                      <rect
                        data-testid="canvas-checker-alt"
                        width="4"
                        height="4"
                        style={{ fill: "var(--bg-active)" }}
                      />
                      <rect x="4" y="4" width="4" height="4" style={{ fill: "var(--bg-active)" }} />
                    </pattern>
                    <linearGradient id="canvas-size-blur-grad" x1="0" y1="0" x2="1" y2="1">
                      <stop
                        offset="0%"
                        style={{ stopColor: "var(--accent-focus)", stopOpacity: 0.36 }}
                      />
                      <stop
                        offset="50%"
                        style={{ stopColor: "var(--tone-purple-icon)", stopOpacity: 0.26 }}
                      />
                      <stop
                        offset="100%"
                        style={{ stopColor: "var(--bg-active)", stopOpacity: 0.6 }}
                      />
                    </linearGradient>
                  </defs>

                  {/* Target / New Canvas Rect */}
                  <rect
                    data-testid="canvas-preview-new-box"
                    x={newRect.x}
                    y={newRect.y}
                    width={newRect.width}
                    height={newRect.height}
                    rx={2}
                    fill={
                      fillMode === "transparent"
                        ? "url(#canvas-size-checker)"
                        : fillMode === "blur_fit"
                          ? "url(#canvas-size-blur-grad)"
                          : plan.fillHex
                    }
                    style={{ stroke: "var(--accent-focus)" }}
                    strokeWidth="1.6"
                  />

                  {/* Original / Old Canvas Rect (dual dark+light dashed border stays visible on white, black, transparent, and blur fills) */}
                  <rect
                    x={oldRect.x}
                    y={oldRect.y}
                    width={oldRect.width}
                    height={oldRect.height}
                    rx={1.5}
                    style={{ fill: "var(--accent-tint)" }}
                    fillOpacity="0.35"
                    stroke="#0f172a"
                    strokeOpacity="0.85"
                    strokeWidth="2.2"
                    strokeDasharray="4 2.5"
                  />
                  <rect
                    data-testid="canvas-preview-old-box"
                    x={oldRect.x}
                    y={oldRect.y}
                    width={oldRect.width}
                    height={oldRect.height}
                    rx={1.5}
                    fill="none"
                    stroke="#f8fafc"
                    strokeWidth="1.1"
                    strokeDasharray="4 2.5"
                  />

                  {/* Anchor Pin */}
                  <circle
                    cx={anchorDotX}
                    cy={anchorDotY}
                    r="3.2"
                    style={{ fill: "var(--accent-focus)", stroke: "var(--bg-surface)" }}
                    strokeWidth="1.2"
                  />
                </svg>
              </div>

              <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                <span className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-3 border border-dashed border-[var(--text-secondary)]" />
                    現在
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-3 border border-[var(--accent-focus)]" />
                    変更後
                  </span>
                </span>
                <span className="tabular-nums">
                  差分 {formatSignedPx(plan.deltaWidth)}×{formatSignedPx(plan.deltaHeight)} px
                </span>
              </div>

              {plan.willCrop && (
                <div
                  data-testid="canvas-size-crop-warning"
                  role="alert"
                  aria-live="assertive"
                  className="mt-1.5 flex items-start gap-1.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--tone-amber-fg)]"
                >
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                  <span>
                    サイズ縮小により外側の領域が切り抜かれます（各レイヤーの位置は基準点に合わせて保持）
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* 4. Extension Fill Background Selector */}
          <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                余白の背景埋め
              </span>
              {fillMode === "solid" && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    disabled={busy}
                    aria-label="余白の塗りつぶし色"
                    data-testid="canvas-fill-color-picker"
                    value={plan.fillHex}
                    onChange={(e) => {
                      if (busyRef.current) return;
                      commitDraftPatch({ fillHex: normalizeCanvasFillHex(e.target.value) });
                    }}
                    className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                  />
                  <span className="font-mono text-[10px] text-[var(--text-primary)] tabular-nums">
                    {plan.fillHex}
                  </span>
                  <div className="flex items-center gap-1">
                    {CANVAS_SOLID_QUICK_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        disabled={busy}
                        aria-label={`背景色 ${hex}`}
                        onClick={() => {
                          if (busyRef.current) return;
                          commitDraftPatch({ fillHex: hex });
                        }}
                        className={`h-3.5 w-3.5 rounded-[2px] border disabled:cursor-not-allowed disabled:opacity-100 ${
                          plan.fillHex === hex
                            ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]"
                            : "border-[var(--border-default)]"
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>

            <fieldset
              className="m-0 grid grid-cols-1 gap-1.5 border-0 p-0 sm:grid-cols-3"
              aria-label="余白の埋め方"
            >
              {CANVAS_FILL_MODE_OPTIONS.map((option) => {
                const selected = fillMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={busy}
                    data-testid={`canvas-fill-${option.id}`}
                    data-canvas-fill={option.id}
                    aria-pressed={selected}
                    onClick={() => commitDraftPatch({ fillMode: option.id })}
                    className={`flex flex-col items-start rounded-[3px] border px-2 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="whitespace-nowrap text-[11px] font-medium">
                      {option.label}
                    </span>
                    <span className="mt-0.5 text-[10px] leading-tight text-[var(--text-secondary)]">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </fieldset>
          </div>
          {applyError && (
            <div
              role="alert"
              aria-live="assertive"
              data-testid="canvas-size-apply-error"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
            >
              {applyError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-3.5 py-2">
          <span className="min-w-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
            {isNoopApply
              ? "現在の設定と同じため変更はありません"
              : unlockedLayerCount > 0
                ? `既存レイヤー ${unlockedLayerCount} 件を基準位置に合わせてオフセット`
                : "キャンバス解像度と背景設定を更新"}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!busy) onClose();
              }}
              className="whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="canvas-size-apply-button"
              disabled={busy || isNoopApply || Boolean(dimensionError)}
              onClick={() => void handleApply()}
              className="whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[var(--accent-on-solid)] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {busy ? "適用中..." : "サイズを適用"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
