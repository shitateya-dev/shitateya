import { useMemo } from "react";
import type {
  ClipAudioDspSpecDto_Serialize,
  ClipColorAdjustmentDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildVoiceCleanupFilterStageSpecs } from "../audio/voiceCleanupEngine";
import {
  getVoiceCleanupStoreState,
  makeVoiceCleanupStorageKey,
  useVoiceCleanupStore,
  type VoiceCleanupStoreState,
} from "../audio/voiceCleanupStore";
import { voiceCleanupTrackStateFromDto } from "../audio/voiceCleanupSync";
import {
  type ClipLutStoreState,
  getClipLutStoreState,
  resolveClipActiveLut,
  useClipLutStore,
} from "../color/clipLutStore";
import {
  type ClipKeyerStoreSnapshot,
  getClipKeyerStoreSnapshot,
  resolveClipKeyerConfig,
  useClipKeyerStore,
} from "../keying/clipKeyerStore";
import {
  getScenePresetsState,
  type ScenePresetsStoreState,
  useScenePresetsState,
} from "../presets/scenePresetsStore";
import {
  colorCurvesSpecFromDto,
  colorNodeGraphSpecFromDto,
  filmLookSpecFromDto,
  karaokeSubtitleSpecFromDto,
} from "../timeline/advancedEffectsSync";
import { hasActiveColorCurvesEffect } from "../timeline/colorCurvesEngine";
import {
  type ColorCurvesStoreSnapshot,
  getColorCurvesStoreSnapshot,
  resolveClipColorCurves,
  useColorCurvesStore,
} from "../timeline/colorCurvesStore";
import {
  type ColorNodeGraphSpec,
  isColorNodeGraphDefault,
  summarizeColorNodePipeline,
} from "../timeline/colorNodeGraphEngine";
import {
  type ColorNodeGraphStoreSnapshot,
  getColorNodeGraphStoreSnapshot,
  resolveClipColorNodeGraph,
  useColorNodeGraphStore,
} from "../timeline/colorNodeGraphStore";
import { hasActiveFilmLookEffect } from "../timeline/filmLookEngine";
import {
  type FilmLookStoreSnapshot,
  getFilmLookStoreSnapshot,
  resolveClipFilmLook,
  useFilmLookStore,
} from "../timeline/filmLookStore";
import { isKaraokeSubtitleConfigActive } from "../timeline/karaokeSubtitleEngine";
import {
  getKaraokeSubtitleStoreSnapshot,
  type KaraokeSubtitleStoreSnapshot,
  resolveKaraokeCueConfig,
  resolveProjectKaraokeDefaultConfig,
  useKaraokeSubtitleStore,
} from "../timeline/karaokeSubtitleStore";
import {
  getProEditsState,
  type ProEditsState,
  resolveClipHslQualifier,
  resolveClipPowerWindow,
  useProEditsState,
} from "../timeline/proEditsStore";
import {
  type ClipMotionTrackingStoreSnapshot,
  getClipMotionTrackingStoreSnapshot,
  useClipMotionTrackingStore,
} from "../tracking/clipMotionTrackingStore";

export type ExportAuditedEffectId =
  | "film_look"
  | "color_node_graph"
  | "hsl_qualifier"
  | "power_window"
  | "cube_lut_powergrade"
  | "karaoke_subtitle"
  | "color_curves"
  | "voice_cleanup"
  | "basic_color"
  | "vignette_effects"
  | "styled_transitions"
  | "keyframes_3d"
  | "subtitles_standard"
  | "clip_audio_dsp_reverb_echo_pan_pitch"
  | "scene_composition_presets"
  | "chroma_luma_key"
  | "motion_tracking_stabilization";

export interface EffectExportCapability {
  readonly id: ExportAuditedEffectId;
  readonly labelJa: string;
  readonly backendExportSupported: boolean;
  readonly detailJa: string;
}

