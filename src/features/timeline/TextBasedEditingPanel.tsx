import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileJson,
  FileText,
  GripVertical,
  Lock,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import {
  buildTranscriptDocument,
  buildTranscriptFromSubtitleText,
  exportTextEditPlanToJson,
  exportTextEditPlanToMarkdown,
  type FillerMatch,
  formatShortDurationLabel,
  MAX_LONG_PAUSE_MS,
  MIN_LONG_PAUSE_MS,
  parseTextEditPlanJson,
  planTextBasedTimelineEdit,
  type TranscriptBlock,
  type TranscriptDocument,
} from "./textBasedEditingEngine";
import {
  resolveProjectTextEditState,
  textBasedEditingActions,
  useTextBasedEditingStore,
} from "./textBasedEditingStore";
import { useTimelineEditingSession } from "./timelineEditingMath";

export interface TextBasedEditingPanelProps {
  readonly studio: StudioStateController;
  readonly storage?: Storage | null;
  readonly initialPasteText?: string;
}

interface PanelFeedback {
  readonly tone: "ok" | "warn" | "error";
  readonly message: string;
}

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function parseStrictPauseMs(raw: string): number | null {
  const normalized = raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  if (!/^\d+$/.test(normalized)) return null;
  const num = Number(normalized);
  if (!Number.isSafeInteger(num) || num < MIN_LONG_PAUSE_MS || num > MAX_LONG_PAUSE_MS) {
    return null;
  }
  return num;
}

