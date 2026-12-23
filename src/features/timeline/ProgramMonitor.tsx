import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Film,
  Grid2x2,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Monitor,
  Move,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyColorGradeToImageData, renderTimelineFrameToCanvas } from "../../app/canvasRenderer";
import { resolveMediaUrl } from "../../app/mediaUrl";
import { PROJECT_ASPECT_PRESETS, type ProjectAspectPresetId } from "../../app/studioTypes";
import { audioMixPresetLabel, formatTimecode, frameIndexForTimeMs } from "../../app/timecode";
import { isImeComposingKeyEvent, isStudioBlockingModalOpen } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ClipColorAdjustmentDto,
  ClipTransformDto,
  SubtitleCueDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import { commands as tauriCommands } from "../../generated/bindings";
import { resolveClipActiveLut, useClipLutStore } from "../color/clipLutStore";
import { applyLutToRgbaBuffer, type ParsedLut } from "../color/lutCubeEngine";
import { resolveClipKeyerConfig, useClipKeyerStore } from "../keying/clipKeyerStore";
import { applyKeyerToImageData, type KeyerConfig } from "../keying/keyerMath";
import { recoveryStoreActions } from "../recovery/recoveryStore";
import { FrameReviewAnnotationsPanel } from "../review/FrameReviewAnnotationsPanel";
import { FrameReviewOverlay } from "../review/FrameReviewOverlay";
import {
  type FrameReviewMediaSource,
  type FrameReviewShape,
  type FrameReviewTimelineRate,
  frameIndexFromPlayheadMs,
  isDrawingTool,
  playheadMsFromFrameIndex,
} from "../review/frameReviewEngine";
import {
  frameReviewStoreActions,
  getActiveFrameReviewBucket,
  useFrameReviewStore,
} from "../review/frameReviewStore";
import { useClipMotionTrackingStore } from "../tracking/clipMotionTrackingStore";
import {
  evaluateTrackedPositionWithOverrides,
  type MotionTrackManualOverride,
  normalizeManualOverride,
  type TrackPoint,
} from "../tracking/motionTrackingMath";
import {
  compositeTracksWithScopedAdjustments,
  listAllVideoTrackIds,
  mergeEffectiveAdjustmentClips,
} from "./adjustmentClipPreview";
import { clipKeyerSpecFromDto } from "./advancedEffectsSync";
import {
  applyColorCurvesToImageData,
  type ColorCurvesSpec,
  hasActiveColorCurvesEffect,
} from "./colorCurvesEngine";
import { resolveActiveColorCurvesForFrame, useColorCurvesStore } from "./colorCurvesStore";
import {
  evaluateEffectiveGradeWithNodeGraph,
  summarizeColorNodePipeline,
} from "./colorNodeGraphEngine";
import { resolveClipColorNodeGraph, useColorNodeGraphStore } from "./colorNodeGraphStore";
import { isClipColorAdjustmentModified } from "./colorWheelsModel";
import { useDepthCameraState } from "./depthCameraStore";
import {
  applyFilmLookToImageData,
  type FilmLookSpec,
  hasActiveFilmLookEffect,
} from "./filmLookEngine";
import { resolveActiveFilmLookForFrame, useFilmLookStore } from "./filmLookStore";
import { applyHslQualifierToRgba, type HslQualifierConfig } from "./hslQualifierEngine";
import {
  buildSubtitleOutlineShadow,
  evaluateKaraokeCueState,
  isKaraokeSubtitleConfigActive,
} from "./karaokeSubtitleEngine";
import {
  type KaraokeSubtitleStoreSnapshot,
  resolveKaraokeCueConfig,
  useKaraokeSubtitleStore,
} from "./karaokeSubtitleStore";
import { evaluateClipBlurRadiusAtPlayhead } from "./keyframeCurveMath";
import { MonitorTransformOverlay } from "./MonitorTransformOverlay";
import {
  type MulticamAssignableAsset,
  MulticamSwitcherPanel,
  resolveMulticamAngleSlotFromKey,
} from "./MulticamSwitcherPanel";
import {
  monitorSafeZoneActions,
  resolveEffectiveMonitorSafeGuides,
  useMonitorSafeZoneState,
} from "./monitorSafeZoneStore";
import {
  computeLetterboxedCanvasRect,
  evaluateClipTransformAtPlayhead,
} from "./monitorTransformMath";
import {
  type CompiledMulticamTimelineClip,
  type MulticamAngleIndex,
  type MulticamGroup,
  resolveDefaultAngle,
  switchAngleAtTime,
} from "./multicamEngine";
import {
  collectMulticamSourceAssets,
  computeMulticamTotalDurationMs,
  getMulticamEligibleAssets,
  type MonitorViewMode,
  multicamStoreActions,
  resolveMulticamProjectState,
  resolveMulticamWaveformMsPerBin,
  useMulticamStoreState,
} from "./multicamStore";
import { ParticleMonitorOverlay } from "./ParticleMonitorOverlay";
import { PreviewCacheDiagnosticsPanel } from "./PreviewCacheDiagnosticsPanel";
import { useParticleLayerState } from "./particleStore";
import {
  advancePlayheadMs,
  applyShuttleKey,
  buildTimelineFrameCacheKey,
  buildTimelineFrameUri,
  computeLiveAudioMeters,
  computePreviewFrameThrottleMs,
  createTimelineWebAudioEngine,
  DEFAULT_FRAME_CACHE_CAPACITY,
  DEFAULT_LOOKAHEAD_FRAME_COUNT,
  evaluateTimelineAudioMixAtMs,
  FrameLruCache,
  formatMixerDb,
  formatShuttleRateLabel,
  INITIAL_SHUTTLE_STATE,
  isSubtitleTrackRenderable,
  type PlaybackShuttleState,
  planLookaheadFrameTimesMs,
  quantizePreviewFrameTimeMs,
  resolveVisibleVisualClipsAt,
  SHUTTLE_SPEED_PRESETS,
  type ShuttleSpeedPreset,
  setLiveEngineAudioMeter,
  setShuttleSpeedPreset,
  subscribeShuttleStop,
  type TimelineWebAudioEngine,
  useAudioMixerState,
  useLiveEngineAudioMeter,
} from "./playbackEngine";
import { applyPowerWindowGradeToRgba, type PowerWindowConfig } from "./powerWindowEngine";
import {
  analyzeCacheInvalidation,
  computeVideoSyncCorrection,
  type DualBufferSlot,
  formatPreviewCacheStatusLabel,
  planDualBufferSegmentPlayback,
  previewCacheStoreActions,
  usePreviewCacheDiagnostics,
  usePreviewCachePlan,
} from "./previewCacheStore";
import { useProEditsState } from "./proEditsStore";
import {
  computeProxyCanvasSize,
  computeProxyPreviewMaxWidth,
  getProxyResolutionLabel,
  type PlaybackFpsSnapshot,
  PlaybackFpsTelemetry,
  PROXY_RESOLUTION_OPTIONS,
  type ProxyResolutionMode,
  setProxyPlaybackMode,
  useProxyPlaybackMode,
} from "./proxyPlaybackEngine";
import { SafeZoneOverlay, SafeZoneToolbar } from "./SafeZoneOverlay";
import { executeSourceThreePointEdit, SourceMonitorPanel } from "./SourceMonitorPanel";
import type { SafeZoneGuideModeId } from "./safeZoneGuides";
import type { SourceMonitorDisplayMode } from "./sourceMonitorEngine";
import { sourceMonitorStoreActions, useSourceMonitorStore } from "./sourceMonitorStore";
import { computeSubtitleOverlayLayout } from "./subtitleLayoutParity";
import { TrimPathMonitorOverlay } from "./TrimPathMonitorOverlay";
import { useTrackMatteState } from "./trackMatteStore";
import { useTrimPathState } from "./trimPathStore";

interface PreloadedFrameEntry {
  key: string;
  uri: string;
  timeMs: number;
  revision: number;
  status: "loading" | "ready" | "error";
  image: HTMLImageElement | null;
}

type FrameLoadState = "idle" | "loading" | "ready" | "error";

const MAX_CONCURRENT_FRAME_PRELOADS = 3;
const LIVE_PREVIEW_JPEG_QUALITY = 82;

/**
 * Steady-state `<video>` drift threshold (0.20s) + seek cooldown (400ms).
 * Intentionally looser than the `±100ms` master audio clock sync accuracy goal
 * so WebKitGTK/GStreamer decoders are never hammered by 60Hz `currentTime` writes.
 */
export const VIDEO_PLAYBACK_DRIFT_THRESHOLD_SEC = 0.2;
export const VIDEO_SEEK_COOLDOWN_MS = 400;

export function shouldSuppressLiveFrameFetch(params: {
  readonly isTauriDesktop: boolean;
  readonly segmentVideoActive: boolean;
  readonly activeSegmentHash: string | null;
  readonly failedSegmentHashes: ReadonlySet<string>;
  readonly activeSlotReadyState: number;
  readonly isPlaying: boolean;
}): boolean {
  if (!params.isTauriDesktop || !params.segmentVideoActive || !params.activeSegmentHash) {
    return false;
  }
  if (params.failedSegmentHashes.has(params.activeSegmentHash)) {
    return false;
  }
  // Suppress background frame spam both when HAVE_CURRENT_DATA (>= 2) and during
  // brief transient segment handoffs while playback is actively running.
  return params.activeSlotReadyState >= 2 || params.isPlaying;
}

export function evaluateVideoSlotSeek(params: {
  readonly readyState: number;
  readonly seeking: boolean;
  readonly currentTimeSec: number;
  readonly targetLocalSec: number;
  readonly lastSeekAtMs: number;
  readonly nowMs: number;
  readonly isInitialBind: boolean;
  readonly driftThresholdSec?: number;
  readonly cooldownMs?: number;
}): {
  readonly shouldSeek: boolean;
  readonly deferUntilMetadata: boolean;
  readonly targetSec: number;
} {
  const targetSec = Math.max(0, params.targetLocalSec);
  if (params.readyState < 1) {
    return { shouldSeek: false, deferUntilMetadata: true, targetSec };
  }
  if (params.seeking) {
    return { shouldSeek: false, deferUntilMetadata: false, targetSec };
  }
  const threshold = params.driftThresholdSec ?? VIDEO_PLAYBACK_DRIFT_THRESHOLD_SEC;
  const cooldown = params.cooldownMs ?? VIDEO_SEEK_COOLDOWN_MS;
  if (params.isInitialBind) {
    return { shouldSeek: true, deferUntilMetadata: false, targetSec };
  }
  if (params.nowMs - params.lastSeekAtMs < cooldown) {
    return { shouldSeek: false, deferUntilMetadata: false, targetSec };
  }
  const correction = computeVideoSyncCorrection({
    videoCurrentTimeSec: params.currentTimeSec,
    targetLocalSec: targetSec,
    driftThresholdSec: threshold,
  });
  return { shouldSeek: correction.needsSeek, deferUntilMetadata: false, targetSec };
}

export function shouldAcceptNativeAudioPosition(params: {
  readonly statusMode: string;
  readonly statusIsPlaying: boolean;
  readonly statusGeneration: number;
  readonly expectedGeneration: number | null;
  readonly nowMs: number;
  readonly seekGuardUntilMs: number;
}): boolean {
  if (params.statusMode !== "timeline" || !params.statusIsPlaying) {
    return false;
  }
  if (params.nowMs < params.seekGuardUntilMs) {
    return false;
  }
  if (params.expectedGeneration !== null && params.statusGeneration !== params.expectedGeneration) {
    return false;
  }
  return true;
}

export interface ProgramMonitorProps {
  studio: StudioStateController;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  const safeAlpha = Math.max(0, Math.min(1, alpha));
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  return `rgba(0, 0, 0, ${safeAlpha})`;
}

function buildOutlineTextShadow(colorHex: string, widthPx: number): string | undefined {
  if (widthPx <= 0.1) return undefined;
  const w = Math.min(6, Math.max(0.75, widthPx));
  return [
    `${w}px 0 0 ${colorHex}`,
    `${-w}px 0 0 ${colorHex}`,
    `0 ${w}px 0 ${colorHex}`,
    `0 ${-w}px 0 ${colorHex}`,
    `${w}px ${w}px 0 ${colorHex}`,
    `${-w}px ${w}px 0 ${colorHex}`,
    `${w}px ${-w}px 0 ${colorHex}`,
    `${-w}px ${-w}px 0 ${colorHex}`,
  ].join(", ");
}

