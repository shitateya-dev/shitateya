import {
  ChevronDown,
  ChevronRight,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Shapes,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  ARRAY_LAYOUT_OPTIONS,
  BUILTIN_SHAPE_REPEATER_PRESETS,
  buildShapeRepeaterCsv,
  buildShapeRepeaterMarkdown,
  buildShapeRepeaterSvg,
  CONFIG_RANGES,
  DEFAULT_SHAPE_REPEATER_CONFIG,
  EASING_OPTIONS,
  evaluateShapeRepeaterAtTime,
  exportShapeRepeaterPngBlob,
  formatSvgNumber,
  LOOP_MODE_OPTIONS,
  normalizeHexColorInput,
  PNG_SIZE_OPTIONS,
  SHAPE_KIND_OPTIONS,
  SHAPE_REPEATER_DEFAULT_PNG_SIZE,
  SHAPE_REPEATER_MAX_TIME_SEC,
  SHAPE_REPEATER_MIN_TIME_SEC,
  SHAPE_REPEATER_VIEWBOX_SIZE,
  type ShapeRepeaterConfig,
  type ShapeRepeaterPreset,
  SPIRAL_MODE_OPTIONS,
  sanitizeExportFilename,
  validateGeneratedSvg,
} from "./shapeRepeaterEngine";
import {
  MAX_CUSTOM_SHAPE_PRESETS,
  MAX_PRESET_NAME_LENGTH,
  MAX_PRESET_NOTE_LENGTH,
  shapeRepeaterStoreActions,
  useShapeRepeaterStore,
} from "./shapeRepeaterStore";

const BLOB_REVOKE_DELAY_MS = 5000;

export interface ShapeRepeaterPanelProps {
  projectId: string | null | undefined;
  initialOpen?: boolean;
  isOpen?: boolean;
  onError?: (message: string | null) => void;
  className?: string;
}

type ActiveSubPanel = "none" | "save_preset" | "import_pack";

