import {
  AudioWaveform,
  Camera,
  Check,
  Grid2x2,
  Lock,
  Scissors,
  Trash2,
  Volume2,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import {
  type AudioSyncEstimate,
  autoSyncMulticamAngles,
  buildMulticamSegments,
  type CompiledMulticamTimelineClip,
  compileMulticamToTimelineClips,
  formatMulticamTimecode,
  formatSyncOffsetMs,
  getActiveAngleAtTime,
  MULTICAM_OFFSET_NUDGE_STEPS_MS,
  type MulticamAngle,
  type MulticamAngleIndex,
  type MulticamAudioMode,
  type MulticamGroup,
  type MulticamSegment,
  nudgeAngleSyncOffset,
  removeCutPoint,
  replaceSegmentAngle,
  resolveDefaultAngle,
  switchAngleAtTime,
} from "./multicamEngine";

function contrastInkForHex(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) return "#ffffff";
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const whiteCr = (1.0 + 0.05) / (lum + 0.05);
  const darkCr = (lum + 0.05) / (0.0085 + 0.05);
  return darkCr >= whiteCr ? "#0f172a" : "#ffffff";
}

export interface MulticamAssignableAsset {
  readonly id: string;
  readonly name: string;
  readonly kind: "video" | "image";
  readonly durationMs: number | null;
}

export interface MulticamSwitcherPanelProps {
  readonly group: MulticamGroup;
  readonly playheadMs: number;
  readonly totalDurationMs: number;
  readonly targetTrackId?: string;
  readonly targetTrackLabel?: string;
  readonly waveformMsPerBin?: number;
  readonly availableAssets?: readonly MulticamAssignableAsset[];
  readonly onAssignAngleAsset?: (slot: MulticamAngleIndex, assetId: string | null) => void;
  readonly onChangeGroup: (nextGroup: MulticamGroup) => void;
  readonly onSeekMs?: (timeMs: number) => void;
  readonly onCommitClips?: (clips: CompiledMulticamTimelineClip[], group: MulticamGroup) => void;
  readonly disabled?: boolean;
}

export interface MulticamSwitcherActions {
  readonly switchAngleByIndex: (index: MulticamAngleIndex) => MulticamGroup;
  readonly switchAngleById: (angleId: string) => MulticamGroup;
  readonly runWaveformAutoSync: () => {
    readonly group: MulticamGroup;
    readonly estimates: Record<string, AudioSyncEstimate>;
  };
  readonly nudgeAngleOffset: (angleId: string, deltaMs: number) => MulticamGroup;
  readonly swapSegmentAngle: (segmentStartMs: number, newAngleId: string) => MulticamGroup;
  readonly deleteCutPoint: (cutId: string) => MulticamGroup;
  readonly setAudioMode: (mode: MulticamAudioMode) => MulticamGroup;
  readonly commitToTimeline: () => CompiledMulticamTimelineClip[];
}

const CAMERA_SLOTS: readonly MulticamAngleIndex[] = [1, 2, 3, 4];
const DEFAULT_WAVEFORM_MS_PER_BIN = 10;
const DEFAULT_TARGET_TRACK_ID = "v1";

export function resolveMulticamAngleSlotFromKey(key: string): MulticamAngleIndex | null {
  if (key === "1" || key === "2" || key === "3" || key === "4") {
    return Number(key) as MulticamAngleIndex;
  }
  return null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

interface WaveformPreviewBar {
  readonly id: string;
  readonly amp: number;
}

function sampleWaveformBars(
  angleId: string,
  peaks: readonly number[] | undefined,
  barCount: number,
): WaveformPreviewBar[] {
  if (!peaks || peaks.length === 0 || barCount <= 0) {
    return Array.from({ length: barCount }, (_, slot) => ({
      id: `${angleId}-wf-${slot}`,
      amp: 0.14,
    }));
  }
  const bars: WaveformPreviewBar[] = [];
  const step = peaks.length / barCount;
  for (let i = 0; i < barCount; i += 1) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let j = start; j < Math.min(peaks.length, end); j += 1) {
      const value = Math.abs(peaks[j]);
      if (Number.isFinite(value) && value > peak) {
        peak = value;
      }
    }
    bars.push({
      id: `${angleId}-wf-${i}`,
      amp: Math.max(0.08, Math.min(1, peak)),
    });
  }
  return bars;
}

