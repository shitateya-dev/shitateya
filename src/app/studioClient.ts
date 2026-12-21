import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  type AddClipInput_Deserialize,
  type AddLayerInput_Deserialize,
  type AddTrackInput,
  type AgentBridgeStatusDto_Serialize,
  type AgentSyncEventDto,
  type AppInfoDto,
  type ApplyAdjustmentInput,
  type ApplyCropInput_Deserialize,
  type AudioMixPresetDto,
  type CreateProjectInput,
  commands,
  type ExportImageInput,
  type ExportImageResultDto,
  type ExportVideoInput,
  type ExportVideoResultDto,
  type ImportPsdInput,
  type LayerDto_Serialize,
  type OpenProjectInput,
  type ProjectSnapshotDto_Serialize,
  type ReorderLayersInput,
  type SaveProjectInput,
  type SetAudioMixPresetInput,
  type SetTransitionInput_Deserialize,
  type SetWorkspaceInput,
  type TimelineClipDto_Serialize,
  type TimelineSnapshotDto_Serialize,
  type TimelineTrackDto_Serialize,
  type UpdateClipAdjustmentInput,
  type UpdateClipTransformInput,
  type UpdateLayerInput_Deserialize,
  type UpsertDuckingRuleInput,
  type UpsertSubtitleCueInput,
} from "../generated/bindings";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  type StudioClient,
  ZERO_CLIP_ADJUSTMENT,
  ZERO_COLOR_ADJUSTMENT,
} from "./studioTypes";
import { isTrackExcludedByMixPreset } from "./timecode";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function computeTotalDurationMs(tracks: TimelineTrackDto_Serialize[]): number {
  let maxEnd = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      maxEnd = Math.max(maxEnd, clip.startMs + clip.durationMs);
    }
    for (const cue of track.subtitleCues) {
      maxEnd = Math.max(maxEnd, cue.endMs);
    }
  }
  return Math.max(15000, maxEnd);
}

function computeAudibleTrackIds(
  tracks: TimelineTrackDto_Serialize[],
  preset: AudioMixPresetDto,
): string[] {
  const audioTracks = tracks.filter(
    (track) =>
      track.kind === "audio_bgm" || track.kind === "audio_ambient" || track.kind === "audio_sfx",
  );
  const anySolo = audioTracks.some((track) => track.solo);
  return audioTracks
    .filter((track) => {
      if (isTrackExcludedByMixPreset(track, preset)) return false;
      if (track.muted) return false;
      if (anySolo && !track.solo) return false;
      return true;
    })
    .map((track) => track.id);
}