function isEditableElement(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function ShapeRepeaterPanel({
  projectId,
  initialOpen = true,
  isOpen,
  onError,
  className = "",
}: ShapeRepeaterPanelProps) {
  const effectiveOpen = isOpen ?? initialOpen;
  const storeView = useShapeRepeaterStore(projectId);
  const storedConfig = storeView.snapshot.config;
  const [draftConfig, setDraftConfig] = useState<ShapeRepeaterConfig | null>(null);
  const config = draftConfig ?? storedConfig;
  const customPresets = storeView.snapshot.customPresets;
  const activePresetId = storeView.snapshot.activePresetId;

  const [timeSec, setTimeSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pngSizePx, setPngSizePx] = useState<number>(SHAPE_REPEATER_DEFAULT_PNG_SIZE);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [subPanel, setSubPanel] = useState<ActiveSubPanel>("none");
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetNoteInput, setPresetNoteInput] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [fillHexDraft, setFillHexDraft] = useState(config.fillColorHex);
  const [strokeHexDraft, setStrokeHexDraft] = useState(config.strokeColorHex);
  const [busyExport, setBusyExport] = useState(false);

  const mountedRef = useRef(true);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number | null>(null);
  const timeSecRef = useRef(timeSec);
  timeSecRef.current = timeSec;
  const configRef = useRef(config);
  configRef.current = config;
  const draftConfigRef = useRef<ShapeRepeaterConfig | null>(null);
  draftConfigRef.current = draftConfig;
  const revokeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const prevProjectIdRef = useRef(projectId);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reportError = useCallback((msg: string | null) => {
    if (onErrorRef.current) {
      onErrorRef.current(msg);
      setLocalError(null);
    } else {
      setLocalError(msg);
    }
  }, []);

  useEffect(() => {
    setFillHexDraft(config.fillColorHex);
  }, [config.fillColorHex]);

  useEffect(() => {
    setStrokeHexDraft(config.strokeColorHex);
  }, [config.strokeColorHex]);

  useEffect(() => {
    reportError(storeView.storageError);
  }, [storeView.storageError, reportError]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      for (const timer of revokeTimersRef.current) {
        clearTimeout(timer);
      }
      revokeTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setPlaying(false);
      setTimeSec(0);
      timeSecRef.current = 0;
      setDraftConfig(null);
      draftConfigRef.current = null;
      setSubPanel("none");
      setStatusMessage(null);
      reportError(storeView.storageError);
    }
  }, [projectId, storeView.storageError, reportError]);

  useEffect(() => {
    if (!effectiveOpen) {
      setPlaying(false);
      setSubPanel("none");
    }
  }, [effectiveOpen]);

  useEffect(() => {
    if (!effectiveOpen || subPanel === "none") return;
    return registerModalEscapeHandler(() => {
      setSubPanel("none");
    });
  }, [effectiveOpen, subPanel]);

  useEffect(() => {
    if (!playing || !effectiveOpen) {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameMsRef.current = null;
      return;
    }

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        setPlaying(false);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    const step = (nowMs: number) => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        setPlaying(false);
        return;
      }
      const prev = lastFrameMsRef.current;
      lastFrameMsRef.current = nowMs;
      if (prev !== null) {
        const rawDeltaSec = (nowMs - prev) / 1000;
        const clampedDeltaSec = Math.min(Math.max(rawDeltaSec, 0), 0.1);
        const nextRaw = timeSecRef.current + clampedDeltaSec;
        const cfg = configRef.current;
        if (cfg.loopMode === "once" && nextRaw >= SHAPE_REPEATER_MAX_TIME_SEC) {
          timeSecRef.current = SHAPE_REPEATER_MAX_TIME_SEC;
          setTimeSec(SHAPE_REPEATER_MAX_TIME_SEC);
          setPlaying(false);
          return;
        }
        const wrapped =
          cfg.loopMode === "once"
            ? Math.min(nextRaw, SHAPE_REPEATER_MAX_TIME_SEC)
            : nextRaw % SHAPE_REPEATER_MAX_TIME_SEC;
        timeSecRef.current = wrapped;
        setTimeSec(wrapped);
        if (cfg.loopMode === "once") {
          const check = evaluateShapeRepeaterAtTime(cfg, wrapped);
          if (check.allOnceComplete) {
            setPlaying(false);
            return;
          }
        }
      }
      rafIdRef.current = requestAnimationFrame(step);
    };

    if (typeof requestAnimationFrame === "function") {
      rafIdRef.current = requestAnimationFrame(step);
    }

    return () => {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameMsRef.current = null;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [playing, effectiveOpen]);

  const evaluated = useMemo(() => evaluateShapeRepeaterAtTime(config, timeSec), [config, timeSec]);

  const activePresetMeta = useMemo<ShapeRepeaterPreset | null>(() => {
    if (!activePresetId) return null;
    return (
      BUILTIN_SHAPE_REPEATER_PRESETS.find((p) => p.id === activePresetId) ??
      customPresets.find((p) => p.id === activePresetId) ??
      null
    );
  }, [activePresetId, customPresets]);

  const triggerBlobDownload = (blob: Blob, filename: string): boolean => {
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      reportError("この環境ではファイルダウンロードに対応していません。");
      return false;
    }
    try {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      const timer = setTimeout(() => {
        revokeTimersRef.current.delete(timer);
        URL.revokeObjectURL(url);
      }, BLOB_REVOKE_DELAY_MS);
      revokeTimersRef.current.add(timer);
      return true;
    } catch {
      reportError("ファイルダウンロードの開始に失敗しました。");
      return false;
    }
  };

  const commitDraftIfPending = () => {
    const pending = draftConfigRef.current;
    if (!pending) return;
    draftConfigRef.current = null;
    setDraftConfig(null);
    const res = shapeRepeaterStoreActions.updateConfig(projectId, pending, null);
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    if (res.clamped && res.warnings.length > 0) {
      setStatusMessage(res.warnings[0]);
    }
  };

  const commitPatch = (patch: Partial<ShapeRepeaterConfig>, keepPreset = false) => {
    draftConfigRef.current = null;
    setDraftConfig(null);
    const res = shapeRepeaterStoreActions.updateConfig(
      projectId,
      patch,
      keepPreset ? activePresetId : null,
    );
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    if (res.clamped && res.warnings.length > 0) {
      setStatusMessage(res.warnings[0]);
    }
  };

  const handleApplyPreset = (preset: ShapeRepeaterPreset) => {
    const res = shapeRepeaterStoreActions.applyPreset(projectId, preset);
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    setStatusMessage(`プリセット「${preset.name}」を適用しました。`);
  };

  const handleSavePreset = () => {
    const res = shapeRepeaterStoreActions.saveCustomPreset(
      projectId,
      presetNameInput,
      presetNoteInput,
    );
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    setStatusMessage(res.message);
    setPresetNameInput("");
    setPresetNoteInput("");
    setSubPanel("none");
  };

  const handleDeletePreset = (id: string) => {
    const res = shapeRepeaterStoreActions.deleteCustomPreset(projectId, id);
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    setStatusMessage(res.message);
  };

  const handleUndo = () => {
    const res = shapeRepeaterStoreActions.undo(projectId);
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    setStatusMessage("直前の変更を取り消しました。");
  };

  const handleRedo = () => {
    const res = shapeRepeaterStoreActions.redo(projectId);
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    setStatusMessage("取り消した変更をやり直しました。");
  };

  const handleExportSvg = () => {
    const snapshotTime = timeSecRef.current;
    const svg = buildShapeRepeaterSvg(config, snapshotTime, {
      presetName: activePresetMeta?.name,
      note: activePresetMeta?.note,
      canvasSize: pngSizePx,
    });
    const check = validateGeneratedSvg(svg);
    if (!check.ok) {
      reportError(check.issues[0] ?? "SVG の安全性検証に失敗しました。");
      return;
    }
    const filename = sanitizeExportFilename(activePresetMeta?.name ?? "shape-repeater", "svg");
    if (!triggerBlobDownload(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), filename)) {
      return;
    }
    reportError(null);
    setStatusMessage(`SVG（${filename}）を時刻 ${snapshotTime.toFixed(2)}s で書き出しました。`);
  };

  const handleExportPng = async () => {
    if (busyExport) return;
    const snapshotTime = timeSecRef.current;
    setBusyExport(true);
    try {
      const result = await exportShapeRepeaterPngBlob(config, snapshotTime, pngSizePx);
      if (!mountedRef.current) return;
      if (!result.ok) {
        reportError(result.message);
        return;
      }
      const filename = sanitizeExportFilename(activePresetMeta?.name ?? "shape-repeater", "png");
      if (!triggerBlobDownload(result.blob, filename)) {
        return;
      }
      reportError(null);
      setStatusMessage(
        `透過 PNG（${result.sizePx}px・${filename}）を時刻 ${snapshotTime.toFixed(2)}s で書き出しました。`,
      );
    } finally {
      if (mountedRef.current) {
        setBusyExport(false);
      }
    }
  };

  const handleExportJson = () => {
    const json = shapeRepeaterStoreActions.exportPackJson(projectId);
    const filename = sanitizeExportFilename(
      activePresetMeta?.name ?? "shape-repeater-pack",
      "json",
    );
    if (
      !triggerBlobDownload(new Blob([json], { type: "application/json;charset=utf-8" }), filename)
    ) {
      return;
    }
    reportError(null);
    setStatusMessage(`共有パック（${filename}）を書き出しました。`);
  };

  const handleExportMarkdown = () => {
    const snapshotTime = timeSecRef.current;
    const md = buildShapeRepeaterMarkdown(config, snapshotTime, {
      presetName: activePresetMeta?.name,
      note: activePresetMeta?.note,
    });
    const filename = sanitizeExportFilename(activePresetMeta?.name ?? "shape-repeater-spec", "md");
    if (!triggerBlobDownload(new Blob([md], { type: "text/markdown;charset=utf-8" }), filename)) {
      return;
    }
    reportError(null);
    setStatusMessage(`仕様シート Markdown（${filename}）を書き出しました。`);
  };

  const handleExportCsv = () => {
    const snapshotTime = timeSecRef.current;
    const csv = buildShapeRepeaterCsv(config, snapshotTime, {
      presetName: activePresetMeta?.name,
      note: activePresetMeta?.note,
    });
    const filename = sanitizeExportFilename(activePresetMeta?.name ?? "shape-repeater-spec", "csv");
    if (!triggerBlobDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), filename)) {
      return;
    }
    reportError(null);
    setStatusMessage(`仕様シート CSV（${filename}）を書き出しました。`);
  };

  const handleImportPack = () => {
    const res = shapeRepeaterStoreActions.importPackJson(projectId, importJsonText);
    if (!res.ok) {
      reportError(res.message);
      return;
    }
    reportError(null);
    setStatusMessage(res.message);
    setImportJsonText("");
    setSubPanel("none");
  };

  const handleHexCommit = (field: "fillColorHex" | "strokeColorHex", raw: string) => {
    const normalized = normalizeHexColorInput(raw);
    if (!normalized) {
      reportError("色コードは #RRGGBB または #RGB 形式で入力してください。");
      if (field === "fillColorHex") setFillHexDraft(config.fillColorHex);
      else setStrokeHexDraft(config.strokeColorHex);
      return;
    }
    commitPatch({ [field]: normalized });
  };

  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKeyEvent(event)) return;
    if (event.repeat) return;
    if (isEditableElement(event.target)) return;
    if (event.code === "Space" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      setPlaying((prev) => !prev);
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.altKey && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
    }
  };

  const renderNumberControl = (
    label: string,
    key: keyof typeof CONFIG_RANGES,
    value: number,
    step: number,
    unit = "",
    integer = false,
  ) => {
    const range = CONFIG_RANGES[key];
    return (
      <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
        <span className="flex items-center justify-between gap-1">
          <span className="truncate">{label}</span>
          <span className="shrink-0 font-timecode text-[10px] text-[var(--text-primary)]">
            {integer ? Math.round(value) : Number(value.toFixed(2))}
            {unit}
          </span>
        </span>
        <input
          type="range"
          min={range.min}
          max={range.max}
          step={step}
          value={value}
          data-testid={`shape-repeater-range-${key}`}
          onChange={(e) => {
            const parsed = Number(e.target.value);
            if (!Number.isFinite(parsed)) return;
            const nextVal = integer ? Math.round(parsed) : parsed;
            const base = draftConfigRef.current ?? storedConfig;
            const nextDraft = { ...base, [key]: nextVal };
            draftConfigRef.current = nextDraft;
            setDraftConfig(nextDraft);
          }}
          onPointerUp={commitDraftIfPending}
          onKeyUp={commitDraftIfPending}
          onBlur={commitDraftIfPending}
          className="st-range w-full"
        />
      </label>
    );
  };

  const renderPreviewShape = (inst: (typeof evaluated.instances)[number]) => {
    const fillAttr = inst.fillColorHex ?? "none";
    const strokeAttr = inst.strokeWidth > 0 ? inst.strokeColorHex : "none";
    const sw = inst.strokeWidth;
    const transform = `translate(${formatSvgNumber(inst.x, 2)} ${formatSvgNumber(inst.y, 2)}) rotate(${formatSvgNumber(inst.rotationDeg, 2)}) scale(${formatSvgNumber(inst.scale, 4)})`;
    const half = config.sizePx / 2;

    if (config.shape === "circle") {
      return (
        <circle
          key={inst.index}
          cx={0}
          cy={0}
          r={half}
          fill={fillAttr}
          stroke={strokeAttr}
          strokeWidth={sw}
          opacity={inst.opacity}
          transform={transform}
        />
      );
    }
    if (config.shape === "rounded_rect") {
      const rx = (half * config.cornerRadiusPct) / 50;
      return (
        <rect
          key={inst.index}
          x={-half}
          y={-half}
          width={config.sizePx}
          height={config.sizePx}
          rx={rx}
          ry={rx}
          fill={fillAttr}
          stroke={strokeAttr}
          strokeWidth={sw}
          opacity={inst.opacity}
          transform={transform}
        />
      );
    }
    if (config.shape === "capsule") {
      const h = config.sizePx * 0.42;
      const rx = h / 2;
      return (
        <rect
          key={inst.index}
          x={-half}
          y={-h / 2}
          width={config.sizePx}
          height={h}
          rx={rx}
          ry={rx}
          fill={fillAttr}
          stroke={strokeAttr}
          strokeWidth={sw}
          opacity={inst.opacity}
          transform={transform}
        />
      );
    }
    if (config.shape === "radial_line") {
      if (inst.strokeWidth <= 0 && !inst.fillColorHex) {
        return (
          <line
            key={inst.index}
            x1={-half}
            y1={0}
            x2={half}
            y2={0}
            stroke="none"
            strokeWidth={0}
            opacity={0}
            transform={transform}
          />
        );
      }
      const lineStroke = inst.strokeWidth > 0 ? inst.strokeColorHex : fillAttr;
      const lineWidth = inst.strokeWidth > 0 ? inst.strokeWidth : Math.max(2, config.sizePx * 0.08);
      return (
        <line
          key={inst.index}
          x1={-half}
          y1={0}
          x2={half}
          y2={0}
          stroke={lineStroke}
          strokeWidth={lineWidth}
          strokeLinecap="round"
          opacity={inst.opacity}
          transform={transform}
        />
      );
    }
    const pts: string[] = [];
    if (config.shape === "polygon") {
      for (let i = 0; i < config.polygonSides; i += 1) {
        const a = (i * 2 * Math.PI) / config.polygonSides - Math.PI / 2;
        pts.push(`${formatSvgNumber(Math.cos(a) * half)},${formatSvgNumber(Math.sin(a) * half)}`);
      }
    } else {
      const inner = half * config.starInnerRatio;
      for (let i = 0; i < config.starPoints * 2; i += 1) {
        const r = i % 2 === 0 ? half : inner;
        const a = (i * Math.PI) / config.starPoints - Math.PI / 2;
        pts.push(`${formatSvgNumber(Math.cos(a) * r)},${formatSvgNumber(Math.sin(a) * r)}`);
      }
    }
    return (
      <polygon
        key={inst.index}
        points={pts.join(" ")}
        fill={fillAttr}
        stroke={strokeAttr}
        strokeWidth={sw}
        opacity={inst.opacity}
        transform={transform}
      />
    );
  };

  if (!effectiveOpen) return null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: panel-local keyboard shortcut handling with IME and editable-target guards
    <div
      data-testid="shape-repeater-panel"
      onKeyDown={handlePanelKeyDown}
      className={`min-w-0 space-y-2 overflow-x-hidden rounded-[3px] bg-[var(--bg-surface)] p-2 text-[10px] text-[var(--text-primary)] ${className}`}
    >
      {!onError && localError && (
        <div
          role="alert"
          data-testid="shape-repeater-error"
          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {localError}
        </div>
      )}

      {(statusMessage || evaluated.invisibleWarning) && (
        <div
          role="status"
          data-testid="shape-repeater-status"
          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
        >
          {evaluated.invisibleWarning
            ? "塗りが OFF かつ線幅が 0px のため図形は不可視状態です。"
            : statusMessage}
        </div>
      )}

      {/* Preview Canvas */}
      <div className="checkerboard-bg relative overflow-hidden rounded-[2px] border border-[var(--border-default)]">
        <svg
          data-testid="shape-repeater-preview-svg"
          viewBox={`0 0 ${SHAPE_REPEATER_VIEWBOX_SIZE} ${SHAPE_REPEATER_VIEWBOX_SIZE}`}
          className="block aspect-square w-full max-h-[220px]"
          aria-label="図形リピータープレビュー"
        >
          <title>図形リピータープレビュー</title>
          <g>{evaluated.instances.map(renderPreviewShape)}</g>
        </svg>
        <div className="pointer-events-none absolute right-1 bottom-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 font-timecode text-[10px] text-[var(--canvas-hud-fg)]">
          {config.copies} 個 · {timeSec.toFixed(2)}s
        </div>
      </div>

      {/* Transport & History */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          data-testid="shape-repeater-play-toggle"
          aria-label={playing ? "アニメーションを一時停止" : "アニメーションを再生"}
          onClick={() => setPlaying((p) => !p)}
          className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
        >
          {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          <span>{playing ? "停止" : "再生"}</span>
        </button>
        <button
          type="button"
          data-testid="shape-repeater-reset-time"
          aria-label="時刻を0秒へ戻す"
          onClick={() => {
            setPlaying(false);
            timeSecRef.current = 0;
            setTimeSec(0);
          }}
          className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <RotateCcw className="h-3 w-3" />
        </button>
        <input
          type="range"
          min={SHAPE_REPEATER_MIN_TIME_SEC}
          max={SHAPE_REPEATER_MAX_TIME_SEC}
          step={0.01}
          value={timeSec}
          aria-label="アニメーション評価時刻"
          data-testid="shape-repeater-time-slider"
          onChange={(e) => {
            const val = Number(e.target.value);
            if (!Number.isFinite(val)) return;
            timeSecRef.current = val;
            setTimeSec(val);
          }}
          className="st-range min-w-[72px] flex-1"
        />
        <button
          type="button"
          disabled={!storeView.canUndo}
          data-testid="shape-repeater-undo"
          aria-label="図形リピーターの変更を取り消す"
          onClick={handleUndo}
          className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <Undo2 className="h-3 w-3" />
        </button>
        <button
          type="button"
          disabled={!storeView.canRedo}
          data-testid="shape-repeater-redo"
          aria-label="図形リピーターの変更をやり直す"
          onClick={handleRedo}
          className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <Redo2 className="h-3 w-3" />
        </button>
      </div>

      {/* Built-in Presets */}
      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          <span>定番プリセット</span>
          <span className="font-timecode text-[10px] text-[var(--text-muted)]">
            カスタム {customPresets.length}/{MAX_CUSTOM_SHAPE_PRESETS}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {BUILTIN_SHAPE_REPEATER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`shape-repeater-preset-${preset.id}`}
              onClick={() => handleApplyPreset(preset)}
              className={`truncate rounded-[2px] border px-1.5 py-1 text-left text-[10px] ${
                activePresetId === preset.id
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {preset.name}
            </button>
          ))}
        </div>

        {customPresets.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {customPresets.map((preset) => (
              <div
                key={preset.id}
                className="flex min-w-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5"
              >
                <button
                  type="button"
                  onClick={() => handleApplyPreset(preset)}
                  className="max-w-[120px] truncate text-[10px] text-[var(--text-primary)] hover:text-[var(--tone-cyan-fg)]"
                >
                  {preset.name}
                </button>
                <button
                  type="button"
                  aria-label={`カスタムプリセット ${preset.name} を削除`}
                  onClick={() => handleDeletePreset(preset.id)}
                  className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-1 pt-0.5">
          <button
            type="button"
            data-testid="shape-repeater-open-save"
            onClick={() => setSubPanel((p) => (p === "save_preset" ? "none" : "save_preset"))}
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Save className="h-3 w-3" />
            <span>プリセット保存</span>
          </button>
          <button
            type="button"
            data-testid="shape-repeater-open-import"
            onClick={() => setSubPanel((p) => (p === "import_pack" ? "none" : "import_pack"))}
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-3 w-3" />
            <span>パック取込</span>
          </button>
          <button
            type="button"
            data-testid="shape-repeater-reset-default"
            onClick={() => {
              const res = shapeRepeaterStoreActions.updateConfig(
                projectId,
                DEFAULT_SHAPE_REPEATER_CONFIG,
                null,
              );
              if (!res.ok) reportError(res.message);
              else {
                reportError(null);
                setStatusMessage("既定設定へ戻しました。");
              }
            }}
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <span>初期化</span>
          </button>
        </div>

        {subPanel === "save_preset" && (
          <div
            data-testid="shape-repeater-save-subpanel"
            className="space-y-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] p-1.5"
          >
            <input
              type="text"
              value={presetNameInput}
              maxLength={MAX_PRESET_NAME_LENGTH}
              placeholder="プリセット名（1〜48文字）"
              aria-label="カスタムプリセット名"
              onChange={(e) => setPresetNameInput(e.target.value)}
              className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none"
            />
            <input
              type="text"
              value={presetNoteInput}
              maxLength={MAX_PRESET_NOTE_LENGTH}
              placeholder="メモ（任意）"
              aria-label="カスタムプリセットメモ"
              onChange={(e) => setPresetNoteInput(e.target.value)}
              className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none"
            />
            <div className="flex justify-end gap-1">
              <button
                type="button"
                onClick={() => setSubPanel("none")}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)]"
              >
                閉じる
              </button>
              <button
                type="button"
                data-testid="shape-repeater-confirm-save"
                onClick={handleSavePreset}
                className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)]"
              >
                保存
              </button>
            </div>
          </div>
        )}

        {subPanel === "import_pack" && (
          <div
            data-testid="shape-repeater-import-subpanel"
            className="space-y-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] p-1.5"
          >
            <textarea
              value={importJsonText}
              rows={4}
              placeholder="共有 JSON パックを貼り付け"
              aria-label="共有JSONパック入力"
              onChange={(e) => setImportJsonText(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none"
            />
            <div className="flex justify-end gap-1">
              <button
                type="button"
                onClick={() => setSubPanel("none")}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)]"
              >
                閉じる
              </button>
              <button
                type="button"
                data-testid="shape-repeater-confirm-import"
                onClick={handleImportPack}
                className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)]"
              >
                取り込む
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Shape Controls */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">図形・外観</div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
            <span>基本図形</span>
            <select
              aria-label="基本図形"
              data-testid="shape-repeater-shape-select"
              value={config.shape}
              onChange={(e) =>
                commitPatch({ shape: e.target.value as ShapeRepeaterConfig["shape"] })
              }
              className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] px-1 text-[10px]"
            >
              {SHAPE_KIND_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
            <span>配列方式</span>
            <select
              aria-label="配列方式"
              data-testid="shape-repeater-layout-select"
              value={config.layout}
              onChange={(e) =>
                commitPatch({ layout: e.target.value as ShapeRepeaterConfig["layout"] })
              }
              className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] px-1 text-[10px]"
            >
              {ARRAY_LAYOUT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <label className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={config.fillEnabled}
                onChange={(e) => commitPatch({ fillEnabled: e.target.checked })}
                className="accent-[var(--accent-focus)]"
              />
              <span>塗り</span>
            </label>
            <input
              type="color"
              aria-label="塗りカラーピッカー"
              value={config.fillColorHex}
              disabled={!config.fillEnabled}
              onChange={(e) => commitPatch({ fillColorHex: e.target.value.toUpperCase() })}
              className="h-[22px] w-7 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
            />
            <input
              type="text"
              aria-label="塗り色コード"
              value={fillHexDraft}
              onChange={(e) => setFillHexDraft(e.target.value)}
              onBlur={() => handleHexCommit("fillColorHex", fillHexDraft)}
              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 font-timecode text-[10px] text-[var(--text-primary)]"
            />
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">線色</span>
            <input
              type="color"
              aria-label="線カラーピッカー"
              value={config.strokeColorHex}
              onChange={(e) => commitPatch({ strokeColorHex: e.target.value.toUpperCase() })}
              className="h-[22px] w-7 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
            />
            <input
              type="text"
              aria-label="線色コード"
              value={strokeHexDraft}
              onChange={(e) => setStrokeHexDraft(e.target.value)}
              onBlur={() => handleHexCommit("strokeColorHex", strokeHexDraft)}
              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 font-timecode text-[10px] text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
          {renderNumberControl("基本サイズ", "sizePx", config.sizePx, 1, "px", true)}
          {renderNumberControl("線幅", "strokeWidth", config.strokeWidth, 0.5, "px")}
          {config.shape === "rounded_rect" &&
            renderNumberControl("角丸比", "cornerRadiusPct", config.cornerRadiusPct, 1, "%", true)}
          {config.shape === "polygon" &&
            renderNumberControl("辺数", "polygonSides", config.polygonSides, 1, "角", true)}
          {config.shape === "star" && (
            <>
              {renderNumberControl("頂点数", "starPoints", config.starPoints, 1, "頂", true)}
              {renderNumberControl("内側半径比", "starInnerRatio", config.starInnerRatio, 0.02)}
            </>
          )}
        </div>
      </div>

      {/* Layout & Transform Controls */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">配列・累積変換</div>
        <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
          {renderNumberControl("複製数", "copies", config.copies, 1, "個", true)}
          {renderNumberControl("拡大ステップ", "scaleStepPct", config.scaleStepPct, 1, "%")}
          {renderNumberControl("基準X", "originX", config.originX, 2, "px", true)}
          {renderNumberControl("基準Y", "originY", config.originY, 2, "px", true)}
          {(config.layout === "linear" || config.layout === "grid") && (
            <>
              {renderNumberControl("間隔X", "offsetX", config.offsetX, 1, "px")}
              {renderNumberControl("間隔Y", "offsetY", config.offsetY, 1, "px")}
            </>
          )}
          {config.layout === "radial" && (
            <>
              {renderNumberControl("半径", "radialRadiusPx", config.radialRadiusPx, 2, "px")}
              <label className="flex items-center gap-1 self-end text-[10px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={config.radialTangentRotate}
                  onChange={(e) => commitPatch({ radialTangentRotate: e.target.checked })}
                  className="accent-[var(--accent-focus)]"
                />
                <span>接線回転追従</span>
              </label>
            </>
          )}
          {config.layout === "grid" && (
            <>
              {renderNumberControl("列数", "gridColumns", config.gridColumns, 1, "列", true)}
              {renderNumberControl("行間隔", "gridRowGapPx", config.gridRowGapPx, 1, "px")}
            </>
          )}
          {config.layout === "spiral" && (
            <>
              <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>螺旋方式</span>
                <select
                  aria-label="螺旋方式"
                  value={config.spiralMode}
                  onChange={(e) =>
                    commitPatch({ spiralMode: e.target.value as ShapeRepeaterConfig["spiralMode"] })
                  }
                  className="h-[22px] min-w-0 rounded-[2px] border border-[var(--border-default)] px-1 text-[10px]"
                >
                  {SPIRAL_MODE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              {renderNumberControl(
                "半径成長",
                "spiralRadiusStepPx",
                config.spiralRadiusStepPx,
                0.5,
                "px",
              )}
            </>
          )}
          {renderNumberControl("回転ステップ", "rotationStepDeg", config.rotationStepDeg, 1, "°")}
          {renderNumberControl(
            "色相シフト",
            "hueShiftPerCopyDeg",
            config.hueShiftPerCopyDeg,
            1,
            "°",
          )}
          {renderNumberControl("開始不透明度", "startOpacity", config.startOpacity, 0.05)}
          {renderNumberControl("終了不透明度", "endOpacity", config.endOpacity, 0.05)}
          {renderNumberControl(
            "明度シフト",
            "lightnessShiftPerCopyPct",
            config.lightnessShiftPerCopyPct,
            0.5,
            "%",
          )}
        </div>
      </div>

      {/* Animation Controls */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          時間差アニメーション
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
            <span>イージング</span>
            <select
              aria-label="イージング"
              value={config.easing}
              onChange={(e) =>
                commitPatch({ easing: e.target.value as ShapeRepeaterConfig["easing"] })
              }
              className="h-[22px] min-w-0 rounded-[2px] border border-[var(--border-default)] px-1 text-[10px]"
            >
              {EASING_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
            <span>ループ方式</span>
            <select
              aria-label="ループ方式"
              value={config.loopMode}
              onChange={(e) =>
                commitPatch({ loopMode: e.target.value as ShapeRepeaterConfig["loopMode"] })
              }
              className="h-[22px] min-w-0 rounded-[2px] border border-[var(--border-default)] px-1 text-[10px]"
            >
              {LOOP_MODE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
          {renderNumberControl("周期", "durationSec", config.durationSec, 0.1, "s")}
          {renderNumberControl("ディレイ", "delayMs", config.delayMs, 5, "ms", true)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={config.bpmSyncEnabled}
              onChange={(e) => commitPatch({ bpmSyncEnabled: e.target.checked })}
              className="accent-[var(--accent-focus)]"
            />
            <span>BPM 同期</span>
          </label>
          {config.bpmSyncEnabled && (
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
              {renderNumberControl("BPM", "bpm", config.bpm, 1, "", true)}
              {renderNumberControl("強さ", "bpmPulseStrength", config.bpmPulseStrength, 0.05)}
            </div>
          )}
        </div>
      </div>

      {/* Exports */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)]">書き出し</span>
          <select
            aria-label="書き出し解像度"
            value={pngSizePx}
            onChange={(e) => setPngSizePx(Number(e.target.value))}
            className="h-[22px] rounded-[2px] border border-[var(--border-default)] px-1 text-[10px]"
          >
            {PNG_SIZE_OPTIONS.map((sz) => (
              <option key={sz} value={sz}>
                {sz}×{sz}px
              </option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="shape-repeater-export-svg"
            onClick={handleExportSvg}
            className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
          >
            <Download className="h-3 w-3" />
            <span>SVG 書き出し</span>
          </button>
          <button
            type="button"
            disabled={busyExport}
            data-testid="shape-repeater-export-png"
            onClick={() => void handleExportPng()}
            className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <ImageIcon className="h-3 w-3" />
            <span>透過 PNG</span>
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            data-testid="shape-repeater-export-json"
            onClick={handleExportJson}
            className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <FileJson className="h-3 w-3" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            data-testid="shape-repeater-export-md"
            onClick={handleExportMarkdown}
            className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <FileText className="h-3 w-3" />
            <span>MD</span>
          </button>
          <button
            type="button"
            data-testid="shape-repeater-export-csv"
            onClick={handleExportCsv}
            className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <FileSpreadsheet className="h-3 w-3" />
            <span>CSV</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ShapeRepeaterSectionProps {
  projectId: string | null | undefined;
  initialOpen?: boolean;
  onError?: (message: string | null) => void;
}

export function ShapeRepeaterSection({
  projectId,
  initialOpen = false,
  onError,
}: ShapeRepeaterSectionProps) {
  const [open, setOpen] = useState(initialOpen);
  const storeView = useShapeRepeaterStore(projectId);

  return (
    <div
      data-testid="effects-shape-repeater-section"
      className="overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <div className="flex h-[28px] items-center justify-between gap-2 bg-[var(--bg-surface)] px-2">
        <button
          type="button"
          data-testid="effects-shape-repeater-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Shapes className="h-3 w-3 shrink-0 text-[var(--tone-purple-icon)]" />
          <span className="truncate">図形リピーター＆配列クローナー</span>
        </button>
        <span className="shrink-0 font-timecode text-[10px] text-[var(--text-muted)]">
          {storeView.snapshot.config.copies}個
        </span>
      </div>
      {open && (
        <div className="border-t border-[var(--border-subtle)]">
          <ShapeRepeaterPanel projectId={projectId} isOpen={open} onError={onError} />
        </div>
      )}
    </div>
  );
}
