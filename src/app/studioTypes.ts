import type {
  AddClipInput_Deserialize,
  AddLayerInput_Deserialize,
  AddTrackInput,
  AgentBridgeStatusDto_Serialize,
  AgentSyncEventDto,
  AppInfoDto,
  ApplyAdjustmentInput,
  ApplyCropInput_Deserialize,
  AudioMixPresetDto,
  CanvasSpecDto,
  ClipColorAdjustmentDto,
  ClipTransformDto,
  ColorAdjustmentDto,
  CreateProjectInput,
  ExportImageInput,
  ExportImageResultDto,
  ExportVideoInput,
  ExportVideoResultDto,
  ImportPsdInput,
  OpenProjectInput,
  ProjectSnapshotDto_Serialize,
  ReorderLayersInput,
  SaveProjectInput,
  SetAudioMixPresetInput,
  SetTransitionInput_Deserialize,
  SetWorkspaceInput,
  SubtitleStyleDto,
  TimelineSnapshotDto_Serialize,
  TrackKindDto,
  TransitionKindDto,
  UpdateClipAdjustmentInput,
  UpdateClipTransformInput,
  UpdateLayerInput_Deserialize,
  UpsertDuckingRuleInput,
  UpsertSubtitleCueInput,
  WorkspaceModeDto,
} from "../generated/bindings";

export type PhotoToolId = "select" | "move" | "crop" | "zoom" | "hand" | "text" | "eyedropper";

export type TimelineToolId = "select" | "blade";

export type PreviewScaleOption = "full" | "half" | "quarter";

export type LayoutDensity = "desktop" | "laptop" | "compact";

export type ProjectAspectPresetId = "landscape_16_9" | "vertical_9_16" | "square_1_1";

export interface ProjectAspectPreset {
  id: ProjectAspectPresetId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  fps: number;
}

export const PROJECT_ASPECT_PRESETS: readonly ProjectAspectPreset[] = [
  {
    id: "landscape_16_9",
    label: "16:9 横型 (1920×1080)",
    shortLabel: "16:9 横型",
    width: 1920,
    height: 1080,
    fps: 30,
  },
  {
    id: "vertical_9_16",
    label: "9:16 縦型リール (1080×1920)",
    shortLabel: "9:16 縦型",
    width: 1080,
    height: 1920,
    fps: 30,
  },
  {
    id: "square_1_1",
    label: "1:1 正方形 (1080×1080)",
    shortLabel: "1:1 正方形",
    width: 1080,
    height: 1080,
    fps: 30,
  },
];

export type MediaAssetKind = "composite" | "photo" | "video" | "audio" | "transition";

export interface MediaPoolItem {
  id: string;
  name: string;
  kind: MediaAssetKind;
  sourcePath: string;
  durationMs: number;
  resolution?: string;
  suggestedTrackKind: TrackKindDto;
  transitionKind?: TransitionKindDto;
  accentHex: string;
  previewDataUrl?: string;
}

export interface HistogramBuckets {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  maxCount: number;
  shadowClipped: boolean;
  highlightClipped: boolean;
  meanRgb: [number, number, number];
}

export interface StudioClient {
  readonly mode: "tauri" | "browser";
  getAppInfo(): Promise<AppInfoDto>;
  getAgentBridgeStatus(): Promise<AgentBridgeStatusDto_Serialize>;
  listRecentSyncEvents(): Promise<AgentSyncEventDto[]>;
  createProject(input: CreateProjectInput): Promise<ProjectSnapshotDto_Serialize>;
  getProject(projectId: string): Promise<ProjectSnapshotDto_Serialize>;
  openProject(input: OpenProjectInput): Promise<ProjectSnapshotDto_Serialize>;
  saveProject(input: SaveProjectInput): Promise<ProjectSnapshotDto_Serialize>;
  setWorkspace(input: SetWorkspaceInput): Promise<ProjectSnapshotDto_Serialize>;
  addLayer(input: AddLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize>;
  importPsd(input: ImportPsdInput): Promise<ProjectSnapshotDto_Serialize>;
  updateLayer(input: UpdateLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize>;
  reorderLayers(input: ReorderLayersInput): Promise<ProjectSnapshotDto_Serialize>;
  applyMasterAdjustment(input: ApplyAdjustmentInput): Promise<ProjectSnapshotDto_Serialize>;
  applyCrop(input: ApplyCropInput_Deserialize): Promise<ProjectSnapshotDto_Serialize>;
  undoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize>;
  redoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize>;
  exportImage(input: ExportImageInput): Promise<ExportImageResultDto>;
  getTimeline(projectId: string): Promise<TimelineSnapshotDto_Serialize>;
  addTimelineTrack(input: AddTrackInput): Promise<TimelineSnapshotDto_Serialize>;
  addTimelineClip(input: AddClipInput_Deserialize): Promise<TimelineSnapshotDto_Serialize>;
  updateClipTransform(input: UpdateClipTransformInput): Promise<TimelineSnapshotDto_Serialize>;
  updateClipAdjustment(input: UpdateClipAdjustmentInput): Promise<TimelineSnapshotDto_Serialize>;
  setClipTransition(input: SetTransitionInput_Deserialize): Promise<TimelineSnapshotDto_Serialize>;
  upsertDuckingRule(input: UpsertDuckingRuleInput): Promise<TimelineSnapshotDto_Serialize>;
  setAudioMixPreset(input: SetAudioMixPresetInput): Promise<TimelineSnapshotDto_Serialize>;
  upsertSubtitleCue(input: UpsertSubtitleCueInput): Promise<TimelineSnapshotDto_Serialize>;
  exportVideo(input: ExportVideoInput): Promise<ExportVideoResultDto>;
  subscribeProjectUpdated(handler: (event: AgentSyncEventDto) => void): Promise<() => void>;
  pickFilePath(options: {
    title: string;
    filters?: { name: string; extensions: string[] }[];
    defaultName?: string;
    save?: boolean;
  }): Promise<string | null>;
}

export const ZERO_COLOR_ADJUSTMENT: ColorAdjustmentDto = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  sharpness: 0,
  vignette: 0,
};

export const ZERO_CLIP_ADJUSTMENT: ClipColorAdjustmentDto = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
};

export const DEFAULT_CLIP_TRANSFORM: ClipTransformDto = {
  cropX: 0,
  cropY: 0,
  cropWidth: 1,
  cropHeight: 1,
  zoom: 1,
  panX: 0,
  panY: 0,
  rotationDeg: 0,
  opacity: 1,
};

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyleDto = {
  fontFamily: "Sans",
  fontSize: 42,
  colorHex: "#ffffff",
  outlineColorHex: "#000000",
  outlineWidth: 2,
  backgroundHex: "#000000",
  backgroundOpacity: 0.45,
  position: "bottom",
  offsetX: 0,
  offsetY: 0,
  animation: "none",
};

export type ActiveWorkspaceState = {
  project: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
  activeWorkspace: WorkspaceModeDto;
  activeMixPreset: AudioMixPresetDto;
  canvas: CanvasSpecDto;
};
