import {
  AlertTriangle,
  Check,
  ChevronsLeftRight,
  ChevronsUpDown,
  Eye,
  EyeOff,
  FilePlus2,
  FolderInput,
  Grid2x2,
  ImagePlus,
  Layers,
  Maximize2,
  Minus,
  Pipette,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scissors,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type PhotoToolId,
  PROJECT_ASPECT_PRESETS,
  ZERO_COLOR_ADJUSTMENT,
} from "../../app/studioTypes";
import { isImeComposingKeyEvent, isStudioBlockingModalOpen } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { LayerTransformDto, ProjectSnapshotDto_Serialize } from "../../generated/bindings";
import { convertPhotoHistogramDto } from "../inspector/RgbHistogram";
import { SafeZoneOverlay, SafeZoneToolbar } from "../timeline/SafeZoneOverlay";
import type { SafeZoneGuideModeId } from "../timeline/safeZoneGuides";
import {
  type CropBox,
  type CropHandle,
  createInitialCropBox,
  resizeCropBoxByHandle,
  setActiveDraftCrop,
  subscribeActiveDraftCrop,
} from "./cropGeometry";
import {
  DODGE_BURN_MODE_LABELS,
  type DodgeBurnStroke,
  dodgeBurnRadiusPxToNormalized,
  TONAL_RANGE_LABELS,
} from "./dodgeBurnEngine";
import {
  dodgeBurnActions,
  getDodgeBurnState,
  resolveLayerDodgeBurn,
  resolveProjectDodgeBurnMap,
  useDodgeBurnState,
} from "./dodgeBurnStore";
import { resolveProjectGradientPatternMap, useGradientPatternState } from "./gradientPatternStore";
import {
  type ActiveSnapLine,
  getPhotoGuidesSnapshot,
  type PhotoGuide,
  type SiblingLayerBounds,
  snapLayerPosition,
  usePhotoGuidesState,
} from "./guidesAlignmentEngine";
import { samplePixelHexAtNormalizedCoords } from "./magicWandRefineEngine";
import {
  createPressureStroke,
  hasActiveOnionSkinContent,
  type PressureStroke,
  type PressureStrokePoint,
  resolveCurrentDrawing,
} from "./onionSkinEngine";
import {
  getOnionSkinState,
  onionSkinActions,
  resolveProjectOnionSkin,
  useOnionSkinState,
} from "./onionSkinStore";
import { PerspectiveRulerOverlay } from "./PerspectiveRulerOverlay";
import { buildPenCutoutSvgPath, PEN_CUTOUT_MIN_CLOSED_POINTS } from "./penCutoutEngine";
import { perspectiveRulerActions, usePerspectiveRulerProjectState } from "./perspectiveRulerStore";
import {
  computePerspectiveGridLines,
  PERSPECTIVE_CORNER_META,
  type PerspectiveCornerIndex,
} from "./perspectiveWarpEngine";
import {
  applyToneEyedropperSample,
  getPhotoCompareEyedropperState,
  photoCompareEyedropperActions,
  undoLastToneEyedropperSample,
  usePhotoCompareEyedropperState,
} from "./photoCompareEyedropperStore";
import {
  resolveProjectPhotoDetailDehazeMap,
  usePhotoDetailDehazeState,
} from "./photoDetailDehazeStore";
import { type PhotoErrorDiagnostic, photoErrorCategoryLabel } from "./photoErrorDiagnostics";
import {
  executeAddShapeLayer,
  executeAddTextLayer,
  executeSetLayerTransform,
  fetchTauriPhotoHistogramWithDiagnostic,
  type PhotoDiagnosticsBackend,
  probeTauriPhotoPreview,
  retryTauriPhotoPreview,
} from "./photoLayerCommands";
import { captureMagicWandPreviewSample, renderPhotoProToCanvas } from "./photoProRenderer";
import {
  type CloneStampSource,
  type CloneStampStrokeRecord,
  computePointsBoundingBox,
  type ExtendedPhotoToolId,
  getPhotoProState,
  photoProActions,
  type RulerGuideAxis,
  resolveEffectiveLayerTransform,
  resolveLayerPenCutout,
  resolveLayerPerspectiveWarp,
  resolveProjectCanvasExtensionFill,
  resolveProjectMagicWandPreviewSample,
  resolveProjectSmartFilters,
  type SpotHealingPatchRecord,
  useEffectivePhotoProject,
  useEffectivePhotoTool,
  usePhotoProState,
  useSyncPendingLayerAttachment,
} from "./photoProStore";
import {
  photoSafeZoneActions,
  resolveEffectivePhotoSafeGuides,
  usePhotoSafeZoneState,
} from "./photoSafeZoneStore";
import {
  computeBrushCursorDiameterPx,
  computeLayerBoundingBox,
  computeLayerResizeTransform,
  computeLayerRotationTransform,
  estimateLayerBaseExtent,
  executeClearSelection,
  executeInvertSelection,
  type ResizeHandleId,
  resolvePhotoCanvasShortcut,
  type SmartGuideLine,
  setSelectionInverted,
  useSelectionInverted,
} from "./photoTransformHandles";
import {
  type CloneStampStroke,
  clampNormalizedPoint,
  type NormalizedPoint,
  type RetouchStroke,
  radiusPxToNormalized,
  type SpotHealStroke,
} from "./retouchHealEngine";
import {
  getRetouchHealState,
  resolveLayerRetouchHeal,
  resolveProjectRetouchHealMap,
  retouchHealActions,
  useRetouchHealState,
} from "./retouchHealStore";
import { ScreentoneOverlay } from "./ScreentoneOverlay";
import { screentoneActions, useScreentoneProjectState } from "./screentoneStore";
import {
  type BrushStrokeRecord,
  computeSelectionFromDrag,
  createSampledColor,
  rgbaToHex,
} from "./selectionGeometry";
import {
  normalizeSemanticProjectScope,
  resolveProjectSemanticPaint,
  semanticPaintActions,
  useSemanticPaintState,
} from "./semanticPaintStore";
import { resolveProjectTextWarpTelopMap, useTextWarpTelopState } from "./textWarpTelopStore";
import {
  buildSplitBeforeClipPath,
  computeSplitPositionFromPointer,
  getToneEyedropperOption,
  MAX_SPLIT_POSITION,
  MIN_SPLIT_POSITION,
  type SplitCompareMode,
  sampleCanvasRegionAverageRgb,
} from "./toneBalanceEyedropper";
import { flattenVectorPenPath, polygonToSvgD, vectorPenPathToSvgD } from "./vectorPathMath";
import {
  clampViewportZoom,
  classifyDroppedFiles,
  computeWheelZoom,
  computeZoomAnchoredPan,
  type Point2D,
  stepViewportZoom,
  VIEWPORT_ZOOM_PRESETS,
} from "./viewportNavigation";

export interface PhotoViewportProps {
  studio: StudioStateController;
  onDropImageFiles?: (files: File[]) => void | Promise<void>;
  onImportPsdFile?: (file: File) => void | Promise<void>;
  onRequestNewProject?: () => void;
  previewDiagnostic?: PhotoErrorDiagnostic | null;
  onRetryPreview?: () => void | Promise<void>;
  previewBackend?: Pick<PhotoDiagnosticsBackend, "getPreviewMeta" | "getPhotoHistogram">;
}

const CROP_HANDLES: readonly {
  id: Exclude<CropHandle, "move">;
  label: string;
  className: string;
}[] = [
  {
    id: "nw",
    label: "クロップ左上ハンドル",
    className:
      "-left-1.5 -top-1.5 h-3 w-3 cursor-nwse-resize border-l-2 border-t-2 border-white bg-[var(--accent-focus)]/85",
  },
  {
    id: "ne",
    label: "クロップ右上ハンドル",
    className:
      "-right-1.5 -top-1.5 h-3 w-3 cursor-nesw-resize border-r-2 border-t-2 border-white bg-[var(--accent-focus)]/85",
  },
  {
    id: "sw",
    label: "クロップ左下ハンドル",
    className:
      "-bottom-1.5 -left-1.5 h-3 w-3 cursor-nesw-resize border-b-2 border-l-2 border-white bg-[var(--accent-focus)]/85",
  },
  {
    id: "se",
    label: "クロップ右下ハンドル",
    className:
      "-bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize border-b-2 border-r-2 border-white bg-[var(--accent-focus)]/85",
  },
  {
    id: "n",
    label: "クロップ上辺ハンドル",
    className:
      "-top-1 left-1/2 h-2 w-6 -translate-x-1/2 cursor-ns-resize border border-white/90 bg-[var(--bg-surface)]",
  },
  {
    id: "s",
    label: "クロップ下辺ハンドル",
    className:
      "-bottom-1 left-1/2 h-2 w-6 -translate-x-1/2 cursor-ns-resize border border-white/90 bg-[var(--bg-surface)]",
  },
  {
    id: "w",
    label: "クロップ左辺ハンドル",
    className:
      "-left-1 top-1/2 h-6 w-2 -translate-y-1/2 cursor-ew-resize border border-white/90 bg-[var(--bg-surface)]",
  },
  {
    id: "e",
    label: "クロップ右辺ハンドル",
    className:
      "-right-1 top-1/2 h-6 w-2 -translate-y-1/2 cursor-ew-resize border border-white/90 bg-[var(--bg-surface)]",
  },
];

const TRANSFORM_HANDLES: readonly {
  id: ResizeHandleId;
  label: string;
  className: string;
}[] = [
  {
    id: "nw",
    label: "左上リサイズハンドル (Shift で縦横比固定)",
    className: "-left-1.5 -top-1.5 h-2.5 w-2.5 cursor-nwse-resize",
  },
  {
    id: "n",
    label: "上辺リサイズハンドル",
    className: "-top-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 cursor-ns-resize",
  },
  {
    id: "ne",
    label: "右上リサイズハンドル (Shift で縦横比固定)",
    className: "-right-1.5 -top-1.5 h-2.5 w-2.5 cursor-nesw-resize",
  },
  {
    id: "e",
    label: "右辺リサイズハンドル",
    className: "-right-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 cursor-ew-resize",
  },
  {
    id: "se",
    label: "右下リサイズハンドル (Shift で縦横比固定)",
    className: "-bottom-1.5 -right-1.5 h-2.5 w-2.5 cursor-nwse-resize",
  },
  {
    id: "s",
    label: "下辺リサイズハンドル",
    className: "-bottom-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 cursor-ns-resize",
  },
  {
    id: "sw",
    label: "左下リサイズハンドル (Shift で縦横比固定)",
    className: "-bottom-1.5 -left-1.5 h-2.5 w-2.5 cursor-nesw-resize",
  },
  {
    id: "w",
    label: "左辺リサイズハンドル",
    className: "-left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 cursor-ew-resize",
  },
];

export const RULER_THICKNESS_PX = 18;

const NICE_RULER_MAJOR_STEPS = [
  5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000,
] as const;

export interface RulerTickMark {
  docPx: number;
  screenPx: number;
  major: boolean;
  label?: string;
}

export interface RulerMetricsInput {
  rulerLengthPx: number;
  originInRulerPx: number;
  scalePxPerDoc: number;
}

export function computeRulerOriginPx(
  containerLengthPx: number,
  stageDisplayLengthPx: number,
  panOffsetPx: number,
  rulerThicknessPx = RULER_THICKNESS_PX,
): number {
  return (containerLengthPx - stageDisplayLengthPx) / 2 + panOffsetPx - rulerThicknessPx;
}

export function computeRulerTicks(input: RulerMetricsInput): RulerTickMark[] {
  const { rulerLengthPx, originInRulerPx, scalePxPerDoc } = input;
  if (
    !Number.isFinite(rulerLengthPx) ||
    !Number.isFinite(originInRulerPx) ||
    !Number.isFinite(scalePxPerDoc) ||
    rulerLengthPx <= 0 ||
    scalePxPerDoc <= 0
  ) {
    return [];
  }

  let majorStep: number = NICE_RULER_MAJOR_STEPS[NICE_RULER_MAJOR_STEPS.length - 1];
  for (const candidate of NICE_RULER_MAJOR_STEPS) {
    if (candidate * scalePxPerDoc >= 64) {
      majorStep = candidate;
      break;
    }
  }

  let subdivisions = majorStep % 4 === 0 && majorStep < 100 ? 4 : 5;
  while (subdivisions > 1 && (majorStep / subdivisions) * scalePxPerDoc < 8) {
    subdivisions = subdivisions === 5 ? 2 : 1;
  }
  const minorStep = majorStep / subdivisions;

  const minDoc = (0 - originInRulerPx) / scalePxPerDoc;
  const maxDoc = (rulerLengthPx - originInRulerPx) / scalePxPerDoc;
  const startIndex = Math.floor(minDoc / minorStep);
  const endIndex = Math.ceil(maxDoc / minorStep);
  const ticks: RulerTickMark[] = [];
  const maxCount = 500;

  for (let idx = startIndex; idx <= endIndex && ticks.length < maxCount; idx += 1) {
    const docPx = idx * minorStep;
    const screenPx = originInRulerPx + docPx * scalePxPerDoc;
    if (screenPx < -2 || screenPx > rulerLengthPx + 2) continue;
    const roundedDoc = Math.round(docPx);
    const major = ((idx % subdivisions) + subdivisions) % subdivisions === 0;
    ticks.push({
      docPx: roundedDoc,
      screenPx,
      major,
      ...(major ? { label: String(roundedDoc) } : {}),
    });
  }

  return ticks;
}

export function clientCoordToGuideDocPx(
  clientCoord: number,
  stageStartClient: number,
  stageDisplayLength: number,
  docLength: number,
): number {
  const safeDisplay = Math.max(1, stageDisplayLength);
  const ratio = (clientCoord - stageStartClient) / safeDisplay;
  return Math.round(ratio * docLength);
}

export function isPointerOverRulerTrack(
  clientCoord: number,
  containerStartClient: number,
  rulerThicknessPx = RULER_THICKNESS_PX,
): boolean {
  return clientCoord <= containerStartClient + rulerThicknessPx;
}

