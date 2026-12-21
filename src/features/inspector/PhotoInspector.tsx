import { ChevronDown, ChevronRight, Crop, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { ZERO_COLOR_ADJUSTMENT } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ColorAdjustmentDto,
  LayerEffectEntryDto,
  LayerTransformDto,
  SetColorWheelsInput,
} from "../../generated/bindings";
import { type ColorMatchWipeConfig, ColorMatchWipePanel } from "../color/ColorMatchWipePanel";
import {
  type ColorMatchWipeState,
  createDefaultColorMatchWipeState,
  formatColorMatchBadgeLabel,
  hasActiveColorMatchWipe,
  isColorMatchWipeNonDefault,
  mergeColorMatchPanelConfig,
} from "../color/clipColorMatchStore";
import {
  clampLutIntensity,
  createDefaultLutGradingState,
  LutBrowserPanel,
  type LutGradingState,
} from "../color/LutBrowserPanel";
import { type ParsedLut, resolveActiveLut } from "../color/lutCubeEngine";
import { CropStraightenPanel } from "../photo/CropStraightenPanel";
import {
  type CropStraightenConfig,
  computeEffectiveCropOutputDimensions,
  hasActiveCropStraighten,
  isIdentityCropStraightenConfig,
  resetCropStraightenConfig,
} from "../photo/cropStraightenEngine";
import { LayerStylesPanel } from "../photo/LayerStylesPanel";
import {
  countEnabledLayerStyles,
  createDefaultLayerStyleConfig,
  hasActiveLayerStyles,
  LAYER_STYLE_CATALOG,
  type LayerStyleConfig,
} from "../photo/layerStylesEngine";
import {
  photoProActions,
  resolveEffectiveProject,
  resolveLayerStyle,
  resolveProjectColorMatchWipe,
  resolveProjectCropStraighten,
  resolveProjectLutGrading,
  resolveProjectSmartFilters,
  usePhotoProState,
} from "../photo/photoProStore";
import { hasActiveSmartFilters, type SmartFilterStack } from "../photo/smartFilterMath";
import type { ScopeColorGradeParams } from "../scopes/scopeMath";
import { type VideoScopeMode, VideoScopesPanel } from "../scopes/VideoScopesPanel";
import {
  COLOR_GRADE_PRESETS,
  type ColorGradePresetId,
  detectActiveColorPreset,
  resolveColorPresetAdjustment,
} from "./colorPresets";
import { InspectorSlider } from "./InspectorSlider";
import { LayerTransformEffectsPanel } from "./LayerTransformEffectsPanel";
import {
  fromColorWheelsSpecDto,
  isPhotoColorWheelsNeutral,
  PhotoColorWheelsPanel,
} from "./PhotoColorWheelsPanel";
import {
  createDefaultHslMixerState,
  createDefaultLevelsState,
  type HslMixerState,
  isHslMixerNeutral,
  isLevelsStateNeutral,
  type LevelsState,
  PhotoLevelsHslPanel,
} from "./PhotoLevelsHslPanel";
import { SmartFiltersPanel } from "./SmartFiltersPanel";
import { ToneCurveEditor } from "./ToneCurveEditor";

export function buildPhotoScopeColorGrade(
  adjustment: ColorAdjustmentDto | null | undefined,
): ScopeColorGradeParams {
  return {
    exposure: adjustment?.exposure ?? 0,
    contrast: adjustment?.contrast ?? 0,
    saturation: adjustment?.saturation ?? 0,
    temperature: adjustment?.temperature ?? 0,
    tint: adjustment?.tint ?? 0,
  };
}

export function isPhotoScopeGradeModified(grade: ScopeColorGradeParams): boolean {
  return (
    Math.abs(grade.exposure ?? 0) > 0.005 ||
    Math.abs(grade.contrast ?? 0) > 0.005 ||
    Math.abs(grade.saturation ?? 0) > 0.005 ||
    Math.abs(grade.temperature ?? 0) > 0.005 ||
    Math.abs(grade.tint ?? 0) > 0.005
  );
}

export type PhotoInspectorSectionId =
  "grade" | "transform" | "curve" | "wheels" | "levelsHsl" | "scopes" | "crop";

export type PhotoInspectorExtendedSectionId =
  PhotoInspectorSectionId | "filters" | "lut" | "colorMatch" | "layerStyles" | "cropStraighten";

export interface PhotoInspectorProps {
  studio: StudioStateController;
  onPresetApplied?: (presetId: ColorGradePresetId, adjustment: ColorAdjustmentDto) => void;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onAddLayerEffect?: (layerId: string, effect: LayerEffectEntryDto) => void | Promise<void>;
  onRemoveLayerEffect?: (layerId: string, effectId: string) => void | Promise<void>;
  onSyncColorWheels?: (input: SetColorWheelsInput) => void | Promise<void>;
  levels?: LevelsState;
  hsl?: HslMixerState;
  smartFilters?: SmartFilterStack;
  lutGrading?: LutGradingState;
  customLuts?: readonly ParsedLut[];
  colorMatchWipe?: ColorMatchWipeState;
  layerStyle?: LayerStyleConfig;
  copiedLayerStyle?: LayerStyleConfig | null;
  cropStraighten?: CropStraightenConfig;
  initialOpenSection?: PhotoInspectorExtendedSectionId | "all";
  initialFiltersOpen?: boolean;
  initialLutOpen?: boolean;
  initialColorMatchOpen?: boolean;
  initialLayerStylesOpen?: boolean;
  initialCropStraightenOpen?: boolean;
  initialLevelsHslOpen?: boolean;
  initialScopesOpen?: boolean;
  initialScopeMode?: VideoScopeMode;
  onLevelsChange?: (next: LevelsState) => void;
  onHslChange?: (next: HslMixerState) => void;
  onSmartFiltersChange?: (next: SmartFilterStack) => void;
  onLutChange?: (next: LutGradingState) => void;
  onImportLut?: (lut: ParsedLut) => void;
  onColorMatchWipeChange?: (next: ColorMatchWipeState) => void;
  onLayerStyleChange?: (layerId: string, next: LayerStyleConfig) => void;
  onCropStraightenChange?: (next: CropStraightenConfig) => void;
  onApplyCropStraighten?: (config: CropStraightenConfig) => void;
}

