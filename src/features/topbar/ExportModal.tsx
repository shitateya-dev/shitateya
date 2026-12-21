import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type PhotoExportFormatOption,
  PROJECT_ASPECT_PRESETS,
  type ProjectAspectPresetId,
} from "../../app/studioTypes";
import { audioMixPresetLabel, formatTimecode } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type { AudioMixPresetDto, ImageExportFormatDto } from "../../generated/bindings";
import {
  classifyPhotoError,
  formatPhotoDiagnosticSummary,
  type PhotoErrorDiagnostic,
  photoErrorCategoryLabel,
} from "../photo/photoErrorDiagnostics";
import { getPhotoProState, photoProActions, usePhotoProState } from "../photo/photoProStore";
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
  SNS_DELIVERY_PRESETS,
  type SnsDeliveryPresetId,
  type VideoExportFormat,
} from "./exportEstimator";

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
  initialTarget?: "photo" | "video";
  initialSnsPresetId?: SnsDeliveryPresetId | null;
  initialQualityPreset?: ExportQualityPresetId;
  initialVideoFormat?: VideoExportFormat;
  initialRangeMode?: ExportRangeMode;
  ioRangeMs?: { inPointMs: number | null; outPointMs: number | null } | null;
  initialLoudnessTarget?: LoudnessTargetId;
  exportProgress?: ExportProgressState | null;
  exportDiagnostic?: PhotoErrorDiagnostic | null;
  onCancelExport?: () => void;
  onOpenProjectSettings?: () => void;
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
];

const PHOTO_SCALE_OPTIONS = [100, 75, 50, 200] as const;

