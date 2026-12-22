import { useSyncExternalStore } from "react";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import type {
  ClipColorAdjustmentDto,
  ClipSceneSettingRefsDto_Serialize,
  ClipTransformDto,
  CompoundInstanceMetaDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
  TrackKindDto,
  TransitionSpecDto,
} from "../../generated/bindings";
import type { ClipRef } from "./timelineEditingMath";

export type SequenceClipRef = ClipRef;

export type SequencePresetId = "landscape_16_9" | "vertical_9_16" | "square_1_1" | "uhd_4k_16_9";

export interface SequencePresetSpec {
  id: SequencePresetId;
  label: string;
  shortLabel: string;
  aspectLabel: string;
  width: number;
  height: number;
  fps: number;
  description: string;
}

export const SEQUENCE_PRESETS: readonly SequencePresetSpec[] = [
  {
    id: "landscape_16_9",
    label: "16:9 横型本編 1920×1080",
    shortLabel: "16:9 本編",
    aspectLabel: "16:9",
    width: 1920,
    height: 1080,
    fps: 30,
    description: "YouTube・解説動画の標準フルHD横型シーケンス",
  },
  {
    id: "vertical_9_16",
    label: "9:16 縦型ショート 1080×1920",
    shortLabel: "9:16 ショート",
    aspectLabel: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    description: "Shorts・Reels・TikTok向けの縦型シーケンス",
  },
  {
    id: "square_1_1",
    label: "1:1 正方形 1080×1080",
    shortLabel: "1:1 正方形",
    aspectLabel: "1:1",
    width: 1080,
    height: 1080,
    fps: 30,
    description: "SNSフィード・プロモーション向け正方形シーケンス",
  },
  {
    id: "uhd_4k_16_9",
    label: "4K UHD 3840×2160",
    shortLabel: "4K UHD",
    aspectLabel: "4K 16:9",
    width: 3840,
    height: 2160,
    fps: 30,
    description: "高精細マスター書き出し向けの4K横型シーケンス",
  },
] as const;

export const COMPOUND_SOURCE_PREFIX = "compound://";
export const DEFAULT_COMPOUND_ACCENT_HEX = "#8b5cf6";

export interface CompoundChildClipSpec {
  originalTrackId: string;
  originalTrackName: string;
  originalTrackKind: TrackKindDto;
  /** 複合クリップ先頭 (0ms) からの相対開始位置 (ms) */
  relativeStartMs: number;
  /** 相対位置を startMs として保持する内包クリップ */
  clip: TimelineClipDto_Serialize;
}

export interface CompoundClipSpec {
  id: string;
  name: string;
  hostTrackId: string;
  hostClipId: string;
  startMs: number;
  durationMs: number;
  nestedTracks: TimelineTrackDto_Serialize[];
  containedClips: CompoundChildClipSpec[];
  transform: ClipTransformDto;
  adjustment: ClipColorAdjustmentDto;
  transitionIn: TransitionSpecDto | null;
  accentHex: string;
  revision: number;
}

export interface CompoundBreadcrumbEntry {
  compoundId: string;
  name: string;
  hostTrackId: string;
  startMs: number;
  durationMs: number;
}

export interface SequenceReframeMetadata {
  sourceSequenceId: string;
  sourceAspectLabel: string;
  targetAspectLabel: string;
  cropWidth: number;
  cropX: number;
  reframedClipCount: number;
  focusPanX: number;
  focusPanY: number;
}

export interface ProjectSequenceSpec {
  id: string;
  name: string;
  presetId: SequencePresetId;
  width: number;
  height: number;
  fps: number;
  aspectLabel: string;
  tracks: TimelineTrackDto_Serialize[];
  totalDurationMs: number;
  playheadMs: number;
  compoundClips: Record<string, CompoundClipSpec>;
  compoundInstanceMetadata?: Record<string, CompoundInstanceMetaDto_Serialize>;
  reframeMeta: SequenceReframeMetadata | null;
  revision: number;
}

export interface CompoundUsageEntry {
  trackId: string;
  clipId: string;
  clipName: string;
  startMs: number;
  durationMs: number;
  usageLabel: string | null;
  episodeLabel: string | null;
  sceneSettingRefs: ClipSceneSettingRefsDto_Serialize | null;
}

export interface CompoundUsageSummary {
  compoundId: string;
  compoundName: string;
  isShared: boolean;
  usageCount: number;
  affectedEpisodes: string[];
  usages: CompoundUsageEntry[];
}

export interface PlaceCompoundReferenceOptions {
  targetTrackId?: string;
  startMs?: number;
  clipId?: string;
  name?: string;
  usageLabel?: string;
  episodeLabel?: string;
  sceneSettingRefs?: ClipSceneSettingRefsDto_Serialize;
}

export interface DuplicateCompoundIndependentOptions {
  sourceClipId?: string;
  targetTrackId?: string;
  startMs?: number;
  newCompoundId?: string;
  newClipId?: string;
  name?: string;
  usageLabel?: string;
  episodeLabel?: string;
  sceneSettingRefsOverride?: ClipSceneSettingRefsDto_Serialize;
}

export interface ProjectSequencesState {
  projectId: string;
  sequences: ProjectSequenceSpec[];
  activeSequenceId: string;
  breadcrumbStack: CompoundBreadcrumbEntry[];
  lastMessage: string | null;
}

export interface ActiveEditableContext {
  sequence: ProjectSequenceSpec;
  currentCompound: CompoundClipSpec | null;
  tracks: TimelineTrackDto_Serialize[];
  totalDurationMs: number;
  depth: number;
  breadcrumbLabels: string[];
}

export interface CreateSequenceOptions {
  id?: string;
  name?: string;
  presetId: SequencePresetId;
  activate?: boolean;
  tracks?: TimelineTrackDto_Serialize[];
}

export interface DuplicateSequenceOptions {
  id?: string;
  name?: string;
  presetId?: SequencePresetId;
  activate?: boolean;
}

export interface ReframeToVerticalShortOptions {
  id?: string;
  name?: string;
  focusPanX?: number;
  focusPanY?: number;
  maxDurationMs?: number;
  subtitleFontScale?: number;
  activate?: boolean;
}

export interface NestCompoundOptions {
  compoundId?: string;
  name?: string;
  transform?: Partial<ClipTransformDto>;
  adjustment?: Partial<ClipColorAdjustmentDto>;
  transitionIn?: TransitionSpecDto | null;
  accentHex?: string;
}

export interface UpdateCompoundStylePatch {
  name?: string;
  transform?: Partial<ClipTransformDto>;
  adjustment?: Partial<ClipColorAdjustmentDto>;
  transitionIn?: TransitionSpecDto | null;
}

export interface DecomposeCompoundOptions {
  bakeCompoundStyle?: boolean;
  targetClipId?: string;
}

let idSequenceCounter = 1;

function nextGeneratedId(prefix: string): string {
  const num = idSequenceCounter;
  idSequenceCounter += 1;
  return `${prefix}_${num}`;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function sanitizeMs(rawMs: number, min = 0): number {
  if (!Number.isFinite(rawMs)) return min;
  return Math.max(min, Math.round(rawMs));
}

function cloneClip(clip: TimelineClipDto_Serialize): TimelineClipDto_Serialize {
  return {
    ...clip,
    transform: { ...clip.transform },
    adjustment: { ...clip.adjustment },
    transitionIn: clip.transitionIn ? { ...clip.transitionIn } : null,
    keyframes: clip.keyframes.map((kf) => ({ ...kf })),
    effects: clip.effects.map((fx) => ({ ...fx })),
    ...(clip.sceneSettingRefs
      ? {
          sceneSettingRefs: {
            ...clip.sceneSettingRefs,
            characterIds: [...clip.sceneSettingRefs.characterIds],
          },
        }
      : {}),
  };
}

function cloneTrack(track: TimelineTrackDto_Serialize): TimelineTrackDto_Serialize {
  return {
    ...track,
    clips: track.clips.map(cloneClip),
    subtitleCues: track.subtitleCues.map((cue) => ({
      ...cue,
      style: { ...cue.style },
    })),
  };
}

function cloneCompoundSpec(compound: CompoundClipSpec): CompoundClipSpec {
  return {
    ...compound,
    nestedTracks: compound.nestedTracks.map(cloneTrack),
    containedClips: compound.containedClips.map((entry) => ({
      ...entry,
      clip: cloneClip(entry.clip),
    })),
    transform: { ...compound.transform },
    adjustment: { ...compound.adjustment },
    transitionIn: compound.transitionIn ? { ...compound.transitionIn } : null,
  };
}

function cloneSequence(sequence: ProjectSequenceSpec): ProjectSequenceSpec {
  const compoundClips: Record<string, CompoundClipSpec> = {};
  for (const [id, spec] of Object.entries(sequence.compoundClips)) {
    compoundClips[id] = cloneCompoundSpec(spec);
  }
  const compoundInstanceMetadata: Record<string, CompoundInstanceMetaDto_Serialize> | undefined =
    sequence.compoundInstanceMetadata
      ? Object.fromEntries(
          Object.entries(sequence.compoundInstanceMetadata).map(([k, v]) => [k, { ...v }]),
        )
      : undefined;
  return {
    ...sequence,
    tracks: sequence.tracks.map(cloneTrack),
    compoundClips,
    ...(compoundInstanceMetadata ? { compoundInstanceMetadata } : {}),
    reframeMeta: sequence.reframeMeta ? { ...sequence.reframeMeta } : null,
  };
}

export function findSequencePreset(presetId: SequencePresetId): SequencePresetSpec {
  return SEQUENCE_PRESETS.find((preset) => preset.id === presetId) ?? SEQUENCE_PRESETS[0];
}

export function inferSequencePresetId(width: number, height: number): SequencePresetId {
  if (height > width) return "vertical_9_16";
  if (Math.abs(width - height) <= 16) return "square_1_1";
  if (width >= 3200 || height >= 1800) return "uhd_4k_16_9";
  return "landscape_16_9";
}

export function createDefaultSequenceTracks(): TimelineTrackDto_Serialize[] {
  return [
    {
      id: "v1",
      name: "V1 メイン映像",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      gainDb: 0,
      pan: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "v2",
      name: "V2 オーバーレイ",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      gainDb: 0,
      pan: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "a_bgm",
      name: "A1 BGM",
      kind: "audio_bgm",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      gainDb: 0,
      pan: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "a_ambient",
      name: "A2 現場音・声",
      kind: "audio_ambient",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      gainDb: 0,
      pan: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "a_sfx",
      name: "A3 効果音",
      kind: "audio_sfx",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      gainDb: 0,
      pan: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "sub_1",
      name: "S1 字幕",
      kind: "subtitle",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: null,
      gainDb: null,
      pan: null,
      clips: [],
      subtitleCues: [],
    },
  ];
}

export function computeTracksDurationMs(tracks: readonly TimelineTrackDto_Serialize[]): number {
  let maxEndMs = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      maxEndMs = Math.max(maxEndMs, sanitizeMs(clip.startMs) + sanitizeMs(clip.durationMs, 1));
    }
    for (const cue of track.subtitleCues) {
      maxEndMs = Math.max(maxEndMs, sanitizeMs(cue.endMs));
    }
  }
  return maxEndMs;
}

