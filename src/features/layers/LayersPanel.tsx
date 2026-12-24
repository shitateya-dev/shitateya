import {
  ArrowDown,
  ArrowUp,
  Brush,
  ChevronDown,
  ChevronRight,
  Contrast,
  Copy,
  Eye,
  EyeOff,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Image as ImageIcon,
  Lock,
  Plus,
  Search,
  Shapes,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Unlock,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isSvgVectorPath, isSvgzPath } from "../../app/studioTypes";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  BlendModeDto,
  LayerDto_Serialize,
  LayerTransformDto,
  ShapeLayerSpecDto_Serialize,
  TextLayerSpecDto_Serialize,
} from "../../generated/bindings";
import {
  BLEND_MODE_GROUPS,
  type ProBlendModeId,
  resolveBlendMode,
} from "../inspector/blendModeCatalog";
import { handlePhotoLayerShortcutKeyDown } from "../photo/PhotoToolBar";
import {
  executeAddShapeLayer,
  executeAddTextLayer,
  executeDuplicateLayer,
  executeRemoveLayer,
  executeRenameLayer,
  executeSetLayerTransform,
} from "../photo/photoLayerCommands";
import {
  clampLayerContextMenuPosition,
  computeLayerSoloToggle,
  DEFAULT_LAYER_MASK_DISPLAY_STATE,
  type LayerSoloSnapshot,
} from "../photo/photoLayerMaskEngine";
import {
  countEnabledStylesForLayer,
  hasActiveStyleForLayer,
  photoProActions,
  resolveEffectiveLayerEffects,
  useEffectivePhotoProject,
  usePhotoProState,
  useSyncPendingLayerAttachment,
} from "../photo/photoProStore";
import type { BrushStrokeRecord } from "../photo/selectionGeometry";
import { LayerCompsPanel } from "./LayerCompsPanel";
import {
  applyLayerCompPlan,
  countLayerCompDiffs,
  type LayerComp,
  type LayerCompApplyPlan,
  type LayerCompMutationTarget,
  loadLayerComps,
  saveLayerComps,
} from "./layerCompsEngine";
import {
  buildLayerHierarchyDisplayItems,
  type LayerGroupRecord,
  layerGroupActions,
  useLayerGroupState,
} from "./layerGroupStore";
import { computeReorderedLayerIds, type LayerDropEdge } from "./layerOrder";

export type LayerFilterKind = "all" | "image" | "text" | "shape" | "adjustment";

export const LAYER_FILTER_OPTIONS: readonly { id: LayerFilterKind; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "image", label: "画像" },
  { id: "text", label: "テキスト" },
  { id: "shape", label: "シェイプ" },
  { id: "adjustment", label: "調整" },
];

const LAYER_KIND_SEARCH_KEYWORDS: Record<Exclude<LayerFilterKind, "all">, string> = {
  image: "画像 image photo",
  text: "テキスト 文字 text",
  shape: "シェイプ 図形 shape solid_fill",
  adjustment: "調整 色調 adjustment",
};

export interface LayerStrokeCounts {
  paintCount: number;
  maskCount: number;
  totalCount: number;
}

export function isSvgVectorLayer(layer: LayerDto_Serialize | null | undefined): boolean {
  return Boolean(layer && layer.kind === "image" && isSvgVectorPath(layer.sourcePath));
}

export function classifyLayerFilterKind(
  layer: LayerDto_Serialize,
): Exclude<LayerFilterKind, "all"> {
  if (layer.shapeSpec || layer.kind === "solid_fill") {
    return "shape";
  }
  if (layer.kind === "text" || layer.textSpec) {
    return "text";
  }
  if (layer.kind === "adjustment") {
    return "adjustment";
  }
  return "image";
}

export function filterLayersForPanel(
  layers: readonly LayerDto_Serialize[],
  query: string,
  kindFilter: LayerFilterKind,
  blendModeOverrides: Readonly<Record<string, LayerBlendModeOverride | ProBlendModeId>> = {},
): LayerDto_Serialize[] {
  const normalizedQuery = query.trim().toLowerCase();
  return layers.filter((layer) => {
    const classified = classifyLayerFilterKind(layer);
    if (kindFilter !== "all" && classified !== kindFilter) {
      return false;
    }
    if (!normalizedQuery) return true;
    const isVector = isSvgVectorLayer(layer);
    if (normalizedQuery === "svg" && !isVector && isSvgzPath(layer.sourcePath)) {
      return false;
    }
    const effectiveMode = resolveLayerEffectiveBlendMode(layer, blendModeOverrides);
    const blendDef = resolveBlendMode(effectiveMode);
    const haystack = [
      layer.name,
      layer.blendMode,
      effectiveMode,
      blendDef.label,
      blendDef.englishLabel,
      layer.textSpec?.text ?? "",
      LAYER_KIND_SEARCH_KEYWORDS[classified],
      isVector ? "svg ベクター vector" : "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export function countLayerBrushAndMaskStrokes(
  layer: LayerDto_Serialize,
  localStrokes: readonly BrushStrokeRecord[] = [],
  includeLocalStrokes = false,
): LayerStrokeCounts {
  const seenIds = new Set<string>();
  let paintCount = 0;
  let maskCount = 0;

  for (const stroke of layer.brushStrokes ?? []) {
    if (seenIds.has(stroke.id)) continue;
    seenIds.add(stroke.id);
    if (stroke.mode === "paint") {
      paintCount += 1;
    } else if (stroke.mode === "mask_hide" || stroke.mode === "mask_reveal") {
      maskCount += 1;
    }
  }

  for (const stroke of localStrokes) {
    const belongsToLayer = stroke.layerId ? stroke.layerId === layer.id : includeLocalStrokes;
    if (!belongsToLayer) continue;
    if (seenIds.has(stroke.id)) continue;
    seenIds.add(stroke.id);
    if (stroke.mode === "brush") {
      paintCount += 1;
    } else if (stroke.mode === "mask_hide" || stroke.mode === "mask_reveal") {
      maskCount += 1;
    }
  }

  return {
    paintCount,
    maskCount,
    totalCount: paintCount + maskCount,
  };
}

const DESKTOP_MEDIA_URI_RE = /^shitateya-media:/i;

function isUsableThumbnailUrlForRuntime(
  url: string | null | undefined,
  clientMode?: StudioStateController["clientMode"],
): url is string {
  if (!url) return false;
  if (DESKTOP_MEDIA_URI_RE.test(url.trim())) {
    return clientMode === "tauri";
  }
  return true;
}

export function resolveLayerThumbnailUrl(
  layer: LayerDto_Serialize,
  studio: Pick<StudioStateController, "mediaThumbUrls" | "loadedImages" | "mediaAssets"> &
    Partial<Pick<StudioStateController, "clientMode">>,
): string | null {
  if (!layer.sourcePath) return null;
  const fromThumbMap = studio.mediaThumbUrls.get(layer.sourcePath);
  if (isUsableThumbnailUrlForRuntime(fromThumbMap, studio.clientMode)) return fromThumbMap;
  const loadedSrc = studio.loadedImages.get(layer.sourcePath)?.src;
  if (isUsableThumbnailUrlForRuntime(loadedSrc, studio.clientMode)) return loadedSrc;
  const matchedAsset = studio.mediaAssets.find((asset) => asset.path === layer.sourcePath);
  if (isUsableThumbnailUrlForRuntime(matchedAsset?.thumbnailUri, studio.clientMode)) {
    return matchedAsset.thumbnailUri;
  }
  return null;
}

export function resolveLayerColorChipHex(layer: LayerDto_Serialize): string | null {
  if (layer.shapeSpec?.fillHex) return layer.shapeSpec.fillHex;
  if (layer.textSpec?.colorHex) return layer.textSpec.colorHex;
  if (layer.fillHex) return layer.fillHex;
  if (layer.kind === "solid_fill") return "#4b8df8";
  return null;
}

export const BACKEND_SUPPORTED_BLEND_MODES: readonly BlendModeDto[] = [
  "normal",
  "darken",
  "multiply",
  "color_burn",
  "linear_burn",
  "lighten",
  "screen",
  "color_dodge",
  "linear_dodge",
  "overlay",
  "soft_light",
  "hard_light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
];

const BACKEND_SUPPORTED_BLEND_MODE_SET = new Set<string>(BACKEND_SUPPORTED_BLEND_MODES);

export function isBackendBlendMode(mode: string): mode is BlendModeDto {
  return BACKEND_SUPPORTED_BLEND_MODE_SET.has(mode);
}

function hasNativeBackendBlendMode(mode: ProBlendModeId | string): boolean {
  return mode === "add" || isBackendBlendMode(mode);
}

/**
 * Maps any of the 17 ProBlendModeId entries (or PSD key/alias) to its native BlendModeDto.
 */
export function toBackendBlendModeDto(mode: ProBlendModeId | string): BlendModeDto {
  const normalized = mode.trim().toLowerCase();
  if (normalized === "linear_burn" || normalized === "linear-burn" || mode === "lbrn") {
    return "linear_burn";
  }
  const resolved = resolveBlendMode(mode).id;
  if (resolved === "add") {
    return "linear_dodge";
  }
  if (isBackendBlendMode(resolved)) {
    return resolved;
  }
  return "normal";
}

export interface LayerBlendModeOverride {
  mode: ProBlendModeId;
  baseBackendMode: BlendModeDto;
  syncedBackendMode: BlendModeDto;
}

export function resolveLayerEffectiveBlendMode(
  layer: Pick<LayerDto_Serialize, "id" | "blendMode"> | null | undefined,
  overrides: Readonly<Record<string, LayerBlendModeOverride | ProBlendModeId>> = {},
): ProBlendModeId {
  if (!layer) return "normal";
  const override = overrides[layer.id];
  if (override) {
    if (typeof override === "string") {
      return resolveBlendMode(override).id;
    }
    if (
      layer.blendMode === override.syncedBackendMode ||
      layer.blendMode === override.baseBackendMode
    ) {
      return override.mode;
    }
  }
  return resolveBlendMode(layer.blendMode).id;
}

export interface LayerBlendModeChangeResult {
  mode: ProBlendModeId;
  backendBlendMode: BlendModeDto;
  usedFallback: boolean;
  override: LayerBlendModeOverride;
}

export async function executeLayerBlendModeChange(
  studio: Pick<StudioStateController, "updateLayer">,
  layer: Pick<LayerDto_Serialize, "id" | "blendMode" | "locked">,
  rawMode: ProBlendModeId | string,
  options?: {
    onBlendModeChange?: (
      layerId: string,
      mode: ProBlendModeId,
      backendFallback: BlendModeDto,
    ) => void | Promise<void>;
  },
): Promise<LayerBlendModeChangeResult | null> {
  if (layer.locked) return null;
  const mode = resolveBlendMode(rawMode).id;
  const backendBlendMode = toBackendBlendModeDto(mode);
  const usedFallback = !hasNativeBackendBlendMode(mode);
  const override: LayerBlendModeOverride = {
    mode,
    baseBackendMode: layer.blendMode,
    syncedBackendMode: backendBlendMode,
  };

  try {
    await options?.onBlendModeChange?.(layer.id, mode, backendBlendMode);
  } catch {
    // Keep UI responsive even if host observer fails
  }

  try {
    await studio.updateLayer(layer.id, { blendMode: backendBlendMode });
  } catch {
    // Preserve selected extended mode in local UI state without crashing
  }

  return {
    mode,
    backendBlendMode,
    usedFallback,
    override,
  };
}

export async function executeLayerCompSwitch(
  studio: StudioStateController,
  comp: LayerComp,
  currentLayers: readonly LayerDto_Serialize[],
  callbacks?: Omit<LayerCompMutationTarget, "onSetBlendMode">,
): Promise<LayerCompApplyPlan> {
  return applyLayerCompPlan(comp, currentLayers, {
    onToggleVisibility: async (layerId, visible) => {
      await callbacks?.onToggleVisibility?.(layerId, visible);
      await studio.updateLayer(layerId, { visible });
    },
    onSetOpacity: async (layerId, opacity) => {
      await callbacks?.onSetOpacity?.(layerId, opacity);
      await studio.updateLayer(layerId, { opacity });
    },
    onSetBlendMode: async (layerId, blendMode) => {
      await studio.updateLayer(layerId, { blendMode });
    },
    onUpdateTransform: async (layerId, transform) => {
      const targetLayer = currentLayers.find((item) => item.id === layerId);
      if (!targetLayer) return;
      await executeSetLayerTransform(studio, targetLayer, transform, callbacks?.onUpdateTransform);
    },
    onApplyLayerComp: callbacks?.onApplyLayerComp,
  });
}

export type LayersPanelTab = "layers" | "comps";

export interface LayersPanelProps {
  studio: StudioStateController;
  initialPanelTab?: LayersPanelTab;
  initialActiveCompId?: string | null;
  initialFilterOpen?: boolean;
  initialSearchQuery?: string;
  initialKindFilter?: LayerFilterKind;
  initialBlendModeOverrides?: Record<string, ProBlendModeId>;
  onBlendModeChange?: (
    layerId: string,
    mode: ProBlendModeId,
    backendFallback: BlendModeDto,
  ) => void | Promise<void>;
  onReorderLayers?: (orderedLayerIds: string[]) => void | Promise<void>;
  onDuplicateLayer?: (layerId: string) => void | Promise<void>;
  onRemoveLayer?: (layerId: string) => void | Promise<void>;
  onAddTextLayer?: (name: string, spec: TextLayerSpecDto_Serialize) => void | Promise<void>;
  onAddShapeLayer?: (name: string, spec: ShapeLayerSpecDto_Serialize) => void | Promise<void>;
  onToggleVisibility?: (layerId: string, visible: boolean) => void | Promise<void>;
  onSetOpacity?: (layerId: string, opacity: number) => void | Promise<void>;
  onUpdateTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onApplyLayerComp?: (comp: LayerComp, plan: LayerCompApplyPlan) => void | Promise<void>;
}

export const MAX_LAYER_NAME_LENGTH = 80;

function hasControlCharacter(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export type LayerNameValidationResult =
  { ok: true; value: string } | { ok: false; message: string };

export function validateLayerEntityName(
  raw: string,
  entityLabel: "レイヤー名" | "グループ名",
): LayerNameValidationResult {
  if (hasControlCharacter(raw)) {
    return { ok: false, message: `${entityLabel}に制御文字は使用できません` };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `${entityLabel}を入力してください（空白のみは保存できません）` };
  }
  if (trimmed.length > MAX_LAYER_NAME_LENGTH) {
    return {
      ok: false,
      message: `${entityLabel}は${MAX_LAYER_NAME_LENGTH}文字以内で入力してください`,
    };
  }
  return { ok: true, value: trimmed };
}

function formatLayerErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return `${fallback}: ${err.message}`;
  }
  return fallback;
}

function LayerKindIcon({ layer }: { layer: LayerDto_Serialize }) {
  if (layer.shapeSpec) {
    return <Shapes className="h-3.5 w-3.5 text-[var(--tone-cyan-fg)]" strokeWidth={1.6} />;
  }
  switch (layer.kind) {
    case "text":
      return <Type className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" strokeWidth={1.6} />;
    case "adjustment":
      return (
        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent-focus)]" strokeWidth={1.6} />
      );
    case "solid_fill":
      return <Square className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />;
    default:
      return <ImageIcon className="h-3.5 w-3.5 text-[var(--tone-purple-icon)]" strokeWidth={1.6} />;
  }
}

