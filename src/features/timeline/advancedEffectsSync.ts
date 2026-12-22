import type {
  ClipAdvancedColorSpecDto_Deserialize,
  ClipAdvancedColorSpecDto_Serialize,
  ClipKeyerSpecDto,
  ClipLutSpecDto_Deserialize,
  ClipLutSpecDto_Serialize,
  ColorCurvesSpecDto_Deserialize,
  ColorCurvesSpecDto_Serialize,
  ColorNodeGraphSpecDto_Deserialize,
  ColorNodeGraphSpecDto_Serialize,
  CustomLutEntryDto,
  FilmLookSpecDto_Deserialize,
  FilmLookSpecDto_Serialize,
  HslQualifierSpecDto,
  KaraokeSubtitleSpecDto_Deserialize,
  KaraokeSubtitleSpecDto_Serialize,
  PowerWindowSpecDto,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  clipLutActions,
  getClipLutStoreState,
  normalizeLutGradingState,
  resolveClipLutGrading,
} from "../color/clipLutStore";
import type { LutGradingState } from "../color/LutBrowserPanel";
import { type ParsedLut, parseCubeLut, serializeCubeLut } from "../color/lutCubeEngine";
import { clipKeyerActions } from "../keying/clipKeyerStore";
import {
  type KeyerConfig,
  normalizeKeyerConfig,
  parseHexColorBytes,
  rgbBytesToHex,
} from "../keying/keyerMath";
import { clipMotionTrackingActions } from "../tracking/clipMotionTrackingStore";
import {
  type ColorCurvesPresetId,
  type ColorCurvesSpec,
  hasActiveColorCurvesEffect,
  normalizeColorCurvesSpec,
} from "./colorCurvesEngine";
import {
  colorCurvesActions,
  getColorCurvesStoreSnapshot,
  resolveClipColorCurves,
} from "./colorCurvesStore";
import {
  type ColorNodeGraphSpec,
  type ColorNodeTemplateId,
  isColorNodeGraphDefault,
  normalizeColorNodeGraph,
} from "./colorNodeGraphEngine";
import {
  colorNodeGraphActions,
  getColorNodeGraphStoreSnapshot,
  resolveClipColorNodeGraph,
} from "./colorNodeGraphStore";
import {
  type FilmLookPresetId,
  type FilmLookSpec,
  hasActiveFilmLookEffect,
  normalizeFilmLookSpec,
} from "./filmLookEngine";
import { filmLookActions, getFilmLookStoreSnapshot, resolveClipFilmLook } from "./filmLookStore";
import { type HslQualifierConfig, normalizeHslQualifierConfig } from "./hslQualifierEngine";
import {
  isKaraokeSubtitleConfigActive,
  type KaraokePresetId,
  type KaraokeSubtitleConfig,
  normalizeKaraokeSubtitleConfig,
} from "./karaokeSubtitleEngine";
import { karaokeSubtitleActions } from "./karaokeSubtitleStore";
import { normalizePowerWindowConfig, type PowerWindowConfig } from "./powerWindowEngine";
import {
  getProEditsState,
  proEditsStoreActions,
  resolveClipHslQualifier,
  resolveClipPowerWindow,
} from "./proEditsStore";

export function filmLookSpecToDto(spec: FilmLookSpec): FilmLookSpecDto_Deserialize {
  return {
    enabled: spec.enabled,
    presetId: spec.presetId ?? null,
    halationStrength: spec.halationStrength,
    halationThreshold: spec.halationThreshold,
    halationSpread: spec.halationSpread,
    halationHueShift: spec.halationHueShift,
    bloomStrength: spec.bloomStrength,
    bloomRadius: spec.bloomRadius,
    grainAmount: spec.grainAmount,
    grainSize: spec.grainSize,
    warmth: spec.warmth,
    shadowFade: spec.shadowFade,
    vignette: spec.vignette,
    splitTone: spec.splitTone,
    monochrome: spec.monochrome,
  };
}

export function filmLookSpecFromDto(
  dto: FilmLookSpecDto_Serialize | FilmLookSpecDto_Deserialize,
): FilmLookSpec {
  return normalizeFilmLookSpec({
    enabled: dto.enabled,
    presetId: (dto.presetId ?? null) as FilmLookPresetId | null,
    halationStrength: dto.halationStrength ?? 0,
    halationThreshold: dto.halationThreshold ?? 0.78,
    halationSpread: dto.halationSpread ?? 0.45,
    halationHueShift: dto.halationHueShift ?? 0,
    bloomStrength: dto.bloomStrength ?? 0,
    bloomRadius: dto.bloomRadius ?? 0.4,
    grainAmount: dto.grainAmount ?? 0,
    grainSize: dto.grainSize,
    warmth: dto.warmth ?? 0,
    shadowFade: dto.shadowFade ?? 0,
    vignette: dto.vignette ?? 0,
    splitTone: dto.splitTone ?? 0,
    monochrome: Boolean(dto.monochrome),
  });
}

