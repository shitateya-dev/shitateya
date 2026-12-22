import type { MediaAssetKind } from "../../app/studioTypes";
import type {
  MediaAssetKindDto,
  TimelineTrackDto_Serialize,
  TrackKindDto,
  TransitionKindDto,
} from "../../generated/bindings";
import type { CreativePreset } from "../presets/presetCatalog";
import type { TransitionStyleId } from "./proEditsStore";

export const SHITATEYA_MEDIA_ASSET_MIME = "application/x-shitateya-media-asset";
export const SHITATEYA_PRESET_MIME = "application/x-shitateya-preset";

export const VERTICAL_TRACK_DRAG_THRESHOLD_PX = 14;
export const DEFAULT_DROP_SNAP_THRESHOLD_PX = 10;

export type DirectDndAssetKind =
  | MediaAssetKind
  | MediaAssetKindDto
  | "subtitle"
  | "Video"
  | "Image"
  | "Photo"
  | "Composite"
  | "Psd"
  | "Model3d"
  | "Audio"
  | "Subtitle"
  | "Transition";

export type DirectDndTrackKind =
  TrackKindDto | "Video" | "AudioBgm" | "AudioAmbient" | "AudioSfx" | "Subtitle";

export interface MediaAssetDragPayload {
  assetId: string;
  kind: MediaAssetKind | MediaAssetKindDto | "subtitle";
  name: string;
  durationMs: number;
  sourcePath?: string;
}

export interface PresetDragPayload {
  presetId: string;
  category: string;
  name: string;
  transitionStyle?: TransitionStyleId;
  transitionKind?: TransitionKindDto;
  durationMs?: number;
}

export interface DropLaneRectLike {
  readonly left: number;
  readonly width?: number;
}

export interface DropTimeCalculationResult {
  readonly startMs: number;
  readonly rawTimeMs: number;
  readonly guideX: number;
  readonly snapped: boolean;
  readonly snapGuideMs: number | null;
}

export interface TrackRowRect {
  readonly trackId: string;
  readonly trackKind: TrackKindDto;
  readonly top: number;
  readonly bottom: number;
}

export interface VerticalTrackDragResolution {
  readonly targetTrackId: string | null;
  readonly hoveredTrackId: string | null;
  readonly isCrossTrack: boolean;
  readonly compatible: boolean;
}

export interface DataTransferReadLike {
  readonly types?: readonly string[] | DOMStringList;
  readonly files?: FileList | readonly File[] | null;
  getData?: (format: string) => string;
}

export interface DataTransferWriteLike {
  setData: (format: string, data: string) => void;
  effectAllowed?: DataTransfer["effectAllowed"];
}

type ActiveDragSession =
  | { kind: "media-asset"; payload: MediaAssetDragPayload }
  | { kind: "preset"; payload: PresetDragPayload }
  | null;

let activeTimelineDragSession: ActiveDragSession = null;

export function setActiveMediaAssetDrag(payload: MediaAssetDragPayload | null): void {
  activeTimelineDragSession = payload ? { kind: "media-asset", payload } : null;
}

export function setActivePresetDrag(payload: PresetDragPayload | null): void {
  activeTimelineDragSession = payload ? { kind: "preset", payload } : null;
}

export function getActiveTimelineDragSession(): ActiveDragSession {
  return activeTimelineDragSession;
}

export function clearActiveTimelineDragSession(): void {
  activeTimelineDragSession = null;
}

function normalizeAssetKind(
  raw: string,
): "visual" | "audio" | "subtitle" | "transition" | "unknown" {
  const key = raw.trim().toLowerCase().replace(/[_-]/g, "");
  switch (key) {
    case "video":
    case "image":
    case "photo":
    case "composite":
    case "psd":
    case "model3d":
      return "visual";
    case "audio":
      return "audio";
    case "subtitle":
      return "subtitle";
    case "transition":
      return "transition";
    default:
      return "unknown";
  }
}

function normalizeTrackFamily(raw: string): "video" | "audio" | "subtitle" | "unknown" {
  const key = raw.trim().toLowerCase().replace(/[_-]/g, "");
  switch (key) {
    case "video":
      return "video";
    case "audiobgm":
    case "audioambient":
    case "audiosfx":
    case "audio":
      return "audio";
    case "subtitle":
      return "subtitle";
    default:
      return "unknown";
  }
}

