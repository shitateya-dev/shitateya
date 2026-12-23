import { SlidersVertical, Volume2, VolumeX } from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  normalizeNumericDraftText,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { formatTrackDisplayName } from "../../app/studioTypes";
import { isTrackExcludedByMixPreset } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import {
  commands,
  type SetClipAudioMixInput,
  type SetTrackAudioMixInput,
  type TimelineSnapshotDto_Serialize,
  type TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import {
  clearClipAudioFadeOverride,
  clearMixerTrackOverride,
  computeLiveAudioMeters,
  dbToFaderRatio,
  faderRatioToDb,
  formatMixerDb,
  formatPanLabel,
  isAudioTrackKind,
  MAX_FADE_MS,
  MIN_MIXER_DB,
  resolveEffectiveTrackPan,
  resolveEffectiveTrackVolumeDb,
  setClipAudioFade,
  setMixerMasterVolumeDb,
  setMixerTrackPan,
  setMixerTrackVolumeDb,
  toggleMixerMasterMute,
  useAudioMixerState,
  useLiveEngineAudioMeter,
} from "./playbackEngine";

export interface AudioMixerCommandsBackend {
  setTrackAudioMix: (input: SetTrackAudioMixInput) => Promise<TimelineSnapshotDto_Serialize>;
  setClipAudioMix: (input: SetClipAudioMixInput) => Promise<TimelineSnapshotDto_Serialize>;
}

export async function persistTrackAudioMix(
  studio: StudioStateController,
  trackId: string,
  gainDb: number,
  pan: number,
  backend: Pick<AudioMixerCommandsBackend, "setTrackAudioMix"> = commands,
): Promise<TimelineSnapshotDto_Serialize | null> {
  if (!studio.project) return null;
  if (studio.setTrackAudioMix && backend === commands) {
    await studio.setTrackAudioMix(trackId, gainDb, pan);
    return studio.timeline;
  }
  if (studio.clientMode !== "tauri" && backend === commands) {
    return null;
  }
  try {
    return await backend.setTrackAudioMix({
      projectId: studio.project.id,
      trackId,
      gainDb,
      pan,
    });
  } catch {
    return null;
  }
}

export async function persistClipAudioMix(
  studio: StudioStateController,
  clipId: string,
  audioGainDb: number,
  fadeInMs: number,
  fadeOutMs: number,
  backend: Pick<AudioMixerCommandsBackend, "setClipAudioMix"> = commands,
): Promise<TimelineSnapshotDto_Serialize | null> {
  if (!studio.project) return null;
  if (studio.setClipAudioMix && backend === commands) {
    await studio.setClipAudioMix(clipId, audioGainDb, fadeInMs, fadeOutMs);
    return studio.timeline;
  }
  if (studio.clientMode !== "tauri" && backend === commands) {
    return null;
  }
  try {
    return await backend.setClipAudioMix({
      projectId: studio.project.id,
      clipId,
      audioGainDb,
      fadeInMs: Math.max(0, Math.round(fadeInMs)),
      fadeOutMs: Math.max(0, Math.round(fadeOutMs)),
    });
  } catch {
    return null;
  }
}

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

export function parseStrictFadeMsDraft(raw: string, maxMs: number): number | null {
  const normalized = normalizeNumericDraftText(raw);
  if (normalized.length === 0) return null;
  if (!STRICT_DECIMAL_RE.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  const safeMax = Number.isFinite(maxMs) ? Math.max(0, Math.round(maxMs)) : MAX_FADE_MS;
  const rounded = Math.round(parsed);
  const clamped = Math.max(0, Math.min(safeMax, rounded));
  return Object.is(clamped, -0) ? 0 : clamped;
}

export interface AudioMixerPanelProps {
  studio: StudioStateController;
  compact?: boolean;
}

const DB_SCALE_TICKS = [12, 0, -12, -24, -48] as const;

function getTrackAccentColor(track: TimelineTrackDto_Serialize): string {
  switch (track.kind) {
    case "audio_bgm":
      return "var(--track-bgm-bar)";
    case "audio_ambient":
      return "var(--track-ambient-bar)";
    default:
      return "var(--track-sfx-bar)";
  }
}

function getShortTrackCode(track: TimelineTrackDto_Serialize, index: number): string {
  if (track.id === "a_bgm" || track.id === "a1") return "A1";
  if (track.id === "a_ambient" || track.id === "a2") return "A2";
  if (track.id === "a_sfx" || track.id === "a3") return "A3";
  return `A${index + 1}`;
}

interface VerticalVuBarsProps {
  left: number;
  right: number;
  clipping: boolean;
  muted: boolean;
}

function VerticalVuBars({ left, right, clipping, muted }: VerticalVuBarsProps) {
  const leftPct = muted ? 0 : Math.round(Math.max(0, Math.min(1, left)) * 100);
  const rightPct = muted ? 0 : Math.round(Math.max(0, Math.min(1, right)) * 100);

  const barColor = (pct: number) => {
    if (clipping || pct >= 85) return "var(--status-danger)";
    if (pct >= 68) return "var(--status-warn)";
    return "var(--status-ok)";
  };

  return (
    <div className="flex h-full items-stretch gap-[2px]" aria-hidden="true">
      <div className="relative flex w-[5px] flex-col justify-end overflow-hidden rounded-[1px] bg-[var(--meter-well-bg)]">
        <div
          className="w-full transition-[height] duration-75"
          style={{
            height: `${leftPct}%`,
            backgroundColor: barColor(leftPct),
          }}
        />
      </div>
      <div className="relative flex w-[5px] flex-col justify-end overflow-hidden rounded-[1px] bg-[var(--meter-well-bg)]">
        <div
          className="w-full transition-[height] duration-75"
          style={{
            height: `${rightPct}%`,
            backgroundColor: barColor(rightPct),
          }}
        />
      </div>
    </div>
  );
}

interface VerticalFaderProps {
  label: string;
  valueDb: number;
  disabled?: boolean;
  onChange: (nextDb: number) => void;
  onCommit?: (nextDb: number) => void;
}

function VerticalFader({ label, valueDb, disabled, onChange, onCommit }: VerticalFaderProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const startDbRef = useRef(valueDb);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const latestDbRef = useRef(valueDb);
  latestDbRef.current = valueDb;
  const latestOnChangeRef = useRef(onChange);
  latestOnChangeRef.current = onChange;

  const ratio = dbToFaderRatio(valueDb);
  const unityRatio = dbToFaderRatio(0); // 80% height

  const computeDbFromClientY = (clientY: number): number => {
    const rail = railRef.current;
    if (!rail) return valueDb;
    const rect = rail.getBoundingClientRect();
    const fromBottom = rect.bottom - clientY;
    const nextRatio = Math.max(0, Math.min(1, fromBottom / Math.max(1, rect.height)));
    return faderRatioToDb(nextRatio);
  };

  const clearAbortListeners = () => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelDrag = () => {
    if (!draggingRef.current) return;
    const pointerId = activePointerIdRef.current;
    const startDb = startDbRef.current;
    const prevDb = latestDbRef.current;
    draggingRef.current = false;
    activePointerIdRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(railRef.current, pointerId);
    latestDbRef.current = startDb;
    if (Math.abs(prevDb - startDb) > 1e-4) {
      latestOnChangeRef.current(startDb);
    }
  };
  const cancelDragRef = useRef(cancelDrag);
  cancelDragRef.current = cancelDrag;

  useEffect(() => () => cancelDragRef.current(), []);

  useEffect(() => {
    if (disabled) {
      cancelDragRef.current();
    }
  }, [disabled]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || draggingRef.current) return;
    startDbRef.current = valueDb;
    activePointerIdRef.current = e.pointerId;
    draggingRef.current = true;
    trySetPointerCapture(e.currentTarget, e.pointerId);
    abortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelDragRef.current(),
    });
    const next = computeDbFromClientY(e.clientY);
    latestDbRef.current = next;
    onChange(next);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return;
    if (!matchesActivePointerId(activePointerIdRef.current, e.pointerId)) return;
    const next = computeDbFromClientY(e.clientY);
    latestDbRef.current = next;
    onChange(next);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (!matchesActivePointerId(activePointerIdRef.current, e.pointerId)) return;
    const pointerId = activePointerIdRef.current;
    const finalDb = latestDbRef.current;
    const startDb = startDbRef.current;
    draggingRef.current = false;
    activePointerIdRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(e.currentTarget, pointerId);
    if (Math.abs(finalDb - startDb) > 1e-4) {
      onCommit?.(finalDb);
    }
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (!matchesActivePointerId(activePointerIdRef.current, e.pointerId)) return;
    cancelDrag();
  };

  const handleReset = () => {
    if (disabled || Math.abs(valueDb) <= 1e-4) return;
    latestDbRef.current = 0;
    onChange(0);
    onCommit?.(0);
  };

  return (
    <div
      ref={railRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={`${label} 音量フェーダー`}
      aria-valuemin={MIN_MIXER_DB}
      aria-valuemax={12}
      aria-valuenow={valueDb}
      aria-valuetext={formatMixerDb(valueDb)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onDoubleClick={handleReset}
      onKeyDown={(e) => {
        if (disabled || isImeComposingKeyEvent(e)) return;
        if (e.key === "ArrowUp") {
          e.preventDefault();
          const next = faderRatioToDb(Math.min(1, ratio + 0.03));
          if (Math.abs(next - valueDb) <= 1e-4) return;
          onChange(next);
          onCommit?.(next);
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          const next = faderRatioToDb(Math.max(0, ratio - 0.03));
          if (Math.abs(next - valueDb) <= 1e-4) return;
          onChange(next);
          onCommit?.(next);
        } else if (e.key === "0") {
          if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
          handleReset();
        }
      }}
      title={`${label} 音量 (${formatMixerDb(valueDb)}) · ダブルクリックで 0.0 dB`}
      className="relative flex h-full w-6 cursor-ns-resize items-center justify-center select-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-focus)]"
    >
      {/* Fader slot rail */}
      <div className="relative h-full w-[3px] rounded-[1px] bg-[var(--meter-well-bg)]">
        {/* 0dB unity reference tick */}
        <span
          style={{ bottom: `${unityRatio * 100}%` }}
          className="absolute -left-[5px] h-[1px] w-[13px] bg-[var(--text-muted)]/70"
        />
        {/* Active level fill */}
        <span
          style={{ height: `${ratio * 100}%` }}
          className="absolute bottom-0 left-0 right-0 rounded-[1px] bg-[var(--accent-focus)]/75"
        />
      </div>

      {/* Pro console fader cap */}
      <div
        style={{ bottom: `calc(${ratio * 100}% - 6px)` }}
        className="pointer-events-none absolute left-1/2 flex h-[12px] w-[18px] -translate-x-1/2 items-center justify-center rounded-[2px] border border-[#0d0e11] bg-[#d4d8e0] shadow-sm"
      >
        <span className="h-[1px] w-3 bg-[#141518]" />
      </div>
    </div>
  );
}

export function AudioMixerPanel({ studio, compact = false }: AudioMixerPanelProps) {
  const mixerState = useAudioMixerState();
  const liveEngineMeter = useLiveEngineAudioMeter();
  const timeline = studio.timeline;
  const projectId = studio.project?.id ?? timeline?.projectId ?? null;
  const panDrafts = useStudioRangeSliderDrafts();
  const mountedRef = useRef(true);
  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;
  const trackMixGenRef = useRef<Map<string, number>>(new Map());
  const clipFadeGenRef = useRef<Map<string, number>>(new Map());
  const [mixerError, setMixerError] = useState<string | null>(null);
  const [fadeInDraft, setFadeInDraft] = useState<string | null>(null);
  const [fadeOutDraft, setFadeOutDraft] = useState<string | null>(null);
  const skipNextFadeInBlurRef = useRef(false);
  const skipNextFadeOutBlurRef = useRef(false);
  const prevProjectIdRef = useRef<string | null>(projectId);
  const prevClipIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      trackMixGenRef.current.clear();
      clipFadeGenRef.current.clear();
      panDrafts.cancelActive(undefined, false);
      setFadeInDraft(null);
      setFadeOutDraft(null);
      setMixerError(null);
    }
  }, [panDrafts, projectId]);

  const audioTracks = useMemo(() => {
    if (!timeline) return [];
    return timeline.tracks.filter((track) => isAudioTrackKind(track.kind));
  }, [timeline]);

  const meterSnapshot = useMemo(() => {
    if (!timeline) {
      return {
        tracks: {},
        master: { left: 0, right: 0, peakDb: MIN_MIXER_DB, clipping: false },
      };
    }
    return computeLiveAudioMeters({
      timeline,
      mediaAssets: studio.mediaAssets,
      playheadMs: studio.playheadMs,
      isPlaying: studio.isPlaying,
      mixerState,
      liveEngineMeter,
    });
  }, [
    liveEngineMeter,
    mixerState,
    studio.isPlaying,
    studio.mediaAssets,
    studio.playheadMs,
    timeline,
  ]);

  // Identify selected audio clip (or currently active audio clip under playhead as fallback display)
  const targetAudioClip = useMemo(() => {
    if (!timeline) return null;
    if (studio.selectedTrackId && studio.selectedClipId) {
      const selTrack = audioTracks.find((track) => track.id === studio.selectedTrackId);
      const selClip = selTrack?.clips.find((clip) => clip.id === studio.selectedClipId);
      if (selClip && selTrack) {
        return { track: selTrack, clip: selClip };
      }
    }
    for (const track of audioTracks) {
      const atPlayhead = track.clips.find(
        (clip) =>
          studio.playheadMs >= clip.startMs && studio.playheadMs <= clip.startMs + clip.durationMs,
      );
      if (atPlayhead) return { track, clip: atPlayhead };
    }
    for (const track of audioTracks) {
      if (track.clips.length > 0) {
        return { track, clip: track.clips[0] };
      }
    }
    return null;
  }, [audioTracks, studio.playheadMs, studio.selectedClipId, studio.selectedTrackId, timeline]);

  const targetClipId = targetAudioClip?.clip.id ?? null;
  useEffect(() => {
    if (prevClipIdRef.current !== targetClipId) {
      prevClipIdRef.current = targetClipId;
      skipNextFadeInBlurRef.current = false;
      skipNextFadeOutBlurRef.current = false;
      setFadeInDraft(null);
      setFadeOutDraft(null);
    }
  }, [targetClipId]);

  if (!timeline) return null;

  const expectsBackendResult = Boolean(
    studio.project && (studio.clientMode === "tauri" || studio.setTrackAudioMix),
  );
  const expectsClipFadeResult = Boolean(
    studio.project && (studio.clientMode === "tauri" || studio.setClipAudioMix),
  );

  const commitTrackAudioMix = (
    track: TimelineTrackDto_Serialize,
    targetEffectiveDb: number,
    pan: number,
  ) => {
    const originProjectId = projectIdRef.current;
    const nextGen = (trackMixGenRef.current.get(track.id) ?? 0) + 1;
    trackMixGenRef.current.set(track.id, nextGen);
    const baseVolumeDb =
      typeof track.volumeDb === "number" && Number.isFinite(track.volumeDb) ? track.volumeDb : 0;
    const gainDbToPersist = Math.max(-60, Math.min(24, targetEffectiveDb - baseVolumeDb));
    void persistTrackAudioMix(studio, track.id, gainDbToPersist, pan)
      .then((res) => {
        if (projectIdRef.current !== originProjectId || !mountedRef.current) return;
        if (trackMixGenRef.current.get(track.id) !== nextGen) return;
        if (res === null && expectsBackendResult) {
          setMixerError("音量・パンの保存に失敗しました。時間をおいて再度お試しください。");
        } else {
          setMixerError(null);
        }
      })
      .catch(() => {
        if (projectIdRef.current !== originProjectId || !mountedRef.current) return;
        if (trackMixGenRef.current.get(track.id) !== nextGen) return;
        setMixerError("音量・パンの保存に失敗しました。時間をおいて再度お試しください。");
      })
      .finally(() => {
        if (projectIdRef.current !== originProjectId) return;
        if (trackMixGenRef.current.get(track.id) !== nextGen) return;
        clearMixerTrackOverride(track.id);
      });
  };

  const commitClipAudioFade = (
    clipId: string,
    audioGainDb: number,
    fadeInMs: number,
    fadeOutMs: number,
  ) => {
    const originProjectId = projectIdRef.current;
    const nextGen = (clipFadeGenRef.current.get(clipId) ?? 0) + 1;
    clipFadeGenRef.current.set(clipId, nextGen);
    void persistClipAudioMix(studio, clipId, audioGainDb, fadeInMs, fadeOutMs)
      .then((res) => {
        if (projectIdRef.current !== originProjectId || !mountedRef.current) return;
        if (clipFadeGenRef.current.get(clipId) !== nextGen) return;
        if (res === null && expectsClipFadeResult) {
          setMixerError("フェード設定の保存に失敗しました。");
        } else {
          setMixerError(null);
        }
      })
      .catch(() => {
        if (projectIdRef.current !== originProjectId || !mountedRef.current) return;
        if (clipFadeGenRef.current.get(clipId) !== nextGen) return;
        setMixerError("フェード設定の保存に失敗しました。");
      })
      .finally(() => {
        if (projectIdRef.current !== originProjectId) return;
        if (clipFadeGenRef.current.get(clipId) !== nextGen) return;
        clearClipAudioFadeOverride(clipId);
      });
  };

  const activeFade = targetAudioClip
    ? (mixerState.clipFades[targetAudioClip.clip.id] ?? {
        fadeInMs: targetAudioClip.clip.fadeInMs ?? 0,
        fadeOutMs: targetAudioClip.clip.fadeOutMs ?? 0,
      })
    : { fadeInMs: 0, fadeOutMs: 0 };

  const maxClipFadeMs = targetAudioClip
    ? Math.min(MAX_FADE_MS, Math.max(0, targetAudioClip.clip.durationMs))
    : MAX_FADE_MS;

  const commitFadeDraft = (side: "in" | "out", rawValue: string) => {
    if (!targetAudioClip) return;
    const parsed = parseStrictFadeMsDraft(rawValue, maxClipFadeMs);
    if (side === "in") {
      setFadeInDraft(null);
      if (parsed === null || parsed === activeFade.fadeInMs) return;
      setClipAudioFade(targetAudioClip.clip.id, { fadeInMs: parsed }, maxClipFadeMs);
      commitClipAudioFade(
        targetAudioClip.clip.id,
        targetAudioClip.clip.audioGainDb ?? targetAudioClip.clip.volumeDb ?? 0,
        parsed,
        activeFade.fadeOutMs,
      );
    } else {
      setFadeOutDraft(null);
      if (parsed === null || parsed === activeFade.fadeOutMs) return;
      setClipAudioFade(targetAudioClip.clip.id, { fadeOutMs: parsed }, maxClipFadeMs);
      commitClipAudioFade(
        targetAudioClip.clip.id,
        targetAudioClip.clip.audioGainDb ?? targetAudioClip.clip.volumeDb ?? 0,
        activeFade.fadeInMs,
        parsed,
      );
    }
  };

  return (
    <aside
      aria-label="オーディオミキサー"
      data-testid="audio-mixer-panel"
      className={`flex min-h-0 flex-col overflow-hidden bg-[var(--bg-panel)] ${
        compact
          ? "flex-1"
          : "w-[348px] shrink-0 border-l border-[var(--border-default)] xl:w-[376px]"
      }`}
    >
      {/* Mixer Header (22px, aligned with Timeline Ruler height) */}
      <div className="flex h-[22px] shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px]">
        <span className="flex items-center gap-1 font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
          <SlidersVertical className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>ミキサー</span>
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-muted)]">
          MASTER {formatMixerDb(mixerState.masterVolumeDb)}
        </span>
      </div>

      {/* Fairlight Channel Strips + Master Strip */}
      <div className="flex min-h-0 flex-1 overflow-x-auto overflow-y-hidden bg-[var(--bg-subbar)] px-1.5 py-1.5">
        <div className="flex min-h-0 flex-1 items-stretch gap-1">
          {audioTracks.map((track, idx) => {
            const code = getShortTrackCode(track, idx);
            const displayName = formatTrackDisplayName(track, false);
            const shortName = displayName.replace(/^A\d+\s*/, "");
            const volumeDb = resolveEffectiveTrackVolumeDb(track, mixerState);
            const pan = resolveEffectiveTrackPan(track.id, mixerState, track.pan);
            const displayPan = panDrafts.getValue(track.id, pan);
            const panBinding = panDrafts.bindRange(track.id, pan, undefined, (nextPan) => {
              if (!Number.isFinite(nextPan)) return;
              const clampedPan = Math.max(-1, Math.min(1, nextPan));
              setMixerTrackPan(track.id, clampedPan);
              commitTrackAudioMix(track, volumeDb, clampedPan);
            });
            const reading = meterSnapshot.tracks[track.id];
            const excludedByPreset = isTrackExcludedByMixPreset(track, timeline.activeMixPreset);
            const isSilent = track.muted || excludedByPreset || (reading && !reading.audible);

            return (
              <div
                key={track.id}
                data-mixer-strip={track.id}
                className={`relative flex min-w-[66px] flex-1 flex-col rounded-[2px] border px-1 pb-1 pt-1.5 ${
                  excludedByPreset
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                }`}
              >
                {/* 2px track color top bar */}
                <span
                  className="absolute inset-x-0 top-0 h-[2px]"
                  style={{ backgroundColor: getTrackAccentColor(track) }}
                />

                {/* Strip Label */}
                <div className="mb-1 text-center">
                  <div className="flex items-center justify-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                    <span>{code}</span>
                    {reading?.ducked && (
                      <span
                        title="BGM 自動ダッキング減衰中"
                        className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                      >
                        DUCK
                      </span>
                    )}
                  </div>
                  <div
                    className={`truncate text-[10px] ${
                      excludedByPreset
                        ? "text-[var(--select-fg-disabled)]"
                        : "text-[var(--text-muted)]"
                    }`}
                    title={displayName}
                  >
                    {shortName}
                  </div>
                </div>

                {/* Pan Control */}
                <div className="mb-1 flex flex-col gap-0.5 px-0.5">
                  <div
                    className={`flex items-center justify-between text-[10px] tabular-nums ${
                      excludedByPreset
                        ? "text-[var(--select-fg-disabled)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    <span>PAN</span>
                    <span
                      className={
                        excludedByPreset
                          ? "text-[var(--select-fg-disabled)]"
                          : "text-[var(--text-secondary)]"
                      }
                    >
                      {formatPanLabel(displayPan)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={displayPan}
                    aria-label={`${displayName} パン`}
                    onPointerDown={panBinding.onPointerDown}
                    onChange={panBinding.onChange}
                    onPointerUp={panBinding.onPointerUp}
                    onPointerCancel={panBinding.onPointerCancel}
                    onLostPointerCapture={panBinding.onLostPointerCapture}
                    onKeyDown={panBinding.onKeyDown}
                    onDoubleClick={() => {
                      panDrafts.cancelActive(undefined, false);
                      if (Math.abs(pan) <= 1e-4) return;
                      setMixerTrackPan(track.id, 0);
                      commitTrackAudioMix(track, volumeDb, 0);
                    }}
                    title={`${displayName} パン (${formatPanLabel(displayPan)}) · ダブルクリックで中央`}
                    className="st-range h-2.5 w-full"
                  />
                </div>

                {/* Mute / Solo Buttons */}
                <div className="mb-1.5 grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    aria-label={`${displayName} ミュート`}
                    aria-pressed={track.muted}
                    onClick={() => studio.toggleTrackMute(track.id)}
                    className={`h-[18px] rounded-[2px] border text-[10px] font-semibold ${
                      track.muted
                        ? "border-transparent bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    aria-label={`${displayName} ソロ`}
                    aria-pressed={track.solo}
                    onClick={() => studio.toggleTrackSolo(track.id)}
                    className={`h-[18px] rounded-[2px] border text-[10px] font-semibold ${
                      track.solo
                        ? "border-transparent bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    S
                  </button>
                </div>

                {/* Vertical Fader + Live Stereo L/R VU Meter */}
                <div className="flex min-h-[76px] flex-1 items-stretch justify-center gap-1.5 py-0.5">
                  <VerticalFader
                    label={displayName}
                    valueDb={volumeDb}
                    onChange={(nextDb) => setMixerTrackVolumeDb(track.id, nextDb)}
                    onCommit={(nextDb) => commitTrackAudioMix(track, nextDb, pan)}
                  />
                  <VerticalVuBars
                    left={reading?.left ?? 0}
                    right={reading?.right ?? 0}
                    clipping={reading?.clipping ?? false}
                    muted={Boolean(isSilent)}
                  />
                </div>

                {/* dB Numeric Readout */}
                <div className="mt-1 rounded-[2px] bg-[var(--meter-well-bg)] py-0.5 text-center font-timecode text-[10px] text-[var(--canvas-hud-fg)]">
                  {formatMixerDb(volumeDb)}
                </div>
              </div>
            );
          })}

          {/* Master Bus Channel Strip */}
          <div
            data-mixer-strip="master"
            className="relative flex w-[92px] shrink-0 flex-col rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 pb-1 pt-1.5"
          >
            <span className="absolute inset-x-0 top-0 h-[2px] bg-[var(--accent-focus)]" />

            <div className="mb-1 text-center">
              <div className="text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
                MASTER
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">出力バス</div>
            </div>

            {/* Alignment row matching track PAN height so all 0dB unity notches align horizontally */}
            <div className="mb-1 flex flex-col gap-0.5 px-0.5">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                <span>PEAK</span>
                <span
                  className={
                    meterSnapshot.master.clipping
                      ? "font-semibold text-[var(--btn-danger-fg)]"
                      : "text-[var(--text-secondary)]"
                  }
                >
                  {formatMixerDb(meterSnapshot.master.peakDb)}
                </span>
              </div>
              <div className="flex h-[14px] items-center justify-center whitespace-nowrap rounded-[1px] bg-[var(--meter-well-bg)] px-1 font-timecode text-[10px] leading-none text-[var(--canvas-hud-muted)]">
                L/R STEREO
              </div>
            </div>

            <div className="mb-1.5 flex items-center justify-center">
              <button
                type="button"
                aria-label="マスターミュート"
                aria-pressed={mixerState.masterMuted}
                onClick={toggleMixerMasterMute}
                className={`flex h-[18px] w-full items-center justify-center gap-1 rounded-[2px] border text-[10px] font-semibold ${
                  mixerState.masterMuted
                    ? "border-transparent bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {mixerState.masterMuted ? (
                  <VolumeX className="h-2.5 w-2.5" />
                ) : (
                  <Volume2 className="h-2.5 w-2.5" />
                )}
                <span>{mixerState.masterMuted ? "MUTE" : "ON"}</span>
              </button>
            </div>

            {/* Fader + dB Scale + Master L/R VU Meter */}
            <div className="flex min-h-[76px] flex-1 items-stretch justify-center gap-1 py-0.5">
              <VerticalFader
                label="マスター"
                valueDb={mixerState.masterVolumeDb}
                onChange={setMixerMasterVolumeDb}
              />
              {/* Compact dB scale ticks */}
              <div
                aria-hidden="true"
                className="flex flex-col justify-between py-0.5 text-right font-timecode text-[7px] leading-none text-[var(--text-muted)]"
              >
                {DB_SCALE_TICKS.map((tick) => (
                  <span key={tick}>{tick > 0 ? `+${tick}` : tick}</span>
                ))}
              </div>
              <VerticalVuBars
                left={meterSnapshot.master.left}
                right={meterSnapshot.master.right}
                clipping={meterSnapshot.master.clipping}
                muted={mixerState.masterMuted}
              />
            </div>

            <div className="mt-1 rounded-[2px] bg-[var(--meter-well-bg)] py-0.5 text-center font-timecode text-[10px] text-[var(--canvas-hud-fg)]">
              {formatMixerDb(mixerState.masterVolumeDb)}
            </div>
          </div>
        </div>
      </div>

      {mixerError && (
        <div
          role="alert"
          data-testid="audio-mixer-error"
          className="shrink-0 border-t border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {mixerError}
        </div>
      )}

      {/* Selected Audio Clip Fade-In / Fade-Out (ms) Control Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
        <div className="min-w-[84px] flex-1">
          <div className="text-[10px] text-[var(--text-muted)]">クリップフェード</div>
          <div
            className="truncate text-[10px] font-medium text-[var(--text-primary)]"
            title={targetAudioClip ? targetAudioClip.clip.name : "音声クリップ未配置"}
          >
            {targetAudioClip ? targetAudioClip.clip.name : "音声クリップなし"}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <label className="flex items-center gap-1">
            <span className="text-[10px] text-[var(--text-secondary)]">IN</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="選択オーディオクリップのフェードイン (ms)"
              disabled={!targetAudioClip}
              value={fadeInDraft ?? String(activeFade.fadeInMs)}
              onChange={(e) => {
                if (!targetAudioClip) return;
                setFadeInDraft(e.target.value);
              }}
              onBlur={(e) => {
                if (skipNextFadeInBlurRef.current) {
                  skipNextFadeInBlurRef.current = false;
                  return;
                }
                if (fadeInDraft === null) return;
                commitFadeDraft("in", e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Escape") {
                  if (e.repeat) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  skipNextFadeInBlurRef.current = true;
                  setFadeInDraft(null);
                  e.currentTarget.blur();
                } else if (e.key === "Enter") {
                  if (e.repeat) {
                    e.preventDefault();
                    return;
                  }
                  e.preventDefault();
                  skipNextFadeInBlurRef.current = true;
                  commitFadeDraft("in", e.currentTarget.value);
                  e.currentTarget.blur();
                }
              }}
              className="w-[54px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span className="text-[10px] text-[var(--text-muted)]">ms</span>
          </label>

          <label className="flex items-center gap-1">
            <span className="text-[10px] text-[var(--text-secondary)]">OUT</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="選択オーディオクリップのフェードアウト (ms)"
              disabled={!targetAudioClip}
              value={fadeOutDraft ?? String(activeFade.fadeOutMs)}
              onChange={(e) => {
                if (!targetAudioClip) return;
                setFadeOutDraft(e.target.value);
              }}
              onBlur={(e) => {
                if (skipNextFadeOutBlurRef.current) {
                  skipNextFadeOutBlurRef.current = false;
                  return;
                }
                if (fadeOutDraft === null) return;
                commitFadeDraft("out", e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Escape") {
                  if (e.repeat) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  skipNextFadeOutBlurRef.current = true;
                  setFadeOutDraft(null);
                  e.currentTarget.blur();
                } else if (e.key === "Enter") {
                  if (e.repeat) {
                    e.preventDefault();
                    return;
                  }
                  e.preventDefault();
                  skipNextFadeOutBlurRef.current = true;
                  commitFadeDraft("out", e.currentTarget.value);
                  e.currentTarget.blur();
                }
              }}
              className="w-[54px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span className="text-[10px] text-[var(--text-muted)]">ms</span>
          </label>
        </div>
      </div>
    </aside>
  );
}