export function isCompoundProxyClip(clip: Pick<TimelineClipDto_Serialize, "sourcePath">): boolean {
  return clip.sourcePath.startsWith(COMPOUND_SOURCE_PREFIX);
}

export function extractCompoundIdFromClip(
  clip: Pick<TimelineClipDto_Serialize, "id" | "sourcePath">,
): string | null {
  if (!isCompoundProxyClip(clip)) return null;
  const extracted = clip.sourcePath.slice(COMPOUND_SOURCE_PREFIX.length).trim();
  return extracted || clip.id;
}

function buildContainedClipsFromTracks(
  nestedTracks: readonly TimelineTrackDto_Serialize[],
): CompoundChildClipSpec[] {
  const entries: CompoundChildClipSpec[] = [];
  for (const track of nestedTracks) {
    for (const clip of track.clips) {
      entries.push({
        originalTrackId: track.id,
        originalTrackName: track.name,
        originalTrackKind: track.kind,
        relativeStartMs: sanitizeMs(clip.startMs),
        clip: cloneClip(clip),
      });
    }
  }
  entries.sort((a, b) => a.relativeStartMs - b.relativeStartMs);
  return entries;
}

export function composeCompoundTransform(
  child: ClipTransformDto,
  compound: ClipTransformDto,
): ClipTransformDto {
  const childZoom = child.zoom ?? 1;
  const compZoom = compound.zoom ?? 1;
  const childOpacity = child.opacity ?? 1;
  const compOpacity = compound.opacity ?? 1;
  return {
    cropX: child.cropX ?? compound.cropX ?? 0,
    cropY: child.cropY ?? compound.cropY ?? 0,
    cropWidth: child.cropWidth ?? compound.cropWidth ?? 1,
    cropHeight: child.cropHeight ?? compound.cropHeight ?? 1,
    zoom: Number(clampNumber(childZoom * compZoom, 0.1, 10).toFixed(4)),
    panX: Number(clampNumber((child.panX ?? 0) + (compound.panX ?? 0), -4, 4).toFixed(4)),
    panY: Number(clampNumber((child.panY ?? 0) + (compound.panY ?? 0), -4, 4).toFixed(4)),
    rotationDeg: Number(((child.rotationDeg ?? 0) + (compound.rotationDeg ?? 0)).toFixed(2)),
    opacity: Number(clampNumber(childOpacity * compOpacity, 0, 1).toFixed(4)),
  };
}

export function composeCompoundAdjustment(
  child: ClipColorAdjustmentDto,
  compound: ClipColorAdjustmentDto,
): ClipColorAdjustmentDto {
  const add = (a: number | null, b: number | null): number =>
    Number(clampNumber((a ?? 0) + (b ?? 0), -2, 2).toFixed(4));
  return {
    exposure: add(child.exposure, compound.exposure),
    contrast: add(child.contrast, compound.contrast),
    highlights: add(child.highlights, compound.highlights),
    shadows: add(child.shadows, compound.shadows),
    saturation: add(child.saturation, compound.saturation),
    temperature: add(child.temperature, compound.temperature),
    tint: add(child.tint, compound.tint),
  };
}

export function hydrateCompoundClipsFromTimelineSnapshot(
  timeline: TimelineSnapshotDto_Serialize,
): Record<string, CompoundClipSpec> {
  const defs = timeline.compoundDefinitions;
  if (!defs) return {};
  const result: Record<string, CompoundClipSpec> = {};
  for (const [compoundId, def] of Object.entries(defs)) {
    if (!def) continue;
    let hostTrackId = timeline.tracks[0]?.id ?? "v1";
    let hostClip: TimelineClipDto_Serialize | null = null;
    for (const track of timeline.tracks) {
      const found = track.clips.find(
        (clip) =>
          clip.compoundClipId === compoundId ||
          clip.id === compoundId ||
          clip.sourcePath === `${COMPOUND_SOURCE_PREFIX}${compoundId}`,
      );
      if (found) {
        hostTrackId = track.id;
        hostClip = found;
        break;
      }
    }
    const nestedTracks = def.tracks.map(cloneTrack);
    result[compoundId] = {
      id: def.id,
      name: def.name,
      hostTrackId,
      hostClipId: hostClip?.id ?? def.id,
      startMs: hostClip ? sanitizeMs(hostClip.startMs) : 0,
      durationMs: Math.max(1, sanitizeMs(hostClip?.durationMs ?? def.durationMs, 1)),
      nestedTracks,
      containedClips: buildContainedClipsFromTracks(nestedTracks),
      transform: hostClip ? { ...hostClip.transform } : { ...DEFAULT_CLIP_TRANSFORM },
      adjustment: hostClip ? { ...hostClip.adjustment } : { ...ZERO_CLIP_ADJUSTMENT },
      transitionIn: hostClip?.transitionIn ? { ...hostClip.transitionIn } : null,
      accentHex: DEFAULT_COMPOUND_ACCENT_HEX,
      revision: Math.max(1, def.revision),
    };
  }
  return result;
}

export function createSequenceFromTimelineSnapshot(
  timeline: TimelineSnapshotDto_Serialize,
  options?: { id?: string; name?: string; presetId?: SequencePresetId },
): ProjectSequenceSpec {
  const presetId = options?.presetId ?? inferSequencePresetId(timeline.width, timeline.height);
  const preset = findSequencePreset(presetId);
  const tracks = timeline.tracks.map(cloneTrack);
  const compoundClips = hydrateCompoundClipsFromTimelineSnapshot(timeline);
  const compoundInstanceMetadata = timeline.compoundInstanceMetadata
    ? Object.fromEntries(
        Object.entries(timeline.compoundInstanceMetadata)
          .filter((entry): entry is [string, CompoundInstanceMetaDto_Serialize] =>
            Boolean(entry[1]),
          )
          .map(([k, v]) => [k, { ...v }]),
      )
    : undefined;
  return {
    id: options?.id?.trim() || nextGeneratedId("seq"),
    name: options?.name?.trim() || "メイン本編",
    presetId,
    width: timeline.width > 0 ? timeline.width : preset.width,
    height: timeline.height > 0 ? timeline.height : preset.height,
    fps: timeline.fps > 0 ? timeline.fps : preset.fps,
    aspectLabel: preset.aspectLabel,
    tracks,
    totalDurationMs: Math.max(timeline.totalDurationMs, computeTracksDurationMs(tracks)),
    playheadMs: 0,
    compoundClips,
    ...(compoundInstanceMetadata && Object.keys(compoundInstanceMetadata).length > 0
      ? { compoundInstanceMetadata }
      : {}),
    reframeMeta: null,
    revision: Math.max(1, timeline.revision),
  };
}

export function getCompoundUsageSummary(
  sequence: ProjectSequenceSpec,
  compoundId: string,
  fallbackEpisodeLabel?: string,
): CompoundUsageSummary | null {
  const spec = sequence.compoundClips[compoundId];
  if (!spec) return null;
  const usages: CompoundUsageEntry[] = [];
  const affectedEpisodes: string[] = [];
  const seenEpisodes = new Set<string>();
  const metaMap = sequence.compoundInstanceMetadata ?? {};

  for (const track of sequence.tracks) {
    for (const clip of track.clips) {
      const cid = clip.compoundClipId ?? extractCompoundIdFromClip(clip);
      if (cid !== compoundId) continue;
      const meta = metaMap[clip.id];
      const ep = meta?.episodeLabel?.trim() || fallbackEpisodeLabel?.trim() || null;
      if (ep && !seenEpisodes.has(ep)) {
        seenEpisodes.add(ep);
        affectedEpisodes.push(ep);
      }
      usages.push({
        trackId: track.id,
        clipId: clip.id,
        clipName: clip.name,
        startMs: sanitizeMs(clip.startMs),
        durationMs: Math.max(1, sanitizeMs(clip.durationMs, 1)),
        usageLabel: meta?.usageLabel?.trim() || null,
        episodeLabel: ep,
        sceneSettingRefs: clip.sceneSettingRefs ?? null,
      });
    }
  }
  usages.sort((a, b) => a.startMs - b.startMs || a.clipId.localeCompare(b.clipId));
  return {
    compoundId: spec.id,
    compoundName: spec.name,
    isShared: usages.length > 1,
    usageCount: usages.length,
    affectedEpisodes,
    usages,
  };
}

export function findNextNonOverlappingStartMs(
  track: Pick<TimelineTrackDto_Serialize, "clips">,
  durationMs: number,
  preferredStartMs?: number,
): number {
  const safeDuration = Math.max(1, sanitizeMs(durationMs, 1));
  if (preferredStartMs !== undefined) {
    const start = sanitizeMs(preferredStartMs);
    const end = start + safeDuration;
    const overlaps = track.clips.some(
      (c) => c.startMs < end && start < c.startMs + Math.max(1, c.durationMs),
    );
    if (!overlaps) return start;
  }
  let maxEnd = 0;
  for (const clip of track.clips) {
    maxEnd = Math.max(
      maxEnd,
      sanitizeMs(clip.startMs) + Math.max(1, sanitizeMs(clip.durationMs, 1)),
    );
  }
  return maxEnd;
}