/**
 * Checks whether a media asset kind can be placed onto a target timeline track kind.
 * - Video / Image / Photo / Composite / PSD / Model3d -> Video tracks ONLY
 * - Audio -> AudioBgm / AudioAmbient / AudioSfx tracks ONLY
 * - Subtitle -> Subtitle tracks ONLY
 */
export function isAssetKindCompatibleWithTrackKind(
  assetKind: DirectDndAssetKind | string,
  trackKind: DirectDndTrackKind | string,
): boolean {
  const assetFamily = normalizeAssetKind(String(assetKind));
  const trackFamily = normalizeTrackFamily(String(trackKind));
  if (assetFamily === "visual") return trackFamily === "video";
  if (assetFamily === "audio") return trackFamily === "audio";
  if (assetFamily === "subtitle") return trackFamily === "subtitle";
  return false;
}

/**
 * Checks whether a timeline clip can be moved vertically from one track to another.
 * - Video <-> Video ONLY
 * - Audio <-> Audio ONLY (AudioBgm / AudioAmbient / AudioSfx)
 * - Subtitle tracks never accept media clip cross-track moves
 */
export function areTrackKindsCompatibleForClipMove(
  sourceTrackKind: DirectDndTrackKind | string,
  targetTrackKind: DirectDndTrackKind | string,
): boolean {
  const srcFamily = normalizeTrackFamily(String(sourceTrackKind));
  const dstFamily = normalizeTrackFamily(String(targetTrackKind));
  if (srcFamily === "video" && dstFamily === "video") return true;
  if (srcFamily === "audio" && dstFamily === "audio") return true;
  return false;
}

/**
 * Checks whether a preset/transition payload can be applied directly to a clip on the given track.
 */
export function isPresetCompatibleWithTrackKind(
  presetCategory: string,
  trackKind: DirectDndTrackKind | string,
): boolean {
  const trackFamily = normalizeTrackFamily(String(trackKind));
  const category = presetCategory.trim().toLowerCase();
  if (trackFamily === "subtitle") {
    return category === "subtitle_style";
  }
  if (trackFamily === "audio") {
    return category === "audio_mix" || category === "custom_macro";
  }
  if (trackFamily === "video") {
    return category !== "subtitle_style";
  }
  return false;
}

/**
 * Classifies an OS-dropped file name / MIME type into a normalized asset kind.
 */
export function classifyDroppedFileKind(
  fileName: string,
  mimeType = "",
): MediaAssetKindDto | "subtitle" {
  const lowerMime = mimeType.trim().toLowerCase();
  const ext = fileName.split(".").pop()?.trim().toLowerCase() ?? "";
  if (ext === "srt" || ext === "vtt") return "subtitle";
  if (ext === "psd") return "psd";
  if (["glb", "gltf", "obj", "fbx", "stl", "usdz", "dae", "ply", "3ds"].includes(ext)) {
    return "model3d";
  }
  if (
    lowerMime.startsWith("audio/") ||
    ["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "aiff"].includes(ext)
  ) {
    return "audio";
  }
  if (lowerMime.startsWith("video/") || ["mp4", "mov", "mkv", "webm", "avi", "m4v"].includes(ext)) {
    return "video";
  }
  return "image";
}

/**
 * Picks the target track for an asset: uses `preferredTrackId` when compatible,
 * otherwise auto-routes to the first compatible track (e.g., audio -> audio_bgm, visual -> v1).
 */
export function resolveBestTrackForAssetKind(
  tracks: readonly TimelineTrackDto_Serialize[],
  assetKind: DirectDndAssetKind | string,
  preferredTrackId?: string | null,
): { track: TimelineTrackDto_Serialize; autoRouted: boolean } | null {
  if (preferredTrackId) {
    const preferred = tracks.find((track) => track.id === preferredTrackId);
    if (preferred && isAssetKindCompatibleWithTrackKind(assetKind, preferred.kind)) {
      return { track: preferred, autoRouted: false };
    }
  }
  const assetFamily = normalizeAssetKind(String(assetKind));
  if (assetFamily === "audio") {
    const bgm = tracks.find((track) => track.kind === "audio_bgm");
    const fallbackAudio =
      bgm ?? tracks.find((track) => track.kind === "audio_ambient" || track.kind === "audio_sfx");
    return fallbackAudio ? { track: fallbackAudio, autoRouted: true } : null;
  }
  if (assetFamily === "visual") {
    const mainVideo =
      tracks.find((track) => track.id === "v1" && track.kind === "video") ??
      tracks.find((track) => track.kind === "video");
    return mainVideo ? { track: mainVideo, autoRouted: true } : null;
  }
  if (assetFamily === "subtitle") {
    const subTrack = tracks.find((track) => track.kind === "subtitle");
    return subTrack ? { track: subTrack, autoRouted: true } : null;
  }
  return null;
}

export function serializeMediaAssetDragPayload(payload: MediaAssetDragPayload): string {
  return JSON.stringify({
    assetId: payload.assetId,
    kind: payload.kind,
    name: payload.name,
    durationMs: Math.max(100, Math.round(payload.durationMs)),
    ...(payload.sourcePath ? { sourcePath: payload.sourcePath } : {}),
  });
}

export function parseMediaAssetDragPayload(
  raw: string | null | undefined,
): MediaAssetDragPayload | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed.assetId !== "string" ||
      parsed.assetId.trim() === "" ||
      typeof parsed.kind !== "string" ||
      typeof parsed.name !== "string" ||
      typeof parsed.durationMs !== "number" ||
      !Number.isFinite(parsed.durationMs)
    ) {
      return null;
    }
    return {
      assetId: parsed.assetId,
      kind: parsed.kind as MediaAssetDragPayload["kind"],
      name: parsed.name,
      durationMs: Math.max(100, Math.round(parsed.durationMs)),
      ...(typeof parsed.sourcePath === "string" && parsed.sourcePath.length > 0
        ? { sourcePath: parsed.sourcePath }
        : {}),
    };
  } catch {
    return null;
  }
}

