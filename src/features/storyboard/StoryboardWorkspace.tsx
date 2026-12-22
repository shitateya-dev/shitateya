import {
  CheckCircle2,
  Clapperboard,
  Film,
  ImagePlus,
  Loader2,
  Redo2,
  Send,
  Undo2,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { MediaPoolItem } from "../../app/studioTypes";
import { StoryboardAnimaticMonitor } from "./StoryboardAnimaticMonitor";
import { StoryboardCutEditor } from "./StoryboardCutEditor";
import { StoryboardCutStrip } from "./StoryboardCutStrip";
import {
  computeStoryboardTimelineLayout,
  evaluateAnimaticAtTime,
  formatDurationSecondsAndFrames,
  type StoryboardCut,
} from "./storyboardEngine";
import { storyboardActions, useStoryboardState } from "./storyboardStore";

export interface StoryboardWorkspaceProps {
  projectId?: string | null;
  fps?: number;
  mediaPool: readonly MediaPoolItem[];
  mediaThumbUrls: ReadonlyMap<string, string>;
  onSyncToTimeline: (cuts: readonly StoryboardCut[]) => Promise<{
    syncedCutCount: number;
    syncedSubtitleCount: number;
    totalDurationMs: number;
    linksByCutId: Record<
      string,
      {
        linkedTimelineClipId: string;
        linkedSubtitleCueId?: string;
        linkedAudioClipId?: string;
      }
    >;
    syncedAtIso: string;
  } | null>;
  onOpenTimelineWorkspace?: () => void;
  className?: string;
}

export function StoryboardWorkspace({
  projectId,
  fps = 30,
  mediaPool,
  mediaThumbUrls,
  onSyncToTimeline,
  onOpenTimelineWorkspace,
  className = "",
}: StoryboardWorkspaceProps) {
  const { session } = useStoryboardState();
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    storyboardActions.setActiveProject(projectId);
  }, [projectId]);

  const layout = computeStoryboardTimelineLayout(session.cuts);
  const frame = evaluateAnimaticAtTime(session.cuts, session.playheadMs);
  const selectedEntry =
    layout.entries.find((entry) => entry.cut.cutId === session.selectedCutId) ??
    layout.entries[0] ??
    null;
  const finalizedCount = session.cuts.filter(
    (cut) => cut.useFinalMedia && Boolean(cut.finalMediaPath),
  ).length;

  const handleSyncClick = async () => {
    if (syncing || session.cuts.length === 0) return;
    setSyncing(true);
    try {
      const result = await onSyncToTimeline(session.cuts);
      if (result) {
        storyboardActions.markTimelineSynced(
          result.linksByCutId,
          result.syncedAtIso,
          `本編タイムラインへ ${result.syncedCutCount} カット・字幕 ${result.syncedSubtitleCount} 件を反映しました（合計 ${(result.totalDurationMs / 1000).toFixed(1)}秒）`,
        );
      }
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      data-testid="storyboard-studio-workspace"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Storyboard Action Bar */}
      <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <Clapperboard
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.7}
            />
            <span>絵コンテ</span>
          </div>
          <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />
          <span
            data-testid="storyboard-total-duration-badge"
            className="font-timecode shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)]"
          >
            合計 {formatDurationSecondsAndFrames(layout.totalDurationMs, fps)} · {layout.cutCount}
            カット
          </span>
          <span
            data-testid="storyboard-finalized-ratio-badge"
            className="hidden shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)] sm:inline"
          >
            本番差し替え {finalizedCount}/{layout.cutCount}
          </span>
          <span
            data-testid="storyboard-status-message"
            className="hidden min-w-0 truncate text-[10px] text-[var(--text-secondary)] lg:inline"
          >
            {session.statusMessage}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="storyboard-undo-btn"
              disabled={session.past.length === 0}
              onClick={() => storyboardActions.undo()}
              title="絵コンテの変更を元に戻す"
              aria-label="絵コンテを元に戻す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="storyboard-redo-btn"
              disabled={session.future.length === 0}
              onClick={() => storyboardActions.redo()}
              title="絵コンテの変更をやり直す"
              aria-label="絵コンテをやり直す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            data-testid="storyboard-add-cut-toolbar-btn"
            onClick={() => storyboardActions.addPictureFirstCut()}
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <ImagePlus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>カット追加</span>
          </button>

          <button
            type="button"
            data-testid="storyboard-sync-timeline-btn"
            disabled={syncing || session.cuts.length === 0}
            onClick={() => void handleSyncClick()}
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
          >
            {syncing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : session.lastSyncedAtIso ? (
              <CheckCircle2 className="h-3 w-3 text-[#59bf8f]" />
            ) : (
              <Send className="h-3 w-3 text-[var(--accent-focus)]" />
            )}
            <span>本編タイムラインへ反映</span>
          </button>

          {session.lastSyncedAtIso && onOpenTimelineWorkspace && (
            <button
              type="button"
              data-testid="storyboard-open-timeline-btn"
              onClick={onOpenTimelineWorkspace}
              className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#2e7d57] bg-[#173626] px-2 text-[10px] font-medium text-[#7fe6b3] hover:bg-[#1f4833]"
            >
              <Film className="h-3 w-3" />
              <span>タイムラインで確認</span>
            </button>
          )}
        </div>
      </div>

      {/* Upper Split: Animatic Monitor (Left) + Selected Cut Editor (Right) */}
      <div className="flex min-h-0 flex-[56] overflow-hidden">
        <StoryboardAnimaticMonitor
          cuts={session.cuts}
          fps={fps}
          playheadMs={session.playheadMs}
          isPlaying={session.isPlaying}
          loopPlayback={session.loopPlayback}
          onSetPlayheadMs={(ms) => storyboardActions.setPlayheadMs(ms)}
          onTogglePlayback={() => storyboardActions.togglePlayback()}
          onSetIsPlaying={(playing) => storyboardActions.setIsPlaying(playing)}
          onStepCut={(delta) => storyboardActions.stepCut(delta)}
          onSetLoopPlayback={(loop) => storyboardActions.setLoopPlayback(loop)}
          onSelectCut={(cutId) => storyboardActions.selectCut(cutId)}
        />

        <StoryboardCutEditor
          cut={selectedEntry?.cut ?? null}
          screeningOrder={(selectedEntry?.index ?? 0) + 1}
          fps={fps}
          mediaPool={mediaPool}
          mediaThumbUrls={mediaThumbUrls}
          onUpdateCut={(cutId, patch, label) => storyboardActions.updateCut(cutId, patch, label)}
          onSetDurationMs={(cutId, durationMs) =>
            storyboardActions.setCutDuration(cutId, durationMs)
          }
          onNudgeDurationMs={(cutId, deltaMs) => storyboardActions.nudgeCutDuration(cutId, deltaMs)}
          onSetRoughBoard={(cutId, url, name) =>
            storyboardActions.setCutRoughBoard(cutId, url, name)
          }
          onReplaceWithFinalMedia={(cutId, media) =>
            storyboardActions.replaceWithFinalMedia(cutId, media)
          }
          onToggleFinalMedia={(cutId, useFinal) =>
            storyboardActions.toggleCutFinalMedia(cutId, useFinal)
          }
          onClearFinalMedia={(cutId) => storyboardActions.clearFinalMedia(cutId)}
          onUpdateStoryContext={(cutId, ctx) => storyboardActions.updateCutStoryContext(cutId, ctx)}
        />
      </div>

      {/* Lower Strip: Storyboard Cut Board */}
      <div className="flex min-h-[215px] flex-[44] flex-col overflow-hidden">
        <StoryboardCutStrip
          cuts={session.cuts}
          selectedCutId={selectedEntry?.cut.cutId ?? null}
          activePlaybackCutId={frame.activeEntry?.cut.cutId ?? null}
          fps={fps}
          onSelectCut={(cutId) => storyboardActions.selectCut(cutId, { seekToCutStart: true })}
          onReorderCut={(from, to) => storyboardActions.reorderCut(from, to)}
          onMoveCut={(cutId, delta) => storyboardActions.moveCut(cutId, delta)}
          onNudgeDurationMs={(cutId, deltaMs) => storyboardActions.nudgeCutDuration(cutId, deltaMs)}
          onDuplicateCut={(cutId) => storyboardActions.duplicateCut(cutId)}
          onRemoveCut={(cutId) => storyboardActions.removeCut(cutId)}
          onAddPictureFirstCut={() => storyboardActions.addPictureFirstCut()}
        />
      </div>
    </div>
  );
}