export function detectCompoundCycleError(
  sequence: ProjectSequenceSpec,
  targetCompoundId: string,
  candidateSourcePath: string,
): string | null {
  const trimmed = candidateSourcePath.trim();
  if (!trimmed.startsWith(COMPOUND_SOURCE_PREFIX)) return null;
  const childId = trimmed.slice(COMPOUND_SOURCE_PREFIX.length).trim();
  const targetName = sequence.compoundClips[targetCompoundId]?.name ?? targetCompoundId;
  if (!childId) {
    return `場面「${targetName}」の中へ複合クリップ参照は入れられません (1-level nesting only)`;
  }
  if (childId === targetCompoundId) {
    return `場面「${targetName}」を自分自身の中へ入れると循環するため反映できません (1-level nesting only)`;
  }
  const visited = new Set<string>();
  const stack = [childId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    visited.add(cur);
    const curDef = sequence.compoundClips[cur];
    if (!curDef) continue;
    for (const track of curDef.nestedTracks) {
      for (const clip of track.clips) {
        const nextId = clip.compoundClipId ?? extractCompoundIdFromClip(clip);
        if (!nextId) continue;
        if (nextId === targetCompoundId) {
          const childName = sequence.compoundClips[childId]?.name ?? childId;
          return `場面「${targetName}」と場面「${childName}」が循環参照になるため反映できません (1-level nesting only)`;
        }
        if (!visited.has(nextId)) {
          stack.push(nextId);
        }
      }
    }
  }
  const childName = sequence.compoundClips[childId]?.name ?? childId;
  return `場面「${targetName}」の中へ別の場面「${childName}」は入れられません (1-level nesting only)`;
}

export function createProjectSequencesState(options?: {
  projectId?: string;
  initialSequenceId?: string;
  initialSequenceName?: string;
  initialPresetId?: SequencePresetId;
  initialTimeline?: TimelineSnapshotDto_Serialize;
}): ProjectSequencesState {
  if (options?.initialTimeline) {
    const first = createSequenceFromTimelineSnapshot(options.initialTimeline, {
      id: options.initialSequenceId ?? "seq_main",
      name: options.initialSequenceName ?? "メイン本編",
      presetId: options.initialPresetId,
    });
    return {
      projectId: options.projectId ?? options.initialTimeline.projectId,
      sequences: [first],
      activeSequenceId: first.id,
      breadcrumbStack: [],
      lastMessage: null,
    };
  }

  const preset = findSequencePreset(options?.initialPresetId ?? "landscape_16_9");
  const tracks = createDefaultSequenceTracks();
  const initialSequence: ProjectSequenceSpec = {
    id: options?.initialSequenceId ?? "seq_main",
    name: options?.initialSequenceName?.trim() || "メイン本編",
    presetId: preset.id,
    width: preset.width,
    height: preset.height,
    fps: preset.fps,
    aspectLabel: preset.aspectLabel,
    tracks,
    totalDurationMs: 0,
    playheadMs: 0,
    compoundClips: {},
    reframeMeta: null,
    revision: 1,
  };

  return {
    projectId: options?.projectId ?? "proj_local",
    sequences: [initialSequence],
    activeSequenceId: initialSequence.id,
    breadcrumbStack: [],
    lastMessage: null,
  };
}

export function getActiveSequence(state: ProjectSequencesState): ProjectSequenceSpec {
  return state.sequences.find((seq) => seq.id === state.activeSequenceId) ?? state.sequences[0];
}

export function getActiveEditableContext(state: ProjectSequencesState): ActiveEditableContext {
  const sequence = getActiveSequence(state);
  const validBreadcrumbs: CompoundBreadcrumbEntry[] = [];
  for (const crumb of state.breadcrumbStack) {
    if (sequence.compoundClips[crumb.compoundId]) {
      validBreadcrumbs.push(crumb);
    } else {
      break;
    }
  }

  const topCrumb = validBreadcrumbs[validBreadcrumbs.length - 1] ?? null;
  const currentCompound = topCrumb ? (sequence.compoundClips[topCrumb.compoundId] ?? null) : null;
  const tracks = currentCompound ? currentCompound.nestedTracks : sequence.tracks;
  const totalDurationMs = currentCompound ? currentCompound.durationMs : sequence.totalDurationMs;

  const breadcrumbLabels = [
    `${sequence.name} ${sequence.aspectLabel}`,
    ...validBreadcrumbs.map((entry) => `複合クリップ: ${entry.name}`),
  ];

  return {
    sequence,
    currentCompound,
    tracks,
    totalDurationMs,
    depth: validBreadcrumbs.length,
    breadcrumbLabels,
  };
}

function replaceSequenceInState(
  state: ProjectSequencesState,
  updatedSequence: ProjectSequenceSpec,
  patch?: Partial<
    Pick<ProjectSequencesState, "activeSequenceId" | "breadcrumbStack" | "lastMessage">
  >,
): ProjectSequencesState {
  return {
    ...state,
    ...patch,
    sequences: state.sequences.map((seq) =>
      seq.id === updatedSequence.id ? updatedSequence : seq,
    ),
  };
}

// ---------------------------------------------------------------------------
// 1. Multi-Sequence Management (Create / Duplicate / Rename / Delete / Switch)
// ---------------------------------------------------------------------------

export function createSequence(
  state: ProjectSequencesState,
  options: CreateSequenceOptions,
): { state: ProjectSequencesState; sequence: ProjectSequenceSpec } {
  const preset = findSequencePreset(options.presetId);
  const nextIndex = state.sequences.length + 1;
  const defaultName =
    options.presetId === "vertical_9_16"
      ? `ショート版 ${nextIndex}`
      : options.presetId === "square_1_1"
        ? `正方形版 ${nextIndex}`
        : options.presetId === "uhd_4k_16_9"
          ? `4Kマスター ${nextIndex}`
          : `シーケンス ${nextIndex}`;
  const tracks = options.tracks ? options.tracks.map(cloneTrack) : createDefaultSequenceTracks();
  const sequence: ProjectSequenceSpec = {
    id: options.id?.trim() || nextGeneratedId("seq"),
    name: options.name?.trim() || defaultName,
    presetId: preset.id,
    width: preset.width,
    height: preset.height,
    fps: preset.fps,
    aspectLabel: preset.aspectLabel,
    tracks,
    totalDurationMs: computeTracksDurationMs(tracks),
    playheadMs: 0,
    compoundClips: {},
    reframeMeta: null,
    revision: 1,
  };

  const activate = options.activate ?? true;
  const nextState: ProjectSequencesState = {
    ...state,
    sequences: [...state.sequences, sequence],
    activeSequenceId: activate ? sequence.id : state.activeSequenceId,
    breadcrumbStack: activate ? [] : state.breadcrumbStack,
    lastMessage: `シーケンス「${sequence.name}」(${preset.aspectLabel} ${preset.width}×${preset.height}) を作成しました`,
  };
  return { state: nextState, sequence };
}

export function duplicateSequence(
  state: ProjectSequencesState,
  sourceSequenceId: string,
  options?: DuplicateSequenceOptions,
): { state: ProjectSequencesState; sequence: ProjectSequenceSpec | null } {
  const source = state.sequences.find((seq) => seq.id === sourceSequenceId);
  if (!source) return { state, sequence: null };

  const cloned = cloneSequence(source);
  const targetPreset = options?.presetId ? findSequencePreset(options.presetId) : null;
  const sequence: ProjectSequenceSpec = {
    ...cloned,
    id: options?.id?.trim() || nextGeneratedId("seq"),
    name: options?.name?.trim() || `${source.name} (コピー)`,
    presetId: targetPreset ? targetPreset.id : source.presetId,
    width: targetPreset ? targetPreset.width : source.width,
    height: targetPreset ? targetPreset.height : source.height,
    fps: targetPreset ? targetPreset.fps : source.fps,
    aspectLabel: targetPreset ? targetPreset.aspectLabel : source.aspectLabel,
    revision: 1,
  };

  const activate = options?.activate ?? true;
  const nextState: ProjectSequencesState = {
    ...state,
    sequences: [...state.sequences, sequence],
    activeSequenceId: activate ? sequence.id : state.activeSequenceId,
    breadcrumbStack: activate ? [] : state.breadcrumbStack,
    lastMessage: `シーケンス「${source.name}」を「${sequence.name}」へ複製しました`,
  };
  return { state: nextState, sequence };
}

export function renameSequence(
  state: ProjectSequencesState,
  sequenceId: string,
  nextName: string,
): ProjectSequencesState {
  const trimmed = nextName.trim();
  if (!trimmed) return state;
  const target = state.sequences.find((seq) => seq.id === sequenceId);
  if (!target || target.name === trimmed) return state;

  return replaceSequenceInState(
    state,
    {
      ...target,
      name: trimmed,
      revision: target.revision + 1,
    },
    { lastMessage: `シーケンス名を「${trimmed}」へ変更しました` },
  );
}

export function deleteSequence(
  state: ProjectSequencesState,
  sequenceId: string,
): ProjectSequencesState {
  if (state.sequences.length <= 1) {
    return {
      ...state,
      lastMessage: "最後のシーケンスは削除できません",
    };
  }

  const targetIndex = state.sequences.findIndex((seq) => seq.id === sequenceId);
  if (targetIndex < 0) return state;
  const target = state.sequences[targetIndex];
  const remaining = state.sequences.filter((seq) => seq.id !== sequenceId);
  const nextActiveId =
    state.activeSequenceId === sequenceId
      ? remaining[Math.max(0, targetIndex - 1)].id
      : state.activeSequenceId;

  return {
    ...state,
    sequences: remaining,
    activeSequenceId: nextActiveId,
    breadcrumbStack: state.activeSequenceId === sequenceId ? [] : state.breadcrumbStack,
    lastMessage: `シーケンス「${target.name}」を削除しました`,
  };
}