export function colorNodeGraphSpecToDto(
  graph: ColorNodeGraphSpec,
): ColorNodeGraphSpecDto_Deserialize {
  return {
    version: graph.version,
    topology: graph.topology,
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
      bypassed: node.bypassed,
      removable: node.removable,
      gradeDelta: node.gradeDelta
        ? {
            exposure: node.gradeDelta.exposure,
            contrast: node.gradeDelta.contrast,
            saturation: node.gradeDelta.saturation,
            temperature: node.gradeDelta.temperature,
            tint: node.gradeDelta.tint,
          }
        : null,
      roleHint: node.roleHint ?? null,
    })),
    selectedNodeId: graph.selectedNodeId ?? null,
    activeTemplateId: graph.activeTemplateId ?? null,
  };
}

export function colorNodeGraphSpecFromDto(
  dto: ColorNodeGraphSpecDto_Serialize | ColorNodeGraphSpecDto_Deserialize,
): ColorNodeGraphSpec {
  return normalizeColorNodeGraph({
    version: 1,
    topology: dto.topology,
    nodes: dto.nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
      bypassed: node.bypassed,
      removable: node.removable,
      gradeDelta: node.gradeDelta
        ? {
            exposure: node.gradeDelta.exposure ?? 0,
            contrast: node.gradeDelta.contrast ?? 0,
            saturation: node.gradeDelta.saturation ?? 0,
            temperature: node.gradeDelta.temperature ?? 0,
            tint: node.gradeDelta.tint ?? 0,
          }
        : undefined,
      roleHint: node.roleHint ?? undefined,
    })),
    selectedNodeId: dto.selectedNodeId ?? null,
    activeTemplateId: (dto.activeTemplateId ?? null) as ColorNodeTemplateId | null,
  });
}

export function hslQualifierSpecToDto(config: HslQualifierConfig): HslQualifierSpecDto {
  return {
    enabled: config.enabled,
    hueCenterDeg: config.hueCenterDeg,
    hueWidthDeg: config.hueWidthDeg,
    hueSoftnessDeg: config.hueSoftnessDeg,
    satMin: config.satMin,
    satMax: config.satMax,
    satSoftness: config.satSoftness,
    lumMin: config.lumMin,
    lumMax: config.lumMax,
    lumSoftness: config.lumSoftness,
    invert: config.invert,
    showMatteOverlay: config.showMatteOverlay,
    grade: {
      hueShiftDeg: config.grade.hueShiftDeg,
      saturation: config.grade.saturation,
      exposure: config.grade.exposure,
      temperature: config.grade.temperature,
    },
  };
}

export function hslQualifierSpecFromDto(dto: HslQualifierSpecDto): HslQualifierConfig {
  return normalizeHslQualifierConfig({
    enabled: dto.enabled,
    hueCenterDeg: dto.hueCenterDeg ?? 25,
    hueWidthDeg: dto.hueWidthDeg ?? 32,
    hueSoftnessDeg: dto.hueSoftnessDeg ?? 18,
    satMin: dto.satMin ?? 0.15,
    satMax: dto.satMax ?? 1,
    satSoftness: dto.satSoftness ?? 0.1,
    lumMin: dto.lumMin ?? 0.1,
    lumMax: dto.lumMax ?? 0.95,
    lumSoftness: dto.lumSoftness ?? 0.1,
    invert: dto.invert,
    showMatteOverlay: dto.showMatteOverlay,
    grade: {
      hueShiftDeg: dto.grade.hueShiftDeg ?? 0,
      saturation: dto.grade.saturation ?? 0,
      exposure: dto.grade.exposure ?? 0,
      temperature: dto.grade.temperature ?? 0,
    },
  });
}

export function colorCurvesSpecToDto(spec: ColorCurvesSpec): ColorCurvesSpecDto_Deserialize {
  return {
    enabled: spec.enabled,
    presetId: spec.presetId ?? null,
    hue_vs_hue: spec.hue_vs_hue.map((pt) => ({ x: pt.x, y: pt.y })),
    hue_vs_sat: spec.hue_vs_sat.map((pt) => ({ x: pt.x, y: pt.y })),
    hue_vs_lum: spec.hue_vs_lum.map((pt) => ({ x: pt.x, y: pt.y })),
    lum_vs_sat: spec.lum_vs_sat.map((pt) => ({ x: pt.x, y: pt.y })),
  };
}

