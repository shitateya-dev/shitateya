import { evaluateParticleLayerAtTimeMs, type ParticleLayerSpec } from "./particleMath";

export interface ParticleMonitorOverlayProps {
  particleLayers: ParticleLayerSpec[];
  playheadMs: number;
  fps: number;
  width: number;
  height: number;
}

export function ParticleMonitorOverlay({
  particleLayers,
  playheadMs,
  fps,
  width,
  height,
}: ParticleMonitorOverlayProps) {
  if (particleLayers.length === 0 || width <= 0 || height <= 0) {
    return null;
  }

  const behind = particleLayers.filter((p) => p.enabled && p.depth === "behind");
  const front = particleLayers.filter((p) => p.enabled && p.depth === "front");
  const ordered = [...behind, ...front];

  const evaluated = ordered.flatMap((layer) =>
    evaluateParticleLayerAtTimeMs(layer, playheadMs, fps, width, height, 1.0).map((pt) => ({
      key: `${layer.id}-${pt.index}`,
      depth: layer.depth,
      pt,
    })),
  );

  if (evaluated.length === 0) {
    return null;
  }

  return (
    <svg
      data-testid="particle-monitor-overlay"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      {evaluated.map(({ key, depth, pt }) => (
        <g
          key={key}
          data-particle-depth={depth}
          transform={`translate(${pt.xPx.toFixed(2)}, ${pt.yPx.toFixed(2)}) rotate(${pt.rotationDeg.toFixed(2)})`}
          opacity={pt.opacity.toFixed(3)}
        >
          <rect
            x={(-pt.widthPx * 0.5).toFixed(2)}
            y={(-pt.heightPx * 0.5).toFixed(2)}
            width={pt.widthPx.toFixed(2)}
            height={pt.heightPx.toFixed(2)}
            rx={pt.kind === "rain" ? (pt.widthPx * 0.5).toFixed(2) : "0.5"}
            fill={pt.colorCss}
          />
        </g>
      ))}
    </svg>
  );
}
