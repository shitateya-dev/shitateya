import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import type {
  ClipColorAdjustmentDto,
  ClipTransformDto,
  EffectSpecDto_Serialize,
  TimelineBlendModeDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
  TransitionSpecDto,
} from "../../generated/bindings";
import { deriveWheelsFromClipAdjustment, type ThreeWayColorWheels } from "./colorWheelsModel";
import { type FilmLookSpec, normalizeFilmLookSpec } from "./filmLookEngine";
import type { StyledTransitionSpec } from "./proEditsStore";

export type ClipColorTagId =
  "none" | "rose" | "orange" | "apricot" | "lime" | "teal" | "blue" | "purple";

export interface ClipColorTagDefinition {
  readonly id: ClipColorTagId;
  readonly label: string;
  readonly shortLabel: string;
  readonly roleLabel: string;
  readonly swatchHex: string;
  readonly barAccentHex: string | null;
  readonly tintRgba: string;
}

export const CLIP_COLOR_TAGS: readonly ClipColorTagDefinition[] = [
  {
    id: "none",
    label: "既定",
    shortLabel: "既定",
    roleLabel: "タグなし",
    swatchHex: "#64748b",
    barAccentHex: null,
    tintRgba: "rgba(100, 116, 139, 0.22)",
  },
  {
    id: "rose",
    label: "ローズ / 注目",
    shortLabel: "ローズ",
    roleLabel: "注目",
    swatchHex: "#f43f5e",
    barAccentHex: "#fb7185",
    tintRgba: "rgba(244, 63, 94, 0.22)",
  },
  {
    id: "orange",
    label: "オレンジ / Bロール",
    shortLabel: "オレンジ",
    roleLabel: "Bロール",
    swatchHex: "#f97316",
    barAccentHex: "#fb923c",
    tintRgba: "rgba(249, 115, 22, 0.22)",
  },
  {
    id: "apricot",
    label: "アンバー / インタビュー",
    shortLabel: "アンバー",
    roleLabel: "インタビュー",
    swatchHex: "#f59e0b",
    barAccentHex: "#fbbf24",
    tintRgba: "rgba(245, 158, 11, 0.22)",
  },
  {
    id: "lime",
    label: "ライム / 写真",
    shortLabel: "ライム",
    roleLabel: "写真",
    swatchHex: "#84cc16",
    barAccentHex: "#a3e635",
    tintRgba: "rgba(132, 204, 22, 0.22)",
  },
  {
    id: "teal",
    label: "ティール / テロップ",
    shortLabel: "ティール",
    roleLabel: "テロップ",
    swatchHex: "#14b8a6",
    barAccentHex: "#2dd4bf",
    tintRgba: "rgba(20, 184, 166, 0.22)",
  },
  {
    id: "blue",
    label: "ブルー / メイン",
    shortLabel: "ブルー",
    roleLabel: "メイン",
    swatchHex: "#3b82f6",
    barAccentHex: "#60a5fa",
    tintRgba: "rgba(59, 130, 246, 0.22)",
  },
  {
    id: "purple",
    label: "パープル / 3D・演出",
    shortLabel: "パープル",
    roleLabel: "3D・演出",
    swatchHex: "#a855f7",
    barAccentHex: "#c084fc",
    tintRgba: "rgba(168, 85, 247, 0.22)",
  },
] as const;

const COLOR_TAG_BY_ID: Readonly<Record<ClipColorTagId, ClipColorTagDefinition>> =
  Object.fromEntries(CLIP_COLOR_TAGS.map((tag) => [tag.id, tag])) as Record<
    ClipColorTagId,
    ClipColorTagDefinition
  >;

export function isValidClipColorTagId(value: unknown): value is ClipColorTagId {
  return typeof value === "string" && Object.hasOwn(COLOR_TAG_BY_ID, value);
}

export function normalizeClipColorTagId(value: unknown): ClipColorTagId {
  return isValidClipColorTagId(value) ? value : "none";
}

export function getClipColorTagMeta(
  tagId: ClipColorTagId | null | undefined,
): ClipColorTagDefinition {
  if (!tagId || !Object.hasOwn(COLOR_TAG_BY_ID, tagId)) {
    return COLOR_TAG_BY_ID.none;
  }
  return COLOR_TAG_BY_ID[tagId];
}

