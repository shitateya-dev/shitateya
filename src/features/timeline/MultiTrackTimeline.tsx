import {
  Activity,
  Bookmark,
  Eye,
  EyeOff,
  Layers,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  Plus,
  Scissors,
  SlidersVertical,
  Trash2,
} from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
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
import {
  type AdjustmentClipSpec,
  collectTimelineSnapPoints,
  computeSpeedRampSummary,
  findTransitionStyleMeta,
  proEditsStoreActions,
  resolveAudioSplitWindow,
  snapPlayheadToMarkersAndPoints,
  summarizeAdjustmentEffects,
  useProEditsState,
} from "./proEditsStore";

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
    }
  | {
      kind: "adj-move";
      adjId: string;
      origStartMs: number;
      origDurationMs: number;
      startClientX: number;
      currentStartMs: number;
      snapGuideMs: number | null;
      moved: boolean;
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
  const [rulerSnapGuideMs, setRulerSnapGuideMs] = useState<number | null>(null);
  const [mixerOpen, setMixerOpen] = useState(initialMixerOpen);
  const mixerState = useAudioMixerState();
  const proEdits = useProEditsState();
  const timeline = studio.timeline;

  // Bind 'M' shortcut to drop a manual timeline marker at the playhead
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key.toLowerCase() === "m") {
        event.preventDefault();
        proEditsStoreActions.addManualMarker(studio.playheadMs);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studio.playheadMs]);

  // Order tracks cleanly: upper video tracks on top (V3 -> V2 -> V1), then Subtitle (S1), then Audio (A1, A2, A3)
  const { orderedTracks, firstAudioIndex, videoTrackCount } = useMemo(() => {
    if (!timeline) return { orderedTracks: [], firstAudioIndex: 0, videoTrackCount: 0 };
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
      videoTrackCount: videoTracks.length,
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

  const adjustmentRowHeight = 28;
  const hasAdjustmentClips = proEdits.adjustmentClips.length > 0;
  const beatMarkerCount = proEdits.markers.filter((m) => m.kind === "beat").length;

  const snapPointsMs = (ignoreClipId?: string): number[] =>
    collectTimelineSnapPoints(
      timeline,
      studio.playheadMs,
      proEdits.markers,
      proEdits.adjustmentClips,
      ignoreClipId,
    );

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
    const candidates = snapPointsMs(ignoreClipId);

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
    const rawMs = Math.max(0, Math.min(totalMs, Math.round((offsetX / pxPerSecond) * 1000)));
    const markerAndClipPoints = collectTimelineSnapPoints(
      timeline,
      0,
      proEdits.markers,
      proEdits.adjustmentClips,
    );
    const { snappedMs, guideMs } = snapPlayheadToMarkersAndPoints(
      rawMs,
      markerAndClipPoints,
      Math.max(90, pxToMs(7)),
      studio.snapEnabled,
    );
    setRulerSnapGuideMs(guideMs);
    studio.setPlayheadMs(Math.max(0, Math.min(totalMs, snappedMs)));
  };

  const handleDetectBeatsToolbar = () => {
    const bgmTrack = timeline.tracks.find((t) => t.kind === "audio_bgm");
    const firstBgmClip = bgmTrack?.clips[0];
    const matchedAsset = firstBgmClip
      ? studio.mediaAssets.find((a) => a.path === firstBgmClip.sourcePath)
      : undefined;
    const durationMs =
      firstBgmClip?.durationMs ?? Math.max(8000, timeline.totalDurationMs || 12000);
    void proEditsStoreActions.detectBeatsToMarkers({
      projectId: studio.project?.id,
      sourcePath: firstBgmClip?.sourcePath,
      sourceName: firstBgmClip?.name ?? "タイムライン BGM",
      timelineOffsetMs: firstBgmClip?.startMs ?? 0,
      durationMs,
      targetBpm: proEdits.beatTargetBpm,
      sensitivity: proEdits.beatSensitivity,
      waveformPeaks: matchedAsset?.waveformPeaks.filter((v): v is number => typeof v === "number"),
      replaceExistingBeats: true,
    });
  };

  const handleAdjustmentPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    adj: AdjustmentClipSpec,
  ) => {
    e.stopPropagation();
    proEditsStoreActions.selectAdjustmentClip(adj.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      kind: "adj-move",
      adjId: adj.id,
      origStartMs: adj.startMs,
      origDurationMs: adj.durationMs,
      startClientX: e.clientX,
      currentStartMs: adj.startMs,
      snapGuideMs: null,
      moved: false,
    });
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
    setRulerSnapGuideMs(null);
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
      return;
    }

    if (dragState.kind === "adj-move") {
      const moved = dragState.moved || Math.abs(dx) > 3;
      const rawStart = Math.max(0, dragState.origStartMs + deltaMs);
      const { snappedMs, guideMs } = applyMagneticSnap(
        rawStart,
        dragState.origDurationMs,
        dragState.adjId,
      );
      setDragState({
        ...dragState,
        currentStartMs: snappedMs,
        snapGuideMs: guideMs,
        moved,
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

    if (active.kind === "adj-move") {
      if (active.moved && active.currentStartMs !== active.origStartMs) {
        proEditsStoreActions.updateAdjustmentClip(active.adjId, {
          startMs: active.currentStartMs,
        });
      }
      return;
    }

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

  const hasAnyContent =
    proEdits.adjustmentClips.length > 0 ||
    timeline.tracks.some((track) => track.clips.length > 0 || track.subtitleCues.length > 0);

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

          <span className="mx-1 h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />

          <button
            type="button"
            data-testid="add-marker-btn"
            onClick={() => proEditsStoreActions.addManualMarker(studio.playheadMs)}
            title="現在位置にマーカーを追加 (M)"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
          >
            <Bookmark className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>+ マーカー (M)</span>
          </button>

          <button
            type="button"
            data-testid="detect-beats-btn"
            disabled={proEdits.detectingBeats}
            onClick={handleDetectBeatsToolbar}
            title="BGM からビートマーカーを自動検出"
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] transition-colors ${
              beatMarkerCount > 0
                ? "border-[#f59e0b]/70 bg-[#f59e0b]/15 text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[#f59e0b]"
            }`}
          >
            <Activity className="h-3 w-3 text-[#f59e0b]" />
            <span>ビート検出</span>
            {beatMarkerCount > 0 && (
              <span className="text-[9px] text-[#f59e0b] tabular-nums">{beatMarkerCount}</span>
            )}
          </button>

          <button
            type="button"
            data-testid="add-adjustment-clip-btn"
            onClick={() => proEditsStoreActions.addAdjustmentClip(studio.playheadMs, 2000)}
            title="現在位置に調整クリップ帯を追加"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[#8a63c6]/80 bg-[#342847]/80 px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[#a882ff] hover:bg-[#3f3157]"
          >
            <Layers className="h-3 w-3 text-[#c4a7ff]" />
            <span>+ 調整クリップ</span>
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

              {/* Dedicated Adjustment Clip Header Row (Top of Video Tracks) */}
              {hasAdjustmentClips && (
                <div
                  data-testid="adjustment-track-header"
                  style={{ height: `${adjustmentRowHeight}px` }}
                  className="relative flex items-center justify-between gap-1 border-b border-[var(--border-default)] bg-[#231d2e] pl-2.5 pr-1.5 text-[10px]"
                >
                  <span className="absolute bottom-0 left-0 top-0 w-[3px] bg-[#a882ff]" />
                  <div className="flex min-w-0 items-center gap-1">
                    <Layers className="h-3 w-3 shrink-0 text-[#c4a7ff]" />
                    <span className="truncate font-semibold text-[#dfd2ff]">ADJ 調整</span>
                  </div>
                  <span className="shrink-0 text-[9px] text-[#a882ff] tabular-nums">
                    {proEdits.adjustmentClips.length}
                  </span>
                </div>
              )}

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

                  {/* Ruler Marker Pins (Manual Blue + BGM Auto Beat Amber/Cyan) */}
                  {proEdits.markers.map((marker) => (
                    <button
                      key={marker.id}
                      type="button"
                      data-testid={`timeline-marker-${marker.id}`}
                      data-marker-kind={marker.kind}
                      aria-label={`マーカー ${marker.label} (${formatRulerLabel(marker.timeMs)})`}
                      title={`${marker.label} · ${formatRulerLabel(marker.timeMs)}`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        studio.setPlayheadMs(marker.timeMs);
                      }}
                      style={{ left: `${msToPx(marker.timeMs)}px` }}
                      className="group absolute bottom-0 top-0 z-20 -translate-x-1/2 cursor-pointer border-0 bg-transparent px-1 py-0"
                    >
                      <span
                        style={{ backgroundColor: marker.colorHex }}
                        className={`block ${
                          marker.kind === "manual"
                            ? "mt-[1px] h-[9px] w-[9px]"
                            : marker.isDownbeat
                              ? "mt-[2px] h-[8px] w-[8px]"
                              : "mt-[4px] h-[6px] w-[6px]"
                        } [clip-path:polygon(0_0,100%_0,50%_100%)]`}
                      />
                    </button>
                  ))}
                </div>

                {/* Adjustment Clip Overlay Band Lane (Top of Video Tracks) */}
                {hasAdjustmentClips && (
                  <div
                    data-testid="adjustment-track-lane"
                    style={{ height: `${adjustmentRowHeight}px` }}
                    className="relative border-b border-[var(--border-default)] bg-[#1c1824]/85"
                  >
                    {proEdits.adjustmentClips.map((adj) => {
                      const isSelected = proEdits.selectedAdjustmentClipId === adj.id;
                      const isDraggingAdj =
                        dragState?.kind === "adj-move" && dragState.adjId === adj.id;
                      const displayStart = isDraggingAdj ? dragState.currentStartMs : adj.startMs;
                      const leftPx = msToPx(displayStart);
                      const widthPx = Math.max(28, msToPx(adj.durationMs));
                      const tags = summarizeAdjustmentEffects(adj);

                      return (
                        <button
                          key={adj.id}
                          type="button"
                          data-testid={`adjustment-clip-${adj.id}`}
                          aria-label={`${adj.name} (${formatRulerLabel(displayStart)})`}
                          onPointerDown={(e) => handleAdjustmentPointerDown(e, adj)}
                          onPointerMove={handleClipPointerMove}
                          onPointerUp={handleClipPointerUp}
                          style={{
                            left: `${leftPx}px`,
                            width: `${widthPx}px`,
                          }}
                          className={`absolute bottom-[2px] top-[2px] z-20 overflow-hidden rounded-[2px] border text-left select-none ${
                            isDraggingAdj ? "cursor-grabbing ring-1 ring-[#c4a7ff]" : "cursor-grab"
                          } ${
                            isSelected
                              ? "border-[#c4a7ff] bg-[#7c4dff]/35"
                              : "border-[#8a63c6]/85 bg-[#6f42c1]/25 hover:bg-[#7c4dff]/30"
                          } ${adj.enabled ? "" : "opacity-45"}`}
                        >
                          <span className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-[#a882ff]" />
                          <div className="pointer-events-none flex items-center justify-between gap-1 px-1.5 pt-[3px] text-[9px]">
                            <span className="truncate font-semibold text-[#ede5ff]">
                              {adj.name}
                            </span>
                            {tags.length > 0 && (
                              <span className="truncate text-[8px] text-[#cbb8ff]">
                                {tags.slice(0, 2).join(" · ")}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Translucent Purple Span Projection Over Video Tracks for Active Adjustment Clips */}
                {hasAdjustmentClips && videoTrackCount > 0 && (
                  <div
                    style={{
                      top: `${22 + adjustmentRowHeight}px`,
                      height: `${videoTrackCount * trackRowHeight}px`,
                    }}
                    className="pointer-events-none absolute inset-x-0 z-[5]"
                  >
                    {proEdits.adjustmentClips
                      .filter((adj) => adj.enabled)
                      .map((adj) => {
                        const isDraggingAdj =
                          dragState?.kind === "adj-move" && dragState.adjId === adj.id;
                        const displayStart = isDraggingAdj ? dragState.currentStartMs : adj.startMs;
                        return (
                          <div
                            key={`${adj.id}-span`}
                            style={{
                              left: `${msToPx(displayStart)}px`,
                              width: `${Math.max(28, msToPx(adj.durationMs))}px`,
                            }}
                            className="absolute bottom-0 top-0 border-x border-[#a882ff]/35 bg-[#7c4dff]/10"
                          />
                        );
                      })}
                  </div>
                )}

                {/* Marker & Beat Vertical Snap Guidelines */}
                {proEdits.markers.map((marker) => (
                  <div
                    key={`${marker.id}-guide`}
                    data-marker-guide={marker.kind}
                    style={{
                      left: `${msToPx(marker.timeMs)}px`,
                      backgroundColor:
                        marker.kind === "manual"
                          ? "rgba(75, 141, 248, 0.35)"
                          : marker.isDownbeat
                            ? "rgba(245, 158, 11, 0.34)"
                            : "rgba(56, 189, 248, 0.24)",
                    }}
                    className="pointer-events-none absolute bottom-0 top-[22px] z-[6] w-[1px]"
                  />
                ))}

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
                      {/* J/L Cut Independent Audio Offset Bars (extending beyond clip cut boundaries) */}
                      {!isAudio &&
                        track.clips.map((clip) => {
                          const splitEdit = proEdits.audioSplitEdits[clip.id];
                          if (
                            !splitEdit ||
                            (!splitEdit.detached &&
                              splitEdit.audioLeadInMs <= 0 &&
                              splitEdit.audioTrailOutMs <= 0)
                          ) {
                            return null;
                          }
                          const audioWin = resolveAudioSplitWindow(splitEdit, clip);
                          return (
                            <div
                              key={`${clip.id}-jl-bar`}
                              data-testid={`jl-cut-bar-${clip.id}`}
                              title={
                                splitEdit.detached
                                  ? `音声独立配置: ${formatRulerLabel(audioWin.startMs)} – ${formatRulerLabel(audioWin.endMs)}`
                                  : `J/L カット: 先行 ${splitEdit.audioLeadInMs}ms / 残響 ${splitEdit.audioTrailOutMs}ms`
                              }
                              style={{
                                left: `${msToPx(audioWin.startMs)}px`,
                                width: `${Math.max(16, msToPx(audioWin.durationMs))}px`,
                              }}
                              className="pointer-events-none absolute bottom-[1px] z-[15] flex h-[7px] items-center justify-between rounded-[1px] border border-[#4db6ac]/80 bg-[#1e4b47]/90 px-1 text-[7px] font-semibold text-[#9be7df] tabular-nums"
                            >
                              <span>
                                {splitEdit.detached
                                  ? "独立音声"
                                  : splitEdit.audioLeadInMs > 0
                                    ? `J -${splitEdit.audioLeadInMs}ms`
                                    : ""}
                              </span>
                              <span>
                                {!splitEdit.detached && splitEdit.audioTrailOutMs > 0
                                  ? `L +${splitEdit.audioTrailOutMs}ms`
                                  : ""}
                              </span>
                            </div>
                          );
                        })}

                      {/* Video & Audio Clips */}
                      {track.clips.map((clip) => {
                        const palette = getTrackPalette(track, clip);
                        const isSelected = studio.selectedClipId === clip.id;
                        const isDraggingThis =
                          dragState &&
                          dragState.kind !== "adj-move" &&
                          dragState.clipId === clip.id;
                        const styledTransition = proEdits.styledTransitions[clip.id] ?? null;
                        const speedRamp = proEdits.speedRamps[clip.id] ?? null;
                        const speedSummary = speedRamp ? computeSpeedRampSummary(speedRamp) : null;
                        const splitEdit = proEdits.audioSplitEdits[clip.id] ?? null;
                        const hasJlCut = Boolean(
                          splitEdit &&
                            (splitEdit.detached ||
                              splitEdit.audioLeadInMs > 0 ||
                              splitEdit.audioTrailOutMs > 0),
                        );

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

                            {/* Transition In Badge (11-Style or Legacy) */}
                            {(styledTransition || clip.transitionIn) && (
                              <span
                                title={
                                  styledTransition
                                    ? `トランジション: ${findTransitionStyleMeta(styledTransition.style).label} (${styledTransition.durationMs}ms · 強度 ${Math.round(styledTransition.intensity * 100)}%)`
                                    : `トランジション: ${clip.transitionIn?.kind} (${clip.transitionIn?.durationMs}ms)`
                                }
                                style={{
                                  width: `${Math.max(10, msToPx(styledTransition?.durationMs ?? clip.transitionIn?.durationMs ?? 500))}px`,
                                }}
                                className="pointer-events-none absolute bottom-0 left-0 top-[2px] border-r border-white/35 bg-white/12"
                              />
                            )}

                            {/* Clip Label + Pro Badges (Transition / Speed Ramp / J-L / FX) */}
                            <div className="pointer-events-none relative z-10 flex items-center justify-between gap-1 px-2 pt-0.5">
                              <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                                {clip.name}
                              </span>
                              <div className="flex shrink-0 items-center gap-0.5">
                                {styledTransition && (
                                  <span
                                    data-testid={`clip-transition-badge-${clip.id}`}
                                    className="rounded-[2px] bg-[#141518]/80 px-1 text-[8px] font-medium text-[#9cc2ff]"
                                  >
                                    {findTransitionStyleMeta(styledTransition.style).shortLabel}
                                  </span>
                                )}
                                {speedSummary && (
                                  <span
                                    data-testid={`clip-speed-ramp-badge-${clip.id}`}
                                    className="rounded-[2px] border border-[#38bdf8]/45 bg-[#141518]/85 px-1 text-[8px] font-semibold text-[#38bdf8] tabular-nums"
                                  >
                                    {speedSummary.minSpeed.toFixed(1)}–
                                    {speedSummary.maxSpeed.toFixed(1)}x
                                  </span>
                                )}
                                {hasJlCut && (
                                  <span
                                    data-testid={`clip-jl-badge-${clip.id}`}
                                    className="rounded-[2px] bg-[#141518]/85 px-1 text-[8px] font-semibold text-[#4db6ac]"
                                  >
                                    {splitEdit?.detached ? "独立音声" : "J/L"}
                                  </span>
                                )}
                                {clip.effects.length > 0 && (
                                  <span className="rounded-[2px] bg-[#141518]/75 px-1 text-[8px] font-semibold text-[#ab87e3] tabular-nums">
                                    FX {clip.effects.length}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Speed Ramp Micro Profile Bars */}
                            {speedRamp && speedRamp.segments.length > 0 && (
                              <div className="pointer-events-none absolute inset-x-1 bottom-[9px] z-10 flex h-[6px] items-end gap-[1px] opacity-85">
                                {speedRamp.segments.map((seg) => {
                                  const heightPct = Math.max(
                                    20,
                                    Math.min(100, Math.round((seg.speed / 4.0) * 100)),
                                  );
                                  const weight = Math.max(1, seg.endMs - seg.startMs);
                                  return (
                                    <span
                                      key={seg.id}
                                      style={{ flexGrow: weight, height: `${heightPct}%` }}
                                      className="rounded-t-[1px] bg-[#38bdf8]/80"
                                    />
                                  );
                                })}
                              </div>
                            )}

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
                {((dragState?.kind === "move" || dragState?.kind === "adj-move") &&
                  dragState.snapGuideMs !== null) ||
                rulerSnapGuideMs !== null ? (
                  <div
                    style={{
                      left: `${msToPx(
                        (dragState?.kind === "move" || dragState?.kind === "adj-move"
                          ? dragState.snapGuideMs
                          : null) ??
                          rulerSnapGuideMs ??
                          0,
                      )}px`,
                    }}
                    className="pointer-events-none absolute bottom-0 top-0 z-20 w-[1px] bg-[var(--accent-focus)]"
                  />
                ) : null}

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
