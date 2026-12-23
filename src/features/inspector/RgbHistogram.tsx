import {
  AlertTriangle,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Redo2,
  RefreshCw,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { HistogramBuckets } from "../../app/studioTypes";
import type { PhotoHistogramDto } from "../../generated/bindings";
import type { PhotoErrorDiagnostic } from "../photo/photoErrorDiagnostics";
import {
  BUILT_IN_HISTOGRAM_PRESETS,
  computeHistogramExposureStats,
  computeHistogramSnapshotDiff,
  createHistogramCustomPreset,
  createHistogramHistory,
  DEFAULT_HISTOGRAM_TARGET_CONFIG,
  filterHistogramPresets,
  formatHistogramPackJson,
  formatHistogramReportCsv,
  formatHistogramReportMarkdown,
  HISTOGRAM_HISTORY_MAX,
  type HistogramImportConflictPolicy,
  type HistogramSnapshot,
  type HistogramTargetConfig,
  type HistogramTargetPreset,
  importHistogramPackJson,
  loadHistogramCustomPresets,
  pushHistogramHistory,
  redoHistogramHistory,
  removeHistogramCustomPreset,
  saveHistogramCustomPresets,
  toggleHistogramPresetFavorite,
  undoHistogramHistory,
} from "./rgbHistogramPresetStore";

export interface RgbHistogramProps {
  histogram: HistogramBuckets | null;
  compact?: boolean;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  diagnostic?: PhotoErrorDiagnostic | null;
  onRetry?: () => void;
}

type HistogramShareFormat = "markdown" | "csv" | "json";

function triggerHistogramFileDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export function convertPhotoHistogramDto(dto: PhotoHistogramDto): HistogramBuckets {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let totalR = 0;
  let totalG = 0;
  let totalB = 0;

  for (let i = 0; i < 256; i += 1) {
    const rv = Math.max(0, Math.round(dto.r[i] ?? 0));
    const gv = Math.max(0, Math.round(dto.g[i] ?? 0));
    const bv = Math.max(0, Math.round(dto.b[i] ?? 0));
    const lv = Math.max(0, Math.round(dto.luma[i] ?? 0));
    r[i] = rv;
    g[i] = gv;
    b[i] = bv;
    luma[i] = lv;
    sumR += i * rv;
    sumG += i * gv;
    sumB += i * bv;
    totalR += rv;
    totalG += gv;
    totalB += bv;
  }

  let maxCount = 1;
  for (let i = 2; i < 254; i += 1) {
    maxCount = Math.max(maxCount, r[i], g[i], b[i], luma[i]);
  }
  if (maxCount <= 1) {
    for (let i = 0; i < 256; i += 1) {
      maxCount = Math.max(maxCount, r[i], g[i], b[i], luma[i]);
    }
  }

  const pixelCount = Math.max(1, Math.round(dto.pixelCount ?? Math.max(totalR, totalG, totalB, 1)));
  return {
    r,
    g,
    b,
    luma,
    maxCount,
    shadowClipped: luma[0] + luma[1] > pixelCount * 0.015,
    highlightClipped: luma[254] + luma[255] > pixelCount * 0.015,
    meanRgb: [
      Math.round(sumR / Math.max(1, totalR)),
      Math.round(sumG / Math.max(1, totalG)),
      Math.round(sumB / Math.max(1, totalB)),
    ],
  };
}

export function RgbHistogram({
  histogram,
  compact = false,
  collapsible = false,
  defaultCollapsed = false,
  diagnostic = null,
  onRetry,
}: RgbHistogramProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [config, setConfig] = useState<HistogramTargetConfig>(DEFAULT_HISTOGRAM_TARGET_CONFIG);
  const [collapsed, setCollapsed] = useState<boolean>(collapsible && defaultCollapsed);
  const isCollapsed = collapsible && collapsed && !diagnostic;

  const [themeKey, setThemeKey] = useState<string>(() => {
    if (typeof document === "undefined") return "dark";
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  });
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const syncTheme = () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
      setThemeKey(next);
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, []);

  const [history, setHistory] = useState(() => createHistogramHistory(config));
  const skipNextHistoryRef = useRef(false);
  useEffect(() => {
    if (skipNextHistoryRef.current) {
      skipNextHistoryRef.current = false;
      return;
    }
    setHistory((prev) => pushHistogramHistory(prev, config));
  }, [config]);

  const applyConfig = useCallback((next: HistogramTargetConfig, recordHistory: boolean) => {
    skipNextHistoryRef.current = true;
    if (recordHistory) {
      setHistory((prev) => pushHistogramHistory(prev, next));
    }
    setConfig({ ...next });
  }, []);

  const [snapshotA, setSnapshotA] = useState<HistogramSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<HistogramSnapshot | null>(null);

  const [presetsDrawerOpen, setPresetsDrawerOpen] = useState(false);
  const [shareDrawerOpen, setShareDrawerOpen] = useState(false);

  const [customPresets, setCustomPresets] = useState<HistogramTargetPreset[]>(
    () => loadHistogramCustomPresets().presets,
  );
  const [corruptNotice, setCorruptNotice] = useState<string | null>(() => {
    const initial = loadHistogramCustomPresets();
    if (initial.storageCorrupt) {
      return "保存されていた露出基準が破損していたため、初期状態で読み込みました。";
    }
    if (initial.recoveredCorruptCount > 0) {
      return `破損していた項目 ${initial.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });

  const [presetQuery, setPresetQuery] = useState("");
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetNotice, setPresetNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  const [shareFormat, setShareFormat] = useState<HistogramShareFormat>("markdown");
  const [shareNotice, setShareNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [importPolicy, setImportPolicy] = useState<HistogramImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  const exposureStats = useMemo(
    () => computeHistogramExposureStats(histogram, config),
    [histogram, config],
  );

  const makeCurrentSnapshot = useCallback(
    (): HistogramSnapshot => ({
      ...config,
      meanLuma: exposureStats.meanLuma,
      meanRgb: exposureStats.meanRgb,
      shadowClipRatioPct: exposureStats.shadowClipRatioPct,
      highlightClipRatioPct: exposureStats.highlightClipRatioPct,
    }),
    [config, exposureStats],
  );

  useEffect(() => {
    if (isCollapsed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isLight = themeKey === "light";
    const styles = typeof window !== "undefined" ? window.getComputedStyle(canvas) : null;
    const bgCanvas = styles?.getPropertyValue("--bg-canvas").trim() || "Canvas";
    const gridColor = styles?.getPropertyValue("--border-default").trim() || "GrayText";

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = bgCanvas;
    ctx.fillRect(0, 0, w, h);

    // Subtle quarter grid lines (64, 128, 192)
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i += 1) {
      const gx = Math.round((w * i) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }

    if (!histogram) return;
    const maxVal = Math.max(1, histogram.maxCount);
    const logDenom = Math.log1p(maxVal);

    const normalizeBin = (val: number): number => {
      if (val <= 0) return 0;
      if (config.scaleMode === "log") {
        return Math.min(1, Math.log1p(val) / Math.max(1e-6, logDenom));
      }
      return Math.min(1, val / maxVal);
    };

    const drawChannel = (bins: Uint32Array, fillStyle: string, strokeStyle: string) => {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i += 1) {
        const x = (i / 255) * w;
        const norm = normalizeBin(bins[i]);
        const y = h - norm * (h - 4);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    const lumaFill = isLight ? "rgba(71, 85, 105, 0.22)" : "rgba(180, 186, 198, 0.22)";
    const lumaStroke = isLight ? "rgba(51, 65, 85, 0.65)" : "rgba(210, 214, 224, 0.52)";
    drawChannel(histogram.luma, lumaFill, lumaStroke);
    if (config.viewMode === "rgb") {
      drawChannel(
        histogram.r,
        isLight ? "rgba(220, 38, 38, 0.22)" : "rgba(217, 91, 91, 0.28)",
        isLight ? "rgba(185, 28, 28, 0.85)" : "rgba(217, 91, 91, 0.88)",
      );
      drawChannel(
        histogram.g,
        isLight ? "rgba(22, 163, 74, 0.2)" : "rgba(78, 184, 115, 0.24)",
        isLight ? "rgba(21, 128, 61, 0.85)" : "rgba(78, 184, 115, 0.88)",
      );
      drawChannel(
        histogram.b,
        isLight ? "rgba(37, 99, 235, 0.22)" : "rgba(75, 141, 248, 0.28)",
        isLight ? "rgba(29, 78, 216, 0.88)" : "rgba(75, 141, 248, 0.9)",
      );
    }
  }, [histogram, config.viewMode, config.scaleMode, isCollapsed, themeKey]);

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    const next = undoHistogramHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    setHistory(next);
    applyConfig(target, false);
  }, [canUndo, history, applyConfig]);

  const handleRedo = useCallback(() => {
    if (!canRedo) return;
    const next = redoHistogramHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    setHistory(next);
    applyConfig(target, false);
  }, [canRedo, history, applyConfig]);

  const abDiff = useMemo(
    () => computeHistogramSnapshotDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const allPresets = useMemo(
    () => [...BUILT_IN_HISTOGRAM_PRESETS, ...customPresets],
    [customPresets],
  );
  const filteredPresets = useMemo(
    () => filterHistogramPresets(allPresets, presetQuery),
    [allPresets, presetQuery],
  );

  const jsonPackResult = useMemo(() => formatHistogramPackJson(customPresets), [customPresets]);
  const sharePreviewText = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatHistogramReportMarkdown(config, exposureStats, customPresets);
    }
    if (shareFormat === "csv") {
      return formatHistogramReportCsv(config, exposureStats, customPresets);
    }
    return jsonPackResult.ok ? jsonPackResult.json : "";
  }, [shareFormat, config, exposureStats, customPresets, jsonPackResult]);

  const handleSaveCustomPreset = useCallback(() => {
    const res = createHistogramCustomPreset(
      {
        label: presetNameInput,
        memo: presetMemoInput,
        ...config,
      },
      customPresets,
    );
    if (!res.ok) {
      setPresetNotice({ kind: "error", text: res.error });
      return;
    }
    saveHistogramCustomPresets(res.nextCustomPresets);
    setCustomPresets(res.nextCustomPresets);
    setPresetNameInput("");
    setPresetMemoInput("");
    setPresetNotice({ kind: "ok", text: `「${res.preset.label}」を保存しました。` });
  }, [presetNameInput, presetMemoInput, config, customPresets]);

  const handlePresetInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter") return;
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      handleSaveCustomPreset();
    },
    [handleSaveCustomPreset],
  );

  const handleToggleFavorite = useCallback(
    (presetId: string) => {
      const next = toggleHistogramPresetFavorite(customPresets, presetId);
      saveHistogramCustomPresets(next);
      setCustomPresets(next);
    },
    [customPresets],
  );

  const handleDeletePreset = useCallback(
    (preset: HistogramTargetPreset) => {
      if (preset.isBuiltIn) return;
      const next = removeHistogramCustomPreset(customPresets, preset.id);
      saveHistogramCustomPresets(next);
      setCustomPresets(next);
      setPresetNotice({ kind: "ok", text: `「${preset.label}」を削除しました。` });
    },
    [customPresets],
  );

  const handleCopyShare = useCallback(async () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setShareNotice({ kind: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreviewText);
        setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} をコピーしました。` });
      } else {
        setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
      }
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
    }
  }, [shareFormat, jsonPackResult, sharePreviewText]);

  const handleDownloadShare = useCallback(() => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setShareNotice({ kind: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    if (shareFormat === "markdown") {
      triggerHistogramFileDownload(
        "exposure-report.md",
        sharePreviewText,
        "text/markdown;charset=utf-8",
      );
    } else if (shareFormat === "csv") {
      triggerHistogramFileDownload(
        "exposure-report.csv",
        sharePreviewText,
        "text/csv;charset=utf-8",
      );
    } else {
      triggerHistogramFileDownload(
        "exposure-presets-pack.json",
        sharePreviewText,
        "application/json;charset=utf-8",
      );
    }
    setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} を書き出しました。` });
  }, [shareFormat, jsonPackResult, sharePreviewText]);

  const handleImportJson = useCallback(() => {
    const res = importHistogramPackJson(importJsonText, customPresets, importPolicy);
    if (!res.ok) {
      setImportNotice({ kind: "error", text: res.error ?? "取り込みに失敗しました。" });
      return;
    }
    saveHistogramCustomPresets(res.nextCustomPresets);
    setCustomPresets(res.nextCustomPresets);
    const { added, overwritten, renamed, skipped, rejected } = res.summary;
    setImportNotice({
      kind: "ok",
      text: `追加${added}・上書き${overwritten}・別名${renamed}・スキップ${skipped}・除外${rejected}`,
    });
    setImportJsonText("");
  }, [importJsonText, customPresets, importPolicy]);

  const handleImportFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setImportNotice(null);
      }
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  }, []);

  const mean = exposureStats.meanRgb;
  const meanLuma = exposureStats.meanLuma;

  return (
    <section
      aria-label="RGB ヒストグラム"
      data-testid="rgb-histogram-section"
      data-collapsed={isCollapsed ? "true" : "false"}
      className={`shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 ${
        isCollapsed ? "py-1" : "py-1.5"
      }`}
    >
      <div className={`flex items-center justify-between text-[11px] ${isCollapsed ? "" : "mb-1"}`}>
        <div className="flex items-center gap-1.5">
          {collapsible ? (
            <button
              type="button"
              data-testid="rgb-histogram-collapse-toggle"
              aria-expanded={!isCollapsed}
              onClick={() => setCollapsed((c) => !c)}
              className="flex items-center gap-1 font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3 w-3 shrink-0" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0" />
              )}
              <span>RGB ヒストグラム</span>
            </button>
          ) : (
            <span className="font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
              RGB ヒストグラム
            </span>
          )}
          {!isCollapsed && (
            <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">256bin</span>
          )}
        </div>

        <div className="flex items-center gap-1 text-[10px] tabular-nums">
          {isCollapsed ? (
            <span className="font-mono text-[10px] text-[var(--text-secondary)]">
              R{mean[0]} G{mean[1]} B{mean[2]}
            </span>
          ) : (
            <>
              <button
                type="button"
                data-testid="histogram-view-mode-btn"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    viewMode: prev.viewMode === "rgb" ? "luma" : "rgb",
                  }))
                }
                title="RGB / 輝度 表示切替"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {config.viewMode === "rgb" ? "RGB" : "輝度"}
              </button>
              <button
                type="button"
                data-testid="histogram-scale-mode-btn"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    scaleMode: prev.scaleMode === "linear" ? "log" : "linear",
                  }))
                }
                title="線形 / 対数スケール切替"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {config.scaleMode === "linear" ? "線形" : "対数"}
              </button>
            </>
          )}
          <span
            title="シャドウクリッピング"
            className={`inline-block h-2 w-2 rounded-[1px] ${
              exposureStats.shadowWarning
                ? "bg-[var(--accent-focus)]"
                : "bg-[var(--border-default)]"
            }`}
          />
          <span
            title="ハイライトクリッピング"
            className={`inline-block h-2 w-2 rounded-[1px] ${
              exposureStats.highlightWarning
                ? "bg-[var(--status-danger)]"
                : "bg-[var(--border-default)]"
            }`}
          />
        </div>
      </div>

      {!isCollapsed && (
        <>
          <canvas
            ref={canvasRef}
            width={256}
            height={compact ? 56 : 74}
            className="block w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
          />

          {diagnostic && (
            <div
              role="alert"
              data-testid="histogram-error-diagnostic"
              data-diagnostic-category={diagnostic.category}
              className="mt-1.5 space-y-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] leading-relaxed text-[var(--btn-danger-fg)]"
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--btn-danger-fg)]" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[var(--btn-danger-fg)]">
                    {diagnostic.title}
                  </div>
                  <p className="mt-0.5 break-words text-[var(--btn-danger-fg)]">
                    {diagnostic.reason}
                  </p>
                  <p className="mt-0.5 break-words text-[var(--text-secondary)]">
                    {diagnostic.remediation}
                  </p>
                </div>
              </div>
              {diagnostic.canRetry && onRetry && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="histogram-retry-btn"
                    onClick={onRetry}
                    className="inline-flex h-[20px] items-center gap-1 rounded-[2px] border enabled:border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    <span>再読み込み</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
            <span>
              <strong className="font-medium text-[var(--axis-x-fg)]">R</strong> {mean[0]}
            </span>
            <span>
              <strong className="font-medium text-[var(--axis-y-fg)]">G</strong> {mean[1]}
            </span>
            <span>
              <strong className="font-medium text-[var(--axis-z-fg)]">B</strong> {mean[2]}
            </span>
            <span>
              <strong className="font-medium text-[var(--text-secondary)]">L</strong> {meanLuma}
            </span>
          </div>

          {/* Compact History, A/B Comparison & Drawer Toggles (Issue #1105) */}
          <div data-testid="histogram-ops-toolbar" className="mt-1.5 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="histogram-undo-btn"
                  disabled={!canUndo}
                  onClick={handleUndo}
                  title="表示・目標設定を1つ戻す"
                  className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  data-testid="histogram-redo-btn"
                  disabled={!canRedo}
                  onClick={handleRedo}
                  title="表示・目標設定を1つ進む"
                  className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
                >
                  <Redo2 className="h-2.5 w-2.5" />
                  <span>進む</span>
                </button>
              </div>
              <span
                data-testid="histogram-history-count"
                className="text-[10px] text-[var(--text-secondary)] tabular-nums"
              >
                履歴 {history.index + 1}/{HISTOGRAM_HISTORY_MAX}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="histogram-record-a-btn"
                onClick={() => setSnapshotA(makeCurrentSnapshot())}
                className="flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                案A記録
              </button>
              <button
                type="button"
                data-testid="histogram-apply-a-btn"
                disabled={!snapshotA}
                onClick={() => snapshotA && applyConfig(snapshotA, true)}
                className={`flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
              >
                案A
              </button>
              <button
                type="button"
                data-testid="histogram-record-b-btn"
                onClick={() => setSnapshotB(makeCurrentSnapshot())}
                className="flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                案B記録
              </button>
              <button
                type="button"
                data-testid="histogram-apply-b-btn"
                disabled={!snapshotB}
                onClick={() => snapshotB && applyConfig(snapshotB, true)}
                className={`flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
              >
                案B
              </button>
              {snapshotA && snapshotB && (
                <span
                  data-testid="histogram-ab-diff-badge"
                  className="ml-auto rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
                  title={`平均輝度差: ${abDiff.lumaDelta >= 0 ? "+" : ""}${abDiff.lumaDelta} / 差分項目: ${abDiff.fields.join(", ") || "なし"}`}
                >
                  差分 {abDiff.count}項目
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="histogram-presets-toggle"
                aria-expanded={presetsDrawerOpen}
                onClick={() => setPresetsDrawerOpen((prev) => !prev)}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                  presetsDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <BookmarkPlus className="h-3 w-3" />
                <span className="tabular-nums">露出基準 ({customPresets.length})</span>
              </button>
              <button
                type="button"
                data-testid="histogram-share-toggle"
                aria-expanded={shareDrawerOpen}
                onClick={() => setShareDrawerOpen((prev) => !prev)}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                  shareDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-3 w-3" />
                <span>共有</span>
              </button>
            </div>
          </div>

          {/* Collapsible Exposure Target Presets Drawer */}
          {presetsDrawerOpen && (
            <div
              data-testid="histogram-presets-drawer"
              className="mt-1.5 space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
            >
              {corruptNotice && (
                <div
                  role="status"
                  data-testid="histogram-corrupt-notice"
                  className="flex items-start justify-between gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  <span>{corruptNotice}</span>
                  <button
                    type="button"
                    aria-label="復旧通知を閉じる"
                    onClick={() => setCorruptNotice(null)}
                    className="shrink-0 rounded-[2px] text-[var(--tone-amber-fg)] hover:opacity-80"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] text-[var(--text-secondary)]">
                <label className="flex items-center justify-between gap-1">
                  <span className="shrink-0">暗部上限%</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    data-testid="histogram-shadow-limit-input"
                    value={config.shadowClipPct}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        shadowClipPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                      }))
                    }
                    className="h-[22px] w-[50px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
                <label className="flex items-center justify-between gap-1">
                  <span className="shrink-0">明部上限%</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    data-testid="histogram-highlight-limit-input"
                    value={config.highlightClipPct}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        highlightClipPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                      }))
                    }
                    className="h-[22px] w-[50px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
                <label className="flex items-center justify-between gap-1">
                  <span className="shrink-0">輝度下限</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    data-testid="histogram-luma-min-input"
                    value={config.targetLumaMin}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        targetLumaMin: Math.min(
                          255,
                          Math.max(0, Math.round(Number(e.target.value) || 0)),
                        ),
                      }))
                    }
                    className="h-[22px] w-[50px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
                <label className="flex items-center justify-between gap-1">
                  <span className="shrink-0">輝度上限</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    data-testid="histogram-luma-max-input"
                    value={config.targetLumaMax}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        targetLumaMax: Math.min(
                          255,
                          Math.max(0, Math.round(Number(e.target.value) || 0)),
                        ),
                      }))
                    }
                    className="h-[22px] w-[50px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="histogram-preset-search"
                  value={presetQuery}
                  onChange={(e) => setPresetQuery(e.target.value)}
                  placeholder="基準名・メモ・モードで検索"
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <input
                  type="text"
                  data-testid="histogram-preset-name"
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  onKeyDown={handlePresetInputKeyDown}
                  placeholder="基準名 (例: 人物ポートレート)"
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <div className="flex gap-1">
                  <input
                    type="text"
                    data-testid="histogram-preset-memo"
                    value={presetMemoInput}
                    onChange={(e) => setPresetMemoInput(e.target.value)}
                    onKeyDown={handlePresetInputKeyDown}
                    placeholder="任意メモ"
                    className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="histogram-preset-save-btn"
                    onClick={handleSaveCustomPreset}
                    className="flex h-[24px] shrink-0 items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    保存
                  </button>
                </div>
              </div>

              {presetNotice && (
                <div
                  role={presetNotice.kind === "error" ? "alert" : "status"}
                  data-testid="histogram-preset-notice"
                  className={`rounded-[2px] border px-1.5 py-1 text-[10px] ${
                    presetNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {presetNotice.text}
                </div>
              )}

              <div
                data-testid="histogram-preset-list"
                className="max-h-36 space-y-1 overflow-y-auto"
              >
                {filteredPresets.map((item) => (
                  <div
                    key={item.id}
                    data-testid="histogram-preset-item"
                    className="flex items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
                  >
                    {!item.isBuiltIn ? (
                      <button
                        type="button"
                        aria-label={`${item.label} をお気に入り${item.favorite ? "解除" : "登録"}`}
                        aria-pressed={item.favorite}
                        onClick={() => handleToggleFavorite(item.id)}
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
                          item.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        <Star
                          className="h-3 w-3"
                          fill={item.favorite ? "currentColor" : "none"}
                          strokeWidth={1.7}
                        />
                      </button>
                    ) : (
                      <span className="mt-0.5 shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                        既定
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        applyConfig(
                          {
                            viewMode: item.viewMode,
                            scaleMode: item.scaleMode,
                            shadowClipPct: item.shadowClipPct,
                            highlightClipPct: item.highlightClipPct,
                            targetLumaMin: item.targetLumaMin,
                            targetLumaMax: item.targetLumaMax,
                          },
                          true,
                        );
                        setPresetNotice({ kind: "ok", text: `「${item.label}」を適用しました。` });
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                          {item.label}
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                          L{item.targetLumaMin}-{item.targetLumaMax}
                        </span>
                      </div>
                      {item.memo && (
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {item.memo}
                        </div>
                      )}
                    </button>
                    {!item.isBuiltIn && (
                      <button
                        type="button"
                        aria-label={`${item.label} を削除`}
                        onClick={() => handleDeletePreset(item)}
                        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                ))}
                {filteredPresets.length === 0 && (
                  <p className="py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                    条件に一致する露出基準がありません。
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
          {shareDrawerOpen && (
            <div
              data-testid="histogram-share-drawer"
              className="mt-1.5 space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
            >
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: "markdown", label: "Markdown" },
                    { id: "csv", label: "CSV" },
                    { id: "json", label: "JSON" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`histogram-share-tab-${tab.id}`}
                    aria-pressed={shareFormat === tab.id}
                    onClick={() => {
                      setShareFormat(tab.id);
                      setShareNotice(null);
                    }}
                    className={`h-[22px] rounded-[2px] border text-[10px] ${
                      shareFormat === tab.id
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {shareFormat === "json" && !jsonPackResult.ok ? (
                <div
                  role="status"
                  data-testid="histogram-share-empty-guard"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {jsonPackResult.error}
                </div>
              ) : (
                <textarea
                  readOnly
                  data-testid="histogram-share-preview"
                  value={sharePreviewText}
                  rows={4}
                  aria-label="露出検品表プレビュー"
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              )}

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="histogram-share-copy-btn"
                  onClick={() => void handleCopyShare()}
                  className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="histogram-share-download-btn"
                  onClick={handleDownloadShare}
                  className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>書出</span>
                </button>
              </div>

              {shareNotice && (
                <div
                  role={shareNotice.kind === "error" ? "alert" : "status"}
                  data-testid="histogram-share-notice"
                  className={`rounded-[2px] border px-1.5 py-1 text-[10px] ${
                    shareNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareNotice.text}
                </div>
              )}

              <div className="h-[1px] bg-[var(--border-subtle)]" />

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="histogram-import-policy"
                    className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
                  >
                    重複時の扱い:
                  </label>
                  <select
                    id="histogram-import-policy"
                    data-testid="histogram-import-policy"
                    value={importPolicy}
                    onChange={(e) =>
                      setImportPolicy(e.target.value as HistogramImportConflictPolicy)
                    }
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                </div>
                <textarea
                  data-testid="histogram-import-input"
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  rows={2}
                  placeholder="取り込む JSON 露出基準パックを貼り付け"
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  className="hidden"
                />
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    data-testid="histogram-import-file-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>ファイル選択</span>
                  </button>
                  <button
                    type="button"
                    data-testid="histogram-import-btn"
                    onClick={handleImportJson}
                    className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    取り込み
                  </button>
                </div>
                {importNotice && (
                  <div
                    role={importNotice.kind === "error" ? "alert" : "status"}
                    data-testid="histogram-import-notice"
                    className={`rounded-[2px] border px-1.5 py-1 text-[10px] ${
                      importNotice.kind === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {importNotice.text}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