export function colorCurvesSpecFromDto(
  dto: ColorCurvesSpecDto_Serialize | ColorCurvesSpecDto_Deserialize,
): ColorCurvesSpec {
  return normalizeColorCurvesSpec({
    enabled: dto.enabled,
    presetId: (dto.presetId ?? null) as ColorCurvesPresetId | null,
    hue_vs_hue: dto.hue_vs_hue.map((pt) => ({ x: pt.x ?? 0, y: pt.y ?? 0 })),
    hue_vs_sat: dto.hue_vs_sat.map((pt) => ({ x: pt.x ?? 0, y: pt.y ?? 0 })),
    hue_vs_lum: dto.hue_vs_lum.map((pt) => ({ x: pt.x ?? 0, y: pt.y ?? 0 })),
    lum_vs_sat: dto.lum_vs_sat.map((pt) => ({ x: pt.x ?? 0, y: pt.y ?? 0 })),
  });
}

export function powerWindowSpecToDto(config: PowerWindowConfig): PowerWindowSpecDto {
  return {
    enabled: config.enabled,
    shape: config.shape,
    centerX: config.centerX,
    centerY: config.centerY,
    radiusX: config.radiusX,
    radiusY: config.radiusY,
    rotationDeg: config.rotationDeg,
    feather: config.feather,
    invert: config.invert,
    showMaskOverlay: config.showMaskOverlay,
    grade: {
      exposure: config.grade.exposure,
      contrast: config.grade.contrast,
      saturation: config.grade.saturation,
      temperature: config.grade.temperature,
    },
  };
}

export function powerWindowSpecFromDto(dto: PowerWindowSpecDto): PowerWindowConfig {
  return normalizePowerWindowConfig({
    enabled: dto.enabled,
    shape: dto.shape,
    centerX: dto.centerX ?? 0.5,
    centerY: dto.centerY ?? 0.5,
    radiusX: dto.radiusX ?? 0.3,
    radiusY: dto.radiusY ?? 0.3,
    rotationDeg: dto.rotationDeg ?? 0,
    feather: dto.feather ?? 0.25,
    invert: dto.invert,
    showMaskOverlay: dto.showMaskOverlay,
    grade: {
      exposure: dto.grade.exposure ?? 0,
      contrast: dto.grade.contrast ?? 0,
      saturation: dto.grade.saturation ?? 0,
      temperature: dto.grade.temperature ?? 0,
    },
  });
}

export function clipLutSpecToDto(grading: LutGradingState): ClipLutSpecDto_Deserialize {
  return {
    selectedLutId: grading.selectedLutId ?? null,
    intensity: grading.intensity,
    bypassed: grading.bypassed,
  };
}

export function clipLutSpecFromDto(
  dto: ClipLutSpecDto_Serialize | ClipLutSpecDto_Deserialize,
): LutGradingState {
  return normalizeLutGradingState({
    selectedLutId: dto.selectedLutId ?? null,
    intensity: dto.intensity ?? 1,
    bypassed: dto.bypassed,
  });
}

export function clipKeyerSpecToDto(config: KeyerConfig, bypassed = false): ClipKeyerSpecDto {
  const normalized = normalizeKeyerConfig(config);
  return {
    enabled: normalized.enabled,
    mode: normalized.mode,
    keyColor: parseHexColorBytes(normalized.keyColorHex),
    similarity: normalized.similarity,
    smoothness: normalized.smoothness,
    spillSuppression: normalized.spillSuppression,
    lumaMode: normalized.lumaMode,
    lumaMin: normalized.lumaLowThreshold,
    lumaMax: normalized.lumaHighThreshold,
    lumaSoftness: normalized.lumaSoftness,
    invert: normalized.invertMatte,
    edgeChoke: normalized.matteChoke,
    edgeFeather: normalized.edgeFeather ?? 0,
    bypassed,
  };
}