function buildStarterTimeline(
  projectId: string,
  width: number,
  height: number,
  fps: number,
): TimelineSnapshotDto_Serialize {
  const tracks: TimelineTrackDto_Serialize[] = [
    {
      id: "v3",
      name: "V3 写真重ね",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      subtitleCues: [],
      clips: [
        {
          id: "clip_v3_photo",
          name: "Photo: autumn_portrait.png",
          sourcePath: "studio://photo/autumn_portrait.png",
          startMs: 4200,
          durationMs: 7400,
          sourceInMs: 0,
          transform: {
            ...DEFAULT_CLIP_TRANSFORM,
            zoom: 0.44,
            panX: 0.24,
            panY: -0.22,
            opacity: 0.96,
          },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT, exposure: 0.15, contrast: 0.1 },
          transitionIn: { kind: "cross_dissolve", durationMs: 600 },
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
      ],
    },
    {
      id: "v2",
      name: "V2 インサート",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      subtitleCues: [],
      clips: [
        {
          id: "clip_v2_collage",
          name: "Photo: coffee_table.jpg",
          sourcePath: "studio://photo/coffee_table.jpg",
          startMs: 13200,
          durationMs: 6800,
          sourceInMs: 0,
          transform: {
            ...DEFAULT_CLIP_TRANSFORM,
            zoom: 0.52,
            panX: -0.18,
            panY: 0.16,
            opacity: 0.94,
          },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT, saturation: 0.12, temperature: 0.14 },
          transitionIn: { kind: "slide", durationMs: 500 },
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
      ],
    },
    {
      id: "v1",
      name: "V1 メイン映像",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      subtitleCues: [],
      clips: [
        {
          id: "clip_v1_walk",
          name: "street_evening_01.mp4",
          sourcePath: "studio://video/street_evening_01.mp4",
          startMs: 0,
          durationMs: 11800,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM, zoom: 1.05, panY: -0.04 },
          adjustment: {
            ...ZERO_CLIP_ADJUSTMENT,
            exposure: 0.25,
            shadows: 0.2,
            temperature: 0.12,
          },
          transitionIn: { kind: "fade", durationMs: 500 },
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
        {
          id: "clip_v1_harbor",
          name: "harbor_sunset_02.mp4",
          sourcePath: "studio://video/harbor_sunset_02.mp4",
          startMs: 11800,
          durationMs: 12200,
          sourceInMs: 400,
          transform: { ...DEFAULT_CLIP_TRANSFORM, zoom: 1.08 },
          adjustment: {
            ...ZERO_CLIP_ADJUSTMENT,
            exposure: 0.1,
            contrast: 0.14,
            saturation: 0.08,
          },
          transitionIn: { kind: "cross_dissolve", durationMs: 800 },
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
      ],
    },
    {
      id: "sub_1",
      name: "T1 字幕",
      kind: "subtitle",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [
        {
          id: "cue_1",
          startMs: 1200,
          endMs: 5800,
          text: "夕暮れの坂道で 風が少しだけ冷たくなる",
          style: { ...DEFAULT_SUBTITLE_STYLE },
        },
        {
          id: "cue_2",
          startMs: 6400,
          endMs: 11400,
          text: "シャッターを切るたび 今日の色が残っていく",
          style: { ...DEFAULT_SUBTITLE_STYLE },
        },
        {
          id: "cue_3",
          startMs: 12800,
          endMs: 18600,
          text: "波の向こうに灯る明かり まだ帰らないでいよう",
          style: { ...DEFAULT_SUBTITLE_STYLE },
        },
      ],
    },
    {
      id: "a1",
      name: "A1 BGM",
      kind: "audio_bgm",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: -3,
      subtitleCues: [],
      clips: [
        {
          id: "clip_a1_bgm",
          name: "autumn_acoustic_theme.wav",
          sourcePath: "studio://audio/autumn_acoustic_theme.wav",
          startMs: 0,
          durationMs: 24000,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: { kind: "fade", durationMs: 1000 },
          keyframes: [],
          effects: [],
          volumeDb: -3,
          muted: false,
        },
      ],
    },
    {
      id: "a2",
      name: "A2 現場音",
      kind: "audio_ambient",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: -1,
      subtitleCues: [],
      clips: [
        {
          id: "clip_a2_voice1",
          name: "street_dialogue_01.wav",
          sourcePath: "studio://audio/street_dialogue_01.wav",
          startMs: 2600,
          durationMs: 6200,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
        {
          id: "clip_a2_voice2",
          name: "harbor_voice_02.wav",
          sourcePath: "studio://audio/harbor_voice_02.wav",
          startMs: 14400,
          durationMs: 5600,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
      ],
    },
    {
      id: "a3",
      name: "A3 効果音",
      kind: "audio_sfx",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: -4,
      subtitleCues: [],
      clips: [
        {
          id: "clip_a3_shutter",
          name: "camera_shutter_click.wav",
          sourcePath: "studio://audio/camera_shutter_click.wav",
          startMs: 4200,
          durationMs: 1600,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: -2,
          muted: false,
        },
        {
          id: "clip_a3_whoosh",
          name: "soft_transition_whoosh.wav",
          sourcePath: "studio://audio/soft_transition_whoosh.wav",
          startMs: 11500,
          durationMs: 1400,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: -5,
          muted: false,
        },
      ],
    },
  ];

  const activeMixPreset: AudioMixPresetDto = "full_mix";
  return {
    projectId,
    width,
    height,
    fps,
    totalDurationMs: computeTotalDurationMs(tracks),
    activeMixPreset,
    audibleTrackIds: computeAudibleTrackIds(tracks, activeMixPreset),
    tracks,
    duckingRules: [
      {
        id: "duck_bgm_on_voice",
        triggerTrackId: "a2",
        targetTrackId: "a1",
        attenuationDb: -12,
        attackMs: 120,
        releaseMs: 420,
        enabled: true,
      },
    ],
    revision: 1,
  };
}

function buildStarterLayers(): LayerDto_Serialize[] {
  return [
    {
      id: "layer_bg_photo",
      name: "夕暮れの街並み (RAW)",
      kind: "image",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: "studio://photo/golden_hour_street.png",
      adjustment: { ...ZERO_COLOR_ADJUSTMENT },
      locked: false,
    },
    {
      id: "layer_subject_cutout",
      name: "被写体ポートレート (PSD)",
      kind: "image",
      visible: true,
      opacity: 0.94,
      blendMode: "normal",
      sourcePath: "studio://photo/autumn_portrait.png",
      adjustment: { ...ZERO_COLOR_ADJUSTMENT, exposure: 0.15, contrast: 0.08 },
      locked: false,
    },
    {
      id: "layer_warm_grade",
      name: "フィルム質感オーバーレイ",
      kind: "adjustment",
      visible: true,
      opacity: 0.55,
      blendMode: "overlay",
      sourcePath: null,
      adjustment: {
        ...ZERO_COLOR_ADJUSTMENT,
        contrast: 0.12,
        temperature: 0.18,
        vignette: 0.15,
      },
      locked: false,
    },
    {
      id: "layer_title_text",
      name: "AUTUMN REEL 2026",
      kind: "text",
      visible: true,
      opacity: 0.92,
      blendMode: "normal",
      sourcePath: null,
      adjustment: { ...ZERO_COLOR_ADJUSTMENT },
      locked: false,
    },
  ];
}

interface BrowserProjectRecord {
  snapshot: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
  undoStack: ProjectSnapshotDto_Serialize[];
  redoStack: ProjectSnapshotDto_Serialize[];
}

export function createBrowserStudioClient(): StudioClient {
  const projects = new Map<string, BrowserProjectRecord>();
  const syncEvents: AgentSyncEventDto[] = [
    {
      projectId: "proj_studio_01",
      revision: 3,
      source: "mcp:shitateya",
      summary: "AI 仮縫い: 9:16 リール構成と BGM ダッキング規則 (-12dB) を適用",
      occurredAt: nowIso(),
    },
  ];
  const listeners = new Set<(event: AgentSyncEventDto) => void>();
  let projectCounter = 1;
  let layerCounter = 10;

  const commitProjectMutation = (
    record: BrowserProjectRecord,
    mutate: (next: ProjectSnapshotDto_Serialize) => void,
    recordHistory = true,
  ): ProjectSnapshotDto_Serialize => {
    if (recordHistory) {
      record.undoStack.push(deepClone(record.snapshot));
      if (record.undoStack.length > 50) {
        record.undoStack.shift();
      }
      record.redoStack = [];
    }
    const next = deepClone(record.snapshot);
    mutate(next);
    next.revision += 1;
    next.updatedAt = nowIso();
    next.canUndo = record.undoStack.length > 0;
    next.canRedo = record.redoStack.length > 0;
    next.previewUri = `shitateya-media://localhost/preview/${next.id}/${next.revision}`;
    record.snapshot = next;
    return deepClone(next);
  };

  const requireRecord = (projectId: string): BrowserProjectRecord => {
    const found = projects.get(projectId);
    if (!found) {
      throw new Error(`Project not found: ${projectId}`);
    }
    return found;
  };

  const registerStarterIfEmpty = (input: CreateProjectInput): ProjectSnapshotDto_Serialize => {
    const id = `proj_studio_${String(projectCounter).padStart(2, "0")}`;
    projectCounter += 1;
    const isStarter = projectCounter === 2;
    const createdAt = nowIso();
    const snapshot: ProjectSnapshotDto_Serialize = {
      id,
      name: input.name,
      revision: isStarter ? 3 : 1,
      createdAt,
      updatedAt: createdAt,
      filePath: null,
      canvas: { ...input.canvas },
      crop: null,
      masterAdjustment: isStarter
        ? {
            exposure: 0.2,
            contrast: 0.12,
            highlights: -0.1,
            shadows: 0.18,
            saturation: 0.08,
            temperature: 0.1,
            tint: 0.02,
            sharpness: 0.15,
            vignette: 0.12,
          }
        : { ...ZERO_COLOR_ADJUSTMENT },
      layers: isStarter
        ? buildStarterLayers()
        : [
            {
              id: `layer_bg_${layerCounter++}`,
              name: "背景キャンバス",
              kind: "solid_fill",
              visible: true,
              opacity: 1,
              blendMode: "normal",
              sourcePath: null,
              adjustment: { ...ZERO_COLOR_ADJUSTMENT },
              locked: false,
            },
          ],
      mediaPool: [],
      activeWorkspace: "photo",
      canUndo: false,
      canRedo: false,
      previewUri: `shitateya-media://localhost/preview/${id}/${isStarter ? 3 : 1}`,
    };

    const timeline = buildStarterTimeline(
      id,
      input.canvas.width,
      input.canvas.height,
      input.canvas.fps,
    );
    projects.set(id, {
      snapshot,
      timeline,
      undoStack: [],
      redoStack: [],
    });
    return deepClone(snapshot);
  };

  return {
    mode: "browser",

    async getAppInfo(): Promise<AppInfoDto> {
      return {
        name: "Shitateya",
        version: "0.0.1",
        mediaProtocolScheme: "shitateya-media",
        workspaces: ["photo", "timeline"],
      };
    },

    async getAgentBridgeStatus(): Promise<AgentBridgeStatusDto_Serialize> {
      const latest = syncEvents[0];
      return {
        mcpReady: true,
        cliReady: true,
        liveSyncEnabled: true,
        connectedProjectId: latest?.projectId ?? null,
        lastRevision: latest?.revision ?? 1,
        recentEventCount: syncEvents.length,
      };
    },

    async listRecentSyncEvents(): Promise<AgentSyncEventDto[]> {
      return deepClone(syncEvents);
    },

    async createProject(input: CreateProjectInput): Promise<ProjectSnapshotDto_Serialize> {
      if (input.canvas.width <= 0 || input.canvas.height <= 0) {
        throw new Error("キャンバス幅・高さは 1px 以上を指定してください");
      }
      return registerStarterIfEmpty(input);
    },

    async getProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
      return deepClone(requireRecord(projectId).snapshot);
    },

    async openProject(input: OpenProjectInput): Promise<ProjectSnapshotDto_Serialize> {
      const fileName = input.path.split(/[\\/]/).pop() || "Opened Project";
      return registerStarterIfEmpty({
        name: fileName.replace(/\.shitateya(\.json)?$/i, ""),
        canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
      });
    },

    async saveProject(input: SaveProjectInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, () => {}, false);
    },

    async setWorkspace(input: SetWorkspaceInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(
        record,
        (next) => {
          next.activeWorkspace = input.workspace;
        },
        false,
      );
    },

    async addLayer(input: AddLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const layer: LayerDto_Serialize = {
          id: `layer_${layerCounter++}`,
          name: input.name,
          kind: input.kind,
          visible: true,
          opacity: 1,
          blendMode: "normal",
          sourcePath: input.sourcePath ?? null,
          adjustment: { ...ZERO_COLOR_ADJUSTMENT },
          locked: false,
        };
        next.layers.push(layer);
      });
    },

    async importPsd(input: ImportPsdInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const base = (input.psdPath.split(/[\\/]/).pop() || "design.psd").replace(/\.psd$/i, "");
      return commitProjectMutation(record, (next) => {
        next.layers.push(
          {
            id: `layer_psd_bg_${layerCounter++}`,
            name: `${base} / 背景マット`,
            kind: "image",
            visible: true,
            opacity: 1,
            blendMode: "normal",
            sourcePath: input.psdPath,
            adjustment: { ...ZERO_COLOR_ADJUSTMENT },
            locked: false,
          },
          {
            id: `layer_psd_fg_${layerCounter++}`,
            name: `${base} / 切り抜き被写体`,
            kind: "image",
            visible: true,
            opacity: 0.95,
            blendMode: "normal",
            sourcePath: input.psdPath,
            adjustment: { ...ZERO_COLOR_ADJUSTMENT, contrast: 0.08 },
            locked: false,
          },
          {
            id: `layer_psd_fx_${layerCounter++}`,
            name: `${base} / 乗算シャドウ`,
            kind: "adjustment",
            visible: true,
            opacity: 0.65,
            blendMode: "multiply",
            sourcePath: null,
            adjustment: { ...ZERO_COLOR_ADJUSTMENT, exposure: -0.1 },
            locked: false,
          },
        );
      });
    },

    async updateLayer(input: UpdateLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const layer = next.layers.find((item) => item.id === input.layerId);
        if (!layer) {
          throw new Error(`Layer not found: ${input.layerId}`);
        }
        if (input.name !== undefined && input.name !== null) layer.name = input.name;
        if (input.visible !== undefined && input.visible !== null) layer.visible = input.visible;
        if (input.opacity !== undefined && input.opacity !== null) {
          layer.opacity = Math.max(0, Math.min(1, input.opacity));
        }
        if (input.blendMode !== undefined && input.blendMode !== null) {
          layer.blendMode = input.blendMode;
        }
        if (input.adjustment !== undefined && input.adjustment !== null) {
          layer.adjustment = { ...input.adjustment };
        }
        if (input.locked !== undefined && input.locked !== null) layer.locked = input.locked;
      });
    },

    async reorderLayers(input: ReorderLayersInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const byId = new Map(next.layers.map((layer) => [layer.id, layer]));
        const reordered: LayerDto_Serialize[] = [];
        for (const id of input.orderedLayerIds) {
          const item = byId.get(id);
          if (item) {
            reordered.push(item);
            byId.delete(id);
          }
        }
        for (const leftover of byId.values()) {
          reordered.push(leftover);
        }
        next.layers = reordered;
      });
    },

    async applyMasterAdjustment(
      input: ApplyAdjustmentInput,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        next.masterAdjustment = { ...input.adjustment };
      });
    },

    async applyCrop(input: ApplyCropInput_Deserialize): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        next.crop = input.crop ? { ...input.crop } : null;
      });
    },

    async undoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(projectId);
      const previous = record.undoStack.pop();
      if (!previous) {
        return deepClone(record.snapshot);
      }
      record.redoStack.push(deepClone(record.snapshot));
      previous.canUndo = record.undoStack.length > 0;
      previous.canRedo = record.redoStack.length > 0;
      record.snapshot = previous;
      return deepClone(previous);
    },

    async redoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(projectId);
      const restored = record.redoStack.pop();
      if (!restored) {
        return deepClone(record.snapshot);
      }
      record.undoStack.push(deepClone(record.snapshot));
      restored.canUndo = record.undoStack.length > 0;
      restored.canRedo = record.redoStack.length > 0;
      record.snapshot = restored;
      return deepClone(restored);
    },

    async exportImage(input: ExportImageInput): Promise<ExportImageResultDto> {
      const record = requireRecord(input.projectId);
      const width = record.snapshot.crop?.width ?? record.snapshot.canvas.width;
      const height = record.snapshot.crop?.height ?? record.snapshot.canvas.height;
      return {
        outputPath: input.outputPath,
        format: input.format,
        width,
        height,
        byteSize: Math.round(width * height * 1.4),
      };
    },

    async getTimeline(projectId: string): Promise<TimelineSnapshotDto_Serialize> {
      return deepClone(requireRecord(projectId).timeline);
    },

    async addTimelineTrack(input: AddTrackInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const nextTrack: TimelineTrackDto_Serialize = {
        id: input.id,
        name: input.name,
        kind: input.kind,
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: [],
      };
      if (input.kind === "video") {
        tl.tracks.unshift(nextTrack);
      } else {
        tl.tracks.push(nextTrack);
      }
      tl.audibleTrackIds = computeAudibleTrackIds(tl.tracks, tl.activeMixPreset);
      tl.revision += 1;
      return deepClone(tl);
    },

    async addTimelineClip(input: AddClipInput_Deserialize): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Track not found: ${input.trackId}`);
      }
      const clip: TimelineClipDto_Serialize = {
        ...input.clip,
        transform: {
          ...DEFAULT_CLIP_TRANSFORM,
          ...input.clip.transform,
        },
        transitionIn: input.clip.transitionIn ?? null,
        keyframes: input.clip.keyframes ?? [],
        effects: (input.clip.effects ?? []).map((effect) => ({
          ...effect,
          colorHex: effect.colorHex ?? null,
          secondary: effect.secondary ?? null,
        })),
      };
      track.clips.push(clip);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async updateClipTransform(
      input: UpdateClipTransformInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.transform = { ...input.transform };
      tl.revision += 1;
      return deepClone(tl);
    },

    async updateClipAdjustment(
      input: UpdateClipAdjustmentInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.adjustment = { ...input.adjustment };
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipTransition(
      input: SetTransitionInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.transitionIn = input.transition ?? null;
      tl.revision += 1;
      return deepClone(tl);
    },

    async upsertDuckingRule(input: UpsertDuckingRuleInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const idx = tl.duckingRules.findIndex((rule) => rule.id === input.rule.id);
      if (idx >= 0) {
        tl.duckingRules[idx] = { ...input.rule };
      } else {
        tl.duckingRules.push({ ...input.rule });
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setAudioMixPreset(input: SetAudioMixPresetInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      tl.activeMixPreset = input.preset;
      tl.audibleTrackIds = computeAudibleTrackIds(tl.tracks, input.preset);
      tl.revision += 1;
      return deepClone(tl);
    },

    async upsertSubtitleCue(input: UpsertSubtitleCueInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Subtitle track not found: ${input.trackId}`);
      }
      const idx = track.subtitleCues.findIndex((cue) => cue.id === input.cue.id);
      if (idx >= 0) {
        track.subtitleCues[idx] = { ...input.cue };
      } else {
        track.subtitleCues.push({ ...input.cue });
      }
      track.subtitleCues.sort((a, b) => a.startMs - b.startMs);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async exportVideo(input: ExportVideoInput): Promise<ExportVideoResultDto> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const audible = computeAudibleTrackIds(tl.tracks, input.mixPreset);
      const duckSummary =
        input.mixPreset === "music_only"
          ? "ducking=bypass(music_only)"
          : `ducking=${tl.duckingRules.filter((r) => r.enabled).length} rule(s)`;
      return {
        outputPath: input.outputPath,
        mixPreset: input.mixPreset,
        durationMs: tl.totalDurationMs,
        audibleTrackIds: audible,
        ffmpegFilterSummary: `${input.width}x${input.height}@${input.fps}fps | audio=[${audible.join(",")}] | ${duckSummary} | subtitles=${input.includeSubtitles ? "on" : "off"}`,
      };
    },

    async subscribeProjectUpdated(
      handler: (event: AgentSyncEventDto) => void,
    ): Promise<() => void> {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },

    async pickFilePath(options): Promise<string | null> {
      return options.defaultName ?? null;
    },
  };
}

