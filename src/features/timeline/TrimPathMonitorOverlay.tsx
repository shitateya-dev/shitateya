import type { TrimPathMarkerSpec, TrimPathOverlaySpec } from "./trimPathMath";
import { evaluateTrimPathAtTimeMs, polylineToSvgPoints } from "./trimPathMath";

export interface TrimPathMonitorOverlayProps {
  trimPaths: TrimPathOverlaySpec[];
  playheadMs: number;
  fps: number;
  width: number;
  height: number;
}

export function renderTrimPathMarkerSvg(
  marker: TrimPathMarkerSpec,
  tipX: number,
  tipY: number,
  angleRad: number,
  opacity: number,
  scale = 1,
  key?: string,
) {
  if (marker.kind === "none") return null;
  const size = Math.max(4, marker.sizePx * scale);
  const angleDeg = (angleRad * 180) / Math.PI;
  const transform = `translate(${tipX.toFixed(2)} ${tipY.toFixed(2)}) rotate(${angleDeg.toFixed(2)})`;
  const borderWidth = Math.max(1, Math.min(4, size * 0.08));

  if (marker.kind === "image") {
    const href = marker.imagePreviewUrl || marker.imagePath || "";
    if (!href) return null;
    return (
      <g key={key} transform={transform} opacity={opacity} data-testid="trim-path-tip-marker-image">
        <image
          href={href}
          x={-size * 0.5}
          y={-size * 0.5}
          width={size}
          height={size}
          preserveAspectRatio="xMidYMid meet"
        />
      </g>
    );
  }

  if (marker.kind === "circle") {
    return (
      <g
        key={key}
        transform={transform}
        opacity={opacity}
        data-testid="trim-path-tip-marker-circle"
      >
        <circle
          cx={0}
          cy={0}
          r={size * 0.5}
          fill={marker.colorHex}
          stroke={marker.borderColorHex ?? "none"}
          strokeWidth={marker.borderColorHex ? borderWidth : 0}
        />
      </g>
    );
  }

  if (marker.kind === "pin") {
    const r = 0.34 * size;
    const cx = -0.1 * size;
    const d = [
      `M ${(0.5 * size).toFixed(2)} 0`,
      `Q ${(0.18 * size).toFixed(2)} ${(-0.34 * size).toFixed(2)} ${cx.toFixed(2)} ${(-r).toFixed(2)}`,
      `Q ${(cx - r).toFixed(2)} ${(-r).toFixed(2)} ${(cx - r).toFixed(2)} 0`,
      `Q ${(cx - r).toFixed(2)} ${r.toFixed(2)} ${cx.toFixed(2)} ${r.toFixed(2)}`,
      `Q ${(0.18 * size).toFixed(2)} ${(0.34 * size).toFixed(2)} ${(0.5 * size).toFixed(2)} 0 Z`,
    ].join(" ");
    return (
      <g key={key} transform={transform} opacity={opacity} data-testid="trim-path-tip-marker-pin">
        <path
          d={d}
          fill={marker.colorHex}
          stroke={marker.borderColorHex ?? "none"}
          strokeWidth={marker.borderColorHex ? borderWidth : 0}
          strokeLinejoin="round"
        />
        <circle cx={cx} cy={0} r={0.14 * size} fill="#ffffff" />
      </g>
    );
  }

  // Arrow (exact geometric centroid at (0, 0), matching Rust tiny-skia renderer)
  const arrowPts = [
    `${(0.5333 * size).toFixed(2)},0`,
    `${(-0.3867 * size).toFixed(2)},${(-0.38 * size).toFixed(2)}`,
    `${(-0.1467 * size).toFixed(2)},0`,
    `${(-0.3867 * size).toFixed(2)},${(0.38 * size).toFixed(2)}`,
  ].join(" ");
  return (
    <g key={key} transform={transform} opacity={opacity} data-testid="trim-path-tip-marker-arrow">
      <polygon
        points={arrowPts}
        fill={marker.colorHex}
        stroke={marker.borderColorHex ?? "none"}
        strokeWidth={marker.borderColorHex ? borderWidth : 0}
        strokeLinejoin="round"
      />
    </g>
  );
}

/**
 * Browser-mode live SVG preview for active Trim Paths + tip-following markers on the Program Monitor.
 * In Tauri desktop mode, Rust `frame_renderer` renders the identical trim path into the frame PNG.
 */
export function TrimPathMonitorOverlay({
  trimPaths,
  playheadMs,
  fps,
  width,
  height,
}: TrimPathMonitorOverlayProps) {
  if (trimPaths.length === 0 || width <= 0 || height <= 0) {
    return null;
  }

  const evaluated = trimPaths
    .map((tp) => ({
      spec: tp,
      result: evaluateTrimPathAtTimeMs(tp, playheadMs, fps, width, height),
    }))
    .filter(
      (entry): entry is { spec: TrimPathOverlaySpec; result: NonNullable<typeof entry.result> } =>
        Boolean(entry.result),
    );

  if (evaluated.length === 0) {
    return null;
  }

  return (
    <svg
      data-testid="trim-path-monitor-overlay"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-label="パスのトリミングプレビュー"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {evaluated.map(({ spec, result }) => (
        <g key={spec.id} data-testid={`trim-path-rendered-${spec.id}`}>
          {result.polyline.length >= 2 && (
            <polyline
              data-testid={`trim-path-stroke-${spec.id}`}
              fill="none"
              stroke={spec.strokeColorHex}
              strokeWidth={spec.strokeWidthPx}
              strokeLinecap={spec.lineCap}
              strokeLinejoin={spec.lineJoin}
              strokeOpacity={spec.opacity}
              strokeDasharray={spec.dashed ? `${spec.dashLengthPx} ${spec.dashGapPx}` : undefined}
              points={polylineToSvgPoints(result.polyline)}
            />
          )}
          {result.showMarker &&
            renderTrimPathMarkerSvg(
              spec.marker,
              result.tip.x,
              result.tip.y,
              result.markerAngleRad,
              spec.opacity,
              1,
              `${spec.id}-marker`,
            )}
        </g>
      ))}
    </svg>
  );
}
