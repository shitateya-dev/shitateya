import { AlertTriangle, Crosshair, Link2, RotateCcw, Undo2, Unlink } from "lucide-react";
import { useMemo, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  TimelineClipDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { ANCHOR_PRESETS, detectParentCycleInTimeline } from "./parentAnchorMath";

export interface ParentAnchorSectionProps {
  readonly studio: StudioStateController;
  readonly selectedTrack: TimelineTrackDto_Serialize | null;
  readonly selectedClip: TimelineClipDto_Serialize | null;
  readonly disabled?: boolean;
}

export function ParentAnchorSection({
  studio,
  selectedTrack,
  selectedClip,
  disabled = false,
}: ParentAnchorSectionProps) {
  const [preserveVisualOnAnchor, setPreserveVisualOnAnchor] = useState(false);
  const [errorState, setErrorState] = useState<{
    readonly clipId: string;
    readonly message: string;
  } | null>(null);
  const errorMessage =
    selectedClip && errorState?.clipId === selectedClip.id ? errorState.message : null;
  const setErrorMessage = (message: string | null) => {
    if (!message || !selectedClip) {
      setErrorState(null);
    } else {
      setErrorState({ clipId: selectedClip.id, message });
    }
  };

  const timeline = studio.timeline;
  const isVideoClip = Boolean(selectedClip && selectedTrack?.kind === "video");
  const isDisabled = disabled || !isVideoClip || !selectedClip;

  const anchorX = selectedClip?.anchorX ?? 0;
  const anchorY = selectedClip?.anchorY ?? 0;
  const currentParentId = selectedClip?.parentClipId ?? "";

  const videoClipOptions = useMemo(() => {
    if (!timeline || !selectedClip) return [];
    const options: {
      readonly id: string;
      readonly name: string;
      readonly trackId: string;
      readonly cycleReason: string | null;
    }[] = [];
    for (const track of timeline.tracks) {
      if (track.kind !== "video") continue;
      for (const clip of track.clips) {
        const cycleReason = detectParentCycleInTimeline(timeline, selectedClip.id, clip.id);
        options.push({
          id: clip.id,
          name: clip.name,
          trackId: track.id,
          cycleReason,
        });
      }
    }
    return options;
  }, [selectedClip, timeline]);

  const currentParentClip = useMemo(
    () => videoClipOptions.find((opt) => opt.id === currentParentId) ?? null,
    [currentParentId, videoClipOptions],
  );

  const isCustomAnchor = Math.abs(anchorX) > 1e-4 || Math.abs(anchorY) > 1e-4;

  const applyAnchor = async (nextX: number, nextY: number) => {
    if (!selectedClip || isDisabled) return;
    setErrorMessage(null);
    const err = await studio.setClipAnchor?.(selectedClip.id, nextX, nextY, {
      preserveVisualPosition: preserveVisualOnAnchor,
      atTimeMs: studio.playheadMs,
    });
    if (err) {
      setErrorMessage(err);
    }
  };

  const handleParentChange = async (nextParentId: string) => {
    if (!selectedClip || isDisabled) return;
    const normalized = nextParentId.trim() || null;
    if (normalized) {
      const localCycleErr = detectParentCycleInTimeline(timeline, selectedClip.id, normalized);
      if (localCycleErr) {
        setErrorMessage(localCycleErr);
        return;
      }
    }
    setErrorMessage(null);
    const err = await studio.setClipParent?.(selectedClip.id, normalized, {
      preserveVisualPose: true,
      atTimeMs: studio.playheadMs,
    });
    if (err) {
      setErrorMessage(err);
    }
  };

  const handleUnparentPreservingPose = async () => {
    if (!selectedClip || !currentParentId || isDisabled) return;
    setErrorMessage(null);
    const err = await studio.setClipParent?.(selectedClip.id, null, {
      preserveVisualPose: true,
      atTimeMs: studio.playheadMs,
    });
    if (err) {
      setErrorMessage(err);
    }
  };

  return (
    <div
      data-testid="parent-anchor-section"
      className="mt-2 space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]"
    >
      {/* Header & Active Status */}
      <div className="flex items-center justify-between gap-1.5">
        <span className="flex min-w-0 items-center gap-1 font-semibold text-[var(--text-primary)]">
          <Crosshair className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">支点・親子連動</span>
        </span>
        <span
          data-testid="parent-anchor-status-badge"
          data-parented={currentParentId ? "true" : "false"}
          className={`max-w-[138px] truncate rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
            currentParentId
              ? "border-[var(--accent-focus)]/65 bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
          }`}
        >
          {currentParentClip ? `親: ${currentParentClip.name}` : "独立"}
        </span>
      </div>

      {/* Anchor Point Presets */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            支点（アンカーポイント）
          </span>
          <button
            type="button"
            data-testid="parent-anchor-reset-btn"
            disabled={isDisabled || !isCustomAnchor}
            onClick={() => void applyAnchor(0, 0)}
            title="支点を中央 (0.00, 0.00) へ戻す"
            className="inline-flex h-[18px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>中央へ</span>
          </button>
        </div>

        <div className="grid grid-cols-5 gap-1">
          {ANCHOR_PRESETS.map((preset) => {
            const active =
              isVideoClip &&
              Math.abs(anchorX - preset.anchorX) < 0.015 &&
              Math.abs(anchorY - preset.anchorY) < 0.015;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`parent-anchor-preset-${preset.id}`}
                aria-pressed={active}
                disabled={isDisabled}
                onClick={() => void applyAnchor(preset.anchorX, preset.anchorY)}
                className={`h-[21px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="space-y-1 pt-0.5">
          <PrecisionSlider
            label="支点 X"
            value={anchorX}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            disabled={isDisabled}
            onChange={(nextX) => void applyAnchor(nextX, anchorY)}
          />
          <PrecisionSlider
            label="支点 Y"
            value={anchorY}
            min={-1}
            max={1}
            step={0.02}
            bipolar
            precision={2}
            disabled={isDisabled}
            onChange={(nextY) => void applyAnchor(anchorX, nextY)}
          />
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 pt-0.5 text-[10px] text-[var(--text-secondary)] select-none">
          <input
            type="checkbox"
            data-testid="parent-anchor-preserve-visual-checkbox"
            checked={preserveVisualOnAnchor}
            disabled={isDisabled}
            onChange={(e) => setPreserveVisualOnAnchor(e.target.checked)}
            className="h-3 w-3 accent-[var(--accent-focus)]"
          />
          <span>見た目を保って支点だけ移動</span>
        </label>
      </div>

      {/* Parent Selection & Pose-Preserving Unparent */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex items-center gap-2">
          <label
            htmlFor="parent-anchor-parent-select"
            className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]"
          >
            <Link2 className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>親クリップ</span>
          </label>
          <select
            id="parent-anchor-parent-select"
            data-testid="parent-anchor-parent-select"
            aria-label="親クリップを選択"
            disabled={isDisabled}
            value={currentParentId}
            onChange={(e) => void handleParentChange(e.target.value)}
            className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="">なし（独立）</option>
            {videoClipOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.name} ({opt.trackId.toUpperCase()}){opt.cycleReason ? " — 循環不可" : ""}
              </option>
            ))}
          </select>
        </div>

        {currentParentClip && (
          <div className="space-y-1">
            <div
              data-testid="parent-anchor-active-link-info"
              className="rounded-[2px] border border-[var(--accent-focus)]/45 bg-[var(--accent-tint)] px-2 py-1 text-[10px] leading-snug text-[var(--text-primary)]"
            >
              「{currentParentClip.name}」の移動・拡大・回転へ支点 ({anchorX.toFixed(2)},{" "}
              {anchorY.toFixed(2)}) 基準で連動中
            </div>
            <button
              type="button"
              data-testid="parent-anchor-unparent-btn"
              disabled={isDisabled}
              onClick={() => void handleUnparentPreservingPose()}
              className="flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/65 bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Unlink className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>連動解除（姿勢を保持）</span>
            </button>
          </div>
        )}

        {studio.project?.canUndo && (
          <button
            type="button"
            data-testid="parent-anchor-undo-btn"
            onClick={() => void studio.undo()}
            className="flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            <Undo2 className="h-3 w-3" />
            <span>直前の操作を元に戻す (Undo)</span>
          </button>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="parent-anchor-error"
            className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--status-danger)]" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
}
