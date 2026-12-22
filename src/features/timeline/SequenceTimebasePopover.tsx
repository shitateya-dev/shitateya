import { AlertTriangle, CheckCircle2, Clock, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  computeSequenceTimebaseSummary,
  type RationalFpsPreset,
  rationalFpsEquals,
  STANDARD_RATIONAL_FPS_PRESETS,
  supportsDropFrame,
} from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";

export interface SequenceTimebasePopoverProps {
  timeline: TimelineSnapshotDto_Serialize;
  onSelectDeliveryFps?: (options: {
    fps: number;
    fpsNum: number;
    fpsDen: number;
    dropFrameTimecode: boolean;
  }) => void | Promise<void>;
  /** テストや初期確認でポップオーバーを開いた状態にする場合に指定 */
  defaultOpen?: boolean;
}

const DELIVERY_RATE_KEYS = ["23.976", "24", "29.97", "30", "59.94", "60"] as const;

export function SequenceTimebasePopover({
  timeline,
  onSelectDeliveryFps,
  defaultOpen = false,
}: SequenceTimebasePopoverProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [anchorRect, setAnchorRect] = useState<{
    left: number;
    top: number;
    bottom: number;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const summary = useMemo(() => computeSequenceTimebaseSummary(timeline), [timeline]);
  const presets = useMemo(
    () =>
      DELIVERY_RATE_KEYS.map((key) =>
        STANDARD_RATIONAL_FPS_PRESETS.find((preset) => preset.key === key),
      ).filter((preset): preset is RationalFpsPreset => Boolean(preset)),
    [],
  );

  const onCloseRef = useRef(() => {
    setOpen(false);
  });

  useEffect(() => {
    if (!open) return;
    const updateAnchor = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) {
        setAnchorRect({ left: rect.left, top: rect.top, bottom: rect.bottom });
      }
    };
    updateAnchor();
    const handlePointerDown = (event: MouseEvent) => {
      if (
        typeof document !== "undefined" &&
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        onCloseRef.current();
      }
    };
    const unregisterEscape = registerModalEscapeHandler(() => {
      onCloseRef.current();
    });
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", updateAnchor);
    return () => {
      unregisterEscape();
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", updateAnchor);
    };
  }, [open]);

  const canDropFrame = supportsDropFrame(summary.sequenceFps);

  const handleSelectPreset = (preset: RationalFpsPreset) => {
    const nextDf = preset.supportsDropFrame
      ? summary.dropFrameTimecode || preset.key === "29.97" || preset.key === "59.94"
      : false;
    void onSelectDeliveryFps?.({
      fps: preset.fps,
      fpsNum: preset.num,
      fpsDen: preset.den,
      dropFrameTimecode: nextDf,
    });
  };

  const handleToggleDropFrame = (nextDf: boolean) => {
    if (!canDropFrame) return;
    void onSelectDeliveryFps?.({
      fps: timeline.fps,
      fpsNum: summary.sequenceFps.num,
      fpsDen: summary.sequenceFps.den,
      dropFrameTimecode: nextDf,
    });
  };

  const popoverStyle = useMemo(() => {
    if (!anchorRect || typeof window === "undefined") {
      return undefined;
    }
    const popoverWidth = 328;
    const maxLeft = Math.max(8, window.innerWidth - popoverWidth - 12);
    const left = Math.max(8, Math.min(anchorRect.left, maxLeft));
    const spaceAbove = anchorRect.top;
    const spaceBelow = window.innerHeight - anchorRect.bottom;
    if (spaceAbove >= 340 || spaceAbove > spaceBelow) {
      return {
        position: "fixed" as const,
        left: `${left}px`,
        bottom: `${Math.max(8, window.innerHeight - anchorRect.top + 6)}px`,
      };
    }
    return {
      position: "fixed" as const,
      left: `${left}px`,
      top: `${Math.min(window.innerHeight - 8, anchorRect.bottom + 6)}px`,
    };
  }, [anchorRect]);

  const popoverDialog = open ? (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="シーケンス時間基準と撮影速度同期"
      data-testid="sequence-timebase-popover"
      style={popoverStyle}
      className={`${
        popoverStyle ? "z-[45]" : "absolute left-0 top-[24px] z-[45]"
      } w-[328px] max-w-[92vw] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[11px] text-[var(--text-primary)] shadow-lg`}
    >
      {/* Header */}
      <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
          <Clock className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>納品フレームレート・時間基準</span>
        </div>
        <button
          type="button"
          aria-label="時間基準設定を閉じる"
          onClick={() => setOpen(false)}
          className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Delivery FPS Presets */}
      <div className="mb-2.5">
        <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>採用する納品速度</span>
          <span data-testid="sequence-timebase-fraction" className="tabular-nums">
            有理数比 {summary.fractionLabel}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {presets.map((preset) => {
            const active = rationalFpsEquals(summary.sequenceFps, {
              num: preset.num,
              den: preset.den,
            });
            return (
              <button
                key={preset.key}
                type="button"
                data-testid={`delivery-fps-option-${preset.key}`}
                aria-pressed={active}
                onClick={() => handleSelectPreset(preset)}
                className={`flex flex-col items-start rounded-[3px] border px-2 py-1 text-left transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="text-[10.5px] font-semibold tabular-nums">
                  {preset.shortLabel} fps
                </span>
                <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                  {preset.fractionLabel}
                </span>
              </button>
            );
          })}
        </div>

        {canDropFrame && (
          <div className="mt-1.5 flex items-center justify-between rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
            <span className="text-[10px] text-[var(--text-secondary)]">
              タイムコード表記（NTSC）
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="timecode-mode-df"
                aria-pressed={summary.dropFrameTimecode}
                onClick={() => handleToggleDropFrame(true)}
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                  summary.dropFrameTimecode
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                DF (;)
              </button>
              <button
                type="button"
                data-testid="timecode-mode-ndf"
                aria-pressed={!summary.dropFrameTimecode}
                onClick={() => handleToggleDropFrame(false)}
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                  !summary.dropFrameTimecode
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                NDF (:)
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Finished Duration & Sync Precision Summary */}
      <div
        data-testid="sequence-timebase-summary"
        className="mb-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between text-[10px]">
          <span className="text-[var(--text-muted)]">採用中の納品速度</span>
          <span
            data-testid="sequence-timebase-adopted-rate"
            className="font-semibold text-[var(--text-primary)] tabular-nums"
          >
            {summary.displayLabel}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[10px]">
          <span className="text-[var(--text-muted)]">仕上がり尺（有理数計算）</span>
          <span
            data-testid="sequence-timebase-duration"
            className="font-semibold text-[var(--text-primary)] tabular-nums"
          >
            {summary.durationTimecode}（{summary.totalFrames} コマ ·{" "}
            {summary.exactDurationSec.toFixed(3)}秒）
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[10px]">
          <span className="text-[var(--text-muted)]">音・映像の同期許容（1 コマ）</span>
          <span className="text-[var(--text-secondary)] tabular-nums">
            {summary.frameDurationMs.toFixed(2)} ms 未満 · ドリフトゼロ
          </span>
        </div>
      </div>

      {/* Mixed Source FPS Audit */}
      <div>
        <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>素材の元の撮影速度</span>
          <span className="tabular-nums">{summary.videoClips.length} クリップ</span>
        </div>

        {summary.hasMixedFrameRates ? (
          <div
            data-testid="sequence-mixed-fps-warning"
            className="mb-1.5 flex items-start gap-1.5 rounded-[3px] border border-[var(--status-warn)]/50 bg-[var(--status-warn)]/10 px-2 py-1.5 text-[10px] text-[var(--text-primary)]"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
            <span>
              納品速度と異なる撮影速度の素材が {summary.mismatchedClipCount}{" "}
              件混在しています。有理数時間基準で出力 1 コマ未満の同期を保ちます。
            </span>
          </div>
        ) : (
          <div
            data-testid="sequence-uniform-fps-ok"
            className="mb-1.5 flex items-center gap-1.5 rounded-[3px] border border-[var(--status-ok)]/40 bg-[var(--status-ok)]/10 px-2 py-1 text-[10px] text-[var(--text-primary)]"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
            <span>撮影速度の混在はありません（納品速度と一致）</span>
          </div>
        )}

        {summary.videoClips.length > 0 && (
          <div
            data-testid="sequence-source-fps-list"
            className="max-h-[120px] space-y-1 overflow-y-auto pr-0.5"
          >
            {summary.videoClips.map((entry) => (
              <div
                key={entry.clipId}
                className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
              >
                <span className="truncate text-[var(--text-primary)]">{entry.clipName}</span>
                <span
                  className={`shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                    entry.matchesSequenceFps
                      ? "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      : "bg-[var(--status-warn)]/15 text-[var(--status-warn)]"
                  }`}
                >
                  {entry.sourceFpsLabel}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        ref={buttonRef}
        type="button"
        data-testid="sequence-timebase-badge"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        title={`シーケンス納品速度: ${summary.displayLabel} (${summary.fractionLabel}) · 仕上がり尺 ${summary.durationTimecode}${
          summary.hasMixedFrameRates ? ` · 撮影速度混在 ${summary.mismatchedClipCount} 件` : ""
        }`}
        className={`flex h-[18px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium tabular-nums transition-colors ${
          summary.hasMixedFrameRates
            ? "border-[var(--status-warn)]/60 bg-[var(--status-warn)]/12 text-[var(--text-primary)] hover:border-[var(--status-warn)]"
            : open
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        }`}
      >
        <Clock className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
        <span>{summary.compactLabel}</span>
        {summary.hasMixedFrameRates && (
          <span
            data-testid="sequence-timebase-mixed-dot"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
            aria-hidden="true"
          />
        )}
      </button>
      {popoverDialog &&
        (typeof document !== "undefined" && document.body
          ? createPortal(popoverDialog, document.body)
          : popoverDialog)}
    </div>
  );
}