type CropFieldKey = "x" | "y" | "width" | "height";

const INSPECTOR_SECTION_PILLS: ReadonlyArray<{
  id: PhotoInspectorExtendedSectionId;
  shortLabel: string;
}> = [
  { id: "grade", shortLabel: "基本色調" },
  { id: "lut", shortLabel: "LUT" },
  { id: "colorMatch", shortLabel: "色合わせ" },
  { id: "layerStyles", shortLabel: "fx スタイル" },
  { id: "cropStraighten", shortLabel: "切り抜き" },
  { id: "transform", shortLabel: "変形/FX" },
  { id: "filters", shortLabel: "フィルター" },
  { id: "curve", shortLabel: "カーブ" },
  { id: "wheels", shortLabel: "ホイール" },
  { id: "levelsHsl", shortLabel: "レベル/HSL" },
  { id: "scopes", shortLabel: "映像計器" },
  { id: "crop", shortLabel: "クロップ" },
];

export function PhotoInspector({
  studio,
  onPresetApplied,
  onSetLayerTransform,
  onAddLayerEffect,
  onRemoveLayerEffect,
  onSyncColorWheels,
  levels: controlledLevels,
  hsl: controlledHsl,
  smartFilters: controlledSmartFilters,
  lutGrading: controlledLutGrading,
  customLuts: controlledCustomLuts,
  colorMatchWipe: controlledColorMatchWipe,
  layerStyle: controlledLayerStyle,
  copiedLayerStyle: controlledCopiedLayerStyle,
  cropStraighten: controlledCropStraighten,
  initialOpenSection = "grade",
  initialFiltersOpen,
  initialLutOpen,
  initialColorMatchOpen,
  initialLayerStylesOpen,
  initialCropStraightenOpen,
  initialLevelsHslOpen,
  initialScopesOpen,
  initialScopeMode = "quad",
  onLevelsChange,
  onHslChange,
  onSmartFiltersChange,
  onLutChange,
  onImportLut,
  onColorMatchWipeChange,
  onLayerStyleChange,
  onCropStraightenChange,
  onApplyCropStraighten,
}: PhotoInspectorProps) {
  const proState = usePhotoProState();
  const isAllOpenInitial = initialOpenSection === "all";
  const [gradeOpen, setGradeOpen] = useState(isAllOpenInitial || initialOpenSection === "grade");
  const [lutOpen, setLutOpen] = useState(
    initialLutOpen ?? (isAllOpenInitial || initialOpenSection === "lut"),
  );
  const [colorMatchOpen, setColorMatchOpen] = useState(
    initialColorMatchOpen ?? (isAllOpenInitial || initialOpenSection === "colorMatch"),
  );
  const [layerStylesOpen, setLayerStylesOpen] = useState(
    initialLayerStylesOpen ?? (isAllOpenInitial || initialOpenSection === "layerStyles"),
  );
  const [cropStraightenOpen, setCropStraightenOpen] = useState(
    initialCropStraightenOpen ?? (isAllOpenInitial || initialOpenSection === "cropStraighten"),
  );
  const [transformOpen, setTransformOpen] = useState(
    isAllOpenInitial || initialOpenSection === "transform",
  );
  const [filtersOpen, setFiltersOpen] = useState(
    initialFiltersOpen ?? (isAllOpenInitial || initialOpenSection === "filters"),
  );
  const [curveOpen, setCurveOpen] = useState(isAllOpenInitial || initialOpenSection === "curve");
  const [wheelsOpen, setWheelsOpen] = useState(isAllOpenInitial || initialOpenSection === "wheels");
  const [levelsHslOpen, setLevelsHslOpen] = useState(
    initialLevelsHslOpen ?? (isAllOpenInitial || initialOpenSection === "levelsHsl"),
  );
  const [scopesOpen, setScopesOpen] = useState(
    initialScopesOpen ?? (isAllOpenInitial || initialOpenSection === "scopes"),
  );
  const [cropOpen, setCropOpen] = useState(isAllOpenInitial || initialOpenSection === "crop");
  // 明示的に initial*Open=false が指定されない限り非表示時は DOM 状態を保持し、タブ切替時のチャンネル・計器モード維持と既存互換を両立する
  const [lutMounted, setLutMounted] = useState(initialLutOpen !== false);
  const [colorMatchMounted, setColorMatchMounted] = useState(initialColorMatchOpen !== false);
  const [layerStylesMounted, setLayerStylesMounted] = useState(initialLayerStylesOpen !== false);
  const [cropStraightenMounted, setCropStraightenMounted] = useState(
    initialCropStraightenOpen !== false,
  );
  const [filtersMounted, setFiltersMounted] = useState(initialFiltersOpen !== false);
  const [levelsHslMounted, setLevelsHslMounted] = useState(initialLevelsHslOpen !== false);
  const [scopesMounted, setScopesMounted] = useState(initialScopesOpen !== false);
  const [editingCropField, setEditingCropField] = useState<CropFieldKey | null>(null);
  const [cropDraftText, setCropDraftText] = useState("");
  const [levelsByProject, setLevelsByProject] = useState<Record<string, LevelsState>>({});
  const [hslByProject, setHslByProject] = useState<Record<string, HslMixerState>>({});

  const openSectionStates: Record<PhotoInspectorExtendedSectionId, boolean> = {
    grade: gradeOpen,
    lut: lutOpen,
    colorMatch: colorMatchOpen,
    layerStyles: layerStylesOpen,
    cropStraighten: cropStraightenOpen,
    transform: transformOpen,
    filters: filtersOpen,
    curve: curveOpen,
    wheels: wheelsOpen,
    levelsHsl: levelsHslOpen,
    scopes: scopesOpen,
    crop: cropOpen,
  };

  const allSectionsOpen =
    gradeOpen &&
    lutOpen &&
    colorMatchOpen &&
    layerStylesOpen &&
    cropStraightenOpen &&
    transformOpen &&
    filtersOpen &&
    curveOpen &&
    wheelsOpen &&
    levelsHslOpen &&
    scopesOpen;

  const focusSingleSection = (sectionId: PhotoInspectorExtendedSectionId) => {
    setGradeOpen(sectionId === "grade");
    setLutOpen(sectionId === "lut");
    setColorMatchOpen(sectionId === "colorMatch");
    setLayerStylesOpen(sectionId === "layerStyles");
    setCropStraightenOpen(sectionId === "cropStraighten");
    setTransformOpen(sectionId === "transform");
    setFiltersOpen(sectionId === "filters");
    setCurveOpen(sectionId === "curve");
    setWheelsOpen(sectionId === "wheels");
    setLevelsHslOpen(sectionId === "levelsHsl");
    setScopesOpen(sectionId === "scopes");
    setCropOpen(sectionId === "crop");
    if (sectionId === "lut") {
      setLutMounted(true);
    }
    if (sectionId === "colorMatch") {
      setColorMatchMounted(true);
    }
    if (sectionId === "layerStyles") {
      setLayerStylesMounted(true);
    }
    if (sectionId === "cropStraighten") {
      setCropStraightenMounted(true);
    }
    if (sectionId === "filters") {
      setFiltersMounted(true);
    }
    if (sectionId === "levelsHsl") {
      setLevelsHslMounted(true);
    }
    if (sectionId === "scopes") {
      setScopesMounted(true);
    }
  };

  const toggleExpandAll = () => {
    if (allSectionsOpen) {
      focusSingleSection("grade");
      return;
    }
    setGradeOpen(true);
    setLutOpen(true);
    setColorMatchOpen(true);
    setLayerStylesOpen(true);
    setCropStraightenOpen(true);
    setTransformOpen(true);
    setFiltersOpen(true);
    setCurveOpen(true);
    setWheelsOpen(true);
    setLevelsHslOpen(true);
    setScopesOpen(true);
    setLutMounted(true);
    setColorMatchMounted(true);
    setLayerStylesMounted(true);
    setCropStraightenMounted(true);
    setFiltersMounted(true);
    setLevelsHslMounted(true);
    setScopesMounted(true);
  };

  const project = useMemo(
    () => resolveEffectiveProject(studio.project, proState),
    [studio.project, proState],
  );
  const projectKey = project?.id ?? "__none__";
  const adj = project?.masterAdjustment ?? ZERO_COLOR_ADJUSTMENT;
  const scopeColorGrade = useMemo(() => buildPhotoScopeColorGrade(adj), [adj]);
  const scopeGradeModified = isPhotoScopeGradeModified(scopeColorGrade);
  const activePresetId = detectActiveColorPreset(adj);
  const wheelsModified = !isPhotoColorWheelsNeutral(fromColorWheelsSpecDto(project?.colorWheels));

  const activeLevels = useMemo(
    () => controlledLevels ?? levelsByProject[projectKey] ?? createDefaultLevelsState(),
    [controlledLevels, levelsByProject, projectKey],
  );
  const activeHsl = useMemo(
    () => controlledHsl ?? hslByProject[projectKey] ?? createDefaultHslMixerState(),
    [controlledHsl, hslByProject, projectKey],
  );
  const levelsHslModified = !isLevelsStateNeutral(activeLevels) || !isHslMixerNeutral(activeHsl);
  const activeSmartFilters = useMemo(
    () => controlledSmartFilters ?? resolveProjectSmartFilters(proState, project?.id ?? null),
    [controlledSmartFilters, proState, project?.id],
  );
  const activeSmartFilterCount = activeSmartFilters.filters.filter((entry) => entry.enabled).length;
  const smartFiltersModified = hasActiveSmartFilters(activeSmartFilters);
  const activeLutGrading = useMemo(
    () => controlledLutGrading ?? resolveProjectLutGrading(proState, project?.id ?? null),
    [controlledLutGrading, proState, project?.id],
  );
  const effectiveCustomLuts = controlledCustomLuts ?? proState.customLuts;
  const activeLut = useMemo(
    () => resolveActiveLut(activeLutGrading.selectedLutId, effectiveCustomLuts),
    [activeLutGrading.selectedLutId, effectiveCustomLuts],
  );
  const lutIntensityPercent = Math.round(clampLutIntensity(activeLutGrading.intensity) * 100);
  const lutModified = Boolean(activeLut && !activeLutGrading.bypassed && lutIntensityPercent > 0);

  const handleLutChange = (next: LutGradingState) => {
    if (!controlledLutGrading) {
      photoProActions.setLutGrading(next, project?.id ?? null);
    }
    onLutChange?.(next);
  };

  const handleImportLut = (lut: ParsedLut) => {
    if (!controlledCustomLuts) {
      photoProActions.addCustomLut(lut);
    }
    onImportLut?.(lut);
  };

  const handleResetLut = () => {
    if (!project) return;
    const defaults = createDefaultLutGradingState();
    if (!controlledLutGrading) {
      photoProActions.resetLutGrading(project.id);
    }
    onLutChange?.(defaults);
  };

  const activeColorMatchWipe = useMemo(
    () => controlledColorMatchWipe ?? resolveProjectColorMatchWipe(proState, project?.id ?? null),
    [controlledColorMatchWipe, proState, project?.id],
  );
  const colorMatchModified = hasActiveColorMatchWipe(activeColorMatchWipe);
  const colorMatchHasNonDefault = isColorMatchWipeNonDefault(activeColorMatchWipe);
  const colorMatchBadgeLabel = formatColorMatchBadgeLabel(activeColorMatchWipe);

  const handleColorMatchConfigChange = (nextConfig: ColorMatchWipeConfig) => {
    const merged = controlledColorMatchWipe
      ? mergeColorMatchPanelConfig(activeColorMatchWipe, nextConfig)
      : photoProActions.setColorMatchWipe(nextConfig, project?.id ?? null);
    onColorMatchWipeChange?.(merged);
  };

  const handleToggleColorMatchBypass = () => {
    if (!project) return;
    const next = controlledColorMatchWipe
      ? { ...activeColorMatchWipe, bypassed: !activeColorMatchWipe.bypassed }
      : photoProActions.toggleColorMatchWipeBypass(project.id);
    onColorMatchWipeChange?.(next);
  };

  const handleResetColorMatch = () => {
    if (!project) return;
    const defaults = controlledColorMatchWipe
      ? createDefaultColorMatchWipeState()
      : photoProActions.resetColorMatchWipe(project.id);
    onColorMatchWipeChange?.(defaults);
  };

  const handleSmartFiltersChange = (next: SmartFilterStack) => {
    if (!controlledSmartFilters) {
      photoProActions.setSmartFilterStack(next, project?.id ?? null);
    }
    onSmartFiltersChange?.(next);
  };

  const handleClearSmartFilters = () => {
    if (!project) return;
    if (!controlledSmartFilters) {
      photoProActions.clearSmartFilters(project.id);
    }
    onSmartFiltersChange?.({ bypass: false, filters: [] });
  };

  const handleLevelsChange = (next: LevelsState) => {
    if (!controlledLevels) {
      setLevelsByProject((prev) => ({
        ...prev,
        [projectKey]: next,
      }));
    }
    onLevelsChange?.(next);
  };

  const handleHslChange = (next: HslMixerState) => {
    if (!controlledHsl) {
      setHslByProject((prev) => ({
        ...prev,
        [projectKey]: next,
      }));
    }
    onHslChange?.(next);
  };

  const handleResetLevelsAndHsl = () => {
    if (!project) return;
    handleLevelsChange(createDefaultLevelsState());
    handleHslChange(createDefaultHslMixerState());
  };

  const layers = project?.layers ?? [];
  const selectedLayer =
    layers.find((item) => item.id === studio.selectedLayerId) ?? layers[layers.length - 1] ?? null;

  const activeLayerStyle = useMemo(
    () => controlledLayerStyle ?? resolveLayerStyle(proState, selectedLayer?.id ?? null),
    [controlledLayerStyle, proState, selectedLayer?.id],
  );
  const activeCopiedLayerStyle =
    controlledCopiedLayerStyle !== undefined
      ? controlledCopiedLayerStyle
      : proState.copiedLayerStyle;
  const enabledLayerStyleCount = countEnabledLayerStyles(activeLayerStyle);
  const layerStylesModified = hasActiveLayerStyles(activeLayerStyle);

  const handleLayerStyleChange = (next: LayerStyleConfig) => {
    if (!selectedLayer) return;
    if (!controlledLayerStyle) {
      photoProActions.setLayerStyle(selectedLayer.id, next);
    }
    onLayerStyleChange?.(selectedLayer.id, next);
  };

  const handleCopyLayerStyle = (style: LayerStyleConfig) => {
    photoProActions.copyLayerStyle(style);
  };

  const handlePasteLayerStyle = () => {
    if (!selectedLayer) return;
    const pasted = photoProActions.pasteLayerStyle(selectedLayer.id);
    if (pasted) {
      onLayerStyleChange?.(selectedLayer.id, pasted);
    }
  };

  const handleResetLayerStyle = () => {
    if (!selectedLayer) return;
    const resetConfig = controlledLayerStyle
      ? createDefaultLayerStyleConfig()
      : photoProActions.resetLayerStyle(selectedLayer.id);
    onLayerStyleChange?.(selectedLayer.id, resetConfig);
  };

  const updateField = (
    key:
      | "exposure"
      | "contrast"
      | "highlights"
      | "shadows"
      | "saturation"
      | "temperature"
      | "tint"
      | "sharpness"
      | "vignette",
    value: number,
  ) => {
    void studio.applyMasterAdjustment({
      ...adj,
      [key]: value,
    });
  };

  const applyPreset = (presetId: ColorGradePresetId) => {
    const nextAdjustment = resolveColorPresetAdjustment(presetId);
    void studio.applyMasterAdjustment(nextAdjustment);
    onPresetApplied?.(presetId, nextAdjustment);
  };

  const canvasW = project?.canvas.width ?? 1920;
  const canvasH = project?.canvas.height ?? 1080;
  const activeCropStraighten = useMemo(
    () => controlledCropStraighten ?? resolveProjectCropStraighten(proState, project?.id ?? null),
    [controlledCropStraighten, proState, project?.id],
  );
  const cropStraightenEffectiveDims = useMemo(
    () => computeEffectiveCropOutputDimensions(canvasW, canvasH, activeCropStraighten),
    [canvasW, canvasH, activeCropStraighten],
  );
  const cropStraightenModified = hasActiveCropStraighten(activeCropStraighten);
  const cropStraightenHasNonDefault = !isIdentityCropStraightenConfig(activeCropStraighten);

  const handleCropStraightenChange = (next: CropStraightenConfig) => {
    if (!controlledCropStraighten) {
      photoProActions.setCropStraighten(next, project?.id ?? null);
    }
    onCropStraightenChange?.(next);
  };

  const handleApplyCropStraighten = (config: CropStraightenConfig) => {
    const applied = controlledCropStraighten
      ? config
      : photoProActions.setCropStraighten(config, project?.id ?? null);
    if (project) {
      const dims = computeEffectiveCropOutputDimensions(canvasW, canvasH, applied);
      if (hasActiveCropStraighten(applied)) {
        void studio.applyCrop({
          x: Math.round(dims.cropPixelRect.x),
          y: Math.round(dims.cropPixelRect.y),
          width: dims.width,
          height: dims.height,
          rotationDeg: applied.straightenDeg,
        });
      } else {
        void studio.applyCrop(null);
      }
    }
    onApplyCropStraighten?.(applied);
  };

  const handleResetCropStraighten = () => {
    if (!project) return;
    const resetConfig = controlledCropStraighten
      ? resetCropStraightenConfig(activeCropStraighten.guideOverlay)
      : photoProActions.resetCropStraighten(project.id);
    if (project.crop) {
      void studio.applyCrop(null);
    }
    onCropStraightenChange?.(resetConfig);
  };

  const cropX = project?.crop?.x ?? 0;
  const cropY = project?.crop?.y ?? 0;
  const cropW = project?.crop?.width ?? canvasW;
  const cropH = project?.crop?.height ?? canvasH;

  const updateCropField = (field: CropFieldKey, nextVal: number) => {
    if (!project) return;
    const minVal = field === "width" || field === "height" ? 16 : 0;
    const safe = Math.max(minVal, Math.round(nextVal));
    const nextW = field === "width" ? Math.min(project.canvas.width, safe) : cropW;
    const nextH = field === "height" ? Math.min(project.canvas.height, safe) : cropH;
    const nextX =
      field === "x"
        ? Math.min(Math.max(0, project.canvas.width - nextW), safe)
        : Math.min(Math.max(0, project.canvas.width - nextW), cropX);
    const nextY =
      field === "y"
        ? Math.min(Math.max(0, project.canvas.height - nextH), safe)
        : Math.min(Math.max(0, project.canvas.height - nextH), cropY);

    void studio.applyCrop({
      x: nextX,
      y: nextY,
      width: nextW,
      height: nextH,
      rotationDeg: project.crop?.rotationDeg ?? 0,
    });
  };

  const commitCropDraft = (field: CropFieldKey) => {
    setEditingCropField(null);
    const parsed = Number.parseInt(cropDraftText.trim(), 10);
    if (!Number.isNaN(parsed)) {
      updateCropField(field, parsed);
    }
  };

  const resetCropField = (field: CropFieldKey) => {
    setEditingCropField(null);
    if (field === "x" || field === "y") {
      updateCropField(field, 0);
    } else if (field === "width") {
      updateCropField(field, canvasW);
    } else {
      updateCropField(field, canvasH);
    }
  };

  const modifiedIndicators: Record<PhotoInspectorExtendedSectionId, boolean> = {
    grade: scopeGradeModified,
    lut: lutModified,
    colorMatch: colorMatchModified,
    layerStyles: layerStylesModified,
    cropStraighten: cropStraightenModified,
    transform: Boolean(selectedLayer?.effects?.some((fx) => fx.enabled)),
    filters: smartFiltersModified,
    curve: false,
    wheels: wheelsModified,
    levelsHsl: levelsHslModified,
    scopes: scopeGradeModified,
    crop: Boolean(project?.crop),
  };

  return (
    <section
      aria-label="色調＆クロップインスペクタ"
      className="min-h-0 flex-1 overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* 上部コンパクト切替ピルバー：初期表示は基本色調のみ展開し、他セクションへワンクリック切替可能 */}
      <div
        data-testid="photo-inspector-section-pills"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        {INSPECTOR_SECTION_PILLS.map((pill) => {
          const isOpen = openSectionStates[pill.id];
          const isModified = modifiedIndicators[pill.id];
          return (
            <button
              key={pill.id}
              type="button"
              data-inspector-pill={pill.id}
              aria-pressed={isOpen}
              onClick={() => focusSingleSection(pill.id)}
              className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                isOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{pill.shortLabel}</span>
              {isModified && (
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>
          );
        })}
        <button
          type="button"
          data-testid="photo-inspector-expand-all-toggle"
          onClick={toggleExpandAll}
          className="ml-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[9px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {allSectionsOpen ? "標準表示" : "全展開"}
        </button>
      </div>

      {/* Color Grading Section (Default Open) */}
      <div
        data-testid="photo-inspector-grade-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-grade-toggle"
            aria-expanded={gradeOpen}
            onClick={() => setGradeOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {gradeOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>色調補正 (マスター)</span>
          </button>

          <button
            type="button"
            onClick={() => applyPreset("reset")}
            title="色調補正をすべてリセット"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>初期化</span>
          </button>
        </div>

        <div hidden={!gradeOpen} className={gradeOpen ? "space-y-1 px-2.5 py-2" : "hidden"}>
          {/* One-Click Color Preset Bar */}
          <div className="mb-2 border-b border-[var(--border-subtle)] pb-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span>色調プリセット</span>
              {activePresetId === null && <span>カスタム</span>}
            </div>
            <fieldset
              aria-label="ワンクリック色調プリセット"
              className="m-0 flex flex-wrap gap-1 border-0 p-0"
            >
              {COLOR_GRADE_PRESETS.map((preset) => {
                const isActive = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isActive}
                    title={preset.description}
                    onClick={() => applyPreset(preset.id)}
                    className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      isActive
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </fieldset>
          </div>

          <InspectorSlider
            label="露出 (EV)"
            value={adj.exposure ?? 0}
            min={-3}
            max={3}
            step={0.05}
            bipolar
            precision={2}
            onChange={(v) => updateField("exposure", v)}
          />
          <InspectorSlider
            label="コントラスト"
            value={adj.contrast ?? 0}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            onChange={(v) => updateField("contrast", v)}
          />
          <InspectorSlider
            label="ハイライト"
            value={adj.highlights ?? 0}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            onChange={(v) => updateField("highlights", v)}
          />
          <InspectorSlider
            label="シャドウ"
            value={adj.shadows ?? 0}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            onChange={(v) => updateField("shadows", v)}
          />
          <InspectorSlider
            label="彩度"
            value={adj.saturation ?? 0}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            onChange={(v) => updateField("saturation", v)}
          />
          <InspectorSlider
            label="色温度"
            value={adj.temperature ?? 0}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            onChange={(v) => updateField("temperature", v)}
          />
          <InspectorSlider
            label="ティント"
            value={adj.tint ?? 0}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            onChange={(v) => updateField("tint", v)}
          />
          <InspectorSlider
            label="シャープ"
            value={adj.sharpness ?? 0}
            min={0}
            max={1}
            step={0.02}
            precision={2}
            onChange={(v) => updateField("sharpness", v)}
          />
          <InspectorSlider
            label="ビネット"
            value={adj.vignette ?? 0}
            min={0}
            max={1}
            step={0.02}
            precision={2}
            onChange={(v) => updateField("vignette", v)}
          />
        </div>
      </div>

      {/* 3D LUT (.cube) Color Grading Section */}
      <div
        data-testid="photo-inspector-lut-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-lut-toggle"
            aria-expanded={lutOpen}
            onClick={() => {
              setLutOpen((o) => {
                const next = !o;
                if (next) setLutMounted(true);
                return next;
              });
            }}
            className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {lutOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">3D LUT (.cube)</span>
            {activeLut && (
              <span
                data-testid="photo-lut-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[9px] font-mono text-[var(--text-muted)] tabular-nums"
              >
                {activeLutGrading.bypassed ? "バイパス" : `${lutIntensityPercent}%`}
              </span>
            )}
            {lutModified && (
              <span
                aria-hidden="true"
                data-testid="photo-lut-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <button
            type="button"
            disabled={
              !project || (!activeLut && !activeLutGrading.bypassed && lutIntensityPercent === 100)
            }
            data-testid="photo-lut-reset-btn"
            onClick={handleResetLut}
            title="LUT の適用と強度を初期化"
            aria-label="LUT を初期化"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>初期化</span>
          </button>
        </div>
        {(lutMounted || lutOpen) && (
          <div hidden={!lutOpen} className={lutOpen ? "p-2" : "hidden"}>
            <LutBrowserPanel
              selectedLutId={activeLutGrading.selectedLutId}
              intensity={activeLutGrading.intensity}
              bypassed={activeLutGrading.bypassed}
              customLuts={effectiveCustomLuts}
              importError={proState.lutImportError}
              onDismissImportError={() => photoProActions.clearLutImportError()}
              disabled={!project}
              onChange={handleLutChange}
              onImportLut={handleImportLut}
            />
          </div>
        )}
      </div>

      {/* Auto White Balance, CIE Lab Shot Color Match & Split-Screen Wipe Section */}
      <div
        data-testid="photo-inspector-color-match-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-color-match-toggle"
            aria-expanded={colorMatchOpen}
            onClick={() => {
              setColorMatchOpen((o) => {
                const next = !o;
                if (next) setColorMatchMounted(true);
                return next;
              });
            }}
            className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {colorMatchOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">色合わせ &amp; 分割比較</span>
            {colorMatchBadgeLabel && (
              <span
                data-testid="photo-color-match-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[9px] text-[var(--text-muted)] tabular-nums"
              >
                {colorMatchBadgeLabel}
              </span>
            )}
            {colorMatchModified && (
              <span
                aria-hidden="true"
                data-testid="photo-color-match-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={!project || !colorMatchHasNonDefault}
              data-testid="photo-color-match-bypass-btn"
              aria-pressed={activeColorMatchWipe.bypassed}
              onClick={handleToggleColorMatchBypass}
              title="色合わせと分割比較を一時バイパス"
              className={`rounded-[2px] border px-1.5 py-0.5 text-[9px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                activeColorMatchWipe.bypassed
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {activeColorMatchWipe.bypassed ? "バイパス中" : "バイパス"}
            </button>

            <button
              type="button"
              disabled={!project || !colorMatchHasNonDefault}
              data-testid="photo-color-match-reset-btn"
              onClick={handleResetColorMatch}
              title="自動ホワイトバランス・ショットカラーマッチ・分割比較を初期化"
              aria-label="色合わせを初期化"
              className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>初期化</span>
            </button>
          </div>
        </div>
        {(colorMatchMounted || colorMatchOpen) && (
          <div hidden={!colorMatchOpen} className={colorMatchOpen ? "p-2" : "hidden"}>
            <ColorMatchWipePanel
              config={activeColorMatchWipe}
              disabled={!project}
              onChange={handleColorMatchConfigChange}
              onReset={handleResetColorMatch}
            />
          </div>
        )}
      </div>

      {/* Per-Layer Non-Destructive Layer Styles (fx) Section */}
      <div
        data-testid="photo-inspector-layer-styles-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-layer-styles-toggle"
            aria-expanded={layerStylesOpen}
            onClick={() => {
              setLayerStylesOpen((o) => {
                const next = !o;
                if (next) setLayerStylesMounted(true);
                return next;
              });
            }}
            className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {layerStylesOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">レイヤースタイル (fx)</span>
            {enabledLayerStyleCount > 0 && (
              <span
                data-testid="photo-layer-styles-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[9px] text-[var(--text-muted)] tabular-nums"
              >
                {!activeLayerStyle.enabled
                  ? "バイパス"
                  : `${enabledLayerStyleCount}/${LAYER_STYLE_CATALOG.length}`}
              </span>
            )}
            {layerStylesModified && (
              <span
                aria-hidden="true"
                data-testid="photo-layer-styles-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <button
            type="button"
            disabled={!selectedLayer || (enabledLayerStyleCount === 0 && activeLayerStyle.enabled)}
            data-testid="photo-layer-styles-reset-btn"
            onClick={handleResetLayerStyle}
            title="選択レイヤーのスタイルをすべて初期化"
            aria-label="レイヤースタイルを初期化"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>初期化</span>
          </button>
        </div>
        {(layerStylesMounted || layerStylesOpen) && (
          <div hidden={!layerStylesOpen} className={layerStylesOpen ? undefined : "hidden"}>
            <LayerStylesPanel
              config={activeLayerStyle}
              copiedStyle={activeCopiedLayerStyle}
              layerName={selectedLayer?.name}
              disabled={!project || !selectedLayer}
              onChange={handleLayerStyleChange}
              onCopyStyle={handleCopyLayerStyle}
              onPasteStyle={handlePasteLayerStyle}
              onReset={handleResetLayerStyle}
            />
          </div>
        )}
      </div>

      {/* Non-Destructive Crop / Straighten / 90° Rotate / Flip Studio Section */}
      <div
        data-testid="photo-inspector-crop-straighten-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-crop-straighten-toggle"
            aria-expanded={cropStraightenOpen}
            onClick={() => {
              setCropStraightenOpen((o) => {
                const next = !o;
                if (next) setCropStraightenMounted(true);
                return next;
              });
            }}
            className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {cropStraightenOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">切り抜き・傾き補正</span>
            {(!activeCropStraighten.enabled || cropStraightenModified) && (
              <span
                data-testid="photo-crop-straighten-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[9px] text-[var(--text-muted)] tabular-nums"
              >
                {!activeCropStraighten.enabled
                  ? "バイパス"
                  : `${cropStraightenEffectiveDims.width}×${cropStraightenEffectiveDims.height}`}
              </span>
            )}
            {cropStraightenModified && (
              <span
                aria-hidden="true"
                data-testid="photo-crop-straighten-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <button
            type="button"
            disabled={!project || (!cropStraightenHasNonDefault && activeCropStraighten.enabled)}
            data-testid="photo-crop-straighten-reset-btn"
            onClick={handleResetCropStraighten}
            title="切り抜き・傾き補正・回転・反転をすべて初期化"
            aria-label="切り抜き・傾き補正を初期化"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>初期化</span>
          </button>
        </div>
        {(cropStraightenMounted || cropStraightenOpen) && (
          <div hidden={!cropStraightenOpen} className={cropStraightenOpen ? undefined : "hidden"}>
            <CropStraightenPanel
              canvasWidth={canvasW}
              canvasHeight={canvasH}
              config={activeCropStraighten}
              disabled={!project}
              onChange={handleCropStraightenChange}
              onApply={handleApplyCropStraighten}
              onReset={handleResetCropStraighten}
            />
          </div>
        )}
      </div>

      {/* Per-Layer Free Transform & Effects Section */}
      <div
        data-testid="photo-inspector-transform-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-transform-toggle"
            aria-expanded={transformOpen}
            onClick={() => setTransformOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {transformOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>レイヤー変形・エフェクト</span>
          </button>
        </div>
        <div hidden={!transformOpen} className={transformOpen ? undefined : "hidden"}>
          <LayerTransformEffectsPanel
            studio={studio}
            layer={selectedLayer}
            onSetLayerTransform={onSetLayerTransform}
            onAddLayerEffect={onAddLayerEffect}
            onRemoveLayerEffect={onRemoveLayerEffect}
          />
        </div>
      </div>

      {/* Non-Destructive Smart Filter Stack Section */}
      <div
        data-testid="photo-inspector-filters-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-filters-toggle"
            aria-expanded={filtersOpen}
            onClick={() => {
              setFiltersOpen((o) => {
                const next = !o;
                if (next) setFiltersMounted(true);
                return next;
              });
            }}
            className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {filtersOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">スマートフィルター</span>
            {activeSmartFilters.filters.length > 0 && (
              <span
                data-testid="photo-filters-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[9px] font-mono text-[var(--text-muted)] tabular-nums"
              >
                {activeSmartFilters.bypass
                  ? "バイパス"
                  : `${activeSmartFilterCount}/${activeSmartFilters.filters.length}`}
              </span>
            )}
            {smartFiltersModified && (
              <span
                aria-hidden="true"
                data-testid="photo-filters-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <button
            type="button"
            disabled={!project || activeSmartFilters.filters.length === 0}
            data-testid="photo-filters-clear-btn"
            onClick={handleClearSmartFilters}
            title="スマートフィルターをすべて削除"
            aria-label="スマートフィルターを初期化"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>初期化</span>
          </button>
        </div>
        {(filtersMounted || filtersOpen) && (
          <div hidden={!filtersOpen} className={filtersOpen ? undefined : "hidden"}>
            <SmartFiltersPanel
              stack={activeSmartFilters}
              onChange={handleSmartFiltersChange}
              layerName={selectedLayer?.name}
              disabled={!project}
            />
          </div>
        )}
      </div>

      {/* Tone Curve Section (Interactive SVG RGB / R / G / B) */}
      <div
        data-testid="photo-inspector-curve-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-curve-toggle"
            aria-expanded={curveOpen}
            onClick={() => setCurveOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {curveOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>トーンカーブ (RGB)</span>
          </button>
        </div>
        <div hidden={!curveOpen} className={curveOpen ? undefined : "hidden"}>
          <ToneCurveEditor histogram={studio.histogram} />
        </div>
      </div>

      {/* 3-Way Color Wheels Section (Lift / Gamma / Gain) */}
      <div
        data-testid="photo-inspector-wheels-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-wheels-toggle"
            aria-expanded={wheelsOpen}
            onClick={() => setWheelsOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {wheelsOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>カラーホイール (Lift / Gamma / Gain)</span>
            {wheelsModified && (
              <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>
        </div>
        <div hidden={!wheelsOpen} className={wheelsOpen ? undefined : "hidden"}>
          <PhotoColorWheelsPanel
            studio={studio}
            project={project}
            onSyncColorWheels={onSyncColorWheels}
          />
        </div>
      </div>

      {/* Levels & 8-Band HSL Mixer Section */}
      <div
        data-testid="photo-inspector-levels-hsl-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-levels-hsl-toggle"
            aria-expanded={levelsHslOpen}
            onClick={() => {
              setLevelsHslOpen((o) => {
                const next = !o;
                if (next) setLevelsHslMounted(true);
                return next;
              });
            }}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {levelsHslOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>レベル補正 ＆ HSL ミキサー</span>
            {levelsHslModified && (
              <span
                aria-hidden="true"
                data-testid="inspector-levels-hsl-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <button
            type="button"
            disabled={!project || !levelsHslModified}
            data-testid="inspector-levels-hsl-reset-btn"
            onClick={handleResetLevelsAndHsl}
            title="レベル補正と HSL ミキサーをすべてリセット"
            aria-label="レベル補正と HSL を初期化"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>初期化</span>
          </button>
        </div>
        {(levelsHslMounted || levelsHslOpen) && (
          <div hidden={!levelsHslOpen} className={levelsHslOpen ? undefined : "hidden"}>
            <PhotoLevelsHslPanel
              levels={activeLevels}
              hsl={activeHsl}
              histogram={studio.histogram}
              disabled={!project}
              onLevelsChange={handleLevelsChange}
              onHslChange={handleHslChange}
            />
          </div>
        )}
      </div>

      {/* DaVinci-Style Video Scopes Section (Waveform / Parade / Vectorscope) */}
      <div
        data-testid="photo-inspector-scopes-section"
        className="border-b border-[var(--border-subtle)]"
      >
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-scopes-toggle"
            aria-expanded={scopesOpen}
            onClick={() => {
              setScopesOpen((o) => {
                const next = !o;
                if (next) setScopesMounted(true);
                return next;
              });
            }}
            className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {scopesOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">映像計器 (Waveform / Parade / Vectorscope)</span>
            {scopeGradeModified && (
              <span
                aria-hidden="true"
                data-testid="photo-scopes-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>
          <span className="shrink-0 font-timecode text-[9px] text-[var(--text-muted)]">
            Rec.709
          </span>
        </div>
        {(scopesMounted || scopesOpen) && (
          <div hidden={!scopesOpen} className={scopesOpen ? "p-2" : "hidden"}>
            <VideoScopesPanel
              colorGrade={scopeColorGrade}
              initialMode={initialScopeMode}
              targetLabel="Photo マスター"
              compact
            />
          </div>
        )}
      </div>

      {/* Crop Section */}
      <div data-testid="photo-inspector-crop-section">
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            data-testid="photo-crop-toggle"
            aria-expanded={cropOpen}
            onClick={() => setCropOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {cropOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>クロップ (X / Y / W / H)</span>
          </button>

          <button
            type="button"
            onClick={() => studio.setActiveTool("crop")}
            className={`flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] ${
              studio.activeTool === "crop"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Crop className="h-2.5 w-2.5" />
            <span>枠編集</span>
          </button>
        </div>

        {cropOpen && (
          <div className="space-y-2 px-2.5 py-2">
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { key: "x", label: "X", value: cropX },
                  { key: "y", label: "Y", value: cropY },
                  { key: "width", label: "W", value: cropW },
                  { key: "height", label: "H", value: cropH },
                ] as const
              ).map((item) => {
                const isEditing = editingCropField === item.key;
                return (
                  <label
                    key={item.key}
                    onDoubleClick={() => resetCropField(item.key)}
                    title={`${item.label}（直接入力＋Enter で確定 / ダブルクリックで初期値）`}
                    className={`flex items-center justify-between rounded-[2px] border px-1.5 py-0.5 text-[11px] ${
                      isEditing
                        ? "border-[var(--accent-focus)] bg-[var(--bg-canvas)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                    }`}
                  >
                    <span className="text-[var(--text-muted)]">{item.label}</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={isEditing ? cropDraftText : String(item.value)}
                      aria-label={`クロップ ${item.label}`}
                      onFocus={(e) => {
                        setEditingCropField(item.key);
                        setCropDraftText(String(item.value));
                        e.currentTarget.select();
                      }}
                      onChange={(e) => setCropDraftText(e.target.value)}
                      onBlur={() => commitCropDraft(item.key)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitCropDraft(item.key);
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingCropField(null);
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-16 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                    />
                  </label>
                );
              })}
            </div>

            {project?.crop && (
              <button
                type="button"
                onClick={() => void studio.applyCrop(null)}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                クロップを解除して元サイズへ戻す
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
