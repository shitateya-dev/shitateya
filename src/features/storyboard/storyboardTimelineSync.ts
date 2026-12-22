import type { ExtendedStudioClient } from "../../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ZERO_CLIP_ADJUSTMENT,
} from "../../app/studioTypes";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { planStoryboardTimelineSync, type StoryboardCut } from "./storyboardEngine";

export interface SyncStoryboardToTimelineResult {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly project: ProjectSnapshotDto_Serialize;
  readonly syncedCutCount: number;
  readonly syncedSubtitleCount: number;
  readonly syncedAudioCount: number;
  readonly totalDurationMs: number;
  readonly linksByCutId: Record<
    string,
    {
      linkedTimelineClipId: string;
      linkedSubtitleCueId?: string;
      linkedAudioClipId?: string;
    }
  >;
  readonly syncedAtIso: string;
}

export async function executeStoryboardTimelineSync(params: {
  client: ExtendedStudioClient;
  project: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
  cuts: readonly StoryboardCut[];
  registerBrowserImage?: (sourcePath: string, dataUrl: string) => void;
}): Promise<SyncStoryboardToTimelineResult> {
  const { client, cuts, registerBrowserImage } = params;
  let latestProject = params.project;
  let latestTimeline = params.timeline;

  const plan = planStoryboardTimelineSync(cuts, latestTimeline);

  // 1. Register any data-URL / browser-local visuals and ensure media assets exist in pool.
  const pathsToRegister: string[] = [];
  const existingPaths = new Set(latestProject.mediaPool.map((asset) => asset.path));
  for (const clipPlan of plan.videoClipsToPlace) {
    if (
      registerBrowserImage &&
      clipPlan.displayUrl &&
      (clipPlan.displayUrl.startsWith("data:") || clipPlan.displayUrl.startsWith("blob:"))
    ) {
      registerBrowserImage(clipPlan.sourcePath, clipPlan.displayUrl);
    }
    if (!existingPaths.has(clipPlan.sourcePath)) {
      existingPaths.add(clipPlan.sourcePath);
      pathsToRegister.push(clipPlan.sourcePath);
    }
  }
  for (const audioPlan of plan.audioClipsToPlace) {
    if (!existingPaths.has(audioPlan.sourcePath)) {
      existingPaths.add(audioPlan.sourcePath);
      pathsToRegister.push(audioPlan.sourcePath);
    }
  }

  if (pathsToRegister.length > 0) {
    const mediaRes = await client.addMediaAssets({
      projectId: latestProject.id,
      paths: pathsToRegister,
    });
    latestProject = mediaRes.project;
  }

  // 2. Remove previously synced storyboard clips & subtitles to guarantee zero duplicates.
  for (const item of plan.clipIdsToRemove) {
    latestTimeline = await client.removeTimelineClip({
      projectId: latestProject.id,
      trackId: item.trackId,
      clipId: item.clipId,
    });
  }

  const subtitleTrack = latestTimeline.tracks.find((track) => track.kind === "subtitle");
  if (subtitleTrack) {
    for (const cueId of plan.subtitleCueIdsToRemove) {
      latestTimeline = await client.removeSubtitleCue({
        projectId: latestProject.id,
        trackId: subtitleTrack.id,
        cueId,
      });
    }
  }

  // 3. Place storyboard video cuts sequentially at exact startMs / durationMs.
  const targetVideoTrack =
    latestTimeline.tracks.find((track) => track.kind === "video" && track.id === "v1") ??
    latestTimeline.tracks.find((track) => track.kind === "video");

  const linksByCutId: SyncStoryboardToTimelineResult["linksByCutId"] = {};

  if (targetVideoTrack) {
    for (const clipPlan of plan.videoClipsToPlace) {
      latestTimeline = await client.addTimelineClip({
        projectId: latestProject.id,
        trackId: targetVideoTrack.id,
        placementMode: "overlay",
        clip: {
          id: clipPlan.clipId,
          name: clipPlan.name,
          sourcePath: clipPlan.sourcePath,
          startMs: clipPlan.startMs,
          durationMs: clipPlan.durationMs,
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
      linksByCutId[clipPlan.cutId] = {
        linkedTimelineClipId: clipPlan.clipId,
      };
    }
  }

  // 4. Upsert dialogue subtitles bound to each cut's exact [startMs, endMs).
  if (subtitleTrack) {
    for (const subPlan of plan.subtitleCuesToUpsert) {
      latestTimeline = await client.upsertSubtitleCue({
        projectId: latestProject.id,
        trackId: subtitleTrack.id,
        cue: {
          id: subPlan.cueId,
          startMs: subPlan.startMs,
          endMs: subPlan.endMs,
          text: subPlan.text,
          style: { ...DEFAULT_SUBTITLE_STYLE },
        },
      });
      if (linksByCutId[subPlan.cutId]) {
        linksByCutId[subPlan.cutId].linkedSubtitleCueId = subPlan.cueId;
      } else {
        linksByCutId[subPlan.cutId] = {
          linkedTimelineClipId: "",
          linkedSubtitleCueId: subPlan.cueId,
        };
      }
    }
  }

  // 5. Place linked audio attachments that carry a media sourcePath onto an audio track.
  const targetAudioTrack =
    latestTimeline.tracks.find((track) => track.kind === "audio_ambient") ??
    latestTimeline.tracks.find((track) => track.kind === "audio_sfx") ??
    latestTimeline.tracks.find((track) => track.kind === "audio_bgm");

  if (targetAudioTrack) {
    for (const audioPlan of plan.audioClipsToPlace) {
      latestTimeline = await client.addTimelineClip({
        projectId: latestProject.id,
        trackId: targetAudioTrack.id,
        placementMode: "overlay",
        clip: {
          id: audioPlan.clipId,
          name: audioPlan.name,
          sourcePath: audioPlan.sourcePath,
          startMs: audioPlan.startMs,
          durationMs: audioPlan.durationMs,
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
      if (linksByCutId[audioPlan.cutId]) {
        linksByCutId[audioPlan.cutId].linkedAudioClipId = audioPlan.clipId;
      }
    }
  }

  return {
    timeline: latestTimeline,
    project: latestProject,
    syncedCutCount: plan.videoClipsToPlace.length,
    syncedSubtitleCount: plan.subtitleCuesToUpsert.length,
    syncedAudioCount: plan.audioClipsToPlace.length,
    totalDurationMs: plan.totalDurationMs,
    linksByCutId,
    syncedAtIso: new Date().toISOString(),
  };
}