function downloadBlobFile(content: string, mimeType: string, filename: string): void {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("この環境ではファイルダウンロードが利用できません");
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderHighlightedText(
  text: string,
  fillers: readonly FillerMatch[],
  query: string,
  isCut: boolean,
): ReactNode {
  const lowerQuery = query.trim().toLowerCase();
  if (fillers.length === 0 && !lowerQuery) {
    return text;
  }

  // Mark filler spans first, then highlight search query substrings within plain/filler slices
  const segments: Array<{ start: number; end: number; isFiller: boolean }> = [];
  let cursor = 0;
  for (const m of fillers) {
    if (m.startIndex > cursor) {
      segments.push({ start: cursor, end: m.startIndex, isFiller: false });
    }
    if (m.endIndex > m.startIndex) {
      segments.push({ start: m.startIndex, end: m.endIndex, isFiller: true });
    }
    cursor = Math.max(cursor, m.endIndex);
  }
  if (cursor < text.length) {
    segments.push({ start: cursor, end: text.length, isFiller: false });
  }

  const renderQueryMatches = (slice: string, keyPrefix: string): ReactNode[] => {
    if (!lowerQuery) return [slice];
    const lowerSlice = slice.toLowerCase();
    const parts: ReactNode[] = [];
    let pos = 0;
    let partIdx = 0;
    while (pos < slice.length) {
      const hit = lowerSlice.indexOf(lowerQuery, pos);
      if (hit < 0) {
        parts.push(slice.slice(pos));
        break;
      }
      if (hit > pos) {
        parts.push(slice.slice(pos, hit));
      }
      parts.push(
        <mark
          key={`${keyPrefix}-q-${partIdx}`}
          className="rounded-[2px] bg-[var(--accent-tint)] px-0.5 text-[var(--text-primary)] underline decoration-[var(--accent-focus)]"
        >
          {slice.slice(hit, hit + lowerQuery.length)}
        </mark>,
      );
      pos = hit + lowerQuery.length;
      partIdx += 1;
    }
    return parts;
  };

  return segments.map((seg, idx) => {
    const slice = text.slice(seg.start, seg.end);
    const content = renderQueryMatches(slice, `seg-${idx}`);
    if (seg.isFiller && !isCut) {
      return (
        <span
          key={`filler-${seg.start}`}
          className="rounded-[2px] border border-[var(--status-warn)] bg-[var(--bg-canvas)] px-0.5 text-[var(--status-warn)]"
        >
          {content}
        </span>
      );
    }
    return <span key={`plain-${seg.start}`}>{content}</span>;
  });
}

export function TextBasedEditingPanel({
  studio,
  storage,
  initialPasteText = "",
}: TextBasedEditingPanelProps) {
  const timeline = studio.timeline;
  const projectId = studio.project?.id ?? timeline?.projectId ?? null;
  const storeSnap = useTextBasedEditingStore();
  const projectState = useMemo(
    () => resolveProjectTextEditState(storeSnap, projectId),
    [storeSnap, projectId],
  );
  const editingSession = useTimelineEditingSession();
  const lockedTrackIds = editingSession.lockedTrackIds;

  const subtitleTracks = useMemo(
    () => (timeline?.tracks ?? []).filter((t) => t.kind === "subtitle"),
    [timeline],
  );

  const [selectedSubtitleTrackId, setSelectedSubtitleTrackId] = useState<string>("");
  const activeSubtitleTrackId = useMemo(() => {
    if (selectedSubtitleTrackId && subtitleTracks.some((t) => t.id === selectedSubtitleTrackId)) {
      return selectedSubtitleTrackId;
    }
    return subtitleTracks[0]?.id ?? null;
  }, [selectedSubtitleTrackId, subtitleTracks]);

  const [sourceMode, setSourceMode] = useState<"timeline" | "paste">("timeline");
  const [pasteDrawerOpen, setPasteDrawerOpen] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>(initialPasteText);
  const [pastedDoc, setPastedDoc] = useState<TranscriptDocument | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [fillerInput, setFillerInput] = useState<string>("");
  const [fillerError, setFillerError] = useState<string | null>(null);
  const [pauseDraft, setPauseDraft] = useState<string>(String(projectState.longPauseThresholdMs));
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [importJsonDraft, setImportJsonDraft] = useState<string>("");
  const [importJsonError, setImportJsonError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [draggingBlockId, setDraggingBlockId] = useState<string | null>(null);

  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setPauseDraft(String(projectState.longPauseThresholdMs));
  }, [projectState.longPauseThresholdMs]);

  // Reset transient UI drafts when switching projects
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setPastedDoc(null);
      setPasteError(null);
      setSourceMode("timeline");
      setSearchQuery("");
      setImportJsonDraft("");
      setImportJsonError(null);
      setFillerInput("");
      setFillerError(null);
      setFeedback(null);
    }
  }, [projectId]);

  // LIFO Escape handlers for open drawers (cleaned up on close/tab switch/unmount)
  useEffect(() => {
    if (!pasteDrawerOpen) return;
    return registerModalEscapeHandler(() => {
      setPasteDrawerOpen(false);
    });
  }, [pasteDrawerOpen]);

  useEffect(() => {
    if (!settingsOpen) return;
    return registerModalEscapeHandler(() => {
      setSettingsOpen(false);
    });
  }, [settingsOpen]);

  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [shareOpen]);

  // Hydrate persisted project settings once when explicit storage override is passed
  useEffect(() => {
    if (storage !== undefined) {
      textBasedEditingActions.hydrateFromStorage(storage);
    }
  }, [storage]);

  const activeSubtitleTrack = useMemo(
    () => subtitleTracks.find((t) => t.id === activeSubtitleTrackId) ?? null,
    [subtitleTracks, activeSubtitleTrackId],
  );

  const editableTargetEndMs = useMemo(() => {
    if (!timeline) return 0;
    const protectedSet = new Set<string>([...lockedTrackIds, ...projectState.excludedTrackIds]);
    let maxEnd = 0;
    for (const track of timeline.tracks) {
      if (protectedSet.has(track.id)) continue;
      if (
        track.kind === "subtitle" &&
        (!projectState.syncSubtitles || track.id !== activeSubtitleTrackId)
      ) {
        continue;
      }
      for (const clip of track.clips) {
        const end = Math.max(0, clip.startMs) + Math.max(0, clip.durationMs);
        if (end > maxEnd) maxEnd = end;
      }
      for (const cue of track.subtitleCues) {
        if (cue.endMs > maxEnd) maxEnd = cue.endMs;
      }
    }
    return maxEnd;
  }, [
    timeline,
    lockedTrackIds,
    projectState.excludedTrackIds,
    projectState.syncSubtitles,
    activeSubtitleTrackId,
  ]);

  const timelineDoc = useMemo(() => {
    const cues = activeSubtitleTrack?.subtitleCues ?? [];
    return buildTranscriptDocument(cues, {
      sourceKind: "timeline",
      subtitleTrackId: activeSubtitleTrack?.id ?? null,
      timelineDurationMs: editableTargetEndMs,
      longPauseThresholdMs: projectState.longPauseThresholdMs,
      customFillers: projectState.customFillers,
    });
  }, [
    activeSubtitleTrack,
    editableTargetEndMs,
    projectState.longPauseThresholdMs,
    projectState.customFillers,
  ]);

  const activeDoc = sourceMode === "paste" && pastedDoc ? pastedDoc : timelineDoc;

  const plan = useMemo(() => {
    if (!timeline) return null;
    return planTextBasedTimelineEdit(timeline, activeDoc, {
      cutBlockIds: projectState.cutBlockIds,
      speechOrderIds: projectState.speechOrderIds,
      lockedTrackIds,
      excludedTrackIds: projectState.excludedTrackIds,
      targetSubtitleTrackId: activeSubtitleTrackId,
      syncSubtitles: projectState.syncSubtitles,
    });
  }, [
    timeline,
    activeDoc,
    projectState.cutBlockIds,
    projectState.speechOrderIds,
    lockedTrackIds,
    projectState.excludedTrackIds,
    activeSubtitleTrackId,
    projectState.syncSubtitles,
  ]);

  const cutSet = useMemo(() => new Set(projectState.cutBlockIds), [projectState.cutBlockIds]);

  const orderedBlocks = useMemo(() => {
    if (projectState.speechOrderIds.length === 0) return activeDoc.blocks;
    const blockById = new Map(activeDoc.blocks.map((b) => [b.id, b]));
    const speechIds = plan?.speechOrderIds ?? [];
    const leading: TranscriptBlock[] = [];
    const attached = new Map<string, TranscriptBlock[]>();
    let lastSpeech: string | null = null;
    for (const block of activeDoc.blocks) {
      if (block.kind === "speech") {
        lastSpeech = block.id;
        attached.set(block.id, []);
      } else if (lastSpeech === null) {
        leading.push(block);
      } else {
        attached.get(lastSpeech)?.push(block);
      }
    }
    const result: TranscriptBlock[] = [...leading];
    for (const sid of speechIds) {
      const sp = blockById.get(sid);
      if (sp) result.push(sp);
      const trail = attached.get(sid);
      if (trail) result.push(...trail);
    }
    return result;
  }, [activeDoc.blocks, projectState.speechOrderIds.length, plan?.speechOrderIds]);

  const speechOrderList = useMemo(
    () =>
      plan?.speechOrderIds ?? activeDoc.blocks.filter((b) => b.kind === "speech").map((b) => b.id),
    [plan?.speechOrderIds, activeDoc.blocks],
  );

  const searchMatchesCount = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return 0;
    let count = 0;
    for (const block of orderedBlocks) {
      if (block.text.toLowerCase().includes(q)) count += 1;
    }
    return count;
  }, [orderedBlocks, searchQuery]);

  const visibleBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return orderedBlocks;
    return orderedBlocks.filter((b) => b.text.toLowerCase().includes(q));
  }, [orderedBlocks, searchQuery]);

  const hasPendingChanges = Boolean(plan && (plan.cutBlockCount > 0 || plan.reorderedCount > 0));

  const persistOrReport = useCallback(
    (result: { readonly ok: boolean; readonly error: string | null }, okMsg?: string) => {
      if (!result.ok && result.error) {
        setFeedback({ tone: "error", message: result.error });
        return;
      }
      if (okMsg) {
        setFeedback({ tone: "ok", message: okMsg });
      }
    },
    [],
  );

  const handleParsePastedSubtitle = useCallback(() => {
    const parsed = buildTranscriptFromSubtitleText(pasteText, {
      format: "auto",
      subtitleTrackId: activeSubtitleTrackId,
      timelineDurationMs: editableTargetEndMs,
      longPauseThresholdMs: projectState.longPauseThresholdMs,
      customFillers: projectState.customFillers,
    });
    if (!parsed.ok) {
      setPasteError(parsed.error);
      return;
    }
    setPasteError(null);
    setPastedDoc(parsed.doc);
    setSourceMode("paste");
    setPasteDrawerOpen(false);
    textBasedEditingActions.clearDraftSelections(projectId, storage);
    setFeedback({
      tone: "ok",
      message: `${parsed.doc.sourceKind.toUpperCase()} から発話 ${parsed.doc.speechCount} 件・沈黙 ${parsed.doc.silenceCount} 件を読み込みました`,
    });
  }, [
    pasteText,
    activeSubtitleTrackId,
    editableTargetEndMs,
    projectState.longPauseThresholdMs,
    projectState.customFillers,
    projectId,
    storage,
  ]);

  const handleSelectFillers = useCallback(() => {
    const fillerIds = activeDoc.blocks
      .filter((block) => block.kind === "speech" && block.hasFiller)
      .map((block) => block.id);
    const res = textBasedEditingActions.addCutBlockIds(projectId, fillerIds, storage);
    persistOrReport(
      res,
      res.addedCount > 0
        ? `言い淀みを含む発話 ${res.addedCount} 件をカット候補に追加しました`
        : "新規の言い淀み候補はありません",
    );
  }, [activeDoc.blocks, projectId, storage, persistOrReport]);

  const handleSelectLongPauses = useCallback(() => {
    const pauseIds = activeDoc.blocks
      .filter((block) => block.kind === "silence" && block.isLongPause)
      .map((block) => block.id);
    const res = textBasedEditingActions.addCutBlockIds(projectId, pauseIds, storage);
    persistOrReport(
      res,
      res.addedCount > 0
        ? `長ポーズ（${projectState.longPauseThresholdMs}ms 以上）${res.addedCount} 件をカット候補に追加しました`
        : "新規の長ポーズ候補はありません",
    );
  }, [activeDoc.blocks, projectState.longPauseThresholdMs, projectId, storage, persistOrReport]);

  const handleClearSelections = useCallback(() => {
    const res = textBasedEditingActions.clearDraftSelections(projectId, storage);
    persistOrReport(res, "カット選択と並べ替えをリセットしました");
  }, [projectId, storage, persistOrReport]);

  const handleMoveSpeech = useCallback(
    (blockId: string, direction: "up" | "down") => {
      const idx = speechOrderList.indexOf(blockId);
      if (idx < 0) return;
      const targetIdx = direction === "up" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= speechOrderList.length) return;
      const next = [...speechOrderList];
      [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
      const res = textBasedEditingActions.setSpeechOrderIds(projectId, next, storage);
      persistOrReport(res);
    },
    [speechOrderList, projectId, storage, persistOrReport],
  );

  const handleDropSpeech = useCallback(
    (targetBlockId: string, ev: DragEvent<HTMLLIElement>) => {
      ev.preventDefault();
      const sourceId = draggingBlockId || ev.dataTransfer.getData("text/plain");
      setDraggingBlockId(null);
      if (!sourceId || sourceId === targetBlockId) return;
      const fromIdx = speechOrderList.indexOf(sourceId);
      const toIdx = speechOrderList.indexOf(targetBlockId);
      if (fromIdx < 0 || toIdx < 0) return;
      const next = [...speechOrderList];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      const res = textBasedEditingActions.setSpeechOrderIds(projectId, next, storage);
      persistOrReport(res, "発話の順序を並べ替えました");
    },
    [draggingBlockId, speechOrderList, projectId, storage, persistOrReport],
  );

  const handleJumpToBlock = useCallback(
    (block: TranscriptBlock) => {
      studio.setPlayheadMs(Math.max(0, block.startMs));
      if (block.cueId) {
        studio.setSelectedSubtitleCueId(block.cueId);
      }
    },
    [studio],
  );

  const handleAddFiller = useCallback(() => {
    const res = textBasedEditingActions.addCustomFiller(projectId, fillerInput, storage);
    if (!res.ok) {
      setFillerError(res.error);
      return;
    }
    setFillerError(null);
    setFillerInput("");
    setFeedback({ tone: "ok", message: "カスタム言い淀み語句を追加しました" });
  }, [projectId, fillerInput, storage]);

  const handleCommitPauseThreshold = useCallback(
    (rawOverride?: string) => {
      const parsed = parseStrictPauseMs(rawOverride ?? pauseDraft);
      if (parsed === null) {
        setPauseError(`${MIN_LONG_PAUSE_MS}〜${MAX_LONG_PAUSE_MS} の整数ミリ秒を入力してください`);
        return;
      }
      setPauseError(null);
      const res = textBasedEditingActions.setLongPauseThresholdMs(projectId, parsed, storage);
      persistOrReport(res, `長ポーズ閾値を ${parsed}ms に設定しました`);
    },
    [pauseDraft, projectId, storage, persistOrReport],
  );

  const handleApplyToTimeline = useCallback(async () => {
    if (!timeline || !plan?.canApply || !hasPendingChanges || busyRef.current) return;
    if (!studio.applyTextBasedTimelineEdit) {
      setFeedback({
        tone: "error",
        message: "この画面はタイムライン一括編集に接続されていません。",
      });
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const beforeSnapshot = JSON.parse(JSON.stringify(timeline)) as typeof timeline;
      const updatedTrackIds = plan.trackDiffs
        .filter((d) => d.status === "updated")
        .map((d) => d.trackId);
      const summary = `文字編集を適用（-${(plan.savedMs / 1000).toFixed(1)}秒）`;
      const result = await studio.applyTextBasedTimelineEdit({
        nextTimeline: plan.nextTimeline,
        previousTimeline: beforeSnapshot,
        updatedTrackIds,
        summary,
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        setFeedback({
          tone: "error",
          message: result.rolledBack
            ? `適用に失敗したため適用前のタイムラインへ巻き戻しました: ${result.error}`
            : `適用および自動巻き戻しに失敗しました。プロジェクトを保存せず状態を確認してください: ${result.error}`,
        });
        return;
      }

      const persistRes = textBasedEditingActions.recordAppliedEdit(
        projectId,
        {
          beforeSnapshot,
          afterSnapshot: result.timeline,
          appliedRevision: result.timeline.revision,
          summaryLabel: summary,
          savedMs: plan.savedMs,
          cutBlockIds: plan.cutBlockIds,
          speechOrderIds: plan.speechOrderIds,
        },
        storage,
      );
      setPastedDoc(null);
      setSourceMode("timeline");
      setFeedback(
        persistRes.ok
          ? {
              tone: "ok",
              message: `タイムラインへ適用しました（発話 ${plan.cutSpeechCount} 件・沈黙 ${plan.cutSilenceCount} 件カット / 並替 ${plan.reorderedCount} 件 / -${(plan.savedMs / 1000).toFixed(1)}秒）`,
            }
          : {
              tone: "warn",
              message: `タイムラインへ適用しました（取り消し履歴は保持済み）。設定保存警告: ${persistRes.error}`,
            },
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        tone: "error",
        message: err instanceof Error ? err.message : "タイムライン適用中にエラーが発生しました。",
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [timeline, plan, hasPendingChanges, studio, projectId, storage]);

  const handleUndo = useCallback(async () => {
    if (!timeline || busyRef.current) return;
    if (!studio.applyTextBasedTimelineEdit) return;
    const checked = textBasedEditingActions.peekUndo(projectId, timeline.revision);
    if (!checked.ok) {
      setFeedback({ tone: "error", message: checked.error });
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const targetSnapshot = checked.entry.beforeSnapshot;
      const changedTrackIds = timeline.tracks
        .filter((track) => {
          const targetTrack = targetSnapshot.tracks.find((t) => t.id === track.id);
          if (!targetTrack) return false;
          return (
            JSON.stringify(track.clips) !== JSON.stringify(targetTrack.clips) ||
            JSON.stringify(track.subtitleCues) !== JSON.stringify(targetTrack.subtitleCues)
          );
        })
        .map((t) => t.id);
      const result = await studio.applyTextBasedTimelineEdit({
        nextTimeline: targetSnapshot,
        previousTimeline: timeline,
        updatedTrackIds: changedTrackIds,
        summary: "文字編集を取り消して復元",
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        setFeedback({ tone: "error", message: `復元に失敗しました: ${result.error}` });
        return;
      }
      textBasedEditingActions.commitUndo(projectId, result.timeline.revision);
      setFeedback({ tone: "ok", message: "適用前のタイムラインへ復元しました。" });
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        tone: "error",
        message: err instanceof Error ? err.message : "復元中にエラーが発生しました。",
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [timeline, studio, projectId]);

  const handleRedo = useCallback(async () => {
    if (!timeline || busyRef.current) return;
    if (!studio.applyTextBasedTimelineEdit) return;
    const checked = textBasedEditingActions.peekRedo(projectId, timeline.revision);
    if (!checked.ok) {
      setFeedback({ tone: "error", message: checked.error });
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const targetSnapshot = checked.entry.afterSnapshot;
      const changedTrackIds = timeline.tracks
        .filter((track) => {
          const targetTrack = targetSnapshot.tracks.find((t) => t.id === track.id);
          if (!targetTrack) return false;
          return (
            JSON.stringify(track.clips) !== JSON.stringify(targetTrack.clips) ||
            JSON.stringify(track.subtitleCues) !== JSON.stringify(targetTrack.subtitleCues)
          );
        })
        .map((t) => t.id);
      const result = await studio.applyTextBasedTimelineEdit({
        nextTimeline: targetSnapshot,
        previousTimeline: timeline,
        updatedTrackIds: changedTrackIds,
        summary: "文字編集をやり直し",
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        setFeedback({ tone: "error", message: `やり直しに失敗しました: ${result.error}` });
        return;
      }
      textBasedEditingActions.commitRedo(projectId, result.timeline.revision);
      setFeedback({ tone: "ok", message: "テキストベース編集を再適用しました。" });
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        tone: "error",
        message: err instanceof Error ? err.message : "やり直し中にエラーが発生しました。",
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [timeline, studio, projectId]);

  const handleExport = useCallback(
    (format: "json" | "md") => {
      if (!plan) return;
      try {
        const content =
          format === "json"
            ? exportTextEditPlanToJson(plan, projectState.longPauseThresholdMs)
            : exportTextEditPlanToMarkdown(plan, activeDoc);
        const ext = format === "json" ? "json" : "md";
        const mime =
          format === "json" ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8";
        downloadBlobFile(content, mime, `text-edit-plan-rev${plan.baseRevision}.${ext}`);
        setFeedback({
          tone: "ok",
          message:
            format === "json"
              ? "編集計画 JSON を書き出しました"
              : "カット指示書 Markdown を書き出しました",
        });
      } catch (err) {
        setFeedback({
          tone: "error",
          message: err instanceof Error ? err.message : "書き出しに失敗しました",
        });
      }
    },
    [plan, activeDoc, projectState.longPauseThresholdMs],
  );

  const handleCopyMarkdown = useCallback(async () => {
    if (!plan) return;
    try {
      const md = exportTextEditPlanToMarkdown(plan, activeDoc);
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(md);
      }
      setFeedback({ tone: "ok", message: "カット指示書 Markdown をコピーしました" });
    } catch {
      setFeedback({ tone: "error", message: "クリップボードへのコピーに失敗しました" });
    }
  }, [plan, activeDoc]);

  const handleImportJson = useCallback(() => {
    if (!timeline) return;
    const validBlockIds = new Set(activeDoc.blocks.map((b) => b.id));
    const parsed = parseTextEditPlanJson(importJsonDraft, {
      projectId: timeline.projectId,
      revision: timeline.revision,
      validBlockIds,
    });
    if (!parsed.ok) {
      setImportJsonError(parsed.error);
      return;
    }
    setImportJsonError(null);
    const applyRes = textBasedEditingActions.applyImportedPlan(
      projectId,
      {
        longPauseThresholdMs: parsed.data.longPauseThresholdMs,
        cutBlockIds: parsed.data.cutBlockIds,
        speechOrderIds: parsed.data.speechOrderIds,
        excludedTrackIds: parsed.data.excludedTrackIds,
        syncSubtitles: parsed.data.syncSubtitles,
      },
      storage,
    );
    if (!applyRes.ok) {
      persistOrReport(applyRes);
      return;
    }
    setShareOpen(false);
    setFeedback({
      tone: "ok",
      message: `編集計画 JSON を読み込みました（カット ${parsed.data.cutBlockIds.length} 件・保護除外 ${parsed.data.excludedTrackIds.length} トラック）`,
    });
  }, [timeline, activeDoc.blocks, importJsonDraft, projectId, storage, persistOrReport]);

  const onEnterGuard = (ev: KeyboardEvent<HTMLElement>, action: () => void) => {
    if (ev.key !== "Enter" || ev.repeat || isImeComposingStudioKey(ev)) return;
    ev.preventDefault();
    action();
  };

  return (
    <div
      data-testid="text-based-editing-panel"
      className="space-y-2.5 text-[10px] text-[var(--text-primary)]"
    >
      {/* Source Mode & Subtitle Track Picker */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="textedit-source-timeline-btn"
              aria-pressed={sourceMode === "timeline"}
              onClick={() => setSourceMode("timeline")}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                sourceMode === "timeline"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              タイムライン字幕
            </button>
            <button
              type="button"
              data-testid="textedit-open-paste-btn"
              aria-expanded={pasteDrawerOpen}
              onClick={() => setPasteDrawerOpen((open) => !open)}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                pasteDrawerOpen || sourceMode === "paste"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              SRT / VTT 貼付
            </button>
          </div>

          {subtitleTracks.length > 1 && (
            <select
              aria-label="対象字幕トラック"
              data-testid="textedit-subtitle-track-select"
              value={activeSubtitleTrackId ?? ""}
              onChange={(e) => setSelectedSubtitleTrackId(e.target.value)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)]"
            >
              {subtitleTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            data-testid="textedit-sync-subtitles-checkbox"
            checked={projectState.syncSubtitles}
            onChange={(e) => {
              const res = textBasedEditingActions.setSyncSubtitles(
                projectId,
                e.target.checked,
                storage,
              );
              persistOrReport(res);
            }}
          />
          <span>対象字幕トラックも同期更新する</span>
        </label>

        {pasteDrawerOpen && (
          <div
            data-testid="textedit-paste-drawer"
            className="space-y-1.5 border-t border-[var(--border-default)] pt-1.5"
          >
            <textarea
              data-testid="textedit-paste-textarea"
              aria-label="SRT または VTT 字幕テキスト"
              aria-invalid={pasteError ? "true" : undefined}
              rows={4}
              value={pasteText}
              onChange={(e) => {
                setPasteText(e.target.value);
                if (pasteError) setPasteError(null);
              }}
              placeholder={"1\n00:00:00,000 --> 00:00:02,000\nえーと、今日は新機能を紹介します。"}
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
            />
            {pasteError && (
              <p role="alert" className="text-[10px] text-[var(--status-danger)]">
                {pasteError}
              </p>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setPasteDrawerOpen(false)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                閉じる
              </button>
              <button
                type="button"
                data-testid="textedit-parse-srt-btn"
                onClick={handleParsePastedSubtitle}
                className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                会話ブロック構築
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Live Duration Summary & Primary Apply / Undo / Redo */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span
            data-testid="textedit-duration-preview"
            className="font-mono text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {plan
              ? plan.beforeTargetEndMs === 0 && activeDoc.totalSourceDurationMs > 0
                ? `${formatShortDurationLabel(activeDoc.totalSourceDurationMs)} → ${formatShortDurationLabel(plan.editedTracksEndMs)} / -${(plan.segmentSavedMs / 1000).toFixed(1)}秒`
                : `${formatShortDurationLabel(plan.beforeTargetEndMs)} → ${formatShortDurationLabel(plan.editedTracksEndMs)} / -${(plan.savedMs / 1000).toFixed(1)}秒`
              : "00:00.0 → 00:00.0 / -0.0秒"}
          </span>
          {plan && (
            <span className="text-[10px] text-[var(--text-secondary)]">
              発話 {plan.cutSpeechCount} / 沈黙 {plan.cutSilenceCount} / 並替 {plan.reorderedCount}
            </span>
          )}
        </div>

        {plan && plan.timelineTotalDurationMs !== plan.editedTracksEndMs && (
          <p className="text-[10px] text-[var(--text-secondary)]">
            全体尺（保護トラック込み）: {formatShortDurationLabel(plan.timelineTotalDurationMs)}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="textedit-apply-btn"
            disabled={!plan?.canApply || !hasPendingChanges || busy}
            onClick={() => void handleApplyToTimeline()}
            className={`flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] whitespace-nowrap hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Scissors className="h-3 w-3 shrink-0" />
            <span>{busy ? "適用中…" : "タイムラインへカット適用"}</span>
          </button>
          <button
            type="button"
            data-testid="textedit-undo-btn"
            disabled={projectState.undoStack.length === 0 || busy}
            title="直前のタイムラインへ戻す（Undo）"
            aria-label="直前のタイムラインへ戻す"
            onClick={() => void handleUndo()}
            className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] whitespace-nowrap hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="textedit-redo-btn"
            disabled={projectState.redoStack.length === 0 || busy}
            title="やり直す（Redo）"
            aria-label="やり直す"
            onClick={() => void handleRedo()}
            className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] whitespace-nowrap hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>やり直し</span>
          </button>
        </div>

        {plan && !plan.canApply && plan.rejectReason && activeDoc.blocks.length > 0 && (
          <div
            role="alert"
            data-testid="textedit-reject-alert"
            className="flex items-start gap-1 rounded-[2px] border border-[var(--status-danger)] bg-[var(--bg-panel)] p-1.5 text-[10px] text-[var(--status-danger)]"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>{plan.rejectReason}</span>
          </div>
        )}
      </div>

      {/* Feedback & Storage Error Banner */}
      {(feedback || storeSnap.lastStorageError) && (
        <div
          role={feedback?.tone === "error" || storeSnap.lastStorageError ? "alert" : "status"}
          data-testid="textedit-feedback-banner"
          className={`flex items-start justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-[10px] ${
            feedback?.tone === "error" || storeSnap.lastStorageError
              ? "border-[var(--status-danger)] bg-[var(--bg-canvas)] text-[var(--status-danger)]"
              : feedback?.tone === "warn"
                ? "border-[var(--status-warn)] bg-[var(--bg-canvas)] text-[var(--status-warn)]"
                : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          }`}
        >
          <div className="flex items-start gap-1">
            {feedback?.tone === "error" || storeSnap.lastStorageError ? (
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-[var(--status-ok)]" />
            )}
            <span>{feedback?.message ?? storeSnap.lastStorageError}</span>
          </div>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => {
              setFeedback(null);
              textBasedEditingActions.clearStorageError();
            }}
            className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Quick Detection & Search Toolbar */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="textedit-select-fillers-btn"
            disabled={activeDoc.fillerBlockCount === 0}
            onClick={handleSelectFillers}
            className={`flex items-center gap-1 rounded-[2px] border border-[var(--status-warn)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] whitespace-nowrap hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--status-warn)]" />
            <span>言い淀み ({activeDoc.fillerBlockCount})</span>
          </button>
          <button
            type="button"
            data-testid="textedit-select-pauses-btn"
            disabled={activeDoc.longPauseCount === 0}
            onClick={handleSelectLongPauses}
            className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] whitespace-nowrap hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Clock className="h-2.5 w-2.5 shrink-0 text-[var(--tone-blue-fg)]" />
            <span>長ポーズ ({activeDoc.longPauseCount})</span>
          </button>
          <button
            type="button"
            data-testid="textedit-clear-selections-btn"
            disabled={!hasPendingChanges}
            onClick={handleClearSelections}
            className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] whitespace-nowrap hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>解除</span>
          </button>
        </div>

        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-secondary)]" />
          <input
            type="text"
            data-testid="textedit-search-input"
            aria-label="会話テキストを検索"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !isImeComposingStudioKey(e) && searchQuery) {
                e.stopPropagation();
                setSearchQuery("");
              }
            }}
            placeholder="会話テキストを検索…"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 pl-6 pr-12 text-[10px] text-[var(--text-primary)]"
          />
          {searchQuery.trim() && (
            <span
              data-testid="textedit-search-count"
              className="pointer-events-none absolute right-2 text-[10px] text-[var(--text-secondary)]"
            >
              {searchMatchesCount}件
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <button
            type="button"
            data-testid="textedit-settings-toggle-btn"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((v) => !v)}
            className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {settingsOpen ? (
              <ChevronDown className="h-2.5 w-2.5" />
            ) : (
              <ChevronRight className="h-2.5 w-2.5" />
            )}
            <Settings2 className="h-2.5 w-2.5" />
            <span>辞書・閾値・保護</span>
          </button>
          <button
            type="button"
            data-testid="textedit-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {shareOpen ? (
              <ChevronDown className="h-2.5 w-2.5" />
            ) : (
              <ChevronRight className="h-2.5 w-2.5" />
            )}
            <FileJson className="h-2.5 w-2.5" />
            <span>JSON / MD 共有</span>
          </button>
        </div>

        {settingsOpen && (
          <div
            data-testid="textedit-settings-drawer"
            className="space-y-2 border-t border-[var(--border-default)] pt-2"
          >
            {/* Long pause threshold */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="textedit-pause-threshold"
                  className="text-[10px] text-[var(--text-secondary)]"
                >
                  長ポーズ閾値 (ms)
                </label>
                <div className="flex items-center gap-1">
                  <input
                    id="textedit-pause-threshold"
                    type="text"
                    inputMode="numeric"
                    data-testid="textedit-pause-threshold-input"
                    aria-invalid={pauseError ? "true" : undefined}
                    value={pauseDraft}
                    onChange={(e) => {
                      setPauseDraft(e.target.value);
                      if (pauseError) setPauseError(null);
                    }}
                    onBlur={(e) => handleCommitPauseThreshold(e.currentTarget.value)}
                    onKeyDown={(e) =>
                      onEnterGuard(e, () => handleCommitPauseThreshold(e.currentTarget.value))
                    }
                    className="w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-right font-mono text-[10px] text-[var(--text-primary)]"
                  />
                  <span className="text-[10px] text-[var(--text-secondary)]">ms</span>
                </div>
              </div>
              {pauseError && (
                <p role="alert" className="text-[10px] text-[var(--status-danger)]">
                  {pauseError}
                </p>
              )}
            </div>

            {/* Custom filler dictionary */}
            <div className="space-y-1">
              <span className="text-[10px] text-[var(--text-secondary)]">カスタム言い淀み辞書</span>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  data-testid="textedit-custom-filler-input"
                  aria-label="追加する言い淀み語句"
                  aria-invalid={fillerError ? "true" : undefined}
                  value={fillerInput}
                  onChange={(e) => {
                    setFillerInput(e.target.value);
                    if (fillerError) setFillerError(null);
                  }}
                  onKeyDown={(e) => onEnterGuard(e, handleAddFiller)}
                  placeholder="例: そうですね"
                  className="flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  data-testid="textedit-add-filler-btn"
                  onClick={handleAddFiller}
                  className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>追加</span>
                </button>
              </div>
              {fillerError && (
                <p role="alert" className="text-[10px] text-[var(--status-danger)]">
                  {fillerError}
                </p>
              )}
              {projectState.customFillers.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {projectState.customFillers.map((word) => (
                    <span
                      key={word}
                      className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px]"
                    >
                      <span>{word}</span>
                      <button
                        type="button"
                        aria-label={`${word} を辞書から削除`}
                        onClick={() => {
                          const res = textBasedEditingActions.removeCustomFiller(
                            projectId,
                            word,
                            storage,
                          );
                          persistOrReport(res);
                        }}
                        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Track lock / exclusion matrix */}
            {timeline && timeline.tracks.length > 0 && (
              <div className="space-y-1">
                <span className="text-[10px] text-[var(--text-secondary)]">
                  保護（編集除外）トラック
                </span>
                <div className="space-y-0.5">
                  {timeline.tracks.map((track) => {
                    const isTimelineLocked = lockedTrackIds.includes(track.id);
                    const isExcluded = projectState.excludedTrackIds.includes(track.id);
                    return (
                      <label
                        key={track.id}
                        className="flex items-center justify-between gap-1 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px]"
                      >
                        <span className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            data-testid={`textedit-protect-track-${track.id}`}
                            checked={isTimelineLocked || isExcluded}
                            disabled={isTimelineLocked}
                            onChange={() => {
                              const res = textBasedEditingActions.toggleExcludedTrack(
                                projectId,
                                track.id,
                                storage,
                              );
                              persistOrReport(res);
                            }}
                          />
                          <span>{track.name}</span>
                        </span>
                        {isTimelineLocked && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-[var(--status-warn)]">
                            <Lock className="h-2.5 w-2.5" />
                            <span>タイムラインロック中</span>
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {shareOpen && (
          <div
            data-testid="textedit-share-drawer"
            className="space-y-1.5 border-t border-[var(--border-default)] pt-2"
          >
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                data-testid="textedit-export-json-btn"
                disabled={!plan}
                onClick={() => handleExport("json")}
                className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Download className="h-2.5 w-2.5" />
                <span>JSON 保存</span>
              </button>
              <button
                type="button"
                data-testid="textedit-export-md-btn"
                disabled={!plan}
                onClick={() => handleExport("md")}
                className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <FileText className="h-2.5 w-2.5" />
                <span>MD 保存</span>
              </button>
              <button
                type="button"
                data-testid="textedit-copy-md-btn"
                disabled={!plan}
                onClick={() => void handleCopyMarkdown()}
                className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Copy className="h-2.5 w-2.5" />
                <span>MD コピー</span>
              </button>
            </div>
            <div className="space-y-1">
              <textarea
                data-testid="textedit-import-json-textarea"
                aria-label="編集計画 JSON を貼り付けて読み込み"
                aria-invalid={importJsonError ? "true" : undefined}
                rows={3}
                value={importJsonDraft}
                onChange={(e) => {
                  setImportJsonDraft(e.target.value);
                  if (importJsonError) setImportJsonError(null);
                }}
                placeholder='{"version": 1, ...}'
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
              />
              {importJsonError && (
                <p
                  role="alert"
                  data-testid="textedit-import-json-error"
                  className="text-[10px] text-[var(--status-danger)]"
                >
                  {importJsonError}
                </p>
              )}
              <button
                type="button"
                data-testid="textedit-import-json-btn"
                onClick={handleImportJson}
                className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                計画 JSON を読み込む
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Warnings */}
      {plan && plan.warnings.length > 0 && (
        <ul
          data-testid="textedit-warnings"
          className="space-y-0.5 rounded-[2px] border border-[var(--status-warn)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--status-warn)]"
        >
          {plan.warnings.map((warning) => (
            <li key={warning} className="flex items-start gap-1">
              <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0" />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}

      {/* Transcript Segment List */}
      {activeDoc.blocks.length === 0 ? (
        <div
          data-testid="textedit-empty-state"
          className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 text-center text-[10px] text-[var(--text-secondary)]"
        >
          <p>文字起こし・字幕がまだありません。</p>
          <p>字幕を追加するか、SRT / VTT を貼り付けて会話ブロックを作成してください。</p>
          <button
            type="button"
            onClick={() => setPasteDrawerOpen(true)}
            className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            SRT / VTT を貼り付ける
          </button>
        </div>
      ) : visibleBlocks.length === 0 ? (
        <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 text-center text-[10px] text-[var(--text-secondary)]">
          「{searchQuery}」に一致する会話ブロックはありません。
        </div>
      ) : (
        <ul data-testid="textedit-segment-list" className="space-y-1">
          {visibleBlocks.map((block) => {
            const isCut = cutSet.has(block.id);
            const speechIdx = block.kind === "speech" ? speechOrderList.indexOf(block.id) : -1;
            const canMoveUp = block.kind === "speech" && speechIdx > 0;
            const canMoveDown =
              block.kind === "speech" && speechIdx >= 0 && speechIdx < speechOrderList.length - 1;

            return (
              <li
                key={block.id}
                data-testid={`textedit-block-${block.id}`}
                data-block-kind={block.kind}
                data-cut={isCut ? "true" : "false"}
                draggable={block.kind === "speech" && !busy}
                onDragStart={(e) => {
                  if (block.kind !== "speech") return;
                  setDraggingBlockId(block.id);
                  e.dataTransfer.setData("text/plain", block.id);
                }}
                onDragOver={(e) => {
                  if (block.kind === "speech") e.preventDefault();
                }}
                onDrop={(e) => {
                  if (block.kind === "speech") handleDropSpeech(block.id, e);
                }}
                onDragEnd={() => setDraggingBlockId(null)}
                className={`rounded-[3px] border p-1.5 transition-colors ${
                  isCut
                    ? "border-[var(--status-danger)] bg-[var(--bg-panel)]"
                    : block.kind === "silence"
                      ? "border-[var(--border-default)] bg-[var(--bg-panel)]"
                      : "border-[var(--border-default)] bg-[var(--bg-canvas)]"
                }`}
              >
                <div className="flex items-start justify-between gap-1">
                  <div className="flex min-w-0 flex-1 items-start gap-1">
                    {block.kind === "speech" && (
                      <GripVertical
                        aria-hidden="true"
                        className="mt-0.5 h-3 w-3 shrink-0 cursor-grab text-[var(--text-secondary)]"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          data-testid={`textedit-jump-${block.id}`}
                          onClick={() => handleJumpToBlock(block)}
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                          title="再生ヘッドをこの時刻へ移動"
                        >
                          {formatShortDurationLabel(block.startMs)}
                        </button>
                        <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                          {(block.durationMs / 1000).toFixed(1)}s
                        </span>
                        {block.speakerLabel && (
                          <span className="rounded-[2px] bg-[var(--accent-tint)] px-1 py-0 text-[10px] font-medium text-[var(--text-primary)]">
                            {block.speakerLabel}
                          </span>
                        )}
                        {block.hasFiller && !isCut && (
                          <span className="rounded-[2px] border border-[var(--status-warn)] px-1 py-0 text-[10px] text-[var(--status-warn)]">
                            言い淀み
                          </span>
                        )}
                        {block.isLongPause && !isCut && (
                          <span className="rounded-[2px] border border-[var(--tone-blue-fg)] px-1 py-0 text-[10px] text-[var(--tone-blue-fg)]">
                            長ポーズ
                          </span>
                        )}
                        {isCut && (
                          <span className="rounded-[2px] border border-[var(--status-danger)] px-1 py-0 text-[10px] font-medium text-[var(--status-danger)]">
                            カット予定
                          </span>
                        )}
                      </div>
                      <p
                        className={`break-words text-[11px] leading-snug ${
                          isCut
                            ? "line-through text-[var(--text-secondary)]"
                            : block.kind === "silence"
                              ? "text-[var(--text-secondary)]"
                              : "text-[var(--text-primary)]"
                        }`}
                      >
                        {renderHighlightedText(block.text, block.fillers, searchQuery, isCut)}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {block.kind === "speech" && (
                      <>
                        <button
                          type="button"
                          data-testid={`textedit-move-up-${block.id}`}
                          aria-label="上へ並べ替え"
                          disabled={!canMoveUp || busy}
                          onClick={() => handleMoveSpeech(block.id, "up")}
                          className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          data-testid={`textedit-move-down-${block.id}`}
                          aria-label="下へ並べ替え"
                          disabled={!canMoveDown || busy}
                          onClick={() => handleMoveSpeech(block.id, "down")}
                          className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      data-testid={`textedit-cut-toggle-${block.id}`}
                      aria-pressed={isCut}
                      aria-label={isCut ? "カットを取り消して復元" : "この区間をカット"}
                      disabled={busy}
                      onClick={() => {
                        const res = textBasedEditingActions.toggleCutBlock(
                          projectId,
                          block.id,
                          storage,
                        );
                        persistOrReport(res);
                      }}
                      className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                        isCut
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_CLASS}`}
                    >
                      {isCut ? "復元" : "カット"}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
