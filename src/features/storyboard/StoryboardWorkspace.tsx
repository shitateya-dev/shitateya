import {
  AlertTriangle,
  AudioLines,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Clapperboard,
  Film,
  GitCompareArrows,
  ImagePlus,
  Loader2,
  Redo2,
  Send,
  Undo2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { MediaPoolItem } from "../../app/studioTypes";
import {
  isEntryVisibleInContext,
  useBibleVersionState,
  useShotCastingState,
  useWorldBibleState,
  type WorldBibleEntry,
} from "../bible";
import { CutReviewComparePanel } from "./CutReviewComparePanel";
import { countOutOfRangeAnnotations } from "./cutReviewEngine";
import { LipsyncEvalPanel } from "./LipsyncEvalPanel";
import { ProductionProgressDashboardPanel } from "./ProductionProgressDashboardPanel";
import { ScriptStoryboardPanel } from "./ScriptStoryboardPanel";
import { StoryboardAnimaticMonitor } from "./StoryboardAnimaticMonitor";
import { StoryboardCutEditor } from "./StoryboardCutEditor";
import { StoryboardCutStrip } from "./StoryboardCutStrip";
import { computeScriptRevisionImpacts } from "./scriptStoryboardEngine";
import {
  computeStoryboardTimelineLayout,
  evaluateAnimaticAtTime,
  formatDurationSecondsAndFrames,
  type StoryboardCut,
} from "./storyboardEngine";
import { storyboardActions, useStoryboardState } from "./storyboardStore";

export type StoryboardViewMode = "animatic" | "script" | "review" | "lipsync" | "progress";

export interface StoryboardWorkspaceProps {
  projectId?: string | null;
  fps?: number;
  initialViewMode?: StoryboardViewMode;
  bibleEntriesOverride?: readonly WorldBibleEntry[];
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
  initialViewMode = "animatic",
  bibleEntriesOverride,
  mediaPool,
  mediaThumbUrls,
  onSyncToTimeline,
  onOpenTimelineWorkspace,
  className = "",
}: StoryboardWorkspaceProps) {
  const { session } = useStoryboardState();
  const worldBibleState = useWorldBibleState();
  const bibleVersionState = useBibleVersionState();
  const shotCastingState = useShotCastingState();
  const [syncing, setSyncing] = useState(false);
  const [viewMode, setViewMode] = useState<StoryboardViewMode>(initialViewMode);

  useEffect(() => {
    storyboardActions.setActiveProject(projectId);
  }, [projectId]);

  const visibleBibleEntries = useMemo(() => {
    if (bibleEntriesOverride) return bibleEntriesOverride;
    if (!worldBibleState.context.projectId && !worldBibleState.context.seriesId) {
      return worldBibleState.entries;
    }
    return worldBibleState.entries.filter((entry) =>
      isEntryVisibleInContext(entry, worldBibleState.context),
    );
  }, [bibleEntriesOverride, worldBibleState.context, worldBibleState.entries]);

  const scriptImpactSummary = useMemo(
    () =>
      session.scriptDocument
        ? computeScriptRevisionImpacts(session.scriptDocument, session.cuts)
        : null,
    [session.scriptDocument, session.cuts],
  );
  const impactedScriptCutIdSet = useMemo(
    () => new Set((scriptImpactSummary?.impactedCuts ?? []).map((item) => item.cutId)),
    [scriptImpactSummary],
  );

  const handleJumpToCutScriptSource = (cutId: string) => {
    storyboardActions.jumpToCutScriptSource(cutId);
    setViewMode("script");
  };

  const handleJumpToCutEditorFromProgress = (cutId: string) => {
    storyboardActions.selectCut(cutId, { seekToCutStart: true });
    setViewMode("animatic");
  };

  const handleJumpToCutReviewFromProgress = (cutId: string) => {
    storyboardActions.selectCut(cutId, { seekToCutStart: true });
    setViewMode("review");
  };

  const layout = computeStoryboardTimelineLayout(session.cuts);
  const frame = evaluateAnimaticAtTime(session.cuts, session.playheadMs);
  const selectedEntry =
    layout.entries.find((entry) => entry.cut.cutId === session.selectedCutId) ??
    layout.entries[0] ??
    null;
  const finalizedCount = session.cuts.filter(
    (cut) => cut.useFinalMedia && Boolean(cut.finalMediaPath),
  ).length;
  const outOfRangeAnnotationCount = useMemo(
    () => countOutOfRangeAnnotations(session.annotations, session.cuts, fps),
    [session.annotations, session.cuts, fps],
  );
  const openAnnotationCount = useMemo(
    () =>
      session.annotations.filter(
        (ann) =>
          ann.status === "open" || ann.status === "in_progress" || ann.status === "needs_attention",
      ).length,
    [session.annotations],
  );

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
      <div className="flex min-h-[34px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] xl:h-[34px] xl:flex-nowrap xl:py-0">
        <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2 xl:w-auto xl:flex-1 xl:flex-nowrap">
          <div className="flex shrink-0 items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <Clapperboard
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.7}
            />
            <span>絵コンテ</span>
          </div>
          <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />
          {/* Mode Switch: Animatic / Layout vs Frame.io-grade Version Compare & Review */}
          <div
            role="tablist"
            aria-label="絵コンテ表示モード切替"
            className="flex min-w-0 max-w-full items-center overflow-x-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              data-testid="storyboard-mode-animatic-btn"
              aria-selected={viewMode === "animatic"}
              onClick={() => setViewMode("animatic")}
              className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                viewMode === "animatic"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Film className="h-3 w-3" />
              <span>仮再生・構成</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="storyboard-mode-script-btn"
              aria-selected={viewMode === "script"}
              onClick={() => setViewMode("script")}
              className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                viewMode === "script"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <BookOpen className="h-3 w-3" />
              <span>脚本・改訂連動</span>
              {(scriptImpactSummary?.impactedCuts.length ?? 0) > 0 ? (
                <span
                  data-testid="storyboard-script-impact-tab-pill"
                  className="inline-flex items-center gap-0.5 rounded-[2px] bg-[var(--status-danger)] px-1 py-0 text-[10px] font-bold text-[var(--status-danger-on-solid)]"
                >
                  改訂 {scriptImpactSummary?.impactedCuts.length}
                </span>
              ) : (scriptImpactSummary?.unusedBeats.length ?? 0) > 0 ? (
                <span className="rounded-[2px] bg-[var(--tone-amber-bg)] px-1 py-0 text-[10px] tabular-nums text-[var(--tone-amber-fg)]">
                  未使用 {scriptImpactSummary?.unusedBeats.length}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              data-testid="storyboard-mode-review-btn"
              aria-selected={viewMode === "review"}
              onClick={() => setViewMode("review")}
              className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                viewMode === "review"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <GitCompareArrows className="h-3 w-3" />
              <span>版比較・修正指示</span>
              {outOfRangeAnnotationCount > 0 ? (
                <span
                  data-testid="storyboard-review-out-of-range-pill"
                  className="inline-flex items-center gap-0.5 rounded-[2px] bg-[var(--status-danger)] px-1 py-0 text-[10px] font-bold text-[var(--status-danger-on-solid)]"
                >
                  <AlertTriangle className="h-2.5 w-2.5" />
                  要確認 {outOfRangeAnnotationCount}
                </span>
              ) : openAnnotationCount > 0 ? (
                <span className="rounded-[2px] bg-[var(--tone-blue-bg)] px-1 py-0 text-[10px] tabular-nums text-[var(--tone-blue-fg)]">
                  {openAnnotationCount}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              data-testid="storyboard-mode-lipsync-btn"
              aria-selected={viewMode === "lipsync"}
              onClick={() => setViewMode("lipsync")}
              className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                viewMode === "lipsync"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <AudioLines className="h-3 w-3" />
              <span>口パク・まばたき評価</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="storyboard-mode-progress-btn"
              aria-selected={viewMode === "progress"}
              onClick={() => setViewMode("progress")}
              className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                viewMode === "progress"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <BarChart3 className="h-3 w-3" />
              <span>進捗・納品</span>
            </button>
          </div>
          <span
            data-testid="storyboard-total-duration-badge"
            className="font-timecode shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)]"
          >
            合計 {formatDurationSecondsAndFrames(layout.totalDurationMs, fps)} · {layout.cutCount}
            カット
          </span>
          <span
            data-testid="storyboard-finalized-ratio-badge"
            className="hidden shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)] xl:inline"
          >
            本番差し替え {finalizedCount}/{layout.cutCount}
          </span>
          <span
            data-testid="storyboard-status-message"
            className="hidden min-w-0 truncate text-[10px] text-[var(--text-secondary)] 2xl:inline"
          >
            {session.statusMessage}
          </span>
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="storyboard-undo-btn"
              disabled={session.past.length === 0}
              onClick={() => storyboardActions.undo()}
              title="絵コンテの変更を元に戻す"
              aria-label="絵コンテを元に戻す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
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
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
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
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            {syncing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : session.lastSyncedAtIso ? (
              <CheckCircle2 className="h-3 w-3 text-[var(--status-ok)]" />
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
              className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
            >
              <Film className="h-3 w-3" />
              <span>タイムラインで確認</span>
            </button>
          )}
        </div>
      </div>

      {/* Upper Split: Animatic + Cut Editor OR Script Import/Revision OR Version Compare & Review OR Lipsync Eval OR Production Progress */}
      {viewMode === "lipsync" ? (
        <LipsyncEvalPanel
          activeCutId={selectedEntry?.cut.cutId ?? null}
          bibleEntries={visibleBibleEntries}
          bibleVersionDoc={bibleVersionState.document}
          castingDoc={shotCastingState.document}
        />
      ) : viewMode === "progress" ? (
        <ProductionProgressDashboardPanel
          projectId={projectId}
          cuts={session.cuts}
          annotations={session.annotations}
          fps={fps}
          onJumpToCutEditor={handleJumpToCutEditorFromProgress}
          onJumpToCutReview={handleJumpToCutReviewFromProgress}
        />
      ) : (
        <>
          <div className="flex min-h-0 flex-[58] flex-col overflow-y-auto md:flex-row md:overflow-hidden">
            {viewMode === "script" ? (
              <ScriptStoryboardPanel
                scriptDocument={session.scriptDocument}
                cuts={session.cuts}
                selectedCutId={selectedEntry?.cut.cutId ?? null}
                bibleEntries={visibleBibleEntries}
                highlightedTarget={session.highlightedScriptTarget}
                onImportScriptText={(rawText, options) =>
                  storyboardActions.importScriptFromText(rawText, options)
                }
                onReviseScriptText={(rawText, options) =>
                  storyboardActions.reviseScriptFromText(rawText, options)
                }
                onEditBeatText={(sceneId, beatId, nextText) =>
                  storyboardActions.editScriptBeatText(sceneId, beatId, nextText)
                }
                onEditSceneMeta={(sceneId, patch) =>
                  storyboardActions.editScriptSceneMeta(sceneId, patch)
                }
                onBindLocation={(sceneId, bibleEntryId) =>
                  storyboardActions.bindScriptLocation(sceneId, bibleEntryId)
                }
                onBindCharacter={(sceneId, speakerName, bibleEntryId) =>
                  storyboardActions.bindScriptCharacter(sceneId, speakerName, bibleEntryId)
                }
                onAutoBindBible={(entries) => storyboardActions.autoBindScriptToBible(entries)}
                onAssignBeatsToNewCut={(sceneId, beatIds, entries) =>
                  storyboardActions.assignScriptBeatsToNewCut(sceneId, beatIds, {
                    bibleEntries: entries,
                  })
                }
                onAssignBeatsToExistingCut={(cutId, sceneId, beatIds, entries) =>
                  storyboardActions.assignScriptBeatsToExistingCut(cutId, sceneId, beatIds, {
                    bibleEntries: entries,
                    mode: "append",
                  })
                }
                onUnassignBeatFromCut={(cutId, beatId) =>
                  storyboardActions.unassignScriptBeatFromCut(cutId, beatId)
                }
                onSetCutDialogueApproved={(cutId, approved) =>
                  storyboardActions.setCutDialogueApproved(cutId, approved)
                }
                onApplyRevisionDecisions={(decisions, entries) =>
                  storyboardActions.applyScriptRevisionDecisions(decisions, entries)
                }
                onSelectCut={(cutId) =>
                  storyboardActions.selectCut(cutId, { seekToCutStart: true })
                }
                onJumpToCutSource={handleJumpToCutScriptSource}
                onClearHighlight={() => storyboardActions.clearHighlightedScriptTarget()}
              />
            ) : viewMode === "review" ? (
              <CutReviewComparePanel
                cuts={session.cuts}
                selectedCutId={selectedEntry?.cut.cutId ?? null}
                playheadMs={session.playheadMs}
                fps={fps}
                annotations={session.annotations}
                sharedReferenceMaster={session.sharedReferenceMaster}
                onSelectCut={(cutId) => storyboardActions.selectCut(cutId)}
                onSetPlayheadMs={(ms) => storyboardActions.setPlayheadMs(ms)}
                onRegisterCutVersion={(cutId, input) =>
                  storyboardActions.registerCutVersion(cutId, input)
                }
                onAdoptCutVersion={(cutId, versionId, options) =>
                  storyboardActions.adoptCutVersion(cutId, versionId, options)
                }
                onRollbackCutVersion={(cutId, targetVersionId, note) =>
                  storyboardActions.rollbackCutVersion(cutId, targetVersionId, note)
                }
                onSetCutVersionStatus={(cutId, versionId, status) =>
                  storyboardActions.setCutVersionStatus(cutId, versionId, status)
                }
                onAddAnnotation={(input) => storyboardActions.addReviewAnnotation(input)}
                onEditAnnotationInstruction={(id, nextText) =>
                  storyboardActions.editReviewAnnotationInstruction(id, nextText)
                }
                onAddAnnotationReply={(id, author, body) =>
                  storyboardActions.addReviewAnnotationReply(id, author, body)
                }
                onSetAnnotationStatus={(id, status) =>
                  storyboardActions.setReviewAnnotationStatus(id, status)
                }
                onRemoveAnnotation={(id) => storyboardActions.removeReviewAnnotation(id)}
                onJumpToAnnotation={(id, currentFps) =>
                  storyboardActions.jumpToReviewAnnotation(id, currentFps)
                }
              />
            ) : (
              <>
                <StoryboardAnimaticMonitor
                  projectId={projectId}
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
                  onOpenReviewCompare={() => setViewMode("review")}
                  onJumpToScriptSource={handleJumpToCutScriptSource}
                  onUpdateCut={(cutId, patch, label) =>
                    storyboardActions.updateCut(cutId, patch, label)
                  }
                  onSetDurationMs={(cutId, durationMs) =>
                    storyboardActions.setCutDuration(cutId, durationMs)
                  }
                  onNudgeDurationMs={(cutId, deltaMs) =>
                    storyboardActions.nudgeCutDuration(cutId, deltaMs)
                  }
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
                  onUpdateStoryContext={(cutId, ctx) =>
                    storyboardActions.updateCutStoryContext(cutId, ctx)
                  }
                />
              </>
            )}
          </div>

          {/* Lower Strip: Storyboard Cut Board */}
          <div className="flex min-h-[210px] flex-[42] flex-col overflow-hidden">
            <StoryboardCutStrip
              cuts={session.cuts}
              annotations={session.annotations}
              impactedScriptCutIds={impactedScriptCutIdSet}
              selectedCutId={selectedEntry?.cut.cutId ?? null}
              activePlaybackCutId={frame.activeEntry?.cut.cutId ?? null}
              fps={fps}
              onSelectCut={(cutId) => storyboardActions.selectCut(cutId, { seekToCutStart: true })}
              onJumpToScriptSource={handleJumpToCutScriptSource}
              onReorderCut={(from, to) => storyboardActions.reorderCut(from, to)}
              onMoveCut={(cutId, delta) => storyboardActions.moveCut(cutId, delta)}
              onNudgeDurationMs={(cutId, deltaMs) =>
                storyboardActions.nudgeCutDuration(cutId, deltaMs)
              }
              onDuplicateCut={(cutId) => storyboardActions.duplicateCut(cutId)}
              onRemoveCut={(cutId) => storyboardActions.removeCut(cutId)}
              onAddPictureFirstCut={() => storyboardActions.addPictureFirstCut()}
            />
          </div>
        </>
      )}
    </div>
  );
}