export async function executePhotoExportAction(
  studio: Pick<StudioStateController, "exportPhotoImage" | "exportPhotoPsd">,
  format: PhotoExportFormatOption,
  safeName: string,
): Promise<boolean> {
  if (format === "psd") {
    const exported = await studio.exportPhotoPsd?.(safeName);
    return Boolean(exported);
  }
  const exported = await studio.exportPhotoImage(format, safeName);
  return Boolean(exported);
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
      return "border-[var(--status-ok)]/40 bg-[var(--status-ok)]/10 text-[var(--status-ok)]";
    case "warn":
      return "border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 text-[var(--status-warn)]";
    case "fail":
      return "border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 text-[var(--status-danger)]";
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

export function ExportModal({
  studio,
  initialPhotoFormat = "png",
  initialTarget,
  initialSnsPresetId = null,
  initialQualityPreset = "sns_standard",
  initialVideoFormat = "mp4_h264",
  initialRangeMode,
  ioRangeMs = null,
  initialLoudnessTarget = "lufs_14",
  exportProgress = null,
  exportDiagnostic,
  onCancelExport,
  onOpenProjectSettings,
}: ExportModalProps) {
  const proState = usePhotoProState();
  const initialSnsSpec = initialSnsPresetId ? getSnsDeliveryPreset(initialSnsPresetId) : null;
  const hasInitialIo =
    ioRangeMs != null &&
    ioRangeMs.inPointMs != null &&
    ioRangeMs.outPointMs != null &&
    ioRangeMs.outPointMs > ioRangeMs.inPointMs;

  const [target, setTarget] = useState<"photo" | "video">(
    initialTarget ?? (studio.workspace === "timeline" ? "video" : "photo"),
  );
  const [photoFormat, setPhotoFormat] = useState<PhotoExportFormatOption>(initialPhotoFormat);
  const [photoScalePercent, setPhotoScalePercent] = useState<number>(100);
  const [photoQuality, setPhotoQuality] = useState<number>(
    getExportQualityPreset(initialQualityPreset).defaultImageQuality,
  );

  const [activeSnsPresetId, setActiveSnsPresetId] = useState<SnsDeliveryPresetId | null>(
    initialSnsPresetId,
  );
  const [videoFormat, setVideoFormat] = useState<VideoExportFormat>(
    initialSnsSpec?.format ?? initialVideoFormat,
  );
  const [videoResolutionId, setVideoResolutionId] = useState<string>(() => {
    if (initialSnsSpec) {
      return initialSnsSpec.width === 3840 ? "uhd_4k" : initialSnsSpec.aspectPresetId;
    }
    return studio.monitorAspectId;
  });
  const [videoFps, setVideoFps] = useState<number>(
    initialSnsSpec?.fps ?? studio.timeline?.fps ?? 30,
  );
  const [qualityPreset, setQualityPreset] = useState<ExportQualityPresetId>(
    initialSnsSpec?.qualityPreset ?? initialQualityPreset,
  );
  const [customBitrateKbps, setCustomBitrateKbps] = useState<number | null>(null);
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
    initialSnsSpec?.loudnessTarget ?? initialLoudnessTarget,
  );
  const [audioSampleRateHz, setAudioSampleRateHz] = useState<AudioSampleRateHz>(
    initialSnsSpec?.audioSampleRateHz ?? 48000,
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
  const cancelRequestedRef = useRef(false);

  useEffect(() => {
    if (!studio.exportModalOpen) return;
    setTarget(initialTarget ?? (studio.workspace === "timeline" ? "video" : "photo"));
    if (!initialSnsPresetId) {
      setVideoResolutionId(studio.monitorAspectId);
      setVideoFps(studio.timeline?.fps ?? 30);
    }
    setMixPreset(studio.timeline?.activeMixPreset ?? "full_mix");
    setFileName(studio.project?.name ?? "shitateya_export");
    setLocalProgress(null);
    setLocalExportDiagnostic(null);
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
    initialSnsPresetId,
    initialTarget,
    ioRangeMs?.inPointMs,
    ioRangeMs?.outPointMs,
    studio.exportModalOpen,
    studio.monitorAspectId,
    studio.project?.name,
    studio.timeline?.activeMixPreset,
    studio.timeline?.fps,
    studio.timeline?.totalDurationMs,
    studio.workspace,
  ]);

  const selectedResolution = useMemo(
    () =>
      VIDEO_RESOLUTION_OPTIONS.find((item) => item.id === videoResolutionId) ??
      VIDEO_RESOLUTION_OPTIONS[1],
    [videoResolutionId],
  );

  const basePhotoWidth = studio.project?.crop?.width ?? studio.project?.canvas.width ?? 1920;
  const basePhotoHeight = studio.project?.crop?.height ?? studio.project?.canvas.height ?? 1080;
  const outputPhotoWidth = Math.max(1, Math.round((basePhotoWidth * photoScalePercent) / 100));
  const outputPhotoHeight = Math.max(1, Math.round((basePhotoHeight * photoScalePercent) / 100));

  const timelineTotalMs = studio.timeline?.totalDurationMs ?? 0;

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

  if (!studio.exportModalOpen || !studio.project) {
    return null;
  }

  const displayedProgress = exportProgress ?? localProgress;
  const activeExportDiagnostic =
    exportDiagnostic !== undefined
      ? exportDiagnostic
      : (localExportDiagnostic ?? (target === "photo" ? proState.exportDiagnostic : null));
  const isExportRunning = busy || displayedProgress?.status === "running";

  const handleApplySnsPreset = (presetId: SnsDeliveryPresetId) => {
    const spec = getSnsDeliveryPreset(presetId);
    setActiveSnsPresetId(presetId);
    setVideoFormat(spec.format);
    setVideoResolutionId(spec.width === 3840 ? "uhd_4k" : spec.aspectPresetId);
    setVideoFps(spec.fps);
    setQualityPreset(spec.qualityPreset);
    setLoudnessTarget(spec.loudnessTarget);
    setAudioSampleRateHz(spec.audioSampleRateHz);
    setCustomBitrateKbps(null);
  };

  const handleSelectQualityPreset = (nextPreset: ExportQualityPresetId) => {
    setQualityPreset(nextPreset);
    setPhotoQuality(getExportQualityPreset(nextPreset).defaultImageQuality);
    setCustomBitrateKbps(null);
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
        const succeeded = await executePhotoExportAction(studio, photoFormat, safeName);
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
          fps: videoFps,
          mixPreset,
          includeSubtitles,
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="書き出し設定"
      data-testid="export-modal"
    >
      <div
        data-testid="export-modal-dialog"
        className="flex max-h-[85vh] w-full max-w-[540px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl"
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
                className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>プロジェクト設定</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => studio.setExportModalOpen(false)}
              aria-label="閉じる"
              className="flex h-6 w-6 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
          {/* Output target switch */}
          <div className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
            <button
              type="button"
              onClick={() => setTarget("photo")}
              className={`flex items-center justify-center gap-1.5 rounded-[2px] py-1.5 text-[11px] font-medium ${
                target === "photo"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              静止画 (Photo)
            </button>
            <button
              type="button"
              onClick={() => setTarget("video")}
              className={`flex items-center justify-center gap-1.5 rounded-[2px] py-1.5 text-[11px] font-medium ${
                target === "video"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Film className="h-3.5 w-3.5" />
              動画 MP4 / WebM (Timeline)
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">出力ファイル名</span>
            <input
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </label>

          {target === "photo" ? (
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
                <div className="grid grid-cols-3 gap-1">
                  {(["png", "jpeg", "webp"] as ImageExportFormatDto[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-export-format={fmt}
                      onClick={() => setPhotoFormat(fmt)}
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
                  <span className="tabular-nums text-[10px] opacity-80">
                    {studio.project.layers.length} レイヤー
                  </span>
                </button>
                {photoFormat === "psd" && (
                  <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                    非表示レイヤー・不透明度・描画モード・統合プレビューを Photoshop 互換の .psd
                    として保持します。
                  </p>
                )}
              </div>

              {(photoFormat === "jpeg" || photoFormat === "webp") && (
                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">圧縮画質</span>
                    <span className="tabular-nums font-medium text-[var(--text-primary)]">
                      {photoQuality}%
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="静止画圧縮画質"
                    min={10}
                    max={100}
                    step={1}
                    value={photoQuality}
                    onChange={(e) => setPhotoQuality(Number(e.target.value))}
                    className="st-range w-full"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              {/* One-click SNS delivery presets */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>SNS 配信プリセット（ワンクリック適用）</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SNS_DELIVERY_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-sns-preset={preset.id}
                      aria-pressed={activeSnsPresetId === preset.id}
                      onClick={() => handleApplySnsPreset(preset.id)}
                      className={`flex flex-col items-start rounded-[3px] border px-2 py-1.5 text-left ${
                        activeSnsPresetId === preset.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span className="text-[11px] font-medium">{preset.shortLabel}</span>
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {preset.description}
                      </span>
                    </button>
                  ))}
                </div>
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
                      setActiveSnsPresetId(null);
                    }}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  >
                    {VIDEO_RESOLUTION_OPTIONS.map((preset) => (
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
                      setActiveSnsPresetId(null);
                    }}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                  >
                    <option value={24}>24 fps</option>
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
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
                <p className="whitespace-pre-wrap break-words text-[10px] text-[var(--status-danger)]">
                  {displayedProgress.errorMessage}
                </p>
              )}
              {displayedProgress.status === "running" && (
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    data-testid="export-progress-cancel"
                    onClick={handleCancelRunningExport}
                    className="rounded-[3px] border border-[var(--status-danger)]/50 bg-[var(--status-danger)]/10 px-2.5 py-0.5 text-[10px] font-medium text-[var(--status-danger)] hover:bg-[var(--status-danger)]/20"
                  >
                    書き出しを中止
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Actionable Photo Export Diagnostic Card */}
          {activeExportDiagnostic && (
            <div
              role="alert"
              data-testid="export-error-diagnostic"
              data-diagnostic-category={activeExportDiagnostic.category}
              className="space-y-2 rounded-[4px] border border-[var(--status-danger)]/80 bg-[#27191b] p-3 text-[11px] text-[var(--text-primary)]"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-danger)]" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-[2px] border border-[var(--status-danger)]/60 bg-[var(--status-danger)]/20 px-1.5 py-0 text-[9px] font-semibold text-[#fecaca]">
                      {photoErrorCategoryLabel(activeExportDiagnostic.category)}
                    </span>
                    <span className="font-semibold text-[#fecaca]">
                      {activeExportDiagnostic.title}
                    </span>
                  </div>
                  <p className="m-0 whitespace-pre-wrap break-words leading-relaxed text-[var(--text-primary)]/95">
                    <strong className="font-semibold text-[#fecaca]">原因: </strong>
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
                    className="inline-flex h-[24px] items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[#111318] hover:brightness-110 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>再試行</span>
                  </button>
                </div>
              )}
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
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              推定ファイル容量
            </span>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span
                data-testid="export-estimated-size"
                className="text-[13px] font-semibold text-[var(--text-primary)]"
              >
                {estimate.formattedSize}
              </span>
              {estimate.isVideo && (
                <span className="text-[10px] text-[var(--text-muted)]">
                  合計 {formatMbps(estimate.totalBitrateKbps)} ·{" "}
                  {estimate.effectiveDurationSec.toFixed(1)}秒
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1">
            {(target === "video"
              ? estimate.platformChecks
              : estimate.platformChecks.filter((c) => c.platformId === "x_post")
            ).map((check) => (
              <span
                key={check.platformId}
                data-compliance-platform={check.platformId}
                data-compliance-status={check.status}
                title={check.reason}
                className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${complianceBadgeStyle(check.status)}`}
              >
                <ComplianceIcon status={check.status} />
                <span>{check.label}</span>
              </span>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div
          data-testid="export-modal-footer"
          className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2"
        >
          <button
            type="button"
            onClick={() => studio.setExportModalOpen(false)}
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={isExportRunning}
            onClick={() => void handleRunExport()}
            className="rounded-[3px] bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[#111318] hover:brightness-110 disabled:opacity-50"
          >
            {primaryActionLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