function SubtitleOverlay({
  cues,
  playheadMs,
  stageHeight,
  projectId,
  karaokeSnapshot,
  aspectWidth = 1920,
  aspectHeight = 1080,
}: {
  cues: SubtitleCueDto[];
  playheadMs: number;
  stageHeight: number;
  projectId: string | null;
  karaokeSnapshot: KaraokeSubtitleStoreSnapshot;
  aspectWidth?: number;
  aspectHeight?: number;
}) {
  if (cues.length === 0) return null;
  const safeHeight = Math.max(16, stageHeight);
  const stageWidth = safeHeight * (Math.max(1, aspectWidth) / Math.max(1, aspectHeight));

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {cues.map((cue) => {
        const style = cue.style;
        const posClass =
          style.position === "top"
            ? "top-[8%]"
            : style.position === "center"
              ? "top-1/2 -translate-y-1/2"
              : "bottom-[8%]";
        const layout = computeSubtitleOverlayLayout(cue, stageWidth, safeHeight, playheadMs);
        const bgOpacity = style.backgroundOpacity ?? 0;
        const karaokeConfig = resolveKaraokeCueConfig(karaokeSnapshot, projectId, cue.id);
        const karaokeActive = isKaraokeSubtitleConfigActive(karaokeConfig);

        // Preserve unified layout/wrapping/weight/letter-spacing rendering when karaoke mode is off and no preset override is active
        if (!karaokeActive) {
          return (
            <div
              key={cue.id}
              data-testid="program-monitor-subtitle-cue"
              data-cue-id={cue.id}
              data-subtitle-cue-id={cue.id}
              data-subtitle-animation={style.animation}
              data-wrapped-lines={String(layout.lines.length)}
              data-font-weight={String(layout.fontWeight)}
              data-letter-spacing={String(style.letterSpacing ?? 0)}
              data-typewriter-visible-count={
                layout.typewriter.active ? String(layout.typewriter.visibleGraphemes) : undefined
              }
              data-typewriter-total-count={
                layout.typewriter.active ? String(layout.typewriter.totalGraphemes) : undefined
              }
              data-typewriter-visible-text={
                layout.typewriter.active ? layout.typewriter.visibleText : undefined
              }
              data-typewriter-completion-ms={
                layout.typewriter.active ? String(layout.typewriter.completionTimeMs) : undefined
              }
              className={`absolute inset-x-0 flex justify-center ${posClass}`}
              style={{
                opacity: layout.opacity,
                transform: `translate(${layout.offsetXPx.toFixed(1)}px, ${layout.offsetYPx.toFixed(1)}px)`,
              }}
            >
              <span
                data-testid="monitor-subtitle-cue"
                className="max-w-[96%] whitespace-pre text-center"
                style={{
                  fontFamily: layout.fontFamily,
                  fontSize: `${layout.fontSizePx.toFixed(2)}px`,
                  fontWeight: layout.fontWeight,
                  letterSpacing: `${layout.letterSpacingPx.toFixed(2)}px`,
                  lineHeight: 1.32,
                  padding: `${layout.padYPx.toFixed(1)}px ${layout.padXPx.toFixed(1)}px`,
                  borderRadius: `${layout.cornerRadiusPx.toFixed(1)}px`,
                  color: style.colorHex || "#ffffff",
                  textShadow: buildOutlineTextShadow(
                    style.outlineColorHex || "#000000",
                    layout.outlineWidthPx,
                  ),
                  backgroundColor:
                    bgOpacity > 0.01
                      ? hexToRgba(style.backgroundHex || "#000000", bgOpacity)
                      : "transparent",
                }}
              >
                {layout.typewriter.active
                  ? layout.typewriter.lineSlices.map((slice) => (
                      <span key={`${cue.id}-${slice.lineKey}`} className="block">
                        <span data-testid="typewriter-visible-segment">{slice.visibleText}</span>
                        {slice.hiddenText.length > 0 && (
                          <span
                            data-testid="typewriter-hidden-segment"
                            aria-hidden="true"
                            style={{ visibility: "hidden" }}
                          >
                            {slice.hiddenText}
                          </span>
                        )}
                      </span>
                    ))
                  : layout.lines.join("\n")}
              </span>
            </div>
          );
        }

        const evaluation = evaluateKaraokeCueState(cue, playheadMs, karaokeConfig);
        const baseShadow = buildSubtitleOutlineShadow(
          style.outlineColorHex || "#000000",
          layout.outlineWidthPx,
          null,
        );
        const activeTextClean = karaokeConfig.activeHighlightColor.replace("#", "").trim();
        const activeIsDarkInk =
          activeTextClean.length === 6 &&
          0.2126 * Number.parseInt(activeTextClean.slice(0, 2), 16) +
            0.7152 * Number.parseInt(activeTextClean.slice(2, 4), 16) +
            0.0722 * Number.parseInt(activeTextClean.slice(4, 6), 16) <
            70;
        const activeShadow =
          karaokeConfig.karaokeMode !== "sweep" &&
          karaokeConfig.activePillOpacity > 0.5 &&
          activeIsDarkInk
            ? "none"
            : buildSubtitleOutlineShadow(
                style.outlineColorHex || "#000000",
                layout.outlineWidthPx,
                karaokeConfig.activeGlowColor,
              );

        return (
          <div
            key={cue.id}
            data-testid="monitor-karaoke-subtitle"
            data-subtitle-cue-id={cue.id}
            data-karaoke-mode={karaokeConfig.karaokeMode}
            data-karaoke-preset={karaokeConfig.presetId ?? "custom"}
            data-karaoke-active-index={String(evaluation.activeTokenIndex)}
            data-karaoke-progress={evaluation.cueProgress.toFixed(3)}
            className={`absolute inset-x-3 flex justify-center ${posClass}`}
            style={{
              opacity: layout.opacity,
              transform: `translate(${layout.offsetXPx.toFixed(1)}px, ${layout.offsetYPx.toFixed(1)}px)`,
            }}
          >
            <div
              className="inline-flex max-w-full flex-col items-center gap-0.5 px-2.5 py-1 text-center leading-snug"
              style={{
                fontFamily: layout.fontFamily,
                fontSize: `${layout.fontSizePx.toFixed(2)}px`,
                fontWeight: karaokeConfig.fontWeight,
                letterSpacing: `${karaokeConfig.letterSpacingEm}em`,
                backgroundColor:
                  bgOpacity > 0.01
                    ? hexToRgba(style.backgroundHex || "#000000", bgOpacity)
                    : "transparent",
                border: karaokeConfig.boxBorderColor
                  ? `1.5px solid ${karaokeConfig.boxBorderColor}`
                  : undefined,
                borderRadius: `${karaokeConfig.boxBorderRadiusPx}px`,
              }}
            >
              {karaokeConfig.karaokeMode === "off" ? (
                <span
                  className="whitespace-pre-wrap"
                  style={{
                    color: style.colorHex || "#ffffff",
                    textShadow: baseShadow,
                  }}
                >
                  {evaluation.displayText}
                </span>
              ) : karaokeConfig.karaokeMode === "sweep" ? (
                evaluation.lines.map((line) => {
                  const clipRightPct = Math.max(0, Math.min(100, (1 - line.sweepProgress) * 100));
                  return (
                    <span
                      key={line.lineIndex}
                      data-testid="monitor-karaoke-sweep-line"
                      data-sweep-progress={line.sweepProgress.toFixed(3)}
                      className="relative inline-block whitespace-pre"
                    >
                      <span
                        style={{
                          color: style.colorHex || "#ffffff",
                          opacity: karaokeConfig.unreachedOpacity,
                          textShadow: baseShadow,
                        }}
                      >
                        {line.text}
                      </span>
                      <span
                        aria-hidden="true"
                        data-testid="monitor-karaoke-sweep-fill"
                        className="pointer-events-none absolute inset-0"
                        style={{
                          color: karaokeConfig.activeHighlightColor,
                          textShadow: activeShadow,
                          clipPath: `inset(0 ${clipRightPct.toFixed(2)}% 0 0)`,
                        }}
                      >
                        {line.text}
                      </span>
                    </span>
                  );
                })
              ) : (
                evaluation.lines.map((line) => (
                  <span
                    key={line.lineIndex}
                    className="inline-flex flex-wrap items-baseline justify-center"
                  >
                    {line.tokens.map((item) => {
                      const isActive = item.phase === "active";
                      const isPassed = item.phase === "passed";
                      const pillBg =
                        isActive && karaokeConfig.activePillOpacity > 0.01
                          ? hexToRgba(
                              karaokeConfig.activePillColor,
                              karaokeConfig.activePillOpacity,
                            )
                          : "transparent";
                      return (
                        <span
                          key={item.token.index}
                          data-testid="monitor-karaoke-token"
                          data-karaoke-token-index={String(item.token.index)}
                          data-karaoke-phase={item.phase}
                          className="inline-block rounded-[3px] transition-transform duration-75"
                          style={{
                            marginLeft: item.token.leadingSpace ? "0.28em" : undefined,
                            paddingInline:
                              isActive && karaokeConfig.activePillOpacity > 0.01
                                ? `${Math.max(2, Math.round(layout.fontSizePx * 0.14))}px`
                                : undefined,
                            color: isActive
                              ? karaokeConfig.activeHighlightColor
                              : isPassed
                                ? karaokeConfig.passedColor
                                : style.colorHex || "#ffffff",
                            opacity: item.phase === "upcoming" ? karaokeConfig.unreachedOpacity : 1,
                            backgroundColor: pillBg,
                            textShadow: isActive ? activeShadow : baseShadow,
                            transform:
                              isActive && karaokeConfig.activeScale > 1.001
                                ? `scale(${karaokeConfig.activeScale.toFixed(2)})`
                                : undefined,
                          }}
                        >
                          {item.token.text}
                        </span>
                      );
                    })}
                  </span>
                ))
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export async function executeMonitorMulticamCommit(params: {
  readonly studio: StudioStateController;
  readonly clips: readonly CompiledMulticamTimelineClip[];
  readonly trackId: string;
  readonly trackLabel: string;
}): Promise<number> {
  const { studio, clips, trackId, trackLabel } = params;
  if (clips.length === 0) return 0;
  try {
    let placedCount = 0;
    if (studio.commitMulticamClips) {
      placedCount = await studio.commitMulticamClips(clips, { trackId });
    } else {
      await studio.appendMediaClipsToTimeline(
        clips.map((clip) => clip.assetId),
        "append",
        { trackId },
      );
      placedCount = clips.length;
    }
    if (placedCount > 0) {
      recoveryStoreActions.pushToast({
        severity: "success",
        title: "マルチカムをタイムラインへ確定配置",
        message: `${trackLabel} に ${placedCount} クリップを配置しました`,
      });
    }
    return placedCount;
  } catch (err) {
    recoveryStoreActions.pushToast({
      severity: "error",
      title: "マルチカム確定配置に失敗しました",
      message: err instanceof Error ? err.message : "クリップ配置に失敗しました",
      autoDismissMs: null,
    });
    return 0;
  }
}

export function executeMonitorClearPreviewCache<T>(params: {
  readonly frameCache: FrameLruCache<T>;
  readonly inFlightKeys: Set<string>;
  readonly telemetry: PlaybackFpsTelemetry;
  readonly targetFps: number;
}): { readonly clearedEntries: number; readonly telemetrySnapshot: PlaybackFpsSnapshot } {
  const clearedEntries = params.frameCache.size;
  params.frameCache.clear();
  params.inFlightKeys.clear();
  const telemetrySnapshot = params.telemetry.reset(params.targetFps);
  recoveryStoreActions.pushToast({
    severity: "info",
    title: "プレビューキャッシュを消去しました",
    message:
      clearedEntries > 0
        ? `キャッシュ済み ${clearedEntries} フレームを解放し、最新画質で再描画します`
        : "プレビュー用メモリキャッシュを初期化しました",
    autoDismissMs: 2400,
  });
  return { clearedEntries, telemetrySnapshot };
}

export function resolveActivePowerWindowForFrame(
  activeClips: readonly Pick<TimelineClipDto_Serialize, "id">[],
  selectedClipId: string | null,
  powerWindows: Record<string, PowerWindowConfig>,
): PowerWindowConfig | null {
  if (activeClips.length === 0) return null;
  if (selectedClipId && activeClips.some((clip) => clip.id === selectedClipId)) {
    const selectedCfg = powerWindows[selectedClipId];
    if (selectedCfg?.enabled) return selectedCfg;
  }
  for (let i = activeClips.length - 1; i >= 0; i -= 1) {
    const cfg = powerWindows[activeClips[i].id];
    if (cfg?.enabled) return cfg;
  }
  return null;
}

export function applyPowerWindowPostProcessToCanvas(
  canvas: HTMLCanvasElement,
  config: PowerWindowConfig | null | undefined,
): boolean {
  if (!config?.enabled || canvas.width <= 0 || canvas.height <= 0) return false;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyPowerWindowGradeToRgba(imgData.data, canvas.width, canvas.height, config);
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function resolveActiveHslQualifierForFrame(
  activeClips: readonly Pick<TimelineClipDto_Serialize, "id">[],
  selectedClipId: string | null,
  hslQualifiers: Record<string, HslQualifierConfig>,
): HslQualifierConfig | null {
  if (activeClips.length === 0) return null;
  if (selectedClipId && activeClips.some((clip) => clip.id === selectedClipId)) {
    const selectedCfg = hslQualifiers[selectedClipId];
    if (selectedCfg?.enabled) return selectedCfg;
  }
  for (let i = activeClips.length - 1; i >= 0; i -= 1) {
    const cfg = hslQualifiers[activeClips[i].id];
    if (cfg?.enabled) return cfg;
  }
  return null;
}

export function applyHslQualifierPostProcessToCanvas(
  canvas: HTMLCanvasElement,
  config: HslQualifierConfig | null | undefined,
): boolean {
  if (!config?.enabled || canvas.width <= 0 || canvas.height <= 0) return false;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyHslQualifierToRgba(imgData.data, canvas.width, canvas.height, config);
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function applyColorGradePostProcessToCanvas(
  canvas: HTMLCanvasElement,
  adjustment: ClipColorAdjustmentDto | null | undefined,
): boolean {
  if (!adjustment || !isClipColorAdjustmentModified(adjustment)) return false;
  if (canvas.width <= 0 || canvas.height <= 0) return false;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyColorGradeToImageData(imgData, adjustment);
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function applyClipLutPostProcessToCanvas(
  canvas: HTMLCanvasElement,
  activeLut: { readonly lut: ParsedLut; readonly intensity: number } | null | undefined,
): boolean {
  if (!activeLut || activeLut.intensity <= 0 || canvas.width <= 0 || canvas.height <= 0) {
    return false;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const graded = applyLutToRgbaBuffer(imgData.data, activeLut.lut, activeLut.intensity);
    imgData.data.set(graded);
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function applyColorCurvesPostProcessToCanvas(
  canvas: HTMLCanvasElement,
  spec: ColorCurvesSpec | null | undefined,
): boolean {
  if (!hasActiveColorCurvesEffect(spec) || canvas.width <= 0 || canvas.height <= 0) {
    return false;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyColorCurvesToImageData(imgData, spec);
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function applyFilmLookPostProcessToCanvas(
  canvas: HTMLCanvasElement,
  spec: FilmLookSpec | null | undefined,
  frameSeed = 0,
): boolean {
  if (!hasActiveFilmLookEffect(spec) || canvas.width <= 0 || canvas.height <= 0) {
    return false;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyFilmLookToImageData(imgData, spec, frameSeed);
    ctx.putImageData(imgData, 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function ProgramMonitor({ studio }: ProgramMonitorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameImageRef = useRef<HTMLImageElement>(null);
  const powerWindowOverlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dualProgramPaneRef = useRef<HTMLDivElement>(null);
  const frameCacheRef = useRef<FrameLruCache<PreloadedFrameEntry>>(
    new FrameLruCache<PreloadedFrameEntry>(DEFAULT_FRAME_CACHE_CAPACITY),
  );
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const activeFrameKeyRef = useRef<string | null>(null);
  const droppedFramesRef = useRef(0);
  const fpsTelemetryRef = useRef<PlaybackFpsTelemetry>(new PlaybackFpsTelemetry());
  const cacheFeedbackTimerRef = useRef<number | null>(null);
  const audioEngineRef = useRef<TimelineWebAudioEngine | null>(null);
  const videoSlotARef = useRef<HTMLVideoElement | null>(null);
  const videoSlotBRef = useRef<HTMLVideoElement | null>(null);
  const activeVideoSlotRef = useRef<DualBufferSlot>("a");
  const videoSlotHashesRef = useRef<{ a: string | null; b: string | null }>({ a: null, b: null });
  const videoSlotLastSeekMsRef = useRef<{ a: number; b: number }>({ a: 0, b: 0 });
  const videoSlotPendingSeekSecRef = useRef<{ a: number | null; b: number | null }>({
    a: null,
    b: null,
  });
  const [failedSegmentHashes, setFailedSegmentHashes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [videoSlotError, setVideoSlotError] = useState<string | null>(null);
  const [activeSlotReadyState, setActiveSlotReadyState] = useState(0);
  const [activeVideoSlot, setActiveVideoSlot] = useState<DualBufferSlot>("a");
  const [segmentVideoActive, setSegmentVideoActive] = useState(false);
  const [audioPlaybackError, setAudioPlaybackError] = useState<string | null>(null);
  const nativeAudioGenRef = useRef<number | null>(null);
  const nativeAudioSeekGuardUntilRef = useRef<number>(0);
  const nativeAudioLastPlayheadRef = useRef<number>(0);
  const nativeAudioWasPlayingRef = useRef<boolean>(false);
  const nativeAudioClockMsRef = useRef<number | null>(null);
  const nativeAudioProjectKeyRef = useRef<string | null>(null);
  const nativeAudioLastParamsKeyRef = useRef<string | null>(null);

  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 569,
    height: 320,
  });
  const stageHeight = stageSize.height;
  const [directTransformEnabled, setDirectTransformEnabled] = useState(true);
  const [liveTransformPreview, setLiveTransformPreview] = useState<{
    clipId: string;
    transform: ClipTransformDto;
  } | null>(null);
  const [liveSubtitlePreview, setLiveSubtitlePreview] = useState<SubtitleCueDto | null>(null);
  const [debouncedTimeMs, setDebouncedTimeMs] = useState(0);
  const [displayedFrameUri, setDisplayedFrameUri] = useState<string | null>(null);
  const [frameImgError, setFrameImgError] = useState(false);
  const [frameLoadState, setFrameLoadState] = useState<FrameLoadState>("idle");
  const [frameCacheBadge, setFrameCacheBadge] = useState({
    size: 0,
    capacity: DEFAULT_FRAME_CACHE_CAPACITY,
    dropped: 0,
  });
  const [fpsTelemetry, setFpsTelemetry] = useState<PlaybackFpsSnapshot>(() =>
    fpsTelemetryRef.current.getSnapshot(),
  );
  const [cacheClearFeedback, setCacheClearFeedback] = useState(false);
  const [frameRetryNonce, setFrameRetryNonce] = useState(0);
  const [shuttle, setShuttle] = useState<PlaybackShuttleState>(INITIAL_SHUTTLE_STATE);

  const proxyMode = useProxyPlaybackMode();
  const mixerState = useAudioMixerState();
  const liveEngineMeter = useLiveEngineAudioMeter();
  const safeZoneState = useMonitorSafeZoneState();
  const multicamState = useMulticamStoreState();
  const sourceMonitorStore = useSourceMonitorStore();
  const proEditsState = useProEditsState();
  const colorNodeGraphState = useColorNodeGraphStore();
  const clipLutState = useClipLutStore();
  const filmLookState = useFilmLookStore();
  const colorCurvesState = useColorCurvesStore();
  const karaokeSnapshot = useKaraokeSubtitleStore();
  const trimPathState = useTrimPathState();
  const trackMatteState = useTrackMatteState();
  const particleLayerState = useParticleLayerState();
  const depthCameraState = useDepthCameraState();
  const clipKeyerState = useClipKeyerStore();
  const clipMotionTrackingState = useClipMotionTrackingStore();
  const frameReviewStore = useFrameReviewStore();
  const project = studio.project;
  const timeline = studio.timeline;
  const projectId = project?.id ?? null;
  const previewCachePlan = usePreviewCachePlan(projectId);
  const previewCacheDiagnostics = usePreviewCacheDiagnostics(projectId);
  const [cacheDiagnosticsOpen, setCacheDiagnosticsOpen] = useState(false);
  const [cacheReinspectNonce, setCacheReinspectNonce] = useState(0);
  const [liveCacheWaitTiming, setLiveCacheWaitTiming] = useState<{
    baselineWaitMs: number | null;
    latestWaitMs: number | null;
  }>({ baselineWaitMs: null, latestWaitMs: null });
  const [observedSegmentHashes, setObservedSegmentHashes] = useState<
    Readonly<Record<number, string>>
  >({});
  const prevCachePlanRef = useRef<typeof previewCachePlan>(null);
  const prevSourceFingerprintsRef = useRef<Readonly<Record<string, string>>>({});
  const baselineWaitMsRef = useRef<number | null>(null);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const multicamSourceAssets = useMemo(
    () => collectMulticamSourceAssets(studio.mediaAssets, timeline),
    [studio.mediaAssets, timeline],
  );

  const { viewMode: monitorViewMode, group: multicamGroup } = useMemo(
    () =>
      resolveMulticamProjectState(multicamState, projectId, multicamSourceAssets, project?.name),
    [multicamSourceAssets, multicamState, project?.name, projectId],
  );
  const isMulticamMode = monitorViewMode === "multicam";
  const sourceDisplayMode = sourceMonitorStore.displayMode;
  const isSourceOnlyMode = !isMulticamMode && sourceDisplayMode === "source";
  const isDualViewMode = !isMulticamMode && sourceDisplayMode === "dual";
  const isDualCompact = isDualViewMode && studio.viewportWidth < 1600;
  const effectiveMonitorViewMode = isMulticamMode ? "multicam" : sourceDisplayMode;

  const multicamEligibleAssets = useMemo(
    () => getMulticamEligibleAssets(multicamSourceAssets),
    [multicamSourceAssets],
  );

  const multicamAssignableAssets = useMemo<MulticamAssignableAsset[]>(
    () =>
      multicamEligibleAssets.map((asset) => ({
        id: asset.id,
        name: asset.name,
        kind: asset.kind === "image" ? "image" : "video",
        durationMs: asset.durationMs,
      })),
    [multicamEligibleAssets],
  );

  const targetMulticamTrack = useMemo(() => {
    if (!timeline) return null;
    if (studio.selectedTrackId) {
      const selected = timeline.tracks.find(
        (track) => track.id === studio.selectedTrackId && track.kind === "video",
      );
      if (selected) return selected;
    }
    return timeline.tracks.find((track) => track.kind === "video") ?? null;
  }, [studio.selectedTrackId, timeline]);

  const multicamTotalDurationMs = useMemo(
    () => computeMulticamTotalDurationMs(multicamGroup, timeline?.totalDurationMs ?? 0),
    [multicamGroup, timeline?.totalDurationMs],
  );

  const multicamWaveformMsPerBin = useMemo(
    () => resolveMulticamWaveformMsPerBin(multicamGroup),
    [multicamGroup],
  );

  useEffect(() => {
    if (!projectId) return;
    multicamStoreActions.setActiveProject(projectId, multicamSourceAssets, project?.name);
  }, [multicamSourceAssets, project?.name, projectId]);

  useEffect(() => {
    frameReviewStoreActions.setActiveProject(projectId);
  }, [projectId]);

  useEffect(() => {
    if (isMulticamMode || isSourceOnlyMode) {
      if (isDrawingTool(frameReviewStore.activeTool)) {
        frameReviewStoreActions.setActiveTool("select");
      }
      if (frameReviewStore.pendingShape) {
        frameReviewStoreActions.setPendingShape(null, null);
      }
    }
  }, [
    frameReviewStore.activeTool,
    frameReviewStore.pendingShape,
    isMulticamMode,
    isSourceOnlyMode,
  ]);

  const handleSetMonitorViewMode = useCallback(
    (nextMode: MonitorViewMode) => {
      multicamStoreActions.setViewMode(nextMode, projectId, multicamSourceAssets, project?.name);
    },
    [multicamSourceAssets, project?.name, projectId],
  );

  const handleSetDisplayMode = useCallback(
    (nextDisplayMode: SourceMonitorDisplayMode) => {
      if (isMulticamMode) {
        multicamStoreActions.setViewMode("program", projectId, multicamSourceAssets, project?.name);
      }
      sourceMonitorStoreActions.setDisplayMode(nextDisplayMode);
    },
    [isMulticamMode, multicamSourceAssets, project?.name, projectId],
  );

  const handleChangeMulticamGroup = useCallback(
    (nextGroup: MulticamGroup) => {
      multicamStoreActions.setGroup(nextGroup, projectId);
    },
    [projectId],
  );

  const handleAssignMulticamAngleAsset = useCallback(
    (slot: MulticamAngleIndex, assetId: string | null) => {
      const asset = assetId
        ? (multicamEligibleAssets.find((item) => item.id === assetId) ?? null)
        : null;
      multicamStoreActions.assignAngleAsset(
        slot,
        asset,
        multicamSourceAssets,
        projectId,
        project?.name,
      );
    },
    [multicamEligibleAssets, multicamSourceAssets, project?.name, projectId],
  );

  const handleCommitMulticamClips = useCallback(
    async (clips: CompiledMulticamTimelineClip[]) => {
      const trackId = targetMulticamTrack?.id ?? "v1";
      const trackLabel = targetMulticamTrack?.name ?? trackId.toUpperCase();
      await executeMonitorMulticamCommit({
        studio,
        clips,
        trackId,
        trackLabel,
      });
    },
    [studio, targetMulticamTrack],
  );

  const playheadRef = useRef(studio.playheadMs);
  playheadRef.current = studio.playheadMs;
  const shuttleRef = useRef(shuttle);
  shuttleRef.current = shuttle;
  const prevStudioPlayingRef = useRef(studio.isPlaying);

  const effectiveIsPlaying = studio.isPlaying || (shuttle.isPlaying && shuttle.rate !== 0);
  const effectiveRate = studio.isPlaying && shuttle.rate === 0 ? 1 : shuttle.rate;

  const ensureAudioEngine = useCallback((): TimelineWebAudioEngine => {
    if (!audioEngineRef.current) {
      audioEngineRef.current = createTimelineWebAudioEngine({
        onError: (msg) => setAudioPlaybackError(msg),
      });
    }
    return audioEngineRef.current;
  }, []);

  useEffect(() => {
    return () => {
      if (cacheFeedbackTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(cacheFeedbackTimerRef.current);
      }
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;
    };
  }, []);

  // Live playback FPS & frame-drop telemetry sampler (active while playing, muted when paused)
  useEffect(() => {
    const targetFps = Math.max(1, Math.round(timeline?.fps ?? 30));
    if (!effectiveIsPlaying || typeof requestAnimationFrame === "undefined") {
      setFpsTelemetry(fpsTelemetryRef.current.reset(targetFps));
      return;
    }

    let frameId = 0;
    let lastEmitMs = 0;
    setFpsTelemetry(fpsTelemetryRef.current.reset(targetFps));

    const sampleTick = (now: number) => {
      const snapshot = fpsTelemetryRef.current.recordFrameTimestamp(now, targetFps);
      if (now - lastEmitMs >= 180 || snapshot.sampleCount <= 2) {
        lastEmitMs = now;
        setFpsTelemetry(snapshot);
      }
      frameId = requestAnimationFrame(sampleTick);
    };

    frameId = requestAnimationFrame(sampleTick);
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [effectiveIsPlaying, timeline?.fps]);

  const handleSelectProxyMode = useCallback(
    (nextMode: ProxyResolutionMode) => {
      setProxyPlaybackMode(nextMode);
      studio.setPreviewScale(nextMode);
    },
    [studio],
  );

  const handleReinspectPreviewCache = useCallback(() => {
    setFailedSegmentHashes(new Set());
    setVideoSlotError(null);
    frameCacheRef.current.clear();
    setFrameCacheBadge({
      size: 0,
      capacity: frameCacheRef.current.capacity,
      dropped: droppedFramesRef.current,
    });
    setCacheReinspectNonce((n) => n + 1);
  }, []);

  const handleClearPreviewCache = useCallback(() => {
    const targetFps = Math.max(1, Math.round(timeline?.fps ?? 30));
    setFailedSegmentHashes(new Set());
    setVideoSlotError(null);
    droppedFramesRef.current = 0;
    const { telemetrySnapshot } = executeMonitorClearPreviewCache({
      frameCache: frameCacheRef.current,
      inFlightKeys: inFlightKeysRef.current,
      telemetry: fpsTelemetryRef.current,
      targetFps,
    });
    setFpsTelemetry(telemetrySnapshot);
    setFrameCacheBadge({
      size: 0,
      capacity: frameCacheRef.current.capacity,
      dropped: 0,
    });
    setFrameImgError(false);
    setFrameRetryNonce((prev) => prev + 1);
    setCacheClearFeedback(true);
    void studio.cancelPreviewCache?.().then(() => {
      if (projectId) {
        previewCacheStoreActions.clearProject(projectId);
        void studio.preparePreviewCache?.(proxyMode, playheadRef.current);
      }
    });
    if (typeof window !== "undefined") {
      if (cacheFeedbackTimerRef.current !== null) {
        window.clearTimeout(cacheFeedbackTimerRef.current);
      }
      cacheFeedbackTimerRef.current = window.setTimeout(() => {
        setCacheClearFeedback(false);
        cacheFeedbackTimerRef.current = null;
      }, 1800);
    }
  }, [projectId, proxyMode, studio, timeline?.fps]);

  const commitShuttleState = useCallback(
    (next: PlaybackShuttleState) => {
      if (next.isPlaying && next.rate > 0) {
        void ensureAudioEngine().resume();
      }
      setShuttle(next);
      if (next.isPlaying && next.rate === 1) {
        studio.setIsPlaying(true);
      } else {
        studio.setIsPlaying(false);
      }
    },
    [ensureAudioEngine, studio],
  );

  // Sync external play/pause state transitions (e.g. end-of-timeline stop or ruler scrub)
  useEffect(() => {
    const wasPlaying = prevStudioPlayingRef.current;
    prevStudioPlayingRef.current = studio.isPlaying;
    if (!wasPlaying && studio.isPlaying) {
      setShuttle((prev) => ({
        ...prev,
        isPlaying: true,
        rate: 1,
        preferredForwardRate: 1,
      }));
    } else if (wasPlaying && !studio.isPlaying) {
      setShuttle((prev) => (prev.rate === 1 ? { ...prev, isPlaying: false, rate: 0 } : prev));
    }
  }, [studio.isPlaying]);

  // Immediately stop custom shuttle rates when timeline ruler scrubbing starts
  useEffect(() => {
    return subscribeShuttleStop(() => {
      setShuttle((prev) => ({ ...prev, isPlaying: false, rate: 0 }));
    });
  }, []);

  // J / K / L shuttle & Space toggle shortcuts (capture phase so shuttle overrides 1x-only Space)
  const effectiveStudioMode = studio.activeStudioMode ?? studio.workspace;
  useEffect(() => {
    if (typeof window === "undefined" || effectiveStudioMode !== "timeline") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposingKeyEvent(event)) return;
      if (isStudioBlockingModalOpen(studio)) return;
      if (isEditableKeyboardTarget(event.target)) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('[data-testid="frame-review-panel"]')
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const sourceVisible = !isMulticamMode && (isSourceOnlyMode || isDualViewMode);
      const sourceActiveForKeys =
        !isMulticamMode &&
        (isSourceOnlyMode || (isDualViewMode && sourceMonitorStore.sourceFocused));

      if (sourceVisible && (event.key === "F9" || event.key === "F10")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void executeSourceThreePointEdit({
          studio,
          mode: event.key === "F9" ? "insert" : "overwrite",
          sourceState: sourceMonitorStore.source,
          targetTrackId: studio.selectedTrackId,
        });
        return;
      }

      const key = event.key.toLowerCase();
      if (sourceActiveForKeys && !event.shiftKey && (key === "i" || key === "o")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (key === "i") {
          sourceMonitorStoreActions.markIn();
        } else {
          sourceMonitorStoreActions.markOut();
        }
        return;
      }

      if (sourceActiveForKeys && event.code === "Space") {
        event.preventDefault();
        event.stopImmediatePropagation();
        sourceMonitorStoreActions.togglePlaying();
        return;
      }

      if (key === "j" || key === "k" || key === "l") {
        event.preventDefault();
        event.stopImmediatePropagation();
        const next = applyShuttleKey(shuttleRef.current, key);
        commitShuttleState(next);
        return;
      }

      if (event.code === "Space") {
        event.preventDefault();
        event.stopImmediatePropagation();
        const current = shuttleRef.current;
        const normalized: PlaybackShuttleState =
          studio.isPlaying && !current.isPlaying
            ? { ...current, isPlaying: true, rate: 1 }
            : current;
        const next = applyShuttleKey(normalized, "space");
        commitShuttleState(next);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    commitShuttleState,
    effectiveStudioMode,
    isDualViewMode,
    isMulticamMode,
    isSourceOnlyMode,
    sourceMonitorStore.source,
    sourceMonitorStore.sourceFocused,
    studio,
  ]);

  // Live 1-4 multicam angle cut shortcuts while Multicam view mode is active
  useEffect(() => {
    if (typeof window === "undefined" || !isMulticamMode || effectiveStudioMode !== "timeline") {
      return;
    }
    const onMulticamKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingKeyEvent(event)) return;
      if (isStudioBlockingModalOpen({ exportModalOpen: studio.exportModalOpen })) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableKeyboardTarget(event.target)) return;
      const slot = resolveMulticamAngleSlotFromKey(event.key);
      if (slot === null) return;
      const targetAngle = multicamGroup.angles.find((angle) => angle.index === slot);
      if (!targetAngle) return;
      event.preventDefault();
      const defaultAngleId = resolveDefaultAngle(multicamGroup.angles)?.id;
      const nextCuts = switchAngleAtTime(multicamGroup.cuts, playheadRef.current, targetAngle.id, {
        totalDurationMs: multicamTotalDurationMs,
        defaultAngleId,
      });
      multicamStoreActions.setGroup({ ...multicamGroup, cuts: nextCuts }, projectId);
    };

    window.addEventListener("keydown", onMulticamKeyDown);
    return () => window.removeEventListener("keydown", onMulticamKeyDown);
  }, [
    effectiveStudioMode,
    isMulticamMode,
    multicamGroup,
    multicamTotalDurationMs,
    projectId,
    studio.exportModalOpen,
  ]);

  // High-precision rAF playback loop for custom shuttle rates (0.5x / 2x / reverse -0.5x..-2x)
  useEffect(() => {
    if (!shuttle.isPlaying || shuttle.rate === 0 || shuttle.rate === 1 || !timeline) {
      return;
    }
    const totalMs = timeline.totalDurationMs;
    if (totalMs <= 0) {
      setShuttle((prev) => ({ ...prev, isPlaying: false, rate: 0 }));
      return;
    }

    let frameId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const deltaMs = now - lastTs;
      lastTs = now;
      const stepped = advancePlayheadMs({
        currentMs: playheadRef.current,
        deltaMs,
        rate: shuttle.rate,
        totalDurationMs: totalMs,
        loopPlayback: studio.loopPlayback,
      });
      playheadRef.current = stepped.nextMs;
      studio.setPlayheadMs(stepped.nextMs);
      if (stepped.shouldStop) {
        setShuttle((prev) => ({ ...prev, isPlaying: false, rate: 0 }));
        return;
      }
      frameId = requestAnimationFrame(tick);
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [shuttle.isPlaying, shuttle.rate, studio.loopPlayback, studio.setPlayheadMs, timeline]);

  const handleTogglePlay = () => {
    const normalized: PlaybackShuttleState =
      effectiveIsPlaying && !shuttle.isPlaying ? { ...shuttle, isPlaying: true, rate: 1 } : shuttle;
    commitShuttleState(applyShuttleKey(normalized, "space"));
  };

  const handleSelectSpeedPreset = (preset: ShuttleSpeedPreset) => {
    const baseState: PlaybackShuttleState =
      effectiveIsPlaying && shuttle.rate === 0 ? { ...shuttle, isPlaying: true, rate: 1 } : shuttle;
    commitShuttleState(setShuttleSpeedPreset(baseState, preset));
  };

  const activePreset =
    PROJECT_ASPECT_PRESETS.find((p) => p.id === studio.monitorAspectId) ??
    PROJECT_ASPECT_PRESETS[0];

  const prevAspectDimsRef = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const prev = prevAspectDimsRef.current;
    prevAspectDimsRef.current = { width: activePreset.width, height: activePreset.height };
    if (prev && (prev.width !== activePreset.width || prev.height !== activePreset.height)) {
      monitorSafeZoneActions.syncPresetForAspect(activePreset.width, activePreset.height);
    }
  }, [activePreset.height, activePreset.width]);

  const effectiveActiveSafeGuides = useMemo(
    () =>
      resolveEffectiveMonitorSafeGuides(
        safeZoneState,
        studio.showSafeGuides,
        activePreset.width,
        activePreset.height,
      ),
    [activePreset.height, activePreset.width, safeZoneState, studio.showSafeGuides],
  );
  const hasActiveSafeGuides = effectiveActiveSafeGuides.length > 0;
  const isSafeZoneVisible =
    hasActiveSafeGuides && (safeZoneState.activeGuides.length > 0 ? safeZoneState.visible : true);

  const handleAspectPresetChange = useCallback(
    (nextId: ProjectAspectPresetId) => {
      studio.setMonitorAspectId(nextId);
      const nextPreset = PROJECT_ASPECT_PRESETS.find((p) => p.id === nextId);
      if (nextPreset) {
        monitorSafeZoneActions.syncPresetForAspect(nextPreset.width, nextPreset.height);
      }
    },
    [studio],
  );

  const handleToggleSafeZoneToolbar = useCallback(() => {
    monitorSafeZoneActions.toggleToolbar();
  }, []);

  const handleToggleSafeZoneVisibility = useCallback(() => {
    if (safeZoneState.activeGuides.length === 0 && studio.showSafeGuides) {
      studio.setShowSafeGuides(false);
      return;
    }
    const next = monitorSafeZoneActions.toggleVisible();
    studio.setShowSafeGuides(next.visible && next.activeGuides.length > 0);
  }, [safeZoneState.activeGuides.length, studio]);

  const handleToggleSafeZoneGuide = useCallback(
    (guideId: SafeZoneGuideModeId) => {
      const next = monitorSafeZoneActions.toggleGuide(guideId, effectiveActiveSafeGuides);
      studio.setShowSafeGuides(next.visible && next.activeGuides.length > 0);
    },
    [effectiveActiveSafeGuides, studio],
  );

  const handleSafeZoneOpacityChange = useCallback((nextOpacity: number) => {
    monitorSafeZoneActions.setOpacity(nextOpacity);
  }, []);

  const handleClearSafeZoneGuides = useCallback(() => {
    monitorSafeZoneActions.clearAllGuides();
    studio.setShowSafeGuides(false);
  }, [studio]);

  // Focus program pane when interacting with right side of dual-view
  useEffect(() => {
    if (!isDualViewMode) return;
    const el = dualProgramPaneRef.current;
    if (!el) return;
    const onPointerDown = () => {
      sourceMonitorStoreActions.setSourceFocused(false);
    };
    el.addEventListener("pointerdown", onPointerDown, true);
    return () => el.removeEventListener("pointerdown", onPointerDown, true);
  }, [isDualViewMode]);

  const hasTimeline = Boolean(timeline);

  // Track stage dimensions for proportional subtitle scaling and direct transform overlay math
  useEffect(() => {
    if (!hasTimeline || isMulticamMode || isSourceOnlyMode) return;
    const el = stageRef.current;
    if (!el) return;
    const syncRect = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setStageSize((prev) =>
        Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
          ? prev
          : { width, height },
      );
    };
    const initialRect = el.getBoundingClientRect();
    syncRect(initialRect.width, initialRect.height);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        syncRect(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasTimeline, isMulticamMode, isSourceOnlyMode]);

  const timelineRevision = timeline?.revision ?? 0;
  const timelineTotalDurationMs = timeline?.totalDurationMs ?? 0;

  // Auto-prepare & poll DaVinci-style Smart Render Cache whenever project, revision, scale,
  // or manual re-inspect trigger changes, measuring real build wait times and selective invalidation.
  useEffect(() => {
    if (
      !projectId ||
      timelineTotalDurationMs <= 0 ||
      timelineRevision < 0 ||
      cacheReinspectNonce < 0
    ) {
      return;
    }
    if (!studio.preparePreviewCache || !studio.inspectPreviewCache) return;

    let cancelled = false;
    let pollTimer: number | null = null;
    const runStartMs = typeof performance !== "undefined" ? performance.now() : Date.now();

    const recordCompletedPlan = (completedPlan: NonNullable<typeof previewCachePlan>) => {
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const elapsedMs = Math.max(1, Math.round((nowMs - runStartMs) * 10) / 10);
      if (baselineWaitMsRef.current === null) {
        baselineWaitMsRef.current = elapsedMs;
        setLiveCacheWaitTiming({ baselineWaitMs: elapsedMs, latestWaitMs: null });
      } else {
        setLiveCacheWaitTiming({
          baselineWaitMs: baselineWaitMsRef.current,
          latestWaitMs: elapsedMs,
        });
      }
      prevCachePlanRef.current = completedPlan;
    };

    const recordInvalidationDiff = (nextPlan: NonNullable<typeof previewCachePlan>) => {
      const prevPlan = prevCachePlanRef.current;
      const activeTimeline = timelineRef.current;
      const currentFps = previewCacheStoreActions.getDiagnostics(projectId).sourceFingerprints;
      const prevFps = prevSourceFingerprintsRef.current;
      const changedPaths: string[] = [];
      for (const [srcPath, fp] of Object.entries(currentFps)) {
        if (prevFps[srcPath] !== fp) {
          changedPaths.push(srcPath);
        }
      }
      prevSourceFingerprintsRef.current = currentFps;
      if (!prevPlan || !activeTimeline || prevPlan.projectId !== nextPlan.projectId) return;
      const report = analyzeCacheInvalidation({
        before: prevPlan,
        after: nextPlan,
        timelineAfter: activeTimeline,
        changedSourcePaths: changedPaths,
      });
      previewCacheStoreActions.setDiagnostics(projectId, { lastInvalidation: report });
    };

    const schedulePoll = () => {
      if (cancelled || typeof window === "undefined") return;
      pollTimer = window.setTimeout(async () => {
        if (cancelled) return;
        const latest = await studio.inspectPreviewCache?.(proxyMode);
        if (cancelled || !latest) return;
        if (latest.readyCount < latest.totalCount) {
          schedulePoll();
        } else {
          recordCompletedPlan(latest);
        }
      }, 350);
    };

    void studio.preparePreviewCache(proxyMode, playheadRef.current).then((plan) => {
      if (cancelled || !plan) return;
      recordInvalidationDiff(plan);
      if (plan.readyCount < plan.totalCount) {
        schedulePoll();
      } else {
        recordCompletedPlan(plan);
      }
    });

    return () => {
      cancelled = true;
      if (pollTimer !== null && typeof window !== "undefined") {
        window.clearTimeout(pollTimer);
      }
    };
  }, [
    cacheReinspectNonce,
    projectId,
    proxyMode,
    studio.inspectPreviewCache,
    studio.preparePreviewCache,
    timelineRevision,
    timelineTotalDurationMs,
  ]);

  // Record genuinely observed segment hashes from the active playback slot (never self-comparing whole plans)
  const activePlaybackSegment = useMemo(() => {
    if (!previewCachePlan || previewCachePlan.segments.length === 0) return null;
    const playhead = studio.playheadMs;
    return (
      previewCachePlan.segments.find((s) => playhead >= s.startMs && playhead < s.endMs) ??
      previewCachePlan.segments[previewCachePlan.segments.length - 1] ??
      null
    );
  }, [previewCachePlan, studio.playheadMs]);

  useEffect(() => {
    if (activePlaybackSegment?.state !== "ready") return;
    const boundSlotHash =
      studio.clientMode === "tauri"
        ? videoSlotHashesRef.current[activeVideoSlotRef.current]
        : activePlaybackSegment.hash;
    if (!boundSlotHash) return;
    setObservedSegmentHashes((prev) =>
      prev[activePlaybackSegment.index] === boundSlotHash
        ? prev
        : { ...prev, [activePlaybackSegment.index]: boundSlotHash },
    );
  }, [activePlaybackSegment, studio.clientMode]);

  // Dual-buffered A/B <video> segment playback + continuous A-V sync (drift <= 0.06s < 0.1s)
  const dualBufferPlan = useMemo(
    () =>
      planDualBufferSegmentPlayback({
        plan: previewCachePlan,
        playheadMs: studio.playheadMs,
        isPlaying: effectiveIsPlaying,
        rate: effectiveRate,
        currentActiveSlot: activeVideoSlotRef.current,
        currentSlotHash: videoSlotHashesRef.current[activeVideoSlotRef.current],
        preloadSlotHash: videoSlotHashesRef.current[activeVideoSlotRef.current === "a" ? "b" : "a"],
      }),
    [effectiveIsPlaying, effectiveRate, previewCachePlan, studio.playheadMs],
  );

  useEffect(() => {
    const activeSeg = dualBufferPlan.activeSegment;
    const activeFailed = Boolean(activeSeg && failedSegmentHashes.has(activeSeg.hash));
    const useVideo =
      studio.clientMode === "tauri" && dualBufferPlan.shouldUseVideoPlayback && !activeFailed;
    setSegmentVideoActive(useVideo);

    const slotA = videoSlotARef.current;
    const slotB = videoSlotBRef.current;
    if (!slotA || !slotB) return;

    const activeMediaUrl = activeSeg?.mediaUrl
      ? resolveMediaUrl(activeSeg.mediaUrl, studio.appInfo?.mediaBaseUrl)
      : null;
    if (!useVideo || !activeSeg || !activeMediaUrl) {
      if (!slotA.paused) slotA.pause();
      if (!slotB.paused) slotB.pause();
      setActiveSlotReadyState(0);
      return;
    }

    if (activeVideoSlotRef.current !== dualBufferPlan.activeSlot) {
      activeVideoSlotRef.current = dualBufferPlan.activeSlot;
      setActiveVideoSlot(dualBufferPlan.activeSlot);
    }

    const activeSlot = dualBufferPlan.activeSlot;
    const preloadSlot = dualBufferPlan.preloadSlot;
    const activeEl = activeSlot === "a" ? slotA : slotB;
    const preloadEl = preloadSlot === "a" ? slotA : slotB;
    const nextSeg = dualBufferPlan.nextSegment;
    setActiveSlotReadyState(activeEl.readyState);

    // 1. Bind & sync active slot to native audio clock (or playhead fallback).
    // Never write `currentTime` before `HAVE_METADATA` (`readyState >= 1`) or while `seeking`.
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const masterPlayheadMs =
      nativeAudioClockMsRef.current ??
      audioEngineRef.current?.getMasterClockMs?.() ??
      studio.playheadMs;
    const targetLocalSec = Math.max(0, (masterPlayheadMs - activeSeg.startMs) / 1_000);
    const isNewHash = videoSlotHashesRef.current[activeSlot] !== activeSeg.hash;
    const needsHttpUpgrade =
      activeMediaUrl.startsWith("http://127.0.0.1:") && activeEl.src.startsWith("shitateya-media:");

    if (isNewHash || needsHttpUpgrade) {
      videoSlotHashesRef.current[activeSlot] = activeSeg.hash;
      videoSlotLastSeekMsRef.current[activeSlot] = 0;
      videoSlotPendingSeekSecRef.current[activeSlot] =
        targetLocalSec > 0.04 ? targetLocalSec : null;
      activeEl.src = activeMediaUrl;
    } else {
      const decision = evaluateVideoSlotSeek({
        readyState: activeEl.readyState,
        seeking: activeEl.seeking,
        currentTimeSec: activeEl.currentTime,
        targetLocalSec,
        lastSeekAtMs: videoSlotLastSeekMsRef.current[activeSlot],
        nowMs,
        isInitialBind: false,
      });
      if (decision.deferUntilMetadata) {
        videoSlotPendingSeekSecRef.current[activeSlot] = decision.targetSec;
      } else if (decision.shouldSeek) {
        videoSlotLastSeekMsRef.current[activeSlot] = nowMs;
        videoSlotPendingSeekSecRef.current[activeSlot] = null;
        try {
          activeEl.currentTime = decision.targetSec;
        } catch {
          // Defer cleanly if decoder rejects transient seek.
        }
      }
    }

    const targetRate = Math.max(0.25, Math.min(4, Math.abs(effectiveRate)));
    if (Math.abs(activeEl.playbackRate - targetRate) > 0.01) {
      activeEl.playbackRate = targetRate;
    }
    if (activeEl.paused) {
      void activeEl.play().catch(() => {
        // Live JPEG frame fallback activates automatically if playback errors.
      });
    }

    // 2. Preload k+1 segment on the hidden B/A buffer without forcing seek before metadata.
    if (!preloadEl.paused) {
      preloadEl.pause();
    }
    if (
      nextSeg &&
      nextSeg.state === "ready" &&
      nextSeg.mediaUrl &&
      !failedSegmentHashes.has(nextSeg.hash)
    ) {
      if (videoSlotHashesRef.current[preloadSlot] !== nextSeg.hash) {
        videoSlotHashesRef.current[preloadSlot] = nextSeg.hash;
        videoSlotPendingSeekSecRef.current[preloadSlot] = 0;
        preloadEl.src = resolveMediaUrl(nextSeg.mediaUrl, studio.appInfo?.mediaBaseUrl);
        preloadEl.load();
      }
    }
  }, [
    dualBufferPlan,
    effectiveRate,
    failedSegmentHashes,
    studio.appInfo?.mediaBaseUrl,
    studio.clientMode,
    studio.playheadMs,
  ]);

  const handleVideoSlotMetadataReady = useCallback((slot: DualBufferSlot, el: HTMLVideoElement) => {
    const pending = videoSlotPendingSeekSecRef.current[slot];
    if (pending !== null && el.readyState >= 1 && !el.seeking) {
      videoSlotPendingSeekSecRef.current[slot] = null;
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      videoSlotLastSeekMsRef.current[slot] = nowMs;
      try {
        if (Math.abs(el.currentTime - pending) > 0.05) {
          el.currentTime = pending;
        }
      } catch {
        // Ignore invalid initial seek.
      }
    }
    if (activeVideoSlotRef.current === slot) {
      setActiveSlotReadyState(el.readyState);
    }
  }, []);

  const handleVideoSlotError = useCallback((slot: DualBufferSlot) => {
    const failedHash = videoSlotHashesRef.current[slot];
    if (failedHash) {
      setFailedSegmentHashes((prev) => {
        if (prev.has(failedHash)) return prev;
        const next = new Set(prev);
        next.add(failedHash);
        return next;
      });
    }
    videoSlotHashesRef.current[slot] = null;
    videoSlotPendingSeekSecRef.current[slot] = null;
    setVideoSlotError("キャッシュ動画の再生に失敗したため高速 JPEG フレームへ切り替えました。");
    if (activeVideoSlotRef.current === slot) {
      setActiveSlotReadyState(0);
    }
  }, []);

  // Quantize Tauri still-frame requests at full timeline FPS (no artificial 15fps cap)
  useEffect(() => {
    const fps = timeline?.fps ?? 30;
    const quantized = quantizePreviewFrameTimeMs(
      studio.playheadMs,
      fps,
      effectiveIsPlaying,
      effectiveRate,
    );
    const delayMs = computePreviewFrameThrottleMs(effectiveIsPlaying, effectiveRate, fps);
    if (!effectiveIsPlaying) {
      const timer = window.setTimeout(() => {
        setDebouncedTimeMs(quantized);
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
    setDebouncedTimeMs(quantized);
    return undefined;
  }, [effectiveIsPlaying, effectiveRate, studio.playheadMs, timeline?.fps]);

  const visibleVisualClips = useMemo(() => {
    if (!timeline) return [];
    return resolveVisibleVisualClipsAt(timeline, studio.playheadMs);
  }, [studio.playheadMs, timeline]);

  const activeVideoClips = useMemo(
    () => visibleVisualClips.map((entry) => entry.clip),
    [visibleVisualClips],
  );

  const activeColorClip = useMemo(() => {
    if (activeVideoClips.length === 0) return null;
    if (studio.selectedClipId) {
      const selected = activeVideoClips.find((clip) => clip.id === studio.selectedClipId);
      if (selected) return selected;
    }
    return activeVideoClips[activeVideoClips.length - 1] ?? null;
  }, [activeVideoClips, studio.selectedClipId]);

  const activeColorNodeGraph = useMemo(
    () => resolveClipColorNodeGraph(colorNodeGraphState, project?.id, activeColorClip?.id),
    [activeColorClip?.id, colorNodeGraphState, project?.id],
  );

  const activeColorNodeSummary = useMemo(
    () => summarizeColorNodePipeline(activeColorNodeGraph),
    [activeColorNodeGraph],
  );

  const activeEffectiveColorGrade = useMemo(
    () =>
      activeColorClip
        ? evaluateEffectiveGradeWithNodeGraph(activeColorClip.adjustment, activeColorNodeGraph)
        : null,
    [activeColorClip, activeColorNodeGraph],
  );

  const activeClipLut = useMemo(() => {
    if (!activeColorClip || activeColorNodeSummary.lutBypassed) return null;
    return resolveClipActiveLut(clipLutState, activeColorClip.id);
  }, [activeColorClip, activeColorNodeSummary.lutBypassed, clipLutState]);

  const activeFilmLook = useMemo(() => {
    if (activeColorNodeSummary.lutBypassed) return null;
    return resolveActiveFilmLookForFrame(
      filmLookState,
      project?.id,
      activeVideoClips,
      studio.selectedClipId,
    );
  }, [
    activeColorNodeSummary.lutBypassed,
    activeVideoClips,
    filmLookState,
    project?.id,
    studio.selectedClipId,
  ]);

  const activePowerWindow = useMemo(() => {
    if (activeColorNodeSummary.powerWindowBypassed) return null;
    return resolveActivePowerWindowForFrame(
      activeVideoClips,
      studio.selectedClipId,
      proEditsState.powerWindows,
    );
  }, [
    activeColorNodeSummary.powerWindowBypassed,
    activeVideoClips,
    proEditsState.powerWindows,
    studio.selectedClipId,
  ]);

  const activeHslQualifier = useMemo(() => {
    if (activeColorNodeSummary.hslBypassed) return null;
    return resolveActiveHslQualifierForFrame(
      activeVideoClips,
      studio.selectedClipId,
      proEditsState.hslQualifiers,
    );
  }, [
    activeColorNodeSummary.hslBypassed,
    activeVideoClips,
    proEditsState.hslQualifiers,
    studio.selectedClipId,
  ]);

  const activeColorCurves = useMemo(() => {
    if (activeColorNodeSummary.hslBypassed) return null;
    return resolveActiveColorCurvesForFrame(
      colorCurvesState,
      project?.id,
      activeVideoClips,
      studio.selectedClipId,
    );
  }, [
    activeColorNodeSummary.hslBypassed,
    activeVideoClips,
    colorCurvesState,
    project?.id,
    studio.selectedClipId,
  ]);

  const hasActiveSecondaryGradePostProcess = Boolean(
    activePowerWindow?.enabled ||
      activeHslQualifier?.enabled ||
      hasActiveColorCurvesEffect(activeColorCurves) ||
      activeClipLut ||
      hasActiveFilmLookEffect(activeFilmLook),
  );

  const filmLookFrameSeed = Math.floor(
    studio.playheadMs / Math.max(1, 1000 / Math.max(1, timeline?.fps ?? 30)),
  );

  const activeSubtitleCues = useMemo(() => {
    if (!timeline) return [];
    return timeline.tracks
      .filter(isSubtitleTrackRenderable)
      .flatMap((track) =>
        track.subtitleCues.filter(
          (cue) => studio.playheadMs >= cue.startMs && studio.playheadMs < cue.endMs,
        ),
      );
  }, [studio.playheadMs, timeline]);

  const effectiveSubtitleCues = useMemo(() => {
    if (!liveSubtitlePreview) return activeSubtitleCues;
    return activeSubtitleCues.map((cue) =>
      cue.id === liveSubtitlePreview.id ? liveSubtitlePreview : cue,
    );
  }, [activeSubtitleCues, liveSubtitlePreview]);

  const letterboxedCanvasRect = useMemo(
    () =>
      computeLetterboxedCanvasRect(
        stageSize.width,
        stageSize.height,
        activePreset.width,
        activePreset.height,
      ),
    [activePreset.height, activePreset.width, stageSize.height, stageSize.width],
  );

  const selectedVisualClip = useMemo(() => {
    if (!studio.selectedClipId) return null;
    return activeVideoClips.find((clip) => clip.id === studio.selectedClipId) ?? null;
  }, [activeVideoClips, studio.selectedClipId]);

  const handlePreviewClipTransform = useCallback(
    (next: ClipTransformDto | null) => {
      if (!next || !selectedVisualClip) {
        setLiveTransformPreview(null);
        return;
      }
      setLiveTransformPreview({ clipId: selectedVisualClip.id, transform: next });
    },
    [selectedVisualClip],
  );

  const handleCommitClipTransform = useCallback(
    (next: ClipTransformDto) => {
      void studio.updateSelectedClipTransform?.(next);
      if (selectedVisualClip && studio.upsertClipKeyframe) {
        const localTimeMs = Math.max(0, Math.round(studio.playheadMs - selectedVisualClip.startMs));
        const evaluated = evaluateClipTransformAtPlayhead(selectedVisualClip, studio.playheadMs);
        const keyframePatches: Array<{
          readonly property: "pan_x" | "pan_y" | "zoom" | "rotation";
          readonly active: boolean;
          readonly value: number;
          readonly prev: number;
        }> = [
          {
            property: "pan_x",
            active: evaluated.isKeyframed.panX,
            value: next.panX ?? 0,
            prev: evaluated.panX,
          },
          {
            property: "pan_y",
            active: evaluated.isKeyframed.panY,
            value: next.panY ?? 0,
            prev: evaluated.panY,
          },
          {
            property: "zoom",
            active: evaluated.isKeyframed.zoom,
            value: next.zoom ?? 1,
            prev: evaluated.zoom,
          },
          {
            property: "rotation",
            active: evaluated.isKeyframed.rotationDeg,
            value: next.rotationDeg ?? 0,
            prev: evaluated.rotationDeg,
          },
        ];
        for (const patch of keyframePatches) {
          if (!patch.active || Math.abs(patch.value - patch.prev) < 1e-4) continue;
          const existing = selectedVisualClip.keyframes.find(
            (kf) => kf.property === patch.property && Math.abs(kf.timeMs - localTimeMs) <= 20,
          );
          void studio.upsertClipKeyframe({
            id: existing?.id ?? `kf_${patch.property}_${localTimeMs}`,
            property: patch.property,
            timeMs: localTimeMs,
            value: patch.value,
            easing: existing?.easing ?? "ease_in_out",
          });
        }
      }
    },
    [selectedVisualClip, studio],
  );

  const handlePreviewSubtitleCue = useCallback((next: SubtitleCueDto | null) => {
    setLiveSubtitlePreview(next);
  }, []);

  const handleCommitSubtitleCue = useCallback(
    (next: SubtitleCueDto) => {
      void studio.upsertSubtitleCue?.(next);
    },
    [studio],
  );

  const handleSelectSubtitleCue = useCallback(
    (cueId: string) => {
      studio.setSelectedSubtitleCueId?.(cueId);
    },
    [studio],
  );

  const sourceProjectWidth = project?.canvas.width ?? timeline?.width ?? activePreset.width;
  const maxFrameWidth = computeProxyPreviewMaxWidth(sourceProjectWidth, proxyMode);

  const audioMixEvaluation = useMemo(() => {
    if (!timeline) return null;
    return evaluateTimelineAudioMixAtMs({
      timeline,
      playheadMs: studio.playheadMs,
      mixerState,
    });
  }, [mixerState, studio.playheadMs, timeline]);

  // Real-time unified audio playback sync:
  // In Tauri desktop runtime, output real 48 kHz stereo PCM via the native Rust `cpal`
  // audio engine directly to OS speakers (ALSA/PipeWire / CoreAudio) and NEVER silently
  // fall back to Web Audio when no output device exists.
  // In browser/Vitest mode, use the Web Audio API engine with explicit error reporting.
  useEffect(() => {
    if (!audioMixEvaluation || !timeline) return;

    if (studio.clientMode === "tauri" && project) {
      const projectKey = `${project.id}`;
      const projectChanged = nativeAudioProjectKeyRef.current !== projectKey;
      nativeAudioProjectKeyRef.current = projectKey;
      const shouldPlay = effectiveIsPlaying && effectiveRate > 0;
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();

      if (!shouldPlay) {
        if (nativeAudioWasPlayingRef.current || projectChanged) {
          nativeAudioWasPlayingRef.current = false;
          nativeAudioGenRef.current = null;
          nativeAudioClockMsRef.current = null;
          nativeAudioLastParamsKeyRef.current = null;
          void tauriCommands
            .nativeAudioPause()
            .then(() => {
              setLiveEngineAudioMeter({
                peakLeft: 0,
                peakRight: 0,
                clipping: false,
                revision: timeline.revision,
                active: false,
              });
            })
            .catch(() => undefined);
        }
        return;
      }

      if (!nativeAudioWasPlayingRef.current || projectChanged) {
        nativeAudioWasPlayingRef.current = true;
        nativeAudioLastPlayheadRef.current = studio.playheadMs;
        nativeAudioSeekGuardUntilRef.current = nowMs + 180;
        const volume = mixerState.masterMuted ? 0 : audioMixEvaluation.masterLinearGain;
        nativeAudioLastParamsKeyRef.current = `${timeline.revision}|${timeline.activeMixPreset}|${effectiveRate}|${volume.toFixed(4)}|${mixerState.masterMuted}|${studio.loopPlayback}`;
        void tauriCommands
          .nativeAudioStartTimeline({
            projectId: project.id,
            revision: timeline.revision,
            mixPreset: timeline.activeMixPreset,
            startMs: Math.max(0, Math.round(studio.playheadMs)),
            durationMs: Math.max(1, Math.round(timeline.totalDurationMs)),
            rate: effectiveRate,
            volume,
            muted: mixerState.masterMuted,
            loopPlayback: studio.loopPlayback,
          })
          .then((status) => {
            nativeAudioGenRef.current = status.generation;
            if (!status.deviceAvailable || status.error) {
              setAudioPlaybackError(
                status.error ??
                  status.deviceError ??
                  "音声出力デバイスが利用できないため音声を再生できません。",
              );
              setLiveEngineAudioMeter({
                peakLeft: 0,
                peakRight: 0,
                clipping: false,
                revision: timeline.revision,
                active: false,
              });
            } else {
              setAudioPlaybackError(null);
            }
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            setAudioPlaybackError(`ネイティブ音声出力の開始に失敗しました: ${message}`);
            setLiveEngineAudioMeter({
              peakLeft: 0,
              peakRight: 0,
              clipping: false,
              revision: timeline.revision,
              active: false,
            });
          });
        return;
      }

      // Detect explicit user seek or loop wrap (> 250ms jump relative to last clock sample).
      const expectedClock = nativeAudioClockMsRef.current ?? nativeAudioLastPlayheadRef.current;
      if (Math.abs(studio.playheadMs - expectedClock) > 250) {
        nativeAudioSeekGuardUntilRef.current = nowMs + 220;
        nativeAudioClockMsRef.current = studio.playheadMs;
        void tauriCommands
          .nativeAudioSeek({ positionMs: Math.max(0, Math.round(studio.playheadMs)) })
          .then((status) => {
            nativeAudioGenRef.current = status.generation;
          })
          .catch(() => undefined);
      }
      nativeAudioLastPlayheadRef.current = studio.playheadMs;

      const volume = mixerState.masterMuted ? 0 : audioMixEvaluation.masterLinearGain;
      const paramsKey = `${timeline.revision}|${timeline.activeMixPreset}|${effectiveRate}|${volume.toFixed(4)}|${mixerState.masterMuted}|${studio.loopPlayback}`;
      if (nativeAudioLastParamsKeyRef.current !== paramsKey) {
        nativeAudioLastParamsKeyRef.current = paramsKey;
        void tauriCommands
          .nativeAudioUpdateParams({
            revision: timeline.revision,
            mixPreset: timeline.activeMixPreset,
            rate: effectiveRate,
            volume,
            muted: mixerState.masterMuted,
            loopPlayback: studio.loopPlayback,
          })
          .then((status) => {
            nativeAudioGenRef.current = status.generation;
          })
          .catch(() => undefined);
      }
      return;
    }

    if (!effectiveIsPlaying && !audioEngineRef.current) return;
    const engine = ensureAudioEngine();
    if (effectiveIsPlaying && effectiveRate > 0) {
      void engine.resume();
    }
    engine.sync({
      evaluation: audioMixEvaluation,
      isPlaying: effectiveIsPlaying,
      rate: effectiveRate,
      unifiedSource: null,
    });
  }, [
    audioMixEvaluation,
    effectiveIsPlaying,
    effectiveRate,
    ensureAudioEngine,
    mixerState.masterMuted,
    project,
    studio.clientMode,
    studio.loopPlayback,
    studio.playheadMs,
    timeline,
  ]);

  // Poll real PCM meter & authoritative audio clock while native timeline audio is playing.
  useEffect(() => {
    if (studio.clientMode !== "tauri" || !effectiveIsPlaying || effectiveRate <= 0 || !timeline) {
      return;
    }
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled) return;
      void tauriCommands
        .getNativeAudioStatus()
        .then((status) => {
          if (cancelled) return;
          if (!status.deviceAvailable || status.error) {
            setAudioPlaybackError(
              status.error ??
                status.deviceError ??
                "音声出力デバイスが利用できないため音声を再生できません。",
            );
            setLiveEngineAudioMeter({
              peakLeft: 0,
              peakRight: 0,
              clipping: false,
              revision: timeline.revision,
              active: false,
            });
            nativeAudioClockMsRef.current = null;
            return;
          }
          setAudioPlaybackError(null);
          setLiveEngineAudioMeter({
            peakLeft: status.meter.peakLeft ?? 0,
            peakRight: status.meter.peakRight ?? 0,
            clipping: status.meter.clipping,
            revision: timeline.revision,
            active: status.meter.active && status.isPlaying,
          });
          const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
          if (
            shouldAcceptNativeAudioPosition({
              statusMode: status.mode,
              statusIsPlaying: status.isPlaying,
              statusGeneration: status.generation,
              expectedGeneration: nativeAudioGenRef.current,
              nowMs,
              seekGuardUntilMs: nativeAudioSeekGuardUntilRef.current,
            })
          ) {
            nativeAudioClockMsRef.current = status.positionMs;
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          const message = err instanceof Error ? err.message : String(err);
          setAudioPlaybackError(`ネイティブ音声状態の取得に失敗しました: ${message}`);
          setLiveEngineAudioMeter({
            peakLeft: 0,
            peakRight: 0,
            clipping: false,
            revision: timeline.revision,
            active: false,
          });
        });
    }, 60);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [effectiveIsPlaying, effectiveRate, studio.clientMode, timeline]);

  // Stop native audio cleanly on unmount.
  useEffect(() => {
    if (studio.clientMode !== "tauri") return;
    return () => {
      void tauriCommands.nativeAudioStop().catch(() => undefined);
    };
  }, [studio.clientMode]);

  // The core frame already carries subtitles (same rendering as the export),
  // so a frame is needed whenever video or a subtitle is on screen.
  const hasFrameContent = activeVideoClips.length > 0 || activeSubtitleCues.length > 0;

  const currentFrameKey =
    studio.clientMode === "tauri" && project && timeline && hasFrameContent
      ? buildTimelineFrameCacheKey({
          projectId: project.id,
          revision: timeline.revision,
          timeMs: debouncedTimeMs,
          frameIndex: frameIndexForTimeMs(debouncedTimeMs, timeline.fps),
          maxWidth: maxFrameWidth,
        })
      : null;

  const suppressLiveFrameFetch = shouldSuppressLiveFrameFetch({
    isTauriDesktop: studio.clientMode === "tauri",
    segmentVideoActive,
    activeSegmentHash: dualBufferPlan.activeSegment?.hash ?? null,
    failedSegmentHashes,
    activeSlotReadyState,
    isPlaying: effectiveIsPlaying,
  });

  const tauriFrameUri =
    studio.clientMode === "tauri" && project && timeline && hasFrameContent
      ? `${buildTimelineFrameUri({
          projectId: project.id,
          revision: timeline.revision,
          timeMs: debouncedTimeMs,
          frameIndex: frameIndexForTimeMs(debouncedTimeMs, timeline.fps),
          maxWidth: maxFrameWidth,
          format: "jpeg",
          quality: LIVE_PREVIEW_JPEG_QUALITY,
        })}${frameRetryNonce > 0 ? `&retry=${frameRetryNonce}` : ""}`
      : null;

  // Prune stale revision or stale proxy-resolution frames to keep preview memory bounded
  useEffect(() => {
    if (!project || !timeline) {
      frameCacheRef.current.clear();
      inFlightKeysRef.current.clear();
      return;
    }
    frameCacheRef.current.invalidateStaleRevisions(project.id, timeline.revision);
    const widthSuffix = `:w${Math.max(1, Math.round(maxFrameWidth))}`;
    frameCacheRef.current.prune((key) => !key.endsWith(widthSuffix));
    const stats = frameCacheRef.current.getStats();
    setFrameCacheBadge((prev) =>
      prev.size === stats.size && prev.capacity === stats.capacity
        ? prev
        : {
            size: stats.size,
            capacity: stats.capacity,
            dropped: droppedFramesRef.current,
          },
    );
  }, [maxFrameWidth, project, timeline]);

  // Lookahead ring/LRU frame preloader with double-buffered zero-flicker swap & crossOrigin="anonymous"
  // Completely stopped while Smart Render Cache `<video>` playback is active to prevent CPU/WebKitGTK saturation.
  useEffect(() => {
    if (suppressLiveFrameFetch) {
      return;
    }
    if (!tauriFrameUri || !currentFrameKey || !project || !timeline) {
      activeFrameKeyRef.current = null;
      setDisplayedFrameUri(null);
      setFrameImgError(false);
      setFrameLoadState("idle");
      return;
    }

    if (typeof Image === "undefined") {
      setDisplayedFrameUri(tauriFrameUri);
      setFrameImgError(false);
      setFrameLoadState("ready");
      return;
    }

    const cache = frameCacheRef.current;
    const prevKey = activeFrameKeyRef.current;
    if (prevKey && prevKey !== currentFrameKey && inFlightKeysRef.current.has(prevKey)) {
      droppedFramesRef.current += 1;
      if (effectiveIsPlaying) {
        setFpsTelemetry(fpsTelemetryRef.current.recordExternalDroppedFrames(1));
      }
    }
    activeFrameKeyRef.current = currentFrameKey;

    const syncCacheBadge = () => {
      const stats = cache.getStats();
      setFrameCacheBadge((prev) =>
        prev.size === stats.size &&
        prev.capacity === stats.capacity &&
        prev.dropped === droppedFramesRef.current
          ? prev
          : {
              size: stats.size,
              capacity: stats.capacity,
              dropped: droppedFramesRef.current,
            },
      );
    };

    const requestPreload = (
      key: string,
      uri: string,
      timeMs: number,
      revision: number,
      isCurrentTarget: boolean,
    ) => {
      const existing = cache.peek(key);
      if (existing) {
        if (isCurrentTarget) {
          cache.get(key);
          if (existing.status === "ready") {
            setFrameImgError(false);
            setFrameLoadState("ready");
            setDisplayedFrameUri(existing.uri);
          } else if (existing.status === "error") {
            setFrameImgError(true);
            setFrameLoadState("error");
          } else {
            setFrameLoadState("loading");
          }
          syncCacheBadge();
        }
        return;
      }

      if (!isCurrentTarget && inFlightKeysRef.current.size >= MAX_CONCURRENT_FRAME_PRELOADS) {
        return;
      }

      const img = new Image();
      img.crossOrigin = "anonymous";

      const entry: PreloadedFrameEntry = {
        key,
        uri,
        timeMs,
        revision,
        status: "loading",
        image: img,
      };
      cache.set(key, entry);
      inFlightKeysRef.current.add(key);

      if (isCurrentTarget) {
        setFrameLoadState("loading");
      }

      img.onload = () => {
        inFlightKeysRef.current.delete(key);
        const latest = cache.peek(key);
        if (latest) {
          latest.status = "ready";
        }
        if (activeFrameKeyRef.current === key) {
          setFrameImgError(false);
          setFrameLoadState("ready");
          setDisplayedFrameUri(uri);
        }
        syncCacheBadge();
      };

      img.onerror = () => {
        inFlightKeysRef.current.delete(key);
        const latest = cache.peek(key);
        if (latest) {
          latest.status = "error";
        }
        if (activeFrameKeyRef.current === key) {
          setFrameImgError(true);
          setFrameLoadState("error");
        }
        syncCacheBadge();
      };

      img.src = uri;
      syncCacheBadge();
    };

    // 1. Ensure current frame is resolved immediately (hit or load)
    requestPreload(currentFrameKey, tauriFrameUri, debouncedTimeMs, timeline.revision, true);

    // 2. Preload lookahead ring frames in playback direction
    const plannedTimes = planLookaheadFrameTimesMs({
      currentTimeMs: debouncedTimeMs,
      fps: timeline.fps,
      totalDurationMs: timeline.totalDurationMs,
      isPlaying: effectiveIsPlaying,
      rate: effectiveRate,
      loopPlayback: studio.loopPlayback,
      lookaheadCount: DEFAULT_LOOKAHEAD_FRAME_COUNT,
    });

    for (let i = 1; i < plannedTimes.length; i += 1) {
      const lookTimeMs = plannedTimes[i];
      const lookKey = buildTimelineFrameCacheKey({
        projectId: project.id,
        revision: timeline.revision,
        timeMs: lookTimeMs,
        frameIndex: frameIndexForTimeMs(lookTimeMs, timeline.fps),
        maxWidth: maxFrameWidth,
      });
      const lookUri = buildTimelineFrameUri({
        projectId: project.id,
        revision: timeline.revision,
        timeMs: lookTimeMs,
        frameIndex: frameIndexForTimeMs(lookTimeMs, timeline.fps),
        maxWidth: maxFrameWidth,
        format: "jpeg",
        quality: LIVE_PREVIEW_JPEG_QUALITY,
      });
      requestPreload(lookKey, lookUri, lookTimeMs, timeline.revision, false);
    }
  }, [
    currentFrameKey,
    debouncedTimeMs,
    effectiveIsPlaying,
    effectiveRate,
    maxFrameWidth,
    project,
    studio.loopPlayback,
    suppressLiveFrameFetch,
    tauriFrameUri,
    timeline,
  ]);

  const handleRetryFrameLoad = useCallback(() => {
    if (currentFrameKey) {
      frameCacheRef.current.delete(currentFrameKey);
      inFlightKeysRef.current.delete(currentFrameKey);
    }
    setFrameImgError(false);
    setFrameLoadState("loading");
    setFrameRetryNonce((prev) => prev + 1);
  }, [currentFrameKey]);

  // Never fall back to live `tauriFrameUri` inside JSX while cached `<video>` playback suppresses live frame fetching.
  const visibleFrameUri = suppressLiveFrameFetch
    ? displayedFrameUri
    : (displayedFrameUri ?? tauriFrameUri);
  const useTauriFrameImage = Boolean(tauriFrameUri && visibleFrameUri) && !frameImgError;

  const effectiveAdjustmentClips = useMemo(
    () => mergeEffectiveAdjustmentClips(timeline?.adjustmentClips, proEditsState.adjustmentClips),
    [proEditsState.adjustmentClips, timeline?.adjustmentClips],
  );

  // Browser canvas preview (only when active clips exist; omits subtitles because SubtitleOverlay draws them)
  useEffect(() => {
    if (isMulticamMode || isSourceOnlyMode) return;
    const canvas = canvasRef.current;
    if (!canvas || !timeline || !project || useTauriFrameImage) return;

    const { width: renderW, height: renderH } = computeProxyCanvasSize(
      activePreset.width,
      activePreset.height,
      proxyMode,
    );

    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    if (activeVideoClips.length === 0) {
      ctx.fillStyle = "#0e1013";
      ctx.fillRect(0, 0, renderW, renderH);
      return;
    }

    const timelineWithoutSubtitles = {
      ...timeline,
      tracks: timeline.tracks.map((track) =>
        track.kind === "subtitle"
          ? { ...track, subtitleCues: [] }
          : {
              ...track,
              clips: track.clips.map((clip) => {
                const previewTransform =
                  liveTransformPreview?.clipId === clip.id
                    ? liveTransformPreview.transform
                    : clip.transform;
                return {
                  ...clip,
                  transform: previewTransform,
                  adjustment: evaluateEffectiveGradeWithNodeGraph(
                    clip.adjustment,
                    resolveClipColorNodeGraph(colorNodeGraphState, project?.id, clip.id),
                  ),
                };
              }),
            },
      ),
    };

    const hasRealLoadedImage = activeVideoClips.some((clip) =>
      studio.loadedImages.has(clip.sourcePath),
    );
    const hasRotatedVisualClip = visibleVisualClips.some(({ clip }) => {
      const effectiveClip =
        liveTransformPreview?.clipId === clip.id
          ? { ...clip, transform: liveTransformPreview.transform, keyframes: [] }
          : clip;
      return (
        Math.abs(evaluateClipTransformAtPlayhead(effectiveClip, studio.playheadMs).rotationDeg) >
        0.05
      );
    });

    const resolveKeyerForClip = (clip: TimelineClipDto_Serialize): KeyerConfig | null => {
      const stored = resolveClipKeyerConfig(clipKeyerState, project.id, clip.id);
      if (stored) {
        return stored.enabled ? stored : null;
      }
      if (clip.keyer?.enabled && !clip.keyer.bypassed) {
        return clipKeyerSpecFromDto(clip.keyer);
      }
      return null;
    };

    if (hasRealLoadedImage && !hasRotatedVisualClip) {
      renderTimelineFrameToCanvas(
        canvas,
        timelineWithoutSubtitles,
        studio.playheadMs,
        project,
        studio.loadedImages,
        studio.selectedClipId,
        effectiveAdjustmentClips,
        resolveKeyerForClip,
        trackMatteState.clipMattes,
        {
          camera: depthCameraState.camera,
          clipPlanes: depthCameraState.clipPlanes,
        },
      );
      applyPowerWindowPostProcessToCanvas(canvas, activePowerWindow);
      applyHslQualifierPostProcessToCanvas(canvas, activeHslQualifier);
      applyColorCurvesPostProcessToCanvas(canvas, activeColorCurves);
      applyClipLutPostProcessToCanvas(canvas, activeClipLut);
      applyFilmLookPostProcessToCanvas(canvas, activeFilmLook, filmLookFrameSeed);
      return;
    }

    // Clean studio preview in browser mode (supports loaded images + full pan/zoom/rotation + keyer + track-scoped adjustment clips)
    ctx.fillStyle = "#111419";
    ctx.fillRect(0, 0, renderW, renderH);

    const allVideoTrackIds = listAllVideoTrackIds(timeline);
    const previewScale = renderW / Math.max(1, timeline.width || renderW);

    compositeTracksWithScopedAdjustments(
      canvas,
      visibleVisualClips,
      (targetCtx, { track, clip }) => {
        const effectiveClip =
          liveTransformPreview?.clipId === clip.id
            ? { ...clip, transform: liveTransformPreview.transform, keyframes: [] }
            : clip;
        const tr = { ...evaluateClipTransformAtPlayhead(effectiveClip, studio.playheadMs) };
        const localMs = Math.max(0, studio.playheadMs - clip.startMs);
        const mtSpec = clip.motionTracking;
        const mtStore = clipMotionTrackingState.byClipId[clip.id];
        if (mtSpec?.stabilization?.enabled && !mtSpec.stabilization.bypassed) {
          const appliedZoom = mtSpec.stabilization.appliedZoom ?? 1;
          tr.zoom = Math.max(0.1, Math.min(10, tr.zoom * appliedZoom));
        } else if (mtStore?.stabilizationApplied && mtStore.stabilization.enabled) {
          const appliedZoom = mtStore.lastStabilizationResult?.appliedZoom ?? 1;
          tr.zoom = Math.max(0.1, Math.min(10, tr.zoom * appliedZoom));
        }
        const evaluateTrackPointWithOverrides = (
          srcTrack: NonNullable<
            NonNullable<TimelineClipDto_Serialize["motionTracking"]>["motionTrack"]
          >,
          srcClipId: string,
          localMsEval: number,
        ): TrackPoint | null => {
          const storeEntry = clipMotionTrackingState.byClipId[srcClipId];
          const points: TrackPoint[] = srcTrack.points.map((p) => {
            const conf = p.confidence ?? 1;
            return {
              frameIndex: p.frameIndex,
              timeMs: p.timeMs ?? 0,
              x: p.x ?? 0,
              y: p.y ?? 0,
              centerX: p.centerX ?? 0,
              centerY: p.centerY ?? 0,
              dx: p.dx ?? 0,
              dy: p.dy ?? 0,
              confidence: conf,
              sad: Math.max(0, 1 - conf),
              ncc: conf,
              lost: Boolean(p.lost),
            };
          });
          const overrides: readonly MotionTrackManualOverride[] = storeEntry
            ? storeEntry.manualOverrides
            : (srcTrack.manualOverrides ?? []).map((ov) =>
                normalizeManualOverride({
                  id: ov.id,
                  startMs: ov.startMs ?? 0,
                  endMs: ov.endMs ?? 0,
                  offsetX: ov.offsetX ?? 0,
                  offsetY: ov.offsetY ?? 0,
                  mode: ov.mode === "absolute_offset" ? "absolute_offset" : "relative_offset",
                  keyframes: (ov.keyframes ?? []).map((kf) => ({
                    timeMs: kf.timeMs ?? 0,
                    offsetX: kf.offsetX ?? 0,
                    offsetY: kf.offsetY ?? 0,
                  })),
                  featherMs: ov.featherMs ?? 0,
                  enabled: ov.enabled ?? true,
                  label: ov.label ?? "",
                }),
              );
          return evaluateTrackedPositionWithOverrides(points, overrides, localMsEval);
        };

        const activePin = mtSpec?.pin ?? mtStore?.pin ?? null;
        if (activePin?.sourceClipId) {
          const srcClip = timeline.tracks
            .flatMap((t) => t.clips)
            .find((c) => c.id === activePin.sourceClipId);
          const srcTrack = srcClip?.motionTracking?.motionTrack;
          if (srcClip && srcTrack?.enabled && !srcTrack.bypassed && srcTrack.points.length > 0) {
            const srcLocalMs = Math.max(0, studio.playheadMs - srcClip.startMs);
            const pt = evaluateTrackPointWithOverrides(srcTrack, srcClip.id, srcLocalMs);
            if (pt) {
              const refW = Math.max(16, srcTrack.refWidth || renderW);
              const refH = Math.max(16, srcTrack.refHeight || renderH);
              const dx = (activePin.lockX ? 0 : pt.dx) + (activePin.offsetX ?? 0);
              const dy = (activePin.lockY ? 0 : pt.dy) + (activePin.offsetY ?? 0);
              tr.panX = Math.max(-2, Math.min(2, tr.panX + dx / refW));
              tr.panY = Math.max(-2, Math.min(2, tr.panY + dy / refH));
            }
          }
        }
        const activeMosaicTrack =
          mtSpec?.motionTrack?.enabled &&
          !mtSpec.motionTrack.bypassed &&
          mtSpec.motionTrack.attachment.targetKind === "mosaic_blur" &&
          mtSpec.motionTrack.points.length > 0
            ? mtSpec.motionTrack
            : null;
        const zoom = tr.zoom;
        const panX = tr.panX;
        const panY = tr.panY;
        const rotationRad = (tr.rotationDeg * Math.PI) / 180;
        const drawW = renderW * zoom;
        const drawH = renderH * zoom;
        const centerX = renderW * 0.5 + panX * renderW;
        const centerY = renderH * 0.5 + panY * renderH;
        const halfW = drawW * 0.5;
        const halfH = drawH * 0.5;
        const activeKeyer = resolveKeyerForClip(clip);
        const clipBlurPx = evaluateClipBlurRadiusAtPlayhead(clip, studio.playheadMs) * previewScale;

        const drawClipIntoContext = (clipCtx: CanvasRenderingContext2D) => {
          clipCtx.save();
          clipCtx.globalAlpha = Math.max(0.05, Math.min(1, tr.opacity));
          if (clipBlurPx > 0.05 && "filter" in clipCtx) {
            clipCtx.filter = `blur(${clipBlurPx.toFixed(2)}px)`;
          }
          clipCtx.translate(centerX, centerY);
          if (Math.abs(rotationRad) > 1e-4) {
            clipCtx.rotate(rotationRad);
          }

          const loadedImg = studio.loadedImages.get(clip.sourcePath);
          if (loadedImg?.complete && loadedImg.naturalWidth > 0 && loadedImg.naturalHeight > 0) {
            clipCtx.beginPath();
            clipCtx.rect(-halfW, -halfH, drawW, drawH);
            clipCtx.clip();
            const coverScale = Math.max(
              drawW / loadedImg.naturalWidth,
              drawH / loadedImg.naturalHeight,
            );
            const imgW = loadedImg.naturalWidth * coverScale;
            const imgH = loadedImg.naturalHeight * coverScale;
            clipCtx.drawImage(loadedImg, -imgW * 0.5, -imgH * 0.5, imgW, imgH);
          } else {
            const grad = clipCtx.createLinearGradient(-halfW, -halfH, halfW, halfH);
            const isOverlay = track.id !== "v1";
            grad.addColorStop(0, isOverlay ? "#2a233b" : "#1c2a3a");
            grad.addColorStop(1, isOverlay ? "#1c1829" : "#141a24");
            clipCtx.fillStyle = grad;
            clipCtx.fillRect(-halfW, -halfH, drawW, drawH);

            clipCtx.strokeStyle = clip.id === studio.selectedClipId ? "#4b8df8" : "#3a4150";
            clipCtx.lineWidth = clip.id === studio.selectedClipId ? 2 : 1;
            clipCtx.strokeRect(
              -halfW + 1,
              -halfH + 1,
              Math.max(2, drawW - 2),
              Math.max(2, drawH - 2),
            );

            clipCtx.fillStyle = "#e6e8ec";
            clipCtx.font = `600 ${Math.max(12, Math.round(renderH * 0.045))}px system-ui, sans-serif`;
            clipCtx.textAlign = "center";
            clipCtx.textBaseline = "middle";
            clipCtx.fillText(clip.name, 0, -8, Math.max(32, drawW - 24));

            clipCtx.fillStyle = "#9aa0ad";
            clipCtx.font = `400 ${Math.max(10, Math.round(renderH * 0.03))}px monospace`;
            const meta = `${track.id.toUpperCase()} · ${formatTimecode(studio.playheadMs - clip.startMs, timeline.fps)} · zoom ${(zoom * 100).toFixed(0)}%${Math.abs(tr.rotationDeg) >= 0.5 ? ` · ${tr.rotationDeg.toFixed(0)}°` : ""}`;
            clipCtx.fillText(meta, 0, 16, Math.max(32, drawW - 24));
          }
          clipCtx.restore();
        };

        if ((activeKeyer || activeMosaicTrack) && typeof document !== "undefined") {
          const offscreen = document.createElement("canvas");
          offscreen.width = renderW;
          offscreen.height = renderH;
          const offCtx = offscreen.getContext("2d", { willReadFrequently: true });
          if (offCtx) {
            drawClipIntoContext(offCtx);
            try {
              const imgData = offCtx.getImageData(0, 0, renderW, renderH);
              if (activeKeyer) {
                const { keyed } = applyKeyerToImageData(
                  { width: renderW, height: renderH, data: imgData.data },
                  activeKeyer,
                );
                imgData.data.set(keyed.data);
              }
              if (activeMosaicTrack) {
                const pt = evaluateTrackPointWithOverrides(activeMosaicTrack, clip.id, localMs);
                if (pt) {
                  const refW = Math.max(16, activeMosaicTrack.refWidth || renderW);
                  const refH = Math.max(16, activeMosaicTrack.refHeight || renderH);
                  const sx = renderW / refW;
                  const sy = renderH / refH;
                  const att = activeMosaicTrack.attachment;
                  const cx = (pt.centerX + (att.offsetX ?? 0)) * sx;
                  const cy = (pt.centerY + (att.offsetY ?? 0)) * sy;
                  const bw =
                    (activeMosaicTrack.region.width ?? 64) * (att.scaleMultiplier ?? 1.15) * sx;
                  const bh =
                    (activeMosaicTrack.region.height ?? 64) * (att.scaleMultiplier ?? 1.15) * sy;
                  const x0 = Math.max(0, Math.floor(cx - bw * 0.5));
                  const y0 = Math.max(0, Math.floor(cy - bh * 0.5));
                  const x1 = Math.min(renderW, Math.ceil(cx + bw * 0.5));
                  const y1 = Math.min(renderH, Math.ceil(cy + bh * 0.5));
                  const block = Math.max(
                    2,
                    Math.round((att.mosaicBlockPx ?? 12) * Math.min(sx, sy)),
                  );
                  const buf = imgData.data;
                  for (let by = y0; by < y1; by += block) {
                    const byEnd = Math.min(by + block, y1);
                    for (let bx = x0; bx < x1; bx += block) {
                      const bxEnd = Math.min(bx + block, x1);
                      let sr = 0;
                      let sg = 0;
                      let sb = 0;
                      let sa = 0;
                      let cnt = 0;
                      for (let y = by; y < byEnd; y += 1) {
                        for (let x = bx; x < bxEnd; x += 1) {
                          const idx = (y * renderW + x) * 4;
                          sr += buf[idx];
                          sg += buf[idx + 1];
                          sb += buf[idx + 2];
                          sa += buf[idx + 3];
                          cnt += 1;
                        }
                      }
                      if (cnt > 0) {
                        const r = Math.round(sr / cnt);
                        const g = Math.round(sg / cnt);
                        const b = Math.round(sb / cnt);
                        const a = Math.round(sa / cnt);
                        for (let y = by; y < byEnd; y += 1) {
                          for (let x = bx; x < bxEnd; x += 1) {
                            const idx = (y * renderW + x) * 4;
                            buf[idx] = r;
                            buf[idx + 1] = g;
                            buf[idx + 2] = b;
                            buf[idx + 3] = a;
                          }
                        }
                      }
                    }
                  }
                }
              }
              offCtx.putImageData(imgData, 0, 0);
              targetCtx.drawImage(offscreen, 0, 0);
              return;
            } catch {
              // Fallback to direct composite if tainted
            }
          }
        }
        drawClipIntoContext(targetCtx);
      },
      {
        allVideoTrackIds,
        adjustmentClips: effectiveAdjustmentClips,
        playheadMs: studio.playheadMs,
        previewScale,
      },
    );

    applyColorGradePostProcessToCanvas(canvas, activeEffectiveColorGrade);
    applyPowerWindowPostProcessToCanvas(canvas, activePowerWindow);
    applyHslQualifierPostProcessToCanvas(canvas, activeHslQualifier);
    applyColorCurvesPostProcessToCanvas(canvas, activeColorCurves);
    applyClipLutPostProcessToCanvas(canvas, activeClipLut);
    applyFilmLookPostProcessToCanvas(canvas, activeFilmLook, filmLookFrameSeed);
  }, [
    activeClipLut,
    activeColorCurves,
    activeEffectiveColorGrade,
    activeFilmLook,
    activeHslQualifier,
    activePowerWindow,
    activePreset.height,
    activePreset.width,
    activeVideoClips,
    clipKeyerState,
    clipMotionTrackingState,
    colorNodeGraphState,
    depthCameraState.camera,
    depthCameraState.clipPlanes,
    effectiveAdjustmentClips,
    filmLookFrameSeed,
    isMulticamMode,
    isSourceOnlyMode,
    liveTransformPreview,
    project,
    proxyMode,
    studio.loadedImages,
    studio.playheadMs,
    studio.selectedClipId,
    timeline,
    trackMatteState.clipMattes,
    useTauriFrameImage,
    visibleVisualClips,
  ]);

  // Live secondary color post-processing overlay is only needed when NOT using Rust-rendered
  // Tauri frames (Tauri frames already bake all 6 advanced color effects in Rust for 1:1 MP4 parity).
  useEffect(() => {
    if (
      isMulticamMode ||
      isSourceOnlyMode ||
      useTauriFrameImage ||
      !hasActiveSecondaryGradePostProcess
    ) {
      return;
    }
    const overlayCanvas = powerWindowOverlayCanvasRef.current;
    if (!overlayCanvas || !currentFrameKey || !displayedFrameUri) return;
    const entry = frameCacheRef.current.peek(currentFrameKey);
    const img = entry?.image;
    if (!img?.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;

    const { width: renderW, height: renderH } = computeProxyCanvasSize(
      activePreset.width,
      activePreset.height,
      proxyMode,
    );
    if (overlayCanvas.width !== renderW || overlayCanvas.height !== renderH) {
      overlayCanvas.width = renderW;
      overlayCanvas.height = renderH;
    }
    const ctx = overlayCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.clearRect(0, 0, renderW, renderH);
    const scale = Math.min(renderW / img.naturalWidth, renderH / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (renderW - dw) / 2, (renderH - dh) / 2, dw, dh);
    applyPowerWindowPostProcessToCanvas(overlayCanvas, activePowerWindow);
    applyHslQualifierPostProcessToCanvas(overlayCanvas, activeHslQualifier);
    applyColorCurvesPostProcessToCanvas(overlayCanvas, activeColorCurves);
    applyClipLutPostProcessToCanvas(overlayCanvas, activeClipLut);
    applyFilmLookPostProcessToCanvas(overlayCanvas, activeFilmLook, filmLookFrameSeed);
  }, [
    activeClipLut,
    activeColorCurves,
    activeFilmLook,
    activeHslQualifier,
    activePowerWindow,
    activePreset.height,
    activePreset.width,
    currentFrameKey,
    displayedFrameUri,
    filmLookFrameSeed,
    hasActiveSecondaryGradePostProcess,
    isMulticamMode,
    isSourceOnlyMode,
    proxyMode,
    useTauriFrameImage,
  ]);

  const frameReviewRate = useMemo<FrameReviewTimelineRate>(
    () => ({
      fps: timeline?.fps ?? 30,
      fpsNum: timeline?.fpsNum ?? null,
      fpsDen: timeline?.fpsDen ?? null,
      dropFrameTimecode: timeline?.dropFrameTimecode ?? null,
    }),
    [timeline?.dropFrameTimecode, timeline?.fps, timeline?.fpsDen, timeline?.fpsNum],
  );
  const frameReviewBucket = getActiveFrameReviewBucket(frameReviewStore, projectId);
  const currentReviewFrame = frameIndexFromPlayheadMs(studio.playheadMs, frameReviewRate);
  const isFrameReviewOverlayEnabled =
    frameReviewStore.panelOpen && !isMulticamMode && !isSourceOnlyMode;
  const isFrameReviewDrawingActive =
    isFrameReviewOverlayEnabled && isDrawingTool(frameReviewStore.activeTool);
  const frameReviewLayout: "side" | "bottom" | "overlay" =
    studio.viewportWidth < 768 ? "overlay" : studio.viewportWidth >= 1440 ? "side" : "bottom";

  const handleGetFrameReviewMediaSource = useCallback((): FrameReviewMediaSource => {
    if (segmentVideoActive) {
      const activeVideo = activeVideoSlot === "a" ? videoSlotARef.current : videoSlotBRef.current;
      if (
        activeVideo &&
        activeVideo.readyState >= 2 &&
        activeVideo.videoWidth > 0 &&
        activeVideo.videoHeight > 0
      ) {
        return { kind: "video", element: activeVideo };
      }
    }
    if (
      useTauriFrameImage &&
      frameImageRef.current?.complete &&
      frameImageRef.current.naturalWidth > 0 &&
      frameImageRef.current.naturalHeight > 0
    ) {
      return { kind: "image", element: frameImageRef.current };
    }
    if (canvasRef.current && canvasRef.current.width > 0 && canvasRef.current.height > 0) {
      return { kind: "canvas", element: canvasRef.current };
    }
    return null;
  }, [activeVideoSlot, segmentVideoActive, useTauriFrameImage]);

  const handleCompleteFrameReviewShape = useCallback(
    (shape: FrameReviewShape) => {
      frameReviewStoreActions.setPendingShape(shape, currentReviewFrame);
    },
    [currentReviewFrame],
  );

  const handleSeekToReviewFrame = useCallback(
    (frameIndex: number) => {
      commitShuttleState({ ...shuttleRef.current, isPlaying: false, rate: 0 });
      studio.setPlayheadMs(playheadMsFromFrameIndex(frameIndex, frameReviewRate));
    },
    [commitShuttleState, frameReviewRate, studio],
  );

  if (!timeline) {
    return (
      <section
        aria-label="プログラムモニター"
        data-monitor-state="loading"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
      >
        <div className="flex h-[28px] shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-muted)]">
          <span>プログラムモニター</span>
          <span className="font-timecode text-[10px]">INITIALIZING</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-focus)]" />
          <span className="text-[12px] font-medium text-[var(--text-secondary)]">
            タイムラインを読み込んでいます...
          </span>
        </div>
        <div className="flex h-[36px] shrink-0 items-center justify-between border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-3 font-timecode text-[11px] text-[var(--text-muted)]">
          <span>00:00:00:00 / 00:00:00:00</span>
          <span>待機中</span>
        </div>
      </section>
    );
  }

  // Real-time stereo L/R VU level (uses live mixed PCM peak from Rust engine in Tauri;
  // strictly zeroed when native audio fails or no output device exists so meters never lie).
  const liveMeters = computeLiveAudioMeters({
    timeline,
    mediaAssets: studio.mediaAssets,
    playheadMs: studio.playheadMs,
    isPlaying: effectiveIsPlaying,
    mixerState,
    liveEngineMeter,
    suppressFallbackMeter: studio.clientMode === "tauri" || Boolean(audioPlaybackError),
  });

  const meterLeftPct = mixerState.masterMuted ? 0 : Math.round(liveMeters.master.left * 100);
  const meterRightPct = mixerState.masterMuted ? 0 : Math.round(liveMeters.master.right * 100);
  const activeDuckingCount = audioMixEvaluation?.activeDuckingCount ?? 0;
  const maxDuckingAttenuationDb = audioMixEvaluation?.maxDuckingAttenuationDb ?? 0;
  const isDuckingActive = activeDuckingCount > 0;
  const isInitialFrameLoading =
    studio.clientMode === "tauri" &&
    hasFrameContent &&
    frameLoadState === "loading" &&
    !displayedFrameUri &&
    !frameImgError;

  const isVertical = activePreset.height > activePreset.width;
  const hasAnyClips = timeline.tracks.some(
    (track) => track.clips.length > 0 || track.subtitleCues.length > 0,
  );
  const monitorStageState = frameImgError
    ? "error"
    : !hasAnyClips
      ? "empty"
      : !hasFrameContent
        ? "gap"
        : isInitialFrameLoading
          ? "loading"
          : "ready";

  const mixPresetBadgeText =
    timeline.activeMixPreset !== "full_mix" ? audioMixPresetLabel(timeline.activeMixPreset) : null;

  const audioMeterTooltip = [
    `ステレオマスターレベル (L/R) · ${mixerState.masterMuted ? "MUTE" : formatMixerDb(liveMeters.master.peakDb)}`,
    `ミックス: ${audioMixPresetLabel(timeline.activeMixPreset)}`,
    isDuckingActive ? `ダッキング減衰中: ${formatMixerDb(maxDuckingAttenuationDb)}` : null,
  ]
    .filter(Boolean)
    .join(" / ");

  const smartCacheStatusLabel = formatPreviewCacheStatusLabel(previewCachePlan);
  const isSmartCacheReady = Boolean(
    previewCachePlan &&
      previewCachePlan.totalCount > 0 &&
      previewCachePlan.readyCount >= previewCachePlan.totalCount,
  );

  const telemetryToneClass =
    fpsTelemetry.status === "smooth"
      ? "border-[var(--status-ok)]/40 bg-[var(--status-ok)]/15 text-[var(--status-ok)]"
      : fpsTelemetry.status === "dropping"
        ? "border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15 text-[var(--status-warn)]"
        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]";

  const programStageElement = (
    <div
      className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden ${
        isDualViewMode ? "p-2" : "p-3"
      }`}
    >
      <div
        ref={stageRef}
        data-testid="monitor-stage"
        data-aspect-preset={activePreset.id}
        data-frame-size={`${activePreset.width}x${activePreset.height}`}
        data-power-window-active={activePowerWindow?.enabled ? "true" : "false"}
        data-power-window-mask-overlay={
          activePowerWindow?.enabled && activePowerWindow.showMaskOverlay ? "true" : "false"
        }
        data-hsl-qualifier-active={activeHslQualifier?.enabled ? "true" : "false"}
        data-color-curves-active={hasActiveColorCurvesEffect(activeColorCurves) ? "true" : "false"}
        data-hsl-qualifier-matte-overlay={
          activeHslQualifier?.enabled && activeHslQualifier.showMatteOverlay ? "true" : "false"
        }
        data-color-node-topology={activeColorNodeGraph.topology}
        data-color-node-active-count={String(activeColorNodeSummary.activeCount)}
        data-color-node-bypassed-count={String(activeColorNodeSummary.bypassedCount)}
        className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden border border-[var(--border-default)] bg-[#0c0d10] shadow-md"
        style={{
          aspectRatio: `${activePreset.width} / ${activePreset.height}`,
          height: isVertical ? "100%" : "auto",
          width: isVertical ? "auto" : "100%",
        }}
      >
        {useTauriFrameImage && visibleFrameUri ? (
          <img
            ref={frameImageRef}
            src={visibleFrameUri}
            crossOrigin="anonymous"
            alt="タイムライン実フレームプレビュー"
            onError={() => {
              setFrameImgError(true);
              setFrameLoadState("error");
            }}
            className="block h-full w-full object-contain"
          />
        ) : (
          <canvas
            ref={canvasRef}
            className="block h-full w-full object-contain"
            aria-label="タイムラインプログラム映像"
          />
        )}

        {/* Dual-Buffered A/B Smart Render Cache Video Slots (30fps Seamless Playback) */}
        <video
          ref={videoSlotARef}
          data-testid="monitor-cache-video-a"
          muted
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onLoadedMetadata={(e) => handleVideoSlotMetadataReady("a", e.currentTarget)}
          onCanPlay={(e) => handleVideoSlotMetadataReady("a", e.currentTarget)}
          onError={() => handleVideoSlotError("a")}
          className={`pointer-events-none absolute inset-0 block h-full w-full object-contain ${
            segmentVideoActive && activeVideoSlot === "a" ? "z-[2] opacity-100" : "z-[0] opacity-0"
          }`}
        />
        <video
          ref={videoSlotBRef}
          data-testid="monitor-cache-video-b"
          muted
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onLoadedMetadata={(e) => handleVideoSlotMetadataReady("b", e.currentTarget)}
          onCanPlay={(e) => handleVideoSlotMetadataReady("b", e.currentTarget)}
          onError={() => handleVideoSlotError("b")}
          className={`pointer-events-none absolute inset-0 block h-full w-full object-contain ${
            segmentVideoActive && activeVideoSlot === "b" ? "z-[2] opacity-100" : "z-[0] opacity-0"
          }`}
        />

        {/* Non-Blocking Smart Render Cache Status Pill */}
        {smartCacheStatusLabel && (
          <button
            type="button"
            data-testid="monitor-smart-cache-pill"
            data-cache-ready={isSmartCacheReady ? "true" : "false"}
            data-cache-ready-count={String(previewCachePlan?.readyCount ?? 0)}
            data-cache-total-count={String(previewCachePlan?.totalCount ?? 0)}
            onClick={() => setCacheDiagnosticsOpen(true)}
            title="クリックしてキャッシュ整合・性能比較パネルを開く"
            className={`absolute right-2 top-2 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-timecode text-[10px] shadow-sm backdrop-blur-sm transition-opacity hover:opacity-95 ${
              isSmartCacheReady
                ? "border-[#38bdf8]/45 bg-[#0c1a24]/85 text-[#7dd3fc]"
                : "border-[#f59e0b]/55 bg-[#1f1608]/90 text-[#fcd34d]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                isSmartCacheReady ? "bg-[#38bdf8]" : "animate-pulse bg-[#f59e0b]"
              }`}
            />
            <span className="whitespace-nowrap">{smartCacheStatusLabel}</span>
          </button>
        )}

        {/* Initial Tauri Frame Loading Overlay */}
        {isInitialFrameLoading && (
          <div
            data-testid="monitor-frame-loading"
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#0c0d10]/70 px-4 text-center"
          >
            <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-focus)]" />
            <span className="text-[11px] text-[var(--text-secondary)]">
              実フレームを読み込んでいます...
            </span>
          </div>
        )}

        {/* Non-Blocking Tauri Frame / Video / Audio Diagnostic Banners */}
        {(audioPlaybackError || videoSlotError) && (
          <div
            data-testid="monitor-playback-alert"
            role="alert"
            className="absolute bottom-2 left-2 z-20 flex max-w-[90%] items-center gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)] shadow"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{audioPlaybackError ?? videoSlotError}</span>
          </div>
        )}

        {studio.clientMode === "tauri" && frameImgError && hasFrameContent && (
          <div
            data-testid="monitor-frame-error"
            role="status"
            className="absolute left-2 top-2 z-10 flex items-center gap-1.5 rounded-[2px] border border-[var(--status-danger)]/50 bg-[#141518]/90 px-2 py-1 text-[10px] text-[#f3f5f8] shadow"
          >
            <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--status-danger)]" />
            <span>フレーム読込エラー（代替プレビュー表示中）</span>
            <button
              type="button"
              onClick={handleRetryFrameLoad}
              className="ml-1 inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <RefreshCw className="h-2.5 w-2.5" />
              <span>再試行</span>
            </button>
          </div>
        )}

        {/* Clean Empty / Gap Stage Indicator */}
        {!hasFrameContent && (
          <div
            data-testid="monitor-empty-state"
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center"
          >
            <Film className="h-6 w-6 text-[var(--canvas-hud-muted)]" strokeWidth={1.4} />
            <span className="text-[11px] font-medium text-[var(--canvas-hud-fg)]">
              {hasAnyClips
                ? "現在のプレイヘッド位置に映像クリップはありません"
                : "タイムラインが空です"}
            </span>
            <span className="text-[10px] text-[var(--canvas-hud-muted)]">
              {hasAnyClips
                ? `${formatTimecode(studio.playheadMs, timeline.fps)} · クリップのある位置へ移動して再生`
                : "メディアを追加してタイムラインへ配置するとここに表示されます"}
            </span>
          </div>
        )}

        {/* Browser-only Particle live SVG preview (single overlay plane); desktop app renders exact behind/front depth ordering via Rust */}
        {studio.clientMode !== "tauri" && (
          <ParticleMonitorOverlay
            particleLayers={particleLayerState.particleLayers}
            playheadMs={studio.playheadMs}
            fps={timeline.fps}
            width={activePreset.width}
            height={activePreset.height}
          />
        )}

        {/* Browser-only Trim Path live SVG preview; desktop app bakes identical Rust output */}
        {studio.clientMode !== "tauri" && (
          <TrimPathMonitorOverlay
            trimPaths={trimPathState.trimPaths}
            playheadMs={studio.playheadMs}
            fps={timeline.fps}
            width={activePreset.width}
            height={activePreset.height}
          />
        )}

        {/* Browser-only subtitle approximation; the desktop app shows the core frame, which already has them */}
        {studio.clientMode !== "tauri" && (
          <SubtitleOverlay
            cues={effectiveSubtitleCues}
            playheadMs={studio.playheadMs}
            stageHeight={stageHeight}
            projectId={projectId}
            karaokeSnapshot={karaokeSnapshot}
            aspectWidth={activePreset.width}
            aspectHeight={activePreset.height}
          />
        )}

        {/* Non-Destructive Composition & Safe-Zone SVG Overlay (never baked into exports) */}
        <SafeZoneOverlay
          width={activePreset.width}
          height={activePreset.height}
          activeGuides={effectiveActiveSafeGuides}
          opacity={safeZoneState.opacity}
          visible={isSafeZoneVisible}
          showLabels={safeZoneState.showLabels}
        />

        {/* Direct On-Monitor Interactive Transform Handles & Subtitle Vertical Dragging */}
        <MonitorTransformOverlay
          enabled={directTransformEnabled && !isFrameReviewDrawingActive}
          canvasRect={letterboxedCanvasRect}
          frameWidth={activePreset.width}
          frameHeight={activePreset.height}
          playheadMs={studio.playheadMs}
          timeline={studio.timeline}
          selectedClip={selectedVisualClip}
          activeSubtitleCues={effectiveSubtitleCues}
          selectedSubtitleCueId={studio.selectedSubtitleCueId}
          onPreviewClipTransform={handlePreviewClipTransform}
          onCommitClipTransform={handleCommitClipTransform}
          onPreviewSubtitleCue={handlePreviewSubtitleCue}
          onCommitSubtitleCue={handleCommitSubtitleCue}
          onSelectSubtitleCue={handleSelectSubtitleCue}
        />

        {/* Direct Frame Review Annotation SVG Overlay (aligned to letterboxedCanvasRect) */}
        <FrameReviewOverlay
          enabled={isFrameReviewOverlayEnabled}
          canvasRect={letterboxedCanvasRect}
          currentFrame={currentReviewFrame}
          annotations={frameReviewBucket.annotations}
          onionSkin={frameReviewStore.onionSkin}
          activeTool={frameReviewStore.activeTool}
          activeColorToken={frameReviewStore.activeColorToken}
          selectedAnnotationId={frameReviewStore.selectedAnnotationId}
          pendingShape={frameReviewStore.pendingShape}
          onCompleteShape={handleCompleteFrameReviewShape}
          onSelectAnnotation={(id) => frameReviewStoreActions.setSelectedAnnotationId(id)}
          onCancelPending={() => frameReviewStoreActions.setPendingShape(null, null)}
        />
      </div>
    </div>
  );

  const programTransportBarElement = (
    <div
      className={`flex h-[36px] shrink-0 items-center justify-between gap-1.5 overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-surface)] ${
        isDualCompact ? "px-2" : "px-2 sm:gap-2 sm:px-3"
      }`}
    >
      {/* Timecode + Playback Status Dot */}
      <div className="font-timecode flex shrink-0 items-center gap-1 text-[11px] sm:gap-1.5 sm:text-[12px]">
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            effectiveIsPlaying
              ? effectiveRate < 0
                ? "bg-[var(--status-warn)]"
                : "bg-[var(--status-ok)]"
              : "bg-[var(--text-muted)]/50"
          }`}
        />
        <span className="whitespace-nowrap font-semibold text-[var(--text-primary)]">
          {formatTimecode(studio.playheadMs, timeline.fps)}
        </span>
        <span
          data-testid="program-monitor-frame-badge"
          title={`現在位置のコマ番号（0始まり / ${timeline.fps}fps）`}
          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium whitespace-nowrap text-[var(--text-secondary)] tabular-nums"
        >
          {currentReviewFrame} コマ
        </span>
        {!isDualCompact && (
          <>
            <span className="hidden text-[var(--text-muted)] sm:inline">/</span>
            <span className="hidden whitespace-nowrap text-[var(--text-secondary)] sm:inline">
              {formatTimecode(timeline.totalDurationMs, timeline.fps)}
            </span>
          </>
        )}
      </div>

      {/* Transport Controls + J/K/L Shuttle Speed Selector */}
      <div className="flex shrink-0 items-center gap-1">
        {!isDualCompact && (
          <button
            type="button"
            onClick={() => {
              commitShuttleState({ ...shuttle, isPlaying: false, rate: 0 });
              studio.setPlayheadMs(0);
            }}
            title="先頭へ (Home)"
            aria-label="先頭へ"
            className="hidden h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:flex"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            commitShuttleState({ ...shuttle, isPlaying: false, rate: 0 });
            studio.stepFrames(-1);
          }}
          title="1 フレーム戻る (,)"
          aria-label="1フレーム戻る"
          className="hidden h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:flex"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleTogglePlay}
          title="再生 / 一時停止 (Space · J 逆再生 / K 停止 / L 再生・倍速)"
          aria-label={effectiveIsPlaying ? "一時停止" : "再生"}
          className={`flex h-7 w-8 shrink-0 items-center justify-center rounded-[3px] border ${
            effectiveIsPlaying
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          {effectiveIsPlaying ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            commitShuttleState({ ...shuttle, isPlaying: false, rate: 0 });
            studio.stepFrames(1);
          }}
          title="1 フレーム進む (.)"
          aria-label="1フレーム進む"
          className="hidden h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:flex"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
        {!isDualCompact && (
          <button
            type="button"
            onClick={() => {
              commitShuttleState({ ...shuttle, isPlaying: false, rate: 0 });
              studio.setPlayheadMs(timeline.totalDurationMs);
            }}
            title="末尾へ (End)"
            aria-label="末尾へ"
            className="hidden h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:flex"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => studio.setLoopPlayback(!studio.loopPlayback)}
          aria-pressed={studio.loopPlayback}
          title="ループ再生切替"
          aria-label="ループ再生"
          className={`hidden h-6 w-6 items-center justify-center rounded-[2px] sm:flex ${
            studio.loopPlayback
              ? "text-[var(--accent-focus)]"
              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Repeat className="h-3.5 w-3.5" />
        </button>

        {!isDualCompact && (
          <>
            <span className="mx-0.5 hidden h-3.5 w-[1px] bg-[var(--border-default)] sm:inline-block" />

            {/* Shuttle Speed Selector (0.5x / 1x / 2x) + J/K/L Reverse Indicator */}
            <fieldset
              aria-label="シャトル再生速度"
              title="シャトル速度 (J: 逆再生/減速, K: 停止, L: 再生/倍速)"
              className="m-0 hidden items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0 sm:flex"
            >
              {SHUTTLE_SPEED_PRESETS.map((speed) => {
                const active = effectiveIsPlaying
                  ? Math.abs(effectiveRate) === speed
                  : shuttle.preferredForwardRate === speed;
                return (
                  <button
                    key={speed}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectSpeedPreset(speed)}
                    className={`h-[20px] whitespace-nowrap px-1.5 font-timecode text-[10px] transition-colors ${
                      active
                        ? "bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {speed}x
                  </button>
                );
              })}
            </fieldset>
          </>
        )}

        {effectiveIsPlaying && effectiveRate < 0 && (
          <span className="rounded-[2px] border border-[var(--status-warn)]/60 bg-[var(--status-warn)]/15 px-1.5 py-0.5 font-timecode text-[9px] font-semibold text-[var(--status-warn)]">
            {formatShuttleRateLabel(effectiveRate)}
          </span>
        )}
      </div>

      {/* Stereo L/R Level Meter (Ducking + Fade + Track/Master Gain Linked) */}
      <div
        data-testid="monitor-audio-meter"
        data-ducking-active={isDuckingActive ? "true" : "false"}
        data-master-muted={mixerState.masterMuted ? "true" : "false"}
        className="hidden items-center gap-1.5 sm:flex"
        title={audioMeterTooltip}
      >
        {mixerState.masterMuted ? (
          <VolumeX className="h-3.5 w-3.5 text-[var(--status-danger)]" />
        ) : (
          <Volume2
            className={`h-3.5 w-3.5 ${
              liveMeters.master.clipping
                ? "text-[var(--status-danger)]"
                : isDuckingActive
                  ? "text-[var(--status-warn)]"
                  : "text-[var(--text-secondary)]"
            }`}
          />
        )}
        <div className={`flex flex-col gap-0.5 ${isDualCompact ? "w-10" : "w-16"}`}>
          <div className="h-[4px] w-full overflow-hidden rounded-[1px] bg-[var(--bg-canvas)]">
            <div
              data-meter-channel="left"
              className="h-full transition-[width] duration-75"
              style={{
                width: `${meterLeftPct}%`,
                backgroundColor:
                  liveMeters.master.clipping || meterLeftPct > 85
                    ? "var(--status-danger)"
                    : meterLeftPct > 68
                      ? "var(--status-warn)"
                      : "var(--status-ok)",
              }}
            />
          </div>
          <div className="h-[4px] w-full overflow-hidden rounded-[1px] bg-[var(--bg-canvas)]">
            <div
              data-meter-channel="right"
              className="h-full transition-[width] duration-75"
              style={{
                width: `${meterRightPct}%`,
                backgroundColor:
                  liveMeters.master.clipping || meterRightPct > 85
                    ? "var(--status-danger)"
                    : meterRightPct > 68
                      ? "var(--status-warn)"
                      : "var(--status-ok)",
              }}
            />
          </div>
        </div>
        {!isDualCompact && (
          <span className="hidden w-[46px] text-right font-timecode text-[9px] text-[var(--text-muted)] lg:inline">
            {mixerState.masterMuted ? "MUTE" : formatMixerDb(liveMeters.master.peakDb)}
          </span>
        )}
      </div>
    </div>
  );

  return (
    <section
      aria-label="プログラムモニター"
      data-monitor-state={monitorStageState}
      data-view-mode={effectiveMonitorViewMode}
      data-proxy-mode={proxyMode}
      data-preview-max-width={String(maxFrameWidth)}
      data-direct-transform={directTransformEnabled ? "true" : "false"}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
    >
      {/* Top Monitor Controls (28px) */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-1 overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px]">
        <div className="flex min-w-0 items-center gap-1">
          <select
            aria-label="モニター比率プリセット"
            value={studio.monitorAspectId}
            onChange={(e) => handleAspectPresetChange(e.target.value as ProjectAspectPresetId)}
            className="h-[22px] max-w-[92px] truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] 2xl:max-w-[148px]"
          >
            {PROJECT_ASPECT_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.shortLabel} ({preset.width}×{preset.height})
              </option>
            ))}
          </select>

          {/* DaVinci-style Proxy Playback Resolution Toggle (原寸 / 1/2 / 1/4) */}
          <fieldset
            data-testid="monitor-proxy-resolution-switcher"
            aria-label="プレビュー解像度"
            title={`確認再生の画質: ${getProxyResolutionLabel(proxyMode)}（取得幅上限 ${maxFrameWidth}px · 書き出し解像度には影響しません）`}
            className="m-0 inline-flex h-[22px] shrink-0 items-center overflow-hidden whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0"
          >
            <span className="hidden select-none whitespace-nowrap border-r border-[var(--border-subtle)] px-1.5 text-[10px] text-[var(--text-muted)] 2xl:inline">
              再生画質
            </span>
            {PROXY_RESOLUTION_OPTIONS.map((option, index) => {
              const active = proxyMode === option.id;
              const optionWidth = computeProxyPreviewMaxWidth(sourceProjectWidth, option.id);
              return (
                <button
                  key={option.id}
                  type="button"
                  data-testid={`monitor-proxy-res-${option.id}`}
                  aria-pressed={active}
                  onClick={() => handleSelectProxyMode(option.id)}
                  title={`${option.label}: ${option.description}（プレビュー幅上限 ${optionWidth}px）`}
                  className={`inline-flex h-full shrink-0 items-center whitespace-nowrap px-1.5 text-[10px] transition-colors ${
                    index > 0 ? "border-l border-[var(--border-subtle)]" : ""
                  } ${
                    active
                      ? "bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </fieldset>

          {/* Compact Live Playback FPS & Frame-Drop Telemetry Badge */}
          <span
            data-testid="monitor-playback-fps-badge"
            data-telemetry-status={fpsTelemetry.status}
            data-measured-fps={fpsTelemetry.measuredFps.toFixed(1)}
            data-dropped-frames={String(fpsTelemetry.droppedFrames)}
            title={`再生パフォーマンス監視 · 目標 ${timeline.fps}fps / 実測 ${fpsTelemetry.measuredFps.toFixed(1)}fps / コマ落ち ${fpsTelemetry.droppedFrames}（累計 ${fpsTelemetry.totalDroppedFrames}）`}
            className={`inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border px-1.5 font-timecode text-[9px] font-medium ${telemetryToneClass}`}
          >
            {fpsTelemetry.label}
          </span>

          {/* Compact Preview Cache Integrity & Performance Diagnostics Trigger */}
          <button
            type="button"
            data-testid="monitor-cache-diagnostics-button"
            onClick={() => setCacheDiagnosticsOpen(true)}
            aria-label="キャッシュ診断"
            title="プレビューキャッシュの整合性（古い絵チェック・影響区間）と修正前後の性能比較を表示"
            className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ShieldCheck className="h-2.5 w-2.5 shrink-0 text-[var(--tone-cyan-fg)]" />
            <span className="hidden whitespace-nowrap 2xl:inline">キャッシュ診断</span>
          </button>

          {/* Compact Preview Frame Cache Clear Action */}
          <button
            type="button"
            data-testid="monitor-clear-cache-button"
            data-cache-cleared={cacheClearFeedback ? "true" : "false"}
            onClick={handleClearPreviewCache}
            aria-label="キャッシュ消去"
            title={`プレビュー用メモリキャッシュを消去（現在 ${frameCacheBadge.size}/${frameCacheBadge.capacity} フレーム保持）`}
            className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors ${
              cacheClearFeedback
                ? "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 font-medium text-[var(--status-ok)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Trash2 className="h-2.5 w-2.5 shrink-0" />
            <span className="hidden whitespace-nowrap 2xl:inline">
              {cacheClearFeedback ? "消去済み" : "キャッシュ消去"}
            </span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isDuckingActive && !isMulticamMode && !isSourceOnlyMode && (
            <span
              data-testid="monitor-ducking-badge"
              title="音声ダッキング減衰中"
              className="whitespace-nowrap rounded-[2px] border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/15 px-1.5 py-0.5 font-timecode text-[9px] font-semibold text-[var(--status-warn)]"
            >
              DUCK {formatMixerDb(maxDuckingAttenuationDb)}
            </span>
          )}
          {mixPresetBadgeText && !isMulticamMode && !isSourceOnlyMode && (
            <span
              data-testid="monitor-mix-preset-badge"
              className="hidden whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-secondary)] 2xl:inline"
            >
              {mixPresetBadgeText}
            </span>
          )}
          {useTauriFrameImage && !isMulticamMode && !isSourceOnlyMode && (
            <span
              data-testid="monitor-live-frame-badge"
              title={`先読みフレームキャッシュ: ${frameCacheBadge.size}/${frameCacheBadge.capacity} (スキップ ${frameCacheBadge.dropped})`}
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-timecode text-[9px] text-[var(--status-ok)]"
            >
              LIVE FRAME
              {frameCacheBadge.size > 0 && (
                <span className="ml-1 hidden text-[var(--text-muted)] 2xl:inline">
                  {frameCacheBadge.size}/{frameCacheBadge.capacity}
                </span>
              )}
            </span>
          )}
          {/* DaVinci-style Compact Program / Source / Dual / Multicam View Switcher */}
          <fieldset
            data-testid="monitor-view-mode-switcher"
            aria-label="モニター表示モード"
            className="m-0 inline-flex h-[22px] shrink-0 items-center overflow-hidden whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0"
          >
            <button
              type="button"
              data-testid="monitor-view-mode-program"
              aria-pressed={effectiveMonitorViewMode === "program"}
              onClick={() => handleSetDisplayMode("program")}
              title="標準プログラムモニター表示へ切替"
              className={`inline-flex h-full shrink-0 items-center gap-1 whitespace-nowrap px-1.5 text-[10px] transition-colors ${
                effectiveMonitorViewMode === "program"
                  ? "bg-[var(--bg-active)] font-semibold text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Monitor className="hidden h-3 w-3 shrink-0 2xl:inline" />
              <span>プログラム</span>
            </button>
            <button
              type="button"
              data-testid="monitor-view-mode-source"
              aria-pressed={effectiveMonitorViewMode === "source"}
              onClick={() => handleSetDisplayMode("source")}
              title="ソースモニター単体表示へ切替（素材の IN/OUT 指定・3点編集）"
              className={`inline-flex h-full shrink-0 items-center gap-1 whitespace-nowrap border-l border-[var(--border-default)] px-1.5 text-[10px] transition-colors ${
                effectiveMonitorViewMode === "source"
                  ? "bg-[var(--tone-cyan-bg)] font-semibold text-[var(--tone-cyan-fg)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>ソース</span>
            </button>
            <button
              type="button"
              data-testid="monitor-view-mode-dual"
              aria-pressed={effectiveMonitorViewMode === "dual"}
              onClick={() => handleSetDisplayMode("dual")}
              title="ソースモニター＋プログラムモニターの 2画面並列表示へ切替"
              className={`inline-flex h-full shrink-0 items-center gap-1 whitespace-nowrap border-l border-[var(--border-default)] px-1.5 text-[10px] transition-colors ${
                effectiveMonitorViewMode === "dual"
                  ? "bg-[var(--tone-cyan-bg)] font-semibold text-[var(--tone-cyan-fg)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>2画面</span>
            </button>
            <button
              type="button"
              data-testid="monitor-view-mode-multicam"
              aria-pressed={isMulticamMode}
              onClick={() => handleSetMonitorViewMode("multicam")}
              title="マルチカム 2×2 同期・ライブ切替ビューへ切替"
              className={`inline-flex h-full shrink-0 items-center gap-1 whitespace-nowrap border-l border-[var(--border-default)] px-1.5 text-[10px] transition-colors ${
                isMulticamMode
                  ? "bg-[var(--accent-focus)]/25 font-semibold text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <LayoutGrid className="hidden h-3 w-3 shrink-0 2xl:inline" />
              <span>マルチカム</span>
            </button>
          </fieldset>
          {hasActiveSafeGuides && !isMulticamMode && !isSourceOnlyMode && (
            <button
              type="button"
              data-testid="monitor-safe-zone-visibility"
              onClick={handleToggleSafeZoneVisibility}
              aria-pressed={isSafeZoneVisible}
              aria-label={isSafeZoneVisible ? "ガイド表示を一時非表示" : "ガイド表示を再表示"}
              title={
                isSafeZoneVisible
                  ? "選択中の構図・安全域ガイドを一時的に非表示にする"
                  : "選択中の構図・安全域ガイドを再表示する"
              }
              className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] transition-colors ${
                isSafeZoneVisible
                  ? "text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {isSafeZoneVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            </button>
          )}
          {!isMulticamMode && !isSourceOnlyMode && (
            <button
              type="button"
              data-testid="monitor-direct-transform-toggle"
              onClick={() => setDirectTransformEnabled((prev) => !prev)}
              aria-pressed={directTransformEnabled}
              aria-label="画面上で直接変形"
              title="画面上で直接変形（クリップの移動・四隅拡大縮小・回転・字幕の上下ドラッグ）"
              className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors ${
                directTransformEnabled
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] font-medium text-[var(--tone-cyan-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Move className="h-3 w-3 shrink-0" />
              <span className="hidden whitespace-nowrap xl:inline">画面上で直接変形</span>
            </button>
          )}
          {!isMulticamMode && !isSourceOnlyMode && (
            <button
              type="button"
              data-testid="monitor-frame-review-toggle"
              onClick={() => frameReviewStoreActions.togglePanelOpen()}
              aria-expanded={frameReviewStore.panelOpen}
              aria-pressed={frameReviewStore.panelOpen}
              aria-label="注釈レビュー"
              title="プレビュー画面への直接フレーム注釈・差し戻しレビューパネルを開閉"
              className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors ${
                frameReviewStore.panelOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <MessageSquare className="h-3 w-3 shrink-0" />
              <span className="hidden whitespace-nowrap xl:inline">注釈レビュー</span>
              {frameReviewBucket.annotations.length > 0 && (
                <span
                  data-testid="monitor-frame-review-count"
                  className="rounded-[2px] bg-[var(--tone-blue-bg)] px-1 font-timecode text-[10px] font-semibold text-[var(--tone-blue-fg)] tabular-nums"
                >
                  {frameReviewBucket.annotations.length}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            data-testid="monitor-safe-zone-toggle"
            onClick={handleToggleSafeZoneToolbar}
            aria-expanded={safeZoneState.toolbarOpen}
            aria-pressed={safeZoneState.toolbarOpen || isSafeZoneVisible}
            title="構図ガイド・放送安全域・SNS UI 安全域ツールバーを開閉"
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] transition-colors ${
              safeZoneState.toolbarOpen || isSafeZoneVisible
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Grid2x2 className="h-3 w-3 shrink-0" />
            <span className="hidden whitespace-nowrap md:inline">安全枠</span>
            {hasActiveSafeGuides && (
              <span
                data-testid="monitor-safe-zone-count"
                className="rounded-[2px] bg-[var(--accent-tint)] px-1 font-timecode text-[9px] font-semibold text-[var(--accent-focus)]"
              >
                {effectiveActiveSafeGuides.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Safe-Zone & Composition Guide Toolbar Strip */}
      {!isMulticamMode && !isSourceOnlyMode && safeZoneState.toolbarOpen && (
        <div
          data-testid="monitor-safe-zone-bar"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2.5 py-1"
        >
          <SafeZoneToolbar
            activeGuides={effectiveActiveSafeGuides}
            opacity={safeZoneState.opacity}
            onToggleGuide={handleToggleSafeZoneGuide}
            onOpacityChange={handleSafeZoneOpacityChange}
            onClearAll={handleClearSafeZoneGuides}
            className="w-full border-0 bg-transparent px-0 py-0 shadow-none"
          />
        </div>
      )}

      {/* Central Monitor Viewport: Program / Source / Dual / Multicam */}
      {isMulticamMode ? (
        <>
          <div
            data-testid="monitor-multicam-viewport"
            className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden bg-[var(--bg-canvas)] p-1.5"
          >
            {multicamEligibleAssets.length < 2 && (
              <div
                data-testid="monitor-multicam-media-hint"
                className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
              >
                <span>
                  メディアプールに 2 本以上の映像/画像素材を追加すると 2×2
                  マルチカム切替が利用できます
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void studio.addMediaAssetsViaDialog();
                  }}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3 w-3" />
                  素材を追加
                </button>
              </div>
            )}
            <MulticamSwitcherPanel
              group={multicamGroup}
              playheadMs={studio.playheadMs}
              totalDurationMs={multicamTotalDurationMs}
              targetTrackId={targetMulticamTrack?.id ?? "v1"}
              targetTrackLabel={targetMulticamTrack?.name ?? "V1 メイン映像"}
              waveformMsPerBin={multicamWaveformMsPerBin}
              availableAssets={multicamAssignableAssets}
              onAssignAngleAsset={handleAssignMulticamAngleAsset}
              onChangeGroup={handleChangeMulticamGroup}
              onSeekMs={(timeMs) => studio.setPlayheadMs(timeMs)}
              onCommitClips={(clips) => {
                void handleCommitMulticamClips(clips);
              }}
            />
          </div>
          {programTransportBarElement}
        </>
      ) : isSourceOnlyMode ? (
        <div
          data-testid="monitor-source-viewport"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <SourceMonitorPanel studio={studio} />
        </div>
      ) : isDualViewMode ? (
        <div
          data-testid="monitor-dual-viewport"
          className="grid min-h-0 min-w-0 flex-1 grid-cols-2 divide-x divide-[var(--border-default)] overflow-hidden"
        >
          <SourceMonitorPanel studio={studio} compactDual={isDualCompact} />
          <div
            ref={dualProgramPaneRef}
            data-testid="monitor-dual-program-pane"
            className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] ${
              !sourceMonitorStore.sourceFocused
                ? "ring-1 ring-inset ring-[var(--accent-focus)]/30"
                : ""
            }`}
          >
            <div className="flex h-[24px] shrink-0 items-center justify-between gap-1.5 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 text-[10px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
                <span className="whitespace-nowrap font-semibold text-[var(--text-primary)]">
                  プログラム
                </span>
              </div>
              <span className="whitespace-nowrap font-timecode text-[9.5px] text-[var(--text-muted)]">
                {activePreset.shortLabel}
              </span>
            </div>
            {programStageElement}
            {programTransportBarElement}
          </div>
        </div>
      ) : (
        <div
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            frameReviewStore.panelOpen && frameReviewLayout === "side" ? "flex-row" : "flex-col"
          }`}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {programStageElement}
            {programTransportBarElement}
          </div>
          {frameReviewStore.panelOpen && frameReviewLayout !== "overlay" && (
            <FrameReviewAnnotationsPanel
              open={frameReviewStore.panelOpen}
              layout={frameReviewLayout}
              projectId={projectId}
              currentFrame={currentReviewFrame}
              rate={frameReviewRate}
              exportWidth={activePreset.width}
              exportHeight={activePreset.height}
              getMediaSource={handleGetFrameReviewMediaSource}
              onSeekToFrame={handleSeekToReviewFrame}
              onClose={() => frameReviewStoreActions.setPanelOpen(false)}
            />
          )}
        </div>
      )}
      {frameReviewStore.panelOpen &&
        !isMulticamMode &&
        !isSourceOnlyMode &&
        (frameReviewLayout === "overlay" || isDualViewMode) && (
          <FrameReviewAnnotationsPanel
            open={frameReviewStore.panelOpen}
            layout={frameReviewLayout === "overlay" ? "overlay" : "bottom"}
            projectId={projectId}
            currentFrame={currentReviewFrame}
            rate={frameReviewRate}
            exportWidth={activePreset.width}
            exportHeight={activePreset.height}
            getMediaSource={handleGetFrameReviewMediaSource}
            onSeekToFrame={handleSeekToReviewFrame}
            onClose={() => frameReviewStoreActions.setPanelOpen(false)}
          />
        )}
      <PreviewCacheDiagnosticsPanel
        open={cacheDiagnosticsOpen}
        onClose={() => setCacheDiagnosticsOpen(false)}
        timeline={timeline}
        plan={previewCachePlan}
        lastInvalidation={previewCacheDiagnostics.lastInvalidation}
        benchmarkReport={previewCacheDiagnostics.benchmarkReport}
        observedSegmentHashes={observedSegmentHashes}
        liveBaselineWaitMs={liveCacheWaitTiming.baselineWaitMs}
        liveLatestWaitMs={liveCacheWaitTiming.latestWaitMs}
        liveDroppedFrames={fpsTelemetry.droppedFrames}
        onReinspectCache={handleReinspectPreviewCache}
      />
    </section>
  );
}