export interface TaggedClipMatch {
  readonly trackId: string;
  readonly trackName: string;
  readonly clipId: string;
  readonly clipName: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly tagId: ClipColorTagId;
}

export function findClipsByColorTag(
  timeline: TimelineSnapshotDto_Serialize | null | undefined,
  clipTags: Readonly<Record<string, ClipColorTagId>>,
  tagId: ClipColorTagId,
): TaggedClipMatch[] {
  if (!timeline) return [];
  const matches: TaggedClipMatch[] = [];
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      const assigned = normalizeClipColorTagId(clipTags[clip.id]);
      if (assigned === tagId) {
        matches.push({
          trackId: track.id,
          trackName: track.name,
          clipId: clip.id,
          clipName: clip.name,
          startMs: clip.startMs,
          durationMs: clip.durationMs,
          tagId: assigned,
        });
      }
    }
  }
  return matches.sort((a, b) => a.startMs - b.startMs || a.clipId.localeCompare(b.clipId));
}

export function countClipsByColorTag(
  timeline: TimelineSnapshotDto_Serialize | null | undefined,
  clipTags: Readonly<Record<string, ClipColorTagId>>,
): Record<ClipColorTagId, number> {
  const counts: Record<ClipColorTagId, number> = {
    none: 0,
    rose: 0,
    orange: 0,
    apricot: 0,
    lime: 0,
    teal: 0,
    blue: 0,
    purple: 0,
  };
  if (!timeline) return counts;
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      const tag = normalizeClipColorTagId(clipTags[clip.id]);
      counts[tag] += 1;
    }
  }
  return counts;
}

export type ClipAttributeCategory =
  "colorGrade" | "transformCrop" | "opacityBlend" | "effects" | "transitions" | "audioGainFade";

export interface ClipAttributeCategoryMeta {
  readonly id: ClipAttributeCategory;
  readonly label: string;
  readonly shortLabel: string;
}

export const CLIP_ATTRIBUTE_CATEGORIES: readonly ClipAttributeCategoryMeta[] = [
  { id: "colorGrade", label: "色調・コントラスト", shortLabel: "色調" },
  { id: "transformCrop", label: "変形・切り抜き", shortLabel: "変形" },
  { id: "opacityBlend", label: "不透明度・描画モード", shortLabel: "不透明度" },
  { id: "effects", label: "エフェクト", shortLabel: "効果" },
  { id: "transitions", label: "切り替わり演出", shortLabel: "切替" },
  { id: "audioGainFade", label: "音量・フェード", shortLabel: "音量" },
] as const;

export interface ClipAttributeSelection {
  readonly colorGrade: boolean;
  readonly transformCrop: boolean;
  readonly opacityBlend: boolean;
  readonly effects: boolean;
  readonly transitions: boolean;
  readonly audioGainFade: boolean;
}

export const DEFAULT_CLIP_ATTRIBUTE_SELECTION: ClipAttributeSelection = Object.freeze({
  colorGrade: true,
  transformCrop: true,
  opacityBlend: true,
  effects: true,
  transitions: true,
  audioGainFade: true,
});

export function countSelectedAttributeCategories(selection: ClipAttributeSelection): number {
  let count = 0;
  for (const meta of CLIP_ATTRIBUTE_CATEGORIES) {
    if (selection[meta.id]) count += 1;
  }
  return count;
}

export function hasAnyAttributeSelected(selection: ClipAttributeSelection): boolean {
  return countSelectedAttributeCategories(selection) > 0;
}

export interface ClipTransformCropPayload {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
  readonly rotationDeg: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropWidth: number;
  readonly cropHeight: number;
  readonly fitMode: string | null;
}

export interface ClipOpacityBlendPayload {
  readonly opacity: number;
  readonly blendMode: TimelineBlendModeDto;
}

export interface ClipTransitionsPayload {
  readonly transitionIn: TransitionSpecDto | null;
  readonly transitionOut: TransitionSpecDto | null;
  readonly styledTransition: StyledTransitionSpec | null;
}