export function switchActiveSequence(
  state: ProjectSequencesState,
  sequenceId: string,
): ProjectSequencesState {
  const target = state.sequences.find((seq) => seq.id === sequenceId);
  if (!target) return state;
  if (state.activeSequenceId === sequenceId && state.breadcrumbStack.length === 0) {
    return state;
  }
  return {
    ...state,
    activeSequenceId: target.id,
    breadcrumbStack: [],
    lastMessage: `シーケンス「${target.name}」(${target.aspectLabel}) へ切り替えました`,
  };
}

export function setSequencePlayhead(
  state: ProjectSequencesState,
  sequenceId: string,
  playheadMs: number,
): ProjectSequencesState {
  const target = state.sequences.find((seq) => seq.id === sequenceId);
  if (!target) return state;
  const clamped = sanitizeMs(playheadMs);
  if (target.playheadMs === clamped) return state;
  return replaceSequenceInState(state, {
    ...target,
    playheadMs: clamped,
  });
}

export function updateSequenceTracks(
  state: ProjectSequencesState,
  sequenceId: string,
  updater: (tracks: TimelineTrackDto_Serialize[]) => TimelineTrackDto_Serialize[],
): ProjectSequencesState {
  const target = state.sequences.find((seq) => seq.id === sequenceId);
  if (!target) return state;
  const nextTracks = updater(target.tracks.map(cloneTrack));
  return replaceSequenceInState(state, {
    ...target,
    tracks: nextTracks,
    totalDurationMs: computeTracksDurationMs(nextTracks),
    revision: target.revision + 1,
  });
}

// ---------------------------------------------------------------------------
// 2. 16:9 -> 9:16 Vertical Short Auto-Reframe Duplication Helper
// ---------------------------------------------------------------------------

function applyVerticalReframeToClip(
  clip: TimelineClipDto_Serialize,
  cropX: number,
  cropWidth: number,
  focusPanX: number,
  focusPanY: number,
): TimelineClipDto_Serialize {
  const next = cloneClip(clip);
  const existingZoom = next.transform.zoom ?? 1;
  next.transform = {
    ...next.transform,
    cropX,
    cropY: 0,
    cropWidth,
    cropHeight: 1,
    zoom: Number(Math.max(1, existingZoom).toFixed(3)),
    panX: Number(clampNumber((next.transform.panX ?? 0) + focusPanX, -1, 1).toFixed(3)),
    panY: Number(clampNumber((next.transform.panY ?? 0) + focusPanY, -1, 1).toFixed(3)),
  };
  return next;
}

function clampTracksToMaxDuration(
  tracks: TimelineTrackDto_Serialize[],
  maxDurationMs: number,
): TimelineTrackDto_Serialize[] {
  return tracks.map((track) => ({
    ...track,
    clips: track.clips
      .filter((clip) => clip.startMs < maxDurationMs)
      .map((clip) => {
        const endMs = clip.startMs + clip.durationMs;
        if (endMs <= maxDurationMs) return clip;
        return {
          ...clip,
          durationMs: Math.max(100, maxDurationMs - clip.startMs),
        };
      }),
    subtitleCues: track.subtitleCues
      .filter((cue) => cue.startMs < maxDurationMs)
      .map((cue) => ({
        ...cue,
        endMs: Math.min(cue.endMs, maxDurationMs),
      })),
  }));
}

/**
 * 16:9 横型本編などのシーケンスから 9:16 縦型ショート (1080×1920) シーケンスを
 * 自動リフレーム（中央クロップ＋字幕サイズ最適化）して独立複製する。
 */
export function reframeSequenceToVerticalShort(
  state: ProjectSequencesState,
  sourceSequenceId: string,
  options?: ReframeToVerticalShortOptions,
): { state: ProjectSequencesState; sequence: ProjectSequenceSpec | null } {
  const source = state.sequences.find((seq) => seq.id === sourceSequenceId);
  if (!source) return { state, sequence: null };

  const verticalPreset = findSequencePreset("vertical_9_16");
  const srcAspect = source.width / Math.max(1, source.height);
  const dstAspect = verticalPreset.width / verticalPreset.height;

  const focusPanX = clampNumber(options?.focusPanX ?? 0, -0.5, 0.5);
  const focusPanY = clampNumber(options?.focusPanY ?? 0, -0.5, 0.5);
  const subtitleFontScale = clampNumber(options?.subtitleFontScale ?? 0.85, 0.5, 1.5);

  const rawCropWidth = srcAspect > dstAspect ? dstAspect / srcAspect : 1;
  const cropWidth = Number(clampNumber(rawCropWidth, 0.1, 1).toFixed(4));
  const maxCropX = Math.max(0, 1 - cropWidth);
  const centeredCropX = maxCropX / 2 + focusPanX * maxCropX;
  const cropX = Number(clampNumber(centeredCropX, 0, maxCropX).toFixed(4));

  let reframedClipCount = 0;

  const reframeTracks = (tracks: TimelineTrackDto_Serialize[]): TimelineTrackDto_Serialize[] =>
    tracks.map((track) => {
      const cloned = cloneTrack(track);
      if (cloned.kind === "video") {
        cloned.clips = cloned.clips.map((clip) => {
          reframedClipCount += 1;
          return applyVerticalReframeToClip(clip, cropX, cropWidth, focusPanX, focusPanY);
        });
      }
      if (cloned.kind === "subtitle") {
        cloned.subtitleCues = cloned.subtitleCues.map((cue) => ({
          ...cue,
          style: {
            ...cue.style,
            fontSize: Math.max(20, Math.round(cue.style.fontSize * subtitleFontScale)),
          },
        }));
      }
      return cloned;
    });

  let reframedTracks = reframeTracks(source.tracks);
  if (options?.maxDurationMs && options.maxDurationMs > 0) {
    reframedTracks = clampTracksToMaxDuration(
      reframedTracks,
      sanitizeMs(options.maxDurationMs, 100),
    );
  }

  const reframedCompounds: Record<string, CompoundClipSpec> = {};
  for (const [compoundId, compound] of Object.entries(source.compoundClips)) {
    const nextNestedTracks = reframeTracks(compound.nestedTracks);
    const nextDuration = Math.max(100, computeTracksDurationMs(nextNestedTracks));
    reframedCompounds[compoundId] = {
      ...cloneCompoundSpec(compound),
      nestedTracks: nextNestedTracks,
      containedClips: buildContainedClipsFromTracks(nextNestedTracks),
      durationMs: nextDuration,
      transform: {
        ...compound.transform,
        cropX,
        cropY: 0,
        cropWidth,
        cropHeight: 1,
      },
      revision: compound.revision + 1,
    };
  }

  const shortSequence: ProjectSequenceSpec = {
    id: options?.id?.trim() || nextGeneratedId("seq_short"),
    name: options?.name?.trim() || `${source.name} (9:16 ショート)`,
    presetId: verticalPreset.id,
    width: verticalPreset.width,
    height: verticalPreset.height,
    fps: source.fps || verticalPreset.fps,
    aspectLabel: verticalPreset.aspectLabel,
    tracks: reframedTracks,
    totalDurationMs: computeTracksDurationMs(reframedTracks),
    playheadMs: 0,
    compoundClips: reframedCompounds,
    reframeMeta: {
      sourceSequenceId: source.id,
      sourceAspectLabel: source.aspectLabel,
      targetAspectLabel: verticalPreset.aspectLabel,
      cropWidth,
      cropX,
      reframedClipCount,
      focusPanX,
      focusPanY,
    },
    revision: 1,
  };

  const activate = options?.activate ?? true;
  const nextState: ProjectSequencesState = {
    ...state,
    sequences: [...state.sequences, shortSequence],
    activeSequenceId: activate ? shortSequence.id : state.activeSequenceId,
    breadcrumbStack: activate ? [] : state.breadcrumbStack,
    lastMessage: `「${source.name}」を 9:16 縦型ショートへ自動リフレーム複製しました（対象 ${reframedClipCount} クリップ）`,
  };
  return { state: nextState, sequence: shortSequence };
}

// ---------------------------------------------------------------------------
// 3. Compound Clip (Nesting / Style / Breadcrumb Dive / Decompose)
// ---------------------------------------------------------------------------

function syncProxyClipInTracks(
  tracks: TimelineTrackDto_Serialize[],
  compound: CompoundClipSpec,
): { tracks: TimelineTrackDto_Serialize[]; updated: boolean } {
  let updated = false;
  const proxySource = `${COMPOUND_SOURCE_PREFIX}${compound.id}`;
  const matchCount = tracks.reduce(
    (sum, track) =>
      sum +
      track.clips.filter(
        (clip) =>
          clip.sourcePath === proxySource ||
          clip.compoundClipId === compound.id ||
          clip.id === compound.hostClipId,
      ).length,
    0,
  );
  const nextTracks = tracks.map((track) => {
    let trackChanged = false;
    const nextClips = track.clips.map((clip) => {
      if (
        clip.sourcePath === proxySource ||
        clip.compoundClipId === compound.id ||
        clip.id === compound.hostClipId
      ) {
        trackChanged = true;
        updated = true;
        return {
          ...clip,
          name: matchCount <= 1 ? compound.name : clip.name,
          durationMs: compound.durationMs,
          transform: { ...compound.transform },
          adjustment: { ...compound.adjustment },
          transitionIn: compound.transitionIn ? { ...compound.transitionIn } : null,
        };
      }
      return clip;
    });
    return trackChanged ? { ...track, clips: nextClips } : track;
  });
  return { tracks: nextTracks, updated };
}

