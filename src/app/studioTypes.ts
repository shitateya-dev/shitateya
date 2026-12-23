import type {
  AddClipEffectInput_Deserialize,
  AddClipInput_Deserialize,
  AddLayerInput_Deserialize,
  AddMediaAssetsInput,
  AddMediaAssetsResultDto_Serialize,
  AddTrackInput,
  AgentBridgeStatusDto_Serialize,
  AgentSyncEventDto,
  AppendMediaClipsInput_Deserialize,
  AppInfoDto,
  ApplyAdjustmentInput,
  ApplyCropInput_Deserialize,
  AudioMixPresetDto,
  CanvasSpecDto,
  ClipColorAdjustmentDto,
  ClipTransformDto,
  ColorAdjustmentDto,
  CreateProjectInput,
  DialogKindDto,
  EasingKindDto,
  EffectKindDto,
  ExportImageInput_Deserialize,
  ExportImageResultDto,
  ExportPsdInput,
  ExportPsdResultDto,
  ExportSubtitlesSrtInput_Deserialize,
  ExportVideoInput_Deserialize,
  ExportVideoResultDto,
  ImageExportFormatDto,
  ImportPsdInput,
  ImportSubtitlesSrtInput,
  KeyframePropertyDto,
  MediaAssetKindDto,
  MoveTimelineClipInput,
  OpenProjectInput,
  ProjectSnapshotDto_Serialize,
  RemoveClipEffectInput,
  RemoveClipKeyframeInput,
  RemoveMediaAssetInput,
  RemoveSubtitleCueInput,
  RemoveTimelineClipInput,
  RenderTimelineFrameInput_Deserialize,
  ReorderLayersInput,
  SaveProjectInput,
  SetAudioMixPresetInput,
  SetTrackStateInput_Deserialize,
  SetTransitionInput_Deserialize,
  SetWorkspaceInput,
  SplitTimelineClipInput_Deserialize,
  SplitTimelineClipResultDto_Serialize,
  SubtitleAnimationDto,
  SubtitlePositionDto,
  SubtitleStyleDto,
  TimelineBlendModeDto,
  TimelineFrameMetaDto,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
  TrackKindDto,
  TransitionKindDto,
  TrimTimelineClipInput_Deserialize,
  UpdateClipAdjustmentInput,
  UpdateClipTransformInput,
  UpdateLayerInput_Deserialize,
  UpsertClipKeyframeInput,
  UpsertDuckingRuleInput,
  UpsertSubtitleCueInput,
  WorkspaceModeDto,
} from "../generated/bindings";

export type PhotoToolId = "select" | "move" | "crop" | "zoom" | "hand" | "text" | "eyedropper";

export type PhotoExportFormatOption = ImageExportFormatDto | "psd";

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

export type MediaAssetKind = "composite" | "photo" | "video" | "audio" | "model3d" | "transition";

export interface MediaPoolItem {
  id: string;
  name: string;
  kind: MediaAssetKind;
  assetKind?: MediaAssetKindDto;
  sourcePath: string;
  durationMs: number;
  resolution?: string;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  suggestedTrackKind: TrackKindDto;
  transitionKind?: TransitionKindDto;
  accentHex: string;
  thumbnailUri?: string;
  previewDataUrl?: string;
  waveformPeaks?: number[];
  isMissing?: boolean;
}

export const BUILTIN_TRANSITION_PRESETS: readonly MediaPoolItem[] = [
  {
    id: "preset_tr_dissolve",
    name: "クロスディゾルブ (0.6s)",
    kind: "transition",
    sourcePath: "transition://cross_dissolve",
    durationMs: 600,
    suggestedTrackKind: "video",
    transitionKind: "cross_dissolve",
    accentHex: "#4b8df8",
  },
  {
    id: "preset_tr_fade",
    name: "フェードイン (0.5s)",
    kind: "transition",
    sourcePath: "transition://fade",
    durationMs: 500,
    suggestedTrackKind: "video",
    transitionKind: "fade",
    accentHex: "#4b8df8",
  },
  {
    id: "preset_tr_black",
    name: "黒フェード (0.7s)",
    kind: "transition",
    sourcePath: "transition://dip_to_black",
    durationMs: 700,
    suggestedTrackKind: "video",
    transitionKind: "dip_to_black",
    accentHex: "#4b8df8",
  },
  {
    id: "preset_tr_slide",
    name: "スライド (0.5s)",
    kind: "transition",
    sourcePath: "transition://slide",
    durationMs: 500,
    suggestedTrackKind: "video",
    transitionKind: "slide",
    accentHex: "#4b8df8",
  },
];

