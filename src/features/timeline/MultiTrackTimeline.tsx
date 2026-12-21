import {
  Eye,
  EyeOff,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  Plus,
  Scissors,
  SlidersVertical,
  Trash2,
} from "lucide-react";
import { type PointerEvent, useMemo, useRef, useState } from "react";
import { formatTrackDisplayName } from "../../app/studioTypes";
import {
  buildDeterministicWaveform,
  computeDuckingGainAtMs,
  formatRulerLabel,
  isTrackExcludedByMixPreset,
} from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  MediaAssetDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { AudioMixerPanel } from "./AudioMixerPanel";
import { notifyShuttleStop, resolveClipAudioFade, useAudioMixerState } from "./playbackEngine";

export interface MultiTrackTimelineProps {
  studio: StudioStateController;
  initialMixerOpen?: boolean;
}

interface TrackPalette {
  bg: string;
  bar: string;
  selected: string;
}

type ClipDragInteraction =
  | {
      kind: "move";
      fromTrackId: string;
      toTrackId: string;
      clipId: string;
      origStartMs: number;
      origDurationMs: number;
      startClientX: number;
      startClientY: number;
      currentStartMs: number;
      snapGuideMs: number | null;
      moved: boolean;
    }
  | {
      kind: "trim-left";
      trackId: string;
      clipId: string;
      origStartMs: number;
      origDurationMs: number;
      origSourceInMs: number;
      startClientX: number;
      currentStartMs: number;
      currentDurationMs: number;
      currentSourceInMs: number;
    }
  | {
      kind: "trim-right";
      trackId: string;
      clipId: string;
      origStartMs: number;
      origDurationMs: number;
      startClientX: number;
      currentDurationMs: number;
    };

