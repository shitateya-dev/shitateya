import { ChevronDown, ChevronRight, Mic, Power, RotateCcw, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { DEFAULT_AUDIO_SAMPLE_RATE_HZ } from "./audioDspTypes";
import {
  buildEqResponseSvgPaths,
  EQ_FREQUENCY_GRID_TICKS,
  formatFrequencyLabel,
  formatSignedDb,
  frequencyToSvgX,
  gainDbToSvgY,
} from "./audioEqMath";
import {
  evaluateVoiceCleanupMagnitudeDb,
  evaluateVoiceCleanupResponseCurve,
  HUM_REMOVAL_OPTIONS,
  MAX_CLARITY_BOOST_DB,
  MAX_DEESSER_FREQ_HZ,
  MAX_DEESSER_REDUCTION_DB,
  MIN_DEESSER_FREQ_HZ,
  RUMBLE_CUT_OPTIONS,
  VOICE_CLEANUP_PRESETS,
  type VoiceCleanupPresetId,
  type VoiceCleanupSpec,
} from "./voiceCleanupEngine";
import {
  useVoiceCleanupTrackState,
  type VoiceCleanupTrackState,
  voiceCleanupActions,
} from "./voiceCleanupStore";

export interface VoiceCleanupPanelProps {
  projectId?: string;
  trackId?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
  sampleRateHz?: number;
  className?: string;
  onVoiceCleanupChange?: (trackId: string, nextState: VoiceCleanupTrackState | null) => void;
}

const SVG_WIDTH = 720;
const SVG_HEIGHT = 132;
const PAD_LEFT = 32;
const PAD_RIGHT = 14;
const PAD_TOP = 10;
const PAD_BOTTOM = 20;
const CURVE_MIN_DB = -24;
const CURVE_MAX_DB = 12;
const CURVE_DB_TICKS = [12, 0, -12, -24] as const;

function resolveActivePresetLabel(spec: VoiceCleanupSpec): string {
  if (spec.presetId === "custom") {
    return "カスタム調整";
  }
  return (
    VOICE_CLEANUP_PRESETS.find((preset) => preset.id === spec.presetId)?.label ?? "カスタム調整"
  );
}

function formatDeEsserFreqKhz(freqHz: number): string {
  return `${(freqHz / 1_000).toFixed(1)} kHz`;
}

export function VoiceCleanupPanel({
  projectId = "default",
  trackId = "master",
  disabled = false,
  defaultOpen = false,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  className = "",
  onVoiceCleanupChange,
}: VoiceCleanupPanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const trackState = useVoiceCleanupTrackState(projectId, trackId);
  const { spec, bypassCompare } = trackState;

  const effectivelyActive = spec.enabled && !bypassCompare && !disabled;

  const activeCurveSamples = useMemo(
    () =>
      evaluateVoiceCleanupResponseCurve(spec, sampleRateHz, {
        bypassCompare: bypassCompare || disabled,
      }),
    [bypassCompare, disabled, sampleRateHz, spec],
  );

  const configuredCurveSamples = useMemo(
    () =>
      spec.enabled && (bypassCompare || disabled)
        ? evaluateVoiceCleanupResponseCurve(spec, sampleRateHz, { bypassCompare: false })
        : null,
    [bypassCompare, disabled, sampleRateHz, spec],
  );

  const activePaths = useMemo(
    () =>
      buildEqResponseSvgPaths(activeCurveSamples, SVG_WIDTH, SVG_HEIGHT, {
        minDb: CURVE_MIN_DB,
        maxDb: CURVE_MAX_DB,
        padLeft: PAD_LEFT,
        padRight: PAD_RIGHT,
        padTop: PAD_TOP,
        padBottom: PAD_BOTTOM,
      }),
    [activeCurveSamples],
  );

  const ghostPaths = useMemo(
    () =>
      configuredCurveSamples
        ? buildEqResponseSvgPaths(configuredCurveSamples, SVG_WIDTH, SVG_HEIGHT, {
            minDb: CURVE_MIN_DB,
            maxDb: CURVE_MAX_DB,
            padLeft: PAD_LEFT,
            padRight: PAD_RIGHT,
            padTop: PAD_TOP,
            padBottom: PAD_BOTTOM,
          })
        : null,
    [configuredCurveSamples],
  );

  const readoutMetrics = useMemo(() => {
    const bypassFlag = bypassCompare || disabled;
    const humHz = spec.humRemovalMode === "60hz_west_jp" ? 60 : 50;
    return {
      humHz,
      humDb: evaluateVoiceCleanupMagnitudeDb(spec, humHz, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
      rumbleDb: evaluateVoiceCleanupMagnitudeDb(spec, 35, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
      voice1kDb: evaluateVoiceCleanupMagnitudeDb(spec, 1_000, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
      deEsserDb: evaluateVoiceCleanupMagnitudeDb(spec, spec.deEsserFreqHz, sampleRateHz, {
        bypassCompare: bypassFlag,
      }),
    };
  }, [bypassCompare, disabled, sampleRateHz, spec]);

  const vocalBandLeftX = frequencyToSvgX(250, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
  const vocalBandRightX = frequencyToSvgX(3_800, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
  const zeroY = gainDbToSvgY(0, SVG_HEIGHT, CURVE_MIN_DB, CURVE_MAX_DB, PAD_TOP, PAD_BOTTOM);

  const humNotchFrequencies: readonly number[] =
    spec.humRemovalMode === "50hz_east_jp"
      ? [50, 100, 150]
      : spec.humRemovalMode === "60hz_west_jp"
        ? [60, 120, 180]
        : [];

  const handleSelectPreset = (presetId: VoiceCleanupPresetId) => {
    if (disabled) return;
    const next = voiceCleanupActions.applyPreset(projectId, trackId, presetId);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleUpdate = (patch: Partial<VoiceCleanupSpec>) => {
    if (disabled) return;
    const next = voiceCleanupActions.updateSpec(projectId, trackId, patch);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleToggleEnabled = () => {
    if (disabled) return;
    const next = voiceCleanupActions.setEnabled(projectId, trackId, !spec.enabled);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleToggleBypassCompare = () => {
    if (disabled) return;
    const next = voiceCleanupActions.toggleBypassCompare(projectId, trackId);
    onVoiceCleanupChange?.(trackId, next);
  };

  const handleReset = () => {
    if (disabled) return;
    voiceCleanupActions.resetTrack(projectId, trackId);
    onVoiceCleanupChange?.(trackId, null);
  };

  const statusBadgeText = bypassCompare
    ? "原音比較中"
    : spec.enabled
      ? resolveActivePresetLabel(spec)
      : "切（待機中）";

  const statusBadgeClass = bypassCompare
    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
    : spec.enabled
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-muted)]";

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      data-testid="voice-cleanup-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-cleanup-enabled={effectivelyActive ? "true" : "false"}
      data-bypass-compare={bypassCompare ? "true" : "false"}
      data-preset-id={spec.presetId}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      <summary
        data-testid="voice-cleanup-summary"
        className="flex cursor-pointer list-none items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-1.5 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Mic className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
          <span className="whitespace-nowrap text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            音声クリア化・ノイズ除去
          </span>
          <span className="hidden truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-muted)] sm:inline">
            話し声強調 · 歯擦音低減 · 50/60Hzハム除去 · 風切り音
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="voice-cleanup-status-badge"
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold ${statusBadgeClass}`}
          >
            {statusBadgeText}
          </span>
        </div>
      </summary>

      <div
        data-testid="voice-cleanup-body"
        className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2.5"
      >
        {/* Top Bar: 5 Curated Japanese Presets + Power / A-B Compare / Reset */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
          <fieldset
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="音声クリア化プリセット"
          >
            <span className="mr-0.5 flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
              プリセット
            </span>
            {VOICE_CLEANUP_PRESETS.map((preset) => {
              const isSelected = spec.enabled && spec.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`voice-cleanup-preset-${preset.id}`}
                  aria-pressed={isSelected}
                  disabled={disabled}
                  title={preset.description}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`shrink-0 whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    isSelected
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
                >
                  {preset.label}
                </button>
              );
            })}
          </fieldset>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="voice-cleanup-enable-toggle"
              aria-pressed={spec.enabled}
              disabled={disabled}
              onClick={handleToggleEnabled}
              className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
                spec.enabled
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" />
              <span>{spec.enabled ? "有効" : "切"}</span>
            </button>

            <button
              type="button"
              data-testid="voice-cleanup-ab-toggle"
              aria-pressed={bypassCompare}
              disabled={disabled}
              onClick={handleToggleBypassCompare}
              className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
                bypassCompare
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
            >
              原音と比較
            </button>

            <button
              type="button"
              data-testid="voice-cleanup-reset-btn"
              disabled={disabled}
              onClick={handleReset}
              className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>初期値に戻す</span>
            </button>
          </div>
        </div>

        {/* Live Interactive SVG Frequency-Response Curve (20Hz–20kHz) */}
        <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[10px]">
            <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
              <span className="whitespace-nowrap font-semibold text-[var(--text-primary)]">
                周波数応答プレビュー（20Hz〜20kHz）
              </span>
              <span className="whitespace-nowrap text-[var(--tone-emerald-fg)]">
                ■ 声帯域 250Hz〜3.8kHz
              </span>
              {bypassCompare && (
                <span className="whitespace-nowrap font-semibold text-[var(--tone-amber-fg)]">
                  原音比較中（処理バイパス）
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 font-timecode text-[10px]">
              <span
                data-testid="voice-cleanup-readout-rumble"
                className="whitespace-nowrap text-[var(--text-secondary)]"
              >
                低域35Hz: {formatSignedDb(Math.max(-60, readoutMetrics.rumbleDb))}
              </span>
              <span
                data-testid="voice-cleanup-readout-hum"
                className="whitespace-nowrap text-[var(--text-secondary)]"
              >
                ハム{readoutMetrics.humHz}Hz:{" "}
                {readoutMetrics.humDb <= -40 ? "-40.0+ dB" : formatSignedDb(readoutMetrics.humDb)}
              </span>
              <span
                data-testid="voice-cleanup-readout-voice"
                className="whitespace-nowrap text-[var(--tone-emerald-fg)]"
              >
                声1kHz: {formatSignedDb(readoutMetrics.voice1kDb)}
              </span>
              <span
                data-testid="voice-cleanup-readout-deess"
                className="whitespace-nowrap text-[var(--tone-amber-fg)]"
              >
                歯擦音{formatDeEsserFreqKhz(spec.deEsserFreqHz)}:{" "}
                {formatSignedDb(readoutMetrics.deEsserDb)}
              </span>
            </div>
          </div>

          <svg
            data-testid="voice-cleanup-response-svg"
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="h-[116px] w-full select-none"
            role="img"
            aria-label="音声クリア化・ノイズ除去の周波数応答グラフ"
          >
            <defs>
              <linearGradient id="voiceCleanupCurveFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#4ad18d" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#4ad18d" stopOpacity="0.03" />
              </linearGradient>
            </defs>

            {/* Vocal formant band highlight (250Hz – 3.8kHz) */}
            <rect
              x={vocalBandLeftX}
              y={PAD_TOP}
              width={Math.max(1, vocalBandRightX - vocalBandLeftX)}
              height={SVG_HEIGHT - PAD_TOP - PAD_BOTTOM}
              fill="rgba(74, 209, 141, 0.06)"
            />

            {/* Vertical frequency grid ticks */}
            {EQ_FREQUENCY_GRID_TICKS.map((tick) => {
              const x = frequencyToSvgX(tick.hz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
              return (
                <g key={tick.hz}>
                  <line
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="rgba(148, 163, 184, 0.14)"
                    strokeWidth="1"
                  />
                  <text
                    x={x}
                    y={SVG_HEIGHT - 5}
                    textAnchor="middle"
                    fontSize="10"
                    fill="rgba(148, 163, 184, 0.72)"
                  >
                    {tick.label}
                  </text>
                </g>
              );
            })}

            {/* Horizontal dB grid ticks */}
            {CURVE_DB_TICKS.map((db) => {
              const y = gainDbToSvgY(
                db,
                SVG_HEIGHT,
                CURVE_MIN_DB,
                CURVE_MAX_DB,
                PAD_TOP,
                PAD_BOTTOM,
              );
              return (
                <g key={db}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke={db === 0 ? "rgba(148, 163, 184, 0.36)" : "rgba(148, 163, 184, 0.12)"}
                    strokeDasharray={db === 0 ? undefined : "2 3"}
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 4}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="10"
                    fill="rgba(148, 163, 184, 0.72)"
                  >
                    {db > 0 ? `+${db}` : db}
                  </text>
                </g>
              );
            })}

            {/* Active Rumble HPF guide marker */}
            {effectivelyActive && spec.rumbleCutHz > 0 && (
              <line
                x1={frequencyToSvgX(spec.rumbleCutHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y1={PAD_TOP}
                x2={frequencyToSvgX(spec.rumbleCutHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y2={SVG_HEIGHT - PAD_BOTTOM}
                stroke="rgba(56, 189, 248, 0.55)"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
            )}

            {/* Active 50/60Hz Hum Notch markers */}
            {effectivelyActive &&
              humNotchFrequencies.map((hz) => {
                const x = frequencyToSvgX(hz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT);
                return (
                  <line
                    key={hz}
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="rgba(244, 114, 182, 0.55)"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                );
              })}

            {/* Active De-Esser target band marker */}
            {effectivelyActive && spec.deEsserReductionDb > 0.05 && (
              <line
                x1={frequencyToSvgX(spec.deEsserFreqHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y1={PAD_TOP}
                x2={frequencyToSvgX(spec.deEsserFreqHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                y2={SVG_HEIGHT - PAD_BOTTOM}
                stroke="rgba(240, 180, 76, 0.65)"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
            )}

            {/* Ghost dashed curve while A/B comparing against original */}
            {ghostPaths && (
              <path
                data-testid="voice-cleanup-ghost-curve"
                d={ghostPaths.strokePath}
                fill="none"
                stroke="rgba(74, 209, 141, 0.38)"
                strokeDasharray="4 3"
                strokeWidth="1.25"
              />
            )}

            {/* Active combined frequency-response fill & stroke */}
            {effectivelyActive && (
              <path
                data-testid="voice-cleanup-response-fill"
                d={activePaths.fillPath}
                fill="url(#voiceCleanupCurveFill)"
              />
            )}
            <path
              data-testid="voice-cleanup-response-curve"
              d={activePaths.strokePath}
              fill="none"
              stroke={effectivelyActive ? "#4ad18d" : "rgba(148, 163, 184, 0.6)"}
              strokeDasharray={effectivelyActive ? undefined : "4 3"}
              strokeWidth="1.8"
            />

            {/* Zero reference dot on active De-Esser dip */}
            {effectivelyActive && spec.deEsserReductionDb > 0.05 && (
              <circle
                cx={frequencyToSvgX(spec.deEsserFreqHz, SVG_WIDTH, PAD_LEFT, PAD_RIGHT)}
                cy={gainDbToSvgY(
                  readoutMetrics.deEsserDb,
                  SVG_HEIGHT,
                  CURVE_MIN_DB,
                  CURVE_MAX_DB,
                  PAD_TOP,
                  PAD_BOTTOM,
                )}
                r="3"
                fill="#f0b44c"
                stroke="#101318"
                strokeWidth="1"
              />
            )}

            {/* Zero axis label marker */}
            <line
              x1={PAD_LEFT}
              y1={zeroY}
              x2={PAD_LEFT + 4}
              y2={zeroY}
              stroke="rgba(226, 232, 240, 0.5)"
              strokeWidth="1"
            />
          </svg>
        </div>

        {/* Clean Japanese Control Grid */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {/* 1. 話し声強調 (Voice Isolation) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  話し声強調
                </span>
                <span
                  data-testid="voice-cleanup-isolation-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                >
                  {spec.voiceIsolationPct}%
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-isolation-slider"
                aria-label="話し声強調"
                min={0}
                max={100}
                step={1}
                value={spec.voiceIsolationPct}
                disabled={disabled}
                onChange={(e) => handleUpdate({ voiceIsolationPct: Number(e.currentTarget.value) })}
                className="h-1.5 w-full cursor-pointer accent-[#4ad18d] disabled:cursor-not-allowed disabled:opacity-100"
              />
              <p className="text-[10px] text-[var(--text-muted)]">
                250Hz〜3.8kHz の声帯域を保ち、空調・低音・高域ヒスを抑えます
              </p>
            </label>
          </div>

          {/* 2. 風切り音カット (Wind / Rumble HPF) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                風切り音カット
              </span>
              <span
                data-testid="voice-cleanup-rumble-value"
                className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-cyan-fg)]"
              >
                {spec.rumbleCutHz === 0 ? "切" : `${spec.rumbleCutHz} Hz`}
              </span>
            </div>
            <fieldset
              className="m-0 flex flex-wrap gap-1 border-0 p-0"
              aria-label="風切り音カット周波数"
            >
              {RUMBLE_CUT_OPTIONS.map((hz) => {
                const selected = spec.rumbleCutHz === hz;
                return (
                  <button
                    key={hz}
                    type="button"
                    data-testid={`voice-cleanup-rumble-${hz}`}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => handleUpdate({ rumbleCutHz: hz })}
                    className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-timecode text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
                  >
                    {hz === 0 ? "切" : `${hz}Hz`}
                  </button>
                );
              })}
            </fieldset>
          </div>

          {/* 3. 電源ハム除去 (50Hz / 60Hz AC Hum Notch) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                電源ハム除去
              </span>
              <span
                data-testid="voice-cleanup-hum-value"
                className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-purple-fg)]"
              >
                {HUM_REMOVAL_OPTIONS.find((opt) => opt.id === spec.humRemovalMode)?.label ?? "切"}
              </span>
            </div>
            <fieldset
              className="m-0 flex flex-wrap gap-1 border-0 p-0"
              aria-label="電源ハム除去モード"
            >
              {HUM_REMOVAL_OPTIONS.map((opt) => {
                const selected = spec.humRemovalMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`voice-cleanup-hum-${opt.id}`}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => handleUpdate({ humRemovalMode: opt.id })}
                    className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </fieldset>
          </div>

          {/* 4. 歯擦音低減 (De-Esser Reduction) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  歯擦音低減
                </span>
                <span
                  data-testid="voice-cleanup-deesser-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                >
                  -{spec.deEsserReductionDb.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-deesser-slider"
                aria-label="歯擦音低減"
                min={0}
                max={MAX_DEESSER_REDUCTION_DB}
                step={0.5}
                value={spec.deEsserReductionDb}
                disabled={disabled}
                onChange={(e) =>
                  handleUpdate({ deEsserReductionDb: Number(e.currentTarget.value) })
                }
                className="h-1.5 w-full cursor-pointer accent-[#f0b44c] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>

          {/* 5. 対象帯域 (De-Esser Target Frequency) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  対象帯域
                </span>
                <span
                  data-testid="voice-cleanup-deesser-freq-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                >
                  {formatFrequencyLabel(spec.deEsserFreqHz)}
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-deesser-freq-slider"
                aria-label="対象帯域"
                min={MIN_DEESSER_FREQ_HZ}
                max={MAX_DEESSER_FREQ_HZ}
                step={100}
                value={spec.deEsserFreqHz}
                disabled={disabled}
                onChange={(e) => handleUpdate({ deEsserFreqHz: Number(e.currentTarget.value) })}
                className="h-1.5 w-full cursor-pointer accent-[#f0b44c] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>

          {/* 6. 明瞭度 (Vocal Clarity Boost) */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <label className="block space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                  明瞭度
                </span>
                <span
                  data-testid="voice-cleanup-clarity-value"
                  className="whitespace-nowrap font-timecode text-[10px] font-semibold text-[var(--tone-purple-fg)]"
                >
                  +{spec.clarityBoostDb.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                data-testid="voice-cleanup-clarity-slider"
                aria-label="明瞭度"
                min={0}
                max={MAX_CLARITY_BOOST_DB}
                step={0.5}
                value={spec.clarityBoostDb}
                disabled={disabled}
                onChange={(e) => handleUpdate({ clarityBoostDb: Number(e.currentTarget.value) })}
                className="h-1.5 w-full cursor-pointer accent-[#a78bfa] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          </div>
        </div>
      </div>
    </details>
  );
}