function propagateCompoundSync(
  sequence: ProjectSequenceSpec,
  compoundId: string,
): ProjectSequenceSpec {
  const compound = sequence.compoundClips[compoundId];
  if (!compound) return sequence;

  const rootSynced = syncProxyClipInTracks(sequence.tracks, compound);
  let nextTracks = rootSynced.tracks;
  const nextCompounds: Record<string, CompoundClipSpec> = { ...sequence.compoundClips };

  for (const [otherId, otherSpec] of Object.entries(sequence.compoundClips)) {
    if (otherId === compoundId) continue;
    const nestedSynced = syncProxyClipInTracks(otherSpec.nestedTracks, compound);
    if (nestedSynced.updated) {
      const nextDuration = Math.max(100, computeTracksDurationMs(nestedSynced.tracks));
      const updatedParent: CompoundClipSpec = {
        ...otherSpec,
        nestedTracks: nestedSynced.tracks,
        containedClips: buildContainedClipsFromTracks(nestedSynced.tracks),
        durationMs: nextDuration,
        revision: otherSpec.revision + 1,
      };
      nextCompounds[otherId] = updatedParent;
      const parentOnRoot = syncProxyClipInTracks(nextTracks, updatedParent);
      nextTracks = parentOnRoot.tracks;
    }
  }

  return {
    ...sequence,
    tracks: nextTracks,
    compoundClips: nextCompounds,
    totalDurationMs: computeTracksDurationMs(nextTracks),
    revision: sequence.revision + 1,
  };
}

/**
 * 複数トラックにまたがる選択クリップ群を 1 本の複合クリップ（Compound Clip）へネスト化する。
 */
export function nestClipsIntoCompound(
  state: ProjectSequencesState,
  selectedClips: readonly SequenceClipRef[],
  options?: NestCompoundOptions,
): { state: ProjectSequencesState; compound: CompoundClipSpec | null } {
  const context = getActiveEditableContext(state);
  const sequence = cloneSequence(context.sequence);
  const activeParentCompound = context.currentCompound
    ? sequence.compoundClips[context.currentCompound.id]
    : null;
  const sourceTracks = activeParentCompound ? activeParentCompound.nestedTracks : sequence.tracks;

  const selectionKeySet = new Set(selectedClips.map((ref) => `${ref.trackId}::${ref.clipId}`));
  if (selectionKeySet.size === 0) {
    return { state, compound: null };
  }

  interface MatchedEntry {
    trackIndex: number;
    track: TimelineTrackDto_Serialize;
    clip: TimelineClipDto_Serialize;
  }

  const matched: MatchedEntry[] = [];
  for (let i = 0; i < sourceTracks.length; i += 1) {
    const track = sourceTracks[i];
    for (const clip of track.clips) {
      if (selectionKeySet.has(`${track.id}::${clip.id}`)) {
        matched.push({ trackIndex: i, track, clip });
      }
    }
  }

  if (matched.length === 0) {
    return { state, compound: null };
  }

  let minStartMs = Number.POSITIVE_INFINITY;
  let maxEndMs = 0;
  for (const item of matched) {
    const start = sanitizeMs(item.clip.startMs);
    const end = start + sanitizeMs(item.clip.durationMs, 100);
    if (start < minStartMs) minStartMs = start;
    if (end > maxEndMs) maxEndMs = end;
  }
  const durationMs = Math.max(100, maxEndMs - minStartMs);

  const preferredHost = matched.find((item) => item.track.kind === "video") ?? matched[0];
  const hostTrackId = preferredHost.track.id;

  const compoundCount = Object.keys(sequence.compoundClips).length + 1;
  const compoundId = options?.compoundId?.trim() || nextGeneratedId("compound");
  const compoundName = options?.name?.trim() || `複合クリップ ${compoundCount}`;

  const transform: ClipTransformDto = {
    ...DEFAULT_CLIP_TRANSFORM,
    ...options?.transform,
  };
  const adjustment: ClipColorAdjustmentDto = {
    ...ZERO_CLIP_ADJUSTMENT,
    ...options?.adjustment,
  };
  const transitionIn: TransitionSpecDto | null = options?.transitionIn
    ? { ...options.transitionIn }
    : null;

  const nestedTrackMap = new Map<string, TimelineTrackDto_Serialize>();
  for (const item of matched) {
    let nestedTrack = nestedTrackMap.get(item.track.id);
    if (!nestedTrack) {
      nestedTrack = {
        ...cloneTrack(item.track),
        clips: [],
        subtitleCues: [],
      };
      nestedTrackMap.set(item.track.id, nestedTrack);
    }
    const relativeClip = cloneClip(item.clip);
    relativeClip.startMs = sanitizeMs(item.clip.startMs - minStartMs);
    nestedTrack.clips.push(relativeClip);
  }

  const nestedTracks = Array.from(nestedTrackMap.values()).map((track) => ({
    ...track,
    clips: [...track.clips].sort((a, b) => a.startMs - b.startMs),
  }));

  const proxyClip: TimelineClipDto_Serialize = {
    id: compoundId,
    name: compoundName,
    sourcePath: `${COMPOUND_SOURCE_PREFIX}${compoundId}`,
    startMs: minStartMs,
    durationMs,
    sourceInMs: 0,
    transform: { ...transform },
    adjustment: { ...adjustment },
    transitionIn: transitionIn ? { ...transitionIn } : null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
  };

  const compound: CompoundClipSpec = {
    id: compoundId,
    name: compoundName,
    hostTrackId,
    hostClipId: proxyClip.id,
    startMs: minStartMs,
    durationMs,
    nestedTracks,
    containedClips: buildContainedClipsFromTracks(nestedTracks),
    transform,
    adjustment,
    transitionIn,
    accentHex: options?.accentHex ?? DEFAULT_COMPOUND_ACCENT_HEX,
    revision: 1,
  };

  const updatedTracks = sourceTracks.map((track) => {
    const remainingClips = track.clips.filter(
      (clip) => !selectionKeySet.has(`${track.id}::${clip.id}`),
    );
    if (track.id === hostTrackId) {
      remainingClips.push(proxyClip);
      remainingClips.sort((a, b) => a.startMs - b.startMs);
    }
    return {
      ...track,
      clips: remainingClips,
    };
  });

  sequence.compoundClips[compoundId] = compound;

  let finalSequence: ProjectSequenceSpec;
  if (activeParentCompound) {
    const parentDuration = Math.max(100, computeTracksDurationMs(updatedTracks));
    sequence.compoundClips[activeParentCompound.id] = {
      ...activeParentCompound,
      nestedTracks: updatedTracks,
      containedClips: buildContainedClipsFromTracks(updatedTracks),
      durationMs: parentDuration,
      revision: activeParentCompound.revision + 1,
    };
    finalSequence = propagateCompoundSync(sequence, activeParentCompound.id);
  } else {
    finalSequence = {
      ...sequence,
      tracks: updatedTracks,
      totalDurationMs: computeTracksDurationMs(updatedTracks),
      revision: sequence.revision + 1,
    };
  }

  const nextState = replaceSequenceInState(state, finalSequence, {
    lastMessage: `${matched.length} 個のクリップを複合クリップ「${compoundName}」へまとめました`,
  });

  return { state: nextState, compound };
}

/**
 * 複合クリップの一括 Transform（拡大・位置・回転・不透明度）・色調補正・トランジション・名称を更新し、
 * 親タイムライン上のブロックへ即時反映する。
 */
export function updateCompoundClipStyle(
  state: ProjectSequencesState,
  compoundId: string,
  patch: UpdateCompoundStylePatch,
): ProjectSequencesState {
  const sequence = cloneSequence(getActiveSequence(state));
  const existing = sequence.compoundClips[compoundId];
  if (!existing) return state;

  const nextName = patch.name?.trim() || existing.name;
  const updated: CompoundClipSpec = {
    ...existing,
    name: nextName,
    transform: patch.transform
      ? { ...existing.transform, ...patch.transform }
      : { ...existing.transform },
    adjustment: patch.adjustment
      ? { ...existing.adjustment, ...patch.adjustment }
      : { ...existing.adjustment },
    transitionIn:
      patch.transitionIn !== undefined
        ? patch.transitionIn
          ? { ...patch.transitionIn }
          : null
        : existing.transitionIn
          ? { ...existing.transitionIn }
          : null,
    revision: existing.revision + 1,
  };

  sequence.compoundClips[compoundId] = updated;
  const syncedSequence = propagateCompoundSync(sequence, compoundId);

  const nextBreadcrumbs = state.breadcrumbStack.map((entry) =>
    entry.compoundId === compoundId
      ? { ...entry, name: updated.name, durationMs: updated.durationMs }
      : entry,
  );

  return replaceSequenceInState(state, syncedSequence, {
    breadcrumbStack: nextBreadcrumbs,
    lastMessage: `複合クリップ「${updated.name}」の一括設定を更新しました`,
  });
}

/**
 * 親タイムライン上で複合クリップの開始時刻（および任意で配置トラック）を移動する。
 */
export function moveCompoundClipOnParent(
  state: ProjectSequencesState,
  compoundId: string,
  nextStartMs: number,
  nextHostTrackId?: string,
): ProjectSequencesState {
  const sequence = cloneSequence(getActiveSequence(state));
  const existing = sequence.compoundClips[compoundId];
  if (!existing) return state;

  const clampedStart = sanitizeMs(nextStartMs);
  const proxySource = `${COMPOUND_SOURCE_PREFIX}${compoundId}`;
  let movedClip: TimelineClipDto_Serialize | null = null;
  let actualHostTrackId = existing.hostTrackId;

  const strippedTracks = sequence.tracks.map((track) => {
    const found = track.clips.find(
      (clip) => clip.id === existing.hostClipId || clip.sourcePath === proxySource,
    );
    if (found) {
      movedClip = { ...found, startMs: clampedStart };
      actualHostTrackId = nextHostTrackId ?? track.id;
      return {
        ...track,
        clips: track.clips.filter((clip) => clip.id !== found.id),
      };
    }
    return track;
  });

  if (!movedClip) return state;

  const clipToPlace = movedClip;
  const targetTrackExists = strippedTracks.some((track) => track.id === actualHostTrackId);
  const resolvedTrackId = targetTrackExists ? actualHostTrackId : existing.hostTrackId;

  const finalTracks = strippedTracks.map((track) => {
    if (track.id !== resolvedTrackId) return track;
    return {
      ...track,
      clips: [...track.clips, clipToPlace].sort((a, b) => a.startMs - b.startMs),
    };
  });

  sequence.compoundClips[compoundId] = {
    ...existing,
    hostTrackId: resolvedTrackId,
    startMs: clampedStart,
    revision: existing.revision + 1,
  };
  sequence.tracks = finalTracks;
  sequence.totalDurationMs = computeTracksDurationMs(finalTracks);
  sequence.revision += 1;

  const nextBreadcrumbs = state.breadcrumbStack.map((entry) =>
    entry.compoundId === compoundId
      ? { ...entry, hostTrackId: resolvedTrackId, startMs: clampedStart }
      : entry,
  );

  return replaceSequenceInState(state, sequence, {
    breadcrumbStack: nextBreadcrumbs,
  });
}