function getTrackPalette(
  track: TimelineTrackDto_Serialize,
  clip?: TimelineClipDto_Serialize,
): TrackPalette {
  if (track.kind === "video") {
    const ext = clip?.sourcePath.split(".").pop()?.toLowerCase() ?? "";
    const isPhoto =
      clip?.name.toLowerCase().startsWith("photo:") ||
      ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "psd"].includes(ext);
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

function buildAudioClipWaveform(
  clip: TimelineClipDto_Serialize,
  asset: MediaAssetDto_Serialize | undefined,
  barCount: number,
): { id: string; amp: number; ratio: number }[] {
  const realPeaks = asset?.waveformPeaks.filter((v): v is number => typeof v === "number") ?? [];
  if (realPeaks.length > 0) {
    const bars: { id: string; amp: number; ratio: number }[] = [];
    const totalAssetDur = asset?.durationMs ?? Math.max(clip.durationMs, 1000);
    const startRatio = Math.min(0.95, Math.max(0, clip.sourceInMs / Math.max(1, totalAssetDur)));
    const spanRatio = Math.min(
      1 - startRatio,
      Math.max(0.05, clip.durationMs / Math.max(1, totalAssetDur)),
    );
    for (let i = 0; i < barCount; i += 1) {
      const ratio = i / Math.max(1, barCount);
      const peakPos = (startRatio + ratio * spanRatio) * (realPeaks.length - 1);
      const idx = Math.min(realPeaks.length - 1, Math.max(0, Math.round(peakPos)));
      bars.push({
        id: `${clip.id}-rp-${i}`,
        amp: Math.max(0.1, Math.min(1, realPeaks[idx])),
        ratio,
      });
    }
    return bars;
  }
  return buildDeterministicWaveform(clip.id, barCount);
}

export function MultiTrackTimeline({ studio, initialMixerOpen = false }: MultiTrackTimelineProps) {
  const lanesRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const [dragState, setDragState] = useState<ClipDragInteraction | null>(null);
  const [mixerOpen, setMixerOpen] = useState(initialMixerOpen);
  const mixerState = useAudioMixerState();
  const timeline = studio.timeline;

  // Order tracks cleanly: upper video tracks on top (V3 -> V2 -> V1), then Subtitle (S1), then Audio (A1, A2, A3)
  const { orderedTracks, firstAudioIndex } = useMemo(() => {
    if (!timeline) return { orderedTracks: [], firstAudioIndex: 0 };
    const videoTracks = timeline.tracks
      .filter((t) => t.kind === "video")
      .slice()
      .reverse();
    const subtitleTracks = timeline.tracks.filter((t) => t.kind === "subtitle");
    const audioTracks = timeline.tracks.filter(
      (t) => t.kind === "audio_bgm" || t.kind === "audio_ambient" || t.kind === "audio_sfx",
    );
    const upper = [...videoTracks, ...subtitleTracks];
    return {
      orderedTracks: [...upper, ...audioTracks],
      firstAudioIndex: upper.length,
    };
  }, [timeline]);

  if (!timeline) {
    return null;
  }

  const pxPerSecond = 38 * studio.timelineZoom;
  const minVisibleMs = Math.ceil((Math.max(1200, studio.viewportWidth - 180) / pxPerSecond) * 1000);
  const totalMs = Math.max(20000, minVisibleMs, timeline.totalDurationMs + 4000);
  const timelineWidthPx = Math.max(780, Math.round((totalMs / 1000) * pxPerSecond) + 80);
  const msToPx = (ms: number) => (ms / 1000) * pxPerSecond;
  const pxToMs = (px: number) => Math.round((px / pxPerSecond) * 1000);

  const headerWidthClass =
    studio.density === "desktop"
      ? "w-[168px]"
      : studio.density === "laptop"
        ? "w-[146px]"
        : "w-[116px]";
  const trackRowHeight = studio.density === "desktop" ? 42 : studio.density === "laptop" ? 36 : 31;

  const snapPointsMs = (): number[] => {
    const points = new Set<number>([0, Math.round(studio.playheadMs)]);
    for (const t of timeline.tracks) {
      for (const c of t.clips) {
        points.add(c.startMs);
        points.add(c.startMs + c.durationMs);
      }
      for (const cue of t.subtitleCues) {
        points.add(cue.startMs);
        points.add(cue.endMs);
      }
    }
    return [...points];
  };

  const applyMagneticSnap = (
    rawMs: number,
    clipDurationMs: number,
    ignoreClipId: string,
  ): { snappedMs: number; guideMs: number | null } => {
    const clamped = Math.max(0, Math.round(rawMs));
    if (!studio.snapEnabled) {
      return { snappedMs: clamped, guideMs: null };
    }
    const thresholdMs = Math.max(120, pxToMs(10));
    const candidates = snapPointsMs().filter((point) => {
      // Avoid snapping to the dragged clip's own current edges
      for (const t of timeline.tracks) {
        const own = t.clips.find((c) => c.id === ignoreClipId);
        if (own && (point === own.startMs || point === own.startMs + own.durationMs)) {
          return false;
        }
      }
      return true;
    });

    let bestDist = thresholdMs + 1;
    let snappedMs = clamped;
    let guideMs: number | null = null;

    for (const pt of candidates) {
      const startDist = Math.abs(clamped - pt);
      if (startDist < bestDist) {
        bestDist = startDist;
        snappedMs = pt;
        guideMs = pt;
      }
      const endDist = Math.abs(clamped + clipDurationMs - pt);
      if (endDist < bestDist && pt >= clipDurationMs) {
        bestDist = endDist;
        snappedMs = pt - clipDurationMs;
        guideMs = pt;
      }
    }
    return { snappedMs: Math.max(0, snappedMs), guideMs };
  };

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
    notifyShuttleStop();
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

  const resolveCompatibleTrackByDeltaY = (fromTrackId: string, deltaY: number): string => {
    const fromIdx = orderedTracks.findIndex((t) => t.id === fromTrackId);
    if (fromIdx < 0) return fromTrackId;
    const fromTrack = orderedTracks[fromIdx];
    const rowShift = Math.round(deltaY / trackRowHeight);
    const targetIdx = Math.max(0, Math.min(orderedTracks.length - 1, fromIdx + rowShift));
    const candidate = orderedTracks[targetIdx];
    if (
      candidate &&
      candidate.kind !== "subtitle" &&
      (candidate.kind === "video") === (fromTrack.kind === "video")
    ) {
      return candidate.id;
    }
    return fromTrackId;
  };

  const handleClipBodyPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    e.stopPropagation();

    // Blade tool: split immediately at clicked timestamp
    if (studio.timelineTool === "blade") {
      const el = lanesRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const offsetX = e.clientX - rect.left + el.scrollLeft;
        const clickMs = Math.round((offsetX / pxPerSecond) * 1000);
        if (clickMs > clip.startMs + 80 && clickMs < clip.startMs + clip.durationMs - 80) {
          void studio.splitTimelineClip(track.id, clip.id, clickMs);
          return;
        }
      }
    }

    studio.selectClip(track.id, clip.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      kind: "move",
      fromTrackId: track.id,
      toTrackId: track.id,
      clipId: clip.id,
      origStartMs: clip.startMs,
      origDurationMs: clip.durationMs,
      startClientX: e.clientX,
      startClientY: e.clientY,
      currentStartMs: clip.startMs,
      snapGuideMs: null,
      moved: false,
    });
  };

  const handleTrimLeftPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    e.stopPropagation();
    studio.selectClip(track.id, clip.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      kind: "trim-left",
      trackId: track.id,
      clipId: clip.id,
      origStartMs: clip.startMs,
      origDurationMs: clip.durationMs,
      origSourceInMs: clip.sourceInMs,
      startClientX: e.clientX,
      currentStartMs: clip.startMs,
      currentDurationMs: clip.durationMs,
      currentSourceInMs: clip.sourceInMs,
    });
  };

  const handleTrimRightPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    e.stopPropagation();
    studio.selectClip(track.id, clip.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      kind: "trim-right",
      trackId: track.id,
      clipId: clip.id,
      origStartMs: clip.startMs,
      origDurationMs: clip.durationMs,
      startClientX: e.clientX,
      currentDurationMs: clip.durationMs,
    });
  };

  const handleClipPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragState) return;
    const dx = e.clientX - dragState.startClientX;
    const deltaMs = pxToMs(dx);

    if (dragState.kind === "move") {
      const dy = e.clientY - dragState.startClientY;
      const moved = dragState.moved || Math.abs(dx) > 3 || Math.abs(dy) > 8;
      const rawStart = Math.max(0, dragState.origStartMs + deltaMs);
      const { snappedMs, guideMs } = applyMagneticSnap(
        rawStart,
        dragState.origDurationMs,
        dragState.clipId,
      );
      const toTrackId = resolveCompatibleTrackByDeltaY(dragState.fromTrackId, dy);
      setDragState({
        ...dragState,
        toTrackId,
        currentStartMs: snappedMs,
        snapGuideMs: guideMs,
        moved,
      });
      return;
    }

    if (dragState.kind === "trim-left") {
      const minDur = 200;
      const maxDelta = dragState.origDurationMs - minDur;
      const clampedDelta = Math.max(-dragState.origStartMs, Math.min(maxDelta, deltaMs));
      const nextStart = dragState.origStartMs + clampedDelta;
      const nextDur = dragState.origDurationMs - clampedDelta;
      const nextSourceIn = Math.max(0, dragState.origSourceInMs + clampedDelta);
      setDragState({
        ...dragState,
        currentStartMs: nextStart,
        currentDurationMs: nextDur,
        currentSourceInMs: nextSourceIn,
      });
      return;
    }

    if (dragState.kind === "trim-right") {
      const nextDur = Math.max(200, dragState.origDurationMs + deltaMs);
      setDragState({
        ...dragState,
        currentDurationMs: nextDur,
      });
    }
  };

  const handleClipPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragState) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const active = dragState;
    setDragState(null);

    if (active.kind === "move") {
      if (
        active.moved &&
        (active.currentStartMs !== active.origStartMs || active.toTrackId !== active.fromTrackId)
      ) {
        void studio.moveTimelineClip(
          active.fromTrackId,
          active.clipId,
          active.toTrackId,
          active.currentStartMs,
        );
      }
      return;
    }

    if (active.kind === "trim-left") {
      if (
        active.currentStartMs !== active.origStartMs ||
        active.currentDurationMs !== active.origDurationMs
      ) {
        void studio.trimTimelineClip(active.trackId, active.clipId, {
          startMs: active.currentStartMs,
          durationMs: active.currentDurationMs,
          sourceInMs: active.currentSourceInMs,
        });
      }
      return;
    }

    if (active.kind === "trim-right" && active.currentDurationMs !== active.origDurationMs) {
      void studio.trimTimelineClip(active.trackId, active.clipId, {
        durationMs: active.currentDurationMs,
      });
    }
  };

  const rulerStepSec = studio.timelineZoom >= 2 ? 1 : studio.timelineZoom >= 1 ? 2 : 5;
  const rulerTicks: number[] = [];
  for (let sec = 0; sec <= Math.ceil(totalMs / 1000) + 1; sec += rulerStepSec) {
    rulerTicks.push(sec * 1000);
  }

  const hasAnyContent = timeline.tracks.some(
    (track) => track.clips.length > 0 || track.subtitleCues.length > 0,
  );

  const canSplitAtPlayhead = timeline.tracks.some(
    (track) =>
      track.kind !== "subtitle" &&
      track.clips.some(
        (clip) =>
          studio.playheadMs > clip.startMs && studio.playheadMs < clip.startMs + clip.durationMs,
      ),
  );

  return (
    <section
      aria-label="マルチトラックタイムライン"
      className="flex min-h-[210px] flex-1 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* Timeline Toolbar (28px) */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => studio.setTimelineTool("select")}
            aria-pressed={studio.timelineTool === "select"}
            title="選択・移動・トリムツール (V)"
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] px-1.5 ${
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
            title="クリック分割ツール (B)"
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] px-1.5 ${
              studio.timelineTool === "blade"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Scissors className="h-3 w-3" />
            <span>ブレード</span>
          </button>

          <button
            type="button"
            disabled={!canSplitAtPlayhead}
            onClick={() => void studio.splitClipAtPlayhead()}
            title="プレイヘッド位置でクリップを分割 (B / Cmd+B)"
            aria-label="プレイヘッドで分割"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Scissors className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>現在位置で分割</span>
          </button>

          <button
            type="button"
            disabled={!studio.selectedClipId}
            onClick={() => void studio.removeSelectedTimelineClip()}
            title="選択中のクリップを削除 (Delete)"
            aria-label="選択クリップを削除"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--status-danger)] hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" />
            <span>削除</span>
          </button>

          <button
            type="button"
            onClick={() => studio.setSnapEnabled(!studio.snapEnabled)}
            aria-pressed={studio.snapEnabled}
            title="スナップ切替 (S)"
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] px-1.5 ${
              studio.snapEnabled
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Magnet className="h-3 w-3" />
            <span>スナップ</span>
          </button>

          <span className="mx-1 h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />

          <button
            type="button"
            onClick={() => void studio.addTrack("video")}
            className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
            <span>映像</span>
          </button>
          <button
            type="button"
            onClick={() => void studio.addTrack("subtitle")}
            className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
            <span>字幕</span>
          </button>
          <button
            type="button"
            onClick={() => void studio.addTrack("audio_sfx")}
            className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3 w-3" />
            <span>音声</span>
          </button>
        </div>

        {/* Zoom Slider */}
        <div className="flex shrink-0 items-center gap-1.5">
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

          <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-default)]" />

          <button
            type="button"
            data-testid="toggle-audio-mixer"
            aria-pressed={mixerOpen}
            onClick={() => setMixerOpen((open) => !open)}
            title="Fairlight オーディオミキサーを開閉"
            className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              mixerOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SlidersVertical className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>ミキサー</span>
          </button>
        </div>
      </div>

      {/* Track Headers + Scrollable Lanes + Optional Fairlight Audio Mixer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!(mixerOpen && studio.density === "compact") && (
          <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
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
                const excludedByPreset = isTrackExcludedByMixPreset(
                  track,
                  timeline.activeMixPreset,
                );
                const isAudio =
                  track.kind === "audio_bgm" ||
                  track.kind === "audio_ambient" ||
                  track.kind === "audio_sfx";
                const displayLabel = formatTrackDisplayName(track, studio.density === "compact");

                return (
                  <div
                    key={track.id}
                    style={{ height: `${trackRowHeight}px` }}
                    className={`relative flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] pl-2.5 pr-1.5 text-[11px] ${
                      idx === firstAudioIndex ? "border-t-2 border-t-[var(--border-default)]" : ""
                    } ${excludedByPreset || !track.visible ? "opacity-55" : ""}`}
                  >
                    <span
                      className="absolute bottom-0 left-0 top-0 w-[3px]"
                      style={{ backgroundColor: palette.bar }}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-[var(--text-primary)]">
                        {displayLabel}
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
                            aria-label={`${displayLabel} ミュート`}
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
                            aria-label={`${displayLabel} ソロ`}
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
                          aria-label={`${displayLabel} 可視切替`}
                          aria-pressed={track.visible}
                          onClick={() => void studio.toggleTrackVisible(track.id)}
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] ${
                            !track.visible
                              ? "text-[var(--text-muted)]"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {!track.visible ? (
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
              <div style={{ width: `${timelineWidthPx}px`, minWidth: "100%" }} className="relative">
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
                  const excludedByPreset = isTrackExcludedByMixPreset(
                    track,
                    timeline.activeMixPreset,
                  );
                  const isAudio =
                    track.kind === "audio_bgm" ||
                    track.kind === "audio_ambient" ||
                    track.kind === "audio_sfx";
                  const isDropTarget =
                    dragState?.kind === "move" &&
                    dragState.moved &&
                    dragState.toTrackId === track.id &&
                    dragState.fromTrackId !== track.id;

                  return (
                    <div
                      key={track.id}
                      style={{ height: `${trackRowHeight}px` }}
                      className={`relative border-b border-[var(--border-subtle)] ${
                        idx === firstAudioIndex ? "border-t-2 border-t-[var(--border-default)]" : ""
                      } ${track.muted || !track.visible || excludedByPreset ? "opacity-45" : ""} ${
                        isDropTarget ? "bg-[var(--accent-tint)]/40" : ""
                      }`}
                    >
                      {/* Video & Audio Clips */}
                      {track.clips.map((clip) => {
                        const palette = getTrackPalette(track, clip);
                        const isSelected = studio.selectedClipId === clip.id;
                        const isDraggingThis = dragState?.clipId === clip.id;

                        const displayStartMs =
                          isDraggingThis && dragState.kind === "move"
                            ? dragState.currentStartMs
                            : isDraggingThis && dragState.kind === "trim-left"
                              ? dragState.currentStartMs
                              : clip.startMs;

                        const displayDurationMs =
                          isDraggingThis &&
                          (dragState.kind === "trim-left" || dragState.kind === "trim-right")
                            ? dragState.currentDurationMs
                            : clip.durationMs;

                        const leftPx = msToPx(displayStartMs);
                        const widthPx = Math.max(24, msToPx(displayDurationMs));
                        const matchedAsset = isAudio
                          ? studio.mediaAssets.find((asset) => asset.path === clip.sourcePath)
                          : undefined;
                        const waveBars = isAudio
                          ? buildAudioClipWaveform(
                              clip,
                              matchedAsset,
                              Math.max(16, Math.min(64, Math.floor(widthPx / 5))),
                            )
                          : [];

                        return (
                          <div
                            key={clip.id}
                            style={{
                              left: `${leftPx}px`,
                              width: `${widthPx}px`,
                              backgroundColor: palette.bg,
                              borderColor: isSelected ? palette.selected : "var(--border-default)",
                            }}
                            className={`group absolute bottom-[3px] top-[3px] overflow-hidden rounded-[2px] border text-left select-none ${
                              isDraggingThis
                                ? "z-30 shadow-lg ring-1 ring-[var(--accent-focus)]"
                                : "z-10"
                            }`}
                          >
                            {/* Main Clip Body Interactive Button */}
                            <button
                              type="button"
                              aria-label={`${clip.name} (${formatRulerLabel(displayStartMs)})`}
                              onPointerDown={(e) => handleClipBodyPointerDown(e, track, clip)}
                              onPointerMove={handleClipPointerMove}
                              onPointerUp={handleClipPointerUp}
                              className={`absolute inset-0 block h-full w-full border-0 bg-transparent p-0 text-left ${
                                studio.timelineTool === "blade"
                                  ? "cursor-crosshair"
                                  : "cursor-grab active:cursor-grabbing"
                              }`}
                            />

                            {/* Top 2px Family Accent Bar */}
                            <span
                              className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
                              style={{ backgroundColor: palette.bar }}
                            />

                            {/* Left Edge Trim Handle */}
                            <button
                              type="button"
                              aria-label={`${clip.name} の左端をトリム`}
                              onPointerDown={(e) => handleTrimLeftPointerDown(e, track, clip)}
                              onPointerMove={handleClipPointerMove}
                              onPointerUp={handleClipPointerUp}
                              title="左端ドラッグで開始位置をトリム"
                              className="absolute bottom-0 left-0 top-0 z-20 w-[7px] cursor-ew-resize border-0 bg-transparent p-0 hover:bg-white/20"
                            />

                            {/* Right Edge Trim Handle */}
                            <button
                              type="button"
                              aria-label={`${clip.name} の右端をトリム`}
                              onPointerDown={(e) => handleTrimRightPointerDown(e, track, clip)}
                              onPointerMove={handleClipPointerMove}
                              onPointerUp={handleClipPointerUp}
                              title="右端ドラッグで尺をトリム"
                              className="absolute bottom-0 right-0 top-0 z-20 w-[7px] cursor-ew-resize border-0 bg-transparent p-0 hover:bg-white/20"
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

                            {/* Clip Label + FX Badge */}
                            <div className="pointer-events-none relative z-10 flex items-center justify-between gap-1 px-2 pt-0.5">
                              <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                                {clip.name}
                              </span>
                              {clip.effects.length > 0 && (
                                <span className="shrink-0 rounded-[2px] bg-[#141518]/75 px-1 text-[8px] font-semibold text-[#ab87e3] tabular-nums">
                                  FX {clip.effects.length}
                                </span>
                              )}
                            </div>

                            {/* Keyframe Diamond Markers */}
                            {clip.keyframes.length > 0 && (
                              <div className="pointer-events-none absolute inset-x-0 bottom-[2px] z-10 h-2">
                                {clip.keyframes.map((kf) => {
                                  const pct = Math.max(
                                    2,
                                    Math.min(98, (kf.timeMs / Math.max(1, clip.durationMs)) * 100),
                                  );
                                  return (
                                    <span
                                      key={kf.id}
                                      style={{ left: `${pct}%` }}
                                      title={`KF ${kf.property} @ ${kf.timeMs}ms`}
                                      className="absolute top-0 h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-[#f0c05a]"
                                    />
                                  );
                                })}
                              </div>
                            )}

                            {/* Audio Real 64-Point Waveform + Ducking Attenuation + Fade Envelopes */}
                            {isAudio && (
                              <>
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
                                    const isDucked = duckGain < 0.92;
                                    const scaledPct = Math.max(
                                      10,
                                      Math.round(bar.amp * duckGain * 100),
                                    );
                                    return (
                                      <span
                                        key={bar.id}
                                        style={{
                                          height: `${scaledPct}%`,
                                          backgroundColor: isDucked ? "#d9a441" : palette.bar,
                                        }}
                                        className="min-w-[2px] flex-1 opacity-80"
                                      />
                                    );
                                  })}
                                </div>
                                {(() => {
                                  const fade = resolveClipAudioFade(clip.id, mixerState);
                                  const fadeInWidthPx =
                                    fade.fadeInMs > 0
                                      ? Math.min(widthPx * 0.5, Math.max(6, msToPx(fade.fadeInMs)))
                                      : 0;
                                  const fadeOutWidthPx =
                                    fade.fadeOutMs > 0
                                      ? Math.min(widthPx * 0.5, Math.max(6, msToPx(fade.fadeOutMs)))
                                      : 0;
                                  return (
                                    <>
                                      {fadeInWidthPx > 0 && (
                                        <span
                                          title={`フェードイン ${fade.fadeInMs}ms`}
                                          style={{ width: `${fadeInWidthPx}px` }}
                                          className="pointer-events-none absolute bottom-0 left-0 top-[2px] border-r border-white/25 bg-[#0e1013]/45 [clip-path:polygon(0_0,100%_0,0_100%)]"
                                        />
                                      )}
                                      {fadeOutWidthPx > 0 && (
                                        <span
                                          title={`フェードアウト ${fade.fadeOutMs}ms`}
                                          style={{ width: `${fadeOutWidthPx}px` }}
                                          className="pointer-events-none absolute bottom-0 right-0 top-[2px] border-l border-white/25 bg-[#0e1013]/45 [clip-path:polygon(0_0,100%_0,100%_100%)]"
                                        />
                                      )}
                                    </>
                                  );
                                })()}
                              </>
                            )}
                          </div>
                        );
                      })}

                      {/* Subtitle Track Cues */}
                      {track.kind === "subtitle" &&
                        track.subtitleCues.map((cue) => {
                          const palette = getTrackPalette(track);
                          const isSelectedCue = studio.selectedSubtitleCueId === cue.id;
                          const leftPx = msToPx(cue.startMs);
                          const widthPx = Math.max(
                            36,
                            msToPx(Math.max(400, cue.endMs - cue.startMs)),
                          );
                          return (
                            <button
                              key={cue.id}
                              type="button"
                              onClick={() => {
                                studio.setSelectedSubtitleCueId(cue.id);
                                studio.setPlayheadMs(cue.startMs);
                              }}
                              style={{
                                left: `${leftPx}px`,
                                width: `${widthPx}px`,
                                backgroundColor: palette.bg,
                                borderColor: isSelectedCue ? palette.selected : palette.bar,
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

                {/* Clean Empty Timeline Guidance */}
                {!hasAnyContent && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 top-[22px] flex items-center justify-center">
                    <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
                      メディアプールから写真・動画・音声を追加するとここへ順番に並びます
                    </span>
                  </div>
                )}

                {/* Magnetic Snap Guide Line */}
                {dragState?.kind === "move" && dragState.snapGuideMs !== null && (
                  <div
                    style={{ left: `${msToPx(dragState.snapGuideMs)}px` }}
                    className="pointer-events-none absolute bottom-0 top-0 z-20 w-[1px] bg-[var(--accent-focus)]"
                  />
                )}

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
        )}

        {mixerOpen && <AudioMixerPanel studio={studio} compact={studio.density === "compact"} />}
      </div>
    </section>
  );
}
