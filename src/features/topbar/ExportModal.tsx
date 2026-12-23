import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  ListVideo,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { blurFocusedTextEntryInModal } from "../../app/modalFocusGuards";
import { useStudioBackdropCloseGuard } from "../../app/studioCanvasPointerGuards";
import {
  type PhotoExportFormatOption,
  PROJECT_ASPECT_PRESETS,
  type ProjectAspectPresetId,
} from "../../app/studioTypes";
import { audioMixPresetLabel, formatTimecode } from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  AudioMixPresetDto,
  ImageExportFormatDto,
  VideoVariantTargetSpecDto,
} from "../../generated/bindings";
import {
  classifyPhotoError,
  formatPhotoDiagnosticSummary,
  type PhotoErrorDiagnostic,
  photoErrorCategoryLabel,
} from "../photo/photoErrorDiagnostics";
import { getPhotoProState, photoProActions, usePhotoProState } from "../photo/photoProStore";
import { SnsBatchExportModal } from "../photo/SnsBatchExportModal";
import { CustomDeliverPresetsSection } from "./CustomDeliverPresetsSection";
import { DeliveryQcPanel } from "./DeliveryQcPanel";
import {
  DELIVER_SOCIAL_PRESETS,
  type DeliverComplianceCheck,
  type DeliverComplianceStatus,
  type DeliverSocialPresetId,
  estimateExportFileSize,
  evaluateDeliverCompliance,
  getDeliverSocialPreset,
  mapDeliverPresetToSummaryPlatformId,
  mapLegacySnsToDeliverPreset,
  resolveDeliverPresetForCanvas,
} from "./deliverPresetsEngine";
import type { DeliveryQcReport } from "./deliveryQcEngine";
import { ExportCompareView } from "./ExportCompareView";
import {
  type AdoptedCandidatePatch,
  DEFAULT_AVIF_QUALITY,
  DEFAULT_AVIF_SPEED,
} from "./exportCompareEngine";
import {
  type AudioSampleRateHz,
  type ComplianceStatus,
  EXPORT_QUALITY_PRESETS,
  type ExportQualityPresetId,
  type ExportRangeMode,
  estimateExportSize,
  getExportQualityPreset,
  getSnsDeliveryPreset,
  LOUDNESS_TARGET_OPTIONS,
  type LoudnessTargetId,
  type SnsDeliveryPresetId,
  type VideoExportFormat,
} from "./exportEstimator";
import { useExportParityAudit } from "./exportParityAudit";
import {
  cloneExportSettings,
  countExportSettingsDiff,
  createExportHistory,
  deleteExportRecipe,
  EXPORT_HISTORY_LIMIT,
  type ExportAbSlot,
  type ExportDuplicatePolicy,
  type ExportHistoryState,
  type ExportSavedRecipe,
  type ExportSettingsSnapshot,
  type ExportSlotSnapshot,
  exportDeliverySpecCsv,
  exportDeliverySpecJson,
  exportDeliverySpecMarkdown,
  filterAndSortExportRecipes,
  formatBytesCompact,
  importExportRecipePack,
  loadExportRecipesFromStorage,
  pushExportHistory,
  redoExportHistory,
  saveExportRecipe,
  saveExportRecipesToStorage,
  toggleExportRecipeFavorite,
  undoExportHistory,
} from "./exportPresetsStore";
import { MultiProjectBundlePanel } from "./MultiProjectBundlePanel";
import { RenderQueuePanel } from "./RenderQueuePanel";
import {
  computeQueueTotals,
  createCustomRenderJob,
  formatEstimatedRenderDuration,
  inferAspectPresetFromDimensions,
  isPhotoRenderFormat,
  loudnessTargetToLufs,
  type RenderJobExecutor,
  type RenderQueueJob,
  renderQueueActions,
  runRenderQueueSequential,
  stripRenderFileExtension,
  useRenderQueueJobs,
} from "./renderQueueEngine";
import { VideoMultiAspectSection } from "./VideoMultiAspectSection";

export type ExportModalTab = "photo" | "video" | "qc" | "queue";

export interface ExportProgressState {
  status: "idle" | "running" | "completed" | "cancelled" | "error";
  percent: number;
  stageLabel?: string;
  etaSeconds?: number | null;
  errorMessage?: string | null;
}

export interface ExportModalProps {
  studio: StudioStateController;
  initialPhotoFormat?: PhotoExportFormatOption;
  initialTarget?: ExportModalTab;
  initialSnsPresetId?: SnsDeliveryPresetId | null;
  initialDeliverPresetId?: DeliverSocialPresetId | null;
  initialQualityPreset?: ExportQualityPresetId;
  initialVideoFormat?: VideoExportFormat;
  initialRangeMode?: ExportRangeMode;
  ioRangeMs?: { inPointMs: number | null; outPointMs: number | null } | null;
  initialLoudnessTarget?: LoudnessTargetId;
  exportProgress?: ExportProgressState | null;
  exportDiagnostic?: PhotoErrorDiagnostic | null;
  onCancelExport?: () => void;
  onOpenProjectSettings?: () => void;
  renderQueueExecutor?: RenderJobExecutor;
}

interface ResolutionOption {
  id: string;
  label: string;
  width: number;
  height: number;
  aspectPresetId: ProjectAspectPresetId;
}

const VIDEO_RESOLUTION_OPTIONS: readonly ResolutionOption[] = [
  {
    id: "uhd_4k",
    label: "16:9 4K UHD (3840×2160)",
    width: 3840,
    height: 2160,
    aspectPresetId: "landscape_16_9",
  },
  ...PROJECT_ASPECT_PRESETS.map((preset) => ({
    id: preset.id,
    label: preset.label,
    width: preset.width,
    height: preset.height,
    aspectPresetId: preset.id,
  })),
  {
    id: "instagram_4_5",
    label: "4:5 Instagram フィード (1080×1350)",
    width: 1080,
    height: 1350,
    aspectPresetId: "vertical_9_16",
  },
  {
    id: "hd_720p",
    label: "16:9 HD 720p 軽量 (1280×720)",
    width: 1280,
    height: 720,
    aspectPresetId: "landscape_16_9",
  },
  {
    id: "vertical_720p",
    label: "9:16 縦型 720p 軽量 (720×1280)",
    width: 720,
    height: 1280,
    aspectPresetId: "vertical_9_16",
  },
];

const PHOTO_SCALE_OPTIONS = [100, 75, 50, 200] as const;

export interface PhotoExportActionOptions {
  quality?: number;
  speed?: number;
  scale?: number;
  outputWidth?: number;
  outputHeight?: number;
}

export async function executePhotoExportAction(
  studio: Pick<StudioStateController, "exportPhotoImage" | "exportPhotoPsd">,
  format: PhotoExportFormatOption,
  safeName: string,
  options?: PhotoExportActionOptions,
): Promise<boolean> {
  if (format === "psd") {
    const exported = await studio.exportPhotoPsd?.(safeName);
    return Boolean(exported);
  }
  const normalizedOptions = options
    ? {
        ...(options.quality != null ? { quality: options.quality } : {}),
        ...(format === "avif" && options.speed != null ? { speed: options.speed } : {}),
        ...(options.scale != null ? { scale: options.scale } : {}),
        ...(options.outputWidth != null ? { outputWidth: options.outputWidth } : {}),
        ...(options.outputHeight != null ? { outputHeight: options.outputHeight } : {}),
      }
    : undefined;
  const exported = normalizedOptions
    ? await studio.exportPhotoImage(format, safeName, normalizedOptions)
    : await studio.exportPhotoImage(format, safeName);
  return Boolean(exported);
}

/**
 * Executes a single Render Queue job against the live StudioStateController export handlers.
 */