export function createTauriStudioClient(): StudioClient {
  return {
    mode: "tauri",
    getAppInfo: () => commands.getAppInfo(),
    getAgentBridgeStatus: () => commands.getAgentBridgeStatus(),
    listRecentSyncEvents: () => commands.listRecentSyncEvents(),
    createProject: (input) => commands.createProject(input),
    getProject: (projectId) => commands.getProject(projectId),
    openProject: (input) => commands.openProject(input),
    saveProject: (input) => commands.saveProject(input),
    setWorkspace: (input) => commands.setWorkspace(input),
    addLayer: (input) => commands.addLayer(input),
    importPsd: (input) => commands.importPsd(input),
    updateLayer: (input) => commands.updateLayer(input),
    reorderLayers: (input) => commands.reorderLayers(input),
    applyMasterAdjustment: (input) => commands.applyMasterAdjustment(input),
    applyCrop: (input) => commands.applyCrop(input),
    undoProject: (projectId) => commands.undoProject(projectId),
    redoProject: (projectId) => commands.redoProject(projectId),
    exportImage: (input) => commands.exportImage(input),
    getTimeline: (projectId) => commands.getTimeline(projectId),
    addTimelineTrack: (input) => commands.addTimelineTrack(input),
    addTimelineClip: (input) => commands.addTimelineClip(input),
    updateClipTransform: (input) => commands.updateClipTransform(input),
    updateClipAdjustment: (input) => commands.updateClipAdjustment(input),
    setClipTransition: (input) => commands.setClipTransition(input),
    upsertDuckingRule: (input) => commands.upsertDuckingRule(input),
    setAudioMixPreset: (input) => commands.setAudioMixPreset(input),
    upsertSubtitleCue: (input) => commands.upsertSubtitleCue(input),
    exportVideo: (input) => commands.exportVideo(input),

    async subscribeProjectUpdated(handler) {
      const unlisten = await listen<AgentSyncEventDto>("shitateya://project-updated", (event) => {
        handler(event.payload);
      });
      return () => {
        unlisten();
      };
    },

    async pickFilePath(options) {
      if (options.save) {
        const picked = await saveDialog({
          title: options.title,
          defaultPath: options.defaultName,
          filters: options.filters,
        });
        return typeof picked === "string" ? picked : null;
      }
      const picked = await openDialog({
        title: options.title,
        multiple: false,
        filters: options.filters,
      });
      return typeof picked === "string" ? picked : null;
    },
  };
}

export function createDefaultStudioClient(): StudioClient {
  return isTauriRuntime() ? createTauriStudioClient() : createBrowserStudioClient();
}