export function computeNormalizedCanvasSeedFromClient(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { seedX: number; seedY: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (
    clientX < rect.left ||
    clientX > rect.left + rect.width ||
    clientY < rect.top ||
    clientY > rect.top + rect.height
  ) {
    return null;
  }
  const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return {
    seedX: Number(nx.toFixed(3)),
    seedY: Number(ny.toFixed(3)),
  };
}

export function shouldShowPhotoLayerTransformOverlay(params: {
  hasLayers: boolean;
  hasVisibleSelectedLayer: boolean;
  activeTool: ExtendedPhotoToolId;
  isSpacePanning: boolean;
  compareBefore: boolean;
  magicWandSeedPickActive: boolean;
}): boolean {
  return (
    params.hasLayers &&
    params.hasVisibleSelectedLayer &&
    (params.activeTool === "select" || params.activeTool === "move") &&
    !params.isSpacePanning &&
    !params.compareBefore &&
    !params.magicWandSeedPickActive
  );
}

export function isPointNearPathOrigin(
  point: Point2D,
  origin: Point2D,
  effectiveScale: number,
  snapScreenPx = 12,
): boolean {
  const thresholdDocPx = Math.max(8, snapScreenPx / Math.max(0.1, effectiveScale));
  return Math.hypot(point.x - origin.x, point.y - origin.y) <= thresholdDocPx;
}

export function computeFloatingPathBarPosition(
  bounds: { x: number; y: number; width: number; height: number },
  canvasWidth: number,
  canvasHeight: number,
): { leftPct: number; topPct: number; placement: "below" | "above" } {
  const safeW = Math.max(1, canvasWidth);
  const safeH = Math.max(1, canvasHeight);
  const centerXRatio = (bounds.x + bounds.width / 2) / safeW;
  const bottomRatio = (bounds.y + bounds.height) / safeH;
  const topRatio = bounds.y / safeH;
  const leftPct = Math.max(12, Math.min(88, centerXRatio * 100));
  if (bottomRatio <= 0.84) {
    return {
      leftPct,
      topPct: Math.max(10, Math.min(92, bottomRatio * 100 + 2)),
      placement: "below",
    };
  }
  return {
    leftPct,
    topPct: Math.max(8, Math.min(88, topRatio * 100 - 2)),
    placement: "above",
  };
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function PhotoViewport({
  studio,
  onDropImageFiles,
  onImportPsdFile,
  onRequestNewProject,
  previewDiagnostic,
  onRetryPreview,
  previewBackend,
}: PhotoViewportProps) {
  const proState = usePhotoProState();
  const safeZoneState = usePhotoSafeZoneState();
  const compareEyedropperState = usePhotoCompareEyedropperState();
  const { activeTool, selectTool } = useEffectivePhotoTool(studio);
  useSyncPendingLayerAttachment(studio.project);

  const effectiveSplitMode: SplitCompareMode =
    compareEyedropperState.splitMode !== "off"
      ? compareEyedropperState.splitMode
      : studio.compareBefore
        ? "vertical"
        : "off";
  const isSplitCompareActive = effectiveSplitMode !== "off";
  const splitPosition = compareEyedropperState.splitPosition;
  const activeToneEyedropper = compareEyedropperState.activeEyedropper;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeCanvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const psdInputRef = useRef<HTMLInputElement>(null);

  const [panOffset, setPanOffset] = useState<Point2D>({ x: 0, y: 0 });
  const [viewportZoom, setViewportZoom] = useState<number>(() =>
    clampViewportZoom(studio.zoom || 1),
  );
  const [isPanning, setIsPanning] = useState(false);
  const [isSpacePanning, setIsSpacePanning] = useState(false);
  const [isDragOverFile, setIsDragOverFile] = useState(false);
  const [containerSize, setContainerSize] = useState({ width: 960, height: 600 });
  const [draftCrop, setDraftCrop] = useState<CropBox | null>(null);
  const [activeStroke, setActiveStroke] = useState<BrushStrokeRecord | null>(null);
  const [activeHealingPatch, setActiveHealingPatch] = useState<SpotHealingPatchRecord | null>(null);
  const [activeCloneStroke, setActiveCloneStroke] = useState<CloneStampStrokeRecord | null>(null);
  const [activeCloneSourcePreview, setActiveCloneSourcePreview] = useState<CloneStampSource | null>(
    null,
  );
  const [activeRetouchHealStroke, setActiveRetouchHealStroke] = useState<RetouchStroke | null>(
    null,
  );
  const [activeDodgeBurnStroke, setActiveDodgeBurnStroke] = useState<DodgeBurnStroke | null>(null);
  const [activeOnionSkinStroke, setActiveOnionSkinStroke] = useState<PressureStroke | null>(null);
  const [activeRetouchClonePreview, setActiveRetouchClonePreview] =
    useState<NormalizedPoint | null>(null);
  const [cloneHintHud, setCloneHintHud] = useState<string | null>(null);
  const cloneHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draggingGuide, setDraggingGuide] = useState<{
    id: string | null;
    axis: RulerGuideAxis;
    positionPx: number;
    overRuler: boolean;
  } | null>(null);
  const [tauriPreviewImage, setTauriPreviewImage] = useState<HTMLImageElement | null>(null);
  const [retryingPreview, setRetryingPreview] = useState(false);
  const [draftTransform, setDraftTransform] = useState<LayerTransformDto | null>(null);
  const [activeSmartGuides, setActiveSmartGuides] = useState<SmartGuideLine[]>([]);
  const [activeSnapLines, setActiveSnapLines] = useState<ActiveSnapLine[]>([]);
  const [transformHudText, setTransformHudText] = useState<string | null>(null);
  const [brushCursorPos, setBrushCursorPos] = useState<Point2D | null>(null);
  const [pathCursorDoc, setPathCursorDoc] = useState<Point2D | null>(null);
  const [brushRadiusHudPx, setBrushRadiusHudPx] = useState<number | null>(null);
  const brushHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lastSyncedStudioZoomRef = useRef<number>(studio.zoom);
  const lastSyncedFitModeRef = useRef<boolean>(studio.fitMode);
  const lastHistogramKeyRef = useRef<string | null>(null);
  const lastMagicWandSampleKeyRef = useRef<string | null>(null);
  const panOffsetRef = useRef<Point2D>(panOffset);
  panOffsetRef.current = panOffset;
  const viewportZoomRef = useRef<number>(viewportZoom);
  viewportZoomRef.current = viewportZoom;
  const fitModeRef = useRef<boolean>(studio.fitMode);
  fitModeRef.current = studio.fitMode;
  const activeToolRef = useRef<PhotoToolId>(studio.activeTool);
  activeToolRef.current = studio.activeTool;
  const toolBeforeSpaceRef = useRef<PhotoToolId | null>(null);
  const dragDepthRef = useRef<number>(0);

  const project = useEffectivePhotoProject(studio.project, proState);
  const projectId = project?.id ?? null;
  const photoGuidesState = usePhotoGuidesState(projectId);
  const perspectiveRulerSnapshot = usePerspectiveRulerProjectState(projectId);
  const screentoneSnapshot = useScreentoneProjectState(projectId);
  const projectRevision = project?.revision ?? 0;
  const projectPreviewUri = project?.previewUri ?? null;
  const effectivePreviewUri = useMemo(() => {
    if (!projectPreviewUri) return null;
    if (proState.previewReloadNonce <= 0) return projectPreviewUri;
    const separator = projectPreviewUri.includes("?") ? "&" : "?";
    return `${projectPreviewUri}${separator}reload=${proState.previewReloadNonce}`;
  }, [projectPreviewUri, proState.previewReloadNonce]);
  const activePreviewDiagnostic =
    previewDiagnostic !== undefined ? previewDiagnostic : proState.previewDiagnostic;
  const hasProject = Boolean(project);
  const hasLayers = (project?.layers.length ?? 0) > 0;
  const setHistogram = studio.setHistogram;
  const isSelectionInverted = useSelectionInverted(Boolean(proState.selection));

  const effectiveActiveSafeGuides = useMemo(
    () => resolveEffectivePhotoSafeGuides(safeZoneState, studio.showSafeGuides),
    [safeZoneState, studio.showSafeGuides],
  );
  const hasActiveSafeGuides = effectiveActiveSafeGuides.length > 0;
  const isSafeZoneVisible =
    hasActiveSafeGuides && (safeZoneState.activeGuides.length > 0 ? safeZoneState.visible : true);

  const prevShowSafeGuidesRef = useRef<boolean>(studio.showSafeGuides);
  useEffect(() => {
    const prev = prevShowSafeGuidesRef.current;
    prevShowSafeGuidesRef.current = studio.showSafeGuides;
    if (prev === studio.showSafeGuides) return;
    if (safeZoneState.activeGuides.length === 0) return;
    if (!studio.showSafeGuides && safeZoneState.visible) {
      photoSafeZoneActions.setVisible(false);
    } else if (studio.showSafeGuides && !safeZoneState.visible) {
      photoSafeZoneActions.setVisible(true);
    }
  }, [safeZoneState.activeGuides.length, safeZoneState.visible, studio.showSafeGuides]);

  const handleToggleSafeZoneToolbar = useCallback(() => {
    photoSafeZoneActions.toggleToolbar();
  }, []);

  const handleToggleSafeZoneVisibility = useCallback(() => {
    if (safeZoneState.activeGuides.length === 0 && studio.showSafeGuides) {
      studio.setShowSafeGuides(false);
      return;
    }
    const next = photoSafeZoneActions.toggleVisible();
    studio.setShowSafeGuides(next.visible && next.activeGuides.length > 0);
  }, [safeZoneState.activeGuides.length, studio]);

  const handleToggleSafeZoneGuide = useCallback(
    (guideId: SafeZoneGuideModeId) => {
      const next = photoSafeZoneActions.toggleGuide(guideId, effectiveActiveSafeGuides);
      studio.setShowSafeGuides(next.visible && next.activeGuides.length > 0);
    },
    [effectiveActiveSafeGuides, studio],
  );

  const handleSafeZoneOpacityChange = useCallback((nextOpacity: number) => {
    photoSafeZoneActions.setOpacity(nextOpacity);
  }, []);

  const handleClearSafeZoneGuides = useCallback(() => {
    photoSafeZoneActions.clearAllGuides();
    studio.setShowSafeGuides(false);
  }, [studio]);

  const handleRetryPreview = useCallback(async () => {
    if (retryingPreview) return;
    setRetryingPreview(true);
    try {
      if (onRetryPreview) {
        await onRetryPreview();
        return;
      }
      if (studio.clientMode === "tauri" && projectId) {
        const result = await retryTauriPhotoPreview(projectId, previewBackend);
        if (result.ok) {
          lastHistogramKeyRef.current = null;
        }
        return;
      }
      photoProActions.requestPreviewReload();
    } finally {
      setRetryingPreview(false);
    }
  }, [onRetryPreview, previewBackend, projectId, retryingPreview, studio.clientMode]);

  const selectedLayer = useMemo(() => {
    if (!project || project.layers.length === 0) return null;
    if (studio.selectedLayerId) {
      const found = project.layers.find((layer) => layer.id === studio.selectedLayerId);
      if (found) return found;
    }
    return project.layers[project.layers.length - 1] ?? null;
  }, [project, studio.selectedLayerId]);

  const canvasWidth = project?.canvas.width ?? 1920;
  const canvasHeight = project?.canvas.height ?? 1080;
  const activeLevels = useMemo(
    () =>
      projectId && proState.levelsByProject[projectId]
        ? proState.levelsByProject[projectId]
        : proState.levels,
    [proState.levels, proState.levelsByProject, projectId],
  );
  const activeHslMixer = useMemo(
    () =>
      projectId && proState.hslMixerByProject[projectId]
        ? proState.hslMixerByProject[projectId]
        : proState.hslMixer,
    [proState.hslMixer, proState.hslMixerByProject, projectId],
  );
  const activeCropStraighten = useMemo(
    () =>
      projectId && proState.cropStraightenByProject[projectId]
        ? proState.cropStraightenByProject[projectId]
        : proState.cropStraighten,
    [proState.cropStraighten, proState.cropStraightenByProject, projectId],
  );
  const activeLensPerspective = useMemo(
    () =>
      projectId && proState.lensPerspectiveByProject[projectId]
        ? proState.lensPerspectiveByProject[projectId]
        : proState.lensPerspective,
    [proState.lensPerspective, proState.lensPerspectiveByProject, projectId],
  );
  const activeMagicWand = useMemo(
    () =>
      projectId && proState.magicWandByProject[projectId]
        ? proState.magicWandByProject[projectId]
        : proState.magicWand,
    [proState.magicWand, proState.magicWandByProject, projectId],
  );
  const activeLayerLiquify = useMemo(
    () =>
      projectId && proState.layerLiquifyByProject[projectId]
        ? { ...proState.layerLiquify, ...proState.layerLiquifyByProject[projectId] }
        : proState.layerLiquify,
    [proState.layerLiquify, proState.layerLiquifyByProject, projectId],
  );
  const activeLayerPerspectiveWarp = useMemo(
    () =>
      projectId && proState.layerPerspectiveWarpByProject[projectId]
        ? {
            ...proState.layerPerspectiveWarp,
            ...proState.layerPerspectiveWarpByProject[projectId],
          }
        : proState.layerPerspectiveWarp,
    [proState.layerPerspectiveWarp, proState.layerPerspectiveWarpByProject, projectId],
  );
  const activeLayerPenCutout = useMemo(
    () =>
      projectId && proState.layerPenCutoutByProject[projectId]
        ? {
            ...proState.layerPenCutout,
            ...proState.layerPenCutoutByProject[projectId],
          }
        : proState.layerPenCutout,
    [proState.layerPenCutout, proState.layerPenCutoutByProject, projectId],
  );
  const activeLayerGroundReflection = useMemo(
    () =>
      projectId && proState.layerGroundReflectionByProject[projectId]
        ? {
            ...proState.layerGroundReflection,
            ...proState.layerGroundReflectionByProject[projectId],
          }
        : proState.layerGroundReflection,
    [proState.layerGroundReflection, proState.layerGroundReflectionByProject, projectId],
  );
  const gradientPatternState = useGradientPatternState();
  const activeLayerGradientPattern = useMemo(
    () => resolveProjectGradientPatternMap(gradientPatternState, projectId),
    [gradientPatternState, projectId],
  );
  const textWarpTelopState = useTextWarpTelopState();
  const activeLayerTextWarpTelop = useMemo(
    () => resolveProjectTextWarpTelopMap(textWarpTelopState, projectId),
    [textWarpTelopState, projectId],
  );
  const retouchHealState = useRetouchHealState();
  const activeLayerRetouchHealMap = useMemo(
    () => resolveProjectRetouchHealMap(retouchHealState, projectId),
    [retouchHealState, projectId],
  );
  const retouchTargetLayerId =
    selectedLayer?.id ?? project?.layers[project.layers.length - 1]?.id ?? null;
  const activeLayerRetouchHeal = useMemo(
    () => resolveLayerRetouchHeal(retouchHealState, retouchTargetLayerId, projectId),
    [retouchHealState, retouchTargetLayerId, projectId],
  );
  const isRetouchPaintInteractive = Boolean(
    hasLayers && retouchTargetLayerId && retouchHealState.paintActive,
  );
  const dodgeBurnState = useDodgeBurnState();
  const activeLayerDodgeBurnMap = useMemo(
    () => resolveProjectDodgeBurnMap(dodgeBurnState, projectId),
    [dodgeBurnState, projectId],
  );
  const activeLayerDodgeBurn = useMemo(
    () => resolveLayerDodgeBurn(dodgeBurnState, retouchTargetLayerId, projectId),
    [dodgeBurnState, retouchTargetLayerId, projectId],
  );
  const isDodgeBurnPaintInteractive = Boolean(
    hasLayers && retouchTargetLayerId && dodgeBurnState.paintActive,
  );
  const semanticPaintState = useSemanticPaintState();
  const activeSemanticPaintProject = useMemo(
    () => resolveProjectSemanticPaint(semanticPaintState, projectId),
    [semanticPaintState, projectId],
  );
  const isSemanticBucketInteractive = Boolean(
    hasLayers && retouchTargetLayerId && semanticPaintState.bucketPaintActive,
  );
  const semanticProjectScope = normalizeSemanticProjectScope(projectId);
  const activeSemanticInspection =
    semanticPaintState.inspection.active &&
    semanticPaintState.inspection.projectScope === semanticProjectScope &&
    (!retouchTargetLayerId || semanticPaintState.inspection.layerId === retouchTargetLayerId)
      ? semanticPaintState.inspection
      : null;
  const onionSkinState = useOnionSkinState();
  const activeOnionSkinProject = useMemo(
    () => resolveProjectOnionSkin(onionSkinState, projectId),
    [onionSkinState, projectId],
  );
  const activeOnionSkinDrawing = useMemo(
    () => resolveCurrentDrawing(activeOnionSkinProject),
    [activeOnionSkinProject],
  );
  const hasOnionSkinStage = Boolean(
    activeOnionSkinProject.config.enabled ||
      onionSkinState.penDrawActive ||
      hasActiveOnionSkinContent(activeOnionSkinProject, activeOnionSkinStroke),
  );
  const hasRenderableStage = hasLayers || hasOnionSkinStage;
  const isOnionSkinPenInteractive = Boolean(hasRenderableStage && onionSkinState.penDrawActive);
  const isPerspectiveWarpEditInteractive = Boolean(
    hasLayers && retouchTargetLayerId && proState.perspectiveWarpEditActive,
  );
  const activeTargetPerspectiveWarp = useMemo(
    () => resolveLayerPerspectiveWarp(proState, retouchTargetLayerId, projectId),
    [proState, retouchTargetLayerId, projectId],
  );
  const perspectiveWarpGridLines = useMemo(
    () =>
      isPerspectiveWarpEditInteractive && activeTargetPerspectiveWarp.showGridOverlay
        ? computePerspectiveGridLines(activeTargetPerspectiveWarp.corners, 3)
        : [],
    [
      isPerspectiveWarpEditInteractive,
      activeTargetPerspectiveWarp.showGridOverlay,
      activeTargetPerspectiveWarp.corners,
    ],
  );
  const [draggingPerspectiveCorner, setDraggingPerspectiveCorner] =
    useState<PerspectiveCornerIndex | null>(null);
  const isPenCutoutEditInteractive = Boolean(
    hasLayers && retouchTargetLayerId && proState.penCutoutEditActive,
  );
  const activeTargetPenCutout = useMemo(
    () => resolveLayerPenCutout(proState, retouchTargetLayerId, projectId),
    [proState, retouchTargetLayerId, projectId],
  );
  const penCutoutSvgPathD = useMemo(
    () =>
      isPenCutoutEditInteractive && activeTargetPenCutout.points.length > 0
        ? buildPenCutoutSvgPath(
            activeTargetPenCutout.points,
            activeTargetPenCutout.curveMode,
            activeTargetPenCutout.closed,
            100,
          )
        : "",
    [
      isPenCutoutEditInteractive,
      activeTargetPenCutout.points,
      activeTargetPenCutout.curveMode,
      activeTargetPenCutout.closed,
    ],
  );
  const [draggingPenCutoutPointId, setDraggingPenCutoutPointId] = useState<string | null>(null);
  const [penCutoutHoverNorm, setPenCutoutHoverNorm] = useState<{ x: number; y: number } | null>(
    null,
  );
  const detailDehazeState = usePhotoDetailDehazeState();
  const activeLayerDetailDehazeMap = useMemo(
    () => resolveProjectPhotoDetailDehazeMap(detailDehazeState, projectId),
    [detailDehazeState, projectId],
  );
  const activeLayerBlendIf = useMemo(
    () =>
      projectId && proState.layerBlendIfByProject[projectId]
        ? { ...proState.layerBlendIf, ...proState.layerBlendIfByProject[projectId] }
        : proState.layerBlendIf,
    [proState.layerBlendIf, proState.layerBlendIfByProject, projectId],
  );
  const activeColorMatchWipe = useMemo(
    () =>
      projectId && proState.colorMatchWipeByProject[projectId]
        ? proState.colorMatchWipeByProject[projectId]
        : proState.colorMatchWipe,
    [proState.colorMatchWipe, proState.colorMatchWipeByProject, projectId],
  );
  const activeCanvasExtensionFill = useMemo(
    () => resolveProjectCanvasExtensionFill(proState, projectId),
    [proState, projectId],
  );
  const activeSmartFilters = useMemo(
    () => resolveProjectSmartFilters(proState, projectId),
    [proState, projectId],
  );

  const applyViewportZoom = useCallback(
    (nextZoom: number, nextPan?: Point2D) => {
      const clamped = clampViewportZoom(nextZoom);
      setViewportZoom(clamped);
      if (nextPan) {
        setPanOffset(nextPan);
      }
      lastSyncedStudioZoomRef.current = Math.max(0.25, Math.min(4, Number(clamped.toFixed(2))));
      lastSyncedFitModeRef.current = false;
      studio.setZoom(clamped);
    },
    [studio],
  );

  const resetToFit = useCallback(() => {
    setPanOffset({ x: 0, y: 0 });
    setViewportZoom(1);
    lastSyncedStudioZoomRef.current = 1;
    lastSyncedFitModeRef.current = true;
    studio.zoomFit();
  }, [studio]);

  // Sync external zoom/fit changes (e.g. keyboard shortcuts in useStudioShortcuts)
  useEffect(() => {
    if (studio.fitMode && !lastSyncedFitModeRef.current) {
      lastSyncedFitModeRef.current = true;
      lastSyncedStudioZoomRef.current = 1;
      setViewportZoom(1);
      setPanOffset({ x: 0, y: 0 });
      return;
    }
    if (studio.zoom !== lastSyncedStudioZoomRef.current) {
      lastSyncedStudioZoomRef.current = studio.zoom;
      lastSyncedFitModeRef.current = studio.fitMode;
      setViewportZoom(clampViewportZoom(studio.zoom));
    }
  }, [studio.zoom, studio.fitMode]);

  // Observe container dimensions
  useEffect(() => {
    if (!hasProject) return;
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({
          width: Math.max(240, rect.width),
          height: Math.max(200, rect.height),
        });
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setContainerSize({ width: Math.max(240, rect.width), height: Math.max(200, rect.height) });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasProject]);

  // Smooth wheel / Ctrl+wheel zoom anchored at cursor (10% - 800%)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasProject) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const baseZoom = fitModeRef.current ? 1 : viewportZoomRef.current;
      const nextZoom = computeWheelZoom(baseZoom, e.deltaY, e.ctrlKey || e.metaKey);
      if (nextZoom === baseZoom && !fitModeRef.current) return;

      const rect = el.getBoundingClientRect();
      const cursorOffset: Point2D = {
        x: e.clientX - (rect.left + rect.width / 2),
        y: e.clientY - (rect.top + rect.height / 2),
      };
      const nextPan = computeZoomAnchoredPan(
        panOffsetRef.current,
        cursorOffset,
        baseZoom,
        nextZoom,
      );
      applyViewportZoom(nextZoom, nextPan);
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleWheel);
    };
  }, [applyViewportZoom, hasProject]);

  // Space-bar hold temporary pan (restores prior tool upon Space release)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const effectiveMode = studio.activeStudioMode ?? studio.workspace;
      if (e.code !== "Space" || e.repeat || effectiveMode !== "photo") return;
      if (isImeComposingKeyEvent(e) || isStudioBlockingModalOpen(studio)) return;
      if (isEditableElement(e.target)) return;
      if (activeToolRef.current !== "hand") {
        toolBeforeSpaceRef.current = activeToolRef.current;
      }
      setIsSpacePanning(true);
    };

    const releaseSpace = () => {
      setIsSpacePanning(false);
      if (toolBeforeSpaceRef.current) {
        const restoreTool = toolBeforeSpaceRef.current;
        toolBeforeSpaceRef.current = null;
        studio.setActiveTool(restoreTool);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        releaseSpace();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseSpace);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseSpace);
    };
  }, [studio]);

  // Initialize & sync interactive crop draft when Crop tool is active
  const projectCropWidth = project?.canvas.width ?? 0;
  const projectCropHeight = project?.canvas.height ?? 0;
  const projectCropRect = project?.crop ?? null;
  useEffect(() => {
    if (!hasProject || activeTool !== "crop") {
      setDraftCrop((prev) => (prev === null ? prev : null));
      setActiveDraftCrop(null);
      return;
    }
    const initial = createInitialCropBox(projectCropWidth, projectCropHeight, projectCropRect);
    setDraftCrop(initial);
    setActiveDraftCrop(initial);
  }, [hasProject, projectCropWidth, projectCropHeight, projectCropRect, activeTool]);

  useEffect(() => {
    if (activeTool !== "crop") return;
    return subscribeActiveDraftCrop((next) => {
      if (next) {
        setDraftCrop(next);
      }
    });
  }, [activeTool]);

  const confirmCrop = useCallback(() => {
    if (!draftCrop) return;
    void studio.applyCrop({
      x: draftCrop.x,
      y: draftCrop.y,
      width: draftCrop.width,
      height: draftCrop.height,
      rotationDeg: draftCrop.rotationDeg,
    });
    setActiveDraftCrop(null);
    selectTool("select");
  }, [draftCrop, selectTool, studio]);

  const cancelCrop = useCallback(() => {
    setDraftCrop(null);
    setActiveDraftCrop(null);
    selectTool("select");
  }, [selectTool]);

  // Direct Photo canvas shortcuts: [ / ] brush radius, Cmd/Ctrl+D deselect, Cmd/Ctrl+Shift+I invert
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const effectiveMode = studio.activeStudioMode ?? studio.workspace;
      if (effectiveMode !== "photo") return;
      if (isImeComposingKeyEvent(e) || isStudioBlockingModalOpen(studio)) return;
      if (isEditableElement(e.target)) return;

      const action = resolvePhotoCanvasShortcut(e, getPhotoProState().brushRadiusPx);
      if (!action) return;

      e.preventDefault();
      if (action.type === "brush_decrease" || action.type === "brush_increase") {
        photoProActions.setBrushSettings({ radiusPx: action.radiusPx });
        setBrushRadiusHudPx(action.radiusPx);
        if (brushHudTimerRef.current) {
          clearTimeout(brushHudTimerRef.current);
        }
        brushHudTimerRef.current = setTimeout(() => {
          setBrushRadiusHudPx(null);
        }, 900);
      } else if (action.type === "selection_clear") {
        void executeClearSelection(studio);
      } else if (action.type === "selection_invert") {
        void executeInvertSelection(studio, canvasWidth, canvasHeight);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (brushHudTimerRef.current) {
        clearTimeout(brushHudTimerRef.current);
      }
    };
  }, [studio, canvasWidth, canvasHeight]);

  // Clear floating brush cursor / path preview cursor when leaving relevant tools
  useEffect(() => {
    if (
      !isRetouchPaintInteractive &&
      !isDodgeBurnPaintInteractive &&
      activeTool !== "brush" &&
      activeTool !== "mask" &&
      activeTool !== "healing" &&
      activeTool !== "clone"
    ) {
      setBrushCursorPos(null);
    }
    if (activeTool !== "pen" && activeTool !== "polygonal_lasso") {
      setPathCursorDoc(null);
    }
  }, [activeTool, isRetouchPaintInteractive, isDodgeBurnPaintInteractive]);

  // Enter / Escape / Backspace shortcuts for Pen & Lasso interactive drawing
  useEffect(() => {
    if (!isPerspectiveWarpEditInteractive || typeof window === "undefined") return;
    const onEscapePerspective = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        photoProActions.setPerspectiveWarpEditActive(false);
        setDraggingPerspectiveCorner(null);
      }
    };
    window.addEventListener("keydown", onEscapePerspective);
    return () => window.removeEventListener("keydown", onEscapePerspective);
  }, [isPerspectiveWarpEditInteractive]);

  const beginPerspectiveCornerDrag = useCallback(
    (cornerIndex: PerspectiveCornerIndex, e: React.PointerEvent<HTMLButtonElement>) => {
      if (!retouchTargetLayerId || !stageRef.current) return;
      e.stopPropagation();
      e.preventDefault();
      setDraggingPerspectiveCorner(cornerIndex);

      const updateFromClient = (clientX: number, clientY: number) => {
        const stageEl = stageRef.current;
        if (!stageEl) return;
        const rect = stageEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = (clientX - rect.left) / rect.width;
        const ny = (clientY - rect.top) / rect.height;
        photoProActions.setLayerPerspectiveCorner(
          retouchTargetLayerId,
          cornerIndex,
          { x: nx, y: ny },
          projectId,
        );
      };

      const onPointerMove = (moveEvt: PointerEvent) => {
        updateFromClient(moveEvt.clientX, moveEvt.clientY);
      };
      const onPointerUp = () => {
        setDraggingPerspectiveCorner(null);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    },
    [retouchTargetLayerId, projectId],
  );

  // Enter / Escape / Backspace shortcuts for Pen Cutout interactive path editing
  useEffect(() => {
    if (!isPenCutoutEditInteractive || typeof window === "undefined") return;
    const onPenCutoutKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const inInput = Boolean(
        activeEl &&
          (activeEl.tagName === "INPUT" ||
            activeEl.tagName === "TEXTAREA" ||
            activeEl.tagName === "SELECT" ||
            activeEl.isContentEditable),
      );
      if (e.key === "Escape") {
        photoProActions.setPenCutoutEditActive(false);
        setDraggingPenCutoutPointId(null);
        setPenCutoutHoverNorm(null);
        return;
      }
      if (inInput || !retouchTargetLayerId) return;
      if (e.key === "Enter") {
        const latest = resolveLayerPenCutout(getPhotoProState(), retouchTargetLayerId, projectId);
        if (!latest.closed && latest.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS) {
          e.preventDefault();
          photoProActions.closeLayerPenCutout(retouchTargetLayerId, projectId);
        }
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        const latest = resolveLayerPenCutout(getPhotoProState(), retouchTargetLayerId, projectId);
        if (latest.points.length > 0) {
          e.preventDefault();
          photoProActions.removeLastLayerPenCutoutPoint(retouchTargetLayerId, projectId);
        }
      }
    };
    window.addEventListener("keydown", onPenCutoutKeyDown);
    return () => window.removeEventListener("keydown", onPenCutoutKeyDown);
  }, [isPenCutoutEditInteractive, retouchTargetLayerId, projectId]);

  const beginPenCutoutVertexDrag = useCallback(
    (pointId: string, isFirstOpenVertex: boolean, e: React.PointerEvent<HTMLButtonElement>) => {
      if (!retouchTargetLayerId || !stageRef.current) return;
      e.stopPropagation();
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      setDraggingPenCutoutPointId(pointId);

      const updateFromClient = (clientX: number, clientY: number) => {
        const stageEl = stageRef.current;
        if (!stageEl) return;
        const rect = stageEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
        photoProActions.updateLayerPenCutoutPoint(
          retouchTargetLayerId,
          pointId,
          { x: nx, y: ny },
          projectId,
        );
      };

      const onPointerMove = (moveEvt: PointerEvent) => {
        if (!moved && Math.hypot(moveEvt.clientX - startX, moveEvt.clientY - startY) >= 4) {
          moved = true;
        }
        if (moved) {
          updateFromClient(moveEvt.clientX, moveEvt.clientY);
        }
      };
      const onPointerUp = () => {
        setDraggingPenCutoutPointId(null);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        if (!moved && isFirstOpenVertex) {
          const latest = resolveLayerPenCutout(getPhotoProState(), retouchTargetLayerId, projectId);
          if (!latest.closed && latest.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS) {
            photoProActions.closeLayerPenCutout(retouchTargetLayerId, projectId);
          }
        }
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    },
    [retouchTargetLayerId, projectId],
  );

  // Enter / Escape / Backspace shortcuts for Pen & Lasso interactive drawing (existing)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const isVectorOrLassoTool =
      activeTool === "pen" || activeTool === "lasso" || activeTool === "polygonal_lasso";
    const onKeyDown = (e: KeyboardEvent) => {
      if (studio.workspace !== "photo") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(e.target)) return;
      const current = getPhotoProState();

      if (e.key === "Escape") {
        if (getPhotoCompareEyedropperState().activeEyedropper) {
          e.preventDefault();
          photoCompareEyedropperActions.disarmEyedropper();
          return;
        }
        if (current.magicWandSeedPickActive) {
          e.preventDefault();
          photoProActions.setMagicWandSeedPickActive(false);
          return;
        }
        if (activeTool === "magic_wand") {
          e.preventDefault();
          photoProActions.setExtendedTool(null);
          return;
        }
        if (current.draftPenPath || current.draftLasso) {
          e.preventDefault();
          photoProActions.cancelDraftPath();
          return;
        }
        if (isVectorOrLassoTool && (current.committedPenPath || current.committedLasso)) {
          e.preventDefault();
          photoProActions.clearVectorPaths();
          return;
        }
        return;
      }

      if (!isVectorOrLassoTool) return;

      if (e.key === "Enter") {
        if (current.draftPenPath) {
          e.preventDefault();
          photoProActions.commitPenPath();
        } else if (current.draftLasso?.mode === "polygonal") {
          e.preventDefault();
          photoProActions.commitPolygonalLasso();
        } else if (current.committedPenPath || current.committedLasso) {
          e.preventDefault();
          photoProActions.convertCommittedPathToSelectionMask(canvasWidth, canvasHeight);
        }
      } else if (e.key === "Backspace" || e.key === "Delete") {
        if (activeTool === "pen" && current.draftPenPath) {
          e.preventDefault();
          photoProActions.removeLastPenAnchor();
        } else if (activeTool === "polygonal_lasso" && current.draftLasso?.mode === "polygonal") {
          e.preventDefault();
          photoProActions.removeLastLassoVertex();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTool, canvasWidth, canvasHeight, studio.workspace]);

  useEffect(() => {
    return () => {
      if (cloneHintTimerRef.current) {
        clearTimeout(cloneHintTimerRef.current);
      }
    };
  }, []);

  // Auto-dismiss transient tone eyedropper toast after 4 seconds
  useEffect(() => {
    if (!compareEyedropperState.statusToast) return;
    const timer = setTimeout(() => {
      photoCompareEyedropperActions.clearStatusToast();
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [compareEyedropperState.statusToast]);

  // Enter to confirm / Escape to cancel while Crop tool is active
  useEffect(() => {
    if (activeTool !== "crop") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const effectiveMode = studio.activeStudioMode ?? studio.workspace;
      if (effectiveMode !== "photo") return;
      if (isImeComposingKeyEvent(e) || isStudioBlockingModalOpen(studio)) return;
      if (isEditableElement(e.target)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        confirmCrop();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelCrop();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancelCrop, confirmCrop, activeTool, studio]);

  // Preload Rust-rendered preview image in Tauri mode only when previewUri or reload nonce changes
  useEffect(() => {
    if (!hasLayers) {
      setTauriPreviewImage(null);
      if (
        getPhotoProState().previewDiagnostic !== null ||
        getPhotoProState().histogramDiagnostic !== null
      ) {
        photoProActions.clearPhotoDiagnostics();
      }
      return;
    }
    if (studio.clientMode !== "tauri" || !effectivePreviewUri) {
      setTauriPreviewImage(null);
      return;
    }
    if (typeof Image === "undefined") {
      return;
    }
    let active = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (active) {
        setTauriPreviewImage(img);
        if (getPhotoProState().previewDiagnostic !== null) {
          photoProActions.setPreviewDiagnostic(null);
        }
      }
    };
    img.onerror = () => {
      if (active) {
        setTauriPreviewImage(null);
        if (projectId) {
          void probeTauriPhotoPreview(projectId, previewBackend);
        }
      }
    };
    img.src = effectivePreviewUri;
    return () => {
      active = false;
    };
  }, [studio.clientMode, hasLayers, projectId, effectivePreviewUri, previewBackend]);

  // オニオンスキン表示中・作画中の [ / ] キーによる素早い前後絵めくり（止め区間スキップ対応）
  useEffect(() => {
    if (!activeOnionSkinProject.config.enabled && !onionSkinState.penDrawActive) {
      return;
    }
    const onOnionSkinKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (ev.key === "[") {
        ev.preventDefault();
        onionSkinActions.stepDistinctDrawing("before", projectId);
      } else if (ev.key === "]") {
        ev.preventDefault();
        onionSkinActions.stepDistinctDrawing("after", projectId);
      } else if (ev.key === "Escape" && onionSkinState.penDrawActive) {
        ev.preventDefault();
        onionSkinActions.setPenDrawActive(false);
      }
    };
    window.addEventListener("keydown", onOnionSkinKeyDown);
    return () => window.removeEventListener("keydown", onOnionSkinKeyDown);
  }, [activeOnionSkinProject.config.enabled, onionSkinState.penDrawActive, projectId]);

  // Render live composite canvas (After) + optional Before canvas for split comparison
  useEffect(() => {
    if (!project || !hasRenderableStage) {
      lastHistogramKeyRef.current = null;
      setHistogram(null);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const aspect = project.canvas.width / Math.max(1, project.canvas.height);
    const renderW = aspect >= 1 ? 640 : Math.round(640 * aspect);
    const renderH = aspect >= 1 ? Math.round(640 / aspect) : 640;

    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }
    const isTauri = studio.clientMode === "tauri";
    const hist = renderPhotoProToCanvas(canvas, project, studio.loadedImages, {
      bypassAdjustment: false,
      toneCurve: proState.toneCurve,
      levels: activeLevels,
      hslMixer: activeHslMixer,
      smartFilters: activeSmartFilters,
      magicWand: activeMagicWand,
      layerStyles: proState.layerStyles,
      layerLiquify: activeLayerLiquify,
      layerPerspectiveWarp: activeLayerPerspectiveWarp,
      layerPenCutout: activeLayerPenCutout,
      layerGroundReflection: activeLayerGroundReflection,
      layerBlendIf: activeLayerBlendIf,
      layerGradientPattern: activeLayerGradientPattern,
      layerTextWarpTelop: activeLayerTextWarpTelop,
      layerRetouchHeal: activeLayerRetouchHealMap,
      activeRetouchHealStroke,
      layerDodgeBurn: activeLayerDodgeBurnMap,
      activeDodgeBurnStroke,
      layerDetailDehaze: activeLayerDetailDehazeMap,
      semanticPaint: activeSemanticPaintProject,
      onionSkin: activeOnionSkinProject,
      activeOnionSkinStroke,
      includeOnionSkinOverlay: true,
      colorMatchWipe: activeColorMatchWipe,
      lensPerspective: activeLensPerspective,
      cropStraighten: activeCropStraighten,
      canvasExtensionFill: activeCanvasExtensionFill,
      activeLayerId: studio.selectedLayerId,
      strokes: proState.strokes,
      activeStroke,
      layerMaskOptions: proState.layerMaskOptions,
      layerSelectionMasks: proState.layerSelectionMasks,
      healingPatches: proState.healingPatches,
      activeHealingPatch,
      cloneStrokes: proState.cloneStrokes,
      activeCloneStroke,
      isTauriMode: isTauri,
      tauriPreviewImage: isTauri ? tauriPreviewImage : null,
    });
    if (!isTauri && hist) {
      setHistogram(hist);
    }

    if (isSplitCompareActive && beforeCanvasRef.current) {
      const beforeCanvas = beforeCanvasRef.current;
      if (beforeCanvas.width !== renderW || beforeCanvas.height !== renderH) {
        beforeCanvas.width = renderW;
        beforeCanvas.height = renderH;
      }
      renderPhotoProToCanvas(beforeCanvas, project, studio.loadedImages, {
        bypassAdjustment: true,
        toneCurve: proState.toneCurve,
        levels: null,
        hslMixer: null,
        smartFilters: null,
        magicWand: null,
        layerStyles: null,
        layerLiquify: null,
        layerPerspectiveWarp: null,
        layerPenCutout: null,
        layerGroundReflection: null,
        layerBlendIf: null,
        layerGradientPattern: null,
        layerTextWarpTelop: null,
        layerRetouchHeal: null,
        layerDodgeBurn: null,
        layerDetailDehaze: null,
        semanticPaint: null,
        onionSkin: null,
        includeOnionSkinOverlay: false,
        colorMatchWipe: null,
        lensPerspective: null,
        cropStraighten: null,
        strokes: [],
        healingPatches: [],
        cloneStrokes: [],
        isTauriMode: isTauri,
        tauriPreviewImage: isTauri ? tauriPreviewImage : null,
      });
    }
  }, [
    project,
    hasRenderableStage,
    studio.clientMode,
    isSplitCompareActive,
    studio.loadedImages,
    tauriPreviewImage,
    setHistogram,
    proState.toneCurve,
    activeLevels,
    activeHslMixer,
    activeSmartFilters,
    activeMagicWand,
    proState.layerStyles,
    activeLayerLiquify,
    activeLayerPerspectiveWarp,
    activeLayerPenCutout,
    activeLayerGroundReflection,
    activeLayerBlendIf,
    activeLayerGradientPattern,
    activeLayerTextWarpTelop,
    activeLayerRetouchHealMap,
    activeRetouchHealStroke,
    activeLayerDodgeBurnMap,
    activeDodgeBurnStroke,
    activeLayerDetailDehazeMap,
    activeSemanticPaintProject,
    activeOnionSkinProject,
    activeOnionSkinStroke,
    activeColorMatchWipe,
    activeLensPerspective,
    activeCropStraighten,
    activeCanvasExtensionFill,
    studio.selectedLayerId,
    proState.strokes,
    proState.layerMaskOptions,
    proState.layerSelectionMasks,
    activeStroke,
    proState.healingPatches,
    activeHealingPatch,
    proState.cloneStrokes,
    activeCloneStroke,
  ]);

  // Clear stale seed-pick mode when the project has no layers
  useEffect(() => {
    if (!hasLayers && proState.magicWandSeedPickActive) {
      photoProActions.setMagicWandSeedPickActive(false);
    }
  }, [hasLayers, proState.magicWandSeedPickActive]);

  // Publish compact unmasked RGBA sample of real photo pixels to photoProStore for MagicWandRefinePanel preview
  const magicWandSampleInputsRef = useRef<{
    project: ProjectSnapshotDto_Serialize | null;
    loadedImages: Map<string, HTMLImageElement>;
    selectedLayerId: string | null;
    clientMode: StudioStateController["clientMode"];
    tauriPreviewImage: HTMLImageElement | null;
  }>({
    project,
    loadedImages: studio.loadedImages,
    selectedLayerId: studio.selectedLayerId,
    clientMode: studio.clientMode,
    tauriPreviewImage,
  });
  magicWandSampleInputsRef.current = {
    project,
    loadedImages: studio.loadedImages,
    selectedLayerId: studio.selectedLayerId,
    clientMode: studio.clientMode,
    tauriPreviewImage,
  };

  const magicWandSampleKey = useMemo(() => {
    if (!project || project.layers.length === 0) return null;
    const layerSummary = project.layers
      .map((layer) => {
        const loadedSrc = layer.sourcePath
          ? (studio.loadedImages.get(layer.sourcePath)?.src ?? "")
          : "";
        return [
          layer.id,
          layer.kind,
          layer.visible ? "1" : "0",
          layer.opacity ?? 1,
          layer.blendMode,
          layer.sourcePath ?? "",
          loadedSrc,
          layer.fillHex ?? "",
          layer.textSpec ? JSON.stringify(layer.textSpec) : "",
          layer.shapeSpec ? JSON.stringify(layer.shapeSpec) : "",
          layer.transform ? JSON.stringify(layer.transform) : "",
          layer.effects ? JSON.stringify(layer.effects) : "",
        ].join("|");
      })
      .join(";");
    const tauriImgSummary =
      studio.clientMode === "tauri" && tauriPreviewImage
        ? `${tauriPreviewImage.src}:${tauriPreviewImage.naturalWidth}x${tauriPreviewImage.naturalHeight}:${tauriPreviewImage.complete ? "1" : "0"}`
        : "";
    return [
      project.id,
      project.revision,
      `${project.canvas.width}x${project.canvas.height}`,
      project.canvas.backgroundHex,
      JSON.stringify(project.masterAdjustment),
      studio.selectedLayerId ?? "",
      studio.clientMode,
      tauriImgSummary,
      layerSummary,
    ].join("::");
  }, [project, studio.loadedImages, studio.selectedLayerId, studio.clientMode, tauriPreviewImage]);

  useEffect(() => {
    if (!magicWandSampleKey) {
      lastMagicWandSampleKeyRef.current = null;
      if (getPhotoProState().magicWandPreviewSample !== null) {
        photoProActions.setMagicWandPreviewSample(null);
      }
      return;
    }
    if (lastMagicWandSampleKeyRef.current === magicWandSampleKey) {
      return;
    }
    const latest = magicWandSampleInputsRef.current;
    if (!latest.project || latest.project.layers.length === 0) {
      lastMagicWandSampleKeyRef.current = null;
      return;
    }
    const isTauri = latest.clientMode === "tauri";
    const sample = captureMagicWandPreviewSample(latest.project, latest.loadedImages, {
      activeLayerId: latest.selectedLayerId,
      isTauriMode: isTauri,
      tauriPreviewImage: isTauri ? latest.tauriPreviewImage : null,
    });
    lastMagicWandSampleKeyRef.current = magicWandSampleKey;
    if (sample) {
      photoProActions.setMagicWandPreviewSample(sample);
    }
  }, [magicWandSampleKey]);

  // Fetch real 256-bin Rust RGB histogram once per (projectId, revision, reloadNonce) in Tauri desktop app
  useEffect(() => {
    if (studio.clientMode !== "tauri" || !projectId || !hasLayers) return;
    const key = `${projectId}:${projectRevision}:${proState.previewReloadNonce}`;
    if (lastHistogramKeyRef.current === key) return;
    lastHistogramKeyRef.current = key;

    let active = true;
    void fetchTauriPhotoHistogramWithDiagnostic(projectId, previewBackend, {
      notifyToast: true,
    }).then((result) => {
      if (!active) return;
      if (result.ok) {
        setHistogram(convertPhotoHistogramDto(result.histogram));
      } else {
        setHistogram(null);
      }
    });
    return () => {
      active = false;
    };
  }, [
    studio.clientMode,
    projectId,
    projectRevision,
    proState.previewReloadNonce,
    hasLayers,
    previewBackend,
    setHistogram,
  ]);

  if (!project) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--bg-canvas)] text-[12px] text-[var(--text-muted)]">
        キャンバスを初期化しています...
      </div>
    );
  }

  // Compute display size based on fitMode or explicit zoom (10% - 800%)
  const availW = Math.max(240, containerSize.width - (studio.showRulers ? 72 : 54));
  const availH = Math.max(180, containerSize.height - (studio.showRulers ? 76 : 58));
  const fitScale = Math.min(
    availW / Math.max(1, project.canvas.width),
    availH / Math.max(1, project.canvas.height),
  );
  const effectiveZoom = studio.fitMode ? 1 : viewportZoom;
  const effectiveScale = fitScale * effectiveZoom;
  const displayW = Math.max(16, Math.round(project.canvas.width * effectiveScale));
  const displayH = Math.max(16, Math.round(project.canvas.height * effectiveScale));

  const activeCropBox: CropBox | null =
    activeTool === "crop"
      ? (draftCrop ??
        createInitialCropBox(project.canvas.width, project.canvas.height, project.crop))
      : project.crop
        ? {
            x: project.crop.x,
            y: project.crop.y,
            width: project.crop.width,
            height: project.crop.height,
            rotationDeg: project.crop.rotationDeg ?? 0,
          }
        : null;

  const cropOverlayStyle = activeCropBox
    ? {
        leftPct: (activeCropBox.x / Math.max(1, project.canvas.width)) * 100,
        topPct: (activeCropBox.y / Math.max(1, project.canvas.height)) * 100,
        widthPct: (activeCropBox.width / Math.max(1, project.canvas.width)) * 100,
        heightPct: (activeCropBox.height / Math.max(1, project.canvas.height)) * 100,
      }
    : null;

  const clientToDocumentPoint = (clientX: number, clientY: number): Point2D | null => {
    const stageEl = stageRef.current;
    if (!stageEl) return null;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      x: Math.round(nx * project.canvas.width),
      y: Math.round(ny * project.canvas.height),
    };
  };

  const sampleCanvasPixelAt = (clientX: number, clientY: number): boolean => {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return false;
    }
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    const docX = Math.round(nx * project.canvas.width);
    const docY = Math.round(ny * project.canvas.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    const px = Math.min(canvas.width - 1, Math.max(0, Math.floor(nx * canvas.width)));
    const py = Math.min(canvas.height - 1, Math.max(0, Math.floor(ny * canvas.height)));
    try {
      const data = ctx.getImageData(px, py, 1, 1).data;
      photoProActions.setSampledColor(
        createSampledColor(docX, docY, data[0], data[1], data[2], data[3]),
      );
      return true;
    } catch {
      return false;
    }
  };

  const pickMagicWandSeedAt = (clientX: number, clientY: number, keepPickMode = false): boolean => {
    const canvas = canvasRef.current;
    const stageEl = stageRef.current;
    const rect = canvas?.getBoundingClientRect() ?? stageEl?.getBoundingClientRect();
    if (!rect) return false;
    const seed = computeNormalizedCanvasSeedFromClient(clientX, clientY, rect);
    if (!seed) return false;

    let sampledHex: string | undefined;
    if (canvas && !activeMagicWand.enabled) {
      const ctx = canvas.getContext("2d");
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        const px = Math.min(
          canvas.width - 1,
          Math.max(0, Math.round(seed.seedX * (canvas.width - 1))),
        );
        const py = Math.min(
          canvas.height - 1,
          Math.max(0, Math.round(seed.seedY * (canvas.height - 1))),
        );
        try {
          const data = ctx.getImageData(px, py, 1, 1).data;
          if (data[3] > 0) {
            sampledHex = rgbaToHex(data[0], data[1], data[2]);
          }
        } catch {
          // Ignore tainted canvas reads; fallback to unmasked sample below.
        }
      }
    }

    if (!sampledHex) {
      const unmaskedSample = resolveProjectMagicWandPreviewSample(getPhotoProState(), projectId);
      if (unmaskedSample) {
        sampledHex = samplePixelHexAtNormalizedCoords(
          unmaskedSample.rgba,
          unmaskedSample.width,
          unmaskedSample.height,
          seed.seedX,
          seed.seedY,
        );
      }
    }

    if (!sampledHex && canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        const px = Math.min(
          canvas.width - 1,
          Math.max(0, Math.round(seed.seedX * (canvas.width - 1))),
        );
        const py = Math.min(
          canvas.height - 1,
          Math.max(0, Math.round(seed.seedY * (canvas.height - 1))),
        );
        try {
          const data = ctx.getImageData(px, py, 1, 1).data;
          if (data[3] > 0) {
            sampledHex = rgbaToHex(data[0], data[1], data[2]);
          }
        } catch {
          // Ignore tainted canvas reads; normalized seed coordinates are still persisted.
        }
      }
    }

    photoProActions.pickMagicWandSeedFromCanvas(seed.seedX, seed.seedY, {
      ...(sampledHex ? { targetColorHex: sampledHex } : {}),
      projectId,
      keepPickMode,
    });
    return true;
  };

  const beginPanDrag = (startX: number, startY: number) => {
    const origX = panOffsetRef.current.x;
    const origY = panOffsetRef.current.y;
    setIsPanning(true);

    const onMove = (ev: globalThis.MouseEvent) => {
      setPanOffset({
        x: origX + (ev.clientX - startX),
        y: origY + (ev.clientY - startY),
      });
    };
    const onUp = () => {
      setIsPanning(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginEyedropperDrag = (startX: number, startY: number) => {
    sampleCanvasPixelAt(startX, startY);
    const onMove = (ev: globalThis.MouseEvent) => {
      sampleCanvasPixelAt(ev.clientX, ev.clientY);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginMarqueeDrag = (startClientX: number, startClientY: number) => {
    const startPt = clientToDocumentPoint(startClientX, startClientY);
    if (!startPt) return;
    setSelectionInverted(false);
    const currentState = getPhotoProState();
    const shape = currentState.marqueeShape;
    const featherPx = currentState.marqueeFeatherPx;

    const onMove = (ev: globalThis.MouseEvent) => {
      const currPt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!currPt) return;
      const nextSel = computeSelectionFromDrag(
        startPt.x,
        startPt.y,
        currPt.x,
        currPt.y,
        project.canvas.width,
        project.canvas.height,
        shape,
        featherPx,
        ev.shiftKey,
      );
      photoProActions.setSelection(nextSel);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginPenAnchorInteraction = (startClientX: number, startClientY: number) => {
    const startPt = clientToDocumentPoint(startClientX, startClientY);
    if (!startPt) return;

    const currentDraft = getPhotoProState().draftPenPath;
    if (currentDraft && currentDraft.anchors.length >= 2) {
      const first = currentDraft.anchors[0];
      const closable =
        currentDraft.anchors.length >= 3 ||
        currentDraft.anchors.some(
          (anchor) => anchor.inHandle !== null || anchor.outHandle !== null,
        );
      if (closable && isPointNearPathOrigin(startPt, first, effectiveScale)) {
        photoProActions.commitPenPath();
        return;
      }
    }

    const addedAnchor = photoProActions.addPenAnchor(startPt.x, startPt.y);
    let draggingHandle = false;

    const onMove = (ev: globalThis.MouseEvent) => {
      const currPt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!currPt) return;
      if (!draggingHandle && Math.hypot(currPt.x - startPt.x, currPt.y - startPt.y) < 3) {
        return;
      }
      draggingHandle = true;
      photoProActions.dragPenAnchorHandle(addedAnchor.id, currPt.x, currPt.y, {
        symmetric: !ev.altKey,
      });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginPenAnchorMoveDrag = (
    e: MouseEvent,
    anchorId: string,
    isOriginOfOpenDraft: boolean,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const currentDraft = getPhotoProState().draftPenPath;
    if (isOriginOfOpenDraft && currentDraft) {
      const closable =
        currentDraft.anchors.length >= 3 ||
        currentDraft.anchors.some(
          (anchor) => anchor.inHandle !== null || anchor.outHandle !== null,
        );
      if (closable) {
        photoProActions.commitPenPath();
        return;
      }
    }
    let lastPt = clientToDocumentPoint(e.clientX, e.clientY);
    if (!lastPt) return;
    const onMove = (ev: globalThis.MouseEvent) => {
      const currPt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!currPt || !lastPt) return;
      const dx = currPt.x - lastPt.x;
      const dy = currPt.y - lastPt.y;
      if (dx === 0 && dy === 0) return;
      photoProActions.movePenAnchor(anchorId, dx, dy);
      lastPt = currPt;
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginPenHandleDrag = (e: MouseEvent, anchorId: string, handleKind: "in" | "out") => {
    e.stopPropagation();
    e.preventDefault();
    const onMove = (ev: globalThis.MouseEvent) => {
      const currPt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!currPt) return;
      photoProActions.updatePenAnchorHandles(
        anchorId,
        handleKind === "in" ? { inHandle: currPt } : { outHandle: currPt },
      );
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginFreehandLassoDrag = (startClientX: number, startClientY: number) => {
    const startPt = clientToDocumentPoint(startClientX, startClientY);
    if (!startPt) return;
    photoProActions.startFreehandLasso(startPt);

    const onMove = (ev: globalThis.MouseEvent) => {
      const currPt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!currPt) return;
      photoProActions.appendLassoPoint(currPt);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      photoProActions.commitFreehandLasso();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handlePolygonalLassoClick = (startClientX: number, startClientY: number) => {
    const pt = clientToDocumentPoint(startClientX, startClientY);
    if (!pt) return;
    const currentLasso = getPhotoProState().draftLasso;
    if (
      currentLasso &&
      currentLasso.mode === "polygonal" &&
      currentLasso.points.length >= 3 &&
      isPointNearPathOrigin(pt, currentLasso.points[0], effectiveScale)
    ) {
      photoProActions.commitPolygonalLasso();
      return;
    }
    photoProActions.addPolygonalLassoVertex(pt);
  };

  const beginBrushOrMaskDrag = (
    startClientX: number,
    startClientY: number,
    mode: "brush" | "mask",
  ) => {
    const startPt = clientToDocumentPoint(startClientX, startClientY);
    if (!startPt) return;
    const currentState = getPhotoProState();
    const strokeMode = mode === "mask" ? currentState.maskMode : "brush";
    const stroke: BrushStrokeRecord = {
      id: `stroke_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      mode: strokeMode,
      colorHex: currentState.foregroundHex,
      radiusPx: currentState.brushRadiusPx,
      opacity: currentState.brushOpacity,
      hardness: currentState.brushHardness,
      points: [startPt],
      clipSelection: currentState.selection ? { ...currentState.selection } : null,
      layerId: studio.selectedLayerId ?? undefined,
    };
    let latestStroke = stroke;
    setActiveStroke(stroke);

    const onMove = (ev: globalThis.MouseEvent) => {
      const pt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      const last = latestStroke.points[latestStroke.points.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 2) return;
      latestStroke = {
        ...latestStroke,
        points: [...latestStroke.points, pt],
      };
      setActiveStroke(latestStroke);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setActiveStroke(null);
      photoProActions.appendBrushStroke(latestStroke);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const showTemporaryCloneHint = (message: string) => {
    setCloneHintHud(message);
    if (cloneHintTimerRef.current) {
      clearTimeout(cloneHintTimerRef.current);
    }
    cloneHintTimerRef.current = setTimeout(() => {
      setCloneHintHud(null);
    }, 1800);
  };

  const clientToNormalizedCanvasPoint = (
    clientX: number,
    clientY: number,
  ): NormalizedPoint | null => {
    const canvas = canvasRef.current;
    const stageEl = stageRef.current;
    const targetEl = canvas ?? stageEl;
    if (!targetEl) return null;
    const rect = targetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return clampNormalizedPoint({
      x: (clientX - rect.left) / rect.width,
      y: (clientY - rect.top) / rect.height,
    });
  };

  const beginRetouchSpotHealDrag = (
    startClientX: number,
    startClientY: number,
    layerId: string,
  ) => {
    if (!project) return;
    const startPt = clientToNormalizedCanvasPoint(startClientX, startClientY);
    if (!startPt) return;
    const currentLayerCfg = resolveLayerRetouchHeal(getRetouchHealState(), layerId, project.id);
    const normRadius = radiusPxToNormalized(
      currentLayerCfg.radiusPx,
      project.canvas.width,
      project.canvas.height,
    );
    let latestStroke: SpotHealStroke = {
      id: `retouch_heal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "spot_heal",
      points: [startPt],
      radius: normRadius,
      hardness: currentLayerCfg.hardness,
      opacity: currentLayerCfg.opacity,
      blendStrength: currentLayerCfg.blendStrength,
    };
    setActiveRetouchHealStroke(latestStroke);

    const onMove = (ev: globalThis.MouseEvent) => {
      const pt = clientToNormalizedCanvasPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      const last = latestStroke.points[latestStroke.points.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.004) return;
      latestStroke = {
        ...latestStroke,
        points: [...latestStroke.points, pt],
      };
      setActiveRetouchHealStroke(latestStroke);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setActiveRetouchHealStroke(null);
      retouchHealActions.appendStroke(layerId, latestStroke, project.id);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginRetouchCloneStampDrag = (
    startClientX: number,
    startClientY: number,
    layerId: string,
    baseSource: NormalizedPoint,
  ) => {
    if (!project) return;
    const startPt = clientToNormalizedCanvasPoint(startClientX, startClientY);
    if (!startPt) return;
    const storeSnapshot = getRetouchHealState();
    const currentLayerCfg = resolveLayerRetouchHeal(storeSnapshot, layerId, project.id);
    const effectiveSource =
      currentLayerCfg.aligned && storeSnapshot.alignedCloneDelta
        ? clampNormalizedPoint({
            x: startPt.x + storeSnapshot.alignedCloneDelta.dx,
            y: startPt.y + storeSnapshot.alignedCloneDelta.dy,
          })
        : baseSource;
    const normRadius = radiusPxToNormalized(
      currentLayerCfg.radiusPx,
      project.canvas.width,
      project.canvas.height,
    );
    let latestStroke: CloneStampStroke = {
      id: `retouch_clone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "clone_stamp",
      source: effectiveSource,
      targetStart: startPt,
      points: [startPt],
      radius: normRadius,
      hardness: currentLayerCfg.hardness,
      opacity: currentLayerCfg.opacity,
      aligned: currentLayerCfg.aligned,
    };
    setActiveRetouchHealStroke(latestStroke);
    setActiveRetouchClonePreview(effectiveSource);

    const onMove = (ev: globalThis.MouseEvent) => {
      const pt = clientToNormalizedCanvasPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      setActiveRetouchClonePreview(
        clampNormalizedPoint({
          x: effectiveSource.x + (pt.x - startPt.x),
          y: effectiveSource.y + (pt.y - startPt.y),
        }),
      );
      const last = latestStroke.points[latestStroke.points.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.004) return;
      latestStroke = {
        ...latestStroke,
        points: [...latestStroke.points, pt],
      };
      setActiveRetouchHealStroke(latestStroke);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setActiveRetouchHealStroke(null);
      setActiveRetouchClonePreview(null);
      retouchHealActions.appendStroke(layerId, latestStroke, project.id);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginDodgeBurnDrag = (startClientX: number, startClientY: number, layerId: string) => {
    if (!project) return;
    const startPt = clientToNormalizedCanvasPoint(startClientX, startClientY);
    if (!startPt) return;
    const currentLayerCfg = resolveLayerDodgeBurn(getDodgeBurnState(), layerId, project.id);
    const radiusNorm = dodgeBurnRadiusPxToNormalized(
      currentLayerCfg.radiusPx,
      project.canvas.width,
      project.canvas.height,
    );
    let latestStroke: DodgeBurnStroke = {
      id: `dodge_burn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      mode: currentLayerCfg.mode,
      range: currentLayerCfg.range,
      exposurePct: currentLayerCfg.exposurePct,
      radiusNorm,
      hardness: currentLayerCfg.hardness,
      protectTones: currentLayerCfg.protectTones,
      points: [startPt],
    };
    setActiveDodgeBurnStroke(latestStroke);

    const onMove = (ev: globalThis.MouseEvent) => {
      const pt = clientToNormalizedCanvasPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      const last = latestStroke.points[latestStroke.points.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.004) return;
      latestStroke = {
        ...latestStroke,
        points: [...latestStroke.points, pt],
      };
      setActiveDodgeBurnStroke(latestStroke);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setActiveDodgeBurnStroke(null);
      dodgeBurnActions.appendStroke(layerId, latestStroke, project.id);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginOnionSkinPenDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!project) return;
    const startPt = clientToNormalizedCanvasPoint(e.clientX, e.clientY);
    if (!startPt) return;
    const projOnion = resolveProjectOnionSkin(getOnionSkinState(), project.id);
    const pen = projOnion.pen;

    const resolvePointerPressure = (
      ev: { pointerType?: string; pressure?: number },
      prevPt: PressureStrokePoint | null,
      nextX: number,
      nextY: number,
      nowMs: number,
    ): number => {
      if (ev.pointerType === "pen" && typeof ev.pressure === "number" && ev.pressure > 0) {
        return Math.max(0.05, Math.min(1, ev.pressure));
      }
      if (
        typeof ev.pressure === "number" &&
        ev.pressure > 0 &&
        Math.abs(ev.pressure - 0.5) > 0.01
      ) {
        return Math.max(0.05, Math.min(1, ev.pressure));
      }
      if (prevPt && prevPt.timestamp !== undefined) {
        const dt = Math.max(8, nowMs - prevPt.timestamp);
        const speed = Math.hypot(nextX - prevPt.x, nextY - prevPt.y) / dt;
        // マウス操作時はゆっくり描くと太く、素早く払うと細くなる自然な筆圧補完
        const speedNorm = Math.min(1, speed * 520);
        return Math.max(0.25, Math.min(0.95, 0.85 - speedNorm * 0.48));
      }
      return 0.65;
    };

    const startTime = Date.now();
    const rawPoints: PressureStrokePoint[] = [
      {
        x: startPt.x,
        y: startPt.y,
        pressure: resolvePointerPressure(e, null, startPt.x, startPt.y, startTime),
        timestamp: startTime,
      },
    ];

    const buildPreviewStroke = () =>
      createPressureStroke({
        id: "active_onion_skin_preview",
        tool: pen.tool,
        colorHex: pen.colorHex,
        baseWidthPx: pen.baseWidthPx,
        opacity: pen.opacity,
        stabilization: pen.stabilization,
        pressureSensitivity: pen.pressureSensitivity,
        minWidthRatio: pen.minWidthRatio,
        rawPoints,
      });

    setActiveOnionSkinStroke(buildPreviewStroke());

    const onPointerMove = (ev: globalThis.PointerEvent) => {
      const pt = clientToNormalizedCanvasPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      const last = rawPoints[rawPoints.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0025) return;
      const now = Date.now();
      rawPoints.push({
        x: pt.x,
        y: pt.y,
        pressure: resolvePointerPressure(ev, last ?? null, pt.x, pt.y, now),
        timestamp: now,
      });
      setActiveOnionSkinStroke(buildPreviewStroke());
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      setActiveOnionSkinStroke(null);
      onionSkinActions.appendStrokeToCurrentDrawing(rawPoints, project.id);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isOnionSkinPenInteractive) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-viewport-control]")) return;
    if (activeTool === "hand" || isSpacePanning) return;
    e.preventDefault();
    beginOnionSkinPenDrag(e);
  };

  const beginHealingDrag = (startClientX: number, startClientY: number) => {
    const startPt = clientToDocumentPoint(startClientX, startClientY);
    if (!startPt) return;
    const currentState = getPhotoProState();
    const patch: SpotHealingPatchRecord = {
      id: `heal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      points: [startPt],
      radiusPx: currentState.brushRadiusPx,
      opacity: currentState.brushOpacity,
      hardness: currentState.brushHardness,
      clipSelection: currentState.selection ? { ...currentState.selection } : null,
    };
    let latestPatch = patch;
    setActiveHealingPatch(patch);

    const onMove = (ev: globalThis.MouseEvent) => {
      const pt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      const last = latestPatch.points[latestPatch.points.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 2) return;
      latestPatch = {
        ...latestPatch,
        points: [...latestPatch.points, pt],
      };
      setActiveHealingPatch(latestPatch);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setActiveHealingPatch(null);
      photoProActions.appendHealingPatch(latestPatch);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginCloneStampDrag = (
    startClientX: number,
    startClientY: number,
    source: CloneStampSource,
  ) => {
    const startPt = clientToDocumentPoint(startClientX, startClientY);
    if (!startPt) return;
    const currentState = getPhotoProState();
    const stroke: CloneStampStrokeRecord = {
      id: `clone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      sourceOrigin: { x: source.x, y: source.y },
      destOrigin: { x: startPt.x, y: startPt.y },
      points: [startPt],
      radiusPx: currentState.brushRadiusPx,
      opacity: currentState.brushOpacity,
      hardness: currentState.brushHardness,
      clipSelection: currentState.selection ? { ...currentState.selection } : null,
    };
    let latestStroke = stroke;
    setActiveCloneStroke(stroke);
    setActiveCloneSourcePreview({ x: source.x, y: source.y });

    const onMove = (ev: globalThis.MouseEvent) => {
      const pt = clientToDocumentPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      setActiveCloneSourcePreview({
        x: Math.round(source.x + (pt.x - startPt.x)),
        y: Math.round(source.y + (pt.y - startPt.y)),
      });
      const last = latestStroke.points[latestStroke.points.length - 1];
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 2) return;
      latestStroke = {
        ...latestStroke,
        points: [...latestStroke.points, pt],
      };
      setActiveCloneStroke(latestStroke);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setActiveCloneStroke(null);
      setActiveCloneSourcePreview(null);
      photoProActions.appendCloneStroke(latestStroke);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginRulerGuideDrag = (
    e: MouseEvent,
    axis: RulerGuideAxis,
    existingGuideId: string | null,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const containerEl = containerRef.current;
    if (!containerEl) return;

    const computeGuideSample = (clientX: number, clientY: number) => {
      const containerRect = containerEl.getBoundingClientRect();
      const stageEl = stageRef.current;
      const stageRect = stageEl?.getBoundingClientRect();
      const stageLeft =
        stageRect?.left ?? containerRect.left + (containerSize.width - displayW) / 2 + panOffset.x;
      const stageTop =
        stageRect?.top ?? containerRect.top + (containerSize.height - displayH) / 2 + panOffset.y;
      const stageW = stageRect?.width ?? displayW;
      const stageH = stageRect?.height ?? displayH;

      const overRuler =
        axis === "h"
          ? isPointerOverRulerTrack(clientY, containerRect.top)
          : isPointerOverRulerTrack(clientX, containerRect.left);
      const positionPx =
        axis === "h"
          ? clientCoordToGuideDocPx(clientY, stageTop, stageH, project.canvas.height)
          : clientCoordToGuideDocPx(clientX, stageLeft, stageW, project.canvas.width);
      return { positionPx, overRuler };
    };

    let latest = computeGuideSample(e.clientX, e.clientY);
    setDraggingGuide({
      id: existingGuideId,
      axis,
      positionPx: latest.positionPx,
      overRuler: latest.overRuler,
    });

    const onMove = (ev: globalThis.MouseEvent) => {
      latest = computeGuideSample(ev.clientX, ev.clientY);
      setDraggingGuide({
        id: existingGuideId,
        axis,
        positionPx: latest.positionPx,
        overRuler: latest.overRuler,
      });
      if (existingGuideId) {
        photoProActions.moveGuide(existingGuideId, latest.positionPx);
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setDraggingGuide(null);
      if (existingGuideId) {
        if (latest.overRuler) {
          photoProActions.removeGuide(existingGuideId);
        } else {
          photoProActions.moveGuide(existingGuideId, latest.positionPx);
        }
      } else if (!latest.overRuler) {
        photoProActions.addGuide(axis, latest.positionPx);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const resolveSelectedLayerBaseExtent = () => {
    if (!selectedLayer) {
      return { width: project.canvas.width, height: project.canvas.height };
    }
    const img = selectedLayer.sourcePath ? studio.loadedImages.get(selectedLayer.sourcePath) : null;
    const imgSize =
      img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0
        ? { width: img.naturalWidth, height: img.naturalHeight }
        : null;
    return estimateLayerBaseExtent(
      selectedLayer,
      project.canvas.width,
      project.canvas.height,
      imgSize,
    );
  };

  const beginLayerMoveDrag = (startClientX: number, startClientY: number) => {
    if (!selectedLayer || selectedLayer.locked) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const stageW = Math.max(1, rect.width);
    const stageH = Math.max(1, rect.height);
    const startTransform = resolveEffectiveLayerTransform(selectedLayer, getPhotoProState());
    const baseExtent = resolveSelectedLayerBaseExtent();
    const initialProState = getPhotoProState();
    const siblingBounds: SiblingLayerBounds[] = [];
    for (const sibling of project.layers) {
      if (sibling.id === selectedLayer.id || !sibling.visible) continue;
      const sibImg = sibling.sourcePath ? studio.loadedImages.get(sibling.sourcePath) : null;
      const sibImgSize =
        sibImg?.complete && sibImg.naturalWidth > 0 && sibImg.naturalHeight > 0
          ? { width: sibImg.naturalWidth, height: sibImg.naturalHeight }
          : null;
      const sibExtent = estimateLayerBaseExtent(
        sibling,
        project.canvas.width,
        project.canvas.height,
        sibImgSize,
      );
      const sibTransform = resolveEffectiveLayerTransform(sibling, initialProState);
      const sibBox = computeLayerBoundingBox(
        sibExtent,
        sibTransform,
        project.canvas.width,
        project.canvas.height,
      );
      siblingBounds.push({
        x: sibBox.aabb.left,
        y: sibBox.aabb.top,
        width: sibBox.aabb.right - sibBox.aabb.left,
        height: sibBox.aabb.bottom - sibBox.aabb.top,
      });
    }

    let latestTransform = startTransform;
    let moved = false;
    let cancelled = false;

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      setDraftTransform(null);
      setActiveSmartGuides([]);
      setActiveSnapLines([]);
      setTransformHudText(null);
    };

    const cancelTransformDrag = () => {
      cancelled = true;
      photoProActions.setLayerTransformOverride(selectedLayer.id, startTransform);
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        cancelTransformDrag();
      }
    };

    const onBlur = () => {
      cancelTransformDrag();
    };

    const onMove = (ev: globalThis.MouseEvent) => {
      const dxScreen = ev.clientX - startClientX;
      const dyScreen = ev.clientY - startClientY;
      if (!moved && Math.hypot(dxScreen, dyScreen) < 2) return;
      moved = true;

      let deltaDocX = (dxScreen / stageW) * project.canvas.width;
      let deltaDocY = (dyScreen / stageH) * project.canvas.height;
      if (ev.shiftKey) {
        if (Math.abs(deltaDocX) >= Math.abs(deltaDocY)) {
          deltaDocY = 0;
        } else {
          deltaDocX = 0;
        }
      }

      const guidesState = getPhotoGuidesSnapshot(project.id);
      const shouldSnap = guidesState.snapEnabled && !ev.altKey;
      const rawOffsetX = (startTransform.offsetX ?? 0) + deltaDocX;
      const rawOffsetY = (startTransform.offsetY ?? 0) + deltaDocY;

      let nextTransform: LayerTransformDto = {
        ...startTransform,
        offsetX: Math.round(rawOffsetX),
        offsetY: Math.round(rawOffsetY),
      };

      if (shouldSnap) {
        const candidateBox = computeLayerBoundingBox(
          baseExtent,
          {
            ...startTransform,
            offsetX: rawOffsetX,
            offsetY: rawOffsetY,
          },
          project.canvas.width,
          project.canvas.height,
        );
        const candidateX = candidateBox.aabb.left;
        const candidateY = candidateBox.aabb.top;
        const candidateW = candidateBox.aabb.right - candidateBox.aabb.left;
        const candidateH = candidateBox.aabb.bottom - candidateBox.aabb.top;

        const rulerGuidesAsRatio: PhotoGuide[] = getPhotoProState().guides.map((g) => ({
          id: `ruler_${g.id}`,
          axis: g.axis === "v" ? "vertical" : "horizontal",
          positionRatio:
            g.axis === "v"
              ? g.positionPx / Math.max(1, project.canvas.width)
              : g.positionPx / Math.max(1, project.canvas.height),
        }));
        const activeGuides: PhotoGuide[] = [
          ...(guidesState.visible ? guidesState.guides : []),
          ...rulerGuidesAsRatio,
        ];
        const snapThresholdDocPx = Math.max(
          guidesState.snapThresholdPx,
          Math.round(guidesState.snapThresholdPx / Math.max(0.1, effectiveScale)),
        );

        const snapResult = snapLayerPosition(
          candidateX,
          candidateY,
          candidateW,
          candidateH,
          project.canvas.width,
          project.canvas.height,
          activeGuides,
          siblingBounds,
          snapThresholdDocPx,
          true,
        );
        nextTransform = {
          ...startTransform,
          offsetX: Math.round(rawOffsetX + (snapResult.snappedX - candidateX)),
          offsetY: Math.round(rawOffsetY + (snapResult.snappedY - candidateY)),
        };
        setActiveSnapLines(snapResult.activeSnapLines);
        setActiveSmartGuides([]);
      } else {
        setActiveSnapLines([]);
        setActiveSmartGuides([]);
      }

      latestTransform = nextTransform;
      setDraftTransform(nextTransform);
      setTransformHudText(
        `X:${Math.round(nextTransform.offsetX ?? 0)} Y:${Math.round(nextTransform.offsetY ?? 0)}`,
      );
      photoProActions.setLayerTransformOverride(selectedLayer.id, nextTransform);
    };

    const onUp = () => {
      cleanup();
      if (!cancelled && moved) {
        void executeSetLayerTransform(studio, selectedLayer, latestTransform);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
  };

  const beginTransformResizeDrag = (e: MouseEvent, handle: ResizeHandleId) => {
    if (!selectedLayer || selectedLayer.locked) return;
    e.stopPropagation();
    e.preventDefault();
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const stageW = Math.max(1, rect.width);
    const stageH = Math.max(1, rect.height);
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startTransform = resolveEffectiveLayerTransform(selectedLayer, getPhotoProState());
    const baseExtent = resolveSelectedLayerBaseExtent();
    const snapThresholdDocPx = Math.max(6, Math.round(8 / Math.max(0.1, effectiveScale)));

    let latestTransform = startTransform;
    let moved = false;
    let cancelled = false;

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      setDraftTransform(null);
      setActiveSmartGuides([]);
      setTransformHudText(null);
    };

    const cancelTransformDrag = () => {
      cancelled = true;
      photoProActions.setLayerTransformOverride(selectedLayer.id, startTransform);
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        cancelTransformDrag();
      }
    };

    const onBlur = () => {
      cancelTransformDrag();
    };

    const onMove = (ev: globalThis.MouseEvent) => {
      moved = true;
      const deltaDocX = ((ev.clientX - startClientX) / stageW) * project.canvas.width;
      const deltaDocY = ((ev.clientY - startClientY) / stageH) * project.canvas.height;
      const result = computeLayerResizeTransform(
        baseExtent,
        startTransform,
        handle,
        deltaDocX,
        deltaDocY,
        project.canvas.width,
        project.canvas.height,
        {
          preserveAspect: ev.shiftKey,
          snapEnabled: !ev.altKey,
          thresholdDocPx: snapThresholdDocPx,
        },
      );
      latestTransform = result.transform;
      setDraftTransform(result.transform);
      setActiveSmartGuides(result.guides);
      const sxPct = Math.round((result.transform.scaleX ?? 1) * 100);
      const syPct = Math.round((result.transform.scaleY ?? 1) * 100);
      setTransformHudText(`${sxPct}% × ${syPct}%${ev.shiftKey ? " (比率固定)" : ""}`);
      photoProActions.setLayerTransformOverride(selectedLayer.id, result.transform);
    };

    const onUp = () => {
      cleanup();
      if (!cancelled && moved) {
        void executeSetLayerTransform(studio, selectedLayer, latestTransform);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
  };

  const beginTransformRotateDrag = (e: MouseEvent) => {
    if (!selectedLayer || selectedLayer.locked) return;
    e.stopPropagation();
    e.preventDefault();
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const stageW = Math.max(1, rect.width);
    const stageH = Math.max(1, rect.height);
    const startTransform = resolveEffectiveLayerTransform(selectedLayer, getPhotoProState());
    const centerDoc: Point2D = {
      x: project.canvas.width / 2 + (startTransform.offsetX ?? 0),
      y: project.canvas.height / 2 + (startTransform.offsetY ?? 0),
    };
    const toDocUnclamped = (clientX: number, clientY: number): Point2D => ({
      x: ((clientX - rect.left) / stageW) * project.canvas.width,
      y: ((clientY - rect.top) / stageH) * project.canvas.height,
    });
    const startPointerDoc = toDocUnclamped(e.clientX, e.clientY);

    let latestTransform = startTransform;
    let moved = false;
    let cancelled = false;

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      setDraftTransform(null);
      setActiveSmartGuides([]);
      setTransformHudText(null);
    };

    const cancelTransformDrag = () => {
      cancelled = true;
      photoProActions.setLayerTransformOverride(selectedLayer.id, startTransform);
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        cancelTransformDrag();
      }
    };

    const onBlur = () => {
      cancelTransformDrag();
    };

    const onMove = (ev: globalThis.MouseEvent) => {
      moved = true;
      const currentPointerDoc = toDocUnclamped(ev.clientX, ev.clientY);
      const next = computeLayerRotationTransform(
        centerDoc,
        startPointerDoc,
        currentPointerDoc,
        startTransform,
        { snapTo15Deg: ev.shiftKey },
      );
      latestTransform = next;
      setDraftTransform(next);
      setTransformHudText(`${Math.round(next.rotationDeg ?? 0)}°${ev.shiftKey ? " (15°)" : ""}`);
      photoProActions.setLayerTransformOverride(selectedLayer.id, next);
    };

    const onUp = () => {
      cleanup();
      if (!cancelled && moved) {
        void executeSetLayerTransform(studio, selectedLayer, latestTransform);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
  };

  const beginCropHandleDrag = (e: MouseEvent, handle: CropHandle) => {
    if (!activeCropBox) return;
    e.stopPropagation();
    e.preventDefault();
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const stageW = Math.max(1, rect.width);
    const stageH = Math.max(1, rect.height);
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startBox = { ...activeCropBox };

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
    const cancelCropDrag = () => {
      cleanup();
      setDraftCrop(startBox);
      setActiveDraftCrop(startBox);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        cancelCropDrag();
      }
    };
    const onBlur = () => {
      cancelCropDrag();
    };
    const onMove = (ev: globalThis.MouseEvent) => {
      const deltaDocX = ((ev.clientX - startClientX) / stageW) * project.canvas.width;
      const deltaDocY = ((ev.clientY - startClientY) / stageH) * project.canvas.height;
      const next = resizeCropBoxByHandle(
        startBox,
        handle,
        deltaDocX,
        deltaDocY,
        project.canvas.width,
        project.canvas.height,
      );
      setDraftCrop(next);
      setActiveDraftCrop(next);
    };
    const onUp = () => {
      cleanup();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
  };

  const sampleToneEyedropperAt = (clientX: number, clientY: number): boolean => {
    if (!activeToneEyedropper || !project) return false;
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return false;
    }
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    const px = Math.min(canvas.width - 1, Math.max(0, Math.floor(nx * canvas.width)));
    const py = Math.min(canvas.height - 1, Math.max(0, Math.floor(ny * canvas.height)));
    const rgb = sampleCanvasRegionAverageRgb(canvas, px, py, 1);
    if (!rgb) return false;

    applyToneEyedropperSample({
      mode: activeToneEyedropper,
      rgb,
      projectId: project.id,
      currentLevels: activeLevels,
      currentAdjustment: project.masterAdjustment ?? ZERO_COLOR_ADJUSTMENT,
      setLevels: (next, targetProjectId) => photoProActions.setLevels(next, targetProjectId),
      applyMasterAdjustment: (next) => studio.applyMasterAdjustment(next),
    });
    return true;
  };

  const beginSplitDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (effectiveSplitMode === "off") return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const dragMode = effectiveSplitMode;
    const targetEl = e.currentTarget;
    try {
      targetEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without an active pointer ID
    }

    const updateFromClient = (clientX: number, clientY: number) => {
      const rect = stageEl.getBoundingClientRect();
      const nextPos = computeSplitPositionFromPointer(dragMode, clientX, clientY, rect);
      photoCompareEyedropperActions.setSplitPosition(nextPos);
    };

    updateFromClient(e.clientX, e.clientY);

    const onMove = (ev: PointerEvent) => {
      updateFromClient(ev.clientX, ev.clientY);
    };
    const onUp = () => {
      try {
        if (targetEl.hasPointerCapture(e.pointerId)) {
          targetEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore capture release errors
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleSplitKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (effectiveSplitMode === "off") return;
    const step = e.shiftKey ? 0.01 : 0.05;
    const decKey = effectiveSplitMode === "horizontal" ? "ArrowUp" : "ArrowLeft";
    const incKey = effectiveSplitMode === "horizontal" ? "ArrowDown" : "ArrowRight";
    if (e.key === decKey) {
      e.preventDefault();
      photoCompareEyedropperActions.setSplitPosition(splitPosition - step);
    } else if (e.key === incKey) {
      e.preventDefault();
      photoCompareEyedropperActions.setSplitPosition(splitPosition + step);
    } else if (e.key === "Home") {
      e.preventDefault();
      photoCompareEyedropperActions.setSplitPosition(MIN_SPLIT_POSITION);
    } else if (e.key === "End") {
      e.preventDefault();
      photoCompareEyedropperActions.setSplitPosition(MAX_SPLIT_POSITION);
    }
  };

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    // Middle-button pan works in any tool
    if (e.button === 1) {
      e.preventDefault();
      beginPanDrag(e.clientX, e.clientY);
      return;
    }

    if (e.button !== 0) return;

    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-viewport-control]")) return;

    if (activeTool === "hand" || isSpacePanning) {
      e.preventDefault();
      beginPanDrag(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "zoom") {
      const nextZoom = stepViewportZoom(effectiveZoom, e.altKey ? "out" : "in");
      applyViewportZoom(nextZoom);
      return;
    }

    if (!hasRenderableStage) return;

    if (isRetouchPaintInteractive && retouchTargetLayerId) {
      e.preventDefault();
      if (activeLayerRetouchHeal.activeMode === "clone_stamp") {
        if (retouchHealState.pickingCloneSource || e.altKey) {
          const normPt = clientToNormalizedCanvasPoint(e.clientX, e.clientY);
          if (normPt) {
            retouchHealActions.setCloneSource(retouchTargetLayerId, normPt, projectId);
            showTemporaryCloneHint(
              `コピー基準点を設定: 横 ${Math.round(normPt.x * 100)}% / 縦 ${Math.round(normPt.y * 100)}%`,
            );
          }
          return;
        }
        if (!activeLayerRetouchHeal.cloneSource) {
          showTemporaryCloneHint("Alt+クリックまたは「基準点を指定」でコピー元を選択してください");
          return;
        }
        beginRetouchCloneStampDrag(
          e.clientX,
          e.clientY,
          retouchTargetLayerId,
          activeLayerRetouchHeal.cloneSource,
        );
        return;
      }
      beginRetouchSpotHealDrag(e.clientX, e.clientY, retouchTargetLayerId);
      return;
    }

    if (isDodgeBurnPaintInteractive && retouchTargetLayerId) {
      e.preventDefault();
      beginDodgeBurnDrag(e.clientX, e.clientY, retouchTargetLayerId);
      return;
    }

    if (isOnionSkinPenInteractive) {
      e.preventDefault();
      return;
    }

    if (isSemanticBucketInteractive && retouchTargetLayerId && project) {
      e.preventDefault();
      const normPt = clientToNormalizedCanvasPoint(e.clientX, e.clientY);
      const canvas = canvasRef.current;
      if (
        normPt &&
        canvas &&
        canvas.width > 0 &&
        canvas.height > 0 &&
        typeof document !== "undefined"
      ) {
        const probeCanvas = document.createElement("canvas");
        probeCanvas.width = canvas.width;
        probeCanvas.height = canvas.height;
        const isTauri = studio.clientMode === "tauri";
        renderPhotoProToCanvas(probeCanvas, project, studio.loadedImages, {
          bypassAdjustment: false,
          toneCurve: proState.toneCurve,
          levels: activeLevels,
          hslMixer: activeHslMixer,
          smartFilters: activeSmartFilters,
          magicWand: activeMagicWand,
          layerStyles: proState.layerStyles,
          layerLiquify: activeLayerLiquify,
          layerPerspectiveWarp: activeLayerPerspectiveWarp,
          layerPenCutout: activeLayerPenCutout,
          layerGroundReflection: activeLayerGroundReflection,
          layerBlendIf: activeLayerBlendIf,
          layerGradientPattern: activeLayerGradientPattern,
          layerTextWarpTelop: activeLayerTextWarpTelop,
          layerRetouchHeal: activeLayerRetouchHealMap,
          layerDodgeBurn: activeLayerDodgeBurnMap,
          layerDetailDehaze: activeLayerDetailDehazeMap,
          semanticPaint: null,
          onionSkin: null,
          includeOnionSkinOverlay: false,
          colorMatchWipe: activeColorMatchWipe,
          lensPerspective: activeLensPerspective,
          cropStraighten: activeCropStraighten,
          canvasExtensionFill: activeCanvasExtensionFill,
          activeLayerId: retouchTargetLayerId,
          strokes: proState.strokes,
          healingPatches: proState.healingPatches,
          cloneStrokes: proState.cloneStrokes,
          isTauriMode: isTauri,
          tauriPreviewImage: isTauri ? tauriPreviewImage : null,
        });
        const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
        if (probeCtx) {
          try {
            const imgData = probeCtx.getImageData(0, 0, probeCanvas.width, probeCanvas.height);
            const seedX = Math.max(
              0,
              Math.min(probeCanvas.width - 1, Math.floor(normPt.x * probeCanvas.width)),
            );
            const seedY = Math.max(
              0,
              Math.min(probeCanvas.height - 1, Math.floor(normPt.y * probeCanvas.height)),
            );
            semanticPaintActions.applyGapClosingFloodFill(
              {
                layerId: retouchTargetLayerId,
                sourceRgba: imgData.data,
                width: probeCanvas.width,
                height: probeCanvas.height,
                seedX,
                seedY,
              },
              projectId,
            );
          } catch {
            // Tainted canvas fallback ignored safely
          }
        }
      }
      return;
    }

    if (activeToneEyedropper) {
      e.preventDefault();
      sampleToneEyedropperAt(e.clientX, e.clientY);
      return;
    }

    if (isPenCutoutEditInteractive && retouchTargetLayerId) {
      const stageEl = stageRef.current;
      if (stageEl) {
        const rect = stageEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          e.preventDefault();
          const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
          const latest = resolveLayerPenCutout(getPhotoProState(), retouchTargetLayerId, projectId);
          if (!latest.closed) {
            if (latest.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS) {
              const first = latest.points[0];
              const dxPx = (nx - first.x) * rect.width;
              const dyPx = (ny - first.y) * rect.height;
              if (Math.hypot(dxPx, dyPx) <= 14) {
                photoProActions.closeLayerPenCutout(retouchTargetLayerId, projectId);
                return;
              }
            }
            photoProActions.addLayerPenCutoutPoint(
              retouchTargetLayerId,
              { x: nx, y: ny },
              projectId,
            );
          } else {
            photoProActions.insertLayerPenCutoutPoint(
              retouchTargetLayerId,
              { x: nx, y: ny },
              projectId,
            );
          }
          return;
        }
      }
    }

    if (
      isRetouchPaintInteractive ||
      isDodgeBurnPaintInteractive ||
      isSemanticBucketInteractive ||
      isOnionSkinPenInteractive ||
      isPerspectiveWarpEditInteractive ||
      isPenCutoutEditInteractive
    ) {
      return;
    }
    if (proState.magicWandSeedPickActive || activeTool === "magic_wand") {
      e.preventDefault();
      pickMagicWandSeedAt(e.clientX, e.clientY, e.shiftKey);
      return;
    }

    if (activeTool === "eyedropper") {
      e.preventDefault();
      beginEyedropperDrag(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "marquee") {
      e.preventDefault();
      beginMarqueeDrag(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "pen") {
      e.preventDefault();
      beginPenAnchorInteraction(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "lasso") {
      e.preventDefault();
      beginFreehandLassoDrag(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "polygonal_lasso") {
      e.preventDefault();
      handlePolygonalLassoClick(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "brush" || activeTool === "mask") {
      e.preventDefault();
      beginBrushOrMaskDrag(e.clientX, e.clientY, activeTool);
      return;
    }

    if (activeTool === "healing") {
      e.preventDefault();
      beginHealingDrag(e.clientX, e.clientY);
      return;
    }

    if (activeTool === "clone") {
      e.preventDefault();
      if (e.altKey) {
        const docPt = clientToDocumentPoint(e.clientX, e.clientY);
        if (docPt) {
          photoProActions.setCloneSource(docPt);
          showTemporaryCloneHint(`コピー元を設定: X:${docPt.x} Y:${docPt.y}`);
        }
        return;
      }
      const source = getPhotoProState().cloneSource;
      if (!source) {
        showTemporaryCloneHint("Alt+クリックで参照元を設定してください");
        return;
      }
      beginCloneStampDrag(e.clientX, e.clientY, source);
      return;
    }

    if (activeTool === "text") {
      const docPt = clientToDocumentPoint(e.clientX, e.clientY);
      if (docPt) {
        const offsetX = Math.round(docPt.x - project.canvas.width / 2);
        const offsetY = Math.round(docPt.y - project.canvas.height / 2);
        void executeAddTextLayer(
          studio,
          proState.textDraft.text || "新規タイトル",
          proState.textDraft,
          { offsetX, offsetY },
        );
      }
      return;
    }

    if (activeTool === "shape") {
      const docPt = clientToDocumentPoint(e.clientX, e.clientY);
      if (docPt) {
        const offsetX = Math.round(docPt.x - project.canvas.width / 2);
        const offsetY = Math.round(docPt.y - project.canvas.height / 2);
        void executeAddShapeLayer(studio, "シェイプレイヤー", proState.shapeDraft, {
          offsetX,
          offsetY,
        });
      }
      return;
    }

    if (
      (activeTool === "select" || activeTool === "move") &&
      selectedLayer &&
      selectedLayer.visible &&
      !selectedLayer.locked &&
      !isSplitCompareActive
    ) {
      const stageEl = stageRef.current;
      if (stageEl && target && stageEl.contains(target)) {
        e.preventDefault();
        beginLayerMoveDrag(e.clientX, e.clientY);
      }
    }
  };

  const handleDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (activeTool === "polygonal_lasso") {
      const currentDraft = getPhotoProState().draftLasso;
      if (currentDraft && currentDraft.mode === "polygonal" && currentDraft.points.length >= 3) {
        e.preventDefault();
        photoProActions.commitPolygonalLasso();
      }
      return;
    }
    if (isPenCutoutEditInteractive && retouchTargetLayerId) {
      const latest = resolveLayerPenCutout(getPhotoProState(), retouchTargetLayerId, projectId);
      if (!latest.closed && latest.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS) {
        e.preventDefault();
        photoProActions.closeLayerPenCutout(retouchTargetLayerId, projectId);
      }
      return;
    }
    if (
      isRetouchPaintInteractive ||
      isDodgeBurnPaintInteractive ||
      isSemanticBucketInteractive ||
      isPerspectiveWarpEditInteractive
    ) {
      return;
    }
    if (proState.magicWandSeedPickActive || activeTool === "magic_wand") {
      return;
    }
    if (
      activeTool === "crop" ||
      activeTool === "brush" ||
      activeTool === "mask" ||
      activeTool === "healing" ||
      activeTool === "clone" ||
      activeTool === "marquee" ||
      activeTool === "pen" ||
      activeTool === "lasso" ||
      activeTool === "eyedropper"
    ) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, select, input, [data-viewport-control]")) return;
    resetToFit();
  };

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (isPanning || !hasLayers) return;

    if (
      isRetouchPaintInteractive ||
      isDodgeBurnPaintInteractive ||
      activeTool === "brush" ||
      activeTool === "mask" ||
      activeTool === "healing" ||
      activeTool === "clone"
    ) {
      const stageEl = stageRef.current;
      if (stageEl) {
        const stageRect = stageEl.getBoundingClientRect();
        if (
          e.clientX >= stageRect.left &&
          e.clientX <= stageRect.right &&
          e.clientY >= stageRect.top &&
          e.clientY <= stageRect.bottom
        ) {
          setBrushCursorPos({
            x: e.clientX - stageRect.left,
            y: e.clientY - stageRect.top,
          });
        } else {
          setBrushCursorPos(null);
        }
      }
    }

    if (isPenCutoutEditInteractive) {
      const stageEl = stageRef.current;
      if (stageEl) {
        const stageRect = stageEl.getBoundingClientRect();
        if (
          stageRect.width > 0 &&
          stageRect.height > 0 &&
          e.clientX >= stageRect.left &&
          e.clientX <= stageRect.right &&
          e.clientY >= stageRect.top &&
          e.clientY <= stageRect.bottom
        ) {
          setPenCutoutHoverNorm({
            x: Math.max(0, Math.min(1, (e.clientX - stageRect.left) / stageRect.width)),
            y: Math.max(0, Math.min(1, (e.clientY - stageRect.top) / stageRect.height)),
          });
        } else {
          setPenCutoutHoverNorm(null);
        }
      }
    }

    if (activeTool === "pen" || activeTool === "polygonal_lasso") {
      setPathCursorDoc(clientToDocumentPoint(e.clientX, e.clientY));
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      const docX = Math.round(nx * project.canvas.width);
      const docY = Math.round(ny * project.canvas.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const px = Math.min(canvas.width - 1, Math.max(0, Math.floor(nx * canvas.width)));
        const py = Math.min(canvas.height - 1, Math.max(0, Math.floor(ny * canvas.height)));
        try {
          const data = ctx.getImageData(px, py, 1, 1).data;
          studio.setCursorInfo({
            x: docX,
            y: docY,
            rgba: [data[0], data[1], data[2], data[3]],
          });
        } catch {
          // Ignore security errors if a platform webview taints the canvas.
        }
      }
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOverFile(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOverFile(false);
    }
  };

  const handleDropFiles = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOverFile(false);

    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length === 0) return;

    const { images, psds } = classifyDroppedFiles(droppedFiles);
    if (images.length > 0) {
      if (onDropImageFiles) {
        void onDropImageFiles(images);
      } else {
        for (const imgFile of images) {
          void studio.addImageFromFile(imgFile);
        }
      }
    }
    for (const psdFile of psds) {
      if (onImportPsdFile) {
        void onImportPsdFile(psdFile);
      } else {
        void studio.importPsdFromFile(psdFile);
      }
    }
  };

  const handleAddImageClick = () => {
    if (studio.clientMode === "tauri") {
      void studio.addImageViaDialog();
    } else {
      imageInputRef.current?.click();
    }
  };

  const handleImportPsdClick = () => {
    if (studio.clientMode === "tauri") {
      void studio.importPsdViaDialog();
    } else {
      psdInputRef.current?.click();
    }
  };

  const handleNewProjectClick = () => {
    if (onRequestNewProject) {
      onRequestNewProject();
    } else {
      void studio.createNewProject(PROJECT_ASPECT_PRESETS[0]);
    }
  };

  const handleImageFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) {
      if (onDropImageFiles) {
        void onDropImageFiles(files);
      } else {
        for (const file of files) {
          void studio.addImageFromFile(file);
        }
      }
    }
    e.target.value = "";
  };

  const handlePsdFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (onImportPsdFile) {
        void onImportPsdFile(file);
      } else {
        void studio.importPsdFromFile(file);
      }
    }
    e.target.value = "";
  };

  const isBrushLikeTool =
    isRetouchPaintInteractive ||
    isDodgeBurnPaintInteractive ||
    activeTool === "brush" ||
    activeTool === "mask" ||
    activeTool === "healing" ||
    activeTool === "clone";

  const isMagicWandPicking =
    hasLayers && (proState.magicWandSeedPickActive || activeTool === "magic_wand");

  const cursorStyle = isPanning
    ? "cursor-grabbing"
    : activeTool === "hand" || isSpacePanning
      ? "cursor-grab"
      : activeToneEyedropper ||
          isMagicWandPicking ||
          isPenCutoutEditInteractive ||
          isSemanticBucketInteractive
        ? "cursor-crosshair"
        : activeTool === "zoom"
          ? "cursor-zoom-in"
          : isBrushLikeTool && brushCursorPos
            ? "cursor-none"
            : activeTool === "crop" ||
                activeTool === "marquee" ||
                activeTool === "pen" ||
                activeTool === "lasso" ||
                activeTool === "polygonal_lasso" ||
                activeTool === "eyedropper" ||
                isBrushLikeTool ||
                activeTool === "shape"
              ? "cursor-crosshair"
              : activeTool === "text"
                ? "cursor-text"
                : "cursor-default";

  const hasExactZoomPreset = VIEWPORT_ZOOM_PRESETS.some(
    (preset) => Math.abs(preset - effectiveZoom) < 0.005,
  );

  const stageLeftInContainer = (containerSize.width - displayW) / 2 + panOffset.x;
  const stageTopInContainer = (containerSize.height - displayH) / 2 + panOffset.y;
  const pxPerDocX = displayW / Math.max(1, project.canvas.width);
  const pxPerDocY = displayH / Math.max(1, project.canvas.height);
  const horizontalRulerLengthPx = Math.max(1, containerSize.width - RULER_THICKNESS_PX);
  const verticalRulerLengthPx = Math.max(1, containerSize.height - RULER_THICKNESS_PX);
  const horizontalRulerOriginPx = computeRulerOriginPx(
    containerSize.width,
    displayW,
    panOffset.x,
    RULER_THICKNESS_PX,
  );
  const verticalRulerOriginPx = computeRulerOriginPx(
    containerSize.height,
    displayH,
    panOffset.y,
    RULER_THICKNESS_PX,
  );
  const horizontalRulerTicks = computeRulerTicks({
    rulerLengthPx: horizontalRulerLengthPx,
    originInRulerPx: horizontalRulerOriginPx,
    scalePxPerDoc: pxPerDocX,
  });
  const verticalRulerTicks = computeRulerTicks({
    rulerLengthPx: verticalRulerLengthPx,
    originInRulerPx: verticalRulerOriginPx,
    scalePxPerDoc: pxPerDocY,
  });
  const displayedCloneSource = activeCloneSourcePreview ?? proState.cloneSource;

  const selection = proState.selection;
  const pathSelectionMask = proState.pathSelectionMask;
  const activePenPath = proState.draftPenPath ?? proState.committedPenPath;
  const activeDraftLasso = proState.draftLasso;
  const activeCommittedLasso = proState.committedLasso;
  const isVectorOrLassoTool =
    activeTool === "pen" || activeTool === "lasso" || activeTool === "polygonal_lasso";
  const pathStrokeWidth = Math.max(1.5, project.canvas.width / 540);
  const anchorRadiusDoc = Math.max(3.5, project.canvas.width / 260);

  const committedPathBarInfo = (() => {
    if (proState.committedPenPath?.closed) {
      const pts = flattenVectorPenPath(proState.committedPenPath, 0.5);
      const bounds = computePointsBoundingBox(pts, project.canvas.width, project.canvas.height);
      if (!bounds) return null;
      return {
        sourceLabel: `ベクターパス (${proState.committedPenPath.anchors.length}点)`,
        position: computeFloatingPathBarPosition(
          bounds,
          project.canvas.width,
          project.canvas.height,
        ),
      };
    }
    if (proState.committedLasso?.closed) {
      const bounds = computePointsBoundingBox(
        proState.committedLasso.points,
        project.canvas.width,
        project.canvas.height,
      );
      if (!bounds) return null;
      const modeLabel =
        proState.committedLasso.mode === "freehand" ? "自由なげなわ" : "多角形なげなわ";
      return {
        sourceLabel: `${modeLabel} (${proState.committedLasso.points.length}点)`,
        position: computeFloatingPathBarPosition(
          bounds,
          project.canvas.width,
          project.canvas.height,
        ),
      };
    }
    return null;
  })();

  const penRubberBandD = (() => {
    if (
      activeTool !== "pen" ||
      !proState.draftPenPath ||
      proState.draftPenPath.anchors.length === 0 ||
      !pathCursorDoc
    ) {
      return null;
    }
    const last = proState.draftPenPath.anchors[proState.draftPenPath.anchors.length - 1];
    if (last.outHandle) {
      return `M ${last.x} ${last.y} C ${last.outHandle.x} ${last.outHandle.y} ${pathCursorDoc.x} ${pathCursorDoc.y} ${pathCursorDoc.x} ${pathCursorDoc.y}`;
    }
    return `M ${last.x} ${last.y} L ${pathCursorDoc.x} ${pathCursorDoc.y}`;
  })();

  const penOriginHoverClose = Boolean(
    activeTool === "pen" &&
      proState.draftPenPath &&
      pathCursorDoc &&
      (proState.draftPenPath.anchors.length >= 3 ||
        (proState.draftPenPath.anchors.length === 2 &&
          proState.draftPenPath.anchors.some(
            (anchor) => anchor.inHandle !== null || anchor.outHandle !== null,
          ))) &&
      isPointNearPathOrigin(pathCursorDoc, proState.draftPenPath.anchors[0], effectiveScale),
  );

  const lassoOriginHoverClose = Boolean(
    activeTool === "polygonal_lasso" &&
      proState.draftLasso?.mode === "polygonal" &&
      proState.draftLasso.points.length >= 3 &&
      pathCursorDoc &&
      isPointNearPathOrigin(pathCursorDoc, proState.draftLasso.points[0], effectiveScale),
  );

  const effectiveBrushRadiusPx = isDodgeBurnPaintInteractive
    ? activeLayerDodgeBurn.radiusPx
    : isRetouchPaintInteractive
      ? activeLayerRetouchHeal.radiusPx
      : proState.brushRadiusPx;
  const brushCursorDiameterPx = computeBrushCursorDiameterPx(
    effectiveBrushRadiusPx,
    displayW,
    project.canvas.width,
  );
  const displayedRetouchCloneSource =
    activeRetouchClonePreview ?? activeLayerRetouchHeal.cloneSource;
  const showTransformOverlay = shouldShowPhotoLayerTransformOverlay({
    hasLayers,
    hasVisibleSelectedLayer: Boolean(selectedLayer?.visible),
    activeTool,
    isSpacePanning,
    compareBefore:
      isSplitCompareActive ||
      Boolean(activeToneEyedropper) ||
      isRetouchPaintInteractive ||
      isDodgeBurnPaintInteractive ||
      isOnionSkinPenInteractive,
    magicWandSeedPickActive: proState.magicWandSeedPickActive,
  });
  const effectiveSelectedTransform = selectedLayer
    ? (draftTransform ?? resolveEffectiveLayerTransform(selectedLayer, proState))
    : null;
  const selectedLayerBox =
    showTransformOverlay && selectedLayer && effectiveSelectedTransform
      ? computeLayerBoundingBox(
          resolveSelectedLayerBaseExtent(),
          effectiveSelectedTransform,
          project.canvas.width,
          project.canvas.height,
        )
      : null;

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label="Photo 編集ビューポート"
      onPointerDown={handleViewportPointerDown}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        setBrushCursorPos(null);
        setPathCursorDoc(null);
      }}
      onDoubleClick={handleDoubleClick}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDropFiles}
      className={`relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-[var(--bg-canvas)] ${cursorStyle}`}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
        multiple
        className="hidden"
        onChange={handleImageFilePicked}
      />
      <input
        ref={psdInputRef}
        type="file"
        accept=".psd"
        className="hidden"
        onChange={handlePsdFilePicked}
      />

      {/* Top & Left 18px Zoom/Pan-Synced Pixel Rulers (drag out to create guides) */}
      {studio.showRulers && (
        <>
          <button
            type="button"
            data-testid="photo-ruler-horizontal"
            data-viewport-control="true"
            data-ruler-scale={pxPerDocX.toFixed(4)}
            data-ruler-origin={horizontalRulerOriginPx.toFixed(1)}
            aria-label="水平ルーラー（下へドラッグして水平ガイド線を追加）"
            title="下へドラッグして水平ガイド線を追加"
            onMouseDown={(e) => beginRulerGuideDrag(e, "h", null)}
            className="absolute left-[18px] right-0 top-0 z-20 block h-[18px] cursor-ns-resize select-none overflow-hidden border-0 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0 text-left"
          >
            <svg
              aria-hidden="true"
              width={horizontalRulerLengthPx}
              height={RULER_THICKNESS_PX}
              className="block h-full w-full"
            >
              {horizontalRulerTicks.map((tick) => {
                const x = Number(tick.screenPx.toFixed(1));
                const tickTop = tick.major ? 2 : 11;
                return (
                  <g key={`h-tick-${tick.docPx}`}>
                    <line
                      x1={x}
                      y1={tickTop}
                      x2={x}
                      y2={RULER_THICKNESS_PX}
                      stroke="currentColor"
                      strokeOpacity={tick.major ? 0.55 : 0.3}
                      strokeWidth={1}
                    />
                    {tick.major && tick.label !== undefined && (
                      <text
                        x={x + 2.5}
                        y={9.5}
                        fill="currentColor"
                        fontSize={8.5}
                        className="fill-[var(--text-muted)] tabular-nums"
                      >
                        {tick.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </button>
          <button
            type="button"
            data-testid="photo-ruler-vertical"
            data-viewport-control="true"
            data-ruler-scale={pxPerDocY.toFixed(4)}
            data-ruler-origin={verticalRulerOriginPx.toFixed(1)}
            aria-label="垂直ルーラー（右へドラッグして垂直ガイド線を追加）"
            title="右へドラッグして垂直ガイド線を追加"
            onMouseDown={(e) => beginRulerGuideDrag(e, "v", null)}
            className="absolute bottom-0 left-0 top-[18px] z-20 block w-[18px] cursor-ew-resize select-none overflow-hidden border-0 border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0 text-left"
          >
            <svg
              aria-hidden="true"
              width={RULER_THICKNESS_PX}
              height={verticalRulerLengthPx}
              className="block h-full w-full"
            >
              {verticalRulerTicks.map((tick) => {
                const y = Number(tick.screenPx.toFixed(1));
                const tickLeft = tick.major ? 2 : 11;
                return (
                  <g key={`v-tick-${tick.docPx}`}>
                    <line
                      x1={tickLeft}
                      y1={y}
                      x2={RULER_THICKNESS_PX}
                      y2={y}
                      stroke="currentColor"
                      strokeOpacity={tick.major ? 0.55 : 0.3}
                      strokeWidth={1}
                    />
                    {tick.major && tick.label !== undefined && (
                      <text
                        x={9}
                        y={y + 3}
                        fill="currentColor"
                        fontSize={8}
                        transform={`rotate(-90 9 ${y + 3})`}
                        className="fill-[var(--text-muted)] tabular-nums"
                      >
                        {tick.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </button>
          <div
            data-viewport-control="true"
            title="定規単位: px（定規からドラッグしてガイド線を追加・定規へ戻して削除）"
            className="absolute left-0 top-0 z-30 flex h-[18px] w-[18px] items-center justify-center border-b border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[8px] font-medium text-[var(--text-muted)] select-none"
          >
            px
          </div>
        </>
      )}

      {/* Draggable User Guide Lines (Horizontal & Vertical, synced to Zoom/Pan) */}
      {(proState.guides.length > 0 || draggingGuide) && (
        <div
          data-testid="photo-guides-overlay"
          className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
        >
          {proState.guides.map((guide) => {
            const isHorizontal = guide.axis === "h";
            const screenPos = isHorizontal
              ? stageTopInContainer + guide.positionPx * pxPerDocY
              : stageLeftInContainer + guide.positionPx * pxPerDocX;
            const isBeingDragged = draggingGuide?.id === guide.id;
            const overRuler = isBeingDragged && Boolean(draggingGuide?.overRuler);
            return (
              <button
                key={guide.id}
                type="button"
                data-testid="photo-guide-line"
                data-guide-id={guide.id}
                data-guide-axis={guide.axis}
                data-guide-position={guide.positionPx}
                data-viewport-control="true"
                aria-label={
                  isHorizontal
                    ? `水平ガイド ${guide.positionPx}px`
                    : `垂直ガイド ${guide.positionPx}px`
                }
                title={
                  isHorizontal
                    ? `水平ガイド ${guide.positionPx}px（ドラッグで移動・上ルーラーへ戻すかダブルクリックで削除）`
                    : `垂直ガイド ${guide.positionPx}px（ドラッグで移動・左ルーラーへ戻すかダブルクリックで削除）`
                }
                onMouseDown={(e) => beginRulerGuideDrag(e, guide.axis, guide.id)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  photoProActions.removeGuide(guide.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Delete" || e.key === "Backspace") {
                    e.preventDefault();
                    photoProActions.removeGuide(guide.id);
                  } else if (isHorizontal && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                    e.preventDefault();
                    const step = e.shiftKey ? 10 : 1;
                    photoProActions.moveGuide(
                      guide.id,
                      guide.positionPx + (e.key === "ArrowDown" ? step : -step),
                    );
                  } else if (!isHorizontal && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                    e.preventDefault();
                    const step = e.shiftKey ? 10 : 1;
                    photoProActions.moveGuide(
                      guide.id,
                      guide.positionPx + (e.key === "ArrowRight" ? step : -step),
                    );
                  }
                }}
                className={
                  isHorizontal
                    ? "pointer-events-auto absolute left-[18px] right-0 h-[9px] -translate-y-1/2 cursor-ns-resize border-0 bg-transparent p-0"
                    : "pointer-events-auto absolute bottom-0 top-[18px] w-[9px] -translate-x-1/2 cursor-ew-resize border-0 bg-transparent p-0"
                }
                style={isHorizontal ? { top: `${screenPos}px` } : { left: `${screenPos}px` }}
              >
                <span
                  className={
                    isHorizontal
                      ? `pointer-events-none absolute left-0 right-0 top-1/2 h-[1px] -translate-y-1/2 ${
                          overRuler
                            ? "bg-[#f87171] shadow-[0_0_4px_rgba(248,113,113,0.85)]"
                            : "bg-[#22d3ee] shadow-[0_0_4px_rgba(34,211,238,0.75)]"
                        }`
                      : `pointer-events-none absolute bottom-0 left-1/2 top-0 w-[1px] -translate-x-1/2 ${
                          overRuler
                            ? "bg-[#f87171] shadow-[0_0_4px_rgba(248,113,113,0.85)]"
                            : "bg-[#22d3ee] shadow-[0_0_4px_rgba(34,211,238,0.75)]"
                        }`
                  }
                />
                {isBeingDragged && (
                  <span
                    className={`pointer-events-none absolute whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums shadow ${
                      overRuler ? "bg-[#b91c1c] text-white" : "bg-[#06b6d4] text-[#0b1120]"
                    } ${isHorizontal ? "left-2 -top-5" : "left-2 top-2"}`}
                  >
                    {overRuler
                      ? "ルーラーへ戻して削除"
                      : `${isHorizontal ? "Y" : "X"}: ${guide.positionPx}px`}
                  </span>
                )}
              </button>
            );
          })}

          {draggingGuide && draggingGuide.id === null && (
            <div
              data-testid="photo-guide-draft"
              className={
                draggingGuide.axis === "h"
                  ? "pointer-events-none absolute left-[18px] right-0 h-[1px] bg-[#22d3ee] shadow-[0_0_5px_rgba(34,211,238,0.9)]"
                  : "pointer-events-none absolute bottom-0 top-[18px] w-[1px] bg-[#22d3ee] shadow-[0_0_5px_rgba(34,211,238,0.9)]"
              }
              style={
                draggingGuide.axis === "h"
                  ? {
                      top: `${stageTopInContainer + draggingGuide.positionPx * pxPerDocY}px`,
                      opacity: draggingGuide.overRuler ? 0.35 : 0.95,
                    }
                  : {
                      left: `${stageLeftInContainer + draggingGuide.positionPx * pxPerDocX}px`,
                      opacity: draggingGuide.overRuler ? 0.35 : 0.95,
                    }
              }
            >
              <span
                className={`absolute whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums shadow ${
                  draggingGuide.overRuler
                    ? "bg-[#b91c1c] text-white"
                    : "bg-[#06b6d4] text-[#0b1120]"
                } ${draggingGuide.axis === "h" ? "left-2 -top-5" : "left-2 top-2"}`}
              >
                {draggingGuide.overRuler
                  ? "キャンセル"
                  : `${draggingGuide.axis === "h" ? "Y" : "X"}: ${draggingGuide.positionPx}px`}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Empty Canvas Guidance (0 Layers: no synthetic sample imagery) */}
      {!hasRenderableStage ? (
        <div
          data-viewport-control="true"
          className="z-10 flex w-full max-w-[380px] flex-col items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-6 py-7 text-center"
        >
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
            <Layers className="h-5 w-5" strokeWidth={1.5} />
          </div>
          <h2 className="m-0 text-[13px] font-semibold text-[var(--text-primary)]">
            レイヤーがありません
          </h2>
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            ローカル画像や PSD
            ファイルをここへドラッグ＆ドロップするか、以下の操作から編集を開始してください。
          </p>
          <div className="mt-1 text-[10px] text-[var(--text-muted)] tabular-nums">
            {project.canvas.width} × {project.canvas.height} px · {project.name}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleAddImageClick}
              className="flex h-[28px] items-center gap-1.5 rounded-[3px] bg-[var(--accent-focus)] px-3 text-[11px] font-medium text-[var(--accent-on-solid)] hover:opacity-90"
            >
              <ImagePlus className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>画像を追加</span>
            </button>
            <button
              type="button"
              onClick={handleImportPsdClick}
              className="flex h-[28px] items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <FolderInput className="h-3.5 w-3.5 text-[var(--accent-focus)]" strokeWidth={1.7} />
              <span>PSD 読込</span>
            </button>
            <button
              type="button"
              onClick={handleNewProjectClick}
              className="flex h-[28px] items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FilePlus2 className="h-3.5 w-3.5" strokeWidth={1.7} />
              <span>新規作成</span>
            </button>
          </div>
        </div>
      ) : (
        /* Document Stage with Checkerboard Transparency */
        <div
          ref={stageRef}
          data-testid="photo-canvas-stage"
          data-frame-size={`${project.canvas.width}x${project.canvas.height}`}
          data-brush-cursor-diameter={isBrushLikeTool ? brushCursorDiameterPx : undefined}
          data-magic-wand-seed-pick={isMagicWandPicking ? "true" : "false"}
          data-magic-wand-enabled={activeMagicWand.enabled ? "true" : "false"}
          className="checkerboard-bg relative border border-[var(--border-default)] shadow-md"
          style={{
            width: `${displayW}px`,
            height: `${displayH}px`,
            transform: `translate(${panOffset.x}px, ${panOffset.y}px)`,
          }}
        >
          {studio.clientMode === "tauri" ? (
            <>
              <img
                key={effectivePreviewUri ?? project.previewUri}
                src={effectivePreviewUri ?? project.previewUri}
                crossOrigin="anonymous"
                alt={project.name}
                className={`pointer-events-none absolute inset-0 h-full w-full object-contain ${
                  activeMagicWand.enabled &&
                  tauriPreviewImage?.complete &&
                  tauriPreviewImage.naturalWidth > 0
                    ? "opacity-0"
                    : ""
                }`}
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
              <canvas
                ref={canvasRef}
                className="relative z-10 block h-full w-full object-contain"
                aria-label="Photo プレビューキャンバス"
              />
            </>
          ) : (
            <canvas
              ref={canvasRef}
              className="block h-full w-full object-contain"
              aria-label="Photo プレビューキャンバス"
            />
          )}

          {/* In-Place Preview Error Diagnostic Overlay Card */}
          {activePreviewDiagnostic && (
            <div
              role="alert"
              aria-live="assertive"
              data-testid="photo-preview-error-diagnostic"
              data-diagnostic-category={activePreviewDiagnostic.category}
              data-viewport-control="true"
              className="absolute inset-0 z-30 flex items-center justify-center bg-[#141518]/92 p-4 backdrop-blur-[2px]"
            >
              <div className="w-full max-w-[460px] rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] p-4 text-left text-[12px] text-[var(--text-primary)] shadow-2xl">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className="mt-0.5 h-5 w-5 shrink-0 text-[var(--btn-danger-fg)]"
                    strokeWidth={1.8}
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)]">
                        {photoErrorCategoryLabel(activePreviewDiagnostic.category)}
                      </span>
                      <h3 className="m-0 text-[13px] font-semibold leading-snug text-[var(--text-primary)]">
                        {activePreviewDiagnostic.title}
                      </h3>
                    </div>

                    <div className="space-y-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-2 text-[11px] leading-relaxed">
                      <div className="font-semibold text-[var(--btn-danger-fg)]">原因</div>
                      <p className="m-0 whitespace-pre-wrap break-words text-[var(--text-primary)]">
                        {activePreviewDiagnostic.reason}
                      </p>
                    </div>

                    <div className="space-y-1 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2.5 py-2 text-[11px] leading-relaxed">
                      <div className="font-semibold text-[var(--tone-blue-fg)]">直し方</div>
                      <p className="m-0 whitespace-pre-wrap break-words text-[var(--text-primary)]">
                        {activePreviewDiagnostic.remediation}
                      </p>
                    </div>

                    {activePreviewDiagnostic.canRetry && (
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          data-testid="photo-preview-retry-btn"
                          data-viewport-control="true"
                          disabled={retryingPreview}
                          onClick={() => void handleRetryPreview()}
                          className="border border-transparent flex h-[28px] items-center gap-1.5 rounded-[3px] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${retryingPreview ? "animate-spin" : ""}`}
                          />
                          <span>{retryingPreview ? "再読み込み中..." : "再読み込み"}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Inline Eyedropper Error Diagnostic Banner */}
          {!activePreviewDiagnostic &&
            activeTool === "eyedropper" &&
            proState.eyedropperDiagnostic && (
              <div
                role="alert"
                data-testid="photo-eyedropper-error-diagnostic"
                data-diagnostic-category={proState.eyedropperDiagnostic.category}
                data-viewport-control="true"
                className="absolute bottom-2 left-2 right-2 z-30 flex items-start gap-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-primary)] shadow-xl"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-semibold text-[var(--btn-danger-fg)]">
                    {proState.eyedropperDiagnostic.title}
                  </div>
                  <p className="m-0 break-words text-[10px] leading-relaxed text-[var(--text-primary)]">
                    {proState.eyedropperDiagnostic.reason}{" "}
                    {proState.eyedropperDiagnostic.remediation}
                  </p>
                </div>
                <button
                  type="button"
                  data-viewport-control="true"
                  aria-label="スポイトエラー通知を閉じる"
                  onClick={() => photoProActions.setEyedropperDiagnostic(null)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

          {/* Selection Marquee Marching-Ants SVG Overlay (supports normal & inverted modes) */}
          {selection && (
            <svg
              data-testid="selection-marquee-overlay"
              data-selection-inverted={isSelectionInverted ? "true" : "false"}
              viewBox={`0 0 ${project.canvas.width} ${project.canvas.height}`}
              preserveAspectRatio="none"
              aria-label={isSelectionInverted ? "反転選択範囲オーバーレイ" : "選択範囲オーバーレイ"}
              className="pointer-events-none absolute inset-0 z-20 h-full w-full"
            >
              {isSelectionInverted && (
                <>
                  <path
                    fillRule="evenodd"
                    fill="rgba(75, 141, 248, 0.14)"
                    d={
                      pathSelectionMask
                        ? `M 0 0 H ${project.canvas.width} V ${project.canvas.height} H 0 Z ${pathSelectionMask.svgPathD}`
                        : selection.shape === "ellipse"
                          ? `M 0 0 H ${project.canvas.width} V ${project.canvas.height} H 0 Z M ${selection.x + selection.width / 2} ${selection.y} a ${selection.width / 2} ${selection.height / 2} 0 1 0 0 ${selection.height} a ${selection.width / 2} ${selection.height / 2} 0 1 0 0 ${-selection.height} Z`
                          : `M 0 0 H ${project.canvas.width} V ${project.canvas.height} H 0 Z M ${selection.x} ${selection.y} H ${selection.x + selection.width} V ${selection.y + selection.height} H ${selection.x} Z`
                    }
                  />
                  <rect
                    x={0}
                    y={0}
                    width={project.canvas.width}
                    height={project.canvas.height}
                    fill="none"
                    stroke="#000000"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                  />
                  <rect
                    x={0}
                    y={0}
                    width={project.canvas.width}
                    height={project.canvas.height}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                    strokeDasharray={`${Math.max(6, project.canvas.width / 120)} ${Math.max(6, project.canvas.width / 120)}`}
                  >
                    <animate
                      attributeName="stroke-dashoffset"
                      from="0"
                      to={String(Math.max(12, project.canvas.width / 60))}
                      dur="0.65s"
                      repeatCount="indefinite"
                    />
                  </rect>
                </>
              )}
              {pathSelectionMask ? (
                <>
                  <path
                    data-testid="selection-path-marquee"
                    data-selection-source={pathSelectionMask.source}
                    d={pathSelectionMask.svgPathD}
                    fillRule={pathSelectionMask.fillRule}
                    fill={isSelectionInverted ? "none" : "rgba(75, 141, 248, 0.12)"}
                    stroke="#000000"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                  />
                  <path
                    d={pathSelectionMask.svgPathD}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                    strokeDasharray={`${Math.max(6, project.canvas.width / 120)} ${Math.max(6, project.canvas.width / 120)}`}
                  >
                    <animate
                      attributeName="stroke-dashoffset"
                      from="0"
                      to={String(Math.max(12, project.canvas.width / 60))}
                      dur="0.65s"
                      repeatCount="indefinite"
                    />
                  </path>
                </>
              ) : selection.shape === "ellipse" ? (
                <>
                  <ellipse
                    cx={selection.x + selection.width / 2}
                    cy={selection.y + selection.height / 2}
                    rx={selection.width / 2}
                    ry={selection.height / 2}
                    fill={isSelectionInverted ? "none" : "rgba(75, 141, 248, 0.08)"}
                    stroke="#000000"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                  />
                  <ellipse
                    cx={selection.x + selection.width / 2}
                    cy={selection.y + selection.height / 2}
                    rx={selection.width / 2}
                    ry={selection.height / 2}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                    strokeDasharray={`${Math.max(6, project.canvas.width / 120)} ${Math.max(6, project.canvas.width / 120)}`}
                  >
                    <animate
                      attributeName="stroke-dashoffset"
                      from="0"
                      to={String(Math.max(12, project.canvas.width / 60))}
                      dur="0.65s"
                      repeatCount="indefinite"
                    />
                  </ellipse>
                </>
              ) : (
                <>
                  <rect
                    x={selection.x}
                    y={selection.y}
                    width={selection.width}
                    height={selection.height}
                    fill={isSelectionInverted ? "none" : "rgba(75, 141, 248, 0.08)"}
                    stroke="#000000"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                  />
                  <rect
                    x={selection.x}
                    y={selection.y}
                    width={selection.width}
                    height={selection.height}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={Math.max(1.5, project.canvas.width / 420)}
                    strokeDasharray={`${Math.max(6, project.canvas.width / 120)} ${Math.max(6, project.canvas.width / 120)}`}
                  >
                    <animate
                      attributeName="stroke-dashoffset"
                      from="0"
                      to={String(Math.max(12, project.canvas.width / 60))}
                      dur="0.65s"
                      repeatCount="indefinite"
                    />
                  </rect>
                </>
              )}
            </svg>
          )}

          {/* Vector Pen & Freehand/Polygonal Lasso Interactive SVG Overlay */}
          {!isSplitCompareActive && (activePenPath || activeDraftLasso || activeCommittedLasso) && (
            <svg
              data-testid="vector-path-overlay"
              viewBox={`0 0 ${project.canvas.width} ${project.canvas.height}`}
              preserveAspectRatio="none"
              aria-label="ベクターパス・なげなわオーバーレイ"
              className="pointer-events-none absolute inset-0 z-20 h-full w-full"
            >
              {/* Active or Committed Vector Pen Bezier Path */}
              {activePenPath && activePenPath.anchors.length > 0 && (
                <g data-testid="vector-pen-group">
                  <path
                    data-testid="vector-pen-svg-path"
                    data-path-closed={activePenPath.closed ? "true" : "false"}
                    d={vectorPenPathToSvgD(activePenPath)}
                    fillRule={activePenPath.fillRule}
                    fill={activePenPath.closed ? "rgba(56, 189, 248, 0.12)" : "none"}
                    stroke="#000000"
                    strokeOpacity={0.55}
                    strokeWidth={pathStrokeWidth * 1.9}
                  />
                  <path
                    d={vectorPenPathToSvgD(activePenPath)}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={pathStrokeWidth}
                  />

                  {penRubberBandD && (
                    <path
                      data-testid="vector-pen-preview-segment"
                      d={penRubberBandD}
                      fill="none"
                      stroke="#38bdf8"
                      strokeOpacity={0.75}
                      strokeWidth={pathStrokeWidth * 0.9}
                      strokeDasharray={`${pathStrokeWidth * 4} ${pathStrokeWidth * 3}`}
                    />
                  )}

                  {activePenPath.anchors.map((anchor) => (
                    <g key={anchor.id}>
                      {anchor.inHandle && (
                        <line
                          x1={anchor.x}
                          y1={anchor.y}
                          x2={anchor.inHandle.x}
                          y2={anchor.inHandle.y}
                          stroke="#93c5fd"
                          strokeWidth={pathStrokeWidth * 0.75}
                        />
                      )}
                      {anchor.outHandle && (
                        <line
                          x1={anchor.x}
                          y1={anchor.y}
                          x2={anchor.outHandle.x}
                          y2={anchor.outHandle.y}
                          stroke="#93c5fd"
                          strokeWidth={pathStrokeWidth * 0.75}
                        />
                      )}
                    </g>
                  ))}
                </g>
              )}

              {/* Draft Freehand or Polygonal Lasso */}
              {activeDraftLasso && activeDraftLasso.points.length > 0 && (
                <g data-testid="lasso-draft-group">
                  <path
                    data-testid="lasso-draft-svg-path"
                    data-lasso-mode={activeDraftLasso.mode}
                    d={polygonToSvgD(activeDraftLasso.points, false)}
                    fill="none"
                    stroke="#000000"
                    strokeOpacity={0.55}
                    strokeWidth={pathStrokeWidth * 1.8}
                  />
                  <path
                    d={polygonToSvgD(activeDraftLasso.points, false)}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={pathStrokeWidth}
                    strokeDasharray={`${pathStrokeWidth * 4} ${pathStrokeWidth * 2.5}`}
                  />
                  {activeDraftLasso.mode === "polygonal" && pathCursorDoc && (
                    <line
                      data-testid="polygonal-lasso-preview-line"
                      x1={activeDraftLasso.points[activeDraftLasso.points.length - 1].x}
                      y1={activeDraftLasso.points[activeDraftLasso.points.length - 1].y}
                      x2={pathCursorDoc.x}
                      y2={pathCursorDoc.y}
                      stroke="#fbbf24"
                      strokeOpacity={0.85}
                      strokeWidth={pathStrokeWidth * 0.9}
                      strokeDasharray={`${pathStrokeWidth * 3} ${pathStrokeWidth * 2.5}`}
                    />
                  )}
                  {activeDraftLasso.mode === "polygonal" &&
                    activeDraftLasso.points.map((pt, index) => (
                      <circle
                        key={`lasso-v-${pt.x}-${pt.y}`}
                        data-lasso-vertex={index}
                        cx={pt.x}
                        cy={pt.y}
                        r={
                          index === 0 && lassoOriginHoverClose
                            ? anchorRadiusDoc * 1.45
                            : anchorRadiusDoc * 0.85
                        }
                        fill={index === 0 && lassoOriginHoverClose ? "#34d399" : "#fde68a"}
                        stroke="#0b1120"
                        strokeWidth={pathStrokeWidth * 0.75}
                      />
                    ))}
                </g>
              )}

              {/* Committed Freehand or Polygonal Lasso */}
              {activeCommittedLasso && activeCommittedLasso.points.length >= 3 && (
                <g data-testid="lasso-committed-group">
                  <path
                    data-testid="lasso-committed-svg-path"
                    data-lasso-mode={activeCommittedLasso.mode}
                    d={polygonToSvgD(activeCommittedLasso.points, true)}
                    fillRule={activeCommittedLasso.fillRule}
                    fill="rgba(245, 158, 11, 0.12)"
                    stroke="#000000"
                    strokeOpacity={0.55}
                    strokeWidth={pathStrokeWidth * 1.8}
                  />
                  <path
                    d={polygonToSvgD(activeCommittedLasso.points, true)}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth={pathStrokeWidth}
                    strokeDasharray={`${pathStrokeWidth * 4} ${pathStrokeWidth * 2.5}`}
                  />
                </g>
              )}
            </svg>
          )}

          {/* Interactive Vector Pen Anchor & Bezier Control Handle Buttons */}
          {!isSplitCompareActive && activePenPath && activePenPath.anchors.length > 0 && (
            <div
              data-testid="vector-pen-handles-layer"
              className="pointer-events-none absolute inset-0 z-20"
            >
              {activePenPath.anchors.map((anchor, index) => {
                const isOrigin = index === 0;
                const isOpenDraft = !activePenPath.closed;
                const anchorLeftPct = (anchor.x / Math.max(1, project.canvas.width)) * 100;
                const anchorTopPct = (anchor.y / Math.max(1, project.canvas.height)) * 100;
                return (
                  <div key={anchor.id}>
                    {anchor.inHandle && (
                      <button
                        type="button"
                        aria-label="ベジェ入力制御ハンドル"
                        data-pen-handle="in"
                        data-anchor-id={anchor.id}
                        data-viewport-control="true"
                        onMouseDown={(ev) => beginPenHandleDrag(ev, anchor.id, "in")}
                        className="pointer-events-auto absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border border-[#0b1120] bg-[#38bdf8] p-0 shadow hover:scale-125"
                        style={{
                          left: `${(anchor.inHandle.x / Math.max(1, project.canvas.width)) * 100}%`,
                          top: `${(anchor.inHandle.y / Math.max(1, project.canvas.height)) * 100}%`,
                        }}
                      />
                    )}
                    {anchor.outHandle && (
                      <button
                        type="button"
                        aria-label="ベジェ出力制御ハンドル"
                        data-pen-handle="out"
                        data-anchor-id={anchor.id}
                        data-viewport-control="true"
                        onMouseDown={(ev) => beginPenHandleDrag(ev, anchor.id, "out")}
                        className="pointer-events-auto absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border border-[#0b1120] bg-[#38bdf8] p-0 shadow hover:scale-125"
                        style={{
                          left: `${(anchor.outHandle.x / Math.max(1, project.canvas.width)) * 100}%`,
                          top: `${(anchor.outHandle.y / Math.max(1, project.canvas.height)) * 100}%`,
                        }}
                      />
                    )}
                    <button
                      type="button"
                      aria-label={
                        isOrigin && isOpenDraft
                          ? "ベクターパス始点アンカー（クリックで閉曲線確定）"
                          : `ベクターパスアンカー ${index + 1}`
                      }
                      title={
                        isOrigin && isOpenDraft
                          ? "クリックで閉曲線確定 / ドラッグで移動"
                          : "ドラッグでアンカー位置を移動"
                      }
                      data-pen-anchor={anchor.id}
                      data-pen-anchor-origin={isOrigin ? "true" : undefined}
                      data-viewport-control="true"
                      onMouseDown={(ev) =>
                        beginPenAnchorMoveDrag(ev, anchor.id, isOrigin && isOpenDraft)
                      }
                      className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border p-0 shadow ${
                        isOrigin && penOriginHoverClose
                          ? "h-3.5 w-3.5 border-[#059669] bg-[#34d399]"
                          : isOrigin
                            ? "h-2.5 w-2.5 border-[#0ea5e9] bg-white"
                            : "h-2.5 w-2.5 border-[#0b1120] bg-white hover:bg-[#38bdf8]"
                      }`}
                      style={{
                        left: `${anchorLeftPct}%`,
                        top: `${anchorTopPct}%`,
                      }}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {/* Floating Mini-Bar on Committed Vector Pen / Lasso Path */}
          {!isSplitCompareActive && committedPathBarInfo && (
            <div
              role="toolbar"
              aria-label="確定パス操作バー"
              data-testid="vector-path-action-bar"
              data-viewport-control="true"
              className="absolute z-30 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2 py-1 text-[10px] text-[var(--text-primary)] shadow-md backdrop-blur-sm"
              style={{
                left: `${committedPathBarInfo.position.leftPct}%`,
                top: `${committedPathBarInfo.position.topPct}%`,
                transform:
                  committedPathBarInfo.position.placement === "above"
                    ? "translate(-50%, -100%)"
                    : "translate(-50%, 0)",
              }}
            >
              <span className="font-medium text-[var(--text-secondary)] tabular-nums">
                {committedPathBarInfo.sourceLabel}
              </span>
              {pathSelectionMask && (
                <span
                  data-testid="vector-path-mask-active-badge"
                  className="rounded-[2px] bg-[var(--accent-tint)] px-1 py-0 text-[10px] font-medium text-[var(--text-primary)]"
                >
                  マスク適用中
                </span>
              )}
              <button
                type="button"
                data-testid="vector-path-to-selection-btn"
                onClick={() => {
                  setSelectionInverted(false);
                  photoProActions.convertCommittedPathToSelectionMask(
                    project.canvas.width,
                    project.canvas.height,
                  );
                }}
                className="flex h-[20px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 font-medium text-[var(--accent-on-solid)] hover:opacity-90"
              >
                <Scissors className="h-2.5 w-2.5" />
                <span>選択範囲へ変換</span>
              </button>
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>フェザー調整</span>
                <input
                  type="number"
                  data-testid="vector-path-feather-input"
                  aria-label="フェザー調整 (px)"
                  min={0}
                  max={100}
                  value={proState.pathFeatherPx}
                  onChange={(ev) => {
                    const parsed = Number.parseInt(ev.target.value, 10);
                    if (!Number.isNaN(parsed)) {
                      photoProActions.setPathFeatherPx(parsed);
                    }
                  }}
                  className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                />
                <span className="text-[var(--text-muted)]">px</span>
              </label>
              <button
                type="button"
                data-testid="vector-path-clear-btn"
                onClick={() => photoProActions.clearVectorPaths()}
                className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
              >
                <Trash2 className="h-2.5 w-2.5" />
                <span>クリア</span>
              </button>
            </div>
          )}

          {/* Vector Pen / Lasso Bottom-Left Tool Guidance HUD */}
          {isVectorOrLassoTool && !isSplitCompareActive && (
            <div
              data-testid="vector-path-tool-hint"
              className="pointer-events-none absolute bottom-2 left-2 z-30 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]/90 px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] shadow"
            >
              {activeTool === "pen"
                ? "クリック: アンカー追加 · ドラッグ: 曲線ハンドル · 始点クリック/Enter: 閉曲線確定 · Esc: 取消"
                : activeTool === "lasso"
                  ? "ドラッグで自由選択 · 離して確定 · Esc: 取消"
                  : "クリック: 頂点追加 · 始点クリック/ダブルクリック/Enter: 確定 · Esc: 取消"}
            </div>
          )}

          {/* Direct Layer Free Transform Bounding Box, 8-Way Resize Handles & Rotation Handle */}
          {selectedLayerBox &&
            selectedLayer &&
            !isPerspectiveWarpEditInteractive &&
            !isPenCutoutEditInteractive && (
              <div
                data-testid="layer-transform-overlay"
                className="pointer-events-none absolute inset-0 z-20"
              >
                <div
                  data-testid="layer-transform-box"
                  data-layer-id={selectedLayer.id}
                  data-layer-locked={selectedLayer.locked ? "true" : "false"}
                  className={`absolute border ${
                    selectedLayer.locked
                      ? "border-dashed border-[var(--status-warn)]/80"
                      : "border-[#4b8df8] shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
                  }`}
                  style={{
                    left: `${(selectedLayerBox.left / Math.max(1, project.canvas.width)) * 100}%`,
                    top: `${(selectedLayerBox.top / Math.max(1, project.canvas.height)) * 100}%`,
                    width: `${(selectedLayerBox.width / Math.max(1, project.canvas.width)) * 100}%`,
                    height: `${(selectedLayerBox.height / Math.max(1, project.canvas.height)) * 100}%`,
                    transform:
                      selectedLayerBox.rotationDeg !== 0
                        ? `rotate(${selectedLayerBox.rotationDeg}deg)`
                        : undefined,
                    transformOrigin: "center center",
                  }}
                >
                  {!selectedLayer.locked && (
                    <>
                      {/* Direct Move Drag Surface */}
                      <button
                        type="button"
                        aria-label={`${selectedLayer.name} をドラッグ移動`}
                        onMouseDown={(e) => {
                          if (
                            isRetouchPaintInteractive ||
                            isDodgeBurnPaintInteractive ||
                            isSemanticBucketInteractive ||
                            isOnionSkinPenInteractive
                          ) {
                            return;
                          }
                          if (proState.magicWandSeedPickActive || activeTool === "magic_wand") {
                            e.stopPropagation();
                            e.preventDefault();
                            pickMagicWandSeedAt(e.clientX, e.clientY, e.shiftKey);
                            return;
                          }
                          e.stopPropagation();
                          e.preventDefault();
                          beginLayerMoveDrag(e.clientX, e.clientY);
                        }}
                        className={`absolute inset-0 border-0 bg-transparent p-0 ${
                          isSemanticBucketInteractive || isOnionSkinPenInteractive
                            ? "pointer-events-none cursor-crosshair"
                            : "pointer-events-auto cursor-move"
                        }`}
                      />

                      {/* Rotation Stem & Handle */}
                      <div className="pointer-events-none absolute -top-6 left-1/2 h-6 w-[1px] -translate-x-1/2 bg-[#4b8df8]" />
                      <button
                        type="button"
                        data-transform-handle="rotate"
                        data-viewport-control="true"
                        aria-label="レイヤーを回転 (Shift で15°スナップ)"
                        title="ドラッグで回転 (Shift キーで 15° スナップ)"
                        onMouseDown={beginTransformRotateDrag}
                        className="pointer-events-auto absolute -top-9 left-1/2 flex h-5 w-5 -translate-x-1/2 cursor-grab items-center justify-center rounded-full border border-[var(--accent-focus)] bg-[var(--bg-surface)] text-[var(--accent-focus)] shadow hover:bg-[var(--accent-focus)] hover:text-[var(--accent-on-solid)]"
                      >
                        <RotateCw className="h-2.5 w-2.5" strokeWidth={2.1} />
                      </button>

                      {/* 8-Way Resize Handles */}
                      {TRANSFORM_HANDLES.map((handle) => (
                        <button
                          key={handle.id}
                          type="button"
                          data-transform-handle={handle.id}
                          data-viewport-control="true"
                          aria-label={handle.label}
                          title={handle.label}
                          onMouseDown={(e) => beginTransformResizeDrag(e, handle.id)}
                          className={`pointer-events-auto absolute border border-[#4b8df8] bg-white p-0 shadow-[0_0_2px_rgba(0,0,0,0.7)] hover:bg-[#4b8df8] ${handle.className}`}
                        />
                      ))}

                      {/* Center Pivot Indicator */}
                      <span className="pointer-events-none absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#4b8df8] bg-white/80" />
                    </>
                  )}

                  {transformHudText && (
                    <div
                      data-testid="transform-live-hud"
                      className="pointer-events-none absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[2px] border border-[#4b8df8]/70 bg-[var(--bg-canvas)]/90 px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] tabular-nums shadow"
                    >
                      {transformHudText}
                    </div>
                  )}
                </div>
              </div>
            )}

          {/* Custom Studio Guide Lines (Crisp Cyan, Normalized 0..1 Ratio, Non-Blocking) */}
          {photoGuidesState.visible && photoGuidesState.guides.length > 0 && (
            <div
              data-testid="photo-custom-guides-overlay"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
            >
              {photoGuidesState.guides.map((guide) =>
                guide.axis === "vertical" ? (
                  <div
                    key={guide.id}
                    data-testid="photo-custom-guide-line"
                    data-guide-id={guide.id}
                    data-guide-axis="vertical"
                    data-guide-ratio={guide.positionRatio.toFixed(4)}
                    className="pointer-events-none absolute bottom-0 top-0 w-[1px] bg-[#22d3ee]/90 shadow-[0_0_4px_rgba(34,211,238,0.75)]"
                    style={{ left: `${guide.positionRatio * 100}%` }}
                  />
                ) : (
                  <div
                    key={guide.id}
                    data-testid="photo-custom-guide-line"
                    data-guide-id={guide.id}
                    data-guide-axis="horizontal"
                    data-guide-ratio={guide.positionRatio.toFixed(4)}
                    className="pointer-events-none absolute left-0 right-0 h-[1px] bg-[#22d3ee]/90 shadow-[0_0_4px_rgba(34,211,238,0.75)]"
                    style={{ top: `${guide.positionRatio * 100}%` }}
                  />
                ),
              )}
            </div>
          )}

          {/* Smart Snap Indicator Lines (Crisp Magenta, Rendered Only While Dragging) */}
          {activeSnapLines.length > 0 && (
            <div
              data-testid="smart-snap-lines-overlay"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
            >
              {activeSnapLines.map((line) => {
                const badgeLabel =
                  line.kind === "center" ? "中央" : line.kind === "guide" ? "ガイド" : "レイヤー";
                return line.axis === "vertical" ? (
                  <div
                    key={`snap-v-${line.kind}-${line.positionRatio}`}
                    data-testid="smart-snap-line"
                    data-snap-axis="vertical"
                    data-snap-kind={line.kind}
                    data-snap-ratio={line.positionRatio.toFixed(4)}
                    className="pointer-events-none absolute bottom-0 top-0 w-[1px] bg-[#e879f9] shadow-[0_0_6px_rgba(232,121,249,0.9)]"
                    style={{ left: `${line.positionRatio * 100}%` }}
                  >
                    <span className="absolute left-1 top-1.5 whitespace-nowrap rounded-[2px] bg-[#a21caf] px-1 py-0 text-[10px] font-semibold text-white">
                      {badgeLabel}
                    </span>
                  </div>
                ) : (
                  <div
                    key={`snap-h-${line.kind}-${line.positionRatio}`}
                    data-testid="smart-snap-line"
                    data-snap-axis="horizontal"
                    data-snap-kind={line.kind}
                    data-snap-ratio={line.positionRatio.toFixed(4)}
                    className="pointer-events-none absolute left-0 right-0 h-[1px] bg-[#e879f9] shadow-[0_0_6px_rgba(232,121,249,0.9)]"
                    style={{ top: `${line.positionRatio * 100}%` }}
                  >
                    <span className="absolute left-1.5 top-1 whitespace-nowrap rounded-[2px] bg-[#a21caf] px-1 py-0 text-[10px] font-semibold text-white">
                      {badgeLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Smart Guides Blue Snap Lines */}
          {activeSmartGuides.length > 0 && (
            <div
              data-testid="smart-guides-overlay"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-30"
            >
              {activeSmartGuides.map((guide) =>
                guide.axis === "vertical" ? (
                  <div
                    key={`v-${guide.positionDoc}-${guide.label}`}
                    data-smart-guide-axis="vertical"
                    className="absolute bottom-0 top-0 w-[1px] bg-[#38bdf8] shadow-[0_0_4px_rgba(56,189,248,0.85)]"
                    style={{
                      left: `${(guide.positionDoc / Math.max(1, project.canvas.width)) * 100}%`,
                    }}
                  >
                    <span className="absolute left-1 top-1.5 whitespace-nowrap rounded-[2px] bg-[#0ea5e9] px-1 py-0 text-[10px] font-semibold text-[#0b1120]">
                      {guide.label}
                    </span>
                  </div>
                ) : (
                  <div
                    key={`h-${guide.positionDoc}-${guide.label}`}
                    data-smart-guide-axis="horizontal"
                    className="absolute left-0 right-0 h-[1px] bg-[#38bdf8] shadow-[0_0_4px_rgba(56,189,248,0.85)]"
                    style={{
                      top: `${(guide.positionDoc / Math.max(1, project.canvas.height)) * 100}%`,
                    }}
                  >
                    <span className="absolute left-1.5 top-1 whitespace-nowrap rounded-[2px] bg-[#0ea5e9] px-1 py-0 text-[10px] font-semibold text-[#0b1120]">
                      {guide.label}
                    </span>
                  </div>
                ),
              )}
            </div>
          )}

          {/* Real-Size Circular Brush / Mask / Healing / Clone Cursor Ring */}
          {isBrushLikeTool && brushCursorPos && (
            <div
              data-testid="brush-cursor-ring"
              data-brush-radius-px={effectiveBrushRadiusPx}
              className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: `${brushCursorPos.x}px`,
                top: `${brushCursorPos.y}px`,
                width: `${brushCursorDiameterPx}px`,
                height: `${brushCursorDiameterPx}px`,
                border: isDodgeBurnPaintInteractive
                  ? activeLayerDodgeBurn.mode === "dodge"
                    ? "1.5px solid rgba(251, 191, 36, 0.95)"
                    : activeLayerDodgeBurn.mode === "burn"
                      ? "1.5px solid rgba(249, 115, 22, 0.95)"
                      : activeLayerDodgeBurn.mode === "sponge_saturate"
                        ? "1.5px solid rgba(232, 121, 249, 0.95)"
                        : "1.5px solid rgba(148, 163, 184, 0.95)"
                  : isRetouchPaintInteractive
                    ? activeLayerRetouchHeal.activeMode === "clone_stamp"
                      ? "1.5px solid rgba(56, 189, 248, 0.95)"
                      : "1.5px solid rgba(52, 211, 153, 0.95)"
                    : activeTool === "mask"
                      ? proState.maskMode === "mask_hide"
                        ? "1.5px solid rgba(239, 68, 68, 0.95)"
                        : "1.5px solid rgba(248, 250, 252, 0.95)"
                      : activeTool === "healing"
                        ? "1.5px solid rgba(52, 211, 153, 0.95)"
                        : activeTool === "clone"
                          ? "1.5px solid rgba(56, 189, 248, 0.95)"
                          : "1.5px solid rgba(255, 255, 255, 0.95)",
                boxShadow: "0 0 0 1px rgba(0, 0, 0, 0.8), inset 0 0 0 1px rgba(0, 0, 0, 0.65)",
              }}
            >
              <span className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
            </div>
          )}

          {/* Non-Destructive Retouch Studio Clone Source Crosshair Marker */}
          {isRetouchPaintInteractive &&
            activeLayerRetouchHeal.activeMode === "clone_stamp" &&
            displayedRetouchCloneSource && (
              <div
                role="img"
                data-testid="retouch-clone-source-marker"
                data-retouch-source-x={displayedRetouchCloneSource.x.toFixed(3)}
                data-retouch-source-y={displayedRetouchCloneSource.y.toFixed(3)}
                aria-label={`コピー基準点 横 ${Math.round(displayedRetouchCloneSource.x * 100)}% 縦 ${Math.round(displayedRetouchCloneSource.y * 100)}%`}
                className="pointer-events-none absolute z-30 h-5 w-5 -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${displayedRetouchCloneSource.x * 100}%`,
                  top: `${displayedRetouchCloneSource.y * 100}%`,
                }}
              >
                <span className="absolute inset-0 rounded-full border border-[#38bdf8] shadow-[0_0_0_1px_rgba(0,0,0,0.85)]" />
                <span className="absolute left-1/2 top-0 bottom-0 w-[1.5px] -translate-x-1/2 bg-[#38bdf8] shadow-[0_0_2px_rgba(0,0,0,0.95)]" />
                <span className="absolute top-1/2 left-0 right-0 h-[1.5px] -translate-y-1/2 bg-[#38bdf8] shadow-[0_0_2px_rgba(0,0,0,0.95)]" />
              </div>
            )}

          {/* Interactive 4-Corner Perspective Warp Quad, 3×3 Projective Grid & Corner Handles */}
          {isPerspectiveWarpEditInteractive && (
            <div
              data-testid="perspective-warp-viewport-overlay"
              data-viewport-control="true"
              className="pointer-events-none absolute inset-0 z-30 overflow-visible"
            >
              <svg
                data-testid="perspective-warp-svg-wireframe"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              >
                {/* Reference original document boundary */}
                <rect
                  x="0"
                  y="0"
                  width="100"
                  height="100"
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.32)"
                  strokeDasharray="2 1.5"
                  strokeWidth="0.4"
                  vectorEffect="non-scaling-stroke"
                />
                {/* Warped 4-corner quad polygon */}
                <polygon
                  data-testid="perspective-warp-quad-polygon"
                  points={activeTargetPerspectiveWarp.corners
                    .map((pt) => `${(pt.x * 100).toFixed(2)},${(pt.y * 100).toFixed(2)}`)
                    .join(" ")}
                  fill="rgba(56, 189, 248, 0.08)"
                  stroke="#38bdf8"
                  strokeWidth="1.6"
                  vectorEffect="non-scaling-stroke"
                />
                {/* 3×3 projective perspective wireframe grid (viewport-only, never exported) */}
                {activeTargetPerspectiveWarp.showGridOverlay &&
                  perspectiveWarpGridLines.map((line) => (
                    <line
                      key={`pgrid-${line.x1.toFixed(4)}-${line.y1.toFixed(4)}-${line.x2.toFixed(4)}-${line.y2.toFixed(4)}`}
                      data-testid="perspective-warp-grid-line"
                      x1={(line.x1 * 100).toFixed(2)}
                      y1={(line.y1 * 100).toFixed(2)}
                      x2={(line.x2 * 100).toFixed(2)}
                      y2={(line.y2 * 100).toFixed(2)}
                      stroke="rgba(56, 189, 248, 0.72)"
                      strokeWidth="1"
                      strokeDasharray="3 2"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
              </svg>

              {/* 4 Draggable Corner Handles (左上 / 右上 / 右下 / 左下) */}
              {PERSPECTIVE_CORNER_META.map((corner) => {
                const pt = activeTargetPerspectiveWarp.corners[corner.index];
                const isDraggingThis = draggingPerspectiveCorner === corner.index;
                const labelPosClass =
                  corner.key === "topLeft"
                    ? "-top-5 -left-1"
                    : corner.key === "topRight"
                      ? "-top-5 -right-1"
                      : corner.key === "bottomRight"
                        ? "top-4 -right-1"
                        : "top-4 -left-1";
                return (
                  <button
                    key={corner.key}
                    type="button"
                    data-testid={`perspective-warp-handle-${corner.key}`}
                    data-perspective-corner={corner.key}
                    data-corner-index={corner.index}
                    data-viewport-control="true"
                    aria-label={`${corner.label}ハンドルをドラッグして透視変形`}
                    title={`${corner.label} (${Math.round(pt.x * 100)}%, ${Math.round(pt.y * 100)}%)`}
                    onPointerDown={(e) => beginPerspectiveCornerDrag(corner.index, e)}
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                    }}
                    className={`pointer-events-auto absolute flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border-2 border-white shadow-[0_0_0_1.5px_rgba(0,0,0,0.75)] transition-transform active:cursor-grabbing ${
                      isDraggingThis
                        ? "scale-125 bg-[#f59e0b]"
                        : "bg-[#0ea5e9] hover:scale-110 hover:bg-[#38bdf8]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute whitespace-nowrap rounded-[2px] border border-[#38bdf8]/70 bg-[#11141a]/90 px-1 py-0 text-[10px] font-semibold leading-tight text-white shadow ${labelPosClass}`}
                    >
                      {corner.label}
                    </span>
                  </button>
                );
              })}

              {/* Interactive Perspective Warp Live HUD Banner */}
              <div
                data-testid="perspective-warp-active-hud"
                data-viewport-control="true"
                className="pointer-events-auto absolute top-2 left-2 z-30 flex items-center gap-2 rounded-[2px] border border-[#38bdf8]/80 bg-[var(--bg-canvas)]/92 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow"
              >
                <span>
                  {draggingPerspectiveCorner !== null
                    ? `${PERSPECTIVE_CORNER_META[draggingPerspectiveCorner].label}を移動中 (${Math.round(activeTargetPerspectiveWarp.corners[draggingPerspectiveCorner].x * 100)}%, ${Math.round(activeTargetPerspectiveWarp.corners[draggingPerspectiveCorner].y * 100)}%)`
                    : "四隅ドラッグ編集（左上・右上・右下・左下をドラッグ · Esc で終了）"}
                </span>
                <button
                  type="button"
                  data-testid="perspective-warp-hud-exit-btn"
                  onClick={() => {
                    photoProActions.setPerspectiveWarpEditActive(false);
                    setDraggingPerspectiveCorner(null);
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  完了
                </button>
              </div>
            </div>
          )}

          {/* Interactive Pen Cutout Vector Path & Draggable Vertex Handles (Viewport-Only, Never Exported) */}
          {isPenCutoutEditInteractive && (
            <div
              data-testid="pen-cutout-viewport-overlay"
              data-viewport-control="true"
              className="pointer-events-none absolute inset-0 z-30 overflow-visible"
            >
              {activeTargetPenCutout.showPathOverlay && (
                <>
                  <svg
                    data-testid="pen-cutout-svg-path"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                  >
                    {penCutoutSvgPathD && (
                      <>
                        {/* High-contrast shadow under-stroke so dashed contour stays legible on bright photos */}
                        <path
                          d={penCutoutSvgPathD}
                          fill={activeTargetPenCutout.closed ? "rgba(14, 165, 233, 0.08)" : "none"}
                          stroke="rgba(0, 0, 0, 0.72)"
                          strokeWidth="2.8"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                        <path
                          data-testid="pen-cutout-contour-path"
                          d={penCutoutSvgPathD}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth="1.6"
                          strokeDasharray="4 3"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </>
                    )}
                    {/* Rubber-band preview segment from last anchor to cursor while open */}
                    {!activeTargetPenCutout.closed &&
                      activeTargetPenCutout.points.length > 0 &&
                      penCutoutHoverNorm && (
                        <line
                          data-testid="pen-cutout-rubberband-line"
                          x1={(
                            activeTargetPenCutout.points[activeTargetPenCutout.points.length - 1]
                              .x * 100
                          ).toFixed(2)}
                          y1={(
                            activeTargetPenCutout.points[activeTargetPenCutout.points.length - 1]
                              .y * 100
                          ).toFixed(2)}
                          x2={(penCutoutHoverNorm.x * 100).toFixed(2)}
                          y2={(penCutoutHoverNorm.y * 100).toFixed(2)}
                          stroke="rgba(56, 189, 248, 0.78)"
                          strokeWidth="1.2"
                          strokeDasharray="2.5 2.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                  </svg>

                  {/* Draggable & Double-Click-Removable Vertex Handles */}
                  {activeTargetPenCutout.points.map((pt, index) => {
                    const isDraggingThis = draggingPenCutoutPointId === pt.id;
                    const isCloseTarget =
                      index === 0 &&
                      !activeTargetPenCutout.closed &&
                      activeTargetPenCutout.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS;
                    return (
                      <button
                        key={pt.id}
                        type="button"
                        data-testid={`pen-cutout-vertex-${index}`}
                        data-pen-point-id={pt.id}
                        data-viewport-control="true"
                        aria-label={
                          isCloseTarget
                            ? "始点をクリックしてパスを閉じる、またはドラッグで移動"
                            : `頂点${index + 1}をドラッグで移動（ダブルクリックで削除）`
                        }
                        title={
                          isCloseTarget
                            ? `始点 #1 (${Math.round(pt.x * 100)}%, ${Math.round(pt.y * 100)}%) — クリックで閉じる / ドラッグで移動`
                            : `頂点 #${index + 1} (${Math.round(pt.x * 100)}%, ${Math.round(pt.y * 100)}%) — ドラッグで移動 / ダブルクリックで削除`
                        }
                        onMouseDown={(e) => e.stopPropagation()}
                        onPointerDown={(e) => beginPenCutoutVertexDrag(pt.id, isCloseTarget, e)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          if (retouchTargetLayerId) {
                            photoProActions.removeLayerPenCutoutPoint(
                              retouchTargetLayerId,
                              pt.id,
                              projectId,
                            );
                          }
                        }}
                        style={{
                          left: `${pt.x * 100}%`,
                          top: `${pt.y * 100}%`,
                        }}
                        className={`pointer-events-auto absolute flex h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border-2 border-white shadow-[0_0_0_1.5px_rgba(0,0,0,0.8)] transition-transform active:cursor-grabbing ${
                          isDraggingThis
                            ? "scale-125 bg-[#f59e0b]"
                            : isCloseTarget
                              ? "scale-110 bg-[#10b981] hover:scale-125"
                              : "bg-[#0ea5e9] hover:scale-115 hover:bg-[#38bdf8]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[2px] bg-[#11141a]/90 px-1 py-0 font-mono text-[10px] leading-tight text-white shadow"
                        >
                          {index + 1}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}

              {/* Interactive Pen Cutout Live HUD Banner */}
              <div
                data-testid="pen-cutout-active-hud"
                data-viewport-control="true"
                className="pointer-events-auto absolute top-2 left-2 z-30 flex items-center gap-2 rounded-[2px] border border-[#38bdf8]/80 bg-[var(--bg-canvas)]/92 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow"
              >
                <span>
                  {activeTargetPenCutout.closed
                    ? `ペン切り抜き (${activeTargetPenCutout.points.length}点・頂点ドラッグで微調整 / ダブルクリックで削除 / クリックで辺に点追加)`
                    : activeTargetPenCutout.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS
                      ? `輪郭描画中 (${activeTargetPenCutout.points.length}点・始点#1クリックまたはEnterで閉じる)`
                      : `輪郭描画中 (${activeTargetPenCutout.points.length}点・画面をクリックして3点以上指定)`}
                </span>
                {!activeTargetPenCutout.closed &&
                  activeTargetPenCutout.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS &&
                  retouchTargetLayerId && (
                    <button
                      type="button"
                      data-testid="pen-cutout-hud-close-btn"
                      onClick={() =>
                        photoProActions.closeLayerPenCutout(retouchTargetLayerId, projectId)
                      }
                      className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/30"
                    >
                      閉じて切り抜き
                    </button>
                  )}
                <button
                  type="button"
                  data-testid="pen-cutout-hud-exit-btn"
                  onClick={() => {
                    photoProActions.setPenCutoutEditActive(false);
                    setDraggingPenCutoutPointId(null);
                    setPenCutoutHoverNorm(null);
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  完了
                </button>
              </div>
            </div>
          )}

          {/* Interactive Retouch Studio Live HUD Banner */}
          {isRetouchPaintInteractive && (
            <div
              data-testid="retouch-active-hud"
              data-viewport-control="true"
              className="absolute top-2 left-2 z-30 flex items-center gap-2 rounded-[2px] border border-[var(--accent-focus)]/80 bg-[var(--bg-canvas)]/92 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow"
            >
              <span>
                {activeLayerRetouchHeal.activeMode === "clone_stamp"
                  ? retouchHealState.pickingCloneSource
                    ? "コピースタンプ：基準点をクリックで指定"
                    : (cloneHintHud ??
                      (activeLayerRetouchHeal.cloneSource
                        ? "コピースタンプ描画中（Alt+クリックで基準点変更）"
                        : "Alt+クリックまたは「基準点を指定」でコピー元を選択"))
                  : "スポット修復描画中（ドラッグでゴミ・シミを消去）"}
              </span>
              <button
                type="button"
                data-testid="retouch-hud-exit-btn"
                onClick={() => retouchHealActions.setPaintActive(false)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                終了
              </button>
            </div>
          )}

          {/* Interactive Dodge / Burn / Sponge Live HUD Banner */}
          {isDodgeBurnPaintInteractive && (
            <div
              data-testid="dodge-burn-active-hud"
              data-viewport-control="true"
              className="absolute top-2 left-2 z-30 flex items-center gap-2 rounded-[2px] border border-[var(--accent-focus)]/80 bg-[var(--bg-canvas)]/92 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow"
            >
              <span>
                {DODGE_BURN_MODE_LABELS[activeLayerDodgeBurn.mode]}
                {activeLayerDodgeBurn.mode === "dodge" || activeLayerDodgeBurn.mode === "burn"
                  ? `・${TONAL_RANGE_LABELS[activeLayerDodgeBurn.range]}`
                  : ""}
                （強さ {activeLayerDodgeBurn.exposurePct}%・ドラッグで描画）
              </span>
              <button
                type="button"
                data-testid="dodge-burn-hud-exit-btn"
                onClick={() => dodgeBurnActions.setPaintActive(false)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                終了
              </button>
            </div>
          )}

          {/* Interactive Semantic Gap-Closing Bucket Paint Live HUD Banner */}
          {isSemanticBucketInteractive && (
            <div
              data-testid="semantic-bucket-active-hud"
              data-viewport-control="true"
              className="absolute top-2 left-2 z-30 flex items-center gap-2 rounded-[2px] border border-[var(--accent-focus)]/80 bg-[var(--bg-canvas)]/92 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow"
            >
              <span>
                部位別隙間閉じ塗り中（隙間閉じ {activeSemanticPaintProject.gapClosePx}
                px・クリックで着色）
              </span>
              <button
                type="button"
                data-testid="semantic-bucket-hud-exit-btn"
                onClick={() => semanticPaintActions.setBucketPaintActive(false)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                終了
              </button>
            </div>
          )}

          {/* Onion Skin Light-Table Quick Flip & Pressure Pen HUD (Preview-Only, Never Exported) */}
          {(activeOnionSkinProject.config.enabled || isOnionSkinPenInteractive) && (
            <div
              data-testid="onion-skin-lighttable-hud"
              data-viewport-control="true"
              className="absolute top-2 left-2 z-30 flex flex-wrap items-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)]/80 bg-[var(--bg-surface)]/95 px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] shadow backdrop-blur-sm"
            >
              <span className="font-mono font-semibold text-[var(--accent-focus)]">
                F{activeOnionSkinProject.currentFrameIndex + 1}/
                {activeOnionSkinProject.frames.length} {activeOnionSkinDrawing?.label ?? ""}
              </span>
              <button
                type="button"
                data-testid="onion-skin-hud-prev-btn"
                onClick={() => onionSkinActions.stepDistinctDrawing("before", projectId)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                ← 前の絵 [
              </button>
              <button
                type="button"
                data-testid="onion-skin-hud-next-btn"
                onClick={() => onionSkinActions.stepDistinctDrawing("after", projectId)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                次の絵 ] →
              </button>
              <button
                type="button"
                data-testid="onion-skin-hud-compare-btn"
                onClick={() => onionSkinActions.toggleShowOriginalComparison(projectId)}
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                  activeOnionSkinProject.showOriginalComparison
                    ? "border-amber-500 bg-amber-500/20 text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {activeOnionSkinProject.showOriginalComparison ? "元の絵中" : "元絵比較"}
              </button>
              <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
                透過は書出非混入
              </span>
              {isOnionSkinPenInteractive && (
                <button
                  type="button"
                  data-testid="onion-skin-hud-exit-pen-btn"
                  onClick={() => onionSkinActions.setPenDrawActive(false)}
                  className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] text-[var(--accent-on-solid)]"
                >
                  ペン終了
                </button>
              )}
            </div>
          )}

          {/* Preview-Only Unpainted Inspection Highlight Overlay (never composited into export) */}
          {activeSemanticInspection &&
            activeSemanticInspection.candidates.length > 0 &&
            activeSemanticInspection.width > 0 &&
            activeSemanticInspection.height > 0 && (
              <svg
                data-testid="semantic-unpainted-overlay"
                aria-label="未着色候補のプレビュー強調枠"
                viewBox={`0 0 ${activeSemanticInspection.width} ${activeSemanticInspection.height}`}
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 z-25 h-full w-full"
              >
                {activeSemanticInspection.candidates.map((cand, idx) => {
                  const isFocused = idx === activeSemanticInspection.activeIndex;
                  return (
                    <g key={cand.candidateId}>
                      <rect
                        x={cand.bounds.x}
                        y={cand.bounds.y}
                        width={Math.max(4, cand.bounds.width)}
                        height={Math.max(4, cand.bounds.height)}
                        fill={isFocused ? "rgba(244, 63, 94, 0.24)" : "rgba(245, 158, 11, 0.14)"}
                        stroke={isFocused ? "#F43F5E" : "#F59E0B"}
                        strokeWidth={isFocused ? 2.5 : 1.5}
                        strokeDasharray={isFocused ? "4 2" : "3 3"}
                      />
                      {isFocused && (
                        <circle
                          cx={cand.centroidX}
                          cy={cand.centroidY}
                          r={4}
                          fill="#F43F5E"
                          stroke="#FFFFFF"
                          strokeWidth={1.5}
                        />
                      )}
                    </g>
                  );
                })}
              </svg>
            )}

          {/* Clone Stamp Source Crosshair Marker (Alt+Click reference point) */}
          {activeTool === "clone" && displayedCloneSource && (
            <div
              role="img"
              data-testid="clone-source-marker"
              data-clone-source-x={displayedCloneSource.x}
              data-clone-source-y={displayedCloneSource.y}
              aria-label={`コピースタンプ参照元 X:${displayedCloneSource.x} Y:${displayedCloneSource.y}`}
              className="pointer-events-none absolute z-30 h-5 w-5 -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${(displayedCloneSource.x / Math.max(1, project.canvas.width)) * 100}%`,
                top: `${(displayedCloneSource.y / Math.max(1, project.canvas.height)) * 100}%`,
              }}
            >
              <span className="absolute inset-0 rounded-full border border-[#38bdf8] shadow-[0_0_0_1px_rgba(0,0,0,0.8)]" />
              <span className="absolute left-1/2 top-0 bottom-0 w-[1px] -translate-x-1/2 bg-[#38bdf8] shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
              <span className="absolute top-1/2 left-0 right-0 h-[1px] -translate-y-1/2 bg-[#38bdf8] shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
            </div>
          )}

          {/* Clone Stamp Source Status / Hint HUD */}
          {activeTool === "clone" && (cloneHintHud || !proState.cloneSource) && (
            <div
              data-testid="clone-source-hint"
              className="pointer-events-none absolute bottom-2 left-2 z-30 rounded-[2px] border border-[#38bdf8]/70 bg-[var(--bg-canvas)]/90 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] tabular-nums shadow"
            >
              {cloneHintHud ?? "Alt+クリックで参照元を指定"}
            </div>
          )}

          {/* Brush Size Live Adjustment HUD ([ / ]) */}
          {brushRadiusHudPx !== null && (
            <div
              data-testid="brush-radius-hud"
              className="pointer-events-none absolute bottom-2 left-2 z-30 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]/90 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] tabular-nums shadow"
            >
              ブラシ半径 {brushRadiusHudPx}px ([ / ])
            </div>
          )}

          {/* Eyedropper Sampled Marker */}
          {activeTool === "eyedropper" && proState.sampledColor && (
            <div
              className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${(proState.sampledColor.x / Math.max(1, project.canvas.width)) * 100}%`,
                top: `${(proState.sampledColor.y / Math.max(1, project.canvas.height)) * 100}%`,
              }}
            >
              <div
                className="h-5 w-5 rounded-full border-2 border-white shadow"
                style={{ backgroundColor: proState.sampledColor.hex }}
              />
            </div>
          )}

          {/* Magic Wand Canvas Seed-Pick Marker & HUD */}
          {isMagicWandPicking && (
            <>
              <div
                role="img"
                data-testid="photo-magic-wand-seed-marker"
                aria-label={`マジックワンド基準点 X:${Math.round(activeMagicWand.seedX * 100)}% Y:${Math.round(activeMagicWand.seedY * 100)}%`}
                className="pointer-events-none absolute z-30 h-5 w-5 -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${activeMagicWand.seedX * 100}%`,
                  top: `${activeMagicWand.seedY * 100}%`,
                }}
              >
                <span className="absolute inset-0 rounded-full border border-[var(--accent-focus)] shadow-[0_0_0_1px_rgba(0,0,0,0.85)]" />
                <span className="absolute left-1/2 top-0 bottom-0 w-[1px] -translate-x-1/2 bg-[var(--accent-focus)]" />
                <span className="absolute top-1/2 left-0 right-0 h-[1px] -translate-y-1/2 bg-[var(--accent-focus)]" />
              </div>
              <div
                data-testid="photo-magic-wand-seed-pick-banner"
                className="pointer-events-none absolute bottom-2 left-2 z-30 rounded-[2px] border border-[var(--accent-focus)]/80 bg-[var(--bg-canvas)]/90 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow"
              >
                {activeTool === "magic_wand"
                  ? "マジックワンド：写真をクリックして基準点・色を指定（Escで選択ツールへ戻る）"
                  : "マジックワンド基準点指定中：キャンバスをクリックして色・開始点を指定（Escで解除）"}
              </div>
            </>
          )}

          {/* Before / After Interactive Split Curtain Wipe */}
          {isSplitCompareActive && (
            <div
              data-testid="photo-split-curtain-overlay"
              data-split-mode={effectiveSplitMode}
              data-split-position={splitPosition.toFixed(2)}
              className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
            >
              <canvas
                ref={beforeCanvasRef}
                data-testid="photo-before-canvas"
                aria-label="補正前プレビューキャンバス"
                className="pointer-events-none absolute inset-0 block h-full w-full"
                style={{
                  clipPath: buildSplitBeforeClipPath(effectiveSplitMode, splitPosition),
                }}
              />

              {/* Subtle Pill Badges */}
              <div
                data-testid="photo-split-badge-before"
                className="pointer-events-none absolute left-2 top-2 rounded-full border border-white/25 bg-[var(--bg-canvas)]/85 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--text-primary)] shadow-sm backdrop-blur-[2px]"
              >
                原本
              </div>
              <div
                data-testid="photo-split-badge-after"
                className={`pointer-events-none absolute rounded-full border border-[var(--accent-focus)]/50 bg-[var(--bg-canvas)]/85 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--text-primary)] shadow-sm backdrop-blur-[2px] ${
                  effectiveSplitMode === "horizontal" ? "bottom-2 left-2" : "right-2 top-2"
                }`}
              >
                調整後
              </div>

              {/* Draggable Split Curtain Divider & Handle */}
              <div
                role="slider"
                tabIndex={0}
                data-testid="photo-split-divider"
                data-split-mode={effectiveSplitMode}
                data-viewport-control="true"
                aria-label="前後比較スプリット位置"
                aria-orientation={effectiveSplitMode === "horizontal" ? "vertical" : "horizontal"}
                aria-valuemin={Math.round(MIN_SPLIT_POSITION * 100)}
                aria-valuemax={Math.round(MAX_SPLIT_POSITION * 100)}
                aria-valuenow={Math.round(splitPosition * 100)}
                onPointerDown={beginSplitDrag}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  photoCompareEyedropperActions.resetSplitPosition();
                }}
                onKeyDown={handleSplitKeyDown}
                title={
                  effectiveSplitMode === "horizontal"
                    ? "上下にドラッグして原本・調整後を比較（ダブルクリックで中央へ戻す）"
                    : "左右にドラッグして原本・調整後を比較（ダブルクリックで中央へ戻す）"
                }
                className={
                  effectiveSplitMode === "horizontal"
                    ? "pointer-events-auto absolute left-0 right-0 z-20 -mt-2.5 flex h-5 cursor-ns-resize items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-focus)]"
                    : "pointer-events-auto absolute bottom-0 top-0 z-20 -ml-2.5 flex w-5 cursor-ew-resize items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-focus)]"
                }
                style={
                  effectiveSplitMode === "horizontal"
                    ? { top: `${splitPosition * 100}%` }
                    : { left: `${splitPosition * 100}%` }
                }
              >
                <span
                  className={
                    effectiveSplitMode === "horizontal"
                      ? "h-[2px] w-full bg-white/95 shadow-[0_0_3px_rgba(0,0,0,0.9)]"
                      : "h-full w-[2px] bg-white/95 shadow-[0_0_3px_rgba(0,0,0,0.9)]"
                  }
                />
                <span className="absolute flex h-7 w-7 items-center justify-center rounded-full border border-white/50 bg-[var(--bg-panel)]/95 text-[var(--text-primary)] shadow-md">
                  {effectiveSplitMode === "horizontal" ? (
                    <ChevronsUpDown className="h-3.5 w-3.5" strokeWidth={1.8} />
                  ) : (
                    <ChevronsLeftRight className="h-3.5 w-3.5" strokeWidth={1.8} />
                  )}
                </span>
              </div>
            </div>
          )}

          {/* Armed Tone Eyedropper HUD Banner */}
          {activeToneEyedropper && (
            <div
              data-testid="tone-eyedropper-armed-hud"
              data-viewport-control="true"
              className="absolute left-1/2 top-2 z-30 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--bg-canvas)]/95 px-2.5 py-1 text-[10px] font-medium text-[var(--tone-cyan-fg)] shadow-md"
            >
              <Pipette className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
              <span>{getToneEyedropperOption(activeToneEyedropper).hint}</span>
              <button
                type="button"
                data-testid="tone-eyedropper-hud-cancel"
                onClick={() => photoCompareEyedropperActions.disarmEyedropper()}
                className="ml-1 rounded-[2px] border border-white/20 px-1 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                Esc
              </button>
            </div>
          )}

          {/* Transient Tone Eyedropper Status Toast */}
          {!activeToneEyedropper && compareEyedropperState.statusToast && (
            <div
              role="status"
              data-testid="tone-eyedropper-toast"
              data-viewport-control="true"
              className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--bg-panel)]/95 px-2.5 py-1 text-[10px] font-medium text-[var(--text-primary)] shadow-lg"
            >
              <Pipette className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
              <span>{compareEyedropperState.statusToast}</span>
              {compareEyedropperState.lastSample && (
                <button
                  type="button"
                  data-testid="tone-eyedropper-toast-undo"
                  onClick={() =>
                    undoLastToneEyedropperSample({
                      setLevels: (next, targetProjectId) =>
                        photoProActions.setLevels(next, targetProjectId),
                      applyMasterAdjustment: (next) => studio.applyMasterAdjustment(next),
                    })
                  }
                  className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>元に戻す</span>
                </button>
              )}
            </div>
          )}

          {/* Non-Destructive Composition & Safe-Zone SVG Overlay (matches zoom/pan, never baked into exports) */}
          <SafeZoneOverlay
            width={project.canvas.width}
            height={project.canvas.height}
            activeGuides={effectiveActiveSafeGuides}
            opacity={safeZoneState.opacity}
            visible={isSafeZoneVisible}
            showLabels={safeZoneState.showLabels}
            className="z-[15]"
          />

          {/* Non-Destructive Screentone Halftone & Speedline Overlay (z-17, beneath perspective ruler) */}
          <ScreentoneOverlay
            key={`screentone-${projectId ?? "none"}`}
            projectId={projectId}
            data={screentoneSnapshot.data}
            canvasWidth={project.canvas.width}
            canvasHeight={project.canvas.height}
            disabled={!project}
            onCommitCenter={(layerId, center) => {
              screentoneActions.updateLayer(projectId, layerId, (prev) => ({
                ...prev,
                speedline: { ...prev.speedline, center },
              }));
            }}
          />

          {/* Non-Destructive 1/2/3-Point Perspective, Symmetry & Manga Frame Ruler Overlay */}
          <PerspectiveRulerOverlay
            key={projectId ?? "none"}
            projectId={projectId}
            settings={perspectiveRulerSnapshot.data.settings}
            canvasWidth={project.canvas.width}
            canvasHeight={project.canvas.height}
            activeStrokePoints={
              activeStroke && activeStroke.points.length > 0
                ? activeStroke.points.map((pt) => ({
                    x: pt.x / Math.max(1, project.canvas.width),
                    y: pt.y / Math.max(1, project.canvas.height),
                  }))
                : null
            }
            disabled={!project}
            onCommitSettings={(next) => {
              perspectiveRulerActions.updateSettings(projectId, () => next);
            }}
          />

          {/* Interactive / Passive Crop Frame Overlay */}
          {cropOverlayStyle && activeCropBox && (
            <div
              className={`absolute inset-0 z-20 ${
                activeTool === "crop" ? "pointer-events-auto" : "pointer-events-none"
              }`}
            >
              <div
                className="absolute border border-[var(--accent-focus)]"
                style={{
                  left: `${cropOverlayStyle.leftPct}%`,
                  top: `${cropOverlayStyle.topPct}%`,
                  width: `${cropOverlayStyle.widthPct}%`,
                  height: `${cropOverlayStyle.heightPct}%`,
                  boxShadow: "0 0 0 9999px rgba(20, 21, 24, 0.56)",
                }}
              >
                {activeTool === "crop" && (
                  <button
                    type="button"
                    aria-label="クロップ範囲をドラッグ移動"
                    onMouseDown={(e) => beginCropHandleDrag(e, "move")}
                    className="absolute inset-0 cursor-move border-0 bg-transparent p-0"
                  />
                )}
                {/* Rule of thirds */}
                <div className="pointer-events-none absolute inset-y-0 left-1/3 w-[1px] bg-white/35" />
                <div className="pointer-events-none absolute inset-y-0 left-2/3 w-[1px] bg-white/35" />
                <div className="pointer-events-none absolute inset-x-0 top-1/3 h-[1px] bg-white/35" />
                <div className="pointer-events-none absolute inset-x-0 top-2/3 h-[1px] bg-white/35" />

                {activeTool === "crop" ? (
                  <>
                    {/* 4 Corner + 4 Edge Draggable Handles */}
                    {CROP_HANDLES.map((handle) => (
                      <button
                        key={handle.id}
                        type="button"
                        data-crop-handle={handle.id}
                        data-viewport-control="true"
                        aria-label={handle.label}
                        onMouseDown={(e) => beginCropHandleDrag(e, handle.id)}
                        className={`absolute p-0 ${handle.className}`}
                      />
                    ))}

                    {/* Live Crop Coordinates & Action Bar */}
                    <div
                      role="toolbar"
                      aria-label="クロップ確定バー"
                      data-viewport-control="true"
                      className="absolute -bottom-8 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] shadow"
                    >
                      <span className="text-[var(--text-secondary)] tabular-nums">
                        X:{activeCropBox.x} Y:{activeCropBox.y} · {activeCropBox.width}×
                        {activeCropBox.height}
                      </span>
                      <button
                        type="button"
                        onClick={confirmCrop}
                        className="flex h-[18px] items-center gap-0.5 rounded-[2px] bg-[var(--accent-focus)] px-1.5 font-medium text-[var(--accent-on-solid)] hover:opacity-90"
                      >
                        <Check className="h-2.5 w-2.5" />
                        <span>確定</span>
                      </button>
                      <button
                        type="button"
                        onClick={cancelCrop}
                        className="flex h-[18px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-2.5 w-2.5" />
                        <span>キャンセル</span>
                      </button>
                      {project.crop && (
                        <button
                          type="button"
                          onClick={() => {
                            void studio.applyCrop(null);
                            cancelCrop();
                          }}
                          className="flex h-[18px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] px-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          <span>解除</span>
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <span className="absolute -left-1 -top-1 h-2.5 w-2.5 border-l-2 border-t-2 border-white" />
                    <span className="absolute -right-1 -top-1 h-2.5 w-2.5 border-r-2 border-t-2 border-white" />
                    <span className="absolute -bottom-1 -left-1 h-2.5 w-2.5 border-b-2 border-l-2 border-white" />
                    <span className="absolute -bottom-1 -right-1 h-2.5 w-2.5 border-b-2 border-r-2 border-white" />
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Drag & Drop File Overlay */}
      {isDragOverFile && (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-[4px] border-2 border-dashed border-[var(--accent-focus)] bg-[var(--bg-canvas)]/80">
          <div className="flex items-center gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5 text-[12px] font-medium text-[var(--text-primary)]">
            <Upload className="h-4 w-4 text-[var(--accent-focus)]" />
            <span>画像または PSD ファイルをドロップしてレイヤー追加</span>
          </div>
        </div>
      )}

      {/* Bottom-Right Status Controls: Collapsible Safe-Zone Toolbar Popover + Compact Zoom Control */}
      <div
        data-viewport-control="true"
        data-testid="photo-viewport-status-controls"
        className="absolute bottom-2.5 right-2.5 z-20 flex flex-col items-end gap-1.5"
      >
        {safeZoneState.toolbarOpen && (
          <div
            data-testid="photo-safe-zone-popover"
            data-viewport-control="true"
            className="max-w-[min(calc(100vw-3rem),640px)]"
          >
            <SafeZoneToolbar
              activeGuides={effectiveActiveSafeGuides}
              opacity={safeZoneState.opacity}
              onToggleGuide={handleToggleSafeZoneGuide}
              onOpacityChange={handleSafeZoneOpacityChange}
              onClearAll={handleClearSafeZoneGuides}
              className="shadow-lg"
            />
          </div>
        )}

        <div className="flex items-center gap-1.5">
          {/* Compact Composition & Safe-Zone Guide Toggle */}
          <div
            data-viewport-control="true"
            className="flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px]"
          >
            {hasActiveSafeGuides && (
              <button
                type="button"
                data-testid="photo-safe-zone-visibility-toggle"
                data-viewport-control="true"
                onClick={handleToggleSafeZoneVisibility}
                aria-pressed={isSafeZoneVisible}
                aria-label={
                  isSafeZoneVisible
                    ? "構図・安全域ガイドを一時非表示"
                    : "構図・安全域ガイドを再表示"
                }
                title={isSafeZoneVisible ? "ガイドを一時非表示" : "ガイドを再表示"}
                className={`flex h-full w-6 items-center justify-center border-r border-[var(--border-subtle)] transition-colors ${
                  isSafeZoneVisible
                    ? "text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {isSafeZoneVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              </button>
            )}
            <button
              type="button"
              data-testid="photo-safe-zone-toggle"
              data-viewport-control="true"
              onClick={handleToggleSafeZoneToolbar}
              aria-expanded={safeZoneState.toolbarOpen}
              aria-pressed={safeZoneState.toolbarOpen || isSafeZoneVisible}
              title="構図ガイド・放送安全域・SNS UI 被り禁止領域ツールバーを開閉"
              className={`flex h-full items-center gap-1 px-2 text-[10px] transition-colors ${
                safeZoneState.toolbarOpen || isSafeZoneVisible
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Grid2x2 className="h-3 w-3" />
              <span className="hidden sm:inline">構図・安全枠</span>
              {hasActiveSafeGuides && (
                <span
                  data-testid="photo-safe-zone-count"
                  className="rounded-[2px] bg-[var(--accent-tint)] px-1 font-timecode text-[10px] font-semibold text-[var(--tone-blue-fg)]"
                >
                  {effectiveActiveSafeGuides.length}
                </span>
              )}
            </button>
          </div>

          {/* Bottom-Right Compact Zoom Control (10% - 800%) */}
          <div
            data-viewport-control="true"
            className="flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px] tabular-nums"
          >
            <button
              type="button"
              onClick={() => applyViewportZoom(stepViewportZoom(effectiveZoom, "out"))}
              title="縮小 (-)"
              aria-label="ズーム縮小"
              className="flex h-full w-6 items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Minus className="h-3 w-3" />
            </button>
            <select
              aria-label="ズーム倍率"
              data-testid="photo-zoom-select"
              value={studio.fitMode ? "fit" : String(effectiveZoom)}
              onChange={(e) => {
                if (e.target.value === "fit") {
                  resetToFit();
                } else {
                  applyViewportZoom(Number(e.target.value));
                }
              }}
              className="h-full min-w-[78px] border-x border-[var(--border-subtle)] bg-[var(--select-bg)] pl-1.5 text-[11px] text-[var(--select-fg)] outline-none"
            >
              <option value="fit">Fit ({Math.round(effectiveScale * 100)}%)</option>
              {!studio.fitMode && !hasExactZoomPreset && (
                <option value={String(effectiveZoom)}>{Math.round(effectiveZoom * 100)}%</option>
              )}
              {VIEWPORT_ZOOM_PRESETS.map((z) => (
                <option key={z} value={String(z)}>
                  {Math.round(z * 100)}%
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => applyViewportZoom(stepViewportZoom(effectiveZoom, "in"))}
              title="拡大 (+)"
              aria-label="ズーム拡大"
              className="flex h-full w-6 items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={resetToFit}
              title="画面にフィット (Cmd/Ctrl+0 / ダブルクリック)"
              className="flex h-full items-center gap-1 border-l border-[var(--border-subtle)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Maximize2 className="h-3 w-3" />
              <span>Fit</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
