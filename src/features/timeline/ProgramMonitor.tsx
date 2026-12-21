import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Film,
  Grid2x2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderTimelineFrameToCanvas } from "../../app/canvasRenderer";
import {
  PROJECT_ASPECT_PRESETS,
  type PreviewScaleOption,
  type ProjectAspectPresetId,
} from "../../app/studioTypes";
import { audioMixPresetLabel, formatTimecode } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type { SubtitleCueDto } from "../../generated/bindings";
import {
  monitorSafeZoneActions,
  resolveEffectiveMonitorSafeGuides,
  useMonitorSafeZoneState,
} from "./monitorSafeZoneStore";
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
  type PlaybackShuttleState,
  planLookaheadFrameTimesMs,
  quantizePreviewFrameTimeMs,
  SHUTTLE_SPEED_PRESETS,
  type ShuttleSpeedPreset,
  setShuttleSpeedPreset,
  subscribeShuttleStop,
  type TimelineWebAudioEngine,
  useAudioMixerState,
  useLiveEngineAudioMeter,
} from "./playbackEngine";
import { SafeZoneOverlay, SafeZoneToolbar } from "./SafeZoneOverlay";
import type { SafeZoneGuideModeId } from "./safeZoneGuides";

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
}: {
  cues: SubtitleCueDto[];
  playheadMs: number;
  stageHeight: number;
}) {
  if (cues.length === 0) return null;
  const scale = Math.max(0.24, stageHeight / 1080);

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
        const elapsed = Math.max(0, playheadMs - cue.startMs);
        let animOpacity = 1;
        let animTranslateY = 0;
        let animScale = 1;
        if (style.animation === "fade" && elapsed < 350) {
          animOpacity = Math.max(0.15, elapsed / 350);
        } else if (style.animation === "slide_up" && elapsed < 320) {
          const p = elapsed / 320;
          animOpacity = Math.max(0.2, p);
          animTranslateY = Math.round((1 - p) * 14);
        } else if (style.animation === "pop" && elapsed < 260) {
          const p = elapsed / 260;
          animScale = 0.85 + 0.15 * p;
        }

        const fontSizePx = Math.max(11, Math.round(style.fontSize * scale));
        const outlinePx = (style.outlineWidth ?? 0) * scale;
        const bgOpacity = style.backgroundOpacity ?? 0;
        const offsetX = Math.round((style.offsetX ?? 0) * scale);
        const offsetY = Math.round((style.offsetY ?? 0) * scale) + animTranslateY;

        return (
          <div
            key={cue.id}
            className={`absolute inset-x-3 flex justify-center ${posClass}`}
            style={{
              opacity: animOpacity,
              transform: `translate(${offsetX}px, ${offsetY}px) scale(${animScale})`,
            }}
          >
            <span
              className="max-w-full whitespace-pre-wrap rounded-[3px] px-2.5 py-1 text-center font-semibold leading-snug"
              style={{
                fontFamily:
                  style.fontFamily === "Sans"
                    ? '"Noto Sans JP", "Inter", system-ui, sans-serif'
                    : style.fontFamily,
                fontSize: `${fontSizePx}px`,
                color: style.colorHex || "#ffffff",
                textShadow: buildOutlineTextShadow(style.outlineColorHex || "#000000", outlinePx),
                backgroundColor:
                  bgOpacity > 0.01
                    ? hexToRgba(style.backgroundHex || "#000000", bgOpacity)
                    : "transparent",
              }}
            >
              {cue.text}
            </span>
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

export function ProgramMonitor({ studio }: ProgramMonitorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameCacheRef = useRef<FrameLruCache<PreloadedFrameEntry>>(
    new FrameLruCache<PreloadedFrameEntry>(DEFAULT_FRAME_CACHE_CAPACITY),
  );
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const activeFrameKeyRef = useRef<string | null>(null);
  const droppedFramesRef = useRef(0);
  const audioEngineRef = useRef<TimelineWebAudioEngine | null>(null);

  const [stageHeight, setStageHeight] = useState(320);
  const [debouncedTimeMs, setDebouncedTimeMs] = useState(0);
  const [displayedFrameUri, setDisplayedFrameUri] = useState<string | null>(null);
  const [frameImgError, setFrameImgError] = useState(false);
  const [frameLoadState, setFrameLoadState] = useState<FrameLoadState>("idle");
  const [frameCacheBadge, setFrameCacheBadge] = useState({
    size: 0,
    capacity: DEFAULT_FRAME_CACHE_CAPACITY,
    dropped: 0,
  });
  const [frameRetryNonce, setFrameRetryNonce] = useState(0);
  const [shuttle, setShuttle] = useState<PlaybackShuttleState>(INITIAL_SHUTTLE_STATE);

  const mixerState = useAudioMixerState();
  const liveEngineMeter = useLiveEngineAudioMeter();
  const safeZoneState = useMonitorSafeZoneState();
  const project = studio.project;
  const timeline = studio.timeline;

  const playheadRef = useRef(studio.playheadMs);
  playheadRef.current = studio.playheadMs;
  const shuttleRef = useRef(shuttle);
  shuttleRef.current = shuttle;
  const prevStudioPlayingRef = useRef(studio.isPlaying);

  const effectiveIsPlaying = studio.isPlaying || (shuttle.isPlaying && shuttle.rate !== 0);
  const effectiveRate = studio.isPlaying && shuttle.rate === 0 ? 1 : shuttle.rate;

  const ensureAudioEngine = useCallback((): TimelineWebAudioEngine => {
    if (!audioEngineRef.current) {
      audioEngineRef.current = createTimelineWebAudioEngine();
    }
    return audioEngineRef.current;
  }, []);

  useEffect(() => {
    return () => {
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;
    };
  }, []);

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
  useEffect(() => {
    if (typeof window === "undefined" || studio.workspace !== "timeline") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const key = event.key.toLowerCase();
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
  }, [commitShuttleState, studio.isPlaying, studio.workspace]);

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

  // Track stage height for proportional subtitle typography scaling
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.height > 0) {
          setStageHeight(entry.contentRect.height);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Throttle Tauri timeline-frame requests during continuous scrubbing & shuttle playback
  useEffect(() => {
    const fps = timeline?.fps ?? 30;
    const quantized = quantizePreviewFrameTimeMs(
      studio.playheadMs,
      fps,
      effectiveIsPlaying,
      effectiveRate,
    );
    const delayMs = computePreviewFrameThrottleMs(effectiveIsPlaying, effectiveRate);
    if (!effectiveIsPlaying) {
      const timer = window.setTimeout(() => {
        setDebouncedTimeMs(quantized);
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
    setDebouncedTimeMs(quantized);
    return undefined;
  }, [effectiveIsPlaying, effectiveRate, studio.playheadMs, timeline?.fps]);

  const activeVideoClips = useMemo(() => {
    if (!timeline) return [];
    return timeline.tracks
      .filter((track) => track.kind === "video" && track.visible && !track.muted)
      .flatMap((track) =>
        // A muted clip only loses its sound; its picture is still shown.
        track.clips.filter(
          (clip) =>
            studio.playheadMs >= clip.startMs &&
            studio.playheadMs <= clip.startMs + clip.durationMs,
        ),
      );
  }, [studio.playheadMs, timeline]);

  const activeSubtitleCues = useMemo(() => {
    if (!timeline) return [];
    return timeline.tracks
      .filter((track) => track.kind === "subtitle" && track.visible && !track.muted)
      .flatMap((track) =>
        track.subtitleCues.filter(
          (cue) => studio.playheadMs >= cue.startMs && studio.playheadMs < cue.endMs,
        ),
      );
  }, [studio.playheadMs, timeline]);

  const maxFrameWidth =
    studio.previewScale === "full" ? 1280 : studio.previewScale === "half" ? 720 : 420;

  const audioMixEvaluation = useMemo(() => {
    if (!timeline) return null;
    return evaluateTimelineAudioMixAtMs({
      timeline,
      playheadMs: studio.playheadMs,
      mixerState,
    });
  }, [mixerState, studio.playheadMs, timeline]);

  // Real-time unified audio playback sync:
  // In Tauri desktop runtime, streams exact 48 kHz stereo PCM chunks rendered by the
  // unified Rust audio engine (identical to exported video, zero hidden limiter).
  // In browser/Vitest mode, falls back to multi-clip Web Audio mixing.
  useEffect(() => {
    if (!audioMixEvaluation || !timeline) return;
    if (!effectiveIsPlaying && !audioEngineRef.current) return;
    const engine = ensureAudioEngine();
    if (effectiveIsPlaying && effectiveRate > 0) {
      void engine.resume();
    }
    const unifiedSource =
      studio.clientMode === "tauri" && project
        ? {
            projectId: project.id,
            revision: timeline.revision,
            mixPreset: timeline.activeMixPreset,
            totalDurationMs: timeline.totalDurationMs,
            playheadMs: studio.playheadMs,
          }
        : null;
    engine.sync({
      evaluation: audioMixEvaluation,
      isPlaying: effectiveIsPlaying,
      rate: effectiveRate,
      unifiedSource,
    });
  }, [
    audioMixEvaluation,
    effectiveIsPlaying,
    effectiveRate,
    ensureAudioEngine,
    project,
    studio.clientMode,
    studio.playheadMs,
    timeline,
  ]);

  // The core frame already carries subtitles (same rendering as the export),
  // so a frame is needed whenever video or a subtitle is on screen.
  const hasFrameContent = activeVideoClips.length > 0 || activeSubtitleCues.length > 0;

  const currentFrameKey =
    studio.clientMode === "tauri" && project && timeline && hasFrameContent
      ? buildTimelineFrameCacheKey({
          projectId: project.id,
          revision: timeline.revision,
          timeMs: debouncedTimeMs,
          maxWidth: maxFrameWidth,
        })
      : null;

  const tauriFrameUri =
    studio.clientMode === "tauri" && project && timeline && hasFrameContent
      ? `${buildTimelineFrameUri({
          projectId: project.id,
          revision: timeline.revision,
          timeMs: debouncedTimeMs,
          maxWidth: maxFrameWidth,
        })}${frameRetryNonce > 0 ? `&retry=${frameRetryNonce}` : ""}`
      : null;

  // Prune stale revision frames whenever project/revision changes
  useEffect(() => {
    if (!project || !timeline) {
      frameCacheRef.current.clear();
      inFlightKeysRef.current.clear();
      return;
    }
    frameCacheRef.current.invalidateStaleRevisions(project.id, timeline.revision);
  }, [project, timeline]);

  // Lookahead ring/LRU frame preloader with double-buffered zero-flicker swap & crossOrigin="anonymous"
  useEffect(() => {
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
        maxWidth: maxFrameWidth,
      });
      const lookUri = buildTimelineFrameUri({
        projectId: project.id,
        revision: timeline.revision,
        timeMs: lookTimeMs,
        maxWidth: maxFrameWidth,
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

  const visibleFrameUri = displayedFrameUri ?? tauriFrameUri;
  const useTauriFrameImage = Boolean(tauriFrameUri && visibleFrameUri) && !frameImgError;

  // Browser canvas preview (only when active clips exist; omits subtitles because SubtitleOverlay draws them)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !timeline || !project || useTauriFrameImage) return;

    const scaleFactor =
      studio.previewScale === "full" ? 1 : studio.previewScale === "half" ? 0.65 : 0.45;
    const aspect = activePreset.width / activePreset.height;
    const renderH = Math.max(180, Math.round(480 * scaleFactor));
    const renderW = Math.max(120, Math.round(renderH * aspect));

    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (activeVideoClips.length === 0) {
      ctx.fillStyle = "#0e1013";
      ctx.fillRect(0, 0, renderW, renderH);
      return;
    }

    const videoTracksTopDown = timeline.tracks
      .filter((track) => track.kind === "video" && track.visible)
      .slice()
      .reverse();
    const otherTracks = timeline.tracks
      .filter((track) => track.kind !== "video")
      .map((track) => (track.kind === "subtitle" ? { ...track, subtitleCues: [] } : track));
    const timelineWithoutSubtitles = {
      ...timeline,
      tracks: [...videoTracksTopDown, ...otherTracks],
    };

    const hasRealLoadedImage = activeVideoClips.some((clip) =>
      studio.loadedImages.has(clip.sourcePath),
    );

    if (hasRealLoadedImage) {
      renderTimelineFrameToCanvas(
        canvas,
        timelineWithoutSubtitles,
        studio.playheadMs,
        project,
        studio.loadedImages,
        studio.selectedClipId,
      );
      return;
    }

    // Clean studio slate preview in browser mode when real file isn't decoded as HTMLImageElement
    ctx.fillStyle = "#111419";
    ctx.fillRect(0, 0, renderW, renderH);

    const visibleTracks = timeline.tracks
      .filter((track) => track.kind === "video" && track.visible && !track.muted)
      .slice();

    for (const track of visibleTracks) {
      const clip = track.clips.find(
        (c) => studio.playheadMs >= c.startMs && studio.playheadMs <= c.startMs + c.durationMs,
      );
      if (!clip) continue;
      const tr = clip.transform;
      const zoom = tr.zoom ?? 1;
      const panX = tr.panX ?? 0;
      const panY = tr.panY ?? 0;
      const drawW = renderW * Math.min(1, zoom);
      const drawH = renderH * Math.min(1, zoom);
      const dx = (renderW - drawW) / 2 + panX * renderW * 0.4;
      const dy = (renderH - drawH) / 2 + panY * renderH * 0.4;

      ctx.save();
      ctx.globalAlpha = Math.max(0.05, Math.min(1, tr.opacity ?? 1));
      const grad = ctx.createLinearGradient(dx, dy, dx + drawW, dy + drawH);
      const isOverlay = track.id !== "v1";
      grad.addColorStop(0, isOverlay ? "#2a233b" : "#1c2a3a");
      grad.addColorStop(1, isOverlay ? "#1c1829" : "#141a24");
      ctx.fillStyle = grad;
      ctx.fillRect(dx, dy, drawW, drawH);

      ctx.strokeStyle = clip.id === studio.selectedClipId ? "#4b8df8" : "#3a4150";
      ctx.lineWidth = clip.id === studio.selectedClipId ? 2 : 1;
      ctx.strokeRect(dx + 1, dy + 1, drawW - 2, drawH - 2);

      ctx.fillStyle = "#e6e8ec";
      ctx.font = `600 ${Math.max(12, Math.round(renderH * 0.045))}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(clip.name, dx + drawW / 2, dy + drawH / 2 - 8, drawW - 24);

      ctx.fillStyle = "#9aa0ad";
      ctx.font = `400 ${Math.max(10, Math.round(renderH * 0.03))}px monospace`;
      const meta = `${track.id.toUpperCase()} · ${formatTimecode(studio.playheadMs - clip.startMs, timeline.fps)} · zoom ${(zoom * 100).toFixed(0)}%`;
      ctx.fillText(meta, dx + drawW / 2, dy + drawH / 2 + 16, drawW - 24);
      ctx.restore();
    }
  }, [
    activePreset.height,
    activePreset.width,
    activeVideoClips,
    project,
    studio.loadedImages,
    studio.playheadMs,
    studio.previewScale,
    studio.selectedClipId,
    timeline,
    useTauriFrameImage,
  ]);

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

  // Real-time stereo L/R VU level (uses live mixed PCM peak from Rust engine when playing in Tauri)
  const liveMeters = computeLiveAudioMeters({
    timeline,
    mediaAssets: studio.mediaAssets,
    playheadMs: studio.playheadMs,
    isPlaying: effectiveIsPlaying,
    mixerState,
    liveEngineMeter,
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

  return (
    <section
      aria-label="プログラムモニター"
      data-monitor-state={monitorStageState}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
    >
      {/* Top Monitor Controls (28px) */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <select
            aria-label="モニター比率プリセット"
            value={studio.monitorAspectId}
            onChange={(e) => handleAspectPresetChange(e.target.value as ProjectAspectPresetId)}
            className="h-[22px] max-w-[148px] truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] sm:max-w-none"
          >
            {PROJECT_ASPECT_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.shortLabel} ({preset.width}×{preset.height})
              </option>
            ))}
          </select>

          <select
            aria-label="プレビュー解像度"
            value={studio.previewScale}
            onChange={(e) => studio.setPreviewScale(e.target.value as PreviewScaleOption)}
            className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-secondary)] outline-none"
          >
            <option value="full">Full</option>
            <option value="half">1/2</option>
            <option value="quarter">1/4</option>
          </select>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isDuckingActive && (
            <span
              data-testid="monitor-ducking-badge"
              title="音声ダッキング減衰中"
              className="rounded-[2px] border border-[var(--status-warn)]/40 bg-[#d9a441]/15 px-1.5 py-0.5 font-timecode text-[9px] font-semibold text-[var(--status-warn)]"
            >
              DUCK {formatMixerDb(maxDuckingAttenuationDb)}
            </span>
          )}
          {mixPresetBadgeText && (
            <span
              data-testid="monitor-mix-preset-badge"
              className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-secondary)] sm:inline"
            >
              {mixPresetBadgeText}
            </span>
          )}
          {useTauriFrameImage && (
            <span
              data-testid="monitor-live-frame-badge"
              title={`先読みフレームキャッシュ: ${frameCacheBadge.size}/${frameCacheBadge.capacity} (スキップ ${frameCacheBadge.dropped})`}
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-timecode text-[9px] text-[var(--status-ok)]"
            >
              LIVE FRAME
              {frameCacheBadge.size > 0 && (
                <span className="ml-1 hidden text-[var(--text-muted)] md:inline">
                  {frameCacheBadge.size}/{frameCacheBadge.capacity}
                </span>
              )}
            </span>
          )}
          {hasActiveSafeGuides && (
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
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] transition-colors ${
                isSafeZoneVisible
                  ? "text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {isSafeZoneVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            </button>
          )}
          <button
            type="button"
            data-testid="monitor-safe-zone-toggle"
            onClick={handleToggleSafeZoneToolbar}
            aria-expanded={safeZoneState.toolbarOpen}
            aria-pressed={safeZoneState.toolbarOpen || isSafeZoneVisible}
            title="構図ガイド・放送安全域・SNS UI 安全域ツールバーを開閉"
            className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] transition-colors ${
              safeZoneState.toolbarOpen || isSafeZoneVisible
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Grid2x2 className="h-3 w-3" />
            <span className="hidden sm:inline">安全枠</span>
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
      {safeZoneState.toolbarOpen && (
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

      {/* Central Monitor Viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
        <div
          ref={stageRef}
          data-testid="monitor-stage"
          data-aspect-preset={activePreset.id}
          data-frame-size={`${activePreset.width}x${activePreset.height}`}
          className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden border border-[var(--border-default)] bg-[#0c0d10] shadow-md"
          style={{
            aspectRatio: `${activePreset.width} / ${activePreset.height}`,
            height: isVertical ? "100%" : "auto",
            width: isVertical ? "auto" : "100%",
          }}
        >
          {useTauriFrameImage && visibleFrameUri ? (
            <img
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

          {/* Non-Blocking Tauri Frame Error Banner (Canvas Fallback Underneath) */}
          {studio.clientMode === "tauri" && frameImgError && hasFrameContent && (
            <div
              data-testid="monitor-frame-error"
              role="status"
              className="absolute left-2 top-2 z-10 flex items-center gap-1.5 rounded-[2px] border border-[var(--status-danger)]/50 bg-[#141518]/90 px-2 py-1 text-[10px] text-[var(--text-primary)] shadow"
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
              <Film className="h-6 w-6 text-[var(--text-muted)]/60" strokeWidth={1.4} />
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {hasAnyClips
                  ? "現在のプレイヘッド位置に映像クリップはありません"
                  : "タイムラインが空です"}
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">
                {hasAnyClips
                  ? `${formatTimecode(studio.playheadMs, timeline.fps)} · クリップのある位置へ移動して再生`
                  : "メディアを追加してタイムラインへ配置するとここに表示されます"}
              </span>
            </div>
          )}

          {/* Browser-only subtitle approximation; the desktop app shows the core frame, which already has them */}
          {studio.clientMode !== "tauri" && (
            <SubtitleOverlay
              cues={activeSubtitleCues}
              playheadMs={studio.playheadMs}
              stageHeight={stageHeight}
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
        </div>
      </div>

      {/* Bottom Transport Bar (36px) */}
      <div className="flex h-[36px] shrink-0 items-center justify-between gap-1.5 overflow-x-auto border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2 sm:gap-2 sm:px-3">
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
          <span className="font-semibold text-[var(--text-primary)]">
            {formatTimecode(studio.playheadMs, timeline.fps)}
          </span>
          <span className="hidden text-[var(--text-muted)] sm:inline">/</span>
          <span className="hidden text-[var(--text-secondary)] sm:inline">
            {formatTimecode(timeline.totalDurationMs, timeline.fps)}
          </span>
        </div>

        {/* Transport Controls + J/K/L Shuttle Speed Selector */}
        <div className="flex shrink-0 items-center gap-1">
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
                  className={`h-[20px] px-1.5 font-timecode text-[10px] transition-colors ${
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
          <div className="flex w-16 flex-col gap-0.5">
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
          <span className="hidden w-[46px] text-right font-timecode text-[9px] text-[var(--text-muted)] lg:inline">
            {mixerState.masterMuted ? "MUTE" : formatMixerDb(liveMeters.master.peakDb)}
          </span>
        </div>
      </div>
    </section>
  );
}