export function serializePresetDragPayload(payload: PresetDragPayload): string {
  return JSON.stringify({
    presetId: payload.presetId,
    category: payload.category,
    name: payload.name,
    ...(payload.transitionStyle ? { transitionStyle: payload.transitionStyle } : {}),
    ...(payload.transitionKind ? { transitionKind: payload.transitionKind } : {}),
    ...(typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)
      ? { durationMs: Math.max(50, Math.round(payload.durationMs)) }
      : {}),
  });
}

export function parsePresetDragPayload(raw: string | null | undefined): PresetDragPayload | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed.presetId !== "string" ||
      parsed.presetId.trim() === "" ||
      typeof parsed.category !== "string" ||
      typeof parsed.name !== "string"
    ) {
      return null;
    }
    return {
      presetId: parsed.presetId,
      category: parsed.category,
      name: parsed.name,
      ...(typeof parsed.transitionStyle === "string"
        ? { transitionStyle: parsed.transitionStyle as TransitionStyleId }
        : {}),
      ...(typeof parsed.transitionKind === "string"
        ? { transitionKind: parsed.transitionKind as TransitionKindDto }
        : {}),
      ...(typeof parsed.durationMs === "number" && Number.isFinite(parsed.durationMs)
        ? { durationMs: Math.max(50, Math.round(parsed.durationMs)) }
        : {}),
    };
  } catch {
    return null;
  }
}

function listDataTransferTypes(types: DataTransferReadLike["types"]): string[] {
  if (!types) return [];
  return Array.from(types as Iterable<string>);
}

export function hasMediaAssetDragType(
  dataTransfer: DataTransferReadLike | null | undefined,
): boolean {
  if (!dataTransfer) return false;
  const types = listDataTransferTypes(dataTransfer.types);
  if (types.includes(SHITATEYA_MEDIA_ASSET_MIME)) return true;
  return activeTimelineDragSession?.kind === "media-asset";
}

export function hasPresetDragType(dataTransfer: DataTransferReadLike | null | undefined): boolean {
  if (!dataTransfer) return false;
  const types = listDataTransferTypes(dataTransfer.types);
  if (types.includes(SHITATEYA_PRESET_MIME)) return true;
  return activeTimelineDragSession?.kind === "preset";
}

export function hasOsFileDragType(dataTransfer: DataTransferReadLike | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (hasMediaAssetDragType(dataTransfer) || hasPresetDragType(dataTransfer)) {
    return false;
  }
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return true;
  }
  const types = listDataTransferTypes(dataTransfer.types);
  return types.includes("Files");
}