export interface KeyframePropertyMeta {
  id: KeyframePropertyDto;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
}

export const KEYFRAME_PROPERTIES: readonly KeyframePropertyMeta[] = [
  { id: "zoom", label: "拡大率", min: 0.1, max: 5, step: 0.05, defaultValue: 1, unit: "x" },
  { id: "pan_x", label: "横位置", min: -2, max: 2, step: 0.02, defaultValue: 0, unit: "" },
  { id: "pan_y", label: "縦位置", min: -2, max: 2, step: 0.02, defaultValue: 0, unit: "" },
  { id: "rotation", label: "回転", min: -360, max: 360, step: 1, defaultValue: 0, unit: "°" },
  { id: "opacity", label: "不透明度", min: 0, max: 1, step: 0.02, defaultValue: 1, unit: "" },
  { id: "crop_x", label: "切り抜き X", min: 0, max: 0.9, step: 0.02, defaultValue: 0, unit: "" },
  { id: "crop_y", label: "切り抜き Y", min: 0, max: 0.9, step: 0.02, defaultValue: 0, unit: "" },
  {
    id: "crop_width",
    label: "切り抜き幅",
    min: 0.1,
    max: 1,
    step: 0.02,
    defaultValue: 1,
    unit: "",
  },
  {
    id: "crop_height",
    label: "切り抜き高",
    min: 0.1,
    max: 1,
    step: 0.02,
    defaultValue: 1,
    unit: "",
  },
  {
    id: "blur_radius",
    label: "ぼかし強度",
    min: 0,
    max: 50,
    step: 0.5,
    defaultValue: 0,
    unit: "px",
  },
];

export const EASING_OPTIONS: readonly { id: EasingKindDto; label: string }[] = [
  { id: "linear", label: "リニア" },
  { id: "ease_in", label: "イーズイン" },
  { id: "ease_out", label: "イーズアウト" },
  { id: "ease_in_out", label: "イーズインアウト" },
];

export const TIMELINE_BLEND_MODE_OPTIONS: readonly {
  id: TimelineBlendModeDto;
  label: string;
  shortLabel: string;
}[] = [
  { id: "normal", label: "通常", shortLabel: "通常" },
  { id: "multiply", label: "乗算", shortLabel: "乗算" },
  { id: "screen", label: "スクリーン（光重ね）", shortLabel: "スクリーン" },
  { id: "add", label: "加算（発光）", shortLabel: "加算" },
  { id: "overlay", label: "オーバーレイ", shortLabel: "オーバーレイ" },
  { id: "darken", label: "比較(暗)", shortLabel: "比較(暗)" },
  { id: "lighten", label: "比較(明)", shortLabel: "比較(明)" },
];

export function formatTimelineBlendModeLabel(
  mode: TimelineBlendModeDto | null | undefined,
  short = false,
): string {
  const found = TIMELINE_BLEND_MODE_OPTIONS.find((item) => item.id === (mode ?? "normal"));
  if (!found) return "通常";
  return short ? found.shortLabel : found.label;
}

export interface EffectCatalogEntry {
  kind: EffectKindDto;
  label: string;
  intensityLabel: string;
  min: number;
  max: number;
  step: number;
  defaultIntensity: number;
  unit: string;
  hasColor: boolean;
  defaultColorHex?: string;
}

export const EFFECT_CATALOG: readonly EffectCatalogEntry[] = [
  {
    kind: "gaussian_blur",
    label: "ぼかし (Gaussian Blur)",
    intensityLabel: "半径",
    min: 0,
    max: 50,
    step: 0.5,
    defaultIntensity: 6,
    unit: "px",
    hasColor: false,
  },
  {
    kind: "glow",
    label: "光漏れ / グロー",
    intensityLabel: "強さ",
    min: 0,
    max: 1,
    step: 0.05,
    defaultIntensity: 0.45,
    unit: "",
    hasColor: true,
    defaultColorHex: "#ffdfb0",
  },
  {
    kind: "drop_shadow",
    label: "ドロップシャドウ (影)",
    intensityLabel: "濃さ",
    min: 0,
    max: 1,
    step: 0.05,
    defaultIntensity: 0.55,
    unit: "",
    hasColor: true,
    defaultColorHex: "#000000",
  },
  {
    kind: "border",
    label: "枠線 (ボーダー)",
    intensityLabel: "太さ",
    min: 0,
    max: 64,
    step: 1,
    defaultIntensity: 6,
    unit: "px",
    hasColor: true,
    defaultColorHex: "#ffffff",
  },
  {
    kind: "vignette",
    label: "ビネット",
    intensityLabel: "周辺減光",
    min: 0,
    max: 1,
    step: 0.05,
    defaultIntensity: 0.35,
    unit: "",
    hasColor: false,
  },
  {
    kind: "speed",
    label: "再生スピード",
    intensityLabel: "倍率",
    min: 0.25,
    max: 4,
    step: 0.05,
    defaultIntensity: 1.5,
    unit: "x",
    hasColor: false,
  },
  {
    kind: "chroma_key",
    label: "クロマキー抜き",
    intensityLabel: "許容幅",
    min: 0.05,
    max: 1,
    step: 0.02,
    defaultIntensity: 0.25,
    unit: "",
    hasColor: true,
    defaultColorHex: "#00b140",
  },
];

