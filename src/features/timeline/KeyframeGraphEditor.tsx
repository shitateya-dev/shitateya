import {
  Activity,
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  Diamond,
  Download,
  FileJson,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import type {
  KeyframePropertyDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import {
  buildKeyframeCurveGeometry,
  buildMiniPresetCurvePath,
  CROP_SUB_PROPERTIES,
  type CustomEasingPreset,
  type CustomEasingPresetMutationResult,
  clampBezierHandles,
  clampKeyframePropertyValue,
  clampKeyframeTimeMs,
  computeGraphTicks,
  createKeyframeGraphViewport,
  detectSegmentPresetId,
  evaluateKeyframeSeries,
  formatBezierHandlesCss,
  getKeyframePropertyColor,
  getKeyframePropertyMeta,
  graphPointToSvg,
  isHoldEasing,
  isSegmentHold,
  KEYFRAME_GRAPH_CHANNELS,
  KEYFRAME_TIME_SCALE_PRESETS,
  type KeyframeBezierHandles,
  type KeyframeCurveNode,
  MAX_HANDLE_X,
  MAX_HANDLE_Y,
  MIN_HANDLE_X,
  MIN_HANDLE_Y,
  normalizeKeyframesForProperty,
  resolveGraphChannelForProperty,
  resolveSegmentHandles,
  SPLINE_CURVE_PRESETS,
  type SplinePresetId,
  segmentControlHandlesToSvg,
  svgPointToGraph,
  svgPointToSegmentHandle,
} from "./keyframeCurveMath";
import {
  buildSnapshotFromNodes,
  computeKeyframeGraphDiff,
  createKeyframeGraphHistory,
  createKeyframeGraphRecipe,
  easingFromKindAndHandles,
  filterKeyframeGraphRecipes,
  formatKeyframeGraphPackJson,
  formatKeyframeGraphPlanCsv,
  formatKeyframeGraphPlanMarkdown,
  importKeyframeGraphPackJson,
  KEYFRAME_GRAPH_HISTORY_MAX,
  KEYFRAME_GRAPH_MAX_TIME_MS,
  type KeyframeGraphHistoryState,
  type KeyframeGraphImportConflictPolicy,
  type KeyframeGraphRecipe,
  type KeyframeGraphSnapshot,
  loadKeyframeGraphRecipes,
  pushKeyframeGraphHistory,
  redoKeyframeGraphHistory,
  removeKeyframeGraphRecipe,
  saveKeyframeGraphRecipes,
  toggleKeyframeGraphRecipeFavorite,
  undoKeyframeGraphHistory,
} from "./keyframeGraphPresetStore";

export interface KeyframeGraphEditorProps {
  clip: TimelineClipDto_Serialize;
  property: KeyframePropertyDto;
  playheadLocalMs: number;
  fallbackValue: number;
  selectedKeyframeId: string | null;
  customHandlesById: Readonly<Record<string, KeyframeBezierHandles>>;
  hasClipboard?: boolean;
  copiedSourceLabel?: string | null;
  customPresets?: readonly CustomEasingPreset[];
  opsStatusMessage?: string | null;
  onSelectProperty: (property: KeyframePropertyDto) => void;
  onSelectKeyframe: (keyframeId: string | null) => void;
  onSeekLocalMs: (localMs: number) => void;
  onUpdateKeyframe: (keyframe: KeyframeSpecDto) => void;
  onUpdateSegmentHandles: (keyframeId: string, handles: KeyframeBezierHandles) => void;
  onApplySplinePreset: (keyframeId: string, presetId: SplinePresetId) => void;
  onQuickAddAtPlayhead: () => void;
  onCopySeries?: () => void;
  onPasteSeries?: () => void;
  onReverseSeries?: () => void;
  onScaleSeriesTime?: (scaleFactor: number) => void;
  onShiftSeriesTime?: (deltaMs: number) => void;
  onSaveCustomPreset?: (
    name: string,
    handles: KeyframeBezierHandles,
  ) => CustomEasingPresetMutationResult;
  onApplyCustomPreset?: (keyframeId: string, preset: CustomEasingPreset) => void;
  onDeleteCustomPreset?: (presetId: string) => void;
}

type DragTarget =
  | { kind: "node"; keyframeId: string }
  | { kind: "handle"; handleKind: "out" | "in"; startNodeId: string };

const SVG_WIDTH = 320;
const SVG_HEIGHT = 176;

type GraphShareFormat = "markdown" | "csv" | "json";

const MAX_IMPORT_FILE_BYTES = 1_048_576;
const MAX_JSON_WALK_DEPTH = 64;
const MAX_JSON_WALK_NODES = 10_000;
const BLOB_REVOKE_DELAY_MS = 1000;
const COPY_STATUS_RESET_MS = 3000;

const KEYFRAME_RECIPE_NAME_MAX_CHARS = 60;
const KEYFRAME_RECIPE_NAME_MAX_BYTES = 180;
const KEYFRAME_RECIPE_MEMO_MAX_CHARS = 200;
const KEYFRAME_RECIPE_MEMO_MAX_BYTES = 600;
const CUSTOM_PRESET_NAME_MAX_CHARS = 40;
const CUSTOM_PRESET_NAME_MAX_BYTES = 120;

const STRICT_DECIMAL_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const STRICT_INTEGER_REGEX = /^[+-]?\d+$/;
const ALLOWED_JSON_MIME_TYPES = new Set(["", "application/json", "text/json", "text/plain"]);
const UTF8_ENCODER = new TextEncoder();

function hasForbiddenControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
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

function measureUtf8Bytes(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

function validateSingleLineText(
  raw: string,
  options: {
    readonly fieldLabel: string;
    readonly required: boolean;
    readonly maxChars: number;
    readonly maxBytes: number;
  },
): { ok: true; value: string } | { ok: false; error: string } {
  if (hasForbiddenControlChar(raw)) {
    return {
      ok: false,
      error: `${options.fieldLabel}に制御文字・改行・タブは使用できません。`,
    };
  }
  const trimmed = raw.trim();
  if (options.required && trimmed.length === 0) {
    return { ok: false, error: `${options.fieldLabel}を入力してください。` };
  }
  if (!options.required && trimmed.length === 0) {
    return { ok: true, value: "" };
  }
  if (trimmed.length > options.maxChars) {
    return {
      ok: false,
      error: `${options.fieldLabel}は${options.maxChars}文字以内で入力してください（現在 ${trimmed.length} 文字）。`,
    };
  }
  const bytes = measureUtf8Bytes(trimmed);
  if (bytes > options.maxBytes) {
    return {
      ok: false,
      error: `${options.fieldLabel}は${options.maxBytes}バイト以内で入力してください（現在 ${bytes} バイト）。`,
    };
  }
  return { ok: true, value: trimmed };
}

function parseStrictBoundedNumber(
  raw: string,
  options: {
    readonly label: string;
    readonly min: number;
    readonly max: number;
    readonly integer: boolean;
  },
): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = normalizeNumericDraftText(raw);
  if (normalized.length === 0) {
    return { ok: false, error: `${options.label}を入力してください。` };
  }
  const re = options.integer ? STRICT_INTEGER_REGEX : STRICT_DECIMAL_REGEX;
  if (!re.test(normalized)) {
    return {
      ok: false,
      error: options.integer
        ? `${options.label}は整数で入力してください。`
        : `${options.label}は有効な数値で入力してください。`,
    };
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${options.label}は有限の数値で入力してください。` };
  }
  if (num < options.min || num > options.max) {
    return {
      ok: false,
      error: `${options.label}は ${options.min} 〜 ${options.max} の範囲で入力してください。`,
    };
  }
  return { ok: true, value: num };
}

function validateJsonPackText(raw: string): { ok: true } | { ok: false; error: string } {
  if (raw.trim().length === 0) {
    return { ok: false, error: "取り込むJSONデータを入力または選択してください。" };
  }
  const bytes = measureUtf8Bytes(raw);
  if (bytes > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: `JSONデータがサイズ上限（1MB）を超えています（現在 ${bytes} バイト）。`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "JSONの形式が破損しているため取り込めませんでした。" };
  }
  // Explicit stack iterative walk avoids stack overflow on deeply nested JSON
  const stack: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: parsed, depth: 0 },
  ];
  let visited = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    visited += 1;
    if (visited > MAX_JSON_WALK_NODES) {
      return { ok: false, error: "JSONデータの項目数が上限を超えています。" };
    }
    if (current.depth > MAX_JSON_WALK_DEPTH) {
      return { ok: false, error: "JSONデータの階層が深すぎるため取り込めませんでした。" };
    }
    const { value, depth } = current;
    if (typeof value === "string") {
      if (hasForbiddenControlChar(value)) {
        return {
          ok: false,
          error: "JSONデータ内に使用できない制御文字が含まれています。",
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
      for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
        if (hasForbiddenControlChar(key)) {
          return {
            ok: false,
            error: "JSONデータのキー名に使用できない制御文字が含まれています。",
          };
        }
        stack.push({ value: entryVal, depth: depth + 1 });
      }
    }
  }
  return { ok: true };
}

function validateImportJsonFile(file: File): { ok: true } | { ok: false; error: string } {
  if (!/\.json$/i.test(file.name)) {
    return { ok: false, error: "拡張子が .json のファイルのみ読み込めます。" };
  }
  const baseMime = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_JSON_MIME_TYPES.has(baseMime)) {
    return {
      ok: false,
      error: `対応していないファイル種別です（${file.type}）。JSONファイルを選択してください。`,
    };
  }
  if (file.size === 0) {
    return { ok: false, error: "空のファイル（0バイト）は読み込めません。" };
  }
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, error: "ファイルサイズが上限（1MB）を超えています。" };
  }
  return { ok: true };
}

function isSelectFocusTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const tag = (target as { tagName?: unknown }).tagName;
  return typeof tag === "string" && tag.toUpperCase() === "SELECT";
}

function isTextOrNumericInputTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  const inputType = typeof el.type === "string" ? el.type.toLowerCase() : "text";
  return !new Set([
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ]).has(inputType);
}

function createUniqueKeyFactory(): (base: string) => string {
  const counts = new Map<string, number>();
  return (base: string) => {
    const prev = counts.get(base) ?? 0;
    counts.set(base, prev + 1);
    return prev === 0 ? base : `${base}__${prev}`;
  };
}

function triggerTextDownloadDeferred(
  content: string,
  filename: string,
  mimeType: string,
  pendingRevokes: Map<string, ReturnType<typeof setTimeout>>,
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  if (link.parentNode) {
    link.parentNode.removeChild(link);
  }
  const timerId = setTimeout(() => {
    pendingRevokes.delete(url);
    URL.revokeObjectURL(url);
  }, BLOB_REVOKE_DELAY_MS);
  pendingRevokes.set(url, timerId);
}

function resolveChannelReadoutColorVar(channelId: string): string {
  switch (channelId) {
    case "zoom":
      return "var(--tone-blue-fg)";
    case "pan_x":
    case "opacity":
      return "var(--tone-amber-fg)";
    case "pan_y":
      return "var(--tone-emerald-fg)";
    case "rotation":
      return "var(--tone-purple-fg)";
    case "crop":
      return "var(--badge-bonus-fg)";
    case "blur_radius":
      return "var(--tone-cyan-fg)";
    default:
      return "var(--tone-blue-fg)";
  }
}

export function mergeDraftKeyframeHandles(
  nodes: readonly KeyframeCurveNode[],
  draftHandles: { startNodeId: string; handles: KeyframeBezierHandles } | null,
): KeyframeCurveNode[] {
  if (!draftHandles) return [...nodes];
  return nodes.map((node) =>
    node.id === draftHandles.startNodeId ? { ...node, handles: draftHandles.handles } : node,
  );
}

export function haveBezierHandlesChanged(
  initial: KeyframeBezierHandles,
  next: KeyframeBezierHandles,
): boolean {
  return next.some((value, idx) => value !== initial[idx]);
}

export function KeyframeGraphEditor({
  clip,
  property,
  playheadLocalMs,
  fallbackValue,
  selectedKeyframeId,
  customHandlesById,
  hasClipboard = false,
  copiedSourceLabel = null,
  customPresets = [],
  opsStatusMessage = null,
  onSelectProperty,
  onSelectKeyframe,
  onSeekLocalMs,
  onUpdateKeyframe,
  onUpdateSegmentHandles,
  onApplySplinePreset,
  onQuickAddAtPlayhead,
  onCopySeries,
  onPasteSeries,
  onReverseSeries,
  onScaleSeriesTime,
  onShiftSeriesTime,
  onSaveCustomPreset,
  onApplyCustomPreset,
  onDeleteCustomPreset,
}: KeyframeGraphEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const draftNodePosRef = useRef<{
    id: string;
    timeMs: number;
    value: number;
  } | null>(null);
  const draftHandlesRef = useRef<{
    startNodeId: string;
    initialHandles: KeyframeBezierHandles;
    handles: KeyframeBezierHandles;
    moved: boolean;
  } | null>(null);
  const [activeDrag, setActiveDrag] = useState<DragTarget | null>(null);
  const [draftNodePos, setDraftNodePos] = useState<{
    id: string;
    timeMs: number;
    value: number;
  } | null>(null);
  const [draftHandles, setDraftHandles] = useState<{
    startNodeId: string;
    handles: KeyframeBezierHandles;
  } | null>(null);
  const [shiftDeltaDraft, setShiftDeltaDraft] = useState<string>("250");
  const [shiftDeltaError, setShiftDeltaError] = useState<string | null>(null);
  const lastValidShiftDeltaRef = useRef<string>("250");
  const [panelAlert, setPanelAlert] = useState<string | null>(null);
  const [handleDrafts, setHandleDrafts] = useState<Partial<Record<0 | 1 | 2 | 3, string>>>({});
  const [handleErrors, setHandleErrors] = useState<Partial<Record<0 | 1 | 2 | 3, string>>>({});
  const [customPresetName, setCustomPresetName] = useState<string>("");
  const [customPresetNameError, setCustomPresetNameError] = useState<string | null>(null);
  const [customPresetStatus, setCustomPresetStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const importFileGenRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const copyBusyRef = useRef<boolean>(false);
  const copyGenRef = useRef<number>(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncLocksRef = useRef<Set<string>>(new Set());
  const pendingBlobRevokesRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const suppressHandleBlurRef = useRef<Partial<Record<0 | 1 | 2 | 3, boolean>>>({});
  const suppressShiftBlurRef = useRef<boolean>(false);
  const pendingUndoRedoRef = useRef<boolean>(false);
  const [recipesDrawerOpen, setRecipesDrawerOpen] = useState<boolean>(false);
  const [savedRecipes, setSavedRecipes] = useState<KeyframeGraphRecipe[]>(
    () => loadKeyframeGraphRecipes().recipes,
  );
  const [storageNotice, setStorageNotice] = useState<string | null>(() => {
    const loaded = loadKeyframeGraphRecipes();
    if (loaded.storageCorrupt) {
      return "保存されていた動きレシピが破損していたため初期化しました。";
    }
    if (loaded.recoveredCorruptCount > 0) {
      return `破損・範囲外のレシピ ${loaded.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });
  const [recipeQuery, setRecipeQuery] = useState<string>("");
  const [newRecipeName, setNewRecipeName] = useState<string>("");
  const [newRecipeMemo, setNewRecipeMemo] = useState<string>("");
  const [recipeError, setRecipeError] = useState<string | null>(null);
  const [recipeErrorField, setRecipeErrorField] = useState<"name" | "memo" | null>(null);
  const [shareDrawerOpen, setShareDrawerOpen] = useState<boolean>(false);
  const [shareFormat, setShareFormat] = useState<GraphShareFormat>("markdown");
  const [conflictPolicy, setConflictPolicy] = useState<KeyframeGraphImportConflictPolicy>("skip");
  const [importText, setImportText] = useState<string>("");
  const [importTextInvalid, setImportTextInvalid] = useState<boolean>(false);
  const [shareNotice, setShareNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [snapshotA, setSnapshotA] = useState<KeyframeGraphSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<KeyframeGraphSnapshot | null>(null);

  const propMeta = getKeyframePropertyMeta(property);
  const activeChannel = resolveGraphChannelForProperty(property);
  const accentColor = getKeyframePropertyColor(property);
  const readoutColorVar = resolveChannelReadoutColorVar(activeChannel.id);
  const precision = propMeta.step >= 1 ? 0 : 2;

  const baseNodes = useMemo(
    () => normalizeKeyframesForProperty(clip.keyframes, property, customHandlesById),
    [clip.keyframes, property, customHandlesById],
  );

  // Merge live drag preview so diamonds, spline curves, and evaluated readouts move smoothly while dragging
  const nodes: KeyframeCurveNode[] = useMemo(() => {
    const withPos = draftNodePos
      ? baseNodes
          .map((node) =>
            node.id === draftNodePos.id
              ? { ...node, timeMs: draftNodePos.timeMs, value: draftNodePos.value }
              : node,
          )
          .sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id))
      : baseNodes;
    return mergeDraftKeyframeHandles(withPos, draftHandles);
  }, [baseNodes, draftHandles, draftNodePos]);

  const viewport = useMemo(
    () =>
      createKeyframeGraphViewport(
        nodes,
        property,
        clip.durationMs,
        fallbackValue,
        SVG_WIDTH,
        SVG_HEIGHT,
      ),
    [nodes, property, clip.durationMs, fallbackValue],
  );

  const curveGeometry = useMemo(
    () => buildKeyframeCurveGeometry(nodes, viewport, 32),
    [nodes, viewport],
  );

  const ticks = useMemo(() => computeGraphTicks(viewport, property, 4, 4), [viewport, property]);

  const evaluatedNow = useMemo(
    () => evaluateKeyframeSeries(nodes, playheadLocalMs, fallbackValue),
    [nodes, playheadLocalMs, fallbackValue],
  );

  const playheadSvg = useMemo(
    () => graphPointToSvg(playheadLocalMs, evaluatedNow.value, viewport),
    [playheadLocalMs, evaluatedNow.value, viewport],
  );

  // Determine active segment for Bezier handles & preset application:
  // Uses the selected keyframe's outgoing segment (or incoming segment if last keyframe is selected).
  const activeSegment = useMemo(() => {
    if (nodes.length < 2) return null;
    const selectedIdx = selectedKeyframeId
      ? nodes.findIndex((node) => node.id === selectedKeyframeId)
      : 0;
    const effectiveIdx = Math.max(selectedIdx, 0);
    const segIdx = Math.min(effectiveIdx, nodes.length - 2);
    const k0 = nodes[segIdx];
    const k1 = nodes[segIdx + 1];
    const isHold = isSegmentHold(k0, k1);
    const baseHandles = resolveSegmentHandles(k0, k1);
    const handles =
      draftHandles && draftHandles.startNodeId === k0.id ? draftHandles.handles : baseHandles;
    const svg = segmentControlHandlesToSvg(k0, k1, handles, viewport);
    const presetId = detectSegmentPresetId(k0, k1);
    return { segIdx, k0, k1, handles, svg, presetId, isHold };
  }, [draftHandles, nodes, selectedKeyframeId, viewport]);

  const baseSnapshot = useMemo(() => {
    const segIdx = Math.max(
      0,
      Math.min(
        Math.max(0, baseNodes.length - 2),
        selectedKeyframeId ? baseNodes.findIndex((node) => node.id === selectedKeyframeId) : 0,
      ),
    );
    const k0 = baseNodes[segIdx];
    const k1 = baseNodes[segIdx + 1];
    const baseIsHold = k0 && k1 ? isSegmentHold(k0, k1) : false;
    const baseHandles: KeyframeBezierHandles =
      k0 && k1 ? resolveSegmentHandles(k0, k1) : [0.42, 0, 0.58, 1];
    return buildSnapshotFromNodes(property, baseNodes, baseHandles, baseIsHold);
  }, [property, baseNodes, selectedKeyframeId]);

  const currentSnapshot = useMemo(
    () =>
      buildSnapshotFromNodes(
        property,
        nodes,
        activeSegment?.handles ?? [0.42, 0, 0.58, 1],
        activeSegment?.isHold ?? false,
      ),
    [property, nodes, activeSegment],
  );

  const abortActiveFileReader = useCallback(() => {
    importFileGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader && reader.readyState === 1) {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on already-settled readers
      }
    }
  }, []);

  const clearCopyTimer = useCallback(() => {
    copyGenRef.current += 1;
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const runWithSyncLock = useCallback((actionKey: string, action: () => void) => {
    if (syncLocksRef.current.has(actionKey)) return;
    syncLocksRef.current.add(actionKey);
    try {
      action();
    } catch (err) {
      setPanelAlert(
        err instanceof Error ? `操作に失敗しました: ${err.message}` : "操作に失敗しました。",
      );
    } finally {
      queueMicrotask(() => {
        syncLocksRef.current.delete(actionKey);
      });
    }
  }, []);

  const [history, setHistory] = useState<KeyframeGraphHistoryState>(() =>
    createKeyframeGraphHistory(baseSnapshot),
  );
  const lastHistoryCtxRef = useRef<{ clipId: string; property: KeyframePropertyDto }>({
    clipId: clip.id,
    property,
  });

  useEffect(() => {
    if (
      lastHistoryCtxRef.current.clipId !== clip.id ||
      lastHistoryCtxRef.current.property !== property
    ) {
      lastHistoryCtxRef.current = { clipId: clip.id, property };
      pendingUndoRedoRef.current = false;
      setHistory(createKeyframeGraphHistory(baseSnapshot));
      return;
    }
    if (pendingUndoRedoRef.current) {
      pendingUndoRedoRef.current = false;
      return;
    }
    setHistory((prev) => pushKeyframeGraphHistory(prev, currentSnapshot));
  }, [clip.id, property, baseSnapshot, currentSnapshot]);

  const activeSegmentStartNodeId = activeSegment?.k0.id ?? null;
  const prevSegmentNodeIdRef = useRef<string | null>(activeSegmentStartNodeId);
  useEffect(() => {
    if (prevSegmentNodeIdRef.current === activeSegmentStartNodeId) return;
    prevSegmentNodeIdRef.current = activeSegmentStartNodeId;
    suppressHandleBlurRef.current = {};
    setHandleDrafts({});
    setHandleErrors({});
  }, [activeSegmentStartNodeId]);

  const filteredRecipes = useMemo(
    () => filterKeyframeGraphRecipes(savedRecipes, recipeQuery),
    [savedRecipes, recipeQuery],
  );

  const abDiff = useMemo(
    () => computeKeyframeGraphDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const sharePreview = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatKeyframeGraphPlanMarkdown(property, currentSnapshot.points, savedRecipes);
    }
    if (shareFormat === "csv") {
      return formatKeyframeGraphPlanCsv(property, currentSnapshot.points, savedRecipes);
    }
    const packed = formatKeyframeGraphPackJson(savedRecipes);
    return packed.ok ? packed.json : (packed.error ?? "");
  }, [shareFormat, property, currentSnapshot.points, savedRecipes]);

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const applyGraphSnapshot = (snap: KeyframeGraphSnapshot) => {
    const targetHandles: KeyframeBezierHandles = [
      snap.handles[0],
      snap.handles[1],
      snap.handles[2],
      snap.handles[3],
    ];
    const count = Math.min(baseNodes.length, snap.points.length);
    for (let i = 0; i < count; i += 1) {
      const targetNode = baseNodes[i];
      const pt = snap.points[i];
      onUpdateKeyframe({
        id: targetNode.id,
        property: targetNode.property,
        timeMs: clampKeyframeTimeMs(pt.timeMs, clip.durationMs),
        value: clampKeyframePropertyValue(targetNode.property, pt.value),
        easing: easingFromKindAndHandles(pt.easingKind, pt.handles),
      });
    }
    if (activeSegment && !snap.isHold) {
      onUpdateSegmentHandles(activeSegment.k0.id, targetHandles);
    }
  };

  const handleUndoGraph = () => {
    if (!canUndo) return;
    runWithSyncLock("undo", () => {
      const nextHistory = undoKeyframeGraphHistory(history);
      const entry = nextHistory.entries[nextHistory.index];
      if (!entry) return;
      pendingUndoRedoRef.current = true;
      setHistory(nextHistory);
      applyGraphSnapshot(entry);
    });
  };

  const handleRedoGraph = () => {
    if (!canRedo) return;
    runWithSyncLock("redo", () => {
      const nextHistory = redoKeyframeGraphHistory(history);
      const entry = nextHistory.entries[nextHistory.index];
      if (!entry) return;
      pendingUndoRedoRef.current = true;
      setHistory(nextHistory);
      applyGraphSnapshot(entry);
    });
  };

  const handleSaveRecipe = () => {
    runWithSyncLock("save-recipe", () => {
      const nameCheck = validateSingleLineText(newRecipeName, {
        fieldLabel: "レシピ名",
        required: true,
        maxChars: KEYFRAME_RECIPE_NAME_MAX_CHARS,
        maxBytes: KEYFRAME_RECIPE_NAME_MAX_BYTES,
      });
      if (!nameCheck.ok) {
        setRecipeErrorField("name");
        setRecipeError(nameCheck.error);
        return;
      }
      const memoCheck = validateSingleLineText(newRecipeMemo, {
        fieldLabel: "用途メモ",
        required: false,
        maxChars: KEYFRAME_RECIPE_MEMO_MAX_CHARS,
        maxBytes: KEYFRAME_RECIPE_MEMO_MAX_BYTES,
      });
      if (!memoCheck.ok) {
        setRecipeErrorField("memo");
        setRecipeError(memoCheck.error);
        return;
      }
      const result = createKeyframeGraphRecipe(
        {
          label: nameCheck.value,
          memo: memoCheck.value,
          property,
          points: currentSnapshot.points,
          handles: currentSnapshot.handles,
        },
        savedRecipes,
      );
      if (!result.ok) {
        setRecipeErrorField("name");
        setRecipeError(result.error);
        return;
      }
      setSavedRecipes(result.nextRecipes);
      saveKeyframeGraphRecipes(result.nextRecipes);
      setNewRecipeName("");
      setNewRecipeMemo("");
      setRecipeError(null);
      setRecipeErrorField(null);
    });
  };

  const handleToggleFavoriteRecipe = (recipeId: string) => {
    runWithSyncLock(`fav-recipe:${recipeId}`, () => {
      const next = toggleKeyframeGraphRecipeFavorite(savedRecipes, recipeId);
      setSavedRecipes(next);
      saveKeyframeGraphRecipes(next);
    });
  };

  const handleApplyRecipe = (recipe: KeyframeGraphRecipe) => {
    runWithSyncLock("apply-recipe", () => {
      if (baseNodes.length > 0 && recipe.points.length > 0) {
        const count = Math.min(baseNodes.length, recipe.points.length);
        for (let i = 0; i < count; i += 1) {
          const node = baseNodes[i];
          const pt = recipe.points[i];
          onUpdateKeyframe({
            id: node.id,
            property: node.property,
            timeMs: clampKeyframeTimeMs(pt.timeMs, clip.durationMs),
            value: clampKeyframePropertyValue(node.property, pt.value),
            easing: easingFromKindAndHandles(pt.easingKind, pt.handles),
          });
        }
      }
      if (activeSegment && !activeSegment.isHold) {
        onUpdateSegmentHandles(activeSegment.k0.id, [
          recipe.handles[0],
          recipe.handles[1],
          recipe.handles[2],
          recipe.handles[3],
        ]);
      }
    });
  };

  const handleDeleteRecipe = (recipeId: string) => {
    runWithSyncLock(`delete-recipe:${recipeId}`, () => {
      const next = removeKeyframeGraphRecipe(savedRecipes, recipeId);
      setSavedRecipes(next);
      saveKeyframeGraphRecipes(next);
    });
  };

  const handleCopySharePreview = async () => {
    if (copyBusyRef.current) return;
    if (shareFormat === "json" && savedRecipes.length === 0) {
      clearCopyTimer();
      setShareNotice({
        kind: "error",
        text: "保存済みの独自レシピが0件のためJSONコピーはできません。",
      });
      return;
    }
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      clearCopyTimer();
      setShareNotice({
        kind: "error",
        text: "この環境ではクリップボードへのコピーに対応していません。",
      });
      return;
    }
    clearCopyTimer();
    const gen = copyGenRef.current;
    copyBusyRef.current = true;
    try {
      await navigator.clipboard.writeText(sharePreview);
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      setShareNotice({ kind: "ok", text: "プレビュー内容をコピーしました。" });
      copyTimerRef.current = setTimeout(() => {
        if (!mountedRef.current || gen !== copyGenRef.current) return;
        copyTimerRef.current = null;
        setShareNotice((prev) => (prev?.kind === "ok" ? null : prev));
      }, COPY_STATUS_RESET_MS);
    } catch {
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      clearCopyTimer();
      setShareNotice({ kind: "error", text: "クリップボードへのコピーに失敗しました。" });
    } finally {
      if (gen === copyGenRef.current) {
        copyBusyRef.current = false;
      }
    }
  };

  const handleExportSharePreview = () => {
    runWithSyncLock("export-share", () => {
      if (shareFormat === "markdown") {
        const md = formatKeyframeGraphPlanMarkdown(property, currentSnapshot.points, savedRecipes);
        triggerTextDownloadDeferred(
          md,
          "keyframe-graph-spec.md",
          "text/markdown;charset=utf-8",
          pendingBlobRevokesRef.current,
        );
        clearCopyTimer();
        setShareNotice({ kind: "ok", text: "動き指示表（Markdown）を書き出しました。" });
        return;
      }
      if (shareFormat === "csv") {
        const csv = formatKeyframeGraphPlanCsv(property, currentSnapshot.points, savedRecipes);
        triggerTextDownloadDeferred(
          csv,
          "keyframe-graph-spec.csv",
          "text/csv;charset=utf-8",
          pendingBlobRevokesRef.current,
        );
        clearCopyTimer();
        setShareNotice({ kind: "ok", text: "動き指示表（CSV）を書き出しました。" });
        return;
      }
      const packed = formatKeyframeGraphPackJson(savedRecipes);
      if (!packed.ok) {
        clearCopyTimer();
        setShareNotice({
          kind: "error",
          text: packed.error ?? "保存済みの独自レシピが0件のためJSON書き出しはできません。",
        });
        return;
      }
      triggerTextDownloadDeferred(
        packed.json,
        "keyframe-graph-pack.json",
        "application/json;charset=utf-8",
        pendingBlobRevokesRef.current,
      );
      clearCopyTimer();
      setShareNotice({ kind: "ok", text: "独自動きレシピパック（JSON）を書き出しました。" });
    });
  };

  const handleImportJson = () => {
    runWithSyncLock("import-json", () => {
      abortActiveFileReader();
      clearCopyTimer();
      const validation = validateJsonPackText(importText);
      if (!validation.ok) {
        setImportTextInvalid(true);
        setShareNotice({ kind: "error", text: validation.error });
        return;
      }
      const result = importKeyframeGraphPackJson(importText, savedRecipes, conflictPolicy);
      if (!result.ok) {
        setImportTextInvalid(true);
        setShareNotice({ kind: "error", text: result.error ?? "JSON取り込みに失敗しました。" });
        return;
      }
      const { added, overwritten, renamed, skipped, rejected } = result.summary;
      if (added + overwritten + renamed === 0) {
        setImportTextInvalid(true);
        setShareNotice({
          kind: "error",
          text: `有効な取り込み対象が0件のため下書きを保持しました（省略${skipped} / 除外${rejected}）。`,
        });
        return;
      }
      setSavedRecipes(result.nextRecipes);
      saveKeyframeGraphRecipes(result.nextRecipes);
      setImportTextInvalid(false);
      setShareNotice({
        kind: "ok",
        text: `取込完了: 追加${added} / 上書${overwritten} / 別名${renamed} / 省略${skipped} / 除外${rejected}`,
      });
      setImportText("");
    });
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const fileCheck = validateImportJsonFile(file);
    if (!fileCheck.ok) {
      abortActiveFileReader();
      clearCopyTimer();
      setShareNotice({ kind: "error", text: fileCheck.error });
      event.target.value = "";
      return;
    }
    abortActiveFileReader();
    clearCopyTimer();
    const gen = importFileGenRef.current;
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (!mountedRef.current || gen !== importFileGenRef.current) return;
      if (typeof reader.result !== "string") {
        setShareNotice({ kind: "error", text: "ファイルのテキスト形式を読み取れませんでした。" });
        return;
      }
      if (measureUtf8Bytes(reader.result) > MAX_IMPORT_FILE_BYTES) {
        setShareNotice({ kind: "error", text: "ファイル内容がサイズ上限（1MB）を超えています。" });
        return;
      }
      setImportText(reader.result);
      setImportTextInvalid(false);
      setShareNotice({ kind: "ok", text: `「${file.name}」を読み込みました。` });
    };
    reader.onerror = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (!mountedRef.current || gen !== importFileGenRef.current) return;
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (!mountedRef.current || gen !== importFileGenRef.current) return;
      setShareNotice({ kind: "error", text: "ファイルの読み込みが中断されました。" });
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  const channelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const channel of KEYFRAME_GRAPH_CHANNELS) {
      counts.set(
        channel.id,
        clip.keyframes.filter((kf) => channel.properties.includes(kf.property)).length,
      );
    }
    return counts;
  }, [clip.keyframes]);

  const pointerToSvgCoords = (clientX: number, clientY: number): { svgX: number; svgY: number } => {
    const svg = svgRef.current;
    if (!svg) return { svgX: viewport.padLeft, svgY: viewport.padTop };
    const rect = svg.getBoundingClientRect();
    return {
      svgX: ((clientX - rect.left) / Math.max(1, rect.width)) * viewport.width,
      svgY: ((clientY - rect.top) / Math.max(1, rect.height)) * viewport.height,
    };
  };

  const commitNodeUpdate = (node: KeyframeCurveNode, nextTimeMs: number, nextValue: number) => {
    onUpdateKeyframe({
      id: node.id,
      property: node.property,
      timeMs: clampKeyframeTimeMs(nextTimeMs, clip.durationMs),
      value: clampKeyframePropertyValue(node.property, nextValue),
      easing: node.easing,
    });
  };

  const releasePointerCaptureSafely = useCallback(
    (el: SVGSVGElement | null, pointerId: number | null | undefined) => {
      if (!el || pointerId === null || pointerId === undefined) return;
      try {
        if (
          typeof el.hasPointerCapture === "function" &&
          typeof el.releasePointerCapture === "function" &&
          el.hasPointerCapture(pointerId)
        ) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Synthetic events or detached elements may throw on pointer capture release
      }
    },
    [],
  );

  const clearDragDrafts = useCallback(() => {
    const pointerIdToRelease = activePointerIdRef.current;
    activePointerIdRef.current = null;
    dragRef.current = null;
    draftNodePosRef.current = null;
    draftHandlesRef.current = null;
    setActiveDrag(null);
    setDraftNodePos(null);
    setDraftHandles(null);
    releasePointerCaptureSafely(svgRef.current, pointerIdToRelease);
  }, [releasePointerCaptureSafely]);

  const setPointerCaptureSafely = (el: SVGSVGElement | null, pointerId: number) => {
    if (!el || typeof el.setPointerCapture !== "function") return;
    try {
      el.setPointerCapture(pointerId);
    } catch {
      // Synthetic events in tests may not support pointer capture
    }
  };

  useEffect(() => {
    if (!activeDrag || typeof window === "undefined") return;
    const handleDragEscapeKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      if (isImeComposingKeyEvent(ev) || ev.repeat) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      clearDragDrafts();
    };
    const handleWindowBlur = () => {
      clearDragDrafts();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        clearDragDrafts();
      }
    };
    window.addEventListener("keydown", handleDragEscapeKeyDown, true);
    window.addEventListener("blur", handleWindowBlur);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      window.removeEventListener("keydown", handleDragEscapeKeyDown, true);
      window.removeEventListener("blur", handleWindowBlur);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [activeDrag, clearDragDrafts]);

  const prevClipIdRef = useRef<string>(clip.id);
  const prevPropertyRef = useRef<KeyframePropertyDto>(property);
  useEffect(() => {
    const clipChanged = prevClipIdRef.current !== clip.id;
    const propertyChanged = prevPropertyRef.current !== property;
    if (!clipChanged && !propertyChanged) return;
    prevClipIdRef.current = clip.id;
    prevPropertyRef.current = property;

    clearDragDrafts();
    suppressHandleBlurRef.current = {};
    suppressShiftBlurRef.current = false;
    setHandleDrafts({});
    setHandleErrors({});
    setShiftDeltaError(null);
    setPanelAlert(null);

    if (clipChanged) {
      abortActiveFileReader();
      clearCopyTimer();
      copyBusyRef.current = false;
      lastValidShiftDeltaRef.current = "250";
      setShiftDeltaDraft("250");
      setCustomPresetName("");
      setCustomPresetNameError(null);
      setCustomPresetStatus(null);
      setNewRecipeName("");
      setNewRecipeMemo("");
      setRecipeError(null);
      setRecipeErrorField(null);
      setImportText("");
      setImportTextInvalid(false);
      setShareNotice(null);
      setSnapshotA(null);
      setSnapshotB(null);
    }
  }, [clip.id, property, clearDragDrafts, abortActiveFileReader, clearCopyTimer]);

  useEffect(() => {
    mountedRef.current = true;
    const pendingRevokes = pendingBlobRevokesRef.current;
    return () => {
      mountedRef.current = false;
      abortActiveFileReader();
      clearCopyTimer();
      copyBusyRef.current = false;
      for (const [url, timerId] of pendingRevokes.entries()) {
        clearTimeout(timerId);
        if (typeof URL !== "undefined") {
          URL.revokeObjectURL(url);
        }
      }
      pendingRevokes.clear();
      activePointerIdRef.current = null;
      dragRef.current = null;
      draftNodePosRef.current = null;
      draftHandlesRef.current = null;
    };
  }, [abortActiveFileReader, clearCopyTimer]);

  const handleNodePointerDown = (
    e: ReactPointerEvent<SVGPolygonElement>,
    node: KeyframeCurveNode,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectKeyframe(node.id);
    const target: DragTarget = { kind: "node", keyframeId: node.id };
    const initial = { id: node.id, timeMs: node.timeMs, value: node.value };
    activePointerIdRef.current = e.pointerId;
    dragRef.current = target;
    draftNodePosRef.current = initial;
    draftHandlesRef.current = null;
    setActiveDrag(target);
    setDraftNodePos(initial);
    setDraftHandles(null);
    setPointerCaptureSafely(svgRef.current, e.pointerId);
  };

  const handleBezierPointerDown = (
    e: ReactPointerEvent<SVGCircleElement>,
    handleKind: "out" | "in",
  ) => {
    if (e.button !== 0 || !activeSegment) return;
    e.stopPropagation();
    const target: DragTarget = {
      kind: "handle",
      handleKind,
      startNodeId: activeSegment.k0.id,
    };
    const initialHandles: KeyframeBezierHandles = [...activeSegment.handles];
    activePointerIdRef.current = e.pointerId;
    dragRef.current = target;
    draftNodePosRef.current = null;
    draftHandlesRef.current = {
      startNodeId: activeSegment.k0.id,
      initialHandles,
      handles: initialHandles,
      moved: false,
    };
    setActiveDrag(target);
    setDraftNodePos(null);
    setDraftHandles({ startNodeId: activeSegment.k0.id, handles: initialHandles });
    setPointerCaptureSafely(svgRef.current, e.pointerId);
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || dragRef.current !== null) return;
    const { svgX, svgY } = pointerToSvgCoords(e.clientX, e.clientY);
    const { timeMs } = svgPointToGraph(svgX, svgY, viewport, property);
    onSeekLocalMs(timeMs);
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const { svgX, svgY } = pointerToSvgCoords(e.clientX, e.clientY);

    if (drag.kind === "node") {
      const next = svgPointToGraph(svgX, svgY, viewport, property);
      const nextDraft = { id: drag.keyframeId, timeMs: next.timeMs, value: next.value };
      draftNodePosRef.current = nextDraft;
      setDraftNodePos(nextDraft);
      return;
    }

    if (drag.kind === "handle" && activeSegment && activeSegment.k0.id === drag.startNodeId) {
      const currentHandles = draftHandlesRef.current?.handles ?? activeSegment.handles;
      const nextHandles = svgPointToSegmentHandle(
        svgX,
        svgY,
        activeSegment.k0,
        activeSegment.k1,
        drag.handleKind,
        currentHandles,
        viewport,
      );
      const initialHandles = draftHandlesRef.current?.initialHandles ?? activeSegment.handles;
      draftHandlesRef.current = {
        startNodeId: activeSegment.k0.id,
        initialHandles,
        handles: nextHandles,
        moved: haveBezierHandlesChanged(initialHandles, nextHandles),
      };
      setDraftHandles({ startNodeId: activeSegment.k0.id, handles: nextHandles });
    }
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    const latestNodeDraft = draftNodePosRef.current;
    const latestHandleDraft = draftHandlesRef.current;
    clearDragDrafts();
    releasePointerCaptureSafely(e.currentTarget, e.pointerId);

    if (drag.kind === "node" && latestNodeDraft) {
      const original = baseNodes.find((n) => n.id === latestNodeDraft.id);
      if (
        original &&
        (original.timeMs !== latestNodeDraft.timeMs || original.value !== latestNodeDraft.value)
      ) {
        commitNodeUpdate(original, latestNodeDraft.timeMs, latestNodeDraft.value);
      }
      return;
    }

    if (
      drag.kind === "handle" &&
      latestHandleDraft &&
      haveBezierHandlesChanged(latestHandleDraft.initialHandles, latestHandleDraft.handles)
    ) {
      onUpdateSegmentHandles(latestHandleDraft.startNodeId, latestHandleDraft.handles);
    }
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    clearDragDrafts();
    releasePointerCaptureSafely(e.currentTarget, e.pointerId);
  };

  const handleNodeKeyDown = (e: ReactKeyboardEvent<SVGPolygonElement>, node: KeyframeCurveNode) => {
    if (isImeComposingKeyEvent(e)) return;
    const timeStep = e.shiftKey ? 250 : 50;
    const valStep = e.shiftKey ? propMeta.step * 5 : propMeta.step;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs - timeStep, node.value);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs + timeStep, node.value);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs, node.value + valStep);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs, node.value - valStep);
    }
  };

  const handleBezierKeyDown = (
    e: ReactKeyboardEvent<SVGCircleElement>,
    handleKind: "out" | "in",
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (!activeSegment) return;
    const step = e.shiftKey ? 0.1 : 0.03;
    const [x1, y1, x2, y2] = activeSegment.handles;
    let next: KeyframeBezierHandles | null = null;

    if (handleKind === "out") {
      if (e.key === "ArrowLeft") next = [x1 - step, y1, x2, y2];
      else if (e.key === "ArrowRight") next = [x1 + step, y1, x2, y2];
      else if (e.key === "ArrowUp") next = [x1, y1 + step, x2, y2];
      else if (e.key === "ArrowDown") next = [x1, y1 - step, x2, y2];
    } else {
      if (e.key === "ArrowLeft") next = [x1, y1, x2 - step, y2];
      else if (e.key === "ArrowRight") next = [x1, y1, x2 + step, y2];
      else if (e.key === "ArrowUp") next = [x1, y1, x2, y2 + step];
      else if (e.key === "ArrowDown") next = [x1, y1, x2, y2 - step];
    }

    if (next) {
      e.preventDefault();
      onUpdateSegmentHandles(activeSegment.k0.id, clampBezierHandles(next, 2));
    }
  };

  const handleNumericHandleChange = (index: 0 | 1 | 2 | 3, label: string, raw: string) => {
    suppressHandleBlurRef.current[index] = false;
    setHandleDrafts((prev) => ({ ...prev, [index]: raw }));
    const min = index === 0 || index === 2 ? MIN_HANDLE_X : MIN_HANDLE_Y;
    const max = index === 0 || index === 2 ? MAX_HANDLE_X : MAX_HANDLE_Y;
    const parsed = parseStrictBoundedNumber(raw, {
      label: `制御点 ${label}`,
      min,
      max,
      integer: false,
    });
    if (!parsed.ok) {
      setHandleErrors((prev) => ({ ...prev, [index]: parsed.error }));
      return;
    }
    setHandleErrors((prev) => {
      if (!(index in prev)) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
    if (!activeSegment) return;
    const next: [number, number, number, number] = [...activeSegment.handles];
    next[index] = Number(parsed.value.toFixed(2));
    onUpdateSegmentHandles(activeSegment.k0.id, clampBezierHandles(next, 2));
  };

  const handleNumericHandleBlur = (index: 0 | 1 | 2 | 3, label: string) => {
    if (suppressHandleBlurRef.current[index]) {
      suppressHandleBlurRef.current[index] = false;
      return;
    }
    const raw = handleDrafts[index];
    if (raw === undefined) return;
    const min = index === 0 || index === 2 ? MIN_HANDLE_X : MIN_HANDLE_Y;
    const max = index === 0 || index === 2 ? MAX_HANDLE_X : MAX_HANDLE_Y;
    const parsed = parseStrictBoundedNumber(raw, {
      label: `制御点 ${label}`,
      min,
      max,
      integer: false,
    });
    if (!parsed.ok) {
      setHandleErrors((prev) => ({ ...prev, [index]: parsed.error }));
      return;
    }
    setHandleDrafts((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    setHandleErrors((prev) => {
      if (!(index in prev)) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  const handleNumericHandleKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement>,
    index: 0 | 1 | 2 | 3,
    label: string,
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      suppressHandleBlurRef.current[index] = true;
      setHandleDrafts((prev) => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
      setHandleErrors((prev) => {
        if (!(index in prev)) return prev;
        const next = { ...prev };
        delete next[index];
        return next;
      });
      e.currentTarget.blur();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      const raw = handleDrafts[index] ?? activeSegment?.handles[index].toFixed(2) ?? "";
      const min = index === 0 || index === 2 ? MIN_HANDLE_X : MIN_HANDLE_Y;
      const max = index === 0 || index === 2 ? MAX_HANDLE_X : MAX_HANDLE_Y;
      const parsed = parseStrictBoundedNumber(raw, {
        label: `制御点 ${label}`,
        min,
        max,
        integer: false,
      });
      if (!parsed.ok) {
        setHandleErrors((prev) => ({ ...prev, [index]: parsed.error }));
        return;
      }
      setHandleDrafts((prev) => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
      setHandleErrors((prev) => {
        if (!(index in prev)) return prev;
        const next = { ...prev };
        delete next[index];
        return next;
      });
      if (activeSegment) {
        const next: [number, number, number, number] = [...activeSegment.handles];
        next[index] = Number(parsed.value.toFixed(2));
        onUpdateSegmentHandles(activeSegment.k0.id, clampBezierHandles(next, 2));
      }
    }
  };

  const handleShiftDeltaChange = (raw: string) => {
    suppressShiftBlurRef.current = false;
    setShiftDeltaDraft(raw);
    const parsed = parseStrictBoundedNumber(raw, {
      label: "一括シフト時間 (ms)",
      min: -KEYFRAME_GRAPH_MAX_TIME_MS,
      max: KEYFRAME_GRAPH_MAX_TIME_MS,
      integer: true,
    });
    if (!parsed.ok) {
      setShiftDeltaError(parsed.error);
      return;
    }
    lastValidShiftDeltaRef.current = String(parsed.value);
    setShiftDeltaError(null);
  };

  const handleShiftApply = () => {
    runWithSyncLock("shift-apply", () => {
      if (!onShiftSeriesTime || nodes.length === 0) return;
      const parsed = parseStrictBoundedNumber(shiftDeltaDraft, {
        label: "一括シフト時間 (ms)",
        min: -KEYFRAME_GRAPH_MAX_TIME_MS,
        max: KEYFRAME_GRAPH_MAX_TIME_MS,
        integer: true,
      });
      if (!parsed.ok) {
        setShiftDeltaError(parsed.error);
        return;
      }
      lastValidShiftDeltaRef.current = String(parsed.value);
      setShiftDeltaError(null);
      setShiftDeltaDraft(String(parsed.value));
      onShiftSeriesTime(parsed.value);
    });
  };

  const handleSaveCustomPresetAction = () => {
    if (!activeSegment || activeSegment.isHold || !onSaveCustomPreset) return;
    runWithSyncLock("save-custom-preset", () => {
      const check = validateSingleLineText(customPresetName, {
        fieldLabel: "カスタム緩急プリセット名",
        required: true,
        maxChars: CUSTOM_PRESET_NAME_MAX_CHARS,
        maxBytes: CUSTOM_PRESET_NAME_MAX_BYTES,
      });
      if (!check.ok) {
        setCustomPresetNameError(check.error);
        setCustomPresetStatus({ ok: false, message: check.error });
        return;
      }
      const res = onSaveCustomPreset(check.value, activeSegment.handles);
      setCustomPresetNameError(res.ok ? null : res.message);
      setCustomPresetStatus({ ok: res.ok, message: res.message });
      if (res.ok) setCustomPresetName("");
    });
  };

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || isImeComposingKeyEvent(e) || e.defaultPrevented) return;
    if (activeDrag) return;
    if (isSelectFocusTarget(e.target) || isTextOrNumericInputTarget(e.target)) return;

    const visibleShareNotice = shareDrawerOpen ? shareNotice : null;
    const visibleRecipeError = recipesDrawerOpen ? recipeError : null;
    const hasVisibleNotice = Boolean(
      panelAlert || visibleShareNotice || visibleRecipeError || customPresetStatus || storageNotice,
    );
    if (hasVisibleNotice) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (panelAlert) {
        setPanelAlert(null);
        return;
      }
      if (visibleShareNotice) {
        clearCopyTimer();
        setShareNotice(null);
        setImportTextInvalid(false);
        return;
      }
      if (visibleRecipeError) {
        setRecipeError(null);
        setRecipeErrorField(null);
        return;
      }
      if (customPresetStatus) {
        setCustomPresetStatus(null);
        setCustomPresetNameError(null);
        return;
      }
      setStorageNotice(null);
      return;
    }

    if (shareDrawerOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setShareDrawerOpen(false);
      return;
    }
    if (recipesDrawerOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setRecipesDrawerOpen(false);
    }
  };

  const makeValueTickKey = createUniqueKeyFactory();
  const makeTimeTickKey = createUniqueKeyFactory();
  const makeNodeKey = createUniqueKeyFactory();
  const makeRecipeKey = createUniqueKeyFactory();
  const makeCustomPresetKey = createUniqueKeyFactory();
  const activeHandleErrorEntries = Object.entries(handleErrors).filter(
    (entry): entry is [string, string] => Boolean(entry[1]),
  );

  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const plotBottom = viewport.height - viewport.padBottom;
  const flatY = graphPointToSvg(0, fallbackValue, viewport).svgY;

  return (
    <section
      data-testid="keyframe-graph-editor"
      aria-label="スプラインキーフレームグラフエディタ"
      onKeyDown={handlePanelKeyDown}
      className="min-w-0 max-w-full space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
    >
      {/* Header: Title + Live Value Readout */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
        <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
          <Activity className="h-3 w-3" style={{ color: readoutColorVar }} />
          スプライングラフ
        </span>
        <div className="flex items-center gap-1.5 tabular-nums text-[var(--text-secondary)]">
          <span style={{ color: readoutColorVar }} className="font-semibold">
            {evaluatedNow.value.toFixed(precision)}
            {propMeta.unit}
          </span>
          <span>@ {(playheadLocalMs / 1000).toFixed(2)}s</span>
        </div>
      </div>

      {/* Compact Dedicated Operations Toolbar: History / A-B Compare / Drawers */}
      <div
        data-testid="keyframe-graph-ops-toolbar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
      >
        <button
          type="button"
          data-testid="keyframe-graph-undo-btn"
          disabled={!canUndo}
          onClick={handleUndoGraph}
          title="1つ前のグラフ状態に戻す"
          className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Undo2 className="h-2.5 w-2.5" />
          <span>戻す</span>
        </button>
        <button
          type="button"
          data-testid="keyframe-graph-redo-btn"
          disabled={!canRedo}
          onClick={handleRedoGraph}
          title="戻したグラフ状態をやり直す"
          className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Redo2 className="h-2.5 w-2.5" />
          <span>進む</span>
        </button>
        <span
          data-testid="keyframe-graph-history-count"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          履歴 {history.index + 1}/{KEYFRAME_GRAPH_HISTORY_MAX}
        </span>
        <button
          type="button"
          data-testid="keyframe-graph-record-a-btn"
          onClick={() => runWithSyncLock("record-a", () => setSnapshotA(currentSnapshot))}
          className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          案A記録
        </button>
        {snapshotA && (
          <button
            type="button"
            data-testid="keyframe-graph-apply-a-btn"
            onClick={() => runWithSyncLock("apply-a", () => applyGraphSnapshot(snapshotA))}
            className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
          >
            案A
          </button>
        )}
        <button
          type="button"
          data-testid="keyframe-graph-record-b-btn"
          onClick={() => runWithSyncLock("record-b", () => setSnapshotB(currentSnapshot))}
          className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          案B記録
        </button>
        {snapshotB && (
          <button
            type="button"
            data-testid="keyframe-graph-apply-b-btn"
            onClick={() => runWithSyncLock("apply-b", () => applyGraphSnapshot(snapshotB))}
            className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
          >
            案B
          </button>
        )}
        {snapshotA && snapshotB && (
          <span
            data-testid="keyframe-graph-ab-diff"
            className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums"
          >
            差分 {abDiff.count}項目
          </span>
        )}
        <button
          type="button"
          data-testid="keyframe-graph-recipes-toggle"
          aria-expanded={recipesDrawerOpen}
          onClick={() => setRecipesDrawerOpen((v) => !v)}
          className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
            recipesDrawerOpen
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Star className="h-2.5 w-2.5" />
          <span>独自 ({savedRecipes.length})</span>
        </button>
        <button
          type="button"
          data-testid="keyframe-graph-share-toggle"
          aria-expanded={shareDrawerOpen}
          onClick={() => setShareDrawerOpen((v) => !v)}
          className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
            shareDrawerOpen
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FileJson className="h-2.5 w-2.5" />
          <span>共有</span>
        </button>
      </div>

      {panelAlert && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="keyframe-graph-panel-alert"
          className="flex min-w-0 items-center justify-between gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 break-words">{panelAlert}</span>
          <button type="button" onClick={() => setPanelAlert(null)} className="shrink-0 underline">
            閉じる
          </button>
        </div>
      )}

      {storageNotice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="keyframe-graph-storage-notice"
          className="flex min-w-0 items-center justify-between gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <span className="min-w-0 break-words">{storageNotice}</span>
          <button
            type="button"
            onClick={() => setStorageNotice(null)}
            className="shrink-0 underline"
          >
            閉じる
          </button>
        </div>
      )}

      {/* Collapsible Custom Motion Curve Recipes Drawer */}
      {recipesDrawerOpen && (
        <div
          data-testid="keyframe-graph-recipes-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <label className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5">
            <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
            <input
              type="search"
              aria-label="独自動きレシピを検索"
              data-testid="keyframe-graph-recipes-search"
              value={recipeQuery}
              onChange={(e) => setRecipeQuery(e.target.value)}
              placeholder="名前・メモ・項目で検索"
              className="min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none"
            />
          </label>
          <div className="space-y-1">
            <input
              type="text"
              aria-label="独自動きレシピ名"
              data-testid="keyframe-graph-recipe-name-input"
              aria-invalid={recipeErrorField === "name" ? true : undefined}
              aria-describedby={
                recipeErrorField === "name" && recipeError
                  ? "keyframe-graph-recipe-error"
                  : undefined
              }
              value={newRecipeName}
              onChange={(e) => {
                setNewRecipeName(e.target.value);
                if (recipeError) {
                  setRecipeError(null);
                  setRecipeErrorField(null);
                }
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (!e.repeat) handleSaveRecipe();
                }
              }}
              placeholder="レシピ名（例: 緩急ズーム）"
              className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
            />
            <div className="flex items-center gap-1">
              <input
                type="text"
                aria-label="独自動きレシピメモ"
                data-testid="keyframe-graph-recipe-memo-input"
                aria-invalid={recipeErrorField === "memo" ? true : undefined}
                aria-describedby={
                  recipeErrorField === "memo" && recipeError
                    ? "keyframe-graph-recipe-error"
                    : undefined
                }
                value={newRecipeMemo}
                onChange={(e) => {
                  setNewRecipeMemo(e.target.value);
                  if (recipeError) {
                    setRecipeError(null);
                    setRecipeErrorField(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!e.repeat) handleSaveRecipe();
                  }
                }}
                placeholder="用途メモ（任意）"
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="keyframe-graph-recipe-save-btn"
                onClick={handleSaveRecipe}
                className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <BookmarkPlus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>保存</span>
              </button>
            </div>
          </div>

          {recipeError && (
            <div
              id="keyframe-graph-recipe-error"
              role="alert"
              aria-live="assertive"
              data-testid="keyframe-graph-recipe-error"
              className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {recipeError}
            </div>
          )}

          {filteredRecipes.length === 0 ? (
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
              {savedRecipes.length === 0
                ? "保存済みの独自動きレシピはありません。"
                : "検索条件に一致するレシピがありません。"}
            </div>
          ) : (
            <div className="max-h-[136px] space-y-1 overflow-y-auto">
              {filteredRecipes.map((item) => (
                <div
                  key={makeRecipeKey(item.id)}
                  data-testid={`keyframe-graph-recipe-card-${item.id}`}
                  className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1"
                >
                  <button
                    type="button"
                    data-testid={`keyframe-graph-recipe-fav-${item.id}`}
                    aria-pressed={item.favorite}
                    aria-label={
                      item.favorite ? `${item.label} の固定解除` : `${item.label} を先頭固定`
                    }
                    onClick={() => handleToggleFavoriteRecipe(item.id)}
                    className={`shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--bg-hover)] ${
                      item.favorite ? "text-[var(--tone-amber-fg)]" : "text-[var(--text-secondary)]"
                    }`}
                  >
                    <Star className="h-2.5 w-2.5" fill={item.favorite ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    data-testid={`keyframe-graph-recipe-apply-${item.id}`}
                    onClick={() => handleApplyRecipe(item)}
                    className="min-w-0 flex-1 rounded-[2px] text-left hover:bg-[var(--bg-hover)]"
                  >
                    <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                      {item.label}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                      {getKeyframePropertyMeta(item.property).label} · {item.points.length}点
                      {item.memo ? ` · ${item.memo}` : ""}
                    </div>
                  </button>
                  <button
                    type="button"
                    data-testid={`keyframe-graph-recipe-delete-${item.id}`}
                    aria-label={`${item.label} を削除`}
                    onClick={() => handleDeleteRecipe(item.id)}
                    className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible 3-Format Spec Share & Safe JSON Import Drawer */}
      {shareDrawerOpen && (
        <div
          data-testid="keyframe-graph-share-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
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
                  data-testid={`keyframe-graph-share-tab-${tab.id}`}
                  aria-pressed={shareFormat === tab.id}
                  onClick={() => {
                    clearCopyTimer();
                    copyBusyRef.current = false;
                    setShareFormat(tab.id);
                    setShareNotice(null);
                    setImportTextInvalid(false);
                  }}
                  className={`h-[20px] rounded-[2px] border px-1.5 text-[10px] font-medium ${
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
                data-testid="keyframe-graph-share-copy-btn"
                onClick={() => void handleCopySharePreview()}
                className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-2.5 w-2.5" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="keyframe-graph-share-export-btn"
                onClick={handleExportSharePreview}
                className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>書出</span>
              </button>
            </div>
          </div>

          <textarea
            readOnly
            aria-label="動き指示表・共有プレビュー"
            data-testid="keyframe-graph-share-preview"
            rows={4}
            value={sharePreview}
            className="w-full min-w-0 max-w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] outline-none"
          />

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="flex min-w-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span className="shrink-0 whitespace-nowrap">重複時の扱い:</span>
                <select
                  data-testid="keyframe-graph-conflict-policy"
                  value={conflictPolicy}
                  onChange={(e) =>
                    setConflictPolicy(e.target.value as KeyframeGraphImportConflictPolicy)
                  }
                  className="h-[20px] min-w-0 max-w-full rounded-[2px] border px-1 text-[10px]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </label>
              <div className="flex items-center gap-1">
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  data-testid="keyframe-graph-import-file-btn"
                  onClick={() => importFileRef.current?.click()}
                  className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Upload className="h-2.5 w-2.5" />
                  <span>選択</span>
                </button>
                <button
                  type="button"
                  data-testid="keyframe-graph-import-run-btn"
                  onClick={handleImportJson}
                  className="inline-flex h-[20px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  取り込み
                </button>
              </div>
            </div>
            <textarea
              aria-label="取り込むJSONキーフレームパック"
              data-testid="keyframe-graph-import-input"
              aria-invalid={importTextInvalid ? true : undefined}
              aria-describedby={
                importTextInvalid && shareNotice ? "keyframe-graph-share-notice" : undefined
              }
              rows={2}
              value={importText}
              onChange={(e) => {
                abortActiveFileReader();
                setImportText(e.target.value);
                if (importTextInvalid) {
                  setImportTextInvalid(false);
                  if (shareNotice?.kind === "error") setShareNotice(null);
                }
              }}
              placeholder="JSONパックを貼り付け"
              className="w-full min-w-0 max-w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </div>

          {shareNotice && (
            <div
              id="keyframe-graph-share-notice"
              role={shareNotice.kind === "error" ? "alert" : "status"}
              aria-live={shareNotice.kind === "error" ? "assertive" : "polite"}
              data-testid="keyframe-graph-share-notice"
              className={`min-w-0 break-words rounded-[2px] border px-2 py-0.5 text-[10px] ${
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

      {/* Property Channel Switcher (Zoom / Pos X / Pos Y / Rotation / Opacity / Crop) */}
      <fieldset
        aria-label="グラフ表示プロパティ"
        className="m-0 grid grid-cols-3 gap-1 border-0 p-0"
      >
        {KEYFRAME_GRAPH_CHANNELS.map((channel) => {
          const active = activeChannel.id === channel.id;
          const count = channelCounts.get(channel.id) ?? 0;
          return (
            <button
              key={channel.id}
              type="button"
              data-graph-channel={channel.id}
              aria-pressed={active}
              onClick={() => {
                if (!active) {
                  onSelectProperty(channel.defaultProperty);
                }
              }}
              className={`flex h-[22px] min-w-0 items-center justify-between gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex min-w-0 items-center gap-1 truncate whitespace-nowrap">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: channel.color }}
                />
                <span className="truncate whitespace-nowrap">{channel.label}</span>
              </span>
              {count > 0 && (
                <span className="rounded-[2px] bg-[var(--bg-canvas)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </fieldset>

      {/* Crop Sub-property selector when Crop channel is active */}
      {activeChannel.id === "crop" && (
        <div
          data-testid="keyframe-crop-subchannels"
          className="grid grid-cols-4 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
        >
          {CROP_SUB_PROPERTIES.map((sub) => {
            const active = property === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectProperty(sub.id)}
                className={`h-[18px] min-w-0 truncate whitespace-nowrap rounded-[2px] text-[10px] font-medium ${
                  active
                    ? "border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                切り抜き{sub.shortLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* Interactive SVG Spline Curve Canvas */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          role="img"
          aria-label={`${propMeta.label} キーフレームスプライングラフ (${nodes.length} 点)`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerCancel}
          onLostPointerCapture={handleSvgPointerCancel}
          className="block h-[176px] w-full touch-none select-none"
        >
          {/* Plot background */}
          <rect
            data-testid="keyframe-graph-plot-bg"
            x={plotLeft}
            y={plotTop}
            width={plotRight - plotLeft}
            height={plotBottom - plotTop}
            style={{ fill: "var(--bg-panel)", stroke: "var(--border-default)" }}
            strokeWidth="1"
          />

          {/* Horizontal value grid lines + labels */}
          {ticks.valueTicks.map((tick) => (
            <g key={makeValueTickKey(`v_${tick.svgY.toFixed(1)}`)}>
              <line
                x1={plotLeft}
                y1={tick.svgY}
                x2={plotRight}
                y2={tick.svgY}
                style={{ stroke: "var(--border-subtle)" }}
                strokeWidth="1"
              />
              <text
                x={plotLeft - 4}
                y={tick.svgY + 3}
                textAnchor="end"
                style={{ fill: "var(--text-secondary)" }}
                fontSize="10"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Vertical time grid lines + labels */}
          {ticks.timeTicks.map((tick) => (
            <g key={makeTimeTickKey(`t_${tick.timeMs}`)}>
              <line
                x1={tick.svgX}
                y1={plotTop}
                x2={tick.svgX}
                y2={plotBottom}
                style={{ stroke: "var(--border-subtle)" }}
                strokeWidth="1"
              />
              <text
                x={tick.svgX}
                y={viewport.height - 4}
                textAnchor="middle"
                style={{ fill: "var(--text-secondary)" }}
                fontSize="10"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Flat baseline when no keyframes exist */}
          {nodes.length === 0 && (
            <line
              x1={plotLeft}
              y1={flatY}
              x2={plotRight}
              y2={flatY}
              stroke={accentColor}
              strokeOpacity="0.45"
              strokeWidth="1.25"
              strokeDasharray="4 3"
            />
          )}

          {/* Hold-before / hold-after dashed lines */}
          {curveGeometry.leadInPath && (
            <path
              d={curveGeometry.leadInPath}
              fill="none"
              stroke={accentColor}
              strokeOpacity="0.4"
              strokeWidth="1.25"
              strokeDasharray="3 3"
            />
          )}
          {curveGeometry.leadOutPath && (
            <path
              d={curveGeometry.leadOutPath}
              fill="none"
              stroke={accentColor}
              strokeOpacity="0.4"
              strokeWidth="1.25"
              strokeDasharray="3 3"
            />
          )}

          {/* Subtle gradient fill beneath active spline */}
          {curveGeometry.areaPath && (
            <path d={curveGeometry.areaPath} fill={accentColor} fillOpacity="0.1" stroke="none" />
          )}

          {/* Main cubic-bezier spline path */}
          {curveGeometry.activePath && (
            <path
              data-testid="keyframe-graph-curve"
              d={curveGeometry.activePath}
              fill="none"
              stroke={accentColor}
              strokeWidth="2"
            />
          )}

          {/* Active segment Bezier tangent arms & draggable handles (hidden on Hold step segments) */}
          {activeSegment && !activeSegment.isHold && (
            <g data-testid="keyframe-bezier-handles">
              <line
                x1={activeSegment.svg.p0.svgX}
                y1={activeSegment.svg.p0.svgY}
                x2={activeSegment.svg.cp1.svgX}
                y2={activeSegment.svg.cp1.svgY}
                style={{ stroke: "var(--bezier-p1-fg)" }}
                strokeOpacity="0.8"
                strokeWidth="1.2"
              />
              <line
                x1={activeSegment.svg.p3.svgX}
                y1={activeSegment.svg.p3.svgY}
                x2={activeSegment.svg.cp2.svgX}
                y2={activeSegment.svg.cp2.svgY}
                style={{ stroke: "var(--bezier-p2-fg)" }}
                strokeOpacity="0.8"
                strokeWidth="1.2"
              />

              <circle
                role="slider"
                tabIndex={0}
                data-graph-handle="out"
                aria-label={`開始ベジェハンドル P1 (x1=${activeSegment.handles[0].toFixed(2)}, y1=${activeSegment.handles[1].toFixed(2)})`}
                aria-valuemin={MIN_HANDLE_X}
                aria-valuemax={MAX_HANDLE_X}
                aria-valuenow={activeSegment.handles[0]}
                cx={activeSegment.svg.cp1.svgX}
                cy={activeSegment.svg.cp1.svgY}
                r={activeDrag?.kind === "handle" && activeDrag.handleKind === "out" ? 5.5 : 4.5}
                style={{
                  fill:
                    activeDrag?.kind === "handle" && activeDrag.handleKind === "out"
                      ? "var(--bezier-p1-fg)"
                      : "var(--bg-panel)",
                  stroke: "var(--bezier-p1-fg)",
                }}
                strokeWidth="1.75"
                onPointerDown={(e) => handleBezierPointerDown(e, "out")}
                onKeyDown={(e) => handleBezierKeyDown(e, "out")}
                className="cursor-grab outline-none"
              >
                <title>{`P1 (${activeSegment.handles[0].toFixed(2)}, ${activeSegment.handles[1].toFixed(2)}) ドラッグで開始側カーブを調整`}</title>
              </circle>

              <circle
                role="slider"
                tabIndex={0}
                data-graph-handle="in"
                aria-label={`終了ベジェハンドル P2 (x2=${activeSegment.handles[2].toFixed(2)}, y2=${activeSegment.handles[3].toFixed(2)})`}
                aria-valuemin={MIN_HANDLE_X}
                aria-valuemax={MAX_HANDLE_X}
                aria-valuenow={activeSegment.handles[2]}
                cx={activeSegment.svg.cp2.svgX}
                cy={activeSegment.svg.cp2.svgY}
                r={activeDrag?.kind === "handle" && activeDrag.handleKind === "in" ? 5.5 : 4.5}
                style={{
                  fill:
                    activeDrag?.kind === "handle" && activeDrag.handleKind === "in"
                      ? "var(--bezier-p2-fg)"
                      : "var(--bg-panel)",
                  stroke: "var(--bezier-p2-fg)",
                }}
                strokeWidth="1.75"
                onPointerDown={(e) => handleBezierPointerDown(e, "in")}
                onKeyDown={(e) => handleBezierKeyDown(e, "in")}
                className="cursor-grab outline-none"
              >
                <title>{`P2 (${activeSegment.handles[2].toFixed(2)}, ${activeSegment.handles[3].toFixed(2)}) ドラッグで終了側カーブを調整`}</title>
              </circle>
            </g>
          )}

          {/* Hold segment corner indicator when active segment uses Hold interpolation */}
          {activeSegment?.isHold && (
            <g data-testid="keyframe-hold-segment-indicator">
              <circle
                cx={activeSegment.svg.p3.svgX}
                cy={activeSegment.svg.p0.svgY}
                r={3}
                style={{ fill: "var(--bg-panel)" }}
                stroke={accentColor}
                strokeWidth="1.5"
              />
            </g>
          )}

          {/* Current Playhead Vertical Line + Evaluated Dot */}
          <g data-testid="keyframe-graph-playhead">
            <line
              x1={playheadSvg.svgX}
              y1={plotTop}
              x2={playheadSvg.svgX}
              y2={plotBottom}
              style={{ stroke: "var(--status-danger)" }}
              strokeWidth="1.25"
            />
            <polygon
              points={`${playheadSvg.svgX - 4},${plotTop} ${playheadSvg.svgX + 4},${plotTop} ${playheadSvg.svgX},${plotTop + 5}`}
              style={{ fill: "var(--status-danger)" }}
            />
            <circle
              cx={playheadSvg.svgX}
              cy={playheadSvg.svgY}
              r={3}
              style={{ fill: "var(--status-danger)", stroke: "var(--bg-panel)" }}
              strokeWidth="1"
            />
          </g>

          {/* Draggable Keyframe Diamonds */}
          {nodes.map((node) => {
            const pt = graphPointToSvg(node.timeMs, node.value, viewport);
            const isSelected =
              node.id === selectedKeyframeId ||
              (selectedKeyframeId === null && activeSegment?.k0.id === node.id);
            const isHoldNode = isHoldEasing(node.easing);
            const size = isSelected ? 6 : 5;
            const points = isHoldNode
              ? [
                  `${pt.svgX.toFixed(1)},${(pt.svgY - size).toFixed(1)}`,
                  `${(pt.svgX + size).toFixed(1)},${(pt.svgY - size).toFixed(1)}`,
                  `${(pt.svgX + size).toFixed(1)},${(pt.svgY + size).toFixed(1)}`,
                  `${pt.svgX.toFixed(1)},${(pt.svgY + size).toFixed(1)}`,
                  `${(pt.svgX - size).toFixed(1)},${pt.svgY.toFixed(1)}`,
                ].join(" ")
              : [
                  `${pt.svgX.toFixed(1)},${(pt.svgY - size).toFixed(1)}`,
                  `${(pt.svgX + size).toFixed(1)},${pt.svgY.toFixed(1)}`,
                  `${pt.svgX.toFixed(1)},${(pt.svgY + size).toFixed(1)}`,
                  `${(pt.svgX - size).toFixed(1)},${pt.svgY.toFixed(1)}`,
                ].join(" ");
            return (
              <g key={makeNodeKey(node.id)}>
                {isSelected && (
                  <circle
                    cx={pt.svgX}
                    cy={pt.svgY}
                    r={9}
                    fill="none"
                    style={{ stroke: "var(--status-warn)" }}
                    strokeOpacity="0.45"
                    strokeWidth="1"
                  />
                )}
                <polygon
                  role="slider"
                  tabIndex={0}
                  data-keyframe-diamond={node.id}
                  data-keyframe-hold={isHoldNode ? "true" : undefined}
                  aria-label={`キーフレーム ${node.id} (${node.timeMs}ms, 値 ${node.value.toFixed(precision)}${propMeta.unit}${isHoldNode ? ", 停止補間" : ""})`}
                  aria-valuemin={0}
                  aria-valuemax={clip.durationMs}
                  aria-valuenow={node.timeMs}
                  points={points}
                  style={{
                    fill: isSelected ? "var(--status-warn)" : "var(--bg-panel)",
                    stroke: isSelected ? "var(--text-primary)" : "var(--status-warn)",
                  }}
                  strokeWidth="1.5"
                  onPointerDown={(e) => handleNodePointerDown(e, node)}
                  onKeyDown={(e) => handleNodeKeyDown(e, node)}
                  className="cursor-move outline-none"
                >
                  <title>{`${propMeta.label}: ${node.value.toFixed(precision)}${propMeta.unit} @ ${node.timeMs}ms（ドラッグで時刻・値を調整）`}</title>
                </polygon>
              </g>
            );
          })}
        </svg>

        {nodes.length < 2 && (
          <div
            data-testid="keyframe-graph-hint-bar"
            className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
          >
            <span className="flex min-w-0 items-center gap-1">
              <Diamond className="h-2.5 w-2.5 text-[var(--status-warn)]" />
              {nodes.length === 0
                ? `${propMeta.label}に2点以上打つとスプライン曲線を編集できます`
                : "もう1点追加するとベジェハンドルで緩急を調整できます"}
            </span>
            <button
              type="button"
              onClick={onQuickAddAtPlayhead}
              className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
              <span>現在位置に打つ</span>
            </button>
          </div>
        )}
      </div>

      {/* Spline Preset One-Click Bar (Pure Japanese) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="whitespace-nowrap text-[var(--text-secondary)]">緩急プリセット</span>
          {activeSegment ? (
            <span
              data-testid="keyframe-easing-summary"
              title={
                activeSegment.isHold
                  ? "段階切替（次の変化点まで値を固定）"
                  : formatBezierHandlesCss(activeSegment.handles)
              }
              className="truncate text-[10px] font-medium text-[var(--text-primary)]"
            >
              {activeSegment.isHold
                ? "段階切替（停止補間）"
                : (SPLINE_CURVE_PRESETS.find((p) => p.id === activeSegment.presetId)?.label ??
                  "カスタム緩急")}
            </span>
          ) : (
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              2点以上で有効
            </span>
          )}
        </div>

        <fieldset
          aria-label="スプラインカーブプリセット"
          className="m-0 grid grid-cols-2 gap-1 border-0 p-0"
        >
          {SPLINE_CURVE_PRESETS.map((preset) => {
            const isActive = activeSegment?.presetId === preset.id;
            const isHoldPreset = isHoldEasing(preset.easing);
            const miniPath = buildMiniPresetCurvePath(preset.handles, 20, isHoldPreset);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={!activeSegment}
                data-spline-preset={preset.id}
                aria-pressed={isActive}
                title={`${preset.label}: ${preset.description}`}
                onClick={() => {
                  if (activeSegment) {
                    onApplySplinePreset(activeSegment.k0.id, preset.id);
                  }
                }}
                className={`flex h-[24px] min-w-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  isHoldPreset ? "col-span-2 justify-center" : ""
                } ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 overflow-visible"
                >
                  <path
                    d={miniPath}
                    fill="none"
                    stroke={isActive ? accentColor : "currentColor"}
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="truncate whitespace-nowrap">{preset.label}</span>
              </button>
            );
          })}
        </fieldset>

        {/* Direct Bezier Numeric Coordinates (X1, Y1, X2, Y2) or Hold status bar */}
        {activeSegment &&
          (activeSegment.isHold ? (
            <div
              data-testid="keyframe-hold-status"
              className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span className="truncate whitespace-nowrap">
                次の変化点まで値を固定（到達コマで切替）
              </span>
              <button
                type="button"
                aria-label="アクティブ区間のカーブを滑らかS字に戻す"
                title="滑らかS字に戻す"
                onClick={() => onApplySplinePreset(activeSegment.k0.id, "smooth_s")}
                className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex items-start gap-1.5">
                <div
                  data-testid="keyframe-bezier-inputs-grid"
                  className="grid min-w-0 flex-1 grid-cols-2 gap-1"
                >
                  {(
                    [
                      {
                        idx: 0,
                        label: "X1",
                        tone: "text-[var(--tone-blue-fg)]",
                      },
                      {
                        idx: 1,
                        label: "Y1",
                        tone: "text-[var(--tone-blue-fg)]",
                      },
                      {
                        idx: 2,
                        label: "X2",
                        tone: "text-[var(--tone-amber-fg)]",
                      },
                      {
                        idx: 3,
                        label: "Y2",
                        tone: "text-[var(--tone-amber-fg)]",
                      },
                    ] as const
                  ).map((field) => {
                    const errText = handleErrors[field.idx];
                    const errId = `keyframe-handle-error-${field.label.toLowerCase()}`;
                    const displayValue =
                      handleDrafts[field.idx] !== undefined
                        ? handleDrafts[field.idx]
                        : String(Number(activeSegment.handles[field.idx].toFixed(2)));
                    return (
                      <label
                        key={field.label}
                        className={`flex min-w-0 items-center justify-between gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                          errText
                            ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)]"
                        }`}
                      >
                        <span className={`shrink-0 font-semibold ${field.tone}`}>
                          {field.label}
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          data-testid={`keyframe-handle-input-${field.label.toLowerCase()}`}
                          aria-label={`スプライン制御点 ${field.label}`}
                          aria-invalid={errText ? true : undefined}
                          aria-describedby={errText ? errId : undefined}
                          value={displayValue}
                          onChange={(e) =>
                            handleNumericHandleChange(field.idx, field.label, e.target.value)
                          }
                          onBlur={() => handleNumericHandleBlur(field.idx, field.label)}
                          onKeyDown={(e) => handleNumericHandleKeyDown(e, field.idx, field.label)}
                          className="min-w-0 flex-1 bg-transparent text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums outline-none"
                        />
                      </label>
                    );
                  })}
                </div>
                <button
                  type="button"
                  aria-label="アクティブ区間のカーブを滑らかS字に戻す"
                  title="滑らかS字に初期化"
                  onClick={() => {
                    suppressHandleBlurRef.current = {};
                    setHandleDrafts({});
                    setHandleErrors({});
                    onApplySplinePreset(activeSegment.k0.id, "smooth_s");
                  }}
                  className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              </div>
              {activeHandleErrorEntries.map(([idxKey, message]) => {
                const label = ["x1", "y1", "x2", "y2"][Number(idxKey)] ?? idxKey;
                return (
                  <p
                    key={`herr_${idxKey}`}
                    id={`keyframe-handle-error-${label}`}
                    role="alert"
                    aria-live="assertive"
                    data-testid={`keyframe-handle-error-${label}`}
                    className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {message}
                  </p>
                );
              })}
            </div>
          ))}
      </div>
      {/* Series Operations Bar: Copy/Paste, Reverse, Time-Scale, Batch Shift */}
      {(onCopySeries ||
        onPasteSeries ||
        onReverseSeries ||
        onScaleSeriesTime ||
        onShiftSeriesTime) && (
        <div
          data-testid="keyframe-series-ops-bar"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex flex-wrap items-center gap-1">
            {onCopySeries && (
              <button
                type="button"
                disabled={nodes.length === 0}
                data-testid="keyframe-copy-series-btn"
                title="選択中プロパティのキーフレーム列をコピー"
                onClick={onCopySeries}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                コピー
              </button>
            )}
            {onPasteSeries && (
              <button
                type="button"
                disabled={!hasClipboard}
                data-testid="keyframe-paste-series-btn"
                title={
                  copiedSourceLabel
                    ? `「${copiedSourceLabel}」からコピーした動きを貼り付け`
                    : "コピーしたキーフレーム列を貼り付け"
                }
                onClick={onPasteSeries}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
                貼付
              </button>
            )}
            {onReverseSeries && (
              <button
                type="button"
                disabled={nodes.length < 2}
                data-testid="keyframe-reverse-series-btn"
                title="キーフレームの値と緩急を時間方向に反転（2点以上）"
                onClick={onReverseSeries}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
                時間反転
              </button>
            )}
          </div>

          {onScaleSeriesTime && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                時間伸縮
              </span>
              {KEYFRAME_TIME_SCALE_PRESETS.map((scale) => (
                <button
                  key={scale}
                  type="button"
                  disabled={nodes.length < 2}
                  data-keyframe-scale={scale}
                  title={`先頭キーフレーム基準で間隔を ${scale} 倍に伸縮`}
                  onClick={() => onScaleSeriesTime(scale)}
                  className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {scale}x
                </button>
              ))}
            </div>
          )}

          {onShiftSeriesTime && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                一括移動
              </span>
              <button
                type="button"
                disabled={nodes.length === 0}
                data-testid="keyframe-shift-minus-btn"
                onClick={() => runWithSyncLock("shift-minus", () => onShiftSeriesTime(-250))}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                -250ms
              </button>
              <button
                type="button"
                disabled={nodes.length === 0}
                data-testid="keyframe-shift-plus-btn"
                onClick={() => runWithSyncLock("shift-plus", () => onShiftSeriesTime(250))}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                +250ms
              </button>
              <input
                type="text"
                inputMode="decimal"
                data-testid="keyframe-shift-input"
                aria-label="一括シフト時間 (ms)"
                aria-invalid={shiftDeltaError ? true : undefined}
                aria-describedby={shiftDeltaError ? "keyframe-shift-error" : undefined}
                value={shiftDeltaDraft}
                onChange={(e) => handleShiftDeltaChange(e.target.value)}
                onBlur={() => {
                  if (suppressShiftBlurRef.current) {
                    suppressShiftBlurRef.current = false;
                    return;
                  }
                  const parsed = parseStrictBoundedNumber(shiftDeltaDraft, {
                    label: "一括シフト時間 (ms)",
                    min: -KEYFRAME_GRAPH_MAX_TIME_MS,
                    max: KEYFRAME_GRAPH_MAX_TIME_MS,
                    integer: true,
                  });
                  if (!parsed.ok) {
                    setShiftDeltaError(parsed.error);
                    return;
                  }
                  lastValidShiftDeltaRef.current = String(parsed.value);
                  setShiftDeltaError(null);
                  setShiftDeltaDraft(String(parsed.value));
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat) return;
                    suppressShiftBlurRef.current = true;
                    setShiftDeltaDraft(lastValidShiftDeltaRef.current);
                    setShiftDeltaError(null);
                    e.currentTarget.blur();
                    return;
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!e.repeat) handleShiftApply();
                  }
                }}
                className={`h-[20px] w-14 min-w-0 rounded-[2px] border bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${
                  shiftDeltaError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                }`}
              />
              <button
                type="button"
                disabled={nodes.length === 0 || Boolean(shiftDeltaError)}
                data-testid="keyframe-shift-apply-btn"
                onClick={handleShiftApply}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                移動
              </button>
            </div>
          )}

          {shiftDeltaError && (
            <p
              id="keyframe-shift-error"
              role="alert"
              aria-live="assertive"
              data-testid="keyframe-shift-error"
              className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {shiftDeltaError}
            </p>
          )}

          {opsStatusMessage && (
            <p
              data-testid="keyframe-ops-status"
              role="status"
              aria-live="polite"
              className="min-w-0 break-words text-[10px] leading-snug text-[var(--text-secondary)]"
            >
              {opsStatusMessage}
            </p>
          )}
        </div>
      )}

      {/* Custom Saved Bezier Easing Presets */}
      {(onSaveCustomPreset || onApplyCustomPreset || customPresets.length > 0) && (
        <div
          data-testid="keyframe-custom-presets"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10px]">
            <span className="font-medium text-[var(--text-secondary)]">カスタム緩急プリセット</span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              {customPresets.length} 件
            </span>
          </div>

          {onSaveCustomPreset && (
            <div className="flex items-center gap-1">
              <input
                type="text"
                data-testid="keyframe-custom-preset-name"
                aria-label="カスタム緩急プリセット名"
                aria-invalid={customPresetNameError ? true : undefined}
                aria-describedby={
                  customPresetNameError && customPresetStatus
                    ? "keyframe-custom-preset-status"
                    : undefined
                }
                placeholder="例: 弾む登場"
                value={customPresetName}
                onChange={(e) => {
                  setCustomPresetName(e.target.value);
                  if (customPresetNameError) setCustomPresetNameError(null);
                  if (customPresetStatus) setCustomPresetStatus(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter" && activeSegment && !activeSegment.isHold) {
                    e.preventDefault();
                    if (!e.repeat) handleSaveCustomPresetAction();
                  }
                }}
                className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] ${
                  customPresetNameError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)]"
                }`}
              />
              <button
                type="button"
                disabled={!activeSegment || activeSegment.isHold}
                data-testid="keyframe-custom-preset-save"
                title={
                  !activeSegment
                    ? "2点以上のキーフレームが必要です"
                    : activeSegment.isHold
                      ? "停止区間では保存できません"
                      : "現在のベジェ緩急カーブを保存"
                }
                onClick={handleSaveCustomPresetAction}
                className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Save className="h-2.5 w-2.5" />
                保存
              </button>
            </div>
          )}

          {customPresetStatus && (
            <p
              id="keyframe-custom-preset-status"
              data-testid="keyframe-custom-preset-status"
              role={customPresetStatus.ok ? "status" : "alert"}
              aria-live={customPresetStatus.ok ? "polite" : "assertive"}
              className={`min-w-0 break-words text-[10px] leading-snug ${
                customPresetStatus.ok ? "text-[var(--status-ok)]" : "text-[var(--btn-danger-fg)]"
              }`}
            >
              {customPresetStatus.message}
            </p>
          )}

          {customPresets.length === 0 ? (
            <p className="text-[10px] text-[var(--text-secondary)]">
              調整したベジェ制御点に名前を付けて保存すると、ここに並びます。
            </p>
          ) : (
            <div className="flex flex-wrap gap-1">
              {customPresets.map((preset) => {
                const miniPath = buildMiniPresetCurvePath(preset.handles, 18, false);
                return (
                  <div
                    key={makeCustomPresetKey(preset.id)}
                    data-custom-preset-item={preset.name}
                    className="flex max-w-full min-w-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5"
                  >
                    <button
                      type="button"
                      disabled={!activeSegment}
                      data-custom-preset-apply={preset.name}
                      title={`${preset.name} (${formatBezierHandlesCss(preset.handles)})`}
                      onClick={() => {
                        if (activeSegment && onApplyCustomPreset) {
                          runWithSyncLock("apply-custom-preset", () => {
                            onApplyCustomPreset(activeSegment.k0.id, preset);
                            setCustomPresetNameError(null);
                            setCustomPresetStatus({
                              ok: true,
                              message: `「${preset.name}」を適用しました。`,
                            });
                          });
                        }
                      }}
                      className="flex min-w-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent text-[10px] text-[var(--text-primary)] hover:text-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <svg
                        viewBox="0 0 18 18"
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 overflow-visible"
                      >
                        <path
                          d={miniPath}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span className="truncate">{preset.name}</span>
                    </button>
                    {onDeleteCustomPreset && (
                      <button
                        type="button"
                        data-custom-preset-delete={preset.name}
                        aria-label={`カスタム緩急「${preset.name}」を削除`}
                        onClick={() => {
                          runWithSyncLock(`delete-custom-preset:${preset.id}`, () => {
                            onDeleteCustomPreset(preset.id);
                            setCustomPresetNameError(null);
                            setCustomPresetStatus({
                              ok: true,
                              message: `「${preset.name}」を削除しました。`,
                            });
                          });
                        }}
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
