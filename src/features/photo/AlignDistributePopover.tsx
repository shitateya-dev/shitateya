import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  ChevronDown,
  Eye,
  EyeOff,
  Magnet,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  LayerDto_Serialize,
  LayerTransformDto,
  ProjectSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  type AlignableLayerBounds,
  computeAlignLayersPlan,
  computeDistributeLayersPlan,
  LAYER_ALIGNMENT_OPTIONS,
  LAYER_DISTRIBUTE_OPTIONS,
  type LayerAlignmentKind,
  type LayerDistributeAxis,
  type LayerPositionPlanItem,
  PHOTO_GUIDE_PRESETS,
  type PhotoGuide,
  photoGuidesStoreActions,
  usePhotoGuidesState,
} from "./guidesAlignmentEngine";
import { executeSetLayerTransform } from "./photoLayerCommands";
import { getPhotoProState, resolveEffectiveLayerTransform } from "./photoProStore";
import { computeLayerBoundingBox, estimateLayerBaseExtent } from "./photoTransformHandles";

export const CLOSE_PHOTO_POPOVERS_EVENT = "shitateya:close-photo-popovers";

export function dispatchClosePhotoPopovers(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CLOSE_PHOTO_POPOVERS_EVENT));
  }
}

export interface AlignDistributePopoverProps {
  studio: StudioStateController;
  project: ProjectSnapshotDto_Serialize | null;
  selectedLayer: LayerDto_Serialize | null;
  initialOpen?: boolean;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
}

function buildLayerAlignableBounds(
  layer: LayerDto_Serialize,
  transform: LayerTransformDto,
  canvasWidth: number,
  canvasHeight: number,
  loadedImages: Map<string, HTMLImageElement>,
): AlignableLayerBounds {
  const img = layer.sourcePath ? loadedImages.get(layer.sourcePath) : null;
  const imgSize =
    img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0
      ? { width: img.naturalWidth, height: img.naturalHeight }
      : null;
  const baseExtent = estimateLayerBaseExtent(layer, canvasWidth, canvasHeight, imgSize);
  const box = computeLayerBoundingBox(baseExtent, transform, canvasWidth, canvasHeight);
  return {
    layerId: layer.id,
    x: box.aabb.left,
    y: box.aabb.top,
    width: box.aabb.right - box.aabb.left,
    height: box.aabb.bottom - box.aabb.top,
    locked: layer.locked,
  };
}

export async function executeAlignPhotoLayers(
  studio: StudioStateController,
  project: ProjectSnapshotDto_Serialize | null,
  targetLayers: readonly LayerDto_Serialize[],
  alignment: LayerAlignmentKind,
  options?: {
    reference?: "auto" | "canvas" | "selection";
    onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  },
): Promise<LayerPositionPlanItem[]> {
  if (!project || targetLayers.length === 0) return [];
  const proState = getPhotoProState();
  const canvasW = project.canvas.width;
  const canvasH = project.canvas.height;

  const layerById = new Map<string, LayerDto_Serialize>();
  const transformById = new Map<string, LayerTransformDto>();
  const boundsById = new Map<string, AlignableLayerBounds>();
  const boundsList: AlignableLayerBounds[] = [];

  for (const layer of targetLayers) {
    if (layer.locked) continue;
    const transform = resolveEffectiveLayerTransform(layer, proState);
    const bounds = buildLayerAlignableBounds(
      layer,
      transform,
      canvasW,
      canvasH,
      studio.loadedImages,
    );
    layerById.set(layer.id, layer);
    transformById.set(layer.id, transform);
    boundsById.set(layer.id, bounds);
    boundsList.push(bounds);
  }

  const plan = computeAlignLayersPlan(
    boundsList,
    canvasW,
    canvasH,
    alignment,
    options?.reference ?? "auto",
  );

  for (const item of plan) {
    const layer = layerById.get(item.layerId);
    const currentTransform = transformById.get(item.layerId);
    const currentBounds = boundsById.get(item.layerId);
    if (!layer || !currentTransform || !currentBounds) continue;
    const dx = item.x - currentBounds.x;
    const dy = item.y - currentBounds.y;
    const nextTransform: LayerTransformDto = {
      ...currentTransform,
      offsetX: Math.round((currentTransform.offsetX ?? 0) + dx),
      offsetY: Math.round((currentTransform.offsetY ?? 0) + dy),
    };
    await executeSetLayerTransform(studio, layer, nextTransform, options?.onSetLayerTransform);
  }

  return plan;
}

