import { Eye, EyeOff, Magnet, Maximize2, Minus, MousePointer2, Plus, Scissors } from "lucide-react";
import { type PointerEvent, useRef } from "react";
import {
  buildDeterministicWaveform,
  computeDuckingGainAtMs,
  formatRulerLabel,
  isTrackExcludedByMixPreset,
} from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  TimelineClipDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";

export interface MultiTrackTimelineProps {
  studio: StudioStateController;
}

interface TrackPalette {
  bg: string;
  bar: string;
  selected: string;
}

function getTrackPalette(
  track: TimelineTrackDto_Serialize,
  clip?: TimelineClipDto_Serialize,
): TrackPalette {
  if (track.kind === "video") {
    const isPhoto =
      clip?.name.toLowerCase().startsWith("photo:") ||
      clip?.sourcePath.includes("/photo/") ||
      clip?.sourcePath.includes("composite");
    if (isPhoto) {
      return {
        bg: "var(--track-photo-bg)",
        bar: "var(--track-photo-bar)",
        selected: "var(--track-photo-sel)",
      };
    }
    return {
      bg: "var(--track-video-bg)",
      bar: "var(--track-video-bar)",
      selected: "var(--track-video-sel)",
    };
  }
  if (track.kind === "subtitle") {
    return {
      bg: "var(--track-subtitle-bg)",
      bar: "var(--track-subtitle-bar)",
      selected: "var(--track-subtitle-sel)",
    };
  }
  if (track.kind === "audio_bgm") {
    return {
      bg: "var(--track-bgm-bg)",
      bar: "var(--track-bgm-bar)",
      selected: "var(--track-bgm-sel)",
    };
  }
  if (track.kind === "audio_ambient") {
    return {
      bg: "var(--track-ambient-bg)",
      bar: "var(--track-ambient-bar)",
      selected: "var(--track-ambient-sel)",
    };
  }
  return {
    bg: "var(--track-sfx-bg)",
    bar: "var(--track-sfx-bar)",
    selected: "var(--track-sfx-sel)",
  };
}

