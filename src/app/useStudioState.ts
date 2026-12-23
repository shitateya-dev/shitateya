import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VoiceCleanupSpec } from "../features/audio/voiceCleanupEngine";
import {
  hydrateVoiceCleanupFromTimeline,
  voiceCleanupSpecToDto,
} from "../features/audio/voiceCleanupSync";
import type { ParsedLut } from "../features/color/lutCubeEngine";
import type { KeyerConfig } from "../features/keying/keyerMath";
import {
  classifyPhotoError,
  extractBackendErrorMessage,
  formatUserFacingOperationError,
} from "../features/photo/photoErrorDiagnostics";
import { executeAddLayerEffect } from "../features/photo/photoLayerCommands";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
import { type CubicBezierCurve, detectNamedBezierId } from "../features/presets/bezierMath";
import {
  type CreativePreset,
  findBuiltinPreset,
  type PresetEffectTemplate,
  type PresetKeyframeTemplate,
} from "../features/presets/presetCatalog";
import { getRecoveryState, recoveryStoreActions } from "../features/recovery/recoveryStore";
import {
  executeStoryboardTimelineSync,
  type StoryboardCut,
  type SyncStoryboardToTimelineResult,
} from "../features/storyboard";
import {
  buildClipAdvancedColorDtoFromStores,
  buildCustomLutEntryDto,
  clipKeyerSpecToDto,
  hydrateAdvancedEffectsFromTimeline,
  karaokeSubtitleSpecToDto,
} from "../features/timeline/advancedEffectsSync";
import {
  type DetectedSceneCut,
  planBatchSceneSplits,
  planSilenceRippleCutEdits,
  registerBrowserMediaBlobUrl,
  type SpeechSegment,
} from "../features/timeline/autoCutSceneEngine";
import type { KaraokeSubtitleConfig } from "../features/timeline/karaokeSubtitleEngine";
import type { CompiledMulticamTimelineClip } from "../features/timeline/multicamEngine";
import {
  clearProjectMixerOverrides,
  evaluateMonotonicPlaybackMs,
} from "../features/timeline/playbackEngine";
import {
  type PreviewCachePlan,
  previewCacheStoreActions,
} from "../features/timeline/previewCacheStore";
import {
  setProxyPlaybackMode,
  useProxyPlaybackMode,
} from "../features/timeline/proxyPlaybackEngine";
import {
  extractThreePointTrackClips,
  planThreePointInsertEdit,
  planThreePointOverwriteEdit,
  resolveThreePointTargetTrack,
  type ThreePointEditMode,
  type ThreePointEditSource,
} from "../features/timeline/sourceMonitorEngine";
import {
  classifyDroppedFileKind,
  isAssetKindCompatibleWithTrackKind,
  resolveBestTrackForAssetKind,
} from "../features/timeline/timelineDirectDnd";
import type {
  AgentBridgeStatusDto_Serialize,
  AgentSyncEventDto,
  AnalyzeClipMotionTrackInput_Deserialize,
  AnalyzeClipStabilizationInput_Deserialize,
  AppInfoDto,
  AudioMixPresetDto,
  BlendModeDto,
  BundleProjectsInput_Deserialize,
  ClipColorAdjustmentDto,
  ClipMotionTrackingSpecDto_Deserialize,
  ClipPlacementModeDto,
  ClipSceneSettingRefsDto_Deserialize,
  ClipTransformDto,
  ColorAdjustmentDto,
  CompareImageExportCandidatesInput_Deserialize,
  CropRectDto,
  DuckingRuleDto,
  EasingKindDto,
  EffectKindDto,
  EffectSpecDto_Deserialize,
  ExportComparisonResultDto_Serialize,
  ExportedVideoVariantResultDto,
  ExportImageResultDto,
  ExportProgressEventDto_Serialize,
  ExportPsdResultDto,
  ExportVideoResultDto,
  ExtractBundleProjectInput,
  ExtractedBundleProjectReportDto_Serialize,
  ImageExportFormatDto,
  KeyframePropertyDto,
  KeyframeSpecDto,
  LayerDto_Serialize,
  LayerEffectEntryDto,
  LayerKindDto,
  MediaAssetDto_Serialize,
  MediaAssetKindDto,
  MultiProjectBundleReportDto_Serialize,
  ProductionDeliverableKindDto,
  ProjectHubSnapshotDto_Serialize,
  ProjectSnapshotDto_Serialize,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
  ShapeLayerSpecDto_Serialize,
  SubtitleAnimationDto,
  SubtitleCueDto,
  SubtitlePositionDto,
  SubtitleStyleDto,
  TextLayerSpecDto_Serialize,
  TimelineBlendModeDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TrackKindDto,
  TransitionKindDto,
  TransitionSpecDto,
  UpdateCompoundNestedClipInput_Deserialize,
  UpdateShapeLayerInput_Deserialize,
  UpdateTextLayerInput_Deserialize,
  VideoVariantTargetSpecDto,
  WorkspaceModeDto,
} from "../generated/bindings";
import { setRuntimeMediaBaseUrl } from "./mediaUrl";
import {
  createDefaultStudioClient,
  type ExtendedStudioClient,
  getStudioSessionBridgeForClient,
} from "./studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ensurePsdExtension,
  ensureShtExtension,
  formatTrackDisplayName,
  type HistogramBuckets,
  inferAspectPresetFromCanvas,
  type LayoutDensity,
  type MediaAssetKind,
  type MediaPoolItem,
  type PhotoToolId,
  PROJECT_ASPECT_PRESETS,
  type PreviewScaleOption,
  type ProjectAspectPreset,
  type ProjectAspectPresetId,
  type StudioClient,
  type TimelineToolId,
  ZERO_CLIP_ADJUSTMENT,
  ZERO_COLOR_ADJUSTMENT,
} from "./studioTypes";
import { formatRulerLabel, stepTimecodeByFrames } from "./timecode";

const DEFAULT_APP_INFO: AppInfoDto = {
  name: "Shitateya",
  version: "0.0.1",
  mediaProtocolScheme: "shitateya-media",
  mediaBaseUrl: null,
  workspaces: ["photo", "timeline"],
};

function computeDensity(width: number): LayoutDensity {
  if (width >= 1600) return "desktop";
  if (width >= 1200) return "laptop";
  return "compact";
}

function readInitialWorkspaceFromQuery(): WorkspaceModeDto {
  if (typeof window === "undefined") return "photo";
  const params = new URLSearchParams(window.location.search);
  return params.get("workspace") === "timeline" ? "timeline" : "photo";
}

function readInitialPresetsOpenFromQuery(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("presets");
  return raw === "1" || raw === "open" || raw === "true";
}

const VALID_KEYFRAME_PROPERTIES = new Set<KeyframePropertyDto>([
  "pan_x",
  "pan_y",
  "zoom",
  "rotation",
  "opacity",
  "crop_x",
  "crop_y",
  "crop_width",
  "crop_height",
  "blur_radius",
]);

function readPresetNumericParam(preset: CreativePreset, key: string): number | null {
  const entry = preset.parameters[key];
  if (!entry) return null;
  if ((entry.kind === "range" || entry.kind === "number") && Number.isFinite(entry.value)) {
    return entry.value;
  }
  return null;
}

function readPresetColorParam(preset: CreativePreset, key: string): string | null {
  const entry = preset.parameters[key];
  if (entry?.kind !== "color_hex") return null;
  return entry.value;
}

function mapBezierToEasing(curve: CubicBezierCurve | null | undefined): EasingKindDto {
  if (!curve) return "ease_in_out";
  const named = detectNamedBezierId(curve);
  switch (named) {
    case "linear":
      return "linear";
    case "ease_in":
      return "ease_in";
    case "ease_out":
    case "overshoot_pop":
      return "ease_out";
    default:
      return "ease_in_out";
  }
}

function mapPresetTransitionKind(preset: CreativePreset): TransitionKindDto {
  const id = preset.id.toLowerCase();
  const baseId = (preset.source_preset_ids[0] ?? "").toLowerCase();
  if (
    id.includes("dip_to_black") ||
    baseId.includes("dip_to_black") ||
    preset.effects.some((fx) => fx.enabled && fx.kind === "color_dip")
  ) {
    return "dip_to_black";
  }
  if (
    id.includes("wipe") ||
    baseId.includes("wipe") ||
    preset.effects.some((fx) => fx.enabled && fx.kind === "wipe")
  ) {
    return "slide";
  }
  if (
    id.includes("flash") ||
    baseId.includes("flash") ||
    id.includes("light_leak") ||
    baseId.includes("light_leak") ||
    id.includes("film_burn") ||
    baseId.includes("film_burn")
  ) {
    return "fade";
  }
  return "cross_dissolve";
}

function mapPresetEffectKind(kind: string): EffectKindDto | null {
  switch (kind) {
    case "gaussian_blur":
    case "glow":
    case "drop_shadow":
    case "border":
    case "vignette":
    case "speed":
    case "chroma_key":
      return kind;
    case "flash":
    case "light_leak":
    case "film_burn":
    case "rgb_split":
      return "glow";
    case "film_grain":
    case "color_dip":
      return "vignette";
    case "scanline":
    case "wipe":
      return "border";
    default:
      return null;
  }
}

function resolveTunedColorAdjustment(
  preset: CreativePreset,
  baseline: CreativePreset | null,
): ClipColorAdjustmentDto {
  const baseGrade = preset.color_grade ?? {
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
  };
  const origGrade = baseline?.color_grade;
  const pickField = (
    field: keyof ClipColorAdjustmentDto,
    paramKey: string,
    defaultValue: number,
  ): number => {
    const gradeVal = baseGrade[field];
    const origGradeVal = origGrade ? origGrade[field] : undefined;
    if (origGradeVal !== undefined && Math.abs(gradeVal - origGradeVal) > 1e-4) {
      return gradeVal;
    }
    const paramVal = readPresetNumericParam(preset, paramKey);
    const origParamVal = baseline ? readPresetNumericParam(baseline, paramKey) : null;
    if (paramVal !== null && origParamVal !== null && Math.abs(paramVal - origParamVal) > 1e-4) {
      return paramVal;
    }
    return gradeVal ?? defaultValue;
  };
  return {
    exposure: pickField("exposure", "exposure", 0),
    contrast: pickField("contrast", "contrast", 0),
    highlights: baseGrade.highlights,
    shadows: pickField("shadows", "shadows_lift", 0),
    saturation: pickField("saturation", "saturation", 0),
    temperature: pickField("temperature", "temperature", 0),
    tint: baseGrade.tint,
  };
}

function resolveTunedKeyframeValue(preset: CreativePreset, kf: PresetKeyframeTemplate): number {
  const prop = kf.property;
  const t = kf.normalized_time;
  if (prop === "zoom") {
    const peakZoom = readPresetNumericParam(preset, "peak_zoom");
    if (peakZoom !== null && t > 0.05 && t < 0.95) return peakZoom;
    const peakScale = readPresetNumericParam(preset, "peak_scale");
    if (peakScale !== null && t > 0.05 && t < 0.95) return peakScale;
    const startZoom = readPresetNumericParam(preset, "start_zoom");
    if (startZoom !== null && t <= 0.05) return startZoom;
    const endZoom = readPresetNumericParam(preset, "end_zoom");
    if (endZoom !== null && t >= 0.95) return endZoom;
    const startScale = readPresetNumericParam(preset, "start_scale");
    if (startScale !== null && t <= 0.05) return startScale;
    const targetScale = readPresetNumericParam(preset, "target_scale");
    if (targetScale !== null && t >= 0.95) return targetScale;
  }
  if (prop === "rotation") {
    const spinDeg = readPresetNumericParam(preset, "spin_angle_deg");
    if (spinDeg !== null && t >= 0.95) return spinDeg;
    const tiltDeg = readPresetNumericParam(preset, "tilt_deg");
    if (tiltDeg !== null && t <= 0.05) return tiltDeg;
  }
  if (prop === "pan_y") {
    const travelY = readPresetNumericParam(preset, "travel_y");
    if (travelY !== null && t <= 0.05) return travelY;
  }
  if (prop === "pan_x") {
    const offsetX = readPresetNumericParam(preset, "offset_x");
    if (offsetX !== null && t <= 0.05) return offsetX;
    const panXEnd = readPresetNumericParam(preset, "pan_x_end");
    if (panXEnd !== null && t >= 0.95) return panXEnd;
    const panXStart = readPresetNumericParam(preset, "pan_x_start");
    if (panXStart !== null && t <= 0.05) return panXStart;
  }
  return kf.value;
}

function resolveTunedEffectSpec(
  preset: CreativePreset,
  fx: PresetEffectTemplate,
  index: number,
  baseline: CreativePreset | null,
): EffectSpecDto_Deserialize | null {
  const mappedKind = mapPresetEffectKind(fx.kind);
  if (!mappedKind) return null;
  const origFx = baseline?.effects[index];
  const intensityChanged = origFx && Math.abs(fx.intensity - origFx.intensity) > 1e-4;
  let intensity = fx.intensity;
  if (!intensityChanged) {
    const paramCandidates: Record<string, string[]> = {
      gaussian_blur: ["blur_strength", "blur_radius", "soft_blur", "motion_blur"],
      glow: ["glow_intensity", "glow_amount", "leak_intensity", "burn_intensity"],
      vignette: ["vignette_strength", "vignette_amount"],
      border: ["border_px"],
      drop_shadow: ["shadow_opacity"],
    };
    for (const key of paramCandidates[fx.kind] ?? []) {
      const val = readPresetNumericParam(preset, key);
      if (val !== null) {
        intensity = val;
        break;
      }
    }
  }
  return {
    id: `preset_${preset.id}_fx_${index}`,
    kind: mappedKind,
    enabled: fx.enabled,
    intensity,
    colorHex: fx.color_hex ?? null,
    secondary: fx.secondary ?? null,
  };
}

function resolveSubtitleStyleFromPreset(preset: CreativePreset): SubtitleStyleDto {
  const sub = preset.subtitle_style;
  if (!sub) return { ...DEFAULT_SUBTITLE_STYLE };
  const position: SubtitlePositionDto =
    sub.position === "top" || sub.position === "center" || sub.position === "bottom"
      ? sub.position
      : "bottom";
  const animation: SubtitleAnimationDto =
    sub.animation === "none" ||
    sub.animation === "fade" ||
    sub.animation === "slide_up" ||
    sub.animation === "pop" ||
    sub.animation === "typewriter"
      ? sub.animation
      : "fade";
  const fontSizeParam = readPresetNumericParam(preset, "font_size");
  const fontWeightParam = readPresetNumericParam(preset, "font_weight");
  const letterSpacingParam = readPresetNumericParam(preset, "letter_spacing");
  const bgOpacityParam = readPresetNumericParam(preset, "background_opacity");
  const colorParam = readPresetColorParam(preset, "accent_text_color");
  const bgColorParam =
    readPresetColorParam(preset, "box_color") ?? readPresetColorParam(preset, "highlight_bg");
  const resolvedWeight = Math.max(
    100,
    Math.min(
      900,
      Math.round(fontWeightParam ?? sub.font_weight ?? DEFAULT_SUBTITLE_STYLE.fontWeight),
    ),
  );
  const resolvedLetterSpacing = Math.max(
    -10,
    Math.min(50, letterSpacingParam ?? sub.letter_spacing ?? 0),
  );
  return {
    fontFamily: sub.font_family || DEFAULT_SUBTITLE_STYLE.fontFamily,
    fontSize: Math.max(12, Math.round(fontSizeParam ?? sub.font_size)),
    fontWeight: resolvedWeight,
    colorHex: colorParam ?? sub.color_hex,
    outlineColorHex: sub.outline_color_hex,
    outlineWidth: sub.outline_width,
    backgroundHex: bgColorParam ?? sub.background_hex,
    backgroundOpacity: bgOpacityParam ?? sub.background_opacity,
    position,
    offsetX: sub.offset_x,
    offsetY: sub.offset_y,
    letterSpacing: resolvedLetterSpacing,
    animation,
  };
}

function resolveAudioMixPresetFromCreative(preset: CreativePreset): AudioMixPresetDto {
  const explicit = preset.parameters.mix_preset;
  if (
    explicit?.kind === "text" &&
    (explicit.value === "full_mix" ||
      explicit.value === "music_only" ||
      explicit.value === "voice_only")
  ) {
    return explicit.value;
  }
  const haystack = `${preset.id} ${preset.tags.join(" ")}`.toLowerCase();
  if (haystack.includes("voice_only")) return "voice_only";
  if (haystack.includes("music_only")) return "music_only";
  return "full_mix";
}

function resolveTargetVideoClip(
  timeline: TimelineSnapshotDto_Serialize | null,
  selectedTrackId: string | null,
  selectedClipId: string | null,
): { trackId: string; clip: TimelineClipDto_Serialize } | null {
  if (!timeline) return null;
  if (selectedTrackId && selectedClipId) {
    const selTrack = timeline.tracks.find((track) => track.id === selectedTrackId);
    const selClip = selTrack?.clips.find((clip) => clip.id === selectedClipId);
    if (selTrack && selClip && selTrack.kind === "video") {
      return { trackId: selTrack.id, clip: selClip };
    }
  }
  for (const track of timeline.tracks) {
    if (track.kind === "video" && track.clips.length > 0) {
      return { trackId: track.id, clip: track.clips[0] };
    }
  }
  return null;
}

export interface ApplyCreativePresetOptions {
  client: ExtendedStudioClient;
  project: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize | null;
  workspace: WorkspaceModeDto;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  selectedSubtitleCueId: string | null;
  playheadMs: number;
}

export interface ApplyCreativePresetResult {
  project: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize | null;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  selectedSubtitleCueId: string | null;
  appliedSummary: string;
  appliedPhotoEffects: LayerEffectEntryDto[];
}

/**
 * Pure workflow helper that decomposes a CreativePreset (built-in or custom macro)
 * and applies every applicable aspect (color grade, transition, keyframes, effects,
 * crop/mask, subtitle style, audio mix) into the active Photo or Timeline studio client.
 */
export async function applyCreativePresetToStudio(
  preset: CreativePreset,
  options: ApplyCreativePresetOptions,
): Promise<ApplyCreativePresetResult> {
  const { client, workspace } = options;
  let nextProject = options.project;
  let nextTimeline = options.timeline;
  let nextSelectedTrackId = options.selectedTrackId;
  let nextSelectedClipId = options.selectedClipId;
  let nextSelectedSubtitleCueId = options.selectedSubtitleCueId;
  const appliedParts: string[] = [];
  const appliedPhotoEffects: LayerEffectEntryDto[] = [];

  const baselineId = preset.source_preset_ids[0] ?? preset.id;
  const baseline = findBuiltinPreset(baselineId);

  // 1. Audio Mix preset
  if (preset.category === "audio_mix" && nextTimeline) {
    const mixPreset = resolveAudioMixPresetFromCreative(preset);
    nextTimeline = await client.setAudioMixPreset({
      projectId: nextProject.id,
      preset: mixPreset,
    });
    appliedParts.push(`音響ミックス (${mixPreset})`);

    const duckDb = readPresetNumericParam(preset, "bgm_duck_db");
    if (duckDb !== null) {
      const attackMs = Math.max(10, Math.round(readPresetNumericParam(preset, "attack_ms") ?? 120));
      const releaseMs = Math.max(
        50,
        Math.round(readPresetNumericParam(preset, "release_ms") ?? 380),
      );
      nextTimeline = await client.upsertDuckingRule({
        projectId: nextProject.id,
        rule: {
          id: `duck_preset_${preset.id}`,
          triggerTrackId: "a_ambient",
          targetTrackId: "a_bgm",
          attenuationDb: duckDb,
          attackMs,
          releaseMs,
          enabled: true,
        },
      });
      appliedParts.push(`ダッキング ${duckDb}dB`);
    }

    const bgmGainDb = readPresetNumericParam(preset, "bgm_gain_db");
    if (bgmGainDb !== null && client.setTrackAudioMix) {
      const bgmTrack = nextTimeline.tracks.find((track) => track.kind === "audio_bgm");
      if (bgmTrack) {
        nextTimeline = await client.setTrackAudioMix({
          projectId: nextProject.id,
          trackId: bgmTrack.id,
          gainDb: bgmGainDb,
          pan: bgmTrack.pan ?? 0,
        });
      }
    }
    const ambientGainDb = readPresetNumericParam(preset, "ambient_gain_db");
    if (ambientGainDb !== null && client.setTrackAudioMix) {
      const ambientTrack = nextTimeline.tracks.find((track) => track.kind === "audio_ambient");
      if (ambientTrack) {
        nextTimeline = await client.setTrackAudioMix({
          projectId: nextProject.id,
          trackId: ambientTrack.id,
          gainDb: ambientGainDb,
          pan: ambientTrack.pan ?? 0,
        });
      }
    }
  }

  // 2. Subtitle Style preset
  if ((preset.category === "subtitle_style" || preset.subtitle_style) && nextTimeline) {
    const subtitleTrack = nextTimeline.tracks.find((track) => track.kind === "subtitle");
    if (subtitleTrack) {
      const style = resolveSubtitleStyleFromPreset(preset);
      const existingCue = nextSelectedSubtitleCueId
        ? subtitleTrack.subtitleCues.find((cue) => cue.id === nextSelectedSubtitleCueId)
        : undefined;
      const cue: SubtitleCueDto = existingCue
        ? { ...existingCue, style }
        : {
            id: `cue_preset_${Date.now().toString(36)}`,
            startMs: Math.max(0, Math.round(options.playheadMs)),
            endMs: Math.max(0, Math.round(options.playheadMs)) + 3000,
            text: `${preset.name} 字幕`,
            style,
          };
      nextTimeline = await client.upsertSubtitleCue({
        projectId: nextProject.id,
        trackId: subtitleTrack.id,
        cue,
      });
      nextSelectedSubtitleCueId = cue.id;
      appliedParts.push("字幕スタイル");
    }
  }

  // 3. Color / Look preset
  if (preset.color_grade) {
    const tunedColor = resolveTunedColorAdjustment(preset, baseline);
    if (workspace === "photo") {
      const vignetteFx = preset.effects.find((fx) => fx.enabled && fx.kind === "vignette");
      const vignetteVal =
        readPresetNumericParam(preset, "vignette_strength") ??
        readPresetNumericParam(preset, "vignette_amount") ??
        vignetteFx?.intensity ??
        nextProject.masterAdjustment.vignette ??
        0;
      nextProject = await client.applyMasterAdjustment({
        projectId: nextProject.id,
        adjustment: {
          ...ZERO_COLOR_ADJUSTMENT,
          ...tunedColor,
          sharpness: nextProject.masterAdjustment.sharpness ?? 0,
          vignette: Math.max(0, Math.min(1, vignetteVal)),
        },
      });
      appliedParts.push("Photo マスター色調");
    } else {
      const target = resolveTargetVideoClip(nextTimeline, nextSelectedTrackId, nextSelectedClipId);
      if (target) {
        nextTimeline = await client.updateClipAdjustment({
          projectId: nextProject.id,
          trackId: target.trackId,
          clipId: target.clip.id,
          adjustment: tunedColor,
        });
        nextSelectedTrackId = target.trackId;
        nextSelectedClipId = target.clip.id;
        appliedParts.push(`クリップ色調 (${target.clip.name})`);
      }
    }
  }

  // 4. Crop / Mask preset
  if (preset.crop_mask) {
    const mask = preset.crop_mask;
    if (workspace === "photo") {
      const cw = nextProject.canvas.width;
      const ch = nextProject.canvas.height;
      const cropW = Math.max(16, Math.min(cw, Math.round(mask.width * cw)));
      const cropH = Math.max(16, Math.min(ch, Math.round(mask.height * ch)));
      const cropX = Math.max(0, Math.min(cw - cropW, Math.round(mask.x * cw)));
      const cropY = Math.max(0, Math.min(ch - cropH, Math.round(mask.y * ch)));
      nextProject = await client.applyCrop({
        projectId: nextProject.id,
        crop: { x: cropX, y: cropY, width: cropW, height: cropH, rotationDeg: 0 },
      });
      appliedParts.push("Photo クロップ");
      if (mask.corner_radius > 0) {
        appliedPhotoEffects.push({
          id: `preset_${preset.id}_rounded_mask`,
          enabled: true,
          effect: {
            type: "rounded_mask",
            cornerRadius: Math.round(mask.corner_radius * Math.min(cw, ch)),
          },
        });
      }
    } else {
      const target = resolveTargetVideoClip(nextTimeline, nextSelectedTrackId, nextSelectedClipId);
      if (target) {
        nextTimeline = await client.updateClipTransform({
          projectId: nextProject.id,
          trackId: target.trackId,
          clipId: target.clip.id,
          transform: {
            ...DEFAULT_CLIP_TRANSFORM,
            ...target.clip.transform,
            cropX: Math.max(0, Math.min(0.9, mask.x)),
            cropY: Math.max(0, Math.min(0.9, mask.y)),
            cropWidth: Math.max(0.1, Math.min(1, mask.width)),
            cropHeight: Math.max(0.1, Math.min(1, mask.height)),
          },
        });
        nextSelectedTrackId = target.trackId;
        nextSelectedClipId = target.clip.id;
        appliedParts.push(`クリップクロップ (${target.clip.name})`);
      }
    }
  }

  // 5. Transition / Animation / Effect decomposition (Timeline clip or Photo layer effects)
  const hasTimelineMotionOrFx =
    preset.category === "transition" || preset.keyframes.length > 0 || preset.effects.length > 0;

  if (hasTimelineMotionOrFx) {
    if (workspace === "timeline") {
      const target = resolveTargetVideoClip(nextTimeline, nextSelectedTrackId, nextSelectedClipId);
      if (target) {
        nextSelectedTrackId = target.trackId;
        nextSelectedClipId = target.clip.id;

        if (preset.category === "transition") {
          const transition: TransitionSpecDto = {
            kind: mapPresetTransitionKind(preset),
            durationMs: Math.max(50, Math.round(preset.duration_ms ?? 500)),
          };
          nextTimeline = await client.setClipTransition({
            projectId: nextProject.id,
            trackId: target.trackId,
            clipId: target.clip.id,
            transition,
          });
          appliedParts.push(`トランジション (${transition.durationMs}ms)`);
        }

        const spanMs = Math.max(
          50,
          Math.min(
            target.clip.durationMs,
            Math.round(preset.duration_ms ?? target.clip.durationMs),
          ),
        );
        let kfCount = 0;
        for (let idx = 0; idx < preset.keyframes.length; idx += 1) {
          const kf = preset.keyframes[idx];
          if (!VALID_KEYFRAME_PROPERTIES.has(kf.property as KeyframePropertyDto)) {
            continue;
          }
          const keyframe: KeyframeSpecDto = {
            id: `preset_${preset.id}_kf_${idx}`,
            property: kf.property as KeyframePropertyDto,
            timeMs: Math.round(Math.max(0, Math.min(1, kf.normalized_time)) * spanMs),
            value: resolveTunedKeyframeValue(preset, kf),
            easing: mapBezierToEasing(kf.curve ?? preset.curve),
          };
          nextTimeline = await client.upsertClipKeyframe({
            projectId: nextProject.id,
            trackId: target.trackId,
            clipId: target.clip.id,
            keyframe,
          });
          kfCount += 1;
        }
        if (kfCount > 0) {
          appliedParts.push(`キーフレーム ${kfCount} 点`);
        }

        let fxCount = 0;
        for (let idx = 0; idx < preset.effects.length; idx += 1) {
          const fx = preset.effects[idx];
          if (!fx.enabled) continue;
          const mapped = resolveTunedEffectSpec(preset, fx, idx, baseline);
          if (!mapped) continue;
          nextTimeline = await client.addClipEffect({
            projectId: nextProject.id,
            trackId: target.trackId,
            clipId: target.clip.id,
            effect: mapped,
          });
          fxCount += 1;
        }
        if (fxCount > 0) {
          appliedParts.push(`エフェクト ${fxCount} 段`);
        }
      }
    } else if (workspace === "photo" && preset.effects.length > 0) {
      for (let idx = 0; idx < preset.effects.length; idx += 1) {
        const fx = preset.effects[idx];
        if (!fx.enabled) continue;
        if (fx.kind === "gaussian_blur") {
          appliedPhotoEffects.push({
            id: `preset_${preset.id}_blur_${idx}`,
            enabled: true,
            effect: { type: "blur", radius: Math.max(0, fx.intensity) },
          });
        } else if (fx.kind === "drop_shadow") {
          appliedPhotoEffects.push({
            id: `preset_${preset.id}_shadow_${idx}`,
            enabled: true,
            effect: {
              type: "drop_shadow",
              offsetX: 6,
              offsetY: 8,
              blurRadius: fx.secondary ?? 14,
              colorHex: fx.color_hex ?? "#000000",
              opacity: Math.max(0, Math.min(1, fx.intensity)),
            },
          });
        } else if (fx.kind === "border") {
          appliedPhotoEffects.push({
            id: `preset_${preset.id}_stroke_${idx}`,
            enabled: true,
            effect: {
              type: "stroke",
              width: Math.max(1, Math.round(fx.intensity)),
              colorHex: fx.color_hex ?? "#fafafa",
              opacity: 1,
            },
          });
        }
      }
      if (appliedPhotoEffects.length > 0) {
        appliedParts.push(`Photo レイヤーエフェクト ${appliedPhotoEffects.length} 件`);
      }
    }
  }

  const appliedSummary =
    appliedParts.length > 0
      ? `プリセット「${preset.name}」を適用: ${appliedParts.join(" / ")}`
      : workspace === "timeline"
        ? `「${preset.name}」を適用するクリップをタイムラインへ配置してください`
        : `プリセット「${preset.name}」を適用しました`;

  return {
    project: nextProject,
    timeline: nextTimeline,
    selectedTrackId: nextSelectedTrackId,
    selectedClipId: nextSelectedClipId,
    selectedSubtitleCueId: nextSelectedSubtitleCueId,
    appliedSummary,
    appliedPhotoEffects,
  };
}