export function writeMediaAssetDragPayload(
  dataTransfer: DataTransferWriteLike | null | undefined,
  payload: MediaAssetDragPayload,
): void {
  setActiveMediaAssetDrag(payload);
  if (!dataTransfer) return;
  try {
    dataTransfer.setData(SHITATEYA_MEDIA_ASSET_MIME, serializeMediaAssetDragPayload(payload));
    dataTransfer.setData("text/plain", payload.name);
    if ("effectAllowed" in dataTransfer) {
      dataTransfer.effectAllowed = "copy";
    }
  } catch {
    // Ignore restricted dataTransfer writes in synthetic test environments
  }
}

export function readMediaAssetDragPayload(
  dataTransfer: DataTransferReadLike | null | undefined,
): MediaAssetDragPayload | null {
  if (dataTransfer?.getData) {
    const raw = dataTransfer.getData(SHITATEYA_MEDIA_ASSET_MIME);
    const parsed = parseMediaAssetDragPayload(raw);
    if (parsed) return parsed;
  }
  if (activeTimelineDragSession?.kind === "media-asset") {
    return activeTimelineDragSession.payload;
  }
  return null;
}

export function writePresetDragPayload(
  dataTransfer: DataTransferWriteLike | null | undefined,
  payload: PresetDragPayload,
): void {
  setActivePresetDrag(payload);
  if (!dataTransfer) return;
  try {
    dataTransfer.setData(SHITATEYA_PRESET_MIME, serializePresetDragPayload(payload));
    dataTransfer.setData("text/plain", payload.name);
    if ("effectAllowed" in dataTransfer) {
      dataTransfer.effectAllowed = "copy";
    }
  } catch {
    // Ignore restricted dataTransfer writes in synthetic test environments
  }
}

export function readPresetDragPayload(
  dataTransfer: DataTransferReadLike | null | undefined,
): PresetDragPayload | null {
  if (dataTransfer?.getData) {
    const raw = dataTransfer.getData(SHITATEYA_PRESET_MIME);
    const parsed = parsePresetDragPayload(raw);
    if (parsed) return parsed;
  }
  if (activeTimelineDragSession?.kind === "preset") {
    return activeTimelineDragSession.payload;
  }
  return null;
}

/**
 * Resolves a rich 11-style TransitionStyleId from a CreativePreset when applicable.
 */
export function inferTransitionStyleFromCreativePreset(
  preset: Pick<CreativePreset, "id" | "category" | "source_preset_ids">,
): TransitionStyleId | undefined {
  if (preset.category !== "transition") return undefined;
  const key = `${preset.id} ${preset.source_preset_ids.join(" ")}`.toLowerCase();
  if (key.includes("whip_zoom_in")) return "whip_zoom_in";
  if (key.includes("whip_zoom_out")) return "whip_zoom_out";
  if (key.includes("spin")) return "spin";
  if (key.includes("white_flash") || key.includes("flash")) return "white_flash";
  if (key.includes("dip_to_black") || key.includes("dip_black")) return "dip_black";
  if (key.includes("blur_dissolve") || key.includes("blur")) return "blur_dissolve";
  if (key.includes("light_leak")) return "light_leak";
  if (key.includes("glitch") || key.includes("rgb_split")) return "glitch_rgb";
  if (key.includes("film_burn")) return "film_burn";
  if (key.includes("wipe")) return "angled_wipe";
  return "cross_dissolve";
}

/**
 * Computes the timeline drop timestamp (with optional magnetic snap) and visual guide X in pixels.
 */