export function MultiTrackTimeline({ studio }: MultiTrackTimelineProps) {
  const lanesRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const timeline = studio.timeline;

  if (!timeline) {
    return null;
  }

  const totalMs = Math.max(15000, timeline.totalDurationMs);
  const pxPerSecond = 38 * studio.timelineZoom;
  const timelineWidthPx = Math.max(760, Math.round((totalMs / 1000) * pxPerSecond) + 80);
  const msToPx = (ms: number) => (ms / 1000) * pxPerSecond;

  const headerWidthClass =
    studio.density === "desktop"
      ? "w-[168px]"
      : studio.density === "laptop"
        ? "w-[146px]"
        : "w-[122px]";
  const trackRowHeight = studio.density === "desktop" ? 42 : studio.density === "laptop" ? 36 : 31;

  const updatePlayheadFromClientX = (clientX: number) => {
    const el = lanesRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const offsetX = clientX - rect.left + el.scrollLeft;
    const nextMs = Math.max(0, Math.min(totalMs, Math.round((offsetX / pxPerSecond) * 1000)));
    studio.setPlayheadMs(nextMs);
  };

  const onRulerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    studio.setIsPlaying(false);
    updatePlayheadFromClientX(e.clientX);
  };

  const onRulerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    updatePlayheadFromClientX(e.clientX);
  };

  const onRulerPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    scrubbingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const rulerStepSec = studio.timelineZoom >= 2 ? 1 : studio.timelineZoom >= 1 ? 2 : 5;
  const rulerTicks: number[] = [];
  for (let sec = 0; sec <= Math.ceil(totalMs / 1000) + 1; sec += rulerStepSec) {
    rulerTicks.push(sec * 1000);
  }

  const videoAndSubtitleTracks = timeline.tracks.filter(
    (t) => t.kind === "video" || t.kind === "subtitle",
  );
  const audioTracks = timeline.tracks.filter(
    (t) => t.kind === "audio_bgm" || t.kind === "audio_ambient" || t.kind === "audio_sfx",
  );
  const orderedTracks = [...videoAndSubtitleTracks, ...audioTracks];
  const firstAudioIndex = videoAndSubtitleTracks.length;

  return (
    <section
      aria-label="マルチトラックタイムライン"
      className="flex min-h-[210px] flex-1 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* Timeline Toolbar (28px) */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => studio.setTimelineTool("select")}
            aria-pressed={studio.timelineTool === "select"}
            title="選択ツール (V)"
            className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 ${
              studio.timelineTool === "select"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <MousePointer2 className="h-3 w-3" />
            <span>選択</span>
          </button>

          <button
            type="button"
            onClick={() => studio.setTimelineTool("blade")}
            aria-pressed={studio.timelineTool === "blade"}
            title="分割ツール (B)"
            className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 ${
              studio.timelineTool === "blade"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Scissors className="h-3 w-3" />
            <span>分割</span>
          </button>

          <button
            type="button"
            onClick={() => studio.setSnapEnabled(!studio.snapEnabled)}
            aria-pressed={studio.snapEnabled}
            title="スナップ切替 (S)"
            className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 ${
              studio.snapEnabled
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Magnet className="h-3 w-3" />
            <span>スナップ</span>
          </button>

          <span className="mx-1 h-3.5 w-[1px] bg-[var(--border-default)]" />

          <button
            type="button"
            onClick={() => void studio.addTrack("video")}
            className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
            <span>映像トラック</span>
          </button>
          <button
            type="button"
            onClick={() => void studio.addTrack("audio_sfx")}
            className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
            <span>音声トラック</span>
          </button>
        </div>

        {/* Zoom Slider */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="タイムライン縮小"
            onClick={() =>
              studio.setTimelineZoom(Math.max(0.5, Number((studio.timelineZoom / 1.25).toFixed(2))))
            }
            className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Minus className="h-3 w-3" />
          </button>
          <input
            type="range"
            min={0.5}
            max={4}
            step={0.1}
            value={studio.timelineZoom}
            aria-label="タイムラインズーム"
            onChange={(e) => studio.setTimelineZoom(Number.parseFloat(e.target.value))}
            className="st-range w-24"
          />
          <button
            type="button"
            aria-label="タイムライン拡大"
            onClick={() =>
              studio.setTimelineZoom(Math.min(4, Number((studio.timelineZoom * 1.25).toFixed(2))))
            }
            className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => studio.setTimelineZoom(1)}
            title="全体フィット"
            className="flex h-5 items-center gap-0.5 rounded-[2px] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Track Headers + Scrollable Lanes */}
      <div className="flex min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {/* Left Track Headers Column */}
        <div
          className={`${headerWidthClass} shrink-0 border-r border-[var(--border-default)] bg-[var(--bg-panel)]`}
        >
          {/* Ruler Header Corner */}
          <div className="flex h-[22px] items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-muted)]">
            <span>トラック</span>
            <span className="tabular-nums">{timeline.fps}fps</span>
          </div>

          {orderedTracks.map((track, idx) => {
            const palette = getTrackPalette(track);
            const excludedByPreset = isTrackExcludedByMixPreset(track, timeline.activeMixPreset);
            const isAudio =
              track.kind === "audio_bgm" ||
              track.kind === "audio_ambient" ||
              track.kind === "audio_sfx";

            return (
              <div
                key={track.id}
                style={{ height: `${trackRowHeight}px` }}
                className={`relative flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] pl-2.5 pr-1.5 text-[11px] ${
                  idx === firstAudioIndex ? "border-t-2 border-t-[var(--border-default)]" : ""
                } ${excludedByPreset ? "opacity-55" : ""}`}
              >
                <span
                  className="absolute bottom-0 left-0 top-0 w-[3px]"
                  style={{ backgroundColor: palette.bar }}
                />

                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[var(--text-primary)]">
                    {studio.density === "compact" ? track.id.toUpperCase() : track.name}
                  </div>
                  {excludedByPreset && (
                    <div className="truncate text-[9px] text-[var(--status-warn)]">
                      プリセット除外
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  {isAudio ? (
                    <>
                      <button
                        type="button"
                        aria-label={`${track.name} ミュート`}
                        aria-pressed={track.muted}
                        onClick={() => studio.toggleTrackMute(track.id)}
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] text-[10px] font-semibold ${
                          track.muted
                            ? "bg-[var(--status-danger)] text-white"
                            : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        aria-label={`${track.name} ソロ`}
                        aria-pressed={track.solo}
                        onClick={() => studio.toggleTrackSolo(track.id)}
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] text-[10px] font-semibold ${
                          track.solo
                            ? "bg-[var(--status-warn)] text-[#141518]"
                            : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        S
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      aria-label={`${track.name} 可視切替`}
                      aria-pressed={!track.muted}
                      onClick={() => studio.toggleTrackMute(track.id)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] ${
                        track.muted
                          ? "text-[var(--text-muted)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {track.muted ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Right Scrollable Ruler & Clip Lanes */}
        <div
          ref={lanesRef}
          className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden bg-[var(--bg-canvas)]"
        >
          <div style={{ width: `${timelineWidthPx}px` }} className="relative">
            {/* Time Ruler (22px) */}
            <div
              onPointerDown={onRulerPointerDown}
              onPointerMove={onRulerPointerMove}
              onPointerUp={onRulerPointerUp}
              role="slider"
              aria-label="タイムライン再生位置"
              aria-valuemin={0}
              aria-valuemax={totalMs}
              aria-valuenow={Math.round(studio.playheadMs)}
              tabIndex={0}
              className="relative h-[22px] cursor-ew-resize border-b border-[var(--border-default)] bg-[var(--bg-surface)]"
            >
              {rulerTicks.map((tickMs) => (
                <div
                  key={tickMs}
                  style={{ left: `${msToPx(tickMs)}px` }}
                  className="pointer-events-none absolute bottom-0 top-0 flex flex-col justify-between border-l border-[var(--border-default)] pl-1"
                >
                  <span className="text-[9px] text-[var(--text-muted)] tabular-nums">
                    {formatRulerLabel(tickMs)}
                  </span>
                </div>
              ))}
            </div>

            {/* Track Lanes */}
            {orderedTracks.map((track, idx) => {
              const excludedByPreset = isTrackExcludedByMixPreset(track, timeline.activeMixPreset);
              const isAudio =
                track.kind === "audio_bgm" ||
                track.kind === "audio_ambient" ||
                track.kind === "audio_sfx";

              return (
                <div
                  key={track.id}
                  style={{ height: `${trackRowHeight}px` }}
                  className={`relative border-b border-[var(--border-subtle)] ${
                    idx === firstAudioIndex ? "border-t-2 border-t-[var(--border-default)]" : ""
                  } ${track.muted || excludedByPreset ? "opacity-45" : ""}`}
                >
                  {/* Video & Audio Clips */}
                  {track.clips.map((clip) => {
                    const palette = getTrackPalette(track, clip);
                    const isSelected = studio.selectedClipId === clip.id;
                    const leftPx = msToPx(clip.startMs);
                    const widthPx = Math.max(24, msToPx(clip.durationMs));
                    const waveBars = isAudio
                      ? buildDeterministicWaveform(
                          clip.id,
                          Math.max(16, Math.min(64, Math.floor(widthPx / 6))),
                        )
                      : [];

                    return (
                      <button
                        key={clip.id}
                        type="button"
                        onClick={() => studio.selectClip(track.id, clip.id)}
                        style={{
                          left: `${leftPx}px`,
                          width: `${widthPx}px`,
                          backgroundColor: palette.bg,
                          borderColor: isSelected ? palette.selected : "var(--border-default)",
                        }}
                        className="absolute bottom-[3px] top-[3px] overflow-hidden rounded-[2px] border text-left transition-colors"
                      >
                        {/* Top 2px Family Accent Bar */}
                        <span
                          className="absolute inset-x-0 top-0 h-[2px]"
                          style={{ backgroundColor: palette.bar }}
                        />

                        {/* Transition In Badge */}
                        {clip.transitionIn && (
                          <span
                            title={`トランジション: ${clip.transitionIn.kind} (${clip.transitionIn.durationMs}ms)`}
                            style={{
                              width: `${Math.max(10, msToPx(clip.transitionIn.durationMs))}px`,
                            }}
                            className="pointer-events-none absolute bottom-0 left-0 top-[2px] border-r border-white/30 bg-white/10"
                          />
                        )}

                        {/* Clip Label */}
                        <span className="relative z-10 block truncate px-1.5 pt-0.5 text-[10px] font-medium text-[var(--text-primary)]">
                          {clip.name}
                        </span>

                        {/* Audio Waveform + Ducking Envelope */}
                        {isAudio && (
                          <div className="pointer-events-none absolute inset-x-1 bottom-0.5 top-3.5 flex items-end gap-[1px]">
                            {waveBars.map((bar) => {
                              const sampleMs = clip.startMs + bar.ratio * clip.durationMs;
                              const duckGain = computeDuckingGainAtMs(
                                track.id,
                                sampleMs,
                                timeline.tracks,
                                timeline.duckingRules,
                                timeline.activeMixPreset,
                              );
                              const scaledPct = Math.max(12, Math.round(bar.amp * duckGain * 100));
                              return (
                                <span
                                  key={bar.id}
                                  style={{
                                    height: `${scaledPct}%`,
                                    backgroundColor: palette.bar,
                                  }}
                                  className="min-w-[2px] flex-1 opacity-75"
                                />
                              );
                            })}
                          </div>
                        )}
                      </button>
                    );
                  })}

                  {/* Subtitle Track Cues */}
                  {track.kind === "subtitle" &&
                    track.subtitleCues.map((cue) => {
                      const palette = getTrackPalette(track);
                      const leftPx = msToPx(cue.startMs);
                      const widthPx = Math.max(36, msToPx(Math.max(500, cue.endMs - cue.startMs)));
                      return (
                        <button
                          key={cue.id}
                          type="button"
                          onClick={() => studio.setPlayheadMs(cue.startMs)}
                          style={{
                            left: `${leftPx}px`,
                            width: `${widthPx}px`,
                            backgroundColor: palette.bg,
                            borderColor: palette.bar,
                          }}
                          className="absolute bottom-[3px] top-[3px] overflow-hidden rounded-[2px] border px-1.5 text-left"
                        >
                          <span
                            className="absolute inset-x-0 top-0 h-[2px]"
                            style={{ backgroundColor: palette.bar }}
                          />
                          <span className="block truncate text-[10px] font-medium text-[#f2e2c4]">
                            {cue.text}
                          </span>
                        </button>
                      );
                    })}
                </div>
              );
            })}

            {/* Playhead Line (#e05a5a) penetrating ruler and all tracks */}
            <div
              style={{ left: `${msToPx(studio.playheadMs)}px` }}
              className="pointer-events-none absolute bottom-0 top-0 z-20 w-[1px] bg-[var(--status-danger)]"
            >
              <div className="absolute -left-[5px] top-0 h-[10px] w-[11px] bg-[var(--status-danger)] [clip-path:polygon(0_0,100%_0,100%_55%,50%_100%,0_55%)]" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