const PREVIEW_ONLY_DETAIL_JA = "プレビュー画面のみ反映・書き出しMP4には未反映";
const BACKEND_SUPPORTED_DETAIL_JA = "書き出し反映済";

/**
 * Single centralized source of truth mapping every audited effect to its current
 * Rust/MP4 export backend support status.
 *
 * When a Rust export parity implementation lands for an effect, flipping
 * `backendExportSupported: true` and `detailJa` here automatically updates
 * `ExportModal` with zero UI duplication.
 */
export const EFFECT_EXPORT_BACKEND_SUPPORT: Readonly<
  Record<ExportAuditedEffectId, EffectExportCapability>
> = Object.freeze({
  film_look: Object.freeze({
    id: "film_look",
    labelJa: "フィルムルック・ハレーション",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  color_node_graph: Object.freeze({
    id: "color_node_graph",
    labelJa: "色調ノード構成",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  hsl_qualifier: Object.freeze({
    id: "hsl_qualifier",
    labelJa: "HSL特定色補正",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  power_window: Object.freeze({
    id: "power_window",
    labelJa: "パワーウィンドウ部分色補正",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  cube_lut_powergrade: Object.freeze({
    id: "cube_lut_powergrade",
    labelJa: "3D LUT / PowerGrade",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  karaoke_subtitle: Object.freeze({
    id: "karaoke_subtitle",
    labelJa: "カラオケ字幕ハイライト",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  color_curves: Object.freeze({
    id: "color_curves",
    labelJa: "色相・彩度・輝度カーブ",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  voice_cleanup: Object.freeze({
    id: "voice_cleanup",
    labelJa: "音声クリア化",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  basic_color: Object.freeze({
    id: "basic_color",
    labelJa: "基本色調補正",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  vignette_effects: Object.freeze({
    id: "vignette_effects",
    labelJa: "ビネット・クリップエフェクト",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  styled_transitions: Object.freeze({
    id: "styled_transitions",
    labelJa: "トランジション演出",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  keyframes_3d: Object.freeze({
    id: "keyframes_3d",
    labelJa: "キーフレーム・3Dモデル",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  subtitles_standard: Object.freeze({
    id: "subtitles_standard",
    labelJa: "標準字幕",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  clip_audio_dsp_reverb_echo_pan_pitch: Object.freeze({
    id: "clip_audio_dsp_reverb_echo_pan_pitch",
    labelJa: "音声DSP（EQ・リバーブ・エコー・パン・ピッチ）",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  scene_composition_presets: Object.freeze({
    id: "scene_composition_presets",
    labelJa: "シーン構成プリセット",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  chroma_luma_key: Object.freeze({
    id: "chroma_luma_key",
    labelJa: "クロマキー / ルマキー透過合成",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
  motion_tracking_stabilization: Object.freeze({
    id: "motion_tracking_stabilization",
    labelJa: "手ブレ補正 / 被写体追従（モザイク・ピン留め）",
    backendExportSupported: true,
    detailJa: BACKEND_SUPPORTED_DETAIL_JA,
  }),
});

export const EFFECT_EXPORT_AUDIT_ORDER: readonly ExportAuditedEffectId[] = Object.freeze([
  "film_look",
  "karaoke_subtitle",
  "power_window",
  "hsl_qualifier",
  "color_node_graph",
  "cube_lut_powergrade",
  "color_curves",
  "chroma_luma_key",
  "motion_tracking_stabilization",
  "voice_cleanup",
  "basic_color",
  "vignette_effects",
  "styled_transitions",
  "keyframes_3d",
  "subtitles_standard",
  "clip_audio_dsp_reverb_echo_pan_pitch",
  "scene_composition_presets",
]);

export interface ExportParityAuditSnapshots {
  readonly filmLookSnapshot?: FilmLookStoreSnapshot;
  readonly colorNodeGraphSnapshot?: ColorNodeGraphStoreSnapshot;
  readonly proEditsState?: ProEditsState;
  readonly clipLutState?: ClipLutStoreState;
  readonly karaokeSubtitleSnapshot?: KaraokeSubtitleStoreSnapshot;
  readonly colorCurvesSnapshot?: ColorCurvesStoreSnapshot;
  readonly voiceCleanupState?: VoiceCleanupStoreState;
  readonly scenePresetsState?: ScenePresetsStoreState;
  readonly clipKeyerSnapshot?: ClipKeyerStoreSnapshot;
  readonly clipMotionTrackingSnapshot?: ClipMotionTrackingStoreSnapshot;
}

export interface ExportParityAuditInput extends ExportParityAuditSnapshots {
  readonly projectId: string | null | undefined;
  readonly timeline: TimelineSnapshotDto_Serialize | null | undefined;
  readonly includeSubtitles?: boolean;
  readonly capabilityOverrides?: Readonly<
    Partial<Record<ExportAuditedEffectId, Partial<EffectExportCapability>>>
  >;
}

export interface AuditedEffectItem {
  readonly id: ExportAuditedEffectId;
  readonly labelJa: string;
  readonly backendExportSupported: boolean;
  readonly detailJa: string;
  readonly affectedCount: number;
}

export interface ExportParityAuditReport {
  readonly activeBackedItems: readonly AuditedEffectItem[];
  readonly activePreviewOnlyItems: readonly AuditedEffectItem[];
  readonly hasUnexportedEffects: boolean;
  readonly summaryJa: string;
}

export function hasActiveColorNodeGraphEffect(
  graph: ColorNodeGraphSpec | null | undefined,
): boolean {
  if (!graph || isColorNodeGraphDefault(graph)) return false;
  if (graph.topology === "parallel") return true;
  if (graph.nodes.some((node) => node.kind === "serial_custom" && !node.bypassed)) {
    return true;
  }
  if (graph.nodes.some((node) => node.kind === "primary" && node.bypassed)) {
    return true;
  }
  return false;
}

function hasNonZeroClipColorAdjustment(
  adjustment: ClipColorAdjustmentDto | null | undefined,
): boolean {
  if (!adjustment) return false;
  return (
    Math.abs(adjustment.exposure ?? 0) > 0.001 ||
    Math.abs(adjustment.contrast ?? 0) > 0.001 ||
    Math.abs(adjustment.highlights ?? 0) > 0.001 ||
    Math.abs(adjustment.shadows ?? 0) > 0.001 ||
    Math.abs(adjustment.saturation ?? 0) > 0.001 ||
    Math.abs(adjustment.temperature ?? 0) > 0.001 ||
    Math.abs(adjustment.tint ?? 0) > 0.001
  );
}

function hasActiveClipAudioDsp(dsp: ClipAudioDspSpecDto_Serialize | null | undefined): boolean {
  if (!dsp) return false;
  return Boolean(
    dsp.eq?.enabled ||
      dsp.compressor?.enabled ||
      dsp.noiseReduction?.enabled ||
      dsp.reverb?.enabled ||
      dsp.echo?.enabled ||
      (dsp.volumeKeyframes?.length ?? 0) > 0 ||
      (dsp.panKeyframes?.length ?? 0) > 0 ||
      Math.abs(dsp.pitchSemitones ?? 0) > 0.01 ||
      (dsp.crossfadeInMs ?? 0) > 0 ||
      (dsp.crossfadeOutMs ?? 0) > 0,
  );
}

/**
 * Pure, deterministic pre-export effect reflection audit.
 * Inspects the supplied timeline and effect store snapshots without reading
 * hidden global state so both live React rendering and automated scenarios
 * evaluate the exact same logic.
 */
export function auditExportEffectParity(input: ExportParityAuditInput): ExportParityAuditReport {
  const counts: Record<ExportAuditedEffectId, number> = {
    film_look: 0,
    color_node_graph: 0,
    hsl_qualifier: 0,
    power_window: 0,
    cube_lut_powergrade: 0,
    karaoke_subtitle: 0,
    color_curves: 0,
    voice_cleanup: 0,
    basic_color: 0,
    vignette_effects: 0,
    styled_transitions: 0,
    keyframes_3d: 0,
    subtitles_standard: 0,
    clip_audio_dsp_reverb_echo_pan_pitch: 0,
    scene_composition_presets: 0,
    chroma_luma_key: 0,
    motion_tracking_stabilization: 0,
  };

  const timeline = input.timeline ?? null;
  const projectId = input.projectId ?? timeline?.projectId ?? null;
  const includeSubtitles = input.includeSubtitles !== false;

  const visibleVideoClips: TimelineClipDto_Serialize[] = [];
  const allTimelineClipIds = new Set<string>();
  const audibleTrackIds = new Set<string>(["master"]);

  if (timeline) {
    for (const track of timeline.tracks) {
      if (!track.muted) {
        audibleTrackIds.add(track.id);
      }
      for (const clip of track.clips) {
        allTimelineClipIds.add(clip.id);
        if (track.kind === "video" && track.visible !== false) {
          visibleVideoClips.push(clip);
        }
        if (!track.muted && !clip.muted && hasActiveClipAudioDsp(clip.audioDsp)) {
          counts.clip_audio_dsp_reverb_echo_pan_pitch += 1;
        }
      }
    }
  }

  const countedStyledTransitionClipIds = new Set<string>();

  for (const clip of visibleVideoClips) {
    const adv = clip.advancedColor;
    const storeGraph = input.colorNodeGraphSnapshot
      ? resolveClipColorNodeGraph(input.colorNodeGraphSnapshot, projectId, clip.id)
      : null;
    const graph =
      storeGraph && !isColorNodeGraphDefault(storeGraph)
        ? storeGraph
        : adv?.nodeGraph
          ? colorNodeGraphSpecFromDto(adv.nodeGraph)
          : storeGraph;
    const nodeSummary = graph ? summarizeColorNodePipeline(graph) : null;

    if (graph && hasActiveColorNodeGraphEffect(graph)) {
      counts.color_node_graph += 1;
    }

    const storeFilmLook = input.filmLookSnapshot
      ? resolveClipFilmLook(input.filmLookSnapshot, projectId, clip.id)
      : null;
    const hasFilmLook =
      (storeFilmLook && hasActiveFilmLookEffect(storeFilmLook)) ||
      (adv?.filmLook ? hasActiveFilmLookEffect(filmLookSpecFromDto(adv.filmLook)) : false);
    if (!nodeSummary?.lutBypassed && hasFilmLook) {
      counts.film_look += 1;
    }

    const hasHsl =
      (input.proEditsState && resolveClipHslQualifier(input.proEditsState, clip.id).enabled) ||
      Boolean(adv?.hslQualifier?.enabled);
    if (!nodeSummary?.hslBypassed && hasHsl) {
      counts.hsl_qualifier += 1;
    }

    const hasPowerWindow =
      (input.proEditsState && resolveClipPowerWindow(input.proEditsState, clip.id).enabled) ||
      Boolean(adv?.powerWindow?.enabled);
    if (!nodeSummary?.powerWindowBypassed && hasPowerWindow) {
      counts.power_window += 1;
    }

    const hasStoreLut =
      input.clipLutState && resolveClipActiveLut(input.clipLutState, clip.id) !== null;
    const hasPersistedLut = Boolean(
      adv?.lut && !adv.lut.bypassed && adv.lut.selectedLutId && (adv.lut.intensity ?? 1) > 0,
    );
    if (!nodeSummary?.lutBypassed && (hasStoreLut || hasPersistedLut)) {
      counts.cube_lut_powergrade += 1;
    }

    const storeCurves = input.colorCurvesSnapshot
      ? resolveClipColorCurves(input.colorCurvesSnapshot, projectId, clip.id)
      : null;
    const hasCurves =
      (storeCurves && hasActiveColorCurvesEffect(storeCurves)) ||
      (adv?.colorCurves
        ? hasActiveColorCurvesEffect(colorCurvesSpecFromDto(adv.colorCurves))
        : false);
    if (!nodeSummary?.hslBypassed && hasCurves) {
      counts.color_curves += 1;
    }

    if (hasNonZeroClipColorAdjustment(clip.adjustment)) {
      counts.basic_color += 1;
    }

    if (clip.effects.some((effect) => effect.enabled)) {
      counts.vignette_effects += 1;
    }

    const storeKeyer = input.clipKeyerSnapshot
      ? resolveClipKeyerConfig(input.clipKeyerSnapshot, projectId, clip.id)
      : null;
    const hasKeyer =
      Boolean(storeKeyer?.enabled) ||
      Boolean(clip.keyer?.enabled && !clip.keyer.bypassed) ||
      clip.effects.some((effect) => effect.kind === "chroma_key" && effect.enabled);
    if (hasKeyer) {
      counts.chroma_luma_key += 1;
    }

    const storeMotion = input.clipMotionTrackingSnapshot?.byClipId[clip.id];
    const hasStoreMotion = Boolean(
      (storeMotion?.stabilizationApplied && storeMotion.stabilization.enabled) ||
        (storeMotion?.lastTrackResult && storeMotion.lastTrackResult.points.length > 0) ||
        storeMotion?.pin,
    );
    const hasPersistedMotion = Boolean(
      (clip.motionTracking?.stabilization?.enabled &&
        !clip.motionTracking.stabilization.bypassed &&
        clip.motionTracking.stabilization.samples.length > 0) ||
        (clip.motionTracking?.motionTrack?.enabled &&
          !clip.motionTracking.motionTrack.bypassed &&
          clip.motionTracking.motionTrack.points.length > 0) ||
        clip.motionTracking?.pin,
    );
    if (hasStoreMotion || hasPersistedMotion) {
      counts.motion_tracking_stabilization += 1;
    }

    if (clip.transitionIn != null || input.proEditsState?.styledTransitions[clip.id]) {
      counts.styled_transitions += 1;
      countedStyledTransitionClipIds.add(clip.id);
    }

    if (clip.keyframes.length > 0 || clip.model3d != null) {
      counts.keyframes_3d += 1;
    }
  }

  // Timeline-level styled transitions (if present on timeline snapshot)
  if (timeline?.styledTransitions) {
    for (const spec of timeline.styledTransitions) {
      if (allTimelineClipIds.has(spec.clipId) && !countedStyledTransitionClipIds.has(spec.clipId)) {
        counts.styled_transitions += 1;
        countedStyledTransitionClipIds.add(spec.clipId);
      }
    }
  }

  // Adjustment clips contributing to backed color or vignette/effect passes
  const adjustmentClips = [
    ...(timeline?.adjustmentClips ?? []),
    ...(input.proEditsState?.adjustmentClips ?? []),
  ];
  const seenAdjustmentIds = new Set<string>();
  for (const adj of adjustmentClips) {
    if (!adj.enabled || seenAdjustmentIds.has(adj.id)) continue;
    seenAdjustmentIds.add(adj.id);
    const c = adj.colorAdjustment;
    if (
      c &&
      (Math.abs(c.exposure ?? 0) > 0.001 ||
        Math.abs(c.contrast ?? 0) > 0.001 ||
        Math.abs(c.saturation ?? 0) > 0.001 ||
        Math.abs(c.temperature ?? 0) > 0.001)
    ) {
      counts.basic_color += 1;
    }
    if (
      (adj.vignetteIntensity ?? 0) > 0.01 ||
      (adj.gaussianBlurSigma ?? 0) > 0.1 ||
      (adj.lightLeakIntensity ?? 0) > 0.01 ||
      (adj.rgbGlitchPx ?? 0) >= 1 ||
      (adj.flashIntensity ?? 0) > 0.01
    ) {
      counts.vignette_effects += 1;
    }
  }

  // Subtitles & Karaoke Subtitles
  if (includeSubtitles) {
    const visibleSubtitleCues =
      timeline?.tracks
        .filter((track) => track.kind === "subtitle" && track.visible !== false)
        .flatMap((track) => track.subtitleCues) ?? [];

    if (visibleSubtitleCues.length > 0) {
      counts.subtitles_standard = visibleSubtitleCues.length;
      const persistedDefaultCfg = timeline?.defaultKaraokeSubtitle
        ? karaokeSubtitleSpecFromDto(timeline.defaultKaraokeSubtitle)
        : null;
      for (const cue of visibleSubtitleCues) {
        const storeCfg = input.karaokeSubtitleSnapshot
          ? resolveKaraokeCueConfig(input.karaokeSubtitleSnapshot, projectId, cue.id)
          : null;
        const persistedCfg = cue.karaoke
          ? karaokeSubtitleSpecFromDto(cue.karaoke)
          : persistedDefaultCfg;
        if (
          (storeCfg && isKaraokeSubtitleConfigActive(storeCfg)) ||
          (persistedCfg && isKaraokeSubtitleConfigActive(persistedCfg))
        ) {
          counts.karaoke_subtitle += 1;
        }
      }
    } else {
      const storeDefaultCfg = input.karaokeSubtitleSnapshot
        ? resolveProjectKaraokeDefaultConfig(input.karaokeSubtitleSnapshot, projectId)
        : null;
      const persistedDefaultCfg = timeline?.defaultKaraokeSubtitle
        ? karaokeSubtitleSpecFromDto(timeline.defaultKaraokeSubtitle)
        : null;
      if (
        (storeDefaultCfg && isKaraokeSubtitleConfigActive(storeDefaultCfg)) ||
        (persistedDefaultCfg && isKaraokeSubtitleConfigActive(persistedDefaultCfg))
      ) {
        counts.karaoke_subtitle = 1;
      }
    }
  }

  // Voice Cleanup (per-project / per-track & master bus — persisted in `.sht` and rendered in Rust export)
  const countedVoiceCleanupTrackIds = new Set<string>();
  if (input.voiceCleanupState) {
    const projectPrefix = makeVoiceCleanupStorageKey(projectId, "master").slice(
      0,
      -"master".length,
    );
    for (const [key, entry] of Object.entries(input.voiceCleanupState.entries)) {
      if (!key.startsWith(projectPrefix)) continue;
      const trackId = key.slice(projectPrefix.length);
      if (timeline && !audibleTrackIds.has(trackId)) continue;
      if (
        !entry.bypassCompare &&
        entry.spec.enabled &&
        buildVoiceCleanupFilterStageSpecs(entry.spec).length > 0
      ) {
        counts.voice_cleanup += 1;
        countedVoiceCleanupTrackIds.add(trackId);
      }
    }
  }
  if (timeline?.trackVoiceCleanup) {
    for (const [trackId, dto] of Object.entries(timeline.trackVoiceCleanup)) {
      if (!dto || countedVoiceCleanupTrackIds.has(trackId)) continue;
      if (!audibleTrackIds.has(trackId)) continue;
      const entry = voiceCleanupTrackStateFromDto(dto);
      if (
        !entry.bypassCompare &&
        entry.spec.enabled &&
        buildVoiceCleanupFilterStageSpecs(entry.spec).length > 0
      ) {
        counts.voice_cleanup += 1;
        countedVoiceCleanupTrackIds.add(trackId);
      }
    }
  }

  // Scene Composition Presets (Rust-backed)
  const appliedScenePreset = input.scenePresetsState?.lastApplyResult;
  if (appliedScenePreset?.createdClipIds.some((clipId) => allTimelineClipIds.has(clipId))) {
    counts.scene_composition_presets = 1;
  }

  const activeBackedItems: AuditedEffectItem[] = [];
  const activePreviewOnlyItems: AuditedEffectItem[] = [];

  for (const id of EFFECT_EXPORT_AUDIT_ORDER) {
    const affectedCount = counts[id];
    if (affectedCount <= 0) continue;
    const baseCap = EFFECT_EXPORT_BACKEND_SUPPORT[id];
    const override = input.capabilityOverrides?.[id];
    const backendExportSupported =
      override?.backendExportSupported ?? baseCap.backendExportSupported;
    const item: AuditedEffectItem = {
      id,
      labelJa: override?.labelJa ?? baseCap.labelJa,
      backendExportSupported,
      detailJa:
        override?.detailJa ??
        (backendExportSupported ? BACKEND_SUPPORTED_DETAIL_JA : PREVIEW_ONLY_DETAIL_JA),
      affectedCount,
    };
    if (item.backendExportSupported) {
      activeBackedItems.push(item);
    } else {
      activePreviewOnlyItems.push(item);
    }
  }

  const hasUnexportedEffects = activePreviewOnlyItems.length > 0;
  const summaryJa = hasUnexportedEffects
    ? `⚠ 確認画面のみの演出が ${activePreviewOnlyItems.length} 件あります（書き出し動画には入りません）`
    : "✅ 使用中の演出はすべて書き出し動画に反映されます";

  return {
    activeBackedItems,
    activePreviewOnlyItems,
    hasUnexportedEffects,
    summaryJa,
  };
}

export function captureCurrentEffectStoreSnapshots(): ExportParityAuditSnapshots {
  return {
    filmLookSnapshot: getFilmLookStoreSnapshot(),
    colorNodeGraphSnapshot: getColorNodeGraphStoreSnapshot(),
    proEditsState: getProEditsState(),
    clipLutState: getClipLutStoreState(),
    karaokeSubtitleSnapshot: getKaraokeSubtitleStoreSnapshot(),
    colorCurvesSnapshot: getColorCurvesStoreSnapshot(),
    voiceCleanupState: getVoiceCleanupStoreState(),
    scenePresetsState: getScenePresetsState(),
    clipKeyerSnapshot: getClipKeyerStoreSnapshot(),
    clipMotionTrackingSnapshot: getClipMotionTrackingStoreSnapshot(),
  };
}

/**
 * Live React hook subscribing to all effect stores so `ExportModal` reflects
 * active preview-only vs Rust-backed effects immediately in real time.
 */
export function useExportParityAudit(
  projectId: string | null | undefined,
  timeline: TimelineSnapshotDto_Serialize | null | undefined,
  includeSubtitles = true,
): ExportParityAuditReport {
  const filmLookSnapshot = useFilmLookStore();
  const colorNodeGraphSnapshot = useColorNodeGraphStore();
  const proEditsState = useProEditsState();
  const clipLutState = useClipLutStore();
  const karaokeSubtitleSnapshot = useKaraokeSubtitleStore();
  const colorCurvesSnapshot = useColorCurvesStore();
  const voiceCleanupState = useVoiceCleanupStore();
  const scenePresetsState = useScenePresetsState();
  const clipKeyerSnapshot = useClipKeyerStore();
  const clipMotionTrackingSnapshot = useClipMotionTrackingStore();

  return useMemo(
    () =>
      auditExportEffectParity({
        projectId,
        timeline,
        includeSubtitles,
        filmLookSnapshot,
        colorNodeGraphSnapshot,
        proEditsState,
        clipLutState,
        karaokeSubtitleSnapshot,
        colorCurvesSnapshot,
        voiceCleanupState,
        scenePresetsState,
        clipKeyerSnapshot,
        clipMotionTrackingSnapshot,
      }),
    [
      clipKeyerSnapshot,
      clipLutState,
      clipMotionTrackingSnapshot,
      colorCurvesSnapshot,
      colorNodeGraphSnapshot,
      filmLookSnapshot,
      includeSubtitles,
      karaokeSubtitleSnapshot,
      proEditsState,
      projectId,
      scenePresetsState,
      timeline,
      voiceCleanupState,
    ],
  );
}
