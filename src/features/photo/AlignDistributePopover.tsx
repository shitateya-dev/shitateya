import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  BookmarkPlus,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  Magnet,
  Plus,
  Redo2,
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
  useMemo,
  useRef,
  useState,
} from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  LayerDto_Serialize,
  LayerTransformDto,
  ProjectSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  areGuideLayoutSnapshotsEqual,
  buildGuideLayoutSnapshot,
  computeGuideLayoutDiff,
  createGuideLayoutHistory,
  createGuideLayoutPreset,
  filterGuideLayoutPresets,
  formatGuideLayoutPackJson,
  formatGuideLayoutPlanCsv,
  formatGuideLayoutPlanMarkdown,
  GUIDE_LAYOUT_HISTORY_MAX,
  type GuideLayoutImportConflictPolicy,
  type GuideLayoutPreset,
  type GuideLayoutSnapshot,
  importGuideLayoutPackJson,
  loadGuideLayoutPresets,
  pushGuideLayoutHistory,
  redoGuideLayoutHistory,
  removeGuideLayoutPreset,
  saveGuideLayoutPresets,
  toggleGuideLayoutFavorite,
  undoGuideLayoutHistory,
} from "./guideLayoutPresetStore";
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

type GuideShareFormat = "markdown" | "csv" | "json";

function applySnapshotToPhotoGuidesStore(
  projectId: string | null,
  snapshot: GuideLayoutSnapshot,
): void {
  photoGuidesStoreActions.clearGuides(projectId);
  for (const guide of snapshot.guides) {
    photoGuidesStoreActions.addGuide(projectId, guide.axis, guide.positionRatio);
  }
  photoGuidesStoreActions.setVisible(projectId, snapshot.visible);
  photoGuidesStoreActions.setSnapEnabled(projectId, snapshot.snapEnabled);
}