export interface CommitMulticamClipsResult {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly trackName: string;
  readonly placedClipIds: readonly string[];
}

/**
 * コンパイル済みマルチカムカット列を、正確な startMs / durationMs / sourceInMs / muted で
 * 対象ビデオトラックへ順番に確定配置する純粋ワークフローヘルパー。
 */
export async function commitCompiledMulticamClipsToClient(params: {
  readonly client: StudioClient;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly clips: readonly CompiledMulticamTimelineClip[];
  readonly targetTrackId?: string | null;
}): Promise<CommitMulticamClipsResult | null> {
  const { client, project, timeline, clips, targetTrackId } = params;
  if (clips.length === 0) return null;

  const preferredTrackId = targetTrackId?.trim() || clips[0].trackId;
  const resolvedTrack =
    timeline.tracks.find((track) => track.id === preferredTrackId && track.kind === "video") ??
    timeline.tracks.find((track) => track.kind === "video");
  if (!resolvedTrack) return null;

  const minStartMs = Math.min(...clips.map((clip) => Math.max(0, Math.round(clip.startMs))));
  const maxEndMs = Math.max(...clips.map((clip) => Math.max(0, Math.round(clip.endMs))));
  const hasOverlap = resolvedTrack.clips.some(
    (existing) =>
      existing.startMs < maxEndMs && existing.startMs + existing.durationMs > minStartMs,
  );
  const baseOffsetMs = hasOverlap
    ? resolvedTrack.clips.reduce(
        (tail, existing) => Math.max(tail, existing.startMs + existing.durationMs),
        0,
      )
    : 0;

  const usedIds = new Set<string>();
  for (const track of timeline.tracks) {
    for (const existing of track.clips) {
      usedIds.add(existing.id);
    }
  }
  const assetMap = new Map(project.mediaPool.map((asset) => [asset.id, asset]));

  let latestTimeline = timeline;
  const placedClipIds: string[] = [];

  for (const compiled of clips) {
    const asset = assetMap.get(compiled.assetId);
    const sourcePath = asset?.path ?? compiled.assetName;
    let clipId = compiled.id;
    let suffix = 2;
    while (usedIds.has(clipId)) {
      clipId = `${compiled.id}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(clipId);

    const startMs = Math.max(0, Math.round(compiled.startMs + baseOffsetMs));
    const durationMs = Math.max(1, Math.round(compiled.durationMs));
    const sourceInMs = Math.max(0, Math.round(compiled.sourceInMs));

    latestTimeline = await client.addTimelineClip({
      projectId: project.id,
      trackId: resolvedTrack.id,
      placementMode: "exact",
      clip: {
        id: clipId,
        name: compiled.name,
        sourcePath,
        startMs,
        durationMs,
        sourceInMs,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: compiled.audioMuted,
      },
    });
    placedClipIds.push(clipId);
  }

  return {
    timeline: latestTimeline,
    trackId: resolvedTrack.id,
    trackName: resolvedTrack.name,
    placedClipIds,
  };
}

export interface ApplyThreePointEditResult {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly trackName: string;
  readonly placedClipId: string;
  readonly mode: ThreePointEditMode;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

/**
 * ソースモニターの IN/OUT 選択範囲を、割り込み挿入（Ripple Insert）または
 * 上書き配置（Overwrite）として対象タイムライントラックへ正確に反映する。
 */
export async function executeThreePointEditOnClient(params: {
  readonly client: StudioClient;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly mode: ThreePointEditMode;
  readonly playheadMs: number;
  readonly source: ThreePointEditSource;
  readonly targetTrackId?: string | null;
}): Promise<ApplyThreePointEditResult | null> {
  const { client, project, timeline, mode, playheadMs, source, targetTrackId } = params;
  const targetTrack = resolveThreePointTargetTrack(
    timeline.tracks,
    source.assetKind,
    targetTrackId,
  );
  if (!targetTrack) return null;

  const existingTrackClips = extractThreePointTrackClips(targetTrack.clips);
  const usedIds = new Set<string>();
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      usedIds.add(clip.id);
    }
  }

  const allocateUniqueId = (prefix: string): string => {
    const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "clip";
    let candidate = cleanPrefix;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${cleanPrefix}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  };

  const placedClipId = allocateUniqueId(
    `${mode === "insert" ? "src_ins" : "src_ovw"}_${source.assetId}`,
  );
  let latestTimeline = timeline;

  if (mode === "insert") {
    const plan = planThreePointInsertEdit({
      existingClips: existingTrackClips,
      playheadMs,
      source,
      insertedClipId: placedClipId,
    });
    if (plan.newClip.durationMs <= 0) return null;

    let actualSplitRightId: string | null = null;
    if (plan.split) {
      const requestedRightId = allocateUniqueId(`${plan.split.clipId}_r`);
      const splitResult = await client.splitTimelineClip({
        projectId: project.id,
        trackId: targetTrack.id,
        clipId: plan.split.clipId,
        splitAtMs: plan.split.splitAtMs,
        rightClipId: requestedRightId,
      });
      latestTimeline = splitResult.timeline;
      actualSplitRightId = splitResult.rightClipId;
    }

    for (const moveOp of plan.downstreamMoves) {
      const resolvedClipId =
        plan.split && moveOp.clipId === plan.split.expectedRightClipId && actualSplitRightId
          ? actualSplitRightId
          : moveOp.clipId;
      latestTimeline = await client.moveTimelineClip({
        projectId: project.id,
        fromTrackId: targetTrack.id,
        clipId: resolvedClipId,
        toTrackId: targetTrack.id,
        targetStartMs: moveOp.toStartMs,
      });
    }

    latestTimeline = await client.addTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      placementMode: "exact",
      clip: {
        id: placedClipId,
        name: plan.newClip.name,
        sourcePath: plan.newClip.sourcePath,
        startMs: plan.newClip.timelineStartMs,
        durationMs: plan.newClip.durationMs,
        sourceInMs: plan.newClip.sourceInMs,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    return {
      timeline: latestTimeline,
      trackId: targetTrack.id,
      trackName: formatTrackDisplayName(targetTrack),
      placedClipId,
      mode,
      startMs: plan.newClip.timelineStartMs,
      endMs: plan.newClip.timelineStartMs + plan.newClip.durationMs,
      durationMs: plan.newClip.durationMs,
    };
  }

  const plan = planThreePointOverwriteEdit({
    existingClips: existingTrackClips,
    playheadMs,
    source,
    insertedClipId: placedClipId,
  });
  if (plan.newClip.durationMs <= 0) return null;

  for (const clipId of plan.removeClipIds) {
    latestTimeline = await client.removeTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      clipId,
    });
  }

  for (const trimOp of plan.trimOperations) {
    latestTimeline = await client.trimTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      clipId: trimOp.clipId,
      startMs: trimOp.startMs,
      durationMs: trimOp.durationMs,
      sourceInMs: trimOp.sourceInMs,
    });
  }

  if (plan.enclosingSplitTrim) {
    const requestedRightId = allocateUniqueId(`${plan.enclosingSplitTrim.clipId}_r`);
    const splitResult = await client.splitTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      clipId: plan.enclosingSplitTrim.clipId,
      splitAtMs: plan.enclosingSplitTrim.splitAtMs,
      rightClipId: requestedRightId,
    });
    latestTimeline = splitResult.timeline;
    latestTimeline = await client.trimTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      clipId: splitResult.rightClipId,
      startMs: plan.enclosingSplitTrim.rightTrimStartMs,
      durationMs: plan.enclosingSplitTrim.rightTrimDurationMs,
      sourceInMs: plan.enclosingSplitTrim.rightTrimSourceInMs,
    });
  }

  latestTimeline = await client.addTimelineClip({
    projectId: project.id,
    trackId: targetTrack.id,
    placementMode: "exact",
    clip: {
      id: placedClipId,
      name: plan.newClip.name,
      sourcePath: plan.newClip.sourcePath,
      startMs: plan.newClip.timelineStartMs,
      durationMs: plan.newClip.durationMs,
      sourceInMs: plan.newClip.sourceInMs,
      transform: { ...DEFAULT_CLIP_TRANSFORM },
      adjustment: { ...ZERO_CLIP_ADJUSTMENT },
      transitionIn: null,
      keyframes: [],
      effects: [],
      volumeDb: 0,
      muted: false,
    },
  });

  return {
    timeline: latestTimeline,
    trackId: targetTrack.id,
    trackName: formatTrackDisplayName(targetTrack),
    placedClipId,
    mode,
    startMs: plan.newClip.timelineStartMs,
    endMs: plan.newClip.timelineStartMs + plan.newClip.durationMs,
    durationMs: plan.newClip.durationMs,
  };
}

export interface ApplyTextBasedTimelineEditInput {
  readonly nextTimeline: TimelineSnapshotDto_Serialize;
  readonly previousTimeline: TimelineSnapshotDto_Serialize;
  readonly updatedTrackIds: readonly string[];
  readonly summary: string;
}

export type ApplyTextBasedTimelineEditResult =
  | { readonly ok: true; readonly timeline: TimelineSnapshotDto_Serialize }
  | {
      readonly ok: false;
      readonly rolledBack: boolean;
      readonly error: string;
      readonly timeline?: TimelineSnapshotDto_Serialize;
    };

async function applyTrackDiffOnClient(
  client: StudioClient,
  projectId: string,
  fromTimeline: TimelineSnapshotDto_Serialize,
  toTimeline: TimelineSnapshotDto_Serialize,
  targetTrackIds: readonly string[],
): Promise<TimelineSnapshotDto_Serialize> {
  const targetSet = new Set(targetTrackIds);
  let latest = fromTimeline;

  for (const fromTrack of fromTimeline.tracks) {
    if (!targetSet.has(fromTrack.id)) continue;
    const toTrack = toTimeline.tracks.find((t) => t.id === fromTrack.id);
    if (!toTrack) continue;

    if (fromTrack.kind === "subtitle") {
      const nextCueIds = new Set(toTrack.subtitleCues.map((c) => c.id));
      for (const cue of fromTrack.subtitleCues) {
        if (!nextCueIds.has(cue.id)) {
          latest = await client.removeSubtitleCue({
            projectId,
            trackId: fromTrack.id,
            cueId: cue.id,
          });
        }
      }
      for (const cue of toTrack.subtitleCues) {
        latest = await client.upsertSubtitleCue({
          projectId,
          trackId: fromTrack.id,
          cue,
        });
      }
      continue;
    }

    for (const clip of fromTrack.clips) {
      latest = await client.removeTimelineClip({
        projectId,
        trackId: fromTrack.id,
        clipId: clip.id,
      });
    }
    for (const clip of toTrack.clips) {
      latest = await client.addTimelineClip({
        projectId,
        trackId: fromTrack.id,
        placementMode: "exact",
        clip: clip as unknown as Parameters<StudioClient["addTimelineClip"]>[0]["clip"],
      });
    }
  }

  return latest;
}

export async function executeTextBasedTimelineEditOnClient(params: {
  readonly client: StudioClient;
  readonly projectId: string;
  readonly input: ApplyTextBasedTimelineEditInput;
}): Promise<ApplyTextBasedTimelineEditResult> {
  const { client, projectId, input } = params;
  const { nextTimeline, previousTimeline, updatedTrackIds, summary } = input;

  // Browser mode: atomic snapshot replacement via session bridge (preserves 100% metadata + native Undo/Redo)
  const bridge = getStudioSessionBridgeForClient(client as ExtendedStudioClient);
  const browserReplacer =
    bridge?.replaceBrowserTimeline ??
    (
      client as StudioClient & {
        replaceBrowserTimeline?: (
          pid: string,
          next: TimelineSnapshotDto_Serialize,
          label: string,
        ) => TimelineSnapshotDto_Serialize | null;
      }
    ).replaceBrowserTimeline;
  if (typeof browserReplacer === "function") {
    try {
      const replaced = browserReplacer.call(
        bridge?.replaceBrowserTimeline ? bridge : client,
        projectId,
        nextTimeline,
        summary,
      );
      if (!replaced) {
        return {
          ok: false,
          rolledBack: true,
          error: "ブラウザタイムラインのスナップショット更新に失敗しました",
        };
      }
      return { ok: true, timeline: replaced };
    } catch (err) {
      return {
        ok: false,
        rolledBack: true,
        error:
          err instanceof Error
            ? err.message
            : "ブラウザタイムラインのスナップショット更新に失敗しました",
      };
    }
  }

  // Generic / Tauri command mode: transactional track diff with automatic rollback on partial failure
  try {
    const updated = await applyTrackDiffOnClient(
      client,
      projectId,
      previousTimeline,
      nextTimeline,
      updatedTrackIds,
    );
    return { ok: true, timeline: updated };
  } catch (err) {
    const message = err instanceof Error ? err.message : "タイムライン適用中にエラーが発生しました";
    try {
      const current = await client.getTimeline(projectId);
      const restored = await applyTrackDiffOnClient(
        client,
        projectId,
        current,
        previousTimeline,
        updatedTrackIds,
      );
      return { ok: false, rolledBack: true, error: message, timeline: restored };
    } catch (rollbackErr) {
      const rollbackMsg =
        rollbackErr instanceof Error ? rollbackErr.message : "ロールバック中にエラーが発生しました";
      return {
        ok: false,
        rolledBack: false,
        error: `${message}（ロールバック失敗: ${rollbackMsg}）`,
      };
    }
  }
}

export interface ApplySilenceRippleCutResult {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly replacementClipIds: readonly string[];
  readonly totalSavedMs: number;
  readonly savedPercent: number;
  readonly shiftedDownstreamCount: number;
}

/**
 * 選択クリップの検出発話区間だけを隙間なく詰め、同一トラック上の後続クリップを
 * 短縮時間ぶん左へリップル移動して反映する。
 */
export async function executeSilenceRippleCutOnClient(params: {
  readonly client: StudioClient;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly clipId: string;
  readonly speechSegments: readonly SpeechSegment[];
}): Promise<ApplySilenceRippleCutResult | null> {
  const { client, project, timeline, trackId, clipId, speechSegments } = params;
  const targetTrack = timeline.tracks.find((track) => track.id === trackId);
  const targetClip = targetTrack?.clips.find((clip) => clip.id === clipId);
  if (!targetTrack || !targetClip) return null;

  const targetEndMs = targetClip.startMs + targetClip.durationMs;
  const downstreamClips = targetTrack.clips.filter(
    (other) => other.id !== targetClip.id && other.startMs >= targetEndMs,
  );

  const plan = planSilenceRippleCutEdits(targetClip, speechSegments, downstreamClips);
  if (!plan.hasChanges || plan.replacementClips.length === 0) {
    return null;
  }

  const usedIds = new Set<string>();
  for (const track of timeline.tracks) {
    for (const existing of track.clips) {
      if (existing.id !== targetClip.id) {
        usedIds.add(existing.id);
      }
    }
  }
  const allocateClipId = (baseId: string): string => {
    const clean = baseId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "clip_cut";
    let candidate = clean;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${clean}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  };

  let latestTimeline = await client.removeTimelineClip({
    projectId: project.id,
    trackId: targetTrack.id,
    clipId: targetClip.id,
  });

  const replacementClipIds: string[] = [];
  for (let idx = 0; idx < plan.replacementClips.length; idx += 1) {
    const segClip = plan.replacementClips[idx];
    const nextId = allocateClipId(segClip.id);
    const remappedKeyframes = targetClip.keyframes
      .filter(
        (kf) => kf.timeMs >= segClip.sourceOffsetStartMs && kf.timeMs <= segClip.sourceOffsetEndMs,
      )
      .map((kf, kfIdx) => ({
        ...kf,
        id: `${kf.id}_${idx + 1}_${kfIdx + 1}`,
        timeMs: Math.max(0, Math.round(kf.timeMs - segClip.sourceOffsetStartMs)),
      }));

    latestTimeline = await client.addTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      placementMode: "exact",
      clip: {
        id: nextId,
        name: segClip.name,
        sourcePath: segClip.sourcePath,
        startMs: segClip.startMs,
        durationMs: segClip.durationMs,
        sourceInMs: segClip.sourceInMs,
        transform: { ...targetClip.transform },
        adjustment: { ...targetClip.adjustment },
        transitionIn: idx === 0 ? targetClip.transitionIn : null,
        keyframes: remappedKeyframes,
        effects: targetClip.effects.map((fx) => ({
          id: fx.id,
          kind: fx.kind,
          enabled: fx.enabled,
          intensity: fx.intensity,
          colorHex: fx.colorHex,
          secondary: fx.secondary,
        })),
        volumeDb: targetClip.volumeDb,
        audioGainDb: targetClip.audioGainDb ?? null,
        fadeInMs: idx === 0 ? (targetClip.fadeInMs ?? null) : null,
        fadeOutMs: idx === plan.replacementClips.length - 1 ? (targetClip.fadeOutMs ?? null) : null,
        muted: targetClip.muted,
        ...(targetClip.blendMode ? { blendMode: targetClip.blendMode } : {}),
        ...(targetClip.audioDsp ? { audioDsp: targetClip.audioDsp } : {}),
      },
    });
    replacementClipIds.push(nextId);
  }

  for (const shift of plan.downstreamShifts) {
    latestTimeline = await client.moveTimelineClip({
      projectId: project.id,
      fromTrackId: targetTrack.id,
      clipId: shift.clipId,
      toTrackId: targetTrack.id,
      targetStartMs: shift.toStartMs,
    });
  }

  return {
    timeline: latestTimeline,
    trackId: targetTrack.id,
    replacementClipIds,
    totalSavedMs: plan.totalSavedMs,
    savedPercent: plan.savedPercent,
    shiftedDownstreamCount: plan.downstreamShifts.length,
  };
}

export interface ApplyBatchSceneSplitsResult {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly splitCount: number;
  readonly createdClipIds: readonly string[];
  readonly resultingClipCount: number;
}

/**
 * 検出されたシーン切り替わり点で選択クリップを降順に一括分割する。
 */
export async function executeBatchSceneSplitsOnClient(params: {
  readonly client: StudioClient;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly clipId: string;
  readonly cuts: readonly Pick<DetectedSceneCut, "offsetMs" | "enabled">[];
}): Promise<ApplyBatchSceneSplitsResult | null> {
  const { client, project, timeline, trackId, clipId, cuts } = params;
  const targetTrack = timeline.tracks.find((track) => track.id === trackId);
  const targetClip = targetTrack?.clips.find((clip) => clip.id === clipId);
  if (!targetTrack || !targetClip) return null;

  const plan = planBatchSceneSplits(targetClip, cuts);
  if (plan.splitTimestampsDescMs.length === 0) {
    return null;
  }

  let latestTimeline = timeline;
  const createdClipIds: string[] = [];

  for (const splitAtMs of plan.splitTimestampsDescMs) {
    const splitResult = await client.splitTimelineClip({
      projectId: project.id,
      trackId: targetTrack.id,
      clipId: targetClip.id,
      splitAtMs,
    });
    latestTimeline = splitResult.timeline;
    createdClipIds.push(splitResult.rightClipId);
  }

  return {
    timeline: latestTimeline,
    trackId: targetTrack.id,
    splitCount: plan.splitTimestampsDescMs.length,
    createdClipIds: createdClipIds.reverse(),
    resultingClipCount: plan.resultingClipCount,
  };
}

export interface DropMediaAssetOnClientResult {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly trackId: string;
  readonly trackName: string;
  readonly placedClip: TimelineClipDto_Serialize;
}

export interface DropOsFilePlacement {
  readonly trackId: string;
  readonly trackName: string;
  readonly clip: TimelineClipDto_Serialize;
  readonly autoRouted: boolean;
}

export interface DropOsFilesOnClientResult {
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly placements: readonly DropOsFilePlacement[];
}

function allocateUniqueTimelineClipId(
  timeline: TimelineSnapshotDto_Serialize,
  prefix: string,
): string {
  const used = new Set<string>();
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      used.add(clip.id);
    }
  }
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 28) || "clip";
  let candidate = `${cleanPrefix}_${Date.now().toString(36)}`;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${cleanPrefix}_${Date.now().toString(36)}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * メディアプールの素材を、指定されたトラックの指定時刻へ直接ドロップ配置する純粋クライアントワークフロー。
 */
export async function executeDropMediaAssetOnClient(params: {
  readonly client: StudioClient;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly assetId: string;
  readonly kind: MediaAssetKind | MediaAssetKindDto | "subtitle";
  readonly name: string;
  readonly durationMs: number;
  readonly sourcePath?: string;
  readonly trackId: string;
  readonly startMs: number;
}): Promise<DropMediaAssetOnClientResult | null> {
  const {
    client,
    project,
    timeline,
    assetId,
    kind,
    name,
    durationMs,
    sourcePath,
    trackId,
    startMs,
  } = params;
  const targetTrack = timeline.tracks.find((track) => track.id === trackId);
  if (!targetTrack) return null;
  if (!isAssetKindCompatibleWithTrackKind(kind, targetTrack.kind)) {
    return null;
  }
  if (targetTrack.kind === "subtitle") {
    return null;
  }

  const asset = project.mediaPool.find((item) => item.id === assetId);
  const resolvedName = name.trim() || asset?.name || "Clip";
  const resolvedSourcePath = sourcePath?.trim() || asset?.path || `local://${resolvedName}`;
  const resolvedDurationMs = Math.max(
    100,
    Math.round(durationMs || asset?.durationMs || (kind === "audio" ? 10000 : 5000)),
  );
  const resolvedStartMs = Math.max(0, Math.round(startMs));
  const clipId = allocateUniqueTimelineClipId(timeline, `dnd_${assetId}`);

  const updatedTimeline = await client.addTimelineClip({
    projectId: project.id,
    trackId: targetTrack.id,
    placementMode: "exact",
    clip: {
      id: clipId,
      name: resolvedName,
      sourcePath: resolvedSourcePath,
      startMs: resolvedStartMs,
      durationMs: resolvedDurationMs,
      sourceInMs: 0,
      transform: { ...DEFAULT_CLIP_TRANSFORM },
      adjustment: { ...ZERO_CLIP_ADJUSTMENT },
      transitionIn: null,
      keyframes: [],
      effects: [],
      volumeDb: 0,
      muted: false,
    },
  });

  const updatedTrack = updatedTimeline.tracks.find((track) => track.id === targetTrack.id);
  const placedClip = updatedTrack?.clips.find((clip) => clip.id === clipId);
  if (!placedClip) return null;

  return {
    timeline: updatedTimeline,
    trackId: targetTrack.id,
    trackName: formatTrackDisplayName(targetTrack),
    placedClip,
  };
}

/**
 * OS から直接ドロップされたファイル群をメディアプールへ取り込み、
 * 指定トラック（種別不一致時は対応トラックへ自動振り分け）の指定時刻へ即座に配置する。
 */
export async function executeDropOsFilesOnClient(params: {
  readonly client: StudioClient;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly files: readonly {
    readonly name: string;
    readonly type?: string;
    readonly path: string;
  }[];
  readonly preferredTrackId: string;
  readonly startMs: number;
}): Promise<DropOsFilesOnClientResult | null> {
  const { client, project, timeline, files, preferredTrackId, startMs } = params;
  if (files.length === 0) return null;

  const paths = files.map((file) => file.path);
  const importRes = await client.addMediaAssets({
    projectId: project.id,
    paths,
  });

  let latestTimeline = timeline;
  const placements: DropOsFilePlacement[] = [];
  const nextCursorByTrack = new Map<string, number>();

  for (let idx = 0; idx < files.length; idx += 1) {
    const fileInfo = files[idx];
    const importedAsset =
      importRes.addedAssets.find((asset) => asset.path === fileInfo.path) ??
      importRes.project.mediaPool.find((asset) => asset.path === fileInfo.path) ??
      importRes.addedAssets[idx];
    const fileKind = classifyDroppedFileKind(fileInfo.name, fileInfo.type);
    if (fileKind === "subtitle") {
      continue;
    }
    const classifiedKind = importedAsset?.kind ?? fileKind;

    const resolved = resolveBestTrackForAssetKind(
      latestTimeline.tracks,
      classifiedKind,
      preferredTrackId,
    );
    if (!resolved || resolved.track.kind === "subtitle") {
      continue;
    }

    const cursorMs = nextCursorByTrack.get(resolved.track.id) ?? Math.max(0, Math.round(startMs));
    const durationMs = Math.max(
      100,
      Math.round(importedAsset?.durationMs ?? (classifiedKind === "audio" ? 10000 : 5000)),
    );
    const clipId = allocateUniqueTimelineClipId(
      latestTimeline,
      `osdrop_${importedAsset?.id ?? idx + 1}`,
    );

    latestTimeline = await client.addTimelineClip({
      projectId: project.id,
      trackId: resolved.track.id,
      placementMode: "exact",
      clip: {
        id: clipId,
        name: importedAsset?.name ?? fileInfo.name,
        sourcePath: importedAsset?.path ?? fileInfo.path,
        startMs: cursorMs,
        durationMs,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    const placedTrack = latestTimeline.tracks.find((track) => track.id === resolved.track.id);
    const placedClip = placedTrack?.clips.find((clip) => clip.id === clipId);
    if (placedClip) {
      placements.push({
        trackId: resolved.track.id,
        trackName: formatTrackDisplayName(resolved.track),
        clip: placedClip,
        autoRouted: resolved.autoRouted,
      });
      nextCursorByTrack.set(resolved.track.id, placedClip.startMs + placedClip.durationMs);
    }
  }

  return {
    project: importRes.project,
    timeline: latestTimeline,
    placements,
  };
}

export async function executePhotoPsdExport(
  client: StudioClient,
  projectId: string,
  outputName: string,
): Promise<ExportPsdResultDto | null> {
  const defaultFileName = ensurePsdExtension(outputName);
  let outputPath: string;
  if (client.mode === "tauri") {
    const picked = await client.pickFilePath({
      title: "PSD (レイヤー保持) を書き出す",
      save: true,
      defaultName: defaultFileName,
      filters: [{ name: "Photoshop Document", extensions: ["psd"] }],
      dialogKind: "export_output",
    });
    if (!picked) return null;
    outputPath = ensurePsdExtension(picked);
  } else {
    outputPath = defaultFileName;
  }

  return client.exportPsd({
    projectId,
    outputPath,
  });
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

const MODEL_3D_EXTENSION_RE = /\.(?:glb|gltf|obj|fbx|stl|usdz|dae|ply|3ds)$/i;

function mediaAssetToPoolItem(
  asset: MediaAssetDto_Serialize,
  localThumbUrl?: string,
): MediaPoolItem {
  const isModel3D =
    asset.kind === "model3d" ||
    MODEL_3D_EXTENSION_RE.test(asset.path) ||
    MODEL_3D_EXTENSION_RE.test(asset.name);
  const kind = isModel3D
    ? "model3d"
    : asset.kind === "video"
      ? "video"
      : asset.kind === "audio"
        ? "audio"
        : "photo";
  const suggestedTrackKind: TrackKindDto = asset.kind === "audio" ? "audio_bgm" : "video";
  const accentHex = isModel3D
    ? "#f59e0b"
    : asset.kind === "video"
      ? "#3b82c4"
      : asset.kind === "audio"
        ? "#3da072"
        : "#8a63c6";
  const resolutionParts: string[] = [];
  if (asset.width && asset.height) {
    resolutionParts.push(`${asset.width}×${asset.height}`);
  }
  if (asset.fps) {
    resolutionParts.push(`${Math.round(asset.fps)}fps`);
  }
  if (asset.kind === "psd") {
    resolutionParts.push("PSD");
  }
  return {
    id: asset.id,
    name: asset.name,
    kind,
    assetKind: asset.kind,
    sourcePath: asset.path,
    durationMs: asset.durationMs ?? (asset.kind === "audio" ? 10000 : 5000),
    resolution: resolutionParts.length > 0 ? resolutionParts.join(" · ") : undefined,
    width: asset.width,
    height: asset.height,
    fps: asset.fps,
    suggestedTrackKind,
    accentHex,
    thumbnailUri: asset.thumbnailUri,
    previewDataUrl: localThumbUrl,
    waveformPeaks: asset.waveformPeaks.filter((v): v is number => typeof v === "number"),
  };
}

export type StudioWorkspaceMode =
  "photo" | "timeline" | "audio" | "scene3d" | "storyboard" | "bible";

export interface UseStudioStateOptions {
  activeStudioMode?: StudioWorkspaceMode;
  modalOpen?: boolean;
}

export interface StudioCaptureShortcutEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

export interface StudioStateCaptureShortcutContext {
  activeStudioMode: StudioWorkspaceMode;
  presetsPanelOpen: boolean;
  exportModalOpen: boolean;
  modalOpen: boolean;
  selectedClipId: string | null;
  playheadMs: number;
  timeline: TimelineSnapshotDto_Serialize | null;
  togglePresetsPanel: () => void;
  setPresetsPanelOpen: (open: boolean) => void;
  saveProjectAs: () => Promise<void> | void;
  openProject: () => Promise<void> | void;
  removeSelectedTimelineClip: () => Promise<void> | void;
  splitClipAtPlayhead: () => Promise<void> | void;
}

export function handleStudioStateCaptureKeyDown(
  event: StudioCaptureShortcutEventLike,
  ctx: StudioStateCaptureShortcutContext,
): boolean {
  if (isEditableKeyboardTarget(event.target)) return false;

  const recovery = getRecoveryState();
  const hasBlockingModal = Boolean(
    recovery.pendingGuard || recovery.shortcutsModalOpen || ctx.exportModalOpen || ctx.modalOpen,
  );
  if (hasBlockingModal) {
    return false;
  }

  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();

  if (!mod && !event.altKey && event.shiftKey && key === "p") {
    event.preventDefault();
    event.stopImmediatePropagation();
    ctx.togglePresetsPanel();
    return true;
  }

  if (event.key === "Escape" && ctx.presetsPanelOpen) {
    event.preventDefault();
    event.stopImmediatePropagation();
    ctx.setPresetsPanelOpen(false);
    return true;
  }

  if (mod && event.shiftKey && !event.altKey && key === "s") {
    event.preventDefault();
    event.stopImmediatePropagation();
    void ctx.saveProjectAs();
    return true;
  }

  if (mod && !event.shiftKey && !event.altKey && key === "o") {
    event.preventDefault();
    event.stopImmediatePropagation();
    void ctx.openProject();
    return true;
  }

  // Timeline destructive/split shortcuts MUST only fire when Timeline is the active workspace.
  // Never intercept Shift+Delete / Shift+Backspace so MultiTrackTimeline ripple delete receives them.
  if (ctx.activeStudioMode === "timeline") {
    if (
      !mod &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "Delete" || event.key === "Backspace") &&
      ctx.selectedClipId
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void ctx.removeSelectedTimelineClip();
      return true;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "b") {
      event.preventDefault();
      event.stopImmediatePropagation();
      void ctx.splitClipAtPlayhead();
      return true;
    }
    if (!mod && !event.altKey && !event.shiftKey && key === "b" && ctx.timeline) {
      const targetMs = Math.round(ctx.playheadMs);
      const hasSplitTarget = ctx.timeline.tracks.some(
        (track) =>
          track.kind !== "subtitle" &&
          track.clips.some(
            (clip) => targetMs > clip.startMs && targetMs < clip.startMs + clip.durationMs,
          ),
      );
      if (hasSplitTarget) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void ctx.splitClipAtPlayhead();
        return true;
      }
    }
  }

  return false;
}

export interface StudioStateController {
  clientMode: "tauri" | "browser";
  appInfo: AppInfoDto;
  project: ProjectSnapshotDto_Serialize | null;
  timeline: TimelineSnapshotDto_Serialize | null;
  workspace: WorkspaceModeDto;
  activeStudioMode?: StudioWorkspaceMode;
  density: LayoutDensity;
  viewportWidth: number;
  statusMessage: string;
  lastError: string | null;
  clearError?: () => void;
  isDirty: boolean;
  projectFilePath: string | null;
  syncStatus: AgentBridgeStatusDto_Serialize;
  syncEvents: AgentSyncEventDto[];
  exportModalOpen: boolean;
  setExportModalOpen: (open: boolean) => void;
  presetsPanelOpen?: boolean;
  setPresetsPanelOpen?: (open: boolean) => void;
  togglePresetsPanel?: () => void;
  applyCreativePreset?: (
    preset: CreativePreset,
    target?: { trackId: string; clipId: string },
  ) => Promise<void>;
  setTrackAudioMix?: (trackId: string, gainDb: number, pan: number) => Promise<void>;
  setClipAudioMix?: (
    clipId: string,
    audioGainDb: number,
    fadeInMs: number,
    fadeOutMs: number,
    dspPatch?: {
      volumeKeyframes?: import("../generated/bindings").AudioVolumeKeyframeDto_Deserialize[] | null;
      eq?: import("../generated/bindings").AudioEqSpecDto_Deserialize | null;
      compressor?: import("../generated/bindings").AudioCompressorSpecDto | null;
      noiseReduction?: import("../generated/bindings").AudioNoiseReductionSpecDto | null;
      reverb?: import("../generated/bindings").AudioReverbSpecDto | null;
      echo?: import("../generated/bindings").AudioEchoSpecDto | null;
      panKeyframes?: import("../generated/bindings").AudioPanKeyframeDto_Deserialize[] | null;
      pitchSemitones?: number | null;
      crossfadeInMs?: number | null;
      crossfadeOutMs?: number | null;
    },
  ) => Promise<void>;
  setClipMuted?: (trackId: string, clipId: string, muted: boolean) => Promise<void>;
  lastExportSummary: string | null;

  // Photo state
  activeTool: PhotoToolId;
  setActiveTool: (tool: PhotoToolId) => void;
  zoom: number;
  setZoom: (zoom: number) => void;
  fitMode: boolean;
  setFitMode: (fit: boolean) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomFit: () => void;
  zoomActual: () => void;
  showSafeGuides: boolean;
  setShowSafeGuides: (show: boolean) => void;
  showRulers: boolean;
  setShowRulers: (show: boolean) => void;
  compareBefore: boolean;
  setCompareBefore: (compare: boolean) => void;
  docksHidden: boolean;
  setDocksHidden: (hidden: boolean) => void;
  selectedLayerId: string | null;
  setSelectedLayerId: (id: string | null) => void;
  histogram: HistogramBuckets | null;
  setHistogram: (hist: HistogramBuckets | null) => void;
  cursorInfo: { x: number; y: number; rgba: [number, number, number, number] } | null;
  setCursorInfo: (
    info: { x: number; y: number; rgba: [number, number, number, number] } | null,
  ) => void;
  loadedImages: Map<string, HTMLImageElement>;

  // Timeline state
  timelineTool: TimelineToolId;
  setTimelineTool: (tool: TimelineToolId) => void;
  snapEnabled: boolean;
  setSnapEnabled: (snap: boolean) => void;
  playheadMs: number;
  setPlayheadMs: (ms: number) => void;
  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  togglePlayback: () => void;
  stepFrames: (delta: number) => void;
  loopPlayback: boolean;
  setLoopPlayback: (loop: boolean) => void;
  timelineZoom: number;
  setTimelineZoom: (zoom: number) => void;
  monitorAspectId: ProjectAspectPresetId;
  setMonitorAspectId: (id: ProjectAspectPresetId) => void;
  previewScale: PreviewScaleOption;
  setPreviewScale: (scale: PreviewScaleOption) => void;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  selectClip: (trackId: string, clipId: string) => void;
  clearClipSelection: () => void;
  selectedSubtitleCueId: string | null;
  setSelectedSubtitleCueId: (id: string | null) => void;
  mediaAssets: MediaAssetDto_Serialize[];
  mediaPool: MediaPoolItem[];
  mediaThumbUrls: Map<string, string>;
  compactDrawer: "inspector" | "media";
  setCompactDrawer: (drawer: "inspector" | "media") => void;

  // Project & Photo actions
  createNewProject: (preset: ProjectAspectPreset, customName?: string) => Promise<void>;
  openProject: (explicitPath?: string) => Promise<void>;
  openExistingProject: () => Promise<void>;
  saveProject: () => Promise<void>;
  saveProjectAs: () => Promise<void>;
  saveCurrentProject: () => Promise<void>;
  projectHub?: ProjectHubSnapshotDto_Serialize | null;
  openProjectModalOpen?: boolean;
  setOpenProjectModalOpen?: (open: boolean) => void;
  saveProjectModalOpen?: boolean;
  setSaveProjectModalOpen?: (open: boolean) => void;
  refreshProjectHub?: () => Promise<ProjectHubSnapshotDto_Serialize | null>;
  setDefaultProjectsDir?: (dir: string) => Promise<void>;
  addRegisteredProjectFolder?: (path: string, label?: string) => Promise<void>;
  removeRegisteredProjectFolder?: (folderIdOrPath: string) => Promise<void>;
  openProjectFromHub?: (path: string) => Promise<void>;
  browseProjectFromOtherLocation?: () => Promise<void>;
  saveProjectToDefaultFolder?: (
    fileName?: string,
    productionAssignment?: {
      seriesId: string | null;
      episodeId: string | null;
      deliverableKind: ProductionDeliverableKindDto;
      shareSeriesSettings: boolean;
    } | null,
  ) => Promise<void>;
  saveProjectAsOneOff?: (
    suggestedFileName?: string,
    productionAssignment?: {
      seriesId: string | null;
      episodeId: string | null;
      deliverableKind: ProductionDeliverableKindDto;
      shareSeriesSettings: boolean;
    } | null,
  ) => Promise<void>;
  createProjectSeries?: (title: string) => Promise<SeriesRecordDto | null>;
  renameProjectSeries?: (seriesId: string, newTitle: string) => Promise<void>;
  addSeriesEpisode?: (
    seriesId: string,
    title: string,
    episodeNumber?: number,
  ) => Promise<SeriesEpisodeRecordDto | null>;
  renameSeriesEpisode?: (seriesId: string, episodeId: string, newTitle: string) => Promise<void>;
  reorderSeriesEpisodes?: (seriesId: string, orderedEpisodeIds: string[]) => Promise<void>;
  assignProjectProduction?: (input: {
    seriesId: string | null;
    episodeId: string | null;
    deliverableKind: ProductionDeliverableKindDto;
    shareSeriesSettings: boolean;
  }) => Promise<void>;
  assignProjectFileProduction?: (input: {
    path: string;
    seriesId: string | null;
    episodeId: string | null;
    deliverableKind: ProductionDeliverableKindDto;
    shareSeriesSettings: boolean;
  }) => Promise<void>;
  pickProjectDirectory?: (options: {
    title: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  switchWorkspace: (next: WorkspaceModeDto) => Promise<void>;
  updateProjectSettings?: (settings: {
    width: number;
    height: number;
    fps: number;
    fpsNum?: number | null;
    fpsDen?: number | null;
    dropFrameTimecode?: boolean;
    backgroundHex?: string | null;
  }) => Promise<void>;
  subscribeExportProgress?: (
    handler: (event: ExportProgressEventDto_Serialize) => void,
  ) => Promise<() => void>;
  addMediaAssetsViaDialog: () => Promise<void>;
  addMediaAssetsFromPaths: (paths: string[]) => Promise<void>;
  addMediaAssetsFromFiles: (files: FileList | File[]) => Promise<void>;
  syncProjectSnapshot?: (snapshot: ProjectSnapshotDto_Serialize, statusLabel?: string) => void;
  syncTimelineSnapshot?: (snapshot: TimelineSnapshotDto_Serialize, statusLabel?: string) => void;
  syncAdjustmentClipsToTimeline?: (
    adjustmentClips: TimelineSnapshotDto_Serialize["adjustmentClips"],
  ) => void;
  removeMediaAsset: (assetId: string) => Promise<void>;
  addImageFromFile: (file: File) => Promise<void>;
  addImageFromDataUrl?: (name: string, dataUrl: string) => Promise<void>;
  addMediaImageToTimelineFromDataUrl?: (
    name: string,
    dataUrl: string,
    options?: { durationMs?: number; placementMode?: ClipPlacementModeDto },
  ) => Promise<void>;
  syncStoryboardCutsToTimeline?: (
    cuts: readonly StoryboardCut[],
  ) => Promise<SyncStoryboardToTimelineResult | null>;
  addImageViaDialog: () => Promise<void>;
  addLayerOfKind: (kind: LayerKindDto, name: string) => Promise<void>;
  addTextLayer?: (
    name: string,
    spec: TextLayerSpecDto_Serialize,
  ) => Promise<LayerDto_Serialize | null>;
  addShapeLayer?: (
    name: string,
    spec: ShapeLayerSpecDto_Serialize,
    options?: { x?: number; y?: number },
  ) => Promise<LayerDto_Serialize | null>;
  importPsdViaDialog: () => Promise<void>;
  importPsdFromFile: (file: File) => Promise<void>;
  updateLayer: (
    layerId: string,
    patch: {
      name?: string;
      visible?: boolean;
      opacity?: number;
      blendMode?: BlendModeDto;
      locked?: boolean;
    },
  ) => Promise<void>;
  updateTextLayer?: (
    layerId: string,
    patch: Omit<UpdateTextLayerInput_Deserialize, "projectId" | "layerId">,
  ) => Promise<void>;
  updateShapeLayer?: (
    layerId: string,
    patch: Omit<UpdateShapeLayerInput_Deserialize, "projectId" | "layerId">,
  ) => Promise<void>;
  moveLayerOrder: (layerId: string, direction: "up" | "down") => Promise<void>;
  applyMasterAdjustment: (next: ColorAdjustmentDto) => Promise<void>;
  applyCrop: (crop: CropRectDto | null) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  exportPhotoImage: (
    format: ImageExportFormatDto,
    outputName: string,
    options?: {
      quality?: number;
      speed?: number;
      scale?: number;
      outputWidth?: number;
      outputHeight?: number;
    },
  ) => Promise<ExportImageResultDto | null>;
  exportPhotoPsd?: (outputName: string) => Promise<ExportPsdResultDto | null>;
  compareImageExportCandidates?: (
    input: CompareImageExportCandidatesInput_Deserialize,
  ) => Promise<ExportComparisonResultDto_Serialize>;
  bundleProjects?: (
    input: BundleProjectsInput_Deserialize,
  ) => Promise<MultiProjectBundleReportDto_Serialize>;
  extractBundleProject?: (
    input: ExtractBundleProjectInput,
  ) => Promise<ExtractedBundleProjectReportDto_Serialize>;
  pickMultipleProjectFiles?: () => Promise<string[]>;

  // Timeline actions
  addMediaItemToTimeline: (
    item: MediaPoolItem,
    placementMode?: ClipPlacementModeDto,
  ) => Promise<void>;
  appendMediaClipsToTimeline: (
    assetIds: string[],
    placementMode: ClipPlacementModeDto,
    options?: { trackId?: string | null; startMs?: number | null },
  ) => Promise<void>;
  dropMediaAssetToTimeline?: (params: {
    assetId: string;
    kind: MediaAssetKind | MediaAssetKindDto | "subtitle";
    name: string;
    durationMs: number;
    sourcePath?: string;
    trackId: string;
    startMs: number;
  }) => Promise<TimelineClipDto_Serialize | null>;
  dropOsFilesToTimeline?: (
    files: FileList | File[],
    preferredTrackId: string,
    startMs: number,
  ) => Promise<number>;
  setClipTransitionForTarget?: (
    trackId: string,
    clipId: string,
    transition: TransitionSpecDto | null,
  ) => Promise<void>;
  commitMulticamClips?: (
    clips: readonly CompiledMulticamTimelineClip[],
    options?: { readonly trackId?: string | null },
  ) => Promise<number>;
  applyThreePointEdit?: (
    mode: ThreePointEditMode,
    source: ThreePointEditSource,
    options?: { readonly trackId?: string | null; readonly playheadMs?: number },
  ) => Promise<ApplyThreePointEditResult | null>;
  applySilenceRippleCut?: (
    trackId: string,
    clipId: string,
    speechSegments: readonly SpeechSegment[],
  ) => Promise<ApplySilenceRippleCutResult | null>;
  applyTextBasedTimelineEdit?: (
    input: ApplyTextBasedTimelineEditInput,
  ) => Promise<ApplyTextBasedTimelineEditResult>;
  applyBatchSceneSplits?: (
    trackId: string,
    clipId: string,
    cuts: readonly Pick<DetectedSceneCut, "offsetMs" | "enabled">[],
  ) => Promise<ApplyBatchSceneSplitsResult | null>;
  addTrack: (kind: TrackKindDto) => Promise<void>;
  toggleTrackMute: (trackId: string) => void;
  toggleTrackSolo: (trackId: string) => void;
  toggleTrackVisible: (trackId: string) => Promise<void>;
  moveTimelineClip: (
    fromTrackId: string,
    clipId: string,
    toTrackId: string,
    targetStartMs: number,
    targetStartFrame?: number | null,
  ) => Promise<void>;
  trimTimelineClip: (
    trackId: string,
    clipId: string,
    patch: {
      startMs?: number | null;
      durationMs?: number | null;
      sourceInMs?: number | null;
      startFrame?: number | null;
      durationFrames?: number | null;
      sourceInFrame?: number | null;
    },
  ) => Promise<void>;
  splitTimelineClip: (trackId: string, clipId: string, splitAtMs: number) => Promise<void>;
  splitTimelineClipWithId?: (
    trackId: string,
    clipId: string,
    splitAtMs: number,
  ) => Promise<string | null>;
  splitClipAtPlayhead: () => Promise<void>;
  removeTimelineClip: (trackId: string, clipId: string) => Promise<void>;
  removeSelectedTimelineClip: () => Promise<void>;
  createCompoundClip?: (
    selections: readonly { trackId: string; clipId: string }[],
    options?: { compoundId?: string; name?: string },
  ) => Promise<{ timeline: TimelineSnapshotDto_Serialize; compoundId: string } | null>;
  updateCompoundNestedClip?: (
    compoundId: string,
    trackId: string,
    clipId: string,
    patch: Omit<
      UpdateCompoundNestedClipInput_Deserialize,
      "projectId" | "compoundId" | "trackId" | "clipId"
    >,
  ) => Promise<TimelineSnapshotDto_Serialize | null>;
  decomposeCompoundClip?: (
    trackId: string,
    clipId: string,
  ) => Promise<{
    timeline: TimelineSnapshotDto_Serialize;
    restoredClips: { trackId: string; clipId: string }[];
  } | null>;
  placeCompoundClipReference?: (
    compoundId: string,
    targetTrackId: string,
    startMs: number,
    options?: {
      clipId?: string;
      name?: string;
      usageLabel?: string;
      episodeLabel?: string;
      sceneSettingRefs?: ClipSceneSettingRefsDto_Deserialize;
    },
  ) => Promise<{
    timeline: TimelineSnapshotDto_Serialize;
    clipId: string;
    compoundId: string;
  } | null>;
  duplicateCompoundClipIndependent?: (
    sourceCompoundId: string,
    targetTrackId: string,
    startMs: number,
    options?: {
      sourceClipId?: string;
      newCompoundId?: string;
      newClipId?: string;
      name?: string;
      usageLabel?: string;
      episodeLabel?: string;
      sceneSettingRefsOverride?: ClipSceneSettingRefsDto_Deserialize;
    },
  ) => Promise<{
    timeline: TimelineSnapshotDto_Serialize;
    compoundId: string;
    clipId: string;
  } | null>;
  unlinkCompoundClipInstance?: (
    trackId: string,
    clipId: string,
    newName?: string,
  ) => Promise<{ timeline: TimelineSnapshotDto_Serialize; compoundId: string } | null>;
  upsertCompoundNestedSubtitleCue?: (
    compoundId: string,
    trackId: string,
    cue: SubtitleCueDto,
  ) => Promise<TimelineSnapshotDto_Serialize | null>;
  setCompoundInstanceMetadata?: (
    clipId: string,
    meta: { usageLabel?: string; episodeLabel?: string } | null,
  ) => Promise<TimelineSnapshotDto_Serialize | null>;
  setClipSceneSettings?: (
    clipId: string,
    sceneSettingRefs: ClipSceneSettingRefsDto_Deserialize | null,
  ) => Promise<TimelineSnapshotDto_Serialize | null>;
  updateSelectedClipTransform: (next: ClipTransformDto) => Promise<void>;
  updateSelectedClipAdjustment: (next: ClipColorAdjustmentDto) => Promise<void>;
  updateClipAdjustment?: (
    trackId: string,
    clipId: string,
    next: ClipColorAdjustmentDto,
  ) => Promise<void>;
  batchUpdateClipAdjustments?: (
    patches: readonly {
      trackId: string;
      clipId: string;
      adjustment: ClipColorAdjustmentDto;
    }[],
  ) => Promise<void>;
  setSelectedClipTransition: (transition: TransitionSpecDto | null) => Promise<void>;
  setClipBlendMode?: (clipId: string, blendMode: TimelineBlendModeDto) => Promise<void>;
  setClipAnchor?: (
    clipId: string,
    anchorX: number,
    anchorY: number,
    options?: { readonly preserveVisualPosition?: boolean; readonly atTimeMs?: number },
  ) => Promise<string | null>;
  setClipParent?: (
    clipId: string,
    parentClipId: string | null,
    options?: { readonly preserveVisualPose?: boolean; readonly atTimeMs?: number },
  ) => Promise<string | null>;
  syncClipAdvancedColor?: (clipId: string) => Promise<void>;
  setClipKeyer?: (clipId: string, config: KeyerConfig | null, bypassed?: boolean) => Promise<void>;
  setClipMotionTracking?: (
    clipId: string,
    motionTracking: ClipMotionTrackingSpecDto_Deserialize | null,
  ) => Promise<void>;
  analyzeClipStabilization?: (
    clipId: string,
    options?: Omit<AnalyzeClipStabilizationInput_Deserialize, "projectId" | "clipId">,
  ) => Promise<TimelineSnapshotDto_Serialize | null>;
  analyzeClipMotionTrack?: (
    clipId: string,
    options: Omit<AnalyzeClipMotionTrackInput_Deserialize, "projectId" | "clipId">,
  ) => Promise<TimelineSnapshotDto_Serialize | null>;
  upsertCustomLut?: (lut: ParsedLut) => Promise<void>;
  deleteCustomLut?: (lutId: string) => Promise<void>;
  syncSubtitleKaraoke?: (
    trackId: string,
    cueId: string,
    config: KaraokeSubtitleConfig | null,
  ) => Promise<void>;
  syncDefaultKaraokeSubtitle?: (
    config: KaraokeSubtitleConfig | null,
    applyToExistingCues?: boolean,
  ) => Promise<void>;
  syncTrackVoiceCleanup?: (
    trackId: string,
    spec: VoiceCleanupSpec | null,
    bypassed?: boolean,
  ) => Promise<void>;
  upsertClipKeyframe: (keyframe: KeyframeSpecDto) => Promise<void>;
  updateClipKeyframe?: (
    trackId: string,
    clipId: string,
    keyframeId: string,
    patch: { timeMs?: number | null; value?: number | null; easing?: EasingKindDto | null },
  ) => Promise<void>;
  removeClipKeyframe: (keyframeId: string) => Promise<void>;
  replaceClipPropertyKeyframes?: (
    trackId: string,
    clipId: string,
    property: KeyframePropertyDto,
    nextKeyframes: readonly KeyframeSpecDto[],
  ) => Promise<{ ok: boolean; error?: string }>;
  addClipEffect: (effect: EffectSpecDto_Deserialize) => Promise<void>;
  removeClipEffect: (effectId: string) => Promise<void>;
  upsertDuckingRule: (rule: DuckingRuleDto) => Promise<void>;
  setAudioMixPreset: (preset: AudioMixPresetDto) => Promise<void>;
  upsertSubtitleCue: (cue: SubtitleCueDto) => Promise<void>;
  removeSubtitleCue: (cueId: string) => Promise<void>;
  importSubtitlesSrt: (rawSrt: string, replaceExisting?: boolean) => Promise<void>;
  exportSubtitlesSrt: () => Promise<string | null>;
  exportTimelineVideo: (options: {
    outputName: string;
    presetId: ProjectAspectPresetId;
    width?: number;
    height?: number;
    fps: number;
    mixPreset: AudioMixPresetDto;
    includeSubtitles: boolean;
    rangeStartMs?: number | null;
    rangeEndMs?: number | null;
    qualityPreset?: string | null;
    videoBitrateKbps?: number | null;
    loudnessTargetLufs?: number | null;
  }) => Promise<ExportVideoResultDto | null>;
  exportTimelineVideoVariants?: (options: {
    baseName: string;
    outputDir?: string | null;
    fps: number;
    mixPreset: AudioMixPresetDto;
    includeSubtitles: boolean;
    variants: VideoVariantTargetSpecDto[];
    rangeStartMs?: number | null;
    rangeEndMs?: number | null;
    qualityPreset?: string | null;
    videoBitrateKbps?: number | null;
    loudnessTargetLufs?: number | null;
  }) => Promise<ExportedVideoVariantResultDto[] | null>;
  inspectPreviewCache?: (scale?: PreviewScaleOption) => Promise<PreviewCachePlan | null>;
  preparePreviewCache?: (
    scale?: PreviewScaleOption,
    priorityMs?: number,
  ) => Promise<PreviewCachePlan | null>;
  cancelPreviewCache?: () => Promise<boolean>;
}

export function useStudioState(
  providedClient?: StudioClient,
  options?: UseStudioStateOptions,
): StudioStateController {
  const client = useMemo(() => providedClient ?? createDefaultStudioClient(), [providedClient]);

  const [appInfo, setAppInfo] = useState<AppInfoDto>(DEFAULT_APP_INFO);
  const [project, setProject] = useState<ProjectSnapshotDto_Serialize | null>(null);
  const [timeline, setTimeline] = useState<TimelineSnapshotDto_Serialize | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceModeDto>(readInitialWorkspaceFromQuery);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1920,
  );
  const [statusMessage, setStatusMessage] = useState<string>(
    "新規プロジェクト · メディアを追加して編集を開始",
  );
  const [lastError, setLastError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<AgentBridgeStatusDto_Serialize>({
    mcpReady: true,
    cliReady: true,
    liveSyncEnabled: true,
    connectedProjectId: null,
    lastRevision: 1,
    recentEventCount: 0,
  });
  const [syncEvents, setSyncEvents] = useState<AgentSyncEventDto[]>([]);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [openProjectModalOpen, setOpenProjectModalOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const demo = new URLSearchParams(window.location.search).get("demo");
    return demo === "project-hub" || demo === "series-episodes";
  });
  const [saveProjectModalOpen, setSaveProjectModalOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const demo = new URLSearchParams(window.location.search).get("demo");
    return demo === "save-project" || demo === "save-series";
  });
  const [projectHub, setProjectHub] = useState<ProjectHubSnapshotDto_Serialize | null>(null);
  const [presetsPanelOpen, setPresetsPanelOpen] = useState<boolean>(
    readInitialPresetsOpenFromQuery,
  );
  const [lastExportSummary, setLastExportSummary] = useState<string | null>(null);

  // Photo state
  const [activeTool, setActiveTool] = useState<PhotoToolId>("select");
  const [zoom, setZoomState] = useState<number>(1);
  const [fitMode, setFitMode] = useState<boolean>(true);
  const [showSafeGuides, setShowSafeGuides] = useState<boolean>(false);
  const [showRulers, setShowRulers] = useState<boolean>(true);
  const [compareBefore, setCompareBefore] = useState<boolean>(false);
  const [docksHidden, setDocksHidden] = useState<boolean>(false);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [histogram, setHistogram] = useState<HistogramBuckets | null>(null);
  const [cursorInfo, setCursorInfo] = useState<{
    x: number;
    y: number;
    rgba: [number, number, number, number];
  } | null>(null);
  const [loadedImages, setLoadedImages] = useState<Map<string, HTMLImageElement>>(() => new Map());
  const [mediaThumbUrls, setMediaThumbUrls] = useState<Map<string, string>>(() => new Map());

  // Timeline state
  const [timelineTool, setTimelineTool] = useState<TimelineToolId>("select");
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [playheadMs, setPlayheadMs] = useState<number>(0);
  const playheadMsRef = useRef<number>(0);
  playheadMsRef.current = playheadMs;
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(true);
  const [timelineZoom, setTimelineZoom] = useState<number>(1);
  const [monitorAspectId, setMonitorAspectId] = useState<ProjectAspectPresetId>("landscape_16_9");
  const previewScale = useProxyPlaybackMode();
  const setPreviewScale = useCallback((nextScale: PreviewScaleOption) => {
    setProxyPlaybackMode(nextScale);
  }, []);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedSubtitleCueId, setSelectedSubtitleCueId] = useState<string | null>(null);
  const [compactDrawer, setCompactDrawer] = useState<"inspector" | "media">("media");

  const projectIdRef = useRef<string | null>(null);
  projectIdRef.current = project?.id ?? null;

  const density = useMemo(() => computeDensity(viewportWidth), [viewportWidth]);

  const mediaAssets = useMemo(() => project?.mediaPool ?? [], [project?.mediaPool]);

  const mediaPool = useMemo<MediaPoolItem[]>(
    () => mediaAssets.map((asset) => mediaAssetToPoolItem(asset, mediaThumbUrls.get(asset.path))),
    [mediaAssets, mediaThumbUrls],
  );

  // Sync browser document title with project name + dirty indicator
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!project) {
      document.title = "Shitateya";
      return;
    }
    const prefix = isDirty ? "● " : "";
    document.title = `${prefix}${project.name} — Shitateya`;
  }, [isDirty, project]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Bootstrap clean empty project (or auto-open launch `.sht` project)
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        const [info, bridgeStatus, events, launchPath] = await Promise.all([
          client.getAppInfo().catch(() => DEFAULT_APP_INFO),
          client.getAgentBridgeStatus().catch(() => ({
            mcpReady: true,
            cliReady: true,
            liveSyncEnabled: true,
            connectedProjectId: null,
            lastRevision: 1,
            recentEventCount: 0,
          })),
          client.listRecentSyncEvents().catch(() => [] as AgentSyncEventDto[]),
          client.getLaunchProjectPath().catch(() => null),
        ]);
        if (cancelled) return;
        setRuntimeMediaBaseUrl(info.mediaBaseUrl ?? null);
        setAppInfo(info);
        setSyncStatus(bridgeStatus);
        setSyncEvents(events);

        const initialWorkspace = readInitialWorkspaceFromQuery();
        const demoParam =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("demo")
            : null;
        let activeProj: ProjectSnapshotDto_Serialize;
        if (launchPath && launchPath.trim() !== "") {
          activeProj = await client.openProject({ path: launchPath });
        } else if (demoParam === "series-episodes" || demoParam === "series-topbar") {
          const ext = client as ExtendedStudioClient;
          const hub = ext.getProjectHub ? await ext.getProjectHub() : null;
          const demoSeriesPath = hub?.lastOpenedProjectPath ?? null;
          if (demoSeriesPath) {
            activeProj = await client.openProject({ path: demoSeriesPath });
          } else {
            const created = await client.createProject({
              name: "Untitled",
              canvas: {
                width: 1920,
                height: 1080,
                fps: 30,
                backgroundHex: "#141518",
              },
            });
            activeProj =
              initialWorkspace !== created.activeWorkspace
                ? await client.setWorkspace({ projectId: created.id, workspace: initialWorkspace })
                : created;
          }
        } else {
          const created = await client.createProject({
            name: "Untitled",
            canvas: {
              width: 1920,
              height: 1080,
              fps: 30,
              backgroundHex: "#141518",
            },
          });
          activeProj =
            initialWorkspace !== created.activeWorkspace
              ? await client.setWorkspace({ projectId: created.id, workspace: initialWorkspace })
              : created;
        }
        const tl = await client.getTimeline(activeProj.id);
        if (cancelled) return;

        setProject(activeProj);
        hydrateAdvancedEffectsFromTimeline(tl);
        hydrateVoiceCleanupFromTimeline(tl);
        setTimeline(tl);
        setWorkspace(activeProj.activeWorkspace);
        setMonitorAspectId(
          inferAspectPresetFromCanvas(activeProj.canvas.width, activeProj.canvas.height),
        );
        setSelectedLayerId(
          activeProj.layers.length > 0 ? activeProj.layers[activeProj.layers.length - 1].id : null,
        );
        const firstVideoTrackWithClip = tl.tracks.find(
          (t) => t.kind === "video" && t.clips.length > 0,
        );
        setSelectedTrackId(firstVideoTrackWithClip?.id ?? null);
        setSelectedClipId(firstVideoTrackWithClip?.clips[0]?.id ?? null);
        setPlayheadMs(0);
        setIsDirty(false);
        setStatusMessage(
          activeProj.filePath
            ? `開きました: ${activeProj.filePath}`
            : `${activeProj.name} · ${activeProj.canvas.width}×${activeProj.canvas.height} · 空プロジェクト`,
        );
      } catch (err) {
        if (!cancelled) {
          setLastError(err instanceof Error ? err.message : "初期化に失敗しました");
        }
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Live Sync subscription (Tauri event `shitateya://project-updated`)
  useEffect(() => {
    let cleanup: (() => void) | null = null;
    let active = true;
    client
      .subscribeProjectUpdated((event) => {
        if (!active) return;
        setSyncEvents((prev) => [event, ...prev].slice(0, 12));
        setSyncStatus((prev) => ({
          ...prev,
          liveSyncEnabled: true,
          connectedProjectId: event.projectId,
          lastRevision: event.revision,
          recentEventCount: prev.recentEventCount + 1,
        }));
        setStatusMessage(`AI 同期受信 (rev.${event.revision}): ${event.summary}`);
        const targetId = event.projectId || projectIdRef.current;
        if (targetId) {
          void Promise.all([client.getProject(targetId), client.getTimeline(targetId)])
            .then(([refreshedProject, refreshedTimeline]) => {
              if (!active) return;
              clearProjectMixerOverrides();
              setProject(refreshedProject);
              hydrateAdvancedEffectsFromTimeline(refreshedTimeline);
              hydrateVoiceCleanupFromTimeline(refreshedTimeline);
              setTimeline(refreshedTimeline);
            })
            .catch(() => {});
        }
      })
      .then((unlisten) => {
        if (active) {
          cleanup = unlisten;
        } else {
          unlisten();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      cleanup?.();
    };
  }, [client]);

  // Monotonic real-time 1x playback loop (exact wall-clock progression: 44.0s plays in 44.0s)
  useEffect(() => {
    if (!isPlaying || !timeline) return;
    const totalMs = timeline.totalDurationMs;
    if (totalMs <= 0) {
      setIsPlaying(false);
      return;
    }
    let frameId = 0;
    let anchorWallMs = performance.now();
    let anchorPlayheadMs = playheadMsRef.current >= totalMs ? 0 : playheadMsRef.current;
    let lastTickMs = anchorPlayheadMs;

    const tick = (now: number) => {
      if (Math.abs(playheadMsRef.current - lastTickMs) > 1) {
        anchorWallMs = now;
        anchorPlayheadMs = playheadMsRef.current;
      }
      const stepped = evaluateMonotonicPlaybackMs({
        anchorPlayheadMs,
        anchorWallMs,
        nowWallMs: now,
        rate: 1,
        totalDurationMs: totalMs,
        loopPlayback,
      });
      if (stepped.reachedBoundary && !stepped.shouldStop && loopPlayback) {
        anchorWallMs = now;
        anchorPlayheadMs = stepped.nextMs;
      }
      lastTickMs = stepped.nextMs;
      playheadMsRef.current = stepped.nextMs;
      setPlayheadMs(stepped.nextMs);
      if (stepped.shouldStop) {
        setIsPlaying(false);
        return;
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [isPlaying, timeline, loopPlayback]);

  const clearError = useCallback(() => {
    setLastError((prev) => {
      if (prev) {
        setStatusMessage((current) => (current === prev ? "準備完了" : current));
      }
      return null;
    });
  }, []);

  const runAction = useCallback(
    async <T>(action: () => Promise<T>, okLabel?: string): Promise<T | null> => {
      try {
        setLastError(null);
        const result = await action();
        if (okLabel) setStatusMessage(okLabel);
        return result;
      } catch (err) {
        const rawMessage = extractBackendErrorMessage(err, "操作に失敗しました");
        const message = formatUserFacingOperationError(rawMessage);
        setLastError(message);
        setStatusMessage(message);
        return null;
      }
    },
    [],
  );

  const setZoom = useCallback((nextZoom: number) => {
    setFitMode(false);
    setZoomState(Math.max(0.25, Math.min(4, Number(nextZoom.toFixed(2)))));
  }, []);

  const zoomIn = useCallback(() => {
    setFitMode(false);
    setZoomState((z) => Math.min(4, Number((z * 1.25).toFixed(2))));
  }, []);

  const zoomOut = useCallback(() => {
    setFitMode(false);
    setZoomState((z) => Math.max(0.25, Number((z / 1.25).toFixed(2))));
  }, []);

  const zoomFit = useCallback(() => {
    setFitMode(true);
    setZoomState(1);
  }, []);

  const zoomActual = useCallback(() => {
    setFitMode(false);
    setZoomState(1);
  }, []);

  const createNewProject = useCallback(
    async (preset: ProjectAspectPreset, customName?: string) => {
      const name = customName?.trim() || `Untitled_${preset.width}x${preset.height}`;
      const created = await runAction(
        () =>
          client.createProject({
            name,
            canvas: {
              width: preset.width,
              height: preset.height,
              fps: preset.fps,
              backgroundHex: "#141518",
            },
          }),
        `新規プロジェクト作成: ${name} (${preset.width}×${preset.height})`,
      );
      if (!created) return;
      const tl = await client.getTimeline(created.id);
      clearProjectMixerOverrides();
      setProject(created);
      hydrateAdvancedEffectsFromTimeline(tl);
      hydrateVoiceCleanupFromTimeline(tl);
      setTimeline(tl);
      setMonitorAspectId(preset.id);
      setSelectedLayerId(null);
      setSelectedTrackId(null);
      setSelectedClipId(null);
      setSelectedSubtitleCueId(null);
      setPlayheadMs(0);
      setIsPlaying(false);
      setIsDirty(false);
    },
    [client, runAction],
  );

  const refreshProjectHub =
    useCallback(async (): Promise<ProjectHubSnapshotDto_Serialize | null> => {
      const ext = client as ExtendedStudioClient;
      if (!ext.getProjectHub) return null;
      try {
        const snapshot = await ext.getProjectHub();
        setProjectHub(snapshot);
        return snapshot;
      } catch {
        return null;
      }
    }, [client]);

  useEffect(() => {
    void refreshProjectHub();
  }, [refreshProjectHub]);

  const setDefaultProjectsDir = useCallback(
    async (dir: string) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.setDefaultProjectsDir;
      if (!fn) return;
      const updated = await runAction(() => fn({ dir }), `既定の保存先を変更しました: ${dir}`);
      if (updated) {
        setProjectHub(updated);
      }
    },
    [client, runAction],
  );

  const addRegisteredProjectFolder = useCallback(
    async (path: string, label?: string) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.addRegisteredProjectFolder;
      if (!fn) return;
      const updated = await runAction(
        () => fn({ path, label: label ?? null }),
        `案件フォルダを登録しました: ${label || path}`,
      );
      if (updated) {
        setProjectHub(updated);
      }
    },
    [client, runAction],
  );

  const removeRegisteredProjectFolder = useCallback(
    async (folderIdOrPath: string) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.removeRegisteredProjectFolder;
      if (!fn) return;
      const updated = await runAction(
        () => fn({ folderIdOrPath }),
        "案件フォルダの登録を解除しました",
      );
      if (updated) {
        setProjectHub(updated);
      }
    },
    [client, runAction],
  );

  const pickProjectDirectory = useCallback(
    async (options: { title: string; defaultPath?: string }): Promise<string | null> => {
      const ext = client as ExtendedStudioClient;
      if (!ext.pickDirectoryPath) return null;
      return ext.pickDirectoryPath(options);
    },
    [client],
  );

  const openProject = useCallback(
    async (explicitPath?: string) => {
      const picked =
        explicitPath ??
        (await client.pickFilePath({
          title: "Shitateya プロジェクトを開く (.sht)",
          filters: [{ name: "Shitateya Project", extensions: ["sht", "json"] }],
          defaultName: "project.sht",
          dialogKind: "project_open",
        }));
      if (!picked) return;
      const opened = await runAction(
        () => client.openProject({ path: picked }),
        `プロジェクト読込: ${picked}`,
      );
      if (!opened) return;
      const tl = await client.getTimeline(opened.id);
      clearProjectMixerOverrides();
      setProject(opened);
      hydrateAdvancedEffectsFromTimeline(tl);
      hydrateVoiceCleanupFromTimeline(tl);
      setTimeline(tl);
      setWorkspace(opened.activeWorkspace);
      setMonitorAspectId(inferAspectPresetFromCanvas(opened.canvas.width, opened.canvas.height));
      setSelectedLayerId(
        opened.layers.length > 0 ? opened.layers[opened.layers.length - 1].id : null,
      );
      const firstTrackWithClip = tl.tracks.find((t) => t.kind === "video" && t.clips.length > 0);
      setSelectedTrackId(firstTrackWithClip?.id ?? null);
      setSelectedClipId(firstTrackWithClip?.clips[0]?.id ?? null);
      setSelectedSubtitleCueId(null);
      setPlayheadMs(0);
      setIsPlaying(false);
      setIsDirty(false);
      void refreshProjectHub();
    },
    [client, refreshProjectHub, runAction],
  );

  const openProjectFromHub = useCallback(
    async (path: string) => {
      await openProject(path);
    },
    [openProject],
  );

  const browseProjectFromOtherLocation = useCallback(async () => {
    await openProject();
  }, [openProject]);

  const openExistingProject = useCallback(async () => {
    setOpenProjectModalOpen(true);
    await refreshProjectHub();
  }, [refreshProjectHub]);

  const saveProjectAsOneOff = useCallback(
    async (
      suggestedFileName?: string,
      productionAssignment?: {
        seriesId: string | null;
        episodeId: string | null;
        deliverableKind: ProductionDeliverableKindDto;
        shareSeriesSettings: boolean;
      } | null,
    ) => {
      if (!project) return;
      const picked = await client.pickFilePath({
        title: "今回だけ別の場所にプロジェクトを保存 (.sht)",
        save: true,
        defaultName: ensureShtExtension(suggestedFileName ?? project.filePath ?? project.name),
        filters: [{ name: "Shitateya Project", extensions: ["sht"] }],
        dialogKind: "project_save",
      });
      if (!picked) return;
      const ext = client as ExtendedStudioClient;
      if (productionAssignment && ext.assignProjectProduction) {
        const assigned = await ext.assignProjectProduction({
          projectId: project.id,
          seriesId: productionAssignment.seriesId,
          episodeId: productionAssignment.episodeId,
          deliverableKind: productionAssignment.deliverableKind,
          shareSeriesSettings: productionAssignment.shareSeriesSettings,
        });
        setProject(assigned);
      }
      const normalizedPath = ensureShtExtension(picked);
      const saved = await runAction(
        () => client.saveProject({ projectId: project.id, path: normalizedPath }),
        `保存完了: ${normalizedPath}`,
      );
      if (saved) {
        setProject(saved);
        setIsDirty(false);
        void refreshProjectHub();
      }
    },
    [client, project, refreshProjectHub, runAction],
  );

  const saveProjectToDefaultFolder = useCallback(
    async (
      fileName?: string,
      productionAssignment?: {
        seriesId: string | null;
        episodeId: string | null;
        deliverableKind: ProductionDeliverableKindDto;
        shareSeriesSettings: boolean;
      } | null,
    ) => {
      if (!project) return;
      const ext = client as ExtendedStudioClient;
      if (productionAssignment && ext.assignProjectProduction) {
        const assigned = await ext.assignProjectProduction({
          projectId: project.id,
          seriesId: productionAssignment.seriesId,
          episodeId: productionAssignment.episodeId,
          deliverableKind: productionAssignment.deliverableKind,
          shareSeriesSettings: productionAssignment.shareSeriesSettings,
        });
        setProject(assigned);
      }
      let targetPath: string;
      if (ext.resolveNewProjectSavePath) {
        targetPath = await ext.resolveNewProjectSavePath({
          requestedPath: fileName ?? null,
          projectName: project.name,
        });
      } else {
        targetPath = ensureShtExtension(fileName ?? project.name);
      }
      const saved = await runAction(
        () => client.saveProject({ projectId: project.id, path: targetPath }),
        `既定の保存先へ保存完了: ${targetPath}`,
      );
      if (saved) {
        setProject(saved);
        setIsDirty(false);
        void refreshProjectHub();
      }
    },
    [client, project, refreshProjectHub, runAction],
  );

  const createProjectSeries = useCallback(
    async (title: string): Promise<SeriesRecordDto | null> => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.createProjectSeries;
      if (!fn) return null;
      const res = await runAction(() => fn({ title }), `シリーズを作成しました: ${title}`);
      if (!res) return null;
      setProjectHub(res.hub);
      return res.series;
    },
    [client, runAction],
  );

  const renameProjectSeries = useCallback(
    async (seriesId: string, newTitle: string) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.renameProjectSeries;
      if (!fn) return;
      const updatedHub = await runAction(
        () => fn({ seriesId, newTitle }),
        `シリーズ名を変更しました: ${newTitle}`,
      );
      if (updatedHub) {
        setProjectHub(updatedHub);
        setProject((prev) =>
          prev?.productionContext?.seriesId === seriesId
            ? {
                ...prev,
                productionContext: { ...prev.productionContext, seriesTitle: newTitle.trim() },
              }
            : prev,
        );
      }
    },
    [client, runAction],
  );

  const addSeriesEpisode = useCallback(
    async (
      seriesId: string,
      title: string,
      episodeNumber?: number,
    ): Promise<SeriesEpisodeRecordDto | null> => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.addSeriesEpisode;
      if (!fn) return null;
      const res = await runAction(
        () => fn({ seriesId, title, episodeNumber: episodeNumber ?? null }),
        `話を追加しました: ${title}`,
      );
      if (!res) return null;
      setProjectHub(res.hub);
      return res.episode;
    },
    [client, runAction],
  );

  const renameSeriesEpisode = useCallback(
    async (seriesId: string, episodeId: string, newTitle: string) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.renameSeriesEpisode;
      if (!fn) return;
      const updatedHub = await runAction(
        () => fn({ seriesId, episodeId, newTitle }),
        `話の題名を変更しました: ${newTitle}`,
      );
      if (updatedHub) {
        setProjectHub(updatedHub);
        setProject((prev) =>
          prev?.productionContext?.seriesId === seriesId &&
          prev?.productionContext?.episodeId === episodeId
            ? {
                ...prev,
                productionContext: { ...prev.productionContext, episodeTitle: newTitle.trim() },
              }
            : prev,
        );
      }
    },
    [client, runAction],
  );

  const reorderSeriesEpisodes = useCallback(
    async (seriesId: string, orderedEpisodeIds: string[]) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.reorderSeriesEpisodes;
      if (!fn) return;
      const updatedHub = await runAction(
        () => fn({ seriesId, orderedEpisodeIds }),
        "話の順番を変更しました",
      );
      if (updatedHub) {
        setProjectHub(updatedHub);
        const updatedSeries = updatedHub.series.find((s) => s.id === seriesId);
        setProject((prev) => {
          if (!prev?.productionContext || prev.productionContext.seriesId !== seriesId) {
            return prev;
          }
          const matchedEp = updatedSeries?.episodes.find(
            (ep) => ep.id === prev.productionContext?.episodeId,
          );
          if (!matchedEp) return prev;
          return {
            ...prev,
            productionContext: {
              ...prev.productionContext,
              episodeOrder: matchedEp.episodeOrder,
              episodeNumber: matchedEp.episodeNumber,
              episodeTitle: matchedEp.title,
            },
          };
        });
      }
    },
    [client, runAction],
  );

  const assignProjectProduction = useCallback(
    async (input: {
      seriesId: string | null;
      episodeId: string | null;
      deliverableKind: ProductionDeliverableKindDto;
      shareSeriesSettings: boolean;
    }) => {
      if (!project) return;
      const ext = client as ExtendedStudioClient;
      const fn = ext.assignProjectProduction;
      if (!fn) return;
      const updated = await runAction(
        () =>
          fn({
            projectId: project.id,
            seriesId: input.seriesId,
            episodeId: input.episodeId,
            deliverableKind: input.deliverableKind,
            shareSeriesSettings: input.shareSeriesSettings,
          }),
        input.seriesId ? "作品のシリーズ所属を更新しました" : "単発作品へ切り替えました",
      );
      if (updated) {
        setProject(updated);
        setIsDirty(true);
        void refreshProjectHub();
      }
    },
    [client, project, refreshProjectHub, runAction],
  );

  const assignProjectFileProduction = useCallback(
    async (input: {
      path: string;
      seriesId: string | null;
      episodeId: string | null;
      deliverableKind: ProductionDeliverableKindDto;
      shareSeriesSettings: boolean;
    }) => {
      const ext = client as ExtendedStudioClient;
      const fn = ext.assignProjectFileProduction;
      if (!fn) return;
      const updatedHub = await runAction(
        () =>
          fn({
            path: input.path,
            seriesId: input.seriesId,
            episodeId: input.episodeId,
            deliverableKind: input.deliverableKind,
            shareSeriesSettings: input.shareSeriesSettings,
          }),
        input.seriesId ? "作品のシリーズ・各話所属を更新しました" : "単発作品へ切り替えました",
      );
      if (updatedHub) {
        setProjectHub(updatedHub);
        const matched = updatedHub.projects.find((p) => p.path === input.path);
        setProject((prev) =>
          prev && prev.filePath === input.path
            ? { ...prev, productionContext: matched?.productionContext }
            : prev,
        );
      }
    },
    [client, runAction],
  );

  const saveProjectAs = useCallback(async () => {
    if (!project) return;
    setSaveProjectModalOpen(true);
    await refreshProjectHub();
  }, [project, refreshProjectHub]);

  const saveProject = useCallback(async () => {
    if (!project) return;
    if (project.filePath && project.filePath.trim() !== "") {
      const targetPath = ensureShtExtension(project.filePath);
      const saved = await runAction(
        () => client.saveProject({ projectId: project.id, path: targetPath }),
        `上書き保存完了: ${targetPath}`,
      );
      if (saved) {
        setProject(saved);
        setIsDirty(false);
        void refreshProjectHub();
      }
      return;
    }
    await saveProjectAs();
  }, [client, project, refreshProjectHub, runAction, saveProjectAs]);

  const saveCurrentProject = useCallback(async () => {
    await saveProject();
  }, [saveProject]);

  const switchWorkspace = useCallback(
    async (next: WorkspaceModeDto) => {
      setWorkspace(next);
      setIsPlaying(false);
      if (!project) return;
      const updated = await runAction(() =>
        client.setWorkspace({ projectId: project.id, workspace: next }),
      );
      if (updated) {
        setProject(updated);
      }
      if (next === "timeline") {
        const tl = await runAction(() => client.getTimeline(project.id));
        if (tl) {
          hydrateAdvancedEffectsFromTimeline(tl);
          hydrateVoiceCleanupFromTimeline(tl);
          setTimeline(tl);
        }
      }
    },
    [client, project, runAction],
  );

  const registerBrowserImage = useCallback((key: string, dataUrl: string) => {
    setMediaThumbUrls((prev) => {
      const next = new Map(prev);
      next.set(key, dataUrl);
      return next;
    });
    if (typeof Image === "undefined") return;
    const img = new Image();
    img.onload = () => {
      if (getPhotoProState().previewDiagnostic !== null) {
        photoProActions.setPreviewDiagnostic(null);
      }
      setLoadedImages((prev) => {
        const next = new Map(prev);
        next.set(key, img);
        return next;
      });
    };
    img.onerror = () => {
      photoProActions.setPreviewDiagnostic(
        classifyPhotoError(
          new Error(`Failed to decode layer image '${key}': corrupt or unreadable image`),
          "preview",
        ),
      );
    };
    img.src = dataUrl;
  }, []);

  const addMediaAssetsFromPaths = useCallback(
    async (paths: string[]) => {
      if (!project || paths.length === 0) return;
      const result = await runAction(
        () => client.addMediaAssets({ projectId: project.id, paths }),
        `メディアを追加しました (${paths.length} 件)`,
      );
      if (result) {
        setProject(result.project);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const syncProjectSnapshot = useCallback(
    (snapshot: ProjectSnapshotDto_Serialize, statusLabel?: string) => {
      setProject(snapshot);
      setIsDirty(true);
      if (statusLabel) {
        setStatusMessage(statusLabel);
      }
    },
    [],
  );

  const syncTimelineSnapshot = useCallback(
    (snapshot: TimelineSnapshotDto_Serialize, statusLabel?: string) => {
      setTimeline(snapshot);
      setIsDirty(true);
      if (statusLabel) {
        setStatusMessage(statusLabel);
      }
    },
    [],
  );

  const syncStoryboardCutsToTimeline = useCallback(
    async (cuts: readonly StoryboardCut[]): Promise<SyncStoryboardToTimelineResult | null> => {
      if (!project) return null;
      const activeTimeline = timeline ?? (await client.getTimeline(project.id).catch(() => null));
      if (!activeTimeline) return null;
      const result = await runAction(
        () =>
          executeStoryboardTimelineSync({
            client,
            project,
            timeline: activeTimeline,
            cuts,
            registerBrowserImage,
          }),
        `絵コンテ ${cuts.length} カットを本編タイムラインへ反映しました`,
      );
      if (!result) return null;
      setProject(result.project);
      setTimeline(result.timeline);
      setIsDirty(true);
      return result;
    },
    [client, project, registerBrowserImage, runAction, timeline],
  );

  const syncAdjustmentClipsToTimeline = useCallback(
    (adjustmentClips: TimelineSnapshotDto_Serialize["adjustmentClips"]) => {
      setTimeline((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          adjustmentClips: adjustmentClips ? [...adjustmentClips] : [],
          revision: prev.revision + 1,
        };
      });
      setIsDirty(true);
    },
    [],
  );

  const addMediaAssetsViaDialog = useCallback(async () => {
    if (!project) return;
    const picked = await client.pickMultipleFilePaths({
      title: "メディアを追加（写真・SVG・動画・音声・PSD・3D）",
      dialogKind: "media_import",
      filters: [
        {
          name: "メディアファイル",
          extensions: [
            "png",
            "jpg",
            "jpeg",
            "webp",
            "avif",
            "svg",
            "bmp",
            "tif",
            "tiff",
            "psd",
            "mp4",
            "mov",
            "mkv",
            "webm",
            "m4v",
            "wav",
            "mp3",
            "m4a",
            "aac",
            "flac",
            "ogg",
            "glb",
            "gltf",
            "obj",
            "stl",
          ],
        },
      ],
    });
    if (picked.length === 0) return;
    await addMediaAssetsFromPaths(picked);
  }, [addMediaAssetsFromPaths, client, project]);

  const addMediaAssetsFromFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!project) return;
      const list = Array.from(files);
      if (list.length === 0) return;
      const paths = list.map((file) => `local://${file.name}`);
      const result = await runAction(
        () => client.addMediaAssets({ projectId: project.id, paths }),
        `メディアを追加しました (${paths.length} 件)`,
      );
      if (!result) {
        return;
      }
      setProject(result.project);
      setIsDirty(true);
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        const virtualPath = paths[i];
        if (file.type.startsWith("image/") && typeof FileReader !== "undefined") {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") {
              registerBrowserImage(virtualPath, reader.result);
            }
          };
          reader.readAsDataURL(file);
        } else if (
          (file.type.startsWith("audio/") || file.type.startsWith("video/")) &&
          typeof URL !== "undefined" &&
          typeof URL.createObjectURL === "function"
        ) {
          registerBrowserMediaBlobUrl(virtualPath, URL.createObjectURL(file));
        }
      }
    },
    [client, project, registerBrowserImage, runAction],
  );

  const removeMediaAsset = useCallback(
    async (assetId: string) => {
      if (!project) return;
      const updated = await runAction(
        () => client.removeMediaAsset({ projectId: project.id, assetId }),
        "メディアプールから削除しました",
      );
      if (updated) {
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const addImageFromFile = useCallback(
    async (file: File) => {
      if (!project) return;
      const sourcePath = `local://${file.name}`;
      const mediaRes = await runAction(() =>
        client.addMediaAssets({ projectId: project.id, paths: [sourcePath] }),
      );
      if (!mediaRes) {
        return;
      }
      setProject(mediaRes.project);

      if (typeof FileReader !== "undefined") {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") {
            registerBrowserImage(sourcePath, reader.result);
          }
        };
        reader.readAsDataURL(file);
      }

      const updated = await runAction(
        () =>
          client.addLayer({
            projectId: project.id,
            name: file.name.replace(/\.[^.]+$/, ""),
            kind: "image",
            sourcePath,
          }),
        `画像レイヤー追加: ${file.name}`,
      );
      if (updated) {
        setProject(updated);
        setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
        setIsDirty(true);
      }
    },
    [client, project, registerBrowserImage, runAction],
  );

  const addImageFromDataUrl = useCallback(
    async (name: string, dataUrl: string) => {
      if (!project || !dataUrl.trim()) return;
      const safeBase = name.trim().replace(/\.png$/i, "") || "3D_Composite";
      const fileName = `${safeBase}.png`;
      const sourcePath = `local://${fileName}`;
      registerBrowserImage(sourcePath, dataUrl);

      const mediaRes = await runAction(() =>
        client.addMediaAssets({ projectId: project.id, paths: [sourcePath] }),
      );
      if (mediaRes) {
        setProject(mediaRes.project);
      }

      const updated = await runAction(
        () =>
          client.addLayer({
            projectId: project.id,
            name: safeBase,
            kind: "image",
            sourcePath,
          }),
        `画像レイヤー追加: ${safeBase}`,
      );
      if (updated) {
        setProject(updated);
        setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
        setIsDirty(true);
      }
    },
    [client, project, registerBrowserImage, runAction],
  );

  const addMediaImageToTimelineFromDataUrl = useCallback(
    async (
      name: string,
      dataUrl: string,
      options?: { durationMs?: number; placementMode?: ClipPlacementModeDto },
    ) => {
      if (!project || !dataUrl.trim()) return;
      const safeBase = name.trim().replace(/\.png$/i, "") || "3D_Composite";
      const fileName = `${safeBase}.png`;
      const sourcePath = `local://${fileName}`;
      registerBrowserImage(sourcePath, dataUrl);

      const mediaRes = await runAction(() =>
        client.addMediaAssets({ projectId: project.id, paths: [sourcePath] }),
      );
      if (mediaRes) {
        setProject(mediaRes.project);
      }

      const addedAsset =
        mediaRes?.addedAssets.find((asset) => asset.path === sourcePath) ??
        mediaRes?.project.mediaPool.find((asset) => asset.path === sourcePath) ??
        project.mediaPool.find((asset) => asset.path === sourcePath);

      const activeTimeline = timeline ?? (await client.getTimeline(project.id).catch(() => null));
      if (!activeTimeline) {
        if (mediaRes) setIsDirty(true);
        return;
      }

      const durationMs = Math.max(500, Math.round(options?.durationMs ?? 5000));
      const videoTracks = activeTimeline.tracks.filter((track) => track.kind === "video");
      const hasExistingVideoClips = videoTracks.some((track) => track.clips.length > 0);
      const placementMode: ClipPlacementModeDto =
        options?.placementMode ?? (hasExistingVideoClips ? "overlay" : "append");
      const targetTrackId =
        placementMode === "overlay"
          ? (videoTracks.find((track) => track.id === "v2")?.id ??
            videoTracks[1]?.id ??
            videoTracks[0]?.id ??
            "v1")
          : (videoTracks.find((track) => track.id === "v1")?.id ?? videoTracks[0]?.id ?? "v1");

      const updatedTimeline = await runAction(
        () =>
          client.appendMediaClips({
            projectId: project.id,
            trackId: targetTrackId,
            items: [
              {
                assetId: addedAsset?.id ?? null,
                sourcePath,
                name: safeBase,
                durationMs,
              },
            ],
            placementMode,
            startMs: placementMode === "overlay" ? Math.round(playheadMs) : null,
            defaultImageDurationMs: durationMs,
          }),
        `3D 素材をタイムラインへ追加: ${safeBase}`,
      );
      if (updatedTimeline) {
        setTimeline(updatedTimeline);
        setIsDirty(true);
        for (let i = updatedTimeline.tracks.length - 1; i >= 0; i -= 1) {
          const track = updatedTimeline.tracks[i];
          if (track.kind === "video" && track.clips.length > 0) {
            const lastClip = track.clips[track.clips.length - 1];
            setSelectedTrackId(track.id);
            setSelectedClipId(lastClip.id);
            break;
          }
        }
      }
    },
    [client, playheadMs, project, registerBrowserImage, runAction, timeline],
  );

  const addImageViaDialog = useCallback(async () => {
    if (!project) return;
    const picked = await client.pickFilePath({
      title: "画像を追加（PNG / JPEG / WebP / SVG）",
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "svg"] }],
      defaultName: "imported_photo.png",
      dialogKind: "media_import",
    });
    if (!picked) return;
    const name = picked.split(/[\\/]/).pop() || "Image Layer";
    const mediaRes = await runAction(() =>
      client.addMediaAssets({ projectId: project.id, paths: [picked] }),
    );
    if (!mediaRes) {
      return;
    }
    setProject(mediaRes.project);
    const updated = await runAction(
      () =>
        client.addLayer({
          projectId: project.id,
          name: name.replace(/\.[^.]+$/, ""),
          kind: "image",
          sourcePath: picked,
        }),
      `画像レイヤー追加: ${name}`,
    );
    if (updated) {
      setProject(updated);
      setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
      setIsDirty(true);
    }
  }, [client, project, runAction]);

  const addLayerOfKind = useCallback(
    async (kind: LayerKindDto, name: string) => {
      if (!project) return;
      const updated = await runAction(
        () =>
          client.addLayer({
            projectId: project.id,
            name,
            kind,
            sourcePath: null,
          }),
        `レイヤー追加: ${name}`,
      );
      if (updated) {
        setProject(updated);
        setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const addTextLayer = useCallback(
    async (name: string, spec: TextLayerSpecDto_Serialize): Promise<LayerDto_Serialize | null> => {
      if (!project) return null;
      const extendedClient = client as ExtendedStudioClient;
      const safeName = name.trim() || spec.text.trim() || "テキストレイヤー";
      const updated = await runAction(
        () =>
          extendedClient.addTextLayer
            ? extendedClient.addTextLayer({
                projectId: project.id,
                name: safeName,
                spec,
              })
            : client.addLayer({
                projectId: project.id,
                name: safeName,
                kind: "text",
                sourcePath: null,
                textSpec: spec,
              }),
        `文字レイヤー追加: ${safeName}`,
      );
      if (updated) {
        photoProActions.applyTauriSnapshot(updated);
        setProject(updated);
        const newest = updated.layers[updated.layers.length - 1] ?? null;
        setSelectedLayerId(newest?.id ?? null);
        setIsDirty(true);
        return newest;
      }
      return null;
    },
    [client, project, runAction],
  );

  const addShapeLayer = useCallback(
    async (
      name: string,
      spec: ShapeLayerSpecDto_Serialize,
      options?: { x?: number; y?: number },
    ): Promise<LayerDto_Serialize | null> => {
      if (!project) return null;
      const extendedClient = client as ExtendedStudioClient;
      const safeName = name.trim() || "シェイプレイヤー";
      if (!extendedClient.addShapeLayer) {
        await addLayerOfKind("solid_fill", safeName);
        return null;
      }
      const fn = extendedClient.addShapeLayer;
      const updated = await runAction(
        () =>
          fn({
            projectId: project.id,
            name: safeName,
            spec,
            ...(options?.x !== undefined ? { x: options.x } : {}),
            ...(options?.y !== undefined ? { y: options.y } : {}),
          }),
        `図形レイヤー追加: ${safeName}`,
      );
      if (updated) {
        photoProActions.applyTauriSnapshot(updated);
        setProject(updated);
        const newest = updated.layers[updated.layers.length - 1] ?? null;
        setSelectedLayerId(newest?.id ?? null);
        setIsDirty(true);
        return newest;
      }
      return null;
    },
    [addLayerOfKind, client, project, runAction],
  );

  const importPsdViaDialog = useCallback(async () => {
    if (!project) return;
    const picked = await client.pickFilePath({
      title: "PSD ファイルを読み込む",
      filters: [{ name: "Photoshop Document", extensions: ["psd"] }],
      defaultName: "poster_layout.psd",
      dialogKind: "media_import",
    });
    if (!picked) return;
    const updated = await runAction(
      () => client.importPsd({ projectId: project.id, psdPath: picked }),
      `PSD 読込完了: ${picked.split(/[\\/]/).pop()}`,
    );
    if (updated) {
      setProject(updated);
      setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
      setIsDirty(true);
    }
  }, [client, project, runAction]);

  const importPsdFromFile = useCallback(
    async (file: File) => {
      if (!project) return;
      const updated = await runAction(
        () => client.importPsd({ projectId: project.id, psdPath: file.name }),
        `PSD 読込完了: ${file.name} (レイヤー分解)`,
      );
      if (updated) {
        setProject(updated);
        setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const updateLayer = useCallback(
    async (
      layerId: string,
      patch: {
        name?: string;
        visible?: boolean;
        opacity?: number;
        blendMode?: BlendModeDto;
        locked?: boolean;
      },
    ) => {
      if (!project) return;
      const updated = await runAction(() =>
        client.updateLayer({
          projectId: project.id,
          layerId,
          name: patch.name ?? null,
          visible: patch.visible ?? null,
          opacity: patch.opacity ?? null,
          blendMode: patch.blendMode ?? null,
          adjustment: null,
          locked: patch.locked ?? null,
        }),
      );
      if (updated) {
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const updateTextLayer = useCallback(
    async (
      layerId: string,
      patch: Omit<UpdateTextLayerInput_Deserialize, "projectId" | "layerId">,
    ) => {
      const extendedClient = client as ExtendedStudioClient;
      if (!project || !extendedClient.updateTextLayer) return;
      const fn = extendedClient.updateTextLayer;
      const updated = await runAction(() =>
        fn({
          projectId: project.id,
          layerId,
          ...patch,
        }),
      );
      if (updated) {
        photoProActions.clearLayerSpecOverrides(layerId);
        photoProActions.applyTauriSnapshot(updated);
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const updateShapeLayer = useCallback(
    async (
      layerId: string,
      patch: Omit<UpdateShapeLayerInput_Deserialize, "projectId" | "layerId">,
    ) => {
      const extendedClient = client as ExtendedStudioClient;
      if (!project || !extendedClient.updateShapeLayer) return;
      const fn = extendedClient.updateShapeLayer;
      const updated = await runAction(() =>
        fn({
          projectId: project.id,
          layerId,
          ...patch,
        }),
      );
      if (updated) {
        photoProActions.clearLayerSpecOverrides(layerId);
        photoProActions.applyTauriSnapshot(updated);
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const moveLayerOrder = useCallback(
    async (layerId: string, direction: "up" | "down") => {
      if (!project) return;
      const ids = project.layers.map((layer) => layer.id);
      const index = ids.indexOf(layerId);
      if (index < 0) return;
      const targetIndex = direction === "up" ? index + 1 : index - 1;
      if (targetIndex < 0 || targetIndex >= ids.length) return;
      const nextIds = [...ids];
      const [moved] = nextIds.splice(index, 1);
      nextIds.splice(targetIndex, 0, moved);

      const updated = await runAction(
        () => client.reorderLayers({ projectId: project.id, orderedLayerIds: nextIds }),
        "レイヤー順序を更新しました",
      );
      if (updated) {
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const applyMasterAdjustment = useCallback(
    async (next: ColorAdjustmentDto) => {
      if (!project) return;
      const updated = await runAction(() =>
        client.applyMasterAdjustment({
          projectId: project.id,
          adjustment: { ...ZERO_COLOR_ADJUSTMENT, ...next },
        }),
      );
      if (updated) {
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const applyCrop = useCallback(
    async (crop: CropRectDto | null) => {
      if (!project) return;
      const updated = await runAction(
        () => client.applyCrop({ projectId: project.id, crop }),
        crop ? `クロップ適用 (${crop.width}×${crop.height})` : "クロップを解除しました",
      );
      if (updated) {
        setProject(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const undo = useCallback(async () => {
    if (!project?.canUndo) return;
    const updated = await runAction(
      () => client.undoProject(project.id),
      "直前の操作を元に戻しました (Undo)",
    );
    if (updated) {
      clearProjectMixerOverrides();
      photoProActions.clearLayerSpecOverrides();
      photoProActions.applyTauriSnapshot(updated);
      setProject(updated);
      const refreshedTimeline = await client.getTimeline(updated.id).catch(() => null);
      if (refreshedTimeline) {
        setTimeline(refreshedTimeline);
      }
      setIsDirty(true);
    }
  }, [client, project, runAction]);

  const redo = useCallback(async () => {
    if (!project?.canRedo) return;
    const updated = await runAction(
      () => client.redoProject(project.id),
      "操作をやり直しました (Redo)",
    );
    if (updated) {
      clearProjectMixerOverrides();
      photoProActions.clearLayerSpecOverrides();
      photoProActions.applyTauriSnapshot(updated);
      setProject(updated);
      const refreshedTimeline = await client.getTimeline(updated.id).catch(() => null);
      if (refreshedTimeline) {
        setTimeline(refreshedTimeline);
      }
      setIsDirty(true);
    }
  }, [client, project, runAction]);

  const exportPhotoImage = useCallback(
    async (
      format: ImageExportFormatDto,
      outputName: string,
      exportOptions?: {
        quality?: number;
        speed?: number;
        scale?: number;
        outputWidth?: number;
        outputHeight?: number;
      },
    ): Promise<ExportImageResultDto | null> => {
      if (!project) return null;
      photoProActions.setExportDiagnostic(null);
      const outputPath =
        client.mode === "tauri"
          ? ((await client.pickFilePath({
              title: "画像を書き出す",
              save: true,
              defaultName: `${outputName}.${format}`,
              filters: [{ name: format.toUpperCase(), extensions: [format] }],
              dialogKind: "export_output",
            })) ?? `${outputName}.${format}`)
          : `${outputName}.${format}`;

      try {
        setLastError(null);
        const result = await client.exportImage({
          projectId: project.id,
          outputPath,
          format,
          ...(exportOptions?.quality != null ? { quality: Math.round(exportOptions.quality) } : {}),
          ...(format === "avif" && exportOptions?.speed != null
            ? { speed: Math.round(exportOptions.speed) }
            : {}),
          ...(exportOptions?.scale != null ? { scale: exportOptions.scale } : {}),
          ...(exportOptions?.outputWidth != null
            ? { outputWidth: Math.round(exportOptions.outputWidth) }
            : {}),
          ...(exportOptions?.outputHeight != null
            ? { outputHeight: Math.round(exportOptions.outputHeight) }
            : {}),
        });
        setStatusMessage(`静止画書き出し完了: ${outputPath}`);
        setLastExportSummary(
          `${result.outputPath} (${result.width}×${result.height} · ${result.format.toUpperCase()} · ${Math.round(result.byteSize / 1024)} KB)`,
        );
        return result;
      } catch (err) {
        const diagnostic = classifyPhotoError(err, "export");
        photoProActions.setExportDiagnostic(diagnostic);
        const detailedMessage = `${diagnostic.title} — ${diagnostic.reason} ${diagnostic.remediation}`;
        setLastError(detailedMessage);
        setStatusMessage(diagnostic.title);
        return null;
      }
    },
    [client, project],
  );

  const compareImageExportCandidates = useCallback(
    async (
      input: CompareImageExportCandidatesInput_Deserialize,
    ): Promise<ExportComparisonResultDto_Serialize> => {
      const ext = client as ExtendedStudioClient;
      if (!ext.compareImageExportCandidates) {
        throw new Error(
          "画像比較エンジンはデスクトップアプリ（Tauri）実行時のみ利用できます。ブラウザプレビューでは実デコード比較を行えません。",
        );
      }
      return ext.compareImageExportCandidates(input);
    },
    [client],
  );

  const bundleProjects = useCallback(
    async (
      input: BundleProjectsInput_Deserialize,
    ): Promise<MultiProjectBundleReportDto_Serialize> => {
      const ext = client as ExtendedStudioClient;
      if (!ext.bundleProjects) {
        throw new Error(
          "複数案の重複排除バンドルはデスクトップアプリ（Tauri）実行時のみ利用できます。",
        );
      }
      return ext.bundleProjects(input);
    },
    [client],
  );

  const extractBundleProject = useCallback(
    async (
      input: ExtractBundleProjectInput,
    ): Promise<ExtractedBundleProjectReportDto_Serialize> => {
      const ext = client as ExtendedStudioClient;
      if (!ext.extractBundleProject) {
        throw new Error(
          "バンドルからの個別案件取り出しはデスクトップアプリ（Tauri）実行時のみ利用できます。",
        );
      }
      return ext.extractBundleProject(input);
    },
    [client],
  );

  const pickMultipleProjectFiles = useCallback(async (): Promise<string[]> => {
    if (client.mode !== "tauri") return [];
    return client.pickMultipleFilePaths({
      title: "まとめる作品ファイル (.sht) を選択",
      filters: [{ name: "Shitateya Project", extensions: ["sht", "json"] }],
      dialogKind: "project_open",
    });
  }, [client]);

  const exportPhotoPsd = useCallback(
    async (outputName: string): Promise<ExportPsdResultDto | null> => {
      if (!project) return null;
      photoProActions.setExportDiagnostic(null);
      try {
        setLastError(null);
        const result = await executePhotoPsdExport(client, project.id, outputName);
        if (result) {
          setStatusMessage(`PSD 書き出し完了: ${result.outputPath}`);
          setLastExportSummary(
            `${result.outputPath} (${result.width}×${result.height} · PSD · ${result.layerCount} レイヤー · ${Math.round(result.byteSize / 1024)} KB)`,
          );
        }
        return result;
      } catch (err) {
        const diagnostic = classifyPhotoError(err, "export");
        photoProActions.setExportDiagnostic(diagnostic);
        const detailedMessage = `${diagnostic.title} — ${diagnostic.reason} ${diagnostic.remediation}`;
        setLastError(detailedMessage);
        setStatusMessage(diagnostic.title);
        return null;
      }
    },
    [client, project],
  );

  // Timeline actions
  const togglePlayback = useCallback(() => {
    setIsPlaying((prev) => !prev);
  }, []);

  const stepFrames = useCallback(
    (delta: number) => {
      if (!timeline) return;
      setIsPlaying(false);
      const maxMs = Math.max(1000, timeline.totalDurationMs);
      setPlayheadMs((prev) => stepTimecodeByFrames(prev, delta, timeline.fps, maxMs));
    },
    [timeline],
  );

  const selectClip = useCallback((trackId: string, clipId: string) => {
    setSelectedTrackId(trackId);
    setSelectedClipId(clipId);
  }, []);

  const clearClipSelection = useCallback(() => {
    setSelectedClipId(null);
  }, []);

  const appendMediaClipsToTimeline = useCallback(
    async (
      assetIds: string[],
      placementMode: ClipPlacementModeDto,
      options?: { trackId?: string | null; startMs?: number | null },
    ) => {
      if (!project || !timeline || assetIds.length === 0) return;

      const selectedAssets = assetIds
        .map((id) => project.mediaPool.find((asset) => asset.id === id))
        .filter((asset): asset is MediaAssetDto_Serialize => Boolean(asset));
      if (selectedAssets.length === 0) return;

      const visualAssets = selectedAssets.filter((asset) => asset.kind !== "audio");
      const audioAssets = selectedAssets.filter((asset) => asset.kind === "audio");

      let latestTimeline = timeline;
      const startMs =
        options?.startMs !== undefined
          ? options.startMs
          : placementMode === "overlay"
            ? Math.round(playheadMs)
            : null;

      if (visualAssets.length > 0) {
        const videoTracks = latestTimeline.tracks.filter((t) => t.kind === "video");
        const defaultVideoTrack =
          placementMode === "overlay"
            ? (videoTracks.find((t) => t.id === "v2")?.id ??
              videoTracks[1]?.id ??
              videoTracks[0]?.id ??
              "v1")
            : (videoTracks.find((t) => t.id === "v1")?.id ?? videoTracks[0]?.id ?? "v1");
        const updated = await runAction(
          () =>
            client.appendMediaClips({
              projectId: project.id,
              trackId: options?.trackId ?? defaultVideoTrack,
              items: visualAssets.map((asset) => ({
                assetId: asset.id,
                sourcePath: asset.path,
                name: asset.name,
                durationMs: asset.durationMs ?? 5000,
              })),
              placementMode,
              startMs,
              defaultImageDurationMs: 5000,
            }),
          placementMode === "overlay"
            ? `${visualAssets.length} 件を上位トラックへ重ねて追加`
            : `${visualAssets.length} 件をタイムラインへ順番に追加（重なりなし）`,
        );
        if (updated) latestTimeline = updated;
      }

      if (audioAssets.length > 0) {
        const audioTrack =
          latestTimeline.tracks.find((t) => t.kind === "audio_bgm")?.id ??
          latestTimeline.tracks.find((t) => t.kind === "audio_ambient" || t.kind === "audio_sfx")
            ?.id ??
          "a_bgm";
        const updated = await runAction(
          () =>
            client.appendMediaClips({
              projectId: project.id,
              trackId: options?.trackId ?? audioTrack,
              items: audioAssets.map((asset) => ({
                assetId: asset.id,
                sourcePath: asset.path,
                name: asset.name,
                durationMs: asset.durationMs ?? 10000,
              })),
              placementMode,
              startMs,
              defaultImageDurationMs: 5000,
            }),
          `${audioAssets.length} 件の音声をタイムラインへ追加`,
        );
        if (updated) latestTimeline = updated;
      }

      if (latestTimeline !== timeline) {
        setTimeline(latestTimeline);
        setIsDirty(true);
        // Select the most recently placed clip
        for (let i = latestTimeline.tracks.length - 1; i >= 0; i -= 1) {
          const track = latestTimeline.tracks[i];
          if (track.clips.length > 0) {
            const lastClip = track.clips[track.clips.length - 1];
            setSelectedTrackId(track.id);
            setSelectedClipId(lastClip.id);
            break;
          }
        }
      }
    },
    [client, playheadMs, project, runAction, timeline],
  );

  const addMediaItemToTimeline = useCallback(
    async (item: MediaPoolItem, placementMode: ClipPlacementModeDto = "append") => {
      if (!project || !timeline) return;
      if (item.kind === "transition" && item.transitionKind) {
        if (selectedTrackId && selectedClipId) {
          const updated = await runAction(
            () =>
              client.setClipTransition({
                projectId: project.id,
                trackId: selectedTrackId,
                clipId: selectedClipId,
                transition: {
                  kind: item.transitionKind ?? "cross_dissolve",
                  durationMs: item.durationMs,
                },
              }),
            `トランジション適用: ${item.name}`,
          );
          if (updated) {
            setTimeline(updated);
            setIsDirty(true);
          }
        } else {
          setStatusMessage("トランジションを適用するクリップを先に選択してください");
        }
        return;
      }

      const matchingAsset = project.mediaPool.find((asset) => asset.id === item.id);
      if (matchingAsset) {
        await appendMediaClipsToTimeline([matchingAsset.id], placementMode);
        return;
      }

      const targetTrack =
        timeline.tracks.find((t) => t.kind === item.suggestedTrackKind) ?? timeline.tracks[0];
      if (!targetTrack) return;

      const clipId = `clip_${Date.now().toString(36)}`;
      const updated = await runAction(
        () =>
          client.addTimelineClip({
            projectId: project.id,
            trackId: targetTrack.id,
            placementMode,
            clip: {
              id: clipId,
              name: item.name,
              sourcePath: item.sourcePath,
              startMs: placementMode === "overlay" ? Math.round(playheadMs) : 0,
              durationMs: item.durationMs,
              sourceInMs: 0,
              transform: { ...DEFAULT_CLIP_TRANSFORM },
              adjustment: { ...ZERO_CLIP_ADJUSTMENT },
              transitionIn: null,
              keyframes: [],
              effects: [],
              volumeDb: 0,
              muted: false,
            },
          }),
        `${targetTrack.name} へ追加: ${item.name}`,
      );
      if (updated) {
        setTimeline(updated);
        setSelectedTrackId(targetTrack.id);
        setSelectedClipId(clipId);
        setIsDirty(true);
      }
    },
    [
      appendMediaClipsToTimeline,
      client,
      playheadMs,
      project,
      runAction,
      selectedClipId,
      selectedTrackId,
      timeline,
    ],
  );

  const dropMediaAssetToTimeline = useCallback(
    async (params: {
      assetId: string;
      kind: MediaAssetKind | MediaAssetKindDto | "subtitle";
      name: string;
      durationMs: number;
      sourcePath?: string;
      trackId: string;
      startMs: number;
    }): Promise<TimelineClipDto_Serialize | null> => {
      if (!project || !timeline) return null;
      const result = await runAction(() =>
        executeDropMediaAssetOnClient({
          client,
          project,
          timeline,
          ...params,
        }),
      );
      if (!result) return null;
      setTimeline(result.timeline);
      setSelectedTrackId(result.trackId);
      setSelectedClipId(result.placedClip.id);
      setIsDirty(true);
      setStatusMessage(
        `${result.trackName} (${formatRulerLabel(result.placedClip.startMs)}) へ配置: ${result.placedClip.name}`,
      );
      return result.placedClip;
    },
    [client, project, runAction, timeline],
  );

  const dropOsFilesToTimeline = useCallback(
    async (
      files: FileList | File[],
      preferredTrackId: string,
      startMs: number,
    ): Promise<number> => {
      if (!project || !timeline) return 0;
      const list = Array.from(files);
      if (list.length === 0) return 0;

      const fileEntries: { name: string; type?: string; path: string }[] = [];
      for (const file of list) {
        const virtualPath = `local://${file.name}`;
        fileEntries.push({ name: file.name, type: file.type, path: virtualPath });
        if (file.type.startsWith("image/") && typeof FileReader !== "undefined") {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") {
              registerBrowserImage(virtualPath, reader.result);
            }
          };
          reader.readAsDataURL(file);
        } else if (
          (file.type.startsWith("audio/") || file.type.startsWith("video/")) &&
          typeof URL !== "undefined" &&
          typeof URL.createObjectURL === "function"
        ) {
          registerBrowserMediaBlobUrl(virtualPath, URL.createObjectURL(file));
        }
      }

      const result = await runAction(() =>
        executeDropOsFilesOnClient({
          client,
          project,
          timeline,
          files: fileEntries,
          preferredTrackId,
          startMs,
        }),
      );
      if (!result) return 0;

      setProject(result.project);
      setTimeline(result.timeline);
      setIsDirty(true);

      const lastPlacement = result.placements[result.placements.length - 1];
      if (lastPlacement) {
        setSelectedTrackId(lastPlacement.trackId);
        setSelectedClipId(lastPlacement.clip.id);
      }

      const autoRoutedPlacements = result.placements.filter((item) => item.autoRouted);
      if (result.placements.length === 1) {
        const only = result.placements[0];
        const summary = only.autoRouted
          ? `トラック種別に合わせて ${only.trackName} (${formatRulerLabel(only.clip.startMs)}) へ自動配置しました: ${only.clip.name}`
          : `${only.trackName} (${formatRulerLabel(only.clip.startMs)}) へ直接配置しました: ${only.clip.name}`;
        setStatusMessage(summary);
        recoveryStoreActions.pushToast({
          severity: only.autoRouted ? "info" : "success",
          title: only.autoRouted
            ? "対応トラックへ自動振り分けして配置しました"
            : "OSファイルをタイムラインへ配置しました",
          message: `${only.clip.name} → ${only.trackName} (${formatRulerLabel(only.clip.startMs)})`,
          autoDismissMs: 3600,
        });
      } else if (result.placements.length > 1) {
        const autoNote =
          autoRoutedPlacements.length > 0
            ? `（うち ${autoRoutedPlacements.length} 件を対応トラックへ自動振り分け）`
            : "";
        setStatusMessage(
          `${result.placements.length} 件のファイルをタイムラインへ配置しました${autoNote}`,
        );
        recoveryStoreActions.pushToast({
          severity: autoRoutedPlacements.length > 0 ? "info" : "success",
          title: `${result.placements.length} 件のファイルを配置しました`,
          message: `メディアプール取り込み＋配置完了${autoNote}`,
          autoDismissMs: 3600,
        });
      }
      return result.placements.length;
    },
    [client, project, registerBrowserImage, runAction, timeline],
  );

  const commitMulticamClips = useCallback(
    async (
      clips: readonly CompiledMulticamTimelineClip[],
      options?: { readonly trackId?: string | null },
    ): Promise<number> => {
      if (!project || !timeline || clips.length === 0) return 0;
      const result = await runAction(
        () =>
          commitCompiledMulticamClipsToClient({
            client,
            project,
            timeline,
            clips,
            targetTrackId: options?.trackId ?? selectedTrackId,
          }),
        `マルチカム ${clips.length} クリップをタイムラインへ確定配置しました`,
      );
      if (!result) return 0;
      setTimeline(result.timeline);
      setIsDirty(true);
      const lastClipId = result.placedClipIds[result.placedClipIds.length - 1] ?? null;
      if (lastClipId) {
        setSelectedTrackId(result.trackId);
        setSelectedClipId(lastClipId);
      }
      return result.placedClipIds.length;
    },
    [client, project, runAction, selectedTrackId, timeline],
  );

  const applyThreePointEdit = useCallback(
    async (
      mode: ThreePointEditMode,
      source: ThreePointEditSource,
      options?: { readonly trackId?: string | null; readonly playheadMs?: number },
    ): Promise<ApplyThreePointEditResult | null> => {
      if (!project || !timeline) return null;
      const targetPlayheadMs = options?.playheadMs ?? playheadMs;
      const actionLabel =
        mode === "insert" ? `割り込み挿入: ${source.assetName}` : `上書き配置: ${source.assetName}`;
      const result = await runAction(
        () =>
          executeThreePointEditOnClient({
            client,
            project,
            timeline,
            mode,
            playheadMs: targetPlayheadMs,
            source,
            targetTrackId: options?.trackId ?? selectedTrackId,
          }),
        actionLabel,
      );
      if (!result) return null;
      setTimeline(result.timeline);
      setIsDirty(true);
      setSelectedTrackId(result.trackId);
      setSelectedClipId(result.placedClipId);
      setPlayheadMs(result.endMs);
      return result;
    },
    [client, playheadMs, project, runAction, selectedTrackId, timeline],
  );

  const applySilenceRippleCut = useCallback(
    async (
      trackId: string,
      clipId: string,
      speechSegments: readonly SpeechSegment[],
    ): Promise<ApplySilenceRippleCutResult | null> => {
      if (!project || !timeline) return null;
      const result = await runAction(
        () =>
          executeSilenceRippleCutOnClient({
            client,
            project,
            timeline,
            trackId,
            clipId,
            speechSegments,
          }),
        "無音区間を一括カットしました",
      );
      if (!result) return null;
      setTimeline(result.timeline);
      setIsDirty(true);
      setSelectedTrackId(result.trackId);
      setSelectedClipId(result.replacementClipIds[0] ?? null);
      const savedSec = (result.totalSavedMs / 1000).toFixed(1);
      setStatusMessage(
        `無音区間を一括カットしました（-${savedSec}秒・${result.replacementClipIds.length}クリップ）`,
      );
      return result;
    },
    [client, project, runAction, timeline],
  );

  const applyTextBasedTimelineEdit = useCallback(
    async (input: ApplyTextBasedTimelineEditInput): Promise<ApplyTextBasedTimelineEditResult> => {
      if (!project || !timeline) {
        return {
          ok: false,
          rolledBack: true,
          error: "プロジェクトまたはタイムラインが開かれていません",
        };
      }
      const result = await executeTextBasedTimelineEditOnClient({
        client,
        projectId: project.id,
        input,
      });
      if (result.ok) {
        setTimeline(result.timeline);
        setIsDirty(true);
        setStatusMessage(input.summary);
      } else if (!result.rolledBack) {
        setLastError(result.error);
      } else {
        if (result.timeline) {
          setTimeline(result.timeline);
        }
        setStatusMessage(`ロールバックしました: ${result.error}`);
      }
      return result;
    },
    [client, project, timeline],
  );

  const applyBatchSceneSplits = useCallback(
    async (
      trackId: string,
      clipId: string,
      cuts: readonly Pick<DetectedSceneCut, "offsetMs" | "enabled">[],
    ): Promise<ApplyBatchSceneSplitsResult | null> => {
      if (!project || !timeline) return null;
      const result = await runAction(
        () =>
          executeBatchSceneSplitsOnClient({
            client,
            project,
            timeline,
            trackId,
            clipId,
            cuts,
          }),
        "シーン切替で一括分割しました",
      );
      if (!result) return null;
      setTimeline(result.timeline);
      setIsDirty(true);
      setSelectedTrackId(result.trackId);
      setSelectedClipId(clipId);
      setStatusMessage(
        `シーン切替を ${result.splitCount} か所で一括分割しました（全 ${result.resultingClipCount} クリップ）`,
      );
      return result;
    },
    [client, project, runAction, timeline],
  );

  const addTrack = useCallback(
    async (kind: TrackKindDto) => {
      if (!project || !timeline) return;
      const sameKindCount = timeline.tracks.filter((t) => t.kind === kind).length;
      const nextNum = sameKindCount + 1;
      const id =
        kind === "video"
          ? `v${nextNum}_${Date.now().toString(36).slice(-2)}`
          : kind === "subtitle"
            ? `sub_${nextNum}`
            : `${kind}_${nextNum}`;
      const name =
        kind === "video"
          ? `V${nextNum} オーバーレイ`
          : kind === "subtitle"
            ? `S${nextNum} 字幕`
            : kind === "audio_bgm"
              ? `A${nextNum} BGM`
              : kind === "audio_ambient"
                ? `A${nextNum} 現場音・声`
                : `A${nextNum} 効果音`;
      const updated = await runAction(
        () => client.addTimelineTrack({ projectId: project.id, id, name, kind }),
        `トラック追加: ${name}`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, timeline],
  );

  const toggleTrackMute = useCallback(
    (trackId: string) => {
      if (!project || !timeline) return;
      const track = timeline.tracks.find((item) => item.id === trackId);
      if (!track) return;
      const nextMuted = !track.muted;
      void runAction(
        () =>
          client.setTrackState({
            projectId: project.id,
            trackId,
            muted: nextMuted,
          }),
        `${track.name}: ${nextMuted ? "ミュート" : "ミュート解除"}`,
      ).then((updated) => {
        if (updated) {
          setTimeline(updated);
          setIsDirty(true);
        }
      });
    },
    [client, project, runAction, timeline],
  );

  const toggleTrackSolo = useCallback(
    (trackId: string) => {
      if (!project || !timeline) return;
      const track = timeline.tracks.find((item) => item.id === trackId);
      if (!track) return;
      const nextSolo = !track.solo;
      void runAction(
        () =>
          client.setTrackState({
            projectId: project.id,
            trackId,
            solo: nextSolo,
          }),
        `${track.name}: ${nextSolo ? "ソロ ON" : "ソロ OFF"}`,
      ).then((updated) => {
        if (updated) {
          setTimeline(updated);
          setIsDirty(true);
        }
      });
    },
    [client, project, runAction, timeline],
  );

  const toggleTrackVisible = useCallback(
    async (trackId: string) => {
      if (!project || !timeline) return;
      const track = timeline.tracks.find((item) => item.id === trackId);
      if (!track) return;
      const nextVisible = !track.visible;
      const updated = await runAction(
        () =>
          client.setTrackState({
            projectId: project.id,
            trackId,
            visible: nextVisible,
          }),
        `${track.name}: ${nextVisible ? "表示" : "非表示"}`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, timeline],
  );

  const moveTimelineClip = useCallback(
    async (
      fromTrackId: string,
      clipId: string,
      toTrackId: string,
      targetStartMs: number,
      targetStartFrame?: number | null,
    ) => {
      if (!project) return;
      const updated = await runAction(
        () =>
          client.moveTimelineClip({
            projectId: project.id,
            fromTrackId,
            clipId,
            toTrackId,
            targetStartMs: Math.max(0, Math.round(targetStartMs)),
            targetStartFrame:
              targetStartFrame !== undefined && targetStartFrame !== null
                ? Math.max(0, Math.floor(targetStartFrame))
                : undefined,
          }),
        "クリップを移動しました",
      );
      if (updated) {
        setTimeline(updated);
        setSelectedTrackId(toTrackId);
        setSelectedClipId(clipId);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const trimTimelineClip = useCallback(
    async (
      trackId: string,
      clipId: string,
      patch: {
        startMs?: number | null;
        durationMs?: number | null;
        sourceInMs?: number | null;
        startFrame?: number | null;
        durationFrames?: number | null;
        sourceInFrame?: number | null;
      },
    ) => {
      if (!project) return;
      const hasFramePatch =
        patch.startFrame !== undefined ||
        patch.durationFrames !== undefined ||
        patch.sourceInFrame !== undefined;
      const updated = await runAction(
        () =>
          client.trimTimelineClip({
            projectId: project.id,
            trackId,
            clipId,
            startMs:
              patch.startMs !== undefined && patch.startMs !== null
                ? Math.max(0, Math.round(patch.startMs))
                : null,
            durationMs:
              patch.durationMs !== undefined && patch.durationMs !== null
                ? Math.max(hasFramePatch ? 1 : 100, Math.round(patch.durationMs))
                : null,
            sourceInMs:
              patch.sourceInMs !== undefined && patch.sourceInMs !== null
                ? Math.max(0, Math.round(patch.sourceInMs))
                : null,
            startFrame:
              patch.startFrame !== undefined && patch.startFrame !== null
                ? Math.max(0, Math.floor(patch.startFrame))
                : undefined,
            durationFrames:
              patch.durationFrames !== undefined && patch.durationFrames !== null
                ? Math.max(1, Math.floor(patch.durationFrames))
                : undefined,
            sourceInFrame:
              patch.sourceInFrame !== undefined && patch.sourceInFrame !== null
                ? Math.max(0, Math.floor(patch.sourceInFrame))
                : undefined,
          }),
        "クリップをトリムしました",
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const splitTimelineClipWithId = useCallback(
    async (trackId: string, clipId: string, splitAtMs: number): Promise<string | null> => {
      if (!project) return null;
      const result = await runAction(
        () =>
          client.splitTimelineClip({
            projectId: project.id,
            trackId,
            clipId,
            splitAtMs: Math.round(splitAtMs),
          }),
        "クリップを分割しました",
      );
      if (result) {
        setTimeline(result.timeline);
        setSelectedTrackId(trackId);
        setSelectedClipId(result.rightClipId);
        setIsDirty(true);
        return result.rightClipId;
      }
      return null;
    },
    [client, project, runAction],
  );

  const splitTimelineClip = useCallback(
    async (trackId: string, clipId: string, splitAtMs: number) => {
      await splitTimelineClipWithId(trackId, clipId, splitAtMs);
    },
    [splitTimelineClipWithId],
  );

  const splitClipAtPlayhead = useCallback(async () => {
    if (!timeline) return;
    const targetMs = Math.round(playheadMs);

    // Prefer selected clip if playhead is strictly inside it
    if (selectedTrackId && selectedClipId) {
      const selTrack = timeline.tracks.find((t) => t.id === selectedTrackId);
      const selClip = selTrack?.clips.find((c) => c.id === selectedClipId);
      if (
        selClip &&
        targetMs > selClip.startMs &&
        targetMs < selClip.startMs + selClip.durationMs
      ) {
        await splitTimelineClip(selectedTrackId, selectedClipId, targetMs);
        return;
      }
    }

    // Otherwise find first visible track with a clip spanning playheadMs
    for (const track of timeline.tracks) {
      if (track.kind === "subtitle") continue;
      const hit = track.clips.find(
        (clip) => targetMs > clip.startMs && targetMs < clip.startMs + clip.durationMs,
      );
      if (hit) {
        await splitTimelineClip(track.id, hit.id, targetMs);
        return;
      }
    }
    setStatusMessage("プレイヘッド位置に分割可能なクリップがありません");
  }, [playheadMs, selectedClipId, selectedTrackId, splitTimelineClip, timeline]);

  const removeTimelineClip = useCallback(
    async (trackId: string, clipId: string) => {
      if (!project) return;
      const updated = await runAction(
        () =>
          client.removeTimelineClip({
            projectId: project.id,
            trackId,
            clipId,
          }),
        "クリップを削除しました",
      );
      if (updated) {
        setTimeline(updated);
        if (selectedClipId === clipId) {
          setSelectedClipId(null);
        }
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId],
  );

  const removeSelectedTimelineClip = useCallback(async () => {
    if (!selectedTrackId || !selectedClipId) return;
    await removeTimelineClip(selectedTrackId, selectedClipId);
  }, [removeTimelineClip, selectedClipId, selectedTrackId]);

  const createCompoundClip = useCallback(
    async (
      selections: readonly { trackId: string; clipId: string }[],
      options?: { compoundId?: string; name?: string },
    ) => {
      if (!project || selections.length === 0) return null;
      const fn = (client as ExtendedStudioClient).createCompoundClip;
      if (!fn) return null;
      const result = await runAction(
        () =>
          fn({
            projectId: project.id,
            ...(options?.compoundId ? { compoundId: options.compoundId } : {}),
            ...(options?.name ? { name: options.name } : {}),
            selections: selections.map((sel) => ({
              trackId: sel.trackId,
              clipId: sel.clipId,
            })),
          }),
        `複合クリップを作成しました (${selections.length} クリップ)`,
      );
      if (result) {
        setTimeline(result.timeline);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return result;
      }
      return null;
    },
    [client, project, runAction],
  );

  const updateCompoundNestedClip = useCallback(
    async (
      compoundId: string,
      trackId: string,
      clipId: string,
      patch: Omit<
        UpdateCompoundNestedClipInput_Deserialize,
        "projectId" | "compoundId" | "trackId" | "clipId"
      >,
    ) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).updateCompoundNestedClip;
      if (!fn) return null;
      const updated = await runAction(
        () =>
          fn({
            projectId: project.id,
            compoundId,
            trackId,
            clipId,
            ...patch,
          }),
        "複合クリップ内のクリップを更新しました",
      );
      if (updated) {
        setTimeline(updated);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return updated;
      }
      return null;
    },
    [client, project, runAction],
  );

  const decomposeCompoundClip = useCallback(
    async (trackId: string, clipId: string) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).decomposeCompoundClip;
      if (!fn) return null;
      const result = await runAction(
        () =>
          fn({
            projectId: project.id,
            trackId,
            clipId,
          }),
        "複合クリップを展開（分解）しました",
      );
      if (result) {
        setTimeline(result.timeline);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return result;
      }
      return null;
    },
    [client, project, runAction],
  );

  const placeCompoundClipReference = useCallback(
    async (
      compoundId: string,
      targetTrackId: string,
      startMs: number,
      options?: {
        clipId?: string;
        name?: string;
        usageLabel?: string;
        episodeLabel?: string;
        sceneSettingRefs?: ClipSceneSettingRefsDto_Deserialize;
      },
    ) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).placeCompoundClipReference;
      if (!fn) return null;
      const result = await runAction(
        () =>
          fn({
            projectId: project.id,
            compoundId,
            targetTrackId,
            startMs: Math.max(0, Math.round(startMs)),
            ...(options?.clipId ? { clipId: options.clipId } : {}),
            ...(options?.name ? { name: options.name } : {}),
            ...(options?.usageLabel ? { usageLabel: options.usageLabel } : {}),
            ...(options?.episodeLabel ? { episodeLabel: options.episodeLabel } : {}),
            ...(options?.sceneSettingRefs ? { sceneSettingRefs: options.sceneSettingRefs } : {}),
          }),
        "同じ場面を共有参照（連動）として配置しました",
      );
      if (result) {
        setTimeline(result.timeline);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return result;
      }
      return null;
    },
    [client, project, runAction],
  );

  const duplicateCompoundClipIndependent = useCallback(
    async (
      sourceCompoundId: string,
      targetTrackId: string,
      startMs: number,
      options?: {
        sourceClipId?: string;
        newCompoundId?: string;
        newClipId?: string;
        name?: string;
        usageLabel?: string;
        episodeLabel?: string;
        sceneSettingRefsOverride?: ClipSceneSettingRefsDto_Deserialize;
      },
    ) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).duplicateCompoundClipIndependent;
      if (!fn) return null;
      const result = await runAction(
        () =>
          fn({
            projectId: project.id,
            sourceCompoundId,
            targetTrackId,
            startMs: Math.max(0, Math.round(startMs)),
            ...(options?.sourceClipId ? { sourceClipId: options.sourceClipId } : {}),
            ...(options?.newCompoundId ? { newCompoundId: options.newCompoundId } : {}),
            ...(options?.newClipId ? { newClipId: options.newClipId } : {}),
            ...(options?.name ? { name: options.name } : {}),
            ...(options?.usageLabel ? { usageLabel: options.usageLabel } : {}),
            ...(options?.episodeLabel ? { episodeLabel: options.episodeLabel } : {}),
            ...(options?.sceneSettingRefsOverride
              ? { sceneSettingRefsOverride: options.sceneSettingRefsOverride }
              : {}),
          }),
        "独立した写し（個別編集用）を作成して配置しました",
      );
      if (result) {
        setTimeline(result.timeline);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return result;
      }
      return null;
    },
    [client, project, runAction],
  );

  const unlinkCompoundClipInstance = useCallback(
    async (trackId: string, clipId: string, newName?: string) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).unlinkCompoundClipInstance;
      if (!fn) return null;
      const result = await runAction(
        () =>
          fn({
            projectId: project.id,
            trackId,
            clipId,
            ...(newName ? { newName } : {}),
          }),
        "この箇所の連動を解除して独立化しました",
      );
      if (result) {
        setTimeline(result.timeline);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return result;
      }
      return null;
    },
    [client, project, runAction],
  );

  const upsertCompoundNestedSubtitleCue = useCallback(
    async (compoundId: string, trackId: string, cue: SubtitleCueDto) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).upsertCompoundNestedSubtitleCue;
      if (!fn) return null;
      const updated = await runAction(
        () =>
          fn({
            projectId: project.id,
            compoundId,
            trackId,
            cue,
          }),
        "複合クリップ内の字幕を更新しました",
      );
      if (updated) {
        setTimeline(updated);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return updated;
      }
      return null;
    },
    [client, project, runAction],
  );

  const setCompoundInstanceMetadata = useCallback(
    async (clipId: string, meta: { usageLabel?: string; episodeLabel?: string } | null) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).setCompoundInstanceMetadata;
      if (!fn) return null;
      const updated = await runAction(
        () =>
          fn({
            projectId: project.id,
            clipId,
            meta,
          }),
        "配置箇所ラベルを更新しました",
      );
      if (updated) {
        setTimeline(updated);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return updated;
      }
      return null;
    },
    [client, project, runAction],
  );

  const setClipSceneSettings = useCallback(
    async (clipId: string, sceneSettingRefs: ClipSceneSettingRefsDto_Deserialize | null) => {
      if (!project) return null;
      const fn = (client as ExtendedStudioClient).setClipSceneSettings;
      if (!fn) return null;
      const updated = await runAction(
        () =>
          fn({
            projectId: project.id,
            clipId,
            sceneSettingRefs,
          }),
        "カットの人物・場所・衣装設定を更新しました",
      );
      if (updated) {
        setTimeline(updated);
        const refreshedProject = await client.getProject(project.id).catch(() => null);
        if (refreshedProject) setProject(refreshedProject);
        setIsDirty(true);
        return updated;
      }
      return null;
    },
    [client, project, runAction],
  );

  const updateSelectedClipTransform = useCallback(
    async (next: ClipTransformDto) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(() =>
        client.updateClipTransform({
          projectId: project.id,
          trackId: selectedTrackId,
          clipId: selectedClipId,
          transform: next,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const updateSelectedClipAdjustment = useCallback(
    async (next: ClipColorAdjustmentDto) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(() =>
        client.updateClipAdjustment({
          projectId: project.id,
          trackId: selectedTrackId,
          clipId: selectedClipId,
          adjustment: next,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const updateClipAdjustment = useCallback(
    async (trackId: string, clipId: string, next: ClipColorAdjustmentDto) => {
      if (!project) return;
      const updated = await runAction(() =>
        client.updateClipAdjustment({
          projectId: project.id,
          trackId,
          clipId,
          adjustment: next,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const batchUpdateClipAdjustments = useCallback(
    async (
      patches: readonly {
        trackId: string;
        clipId: string;
        adjustment: ClipColorAdjustmentDto;
      }[],
    ) => {
      if (!project || patches.length === 0) return;
      const updated = await runAction(async () => {
        let latest: TimelineSnapshotDto_Serialize | null = null;
        for (const patch of patches) {
          latest = await client.updateClipAdjustment({
            projectId: project.id,
            trackId: patch.trackId,
            clipId: patch.clipId,
            adjustment: patch.adjustment,
          });
        }
        return latest;
      });
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setClipTransitionForTarget = useCallback(
    async (trackId: string, clipId: string, transition: TransitionSpecDto | null) => {
      if (!project) return;
      const updated = await runAction(() =>
        client.setClipTransition({
          projectId: project.id,
          trackId,
          clipId,
          transition,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setSelectedTrackId(trackId);
        setSelectedClipId(clipId);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setSelectedClipTransition = useCallback(
    async (transition: TransitionSpecDto | null) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(() =>
        client.setClipTransition({
          projectId: project.id,
          trackId: selectedTrackId,
          clipId: selectedClipId,
          transition,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const setClipBlendMode = useCallback(
    async (clipId: string, blendMode: TimelineBlendModeDto) => {
      if (!project) return;
      const setClipBlendModeFn = (client as ExtendedStudioClient).setClipBlendMode;
      if (!setClipBlendModeFn) return;
      const updated = await runAction(
        () =>
          setClipBlendModeFn({
            projectId: project.id,
            clipId,
            blendMode,
          }),
        `合成モード変更: ${blendMode}`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setClipAnchor = useCallback(
    async (
      clipId: string,
      anchorX: number,
      anchorY: number,
      options?: { readonly preserveVisualPosition?: boolean; readonly atTimeMs?: number },
    ): Promise<string | null> => {
      if (!project) return "プロジェクトが開かれていません";
      const fn = (client as ExtendedStudioClient).setClipAnchor;
      if (!fn) return null;
      try {
        const updated = await fn({
          projectId: project.id,
          clipId,
          anchorX,
          anchorY,
          preserveVisualPosition: options?.preserveVisualPosition ?? false,
          atTimeMs: options?.atTimeMs ?? playheadMs,
        });
        setTimeline(updated);
        setProject((prev) => (prev ? { ...prev, canUndo: true, canRedo: false } : prev));
        setIsDirty(true);
        setStatusMessage(`支点を変更 (${anchorX.toFixed(2)}, ${anchorY.toFixed(2)})`);
        return null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLastError(msg);
        return msg;
      }
    },
    [client, playheadMs, project],
  );

  const setClipParent = useCallback(
    async (
      clipId: string,
      parentClipId: string | null,
      options?: { readonly preserveVisualPose?: boolean; readonly atTimeMs?: number },
    ): Promise<string | null> => {
      if (!project) return "プロジェクトが開かれていません";
      const fn = (client as ExtendedStudioClient).setClipParent;
      if (!fn) return null;
      try {
        const updated = await fn({
          projectId: project.id,
          clipId,
          parentClipId,
          preserveVisualPose: options?.preserveVisualPose ?? true,
          atTimeMs: options?.atTimeMs ?? playheadMs,
        });
        setTimeline(updated);
        setProject((prev) => (prev ? { ...prev, canUndo: true, canRedo: false } : prev));
        setIsDirty(true);
        setStatusMessage(
          parentClipId ? "親子連動を設定しました" : "親子連動を解除しました（姿勢保持）",
        );
        return null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLastError(msg);
        return msg;
      }
    },
    [client, playheadMs, project],
  );

  const syncClipAdvancedColor = useCallback(
    async (clipId: string) => {
      if (!project) return;
      const setAdvancedFn = (client as ExtendedStudioClient).setClipAdvancedColor;
      if (!setAdvancedFn) return;
      const advancedColor = buildClipAdvancedColorDtoFromStores(project.id, clipId);
      const updated = await runAction(() =>
        setAdvancedFn({
          projectId: project.id,
          clipId,
          advancedColor,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setClipKeyer = useCallback(
    async (clipId: string, config: KeyerConfig | null, bypassed = false) => {
      if (!project) return;
      const setKeyerFn = (client as ExtendedStudioClient).setClipKeyer;
      if (!setKeyerFn) return;
      const keyer = config ? clipKeyerSpecToDto(config, bypassed) : null;
      const updated = await runAction(
        () =>
          setKeyerFn({
            projectId: project.id,
            clipId,
            keyer,
          }),
        config ? `キーヤー更新 (${config.mode === "chroma" ? "Chroma" : "Luma"})` : "キーヤー解除",
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setClipMotionTracking = useCallback(
    async (clipId: string, motionTracking: ClipMotionTrackingSpecDto_Deserialize | null) => {
      if (!project) return;
      const setMtFn = (client as ExtendedStudioClient).setClipMotionTracking;
      if (!setMtFn) return;
      const updated = await runAction(
        () =>
          setMtFn({
            projectId: project.id,
            clipId,
            motionTracking,
          }),
        motionTracking ? "トラッキング / 手ブレ補正を更新" : "トラッキング / 手ブレ補正を解除",
      );
      if (updated) {
        setTimeline(updated);
        hydrateAdvancedEffectsFromTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const analyzeClipStabilization = useCallback(
    async (
      clipId: string,
      options?: Omit<AnalyzeClipStabilizationInput_Deserialize, "projectId" | "clipId">,
    ): Promise<TimelineSnapshotDto_Serialize | null> => {
      if (!project) return null;
      const analyzeFn = (client as ExtendedStudioClient).analyzeClipStabilization;
      if (!analyzeFn) return null;
      const updated = await runAction(
        () =>
          analyzeFn({
            projectId: project.id,
            clipId,
            ...(options ?? {}),
          }),
        "実映像の手ブレ補正を解析",
      );
      if (updated) {
        setTimeline(updated);
        hydrateAdvancedEffectsFromTimeline(updated);
        setIsDirty(true);
        return updated;
      }
      return null;
    },
    [client, project, runAction],
  );

  const analyzeClipMotionTrack = useCallback(
    async (
      clipId: string,
      options: Omit<AnalyzeClipMotionTrackInput_Deserialize, "projectId" | "clipId">,
    ): Promise<TimelineSnapshotDto_Serialize | null> => {
      if (!project) return null;
      const analyzeFn = (client as ExtendedStudioClient).analyzeClipMotionTrack;
      if (!analyzeFn) return null;
      const updated = await runAction(
        () =>
          analyzeFn({
            projectId: project.id,
            clipId,
            ...options,
          }),
        "実映像の被写体追従を解析",
      );
      if (updated) {
        setTimeline(updated);
        hydrateAdvancedEffectsFromTimeline(updated);
        setIsDirty(true);
        return updated;
      }
      return null;
    },
    [client, project, runAction],
  );

  const upsertCustomLut = useCallback(
    async (lut: ParsedLut) => {
      if (!project) return;
      const upsertLutFn = (client as ExtendedStudioClient).upsertCustomLut;
      if (!upsertLutFn) return;
      const updated = await runAction(() =>
        upsertLutFn({
          projectId: project.id,
          entry: buildCustomLutEntryDto(lut),
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const deleteCustomLut = useCallback(
    async (lutId: string) => {
      if (!project) return;
      const deleteLutFn = (client as ExtendedStudioClient).deleteCustomLut;
      if (!deleteLutFn) return;
      const updated = await runAction(() =>
        deleteLutFn({
          projectId: project.id,
          lutId,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const syncSubtitleKaraoke = useCallback(
    async (trackId: string, cueId: string, config: KaraokeSubtitleConfig | null) => {
      if (!project) return;
      const setKaraokeFn = (client as ExtendedStudioClient).setSubtitleKaraoke;
      if (!setKaraokeFn) return;
      const updated = await runAction(() =>
        setKaraokeFn({
          projectId: project.id,
          trackId,
          cueId,
          karaoke: config ? karaokeSubtitleSpecToDto(config) : null,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const syncDefaultKaraokeSubtitle = useCallback(
    async (config: KaraokeSubtitleConfig | null, applyToExistingCues = false) => {
      if (!project) return;
      const setDefaultFn = (client as ExtendedStudioClient).setDefaultKaraokeSubtitle;
      if (!setDefaultFn) return;
      const updated = await runAction(() =>
        setDefaultFn({
          projectId: project.id,
          karaoke: config ? karaokeSubtitleSpecToDto(config) : null,
          applyToExistingCues,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const syncTrackVoiceCleanup = useCallback(
    async (trackId: string, spec: VoiceCleanupSpec | null, bypassed = false) => {
      if (!project) return;
      const setVoiceCleanupFn = (client as ExtendedStudioClient).setTrackVoiceCleanup;
      if (!setVoiceCleanupFn) return;
      const updated = await runAction(() =>
        setVoiceCleanupFn({
          projectId: project.id,
          trackId,
          voiceCleanup: spec ? voiceCleanupSpecToDto(spec, bypassed) : null,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const upsertClipKeyframe = useCallback(
    async (keyframe: KeyframeSpecDto) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(
        () =>
          client.upsertClipKeyframe({
            projectId: project.id,
            trackId: selectedTrackId,
            clipId: selectedClipId,
            keyframe,
          }),
        `キーフレーム更新: ${keyframe.property} @ ${keyframe.timeMs}ms`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const updateClipKeyframe = useCallback(
    async (
      trackId: string,
      clipId: string,
      keyframeId: string,
      patch: { timeMs?: number | null; value?: number | null; easing?: EasingKindDto | null },
    ) => {
      if (!project) return;
      const updateFn = (client as ExtendedStudioClient).updateClipKeyframe;
      const updated = await runAction(async () => {
        if (updateFn) {
          return updateFn({
            projectId: project.id,
            trackId,
            clipId,
            keyframeId,
            timeMs: patch.timeMs ?? null,
            value: patch.value ?? null,
            easing: patch.easing ?? null,
          });
        }
        const current = timeline ?? (await client.getTimeline(project.id));
        const existing = current.tracks
          .find((track) => track.id === trackId)
          ?.clips.find((clip) => clip.id === clipId)
          ?.keyframes.find((kf) => kf.id === keyframeId);
        if (!existing) {
          throw new Error(`Keyframe not found: ${keyframeId}`);
        }
        return client.upsertClipKeyframe({
          projectId: project.id,
          trackId,
          clipId,
          keyframe: {
            ...existing,
            timeMs: patch.timeMs ?? existing.timeMs,
            value: patch.value ?? existing.value,
            easing: patch.easing ?? existing.easing,
          },
        });
      }, "キーフレームをその場で更新しました");
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, timeline],
  );

  const removeClipKeyframe = useCallback(
    async (keyframeId: string) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(
        () =>
          client.removeClipKeyframe({
            projectId: project.id,
            trackId: selectedTrackId,
            clipId: selectedClipId,
            keyframeId,
          }),
        "キーフレームを削除しました",
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const replaceClipPropertyKeyframes = useCallback(
    async (
      trackId: string,
      clipId: string,
      property: KeyframePropertyDto,
      nextKeyframes: readonly KeyframeSpecDto[],
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!project) {
        return { ok: false, error: "プロジェクトが開かれていません。" };
      }
      const snapshotTimeline = timeline ?? (await client.getTimeline(project.id));
      const clip = snapshotTimeline.tracks
        .find((track) => track.id === trackId)
        ?.clips.find((item) => item.id === clipId);
      if (!clip) {
        return { ok: false, error: "対象のクリップが見つかりません。" };
      }

      const currentForProp = clip.keyframes.filter((kf) => kf.property === property);
      const currentPropIds = new Set(currentForProp.map((kf) => kf.id));
      const nextPropIds = new Set(nextKeyframes.map((kf) => kf.id));
      const idsToRemove = [...currentPropIds].filter((id) => !nextPropIds.has(id));

      const removedIds: string[] = [];
      const upsertedIds: string[] = [];
      let latestTimeline = snapshotTimeline;

      try {
        setLastError(null);
        for (const oldId of idsToRemove) {
          latestTimeline = await client.removeClipKeyframe({
            projectId: project.id,
            trackId,
            clipId,
            keyframeId: oldId,
          });
          removedIds.push(oldId);
        }
        for (const kf of nextKeyframes) {
          latestTimeline = await client.upsertClipKeyframe({
            projectId: project.id,
            trackId,
            clipId,
            keyframe: kf,
          });
          upsertedIds.push(kf.id);
        }
        setTimeline(latestTimeline);
        setIsDirty(true);
        setStatusMessage(`キーフレーム反映: ${property} (${nextKeyframes.length} 点)`);
        return { ok: true };
      } catch (err) {
        let rolledBack = latestTimeline;
        for (const uid of upsertedIds) {
          if (!currentPropIds.has(uid)) {
            rolledBack = await client
              .removeClipKeyframe({ projectId: project.id, trackId, clipId, keyframeId: uid })
              .catch(() => rolledBack);
          }
        }
        for (const oldKf of currentForProp) {
          if (removedIds.includes(oldKf.id) || upsertedIds.includes(oldKf.id)) {
            rolledBack = await client
              .upsertClipKeyframe({ projectId: project.id, trackId, clipId, keyframe: oldKf })
              .catch(() => rolledBack);
          }
        }
        setTimeline(rolledBack);
        const rawMessage = extractBackendErrorMessage(err, "キーフレームの反映に失敗しました");
        const message = formatUserFacingOperationError(rawMessage);
        setLastError(message);
        setStatusMessage(message);
        return { ok: false, error: message };
      }
    },
    [client, project, timeline],
  );

  const addClipEffect = useCallback(
    async (effect: EffectSpecDto_Deserialize) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(
        () =>
          client.addClipEffect({
            projectId: project.id,
            trackId: selectedTrackId,
            clipId: selectedClipId,
            effect,
          }),
        `エフェクト更新: ${effect.kind}`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const removeClipEffect = useCallback(
    async (effectId: string) => {
      if (!project || !selectedTrackId || !selectedClipId) return;
      const updated = await runAction(
        () =>
          client.removeClipEffect({
            projectId: project.id,
            trackId: selectedTrackId,
            clipId: selectedClipId,
            effectId,
          }),
        "エフェクトを削除しました",
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
  );

  const upsertDuckingRule = useCallback(
    async (rule: DuckingRuleDto) => {
      if (!project) return;
      const updated = await runAction(
        () => client.upsertDuckingRule({ projectId: project.id, rule }),
        `ダッキング更新: ${rule.attenuationDb ?? -12}dB`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setAudioMixPreset = useCallback(
    async (preset: AudioMixPresetDto) => {
      if (!project) return;
      const updated = await runAction(
        () => client.setAudioMixPreset({ projectId: project.id, preset }),
        `オーディオミックス切替: ${preset}`,
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const upsertSubtitleCue = useCallback(
    async (cue: SubtitleCueDto) => {
      if (!project || !timeline) return;
      const subtitleTrack = timeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return;
      const updated = await runAction(
        () =>
          client.upsertSubtitleCue({
            projectId: project.id,
            trackId: subtitleTrack.id,
            cue,
          }),
        `字幕更新: ${cue.text.slice(0, 18)}`,
      );
      if (updated) {
        setTimeline(updated);
        setSelectedSubtitleCueId(cue.id);
        setIsDirty(true);
      }
    },
    [client, project, runAction, timeline],
  );

  const removeSubtitleCue = useCallback(
    async (cueId: string) => {
      if (!project || !timeline) return;
      const subtitleTrack = timeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return;
      const updated = await runAction(
        () =>
          client.removeSubtitleCue({
            projectId: project.id,
            trackId: subtitleTrack.id,
            cueId,
          }),
        "字幕を削除しました",
      );
      if (updated) {
        setTimeline(updated);
        if (selectedSubtitleCueId === cueId) {
          setSelectedSubtitleCueId(null);
        }
        setIsDirty(true);
      }
    },
    [client, project, runAction, selectedSubtitleCueId, timeline],
  );

  const importSubtitlesSrt = useCallback(
    async (rawSrt: string, replaceExisting = false) => {
      if (!project || !timeline) return;
      const subtitleTrack = timeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return;
      const updated = await runAction(
        () =>
          client.importSubtitlesSrt({
            projectId: project.id,
            trackId: subtitleTrack.id,
            rawSrt,
            replaceExisting,
          }),
        "SRT 字幕を読み込みました",
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, timeline],
  );

  const exportSubtitlesSrt = useCallback(async (): Promise<string | null> => {
    if (!project || !timeline) return null;
    const subtitleTrack = timeline.tracks.find((t) => t.kind === "subtitle");
    return runAction(
      () =>
        client.exportSubtitlesSrt({
          projectId: project.id,
          trackId: subtitleTrack?.id ?? null,
        }),
      "SRT 字幕を書き出しました",
    );
  }, [client, project, runAction, timeline]);

  const exportTimelineVideo = useCallback(
    async (exportOptions: {
      outputName: string;
      presetId: ProjectAspectPresetId;
      width?: number;
      height?: number;
      fps: number;
      mixPreset: AudioMixPresetDto;
      includeSubtitles: boolean;
      rangeStartMs?: number | null;
      rangeEndMs?: number | null;
      qualityPreset?: string | null;
      videoBitrateKbps?: number | null;
      loudnessTargetLufs?: number | null;
    }): Promise<ExportVideoResultDto | null> => {
      if (!project) return null;
      const presetSpec =
        PROJECT_ASPECT_PRESETS.find((item) => item.id === exportOptions.presetId) ??
        PROJECT_ASPECT_PRESETS[0];
      const targetWidth =
        typeof exportOptions.width === "number" && exportOptions.width > 0
          ? Math.round(exportOptions.width)
          : presetSpec.width;
      const targetHeight =
        typeof exportOptions.height === "number" && exportOptions.height > 0
          ? Math.round(exportOptions.height)
          : presetSpec.height;
      const outputPath =
        client.mode === "tauri"
          ? ((await client.pickFilePath({
              title: "MP4 動画を書き出す",
              save: true,
              defaultName: `${exportOptions.outputName}.mp4`,
              filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
              dialogKind: "export_output",
            })) ?? `${exportOptions.outputName}.mp4`)
          : `${exportOptions.outputName}.mp4`;

      const result = await runAction(
        () =>
          client.exportVideo({
            projectId: project.id,
            outputPath,
            width: targetWidth,
            height: targetHeight,
            fps: exportOptions.fps,
            mixPreset: exportOptions.mixPreset,
            includeSubtitles: exportOptions.includeSubtitles,
            ...(exportOptions.rangeStartMs != null
              ? { rangeStartMs: Math.max(0, Math.round(exportOptions.rangeStartMs)) }
              : {}),
            ...(exportOptions.rangeEndMs != null
              ? { rangeEndMs: Math.max(0, Math.round(exportOptions.rangeEndMs)) }
              : {}),
            ...(exportOptions.qualityPreset ? { qualityPreset: exportOptions.qualityPreset } : {}),
            ...(exportOptions.videoBitrateKbps != null
              ? { videoBitrateKbps: Math.round(exportOptions.videoBitrateKbps) }
              : {}),
            ...(exportOptions.loudnessTargetLufs != null
              ? { loudnessTargetLufs: exportOptions.loudnessTargetLufs }
              : {}),
          }),
        `MP4 書き出し完了: ${outputPath} (${exportOptions.mixPreset})`,
      );
      if (result) {
        setLastExportSummary(`${result.outputPath} · ${result.ffmpegFilterSummary}`);
      }
      return result;
    },
    [client, project, runAction],
  );

  const exportTimelineVideoVariants = useCallback(
    async (exportOptions: {
      baseName: string;
      outputDir?: string | null;
      fps: number;
      mixPreset: AudioMixPresetDto;
      includeSubtitles: boolean;
      variants: VideoVariantTargetSpecDto[];
      rangeStartMs?: number | null;
      rangeEndMs?: number | null;
      qualityPreset?: string | null;
      videoBitrateKbps?: number | null;
      loudnessTargetLufs?: number | null;
    }): Promise<ExportedVideoVariantResultDto[] | null> => {
      if (!project || exportOptions.variants.length === 0) return null;
      const extended = client as ExtendedStudioClient;
      const exportVariantsFn = extended.exportTimelineVideoVariants;
      if (!exportVariantsFn) {
        setLastError("複数縦横比一括書き出しはこの環境では利用できません");
        return null;
      }
      let outputDir = exportOptions.outputDir?.trim() || "";
      if (!outputDir) {
        if (client.mode === "tauri" && extended.pickDirectoryPath) {
          const picked = await extended.pickDirectoryPath({
            title: "複数縦横比 MP4 の書き出し先フォルダを選択",
          });
          if (!picked) {
            return null;
          }
          outputDir = picked;
        } else {
          outputDir = "exports";
        }
      }
      const results = await runAction(
        () =>
          exportVariantsFn({
            projectId: project.id,
            outputDir,
            baseName: exportOptions.baseName,
            fps: exportOptions.fps,
            mixPreset: exportOptions.mixPreset,
            includeSubtitles: exportOptions.includeSubtitles,
            variants: exportOptions.variants,
            ...(exportOptions.rangeStartMs != null
              ? { rangeStartMs: Math.max(0, Math.round(exportOptions.rangeStartMs)) }
              : {}),
            ...(exportOptions.rangeEndMs != null
              ? { rangeEndMs: Math.max(0, Math.round(exportOptions.rangeEndMs)) }
              : {}),
            ...(exportOptions.qualityPreset ? { qualityPreset: exportOptions.qualityPreset } : {}),
            ...(exportOptions.videoBitrateKbps != null
              ? { videoBitrateKbps: Math.round(exportOptions.videoBitrateKbps) }
              : {}),
            ...(exportOptions.loudnessTargetLufs != null
              ? { loudnessTargetLufs: exportOptions.loudnessTargetLufs }
              : {}),
          }),
        `複数縦横比 MP4 一括書き出し完了 (${exportOptions.variants.length} 本)`,
      );
      if (results && results.length > 0) {
        const dims = results.map((r) => `${r.width}×${r.height}`).join(" / ");
        setLastExportSummary(`${results.length} 本一括書き出し完了 (${dims})`);
      }
      return results;
    },
    [client, project, runAction],
  );

  const updateProjectSettings = useCallback(
    async (settings: {
      width: number;
      height: number;
      fps: number;
      fpsNum?: number | null;
      fpsDen?: number | null;
      dropFrameTimecode?: boolean;
      backgroundHex?: string | null;
    }) => {
      if (!project) return;
      const updateFn = (client as ExtendedStudioClient).updateProjectSettings;
      if (!updateFn) return;
      const nextWidth = Math.max(16, Math.min(7680, Math.round(settings.width)));
      const nextHeight = Math.max(16, Math.min(7680, Math.round(settings.height)));
      const nextFps = Math.max(1, Math.min(240, Math.round(settings.fps)));
      const fpsLabel =
        settings.fpsNum && settings.fpsDen && settings.fpsDen !== 1
          ? `${(settings.fpsNum / settings.fpsDen).toFixed(settings.fpsNum === 24_000 ? 3 : 2)}fps${
              settings.dropFrameTimecode ? " DF" : ""
            }`
          : `${nextFps}fps`;
      const updated = await runAction(
        () =>
          updateFn({
            projectId: project.id,
            width: nextWidth,
            height: nextHeight,
            fps: nextFps,
            ...(settings.fpsNum != null ? { fpsNum: settings.fpsNum } : {}),
            ...(settings.fpsDen != null ? { fpsDen: settings.fpsDen } : {}),
            ...(settings.dropFrameTimecode != null
              ? { dropFrameTimecode: settings.dropFrameTimecode }
              : {}),
            ...(settings.backgroundHex ? { backgroundHex: settings.backgroundHex } : {}),
          }),
        `作品設定を更新しました (${nextWidth}×${nextHeight} · ${fpsLabel})`,
      );
      if (updated) {
        setProject(updated.project);
        setTimeline(updated.timeline);
        setMonitorAspectId(inferAspectPresetFromCanvas(nextWidth, nextHeight));
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const subscribeExportProgress = useCallback(
    async (handler: (event: ExportProgressEventDto_Serialize) => void): Promise<() => void> => {
      const subFn = (client as ExtendedStudioClient).subscribeExportProgress;
      if (!subFn) return () => {};
      return subFn(handler);
    },
    [client],
  );

  const togglePresetsPanel = useCallback(() => {
    setPresetsPanelOpen((prev) => !prev);
  }, []);

  const setTrackAudioMix = useCallback(
    async (trackId: string, gainDb: number, pan: number) => {
      if (!project) return;
      const setTrackAudioMixFn = (client as ExtendedStudioClient).setTrackAudioMix;
      if (!setTrackAudioMixFn) return;
      const updated = await runAction(() =>
        setTrackAudioMixFn({
          projectId: project.id,
          trackId,
          gainDb,
          pan,
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setClipAudioMix = useCallback(
    async (
      clipId: string,
      audioGainDb: number,
      fadeInMs: number,
      fadeOutMs: number,
      dspPatch?: {
        volumeKeyframes?:
          | import("../generated/bindings").AudioVolumeKeyframeDto_Deserialize[]
          | null;
        eq?: import("../generated/bindings").AudioEqSpecDto_Deserialize | null;
        compressor?: import("../generated/bindings").AudioCompressorSpecDto | null;
        noiseReduction?: import("../generated/bindings").AudioNoiseReductionSpecDto | null;
        reverb?: import("../generated/bindings").AudioReverbSpecDto | null;
        echo?: import("../generated/bindings").AudioEchoSpecDto | null;
        panKeyframes?: import("../generated/bindings").AudioPanKeyframeDto_Deserialize[] | null;
        pitchSemitones?: number | null;
        crossfadeInMs?: number | null;
        crossfadeOutMs?: number | null;
      },
    ) => {
      if (!project) return;
      const setClipAudioMixFn = (client as ExtendedStudioClient).setClipAudioMix;
      if (!setClipAudioMixFn) return;
      const updated = await runAction(() =>
        setClipAudioMixFn({
          projectId: project.id,
          clipId,
          audioGainDb,
          fadeInMs: Math.max(0, Math.round(fadeInMs)),
          fadeOutMs: Math.max(0, Math.round(fadeOutMs)),
          ...(dspPatch ?? {}),
        }),
      );
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction],
  );

  const setClipMuted = useCallback(
    async (trackId: string, clipId: string, muted: boolean) => {
      if (!project) return;
      const statusLabel = muted
        ? "クリップの音声を消音しました（映像は維持）"
        : "クリップの消音を解除しました";
      const setClipMutedFn = (client as ExtendedStudioClient).setClipMuted;
      const updated = await runAction(async () => {
        if (setClipMutedFn) {
          return setClipMutedFn({
            projectId: project.id,
            trackId,
            clipId,
            muted,
          });
        }
        const current = timeline ?? (await client.getTimeline(project.id));
        const ownerTrack =
          current.tracks.find(
            (track) => track.id === trackId && track.clips.some((clip) => clip.id === clipId),
          ) ?? current.tracks.find((track) => track.clips.some((clip) => clip.id === clipId));
        const existingClip = ownerTrack?.clips.find((clip) => clip.id === clipId);
        if (!ownerTrack || !existingClip) {
          throw new Error(`Clip not found: ${clipId}`);
        }
        await client.removeTimelineClip({
          projectId: project.id,
          trackId: ownerTrack.id,
          clipId: existingClip.id,
        });
        return client.addTimelineClip({
          projectId: project.id,
          trackId: ownerTrack.id,
          clip: { ...existingClip, muted },
          placementMode: "exact",
        });
      }, statusLabel);
      if (updated) {
        setTimeline(updated);
        setIsDirty(true);
      }
    },
    [client, project, runAction, timeline],
  );

  const applyCreativePreset = useCallback(
    async (preset: CreativePreset, target?: { trackId: string; clipId: string }) => {
      if (!project) return;
      const effectiveTrackId = target?.trackId ?? selectedTrackId;
      const effectiveClipId = target?.clipId ?? selectedClipId;
      const result = await runAction(() =>
        applyCreativePresetToStudio(preset, {
          client: client as ExtendedStudioClient,
          project,
          timeline,
          workspace,
          selectedTrackId: effectiveTrackId,
          selectedClipId: effectiveClipId,
          selectedSubtitleCueId,
          playheadMs,
        }),
      );
      if (!result) return;
      setProject(result.project);
      if (result.timeline) {
        setTimeline(result.timeline);
      }
      if (result.selectedTrackId !== selectedTrackId) {
        setSelectedTrackId(result.selectedTrackId);
      }
      if (result.selectedClipId !== selectedClipId) {
        setSelectedClipId(result.selectedClipId);
      }
      if (result.selectedSubtitleCueId !== selectedSubtitleCueId) {
        setSelectedSubtitleCueId(result.selectedSubtitleCueId);
      }
      if (workspace === "photo" && result.appliedPhotoEffects.length > 0) {
        const targetLayer =
          result.project.layers.find((item) => item.id === selectedLayerId) ??
          result.project.layers[result.project.layers.length - 1] ??
          null;
        if (targetLayer) {
          const studioProxy = {
            clientMode: client.mode,
            project: result.project,
            setSelectedLayerId,
          } as StudioStateController;
          for (const fx of result.appliedPhotoEffects) {
            await executeAddLayerEffect(studioProxy, targetLayer, fx);
          }
        }
      }
      setIsDirty(true);
      setStatusMessage(result.appliedSummary);
    },
    [
      client,
      playheadMs,
      project,
      runAction,
      selectedClipId,
      selectedLayerId,
      selectedSubtitleCueId,
      selectedTrackId,
      timeline,
      workspace,
    ],
  );

  const effectiveStudioMode: StudioWorkspaceMode = options?.activeStudioMode ?? workspace;
  const externalModalOpen = Boolean(options?.modalOpen);

  // Capture-phase shortcuts for Cmd/Ctrl+Shift+S (Save As), Cmd/Ctrl+O (Open),
  // Presets & Macros drawer toggle (`Shift+P` / `Escape`),
  // Timeline Delete clip (excluding Shift+Delete ripple delete), and Blade split (`B` / `Cmd+B`).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      handleStudioStateCaptureKeyDown(event, {
        activeStudioMode: effectiveStudioMode,
        presetsPanelOpen,
        exportModalOpen,
        modalOpen: externalModalOpen,
        selectedClipId,
        playheadMs,
        timeline,
        togglePresetsPanel,
        setPresetsPanelOpen,
        saveProjectAs,
        openProject,
        removeSelectedTimelineClip,
        splitClipAtPlayhead,
      });
    };

    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
    };
  }, [
    effectiveStudioMode,
    exportModalOpen,
    externalModalOpen,
    openProject,
    playheadMs,
    presetsPanelOpen,
    removeSelectedTimelineClip,
    saveProjectAs,
    selectedClipId,
    splitClipAtPlayhead,
    timeline,
    togglePresetsPanel,
  ]);

  const inspectPreviewCache = useCallback(
    async (scale?: PreviewScaleOption): Promise<PreviewCachePlan | null> => {
      if (!project) return null;
      const extended = client as ExtendedStudioClient;
      if (!extended.inspectPreviewCache) return null;
      try {
        const plan = await extended.inspectPreviewCache({
          projectId: project.id,
          previewScale: scale ?? previewScale,
        });
        previewCacheStoreActions.setPlan(plan);
        return plan;
      } catch {
        return null;
      }
    },
    [client, previewScale, project],
  );

  const preparePreviewCache = useCallback(
    async (scale?: PreviewScaleOption, priorityMs?: number): Promise<PreviewCachePlan | null> => {
      if (!project) return null;
      const extended = client as ExtendedStudioClient;
      if (!extended.preparePreviewCache) return null;
      try {
        const plan = await extended.preparePreviewCache({
          projectId: project.id,
          previewScale: scale ?? previewScale,
          priorityMs: Math.max(0, Math.round(priorityMs ?? playheadMsRef.current)),
        });
        previewCacheStoreActions.setPlan(plan);
        return plan;
      } catch {
        return null;
      }
    },
    [client, previewScale, project],
  );

  const cancelPreviewCache = useCallback(async (): Promise<boolean> => {
    if (!project) return false;
    const extended = client as ExtendedStudioClient;
    if (!extended.cancelPreviewCache) return false;
    try {
      return await extended.cancelPreviewCache({ projectId: project.id });
    } catch {
      return false;
    }
  }, [client, project]);

  return {
    clientMode: client.mode,
    appInfo,
    project,
    timeline,
    workspace,
    activeStudioMode: effectiveStudioMode,
    density,
    viewportWidth,
    statusMessage,
    lastError,
    clearError,
    isDirty,
    projectFilePath: project?.filePath ?? null,
    syncStatus,
    syncEvents,
    exportModalOpen,
    setExportModalOpen,
    presetsPanelOpen,
    setPresetsPanelOpen,
    togglePresetsPanel,
    applyCreativePreset,
    setTrackAudioMix,
    setClipAudioMix,
    setClipMuted,
    lastExportSummary,
    activeTool,
    setActiveTool,
    zoom,
    setZoom,
    fitMode,
    setFitMode,
    zoomIn,
    zoomOut,
    zoomFit,
    zoomActual,
    showSafeGuides,
    setShowSafeGuides,
    showRulers,
    setShowRulers,
    compareBefore,
    setCompareBefore,
    docksHidden,
    setDocksHidden,
    selectedLayerId,
    setSelectedLayerId,
    histogram,
    setHistogram,
    cursorInfo,
    setCursorInfo,
    loadedImages,
    timelineTool,
    setTimelineTool,
    snapEnabled,
    setSnapEnabled,
    playheadMs,
    setPlayheadMs,
    isPlaying,
    setIsPlaying,
    togglePlayback,
    stepFrames,
    loopPlayback,
    setLoopPlayback,
    timelineZoom,
    setTimelineZoom,
    monitorAspectId,
    setMonitorAspectId,
    previewScale,
    setPreviewScale,
    selectedTrackId,
    selectedClipId,
    selectClip,
    clearClipSelection,
    selectedSubtitleCueId,
    setSelectedSubtitleCueId,
    mediaAssets,
    mediaPool,
    mediaThumbUrls,
    compactDrawer,
    setCompactDrawer,
    createNewProject,
    openProject,
    openExistingProject,
    saveProject,
    saveProjectAs,
    saveCurrentProject,
    projectHub,
    openProjectModalOpen,
    setOpenProjectModalOpen,
    saveProjectModalOpen,
    setSaveProjectModalOpen,
    refreshProjectHub,
    setDefaultProjectsDir,
    addRegisteredProjectFolder,
    removeRegisteredProjectFolder,
    openProjectFromHub,
    browseProjectFromOtherLocation,
    saveProjectToDefaultFolder,
    saveProjectAsOneOff,
    createProjectSeries,
    renameProjectSeries,
    addSeriesEpisode,
    renameSeriesEpisode,
    reorderSeriesEpisodes,
    assignProjectProduction,
    assignProjectFileProduction,
    pickProjectDirectory,
    switchWorkspace,
    updateProjectSettings,
    subscribeExportProgress,
    addMediaAssetsViaDialog,
    addMediaAssetsFromPaths,
    addMediaAssetsFromFiles,
    syncProjectSnapshot,
    syncTimelineSnapshot,
    syncAdjustmentClipsToTimeline,
    removeMediaAsset,
    addImageFromFile,
    addImageFromDataUrl,
    addMediaImageToTimelineFromDataUrl,
    syncStoryboardCutsToTimeline,
    addImageViaDialog,
    addLayerOfKind,
    addTextLayer,
    addShapeLayer,
    importPsdViaDialog,
    importPsdFromFile,
    updateLayer,
    updateTextLayer,
    updateShapeLayer,
    moveLayerOrder,
    applyMasterAdjustment,
    applyCrop,
    undo,
    redo,
    exportPhotoImage,
    exportPhotoPsd,
    compareImageExportCandidates,
    bundleProjects,
    extractBundleProject,
    pickMultipleProjectFiles,
    addMediaItemToTimeline,
    appendMediaClipsToTimeline,
    dropMediaAssetToTimeline,
    dropOsFilesToTimeline,
    setClipTransitionForTarget,
    commitMulticamClips,
    applyThreePointEdit,
    applySilenceRippleCut,
    applyTextBasedTimelineEdit,
    applyBatchSceneSplits,
    addTrack,
    toggleTrackMute,
    toggleTrackSolo,
    toggleTrackVisible,
    moveTimelineClip,
    trimTimelineClip,
    splitTimelineClip,
    splitTimelineClipWithId,
    splitClipAtPlayhead,
    removeTimelineClip,
    removeSelectedTimelineClip,
    createCompoundClip,
    updateCompoundNestedClip,
    decomposeCompoundClip,
    placeCompoundClipReference,
    duplicateCompoundClipIndependent,
    unlinkCompoundClipInstance,
    upsertCompoundNestedSubtitleCue,
    setCompoundInstanceMetadata,
    setClipSceneSettings,
    updateSelectedClipTransform,
    updateSelectedClipAdjustment,
    updateClipAdjustment,
    batchUpdateClipAdjustments,
    setSelectedClipTransition,
    setClipBlendMode,
    setClipAnchor,
    setClipParent,
    syncClipAdvancedColor,
    setClipKeyer,
    setClipMotionTracking,
    analyzeClipStabilization,
    analyzeClipMotionTrack,
    upsertCustomLut,
    deleteCustomLut,
    syncSubtitleKaraoke,
    syncDefaultKaraokeSubtitle,
    syncTrackVoiceCleanup,
    upsertClipKeyframe,
    updateClipKeyframe,
    removeClipKeyframe,
    replaceClipPropertyKeyframes,
    addClipEffect,
    removeClipEffect,
    upsertDuckingRule,
    setAudioMixPreset,
    upsertSubtitleCue,
    removeSubtitleCue,
    importSubtitlesSrt,
    exportSubtitlesSrt,
    exportTimelineVideo,
    exportTimelineVideoVariants,
    inspectPreviewCache,
    preparePreviewCache,
    cancelPreviewCache,
  };
}
