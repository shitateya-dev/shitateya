import { Activity, BarChart3, ChevronDown, ChevronRight, Radio, RotateCcw } from "lucide-react";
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
import type { FairlightPreviewSourceId } from "./fairlightWebAudioEngine";

export type SpectrumDisplayMode = "bars" | "curve";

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
const SVG_HEIGHT = 156;
const PAD_LEFT = 32;
const PAD_RIGHT = 32;
const PAD_TOP = 10;
const PAD_BOTTOM = 20;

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
      return "#3fb97a";
    case "広がり広め":
      return "#e5a93c";
    case "逆相注意":
      return "#e05a5a";
  }
}

function formatCorrelationNumber(value: number): string {
  const safe = clampFinite(value, -1, 1, 0);
  const rounded = Number(safe.toFixed(2));
  const prefix = rounded > 0 ? "+" : "";
  return `${prefix}${rounded.toFixed(2)}`;
}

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
  const [displayMode, setDisplayMode] = useState<SpectrumDisplayMode>(initialDisplayMode);
  const [peakResetCount, setPeakResetCount] = useState<number>(0);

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

  const [peakHoldDb, setPeakHoldDb] = useState<number[]>(() =>
    resetPeakHoldBands(activeBandLevelsDb),
  );

  useEffect(() => {
    setPeakHoldDb((prev) =>
      updatePeakHoldBands(activeBandLevelsDb, prev, {
        dtSec: isLiveFeed ? 1 / 30 : 0.25,
        decayDbPerSec: 14,
      }),
    );
  }, [activeBandLevelsDb, isLiveFeed]);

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

  const handleResetPeaks = () => {
    setPeakHoldDb(resetPeakHoldBands(activeBandLevelsDb));
    setPeakResetCount((count) => count + 1);
  };

  const plotWidth = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
  const slotWidth = plotWidth / Math.max(1, activeBands.length);
  const barWidth = Math.max(6, Math.min(20, slotWidth - 4));

  const corrNormPct = clampFinite(((activePhase.correlation + 1) / 2) * 100, 0, 100, 50);
  const corrFillLeftPct = activePhase.correlation >= 0 ? 50 : corrNormPct;
  const corrFillWidthPct = Math.abs(corrNormPct - 50);

  const balNormPct = clampFinite(((activePhase.balanceLR + 1) / 2) * 100, 0, 100, 50);
  const balFillLeftPct = activePhase.balanceLR >= 0 ? 50 : balNormPct;
  const balFillWidthPct = Math.abs(balNormPct - 50);

  const midBarPct = Math.round(spectrumDbToNormalized(activePhase.midEnergyDb) * 100);
  const sideBarPct = Math.round(spectrumDbToNormalized(activePhase.sideEnergyDb) * 100);

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      data-testid="audio-spectrum-phase-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-display-mode={displayMode}
      data-peak-reset-count={peakResetCount}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      <summary
        data-testid="audio-spectrum-phase-summary"
        className="flex cursor-pointer list-none items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-1.5 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <BarChart3 className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span className="whitespace-nowrap text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            スペクトラム解析・位相計
          </span>
          <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[9px] text-[var(--text-muted)] sm:inline">
            31バンド 1/3オクターブ · 20Hz〜20kHz
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {dominantBand && (
            <span
              data-testid="spectrum-dominant-readout"
              className="hidden whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[9px] text-[var(--text-secondary)] md:inline"
            >
              主要帯域 {formatFrequencyLabel(dominantBand.centerHz)} (
              {dominantBand.levelDb.toFixed(1)} dB)
            </span>
          )}
          <span
            data-testid="phase-summary-status-badge"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[9px] font-semibold ${statusBadgeStyle(activePhase.monoStatus)}`}
          >
            {activePhase.monoStatus} ({formatCorrelationNumber(activePhase.correlation)})
          </span>
        </div>
      </summary>

      <div
        data-testid="audio-spectrum-phase-body"
        className="border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)]"
      >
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
                onClick={() => setDisplayMode("bars")}
                className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] px-2 text-[9.5px] font-semibold transition-colors ${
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
                onClick={() => setDisplayMode("curve")}
                className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] px-2 text-[9.5px] font-semibold transition-colors ${
                  displayMode === "curve"
                    ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                曲線表示
              </button>
            </fieldset>

            <div className="hidden items-center gap-2 text-[9px] text-[var(--text-muted)] sm:flex">
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="h-2 w-2 rounded-[1px] bg-[#3fb97a]" aria-hidden="true" />
                31バンド実測
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="h-[2px] w-2.5 bg-[#38bdf8]" aria-hidden="true" />
                ピーク保持
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="h-[2px] w-2.5 bg-[#f59e0b]" aria-hidden="true" />
                EQ・低域カット特性
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              data-testid="spectrum-feed-badge"
              data-live-feed={isLiveFeed ? "true" : "false"}
              className={`inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[9px] font-medium ${
                isLiveFeed
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-muted)]"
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
              className="flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[9.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>ピークリセット</span>
            </button>
          </div>
        </div>

        {/* Main Grid: 31-Band Spectrum (Left) + Stereo Phase & L/R Balance (Right) */}
        <div className="grid grid-cols-1 gap-2 p-2 lg:grid-cols-12">
          {/* 31-Band ISO 1/3-Octave Spectrum Analyzer with Live EQ Curve Overlay */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1 lg:col-span-9">
            <svg
              data-testid="audio-spectrum-31band-svg"
              data-display-mode={displayMode}
              data-band-count={activeBands.length}
              data-eq-flat={eqOverlay.isFlat ? "true" : "false"}
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              role="img"
              aria-label="31バンド周波数スペクトラム解析およびEQ補正カーブ重ね表示"
              className="block h-[156px] w-full select-none"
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
                  <stop offset="0%" stopColor="#ef4444" stopOpacity="0.95" />
                  <stop offset="16%" stopColor="#f59e0b" stopOpacity="0.9" />
                  <stop offset="42%" stopColor="#3fb97a" stopOpacity="0.86" />
                  <stop offset="100%" stopColor="#1b6b78" stopOpacity="0.55" />
                </linearGradient>
                <linearGradient id="spectrum31-curve-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#3fb97a" stopOpacity="0.42" />
                  <stop offset="65%" stopColor="#38bdf8" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#1e3a5f" stopOpacity="0.04" />
                </linearGradient>
                <linearGradient id="spectrum31-eq-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.22" />
                  <stop offset="50%" stopColor="#f59e0b" stopOpacity="0.04" />
                  <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.2" />
                </linearGradient>
              </defs>

              {/* Plot Frame */}
              <rect
                x={PAD_LEFT}
                y={PAD_TOP}
                width={plotWidth}
                height={plotHeight}
                fill="#13161b"
                stroke="#262a32"
                strokeWidth="1"
              />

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
                      stroke={db === -6 ? "#47372a" : "#222730"}
                      strokeWidth={isCeiling ? "0.9" : "0.75"}
                      strokeDasharray={db === 0 ? undefined : "2 3"}
                    />
                    <text
                      x={PAD_LEFT - 4}
                      y={y + 3}
                      textAnchor="end"
                      fill={db === 0 ? "#aeb6c5" : "#6f7787"}
                      fontSize="8"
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
                        stroke="#f59e0b"
                        strokeOpacity="0.28"
                        strokeWidth="0.9"
                        strokeDasharray="4 4"
                      />
                    )}
                    <text
                      x={SVG_WIDTH - PAD_RIGHT + 4}
                      y={y + 3}
                      textAnchor="start"
                      fill={eqDb === 0 ? "#d69a3c" : "#7a6340"}
                      fontSize="7.5"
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
                      stroke="#252a34"
                      strokeWidth="0.8"
                    />
                    <text
                      x={x}
                      y={SVG_HEIGHT - 6}
                      textAnchor="middle"
                      fill="#8a93a5"
                      fontSize="8.5"
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      {tick.label}
                    </text>
                  </g>
                );
              })}

              {/* Axis Unit Hint */}
              <text
                x={SVG_WIDTH - PAD_RIGHT}
                y={SVG_HEIGHT - 6}
                textAnchor="end"
                fill="#5e6677"
                fontSize="7.5"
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
                    const barHeight = Math.max(1, band.level * plotHeight);
                    const y = SVG_HEIGHT - PAD_BOTTOM - barHeight;
                    const peakVal = peakHoldDb[idx] ?? band.levelDb;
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
                          data-band-db={band.levelDb}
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
                          fill="#38bdf8"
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
                    stroke="#3fb97a"
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                  />
                  <path
                    data-testid="spectrum-peak-curve-path"
                    d={peakCurvePath}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.2"
                    strokeDasharray="3 2"
                  />
                  {activeBands.map((band) => {
                    const cx = frequencyToSvgX(band.centerHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
                    const cy = gainDbToSvgY(
                      band.levelDb,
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
                        fill="#7ae0ab"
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
                  stroke="#f59e0b"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={chain.enabled && chain.eq.enabled ? undefined : "4 3"}
                  strokeOpacity={chain.enabled && chain.eq.enabled ? 0.96 : 0.45}
                />
              </g>
            </svg>
          </div>

          {/* Stereo Phase Correlation & L/R Balance Meter */}
          <div
            data-testid="stereo-phase-correlation-meter"
            data-mono-status={activePhase.monoStatus}
            data-correlation={activePhase.correlation}
            data-balance-lr={activePhase.balanceLR}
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
                className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[9px] font-semibold ${statusBadgeStyle(activePhase.monoStatus)}`}
              >
                {activePhase.monoStatus}
              </span>
            </div>

            {/* Phase Correlation Meter (-1 .. 0 .. +1) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[9.5px]">
                <span className="text-[var(--text-muted)]">相関値</span>
                <strong
                  data-testid="phase-correlation-value"
                  className="font-timecode text-[10.5px] font-semibold text-[var(--text-primary)]"
                >
                  {formatCorrelationNumber(activePhase.correlation)}
                </strong>
              </div>
              <div className="relative h-3 w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {/* Negative zone tint & positive zone tint */}
                <div
                  className="absolute inset-y-0 left-0 w-1/2 bg-[var(--btn-danger-bg)]"
                  aria-hidden="true"
                />
                <div
                  className="absolute inset-y-0 right-0 w-1/2 bg-[#3fb97a]/10"
                  aria-hidden="true"
                />
                {/* Center 0 tick */}
                <div
                  className="absolute inset-y-0 left-1/2 w-[1px] bg-[#525b6d]"
                  aria-hidden="true"
                />
                {/* Active fill from 0 toward correlation */}
                <div
                  className="absolute inset-y-[2px] rounded-[1px]"
                  style={{
                    left: `${corrFillLeftPct}%`,
                    width: `${Math.max(1.5, corrFillWidthPct)}%`,
                    backgroundColor: correlationBarColor(activePhase.monoStatus),
                    opacity: 0.78,
                  }}
                />
                {/* Crisp needle */}
                <div
                  data-testid="phase-correlation-needle"
                  className="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-[#f8fafc]"
                  style={{ left: `${corrNormPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-timecode text-[8.5px] text-[var(--text-muted)]">
                <span>-1 逆相</span>
                <span>0</span>
                <span>+1 同相</span>
              </div>
            </div>

            {/* L/R Balance Indicator */}
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex items-center justify-between text-[9.5px]">
                <span className="text-[var(--text-muted)]">左右バランス</span>
                <span
                  data-testid="stereo-balance-label"
                  className="font-timecode text-[9.5px] font-semibold text-[var(--text-primary)]"
                >
                  {formatStereoBalanceLabel(activePhase.balanceLR)}
                </span>
              </div>
              <div className="relative h-2.5 w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <div
                  className="absolute inset-y-0 left-1/2 w-[1px] bg-[#525b6d]"
                  aria-hidden="true"
                />
                <div
                  className="absolute inset-y-[2px] rounded-[1px] bg-[#38bdf8]/75"
                  style={{
                    left: `${balFillLeftPct}%`,
                    width: `${Math.max(1.5, balFillWidthPct)}%`,
                  }}
                />
                <div
                  data-testid="stereo-balance-indicator"
                  className="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-[#e2e8f0]"
                  style={{ left: `${balNormPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-timecode text-[8.5px] text-[var(--text-muted)]">
                <span>左</span>
                <span>中央</span>
                <span>右</span>
              </div>
            </div>

            {/* Mid / Side Energy Telemetry */}
            <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="space-y-0.5">
                <div className="flex items-center justify-between text-[8.5px]">
                  <span className="text-[var(--text-muted)]">中央 (M)</span>
                  <span
                    data-testid="phase-mid-energy"
                    className="font-timecode text-[9px] text-[var(--text-secondary)]"
                  >
                    {activePhase.midEnergyDb.toFixed(1)} dB
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-[1px] bg-[var(--bg-surface)]">
                  <div className="h-full bg-[#3fb97a]" style={{ width: `${midBarPct}%` }} />
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center justify-between text-[8.5px]">
                  <span className="text-[var(--text-muted)]">広がり (S)</span>
                  <span
                    data-testid="phase-side-energy"
                    className="font-timecode text-[9px] text-[var(--text-secondary)]"
                  >
                    {activePhase.sideEnergyDb.toFixed(1)} dB
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-[1px] bg-[var(--bg-surface)]">
                  <div className="h-full bg-[#38bdf8]" style={{ width: `${sideBarPct}%` }} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </details>
  );
}
