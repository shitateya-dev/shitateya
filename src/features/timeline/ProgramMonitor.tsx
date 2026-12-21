import {
  ChevronLeft,
  ChevronRight,
  Grid2x2,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { renderTimelineFrameToCanvas } from "../../app/canvasRenderer";
import {
  PROJECT_ASPECT_PRESETS,
  type PreviewScaleOption,
  type ProjectAspectPresetId,
} from "../../app/studioTypes";
import {
  computeDuckingGainAtMs,
  formatTimecode,
  isTrackExcludedByMixPreset,
} from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";

export interface ProgramMonitorProps {
  studio: StudioStateController;
}

export function ProgramMonitor({ studio }: ProgramMonitorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const project = studio.project;
  const timeline = studio.timeline;

  const activePreset =
    PROJECT_ASPECT_PRESETS.find((p) => p.id === studio.monitorAspectId) ??
    PROJECT_ASPECT_PRESETS[1];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !timeline || !project) return;
    const scaleFactor =
      studio.previewScale === "full" ? 1 : studio.previewScale === "half" ? 0.6 : 0.4;
    const aspect = activePreset.width / activePreset.height;
    const baseHeight = Math.round(480 * scaleFactor);
    const renderH = Math.max(180, baseHeight);
    const renderW = Math.max(120, Math.round(renderH * aspect));

    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }

    renderTimelineFrameToCanvas(
      canvas,
      timeline,
      studio.playheadMs,
      project,
      studio.loadedImages,
      studio.selectedClipId,
    );
  }, [
    activePreset.height,
    activePreset.width,
    project,
    studio.loadedImages,
    studio.playheadMs,
    studio.previewScale,
    studio.selectedClipId,
    timeline,
  ]);

  if (!timeline) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--bg-canvas)] text-[12px] text-[var(--text-muted)]">
        タイムラインを読み込んでいます...
      </div>
    );
  }

  // Estimate live L/R audio meter level at playhead considering mixPreset + ducking
  const activeAudioEnergy = timeline.tracks.reduce((acc, track) => {
    if (
      track.kind !== "audio_bgm" &&
      track.kind !== "audio_ambient" &&
      track.kind !== "audio_sfx"
    ) {
      return acc;
    }
    if (track.muted || isTrackExcludedByMixPreset(track, timeline.activeMixPreset)) {
      return acc;
    }
    const playingClip = track.clips.find(
      (c) =>
        !c.muted && studio.playheadMs >= c.startMs && studio.playheadMs <= c.startMs + c.durationMs,
    );
    if (!playingClip) return acc;
    const duckGain = computeDuckingGainAtMs(
      track.id,
      studio.playheadMs,
      timeline.tracks,
      timeline.duckingRules,
      timeline.activeMixPreset,
    );
    const pulse = 0.65 + 0.35 * Math.abs(Math.sin(studio.playheadMs * 0.008 + track.id.length));
    return Math.min(1, acc + 0.45 * duckGain * pulse);
  }, 0);

  const meterLeftPct = Math.round(
    (studio.isPlaying ? activeAudioEnergy : activeAudioEnergy * 0.65) * 100,
  );
  const meterRightPct = Math.round(
    (studio.isPlaying ? activeAudioEnergy * 0.94 : activeAudioEnergy * 0.6) * 100,
  );

  const isVertical = activePreset.height > activePreset.width;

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
          className="relative flex max-h-full max-w-full items-center justify-center border border-[var(--border-default)] bg-black shadow-md"
          style={{
            aspectRatio: `${activePreset.width} / ${activePreset.height}`,
            height: isVertical ? "100%" : "auto",
            width: isVertical ? "auto" : "100%",
          }}
        >
          <canvas
            ref={canvasRef}
            className="block h-full w-full object-contain"
            aria-label="タイムラインプログラム映像"
          />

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

        {/* Transport Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => studio.setPlayheadMs(0)}
            title="先頭へ (Home)"
            aria-label="先頭へ"
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => studio.stepFrames(-1)}
            title="1 フレーム戻る (,)"
            aria-label="1フレーム戻る"
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={studio.togglePlayback}
            title="再生 / 一時停止 (Space)"
            aria-label={studio.isPlaying ? "一時停止" : "再生"}
            className={`flex h-7 w-8 items-center justify-center rounded-[3px] border ${
              studio.isPlaying
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {studio.isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => studio.stepFrames(1)}
            title="1 フレーム進む (.)"
            aria-label="1フレーム進む"
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => studio.setPlayheadMs(timeline.totalDurationMs)}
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
        </div>

        {/* Stereo L/R Level Meter */}
        <div className="hidden items-center gap-1.5 sm:flex" title="ステレオマスターレベル (L/R)">
          <Volume2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <div className="flex w-16 flex-col gap-0.5">
            <div className="h-[4px] w-full overflow-hidden rounded-[1px] bg-[var(--bg-canvas)]">
              <div
                className="h-full transition-[width] duration-75"
                style={{
                  width: `${meterLeftPct}%`,
                  backgroundColor:
                    meterLeftPct > 90
                      ? "var(--status-danger)"
                      : meterLeftPct > 72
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
                    meterRightPct > 90
                      ? "var(--status-danger)"
                      : meterRightPct > 72
                        ? "var(--status-warn)"
                        : "var(--status-ok)",
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