export async function executeDistributePhotoLayers(
  studio: StudioStateController,
  project: ProjectSnapshotDto_Serialize | null,
  targetLayers: readonly LayerDto_Serialize[],
  axis: LayerDistributeAxis,
  options?: {
    onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  },
): Promise<LayerPositionPlanItem[]> {
  if (!project || targetLayers.length < 3) return [];
  const proState = getPhotoProState();
  const canvasW = project.canvas.width;
  const canvasH = project.canvas.height;

  const layerById = new Map<string, LayerDto_Serialize>();
  const transformById = new Map<string, LayerTransformDto>();
  const boundsById = new Map<string, AlignableLayerBounds>();
  const boundsList: AlignableLayerBounds[] = [];

  for (const layer of targetLayers) {
    if (layer.locked) continue;
    const transform = resolveEffectiveLayerTransform(layer, proState);
    const bounds = buildLayerAlignableBounds(
      layer,
      transform,
      canvasW,
      canvasH,
      studio.loadedImages,
    );
    layerById.set(layer.id, layer);
    transformById.set(layer.id, transform);
    boundsById.set(layer.id, bounds);
    boundsList.push(bounds);
  }

  const plan = computeDistributeLayersPlan(boundsList, axis, canvasW, canvasH);

  for (const item of plan) {
    const layer = layerById.get(item.layerId);
    const currentTransform = transformById.get(item.layerId);
    const currentBounds = boundsById.get(item.layerId);
    if (!layer || !currentTransform || !currentBounds) continue;
    const dx = item.x - currentBounds.x;
    const dy = item.y - currentBounds.y;
    const nextTransform: LayerTransformDto = {
      ...currentTransform,
      offsetX: Math.round((currentTransform.offsetX ?? 0) + dx),
      offsetY: Math.round((currentTransform.offsetY ?? 0) + dy),
    };
    await executeSetLayerTransform(studio, layer, nextTransform, options?.onSetLayerTransform);
  }

  return plan;
}

function renderAlignmentIcon(id: LayerAlignmentKind) {
  switch (id) {
    case "left":
      return <AlignStartVertical className="h-3 w-3" strokeWidth={1.7} />;
    case "center_x":
      return <AlignCenterVertical className="h-3 w-3" strokeWidth={1.7} />;
    case "right":
      return <AlignEndVertical className="h-3 w-3" strokeWidth={1.7} />;
    case "top":
      return <AlignStartHorizontal className="h-3 w-3" strokeWidth={1.7} />;
    case "center_y":
      return <AlignCenterHorizontal className="h-3 w-3" strokeWidth={1.7} />;
    case "bottom":
      return <AlignEndHorizontal className="h-3 w-3" strokeWidth={1.7} />;
  }
}

function formatGuideLabel(guide: PhotoGuide): string {
  const axisLabel = guide.axis === "vertical" ? "縦" : "横";
  const pct = Math.round(guide.positionRatio * 1000) / 10;
  return `${axisLabel} ${pct}%`;
}

