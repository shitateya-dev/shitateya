import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Mic,
  Play,
  Plus,
  Redo2,
  Scissors,
  Search,
  Share2,
  Square,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  hasActiveModalEscapeHandler,
  isImeComposingKeyEvent,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import {
  ADR_CUE_PRIORITIES,
  ADR_CUE_PRIORITY_LABELS,
  ADR_CUE_STATUS_LABELS,
  ADR_CUE_STATUSES,
  ADR_DEFAULT_SAMPLE_RATE_HZ,
  ADR_TIMEBASE_PRESETS,
  type AdrCue,
  type AdrCuePriority,
  type AdrCueStatus,
  type AdrPrerollGuideState,
  type AdrTimebaseId,
  buildCompingPlan,
  buildTakeWaveformPreview,
  clampCrossfadeForBoundary,
  computeAdrProgress,
  cueDurationMs,
  evaluatePrerollGuideState,
  exportAdrCueSheetCsv,
  exportAdrCueSheetMarkdown,
  formatAdrTimecode,
  MAX_ADR_CROSSFADE_MS,
  MAX_ADR_TAKES_PER_CUE,
  renderCompPcm,
  synthesizeTakePcm,
} from "./adrCompingEngine";
import {
  adrCompingActions,
  exportAdrPackJson,
  getAdrProjectSnapshot,
  importAdrPackJson,
  MAX_ADR_JSON_BYTES,
  useAdrCompingProjectState,
} from "./adrCompingStore";
import type { AudioBufferSourceNodeLike, AudioContextLike } from "./fairlightWebAudioEngine";

type AdrAudioSourceLike = AudioBufferSourceNodeLike & {
  onended?: (() => void) | null;
};

export interface AdrCompingPanelProps {
  projectId?: string;
  projectName?: string;
  activeView?: string;
  sampleRateHz?: number;
  audioContextFactory?: () => AudioContextLike | null;
  defaultOpen?: boolean;
  compact?: boolean;
  className?: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const BTN_CLASS = `inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`;

const PRIMARY_BTN_CLASS = `inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`;

const DANGER_BTN_CLASS = `inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] transition-colors hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`;

const INPUT_CLASS =
  "h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]";

const SELECT_CLASS = `h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none hover:border-[var(--select-border-hover)] focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`;

const URL_REVOKE_DELAY_MS = 1_500;

const IDLE_GUIDE: AdrPrerollGuideState = {
  phase: "idle",
  clampedElapsedMs: 0,
  countdownNumber: null,
  streamerProgress: 0,
  recProgress: 0,
  guideDurationMs: 1000,
  totalDurationMs: 4000,
  finished: false,
};

function statusBadgeClass(status: AdrCueStatus): string {
  if (status === "approved") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (status === "recorded") {
    return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
  }
  if (status === "rejected") {
    return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
  return "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)]";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function createDefaultAudioContext(): AudioContextLike | null {
  try {
    const g = globalThis as {
      AudioContext?: new () => AudioContextLike;
      webkitAudioContext?: new () => AudioContextLike;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (!Ctor) return null;
    return new Ctor();
  } catch {
    return null;
  }
}

export function AdrCompingPanel({
  projectId = "default",
  projectName = "Shitateya作品",
  activeView = "mixer",
  sampleRateHz = ADR_DEFAULT_SAMPLE_RATE_HZ,
  audioContextFactory,
  defaultOpen = false,
  compact = false,
  className = "",
}: AdrCompingPanelProps) {
  const { state, canUndo, canRedo, historyCount, recoveryNotice } =
    useAdrCompingProjectState(projectId);

  const [open, setOpen] = useState(defaultOpen);
  const [selectedCueId, setSelectedCueId] = useState<string | null>(null);
  const [characterFilter, setCharacterFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | AdrCueStatus>("all");
  const [priorityFilter, setPriorityFilter] = useState<"all" | AdrCuePriority>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [splitMsInput, setSplitMsInput] = useState("1000");

  // New cue draft inputs
  const [newCueId, setNewCueId] = useState("");
  const [newChar, setNewChar] = useState("");
  const [newStartMs, setNewStartMs] = useState("0");
  const [newEndMs, setNewEndMs] = useState("2500");
  const [newDialogue, setNewDialogue] = useState("");
  const [newDirection, setNewDirection] = useState("");
  const [newPriority, setNewPriority] = useState<AdrCuePriority>("required");

  // New take draft
  const [newTakeMemo, setNewTakeMemo] = useState("");

  // Selected cue inline edit draft
  const [editOpen, setEditOpen] = useState(false);
  const [editChar, setEditChar] = useState("");
  const [editStartMs, setEditStartMs] = useState("0");
  const [editEndMs, setEditEndMs] = useState("1000");
  const [editDialogue, setEditDialogue] = useState("");
  const [editDirection, setEditDirection] = useState("");
  const [editPriority, setEditPriority] = useState<AdrCuePriority>("required");

  // Confirm dialogs (LIFO Escape registered)
  const [pendingDeleteCueId, setPendingDeleteCueId] = useState<string | null>(null);
  const [pendingImportJson, setPendingImportJson] = useState<string | null>(null);

  // Preroll visual guide state
  const [guideState, setGuideState] = useState<AdrPrerollGuideState>(IDLE_GUIDE);
  const [auditionKey, setAuditionKey] = useState<string | null>(null);

  // Resource tracking refs
  const mountedRef = useRef(true);
  const prevProjectIdRef = useRef(projectId);
  const prevActiveViewRef = useRef(activeView);
  const prevEffectiveCueIdRef = useRef<string | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const guideStartTsRef = useRef<number | null>(null);
  const guideLastElapsedRef = useRef(0);
  const guideDurationRef = useRef(1000);
  const playGenRef = useRef(0);
  const audioCtxRef = useRef<AudioContextLike | null>(null);
  const audioSourceRef = useRef<AdrAudioSourceLike | null>(null);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const activeReaderRef = useRef<FileReader | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const stopGuide = useCallback(() => {
    if (rafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = null;
    }
    guideStartTsRef.current = null;
    guideLastElapsedRef.current = 0;
    if (mountedRef.current) {
      setGuideState(IDLE_GUIDE);
    }
  }, []);

  const stopAudition = useCallback(() => {
    playGenRef.current += 1;
    const src = audioSourceRef.current;
    audioSourceRef.current = null;
    if (src) {
      try {
        src.onended = null;
      } catch {
        // ignore
      }
      try {
        src.stop();
      } catch {
        // ignore already-stopped errors
      }
      try {
        src.disconnect?.();
      } catch {
        // ignore disconnect errors
      }
    }
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx) {
      try {
        Promise.resolve(ctx.close?.()).catch(() => {});
      } catch {
        // ignore close errors
      }
    }
    if (mountedRef.current) {
      setAuditionKey(null);
    }
  }, []);

  const abortActiveReader = useCallback(() => {
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore
      }
      activeReaderRef.current = null;
    }
  }, []);

  const cleanupAllResources = useCallback(() => {
    stopGuide();
    stopAudition();
    abortActiveReader();
    for (const timer of revokeTimersRef.current) {
      clearTimeout(timer);
    }
    revokeTimersRef.current.clear();
    for (const url of blobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    blobUrlsRef.current.clear();
  }, [stopGuide, stopAudition, abortActiveReader]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupAllResources();
    };
  }, [cleanupAllResources]);

  // Stop guide on tab hidden
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        stopGuide();
        stopAudition();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [stopGuide, stopAudition]);

