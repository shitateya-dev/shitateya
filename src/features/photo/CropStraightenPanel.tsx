import {
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Crop,
  Download,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Redo2,
  RotateCcw,
  RotateCw,
  Search,
  Share2,
  ShieldCheck,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import {
  CROP_ASPECT_PRESETS,
  CROP_GUIDE_OVERLAYS,
  type CropAspectPresetId,
  type CropGuideOverlay,
  type CropStraightenConfig,
  computeEffectiveCropOutputDimensions,
  hasActiveCropStraighten,
  isIdentityCropStraightenConfig,
  resetCropStraightenConfig,
  rotateCrop90,
  STRAIGHTEN_MAX_DEG,
  STRAIGHTEN_MIN_DEG,
  selectCropAspectPreset,
  setAutoConstrainedInscribed,
  setCropGuideOverlay,
  setStraightenAngle,
  swapCropOrientation,
  toggleCropFlip,
  toggleCropStraightenEnabled,
  updateCropRect,
} from "./cropStraightenEngine";
import {
  applyCropStraightenCoreParams,
  areCropStraightenParamsEqual,
  CROP_STRAIGHTEN_UNDO_LIMIT,
  type CropStraightenCoreParams,
  type CropStraightenImportDuplicatePolicy,
  type CropStraightenRecipe,
  cloneCropStraightenParams,
  copyCropStraightenParamsToClipboard,
  countCropStraightenParamsDiff,
  deleteCropStraightenRecipe,
  exportCropStraightenPackJson,
  extractCropStraightenParams,
  filterCropStraightenRecipes,
  importCropStraightenPackJson,
  loadCropStraightenRecipes,
  readCropStraightenParamsFromClipboard,
  saveCropStraightenRecipe,
  toggleCropStraightenFavorite,
} from "./cropStraightenPresetStore";
import { PhotoExportPreflightStudioPanel } from "./PhotoExportPreflightStudioPanel";

export interface CropStraightenPanelProps {
  canvasWidth: number;
  canvasHeight: number;
  config: CropStraightenConfig;
  disabled?: boolean;
  onChange: (next: CropStraightenConfig) => void;
  onApply?: (config: CropStraightenConfig) => void;
  onReset?: () => void;
  /** Optional photo/layer/project scope key to reset panel-local undo/AB state on external switch */
  scopeKey?: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function formatRecipeSummary(params: CropStraightenCoreParams): string {
  const parts: string[] = [];
  if (params.customRatio && Number.isFinite(params.customRatio)) {
    const presetMeta = CROP_ASPECT_PRESETS.find((item) => item.id === params.aspectPreset);
    if (presetMeta?.id.includes(":")) {
      const [wPart, hPart] = presetMeta.id.split(":");
      parts.push(`${hPart}:${wPart}`);
    } else {
      parts.push(`${params.customRatio.toFixed(2)}:1`);
    }
  } else {
    parts.push(
      CROP_ASPECT_PRESETS.find((item) => item.id === params.aspectPreset)?.label ?? "自由",
    );
  }
  if (Math.abs(params.straightenDeg) >= 0.05) {
    parts.push(formatStraightenDeg(params.straightenDeg));
  }
  if (params.rotate90Steps !== 0) {
    parts.push(`回転${params.rotate90Steps * 90}°`);
  }
  if (params.flipHorizontal) parts.push("左右反転");
  if (params.flipVertical) parts.push("上下反転");
  const guideLabel = CROP_GUIDE_OVERLAYS.find((g) => g.id === params.guideOverlay)?.label;
  if (guideLabel) parts.push(guideLabel);
  return parts.join(" · ");
}

const STRAIGHTEN_RULER_TICKS = [-45, -30, -15, 0, 15, 30, 45] as const;
const GOLDEN_RATIO_A = 0.381966;
const GOLDEN_RATIO_B = 1 - GOLDEN_RATIO_A;

function formatStraightenDeg(angleDeg: number): string {
  const fixed = angleDeg.toFixed(1);
  if (angleDeg > 0.04) return `+${fixed}°`;
  if (Math.abs(angleDeg) < 0.05) return "0.0°";
  return `${fixed}°`;
}

function formatAspectBadge(config: CropStraightenConfig): string {
  if (config.customRatio && Number.isFinite(config.customRatio)) {
    const presetMeta = CROP_ASPECT_PRESETS.find((item) => item.id === config.aspectPreset);
    if (presetMeta?.id.includes(":")) {
      const [wPart, hPart] = presetMeta.id.split(":");
      return `${hPart}:${wPart}`;
    }
    return `${config.customRatio.toFixed(2)}:1`;
  }
  const presetMeta = CROP_ASPECT_PRESETS.find((item) => item.id === config.aspectPreset);
  return presetMeta?.label ?? "自由";
}

function GuideOverlayLines({ overlay }: { overlay: CropGuideOverlay }) {
  if (overlay === "none") return null;

  if (overlay === "thirds") {
    return (
      <g
        data-testid="crop-guide-lines-thirds"
        stroke="rgba(255, 255, 255, 0.55)"
        strokeWidth="0.75"
      >
        <line x1="33.333%" y1="0%" x2="33.333%" y2="100%" />
        <line x1="66.667%" y1="0%" x2="66.667%" y2="100%" />
        <line x1="0%" y1="33.333%" x2="100%" y2="33.333%" />
        <line x1="0%" y1="66.667%" x2="100%" y2="66.667%" />
      </g>
    );
  }

  if (overlay === "golden") {
    const a = `${(GOLDEN_RATIO_A * 100).toFixed(3)}%`;
    const b = `${(GOLDEN_RATIO_B * 100).toFixed(3)}%`;
    return (
      <g data-testid="crop-guide-lines-golden" stroke="rgba(245, 200, 96, 0.65)" strokeWidth="0.75">
        <line x1={a} y1="0%" x2={a} y2="100%" />
        <line x1={b} y1="0%" x2={b} y2="100%" />
        <line x1="0%" y1={a} x2="100%" y2={a} />
        <line x1="0%" y1={b} x2="100%" y2={b} />
      </g>
    );
  }

  if (overlay === "diagonal") {
    return (
      <g
        data-testid="crop-guide-lines-diagonal"
        stroke="rgba(255, 255, 255, 0.5)"
        strokeWidth="0.75"
      >
        <line x1="0%" y1="0%" x2="100%" y2="100%" />
        <line x1="100%" y1="0%" x2="0%" y2="100%" />
      </g>
    );
  }

  return (
    <g data-testid="crop-guide-lines-grid" stroke="rgba(255, 255, 255, 0.35)" strokeWidth="0.6">
      {[16.667, 33.333, 50, 66.667, 83.333].map((pct) => (
        <g key={pct}>
          <line x1={`${pct}%`} y1="0%" x2={`${pct}%`} y2="100%" />
          <line x1="0%" y1={`${pct}%`} x2="100%" y2={`${pct}%`} />
        </g>
      ))}
    </g>
  );
}

/**
 * Classic Photoshop / Lightroom Non-Destructive Crop & Straighten Studio Panel.
 * Dark neutral studio layout featuring aspect presets, orientation swap,
 * straighten dial (-45°..+45°) with tick ruler & auto-inscribed guard,
 * 90° rotation, H/V flip, miniature guide-overlay crop frame preview,
 * live output pixel readout, bypass toggle, Apply, and Reset.
 */
export function CropStraightenPanel({
  canvasWidth,
  canvasHeight,
  config,
  disabled = false,
  onChange,
  onApply,
  onReset,
  scopeKey,
}: CropStraightenPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts();
  const [dragPreviewConfig, setDragPreviewConfig] = useState<CropStraightenConfig | null>(null);
  const currentParams = useMemo(() => extractCropStraightenParams(config), [config]);

  // Custom composition recipes, shared clipboard, A/B compare, dedicated Undo/Redo & JSON share
  const [recipeStore, setRecipeStore] = useState(() => loadCropStraightenRecipes());
  const [recipeNameInput, setRecipeNameInput] = useState("");
  const [recipeNoteInput, setRecipeNoteInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(
    () => readCropStraightenParamsFromClipboard() !== null,
  );
  const [undoStack, setUndoStack] = useState<CropStraightenCoreParams[]>([]);
  const [redoStack, setRedoStack] = useState<CropStraightenCoreParams[]>([]);
  const [slotA, setSlotA] = useState<CropStraightenCoreParams | null>(null);
  const [slotB, setSlotB] = useState<CropStraightenCoreParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("B");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareJson, setShareJson] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] =
    useState<CropStraightenImportDuplicatePolicy>("skip");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const lastEmittedParamsRef = useRef<CropStraightenCoreParams>(currentParams);
  const prevScopeRef = useRef<string | undefined>(scopeKey);

  const emitConfigChange = (
    nextConfig: CropStraightenConfig,
    options?: { recordUndo?: boolean },
  ) => {
    const nextParams = extractCropStraightenParams(nextConfig);
    lastEmittedParamsRef.current = cloneCropStraightenParams(nextParams);
    if (options?.recordUndo !== false && !areCropStraightenParamsEqual(currentParams, nextParams)) {
      setUndoStack((prev) => [...prev.slice(-(CROP_STRAIGHTEN_UNDO_LIMIT - 1)), currentParams]);
      setRedoStack([]);
    }
    onChange(nextConfig);
  };

  const latestPropsRef = useRef({
    config,
    canvasWidth,
    canvasHeight,
    onChange,
    emitConfigChange,
  });
  latestPropsRef.current = { config, canvasWidth, canvasHeight, onChange, emitConfigChange };

  // Reset undo/redo and A/B slots only on external scope switch or non-echo param change
  // (`enabled` bypass toggle stays completely independent).
  useEffect(() => {
    const scopeChanged = prevScopeRef.current !== scopeKey;
    const externalChanged = !areCropStraightenParamsEqual(
      currentParams,
      lastEmittedParamsRef.current,
    );
    if (scopeChanged || externalChanged) {
      prevScopeRef.current = scopeKey;
      lastEmittedParamsRef.current = currentParams;
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot("B");
    }
  }, [scopeKey, currentParams]);

  const dragOriginMetaRef = useRef<{
    startClientX: number;
    startClientY: number;
    startRectX: number;
    startRectY: number;
    rectWidth: number;
    rectHeight: number;
    stageWidth: number;
    stageHeight: number;
  } | null>(null);

  const cropDragControllerRef = useRef(
    createStudioDragSessionController<CropStraightenConfig, CropStraightenConfig>({
      hasChanged: (origin, draft) =>
        Math.abs(origin.rect.x - draft.rect.x) > 1e-6 ||
        Math.abs(origin.rect.y - draft.rect.y) > 1e-6 ||
        Math.abs(origin.rect.width - draft.rect.width) > 1e-6 ||
        Math.abs(origin.rect.height - draft.rect.height) > 1e-6,
      onCommit: (draft) => {
        dragOriginMetaRef.current = null;
        setDragPreviewConfig(null);
        latestPropsRef.current.emitConfigChange(draft);
      },
      onRestore: () => {
        dragOriginMetaRef.current = null;
        setDragPreviewConfig(null);
      },
      onCancel: () => {
        dragOriginMetaRef.current = null;
        setDragPreviewConfig(null);
      },
      onWindowPointerMove: (event, session) => {
        const meta = dragOriginMetaRef.current;
        if (!meta) return;
        const { canvasWidth: cw, canvasHeight: ch } = latestPropsRef.current;
        const dxNorm = (event.clientX - meta.startClientX) / Math.max(1, meta.stageWidth);
        const dyNorm = (event.clientY - meta.startClientY) / Math.max(1, meta.stageHeight);
        const nextCfg = updateCropRect(
          session.origin,
          {
            x: meta.startRectX + dxNorm,
            y: meta.startRectY + dyNorm,
            width: meta.rectWidth,
            height: meta.rectHeight,
          },
          cw,
          ch,
        );
        cropDragControllerRef.current.update(event.pointerId, nextCfg);
        setDragPreviewConfig(nextCfg);
      },
    }),
  );

  useEffect(() => {
    const ctrl = cropDragControllerRef.current;
    return () => {
      ctrl.dispose();
    };
  }, []);

  const controlsDisabled = disabled || !config.enabled;

  useEffect(() => {
    if (controlsDisabled) {
      if (cropDragControllerRef.current.isActive()) {
        cropDragControllerRef.current.cancel();
      }
      sliderDrafts.cancelActive();
    }
  }, [controlsDisabled, sliderDrafts]);

  const draftStraightenDeg = sliderDrafts.getValue("straightenDeg", config.straightenDeg);
  const displayConfig = dragPreviewConfig
    ? dragPreviewConfig
    : Math.abs(draftStraightenDeg - config.straightenDeg) > 1e-6
      ? setStraightenAngle(config, draftStraightenDeg, canvasWidth, canvasHeight)
      : config;

  const effective = computeEffectiveCropOutputDimensions(canvasWidth, canvasHeight, displayConfig);
  const isActive = hasActiveCropStraighten(config);
  const isIdentity = isIdentityCropStraightenConfig(config);

  const straightenBinding = controlsDisabled
    ? undefined
    : sliderDrafts.bindRange("straightenDeg", config.straightenDeg, undefined, (nextDeg) => {
        if (Math.abs(nextDeg - config.straightenDeg) > 1e-6) {
          emitConfigChange(setStraightenAngle(config, nextDeg, canvasWidth, canvasHeight));
        }
      });

  // Compute preview stage box dimensions (max 210x120 px keeping oriented aspect ratio)
  const previewMaxW = 212;
  const previewMaxH = 112;
  const orientedAspect =
    effective.orientedCanvasWidth / Math.max(1, effective.orientedCanvasHeight);
  const stageW =
    orientedAspect >= previewMaxW / previewMaxH
      ? previewMaxW
      : Math.max(48, Math.round(previewMaxH * orientedAspect));
  const stageH =
    orientedAspect >= previewMaxW / previewMaxH
      ? Math.max(48, Math.round(previewMaxW / orientedAspect))
      : previewMaxH;

  const cropLeftPct = effective.effectiveRect.x * 100;
  const cropTopPct = effective.effectiveRect.y * 100;
  const cropWidthPct = effective.effectiveRect.width * 100;
  const cropHeightPct = effective.effectiveRect.height * 100;

  const angleRatio =
    (displayConfig.straightenDeg - STRAIGHTEN_MIN_DEG) / (STRAIGHTEN_MAX_DEG - STRAIGHTEN_MIN_DEG);
  const angleFillLeftPct = Math.min(50, angleRatio * 100);
  const angleFillWidthPct = Math.abs(angleRatio * 100 - 50);
  const inscribedCoveragePct = Math.round(
    effective.inscribedBounds.width * effective.inscribedBounds.height * 100,
  );
  const rotationDegrees = config.rotate90Steps * 90;

  const handleToggleBypass = () => {
    if (disabled) return;
    onChange(toggleCropStraightenEnabled(config));
  };

  const handleSelectPreset = (preset: CropAspectPresetId) => {
    if (controlsDisabled) return;
    const next = selectCropAspectPreset(config, preset, canvasWidth, canvasHeight);
    if (
      next.aspectPreset === config.aspectPreset &&
      Math.abs(next.rect.x - config.rect.x) < 1e-6 &&
      Math.abs(next.rect.y - config.rect.y) < 1e-6 &&
      Math.abs(next.rect.width - config.rect.width) < 1e-6 &&
      Math.abs(next.rect.height - config.rect.height) < 1e-6
    ) {
      return;
    }
    emitConfigChange(next);
  };

  const handleSwapOrientation = () => {
    if (controlsDisabled) return;
    emitConfigChange(swapCropOrientation(config, canvasWidth, canvasHeight));
  };

  const handleStraightenReset = () => {
    if (controlsDisabled || Math.abs(config.straightenDeg) < 1e-6) return;
    emitConfigChange(setStraightenAngle(config, 0, canvasWidth, canvasHeight));
  };

  const handleToggleAutoInscribed = () => {
    if (controlsDisabled) return;
    emitConfigChange(
      setAutoConstrainedInscribed(
        config,
        !config.autoConstrainedInscribed,
        canvasWidth,
        canvasHeight,
      ),
    );
  };

  const handleRotate90 = (direction: "cw" | "ccw") => {
    if (controlsDisabled) return;
    emitConfigChange(rotateCrop90(config, direction, canvasWidth, canvasHeight));
  };

  const handleFlip = (axis: "horizontal" | "vertical") => {
    if (controlsDisabled) return;
    emitConfigChange(toggleCropFlip(config, axis));
  };

  const handleGuideChange = (overlay: CropGuideOverlay) => {
    if (controlsDisabled || overlay === config.guideOverlay) return;
    emitConfigChange(setCropGuideOverlay(config, overlay));
  };

  const handleUndo = () => {
    if (disabled || undoStack.length === 0) return;
    if (cropDragControllerRef.current.isActive()) cropDragControllerRef.current.cancel();
    sliderDrafts.cancelActive();
    const target = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(CROP_STRAIGHTEN_UNDO_LIMIT - 1)), currentParams]);
    emitConfigChange(applyCropStraightenCoreParams(config, target), { recordUndo: false });
    setFeedback({ kind: "ok", text: "切り抜き・傾き操作を元に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled || redoStack.length === 0) return;
    if (cropDragControllerRef.current.isActive()) cropDragControllerRef.current.cancel();
    sliderDrafts.cancelActive();
    const target = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(CROP_STRAIGHTEN_UNDO_LIMIT - 1)), currentParams]);
    emitConfigChange(applyCropStraightenCoreParams(config, target), { recordUndo: false });
    setFeedback({ kind: "ok", text: "切り抜き・傾き操作をやり直しました。" });
  };

  const handleCopy = () => {
    if (disabled) return;
    copyCropStraightenParamsToClipboard(currentParams);
    setHasClipboard(true);
    setFeedback({ kind: "ok", text: "現在の構図・傾き設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled) return;
    const copied = readCropStraightenParamsFromClipboard();
    if (!copied) {
      setHasClipboard(false);
      setFeedback({ kind: "error", text: "貼り付けできるコピー設定がありません。" });
      return;
    }
    if (cropDragControllerRef.current.isActive()) cropDragControllerRef.current.cancel();
    sliderDrafts.cancelActive();
    emitConfigChange(applyCropStraightenCoreParams(config, copied));
    setFeedback({ kind: "ok", text: "コピー済みの構図・傾き設定を貼り付けました。" });
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA(cloneCropStraightenParams(currentParams));
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "現在の構図を案Aに記録しました。" });
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    if (cropDragControllerRef.current.isActive()) cropDragControllerRef.current.cancel();
    sliderDrafts.cancelActive();
    if (activeSlot === "B") {
      setSlotB(cloneCropStraightenParams(currentParams));
      setActiveSlot("A");
      emitConfigChange(applyCropStraightenCoreParams(config, slotA), { recordUndo: false });
    } else {
      const targetB = slotB ?? currentParams;
      setActiveSlot("B");
      emitConfigChange(applyCropStraightenCoreParams(config, targetB), { recordUndo: false });
    }
  };

  const handleClearAb = () => {
    setSlotA(null);
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "比較用の案A控えを解除しました。" });
  };

  const handleSaveRecipe = () => {
    if (disabled) return;
    const res = saveCropStraightenRecipe(recipeStore, {
      name: recipeNameInput,
      note: recipeNoteInput,
      params: currentParams,
    });
    if (res.error || !res.savedRecipe) {
      setFeedback({ kind: "error", text: res.error ?? "保存に失敗しました。" });
      return;
    }
    setRecipeStore(res.nextState);
    setRecipeNameInput("");
    setRecipeNoteInput("");
    setFeedback({
      kind: "ok",
      text: res.updatedExisting
        ? `「${res.savedRecipe.name}」を更新しました。`
        : `「${res.savedRecipe.name}」を保存しました。`,
    });
  };

  const handleApplyRecipe = (recipe: CropStraightenRecipe) => {
    if (disabled) return;
    if (cropDragControllerRef.current.isActive()) cropDragControllerRef.current.cancel();
    sliderDrafts.cancelActive();
    emitConfigChange(applyCropStraightenCoreParams(config, recipe.params));
    setFeedback({ kind: "ok", text: `「${recipe.name}」を適用しました。` });
  };

  const handleToggleFavorite = (recipeId: string) => {
    if (disabled) return;
    setRecipeStore((prev) => toggleCropStraightenFavorite(prev, recipeId));
  };

  const handleDeleteRecipe = (recipe: CropStraightenRecipe) => {
    if (disabled) return;
    setRecipeStore((prev) => deleteCropStraightenRecipe(prev, recipe.id));
    setFeedback({ kind: "ok", text: `「${recipe.name}」を削除しました。` });
  };

  const handleExportPack = () => {
    if (disabled) return;
    const res = exportCropStraightenPackJson(recipeStore);
    if (res.error || !res.json) {
      setFeedback({ kind: "error", text: res.error ?? "書き出しに失敗しました。" });
      return;
    }
    setShareJson(res.json);
    setFeedback({ kind: "ok", text: `自作構図レシピ ${res.count}件を書き出しました。` });
  };

  const handleImportPack = () => {
    if (disabled) return;
    const res = importCropStraightenPackJson(recipeStore, shareJson, duplicatePolicy);
    if (res.error) {
      setFeedback({ kind: "error", text: res.error });
      return;
    }
    setRecipeStore(res.nextState);
    setFeedback({ kind: "ok", text: res.summary });
  };

  const handleReset = () => {
    if (disabled || (isIdentity && !onReset)) return;
    if (cropDragControllerRef.current.isActive()) cropDragControllerRef.current.cancel();
    sliderDrafts.cancelActive();
    const resetCfg = resetCropStraightenConfig(config.guideOverlay);
    const resetParams = extractCropStraightenParams(resetCfg);
    if (onReset) {
      lastEmittedParamsRef.current = cloneCropStraightenParams(resetParams);
      if (!areCropStraightenParamsEqual(currentParams, resetParams)) {
        setUndoStack((prev) => [...prev.slice(-(CROP_STRAIGHTEN_UNDO_LIMIT - 1)), currentParams]);
        setRedoStack([]);
      }
      onReset();
      return;
    }
    emitConfigChange(resetCfg);
  };

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    return activeSlot === "A"
      ? slotB
        ? countCropStraightenParamsDiff(slotA, slotB)
        : 0
      : countCropStraightenParamsDiff(slotA, currentParams);
  }, [slotA, slotB, activeSlot, currentParams]);

  const filteredRecipes = useMemo(
    () => filterCropStraightenRecipes(recipeStore, searchQuery, favoritesOnly),
    [recipeStore, searchQuery, favoritesOnly],
  );
  const favoriteSet = useMemo(() => new Set(recipeStore.favoriteIds), [recipeStore.favoriteIds]);

  const handleApply = () => {
    if (controlsDisabled || !isActive) return;
    onApply?.(config);
  };

  const handlePreviewPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (controlsDisabled) return;
    const originCfg = { ...config, rect: { ...effective.effectiveRect } };
    const started = cropDragControllerRef.current.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: originCfg,
      initialDraft: originCfg,
      target: e.currentTarget,
    });
    if (!started) return;
    dragOriginMetaRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRectX: effective.effectiveRect.x,
      startRectY: effective.effectiveRect.y,
      rectWidth: effective.effectiveRect.width,
      rectHeight: effective.effectiveRect.height,
      stageWidth: stageW,
      stageHeight: stageH,
    };
    setDragPreviewConfig(originCfg);
  };

  const handlePreviewPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const active = cropDragControllerRef.current.getActive();
    const meta = dragOriginMetaRef.current;
    if (!active || !meta || active.pointerId !== e.pointerId || controlsDisabled) return;
    const dxNorm = (e.clientX - meta.startClientX) / Math.max(1, meta.stageWidth);
    const dyNorm = (e.clientY - meta.startClientY) / Math.max(1, meta.stageHeight);
    const nextCfg = updateCropRect(
      active.origin,
      {
        x: meta.startRectX + dxNorm,
        y: meta.startRectY + dyNorm,
        width: meta.rectWidth,
        height: meta.rectHeight,
      },
      canvasWidth,
      canvasHeight,
    );
    cropDragControllerRef.current.update(e.pointerId, nextCfg);
    setDragPreviewConfig(nextCfg);
  };

  const handlePreviewPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    cropDragControllerRef.current.commit(e.pointerId);
  };

  const handlePreviewPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    cropDragControllerRef.current.cancel(e.pointerId);
  };

  return (
    <section
      data-testid="crop-straighten-panel"
      aria-label="切り抜き・傾き補正"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* Header Bar: Title + Status Badge + Enable/Bypass Toggle */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Crop className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
              <span className="truncate">切り抜き・傾き補正</span>
              <span
                data-testid="crop-straighten-status-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)]"
              >
                {!config.enabled ? "バイパス" : isActive ? "適用中" : "元のまま"}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="crop-straighten-bypass-toggle"
          aria-pressed={config.enabled}
          aria-label="切り抜き・傾き補正の有効切替"
          title={config.enabled ? "切り抜きを一時バイパスして元画像を表示" : "切り抜きを有効化"}
          onClick={handleToggleBypass}
          className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
          <span>{config.enabled ? "有効" : "バイパス"}</span>
        </button>
      </div>

      {!config.enabled && (
        <div
          data-testid="crop-straighten-bypass-banner"
          className="rounded-[2px] border border-[var(--status-warn)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          非破壊バイパス中 — 元キャンバス（{canvasWidth} × {canvasHeight} px）を表示しています
        </div>
      )}

      {/* Quick Ops Bar: Undo / Redo / Copy / Paste / A/B Compare / JSON Share */}
      <div
        data-testid="crop-ops-bar"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="crop-undo-btn"
            onClick={handleUndo}
            title="直前の切り抜き・傾き操作を元に戻す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="crop-redo-btn"
            onClick={handleRedo}
            title="取り消した切り抜き・傾き操作をやり直す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            進む
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="crop-copy-btn"
            onClick={handleCopy}
            title="現在の構図・傾き設定をコピー"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="crop-paste-btn"
            onClick={handlePaste}
            title="コピー済みの構図・傾き設定を貼り付け"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            貼付
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="crop-ab-capture-a-btn"
            onClick={handleCaptureSlotA}
            className={`flex h-[22px] flex-1 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            案A控え
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="crop-ab-toggle-btn"
            aria-pressed={slotA !== null && activeSlot === "A"}
            onClick={handleToggleAb}
            className={`flex h-[22px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              slotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            {slotA ? (activeSlot === "A" ? "案A中" : "案B中") : "A/B"}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="crop-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className={`flex h-[22px] shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            共有
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1.5">
            <span
              data-testid="crop-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="crop-ab-clear-btn"
              onClick={handleClearAb}
              className={`shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}

        {feedback && (
          <output
            data-testid="crop-feedback"
            className={`block rounded-[2px] border px-1.5 py-1 text-[10px] ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
            }`}
          >
            {feedback.text}
          </output>
        )}

        {shareOpen && (
          <div
            data-testid="crop-share-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                構図パック共有
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="crop-export-btn"
                  onClick={handleExportPack}
                  className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  書出
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="crop-import-btn"
                  onClick={handleImportPack}
                  className={`flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  取込
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-[var(--text-secondary)]">重複時:</span>
              {(
                [
                  { id: "skip", label: "スキップ" },
                  { id: "overwrite", label: "上書き" },
                  { id: "rename", label: "別名追加" },
                ] as const
              ).map((opt) => {
                const selected = duplicatePolicy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`crop-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                      selected
                        ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <textarea
              data-testid="crop-share-textarea"
              aria-label="共有構図レシピパック JSON"
              value={shareJson}
              disabled={disabled}
              onChange={(e) => setShareJson(e.currentTarget.value)}
              placeholder="書き出し結果または取り込む JSON を貼り付け"
              rows={4}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Miniature Interactive Crop Frame Preview + Live Output Readout */}
      <div
        data-testid="crop-straighten-preview"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>切り抜き枠プレビュー</span>
          <span
            data-testid="crop-output-dimensions"
            className="font-mono text-[10px] font-medium text-[var(--text-primary)] tabular-nums"
          >
            {effective.width} × {effective.height} px
          </span>
        </div>

        <div className="flex items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[#141517] py-2">
          <div
            data-testid="crop-preview-stage"
            style={{ width: `${stageW}px`, height: `${stageH}px` }}
            className="relative overflow-hidden border border-[#3a3d45] bg-[#1e2025]"
          >
            {/* Rotated/Flipped Miniature Photo Surface */}
            <div
              data-testid="crop-preview-surface"
              style={{
                transform: `rotate(${config.enabled ? displayConfig.straightenDeg : 0}deg) scaleX(${config.enabled && config.flipHorizontal ? -1 : 1}) scaleY(${config.enabled && config.flipVertical ? -1 : 1})`,
              }}
              className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,#2c3440_0%,#394352_48%,#252c36_100%)]"
            >
              {/* Subtle horizon line so straighten tilt is immediately legible */}
              <div className="absolute inset-x-0 top-1/2 h-[1px] bg-[rgba(255,255,255,0.18)]" />
              <div className="absolute left-1/2 top-0 bottom-0 w-[1px] bg-[rgba(255,255,255,0.12)]" />
            </div>

            {/* Interactive Crop Frame with Guide Overlay */}
            <div
              data-testid="crop-preview-frame"
              onPointerDown={handlePreviewPointerDown}
              onPointerMove={handlePreviewPointerMove}
              onPointerUp={handlePreviewPointerUp}
              onPointerCancel={handlePreviewPointerCancel}
              onLostPointerCapture={handlePreviewPointerCancel}
              style={{
                left: `${cropLeftPct}%`,
                top: `${cropTopPct}%`,
                width: `${cropWidthPct}%`,
                height: `${cropHeightPct}%`,
                boxShadow: "0 0 0 999px rgba(0, 0, 0, 0.56)",
              }}
              title="ドラッグで切り抜き枠の位置を微調整"
              className={`absolute border border-[rgba(255,255,255,0.92)] ${
                controlsDisabled ? "cursor-default" : "cursor-move"
              }`}
            >
              <svg
                aria-hidden="true"
                className="pointer-events-none h-full w-full"
                preserveAspectRatio="none"
              >
                <GuideOverlayLines overlay={config.guideOverlay} />
              </svg>
              {/* Corner L-brackets */}
              <span className="pointer-events-none absolute -top-[1px] -left-[1px] h-2 w-2 border-t-2 border-l-2 border-white" />
              <span className="pointer-events-none absolute -top-[1px] -right-[1px] h-2 w-2 border-t-2 border-r-2 border-white" />
              <span className="pointer-events-none absolute -bottom-[1px] -left-[1px] h-2 w-2 border-b-2 border-l-2 border-white" />
              <span className="pointer-events-none absolute -bottom-[1px] -right-[1px] h-2 w-2 border-b-2 border-r-2 border-white" />
            </div>
          </div>
        </div>

        {/* Active Transform Readout Badges */}
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-1 font-mono tabular-nums">
            <span
              data-testid="crop-active-aspect-badge"
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0"
            >
              比率 {formatAspectBadge(config)}
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0">
              傾き {formatStraightenDeg(displayConfig.straightenDeg)}
            </span>
            {rotationDegrees !== 0 && (
              <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0">
                回転 {rotationDegrees}°
              </span>
            )}
            {config.flipHorizontal && (
              <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-0 text-[var(--text-primary)]">
                左右反転
              </span>
            )}
            {config.flipVertical && (
              <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-0 text-[var(--text-primary)]">
                上下反転
              </span>
            )}
          </div>
        </div>

        {/* Guide Overlay Strip */}
        <div className="grid grid-cols-5 gap-1 pt-0.5">
          {CROP_GUIDE_OVERLAYS.map((overlay) => {
            const selected = config.guideOverlay === overlay.id;
            return (
              <button
                key={overlay.id}
                type="button"
                disabled={controlsDisabled}
                data-crop-guide={overlay.id}
                aria-pressed={selected}
                onClick={() => handleGuideChange(overlay.id)}
                className={`h-[20px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {overlay.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Aspect Ratio Preset Strip + Swap Orientation */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            縦横比プリセット
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-swap-orientation-button"
            onClick={handleSwapOrientation}
            title="切り抜き比率の縦横を入れ替える"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            <span>横↔縦</span>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {CROP_ASPECT_PRESETS.map((preset) => {
            const selected = config.aspectPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={controlsDisabled}
                data-crop-aspect-preset={preset.id}
                aria-pressed={selected}
                onClick={() => handleSelectPreset(preset.id)}
                className={`h-[22px] rounded-[2px] border px-1 font-mono text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Straighten Angle Slider (-45°..+45°) with Tick Ruler + Auto-Inscribed Toggle */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            水平傾き補正（-45°〜+45°）
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="crop-straighten-angle-value"
              onDoubleClick={handleStraightenReset}
              title="ダブルクリックで 0.0° へリセット"
              className="min-w-[46px] cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {formatStraightenDeg(displayConfig.straightenDeg)}
            </button>
            <button
              type="button"
              disabled={controlsDisabled || Math.abs(config.straightenDeg) < 0.01}
              data-testid="crop-straighten-zero-button"
              onClick={handleStraightenReset}
              title="傾きを 0° に戻す"
              aria-label="傾き角度を 0° にリセット"
              className="flex h-4 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              0°
            </button>
          </div>
        </div>

        {/* Tick Ruler + Bipolar Range Slider */}
        <div className="space-y-0.5 pt-0.5">
          <div
            data-testid="crop-straighten-ruler"
            aria-hidden="true"
            className="flex items-end justify-between px-0.5 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
          >
            {STRAIGHTEN_RULER_TICKS.map((tick) => (
              <div key={tick} className="flex flex-col items-center gap-0.5">
                <span>{tick > 0 ? `+${tick}` : `${tick}`}</span>
                <span
                  className={`w-[1px] ${
                    tick === 0
                      ? "h-2 bg-[var(--accent-focus)]"
                      : tick % 15 === 0
                        ? "h-1.5 bg-[var(--border-default)]"
                        : "h-1 bg-[var(--border-subtle)]"
                  }`}
                />
              </div>
            ))}
          </div>

          <div className="relative flex h-4 items-center">
            <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
              <span className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] bg-[var(--text-muted)]" />
              <span
                className="absolute top-0 h-[2px] bg-[var(--accent-focus)]"
                style={{
                  left: `${angleFillLeftPct}%`,
                  width: `${angleFillWidthPct}%`,
                }}
              />
            </div>
            <input
              type="range"
              data-testid="crop-straighten-angle-slider"
              aria-label="傾き補正角度"
              min={STRAIGHTEN_MIN_DEG}
              max={STRAIGHTEN_MAX_DEG}
              step={0.1}
              value={displayConfig.straightenDeg}
              disabled={controlsDisabled}
              {...straightenBinding}
              onChange={(e) => straightenBinding?.onChange(e)}
              onDoubleClick={handleStraightenReset}
              className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        {/* Auto-Inscribed Toggle */}
        <button
          type="button"
          disabled={controlsDisabled}
          data-testid="crop-auto-inscribed-toggle"
          aria-pressed={config.autoConstrainedInscribed}
          onClick={handleToggleAutoInscribed}
          className={`flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-left text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.autoConstrainedInscribed
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <ShieldCheck className="h-3 w-3 shrink-0" />
            <span className="truncate">自動内側収め（四隅の黒余白を防ぐ）</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums">
            {config.autoConstrainedInscribed ? `ON · ${inscribedCoveragePct}%` : "OFF"}
          </span>
        </button>
      </div>

      {/* Quick Transform Buttons: 90° Rotate CCW/CW & Flip H/V */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">90°回転・反転</div>
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-rotate-ccw-button"
            onClick={() => handleRotate90("ccw")}
            title="反時計回りに 90° 回転"
            className="flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3" />
            <span>左90°</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-rotate-cw-button"
            onClick={() => handleRotate90("cw")}
            title="時計回りに 90° 回転"
            className="flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCw className="h-3 w-3" />
            <span>右90°</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-flip-h-button"
            aria-pressed={config.flipHorizontal}
            onClick={() => handleFlip("horizontal")}
            title="左右反転（ミラー）"
            className={`flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border px-1 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.flipHorizontal
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="h-3 w-3" />
            <span>左右反転</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-flip-v-button"
            aria-pressed={config.flipVertical}
            onClick={() => handleFlip("vertical")}
            title="上下反転"
            className={`flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border px-1 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.flipVertical
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipVertical2 className="h-3 w-3" />
            <span>上下反転</span>
          </button>
        </div>
      </div>

      {/* Footer Actions: Apply & Reset */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={controlsDisabled || !isActive}
          data-testid="crop-apply-button"
          onClick={handleApply}
          title="現在の切り抜き・傾き補正を確定"
          className="flex h-[26px] items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Check className="h-3 w-3 shrink-0" />
          <span>切り抜きを適用</span>
        </button>
        <button
          type="button"
          disabled={disabled || isIdentity}
          data-testid="crop-reset-button"
          onClick={handleReset}
          title="切り抜き・傾き・回転・反転をすべて初期状態へ戻す"
          className="flex h-[26px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {/* Custom Composition Recipes */}
      <div
        data-testid="crop-custom-recipes-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
            自作構図レシピ
          </span>
          <span
            data-testid="crop-custom-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {recipeStore.recipes.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            value={recipeNameInput}
            disabled={disabled}
            data-testid="crop-recipe-name-input"
            aria-label="自作構図レシピ名"
            maxLength={48}
            onChange={(e) => setRecipeNameInput(e.currentTarget.value)}
            placeholder="レシピ名（例: SNS正方形サムネ）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <input
            type="text"
            value={recipeNoteInput}
            disabled={disabled}
            data-testid="crop-recipe-note-input"
            aria-label="用途メモ"
            maxLength={120}
            onChange={(e) => setRecipeNoteInput(e.currentTarget.value)}
            placeholder="用途メモ（例: 水平補正・三分割ガイド）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <button
            type="button"
            disabled={disabled || !recipeNameInput.trim()}
            data-testid="crop-recipe-save-btn"
            onClick={handleSaveRecipe}
            className={`flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            <span>現在の構図を保存</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="search"
              value={searchQuery}
              disabled={disabled}
              data-testid="crop-recipe-search-input"
              aria-label="構図レシピを検索"
              onChange={(e) => setSearchQuery(e.currentTarget.value)}
              placeholder="名前・メモで検索"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="crop-recipe-fav-filter-btn"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={`flex h-[24px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            <span>★のみ</span>
          </button>
        </div>

        <div data-testid="crop-recipe-list" className="space-y-1">
          {filteredRecipes.length === 0 ? (
            <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]">
              {recipeStore.recipes.length === 0
                ? "保存済みの自作構図レシピはまだありません。"
                : "条件に一致するレシピが見つかりません。"}
            </p>
          ) : (
            filteredRecipes.map((recipe) => {
              const isFav = favoriteSet.has(recipe.id);
              return (
                <div
                  key={recipe.id}
                  data-testid="crop-recipe-card"
                  className="space-y-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex items-start justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="crop-recipe-fav-btn"
                        aria-pressed={isFav}
                        aria-label={`${recipe.name}をお気に入りに${isFav ? "解除" : "追加"}`}
                        onClick={() => handleToggleFavorite(recipe.id)}
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border ${
                          isFav
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        } ${DISABLED_BTN_CLASS}`}
                      >
                        <Star className="h-2.5 w-2.5" fill={isFav ? "currentColor" : "none"} />
                      </button>
                      <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {recipe.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="crop-recipe-apply-btn"
                        onClick={() => handleApplyRecipe(recipe)}
                        className={`h-5 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="crop-recipe-delete-btn"
                        aria-label={`${recipe.name}を削除`}
                        onClick={() => handleDeleteRecipe(recipe)}
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                  <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                    {formatRecipeSummary(recipe.params)}
                  </div>
                  {recipe.note && (
                    <div className="text-[10px] text-[var(--text-muted)]">{recipe.note}</div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
      <PhotoExportPreflightStudioPanel
        projectId={scopeKey}
        sourceWidthPx={canvasWidth}
        sourceHeightPx={canvasHeight}
        disabled={disabled}
      />
    </section>
  );
}
