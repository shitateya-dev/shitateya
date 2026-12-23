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
  buildSymmetrySampleStroke,
  computeGoldenSpiralGeometry,
  computeMangaFrameGeometry,
  computePerspectiveOverlayGeometry,
  computeSymmetryAxes,
  computeSymmetryStrokeCopies,
  getHorizonAnchor,
  getHorizonBasis,
  HORIZON_ANGLE_MAX_DEG,
  HORIZON_ANGLE_MIN_DEG,
  type NormalizedPoint,
  normToPx,
  type PerspectiveRulerSettings,
  type PerspectiveSnapResult,
  PHI_COMPLEMENT,
  PHI_INV,
  resolveColorTokenMeta,
  SYM_CENTER_MAX,
  SYM_CENTER_MIN,
  snapPointToPerspectiveRuler,
  VP_MAX,
  VP_MIN,
} from "./perspectiveRulerEngine";

export type RulerDragTarget = "vp1" | "vp2" | "vp3" | "horizon" | "sym_center";

export interface PerspectiveRulerOverlayProps {
  readonly projectId?: string | null;
  readonly settings: PerspectiveRulerSettings;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly activeStrokePoints?: readonly NormalizedPoint[] | null;
  readonly disabled?: boolean;
  readonly onCommitSettings: (next: PerspectiveRulerSettings) => void;
  readonly onCancelDrag?: () => void;
  readonly onSnapChange?: (snap: PerspectiveSnapResult | null) => void;
}

interface ActiveDragState {
  readonly target: RulerDragTarget;
  readonly pointerId: number;
  readonly projectId: string | null;
  readonly preDragSettings: PerspectiveRulerSettings;
  latestSettings: PerspectiveRulerSettings;
  cleanupAbort: (() => void) | null;
  cleanupWindowListeners: (() => void) | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function toViewX(nx: number, w: number): number {
  return nx * w;
}

function toViewY(ny: number, h: number): number {
  return ny * h;
}

export function PerspectiveRulerOverlay({
  projectId = null,
  settings,
  canvasWidth,
  canvasHeight,
  activeStrokePoints,
  disabled = false,
  onCommitSettings,
  onCancelDrag,
  onSnapChange,
}: PerspectiveRulerOverlayProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const [draftSettings, setDraftSettings] = useState<PerspectiveRulerSettings | null>(null);
  const [hoverSnap, setHoverSnap] = useState<PerspectiveSnapResult | null>(null);
  const lastHoverPtRef = useRef<NormalizedPoint | null>(null);
  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;

  const w = Math.max(1, Number.isFinite(canvasWidth) ? canvasWidth : 1920);
  const h = Math.max(1, Number.isFinite(canvasHeight) ? canvasHeight : 1080);

  const effective = draftSettings ?? settings;
  const colorMeta = resolveColorTokenMeta(effective.perspective.colorToken);
  const isLockedOrDisabled = disabled || effective.locked;
  const overlayVisible = effective.enabled && effective.visible;

  const stopActiveDrag = useCallback(
    (commit: boolean) => {
      const active = dragRef.current;
      if (!active) return;
      // Clear ref FIRST so any synchronous lostpointercapture cannot cancel a valid commit
      dragRef.current = null;
      active.cleanupWindowListeners?.();
      active.cleanupAbort?.();
      setDraftSettings(null);
      if (commit && active.projectId === projectIdRef.current) {
        onCommitSettings(active.latestSettings);
      } else {
        onCancelDrag?.();
      }
    },
    [onCommitSettings, onCancelDrag],
  );

  // Cancel any in-progress drag when projectId changes, locked, disabled, hidden, or unmounted
  useEffect(() => {
    const active = dragRef.current;
    if (
      active &&
      (active.projectId !== projectId ||
        disabled ||
        !settings.enabled ||
        !settings.visible ||
        settings.locked)
    ) {
      stopActiveDrag(false);
    }
  }, [projectId, disabled, settings.enabled, settings.visible, settings.locked, stopActiveDrag]);

  useEffect(() => {
    return () => {
      if (dragRef.current) {
        const active = dragRef.current;
        dragRef.current = null;
        active.cleanupWindowListeners?.();
        active.cleanupAbort?.();
      }
    };
  }, []);

  const clientToNorm = useCallback((clientX: number, clientY: number): NormalizedPoint | null => {
    const el = rootRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: (clientX - rect.left) / rect.width,
      y: (clientY - rect.top) / rect.height,
    };
  }, []);