function LayerThumbnailPreview({
  layer,
  thumbnailUrl,
}: {
  layer: LayerDto_Serialize;
  thumbnailUrl: string | null;
}) {
  const colorChipHex = resolveLayerColorChipHex(layer);

  if (thumbnailUrl && classifyLayerFilterKind(layer) === "image") {
    return (
      <div
        data-layer-thumbnail={layer.id}
        title={
          isSvgVectorLayer(layer)
            ? "SVG ベクター（拡大・縮小・回転しても劣化せず非破壊再描画）"
            : undefined
        }
        className="checkerboard-bg relative flex h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-default)]"
      >
        <img src={thumbnailUrl} alt="" className="h-full w-full object-cover" />
      </div>
    );
  }

  if (layer.shapeSpec) {
    const fillHex = layer.shapeSpec.fillHex || "#4b8df8";
    const strokeHex = layer.shapeSpec.strokeHex || "#e6e8ec";
    const isEllipse = layer.shapeSpec.kind === "ellipse";
    const isRounded = layer.shapeSpec.kind === "rounded_rect";
    const isLine = layer.shapeSpec.kind === "line";

    return (
      <div
        data-layer-thumbnail={layer.id}
        data-layer-color-chip={fillHex}
        title={`シェイプ色 ${fillHex}`}
        className="checkerboard-bg relative flex h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-default)]"
      >
        {isLine ? (
          <span
            className="block h-[2px] w-4 -rotate-45 rounded-full"
            style={{ backgroundColor: strokeHex }}
          />
        ) : (
          <span
            className={`block h-3.5 w-3.5 border ${
              isEllipse ? "rounded-full" : isRounded ? "rounded-[3px]" : "rounded-[1px]"
            }`}
            style={{ backgroundColor: fillHex, borderColor: strokeHex }}
          />
        )}
      </div>
    );
  }

  if (layer.kind === "text" || layer.textSpec) {
    const textColor = colorChipHex ?? "var(--tone-amber-fg)";
    return (
      <div
        data-layer-thumbnail={layer.id}
        data-layer-color-chip={colorChipHex ?? undefined}
        title={`テキスト色 ${textColor}`}
        className="checkerboard-bg relative flex h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-default)]"
      >
        <span className="text-[12px] font-bold leading-none" style={{ color: textColor }}>
          T
        </span>
        <span
          aria-hidden="true"
          className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full border border-[var(--bg-canvas)]"
          style={{ backgroundColor: textColor }}
        />
      </div>
    );
  }

  if (layer.kind === "solid_fill" && colorChipHex) {
    return (
      <div
        data-layer-thumbnail={layer.id}
        data-layer-color-chip={colorChipHex}
        title={`塗りつぶし色 ${colorChipHex}`}
        className="checkerboard-bg relative flex h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-default)]"
      >
        <span
          className="block h-3.5 w-3.5 rounded-[2px] border border-[var(--border-default)]"
          style={{ backgroundColor: colorChipHex }}
        />
      </div>
    );
  }

  if (layer.kind === "adjustment") {
    return (
      <div
        data-layer-thumbnail={layer.id}
        className="relative flex h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent-focus)]" strokeWidth={1.6} />
      </div>
    );
  }

  return (
    <div
      data-layer-thumbnail={layer.id}
      className="checkerboard-bg flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)]"
    >
      <LayerKindIcon layer={layer} />
    </div>
  );
}

