import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import {
  buildHalftonePatternDescriptor,
  CENTER_DISPLAY_MAX,
  CENTER_DISPLAY_MIN,
  CENTER_MAX,
  CENTER_MIN,
  clampFinite,
  computeSpeedlineGeometry,
  type HalftonePatternDescriptor,
  resolveColorOption,
  type ScreentoneLayer,
  type ScreentoneProjectData,
} from "./screentoneEngine";

export interface ScreentoneOverlayProps {
  readonly projectId?: string | null;
  readonly data: ScreentoneProjectData;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly disabled?: boolean;
  readonly onCommitCenter: (
    layerId: string,
    center: { readonly x: number; readonly y: number },
  ) => void;
  readonly onCancelDrag?: () => void;
}

interface ActiveCenterDrag {
  readonly layerId: string;
  readonly pointerId: number;
  readonly projectId: string | null;
  latestCenter: { readonly x: number; readonly y: number };
  cleanupAbort: (() => void) | null;
  cleanupWindowListeners: (() => void) | null;
}

function renderHalftonePatternShapes(desc: HalftonePatternDescriptor, fill: string) {
  const s = desc.tilePx;
  const c = s / 2;
  const r = desc.dotRadiusPx;
  switch (desc.shape) {
    case "circle":
      return <circle cx={c} cy={c} r={r} fill={fill} />;
    case "line": {
      const h = Math.max(1, r * 1.45);
      return <rect x={0} y={c - h / 2} width={s} height={h} fill={fill} />;
    }
    case "square": {
      const side = Math.max(1.5, r * 1.65);
      return <rect x={c - side / 2} y={c - side / 2} width={side} height={side} fill={fill} />;
    }
    case "diamond": {
      const d = Math.max(1.5, r * 1.25);
      return (
        <polygon
          points={`${c.toFixed(2)},${(c - d).toFixed(2)} ${(c + d).toFixed(2)},${c.toFixed(2)} ${c.toFixed(2)},${(c + d).toFixed(2)} ${(c - d).toFixed(2)},${c.toFixed(2)}`}
          fill={fill}
        />
      );
    }
    case "star": {
      const outer = Math.max(2, r * 1.35);
      const inner = outer * 0.45;
      const pts: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const rad = (i * Math.PI) / 5 - Math.PI / 2;
        const dist = i % 2 === 0 ? outer : inner;
        pts.push(
          `${(c + Math.cos(rad) * dist).toFixed(2)},${(c + Math.sin(rad) * dist).toFixed(2)}`,
        );
      }
      return <polygon points={pts.join(" ")} fill={fill} />;
    }
    case "cross": {
      const arm = Math.max(2, r * 1.28);
      const t = Math.max(1, arm * 0.42);
      return (
        <>
          <rect x={c - arm} y={c - t / 2} width={arm * 2} height={t} fill={fill} />
          <rect x={c - t / 2} y={c - arm} width={t} height={arm * 2} fill={fill} />
        </>
      );
    }
    case "noise":
      return (
        <>
          {desc.noiseDots.map((dot) => (
            <circle key={`nd-${dot.index}`} cx={dot.x} cy={dot.y} r={dot.r} fill={fill} />
          ))}
        </>
      );
  }
}

