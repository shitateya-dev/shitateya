import { useEffect, useRef } from "react";
import type { HistogramBuckets } from "../../app/studioTypes";

export interface RgbHistogramProps {
  histogram: HistogramBuckets | null;
  compact?: boolean;
}

export function RgbHistogram({ histogram, compact = false }: RgbHistogramProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#16181c";
    ctx.fillRect(0, 0, w, h);

    // Subtle quarter grid lines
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

    const drawChannel = (bins: Uint32Array, fillStyle: string, strokeStyle: string) => {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i += 1) {
        const x = (i / 255) * w;
        const norm = Math.min(1, bins[i] / maxVal);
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

    drawChannel(histogram.luma, "rgba(180, 186, 198, 0.22)", "rgba(210, 214, 224, 0.45)");
    drawChannel(histogram.r, "rgba(217, 91, 91, 0.28)", "rgba(217, 91, 91, 0.85)");
    drawChannel(histogram.g, "rgba(78, 184, 115, 0.24)", "rgba(78, 184, 115, 0.85)");
    drawChannel(histogram.b, "rgba(75, 141, 248, 0.28)", "rgba(75, 141, 248, 0.88)");
  }, [histogram]);

  const mean = histogram?.meanRgb ?? [0, 0, 0];
  const meanLuma = Math.round(0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2]);

  return (
    <section
      aria-label="RGB ヒストグラム"
      className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-2"
    >
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
          RGB ヒストグラム
        </span>
        <div className="flex items-center gap-1.5 text-[10px] tabular-nums">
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

      <canvas
        ref={canvasRef}
        width={280}
        height={compact ? 56 : 74}
        className="block w-full rounded-[2px] border border-[var(--border-subtle)]"
      />

      <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
        <span>
          <strong className="font-medium text-[#d95b5b]">R</strong> {mean[0]}
        </span>
        <span>
          <strong className="font-medium text-[#4eb873]">G</strong> {mean[1]}
        </span>
        <span>
          <strong className="font-medium text-[#4b8df8]">B</strong> {mean[2]}
        </span>
        <span>
          <strong className="font-medium text-[var(--text-secondary)]">L</strong> {meanLuma}
        </span>
      </div>
    </section>
  );
}