export function clipKeyerSpecFromDto(dto: ClipKeyerSpecDto): KeyerConfig {
  const [r, g, b] = dto.keyColor;
  return normalizeKeyerConfig({
    enabled: dto.enabled && !dto.bypassed,
    mode: dto.mode,
    keyColorHex: rgbBytesToHex([r, g, b]),
    similarity: dto.similarity ?? 0.28,
    smoothness: dto.smoothness ?? 0.07,
    spillSuppression: dto.spillSuppression ?? 0.65,
    lumaMode: dto.lumaMode,
    lumaLowThreshold: dto.lumaMin ?? 0.12,
    lumaHighThreshold: dto.lumaMax ?? 0.88,
    lumaSoftness: dto.lumaSoftness ?? 0.08,
    invertMatte: dto.invert,
    matteChoke: dto.edgeChoke ?? 0,
    edgeFeather: dto.edgeFeather ?? 0,
  });
}

export function karaokeSubtitleSpecToDto(
  config: KaraokeSubtitleConfig,
): KaraokeSubtitleSpecDto_Deserialize {
  return {
    presetId: config.presetId ?? null,
    karaokeMode: config.karaokeMode,
    activeHighlightColor: config.activeHighlightColor,
    activePillColor: config.activePillColor,
    activePillOpacity: config.activePillOpacity,
    activeScale: config.activeScale,
    activeGlowColor: config.activeGlowColor ?? null,
    passedColor: config.passedColor,
    unreachedOpacity: config.unreachedOpacity,
    fontWeight: Math.round(config.fontWeight),
    letterSpacingEm: config.letterSpacingEm,
    boxBorderColor: config.boxBorderColor ?? null,
    boxBorderRadiusPx: Math.round(config.boxBorderRadiusPx),
    customTokenWeights: config.customTokenWeights ? [...config.customTokenWeights] : null,
  };
}

export function karaokeSubtitleSpecFromDto(
  dto: KaraokeSubtitleSpecDto_Serialize | KaraokeSubtitleSpecDto_Deserialize,
): KaraokeSubtitleConfig {
  const weights = dto.customTokenWeights?.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  return normalizeKaraokeSubtitleConfig({
    presetId: (dto.presetId ?? null) as KaraokePresetId | null,
    karaokeMode: dto.karaokeMode,
    activeHighlightColor: dto.activeHighlightColor,
    activePillColor: dto.activePillColor,
    activePillOpacity: dto.activePillOpacity ?? 0.25,
    activeScale: dto.activeScale ?? 1.08,
    activeGlowColor: dto.activeGlowColor ?? null,
    passedColor: dto.passedColor,
    unreachedOpacity: dto.unreachedOpacity ?? 0.6,
    fontWeight: dto.fontWeight,
    letterSpacingEm: dto.letterSpacingEm ?? 0.02,
    boxBorderColor: dto.boxBorderColor ?? null,
    boxBorderRadiusPx: dto.boxBorderRadiusPx,
    customTokenWeights: weights && weights.length > 0 ? weights : undefined,
  });
}

export function buildCustomLutEntryDto(lut: ParsedLut): CustomLutEntryDto {
  return {
    id: lut.id,
    title: lut.title,
    cubeText: serializeCubeLut(lut),
  };
}

/**
 * Collects the active advanced color specifications for `clipId` from all 6
 * frontend color stores into a single `.sht`-persistable DTO.
 * Returns `null` when every stage is inactive/default so `.sht` stays minimal.
 */
export function buildClipAdvancedColorDtoFromStores(
  projectId: string | null | undefined,
  clipId: string,
): ClipAdvancedColorSpecDto_Deserialize | null {
  const filmLook = resolveClipFilmLook(getFilmLookStoreSnapshot(), projectId, clipId);
  const nodeGraph = resolveClipColorNodeGraph(getColorNodeGraphStoreSnapshot(), projectId, clipId);
  const proState = getProEditsState();
  const hslQualifier = resolveClipHslQualifier(proState, clipId);
  const powerWindow = resolveClipPowerWindow(proState, clipId);
  const colorCurves = resolveClipColorCurves(getColorCurvesStoreSnapshot(), projectId, clipId);
  const lut = resolveClipLutGrading(getClipLutStoreState(), clipId);

  const hasFilmLook = hasActiveFilmLookEffect(filmLook);
  const hasNodeGraph = !isColorNodeGraphDefault(nodeGraph);
  const hasHsl = hslQualifier.enabled;
  const hasCurves = hasActiveColorCurvesEffect(colorCurves);
  const hasPowerWindow = powerWindow.enabled;
  const hasLut = Boolean(lut.selectedLutId) && !lut.bypassed && lut.intensity > 0;

  if (!hasFilmLook && !hasNodeGraph && !hasHsl && !hasCurves && !hasPowerWindow && !hasLut) {
    return null;
  }

  return {
    filmLook: hasFilmLook ? filmLookSpecToDto(filmLook) : null,
    nodeGraph: hasNodeGraph ? colorNodeGraphSpecToDto(nodeGraph) : null,
    hslQualifier: hasHsl ? hslQualifierSpecToDto(hslQualifier) : null,
    colorCurves: hasCurves ? colorCurvesSpecToDto(colorCurves) : null,
    powerWindow: hasPowerWindow ? powerWindowSpecToDto(powerWindow) : null,
    lut: hasLut ? clipLutSpecToDto(lut) : null,
  };
}

