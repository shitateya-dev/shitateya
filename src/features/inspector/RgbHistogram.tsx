import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HistogramBuckets } from "../../app/studioTypes";
import type { PhotoHistogramDto } from "../../generated/bindings";
import type { PhotoErrorDiagnostic } from "../photo/photoErrorDiagnostics";

export interface RgbHistogramProps {
  histogram: HistogramBuckets | null;
  compact?: boolean;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  diagnostic?: PhotoErrorDiagnostic | null;
  onRetry?: () => void;
}

type HistogramViewMode = "rgb" | "luma";
type HistogramScaleMode = "linear" | "log";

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
  const [viewMode, setViewMode] = useState<HistogramViewMode>("rgb");
  const [scaleMode, setScaleMode] = useState<HistogramScaleMode>("linear");
  const [collapsed, setCollapsed] = useState<boolean>(collapsible && defaultCollapsed);
  const isCollapsed = collapsible && collapsed && !diagnostic;

  useEffect(() => {
    if (isCollapsed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#16181c";
    ctx.fillRect(0, 0, w, h);

    // Subtle quarter grid lines (64, 128, 192)
    ctx.strokeStyle = "#262a32";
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
      if (scaleMode === "log") {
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

    drawChannel(histogram.luma, "rgba(180, 186, 198, 0.22)", "rgba(210, 214, 224, 0.52)");
    if (viewMode === "rgb") {
      drawChannel(histogram.r, "rgba(217, 91, 91, 0.28)", "rgba(217, 91, 91, 0.88)");
      drawChannel(histogram.g, "rgba(78, 184, 115, 0.24)", "rgba(78, 184, 115, 0.88)");
      drawChannel(histogram.b, "rgba(75, 141, 248, 0.28)", "rgba(75, 141, 248, 0.9)");
    }
  }, [histogram, viewMode, scaleMode, isCollapsed]);

  const mean = histogram?.meanRgb ?? [0, 0, 0];
  const meanLuma = Math.round(0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2]);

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
            <span className="text-[9px] text-[var(--text-muted)] tabular-nums">256bin</span>
          )}
        </div>

        <div className="flex items-center gap-1 text-[9px] tabular-nums">
          {isCollapsed ? (
            <span className="font-mono text-[9px] text-[var(--text-muted)]">
              R{mean[0]} G{mean[1]} B{mean[2]}
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setViewMode((m) => (m === "rgb" ? "luma" : "rgb"))}
                title="RGB / 輝度 表示切替"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {viewMode === "rgb" ? "RGB" : "輝度"}
              </button>
              <button
                type="button"
                onClick={() => setScaleMode((s) => (s === "linear" ? "log" : "linear"))}
                title="線形 / 対数スケール切替"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {scaleMode === "linear" ? "線形" : "対数"}
              </button>
            </>
          )}
          <span
            title="シャドウクリッピング"
            className={`inline-block h-2 w-2 rounded-[1px] ${
              histogram?.shadowClipped ? "bg-[var(--accent-focus)]" : "bg-[var(--border-default)]"
            }`}
          />
          <span
            title="ハイライトクリッピング"
            className={`inline-block h-2 w-2 rounded-[1px] ${
              histogram?.highlightClipped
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
            className="block w-full rounded-[2px] border border-[var(--border-subtle)]"
          />

          {diagnostic && (
            <div
              role="alert"
              data-testid="histogram-error-diagnostic"
              data-diagnostic-category={diagnostic.category}
              className="mt-1.5 space-y-1 rounded-[3px] border border-[var(--status-danger)]/70 bg-[#27191b] px-2 py-1.5 text-[10px] leading-relaxed text-[var(--text-primary)]"
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--status-danger)]" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[#fecaca]">{diagnostic.title}</div>
                  <p className="mt-0.5 break-words text-[var(--text-primary)]/90">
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
                    className="inline-flex h-[20px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    <span>再読み込み</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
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
        </>
      )}
    </section>
  );
}
