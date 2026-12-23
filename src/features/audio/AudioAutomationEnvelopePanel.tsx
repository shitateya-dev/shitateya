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
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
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
  AUDIO_AUTOMATION_HISTORY_LIMIT,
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
}: AudioAutomationEnvelopePanelProps) {
  const safeDurationMs = resolveAutomationDurationMs(durationMs);
  const [laneMode, setLaneMode] = useState<EnvelopeLaneMode>("volume");
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [internalDuckingOptions, setInternalDuckingOptions] = useState<
    Required<AutoDuckingCurveOptions>
  >(() => normalizeAutoDuckingOptions(controlledDuckingOptions ?? DEFAULT_AUTO_DUCKING_OPTIONS));
  const [lastDuckingNotice, setLastDuckingNotice] = useState<string | null>(null);
  const [draftVolumePoints, setDraftVolumePoints] = useState<AudioAutomationPoint[] | null>(null);

  // Custom recipes (persisted with safe recovery) & built-in 4 curve protection
  const [recipeLoadState] = useState(() => loadCustomAudioRecipes(safeDurationMs));
  const [customRecipes, setCustomRecipes] = useState<readonly AudioAutomationRecipe[]>(
    recipeLoadState.recipes,
  );
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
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
  latestOnVolumeChangeRef.current = onVolumeChange;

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

  useEffect(() => {
    if (disabled || laneMode !== "volume") {
      cancelActivePointDrag();
    }
  }, [cancelActivePointDrag, disabled, laneMode]);

  useEffect(() => () => cancelActivePointDrag(), [cancelActivePointDrag]);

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

  const commitDuckingOptions = (patch: Partial<AutoDuckingCurveOptions>) => {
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
    if (!controlledDuckingOptions) {
      setInternalDuckingOptions(next);
    }
    pushHistory();
    onDuckingOptionsChange?.(next);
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
    if (created) {
      setSelectedPointId(created.id);
    }
    pushHistory();
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const handlePointPointerDown = (e: ReactPointerEvent<SVGGElement>, pointId: string) => {
    if (disabled || laneMode !== "volume" || e.button !== 0 || !svgRef.current) return;
    if (dragSessionRef.current) return;
    e.stopPropagation();
    setSelectedPointId(pointId);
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
        if (!areAutomationPointsEqual(active.originPoints, active.draftPoints)) {
          latestOnVolumeChangeRef.current(active.draftPoints, true, { immediate: true });
        }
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
    if (!areAutomationPointsEqual(active.originPoints, active.draftPoints)) {
      latestOnVolumeChangeRef.current(active.draftPoints, true, { immediate: true });
    }
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    cancelActivePointDrag();
  };

  const handleNumericInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
    }
  };

  const handleAddMidpoint = () => {
    if (disabled) return;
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
    if (added) {
      setSelectedPointId(added.id);
    }
    pushHistory();
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const handleUpdateSelectedPoint = (patch: { timeMs?: number; gainDb?: number }) => {
    if (disabled || !selectedPoint) return;
    const nextPoints = moveAutomationPoint(
      committedVolumePoints,
      selectedPoint.id,
      patch,
      safeDurationMs,
    );
    if (areAutomationPointsEqual(committedVolumePoints, nextPoints) && volumeEnabled) return;
    pushHistory();
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const handleDeleteSelectedPoint = () => {
    if (disabled || !selectedPoint || committedVolumePoints.length <= 1) return;
    const nextPoints = removeAutomationPoint(committedVolumePoints, selectedPoint.id);
    setSelectedPointId(nextPoints[0]?.id ?? null);
    pushHistory();
    onVolumeChange(nextPoints, volumeEnabled, { immediate: true });
  };

  const handleApplyPreset = (presetId: AudioAutomationCurvePresetId) => {
    if (disabled) return;
    const nextPoints = buildAudioAutomationPreset(presetId, safeDurationMs, speechRanges);
    const nextEnabled = presetId !== "flat_reset";
    if (
      nextEnabled === volumeEnabled &&
      areAutomationPointsEqual(committedVolumePoints, nextPoints)
    ) {
      return;
    }
    setSelectedPointId(nextPoints[0]?.id ?? null);
    setLastDuckingNotice(
      presetId === "talk_ducking"
        ? hasRealSpeechRanges
          ? `声区間 ${speechRanges.length} 件から自動ダッキングを生成しました`
          : "声クリップ未配置のためサンプル声区間から生成しました"
        : null,
    );
    pushHistory();
    onVolumeChange(nextPoints, nextEnabled, { immediate: true });
  };

  const handleGenerateAutoDucking = () => {
    if (disabled) return;
    const ranges = hasRealSpeechRanges
      ? speechRanges
      : buildFallbackSpeechSampleRanges(safeDurationMs);
    const nextPoints = generateAutoDuckingCurve(ranges, safeDurationMs, resolvedDuckingOptions);
    setSelectedPointId(nextPoints[1]?.id ?? nextPoints[0]?.id ?? null);
    setLastDuckingNotice(
      hasRealSpeechRanges
        ? `タイムラインの声区間 (${speechRanges.length}件) から自動ダッキング生成済み`
        : "声クリップ未配置のためサンプル声区間から生成しました",
    );
    pushHistory();
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const activeLaneEnabled = laneMode === "volume" ? volumeEnabled : effectivePanLane.enabled;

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
  const effectiveSlotA = slotA ?? currentSnapshot;
  const effectiveSlotB = slotB ?? currentSnapshot;
  const abDiffCount = useMemo(
    () => countAudioAutomationDiffs(effectiveSlotA, effectiveSlotB),
    [effectiveSlotA, effectiveSlotB],
  );
  const filteredRecipes = useMemo(
    () => filterAndSortAudioRecipes(customRecipes, recipeSearchQuery),
    [customRecipes, recipeSearchQuery],
  );

  const pushHistory = () => {
    setHistoryPast((prev) => [...prev, currentSnapshot].slice(-AUDIO_AUTOMATION_HISTORY_LIMIT));
    setHistoryFuture([]);
  };

  const applySnapshot = (snap: AudioAutomationSnapshot, recordHist = true) => {
    if (recordHist) pushHistory();
    const nextVol = materializeVolumePoints(snap.volumePoints, safeDurationMs);
    onVolumeChange(nextVol, snap.volumeEnabled, { immediate: true });
    if (onPanLaneChange) {
      onPanLaneChange({
        enabled: snap.panEnabled,
        points: snap.panPoints.map((p) => ({ timeMs: p.timeMs, value: p.value })),
      });
    }
    if (!controlledDuckingOptions) {
      setInternalDuckingOptions(snap.duckingOptions);
    }
    onDuckingOptionsChange?.(snap.duckingOptions);
  };

  const handleUndo = () => {
    if (disabled || historyPast.length === 0) return;
    const prevSnap = historyPast[historyPast.length - 1];
    setHistoryPast((prev) => prev.slice(0, -1));
    setHistoryFuture((prev) => [currentSnapshot, ...prev].slice(0, AUDIO_AUTOMATION_HISTORY_LIMIT));
    applySnapshot(prevSnap, false);
    setLastDuckingNotice(`1手戻しました（残り ${historyPast.length - 1} 手）`);
  };

  const handleRedo = () => {
    if (disabled || historyFuture.length === 0) return;
    const nextSnap = historyFuture[0];
    setHistoryPast((prev) => [...prev, currentSnapshot].slice(-AUDIO_AUTOMATION_HISTORY_LIMIT));
    setHistoryFuture((prev) => prev.slice(1));
    applySnapshot(nextSnap, false);
    setLastDuckingNotice(`1手やり直しました（残り ${historyFuture.length - 1} 手）`);
  };

  const handleSwitchAbSlot = (target: "A" | "B") => {
    if (disabled || abSlot === target) return;
    const nextA = abSlot === "A" ? currentSnapshot : effectiveSlotA;
    const nextB = abSlot === "B" ? currentSnapshot : effectiveSlotB;
    setSlotA(nextA);
    setSlotB(nextB);
    setAbSlot(target);
    applySnapshot(target === "A" ? nextA : nextB, true);
    setLastDuckingNotice(
      `比較案「案${target}」へ切り替えました（差分 ${countAudioAutomationDiffs(nextA, nextB)}項目）`,
    );
  };

  const handleCopySettings = () => {
    saveAudioAutomationClipboard(currentSnapshot);
    setLastDuckingNotice(
      "現在の曲線・自動ダッキング設定をコピーしました（別トラックへ貼付可能）。",
    );
  };

  const handlePasteSettings = () => {
    if (disabled) return;
    const clip = loadAudioAutomationClipboard(safeDurationMs);
    if (!clip) {
      setLastDuckingNotice("先に「コピー」で曲線・自動ダッキング設定を控えてください。");
      return;
    }
    applySnapshot(clip, true);
    setLastDuckingNotice("コピー済みの曲線・自動ダッキング設定を貼り付けました。");
  };

  const handleSaveRecipe = () => {
    const res = upsertCustomAudioRecipe(customRecipes, {
      name: recipeNameDraft,
      note: recipeNoteDraft,
      snapshot: currentSnapshot,
    });
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAudioRecipes(res.recipes);
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

  const handleToggleFavorite = (name: string) => {
    const res = toggleFavoriteAudioRecipe(customRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAudioRecipes(res.recipes);
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

  const handleDeleteRecipe = (name: string) => {
    const res = deleteCustomAudioRecipe(customRecipes, name);
    if (!res.ok) {
      setRecipeFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAudioRecipes(res.recipes);
    setRecipeFeedback({ tone: "success", message: res.messageJa });
  };

  const handleGenerateExport = (fmt: AudioAutomationExportFormat) => {
    const payload = buildAudioAutomationExportPayload({
      activeSlotLabel: abSlot === "A" ? "案A" : "案B",
      durationMs: safeDurationMs,
      snapshot: currentSnapshot,
      customRecipes,
    });
    const text = exportAudioAutomationByFormat(payload, fmt);
    setShareText(text);
    const label = fmt === "csv" ? "CSV（UTF-8 BOM付）" : fmt === "json" ? "JSON" : "Markdown";
    setShareFeedback({
      tone: "success",
      message: `${label} 形式で書き出しました（内部ID・絶対パス非露出）。`,
    });
  };

  const handleCopyShareText = async () => {
    if (!shareText.trim()) {
      setShareFeedback({ tone: "warning", message: "先に「書出」を実行してください。" });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText);
      }
      setShareFeedback({ tone: "success", message: "出力内容をコピーしました。" });
    } catch {
      setShareFeedback({ tone: "warning", message: "欄から選択してコピーしてください。" });
    }
  };

  const handleImportJson = () => {
    const res = importAudioAutomationJson(shareText, customRecipes, importPolicy, safeDurationMs);
    if (!res.ok) {
      setShareFeedback({ tone: "danger", message: res.messageJa });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAudioRecipes(res.recipes);
    setShareFeedback({
      tone: res.adjustedCount > 0 || res.protectedCount > 0 ? "warning" : "success",
      message: res.messageJa,
    });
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
              aria-selected={laneMode === "volume"}
              onClick={() => setLaneMode("volume")}
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                laneMode === "volume"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              音量 (dB)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={laneMode === "pan"}
              onClick={() => setLaneMode("pan")}
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                laneMode === "pan"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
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
            onClick={() => {
              if (laneMode === "volume") {
                onVolumeChange(normalizedVolumePoints, !volumeEnabled, { immediate: true });
              } else {
                onPanLaneChange?.({
                  ...effectivePanLane,
                  enabled: !effectivePanLane.enabled,
                });
              }
            }}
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
                className={`h-[16px] whitespace-nowrap rounded-[2px] px-1.5 font-semibold disabled:opacity-100 ${
                  abSlot === "A"
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                案A
              </button>
              <button
                type="button"
                data-testid="automation-ab-b-btn"
                disabled={disabled}
                onClick={() => handleSwitchAbSlot("B")}
                className={`h-[16px] whitespace-nowrap rounded-[2px] px-1.5 font-semibold disabled:opacity-100 ${
                  abSlot === "B"
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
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
              onClick={handleCopySettings}
              className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="automation-paste-btn"
              disabled={disabled}
              onClick={handlePasteSettings}
              className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
              <span>貼付</span>
            </button>
            <button
              type="button"
              data-testid="automation-recipes-toggle-btn"
              aria-expanded={recipesOpen}
              onClick={() => setRecipesOpen((prev) => !prev)}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 font-semibold ${
                recipesOpen
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>レシピ ({customRecipes.length})</span>
            </button>
            <button
              type="button"
              data-testid="automation-share-toggle-btn"
              aria-expanded={shareOpen}
              onClick={() => setShareOpen((prev) => !prev)}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 font-semibold ${
                shareOpen
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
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
              <div className="flex flex-wrap items-center gap-1">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="automation-recipe-search-input"
                    aria-label="レシピ名・メモで検索"
                    value={recipeSearchQuery}
                    onChange={(e) => setRecipeSearchQuery(e.target.value)}
                    placeholder="名前・メモ検索"
                    className="h-[22px] w-[132px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>
                {recipeSearchQuery && (
                  <button
                    type="button"
                    data-testid="automation-recipe-search-clear-btn"
                    onClick={() => setRecipeSearchQuery("")}
                    className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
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

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="automation-recipe-name-input"
                aria-label="保存するレシピ名"
                value={recipeNameDraft}
                onChange={(e) => setRecipeNameDraft(e.target.value)}
                placeholder="レシピ名（例: 対談BGM控えめ）"
                className="h-[24px] w-[180px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <input
                type="text"
                data-testid="automation-recipe-note-input"
                aria-label="レシピのメモ"
                value={recipeNoteDraft}
                onChange={(e) => setRecipeNoteDraft(e.target.value)}
                placeholder="用途メモ（任意）"
                className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                data-testid="automation-recipe-save-btn"
                onClick={handleSaveRecipe}
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-2 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
              >
                <Bookmark className="h-3 w-3 shrink-0" />
                <span>保存</span>
              </button>
            </div>

            {recipeFeedback && (
              <div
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
                {filteredRecipes.map((recipe) => (
                  <div
                    key={recipe.name}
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
                        data-testid="automation-recipe-fav-btn"
                        onClick={() => handleToggleFavorite(recipe.name)}
                        className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Star className="h-2.5 w-2.5 shrink-0" />
                        <span>{recipe.favorite ? "解除" : "★固定"}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="automation-recipe-apply-btn"
                        disabled={disabled}
                        onClick={() => {
                          applySnapshot(recipe.snapshot, true);
                          setRecipeFeedback({
                            tone: "success",
                            message: `「${recipe.name}」を適用しました。`,
                          });
                        }}
                        className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                      >
                        <Check className="h-2.5 w-2.5 shrink-0" />
                        <span>適用</span>
                      </button>
                      <button
                        type="button"
                        data-testid="automation-recipe-delete-btn"
                        onClick={() => handleDeleteRecipe(recipe.name)}
                        className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)]"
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
                      aria-selected={exportFormat === fmt.id}
                      data-testid={`automation-export-format-${fmt.id}`}
                      onClick={() => setExportFormat(fmt.id)}
                      className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 font-semibold ${
                        exportFormat === fmt.id
                          ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1 text-[var(--text-secondary)]">
                  <span>重複時の扱い</span>
                  <select
                    data-testid="automation-import-policy-select"
                    value={importPolicy}
                    onChange={(e) =>
                      setImportPolicy(e.target.value as AudioAutomationDuplicatePolicy)
                    }
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)]"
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
                  data-testid="automation-export-generate-btn"
                  onClick={() => handleGenerateExport(exportFormat)}
                  className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>書出</span>
                </button>
                <button
                  type="button"
                  data-testid="automation-export-copy-btn"
                  onClick={() => void handleCopyShareText()}
                  className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="automation-import-json-btn"
                  onClick={handleImportJson}
                  className="flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--bg-hover)]"
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  <span>読込</span>
                </button>
              </div>
            </div>
            <textarea
              data-testid="automation-share-textarea"
              aria-label="音量指示表とレシピパックの入出力内容"
              rows={4}
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              placeholder="「書出」で生成。JSONを貼って「読込」で安全取込。"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {shareFeedback && (
              <div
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
                      key={`speech-${range.startMs}-${range.endMs}`}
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
                {timeTicks.map((tick) => (
                  <g key={`time-${tick.timeMs}`}>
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
                {normalizedVolumePoints.map((pt) => {
                  const cx = automationTimeToSvgX(pt.timeMs, safeDurationMs);
                  const cy = automationGainDbToSvgY(pt.gainDb);
                  const isSelected = selectedPoint?.id === pt.id;
                  return (
                    <g
                      key={pt.id}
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
                    type="number"
                    data-testid="automation-point-time-input"
                    aria-label="選択点の時刻 (秒)"
                    min={0}
                    max={Number((safeDurationMs / 1_000).toFixed(2))}
                    step={0.1}
                    disabled={disabled || !selectedPoint}
                    value={selectedPoint ? Number((selectedPoint.timeMs / 1_000).toFixed(2)) : 0}
                    onKeyDown={handleNumericInputKeyDown}
                    onChange={(e) => {
                      const sec = Number.parseFloat(e.target.value);
                      if (!Number.isFinite(sec)) return;
                      handleUpdateSelectedPoint({ timeMs: Math.round(sec * 1_000) });
                    }}
                    className="h-[20px] w-[62px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>

                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>音量 (dB)</span>
                  <input
                    type="number"
                    data-testid="automation-point-gain-input"
                    aria-label="選択点の音量 (dB)"
                    min={MIN_AUTOMATION_GAIN_DB}
                    max={MAX_AUTOMATION_GAIN_DB}
                    step={0.5}
                    disabled={disabled || !selectedPoint}
                    value={selectedPoint ? Number(selectedPoint.gainDb.toFixed(1)) : 0}
                    onKeyDown={handleNumericInputKeyDown}
                    onChange={(e) => {
                      const db = Number.parseFloat(e.target.value);
                      if (!Number.isFinite(db)) return;
                      handleUpdateSelectedPoint({ gainDb: db });
                    }}
                    className="h-[20px] w-[62px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="automation-point-add-btn"
                  disabled={disabled}
                  onClick={handleAddMidpoint}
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
                  className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>選択点を削除</span>
                </button>
              </div>
            </div>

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

              {lastDuckingNotice && (
                <div
                  data-testid="audio-auto-ducking-notice"
                  className="text-[10px] text-[var(--status-ok)]"
                >
                  {lastDuckingNotice}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                const nextLane: AutomationLane = {
                  enabled: false,
                  points: buildPanPresetPoints("flat", safeDurationMs),
                };
                if (!arePanLanesEqual(effectivePanLane, nextLane)) {
                  onPanLaneChange?.(nextLane);
                }
              }}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              中央固定
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                const nextLane: AutomationLane = {
                  enabled: true,
                  points: buildPanPresetPoints("sweep", safeDurationMs),
                };
                if (!arePanLanesEqual(effectivePanLane, nextLane)) {
                  onPanLaneChange?.(nextLane);
                }
              }}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              L → R パン移動
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