/**
 * MulticamSwitcherPanel の UI 操作とシナリオテストで共通利用するコマンドディスパッチャ。
 */
export function createMulticamSwitcherActions(params: {
  readonly group: MulticamGroup;
  readonly playheadMs: number;
  readonly totalDurationMs: number;
  readonly targetTrackId?: string;
  readonly waveformMsPerBin?: number;
  readonly onChangeGroup: (nextGroup: MulticamGroup) => void;
  readonly onCommitClips?: (clips: CompiledMulticamTimelineClip[], group: MulticamGroup) => void;
}): MulticamSwitcherActions {
  const {
    group,
    playheadMs,
    totalDurationMs,
    targetTrackId = DEFAULT_TARGET_TRACK_ID,
    waveformMsPerBin = DEFAULT_WAVEFORM_MS_PER_BIN,
    onChangeGroup,
    onCommitClips,
  } = params;

  const defaultAngleId = resolveDefaultAngle(group.angles)?.id;

  const isOutOfBoundsPlayhead = (ms: number): boolean => {
    const safeTime = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
    const safeTotal = Math.max(
      0,
      Math.round(Number.isFinite(totalDurationMs) ? totalDurationMs : 0),
    );
    return safeTotal <= 0 || safeTime >= safeTotal;
  };

  const resolveActiveAngleId = (): string | null =>
    getActiveAngleAtTime(group.angles, group.cuts, playheadMs)?.id ?? null;

  return {
    switchAngleById(angleId) {
      const target = group.angles.find((angle) => angle.id === angleId);
      if (!target) {
        return group;
      }
      if (isOutOfBoundsPlayhead(playheadMs) || resolveActiveAngleId() === angleId) {
        return group;
      }
      const nextCuts = switchAngleAtTime(group.cuts, playheadMs, angleId, {
        totalDurationMs,
        defaultAngleId,
      });
      const nextGroup: MulticamGroup = { ...group, cuts: nextCuts };
      onChangeGroup(nextGroup);
      return nextGroup;
    },

    switchAngleByIndex(index) {
      const target = group.angles.find((angle) => angle.index === index);
      if (!target) {
        return group;
      }
      if (isOutOfBoundsPlayhead(playheadMs) || resolveActiveAngleId() === target.id) {
        return group;
      }
      const nextCuts = switchAngleAtTime(group.cuts, playheadMs, target.id, {
        totalDurationMs,
        defaultAngleId,
      });
      const nextGroup: MulticamGroup = { ...group, cuts: nextCuts };
      onChangeGroup(nextGroup);
      return nextGroup;
    },

    runWaveformAutoSync() {
      const synced = autoSyncMulticamAngles(group.angles, waveformMsPerBin, {
        referenceAngleId: group.referenceAngleId,
      });
      const nextGroup: MulticamGroup = {
        ...group,
        angles: synced.angles,
      };
      onChangeGroup(nextGroup);
      return {
        group: nextGroup,
        estimates: synced.estimates,
      };
    },

    nudgeAngleOffset(angleId, deltaMs) {
      if (!Number.isFinite(deltaMs) || Math.round(deltaMs) === 0) {
        return group;
      }
      const currentAngle = group.angles.find((angle) => angle.id === angleId);
      if (!currentAngle) {
        return group;
      }
      const nextAngles = nudgeAngleSyncOffset(group.angles, angleId, Math.round(deltaMs));
      const updatedAngle = nextAngles.find((angle) => angle.id === angleId);
      if (updatedAngle && updatedAngle.syncOffsetMs === currentAngle.syncOffsetMs) {
        return group;
      }
      const nextGroup: MulticamGroup = {
        ...group,
        angles: nextAngles,
      };
      onChangeGroup(nextGroup);
      return nextGroup;
    },

    swapSegmentAngle(segmentStartMs, newAngleId) {
      const exists = group.angles.some((angle) => angle.id === newAngleId);
      if (!exists) {
        return group;
      }
      const activeAtSegment = getActiveAngleAtTime(group.angles, group.cuts, segmentStartMs);
      if (activeAtSegment?.id === newAngleId) {
        return group;
      }
      const nextCuts = replaceSegmentAngle(group.cuts, segmentStartMs, newAngleId, {
        totalDurationMs,
        defaultAngleId,
      });
      const nextGroup: MulticamGroup = {
        ...group,
        cuts: nextCuts,
      };
      onChangeGroup(nextGroup);
      return nextGroup;
    },

    deleteCutPoint(cutId) {
      if (!group.cuts.some((cut) => cut.id === cutId)) {
        return group;
      }
      const nextCuts = removeCutPoint(group.cuts, cutId, {
        totalDurationMs,
        defaultAngleId,
      });
      const nextGroup: MulticamGroup = {
        ...group,
        cuts: nextCuts,
      };
      onChangeGroup(nextGroup);
      return nextGroup;
    },

    setAudioMode(mode) {
      const audioFollowsVideo = mode === "follow_video";
      if (
        group.audioMode === mode &&
        group.angles.every((angle) => angle.audioFollowsVideo === audioFollowsVideo)
      ) {
        return group;
      }
      const nextGroup: MulticamGroup = {
        ...group,
        audioMode: mode,
        angles: group.angles.map((angle) => ({
          ...angle,
          audioFollowsVideo,
        })),
      };
      onChangeGroup(nextGroup);
      return nextGroup;
    },

    commitToTimeline() {
      const compiled = compileMulticamToTimelineClips(group, totalDurationMs, targetTrackId);
      onCommitClips?.(compiled, group);
      return compiled;
    },
  };
}

