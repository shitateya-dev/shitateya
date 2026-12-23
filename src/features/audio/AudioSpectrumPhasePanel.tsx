import {
  Activity,
  BarChart3,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  GitCompare,
  Radio,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { clampFinite, type FairlightAudioChain } from "./audioDspTypes";
import { formatFrequencyLabel, frequencyToSvgX, gainDbToSvgY } from "./audioEqMath";
import {
  buildEqOverlaySvgPaths,
  buildPeakHoldSvgPath,
  buildSpectrumCurveSvgPaths,
  findDominantSpectrumBand,
  formatStereoBalanceLabel,
  type MonoCompatibilityStatus,
  resetPeakHoldBands,
  SPECTRUM_DB_GRID_TICKS,
  SPECTRUM_EQ_GRID_TICKS,
  SPECTRUM_EQ_MAX_DB,
  SPECTRUM_EQ_MIN_DB,
  SPECTRUM_FREQ_AXIS_TICKS,
  SPECTRUM_MAX_DB,
  SPECTRUM_MIN_DB,
  type Spectrum31BandPoint,
  type StereoPhaseCorrelationResult,
  spectrumDbToNormalized,
  synthesizePreviewSpectrumFromRack,
  updatePeakHoldBands,
} from "./audioSpectrumPhaseEngine";
import {
  addSpectrumPreset,
  buildSpectrumCsvReport,
  buildSpectrumJsonPack,
  buildSpectrumMarkdownReport,
  captureSpectrumSnapshot,
  computeSpectrumAbDiff,
  createSpectrumHistory,
  DEFAULT_SPECTRUM_SETTINGS,
  deleteSpectrumPreset,
  FOCUS_BAND_META,
  filterAndSortSpectrumPresets,
  formatSpectrumSettingsSummary,
  importSpectrumJsonPack,
  loadSpectrumPresets,
  MAX_SPECTRUM_HISTORY,
  PEAK_POLICY_META,
  pushSpectrumHistory,
  redoSpectrumHistory,
  SPECTRUM_PHASE_WARN_MAX,
  SPECTRUM_PHASE_WARN_MIN,
  type SpectrumDisplayMode,
  type SpectrumExportFormat,
  type SpectrumFocusBand,
  type SpectrumImportPolicy,
  type SpectrumMonitorSettings,
  type SpectrumPeakPolicy,
  type SpectrumPreset,
  type SpectrumSnapshot,
  saveSpectrumPresets,
  toggleFavoriteSpectrumPreset,
  undoSpectrumHistory,
} from "./audioSpectrumPresetsStore";
import type { FairlightPreviewSourceId } from "./fairlightWebAudioEngine";

export type { SpectrumDisplayMode };

export interface AudioSpectrumPhasePanelProps {
  chain: FairlightAudioChain;
  liveSpectrumBands?: readonly Spectrum31BandPoint[] | null;
  livePhaseResult?: StereoPhaseCorrelationResult | null;
  previewSourceId?: FairlightPreviewSourceId;
  isPreviewPlaying?: boolean;
  inputLevelDb?: number;
  defaultOpen?: boolean;
  initialDisplayMode?: SpectrumDisplayMode;
  className?: string;
}

const SVG_WIDTH = 880;
const SVG_HEIGHT = 160;
const PAD_LEFT = 34;
const PAD_RIGHT = 38;
const PAD_TOP = 12;
const PAD_BOTTOM = 24;

function statusBadgeStyle(status: MonoCompatibilityStatus): string {
  switch (status) {
    case "モノラル良好":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "広がり広め":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "逆相注意":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
}

function correlationBarColor(status: MonoCompatibilityStatus): string {
  switch (status) {
    case "モノラル良好":
      return "var(--status-ok)";
    case "広がり広め":
      return "var(--status-warn)";
    case "逆相注意":
      return "var(--status-danger)";
  }
}

function formatCorrelationNumber(value: number): string {
  const safe = clampFinite(value, -1, 1, 0);
  const rounded = Number(safe.toFixed(2));
  const prefix = rounded > 0 ? "+" : "";
  return `${prefix}${rounded.toFixed(2)}`;
}

function triggerDownload(filename: string, content: string, mime: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

const OPS_BTN_CLS =
  "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const OPS_BTN_ACTIVE_CLS =
  "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

export function AudioSpectrumPhasePanel({
  chain,
  liveSpectrumBands = null,
  livePhaseResult = null,
  previewSourceId = "vocal_formant",
  isPreviewPlaying = false,
  inputLevelDb,
  defaultOpen = false,
  initialDisplayMode = "bars",
  className = "",
}: AudioSpectrumPhasePanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const [history, setHistory] = useState(() =>
    createSpectrumHistory<SpectrumMonitorSettings>({
      ...DEFAULT_SPECTRUM_SETTINGS,
      displayMode: initialDisplayMode,
    }),
  );
  const settings = history.present;
  const displayMode = settings.displayMode;
  const [peakResetCount, setPeakResetCount] = useState<number>(0);

  // Presets drawer
  const [presets, setPresets] = useState<SpectrumPreset[]>(() => loadSpectrumPresets());
  const [isPresetsOpen, setIsPresetsOpen] = useState<boolean>(false);
  const [presetNameDraft, setPresetNameDraft] = useState<string>("");
  const [presetMemoDraft, setPresetMemoDraft] = useState<string>("");
  const [presetSearch, setPresetSearch] = useState<string>("");
  const [presetFeedback, setPresetFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );

  // A/B measurement snapshots
  const [snapshotA, setSnapshotA] = useState<SpectrumSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<SpectrumSnapshot | null>(null);
  const [isCompareOpen, setIsCompareOpen] = useState<boolean>(false);

  // Share drawer (Markdown / CSV / JSON)
  const [isShareOpen, setIsShareOpen] = useState<boolean>(false);
  const [exportFormat, setExportFormat] = useState<SpectrumExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<SpectrumImportPolicy>("skip");
  const [shareText, setShareText] = useState<string>("");
  const [shareFeedback, setShareFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );

  const commitSettings = (patch: Partial<SpectrumMonitorSettings>) => {
    setHistory((prev) =>
      pushSpectrumHistory(prev, { ...prev.present, ...patch }, MAX_SPECTRUM_HISTORY),
    );
  };

  const previewFallback = useMemo(
    () =>
      synthesizePreviewSpectrumFromRack(chain, {
        sourceId: previewSourceId,
        isPlaying: isPreviewPlaying,
        inputLevelDb,
      }),
    [chain, inputLevelDb, isPreviewPlaying, previewSourceId],
  );

  const activeBands =
    liveSpectrumBands && liveSpectrumBands.length === 31
      ? liveSpectrumBands
      : previewFallback.bands;
  const activePhase = livePhaseResult ?? previewFallback.phase;
  const isLiveFeed = Boolean(
    liveSpectrumBands && liveSpectrumBands.length === 31 && isPreviewPlaying,
  );

  const activeBandLevelsDb = useMemo(() => activeBands.map((band) => band.levelDb), [activeBands]);
  const decayDbPerSec = PEAK_POLICY_META[settings.peakPolicy].decayDbPerSec;

  const [peakHoldDb, setPeakHoldDb] = useState<number[]>(() =>
    resetPeakHoldBands(activeBandLevelsDb),
  );

  useEffect(() => {
    setPeakHoldDb((prev) => {
      const next = updatePeakHoldBands(activeBandLevelsDb, prev, {
        dtSec: isLiveFeed ? 1 / 30 : 0.25,
        decayDbPerSec,
      });
      if (next.length === prev.length && next.every((val, idx) => val === prev[idx])) {
        return prev;
      }
      return next;
    });
  }, [activeBandLevelsDb, isLiveFeed, decayDbPerSec]);

  const eqOverlay = useMemo(
    () =>
      buildEqOverlaySvgPaths(chain, SVG_WIDTH, SVG_HEIGHT, {
        padLeft: PAD_LEFT,
        padRight: PAD_RIGHT,
        padTop: PAD_TOP,
        padBottom: PAD_BOTTOM,
        numPoints: 64,
        eqMinDb: SPECTRUM_EQ_MIN_DB,
        eqMaxDb: SPECTRUM_EQ_MAX_DB,
      }),
    [chain],
  );

  const spectrumCurve = useMemo(
    () =>
      buildSpectrumCurveSvgPaths(activeBands, SVG_WIDTH, SVG_HEIGHT, {
        padLeft: PAD_LEFT,
        padRight: PAD_RIGHT,
        padTop: PAD_TOP,
        padBottom: PAD_BOTTOM,
        minDb: SPECTRUM_MIN_DB,
        maxDb: SPECTRUM_MAX_DB,
      }),
    [activeBands],
  );

  const peakCurvePath = useMemo(
    () =>
      buildPeakHoldSvgPath(peakHoldDb, SVG_WIDTH, SVG_HEIGHT, {
        padLeft: PAD_LEFT,
        padRight: PAD_RIGHT,
        padTop: PAD_TOP,
        padBottom: PAD_BOTTOM,
        minDb: SPECTRUM_MIN_DB,
        maxDb: SPECTRUM_MAX_DB,
      }),
    [peakHoldDb],
  );

  const dominantBand = useMemo(() => findDominantSpectrumBand(activeBands), [activeBands]);
  const visiblePresets = useMemo(
    () => filterAndSortSpectrumPresets(presets, presetSearch),
    [presets, presetSearch],
  );
  const customPresetCount = useMemo(() => presets.filter((p) => !p.builtIn).length, [presets]);
  const abDiff = useMemo(() => computeSpectrumAbDiff(snapshotA, snapshotB), [snapshotA, snapshotB]);

  const persistPresets = (next: SpectrumPreset[]) => {
    setPresets(next);
    saveSpectrumPresets(next);
  };

  const handleResetPeaks = () => {
    setPeakHoldDb(resetPeakHoldBands(activeBandLevelsDb));
    setPeakResetCount((count) => count + 1);
  };

  const handleSavePreset = () => {
    const res = addSpectrumPreset(presets, {
      name: presetNameDraft,
      memo: presetMemoDraft,
      settings,
    });
    if (res.ok) {
      persistPresets(res.presets);
      setPresetNameDraft("");
      setPresetMemoDraft("");
    }
    setPresetFeedback({ text: res.message, isError: !res.ok });
  };

  const handleToggleFavorite = (id: string) => {
    const res = toggleFavoriteSpectrumPreset(presets, id);
    if (res.ok) persistPresets(res.presets);
    setPresetFeedback({ text: res.message, isError: !res.ok });
  };

  const handleApplyPreset = (preset: SpectrumPreset) => {
    commitSettings(preset.settings);
    setPresetFeedback({ text: `「${preset.name}」の監視基準を適用しました。`, isError: false });
  };

  const handleDeletePreset = (id: string) => {
    const res = deleteSpectrumPreset(presets, id);
    if (res.ok) persistPresets(res.presets);
    setPresetFeedback({ text: res.message, isError: !res.ok });
  };

  const handleCaptureA = () => {
    setSnapshotA(captureSpectrumSnapshot("案A", activeBands, activePhase, settings));
    setIsCompareOpen(true);
  };

  const handleCaptureB = () => {
    setSnapshotB(captureSpectrumSnapshot("案B", activeBands, activePhase, settings));
    setIsCompareOpen(true);
  };

  const buildShareContent = (fmt: SpectrumExportFormat) => {
    const payload = {
      bands: activeBands,
      phase: activePhase,
      settings,
      presets,
      snapshotA,
      snapshotB,
    };
    if (fmt === "markdown") {
      return {
        text: buildSpectrumMarkdownReport(payload),
        filename: "spectrum-phase-report.md",
        mime: "text/markdown;charset=utf-8",
        warning: null as string | null,
      };
    }
    if (fmt === "csv") {
      return {
        text: buildSpectrumCsvReport(payload),
        filename: "spectrum-phase-report.csv",
        mime: "text/csv;charset=utf-8",
        warning: null as string | null,
      };
    }
    const pack = buildSpectrumJsonPack(payload);
    return {
      text: pack.json,
      filename: "spectrum-phase-pack.json",
      mime: "application/json;charset=utf-8",
      warning: pack.warning,
    };
  };

  const handleGenerateExport = (fmt: SpectrumExportFormat, download: boolean) => {
    setExportFormat(fmt);
    const built = buildShareContent(fmt);
    setShareText(built.text);
    if (download) {
      triggerDownload(built.filename, built.text, built.mime);
      setShareFeedback({
        text: built.warning ?? `${fmt.toUpperCase()} 形式で書き出しました。`,
        isError: false,
      });
    } else {
      setShareFeedback({
        text: built.warning ?? `${fmt.toUpperCase()} プレビューを生成しました。`,
        isError: false,
      });
    }
  };

  const handleCopyShare = async () => {
    const content = shareText || buildShareContent(exportFormat).text;
    if (!shareText) setShareText(content);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
        setShareFeedback({ text: "クリップボードへコピーしました。", isError: false });
      } else {
        setShareFeedback({
          text: "クリップボードが利用できないため、テキスト欄からコピーしてください。",
          isError: true,
        });
      }
    } catch {
      setShareFeedback({
        text: "コピーに失敗しました。テキスト欄から手動でコピーしてください。",
        isError: true,
      });
    }
  };

  const handleImportJson = () => {
    const res = importSpectrumJsonPack(shareText, presets, importPolicy);
    if (res.ok) {
      persistPresets(res.presets);
      const detail = res.warnings.length > 0 ? `（${res.warnings[0]}）` : "";
      setShareFeedback({ text: `${res.message}${detail}`, isError: false });
    } else {
      setShareFeedback({ text: res.message, isError: true });
    }
  };

  const plotWidth = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
  const slotWidth = plotWidth / Math.max(1, activeBands.length);
  const barWidth = Math.max(6, Math.min(20, slotWidth - 4));

  const safeCorrelation = clampFinite(activePhase.correlation, -1, 1, 0);
  const isPhaseBelowWarn = safeCorrelation < settings.phaseWarnThreshold;
  const safeBalanceLR = clampFinite(activePhase.balanceLR, -1, 1, 0);
  const safeMidEnergyDb = clampFinite(
    activePhase.midEnergyDb,
    SPECTRUM_MIN_DB,
    SPECTRUM_MAX_DB,
    SPECTRUM_MIN_DB,
  );
  const safeSideEnergyDb = clampFinite(
    activePhase.sideEnergyDb,
    SPECTRUM_MIN_DB,
    SPECTRUM_MAX_DB,
    SPECTRUM_MIN_DB,
  );

  const corrNormPct = clampFinite(((safeCorrelation + 1) / 2) * 100, 0, 100, 50);
  const corrFillLeftPct = safeCorrelation >= 0 ? 50 : corrNormPct;
  const corrFillWidthPct = Math.abs(corrNormPct - 50);
  const warnTickPct = clampFinite(((settings.phaseWarnThreshold + 1) / 2) * 100, 0, 100, 67.5);

  const balNormPct = clampFinite(((safeBalanceLR + 1) / 2) * 100, 0, 100, 50);
  const balFillLeftPct = safeBalanceLR >= 0 ? 50 : balNormPct;
  const balFillWidthPct = Math.abs(balNormPct - 50);

  const midBarPct = Math.round(clampFinite(spectrumDbToNormalized(safeMidEnergyDb), 0, 1, 0) * 100);
  const sideBarPct = Math.round(
    clampFinite(spectrumDbToNormalized(safeSideEnergyDb), 0, 1, 0) * 100,
  );

  const safeDominantLevelDb = dominantBand
    ? clampFinite(dominantBand.levelDb, SPECTRUM_MIN_DB, SPECTRUM_MAX_DB, SPECTRUM_MIN_DB)
    : null;

  const focusMeta = FOCUS_BAND_META[settings.focusBand];
  const focusX0 = frequencyToSvgX(focusMeta.minHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
  const focusX1 = frequencyToSvgX(focusMeta.maxHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      data-testid="audio-spectrum-phase-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-display-mode={displayMode}
      data-focus-band={settings.focusBand}
      data-phase-warn={isPhaseBelowWarn ? "true" : "false"}
      data-peak-reset-count={peakResetCount}
      className={`min-w-0 max-w-full shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      <summary
        data-testid="audio-spectrum-phase-summary"
        className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-[var(--bg-surface)] px-2.5 py-1.5 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <BarChart3 className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span className="truncate text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            スペクトラム解析・位相計
          </span>
          <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)] sm:inline">
            31バンド 1/3オクターブ · 20Hz〜20kHz
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {dominantBand && safeDominantLevelDb !== null && (
            <span
              data-testid="spectrum-dominant-readout"
              className="hidden whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)] md:inline"
            >
              主要帯域 {formatFrequencyLabel(dominantBand.centerHz)} (
              {safeDominantLevelDb.toFixed(1)} dB)
            </span>
          )}
          <span
            data-testid="phase-summary-status-badge"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold ${statusBadgeStyle(activePhase.monoStatus)}`}
          >
            {activePhase.monoStatus} ({formatCorrelationNumber(safeCorrelation)})
          </span>
        </div>
      </summary>

      <div
        data-testid="audio-spectrum-phase-body"
        className="min-w-0 max-w-full border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)]"
      >
        {/* Ops Bar: Undo/Redo, A/B Snapshot Compare, Presets, 3-format Share */}
        <div
          data-testid="spectrum-ops-bar"
          className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1"
        >
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="spectrum-undo-btn"
              aria-label="監視設定をひとつ戻す"
              disabled={history.past.length === 0}
              onClick={() => setHistory((prev) => undoSpectrumHistory(prev))}
              className={OPS_BTN_CLS}
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="spectrum-redo-btn"
              aria-label="監視設定をやり直す"
              disabled={history.future.length === 0}
              onClick={() => setHistory((prev) => redoSpectrumHistory(prev))}
              className={OPS_BTN_CLS}
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              <span>やり直し</span>
            </button>
            <span
              data-testid="spectrum-history-count"
              className="px-1 font-timecode text-[10px] text-[var(--text-secondary)]"
            >
              {history.past.length}/{MAX_SPECTRUM_HISTORY}
            </span>

            <span className="mx-0.5 h-3 w-[1px] bg-[var(--border-default)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="spectrum-capture-a-btn"
              onClick={handleCaptureA}
              className={snapshotA ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
            >
              <span>{snapshotA ? "A更新" : "A記録"}</span>
            </button>
            <button
              type="button"
              data-testid="spectrum-capture-b-btn"
              onClick={handleCaptureB}
              className={snapshotB ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
            >
              <span>{snapshotB ? "B更新" : "B記録"}</span>
            </button>
            <button
              type="button"
              data-testid="spectrum-compare-toggle"
              aria-expanded={isCompareOpen}
              onClick={() => setIsCompareOpen((v) => !v)}
              className={isCompareOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
            >
              <GitCompare className="h-2.5 w-2.5 shrink-0" />
              <span>比較</span>
            </button>
            <span
              data-testid="spectrum-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
            >
              {abDiff
                ? `差分 ${abDiff.changedBandCount}帯域・相関${abDiff.correlationDelta >= 0 ? "+" : ""}${abDiff.correlationDelta.toFixed(2)}`
                : "差分 未比較"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="spectrum-presets-toggle"
              aria-expanded={isPresetsOpen}
              onClick={() => {
                setIsPresetsOpen((v) => !v);
                setIsShareOpen(false);
              }}
              className={isPresetsOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>基準 ({customPresetCount})</span>
            </button>
            <button
              type="button"
              data-testid="spectrum-share-toggle"
              aria-expanded={isShareOpen}
              onClick={() => {
                const next = !isShareOpen;
                setIsShareOpen(next);
                setIsPresetsOpen(false);
                if (next && !shareText) {
                  const built = buildShareContent(exportFormat);
                  setShareText(built.text);
                }
              }}
              className={isShareOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
            >
              <Share2 className="h-2.5 w-2.5 shrink-0" />
              <span>共有</span>
            </button>
          </div>
        </div>

        {/* Collapsible A/B Compare Strip */}
        {isCompareOpen && (
          <div
            data-testid="spectrum-compare-panel"
            className="grid grid-cols-1 gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10px] sm:grid-cols-3"
          >
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
              <div className="font-semibold text-[var(--text-primary)]">案A（基準計測）</div>
              {snapshotA ? (
                <div className="mt-0.5 space-y-0.5 font-timecode text-[var(--text-secondary)]">
                  <div>
                    主要: {snapshotA.dominantHz ? formatFrequencyLabel(snapshotA.dominantHz) : "-"}{" "}
                    /{" "}
                    {snapshotA.dominantDb !== null ? `${snapshotA.dominantDb.toFixed(1)} dB` : "-"}
                  </div>
                  <div>
                    相関: {formatCorrelationNumber(snapshotA.correlation)}（{snapshotA.monoStatus}）
                  </div>
                  <div>{formatSpectrumSettingsSummary(snapshotA.settings)}</div>
                </div>
              ) : (
                <div className="mt-0.5 text-[var(--text-secondary)]">未記録（「A記録」で保存）</div>
              )}
            </div>

            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
              <div className="font-semibold text-[var(--text-primary)]">案B（調整後計測）</div>
              {snapshotB ? (
                <div className="mt-0.5 space-y-0.5 font-timecode text-[var(--text-secondary)]">
                  <div>
                    主要: {snapshotB.dominantHz ? formatFrequencyLabel(snapshotB.dominantHz) : "-"}{" "}
                    /{" "}
                    {snapshotB.dominantDb !== null ? `${snapshotB.dominantDb.toFixed(1)} dB` : "-"}
                  </div>
                  <div>
                    相関: {formatCorrelationNumber(snapshotB.correlation)}（{snapshotB.monoStatus}）
                  </div>
                  <div>{formatSpectrumSettingsSummary(snapshotB.settings)}</div>
                </div>
              ) : (
                <div className="mt-0.5 text-[var(--text-secondary)]">未記録（「B記録」で保存）</div>
              )}
            </div>

            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
              <div className="font-semibold text-[var(--text-primary)]">差分サマリ（A → B）</div>
              {abDiff ? (
                <div className="mt-0.5 space-y-0.5 font-timecode text-[var(--text-secondary)]">
                  <div>
                    帯域差分: {abDiff.changedBandCount} / 31（最大{" "}
                    {abDiff.maxBandAbsDeltaDb.toFixed(1)} dB）
                  </div>
                  <div>
                    主要帯域差:{" "}
                    {abDiff.dominantDbDelta !== null
                      ? `${abDiff.dominantDbDelta >= 0 ? "+" : ""}${abDiff.dominantDbDelta.toFixed(1)} dB`
                      : "-"}
                  </div>
                  <div>
                    相関差: {abDiff.correlationDelta >= 0 ? "+" : ""}
                    {abDiff.correlationDelta.toFixed(2)} / 設定差: {abDiff.settingsDiffCount}項目
                  </div>
                </div>
              ) : (
                <div className="mt-0.5 text-[var(--text-secondary)]">
                  案A・案Bの両方を記録すると差分を表示します。
                </div>
              )}
            </div>
          </div>
        )}

        {/* Collapsible Presets Drawer */}
        {isPresetsOpen && (
          <div
            data-testid="spectrum-presets-drawer"
            className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10px]"
          >
            {/* Active Monitor Criteria Quick Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]">
                  <span>注目帯域</span>
                  <select
                    data-testid="spectrum-focus-band-select"
                    value={settings.focusBand}
                    onChange={(e) =>
                      commitSettings({ focusBand: e.target.value as SpectrumFocusBand })
                    }
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    {(Object.keys(FOCUS_BAND_META) as SpectrumFocusBand[]).map((key) => (
                      <option key={key} value={key}>
                        {FOCUS_BAND_META[key].label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="inline-flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]">
                  <span>位相警告しきい値</span>
                  <input
                    data-testid="spectrum-phase-threshold-input"
                    type="number"
                    min={SPECTRUM_PHASE_WARN_MIN}
                    max={SPECTRUM_PHASE_WARN_MAX}
                    step={0.05}
                    value={settings.phaseWarnThreshold}
                    onChange={(e) => {
                      const val = Number.parseFloat(e.target.value);
                      if (Number.isFinite(val)) {
                        commitSettings({
                          phaseWarnThreshold: Math.min(
                            SPECTRUM_PHASE_WARN_MAX,
                            Math.max(SPECTRUM_PHASE_WARN_MIN, Number(val.toFixed(2))),
                          ),
                        });
                      }
                    }}
                    className="h-[20px] w-[56px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>

                <label className="inline-flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]">
                  <span>ピーク保持</span>
                  <select
                    data-testid="spectrum-peak-policy-select"
                    value={settings.peakPolicy}
                    onChange={(e) =>
                      commitSettings({ peakPolicy: e.target.value as SpectrumPeakPolicy })
                    }
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    {(Object.keys(PEAK_POLICY_META) as SpectrumPeakPolicy[]).map((key) => (
                      <option key={key} value={key}>
                        {PEAK_POLICY_META[key].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <span className="font-timecode text-[var(--text-secondary)]">
                既定4種は削除・上書き保護
              </span>
            </div>

            {/* Save Form + Search */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                <input
                  data-testid="spectrum-preset-name-input"
                  type="text"
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  placeholder="監視基準名（例：対談ナレ検品）"
                  className="h-[22px] w-[170px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <input
                  data-testid="spectrum-preset-memo-input"
                  type="text"
                  value={presetMemoDraft}
                  onChange={(e) => setPresetMemoDraft(e.target.value)}
                  placeholder="用途メモ（任意）"
                  className="h-[22px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="spectrum-preset-save-btn"
                  onClick={handleSavePreset}
                  className={OPS_BTN_ACTIVE_CLS}
                >
                  <Bookmark className="h-2.5 w-2.5 shrink-0" />
                  <span>保存</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
                  <input
                    data-testid="spectrum-preset-search-input"
                    type="text"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    placeholder="名前・メモ検索"
                    className="h-[22px] w-[135px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>
                <span
                  data-testid="spectrum-preset-count"
                  className="whitespace-nowrap font-timecode text-[var(--text-secondary)]"
                >
                  表示 {visiblePresets.length}/{presets.length}
                </span>
              </div>
            </div>

            {presetFeedback && (
              <div
                data-testid="spectrum-preset-feedback"
                className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                  presetFeedback.isError
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {presetFeedback.text}
              </div>
            )}

            {/* Preset Cards Grid */}
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {visiblePresets.map((preset) => (
                <div
                  key={preset.id}
                  data-testid="spectrum-preset-card"
                  data-preset-favorite={preset.favorite ? "true" : "false"}
                  data-preset-builtin={preset.builtIn ? "true" : "false"}
                  className="flex flex-col justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-semibold text-[var(--text-primary)]">
                        {preset.favorite ? "★ " : ""}
                        {preset.name}
                      </span>
                      {preset.builtIn && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-[1px] text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    {preset.memo && (
                      <div className="line-clamp-2 text-[var(--text-secondary)]">{preset.memo}</div>
                    )}
                    <div className="font-timecode text-[var(--text-secondary)]">
                      {formatSpectrumSettingsSummary(preset.settings)}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-1 pt-0.5">
                    <button
                      type="button"
                      onClick={() => handleToggleFavorite(preset.id)}
                      className={OPS_BTN_CLS}
                    >
                      <Star className="h-2.5 w-2.5 shrink-0" />
                      <span>{preset.favorite ? "解除" : "固定"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className={OPS_BTN_ACTIVE_CLS}
                    >
                      <span>適用</span>
                    </button>
                    <button
                      type="button"
                      disabled={preset.builtIn}
                      title={
                        preset.builtIn ? "既定の監視基準は削除できません" : "この監視基準を削除"
                      }
                      onClick={() => handleDeletePreset(preset.id)}
                      className={OPS_BTN_CLS}
                    >
                      <Trash2 className="h-2.5 w-2.5 shrink-0" />
                      <span>削除</span>
                    </button>
                  </div>
                </div>
              ))}
              {visiblePresets.length === 0 && (
                <div className="col-span-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-3 text-center text-[var(--text-secondary)]">
                  条件に一致する監視基準がありません。
                </div>
              )}
            </div>
          </div>
        )}

        {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
        {isShareOpen && (
          <div
            data-testid="spectrum-share-drawer"
            className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-[var(--text-primary)]">
                  診断表・基準共有（内部記号非露出）
                </span>
                <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                  {(
                    [
                      ["markdown", "Markdown"],
                      ["csv", "CSV"],
                      ["json", "JSON"],
                    ] as const
                  ).map(([fmt, label]) => (
                    <button
                      key={fmt}
                      type="button"
                      data-testid={`spectrum-share-fmt-${fmt}`}
                      aria-pressed={exportFormat === fmt}
                      onClick={() => handleGenerateExport(fmt, false)}
                      className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium ${
                        exportFormat === fmt
                          ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="inline-flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]">
                  <span>重複時の扱い</span>
                  <select
                    data-testid="spectrum-import-policy-select"
                    value={importPolicy}
                    onChange={(e) => setImportPolicy(e.target.value as SpectrumImportPolicy)}
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="spectrum-share-export-btn"
                  onClick={() => handleGenerateExport(exportFormat, true)}
                  className={OPS_BTN_CLS}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>書出</span>
                </button>
                <button
                  type="button"
                  data-testid="spectrum-share-copy-btn"
                  onClick={handleCopyShare}
                  className={OPS_BTN_CLS}
                >
                  <Copy className="h-2.5 w-2.5 shrink-0" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="spectrum-share-import-btn"
                  onClick={handleImportJson}
                  className={OPS_BTN_ACTIVE_CLS}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  <span>読込</span>
                </button>
              </div>
            </div>

            <textarea
              data-testid="spectrum-share-textarea"
              rows={4}
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              placeholder="Markdown・CSV・JSON プレビュー、または取り込む JSON 共有パックをここへ貼り付け"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            {shareFeedback && (
              <div
                data-testid="spectrum-share-feedback"
                className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                  shareFeedback.isError
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {shareFeedback.text}
              </div>
            )}
          </div>
        )}

        {/* Control & Legend Strip */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1">
          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              aria-label="スペクトラム表示モード"
              className="m-0 flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-0.5"
            >
              <button
                type="button"
                data-testid="spectrum-mode-bars"
                aria-pressed={displayMode === "bars"}
                onClick={() => commitSettings({ displayMode: "bars" })}
                className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                  displayMode === "bars"
                    ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                バー表示
              </button>
              <button
                type="button"
                data-testid="spectrum-mode-curve"
                aria-pressed={displayMode === "curve"}
                onClick={() => commitSettings({ displayMode: "curve" })}
                className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                  displayMode === "curve"
                    ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                曲線表示
              </button>
            </fieldset>

            <div className="hidden items-center gap-2 text-[10px] text-[var(--text-secondary)] sm:flex">
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="h-2 w-2 rounded-[1px] bg-[var(--status-ok)]" aria-hidden="true" />
                31バンド実測
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="h-[2px] w-2.5 bg-[var(--tone-cyan-fg)]" aria-hidden="true" />
                ピーク保持（{PEAK_POLICY_META[settings.peakPolicy].label}）
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="h-[2px] w-2.5 bg-[var(--tone-amber-fg)]" aria-hidden="true" />
                EQ・低域カット特性
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              data-testid="spectrum-feed-badge"
              data-live-feed={isLiveFeed ? "true" : "false"}
              className={`inline-flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                isLiveFeed
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              <Radio className="h-2.5 w-2.5 shrink-0" />
              <span>{isLiveFeed ? "リアルタイム解析" : "待機プレビュー"}</span>
            </span>

            <button
              type="button"
              data-testid="spectrum-peak-reset"
              aria-label="スペクトラムのピーク保持をリセット"
              onClick={handleResetPeaks}
              className={OPS_BTN_CLS}
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>ピークリセット</span>
            </button>
          </div>
        </div>

        {/* Main Grid: 31-Band Spectrum (Left) + Stereo Phase & L/R Balance (Right) */}
        <div className="grid grid-cols-1 gap-2 p-2 lg:grid-cols-12">
          {/* 31-Band ISO 1/3-Octave Spectrum Analyzer (Theme-Adaptive SVG) */}
          <div className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 lg:col-span-9">
            <svg
              data-testid="audio-spectrum-31band-svg"
              data-display-mode={displayMode}
              data-band-count={activeBands.length}
              data-eq-flat={eqOverlay.isFlat ? "true" : "false"}
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              role="img"
              aria-label="31バンド周波数スペクトラム解析およびEQ補正カーブ重ね表示"
              style={{ aspectRatio: `${SVG_WIDTH} / ${SVG_HEIGHT}` }}
              className="block h-auto max-h-[180px] w-full select-none"
            >
              <defs>
                <linearGradient
                  id="spectrum31-bar-fill"
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1={PAD_TOP}
                  x2="0"
                  y2={SVG_HEIGHT - PAD_BOTTOM}
                >
                  <stop offset="0%" stopColor="var(--status-danger)" stopOpacity="0.92" />
                  <stop offset="18%" stopColor="var(--status-warn)" stopOpacity="0.88" />
                  <stop offset="48%" stopColor="var(--status-ok)" stopOpacity="0.84" />
                  <stop offset="100%" stopColor="var(--tone-cyan-fg)" stopOpacity="0.5" />
                </linearGradient>
                <linearGradient id="spectrum31-curve-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--status-ok)" stopOpacity="0.34" />
                  <stop offset="68%" stopColor="var(--tone-cyan-fg)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--tone-blue-bg)" stopOpacity="0.06" />
                </linearGradient>
                <linearGradient id="spectrum31-eq-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--tone-amber-fg)" stopOpacity="0.2" />
                  <stop offset="50%" stopColor="var(--tone-amber-fg)" stopOpacity="0.04" />
                  <stop offset="100%" stopColor="var(--tone-amber-fg)" stopOpacity="0.18" />
                </linearGradient>
              </defs>

              {/* Theme-adaptive instrument face */}
              <rect x={0} y={0} width={SVG_WIDTH} height={SVG_HEIGHT} fill="var(--bg-panel)" />

              {/* Plot Frame */}
              <rect
                x={PAD_LEFT}
                y={PAD_TOP}
                width={plotWidth}
                height={plotHeight}
                fill="var(--bg-canvas)"
                stroke="var(--border-default)"
                strokeWidth="1"
              />

              {/* Highlight selected focus frequency band */}
              {settings.focusBand !== "all" && (
                <rect
                  data-testid="spectrum-focus-band-highlight"
                  x={focusX0}
                  y={PAD_TOP}
                  width={Math.max(4, focusX1 - focusX0)}
                  height={plotHeight}
                  fill="var(--tone-blue-bg)"
                  fillOpacity="0.55"
                  stroke="var(--tone-blue-border)"
                  strokeOpacity="0.45"
                  strokeWidth="0.8"
                />
              )}

              {/* Horizontal Spectrum dB Grid (-60 / -36 / -18 / -6 / 0 dB) */}
              {SPECTRUM_DB_GRID_TICKS.map((db) => {
                const y = gainDbToSvgY(
                  db,
                  SVG_HEIGHT,
                  SPECTRUM_MIN_DB,
                  SPECTRUM_MAX_DB,
                  PAD_TOP,
                  PAD_BOTTOM,
                );
                const isCeiling = db === 0 || db === -6;
                return (
                  <g key={`spec-db-${db}`}>
                    <line
                      x1={PAD_LEFT}
                      y1={y}
                      x2={SVG_WIDTH - PAD_RIGHT}
                      y2={y}
                      stroke={db === -6 ? "var(--tone-amber-border)" : "var(--border-subtle)"}
                      strokeOpacity={db === -6 ? 0.55 : 0.9}
                      strokeWidth={isCeiling ? "0.9" : "0.75"}
                      strokeDasharray={db === 0 ? undefined : "2 3"}
                    />
                    <text
                      x={PAD_LEFT - 4}
                      y={y + 3.5}
                      textAnchor="end"
                      fill={db === 0 ? "var(--text-primary)" : "var(--text-secondary)"}
                      fontSize="10"
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      {db}
                    </text>
                  </g>
                );
              })}

              {/* Right-Side EQ Gain Reference Scale (+24 / +12 / 0 / -12 / -24 dB) */}
              {SPECTRUM_EQ_GRID_TICKS.map((eqDb) => {
                const y = gainDbToSvgY(
                  eqDb,
                  SVG_HEIGHT,
                  SPECTRUM_EQ_MIN_DB,
                  SPECTRUM_EQ_MAX_DB,
                  PAD_TOP,
                  PAD_BOTTOM,
                );
                return (
                  <g key={`eq-db-${eqDb}`}>
                    {eqDb === 0 && (
                      <line
                        x1={PAD_LEFT}
                        y1={y}
                        x2={SVG_WIDTH - PAD_RIGHT}
                        y2={y}
                        stroke="var(--tone-amber-border)"
                        strokeOpacity="0.4"
                        strokeWidth="0.9"
                        strokeDasharray="4 4"
                      />
                    )}
                    <text
                      x={SVG_WIDTH - PAD_RIGHT + 4}
                      y={y + 3.5}
                      textAnchor="start"
                      fill={eqDb === 0 ? "var(--tone-amber-fg)" : "var(--text-secondary)"}
                      fontSize="10"
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      {eqDb > 0 ? `+${eqDb}` : eqDb}
                    </text>
                  </g>
                );
              })}

              {/* Frequency Axis Grid Lines & Labels (31 / 125 / 500 / 2k / 8k / 16k Hz) */}
              {SPECTRUM_FREQ_AXIS_TICKS.map((tick) => {
                const x = frequencyToSvgX(tick.hz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
                return (
                  <g key={`freq-${tick.hz}`}>
                    <line
                      x1={x}
                      y1={PAD_TOP}
                      x2={x}
                      y2={SVG_HEIGHT - PAD_BOTTOM}
                      stroke="var(--border-subtle)"
                      strokeWidth="0.8"
                    />
                    <text
                      x={x}
                      y={SVG_HEIGHT - 7}
                      textAnchor="middle"
                      fill="var(--text-secondary)"
                      fontSize="10"
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      {tick.label}
                    </text>
                  </g>
                );
              })}

              {/* Axis Unit Hint */}
              <text
                x={SVG_WIDTH - 4}
                y={SVG_HEIGHT - 7}
                textAnchor="end"
                fill="var(--text-secondary)"
                fontSize="10"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                Hz
              </text>

              {/* 31-Band Spectrum Rendering: Bars Mode vs Curve Mode */}
              {displayMode === "bars" ? (
                <g data-testid="spectrum-bars-layer">
                  {activeBands.map((band, idx) => {
                    const centerX = frequencyToSvgX(band.centerHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
                    const x = clampFinite(
                      centerX - barWidth * 0.5,
                      PAD_LEFT + 1,
                      SVG_WIDTH - PAD_RIGHT - barWidth - 1,
                      PAD_LEFT + 1,
                    );
                    const safeLevel = clampFinite(band.level, 0, 1, 0);
                    const safeLevelDb = clampFinite(
                      band.levelDb,
                      SPECTRUM_MIN_DB,
                      SPECTRUM_MAX_DB,
                      SPECTRUM_MIN_DB,
                    );
                    const barHeight = Math.max(1, safeLevel * plotHeight);
                    const y = SVG_HEIGHT - PAD_BOTTOM - barHeight;
                    const peakVal = clampFinite(
                      peakHoldDb[idx] ?? safeLevelDb,
                      SPECTRUM_MIN_DB,
                      SPECTRUM_MAX_DB,
                      safeLevelDb,
                    );
                    const peakY = gainDbToSvgY(
                      peakVal,
                      SVG_HEIGHT,
                      SPECTRUM_MIN_DB,
                      SPECTRUM_MAX_DB,
                      PAD_TOP,
                      PAD_BOTTOM,
                    );
                    return (
                      <g key={band.centerHz}>
                        <rect
                          data-testid="spectrum-band-bar"
                          data-band-hz={band.centerHz}
                          data-band-db={safeLevelDb}
                          x={x}
                          y={y}
                          width={barWidth}
                          height={barHeight}
                          rx="1"
                          fill="url(#spectrum31-bar-fill)"
                        />
                        <rect
                          data-testid="spectrum-peak-cap"
                          data-band-hz={band.centerHz}
                          data-peak-db={peakVal}
                          x={x}
                          y={Math.max(PAD_TOP, Math.min(SVG_HEIGHT - PAD_BOTTOM - 2, peakY - 1))}
                          width={barWidth}
                          height="2"
                          rx="0.5"
                          fill="var(--tone-cyan-fg)"
                        />
                      </g>
                    );
                  })}
                </g>
              ) : (
                <g data-testid="spectrum-curve-layer">
                  <path d={spectrumCurve.fillPath} fill="url(#spectrum31-curve-fill)" />
                  <path
                    data-testid="spectrum-curve-path"
                    d={spectrumCurve.strokePath}
                    fill="none"
                    stroke="var(--status-ok)"
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                  />
                  <path
                    data-testid="spectrum-peak-curve-path"
                    d={peakCurvePath}
                    fill="none"
                    stroke="var(--tone-cyan-fg)"
                    strokeWidth="1.2"
                    strokeDasharray="3 2"
                  />
                  {activeBands.map((band) => {
                    const safeLevelDb = clampFinite(
                      band.levelDb,
                      SPECTRUM_MIN_DB,
                      SPECTRUM_MAX_DB,
                      SPECTRUM_MIN_DB,
                    );
                    const cx = frequencyToSvgX(band.centerHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
                    const cy = gainDbToSvgY(
                      safeLevelDb,
                      SVG_HEIGHT,
                      SPECTRUM_MIN_DB,
                      SPECTRUM_MAX_DB,
                      PAD_TOP,
                      PAD_BOTTOM,
                    );
                    return (
                      <circle
                        key={band.centerHz}
                        data-testid="spectrum-band-point"
                        data-band-hz={band.centerHz}
                        cx={cx}
                        cy={cy}
                        r="1.8"
                        fill="var(--status-ok)"
                      />
                    );
                  })}
                </g>
              )}

              {/* Live Amber Analytical RBJ EQ & Low-Cut Response Curve Overlay */}
              <g data-testid="spectrum-eq-overlay-layer">
                {!eqOverlay.isFlat && (
                  <path d={eqOverlay.fillPath} fill="url(#spectrum31-eq-fill)" />
                )}
                <path
                  data-testid="spectrum-eq-overlay-curve"
                  d={eqOverlay.strokePath}
                  fill="none"
                  stroke="var(--tone-amber-fg)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={chain.enabled && chain.eq.enabled ? undefined : "4 3"}
                  strokeOpacity={chain.enabled && chain.eq.enabled ? 0.96 : 0.48}
                />
              </g>
            </svg>
          </div>

          {/* Stereo Phase Correlation & L/R Balance Meter */}
          <div
            data-testid="stereo-phase-correlation-meter"
            data-mono-status={activePhase.monoStatus}
            data-correlation={safeCorrelation}
            data-balance-lr={safeBalanceLR}
            className="flex flex-col justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 lg:col-span-3"
          >
            {/* Header + Color-Coded Status Badge */}
            <div className="flex items-center justify-between gap-1">
              <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                <Activity className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
                <span>位相相関計</span>
              </span>
              <span
                data-testid="phase-mono-status-badge"
                className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold ${statusBadgeStyle(activePhase.monoStatus)}`}
              >
                {activePhase.monoStatus}
              </span>
            </div>

            {/* Phase Correlation Meter (-1 .. 0 .. +1) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[var(--text-secondary)]">
                  相関値（警告 &lt; {settings.phaseWarnThreshold.toFixed(2)}）
                </span>
                <strong
                  data-testid="phase-correlation-value"
                  className="font-timecode text-[10.5px] font-semibold text-[var(--text-primary)]"
                >
                  {formatCorrelationNumber(safeCorrelation)}
                </strong>
              </div>
              <div className="relative h-3 w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {/* Negative zone tint & positive zone tint */}
                <div
                  className="absolute inset-y-0 left-0 w-1/2 bg-[var(--btn-danger-bg)]"
                  aria-hidden="true"
                />
                <div
                  className="absolute inset-y-0 right-0 w-1/2 bg-[var(--tone-emerald-bg)]"
                  aria-hidden="true"
                />
                {/* Warning threshold marker */}
                <div
                  data-testid="phase-warn-threshold-tick"
                  className="absolute inset-y-0 w-[1.5px] -translate-x-1/2 bg-[var(--tone-amber-border)]"
                  style={{ left: `${warnTickPct}%` }}
                  aria-hidden="true"
                />
                {/* Center 0 tick */}
                <div
                  className="absolute inset-y-0 left-1/2 w-[1px] bg-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                {/* Active fill from 0 toward correlation */}
                <div
                  className="absolute inset-y-[2px] rounded-[1px]"
                  style={{
                    left: `${corrFillLeftPct}%`,
                    width: `${Math.max(1.5, corrFillWidthPct)}%`,
                    backgroundColor: correlationBarColor(activePhase.monoStatus),
                    opacity: 0.85,
                  }}
                />
                {/* Crisp theme-aware needle (high contrast in Dark & Light) */}
                <div
                  data-testid="phase-correlation-needle"
                  className="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-[var(--text-primary)]"
                  style={{ left: `${corrNormPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-timecode text-[10px] text-[var(--text-secondary)]">
                <span>-1 逆相</span>
                <span>0</span>
                <span>+1 同相</span>
              </div>
              {isPhaseBelowWarn && (
                <div
                  data-testid="phase-warn-banner"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
                >
                  設定しきい値未満（モノラル確認推奨）
                </div>
              )}
            </div>

            {/* L/R Balance Indicator */}
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[var(--text-secondary)]">左右バランス</span>
                <span
                  data-testid="stereo-balance-label"
                  className="font-timecode text-[10px] font-semibold text-[var(--text-primary)]"
                >
                  {formatStereoBalanceLabel(safeBalanceLR)}
                </span>
              </div>
              <div className="relative h-2.5 w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <div
                  className="absolute inset-y-0 left-1/2 w-[1px] bg-[var(--text-secondary)]"
                  aria-hidden="true"
                />
                <div
                  className="absolute inset-y-[2px] rounded-[1px] bg-[var(--tone-cyan-fg)] opacity-80"
                  style={{
                    left: `${balFillLeftPct}%`,
                    width: `${Math.max(1.5, balFillWidthPct)}%`,
                  }}
                />
                <div
                  data-testid="stereo-balance-indicator"
                  className="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-[var(--text-primary)]"
                  style={{ left: `${balNormPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-timecode text-[10px] text-[var(--text-secondary)]">
                <span>左</span>
                <span>中央</span>
                <span>右</span>
              </div>
            </div>

            {/* Mid / Side Energy Telemetry */}
            <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="space-y-0.5">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[var(--text-secondary)]">中央 (M)</span>
                  <span
                    data-testid="phase-mid-energy"
                    className="font-timecode text-[10px] text-[var(--text-secondary)]"
                  >
                    {safeMidEnergyDb.toFixed(1)} dB
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-[1px] bg-[var(--bg-surface)]">
                  <div
                    className="h-full bg-[var(--status-ok)]"
                    style={{ width: `${midBarPct}%` }}
                  />
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[var(--text-secondary)]">広がり (S)</span>
                  <span
                    data-testid="phase-side-energy"
                    className="font-timecode text-[10px] text-[var(--text-secondary)]"
                  >
                    {safeSideEnergyDb.toFixed(1)} dB
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-[1px] bg-[var(--bg-surface)]">
                  <div
                    className="h-full bg-[var(--tone-cyan-fg)]"
                    style={{ width: `${sideBarPct}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </details>
  );
}
