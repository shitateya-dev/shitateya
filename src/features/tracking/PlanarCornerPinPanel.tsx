import {
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  Grid3x3,
  Move,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildPerspectiveGridLines,
  CORNER_KEYS,
  CORNER_LABELS,
  type CornerKey,
  type CornerPinQuad,
  cloneQuad,
  evaluatePlanarStateAtTime,
  exportAfterEffectsCornerPinText,
  exportPlanarCsv,
  exportPlanarMarkdown,
  exportPlanarPackJson,
  exportPlanarSvg,
  FEATHER_MAX_PX,
  FEATHER_MIN_PX,
  GLARE_MAX,
  GLARE_MIN,
  homographyToCssMatrix3d,
  MAX_PACK_UTF8_BYTES,
  MAX_PLANAR_KEYFRAMES,
  OPACITY_MAX,
  OPACITY_MIN,
  PLANAR_BUILTIN_PRESETS,
  PLANAR_EASING_OPTIONS,
  type PlanarCornerPinState,
  type PlanarEasing,
  type PlanarPresetId,
  type PlanarSurfaceColorToken,
  parsePlanarPackJson,
  projectPoint,
  resolveSurfaceColorOption,
  SURFACE_COLOR_OPTIONS,
  sortKeyframesStable,
  validateQuadGeometry,
  validateSurfaceLabel,
} from "./planarCornerPinEngine";
import { buildScopeKey, planarCornerPinActions, usePlanarCornerPin } from "./planarCornerPinStore";

export interface PlanarCornerPinPanelProps {
  readonly projectId?: string | null;
  readonly clipId?: string | null;
  readonly scopeKey?: string | null;
  readonly disabled?: boolean;
  readonly storageOverride?: Storage | null;
  readonly className?: string;
}

const PREVIEW_W = 240;
const PREVIEW_H = 135;
const RAF_MAX_DT_MS = 100;

type ExportKind = "json" | "ae" | "csv" | "md" | "svg";

type CoordDraftMap = Record<`${CornerKey}.${"x" | "y"}`, string>;

function quadToDrafts(quad: CornerPinQuad): CoordDraftMap {
  const fmt = (v: number) => Number(v.toFixed(4)).toString();
  return {
    "tl.x": fmt(quad.tl.x),
    "tl.y": fmt(quad.tl.y),
    "tr.x": fmt(quad.tr.x),
    "tr.y": fmt(quad.tr.y),
    "br.x": fmt(quad.br.x),
    "br.y": fmt(quad.br.y),
    "bl.x": fmt(quad.bl.x),
    "bl.y": fmt(quad.bl.y),
  };
}

function parseDraftsToQuad(
  drafts: CoordDraftMap,
): { ok: true; quad: CornerPinQuad } | { ok: false; invalidFields: Set<string>; message: string } {
  const invalidFields = new Set<string>();
  const readVal = (key: `${CornerKey}.${"x" | "y"}`): number | null => {
    const raw = drafts[key].trim();
    if (raw.length === 0) {
      invalidFields.add(key);
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      invalidFields.add(key);
      return null;
    }
    return parsed;
  };
  const tlx = readVal("tl.x");
  const tly = readVal("tl.y");
  const trx = readVal("tr.x");
  const try_ = readVal("tr.y");
  const brx = readVal("br.x");
  const bry = readVal("br.y");
  const blx = readVal("bl.x");
  const bly = readVal("bl.y");
  if (
    tlx === null ||
    tly === null ||
    trx === null ||
    try_ === null ||
    brx === null ||
    bry === null ||
    blx === null ||
    bly === null
  ) {
    return {
      ok: false,
      invalidFields,
      message: "四隅座標に空欄または無効な数値があります。0.0〜1.0 の数値を入力してください。",
    };
  }
  const quad: CornerPinQuad = {
    tl: { x: tlx, y: tly },
    tr: { x: trx, y: try_ },
    br: { x: brx, y: bry },
    bl: { x: blx, y: bly },
  };
  const geo = validateQuadGeometry(quad);
  if (!geo.valid) {
    for (const ck of CORNER_KEYS) {
      invalidFields.add(`${ck}.x`);
      invalidFields.add(`${ck}.y`);
    }
    return {
      ok: false,
      invalidFields,
      message: geo.message ?? "四隅が有効な凸四角形ではありません。",
    };
  }
  return { ok: true, quad };
}

function isImeOrModifiedButtonKey(e: ReactKeyboardEvent<HTMLElement>): boolean {
  const native = e.nativeEvent as KeyboardEvent | undefined;
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return true;
  if (native?.isComposing || native?.keyCode === 229) return true;
  return false;
}

function guardButtonKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>): void {
  if (e.key !== "Enter" && e.key !== " ") return;
  if (isImeOrModifiedButtonKey(e)) {
    e.preventDefault();
  }
}

function buildEffectiveScopeKey(props: PlanarCornerPinPanelProps): string {
  if (props.scopeKey && props.scopeKey.trim().length > 0) {
    return encodeURIComponent(props.scopeKey.trim());
  }
  return buildScopeKey(props.projectId, props.clipId);
}

