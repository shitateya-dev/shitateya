import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Lock,
  Pause,
  Play,
  Plus,
  Redo2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  advancePlaybackTimeMs,
  clonePoints,
  evaluateLayerPointsAtTime,
  evaluateRotoMatteGrid,
  exportRotoMatteCsv,
  exportRotoMatteMarkdown,
  exportRotoMatteSvg,
  getMaxKeyframeTimeMs,
  getUtf8ByteLength,
  parseRotoMattePackJson,
  ROTO_MATTE_LIMITS,
  ROTO_MATTE_PRESETS,
  ROTO_SINGLE_PACK_JSON_LIMITS,
  type RotoMatteEasing,
  type RotoMatteLayer,
  type RotoMattePresetId,
  type RotoMatteState,
  type RotoMatteViewMode,
  type RotoPoint,
  round4,
  serializeRotoMattePackJson,
  validateRotoPolygon,
} from "./rotoMatteEngine";
import { defaultRotoMatteStore, type RotoMatteStore, useRotoMatteStore } from "./rotoMatteStore";

const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const PREVIEW_GRID_W = 32;
const PREVIEW_GRID_H = 18;
const SVG_VIEW_W = 320;
const SVG_VIEW_H = 180;

const VIEW_MODE_OPTIONS: readonly { readonly id: RotoMatteViewMode; readonly label: string }[] = [
  { id: "overlay", label: "重ね表示" },
  { id: "alpha", label: "マット単体" },
  { id: "composite", label: "合成" },
];

const EASING_OPTIONS: readonly { readonly id: RotoMatteEasing; readonly label: string }[] = [
  { id: "linear", label: "線形" },
  { id: "ease_in", label: "Ease-In" },
  { id: "ease_out", label: "Ease-Out" },
  { id: "ease_in_out", label: "Ease-In-Out" },
  { id: "hold", label: "Hold" },
];

type PendingConfirmAction =
  | { readonly kind: "delete_layer"; readonly layerId: string; readonly layerName: string }
  | { readonly kind: "apply_preset"; readonly presetId: RotoMattePresetId; readonly label: string }
  | { readonly kind: "import_pack"; readonly state: RotoMatteState; readonly layerCount: number }
  | { readonly kind: "release_quarantine"; readonly resetGlobal: boolean };

interface DragSession {
  readonly layerId: string;
  readonly vertexIndex: number;
  readonly timeMs: number;
  readonly pointerId: number;
  readonly originalPoints: RotoPoint[];
  latestPoints: RotoPoint[];
}

export interface RotoMatteStudioPanelProps {
  projectId?: string | null;
  clipId?: string | null;
  defaultOpen?: boolean;
  disabled?: boolean;
  store?: RotoMatteStore;
  /** Optional normalized base alpha [0..1] for PREVIEW_GRID_W x PREVIEW_GRID_H */
  baseAlphaGrid?: ArrayLike<number> | null;
}

function buildDefaultStudioBaseAlpha(): Float32Array {
  const out = new Float32Array(PREVIEW_GRID_W * PREVIEW_GRID_H);
  for (let y = 0; y < PREVIEW_GRID_H; y += 1) {
    const v = (y + 0.5) / PREVIEW_GRID_H;
    for (let x = 0; x < PREVIEW_GRID_W; x += 1) {
      const u = (x + 0.5) / PREVIEW_GRID_W;
      // Head + shoulders silhouette
      const dxHead = (u - 0.5) / 0.11;
      const dyHead = (v - 0.36) / 0.19;
      const inHead = dxHead * dxHead + dyHead * dyHead <= 1;
      const inTorso = u >= 0.32 && u <= 0.68 && v >= 0.56 && v <= 0.98;
      // Green logo hole inside torso (alpha 0 from base chroma keyer)
      const inGreenLogo = u >= 0.44 && u <= 0.56 && v >= 0.67 && v <= 0.82;
      // Boom mic / light stands outside greenscreen (left over at alpha 1)
      const inLeftStand = u <= 0.13;
      const inRightStand = u >= 0.88;
      const inBoom =
        v <= 0.24 && Math.abs(v - (0.04 + (u - 0.12) * 0.48)) <= 0.045 && u >= 0.1 && u <= 0.42;
      if (inGreenLogo) out[y * PREVIEW_GRID_W + x] = 0;
      else if (inHead || inTorso || inLeftStand || inRightStand || inBoom)
        out[y * PREVIEW_GRID_W + x] = 1;
      else out[y * PREVIEW_GRID_W + x] = 0;
    }
  }
  return out;
}

function formatPct(ratio: number): string {
  if (!Number.isFinite(ratio)) return "0.0%";
  return `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(1)}%`;
}

function formatPointsAttr(points: readonly RotoPoint[]): string {
  return points
    .map((p) => {
      const x = Number.isFinite(p.x) ? p.x * SVG_VIEW_W : 0;
      const y = Number.isFinite(p.y) ? p.y * SVG_VIEW_H : 0;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function guardButtonKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
  if (isImeComposingKeyEvent(event)) return;
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
    // Do not intercept global shortcuts like Ctrl+S / Cmd+S / Alt+1 on buttons
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
    }
  }
}