  // Stop guide/audition and reset transient UI state on project switch
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      stopGuide();
      stopAudition();
      abortActiveReader();
      setSelectedCueId(null);
      setCharacterFilter("all");
      setStatusFilter("all");
      setPriorityFilter("all");
      setSearchQuery("");
      setErrorMsg(null);
      setNoticeMsg(null);
      setJsonText("");
      setPendingDeleteCueId(null);
      setPendingImportJson(null);
      setShareOpen(false);
      setEditOpen(false);
    }
  }, [projectId, stopGuide, stopAudition, abortActiveReader]);

  // Stop guide/audition when switching Fairlight views
  useEffect(() => {
    if (prevActiveViewRef.current !== activeView) {
      prevActiveViewRef.current = activeView;
      stopGuide();
      stopAudition();
    }
  }, [activeView, stopGuide, stopAudition]);

  // Stop guide/audition when collapsed
  useEffect(() => {
    if (!open) {
      stopGuide();
      stopAudition();
    }
  }, [open, stopGuide, stopAudition]);

  // LIFO Escape handlers for dialogs & share drawer
  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [shareOpen]);

  useEffect(() => {
    if (!pendingDeleteCueId) return;
    return registerModalEscapeHandler(() => {
      setPendingDeleteCueId(null);
    });
  }, [pendingDeleteCueId]);

  useEffect(() => {
    if (!pendingImportJson) return;
    return registerModalEscapeHandler(() => {
      setPendingImportJson(null);
    });
  }, [pendingImportJson]);

  const progress = useMemo(() => computeAdrProgress(state.cues), [state.cues]);

  const characters = useMemo(() => {
    const set = new Set<string>();
    for (const c of state.cues) set.add(c.character);
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ja"));
  }, [state.cues]);

  const filteredCues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.cues.filter((cue) => {
      if (characterFilter !== "all" && cue.character !== characterFilter) return false;
      if (statusFilter !== "all" && cue.status !== statusFilter) return false;
      if (priorityFilter !== "all" && cue.priority !== priorityFilter) return false;
      if (q.length > 0) {
        const hay = `${cue.id} ${cue.character} ${cue.dialogue} ${cue.directionNote}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.cues, characterFilter, statusFilter, priorityFilter, searchQuery]);

  const isFiltered =
    characterFilter !== "all" ||
    statusFilter !== "all" ||
    priorityFilter !== "all" ||
    searchQuery.trim().length > 0;

  const selectedCue: AdrCue | null = useMemo(() => {
    if (!selectedCueId) return state.cues[0] ?? null;
    return state.cues.find((c) => c.id === selectedCueId) ?? null;
  }, [state.cues, selectedCueId]);

  const effectiveSelectedCueId = selectedCue?.id ?? null;

  // Stop guide & audition immediately whenever effective selected cue changes or vanishes
  // (covers both explicit selection and implicit first-cue selection).
  useEffect(() => {
    if (
      prevEffectiveCueIdRef.current !== null &&
      prevEffectiveCueIdRef.current !== effectiveSelectedCueId
    ) {
      stopGuide();
      stopAudition();
    }
    prevEffectiveCueIdRef.current = effectiveSelectedCueId;
    if (selectedCueId && !state.cues.some((c) => c.id === selectedCueId)) {
      setSelectedCueId(state.cues[0]?.id ?? null);
    }
  }, [effectiveSelectedCueId, selectedCueId, state.cues, stopGuide, stopAudition]);

  const selectedPlan = useMemo(
    () => (selectedCue ? buildCompingPlan(selectedCue) : null),
    [selectedCue],
  );

  // Sync split midpoint & edit drafts when selected cue changes
  useEffect(() => {
    if (selectedCue) {
      const mid = Math.max(2, Math.round(cueDurationMs(selectedCue) / 2));
      setSplitMsInput(String(mid));
      setEditChar(selectedCue.character);
      setEditStartMs(String(selectedCue.startMs));
      setEditEndMs(String(selectedCue.endMs));
      setEditDialogue(selectedCue.dialogue);
      setEditDirection(selectedCue.directionNote);
      setEditPriority(selectedCue.priority);
    }
  }, [selectedCue?.id, selectedCue]);

  const handleStartGuide = useCallback(() => {
    if (!selectedCue) return;
    stopAudition();
    stopGuide();
    const dur = cueDurationMs(selectedCue);
    guideDurationRef.current = dur;
    guideLastElapsedRef.current = 0;
    guideStartTsRef.current = null;
    setGuideState(evaluatePrerollGuideState(0, dur, 0));

    const tick = (nowTs: number) => {
      if (!mountedRef.current) return;
      if (guideStartTsRef.current === null) {
        guideStartTsRef.current = nowTs;
      }
      const rawElapsed = nowTs - guideStartTsRef.current;
      const next = evaluatePrerollGuideState(
        rawElapsed,
        guideDurationRef.current,
        guideLastElapsedRef.current,
      );
      guideLastElapsedRef.current = next.clampedElapsedMs;
      setGuideState(next);
      if (next.finished) {
        rafIdRef.current = null;
        guideStartTsRef.current = null;
        return;
      }
      rafIdRef.current = requestAnimationFrame(tick);
    };

    if (typeof requestAnimationFrame === "function") {
      rafIdRef.current = requestAnimationFrame(tick);
    }
  }, [selectedCue, stopAudition, stopGuide]);

  const startPcmAudition = useCallback(
    async (key: string, pcm: Float32Array) => {
      if (auditionKey === key) {
        stopAudition();
        return;
      }
      stopGuide();
      stopAudition();
      const myGen = playGenRef.current + 1;
      playGenRef.current = myGen;

      const ctx = audioContextFactory ? audioContextFactory() : createDefaultAudioContext();
      if (!ctx) {
        setErrorMsg("この環境では音声再生デバイス（AudioContext）を利用できません。");
        return;
      }
      audioCtxRef.current = ctx;

      try {
        if (ctx.state === "suspended" && typeof ctx.resume === "function") {
          await ctx.resume();
        }
      } catch {
        // continue gracefully or stop if aborted
      }

      if (!mountedRef.current || playGenRef.current !== myGen) {
        if (audioCtxRef.current === ctx) {
          audioCtxRef.current = null;
        }
        try {
          Promise.resolve(ctx.close?.()).catch(() => {});
        } catch {
          // ignore
        }
        return;
      }

      try {
        const sr =
          Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : sampleRateHz;
        const buffer = ctx.createBuffer(1, Math.max(1, pcm.length), sr);
        const ch = buffer.getChannelData(0);
        const copyLen = Math.min(ch.length, pcm.length);
        for (let i = 0; i < copyLen; i += 1) {
          const v = pcm[i];
          ch[i] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
        }
        const source = ctx.createBufferSource() as AdrAudioSourceLike;
        source.buffer = buffer;
        source.connect(ctx.destination);
        audioSourceRef.current = source;
        setAuditionKey(key);
        setErrorMsg(null);
        source.onended = () => {
          if (playGenRef.current === myGen) {
            stopAudition();
          }
        };
        source.start(0);
      } catch {
        if (playGenRef.current === myGen) {
          stopAudition();
          setErrorMsg("試聴音声の再生開始に失敗しました。");
        }
      }
    },
    [auditionKey, audioContextFactory, sampleRateHz, stopAudition, stopGuide],
  );

  const downloadTextFile = useCallback((filename: string, content: string, mimeType: string) => {
    try {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      blobUrlsRef.current.add(url);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      const timer = setTimeout(() => {
        revokeTimersRef.current.delete(timer);
        if (blobUrlsRef.current.has(url)) {
          blobUrlsRef.current.delete(url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }
      }, URL_REVOKE_DELAY_MS);
      revokeTimersRef.current.add(timer);
      setNoticeMsg(`「${filename}」を書き出しました。`);
      setErrorMsg(null);
    } catch {
      setErrorMsg("ファイルのダウンロード生成に失敗しました。");
    }
  }, []);

  const handleResult = useCallback(
    (res: { ok: boolean; error: string | null }, okNotice?: string) => {
      if (!res.ok) {
        if (res.error) setErrorMsg(res.error);
        setNoticeMsg(null);
        return false;
      }
      setErrorMsg(null);
      if (okNotice) setNoticeMsg(okNotice);
      return true;
    },
    [],
  );

  const handleUndo = useCallback(() => {
    stopGuide();
    stopAudition();
    handleResult(adrCompingActions.undo(projectId), "直前の操作を取り消しました。");
  }, [projectId, stopGuide, stopAudition, handleResult]);

  const handleRedo = useCallback(() => {
    stopGuide();
    stopAudition();
    handleResult(adrCompingActions.redo(projectId), "操作をやり直しました。");
  }, [projectId, stopGuide, stopAudition, handleResult]);

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKeyEvent(e) || e.repeat || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    if (
      pendingDeleteCueId !== null ||
      pendingImportJson !== null ||
      hasActiveModalEscapeHandler()
    ) {
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) handleRedo();
      else handleUndo();
    }
  };

  const handleAddCue = () => {
    const startTrimmed = newStartMs.trim();
    const endTrimmed = newEndMs.trim();
    if (startTrimmed.length === 0 || endTrimmed.length === 0) {
      setErrorMsg("開始時刻と終了時刻（ms）を入力してください。");
      setNoticeMsg(null);
      return;
    }
    const start = Number(startTrimmed);
    const end = Number(endTrimmed);
    const res = adrCompingActions.addCue(projectId, {
      id: newCueId.trim() || undefined,
      character: newChar,
      startMs: start,
      endMs: end,
      dialogue: newDialogue,
      directionNote: newDirection,
      priority: newPriority,
    });
    if (handleResult(res, "収録キューを追加しました。")) {
      if (res.cueId) setSelectedCueId(res.cueId);
      setNewCueId("");
      setNewDialogue("");
      setNewDirection("");
    }
  };

  const handleExportJson = () => {
    const text = exportAdrPackJson(projectId, projectName);
    setJsonText(text);
    setShareOpen(true);
    downloadTextFile("adr-comping-pack.json", text, "application/json;charset=utf-8");
  };

  const requestImportJson = (rawText: string) => {
    if (rawText.trim().length === 0) {
      setErrorMsg("JSON テキストが空です。");
      setNoticeMsg(null);
      return;
    }
    const latestCueCount = getAdrProjectSnapshot(projectId).state.cues.length;
    if (latestCueCount > 0) {
      setPendingImportJson(rawText);
    } else {
      stopGuide();
      stopAudition();
      const res = importAdrPackJson(projectId, rawText);
      if (handleResult(res, "ADR セッションパックを取り込みました。")) {
        setJsonText("");
        setShareOpen(false);
      }
    }
  };

  const handleConfirmImport = () => {
    if (pendingImportJson === null) return;
    const raw = pendingImportJson;
    setPendingImportJson(null);
    stopGuide();
    stopAudition();
    const res = importAdrPackJson(projectId, raw);
    if (handleResult(res, "ADR セッションパックを取り込みました（受入側作品 ID を維持）。")) {
      setJsonText("");
      setShareOpen(false);
    }
  };

  const handleFileChange = (file: File | null) => {
    if (!file) return;
    abortActiveReader();
    if (file.size > MAX_ADR_JSON_BYTES) {
      setErrorMsg(
        `ファイルサイズが上限（${MAX_ADR_JSON_BYTES.toLocaleString("en-US")} bytes / 1 MiB）を超えています。`,
      );
      setNoticeMsg(null);
      return;
    }
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (!mountedRef.current || activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      const content = typeof reader.result === "string" ? reader.result : "";
      requestImportJson(content);
    };
    reader.onerror = () => {
      if (!mountedRef.current || activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      setErrorMsg("ファイルの読み込みに失敗しました。");
    };
    reader.readAsText(file);
  };

  const displayedAlert = errorMsg ?? recoveryNotice;

  return (
    <section
      aria-label="ADR 収録キュー管理・マルチテイク比較／コンピング"
      data-testid="fairlight-adr-comping-panel"
      data-open={open ? "true" : "false"}
      onKeyDown={handlePanelKeyDown}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${className}`}
    >
      {/* Header / Accordion toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-1.5">
        <button
          type="button"
          data-testid="adr-comping-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-[220px] flex-1 items-center gap-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)]"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Mic className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">ADR 収録キュー管理・マルチテイク比較／コンピング</span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="adr-local-preview-badge"
            className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
          >
            ローカル試聴・シミュレーション再生
          </span>
          <span className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
            {progress.totalCount} 件 / 採用 {progress.approvalPercent}%
          </span>
          {open && (
            <>
              <button
                type="button"
                data-testid="adr-undo-btn"
                disabled={!canUndo}
                onClick={handleUndo}
                aria-label="ADR 操作を取り消す"
                title={`取り消し（履歴 ${historyCount} 段）`}
                className={BTN_CLASS}
              >
                <Undo2 className="h-3 w-3" />
                {!compact && <span>戻す</span>}
              </button>
              <button
                type="button"
                data-testid="adr-redo-btn"
                disabled={!canRedo}
                onClick={handleRedo}
                aria-label="ADR 操作をやり直す"
                className={BTN_CLASS}
              >
                <Redo2 className="h-3 w-3" />
                {!compact && <span>やり直し</span>}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Single role="alert" surface visible in both collapsed (recoveryNotice) and expanded states */}
      {displayedAlert && (
        <div
          role="alert"
          data-testid="adr-comping-alert"
          className="flex items-start justify-between gap-2 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{displayedAlert}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              adrCompingActions.dismissRecoveryNotice(projectId);
            }}
            className={BTN_CLASS}
          >
            閉じる
          </button>
        </div>
      )}

      {open && (
        <div className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] p-2.5">
          {!displayedAlert && noticeMsg && (
            <div
              data-testid="adr-comping-notice"
              className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              {noticeMsg}
            </div>
          )}

          {/* Top Toolbar: Timebase, Progress, Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span className="whitespace-nowrap">タイムベース</span>
                <select
                  data-testid="adr-timebase-select"
                  aria-label="タイムベース"
                  value={state.timebase.presetId}
                  onChange={(e) => {
                    const preset = ADR_TIMEBASE_PRESETS.find((p) => p.id === e.target.value);
                    if (!preset) return;
                    handleResult(
                      adrCompingActions.setTimebase(projectId, {
                        presetId: preset.id as AdrTimebaseId,
                        dropFrame: preset.defaultDropFrame,
                      }),
                    );
                  }}
                  className={SELECT_CLASS}
                >
                  {ADR_TIMEBASE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-wrap items-center gap-2 text-[10px] tabular-nums text-[var(--text-secondary)]">
                <span>
                  採用:{" "}
                  <strong className="text-[var(--text-primary)]">{progress.approvedCount}</strong> /{" "}
                  {progress.totalCount} ({progress.approvalPercent}%)
                </span>
                <span>収録済: {progress.recordedCount}</span>
                <span>必須残: {progress.requiredRemainingCount}</span>
                {isFiltered && (
                  <span className="text-[var(--tone-cyan-fg)]">
                    表示 {filteredCues.length} / 全 {progress.totalCount} 件
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="adr-load-demo-btn"
                onClick={() => {
                  stopGuide();
                  stopAudition();
                  handleResult(
                    adrCompingActions.loadDemoCues(projectId),
                    "デモ台本（3 キュー）を読み込みました。",
                  );
                }}
                className={BTN_CLASS}
              >
                デモ台本を読込
              </button>
              <button
                type="button"
                data-testid="adr-export-md-btn"
                onClick={() =>
                  downloadTextFile(
                    "adr-cue-sheet.md",
                    exportAdrCueSheetMarkdown(projectName, filteredCues, state.timebase),
                    "text/markdown;charset=utf-8",
                  )
                }
                className={BTN_CLASS}
              >
                <FileText className="h-3 w-3" />
                <span>台本 MD</span>
              </button>
              <button
                type="button"
                data-testid="adr-export-csv-btn"
                onClick={() =>
                  downloadTextFile(
                    "adr-cue-sheet.csv",
                    exportAdrCueSheetCsv(projectName, filteredCues, state.timebase),
                    "text/csv;charset=utf-8",
                  )
                }
                className={BTN_CLASS}
              >
                <FileSpreadsheet className="h-3 w-3" />
                <span>シート CSV</span>
              </button>
              <button
                type="button"
                data-testid="adr-share-toggle-btn"
                onClick={() => setShareOpen((v) => !v)}
                className={BTN_CLASS}
              >
                <Share2 className="h-3 w-3" />
                <span>JSON 共有</span>
              </button>
            </div>
          </div>

          {/* Progress bar */}
          <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--meter-track-bg)]">
            <div
              className="h-full bg-[var(--status-ok)] transition-all"
              style={{ width: `${Math.max(0, Math.min(100, progress.approvalPercent))}%` }}
            />
          </div>

          {/* JSON Share Drawer */}
          {shareOpen && (
            <div
              data-testid="adr-share-drawer"
              className="flex flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                  ADR セッション JSON パック往復（上限 1 MiB・厳密原子検証）
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button type="button" onClick={handleExportJson} className={BTN_CLASS}>
                    <Download className="h-3 w-3" />
                    <span>書き出し</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => jsonFileInputRef.current?.click()}
                    className={BTN_CLASS}
                  >
                    <Upload className="h-3 w-3" />
                    <span>ファイル選択</span>
                  </button>
                  <input
                    ref={jsonFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      e.target.value = "";
                      handleFileChange(f);
                    }}
                  />
                </div>
              </div>
              <textarea
                aria-label="ADR 共有 JSON"
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                rows={3}
                placeholder="JSON パックを貼り付けて「取り込み」を押すか、「書き出し」で生成"
                className="w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] p-1.5 font-mono text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
              />
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => setShareOpen(false)} className={BTN_CLASS}>
                  閉じる
                </button>
                <button
                  type="button"
                  data-testid="adr-import-json-btn"
                  disabled={jsonText.trim().length === 0}
                  onClick={() => requestImportJson(jsonText)}
                  className={PRIMARY_BTN_CLASS}
                >
                  取り込み
                </button>
              </div>
            </div>
          )}

          {/* Filters + Search */}
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
            <select
              aria-label="キャラクターフィルタ"
              value={characterFilter}
              onChange={(e) => setCharacterFilter(e.target.value)}
              className={SELECT_CLASS}
            >
              <option value="all">全キャラクター</option>
              {characters.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
            <select
              aria-label="状態フィルタ"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | AdrCueStatus)}
              className={SELECT_CLASS}
            >
              <option value="all">全状態</option>
              {ADR_CUE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {ADR_CUE_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
            <select
              aria-label="優先度フィルタ"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as "all" | AdrCuePriority)}
              className={SELECT_CLASS}
            >
              <option value="all">全優先度</option>
              {ADR_CUE_PRIORITIES.map((pr) => (
                <option key={pr} value={pr}>
                  {ADR_CUE_PRIORITY_LABELS[pr]}
                </option>
              ))}
            </select>
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]" />
              <input
                type="text"
                aria-label="キュー検索"
                placeholder="ID・セリフ・演技メモ検索"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                }}
                className={`${INPUT_CLASS} w-full pl-6`}
              />
            </div>
          </div>

          {/* Add New Cue Form */}
          <div className="grid grid-cols-1 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 sm:grid-cols-2 lg:grid-cols-6">
            <input
              type="text"
              aria-label="新規キューID"
              placeholder="ID (例: ADR-010)"
              value={newCueId}
              onChange={(e) => setNewCueId(e.target.value)}
              className={INPUT_CLASS}
            />
            <input
              type="text"
              aria-label="新規キャラクター名"
              placeholder="キャラクター名 *"
              value={newChar}
              onChange={(e) => setNewChar(e.target.value)}
              className={INPUT_CLASS}
            />
            <input
              type="number"
              aria-label="新規開始ms"
              placeholder="開始 ms"
              min={0}
              value={newStartMs}
              onChange={(e) => setNewStartMs(e.target.value)}
              className={INPUT_CLASS}
            />
            <input
              type="number"
              aria-label="新規終了ms"
              placeholder="終了 ms"
              min={1}
              value={newEndMs}
              onChange={(e) => setNewEndMs(e.target.value)}
              className={INPUT_CLASS}
            />
            <select
              aria-label="新規優先度"
              value={newPriority}
              onChange={(e) => setNewPriority(e.target.value as AdrCuePriority)}
              className={SELECT_CLASS}
            >
              {ADR_CUE_PRIORITIES.map((pr) => (
                <option key={pr} value={pr}>
                  {ADR_CUE_PRIORITY_LABELS[pr]}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="adr-add-cue-btn"
              onClick={handleAddCue}
              className={PRIMARY_BTN_CLASS}
            >
              <Plus className="h-3 w-3" />
              <span>キュー追加</span>
            </button>
            <input
              type="text"
              aria-label="新規セリフ本文"
              placeholder="セリフ本文 *"
              value={newDialogue}
              onChange={(e) => setNewDialogue(e.target.value)}
              className={`${INPUT_CLASS} sm:col-span-2 lg:col-span-3`}
            />
            <input
              type="text"
              aria-label="新規演技メモ"
              placeholder="演技演出メモ（任意）"
              value={newDirection}
              onChange={(e) => setNewDirection(e.target.value)}
              className={`${INPUT_CLASS} sm:col-span-2 lg:col-span-3`}
            />
          </div>

          {/* Cue List */}
          <div className="w-full overflow-x-auto rounded-[2px] border border-[var(--border-subtle)]">
            {filteredCues.length === 0 ? (
              <div className="px-3 py-4 text-center text-[10px] text-[var(--text-muted)]">
                該当する収録キューがありません。「キュー追加」または「デモ台本を読込」から始められます。
              </div>
            ) : (
              <table className="w-full table-auto border-collapse text-left text-[10px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                    <th className="px-1.5 py-1 font-medium sm:px-2">ID</th>
                    <th className="px-1.5 py-1 font-medium sm:px-2">キャラ</th>
                    <th className="hidden px-2 py-1 font-medium sm:table-cell">タイムコード</th>
                    <th className="px-1.5 py-1 font-medium sm:px-2">セリフ</th>
                    <th className="px-1.5 py-1 font-medium sm:px-2">状態</th>
                    <th className="hidden px-2 py-1 font-medium md:table-cell">テイク</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCues.map((cue) => {
                    const active = selectedCue?.id === cue.id;
                    return (
                      <tr
                        key={cue.id}
                        data-testid={`adr-cue-row-${cue.id}`}
                        onClick={() => {
                          stopGuide();
                          stopAudition();
                          setSelectedCueId(cue.id);
                        }}
                        className={`cursor-pointer border-b border-[var(--border-subtle)] transition-colors ${
                          active ? "bg-[var(--accent-tint)]" : "hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <td className="whitespace-nowrap px-1.5 py-1 font-mono text-[var(--text-primary)] sm:px-2">
                          {cue.id}
                        </td>
                        <td className="max-w-[72px] truncate px-1.5 py-1 text-[var(--text-primary)] sm:max-w-none sm:whitespace-nowrap sm:px-2">
                          {cue.character}
                        </td>
                        <td className="hidden whitespace-nowrap px-2 py-1 font-mono tabular-nums text-[var(--text-secondary)] sm:table-cell">
                          {formatAdrTimecode(cue.startMs, state.timebase)} –{" "}
                          {formatAdrTimecode(cue.endMs, state.timebase)}
                        </td>
                        <td className="max-w-[110px] truncate px-1.5 py-1 text-[var(--text-primary)] sm:max-w-[260px] sm:px-2">
                          {cue.dialogue}
                        </td>
                        <td className="whitespace-nowrap px-1.5 py-1 sm:px-2">
                          <span
                            className={`rounded-[2px] border px-1 py-0.5 text-[10px] ${statusBadgeClass(cue.status)}`}
                          >
                            {ADR_CUE_STATUS_LABELS[cue.status]}
                          </span>
                        </td>
                        <td className="hidden whitespace-nowrap px-2 py-1 tabular-nums text-[var(--text-secondary)] md:table-cell">
                          {cue.takes.length}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Selected Cue Detail: Guide + Multi-Take + Swipe Comping */}
          {selectedCue && selectedPlan && (
            <div className="flex flex-col gap-2.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-2.5">
              {/* Cue Header & Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                    {selectedCue.id}
                  </span>
                  <span className="text-[11px] font-semibold text-[var(--tone-cyan-fg)]">
                    {selectedCue.character}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                    {formatAdrTimecode(selectedCue.startMs, state.timebase)} →{" "}
                    {formatAdrTimecode(selectedCue.endMs, state.timebase)} (
                    {cueDurationMs(selectedCue)}ms)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label="選択キュー状態"
                    value={selectedCue.status}
                    onChange={(e) =>
                      handleResult(
                        adrCompingActions.updateCue(projectId, selectedCue.id, {
                          status: e.target.value as AdrCueStatus,
                        }),
                      )
                    }
                    className={SELECT_CLASS}
                  >
                    {ADR_CUE_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {ADR_CUE_STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="adr-guide-toggle-btn"
                    onClick={() => {
                      if (guideState.phase === "preroll" || guideState.phase === "rec") {
                        stopGuide();
                      } else {
                        handleStartGuide();
                      }
                    }}
                    className={BTN_CLASS}
                  >
                    {guideState.phase === "preroll" || guideState.phase === "rec" ? (
                      <>
                        <Square className="h-3 w-3" />
                        <span>ガイド停止</span>
                      </>
                    ) : (
                      <>
                        <Play className="h-3 w-3" />
                        <span>プリロール再生 (3-2-1)</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid="adr-edit-cue-toggle-btn"
                    onClick={() => setEditOpen((v) => !v)}
                    className={BTN_CLASS}
                  >
                    <span>{editOpen ? "編集を閉じる" : "編集"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDeleteCueId(selectedCue.id)}
                    className={DANGER_BTN_CLASS}
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>削除</span>
                  </button>
                </div>
              </div>

              {editOpen && (
                <div
                  data-testid="adr-edit-cue-form"
                  className="grid grid-cols-1 gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 sm:grid-cols-2 lg:grid-cols-6"
                >
                  <input
                    type="text"
                    aria-label="編集キャラクター名"
                    value={editChar}
                    onChange={(e) => setEditChar(e.target.value)}
                    placeholder="キャラクター名"
                    className={INPUT_CLASS}
                  />
                  <input
                    type="number"
                    aria-label="編集開始ms"
                    min={0}
                    value={editStartMs}
                    onChange={(e) => setEditStartMs(e.target.value)}
                    placeholder="開始 ms"
                    className={INPUT_CLASS}
                  />
                  <input
                    type="number"
                    aria-label="編集終了ms"
                    min={1}
                    value={editEndMs}
                    onChange={(e) => setEditEndMs(e.target.value)}
                    placeholder="終了 ms"
                    className={INPUT_CLASS}
                  />
                  <select
                    aria-label="編集優先度"
                    value={editPriority}
                    onChange={(e) => setEditPriority(e.target.value as AdrCuePriority)}
                    className={SELECT_CLASS}
                  >
                    {ADR_CUE_PRIORITIES.map((pr) => (
                      <option key={pr} value={pr}>
                        {ADR_CUE_PRIORITY_LABELS[pr]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="adr-save-cue-edit-btn"
                    onClick={() => {
                      const sTrim = editStartMs.trim();
                      const eTrim = editEndMs.trim();
                      if (sTrim.length === 0 || eTrim.length === 0) {
                        setErrorMsg("開始時刻と終了時刻（ms）を入力してください。");
                        setNoticeMsg(null);
                        return;
                      }
                      stopGuide();
                      stopAudition();
                      const res = adrCompingActions.updateCue(projectId, selectedCue.id, {
                        character: editChar,
                        startMs: Number(sTrim),
                        endMs: Number(eTrim),
                        dialogue: editDialogue,
                        directionNote: editDirection,
                        priority: editPriority,
                      });
                      if (handleResult(res, "キュー内容を更新しました（区間自動再正規化）。")) {
                        setEditOpen(false);
                      }
                    }}
                    className={`${PRIMARY_BTN_CLASS} lg:col-span-2`}
                  >
                    変更を保存
                  </button>
                  <input
                    type="text"
                    aria-label="編集セリフ本文"
                    value={editDialogue}
                    onChange={(e) => setEditDialogue(e.target.value)}
                    placeholder="セリフ本文"
                    className={`${INPUT_CLASS} sm:col-span-2 lg:col-span-3`}
                  />
                  <input
                    type="text"
                    aria-label="編集演技メモ"
                    value={editDirection}
                    onChange={(e) => setEditDirection(e.target.value)}
                    placeholder="演技演出メモ"
                    className={`${INPUT_CLASS} sm:col-span-2 lg:col-span-3`}
                  />
                </div>
              )}

              <div className="text-[11px] text-[var(--text-primary)]">{selectedCue.dialogue}</div>
              {selectedCue.directionNote && (
                <div className="text-[10px] text-[var(--text-secondary)]">
                  演技メモ: {selectedCue.directionNote}
                </div>
              )}

              {/* Visual Countdown & Streamer Guide */}
              <div
                data-testid="adr-preroll-guide"
                data-phase={guideState.phase}
                className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-2"
              >
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-semibold text-[var(--canvas-hud-fg)]">
                    {guideState.phase === "preroll"
                      ? `プリロール: ${guideState.countdownNumber ?? ""}`
                      : guideState.phase === "rec"
                        ? "REC 収録ガイド進行中"
                        : guideState.phase === "complete"
                          ? "ガイド完了"
                          : "ストリーマーガイド待機中"}
                  </span>
                  <span className="font-mono tabular-nums text-[var(--canvas-hud-muted)]">
                    {Math.round(guideState.clampedElapsedMs)} / {guideState.totalDurationMs} ms
                  </span>
                </div>
                <div className="relative h-3 w-full overflow-hidden rounded-[2px] bg-[var(--meter-track-bg)]">
                  {/* Streamer bar moving left -> right during preroll */}
                  {guideState.phase === "preroll" && (
                    <div
                      className="absolute top-0 bottom-0 w-1 bg-[var(--status-warn)]"
                      style={{ left: `${Math.min(99, guideState.streamerProgress * 100)}%` }}
                    />
                  )}
                  {guideState.phase === "rec" && (
                    <div
                      className="h-full bg-[var(--status-danger)]"
                      style={{ width: `${Math.min(100, guideState.recProgress * 100)}%` }}
                    />
                  )}
                  {guideState.phase === "complete" && (
                    <div className="h-full w-full bg-[var(--status-ok)]" />
                  )}
                </div>
              </div>

              {/* Multi-Take Manager */}
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                    テイク一覧（{selectedCue.takes.length} / {MAX_ADR_TAKES_PER_CUE} 件）
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      aria-label="新規テイクメモ"
                      placeholder="テイクメモ（任意）"
                      value={newTakeMemo}
                      onChange={(e) => setNewTakeMemo(e.target.value)}
                      className={`${INPUT_CLASS} w-[160px]`}
                    />
                    <button
                      type="button"
                      data-testid="adr-add-take-btn"
                      disabled={selectedCue.takes.length >= MAX_ADR_TAKES_PER_CUE}
                      onClick={() => {
                        const res = adrCompingActions.addTake(projectId, selectedCue.id, {
                          memo: newTakeMemo,
                        });
                        if (handleResult(res, "テイクを追加しました。")) {
                          setNewTakeMemo("");
                        }
                      }}
                      className={BTN_CLASS}
                    >
                      <Plus className="h-3 w-3" />
                      <span>テイク追加</span>
                    </button>
                  </div>
                </div>

                {selectedCue.takes.length === 0 ? (
                  <div className="rounded-[2px] border border-dashed border-[var(--border-default)] p-2 text-center text-[10px] text-[var(--text-muted)]">
                    未収録／未割当です。「テイク追加」から複数テイクを登録できます。
                  </div>
                ) : (
                  <div className="flex flex-col gap-1">
                    {selectedCue.takes.map((take) => {
                      const wave = buildTakeWaveformPreview(take, 40);
                      const playKey = `take:${selectedCue.id}:${take.id}`;
                      const isPlaying = auditionKey === playKey;
                      return (
                        <div
                          key={take.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                              {take.label}
                            </span>
                            <fieldset
                              className="m-0 flex items-center gap-0.5 border-0 p-0"
                              aria-label={`${take.label} 星評価`}
                            >
                              {[1, 2, 3, 4, 5].map((star) => (
                                <button
                                  key={star}
                                  type="button"
                                  aria-label={`${take.label} を星 ${star} に評価`}
                                  onClick={() =>
                                    handleResult(
                                      adrCompingActions.updateTake(
                                        projectId,
                                        selectedCue.id,
                                        take.id,
                                        {
                                          starRating: star,
                                        },
                                      ),
                                    )
                                  }
                                  className="p-0.5 text-[var(--text-muted)] hover:text-[var(--status-warn)]"
                                >
                                  <Star
                                    className={`h-3 w-3 ${
                                      star <= take.starRating
                                        ? "fill-[var(--status-warn)] text-[var(--status-warn)]"
                                        : ""
                                    }`}
                                  />
                                </button>
                              ))}
                            </fieldset>
                            <svg
                              width="120"
                              height="20"
                              viewBox="0 0 120 20"
                              className="shrink-0 rounded-[2px] bg-[var(--meter-well-bg)]"
                              aria-hidden="true"
                            >
                              {wave.map((amp, binIdx) => {
                                const h = Math.max(2, Math.round(amp * 16));
                                const barId = `b${binIdx}`;
                                return (
                                  <rect
                                    key={barId}
                                    x={binIdx * 3}
                                    y={10 - h / 2}
                                    width={2}
                                    height={h}
                                    className="fill-[var(--tone-cyan-fg)]"
                                  />
                                );
                              })}
                            </svg>
                            <input
                              type="text"
                              aria-label={`${take.label} メモ`}
                              value={take.memo}
                              placeholder="メモ"
                              onChange={(e) =>
                                handleResult(
                                  adrCompingActions.updateTake(projectId, selectedCue.id, take.id, {
                                    memo: e.target.value,
                                  }),
                                )
                              }
                              className={`${INPUT_CLASS} w-[130px]`}
                            />
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                void startPcmAudition(
                                  playKey,
                                  synthesizeTakePcm(take, sampleRateHz),
                                );
                              }}
                              className={BTN_CLASS}
                            >
                              {isPlaying ? (
                                <Square className="h-3 w-3" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                              <span>{isPlaying ? "停止" : "試聴"}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`${take.label} を削除`}
                              onClick={() => {
                                stopAudition();
                                handleResult(
                                  adrCompingActions.deleteTake(projectId, selectedCue.id, take.id),
                                  `${take.label} を削除し、参照区間を再割当しました。`,
                                );
                              }}
                              className={DANGER_BTN_CLASS}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Swipe Comping Editor */}
              <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                    スワイプコンピング区間（{selectedPlan.segments.length} 区間 /
                    隙間・重複ゼロ検証: {selectedPlan.hasGapOrOverlap ? "不整合" : "OK"}）
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="number"
                      aria-label="区間分割位置ms"
                      value={splitMsInput}
                      onChange={(e) => setSplitMsInput(e.target.value)}
                      className={`${INPUT_CLASS} w-[80px]`}
                    />
                    <button
                      type="button"
                      data-testid="adr-split-segment-btn"
                      onClick={() => {
                        const raw = splitMsInput.trim();
                        if (raw.length === 0) {
                          setErrorMsg("分割位置（ms）を入力してください。");
                          setNoticeMsg(null);
                          return;
                        }
                        handleResult(
                          adrCompingActions.splitSegment(projectId, selectedCue.id, Number(raw)),
                          "コンピング区間を分割しました。",
                        );
                      }}
                      className={BTN_CLASS}
                    >
                      <Scissors className="h-3 w-3" />
                      <span>分割 (ms)</span>
                    </button>
                    <button
                      type="button"
                      data-testid="adr-play-comp-btn"
                      disabled={selectedCue.takes.length === 0}
                      onClick={() => {
                        void startPcmAudition(
                          `comp:${selectedCue.id}`,
                          renderCompPcm(selectedCue, sampleRateHz),
                        );
                      }}
                      className={PRIMARY_BTN_CLASS}
                    >
                      {auditionKey === `comp:${selectedCue.id}` ? (
                        <>
                          <Square className="h-3 w-3" />
                          <span>採用版停止</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" />
                          <span>採用版を試聴</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Visual Comp Bar */}
                <div className="flex h-6 w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)]">
                  {selectedPlan.segments.map((seg, i) => {
                    const pct =
                      selectedPlan.durationMs > 0
                        ? (seg.durationMs / selectedPlan.durationMs) * 100
                        : 100;
                    const bgClass =
                      i % 2 === 0
                        ? "bg-[var(--tone-blue-bg-strong)] text-[var(--tone-blue-fg)]"
                        : "bg-[var(--tone-purple-bg-strong)] text-[var(--tone-purple-fg)]";
                    return (
                      <div
                        key={seg.segmentId}
                        style={{ width: `${pct}%` }}
                        className={`flex min-w-0 items-center justify-center truncate border-r border-[var(--border-default)] px-1 text-[10px] font-medium last:border-r-0 ${bgClass}`}
                      >
                        {seg.takeLabel}
                      </div>
                    );
                  })}
                </div>

                {/* Segment Rows */}
                <div className="flex flex-col gap-1">
                  {selectedPlan.segments.map((seg, i) => {
                    const prevLen = i > 0 ? selectedPlan.segments[i - 1].durationMs : 0;
                    const maxCf =
                      i === 0
                        ? 0
                        : clampCrossfadeForBoundary(MAX_ADR_CROSSFADE_MS, prevLen, seg.durationMs)
                            .value;
                    return (
                      <div
                        key={seg.segmentId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                            #{i + 1} {seg.startMs}–{seg.endMs}ms
                          </span>
                          <select
                            aria-label={`区間 ${i + 1} の採用テイク`}
                            disabled={selectedCue.takes.length === 0}
                            value={seg.takeId ?? ""}
                            onChange={(e) =>
                              handleResult(
                                adrCompingActions.assignSegmentTake(
                                  projectId,
                                  selectedCue.id,
                                  seg.segmentId,
                                  e.target.value,
                                ),
                              )
                            }
                            className={SELECT_CLASS}
                          >
                            {selectedCue.takes.length === 0 && <option value="">未割当</option>}
                            {selectedCue.takes.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.label} ({"★".repeat(t.starRating)})
                              </option>
                            ))}
                          </select>
                          {i > 0 && (
                            <label className="flex items-center gap-1 text-[var(--text-secondary)]">
                              <span className="whitespace-nowrap">境界</span>
                              <input
                                type="number"
                                aria-label={`区間 ${i + 1} 開始境界ms`}
                                value={seg.startMs}
                                onChange={(e) => {
                                  const raw = e.target.value.trim();
                                  if (raw.length === 0) return;
                                  handleResult(
                                    adrCompingActions.moveSegmentBoundary(
                                      projectId,
                                      selectedCue.id,
                                      i,
                                      Number(raw),
                                    ),
                                  );
                                }}
                                className={`${INPUT_CLASS} w-[68px] font-mono tabular-nums`}
                              />
                              <span className="whitespace-nowrap">XF</span>
                              <input
                                type="range"
                                aria-label={`区間 ${i + 1} クロスフェードms`}
                                min={0}
                                max={Math.max(0, maxCf)}
                                value={seg.crossfadeMs}
                                onChange={(e) =>
                                  handleResult(
                                    adrCompingActions.setSegmentCrossfade(
                                      projectId,
                                      selectedCue.id,
                                      seg.segmentId,
                                      Number(e.target.value),
                                    ),
                                  )
                                }
                                className="st-range w-[64px]"
                              />
                              <span className="font-mono tabular-nums">{seg.crossfadeMs}ms</span>
                            </label>
                          )}
                          {seg.paddedSilenceMs > 0 && (
                            <span className="text-[var(--tone-amber-fg)]">
                              短尺無音 +{seg.paddedSilenceMs}ms
                            </span>
                          )}
                        </div>
                        {i < selectedPlan.segments.length - 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              handleResult(
                                adrCompingActions.mergeSegment(projectId, selectedCue.id, i),
                                "隣接区間を統合しました。",
                              )
                            }
                            className={BTN_CLASS}
                          >
                            次と統合
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Delete Cue Confirmation Modal */}
          {pendingDeleteCueId && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="キュー削除の確認"
              className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
            >
              <div className="flex w-full max-w-[360px] flex-col gap-3 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
                <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                  キュー「{pendingDeleteCueId}」を削除しますか？
                </div>
                <p className="text-[10px] text-[var(--text-secondary)]">
                  関連するテイクとコンピング区間も削除されます（取り消しで復元可能）。
                </p>
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingDeleteCueId(null)}
                    className={BTN_CLASS}
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    data-testid="adr-confirm-delete-btn"
                    onClick={() => {
                      const target = pendingDeleteCueId;
                      setPendingDeleteCueId(null);
                      stopGuide();
                      stopAudition();
                      handleResult(
                        adrCompingActions.deleteCue(projectId, target),
                        "キューを削除しました。",
                      );
                    }}
                    className={DANGER_BTN_CLASS}
                  >
                    削除する
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Import Overwrite Confirmation Modal */}
          {pendingImportJson !== null && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="JSON パック全置換の確認"
              className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
            >
              <div className="flex w-full max-w-[380px] flex-col gap-3 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
                <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                  現在の収録キューを全置換して取り込みますか？
                </div>
                <p className="text-[10px] text-[var(--text-secondary)]">
                  現在の作品（{state.cues.length} 件）のデータをパック内容で置き換えます。作品 ID
                  は維持され、検証失敗時は既存データを一切変更しません。
                </p>
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingImportJson(null)}
                    className={BTN_CLASS}
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    data-testid="adr-confirm-import-btn"
                    onClick={handleConfirmImport}
                    className={PRIMARY_BTN_CLASS}
                  >
                    全置換して取り込む
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