function triggerTextFileDownload(filename: string, content: string, mimeType: string): void {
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

const DISABLED_CTRL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export function AlignDistributePopover({
  studio,
  project,
  selectedLayer,
  initialOpen = false,
  onSetLayerTransform,
}: AlignDistributePopoverProps) {
  const [open, setOpen] = useState(initialOpen);
  const rootRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectId = project?.id ?? null;
  const guidesState = usePhotoGuidesState(projectId);

  const currentSnapshot = useMemo(
    () =>
      buildGuideLayoutSnapshot(guidesState.guides, guidesState.visible, guidesState.snapEnabled),
    [guidesState.guides, guidesState.visible, guidesState.snapEnabled],
  );

  const [history, setHistory] = useState(() => createGuideLayoutHistory(currentSnapshot));
  const pendingTargetRef = useRef<GuideLayoutSnapshot | null>(null);
  const prevProjectIdRef = useRef<string | null>(projectId);

  const [snapshotA, setSnapshotA] = useState<GuideLayoutSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<GuideLayoutSnapshot | null>(null);

  const [presetsDrawerOpen, setPresetsDrawerOpen] = useState(false);
  const [shareDrawerOpen, setShareDrawerOpen] = useState(false);

  const [presets, setPresets] = useState<GuideLayoutPreset[]>(
    () => loadGuideLayoutPresets().presets,
  );
  const [corruptNotice, setCorruptNotice] = useState<string | null>(() => {
    const initial = loadGuideLayoutPresets();
    if (initial.storageCorrupt) {
      return "保存されていた独自ガイド構成が破損していたため、初期状態で読み込みました。";
    }
    if (initial.recoveredCorruptCount > 0) {
      return `破損していた項目 ${initial.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });

  const [presetQuery, setPresetQuery] = useState("");
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetNotice, setPresetNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  const [shareFormat, setShareFormat] = useState<GuideShareFormat>("markdown");
  const [shareNotice, setShareNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [importPolicy, setImportPolicy] = useState<GuideLayoutImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  // Sync history when project switches or guides change
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      pendingTargetRef.current = null;
      setHistory(createGuideLayoutHistory(currentSnapshot));
      setSnapshotA(null);
      setSnapshotB(null);
      return;
    }
    const pending = pendingTargetRef.current;
    if (pending) {
      if (areGuideLayoutSnapshotsEqual(currentSnapshot, pending)) {
        pendingTargetRef.current = null;
      }
      return;
    }
    setHistory((prev) => pushGuideLayoutHistory(prev, currentSnapshot));
  }, [projectId, currentSnapshot]);

  const applySnapshot = useCallback(
    (target: GuideLayoutSnapshot, recordHistory: boolean) => {
      pendingTargetRef.current = target;
      if (recordHistory) {
        setHistory((prev) => pushGuideLayoutHistory(prev, target));
      }
      applySnapshotToPhotoGuidesStore(projectId, target);
    },
    [projectId],
  );

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    const nextHistory = undoGuideLayoutHistory(history);
    const target = nextHistory.entries[nextHistory.index];
    if (!target) return;
    setHistory(nextHistory);
    pendingTargetRef.current = target;
    applySnapshotToPhotoGuidesStore(projectId, target);
  }, [canUndo, history, projectId]);

  const handleRedo = useCallback(() => {
    if (!canRedo) return;
    const nextHistory = redoGuideLayoutHistory(history);
    const target = nextHistory.entries[nextHistory.index];
    if (!target) return;
    setHistory(nextHistory);
    pendingTargetRef.current = target;
    applySnapshotToPhotoGuidesStore(projectId, target);
  }, [canRedo, history, projectId]);

  const abDiff = useMemo(
    () => computeGuideLayoutDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const filteredPresets = useMemo(
    () => filterGuideLayoutPresets(presets, presetQuery),
    [presets, presetQuery],
  );

  const jsonExportResult = useMemo(() => formatGuideLayoutPackJson(presets), [presets]);

  const sharePreviewText = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatGuideLayoutPlanMarkdown(currentSnapshot, presets);
    }
    if (shareFormat === "csv") {
      return formatGuideLayoutPlanCsv(currentSnapshot, presets);
    }
    return jsonExportResult.ok ? jsonExportResult.json : "";
  }, [shareFormat, currentSnapshot, presets, jsonExportResult]);

  const handleSavePreset = useCallback(() => {
    const res = createGuideLayoutPreset(
      {
        label: presetNameInput,
        memo: presetMemoInput,
        guides: currentSnapshot.guides,
        visible: currentSnapshot.visible,
        snapEnabled: currentSnapshot.snapEnabled,
      },
      presets,
    );
    if (!res.ok) {
      setPresetNotice({ kind: "error", text: res.error });
      return;
    }
    saveGuideLayoutPresets(res.nextPresets);
    setPresets(res.nextPresets);
    setPresetNameInput("");
    setPresetMemoInput("");
    setPresetNotice({ kind: "ok", text: `「${res.preset.label}」を保存しました。` });
  }, [presetNameInput, presetMemoInput, currentSnapshot, presets]);

  const handlePresetInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter") return;
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      handleSavePreset();
    },
    [handleSavePreset],
  );

  const handleToggleFavorite = useCallback(
    (presetId: string) => {
      const next = toggleGuideLayoutFavorite(presets, presetId);
      saveGuideLayoutPresets(next);
      setPresets(next);
    },
    [presets],
  );

  const handleDeletePreset = useCallback(
    (preset: GuideLayoutPreset) => {
      const next = removeGuideLayoutPreset(presets, preset.id);
      saveGuideLayoutPresets(next);
      setPresets(next);
      setPresetNotice({ kind: "ok", text: `「${preset.label}」を削除しました。` });
    },
    [presets],
  );

  const handleCopyShare = useCallback(async () => {
    if (shareFormat === "json" && !jsonExportResult.ok) {
      setShareNotice({
        kind: "error",
        text: jsonExportResult.error ?? "JSON書き出しできません。",
      });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreviewText);
        setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} をコピーしました。` });
      } else {
        setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
      }
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
    }
  }, [shareFormat, jsonExportResult, sharePreviewText]);

  const handleDownloadShare = useCallback(() => {
    if (shareFormat === "json" && !jsonExportResult.ok) {
      setShareNotice({
        kind: "error",
        text: jsonExportResult.error ?? "JSON書き出しできません。",
      });
      return;
    }
    if (shareFormat === "markdown") {
      triggerTextFileDownload(
        "layout-guides-spec.md",
        sharePreviewText,
        "text/markdown;charset=utf-8",
      );
    } else if (shareFormat === "csv") {
      triggerTextFileDownload("layout-guides-spec.csv", sharePreviewText, "text/csv;charset=utf-8");
    } else {
      triggerTextFileDownload(
        "layout-guides-pack.json",
        sharePreviewText,
        "application/json;charset=utf-8",
      );
    }
    setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} を書き出しました。` });
  }, [shareFormat, jsonExportResult, sharePreviewText]);

  const handleImportJson = useCallback(() => {
    const result = importGuideLayoutPackJson(importJsonText, presets, importPolicy);
    if (!result.ok) {
      setImportNotice({ kind: "error", text: result.error ?? "取り込みに失敗しました。" });
      return;
    }
    saveGuideLayoutPresets(result.nextPresets);
    setPresets(result.nextPresets);
    const { added, overwritten, renamed, skipped, rejected } = result.summary;
    setImportNotice({
      kind: "ok",
      text: `追加${added}・上書き${overwritten}・別名${renamed}・スキップ${skipped}・除外${rejected}`,
    });
    setImportJsonText("");
  }, [importJsonText, presets, importPolicy]);

  const handleImportFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setImportNotice(null);
      }
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  }, []);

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
          className="absolute right-0 top-[calc(100%+4px)] z-20 max-h-[min(580px,calc(100vh-110px))] w-[280px] max-w-[calc(100vw-16px)] space-y-2.5 overflow-y-auto rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[11px] text-[var(--text-primary)] shadow-xl"
        >
          {/* Section 1: 6-way Align */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                レイヤー整列
              </span>
              <span className="truncate pl-2 text-[10px] text-[var(--text-secondary)]">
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
                  className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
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
              <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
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
                  className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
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
              <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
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
                      className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:text-[var(--btn-danger-fg)]"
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
              className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CTRL_CLS}`}
            >
              <Trash2 className="h-2.5 w-2.5" />
              <span>全ガイド消去</span>
            </button>
          </div>

          <div className="h-[1px] bg-[var(--border-subtle)]" />

          {/* Section 4: History, A/B Comparison, Custom Presets & Share Toggles */}
          <div data-testid="guide-layout-ops-toolbar" className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="guide-layout-undo-btn"
                  disabled={!canUndo}
                  title="ガイド構成を1つ戻す"
                  onClick={handleUndo}
                  className={`flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  data-testid="guide-layout-redo-btn"
                  disabled={!canRedo}
                  title="ガイド構成を1つ進む"
                  onClick={handleRedo}
                  className={`flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
                >
                  <Redo2 className="h-2.5 w-2.5" />
                  <span>進む</span>
                </button>
              </div>
              <span
                data-testid="guide-layout-history-count"
                className="text-[10px] text-[var(--text-secondary)] tabular-nums"
                title={`保持中の履歴: ${history.entries.length} 件 / 最大 ${GUIDE_LAYOUT_HISTORY_MAX} 手`}
              >
                履歴 {history.index + 1}/{GUIDE_LAYOUT_HISTORY_MAX}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="guide-layout-record-a-btn"
                onClick={() => setSnapshotA(currentSnapshot)}
                className="flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                案A記録
              </button>
              <button
                type="button"
                data-testid="guide-layout-apply-a-btn"
                disabled={!snapshotA}
                onClick={() => snapshotA && applySnapshot(snapshotA, true)}
                className={`flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
              >
                案A
              </button>
              <button
                type="button"
                data-testid="guide-layout-record-b-btn"
                onClick={() => setSnapshotB(currentSnapshot)}
                className="flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                案B記録
              </button>
              <button
                type="button"
                data-testid="guide-layout-apply-b-btn"
                disabled={!snapshotB}
                onClick={() => snapshotB && applySnapshot(snapshotB, true)}
                className={`flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
              >
                案B
              </button>
              {snapshotA && snapshotB && (
                <span
                  data-testid="guide-layout-ab-diff-badge"
                  className="ml-auto rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
                  title={
                    abDiff.fields.length > 0
                      ? `差分項目: ${abDiff.fields.join(", ")}`
                      : "案Aと案Bは同じ構成です"
                  }
                >
                  差分 {abDiff.count}項目
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="guide-layout-presets-toggle"
                aria-expanded={presetsDrawerOpen}
                onClick={() => setPresetsDrawerOpen((prev) => !prev)}
                className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                  presetsDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <BookmarkPlus className="h-3 w-3" strokeWidth={1.7} />
                <span className="tabular-nums">独自構成 ({presets.length})</span>
              </button>
              <button
                type="button"
                data-testid="guide-layout-share-toggle"
                aria-expanded={shareDrawerOpen}
                onClick={() => setShareDrawerOpen((prev) => !prev)}
                className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                  shareDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-3 w-3" strokeWidth={1.7} />
                <span>共有</span>
              </button>
            </div>
          </div>

          {/* Collapsible Custom Guide Presets Drawer */}
          {presetsDrawerOpen && (
            <div
              data-testid="guide-layout-presets-drawer"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
            >
              {corruptNotice && (
                <div
                  role="status"
                  data-testid="guide-layout-corrupt-notice"
                  className="flex items-start justify-between gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  <span>{corruptNotice}</span>
                  <button
                    type="button"
                    aria-label="復旧通知を閉じる"
                    onClick={() => setCorruptNotice(null)}
                    className="shrink-0 rounded-[2px] text-[var(--tone-amber-fg)] hover:opacity-80"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              )}

              <div className="relative">
                <Search className="pointer-events-none absolute left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="guide-layout-preset-search"
                  value={presetQuery}
                  onChange={(e) => setPresetQuery(e.target.value)}
                  placeholder="構成名・メモ・本数で検索"
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <input
                  type="text"
                  data-testid="guide-layout-preset-name"
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  onKeyDown={handlePresetInputKeyDown}
                  placeholder="構成名 (例: SNS縦サムネ)"
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <div className="flex gap-1">
                  <input
                    type="text"
                    data-testid="guide-layout-preset-memo"
                    value={presetMemoInput}
                    onChange={(e) => setPresetMemoInput(e.target.value)}
                    onKeyDown={handlePresetInputKeyDown}
                    placeholder="任意メモ (用途・注意点)"
                    className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="guide-layout-preset-save-btn"
                    onClick={handleSavePreset}
                    className="flex h-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    保存
                  </button>
                </div>
              </div>

              {presetNotice && (
                <div
                  role={presetNotice.kind === "error" ? "alert" : "status"}
                  data-testid="guide-layout-preset-notice"
                  className={`rounded-[2px] border px-1.5 py-1 text-[10px] ${
                    presetNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {presetNotice.text}
                </div>
              )}

              <p className="text-[10px] leading-snug text-[var(--text-secondary)]">
                既定3種（中央クロス・三分割・余白5%）は削除・上書きから保護されます。
              </p>

              <div
                data-testid="guide-layout-preset-list"
                className="max-h-36 space-y-1 overflow-y-auto"
              >
                {filteredPresets.length === 0 ? (
                  <p className="py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                    {presets.length === 0
                      ? "保存済みの独自構成はありません。"
                      : "条件に一致する独自構成がありません。"}
                  </p>
                ) : (
                  filteredPresets.map((item) => (
                    <div
                      key={item.id}
                      data-testid="guide-layout-preset-item"
                      className="flex items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
                    >
                      <button
                        type="button"
                        aria-label={`${item.label} をお気に入り${item.favorite ? "解除" : "登録"}`}
                        aria-pressed={item.favorite}
                        onClick={() => handleToggleFavorite(item.id)}
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
                          item.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        <Star
                          className="h-3 w-3"
                          fill={item.favorite ? "currentColor" : "none"}
                          strokeWidth={1.7}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          applySnapshot(
                            {
                              guides: item.guides,
                              visible: item.visible,
                              snapEnabled: item.snapEnabled,
                            },
                            true,
                          );
                          setPresetNotice({
                            kind: "ok",
                            text: `「${item.label}」を適用しました。`,
                          });
                        }}
                        className="min-w-0 flex-1 text-left hover:text-[var(--text-primary)]"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                            {item.label}
                          </span>
                          <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                            {item.guides.length}本
                          </span>
                        </div>
                        {item.memo && (
                          <div className="truncate text-[10px] text-[var(--text-secondary)]">
                            {item.memo}
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`${item.label} を削除`}
                        onClick={() => handleDeletePreset(item)}
                        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
          {shareDrawerOpen && (
            <div
              data-testid="guide-layout-share-drawer"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
            >
              <div className="grid grid-cols-3 gap-1">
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
                    data-testid={`guide-layout-share-tab-${tab.id}`}
                    aria-pressed={shareFormat === tab.id}
                    onClick={() => {
                      setShareFormat(tab.id);
                      setShareNotice(null);
                    }}
                    className={`flex h-[22px] items-center justify-center rounded-[2px] border text-[10px] ${
                      shareFormat === tab.id
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {shareFormat === "json" && !jsonExportResult.ok ? (
                <div
                  role="status"
                  data-testid="guide-layout-share-empty-guard"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {jsonExportResult.error}
                </div>
              ) : (
                <textarea
                  readOnly
                  data-testid="guide-layout-share-preview"
                  value={sharePreviewText}
                  rows={4}
                  aria-label="レイアウトガイド仕様表プレビュー"
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              )}

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="guide-layout-share-copy-btn"
                  onClick={() => void handleCopyShare()}
                  className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="guide-layout-share-download-btn"
                  onClick={handleDownloadShare}
                  className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>書出</span>
                </button>
              </div>

              {shareNotice && (
                <div
                  role={shareNotice.kind === "error" ? "alert" : "status"}
                  data-testid="guide-layout-share-notice"
                  className={`rounded-[2px] border px-1.5 py-1 text-[10px] ${
                    shareNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareNotice.text}
                </div>
              )}

              <div className="h-[1px] bg-[var(--border-subtle)]" />

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="guide-layout-import-policy"
                    className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
                  >
                    重複時の扱い:
                  </label>
                  <select
                    id="guide-layout-import-policy"
                    data-testid="guide-layout-import-policy"
                    value={importPolicy}
                    onChange={(e) =>
                      setImportPolicy(e.target.value as GuideLayoutImportConflictPolicy)
                    }
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                </div>

                <textarea
                  data-testid="guide-layout-import-input"
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  rows={2}
                  placeholder="取り込む JSON 構成パックを貼り付け"
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  className="hidden"
                />

                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    data-testid="guide-layout-import-file-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>ファイル選択</span>
                  </button>
                  <button
                    type="button"
                    data-testid="guide-layout-import-btn"
                    onClick={handleImportJson}
                    className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    取り込み
                  </button>
                </div>

                {importNotice && (
                  <div
                    role={importNotice.kind === "error" ? "alert" : "status"}
                    data-testid="guide-layout-import-notice"
                    className={`rounded-[2px] border px-1.5 py-1 text-[10px] ${
                      importNotice.kind === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {importNotice.text}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
