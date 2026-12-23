import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Clock,
  Copy,
  GripVertical,
  ImagePlus,
  MessageSquare,
  Trash2,
  Volume2,
} from "lucide-react";
import { useState } from "react";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import {
  type CutReviewAnnotation,
  resolveActiveCutVersion,
  resolveAnnotationVisibility,
} from "./cutReviewEngine";
import {
  computeStoryboardTimelineLayout,
  formatShortTimestamp,
  resolveCutActiveVisual,
  type StoryboardCut,
} from "./storyboardEngine";

export interface StoryboardCutStripProps {
  cuts: readonly StoryboardCut[];
  annotations?: readonly CutReviewAnnotation[];
  impactedScriptCutIds?: ReadonlySet<string>;
  selectedCutId: string | null;
  activePlaybackCutId: string | null;
  fps: number;
  onSelectCut: (cutId: string) => void;
  onJumpToScriptSource?: (cutId: string) => void;
  onReorderCut: (fromIndex: number, toIndex: number) => void;
  onMoveCut: (cutId: string, delta: -1 | 1) => void;
  onNudgeDurationMs: (cutId: string, deltaMs: number) => void;
  onDuplicateCut: (cutId: string) => void;
  onRemoveCut: (cutId: string) => void;
  onAddPictureFirstCut: () => void;
}

export function parseStrictStoryboardDropIndex(raw: string, cutCount: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 0 || parsed >= cutCount) return null;
  return parsed;
}

