import {
  ArrowDownToLine,
  Bookmark,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Music,
  Pause,
  Play,
  Redo2,
  Repeat,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createStudioDragSessionController,
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
} from "../../app/studioCanvasPointerGuards";
import { formatTrackDisplayName, type MediaPoolItem } from "../../app/studioTypes";
import { buildDeterministicWaveform, formatTimecode } from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { ApplyThreePointEditResult, StudioStateController } from "../../app/useStudioState";
import { recoveryStoreActions } from "../recovery/recoveryStore";
import {
  advanceSourceMonitorPlayhead,
  extractThreePointTrackClips,
  formatSourceDurationShort,
  mapMediaKindToSourceAssetKind,
  planThreePointInsertEdit,
  planThreePointOverwriteEdit,
  resolveSourceSelectionRange,
  resolveThreePointTargetTrack,
  type SourceAssetKind,
  type SourceMonitorState,
  type ThreePointEditMode,
  type ThreePointEditSource,
} from "./sourceMonitorEngine";
import {
  deleteSourceBookmark,
  exportSourceMonitorLogCsv,
  exportSourceMonitorLogJson,
  exportSourceMonitorLogMarkdown,
  filterSourceBookmarks,
  importSourceMonitorLogPack,
  loadSourceBookmarks,
  pushAssetHistory,
  redoAssetHistory,
  type SourceMonitorBookmark,
  type SourceMonitorExportFormat,
  type SourceMonitorHistoryEntry,
  type SourceMonitorHistorySnapshot,
  type SourceMonitorImportPolicy,
  saveSourceBookmarks,
  toggleFavoriteSourceBookmark,
  undoAssetHistory,
  upsertSourceBookmark,
} from "./sourceMonitorLogStore";
import {
  getSourceMonitorStoreSnapshot,
  sourceMonitorStoreActions,
  useSourceMonitorStore,
} from "./sourceMonitorStore";

export interface SourceMonitorPanelProps {
  readonly studio: StudioStateController;
  readonly compactDual?: boolean;
}

const IMAGE_DURATION_PRESETS_MS = [2000, 4000, 6000, 10000] as const;

export function isPlayableSourceMediaItem(item: MediaPoolItem): boolean {
  return (
    item.kind === "video" ||
    item.kind === "photo" ||
    item.kind === "composite" ||
    item.kind === "audio"
  );
}

function isPlayableBrowserVideoUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith("blob:") || url.startsWith("data:video/");
}

function sourceAssetKindLabel(kind: SourceAssetKind): string {
  if (kind === "audio") return "音声";
  if (kind === "image") return "写真";
  return "動画";
}

let threePointEditInFlight = false;

/**
 * ソースモニターで選択中の IN/OUT 範囲を、タイムラインの現在位置へ
 * 割り込み挿入（Ripple Insert）または上書き配置（Overwrite）として反映する。
 */
export async function executeSourceThreePointEdit(params: {
  readonly studio: StudioStateController;
  readonly mode: ThreePointEditMode;
  readonly sourceState: SourceMonitorState;
  readonly targetTrackId?: string | null;
}): Promise<ApplyThreePointEditResult | null> {
  if (threePointEditInFlight) {
    return null;
  }
  const { studio, mode, sourceState, targetTrackId } = params;
  const timeline = studio.timeline;
  if (!timeline || !sourceState.assetId || sourceState.durationMs <= 0) {
    recoveryStoreActions.pushToast({
      severity: "warning",
      title: "ソース素材が未選択です",
      message: "メディアプールから素材を読み込んでから配置してください",
      autoDismissMs: 2800,
    });
    return null;
  }

  const range = resolveSourceSelectionRange(sourceState);
  if (range.durationMs <= 0) {
    recoveryStoreActions.pushToast({
      severity: "warning",
      title: "有効な選択範囲がありません",
      message: "開始点（IN）と終了点（OUT）を確認してください",
      autoDismissMs: 2800,
    });
    return null;
  }

  const targetTrack = resolveThreePointTargetTrack(
    timeline.tracks,
    sourceState.assetKind,
    targetTrackId ?? studio.selectedTrackId,
  );
  if (!targetTrack) {
    recoveryStoreActions.pushToast({
      severity: "warning",
      title: "配置先トラックが見つかりません",
      message:
        sourceState.assetKind === "audio"
          ? "音声トラックを追加してから配置してください"
          : "映像トラックを追加してから配置してください",
      autoDismissMs: 3200,
    });
    return null;
  }

  const editSource: ThreePointEditSource = {
    assetId: sourceState.assetId,
    assetName: sourceState.assetName,
    assetKind: sourceState.assetKind,
    sourcePath: sourceState.sourcePath,
    inMs: range.startMs,
    outMs: range.endMs,
  };

  threePointEditInFlight = true;
  try {
    let result: ApplyThreePointEditResult | null = null;
    if (studio.applyThreePointEdit) {
      result = await studio.applyThreePointEdit(mode, editSource, {
        trackId: targetTrack.id,
        playheadMs: studio.playheadMs,
      });
    } else {
      // 軽量スタブ環境向けフォールバック: 計画手順を既存のタイムライン操作メソッドへ委譲
      const trackClips = extractThreePointTrackClips(targetTrack.clips);
      if (mode === "insert") {
        const plan = planThreePointInsertEdit({
          existingClips: trackClips,
          playheadMs: studio.playheadMs,
          source: editSource,
        });
        if (plan.split) {
          await studio.splitTimelineClip(targetTrack.id, plan.split.clipId, plan.split.splitAtMs);
        }
        for (const moveOp of plan.downstreamMoves) {
          await studio.moveTimelineClip(
            targetTrack.id,
            moveOp.clipId,
            targetTrack.id,
            moveOp.toStartMs,
          );
        }
        await studio.appendMediaClipsToTimeline([editSource.assetId], "exact", {
          trackId: targetTrack.id,
          startMs: plan.newClip.timelineStartMs,
        });
      } else {
        const plan = planThreePointOverwriteEdit({
          existingClips: trackClips,
          playheadMs: studio.playheadMs,
          source: editSource,
        });
        for (const removeId of plan.removeClipIds) {
          await studio.removeTimelineClip(targetTrack.id, removeId);
        }
        for (const trimOp of plan.trimOperations) {
          await studio.trimTimelineClip(targetTrack.id, trimOp.clipId, {
            startMs: trimOp.startMs,
            durationMs: trimOp.durationMs,
            sourceInMs: trimOp.sourceInMs,
          });
        }
        if (plan.enclosingSplitTrim) {
          await studio.splitTimelineClip(
            targetTrack.id,
            plan.enclosingSplitTrim.clipId,
            plan.enclosingSplitTrim.splitAtMs,
          );
        }
        await studio.appendMediaClipsToTimeline([editSource.assetId], "exact", {
          trackId: targetTrack.id,
          startMs: plan.newClip.timelineStartMs,
        });
      }
      result = {
        timeline,
        trackId: targetTrack.id,
        trackName: formatTrackDisplayName(targetTrack),
        placedClipId: `src_${mode}_${editSource.assetId}`,
        mode,
        startMs: Math.max(0, Math.round(studio.playheadMs)),
        endMs: Math.max(0, Math.round(studio.playheadMs)) + range.durationMs,
        durationMs: range.durationMs,
      };
    }

    if (result) {
      const fps = timeline.fps || 30;
      const modeTitle =
        mode === "insert" ? "割り込み挿入を反映しました" : "上書き配置を反映しました";
      const modeVerb = mode === "insert" ? "割り込み挿入" : "上書き配置";
      const resolvedTrack =
        result.timeline.tracks.find((track) => track.id === result.trackId) ?? targetTrack;
      const displayTrackName = resolvedTrack
        ? formatTrackDisplayName(resolvedTrack)
        : result.trackName;
      recoveryStoreActions.pushToast({
        severity: "success",
        title: modeTitle,
        message: `${displayTrackName} の ${formatTimecode(result.startMs, fps)} へ ${sourceState.assetName}（${formatSourceDurationShort(result.durationMs)}）を${modeVerb}しました`,
        autoDismissMs: 2800,
      });
    }
    return result;
  } catch (err) {
    recoveryStoreActions.pushToast({
      severity: "error",
      title: mode === "insert" ? "割り込み挿入に失敗しました" : "上書き配置に失敗しました",
      message: err instanceof Error ? err.message : "タイムラインへの反映に失敗しました",
      autoDismissMs: 4200,
    });
    return null;
  } finally {
    threePointEditInFlight = false;
  }
}

