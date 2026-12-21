import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBridgeStatusDto_Serialize,
  AgentSyncEventDto,
  AppInfoDto,
  AudioMixPresetDto,
  BlendModeDto,
  ClipColorAdjustmentDto,
  ClipTransformDto,
  ColorAdjustmentDto,
  CropRectDto,
  DuckingRuleDto,
  ExportImageResultDto,
  ExportVideoResultDto,
  ImageExportFormatDto,
  LayerKindDto,
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
  TrackKindDto,
  TransitionSpecDto,
  WorkspaceModeDto,
} from "../generated/bindings";
import { createDefaultStudioClient } from "./studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  type HistogramBuckets,
  type LayoutDensity,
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
import { isTrackExcludedByMixPreset, stepTimecodeByFrames } from "./timecode";

const DEFAULT_APP_INFO: AppInfoDto = {
  name: "Shitateya",
  version: "0.0.1",
  mediaProtocolScheme: "shitateya-media",
  workspaces: ["photo", "timeline"],
};

const BUILTIN_MEDIA_POOL: MediaPoolItem[] = [
  {
    id: "asset_photo_comp",
    name: "現在の Photo コンポジット",
    kind: "composite",
    sourcePath: "studio://composite/active",
    durationMs: 6000,
    resolution: "Live",
    suggestedTrackKind: "video",
    accentHex: "#8a63c6",
  },
  {
    id: "asset_vid_street",
    name: "street_evening_01.mp4",
    kind: "video",
    sourcePath: "studio://video/street_evening_01.mp4",
    durationMs: 11800,
    resolution: "1080×1920 · 30fps",
    suggestedTrackKind: "video",
    accentHex: "#3b82c4",
  },
  {
    id: "asset_vid_harbor",
    name: "harbor_sunset_02.mp4",
    kind: "video",
    sourcePath: "studio://video/harbor_sunset_02.mp4",
    durationMs: 12200,
    resolution: "1080×1920 · 30fps",
    suggestedTrackKind: "video",
    accentHex: "#3b82c4",
  },
  {
    id: "asset_photo_portrait",
    name: "autumn_portrait.png",
    kind: "photo",
    sourcePath: "studio://photo/autumn_portrait.png",
    durationMs: 6000,
    resolution: "2400×3200",
    suggestedTrackKind: "video",
    accentHex: "#8a63c6",
  },
  {
    id: "asset_photo_coffee",
    name: "coffee_table.jpg",
    kind: "photo",
    sourcePath: "studio://photo/coffee_table.jpg",
    durationMs: 5500,
    resolution: "3840×2160",
    suggestedTrackKind: "video",
    accentHex: "#8a63c6",
  },
  {
    id: "asset_audio_bgm",
    name: "autumn_acoustic_theme.wav",
    kind: "audio",
    sourcePath: "studio://audio/autumn_acoustic_theme.wav",
    durationMs: 24000,
    resolution: "48kHz Stereo",
    suggestedTrackKind: "audio_bgm",
    accentHex: "#3da072",
  },
  {
    id: "asset_audio_ambient",
    name: "street_dialogue_01.wav",
    kind: "audio",
    sourcePath: "studio://audio/street_dialogue_01.wav",
    durationMs: 6200,
    resolution: "48kHz Mono",
    suggestedTrackKind: "audio_ambient",
    accentHex: "#3a9cb5",
  },
  {
    id: "asset_audio_sfx",
    name: "camera_shutter_click.wav",
    kind: "audio",
    sourcePath: "studio://audio/camera_shutter_click.wav",
    durationMs: 1600,
    resolution: "48kHz Stereo",
    suggestedTrackKind: "audio_sfx",
    accentHex: "#cc6f3b",
  },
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

export interface StudioStateController {
  clientMode: "tauri" | "browser";
  appInfo: AppInfoDto;
  project: ProjectSnapshotDto_Serialize | null;
  timeline: TimelineSnapshotDto_Serialize | null;
  workspace: WorkspaceModeDto;
  density: LayoutDensity;
  viewportWidth: number;
  statusMessage: string;
  lastError: string | null;
  syncStatus: AgentBridgeStatusDto_Serialize;
  syncEvents: AgentSyncEventDto[];
  exportModalOpen: boolean;
  setExportModalOpen: (open: boolean) => void;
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
  mediaPool: MediaPoolItem[];
  compactDrawer: "inspector" | "media";
  setCompactDrawer: (drawer: "inspector" | "media") => void;

  // Actions
  createNewProject: (preset: ProjectAspectPreset, customName?: string) => Promise<void>;
  openExistingProject: () => Promise<void>;
  saveCurrentProject: () => Promise<void>;
  switchWorkspace: (next: WorkspaceModeDto) => Promise<void>;
  addImageFromFile: (file: File) => Promise<void>;
  addImageViaDialog: () => Promise<void>;
  addLayerOfKind: (kind: LayerKindDto, name: string) => Promise<void>;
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
  moveLayerOrder: (layerId: string, direction: "up" | "down") => Promise<void>;
  applyMasterAdjustment: (next: ColorAdjustmentDto) => Promise<void>;
  applyCrop: (crop: CropRectDto | null) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  exportPhotoImage: (
    format: ImageExportFormatDto,
    outputName: string,
  ) => Promise<ExportImageResultDto | null>;

  // Timeline actions
  addMediaItemToTimeline: (item: MediaPoolItem) => Promise<void>;
  addTrack: (kind: TrackKindDto) => Promise<void>;
  toggleTrackMute: (trackId: string) => void;
  toggleTrackSolo: (trackId: string) => void;
  updateSelectedClipTransform: (next: ClipTransformDto) => Promise<void>;
  updateSelectedClipAdjustment: (next: ClipColorAdjustmentDto) => Promise<void>;
  setSelectedClipTransition: (transition: TransitionSpecDto | null) => Promise<void>;
  upsertDuckingRule: (rule: DuckingRuleDto) => Promise<void>;
  setAudioMixPreset: (preset: AudioMixPresetDto) => Promise<void>;
  upsertSubtitleCue: (cue: SubtitleCueDto) => Promise<void>;
  exportTimelineVideo: (options: {
    outputName: string;
    presetId: ProjectAspectPresetId;
    fps: number;
    mixPreset: AudioMixPresetDto;
    includeSubtitles: boolean;
  }) => Promise<ExportVideoResultDto | null>;
}

export function useStudioState(providedClient?: StudioClient): StudioStateController {
  const client = useMemo(() => providedClient ?? createDefaultStudioClient(), [providedClient]);

  const [appInfo, setAppInfo] = useState<AppInfoDto>(DEFAULT_APP_INFO);
  const [project, setProject] = useState<ProjectSnapshotDto_Serialize | null>(null);
  const [timeline, setTimeline] = useState<TimelineSnapshotDto_Serialize | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceModeDto>(readInitialWorkspaceFromQuery);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1920,
  );
  const [statusMessage, setStatusMessage] = useState<string>("準備完了 · 非破壊パイプライン待機中");
  const [lastError, setLastError] = useState<string | null>(null);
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

  // Timeline state
  const [timelineTool, setTimelineTool] = useState<TimelineToolId>("select");
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [playheadMs, setPlayheadMs] = useState<number>(4800);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(true);
  const [timelineZoom, setTimelineZoom] = useState<number>(1);
  const [monitorAspectId, setMonitorAspectId] = useState<ProjectAspectPresetId>("vertical_9_16");
  const [previewScale, setPreviewScale] = useState<PreviewScaleOption>("half");
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>("v1");
  const [selectedClipId, setSelectedClipId] = useState<string | null>("clip_v1_walk");
  const [mediaPool, setMediaPool] = useState<MediaPoolItem[]>(BUILTIN_MEDIA_POOL);
  const [compactDrawer, setCompactDrawer] = useState<"inspector" | "media">("inspector");

  const projectIdRef = useRef<string | null>(null);
  projectIdRef.current = project?.id ?? null;

  const density = useMemo(() => computeDensity(viewportWidth), [viewportWidth]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Bootstrap starter project + timeline + bridge status
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        const [info, bridgeStatus, events] = await Promise.all([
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
        ]);
        if (cancelled) return;
        setAppInfo(info);
        setSyncStatus(bridgeStatus);
        setSyncEvents(events);

        const initialWorkspace = readInitialWorkspaceFromQuery();
        const created = await client.createProject({
          name: "Autumn_Memories_2026",
          canvas: {
            width: 1920,
            height: 1080,
            fps: 30,
            backgroundHex: "#141518",
          },
        });
        const activeProj =
          initialWorkspace !== created.activeWorkspace
            ? await client.setWorkspace({ projectId: created.id, workspace: initialWorkspace })
            : created;
        const tl = await client.getTimeline(activeProj.id);
        if (cancelled) return;

        setProject(activeProj);
        setTimeline(tl);
        setWorkspace(activeProj.activeWorkspace);
        if (activeProj.layers.length > 0) {
          setSelectedLayerId(activeProj.layers[activeProj.layers.length - 1].id);
        }
        const firstVideoTrack = tl.tracks.find((t) => t.kind === "video" && t.clips.length > 0);
        if (firstVideoTrack) {
          setSelectedTrackId(firstVideoTrack.id);
          setSelectedClipId(firstVideoTrack.clips[0].id);
        }
        setStatusMessage(
          `${activeProj.name} · ${activeProj.canvas.width}×${activeProj.canvas.height} · 準備完了`,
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
              setProject(refreshedProject);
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

  // Playback animation loop
  useEffect(() => {
    if (!isPlaying || !timeline) return;
    let frameId = 0;
    let lastTs = performance.now();
    const totalMs = timeline.totalDurationMs;

    const tick = (now: number) => {
      const dt = now - lastTs;
      lastTs = now;
      setPlayheadMs((prev) => {
        const next = prev + dt;
        if (next >= totalMs) {
          if (loopPlayback) return 0;
          setIsPlaying(false);
          return totalMs;
        }
        return next;
      });
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [isPlaying, timeline, loopPlayback]);

  const runAction = useCallback(
    async <T>(action: () => Promise<T>, okLabel?: string): Promise<T | null> => {
      try {
        setLastError(null);
        const result = await action();
        if (okLabel) setStatusMessage(okLabel);
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : "操作に失敗しました";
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
      setProject(created);
      setTimeline(tl);
      setMonitorAspectId(preset.id);
      setSelectedLayerId(created.layers[created.layers.length - 1]?.id ?? null);
      setPlayheadMs(0);
      setIsPlaying(false);
    },
    [client, runAction],
  );

  const openExistingProject = useCallback(async () => {
    const picked = await client.pickFilePath({
      title: "Shitateya プロジェクトを開く",
      filters: [{ name: "Shitateya Project", extensions: ["json", "shitateya"] }],
      defaultName: "project.shitateya.json",
    });
    if (!picked) return;
    const opened = await runAction(
      () => client.openProject({ path: picked }),
      `プロジェクト読込: ${picked}`,
    );
    if (!opened) return;
    const tl = await client.getTimeline(opened.id);
    setProject(opened);
    setTimeline(tl);
    setSelectedLayerId(opened.layers[opened.layers.length - 1]?.id ?? null);
  }, [client, runAction]);

  const saveCurrentProject = useCallback(async () => {
    if (!project) return;
    const picked = await client.pickFilePath({
      title: "プロジェクトを保存",
      save: true,
      defaultName: `${project.name}.shitateya.json`,
      filters: [{ name: "Shitateya Project", extensions: ["json"] }],
    });
    if (!picked) return;
    const saved = await runAction(
      () => client.saveProject({ projectId: project.id, path: picked }),
      `保存完了: ${picked}`,
    );
    if (saved) setProject(saved);
  }, [client, project, runAction]);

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
        if (tl) setTimeline(tl);
      }
    },
    [client, project, runAction],
  );

  const registerBrowserImage = useCallback((key: string, dataUrl: string) => {
    const img = new Image();
    img.onload = () => {
      setLoadedImages((prev) => {
        const next = new Map(prev);
        next.set(key, img);
        return next;
      });
    };
    img.src = dataUrl;
  }, []);

  const addImageFromFile = useCallback(
    async (file: File) => {
      if (!project) return;
      const sourcePath = `local://${file.name}`;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          registerBrowserImage(sourcePath, reader.result);
          setMediaPool((prev) => [
            {
              id: `asset_upload_${Date.now()}`,
              name: file.name,
              kind: "photo",
              sourcePath,
              durationMs: 6000,
              resolution: "Local Image",
              suggestedTrackKind: "video",
              accentHex: "#8a63c6",
              previewDataUrl: reader.result as string,
            },
            ...prev,
          ]);
        }
      };
      reader.readAsDataURL(file);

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
      }
    },
    [client, project, registerBrowserImage, runAction],
  );

  const addImageViaDialog = useCallback(async () => {
    if (!project) return;
    const picked = await client.pickFilePath({
      title: "画像を追加",
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
      defaultName: "imported_photo.png",
    });
    if (!picked) return;
    const name = picked.split(/[\\/]/).pop() || "Image Layer";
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
      }
    },
    [client, project, runAction],
  );

  const importPsdViaDialog = useCallback(async () => {
    if (!project) return;
    const picked = await client.pickFilePath({
      title: "PSD ファイルを読み込む",
      filters: [{ name: "Photoshop Document", extensions: ["psd"] }],
      defaultName: "poster_layout.psd",
    });
    if (!picked) return;
    const updated = await runAction(
      () => client.importPsd({ projectId: project.id, psdPath: picked }),
      `PSD 読込完了: ${picked.split(/[\\/]/).pop()}`,
    );
    if (updated) {
      setProject(updated);
      setSelectedLayerId(updated.layers[updated.layers.length - 1]?.id ?? null);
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
      if (updated) setProject(updated);
    },
    [client, project, runAction],
  );

  const moveLayerOrder = useCallback(
    async (layerId: string, direction: "up" | "down") => {
      if (!project) return;
      const ids = project.layers.map((layer) => layer.id);
      const index = ids.indexOf(layerId);
      if (index < 0) return;
      // Layers array: index 0 = bottom, last = top. Moving "up" means higher index.
      const targetIndex = direction === "up" ? index + 1 : index - 1;
      if (targetIndex < 0 || targetIndex >= ids.length) return;
      const nextIds = [...ids];
      const [moved] = nextIds.splice(index, 1);
      nextIds.splice(targetIndex, 0, moved);

      const updated = await runAction(
        () => client.reorderLayers({ projectId: project.id, orderedLayerIds: nextIds }),
        "レイヤー順序を更新しました",
      );
      if (updated) setProject(updated);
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
      if (updated) setProject(updated);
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
      if (updated) setProject(updated);
    },
    [client, project, runAction],
  );

  const undo = useCallback(async () => {
    if (!project?.canUndo) return;
    const updated = await runAction(
      () => client.undoProject(project.id),
      "直前の操作を元に戻しました (Undo)",
    );
    if (updated) setProject(updated);
  }, [client, project, runAction]);

  const redo = useCallback(async () => {
    if (!project?.canRedo) return;
    const updated = await runAction(
      () => client.redoProject(project.id),
      "操作をやり直しました (Redo)",
    );
    if (updated) setProject(updated);
  }, [client, project, runAction]);

  const exportPhotoImage = useCallback(
    async (
      format: ImageExportFormatDto,
      outputName: string,
    ): Promise<ExportImageResultDto | null> => {
      if (!project) return null;
      const outputPath =
        client.mode === "tauri"
          ? ((await client.pickFilePath({
              title: "画像を書き出す",
              save: true,
              defaultName: `${outputName}.${format}`,
              filters: [{ name: format.toUpperCase(), extensions: [format] }],
            })) ?? `${outputName}.${format}`)
          : `${outputName}.${format}`;

      const result = await runAction(
        () =>
          client.exportImage({
            projectId: project.id,
            outputPath,
            format,
          }),
        `静止画書き出し完了: ${outputPath}`,
      );
      if (result) {
        setLastExportSummary(
          `${result.outputPath} (${result.width}×${result.height} · ${result.format.toUpperCase()} · ${Math.round(result.byteSize / 1024)} KB)`,
        );
      }
      return result;
    },
    [client, project, runAction],
  );

  // Timeline actions
  const togglePlayback = useCallback(() => {
    setIsPlaying((prev) => !prev);
  }, []);

  const stepFrames = useCallback(
    (delta: number) => {
      if (!timeline) return;
      setIsPlaying(false);
      setPlayheadMs((prev) =>
        stepTimecodeByFrames(prev, delta, timeline.fps, timeline.totalDurationMs),
      );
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

  const addMediaItemToTimeline = useCallback(
    async (item: MediaPoolItem) => {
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
          if (updated) setTimeline(updated);
        } else {
          setStatusMessage("トランジションを適用するクリップを先に選択してください");
        }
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
            clip: {
              id: clipId,
              name:
                item.kind === "photo" || item.kind === "composite"
                  ? `Photo: ${item.name}`
                  : item.name,
              sourcePath: item.sourcePath,
              startMs: Math.round(playheadMs),
              durationMs: item.durationMs,
              sourceInMs: 0,
              transform: { ...DEFAULT_CLIP_TRANSFORM },
              adjustment: { ...ZERO_CLIP_ADJUSTMENT },
              transitionIn: null,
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
      }
    },
    [client, playheadMs, project, runAction, selectedClipId, selectedTrackId, timeline],
  );

  const addTrack = useCallback(
    async (kind: TrackKindDto) => {
      if (!project || !timeline) return;
      const sameKindCount = timeline.tracks.filter((t) => t.kind === kind).length;
      const prefix =
        kind === "video"
          ? "V"
          : kind === "subtitle"
            ? "T"
            : kind === "audio_bgm"
              ? "A-BGM"
              : kind === "audio_ambient"
                ? "A-AMB"
                : "A-SFX";
      const id = `${kind}_${sameKindCount + 1}_${Date.now().toString(36).slice(-3)}`;
      const name = `${prefix}${sameKindCount + 1}`;
      const updated = await runAction(
        () => client.addTimelineTrack({ projectId: project.id, id, name, kind }),
        `トラック追加: ${name}`,
      );
      if (updated) setTimeline(updated);
    },
    [client, project, runAction, timeline],
  );

  const toggleTrackMute = useCallback((trackId: string) => {
    setTimeline((prev) => {
      if (!prev) return prev;
      const tracks = prev.tracks.map((track) =>
        track.id === trackId ? { ...track, muted: !track.muted } : track,
      );
      const anySolo = tracks.some((t) => t.solo);
      const audibleTrackIds = tracks
        .filter(
          (t) =>
            (t.kind === "audio_bgm" || t.kind === "audio_ambient" || t.kind === "audio_sfx") &&
            !isTrackExcludedByMixPreset(t, prev.activeMixPreset) &&
            !t.muted &&
            (!anySolo || t.solo),
        )
        .map((t) => t.id);
      return { ...prev, tracks, audibleTrackIds };
    });
  }, []);

  const toggleTrackSolo = useCallback((trackId: string) => {
    setTimeline((prev) => {
      if (!prev) return prev;
      const tracks = prev.tracks.map((track) =>
        track.id === trackId ? { ...track, solo: !track.solo } : track,
      );
      const anySolo = tracks.some((t) => t.solo);
      const audibleTrackIds = tracks
        .filter(
          (t) =>
            (t.kind === "audio_bgm" || t.kind === "audio_ambient" || t.kind === "audio_sfx") &&
            !isTrackExcludedByMixPreset(t, prev.activeMixPreset) &&
            !t.muted &&
            (!anySolo || t.solo),
        )
        .map((t) => t.id);
      return { ...prev, tracks, audibleTrackIds };
    });
  }, []);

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
      if (updated) setTimeline(updated);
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
      if (updated) setTimeline(updated);
    },
    [client, project, runAction, selectedClipId, selectedTrackId],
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
      if (updated) setTimeline(updated);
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
      if (updated) setTimeline(updated);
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
      if (updated) setTimeline(updated);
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
        `字幕キュー更新: ${cue.text.slice(0, 18)}`,
      );
      if (updated) setTimeline(updated);
    },
    [client, project, runAction, timeline],
  );

  const exportTimelineVideo = useCallback(
    async (options: {
      outputName: string;
      presetId: ProjectAspectPresetId;
      fps: number;
      mixPreset: AudioMixPresetDto;
      includeSubtitles: boolean;
    }): Promise<ExportVideoResultDto | null> => {
      if (!project) return null;
      const presetSpec =
        PROJECT_ASPECT_PRESETS.find((item) => item.id === options.presetId) ??
        PROJECT_ASPECT_PRESETS[1];
      const outputPath =
        client.mode === "tauri"
          ? ((await client.pickFilePath({
              title: "MP4 動画を書き出す",
              save: true,
              defaultName: `${options.outputName}.mp4`,
              filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
            })) ?? `${options.outputName}.mp4`)
          : `${options.outputName}.mp4`;

      const result = await runAction(
        () =>
          client.exportVideo({
            projectId: project.id,
            outputPath,
            width: presetSpec.width,
            height: presetSpec.height,
            fps: options.fps,
            mixPreset: options.mixPreset,
            includeSubtitles: options.includeSubtitles,
          }),
        `MP4 書き出し完了: ${outputPath} (${options.mixPreset})`,
      );
      if (result) {
        setLastExportSummary(`${result.outputPath} · ${result.ffmpegFilterSummary}`);
      }
      return result;
    },
    [client, project, runAction],
  );

  return {
    clientMode: client.mode,
    appInfo,
    project,
    timeline,
    workspace,
    density,
    viewportWidth,
    statusMessage,
    lastError,
    syncStatus,
    syncEvents,
    exportModalOpen,
    setExportModalOpen,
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
    mediaPool,
    compactDrawer,
    setCompactDrawer,
    createNewProject,
    openExistingProject,
    saveCurrentProject,
    switchWorkspace,
    addImageFromFile,
    addImageViaDialog,
    addLayerOfKind,
    importPsdViaDialog,
    importPsdFromFile,
    updateLayer,
    moveLayerOrder,
    applyMasterAdjustment,
    applyCrop,
    undo,
    redo,
    exportPhotoImage,
    addMediaItemToTimeline,
    addTrack,
    toggleTrackMute,
    toggleTrackSolo,
    updateSelectedClipTransform,
    updateSelectedClipAdjustment,
    setSelectedClipTransition,
    upsertDuckingRule,
    setAudioMixPreset,
    upsertSubtitleCue,
    exportTimelineVideo,
  };
}
