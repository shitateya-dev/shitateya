import {
  ChevronLeft,
  ChevronRight,
  Film,
  Grid2x2,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderTimelineFrameToCanvas } from "../../app/canvasRenderer";
import {
  PROJECT_ASPECT_PRESETS,
  type PreviewScaleOption,
  type ProjectAspectPresetId,
} from "../../app/studioTypes";
import { formatTimecode } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type { SubtitleCueDto } from "../../generated/bindings";
import {
  advancePlayheadMs,
  applyShuttleKey,
  computeLiveAudioMeters,
  computePreviewFrameThrottleMs,
  formatMixerDb,
  formatShuttleRateLabel,
  INITIAL_SHUTTLE_STATE,
  type PlaybackShuttleState,
  quantizePreviewFrameTimeMs,
  SHUTTLE_SPEED_PRESETS,
  type ShuttleSpeedPreset,
  setShuttleSpeedPreset,
  subscribeShuttleStop,
  useAudioMixerState,
} from "./playbackEngine";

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
  const [stageHeight, setStageHeight] = useState(320);
  const [debouncedTimeMs, setDebouncedTimeMs] = useState(0);
  const [displayedFrameUri, setDisplayedFrameUri] = useState<string | null>(null);
  const [frameImgError, setFrameImgError] = useState(false);
  const [shuttle, setShuttle] = useState<PlaybackShuttleState>(INITIAL_SHUTTLE_STATE);

  const mixerState = useAudioMixerState();
  const project = studio.project;
  const timeline = studio.timeline;

  const playheadRef = useRef(studio.playheadMs);
  playheadRef.current = studio.playheadMs;
  const shuttleRef = useRef(shuttle);
  shuttleRef.current = shuttle;
  const prevStudioPlayingRef = useRef(studio.isPlaying);

  const effectiveIsPlaying = studio.isPlaying || (shuttle.isPlaying && shuttle.rate !== 0);
  const effectiveRate = studio.isPlaying && shuttle.rate === 0 ? 1 : shuttle.rate;

  const commitShuttleState = useCallback(
    (next: PlaybackShuttleState) => {
      setShuttle(next);
      if (next.isPlaying && next.rate === 1) {
        studio.setIsPlaying(true);
      } else {
        studio.setIsPlaying(false);
      }
    },
    [studio],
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
        track.clips.filter(
          (clip) =>
            !clip.muted &&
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
          (cue) => studio.playheadMs >= cue.startMs && studio.playheadMs <= cue.endMs,
        ),
      );
  }, [studio.playheadMs, timeline]);

  const maxFrameWidth =
    studio.previewScale === "full" ? 1280 : studio.previewScale === "half" ? 720 : 420;

  const tauriFrameUri =
    studio.clientMode === "tauri" && project && timeline && activeVideoClips.length > 0
      ? `shitateya-media://localhost/timeline-frame/${project.id}?timeMs=${debouncedTimeMs}&rev=${timeline.revision}&maxWidth=${maxFrameWidth}`
      : null;

  // Flicker-free double-buffered image preload: only swap visible frame once decoded
  useEffect(() => {
    if (!tauriFrameUri) {
      setDisplayedFrameUri(null);
      setFrameImgError(false);
      return;
    }
    if (typeof Image === "undefined") {
      setDisplayedFrameUri(tauriFrameUri);
      setFrameImgError(false);
      return;
    }
    let cancelled = false;
    const preloader = new Image();
    preloader.onload = () => {
      if (cancelled) return;
      setFrameImgError(false);
      setDisplayedFrameUri(tauriFrameUri);
    };
    preloader.onerror = () => {
      if (cancelled) return;
      setFrameImgError(true);
    };
    preloader.src = tauriFrameUri;
    return () => {
      cancelled = true;
    };
  }, [tauriFrameUri]);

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
        (c) =>
          !c.muted &&
          studio.playheadMs >= c.startMs &&
          studio.playheadMs <= c.startMs + c.durationMs,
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
      <div className="flex flex-1 items-center justify-center bg-[var(--bg-canvas)] text-[12px] text-[var(--text-muted)]">
        タイムラインを読み込んでいます...
      </div>
    );
  }

  // Real-time stereo L/R VU level from 64-point real waveform peaks × track gain × mute/solo × ducking × fade
  const liveMeters = computeLiveAudioMeters({
    timeline,
    mediaAssets: studio.mediaAssets,
    playheadMs: studio.playheadMs,
    isPlaying: effectiveIsPlaying,
    mixerState,
  });

  const meterLeftPct = Math.round(liveMeters.master.left * 100);
  const meterRightPct = Math.round(liveMeters.master.right * 100);

  const isVertical = activePreset.height > activePreset.width;
  const hasAnyClips = timeline.tracks.some(
    (track) => track.clips.length > 0 || track.subtitleCues.length > 0,
  );

  return (
    <section
      aria-label="プログラムモニター"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
    >
      {/* Top Monitor Controls (28px) */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex items-center gap-1.5">
          <select
            aria-label="モニター比率プリセット"
            value={studio.monitorAspectId}
            onChange={(e) => studio.setMonitorAspectId(e.target.value as ProjectAspectPresetId)}
            className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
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

        <div className="flex items-center gap-1.5">
          {useTauriFrameImage && (
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--status-ok)]">
              LIVE FRAME
            </span>
          )}
          <button
            type="button"
            onClick={() => studio.setShowSafeGuides(!studio.showSafeGuides)}
            aria-pressed={studio.showSafeGuides}
            title="安全枠・SNS UI 回避ガイド"
            className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] ${
              studio.showSafeGuides
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Grid2x2 className="h-3 w-3" />
            <span>安全枠</span>
          </button>
        </div>
      </div>

      {/* Central Monitor Viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
        <div
          ref={stageRef}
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
              alt="タイムライン実フレームプレビュー"
              onError={() => setFrameImgError(true)}
              className="block h-full w-full object-contain"
            />
          ) : (
            <canvas
              ref={canvasRef}
              className="block h-full w-full object-contain"
              aria-label="タイムラインプログラム映像"
            />
          )}

          {/* Clean Empty Stage Indicator */}
          {activeVideoClips.length === 0 && activeSubtitleCues.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center">
              <Film className="h-6 w-6 text-[var(--text-muted)]/60" strokeWidth={1.4} />
              <span className="text-[11px] text-[var(--text-muted)]">
                {hasAnyClips
                  ? "現在のプレイヘッド位置に映像クリップはありません"
                  : "メディアを追加してタイムラインへ配置するとここに表示されます"}
              </span>
            </div>
          )}

          {/* Real-Time Generic Subtitle Overlay */}
          <SubtitleOverlay
            cues={activeSubtitleCues}
            playheadMs={studio.playheadMs}
            stageHeight={stageHeight}
          />

          {/* Safe Area Guides */}
          {studio.showSafeGuides && (
            <div className="pointer-events-none absolute inset-0">
              <div className="absolute inset-[5%] border border-dashed border-[#4b8df8]/60" />
              <div className="absolute inset-[10%] border border-dashed border-[#d9a441]/60" />
              {isVertical && (
                <>
                  <div className="absolute bottom-0 left-0 right-0 h-[18%] border-t border-dashed border-[#e05a5a]/60 bg-[#e05a5a]/10" />
                  <div className="absolute bottom-[18%] right-0 top-[45%] w-[16%] border-l border-dashed border-[#e05a5a]/60 bg-[#e05a5a]/10" />
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Transport Bar (36px) */}
      <div className="flex h-[36px] shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-3">
        {/* Timecode */}
        <div className="font-timecode flex items-center gap-1 text-[12px]">
          <span className="font-semibold text-[var(--text-primary)]">
            {formatTimecode(studio.playheadMs, timeline.fps)}
          </span>
          <span className="text-[var(--text-muted)]">/</span>
          <span className="text-[var(--text-secondary)]">
            {formatTimecode(timeline.totalDurationMs, timeline.fps)}
          </span>
        </div>

        {/* Transport Controls + J/K/L Shuttle Speed Selector */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              commitShuttleState({ ...shuttle, isPlaying: false, rate: 0 });
              studio.setPlayheadMs(0);
            }}
            title="先頭へ (Home)"
            aria-label="先頭へ"
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleTogglePlay}
            title="再生 / 一時停止 (Space · J 逆再生 / K 停止 / L 再生・倍速)"
            aria-label={effectiveIsPlaying ? "一時停止" : "再生"}
            className={`flex h-7 w-8 items-center justify-center rounded-[3px] border ${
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
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => studio.setLoopPlayback(!studio.loopPlayback)}
            aria-pressed={studio.loopPlayback}
            title="ループ再生切替"
            aria-label="ループ再生"
            className={`flex h-6 w-6 items-center justify-center rounded-[2px] ${
              studio.loopPlayback
                ? "text-[var(--accent-focus)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
          </button>

          <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-default)]" />

          {/* Shuttle Speed Selector (0.5x / 1x / 2x) + J/K/L Reverse Indicator */}
          <fieldset
            aria-label="シャトル再生速度"
            title="シャトル速度 (J: 逆再生/減速, K: 停止, L: 再生/倍速)"
            className="m-0 flex items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0"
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

        {/* Stereo L/R Level Meter */}
        <div
          className="hidden items-center gap-1.5 sm:flex"
          title={`ステレオマスターレベル (L/R) · ${formatMixerDb(liveMeters.master.peakDb)}`}
        >
          <Volume2
            className={`h-3.5 w-3.5 ${
              liveMeters.master.clipping
                ? "text-[var(--status-danger)]"
                : "text-[var(--text-secondary)]"
            }`}
          />
          <div className="flex w-16 flex-col gap-0.5">
            <div className="h-[4px] w-full overflow-hidden rounded-[1px] bg-[var(--bg-canvas)]">
              <div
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
            {formatMixerDb(liveMeters.master.peakDb)}
          </span>
        </div>
      </div>
    </section>
  );
}