export function RotoMatteStudioPanel({
  projectId,
  clipId,
  defaultOpen = false,
  disabled = false,
  store = defaultRotoMatteStore,
  baseAlphaGrid,
}: RotoMatteStudioPanelProps) {
  const idPrefix = useId();
  const alertId = `${idPrefix}-roto-alert`;
  const importTextareaId = `${idPrefix}-roto-import-json`;
  const fileInputId = `${idPrefix}-roto-file-input`;
  const featherSliderId = `${idPrefix}-roto-feather`;
  const expansionSliderId = `${idPrefix}-roto-expansion`;
  const opacitySliderId = `${idPrefix}-roto-opacity`;

  const snapshot = useRotoMatteStore(projectId, clipId, store);
  const { state } = snapshot;

  const [open, setOpen] = useState<boolean>(defaultOpen);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [exportText, setExportText] = useState<string>("");
  const [importText, setImportText] = useState<string>("");
  const [importInvalid, setImportInvalid] = useState<boolean>(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmAction | null>(null);
  const [vertexDrafts, setVertexDrafts] = useState<Record<string, string>>({});
  const [invalidVertexKeys, setInvalidVertexKeys] = useState<Record<string, boolean>>({});
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [nameInvalid, setNameInvalid] = useState<boolean>(false);
  const [dragPreview, setDragPreview] = useState<{
    layerId: string;
    points: RotoPoint[];
  } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const confirmBusyRef = useRef<boolean>(false);
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const playheadRef = useRef<number>(state.playheadMs);
  const readTokenRef = useRef<number>(0);
  const activeReaderRef = useRef<{ reader: FileReader; selfAborted: boolean } | null>(null);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<number>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  playheadRef.current = state.playheadMs;

  const fallbackBaseAlpha = useMemo(() => buildDefaultStudioBaseAlpha(), []);
  const effectiveBaseAlpha =
    baseAlphaGrid && baseAlphaGrid.length >= PREVIEW_GRID_W * PREVIEW_GRID_H
      ? baseAlphaGrid
      : fallbackBaseAlpha;

  const selectedLayer: RotoMatteLayer | null = useMemo(
    () => state.layers.find((l) => l.id === state.selectedLayerId) ?? state.layers[0] ?? null,
    [state.layers, state.selectedLayerId],
  );

  const maxTimeMs = useMemo(() => getMaxKeyframeTimeMs(state.layers), [state.layers]);

  const evalResult = useMemo(
    () =>
      evaluateRotoMatteGrid(
        PREVIEW_GRID_W,
        PREVIEW_GRID_H,
        effectiveBaseAlpha,
        state.layers,
        state.playheadMs,
      ),
    [effectiveBaseAlpha, state.layers, state.playheadMs],
  );

  const activeAlertMessage =
    localError && snapshot.errorMessage && localError !== snapshot.errorMessage
      ? `${snapshot.errorMessage} / ${localError}`
      : (localError ?? snapshot.errorMessage);

  const cancelActiveRead = useCallback(() => {
    readTokenRef.current += 1;
    const active = activeReaderRef.current;
    if (active) {
      active.selfAborted = true;
      activeReaderRef.current = null;
      try {
        active.reader.abort();
      } catch {
        // ignore abort failures
      }
    }
  }, []);

  const stopPlayback = useCallback(() => {
    setIsPlaying(false);
    lastFrameTimeRef.current = null;
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const cancelActiveDrag = useCallback(() => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = null;
    setDragPreview(null);
    if (svgRef.current && typeof svgRef.current.releasePointerCapture === "function") {
      try {
        svgRef.current.releasePointerCapture(active.pointerId);
      } catch {
        // ignore release errors
      }
    }
  }, []);

  const revokeAllTrackedBlobs = useCallback(() => {
    for (const timerId of revokeTimersRef.current) {
      clearTimeout(timerId);
    }
    revokeTimersRef.current.clear();
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const url of blobUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    }
    blobUrlsRef.current.clear();
  }, []);

  // Reset double-submit guard once modal actually closes
  useEffect(() => {
    if (!pendingConfirm) {
      confirmBusyRef.current = false;
    }
  }, [pendingConfirm]);

  const prevScopeResetKeyRef = useRef<string>(`${projectId ?? ""}|${clipId ?? ""}|${disabled}`);
  const currentScopeResetKey = `${projectId ?? ""}|${clipId ?? ""}|${disabled}`;
  // Reset transient drafts / abort pending file reads on scope change or disabled
  useEffect(() => {
    if (prevScopeResetKeyRef.current === currentScopeResetKey) return;
    prevScopeResetKeyRef.current = currentScopeResetKey;
    cancelActiveRead();
    cancelActiveDrag();
    stopPlayback();
    setPendingConfirm(null);
    setVertexDrafts({});
    setInvalidVertexKeys({});
    setNameDraft(null);
    setNameInvalid(false);
  }, [currentScopeResetKey, cancelActiveRead, cancelActiveDrag, stopPlayback]);

  const layerContextKey = `${selectedLayer?.id ?? ""}|${state.playheadMs}`;
  const prevLayerContextKeyRef = useRef<string>(layerContextKey);
  // Clear layer-scoped drafts when selected layer or playhead changes
  useEffect(() => {
    if (prevLayerContextKeyRef.current === layerContextKey) return;
    prevLayerContextKeyRef.current = layerContextKey;
    setVertexDrafts({});
    setInvalidVertexKeys({});
    setNameDraft(null);
    setNameInvalid(false);
  }, [layerContextKey]);

  // Cleanup blobs, readers, drags, and rAF on unmount
  useEffect(() => {
    return () => {
      cancelActiveRead();
      cancelActiveDrag();
      stopPlayback();
      revokeAllTrackedBlobs();
    };
  }, [cancelActiveRead, cancelActiveDrag, stopPlayback, revokeAllTrackedBlobs]);

  // LIFO Escape handler for expanded studio (immediately unregisters on collapse)
  useIsomorphicLayoutEffect(() => {
    if (!open || disabled) return;
    let unregister: (() => void) | null = null;
    unregister = registerModalEscapeHandler(() => {
      if (dragRef.current) {
        cancelActiveDrag();
        return;
      }
      if (unregister) {
        const fn = unregister;
        unregister = null;
        fn();
      }
      setOpen(false);
    });
    return () => {
      if (unregister) {
        const fn = unregister;
        unregister = null;
        fn();
      }
    };
  }, [open, disabled, cancelActiveDrag]);

  // Higher LIFO Escape handler for confirmation modal (immediately unregisters on close)
  useIsomorphicLayoutEffect(() => {
    if (!pendingConfirm) return;
    let unregister: (() => void) | null = null;
    unregister = registerModalEscapeHandler(() => {
      if (unregister) {
        const fn = unregister;
        unregister = null;
        fn();
      }
      confirmBusyRef.current = false;
      setPendingConfirm(null);
    });
    return () => {
      if (unregister) {
        const fn = unregister;
        unregister = null;
        fn();
      }
    };
  }, [pendingConfirm]);

  // Cancel drag on window blur or Escape even when focus is on SVG handle
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleBlur = () => {
      if (dragRef.current) cancelActiveDrag();
    };
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("blur", handleBlur);
    };
  }, [cancelActiveDrag]);

  // Playback rAF loop with dt clamp [0..100ms], document.hidden suppression & visibilitychange stop
  useEffect(() => {
    if (!isPlaying || disabled || !open) {
      if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameTimeRef.current = null;
      return;
    }
    if (typeof requestAnimationFrame !== "function" || typeof cancelAnimationFrame !== "function") {
      setIsPlaying(false);
      return;
    }

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stopPlayback();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    const tick = (nowMs: number) => {
      if (typeof document !== "undefined" && document.hidden) {
        stopPlayback();
        return;
      }
      const prevNow = lastFrameTimeRef.current;
      lastFrameTimeRef.current = nowMs;
      if (prevNow !== null && maxTimeMs > 0) {
        const rawDt = nowMs - prevNow;
        const nextMs = advancePlaybackTimeMs(playheadRef.current, rawDt, maxTimeMs);
        store.setPlayheadMs(projectId, clipId, nextMs);
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameTimeRef.current = null;
    };
  }, [isPlaying, disabled, open, maxTimeMs, projectId, clipId, store, stopPlayback]);

  const reportMutationResult = useCallback(
    (res: { ok: boolean; message: string }, clearLocalOnOk = true) => {
      if (!res.ok) {
        setLocalError(res.message);
        setStatusNote(null);
      } else {
        if (clearLocalOnOk) setLocalError(null);
        setStatusNote(res.message);
      }
    },
    [],
  );

  const downloadContent = useCallback((content: string, mimeType: string, filename: string) => {
    if (
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function" ||
      typeof document === "undefined"
    ) {
      setExportText(content);
      setStatusNote(`${filename} の書き出しデータを下に表示しました。`);
      return;
    }
    let objectUrl: string | null = null;
    let succeeded = false;
    try {
      const blob = new Blob([content], { type: mimeType });
      objectUrl = URL.createObjectURL(blob);
      blobUrlsRef.current.add(objectUrl);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        if (anchor.parentNode) anchor.parentNode.removeChild(anchor);
      }
      succeeded = true;
      setStatusNote(`${filename} を書き出しました。`);
      setLocalError(null);
    } catch {
      setLocalError("ファイルの書き出し中にエラーが発生しました。");
    } finally {
      if (objectUrl && !succeeded) {
        blobUrlsRef.current.delete(objectUrl);
        if (typeof URL.revokeObjectURL === "function") {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // ignore
          }
        }
      } else if (objectUrl && succeeded) {
        const urlToRevoke = objectUrl;
        const timerId = window.setTimeout(() => {
          revokeTimersRef.current.delete(timerId);
          if (blobUrlsRef.current.delete(urlToRevoke)) {
            try {
              URL.revokeObjectURL(urlToRevoke);
            } catch {
              // ignore
            }
          }
        }, 1000);
        revokeTimersRef.current.add(timerId);
      }
    }
  }, []);

  const handleConfirmAction = useCallback(() => {
    if (!pendingConfirm || confirmBusyRef.current) return;
    confirmBusyRef.current = true;
    const action = pendingConfirm;
    setPendingConfirm(null);
    if (action.kind === "delete_layer") {
      reportMutationResult(store.deleteLayer(projectId, clipId, action.layerId));
    } else if (action.kind === "apply_preset") {
      stopPlayback();
      setVertexDrafts({});
      setInvalidVertexKeys({});
      reportMutationResult(store.applyPreset(projectId, clipId, action.presetId));
    } else if (action.kind === "import_pack") {
      stopPlayback();
      const res = store.replaceState(projectId, clipId, action.state);
      reportMutationResult(res);
      if (res.ok) {
        setVertexDrafts({});
        setInvalidVertexKeys({});
        setImportInvalid(false);
        setImportText("");
      }
    } else if (action.kind === "release_quarantine") {
      stopPlayback();
      setVertexDrafts({});
      setInvalidVertexKeys({});
      reportMutationResult(store.releaseQuarantine(projectId, clipId, action.resetGlobal));
    }
  }, [pendingConfirm, store, projectId, clipId, reportMutationResult, stopPlayback]);

  const handlePresetClick = (presetId: RotoMattePresetId, label: string) => {
    if (disabled) return;
    if (state.layers.length > 0) {
      setPendingConfirm({ kind: "apply_preset", presetId, label });
      return;
    }
    stopPlayback();
    reportMutationResult(store.applyPreset(projectId, clipId, presetId));
  };

  const handleParseAndRequestImport = (rawText: string) => {
    if (rawText.trim().length === 0) {
      setImportInvalid(true);
      setLocalError("取り込む JSON データが空です。");
      return;
    }
    const byteLen = getUtf8ByteLength(rawText);
    if (byteLen > ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes) {
      setImportInvalid(true);
      setLocalError(
        `JSON サイズが上限（${ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
      );
      return;
    }
    const parsed = parseRotoMattePackJson(rawText);
    if (!parsed.ok) {
      setImportInvalid(true);
      setLocalError(parsed.error);
      return;
    }
    setImportInvalid(false);
    setLocalError(null);
    setPendingConfirm({
      kind: "import_pack",
      state: parsed.state,
      layerCount: parsed.state.layers.length,
    });
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled) return;

    cancelActiveRead();

    if (file.size === 0) {
      setImportInvalid(true);
      setLocalError("選択されたファイルが空（0 B）です。");
      return;
    }
    if (file.size > ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes) {
      setImportInvalid(true);
      setLocalError(
        `ファイルサイズが上限（${ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
      );
      return;
    }
    if (typeof FileReader === "undefined") {
      setImportInvalid(true);
      setLocalError("この環境ではファイル読み込みに対応していません。");
      return;
    }

    const token = readTokenRef.current + 1;
    readTokenRef.current = token;
    const reader = new FileReader();
    const record = { reader, selfAborted: false };
    activeReaderRef.current = record;

    reader.onload = () => {
      if (readTokenRef.current !== token || record.selfAborted) return;
      activeReaderRef.current = null;
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.trim().length === 0) {
        setImportInvalid(true);
        setLocalError("ファイル内容が空です。");
        return;
      }
      if (getUtf8ByteLength(text) > ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes) {
        setImportInvalid(true);
        setLocalError(
          `JSON サイズが上限（${ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
        );
        return;
      }
      setImportText(text);
      handleParseAndRequestImport(text);
    };
    reader.onerror = () => {
      if (readTokenRef.current !== token || record.selfAborted) return;
      activeReaderRef.current = null;
      setImportInvalid(true);
      setLocalError("ファイルの読み込みに失敗しました。");
    };
    reader.onabort = () => {
      if (readTokenRef.current !== token || record.selfAborted) return;
      activeReaderRef.current = null;
      setImportInvalid(true);
      setLocalError("ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (readTokenRef.current === token) {
        activeReaderRef.current = null;
        setImportInvalid(true);
        setLocalError("ファイルの読み込みを開始できませんでした。");
      }
    }
  };

  const clientToNormalizedPoint = (clientX: number, clientY: number): RotoPoint | null => {
    const svg = svgRef.current;
    if (!svg || typeof svg.getBoundingClientRect !== "function") return null;
    const rect = svg.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: round4((clientX - rect.left) / rect.width),
      y: round4((clientY - rect.top) / rect.height),
    };
  };

  const handleVertexPointerDown = (
    event: ReactPointerEvent<SVGCircleElement>,
    layer: RotoMatteLayer,
    vertexIndex: number,
  ) => {
    if (disabled || layer.locked) return;
    event.preventDefault();
    event.stopPropagation();
    const currentPoints = evaluateLayerPointsAtTime(layer, state.playheadMs);
    if (currentPoints.length < 3 || !currentPoints[vertexIndex]) return;
    const session: DragSession = {
      layerId: layer.id,
      vertexIndex,
      timeMs: Math.round(state.playheadMs),
      pointerId: event.pointerId,
      originalPoints: clonePoints(currentPoints),
      latestPoints: clonePoints(currentPoints),
    };
    dragRef.current = session;
    setDragPreview({ layerId: layer.id, points: clonePoints(currentPoints) });
    if (svgRef.current && typeof svgRef.current.setPointerCapture === "function") {
      try {
        svgRef.current.setPointerCapture(event.pointerId);
      } catch {
        // ignore synthetic capture failures
      }
    }
  };

  const handleSvgPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const pt = clientToNormalizedPoint(event.clientX, event.clientY);
    if (!pt) return;
    const nextPoints = clonePoints(active.latestPoints);
    nextPoints[active.vertexIndex] = pt;
    active.latestPoints = nextPoints;
    setDragPreview({ layerId: active.layerId, points: nextPoints });
  };

  const handleSvgPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragPreview(null);
    if (svgRef.current && typeof svgRef.current.releasePointerCapture === "function") {
      try {
        svgRef.current.releasePointerCapture(active.pointerId);
      } catch {
        // ignore
      }
    }
    const validation = validateRotoPolygon(active.latestPoints);
    if (!validation.ok) {
      setLocalError(validation.error ?? "頂点形状が不正なため変更を取り消しました。");
      return;
    }
    const res = store.updateLayerPointsAtTime(
      projectId,
      clipId,
      active.layerId,
      active.timeMs,
      active.latestPoints,
    );
    if (res.ok) {
      setVertexDrafts({});
      setInvalidVertexKeys({});
    }
    reportMutationResult(res);
  };

  const handleVertexDraftChange = (
    layer: RotoMatteLayer,
    vertexIndex: number,
    axis: "x" | "y",
    raw: string,
  ) => {
    const key = `${vertexIndex}:${axis}`;
    setVertexDrafts((prev) => ({ ...prev, [key]: raw }));
    if (layer.locked || disabled) return;

    const trimmed = raw.trim();
    if (trimmed === "") {
      setInvalidVertexKeys((prev) => ({ ...prev, [key]: true }));
      setLocalError(`頂点 ${vertexIndex + 1} の ${axis.toUpperCase()} 座標を入力してください。`);
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0 || num > 1) {
      setInvalidVertexKeys((prev) => ({ ...prev, [key]: true }));
      setLocalError(`頂点 ${vertexIndex + 1} の ${axis.toUpperCase()} 座標は 0〜1 の数値です。`);
      return;
    }
    const currentPoints = evaluateLayerPointsAtTime(layer, state.playheadMs);
    const nextPoints = clonePoints(currentPoints);
    if (!nextPoints[vertexIndex]) return;
    nextPoints[vertexIndex] = {
      ...nextPoints[vertexIndex],
      [axis]: round4(num),
    };
    const polyCheck = validateRotoPolygon(nextPoints);
    if (!polyCheck.ok) {
      setInvalidVertexKeys((prev) => ({ ...prev, [key]: true }));
      setLocalError(polyCheck.error ?? "多角形が不正です。");
      return;
    }
    setInvalidVertexKeys((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    reportMutationResult(
      store.updateLayerPointsAtTime(projectId, clipId, layer.id, state.playheadMs, nextPoints),
    );
  };

  const selectedPoints = useMemo(() => {
    if (!selectedLayer) return [];
    if (dragPreview && dragPreview.layerId === selectedLayer.id) {
      return dragPreview.points;
    }
    return evaluateLayerPointsAtTime(selectedLayer, state.playheadMs);
  }, [selectedLayer, dragPreview, state.playheadMs]);

  const currentKeyframe = useMemo(() => {
    if (!selectedLayer) return null;
    const targetMs = Math.round(state.playheadMs);
    // Match tail keyframe for right-continuous duplicate-timestamp consistency
    for (let i = selectedLayer.keyframes.length - 1; i >= 0; i -= 1) {
      if (selectedLayer.keyframes[i].timeMs === targetMs) {
        return selectedLayer.keyframes[i];
      }
    }
    return selectedLayer.keyframes[0] ?? null;
  }, [selectedLayer, state.playheadMs]);

  const handleExportFormat = (format: "json" | "csv" | "md" | "svg") => {
    if (disabled) return;
    if (format === "json") {
      const text = serializeRotoMattePackJson(state);
      setExportText(text);
      downloadContent(text, "application/json;charset=utf-8", "roto-matte-pack.json");
    } else if (format === "csv") {
      const text = exportRotoMatteCsv(state, evalResult.stats);
      setExportText(text);
      downloadContent(text, "text/csv;charset=utf-8", "roto-matte-report.csv");
    } else if (format === "md") {
      const text = exportRotoMatteMarkdown(state, evalResult.stats);
      setExportText(text);
      downloadContent(text, "text/markdown;charset=utf-8", "roto-matte-report.md");
    } else {
      const text = exportRotoMatteSvg(state, 640, 360);
      setExportText(text);
      downloadContent(text, "image/svg+xml;charset=utf-8", "roto-matte-shapes.svg");
    }
  };

  const renderSvgCells = () => {
    if (state.viewMode === "overlay") return null;
    const cellW = SVG_VIEW_W / PREVIEW_GRID_W;
    const cellH = SVG_VIEW_H / PREVIEW_GRID_H;
    const rects = [];
    for (let y = 0; y < PREVIEW_GRID_H; y += 1) {
      for (let x = 0; x < PREVIEW_GRID_W; x += 1) {
        const idx = y * PREVIEW_GRID_W + x;
        const a = evalResult.finalAlpha[idx] ?? 0;
        if (state.viewMode === "alpha") {
          const v = Math.max(0, Math.min(1, a));
          rects.push(
            <rect
              key={`a_${idx}`}
              x={x * cellW}
              y={y * cellH}
              width={cellW + 0.3}
              height={cellH + 0.3}
              fill="var(--text-primary)"
              fillOpacity={v.toFixed(2)}
            />,
          );
        } else if (a > 0.01) {
          const isSubject = effectiveBaseAlpha[idx] > 0.5;
          rects.push(
            <rect
              key={`c_${idx}`}
              x={x * cellW}
              y={y * cellH}
              width={cellW + 0.3}
              height={cellH + 0.3}
              fill={isSubject ? "var(--accent-focus)" : "var(--status-ok)"}
              fillOpacity={a.toFixed(2)}
            />,
          );
        }
      }
    }
    return rects;
  };

  return (
    <div
      data-testid="roto-matte-studio-panel"
      className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
    >
      {/* Collapsible Header */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <button
          type="button"
          disabled={disabled}
          data-testid="roto-matte-toggle"
          aria-expanded={open}
          onKeyDown={guardButtonKeyDown}
          onClick={() => {
            if (open) stopPlayback();
            setOpen((prev) => !prev);
          }}
          className={`flex min-w-0 items-center gap-1 rounded-[2px] border border-transparent bg-transparent px-0.5 py-0.5 text-left text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          )}
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.75} />
          <span>ロトマット / 保護マスク</span>
        </button>
        <span
          data-testid="roto-layer-count-badge"
          className="font-timecode shrink-0 text-[10px] text-[var(--text-muted)]"
        >
          {state.layers.length}/{ROTO_MATTE_LIMITS.maxLayers}層
        </span>
      </div>

      {/* Single unified role="alert" element for the entire studio */}
      {activeAlertMessage && (
        <div
          id={alertId}
          role="alert"
          data-testid="roto-matte-alert"
          className="flex flex-col gap-1 break-words rounded-[2px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-1.5 py-1 text-[10px] font-medium leading-snug text-[var(--status-danger-on-solid)]"
        >
          <span>{activeAlertMessage}</span>
          {(snapshot.quarantined || snapshot.globalCorrupted) && (
            <button
              type="button"
              disabled={disabled}
              data-testid="roto-release-quarantine-button"
              onKeyDown={guardButtonKeyDown}
              onClick={() =>
                setPendingConfirm({
                  kind: "release_quarantine",
                  resetGlobal: snapshot.globalCorrupted,
                })
              }
              className={`self-start rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
            >
              {snapshot.globalCorrupted ? "破損データを初期化して復旧" : "隔離を解除して初期化"}
            </button>
          )}
        </div>
      )}

      {open && (
        <div className="flex min-w-0 flex-col gap-2 border-t border-[var(--border-subtle)] pt-1.5">
          {/* Quick Actions: Undo / Redo / View Mode */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={disabled || snapshot.past.length === 0}
                data-testid="roto-undo-button"
                aria-label="ロトマットを元に戻す"
                onKeyDown={guardButtonKeyDown}
                onClick={() => {
                  const res = store.undo(projectId, clipId);
                  if (res.ok) {
                    setVertexDrafts({});
                    setInvalidVertexKeys({});
                  }
                  reportMutationResult(res);
                }}
                className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
              >
                <Undo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span>戻す</span>
              </button>
              <button
                type="button"
                disabled={disabled || snapshot.future.length === 0}
                data-testid="roto-redo-button"
                aria-label="ロトマットをやり直す"
                onKeyDown={guardButtonKeyDown}
                onClick={() => {
                  const res = store.redo(projectId, clipId);
                  if (res.ok) {
                    setVertexDrafts({});
                    setInvalidVertexKeys({});
                  }
                  reportMutationResult(res);
                }}
                className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
              >
                <Redo2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span>やり直す</span>
              </button>
            </div>
            <div data-testid="roto-view-mode-group" className="flex flex-wrap items-center gap-0.5">
              {VIEW_MODE_OPTIONS.map((opt) => {
                const active = state.viewMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`roto-view-${opt.id}`}
                    aria-pressed={active}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => store.setViewMode(projectId, clipId, opt.id)}
                    className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Realtime SVG Preview Canvas */}
          <div className="min-w-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_VIEW_W} ${SVG_VIEW_H}`}
              data-testid="roto-preview-svg"
              data-view-mode={state.viewMode}
              aria-label="ロトマットプレビュー"
              tabIndex={disabled ? -1 : 0}
              onPointerMove={handleSvgPointerMove}
              onPointerUp={handleSvgPointerUp}
              onPointerCancel={() => cancelActiveDrag()}
              onLostPointerCapture={() => cancelActiveDrag()}
              onBlur={() => cancelActiveDrag()}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e) || e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key === "Escape" && dragRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelActiveDrag();
                }
              }}
              className="block h-auto w-full select-none"
            >
              {/* Background */}
              <rect
                x={0}
                y={0}
                width={SVG_VIEW_W}
                height={SVG_VIEW_H}
                fill={state.viewMode === "alpha" ? "var(--meter-well-bg)" : "var(--checker-a)"}
              />
              {state.viewMode === "overlay" && (
                <g>
                  {/* Schematic studio plate showing subject, green logo, boom mic & light stand */}
                  <rect x={0} y={0} width={SVG_VIEW_W} height={SVG_VIEW_H} fill="var(--bg-panel)" />
                  <rect x={0} y={0} width={42} height={180} fill="var(--bg-active)" />
                  <rect x={282} y={0} width={38} height={180} fill="var(--bg-active)" />
                  <line
                    x1={32}
                    y1={8}
                    x2={132}
                    y2={42}
                    stroke="var(--text-muted)"
                    strokeWidth={5}
                  />
                  <ellipse
                    cx={160}
                    cy={64}
                    rx={32}
                    ry={34}
                    fill="var(--tone-amber-bg-strong)"
                    stroke="var(--tone-amber-border)"
                    strokeWidth={1.5}
                  />
                  <rect
                    x={104}
                    y={100}
                    width={112}
                    height={80}
                    rx={12}
                    fill="var(--tone-blue-bg-strong)"
                    stroke="var(--tone-blue-border)"
                    strokeWidth={1.5}
                  />
                  <rect
                    x={140}
                    y={122}
                    width={40}
                    height={26}
                    rx={4}
                    fill="var(--tone-emerald-bg-strong)"
                    stroke="var(--status-ok)"
                    strokeWidth={1.5}
                  />
                </g>
              )}

              {/* Computed alpha / composite cells */}
              {renderSvgCells()}

              {/* Layer polygons in priority order (garbage first, holdout on top) */}
              {state.viewMode !== "alpha" &&
                [
                  ...state.layers.filter((l) => l.kind === "garbage"),
                  ...state.layers.filter((l) => l.kind === "holdout"),
                ].map((layer) => {
                  const pts =
                    dragPreview && dragPreview.layerId === layer.id
                      ? dragPreview.points
                      : evaluateLayerPointsAtTime(layer, state.playheadMs);
                  if (pts.length < 3) return null;
                  const isSel = selectedLayer?.id === layer.id;
                  const color =
                    layer.kind === "garbage" ? "var(--status-danger)" : "var(--status-ok)";
                  return (
                    <polygon
                      key={layer.id}
                      data-testid={`roto-polygon-${layer.id}`}
                      data-layer-kind={layer.kind}
                      points={formatPointsAttr(pts)}
                      fill={color}
                      fillOpacity={
                        layer.enabled ? (state.viewMode === "overlay" ? 0.28 : 0.14) : 0.05
                      }
                      stroke={color}
                      strokeWidth={isSel ? 2.2 : 1.2}
                      strokeDasharray={layer.enabled ? (layer.inverted ? "4 2" : undefined) : "2 3"}
                    />
                  );
                })}

              {/* Interactive vertex handles for selected layer */}
              {selectedLayer &&
                !selectedLayer.locked &&
                !disabled &&
                selectedPoints.map((pt, vIdx) => {
                  const slot = `p${vIdx + 1}`;
                  return (
                    <circle
                      key={`h_${selectedLayer.id}_${slot}`}
                      data-testid={`roto-vertex-handle-${vIdx}`}
                      cx={pt.x * SVG_VIEW_W}
                      cy={pt.y * SVG_VIEW_H}
                      r={4.5}
                      fill="var(--bg-surface)"
                      stroke={
                        selectedLayer.kind === "garbage"
                          ? "var(--status-danger)"
                          : "var(--status-ok)"
                      }
                      strokeWidth={1.8}
                      onPointerDown={(e) => handleVertexPointerDown(e, selectedLayer, vIdx)}
                    />
                  );
                })}
            </svg>

            {/* Coverage Stats Strip */}
            <div
              data-testid="roto-matte-stats"
              className="grid grid-cols-3 gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] tabular-nums"
            >
              <div className="flex flex-col">
                <span className="text-[var(--text-muted)]">不透明率</span>
                <span
                  data-testid="roto-stat-opaque"
                  className="font-semibold text-[var(--text-primary)]"
                >
                  {formatPct(evalResult.stats.finalOpaqueRatio)}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[var(--text-muted)]">除外率</span>
                <span
                  data-testid="roto-stat-excluded"
                  className="font-semibold text-[var(--btn-danger-fg)]"
                >
                  {formatPct(evalResult.stats.excludedRatio)}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[var(--text-muted)]">保護率</span>
                <span
                  data-testid="roto-stat-protected"
                  className="font-semibold text-[var(--status-ok)]"
                >
                  {formatPct(evalResult.stats.protectedRatio)}
                </span>
              </div>
            </div>
          </div>

          {/* 6 Studio Presets */}
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">
              スタジオプリセット
            </span>
            <div className="grid grid-cols-2 gap-1">
              {ROTO_MATTE_PRESETS.map((preset) => {
                const active = state.activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`roto-preset-${preset.id}`}
                    aria-pressed={active}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => handlePresetClick(preset.id, preset.label)}
                    className={`rounded-[2px] border px-1.5 py-1 text-left text-[10px] leading-tight ${DISABLED_CONTROL_CLS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Layer Stack Controls */}
          <div className="flex min-w-0 flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={disabled || state.layers.length >= ROTO_MATTE_LIMITS.maxLayers}
                data-testid="roto-add-garbage-button"
                onKeyDown={guardButtonKeyDown}
                onClick={() => reportMutationResult(store.addLayer(projectId, clipId, "garbage"))}
                className={`flex flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CONTROL_CLS}`}
              >
                <Plus className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span>ガベージ追加</span>
              </button>
              <button
                type="button"
                disabled={disabled || state.layers.length >= ROTO_MATTE_LIMITS.maxLayers}
                data-testid="roto-add-holdout-button"
                onKeyDown={guardButtonKeyDown}
                onClick={() => reportMutationResult(store.addLayer(projectId, clipId, "holdout"))}
                className={`flex flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-1 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] ${DISABLED_CONTROL_CLS}`}
              >
                <Plus className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span>ホールドアウト追加</span>
              </button>
            </div>

            {state.layers.length === 0 ? (
              <p
                data-testid="roto-layers-empty"
                className="m-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]"
              >
                マスク層がまだありません。上のボタンかプリセットから追加してください。
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {state.layers.map((layer, idx) => {
                  const isSel = selectedLayer?.id === layer.id;
                  return (
                    <li
                      key={layer.id}
                      data-testid={`roto-layer-item-${layer.id}`}
                      className={`flex min-w-0 flex-wrap items-center justify-between gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] ${
                        isSel
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={disabled}
                        onKeyDown={guardButtonKeyDown}
                        onClick={() => store.selectLayer(projectId, clipId, layer.id)}
                        className={`flex min-w-0 flex-1 items-center gap-1 border border-transparent bg-transparent p-0 text-left text-[10px] text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                      >
                        <span
                          className={`inline-block shrink-0 rounded-[2px] px-1 py-0.5 text-[10px] font-medium ${
                            layer.kind === "garbage"
                              ? "bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                              : "bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                          }`}
                        >
                          {layer.kind === "garbage" ? "除外" : "保護"}
                        </span>
                        <span className="break-words">{layer.name}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={disabled || layer.locked}
                          aria-label={layer.enabled ? "層を無効化" : "層を有効化"}
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            reportMutationResult(
                              store.updateLayerProps(projectId, clipId, layer.id, {
                                enabled: !layer.enabled,
                              }),
                            )
                          }
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                        >
                          {layer.enabled ? (
                            <Eye className="h-3 w-3" strokeWidth={1.75} />
                          ) : (
                            <EyeOff className="h-3 w-3" strokeWidth={1.75} />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid={`roto-lock-${layer.id}`}
                          aria-label={layer.locked ? "層のロックを解除" : "層をロック"}
                          aria-pressed={layer.locked}
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            reportMutationResult(store.toggleLayerLock(projectId, clipId, layer.id))
                          }
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                        >
                          {layer.locked ? (
                            <Lock
                              className="h-3 w-3 text-[var(--status-warn)]"
                              strokeWidth={1.75}
                            />
                          ) : (
                            <Unlock className="h-3 w-3" strokeWidth={1.75} />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={disabled || idx === 0}
                          aria-label="層を上へ移動"
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            reportMutationResult(store.moveLayer(projectId, clipId, layer.id, "up"))
                          }
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={disabled || idx === state.layers.length - 1}
                          aria-label="層を下へ移動"
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            reportMutationResult(
                              store.moveLayer(projectId, clipId, layer.id, "down"),
                            )
                          }
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          disabled={disabled || state.layers.length >= ROTO_MATTE_LIMITS.maxLayers}
                          aria-label="層を複製"
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            reportMutationResult(store.duplicateLayer(projectId, clipId, layer.id))
                          }
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                        >
                          <Copy className="h-3 w-3" strokeWidth={1.75} />
                        </button>
                        <button
                          type="button"
                          disabled={disabled || layer.locked}
                          data-testid={`roto-delete-${layer.id}`}
                          aria-label="層を削除"
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            setPendingConfirm({
                              kind: "delete_layer",
                              layerId: layer.id,
                              layerName: layer.name,
                            })
                          }
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--status-danger)] hover:bg-[var(--status-danger)] hover:text-[var(--status-danger-on-solid)] ${DISABLED_CONTROL_CLS}`}
                        >
                          <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Selected Layer Properties & Keyframes */}
          {selectedLayer && (
            <div
              data-testid="roto-selected-layer-editor"
              className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <input
                  type="text"
                  disabled={disabled || selectedLayer.locked}
                  aria-label="マスク層名"
                  aria-invalid={nameInvalid ? true : undefined}
                  value={nameDraft ?? selectedLayer.name}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setNameDraft(nextVal);
                    if (nextVal.trim().length === 0) {
                      setNameInvalid(true);
                      setLocalError("マスク層名を入力してください。");
                      return;
                    }
                    setNameInvalid(false);
                    reportMutationResult(
                      store.updateLayerProps(projectId, clipId, selectedLayer.id, {
                        name: nextVal,
                      }),
                    );
                  }}
                  onBlur={() => {
                    setNameDraft(null);
                    setNameInvalid(false);
                  }}
                  className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                    nameInvalid ? "border-[var(--status-danger)]" : "border-[var(--border-subtle)]"
                  }`}
                />
                <button
                  type="button"
                  disabled={disabled || selectedLayer.locked}
                  data-testid="roto-invert-toggle"
                  aria-pressed={selectedLayer.inverted}
                  onKeyDown={guardButtonKeyDown}
                  onClick={() =>
                    reportMutationResult(
                      store.updateLayerProps(projectId, clipId, selectedLayer.id, {
                        inverted: !selectedLayer.inverted,
                      }),
                    )
                  }
                  className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                    selectedLayer.inverted
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  反転 {selectedLayer.inverted ? "ON" : "OFF"}
                </button>
              </div>

              {/* Feather / Expansion / Opacity sliders */}
              <div className="flex flex-col gap-1 text-[10px]">
                <label
                  htmlFor={featherSliderId}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-[var(--text-secondary)]">境界ぼかし</span>
                  <span className="font-timecode text-[var(--text-primary)]">
                    {selectedLayer.featherPx} px
                  </span>
                </label>
                <input
                  id={featherSliderId}
                  type="range"
                  className="st-range w-full"
                  disabled={disabled || selectedLayer.locked}
                  data-testid="roto-feather-slider"
                  min={ROTO_MATTE_LIMITS.minFeatherPx}
                  max={ROTO_MATTE_LIMITS.maxFeatherPx}
                  step={1}
                  value={selectedLayer.featherPx}
                  onChange={(e) =>
                    reportMutationResult(
                      store.updateLayerProps(projectId, clipId, selectedLayer.id, {
                        featherPx: Number(e.target.value),
                      }),
                    )
                  }
                />

                <label
                  htmlFor={expansionSliderId}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-[var(--text-secondary)]">収縮 / 拡張</span>
                  <span className="font-timecode text-[var(--text-primary)]">
                    {selectedLayer.expansionPx > 0
                      ? `+${selectedLayer.expansionPx}`
                      : selectedLayer.expansionPx}{" "}
                    px
                  </span>
                </label>
                <input
                  id={expansionSliderId}
                  type="range"
                  className="st-range w-full"
                  disabled={disabled || selectedLayer.locked}
                  data-testid="roto-expansion-slider"
                  min={ROTO_MATTE_LIMITS.minExpansionPx}
                  max={ROTO_MATTE_LIMITS.maxExpansionPx}
                  step={1}
                  value={selectedLayer.expansionPx}
                  onChange={(e) =>
                    reportMutationResult(
                      store.updateLayerProps(projectId, clipId, selectedLayer.id, {
                        expansionPx: Number(e.target.value),
                      }),
                    )
                  }
                />

                <label
                  htmlFor={opacitySliderId}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-[var(--text-secondary)]">不透明度</span>
                  <span className="font-timecode text-[var(--text-primary)]">
                    {selectedLayer.opacity}%
                  </span>
                </label>
                <input
                  id={opacitySliderId}
                  type="range"
                  className="st-range w-full"
                  disabled={disabled || selectedLayer.locked}
                  data-testid="roto-opacity-slider"
                  min={ROTO_MATTE_LIMITS.minOpacity}
                  max={ROTO_MATTE_LIMITS.maxOpacity}
                  step={1}
                  value={selectedLayer.opacity}
                  onChange={(e) =>
                    reportMutationResult(
                      store.updateLayerProps(projectId, clipId, selectedLayer.id, {
                        opacity: Number(e.target.value),
                      }),
                    )
                  }
                />
              </div>

              {/* Vertex Coordinate Inputs */}
              <div className="flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-1">
                <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                  頂点座標（{selectedPoints.length} 点・0〜1）
                </span>
                <div className="grid max-h-[168px] grid-cols-1 gap-1 overflow-y-auto pr-0.5">
                  {selectedPoints.map((pt, idx) => {
                    const xKey = `${idx}:x`;
                    const yKey = `${idx}:y`;
                    const rowId = `vertex_row_${selectedLayer.id}_p${idx + 1}`;
                    return (
                      <div key={rowId} className="flex items-center gap-1 text-[10px]">
                        <span className="font-timecode w-5 shrink-0 text-[var(--text-muted)]">
                          P{idx + 1}
                        </span>
                        <input
                          type="text"
                          disabled={disabled || selectedLayer.locked}
                          data-testid={`roto-vertex-x-${idx}`}
                          aria-label={`頂点 ${idx + 1} X`}
                          aria-invalid={invalidVertexKeys[xKey] ? true : undefined}
                          aria-describedby={invalidVertexKeys[xKey] ? alertId : undefined}
                          value={vertexDrafts[xKey] ?? pt.x.toFixed(3)}
                          onChange={(e) =>
                            handleVertexDraftChange(selectedLayer, idx, "x", e.target.value)
                          }
                          onBlur={() => {
                            if (!invalidVertexKeys[xKey]) {
                              setVertexDrafts((prev) => {
                                if (!(xKey in prev)) return prev;
                                const next = { ...prev };
                                delete next[xKey];
                                return next;
                              });
                            }
                          }}
                          className={`font-timecode min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                            invalidVertexKeys[xKey]
                              ? "border-[var(--status-danger)]"
                              : "border-[var(--border-subtle)]"
                          }`}
                        />
                        <input
                          type="text"
                          disabled={disabled || selectedLayer.locked}
                          data-testid={`roto-vertex-y-${idx}`}
                          aria-label={`頂点 ${idx + 1} Y`}
                          aria-invalid={invalidVertexKeys[yKey] ? true : undefined}
                          aria-describedby={invalidVertexKeys[yKey] ? alertId : undefined}
                          value={vertexDrafts[yKey] ?? pt.y.toFixed(3)}
                          onChange={(e) =>
                            handleVertexDraftChange(selectedLayer, idx, "y", e.target.value)
                          }
                          onBlur={() => {
                            if (!invalidVertexKeys[yKey]) {
                              setVertexDrafts((prev) => {
                                if (!(yKey in prev)) return prev;
                                const next = { ...prev };
                                delete next[yKey];
                                return next;
                              });
                            }
                          }}
                          className={`font-timecode min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                            invalidVertexKeys[yKey]
                              ? "border-[var(--status-danger)]"
                              : "border-[var(--border-subtle)]"
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Keyframe Timeline & Playback */}
              <div className="flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-1">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={disabled || maxTimeMs <= 0}
                      data-testid="roto-play-toggle"
                      aria-label={isPlaying ? "再生を停止" : "キーフレームを再生"}
                      aria-pressed={isPlaying}
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => (isPlaying ? stopPlayback() : setIsPlaying(true))}
                      className={`flex h-5 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                    >
                      {isPlaying ? (
                        <Pause className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
                      ) : (
                        <Play className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
                      )}
                      <span>{isPlaying ? "停止" : "再生"}</span>
                    </button>
                    <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
                      {Math.round(state.playheadMs)}ms
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={disabled || selectedLayer.locked}
                    data-testid="roto-add-keyframe-button"
                    onKeyDown={guardButtonKeyDown}
                    onClick={() =>
                      reportMutationResult(
                        store.upsertLayerKeyframe(
                          projectId,
                          clipId,
                          selectedLayer.id,
                          state.playheadMs,
                          currentKeyframe?.easing ?? "linear",
                          selectedPoints,
                        ),
                      )
                    }
                    className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                  >
                    経由点打刻
                  </button>
                </div>

                <input
                  type="range"
                  className="st-range w-full"
                  disabled={disabled}
                  data-testid="roto-playhead-slider"
                  aria-label="評価時刻"
                  min={0}
                  max={Math.max(2000, maxTimeMs)}
                  step={50}
                  value={state.playheadMs}
                  onChange={(e) => store.setPlayheadMs(projectId, clipId, Number(e.target.value))}
                />

                <div className="flex flex-wrap items-center gap-1">
                  {selectedLayer.keyframes.map((kf) => (
                    <div
                      key={kf.id}
                      className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px]"
                    >
                      <button
                        type="button"
                        disabled={disabled}
                        onKeyDown={guardButtonKeyDown}
                        onClick={() => store.setPlayheadMs(projectId, clipId, kf.timeMs)}
                        className={`font-timecode border border-transparent bg-transparent p-0 text-[10px] text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                      >
                        {kf.timeMs}ms
                      </button>
                      <select
                        disabled={disabled || selectedLayer.locked}
                        aria-label={`${kf.timeMs}ms イージング`}
                        value={kf.easing}
                        onChange={(e) =>
                          reportMutationResult(
                            store.upsertLayerKeyframe(
                              projectId,
                              clipId,
                              selectedLayer.id,
                              kf.timeMs,
                              e.target.value as RotoMatteEasing,
                              kf.points,
                            ),
                          )
                        }
                        className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                      >
                        {EASING_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      {selectedLayer.keyframes.length > 1 && (
                        <button
                          type="button"
                          disabled={disabled || selectedLayer.locked}
                          aria-label={`${kf.timeMs}ms の経由点を削除`}
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            reportMutationResult(
                              store.deleteLayerKeyframe(projectId, clipId, selectedLayer.id, kf.id),
                            )
                          }
                          className={`border border-transparent bg-transparent px-0.5 text-[10px] text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLS}`}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Export / Import Section */}
          <div className="flex min-w-0 flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">
              書き出し・読み込み
            </span>
            <div className="grid grid-cols-4 gap-1">
              {(["json", "csv", "md", "svg"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={disabled}
                  data-testid={`roto-export-${fmt}-button`}
                  onKeyDown={guardButtonKeyDown}
                  onClick={() => handleExportFormat(fmt)}
                  className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
                  <span>{fmt.toUpperCase()}</span>
                </button>
              ))}
            </div>

            {exportText && (
              <textarea
                readOnly
                rows={3}
                disabled={disabled}
                data-testid="roto-export-textarea"
                aria-label="書き出し結果"
                value={exportText}
                className={`font-timecode w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 text-[10px] text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
              />
            )}

            <div className="flex flex-col gap-1 pt-0.5">
              <textarea
                id={importTextareaId}
                rows={2}
                disabled={disabled}
                data-testid="roto-import-textarea"
                aria-label="読み込むロトマット JSON"
                aria-invalid={importInvalid ? true : undefined}
                aria-describedby={importInvalid ? alertId : undefined}
                placeholder="JSON パックを貼り付け"
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value);
                  if (importInvalid) setImportInvalid(false);
                }}
                className={`font-timecode w-full min-w-0 resize-y rounded-[2px] border bg-[var(--bg-panel)] p-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS} ${
                  importInvalid ? "border-[var(--status-danger)]" : "border-[var(--border-subtle)]"
                }`}
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="roto-import-json-button"
                  onKeyDown={guardButtonKeyDown}
                  onClick={() => handleParseAndRequestImport(importText)}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Upload className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span>JSON 適用</span>
                </button>
                <label
                  htmlFor={fileInputId}
                  className={`flex items-center justify-center rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                    disabled
                      ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                      : "cursor-pointer border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  ファイル
                </label>
                <input
                  ref={fileInputRef}
                  id={fileInputId}
                  type="file"
                  accept="application/json,.json"
                  disabled={disabled}
                  data-testid="roto-import-file-input"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>

            {statusNote && !activeAlertMessage && (
              <p
                role="status"
                data-testid="roto-matte-status"
                className="m-0 break-words rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-emerald-fg)]"
              >
                {statusNote}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Modal (Delete / Preset Overwrite / Import Overwrite / Release Quarantine) */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="roto-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-[320px] flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[var(--text-primary)]">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold">
              <ShieldAlert
                className="h-4 w-4 shrink-0 text-[var(--status-warn)]"
                strokeWidth={1.75}
              />
              <span>
                {pendingConfirm.kind === "delete_layer"
                  ? "マスク層の削除確認"
                  : pendingConfirm.kind === "apply_preset"
                    ? "プリセット置換の確認"
                    : pendingConfirm.kind === "import_pack"
                      ? "設定読み込みの確認"
                      : "隔離解除・初期化の確認"}
              </span>
            </div>
            <p className="m-0 break-words text-[10px] leading-relaxed text-[var(--text-secondary)]">
              {pendingConfirm.kind === "delete_layer"
                ? `「${pendingConfirm.layerName}」を削除します。よろしいですか？（元に戻すで復元できます）`
                : pendingConfirm.kind === "apply_preset"
                  ? `現在のマスク層をプリセット「${pendingConfirm.label}」で置き換えます。よろしいですか？`
                  : pendingConfirm.kind === "import_pack"
                    ? `読み込んだ設定（${pendingConfirm.layerCount} 層）で現在のマスク構成を置き換えます。よろしいですか？`
                    : pendingConfirm.resetGlobal
                      ? "破損した保存領域を初期化して既定値から再開します。生データは失われます。よろしいですか？"
                      : "このクリップの隔離データを解除し、既定値から再開します。よろしいですか？"}
            </p>
            <div className="flex items-center justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="roto-confirm-cancel"
                onKeyDown={guardButtonKeyDown}
                onClick={() => {
                  confirmBusyRef.current = false;
                  setPendingConfirm(null);
                }}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="roto-confirm-ok"
                onKeyDown={guardButtonKeyDown}
                onClick={handleConfirmAction}
                className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110"
              >
                確定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
