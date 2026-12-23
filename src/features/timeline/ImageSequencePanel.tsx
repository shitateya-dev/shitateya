import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderOpen,
  Images,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  SkipBack,
  SkipForward,
  Trash2,
} from "lucide-react";
import { type ChangeEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import {
  buildImageSequencePlaybackFrames,
  computeImageSequenceTimingSummary,
  createSampleGapSequencePaths,
  extractBaseName,
  findAdjacentMissingSlotPlaybackIndex,
  IMAGE_SEQUENCE_HOLD_OPTIONS,
  IMAGE_SEQUENCE_LOOP_MAX,
  IMAGE_SEQUENCE_LOOP_MIN,
  type ImageSequenceGapPolicy,
  listAllResolvedSequenceSlots,
} from "./imageSequenceEngine";
import { imageSequenceStoreActions, useImageSequenceState } from "./imageSequenceStore";

export interface ImageSequencePanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
  initialOpen?: boolean;
}

const GAP_POLICY_OPTIONS: ReadonlyArray<{
  value: ImageSequenceGapPolicy;
  label: string;
  hint: string;
}> = [
  { value: "leave_blank", label: "空ける（透明）", hint: "欠番を透明コマのまま維持" },
  { value: "hold_previous", label: "直前の絵で補う", hint: "直前にある絵を保持表示" },
  { value: "substitute_path", label: "指定画像で補う", hint: "指定PNGを欠番へ表示" },
];

