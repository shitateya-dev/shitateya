import {
  BookOpen,
  Clock,
  Film,
  Pause,
  Play,
  Repeat,
  SkipBack,
  Sparkles,
  Volume2,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { formatTimecode } from "../../app/timecode";
import {
  computeStoryboardTimelineLayout,
  evaluateAnimaticAtTime,
  formatDurationSecondsAndFrames,
  type StoryboardCut,
} from "./storyboardEngine";

export interface StoryboardAnimaticMonitorProps {
  cuts: readonly StoryboardCut[];
  fps: number;
  playheadMs: number;
  isPlaying: boolean;
  loopPlayback: boolean;
  onSetPlayheadMs: (timeMs: number) => void;
  onTogglePlayback: () => void;
  onSetIsPlaying: (playing: boolean) => void;
  onStepCut: (delta: -1 | 1) => void;
  onSetLoopPlayback: (loop: boolean) => void;
  onSelectCut: (cutId: string) => void;
}

export function StoryboardAnimaticMonitor({
  cuts,
  fps,
  playheadMs,
  isPlaying,
  loopPlayback,
  onSetPlayheadMs,
  onTogglePlayback,
  onSetIsPlaying,
  onStepCut,
  onSetLoopPlayback,
  onSelectCut,
}: StoryboardAnimaticMonitorProps) {
  const layout = computeStoryboardTimelineLayout(cuts);
  const frame = evaluateAnimaticAtTime(cuts, playheadMs);
  const activeCut = frame.activeEntry?.cut ?? null;
  const playheadRef = useRef(playheadMs);
  playheadRef.current = playheadMs;

  useEffect(() => {
    if (!isPlaying || layout.totalDurationMs <= 0) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const deltaMs = Math.max(0, Math.min(200, now - lastTs));
      lastTs = now;
      const nextMs = playheadRef.current + deltaMs;
      if (nextMs >= layout.totalDurationMs) {
        if (loopPlayback) {
          onSetPlayheadMs(nextMs % layout.totalDurationMs);
        } else {
          onSetPlayheadMs(layout.totalDurationMs);
          onSetIsPlaying(false);
          return;
        }
      } else {
        onSetPlayheadMs(nextMs);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, layout.totalDurationMs, loopPlayback, onSetIsPlaying, onSetPlayheadMs]);

  const handleScrub = (rawValue: string) => {
    const next = Number(rawValue);
    if (Number.isFinite(next)) {
      onSetPlayheadMs(next);
      const nextFrame = evaluateAnimaticAtTime(cuts, next);
      if (nextFrame.activeEntry) {
        onSelectCut(nextFrame.activeEntry.cut.cutId);
      }
    }
  };

  return (
    <section
      data-testid="storyboard-animatic-monitor"
      aria-label="アニマティック仮再生モニター"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-canvas)]"
    >
      {/* Compact Monitor Header */}
      <div className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <Film className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span className="truncate font-semibold text-[var(--text-primary)]">
            仮再生モニター（アニマティック）
          </span>
          {activeCut && frame.activeEntry && (
            <span
              data-testid="animatic-active-cut-badge"
              className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
            >
              #{frame.activeEntry.index + 1} · {activeCut.cutCode}
            </span>
          )}
          {activeCut && (
            <span
              data-testid="animatic-media-mode-badge"
              className={`shrink-0 rounded-[2px] border px-1.5 py-0 text-[10px] font-semibold ${
                frame.isFinalMedia
                  ? "border-[#2e7d57] bg-[#173626] text-[#6ce0a8]"
                  : "border-[#5d687d] bg-[#222733] text-[#c7d0e0]"
              }`}
            >
              {frame.isFinalMedia ? "本番素材" : "仮絵（ラフ）"}
            </span>
          )}
          {activeCut?.storyContext?.isFlashback && (
            <span
              data-testid="animatic-flashback-badge"
              className="hidden shrink-0 items-center gap-1 rounded-[2px] border border-[#8c6723] bg-[#362811] px-1.5 py-0 text-[10px] font-semibold text-[#f3c669] sm:inline-flex"
            >
              <Clock className="h-2.5 w-2.5" />
              回想 · {activeCut.storyContext.storyTimeLabel || "別時点"}
            </span>
          )}
        </div>
        <span
          data-testid="animatic-timecode"
          className="font-timecode shrink-0 text-[11px] text-[var(--text-secondary)]"
        >
          {formatTimecode(frame.timeMs, fps)} / {formatTimecode(layout.totalDurationMs, fps)}
        </span>
      </div>

      {/* 16:9 Stage Viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#0e1014] p-2">
        {activeCut ? (
          <div className="relative flex h-full max-h-full w-full max-w-full items-center justify-center">
            <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[#14171e] shadow-md">
              <img
                data-testid="animatic-stage-image"
                src={frame.activeVisualUrl}
                alt={`${activeCut.cutCode} ${activeCut.title}`}
                className="h-full w-full object-contain"
              />

              {/* Top-left cut info overlay */}
              <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap items-center gap-1">
                <span className="rounded-[2px] bg-[#0c0e13]/85 px-1.5 py-0.5 text-[10px] font-semibold text-[#f3f5f8] backdrop-blur-xs">
                  {activeCut.cutCode} · {activeCut.title}
                </span>
                <span className="rounded-[2px] bg-[#0c0e13]/80 px-1.5 py-0.5 text-[10px] tabular-nums text-[#b8c1d1]">
                  {formatDurationSecondsAndFrames(activeCut.durationMs, fps)}
                </span>
              </div>

              {/* Top-right story time chip when linked */}
              {activeCut.storyContext && (
                <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 rounded-[2px] border border-[#3e4656] bg-[#12151c]/88 px-1.5 py-0.5 text-[10px] text-[#d7deea]">
                  <BookOpen className="h-3 w-3 shrink-0 text-[#7fb2ff]" />
                  <span className="max-w-[200px] truncate">
                    {activeCut.storyContext.storyTimeLabel ||
                      activeCut.storyContext.scriptSceneLabel}
                  </span>
                </div>
              )}

              {/* Bottom dialogue subtitle overlay */}
              {activeCut.dialogue.trim() && (
                <div className="pointer-events-none absolute inset-x-3 bottom-2.5 flex justify-center">
                  <div
                    data-testid="animatic-dialogue-overlay"
                    className="max-w-[92%] rounded-[3px] bg-[#080a0e]/88 px-3 py-1 text-center text-[12px] font-medium leading-snug text-[#f7f9fc] shadow"
                  >
                    {activeCut.dialogue}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5 text-center text-[12px] text-[var(--text-muted)]">
            <Sparkles className="h-5 w-5 opacity-60" />
            <span>カットがありません。下の「絵からカット追加」から始めてください。</span>
          </div>
        )}
      </div>

      {/* Direction Notes & Audio Cue Strip */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px]">
        <div className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">
          <span className="mr-1.5 font-semibold text-[var(--text-primary)]">演出指示:</span>
          <span data-testid="animatic-direction-notes">
            {activeCut?.directionNotes.trim() || "（指示メモ未入力）"}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {activeCut?.audioAttachment ? (
            <span
              data-testid="animatic-audio-badge"
              className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-[2px] border border-[#2f5f49] bg-[#182e24] px-1.5 py-0.5 text-[10px] text-[#7ed6aa]"
            >
              <Volume2 className="h-3 w-3 shrink-0" />
              <span className="truncate">{activeCut.audioAttachment.label}</span>
            </span>
          ) : (
            <span className="text-[10px] text-[var(--text-muted)]">音声メモなし</span>
          )}
        </div>
      </div>

      {/* Multi-Cut Proportional Scrubber & Transport Controls */}
      <div className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2">
        {/* Proportional Cut Bar */}
        <div
          data-testid="animatic-cut-progress-bar"
          className="flex h-[14px] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
        >
          {layout.entries.map((entry) => {
            const widthPct =
              layout.totalDurationMs > 0
                ? (entry.durationMs / layout.totalDurationMs) * 100
                : 100 / Math.max(1, layout.entries.length);
            const isCurrent = frame.activeEntry?.cut.cutId === entry.cut.cutId;
            return (
              <button
                key={entry.cut.cutId}
                type="button"
                title={`${entry.cut.cutCode} ${entry.cut.title} (${(entry.durationMs / 1000).toFixed(1)}秒)`}
                onClick={() => {
                  onSetPlayheadMs(entry.startMs);
                  onSelectCut(entry.cut.cutId);
                }}
                style={{ width: `${widthPct}%` }}
                className={`flex h-full min-w-0 items-center justify-center truncate border-r border-[var(--bg-canvas)] px-1 text-[10px] font-semibold transition-colors last:border-r-0 ${
                  isCurrent
                    ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : entry.cut.useFinalMedia
                      ? "bg-[#234a38] text-[#9de6c0] hover:bg-[#2c5c46]"
                      : entry.cut.storyContext?.isFlashback
                        ? "bg-[#45341b] text-[#f0c975] hover:bg-[#574122]"
                        : "bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)]"
                }`}
              >
                <span className="truncate">{entry.cut.cutCode}</span>
              </button>
            );
          })}
        </div>

        {/* Fine Range Slider + Transport Row */}
        <div className="flex items-center gap-2">
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="animatic-reset-start-btn"
              title="先頭へ戻る"
              aria-label="先頭へ戻る"
              onClick={() => {
                onSetPlayheadMs(0);
                if (cuts[0]) onSelectCut(cuts[0].cutId);
              }}
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="animatic-prev-cut-btn"
              title="前のカットへ"
              aria-label="前のカットへ"
              onClick={() => onStepCut(-1)}
              className="flex h-[24px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              前カット
            </button>
            <button
              type="button"
              data-testid="animatic-play-toggle-btn"
              aria-label={isPlaying ? "仮再生を一時停止" : "仮再生を開始"}
              onClick={onTogglePlayback}
              className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{isPlaying ? "一時停止" : "仮再生"}</span>
            </button>
            <button
              type="button"
              data-testid="animatic-next-cut-btn"
              title="次のカットへ"
              aria-label="次のカットへ"
              onClick={() => onStepCut(1)}
              className="flex h-[24px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              次カット
            </button>
            <button
              type="button"
              data-testid="animatic-loop-toggle-btn"
              aria-pressed={loopPlayback}
              title="ループ再生の切替"
              aria-label="ループ再生"
              onClick={() => onSetLoopPlayback(!loopPlayback)}
              className={`flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border ${
                loopPlayback
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Repeat className="h-3.5 w-3.5" />
            </button>
          </div>

          <input
            type="range"
            data-testid="animatic-scrub-slider"
            aria-label="仮再生スクラブ位置"
            min={0}
            max={Math.max(100, layout.totalDurationMs)}
            step={50}
            value={Math.min(frame.timeMs, Math.max(100, layout.totalDurationMs))}
            onChange={(e) => handleScrub(e.target.value)}
            className="st-range min-w-0 flex-1"
          />

          <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-secondary)]">
            {(frame.timeMs / 1000).toFixed(1)}s / {(layout.totalDurationMs / 1000).toFixed(1)}s
          </span>
        </div>
      </div>
    </section>
  );
}
