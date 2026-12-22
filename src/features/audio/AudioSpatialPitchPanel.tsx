import {
  ChevronDown,
  ChevronRight,
  Compass,
  Music,
  Plus,
  Power,
  Radio,
  Sparkles,
  Trash2,
} from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import {
  AUDIO_PAN_EASING_OPTIONS,
  type AudioPanEasing,
  type AutomationKeyframe,
  applyBackendReverbPresetToChain,
  applyInteractiveEchoEdit,
  applyInteractivePitchEdit,
  applyInteractiveReverbEdit,
  BACKEND_REVERB_PRESETS,
  buildPanSweepAutomationLane,
  clampFinite,
  evaluatePanAutomationAt,
  type FairlightAudioChain,
  normalizeAudioPanEasing,
  type PanSweepPresetId,
  resolveBackendReverbPreset,
} from "./audioDspTypes";

export interface AudioSpatialPitchPanelProps {
  chain: FairlightAudioChain;
  durationMs: number;
  disabled?: boolean;
  defaultOpen?: boolean;
  onChangeChain: (next: FairlightAudioChain, options?: { immediate?: boolean }) => void;
  className?: string;
}

const PAN_SVG_WIDTH = 640;
const PAN_SVG_HEIGHT = 96;
const PAN_PAD_LEFT = 46;
const PAN_PAD_RIGHT = 14;
const PAN_PAD_TOP = 10;
const PAN_PAD_BOTTOM = 16;

const PITCH_QUICK_CHIPS: readonly { id: string; label: string; semitones: number }[] = [
  { id: "minus12", label: "-1オクターブ", semitones: -12 },
  { id: "zero", label: "原音 0", semitones: 0 },
  { id: "plus7", label: "+7 半音", semitones: 7 },
  { id: "plus12", label: "+1オクターブ", semitones: 12 },
] as const;

const PAN_SWEEP_PRESETS: readonly { id: PanSweepPresetId; testKey: string; label: string }[] = [
  { id: "center_hold", testKey: "center", label: "中央固定" },
  { id: "left_to_right", testKey: "l2r", label: "左→右スイープ" },
  { id: "right_to_left", testKey: "r2l", label: "右→左スイープ" },
  { id: "lr_sway", testKey: "sway", label: "左右ゆらぎ" },
  { id: "clear", testKey: "clear", label: "クリア" },
] as const;

function formatPitchReadout(semitones: number, enabled: boolean): string {
  const safe = Number(clampFinite(semitones, -12, 12, 0).toFixed(1));
  if (!enabled || Math.abs(safe) < 1e-4) {
    return "原音 0.0 半音";
  }
  const sign = safe > 0 ? "+" : "";
  return `${sign}${safe.toFixed(1)} 半音`;
}

function formatPanLabel(pan: number): string {
  const pct = Math.round(clampFinite(pan, -1, 1, 0) * 100);
  if (Math.abs(pct) <= 1) return "中央 0%";
  return pct < 0 ? `左 ${Math.abs(pct)}%` : `右 ${pct}%`;
}

function formatTimeSec(timeMs: number): string {
  return `${(Math.max(0, timeMs) / 1000).toFixed(2)}s`;
}

function panValueToSvgY(pan: number): number {
  // -1 (左) at top, 0 (中央) in middle, +1 (右) at bottom
  const plotHeight = PAN_SVG_HEIGHT - PAN_PAD_TOP - PAN_PAD_BOTTOM;
  const norm = (clampFinite(pan, -1, 1, 0) + 1) / 2;
  return PAN_PAD_TOP + norm * plotHeight;
}

function timeMsToSvgX(timeMs: number, safeDurationMs: number): number {
  const plotWidth = PAN_SVG_WIDTH - PAN_PAD_LEFT - PAN_PAD_RIGHT;
  const norm = clampFinite(timeMs / Math.max(1, safeDurationMs), 0, 1, 0);
  return PAN_PAD_LEFT + norm * plotWidth;
}