export function SourceMonitorPanel({ studio, compactDual = false }: SourceMonitorPanelProps) {
  const storeSnapshot = useSourceMonitorStore();
  const { source, sourceFocused } = storeSnapshot;
  const panelRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scrubBarRef = useRef<HTMLDivElement>(null);
  const scrubTargetElRef = useRef<HTMLElement | null>(null);
  const lastScrubMoveEventRef = useRef<Event | null>(null);
  const mountedRef = useRef<boolean>(true);
  const copyReqSeqRef = useRef<number>(0);
  const focusedEscapeCleanupRef = useRef<(() => void) | null>(null);
  const [threePointBusy, setThreePointBusy] = useState<boolean>(false);
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const releaseFocusedEscape = useCallback(() => {
    const cleanup = focusedEscapeCleanupRef.current;
    focusedEscapeCleanupRef.current = null;
    cleanup?.();
  }, []);

  const bindScopedInputEscape = useCallback(
    (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>, onEscape?: () => void) => {
      releaseFocusedEscape();
      const inputEl = event.currentTarget;
      let active = true;
      const unregister = registerModalEscapeHandler(() => {
        if (!active) return;
        active = false;
        focusedEscapeCleanupRef.current = null;
        unregister();
        onEscape?.();
        inputEl?.blur?.();
      });
      focusedEscapeCleanupRef.current = () => {
        if (!active) return;
        active = false;
        unregister();
      };
    },
    [releaseFocusedEscape],
  );

  const scrubControllerRef = useRef<StudioDragSessionController<
    { readonly originMs: number; readonly assetId: string | null },
    { readonly nextMs: number; readonly rect: DOMRect }
  > | null>(null);

  if (!scrubControllerRef.current) {
    scrubControllerRef.current = createStudioDragSessionController({
      hasChanged: (origin, draft) => origin.originMs !== draft.nextMs,
      onCommit: (draft, origin) => {
        scrubTargetElRef.current = null;
        lastScrubMoveEventRef.current = null;
        const latest = getSourceMonitorStoreSnapshot().source;
        if (latest.assetId !== origin.assetId || latest.durationMs <= 0) {
          if (latest.assetId === origin.assetId) {
            sourceMonitorStoreActions.setPlayheadMs(origin.originMs);
          }
          return;
        }
        sourceMonitorStoreActions.setPlayheadMs(draft.nextMs);
      },
      onCancel: (origin) => {
        scrubTargetElRef.current = null;
        lastScrubMoveEventRef.current = null;
        if (getSourceMonitorStoreSnapshot().source.assetId !== origin.assetId) return;
        sourceMonitorStoreActions.setPlayheadMs(origin.originMs);
      },
      onRestore: (origin) => {
        scrubTargetElRef.current = null;
        lastScrubMoveEventRef.current = null;
        if (getSourceMonitorStoreSnapshot().source.assetId !== origin.assetId) return;
        sourceMonitorStoreActions.setPlayheadMs(origin.originMs);
      },
      onWindowPointerMove: (event, session) => {
        if (event === lastScrubMoveEventRef.current) return;
        const latest = getSourceMonitorStoreSnapshot().source;
        if (latest.assetId !== session.origin.assetId || latest.durationMs <= 0) {
          scrubControllerRef.current?.cancel(event.pointerId);
          return;
        }
        const liveEl = scrubTargetElRef.current;
        if (liveEl) {
          const liveRect = liveEl.getBoundingClientRect();
          if (!liveRect || liveRect.width <= 0) return;
          const ratio = Math.max(0, Math.min(1, (event.clientX - liveRect.left) / liveRect.width));
          const nextMs = Math.round(ratio * latest.durationMs);
          scrubControllerRef.current?.update(event.pointerId, { nextMs, rect: liveRect });
          sourceMonitorStoreActions.setPlayheadMs(nextMs);
          return;
        }
        const rect = session.draft.rect;
        if (rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        const nextMs = Math.round(ratio * latest.durationMs);
        scrubControllerRef.current?.update(event.pointerId, { nextMs, rect });
        sourceMonitorStoreActions.setPlayheadMs(nextMs);
      },
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    const controller = scrubControllerRef.current;
    return () => {
      mountedRef.current = false;
      copyReqSeqRef.current += 1;
      releaseFocusedEscape();
      scrubTargetElRef.current = null;
      controller?.dispose();
    };
  }, [releaseFocusedEscape]);

  const prevAssetIdRef = useRef<string | null>(source.assetId);
  const [bookmarks, setBookmarks] = useState<readonly SourceMonitorBookmark[]>(() =>
    loadSourceBookmarks(source.assetId),
  );
  const [bookmarksOpen, setBookmarksOpen] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [bookmarkNameDraft, setBookmarkNameDraft] = useState<string>("");
  const [bookmarkNoteDraft, setBookmarkNoteDraft] = useState<string>("");
  const [bookmarkSearch, setBookmarkSearch] = useState<string>("");
  const [exportFormat, setExportFormat] = useState<SourceMonitorExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<SourceMonitorImportPolicy>("rename");
  const [shareText, setShareText] = useState<string>("");
  const [logFeedback, setLogFeedback] = useState<{
    readonly tone: "ok" | "warn" | "error";
    readonly text: string;
  } | null>(null);
  const assetHistoryMapRef = useRef<Map<string, SourceMonitorHistoryEntry>>(new Map());
  const [historyCounts, setHistoryCounts] = useState<{ past: number; future: number }>({
    past: 0,
    future: 0,
  });

  useEffect(() => {
    if (prevAssetIdRef.current !== source.assetId) {
      prevAssetIdRef.current = source.assetId;
      copyReqSeqRef.current += 1;
      releaseFocusedEscape();
      scrubTargetElRef.current = null;
      scrubControllerRef.current?.dispose();
      setBookmarks(loadSourceBookmarks(source.assetId));
      const entry = source.assetId ? assetHistoryMapRef.current.get(source.assetId) : undefined;
      setHistoryCounts({ past: entry?.past.length ?? 0, future: entry?.future.length ?? 0 });
      setBookmarkNameDraft("");
      setBookmarkNoteDraft("");
      setBookmarkSearch("");
      setShareText("");
      setLogFeedback(null);
      if (!source.assetId) {
        setBookmarksOpen(false);
        setShareOpen(false);
      }
    }
  }, [releaseFocusedEscape, source.assetId]);

  useEffect(() => {
    if (source.durationMs <= 0) {
      releaseFocusedEscape();
      scrubControllerRef.current?.cancel();
      scrubTargetElRef.current = null;
      lastScrubMoveEventRef.current = null;
      setBookmarksOpen(false);
      setShareOpen(false);
    }
  }, [releaseFocusedEscape, source.durationMs]);

  const filteredBookmarks = useMemo(
    () => filterSourceBookmarks(bookmarks, bookmarkSearch),
    [bookmarks, bookmarkSearch],
  );

  const captureHistorySnapshot = useCallback(
    (): SourceMonitorHistorySnapshot => ({
      inMs: sourceRef.current.inMs,
      outMs: sourceRef.current.outMs,
      bookmarks,
    }),
    [bookmarks],
  );

  const applyHistorySnapshot = useCallback(
    (assetId: string, snap: SourceMonitorHistorySnapshot) => {
      sourceMonitorStoreActions.clearInOut();
      if (snap.inMs !== null) {
        sourceMonitorStoreActions.markIn(snap.inMs);
      }
      if (snap.outMs !== null) {
        sourceMonitorStoreActions.markOut(snap.outMs);
      }
      if (snap.inMs !== null) {
        sourceMonitorStoreActions.setPlayheadMs(snap.inMs);
      }
      setBookmarks(snap.bookmarks);
      saveSourceBookmarks(assetId, snap.bookmarks);
    },
    [],
  );

  const recordActionBeforeMutate = useCallback(() => {
    const assetId = sourceRef.current.assetId;
    if (!assetId) return;
    const nextCounts = pushAssetHistory(
      assetHistoryMapRef.current,
      assetId,
      captureHistorySnapshot(),
    );
    setHistoryCounts(nextCounts);
  }, [captureHistorySnapshot]);

  const handleUndoLog = useCallback(() => {
    const assetId = sourceRef.current.assetId;
    if (!assetId) return;
    const res = undoAssetHistory(assetHistoryMapRef.current, assetId, captureHistorySnapshot());
    setHistoryCounts(res.counts);
    if (res.restored) {
      applyHistorySnapshot(assetId, res.restored);
      setLogFeedback({ tone: "ok", text: "1つ前の区間・控え状態へ戻しました。" });
    }
  }, [applyHistorySnapshot, captureHistorySnapshot]);

  const handleRedoLog = useCallback(() => {
    const assetId = sourceRef.current.assetId;
    if (!assetId) return;
    const res = redoAssetHistory(assetHistoryMapRef.current, assetId, captureHistorySnapshot());
    setHistoryCounts(res.counts);
    if (res.restored) {
      applyHistorySnapshot(assetId, res.restored);
      setLogFeedback({ tone: "ok", text: "取り消した区間・控え状態をやり直しました。" });
    }
  }, [applyHistorySnapshot, captureHistorySnapshot]);

  const buildFormattedExport = useCallback(
    (format: SourceMonitorExportFormat, targetBookmarks: readonly SourceMonitorBookmark[]) => {
      const name = sourceRef.current.assetName || "素材";
      const currentFps = studio.timeline?.fps ?? 30;
      if (format === "markdown")
        return exportSourceMonitorLogMarkdown(name, targetBookmarks, currentFps);
      if (format === "csv") return exportSourceMonitorLogCsv(name, targetBookmarks, currentFps);
      return exportSourceMonitorLogJson(name, targetBookmarks);
    },
    [studio.timeline?.fps],
  );

  const handleSaveBookmark = () => {
    const assetId = source.assetId;
    if (!assetId || source.durationMs <= 0) return;
    const range = resolveSourceSelectionRange(source);
    const res = upsertSourceBookmark(bookmarks, {
      name: bookmarkNameDraft,
      note: bookmarkNoteDraft,
      inMs: range.startMs,
      outMs: range.endMs,
      durationMs: source.durationMs,
    });
    if (!res.ok) {
      setLogFeedback({ tone: "warn", text: res.message });
      return;
    }
    recordActionBeforeMutate();
    setBookmarks(res.bookmarks);
    saveSourceBookmarks(assetId, res.bookmarks);
    setBookmarkNameDraft("");
    setBookmarkNoteDraft("");
    setLogFeedback({
      tone: "ok",
      text: res.updated
        ? `見どころ区間「${res.bookmark.name}」を更新しました。`
        : `見どころ区間「${res.bookmark.name}」を保存しました。`,
    });
  };

  const handleApplyBookmark = (bookmark: SourceMonitorBookmark) => {
    const assetId = source.assetId;
    if (!assetId) return;
    recordActionBeforeMutate();
    const clampedIn = Math.max(0, Math.min(source.durationMs, bookmark.inMs));
    const clampedOut = Math.max(clampedIn, Math.min(source.durationMs, bookmark.outMs));
    sourceMonitorStoreActions.clearInOut();
    sourceMonitorStoreActions.markIn(clampedIn);
    sourceMonitorStoreActions.markOut(clampedOut);
    sourceMonitorStoreActions.setPlayheadMs(clampedIn);
    setLogFeedback({
      tone: "ok",
      text: `「${bookmark.name}」（${formatSourceDurationShort(clampedOut - clampedIn)}）を呼び出しました。`,
    });
  };

  const handleToggleFavoriteBookmark = (name: string) => {
    const assetId = source.assetId;
    if (!assetId) return;
    const next = toggleFavoriteSourceBookmark(bookmarks, name);
    setBookmarks(next);
    saveSourceBookmarks(assetId, next);
  };

  const handleDeleteBookmark = (name: string) => {
    const assetId = source.assetId;
    if (!assetId) return;
    if (!bookmarks.some((b) => b.name === name)) return;
    recordActionBeforeMutate();
    const res = deleteSourceBookmark(bookmarks, name);
    if (!res.deleted) return;
    setBookmarks(res.bookmarks);
    saveSourceBookmarks(assetId, res.bookmarks);
    setLogFeedback({ tone: "ok", text: `見どころ区間「${name}」を削除しました。` });
  };

  const handleExportLog = (fmt: SourceMonitorExportFormat = exportFormat) => {
    const res = buildFormattedExport(fmt, bookmarks);
    if (!res.ok) {
      setLogFeedback({ tone: "warn", text: res.message });
      return;
    }
    setShareText(res.text);
    const label = fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV（BOM・数式防御）" : "JSON";
    setLogFeedback({
      tone: "ok",
      text: `${res.count} 件を ${label} 形式で書き出しました（内部IDなし）。`,
    });
  };

  const handleCopyShareText = async () => {
    const res = buildFormattedExport(exportFormat, bookmarks);
    const text = shareText.trim() || (res.ok ? res.text : "");
    if (!text) {
      setLogFeedback({ tone: "warn", text: res.ok ? "コピーする内容がありません。" : res.message });
      return;
    }
    if (!shareText.trim() && res.ok) setShareText(res.text);
    const reqId = copyReqSeqRef.current + 1;
    copyReqSeqRef.current = reqId;
    const targetAssetId = sourceRef.current.assetId;
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setLogFeedback({
        tone: "error",
        text: "この環境ではクリップボードコピーを利用できません。下の入力欄から手動でコピーしてください。",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      if (
        !mountedRef.current ||
        copyReqSeqRef.current !== reqId ||
        sourceRef.current.assetId !== targetAssetId
      ) {
        return;
      }
      setLogFeedback({ tone: "ok", text: "共有テキストをクリップボードへコピーしました。" });
    } catch {
      if (
        !mountedRef.current ||
        copyReqSeqRef.current !== reqId ||
        sourceRef.current.assetId !== targetAssetId
      ) {
        return;
      }
      setLogFeedback({
        tone: "error",
        text: "クリップボードへのコピーに失敗しました。下の入力欄から手動でコピーしてください。",
      });
    }
  };

  const handleImportLog = () => {
    const assetId = source.assetId;
    if (!assetId || source.durationMs <= 0) {
      setLogFeedback({ tone: "warn", text: "先に素材を読み込んでから取り込んでください。" });
      return;
    }
    const res = importSourceMonitorLogPack(shareText, bookmarks, source.durationMs, importPolicy);
    if (!res.ok) {
      setLogFeedback({ tone: "error", text: res.message });
      return;
    }
    const s = res.summary;
    if (s.added > 0 || s.overwritten > 0) {
      recordActionBeforeMutate();
      setBookmarks(res.bookmarks);
      saveSourceBookmarks(assetId, res.bookmarks);
    }
    const parts = [`追加 ${s.added}件`, `上書き ${s.overwritten}件`, `スキップ ${s.skipped}件`];
    if (s.renamed > 0) parts.push(`別名 ${s.renamed}件`);
    if (s.normalized > 0) parts.push(`補正 ${s.normalized}箇所`);
    if (s.invalid > 0) parts.push(`無効 ${s.invalid}件`);
    setLogFeedback({
      tone: s.invalid > 0 || s.normalized > 0 ? "warn" : "ok",
      text: `取り込み完了: ${parts.join("・")}`,
    });
  };

  const fps = studio.timeline?.fps ?? 30;

  const playableMediaItems = useMemo(
    () => studio.mediaPool.filter(isPlayableSourceMediaItem),
    [studio.mediaPool],
  );

  const loadedMediaItem = useMemo(() => {
    if (!source.assetId) return null;
    return (
      playableMediaItems.find((item) => item.id === source.assetId) ??
      playableMediaItems.find((item) => item.sourcePath === source.sourcePath) ??
      null
    );
  }, [playableMediaItems, source.assetId, source.sourcePath]);

  const loadedRawAsset = useMemo(() => {
    if (!source.assetId) return null;
    return (
      studio.mediaAssets.find((asset) => asset.id === source.assetId) ??
      studio.mediaAssets.find((asset) => asset.path === source.sourcePath) ??
      null
    );
  }, [source.assetId, source.sourcePath, studio.mediaAssets]);

  const selectionRange = useMemo(() => resolveSourceSelectionRange(source), [source]);

  const targetTrack = useMemo(() => {
    if (!studio.timeline) return null;
    return resolveThreePointTargetTrack(
      studio.timeline.tracks,
      source.assetKind,
      studio.selectedTrackId,
    );
  }, [source.assetKind, studio.selectedTrackId, studio.timeline]);

  const hasLoadedAsset = Boolean(source.assetId && source.durationMs > 0);
  const hasExplicitRange = source.inMs !== null || source.outMs !== null;

  const playableVideoUrl = useMemo(() => {
    if (source.assetKind !== "video") return null;
    if (isPlayableBrowserVideoUrl(loadedMediaItem?.previewDataUrl)) {
      return loadedMediaItem?.previewDataUrl ?? null;
    }
    return null;
  }, [loadedMediaItem?.previewDataUrl, source.assetKind]);

  const posterOrImageUrl = useMemo(() => {
    const isAllowedUrl = (url: string | undefined): url is string =>
      Boolean(url && (studio.clientMode === "tauri" || !/^shitateya-media:/i.test(url.trim())));
    if (
      isAllowedUrl(loadedMediaItem?.previewDataUrl) &&
      !isPlayableBrowserVideoUrl(loadedMediaItem.previewDataUrl)
    ) {
      return loadedMediaItem.previewDataUrl;
    }
    if (studio.clientMode === "tauri" && loadedMediaItem?.thumbnailUri) {
      return loadedMediaItem.thumbnailUri;
    }
    const thumbByPath = source.sourcePath
      ? studio.mediaThumbUrls.get(source.sourcePath)
      : undefined;
    if (isAllowedUrl(thumbByPath)) return thumbByPath;
    const thumbById = source.assetId ? studio.mediaThumbUrls.get(source.assetId) : undefined;
    if (isAllowedUrl(thumbById)) return thumbById;
    const loadedImgSrc = source.sourcePath
      ? studio.loadedImages.get(source.sourcePath)?.src
      : undefined;
    return isAllowedUrl(loadedImgSrc) ? loadedImgSrc : null;
  }, [
    loadedMediaItem?.previewDataUrl,
    loadedMediaItem?.thumbnailUri,
    source.assetId,
    source.sourcePath,
    studio.clientMode,
    studio.loadedImages,
    studio.mediaThumbUrls,
  ]);

  const waveformBars = useMemo(() => {
    if (source.assetKind !== "audio" || !hasLoadedAsset) return [];
    const peaks = loadedMediaItem?.waveformPeaks ?? loadedRawAsset?.waveformPeaks;
    if (peaks && peaks.length > 0) {
      const targetCount = 64;
      const step = Math.max(1, peaks.length / targetCount);
      const sampled: { id: string; amp: number }[] = [];
      for (let i = 0; i < targetCount; i += 1) {
        const idx = Math.min(peaks.length - 1, Math.floor(i * step));
        sampled.push({
          id: `${source.assetId}-wf-${i}`,
          amp: Math.max(0.12, Math.min(1, peaks[idx] ?? 0.2)),
        });
      }
      return sampled;
    }
    return buildDeterministicWaveform(source.assetName || source.assetId || "audio", 64).map(
      (bar) => ({
        id: bar.id,
        amp: bar.amp,
      }),
    );
  }, [
    hasLoadedAsset,
    loadedMediaItem?.waveformPeaks,
    loadedRawAsset?.waveformPeaks,
    source.assetId,
    source.assetKind,
    source.assetName,
  ]);

  // Real-time source monitor playback clock (independent from Program Monitor timeline clock)
  useEffect(() => {
    if (!source.isPlaying || !source.assetId || source.durationMs <= 0) {
      return;
    }
    if (typeof requestAnimationFrame === "undefined") {
      return;
    }

    let frameId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const deltaMs = Math.max(0, Math.min(120, now - lastTs));
      lastTs = now;
      const latest = sourceRef.current;
      if (!latest.isPlaying || !latest.assetId || latest.durationMs <= 0) {
        return;
      }
      const stepped = advanceSourceMonitorPlayhead(latest, deltaMs, {
        rangeOnly: latest.rangePlaybackActive,
      });
      sourceMonitorStoreActions.setPlayheadMs(stepped.nextMs);
      if (stepped.shouldStop) {
        sourceMonitorStoreActions.setPlaying(false);
        return;
      }
      frameId = requestAnimationFrame(tick);
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [source.assetId, source.durationMs, source.isPlaying]);

  // Sync optional real <video> element to source playhead when playing real browser blob video
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !playableVideoUrl) return;
    const targetSec = source.playheadMs / 1000;
    if (Math.abs(videoEl.currentTime - targetSec) > 0.18) {
      try {
        videoEl.currentTime = targetSec;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    if (source.isPlaying && videoEl.paused) {
      void videoEl.play().catch(() => {
        // Ignore autoplay restrictions in headless/non-interactive contexts
      });
    } else if (!source.isPlaying && !videoEl.paused) {
      videoEl.pause();
    }
  }, [playableVideoUrl, source.isPlaying, source.playheadMs]);

  // Focus source monitor pane when user interacts anywhere inside it (keeps dual-view I/O & Space crisp)
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!isPrimaryPointerEvent(event)) return;
      sourceMonitorStoreActions.setSourceFocused(true);
    };
    el.addEventListener("pointerdown", onPointerDown, true);
    return () => el.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  const handleLoadMediaItem = useCallback((item: MediaPoolItem) => {
    sourceMonitorStoreActions.loadAsset({
      assetId: item.id,
      assetName: item.name,
      kind: mapMediaKindToSourceAssetKind(item.kind),
      sourcePath: item.sourcePath,
      durationMs: item.durationMs,
    });
  }, []);

  const computeScrubMsFromClientX = useCallback((clientX: number, rect: DOMRect): number | null => {
    const latest = sourceRef.current;
    if (!latest.assetId || latest.durationMs <= 0 || rect.width <= 0) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * latest.durationMs);
  }, []);

  const handleScrubPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!hasLoadedAsset || !isPrimaryPointerEvent(event)) return;
      const controller = scrubControllerRef.current;
      if (!controller) return;
      const targetEl = event.currentTarget;
      const rect = targetEl.getBoundingClientRect();
      const nextMs = computeScrubMsFromClientX(event.clientX, rect);
      if (nextMs === null) return;
      const latest = sourceRef.current;
      sourceMonitorStoreActions.setSourceFocused(true);
      scrubTargetElRef.current = targetEl;
      const started = controller.begin({
        pointerId: event.pointerId,
        button: event.button,
        origin: { originMs: latest.playheadMs, assetId: latest.assetId },
        initialDraft: { nextMs, rect },
        target: targetEl,
      });
      if (started) {
        sourceMonitorStoreActions.setPlayheadMs(nextMs);
      } else {
        scrubTargetElRef.current = null;
      }
    },
    [computeScrubMsFromClientX, hasLoadedAsset],
  );

  const handleScrubPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const controller = scrubControllerRef.current;
      const active = controller?.getActive();
      if (!controller || !active || active.pointerId !== event.pointerId) return;
      const latest = getSourceMonitorStoreSnapshot().source;
      if (latest.assetId !== active.origin.assetId) {
        scrubTargetElRef.current = null;
        lastScrubMoveEventRef.current = null;
        controller.dispose();
        return;
      }
      if (latest.durationMs <= 0) {
        lastScrubMoveEventRef.current = event.nativeEvent;
        controller.cancel(event.pointerId);
        return;
      }
      lastScrubMoveEventRef.current = event.nativeEvent;
      const liveEl = scrubTargetElRef.current;
      if (liveEl) {
        const liveRect = liveEl.getBoundingClientRect();
        if (!liveRect || liveRect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (event.clientX - liveRect.left) / liveRect.width));
        const nextMs = Math.round(ratio * latest.durationMs);
        controller.update(event.pointerId, { nextMs, rect: liveRect });
        sourceMonitorStoreActions.setPlayheadMs(nextMs);
        return;
      }
      const rect = active.draft.rect;
      const nextMs = computeScrubMsFromClientX(event.clientX, rect);
      if (nextMs === null) return;
      controller.update(event.pointerId, { nextMs, rect });
      sourceMonitorStoreActions.setPlayheadMs(nextMs);
    },
    [computeScrubMsFromClientX],
  );

  const handleScrubPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    scrubControllerRef.current?.commit(event.pointerId);
  }, []);

  const handleScrubPointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    scrubControllerRef.current?.cancel(event.pointerId);
  }, []);

  const handleScrubLostPointerCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    scrubControllerRef.current?.cancel(event.pointerId);
  }, []);

  const handleScrubKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!hasLoadedAsset || isImeComposingStudioKey(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (scrubControllerRef.current?.isActive()) return;
      const latest = getSourceMonitorStoreSnapshot().source;
      if (!latest.assetId || latest.durationMs <= 0) return;
      const frameStepMs = Math.max(1, Math.round(1000 / Math.max(1, fps)));
      const stepMs = event.shiftKey ? 1000 : frameStepMs;
      let nextMs: number | null = null;
      if (event.key === "ArrowLeft") {
        nextMs = Math.max(0, latest.playheadMs - stepMs);
      } else if (event.key === "ArrowRight") {
        nextMs = Math.min(latest.durationMs, latest.playheadMs + stepMs);
      } else if (event.key === "Home") {
        nextMs = 0;
      } else if (event.key === "End") {
        nextMs = latest.durationMs;
      } else {
        return;
      }
      event.preventDefault();
      if (nextMs !== latest.playheadMs) {
        sourceMonitorStoreActions.setPlayheadMs(nextMs);
      }
    },
    [fps, hasLoadedAsset],
  );

  const handleThreePointEdit = useCallback(
    (mode: ThreePointEditMode) => {
      if (threePointEditInFlight) return;
      setThreePointBusy(true);
      void executeSourceThreePointEdit({
        studio,
        mode,
        sourceState: sourceRef.current,
        targetTrackId: targetTrack?.id ?? studio.selectedTrackId,
      }).finally(() => {
        if (mountedRef.current) setThreePointBusy(false);
      });
    },
    [studio, targetTrack?.id],
  );

  const safeDuration = Math.max(1, source.durationMs);
  const inPct = hasLoadedAsset ? (selectionRange.startMs / safeDuration) * 100 : 0;
  const outPct = hasLoadedAsset ? (selectionRange.endMs / safeDuration) * 100 : 100;
  const playheadPct = hasLoadedAsset ? (source.playheadMs / safeDuration) * 100 : 0;

  return (
    <div
      ref={panelRef}
      data-testid="source-monitor-panel"
      data-source-asset-id={source.assetId ?? ""}
      data-source-focused={sourceFocused ? "true" : "false"}
      data-source-playing={source.isPlaying ? "true" : "false"}
      className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] ${
        sourceFocused && compactDual ? "ring-1 ring-inset ring-[var(--tone-cyan-border)]" : ""
      }`}
    >
      {/* Compact Source Header Strip (24px) */}
      <div className="flex h-[24px] shrink-0 items-center justify-between gap-1 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 text-[10px]">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-cyan-border)]"
          />
          <span className="shrink-0 whitespace-nowrap font-semibold text-[var(--tone-cyan-fg)]">
            ソース
          </span>
          {hasLoadedAsset && (
            <span
              data-testid="source-asset-kind-badge"
              className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 py-[0.5px] text-[10px] font-medium text-[var(--tone-cyan-fg)]"
            >
              {sourceAssetKindLabel(source.assetKind)}
            </span>
          )}
          <select
            data-testid="source-monitor-asset-select"
            aria-label="ソース素材を選択"
            value={source.assetId ?? ""}
            onChange={(event) => {
              const selectedId = event.target.value;
              const match = playableMediaItems.find((item) => item.id === selectedId);
              if (match) {
                handleLoadMediaItem(match);
              }
            }}
            className={`h-[19px] min-w-[56px] flex-1 truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--tone-cyan-border)] ${
              compactDual ? "max-w-[116px]" : "max-w-[160px] xl:max-w-[200px]"
            }`}
          >
            {!hasLoadedAsset && <option value="">素材を選択...</option>}
            {hasLoadedAsset && !playableMediaItems.some((item) => item.id === source.assetId) && (
              <option value={source.assetId ?? ""}>{source.assetName}</option>
            )}
            {playableMediaItems.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasLoadedAsset && source.assetKind === "image" && (
            <fieldset
              data-testid="source-image-duration-presets"
              aria-label="静止画の配置尺プリセット"
              className="m-0 inline-flex shrink-0 items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0"
            >
              {IMAGE_DURATION_PRESETS_MS.map((presetMs, idx) => {
                const active = source.durationMs === presetMs;
                const seconds = presetMs / 1000;
                return (
                  <button
                    key={presetMs}
                    type="button"
                    data-source-duration-sec={seconds}
                    aria-pressed={active}
                    onClick={() => sourceMonitorStoreActions.setSourceDurationMs(presetMs)}
                    title={`静止画のソース尺を ${seconds} 秒へ設定`}
                    className={`h-[18px] shrink-0 whitespace-nowrap font-timecode text-[10px] transition-colors ${
                      compactDual ? "px-1" : "px-1.5"
                    } ${idx > 0 ? "border-l border-[var(--border-subtle)]" : ""} ${
                      active
                        ? "bg-[var(--tone-cyan-bg)] font-semibold text-[var(--tone-cyan-fg)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {seconds}秒
                  </button>
                );
              })}
            </fieldset>
          )}
          {targetTrack && (
            <span
              data-testid="source-target-track-badge"
              title={`3点編集の配置先トラック: ${formatTrackDisplayName(targetTrack)}`}
              className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
            >
              配置先 {formatTrackDisplayName(targetTrack, true)}
            </span>
          )}
        </div>
      </div>

      {/* Source Viewport Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2">
        {!hasLoadedAsset ? (
          <div
            data-testid="source-monitor-empty"
            className="flex max-w-[340px] flex-col items-center justify-center gap-2 rounded-[4px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-4 text-center"
          >
            <Film className="h-6 w-6 text-[var(--tone-cyan-fg)]" strokeWidth={1.5} />
            <p className="text-[11px] font-medium text-[var(--text-primary)]">
              ソース素材が未選択です
            </p>
            <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
              メディアプールの素材をダブルクリック、またはソース確認ボタンから読み込むと IN/OUT
              指定と 3点編集が使えます。
            </p>
            {playableMediaItems.length > 0 && (
              <div className="mt-1 flex flex-wrap items-center justify-center gap-1">
                {playableMediaItems.slice(0, 3).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`source-quick-load-${item.id}`}
                    onClick={() => handleLoadMediaItem(item)}
                    className="inline-flex max-w-[140px] items-center gap-1 truncate whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)]"
                  >
                    <Play className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate">{item.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : source.assetKind === "audio" ? (
          <div
            data-testid="source-monitor-audio-stage"
            onPointerDown={handleScrubPointerDown}
            onPointerMove={handleScrubPointerMove}
            onPointerUp={handleScrubPointerUp}
            onPointerCancel={handleScrubPointerCancel}
            onLostPointerCapture={handleScrubLostPointerCapture}
            className="relative flex h-full max-h-[220px] w-full cursor-ew-resize touch-none flex-col justify-between overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[#0d1414] p-2.5 select-none"
          >
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <div className="flex min-w-0 items-center gap-1.5 text-[#86efac]">
                <Music className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate font-medium">{source.assetName}</span>
              </div>
              <span className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--canvas-hud-muted)]">
                総尺 {formatSourceDurationShort(source.durationMs)}
              </span>
            </div>

            <div className="relative my-2 flex min-h-0 flex-1 items-center gap-[2px] overflow-hidden rounded-[2px] bg-[#090e0f] px-1.5 py-2">
              {/* Highlighted IN..OUT Range on Waveform */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 border-x-2 border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-border)]/20"
                style={{
                  left: `${inPct.toFixed(2)}%`,
                  width: `${Math.max(0.5, outPct - inPct).toFixed(2)}%`,
                }}
              />
              {waveformBars.map((bar) => (
                <span
                  key={bar.id}
                  style={{ height: `${Math.max(12, Math.round(bar.amp * 100))}%` }}
                  className="z-[1] flex-1 rounded-[1px] bg-[#59bf8f]/85"
                />
              ))}
              {/* Live Playhead Cursor */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 z-[2] w-[2px] bg-[var(--tone-amber-border)]"
                style={{ left: `${playheadPct.toFixed(2)}%` }}
              />
            </div>

            <div className="flex items-center justify-between font-timecode text-[10px] text-[var(--canvas-hud-muted)]">
              <span>IN {formatTimecode(selectionRange.startMs, fps)}</span>
              <span>OUT {formatTimecode(selectionRange.endMs, fps)}</span>
            </div>
          </div>
        ) : (
          <div
            data-testid={
              source.assetKind === "image"
                ? "source-monitor-image-stage"
                : "source-monitor-video-stage"
            }
            className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden border border-[var(--border-default)] bg-[#0c0e12] shadow-md"
            style={{
              aspectRatio: "16 / 9",
              width: "100%",
              height: "auto",
            }}
          >
            {playableVideoUrl ? (
              <video
                ref={videoRef}
                src={playableVideoUrl}
                playsInline
                preload="metadata"
                className="block h-full w-full object-contain"
              >
                <track kind="captions" label="ソース素材" />
              </video>
            ) : posterOrImageUrl ? (
              <img
                src={posterOrImageUrl}
                alt={source.assetName}
                className="block h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-[#17212e] via-[#11161f] to-[#0c0e12] px-4 text-center">
                {source.assetKind === "image" ? (
                  <ImageIcon className="h-7 w-7 text-[#c4a7ff]/80" strokeWidth={1.5} />
                ) : (
                  <Film className="h-7 w-7 text-[var(--canvas-hud-muted)]" strokeWidth={1.5} />
                )}
                <span className="max-w-full truncate text-[12px] font-semibold text-[var(--canvas-hud-fg)]">
                  {source.assetName}
                </span>
                <span className="font-timecode text-[10px] text-[var(--canvas-hud-muted)]">
                  {formatTimecode(source.playheadMs, fps)} /{" "}
                  {formatTimecode(source.durationMs, fps)}
                </span>
                {loadedMediaItem?.resolution && (
                  <span className="text-[10px] text-[var(--canvas-hud-muted)]">
                    {loadedMediaItem.resolution}
                  </span>
                )}
              </div>
            )}

            {/* Top-left Source Overlay Pill */}
            <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1">
              <span
                data-testid="source-overlay-badge"
                className="rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--canvas-hud-fg)]"
              >
                ソース
              </span>
              {source.rangePlaybackActive && source.isPlaying && (
                <span
                  data-testid="source-range-playing-badge"
                  className="rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[#fde68a]"
                >
                  範囲再生中
                </span>
              )}
            </div>

            {/* Bottom-right Live Selection Badge */}
            {hasExplicitRange && (
              <div className="pointer-events-none absolute bottom-2 right-2 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 font-timecode text-[10px] text-[var(--canvas-hud-fg)]">
                IN {formatSourceDurationShort(selectionRange.startMs)} – OUT{" "}
                {formatSourceDurationShort(selectionRange.endMs)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Source Scrub Bar + Live Timecode & Selection Duration */}
      <div
        data-testid="source-monitor-scrub-row"
        className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
      >
        <div
          ref={scrubBarRef}
          data-testid="source-monitor-scrub-bar"
          role="slider"
          tabIndex={0}
          aria-label="ソース再生位置シークバー"
          aria-valuemin={0}
          aria-valuemax={source.durationMs}
          aria-valuenow={source.playheadMs}
          onPointerDown={handleScrubPointerDown}
          onPointerMove={handleScrubPointerMove}
          onPointerUp={handleScrubPointerUp}
          onPointerCancel={handleScrubPointerCancel}
          onLostPointerCapture={handleScrubLostPointerCapture}
          onKeyDown={handleScrubKeyDown}
          className="relative flex h-[16px] min-w-0 flex-1 cursor-ew-resize touch-none items-center select-none"
        >
          <div className="relative h-[6px] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            {hasLoadedAsset && (
              <div
                data-testid="source-monitor-range-highlight"
                data-in-ms={String(selectionRange.startMs)}
                data-out-ms={String(selectionRange.endMs)}
                className={`absolute inset-y-0 ${
                  hasExplicitRange
                    ? "border-x-2 border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)]"
                    : "bg-[var(--tone-cyan-border)]/25"
                }`}
                style={{
                  left: `${inPct.toFixed(2)}%`,
                  width: `${Math.max(0.8, outPct - inPct).toFixed(2)}%`,
                }}
              />
            )}
          </div>
          {hasLoadedAsset && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0.5 bottom-0.5 w-[2px] -translate-x-1/2 rounded-full bg-[var(--tone-amber-fg)]"
              style={{ left: `${playheadPct.toFixed(2)}%` }}
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 font-timecode text-[10px]">
          <span
            data-testid="source-monitor-timecode"
            className="whitespace-nowrap font-semibold text-[var(--text-primary)]"
          >
            {formatTimecode(source.playheadMs, fps)}
          </span>
          <span
            data-testid="source-monitor-selection-duration"
            className="whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--tone-cyan-fg)]"
          >
            選択尺 {formatSourceDurationShort(selectionRange.durationMs)}
          </span>
        </div>
      </div>

      {/* Compact Source Transport & IN/OUT Marking Row */}
      <div
        data-testid="source-monitor-transport-row"
        className="flex shrink-0 items-center justify-between gap-1 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1"
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="source-play-toggle"
            disabled={!hasLoadedAsset}
            onClick={() => sourceMonitorStoreActions.togglePlaying()}
            title="ソースを再生 / 一時停止"
            aria-label={source.isPlaying ? "ソースを一時停止" : "ソースを再生"}
            className={`inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              source.isPlaying
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {source.isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          </button>

          <button
            type="button"
            data-testid="source-range-play-button"
            disabled={!hasLoadedAsset}
            onClick={() => sourceMonitorStoreActions.playSelectionRange()}
            title="IN 点から OUT 点までの選択範囲だけを再生"
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              compactDual ? "px-1" : "px-1.5"
            } ${
              source.isPlaying && source.rangePlaybackActive
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] font-semibold text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {!compactDual && <Play className="h-2.5 w-2.5 shrink-0" />}
            <span>範囲再生</span>
          </button>

          <button
            type="button"
            data-testid="source-loop-toggle"
            disabled={!hasLoadedAsset}
            aria-pressed={source.loopRange}
            onClick={() => sourceMonitorStoreActions.toggleLoopRange()}
            title="範囲ループ再生の切替"
            aria-label="範囲ループ再生"
            className={`inline-flex h-[24px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              source.loopRange
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Repeat className="h-3 w-3" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="source-mark-in-button"
            disabled={!hasLoadedAsset}
            onClick={() => {
              recordActionBeforeMutate();
              sourceMonitorStoreActions.markIn();
            }}
            title="現在位置を開始点（IN）に設定 (I)"
            className={`inline-flex h-[24px] shrink-0 items-center whitespace-nowrap rounded-[2px] border text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              compactDual ? "px-1" : "px-1.5"
            } ${
              source.inMs !== null
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] font-semibold text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            IN設定 (I)
          </button>

          <button
            type="button"
            data-testid="source-mark-out-button"
            disabled={!hasLoadedAsset}
            onClick={() => {
              recordActionBeforeMutate();
              sourceMonitorStoreActions.markOut();
            }}
            title="現在位置を終了点（OUT）に設定 (O)"
            className={`inline-flex h-[24px] shrink-0 items-center whitespace-nowrap rounded-[2px] border text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              compactDual ? "px-1" : "px-1.5"
            } ${
              source.outMs !== null
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] font-semibold text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            OUT設定 (O)
          </button>

          <button
            type="button"
            data-testid="source-clear-inout-button"
            disabled={!hasLoadedAsset || !hasExplicitRange}
            onClick={() => {
              recordActionBeforeMutate();
              sourceMonitorStoreActions.clearInOut();
            }}
            title="IN / OUT の範囲指定を解除"
            className={`inline-flex h-[24px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              compactDual ? "px-1" : "px-1.5"
            }`}
          >
            {!compactDual && <RotateCcw className="h-2.5 w-2.5 shrink-0" />}
            <span>範囲解除</span>
          </button>
        </div>
      </div>

      {/* Primary Three-Point Edit Action Bar (Ripple Insert F9 & Overwrite F10) */}
      <div
        data-testid="source-monitor-edit-row"
        className="flex shrink-0 items-center justify-between gap-1.5 overflow-x-auto border-t border-[var(--border-default)] bg-[var(--bg-subbar)] px-2 py-1"
      >
        {!compactDual && (
          <div className="flex min-w-0 items-center gap-1.5 truncate font-timecode text-[10px] text-[var(--text-muted)]">
            <span className="whitespace-nowrap">
              IN {formatTimecode(selectionRange.startMs, fps)}
            </span>
            <span>→</span>
            <span className="whitespace-nowrap">
              OUT {formatTimecode(selectionRange.endMs, fps)}
            </span>
          </div>
        )}

        <div
          className={`flex shrink-0 items-center gap-1.5 ${compactDual ? "w-full justify-end" : ""}`}
        >
          <button
            type="button"
            data-testid="source-three-point-insert-button"
            disabled={!hasLoadedAsset || !targetTrack || threePointBusy}
            onClick={() => handleThreePointEdit("insert")}
            title="現在の再生ヘッド位置へ割り込み挿入（既存クリップを後ろへずらして差し込む · F9）"
            className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 text-[10px] font-semibold text-[var(--tone-cyan-fg)] transition-colors hover:bg-[var(--tone-cyan-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Scissors className="h-3 w-3 shrink-0" />
            <span>割り込み挿入 (F9)</span>
          </button>

          <button
            type="button"
            data-testid="source-three-point-overwrite-button"
            disabled={!hasLoadedAsset || !targetTrack || threePointBusy}
            onClick={() => handleThreePointEdit("overwrite")}
            title="現在の再生ヘッド位置へ上書き配置（後続クリップをずらさず区間を置き換える · F10）"
            className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/30 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ArrowDownToLine className="h-3 w-3 shrink-0" />
            <span>上書き配置 (F10)</span>
          </button>
        </div>
      </div>

      {/* Logging Bar: Dedicated Undo/Redo + Bookmarks + 3-Format Share */}
      <div
        data-testid="source-log-bar"
        className="flex shrink-0 flex-col gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="source-undo-btn"
              disabled={!hasLoadedAsset || historyCounts.past === 0}
              onClick={handleUndoLog}
              title="この素材の直前の区間・控え操作を戻す"
              className="inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              戻す
            </button>
            <button
              type="button"
              data-testid="source-redo-btn"
              disabled={!hasLoadedAsset || historyCounts.future === 0}
              onClick={handleRedoLog}
              title="この素材の取り消した区間・控え操作をやり直す"
              className="inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              やり直す
            </button>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="source-bookmarks-toggle"
              aria-expanded={bookmarksOpen}
              disabled={!hasLoadedAsset}
              onClick={() => setBookmarksOpen((prev) => !prev)}
              className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                bookmarksOpen
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              区間控え ({bookmarks.length})
            </button>
            <button
              type="button"
              data-testid="source-log-share-toggle"
              aria-expanded={shareOpen}
              disabled={!hasLoadedAsset}
              onClick={() => {
                const nextOpen = !shareOpen;
                setShareOpen(nextOpen);
                if (nextOpen && !shareText.trim() && bookmarks.length > 0) {
                  const res = buildFormattedExport(exportFormat, bookmarks);
                  if (res.ok) setShareText(res.text);
                }
              }}
              className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                shareOpen
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Share2 className="h-2.5 w-2.5 shrink-0" />
              ロギング共有
            </button>
          </div>
        </div>

        {bookmarksOpen ? (
          <div
            data-testid="source-bookmarks-drawer"
            className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
          >
            <div className="flex flex-wrap items-center gap-1">
              <input
                type="text"
                data-testid="source-bookmark-name-input"
                disabled={!hasLoadedAsset}
                placeholder="見どころ区間名"
                value={bookmarkNameDraft}
                onFocus={(e) => bindScopedInputEscape(e)}
                onBlur={releaseFocusedEscape}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.repeat && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    handleSaveBookmark();
                  }
                }}
                onChange={(e) => setBookmarkNameDraft(e.target.value)}
                className="h-[22px] min-w-[110px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
              <input
                type="text"
                data-testid="source-bookmark-note-input"
                disabled={!hasLoadedAsset}
                placeholder="メモ（任意）"
                value={bookmarkNoteDraft}
                onFocus={(e) => bindScopedInputEscape(e)}
                onBlur={releaseFocusedEscape}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.repeat && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    handleSaveBookmark();
                  }
                }}
                onChange={(e) => setBookmarkNoteDraft(e.target.value)}
                className="h-[22px] min-w-[110px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
              <button
                type="button"
                data-testid="source-bookmark-save-btn"
                disabled={!hasLoadedAsset}
                onClick={handleSaveBookmark}
                className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Save className="h-2.5 w-2.5 shrink-0" />
                控え保存
              </button>
            </div>

            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="source-bookmark-search-input"
                  disabled={!hasLoadedAsset}
                  placeholder="名前・メモで検索"
                  value={bookmarkSearch}
                  onFocus={(e) => bindScopedInputEscape(e, () => setBookmarkSearch(""))}
                  onBlur={releaseFocusedEscape}
                  onChange={(e) => setBookmarkSearch(e.target.value)}
                  className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
              </div>
              <span
                data-testid="source-bookmark-count"
                className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                {filteredBookmarks.length}/{bookmarks.length}件
              </span>
              {bookmarkSearch ? (
                <button
                  type="button"
                  data-testid="source-bookmark-search-clear"
                  aria-label="検索を解除"
                  onClick={() => setBookmarkSearch("")}
                  className="inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              ) : null}
            </div>

            <div className="flex max-h-[112px] flex-col gap-1 overflow-y-auto">
              {filteredBookmarks.length === 0 ? (
                <p className="m-0 py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                  該当する区間控えはありません
                </p>
              ) : (
                filteredBookmarks.map((bm) => (
                  <div
                    key={bm.name}
                    data-testid={`source-bookmark-item-${bm.name}`}
                    className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1"
                  >
                    <button
                      type="button"
                      onClick={() => handleApplyBookmark(bm)}
                      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-left"
                    >
                      <span className="min-w-0 max-w-full truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {bm.name}
                      </span>
                      <span className="shrink-0 font-timecode text-[10px] text-[var(--tone-cyan-fg)]">
                        {formatTimecode(bm.inMs, fps)}–{formatTimecode(bm.outMs, fps)}
                      </span>
                      {bm.note ? (
                        <span className="min-w-0 max-w-full truncate text-[10px] text-[var(--text-secondary)]">
                          {bm.note}
                        </span>
                      ) : null}
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`${bm.name} をお気に入り切替`}
                        aria-pressed={bm.favorite}
                        onClick={() => handleToggleFavoriteBookmark(bm.name)}
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-[2px] border ${
                          bm.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Star
                          className="h-2.5 w-2.5"
                          fill={bm.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <button
                        type="button"
                        aria-label={`${bm.name} を削除`}
                        onClick={() => handleDeleteBookmark(bm.name)}
                        className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}

        {shareOpen ? (
          <div
            data-testid="source-log-share-drawer"
            className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                {(["markdown", "csv", "json"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`source-log-format-${fmt}`}
                    disabled={!hasLoadedAsset}
                    aria-pressed={exportFormat === fmt}
                    onClick={() => {
                      setExportFormat(fmt);
                      const res = buildFormattedExport(fmt, bookmarks);
                      if (res.ok) setShareText(res.text);
                    }}
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      exportFormat === fmt
                        ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {fmt === "markdown" ? "Markdown" : fmt.toUpperCase()}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span className="whitespace-nowrap">重複時の扱い</span>
                <select
                  data-testid="source-log-policy-select"
                  disabled={!hasLoadedAsset}
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as SourceMonitorImportPolicy)}
                  className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <option value="rename">別名追加</option>
                  <option value="overwrite">上書き</option>
                  <option value="skip">スキップ</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="source-log-export-btn"
                disabled={!hasLoadedAsset}
                onClick={() => handleExportLog(exportFormat)}
                className="inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Download className="h-2.5 w-2.5" />
                書き出し
              </button>
              <button
                type="button"
                data-testid="source-log-copy-btn"
                disabled={!hasLoadedAsset}
                onClick={() => void handleCopyShareText()}
                className="inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5" />
                コピー
              </button>
              <button
                type="button"
                data-testid="source-log-import-btn"
                disabled={!hasLoadedAsset}
                onClick={handleImportLog}
                className="inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Upload className="h-2.5 w-2.5" />
                JSON取り込み
              </button>
            </div>
            <textarea
              data-testid="source-log-textarea"
              disabled={!hasLoadedAsset}
              rows={3}
              placeholder="書き出したロギング表、または受け取った共有 JSON を貼り付け"
              value={shareText}
              onFocus={(e) => bindScopedInputEscape(e)}
              onBlur={releaseFocusedEscape}
              onChange={(e) => setShareText(e.target.value)}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </div>
        ) : null}

        {logFeedback ? (
          <div
            data-testid="source-log-feedback"
            role={logFeedback.tone === "error" ? "alert" : "status"}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] leading-snug ${
              logFeedback.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : logFeedback.tone === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
            }`}
          >
            {logFeedback.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function SourceMonitorKindIcon({ kind }: { readonly kind: SourceAssetKind }) {
  if (kind === "audio") return <Music className="h-3 w-3 text-[var(--tone-emerald-fg)]" />;
  if (kind === "image") return <Layers className="h-3 w-3 text-[var(--tone-purple-icon)]" />;
  return <Film className="h-3 w-3 text-[var(--tone-blue-fg)]" />;
}