/**
 * 複合クリップの中へ潜って内部タイムラインを開く（パンくずスタックへ push）。
 */
export function openCompoundClip(
  state: ProjectSequencesState,
  compoundId: string,
): ProjectSequencesState {
  const sequence = getActiveSequence(state);
  const compound = sequence.compoundClips[compoundId];
  if (!compound) return state;
  if (state.breadcrumbStack.some((entry) => entry.compoundId === compoundId)) {
    return state;
  }

  return {
    ...state,
    breadcrumbStack: [
      ...state.breadcrumbStack,
      {
        compoundId: compound.id,
        name: compound.name,
        hostTrackId: compound.hostTrackId,
        startMs: compound.startMs,
        durationMs: compound.durationMs,
      },
    ],
    lastMessage: `複合クリップ「${compound.name}」を開きました`,
  };
}

/**
 * 複合クリップ編集から 1 階層上の親タイムラインへ戻る（パンくずスタックから pop）。
 */
export function exitCompoundClip(state: ProjectSequencesState): ProjectSequencesState {
  if (state.breadcrumbStack.length === 0) return state;
  const popped = state.breadcrumbStack[state.breadcrumbStack.length - 1];
  return {
    ...state,
    breadcrumbStack: state.breadcrumbStack.slice(0, -1),
    lastMessage: `複合クリップ「${popped.name}」から親タイムラインへ戻りました`,
  };
}

/**
 * パンくずの指定階層へ直接戻る（depth = 0 でルートシーケンス）。
 */
export function exitToBreadcrumbDepth(
  state: ProjectSequencesState,
  depth: number,
): ProjectSequencesState {
  const safeDepth = Math.max(0, Math.min(state.breadcrumbStack.length, Math.floor(depth)));
  if (safeDepth === state.breadcrumbStack.length) return state;
  const sequence = getActiveSequence(state);
  const nextStack = state.breadcrumbStack.slice(0, safeDepth);
  const targetLabel =
    nextStack.length === 0
      ? sequence.name
      : `複合クリップ「${nextStack[nextStack.length - 1].name}」`;
  return {
    ...state,
    breadcrumbStack: nextStack,
    lastMessage: `${targetLabel} へ戻りました`,
  };
}

/**
 * 複合クリップ内部の個別クリップを編集し、複合クリップの尺と親タイムラインの表示を即時同期する。
 */
export function updateNestedClipInCompound(
  state: ProjectSequencesState,
  compoundId: string,
  trackId: string,
  clipId: string,
  updater: (clip: TimelineClipDto_Serialize) => TimelineClipDto_Serialize,
): ProjectSequencesState {
  const sequence = cloneSequence(getActiveSequence(state));
  const compound = sequence.compoundClips[compoundId];
  if (!compound) return state;

  let changed = false;
  const nextNestedTracks = compound.nestedTracks.map((track) => {
    if (track.id !== trackId) return track;
    const nextClips = track.clips.map((clip) => {
      if (clip.id !== clipId) return clip;
      changed = true;
      const updated = cloneClip(updater(cloneClip(clip)));
      return {
        ...updated,
        startMs: sanitizeMs(updated.startMs),
        durationMs: sanitizeMs(updated.durationMs, 100),
      };
    });
    nextClips.sort((a, b) => a.startMs - b.startMs);
    return { ...track, clips: nextClips };
  });

  if (!changed) return state;

  const nextDurationMs = Math.max(100, computeTracksDurationMs(nextNestedTracks));
  sequence.compoundClips[compoundId] = {
    ...compound,
    nestedTracks: nextNestedTracks,
    containedClips: buildContainedClipsFromTracks(nextNestedTracks),
    durationMs: nextDurationMs,
    revision: compound.revision + 1,
  };

  const syncedSequence = propagateCompoundSync(sequence, compoundId);
  const nextBreadcrumbs = state.breadcrumbStack.map((entry) =>
    entry.compoundId === compoundId ? { ...entry, durationMs: nextDurationMs } : entry,
  );

  return replaceSequenceInState(state, syncedSequence, {
    breadcrumbStack: nextBreadcrumbs,
    lastMessage: `複合クリップ「${compound.name}」内のクリップを更新しました`,
  });
}

export function addClipToCompound(
  state: ProjectSequencesState,
  compoundId: string,
  trackId: string,
  clip: TimelineClipDto_Serialize,
): ProjectSequencesState {
  const sequence = cloneSequence(getActiveSequence(state));
  const compound = sequence.compoundClips[compoundId];
  if (!compound) return state;

  const normalizedClip: TimelineClipDto_Serialize = {
    ...cloneClip(clip),
    startMs: sanitizeMs(clip.startMs),
    durationMs: sanitizeMs(clip.durationMs, 100),
  };

  let inserted = false;
  const nextNestedTracks = compound.nestedTracks.map((track) => {
    if (track.id !== trackId) return track;
    inserted = true;
    return {
      ...track,
      clips: [...track.clips, normalizedClip].sort((a, b) => a.startMs - b.startMs),
    };
  });

  if (!inserted) {
    const parentTrack = sequence.tracks.find((track) => track.id === trackId);
    nextNestedTracks.push({
      id: trackId,
      name: parentTrack?.name ?? trackId,
      kind: parentTrack?.kind ?? "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      gainDb: 0,
      pan: 0,
      clips: [normalizedClip],
      subtitleCues: [],
    });
  }

  const nextDurationMs = Math.max(100, computeTracksDurationMs(nextNestedTracks));
  sequence.compoundClips[compoundId] = {
    ...compound,
    nestedTracks: nextNestedTracks,
    containedClips: buildContainedClipsFromTracks(nextNestedTracks),
    durationMs: nextDurationMs,
    revision: compound.revision + 1,
  };

  const syncedSequence = propagateCompoundSync(sequence, compoundId);
  return replaceSequenceInState(state, syncedSequence, {
    lastMessage: `複合クリップ「${compound.name}」へクリップを追加しました`,
  });
}

export function removeClipFromCompound(
  state: ProjectSequencesState,
  compoundId: string,
  trackId: string,
  clipId: string,
): ProjectSequencesState {
  const sequence = cloneSequence(getActiveSequence(state));
  const compound = sequence.compoundClips[compoundId];
  if (!compound) return state;

  let removed = false;
  const nextNestedTracks = compound.nestedTracks.map((track) => {
    if (track.id !== trackId) return track;
    const filtered = track.clips.filter((clip) => clip.id !== clipId);
    if (filtered.length !== track.clips.length) removed = true;
    return { ...track, clips: filtered };
  });

  if (!removed) return state;

  const nextDurationMs = Math.max(100, computeTracksDurationMs(nextNestedTracks));
  sequence.compoundClips[compoundId] = {
    ...compound,
    nestedTracks: nextNestedTracks,
    containedClips: buildContainedClipsFromTracks(nextNestedTracks),
    durationMs: nextDurationMs,
    revision: compound.revision + 1,
  };

  const syncedSequence = propagateCompoundSync(sequence, compoundId);
  return replaceSequenceInState(state, syncedSequence, {
    lastMessage: `複合クリップ「${compound.name}」からクリップを削除しました`,
  });
}

/**
 * 複合クリップを展開（分解）して、元のトラック構成と個別クリップ群へ戻す。
 * 親タイムラインで複合クリップを移動していた場合は移動後の startMs を基準に復元する。
 */