function normalizePanPointsList(
  points: readonly AutomationKeyframe[],
  safeDurationMs: number,
): AutomationKeyframe[] {
  const sorted = points
    .filter((pt) => Number.isFinite(pt.timeMs) && Number.isFinite(pt.value))
    .map((pt) => ({
      timeMs: Math.max(0, Math.min(safeDurationMs, Math.round(pt.timeMs))),
      value: Number(clampFinite(pt.value, -1, 1, 0).toFixed(3)),
      easing: normalizeAudioPanEasing(pt.easing),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  const deduped: AutomationKeyframe[] = [];
  for (const pt of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === pt.timeMs) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  return deduped;
}

interface CompactRangeRowProps {
  label: string;
  valueText: string;
  value: number;
  min: number;
  max: number;
  step: number;
  testId: string;
  disabled: boolean;
  onChange: (next: number) => void;
  onCommit: (next: number) => void;
}

function CompactRangeRow({
  label,
  valueText,
  value,
  min,
  max,
  step,
  testId,
  disabled,
  onChange,
  onCommit,
}: CompactRangeRowProps) {
  return (
    <label className="block space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[9.5px]">
        <span className="whitespace-nowrap text-[var(--text-secondary)]">{label}</span>
        <span className="whitespace-nowrap font-timecode text-[9.5px] font-medium text-[var(--text-primary)]">
          {valueText}
        </span>
      </div>
      <input
        type="range"
        data-testid={testId}
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        onPointerUp={(e) => onCommit(Number(e.currentTarget.value))}
        onKeyUp={(e) => onCommit(Number(e.currentTarget.value))}
        className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-50"
      />
    </label>
  );
}

export function AudioSpatialPitchPanel({
  chain,
  durationMs,
  disabled = false,
  defaultOpen = false,
  onChangeChain,
  className = "",
}: AudioSpatialPitchPanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const panSvgRef = useRef<SVGSVGElement | null>(null);

  const safeDurationMs = Math.max(
    1_000,
    Math.round(Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10_000),
  );

  const reverb = chain.spatial.reverb;
  const activeReverbPreset = resolveBackendReverbPreset(reverb);
  const activeReverbPresetLabel =
    BACKEND_REVERB_PRESETS.find((item) => item.id === activeReverbPreset)?.labelJa ?? "ルーム";

  const echo = chain.spatial.delay;
  const effectivePitchSemitones = Number(
    clampFinite(
      chain.pitchTime.pitchSemitones + chain.pitchTime.pitchCents / 100,
      -12,
      12,
      0,
    ).toFixed(1),
  );
  const pitchActive = chain.pitchTime.enabled && Math.abs(effectivePitchSemitones) > 1e-4;

  const panEnabled = chain.panAutomation.enabled;
  const panPoints = useMemo(() => {
    const normalized = normalizePanPointsList(chain.panAutomation.points, safeDurationMs);
    if (normalized.length > 0) return normalized;
    return [
      { timeMs: 0, value: 0, easing: "linear" as const },
      { timeMs: safeDurationMs, value: 0, easing: "linear" as const },
    ];
  }, [chain.panAutomation.points, safeDurationMs]);

  const { panCurvePath, panFillPath } = useMemo(() => {
    const sampleCount = 48;
    const centerY = panValueToSvgY(0);
    const coords: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= sampleCount; i += 1) {
      const tMs = (i / sampleCount) * safeDurationMs;
      const panVal = panEnabled ? evaluatePanAutomationAt(panPoints, tMs) : 0;
      coords.push({
        x: timeMsToSvgX(tMs, safeDurationMs),
        y: panValueToSvgY(panVal),
      });
    }
    const stroke = coords
      .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");
    const firstX = coords[0]?.x ?? PAN_PAD_LEFT;
    const lastX = coords[coords.length - 1]?.x ?? PAN_SVG_WIDTH - PAN_PAD_RIGHT;
    const fill = `${stroke} L${lastX.toFixed(1)},${centerY.toFixed(1)} L${firstX.toFixed(1)},${centerY.toFixed(1)} Z`;
    return { panCurvePath: stroke, panFillPath: fill };
  }, [panEnabled, panPoints, safeDurationMs]);

  const commitPanPoints = (
    nextPoints: readonly AutomationKeyframe[],
    nextEnabled: boolean,
    immediate: boolean,
  ) => {
    const normalized = normalizePanPointsList(nextPoints, safeDurationMs);
    onChangeChain(
      {
        ...chain,
        activePresetId: null,
        panAutomation: {
          enabled: nextEnabled && normalized.length > 0,
          points:
            normalized.length > 0
              ? normalized
              : [
                  { timeMs: 0, value: 0, easing: "linear" },
                  { timeMs: safeDurationMs, value: 0, easing: "linear" },
                ],
        },
      },
      { immediate },
    );
  };

  const handleApplyPanPreset = (presetId: PanSweepPresetId) => {
    const nextLane = buildPanSweepAutomationLane(presetId, safeDurationMs);
    onChangeChain(
      {
        ...chain,
        activePresetId: null,
        panAutomation: nextLane,
      },
      { immediate: true },
    );
  };

  const handleAddPanPoint = () => {
    const existing = panEnabled ? panPoints : [];
    const basePoints: AutomationKeyframe[] =
      existing.length > 0
        ? existing
        : [
            { timeMs: 0, value: 0, easing: "smooth" },
            { timeMs: safeDurationMs, value: 0, easing: "smooth" },
          ];
    // Find largest time gap to place the new point cleanly
    let bestTimeMs = Math.round(safeDurationMs * 0.5);
    let bestSpan = -1;
    for (let i = 0; i < basePoints.length - 1; i += 1) {
      const span = basePoints[i + 1].timeMs - basePoints[i].timeMs;
      if (span > bestSpan) {
        bestSpan = span;
        bestTimeMs = Math.round((basePoints[i].timeMs + basePoints[i + 1].timeMs) / 2);
      }
    }
    const interpolatedPan = Number(evaluatePanAutomationAt(basePoints, bestTimeMs).toFixed(2));
    commitPanPoints(
      [...basePoints, { timeMs: bestTimeMs, value: interpolatedPan, easing: "smooth" }],
      true,
      true,
    );
  };

  const handlePanSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || !panSvgRef.current) return;
    const rect = panSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * PAN_SVG_WIDTH;
    const svgY = ((e.clientY - rect.top) / rect.height) * PAN_SVG_HEIGHT;
    const plotWidth = PAN_SVG_WIDTH - PAN_PAD_LEFT - PAN_PAD_RIGHT;
    const plotHeight = PAN_SVG_HEIGHT - PAN_PAD_TOP - PAN_PAD_BOTTOM;
    const timeRatio = clampFinite((svgX - PAN_PAD_LEFT) / plotWidth, 0, 1, 0.5);
    const panRatio = clampFinite((svgY - PAN_PAD_TOP) / plotHeight, 0, 1, 0.5);
    const nextTimeMs = Math.round(timeRatio * safeDurationMs);
    const nextPan = Number((panRatio * 2 - 1).toFixed(2));

    const seedPoints = panEnabled
      ? panPoints
      : [
          { timeMs: 0, value: 0, easing: "smooth" as const },
          { timeMs: safeDurationMs, value: 0, easing: "smooth" as const },
        ];
    commitPanPoints(
      [...seedPoints, { timeMs: nextTimeMs, value: nextPan, easing: "smooth" }],
      true,
      true,
    );
  };

  const handleUpdatePanPoint = (
    index: number,
    patch: Partial<Pick<AutomationKeyframe, "timeMs" | "value" | "easing">>,
    immediate: boolean,
  ) => {
    const next = panPoints.map((pt, idx) =>
      idx === index
        ? {
            ...pt,
            ...patch,
          }
        : pt,
    );
    commitPanPoints(next, true, immediate);
  };

  const handleRemovePanPoint = (index: number) => {
    if (panPoints.length <= 1) {
      handleApplyPanPreset("clear");
      return;
    }
    const remaining = panPoints.filter((_, idx) => idx !== index);
    commitPanPoints(remaining, true, true);
  };

  const hasAnyActive = reverb.enabled || echo.enabled || pitchActive || panEnabled;

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      data-testid="audio-spatial-pitch-panel"
      data-panel-open={isOpen ? "true" : "false"}
      data-reverb-enabled={reverb.enabled ? "true" : "false"}
      data-reverb-preset={activeReverbPreset}
      data-echo-enabled={echo.enabled ? "true" : "false"}
      data-echo-pingpong={echo.pingPong ? "true" : "false"}
      data-pitch-semitones={effectivePitchSemitones}
      data-pan-enabled={panEnabled ? "true" : "false"}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      <summary
        data-testid="audio-spatial-pitch-summary"
        className="flex cursor-pointer list-none items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-1.5 select-none hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-purple-fg)]" />
          <span className="whitespace-nowrap text-[10px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            空間リバーブ・エコー・音程・左右定位
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1 overflow-hidden">
          {reverb.enabled && (
            <span
              data-testid="spatial-summary-reverb-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-[1px] text-[9px] font-medium text-[var(--tone-purple-fg)]"
            >
              残響: {activeReverbPresetLabel}
            </span>
          )}
          {echo.enabled && (
            <span
              data-testid="spatial-summary-echo-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-[1px] text-[9px] font-medium text-[var(--tone-cyan-fg)]"
            >
              エコー{echo.pingPong ? "・ピンポン" : ""} {Math.round(echo.delayMs)}ms
            </span>
          )}
          {pitchActive && (
            <span
              data-testid="spatial-summary-pitch-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-[1px] text-[9px] font-medium text-[var(--tone-amber-fg)]"
            >
              音程{" "}
              {effectivePitchSemitones > 0
                ? `+${effectivePitchSemitones}`
                : effectivePitchSemitones}
              半音
            </span>
          )}
          {panEnabled && (
            <span
              data-testid="spatial-summary-pan-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-[1px] text-[9px] font-medium text-[var(--tone-emerald-fg)]"
            >
              左右定位 {panPoints.length}点
            </span>
          )}
          {!hasAnyActive && (
            <span className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[9px] text-[var(--text-muted)]">
              待機中（作品へ自動同期）
            </span>
          )}
        </div>
      </summary>

      <div
        data-testid="audio-spatial-pitch-body"
        className="grid grid-cols-1 gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 lg:grid-cols-2"
      >
        {/* 1. 空間リバーブ */}
        <section
          data-testid="spatial-reverb-card"
          aria-label="空間リバーブ"
          className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-purple-fg)]" />
              <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                空間リバーブ
              </span>
              <span className="truncate text-[9px] text-[var(--text-muted)]">ステレオ残響</span>
            </div>
            <button
              type="button"
              data-testid="spatial-reverb-toggle"
              aria-label="空間リバーブ有効切替"
              aria-pressed={reverb.enabled}
              disabled={disabled}
              onClick={() =>
                onChangeChain(applyInteractiveReverbEdit(chain, { enabled: !reverb.enabled }), {
                  immediate: true,
                })
              }
              className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[9px] font-semibold ${
                reverb.enabled
                  ? "bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
                  : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
              }`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" />
              <span>{reverb.enabled ? "有効" : "無効"}</span>
            </button>
          </div>

          <fieldset
            aria-label="リバーブ空間プリセット"
            className="m-0 grid grid-cols-4 gap-1 border-0 p-0"
          >
            {BACKEND_REVERB_PRESETS.map((preset) => {
              const active = activeReverbPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`spatial-reverb-preset-${preset.id}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() =>
                    onChangeChain(applyBackendReverbPresetToChain(chain, preset.id), {
                      immediate: true,
                    })
                  }
                  className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] px-1.5 text-[9.5px] font-medium transition-colors ${
                    active && reverb.enabled
                      ? "bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)] ring-1 ring-inset ring-[#a78bfa]"
                      : active
                        ? "border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                        : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {preset.labelJa}
                </button>
              );
            })}
          </fieldset>

          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            <CompactRangeRow
              label="残響ミックス"
              valueText={`${Math.round(reverb.wetMix * 100)}%`}
              value={Math.round(reverb.wetMix * 100)}
              min={0}
              max={100}
              step={1}
              testId="spatial-reverb-wet-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { wetMix: next / 100 }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { wetMix: next / 100 }), {
                  immediate: true,
                })
              }
            />
            <CompactRangeRow
              label="残響時間 (秒)"
              valueText={`${reverb.decaySec.toFixed(1)} 秒`}
              value={Number(clampFinite(reverb.decaySec, 0.1, 6.0, 1.2).toFixed(1))}
              min={0.1}
              max={6.0}
              step={0.1}
              testId="spatial-reverb-decay-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { decaySec: next }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { decaySec: next }), {
                  immediate: true,
                })
              }
            />
            <CompactRangeRow
              label="高域減衰"
              valueText={`${Math.round(reverb.damping * 100)}%`}
              value={Math.round(reverb.damping * 100)}
              min={0}
              max={100}
              step={1}
              testId="spatial-reverb-damping-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { damping: next / 100 }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { damping: next / 100 }), {
                  immediate: true,
                })
              }
            />
            <CompactRangeRow
              label="プリディレイ (ms)"
              valueText={`${Math.round(clampFinite(reverb.preDelayMs, 0, 120, 12))} ms`}
              value={Math.round(clampFinite(reverb.preDelayMs, 0, 120, 12))}
              min={0}
              max={120}
              step={1}
              testId="spatial-reverb-predelay-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { preDelayMs: next }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveReverbEdit(chain, { preDelayMs: next }), {
                  immediate: true,
                })
              }
            />
          </div>
        </section>

        {/* 2. ステレオエコー */}
        <section
          data-testid="spatial-echo-card"
          aria-label="ステレオエコー"
          className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Radio className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
              <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                ステレオエコー
              </span>
              <span className="truncate text-[9px] text-[var(--text-muted)]">反響・ピンポン</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="spatial-echo-pingpong-toggle"
                aria-label="ピンポン反響切替"
                aria-pressed={echo.pingPong}
                disabled={disabled}
                onClick={() =>
                  onChangeChain(applyInteractiveEchoEdit(chain, { pingPong: !echo.pingPong }), {
                    immediate: true,
                  })
                }
                className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[9px] font-semibold ${
                  echo.pingPong
                    ? "bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)] ring-1 ring-inset ring-[#38bdf8]/60"
                    : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <span>ピンポン反響: {echo.pingPong ? "有効" : "無効"}</span>
              </button>
              <button
                type="button"
                data-testid="spatial-echo-toggle"
                aria-label="ステレオエコー有効切替"
                aria-pressed={echo.enabled}
                disabled={disabled}
                onClick={() =>
                  onChangeChain(applyInteractiveEchoEdit(chain, { enabled: !echo.enabled }), {
                    immediate: true,
                  })
                }
                className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[9px] font-semibold ${
                  echo.enabled
                    ? "bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
                    : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                }`}
              >
                <Power className="h-2.5 w-2.5 shrink-0" />
                <span>{echo.enabled ? "有効" : "無効"}</span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <CompactRangeRow
              label="遅延時間 (ms)"
              valueText={`${Math.round(clampFinite(echo.delayMs, 40, 1_500, 250))} ms`}
              value={Math.round(clampFinite(echo.delayMs, 40, 1_500, 250))}
              min={40}
              max={1_500}
              step={5}
              testId="spatial-echo-delay-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveEchoEdit(chain, { delayMs: next }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveEchoEdit(chain, { delayMs: next }), {
                  immediate: true,
                })
              }
            />
            <CompactRangeRow
              label="繰り返し量"
              valueText={`${Math.round(clampFinite(echo.feedback, 0, 0.85, 0.35) * 100)}%`}
              value={Math.round(clampFinite(echo.feedback, 0, 0.85, 0.35) * 100)}
              min={0}
              max={85}
              step={1}
              testId="spatial-echo-feedback-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveEchoEdit(chain, { feedback: next / 100 }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveEchoEdit(chain, { feedback: next / 100 }), {
                  immediate: true,
                })
              }
            />
            <CompactRangeRow
              label="エコー音量"
              valueText={`${Math.round(clampFinite(echo.wetMix, 0, 1, 0.3) * 100)}%`}
              value={Math.round(clampFinite(echo.wetMix, 0, 1, 0.3) * 100)}
              min={0}
              max={100}
              step={1}
              testId="spatial-echo-wet-slider"
              disabled={disabled}
              onChange={(next) =>
                onChangeChain(applyInteractiveEchoEdit(chain, { wetMix: next / 100 }), {
                  immediate: false,
                })
              }
              onCommit={(next) =>
                onChangeChain(applyInteractiveEchoEdit(chain, { wetMix: next / 100 }), {
                  immediate: true,
                })
              }
            />
          </div>
        </section>

        {/* 3. 音程調整（尺維持） */}
        <section
          data-testid="spatial-pitch-card"
          aria-label="音程調整（尺維持）"
          className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Music className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
              <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                音程調整（尺維持）
              </span>
            </div>
            <span
              data-testid="spatial-pitch-readout"
              className={`whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] font-timecode text-[9.5px] font-semibold ${
                pitchActive
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-subbar)] text-[var(--text-muted)]"
              }`}
            >
              {formatPitchReadout(effectivePitchSemitones, chain.pitchTime.enabled)}
            </span>
          </div>

          <CompactRangeRow
            label="音程 (半音)"
            valueText={`${effectivePitchSemitones > 0 ? "+" : ""}${effectivePitchSemitones.toFixed(1)} 半音`}
            value={effectivePitchSemitones}
            min={-12}
            max={12}
            step={0.5}
            testId="spatial-pitch-slider"
            disabled={disabled}
            onChange={(next) =>
              onChangeChain(applyInteractivePitchEdit(chain, next), { immediate: false })
            }
            onCommit={(next) =>
              onChangeChain(applyInteractivePitchEdit(chain, next), { immediate: true })
            }
          />

          <fieldset
            aria-label="音程クイック切替"
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
          >
            {PITCH_QUICK_CHIPS.map((chip) => {
              const isSelected =
                chip.semitones === 0
                  ? !pitchActive
                  : pitchActive && Math.abs(effectivePitchSemitones - chip.semitones) < 0.05;
              return (
                <button
                  key={chip.id}
                  type="button"
                  data-testid={`spatial-pitch-chip-${chip.id}`}
                  aria-pressed={isSelected}
                  disabled={disabled}
                  onClick={() =>
                    onChangeChain(applyInteractivePitchEdit(chain, chip.semitones), {
                      immediate: true,
                    })
                  }
                  className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] px-2 text-[9.5px] font-medium transition-colors ${
                    isSelected
                      ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] ring-1 ring-inset ring-[#f59e0b]/70"
                      : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </fieldset>
        </section>

        {/* 4. 左右定位（パン）オートメーション */}
        <section
          data-testid="spatial-pan-card"
          aria-label="左右定位（パン）オートメーション"
          className="flex min-w-0 flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Compass className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
              <span className="whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                左右定位（パン）オートメーション
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <span
                data-testid="spatial-pan-point-count"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[9px] text-[var(--text-secondary)]"
              >
                {panEnabled ? `${panPoints.length}点` : "固定"}
              </span>
              <button
                type="button"
                data-testid="spatial-pan-toggle"
                aria-label="左右定位オートメーション有効切替"
                aria-pressed={panEnabled}
                disabled={disabled}
                onClick={() => commitPanPoints(panPoints, !panEnabled, true)}
                className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[9px] font-semibold ${
                  panEnabled
                    ? "bg-[var(--accent-focus)]/20 text-[var(--accent-focus)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
                    : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                }`}
              >
                <Power className="h-2.5 w-2.5 shrink-0" />
                <span>{panEnabled ? "有効" : "無効"}</span>
              </button>
            </div>
          </div>

          {/* Interactive Mini L-C-R Pan Curve SVG */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1">
            <svg
              ref={panSvgRef}
              data-testid="spatial-pan-svg"
              data-pan-enabled={panEnabled ? "true" : "false"}
              data-pan-point-count={panEnabled ? panPoints.length : 0}
              viewBox={`0 0 ${PAN_SVG_WIDTH} ${PAN_SVG_HEIGHT}`}
              role="img"
              aria-label="左右定位パンカーブプレビュー（クリックで変化点追加）"
              onPointerDown={handlePanSvgPointerDown}
              className="block h-[92px] w-full cursor-crosshair select-none"
            >
              <rect
                x={PAN_PAD_LEFT}
                y={PAN_PAD_TOP}
                width={PAN_SVG_WIDTH - PAN_PAD_LEFT - PAN_PAD_RIGHT}
                height={PAN_SVG_HEIGHT - PAN_PAD_TOP - PAN_PAD_BOTTOM}
                fill="#13161b"
                stroke="#262b34"
                strokeWidth="1"
              />
              {/* L / C / R horizontal reference lines */}
              {[
                { pan: -1, label: "-100% 左" },
                { pan: 0, label: "中央" },
                { pan: 1, label: "+100% 右" },
              ].map((tick) => {
                const y = panValueToSvgY(tick.pan);
                return (
                  <g key={tick.label}>
                    <line
                      x1={PAN_PAD_LEFT}
                      y1={y}
                      x2={PAN_SVG_WIDTH - PAN_PAD_RIGHT}
                      y2={y}
                      stroke={tick.pan === 0 ? "#475569" : "#222730"}
                      strokeWidth={tick.pan === 0 ? "1" : "0.75"}
                      strokeDasharray={tick.pan === 0 ? "3 3" : undefined}
                    />
                    <text
                      x={PAN_PAD_LEFT - 4}
                      y={y + 3}
                      textAnchor="end"
                      fill={tick.pan === 0 ? "#94a3b8" : "#64748b"}
                      fontSize="7.5"
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      {tick.label}
                    </text>
                  </g>
                );
              })}

              {/* Shaded area & curve */}
              {panEnabled && <path d={panFillPath} fill="#3fb97a" fillOpacity="0.16" />}
              <path
                data-testid="spatial-pan-curve-path"
                d={panCurvePath}
                fill="none"
                stroke={panEnabled ? "#3fb97a" : "#64748b"}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={panEnabled ? undefined : "4 3"}
              />

              {/* Pan keyframe dots */}
              {panEnabled &&
                panPoints.map((pt, idx) => (
                  <circle
                    key={`pan-dot-${pt.timeMs}`}
                    data-testid={`spatial-pan-svg-point-${idx}`}
                    data-offset-ms={pt.timeMs}
                    data-pan-value={pt.value}
                    cx={timeMsToSvgX(pt.timeMs, safeDurationMs)}
                    cy={panValueToSvgY(pt.value)}
                    r="3.8"
                    fill="#0d1117"
                    stroke="#4ade80"
                    strokeWidth="1.8"
                  />
                ))}

              <text
                x={PAN_PAD_LEFT}
                y={PAN_SVG_HEIGHT - 4}
                textAnchor="start"
                fill="#64748b"
                fontSize="7.5"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                0.0s
              </text>
              <text
                x={PAN_SVG_WIDTH - PAN_PAD_RIGHT}
                y={PAN_SVG_HEIGHT - 4}
                textAnchor="end"
                fill="#64748b"
                fontSize="7.5"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {(safeDurationMs / 1000).toFixed(1)}s
              </text>
            </svg>
          </div>

          {/* Quick Pan Sweep Presets */}
          <fieldset
            aria-label="左右定位スイーププリセット"
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
          >
            {PAN_SWEEP_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-testid={`spatial-pan-preset-${preset.testKey}`}
                disabled={disabled}
                onClick={() => handleApplyPanPreset(preset.id)}
                className="h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[9px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              data-testid="spatial-pan-add-point"
              disabled={disabled}
              onClick={handleAddPanPoint}
              className="ml-auto flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[9px] font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-strong)]"
            >
              <Plus className="h-2.5 w-2.5 shrink-0" />
              <span>変化点を追加</span>
            </button>
          </fieldset>

          {/* Keyframe Editor Rows */}
          {panEnabled && (
            <div
              data-testid="spatial-pan-keyframe-list"
              className="max-h-[104px] space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] pt-1.5"
            >
              {panPoints.map((pt, idx) => (
                <div
                  key={`pan-kf-row-${pt.timeMs}`}
                  data-testid={`spatial-pan-kf-row-${idx}`}
                  className="flex items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-[9px]"
                >
                  <span className="w-[38px] shrink-0 whitespace-nowrap font-timecode text-[var(--text-muted)]">
                    {formatTimeSec(pt.timeMs)}
                  </span>
                  <input
                    type="range"
                    data-testid={`spatial-pan-kf-slider-${idx}`}
                    aria-label={`変化点 ${idx + 1} の左右定位`}
                    min={-100}
                    max={100}
                    step={5}
                    value={Math.round(pt.value * 100)}
                    disabled={disabled}
                    onChange={(e) =>
                      handleUpdatePanPoint(
                        idx,
                        { value: Number(e.currentTarget.value) / 100 },
                        false,
                      )
                    }
                    onPointerUp={(e) =>
                      handleUpdatePanPoint(
                        idx,
                        { value: Number(e.currentTarget.value) / 100 },
                        true,
                      )
                    }
                    className="h-1 flex-1 cursor-pointer accent-[#3fb97a]"
                  />
                  <span className="w-[46px] shrink-0 whitespace-nowrap text-right font-timecode text-[var(--text-primary)]">
                    {formatPanLabel(pt.value)}
                  </span>
                  <select
                    data-testid={`spatial-pan-kf-easing-${idx}`}
                    aria-label={`変化点 ${idx + 1} の補間カーブ`}
                    value={normalizeAudioPanEasing(pt.easing)}
                    disabled={disabled}
                    onChange={(e) =>
                      handleUpdatePanPoint(
                        idx,
                        {
                          easing: normalizeAudioPanEasing(e.currentTarget.value) as AudioPanEasing,
                        },
                        true,
                      )
                    }
                    className="h-[18px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[8.5px] text-[var(--text-secondary)]"
                  >
                    {AUDIO_PAN_EASING_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.labelJa}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid={`spatial-pan-kf-remove-${idx}`}
                    aria-label={`変化点 ${idx + 1} を削除`}
                    disabled={disabled}
                    onClick={() => handleRemovePanPoint(idx)}
                    className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:border-[#7a2e2e] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </details>
  );
}
