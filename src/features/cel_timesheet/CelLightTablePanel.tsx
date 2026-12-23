import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Lock,
  Pause,
  Pin,
  Play,
  RotateCcw,
  Share2,
  Trash2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  ARC_SNAP_OPTIONS,
  buildFlipbookSequence,
  computeArcSnap,
  computeOnionSkinLayers,
  exportLightTableCsv,
  exportLightTableMarkdown,
  exportLightTablePackJson,
  exportLightTableSvg,
  fmtFinite,
  MAX_LT_FLIPBOOK_FPS,
  MAX_LT_LABEL_LEN,
  MAX_LT_OFFSET,
  MAX_LT_ONION_RANGE,
  MAX_LT_OPACITY,
  MAX_LT_PACK_BYTES,
  MAX_LT_PIN_OPACITY,
  MAX_LT_PINS,
  MAX_LT_ROTATION,
  MAX_LT_SCALE,
  MIN_LT_FLIPBOOK_FPS,
  MIN_LT_OFFSET,
  MIN_LT_ONION_RANGE,
  MIN_LT_OPACITY,
  MIN_LT_PIN_OPACITY,
  MIN_LT_ROTATION,
  MIN_LT_SCALE,
  normalizeLightTableProjectId,
  type OnionDecayCurve,
  type PinTintRole,
} from "./celLightTableEngine";
import { celLightTableActions, useCelLightTableState } from "./celLightTableStore";
import type { CelSheetLayerItem } from "./celTimesheetStore";
import { resolveVisibleCellAtFrame } from "./celTimesheetStore";

const USE_ISO_LAYOUT_EFFECT = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const OPAQUE_DISABLED_BTN =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type ExportFormat = "json" | "svg" | "csv" | "markdown";

export interface LightTableExternalFeedback {
  readonly seq: number;
  readonly tone: "ok" | "error";
  readonly message: string;
}

export interface CelLightTablePanelProps {
  readonly projectId?: string | null;
  readonly layers: readonly CelSheetLayerItem[];
  readonly totalFrames: number;
  readonly currentSourceFrame: number;
  readonly externalFeedback?: LightTableExternalFeedback | null;
  /** 共通再生バー操作など外部からパラパラ再生停止を要求するための通し番号 */
  readonly stopFlipbookSignal?: number;
  /** パラパラ再生状態変化通知（親の共通再生と排他制御する場合用） */
  readonly onFlipbookPlayingChange?: (playing: boolean) => void;
}

interface PendingDownload {
  readonly timerId: ReturnType<typeof setTimeout>;
  readonly url: string;
}

function getEventRepeat(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  return Boolean(event.repeat || ("nativeEvent" in event && event.nativeEvent?.repeat));
}

function roleStrokeCssVar(role: PinTintRole | "current"): string {
  switch (role) {
    case "prev":
      return "var(--tone-cyan-fg)";
    case "next":
      return "var(--tone-amber-fg)";
    case "current":
      return "var(--status-ok)";
    default:
      return "var(--text-secondary)";
  }
}