export function computeDropTimeMs(
  clientX: number,
  laneRect: DropLaneRectLike,
  pixelsPerSecond: number,
  scrollLeft: number,
  snapTargetsMs: readonly number[] = [],
  snapThresholdPx = DEFAULT_DROP_SNAP_THRESHOLD_PX,
): DropTimeCalculationResult {
  const safePps = Number.isFinite(pixelsPerSecond) && pixelsPerSecond > 0 ? pixelsPerSecond : 38;
  const safeScroll = Number.isFinite(scrollLeft) ? Math.max(0, scrollLeft) : 0;
  const offsetX = Math.max(0, clientX - laneRect.left + safeScroll);
  const rawTimeMs = Math.max(0, Math.round((offsetX / safePps) * 1000));

  const thresholdMs =
    Number.isFinite(snapThresholdPx) && snapThresholdPx > 0
      ? Math.round((snapThresholdPx / safePps) * 1000)
      : 0;

  if (thresholdMs > 0 && snapTargetsMs.length > 0) {
    let bestTarget: number | null = null;
    let bestDist = thresholdMs + 1;
    for (const target of snapTargetsMs) {
      if (!Number.isFinite(target) || target < 0) continue;
      const dist = Math.abs(target - rawTimeMs);
      if (dist <= thresholdMs && dist < bestDist) {
        bestDist = dist;
        bestTarget = Math.max(0, Math.round(target));
      }
    }
    if (bestTarget !== null) {
      return {
        startMs: bestTarget,
        rawTimeMs,
        guideX: (bestTarget / 1000) * safePps,
        snapped: true,
        snapGuideMs: bestTarget,
      };
    }
  }

  return {
    startMs: rawTimeMs,
    rawTimeMs,
    guideX: (rawTimeMs / 1000) * safePps,
    snapped: false,
    snapGuideMs: null,
  };
}

/**
 * Resolves the target compatible track during vertical clip dragging (`V1 <-> V2`, `A1 <-> A2`).
 * Enforces a vertical movement threshold so horizontal positioning stays rock-steady without
 * accidental track jumps, and blocks incompatible cross-kind moves (`V1 -> A1`, `V1 -> S1`).
 */
export function resolveTargetTrackForVerticalDrag(
  pointerY: number,
  trackRowRects: readonly TrackRowRect[],
  sourceTrackKind: TrackKindDto,
  options?: {
    readonly sourceTrackId?: string;
    readonly startPointerY?: number;
    readonly verticalThresholdPx?: number;
  },
): VerticalTrackDragResolution {
  const sourceTrackId = options?.sourceTrackId ?? null;
  const thresholdPx = options?.verticalThresholdPx ?? VERTICAL_TRACK_DRAG_THRESHOLD_PX;

  if (
    sourceTrackId !== null &&
    typeof options?.startPointerY === "number" &&
    Number.isFinite(options.startPointerY) &&
    Math.abs(pointerY - options.startPointerY) < thresholdPx
  ) {
    return {
      targetTrackId: sourceTrackId,
      hoveredTrackId: sourceTrackId,
      isCrossTrack: false,
      compatible: true,
    };
  }

  if (trackRowRects.length === 0) {
    return {
      targetTrackId: sourceTrackId,
      hoveredTrackId: sourceTrackId,
      isCrossTrack: false,
      compatible: true,
    };
  }

  let hoveredRow = trackRowRects.find((row) => pointerY >= row.top && pointerY <= row.bottom);
  if (!hoveredRow) {
    // Clamp to topmost or bottommost row if pointer moved slightly past lane edges
    const sorted = [...trackRowRects].sort((a, b) => a.top - b.top);
    if (pointerY < sorted[0].top) {
      hoveredRow = sorted[0];
    } else if (pointerY > sorted[sorted.length - 1].bottom) {
      hoveredRow = sorted[sorted.length - 1];
    } else {
      // Between borders (1px gap): choose closest row center
      let closest = sorted[0];
      let closestDist = Number.POSITIVE_INFINITY;
      for (const row of sorted) {
        const center = (row.top + row.bottom) / 2;
        const dist = Math.abs(pointerY - center);
        if (dist < closestDist) {
          closestDist = dist;
          closest = row;
        }
      }
      hoveredRow = closest;
    }
  }

  if (!hoveredRow) {
    return {
      targetTrackId: sourceTrackId,
      hoveredTrackId: null,
      isCrossTrack: false,
      compatible: false,
    };
  }

  const compatible = areTrackKindsCompatibleForClipMove(sourceTrackKind, hoveredRow.trackKind);
  if (!compatible) {
    return {
      targetTrackId: sourceTrackId,
      hoveredTrackId: hoveredRow.trackId,
      isCrossTrack: false,
      compatible: false,
    };
  }

  return {
    targetTrackId: hoveredRow.trackId,
    hoveredTrackId: hoveredRow.trackId,
    isCrossTrack: sourceTrackId !== null && hoveredRow.trackId !== sourceTrackId,
    compatible: true,
  };
}