/**
 * Hydrates all 7 frontend effect stores from a `.sht`-backed `TimelineSnapshotDto_Serialize`.
 * Called when opening, creating, or live-syncing a project so `.sht` is the
 * single source of truth across restarts and MCP/CLI edits.
 */
export function hydrateAdvancedEffectsFromTimeline(timeline: TimelineSnapshotDto_Serialize): void {
  const projectId = timeline.projectId;

  // 1. Custom `.cube` LUT library entries persisted in `.sht`
  if (timeline.customLuts && timeline.customLuts.length > 0) {
    for (const entry of timeline.customLuts) {
      const parsed = parseCubeLut(entry.cubeText, {
        id: entry.id,
        fallbackTitle: entry.title,
        source: "custom",
        category: "custom",
      });
      if (parsed.ok) {
        clipLutActions.addCustomLut(parsed.lut);
      }
    }
  }

  // 2. Per-clip advanced color (Film Look, Node Graph, HSL, Color Curves, Power Window, LUT)
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      const adv: ClipAdvancedColorSpecDto_Serialize | undefined = clip.advancedColor;
      if (adv?.filmLook) {
        filmLookActions.setClipFilmLook(projectId, clip.id, filmLookSpecFromDto(adv.filmLook));
      } else {
        filmLookActions.resetClipFilmLook(projectId, clip.id);
      }

      if (adv?.nodeGraph) {
        colorNodeGraphActions.setClipGraph(
          projectId,
          clip.id,
          colorNodeGraphSpecFromDto(adv.nodeGraph),
        );
      } else {
        colorNodeGraphActions.resetClipGraph(projectId, clip.id);
      }

      if (adv?.hslQualifier) {
        proEditsStoreActions.setHslQualifier(clip.id, hslQualifierSpecFromDto(adv.hslQualifier));
      } else {
        proEditsStoreActions.resetHslQualifier(clip.id);
      }

      if (adv?.colorCurves) {
        colorCurvesActions.setClipColorCurves(
          projectId,
          clip.id,
          colorCurvesSpecFromDto(adv.colorCurves),
        );
      } else {
        colorCurvesActions.resetClipColorCurves(projectId, clip.id);
      }

      if (adv?.powerWindow) {
        proEditsStoreActions.setPowerWindow(clip.id, powerWindowSpecFromDto(adv.powerWindow));
      } else {
        proEditsStoreActions.resetPowerWindow(clip.id);
      }

      if (adv?.lut) {
        clipLutActions.setClipLutGrading(clip.id, clipLutSpecFromDto(adv.lut));
      } else {
        clipLutActions.resetClipLutGrading(clip.id);
      }

      if (clip.keyer) {
        clipKeyerActions.setClipKeyer(projectId, clip.id, clipKeyerSpecFromDto(clip.keyer));
      } else {
        clipKeyerActions.removeClipKeyer(projectId, clip.id);
      }

      if (clip.motionTracking) {
        clipMotionTrackingActions.hydrateClipFromDto(clip.id, clip.motionTracking, {
          width: timeline.width,
          height: timeline.height,
        });
      } else {
        clipMotionTrackingActions.resetClipState(clip.id);
      }
    }
  }

  // 3. Project default + per-cue Karaoke / Broadcast Subtitle specs
  karaokeSubtitleActions.resetProjectConfig(projectId);
  if (timeline.defaultKaraokeSubtitle) {
    const defaultCfg = karaokeSubtitleSpecFromDto(timeline.defaultKaraokeSubtitle);
    if (isKaraokeSubtitleConfigActive(defaultCfg)) {
      karaokeSubtitleActions.patchCueConfig(projectId, null, defaultCfg);
    }
  }
  for (const track of timeline.tracks) {
    if (track.kind !== "subtitle") continue;
    for (const cue of track.subtitleCues) {
      if (cue.karaoke) {
        karaokeSubtitleActions.setCueConfig(
          projectId,
          cue.id,
          karaokeSubtitleSpecFromDto(cue.karaoke),
        );
      }
    }
  }
}