export async function executeRenderQueueJobWithStudio(
  studio: Pick<
    StudioStateController,
    "exportPhotoImage" | "exportPhotoPsd" | "exportTimelineVideo" | "lastError" | "timeline"
  >,
  job: RenderQueueJob,
  context?: {
    readonly signal?: AbortSignal;
    readonly reportProgress?: (progressPct: number) => void;
  },
): Promise<void> {
  if (context?.signal?.aborted) {
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  const baseName = stripRenderFileExtension(job.outputPath);
  context?.reportProgress?.(35);

  if (isPhotoRenderFormat(job.format)) {
    const photoOptions: PhotoExportActionOptions | undefined =
      job.format === "psd"
        ? undefined
        : {
            quality:
              job.imageQuality ?? getExportQualityPreset(job.qualityPreset).defaultImageQuality,
            ...(job.format === "avif" ? { speed: job.avifSpeed ?? DEFAULT_AVIF_SPEED } : {}),
            ...(job.width > 0 ? { outputWidth: job.width } : {}),
            ...(job.height > 0 ? { outputHeight: job.height } : {}),
          };
    const succeeded = await executePhotoExportAction(studio, job.format, baseName, photoOptions);
    if (!succeeded) {
      const diagnostic = getPhotoProState().exportDiagnostic;
      throw new Error(
        diagnostic?.reason ?? studio.lastError ?? `${job.label} の静止画書き出しに失敗しました`,
      );
    }
    context?.reportProgress?.(90);
    return;
  }

  const mixPreset: AudioMixPresetDto =
    job.format === "audio_aac" ? (job.mixPreset ?? "voice_only") : (job.mixPreset ?? "full_mix");
  const presetId =
    job.aspectPresetId ?? inferAspectPresetFromDimensions(job.width || 1920, job.height || 1080);
  const fps = job.fps > 0 ? job.fps : (studio.timeline?.fps ?? 30);

  const result = await studio.exportTimelineVideo({
    outputName: baseName,
    presetId,
    ...(job.width > 0 ? { width: job.width } : {}),
    ...(job.height > 0 ? { height: job.height } : {}),
    fps,
    mixPreset,
    includeSubtitles: job.format === "audio_aac" ? false : (job.includeSubtitles ?? true),
    qualityPreset: job.qualityPreset,
    ...(job.customBitrateKbps != null ? { videoBitrateKbps: job.customBitrateKbps } : {}),
    ...(job.loudnessLufs != null ? { loudnessTargetLufs: job.loudnessLufs } : {}),
  });
  if (!result) {
    throw new Error(studio.lastError ?? `${job.label} の動画書き出しに失敗しました`);
  }
  context?.reportProgress?.(90);
}

function formatMbps(kbps: number): string {
  if (kbps >= 1000) {
    return `${(kbps / 1000).toFixed(1)} Mbps`;
  }
  return `${Math.round(kbps)} kbps`;
}

function complianceBadgeStyle(status: ComplianceStatus): string {
  switch (status) {
    case "pass":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "warn":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "fail":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
}

function ComplianceIcon({ status }: { status: ComplianceStatus }) {
  switch (status) {
    case "pass":
      return <CheckCircle2 className="h-3 w-3 shrink-0" />;
    case "warn":
      return <AlertTriangle className="h-3 w-3 shrink-0" />;
    case "fail":
      return <XCircle className="h-3 w-3 shrink-0" />;
  }
}

function deliverComplianceBadgeStyle(status: DeliverComplianceStatus): string {
  return status === "ok"
    ? "border-[var(--status-ok)]/40 bg-[var(--status-ok)]/10 text-[var(--status-ok)]"
    : "border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15 text-[var(--status-warn)]";
}

function DeliverComplianceIcon({ status }: { status: DeliverComplianceStatus }) {
  return status === "ok" ? (
    <CheckCircle2 className="h-3 w-3 shrink-0" />
  ) : (
    <AlertTriangle className="h-3 w-3 shrink-0" />
  );
}

export function ExportModal({
  studio,
  initialPhotoFormat = "png",
  initialTarget,
  initialSnsPresetId = null,
  initialDeliverPresetId = null,
  initialQualityPreset = "sns_standard",
  initialVideoFormat = "mp4_h264",
  initialRangeMode,
  ioRangeMs = null,
  initialLoudnessTarget = "lufs_14",
  exportProgress = null,
  exportDiagnostic,
  onCancelExport,
  onOpenProjectSettings,
  renderQueueExecutor,
}: ExportModalProps) {
  const proState = usePhotoProState();
  const queueJobs = useRenderQueueJobs();
  const projectVideoWidth = studio.timeline?.width ?? studio.project?.canvas.width ?? 1920;
  const projectVideoHeight = studio.timeline?.height ?? studio.project?.canvas.height ?? 1080;
  const projectVideoFps = studio.timeline?.fps ?? studio.project?.canvas.fps ?? 30;
  const resolvedInitialDeliverId =
    initialDeliverPresetId ?? mapLegacySnsToDeliverPreset(initialSnsPresetId);
  const initialDeliverSpec = resolvedInitialDeliverId
    ? resolveDeliverPresetForCanvas(resolvedInitialDeliverId, {
        width: projectVideoWidth,
        height: projectVideoHeight,
        fps: projectVideoFps,
      })
    : null;
  const initialSnsSpec = initialSnsPresetId ? getSnsDeliveryPreset(initialSnsPresetId) : null;
  const hasInitialIo =
    ioRangeMs != null &&
    ioRangeMs.inPointMs != null &&
    ioRangeMs.outPointMs != null &&
    ioRangeMs.outPointMs > ioRangeMs.inPointMs;

  const [target, setTarget] = useState<ExportModalTab>(
    initialTarget ?? (studio.workspace === "timeline" ? "video" : "photo"),
  );
  const [photoFormat, setPhotoFormat] = useState<PhotoExportFormatOption>(initialPhotoFormat);
  const [photoScalePercent, setPhotoScalePercent] = useState<number>(100);
  const [photoQuality, setPhotoQuality] = useState<number>(() =>
    initialPhotoFormat === "avif"
      ? DEFAULT_AVIF_QUALITY
      : getExportQualityPreset(initialQualityPreset).defaultImageQuality,
  );
  const [photoAvifSpeed, setPhotoAvifSpeed] = useState<number>(DEFAULT_AVIF_SPEED);
  const hasEditedPhotoQualityRef = useRef(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [bundleBusy, setBundleBusy] = useState(false);
  const [qcBusy, setQcBusy] = useState(false);
  const [qcReport, setQcReport] = useState<DeliveryQcReport | null>(null);
  const [qcRunSignal, setQcRunSignal] = useState(0);

  const [activeDeliverPresetId, setActiveDeliverPresetId] = useState<DeliverSocialPresetId | null>(
    resolvedInitialDeliverId,
  );
  const [activeSnsPresetId, setActiveSnsPresetId] = useState<SnsDeliveryPresetId | null>(
    initialSnsPresetId ?? initialDeliverSpec?.preset.legacySnsPresetId ?? null,
  );
  const [videoFormat, setVideoFormat] = useState<VideoExportFormat>(
    initialDeliverSpec?.format ?? initialSnsSpec?.format ?? initialVideoFormat,
  );

  const resolutionOptions = useMemo<readonly ResolutionOption[]>(() => {
    const matchesPreset = VIDEO_RESOLUTION_OPTIONS.some(
      (item) => item.width === projectVideoWidth && item.height === projectVideoHeight,
    );
    if (matchesPreset) {
      return VIDEO_RESOLUTION_OPTIONS;
    }
    return [
      {
        id: "project_current",
        label: `作品サイズ (${projectVideoWidth}×${projectVideoHeight})`,
        width: projectVideoWidth,
        height: projectVideoHeight,
        aspectPresetId: inferAspectPresetFromDimensions(projectVideoWidth, projectVideoHeight),
      },
      ...VIDEO_RESOLUTION_OPTIONS,
    ];
  }, [projectVideoHeight, projectVideoWidth]);

  const resolveProjectResolutionId = () => {
    const exactMatch = VIDEO_RESOLUTION_OPTIONS.find(
      (item) => item.width === projectVideoWidth && item.height === projectVideoHeight,
    );
    return exactMatch ? exactMatch.id : "project_current";
  };

  const [videoResolutionId, setVideoResolutionId] = useState<string>(() => {
    if (initialDeliverSpec) {
      return initialDeliverSpec.resolutionOptionId;
    }
    if (initialSnsSpec) {
      return initialSnsSpec.width === 3840 ? "uhd_4k" : initialSnsSpec.aspectPresetId;
    }
    return resolveProjectResolutionId();
  });
  const [videoFps, setVideoFps] = useState<number>(
    initialDeliverSpec?.fps ?? initialSnsSpec?.fps ?? projectVideoFps,
  );
  const [qualityPreset, setQualityPreset] = useState<ExportQualityPresetId>(
    initialDeliverSpec?.qualityPreset ?? initialSnsSpec?.qualityPreset ?? initialQualityPreset,
  );
  const [customBitrateKbps, setCustomBitrateKbps] = useState<number | null>(
    initialDeliverSpec?.targetVideoBitrateKbps ?? null,
  );
  const [rangeMode, setRangeMode] = useState<ExportRangeMode>(
    initialRangeMode ?? (hasInitialIo ? "io_range" : "full"),
  );
  const [inPointSec, setInPointSec] = useState<number>(() =>
    ioRangeMs?.inPointMs != null ? Math.max(0, ioRangeMs.inPointMs / 1000) : 0,
  );
  const [outPointSec, setOutPointSec] = useState<number>(() => {
    if (ioRangeMs?.outPointMs != null) return Math.max(0, ioRangeMs.outPointMs / 1000);
    return Math.max(0, (studio.timeline?.totalDurationMs ?? 0) / 1000);
  });
  const [loudnessTarget, setLoudnessTarget] = useState<LoudnessTargetId>(
    initialDeliverSpec?.loudnessTarget ?? initialSnsSpec?.loudnessTarget ?? initialLoudnessTarget,
  );
  const [audioSampleRateHz, setAudioSampleRateHz] = useState<AudioSampleRateHz>(
    initialDeliverSpec?.audioSampleRateHz ?? initialSnsSpec?.audioSampleRateHz ?? 48000,
  );
  const [mixPreset, setMixPreset] = useState<AudioMixPresetDto>(
    studio.timeline?.activeMixPreset ?? "full_mix",
  );
  const [includeSubtitles, setIncludeSubtitles] = useState<boolean>(true);
  const [fileName, setFileName] = useState<string>(studio.project?.name ?? "shitateya_export");
  const [busy, setBusy] = useState(false);
  const [localProgress, setLocalProgress] = useState<ExportProgressState | null>(null);
  const [localExportDiagnostic, setLocalExportDiagnostic] = useState<PhotoErrorDiagnostic | null>(
    null,
  );
  const [queueRunning, setQueueRunning] = useState(false);
  const [stagedNotice, setStagedNotice] = useState<string | null>(null);
  const [snsBatchOpen, setSnsBatchOpen] = useState(false);
  const cancelRequestedRef = useRef(false);
  const queueAbortRef = useRef<AbortController | null>(null);

  const buildCurrentSettings = (): ExportSettingsSnapshot => ({
    target: target === "photo" ? "photo" : "video",
    photoFormat,
    photoScalePercent,
    photoQuality,
    photoAvifSpeed,
    videoFormat,
    videoResolutionId,
    videoFps,
    qualityPreset,
    customBitrateKbps,
    rangeMode,
    loudnessTarget,
    audioSampleRateHz,
    mixPreset,
    includeSubtitles,
  });

  const [savedRecipes, setSavedRecipes] = useState<readonly ExportSavedRecipe[]>(
    () => loadExportRecipesFromStorage().recipes,
  );
  const [recipeDrawerOpen, setRecipeDrawerOpen] = useState(false);
  const [recipeName, setRecipeName] = useState("");
  const [recipeMemo, setRecipeMemo] = useState("");
  const [recipeSearch, setRecipeSearch] = useState("");
  const [recipeFavOnly, setRecipeFavOnly] = useState(false);
  const [shareText, setShareText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<ExportDuplicatePolicy>("skip");
  const [toolFeedback, setToolFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(
    () =>
      loadExportRecipesFromStorage().recovered
        ? {
            tone: "warn",
            text: "保存データが壊れていたため、自作納品レシピを初期状態へ復旧しました。",
          }
        : null,
  );
  const [abSlot, setAbSlot] = useState<ExportAbSlot>("a");
  const [slotA, setSlotA] = useState<ExportSlotSnapshot | null>(null);
  const [slotB, setSlotB] = useState<ExportSlotSnapshot | null>(null);
  const [historyState, setHistoryState] = useState<ExportHistoryState>(() =>
    createExportHistory({
      target: target === "photo" ? "photo" : "video",
      photoFormat,
      photoScalePercent,
      photoQuality,
      photoAvifSpeed,
      videoFormat,
      videoResolutionId,
      videoFps,
      qualityPreset,
      customBitrateKbps,
      rangeMode,
      loudnessTarget,
      audioSampleRateHz,
      mixPreset,
      includeSubtitles,
    }),
  );
  const applyingHistoryRef = useRef(false);
  const prevOpenRef = useRef(studio.exportModalOpen);

  useEffect(() => {
    if (!studio.exportModalOpen) return;
    setTarget(initialTarget ?? (studio.workspace === "timeline" ? "video" : "photo"));
    if (!initialSnsPresetId && !initialDeliverPresetId) {
      const exactMatch = VIDEO_RESOLUTION_OPTIONS.find(
        (item) => item.width === projectVideoWidth && item.height === projectVideoHeight,
      );
      setVideoResolutionId(exactMatch ? exactMatch.id : "project_current");
      setVideoFps(studio.timeline?.fps ?? studio.project?.canvas.fps ?? 30);
    }
    setMixPreset(studio.timeline?.activeMixPreset ?? "full_mix");
    setFileName(studio.project?.name ?? "shitateya_export");
    setLocalProgress(null);
    setLocalExportDiagnostic(null);
    setStagedNotice(null);
    setSnsBatchOpen(false);
    setCompareBusy(false);
    setBundleBusy(false);
    setQcBusy(false);
    cancelRequestedRef.current = false;
    if (ioRangeMs?.inPointMs != null) {
      setInPointSec(Math.max(0, ioRangeMs.inPointMs / 1000));
    }
    if (ioRangeMs?.outPointMs != null) {
      setOutPointSec(Math.max(0, ioRangeMs.outPointMs / 1000));
    } else if (studio.timeline?.totalDurationMs != null) {
      setOutPointSec(Math.max(0, studio.timeline.totalDurationMs / 1000));
    }
  }, [
    initialDeliverPresetId,
    initialSnsPresetId,
    initialTarget,
    ioRangeMs?.inPointMs,
    ioRangeMs?.outPointMs,
    studio.exportModalOpen,
    studio.project?.canvas.fps,
    studio.project?.name,
    studio.timeline?.activeMixPreset,
    studio.timeline?.fps,
    studio.timeline?.totalDurationMs,
    studio.workspace,
    projectVideoHeight,
    projectVideoWidth,
  ]);

  useEffect(() => {
    if (!studio.exportModalOpen || !studio.subscribeExportProgress) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void studio
      .subscribeExportProgress((event) => {
        if (!active || cancelRequestedRef.current) return;
        if (studio.project && event.projectId !== studio.project.id) return;
        setLocalProgress({
          status: event.percent >= 100 ? "completed" : "running",
          percent: Math.max(0, Math.min(100, event.percent)),
          stageLabel: event.stage,
          etaSeconds: event.etaSeconds ?? null,
        });
      })
      .then((fn) => {
        if (!active) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [studio.exportModalOpen, studio.project, studio.subscribeExportProgress]);

  const selectedResolution = useMemo(
    () =>
      resolutionOptions.find((item) => item.id === videoResolutionId) ??
      resolutionOptions[0] ??
      VIDEO_RESOLUTION_OPTIONS[1],
    [resolutionOptions, videoResolutionId],
  );

  const basePhotoWidth = studio.project?.crop?.width ?? studio.project?.canvas.width ?? 1920;
  const basePhotoHeight = studio.project?.crop?.height ?? studio.project?.canvas.height ?? 1080;
  const outputPhotoWidth = Math.max(1, Math.round((basePhotoWidth * photoScalePercent) / 100));
  const outputPhotoHeight = Math.max(1, Math.round((basePhotoHeight * photoScalePercent) / 100));

  const timelineTotalMs = studio.timeline?.totalDurationMs ?? 0;

  const activeDeliverPreset = useMemo(
    () => (activeDeliverPresetId ? getDeliverSocialPreset(activeDeliverPresetId) : null),
    [activeDeliverPresetId],
  );

  const complianceTargetPreset = useMemo(
    () =>
      activeDeliverPreset ??
      getDeliverSocialPreset(
        projectVideoHeight > projectVideoWidth ? "shorts_tiktok_reels" : "youtube_1080p",
      ),
    [activeDeliverPreset, projectVideoHeight, projectVideoWidth],
  );

  const deliverEstimate = useMemo(
    () =>
      estimateExportFileSize({
        width: selectedResolution.width,
        height: selectedResolution.height,
        fps: videoFps,
        format: videoFormat,
        qualityPreset,
        targetVideoBitrateKbps: customBitrateKbps,
        audioBitrateKbps:
          activeDeliverPreset?.audioBitrateKbps ?? (qualityPreset === "master" ? 320 : 192),
        includeAudio: true,
        totalDurationMs: timelineTotalMs,
        rangeMode,
        inPointMs: Math.round(inPointSec * 1000),
        outPointMs: Math.round(outPointSec * 1000),
      }),
    [
      activeDeliverPreset?.audioBitrateKbps,
      customBitrateKbps,
      inPointSec,
      outPointSec,
      qualityPreset,
      rangeMode,
      selectedResolution.height,
      selectedResolution.width,
      timelineTotalMs,
      videoFormat,
      videoFps,
    ],
  );

  const deliverCompliance = useMemo(
    () =>
      evaluateDeliverCompliance(
        complianceTargetPreset,
        {
          width: projectVideoWidth,
          height: projectVideoHeight,
          fps: projectVideoFps,
        },
        Math.round(deliverEstimate.effectiveDurationSec * 1000),
        loudnessTarget,
        {
          width: selectedResolution.width,
          height: selectedResolution.height,
        },
      ),
    [
      complianceTargetPreset,
      deliverEstimate.effectiveDurationSec,
      loudnessTarget,
      projectVideoFps,
      projectVideoHeight,
      projectVideoWidth,
      selectedResolution.height,
      selectedResolution.width,
    ],
  );

  const estimate = useMemo(() => {
    if (target === "photo") {
      return estimateExportSize({
        format: photoFormat,
        width: outputPhotoWidth,
        height: outputPhotoHeight,
        qualityPreset,
        imageQuality: photoQuality,
        layerCount: studio.project?.layers.length ?? 1,
      });
    }
    return estimateExportSize({
      format: videoFormat,
      width: selectedResolution.width,
      height: selectedResolution.height,
      fps: videoFps,
      totalDurationMs: timelineTotalMs,
      rangeMode,
      inPointMs: Math.round(inPointSec * 1000),
      outPointMs: Math.round(outPointSec * 1000),
      qualityPreset,
      customBitrateKbps,
      audioSampleRateHz,
      includeAudio: true,
    });
  }, [
    audioSampleRateHz,
    customBitrateKbps,
    inPointSec,
    outPointSec,
    outputPhotoHeight,
    outputPhotoWidth,
    photoFormat,
    photoQuality,
    qualityPreset,
    rangeMode,
    selectedResolution.height,
    selectedResolution.width,
    studio.project?.layers.length,
    target,
    timelineTotalMs,
    videoFormat,
    videoFps,
  ]);

  const activeSummaryPlatformId = useMemo(
    () => mapDeliverPresetToSummaryPlatformId(complianceTargetPreset.id),
    [complianceTargetPreset.id],
  );

  const secondaryPlatformChecks = useMemo(() => {
    if (target !== "video") {
      return estimate.platformChecks.filter((c) => c.platformId === "x_post");
    }
    if (!activeSummaryPlatformId) {
      return estimate.platformChecks;
    }
    return estimate.platformChecks.filter((c) => c.platformId !== activeSummaryPlatformId);
  }, [activeSummaryPlatformId, estimate.platformChecks, target]);

  const queueTotals = useMemo(() => computeQueueTotals(queueJobs), [queueJobs]);
  const parityAudit = useExportParityAudit(
    studio.project?.id ?? studio.timeline?.projectId ?? null,
    studio.timeline,
    includeSubtitles,
  );

  const isModalVisible = studio.exportModalOpen && Boolean(studio.project);
  const currentSettingsSnapshot = useMemo<ExportSettingsSnapshot>(
    () => ({
      target: target === "photo" ? "photo" : "video",
      photoFormat,
      photoScalePercent,
      photoQuality,
      photoAvifSpeed,
      videoFormat,
      videoResolutionId,
      videoFps,
      qualityPreset,
      customBitrateKbps,
      rangeMode,
      loudnessTarget,
      audioSampleRateHz,
      mixPreset,
      includeSubtitles,
    }),
    [
      audioSampleRateHz,
      customBitrateKbps,
      includeSubtitles,
      loudnessTarget,
      mixPreset,
      photoAvifSpeed,
      photoFormat,
      photoQuality,
      photoScalePercent,
      qualityPreset,
      rangeMode,
      target,
      videoFormat,
      videoFps,
      videoResolutionId,
    ],
  );
  const currentEstimatedBytes =
    target === "photo" ? estimate.estimatedBytes : deliverEstimate.estimatedBytes;

  useEffect(() => {
    if (studio.exportModalOpen && !prevOpenRef.current) {
      setHistoryState(createExportHistory(currentSettingsSnapshot));
      setSlotA(null);
      setSlotB(null);
      setAbSlot("a");
    }
    prevOpenRef.current = studio.exportModalOpen;
  }, [currentSettingsSnapshot, studio.exportModalOpen]);

  useEffect(() => {
    if (!studio.exportModalOpen) return;
    if (applyingHistoryRef.current) {
      applyingHistoryRef.current = false;
      return;
    }
    setHistoryState((prev) =>
      pushExportHistory(prev, currentSettingsSnapshot, EXPORT_HISTORY_LIMIT),
    );
  }, [currentSettingsSnapshot, studio.exportModalOpen]);

  const applySettingsSnapshot = (snap: ExportSettingsSnapshot) => {
    applyingHistoryRef.current = true;
    setTarget(snap.target);
    setPhotoFormat(snap.photoFormat);
    setPhotoScalePercent(snap.photoScalePercent);
    setPhotoQuality(snap.photoQuality);
    setPhotoAvifSpeed(snap.photoAvifSpeed ?? DEFAULT_AVIF_SPEED);
    setVideoFormat(snap.videoFormat);
    setVideoResolutionId(snap.videoResolutionId);
    setVideoFps(snap.videoFps);
    setQualityPreset(snap.qualityPreset);
    setCustomBitrateKbps(snap.customBitrateKbps);
    setRangeMode(snap.rangeMode);
    setLoudnessTarget(snap.loudnessTarget);
    setAudioSampleRateHz(snap.audioSampleRateHz);
    setMixPreset(snap.mixPreset);
    setIncludeSubtitles(snap.includeSubtitles);
  };

  const filteredSavedRecipes = useMemo(
    () =>
      filterAndSortExportRecipes(savedRecipes, {
        query: recipeSearch,
        favoriteOnly: recipeFavOnly,
      }),
    [recipeFavOnly, recipeSearch, savedRecipes],
  );

  const abDiffCount = useMemo(() => {
    if (!slotA || !slotB) return null;
    const compareA = abSlot === "a" ? currentSettingsSnapshot : slotA.settings;
    const compareB = abSlot === "b" ? currentSettingsSnapshot : slotB.settings;
    return countExportSettingsDiff(compareA, compareB);
  }, [abSlot, currentSettingsSnapshot, slotA, slotB]);
  const displayedProgress = exportProgress ?? localProgress;
  const isExportRunning =
    busy ||
    queueRunning ||
    compareBusy ||
    bundleBusy ||
    qcBusy ||
    displayedProgress?.status === "running";

  const modalRef = useRef<HTMLDivElement>(null);
  const isExportRunningRef = useRef(isExportRunning);
  isExportRunningRef.current = isExportRunning;
  const onCloseRef = useRef(() => {
    studio.setExportModalOpen(false);
  });
  onCloseRef.current = () => {
    studio.setExportModalOpen(false);
  };
  const backdropCloseRef = useRef(() => {
    if (isExportRunningRef.current) return;
    onCloseRef.current();
  });
  backdropCloseRef.current = () => {
    if (isExportRunningRef.current) return;
    onCloseRef.current();
  };
  const backdropGuard = useStudioBackdropCloseGuard(isModalVisible, backdropCloseRef);

  // 開いている間は常に登録し、書き出し実行中は no-op にしてフォールバック閉鎖も防ぐ
  useEffect(() => {
    if (!isModalVisible) return;
    return registerModalEscapeHandler(() => {
      if (isExportRunningRef.current) return;
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [isModalVisible]);

  if (!studio.exportModalOpen || !studio.project) {
    return null;
  }

  const activeExportDiagnostic =
    exportDiagnostic !== undefined
      ? exportDiagnostic
      : (localExportDiagnostic ?? (target === "photo" ? proState.exportDiagnostic : null));

  const handleAddCurrentSettingsToQueue = () => {
    if (!studio.project) return;
    const safeBase = fileName.trim() || studio.project.name || "shitateya_export";
    if (target === "photo") {
      const staged = createCustomRenderJob({
        projectId: studio.project.id,
        label: `静止画 ${photoFormat.toUpperCase()} (${outputPhotoWidth}×${outputPhotoHeight})`,
        format: photoFormat,
        outputName: safeBase,
        width: outputPhotoWidth,
        height: outputPhotoHeight,
        fps: 0,
        qualityPreset,
        loudnessLufs: null,
        durationMs: 0,
        estimatedBytes: estimate.estimatedBytes,
        imageQuality: photoQuality,
        ...(photoFormat === "avif" ? { avifSpeed: photoAvifSpeed } : {}),
        layerCount: studio.project.layers.length,
      });
      renderQueueActions.enqueue(staged);
      setStagedNotice(`「${staged.outputPath}」をレンダーキューへ追加しました`);
      return;
    }

    const outputNameWithMix =
      mixPreset === "music_only"
        ? `${safeBase}_music_only`
        : mixPreset === "voice_only"
          ? `${safeBase}_voice_only`
          : safeBase;
    const staged = createCustomRenderJob({
      projectId: studio.project.id,
      label: activeDeliverPreset
        ? `${activeDeliverPreset.shortLabel} (${videoFps}fps)`
        : activeSnsPresetId
          ? `${getSnsDeliveryPreset(activeSnsPresetId).shortLabel} (${videoFps}fps)`
          : `${selectedResolution.label.split(" ")[0]} ${videoFormat === "webm_vp9" ? "WebM" : "MP4"} (${videoFps}fps)`,
      format: videoFormat,
      outputName: outputNameWithMix,
      width: selectedResolution.width,
      height: selectedResolution.height,
      fps: videoFps,
      qualityPreset,
      loudnessLufs: loudnessTargetToLufs(loudnessTarget),
      durationMs: Math.round(deliverEstimate.effectiveDurationSec * 1000),
      estimatedBytes: deliverEstimate.estimatedBytes,
      aspectPresetId: selectedResolution.aspectPresetId,
      mixPreset,
      includeSubtitles,
      customBitrateKbps,
    });
    renderQueueActions.enqueue(staged);
    setStagedNotice(`「${staged.outputPath}」をレンダーキューへ追加しました`);
  };

  const handleRunRenderQueue = async (overrideJobs?: readonly RenderQueueJob[]) => {
    if (queueRunning) return;
    const sourceJobs = overrideJobs ?? queueJobs;
    if (!sourceJobs.some((job) => job.status === "queued")) return;

    const controller = new AbortController();
    queueAbortRef.current = controller;
    setQueueRunning(true);
    try {
      const executor: RenderJobExecutor =
        renderQueueExecutor ??
        (async (job, ctx) => {
          await executeRenderQueueJobWithStudio(studio, job, ctx);
        });
      await runRenderQueueSequential(
        sourceJobs,
        executor,
        (_updatedJob, allJobs) => {
          renderQueueActions.setJobs(allJobs);
        },
        controller.signal,
      );
    } finally {
      queueAbortRef.current = null;
      setQueueRunning(false);
    }
  };

  const handleCancelRenderQueue = () => {
    queueAbortRef.current?.abort();
  };

  const handleRetryFailedInQueue = () => {
    if (queueRunning) return;
    const requeued = renderQueueActions.retryFailed();
    void handleRunRenderQueue(requeued);
  };

  const handleApplyDeliverPreset = (presetId: DeliverSocialPresetId) => {
    const resolved = resolveDeliverPresetForCanvas(presetId, {
      width: projectVideoWidth,
      height: projectVideoHeight,
      fps: projectVideoFps,
    });
    setActiveDeliverPresetId(presetId);
    setActiveSnsPresetId(resolved.preset.legacySnsPresetId ?? null);
    setVideoFormat(resolved.format);
    setVideoResolutionId(resolved.resolutionOptionId);
    setVideoFps(resolved.fps);
    setQualityPreset(resolved.qualityPreset);
    setLoudnessTarget(resolved.loudnessTarget);
    setAudioSampleRateHz(resolved.audioSampleRateHz);
    setCustomBitrateKbps(resolved.targetVideoBitrateKbps);
  };

  const handleApplySnsPreset = (presetId: SnsDeliveryPresetId) => {
    const mapped = mapLegacySnsToDeliverPreset(presetId);
    if (mapped) {
      handleApplyDeliverPreset(mapped);
      return;
    }
    const spec = getSnsDeliveryPreset(presetId);
    setActiveDeliverPresetId(null);
    setActiveSnsPresetId(presetId);
    setVideoFormat(spec.format);
    setVideoResolutionId(spec.width === 3840 ? "uhd_4k" : spec.aspectPresetId);
    setVideoFps(spec.fps);
    setQualityPreset(spec.qualityPreset);
    setLoudnessTarget(spec.loudnessTarget);
    setAudioSampleRateHz(spec.audioSampleRateHz);
    setCustomBitrateKbps(null);
  };

  const handleKeepCanvasAspect = () => {
    setVideoResolutionId(resolveProjectResolutionId());
    setActiveDeliverPresetId(null);
    setActiveSnsPresetId(null);
    setCustomBitrateKbps(null);
  };

  const handleApplyComplianceAction = (check: DeliverComplianceCheck) => {
    const action = check.suggestedAction;
    if (!action) return;
    switch (action.type) {
      case "open_project_settings":
        if (onOpenProjectSettings) {
          onOpenProjectSettings();
        } else {
          handleKeepCanvasAspect();
        }
        break;
      case "match_canvas_resolution": {
        const presetResolved = resolveDeliverPresetForCanvas(complianceTargetPreset, {
          width: projectVideoWidth,
          height: projectVideoHeight,
          fps: projectVideoFps,
        });
        const canvasRatio = projectVideoWidth / Math.max(1, projectVideoHeight);
        const presetRatio = presetResolved.width / Math.max(1, presetResolved.height);
        const aspectDiff = Math.abs(canvasRatio - presetRatio) / Math.max(canvasRatio, presetRatio);
        if (aspectDiff > 0.06) {
          handleKeepCanvasAspect();
        } else {
          setVideoResolutionId(resolveProjectResolutionId());
        }
        break;
      }
      case "match_preset_resolution": {
        const presetResolved = resolveDeliverPresetForCanvas(complianceTargetPreset, {
          width: projectVideoWidth,
          height: projectVideoHeight,
          fps: projectVideoFps,
        });
        setVideoResolutionId(presetResolved.resolutionOptionId);
        break;
      }
      case "apply_loudness":
        if (action.targetLoudness) {
          setLoudnessTarget(action.targetLoudness);
        }
        break;
      case "trim_to_limit":
        if (action.targetMaxDurationMs && action.targetMaxDurationMs > 0) {
          setRangeMode("io_range");
          setInPointSec(0);
          setOutPointSec(Math.round((action.targetMaxDurationMs / 1000) * 10) / 10);
        }
        break;
    }
  };

  const handleSelectQualityPreset = (nextPreset: ExportQualityPresetId) => {
    setQualityPreset(nextPreset);
    setPhotoQuality(getExportQualityPreset(nextPreset).defaultImageQuality);
    setCustomBitrateKbps(null);
    setActiveDeliverPresetId(null);
    setActiveSnsPresetId(null);
  };

  const handleCancelRunningExport = () => {
    cancelRequestedRef.current = true;
    onCancelExport?.();
    setLocalProgress({
      status: "cancelled",
      percent: displayedProgress?.percent ?? 0,
      stageLabel: "書き出しをキャンセルしました",
      etaSeconds: null,
    });
    setBusy(false);
  };

  const handleRunExport = async () => {
    cancelRequestedRef.current = false;
    setLocalExportDiagnostic(null);
    photoProActions.setExportDiagnostic(null);
    setBusy(true);
    setLocalProgress({
      status: "running",
      percent: 20,
      stageLabel:
        target === "photo"
          ? `${photoFormat.toUpperCase()} をレンダリング中...`
          : "フレームと音声をエンコード中...",
      etaSeconds:
        target === "video" ? Math.max(1, Math.round(estimate.effectiveDurationSec * 0.4)) : 1,
    });
    try {
      const safeName = fileName.trim() || studio.project?.name || "shitateya_export";
      if (target === "photo") {
        const photoOptions: PhotoExportActionOptions | undefined =
          photoFormat === "psd"
            ? undefined
            : {
                quality: photoQuality,
                ...(photoFormat === "avif" ? { speed: photoAvifSpeed } : {}),
                scale: photoScalePercent / 100,
                outputWidth: outputPhotoWidth,
                outputHeight: outputPhotoHeight,
              };
        const succeeded = await executePhotoExportAction(
          studio,
          photoFormat,
          safeName,
          photoOptions,
        );
        if (cancelRequestedRef.current) return;
        if (!succeeded) {
          const storeDiag = getPhotoProState().exportDiagnostic;
          if (storeDiag) {
            setLocalExportDiagnostic(storeDiag);
            setLocalProgress({
              status: "error",
              percent: 100,
              stageLabel: storeDiag.title,
              etaSeconds: null,
              errorMessage: formatPhotoDiagnosticSummary(storeDiag),
            });
          } else {
            setLocalProgress(null);
          }
          return;
        }
      } else {
        await studio.exportTimelineVideo({
          outputName:
            mixPreset === "music_only"
              ? `${safeName}_music_only`
              : mixPreset === "voice_only"
                ? `${safeName}_voice_only`
                : safeName,
          presetId: selectedResolution.aspectPresetId,
          width: selectedResolution.width,
          height: selectedResolution.height,
          fps: videoFps,
          mixPreset,
          includeSubtitles,
          qualityPreset,
          videoBitrateKbps: customBitrateKbps,
          loudnessTargetLufs: loudnessTargetToLufs(loudnessTarget),
          ...(rangeMode === "io_range" && estimate.isIoRangeApplied
            ? {
                rangeStartMs: estimate.rangeStartMs,
                rangeEndMs: estimate.rangeEndMs,
              }
            : {}),
        });
        if (cancelRequestedRef.current) return;
      }
      setLocalProgress({
        status: "completed",
        percent: 100,
        stageLabel: "書き出し完了",
        etaSeconds: 0,
      });
      studio.setExportModalOpen(false);
    } catch (err) {
      if (cancelRequestedRef.current) return;
      const diagnostic = classifyPhotoError(err, "export");
      photoProActions.setExportDiagnostic(diagnostic);
      setLocalExportDiagnostic(diagnostic);
      setLocalProgress({
        status: "error",
        percent: 100,
        stageLabel: diagnostic.title,
        etaSeconds: null,
        errorMessage: formatPhotoDiagnosticSummary(diagnostic),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRunMultiAspectBatchExport = async (variants: VideoVariantTargetSpecDto[]) => {
    if (!studio.exportTimelineVideoVariants || variants.length === 0) return null;
    cancelRequestedRef.current = false;
    setLocalExportDiagnostic(null);
    setBusy(true);
    setLocalProgress({
      status: "running",
      percent: 15,
      stageLabel: `複数縦横比 (${variants.length} 本) を非破壊リフレーム書き出し中...`,
      etaSeconds: Math.max(2, Math.round(estimate.effectiveDurationSec * 0.4 * variants.length)),
    });
    try {
      const safeName = fileName.trim() || studio.project?.name || "shitateya_export";
      const results = await studio.exportTimelineVideoVariants({
        baseName: safeName,
        fps: videoFps,
        mixPreset,
        includeSubtitles,
        variants,
        qualityPreset,
        videoBitrateKbps: customBitrateKbps,
        loudnessTargetLufs: loudnessTargetToLufs(loudnessTarget),
        ...(rangeMode === "io_range" && estimate.isIoRangeApplied
          ? {
              rangeStartMs: estimate.rangeStartMs,
              rangeEndMs: estimate.rangeEndMs,
            }
          : {}),
      });
      if (cancelRequestedRef.current) return null;
      if (results && results.length > 0) {
        setLocalProgress({
          status: "completed",
          percent: 100,
          stageLabel: `複数縦横比 ${results.length} 本の書き出し完了`,
          etaSeconds: 0,
        });
      } else {
        setLocalProgress(null);
      }
      return results;
    } catch (err) {
      if (cancelRequestedRef.current) return null;
      const diagnostic = classifyPhotoError(err, "export");
      setLocalExportDiagnostic(diagnostic);
      setLocalProgress({
        status: "error",
        percent: 100,
        stageLabel: diagnostic.title,
        etaSeconds: null,
        errorMessage: formatPhotoDiagnosticSummary(diagnostic),
      });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const primaryActionLabel = isExportRunning
    ? "書き出し中..."
    : target === "photo"
      ? photoFormat === "psd"
        ? "PSD を書き出す"
        : "静止画を書き出す"
      : videoFormat === "webm_vp9"
        ? "WebM を書き出す"
        : "MP4 を書き出す";

  return (
    <div
      ref={modalRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="書き出し設定"
      data-testid="export-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isExportRunningRef.current) {
          backdropGuard.onMouseDown(e);
        }
      }}
      onPointerDown={(e) => {
        if (isExportRunningRef.current) {
          backdropGuard.reset();
          return;
        }
        backdropGuard.onPointerDown(e);
      }}
      onPointerUp={backdropGuard.onPointerUp}
      onPointerCancel={backdropGuard.onPointerCancel}
    >
      <div
        data-testid="export-modal-dialog"
        className="flex max-h-[85vh] w-full max-w-[604px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-default)] px-3.5 py-2.5">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Download className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.6} />
            <span>書き出し設定</span>
          </div>
          <div className="flex items-center gap-1.5">
            {onOpenProjectSettings && (
              <button
                type="button"
                onClick={onOpenProjectSettings}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <SlidersHorizontal className="h-3 w-3 shrink-0" />
                <span>プロジェクト設定</span>
              </button>
            )}
            <button
              type="button"
              disabled={isExportRunning}
              onClick={() => {
                if (!isExportRunningRef.current) studio.setExportModalOpen(false);
              }}
              aria-label="閉じる"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[3px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable body */}
        <div
          data-testid="export-modal-body"
          className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5"
        >
          <div
            data-testid="export-ops-toolbar"
            className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5"
          >
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="export-history-undo-btn"
                disabled={historyState.past.length === 0 || isExportRunning}
                onClick={() => {
                  const res = undoExportHistory(historyState);
                  if (!res) return;
                  setHistoryState(res.history);
                  applySettingsSnapshot(res.value);
                  setToolFeedback({ tone: "ok", text: "1つ前の書き出し設定へ戻しました。" });
                }}
                className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="export-history-redo-btn"
                disabled={historyState.future.length === 0 || isExportRunning}
                onClick={() => {
                  const res = redoExportHistory(historyState);
                  if (!res) return;
                  setHistoryState(res.history);
                  applySettingsSnapshot(res.value);
                  setToolFeedback({ tone: "ok", text: "戻した書き出し設定を進め直しました。" });
                }}
                className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>進む</span>
              </button>
              <button
                type="button"
                data-testid="export-ab-a"
                aria-pressed={abSlot === "a"}
                onClick={() => {
                  const cur: ExportSlotSnapshot = {
                    settings: cloneExportSettings(currentSettingsSnapshot),
                    estimatedBytes: currentEstimatedBytes,
                  };
                  if (abSlot === "a") {
                    setSlotA(cur);
                    setToolFeedback({ tone: "ok", text: "現在の条件を案Aへ記録しました。" });
                    return;
                  }
                  setSlotB(cur);
                  setAbSlot("a");
                  if (slotA) applySettingsSnapshot(slotA.settings);
                  setToolFeedback({ tone: "ok", text: "案Aへ切り替えました。" });
                }}
                className={`h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  abSlot === "a"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                案A
              </button>
              <button
                type="button"
                data-testid="export-ab-b"
                aria-pressed={abSlot === "b"}
                onClick={() => {
                  const cur: ExportSlotSnapshot = {
                    settings: cloneExportSettings(currentSettingsSnapshot),
                    estimatedBytes: currentEstimatedBytes,
                  };
                  if (abSlot === "b") {
                    setSlotB(cur);
                    setToolFeedback({ tone: "ok", text: "現在の条件を案Bへ記録しました。" });
                    return;
                  }
                  setSlotA(cur);
                  if (!slotB) {
                    setSlotB(cur);
                    setAbSlot("b");
                    setToolFeedback({
                      tone: "ok",
                      text: "案A・案Bを保持しました。条件を変更して推定容量や差分を比較できます。",
                    });
                    return;
                  }
                  setAbSlot("b");
                  applySettingsSnapshot(slotB.settings);
                  setToolFeedback({ tone: "ok", text: "案Bへ切り替えました。" });
                }}
                className={`h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  abSlot === "b"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {slotB ? "案B" : "案B作成"}
              </button>
              {abDiffCount !== null && (
                <span
                  data-testid="export-ab-diff-badge"
                  className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--tone-blue-fg)] tabular-nums"
                >
                  差分 {abDiffCount}・
                  {formatBytesCompact(
                    abSlot === "a" ? currentEstimatedBytes : (slotA?.estimatedBytes ?? 0),
                  )}{" "}
                  /{" "}
                  {formatBytesCompact(
                    abSlot === "b" ? currentEstimatedBytes : (slotB?.estimatedBytes ?? 0),
                  )}
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="export-recipes-toggle-btn"
              aria-expanded={recipeDrawerOpen}
              onClick={() => setRecipeDrawerOpen((prev) => !prev)}
              className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                recipeDrawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              <span>納品レシピ・共有</span>
            </button>
          </div>
          {toolFeedback && (
            <output
              data-testid="export-tool-feedback"
              className={`block rounded-[3px] border px-2.5 py-1.5 text-[10px] ${
                toolFeedback.tone === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {toolFeedback.text}
            </output>
          )}

          {recipeDrawerOpen && (
            <section
              data-testid="export-recipes-drawer"
              className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  data-testid="export-recipe-name-input"
                  aria-label="納品レシピ名"
                  placeholder="レシピ名"
                  value={recipeName}
                  onChange={(e) => setRecipeName(e.target.value)}
                  className="h-[24px] min-w-[120px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <input
                  type="text"
                  data-testid="export-recipe-memo-input"
                  aria-label="納品レシピメモ"
                  placeholder="用途メモ（任意）"
                  value={recipeMemo}
                  onChange={(e) => setRecipeMemo(e.target.value)}
                  className="h-[24px] min-w-[140px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="export-recipe-save-btn"
                  onClick={() => {
                    const res = saveExportRecipe(savedRecipes, {
                      name: recipeName,
                      memo: recipeMemo,
                      settings: buildCurrentSettings(),
                    });
                    setToolFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
                    if (!res.ok) return;
                    setSavedRecipes(res.nextRecipes);
                    saveExportRecipesToStorage(res.nextRecipes);
                    setRecipeName("");
                    setRecipeMemo("");
                  }}
                  className="h-[24px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  保存
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="relative min-w-[150px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    data-testid="export-recipe-search-input"
                    aria-label="納品レシピ検索"
                    placeholder="名前・メモで検索"
                    value={recipeSearch}
                    onChange={(e) => setRecipeSearch(e.target.value)}
                    className="h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  data-testid="export-recipe-fav-filter-btn"
                  aria-pressed={recipeFavOnly}
                  onClick={() => setRecipeFavOnly((prev) => !prev)}
                  className={`inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                    recipeFavOnly
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Star className="h-2.5 w-2.5 shrink-0" />
                  <span>のみ</span>
                </button>
                <span
                  data-testid="export-recipe-count"
                  className="shrink-0 whitespace-nowrap font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  表示 {filteredSavedRecipes.length} / {savedRecipes.length} 件
                </span>
                {(recipeSearch.length > 0 || recipeFavOnly) && (
                  <button
                    type="button"
                    data-testid="export-recipe-filter-clear-btn"
                    onClick={() => {
                      setRecipeSearch("");
                      setRecipeFavOnly(false);
                    }}
                    className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    解除
                  </button>
                )}
              </div>

              {filteredSavedRecipes.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-center text-[10px] text-[var(--text-muted)]">
                  {savedRecipes.length === 0
                    ? "保存済みの自作納品レシピはまだありません。"
                    : "条件に一致するレシピはありません。"}
                </div>
              ) : (
                <ul className="m-0 grid max-h-[110px] list-none grid-cols-1 gap-1 overflow-y-auto p-0 sm:grid-cols-2">
                  {filteredSavedRecipes.map((r) => (
                    <li
                      key={r.id}
                      data-testid="export-recipe-row"
                      className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1"
                    >
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          aria-label={r.favorite ? "お気に入り解除" : "お気に入り登録"}
                          aria-pressed={r.favorite}
                          onClick={() => {
                            const next = toggleExportRecipeFavorite(savedRecipes, r.id);
                            setSavedRecipes(next);
                            saveExportRecipesToStorage(next);
                          }}
                          className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border ${
                            r.favorite
                              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                          }`}
                        >
                          <Star className="h-2.5 w-2.5" />
                        </button>
                        <div className="min-w-0">
                          <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                            {r.name}
                          </div>
                          <div className="truncate text-[10px] text-[var(--text-muted)]">
                            {r.memo || (r.settings.target === "photo" ? "静止画" : "動画")}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            applySettingsSnapshot(r.settings);
                            setToolFeedback({
                              tone: "ok",
                              text: `納品レシピ「${r.name}」を適用しました。`,
                            });
                          }}
                          className="h-[18px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                        >
                          適用
                        </button>
                        <button
                          type="button"
                          aria-label={`${r.name}を削除`}
                          onClick={() => {
                            const next = deleteExportRecipe(savedRecipes, r.id);
                            setSavedRecipes(next);
                            saveExportRecipesToStorage(next);
                            setToolFeedback({
                              tone: "ok",
                              text: `納品レシピ「${r.name}」を削除しました。`,
                            });
                          }}
                          className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="export-spec-md-btn"
                    onClick={() => {
                      setShareText(
                        exportDeliverySpecMarkdown({
                          projectTitle: fileName || studio.project?.name || "書き出し仕様",
                          currentSettings: currentSettingsSnapshot,
                          estimatedBytes: currentEstimatedBytes,
                          recipes: savedRecipes,
                        }),
                      );
                      setToolFeedback({
                        tone: "ok",
                        text: "納品仕様書（Markdown・内部識別子と絶対パスなし）を書き出しました。",
                      });
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>MD書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="export-spec-csv-btn"
                    onClick={() => {
                      setShareText(
                        exportDeliverySpecCsv({
                          projectTitle: fileName || studio.project?.name || "書き出し仕様",
                          currentSettings: currentSettingsSnapshot,
                          estimatedBytes: currentEstimatedBytes,
                          recipes: savedRecipes,
                        }),
                      );
                      setToolFeedback({
                        tone: "ok",
                        text: "納品仕様書（CSV・UTF-8 BOM および数式対策付き）を書き出しました。",
                      });
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>CSV書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="export-spec-json-btn"
                    onClick={() => {
                      setShareText(
                        exportDeliverySpecJson({
                          projectTitle: fileName || studio.project?.name || "書き出し仕様",
                          currentSettings: currentSettingsSnapshot,
                          estimatedBytes: currentEstimatedBytes,
                          recipes: savedRecipes,
                        }),
                      );
                      setToolFeedback({
                        tone: "ok",
                        text: "共有パック（JSON・内部識別子と絶対パスなし）を書き出しました。",
                      });
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>JSON書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="export-spec-import-btn"
                    onClick={() => {
                      const res = importExportRecipePack(savedRecipes, shareText, duplicatePolicy);
                      setToolFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
                      if (!res.ok) return;
                      setSavedRecipes(res.nextRecipes);
                      saveExportRecipesToStorage(res.nextRecipes);
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5 shrink-0" />
                    <span>JSON読込</span>
                  </button>
                </div>
                <div className="flex items-center gap-1 text-[10px]">
                  <span className="shrink-0 text-[var(--text-muted)]">重複時:</span>
                  {(
                    [
                      { key: "skip", label: "スキップ" },
                      { key: "overwrite", label: "上書き" },
                      { key: "rename", label: "別名追加" },
                    ] as const
                  ).map((item) => {
                    const active = duplicatePolicy === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-testid={`export-dup-${item.key}`}
                        aria-pressed={active}
                        onClick={() => setDuplicatePolicy(item.key)}
                        className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <textarea
                data-testid="export-spec-textarea"
                aria-label="納品仕様書・共有JSONテキスト"
                rows={3}
                value={shareText}
                onChange={(e) => setShareText(e.target.value)}
                placeholder="書き出した納品仕様書・共有JSON、または受け取った共有JSONを貼り付け"
                className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </section>
          )}
          {/* Output target switch */}
          <div className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 sm:grid-cols-4">
            <button
              type="button"
              data-export-tab="photo"
              disabled={isExportRunning}
              aria-pressed={target === "photo"}
              onClick={() => setTarget("photo")}
              className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] py-1.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
                target === "photo"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:text-[var(--select-fg-disabled)]"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5 shrink-0" />
              <span>静止画</span>
            </button>
            <button
              type="button"
              data-export-tab="video"
              disabled={isExportRunning}
              aria-pressed={target === "video"}
              onClick={() => setTarget("video")}
              className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] py-1.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
                target === "video"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:text-[var(--select-fg-disabled)]"
              }`}
            >
              <Film className="h-3.5 w-3.5 shrink-0" />
              <span>動画 MP4 / WebM</span>
            </button>
            <button
              type="button"
              data-export-tab="qc"
              data-testid="export-tab-qc"
              disabled={isExportRunning}
              aria-pressed={target === "qc"}
              onClick={() => setTarget("qc")}
              className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] py-1.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
                target === "qc"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:text-[var(--select-fg-disabled)]"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>納品前 QC</span>
            </button>
            <button
              type="button"
              data-export-tab="queue"
              data-testid="export-tab-queue"
              disabled={isExportRunning}
              aria-pressed={target === "queue"}
              onClick={() => setTarget("queue")}
              className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] py-1.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
                target === "queue"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:text-[var(--select-fg-disabled)]"
              }`}
            >
              <ListVideo className="h-3.5 w-3.5 shrink-0" />
              <span className="tabular-nums">レンダーキュー ({queueJobs.length})</span>
            </button>
          </div>

          {target !== "queue" && target !== "qc" && (
            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">出力ファイル名</span>
              <input
                type="text"
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
          )}

          {target === "qc" ? (
            <DeliveryQcPanel
              studio={studio}
              targetWidth={selectedResolution.width}
              targetHeight={selectedResolution.height}
              targetFps={videoFps === projectVideoFps ? undefined : videoFps}
              disabled={busy || queueRunning || compareBusy || bundleBusy}
              onBusyChange={setQcBusy}
              onReportChange={setQcReport}
              runSignal={qcRunSignal}
            />
          ) : target === "queue" ? (
            <RenderQueuePanel
              jobs={queueJobs}
              projectId={studio.project.id}
              baseFileName={fileName.trim() || studio.project.name || "shitateya_export"}
              durationMs={timelineTotalMs > 0 ? timelineTotalMs : 30_000}
              layerCount={studio.project.layers.length}
              isRunning={queueRunning}
              onChangeJobs={(nextJobs) => renderQueueActions.setJobs(nextJobs)}
              onStartBatch={() => void handleRunRenderQueue()}
              onCancelBatch={handleCancelRenderQueue}
              onRetryFailed={handleRetryFailedInQueue}
              hidePrimaryStartButton
              hideSummary
              hideSecondaryControls
            />
          ) : target === "photo" ? (
            <div className="space-y-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">書き出し寸法</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {outputPhotoWidth} × {outputPhotoHeight} px
                </span>
              </div>

              {/* Output scale */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-secondary)]">出力倍率</span>
                <div className="flex gap-1">
                  {PHOTO_SCALE_OPTIONS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      data-photo-scale={pct}
                      onClick={() => setPhotoScalePercent(pct)}
                      className={`rounded-[3px] border px-2 py-0.5 text-[10px] tabular-nums ${
                        photoScalePercent === pct
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-[var(--text-secondary)]">画像フォーマット</span>
                <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
                  {(["png", "jpeg", "webp", "avif"] as ImageExportFormatDto[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-export-format={fmt}
                      aria-pressed={photoFormat === fmt}
                      onClick={() => {
                        setPhotoFormat(fmt);
                        if (fmt === "avif" && !hasEditedPhotoQualityRef.current) {
                          setPhotoQuality(DEFAULT_AVIF_QUALITY);
                        }
                      }}
                      className={`rounded-[3px] border py-1 text-[11px] font-medium uppercase ${
                        photoFormat === fmt
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  data-export-format="psd"
                  aria-pressed={photoFormat === "psd"}
                  onClick={() => setPhotoFormat("psd")}
                  className={`flex w-full items-center justify-between rounded-[3px] border px-2.5 py-1.5 text-[11px] font-medium ${
                    photoFormat === "psd"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" />
                    PSD (レイヤー保持)
                  </span>
                  <span className="tabular-nums text-[10px]">
                    {studio.project.layers.length} レイヤー
                  </span>
                </button>
                {photoFormat === "psd" && (
                  <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                    非表示レイヤー・不透明度・描画モード・統合プレビューを Photoshop 互換の .psd
                    として保持します。
                  </p>
                )}
                {photoFormat === "webp" && (
                  <p
                    data-testid="webp-lossless-note"
                    className="text-[10px] leading-relaxed text-[var(--text-secondary)]"
                  >
                    現行の WebP
                    出力は可逆エンコード専用です（品質スライダーは適用されません）。実ファイル容量は下の「画質
                    × 容量の並列拡大比較」で確認できます。
                  </p>
                )}
              </div>

              {(photoFormat === "jpeg" || photoFormat === "avif") && (
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--text-secondary)]">
                        {photoFormat === "avif" ? "AVIF 品質" : "圧縮画質"}
                      </span>
                      <span
                        data-testid="photo-quality-value"
                        className="tabular-nums font-medium text-[var(--text-primary)]"
                      >
                        {photoQuality}%
                      </span>
                    </div>
                    <input
                      type="range"
                      data-testid="photo-quality-slider"
                      aria-label={photoFormat === "avif" ? "AVIF 品質" : "静止画圧縮画質"}
                      min={photoFormat === "avif" ? 1 : 10}
                      max={100}
                      step={1}
                      value={photoQuality}
                      onChange={(e) => {
                        hasEditedPhotoQualityRef.current = true;
                        setPhotoQuality(Number(e.target.value));
                      }}
                      className="st-range w-full"
                    />
                  </div>
                  {photoFormat === "avif" && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--text-secondary)]">エンコード速度</span>
                        <span
                          data-testid="avif-speed-value"
                          className="tabular-nums font-medium text-[var(--text-primary)]"
                        >
                          {photoAvifSpeed} / 10
                        </span>
                      </div>
                      <input
                        type="range"
                        data-testid="avif-speed-slider"
                        aria-label="AVIF エンコード速度"
                        min={1}
                        max={10}
                        step={1}
                        value={photoAvifSpeed}
                        onChange={(e) => setPhotoAvifSpeed(Number(e.target.value))}
                        className="st-range w-full"
                      />
                      <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
                        <span>1: 高画質・低速</span>
                        <span>6: 標準</span>
                        <span>10: 高速・低圧縮</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Multi-Size SNS Variant Preview & One-Click Batch Export Entry */}
              <div className="border-t border-[var(--border-subtle)] pt-2">
                <button
                  type="button"
                  data-testid="export-open-sns-batch-btn"
                  onClick={() => setSnsBatchOpen(true)}
                  className="flex w-full flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--accent-focus)]/60 bg-[var(--accent-tint)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] enabled:hover:opacity-90"
                >
                  <span className="flex items-center gap-1.5">
                    <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                    <span>
                      {photoFormat === "avif"
                        ? "複数 SNS サイズへ一括書き出し（AVIF 非対応のため PNG で起動）"
                        : "複数 SNS サイズへ一括書き出し..."}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)]">
                    16:9 / 4:5 / 9:16 / 1:1 / OGP
                  </span>
                </button>
              </div>

              {/* Quality vs size side-by-side zoomed comparison (Issue #973 Slice 3) */}
              <ExportCompareView
                projectId={studio.project.id}
                projectRevision={studio.project.revision}
                canvasWidth={basePhotoWidth}
                canvasHeight={basePhotoHeight}
                currentAvifSpeed={photoAvifSpeed}
                disabled={busy || queueRunning || bundleBusy}
                onCompare={studio.compareImageExportCandidates}
                onBusyChange={setCompareBusy}
                onAdoptCandidate={(patch: AdoptedCandidatePatch) => {
                  setPhotoFormat(patch.format);
                  if (patch.quality !== null) {
                    hasEditedPhotoQualityRef.current = true;
                    setPhotoQuality(patch.quality);
                  }
                  if (patch.speed !== null) {
                    setPhotoAvifSpeed(patch.speed);
                  }
                }}
              />

              {/* Multi-project lossless asset deduplication bundle (Issue #973 Slice 3) */}
              <MultiProjectBundlePanel
                currentProjectFilePath={studio.projectFilePath}
                isProjectDirty={studio.isDirty}
                disabled={busy || queueRunning || compareBusy}
                onPickProjectFiles={studio.pickMultipleProjectFiles}
                onPickDirectory={studio.pickProjectDirectory}
                onBundleProjects={studio.bundleProjects}
                onExtractBundleProject={studio.extractBundleProject}
                onBusyChange={setBundleBusy}
              />
            </div>
          ) : (
            <div className="space-y-3 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              {/* Pre-export effect reflection audit (Issue #411) */}
              <div
                role="status"
                data-testid="export-parity-audit"
                data-parity-status={
                  parityAudit.hasUnexportedEffects ? "preview_only_warning" : "all_backed"
                }
                data-unexported-count={parityAudit.activePreviewOnlyItems.length}
                className={
                  parityAudit.hasUnexportedEffects
                    ? "space-y-2 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-2.5 text-[11px]"
                    : "space-y-1.5 rounded-[3px] border border-[var(--status-ok)]/45 bg-[var(--status-ok)]/10 px-2.5 py-2 text-[11px]"
                }
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-1.5">
                    {parityAudit.hasUnexportedEffects ? (
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <CheckCircle2
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
                          書き出し反映チェック
                        </span>
                        <span
                          data-testid="export-parity-summary"
                          className={
                            parityAudit.hasUnexportedEffects
                              ? "font-semibold leading-snug text-[var(--tone-amber-fg)]"
                              : "font-medium leading-snug text-[var(--status-ok)]"
                          }
                        >
                          {parityAudit.summaryJa.replace(/^[⚠✅]\s*/u, "")}
                        </span>
                      </div>
                      {parityAudit.hasUnexportedEffects && (
                        <p className="m-0 text-[10px] leading-snug text-[var(--text-primary)]">
                          以下の演出は現在プレビュー画面のみ反映され、書き出し動画には入りません。内容を確認したうえで書き出してください。
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {parityAudit.hasUnexportedEffects && (
                  <ul
                    data-testid="export-parity-preview-only-list"
                    className="m-0 flex list-none flex-wrap gap-1.5 p-0"
                  >
                    {parityAudit.activePreviewOnlyItems.map((item) => (
                      <li
                        key={item.id}
                        data-parity-effect={item.id}
                        data-parity-backed="false"
                        title={item.detailJa}
                        className="inline-flex max-w-full items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
                      >
                        <span className="truncate">{item.labelJa}</span>
                        <span className="shrink-0 text-[10px] text-[var(--status-warn)]">
                          (プレビューのみ)
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {parityAudit.activeBackedItems.length > 0 && (
                  <div
                    data-testid="export-parity-backed-list"
                    className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)]/60 pt-1.5 text-[10px]"
                  >
                    <span className="shrink-0 text-[var(--text-muted)]">書き出し反映済:</span>
                    {parityAudit.activeBackedItems.map((item) => (
                      <span
                        key={item.id}
                        data-parity-effect={item.id}
                        data-parity-backed="true"
                        className="inline-flex items-center rounded-[2px] border border-[var(--status-ok)]/35 bg-[var(--status-ok)]/10 px-1.5 py-0 text-[10px] text-[var(--status-ok)]"
                      >
                        {item.labelJa}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* One-click Deliver social presets */}
              <div className="space-y-1.5" data-testid="deliver-presets-strip">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                    <span className="whitespace-nowrap">配信プリセット（ワンクリック適用）</span>
                  </div>
                  <button
                    type="button"
                    data-sns-preset="youtube_4k"
                    aria-pressed={activeSnsPresetId === "youtube_4k"}
                    onClick={() => handleApplySnsPreset("youtube_4k")}
                    className={`shrink-0 whitespace-nowrap rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                      activeSnsPresetId === "youtube_4k"
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    YouTube 4K
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {DELIVER_SOCIAL_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-deliver-social-preset={preset.id}
                      {...(preset.legacySnsPresetId
                        ? { "data-sns-preset": preset.legacySnsPresetId }
                        : {})}
                      aria-pressed={activeDeliverPresetId === preset.id}
                      title={preset.description}
                      onClick={() => handleApplyDeliverPreset(preset.id)}
                      className={`flex min-w-0 flex-col items-start gap-0.5 overflow-hidden whitespace-nowrap rounded-[3px] border px-2 py-1.5 text-left ${
                        activeDeliverPresetId === preset.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span className="w-full truncate whitespace-nowrap text-[11px] font-medium">
                        {preset.shortLabel}
                      </span>
                      <span className="w-full truncate whitespace-nowrap text-[10px] tabular-nums text-[var(--text-muted)]">
                        {preset.badge}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <CustomDeliverPresetsSection
                currentConfig={{
                  width: selectedResolution.width,
                  height: selectedResolution.height,
                  fps: videoFps,
                  format: videoFormat,
                  qualityPreset,
                  videoBitrateKbps: customBitrateKbps ?? estimate.effectiveVideoBitrateKbps,
                  includeSubtitles,
                  loudnessTarget,
                }}
                onApplyPreset={(preset) => {
                  setVideoFormat(preset.format);
                  setVideoFps(preset.fps);
                  setQualityPreset(preset.qualityPreset);
                  setCustomBitrateKbps(preset.videoBitrateKbps);
                  setIncludeSubtitles(preset.includeSubtitles);
                  setLoudnessTarget(preset.loudnessTarget);
                  const matched = resolutionOptions.find(
                    (opt) => opt.width === preset.width && opt.height === preset.height,
                  );
                  if (matched) setVideoResolutionId(matched.id);
                  setActiveDeliverPresetId(null);
                  setActiveSnsPresetId(null);
                }}
              />

              {/* Pre-flight platform compliance checklist */}
              <div
                data-testid="deliver-compliance-checklist"
                data-compliance-overall={deliverCompliance.overallStatus}
                className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
                    事前適合チェック：{deliverCompliance.presetLabel}
                    {activeDeliverPreset ? "" : "（作品比率基準）"}
                  </span>
                  <span
                    data-testid="deliver-compliance-summary-badge"
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${deliverComplianceBadgeStyle(deliverCompliance.overallStatus)}`}
                  >
                    <DeliverComplianceIcon status={deliverCompliance.overallStatus} />
                    <span>
                      {deliverCompliance.overallStatus === "ok"
                        ? "適合"
                        : `要確認 ${deliverCompliance.warningCount}件`}
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {deliverCompliance.checks.map((check) => (
                    <span
                      key={check.id}
                      data-deliver-check={check.id}
                      data-deliver-check-status={check.status}
                      title={check.message}
                      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${deliverComplianceBadgeStyle(check.status)}`}
                    >
                      <DeliverComplianceIcon status={check.status} />
                      <span>
                        {check.label}：{check.status === "ok" ? "適合" : "要確認"}
                      </span>
                    </span>
                  ))}
                </div>
                {deliverCompliance.warningCount === 0 ? (
                  <p className="m-0 text-[10px] text-[var(--status-ok)]">
                    縦横比・尺上限・音量基準・解像度のすべてが配信推奨条件に適合しています。
                  </p>
                ) : (
                  <div className="space-y-1 pt-0.5">
                    {deliverCompliance.checks
                      .filter((check) => check.status === "warn")
                      .map((check) => (
                        <div
                          key={check.id}
                          data-deliver-warning={check.id}
                          className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--status-warn)]/35 bg-[var(--status-warn)]/10 px-2 py-1 text-[10px] text-[var(--text-primary)]"
                        >
                          <span className="min-w-0 leading-snug">{check.message}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {check.id === "aspect" && onOpenProjectSettings && (
                              <button
                                type="button"
                                data-testid="deliver-keep-canvas-aspect-btn"
                                onClick={handleKeepCanvasAspect}
                                className="whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                作品比率を維持
                              </button>
                            )}
                            {check.suggestedAction && (
                              <button
                                type="button"
                                data-testid={`deliver-fix-${check.id}-btn`}
                                onClick={() => handleApplyComplianceAction(check)}
                                className="whitespace-nowrap rounded-[2px] border border-[var(--status-warn)]/60 bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-warn)] hover:bg-[var(--status-warn)]/20"
                              >
                                {check.suggestedAction.label}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* Format & Resolution */}
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">動画フォーマット</span>
                  <div className="grid grid-cols-2 gap-1">
                    {(
                      [
                        { id: "mp4_h264", label: "MP4 H.264" },
                        { id: "webm_vp9", label: "WebM VP9" },
                      ] as const
                    ).map((fmt) => (
                      <button
                        key={fmt.id}
                        type="button"
                        data-video-format={fmt.id}
                        onClick={() => {
                          setVideoFormat(fmt.id);
                          setActiveDeliverPresetId(null);
                          setActiveSnsPresetId(null);
                        }}
                        className={`rounded-[3px] border py-1 text-[10px] font-medium ${
                          videoFormat === fmt.id
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">解像度プリセット</span>
                  <select
                    aria-label="動画解像度プリセット"
                    value={videoResolutionId}
                    onChange={(e) => {
                      setVideoResolutionId(e.target.value);
                      setActiveDeliverPresetId(null);
                      setActiveSnsPresetId(null);
                    }}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  >
                    {resolutionOptions.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* FPS & Subtitles */}
              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">フレームレート</span>
                  <select
                    aria-label="書き出しフレームレート"
                    value={videoFps}
                    onChange={(e) => {
                      setVideoFps(Number(e.target.value));
                      setActiveDeliverPresetId(null);
                      setActiveSnsPresetId(null);
                    }}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                  >
                    {[24, 25, 30, 60, 120]
                      .concat([24, 25, 30, 60, 120].includes(videoFps) ? [] : [videoFps])
                      .sort((a, b) => a - b)
                      .map((fpsVal) => (
                        <option key={fpsVal} value={fpsVal}>
                          {fpsVal} fps
                        </option>
                      ))}
                  </select>
                </label>

                <label className="flex items-end gap-2 pb-1 text-[11px] text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={includeSubtitles}
                    onChange={(e) => setIncludeSubtitles(e.target.checked)}
                    className="accent-[var(--accent-focus)]"
                  />
                  <span>字幕を焼き込む / SRT 同梱</span>
                </label>
              </div>

              {/* Quality & Bitrate */}
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-[var(--text-secondary)]">画質プリセット</span>
                  <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                    推奨 {formatMbps(estimate.recommendedVideoBitrateKbps)} · CRF{" "}
                    {getExportQualityPreset(qualityPreset).defaultCrf}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {EXPORT_QUALITY_PRESETS.map((qp) => (
                    <button
                      key={qp.id}
                      type="button"
                      data-quality-preset={qp.id}
                      aria-pressed={qualityPreset === qp.id}
                      onClick={() => handleSelectQualityPreset(qp.id)}
                      className={`rounded-[3px] border py-1 text-[11px] font-medium ${
                        qualityPreset === qp.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {qp.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                    <span>目標ビットレート (kbps)</span>
                    <input
                      type="number"
                      aria-label="目標ビットレート"
                      min={500}
                      max={150000}
                      step={500}
                      placeholder={String(estimate.recommendedVideoBitrateKbps)}
                      value={customBitrateKbps ?? ""}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        setCustomBitrateKbps(raw ? Number(raw) : null);
                      }}
                      className="w-[88px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                  <span className="tabular-nums text-[10px] text-[var(--text-secondary)]">
                    適用中: {formatMbps(estimate.effectiveVideoBitrateKbps)}
                  </span>
                </div>
              </div>

              {/* Export range: Full vs I/O range */}
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-[var(--text-secondary)]">書き出し範囲</span>
                  <span className="font-timecode text-[10px] text-[var(--text-primary)]">
                    {formatTimecode(estimate.rangeStartMs, videoFps)} 〜{" "}
                    {formatTimecode(estimate.rangeEndMs, videoFps)} (
                    {estimate.effectiveDurationSec.toFixed(1)}秒)
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    data-export-range="full"
                    aria-pressed={rangeMode === "full"}
                    onClick={() => setRangeMode("full")}
                    className={`rounded-[3px] border py-1 text-[11px] font-medium ${
                      rangeMode === "full"
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    タイムライン全体
                  </button>
                  <button
                    type="button"
                    data-export-range="io_range"
                    aria-pressed={rangeMode === "io_range"}
                    onClick={() => setRangeMode("io_range")}
                    className={`rounded-[3px] border py-1 text-[11px] font-medium ${
                      rangeMode === "io_range"
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    I/O 範囲のみ
                  </button>
                </div>
                {rangeMode === "io_range" && (
                  <div className="grid grid-cols-2 gap-2 pt-0.5">
                    <label className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                      <span className="text-[var(--text-secondary)]">開始 In (秒)</span>
                      <input
                        type="number"
                        aria-label="書き出し開始秒"
                        min={0}
                        step={0.5}
                        value={inPointSec}
                        onChange={(e) => setInPointSec(Math.max(0, Number(e.target.value)))}
                        className="w-[64px] bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                      <span className="text-[var(--text-secondary)]">終了 Out (秒)</span>
                      <input
                        type="number"
                        aria-label="書き出し終了秒"
                        min={0}
                        step={0.5}
                        value={outPointSec}
                        onChange={(e) => setOutPointSec(Math.max(0, Number(e.target.value)))}
                        className="w-[64px] bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Audio mix, Loudness & Sample Rate */}
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
                <div className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    オーディオミックスプリセット
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {(["full_mix", "music_only", "voice_only"] as AudioMixPresetDto[]).map(
                      (preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setMixPreset(preset)}
                          className={`rounded-[3px] border px-1.5 py-1.5 text-[11px] font-medium ${
                            mixPreset === preset
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {audioMixPresetLabel(preset)}
                        </button>
                      ),
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <span className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                      <Volume2 className="h-3 w-3" />
                      ラウドネス基準
                    </span>
                    <div className="grid grid-cols-3 gap-1">
                      {LOUDNESS_TARGET_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          data-loudness-target={opt.id}
                          aria-pressed={loudnessTarget === opt.id}
                          onClick={() => setLoudnessTarget(opt.id)}
                          className={`rounded-[3px] border py-1 text-[10px] font-medium ${
                            loudnessTarget === opt.id
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {opt.shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      音声サンプルレート
                    </span>
                    <select
                      aria-label="書き出し音声サンプルレート"
                      value={audioSampleRateHz}
                      onChange={(e) =>
                        setAudioSampleRateHz(Number(e.target.value) as AudioSampleRateHz)
                      }
                      className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                    >
                      <option value={44100}>44.1 kHz</option>
                      <option value={48000}>48 kHz</option>
                    </select>
                  </label>
                </div>
              </div>

              {/* Multi-aspect non-destructive batch deliver (Issue #459) */}
              <div className="border-t border-[var(--border-subtle)] pt-2">
                <VideoMultiAspectSection
                  baseFileName={fileName.trim() || studio.project.name || "shitateya_export"}
                  projectWidth={projectVideoWidth}
                  projectHeight={projectVideoHeight}
                  disabled={isExportRunning}
                  onExportVariants={handleRunMultiAspectBatchExport}
                />
              </div>
            </div>
          )}

          {/* Export progress bar & cancel control */}
          {displayedProgress && displayedProgress.status !== "idle" && (
            <div
              data-testid="export-progress-panel"
              className="space-y-1.5 rounded-[3px] border border-[var(--accent-focus)]/40 bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {displayedProgress.stageLabel ??
                    (displayedProgress.status === "running"
                      ? "書き出し処理を実行中..."
                      : displayedProgress.status === "completed"
                        ? "書き出し完了"
                        : displayedProgress.status === "cancelled"
                          ? "キャンセル済み"
                          : "エラーが発生しました")}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">
                  {Math.round(Math.max(0, Math.min(100, displayedProgress.percent)))}%
                  {displayedProgress.etaSeconds != null && displayedProgress.status === "running"
                    ? ` · 残り約 ${Math.max(1, Math.round(displayedProgress.etaSeconds))} 秒`
                    : ""}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="書き出し進行状況"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.max(0, Math.min(100, displayedProgress.percent)))}
                className="h-2 w-full overflow-hidden rounded-[2px] bg-[var(--bg-canvas)]"
              >
                <div
                  className={`h-full transition-all ${
                    displayedProgress.status === "error"
                      ? "bg-[var(--status-danger)]"
                      : displayedProgress.status === "cancelled"
                        ? "bg-[var(--status-warn)]"
                        : displayedProgress.status === "completed"
                          ? "bg-[var(--status-ok)]"
                          : "bg-[var(--accent-focus)]"
                  }`}
                  style={{
                    width: `${Math.max(0, Math.min(100, displayedProgress.percent))}%`,
                  }}
                />
              </div>
              {displayedProgress.errorMessage && !activeExportDiagnostic && (
                <p className="whitespace-pre-wrap break-words text-[10px] text-[var(--btn-danger-fg)]">
                  {displayedProgress.errorMessage}
                </p>
              )}
              {displayedProgress.status === "running" && (
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    data-testid="export-progress-cancel"
                    onClick={handleCancelRunningExport}
                    className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                  >
                    書き出しを中止
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Actionable Photo Export Diagnostic Card */}
          {activeExportDiagnostic && target !== "qc" && (
            <div
              role="alert"
              data-testid="export-error-diagnostic"
              data-diagnostic-category={activeExportDiagnostic.category}
              className="space-y-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-3 text-[11px] text-[var(--text-primary)]"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-danger)]" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0 text-[10px] font-semibold text-[var(--btn-danger-fg)]">
                      {photoErrorCategoryLabel(activeExportDiagnostic.category)}
                    </span>
                    <span className="font-semibold text-[var(--btn-danger-fg)]">
                      {activeExportDiagnostic.title}
                    </span>
                  </div>
                  <p className="m-0 whitespace-pre-wrap break-words leading-relaxed text-[var(--text-primary)]/95">
                    <strong className="font-semibold text-[var(--btn-danger-fg)]">原因: </strong>
                    {activeExportDiagnostic.reason}
                  </p>
                  <p className="m-0 whitespace-pre-wrap break-words leading-relaxed text-[var(--text-secondary)]">
                    <strong className="font-semibold text-[var(--accent-focus)]">直し方: </strong>
                    {activeExportDiagnostic.remediation}
                  </p>
                </div>
              </div>
              {activeExportDiagnostic.canRetry && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="export-retry-btn"
                    disabled={isExportRunning}
                    onClick={() => void handleRunExport()}
                    className="border border-transparent inline-flex h-[24px] items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>再試行</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {stagedNotice && target !== "queue" && target !== "qc" && (
            <div
              data-testid="export-staged-notice"
              className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--status-ok)]/50 bg-[var(--status-ok)]/10 px-2.5 py-1.5 text-[11px] text-[var(--status-ok)]"
            >
              <span className="truncate">{stagedNotice}</span>
              <button
                type="button"
                onClick={() => setTarget("queue")}
                className="shrink-0 rounded-[2px] border border-[var(--status-ok)]/50 px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--status-ok)]/20"
              >
                キューを開く
              </button>
            </div>
          )}

          {studio.lastExportSummary && (
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
              前回出力: {studio.lastExportSummary}
            </div>
          )}
        </div>

        {/* Always-visible compact real-time estimated file size & SNS compliance strip */}
        <div
          data-testid="export-estimate-summary"
          className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2"
        >
          {target === "qc" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  納品前 QC 判定
                </span>
                <span
                  data-testid="export-qc-summary-badge"
                  className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    !qcReport || qcReport.overallStatus === "fail"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : qcReport.overallStatus === "warn"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {qcReport
                    ? `${qcReport.overallStatus === "pass" ? "合格" : qcReport.overallStatus === "warn" ? "要確認" : "不合格"} ${qcReport.passRatePct}%`
                    : "未検査"}
                </span>
              </div>
              {qcReport && (
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  ブロッカー {qcReport.blockerCount} / 警告 {qcReport.warningCount} / 通過{" "}
                  {qcReport.passedCount}
                </span>
              )}
            </div>
          ) : target === "queue" ? (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  レンダーキュー合計見積もり
                </span>
                <div className="flex items-baseline gap-2 tabular-nums">
                  <span
                    data-testid="export-estimated-size"
                    className="text-[13px] font-semibold text-[var(--text-primary)]"
                  >
                    {queueTotals.formattedTotalSize}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    計 {queueTotals.totalJobs} 件 · 所要目安{" "}
                    {formatEstimatedRenderDuration(queueTotals.totalEstimatedRenderSeconds)}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] tabular-nums">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                    待機中 {queueTotals.queuedCount}
                  </span>
                  <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[var(--tone-emerald-fg)]">
                    完了 {queueTotals.completedCount}
                  </span>
                  {queueTotals.failedCount > 0 && (
                    <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[var(--btn-danger-fg)]">
                      失敗 {queueTotals.failedCount}
                    </span>
                  )}
                </div>
                <span className="text-[10px] text-[var(--text-muted)]">
                  全体進捗 {queueTotals.overallProgressPct}%
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="whitespace-nowrap text-[11px] font-medium text-[var(--text-secondary)]">
                  推定ファイル容量
                </span>
                <div className="flex flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5 tabular-nums">
                  <span
                    data-testid="export-estimated-size"
                    className="whitespace-nowrap text-[13px] font-semibold text-[var(--text-primary)]"
                  >
                    {target === "video"
                      ? `約 ${deliverEstimate.formattedSize}`
                      : estimate.formattedSize}
                  </span>
                  {target === "video" && (
                    <span
                      data-testid="export-estimated-bitrate"
                      className="whitespace-nowrap text-[10px] text-[var(--text-muted)]"
                    >
                      映像 {deliverEstimate.videoMbps.toFixed(1)} Mbps / 音声{" "}
                      {deliverEstimate.audioKbps} kbps ·{" "}
                      {deliverEstimate.effectiveDurationSec.toFixed(1)}秒
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {target === "video" && (
                  <span
                    data-testid="export-summary-compliance-pill"
                    {...(activeSummaryPlatformId
                      ? { "data-compliance-platform": activeSummaryPlatformId }
                      : {})}
                    data-compliance-status={deliverCompliance.overallStatus}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${deliverComplianceBadgeStyle(deliverCompliance.overallStatus)}`}
                  >
                    <DeliverComplianceIcon status={deliverCompliance.overallStatus} />
                    <span>
                      {complianceTargetPreset.shortLabel}：
                      {deliverCompliance.overallStatus === "ok"
                        ? "適合"
                        : `要確認 ${deliverCompliance.warningCount}件`}
                    </span>
                  </span>
                )}
                {secondaryPlatformChecks.map((check) => (
                  <span
                    key={check.platformId}
                    data-compliance-platform={check.platformId}
                    data-compliance-status={check.status}
                    title={check.reason}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${complianceBadgeStyle(check.status)}`}
                  >
                    <ComplianceIcon status={check.status} />
                    <span>{check.label}</span>
                  </span>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          data-testid="export-modal-footer"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2"
        >
          {target === "qc" ? (
            <>
              <button
                type="button"
                data-testid="export-qc-footer-rerun-btn"
                disabled={isExportRunning}
                onClick={() => setQcRunSignal((n) => n + 1)}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>再検査</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isExportRunning}
                  onClick={() => {
                    if (!isExportRunningRef.current) studio.setExportModalOpen(false);
                  }}
                  className="whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  閉じる
                </button>
                <button
                  type="button"
                  data-testid="export-qc-footer-video-btn"
                  disabled={isExportRunning}
                  onClick={() => setTarget("video")}
                  className="border border-transparent whitespace-nowrap rounded-[3px] bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  動画設定へ
                </button>
              </div>
            </>
          ) : target === "queue" ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {queueTotals.failedCount > 0 && (
                  <button
                    type="button"
                    data-testid="render-queue-retry-failed-btn"
                    disabled={queueRunning}
                    onClick={handleRetryFailedInQueue}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--status-warn)]/60 bg-[var(--status-warn)]/15 px-2.5 py-1 text-[10px] font-semibold text-[var(--status-warn)] hover:bg-[var(--status-warn)]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>失敗分を再実行 ({queueTotals.failedCount})</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="render-queue-clear-completed-btn"
                  disabled={queueRunning || queueTotals.completedCount === 0}
                  onClick={() => renderQueueActions.clearCompleted()}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>完了を消去</span>
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isExportRunning}
                  onClick={() => {
                    if (!isExportRunningRef.current) studio.setExportModalOpen(false);
                  }}
                  className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  閉じる
                </button>
                {queueRunning ? (
                  <button
                    type="button"
                    data-testid="render-queue-cancel-btn"
                    onClick={handleCancelRenderQueue}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-1 text-[11px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                  >
                    <Square className="h-3 w-3" />
                    <span>書き出し中止</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="render-queue-start-btn"
                    disabled={queueTotals.queuedCount === 0}
                    onClick={() => void handleRunRenderQueue()}
                    className="border border-transparent inline-flex items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>すべて書き出し開始</span>
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="export-add-to-queue-btn"
                disabled={isExportRunning}
                onClick={handleAddCurrentSettingsToQueue}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Plus className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>キューへ追加</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isExportRunning}
                  onClick={() => {
                    if (!isExportRunningRef.current) studio.setExportModalOpen(false);
                  }}
                  className="whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  disabled={isExportRunning}
                  onClick={() => void handleRunExport()}
                  className="border border-transparent whitespace-nowrap rounded-[3px] bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {primaryActionLabel}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      <SnsBatchExportModal
        open={snsBatchOpen}
        studio={studio}
        initialFormat={photoFormat === "psd" || photoFormat === "avif" ? "png" : photoFormat}
        initialQuality={photoQuality}
        onClose={() => setSnsBatchOpen(false)}
      />
    </div>
  );
}