  const applyDragPoint = useCallback(
    (
      target: RulerDragTarget,
      base: PerspectiveRulerSettings,
      norm: NormalizedPoint,
    ): PerspectiveRulerSettings => {
      if (target === "vp1" || target === "vp2" || target === "vp3") {
        return {
          ...base,
          perspective: {
            ...base.perspective,
            [target]: {
              x: clamp(norm.x, VP_MIN, VP_MAX),
              y: clamp(norm.y, VP_MIN, VP_MAX),
            },
          },
        };
      }
      if (target === "sym_center") {
        return {
          ...base,
          symmetry: {
            ...base.symmetry,
            center: {
              x: clamp(norm.x, SYM_CENTER_MIN, SYM_CENTER_MAX),
              y: clamp(norm.y, SYM_CENTER_MIN, SYM_CENTER_MAX),
            },
          },
        };
      }
      // Horizon tilt angle drag around horizon anchor
      const anchorPx = normToPx(getHorizonAnchor(base.perspective), w, h);
      const ptPx = normToPx(norm, w, h);
      let deg = (Math.atan2(ptPx.y - anchorPx.y, ptPx.x - anchorPx.x) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      if (deg < -90) deg += 180;
      const clampedDeg =
        Math.round(clamp(deg, HORIZON_ANGLE_MIN_DEG, HORIZON_ANGLE_MAX_DEG) * 2) / 2;
      return {
        ...base,
        perspective: {
          ...base.perspective,
          horizonAngleDeg: Object.is(clampedDeg, -0) ? 0 : clampedDeg,
        },
      };
    },
    [w, h],
  );

  const startHandleDrag = useCallback(
    (target: RulerDragTarget, ev: ReactPointerEvent<HTMLElement | SVGElement>) => {
      if (isLockedOrDisabled) return;
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();

      if (dragRef.current) {
        stopActiveDrag(false);
      }

      const pointerId = ev.pointerId;
      trySetPointerCapture(ev.currentTarget, pointerId);

      const preDrag = settings;
      const cleanupAbort = attachActiveDragAbortListeners({
        onCancel: () => stopActiveDrag(false),
      });

      // Attach window fallback listeners synchronously so zero initial move events are dropped
      const onWinMove = (moveEv: PointerEvent) => {
        const active = dragRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, moveEv.pointerId)) return;
        const norm = clientToNorm(moveEv.clientX, moveEv.clientY);
        if (!norm) return;
        const next = applyDragPoint(active.target, active.preDragSettings, norm);
        active.latestSettings = next;
        setDraftSettings(next);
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
        target,
        pointerId,
        projectId: projectIdRef.current,
        preDragSettings: preDrag,
        latestSettings: preDrag,
        cleanupAbort,
        cleanupWindowListeners,
      };
      setDraftSettings(preDrag);
    },
    [applyDragPoint, clientToNorm, isLockedOrDisabled, settings, stopActiveDrag],
  );

  const handlePointerRelease = useCallback(
    (ev: ReactPointerEvent<HTMLElement | SVGElement>) => {
      const active = dragRef.current;
      if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
      // Commit & clear dragRef BEFORE releasing pointer capture so synchronous lostpointercapture cannot cancel
      stopActiveDrag(true);
      releasePointerCaptureSafely(ev.currentTarget, ev.pointerId);
    },
    [stopActiveDrag],
  );

  const handleLostCapture = useCallback(
    (ev: ReactPointerEvent<HTMLElement | SVGElement>) => {
      const active = dragRef.current;
      if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
      stopActiveDrag(false);
    },
    [stopActiveDrag],
  );

  // Track pointer over stage for snap preview when snapEnabled
  useEffect(() => {
    if (!overlayVisible || !effective.snapEnabled || effective.perspective.mode === "off") {
      setHoverSnap(null);
      onSnapChange?.(null);
      lastHoverPtRef.current = null;
      return;
    }
    const el = rootRef.current?.parentElement;
    if (!el) return;
    const onStagePointerMove = (ev: PointerEvent) => {
      if (dragRef.current) return;
      const norm = clientToNorm(ev.clientX, ev.clientY);
      if (!norm) return;
      if (norm.x < -0.05 || norm.x > 1.05 || norm.y < -0.05 || norm.y > 1.05) {
        setHoverSnap(null);
        onSnapChange?.(null);
        return;
      }
      const prev = lastHoverPtRef.current;
      const dir = prev ? { x: norm.x - prev.x, y: norm.y - prev.y } : null;
      lastHoverPtRef.current = norm;
      const res = snapPointToPerspectiveRuler(effective, norm, w, h, dir);
      setHoverSnap(res.snapped ? res : null);
      onSnapChange?.(res.snapped ? res : null);
    };
    const onStageLeave = () => {
      setHoverSnap(null);
      onSnapChange?.(null);
      lastHoverPtRef.current = null;
    };
    el.addEventListener("pointermove", onStagePointerMove);
    el.addEventListener("pointerleave", onStageLeave);
    return () => {
      el.removeEventListener("pointermove", onStagePointerMove);
      el.removeEventListener("pointerleave", onStageLeave);
    };
  }, [clientToNorm, effective, h, onSnapChange, overlayVisible, w]);

  const perspGeo = useMemo(
    () => computePerspectiveOverlayGeometry(effective.perspective, w, h),
    [effective.perspective, w, h],
  );

  const symmetryAxes = useMemo(
    () => computeSymmetryAxes(effective.symmetry, w, h),
    [effective.symmetry, w, h],
  );

  const symmetryCopies = useMemo(() => {
    if (!effective.symmetry.enabled) return [];
    const src =
      activeStrokePoints && activeStrokePoints.length > 0
        ? activeStrokePoints
        : effective.symmetry.showSamplePreview
          ? buildSymmetrySampleStroke(effective.symmetry)
          : [];
    if (src.length === 0) return [];
    return computeSymmetryStrokeCopies(effective.symmetry, src, w, h);
  }, [activeStrokePoints, effective.symmetry, w, h]);

  const spiralGeo = useMemo(() => {
    if (!effective.guides.activeGuides.includes("golden_spiral")) return null;
    return computeGoldenSpiralGeometry(effective.guides.spiralOrientation, w, h, 7);
  }, [effective.guides.activeGuides, effective.guides.spiralOrientation, w, h]);

  const mangaFrames = useMemo(() => {
    const out = [];
    if (effective.guides.activeGuides.includes("manga_b4")) {
      out.push(computeMangaFrameGeometry("manga_b4", effective.guides.mangaBindingSide, w, h));
    }
    if (effective.guides.activeGuides.includes("manga_a4")) {
      out.push(computeMangaFrameGeometry("manga_a4", effective.guides.mangaBindingSide, w, h));
    }
    return out;
  }, [effective.guides.activeGuides, effective.guides.mangaBindingSide, w, h]);

  const horizonHandlePos = useMemo(() => {
    if (effective.perspective.mode === "off") return null;
    const anchorPx = normToPx(getHorizonAnchor(effective.perspective), w, h);
    const basis = getHorizonBasis(effective.perspective.horizonAngleDeg);
    const offset = Math.min(w, h) * 0.28;
    return {
      x: clamp((anchorPx.x + basis.u.x * offset) / w, 0.08, 0.92),
      y: clamp((anchorPx.y + basis.u.y * offset) / h, 0.08, 0.92),
    };
  }, [effective.perspective, w, h]);

  if (!overlayVisible) {
    return null;
  }

  const hasGuide = (id: string) =>
    effective.guides.activeGuides.includes(id as (typeof effective.guides.activeGuides)[number]);

  const symCenterDisplay = {
    x: clamp(effective.symmetry.center.x, 0.04, 0.96),
    y: clamp(effective.symmetry.center.y, 0.05, 0.95),
  };

  return (
    <div
      ref={rootRef}
      data-testid="photo-perspective-ruler-overlay"
      data-perspective-mode={effective.perspective.mode}
      data-ruler-locked={effective.locked ? "true" : "false"}
      data-snap-enabled={effective.snapEnabled ? "true" : "false"}
      data-symmetry-enabled={effective.symmetry.enabled ? "true" : "false"}
      data-symmetry-copies={symmetryCopies.length}
      className="pointer-events-none absolute inset-0 z-[18] select-none overflow-hidden"
    >
      <svg
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className="pointer-events-none block h-full w-full"
        style={{ opacity: effective.perspective.opacity }}
        aria-hidden="true"
      >
        {/* Composition guides */}
        {hasGuide("thirds") && (
          <g
            data-testid="persp-ruler-guide-layer-thirds"
            stroke="var(--text-primary)"
            strokeWidth={Math.max(1, w / 1000)}
            strokeOpacity="0.45"
          >
            <line x1={w / 3} y1={0} x2={w / 3} y2={h} />
            <line x1={(w * 2) / 3} y1={0} x2={(w * 2) / 3} y2={h} />
            <line x1={0} y1={h / 3} x2={w} y2={h / 3} />
            <line x1={0} y1={(h * 2) / 3} x2={w} y2={(h * 2) / 3} />
          </g>
        )}

        {hasGuide("phi_grid") && (
          <g
            data-testid="persp-ruler-guide-layer-phi"
            stroke="var(--tone-amber-border)"
            strokeWidth={Math.max(1, w / 950)}
            strokeDasharray={`${Math.max(6, w / 140)} ${Math.max(4, w / 220)}`}
          >
            <line x1={w * PHI_COMPLEMENT} y1={0} x2={w * PHI_COMPLEMENT} y2={h} />
            <line x1={w * PHI_INV} y1={0} x2={w * PHI_INV} y2={h} />
            <line x1={0} y1={h * PHI_COMPLEMENT} x2={w} y2={h * PHI_COMPLEMENT} />
            <line x1={0} y1={h * PHI_INV} x2={w} y2={h * PHI_INV} />
          </g>
        )}

        {hasGuide("diagonal") && (
          <g
            data-testid="persp-ruler-guide-layer-diagonal"
            stroke="var(--text-secondary)"
            strokeWidth={Math.max(1, w / 1050)}
            strokeOpacity="0.55"
          >
            <line x1={0} y1={0} x2={w} y2={h} />
            <line x1={0} y1={h} x2={w} y2={0} />
          </g>
        )}

        {hasGuide("baroque") && (
          <g
            data-testid="persp-ruler-guide-layer-baroque"
            stroke="var(--tone-purple-border)"
            strokeWidth={Math.max(1, w / 1050)}
            strokeDasharray={`${Math.max(4, w / 200)} ${Math.max(4, w / 200)}`}
          >
            <line x1={0} y1={h} x2={w} y2={0} />
            <line x1={0} y1={0} x2={(h * h) / w} y2={h} />
            <line x1={w} y1={h} x2={w - (h * h) / w} y2={0} />
          </g>
        )}

        {spiralGeo && (
          <g
            data-testid="persp-ruler-guide-layer-spiral"
            data-spiral-orientation={spiralGeo.orientation}
            fill="none"
            stroke="var(--tone-amber-fg)"
          >
            {spiralGeo.arcs.map((arc) => (
              <rect
                key={`sq-${arc.index}`}
                x={toViewX(arc.rect.x, w)}
                y={toViewY(arc.rect.y, h)}
                width={toViewX(arc.rect.width, w)}
                height={toViewY(arc.rect.height, h)}
                strokeWidth={Math.max(1, w / 1300)}
                strokeOpacity="0.35"
              />
            ))}
            <path
              d={spiralGeo.arcs
                .map((arc, i) => {
                  const sx = toViewX(arc.startPoint.x, w);
                  const sy = toViewY(arc.startPoint.y, h);
                  const ex = toViewX(arc.endPoint.x, w);
                  const ey = toViewY(arc.endPoint.y, h);
                  const flipX = spiralGeo.orientation === "tl" || spiralGeo.orientation === "bl";
                  const flipY = spiralGeo.orientation === "tl" || spiralGeo.orientation === "tr";
                  const sweep = flipX !== flipY ? 0 : 1;
                  const r = arc.radius;
                  const cmd = `A ${r.toFixed(2)} ${r.toFixed(2)} 0 0 ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`;
                  return i === 0 ? `M ${sx.toFixed(2)} ${sy.toFixed(2)} ${cmd}` : cmd;
                })
                .join(" ")}
              strokeWidth={Math.max(2, w / 650)}
            />
          </g>
        )}

        {/* Manga manuscript frames */}
        {mangaFrames.map((frame) => (
          <g
            key={frame.guideId}
            data-testid={`persp-ruler-guide-layer-${frame.guideId}`}
            data-binding-side={frame.bindingSide}
            fill="none"
          >
            {/* Gutter margin band (ノド側余白) */}
            <rect
              x={frame.gutterPx.x}
              y={frame.gutterPx.y}
              width={frame.gutterPx.width}
              height={frame.gutterPx.height}
              fill="var(--tone-emerald-bg)"
              fillOpacity="0.25"
              stroke="none"
            />
            {/* Paper edge */}
            <rect
              x={frame.paperPx.x}
              y={frame.paperPx.y}
              width={frame.paperPx.width}
              height={frame.paperPx.height}
              stroke="var(--text-muted)"
              strokeWidth={Math.max(1, w / 1200)}
              strokeDasharray={`${Math.max(3, w / 260)} ${Math.max(3, w / 260)}`}
            />
            {/* Bleed (裁ち落とし枠) */}
            <rect
              x={frame.bleedPx.x}
              y={frame.bleedPx.y}
              width={frame.bleedPx.width}
              height={frame.bleedPx.height}
              stroke="var(--tone-cyan-border)"
              strokeWidth={Math.max(1.5, w / 900)}
            />
            {/* Trim (仕上がり枠) */}
            <rect
              x={frame.trimPx.x}
              y={frame.trimPx.y}
              width={frame.trimPx.width}
              height={frame.trimPx.height}
              stroke="var(--status-ok)"
              strokeWidth={Math.max(2, w / 720)}
            />
            {/* Inner live frame (基本内枠) */}
            <rect
              x={frame.innerPx.x}
              y={frame.innerPx.y}
              width={frame.innerPx.width}
              height={frame.innerPx.height}
              stroke="var(--tone-emerald-fg)"
              strokeWidth={Math.max(1.5, w / 900)}
              strokeDasharray={`${Math.max(8, w / 140)} ${Math.max(4, w / 260)}`}
            />
          </g>
        ))}

        {/* Perspective ruler rays, verticals, and horizon line */}
        {effective.perspective.mode !== "off" && (
          <g data-testid="persp-ruler-perspective-layer">
            {perspGeo.vpRays.map((ray) => (
              <line
                key={`vp-ray-${ray.vpId}-${ray.p0.x.toFixed(4)}-${ray.p0.y.toFixed(4)}-${ray.p1.x.toFixed(4)}-${ray.p1.y.toFixed(4)}`}
                x1={toViewX(ray.p0.x, w)}
                y1={toViewY(ray.p0.y, h)}
                x2={toViewX(ray.p1.x, w)}
                y2={toViewY(ray.p1.y, h)}
                stroke={ray.vpId === "vp3" ? "var(--axis-z-fg)" : colorMeta.strokeVar}
                strokeWidth={Math.max(1, w / 1200)}
                strokeOpacity="0.65"
              />
            ))}
            {perspGeo.verticalGuides.map((seg) => (
              <line
                key={`v-guide-${seg.p0.x.toFixed(4)}-${seg.p0.y.toFixed(4)}-${seg.p1.x.toFixed(4)}-${seg.p1.y.toFixed(4)}`}
                x1={toViewX(seg.p0.x, w)}
                y1={toViewY(seg.p0.y, h)}
                x2={toViewX(seg.p1.x, w)}
                y2={toViewY(seg.p1.y, h)}
                stroke="var(--axis-y-fg)"
                strokeWidth={Math.max(1, w / 1300)}
                strokeDasharray={`${Math.max(6, w / 160)} ${Math.max(5, w / 190)}`}
                strokeOpacity="0.55"
              />
            ))}
            {perspGeo.horizonLine && (
              <line
                data-testid="persp-ruler-horizon-line"
                x1={toViewX(perspGeo.horizonLine.p0.x, w)}
                y1={toViewY(perspGeo.horizonLine.p0.y, h)}
                x2={toViewX(perspGeo.horizonLine.p1.x, w)}
                y2={toViewY(perspGeo.horizonLine.p1.y, h)}
                stroke="var(--axis-x-fg)"
                strokeWidth={Math.max(2, w / 640)}
              />
            )}
          </g>
        )}

        {/* Active snap preview ray & snapped marker */}
        {hoverSnap?.segment && (
          <g data-testid="persp-ruler-snap-preview">
            <line
              x1={toViewX(hoverSnap.segment.p0.x, w)}
              y1={toViewY(hoverSnap.segment.p0.y, h)}
              x2={toViewX(hoverSnap.segment.p1.x, w)}
              y2={toViewY(hoverSnap.segment.p1.y, h)}
              stroke="var(--accent-focus)"
              strokeWidth={Math.max(2.5, w / 520)}
            />
            <circle
              cx={toViewX(hoverSnap.point.x, w)}
              cy={toViewY(hoverSnap.point.y, h)}
              r={Math.max(6, w / 220)}
              fill="var(--accent-tint)"
              stroke="var(--accent-focus)"
              strokeWidth={Math.max(2, w / 720)}
            />
          </g>
        )}

        {/* Symmetry axes & deterministic stroke copies */}
        {effective.symmetry.enabled && (
          <g data-testid="persp-ruler-symmetry-layer">
            {symmetryAxes.map((axis) => (
              <line
                key={`sym-axis-${axis.index}`}
                x1={toViewX(axis.p0.x, w)}
                y1={toViewY(axis.p0.y, h)}
                x2={toViewX(axis.p1.x, w)}
                y2={toViewY(axis.p1.y, h)}
                stroke={axis.primary ? "var(--tone-purple-border)" : "var(--tone-purple-icon)"}
                strokeWidth={axis.primary ? Math.max(2, w / 660) : Math.max(1, w / 1200)}
                strokeDasharray={
                  axis.primary ? undefined : `${Math.max(5, w / 180)} ${Math.max(4, w / 200)}`
                }
              />
            ))}
            {symmetryCopies.map((copy) => {
              const pts = copy.points
                .map((p) => `${toViewX(p.x, w).toFixed(1)},${toViewY(p.y, h).toFixed(1)}`)
                .join(" ");
              return (
                <polyline
                  key={`sym-copy-${copy.index}`}
                  data-testid={`persp-ruler-sym-copy-${copy.index}`}
                  points={pts}
                  fill="none"
                  stroke={copy.mirrored ? "var(--tone-amber-fg)" : "var(--tone-purple-fg)"}
                  strokeWidth={Math.max(1.8, w / 760)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeOpacity={copy.index === 0 ? "0.95" : "0.72"}
                />
              );
            })}
          </g>
        )}
      </svg>

      {/* Interactive Vanishing Point Handles (clamped edge chips when off-canvas) */}
      {effective.perspective.mode !== "off" &&
        perspGeo.handleMarkers.map((marker) => (
          <button
            key={marker.id}
            type="button"
            data-testid={`persp-ruler-vp-handle-${marker.id}`}
            data-off-canvas={marker.offCanvas ? "true" : "false"}
            data-locked={isLockedOrDisabled ? "true" : "false"}
            data-viewport-control="true"
            disabled={isLockedOrDisabled}
            aria-label={`${marker.label} 消失点ハンドル (${marker.actual.x.toFixed(2)}, ${marker.actual.y.toFixed(2)})`}
            title={
              isLockedOrDisabled
                ? `${marker.label} はロック中です（スナップは維持）`
                : `${marker.label} をドラッグして移動（Escでキャンセル）`
            }
            onPointerDown={(ev) => startHandleDrag(marker.id, ev)}
            onPointerUp={handlePointerRelease}
            onPointerCancel={handleLostCapture}
            onLostPointerCapture={handleLostCapture}
            style={{
              left: `${marker.display.x * 100}%`,
              top: `${marker.display.y * 100}%`,
              transform:
                marker.display.x <= 0.08
                  ? "translate(0%, -50%)"
                  : marker.display.x >= 0.92
                    ? "translate(-100%, -50%)"
                    : "translate(-50%, -50%)",
            }}
            className={`pointer-events-auto absolute flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums shadow-sm transition-colors ${
              isLockedOrDisabled
                ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-muted)]"
                : marker.offCanvas
                  ? "cursor-grab border-[var(--tone-amber-border)] bg-[var(--canvas-hud-bg)] text-[var(--tone-amber-fg)] active:cursor-grabbing"
                  : "cursor-grab border-[var(--accent-focus)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-fg)] active:cursor-grabbing"
            }`}
          >
            <span>{marker.label}</span>
            {marker.offCanvas && <span>場外</span>}
          </button>
        ))}

      {/* Horizon Angle Drag Handle */}
      {effective.perspective.mode !== "off" && horizonHandlePos && (
        <button
          type="button"
          data-testid="persp-ruler-horizon-handle"
          data-locked={isLockedOrDisabled ? "true" : "false"}
          data-viewport-control="true"
          disabled={isLockedOrDisabled}
          aria-label={`アイレベル水平線ハンドル (${effective.perspective.horizonAngleDeg}度)`}
          title={
            isLockedOrDisabled
              ? "水平線はロック中です"
              : "ドラッグして水平線角度を調整（-45°〜+45°）"
          }
          onPointerDown={(ev) => startHandleDrag("horizon", ev)}
          onPointerUp={handlePointerRelease}
          onPointerCancel={handleLostCapture}
          onLostPointerCapture={handleLostCapture}
          style={{
            left: `${horizonHandlePos.x * 100}%`,
            top: `${horizonHandlePos.y * 100}%`,
            transform: "translate(-50%, -50%)",
          }}
          className={`pointer-events-auto absolute whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums shadow-sm ${
            isLockedOrDisabled
              ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-muted)]"
              : "cursor-grab border-[var(--axis-x-fg)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-fg)] active:cursor-grabbing"
          }`}
        >
          EL {effective.perspective.horizonAngleDeg.toFixed(1)}°
        </button>
      )}

      {/* Symmetry Center Handle */}
      {effective.symmetry.enabled && (
        <button
          type="button"
          data-testid="persp-ruler-sym-center-handle"
          data-locked={isLockedOrDisabled ? "true" : "false"}
          data-viewport-control="true"
          disabled={isLockedOrDisabled}
          aria-label={`対称定規中心ハンドル (${effective.symmetry.center.x.toFixed(2)}, ${effective.symmetry.center.y.toFixed(2)})`}
          title={isLockedOrDisabled ? "対称中心はロック中です" : "ドラッグして対称中心を移動"}
          onPointerDown={(ev) => startHandleDrag("sym_center", ev)}
          onPointerUp={handlePointerRelease}
          onPointerCancel={handleLostCapture}
          onLostPointerCapture={handleLostCapture}
          style={{
            left: `${symCenterDisplay.x * 100}%`,
            top: `${symCenterDisplay.y * 100}%`,
            transform: "translate(-50%, -50%)",
          }}
          className={`pointer-events-auto absolute flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold shadow-sm ${
            isLockedOrDisabled
              ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-muted)]"
              : "cursor-grab border-[var(--tone-purple-border)] bg-[var(--canvas-hud-bg)] text-[var(--tone-purple-fg)] active:cursor-grabbing"
          }`}
        >
          対
        </button>
      )}

      {/* Compact HUD badge for active snap axis */}
      {hoverSnap?.axisLabel && (
        <div
          data-testid="persp-ruler-snap-hud"
          className="pointer-events-none absolute top-2 left-2 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--canvas-hud-fg)] tabular-nums"
        >
          吸着: {hoverSnap.axisLabel}（{hoverSnap.distancePx.toFixed(1)}px）
        </div>
      )}
    </div>
  );
}