export function ScreentoneOverlay({
  projectId = null,
  data,
  canvasWidth,
  canvasHeight,
  disabled = false,
  onCommitCenter,
  onCancelDrag,
}: ScreentoneOverlayProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveCenterDrag | null>(null);
  const [draftCenter, setDraftCenter] = useState<{
    readonly layerId: string;
    readonly center: { readonly x: number; readonly y: number };
  } | null>(null);

  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;

  const w = Math.max(1, Number.isFinite(canvasWidth) ? canvasWidth : 1920);
  const h = Math.max(1, Number.isFinite(canvasHeight) ? canvasHeight : 1080);

  const selectedLayer: ScreentoneLayer | null = useMemo(
    () => data.layers.find((l) => l.id === data.selectedLayerId) ?? null,
    [data.layers, data.selectedLayerId],
  );

  const canDragCenter = Boolean(
    data.enabled &&
      !disabled &&
      !data.locked &&
      selectedLayer &&
      selectedLayer.kind === "speedline" &&
      selectedLayer.visible &&
      !selectedLayer.locked,
  );

  const stopActiveDrag = useCallback(
    (commit: boolean) => {
      const active = dragRef.current;
      if (!active) return;
      // Clear ref FIRST so synchronous lostpointercapture cannot cancel a valid commit.
      dragRef.current = null;
      active.cleanupWindowListeners?.();
      active.cleanupAbort?.();
      setDraftCenter(null);
      if (commit && active.projectId === projectIdRef.current) {
        onCommitCenter(active.layerId, active.latestCenter);
      } else {
        onCancelDrag?.();
      }
    },
    [onCancelDrag, onCommitCenter],
  );

  useEffect(() => {
    const active = dragRef.current;
    if (
      active &&
      (active.projectId !== projectId || !canDragCenter || active.layerId !== selectedLayer?.id)
    ) {
      stopActiveDrag(false);
    }
  }, [canDragCenter, projectId, selectedLayer?.id, stopActiveDrag]);

  useEffect(() => {
    return () => {
      const active = dragRef.current;
      if (active) {
        dragRef.current = null;
        active.cleanupWindowListeners?.();
        active.cleanupAbort?.();
      }
    };
  }, []);

  const clientToNorm = useCallback((clientX: number, clientY: number) => {
    const el = rootRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampFinite((clientX - rect.left) / rect.width, CENTER_MIN, CENTER_MAX, 0.5),
      y: clampFinite((clientY - rect.top) / rect.height, CENTER_MIN, CENTER_MAX, 0.5),
    };
  }, []);

  const handlePointerDown = useCallback(
    (ev: ReactPointerEvent<HTMLButtonElement>) => {
      if (!canDragCenter || !selectedLayer) return;
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();

      if (dragRef.current) {
        stopActiveDrag(false);
      }

      const pointerId = ev.pointerId;
      trySetPointerCapture(ev.currentTarget, pointerId);

      const initialCenter = {
        x: selectedLayer.speedline.center.x,
        y: selectedLayer.speedline.center.y,
      };
      const layerId = selectedLayer.id;
      const cleanupAbort = attachActiveDragAbortListeners({
        onCancel: () => stopActiveDrag(false),
      });

      const onWinMove = (moveEv: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, moveEv.pointerId)) return;
        const nextPt = clientToNorm(moveEv.clientX, moveEv.clientY);
        if (!nextPt) return;
        active.latestCenter = nextPt;
        setDraftCenter({ layerId: active.layerId, center: nextPt });
      };
      const onWinUp = (upEv: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, upEv.pointerId)) return;
        stopActiveDrag(true);
      };
      const onWinCancel = (cancelEv: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, cancelEv.pointerId)) return;
        stopActiveDrag(false);
      };

      const cleanupWindowListeners =
        typeof window !== "undefined"
          ? (() => {
              window.addEventListener("pointermove", onWinMove);
              window.addEventListener("pointerup", onWinUp);
              window.addEventListener("pointercancel", onWinCancel);
              return () => {
                window.removeEventListener("pointermove", onWinMove);
                window.removeEventListener("pointerup", onWinUp);
                window.removeEventListener("pointercancel", onWinCancel);
              };
            })()
          : null;

      dragRef.current = {
        layerId,
        pointerId,
        projectId: projectIdRef.current,
        latestCenter: initialCenter,
        cleanupAbort,
        cleanupWindowListeners,
      };
      setDraftCenter({ layerId, center: initialCenter });
    },
    [canDragCenter, clientToNorm, selectedLayer, stopActiveDrag],
  );

  const handlePointerUp = useCallback(
    (ev: ReactPointerEvent<HTMLButtonElement>) => {
      const active = dragRef.current;
      if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
      stopActiveDrag(true);
      releasePointerCaptureSafely(ev.currentTarget, ev.pointerId);
    },
    [stopActiveDrag],
  );

  const handleLostCapture = useCallback(
    (ev: ReactPointerEvent<HTMLButtonElement>) => {
      const active = dragRef.current;
      if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
      stopActiveDrag(false);
    },
    [stopActiveDrag],
  );

  const renderedLayers = useMemo(() => {
    if (!data.enabled) return [];
    return data.layers
      .filter((layer) => layer.visible)
      .map((layer, idx) => {
        const effectiveSpeedline =
          draftCenter && draftCenter.layerId === layer.id
            ? { ...layer.speedline, center: draftCenter.center }
            : layer.speedline;
        const colorVar = resolveColorOption(layer.colorToken).cssVar;
        if (layer.kind === "halftone") {
          const desc = buildHalftonePatternDescriptor(layer.halftone, w);
          return {
            kind: "halftone" as const,
            layer,
            idx,
            colorVar,
            desc,
          };
        }
        const geo = computeSpeedlineGeometry(effectiveSpeedline, w, h);
        return {
          kind: "speedline" as const,
          layer,
          idx,
          colorVar,
          geo,
        };
      });
  }, [data.enabled, data.layers, draftCenter, h, w]);

  if (!data.enabled || renderedLayers.length === 0) {
    return null;
  }

  const activeHandleInfo = (() => {
    if (!canDragCenter || !selectedLayer) return null;
    const activeEntry = renderedLayers.find((entry) => entry.layer.id === selectedLayer.id);
    if (activeEntry?.kind !== "speedline") return null;
    return {
      actual: activeEntry.geo.centerActual,
      display: {
        x: clampFinite(
          activeEntry.geo.centerDisplay.x,
          CENTER_DISPLAY_MIN,
          CENTER_DISPLAY_MAX,
          0.5,
        ),
        y: clampFinite(
          activeEntry.geo.centerDisplay.y,
          CENTER_DISPLAY_MIN,
          CENTER_DISPLAY_MAX,
          0.5,
        ),
      },
      offCanvas: activeEntry.geo.offCanvas,
    };
  })();

  return (
    <div
      ref={rootRef}
      data-testid="photo-screentone-overlay"
      data-layer-count={renderedLayers.length}
      data-enabled="true"
      className="pointer-events-none absolute inset-0 z-[17] select-none overflow-hidden"
    >
      <svg
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className="pointer-events-none block h-full w-full"
        aria-hidden="true"
      >
        <defs>
          {renderedLayers.map((entry) => {
            if (entry.kind !== "halftone") return null;
            const patId = `live-st-pat-${entry.idx}`;
            const gradId = `live-st-grad-${entry.idx}`;
            const maskId = `live-st-mask-${entry.idx}`;
            const d = entry.desc;
            const rad = (d.gradientAngleDeg * Math.PI) / 180;
            const x1 = `${(50 - Math.sin(rad) * 50).toFixed(1)}%`;
            const y1 = `${(50 - Math.cos(rad) * 50).toFixed(1)}%`;
            const x2 = `${(50 + Math.sin(rad) * 50).toFixed(1)}%`;
            const y2 = `${(50 + Math.cos(rad) * 50).toFixed(1)}%`;
            return (
              <g key={`defs-${entry.layer.id}`}>
                <pattern
                  id={patId}
                  width={d.tilePx}
                  height={d.tilePx}
                  patternUnits="userSpaceOnUse"
                  patternTransform={`rotate(${d.angleDeg})`}
                >
                  {renderHalftonePatternShapes(d, entry.colorVar)}
                </pattern>
                {d.gradientType === "linear" && (
                  <>
                    <linearGradient id={gradId} x1={x1} y1={y1} x2={x2} y2={y2}>
                      <stop
                        offset="0%"
                        stopColor="var(--canvas-hud-fg)"
                        stopOpacity={d.startOpacity}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--canvas-hud-fg)"
                        stopOpacity={d.endOpacity}
                      />
                    </linearGradient>
                    <mask id={maskId} style={{ maskType: "alpha" }}>
                      <rect x={0} y={0} width={w} height={h} fill={`url(#${gradId})`} />
                    </mask>
                  </>
                )}
                {d.gradientType === "radial" && (
                  <>
                    <radialGradient id={gradId} cx="50%" cy="50%" r="65%">
                      <stop
                        offset="0%"
                        stopColor="var(--canvas-hud-fg)"
                        stopOpacity={d.startOpacity}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--canvas-hud-fg)"
                        stopOpacity={d.endOpacity}
                      />
                    </radialGradient>
                    <mask id={maskId} style={{ maskType: "alpha" }}>
                      <rect x={0} y={0} width={w} height={h} fill={`url(#${gradId})`} />
                    </mask>
                  </>
                )}
              </g>
            );
          })}
        </defs>

        {renderedLayers.map((entry) => {
          if (entry.kind === "halftone") {
            const patId = `live-st-pat-${entry.idx}`;
            const maskId = `live-st-mask-${entry.idx}`;
            const hasMask = entry.desc.gradientType !== "none";
            return (
              <g
                key={entry.layer.id}
                data-testid={`screentone-overlay-layer-${entry.idx}`}
                data-layer-id={entry.layer.id}
                data-layer-kind="halftone"
                data-halftone-shape={entry.desc.shape}
                opacity={entry.layer.opacity}
                style={{ mixBlendMode: entry.layer.blendMode }}
              >
                <rect
                  x={0}
                  y={0}
                  width={w}
                  height={h}
                  fill={`url(#${patId})`}
                  mask={hasMask ? `url(#${maskId})` : undefined}
                />
              </g>
            );
          }

          return (
            <g
              key={entry.layer.id}
              data-testid={`screentone-overlay-layer-${entry.idx}`}
              data-layer-id={entry.layer.id}
              data-layer-kind="speedline"
              data-speedline-mode={entry.geo.mode}
              data-speedline-count={entry.geo.lines.length}
              opacity={entry.layer.opacity}
              fill={entry.colorVar}
              style={{ mixBlendMode: entry.layer.blendMode }}
            >
              {entry.geo.lines.map((line) => (
                <polygon key={`sl-${entry.layer.id}-${line.index}`} points={line.svgPoints} />
              ))}
            </g>
          );
        })}
      </svg>

      {activeHandleInfo && (
        <button
          type="button"
          data-testid="screentone-speedline-center-handle"
          data-off-canvas={activeHandleInfo.offCanvas ? "true" : "false"}
          data-viewport-control="true"
          aria-label={`集中線・流線中心ハンドル (${activeHandleInfo.actual.x.toFixed(2)}, ${activeHandleInfo.actual.y.toFixed(2)})`}
          title="ドラッグして効果線の中心点を移動（Escでキャンセル）"
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handleLostCapture}
          onLostPointerCapture={handleLostCapture}
          style={{
            left: `${activeHandleInfo.display.x * 100}%`,
            top: `${activeHandleInfo.display.y * 100}%`,
            transform: "translate(-50%, -50%)",
          }}
          className={`pointer-events-auto absolute flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums shadow-sm cursor-grab active:cursor-grabbing ${
            activeHandleInfo.offCanvas
              ? "border-[var(--tone-amber-border)] bg-[var(--canvas-hud-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--accent-focus)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-fg)]"
          }`}
        >
          <span>中心{activeHandleInfo.offCanvas ? " (場外)" : ""}</span>
        </button>
      )}
    </div>
  );
}