export function StoryboardCutStrip({
  cuts,
  annotations = [],
  impactedScriptCutIds,
  selectedCutId,
  activePlaybackCutId,
  fps,
  onSelectCut,
  onJumpToScriptSource,
  onReorderCut,
  onMoveCut,
  onNudgeDurationMs,
  onDuplicateCut,
  onRemoveCut,
  onAddPictureFirstCut,
}: StoryboardCutStripProps) {
  const layout = computeStoryboardTimelineLayout(cuts);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  return (
    <section
      data-testid="storyboard-cut-strip"
      aria-label="絵コンテボード一覧"
      className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-canvas)]"
    >
      {/* Strip Sub-Header */}
      <div className="flex h-[26px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[10px] text-[var(--text-secondary)]">
        <span className="font-semibold text-[var(--text-primary)]">
          絵コンテボード（ドラッグまたは ← / → で並べ替え・指示と音声は元のカットに追従）
        </span>
        <span className="shrink-0 tabular-nums">
          全 {layout.cutCount} カット · 合計 {(layout.totalDurationMs / 1000).toFixed(1)}秒 (
          {Math.round((layout.totalDurationMs / 1000) * fps)}f)
        </span>
      </div>

      {/* Horizontal Scrollable Cut Cards */}
      <div
        role="listbox"
        aria-label="絵コンテカット一覧"
        className="flex min-h-0 flex-1 items-stretch gap-2.5 overflow-x-auto overflow-y-hidden p-2.5"
      >
        {layout.entries.map((entry) => {
          const { cut, index, startMs, endMs, durationMs } = entry;
          const visual = resolveCutActiveVisual(cut);
          const activeVer = resolveActiveCutVersion(cut);
          const cutAnnotations = annotations.filter((ann) => ann.cutId === cut.cutId);
          const cutOutOfRangeCount = cutAnnotations.filter(
            (ann) => resolveAnnotationVisibility(ann, cut, fps, entry).state === "out_of_range",
          ).length;
          const isSelected = cut.cutId === selectedCutId;
          const isPlayingCut = cut.cutId === activePlaybackCutId;
          const isDragOver = dragOverIndex === index && draggingIndex !== index;

          return (
            <div
              key={cut.cutId}
              role="option"
              tabIndex={0}
              aria-selected={isSelected}
              data-testid={`storyboard-cut-card-${cut.cutCode}`}
              data-cut-id={cut.cutId}
              draggable
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || isImeComposingKeyEvent(e)) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectCut(cut.cutId);
                } else if (e.key === "ArrowLeft" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  e.preventDefault();
                  if (index > 0) onMoveCut(cut.cutId, -1);
                } else if (e.key === "ArrowRight" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  e.preventDefault();
                  if (index < layout.entries.length - 1) onMoveCut(cut.cutId, 1);
                }
              }}
              onDragStart={(e) => {
                setDraggingIndex(index);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(index));
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverIndex !== index) setDragOverIndex(index);
              }}
              onDragLeave={(e) => {
                if (
                  !e.currentTarget.contains(e.relatedTarget as Node | null) &&
                  dragOverIndex === index
                ) {
                  setDragOverIndex(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const rawFrom =
                  draggingIndex !== null && draggingIndex >= 0 && draggingIndex < cuts.length
                    ? draggingIndex
                    : parseStrictStoryboardDropIndex(
                        e.dataTransfer.getData("text/plain"),
                        cuts.length,
                      );
                if (rawFrom !== null && rawFrom !== index) {
                  onReorderCut(rawFrom, index);
                }
                setDraggingIndex(null);
                setDragOverIndex(null);
              }}
              onDragEnd={() => {
                setDraggingIndex(null);
                setDragOverIndex(null);
              }}
              onClick={() => onSelectCut(cut.cutId)}
              className={`flex w-[252px] shrink-0 cursor-pointer flex-col overflow-hidden rounded-[3px] border transition-colors ${
                isDragOver
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] ring-1 ring-[var(--accent-focus)]"
                  : isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : isPlayingCut
                      ? "border-[#59bf8f] bg-[var(--bg-panel)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[#4b5363]"
              }`}
            >
              {/* Card Header: Order, Code, Reorder Buttons */}
              <div className="flex h-[26px] shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5">
                <div className="flex min-w-0 items-center gap-1">
                  <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-[var(--text-muted)]" />
                  <span className="shrink-0 rounded-[2px] bg-[var(--bg-canvas)] px-1 py-0 text-[10px] font-semibold tabular-nums text-[var(--text-secondary)]">
                    #{index + 1}
                  </span>
                  <span className="truncate text-[11px] font-bold text-[var(--text-primary)]">
                    {cut.cutCode}
                  </span>
                  <span
                    className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-semibold ${
                      visual.isFinalMedia
                        ? "bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
                        : "border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {visual.isFinalMedia ? "本番" : "仮絵"}
                  </span>
                  {activeVer && (
                    <span
                      data-testid={`cut-card-version-${cut.cutCode}`}
                      className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-semibold ${
                        cut.approvedVersionId === activeVer.versionId
                          ? "bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                          : "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      }`}
                    >
                      {activeVer.versionLabel}
                    </span>
                  )}
                  {cut.storyContext?.isFlashback && (
                    <span className="shrink-0 rounded-[2px] bg-[var(--tone-amber-bg-strong)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                      回想
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    data-testid={`cut-move-left-${cut.cutCode}`}
                    disabled={index === 0}
                    title="1つ前へ移動"
                    aria-label={`${cut.cutCode}を前へ移動`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveCut(cut.cutId, -1);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    data-testid={`cut-move-right-${cut.cutCode}`}
                    disabled={index === layout.entries.length - 1}
                    title="1つ後ろへ移動"
                    aria-label={`${cut.cutCode}を後ろへ移動`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveCut(cut.cutId, 1);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="カットを複製"
                    aria-label={`${cut.cutCode}を複製`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDuplicateCut(cut.cutId);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={cuts.length <= 1}
                    title="カットを削除"
                    aria-label={`${cut.cutCode}を削除`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveCut(cut.cutId);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {/* Thumbnail + Time Range */}
              <div className="relative h-[108px] shrink-0 overflow-hidden bg-[#101217]">
                <img
                  src={visual.url}
                  alt={`${cut.cutCode} ${cut.title}`}
                  className="h-full w-full object-contain"
                />
                <span className="font-timecode absolute bottom-1 right-1 rounded-[2px] bg-[#0b0d12]/85 px-1.5 py-0.5 text-[10px] text-[#dce2ee]">
                  {formatShortTimestamp(startMs)}–{formatShortTimestamp(endMs)}
                </span>
                {cutOutOfRangeCount > 0 ? (
                  <span
                    data-testid={`cut-card-out-of-range-${cut.cutCode}`}
                    className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded-[2px] bg-[#c93b3b]/95 px-1.5 py-0.5 text-[10px] font-bold text-white shadow"
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    要確認 {cutOutOfRangeCount}
                  </span>
                ) : cutAnnotations.length > 0 ? (
                  <span
                    data-testid={`cut-card-annotations-${cut.cutCode}`}
                    className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded-[2px] bg-[#1e3a8a]/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow"
                  >
                    <MessageSquare className="h-2.5 w-2.5" />
                    指示 {cutAnnotations.length}
                  </span>
                ) : null}
              </div>

              {/* Quick Duration Row */}
              <div className="flex shrink-0 items-center justify-between gap-1 border-y border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
                <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                  {cut.title}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    aria-label={`${cut.cutCode}を0.5秒短くする`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onNudgeDurationMs(cut.cutId, -500);
                    }}
                    className="h-[18px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    -0.5
                  </button>
                  <span
                    data-testid={`cut-card-duration-${cut.cutCode}`}
                    className="font-timecode min-w-[34px] text-center text-[10px] font-semibold text-[var(--tone-blue-fg)]"
                  >
                    {(durationMs / 1000).toFixed(1)}s
                  </span>
                  <button
                    type="button"
                    aria-label={`${cut.cutCode}を0.5秒長くする`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onNudgeDurationMs(cut.cutId, 500);
                    }}
                    className="h-[18px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    +0.5
                  </button>
                </div>
              </div>

              {/* Dialogue, Direction, Audio & Story Context Excerpt */}
              <div className="flex min-h-0 flex-1 flex-col justify-between gap-1 overflow-hidden p-2 text-[10px]">
                <div className="space-y-1 overflow-hidden">
                  <p className="truncate text-[var(--text-primary)]">
                    <span className="mr-1 text-[var(--text-muted)]">台詞:</span>
                    {cut.dialogue.trim() || "（なし）"}
                  </p>
                  <p className="truncate text-[var(--text-secondary)]">
                    <span className="mr-1 text-[var(--text-muted)]">指示:</span>
                    {cut.directionNotes.trim() || "（なし）"}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-1 pt-0.5 text-[10px]">
                  {cut.audioAttachment ? (
                    <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-[2px] bg-[var(--tone-emerald-bg-strong)] px-1.5 py-0.5 text-[var(--tone-emerald-fg)]">
                      <Volume2 className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{cut.audioAttachment.label}</span>
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">音声なし</span>
                  )}
                  {cut.scriptLink && onJumpToScriptSource ? (
                    <button
                      type="button"
                      data-testid={`cut-card-script-source-${cut.cutCode}`}
                      title="このカットの脚本出典箇所へ戻る"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToScriptSource(cut.cutId);
                      }}
                      className={`inline-flex max-w-[116px] shrink-0 items-center gap-0.5 truncate rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold transition-colors ${
                        impactedScriptCutIds?.has(cut.cutId)
                          ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                          : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <BookOpen className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">
                        {impactedScriptCutIds?.has(cut.cutId)
                          ? "脚本改訂あり"
                          : `出典 ${cut.storyContext?.scriptSceneId || "脚本"}`}
                      </span>
                    </button>
                  ) : cut.storyContext ? (
                    <span className="inline-flex max-w-[104px] shrink-0 items-center gap-0.5 truncate rounded-[2px] bg-[var(--tone-blue-bg)] px-1 py-0.5 text-[var(--tone-blue-fg)]">
                      <Clock className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{cut.storyContext.storyTimeLabel}</span>
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}

        {/* Add Cut Card (Picture-First / No Script Required) */}
        <button
          type="button"
          data-testid="storyboard-add-cut-card"
          onClick={onAddPictureFirstCut}
          className="flex w-[148px] shrink-0 flex-col items-center justify-center gap-2 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-center text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ImagePlus className="h-5 w-5 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span className="font-semibold">絵からカット追加</span>
          <span className="text-[10px] leading-snug text-[var(--text-muted)]">
            脚本なしでもすぐに新規カットを作成
          </span>
        </button>
      </div>
    </section>
  );
}