export interface ClipAudioGainFadePayload {
  readonly volumeDb: number;
  readonly audioGainDb: number;
  readonly fadeInMs: number;
  readonly fadeOutMs: number;
  readonly muted: boolean;
}

export interface ClipColorGradePayload {
  readonly adjustment: ClipColorAdjustmentDto;
  readonly colorWheels: ThreeWayColorWheels;
  readonly filmLook: FilmLookSpec | null;
}

export interface ClipAttributePayload {
  readonly colorGrade: ClipColorGradePayload;
  readonly transformCrop: ClipTransformCropPayload;
  readonly opacityBlend: ClipOpacityBlendPayload;
  readonly effects: readonly EffectSpecDto_Serialize[];
  readonly transitions: ClipTransitionsPayload;
  readonly audioGainFade: ClipAudioGainFadePayload;
}

export interface ExtractClipAttributeExtras {
  readonly filmLook?: FilmLookSpec | null;
  readonly styledTransition?: StyledTransitionSpec | null;
  readonly colorWheels?: ThreeWayColorWheels | null;
  readonly transitionOut?: TransitionSpecDto | null;
  readonly fitMode?: string | null;
  readonly audioFadeOverride?: {
    readonly fadeInMs?: number | null;
    readonly fadeOutMs?: number | null;
  } | null;
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function cloneAdjustment(adj: ClipColorAdjustmentDto | null | undefined): ClipColorAdjustmentDto {
  return {
    exposure: finiteOr(adj?.exposure, ZERO_CLIP_ADJUSTMENT.exposure ?? 0),
    contrast: finiteOr(adj?.contrast, ZERO_CLIP_ADJUSTMENT.contrast ?? 0),
    highlights: finiteOr(adj?.highlights, ZERO_CLIP_ADJUSTMENT.highlights ?? 0),
    shadows: finiteOr(adj?.shadows, ZERO_CLIP_ADJUSTMENT.shadows ?? 0),
    saturation: finiteOr(adj?.saturation, ZERO_CLIP_ADJUSTMENT.saturation ?? 0),
    temperature: finiteOr(adj?.temperature, ZERO_CLIP_ADJUSTMENT.temperature ?? 0),
    tint: finiteOr(adj?.tint, ZERO_CLIP_ADJUSTMENT.tint ?? 0),
  };
}

function cloneWheels(wheels: ThreeWayColorWheels): ThreeWayColorWheels {
  return {
    lift: { ...wheels.lift },
    gamma: { ...wheels.gamma },
    gain: { ...wheels.gain },
  };
}

function cloneEffect(effect: EffectSpecDto_Serialize): EffectSpecDto_Serialize {
  return {
    id: effect.id,
    kind: effect.kind,
    enabled: Boolean(effect.enabled),
    intensity: finiteOr(effect.intensity, 0.5),
    colorHex: effect.colorHex ?? null,
    secondary: effect.secondary ?? null,
  };
}

function cloneTransition(
  transition: TransitionSpecDto | null | undefined,
): TransitionSpecDto | null {
  if (!transition) return null;
  return {
    kind: transition.kind,
    durationMs: Math.max(0, Math.round(finiteOr(transition.durationMs, 500))),
  };
}

function cloneStyledTransition(
  spec: StyledTransitionSpec | null | undefined,
  clipIdOverride?: string,
): StyledTransitionSpec | null {
  if (!spec) return null;
  return {
    clipId: clipIdOverride ?? spec.clipId,
    style: spec.style,
    durationMs: Math.max(0, Math.round(finiteOr(spec.durationMs, 500))),
    intensity: finiteOr(spec.intensity, 1.0),
    colorHex: spec.colorHex ?? null,
    angleDeg: spec.angleDeg ?? null,
  };
}

export function extractClipAttributePayload(
  clip: TimelineClipDto_Serialize,
  extras?: ExtractClipAttributeExtras,
): ClipAttributePayload {
  const adjustment = cloneAdjustment(clip.adjustment);
  const colorWheels = cloneWheels(
    extras?.colorWheels ?? deriveWheelsFromClipAdjustment(adjustment),
  );
  const filmLook = extras?.filmLook ? normalizeFilmLookSpec(extras.filmLook) : null;

  const transform = clip.transform ?? DEFAULT_CLIP_TRANSFORM;
  const resolvedVolumeDb = finiteOr(clip.volumeDb, 0);
  const resolvedAudioGainDb = finiteOr(clip.audioGainDb, resolvedVolumeDb);
  const resolvedFadeInMs = Math.max(
    0,
    Math.round(finiteOr(extras?.audioFadeOverride?.fadeInMs, finiteOr(clip.fadeInMs, 0))),
  );
  const resolvedFadeOutMs = Math.max(
    0,
    Math.round(finiteOr(extras?.audioFadeOverride?.fadeOutMs, finiteOr(clip.fadeOutMs, 0))),
  );

  return {
    colorGrade: {
      adjustment,
      colorWheels,
      filmLook,
    },
    transformCrop: {
      panX: finiteOr(transform.panX, DEFAULT_CLIP_TRANSFORM.panX ?? 0),
      panY: finiteOr(transform.panY, DEFAULT_CLIP_TRANSFORM.panY ?? 0),
      zoom: finiteOr(transform.zoom, DEFAULT_CLIP_TRANSFORM.zoom ?? 1),
      rotationDeg: finiteOr(transform.rotationDeg, DEFAULT_CLIP_TRANSFORM.rotationDeg ?? 0),
      cropX: finiteOr(transform.cropX, DEFAULT_CLIP_TRANSFORM.cropX ?? 0),
      cropY: finiteOr(transform.cropY, DEFAULT_CLIP_TRANSFORM.cropY ?? 0),
      cropWidth: finiteOr(transform.cropWidth, DEFAULT_CLIP_TRANSFORM.cropWidth ?? 1),
      cropHeight: finiteOr(transform.cropHeight, DEFAULT_CLIP_TRANSFORM.cropHeight ?? 1),
      fitMode: extras?.fitMode ?? null,
    },
    opacityBlend: {
      opacity: Math.max(0, Math.min(1, finiteOr(transform.opacity, 1))),
      blendMode: clip.blendMode ?? "normal",
    },
    effects: clip.effects.map(cloneEffect),
    transitions: {
      transitionIn: cloneTransition(clip.transitionIn),
      transitionOut: cloneTransition(extras?.transitionOut),
      styledTransition: cloneStyledTransition(extras?.styledTransition),
    },
    audioGainFade: {
      volumeDb: resolvedVolumeDb,
      audioGainDb: resolvedAudioGainDb,
      fadeInMs: resolvedFadeInMs,
      fadeOutMs: resolvedFadeOutMs,
      muted: Boolean(clip.muted),
    },
  };
}

export interface TargetClipAttributeExtras {
  readonly filmLook?: FilmLookSpec | null;
  readonly styledTransition?: StyledTransitionSpec | null;
}

export interface AppliedClipAttributeResult {
  readonly clip: TimelineClipDto_Serialize;
  readonly filmLook: FilmLookSpec | null;
  readonly styledTransition: StyledTransitionSpec | null;
  readonly appliedCategories: readonly ClipAttributeCategory[];
  readonly changedAdjustment: boolean;
  readonly changedTransform: boolean;
  readonly changedBlendMode: boolean;
  readonly changedEffects: boolean;
  readonly changedTransition: boolean;
  readonly changedAudio: boolean;
}

export function applyClipAttributesToTarget(
  targetClip: TimelineClipDto_Serialize,
  payload: ClipAttributePayload,
  selection: ClipAttributeSelection,
  targetExtras?: TargetClipAttributeExtras,
): AppliedClipAttributeResult {
  const appliedCategories: ClipAttributeCategory[] = [];
  for (const meta of CLIP_ATTRIBUTE_CATEGORIES) {
    if (selection[meta.id]) {
      appliedCategories.push(meta.id);
    }
  }

  const baseTransform: ClipTransformDto = {
    cropX: finiteOr(targetClip.transform?.cropX, DEFAULT_CLIP_TRANSFORM.cropX ?? 0),
    cropY: finiteOr(targetClip.transform?.cropY, DEFAULT_CLIP_TRANSFORM.cropY ?? 0),
    cropWidth: finiteOr(targetClip.transform?.cropWidth, DEFAULT_CLIP_TRANSFORM.cropWidth ?? 1),
    cropHeight: finiteOr(targetClip.transform?.cropHeight, DEFAULT_CLIP_TRANSFORM.cropHeight ?? 1),
    zoom: finiteOr(targetClip.transform?.zoom, DEFAULT_CLIP_TRANSFORM.zoom ?? 1),
    panX: finiteOr(targetClip.transform?.panX, DEFAULT_CLIP_TRANSFORM.panX ?? 0),
    panY: finiteOr(targetClip.transform?.panY, DEFAULT_CLIP_TRANSFORM.panY ?? 0),
    rotationDeg: finiteOr(
      targetClip.transform?.rotationDeg,
      DEFAULT_CLIP_TRANSFORM.rotationDeg ?? 0,
    ),
    opacity: finiteOr(targetClip.transform?.opacity, DEFAULT_CLIP_TRANSFORM.opacity ?? 1),
  };

  const nextTransform: ClipTransformDto = {
    cropX: selection.transformCrop ? payload.transformCrop.cropX : baseTransform.cropX,
    cropY: selection.transformCrop ? payload.transformCrop.cropY : baseTransform.cropY,
    cropWidth: selection.transformCrop ? payload.transformCrop.cropWidth : baseTransform.cropWidth,
    cropHeight: selection.transformCrop
      ? payload.transformCrop.cropHeight
      : baseTransform.cropHeight,
    zoom: selection.transformCrop ? payload.transformCrop.zoom : baseTransform.zoom,
    panX: selection.transformCrop ? payload.transformCrop.panX : baseTransform.panX,
    panY: selection.transformCrop ? payload.transformCrop.panY : baseTransform.panY,
    rotationDeg: selection.transformCrop
      ? payload.transformCrop.rotationDeg
      : baseTransform.rotationDeg,
    opacity: selection.opacityBlend ? payload.opacityBlend.opacity : baseTransform.opacity,
  };

  const nextAdjustment: ClipColorAdjustmentDto = selection.colorGrade
    ? cloneAdjustment(payload.colorGrade.adjustment)
    : cloneAdjustment(targetClip.adjustment);

  const nextBlendMode: TimelineBlendModeDto | undefined = selection.opacityBlend
    ? payload.opacityBlend.blendMode
    : targetClip.blendMode;

  const nextEffects: EffectSpecDto_Serialize[] = selection.effects
    ? payload.effects.map((fx, index) => ({
        ...cloneEffect(fx),
        id: `eff_paste_${targetClip.id}_${index}_${fx.kind}`,
      }))
    : targetClip.effects.map(cloneEffect);

  const nextTransitionIn: TransitionSpecDto | null = selection.transitions
    ? cloneTransition(payload.transitions.transitionIn)
    : cloneTransition(targetClip.transitionIn);

  const nextVolumeDb = selection.audioGainFade
    ? payload.audioGainFade.volumeDb
    : targetClip.volumeDb;
  const nextAudioGainDb = selection.audioGainFade
    ? payload.audioGainFade.audioGainDb
    : targetClip.audioGainDb;
  const nextFadeInMs = selection.audioGainFade
    ? payload.audioGainFade.fadeInMs
    : targetClip.fadeInMs;
  const nextFadeOutMs = selection.audioGainFade
    ? payload.audioGainFade.fadeOutMs
    : targetClip.fadeOutMs;
  const nextMuted = selection.audioGainFade
    ? payload.audioGainFade.muted
    : Boolean(targetClip.muted);

  const nextFilmLook: FilmLookSpec | null = selection.colorGrade
    ? payload.colorGrade.filmLook
      ? normalizeFilmLookSpec(payload.colorGrade.filmLook)
      : null
    : targetExtras?.filmLook
      ? normalizeFilmLookSpec(targetExtras.filmLook)
      : null;

  const nextStyledTransition: StyledTransitionSpec | null = selection.transitions
    ? cloneStyledTransition(payload.transitions.styledTransition, targetClip.id)
    : cloneStyledTransition(targetExtras?.styledTransition, targetClip.id);

  const nextClip: TimelineClipDto_Serialize = {
    ...targetClip,
    transform: nextTransform,
    adjustment: nextAdjustment,
    transitionIn: nextTransitionIn,
    effects: nextEffects,
    volumeDb: nextVolumeDb,
    audioGainDb: nextAudioGainDb,
    fadeInMs: nextFadeInMs,
    fadeOutMs: nextFadeOutMs,
    muted: nextMuted,
    ...(nextBlendMode !== undefined ? { blendMode: nextBlendMode } : {}),
  };

  return {
    clip: nextClip,
    filmLook: nextFilmLook,
    styledTransition: nextStyledTransition,
    appliedCategories,
    changedAdjustment: selection.colorGrade,
    changedTransform: selection.transformCrop || selection.opacityBlend,
    changedBlendMode: selection.opacityBlend,
    changedEffects: selection.effects,
    changedTransition: selection.transitions,
    changedAudio: selection.audioGainFade,
  };
}

export interface TrackGapSegment {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly beforeClipId: string | null;
  readonly afterClipId: string;
  readonly isLeadingGap: boolean;
}

export interface TrackGapAnalysis {
  readonly trackId: string;
  readonly trackName: string;
  readonly gaps: readonly TrackGapSegment[];
  readonly gapCount: number;
  readonly totalGapMs: number;
}

export interface GapCloseShift {
  readonly trackId: string;
  readonly clipId: string;
  readonly clipName: string;
  readonly fromStartMs: number;
  readonly toStartMs: number;
  readonly deltaMs: number;
}

export interface GapCloseOriginalPosition {
  readonly trackId: string;
  readonly clipId: string;
  readonly clipName: string;
  readonly startMs: number;
}

export interface GapCloseUndoSnapshot {
  readonly trackId: string;
  readonly trackName: string;
  readonly closedGapCount: number;
  readonly reclaimedMs: number;
  readonly createdAtMs: number;
  readonly originalPositions: readonly GapCloseOriginalPosition[];
}

export interface CloseGapsPlan {
  readonly trackId: string;
  readonly trackName: string;
  readonly gaps: readonly TrackGapSegment[];
  readonly shifts: readonly GapCloseShift[];
  readonly totalReclaimedMs: number;
  readonly undoSnapshot: GapCloseUndoSnapshot | null;
}

export interface GapAnalysisOptions {
  readonly includeLeadingGap?: boolean;
  readonly minGapMs?: number;
}

function sortClipsForGapAnalysis(
  clips: readonly TimelineClipDto_Serialize[],
): TimelineClipDto_Serialize[] {
  return [...clips].sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
}

export function detectTrackGaps(
  track: TimelineTrackDto_Serialize | null | undefined,
  options?: GapAnalysisOptions,
): TrackGapAnalysis {
  if (!track) {
    return {
      trackId: "",
      trackName: "",
      gaps: [],
      gapCount: 0,
      totalGapMs: 0,
    };
  }

  const includeLeadingGap = Boolean(options?.includeLeadingGap);
  const minGapMs =
    typeof options?.minGapMs === "number" && Number.isFinite(options.minGapMs)
      ? Math.max(0, options.minGapMs)
      : 1;

  const sorted = sortClipsForGapAnalysis(track.clips);
  if (sorted.length === 0) {
    return {
      trackId: track.id,
      trackName: track.name,
      gaps: [],
      gapCount: 0,
      totalGapMs: 0,
    };
  }

  const gaps: TrackGapSegment[] = [];
  let totalGapMs = 0;

  const first = sorted[0];
  if (includeLeadingGap && first.startMs > minGapMs) {
    const durationMs = Math.round(first.startMs);
    gaps.push({
      index: gaps.length,
      startMs: 0,
      endMs: Math.round(first.startMs),
      durationMs,
      beforeClipId: null,
      afterClipId: first.id,
      isLeadingGap: true,
    });
    totalGapMs += durationMs;
  }

  let cursorEndMs = first.startMs + Math.max(0, first.durationMs);
  let lastEndingClipId = first.id;

  for (let i = 1; i < sorted.length; i += 1) {
    const clip = sorted[i];
    const gapMs = clip.startMs - cursorEndMs;
    if (gapMs > minGapMs) {
      const roundedDuration = Math.round(gapMs);
      gaps.push({
        index: gaps.length,
        startMs: Math.round(cursorEndMs),
        endMs: Math.round(clip.startMs),
        durationMs: roundedDuration,
        beforeClipId: lastEndingClipId,
        afterClipId: clip.id,
        isLeadingGap: false,
      });
      totalGapMs += roundedDuration;
    }

    const clipEndMs = clip.startMs + Math.max(0, clip.durationMs);
    if (clipEndMs >= cursorEndMs) {
      cursorEndMs = clipEndMs;
      lastEndingClipId = clip.id;
    }
  }

  return {
    trackId: track.id,
    trackName: track.name,
    gaps,
    gapCount: gaps.length,
    totalGapMs,
  };
}

export function computeCloseGapsPlan(
  track: TimelineTrackDto_Serialize | null | undefined,
  options?: GapAnalysisOptions,
): CloseGapsPlan {
  const analysis = detectTrackGaps(track, options);
  if (!track || analysis.gapCount === 0) {
    return {
      trackId: analysis.trackId,
      trackName: analysis.trackName,
      gaps: analysis.gaps,
      shifts: [],
      totalReclaimedMs: 0,
      undoSnapshot: null,
    };
  }

  const includeLeadingGap = Boolean(options?.includeLeadingGap);
  const minGapMs =
    typeof options?.minGapMs === "number" && Number.isFinite(options.minGapMs)
      ? Math.max(0, options.minGapMs)
      : 1;

  const sorted = sortClipsForGapAnalysis(track.clips);
  const shifts: GapCloseShift[] = [];
  const originalPositions: GapCloseOriginalPosition[] = [];

  let accumulatedClosedMs = 0;
  let prevMaxEndMs = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const clip = sorted[i];
    if (i === 0) {
      if (includeLeadingGap && clip.startMs > minGapMs) {
        accumulatedClosedMs += clip.startMs;
      }
      prevMaxEndMs = clip.startMs + Math.max(0, clip.durationMs);
    } else {
      const gapMs = clip.startMs - prevMaxEndMs;
      if (gapMs > minGapMs) {
        accumulatedClosedMs += gapMs;
      }
      prevMaxEndMs = Math.max(prevMaxEndMs, clip.startMs + Math.max(0, clip.durationMs));
    }

    const toStartMs = Math.max(0, Math.round(clip.startMs - accumulatedClosedMs));
    const deltaMs = toStartMs - clip.startMs;
    if (deltaMs !== 0) {
      shifts.push({
        trackId: track.id,
        clipId: clip.id,
        clipName: clip.name,
        fromStartMs: clip.startMs,
        toStartMs,
        deltaMs,
      });
      originalPositions.push({
        trackId: track.id,
        clipId: clip.id,
        clipName: clip.name,
        startMs: clip.startMs,
      });
    }
  }

  const totalReclaimedMs = Math.round(accumulatedClosedMs);
  const undoSnapshot: GapCloseUndoSnapshot | null =
    shifts.length > 0
      ? {
          trackId: track.id,
          trackName: track.name,
          closedGapCount: analysis.gapCount,
          reclaimedMs: totalReclaimedMs,
          createdAtMs: Date.now(),
          originalPositions,
        }
      : null;

  return {
    trackId: track.id,
    trackName: track.name,
    gaps: analysis.gaps,
    shifts,
    totalReclaimedMs,
    undoSnapshot,
  };
}

/**
 * Returns restore moves ordered from rightmost original position to leftmost,
 * preventing temporary clip overlap while moving clips back to the right.
 */
export function buildUndoGapCloseMoves(
  snapshot: GapCloseUndoSnapshot | null | undefined,
): GapCloseOriginalPosition[] {
  if (!snapshot) return [];
  return [...snapshot.originalPositions].sort(
    (a, b) => b.startMs - a.startMs || a.clipId.localeCompare(b.clipId),
  );
}

export function formatGapDurationSeconds(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  return `${(safeMs / 1000).toFixed(2)}秒`;
}