function AngleWaveformStrip({
  angle,
  isActive,
}: {
  readonly angle: MulticamAngle;
  readonly isActive: boolean;
}) {
  const bars = useMemo(
    () => sampleWaveformBars(angle.id, angle.waveformPeaks, 32),
    [angle.id, angle.waveformPeaks],
  );
  return (
    <div
      className="flex h-3.5 min-h-[12px] items-end gap-[2px] rounded-[2px] border border-[#242730] bg-[#0a0b0e] px-1 py-0.5 xl:h-5 xl:px-1.5"
      aria-hidden="true"
    >
      {bars.map((bar) => (
        <span
          key={bar.id}
          style={{
            height: `${Math.round(bar.amp * 100)}%`,
            backgroundColor:
              angle.waveformPeaks && angle.waveformPeaks.length > 0
                ? isActive
                  ? "#ef4444"
                  : angle.colorHex
                : "#475569",
          }}
          className="flex-1 rounded-[1px]"
        />
      ))}
    </div>
  );
}

export function MulticamSwitcherPanel({
  group,
  playheadMs,
  totalDurationMs,
  targetTrackId = DEFAULT_TARGET_TRACK_ID,
  targetTrackLabel,
  waveformMsPerBin = DEFAULT_WAVEFORM_MS_PER_BIN,
  availableAssets,
  onAssignAngleAsset,
  onChangeGroup,
  onSeekMs,
  onCommitClips,
  disabled = false,
}: MulticamSwitcherPanelProps) {
  const [selectedSegmentStartMs, setSelectedSegmentStartMs] = useState<number | null>(null);
  const [syncEstimates, setSyncEstimates] = useState<Record<string, AudioSyncEstimate>>({});
  const [syncSummaryMessage, setSyncSummaryMessage] = useState<string | null>(null);
  const [committedCount, setCommittedCount] = useState<number | null>(null);

  const prevGroupIdRef = useRef(group.id);
  useEffect(() => {
    if (prevGroupIdRef.current !== group.id) {
      prevGroupIdRef.current = group.id;
      setSelectedSegmentStartMs(null);
      setSyncEstimates({});
      setSyncSummaryMessage(null);
      setCommittedCount(null);
    }
  }, [group.id]);

  const cutsSignature = `${group.id}:${totalDurationMs}:${group.cuts
    .map((c) => `${c.id}:${c.angleId}:${c.startMs}`)
    .join(",")}:${group.angles.map((a) => `${a.id}:${a.syncOffsetMs}:${a.assetId}`).join(",")}`;
  const prevCutsKeyRef = useRef(cutsSignature);
  useEffect(() => {
    if (prevCutsKeyRef.current !== cutsSignature) {
      prevCutsKeyRef.current = cutsSignature;
      setCommittedCount(null);
    }
  }, [cutsSignature]);

  const actions = useMemo(
    () =>
      createMulticamSwitcherActions({
        group,
        playheadMs,
        totalDurationMs,
        targetTrackId,
        waveformMsPerBin,
        onChangeGroup,
        onCommitClips,
      }),
    [
      group,
      playheadMs,
      totalDurationMs,
      targetTrackId,
      waveformMsPerBin,
      onChangeGroup,
      onCommitClips,
    ],
  );

  const segments = useMemo(
    () => buildMulticamSegments(group.angles, group.cuts, totalDurationMs),
    [group.angles, group.cuts, totalDurationMs],
  );

  const activeAngle = useMemo(
    () => getActiveAngleAtTime(group.angles, group.cuts, playheadMs),
    [group.angles, group.cuts, playheadMs],
  );

  const referenceAngle = useMemo(
    () =>
      (group.referenceAngleId
        ? group.angles.find((angle) => angle.id === group.referenceAngleId)
        : undefined) ?? resolveDefaultAngle(group.angles),
    [group.angles, group.referenceAngleId],
  );

  const angleBySlot = useMemo(() => {
    const map = new Map<MulticamAngleIndex, MulticamAngle>();
    for (const angle of group.angles) {
      map.set(angle.index, angle);
    }
    return map;
  }, [group.angles]);

  const activeSegment = useMemo<MulticamSegment | null>(() => {
    if (segments.length === 0) return null;
    if (selectedSegmentStartMs !== null) {
      const explicit = segments.find((seg) => seg.startMs === selectedSegmentStartMs);
      if (explicit) return explicit;
    }
    const clampedPlayhead = Math.max(0, Math.min(totalDurationMs, Math.round(playheadMs)));
    return (
      segments.find((seg) => clampedPlayhead >= seg.startMs && clampedPlayhead < seg.endMs) ??
      segments[segments.length - 1]
    );
  }, [segments, selectedSegmentStartMs, playheadMs, totalDurationMs]);

  const hasWaveformsForSync = useMemo(() => {
    const withPeaks = group.angles.filter(
      (angle) => angle.waveformPeaks && angle.waveformPeaks.length > 0,
    );
    return withPeaks.length >= 2;
  }, [group.angles]);

  const playheadPercent =
    totalDurationMs > 0 ? Math.max(0, Math.min(100, (playheadMs / totalDurationMs) * 100)) : 0;

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (disabled || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (isImeComposingStudioKey(event)) {
      return;
    }
    if (isEditableTarget(event.target)) {
      return;
    }
    if (event.key === "Escape") {
      if (selectedSegmentStartMs !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setSelectedSegmentStartMs(null);
      }
      return;
    }
    if (event.repeat) {
      return;
    }
    const slot = resolveMulticamAngleSlotFromKey(event.key);
    if (slot !== null && angleBySlot.has(slot)) {
      event.preventDefault();
      actions.switchAngleByIndex(slot);
      setSelectedSegmentStartMs(null);
    }
  };

  const handleRunAutoSync = () => {
    if (disabled) return;
    const result = actions.runWaveformAutoSync();
    setSyncEstimates(result.estimates);
    const alignedCount = Object.entries(result.estimates).filter(
      ([angleId, est]) => angleId !== referenceAngle?.id && est.confidence >= 0.15,
    ).length;
    setSyncSummaryMessage(
      alignedCount > 0
        ? `波形相関で ${alignedCount} カメラを同期しました`
        : "相関が十分な音声波形が見つかりませんでした",
    );
  };

  const handleCommitClips = () => {
    if (disabled) return;
    const clips = actions.commitToTimeline();
    setCommittedCount(clips.length);
  };

  return (
    <section
      data-testid="multicam-switcher-panel"
      aria-label="マルチカメラ 2×2 同期・ライブ切替パネル"
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      className="flex h-full min-h-0 flex-1 flex-col gap-1.5 overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] xl:gap-2 xl:p-2"
    >
      {/* Top Studio Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Grid2x2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="whitespace-nowrap font-semibold tracking-tight text-[var(--text-primary)]">
            マルチカメラ切替
          </span>
          <span
            data-testid="multicam-group-name"
            className="hidden max-w-[120px] truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] xl:inline"
          >
            {group.name}
          </span>
          {activeAngle ? (
            <span
              data-testid="multicam-live-tally-badge"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--btn-danger-fg)]"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#ef4444]" />
              放送中 カメラ{activeAngle.index}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <span
            data-testid="multicam-playhead-readout"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {formatMulticamTimecode(playheadMs)}
          </span>

          {/* Audio Mode Selector */}
          <fieldset
            data-testid="multicam-audio-mode"
            aria-label="マルチカメラ音声追従モード"
            className="m-0 inline-flex shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0"
          >
            <button
              type="button"
              data-testid="multicam-audio-follow-video"
              aria-pressed={group.audioMode === "follow_video"}
              disabled={disabled}
              onClick={() => actions.setAudioMode("follow_video")}
              className={`inline-flex items-center gap-1 whitespace-nowrap border border-transparent px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                group.audioMode === "follow_video"
                  ? "bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Volume2 className="h-3 w-3 shrink-0" />
              映像に追従
            </button>
            <button
              type="button"
              data-testid="multicam-audio-lock-cam1"
              aria-pressed={group.audioMode === "lock_cam1"}
              disabled={disabled}
              onClick={() => actions.setAudioMode("lock_cam1")}
              className={`inline-flex items-center gap-1 whitespace-nowrap border border-transparent border-l-[var(--border-default)] px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                group.audioMode === "lock_cam1"
                  ? "bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Lock className="h-3 w-3 shrink-0" />
              カメラ1の音声を固定
            </button>
          </fieldset>

          {/* Waveform Auto-Sync Button */}
          <button
            type="button"
            data-testid="multicam-auto-sync-btn"
            disabled={disabled || !hasWaveformsForSync}
            title={
              hasWaveformsForSync
                ? "基準カメラとの音声波形相互相関から開始ズレを自動同期"
                : "波形自動同期には 2 台以上のカメラ波形が必要です"
            }
            onClick={handleRunAutoSync}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <AudioWaveform className="h-3 w-3 shrink-0" />
            波形自動同期
          </button>
        </div>
      </div>

      {syncSummaryMessage ? (
        <div
          role="status"
          data-testid="multicam-sync-status"
          className="flex shrink-0 items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
        >
          <span className="truncate">{syncSummaryMessage}</span>
          <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-[var(--text-muted)]">
            基準: カメラ{referenceAngle?.index ?? 1}
          </span>
        </div>
      ) : null}

      {/* 2x2 Camera Angle Viewer Grid (1 column scrollable on narrow viewports, 2x2 on sm+) */}
      <div
        data-testid="multicam-angle-grid"
        className="grid min-h-0 flex-1 grid-cols-1 auto-rows-auto gap-1.5 overflow-y-auto sm:grid-cols-2 sm:grid-rows-2 sm:auto-rows-fr"
      >
        {CAMERA_SLOTS.map((slot) => {
          const angle = angleBySlot.get(slot);
          const hasAssetSelector = Boolean(availableAssets && onAssignAngleAsset);
          if (!angle) {
            return (
              <div
                key={`empty-slot-${slot}`}
                data-testid={`multicam-angle-empty-${slot}`}
                className="flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-[3px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[var(--text-muted)] sm:min-h-0"
              >
                <div className="flex items-center gap-1">
                  <Camera className="h-3.5 w-3.5 shrink-0" />
                  <span className="whitespace-nowrap text-[10px] font-medium">
                    カメラ{slot} 未割当
                  </span>
                </div>
                {hasAssetSelector && availableAssets && onAssignAngleAsset ? (
                  <select
                    data-testid={`multicam-angle-asset-select-${slot}`}
                    aria-label={`カメラ${slot}の素材を選択`}
                    value=""
                    disabled={disabled || availableAssets.length === 0}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      onAssignAngleAsset(slot, nextId ? nextId : null);
                    }}
                    className="h-[20px] max-w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <option value="">
                      {availableAssets.length > 0 ? "素材を割り当て..." : "映像・画像素材なし"}
                    </option>
                    {availableAssets.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            );
          }

          const isActive = activeAngle?.id === angle.id;
          const isReference = referenceAngle?.id === angle.id;
          const estimate = syncEstimates[angle.id];
          const syncedSourceMs = Math.max(
            0,
            Math.min(angle.durationMs, Math.round(playheadMs - angle.syncOffsetMs)),
          );
          const assignedAssetInPool = Boolean(
            availableAssets?.some((asset) => asset.id === angle.assetId),
          );

          return (
            <div
              key={angle.id}
              data-testid={`multicam-angle-card-${angle.index}`}
              data-active={isActive ? "true" : "false"}
              className={`flex min-h-[72px] flex-col overflow-hidden rounded-[3px] border bg-[var(--bg-panel)] transition-colors sm:min-h-0 ${
                isActive
                  ? "border-[var(--btn-danger-border)] shadow-[0_0_0_1px_var(--btn-danger-border)]"
                  : "border-[var(--border-default)] hover:border-[var(--accent-focus)]"
              }`}
            >
              {/* Clickable Multiview Monitor Area -> Click-to-Cut */}
              <button
                type="button"
                data-testid={`multicam-angle-cut-btn-${angle.index}`}
                disabled={disabled}
                onClick={() => {
                  actions.switchAngleById(angle.id);
                  setSelectedSegmentStartMs(null);
                }}
                className="group flex min-h-0 flex-1 flex-col justify-between gap-1 border border-transparent bg-[var(--bg-canvas)] px-1.5 py-1 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 xl:p-2"
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1">
                    <span
                      style={{
                        backgroundColor: isActive ? "#dc2626" : angle.colorHex,
                        color: isActive ? "#ffffff" : contrastInkForHex(angle.colorHex),
                      }}
                      className="inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-[2px] px-1 font-mono text-[10px] font-bold"
                    >
                      {angle.index}
                    </span>
                    <span className="truncate text-[10px] font-semibold">{angle.label}</span>
                    <span
                      className={`hidden min-w-0 truncate text-[10px] sm:inline ${
                        disabled
                          ? "text-[var(--select-fg-disabled)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      · {angle.assetName}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span
                      className={`hidden whitespace-nowrap font-mono text-[10px] tabular-nums md:inline ${
                        disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
                      }`}
                    >
                      素材 {formatMulticamTimecode(syncedSourceMs)}
                    </span>
                    <span
                      className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1 py-[1px] text-[10px] font-semibold ${
                        isActive
                          ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {isActive ? "放送中" : `キー${angle.index}`}
                    </span>
                  </div>
                </div>

                <AngleWaveformStrip angle={angle} isActive={isActive} />
              </button>

              {/* Compact Unified Asset Picker + Sync Offset + Nudge Bar (1 row fits cleanly in 1280x720) */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5">
                {hasAssetSelector && availableAssets && onAssignAngleAsset ? (
                  <div className="flex min-w-[84px] flex-1 items-center gap-1">
                    <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
                      素材
                    </span>
                    <select
                      data-testid={`multicam-angle-asset-select-${angle.index}`}
                      aria-label={`カメラ${angle.index}の素材を選択`}
                      value={angle.assetId}
                      disabled={disabled}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        onAssignAngleAsset(angle.index, nextId ? nextId : null);
                      }}
                      className="h-[18px] min-w-0 flex-1 truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      {!assignedAssetInPool ? (
                        <option value={angle.assetId}>{angle.assetName}</option>
                      ) : null}
                      {availableAssets.map((asset) => (
                        <option key={asset.id} value={asset.id}>
                          {asset.name}
                        </option>
                      ))}
                      <option value="">未割当にする</option>
                    </select>
                  </div>
                ) : null}

                <div className="flex shrink-0 items-center gap-1">
                  <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">
                    同期
                  </span>
                  <span
                    data-testid={`multicam-offset-readout-${angle.index}`}
                    className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-[1px] font-mono text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
                  >
                    {formatSyncOffsetMs(angle.syncOffsetMs)}
                  </span>
                  {isReference ? (
                    <span className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-[1px] text-[10px] text-[var(--text-secondary)]">
                      基準
                    </span>
                  ) : estimate ? (
                    <span
                      data-testid={`multicam-sync-confidence-${angle.index}`}
                      className="whitespace-nowrap font-mono text-[10px] tabular-nums text-[var(--tone-emerald-fg)]"
                    >
                      {Math.round(estimate.confidence * 100)}%
                    </span>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  {MULTICAM_OFFSET_NUDGE_STEPS_MS.map((delta) => (
                    <button
                      key={`${angle.id}-nudge-${delta}`}
                      type="button"
                      data-testid={`multicam-nudge-${angle.index}-${delta}`}
                      disabled={disabled}
                      onClick={() => actions.nudgeAngleOffset(angle.id, delta)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-[1px] font-mono text-[10px] tabular-nums text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      {delta > 0 ? `+${delta}` : `${delta}`}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pinned Bottom Cut Strip & Commit CTA Footer (always visible without scrolling below the fold) */}
      <div
        data-testid="multicam-sticky-footer"
        className="shrink-0 space-y-1 border-t border-[var(--border-subtle)] pt-1"
      >
        {/* Compact Multicam Cut Strip */}
        <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Scissors className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
              <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                アングル切替ストリップ
              </span>
              <span
                data-testid="multicam-segment-count"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-[1px] font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                {segments.length} 区間
              </span>
            </div>
            <span className="hidden truncate text-[10px] text-[var(--text-muted)] lg:inline">
              1〜4 キーで切替 / 区間クリックで差替
            </span>
          </div>

          {/* Colored Proportional Segment Timeline Strip */}
          <div
            data-testid="multicam-cut-strip"
            className="relative flex h-5 w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)] xl:h-6"
          >
            {segments.map((segment, idx) => {
              const widthPercent =
                totalDurationMs > 0 ? (segment.durationMs / totalDurationMs) * 100 : 0;
              const isSelected = activeSegment?.startMs === segment.startMs;

              return (
                <button
                  key={`${segment.startMs}-${segment.angleId}`}
                  type="button"
                  data-testid={`multicam-segment-${idx}`}
                  data-angle-id={segment.angleId}
                  data-selected={isSelected ? "true" : "false"}
                  disabled={disabled}
                  style={{
                    width: `${widthPercent}%`,
                    backgroundColor: segment.colorHex,
                    color: contrastInkForHex(segment.colorHex),
                  }}
                  title={`カメラ${segment.angleIndex} ${segment.angleLabel} (${formatMulticamTimecode(
                    segment.startMs,
                  )} – ${formatMulticamTimecode(segment.endMs)})`}
                  onClick={() => {
                    if (disabled) return;
                    setSelectedSegmentStartMs(segment.startMs);
                    onSeekMs?.(segment.startMs);
                  }}
                  className={`relative flex h-full min-w-[20px] items-center justify-center border-r border-[var(--meter-well-bg)] px-1 text-[10px] font-semibold disabled:cursor-not-allowed disabled:opacity-100 ${
                    isSelected ? "ring-2 ring-inset ring-[var(--text-primary)]" : ""
                  }`}
                >
                  <span className="truncate whitespace-nowrap">カメラ{segment.angleIndex}</span>
                </button>
              );
            })}

            {/* Live Playhead Indicator */}
            <div
              aria-hidden="true"
              style={{ left: `${playheadPercent}%` }}
              className="pointer-events-none absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[#ef4444]"
            />
          </div>

          {/* Selected Segment Quick Angle Swap & Cut Delete Bar */}
          {activeSegment ? (
            <div
              data-testid="multicam-segment-editor"
              className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5"
            >
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                <span className="whitespace-nowrap font-semibold text-[var(--text-primary)]">
                  区間 {formatMulticamTimecode(activeSegment.startMs)}–
                  {formatMulticamTimecode(activeSegment.endMs)}
                </span>
                <span className="hidden whitespace-nowrap text-[10px] text-[var(--text-muted)] xl:inline">
                  元映像 {formatMulticamTimecode(activeSegment.sourceInMs)}–
                  {formatMulticamTimecode(activeSegment.sourceOutMs)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">
                  差替:
                </span>
                {group.angles.map((angle) => {
                  const isCurrent = activeSegment.angleId === angle.id;
                  return (
                    <button
                      key={`swap-${angle.id}`}
                      type="button"
                      data-testid={`multicam-swap-segment-angle-${angle.index}`}
                      disabled={disabled || isCurrent}
                      onClick={() => actions.swapSegmentAngle(activeSegment.startMs, angle.id)}
                      className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                        isCurrent
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      カメラ{angle.index}
                    </button>
                  );
                })}

                {activeSegment.cutId !== null && activeSegment.startMs > 0 ? (
                  <button
                    type="button"
                    data-testid="multicam-delete-cut-btn"
                    disabled={disabled}
                    onClick={() => {
                      if (activeSegment.cutId) {
                        actions.deleteCutPoint(activeSegment.cutId);
                        setSelectedSegmentStartMs(null);
                      }
                    }}
                    className="ml-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-[1px] text-[10px] text-[var(--btn-danger-fg)] transition-colors hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-2.5 w-2.5 shrink-0" />
                    カット点削除
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {/* Bottom Action Footer */}
        <div
          data-testid="multicam-commit-footer"
          className="flex shrink-0 flex-wrap items-center justify-between gap-1.5"
        >
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
            <span className="whitespace-nowrap">
              {group.angles.length} カメラ / {segments.length} 区間 / 尺{" "}
              {formatMulticamTimecode(totalDurationMs)}
            </span>
            {targetTrackLabel ? (
              <span
                data-testid="multicam-target-track-badge"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-[1px] text-[10px] text-[var(--text-secondary)]"
              >
                配置先: {targetTrackLabel}
              </span>
            ) : null}
            {committedCount !== null ? (
              <span
                role="status"
                data-testid="multicam-committed-badge"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-[1px] text-[10px] text-[var(--tone-emerald-fg)]"
              >
                <Check className="h-2.5 w-2.5 shrink-0" />
                {committedCount} クリップ確定済
              </span>
            ) : null}
          </div>

          <button
            type="button"
            data-testid="multicam-commit-clips-btn"
            disabled={disabled || segments.length === 0}
            onClick={handleCommitClips}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            タイムラインへ確定配置
          </button>
        </div>
      </div>
    </section>
  );
}