function roleBadgeClass(role: PinTintRole | "current"): string {
  switch (role) {
    case "prev":
      return "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]";
    case "next":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "current":
      return "border-[var(--status-ok)] bg-[var(--toast-success-bg)] text-[var(--status-ok)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

function roleLabel(role: PinTintRole | "current"): string {
  switch (role) {
    case "prev":
      return "前・過去";
    case "next":
      return "後・未来";
    case "current":
      return "現在";
    default:
      return "中立";
  }
}

function summarizeFrameShort(layers: readonly CelSheetLayerItem[], frame: number): string {
  const parts: string[] = [];
  for (const layer of layers) {
    const info = resolveVisibleCellAtFrame(layer, frame);
    if (info.cellKey !== null) parts.push(`${layer.name}:${info.label}`);
  }
  return parts.length > 0 ? parts.slice(0, 2).join(" / ") : "空セル";
}

function getRafFns(): {
  req: ((cb: FrameRequestCallback) => number) | null;
  cancel: ((id: number) => void) | null;
} {
  const g = globalThis as {
    requestAnimationFrame?: (cb: FrameRequestCallback) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  return {
    req: typeof g.requestAnimationFrame === "function" ? g.requestAnimationFrame.bind(g) : null,
    cancel: typeof g.cancelAnimationFrame === "function" ? g.cancelAnimationFrame.bind(g) : null,
  };
}

export function CelLightTablePanel({
  projectId,
  layers,
  totalFrames,
  currentSourceFrame,
  externalFeedback,
  stopFlipbookSignal = 0,
  onFlipbookPlayingChange,
}: CelLightTablePanelProps) {
  const normProjectId = normalizeLightTableProjectId(projectId);
  const lt = useCelLightTableState(normProjectId);
  const settings = lt.settings;
  const pins = lt.pins;
  const selectedPin = useMemo(
    () => pins.find((p) => p.pinId === lt.selectedPinId) ?? pins[0] ?? null,
    [pins, lt.selectedPinId],
  );

  // Local UI state
  const [pinFrameDraft, setPinFrameDraft] = useState(String(Math.max(1, currentSourceFrame + 1)));
  const [pinLabelDraft, setPinLabelDraft] = useState("");
  const [selectedLabelDraft, setSelectedLabelDraft] = useState(selectedPin?.label ?? "");
  const [activeDraftField, setActiveDraftField] = useState<
    "add-frame" | "add-label" | "edit-label" | null
  >(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [lastHandledExtSeq, setLastHandledExtSeq] = useState<number>(0);

  // Arc snap controls
  const [arcPinAId, setArcPinAId] = useState<string>("");
  const [arcPinBId, setArcPinBId] = useState<string>("");
  const [arcRatioId, setArcRatioId] = useState<"one-third" | "half" | "two-thirds">("half");
  const [showArcGuide, setShowArcGuide] = useState<boolean>(true);

  // Modals / Drawers
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("json");
  const [shareText, setShareText] = useState("");
  const [importBusy, setImportBusy] = useState(false);

  // Flipbook ephemeral state (NEVER mutates celTimesheetStore.currentFrame)
  const [flipbookPlaying, setFlipbookPlaying] = useState(false);
  const [flipbookStepIdx, setFlipbookStepIdx] = useState<number | null>(null);

  const rafIdRef = useRef<number | null>(null);
  const lastRafTimeRef = useRef<number | null>(null);
  const accumMsRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const addFrameInputRef = useRef<HTMLInputElement | null>(null);
  const addLabelInputRef = useRef<HTMLInputElement | null>(null);
  const editLabelInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const importReqTokenRef = useRef(0);
  const pendingDownloadsRef = useRef<PendingDownload[]>([]);
  const mountedRef = useRef(true);
  const prevProjectIdRef = useRef(normProjectId);
  const prevStopSignalRef = useRef(stopFlipbookSignal);

  const flipbookSequence = useMemo(
    () => buildFlipbookSequence(pins, currentSourceFrame, totalFrames, settings.flipbookMode),
    [pins, currentSourceFrame, totalFrames, settings.flipbookMode],
  );

  const stopFlipbook = useCallback(() => {
    setFlipbookPlaying(false);
    if (rafIdRef.current !== null) {
      const { cancel } = getRafFns();
      cancel?.(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastRafTimeRef.current = null;
    accumMsRef.current = 0;
  }, []);

  const abortActiveImport = useCallback(() => {
    importReqTokenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // ignore
      }
    }
    setImportBusy(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const clearAllPendingDownloads = useCallback(() => {
    for (const entry of pendingDownloadsRef.current) {
      clearTimeout(entry.timerId);
      try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(entry.url);
        }
      } catch {
        // ignore
      }
    }
    pendingDownloadsRef.current = [];
  }, []);

  // Track mounted lifecycle & guaranteed teardown on unmount / tab switch
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveImport();
      clearAllPendingDownloads();
      if (rafIdRef.current !== null) {
        const { cancel } = getRafFns();
        cancel?.(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [abortActiveImport, clearAllPendingDownloads]);

  // Notify parent of flipbook play state
  useEffect(() => {
    onFlipbookPlayingChange?.(flipbookPlaying);
  }, [flipbookPlaying, onFlipbookPlayingChange]);

  // External stop signal (e.g. parent scrubber / play button used)
  useEffect(() => {
    if (stopFlipbookSignal !== prevStopSignalRef.current) {
      prevStopSignalRef.current = stopFlipbookSignal;
      stopFlipbook();
      setFlipbookStepIdx(null);
    }
  }, [stopFlipbookSignal, stopFlipbook]);

  // Sync selected label draft when selection changes
  const prevSelectedPinIdRef = useRef<string | null>(selectedPin?.pinId ?? null);
  const selectedPinId = selectedPin?.pinId ?? null;
  const selectedPinLabel = selectedPin?.label ?? "";
  useEffect(() => {
    if (prevSelectedPinIdRef.current !== selectedPinId) {
      prevSelectedPinIdRef.current = selectedPinId;
      setActiveDraftField((cur) => (cur === "edit-label" ? null : cur));
    }
    setSelectedLabelDraft(selectedPinLabel);
  }, [selectedPinId, selectedPinLabel]);

  // Reset ephemeral UI state on projectId change
  useEffect(() => {
    if (prevProjectIdRef.current !== normProjectId) {
      prevProjectIdRef.current = normProjectId;
      abortActiveImport();
      stopFlipbook();
      setFlipbookStepIdx(null);
      setDeleteConfirmId(null);
      setShareOpen(false);
      setShareText("");
      setLocalError(null);
      setLocalNotice(null);
      setActiveDraftField(null);
      setPinLabelDraft("");
      setPinFrameDraft(String(Math.max(1, currentSourceFrame + 1)));
      setArcPinAId("");
      setArcPinBId("");
    }
  }, [normProjectId, abortActiveImport, stopFlipbook, currentSourceFrame]);

  // Clear deleteConfirmId automatically if target pin disappeared externally
  const confirmTargetPin = useMemo(
    () => (deleteConfirmId ? (pins.find((p) => p.pinId === deleteConfirmId) ?? null) : null),
    [deleteConfirmId, pins],
  );
  useEffect(() => {
    if (deleteConfirmId !== null && !confirmTargetPin) {
      setDeleteConfirmId(null);
    }
  }, [deleteConfirmId, confirmTargetPin]);

  // Keep arcPinAId / arcPinBId pointed at valid distinct pins when available
  const effectiveArcA = useMemo(
    () => pins.find((p) => p.pinId === arcPinAId) ?? pins[0] ?? null,
    [pins, arcPinAId],
  );
  const effectiveArcB = useMemo(() => {
    const found = pins.find((p) => p.pinId === arcPinBId);
    if (found && found.pinId !== effectiveArcA?.pinId) return found;
    return pins.find((p) => p.pinId !== effectiveArcA?.pinId) ?? null;
  }, [pins, arcPinBId, effectiveArcA?.pinId]);

  const activeArcOption = useMemo(
    () => ARC_SNAP_OPTIONS.find((o) => o.id === arcRatioId) ?? ARC_SNAP_OPTIONS[1],
    [arcRatioId],
  );

  const arcGuide = useMemo(() => {
    if (!showArcGuide || !effectiveArcA || !effectiveArcB) return null;
    const res = computeArcSnap(effectiveArcA, effectiveArcB, activeArcOption.ratio, totalFrames);
    if (!res.ok) return null;
    return { pinA: effectiveArcA, pinB: effectiveArcB, snap: res.data };
  }, [showArcGuide, effectiveArcA, effectiveArcB, activeArcOption.ratio, totalFrames]);

  const onionSamples = useMemo(
    () => computeOnionSkinLayers(layers, totalFrames, currentSourceFrame, settings),
    [layers, totalFrames, currentSourceFrame, settings],
  );

  // Stop flipbook if sequence drops below 2 steps
  useEffect(() => {
    if (flipbookPlaying && flipbookSequence.length < 2) {
      stopFlipbook();
      setFlipbookStepIdx(null);
    }
  }, [flipbookPlaying, flipbookSequence.length, stopFlipbook]);

  // rAF flipbook loop + document visibilitychange stop
  useEffect(() => {
    if (!flipbookPlaying) return;
    const { req, cancel } = getRafFns();
    if (!req || !cancel) {
      stopFlipbook();
      return;
    }

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stopFlipbook();
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    const intervalMs =
      1000 / Math.max(MIN_LT_FLIPBOOK_FPS, Math.min(MAX_LT_FLIPBOOK_FPS, settings.flipbookFps));
    lastRafTimeRef.current = null;
    accumMsRef.current = 0;

    const tick: FrameRequestCallback = (timestamp) => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.hidden) {
        stopFlipbook();
        return;
      }
      if (lastRafTimeRef.current === null) {
        lastRafTimeRef.current = timestamp;
      } else {
        const rawDt = Math.max(0, timestamp - lastRafTimeRef.current);
        lastRafTimeRef.current = timestamp;
        // Clamp huge resume deltas to avoid jumping multiple steps
        const clampedDt = Math.min(rawDt, 250);
        accumMsRef.current += clampedDt;
        if (accumMsRef.current >= intervalMs) {
          accumMsRef.current %= intervalMs;
          setFlipbookStepIdx((prev) => {
            const len = flipbookSequence.length;
            if (len === 0) return null;
            return ((prev ?? -1) + 1) % len;
          });
        }
      }
      rafIdRef.current = req(tick);
    };

    rafIdRef.current = req(tick);

    return () => {
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (rafIdRef.current !== null) {
        cancel(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastRafTimeRef.current = null;
      accumMsRef.current = 0;
    };
  }, [flipbookPlaying, settings.flipbookFps, flipbookSequence.length, stopFlipbook]);

  // Track external feedback from modal header Undo/Redo/Reset
  const extError =
    externalFeedback &&
    externalFeedback.seq !== lastHandledExtSeq &&
    externalFeedback.tone === "error"
      ? externalFeedback.message
      : null;
  const extNotice =
    externalFeedback && externalFeedback.seq !== lastHandledExtSeq && externalFeedback.tone === "ok"
      ? externalFeedback.message
      : null;

  useEffect(() => {
    if (externalFeedback && externalFeedback.seq !== lastHandledExtSeq) {
      if (externalFeedback.tone === "ok") {
        setLocalError(null);
        setLocalNotice(externalFeedback.message);
      } else {
        setLocalError(externalFeedback.message);
      }
      setLastHandledExtSeq(externalFeedback.seq);
    }
  }, [externalFeedback, lastHandledExtSeq]);

  const revertActiveDraft = useCallback((): boolean => {
    if (!activeDraftField) return false;
    if (activeDraftField === "add-frame") {
      setPinFrameDraft(String(Math.max(1, currentSourceFrame + 1)));
      addFrameInputRef.current?.blur?.();
    } else if (activeDraftField === "add-label") {
      setPinLabelDraft("");
      addLabelInputRef.current?.blur?.();
    } else if (activeDraftField === "edit-label") {
      setSelectedLabelDraft(selectedPin?.label ?? "");
      editLabelInputRef.current?.blur?.();
    }
    setActiveDraftField(null);
    return true;
  }, [activeDraftField, currentSourceFrame, selectedPin?.label]);

  // Register LIFO Escape handler ONLY when an ephemeral sub-layer is active
  const hasEscapeSubLayer = deleteConfirmId !== null || shareOpen || activeDraftField !== null;
  const escapeHandlerRef = useRef<() => void>(() => {});
  escapeHandlerRef.current = () => {
    if (
      typeof window !== "undefined" &&
      (window.event as KeyboardEvent | undefined)?.repeat === true
    ) {
      return;
    }
    if (deleteConfirmId !== null) {
      setDeleteConfirmId(null);
      return;
    }
    if (shareOpen) {
      abortActiveImport();
      setShareOpen(false);
      return;
    }
    revertActiveDraft();
  };

  USE_ISO_LAYOUT_EFFECT(() => {
    if (!hasEscapeSubLayer) return;
    return registerModalEscapeHandler(() => {
      escapeHandlerRef.current();
    });
  }, [hasEscapeSubLayer]);

  // Aggregate single role="alert" (corruption notice is non-dismissible!)
  const activeAlertMessage = lt.loadCorrupted
    ? (lt.corruptionNotice ??
      "保存データが破損しています。「初期状態に戻す」または有効な JSON 読込で復旧してください。")
    : (localError ?? extError);
  const activeNoticeMessage = !activeAlertMessage ? (localNotice ?? extNotice) : null;

  const applyResult = useCallback(
    (res: { ok: boolean; error?: string; summary?: string }): boolean => {
      if (!res.ok) {
        setLocalError(res.error ?? "操作に失敗しました。");
        setLocalNotice(null);
        return false;
      }
      setLocalError(null);
      if (res.summary) setLocalNotice(res.summary);
      return true;
    },
    [],
  );

  const guardButtonKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (getEventRepeat(event) || event.altKey || event.ctrlKey || event.metaKey) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  };

  const guardInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
    onEscape?: () => void,
  ) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (getEventRepeat(event)) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape?.();
      return;
    }
    if (event.key === "Enter" && onEnter) {
      event.preventDefault();
      event.stopPropagation();
      onEnter();
    }
  };

  const handleAddPin = () => {
    stopFlipbook();
    setFlipbookStepIdx(null);
    const num = Number(pinFrameDraft.trim());
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1 || num > totalFrames) {
      setLocalError(`コマ番号は 1〜${Math.max(1, totalFrames)} の整数で入力してください。`);
      return;
    }
    const ok = applyResult(
      celLightTableActions.addPin(normProjectId, {
        sourceFrame: num - 1,
        label: pinLabelDraft.trim() || undefined,
        totalFrames,
        centerSourceFrame: currentSourceFrame,
      }),
    );
    if (ok) {
      setPinLabelDraft("");
      setActiveDraftField(null);
    }
  };

  const handleCommitSelectedLabel = () => {
    if (!selectedPin) return;
    const ok = applyResult(
      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
        label: selectedLabelDraft,
      }),
    );
    if (ok) setActiveDraftField(null);
  };

  const handleCreateArcSnapPin = () => {
    if (!effectiveArcA || !effectiveArcB) {
      setLocalError("中間軌跡スナップには異なる 2 件以上のピン留めが必要です。");
      return;
    }
    stopFlipbook();
    setFlipbookStepIdx(null);
    applyResult(
      celLightTableActions.createArcSnapPin(normProjectId, {
        pinAId: effectiveArcA.pinId,
        pinBId: effectiveArcB.pinId,
        ratio: activeArcOption.ratio,
        totalFrames,
      }),
    );
  };

  const handleConfirmDeletePin = () => {
    if (!confirmTargetPin) {
      setDeleteConfirmId(null);
      return;
    }
    stopFlipbook();
    setFlipbookStepIdx(null);
    const res = celLightTableActions.deletePin(normProjectId, confirmTargetPin.pinId);
    applyResult(res);
    // Close modal even when rejected (e.g. locked externally) so the alert behind it becomes visible.
    setDeleteConfirmId(null);
  };

  const handleResetTransforms = () => {
    stopFlipbook();
    setFlipbookStepIdx(null);
    applyResult(celLightTableActions.resetAllTransforms(normProjectId));
  };

  const handleUpdateSetting = (
    patch: Parameters<typeof celLightTableActions.updateSettings>[1],
  ) => {
    stopFlipbook();
    setFlipbookStepIdx(null);
    applyResult(celLightTableActions.updateSettings(normProjectId, patch));
  };

  const handleStepFlipbook = (delta: number) => {
    stopFlipbook();
    if (flipbookSequence.length === 0) return;
    setFlipbookStepIdx((prev) => {
      const len = flipbookSequence.length;
      const base = prev ?? 0;
      return (((base + delta) % len) + len) % len;
    });
  };

  const handleToggleFlipbook = () => {
    if (flipbookPlaying) {
      stopFlipbook();
      return;
    }
    if (flipbookSequence.length < 2) {
      setLocalError("パラパラめくりには表示中のピン留めが 1 件以上必要です。");
      return;
    }
    setLocalError(null);
    setFlipbookStepIdx((prev) => (prev === null ? 0 : prev % flipbookSequence.length));
    setFlipbookPlaying(true);
  };

  const buildExportContent = useCallback(
    (fmt: ExportFormat): string => {
      const data = {
        settings: lt.settings,
        pins: lt.pins,
        selectedPinId: lt.selectedPinId,
      };
      switch (fmt) {
        case "json":
          return exportLightTablePackJson(data);
        case "svg":
          return exportLightTableSvg(data, layers, totalFrames, currentSourceFrame, arcGuide);
        case "csv":
          return exportLightTableCsv(data, layers, totalFrames);
        case "markdown":
          return exportLightTableMarkdown(data, layers, totalFrames, currentSourceFrame);
      }
    },
    [lt.settings, lt.pins, lt.selectedPinId, layers, totalFrames, currentSourceFrame, arcGuide],
  );

  const handleGenerateExport = (fmt: ExportFormat) => {
    setExportFormat(fmt);
    setShareText(buildExportContent(fmt));
    setLocalError(null);
    setLocalNotice(`${fmt.toUpperCase()} データを生成しました`);
  };

  const handleCopyShare = async () => {
    const content = shareText || buildExportContent(exportFormat);
    setShareText(content);
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
        setLocalError(null);
        setLocalNotice("クリップボードへコピーしました");
      } else {
        setLocalError("この環境ではクリップボードコピーを利用できません。");
      }
    } catch {
      setLocalError("クリップボードコピーに失敗しました。");
    }
  };

  const handleDownloadExport = () => {
    const content = shareText || buildExportContent(exportFormat);
    setShareText(content);
    if (
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function" ||
      typeof URL.revokeObjectURL !== "function" ||
      typeof Blob === "undefined" ||
      typeof document === "undefined"
    ) {
      setLocalError("この環境ではファイルダウンロードを利用できません。");
      return;
    }
    const ext = exportFormat === "markdown" ? "md" : exportFormat;
    const mime =
      exportFormat === "json"
        ? "application/json;charset=utf-8"
        : exportFormat === "svg"
          ? "image/svg+xml;charset=utf-8"
          : exportFormat === "csv"
            ? "text/csv;charset=utf-8"
            : "text/markdown;charset=utf-8";
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    let tracked = false;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `cel-lighttable-${normProjectId}.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      const createdUrl = url;
      const timerId = setTimeout(() => {
        try {
          URL.revokeObjectURL(createdUrl);
        } catch {
          // ignore
        }
        pendingDownloadsRef.current = pendingDownloadsRef.current.filter(
          (entry) => entry.url !== createdUrl,
        );
      }, 1000);
      pendingDownloadsRef.current.push({ timerId, url: createdUrl });
      tracked = true;
      setLocalError(null);
      setLocalNotice(`ファイル（.${ext}）を書き出しました`);
    } catch {
      setLocalError("ファイルの書き出しに失敗しました。");
    } finally {
      if (anchor) {
        try {
          anchor.remove();
        } catch {
          // ignore
        }
      }
      if (url && !tracked) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    }
  };

  const handleImportText = () => {
    stopFlipbook();
    setFlipbookStepIdx(null);
    const ok = applyResult(celLightTableActions.importPackJson(normProjectId, shareText));
    if (ok) {
      setDeleteConfirmId(null);
    }
  };

  const handleImportFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_LT_PACK_BYTES) {
      setLocalError(
        `ファイルサイズが上限（${MAX_LT_PACK_BYTES.toLocaleString("en-US")} B）を超えています。`,
      );
      event.target.value = "";
      return;
    }
    if (file.size === 0) {
      setLocalError("選択されたファイルが空です。");
      event.target.value = "";
      return;
    }
    abortActiveImport();
    const token = importReqTokenRef.current + 1;
    importReqTokenRef.current = token;
    setImportBusy(true);
    setLocalError(null);

    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (importReqTokenRef.current !== token || !mountedRef.current) return;
      activeReaderRef.current = null;
      setImportBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.trim().length === 0) {
        setLocalError("読み込んだファイルの内容が空です。");
        return;
      }
      setShareText(text);
      stopFlipbook();
      setFlipbookStepIdx(null);
      applyResult(celLightTableActions.importPackJson(normProjectId, text));
    };

    reader.onerror = () => {
      if (importReqTokenRef.current !== token || !mountedRef.current) return;
      activeReaderRef.current = null;
      setImportBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setLocalError("ファイルの読み込みに失敗しました。");
    };

    reader.onabort = () => {
      if (importReqTokenRef.current !== token || !mountedRef.current) return;
      activeReaderRef.current = null;
      setImportBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (importReqTokenRef.current === token) {
        activeReaderRef.current = null;
        setImportBusy(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
        setLocalError("ファイルの読み込みを開始できませんでした。");
      }
    }
  };

  const activeFlipStep =
    flipbookStepIdx !== null && flipbookSequence[flipbookStepIdx]
      ? flipbookSequence[flipbookStepIdx]
      : null;
  const cx = 320;
  const cy = 180;

  return (
    <div
      data-testid="cel-lighttable-panel"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[11px] lg:flex-row"
    >
      {/* Left: Visual Light-Table Preview Canvas & Flipbook Bar */}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        {/* Single role="alert" container */}
        {activeAlertMessage && (
          <div
            role="alert"
            data-testid="cel-lt-alert"
            className="flex min-w-0 items-start gap-2 break-words rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-3 py-1.5 text-[11px] text-[var(--status-danger)]"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{activeAlertMessage}</span>
          </div>
        )}
        {activeNoticeMessage && (
          <div
            role="status"
            data-testid="cel-lt-status"
            className="min-w-0 break-words rounded-[3px] border border-[var(--status-ok)] bg-[var(--toast-success-bg)] px-3 py-1.5 text-[11px] text-[var(--status-ok)]"
          >
            {activeNoticeMessage}
          </div>
        )}

        {/* Flipbook Control Bar */}
        <div
          data-testid="cel-lt-flipbook-bar"
          className="flex flex-wrap items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
        >
          <span className="font-semibold text-[var(--text-primary)]">パラパラめくり検品</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cel-lt-flip-prev-btn"
              aria-label="前のステップへ"
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleStepFlipbook(-1)}
              disabled={flipbookSequence.length < 2}
              className={`inline-flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="cel-lt-flip-play-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleToggleFlipbook}
              disabled={flipbookSequence.length < 2}
              className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${OPAQUE_DISABLED_BTN}`}
            >
              {flipbookPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>{flipbookPlaying ? "停止" : "往復再生"}</span>
            </button>
            <button
              type="button"
              data-testid="cel-lt-flip-next-btn"
              aria-label="次のステップへ"
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleStepFlipbook(1)}
              disabled={flipbookSequence.length < 2}
              className={`inline-flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cel-lt-flip-mode-pingpong"
              aria-pressed={settings.flipbookMode === "pingpong"}
              disabled={lt.loadCorrupted}
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleUpdateSetting({ flipbookMode: "pingpong" })}
              className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                settings.flipbookMode === "pingpong"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              } ${OPAQUE_DISABLED_BTN}`}
            >
              往復
            </button>
            <button
              type="button"
              data-testid="cel-lt-flip-mode-roll"
              aria-pressed={settings.flipbookMode === "roll"}
              disabled={lt.loadCorrupted}
              onKeyDown={guardButtonKeyDown}
              onClick={() => handleUpdateSetting({ flipbookMode: "roll" })}
              className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                settings.flipbookMode === "roll"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              } ${OPAQUE_DISABLED_BTN}`}
            >
              巡回
            </button>
          </div>
          <label className="flex items-center gap-1 text-[var(--text-secondary)]">
            <span>FPS</span>
            <input
              type="range"
              data-testid="cel-lt-flip-fps"
              aria-label="パラパラFPS"
              min={MIN_LT_FLIPBOOK_FPS}
              max={MAX_LT_FLIPBOOK_FPS}
              value={settings.flipbookFps}
              disabled={lt.loadCorrupted}
              onChange={(e) => handleUpdateSetting({ flipbookFps: Number(e.target.value) })}
              className="w-[72px] accent-[var(--accent-focus)]"
            />
            <span className="tabular-nums text-[var(--text-primary)]">{settings.flipbookFps}</span>
          </label>
          <span
            data-testid="cel-lt-flip-step-badge"
            className="ml-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {activeFlipStep
              ? `検品中: ${activeFlipStep.label} (${activeFlipStep.stepIndex + 1}/${flipbookSequence.length})`
              : `シーケンス ${flipbookSequence.length} 点`}
          </span>
        </div>

        {/* Light-Table Interactive SVG Preview Canvas (100% theme CSS vars) */}
        <div className="relative overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1 text-[10px] text-[var(--text-secondary)]">
            <span>
              透かし重ねキャンバス — 現在作業: コマ {currentSourceFrame + 1}（
              {summarizeFrameShort(layers, currentSourceFrame)}）
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 text-[10px] text-[var(--tone-cyan-fg)]">
                前・過去
              </span>
              <span className="rounded-[2px] border border-[var(--status-ok)] bg-[var(--toast-success-bg)] px-1.5 text-[10px] text-[var(--status-ok)]">
                現在
              </span>
              <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 text-[10px] text-[var(--tone-amber-fg)]">
                後・未来
              </span>
              <button
                type="button"
                data-testid="cel-lt-share-toggle"
                onKeyDown={guardButtonKeyDown}
                onClick={() => {
                  if (shareOpen) {
                    abortActiveImport();
                    setShareOpen(false);
                  } else {
                    setShareOpen(true);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Share2 className="h-3 w-3" />
                <span>書出・読込</span>
              </button>
            </div>
          </div>

          <svg
            data-testid="cel-lt-canvas"
            viewBox="0 0 640 360"
            className="block h-auto max-h-[340px] w-full"
            role="img"
            aria-label="ライトテーブル重ね比較キャンバス"
          >
            {/* Background peg-bar registration guides */}
            <rect x="0" y="0" width="640" height="360" fill="var(--bg-canvas)" />
            <line
              x1={cx}
              y1="16"
              x2={cx}
              y2="344"
              stroke="var(--border-default)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            <line
              x1="16"
              y1={cy}
              x2="624"
              y2={cy}
              stroke="var(--border-default)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            {/* Top peg-bar holes */}
            <rect
              x="240"
              y="14"
              width="22"
              height="8"
              rx="4"
              fill="none"
              stroke="var(--text-muted)"
              strokeWidth="1.2"
            />
            <circle
              cx={cx}
              cy="18"
              r="4.5"
              fill="none"
              stroke="var(--text-muted)"
              strokeWidth="1.2"
            />
            <rect
              x="378"
              y="14"
              width="22"
              height="8"
              rx="4"
              fill="none"
              stroke="var(--text-muted)"
              strokeWidth="1.2"
            />

            {/* Onion-skin stacked frames (hidden during active flipbook isolation for clean stepping) */}
            {!activeFlipStep &&
              onionSamples.map((sample) => {
                const stroke = roleStrokeCssVar(sample.tintRole);
                const opacity = Math.max(0.14, Math.min(1, sample.opacityPct / 100));
                const shiftX = sample.signedDelta * 30;
                const badgeX = Math.max(46, Math.min(594, cx + sample.signedDelta * 70));
                return (
                  <g
                    key={`onion-${sample.sourceFrame}`}
                    data-testid={`cel-lt-onion-${sample.sourceFrame}`}
                  >
                    <g opacity={opacity} transform={`translate(${cx + shiftX} ${cy})`}>
                      <rect
                        x="-52"
                        y="-72"
                        width="104"
                        height="144"
                        rx="14"
                        fill="none"
                        stroke={stroke}
                        strokeWidth="2"
                      />
                      <circle cx="0" cy="-26" r="22" fill="none" stroke={stroke} strokeWidth="2" />
                      <path d="M -26 42 Q 0 10 26 42" fill="none" stroke={stroke} strokeWidth="2" />
                    </g>
                    <g transform={`translate(${badgeX} 330)`}>
                      <rect
                        x="-33"
                        y="-10"
                        width="66"
                        height="18"
                        rx="3"
                        fill="var(--bg-surface)"
                        stroke={stroke}
                        strokeWidth="0.9"
                      />
                      <text
                        x="0"
                        y="3"
                        textAnchor="middle"
                        fill={stroke}
                        fontSize="10"
                        fontWeight="500"
                      >
                        {`${sample.sourceFrame + 1} (${fmtFinite(sample.opacityPct, 0)}%)`}
                      </text>
                    </g>
                  </g>
                );
              })}

            {/* Current frame (always visible unless isolated to a pin during flipbook) */}
            {(!activeFlipStep || activeFlipStep.kind === "current") && (
              <g transform={`translate(${cx} ${cy})`} data-testid="cel-lt-current-cel">
                <rect
                  x="-56"
                  y="-76"
                  width="112"
                  height="152"
                  rx="14"
                  fill="none"
                  stroke="var(--status-ok)"
                  strokeWidth="2.5"
                />
                <circle
                  cx="0"
                  cy="-26"
                  r="24"
                  fill="none"
                  stroke="var(--status-ok)"
                  strokeWidth="2.5"
                />
                <path
                  d="M -28 44 Q 0 8 28 44"
                  fill="none"
                  stroke="var(--status-ok)"
                  strokeWidth="2.5"
                />
                <line x1="-10" y1="0" x2="10" y2="0" stroke="var(--status-ok)" strokeWidth="1.5" />
                <line x1="0" y1="-10" x2="0" y2="10" stroke="var(--status-ok)" strokeWidth="1.5" />
                <text
                  x="0"
                  y="-86"
                  textAnchor="middle"
                  fill="var(--status-ok)"
                  fontSize="11"
                  fontWeight="600"
                >
                  {`現在: コマ ${currentSourceFrame + 1}`}
                </text>
              </g>
            )}

            {/* Pinned Shift-and-Trace Plates */}
            {pins.map((pin) => {
              if (!pin.visible) return null;
              if (activeFlipStep && activeFlipStep.pinId !== pin.pinId) return null;
              const stroke = roleStrokeCssVar(pin.tintRole);
              const isSelected = selectedPin?.pinId === pin.pinId;
              const opacity = activeFlipStep
                ? 1
                : Math.max(0.05, Math.min(1, pin.opacityPct / 100));
              const tx = cx + pin.offsetX * 0.6;
              const ty = cy + pin.offsetY * 0.6;
              const scale = pin.scalePct / 100;
              return (
                <g
                  key={pin.pinId}
                  data-testid={`cel-lt-plate-${pin.pinId}`}
                  opacity={opacity}
                  transform={`translate(${tx} ${ty}) rotate(${pin.rotationDeg}) scale(${scale})`}
                >
                  <rect
                    x="-48"
                    y="-66"
                    width="96"
                    height="132"
                    rx="12"
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isSelected ? "2.6" : "1.8"}
                    strokeDasharray="6 3"
                  />
                  <circle cx="0" cy="-22" r="20" fill="none" stroke={stroke} strokeWidth="2" />
                  <path d="M -22 36 Q 0 10 22 36" fill="none" stroke={stroke} strokeWidth="2" />
                  <line x1="-8" y1="0" x2="8" y2="0" stroke={stroke} strokeWidth="1.5" />
                  <line x1="0" y1="-8" x2="0" y2="8" stroke={stroke} strokeWidth="1.5" />
                  <text x="0" y="82" textAnchor="middle" fill={stroke} fontSize="11">
                    {pin.label}
                  </text>
                </g>
              );
            })}

            {/* Arc Midpoint Guide */}
            {!activeFlipStep && arcGuide && (
              <g data-testid="cel-lt-arc-guide">
                <path
                  d={`M ${cx + arcGuide.pinA.offsetX * 0.6} ${cy + arcGuide.pinA.offsetY * 0.6} Q ${cx + arcGuide.snap.controlX * 0.6} ${cy + arcGuide.snap.controlY * 0.6} ${cx + arcGuide.pinB.offsetX * 0.6} ${cy + arcGuide.pinB.offsetY * 0.6}`}
                  fill="none"
                  stroke="var(--tone-purple-fg)"
                  strokeWidth="2"
                  strokeDasharray="5 4"
                />
                <circle
                  cx={cx + arcGuide.snap.offsetX * 0.6}
                  cy={cy + arcGuide.snap.offsetY * 0.6}
                  r="6"
                  fill="var(--tone-purple-fg)"
                />
                <g
                  transform={`translate(${cx + arcGuide.snap.offsetX * 0.6} ${cy + arcGuide.snap.offsetY * 0.6 - 24})`}
                >
                  <rect
                    x="-54"
                    y="-11"
                    width="108"
                    height="19"
                    rx="3"
                    fill="var(--bg-surface)"
                    stroke="var(--tone-purple-border)"
                    strokeWidth="1"
                  />
                  <text
                    x="0"
                    y="2.5"
                    textAnchor="middle"
                    fill="var(--tone-purple-fg)"
                    fontSize="10"
                    fontWeight="600"
                  >
                    {`軌跡 ${activeArcOption.label} (コマ${arcGuide.snap.sourceFrame + 1})`}
                  </text>
                </g>
              </g>
            )}
          </svg>

          {/* Active Flipbook HUD overlay */}
          {activeFlipStep && (
            <div
              data-testid="cel-lt-flip-hud"
              className="pointer-events-none absolute bottom-2 left-2 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--canvas-hud-fg)]"
            >
              {activeFlipStep.label} — コマ {activeFlipStep.sourceFrame + 1}
            </div>
          )}
        </div>

        {/* Share / Export / Import Drawer */}
        {shareOpen && (
          <div
            data-testid="cel-lt-share-drawer"
            className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                比較オーバーレイ書き出し・設定 JSON 読込
              </span>
              <button
                type="button"
                aria-label="書出・読込を閉じる"
                onClick={() => {
                  abortActiveImport();
                  setShareOpen(false);
                }}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(["json", "svg", "csv", "markdown"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`cel-lt-export-fmt-${fmt}`}
                  onKeyDown={guardButtonKeyDown}
                  onClick={() => handleGenerateExport(fmt)}
                  className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                    exportFormat === fmt
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {fmt.toUpperCase()}
                </button>
              ))}
              <button
                type="button"
                data-testid="cel-lt-copy-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={handleCopyShare}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <ClipboardCopy className="h-3 w-3" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="cel-lt-download-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={handleDownloadExport}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3" />
                <span>ファイル保存</span>
              </button>
            </div>
            <textarea
              data-testid="cel-lt-share-textarea"
              aria-label="書き出し・読み込みテキスト"
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              onKeyDown={(e) =>
                guardInputKeyDown(e, undefined, () => {
                  abortActiveImport();
                  setShareOpen(false);
                })
              }
              rows={4}
              placeholder="JSON / SVG / CSV / Markdown を生成、または JSON パックを貼り付けて読み込めます"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 font-mono text-[11px] text-[var(--text-primary)]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="cel-lt-import-json-btn"
                disabled={importBusy}
                onKeyDown={guardButtonKeyDown}
                onClick={handleImportText}
                className={`inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${OPAQUE_DISABLED_BTN}`}
              >
                <Upload className="h-3 w-3" />
                <span>JSON から復元</span>
              </button>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                <span>JSON ファイル選択</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  data-testid="cel-lt-import-file"
                  accept=".json,application/json"
                  onChange={handleImportFile}
                  disabled={importBusy}
                  className="hidden"
                />
              </label>
            </div>
          </div>
        )}

        {/* Onion-Skin Settings Card */}
        <div
          data-testid="cel-lt-onion-settings"
          className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-primary)]">多段オニオンスキン設定</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="cel-lt-onion-toggle"
                aria-pressed={settings.enabled}
                disabled={lt.loadCorrupted}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleUpdateSetting({ enabled: !settings.enabled })}
                className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                  settings.enabled
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                } ${OPAQUE_DISABLED_BTN}`}
              >
                {settings.enabled ? "透かし: ON" : "透かし: OFF"}
              </button>
              <button
                type="button"
                data-testid="cel-lt-loop-toggle"
                aria-pressed={settings.loopWrap}
                disabled={lt.loadCorrupted}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleUpdateSetting({ loopWrap: !settings.loopWrap })}
                className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                  settings.loopWrap
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                } ${OPAQUE_DISABLED_BTN}`}
              >
                {settings.loopWrap ? "ループ折返: ON" : "ループ折返: OFF"}
              </button>
              <button
                type="button"
                data-testid="cel-lt-tint-toggle"
                aria-pressed={settings.tintEnabled}
                disabled={lt.loadCorrupted}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleUpdateSetting({ tintEnabled: !settings.tintEnabled })}
                className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                  settings.tintEnabled
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                } ${OPAQUE_DISABLED_BTN}`}
              >
                {settings.tintEnabled ? "前後色分: ON" : "前後色分: OFF"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-[var(--text-secondary)]">
              <span>前コマ数: {settings.beforeCount}</span>
              <input
                type="range"
                data-testid="cel-lt-before-range"
                min={MIN_LT_ONION_RANGE}
                max={MAX_LT_ONION_RANGE}
                value={settings.beforeCount}
                disabled={lt.loadCorrupted}
                onChange={(e) => handleUpdateSetting({ beforeCount: Number(e.target.value) })}
                className="accent-[var(--accent-focus)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[var(--text-secondary)]">
              <span>後コマ数: {settings.afterCount}</span>
              <input
                type="range"
                data-testid="cel-lt-after-range"
                min={MIN_LT_ONION_RANGE}
                max={MAX_LT_ONION_RANGE}
                value={settings.afterCount}
                disabled={lt.loadCorrupted}
                onChange={(e) => handleUpdateSetting({ afterCount: Number(e.target.value) })}
                className="accent-[var(--accent-focus)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[var(--text-secondary)]">
              <span>基本透過率: {fmtFinite(settings.baseOpacityPct, 0)}%</span>
              <input
                type="range"
                data-testid="cel-lt-opacity-range"
                min={MIN_LT_OPACITY}
                max={MAX_LT_OPACITY}
                value={settings.baseOpacityPct}
                disabled={lt.loadCorrupted}
                onChange={(e) => handleUpdateSetting({ baseOpacityPct: Number(e.target.value) })}
                className="accent-[var(--accent-focus)]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <span className="text-[var(--text-secondary)]">減衰:</span>
              {(["linear", "exponential"] as OnionDecayCurve[]).map((curve) => (
                <button
                  key={curve}
                  type="button"
                  data-testid={`cel-lt-decay-${curve}`}
                  aria-pressed={settings.decayCurve === curve}
                  disabled={lt.loadCorrupted}
                  onKeyDown={guardButtonKeyDown}
                  onClick={() => handleUpdateSetting({ decayCurve: curve })}
                  className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                    settings.decayCurve === curve
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                  } ${OPAQUE_DISABLED_BTN}`}
                >
                  {curve === "linear" ? "線形" : "指数"}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[var(--text-secondary)]">抽出:</span>
              <button
                type="button"
                data-testid="cel-lt-filter-all"
                aria-pressed={settings.filterMode === "all"}
                disabled={lt.loadCorrupted}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleUpdateSetting({ filterMode: "all" })}
                className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                  settings.filterMode === "all"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                } ${OPAQUE_DISABLED_BTN}`}
              >
                全コマ
              </button>
              <button
                type="button"
                data-testid="cel-lt-filter-keyframes"
                aria-pressed={settings.filterMode === "keyframes"}
                disabled={lt.loadCorrupted}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleUpdateSetting({ filterMode: "keyframes" })}
                className={`rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                  settings.filterMode === "keyframes"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                } ${OPAQUE_DISABLED_BTN}`}
              >
                原画のみ
              </button>
            </div>
            <span className="ml-auto text-[10px] tabular-nums text-[var(--text-muted)]">
              表示層 {onionSamples.length} 件
            </span>
          </div>
        </div>
      </div>

      {/* Right: Pinning List, Shift-and-Trace Controls, Arc Midpoint Snap */}
      <div className="flex w-full shrink-0 flex-col gap-2.5 lg:w-[340px]">
        {/* Add Pin Card */}
        <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
              <Pin className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>ライトテーブル ピン留め</span>
            </span>
            <span className="tabular-nums text-[10px] text-[var(--text-secondary)]">
              {pins.length} / {MAX_LT_PINS} 件
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={addFrameInputRef}
              type="number"
              data-testid="cel-lt-pin-frame-input"
              aria-label="ピン留めするコマ番号"
              min={1}
              max={Math.max(1, totalFrames)}
              value={pinFrameDraft}
              disabled={lt.loadCorrupted}
              onFocus={() => setActiveDraftField("add-frame")}
              onBlur={() => setActiveDraftField((cur) => (cur === "add-frame" ? null : cur))}
              onChange={(e) => setPinFrameDraft(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, handleAddPin, revertActiveDraft)}
              className="w-[64px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
            />
            <input
              ref={addLabelInputRef}
              type="text"
              data-testid="cel-lt-pin-label-input"
              aria-label="ピン留めラベル"
              maxLength={MAX_LT_LABEL_LEN}
              placeholder="ラベル（任意）"
              value={pinLabelDraft}
              disabled={lt.loadCorrupted}
              onFocus={() => setActiveDraftField("add-label")}
              onBlur={() => setActiveDraftField((cur) => (cur === "add-label" ? null : cur))}
              onChange={(e) => setPinLabelDraft(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, handleAddPin, revertActiveDraft)}
              className="min-w-[110px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
            />
            <button
              type="button"
              data-testid="cel-lt-pin-add-btn"
              disabled={lt.loadCorrupted || pins.length >= MAX_LT_PINS}
              onKeyDown={guardButtonKeyDown}
              onClick={handleAddPin}
              className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${OPAQUE_DISABLED_BTN}`}
            >
              ピン追加
            </button>
          </div>

          {/* Pin List */}
          <div className="flex max-h-[150px] flex-col gap-1 overflow-y-auto">
            {pins.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-[10px] text-[var(--text-muted)]">
                参照したい原画コマをピン留めすると、ずらしトレース比較とパラパラめくりが使えます。
              </div>
            ) : (
              pins.map((pin) => {
                const isSelected = selectedPin?.pinId === pin.pinId;
                const outOfRange = pin.sourceFrame < 0 || pin.sourceFrame >= totalFrames;
                return (
                  <div
                    key={pin.pinId}
                    data-testid={`cel-lt-pin-item-${pin.pinId}`}
                    className={`flex items-center gap-1 rounded-[2px] border px-2 py-1 ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => celLightTableActions.selectPin(normProjectId, pin.pinId)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] text-[var(--text-primary)]"
                    >
                      <span
                        className={`shrink-0 rounded-[2px] border px-1 text-[10px] tabular-nums ${roleBadgeClass(pin.tintRole)}`}
                      >
                        {pin.sourceFrame + 1}
                      </span>
                      <span className="min-w-0 truncate">{pin.label}</span>
                      {outOfRange && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--status-warn)] bg-[var(--toast-warn-bg)] px-1 text-[10px] text-[var(--status-warn)]">
                          範囲外
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid={`cel-lt-pin-vis-${pin.pinId}`}
                      aria-label={pin.visible ? "非表示にする" : "表示する"}
                      disabled={lt.loadCorrupted}
                      onClick={() =>
                        applyResult(
                          celLightTableActions.updatePin(normProjectId, pin.pinId, {
                            visible: !pin.visible,
                          }),
                        )
                      }
                      className={`rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
                    >
                      {pin.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      data-testid={`cel-lt-pin-lock-${pin.pinId}`}
                      aria-label={pin.locked ? "ロック解除" : "ロック"}
                      disabled={lt.loadCorrupted}
                      onClick={() =>
                        applyResult(
                          celLightTableActions.updatePin(normProjectId, pin.pinId, {
                            locked: !pin.locked,
                          }),
                        )
                      }
                      className={`rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
                    >
                      {pin.locked ? (
                        <Lock className="h-3 w-3 text-[var(--status-warn)]" />
                      ) : (
                        <Unlock className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid={`cel-lt-pin-del-${pin.pinId}`}
                      aria-label="ピンを削除"
                      disabled={lt.loadCorrupted}
                      onClick={() => {
                        if (pin.locked) {
                          setLocalError(
                            "ロック中のピンは削除できません。先にロックを解除してください。",
                          );
                          return;
                        }
                        setDeleteConfirmId(pin.pinId);
                      }}
                      className={`rounded-[2px] p-0.5 text-[var(--status-danger)] hover:bg-[var(--btn-danger-bg)] ${OPAQUE_DISABLED_BTN}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              data-testid="cel-lt-reset-transforms-btn"
              disabled={lt.loadCorrupted || pins.length === 0}
              onKeyDown={guardButtonKeyDown}
              onClick={handleResetTransforms}
              className={`inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
            >
              <RotateCcw className="h-3 w-3" />
              <span>ずらし変換を一括リセット</span>
            </button>
          </div>
        </div>

        {/* Selected Pin Shift-and-Trace Editor */}
        {selectedPin && (
          <div
            data-testid="cel-lt-transform-editor"
            className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                ずらしトレース（非破壊）
              </span>
              <span className="text-[10px] text-[var(--text-secondary)]">
                {selectedPin.locked ? "ロック保護中" : "編集中"}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                ref={editLabelInputRef}
                type="text"
                data-testid="cel-lt-edit-label"
                aria-label="選択ピンのラベル"
                maxLength={MAX_LT_LABEL_LEN}
                value={selectedLabelDraft}
                disabled={lt.loadCorrupted || selectedPin.locked}
                onFocus={() => setActiveDraftField("edit-label")}
                onBlur={() => setActiveDraftField((cur) => (cur === "edit-label" ? null : cur))}
                onChange={(e) => setSelectedLabelDraft(e.target.value)}
                onKeyDown={(e) =>
                  guardInputKeyDown(e, handleCommitSelectedLabel, revertActiveDraft)
                }
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="cel-lt-save-label-btn"
                disabled={lt.loadCorrupted || selectedPin.locked}
                onClick={handleCommitSelectedLabel}
                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
              >
                名変更
              </button>
            </div>
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-1.5">
              <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                <span>X 移動: {fmtFinite(selectedPin.offsetX, 0)}</span>
                <input
                  type="range"
                  data-testid="cel-lt-offset-x"
                  min={MIN_LT_OFFSET}
                  max={MAX_LT_OFFSET}
                  value={selectedPin.offsetX}
                  disabled={lt.loadCorrupted || selectedPin.locked}
                  onChange={(e) =>
                    applyResult(
                      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
                        offsetX: Number(e.target.value),
                      }),
                    )
                  }
                  className="accent-[var(--accent-focus)]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                <span>Y 移動: {fmtFinite(selectedPin.offsetY, 0)}</span>
                <input
                  type="range"
                  data-testid="cel-lt-offset-y"
                  min={MIN_LT_OFFSET}
                  max={MAX_LT_OFFSET}
                  value={selectedPin.offsetY}
                  disabled={lt.loadCorrupted || selectedPin.locked}
                  onChange={(e) =>
                    applyResult(
                      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
                        offsetY: Number(e.target.value),
                      }),
                    )
                  }
                  className="accent-[var(--accent-focus)]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                <span>回転: {fmtFinite(selectedPin.rotationDeg, 0)}°</span>
                <input
                  type="range"
                  data-testid="cel-lt-rotation"
                  min={MIN_LT_ROTATION}
                  max={MAX_LT_ROTATION}
                  value={selectedPin.rotationDeg}
                  disabled={lt.loadCorrupted || selectedPin.locked}
                  onChange={(e) =>
                    applyResult(
                      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
                        rotationDeg: Number(e.target.value),
                      }),
                    )
                  }
                  className="accent-[var(--accent-focus)]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                <span>拡縮: {fmtFinite(selectedPin.scalePct, 0)}%</span>
                <input
                  type="range"
                  data-testid="cel-lt-scale"
                  min={MIN_LT_SCALE}
                  max={MAX_LT_SCALE}
                  value={selectedPin.scalePct}
                  disabled={lt.loadCorrupted || selectedPin.locked}
                  onChange={(e) =>
                    applyResult(
                      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
                        scalePct: Number(e.target.value),
                      }),
                    )
                  }
                  className="accent-[var(--accent-focus)]"
                />
              </label>
              <label className="col-span-2 flex flex-col gap-0.5 text-[var(--text-secondary)]">
                <span>不透明度: {fmtFinite(selectedPin.opacityPct, 0)}%</span>
                <input
                  type="range"
                  data-testid="cel-lt-pin-opacity"
                  min={MIN_LT_PIN_OPACITY}
                  max={MAX_LT_PIN_OPACITY}
                  value={selectedPin.opacityPct}
                  disabled={lt.loadCorrupted || selectedPin.locked}
                  onChange={(e) =>
                    applyResult(
                      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
                        opacityPct: Number(e.target.value),
                      }),
                    )
                  }
                  className="accent-[var(--accent-focus)]"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[var(--text-secondary)]">色役割:</span>
              {(["prev", "next", "neutral"] as PinTintRole[]).map((role) => (
                <button
                  key={role}
                  type="button"
                  data-testid={`cel-lt-tint-${role}`}
                  aria-pressed={selectedPin.tintRole === role}
                  disabled={lt.loadCorrupted || selectedPin.locked}
                  onClick={() =>
                    applyResult(
                      celLightTableActions.updatePin(normProjectId, selectedPin.pinId, {
                        tintRole: role,
                      }),
                    )
                  }
                  className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-medium ${
                    selectedPin.tintRole === role
                      ? roleBadgeClass(role)
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  } ${OPAQUE_DISABLED_BTN}`}
                >
                  {roleLabel(role)}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Arc Midpoint Snap Card */}
        <div
          data-testid="cel-lt-arc-panel"
          className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
              <Crosshair className="h-3.5 w-3.5 text-[var(--tone-purple-fg)]" />
              <span>中間軌跡スナップ</span>
            </span>
            <button
              type="button"
              data-testid="cel-lt-arc-midpoint-btn"
              aria-pressed={showArcGuide}
              onClick={() => setShowArcGuide((prev) => !prev)}
              className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-medium ${
                showArcGuide
                  ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              {showArcGuide ? "軌跡ガイド: ON" : "軌跡ガイド: OFF"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <select
              aria-label="始点ピン A"
              data-testid="cel-lt-arc-pin-a"
              value={effectiveArcA?.pinId ?? ""}
              onChange={(e) => setArcPinAId(e.target.value)}
              disabled={pins.length < 2}
              className="rounded-[2px] border px-1.5 py-1 text-[10px]"
            >
              {pins.map((p) => (
                <option key={p.pinId} value={p.pinId}>
                  A: {p.label}
                </option>
              ))}
            </select>
            <select
              aria-label="終点ピン B"
              data-testid="cel-lt-arc-pin-b"
              value={effectiveArcB?.pinId ?? ""}
              onChange={(e) => setArcPinBId(e.target.value)}
              disabled={pins.length < 2}
              className="rounded-[2px] border px-1.5 py-1 text-[10px]"
            >
              {pins.map((p) => (
                <option key={p.pinId} value={p.pinId}>
                  B: {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {ARC_SNAP_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`cel-lt-arc-ratio-${opt.id}`}
                aria-pressed={arcRatioId === opt.id}
                onClick={() => setArcRatioId(opt.id)}
                className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-medium ${
                  arcRatioId === opt.id
                    ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              data-testid="cel-lt-arc-create-btn"
              disabled={
                lt.loadCorrupted || !effectiveArcA || !effectiveArcB || pins.length >= MAX_LT_PINS
              }
              onKeyDown={guardButtonKeyDown}
              onClick={handleCreateArcSnapPin}
              className={`ml-auto rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${OPAQUE_DISABLED_BTN}`}
            >
              中間位置を新規ピン作成
            </button>
          </div>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {confirmTargetPin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ピン留め削除の確認"
          data-testid="cel-lt-delete-confirm"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
        >
          <div className="flex w-full max-w-[360px] flex-col gap-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 text-[var(--text-primary)]">
            <h3 className="text-[13px] font-semibold">ピン留めを削除しますか？</h3>
            <p className="text-[11px] text-[var(--text-secondary)]">
              「{confirmTargetPin.label}」（コマ {confirmTargetPin.sourceFrame + 1}
              ）をライトテーブルから外します。タイムシート本体のセル配置は変更されません。
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-testid="cel-lt-delete-cancel-btn"
                onClick={() => setDeleteConfirmId(null)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="cel-lt-delete-confirm-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={handleConfirmDeletePin}
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-1 text-[11px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                削除する
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
