import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Compass,
  Grid2x2,
  SlidersHorizontal,
} from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useMemo, useRef, useState } from "react";
import {
  isImeComposingStudioKey,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import {
  analyzeVideoScopes,
  buildHistogramSvgPath,
  buildVectorscopeTraceLayers,
  buildWaveformEnvelopePaths,
  buildWaveformTraceLayers,
  clampNumber,
  generateGradedSampleFrame,
  IRE_GRID_TICKS,
  type LumaWaveformData,
  type ParadeDominantCast,
  type RgbParadeData,
  SAFE_HIGH_IRE,
  SAFE_LOW_IRE,
  type ScopeColorGradeParams,
  type ScopeHistogramData,
  type ScopePlotRect,
  type ScopeRgbaFrame,
  VECTORSCOPE_SKIN_TONE_ANGLE_DEG,
  type VectorscopeData,
  type VideoScopeAnalysis,
} from "./scopeMath";

export type VideoScopeMode = "quad" | "waveform" | "parade" | "vectorscope";

export interface VideoScopesPanelProps {
  /** 直接渡す RGBA フレーム。未指定時は colorGrade からリアルタイム合成フレームを生成する */
  frame?: ScopeRgbaFrame | null;
  /** 現在の色補正パラメータ（露出・彩度・色温度など） */
  colorGrade?: ScopeColorGradeParams;
  /** 既に解析済みのスコープデータを受け取る場合 */
  analysis?: VideoScopeAnalysis | null;
  /** 初期表示モード（既定: "quad" = 4-Up 並置） */
  initialMode?: VideoScopeMode;
  /** 外部制御用の表示モード */
  mode?: VideoScopeMode;
  onModeChange?: (mode: VideoScopeMode) => void;
  /** 初期ゲイン倍率（輝度強調: 0.5〜3.0、既定 1.5） */
  initialGain?: number;
  /** スコープ対象ラベル（例: "Rec.709 / Photo Canvas"） */
  targetLabel?: string;
  /** 肌色 I-Line 基準線表示の初期値（既定 true） */
  initialShowSkinToneLine?: boolean;
  /** 安全域ガイド線（10 / 90 IRE）表示の初期値（既定 true） */
  initialShowSafeGuides?: boolean;
  /** コンパクト表示モード */
  compact?: boolean;
}

export const VIDEO_SCOPE_MODE_OPTIONS: readonly {
  id: VideoScopeMode;
  label: string;
  shortLabel: string;
}[] = [
  { id: "quad", label: "4-Up 並置", shortLabel: "4-Up" },
  { id: "waveform", label: "Waveform", shortLabel: "WFM" },
  { id: "parade", label: "RGB Parade", shortLabel: "Parade" },
  { id: "vectorscope", label: "Vectorscope", shortLabel: "Vec" },
];

const CAST_LABELS: Record<ParadeDominantCast, string> = {
  neutral: "中立",
  red: "赤寄り",
  green: "緑寄り",
  blue: "青寄り",
  yellow: "黄寄り",
  cyan: "シアン寄り",
  magenta: "マゼンタ寄り",
};

function ireToY(ire: number, plot: ScopePlotRect): number {
  return plot.y + plot.height - (clampNumber(ire, 0, 100) / 100) * plot.height;
}

function formatPct(ratio: number): string {
  return `${(clampNumber(ratio, 0, 1) * 100).toFixed(1)}%`;
}

function renderModeIcon(mode: VideoScopeMode) {
  switch (mode) {
    case "quad":
      return <Grid2x2 className="h-3 w-3" strokeWidth={1.75} />;
    case "waveform":
      return <Activity className="h-3 w-3" strokeWidth={1.75} />;
    case "parade":
      return <BarChart3 className="h-3 w-3" strokeWidth={1.75} />;
    case "vectorscope":
      return <Compass className="h-3 w-3" strokeWidth={1.75} />;
  }
}

interface WaveformSvgProps {
  waveform: LumaWaveformData;
  gain: number;
  showSafeGuides: boolean;
  expanded: boolean;
}

function LumaWaveformSvg({ waveform, gain, showSafeGuides, expanded }: WaveformSvgProps) {
  const svgWidth = expanded ? 520 : 280;
  const svgHeight = expanded ? 220 : 148;
  const plot = useMemo<ScopePlotRect>(
    () => ({
      x: 30,
      y: 12,
      width: svgWidth - 40,
      height: svgHeight - 24,
    }),
    [svgWidth, svgHeight],
  );

  const traceLayers = useMemo(
    () => buildWaveformTraceLayers(waveform.density, waveform.columns, waveform.rows, plot, gain),
    [waveform.density, waveform.columns, waveform.rows, plot, gain],
  );
  const envelope = useMemo(
    () => buildWaveformEnvelopePaths(waveform.columnStats, plot),
    [waveform.columnStats, plot],
  );

  const safeHighY = ireToY(SAFE_HIGH_IRE, plot);
  const safeLowY = ireToY(SAFE_LOW_IRE, plot);

  return (
    <div
      data-testid="scope-card-waveform"
      className="flex flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--tone-emerald-fg)]">
          LUMA WAVEFORM
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-muted)]">
          Avg {waveform.avgIre.toFixed(1)} / Peak {waveform.maxIre.toFixed(0)} IRE
        </span>
      </div>

      <svg
        role="img"
        aria-label="ルマ波形モニター (Luma Waveform)"
        data-testid="scope-waveform-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[#0b0d10]"
      >
        <title>Luma Waveform (Rec.709 IRE 0-100)</title>

        {/* プロット枠背景 */}
        <rect
          x={plot.x}
          y={plot.y}
          width={plot.width}
          height={plot.height}
          fill="#0c0e12"
          stroke="#232833"
          strokeWidth={1}
        />

        {/* 縦の 4 分割ガイド */}
        {[0.25, 0.5, 0.75].map((ratio) => {
          const gx = plot.x + plot.width * ratio;
          return (
            <line
              key={`wfm-v-${ratio}`}
              x1={gx}
              y1={plot.y}
              x2={gx}
              y2={plot.y + plot.height}
              stroke="#1a1e27"
              strokeWidth={1}
            />
          );
        })}

        {/* 精密 IRE 目盛（0 / 20 / 40 / 60 / 80 / 100） */}
        {IRE_GRID_TICKS.map((ire) => {
          const y = ireToY(ire, plot);
          const isExtreme = ire === 0 || ire === 100;
          return (
            <g key={`wfm-ire-${ire}`} data-ire-tick={ire}>
              <line
                x1={plot.x}
                y1={y}
                x2={plot.x + plot.width}
                y2={y}
                stroke={isExtreme ? "#343b4a" : "#1f2430"}
                strokeWidth={isExtreme ? 1 : 0.8}
              />
              <text
                x={plot.x - 4}
                y={y + 3.5}
                textAnchor="end"
                fill={isExtreme ? "#b0b8c5" : "#8b95a5"}
                fontSize={10}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {ire}
              </text>
            </g>
          );
        })}

        {/* 安全域ガイド線（10 IRE / 90 IRE） */}
        {showSafeGuides && (
          <g data-testid="waveform-safe-guides">
            <line
              x1={plot.x}
              y1={safeHighY}
              x2={plot.x + plot.width}
              y2={safeHighY}
              stroke="#d9a441"
              strokeOpacity={0.55}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
            <line
              x1={plot.x}
              y1={safeLowY}
              x2={plot.x + plot.width}
              y2={safeLowY}
              stroke="#4b8df8"
              strokeOpacity={0.55}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
            <text
              x={plot.x + plot.width - 3}
              y={safeHighY - 3}
              textAnchor="end"
              fill="#eab308"
              fillOpacity={1}
              fontSize={10}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              SAFE 90
            </text>
            <text
              x={plot.x + plot.width - 3}
              y={safeLowY - 3}
              textAnchor="end"
              fill="#6ba2fa"
              fillOpacity={1}
              fontSize={10}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              SAFE 10
            </text>
          </g>
        )}

        {/* エンベロープ帯（min-max レンジ） */}
        {envelope.bandPath && (
          <path d={envelope.bandPath} fill="#38d996" fillOpacity={0.11} stroke="none" />
        )}

        {/* 4 階調リン光トレース層 */}
        {traceLayers.map((layer) => (
          <path
            key={layer.id}
            d={layer.path}
            stroke={layer.id === "tier-3" ? "#d5ffec" : "#4ee2a8"}
            strokeOpacity={layer.opacity}
            strokeWidth={expanded ? 2.1 : 1.7}
            strokeLinecap="square"
            fill="none"
          />
        ))}

        {/* 平均ルマ軌跡 */}
        {envelope.meanPath && (
          <path
            d={envelope.meanPath}
            stroke="#c8ffe7"
            strokeOpacity={0.42}
            strokeWidth={1}
            fill="none"
          />
        )}
      </svg>
    </div>
  );
}