export function decomposeCompoundClip(
  state: ProjectSequencesState,
  compoundId: string,
  options?: DecomposeCompoundOptions,
): { state: ProjectSequencesState; restoredClips: SequenceClipRef[] } {
  const sequence = cloneSequence(getActiveSequence(state));
  const compound = sequence.compoundClips[compoundId];
  if (!compound) {
    return { state, restoredClips: [] };
  }

  const proxySource = `${COMPOUND_SOURCE_PREFIX}${compoundId}`;
  const bakeStyle = options?.bakeCompoundStyle ?? false;
  const targetClipId = options?.targetClipId;

  const restoreIntoTracks = (
    containerTracks: TimelineTrackDto_Serialize[],
  ): { tracks: TimelineTrackDto_Serialize[]; restored: SequenceClipRef[]; found: boolean } => {
    let hostStartMs: number | null = null;
    let removedClipId: string | null = null;
    const strippedTracks = containerTracks.map((track) => {
      const proxy = targetClipId
        ? track.clips.find((clip) => clip.id === targetClipId)
        : track.clips.find(
            (clip) =>
              clip.id === compound.hostClipId ||
              clip.compoundClipId === compoundId ||
              clip.sourcePath === proxySource,
          );
      if (proxy && hostStartMs === null) {
        hostStartMs = sanitizeMs(proxy.startMs);
        removedClipId = proxy.id;
      }
      return {
        ...track,
        clips: proxy ? track.clips.filter((clip) => clip.id !== proxy.id) : track.clips,
      };
    });

    if (hostStartMs === null || !removedClipId) {
      return { tracks: containerTracks, restored: [], found: false };
    }
    if (sequence.compoundInstanceMetadata) {
      delete sequence.compoundInstanceMetadata[removedClipId];
    }

    const baseStartMs = hostStartMs;
    const tracksById = new Map<string, TimelineTrackDto_Serialize>();
    for (const track of strippedTracks) {
      tracksById.set(track.id, track);
    }

    const restored: SequenceClipRef[] = [];
    for (const nestedTrack of compound.nestedTracks) {
      let targetTrack = tracksById.get(nestedTrack.id);
      if (!targetTrack) {
        targetTrack = {
          ...cloneTrack(nestedTrack),
          clips: [],
          subtitleCues: [],
        };
        strippedTracks.push(targetTrack);
        tracksById.set(targetTrack.id, targetTrack);
      }
      for (const childClip of nestedTrack.clips) {
        const restoredClip = cloneClip(childClip);
        restoredClip.startMs = baseStartMs + sanitizeMs(childClip.startMs);
        if (bakeStyle) {
          restoredClip.transform = composeCompoundTransform(
            restoredClip.transform,
            compound.transform,
          );
          restoredClip.adjustment = composeCompoundAdjustment(
            restoredClip.adjustment,
            compound.adjustment,
          );
        }
        targetTrack.clips.push(restoredClip);
        restored.push({ trackId: targetTrack.id, clipId: restoredClip.id });
      }
      targetTrack.clips.sort((a, b) => a.startMs - b.startMs);
    }

    return { tracks: strippedTracks, restored, found: true };
  };

  let restoredClips: SequenceClipRef[] = [];
  const rootAttempt = restoreIntoTracks(sequence.tracks);
  if (rootAttempt.found) {
    sequence.tracks = rootAttempt.tracks;
    restoredClips = rootAttempt.restored;
  } else {
    for (const [parentId, parentSpec] of Object.entries(sequence.compoundClips)) {
      if (parentId === compoundId) continue;
      const parentAttempt = restoreIntoTracks(parentSpec.nestedTracks);
      if (parentAttempt.found) {
        const nextParentDuration = Math.max(100, computeTracksDurationMs(parentAttempt.tracks));
        sequence.compoundClips[parentId] = {
          ...parentSpec,
          nestedTracks: parentAttempt.tracks,
          containedClips: buildContainedClipsFromTracks(parentAttempt.tracks),
          durationMs: nextParentDuration,
          revision: parentSpec.revision + 1,
        };
        restoredClips = parentAttempt.restored;
        break;
      }
    }
  }

  if (restoredClips.length === 0) {
    return { state, restoredClips: [] };
  }

  const stillReferenced = sequence.tracks.some((track) =>
    track.clips.some(
      (clip) => clip.compoundClipId === compoundId || clip.sourcePath === proxySource,
    ),
  );
  if (!stillReferenced) {
    delete sequence.compoundClips[compoundId];
  }
  sequence.totalDurationMs = computeTracksDurationMs(sequence.tracks);
  sequence.revision += 1;

  const crumbIndex = state.breadcrumbStack.findIndex((entry) => entry.compoundId === compoundId);
  const nextBreadcrumbs =
    !stillReferenced && crumbIndex >= 0
      ? state.breadcrumbStack.slice(0, crumbIndex)
      : state.breadcrumbStack;

  const nextState = replaceSequenceInState(state, sequence, {
    breadcrumbStack: nextBreadcrumbs,
    lastMessage: `複合クリップ「${compound.name}」を展開し ${restoredClips.length} 個のクリップへ戻しました`,
  });
  return { state: nextState, restoredClips };
}

/**
 * 既存の複合クリップを共有参照（連動インスタンス）としてタイムライン上へ追加配置する。
 */
export function placeCompoundReference(
  state: ProjectSequencesState,
  compoundId: string,
  options?: PlaceCompoundReferenceOptions,
): { state: ProjectSequencesState; clip: TimelineClipDto_Serialize | null } {
  const sequence = cloneSequence(getActiveSequence(state));
  const compound = sequence.compoundClips[compoundId];
  if (!compound) return { state, clip: null };

  const targetTrack =
    sequence.tracks.find((t) => t.id === (options?.targetTrackId ?? compound.hostTrackId)) ??
    sequence.tracks.find((t) => t.kind === "video");
  if (!targetTrack) return { state, clip: null };

  const startMs = findNextNonOverlappingStartMs(targetTrack, compound.durationMs, options?.startMs);
  const clipId = options?.clipId?.trim() || nextGeneratedId(`${compoundId}_ref`);
  const proxyClip: TimelineClipDto_Serialize = {
    id: clipId,
    name: options?.name?.trim() || compound.name,
    sourcePath: `${COMPOUND_SOURCE_PREFIX}${compoundId}`,
    compoundClipId: compoundId,
    startMs,
    durationMs: compound.durationMs,
    sourceInMs: 0,
    transform: { ...compound.transform },
    adjustment: { ...compound.adjustment },
    transitionIn: compound.transitionIn ? { ...compound.transitionIn } : null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
    ...(options?.sceneSettingRefs ? { sceneSettingRefs: { ...options.sceneSettingRefs } } : {}),
  };

  targetTrack.clips.push(proxyClip);
  targetTrack.clips.sort((a, b) => a.startMs - b.startMs);

  if (options?.usageLabel?.trim() || options?.episodeLabel?.trim()) {
    sequence.compoundInstanceMetadata = {
      ...(sequence.compoundInstanceMetadata ?? {}),
      [clipId]: {
        ...(options.usageLabel?.trim() ? { usageLabel: options.usageLabel.trim() } : {}),
        ...(options.episodeLabel?.trim() ? { episodeLabel: options.episodeLabel.trim() } : {}),
      },
    };
  }

  sequence.totalDurationMs = computeTracksDurationMs(sequence.tracks);
  sequence.revision += 1;

  const nextState = replaceSequenceInState(state, sequence, {
    lastMessage: `場面「${compound.name}」を共有参照（連動）として配置しました`,
  });
  return { state: nextState, clip: proxyClip };
}

/**
 * 既存の複合クリップを独立した写し（別の定義 ID）として複製配置する。
 */
export function duplicateCompoundIndependent(
  state: ProjectSequencesState,
  sourceCompoundId: string,
  options?: DuplicateCompoundIndependentOptions,
): {
  state: ProjectSequencesState;
  compound: CompoundClipSpec | null;
  clip: TimelineClipDto_Serialize | null;
} {
  const sequence = cloneSequence(getActiveSequence(state));
  const source = sequence.compoundClips[sourceCompoundId];
  if (!source) return { state, compound: null, clip: null };

  const targetTrack =
    sequence.tracks.find((t) => t.id === (options?.targetTrackId ?? source.hostTrackId)) ??
    sequence.tracks.find((t) => t.kind === "video");
  if (!targetTrack) return { state, compound: null, clip: null };

  const newCompoundId = options?.newCompoundId?.trim() || nextGeneratedId("compound");
  const newName = options?.name?.trim() || `${source.name} (独立コピー)`;
  const startMs = findNextNonOverlappingStartMs(targetTrack, source.durationMs, options?.startMs);
  const newClipId = options?.newClipId?.trim() || nextGeneratedId(`${newCompoundId}_ref`);

  const mergeScene = (
    base: ClipSceneSettingRefsDto_Serialize | undefined,
    ovr: ClipSceneSettingRefsDto_Serialize | undefined,
  ): ClipSceneSettingRefsDto_Serialize | undefined => {
    if (!base && !ovr) return undefined;
    return {
      characterIds: ovr?.characterIds?.length
        ? [...ovr.characterIds]
        : [...(base?.characterIds ?? [])],
      ...(ovr?.locationId || base?.locationId
        ? { locationId: ovr?.locationId || base?.locationId }
        : {}),
      ...(ovr?.costumeId || base?.costumeId
        ? { costumeId: ovr?.costumeId || base?.costumeId }
        : {}),
      ...(ovr?.settingVersion || base?.settingVersion
        ? { settingVersion: ovr?.settingVersion || base?.settingVersion }
        : {}),
      ...(ovr?.costumeOverride || base?.costumeOverride
        ? { costumeOverride: ovr?.costumeOverride || base?.costumeOverride }
        : {}),
    };
  };

  const clonedNestedTracks = source.nestedTracks.map((track) => ({
    ...cloneTrack(track),
    clips: track.clips.map((clip) => {
      const merged = mergeScene(clip.sceneSettingRefs, options?.sceneSettingRefsOverride);
      return {
        ...cloneClip(clip),
        id: `${clip.id}_${newCompoundId}`,
        ...(merged ? { sceneSettingRefs: merged } : {}),
      };
    }),
    subtitleCues: track.subtitleCues.map((cue) => ({
      ...cue,
      id: `${cue.id}_${newCompoundId}`,
      style: { ...cue.style },
    })),
  }));

  const newCompound: CompoundClipSpec = {
    ...cloneCompoundSpec(source),
    id: newCompoundId,
    name: newName,
    hostTrackId: targetTrack.id,
    hostClipId: newClipId,
    startMs,
    nestedTracks: clonedNestedTracks,
    containedClips: buildContainedClipsFromTracks(clonedNestedTracks),
    revision: 1,
  };
  sequence.compoundClips[newCompoundId] = newCompound;

  const sourceProxy = options?.sourceClipId
    ? sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === options.sourceClipId)
    : undefined;
  const proxyScene = mergeScene(sourceProxy?.sceneSettingRefs, options?.sceneSettingRefsOverride);
  const proxyClip: TimelineClipDto_Serialize = {
    id: newClipId,
    name: newName,
    sourcePath: `${COMPOUND_SOURCE_PREFIX}${newCompoundId}`,
    compoundClipId: newCompoundId,
    startMs,
    durationMs: newCompound.durationMs,
    sourceInMs: 0,
    transform: { ...newCompound.transform },
    adjustment: { ...newCompound.adjustment },
    transitionIn: newCompound.transitionIn ? { ...newCompound.transitionIn } : null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
    ...(proxyScene ? { sceneSettingRefs: proxyScene } : {}),
  };
  targetTrack.clips.push(proxyClip);
  targetTrack.clips.sort((a, b) => a.startMs - b.startMs);

  if (options?.usageLabel?.trim() || options?.episodeLabel?.trim()) {
    sequence.compoundInstanceMetadata = {
      ...(sequence.compoundInstanceMetadata ?? {}),
      [newClipId]: {
        ...(options.usageLabel?.trim() ? { usageLabel: options.usageLabel.trim() } : {}),
        ...(options.episodeLabel?.trim() ? { episodeLabel: options.episodeLabel.trim() } : {}),
      },
    };
  }

  sequence.totalDurationMs = computeTracksDurationMs(sequence.tracks);
  sequence.revision += 1;

  const nextState = replaceSequenceInState(state, sequence, {
    lastMessage: `場面「${source.name}」の独立した写し「${newName}」を作成しました`,
  });
  return { state: nextState, compound: newCompound, clip: proxyClip };
}