export const SUBTITLE_POSITION_OPTIONS: readonly { id: SubtitlePositionDto; label: string }[] = [
  { id: "top", label: "上部" },
  { id: "center", label: "中央" },
  { id: "bottom", label: "下部" },
];

export const SUBTITLE_ANIMATION_OPTIONS: readonly { id: SubtitleAnimationDto; label: string }[] = [
  { id: "none", label: "なし" },
  { id: "fade", label: "フェード" },
  { id: "slide_up", label: "スライドアップ" },
  { id: "pop", label: "ポップ" },
  { id: "typewriter", label: "タイプライター（1文字ずつ）" },
];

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
  getLaunchProjectPath(): Promise<string | null>;
  getAgentBridgeStatus(): Promise<AgentBridgeStatusDto_Serialize>;
  listRecentSyncEvents(): Promise<AgentSyncEventDto[]>;
  createProject(input: CreateProjectInput): Promise<ProjectSnapshotDto_Serialize>;
  getProject(projectId: string): Promise<ProjectSnapshotDto_Serialize>;
  openProject(input: OpenProjectInput): Promise<ProjectSnapshotDto_Serialize>;
  saveProject(input: SaveProjectInput): Promise<ProjectSnapshotDto_Serialize>;
  setWorkspace(input: SetWorkspaceInput): Promise<ProjectSnapshotDto_Serialize>;
  addMediaAssets(input: AddMediaAssetsInput): Promise<AddMediaAssetsResultDto_Serialize>;
  removeMediaAsset(input: RemoveMediaAssetInput): Promise<ProjectSnapshotDto_Serialize>;
  addLayer(input: AddLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize>;
  importPsd(input: ImportPsdInput): Promise<ProjectSnapshotDto_Serialize>;
  updateLayer(input: UpdateLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize>;
  reorderLayers(input: ReorderLayersInput): Promise<ProjectSnapshotDto_Serialize>;
  applyMasterAdjustment(input: ApplyAdjustmentInput): Promise<ProjectSnapshotDto_Serialize>;
  applyCrop(input: ApplyCropInput_Deserialize): Promise<ProjectSnapshotDto_Serialize>;
  undoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize>;
  redoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize>;
  exportImage(input: ExportImageInput_Deserialize): Promise<ExportImageResultDto>;
  exportPsd(input: ExportPsdInput): Promise<ExportPsdResultDto>;
  getTimeline(projectId: string): Promise<TimelineSnapshotDto_Serialize>;
  addTimelineTrack(input: AddTrackInput): Promise<TimelineSnapshotDto_Serialize>;
  setTrackState(input: SetTrackStateInput_Deserialize): Promise<TimelineSnapshotDto_Serialize>;
  addTimelineClip(input: AddClipInput_Deserialize): Promise<TimelineSnapshotDto_Serialize>;
  appendMediaClips(
    input: AppendMediaClipsInput_Deserialize,
  ): Promise<TimelineSnapshotDto_Serialize>;
  moveTimelineClip(input: MoveTimelineClipInput): Promise<TimelineSnapshotDto_Serialize>;
  trimTimelineClip(
    input: TrimTimelineClipInput_Deserialize,
  ): Promise<TimelineSnapshotDto_Serialize>;
  splitTimelineClip(
    input: SplitTimelineClipInput_Deserialize,
  ): Promise<SplitTimelineClipResultDto_Serialize>;
  removeTimelineClip(input: RemoveTimelineClipInput): Promise<TimelineSnapshotDto_Serialize>;
  updateClipTransform(input: UpdateClipTransformInput): Promise<TimelineSnapshotDto_Serialize>;
  updateClipAdjustment(input: UpdateClipAdjustmentInput): Promise<TimelineSnapshotDto_Serialize>;
  setClipTransition(input: SetTransitionInput_Deserialize): Promise<TimelineSnapshotDto_Serialize>;
  upsertClipKeyframe(input: UpsertClipKeyframeInput): Promise<TimelineSnapshotDto_Serialize>;
  removeClipKeyframe(input: RemoveClipKeyframeInput): Promise<TimelineSnapshotDto_Serialize>;
  addClipEffect(input: AddClipEffectInput_Deserialize): Promise<TimelineSnapshotDto_Serialize>;
  removeClipEffect(input: RemoveClipEffectInput): Promise<TimelineSnapshotDto_Serialize>;
  upsertDuckingRule(input: UpsertDuckingRuleInput): Promise<TimelineSnapshotDto_Serialize>;
  setAudioMixPreset(input: SetAudioMixPresetInput): Promise<TimelineSnapshotDto_Serialize>;
  upsertSubtitleCue(input: UpsertSubtitleCueInput): Promise<TimelineSnapshotDto_Serialize>;
  removeSubtitleCue(input: RemoveSubtitleCueInput): Promise<TimelineSnapshotDto_Serialize>;
  importSubtitlesSrt(input: ImportSubtitlesSrtInput): Promise<TimelineSnapshotDto_Serialize>;
  exportSubtitlesSrt(input: ExportSubtitlesSrtInput_Deserialize): Promise<string>;
  renderTimelineFrame(input: RenderTimelineFrameInput_Deserialize): Promise<TimelineFrameMetaDto>;
  exportVideo(input: ExportVideoInput_Deserialize): Promise<ExportVideoResultDto>;
  subscribeProjectUpdated(handler: (event: AgentSyncEventDto) => void): Promise<() => void>;
  pickFilePath(options: {
    title: string;
    filters?: { name: string; extensions: string[] }[];
    defaultName?: string;
    save?: boolean;
    dialogKind?: DialogKindDto;
  }): Promise<string | null>;
  pickMultipleFilePaths(options: {
    title: string;
    filters?: { name: string; extensions: string[] }[];
    dialogKind?: DialogKindDto;
  }): Promise<string[]>;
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
  fontWeight: 700,
  colorHex: "#ffffff",
  outlineColorHex: "#000000",
  outlineWidth: 2,
  backgroundHex: "#000000",
  backgroundOpacity: 0.45,
  position: "bottom",
  offsetX: 0,
  offsetY: 0,
  letterSpacing: 0,
  animation: "none",
};

export type ActiveWorkspaceState = {
  project: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
  activeWorkspace: WorkspaceModeDto;
  activeMixPreset: AudioMixPresetDto;
  canvas: CanvasSpecDto;
};

export function ensureShtExtension(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "Untitled.sht";
  if (trimmed.toLowerCase().endsWith(".sht")) return trimmed;
  return `${trimmed.replace(/\.shitateya(\.json)?$/i, "").replace(/\.json$/i, "")}.sht`;
}

export function ensurePsdExtension(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "shitateya_export.psd";
  if (trimmed.toLowerCase().endsWith(".psd")) return trimmed;
  return `${trimmed.replace(/\.(png|jpe?g|webp)$/i, "")}.psd`;
}

export function inferAspectPresetFromCanvas(width: number, height: number): ProjectAspectPresetId {
  if (height > width) return "vertical_9_16";
  if (Math.abs(width - height) <= 16) return "square_1_1";
  return "landscape_16_9";
}

const SVG_VECTOR_PATH_RE = /\.svg(?:$|[?#])/i;
const SVGZ_PATH_RE = /\.svgz(?:$|[?#])/i;

/** Returns `true` when `path` references an uncompressed `.svg` vector file (case-insensitive, excludes `.svgz`). */
export function isSvgVectorPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return SVG_VECTOR_PATH_RE.test(path.trim());
}

/** Returns `true` when `path` references a gzip-compressed `.svgz` file (case-insensitive). */
export function isSvgzPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return SVGZ_PATH_RE.test(path.trim());
}

export function formatTrackDisplayName(track: TimelineTrackDto_Serialize, compact = false): string {
  if (track.kind === "subtitle") {
    const match = /(\d+)$/.exec(track.id);
    const num = match ? match[1] : "1";
    return compact ? `S${num}` : `S${num} 字幕`;
  }
  if (track.id === "v1") return compact ? "V1" : "V1 メイン映像";
  if (track.id === "v2") return compact ? "V2" : "V2 オーバーレイ";
  if (track.id === "a_bgm" || track.id === "a1") return compact ? "A1" : "A1 BGM";
  if (track.id === "a_ambient" || track.id === "a2") return compact ? "A2" : "A2 現場音・声";
  if (track.id === "a_sfx" || track.id === "a3") return compact ? "A3" : "A3 効果音";
  if (compact) return track.id.toUpperCase().slice(0, 6);
  return track.name.replace(/歌詞/g, "字幕");
}
