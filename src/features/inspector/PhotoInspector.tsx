import {
  ChevronDown,
  ChevronRight,
  Crop,
  LayoutGrid,
  Pipette,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { BlendIfPanel } from "../photo/BlendIfPanel";
import { BoneDeformEvalPanel } from "../photo/BoneDeformEvalPanel";
import {
  type BlendIfConfig,
  createDefaultBlendIfConfig,
  hasActiveBlendIf,
  resetBlendIfConfig,
} from "../photo/blendIfEngine";
import { resolveProjectBoneDeformEval, useBoneDeformEvalState } from "../photo/boneDeformEvalStore";
import { ContentAwareFillPanel } from "../photo/ContentAwareFillPanel";
import { CropStraightenPanel } from "../photo/CropStraightenPanel";
import { useContentAwareFillLayerState } from "../photo/contentAwareFillStore";
import {
  type CropStraightenConfig,
  computeEffectiveCropOutputDimensions,
  hasActiveCropStraighten,
  isIdentityCropStraightenConfig,
  resetCropStraightenConfig,
} from "../photo/cropStraightenEngine";
import { DodgeBurnPanel } from "../photo/DodgeBurnPanel";
import {
  type DodgeBurnToolMode,
  hasActiveDodgeBurn,
  type TonalRangeTarget,
} from "../photo/dodgeBurnEngine";
import {
  type DodgeBurnBrushParamsPatch,
  dodgeBurnActions,
  resolveLayerDodgeBurn,
  useDodgeBurnState,
} from "../photo/dodgeBurnStore";
import { GradientPatternPanel } from "../photo/GradientPatternPanel";
import { GroundReflectionPanel } from "../photo/GroundReflectionPanel";
import {
  createDefaultLayerGradientPatternConfig,
  hasActiveGradientPattern,
  type LayerGradientPatternConfig,
} from "../photo/gradientPatternEngine";
import {
  gradientPatternActions,
  resolveLayerGradientPattern,
  useGradientPatternState,
} from "../photo/gradientPatternStore";
import {
  createDefaultGroundReflectionConfig,
  type GroundReflectionConfig,
  hasActiveGroundReflection,
  isDefaultGroundReflectionConfig,
  resetGroundReflectionConfig,
} from "../photo/groundReflectionEngine";
import { LayerStylesPanel } from "../photo/LayerStylesPanel";
import { LensPerspectivePanel } from "../photo/LensPerspectivePanel";
import { LiquifyPanel } from "../photo/LiquifyPanel";
import {
  countEnabledLayerStyles,
  createDefaultLayerStyleConfig,
  hasActiveLayerStyles,
  LAYER_STYLE_CATALOG,
  type LayerStyleConfig,
} from "../photo/layerStylesEngine";
import {
  hasActiveLensPerspective,
  type LensPerspectiveConfig,
  resetLensPerspectiveConfig,
} from "../photo/lensPerspectiveEngine";
import {
  createDefaultLiquifyConfig,
  hasActiveLiquify,
  type LiquifyConfig,
  resetLiquifyConfig,
} from "../photo/liquifyWarpEngine";
import { MagicWandRefinePanel } from "../photo/MagicWandRefinePanel";
import {
  type MagicWandConfig,
  type MagicWandPreviewSample,
  resetMagicWandConfig,
} from "../photo/magicWandRefineEngine";
import { OnionSkinPanel, type OnionSkinPanelTab } from "../photo/OnionSkinPanel";
import { type OnionSkinProjectState, resolveCurrentDrawing } from "../photo/onionSkinEngine";
import {
  onionSkinActions,
  resolveProjectOnionSkin,
  useOnionSkinState,
} from "../photo/onionSkinStore";
import { PenCutoutPanel } from "../photo/PenCutoutPanel";
import { PerspectiveRulerPanel } from "../photo/PerspectiveRulerPanel";
import { PerspectiveWarpPanel } from "../photo/PerspectiveWarpPanel";
import { PhotoDetailDehazePanel } from "../photo/PhotoDetailDehazePanel";
import { PhotoRestorationStudioPanel } from "../photo/PhotoRestorationStudioPanel";
import {
  createDefaultPenCutoutConfig,
  hasActivePenCutout,
  isDefaultPenCutoutConfig,
  type PenCutoutConfig,
  resetPenCutoutConfig,
} from "../photo/penCutoutEngine";
import { usePerspectiveRulerProjectState } from "../photo/perspectiveRulerStore";
import {
  createDefaultPerspectiveWarpConfig,
  hasActivePerspectiveWarp,
  isIdentityPerspectiveWarpConfig,
  type PerspectiveWarpConfig,
  resetPerspectiveWarpConfig,
} from "../photo/perspectiveWarpEngine";
import {
  photoCompareEyedropperActions,
  undoLastToneEyedropperSample,
  usePhotoCompareEyedropperState,
} from "../photo/photoCompareEyedropperStore";
import {
  hasActivePhotoDetailDehaze,
  hasNonZeroPhotoDetailParams,
  type PhotoDetailPresetId,
} from "../photo/photoDetailDehazeEngine";
import {
  type PhotoDetailDehazeParamsPatch,
  photoDetailDehazeActions,
  resolveLayerPhotoDetailDehaze,
  usePhotoDetailDehazeState,
} from "../photo/photoDetailDehazeStore";
import { renderPhotoProToCanvas } from "../photo/photoProRenderer";
import {
  isDefaultMagicWandConfig,
  photoProActions,
  resolveLayerBlendIf,
  resolveLayerGroundReflection,
  resolveLayerLiquify,
  resolveLayerPenCutout,
  resolveLayerPerspectiveWarp,
  resolveLayerStyle,
  resolveProjectColorMatchWipe,
  resolveProjectCropStraighten,
  resolveProjectHslMixer,
  resolveProjectLensPerspective,
  resolveProjectLevels,
  resolveProjectLutGrading,
  resolveProjectMagicWand,
  resolveProjectMagicWandPreviewSample,
  resolveProjectSmartFilters,
  useEffectivePhotoProject,
  usePhotoProState,
} from "../photo/photoProStore";
import { RetouchHealPanel } from "../photo/RetouchHealPanel";
import { hasActiveRetouchHeal, type RetouchMode } from "../photo/retouchHealEngine";
import {
  type RetouchBrushParamsPatch,
  resolveLayerRetouchHeal,
  retouchHealActions,
  useRetouchHealState,
} from "../photo/retouchHealStore";
import { SavedSelectionsPanel } from "../photo/SavedSelectionsPanel";
import { ScreentonePanel } from "../photo/ScreentonePanel";
import { type SemanticPaintLayerRgbaSample, SemanticPaintPanel } from "../photo/SemanticPaintPanel";
import { SnsBatchExportModal } from "../photo/SnsBatchExportModal";
import { useSavedSelectionProjectState } from "../photo/savedSelectionStore";
import { useScreentoneProjectState } from "../photo/screentoneStore";
import {
  resolveProjectSemanticPaint,
  semanticPaintActions,
  useSemanticPaintState,
} from "../photo/semanticPaintStore";
import { hasActiveSmartFilters, type SmartFilterStack } from "../photo/smartFilterMath";
import { TextWarpTelopPanel } from "../photo/TextWarpTelopPanel";
import {
  createDefaultTextWarpTelopConfig,
  hasActiveTextWarpTelop,
  type TextWarpTelopConfig,
} from "../photo/textWarpTelopEngine";
import {
  resolveLayerTextWarpTelop,
  textWarpTelopActions,
  useTextWarpTelopState,
} from "../photo/textWarpTelopStore";
import { getToneEyedropperOption, TONE_EYEDROPPER_OPTIONS } from "../photo/toneBalanceEyedropper";
import type { ScopeColorGradeParams } from "../scopes/scopeMath";
import { type VideoScopeMode, VideoScopesPanel } from "../scopes/VideoScopesPanel";
import {
  COLOR_GRADE_PRESETS,
  type ColorGradePresetId,
  detectActiveColorPreset,
  resolveColorPresetAdjustment,
} from "./colorPresets";
import { FontWarningBanner } from "./FontWarningBanner";
import {
  type FontResolutionDiagnostic,
  hasFontDiagnosticWarnings,
  useFontResolutionDiagnostic,
} from "./fontDiagnostics";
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
import {
  isEditableShapeLayer,
  isEditableTextLayer,
  resolveTextEditorStateFromLayer,
  type ShapeLayerUpdatePatch,
  type TextLayerUpdatePatch,
} from "./textShapeEditorModel";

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

export type PhotoInspectorCategoryId = "color" | "detailColor" | "effects" | "frameScopes";

export type PhotoInspectorSectionId =
  "grade" | "transform" | "curve" | "wheels" | "levelsHsl" | "scopes" | "cropStraighten";

export type PhotoInspectorExtendedSectionId =
  | PhotoInspectorSectionId
  | "filters"
  | "lut"
  | "colorMatch"
  | "layerStyles"
  | "magicWand"
  | "liquify"
  | "lensPerspective";

export interface PhotoInspectorCategoryMeta {
  readonly id: PhotoInspectorCategoryId;
  readonly label: string;
  readonly sections: readonly PhotoInspectorExtendedSectionId[];
}

export const PHOTO_INSPECTOR_CATEGORIES: readonly PhotoInspectorCategoryMeta[] = [
  { id: "color", label: "色調", sections: ["grade", "lut", "colorMatch"] },
  { id: "detailColor", label: "詳細色", sections: ["curve", "wheels", "levelsHsl"] },
  {
    id: "effects",
    label: "効果・変形",
    sections: ["layerStyles", "magicWand", "liquify", "filters", "transform"],
  },
  {
    id: "frameScopes",
    label: "切り抜き・計器",
    sections: ["cropStraighten", "lensPerspective", "scopes"],
  },
];

export function resolvePhotoInspectorCategory(
  sectionId: PhotoInspectorExtendedSectionId,
): PhotoInspectorCategoryId {
  for (const category of PHOTO_INSPECTOR_CATEGORIES) {
    if (category.sections.includes(sectionId)) {
      return category.id;
    }
  }
  return "color";
}

export function normalizePhotoInspectorSectionId(
  sectionId: PhotoInspectorExtendedSectionId | "crop" | "all",
): PhotoInspectorExtendedSectionId {
  if (sectionId === "all") return "grade";
  if (sectionId === "crop") return "cropStraighten";
  return sectionId;
}

export interface PhotoInspectorProps {
  studio: StudioStateController;
  onPresetApplied?: (presetId: ColorGradePresetId, adjustment: ColorAdjustmentDto) => void;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onAddLayerEffect?: (layerId: string, effect: LayerEffectEntryDto) => void | Promise<void>;
  onRemoveLayerEffect?: (layerId: string, effectId: string) => void | Promise<void>;
  onUpdateTextLayer?: (patch: TextLayerUpdatePatch) => void | Promise<void>;
  onUpdateShapeLayer?: (patch: ShapeLayerUpdatePatch) => void | Promise<void>;
  onSyncColorWheels?: (input: SetColorWheelsInput) => void | Promise<void>;
  levels?: LevelsState;
  hsl?: HslMixerState;
  smartFilters?: SmartFilterStack;
  lutGrading?: LutGradingState;
  customLuts?: readonly ParsedLut[];
  colorMatchWipe?: ColorMatchWipeState;
  layerStyle?: LayerStyleConfig;
  copiedLayerStyle?: LayerStyleConfig | null;
  blendIf?: BlendIfConfig;
  gradientPattern?: LayerGradientPatternConfig;
  textWarpTelop?: TextWarpTelopConfig;
  magicWand?: MagicWandConfig;
  magicWandSample?: MagicWandPreviewSample | null;
  liquify?: LiquifyConfig;
  perspectiveWarp?: PerspectiveWarpConfig;
  penCutout?: PenCutoutConfig;
  groundReflection?: GroundReflectionConfig;
  cropStraighten?: CropStraightenConfig;
  lensPerspective?: LensPerspectiveConfig;
  initialOpenSection?: PhotoInspectorExtendedSectionId | "crop" | "all";
  initialFiltersOpen?: boolean;
  initialLutOpen?: boolean;
  initialColorMatchOpen?: boolean;
  initialLayerStylesOpen?: boolean;
  initialBlendIfOpen?: boolean;
  initialGradientPatternOpen?: boolean;
  initialTextWarpTelopOpen?: boolean;
  initialRetouchHealOpen?: boolean;
  initialContentAwareFillOpen?: boolean;
  initialDodgeBurnOpen?: boolean;
  initialDetailDehazeOpen?: boolean;
  initialSemanticPaintOpen?: boolean;
  initialOnionSkinOpen?: boolean;
  initialOnionSkinTab?: OnionSkinPanelTab;
  initialBoneDeformOpen?: boolean;
  initialSnsBatchOpen?: boolean;
  initialMagicWandOpen?: boolean;
  initialLiquifyOpen?: boolean;
  initialPerspectiveWarpOpen?: boolean;
  initialPenCutoutOpen?: boolean;
  initialSavedSelectionsOpen?: boolean;
  initialPerspectiveRulerOpen?: boolean;
  initialGroundReflectionOpen?: boolean;
  initialCropStraightenOpen?: boolean;
  initialLensPerspectiveOpen?: boolean;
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
  onBlendIfChange?: (layerId: string, next: BlendIfConfig) => void;
  onGradientPatternChange?: (layerId: string, next: LayerGradientPatternConfig) => void;
  onTextWarpTelopChange?: (layerId: string, next: TextWarpTelopConfig) => void;
  onMagicWandChange?: (next: MagicWandConfig) => void;
  onLiquifyChange?: (layerId: string, next: LiquifyConfig) => void;
  onPerspectiveWarpChange?: (layerId: string, next: PerspectiveWarpConfig) => void;
  onPenCutoutChange?: (layerId: string, next: PenCutoutConfig) => void;
  onGroundReflectionChange?: (layerId: string, next: GroundReflectionConfig) => void;
  onCropStraightenChange?: (next: CropStraightenConfig) => void;
  onApplyCropStraighten?: (config: CropStraightenConfig) => void;
  onLensPerspectiveChange?: (next: LensPerspectiveConfig) => void;
  fontDiagnosticOverride?: FontResolutionDiagnostic | null;
}

const INSPECTOR_SECTION_PILLS: ReadonlyArray<{
  id: PhotoInspectorExtendedSectionId;
  category: PhotoInspectorCategoryId;
  shortLabel: string;
}> = [
  { id: "grade", category: "color", shortLabel: "基本色調" },
  { id: "lut", category: "color", shortLabel: "LUT" },
  { id: "colorMatch", category: "color", shortLabel: "色合わせ" },
  { id: "curve", category: "detailColor", shortLabel: "カーブ" },
  { id: "wheels", category: "detailColor", shortLabel: "ホイール" },
  { id: "levelsHsl", category: "detailColor", shortLabel: "レベル/HSL" },
  { id: "layerStyles", category: "effects", shortLabel: "fx スタイル" },
  { id: "magicWand", category: "effects", shortLabel: "自動選択" },
  { id: "liquify", category: "effects", shortLabel: "ゆがみ補正" },
  { id: "filters", category: "effects", shortLabel: "フィルター" },
  { id: "transform", category: "effects", shortLabel: "変形/FX" },
  { id: "cropStraighten", category: "frameScopes", shortLabel: "切り抜き" },
  { id: "lensPerspective", category: "frameScopes", shortLabel: "レンズ・遠近" },
  { id: "scopes", category: "frameScopes", shortLabel: "映像計器" },
];

export function PhotoInspector({
  studio,
  onPresetApplied,
  onSetLayerTransform,
  onAddLayerEffect,
  onRemoveLayerEffect,
  onUpdateTextLayer,
  onUpdateShapeLayer,
  onSyncColorWheels,
  levels: controlledLevels,
  hsl: controlledHsl,
  smartFilters: controlledSmartFilters,
  lutGrading: controlledLutGrading,
  customLuts: controlledCustomLuts,
  colorMatchWipe: controlledColorMatchWipe,
  layerStyle: controlledLayerStyle,
  copiedLayerStyle: controlledCopiedLayerStyle,
  blendIf: controlledBlendIf,
  gradientPattern: controlledGradientPattern,
  textWarpTelop: controlledTextWarpTelop,
  magicWand: controlledMagicWand,
  magicWandSample: controlledMagicWandSample,
  liquify: controlledLiquify,
  perspectiveWarp: controlledPerspectiveWarp,
  penCutout: controlledPenCutout,
  groundReflection: controlledGroundReflection,
  cropStraighten: controlledCropStraighten,
  lensPerspective: controlledLensPerspective,
  initialOpenSection = "grade",
  initialFiltersOpen,
  initialLutOpen,
  initialColorMatchOpen,
  initialLayerStylesOpen,
  initialBlendIfOpen,
  initialGradientPatternOpen,
  initialTextWarpTelopOpen,
  initialRetouchHealOpen,
  initialContentAwareFillOpen,
  initialDodgeBurnOpen,
  initialDetailDehazeOpen,
  initialSemanticPaintOpen,
  initialOnionSkinOpen,
  initialOnionSkinTab,
  initialBoneDeformOpen,
  initialSnsBatchOpen,
  initialMagicWandOpen,
  initialLiquifyOpen,
  initialPerspectiveWarpOpen,
  initialPenCutoutOpen,
  initialSavedSelectionsOpen,
  initialPerspectiveRulerOpen,
  initialGroundReflectionOpen,
  initialCropStraightenOpen,
  initialLensPerspectiveOpen,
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
  onBlendIfChange,
  onGradientPatternChange,
  onTextWarpTelopChange,
  onMagicWandChange,
  onLiquifyChange,
  onPerspectiveWarpChange,
  onPenCutoutChange,
  onGroundReflectionChange,
  onCropStraightenChange,
  onApplyCropStraighten,
  onLensPerspectiveChange,
  fontDiagnosticOverride,
}: PhotoInspectorProps) {
  const proState = usePhotoProState();
  const gradientPatternState = useGradientPatternState();
  const textWarpTelopState = useTextWarpTelopState();
  const retouchHealState = useRetouchHealState();
  const dodgeBurnState = useDodgeBurnState();
  const detailDehazeState = usePhotoDetailDehazeState();
  const semanticPaintState = useSemanticPaintState();
  const onionSkinState = useOnionSkinState();
  const boneDeformState = useBoneDeformEvalState();
  const compareEyedropperState = usePhotoCompareEyedropperState();
  const isAllOpenInitial = initialOpenSection === "all";
  const normalizedInitialSection = normalizePhotoInspectorSectionId(initialOpenSection);
  const initialCategory = resolvePhotoInspectorCategory(normalizedInitialSection);

  const [activeSectionId, setActiveSectionId] =
    useState<PhotoInspectorExtendedSectionId>(normalizedInitialSection);
  const [activeCategory, setActiveCategory] = useState<PhotoInspectorCategoryId>(initialCategory);
  const [allSectionsMode, setAllSectionsMode] = useState<boolean>(isAllOpenInitial);

  const inspectorScrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const masterAdjTokenRef = useRef(0);
  const cropTokenRef = useRef(0);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const sectionRefs = useRef<
    Partial<Record<PhotoInspectorExtendedSectionId, HTMLDivElement | null>>
  >({});
  const lastSectionByCategoryRef = useRef<
    Record<PhotoInspectorCategoryId, PhotoInspectorExtendedSectionId>
  >({
    color: "grade",
    detailColor: "curve",
    effects: "layerStyles",
    frameScopes: "cropStraighten",
    [initialCategory]: normalizedInitialSection,
  });

  const [gradeOpen, setGradeOpen] = useState(
    isAllOpenInitial || normalizedInitialSection === "grade",
  );
  const [lutOpen, setLutOpen] = useState(
    initialLutOpen ?? (isAllOpenInitial || normalizedInitialSection === "lut"),
  );
  const [colorMatchOpen, setColorMatchOpen] = useState(
    initialColorMatchOpen ?? (isAllOpenInitial || normalizedInitialSection === "colorMatch"),
  );
  const [layerStylesOpen, setLayerStylesOpen] = useState(
    initialLayerStylesOpen ?? (isAllOpenInitial || normalizedInitialSection === "layerStyles"),
  );
  const [blendIfOpen, setBlendIfOpen] = useState(initialBlendIfOpen ?? true);
  const [gradientPatternOpen, setGradientPatternOpen] = useState(
    initialGradientPatternOpen ?? false,
  );
  const [textWarpTelopOpen, setTextWarpTelopOpen] = useState(initialTextWarpTelopOpen ?? false);
  const [retouchHealOpen, setRetouchHealOpen] = useState(initialRetouchHealOpen ?? false);
  const [contentAwareFillOpen, setContentAwareFillOpen] = useState(
    initialContentAwareFillOpen ?? false,
  );
  const [photoRestorationOpen, setPhotoRestorationOpen] = useState(false);
  const [dodgeBurnOpen, setDodgeBurnOpen] = useState(initialDodgeBurnOpen ?? false);
  const [detailDehazeOpen, setDetailDehazeOpen] = useState(initialDetailDehazeOpen ?? false);
  const [semanticPaintOpen, setSemanticPaintOpen] = useState(initialSemanticPaintOpen ?? false);
  const [onionSkinOpen, setOnionSkinOpen] = useState(initialOnionSkinOpen ?? false);
  const [boneDeformOpen, setBoneDeformOpen] = useState(initialBoneDeformOpen ?? false);
  const [snsBatchSectionOpen, setSnsBatchSectionOpen] = useState(false);
  const [snsBatchModalOpen, setSnsBatchModalOpen] = useState(Boolean(initialSnsBatchOpen));
  const [magicWandOpen, setMagicWandOpen] = useState(
    initialMagicWandOpen ?? (isAllOpenInitial || normalizedInitialSection === "magicWand"),
  );
  const [liquifyOpen, setLiquifyOpen] = useState(
    initialLiquifyOpen ?? (isAllOpenInitial || normalizedInitialSection === "liquify"),
  );
  const [perspectiveWarpOpen, setPerspectiveWarpOpen] = useState(
    initialPerspectiveWarpOpen ?? false,
  );
  const [penCutoutOpen, setPenCutoutOpen] = useState(initialPenCutoutOpen ?? false);
  const [savedSelectionsOpen, setSavedSelectionsOpen] = useState(
    initialSavedSelectionsOpen ?? false,
  );
  const [perspectiveRulerOpen, setPerspectiveRulerOpen] = useState(
    initialPerspectiveRulerOpen ?? false,
  );
  const [screentoneOpen, setScreentoneOpen] = useState(false);
  const [groundReflectionOpen, setGroundReflectionOpen] = useState(
    initialGroundReflectionOpen ?? false,
  );
  const [cropStraightenOpen, setCropStraightenOpen] = useState(
    initialCropStraightenOpen ??
      (isAllOpenInitial || normalizedInitialSection === "cropStraighten"),
  );
  const [lensPerspectiveOpen, setLensPerspectiveOpen] = useState(
    initialLensPerspectiveOpen ??
      (isAllOpenInitial || normalizedInitialSection === "lensPerspective"),
  );
  const [transformOpen, setTransformOpen] = useState(
    isAllOpenInitial || normalizedInitialSection === "transform",
  );
  const [filtersOpen, setFiltersOpen] = useState(
    initialFiltersOpen ?? (isAllOpenInitial || normalizedInitialSection === "filters"),
  );
  const [curveOpen, setCurveOpen] = useState(
    isAllOpenInitial || normalizedInitialSection === "curve",
  );
  const [wheelsOpen, setWheelsOpen] = useState(
    isAllOpenInitial || normalizedInitialSection === "wheels",
  );
  const [levelsHslOpen, setLevelsHslOpen] = useState(
    initialLevelsHslOpen ?? (isAllOpenInitial || normalizedInitialSection === "levelsHsl"),
  );
  const [scopesOpen, setScopesOpen] = useState(
    initialScopesOpen ?? (isAllOpenInitial || normalizedInitialSection === "scopes"),
  );
  // 明示的に initial*Open=false が指定されない限り非表示時は DOM 状態を保持し、タブ切替時のチャンネル・計器モード維持と既存互換を両立する
  const [lutMounted, setLutMounted] = useState(initialLutOpen !== false);
  const [colorMatchMounted, setColorMatchMounted] = useState(initialColorMatchOpen !== false);
  const [layerStylesMounted, setLayerStylesMounted] = useState(initialLayerStylesOpen !== false);
  const [magicWandMounted, setMagicWandMounted] = useState(initialMagicWandOpen !== false);
  const [liquifyMounted, setLiquifyMounted] = useState(initialLiquifyOpen !== false);
  const [cropStraightenMounted, setCropStraightenMounted] = useState(
    initialCropStraightenOpen !== false,
  );
  const [lensPerspectiveMounted, setLensPerspectiveMounted] = useState(
    initialLensPerspectiveOpen !== false,
  );
  const [filtersMounted, setFiltersMounted] = useState(initialFiltersOpen !== false);
  const [levelsHslMounted, setLevelsHslMounted] = useState(initialLevelsHslOpen !== false);
  const [scopesMounted, setScopesMounted] = useState(initialScopesOpen !== false);

  const openSectionStates: Record<PhotoInspectorExtendedSectionId, boolean> = {
    grade: gradeOpen,
    lut: lutOpen,
    colorMatch: colorMatchOpen,
    layerStyles: layerStylesOpen,
    magicWand: magicWandOpen,
    liquify: liquifyOpen,
    cropStraighten: cropStraightenOpen,
    lensPerspective: lensPerspectiveOpen,
    transform: transformOpen,
    filters: filtersOpen,
    curve: curveOpen,
    wheels: wheelsOpen,
    levelsHsl: levelsHslOpen,
    scopes: scopesOpen,
  };

  const allSectionsOpen =
    gradeOpen &&
    lutOpen &&
    colorMatchOpen &&
    layerStylesOpen &&
    magicWandOpen &&
    liquifyOpen &&
    cropStraightenOpen &&
    lensPerspectiveOpen &&
    transformOpen &&
    filtersOpen &&
    curveOpen &&
    wheelsOpen &&
    levelsHslOpen &&
    scopesOpen;

  const isSectionVisible = (sectionId: PhotoInspectorExtendedSectionId): boolean =>
    allSectionsMode || activeSectionId === sectionId || openSectionStates[sectionId];

  const scrollSectionIntoView = (
    sectionId: PhotoInspectorExtendedSectionId,
    resetScrollTop: boolean,
  ) => {
    if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (resetScrollTop && inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
    const performScroll = () => {
      scrollRafRef.current = null;
      if (!mountedRef.current) return;
      if (resetScrollTop && inspectorScrollRef.current) {
        inspectorScrollRef.current.scrollTop = 0;
        return;
      }
      const target = sectionRefs.current[sectionId];
      if (target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "start", behavior: "auto" });
      }
    };
    if (typeof requestAnimationFrame === "function") {
      scrollRafRef.current = requestAnimationFrame(performScroll);
    } else {
      performScroll();
    }
  };

  const ensureSectionOpenAndMounted = (sectionId: PhotoInspectorExtendedSectionId) => {
    if (sectionId === "grade") setGradeOpen(true);
    if (sectionId === "lut") {
      setLutOpen(true);
      setLutMounted(true);
    }
    if (sectionId === "colorMatch") {
      setColorMatchOpen(true);
      setColorMatchMounted(true);
    }
    if (sectionId === "layerStyles") {
      setLayerStylesOpen(true);
      setLayerStylesMounted(true);
    }
    if (sectionId === "magicWand") {
      setMagicWandOpen(true);
      setMagicWandMounted(true);
    }
    if (sectionId === "liquify") {
      setLiquifyOpen(true);
      setLiquifyMounted(true);
    }
    if (sectionId === "cropStraighten") {
      setCropStraightenOpen(true);
      setCropStraightenMounted(true);
    }
    if (sectionId === "lensPerspective") {
      setLensPerspectiveOpen(true);
      setLensPerspectiveMounted(true);
    }
    if (sectionId === "transform") setTransformOpen(true);
    if (sectionId === "filters") {
      setFiltersOpen(true);
      setFiltersMounted(true);
    }
    if (sectionId === "curve") setCurveOpen(true);
    if (sectionId === "wheels") setWheelsOpen(true);
    if (sectionId === "levelsHsl") {
      setLevelsHslOpen(true);
      setLevelsHslMounted(true);
    }
    if (sectionId === "scopes") {
      setScopesOpen(true);
      setScopesMounted(true);
    }
  };

  const focusSingleSection = (sectionId: PhotoInspectorExtendedSectionId) => {
    const category = resolvePhotoInspectorCategory(sectionId);
    lastSectionByCategoryRef.current[category] = sectionId;
    setActiveCategory(category);
    setActiveSectionId(sectionId);
    setAllSectionsMode(false);
    setGradeOpen(sectionId === "grade");
    setLutOpen(sectionId === "lut");
    setColorMatchOpen(sectionId === "colorMatch");
    setLayerStylesOpen(sectionId === "layerStyles");
    setMagicWandOpen(sectionId === "magicWand");
    setLiquifyOpen(sectionId === "liquify");
    setCropStraightenOpen(sectionId === "cropStraighten");
    setLensPerspectiveOpen(sectionId === "lensPerspective");
    setTransformOpen(sectionId === "transform");
    setFiltersOpen(sectionId === "filters");
    setCurveOpen(sectionId === "curve");
    setWheelsOpen(sectionId === "wheels");
    setLevelsHslOpen(sectionId === "levelsHsl");
    setScopesOpen(sectionId === "scopes");
    if (sectionId === "lut") {
      setLutMounted(true);
    }
    if (sectionId === "colorMatch") {
      setColorMatchMounted(true);
    }
    if (sectionId === "layerStyles") {
      setLayerStylesMounted(true);
    }
    if (sectionId === "magicWand") {
      setMagicWandMounted(true);
    }
    if (sectionId === "liquify") {
      setLiquifyMounted(true);
    }
    if (sectionId === "cropStraighten") {
      setCropStraightenMounted(true);
    }
    if (sectionId === "lensPerspective") {
      setLensPerspectiveMounted(true);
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
    scrollSectionIntoView(sectionId, true);
  };

  const handleSelectCategory = (categoryId: PhotoInspectorCategoryId) => {
    const categoryMeta =
      PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === categoryId) ??
      PHOTO_INSPECTOR_CATEGORIES[0];
    const targetSection = lastSectionByCategoryRef.current[categoryId] ?? categoryMeta.sections[0];
    if (allSectionsMode) {
      setActiveCategory(categoryId);
      setActiveSectionId(targetSection);
      ensureSectionOpenAndMounted(targetSection);
      scrollSectionIntoView(targetSection, false);
      return;
    }
    focusSingleSection(targetSection);
  };

  const handleSelectSectionPill = (sectionId: PhotoInspectorExtendedSectionId) => {
    if (allSectionsMode) {
      const category = resolvePhotoInspectorCategory(sectionId);
      lastSectionByCategoryRef.current[category] = sectionId;
      setActiveCategory(category);
      setActiveSectionId(sectionId);
      ensureSectionOpenAndMounted(sectionId);
      scrollSectionIntoView(sectionId, false);
      return;
    }
    focusSingleSection(sectionId);
  };

  const toggleExpandAll = () => {
    if (allSectionsOpen || allSectionsMode) {
      focusSingleSection(activeSectionId);
      return;
    }
    setAllSectionsMode(true);
    setGradeOpen(true);
    setLutOpen(true);
    setColorMatchOpen(true);
    setLayerStylesOpen(true);
    setMagicWandOpen(true);
    setLiquifyOpen(true);
    setCropStraightenOpen(true);
    setLensPerspectiveOpen(true);
    setTransformOpen(true);
    setFiltersOpen(true);
    setCurveOpen(true);
    setWheelsOpen(true);
    setLevelsHslOpen(true);
    setScopesOpen(true);
    setLutMounted(true);
    setColorMatchMounted(true);
    setLayerStylesMounted(true);
    setMagicWandMounted(true);
    setLiquifyMounted(true);
    setCropStraightenMounted(true);
    setLensPerspectiveMounted(true);
    setFiltersMounted(true);
    setLevelsHslMounted(true);
    setScopesMounted(true);
  };

  const project = useEffectivePhotoProject(studio.project, proState);
  const projectId = project?.id ?? null;
  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;
  const prevProjectIdRef = useRef<string | null>(projectId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      masterAdjTokenRef.current += 1;
      cropTokenRef.current += 1;
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    masterAdjTokenRef.current += 1;
    cropTokenRef.current += 1;
    setInspectorError(null);
    setSnsBatchModalOpen(false);
  }, [projectId]);

  const runMasterAdjustment = useCallback(
    async (next: ColorAdjustmentDto, errorMessage: string): Promise<boolean> => {
      const targetProjectId = projectIdRef.current;
      if (!targetProjectId) return false;
      const token = ++masterAdjTokenRef.current;
      try {
        await studio.applyMasterAdjustment(next);
        const isLatest =
          mountedRef.current &&
          projectIdRef.current === targetProjectId &&
          token === masterAdjTokenRef.current;
        if (isLatest) {
          setInspectorError(null);
        }
        return isLatest;
      } catch (err) {
        const isLatest =
          mountedRef.current &&
          projectIdRef.current === targetProjectId &&
          token === masterAdjTokenRef.current;
        if (isLatest) {
          const detail =
            err instanceof Error && err.message.trim() ? `（${err.message.trim()}）` : "";
          setInspectorError(`${errorMessage}${detail}`);
        }
        return false;
      }
    },
    [studio],
  );

  const runCropAction = useCallback(
    async (
      crop: Parameters<StudioStateController["applyCrop"]>[0],
      errorMessage: string,
    ): Promise<boolean> => {
      const targetProjectId = projectIdRef.current;
      if (!targetProjectId) return false;
      const token = ++cropTokenRef.current;
      try {
        await studio.applyCrop(crop);
        const isLatest =
          mountedRef.current &&
          projectIdRef.current === targetProjectId &&
          token === cropTokenRef.current;
        if (isLatest) {
          setInspectorError(null);
        }
        return isLatest;
      } catch (err) {
        const isLatest =
          mountedRef.current &&
          projectIdRef.current === targetProjectId &&
          token === cropTokenRef.current;
        if (isLatest) {
          const detail =
            err instanceof Error && err.message.trim() ? `（${err.message.trim()}）` : "";
          setInspectorError(`${errorMessage}${detail}`);
        }
        return false;
      }
    },
    [studio],
  );

  const adj = project?.masterAdjustment ?? ZERO_COLOR_ADJUSTMENT;
  const scopeColorGrade = useMemo(() => buildPhotoScopeColorGrade(adj), [adj]);
  const scopeGradeModified = isPhotoScopeGradeModified(scopeColorGrade);
  const activePresetId = detectActiveColorPreset(adj);
  const wheelsModified = !isPhotoColorWheelsNeutral(fromColorWheelsSpecDto(project?.colorWheels));

  const activeLevels = useMemo(
    () => controlledLevels ?? resolveProjectLevels(proState, project?.id ?? null),
    [controlledLevels, proState, project?.id],
  );
  const activeHsl = useMemo(
    () => controlledHsl ?? resolveProjectHslMixer(proState, project?.id ?? null),
    [controlledHsl, proState, project?.id],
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
    if (!project) return;
    if (!controlledLutGrading) {
      photoProActions.setLutGrading(next, project.id);
    }
    onLutChange?.(next);
  };

  const handleImportLut = (lut: ParsedLut) => {
    if (!project) return;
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
    if (!project) return;
    const merged = controlledColorMatchWipe
      ? mergeColorMatchPanelConfig(activeColorMatchWipe, nextConfig)
      : photoProActions.setColorMatchWipe(nextConfig, project.id);
    onColorMatchWipeChange?.(merged);
  };

  const handleToggleColorMatchBypass = () => {
    if (!project || !colorMatchHasNonDefault) return;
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
    if (!project) return;
    if (!controlledSmartFilters) {
      photoProActions.setSmartFilterStack(next, project.id);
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
    if (!project) return;
    if (!controlledLevels) {
      photoProActions.setLevels(next, project.id);
    }
    onLevelsChange?.(next);
  };

  const handleHslChange = (next: HslMixerState) => {
    if (!project) return;
    if (!controlledHsl) {
      photoProActions.setHslMixer(next, project.id);
    }
    onHslChange?.(next);
  };

  const handleResetLevelsAndHsl = () => {
    if (!project || !levelsHslModified) return;
    const nextLevels = createDefaultLevelsState();
    const nextHsl = createDefaultHslMixerState();
    if (!controlledLevels && !controlledHsl) {
      photoProActions.resetLevelsAndHsl(project.id);
    } else {
      if (!controlledLevels) {
        photoProActions.resetLevels(project.id);
      }
      if (!controlledHsl) {
        photoProActions.resetHslMixer(project.id);
      }
    }
    onLevelsChange?.(nextLevels);
    onHslChange?.(nextHsl);
  };

  const layers = project?.layers ?? [];
  const hasLayers = layers.length > 0;
  const selectedLayer =
    layers.find((item) => item.id === studio.selectedLayerId) ?? layers[layers.length - 1] ?? null;

  const selectedTextSpecOverride = selectedLayer
    ? proState.layerTextSpecs[selectedLayer.id]
    : undefined;
  const selectedShapeSpecOverride = selectedLayer
    ? proState.layerShapeSpecs[selectedLayer.id]
    : undefined;
  const selectedLayerIsText = isEditableTextLayer(selectedLayer, selectedTextSpecOverride);
  const selectedLayerIsShape = isEditableShapeLayer(
    selectedLayer,
    selectedShapeSpecOverride,
    selectedTextSpecOverride,
  );
  const selectedTextSummary =
    selectedLayer && selectedLayerIsText
      ? resolveTextEditorStateFromLayer(selectedLayer, {
          textSpecOverride: selectedTextSpecOverride,
        })
      : null;
  const selectedTextFontDiagnostic = useFontResolutionDiagnostic(
    selectedTextSummary?.fontFamily ?? null,
    selectedTextSummary?.text ?? null,
    "photo_text",
    selectedLayerIsText ? fontDiagnosticOverride : undefined,
  );
  const showCollapsedTextFontBanner =
    selectedLayerIsText && !transformOpen && hasFontDiagnosticWarnings(selectedTextFontDiagnostic);
  const showCollapsedLayerContentShortcut =
    !transformOpen && (selectedLayerIsText || selectedLayerIsShape);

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
    if (!project || !selectedLayer) return;
    if (!controlledLayerStyle) {
      photoProActions.setLayerStyle(selectedLayer.id, next);
    }
    onLayerStyleChange?.(selectedLayer.id, next);
  };

  const handleCopyLayerStyle = (style: LayerStyleConfig) => {
    photoProActions.copyLayerStyle(style);
  };

  const handlePasteLayerStyle = () => {
    if (!project || !selectedLayer) return;
    const pasted = photoProActions.pasteLayerStyle(selectedLayer.id);
    if (pasted) {
      onLayerStyleChange?.(selectedLayer.id, pasted);
    }
  };

  const handleResetLayerStyle = () => {
    if (!project || !selectedLayer) return;
    const resetConfig = controlledLayerStyle
      ? createDefaultLayerStyleConfig()
      : photoProActions.resetLayerStyle(selectedLayer.id);
    onLayerStyleChange?.(selectedLayer.id, resetConfig);
  };

  const activeBlendIf = useMemo(
    () =>
      controlledBlendIf ??
      resolveLayerBlendIf(proState, selectedLayer?.id ?? null, project?.id ?? null),
    [controlledBlendIf, proState, selectedLayer?.id, project?.id],
  );
  const blendIfModified = hasActiveBlendIf(activeBlendIf);

  const handleBlendIfChange = (next: BlendIfConfig) => {
    if (!project) return;
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    if (!controlledBlendIf) {
      photoProActions.setLayerBlendIf(targetLayerId, next, project.id);
    }
    onBlendIfChange?.(targetLayerId, next);
  };

  const handleResetBlendIf = () => {
    if (!project) return;
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    const resetConfig = controlledBlendIf
      ? resetBlendIfConfig()
      : photoProActions.resetLayerBlendIf(targetLayerId, project.id);
    onBlendIfChange?.(targetLayerId, resetConfig ?? createDefaultBlendIfConfig());
  };

  const activeGradientPattern = useMemo(
    () =>
      controlledGradientPattern ??
      resolveLayerGradientPattern(
        gradientPatternState,
        selectedLayer?.id ?? null,
        project?.id ?? null,
      ),
    [controlledGradientPattern, gradientPatternState, selectedLayer?.id, project?.id],
  );
  const gradientPatternModified = hasActiveGradientPattern(activeGradientPattern);

  const handleGradientPatternChange = (next: LayerGradientPatternConfig) => {
    if (!project) return;
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    if (!controlledGradientPattern) {
      gradientPatternActions.setLayerConfig(targetLayerId, next, project.id);
    }
    onGradientPatternChange?.(targetLayerId, next);
  };

  const handleResetGradientPattern = () => {
    if (!project) return;
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    const resetConfig = controlledGradientPattern
      ? createDefaultLayerGradientPatternConfig()
      : gradientPatternActions.resetLayerConfig(targetLayerId, project.id);
    onGradientPatternChange?.(targetLayerId, resetConfig);
  };

  const activeTextWarpTelop = useMemo(
    () =>
      controlledTextWarpTelop ??
      resolveLayerTextWarpTelop(textWarpTelopState, selectedLayer?.id ?? null, project?.id ?? null),
    [controlledTextWarpTelop, textWarpTelopState, selectedLayer?.id, project?.id],
  );
  const textWarpTelopModified = hasActiveTextWarpTelop(activeTextWarpTelop);

  const handleTextWarpTelopChange = (next: TextWarpTelopConfig) => {
    if (!project) return;
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    if (!controlledTextWarpTelop) {
      textWarpTelopActions.setLayerConfig(targetLayerId, next, project.id);
    }
    onTextWarpTelopChange?.(targetLayerId, next);
  };

  const handleResetTextWarpTelop = () => {
    if (!project) return;
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    const resetConfig = controlledTextWarpTelop
      ? createDefaultTextWarpTelopConfig()
      : textWarpTelopActions.resetLayerConfig(targetLayerId, project.id);
    onTextWarpTelopChange?.(targetLayerId, resetConfig);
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
    if (!project) return;
    void runMasterAdjustment(
      {
        ...adj,
        [key]: value,
      },
      "色調補正の反映に失敗しました",
    );
  };

  const applyPreset = (presetId: ColorGradePresetId) => {
    if (!project) return;
    const nextAdjustment = resolveColorPresetAdjustment(presetId);
    const targetProjectId = project.id;
    void runMasterAdjustment(nextAdjustment, "色調プリセットの適用に失敗しました").then((ok) => {
      if (ok && mountedRef.current && projectIdRef.current === targetProjectId) {
        onPresetApplied?.(presetId, nextAdjustment);
      }
    });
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
    if (!project) return;
    if (!controlledCropStraighten) {
      photoProActions.setCropStraighten(next, project.id);
    }
    onCropStraightenChange?.(next);
  };

  const handleApplyCropStraighten = (config: CropStraightenConfig) => {
    if (!project) return;
    const applied = controlledCropStraighten
      ? config
      : photoProActions.setCropStraighten(config, project.id);
    const dims = computeEffectiveCropOutputDimensions(canvasW, canvasH, applied);
    if (hasActiveCropStraighten(applied)) {
      void runCropAction(
        {
          x: Math.round(dims.cropPixelRect.x),
          y: Math.round(dims.cropPixelRect.y),
          width: dims.width,
          height: dims.height,
          rotationDeg: applied.straightenDeg,
        },
        "切り抜き・傾き補正の適用に失敗しました",
      );
    } else {
      void runCropAction(null, "切り抜きの解除に失敗しました");
    }
    onApplyCropStraighten?.(applied);
  };

  const handleResetCropStraighten = () => {
    if (!project) return;
    const resetConfig = controlledCropStraighten
      ? resetCropStraightenConfig(activeCropStraighten.guideOverlay)
      : photoProActions.resetCropStraighten(project.id);
    if (project.crop) {
      void runCropAction(null, "切り抜き設定の初期化に失敗しました");
    }
    onCropStraightenChange?.(resetConfig);
  };

  const activeLensPerspective = useMemo(
    () => controlledLensPerspective ?? resolveProjectLensPerspective(proState, project?.id ?? null),
    [controlledLensPerspective, proState, project?.id],
  );
  const lensPerspectiveModified = hasActiveLensPerspective(activeLensPerspective);

  const handleLensPerspectiveChange = (next: LensPerspectiveConfig) => {
    if (!project) return;
    if (!controlledLensPerspective) {
      photoProActions.setLensPerspective(next, project.id);
    }
    onLensPerspectiveChange?.(next);
  };

  const handleResetLensPerspective = () => {
    if (!project) return;
    const resetConfig = controlledLensPerspective
      ? resetLensPerspectiveConfig()
      : photoProActions.resetLensPerspective(project.id);
    onLensPerspectiveChange?.(resetConfig);
  };

  const activeMagicWand = useMemo(
    () => controlledMagicWand ?? resolveProjectMagicWand(proState, project?.id ?? null),
    [controlledMagicWand, proState, project?.id],
  );
  const activeMagicWandSample = useMemo(
    () =>
      controlledMagicWandSample !== undefined
        ? controlledMagicWandSample
        : resolveProjectMagicWandPreviewSample(proState, project?.id ?? null),
    [controlledMagicWandSample, proState, project?.id],
  );
  const magicWandModified = activeMagicWand.enabled;
  const magicWandHasNonDefault = !isDefaultMagicWandConfig(activeMagicWand);

  const prevExtendedToolRef = useRef(proState.extendedTool);
  useEffect(() => {
    const prevTool = prevExtendedToolRef.current;
    prevExtendedToolRef.current = proState.extendedTool;
    if (proState.extendedTool === "magic_wand" && prevTool !== "magic_wand") {
      lastSectionByCategoryRef.current.effects = "magicWand";
      setActiveCategory("effects");
      setActiveSectionId("magicWand");
      setMagicWandOpen(true);
      setMagicWandMounted(true);
      if (!allSectionsMode) {
        setGradeOpen(false);
        setLutOpen(false);
        setColorMatchOpen(false);
        setLayerStylesOpen(false);
        setLiquifyOpen(false);
        setCropStraightenOpen(false);
        setLensPerspectiveOpen(false);
        setTransformOpen(false);
        setFiltersOpen(false);
        setCurveOpen(false);
        setWheelsOpen(false);
        setLevelsHslOpen(false);
        setScopesOpen(false);
      }
    }
  }, [proState.extendedTool, allSectionsMode]);

  const handleMagicWandChange = (next: MagicWandConfig) => {
    if (!project) return;
    if (!controlledMagicWand) {
      photoProActions.setMagicWand(next, project.id);
    }
    onMagicWandChange?.(next);
  };

  const handleResetMagicWand = () => {
    if (!project) return;
    const resetConfig = controlledMagicWand
      ? resetMagicWandConfig()
      : photoProActions.resetMagicWand(project.id);
    if (controlledMagicWand) {
      photoProActions.setMagicWandSeedPickActive(false);
    }
    onMagicWandChange?.(resetConfig);
  };

  const activeLiquify = useMemo(
    () =>
      controlledLiquify ??
      resolveLayerLiquify(proState, selectedLayer?.id ?? null, project?.id ?? null),
    [controlledLiquify, proState, selectedLayer?.id, project?.id],
  );
  const liquifyModified = hasActiveLiquify(activeLiquify);

  const handleLiquifyChange = (next: LiquifyConfig) => {
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    if (!controlledLiquify) {
      photoProActions.setLayerLiquify(targetLayerId, next, project?.id ?? null);
    }
    onLiquifyChange?.(targetLayerId, next);
  };

  const handleResetLiquify = () => {
    const targetLayerId = selectedLayer?.id;
    if (!targetLayerId) return;
    const resetConfig = controlledLiquify
      ? resetLiquifyConfig()
      : photoProActions.resetLayerLiquify(targetLayerId, project?.id ?? null);
    onLiquifyChange?.(targetLayerId, resetConfig ?? createDefaultLiquifyConfig());
  };

  const activePerspectiveWarpLayerId =
    selectedLayer?.id ?? project?.layers[project.layers.length - 1]?.id ?? null;
  const activePerspectiveWarp = useMemo(
    () =>
      controlledPerspectiveWarp ??
      resolveLayerPerspectiveWarp(proState, activePerspectiveWarpLayerId, project?.id ?? null),
    [controlledPerspectiveWarp, proState, activePerspectiveWarpLayerId, project?.id],
  );
  const perspectiveWarpModified = hasActivePerspectiveWarp(activePerspectiveWarp);
  const perspectiveWarpHasNonDefault = !isIdentityPerspectiveWarpConfig(activePerspectiveWarp);
  const perspectiveWarpVisible =
    activeCategory === "effects" || allSectionsMode || perspectiveWarpOpen;

  const handlePerspectiveWarpChange = (next: PerspectiveWarpConfig) => {
    const targetLayerId = activePerspectiveWarpLayerId;
    if (!targetLayerId) return;
    if (!controlledPerspectiveWarp) {
      photoProActions.setLayerPerspectiveWarp(targetLayerId, next, project?.id ?? null);
    }
    onPerspectiveWarpChange?.(targetLayerId, next);
  };

  const handleResetPerspectiveWarp = () => {
    const targetLayerId = activePerspectiveWarpLayerId;
    if (!targetLayerId) return;
    const resetConfig = controlledPerspectiveWarp
      ? resetPerspectiveWarpConfig(activePerspectiveWarp.showGridOverlay)
      : photoProActions.resetLayerPerspectiveWarp(targetLayerId, project?.id ?? null);
    onPerspectiveWarpChange?.(targetLayerId, resetConfig ?? createDefaultPerspectiveWarpConfig());
  };

  const handleTogglePerspectiveWarpEdit = () => {
    if (!project || !activePerspectiveWarpLayerId) return;
    if (!proState.perspectiveWarpEditActive) {
      retouchHealActions.setPaintActive(false);
      dodgeBurnActions.setPaintActive(false);
    }
    photoProActions.togglePerspectiveWarpEditActive();
  };

  const activePenCutoutLayerId =
    selectedLayer?.id ?? project?.layers[project.layers.length - 1]?.id ?? null;
  const activePenCutout = useMemo(
    () =>
      controlledPenCutout ??
      resolveLayerPenCutout(proState, activePenCutoutLayerId, project?.id ?? null),
    [controlledPenCutout, proState, activePenCutoutLayerId, project?.id],
  );
  const penCutoutModified = hasActivePenCutout(activePenCutout);
  const penCutoutHasNonDefault = !isDefaultPenCutoutConfig(activePenCutout);
  const penCutoutVisible = activeCategory === "effects" || allSectionsMode || penCutoutOpen;
  const savedSelectionsVisible =
    activeCategory === "effects" || allSectionsMode || savedSelectionsOpen;
  const savedSelectionsBucket = useSavedSelectionProjectState(project?.id ?? null);
  const savedSelectionsCount = savedSelectionsBucket.channels.length;
  const perspectiveRulerVisible =
    activeCategory === "frameScopes" || allSectionsMode || perspectiveRulerOpen;
  const perspectiveRulerSnapshot = usePerspectiveRulerProjectState(project?.id ?? null);
  const perspectiveRulerActive = perspectiveRulerSnapshot.data.settings.enabled;
  const screentoneVisible = activeCategory === "frameScopes" || allSectionsMode;
  const screentoneSnapshot = useScreentoneProjectState(project?.id ?? null);
  const screentoneActive =
    screentoneSnapshot.data.enabled && screentoneSnapshot.data.layers.length > 0;
  const contentAwareFillVisible = activeCategory === "effects" || allSectionsMode;
  const photoRestorationVisible = activeCategory === "effects" || allSectionsMode;
  const contentAwareFillLayerId = selectedLayer?.id ?? null;
  const contentAwareFillSnapshot = useContentAwareFillLayerState(
    project?.id ?? null,
    contentAwareFillLayerId,
  );
  const contentAwareFillActive =
    contentAwareFillSnapshot.applied || Boolean(contentAwareFillSnapshot.resultStats);

  const handlePenCutoutChange = (next: PenCutoutConfig) => {
    const targetLayerId = activePenCutoutLayerId;
    if (!targetLayerId) return;
    if (!controlledPenCutout) {
      photoProActions.setLayerPenCutout(targetLayerId, next, project?.id ?? null);
    }
    onPenCutoutChange?.(targetLayerId, next);
  };

  const handleResetPenCutout = () => {
    const targetLayerId = activePenCutoutLayerId;
    if (!targetLayerId) return;
    const resetConfig = controlledPenCutout
      ? resetPenCutoutConfig(activePenCutout.showPathOverlay)
      : photoProActions.resetLayerPenCutout(targetLayerId, project?.id ?? null);
    onPenCutoutChange?.(targetLayerId, resetConfig ?? createDefaultPenCutoutConfig());
  };

  const handleTogglePenCutoutEdit = () => {
    if (!project || !activePenCutoutLayerId) return;
    if (!proState.penCutoutEditActive) {
      retouchHealActions.setPaintActive(false);
      dodgeBurnActions.setPaintActive(false);
    }
    photoProActions.togglePenCutoutEditActive();
  };

  const activeGroundReflectionLayerId =
    selectedLayer?.id ?? project?.layers[project.layers.length - 1]?.id ?? null;
  const activeGroundReflection = useMemo(
    () =>
      controlledGroundReflection ??
      resolveLayerGroundReflection(proState, activeGroundReflectionLayerId, project?.id ?? null),
    [controlledGroundReflection, proState, activeGroundReflectionLayerId, project?.id],
  );
  const groundReflectionModified = hasActiveGroundReflection(activeGroundReflection);
  const groundReflectionHasNonDefault = !isDefaultGroundReflectionConfig(activeGroundReflection);
  const groundReflectionVisible =
    activeCategory === "effects" || allSectionsMode || groundReflectionOpen;

  const handleGroundReflectionChange = (next: GroundReflectionConfig) => {
    const targetLayerId = activeGroundReflectionLayerId;
    if (!targetLayerId) return;
    if (!controlledGroundReflection) {
      photoProActions.setLayerGroundReflection(targetLayerId, next, project?.id ?? null);
    }
    onGroundReflectionChange?.(targetLayerId, next);
  };

  const handleResetGroundReflection = () => {
    const targetLayerId = activeGroundReflectionLayerId;
    if (!targetLayerId) return;
    const resetConfig = controlledGroundReflection
      ? resetGroundReflectionConfig()
      : photoProActions.resetLayerGroundReflection(targetLayerId, project?.id ?? null);
    onGroundReflectionChange?.(targetLayerId, resetConfig ?? createDefaultGroundReflectionConfig());
  };

  const activeRetouchLayerId =
    selectedLayer?.id ?? project?.layers[project.layers.length - 1]?.id ?? null;
  const activeRetouchHeal = useMemo(
    () => resolveLayerRetouchHeal(retouchHealState, activeRetouchLayerId, project?.id ?? null),
    [retouchHealState, activeRetouchLayerId, project?.id],
  );
  const retouchHealModified = hasActiveRetouchHeal(activeRetouchHeal);

  useEffect(() => {
    if (!activeRetouchLayerId) return;
    if (proState.extendedTool === "healing") {
      retouchHealActions.setMode(activeRetouchLayerId, "spot_heal", project?.id ?? null);
    } else if (proState.extendedTool === "clone") {
      retouchHealActions.setMode(activeRetouchLayerId, "clone_stamp", project?.id ?? null);
    }
  }, [proState.extendedTool, activeRetouchLayerId, project?.id]);

  const handleRetouchSetMode = (mode: RetouchMode) => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.setMode(activeRetouchLayerId, mode, project?.id ?? null);
  };

  const handleRetouchUpdateBrushParams = (patch: RetouchBrushParamsPatch) => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.setBrushParams(activeRetouchLayerId, patch, project?.id ?? null);
  };

  const handleRetouchToggleEnabled = () => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.toggleEnabled(activeRetouchLayerId, project?.id ?? null);
  };

  const handleRetouchToggleShowBefore = (showBefore: boolean) => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.setShowBeforeOriginal(activeRetouchLayerId, showBefore, project?.id ?? null);
  };

  const handleRetouchUndoStroke = () => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.undoLastStroke(activeRetouchLayerId, project?.id ?? null);
  };

  const handleRetouchClearStrokes = () => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.clearStrokes(activeRetouchLayerId, project?.id ?? null);
  };

  const handleRetouchQuickDemoHeal = () => {
    if (!activeRetouchLayerId) return;
    retouchHealActions.applyQuickDemoHeal(activeRetouchLayerId, project?.id ?? null);
  };

  const activeDodgeBurn = useMemo(
    () => resolveLayerDodgeBurn(dodgeBurnState, activeRetouchLayerId, project?.id ?? null),
    [dodgeBurnState, activeRetouchLayerId, project?.id],
  );
  const dodgeBurnModified = hasActiveDodgeBurn(activeDodgeBurn);

  const handleDodgeBurnSetMode = (mode: DodgeBurnToolMode) => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.setMode(activeRetouchLayerId, mode, project?.id ?? null);
  };

  const handleDodgeBurnSetRange = (range: TonalRangeTarget) => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.setRange(activeRetouchLayerId, range, project?.id ?? null);
  };

  const handleDodgeBurnUpdateBrushParams = (patch: DodgeBurnBrushParamsPatch) => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.setBrushParams(activeRetouchLayerId, patch, project?.id ?? null);
  };

  const handleDodgeBurnToggleEnabled = () => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.toggleEnabled(activeRetouchLayerId, project?.id ?? null);
  };

  const handleDodgeBurnToggleShowBefore = (showBefore: boolean) => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.setShowBeforeOriginal(activeRetouchLayerId, showBefore, project?.id ?? null);
  };

  const handleDodgeBurnUndoStroke = () => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.undoLastStroke(activeRetouchLayerId, project?.id ?? null);
  };

  const handleDodgeBurnClearStrokes = () => {
    if (!activeRetouchLayerId) return;
    dodgeBurnActions.clearStrokes(activeRetouchLayerId, project?.id ?? null);
  };

  const activeDetailDehaze = useMemo(
    () =>
      resolveLayerPhotoDetailDehaze(detailDehazeState, activeRetouchLayerId, project?.id ?? null),
    [detailDehazeState, activeRetouchLayerId, project?.id],
  );
  const detailDehazeHasParams = hasNonZeroPhotoDetailParams(activeDetailDehaze);
  const detailDehazeModified = hasActivePhotoDetailDehaze(activeDetailDehaze);

  const handleDetailDehazeUpdateParams = (patch: PhotoDetailDehazeParamsPatch) => {
    if (!activeRetouchLayerId) return;
    photoDetailDehazeActions.updateParams(activeRetouchLayerId, patch, project?.id ?? null);
  };

  const handleDetailDehazeApplyPreset = (presetId: PhotoDetailPresetId) => {
    if (!activeRetouchLayerId) return;
    photoDetailDehazeActions.applyPreset(activeRetouchLayerId, presetId, project?.id ?? null);
  };

  const handleDetailDehazeToggleEnabled = () => {
    if (!activeRetouchLayerId) return;
    photoDetailDehazeActions.toggleEnabled(activeRetouchLayerId, project?.id ?? null);
  };

  const handleDetailDehazeToggleShowBefore = (showBefore: boolean) => {
    if (!activeRetouchLayerId) return;
    photoDetailDehazeActions.setShowBeforeOriginal(
      activeRetouchLayerId,
      showBefore,
      project?.id ?? null,
    );
  };

  const handleDetailDehazeReset = () => {
    if (!activeRetouchLayerId) return;
    photoDetailDehazeActions.reset(activeRetouchLayerId, project?.id ?? null);
  };

  const handleToggleMagicWandSeedPick = () => {
    if (!project || layers.length === 0) return;
    photoProActions.toggleMagicWandSeedPickActive();
  };

  const modifiedIndicators: Record<PhotoInspectorExtendedSectionId, boolean> = {
    grade: scopeGradeModified,
    lut: lutModified,
    colorMatch: colorMatchModified,
    layerStyles: layerStylesModified || blendIfModified || gradientPatternModified,
    magicWand: magicWandModified,
    liquify: liquifyModified,
    cropStraighten: cropStraightenModified || Boolean(project?.crop),
    lensPerspective: lensPerspectiveModified,
    transform: Boolean(selectedLayer?.effects?.some((fx) => fx.enabled)),
    filters: smartFiltersModified,
    curve: false,
    wheels: wheelsModified,
    levelsHsl: levelsHslModified,
    scopes: scopeGradeModified,
  };

  const gradeVisible = isSectionVisible("grade");
  const lutVisible = isSectionVisible("lut");
  const colorMatchVisible = isSectionVisible("colorMatch");
  const layerStylesVisible = isSectionVisible("layerStyles");
  const magicWandVisible = isSectionVisible("magicWand");
  const liquifyVisible = isSectionVisible("liquify");
  const cropStraightenVisible = isSectionVisible("cropStraighten");
  const lensPerspectiveVisible = isSectionVisible("lensPerspective");
  const transformVisible = isSectionVisible("transform");
  const filtersVisible = isSectionVisible("filters");
  const curveVisible = isSectionVisible("curve");
  const wheelsVisible = isSectionVisible("wheels");
  const levelsHslVisible = isSectionVisible("levelsHsl");
  const scopesVisible = isSectionVisible("scopes");

  return (
    <section
      data-testid="photo-inspector"
      data-active-category={activeCategory}
      data-active-section={activeSectionId}
      data-all-sections-open={allSectionsOpen || allSectionsMode ? "true" : "false"}
      aria-label="色調＆クロップインスペクタ"
      className="flex min-h-0 flex-1 flex-col overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* 上部 2 段コンパクトナビ：スクロール領域の外側に固定分離し、ピル折り返し時も下の見出しと一切重ならない構造にする */}
      <div
        data-testid="photo-inspector-header"
        className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)]"
      >
        <div
          role="tablist"
          aria-label="インスペクタカテゴリ"
          data-testid="photo-inspector-category-tabs"
          className="flex flex-wrap items-center gap-0.5 border-b border-[var(--border-subtle)] px-1 pt-1"
        >
          {PHOTO_INSPECTOR_CATEGORIES.map((category) => {
            const isSelected = !allSectionsMode && activeCategory === category.id;
            const hasModified =
              category.sections.some((secId) => modifiedIndicators[secId]) ||
              (category.id === "effects" &&
                (perspectiveWarpModified || penCutoutModified || groundReflectionModified));
            return (
              <button
                key={category.id}
                type="button"
                role="tab"
                data-inspector-category={category.id}
                aria-selected={isSelected}
                onClick={() => handleSelectCategory(category.id)}
                className={`flex items-center gap-0.5 whitespace-nowrap rounded-t-[2px] border-b-2 px-1 py-1 text-[10px] font-semibold transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{category.label}</span>
                {hasModified && (
                  <span
                    aria-hidden="true"
                    className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                  />
                )}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="photo-inspector-expand-all-toggle"
            onClick={toggleExpandAll}
            className="ml-auto mb-1 shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {allSectionsOpen || allSectionsMode ? "標準表示" : "全展開"}
          </button>
        </div>

        <div
          data-testid="photo-inspector-section-pills"
          className="flex flex-wrap items-center gap-1 px-2 py-1"
        >
          {INSPECTOR_SECTION_PILLS.map((pill) => {
            const isOpen = allSectionsMode
              ? activeSectionId === pill.id
              : openSectionStates[pill.id];
            const isModified = modifiedIndicators[pill.id];
            const isPillVisible = allSectionsMode || pill.category === activeCategory;
            return (
              <button
                key={pill.id}
                type="button"
                hidden={!isPillVisible}
                data-inspector-pill={pill.id}
                data-inspector-pill-category={pill.category}
                aria-pressed={isOpen}
                onClick={() => handleSelectSectionPill(pill.id)}
                className={
                  isPillVisible
                    ? `flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                        isOpen
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`
                    : "hidden"
                }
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
        </div>
      </div>

      {inspectorError && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="photo-inspector-error-banner"
          className="flex shrink-0 items-start justify-between gap-1.5 border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 flex-1 break-words">{inspectorError}</span>
          <button
            type="button"
            aria-label="エラー通知を閉じる"
            data-testid="photo-inspector-error-dismiss"
            onClick={() => setInspectorError(null)}
            className="shrink-0 rounded-[2px] p-0.5 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div
        ref={inspectorScrollRef}
        data-testid="photo-inspector-scroll-area"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {showCollapsedLayerContentShortcut && (
          <div
            data-testid="photo-inspector-layer-content-shortcut"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
          >
            <span className="truncate text-[var(--text-secondary)]">
              {selectedLayerIsText ? "テキストレイヤーを選択中" : "図形レイヤーを選択中"}
            </span>
            <button
              type="button"
              data-testid="photo-inspector-open-content-editor-btn"
              onClick={() => focusSingleSection("transform")}
              className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
            >
              {selectedLayerIsText ? "テキストを編集" : "図形を編集"}
            </button>
          </div>
        )}
        {showCollapsedTextFontBanner && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
            <FontWarningBanner
              diagnostic={selectedTextFontDiagnostic}
              scope="photo"
              actionLabel="テキスト編集を開く"
              onAction={() => focusSingleSection("transform")}
            />
          </div>
        )}

        {/* スポット修復・コピースタンプ（初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-retouch-heal-section"
          open={retouchHealOpen}
          onToggle={(e) => setRetouchHealOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-retouch-heal-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {retouchHealOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">スポット修復・コピースタンプ</span>
              {(!activeRetouchHeal.enabled || activeRetouchHeal.strokes.length > 0) && (
                <span
                  data-testid="photo-retouch-heal-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activeRetouchHeal.showBeforeOriginal
                    ? "比較中"
                    : !activeRetouchHeal.enabled
                      ? "一時無効"
                      : `${activeRetouchHeal.strokes.length}回`}
                </span>
              )}
            </span>
            {retouchHealModified && (
              <span
                aria-hidden="true"
                data-testid="photo-retouch-heal-modified-dot"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </summary>
          <RetouchHealPanel
            state={activeRetouchHeal}
            layerName={selectedLayer?.name}
            paintActive={retouchHealState.paintActive}
            pickingCloneSource={retouchHealState.pickingCloneSource}
            disabled={!project || !activeRetouchLayerId}
            onSetMode={handleRetouchSetMode}
            onUpdateBrushParams={handleRetouchUpdateBrushParams}
            onTogglePaintActive={() => {
              if (!retouchHealState.paintActive) {
                dodgeBurnActions.setPaintActive(false);
                semanticPaintActions.setBucketPaintActive(false);
                onionSkinActions.setPenDrawActive(false);
              }
              retouchHealActions.togglePaintActive();
            }}
            onStartPickCloneSource={() => {
              if (!retouchHealState.pickingCloneSource) {
                dodgeBurnActions.setPaintActive(false);
                semanticPaintActions.setBucketPaintActive(false);
                onionSkinActions.setPenDrawActive(false);
              }
              retouchHealActions.setPickingCloneSource(!retouchHealState.pickingCloneSource);
            }}
            onToggleEnabled={handleRetouchToggleEnabled}
            onToggleShowBeforeOriginal={handleRetouchToggleShowBefore}
            onUndoLastStroke={handleRetouchUndoStroke}
            onClearStrokes={handleRetouchClearStrokes}
            onQuickDemoHeal={handleRetouchQuickDemoHeal}
          />
        </details>

        {/* 覆い焼き・焼き込み・スポンジ（初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-dodge-burn-section"
          open={dodgeBurnOpen}
          onToggle={(e) => setDodgeBurnOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-dodge-burn-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {dodgeBurnOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">覆い焼き・焼き込み・スポンジ</span>
              {(!activeDodgeBurn.enabled || activeDodgeBurn.strokes.length > 0) && (
                <span
                  data-testid="photo-dodge-burn-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activeDodgeBurn.showBeforeOriginal
                    ? "比較中"
                    : !activeDodgeBurn.enabled
                      ? "一時無効"
                      : `${activeDodgeBurn.strokes.length}回`}
                </span>
              )}
            </span>
            {dodgeBurnModified && (
              <span
                aria-hidden="true"
                data-testid="photo-dodge-burn-modified-dot"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </summary>
          <DodgeBurnPanel
            state={activeDodgeBurn}
            layerName={selectedLayer?.name}
            paintActive={dodgeBurnState.paintActive}
            disabled={!project || !activeRetouchLayerId}
            onSetMode={handleDodgeBurnSetMode}
            onSetRange={handleDodgeBurnSetRange}
            onUpdateBrushParams={handleDodgeBurnUpdateBrushParams}
            onTogglePaintActive={() => {
              if (!dodgeBurnState.paintActive) {
                semanticPaintActions.setBucketPaintActive(false);
                onionSkinActions.setPenDrawActive(false);
              }
              dodgeBurnActions.togglePaintActive();
            }}
            onToggleEnabled={handleDodgeBurnToggleEnabled}
            onToggleShowBeforeOriginal={handleDodgeBurnToggleShowBefore}
            onUndoLastStroke={handleDodgeBurnUndoStroke}
            onClearStrokes={handleDodgeBurnClearStrokes}
          />
        </details>

        {/* 明瞭度・かすみ除去・シャープ・ノイズ低減（初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-detail-dehaze-section"
          open={detailDehazeOpen}
          onToggle={(e) => setDetailDehazeOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-detail-dehaze-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {detailDehazeOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">
                明瞭度・かすみ除去・シャープ・ノイズ低減
              </span>
              {(!activeDetailDehaze.enabled || detailDehazeHasParams) && (
                <span
                  data-testid="photo-detail-dehaze-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activeDetailDehaze.showBeforeOriginal
                    ? "比較中"
                    : !activeDetailDehaze.enabled
                      ? "一時無効"
                      : "適用中"}
                </span>
              )}
            </span>
            {detailDehazeModified && (
              <span
                aria-hidden="true"
                data-testid="photo-detail-dehaze-modified-dot"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </summary>
          <PhotoDetailDehazePanel
            spec={activeDetailDehaze}
            layerName={selectedLayer?.name}
            disabled={!project || !activeRetouchLayerId}
            onUpdateParams={handleDetailDehazeUpdateParams}
            onApplyPreset={handleDetailDehazeApplyPreset}
            onToggleEnabled={handleDetailDehazeToggleEnabled}
            onToggleShowBeforeOriginal={handleDetailDehazeToggleShowBefore}
            onReset={handleDetailDehazeReset}
          />
        </details>

        {/* 部位別色見本・隙間閉じ塗り・塗り残し検査（Issue #495・初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-semantic-paint-section"
          open={semanticPaintOpen}
          onToggle={(e) => setSemanticPaintOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-semantic-paint-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {semanticPaintOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">部位別色見本・隙間閉じ塗り</span>
              {(() => {
                const projSem = resolveProjectSemanticPaint(
                  semanticPaintState,
                  project?.id ?? null,
                );
                const layerSem = activeRetouchLayerId
                  ? projSem.layers[activeRetouchLayerId]
                  : undefined;
                const count = layerSem?.regions.length ?? 0;
                if (count === 0 && !semanticPaintState.bucketPaintActive) return null;
                return (
                  <span
                    data-testid="photo-semantic-paint-badge"
                    className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                  >
                    {semanticPaintState.bucketPaintActive ? "塗り中" : `${count}箇所`}
                  </span>
                );
              })()}
            </span>
          </summary>
          <SemanticPaintPanel
            projectId={project?.id ?? null}
            layerId={activeRetouchLayerId}
            layerName={selectedLayer?.name}
            disabled={!project || !activeRetouchLayerId}
            onCaptureLayerBaseRgba={(): SemanticPaintLayerRgbaSample | null => {
              if (!project || typeof document === "undefined") return null;
              try {
                const stageCanvas = document.querySelector<HTMLCanvasElement>(
                  '[data-testid="photo-canvas-stage"] canvas',
                );
                const aspect = project.canvas.width / Math.max(1, project.canvas.height);
                const width =
                  stageCanvas && stageCanvas.width > 0
                    ? stageCanvas.width
                    : aspect >= 1
                      ? 640
                      : Math.round(640 * aspect);
                const height =
                  stageCanvas && stageCanvas.height > 0
                    ? stageCanvas.height
                    : aspect >= 1
                      ? Math.round(640 / aspect)
                      : 640;
                const offscreen = document.createElement("canvas");
                offscreen.width = width;
                offscreen.height = height;
                const existingTauriPreview =
                  studio.clientMode === "tauri"
                    ? (document.querySelector<HTMLImageElement>(
                        '[data-testid="photo-tauri-preview-img"]',
                      ) ?? null)
                    : null;
                renderPhotoProToCanvas(offscreen, project, studio.loadedImages, {
                  bypassAdjustment: false,
                  toneCurve: proState.toneCurve,
                  semanticPaint: null,
                  onionSkin: null,
                  activeLayerId: activeRetouchLayerId,
                  strokes: proState.strokes,
                  healingPatches: proState.healingPatches,
                  cloneStrokes: proState.cloneStrokes,
                  isTauriMode: studio.clientMode === "tauri",
                  tauriPreviewImage: existingTauriPreview,
                });
                const offCtx = offscreen.getContext("2d", { willReadFrequently: true });
                if (!offCtx) return null;
                const imgData = offCtx.getImageData(0, 0, width, height);
                return { data: imgData.data, width, height };
              } catch {
                return null;
              }
            }}
          />
        </details>

        {/* オニオンスキン・前後の絵めくり・筆圧/線補正作画（Issue #494・初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-onion-skin-section"
          open={onionSkinOpen}
          onToggle={(e) => setOnionSkinOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-onion-skin-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {onionSkinOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">オニオンスキン・連番作画</span>
              {(() => {
                const projOnion: OnionSkinProjectState = resolveProjectOnionSkin(
                  onionSkinState,
                  project?.id ?? null,
                );
                const drawing = resolveCurrentDrawing(projOnion);
                if (!projOnion.config.enabled && !onionSkinState.penDrawActive) return null;
                return (
                  <span
                    data-testid="photo-onion-skin-badge"
                    className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                  >
                    {onionSkinState.penDrawActive
                      ? "作画中"
                      : `${drawing?.label ?? "透過中"} (${projOnion.currentFrameIndex + 1}/${projOnion.frames.length})`}
                  </span>
                );
              })()}
            </span>
          </summary>
          <OnionSkinPanel
            projectId={project?.id ?? null}
            disabled={!project}
            initialTab={initialOnionSkinTab}
          />
        </details>

        {/* 切り絵ボーン・重み付きメッシュ変形評価（Issue #501・初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-bone-deform-section"
          open={boneDeformOpen}
          onToggle={(e) => setBoneDeformOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-bone-deform-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {boneDeformOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">切り絵ボーン・メッシュ変形評価</span>
              {(() => {
                const projBone = resolveProjectBoneDeformEval(boneDeformState, project?.id ?? null);
                if (projBone.actualReuseCount <= 0) return null;
                return (
                  <span
                    data-testid="photo-bone-deform-badge"
                    className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                  >
                    再利用 {projBone.actualReuseCount}回
                  </span>
                );
              })()}
            </span>
          </summary>
          <BoneDeformEvalPanel projectId={project?.id ?? null} disabled={!project} />
        </details>

        {/* SNS マルチサイズ一括展開・書き出し（初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-sns-batch-section"
          open={snsBatchSectionOpen}
          onToggle={(e) => setSnsBatchSectionOpen(e.currentTarget.open)}
          className="border-b border-[var(--border-subtle)]"
        >
          <summary
            data-testid="photo-sns-batch-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {snsBatchSectionOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <LayoutGrid className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate whitespace-nowrap">SNS 一括展開・書き出し</span>
            </span>
            <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)]">
              5比率+
            </span>
          </summary>
          <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2">
            <p className="m-0 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              16:9・4:5・9:16・1:1・OGP
              の仕上がり実ピクセルを一覧で見比べ、収め方と基準位置を調整してまとめて書き出せます。
            </p>
            <button
              type="button"
              disabled={!project}
              data-testid="photo-inspector-open-sns-batch-btn"
              onClick={() => {
                if (!project) return;
                setSnsBatchModalOpen(true);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
              <span>SNS 一括展開・書き出しを開く</span>
            </button>
          </div>
        </details>

        {/* Color Grading Section (Default Open) */}
        <div
          ref={(el) => {
            sectionRefs.current.grade = el;
          }}
          hidden={!gradeVisible}
          data-testid="photo-inspector-grade-section"
          data-inspector-section-visible={gradeVisible ? "true" : "false"}
          className={gradeVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
              disabled={!project}
              onClick={() => applyPreset("reset")}
              title="色調補正をすべてリセット"
              className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
                      disabled={!project}
                      aria-pressed={isActive}
                      title={preset.description}
                      onClick={() => applyPreset(preset.id)}
                      className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

            {/* Black / Neutral-Gray / White Point Tone Balance Eyedroppers */}
            <div
              data-testid="photo-tone-eyedropper-bar"
              className="mb-2 border-b border-[var(--border-subtle)] pb-2"
            >
              <div className="mb-1 flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                <span className="flex items-center gap-1">
                  <Pipette className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
                  <span>黒点・中間灰・白点スポイト</span>
                </span>
                {compareEyedropperState.activeEyedropper ? (
                  <button
                    type="button"
                    data-testid="tone-eyedropper-cancel-btn"
                    onClick={() => photoCompareEyedropperActions.disarmEyedropper()}
                    className="whitespace-nowrap rounded-[2px] px-1 text-[10px] text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    解除 (Esc)
                  </button>
                ) : compareEyedropperState.lastSample ? (
                  <button
                    type="button"
                    disabled={!project}
                    data-testid="tone-eyedropper-undo-btn"
                    onClick={() => {
                      if (!project) return;
                      try {
                        undoLastToneEyedropperSample({
                          setLevels: (next, targetProjectId) =>
                            photoProActions.setLevels(next, targetProjectId),
                          applyMasterAdjustment: (next) =>
                            runMasterAdjustment(next, "スポイト補正の取り消しに失敗しました"),
                        });
                      } catch (err) {
                        const detail =
                          err instanceof Error && err.message.trim()
                            ? `（${err.message.trim()}）`
                            : "";
                        setInspectorError(`スポイト補正の取り消しに失敗しました${detail}`);
                      }
                    }}
                    className="flex items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-transparent px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    title="直前のスポイト補正を元に戻す"
                  >
                    <Undo2 className="h-2.5 w-2.5 shrink-0" />
                    <span>元に戻す</span>
                  </button>
                ) : null}
              </div>
              <fieldset
                aria-label="トーンバランススポイト"
                className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
              >
                {TONE_EYEDROPPER_OPTIONS.map((opt) => {
                  const isArmed = compareEyedropperState.activeEyedropper === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={!project}
                      data-testid={`tone-eyedropper-${opt.id}`}
                      data-eyedropper-mode={opt.id}
                      data-armed={isArmed ? "true" : "false"}
                      aria-pressed={isArmed}
                      title={opt.title}
                      onClick={() => {
                        if (!project) return;
                        photoCompareEyedropperActions.armEyedropper(opt.id);
                      }}
                      className={`flex h-[22px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                        isArmed
                          ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)] ring-1 ring-inset ring-[var(--tone-cyan-border)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-2 w-2 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                        style={{ backgroundColor: opt.swatchHex }}
                      />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </fieldset>
              {compareEyedropperState.activeEyedropper && (
                <p
                  data-testid="inspector-tone-eyedropper-armed-hint"
                  className="mt-1 text-[10px] text-[var(--tone-cyan-fg)]"
                >
                  {getToneEyedropperOption(compareEyedropperState.activeEyedropper).hint}
                </p>
              )}
              {!compareEyedropperState.activeEyedropper && compareEyedropperState.statusToast && (
                <p
                  data-testid="inspector-tone-eyedropper-status"
                  className="mt-1 text-[10px] text-[var(--text-secondary)]"
                >
                  {compareEyedropperState.statusToast}
                </p>
              )}
            </div>

            <InspectorSlider
              label="露出 (EV)"
              value={adj.exposure ?? 0}
              min={-3}
              max={3}
              step={0.05}
              bipolar
              precision={2}
              disabled={!project}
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
              disabled={!project}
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
              disabled={!project}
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
              disabled={!project}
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
              disabled={!project}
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
              disabled={!project}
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
              disabled={!project}
              onChange={(v) => updateField("tint", v)}
            />
            <InspectorSlider
              label="シャープ"
              value={adj.sharpness ?? 0}
              min={0}
              max={1}
              step={0.02}
              precision={2}
              disabled={!project}
              onChange={(v) => updateField("sharpness", v)}
            />
            <InspectorSlider
              label="ビネット"
              value={adj.vignette ?? 0}
              min={0}
              max={1}
              step={0.02}
              precision={2}
              disabled={!project}
              onChange={(v) => updateField("vignette", v)}
            />
          </div>
        </div>

        {/* 3D LUT (.cube) Color Grading Section */}
        <div
          ref={(el) => {
            sectionRefs.current.lut = el;
          }}
          hidden={!lutVisible}
          data-testid="photo-inspector-lut-section"
          data-inspector-section-visible={lutVisible ? "true" : "false"}
          className={lutVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono text-[var(--text-muted)] tabular-nums"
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
                !project ||
                (!activeLut && !activeLutGrading.bypassed && lutIntensityPercent === 100)
              }
              data-testid="photo-lut-reset-btn"
              onClick={handleResetLut}
              title="LUT の適用と強度を初期化"
              aria-label="LUT を初期化"
              className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
          ref={(el) => {
            sectionRefs.current.colorMatch = el;
          }}
          hidden={!colorMatchVisible}
          data-testid="photo-inspector-color-match-section"
          data-inspector-section-visible={colorMatchVisible ? "true" : "false"}
          className={colorMatchVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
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
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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
                className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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

        {/* 透視変形・台形補正（効果・変形カテゴリ内、初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-perspective-warp-section"
          hidden={!perspectiveWarpVisible}
          open={perspectiveWarpOpen}
          onToggle={(e) => setPerspectiveWarpOpen(e.currentTarget.open)}
          className={perspectiveWarpVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-perspective-warp-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {perspectiveWarpOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">透視変形・台形補正</span>
              {(proState.perspectiveWarpEditActive ||
                !activePerspectiveWarp.enabled ||
                activePerspectiveWarp.bypassed ||
                perspectiveWarpHasNonDefault) && (
                <span
                  data-testid="photo-perspective-warp-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activePerspectiveWarp.bypassed
                    ? "比較中"
                    : !activePerspectiveWarp.enabled
                      ? "一時無効"
                      : proState.perspectiveWarpEditActive
                        ? "編集中"
                        : "適用中"}
                </span>
              )}
            </span>
            {perspectiveWarpModified && (
              <span
                aria-hidden="true"
                data-testid="photo-perspective-warp-modified-dot"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </summary>
          <PerspectiveWarpPanel
            config={activePerspectiveWarp}
            layerName={selectedLayer?.name}
            editActive={proState.perspectiveWarpEditActive}
            disabled={!project || !activePerspectiveWarpLayerId}
            onChange={handlePerspectiveWarpChange}
            onToggleEditActive={handleTogglePerspectiveWarpEdit}
            onReset={handleResetPerspectiveWarp}
          />
        </details>

        {/* ペン切り抜き（自由輪郭パス）（効果・変形カテゴリ内、初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-pen-cutout-section"
          hidden={!penCutoutVisible}
          open={penCutoutOpen}
          onToggle={(e) => setPenCutoutOpen(e.currentTarget.open)}
          className={penCutoutVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-pen-cutout-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {penCutoutOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">ペン切り抜き（自由輪郭パス）</span>
              {(proState.penCutoutEditActive ||
                !activePenCutout.enabled ||
                activePenCutout.bypassed ||
                penCutoutHasNonDefault) && (
                <span
                  data-testid="photo-pen-cutout-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activePenCutout.bypassed
                    ? "比較中"
                    : !activePenCutout.enabled
                      ? "一時無効"
                      : penCutoutModified
                        ? `切抜中(${activePenCutout.points.length}点)`
                        : proState.penCutoutEditActive
                          ? "描画中"
                          : `${activePenCutout.points.length}点`}
                </span>
              )}
            </span>
            {penCutoutModified && (
              <span
                aria-hidden="true"
                data-testid="photo-pen-cutout-modified-dot"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </summary>
          <PenCutoutPanel
            config={activePenCutout}
            layerName={selectedLayer?.name}
            editActive={proState.penCutoutEditActive}
            disabled={!project || !activePenCutoutLayerId}
            onChange={handlePenCutoutChange}
            onToggleEditActive={handleTogglePenCutoutEdit}
            onReset={handleResetPenCutout}
          />
        </details>

        {/* 接地影・床面リフレクション（効果・変形カテゴリ内、初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-ground-reflection-section"
          hidden={!groundReflectionVisible}
          open={groundReflectionOpen}
          onToggle={(e) => setGroundReflectionOpen(e.currentTarget.open)}
          className={groundReflectionVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-ground-reflection-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {groundReflectionOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap">接地影・床面リフレクション</span>
              {(activeGroundReflection.bypassed ||
                groundReflectionModified ||
                groundReflectionHasNonDefault) && (
                <span
                  data-testid="photo-ground-reflection-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activeGroundReflection.bypassed
                    ? "比較中"
                    : groundReflectionModified
                      ? activeGroundReflection.shadowEnabled &&
                        activeGroundReflection.reflectionEnabled
                        ? "影＋反射"
                        : activeGroundReflection.shadowEnabled
                          ? "接地影"
                          : "床反射"
                      : "オフ"}
                </span>
              )}
            </span>
            {groundReflectionModified && (
              <span
                aria-hidden="true"
                data-testid="photo-ground-reflection-modified-dot"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </summary>
          <GroundReflectionPanel
            config={activeGroundReflection}
            layerName={selectedLayer?.name}
            disabled={!project || !activeGroundReflectionLayerId}
            onChange={handleGroundReflectionChange}
            onReset={handleResetGroundReflection}
          />
        </details>

        {/* コンテンツに応じた塗りつぶし・不要物除去（効果・変形カテゴリ内、厳格表示ゲート・初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-content-aware-fill-section"
          hidden={!contentAwareFillVisible}
          open={contentAwareFillOpen}
          onToggle={(e) => setContentAwareFillOpen(e.currentTarget.open)}
          className={contentAwareFillVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-content-aware-fill-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {contentAwareFillOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">不要物除去・塗りつぶし</span>
              {contentAwareFillActive && (
                <span
                  data-testid="photo-content-aware-fill-badge"
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {contentAwareFillSnapshot.applied ? "適用済" : "下見中"}
                </span>
              )}
            </span>
          </summary>
          {contentAwareFillVisible && (
            <ContentAwareFillPanel
              projectId={project?.id ?? null}
              layerId={contentAwareFillLayerId}
              layerName={selectedLayer?.name}
              isOpen={contentAwareFillOpen}
              sourceFilePath={selectedLayer?.sourcePath ?? null}
            />
          )}
        </details>

        {/* ノイズ除去・明瞭度・輪郭強調スタジオ（効果・変形カテゴリ内、厳格表示ゲート・初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-photo-restoration-section"
          hidden={!photoRestorationVisible}
          open={photoRestorationOpen}
          onToggle={(e) => setPhotoRestorationOpen(e.currentTarget.open)}
          className={photoRestorationVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-inspector-photo-restoration-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {photoRestorationOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">ノイズ除去・明瞭度・輪郭強調スタジオ</span>
            </span>
          </summary>
          {photoRestorationVisible && (
            <PhotoRestorationStudioPanel
              projectId={project?.id ?? null}
              layerId={selectedLayer?.id ?? null}
              layerName={selectedLayer?.name}
              isOpen={photoRestorationOpen}
              disabled={!project || !photoRestorationOpen}
            />
          )}
        </details>

        {/* Per-Layer Non-Destructive Layer Styles (fx) Section */}
        <div
          ref={(el) => {
            sectionRefs.current.layerStyles = el;
          }}
          hidden={!layerStylesVisible}
          data-testid="photo-inspector-layer-styles-section"
          data-inspector-section-visible={layerStylesVisible ? "true" : "false"}
          className={layerStylesVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {!activeLayerStyle.enabled
                    ? "バイパス"
                    : `${enabledLayerStyleCount}/${LAYER_STYLE_CATALOG.length}`}
                </span>
              )}
              {(layerStylesModified || blendIfModified || gradientPatternModified) && (
                <span
                  aria-hidden="true"
                  data-testid="photo-layer-styles-modified-dot"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>

            <button
              type="button"
              disabled={
                !selectedLayer || (enabledLayerStyleCount === 0 && activeLayerStyle.enabled)
              }
              data-testid="photo-layer-styles-reset-btn"
              onClick={handleResetLayerStyle}
              title="選択レイヤーのスタイルをすべて初期化"
              aria-label="レイヤースタイルを初期化"
              className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
              {/* 輝度ブレンド条件（このレイヤー／下のレイヤー）コンパクト折りたたみセクション */}
              <div
                data-testid="photo-inspector-blend-if-subsection"
                className="border-t border-[var(--border-subtle)]"
              >
                <button
                  type="button"
                  data-testid="photo-blend-if-toggle"
                  aria-expanded={blendIfOpen}
                  onClick={() => setBlendIfOpen((o) => !o)}
                  className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {blendIfOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">輝度ブレンド条件</span>
                    {blendIfModified && (
                      <span
                        data-testid="photo-blend-if-badge"
                        className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
                      >
                        適用中
                      </span>
                    )}
                  </span>
                  {blendIfModified && (
                    <span
                      aria-hidden="true"
                      data-testid="photo-blend-if-modified-dot"
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                    />
                  )}
                </button>
                <div hidden={!blendIfOpen} className={blendIfOpen ? undefined : "hidden"}>
                  <BlendIfPanel
                    config={activeBlendIf}
                    layerName={selectedLayer?.name}
                    disabled={!project || !selectedLayer}
                    onChange={handleBlendIfChange}
                    onReset={handleResetBlendIf}
                  />
                </div>
              </div>
              {/* グラデーション・模様塗りつぶし（初期折りたたみ <details>） */}
              <details
                data-testid="photo-inspector-gradient-pattern-section"
                open={gradientPatternOpen}
                onToggle={(e) => setGradientPatternOpen(e.currentTarget.open)}
                className="border-t border-[var(--border-subtle)]"
              >
                <summary
                  data-testid="photo-gradient-pattern-summary"
                  className="flex h-[26px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {gradientPatternOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate whitespace-nowrap">
                      グラデーション・模様塗りつぶし
                    </span>
                    {gradientPatternModified && (
                      <span
                        data-testid="photo-gradient-pattern-badge"
                        className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
                      >
                        適用中
                      </span>
                    )}
                  </span>
                  {gradientPatternModified && (
                    <span
                      aria-hidden="true"
                      data-testid="photo-gradient-pattern-modified-dot"
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                    />
                  )}
                </summary>
                <GradientPatternPanel
                  config={activeGradientPattern}
                  layerName={selectedLayer?.name}
                  disabled={!project || !selectedLayer}
                  onChange={handleGradientPatternChange}
                  onReset={handleResetGradientPattern}
                />
              </details>
              {/* ワープ文字・多重縁取り装飾（初期折りたたみ <details>） */}
              <details
                data-testid="photo-inspector-text-warp-telop-section"
                open={textWarpTelopOpen}
                onToggle={(e) => setTextWarpTelopOpen(e.currentTarget.open)}
                className="border-t border-[var(--border-subtle)]"
              >
                <summary
                  data-testid="photo-text-warp-telop-summary"
                  className="flex h-[26px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {textWarpTelopOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate whitespace-nowrap">ワープ文字・多重縁取り装飾</span>
                    {textWarpTelopModified && (
                      <span
                        data-testid="photo-text-warp-telop-badge"
                        className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
                      >
                        適用中
                      </span>
                    )}
                  </span>
                  {textWarpTelopModified && (
                    <span
                      aria-hidden="true"
                      data-testid="photo-text-warp-telop-modified-dot"
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                    />
                  )}
                </summary>
                <TextWarpTelopPanel
                  config={activeTextWarpTelop}
                  layerName={selectedLayer?.name}
                  isTextLayer={selectedLayerIsText}
                  disabled={!project || !selectedLayer}
                  onChange={handleTextWarpTelopChange}
                  onReset={handleResetTextWarpTelop}
                />
              </details>
            </div>
          )}
        </div>

        {/* 保存済み選択範囲・アルファチャンネル（効果・変形カテゴリ内、初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-saved-selections-section"
          hidden={!savedSelectionsVisible}
          open={savedSelectionsOpen}
          onToggle={(e) => setSavedSelectionsOpen(e.currentTarget.open)}
          className={savedSelectionsVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-saved-selections-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {savedSelectionsOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">保存済み選択範囲（チャンネル）</span>
              {savedSelectionsCount > 0 && (
                <span
                  data-testid="photo-saved-selections-count-badge"
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {savedSelectionsCount}
                </span>
              )}
            </span>
          </summary>
          <SavedSelectionsPanel
            projectId={project?.id ?? null}
            canvasWidth={project?.canvas.width ?? 1920}
            canvasHeight={project?.canvas.height ?? 1080}
            selectedLayerId={selectedLayer?.id ?? null}
            selectedLayerName={selectedLayer?.name ?? null}
            disabled={!project || !savedSelectionsVisible || !savedSelectionsOpen}
          />
        </details>

        {/* Non-Destructive Magic Wand / Color-Range Selection & Refine Edge Section */}
        <div
          ref={(el) => {
            sectionRefs.current.magicWand = el;
          }}
          hidden={!magicWandVisible}
          data-testid="photo-inspector-magic-wand-section"
          data-inspector-section-visible={magicWandVisible ? "true" : "false"}
          className={magicWandVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
            <button
              type="button"
              data-testid="photo-magic-wand-toggle"
              aria-expanded={magicWandOpen}
              onClick={() => {
                setMagicWandOpen((o) => {
                  const next = !o;
                  if (next) setMagicWandMounted(true);
                  return next;
                });
              }}
              className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {magicWandOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">自動選択・境界調整</span>
              {(magicWandModified || magicWandHasNonDefault) && (
                <span
                  data-testid="photo-magic-wand-badge"
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {activeMagicWand.enabled ? "透過中" : "バイパス"}
                </span>
              )}
              {magicWandModified && (
                <span
                  aria-hidden="true"
                  data-testid="photo-magic-wand-modified-dot"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>
          </div>
          {(magicWandMounted || magicWandOpen) && (
            <div hidden={!magicWandOpen} className={magicWandOpen ? undefined : "hidden"}>
              <MagicWandRefinePanel
                config={activeMagicWand}
                sampleRgba={activeMagicWandSample?.rgba}
                sampleWidth={activeMagicWandSample?.width}
                sampleHeight={activeMagicWandSample?.height}
                hasLayers={hasLayers}
                disabled={!project}
                canvasSeedPickActive={hasLayers && proState.magicWandSeedPickActive}
                onToggleCanvasSeedPick={handleToggleMagicWandSeedPick}
                onChange={handleMagicWandChange}
                onReset={handleResetMagicWand}
              />
            </div>
          )}
        </div>

        {/* Non-Destructive Liquify / Mesh Warp Studio Section */}
        <div
          ref={(el) => {
            sectionRefs.current.liquify = el;
          }}
          hidden={!liquifyVisible}
          data-testid="photo-inspector-liquify-section"
          data-inspector-section-visible={liquifyVisible ? "true" : "false"}
          className={liquifyVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
            <button
              type="button"
              data-testid="photo-liquify-toggle"
              aria-expanded={liquifyOpen}
              onClick={() => {
                setLiquifyOpen((o) => {
                  const next = !o;
                  if (next) setLiquifyMounted(true);
                  return next;
                });
              }}
              className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {liquifyOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">ゆがみ補正</span>
              {(!activeLiquify.enabled || liquifyModified) && (
                <span
                  data-testid="photo-liquify-badge"
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {!activeLiquify.enabled ? "一時無効" : `${activeLiquify.strokes.length}回`}
                </span>
              )}
              {liquifyModified && (
                <span
                  aria-hidden="true"
                  data-testid="photo-liquify-modified-dot"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>
          </div>
          {(liquifyMounted || liquifyOpen) && (
            <div hidden={!liquifyOpen} className={liquifyOpen ? undefined : "hidden"}>
              <LiquifyPanel
                config={activeLiquify}
                layerName={selectedLayer?.name}
                sampleRgba={activeMagicWandSample?.rgba}
                sampleWidth={activeMagicWandSample?.width}
                sampleHeight={activeMagicWandSample?.height}
                disabled={!project || !selectedLayer}
                onChange={handleLiquifyChange}
                onReset={handleResetLiquify}
              />
            </div>
          )}
        </div>

        {/* 透視・対称定規＆構図／漫画原稿枠ガイド（切り抜き・計器カテゴリ内、初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-perspective-ruler-section"
          hidden={!perspectiveRulerVisible}
          open={perspectiveRulerOpen}
          onToggle={(e) => setPerspectiveRulerOpen(e.currentTarget.open)}
          className={perspectiveRulerVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-perspective-ruler-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {perspectiveRulerOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">透視・対称定規＆構図ガイド</span>
              {perspectiveRulerActive && (
                <span
                  aria-hidden="true"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </span>
          </summary>
          {perspectiveRulerVisible && (
            <PerspectiveRulerPanel
              projectId={project?.id ?? null}
              canvasWidth={project?.canvas.width ?? 1920}
              canvasHeight={project?.canvas.height ?? 1080}
              disabled={!project || !perspectiveRulerOpen}
            />
          )}
        </details>

        {/* 網点スクリーントーン＆集中線／流線スタジオ（切り抜き・計器カテゴリ内、初期折りたたみ <details>） */}
        <details
          data-testid="photo-inspector-screentone-section"
          hidden={!screentoneVisible}
          open={screentoneOpen}
          onToggle={(e) => setScreentoneOpen(e.currentTarget.open)}
          className={screentoneVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <summary
            data-testid="photo-screentone-summary"
            className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] select-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
          >
            <span className="flex min-w-0 items-center gap-1">
              {screentoneOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">網点トーン・集中線スタジオ</span>
              {screentoneActive && (
                <span
                  aria-hidden="true"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </span>
          </summary>
          {screentoneVisible && (
            <ScreentonePanel
              projectId={project?.id ?? null}
              canvasWidth={project?.canvas.width ?? 1920}
              canvasHeight={project?.canvas.height ?? 1080}
              disabled={!project || !screentoneOpen}
            />
          )}
        </details>

        {/* Unified Non-Destructive Crop / Straighten / 90° Rotate / Flip Studio Section */}
        <div
          ref={(el) => {
            sectionRefs.current.cropStraighten = el;
          }}
          hidden={!cropStraightenVisible}
          data-testid="photo-inspector-crop-straighten-section"
          data-inspector-section-visible={cropStraightenVisible ? "true" : "false"}
          className={cropStraightenVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {!activeCropStraighten.enabled
                    ? "バイパス"
                    : `${cropStraightenEffectiveDims.width}×${cropStraightenEffectiveDims.height}`}
                </span>
              )}
              {(cropStraightenModified || Boolean(project?.crop)) && (
                <span
                  aria-hidden="true"
                  data-testid="photo-crop-straighten-modified-dot"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!project}
                data-testid="photo-crop-frame-edit-btn"
                onClick={() => {
                  if (!project) return;
                  studio.setActiveTool("crop");
                }}
                title="キャンバス上の切り抜き枠ハンドルで直接編集 (C)"
                className={`flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  studio.activeTool === "crop"
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Crop className="h-2.5 w-2.5" />
                <span>枠編集</span>
              </button>
              <button
                type="button"
                disabled={
                  !project ||
                  (!cropStraightenHasNonDefault && activeCropStraighten.enabled && !project.crop)
                }
                data-testid="photo-crop-straighten-reset-btn"
                onClick={handleResetCropStraighten}
                title="切り抜き・傾き補正・回転・反転をすべて初期化"
                aria-label="切り抜き・傾き補正を初期化"
                className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>初期化</span>
              </button>
            </div>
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

        {/* Lens Distortion, Chromatic Aberration, Keystone & 4-Corner Perspective Section */}
        <div
          ref={(el) => {
            sectionRefs.current.lensPerspective = el;
          }}
          hidden={!lensPerspectiveVisible}
          data-testid="photo-inspector-lens-perspective-section"
          data-inspector-section-visible={lensPerspectiveVisible ? "true" : "false"}
          className={lensPerspectiveVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
        >
          <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
            <button
              type="button"
              data-testid="photo-lens-perspective-toggle"
              aria-expanded={lensPerspectiveOpen}
              onClick={() => {
                setLensPerspectiveOpen((o) => {
                  const next = !o;
                  if (next) setLensPerspectiveMounted(true);
                  return next;
                });
              }}
              className="flex min-w-0 items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {lensPerspectiveOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">レンズ・遠近補正</span>
              {(!activeLensPerspective.enabled || lensPerspectiveModified) && (
                <span
                  data-testid="photo-lens-perspective-badge"
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  {!activeLensPerspective.enabled
                    ? "バイパス"
                    : activeLensPerspective.cornerPinEnabled
                      ? "4隅ピン"
                      : "補正中"}
                </span>
              )}
              {lensPerspectiveModified && (
                <span
                  aria-hidden="true"
                  data-testid="photo-lens-perspective-modified-dot"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>
          </div>
          {(lensPerspectiveMounted || lensPerspectiveOpen) && (
            <div
              hidden={!lensPerspectiveOpen}
              className={lensPerspectiveOpen ? undefined : "hidden"}
            >
              <LensPerspectivePanel
                canvasWidth={canvasW}
                canvasHeight={canvasH}
                config={activeLensPerspective}
                disabled={!project}
                onChange={handleLensPerspectiveChange}
                onReset={handleResetLensPerspective}
              />
            </div>
          )}
        </div>

        {/* Per-Layer Free Transform & Effects Section */}
        <div
          ref={(el) => {
            sectionRefs.current.transform = el;
          }}
          hidden={!transformVisible}
          data-testid="photo-inspector-transform-section"
          data-inspector-section-visible={transformVisible ? "true" : "false"}
          className={transformVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
              onUpdateTextLayer={onUpdateTextLayer}
              onUpdateShapeLayer={onUpdateShapeLayer}
              fontDiagnosticOverride={fontDiagnosticOverride}
            />
          </div>
        </div>

        {/* Non-Destructive Smart Filter Stack Section */}
        <div
          ref={(el) => {
            sectionRefs.current.filters = el;
          }}
          hidden={!filtersVisible}
          data-testid="photo-inspector-filters-section"
          data-inspector-section-visible={filtersVisible ? "true" : "false"}
          className={filtersVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono text-[var(--text-muted)] tabular-nums"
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
              className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
          ref={(el) => {
            sectionRefs.current.curve = el;
          }}
          hidden={!curveVisible}
          data-testid="photo-inspector-curve-section"
          data-inspector-section-visible={curveVisible ? "true" : "false"}
          className={curveVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
          ref={(el) => {
            sectionRefs.current.wheels = el;
          }}
          hidden={!wheelsVisible}
          data-testid="photo-inspector-wheels-section"
          data-inspector-section-visible={wheelsVisible ? "true" : "false"}
          className={wheelsVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
          ref={(el) => {
            sectionRefs.current.levelsHsl = el;
          }}
          hidden={!levelsHslVisible}
          data-testid="photo-inspector-levels-hsl-section"
          data-inspector-section-visible={levelsHslVisible ? "true" : "false"}
          className={levelsHslVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
              className="flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>初期化</span>
            </button>
          </div>
          {(levelsHslMounted || levelsHslOpen) && (
            <div hidden={!levelsHslOpen} className={levelsHslOpen ? undefined : "hidden"}>
              <PhotoLevelsHslPanel
                key={project?.id ?? "__no_project__"}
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
          ref={(el) => {
            sectionRefs.current.scopes = el;
          }}
          hidden={!scopesVisible}
          data-testid="photo-inspector-scopes-section"
          data-inspector-section-visible={scopesVisible ? "true" : "false"}
          className={scopesVisible ? "border-b border-[var(--border-subtle)]" : "hidden"}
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
            <span className="shrink-0 font-timecode text-[10px] text-[var(--text-muted)]">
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
      </div>
      <SnsBatchExportModal
        open={snsBatchModalOpen}
        studio={studio}
        onClose={() => setSnsBatchModalOpen(false)}
      />
    </section>
  );
}