export function ImageSequencePanel({
  studio,
  selectedClip,
  initialOpen = true,
}: ImageSequencePanelProps) {
  const { sequences, selectedClipId, lastError, lastExportSummary } = useImageSequenceState();
  const [open, setOpen] = useState(initialOpen);
  const [substituteDraft, setSubstituteDraft] = useState("gap_placeholder.png");
  const [exportDirDraft, setExportDirDraft] = useState("./exported_png_sequence");
  const [exportPrefixDraft, setExportPrefixDraft] = useState("take_");
  const [exportPadWidth, setExportPadWidth] = useState(4);
  const [transparentBg, setTransparentBg] = useState(true);
  const [replacingFrameNumber, setReplacingFrameNumber] = useState<number | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [loopCountDraft, setLoopCountDraft] = useState("1");
  const [exporting, setExporting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const replaceFileRef = useRef<HTMLInputElement | null>(null);
  const substituteFileRef = useRef<HTMLInputElement | null>(null);
  const exportBusyRef = useRef(false);
  const seqGenRef = useRef(0);
  const mountedRef = useRef(true);
  const skipLoopBlurCommitRef = useRef(false);
  const skipSubstituteBlurCommitRef = useRef(false);

  const activeSequence = useMemo(() => {
    if (selectedClip) {
      const matched = sequences.find((s) => s.clipId === selectedClip.id);
      if (matched) return matched;
    }
    return sequences.find((s) => s.clipId === selectedClipId) ?? sequences[0] ?? null;
  }, [selectedClip, sequences, selectedClipId]);

  const resolvedSlots = useMemo(
    () => (activeSequence ? listAllResolvedSequenceSlots(activeSequence) : []),
    [activeSequence],
  );

  const fps = Math.max(1, studio.timeline?.fps ?? 24);
  const timingSummary = useMemo(
    () => (activeSequence ? computeImageSequenceTimingSummary(activeSequence, fps) : null),
    [activeSequence, fps],
  );
  const playbackFrames = useMemo(
    () => (activeSequence ? buildImageSequencePlaybackFrames(activeSequence) : []),
    [activeSequence],
  );
  const safePreviewIndex =
    playbackFrames.length > 0 ? Math.max(0, Math.min(playbackFrames.length - 1, previewIndex)) : 0;
  const activePlaybackFrame = playbackFrames[safePreviewIndex] ?? null;
  const prevMissingIdx = useMemo(
    () => findAdjacentMissingSlotPlaybackIndex(playbackFrames, safePreviewIndex, "prev"),
    [playbackFrames, safePreviewIndex],
  );
  const nextMissingIdx = useMemo(
    () => findAdjacentMissingSlotPlaybackIndex(playbackFrames, safePreviewIndex, "next"),
    [playbackFrames, safePreviewIndex],
  );

  useEffect(() => {
    if (!previewPlaying || playbackFrames.length === 0) return;
    const intervalMs = Math.max(16, Math.round(1000 / fps));
    const timer = window.setInterval(() => {
      setPreviewIndex((prev) => (prev + 1) % playbackFrames.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [previewPlaying, playbackFrames.length, fps]);

  const activeSequenceKey = activeSequence?.clipId ?? null;
  const activeLoopCount = timingSummary?.loopCount ?? 1;
  const activeSubstitutePath = activeSequence?.substitutePath ?? null;
  const prevSequenceKeyRef = useRef<string | null>(activeSequenceKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqGenRef.current += 1;
      exportBusyRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevSequenceKeyRef.current !== activeSequenceKey) {
      prevSequenceKeyRef.current = activeSequenceKey;
      seqGenRef.current += 1;
      exportBusyRef.current = false;
      setExporting(false);
      setPreviewPlaying(false);
      setPreviewIndex(0);
      setReplacingFrameNumber(null);
      setLocalError(null);
      setSubstituteDraft(activeSubstitutePath ?? "gap_placeholder.png");
    }
  }, [activeSequenceKey, activeSubstitutePath]);

  const prevLoopSyncRef = useRef("");
  useEffect(() => {
    const key = `${activeSequenceKey}:${activeLoopCount}`;
    if (prevLoopSyncRef.current !== key) {
      prevLoopSyncRef.current = key;
      setLoopCountDraft(String(activeLoopCount));
    }
  }, [activeSequenceKey, activeLoopCount]);

  const prevSubSyncRef = useRef("");
  useEffect(() => {
    const key = `${activeSequenceKey}:${activeSubstitutePath ?? ""}`;
    if (prevSubSyncRef.current !== key) {
      prevSubSyncRef.current = key;
      if (activeSubstitutePath !== null) {
        setSubstituteDraft(activeSubstitutePath);
      }
    }
  }, [activeSequenceKey, activeSubstitutePath]);

  // Listen for native file picker 'cancel' events so cancelled picks preserve prior errors and clear pending slot
  const prevOpenRef = useRef(open);
  useEffect(() => {
    prevOpenRef.current = open;
    const replaceInput = replaceFileRef.current;
    const handleReplaceCancel = () => {
      setReplacingFrameNumber(null);
    };
    replaceInput?.addEventListener("cancel", handleReplaceCancel);
    return () => {
      replaceInput?.removeEventListener("cancel", handleReplaceCancel);
    };
  }, [open]);

  const commitLoopCountDraft = (rawValue?: string) => {
    if (!activeSequence || !timingSummary) return;
    const normalized = normalizeNumericDraftText(rawValue ?? loopCountDraft);
    const parsed = /^[+-]?\d+$/.test(normalized) ? Number.parseInt(normalized, 10) : Number.NaN;
    if (!Number.isFinite(parsed)) {
      setLoopCountDraft(String(timingSummary.loopCount));
      return;
    }
    const clamped = Math.max(IMAGE_SEQUENCE_LOOP_MIN, Math.min(IMAGE_SEQUENCE_LOOP_MAX, parsed));
    setLoopCountDraft(String(clamped));
    if (clamped === timingSummary.loopCount) return;
    setLocalError(null);
    setPreviewIndex(0);
    imageSequenceStoreActions.setTiming(activeSequence.clipId, {
      loopCount: clamped,
    });
  };

  const commitSubstituteDraft = (rawValue?: string) => {
    if (!activeSequence) return;
    const trimmed = (rawValue ?? substituteDraft).trim();
    if (!trimmed) {
      const fallback = activeSequence.substitutePath ?? "gap_placeholder.png";
      setSubstituteDraft(fallback);
      if (activeSequence.missingIndices.length > 0) {
        setLocalError("欠番を補う指定画像パスを入力してください。");
      }
      return;
    }
    if (
      trimmed === activeSequence.substitutePath &&
      activeSequence.gapPolicy === "substitute_path"
    ) {
      return;
    }
    setLocalError(null);
    imageSequenceStoreActions.setGapPolicy(activeSequence.clipId, "substitute_path", trimmed);
  };

  const handleLoopInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingStudioKey(e)) return;
    if (e.key === "Enter") {
      if (e.repeat) return;
      e.preventDefault();
      e.stopPropagation();
      skipLoopBlurCommitRef.current = true;
      commitLoopCountDraft(e.currentTarget.value);
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      skipLoopBlurCommitRef.current = true;
      setLoopCountDraft(String(activeLoopCount));
      e.currentTarget.blur();
    }
  };

  const handleSubstituteInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingStudioKey(e)) return;
    if (e.key === "Enter") {
      if (e.repeat) return;
      e.preventDefault();
      e.stopPropagation();
      skipSubstituteBlurCommitRef.current = true;
      commitSubstituteDraft(e.currentTarget.value);
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      skipSubstituteBlurCommitRef.current = true;
      setSubstituteDraft(activeSequence?.substitutePath ?? "gap_placeholder.png");
      e.currentTarget.blur();
    }
  };

  const handlePlainTextKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingStudioKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      e.currentTarget.blur();
    }
  };

  const handleStepPreview = (delta: number) => {
    if (playbackFrames.length === 0) return;
    setPreviewPlaying(false);
    setPreviewIndex((prev) => (prev + delta + playbackFrames.length) % playbackFrames.length);
  };

  const handleJumpMissing = (direction: "prev" | "next") => {
    const targetIdx = direction === "prev" ? prevMissingIdx : nextMissingIdx;
    if (targetIdx === null) return;
    setPreviewPlaying(false);
    setPreviewIndex(targetIdx);
  };

  const handleClearSequence = () => {
    if (!activeSequence) return;
    setPreviewPlaying(false);
    setPreviewIndex(0);
    imageSequenceStoreActions.removeSequence(activeSequence.clipId);
  };
  const activeTrackId = useMemo(() => {
    const tracks = studio.timeline?.tracks ?? [];
    const overlayTrack = tracks.find((t) => t.kind === "video" && t.id !== "v1");
    const mainVideo = tracks.find((t) => t.kind === "video");
    return overlayTrack?.id ?? mainVideo?.id ?? "v2";
  }, [studio.timeline?.tracks]);

  const handleImportFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setLocalError(null);
    const names = Array.from(files).map((f) => f.name);
    imageSequenceStoreActions.importFromPaths(names, {
      trackId: activeTrackId,
      gapPolicy: "leave_blank",
    });
    e.target.value = "";
  };

  const handleLoadSampleSequence = () => {
    setLocalError(null);
    imageSequenceStoreActions.importFromPaths(createSampleGapSequencePaths(), {
      trackId: activeTrackId,
      name: "作画セル連番（1〜10）",
      gapPolicy: "leave_blank",
    });
  };

  const handleSelectGapPolicy = (policy: ImageSequenceGapPolicy) => {
    if (!activeSequence) return;
    if (policy === activeSequence.gapPolicy && policy !== "substitute_path") return;
    setLocalError(null);
    const subPath =
      policy === "substitute_path"
        ? activeSequence.substitutePath || substituteDraft.trim() || "gap_placeholder.png"
        : undefined;
    imageSequenceStoreActions.setGapPolicy(activeSequence.clipId, policy, subPath);
  };

  const handleSubstituteFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeSequence) return;
    setLocalError(null);
    setSubstituteDraft(file.name);
    imageSequenceStoreActions.setGapPolicy(activeSequence.clipId, "substitute_path", file.name);
    e.target.value = "";
  };

  const handleReplaceFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeSequence || replacingFrameNumber === null) {
      setReplacingFrameNumber(null);
      return;
    }
    setLocalError(null);
    imageSequenceStoreActions.replaceFrame(activeSequence.clipId, replacingFrameNumber, file.name);
    setReplacingFrameNumber(null);
    e.target.value = "";
  };

  const handleExportSequence = async () => {
    if (!activeSequence || exportBusyRef.current) return;
    const reqGen = seqGenRef.current;
    const targetClipId = activeSequence.clipId;
    exportBusyRef.current = true;
    setExporting(true);
    setLocalError(null);
    try {
      await imageSequenceStoreActions.exportTransparentSequence(targetClipId, {
        outputDir: exportDirDraft,
        prefix: exportPrefixDraft,
        startNumber: 1,
        padWidth: exportPadWidth,
        transparentBackground: transparentBg,
      });
    } catch (err) {
      if (mountedRef.current && reqGen === seqGenRef.current) {
        setLocalError(
          err instanceof Error
            ? `透過PNG連番の書き出しに失敗しました: ${err.message}`
            : "透過PNG連番の書き出しに失敗しました。",
        );
      }
    } finally {
      if (reqGen === seqGenRef.current) {
        exportBusyRef.current = false;
        if (mountedRef.current) {
          setExporting(false);
        }
      }
    }
  };

  const visibleError = localError ?? lastError;

  const badgeText = activeSequence
    ? activeSequence.missingIndices.length > 0
      ? `${activeSequence.totalSlots}コマ · 欠番${activeSequence.missingIndices.length}`
      : `${activeSequence.totalSlots}コマ`
    : "未読込";

  return (
    <section
      data-testid="image-sequence-section"
      className="border-b border-[var(--border-subtle)]"
    >
      <button
        type="button"
        data-testid="image-sequence-section-toggle"
        onClick={() => setOpen((v) => !v)}
        className="flex h-[26px] w-full items-center justify-between gap-1.5 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Images className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">透過PNG連番</span>
        </span>
        <span
          data-testid="image-sequence-badge"
          className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
            activeSequence && activeSequence.missingIndices.length > 0
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
          }`}
        >
          {badgeText}
        </span>
      </button>

      {open && (
        <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]">
          <input
            ref={importFileRef}
            type="file"
            accept=".png,image/png"
            multiple
            data-testid="image-sequence-file-input"
            onChange={handleImportFiles}
            className="hidden"
          />
          <input
            ref={replaceFileRef}
            type="file"
            accept=".png,image/png"
            data-testid="image-sequence-replace-file-input"
            onChange={handleReplaceFilePicked}
            className="hidden"
          />
          <input
            ref={substituteFileRef}
            type="file"
            accept=".png,image/png"
            data-testid="image-sequence-substitute-file-input"
            onChange={handleSubstituteFilePicked}
            className="hidden"
          />

          {/* Import Action Bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="image-sequence-import-btn"
              onClick={() => importFileRef.current?.click()}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <FolderOpen className="h-3 w-3 shrink-0 text-[var(--tone-blue-fg)]" />
              <span>連番PNGを読込</span>
            </button>
            <button
              type="button"
              data-testid="image-sequence-load-sample-btn"
              onClick={handleLoadSampleSequence}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            >
              欠番サンプルを試す
            </button>
          </div>

          {visibleError && (
            <div
              role="alert"
              data-testid="image-sequence-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {visibleError}
            </div>
          )}

          {!activeSequence ? (
            <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2 text-[10px] text-[var(--text-muted)]">
              番号付きの透過PNG群を読み込むと、自然数値順（1, 2, …,
              10）で並べ、欠番を詰めずに透過と描画位置を保ってタイムラインへ配置します。
            </p>
          ) : (
            <div className="space-y-2">
              {/* Summary Header + Clear Action */}
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-[var(--text-primary)]">
                    {activeSequence.name}
                  </span>
                  <button
                    type="button"
                    data-testid="image-sequence-clear-btn"
                    title="読み込み済みの連番を解除してやり直す"
                    onClick={handleClearSequence}
                    className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                    <span>連番解除</span>
                  </button>
                </div>
                <div
                  data-testid="image-sequence-span-summary"
                  className="mt-0.5 text-[10px] text-[var(--text-secondary)] tabular-nums"
                >
                  #{activeSequence.startNumber}〜#{activeSequence.endNumber}（全
                  {activeSequence.totalSlots}コマ / {fps}fps）
                  {timingSummary && (
                    <span
                      data-testid="image-sequence-timing-summary"
                      className="ml-1 font-medium text-[var(--text-primary)]"
                    >
                      → 再生 {timingSummary.totalPlaybackFrames}コマ（
                      {timingSummary.durationSec.toFixed(2)}s）
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                  実在 {activeSequence.frames.length} 枚 · 透過・位置保持モード
                </div>
              </div>

              {/* Timing Controls (1/2/3 Hold Frames, Reverse, Loop Count) */}
              {timingSummary && (
                <div
                  data-testid="image-sequence-timing-controls"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                      コマ打ち
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {IMAGE_SEQUENCE_HOLD_OPTIONS.map((hold) => {
                        const active = timingSummary.holdFrames === hold;
                        return (
                          <button
                            key={hold}
                            type="button"
                            data-testid={`image-sequence-hold-${hold}`}
                            aria-pressed={active}
                            onClick={() => {
                              if (active) return;
                              setLocalError(null);
                              setPreviewIndex(0);
                              imageSequenceStoreActions.setTiming(activeSequence.clipId, {
                                holdFrames: hold,
                              });
                            }}
                            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors ${
                              active
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {hold}コマ打ち
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      data-testid="image-sequence-reverse-toggle"
                      aria-pressed={timingSummary.reverse}
                      onClick={() => {
                        setLocalError(null);
                        setPreviewIndex(0);
                        imageSequenceStoreActions.setTiming(activeSequence.clipId, {
                          reverse: !timingSummary.reverse,
                        });
                      }}
                      className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                        timingSummary.reverse
                          ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Repeat className="h-2.5 w-2.5" />
                      <span>逆再生 {timingSummary.reverse ? "オン" : "オフ"}</span>
                    </button>
                    <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span>ループ</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        data-testid="image-sequence-loop-input"
                        value={loopCountDraft}
                        onChange={(e) => {
                          skipLoopBlurCommitRef.current = false;
                          setLoopCountDraft(e.target.value);
                        }}
                        onBlur={(e) => {
                          if (skipLoopBlurCommitRef.current) {
                            skipLoopBlurCommitRef.current = false;
                            return;
                          }
                          commitLoopCountDraft(e.currentTarget.value);
                        }}
                        onKeyDown={handleLoopInputKeyDown}
                        className="h-[22px] w-12 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-right font-timecode text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                      />
                      <span>回</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Mini Preview Player & Missing-Frame Jump */}
              {activePlaybackFrame && (
                <div
                  data-testid="image-sequence-preview-card"
                  className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="font-medium text-[var(--text-secondary)]">連番プレビュー</span>
                    <span
                      data-testid="image-sequence-preview-counter"
                      className="font-timecode text-[var(--text-primary)] tabular-nums"
                    >
                      再生 {safePreviewIndex + 1}/{playbackFrames.length} · #
                      {activePlaybackFrame.slot.number}
                    </span>
                  </div>
                  <div
                    data-testid="image-sequence-preview-stage"
                    data-preview-kind={activePlaybackFrame.slot.kind}
                    data-preview-number={String(activePlaybackFrame.slot.number)}
                    style={{
                      backgroundImage:
                        "linear-gradient(45deg, var(--bg-canvas) 25%, transparent 25%), linear-gradient(-45deg, var(--bg-canvas) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg-canvas) 75%), linear-gradient(-45deg, transparent 75%, var(--bg-canvas) 75%)",
                      backgroundSize: "12px 12px",
                      backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
                    }}
                    className="flex h-[56px] flex-col items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-center"
                  >
                    <span
                      data-testid="image-sequence-preview-status"
                      className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold ${
                        activePlaybackFrame.slot.isMissingSlot
                          ? "border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                      }`}
                    >
                      {activePlaybackFrame.slot.kind === "image"
                        ? `実絵 #${activePlaybackFrame.slot.number}`
                        : activePlaybackFrame.slot.kind === "blank"
                          ? `欠番 #${activePlaybackFrame.slot.number}（透明）`
                          : activePlaybackFrame.slot.kind === "hold_previous"
                            ? `欠番 #${activePlaybackFrame.slot.number}（直前 #${activePlaybackFrame.slot.heldFromNumber} で補完）`
                            : `欠番 #${activePlaybackFrame.slot.number}（指定画像で補完）`}
                    </span>
                    <span className="mt-0.5 max-w-full truncate text-[10px] text-[var(--text-secondary)]">
                      {activePlaybackFrame.slot.kind === "blank"
                        ? "透明のまま表示"
                        : extractBaseName(activePlaybackFrame.slot.path)}
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    <button
                      type="button"
                      data-testid="image-sequence-jump-prev-missing-btn"
                      disabled={prevMissingIdx === null}
                      title="前の欠番コマへジャンプ"
                      onClick={() => handleJumpMissing("prev")}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-secondary)] hover:border-[var(--tone-amber-border)] hover:text-[var(--tone-amber-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <SkipBack className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      data-testid="image-sequence-step-prev-btn"
                      title="1コマ戻す"
                      onClick={() => handleStepPreview(-1)}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <ChevronLeft className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      data-testid="image-sequence-preview-play-btn"
                      aria-pressed={previewPlaying}
                      title={previewPlaying ? "プレビューを停止" : "連番をプレビュー再生"}
                      onClick={() => setPreviewPlaying((v) => !v)}
                      className={`flex h-[22px] items-center justify-center gap-0.5 rounded-[2px] border text-[10px] font-medium ${
                        previewPlaying
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                      }`}
                    >
                      {previewPlaying ? (
                        <Pause className="h-3 w-3" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="image-sequence-step-next-btn"
                      title="1コマ進める"
                      onClick={() => handleStepPreview(1)}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <ChevronRight className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      data-testid="image-sequence-jump-next-missing-btn"
                      disabled={nextMissingIdx === null}
                      title="次の欠番コマへジャンプ"
                      onClick={() => handleJumpMissing("next")}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-secondary)] hover:border-[var(--tone-amber-border)] hover:text-[var(--tone-amber-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <SkipForward className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}

              {/* Missing Frame Alert */}
              {activeSequence.missingIndices.length > 0 && (
                <div
                  role="status"
                  data-testid="image-sequence-missing-banner"
                  className="flex items-start gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      欠番を検知: {activeSequence.missingIndices.map((n) => `#${n}`).join(", ")}
                    </div>
                    <div className="text-[10px]">
                      無断で詰めずに総尺 {activeSequence.totalSlots}{" "}
                      コマを保っています。扱いを選んでください。
                    </div>
                  </div>
                </div>
              )}

              {/* Gap Policy Selector */}
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                  欠番の扱い
                </div>
                <div className="grid grid-cols-1 gap-1 min-[320px]:grid-cols-3">
                  {GAP_POLICY_OPTIONS.map((opt) => {
                    const selected = activeSequence.gapPolicy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`gap-policy-${opt.value}`}
                        aria-pressed={selected}
                        title={opt.hint}
                        onClick={() => handleSelectGapPolicy(opt.value)}
                        className={`rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium transition-colors ${
                          selected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {activeSequence.gapPolicy === "substitute_path" && (
                  <div className="flex items-center gap-1 pt-0.5">
                    <input
                      type="text"
                      aria-label="欠番の指定画像パス"
                      data-testid="gap-substitute-path-input"
                      value={substituteDraft}
                      onChange={(e) => {
                        skipSubstituteBlurCommitRef.current = false;
                        setSubstituteDraft(e.target.value);
                      }}
                      onBlur={(e) => {
                        if (skipSubstituteBlurCommitRef.current) {
                          skipSubstituteBlurCommitRef.current = false;
                          return;
                        }
                        commitSubstituteDraft(e.currentTarget.value);
                      }}
                      onKeyDown={handleSubstituteInputKeyDown}
                      placeholder="例: gap_placeholder.png"
                      className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <button
                      type="button"
                      data-testid="gap-substitute-pick-btn"
                      onClick={() => substituteFileRef.current?.click()}
                      className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    >
                      選択
                    </button>
                  </div>
                )}
              </div>

              {/* Numeric Frame List + Single-Frame Replacement */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                  <span className="font-medium">連番コマ一覧（数値順・1枚差替）</span>
                  <span className="text-[10px] text-[var(--text-muted)]">他コマ位置不変</span>
                </div>
                <div
                  data-testid="image-sequence-slot-list"
                  className="max-h-[144px] space-y-1 overflow-y-auto pr-0.5"
                >
                  {resolvedSlots.map((slot) => {
                    const statusLabel =
                      slot.kind === "image"
                        ? "実絵"
                        : slot.kind === "blank"
                          ? "欠番・透明"
                          : slot.kind === "hold_previous"
                            ? `直前#${slot.heldFromNumber}保持`
                            : "指定画像";
                    const fileLabel =
                      slot.kind === "blank" ? "（透明コマ）" : extractBaseName(slot.path);

                    return (
                      <div
                        key={slot.number}
                        data-testid={`sequence-slot-${slot.number}`}
                        data-slot-kind={slot.kind}
                        className={`flex items-center gap-1.5 rounded-[2px] border px-1.5 py-1 text-[10px] ${
                          slot.isMissingSlot
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        <span className="w-7 shrink-0 font-timecode font-semibold text-[var(--text-primary)] tabular-nums">
                          #{slot.number}
                        </span>
                        <span
                          className={`shrink-0 rounded-[2px] px-1 py-0.5 text-[10px] font-medium ${
                            slot.isMissingSlot
                              ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {statusLabel}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                          {fileLabel}
                        </span>
                        <button
                          type="button"
                          data-testid={`replace-slot-btn-${slot.number}`}
                          title={`#${slot.number} のみ別の透過PNGへ差し替え`}
                          onClick={() => {
                            setReplacingFrameNumber(slot.number);
                            replaceFileRef.current?.click();
                          }}
                          className="flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                        >
                          <RefreshCw className="h-2.5 w-2.5" />
                          <span>差替</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Transparent PNG Sequence Export */}
              <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                <div className="text-[10px] font-semibold text-[var(--text-primary)]">
                  透過PNG連番として書き戻し
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className="block text-[10px] text-[var(--text-muted)]">
                      ファイル接頭辞
                    </span>
                    <input
                      type="text"
                      data-testid="png-seq-export-prefix-input"
                      value={exportPrefixDraft}
                      onChange={(e) => setExportPrefixDraft(e.target.value)}
                      onKeyDown={handlePlainTextKeyDown}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="block text-[10px] text-[var(--text-muted)]">ゼロ埋め桁数</span>
                    <select
                      data-testid="png-seq-export-pad-select"
                      value={exportPadWidth}
                      onChange={(e) => {
                        const parsed = Number.parseInt(e.target.value, 10);
                        setExportPadWidth(Number.isFinite(parsed) ? parsed : 4);
                      }}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value={0}>なし（1, 2, 10）</option>
                      <option value={3}>3桁（001）</option>
                      <option value={4}>4桁（0001）</option>
                    </select>
                  </label>
                </div>
                <label className="block space-y-0.5">
                  <span className="block text-[10px] text-[var(--text-muted)]">
                    書き出し先フォルダ
                  </span>
                  <input
                    type="text"
                    data-testid="png-seq-export-dir-input"
                    value={exportDirDraft}
                    onChange={(e) => setExportDirDraft(e.target.value)}
                    onKeyDown={handlePlainTextKeyDown}
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
                  <span>背景を外して透過PNG連番で書き出す</span>
                  <input
                    type="checkbox"
                    data-testid="png-seq-export-transparent-checkbox"
                    checked={transparentBg}
                    onChange={(e) => setTransparentBg(e.target.checked)}
                    className="accent-[var(--accent-focus)]"
                  />
                </label>
                <button
                  type="button"
                  data-testid="png-seq-export-btn"
                  disabled={exporting}
                  onClick={() => void handleExportSequence()}
                  className="flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Download className="h-3 w-3 shrink-0 text-[var(--tone-blue-fg)]" />
                  <span>{exporting ? "書き出し中..." : "透過PNG連番を書き出す"}</span>
                </button>
                {lastExportSummary && !visibleError && (
                  <p
                    role="status"
                    data-testid="png-seq-export-summary"
                    className="text-[10px] text-[var(--status-ok)]"
                  >
                    {lastExportSummary}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