export function PlanarCornerPinPanel(props: PlanarCornerPinPanelProps) {
  const { disabled = false, storageOverride, className = "" } = props;
  const scopeKey = buildEffectiveScopeKey(props);
  const actions = useMemo(() => planarCornerPinActions(storageOverride), [storageOverride]);
  const snapshot = usePlanarCornerPin(scopeKey, storageOverride);
  const state = snapshot.state;
  const featherFilterId = `planar-feather-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const sortedKeyframes = useMemo(() => sortKeyframesStable(state.keyframes), [state.keyframes]);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [selectedKfId, setSelectedKfId] = useState<string>(sortedKeyframes[0]?.id ?? "kf-0");
  const [isPlaying, setIsPlaying] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [exportPreviewText, setExportPreviewText] = useState<string | null>(null);
  const [exportPreviewLabel, setExportPreviewLabel] = useState<string>("");

  // Pending import confirmation modal state
  const [pendingImport, setPendingImport] = useState<{
    readonly fileName: string;
    readonly state: PlanarCornerPinState;
  } | null>(null);

  // Dragging corner handle state (draft only; commits on pointerup)
  const [draggingCorner, setDraggingCorner] = useState<CornerKey | null>(null);
  const [dragDraftQuad, setDragDraftQuad] = useState<CornerPinQuad | null>(null);
  const dragDraftQuadRef = useRef<CornerPinQuad | null>(null);
  const dragOriginQuadRef = useRef<CornerPinQuad | null>(null);
  const dragCornerRef = useRef<CornerKey | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // FileReader concurrency + abort tracking
  const readerRef = useRef<FileReader | null>(null);
  const importGenRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Tracked blob URLs for deterministic revoke on click exception & unmount
  const blobUrlsRef = useRef<Set<string>>(new Set());

  // Playback refs
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const currentTimeRef = useRef(currentTimeMs);
  currentTimeRef.current = currentTimeMs;
  const durationRef = useRef(state.durationMs);
  durationRef.current = state.durationMs;

  // Numeric & label drafts (never corrupt stored state on temporary empty/invalid text)
  const evaluated = useMemo(
    () => evaluatePlanarStateAtTime(state, currentTimeMs),
    [state, currentTimeMs],
  );
  const activeQuad = dragDraftQuad ?? evaluated.quad;
  const activeValidation = useMemo(() => validateQuadGeometry(activeQuad), [activeQuad]);
  const [coordDrafts, setCoordDrafts] = useState<CoordDraftMap>(() => quadToDrafts(evaluated.quad));
  const [coordInvalidFields, setCoordInvalidFields] = useState<Set<string>>(() => new Set());
  const [coordEditing, setCoordEditing] = useState(false);

  const [labelDraft, setLabelDraft] = useState(state.settings.surfaceLabel);
  const [labelInvalid, setLabelInvalid] = useState(false);
  const [labelEditing, setLabelEditing] = useState(false);

  const [timeDraft, setTimeDraft] = useState(String(currentTimeMs));
  const [timeEditing, setTimeEditing] = useState(false);

  const selectedKf = useMemo(
    () => sortedKeyframes.find((k) => k.id === selectedKfId) ?? sortedKeyframes[0] ?? null,
    [sortedKeyframes, selectedKfId],
  );

  // Sync drafts when committed state/time changes outside active typing/dragging
  useEffect(() => {
    if (!coordEditing && !draggingCorner) {
      setCoordDrafts(quadToDrafts(evaluated.quad));
      setCoordInvalidFields(new Set());
    }
  }, [evaluated.quad, coordEditing, draggingCorner]);

  useEffect(() => {
    if (!labelEditing) {
      setLabelDraft(state.settings.surfaceLabel);
      setLabelInvalid(false);
    }
  }, [state.settings.surfaceLabel, labelEditing]);

  useEffect(() => {
    if (!timeEditing) {
      setTimeDraft(String(Math.round(currentTimeMs)));
    }
  }, [currentTimeMs, timeEditing]);

  useEffect(() => {
    if (!sortedKeyframes.some((k) => k.id === selectedKfId)) {
      setSelectedKfId(sortedKeyframes[0]?.id ?? "kf-0");
    }
  }, [sortedKeyframes, selectedKfId]);

  const stopPlayback = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = null;
    lastFrameTsRef.current = null;
    setIsPlaying(false);
  }, []);

  const cancelDrag = useCallback(() => {
    if (
      dragCornerRef.current === null &&
      dragOriginQuadRef.current === null &&
      dragDraftQuadRef.current === null
    ) {
      return;
    }
    dragCornerRef.current = null;
    dragOriginQuadRef.current = null;
    dragDraftQuadRef.current = null;
    setDraggingCorner(null);
    setDragDraftQuad(null);
    setCoordEditing(false);
    setCoordInvalidFields(new Set());
  }, []);

  const abortActiveImport = useCallback(() => {
    importGenRef.current += 1;
    const reader = readerRef.current;
    readerRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on already-finished readers.
      }
    }
  }, []);

  const revokeAllTrackedBlobs = useCallback(() => {
    const urls = blobUrlsRef.current;
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const u of urls) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // Ignore revoke failure during cleanup.
        }
      }
    }
    urls.clear();
  }, []);

  // Reset transient UI state on scope switch
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      stopPlayback();
      cancelDrag();
      abortActiveImport();
      setPendingImport(null);
      setPanelError(null);
      setStatusMessage(null);
      setExportPreviewText(null);
      setCurrentTimeMs(0);
      setCoordEditing(false);
      setLabelEditing(false);
      setTimeEditing(false);
    }
  }, [scopeKey, stopPlayback, cancelDrag, abortActiveImport]);

  // Cancel transient operations when disabled
  useEffect(() => {
    if (disabled) {
      stopPlayback();
      cancelDrag();
      abortActiveImport();
      setPendingImport(null);
    }
  }, [disabled, stopPlayback, cancelDrag, abortActiveImport]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopPlayback();
      cancelDrag();
      abortActiveImport();
      revokeAllTrackedBlobs();
    };
  }, [stopPlayback, cancelDrag, abortActiveImport, revokeAllTrackedBlobs]);

  // Playback rAF loop with dt clamp + visibilitychange auto-stop
  useEffect(() => {
    if (!isPlaying || disabled) return;
    if (typeof requestAnimationFrame !== "function") {
      setIsPlaying(false);
      return;
    }

    const handleVisibility = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stopPlayback();
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    lastFrameTsRef.current = null;
    const tick = (now: number) => {
      if (typeof document !== "undefined" && document.hidden) {
        stopPlayback();
        return;
      }
      if (lastFrameTsRef.current === null) {
        lastFrameTsRef.current = now;
      } else {
        const dt = Math.max(0, Math.min(RAF_MAX_DT_MS, now - lastFrameTsRef.current));
        lastFrameTsRef.current = now;
        const nextTime = currentTimeRef.current + dt;
        const maxDur = durationRef.current;
        if (nextTime >= maxDur) {
          setCurrentTimeMs(maxDur);
          stopPlayback();
          return;
        }
        setCurrentTimeMs(nextTime);
      }
      rafIdRef.current = requestAnimationFrame(tick);
    };
    rafIdRef.current = requestAnimationFrame(tick);

    return () => {
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = null;
      lastFrameTsRef.current = null;
    };
  }, [isPlaying, disabled, stopPlayback]);

  // LIFO Escape handler for import confirm modal (highest priority inside this panel)
  useEffect(() => {
    if (!pendingImport) return;
    return registerModalEscapeHandler(() => {
      setPendingImport(null);
      setStatusMessage("読込をキャンセルしました。");
    });
  }, [pendingImport]);

  // LIFO Escape handler for corner drag cancel (does not push Undo)
  useEffect(() => {
    if (!draggingCorner) return;
    const onBlur = () => cancelDrag();
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("blur", onBlur);
    }
    const unregisterEsc = registerModalEscapeHandler(() => {
      cancelDrag();
      setStatusMessage("ドラッグ操作を中断して元の位置へ戻しました。");
    });
    return () => {
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("blur", onBlur);
      }
      unregisterEsc();
    };
  }, [draggingCorner, cancelDrag]);

  const handleTogglePlay = () => {
    if (disabled) return;
    if (isPlaying) {
      stopPlayback();
      return;
    }
    if (typeof document !== "undefined" && document.hidden) {
      setPanelError("タブが非表示の状態では再生を開始できません。");
      return;
    }
    setPanelError(null);
    if (currentTimeMs >= state.durationMs) {
      setCurrentTimeMs(0);
    }
    setIsPlaying(true);
  };

  const applyQuadCommit = useCallback(
    (nextQuad: CornerPinQuad): boolean => {
      const geo = validateQuadGeometry(nextQuad);
      if (!geo.valid) {
        setPanelError(geo.message ?? "四隅が有効な凸四角形ではありません。");
        return false;
      }
      const roundedTime = Math.round(currentTimeRef.current);
      const exactMatches = sortedKeyframes.filter((k) => k.timeMs === roundedTime);
      const res =
        exactMatches.length > 0
          ? actions.updateKeyframe(
              scopeKey,
              exactMatches[exactMatches.length - 1].id,
              { quad: nextQuad },
              true,
            )
          : actions.addKeyframe(scopeKey, {
              timeMs: roundedTime,
              quad: nextQuad,
              easing: "linear",
            });
      if (!res.ok) {
        setPanelError(res.error ?? "四隅の更新に失敗しました。");
        return false;
      }
      if (res.keyframeId) setSelectedKfId(res.keyframeId);
      setPanelError(null);
      return true;
    },
    [actions, scopeKey, sortedKeyframes],
  );

  // Corner drag pointer handlers
  const clientPointToNormalized = (
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg || typeof svg.getBoundingClientRect !== "function") return null;
    const rect = svg.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return null;
    }
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) };
  };

  const handleHandlePointerDown = (corner: CornerKey, e: ReactPointerEvent<SVGCircleElement>) => {
    if (disabled) return;
    e.stopPropagation();
    stopPlayback();
    const origin = cloneQuad(evaluated.quad);
    dragCornerRef.current = corner;
    dragOriginQuadRef.current = origin;
    dragDraftQuadRef.current = origin;
    setDraggingCorner(corner);
    setDragDraftQuad(origin);
    setPanelError(null);
    if (typeof e.currentTarget.setPointerCapture === "function") {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture error in synthetic DOM environments.
      }
    }
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const corner = dragCornerRef.current;
    if (!corner || disabled) return;
    const norm = clientPointToNormalized(e.clientX, e.clientY);
    if (!norm) return;
    const base = dragDraftQuadRef.current ?? dragOriginQuadRef.current ?? evaluated.quad;
    const next = { ...base, [corner]: norm };
    dragDraftQuadRef.current = next;
    setDragDraftQuad(next);
  };

  const handleSvgPointerUp = () => {
    const corner = dragCornerRef.current;
    if (!corner) return;
    const finalDraft = dragDraftQuadRef.current ?? dragDraftQuad;
    dragCornerRef.current = null;
    dragOriginQuadRef.current = null;
    dragDraftQuadRef.current = null;
    setDraggingCorner(null);
    setDragDraftQuad(null);
    if (finalDraft) {
      const geo = validateQuadGeometry(finalDraft);
      if (!geo.valid) {
        setPanelError(geo.message ?? "無効な四角形のため変更を破棄しました。");
        return;
      }
      applyQuadCommit(finalDraft);
    }
  };

  const handleCoordChange = (field: `${CornerKey}.${"x" | "y"}`, value: string) => {
    setCoordEditing(true);
    const nextDrafts: CoordDraftMap = { ...coordDrafts, [field]: value };
    setCoordDrafts(nextDrafts);
    const parsed = parseDraftsToQuad(nextDrafts);
    if (!parsed.ok) {
      setCoordInvalidFields(parsed.invalidFields);
      setPanelError(parsed.message);
      return;
    }
    setCoordInvalidFields(new Set());
    setPanelError(null);
  };

  const handleCoordBlur = () => {
    const parsed = parseDraftsToQuad(coordDrafts);
    setCoordEditing(false);
    if (!parsed.ok) {
      // Keep non-destructive error alert & restore visual draft back to valid quad
      setCoordDrafts(quadToDrafts(evaluated.quad));
      setCoordInvalidFields(new Set());
      setPanelError(parsed.message);
      return;
    }
    applyQuadCommit(parsed.quad);
  };

  const handleCoordKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      if (isImeOrModifiedButtonKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setCoordEditing(false);
      setCoordDrafts(quadToDrafts(evaluated.quad));
      setCoordInvalidFields(new Set());
      setPanelError(null);
      return;
    }
    if (e.key === "Enter" && !isImeOrModifiedButtonKey(e)) {
      e.preventDefault();
      const parsed = parseDraftsToQuad(coordDrafts);
      if (!parsed.ok) {
        setCoordInvalidFields(parsed.invalidFields);
        setPanelError(parsed.message);
        return;
      }
      setCoordEditing(false);
      applyQuadCommit(parsed.quad);
    }
  };

  const handleApplyPreset = (presetId: PlanarPresetId) => {
    if (disabled) return;
    stopPlayback();
    const res = actions.applyPreset(scopeKey, presetId);
    if (!res.ok) {
      setPanelError(res.error ?? "プリセット適用に失敗しました。");
      return;
    }
    setCurrentTimeMs(0);
    setSelectedKfId("kf-0");
    setPanelError(null);
    const pName = PLANAR_BUILTIN_PRESETS.find((p) => p.id === presetId)?.name ?? presetId;
    setStatusMessage(`「${pName}」を適用しました（Undoで元へ戻せます）。`);
  };

  const handleAddKeyframe = () => {
    if (disabled) return;
    const res = actions.addKeyframe(scopeKey, {
      timeMs: Math.round(currentTimeMs),
      quad: cloneQuad(evaluated.quad),
      easing: selectedKf?.easing ?? "linear",
    });
    if (!res.ok) {
      setPanelError(res.error ?? "キーフレーム追加に失敗しました。");
      return;
    }
    if (res.keyframeId) setSelectedKfId(res.keyframeId);
    setPanelError(null);
    setStatusMessage(`${Math.round(currentTimeMs)}ms にキーフレームを追加しました。`);
  };

  const handleDeleteKeyframe = () => {
    if (disabled || !selectedKf) return;
    const res = actions.deleteKeyframe(scopeKey, selectedKf.id);
    if (!res.ok) {
      setPanelError(res.error ?? "キーフレーム削除に失敗しました。");
      return;
    }
    setPanelError(null);
    setStatusMessage("キーフレームを削除しました。");
  };

  const handleEasingChange = (easing: PlanarEasing) => {
    if (disabled || !selectedKf) return;
    const res = actions.updateKeyframe(scopeKey, selectedKf.id, { easing }, true);
    if (!res.ok) {
      setPanelError(res.error ?? "補間方式の変更に失敗しました。");
      return;
    }
    setPanelError(null);
  };

  const handleLabelChange = (value: string) => {
    setLabelEditing(true);
    setLabelDraft(value);
    const check = validateSurfaceLabel(value);
    if (!check.ok) {
      setLabelInvalid(true);
      setPanelError(check.error ?? "表面ラベルが無効です。");
      return;
    }
    setLabelInvalid(false);
    setPanelError(null);
  };

  const handleLabelCommit = () => {
    setLabelEditing(false);
    const check = validateSurfaceLabel(labelDraft);
    if (!check.ok || check.value === undefined) {
      setLabelInvalid(false);
      setLabelDraft(state.settings.surfaceLabel);
      setPanelError(check.error ?? "表面ラベルが無効です。");
      return;
    }
    const res = actions.updateSettings(scopeKey, { surfaceLabel: check.value }, true);
    if (!res.ok) {
      setPanelError(res.error ?? "表面ラベルの保存に失敗しました。");
      return;
    }
    setPanelError(null);
  };

  const handleDownloadText = (content: string, filename: string, mimeType: string) => {
    if (
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      setStatusMessage(`${filename} をプレビューへ出力しました。`);
      return;
    }
    let objectUrl: string | null = null;
    try {
      const blob = new Blob([content], { type: mimeType });
      objectUrl = URL.createObjectURL(blob);
      blobUrlsRef.current.add(objectUrl);
      if (typeof document !== "undefined" && typeof document.createElement === "function") {
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body?.appendChild(anchor);
        try {
          anchor.click();
        } finally {
          anchor.remove?.();
        }
      }
      setStatusMessage(`${filename} を書き出しました。`);
    } catch {
      setPanelError("書き出しファイルの生成またはダウンロードに失敗しました。");
    } finally {
      if (objectUrl) {
        blobUrlsRef.current.delete(objectUrl);
        if (typeof URL.revokeObjectURL === "function") {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore cleanup revoke failure.
          }
        }
      }
    }
  };

  const handleExport = (kind: ExportKind) => {
    if (disabled) return;
    setPanelError(null);
    if (kind === "json") {
      const text = exportPlanarPackJson(state);
      setExportPreviewLabel("JSON 設定パック");
      setExportPreviewText(text);
      handleDownloadText(text, "planar-corner-pin.json", "application/json;charset=utf-8");
    } else if (kind === "ae") {
      const text = exportAfterEffectsCornerPinText(state);
      setExportPreviewLabel("AE Corner Pin");
      setExportPreviewText(text);
      handleDownloadText(text, "planar-corner-pin-ae.txt", "text/plain;charset=utf-8");
    } else if (kind === "csv") {
      const text = exportPlanarCsv(state);
      setExportPreviewLabel("CSV");
      setExportPreviewText(text);
      handleDownloadText(text, "planar-corner-pin.csv", "text/csv;charset=utf-8");
    } else if (kind === "md") {
      const text = exportPlanarMarkdown(state, currentTimeMs);
      setExportPreviewLabel("Markdown");
      setExportPreviewText(text);
      handleDownloadText(text, "planar-corner-pin.md", "text/markdown;charset=utf-8");
    } else {
      const text = exportPlanarSvg(state, currentTimeMs);
      setExportPreviewLabel("SVG");
      setExportPreviewText(text);
      handleDownloadText(text, "planar-corner-pin.svg", "image/svg+xml;charset=utf-8");
    }
  };

  const handleImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Always reset so selecting the exact same file again triggers onChange.
    e.target.value = "";
    if (!file || disabled) return;

    abortActiveImport();
    setPendingImport(null);
    setStatusMessage(null);

    if (file.size === 0) {
      setPanelError("選択されたファイルが空です。");
      return;
    }
    if (file.size > MAX_PACK_UTF8_BYTES) {
      setPanelError(
        `JSON ファイルサイズが上限（${MAX_PACK_UTF8_BYTES.toLocaleString("en-US")} bytes）を超えています。`,
      );
      return;
    }

    if (typeof FileReader === "undefined") {
      setPanelError("この環境ではファイル読込を利用できません。");
      return;
    }

    const gen = importGenRef.current;
    const reader = new FileReader();
    readerRef.current = reader;

    reader.onload = () => {
      if (importGenRef.current !== gen) return;
      readerRef.current = null;
      if (typeof reader.result !== "string") {
        setPanelError("読込結果が文字列ではありません。");
        return;
      }
      if (reader.result.trim().length === 0) {
        setPanelError("ファイル内容が空文字です。");
        return;
      }
      const parsed = parsePlanarPackJson(reader.result);
      if (!parsed.ok || !parsed.value) {
        setPanelError(parsed.error ?? "JSON 設定パックの読込に失敗しました。");
        return;
      }
      setPanelError(null);
      setPendingImport({ fileName: file.name, state: parsed.value });
    };

    reader.onerror = () => {
      if (importGenRef.current !== gen) return;
      readerRef.current = null;
      setPanelError("ファイルの読み込み中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (importGenRef.current !== gen) return;
      readerRef.current = null;
      setPanelError("ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (importGenRef.current === gen) {
        readerRef.current = null;
        setPanelError("ファイル読込の開始に失敗しました。");
      }
    }
  };

  const handleConfirmImport = () => {
    if (!pendingImport || disabled) return;
    const res = actions.replaceState(scopeKey, pendingImport.state);
    if (!res.ok) {
      setPanelError(res.error ?? "読込データの反映に失敗しました。");
      setPendingImport(null);
      return;
    }
    setPendingImport(null);
    setCurrentTimeMs(0);
    setPanelError(null);
    setStatusMessage(`「${pendingImport.fileName}」を読み込みました。`);
  };

  const colorOption = resolveSurfaceColorOption(state.settings.surfaceColorToken);
  const gridLines = useMemo(() => {
    if (!state.settings.showGrid || !evaluated.homography) return [];
    return buildPerspectiveGridLines(evaluated.homography.h, 4);
  }, [state.settings.showGrid, evaluated.homography]);

  const matrix3dText = useMemo(() => {
    if (!activeValidation.valid || !evaluated.homography || dragDraftQuad) {
      return dragDraftQuad ? "ドラッグ調整中…" : "—";
    }
    return (
      homographyToCssMatrix3d(
        evaluated.homography.h,
        state.settings.compWidth,
        state.settings.compHeight,
      ) ?? "—"
    );
  }, [
    activeValidation.valid,
    evaluated.homography,
    dragDraftQuad,
    state.settings.compWidth,
    state.settings.compHeight,
  ]);

  const surfaceCenter = useMemo(() => {
    if (evaluated.homography && !dragDraftQuad) {
      const p = projectPoint(evaluated.homography.h, 0.5, 0.5);
      if (p) return p;
    }
    return {
      x: (activeQuad.tl.x + activeQuad.tr.x + activeQuad.br.x + activeQuad.bl.x) / 4,
      y: (activeQuad.tl.y + activeQuad.tr.y + activeQuad.br.y + activeQuad.bl.y) / 4,
    };
  }, [evaluated.homography, dragDraftQuad, activeQuad]);

  // Single consolidated alert message (strictly <= 1 role="alert" element!)
  const alertMessage = useMemo(() => {
    if (snapshot.globalCorrupted) {
      return "保存データのトップレベルが破損しているため上書きを保護しています。";
    }
    if (snapshot.loadCorrupted) {
      return "このクリップの保存データが破損していたため隔離し、既定値で表示しています。";
    }
    if (panelError) return panelError;
    if (!activeValidation.valid) {
      return activeValidation.message ?? "四隅が有効な凸四角形ではありません。";
    }
    return null;
  }, [snapshot.globalCorrupted, snapshot.loadCorrupted, panelError, activeValidation]);

  const svgPoints = CORNER_KEYS.map(
    (k) =>
      `${(activeQuad[k].x * PREVIEW_W).toFixed(1)},${(activeQuad[k].y * PREVIEW_H).toFixed(1)}`,
  ).join(" ");

  const canUndo = snapshot.undoStack.length > 0 && !disabled;
  const canRedo = snapshot.redoStack.length > 0 && !disabled;
  const btnBase =
    "rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    const native = e.nativeEvent as KeyboardEvent | undefined;
    if (native?.isComposing || native?.keyCode === 229) return;
    if (pendingImport) {
      e.preventDefault();
      e.stopPropagation();
      setPendingImport(null);
      setStatusMessage("読込をキャンセルしました。");
      return;
    }
    if (draggingCorner) {
      e.preventDefault();
      e.stopPropagation();
      cancelDrag();
      setStatusMessage("ドラッグ操作を中断して元の位置へ戻しました。");
    }
  };

  return (
    <section
      aria-label="プラナー 4 点コーナーピンスタジオ"
      data-testid="planar-corner-pin-panel"
      onKeyDown={handlePanelKeyDown}
      className={`flex w-full min-w-0 max-w-full flex-col gap-2 overflow-x-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[var(--text-primary)] ${className}`}
    >
      {/* Header + Undo/Redo */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1">
          <Move className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" strokeWidth={2} />
          <span className="truncate text-[10px] font-semibold">4点コーナーピン合成</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canUndo}
            data-testid="planar-undo-btn"
            aria-label="4点コーナーピンを元に戻す"
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              const res = actions.undo(scopeKey);
              if (!res.ok) setPanelError(res.error ?? "元に戻せませんでした。");
              else setPanelError(null);
            }}
            className={`${btnBase} flex items-center gap-0.5`}
          >
            <Undo2 className="h-3 w-3" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            data-testid="planar-redo-btn"
            aria-label="4点コーナーピンをやり直す"
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              const res = actions.redo(scopeKey);
              if (!res.ok) setPanelError(res.error ?? "やり直せませんでした。");
              else setPanelError(null);
            }}
            className={`${btnBase} flex items-center gap-0.5`}
          >
            <Redo2 className="h-3 w-3" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-reset-btn"
            aria-label="4点コーナーピンを初期状態へ戻す"
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              const res = snapshot.globalCorrupted
                ? actions.resetCorruptedStorage()
                : actions.resetScope(scopeKey);
              if (!res.ok) setPanelError(res.error ?? "初期化に失敗しました。");
              else {
                setPanelError(null);
                setCurrentTimeMs(0);
                setStatusMessage("初期状態へ戻しました。");
              }
            }}
            className={`${btnBase} flex items-center gap-0.5`}
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Single consolidated role="alert" banner */}
      {alertMessage ? (
        <div
          role="alert"
          data-testid="planar-alert"
          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          {alertMessage}
        </div>
      ) : null}

      {/* Non-error status notice */}
      {!alertMessage && statusMessage ? (
        <div
          data-testid="planar-status"
          className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--tone-blue-fg)]"
        >
          {statusMessage}
        </div>
      ) : null}

      {/* Perspective SVG preview canvas with draggable 4-corner handles */}
      <div className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <Eye className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            遠近プレビュー
          </span>
          <span className="font-timecode text-[10px] tabular-nums">
            面積 {(activeValidation.area * 100).toFixed(1)}%
          </span>
        </div>

        <svg
          ref={svgRef}
          data-testid="planar-preview-svg"
          viewBox={`0 0 ${PREVIEW_W} ${PREVIEW_H}`}
          role="img"
          aria-label="4点コーナートラッキング遠近プレビュー"
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
          className="block h-auto w-full touch-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
        >
          <defs>
            {state.settings.featherPx > 0 ? (
              <filter id={featherFilterId}>
                <feGaussianBlur
                  stdDeviation={Number((state.settings.featherPx * 0.25).toFixed(2))}
                />
              </filter>
            ) : null}
          </defs>

          {/* Subtle reference frame border */}
          <rect x="0" y="0" width={PREVIEW_W} height={PREVIEW_H} fill="var(--bg-canvas)" />
          <line
            x1={PREVIEW_W * 0.5}
            y1="0"
            x2={PREVIEW_W * 0.5}
            y2={PREVIEW_H}
            stroke="var(--border-subtle)"
            strokeWidth="0.75"
            strokeDasharray="2 3"
          />
          <line
            x1="0"
            y1={PREVIEW_H * 0.5}
            x2={PREVIEW_W}
            y2={PREVIEW_H * 0.5}
            stroke="var(--border-subtle)"
            strokeWidth="0.75"
            strokeDasharray="2 3"
          />

          {/* Replaced surface quad */}
          {state.settings.enabled ? (
            <g
              opacity={state.settings.opacity}
              filter={state.settings.featherPx > 0 ? `url(#${featherFilterId})` : undefined}
            >
              <polygon
                data-testid="planar-preview-quad"
                points={svgPoints}
                fill={activeValidation.valid ? colorOption.cssBg : "var(--btn-danger-bg)"}
                stroke={activeValidation.valid ? colorOption.cssBorder : "var(--status-danger)"}
                strokeWidth="1.75"
              />
              {/* Simulated glare dimming wash */}
              {state.settings.glareDimming > 0 && activeValidation.valid ? (
                <polygon
                  points={svgPoints}
                  fill="var(--bg-canvas)"
                  opacity={Number((state.settings.glareDimming * 0.55).toFixed(3))}
                />
              ) : null}
              {/* Homography-projected perspective grid */}
              {state.settings.showGrid &&
                !dragDraftQuad &&
                gridLines.map((line) => (
                  <line
                    key={`${line.kind}-${line.index}`}
                    x1={line.x1 * PREVIEW_W}
                    y1={line.y1 * PREVIEW_H}
                    x2={line.x2 * PREVIEW_W}
                    y2={line.y2 * PREVIEW_H}
                    stroke={colorOption.cssFg}
                    strokeWidth="0.6"
                    strokeOpacity="0.45"
                  />
                ))}
              {/* Surface mock label */}
              {state.settings.surfaceLabel ? (
                <text
                  x={surfaceCenter.x * PREVIEW_W}
                  y={surfaceCenter.y * PREVIEW_H}
                  fill={colorOption.cssFg}
                  fontSize="10"
                  fontWeight="600"
                  textAnchor="middle"
                  dominantBaseline="middle"
                >
                  {state.settings.surfaceLabel.slice(0, 18)}
                </text>
              ) : null}
            </g>
          ) : null}

          {/* Draggable 4 corner handles */}
          {state.settings.showHandles
            ? CORNER_KEYS.map((corner) => {
                const p = activeQuad[corner];
                const isDragging = draggingCorner === corner;
                return (
                  <g key={corner}>
                    <circle
                      data-testid={`planar-handle-${corner}`}
                      cx={p.x * PREVIEW_W}
                      cy={p.y * PREVIEW_H}
                      r={isDragging ? 6 : 4.5}
                      fill={isDragging ? "var(--status-warn)" : colorOption.cssBorder}
                      stroke="var(--text-primary)"
                      strokeWidth="1.25"
                      onPointerDown={(e) => handleHandlePointerDown(corner, e)}
                      className={disabled ? "cursor-not-allowed" : "cursor-grab"}
                    />
                  </g>
                );
              })
            : null}
        </svg>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-toggle-enabled"
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              const res = actions.updateSettings(
                scopeKey,
                { enabled: !state.settings.enabled },
                true,
              );
              if (!res.ok) setPanelError(res.error ?? "表示切替に失敗しました。");
            }}
            className={`${btnBase} flex-1 ${state.settings.enabled ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]" : ""}`}
          >
            {state.settings.enabled ? "表示ON" : "表示OFF"}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-toggle-grid"
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              const res = actions.updateSettings(
                scopeKey,
                { showGrid: !state.settings.showGrid },
                true,
              );
              if (!res.ok) setPanelError(res.error ?? "グリッド切替に失敗しました。");
            }}
            className={`${btnBase} inline-flex flex-1 items-center justify-center gap-0.5 ${state.settings.showGrid ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]" : ""}`}
          >
            <Grid3x3 className="h-2.5 w-2.5" strokeWidth={1.75} />
            格子
          </button>
        </div>
      </div>

      {/* 5 Plane Presets */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-medium text-[var(--text-secondary)]">
          代表平面プリセット（KFを0msへ置換）
        </span>
        <div className="flex flex-wrap gap-1">
          {PLANAR_BUILTIN_PRESETS.map((preset) => {
            const active = state.activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`planar-preset-${preset.id}`}
                title={preset.note}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleApplyPreset(preset.id)}
                className={`${btnBase} whitespace-nowrap ${active ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]" : ""}`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* Timeline playback & keyframes */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-play-toggle"
            onKeyDown={guardButtonKeyDown}
            onClick={handleTogglePlay}
            className={`${btnBase} inline-flex items-center gap-1`}
          >
            {isPlaying ? (
              <Pause className="h-3 w-3" strokeWidth={2} />
            ) : (
              <Play className="h-3 w-3" strokeWidth={2} />
            )}
            <span>{isPlaying ? "停止" : "再生"}</span>
          </button>

          <div className="flex items-center gap-1 font-timecode text-[10px] tabular-nums text-[var(--text-secondary)]">
            <input
              type="text"
              inputMode="numeric"
              aria-label="現在時刻（ミリ秒）"
              data-testid="planar-time-input"
              disabled={disabled}
              value={timeDraft}
              onFocus={() => setTimeEditing(true)}
              onChange={(e) => {
                setTimeEditing(true);
                setTimeDraft(e.target.value);
              }}
              onBlur={() => {
                setTimeEditing(false);
                const parsed = Number(timeDraft.trim());
                if (Number.isFinite(parsed)) {
                  setCurrentTimeMs(Math.max(0, Math.min(state.durationMs, Math.round(parsed))));
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !isImeOrModifiedButtonKey(e)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setTimeEditing(false);
                  setTimeDraft(String(Math.round(currentTimeMs)));
                } else if (e.key === "Enter" && !isImeOrModifiedButtonKey(e)) {
                  e.preventDefault();
                  setTimeEditing(false);
                  const parsed = Number(timeDraft.trim());
                  if (Number.isFinite(parsed)) {
                    setCurrentTimeMs(Math.max(0, Math.min(state.durationMs, Math.round(parsed))));
                  }
                }
              }}
              className="w-[46px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-right font-timecode text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            />
            <span>/ {state.durationMs}ms</span>
          </div>
        </div>

        <input
          type="range"
          min={0}
          max={state.durationMs}
          step={10}
          value={Math.round(currentTimeMs)}
          disabled={disabled}
          data-testid="planar-time-slider"
          aria-label="プラナーキーフレーム時刻スクラブ"
          onChange={(e) => {
            stopPlayback();
            const val = Number(e.target.value);
            if (Number.isFinite(val)) setCurrentTimeMs(val);
          }}
          className="st-range w-full"
        />

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled || sortedKeyframes.length >= MAX_PLANAR_KEYFRAMES}
            data-testid="planar-kf-add"
            onKeyDown={guardButtonKeyDown}
            onClick={handleAddKeyframe}
            className={`${btnBase} inline-flex items-center gap-0.5`}
          >
            <Plus className="h-2.5 w-2.5" strokeWidth={2} />
            KF追加
          </button>
          <button
            type="button"
            disabled={disabled || !selectedKf || sortedKeyframes.length <= 1}
            data-testid="planar-kf-delete"
            onKeyDown={guardButtonKeyDown}
            onClick={handleDeleteKeyframe}
            className={`${btnBase} inline-flex items-center gap-0.5`}
          >
            <Trash2 className="h-2.5 w-2.5" strokeWidth={1.75} />
            削除
          </button>
          <select
            aria-label="選択キーフレームの補間方式"
            data-testid="planar-kf-easing"
            disabled={disabled || !selectedKf}
            value={selectedKf?.easing ?? "linear"}
            onChange={(e) => handleEasingChange(e.target.value as PlanarEasing)}
            className="min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 py-0.5 text-[10px] text-[var(--select-fg)]"
          >
            {PLANAR_EASING_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap gap-1" data-testid="planar-kf-list">
          {sortedKeyframes.map((kf) => {
            const selected = kf.id === selectedKf?.id;
            return (
              <button
                key={kf.id}
                type="button"
                disabled={disabled}
                data-testid={`planar-kf-chip-${kf.id}`}
                onKeyDown={guardButtonKeyDown}
                onClick={() => {
                  stopPlayback();
                  setSelectedKfId(kf.id);
                  setCurrentTimeMs(kf.timeMs);
                }}
                className={`rounded-[2px] border px-1 py-0.5 font-timecode text-[10px] tabular-nums disabled:cursor-not-allowed disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {kf.timeMs}ms{kf.easing === "hold" ? "·H" : ""}
              </button>
            );
          })}
        </div>
      </div>

      {/* 4-corner numeric editors */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-medium text-[var(--text-secondary)]">
          四隅座標（正規化 0.0〜1.0）
        </span>
        <div className="grid grid-cols-2 gap-1">
          {CORNER_KEYS.map((ck) => {
            const xKey = `${ck}.x` as const;
            const yKey = `${ck}.y` as const;
            const xInvalid = coordInvalidFields.has(xKey);
            const yInvalid = coordInvalidFields.has(yKey);
            return (
              <div
                key={ck}
                className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
              >
                <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  {CORNER_LABELS[ck]}
                </span>
                <div className="flex items-center gap-0.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={disabled}
                    aria-label={`${CORNER_LABELS[ck]} X`}
                    aria-invalid={xInvalid ? "true" : undefined}
                    data-testid={`planar-coord-${ck}-x`}
                    value={coordDrafts[xKey]}
                    onFocus={() => setCoordEditing(true)}
                    onChange={(e) => handleCoordChange(xKey, e.target.value)}
                    onBlur={handleCoordBlur}
                    onKeyDown={handleCoordKeyDown}
                    className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-canvas)] px-1 py-0.5 font-timecode text-[10px] tabular-nums text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                      xInvalid ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
                    }`}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={disabled}
                    aria-label={`${CORNER_LABELS[ck]} Y`}
                    aria-invalid={yInvalid ? "true" : undefined}
                    data-testid={`planar-coord-${ck}-y`}
                    value={coordDrafts[yKey]}
                    onFocus={() => setCoordEditing(true)}
                    onChange={(e) => handleCoordChange(yKey, e.target.value)}
                    onBlur={handleCoordBlur}
                    onKeyDown={handleCoordKeyDown}
                    className={`w-full min-w-0 rounded-[2px] border bg-[var(--bg-canvas)] px-1 py-0.5 font-timecode text-[10px] tabular-nums text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                      yInvalid ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
                    }`}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Composite tuning controls */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <label htmlFor="planar-feather-input" className="text-[var(--text-secondary)]">
            境界ぼかし
          </label>
          <span className="font-timecode tabular-nums">
            {state.settings.featherPx.toFixed(1)}px
          </span>
        </div>
        <input
          id="planar-feather-input"
          type="range"
          min={FEATHER_MIN_PX}
          max={FEATHER_MAX_PX}
          step={0.5}
          disabled={disabled}
          data-testid="planar-feather-slider"
          value={state.settings.featherPx}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val)) {
              const res = actions.updateSettings(scopeKey, { featherPx: val }, true);
              if (!res.ok) setPanelError(res.error ?? "境界ぼかしの更新に失敗しました。");
            }
          }}
          className="st-range w-full"
        />

        <div className="flex items-center justify-between gap-1 text-[10px]">
          <label htmlFor="planar-opacity-input" className="text-[var(--text-secondary)]">
            不透明度
          </label>
          <span className="font-timecode tabular-nums">
            {Math.round(state.settings.opacity * 100)}%
          </span>
        </div>
        <input
          id="planar-opacity-input"
          type="range"
          min={OPACITY_MIN}
          max={OPACITY_MAX}
          step={0.01}
          disabled={disabled}
          data-testid="planar-opacity-slider"
          value={state.settings.opacity}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val)) {
              const res = actions.updateSettings(scopeKey, { opacity: val }, true);
              if (!res.ok) setPanelError(res.error ?? "不透明度の更新に失敗しました。");
            }
          }}
          className="st-range w-full"
        />

        <div className="flex items-center justify-between gap-1 text-[10px]">
          <label htmlFor="planar-glare-input" className="text-[var(--text-secondary)]">
            映り込み調光
          </label>
          <span className="font-timecode tabular-nums">
            {Math.round(state.settings.glareDimming * 100)}%
          </span>
        </div>
        <input
          id="planar-glare-input"
          type="range"
          min={GLARE_MIN}
          max={GLARE_MAX}
          step={0.01}
          disabled={disabled}
          data-testid="planar-glare-slider"
          value={state.settings.glareDimming}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val)) {
              const res = actions.updateSettings(scopeKey, { glareDimming: val }, true);
              if (!res.ok) setPanelError(res.error ?? "映り込み調光の更新に失敗しました。");
            }
          }}
          className="st-range w-full"
        />

        <div className="flex flex-col gap-1 pt-0.5">
          <label htmlFor="planar-label-input" className="text-[10px] text-[var(--text-secondary)]">
            表面ラベル / 色
          </label>
          <div className="flex items-center gap-1">
            <input
              id="planar-label-input"
              type="text"
              disabled={disabled}
              aria-invalid={labelInvalid ? "true" : undefined}
              data-testid="planar-surface-label-input"
              value={labelDraft}
              onFocus={() => setLabelEditing(true)}
              onChange={(e) => handleLabelChange(e.target.value)}
              onBlur={handleLabelCommit}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (isImeOrModifiedButtonKey(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setLabelEditing(false);
                  setLabelInvalid(false);
                  setLabelDraft(state.settings.surfaceLabel);
                  setPanelError(null);
                } else if (e.key === "Enter" && !isImeOrModifiedButtonKey(e)) {
                  e.preventDefault();
                  handleLabelCommit();
                }
              }}
              className={`min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                labelInvalid ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
              }`}
            />
            <select
              aria-label="表面カラー"
              data-testid="planar-surface-color-select"
              disabled={disabled}
              value={state.settings.surfaceColorToken}
              onChange={(e) => {
                const res = actions.updateSettings(
                  scopeKey,
                  { surfaceColorToken: e.target.value as PlanarSurfaceColorToken },
                  true,
                );
                if (!res.ok) setPanelError(res.error ?? "表面カラーの更新に失敗しました。");
              }}
              className="w-[74px] shrink-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 py-0.5 text-[10px] text-[var(--select-fg)]"
            >
              {SURFACE_COLOR_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Live CSS matrix3d output */}
      <div className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
        <span className="text-[10px] text-[var(--text-secondary)]">CSS 3D 射影行列</span>
        <code
          data-testid="planar-matrix3d-output"
          className="block break-all font-timecode text-[10px] text-[var(--text-primary)]"
        >
          {matrix3dText}
        </code>
      </div>

      {/* Export (5 formats) + Safe JSON Import */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-medium text-[var(--text-secondary)]">書き出し・読込</span>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-export-json"
            onKeyDown={guardButtonKeyDown}
            onClick={() => handleExport("json")}
            className={`${btnBase} inline-flex items-center gap-0.5`}
          >
            <Download className="h-2.5 w-2.5" strokeWidth={1.75} />
            JSON
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-export-ae"
            onKeyDown={guardButtonKeyDown}
            onClick={() => handleExport("ae")}
            className={btnBase}
          >
            AE Corner Pin
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-export-csv"
            onKeyDown={guardButtonKeyDown}
            onClick={() => handleExport("csv")}
            className={btnBase}
          >
            CSV
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-export-md"
            onKeyDown={guardButtonKeyDown}
            onClick={() => handleExport("md")}
            className={btnBase}
          >
            MD
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-export-svg"
            onKeyDown={guardButtonKeyDown}
            onClick={() => handleExport("svg")}
            className={btnBase}
          >
            SVG
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="planar-import-trigger"
            onKeyDown={guardButtonKeyDown}
            onClick={() => fileInputRef.current?.click()}
            className={`${btnBase} inline-flex items-center gap-0.5 border-[var(--tone-blue-border)] text-[var(--tone-blue-fg)]`}
          >
            <Upload className="h-2.5 w-2.5" strokeWidth={1.75} />
            読込
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            data-testid="planar-import-file-input"
            disabled={disabled}
            onChange={handleImportFileChange}
            className="sr-only"
          />
        </div>
      </div>

      {/* Import confirm modal */}
      {pendingImport ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="JSON 設定パックの読み込み確認"
          data-testid="planar-import-confirm-modal"
          className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--toast-banner-warn-bg)] p-2 text-[10px]"
        >
          <span className="font-semibold text-[var(--tone-amber-fg)]">
            「{pendingImport.fileName}」を現在のクリップへ反映しますか？
          </span>
          <span className="text-[var(--text-secondary)]">
            キーフレーム {pendingImport.state.keyframes.length} 点（反映後も Undo で戻せます）
          </span>
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="planar-import-cancel"
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                setPendingImport(null);
                setStatusMessage("読込をキャンセルしました。");
              }}
              className={btnBase}
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="planar-import-confirm"
              onKeyDown={guardButtonKeyDown}
              onClick={handleConfirmImport}
              className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              反映する
            </button>
          </div>
        </div>
      ) : null}

      {/* Latest export text preview */}
      {exportPreviewText ? (
        <div className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
            <span>{exportPreviewLabel} 出力プレビュー</span>
            <button
              type="button"
              onKeyDown={guardButtonKeyDown}
              onClick={() => setExportPreviewText(null)}
              className="text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              閉じる
            </button>
          </div>
          <textarea
            readOnly
            rows={4}
            aria-label="書き出し結果プレビュー"
            data-testid="planar-export-preview"
            value={exportPreviewText}
            className="w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-timecode text-[10px] text-[var(--text-primary)]"
          />
        </div>
      ) : null}
    </section>
  );
}