/**
 * 共有配置されている 1 インスタンスだけの連動を解除し、独立した定義へ分離する。
 */
export function unlinkCompoundInstance(
  state: ProjectSequencesState,
  trackId: string,
  clipId: string,
  newName?: string,
): { state: ProjectSequencesState; compound: CompoundClipSpec | null } {
  const sequence = cloneSequence(getActiveSequence(state));
  const track = sequence.tracks.find((t) => t.id === trackId);
  const proxy = track?.clips.find((c) => c.id === clipId);
  const sourceId = proxy ? (proxy.compoundClipId ?? extractCompoundIdFromClip(proxy)) : null;
  const source = sourceId ? sequence.compoundClips[sourceId] : null;
  if (!track || !proxy || !sourceId || !source) {
    return { state, compound: null };
  }
  const usage = getCompoundUsageSummary(sequence, sourceId);
  if (!usage || usage.usageCount <= 1) {
    return { state, compound: source };
  }

  const newCompoundId = nextGeneratedId("compound");
  const resolvedName = newName?.trim() || `${source.name} (独立化)`;
  const clonedNestedTracks = source.nestedTracks.map((nestedTrack) => ({
    ...cloneTrack(nestedTrack),
    clips: nestedTrack.clips.map((c) => ({
      ...cloneClip(c),
      id: `${c.id}_${newCompoundId}`,
    })),
    subtitleCues: nestedTrack.subtitleCues.map((cue) => ({
      ...cue,
      id: `${cue.id}_${newCompoundId}`,
      style: { ...cue.style },
    })),
  }));

  const detached: CompoundClipSpec = {
    ...cloneCompoundSpec(source),
    id: newCompoundId,
    name: resolvedName,
    hostTrackId: track.id,
    hostClipId: proxy.id,
    startMs: proxy.startMs,
    nestedTracks: clonedNestedTracks,
    containedClips: buildContainedClipsFromTracks(clonedNestedTracks),
    revision: 1,
  };
  sequence.compoundClips[newCompoundId] = detached;
  proxy.sourcePath = `${COMPOUND_SOURCE_PREFIX}${newCompoundId}`;
  proxy.compoundClipId = newCompoundId;
  proxy.name = resolvedName;
  sequence.revision += 1;

  const nextState = replaceSequenceInState(state, sequence, {
    lastMessage: `この配置箇所を「${resolvedName}」として連動解除・独立化しました`,
  });
  return { state: nextState, compound: detached };
}

// ---------------------------------------------------------------------------
// 4. Serialization Round-Trip (Save / Reopen Project Persistence)
// ---------------------------------------------------------------------------

export function serializeProjectSequences(state: ProjectSequencesState): string {
  return JSON.stringify(state);
}

export function deserializeProjectSequences(rawJson: string): ProjectSequencesState | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<ProjectSequencesState>;
    if (!parsed || !Array.isArray(parsed.sequences) || parsed.sequences.length === 0) {
      return null;
    }
    const sequences = parsed.sequences.map((seq) => cloneSequence(seq));
    const activeExists = sequences.some((seq) => seq.id === parsed.activeSequenceId);
    const activeSequenceId = activeExists ? (parsed.activeSequenceId as string) : sequences[0].id;
    const breadcrumbStack = Array.isArray(parsed.breadcrumbStack)
      ? parsed.breadcrumbStack.map((entry) => ({ ...entry }))
      : [];
    return {
      projectId: typeof parsed.projectId === "string" ? parsed.projectId : "proj_local",
      sequences,
      activeSequenceId,
      breadcrumbStack,
      lastMessage: typeof parsed.lastMessage === "string" ? parsed.lastMessage : null,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 5. External Store Singleton (React useSyncExternalStore Integration)
// ---------------------------------------------------------------------------

type StoreListener = () => void;

let storeState: ProjectSequencesState = createProjectSequencesState();
const listeners = new Set<StoreListener>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(nextState: ProjectSequencesState): ProjectSequencesState {
  if (nextState === storeState) return storeState;
  storeState = nextState;
  emitChange();
  return storeState;
}

export function getCompoundSequenceState(): ProjectSequencesState {
  return storeState;
}

export function subscribeCompoundSequenceState(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCompoundSequenceState(): ProjectSequencesState {
  return useSyncExternalStore(
    subscribeCompoundSequenceState,
    getCompoundSequenceState,
    getCompoundSequenceState,
  );
}

export function resetCompoundSequenceState(
  initial?: Parameters<typeof createProjectSequencesState>[0],
): ProjectSequencesState {
  idSequenceCounter = 1;
  return commitState(createProjectSequencesState(initial));
}

export const compoundSequenceStoreActions = {
  hydrate(nextState: ProjectSequencesState): ProjectSequencesState {
    return commitState(nextState);
  },

  initFromTimeline(
    timeline: TimelineSnapshotDto_Serialize,
    options?: { initialSequenceName?: string; initialPresetId?: SequencePresetId },
  ): ProjectSequencesState {
    return commitState(
      createProjectSequencesState({
        projectId: timeline.projectId,
        initialTimeline: timeline,
        initialSequenceName: options?.initialSequenceName,
        initialPresetId: options?.initialPresetId,
      }),
    );
  },

  createSequence(options: CreateSequenceOptions): ProjectSequenceSpec {
    const res = createSequence(storeState, options);
    commitState(res.state);
    return res.sequence;
  },

  duplicateSequence(
    sourceSequenceId: string,
    options?: DuplicateSequenceOptions,
  ): ProjectSequenceSpec | null {
    const res = duplicateSequence(storeState, sourceSequenceId, options);
    commitState(res.state);
    return res.sequence;
  },

  renameSequence(sequenceId: string, nextName: string): ProjectSequencesState {
    return commitState(renameSequence(storeState, sequenceId, nextName));
  },

  deleteSequence(sequenceId: string): ProjectSequencesState {
    return commitState(deleteSequence(storeState, sequenceId));
  },

  switchActiveSequence(sequenceId: string): ProjectSequencesState {
    return commitState(switchActiveSequence(storeState, sequenceId));
  },

  setSequencePlayhead(sequenceId: string, playheadMs: number): ProjectSequencesState {
    return commitState(setSequencePlayhead(storeState, sequenceId, playheadMs));
  },

  reframeSequenceToVerticalShort(
    sourceSequenceId: string,
    options?: ReframeToVerticalShortOptions,
  ): ProjectSequenceSpec | null {
    const res = reframeSequenceToVerticalShort(storeState, sourceSequenceId, options);
    commitState(res.state);
    return res.sequence;
  },

  nestClipsIntoCompound(
    selectedClips: readonly SequenceClipRef[],
    options?: NestCompoundOptions,
  ): CompoundClipSpec | null {
    const res = nestClipsIntoCompound(storeState, selectedClips, options);
    commitState(res.state);
    return res.compound;
  },

  updateCompoundClipStyle(
    compoundId: string,
    patch: UpdateCompoundStylePatch,
  ): ProjectSequencesState {
    return commitState(updateCompoundClipStyle(storeState, compoundId, patch));
  },

  moveCompoundClipOnParent(
    compoundId: string,
    nextStartMs: number,
    nextHostTrackId?: string,
  ): ProjectSequencesState {
    return commitState(
      moveCompoundClipOnParent(storeState, compoundId, nextStartMs, nextHostTrackId),
    );
  },

  openCompoundClip(compoundId: string): ProjectSequencesState {
    return commitState(openCompoundClip(storeState, compoundId));
  },

  exitCompoundClip(): ProjectSequencesState {
    return commitState(exitCompoundClip(storeState));
  },

  exitToBreadcrumbDepth(depth: number): ProjectSequencesState {
    return commitState(exitToBreadcrumbDepth(storeState, depth));
  },

  updateNestedClipInCompound(
    compoundId: string,
    trackId: string,
    clipId: string,
    updater: (clip: TimelineClipDto_Serialize) => TimelineClipDto_Serialize,
  ): ProjectSequencesState {
    return commitState(
      updateNestedClipInCompound(storeState, compoundId, trackId, clipId, updater),
    );
  },

  decomposeCompoundClip(compoundId: string, options?: DecomposeCompoundOptions): SequenceClipRef[] {
    const res = decomposeCompoundClip(storeState, compoundId, options);
    commitState(res.state);
    return res.restoredClips;
  },

  placeCompoundReference(
    compoundId: string,
    options?: PlaceCompoundReferenceOptions,
  ): TimelineClipDto_Serialize | null {
    const res = placeCompoundReference(storeState, compoundId, options);
    commitState(res.state);
    return res.clip;
  },

  duplicateCompoundIndependent(
    sourceCompoundId: string,
    options?: DuplicateCompoundIndependentOptions,
  ): { compound: CompoundClipSpec | null; clip: TimelineClipDto_Serialize | null } {
    const res = duplicateCompoundIndependent(storeState, sourceCompoundId, options);
    commitState(res.state);
    return { compound: res.compound, clip: res.clip };
  },

  unlinkCompoundInstance(
    trackId: string,
    clipId: string,
    newName?: string,
  ): CompoundClipSpec | null {
    const res = unlinkCompoundInstance(storeState, trackId, clipId, newName);
    commitState(res.state);
    return res.compound;
  },
};