export function LayersPanel({
  studio,
  initialPanelTab = "layers",
  initialActiveCompId = null,
  initialFilterOpen = false,
  initialSearchQuery = "",
  initialKindFilter = "all",
  initialBlendModeOverrides,
  onBlendModeChange,
  onReorderLayers,
  onDuplicateLayer,
  onRemoveLayer,
  onAddTextLayer,
  onAddShapeLayer,
  onToggleVisibility,
  onSetOpacity,
  onUpdateTransform,
  onApplyLayerComp,
}: LayersPanelProps) {
  const proState = usePhotoProState();
  useSyncPendingLayerAttachment(studio.project);

  const psdInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const groupRenameInputRef = useRef<HTMLInputElement>(null);
  const suppressLayerBlurRef = useRef(false);
  const suppressGroupBlurRef = useRef(false);
  const renameCommitLockRef = useRef(false);
  const groupRenameCommitLockRef = useRef(false);
  const draftNameRef = useRef("");
  const draftGroupNameRef = useRef("");
  const searchQueryRef = useRef(initialSearchQuery);
  const actionBusyRef = useRef(false);
  const psdBusyRef = useRef(false);
  const opTokenRef = useRef(0);
  const mountedRef = useRef(true);

  const [activePanelTab, setActivePanelTab] = useState<LayersPanelTab>(initialPanelTab);
  const [filterBarOpen, setFilterBarOpen] = useState(
    initialFilterOpen || initialSearchQuery.trim().length > 0 || initialKindFilter !== "all",
  );
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [searchFocused, setSearchFocused] = useState(false);
  const [kindFilter, setKindFilter] = useState<LayerFilterKind>(initialKindFilter);
  const [blendModeOverrides, setBlendModeOverrides] = useState<
    Record<string, LayerBlendModeOverride | ProBlendModeId>
  >(() => ({ ...(initialBlendModeOverrides ?? {}) }));
  const [draggingLayerId, setDraggingLayerId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    targetId: string;
    edge: LayerDropEdge;
  } | null>(null);
  const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [draftGroupName, setDraftGroupName] = useState("");
  const [pendingStepMove, setPendingStepMove] = useState<{
    layerId: string;
    targetIndex: number;
  } | null>(null);
  const [soloState, setSoloState] = useState<LayerSoloSnapshot | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    layerId: string;
    x: number;
    y: number;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [psdBusy, setPsdBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "alert" | "status";
    message: string;
  } | null>(null);
  const lastStepRevisionRef = useRef<number | null>(null);

  const project = useEffectivePhotoProject(studio.project, proState);
  const projectId = project?.id ?? null;
  const [layerComps, setLayerComps] = useState<LayerComp[]>(() => loadLayerComps(projectId));
  const [activeCompId, setActiveCompId] = useState<string | null>(initialActiveCompId);
  const loadedCompProjectIdRef = useRef<string | null>(projectId);
  const layerGroupState = useLayerGroupState(project?.id);
  const layers = project?.layers ?? [];
  const layersRef = useRef(layers);
  layersRef.current = layers;
  searchQueryRef.current = searchQuery;

  const setAlert = useCallback((message: string) => {
    if (!mountedRef.current) return;
    setFeedback({ kind: "alert", message });
  }, []);

  const setStatus = useCallback((message: string) => {
    if (!mountedRef.current) return;
    setFeedback({ kind: "status", message });
  }, []);

  const clearDragState = useCallback(() => {
    setDraggingLayerId(null);
    setDropIndicator(null);
    setDropTargetGroupId(null);
  }, []);

  const runGuardedLayerOp = useCallback(
    async (
      errorFallback: string,
      fn: () => Promise<unknown> | unknown,
      options?: { successMessage?: string; onError?: () => void },
    ): Promise<boolean> => {
      if (actionBusyRef.current) return false;
      const startToken = opTokenRef.current;
      actionBusyRef.current = true;
      setActionBusy(true);
      setFeedback(null);
      try {
        const result = await fn();
        if (mountedRef.current && startToken === opTokenRef.current) {
          if (result === false) {
            options?.onError?.();
            setFeedback({ kind: "alert", message: errorFallback });
            return false;
          }
          if (options?.successMessage) {
            setFeedback({ kind: "status", message: options.successMessage });
          }
        }
        return true;
      } catch (err) {
        if (mountedRef.current && startToken === opTokenRef.current) {
          options?.onError?.();
          setFeedback({ kind: "alert", message: formatLayerErrorMessage(err, errorFallback) });
        }
        return false;
      } finally {
        if (startToken === opTokenRef.current) {
          actionBusyRef.current = false;
          if (mountedRef.current) {
            setActionBusy(false);
          }
        }
      }
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opTokenRef.current += 1;
      actionBusyRef.current = false;
      psdBusyRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (loadedCompProjectIdRef.current === projectId) return;
    loadedCompProjectIdRef.current = projectId;
    opTokenRef.current += 1;
    actionBusyRef.current = false;
    psdBusyRef.current = false;
    const loaded = loadLayerComps(projectId);
    setLayerComps(loaded);
    setActiveCompId((prev) => (prev && loaded.some((item) => item.id === prev) ? prev : null));
    setSoloState(null);
    setContextMenu(null);
    setEditingLayerId(null);
    setDraftName("");
    draftNameRef.current = "";
    setEditingGroupId(null);
    setDraftGroupName("");
    draftGroupNameRef.current = "";
    setPendingStepMove(null);
    lastStepRevisionRef.current = null;
    clearDragState();
    setActionBusy(false);
    setPsdBusy(false);
    setFeedback(null);
    setSearchFocused(false);
    suppressLayerBlurRef.current = false;
    suppressGroupBlurRef.current = false;
    renameCommitLockRef.current = false;
    groupRenameCommitLockRef.current = false;
  }, [projectId, clearDragState]);

  // Clear stale editing/drag/menu/pendingStepMove state if target layer is removed or locked
  useEffect(() => {
    if (editingLayerId) {
      const target = layers.find((l) => l.id === editingLayerId);
      if (!target || target.locked) {
        suppressLayerBlurRef.current = true;
        setEditingLayerId(null);
        setDraftName("");
        draftNameRef.current = "";
      }
    }
    if (draggingLayerId) {
      const target = layers.find((l) => l.id === draggingLayerId);
      if (!target || target.locked) {
        clearDragState();
      }
    }
    if (pendingStepMove) {
      const target = layers.find((l) => l.id === pendingStepMove.layerId);
      if (!target || target.locked) {
        setPendingStepMove(null);
        lastStepRevisionRef.current = null;
      }
    }
    if (contextMenu) {
      const target = layers.find((l) => l.id === contextMenu.layerId);
      if (!target) {
        setContextMenu(null);
      }
    }
  }, [layers, editingLayerId, draggingLayerId, pendingStepMove, contextMenu, clearDragState]);

  useEffect(() => {
    if (!editingGroupId) return;
    const exists = layerGroupState.groups.some((g) => g.id === editingGroupId);
    if (!exists) {
      suppressGroupBlurRef.current = true;
      setEditingGroupId(null);
      setDraftGroupName("");
      draftGroupNameRef.current = "";
    }
  }, [layerGroupState.groups, editingGroupId]);

  const handleToggleSoloLayer = useCallback(
    async (targetLayerId: string) => {
      const prevSolo = soloState;
      const result = computeLayerSoloToggle(layersRef.current, targetLayerId, prevSolo);
      await runGuardedLayerOp(
        "単独表示の切り替えに失敗しました",
        async () => {
          setSoloState(result.nextSolo);
          for (const update of result.visibilityUpdates) {
            await studio.updateLayer(update.layerId, { visible: update.visible });
          }
        },
        {
          onError: () => {
            setSoloState(prevSolo);
          },
        },
      );
    },
    [soloState, studio, runGuardedLayerOp],
  );

  // Close floating layer context menu via outside click + LIFO Escape stack
  useEffect(() => {
    if (!contextMenu || typeof window === "undefined") return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-testid="layer-context-menu"]')) return;
      setContextMenu(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    const unregisterEscape = registerModalEscapeHandler(() => {
      setContextMenu(null);
    });
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      unregisterEscape();
    };
  }, [contextMenu]);

  // LIFO Escape for inline layer / group rename (never clears draft on window blur)
  useEffect(() => {
    if (!editingLayerId && !editingGroupId) return;
    return registerModalEscapeHandler(() => {
      if (editingLayerId) {
        suppressLayerBlurRef.current = true;
        setEditingLayerId(null);
        setDraftName("");
        draftNameRef.current = "";
      }
      if (editingGroupId) {
        suppressGroupBlurRef.current = true;
        setEditingGroupId(null);
        setDraftGroupName("");
        draftGroupNameRef.current = "";
      }
    });
  }, [editingLayerId, editingGroupId]);

  // LIFO Escape for focused search input (clears query first, then closes filter bar; never clears on blur)
  useEffect(() => {
    if (activePanelTab !== "layers" || !filterBarOpen || !searchFocused) return;
    return registerModalEscapeHandler(() => {
      if (searchQueryRef.current.length > 0) {
        searchQueryRef.current = "";
        setSearchQuery("");
      } else {
        setSearchFocused(false);
        setFilterBarOpen(false);
      }
    });
  }, [activePanelTab, filterBarOpen, searchFocused]);

  // Clear inline edit / search focus / drag state when switching away from Layers tab
  useEffect(() => {
    if (activePanelTab === "layers") return;
    setSearchFocused(false);
    clearDragState();
    if (editingLayerId) {
      suppressLayerBlurRef.current = true;
      setEditingLayerId(null);
      setDraftName("");
      draftNameRef.current = "";
    }
    if (editingGroupId) {
      suppressGroupBlurRef.current = true;
      setEditingGroupId(null);
      setDraftGroupName("");
      draftGroupNameRef.current = "";
    }
  }, [activePanelTab, editingLayerId, editingGroupId, clearDragState]);

  // LIFO Escape + pointercancel + window blur abort for active layer drag
  useEffect(() => {
    if (!draggingLayerId) return;
    const unregisterEscape = registerModalEscapeHandler(() => {
      clearDragState();
    });
    if (typeof window === "undefined") {
      return unregisterEscape;
    }
    const onCancel = () => clearDragState();
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    return () => {
      unregisterEscape();
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
    };
  }, [draggingLayerId, clearDragState]);

  // Register Photoshop-standard Photo layer shortcuts (Ctrl/Cmd+J duplicate, Delete/Backspace remove)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const activeLayer = layers.find((layer) => layer.id === studio.selectedLayerId) ?? null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || actionBusyRef.current) return;
      handlePhotoLayerShortcutKeyDown(event, studio, activeLayer, {
        onDuplicate: () => {
          if (activeLayer) {
            void runGuardedLayerOp("レイヤーの複製に失敗しました", () =>
              executeDuplicateLayer(studio, activeLayer, onDuplicateLayer),
            );
          }
        },
        onDelete: () => {
          if (activeLayer && !activeLayer.locked) {
            void runGuardedLayerOp("レイヤーの削除に失敗しました", () =>
              executeRemoveLayer(studio, activeLayer, onRemoveLayer),
            );
          }
        },
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [layers, studio, onDuplicateLayer, onRemoveLayer, runGuardedLayerOp]);

  const activeComp = useMemo(
    () => layerComps.find((item) => item.id === activeCompId) ?? null,
    [layerComps, activeCompId],
  );
  const activeCompDiffCount = useMemo(
    () => countLayerCompDiffs(activeComp, layers),
    [activeComp, layers],
  );

  const handleChangeLayerComps = (nextComps: LayerComp[]) => {
    setLayerComps(nextComps);
    saveLayerComps(projectId, nextComps);
  };

  const handleCompToggleVisibility = async (layerId: string, visible: boolean) => {
    const startToken = opTokenRef.current;
    try {
      await onToggleVisibility?.(layerId, visible);
      await studio.updateLayer(layerId, { visible });
    } catch (err) {
      if (mountedRef.current && startToken === opTokenRef.current) {
        setAlert(formatLayerErrorMessage(err, "バリエーションの表示切替に失敗しました"));
      }
    }
  };

  const handleCompSetOpacity = async (layerId: string, opacity: number) => {
    const startToken = opTokenRef.current;
    try {
      await onSetOpacity?.(layerId, opacity);
      await studio.updateLayer(layerId, { opacity });
    } catch (err) {
      if (mountedRef.current && startToken === opTokenRef.current) {
        setAlert(formatLayerErrorMessage(err, "バリエーションの不透明度更新に失敗しました"));
      }
    }
  };

  const handleCompSetBlendMode = async (layerId: string, blendMode: BlendModeDto) => {
    const startToken = opTokenRef.current;
    try {
      await studio.updateLayer(layerId, { blendMode });
    } catch (err) {
      if (mountedRef.current && startToken === opTokenRef.current) {
        setAlert(formatLayerErrorMessage(err, "バリエーションのブレンドモード更新に失敗しました"));
      }
    }
  };

  const handleCompUpdateTransform = async (layerId: string, transform: LayerTransformDto) => {
    const targetLayer = layers.find((item) => item.id === layerId);
    if (!targetLayer) return;
    const startToken = opTokenRef.current;
    try {
      await executeSetLayerTransform(studio, targetLayer, transform, onUpdateTransform);
    } catch (err) {
      if (mountedRef.current && startToken === opTokenRef.current) {
        setAlert(formatLayerErrorMessage(err, "バリエーションの変形更新に失敗しました"));
      }
    }
  };
  // Display top-most layer first (Photoshop convention: last in array = top)
  const displayLayers = useMemo(() => layers.slice().reverse(), [layers]);
  const filteredLayers = useMemo(
    () => filterLayersForPanel(displayLayers, searchQuery, kindFilter, blendModeOverrides),
    [displayLayers, searchQuery, kindFilter, blendModeOverrides],
  );
  const isFilterActive = searchQuery.trim().length > 0 || kindFilter !== "all";
  const hierarchyItems = useMemo(
    () =>
      buildLayerHierarchyDisplayItems(filteredLayers, layers, layerGroupState, {
        isFilterActive,
      }),
    [filteredLayers, layers, layerGroupState, isFilterActive],
  );
  const layerNameById = useMemo(
    () => new Map(layers.map((item) => [item.id, item.name])),
    [layers],
  );
  const bottomMostLayerId = layers[0]?.id ?? null;
  const selectedLayer =
    layers.find((item) => item.id === studio.selectedLayerId) ?? layers[layers.length - 1] ?? null;
  const selectedBlendMode = resolveLayerEffectiveBlendMode(selectedLayer, blendModeOverrides);
  const selectedBlendModeDef = resolveBlendMode(selectedBlendMode);
  const selectedBlendUsesFallback = Boolean(
    selectedLayer && !hasNativeBackendBlendMode(selectedBlendMode),
  );
  const selectedBlendFallbackDef = selectedBlendUsesFallback
    ? resolveBlendMode(toBackendBlendModeDto(selectedBlendMode))
    : null;

  useEffect(() => {
    if (editingLayerId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingLayerId]);

  useEffect(() => {
    if (editingGroupId && groupRenameInputRef.current) {
      groupRenameInputRef.current.focus();
      groupRenameInputRef.current.select();
    }
  }, [editingGroupId]);

  // Step-by-step fallback when host does not supply an atomic onReorderLayers callback
  useEffect(() => {
    if (!pendingStepMove || !project) {
      lastStepRevisionRef.current = null;
      return;
    }
    const currentIndex = project.layers.findIndex((item) => item.id === pendingStepMove.layerId);
    if (currentIndex < 0 || currentIndex === pendingStepMove.targetIndex) {
      setPendingStepMove(null);
      lastStepRevisionRef.current = null;
      return;
    }
    if (lastStepRevisionRef.current === project.revision) {
      return;
    }
    lastStepRevisionRef.current = project.revision;
    const direction = currentIndex < pendingStepMove.targetIndex ? "up" : "down";
    const startToken = opTokenRef.current;
    void Promise.resolve()
      .then(() => studio.moveLayerOrder(pendingStepMove.layerId, direction))
      .catch((err) => {
        if (!mountedRef.current || startToken !== opTokenRef.current) return;
        setPendingStepMove(null);
        lastStepRevisionRef.current = null;
        setAlert(formatLayerErrorMessage(err, "レイヤーの並び替えに失敗しました"));
      });
  }, [pendingStepMove, project, studio.moveLayerOrder, setAlert]);

  const handlePsdImportClick = () => {
    if (!project || psdBusyRef.current) return;
    if (studio.clientMode === "tauri") {
      const startToken = opTokenRef.current;
      psdBusyRef.current = true;
      setPsdBusy(true);
      void Promise.resolve()
        .then(() => studio.importPsdViaDialog())
        .then(() => {
          if (mountedRef.current && startToken === opTokenRef.current) {
            setStatus("PSD ファイルを読み込みました");
          }
        })
        .catch((err) => {
          if (mountedRef.current && startToken === opTokenRef.current) {
            setAlert(formatLayerErrorMessage(err, "PSD ファイルの読み込みに失敗しました"));
          }
        })
        .finally(() => {
          if (startToken === opTokenRef.current) {
            psdBusyRef.current = false;
            if (mountedRef.current) setPsdBusy(false);
          }
        });
    } else {
      psdInputRef.current?.click();
    }
  };

  const handlePsdFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || !project || psdBusyRef.current) return;
    const startToken = opTokenRef.current;
    psdBusyRef.current = true;
    setPsdBusy(true);
    void Promise.resolve()
      .then(() => studio.importPsdFromFile(file))
      .then(() => {
        if (mountedRef.current && startToken === opTokenRef.current) {
          setStatus(`PSD「${file.name}」を読み込みました`);
        }
      })
      .catch((err) => {
        if (mountedRef.current && startToken === opTokenRef.current) {
          setAlert(formatLayerErrorMessage(err, "PSD ファイルの読み込みに失敗しました"));
        }
      })
      .finally(() => {
        if (startToken === opTokenRef.current) {
          psdBusyRef.current = false;
          if (mountedRef.current) setPsdBusy(false);
        }
      });
  };

  const beginInlineRename = (layer: LayerDto_Serialize) => {
    if (layer.locked || actionBusyRef.current) return;
    suppressLayerBlurRef.current = false;
    renameCommitLockRef.current = false;
    draftNameRef.current = layer.name;
    setEditingLayerId(layer.id);
    setDraftName(layer.name);
  };

  const commitInlineRename = (layer: LayerDto_Serialize) => {
    if (renameCommitLockRef.current) return;
    renameCommitLockRef.current = true;
    const raw = draftNameRef.current;
    setEditingLayerId(null);
    setDraftName("");
    draftNameRef.current = "";

    const validated = validateLayerEntityName(raw, "レイヤー名");
    if (!validated.ok) {
      setAlert(validated.message);
      renameCommitLockRef.current = false;
      return;
    }
    if (validated.value === layer.name) {
      renameCommitLockRef.current = false;
      return;
    }
    void runGuardedLayerOp("レイヤー名の変更に失敗しました", () =>
      executeRenameLayer(studio, layer, validated.value),
    ).finally(() => {
      renameCommitLockRef.current = false;
    });
  };

  const handleDragStart = (e: DragEvent<HTMLLIElement>, layer: LayerDto_Serialize) => {
    if (
      editingLayerId === layer.id ||
      layer.locked ||
      actionBusyRef.current ||
      psdBusyRef.current
    ) {
      e.preventDefault();
      return;
    }
    setDraggingLayerId(layer.id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", layer.id);
  };

  const handleDragOverRow = (e: DragEvent<HTMLLIElement>, targetId: string) => {
    if (dropTargetGroupId !== null) {
      setDropTargetGroupId(null);
    }
    if (!draggingLayerId || draggingLayerId === targetId) {
      setDropIndicator(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const edge: LayerDropEdge = e.clientY < rect.top + rect.height / 2 ? "above" : "below";
    if (dropIndicator?.targetId !== targetId || dropIndicator.edge !== edge) {
      setDropIndicator({ targetId, edge });
    }
  };

  const handleDropOnRow = (e: DragEvent<HTMLLIElement>, targetId: string) => {
    e.preventDefault();
    const draggedId = draggingLayerId || e.dataTransfer.getData("text/plain");
    const rect = e.currentTarget.getBoundingClientRect();
    const edge: LayerDropEdge =
      dropIndicator?.targetId === targetId
        ? dropIndicator.edge
        : e.clientY < rect.top + rect.height / 2
          ? "above"
          : "below";

    clearDragState();

    if (!draggedId || !project || actionBusyRef.current || psdBusyRef.current) return;
    const draggedLayer = project.layers.find((item) => item.id === draggedId);
    if (!draggedLayer || draggedLayer.locked || draggedId === targetId) return;
    const targetLayer = project.layers.find((item) => item.id === targetId);
    if (!targetLayer) return;

    const currentIds = project.layers.map((item) => item.id);
    const nextIds = computeReorderedLayerIds(currentIds, draggedId, targetId, edge);
    if (!nextIds) return;

    if (onReorderLayers) {
      void runGuardedLayerOp("レイヤーの並び替えに失敗しました", () => onReorderLayers(nextIds));
      return;
    }

    const studioWithReorder = studio as StudioStateController & {
      reorderLayers?: (orderedLayerIds: string[]) => Promise<void>;
    };
    if (typeof studioWithReorder.reorderLayers === "function") {
      const reorderFn = studioWithReorder.reorderLayers.bind(studioWithReorder);
      void runGuardedLayerOp("レイヤーの並び替えに失敗しました", () => reorderFn(nextIds));
      return;
    }

    const targetIndex = nextIds.indexOf(draggedId);
    if (targetIndex >= 0) {
      lastStepRevisionRef.current = null;
      setPendingStepMove({ layerId: draggedId, targetIndex });
    }
  };

  const handleDragEnd = () => {
    clearDragState();
  };

  const handleCreateLayerGroup = () => {
    if (!project || actionBusyRef.current) return;
    layerGroupActions.createGroup(project.id);
  };

  const beginInlineGroupRename = (group: LayerGroupRecord) => {
    if (actionBusyRef.current) return;
    suppressGroupBlurRef.current = false;
    groupRenameCommitLockRef.current = false;
    draftGroupNameRef.current = group.name;
    setEditingGroupId(group.id);
    setDraftGroupName(group.name);
  };

  const commitInlineGroupRename = (group: LayerGroupRecord) => {
    if (groupRenameCommitLockRef.current) return;
    groupRenameCommitLockRef.current = true;
    const raw = draftGroupNameRef.current;
    setEditingGroupId(null);
    setDraftGroupName("");
    draftGroupNameRef.current = "";

    const validated = validateLayerEntityName(raw, "グループ名");
    if (!validated.ok) {
      setAlert(validated.message);
      groupRenameCommitLockRef.current = false;
      return;
    }
    if (project && validated.value !== group.name) {
      layerGroupActions.renameGroup(project.id, group.id, validated.value);
    }
    groupRenameCommitLockRef.current = false;
  };

  const handleToggleGroupVisibility = (group: LayerGroupRecord) => {
    if (!project || actionBusyRef.current) return;
    const prevVisible = group.visible;
    const nextVisible = layerGroupActions.toggleGroupVisibility(project.id, group.id);
    void runGuardedLayerOp(
      "グループの表示切替に失敗しました",
      async () => {
        for (const memberId of group.layerIds) {
          const target = layersRef.current.find((item) => item.id === memberId);
          if (target && !target.locked && target.visible !== nextVisible) {
            await studio.updateLayer(target.id, { visible: nextVisible });
          }
        }
      },
      {
        onError: () => {
          if (prevVisible !== nextVisible) {
            layerGroupActions.toggleGroupVisibility(project.id, group.id);
          }
        },
      },
    );
  };

  const handleDropOnGroupRow = (e: DragEvent<HTMLLIElement>, groupId: string) => {
    e.preventDefault();
    const draggedId = draggingLayerId || e.dataTransfer.getData("text/plain");
    clearDragState();
    if (!draggedId || !project || actionBusyRef.current || psdBusyRef.current) return;
    const draggedLayer = project.layers.find((item) => item.id === draggedId);
    if (!draggedLayer || draggedLayer.locked) return;
    if (!layerGroupState.groups.some((g) => g.id === groupId)) return;
    layerGroupActions.assignLayerToGroup(project.id, draggedId, groupId);
  };

  const handleQuickAddText = () => {
    if (!project || actionBusyRef.current || psdBusyRef.current) return;
    void runGuardedLayerOp("テキストレイヤーの追加に失敗しました", () =>
      executeAddTextLayer(
        studio,
        proState.textDraft.text || "テキストレイヤー",
        proState.textDraft,
        {
          onAddTextLayer,
        },
      ),
    );
  };

  const handleQuickAddShape = () => {
    if (!project || actionBusyRef.current || psdBusyRef.current) return;
    const labelMap: Record<ShapeLayerSpecDto_Serialize["kind"], string> = {
      rectangle: "矩形シェイプ",
      ellipse: "楕円シェイプ",
      rounded_rect: "角丸シェイプ",
      line: "直線シェイプ",
    };
    void runGuardedLayerOp("シェイプレイヤーの追加に失敗しました", () =>
      executeAddShapeLayer(studio, labelMap[proState.shapeDraft.kind], proState.shapeDraft, {
        onAddShapeLayer,
      }),
    );
  };

  const isBusy = actionBusy || psdBusy;
  const controlsDisabled = !selectedLayer || selectedLayer.locked || isBusy;
  const selectedOpacityPct = Math.round((selectedLayer?.opacity ?? 1) * 100);

  return (
    <section
      aria-label="レイヤーパネル"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]"
    >
      <input
        ref={psdInputRef}
        type="file"
        accept=".psd"
        disabled={!project || isBusy}
        className="hidden"
        onChange={handlePsdFileSelected}
      />

      {/* Combined Single-Row Panel Header: Mode Tabs + Layer Quick Actions (~28px) */}
      <div
        data-testid="layers-panel-header"
        className="flex h-[28px] shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5"
      >
        <div
          role="tablist"
          aria-label="レイヤーパネル切替"
          data-testid="layers-panel-mode-tabs"
          className="flex h-full min-w-0 items-stretch text-[10px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activePanelTab === "layers"}
            data-testid="layers-panel-tab-layers"
            onClick={() => setActivePanelTab("layers")}
            className={`flex items-center gap-0.5 whitespace-nowrap border-b-2 px-1 font-semibold transition-colors ${
              activePanelTab === "layers"
                ? "border-[var(--accent-focus)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>
              レイヤー (
              {isFilterActive ? `${filteredLayers.length}/${layers.length}` : layers.length})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activePanelTab === "comps"}
            data-testid="layers-panel-tab-comps"
            onClick={() => setActivePanelTab("comps")}
            className={`flex items-center gap-1 whitespace-nowrap border-b-2 px-1 font-medium transition-colors ${
              activePanelTab === "comps"
                ? "border-[var(--accent-focus)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>バリエーション ({layerComps.length})</span>
            {activeCompDiffCount > 0 && (
              <span
                data-testid="layers-panel-comps-diff-dot"
                title={`未保存の変更 (${activeCompDiffCount})`}
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
              />
            )}
          </button>
        </div>

        {activePanelTab === "layers" && (
          <div className="flex shrink-0 items-center gap-px">
            <button
              type="button"
              data-testid="layers-filter-toggle-btn"
              aria-label="レイヤー検索・絞り込みを切替"
              aria-expanded={filterBarOpen}
              aria-pressed={filterBarOpen || isFilterActive}
              onClick={() => setFilterBarOpen((prev) => !prev)}
              title={filterBarOpen ? "検索・絞り込みを閉じる" : "レイヤーを検索・絞り込み"}
              className={`relative flex h-5 w-[18px] items-center justify-center rounded-[2px] transition-colors ${
                filterBarOpen || isFilterActive
                  ? "bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Search className="h-3 w-3" />
              {!filterBarOpen && isFilterActive && (
                <span
                  aria-hidden="true"
                  className="absolute right-0.5 top-0.5 h-1 w-1 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>
            <button
              type="button"
              disabled={!project || isBusy}
              data-testid="create-layer-group-btn"
              onClick={handleCreateLayerGroup}
              title="新規レイヤーグループを作成（＋グループ）"
              aria-label="レイヤーグループを作成"
              className="border border-transparent flex h-5 w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <FolderPlus className="h-3 w-3 text-[var(--tone-amber-fg)]" />
              <span className="sr-only">＋グループ</span>
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() => {
                if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                void runGuardedLayerOp("レイヤーの移動に失敗しました", () =>
                  studio.moveLayerOrder(selectedLayer.id, "up"),
                );
              }}
              title="選択レイヤーを前面へ移動"
              aria-label="レイヤーを上へ"
              className="border border-transparent flex h-5 w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ArrowUp className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() => {
                if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                void runGuardedLayerOp("レイヤーの移動に失敗しました", () =>
                  studio.moveLayerOrder(selectedLayer.id, "down"),
                );
              }}
              title="選択レイヤーを背面へ移動"
              aria-label="レイヤーを下へ"
              className="border border-transparent flex h-5 w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ArrowDown className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={!selectedLayer || isBusy}
              onClick={() => {
                if (!selectedLayer || actionBusyRef.current) return;
                void runGuardedLayerOp("レイヤーの複製に失敗しました", () =>
                  executeDuplicateLayer(studio, selectedLayer, onDuplicateLayer),
                );
              }}
              title="選択レイヤーを複製"
              aria-label="レイヤーを複製"
              className="border border-transparent flex h-5 w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Copy className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() => {
                if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                void runGuardedLayerOp("レイヤーの削除に失敗しました", () =>
                  executeRemoveLayer(studio, selectedLayer, onRemoveLayer),
                );
              }}
              title={
                selectedLayer?.locked ? "ロック中のレイヤーは削除できません" : "選択レイヤーを削除"
              }
              aria-label="レイヤーを削除"
              className="border border-transparent flex h-5 w-[18px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {/* Exclusive feedback banner (hidden by default so initial layout stays compact) */}
      {feedback && (
        <div
          role={feedback.kind === "alert" ? "alert" : "status"}
          data-testid={
            feedback.kind === "alert" ? "layers-panel-error-banner" : "layers-panel-status-banner"
          }
          className={`flex shrink-0 items-center justify-between gap-1.5 border-b px-2 py-1 text-[10px] ${
            feedback.kind === "alert"
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span className="min-w-0 flex-1 leading-snug">{feedback.message}</span>
          <button
            type="button"
            aria-label="レイヤー通知を閉じる"
            onClick={() => setFeedback(null)}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {activePanelTab === "comps" ? (
        <LayerCompsPanel
          projectId={projectId}
          layers={layers}
          comps={layerComps}
          activeCompId={activeCompId}
          onChangeComps={handleChangeLayerComps}
          onActiveCompChange={setActiveCompId}
          onToggleVisibility={handleCompToggleVisibility}
          onSetOpacity={handleCompSetOpacity}
          onSetBlendMode={handleCompSetBlendMode}
          onUpdateTransform={handleCompUpdateTransform}
          onApplyLayerComp={onApplyLayerComp}
        />
      ) : (
        <>
          {/* Compact Single-Row Blend Mode & Opacity Bar (~30px) */}
          <div
            data-testid="layers-blend-opacity-bar"
            className="shrink-0 space-y-1 border-b border-[var(--border-subtle)] px-2 py-1"
          >
            <div className="flex h-[22px] items-center gap-1.5">
              <select
                aria-label="ブレンドモード"
                data-testid="layer-blend-mode-select"
                disabled={controlsDisabled}
                value={selectedBlendMode}
                title={selectedBlendModeDef.description}
                onChange={(e) => {
                  if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                  const targetLayerId = selectedLayer.id;
                  const nextMode = resolveBlendMode(e.target.value).id;
                  const syncedBackendMode = toBackendBlendModeDto(nextMode);
                  const prevOverride = blendModeOverrides[targetLayerId];
                  setBlendModeOverrides((prev) => ({
                    ...prev,
                    [targetLayerId]: {
                      mode: nextMode,
                      baseBackendMode: selectedLayer.blendMode,
                      syncedBackendMode,
                    },
                  }));
                  void runGuardedLayerOp(
                    "ブレンドモードの変更に失敗しました",
                    async () => {
                      await onBlendModeChange?.(targetLayerId, nextMode, syncedBackendMode);
                      await studio.updateLayer(targetLayerId, { blendMode: syncedBackendMode });
                    },
                    {
                      onError: () => {
                        setBlendModeOverrides((prev) => {
                          const next = { ...prev };
                          if (prevOverride === undefined) {
                            delete next[targetLayerId];
                          } else {
                            next[targetLayerId] = prevOverride;
                          }
                          return next;
                        });
                      },
                    },
                  );
                }}
                className="h-[22px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {BLEND_MODE_GROUPS.map((group) => (
                  <optgroup
                    key={group.id}
                    label={`${group.label} (${group.englishLabel})`}
                    data-blend-group={group.id}
                  >
                    {group.modes.map((mode) => (
                      <option key={mode.id} value={mode.id}>
                        {mode.label} ({mode.englishLabel})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              <div className="flex w-[124px] shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={controlsDisabled}
                  title="不透明度（ダブルクリックで100%へリセット）"
                  onDoubleClick={() => {
                    if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                    void runGuardedLayerOp("不透明度の変更に失敗しました", () =>
                      studio.updateLayer(selectedLayer.id, { opacity: 1 }),
                    );
                  }}
                  className="shrink-0 select-none border-0 bg-transparent p-0 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  不透明
                </button>
                <div className="relative flex h-3.5 min-w-0 flex-1 items-center">
                  <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
                    <span
                      className={`absolute left-0 top-0 h-[2px] ${
                        controlsDisabled
                          ? "bg-[var(--select-border-disabled)]"
                          : "bg-[var(--accent-focus)]"
                      }`}
                      style={{ width: `${selectedOpacityPct}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selectedOpacityPct}
                    disabled={controlsDisabled}
                    aria-label="不透明度"
                    onChange={(e) => {
                      if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                      const pct = Math.max(0, Math.min(100, Number.parseInt(e.target.value, 10)));
                      if (!Number.isNaN(pct)) {
                        void runGuardedLayerOp("不透明度の変更に失敗しました", () =>
                          studio.updateLayer(selectedLayer.id, { opacity: pct / 100 }),
                        );
                      }
                    }}
                    onDoubleClick={() => {
                      if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                      void runGuardedLayerOp("不透明度の変更に失敗しました", () =>
                        studio.updateLayer(selectedLayer.id, { opacity: 1 }),
                      );
                    }}
                    className="st-range absolute inset-0 h-full w-full opacity-95"
                  />
                </div>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  data-testid="layer-opacity-value"
                  title="ダブルクリックで100%へリセット"
                  onDoubleClick={() => {
                    if (!selectedLayer || selectedLayer.locked || actionBusyRef.current) return;
                    void runGuardedLayerOp("不透明度の変更に失敗しました", () =>
                      studio.updateLayer(selectedLayer.id, { opacity: 1 }),
                    );
                  }}
                  className="w-[28px] shrink-0 select-none border-0 bg-transparent p-0 text-right text-[10px] tabular-nums text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {selectedOpacityPct}%
                </button>
              </div>
            </div>

            {selectedBlendUsesFallback && selectedBlendFallbackDef && (
              <div
                data-testid="blend-mode-fallback-hint"
                className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
              >
                <span className="truncate">
                  拡張合成:{" "}
                  <strong className="text-[var(--text-secondary)]">
                    {selectedBlendModeDef.label}
                  </strong>
                </span>
                <span className="shrink-0">保存互換: {selectedBlendFallbackDef.label}</span>
              </div>
            )}
          </div>

          {/* Collapsible Photoshop-grade Search & Layer Kind Filter Bar */}
          {filterBarOpen && (
            <div
              data-testid="layers-filter-bar"
              className="shrink-0 space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5"
            >
              <div className="relative flex items-center">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => setSearchFocused(false)}
                  onChange={(e) => {
                    const next = e.target.value;
                    searchQueryRef.current = next;
                    setSearchQuery(next);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      if (searchQueryRef.current.length > 0) {
                        searchQueryRef.current = "";
                        setSearchQuery("");
                      } else {
                        setSearchFocused(false);
                        setFilterBarOpen(false);
                      }
                    }
                  }}
                  placeholder="レイヤーを検索..."
                  aria-label="レイヤー検索"
                  className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-5 pr-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                {searchQuery.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      searchQueryRef.current = "";
                      setSearchQuery("");
                    }}
                    aria-label="レイヤー検索をクリア"
                    title="検索をクリア"
                    className="absolute right-1 flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>

              <div
                role="tablist"
                aria-label="レイヤー種類フィルタ"
                className="grid grid-cols-5 gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
              >
                {LAYER_FILTER_OPTIONS.map((opt) => {
                  const active = kindFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-layer-filter={opt.id}
                      onClick={() => setKindFilter(opt.id)}
                      className={`h-[19px] truncate rounded-[2px] px-1 text-[10px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Layer Rows (HTML5 Drag & Drop Reorderable + Group Hierarchy + Clipping Masks) */}
          <ul
            aria-label="レイヤー一覧"
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDropIndicator(null);
                setDropTargetGroupId(null);
              }
            }}
            className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0"
          >
            {displayLayers.length === 0 && layerGroupState.groups.length === 0 ? (
              <li className="px-3 py-6 text-center text-[11px] text-[var(--text-muted)]">
                レイヤーがありません
              </li>
            ) : displayLayers.length > 0 && filteredLayers.length === 0 ? (
              <li className="space-y-1.5 px-3 py-5 text-center text-[10px] text-[var(--text-muted)]">
                <div>条件に一致するレイヤーがありません</div>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setKindFilter("all");
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                >
                  フィルタをクリア
                </button>
              </li>
            ) : (
              hierarchyItems.map((item) => {
                if (item.kind === "group") {
                  const { group } = item;
                  const isEditingGroup = editingGroupId === group.id;
                  const isDropTarget = dropTargetGroupId === group.id;

                  return (
                    <li
                      key={`group:${group.id}`}
                      data-layer-group-row={group.id}
                      data-group-collapsed={String(group.collapsed)}
                      data-group-visible={String(group.visible)}
                      onDragOver={(e) => {
                        if (!draggingLayerId) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dropTargetGroupId !== group.id) {
                          setDropTargetGroupId(group.id);
                        }
                      }}
                      onDragLeave={(e) => {
                        if (
                          !e.currentTarget.contains(e.relatedTarget as Node | null) &&
                          dropTargetGroupId === group.id
                        ) {
                          setDropTargetGroupId(null);
                        }
                      }}
                      onDrop={(e) => handleDropOnGroupRow(e, group.id)}
                      className={`flex h-[30px] items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[11px] transition-colors ${
                        isDropTarget
                          ? "ring-1 ring-inset ring-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`${group.name} の折りたたみ切替`}
                        aria-expanded={!group.collapsed}
                        data-group-collapse-toggle={group.id}
                        onClick={() =>
                          project && layerGroupActions.toggleGroupCollapsed(project.id, group.id)
                        }
                        className="flex h-5 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                      >
                        {group.collapsed ? (
                          <ChevronRight className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </button>

                      <button
                        type="button"
                        aria-label={`${group.name} の表示切替`}
                        aria-pressed={group.visible}
                        data-group-visibility-toggle={group.id}
                        onClick={() => handleToggleGroupVisibility(group)}
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-active)] ${
                          group.visible ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {group.visible ? (
                          <Eye className="h-3.5 w-3.5" strokeWidth={1.6} />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" strokeWidth={1.6} />
                        )}
                      </button>

                      {isEditingGroup ? (
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--tone-amber-fg)]" />
                          <input
                            ref={groupRenameInputRef}
                            type="text"
                            aria-label="グループ名を編集"
                            value={draftGroupName}
                            onChange={(e) => {
                              const next = e.target.value;
                              draftGroupNameRef.current = next;
                              setDraftGroupName(next);
                            }}
                            onBlur={() => {
                              if (suppressGroupBlurRef.current) {
                                suppressGroupBlurRef.current = false;
                                return;
                              }
                              commitInlineGroupRename(group);
                            }}
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressGroupBlurRef.current = true;
                                commitInlineGroupRename(group);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                suppressGroupBlurRef.current = true;
                                setEditingGroupId(null);
                                setDraftGroupName("");
                                draftGroupNameRef.current = "";
                              }
                            }}
                            className="h-[20px] min-w-0 flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1 text-[10px] font-medium text-[var(--text-primary)] outline-none"
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            project && layerGroupActions.toggleGroupCollapsed(project.id, group.id)
                          }
                          onDoubleClick={() => beginInlineGroupRename(group)}
                          title={`${group.name}（クリックで開閉 / ダブルクリックで名前変更 / レイヤーをドロップして所属）`}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {group.collapsed ? (
                            <Folder
                              className="h-3.5 w-3.5 shrink-0 text-[var(--tone-amber-fg)]"
                              strokeWidth={1.6}
                            />
                          ) : (
                            <FolderOpen
                              className="h-3.5 w-3.5 shrink-0 text-[var(--tone-amber-fg)]"
                              strokeWidth={1.6}
                            />
                          )}
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {group.name}
                          </span>
                          <span
                            data-group-member-count={group.id}
                            className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] tabular-nums text-[var(--text-muted)]"
                          >
                            {item.memberCount}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        aria-label={`${group.name} を解除`}
                        data-group-remove-btn={group.id}
                        title="グループを解除（レイヤーは保持）"
                        disabled={isBusy}
                        onClick={() => {
                          if (!project || actionBusyRef.current) return;
                          layerGroupActions.removeGroup(project.id, group.id);
                        }}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <FolderMinus className="h-3 w-3" />
                      </button>
                    </li>
                  );
                }

                const { layer } = item;
                const isSelected = selectedLayer?.id === layer.id;
                const isDragging = draggingLayerId === layer.id;
                const isEditing = editingLayerId === layer.id;
                const activeEffectCount = resolveEffectiveLayerEffects(layer, proState).filter(
                  (fx) => fx.enabled,
                ).length;
                const hasActiveLayerStyle = hasActiveStyleForLayer(proState, layer.id);
                const activeLayerStyleCount = hasActiveLayerStyle
                  ? countEnabledStylesForLayer(proState, layer.id)
                  : 0;
                const totalActiveFxCount = activeEffectCount + activeLayerStyleCount;
                const fxBadgeTitle =
                  activeLayerStyleCount > 0 && activeEffectCount > 0
                    ? `レイヤースタイル ${activeLayerStyleCount} 件・エフェクト ${activeEffectCount} 件適用中`
                    : activeLayerStyleCount > 0
                      ? `レイヤースタイル ${activeLayerStyleCount} 件適用中`
                      : `エフェクト ${activeEffectCount} 件適用中`;
                const strokeCounts = countLayerBrushAndMaskStrokes(
                  layer,
                  proState.strokes,
                  isSelected,
                );
                const thumbnailUrl = resolveLayerThumbnailUrl(layer, studio);
                const effectiveBlendMode = resolveLayerEffectiveBlendMode(
                  layer,
                  blendModeOverrides,
                );
                const blendModeDef = resolveBlendMode(effectiveBlendMode);
                const clipBaseName = item.clipBaseLayerId
                  ? (layerNameById.get(item.clipBaseLayerId) ?? null)
                  : null;
                const clipDisabled =
                  isBusy ||
                  layer.locked ||
                  (!item.clippedToBelow && layer.id === bottomMostLayerId);
                const showTopLine =
                  dropIndicator?.targetId === layer.id &&
                  dropIndicator.edge === "above" &&
                  draggingLayerId !== layer.id;
                const showBottomLine =
                  dropIndicator?.targetId === layer.id &&
                  dropIndicator.edge === "below" &&
                  draggingLayerId !== layer.id;

                return (
                  <li
                    key={layer.id}
                    data-layer-row={layer.id}
                    data-layer-group-id={item.group ? item.group.id : undefined}
                    data-layer-indented={item.indented ? "true" : undefined}
                    data-layer-clipped={item.clippedToBelow ? "true" : undefined}
                    data-layer-has-styles={hasActiveLayerStyle ? "true" : undefined}
                    data-layer-solo={soloState?.layerId === layer.id ? "true" : undefined}
                    draggable={!isEditing && !layer.locked}
                    onDragStart={(e) => handleDragStart(e, layer)}
                    onDragOver={(e) => handleDragOverRow(e, layer.id)}
                    onDrop={(e) => handleDropOnRow(e, layer.id)}
                    onDragEnd={handleDragEnd}
                    onContextMenu={(event: ReactMouseEvent<HTMLLIElement>) => {
                      event.preventDefault();
                      studio.setSelectedLayerId(layer.id);
                      const vw = typeof window !== "undefined" ? window.innerWidth : 1920;
                      const vh = typeof window !== "undefined" ? window.innerHeight : 1080;
                      const pos = clampLayerContextMenuPosition(
                        event.clientX,
                        event.clientY,
                        vw,
                        vh,
                      );
                      setContextMenu({ layerId: layer.id, x: pos.x, y: pos.y });
                    }}
                    className={`relative flex h-[36px] items-center gap-1 border-b border-[var(--border-subtle)] pr-1.5 text-[11px] transition-opacity ${
                      item.indented ? "border-l-2 border-l-[var(--accent-focus)] pl-5" : "pl-1.5"
                    } ${isDragging ? "opacity-45" : !item.effectivelyVisible && layer.visible ? "opacity-55" : ""} ${
                      isSelected
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {/* 2px Blue Drop Line Indicators */}
                    {showTopLine && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-0 right-0 top-0 z-10 h-[2px] bg-[var(--accent-focus)]"
                      />
                    )}
                    {showBottomLine && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 h-[2px] bg-[var(--accent-focus)]"
                      />
                    )}

                    <span
                      aria-hidden="true"
                      title={layer.locked ? "ロック中のため移動不可" : "ドラッグして順序を並び替え"}
                      className={`flex h-4 w-3 shrink-0 items-center justify-center text-[var(--text-muted)] ${
                        layer.locked ? "opacity-20" : "cursor-grab opacity-55 hover:opacity-100"
                      }`}
                    >
                      <GripVertical className="h-3 w-3" />
                    </span>

                    <button
                      type="button"
                      aria-label={`${layer.name} の表示切替`}
                      aria-pressed={layer.visible}
                      title={
                        soloState?.layerId === layer.id
                          ? "単独表示中（Alt+クリックで元の表示状態へ復元）"
                          : "表示切替（Alt+クリックで単独表示）"
                      }
                      onClick={(event) => {
                        if (actionBusyRef.current) return;
                        if (event.altKey) {
                          void handleToggleSoloLayer(layer.id);
                          return;
                        }
                        if (soloState) {
                          setSoloState(null);
                        }
                        void runGuardedLayerOp("レイヤーの表示切替に失敗しました", () =>
                          studio.updateLayer(layer.id, { visible: !layer.visible }),
                        );
                      }}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-active)] ${
                        soloState?.layerId === layer.id
                          ? "text-[var(--accent-focus)]"
                          : layer.visible
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)]"
                      }`}
                    >
                      {layer.visible ? (
                        <Eye className="h-3.5 w-3.5" strokeWidth={1.6} />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5" strokeWidth={1.6} />
                      )}
                    </button>

                    {isEditing ? (
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <LayerThumbnailPreview layer={layer} thumbnailUrl={thumbnailUrl} />
                        <input
                          ref={renameInputRef}
                          type="text"
                          aria-label="レイヤー名を編集"
                          value={draftName}
                          onChange={(e) => {
                            const next = e.target.value;
                            draftNameRef.current = next;
                            setDraftName(next);
                          }}
                          onBlur={() => {
                            if (suppressLayerBlurRef.current) {
                              suppressLayerBlurRef.current = false;
                              return;
                            }
                            commitInlineRename(layer);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (isImeComposingKeyEvent(e) || e.repeat) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              suppressLayerBlurRef.current = true;
                              commitInlineRename(layer);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              suppressLayerBlurRef.current = true;
                              setEditingLayerId(null);
                              setDraftName("");
                              draftNameRef.current = "";
                            }
                          }}
                          className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] outline-none"
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => studio.setSelectedLayerId(layer.id)}
                        onDoubleClick={() => beginInlineRename(layer)}
                        title={
                          layer.locked
                            ? `${layer.name} (ロック中)`
                            : `${layer.name}（ダブルクリックで名前変更 / ドラッグで並び替え）`
                        }
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {/* 24x24 Mini Thumbnail or Color Chip */}
                        <LayerThumbnailPreview layer={layer} thumbnailUrl={thumbnailUrl} />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            {soloState?.layerId === layer.id && (
                              <span
                                data-layer-solo-badge={layer.id}
                                title="単独表示中（Alt+クリックで元へ戻す）"
                                className="inline-flex shrink-0 items-center rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 text-[10px] font-semibold text-[var(--tone-blue-fg)]"
                              >
                                単独
                              </span>
                            )}
                            {item.clippedToBelow && (
                              <span
                                data-layer-clip-indicator={layer.id}
                                title={
                                  clipBaseName
                                    ? `下の「${clipBaseName}」でクリッピングマスク（型抜き）中`
                                    : "下のレイヤーでクリッピングマスク（型抜き）中"
                                }
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 text-[10px] font-semibold text-[var(--tone-cyan-fg)]"
                              >
                                <span>↳</span>
                                <span>型抜き</span>
                              </span>
                            )}
                            <span className="truncate font-medium text-[var(--text-primary)]">
                              {layer.name}
                            </span>
                            {isSvgVectorLayer(layer) && (
                              <span
                                data-layer-svg-badge={layer.id}
                                title="SVG ベクター（拡大・縮小・回転しても劣化せず非破壊再描画）"
                                className="shrink-0 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 text-[10px] font-semibold leading-[14px] text-[var(--tone-cyan-fg)]"
                              >
                                SVG
                              </span>
                            )}
                            {totalActiveFxCount > 0 && (
                              <span
                                data-layer-fx-badge={layer.id}
                                data-layer-fx-count={String(totalActiveFxCount)}
                                title={fxBadgeTitle}
                                className={`shrink-0 rounded-[2px] border px-1 font-serif text-[10px] font-bold italic leading-[14px] ${
                                  hasActiveLayerStyle
                                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--accent-focus)]"
                                }`}
                              >
                                fx
                              </span>
                            )}
                            {strokeCounts.paintCount > 0 && (
                              <span
                                data-layer-brush-badge={layer.id}
                                title={`ブラシ描画 ${strokeCounts.paintCount} ストローク`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]"
                              >
                                <Brush className="h-2.5 w-2.5" strokeWidth={1.8} />
                                <span>B{strokeCounts.paintCount}</span>
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                            <span
                              data-layer-blend-mode={effectiveBlendMode}
                              title={`${blendModeDef.label} (${blendModeDef.englishLabel})`}
                            >
                              {blendModeDef.label}
                            </span>
                            <span>·</span>
                            <span>{Math.round((layer.opacity ?? 1) * 100)}%</span>
                          </div>
                        </div>
                      </button>
                    )}

                    {strokeCounts.maskCount > 0 &&
                      (() => {
                        const maskOpt =
                          proState.layerMaskOptions[layer.id] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
                        const maskTone = maskOpt.disabled
                          ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] line-through"
                          : maskOpt.inverted
                            ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
                            : "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)]";
                        const maskStatusSuffix = maskOpt.disabled
                          ? "無効"
                          : maskOpt.overlayRubylith
                            ? "赤"
                            : maskOpt.inverted
                              ? "反転"
                              : "";
                        return (
                          <button
                            type="button"
                            data-layer-mask-badge={layer.id}
                            aria-pressed={!maskOpt.disabled}
                            title={`マスク ${strokeCounts.maskCount} ストローク（クリックで一時無効切替 / Alt+クリックで赤重ね点検）`}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (event.altKey) {
                                photoProActions.toggleLayerMaskRubylith(layer.id);
                              } else {
                                photoProActions.toggleLayerMaskDisabled(layer.id);
                              }
                            }}
                            className={`inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1 text-[10px] font-semibold tabular-nums transition-colors ${maskTone}`}
                          >
                            <Contrast className="h-2.5 w-2.5" strokeWidth={1.8} />
                            <span>
                              M{strokeCounts.maskCount}
                              {maskStatusSuffix ? `·${maskStatusSuffix}` : ""}
                            </span>
                          </button>
                        );
                      })()}

                    {layerGroupState.groups.length > 0 && (
                      <button
                        type="button"
                        aria-label={
                          item.group
                            ? `${layer.name} をグループから解除`
                            : `${layer.name} をグループへ所属`
                        }
                        data-layer-group-membership-btn={layer.id}
                        title={
                          item.group
                            ? `グループ「${item.group.name}」から解除`
                            : `グループ「${layerGroupState.groups[0].name}」へ所属`
                        }
                        onClick={() => {
                          if (!project) return;
                          if (item.group) {
                            layerGroupActions.removeLayerFromGroup(project.id, layer.id);
                          } else {
                            layerGroupActions.assignLayerToGroup(
                              project.id,
                              layer.id,
                              layerGroupState.groups[0].id,
                            );
                          }
                        }}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--tone-amber-fg)]"
                      >
                        {item.group ? (
                          <FolderMinus className="h-3 w-3" />
                        ) : (
                          <FolderPlus className="h-3 w-3" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={clipDisabled}
                      aria-label={`${layer.name} のクリッピングマスク切替`}
                      aria-pressed={item.clippedToBelow}
                      data-layer-clip-toggle={layer.id}
                      title={
                        clipDisabled
                          ? "最背面レイヤーのためクリッピングマスク不可"
                          : item.clippedToBelow
                            ? "クリッピングマスクを解除"
                            : "下のレイヤーでクリッピングマスク（型抜き）"
                      }
                      onClick={() => {
                        if (!project || clipDisabled) return;
                        layerGroupActions.toggleClippingMask(project.id, layer.id);
                      }}
                      className={`border border-transparent flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[11px] font-bold leading-none transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                        item.clippedToBelow
                          ? "bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)] ring-1 ring-inset ring-[var(--tone-cyan-border)]"
                          : "text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      ↳
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`${layer.name} のロック切替`}
                      aria-pressed={layer.locked}
                      title={layer.locked ? "ロックを解除" : "レイヤーをロック"}
                      onClick={() => {
                        if (actionBusyRef.current) return;
                        void runGuardedLayerOp("ロック状態の切替に失敗しました", () =>
                          studio.updateLayer(layer.id, { locked: !layer.locked }),
                        );
                      }}
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      {layer.locked ? (
                        <Lock className="h-3 w-3 text-[var(--status-warn)]" />
                      ) : (
                        <Unlock className="h-3 w-3 opacity-45" />
                      )}
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          {/* Footer Actions (Compact Pro Bar: Adjustment / Text / Shape / PSD) */}
          <div className="flex h-[30px] shrink-0 items-center justify-between gap-1 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                disabled={!project || isBusy}
                onClick={() => {
                  if (!project || actionBusyRef.current || psdBusyRef.current) return;
                  void runGuardedLayerOp("調整レイヤーの追加に失敗しました", () =>
                    studio.addLayerOfKind("adjustment", "色調補正レイヤー"),
                  );
                }}
                title="新規調整レイヤーを追加"
                aria-label="調整レイヤーを追加"
                className="flex h-[22px] items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Plus className="h-3 w-3" />
                <span>調整</span>
              </button>
              <button
                type="button"
                disabled={!project || isBusy}
                onClick={handleQuickAddText}
                title="テキストレイヤーを追加"
                aria-label="テキストレイヤーを追加"
                className="flex h-[22px] items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Type className="h-3 w-3" />
                <span>文字</span>
              </button>
              <button
                type="button"
                disabled={!project || isBusy}
                onClick={handleQuickAddShape}
                title="シェイプレイヤーを追加"
                aria-label="シェイプレイヤーを追加"
                className="flex h-[22px] items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Shapes className="h-3 w-3" />
                <span>図形</span>
              </button>
            </div>

            <button
              type="button"
              disabled={!project || isBusy}
              onClick={handlePsdImportClick}
              title="PSD ファイルをレイヤーとして読み込む"
              className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <FolderInput className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>{psdBusy ? "読込中..." : "PSD 読込"}</span>
            </button>
          </div>
        </>
      )}

      {/* Floating Layer Row Right-Click Context Menu */}
      {contextMenu &&
        (() => {
          const ctxLayer = layers.find((item) => item.id === contextMenu.layerId) ?? null;
          if (!ctxLayer) return null;
          const ctxMaskCount = proState.strokes.filter(
            (s) =>
              (s.layerId === ctxLayer.id ||
                (!s.layerId && studio.selectedLayerId === ctxLayer.id)) &&
              (s.mode === "mask_hide" || s.mode === "mask_reveal"),
          ).length;
          const ctxMaskOpt =
            proState.layerMaskOptions[ctxLayer.id] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
          const ctxIsClipped = Boolean(layerGroupState.clippedToBelow[ctxLayer.id]);
          const ctxClipDisabled =
            isBusy || ctxLayer.locked || (!ctxIsClipped && ctxLayer.id === bottomMostLayerId);
          const ctxIsSolo = soloState?.layerId === ctxLayer.id;
          return (
            <div
              role="menu"
              data-testid="layer-context-menu"
              aria-label={`${ctxLayer.name} のレイヤー操作メニュー`}
              style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
              className="fixed z-50 w-[216px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-popover)] py-1 text-[11px] text-[var(--text-primary)] shadow-xl"
            >
              <div className="truncate border-b border-[var(--border-subtle)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                {ctxLayer.name}
              </div>
              <button
                type="button"
                role="menuitem"
                data-testid="layer-ctx-duplicate"
                onClick={() => {
                  setContextMenu(null);
                  if (actionBusyRef.current) return;
                  void runGuardedLayerOp("レイヤーの複製に失敗しました", () =>
                    executeDuplicateLayer(studio, ctxLayer, onDuplicateLayer),
                  );
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <span>レイヤーを複製</span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">Ctrl+J</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="layer-ctx-rename"
                disabled={ctxLayer.locked}
                onClick={() => {
                  setContextMenu(null);
                  beginInlineRename(ctxLayer);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span>名前を変更</span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                  ダブルクリック
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="layer-ctx-solo"
                onClick={() => {
                  setContextMenu(null);
                  void handleToggleSoloLayer(ctxLayer.id);
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <span>{ctxIsSolo ? "単独表示を解除（元へ戻す）" : "このレイヤーだけ単独表示"}</span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">Alt+目</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="layer-ctx-clip"
                disabled={ctxClipDisabled}
                onClick={() => {
                  setContextMenu(null);
                  if (project && !ctxClipDisabled) {
                    layerGroupActions.toggleClippingMask(project.id, ctxLayer.id);
                  }
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span>{ctxIsClipped ? "型抜き（クリッピング）解除" : "下のレイヤーで型抜き"}</span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">↳</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="layer-ctx-lock"
                onClick={() => {
                  setContextMenu(null);
                  if (actionBusyRef.current) return;
                  void runGuardedLayerOp("ロック状態の切替に失敗しました", () =>
                    studio.updateLayer(ctxLayer.id, { locked: !ctxLayer.locked }),
                  );
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
              >
                <span>{ctxLayer.locked ? "ロックを解除" : "レイヤーをロック"}</span>
              </button>

              {ctxMaskCount > 0 && (
                <>
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="layer-ctx-mask-disable"
                    onClick={() => {
                      setContextMenu(null);
                      photoProActions.toggleLayerMaskDisabled(ctxLayer.id);
                    }}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <span>
                      {ctxMaskOpt.disabled ? "マスクを有効に戻す" : "マスクを一時無効にする"}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="layer-ctx-mask-invert"
                    onClick={() => {
                      setContextMenu(null);
                      photoProActions.toggleLayerMaskInverted(ctxLayer.id);
                    }}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <span>{ctxMaskOpt.inverted ? "マスク反転を元に戻す" : "マスクを反転"}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="layer-ctx-mask-rubylith"
                    onClick={() => {
                      setContextMenu(null);
                      photoProActions.toggleLayerMaskRubylith(ctxLayer.id);
                    }}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <span>
                      {ctxMaskOpt.overlayRubylith ? "マスク赤表示を終了" : "マスク範囲を赤表示"}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">\</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="layer-ctx-mask-clear"
                    onClick={() => {
                      setContextMenu(null);
                      photoProActions.clearLayerMaskStrokes(ctxLayer.id);
                    }}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[var(--status-danger)] hover:bg-[var(--bg-hover)]"
                  >
                    <span>このレイヤーのマスクを消去</span>
                  </button>
                </>
              )}

              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                role="menuitem"
                data-testid="layer-ctx-delete"
                disabled={ctxLayer.locked}
                onClick={() => {
                  setContextMenu(null);
                  if (!ctxLayer.locked && !actionBusyRef.current) {
                    void runGuardedLayerOp("レイヤーの削除に失敗しました", () =>
                      executeRemoveLayer(studio, ctxLayer, onRemoveLayer),
                    );
                  }
                }}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[var(--status-danger)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span>レイヤーを削除</span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">Del</span>
              </button>
            </div>
          );
        })()}
    </section>
  );
}