export function AlignDistributePopover({
  studio,
  project,
  selectedLayer,
  initialOpen = false,
  onSetLayerTransform,
}: AlignDistributePopoverProps) {
  const [open, setOpen] = useState(initialOpen);
  const rootRef = useRef<HTMLDivElement>(null);
  const projectId = project?.id ?? null;
  const guidesState = usePhotoGuidesState(projectId);

  const distributableLayers = useMemo(() => {
    if (!project) return [];
    return project.layers.filter((layer) => layer.visible && !layer.locked);
  }, [project]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const handlePointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      setOpen(false);
    };
    const handleClosePopovers = () => {
      setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener(CLOSE_PHOTO_POPOVERS_EVENT, handleClosePopovers);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(CLOSE_PHOTO_POPOVERS_EVENT, handleClosePopovers);
    };
  }, [open]);

  const canAlign = Boolean(project && selectedLayer && !selectedLayer.locked);
  const canDistribute = Boolean(project && distributableLayers.length >= 3);
  const activeGuideCount = guidesState.guides.length;

  return (
    <div ref={rootRef} className="relative flex items-center">
      <button
        type="button"
        data-testid="photo-guides-align-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="レイヤー整列・等間隔配置・ガイド線と吸着設定"
        onClick={() => setOpen((prev) => !prev)}
        className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] transition-colors ${
          open || (guidesState.visible && activeGuideCount > 0)
            ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        }`}
      >
        <AlignCenterVertical className="h-3 w-3" strokeWidth={1.6} />
        <span>整列・ガイド</span>
        {activeGuideCount > 0 && (
          <span
            data-testid="photo-guides-count-badge"
            className="rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] font-semibold text-[var(--tone-blue-fg)] tabular-nums"
          >
            {activeGuideCount}
          </span>
        )}
        <ChevronDown className="h-2.5 w-2.5" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="整列・等間隔・ガイド設定"
          data-testid="photo-guides-align-popover"
          className="absolute right-0 top-[calc(100%+4px)] z-20 w-[268px] space-y-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[11px] text-[var(--text-primary)] shadow-xl"
        >
          {/* Section 1: 6-way Align */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                レイヤー整列
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">
                {selectedLayer ? selectedLayer.name : "レイヤー未選択"}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {LAYER_ALIGNMENT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`align-layer-${opt.id}`}
                  disabled={!canAlign}
                  title={
                    canAlign
                      ? `選択レイヤーをキャンバス基準で${opt.label}`
                      : "表示・未ロックのレイヤーを選択すると整列できます"
                  }
                  onClick={() => {
                    if (!selectedLayer) return;
                    void executeAlignPhotoLayers(studio, project, [selectedLayer], opt.id, {
                      reference: "canvas",
                      onSetLayerTransform,
                    });
                  }}
                  className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {renderAlignmentIcon(opt.id)}
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="h-[1px] bg-[var(--border-subtle)]" />

          {/* Section 2: 2-way Distribute */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                等間隔配置
              </span>
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                対象 {distributableLayers.length}枚
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {LAYER_DISTRIBUTE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`distribute-layers-${opt.id}`}
                  disabled={!canDistribute}
                  title={
                    canDistribute
                      ? `表示中の未ロックレイヤーを${opt.label}に配置`
                      : "3枚以上の表示・未ロックレイヤーがあるときに有効です"
                  }
                  onClick={() => {
                    if (!canDistribute) return;
                    void executeDistributePhotoLayers(
                      studio,
                      project,
                      distributableLayers,
                      opt.id,
                      { onSetLayerTransform },
                    );
                  }}
                  className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {opt.id === "horizontal" ? (
                    <AlignHorizontalSpaceAround className="h-3 w-3" strokeWidth={1.7} />
                  ) : (
                    <AlignVerticalSpaceAround className="h-3 w-3" strokeWidth={1.7} />
                  )}
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="h-[1px] bg-[var(--border-subtle)]" />

          {/* Section 3: Guides & Smart Snapping */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                ガイド線・吸着
              </span>
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                {activeGuideCount}本
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="guides-visible-toggle"
                aria-pressed={guidesState.visible}
                onClick={() => photoGuidesStoreActions.toggleVisible(projectId)}
                className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                  guidesState.visible
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {guidesState.visible ? (
                  <Eye className="h-3 w-3" strokeWidth={1.7} />
                ) : (
                  <EyeOff className="h-3 w-3" strokeWidth={1.7} />
                )}
                <span>ガイド表示</span>
              </button>

              <button
                type="button"
                data-testid="guides-snap-toggle"
                aria-pressed={guidesState.snapEnabled}
                onClick={() => photoGuidesStoreActions.toggleSnapEnabled(projectId)}
                className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                  guidesState.snapEnabled
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Magnet className="h-3 w-3" strokeWidth={1.7} />
                <span>吸着 (スナップ)</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="guides-add-vertical-btn"
                onClick={() => photoGuidesStoreActions.addGuide(projectId, "vertical")}
                className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-2.5 w-2.5" />
                <span>縦ガイド追加</span>
              </button>
              <button
                type="button"
                data-testid="guides-add-horizontal-btn"
                onClick={() => photoGuidesStoreActions.addGuide(projectId, "horizontal")}
                className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-2.5 w-2.5" />
                <span>横ガイド追加</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {PHOTO_GUIDE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`guides-preset-${preset.id}`}
                  title={preset.description}
                  onClick={() => photoGuidesStoreActions.applyPreset(projectId, preset.id)}
                  className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {activeGuideCount > 0 && (
              <div
                data-testid="guides-active-list"
                className="max-h-20 space-y-0.5 overflow-y-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-1"
              >
                {guidesState.guides.map((guide) => (
                  <div
                    key={guide.id}
                    className="flex items-center justify-between rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="tabular-nums">{formatGuideLabel(guide)}</span>
                    <button
                      type="button"
                      aria-label={`${formatGuideLabel(guide)} を削除`}
                      onClick={() => photoGuidesStoreActions.removeGuide(projectId, guide.id)}
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              data-testid="guides-clear-all-btn"
              disabled={activeGuideCount === 0}
              onClick={() => photoGuidesStoreActions.clearGuides(projectId)}
              className="flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Trash2 className="h-2.5 w-2.5" />
              <span>全ガイド消去</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
