import type {
  TimelineSnapshotDto_Serialize,
  VoiceCleanupSpecDto_Deserialize,
  VoiceCleanupSpecDto_Serialize,
} from "../../generated/bindings";
import { normalizeVoiceCleanupSpec, type VoiceCleanupSpec } from "./voiceCleanupEngine";
import { type VoiceCleanupTrackState, voiceCleanupActions } from "./voiceCleanupStore";

export function voiceCleanupSpecToDto(
  spec: VoiceCleanupSpec,
  bypassed = false,
): VoiceCleanupSpecDto_Deserialize {
  const normalized = normalizeVoiceCleanupSpec(spec);
  return {
    enabled: normalized.enabled,
    presetId: normalized.presetId,
    voiceIsolationPct: normalized.voiceIsolationPct,
    rumbleCutHz: normalized.rumbleCutHz,
    deEsserReductionDb: normalized.deEsserReductionDb,
    deEsserFreqHz: normalized.deEsserFreqHz,
    humRemovalMode: normalized.humRemovalMode,
    clarityBoostDb: normalized.clarityBoostDb,
    bypassed: Boolean(bypassed),
  };
}

export function voiceCleanupTrackStateFromDto(
  dto: VoiceCleanupSpecDto_Serialize | VoiceCleanupSpecDto_Deserialize,
): VoiceCleanupTrackState {
  return {
    spec: normalizeVoiceCleanupSpec({
      enabled: dto.enabled,
      presetId: dto.presetId as VoiceCleanupSpec["presetId"],
      voiceIsolationPct: dto.voiceIsolationPct ?? 0,
      rumbleCutHz: dto.rumbleCutHz as VoiceCleanupSpec["rumbleCutHz"],
      deEsserReductionDb: dto.deEsserReductionDb ?? 0,
      deEsserFreqHz: dto.deEsserFreqHz,
      humRemovalMode: dto.humRemovalMode,
      clarityBoostDb: dto.clarityBoostDb ?? 0,
    }),
    bypassCompare: Boolean(dto.bypassed),
  };
}

/**
 * Hydrates `voiceCleanupStore` for `timeline.projectId` from the `.sht`-persisted
 * `timeline.trackVoiceCleanup` map when opening, creating, or live-syncing a project.
 */
export function hydrateVoiceCleanupFromTimeline(timeline: TimelineSnapshotDto_Serialize): void {
  const rawMap = timeline.trackVoiceCleanup ?? {};
  const nextStates: Record<string, VoiceCleanupTrackState> = {};
  for (const [trackId, dto] of Object.entries(rawMap)) {
    if (!dto) continue;
    nextStates[trackId] = voiceCleanupTrackStateFromDto(dto);
  }
  voiceCleanupActions.hydrateProjectFromBackend(timeline.projectId, nextStates);
}