interface ParadeSvgProps {
  parade: RgbParadeData;
  gain: number;
  showSafeGuides: boolean;
  expanded: boolean;
}

function RgbParadeSvg({ parade, gain, showSafeGuides, expanded }: ParadeSvgProps) {
  const svgWidth = expanded ? 520 : 280;
  const svgHeight = expanded ? 220 : 148;
  const padLeft = 30;
  const padRight = 10;
  const padTop = 12;
  const padBottom = 18;
  const gap = 6;
  const totalPlotW = svgWidth - padLeft - padRight;
  const channelW = (totalPlotW - gap * 2) / 3;
  const plotH = svgHeight - padTop - padBottom;

  const fullRect: ScopePlotRect = { x: padLeft, y: padTop, width: totalPlotW, height: plotH };
  const safeHighY = ireToY(SAFE_HIGH_IRE, fullRect);
  const safeLowY = ireToY(SAFE_LOW_IRE, fullRect);

  const channelTraces = useMemo(() => {
    const channelConfigs = [
      {
        key: "r" as const,
        label: "R",
        data: parade.r,
        stroke: "#ef5a5a",
        peakStroke: "#ffc2c2",
        fill: "#ef5a5a",
        x: padLeft,
      },
      {
        key: "g" as const,
        label: "G",
        data: parade.g,
        stroke: "#4cd680",
        peakStroke: "#c7ffd9",
        fill: "#4cd680",
        x: padLeft + channelW + gap,
      },
      {
        key: "b" as const,
        label: "B",
        data: parade.b,
        stroke: "#5794ff",
        peakStroke: "#c7dcff",
        fill: "#5794ff",
        x: padLeft + (channelW + gap) * 2,
      },
    ];
    return channelConfigs.map((cfg) => {
      const rect: ScopePlotRect = { x: cfg.x, y: padTop, width: channelW, height: plotH };
      return {
        ...cfg,
        rect,
        layers: buildWaveformTraceLayers(
          cfg.data.density,
          cfg.data.columns,
          cfg.data.rows,
          rect,
          gain,
        ),
        envelope: buildWaveformEnvelopePaths(cfg.data.columnStats, rect),
      };
    });
  }, [parade.r, parade.g, parade.b, channelW, plotH, gain]);

  return (
    <div
      data-testid="scope-card-parade"
      className="flex flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--text-primary)]">
          RGB PARADE
        </span>
        <span className="font-timecode flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[var(--text-primary)]">
          <span className="inline-flex items-center gap-0.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--status-danger)]" />R{" "}
            {parade.r.avgIre.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-0.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />G{" "}
            {parade.g.avgIre.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-0.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]" />B{" "}
            {parade.b.avgIre.toFixed(1)}
          </span>
          <span className="text-[var(--text-muted)]">({CAST_LABELS[parade.dominantCast]})</span>
        </span>
      </div>

      <svg
        role="img"
        aria-label="RGB パレード (RGB Parade)"
        data-testid="scope-parade-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[#0b0d10]"
      >
        <title>RGB Parade (Rec.709 R / G / B IRE 0-100)</title>

        {/* 各チャンネル背景スロット */}
        {channelTraces.map((ch) => (
          <g key={`parade-bg-${ch.key}`} data-parade-channel={ch.key}>
            <rect
              x={ch.rect.x}
              y={ch.rect.y}
              width={ch.rect.width}
              height={ch.rect.height}
              fill="#0c0e12"
              stroke="#232833"
              strokeWidth={1}
            />
            <text
              x={ch.rect.x + ch.rect.width * 0.5}
              y={svgHeight - 4}
              textAnchor="middle"
              fill={ch.stroke}
              fontSize={10}
              fontWeight={600}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              {ch.label} {ch.data.avgIre.toFixed(0)}
            </text>
          </g>
        ))}

        {/* 精密 IRE 目盛（0 / 20 / 40 / 60 / 80 / 100） */}
        {IRE_GRID_TICKS.map((ire) => {
          const y = ireToY(ire, fullRect);
          const isExtreme = ire === 0 || ire === 100;
          return (
            <g key={`parade-ire-${ire}`} data-ire-tick={ire}>
              <line
                x1={padLeft}
                y1={y}
                x2={padLeft + totalPlotW}
                y2={y}
                stroke={isExtreme ? "#343b4a" : "#1f2430"}
                strokeWidth={isExtreme ? 1 : 0.8}
              />
              <text
                x={padLeft - 4}
                y={y + 3.5}
                textAnchor="end"
                fill={isExtreme ? "#b0b8c5" : "#8b95a5"}
                fontSize={10}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {ire}
              </text>
            </g>
          );
        })}

        {/* 安全域ガイド線（10 / 90 IRE） */}
        {showSafeGuides && (
          <g data-testid="parade-safe-guides">
            <line
              x1={padLeft}
              y1={safeHighY}
              x2={padLeft + totalPlotW}
              y2={safeHighY}
              stroke="#d9a441"
              strokeOpacity={0.5}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
            <line
              x1={padLeft}
              y1={safeLowY}
              x2={padLeft + totalPlotW}
              y2={safeLowY}
              stroke="#4b8df8"
              strokeOpacity={0.5}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
          </g>
        )}

        {/* 各チャンネルのエンベロープ & 4 階調リン光トレース */}
        {channelTraces.map((ch) => (
          <g key={`parade-trace-${ch.key}`}>
            {ch.envelope.bandPath && (
              <path d={ch.envelope.bandPath} fill={ch.fill} fillOpacity={0.12} stroke="none" />
            )}
            {ch.layers.map((layer) => (
              <path
                key={`${ch.key}-${layer.id}`}
                d={layer.path}
                stroke={layer.id === "tier-3" ? ch.peakStroke : ch.stroke}
                strokeOpacity={layer.opacity}
                strokeWidth={expanded ? 1.9 : 1.5}
                strokeLinecap="square"
                fill="none"
              />
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
}

interface VectorscopeSvgProps {
  vectorscope: VectorscopeData;
  gain: number;
  showSkinToneLine: boolean;
  expanded: boolean;
}

function VectorscopeSvg({ vectorscope, gain, showSkinToneLine, expanded }: VectorscopeSvgProps) {
  const svgWidth = expanded ? 360 : 280;
  const svgHeight = expanded ? 260 : 148;
  const cx = svgWidth * 0.5;
  const cy = svgHeight * 0.5;
  const radius = Math.min(svgWidth, svgHeight) * 0.43;

  const traceLayers = useMemo(
    () => buildVectorscopeTraceLayers(vectorscope, cx, cy, radius, gain),
    [vectorscope, cx, cy, radius, gain],
  );

  const skinRad = (VECTORSCOPE_SKIN_TONE_ANGLE_DEG * Math.PI) / 180;
  const skinEndX = cx + Math.cos(skinRad) * radius;
  const skinEndY = cy - Math.sin(skinRad) * radius;

  const meanNormX = clampNumber(vectorscope.meanCb / 0.62, -1, 1);
  const meanNormY = clampNumber(vectorscope.meanCr / 0.62, -1, 1);
  const centroidX = cx + meanNormX * radius;
  const centroidY = cy - meanNormY * radius;

  const boxSize = expanded ? 12 : 8.5;

  return (
    <div
      data-testid="scope-card-vectorscope"
      className="flex flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--tone-amber-fg)]">
          VECTORSCOPE (Rec.709)
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-muted)]">
          MaxSat {vectorscope.maxSaturation.toFixed(0)}% / I-Line{" "}
          {vectorscope.skinToneAlignment.toFixed(0)}%
        </span>
      </div>

      <svg
        role="img"
        aria-label="肌色基準線付きベクトルスコープ (Vectorscope)"
        data-testid="scope-vectorscope-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[#0b0d10]"
      >
        <title>Vectorscope (Rec.709 75% Targets &amp; 123 deg Skin-Tone I-Line)</title>

        {/* 外円・同心円グリッド（25% / 50% / 75% / 100%） */}
        <circle cx={cx} cy={cy} r={radius} fill="#0c0e12" stroke="#313847" strokeWidth={1.1} />
        {[0.25, 0.5, 0.75].map((ring) => (
          <circle
            key={`vec-ring-${ring}`}
            cx={cx}
            cy={cy}
            r={radius * ring}
            fill="none"
            stroke="#1e232e"
            strokeWidth={0.8}
            strokeDasharray={ring === 0.75 ? "3 2" : undefined}
          />
        ))}

        {/* Cb / Cr 十字軸 */}
        <line
          x1={cx - radius}
          y1={cy}
          x2={cx + radius}
          y2={cy}
          stroke="#232836"
          strokeWidth={0.85}
        />
        <line
          x1={cx}
          y1={cy - radius}
          x2={cx}
          y2={cy + radius}
          stroke="#232836"
          strokeWidth={0.85}
        />

        {/* 肌色基準 I-Line 軸（123°） */}
        {showSkinToneLine && (
          <g
            data-testid="vectorscope-skin-tone-line"
            data-skin-angle={VECTORSCOPE_SKIN_TONE_ANGLE_DEG}
          >
            <line
              x1={cx}
              y1={cy}
              x2={skinEndX}
              y2={skinEndY}
              stroke="#f2a973"
              strokeOpacity={0.85}
              strokeWidth={1.2}
              strokeDasharray="4 2.5"
            />
            <text
              x={skinEndX - 3}
              y={skinEndY - 3}
              textAnchor="end"
              fill="#f2a973"
              fontSize={10}
              fontWeight={600}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              I-LINE 123°
            </text>
          </g>
        )}

        {/* 75% 6 原色ターゲットボックス（R / Mg / B / Cy / G / Yl） */}
        {vectorscope.targets.map((target) => {
          const tx = cx + target.normX * radius;
          const ty = cy - target.normY * radius;
          const labelOffset = expanded ? 12 : 11;
          const lx = tx + Math.cos((target.angleDeg * Math.PI) / 180) * labelOffset;
          const ly = ty - Math.sin((target.angleDeg * Math.PI) / 180) * labelOffset;
          return (
            <g key={`vec-target-${target.id}`} data-vectorscope-target={target.id}>
              <rect
                x={tx - boxSize * 0.5}
                y={ty - boxSize * 0.5}
                width={boxSize}
                height={boxSize}
                fill="none"
                stroke={target.colorHex}
                strokeOpacity={0.85}
                strokeWidth={1}
              />
              <circle cx={tx} cy={ty} r={1.2} fill={target.colorHex} />
              <text
                x={lx}
                y={ly + 3.5}
                textAnchor="middle"
                fill={target.colorHex}
                fontSize={10}
                fontWeight={600}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {target.id}
              </text>
            </g>
          );
        })}

        {/* 色相別プロット層 */}
        {traceLayers.map((layer) => (
          <path
            key={layer.id}
            d={layer.path}
            stroke={layer.color}
            strokeOpacity={layer.opacity}
            strokeWidth={expanded ? 2.4 : 1.9}
            strokeLinecap="round"
            fill="none"
          />
        ))}

        {/* 平均彩度重心レティクル */}
        {vectorscope.chromaticPixelRatio > 0.005 && (
          <g data-testid="vectorscope-centroid">
            <line
              x1={cx}
              y1={cy}
              x2={centroidX}
              y2={centroidY}
              stroke="#ffffff"
              strokeOpacity={0.35}
              strokeWidth={0.9}
            />
            <circle
              cx={centroidX}
              cy={centroidY}
              r={2.8}
              fill="none"
              stroke="#ffffff"
              strokeWidth={1.1}
            />
          </g>
        )}
      </svg>
    </div>
  );
}

interface HistogramQuadSvgProps {
  histogram: ScopeHistogramData;
  waveform: LumaWaveformData;
  parade: RgbParadeData;
}

function ScopeHistogramQuadCard({ histogram, waveform, parade }: HistogramQuadSvgProps) {
  const svgWidth = 280;
  const svgHeight = 148;
  const plot = useMemo<ScopePlotRect>(
    () => ({ x: 24, y: 12, width: svgWidth - 40, height: svgHeight - 28 }),
    [],
  );

  const paths = useMemo(
    () => ({
      luma: buildHistogramSvgPath(histogram.luma, plot),
      r: buildHistogramSvgPath(histogram.r, plot),
      g: buildHistogramSvgPath(histogram.g, plot),
      b: buildHistogramSvgPath(histogram.b, plot),
    }),
    [histogram, plot],
  );

  return (
    <div
      data-testid="scope-card-histogram"
      className="flex flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--text-secondary)]">
          HISTOGRAM &amp; BALANCE
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-muted)]">
          R-B {parade.redBlueBalance >= 0 ? "+" : ""}
          {parade.redBlueBalance.toFixed(1)} IRE
        </span>
      </div>

      <svg
        role="img"
        aria-label="RGB・ルマ ヒストグラム (Histogram)"
        data-testid="scope-histogram-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[#0b0d10]"
      >
        <title>RGB &amp; Luma Histogram (IRE 0-100)</title>
        <rect
          x={plot.x}
          y={plot.y}
          width={plot.width}
          height={plot.height}
          fill="#0c0e12"
          stroke="#232833"
          strokeWidth={1}
        />

        {IRE_GRID_TICKS.map((ire) => {
          const x = plot.x + (ire / 100) * plot.width;
          return (
            <g key={`hist-ire-${ire}`}>
              <line
                x1={x}
                y1={plot.y}
                x2={x}
                y2={plot.y + plot.height}
                stroke="#1d222c"
                strokeWidth={0.8}
              />
              <text
                x={x}
                y={svgHeight - 4}
                textAnchor="middle"
                fill="#8b95a5"
                fontSize={10}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {ire}
              </text>
            </g>
          );
        })}

        {paths.luma.fillPath && (
          <path d={paths.luma.fillPath} fill="#cbd5e1" fillOpacity={0.14} stroke="none" />
        )}
        {paths.r.fillPath && (
          <path
            d={paths.r.fillPath}
            fill="#ef5a5a"
            fillOpacity={0.2}
            stroke="#ef5a5a"
            strokeWidth={1}
          />
        )}
        {paths.g.fillPath && (
          <path
            d={paths.g.fillPath}
            fill="#4cd680"
            fillOpacity={0.18}
            stroke="#4cd680"
            strokeWidth={1}
          />
        )}
        {paths.b.fillPath && (
          <path
            d={paths.b.fillPath}
            fill="#5794ff"
            fillOpacity={0.2}
            stroke="#5794ff"
            strokeWidth={1}
          />
        )}
        {paths.luma.strokePath && (
          <path
            d={paths.luma.strokePath}
            fill="none"
            stroke="#e6e8ec"
            strokeOpacity={0.55}
            strokeWidth={1}
          />
        )}

        {/* クリップ状況オーバーレイ */}
        {waveform.highlightClipped && (
          <rect
            x={plot.x + plot.width - 3}
            y={plot.y}
            width={3}
            height={plot.height}
            fill="#e05a5a"
            fillOpacity={0.75}
          />
        )}
        {waveform.shadowClipped && (
          <rect
            x={plot.x}
            y={plot.y}
            width={3}
            height={plot.height}
            fill="#4b8df8"
            fillOpacity={0.75}
          />
        )}
      </svg>
    </div>
  );
}

export function VideoScopesPanel({
  frame = null,
  colorGrade,
  analysis: providedAnalysis = null,
  initialMode = "quad",
  mode: controlledMode,
  onModeChange,
  initialGain = 1.5,
  targetLabel = "Rec.709 映像計器",
  initialShowSkinToneLine = true,
  initialShowSafeGuides = true,
  compact = false,
}: VideoScopesPanelProps) {
  const [internalMode, setInternalMode] = useState<VideoScopeMode>(initialMode);
  const [gain, setGain] = useState<number>(() => clampNumber(initialGain, 0.5, 3.0));
  const [showSkinToneLine, setShowSkinToneLine] = useState<boolean>(initialShowSkinToneLine);
  const [showSafeGuides, setShowSafeGuides] = useState<boolean>(initialShowSafeGuides);

  const sliderDrafts = useStudioRangeSliderDrafts();
  const modeTabRefs = useRef<Partial<Record<VideoScopeMode, HTMLButtonElement | null>>>({});

  const activeMode = controlledMode ?? internalMode;
  const selectMode = (nextMode: VideoScopeMode) => {
    if (nextMode === activeMode) return;
    if (!controlledMode) {
      setInternalMode(nextMode);
    }
    onModeChange?.(nextMode);
  };

  const handleModeTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (isImeComposingStudioKey(event) || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % VIDEO_SCOPE_MODE_OPTIONS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + VIDEO_SCOPE_MODE_OPTIONS.length) % VIDEO_SCOPE_MODE_OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = VIDEO_SCOPE_MODE_OPTIONS.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const nextMode = VIDEO_SCOPE_MODE_OPTIONS[nextIndex].id;
    selectMode(nextMode);
    modeTabRefs.current[nextMode]?.focus();
  };

  const displayGain = sliderDrafts.getValue("scope-gain", gain);

  const analysis = useMemo<VideoScopeAnalysis>(() => {
    if (providedAnalysis) return providedAnalysis;
    const resolvedFrame =
      frame && frame.width > 0 && frame.height > 0 && frame.data.length >= 4
        ? frame
        : generateGradedSampleFrame(colorGrade);
    return analyzeVideoScopes(resolvedFrame.data, resolvedFrame.width, resolvedFrame.height);
  }, [providedAnalysis, frame, colorGrade]);

  const { waveform, parade, vectorscope, histogram } = analysis;
  const hasClipping = waveform.highlightClipped || waveform.shadowClipped;
  const clippingLabel =
    waveform.highlightClipped && waveform.shadowClipped
      ? `白飛び ${formatPct(waveform.highlightClipRatio)} / 黒つぶれ ${formatPct(waveform.shadowClipRatio)}`
      : waveform.highlightClipped
        ? `白飛び警告 ${formatPct(waveform.highlightClipRatio)}`
        : waveform.shadowClipped
          ? `黒つぶれ警告 ${formatPct(waveform.shadowClipRatio)}`
          : "クリップなし";

  const skinAlignmentTone =
    vectorscope.chromaticPixelRatio < 0.01
      ? "text-[var(--text-muted)]"
      : vectorscope.skinToneAlignment >= 75
        ? "text-[var(--status-ok)]"
        : vectorscope.skinToneAlignment >= 45
          ? "text-[var(--status-warn)]"
          : "text-[var(--text-secondary)]";

  return (
    <section
      aria-label="DaVinci スタイル映像計器パネル"
      data-testid="video-scopes-panel"
      data-scope-active-mode={activeMode}
      data-highlight-clipped={waveform.highlightClipped ? "true" : "false"}
      data-shadow-clipped={waveform.shadowClipped ? "true" : "false"}
      className={`flex flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${
        compact ? "p-2" : "p-2.5"
      }`}
    >
      {/* ヘッダー：タイトル + 4 モード切替 + ガイドトグル + ゲインスライダー */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-2 w-2 rounded-full bg-[var(--status-ok)]" />
          <h2 className="m-0 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            VIDEO SCOPES
          </h2>
          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {targetLabel}
          </span>
        </div>

        {/* 表示モード切替（4-Up 並置 / Waveform / RGB Parade / Vectorscope） */}
        <div
          role="tablist"
          aria-label="映像計器表示モード"
          className="flex flex-wrap items-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
        >
          {VIDEO_SCOPE_MODE_OPTIONS.map((opt, idx) => {
            const active = activeMode === opt.id;
            return (
              <button
                key={opt.id}
                ref={(el) => {
                  modeTabRefs.current[opt.id] = el;
                }}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                data-scope-mode={opt.id}
                onClick={() => selectMode(opt.id)}
                onKeyDown={(event) => handleModeTabKeyDown(event, idx)}
                className={`flex items-center gap-1 rounded-[2px] px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  active
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {renderModeIcon(opt.id)}
                <span>{compact ? opt.shortLabel : opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* ゲイン（輝度強調）スライダー & 補助ガイド切替 */}
        <div className="flex flex-wrap items-center gap-2 text-[10px]">
          <button
            type="button"
            aria-pressed={showSafeGuides}
            data-testid="scope-toggle-safe-guides"
            onClick={() => setShowSafeGuides((v) => !v)}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
              showSafeGuides
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            安全域
          </button>
          <button
            type="button"
            aria-pressed={showSkinToneLine}
            data-testid="scope-toggle-skin-line"
            onClick={() => setShowSkinToneLine((v) => !v)}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
              showSkinToneLine
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            I-Line
          </button>

          <label className="flex items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5">
            <SlidersHorizontal className="h-3 w-3 text-[var(--text-muted)]" strokeWidth={1.75} />
            <span className="text-[10px] text-[var(--text-secondary)]">ゲイン</span>
            <input
              type="range"
              min={0.5}
              max={3.0}
              step={0.1}
              value={displayGain}
              aria-label="スコープ輝度ゲイン"
              data-testid="scope-gain-slider"
              title="ドラッグで輝度強調調整 / Escで取消 / ダブルクリックで1.5xへ戻す"
              onDoubleClick={() => {
                if (Math.abs(gain - 1.5) > 1e-9) {
                  setGain(1.5);
                }
              }}
              {...sliderDrafts.bindRange("scope-gain", gain, undefined, (next) =>
                setGain(clampNumber(next, 0.5, 3.0)),
              )}
              className="st-range w-16"
            />
            <span
              data-testid="scope-gain-value"
              className="font-timecode w-8 text-right text-[10px] text-[var(--text-primary)]"
            >
              {displayGain.toFixed(1)}x
            </span>
          </label>
        </div>
      </header>

      {/* 計器ビューポート */}
      {activeMode === "quad" && (
        <div
          data-testid="scope-quad-grid"
          className={`grid gap-2 ${compact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2"}`}
        >
          <LumaWaveformSvg
            waveform={waveform}
            gain={displayGain}
            showSafeGuides={showSafeGuides}
            expanded={false}
          />
          <RgbParadeSvg
            parade={parade}
            gain={displayGain}
            showSafeGuides={showSafeGuides}
            expanded={false}
          />
          <VectorscopeSvg
            vectorscope={vectorscope}
            gain={displayGain}
            showSkinToneLine={showSkinToneLine}
            expanded={false}
          />
          <ScopeHistogramQuadCard histogram={histogram} waveform={waveform} parade={parade} />
        </div>
      )}

      {activeMode === "waveform" && (
        <LumaWaveformSvg
          waveform={waveform}
          gain={displayGain}
          showSafeGuides={showSafeGuides}
          expanded={true}
        />
      )}

      {activeMode === "parade" && (
        <RgbParadeSvg
          parade={parade}
          gain={displayGain}
          showSafeGuides={showSafeGuides}
          expanded={true}
        />
      )}

      {activeMode === "vectorscope" && (
        <VectorscopeSvg
          vectorscope={vectorscope}
          gain={displayGain}
          showSkinToneLine={showSkinToneLine}
          expanded={true}
        />
      )}

      {/* 数値テレメトリバー（Avg IRE / Peak / Shadow / Clipping 警告 / Skin-Tone Alignment） */}
      <footer
        data-testid="scope-telemetry-bar"
        className={`grid gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px] ${
          compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-5"
        }`}
      >
        <div data-testid="telemetry-avg-ire" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            Avg IRE
          </span>
          <span className="font-timecode text-[11px] font-semibold text-[var(--text-primary)]">
            {waveform.avgIre.toFixed(1)} IRE
          </span>
        </div>

        <div data-testid="telemetry-peak-ire" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            Peak
          </span>
          <span
            className={`font-timecode text-[11px] font-semibold ${
              waveform.highlightClipped
                ? "text-[var(--status-danger)]"
                : "text-[var(--text-primary)]"
            }`}
          >
            {waveform.maxIre.toFixed(1)} IRE
          </span>
        </div>

        <div data-testid="telemetry-shadow-ire" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            Shadow
          </span>
          <span
            className={`font-timecode text-[11px] font-semibold ${
              waveform.shadowClipped ? "text-[var(--accent-focus)]" : "text-[var(--text-primary)]"
            }`}
          >
            {waveform.minIre.toFixed(1)} IRE
          </span>
        </div>

        <div data-testid="telemetry-clipping-status" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            Clipping
          </span>
          <span
            className={`font-timecode flex items-center gap-1 text-[10px] font-semibold ${
              hasClipping ? "text-[var(--status-danger)]" : "text-[var(--status-ok)]"
            }`}
          >
            {hasClipping ? (
              <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={2} />
            ) : (
              <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={2} />
            )}
            <span className="truncate">{clippingLabel}</span>
          </span>
        </div>

        <div data-testid="telemetry-skin-alignment" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            Skin-Tone Alignment
          </span>
          <span className={`font-timecode text-[11px] font-semibold ${skinAlignmentTone}`}>
            {vectorscope.skinToneAlignment.toFixed(0)}%{" "}
            <span className="text-[10px] font-normal text-[var(--text-muted)]">
              (±{vectorscope.skinToneAngularErrorDeg.toFixed(1)}°)
            </span>
          </span>
        </div>
      </footer>
    </section>
  );
}
