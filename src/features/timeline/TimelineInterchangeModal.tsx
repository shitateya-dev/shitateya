import {
  AlertTriangle,
  ArrowLeftRight,
  Bookmark,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  History,
  Redo2,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { getActiveStudioSessionBridge } from "../../app/studioClient";
import {
  formatRationalFpsLabel,
  formatTimecodeForFrameRational,
  resolveRationalFps,
  STANDARD_RATIONAL_FPS_PRESETS,
  supportsDropFrame,
} from "../../app/timecode";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type {
  InterchangeSummaryDto,
  TimelineInterchangeFormatDto,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { compoundSequenceStoreActions, type SequencePresetId } from "./compoundSequenceStore";
import {
  analyzeInterchangeImport,
  buildDiagnosticsReportCsv,
  buildDiagnosticsReportJson,
  buildDiagnosticsReportMarkdown,
  exportTimelineInterchangeLocal,
  getUtf8ByteLength,
  isIpcCompatibleExport,
  MAX_INTERCHANGE_BYTES,
  MAX_START_TIMECODE_FRAME,
  resolveEffectiveExportTimebase,
  sanitizeDownloadFilename,
  sanitizePublicPathText,
} from "./timelineInterchangeEngine";
import {
  BUILTIN_INTERCHANGE_PRESETS,
  type InterchangePreset,
  MAX_CUSTOM_INTERCHANGE_PRESETS,
  MAX_PRESET_NAME_LENGTH,
  timelineInterchangeStoreActions,
  useTimelineInterchangeState,
} from "./timelineInterchangeStore";

type ModalTab = "export" | "import" | "history";
type ImportMode = "append" | "replace" | "new_sequence";

export interface TimelineInterchangeModalProps {
  open: boolean;
  onClose: () => void;
  timeline: TimelineSnapshotDto_Serialize;
  projectTitle?: string;
  mediaSourcePaths?: readonly string[];
  /** Optional trigger element ref for focus restoration on close */
  returnFocusRef?: { current: HTMLElement | null };
  /** Optional initial tab for tests/stories */
  initialTab?: ModalTab;
  /** Called after local timeline sync (e.g. new sequence created or undo executed) */
  onSequenceCreated?: (sequenceId: string, name: string) => void;
}

function formatDurationClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const remMs = Math.max(0, Math.floor(ms % 1000));
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(remMs).padStart(3, "0")}`;
}

function isAudioTrack(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "audio_bgm" || track.kind === "audio_ambient" || track.kind === "audio_sfx";
}

function inferPresetFromDimensions(width: number, height: number): SequencePresetId {
  if (height > width) return "vertical_9_16";
  if (Math.abs(width - height) <= 16) return "square_1_1";
  if (width >= 3200 || height >= 1800) return "uhd_4k_16_9";
  return "landscape_16_9";
}

function isFocusableElement(el: HTMLElement): boolean {
  if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") return false;
  return true;
}

export function TimelineInterchangeModal({
  open,
  onClose,
  timeline,
  projectTitle,
  mediaSourcePaths = [],
  returnFocusRef,
  initialTab = "export",
  onSequenceCreated,
}: TimelineInterchangeModalProps) {
  const titleId = useId();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileReaderRef = useRef<FileReader | null>(null);
  const fileReadGenRef = useRef(0);
  const revokeEntriesRef = useRef<Map<ReturnType<typeof setTimeout>, string>>(new Map());
  const mountedRef = useRef(true);
  const isBusyRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const returnFocusTargetRef = useRef(returnFocusRef);
  onCloseRef.current = onClose;
  returnFocusTargetRef.current = returnFocusRef;
  const [ipcPreview, setIpcPreview] = useState<{
    content: string;
    summary: InterchangeSummaryDto;
  } | null>(null);
  const [ipcPreviewError, setIpcPreviewError] = useState<string | null>(null);
  const textDraftUndoCommittedRef = useRef(false);

  const projectId = timeline.projectId || "default";
  const storeState = useTimelineInterchangeState(projectId);
  const exportConfig = storeState.exportConfig;

  const [activeTab, setActiveTab] = useState<ModalTab>(initialTab);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [latestSummary, setLatestSummary] = useState<InterchangeSummaryDto | null>(null);
  const [canUndoTimelineImport, setCanUndoTimelineImport] = useState(false);

  // Import state (ephemeral per project)
  const [importFormat, setImportFormat] = useState<TimelineInterchangeFormatDto>("fcpxml");
  const [importText, setImportText] = useState("");
  const [importSourceLabel, setImportSourceLabel] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>("append");
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [importFallbackFpsKey, setImportFallbackFpsKey] = useState<string>("auto");
  const [importDropFrameChoice, setImportDropFrameChoice] = useState<"auto" | "ndf" | "df">("auto");

  // Presets tab state
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetDescDraft, setPresetDescDraft] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  // Sync busy ref for Escape handler without re-registering Escape/focus effect
  useEffect(() => {
    isBusyRef.current = isBusy;
  }, [isBusy]);

  // Track mount status & clean up deferred blob URL revoke timers + unrevoked URLs on unmount (<StrictMode> safe)
  useEffect(() => {
    mountedRef.current = true;
    const revokeEntries = revokeEntriesRef.current;
    return () => {
      mountedRef.current = false;
      if (fileReaderRef.current) {
        try {
          fileReaderRef.current.abort();
        } catch {
          // ignore
        }
        fileReaderRef.current = null;
      }
      for (const [timer, url] of revokeEntries) {
        clearTimeout(timer);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      revokeEntries.clear();
    };
  }, []);

  // Reset ephemeral state & abort in-flight FileReader when projectId switches
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      fileReadGenRef.current += 1;
      if (fileReaderRef.current) {
        try {
          fileReaderRef.current.abort();
        } catch {
          // ignore
        }
        fileReaderRef.current = null;
      }
      setImportText("");
      setImportSourceLabel(null);
      setReplaceConfirmed(false);
      setAlertMessage(null);
      setStatusNotice(null);
      setLatestSummary(null);
      setCanUndoTimelineImport(false);
      setPresetNameDraft("");
      setPresetDescDraft("");
      setIsBusy(false);
    }
  }, [projectId]);

  // Surface storage corruption recovery or rollback error in the single alert banner
  useEffect(() => {
    if (storeState.lastStorageError) {
      setAlertMessage(storeState.lastStorageError);
    } else if (storeState.recoveredFromCorruption) {
      setAlertMessage("保存済みの交換設定が破損していたため、既定設定で安全に初期化しました。");
    }
  }, [storeState.lastStorageError, storeState.recoveredFromCorruption]);

  // LIFO Escape handling + focus management & restoration (only on modal open/close transitions)
  useEffect(() => {
    if (!open) return;
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unregisterEscape = registerModalEscapeHandler(() => {
      if (!isBusyRef.current) onCloseRef.current();
    });

    const focusTimer = setTimeout(() => {
      if (!mountedRef.current) return;
      modalRef.current?.focus();
    }, 0);

    return () => {
      clearTimeout(focusTimer);
      unregisterEscape();
      const target = returnFocusTargetRef.current?.current ?? prevFocused;
      if (target && typeof target.focus === "function") {
        target.focus();
      }
    };
  }, [open]);

  // Focus trap inside modal
  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const container = modalRef.current;
    if (!container) return;
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(isFocusableElement);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === container) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const seqRate = useMemo(
    () => resolveRationalFps(timeline.fps, timeline.fpsNum, timeline.fpsDen),
    [timeline.fps, timeline.fpsNum, timeline.fpsDen],
  );
  const seqDropFrame = Boolean(timeline.dropFrameTimecode) && supportsDropFrame(seqRate);
  const eligibleTracks = useMemo(
    () => timeline.tracks.filter((t) => t.kind !== "subtitle"),
    [timeline.tracks],
  );

  const exportPreview = useMemo(() => {
    try {
      const effectiveConfig = {
        ...exportConfig,
        title:
          exportConfig.title.trim() || projectTitle?.trim() || timeline.projectId || "Untitled",
      };
      const out = exportTimelineInterchangeLocal(timeline, effectiveConfig);
      const ipcReady = isIpcCompatibleExport(timeline, effectiveConfig);
      return { ok: true as const, output: out, ipcReady };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "書き出しプレビューの生成に失敗しました",
      };
    }
  }, [exportConfig, projectTitle, timeline]);

  const effectiveExportRateInfo = useMemo(() => {
    try {
      return resolveEffectiveExportTimebase(timeline, exportConfig);
    } catch {
      return { rate: seqRate, dropFrame: seqDropFrame, isOverride: false };
    }
  }, [timeline, exportConfig, seqRate, seqDropFrame]);

  const importAnalysis = useMemo(() => {
    if (!importText.trim()) return null;
    const fallbackPreset =
      importFallbackFpsKey === "auto"
        ? null
        : (STANDARD_RATIONAL_FPS_PRESETS.find((p) => p.key === importFallbackFpsKey) ?? null);
    return analyzeInterchangeImport({
      currentTimeline: timeline,
      mediaSourcePaths,
      format: importFormat,
      content: importText,
      mode: importMode,
      fallbackFpsNum: fallbackPreset?.num ?? null,
      fallbackFpsDen: fallbackPreset?.den ?? null,
      dropFrame: importDropFrameChoice === "auto" ? null : importDropFrameChoice === "df",
    });
  }, [
    timeline,
    mediaSourcePaths,
    importFormat,
    importText,
    importMode,
    importFallbackFpsKey,
    importDropFrameChoice,
  ]);

  const filteredCustomPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    return storeState.customPresets.filter((p) => {
      if (favoritesOnly && !p.favorite) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.config.format.toLowerCase().includes(q)
      );
    });
  }, [storeState.customPresets, presetSearch, favoritesOnly]);

  const bridge = getActiveStudioSessionBridge();
  const isTauriEnv = bridge?.mode === "tauri";

  // Keep Tauri desktop preview === copy === downloaded file by loading the exact IPC output when ipcReady
  const isIpcPreviewEligible = exportPreview.ok && exportPreview.ipcReady;
  const timelineRev = timeline.revision;
  useEffect(() => {
    if (!open || !isTauriEnv || !isIpcPreviewEligible || !bridge?.exportTimelineInterchange) {
      setIpcPreview(null);
      setIpcPreviewError(null);
      return;
    }
    void timelineRev;
    let cancelled = false;
    const effectiveTitle =
      exportConfig.title.trim() || projectTitle?.trim() || timeline.projectId || "Untitled";
    void bridge
      .exportTimelineInterchange({
        projectId,
        format: exportConfig.format,
        title: effectiveTitle,
        includeAudio: exportConfig.includeAudio,
        includeMarkers: exportConfig.includeMarkers,
        startTimecodeFrame: exportConfig.startTimecodeFrame,
      })
      .then((res) => {
        if (!cancelled && mountedRef.current) {
          setIpcPreview({ content: res.content, summary: res.summary });
          setIpcPreviewError(null);
        }
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current) {
          setIpcPreview(null);
          setIpcPreviewError(
            err instanceof Error ? err.message : "デスクトップ交換プレビューの取得に失敗しました",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    isTauriEnv,
    isIpcPreviewEligible,
    bridge,
    projectId,
    projectTitle,
    timeline.projectId,
    timelineRev,
    exportConfig.format,
    exportConfig.title,
    exportConfig.includeAudio,
    exportConfig.includeMarkers,
    exportConfig.startTimecodeFrame,
  ]);

  const effectiveExportContent =
    isTauriEnv && exportPreview.ok && exportPreview.ipcReady && ipcPreview
      ? ipcPreview.content
      : exportPreview.ok
        ? exportPreview.output.content
        : "";
  const effectiveExportSummary =
    isTauriEnv && exportPreview.ok && exportPreview.ipcReady && ipcPreview
      ? ipcPreview.summary
      : exportPreview.ok
        ? exportPreview.output.summary
        : null;

  const guardButtonRepeatKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
    }
  };

  const triggerDownload = (content: string, rawFilename: string, ext: string, mimeType: string) => {
    const safeName = sanitizeDownloadFilename(rawFilename, ext);
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = safeName;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    const timer = setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
      revokeEntriesRef.current.delete(timer);
    }, 1500);
    revokeEntriesRef.current.set(timer, url);
    return safeName;
  };

  const copyTextSafely = async (text: string, label: string) => {
    setAlertMessage(null);
    setStatusNotice(null);
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("この環境ではクリップボード書き込みを利用できません");
      }
      await navigator.clipboard.writeText(text);
      if (mountedRef.current) setStatusNotice(`${label}をクリップボードへコピーしました。`);
    } catch (err) {
      if (mountedRef.current) {
        setAlertMessage(
          err instanceof Error
            ? `コピーに失敗しました: ${err.message}`
            : "クリップボードへのコピーに失敗しました。",
        );
      }
    }
  };

  const handleExportDownload = async () => {
    if (isBusy) return;
    setAlertMessage(null);
    setStatusNotice(null);

    if (!exportPreview.ok) {
      setAlertMessage(exportPreview.error);
      return;
    }

    setIsBusy(true);
    try {
      const effectiveTitle =
        exportConfig.title.trim() || projectTitle?.trim() || timeline.projectId || "Untitled";
      let content = exportPreview.output.content;
      let summary = exportPreview.output.summary;
      let modeLabel = "ローカル互換生成";

      if (exportPreview.ipcReady && bridge?.exportTimelineInterchange && isTauriEnv) {
        if (ipcPreview) {
          content = ipcPreview.content;
          summary = ipcPreview.summary;
        } else {
          const res = await bridge.exportTimelineInterchange({
            projectId,
            format: exportConfig.format,
            title: effectiveTitle,
            includeAudio: exportConfig.includeAudio,
            includeMarkers: exportConfig.includeMarkers,
            startTimecodeFrame: exportConfig.startTimecodeFrame,
          });
          content = res.content;
          summary = res.summary;
          if (mountedRef.current) {
            setIpcPreview({ content: res.content, summary: res.summary });
          }
        }
        modeLabel = "IPC 標準出力";
      } else if (exportPreview.ipcReady && !isTauriEnv) {
        modeLabel = "ブラウザ互換出力";
      }

      const ext = exportConfig.format === "edl" ? ".edl" : ".fcpxml";
      const mime =
        exportConfig.format === "edl"
          ? "text/plain;charset=utf-8"
          : "application/xml;charset=utf-8";
      const savedName = triggerDownload(content, exportConfig.filename, ext, mime);

      setLatestSummary(summary);
      timelineInterchangeStoreActions.appendHistory(projectId, {
        action: "export",
        outcome: "ok",
        format: exportConfig.format,
        title: effectiveTitle,
        modeLabel,
        clipCount: summary.clipCount,
        markerCount: summary.markerCount,
        transitionCount: summary.transitionCount,
        warningCount: summary.warnings.length,
        summaryText: `${savedName} を書き出し（${summary.clipCount} クリップ / ${summary.markerCount} マーカー）`,
      });
      if (mountedRef.current) {
        setStatusNotice(
          `${savedName} を書き出しました（${modeLabel} / ${summary.clipCount} クリップ・${summary.markerCount} マーカー）。`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "書き出しに失敗しました";
      timelineInterchangeStoreActions.appendHistory(projectId, {
        action: "export",
        outcome: "error",
        format: exportConfig.format,
        title: exportConfig.title || projectId,
        modeLabel: isTauriEnv ? "IPC 標準出力" : "ブラウザ互換出力",
        clipCount: 0,
        markerCount: 0,
        transitionCount: 0,
        warningCount: 1,
        summaryText: sanitizePublicPathText(message),
      });
      if (mountedRef.current) setAlertMessage(message);
    } finally {
      if (mountedRef.current) setIsBusy(false);
    }
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    setAlertMessage(null);
    setStatusNotice(null);
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file) return;

    // Pre-read byte limit defense
    if (file.size > MAX_INTERCHANGE_BYTES) {
      setAlertMessage(
        `選択ファイルのサイズ (${file.size.toLocaleString()} bytes) が上限 (${MAX_INTERCHANGE_BYTES.toLocaleString()} bytes / 4 MiB) を超えています。`,
      );
      return;
    }

    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith(".edl")) setImportFormat("edl");
    else if (lowerName.endsWith(".fcpxml") || lowerName.endsWith(".xml")) setImportFormat("fcpxml");

    // Cancel any in-flight reader (generation guard + abort)
    fileReadGenRef.current += 1;
    const gen = fileReadGenRef.current;
    if (fileReaderRef.current) {
      try {
        fileReaderRef.current.abort();
      } catch {
        // ignore
      }
    }

    const reader = new FileReader();
    fileReaderRef.current = reader;
    reader.onload = () => {
      if (!mountedRef.current || fileReadGenRef.current !== gen) return;
      fileReaderRef.current = null;
      let resultText = "";
      if (reader.result instanceof ArrayBuffer) {
        if (reader.result.byteLength > MAX_INTERCHANGE_BYTES) {
          setAlertMessage("読み込んだファイルのサイズが上限 (4 MiB) を超えています。");
          return;
        }
        try {
          resultText = new TextDecoder("utf-8", { fatal: true }).decode(reader.result);
        } catch {
          setAlertMessage("ファイルに不正な UTF-8 バイト列が含まれているため読み込めません。");
          return;
        }
      } else if (typeof reader.result === "string") {
        resultText = reader.result;
      }
      if (getUtf8ByteLength(resultText) > MAX_INTERCHANGE_BYTES) {
        setAlertMessage("読み込んだテキストの UTF-8 サイズが上限 (4 MiB) を超えています。");
        return;
      }
      setImportText(resultText);
      setImportSourceLabel(sanitizePublicPathText(file.name));
      setReplaceConfirmed(false);
      setStatusNotice(
        `ファイル「${sanitizePublicPathText(file.name)}」を読み込みました。検証結果を確認してください。`,
      );
    };
    reader.onerror = () => {
      if (!mountedRef.current || fileReadGenRef.current !== gen) return;
      fileReaderRef.current = null;
      setAlertMessage("ファイルの読み込みに失敗しました。");
    };
    reader.onabort = () => {
      if (fileReaderRef.current === reader) {
        fileReaderRef.current = null;
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleExecuteImport = async () => {
    if (isBusy) return;
    setAlertMessage(null);
    setStatusNotice(null);

    if (!importAnalysis) {
      setAlertMessage("取り込む EDL または FCPXML を選択・貼り付けしてください。");
      return;
    }
    if (!importAnalysis.ok) {
      setAlertMessage(importAnalysis.error);
      return;
    }
    if (
      importMode === "append" &&
      (importAnalysis.fpsMismatch || importAnalysis.dropFrameMismatch)
    ) {
      setAlertMessage(
        "フレームレートまたはドロップフレーム設定が現在タイムラインと一致しないため追記できません。「現在のタイムラインを置換」または「新規シーケンスとして取込」を選択してください。",
      );
      return;
    }
    if (importMode === "replace" && !replaceConfirmed) {
      setAlertMessage("現在のタイムラインを置換するには確認チェックを入れてください。");
      return;
    }

    const fallbackPreset =
      importFallbackFpsKey === "auto"
        ? null
        : (STANDARD_RATIONAL_FPS_PRESETS.find((p) => p.key === importFallbackFpsKey) ?? null);

    setIsBusy(true);
    try {
      if (importMode === "new_sequence") {
        const nextSeqName = `${importAnalysis.summary.title || "取込シーケンス"} (${importFormat.toUpperCase()})`;
        const presetId = inferPresetFromDimensions(
          importAnalysis.parsedTimeline.width,
          importAnalysis.parsedTimeline.height,
        );
        const created = compoundSequenceStoreActions.createSequence({
          name: nextSeqName,
          presetId,
          tracks: importAnalysis.parsedTimeline.tracks,
          activate: true,
        });
        onSequenceCreated?.(created.id, created.name);
        setLatestSummary(importAnalysis.summary);
        timelineInterchangeStoreActions.appendHistory(projectId, {
          action: "import",
          outcome: "ok",
          format: importFormat,
          title: importAnalysis.summary.title,
          modeLabel: "新規シーケンス",
          clipCount: importAnalysis.summary.clipCount,
          markerCount: importAnalysis.summary.markerCount,
          transitionCount: importAnalysis.summary.transitionCount,
          warningCount: importAnalysis.summary.warnings.length,
          summaryText: `新規シーケンス「${created.name}」へ取込（${importAnalysis.summary.clipCount} クリップ）`,
        });
        if (mountedRef.current) {
          setStatusNotice(
            `新規シーケンス「${created.name}」として取り込みました（${importAnalysis.summary.clipCount} クリップ）。`,
          );
        }
        return;
      }

      if (importAnalysis.isNoOp) {
        setLatestSummary(importAnalysis.summary);
        timelineInterchangeStoreActions.appendHistory(projectId, {
          action: "import",
          outcome: "noop",
          format: importFormat,
          title: importAnalysis.summary.title,
          modeLabel: "追記 (変更なし)",
          clipCount: 0,
          markerCount: 0,
          transitionCount: 0,
          warningCount: 1,
          summaryText: "対象が 0 件のためタイムラインを変更しませんでした",
        });
        if (mountedRef.current) {
          setStatusNotice(
            "取り込み対象（新規トラック・クリップ・マーカー）が 0 件のため、タイムラインは変更されませんでした。",
          );
        }
        return;
      }

      if (!bridge?.importTimelineInterchange) {
        throw new Error("タイムライン取り込みクライアントが利用できません");
      }

      const res = await bridge.importTimelineInterchange({
        projectId,
        format: importFormat,
        content: importText,
        replaceExisting: importMode === "replace",
        fpsNum: fallbackPreset?.num ?? null,
        fpsDen: fallbackPreset?.den ?? null,
        dropFrame: importDropFrameChoice === "auto" ? null : importDropFrameChoice === "df",
      });

      setLatestSummary(res.summary);
      setCanUndoTimelineImport(true);
      setReplaceConfirmed(false);
      timelineInterchangeStoreActions.appendHistory(projectId, {
        action: "import",
        outcome: "ok",
        format: importFormat,
        title: res.summary.title,
        modeLabel: importMode === "replace" ? "現在タイムライン置換" : "追記",
        clipCount: res.summary.clipCount,
        markerCount: res.summary.markerCount,
        transitionCount: res.summary.transitionCount,
        warningCount: res.summary.warnings.length,
        summaryText: `${importMode === "replace" ? "置換" : "追記"}完了（${res.summary.clipCount} クリップ / ${res.summary.markerCount} マーカー）`,
      });
      if (mountedRef.current) {
        setStatusNotice(
          `${importMode === "replace" ? "タイムラインを置換" : "タイムラインへ追記"}しました（${res.summary.clipCount} クリップ・${res.summary.markerCount} マーカー）。「直前の取込を元に戻す」で復元できます。`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "取り込みに失敗しました";
      timelineInterchangeStoreActions.appendHistory(projectId, {
        action: "import",
        outcome: "error",
        format: importFormat,
        title: importSourceLabel ?? importFormat.toUpperCase(),
        modeLabel: importMode === "replace" ? "現在タイムライン置換" : "追記",
        clipCount: 0,
        markerCount: 0,
        transitionCount: 0,
        warningCount: 1,
        summaryText: sanitizePublicPathText(message),
      });
      if (mountedRef.current) setAlertMessage(message);
    } finally {
      if (mountedRef.current) setIsBusy(false);
    }
  };

  const handleUndoTimelineImport = async () => {
    if (isBusy) return;
    setAlertMessage(null);
    setStatusNotice(null);
    if (!bridge?.undoProjectById) {
      setAlertMessage("この環境ではプロジェクトの取り消し操作を実行できません。");
      return;
    }
    setIsBusy(true);
    try {
      const undone = await bridge.undoProjectById(projectId);
      if (mountedRef.current) {
        if (undone) {
          setCanUndoTimelineImport(false);
          setStatusNotice("直前の取り込みを元に戻し、取り込み前のタイムラインへ復元しました。");
        } else {
          setStatusNotice("取り消せるタイムライン変更はありません。");
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setAlertMessage(err instanceof Error ? err.message : "元に戻す操作に失敗しました。");
      }
    } finally {
      if (mountedRef.current) setIsBusy(false);
    }
  };

  const handleToggleTrack = (trackId: string) => {
    const allIds = eligibleTracks.map((t) => t.id);
    const current =
      exportConfig.targetTrackIds && exportConfig.targetTrackIds.length > 0
        ? new Set(exportConfig.targetTrackIds)
        : new Set(allIds);
    if (current.has(trackId)) {
      if (current.size <= 1) {
        setAlertMessage("最低 1 つ以上の対象トラックを選択してください。");
        return;
      }
      current.delete(trackId);
    } else {
      current.add(trackId);
    }
    const nextList = allIds.filter((id) => current.has(id));
    timelineInterchangeStoreActions.updateExportConfig(projectId, {
      targetTrackIds: nextList.length === allIds.length ? null : nextList,
    });
  };

  const handleFpsOverrideChange = (key: string) => {
    setAlertMessage(null);
    if (key === "sequence") {
      timelineInterchangeStoreActions.updateExportConfig(projectId, {
        fpsNumOverride: null,
        fpsDenOverride: null,
        dropFrameOverride: null,
      });
      return;
    }
    const preset = STANDARD_RATIONAL_FPS_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    timelineInterchangeStoreActions.updateExportConfig(projectId, {
      fpsNumOverride: preset.num,
      fpsDenOverride: preset.den,
      dropFrameOverride: preset.supportsDropFrame
        ? (exportConfig.dropFrameOverride ?? false)
        : false,
    });
  };

  const handleSavePreset = () => {
    setAlertMessage(null);
    setStatusNotice(null);
    const res = timelineInterchangeStoreActions.saveCustomPreset(
      projectId,
      presetNameDraft,
      presetDescDraft,
    );
    if (!res.ok) {
      setAlertMessage(res.error ?? "プリセットの保存に失敗しました");
      return;
    }
    setPresetNameDraft("");
    setPresetDescDraft("");
    setStatusNotice("カスタムプリセットを保存しました。");
  };

  const handlePresetNameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    if (isImeComposingKeyEvent(event)) return;
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    handleSavePreset();
  };

  const handleApplyPreset = (preset: InterchangePreset) => {
    setAlertMessage(null);
    const res = timelineInterchangeStoreActions.applyPreset(projectId, preset);
    if (res.ok) {
      setStatusNotice(`プリセット「${preset.name}」を書き出し設定へ適用しました。`);
    } else if (res.error) {
      setAlertMessage(res.error);
    }
  };

  const handleExportReport = (fmt: "json" | "md" | "csv") => {
    setAlertMessage(null);
    setStatusNotice(null);
    const summaryForReport =
      latestSummary ?? (exportPreview.ok ? exportPreview.output.summary : null);
    let body = "";
    let mime = "application/json;charset=utf-8";
    let ext = ".json";
    if (fmt === "json") {
      body = buildDiagnosticsReportJson({
        projectId,
        history: storeState.history,
        latestSummary: summaryForReport,
      });
    } else if (fmt === "md") {
      body = buildDiagnosticsReportMarkdown({
        projectId,
        history: storeState.history,
        latestSummary: summaryForReport,
      });
      mime = "text/markdown;charset=utf-8";
      ext = ".md";
    } else {
      body = buildDiagnosticsReportCsv({ projectId, history: storeState.history });
      mime = "text/csv;charset=utf-8";
      ext = ".csv";
    }
    const saved = triggerDownload(body, `interchange_report_${projectId}`, ext, mime);
    setStatusNotice(`診断レポート ${saved} をダウンロードしました（ローカル絶対パスは除去済み）。`);
  };

  if (!open) return null;

  const selectedFpsKey = (() => {
    if (exportConfig.fpsNumOverride == null || exportConfig.fpsDenOverride == null) {
      return "sequence";
    }
    const match = STANDARD_RATIONAL_FPS_PRESETS.find(
      (p) => p.num === exportConfig.fpsNumOverride && p.den === exportConfig.fpsDenOverride,
    );
    return match?.key ?? "sequence";
  })();

  const activeDfAllowed = supportsDropFrame(effectiveExportRateInfo.rate);
  const startTcPreview = formatTimecodeForFrameRational(
    Math.max(0, Math.min(MAX_START_TIMECODE_FRAME, exportConfig.startTimecodeFrame || 0)),
    effectiveExportRateInfo.rate,
    effectiveExportRateInfo.dropFrame,
  );
  const appendBlockedByMismatch =
    importMode === "append" &&
    Boolean(importAnalysis?.ok && (importAnalysis.fpsMismatch || importAnalysis.dropFrameMismatch));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-2 sm:p-4"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="timeline-interchange-modal"
        onKeyDown={handleDialogKeyDown}
        className="flex max-h-[94vh] w-full max-w-[1040px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl outline-none"
      >
        {/* Header */}
        <header className="flex shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ArrowLeftRight className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-[13px] font-semibold">
                EDL / FCPXML 往復交換スタジオ
              </h2>
              <p className="truncate text-[10px] text-[var(--text-muted)]">
                CMX 3600 EDL・FCPXML 1.11 書き出し／検証付き取込・差分確認（
                {formatRationalFpsLabel(seqRate, seqDropFrame)}）
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              data-testid="interchange-runtime-mode-badge"
              className="hidden sm:inline-block rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]"
            >
              {isTauriEnv ? "デスクトップ連携" : "ブラウザ互換"}
            </span>
            <button
              type="button"
              data-testid="interchange-close-btn"
              disabled={isBusy}
              aria-label="交換スタジオを閉じる"
              onClick={onClose}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Tab Strip */}
        <div
          role="tablist"
          aria-label="交換スタジオ機能切替"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-2 sm:px-3 py-1.5"
        >
          {(
            [
              { id: "export", label: "書き出し", fullLabel: "書き出し (Export)", icon: Download },
              { id: "import", label: "読込・差分", fullLabel: "読み込み・差分確認", icon: Upload },
              {
                id: "history",
                label: "履歴・プリセット",
                fullLabel: "履歴・プリセット",
                icon: History,
              },
            ] as const
          ).map(({ id, label, fullLabel, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`interchange-tab-${id}`}
                onClick={() => {
                  setActiveTab(id);
                  setAlertMessage(null);
                  setStatusNotice(null);
                }}
                className={`flex h-7 shrink-0 items-center gap-1 sm:gap-1.5 whitespace-nowrap rounded-[2px] border px-2 sm:px-2.5 text-[10px] sm:text-[11px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">{label}</span>
                <span className="hidden sm:inline">{fullLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Single Alert / Status Strip */}
        {(alertMessage || statusNotice) && (
          <div className="shrink-0 border-b border-[var(--border-default)] px-3 py-1.5">
            {alertMessage ? (
              <div
                role="alert"
                data-testid="interchange-alert"
                className="flex items-start justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
              >
                <div className="flex min-w-0 items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{alertMessage}</span>
                </div>
                <button
                  type="button"
                  aria-label="警告を閉じる"
                  onClick={() => {
                    setAlertMessage(null);
                    timelineInterchangeStoreActions.dismissStorageError(projectId);
                  }}
                  className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div
                role="status"
                data-testid="interchange-status"
                className="flex items-center gap-1.5 rounded-[2px] border border-[var(--status-ok)] bg-[var(--toast-success-bg)] px-2.5 py-1 text-[11px] text-[var(--status-ok)]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="break-words">{statusNotice}</span>
              </div>
            )}
          </div>
        )}

        {/* Scrollable Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {activeTab === "export" && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              {/* Settings Column */}
              <div className="flex flex-col gap-2.5 lg:col-span-5">
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold">基本設定</span>
                    <span
                      data-testid="interchange-export-parity-badge"
                      className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportPreview.ok && exportPreview.ipcReady
                          ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                          : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      }`}
                    >
                      {exportPreview.ok && exportPreview.ipcReady
                        ? "IPC 互換（一致保証）"
                        : "ローカル互換生成（一致保証）"}
                    </span>
                  </div>

                  {/* Format Radio */}
                  <div className="mb-2 grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "fcpxml", label: "FCPXML 1.11", sub: "Resolve / FCP" },
                        { id: "edl", label: "EDL (CMX 3600)", sub: "Resolve / Premiere" },
                      ] as const
                    ).map((opt) => {
                      const active = exportConfig.format === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`export-format-${opt.id}`}
                          aria-pressed={active}
                          onClick={() => {
                            const ext = opt.id === "edl" ? ".edl" : ".fcpxml";
                            const base =
                              exportConfig.filename.replace(/\.(edl|fcpxml|xml)$/i, "") ||
                              "sequence_interchange";
                            timelineInterchangeStoreActions.updateExportConfig(projectId, {
                              format: opt.id,
                              filename: `${base}${ext}`,
                            });
                          }}
                          className={`rounded-[2px] border px-2 py-1.5 text-left transition-colors ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <div className="text-[11px] font-semibold">{opt.label}</div>
                          <div className="text-[10px] text-[var(--text-muted)]">{opt.sub}</div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-2 text-[11px]">
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                        シーケンスタイトル
                      </span>
                      <input
                        type="text"
                        data-testid="export-title-input"
                        value={exportConfig.title}
                        onFocus={() => {
                          textDraftUndoCommittedRef.current = false;
                        }}
                        onChange={(e) => {
                          const recordUndo = !textDraftUndoCommittedRef.current;
                          if (recordUndo) textDraftUndoCommittedRef.current = true;
                          timelineInterchangeStoreActions.updateExportConfig(
                            projectId,
                            { title: e.target.value },
                            recordUndo,
                          );
                        }}
                        className="h-7 w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </label>

                    <label className="block">
                      <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                        保存ファイル名
                      </span>
                      <input
                        type="text"
                        data-testid="export-filename-input"
                        value={exportConfig.filename}
                        onFocus={() => {
                          textDraftUndoCommittedRef.current = false;
                        }}
                        onChange={(e) => {
                          const recordUndo = !textDraftUndoCommittedRef.current;
                          if (recordUndo) textDraftUndoCommittedRef.current = true;
                          timelineInterchangeStoreActions.updateExportConfig(
                            projectId,
                            { filename: e.target.value },
                            recordUndo,
                          );
                        }}
                        className="h-7 w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </label>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                          時間基準 / FPS
                        </span>
                        <select
                          data-testid="export-fps-select"
                          value={selectedFpsKey}
                          onChange={(e) => handleFpsOverrideChange(e.target.value)}
                          className="h-7 w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                        >
                          <option value="sequence">
                            シーケンス既定（{formatRationalFpsLabel(seqRate, seqDropFrame)}）
                          </option>
                          {STANDARD_RATIONAL_FPS_PRESETS.map((p) => (
                            <option key={p.key} value={p.key}>
                              {p.label} ({p.fractionLabel})
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block">
                        <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                          開始 TC フレーム（{startTcPreview}）
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={MAX_START_TIMECODE_FRAME}
                          step={1}
                          data-testid="export-start-tc-input"
                          value={exportConfig.startTimecodeFrame}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            timelineInterchangeStoreActions.updateExportConfig(projectId, {
                              startTimecodeFrame: Number.isFinite(raw) ? raw : 0,
                            });
                          }}
                          className="h-7 w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-0.5">
                      <label className="flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          data-testid="export-include-audio"
                          checked={exportConfig.includeAudio}
                          onChange={(e) =>
                            timelineInterchangeStoreActions.updateExportConfig(projectId, {
                              includeAudio: e.target.checked,
                            })
                          }
                        />
                        <span>音声トラックを含める</span>
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          data-testid="export-include-markers"
                          checked={exportConfig.includeMarkers}
                          onChange={(e) =>
                            timelineInterchangeStoreActions.updateExportConfig(projectId, {
                              includeMarkers: e.target.checked,
                            })
                          }
                        />
                        <span>マーカーを含める</span>
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          data-testid="export-drop-frame"
                          disabled={!activeDfAllowed}
                          checked={effectiveExportRateInfo.dropFrame}
                          onChange={(e) =>
                            timelineInterchangeStoreActions.updateExportConfig(projectId, {
                              dropFrameOverride: e.target.checked,
                            })
                          }
                        />
                        <span
                          className={
                            activeDfAllowed
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--select-fg-disabled)]"
                          }
                        >
                          ドロップフレーム (DF)
                        </span>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Target Track Selector */}
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-semibold">対象トラック</span>
                    <button
                      type="button"
                      onClick={() =>
                        timelineInterchangeStoreActions.updateExportConfig(projectId, {
                          targetTrackIds: null,
                        })
                      }
                      className="text-[10px] text-[var(--accent-focus)] hover:underline"
                    >
                      すべて選択
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {eligibleTracks.length === 0 ? (
                      <span className="text-[10px] text-[var(--text-muted)]">
                        交換対象の映像・音声トラックがありません
                      </span>
                    ) : (
                      eligibleTracks.map((t) => {
                        const checked =
                          !exportConfig.targetTrackIds ||
                          exportConfig.targetTrackIds.length === 0 ||
                          exportConfig.targetTrackIds.includes(t.id);
                        return (
                          <label
                            key={t.id}
                            className={`flex cursor-pointer items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                              checked
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isAudioTrack(t) && !exportConfig.includeAudio}
                              onChange={() => handleToggleTrack(t.id)}
                            />
                            <span>{t.name}</span>
                            <span className="tabular-nums text-[var(--text-muted)]">
                              ({t.clips.length})
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Preview Column */}
              <div className="flex min-w-0 flex-col gap-2.5 lg:col-span-7">
                {exportPreview.ok ? (
                  <>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                      {[
                        {
                          label: "クリップ",
                          value: String(exportPreview.output.summary.clipCount),
                        },
                        {
                          label: "マーカー",
                          value: String(exportPreview.output.summary.markerCount),
                        },
                        {
                          label: "場面転換 / 速度",
                          value: `${exportPreview.output.summary.transitionCount} / ${exportPreview.output.summary.speedModifiedCount}`,
                        },
                        {
                          label: "総尺",
                          value: formatDurationClock(exportPreview.output.totalDurationMs),
                        },
                      ].map((stat) => (
                        <div
                          key={stat.label}
                          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
                        >
                          <div className="text-[10px] text-[var(--text-muted)]">{stat.label}</div>
                          <div className="font-mono text-[12px] font-semibold tabular-nums">
                            {stat.value}
                          </div>
                        </div>
                      ))}
                    </div>

                    {exportPreview.output.summary.warnings.length > 0 && (
                      <div
                        data-testid="export-warnings-box"
                        className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
                      >
                        <div className="mb-1 flex items-center gap-1 font-semibold">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          <span>
                            互換警告・メモ ({exportPreview.output.summary.warnings.length})
                          </span>
                        </div>
                        <ul className="list-disc space-y-0.5 pl-4">
                          {exportPreview.output.summary.warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
                      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-muted)]">
                        <span className="flex items-center gap-1">
                          <FileCode2 className="h-3 w-3" />
                          <span>生成プレビュー（{exportConfig.format.toUpperCase()}）</span>
                        </span>
                        <span className="tabular-nums">
                          {getUtf8ByteLength(effectiveExportContent).toLocaleString()} bytes
                        </span>
                      </div>
                      <pre
                        data-testid="export-preview-text"
                        className="max-h-[300px] flex-1 overflow-auto p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] select-text"
                      >
                        {ipcPreviewError
                          ? `IPC プレビュー取得エラー: ${ipcPreviewError}`
                          : effectiveExportContent}
                      </pre>
                    </div>
                  </>
                ) : (
                  <div className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-3 text-[11px] text-[var(--btn-danger-fg)]">
                    {exportPreview.error}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === "import" && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              {/* Input Column */}
              <div className="flex flex-col gap-2.5 lg:col-span-6">
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold">
                      取り込み元データ（上限 4 MiB）
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".edl,.fcpxml,.xml,text/plain,application/xml"
                        onChange={handleImportFileChange}
                        className="sr-only"
                        data-testid="import-file-input"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex h-6 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      >
                        <Upload className="h-3 w-3" />
                        <span>ファイル選択</span>
                      </button>
                    </div>
                  </div>

                  <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                        形式
                      </span>
                      <select
                        data-testid="import-format-select"
                        value={importFormat}
                        onChange={(e) => {
                          setImportFormat(e.target.value as TimelineInterchangeFormatDto);
                          setReplaceConfirmed(false);
                        }}
                        className="h-7 w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="fcpxml">FCPXML 1.11</option>
                        <option value="edl">EDL (CMX 3600)</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                        既定 FPS（ヘッダ不在時）
                      </span>
                      <select
                        value={importFallbackFpsKey}
                        onChange={(e) => setImportFallbackFpsKey(e.target.value)}
                        className="h-7 w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="auto">自動検出</option>
                        {STANDARD_RATIONAL_FPS_PRESETS.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] text-[var(--text-secondary)]">
                        DF 扱い
                      </span>
                      <select
                        value={importDropFrameChoice}
                        onChange={(e) =>
                          setImportDropFrameChoice(e.target.value as "auto" | "ndf" | "df")
                        }
                        className="h-7 w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="auto">自動検出</option>
                        <option value="ndf">NDF</option>
                        <option value="df">DF</option>
                      </select>
                    </label>
                  </div>

                  {importSourceLabel && (
                    <div className="mb-1.5 text-[10px] text-[var(--text-muted)]">
                      選択中: <span className="font-mono">{importSourceLabel}</span>
                    </div>
                  )}

                  <textarea
                    data-testid="import-text-input"
                    value={importText}
                    onChange={(e) => {
                      setImportText(e.target.value);
                      setReplaceConfirmed(false);
                    }}
                    placeholder=".edl または .fcpxml の内容を貼り付けるか、「ファイル選択」から読み込んでください"
                    rows={10}
                    className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                </div>

                {/* Import Mode */}
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px]">
                  <div className="mb-1.5 font-semibold">取り込み方式</div>
                  <div className="space-y-1.5">
                    {(
                      [
                        {
                          id: "append",
                          label: "既存タイムラインへ追記",
                          desc: "FPS・DF 一致時のみ追加（削除クリップ 0 件）",
                        },
                        {
                          id: "replace",
                          label: "現在のタイムラインを置換",
                          desc: "既存内容を置き換え（確認必須・Undo で復元可能）",
                        },
                        {
                          id: "new_sequence",
                          label: "新規シーケンスとして取込",
                          desc: isTauriEnv
                            ? "ローカルの新規シーケンスを作成（バックエンド既定シーケンスは変更なし）"
                            : "別シーケンスタブを作成して取込",
                        },
                      ] as const
                    ).map((m) => (
                      <label
                        key={m.id}
                        className={`flex cursor-pointer items-start gap-2 rounded-[2px] border px-2 py-1.5 ${
                          importMode === m.id
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                        }`}
                      >
                        <input
                          type="radio"
                          name="interchange-import-mode"
                          data-testid={`import-mode-${m.id}`}
                          checked={importMode === m.id}
                          onChange={() => {
                            setImportMode(m.id);
                            setReplaceConfirmed(false);
                          }}
                          className="mt-0.5"
                        />
                        <div>
                          <div className="font-medium">{m.label}</div>
                          <div className="text-[10px] text-[var(--text-muted)]">{m.desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>

                  {importMode === "replace" && (
                    <label className="mt-2 flex items-center gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]">
                      <input
                        type="checkbox"
                        data-testid="import-replace-confirm"
                        checked={replaceConfirmed}
                        onChange={(e) => setReplaceConfirmed(e.target.checked)}
                      />
                      <span>現在のタイムラインを置き換えることを確認しました</span>
                    </label>
                  )}
                </div>
              </div>

              {/* Validation & Diff Column */}
              <div className="flex min-w-0 flex-col gap-2.5 lg:col-span-6">
                {!importAnalysis ? (
                  <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-6 text-center text-[11px] text-[var(--text-muted)]">
                    取り込みデータを入力すると、ここに事前検証結果・差分サマリー・未解決素材リストが表示されます。
                  </div>
                ) : !importAnalysis.ok ? (
                  <div
                    data-testid="import-validation-error"
                    className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-3 text-[11px] text-[var(--btn-danger-fg)]"
                  >
                    <div className="mb-1 flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>検証エラー（取り込み不可）</span>
                    </div>
                    <p className="break-words">{importAnalysis.error}</p>
                  </div>
                ) : (
                  <>
                    <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-[11px] font-semibold">事前検証サマリー</span>
                        <span className="text-[10px] text-[var(--status-ok)]">構文 OK</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
                          <div className="text-[10px] text-[var(--text-muted)]">検出クリップ</div>
                          <div className="font-mono text-[12px] font-semibold tabular-nums">
                            {importAnalysis.summary.clipCount}
                          </div>
                        </div>
                        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
                          <div className="text-[10px] text-[var(--text-muted)]">マーカー</div>
                          <div className="font-mono text-[12px] font-semibold tabular-nums">
                            {importAnalysis.summary.markerCount}
                          </div>
                        </div>
                        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
                          <div className="text-[10px] text-[var(--text-muted)]">総尺</div>
                          <div className="font-mono text-[12px] font-semibold tabular-nums">
                            {formatDurationClock(importAnalysis.totalDurationMs)}
                          </div>
                        </div>
                      </div>

                      {(importAnalysis.fpsMismatch || importAnalysis.dropFrameMismatch) && (
                        <div
                          data-testid="import-fps-mismatch-warning"
                          className="mt-2 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
                        >
                          時間基準が異なります: 現在 {importAnalysis.currentFpsLabel} ／ 取込データ{" "}
                          {importAnalysis.incomingFpsLabel}
                          {importMode === "append" &&
                            "（追記は不可。置換または新規シーケンスを選択してください）"}
                        </div>
                      )}

                      {importAnalysis.isNoOp && (
                        <div
                          data-testid="import-noop-notice"
                          className="mt-2 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--toast-info-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-cyan-fg)]"
                        >
                          新規トラック・クリップ・マーカーが 0
                          件のため、追記してもタイムラインは変更されません。
                        </div>
                      )}
                    </div>

                    {/* Diff Summary */}
                    <div
                      data-testid="import-diff-summary"
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px]"
                    >
                      <div className="mb-1.5 font-semibold">既存タイムラインとの差分</div>
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 text-[10px]">
                        <div className="rounded-[2px] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[var(--tone-emerald-fg)] tabular-nums">
                          追加: +{importAnalysis.diff.addedClipCount}
                        </div>
                        <div className="rounded-[2px] bg-[var(--btn-danger-bg)] px-2 py-1 text-[var(--btn-danger-fg)] tabular-nums">
                          削除: -{importAnalysis.diff.removedClipCount}
                        </div>
                        <div className="rounded-[2px] bg-[var(--tone-amber-bg)] px-2 py-1 text-[var(--tone-amber-fg)] tabular-nums">
                          変更: {importAnalysis.diff.changedClipCount}
                        </div>
                        <div className="rounded-[2px] bg-[var(--bg-panel)] px-2 py-1 text-[var(--text-secondary)] tabular-nums">
                          マーカー差:{" "}
                          {importAnalysis.diff.markerDelta >= 0
                            ? `+${importAnalysis.diff.markerDelta}`
                            : importAnalysis.diff.markerDelta}
                        </div>
                      </div>
                    </div>

                    {/* Offline Assets */}
                    <div
                      data-testid="import-offline-assets"
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[10px]"
                    >
                      <div className="mb-1 font-semibold text-[11px]">
                        未解決／オフライン素材 ({importAnalysis.offlineAssets.length})
                      </div>
                      {importAnalysis.offlineAssets.length === 0 ? (
                        <p className="text-[var(--status-ok)]">
                          すべての参照素材が現在のメディアプール／タイムラインと照合できました。
                        </p>
                      ) : (
                        <ul className="max-h-[120px] space-y-1 overflow-y-auto">
                          {importAnalysis.offlineAssets.map((a) => (
                            <li
                              key={`${a.trackLabel}:${a.clipName}:${a.normalizedLabel}`}
                              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                            >
                              <div className="font-medium text-[var(--text-primary)]">
                                {a.clipName} ({a.trackLabel})
                              </div>
                              <div className="truncate font-mono text-[var(--text-muted)]">
                                {a.normalizedLabel}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {importAnalysis.summary.warnings.length > 0 && (
                      <div className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-amber-fg)]">
                        <ul className="list-disc space-y-0.5 pl-4">
                          {importAnalysis.summary.warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {activeTab === "history" && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              {/* Presets Column */}
              <div className="flex flex-col gap-2.5 lg:col-span-6">
                {/* Dedicated 50-step Settings Undo/Redo (separate from timeline Undo) */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2">
                  <div className="text-[10px] text-[var(--text-secondary)]">
                    設定・プリセット履歴（最大 50 段）
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="settings-undo-btn"
                      disabled={storeState.past.length === 0}
                      onKeyDown={guardButtonRepeatKeyDown}
                      onClick={() => timelineInterchangeStoreActions.undoSettings(projectId)}
                      className="flex h-6 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      <Undo2 className="h-3 w-3" />
                      <span>設定を元に戻す ({storeState.past.length})</span>
                    </button>
                    <button
                      type="button"
                      data-testid="settings-redo-btn"
                      disabled={storeState.future.length === 0}
                      onKeyDown={guardButtonRepeatKeyDown}
                      onClick={() => timelineInterchangeStoreActions.redoSettings(projectId)}
                      className="flex h-6 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      <Redo2 className="h-3 w-3" />
                      <span>設定をやり直す ({storeState.future.length})</span>
                    </button>
                  </div>
                </div>

                {/* Built-in Presets */}
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-1.5 text-[11px] font-semibold">定番プリセット</div>
                  <div className="space-y-1">
                    {BUILTIN_INTERCHANGE_PRESETS.map((preset) => (
                      <div
                        key={preset.id}
                        className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-medium">{preset.name}</div>
                          <div className="truncate text-[10px] text-[var(--text-muted)]">
                            {preset.description}
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid={`apply-preset-${preset.id}`}
                          onClick={() => handleApplyPreset(preset)}
                          className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          適用
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Custom Presets CRUD */}
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold">
                      カスタムプリセット（{storeState.customPresets.length}/
                      {MAX_CUSTOM_INTERCHANGE_PRESETS}）
                    </span>
                    <button
                      type="button"
                      aria-pressed={favoritesOnly}
                      onClick={() => setFavoritesOnly((prev) => !prev)}
                      className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                        favoritesOnly
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                      }`}
                    >
                      <Star className="h-3 w-3" />
                      <span>お気に入りのみ</span>
                    </button>
                  </div>

                  <div className="mb-2 flex flex-col gap-1.5 sm:flex-row">
                    <input
                      type="text"
                      maxLength={MAX_PRESET_NAME_LENGTH}
                      data-testid="preset-name-input"
                      value={presetNameDraft}
                      onChange={(e) => setPresetNameDraft(e.target.value)}
                      onKeyDown={handlePresetNameKeyDown}
                      placeholder="現在の設定に名前を付けて保存"
                      className="h-7 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <button
                      type="button"
                      data-testid="save-custom-preset-btn"
                      onKeyDown={guardButtonRepeatKeyDown}
                      onClick={handleSavePreset}
                      className="flex h-7 shrink-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)]"
                    >
                      <Bookmark className="h-3 w-3" />
                      <span>保存</span>
                    </button>
                  </div>

                  <div className="relative mb-2">
                    <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={presetSearch}
                      onChange={(e) => setPresetSearch(e.target.value)}
                      placeholder="プリセットを検索"
                      className="h-7 w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-7 pr-2 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>

                  {filteredCustomPresets.length === 0 ? (
                    <p className="text-[10px] text-[var(--text-muted)]">
                      該当するカスタムプリセットはありません。
                    </p>
                  ) : (
                    <ul className="max-h-[160px] space-y-1 overflow-y-auto">
                      {filteredCustomPresets.map((p) => (
                        <li
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[11px] font-medium">{p.name}</div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {p.config.format.toUpperCase()}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              aria-label={`${p.name} をお気に入り切替`}
                              onClick={() =>
                                timelineInterchangeStoreActions.togglePresetFavorite(
                                  projectId,
                                  p.id,
                                )
                              }
                              className={`rounded-[2px] p-1 hover:bg-[var(--bg-hover)] ${
                                p.favorite
                                  ? "text-[var(--tone-amber-fg)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            >
                              <Star className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApplyPreset(p)}
                              className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px]"
                            >
                              適用
                            </button>
                            <button
                              type="button"
                              aria-label={`${p.name} を削除`}
                              onClick={() =>
                                timelineInterchangeStoreActions.deleteCustomPreset(projectId, p.id)
                              }
                              className="rounded-[2px] p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* History & Reports Column */}
              <div className="flex flex-col gap-2.5 lg:col-span-6">
                <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold">
                      診断レポート出力（絶対パス自動除去）
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        data-testid="export-report-json-btn"
                        onKeyDown={guardButtonRepeatKeyDown}
                        onClick={() => handleExportReport("json")}
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        JSON
                      </button>
                      <button
                        type="button"
                        data-testid="export-report-md-btn"
                        onKeyDown={guardButtonRepeatKeyDown}
                        onClick={() => handleExportReport("md")}
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        Markdown
                      </button>
                      <button
                        type="button"
                        data-testid="export-report-csv-btn"
                        onKeyDown={guardButtonRepeatKeyDown}
                        onClick={() => handleExportReport("csv")}
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        CSV (BOM付)
                      </button>
                      <button
                        type="button"
                        data-testid="copy-report-md-btn"
                        onKeyDown={guardButtonRepeatKeyDown}
                        onClick={() => {
                          const summaryForReport = effectiveExportSummary ?? latestSummary;
                          const body = buildDiagnosticsReportMarkdown({
                            projectId,
                            history: storeState.history,
                            latestSummary: summaryForReport,
                          });
                          void copyTextSafely(body, "診断レポート (Markdown)");
                        }}
                        className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>MDコピー</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-[10px] text-[var(--text-muted)]">
                    CSV は数式防御（<code>=+-@</code> 接頭辞回避）と UTF-8 BOM
                    を自動付与します。EDL/FCPXML の本文全文は含めません。
                  </p>
                </div>

                <div className="flex flex-1 flex-col rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold">
                      往復履歴（{storeState.history.length}/100）
                    </span>
                    {storeState.history.length > 0 && (
                      <button
                        type="button"
                        onClick={() => timelineInterchangeStoreActions.clearHistory(projectId)}
                        className="text-[10px] text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                      >
                        履歴を消去
                      </button>
                    )}
                  </div>
                  {storeState.history.length === 0 ? (
                    <p className="text-[10px] text-[var(--text-muted)]">
                      まだ書き出し・読み込みの履歴はありません。
                    </p>
                  ) : (
                    <ul className="max-h-[300px] space-y-1.5 overflow-y-auto text-[10px]">
                      {storeState.history.map((h) => (
                        <li
                          key={h.id}
                          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold">
                              {h.action === "export" ? "書き出し" : "読み込み"} ·{" "}
                              {h.format.toUpperCase()} · {h.modeLabel}
                            </span>
                            <span
                              className={
                                h.outcome === "ok"
                                  ? "text-[var(--status-ok)]"
                                  : h.outcome === "noop"
                                    ? "text-[var(--tone-cyan-fg)]"
                                    : "text-[var(--btn-danger-fg)]"
                              }
                            >
                              {h.outcome === "ok"
                                ? "完了"
                                : h.outcome === "noop"
                                  ? "変更なし"
                                  : "失敗"}
                            </span>
                          </div>
                          <div className="mt-0.5 break-words text-[var(--text-secondary)]">
                            {h.summaryText}
                          </div>
                          <div className="mt-0.5 font-mono text-[var(--text-muted)]">
                            {h.timestamp.replace("T", " ").slice(0, 19)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer (always reachable on 390x844 mobile) */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {activeTab === "import" && (
              <button
                type="button"
                data-testid="undo-timeline-import-btn"
                disabled={isBusy || !bridge?.undoProjectById}
                onKeyDown={guardButtonRepeatKeyDown}
                onClick={() => void handleUndoTimelineImport()}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>
                  {canUndoTimelineImport ? "直前の取込を元に戻す" : "タイムラインを元に戻す"}
                </span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {activeTab === "export" && (
              <>
                <button
                  type="button"
                  data-testid="export-copy-btn"
                  disabled={isBusy || !exportPreview.ok}
                  onKeyDown={guardButtonRepeatKeyDown}
                  onClick={() => {
                    if (exportPreview.ok) {
                      void copyTextSafely(
                        effectiveExportContent,
                        exportConfig.format.toUpperCase(),
                      );
                    }
                  }}
                  className="flex h-7 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="export-download-btn"
                  disabled={isBusy || !exportPreview.ok}
                  onKeyDown={guardButtonRepeatKeyDown}
                  onClick={() => void handleExportDownload()}
                  className="flex h-7 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{exportConfig.format === "edl" ? ".edl を保存" : ".fcpxml を保存"}</span>
                </button>
              </>
            )}

            {activeTab === "import" && (
              <button
                type="button"
                data-testid="execute-import-btn"
                disabled={
                  isBusy ||
                  !importAnalysis?.ok ||
                  appendBlockedByMismatch ||
                  (importMode === "replace" && !replaceConfirmed)
                }
                onKeyDown={guardButtonRepeatKeyDown}
                onClick={() => void handleExecuteImport()}
                className="flex h-7 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                <Check className="h-3.5 w-3.5" />
                <span>
                  {importMode === "new_sequence"
                    ? "新規シーケンスへ取込"
                    : importMode === "replace"
                      ? "置換を実行"
                      : "追記を実行"}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="flex h-7 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              閉じる
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
