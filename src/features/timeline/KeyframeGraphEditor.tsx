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

function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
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
  const [shiftDeltaDraft, setShiftDeltaDraft] = useState<number>(250);
  const [customPresetName, setCustomPresetName] = useState<string>("");
  const [customPresetStatus, setCustomPresetStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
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
  const [shareDrawerOpen, setShareDrawerOpen] = useState<boolean>(false);
  const [shareFormat, setShareFormat] = useState<GraphShareFormat>("markdown");
  const [conflictPolicy, setConflictPolicy] = useState<KeyframeGraphImportConflictPolicy>("skip");
  const [importText, setImportText] = useState<string>("");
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

  const [history, setHistory] = useState<KeyframeGraphHistoryState>(() =>
    createKeyframeGraphHistory(currentSnapshot),
  );

  useEffect(() => {
    if (pendingUndoRedoRef.current) {
      pendingUndoRedoRef.current = false;
      return;
    }
    setHistory((prev) => pushKeyframeGraphHistory(prev, currentSnapshot));
  }, [currentSnapshot]);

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
    const nextHistory = undoKeyframeGraphHistory(history);
    const entry = nextHistory.entries[nextHistory.index];
    if (!entry) return;
    pendingUndoRedoRef.current = true;
    setHistory(nextHistory);
    applyGraphSnapshot(entry);
  };

  const handleRedoGraph = () => {
    if (!canRedo) return;
    const nextHistory = redoKeyframeGraphHistory(history);
    const entry = nextHistory.entries[nextHistory.index];
    if (!entry) return;
    pendingUndoRedoRef.current = true;
    setHistory(nextHistory);
    applyGraphSnapshot(entry);
  };

  const handleSaveRecipe = () => {
    const result = createKeyframeGraphRecipe(
      {
        label: newRecipeName,
        memo: newRecipeMemo,
        property,
        points: currentSnapshot.points,
        handles: currentSnapshot.handles,
      },
      savedRecipes,
    );
    if (!result.ok) {
      setRecipeError(result.error);
      return;
    }
    setSavedRecipes(result.nextRecipes);
    saveKeyframeGraphRecipes(result.nextRecipes);
    setNewRecipeName("");
    setNewRecipeMemo("");
    setRecipeError(null);
  };

  const handleToggleFavoriteRecipe = (recipeId: string) => {
    const next = toggleKeyframeGraphRecipeFavorite(savedRecipes, recipeId);
    setSavedRecipes(next);
    saveKeyframeGraphRecipes(next);
  };

  const handleApplyRecipe = (recipe: KeyframeGraphRecipe) => {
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
  };

  const handleDeleteRecipe = (recipeId: string) => {
    const next = removeKeyframeGraphRecipe(savedRecipes, recipeId);
    setSavedRecipes(next);
    saveKeyframeGraphRecipes(next);
  };

  const handleCopySharePreview = async () => {
    if (shareFormat === "json" && savedRecipes.length === 0) {
      setShareNotice({
        kind: "error",
        text: "保存済みの独自レシピが0件のためJSONコピーはできません。",
      });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreview);
      }
      setShareNotice({ kind: "ok", text: "プレビュー内容をコピーしました。" });
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへのコピーに失敗しました。" });
    }
  };

  const handleExportSharePreview = () => {
    if (shareFormat === "markdown") {
      const md = formatKeyframeGraphPlanMarkdown(property, currentSnapshot.points, savedRecipes);
      triggerTextDownload(md, "keyframe-graph-spec.md", "text/markdown;charset=utf-8");
      setShareNotice({ kind: "ok", text: "動き指示表（Markdown）を書き出しました。" });
      return;
    }
    if (shareFormat === "csv") {
      const csv = formatKeyframeGraphPlanCsv(property, currentSnapshot.points, savedRecipes);
      triggerTextDownload(csv, "keyframe-graph-spec.csv", "text/csv;charset=utf-8");
      setShareNotice({ kind: "ok", text: "動き指示表（CSV）を書き出しました。" });
      return;
    }
    const packed = formatKeyframeGraphPackJson(savedRecipes);
    if (!packed.ok) {
      setShareNotice({
        kind: "error",
        text: packed.error ?? "保存済みの独自レシピが0件のためJSON書き出しはできません。",
      });
      return;
    }
    triggerTextDownload(packed.json, "keyframe-graph-pack.json", "application/json;charset=utf-8");
    setShareNotice({ kind: "ok", text: "独自動きレシピパック（JSON）を書き出しました。" });
  };

  const handleImportJson = () => {
    const result = importKeyframeGraphPackJson(importText, savedRecipes, conflictPolicy);
    if (!result.ok) {
      setShareNotice({ kind: "error", text: result.error ?? "JSON取り込みに失敗しました。" });
      return;
    }
    setSavedRecipes(result.nextRecipes);
    saveKeyframeGraphRecipes(result.nextRecipes);
    const { added, overwritten, renamed, skipped, rejected } = result.summary;
    setShareNotice({
      kind: "ok",
      text: `取込完了: 追加${added} / 上書${overwritten} / 別名${renamed} / 省略${skipped} / 除外${rejected}`,
    });
    setImportText("");
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
        setShareNotice({ kind: "ok", text: `「${file.name}」を読み込みました。` });
      }
    };
    reader.onerror = () => {
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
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
      ev.preventDefault();
      ev.stopImmediatePropagation();
      clearDragDrafts();
    };
    const handleWindowBlur = () => {
      clearDragDrafts();
    };
    window.addEventListener("keydown", handleDragEscapeKeyDown, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleDragEscapeKeyDown, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [activeDrag, clearDragDrafts]);

  useEffect(() => {
    return () => {
      activePointerIdRef.current = null;
      dragRef.current = null;
      draftNodePosRef.current = null;
      draftHandlesRef.current = null;
    };
  }, []);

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

  const handleNumericHandleInput = (index: 0 | 1 | 2 | 3, raw: string) => {
    if (!activeSegment) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const next: [number, number, number, number] = [...activeSegment.handles];
    next[index] = parsed;
    onUpdateSegmentHandles(activeSegment.k0.id, clampBezierHandles(next, 2));
  };

  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const plotBottom = viewport.height - viewport.padBottom;
  const flatY = graphPointToSvg(0, fallbackValue, viewport).svgY;

  return (
    <section
      data-testid="keyframe-graph-editor"
      aria-label="スプラインキーフレームグラフエディタ"
      className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
    >
      {/* Header: Title + Live Value Readout */}
      <div className="flex items-center justify-between gap-1.5 text-[10px]">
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
          onClick={() => setSnapshotA(currentSnapshot)}
          className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          案A記録
        </button>
        {snapshotA && (
          <button
            type="button"
            data-testid="keyframe-graph-apply-a-btn"
            onClick={() => applyGraphSnapshot(snapshotA)}
            className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
          >
            案A
          </button>
        )}
        <button
          type="button"
          data-testid="keyframe-graph-record-b-btn"
          onClick={() => setSnapshotB(currentSnapshot)}
          className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          案B記録
        </button>
        {snapshotB && (
          <button
            type="button"
            data-testid="keyframe-graph-apply-b-btn"
            onClick={() => applyGraphSnapshot(snapshotB)}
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

      {storageNotice && (
        <div
          role="status"
          data-testid="keyframe-graph-storage-notice"
          className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <span className="min-w-0">{storageNotice}</span>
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
              value={newRecipeName}
              onChange={(e) => {
                setNewRecipeName(e.target.value);
                if (recipeError) setRecipeError(null);
              }}
              placeholder="レシピ名（例: 緩急ズーム）"
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
            />
            <div className="flex items-center gap-1">
              <input
                type="text"
                aria-label="独自動きレシピメモ"
                data-testid="keyframe-graph-recipe-memo-input"
                value={newRecipeMemo}
                onChange={(e) => setNewRecipeMemo(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSaveRecipe();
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
              role="alert"
              data-testid="keyframe-graph-recipe-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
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
                  key={item.id}
                  data-testid={`keyframe-graph-recipe-card-${item.id}`}
                  className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1"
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
                    className="min-w-0 flex-1 text-left hover:opacity-90"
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
                    setShareFormat(tab.id);
                    setShareNotice(null);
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
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] outline-none"
          />

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>重複時の扱い:</span>
                <select
                  data-testid="keyframe-graph-conflict-policy"
                  value={conflictPolicy}
                  onChange={(e) =>
                    setConflictPolicy(e.target.value as KeyframeGraphImportConflictPolicy)
                  }
                  className="h-[20px] rounded-[2px] border px-1 text-[10px]"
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
              rows={2}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="JSONパックを貼り付け"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </div>

          {shareNotice && (
            <div
              role={shareNotice.kind === "error" ? "alert" : "status"}
              data-testid="keyframe-graph-share-notice"
              className={`rounded-[2px] border px-2 py-0.5 text-[10px] ${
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
              className={`flex h-[22px] items-center justify-between gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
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
                className={`h-[18px] whitespace-nowrap rounded-[2px] text-[10px] font-medium ${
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
            <g key={`v_${tick.svgY.toFixed(1)}`}>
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
            <g key={`t_${tick.timeMs}`}>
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
              <g key={node.id}>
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
            className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
          >
            <span className="flex items-center gap-1">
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
                className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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
                      min: MIN_HANDLE_X,
                      max: MAX_HANDLE_X,
                      tone: "text-[var(--tone-blue-fg)]",
                    },
                    {
                      idx: 1,
                      label: "Y1",
                      min: MIN_HANDLE_Y,
                      max: MAX_HANDLE_Y,
                      tone: "text-[var(--tone-blue-fg)]",
                    },
                    {
                      idx: 2,
                      label: "X2",
                      min: MIN_HANDLE_X,
                      max: MAX_HANDLE_X,
                      tone: "text-[var(--tone-amber-fg)]",
                    },
                    {
                      idx: 3,
                      label: "Y2",
                      min: MIN_HANDLE_Y,
                      max: MAX_HANDLE_Y,
                      tone: "text-[var(--tone-amber-fg)]",
                    },
                  ] as const
                ).map((field) => (
                  <label
                    key={field.label}
                    className="flex min-w-0 items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px]"
                  >
                    <span className={`shrink-0 font-semibold ${field.tone}`}>{field.label}</span>
                    <input
                      type="number"
                      data-testid={`keyframe-handle-input-${field.label.toLowerCase()}`}
                      aria-label={`スプライン制御点 ${field.label}`}
                      min={field.min}
                      max={field.max}
                      step={0.05}
                      value={Number(activeSegment.handles[field.idx].toFixed(2))}
                      onChange={(e) => handleNumericHandleInput(field.idx, e.target.value)}
                      className="min-w-0 flex-1 bg-transparent text-right font-mono text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none"
                    />
                  </label>
                ))}
              </div>
              <button
                type="button"
                aria-label="アクティブ区間のカーブを滑らかS字に戻す"
                title="滑らかS字に初期化"
                onClick={() => onApplySplinePreset(activeSegment.k0.id, "smooth_s")}
                className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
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
                onClick={() => onShiftSeriesTime(-250)}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                -250ms
              </button>
              <button
                type="button"
                disabled={nodes.length === 0}
                data-testid="keyframe-shift-plus-btn"
                onClick={() => onShiftSeriesTime(250)}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                +250ms
              </button>
              <input
                type="number"
                data-testid="keyframe-shift-input"
                aria-label="一括シフト時間 (ms)"
                step={50}
                value={shiftDeltaDraft}
                onChange={(e) => {
                  const parsed = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(parsed)) setShiftDeltaDraft(parsed);
                }}
                className="h-[20px] w-14 min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                disabled={nodes.length === 0}
                data-testid="keyframe-shift-apply-btn"
                onClick={() => onShiftSeriesTime(shiftDeltaDraft)}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                移動
              </button>
            </div>
          )}

          {opsStatusMessage && (
            <p
              data-testid="keyframe-ops-status"
              aria-live="polite"
              className="text-[10px] leading-snug text-[var(--text-secondary)]"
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
                placeholder="例: 弾む登場"
                value={customPresetName}
                onChange={(e) => {
                  setCustomPresetName(e.target.value);
                  if (customPresetStatus) setCustomPresetStatus(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter" && activeSegment && !activeSegment.isHold) {
                    e.preventDefault();
                    const res = onSaveCustomPreset(customPresetName, activeSegment.handles);
                    setCustomPresetStatus({ ok: res.ok, message: res.message });
                    if (res.ok) setCustomPresetName("");
                  }
                }}
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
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
                onClick={() => {
                  if (!activeSegment || activeSegment.isHold) return;
                  const res = onSaveCustomPreset(customPresetName, activeSegment.handles);
                  setCustomPresetStatus({ ok: res.ok, message: res.message });
                  if (res.ok) setCustomPresetName("");
                }}
                className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Save className="h-2.5 w-2.5" />
                保存
              </button>
            </div>
          )}

          {customPresetStatus && (
            <p
              data-testid="keyframe-custom-preset-status"
              aria-live="polite"
              className={`text-[10px] leading-snug ${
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
                    key={preset.id}
                    data-custom-preset-item={preset.name}
                    className="flex max-w-full items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5"
                  >
                    <button
                      type="button"
                      disabled={!activeSegment}
                      data-custom-preset-apply={preset.name}
                      title={`${preset.name} (${formatBezierHandlesCss(preset.handles)})`}
                      onClick={() => {
                        if (activeSegment && onApplyCustomPreset) {
                          onApplyCustomPreset(activeSegment.k0.id, preset);
                          setCustomPresetStatus({
                            ok: true,
                            message: `「${preset.name}」を適用しました。`,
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
                          onDeleteCustomPreset(preset.id);
                          setCustomPresetStatus({
                            ok: true,
                            message: `「${preset.name}」を削除しました。`,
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