/**
 * Collapsible disclosure wrapper mounted at the bottom of MotionTrackingPanel tracking tab.
 * Starts collapsed so existing single-point tracking workflow & tests remain untouched.
 */
export function PlanarCornerPinDisclosure({
  projectId,
  clipId,
  scopeKey,
  disabled,
  storageOverride,
}: PlanarCornerPinPanelProps) {
  const [open, setOpen] = useState(false);

  return (
    <div
      data-testid="planar-corner-pin-disclosure"
      className="flex w-full min-w-0 flex-col rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="planar-corner-pin-toggle"
        aria-expanded={open}
        onKeyDown={guardButtonKeyDown}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full min-w-0 items-center justify-between gap-1 px-2 py-1.5 text-left text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0" strokeWidth={2} />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" strokeWidth={2} />
          )}
          <Move className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.75} />
          <span className="truncate">プラナー 4 点コーナーピン</span>
        </span>
        <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
          {open ? "表示中" : "開く"}
        </span>
      </button>
      {open ? (
        <div className="border-t border-[var(--border-subtle)] p-1.5">
          <PlanarCornerPinPanel
            projectId={projectId}
            clipId={clipId}
            scopeKey={scopeKey}
            disabled={disabled}
            storageOverride={storageOverride}
          />
        </div>
      ) : null}
    </div>
  );
}
