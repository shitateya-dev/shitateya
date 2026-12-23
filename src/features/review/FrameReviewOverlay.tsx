import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  attachActiveDragWindowGuards,
  isPrimaryPointerEvent,
  tryReleasePointerCaptureSafe,
  trySetPointerCaptureSafe,
} from "../../app/studioCanvasPointerGuards";
import type { MonitorCanvasRect } from "../timeline/monitorTransformMath";
import {
  type FrameReviewAnnotation,
  type FrameReviewColorToken,
  type FrameReviewDrawingTool,
  type FrameReviewOnionSkinConfig,
  type FrameReviewShape,
  type FrameReviewTool,
  isDrawingTool,
  normalizeDrawnShape,
  resolveColorCssVar,
  resolveVisibleAnnotationsAtFrame,
} from "./frameReviewEngine";

export interface FrameReviewOverlayProps {
  readonly enabled: boolean;
  readonly canvasRect: MonitorCanvasRect;
  readonly currentFrame: number;
  readonly annotations: readonly FrameReviewAnnotation[];
  readonly onionSkin: FrameReviewOnionSkinConfig;
  readonly activeTool: FrameReviewTool;
  readonly activeColorToken: FrameReviewColorToken;
  readonly selectedAnnotationId: string | null;
  readonly pendingShape: FrameReviewShape | null;
  readonly onCompleteShape: (shape: FrameReviewShape) => void;
  readonly onSelectAnnotation: (annotationId: string) => void;
  readonly onCancelPending?: () => void;
}

interface ActiveDrawSession {
  readonly pointerId: number;
  readonly tool: FrameReviewDrawingTool;
  readonly startX: number;
  readonly startY: number;
  readonly currentX: number;
  readonly currentY: number;
  readonly points: Array<{ readonly x: number; readonly y: number }>;
  readonly captureTarget: Element | null;
}

const VIEWBOX_H = 1000;

function toNormalizedCoords(
  clientX: number,
  clientY: number,
  element: Element,
): { readonly x: number; readonly y: number } | null {
  const rect = element.getBoundingClientRect();
  if (
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return null;
  }
  const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function buildPolylinePointsAttr(
  points: readonly { readonly x: number; readonly y: number }[],
  viewBoxW: number,
): string {
  return points
    .map((p) => `${(p.x * viewBoxW).toFixed(1)},${(p.y * VIEWBOX_H).toFixed(1)}`)
    .join(" ");
}

function renderShapeGraphic(params: {
  readonly viewBoxW: number;
  readonly shape: FrameReviewShape;
  readonly color: string;
  readonly pinLabel: string | null;
  readonly isSelected: boolean;
  readonly isOnion: boolean;
  readonly isDraft?: boolean;
  readonly opacity: number;
  readonly markerId: string;
  readonly testId?: string;
  readonly onSelect?: () => void;
}) {
  const {
    viewBoxW,
    shape,
    color,
    pinLabel,
    isSelected,
    isOnion,
    isDraft,
    opacity,
    markerId,
    testId,
    onSelect,
  } = params;
  const strokeWidth = isSelected ? 6 : isDraft ? 4.5 : 4;
  const dash = isOnion ? "14 10" : isDraft ? "10 8" : undefined;
  const interactive = !isOnion && !isDraft && Boolean(onSelect);
  const pointerClass = interactive ? "cursor-pointer pointer-events-auto" : "pointer-events-none";
  const badgeRadius = isSelected ? 22 : 18;
  const interactiveAttrs = interactive
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-label": pinLabel ? `注釈 #${pinLabel} を選択` : "注釈を選択",
        onClick: onSelect,
        onKeyDown: (event: ReactKeyboardEvent) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect?.();
          }
        },
      }
    : {};

  const renderBadge = (cxNorm: number, cyNorm: number) => {
    if (!pinLabel) return null;
    const cx = Math.max(badgeRadius + 4, Math.min(viewBoxW - badgeRadius - 4, cxNorm * viewBoxW));
    const cy = Math.max(badgeRadius + 4, Math.min(VIEWBOX_H - badgeRadius - 4, cyNorm * VIEWBOX_H));
    return (
      <g className={pointerClass} {...interactiveAttrs}>
        {isSelected && (
          <circle
            cx={cx}
            cy={cy}
            r={badgeRadius + 7}
            fill="none"
            stroke="var(--canvas-hud-fg)"
            strokeWidth={3.5}
          />
        )}
        <circle
          cx={cx}
          cy={cy}
          r={badgeRadius}
          fill={color}
          stroke="var(--canvas-hud-fg)"
          strokeWidth={2.5}
        />
        <text
          x={cx}
          y={cy + 7}
          textAnchor="middle"
          fontSize={20}
          fontWeight={700}
          fill="var(--canvas-hud-fg)"
          className="select-none"
        >
          {pinLabel}
        </text>
      </g>
    );
  };

  return (
    <g
      data-testid={testId}
      data-shape-kind={shape.kind}
      data-onion={isOnion ? "true" : "false"}
      data-selected={isSelected ? "true" : "false"}
      opacity={opacity}
      className={isOnion ? "pointer-events-none" : undefined}
    >
      {shape.kind === "arrow" && (
        <g className={pointerClass} {...interactiveAttrs}>
          {isSelected && (
            <line
              x1={shape.fromX * viewBoxW}
              y1={shape.fromY * VIEWBOX_H}
              x2={shape.toX * viewBoxW}
              y2={shape.toY * VIEWBOX_H}
              stroke="var(--canvas-hud-fg)"
              strokeWidth={strokeWidth + 5}
              strokeLinecap="round"
            />
          )}
          <line
            x1={shape.fromX * viewBoxW}
            y1={shape.fromY * VIEWBOX_H}
            x2={shape.toX * viewBoxW}
            y2={shape.toY * VIEWBOX_H}
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={dash}
            strokeLinecap="round"
            markerEnd={`url(#${markerId})`}
          />
          {renderBadge(shape.fromX, shape.fromY)}
        </g>
      )}
      {shape.kind === "rect" && (
        <g className={pointerClass} {...interactiveAttrs}>
          {isSelected && (
            <rect
              x={shape.x * viewBoxW}
              y={shape.y * VIEWBOX_H}
              width={Math.max(1, shape.w * viewBoxW)}
              height={Math.max(1, shape.h * VIEWBOX_H)}
              fill="none"
              stroke="var(--canvas-hud-fg)"
              strokeWidth={strokeWidth + 5}
            />
          )}
          <rect
            x={shape.x * viewBoxW}
            y={shape.y * VIEWBOX_H}
            width={Math.max(1, shape.w * viewBoxW)}
            height={Math.max(1, shape.h * VIEWBOX_H)}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={dash}
          />
          {renderBadge(shape.x, shape.y)}
        </g>
      )}
      {shape.kind === "ellipse" && (
        <g className={pointerClass} {...interactiveAttrs}>
          {isSelected && (
            <ellipse
              cx={(shape.x + shape.w / 2) * viewBoxW}
              cy={(shape.y + shape.h / 2) * VIEWBOX_H}
              rx={Math.max(1, (shape.w / 2) * viewBoxW)}
              ry={Math.max(1, (shape.h / 2) * VIEWBOX_H)}
              fill="none"
              stroke="var(--canvas-hud-fg)"
              strokeWidth={strokeWidth + 5}
            />
          )}
          <ellipse
            cx={(shape.x + shape.w / 2) * viewBoxW}
            cy={(shape.y + shape.h / 2) * VIEWBOX_H}
            rx={Math.max(1, (shape.w / 2) * viewBoxW)}
            ry={Math.max(1, (shape.h / 2) * VIEWBOX_H)}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={dash}
          />
          {renderBadge(shape.x, shape.y)}
        </g>
      )}
      {shape.kind === "freehand" && (
        <g className={pointerClass} {...interactiveAttrs}>
          {isSelected && (
            <polyline
              points={buildPolylinePointsAttr(shape.points, viewBoxW)}
              fill="none"
              stroke="var(--canvas-hud-fg)"
              strokeWidth={strokeWidth + 5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          <polyline
            points={buildPolylinePointsAttr(shape.points, viewBoxW)}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={dash}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {shape.points.length > 0 && renderBadge(shape.points[0].x, shape.points[0].y)}
        </g>
      )}
      {shape.kind === "pin" && renderBadge(shape.x, shape.y)}
    </g>
  );
}

export function FrameReviewOverlay({
  enabled,
  canvasRect,
  currentFrame,
  annotations,
  onionSkin,
  activeTool,
  activeColorToken,
  selectedAnnotationId,
  pendingShape,
  onCompleteShape,
  onSelectAnnotation,
  onCancelPending: _onCancelPending,
}: FrameReviewOverlayProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const drawSessionRef = useRef<ActiveDrawSession | null>(null);
  const cleanupDragGuardsRef = useRef<(() => void) | null>(null);
  const [draftShape, setDraftShape] = useState<FrameReviewShape | null>(null);
  const markerIdPrefix = useId().replace(/:/g, "");

  const cancelActiveDraw = useCallback(() => {
    const cleanup = cleanupDragGuardsRef.current;
    cleanupDragGuardsRef.current = null;
    cleanup?.();
    const session = drawSessionRef.current;
    if (session) {
      tryReleasePointerCaptureSafe(session.captureTarget, session.pointerId);
      drawSessionRef.current = null;
    }
    setDraftShape(null);
  }, []);

  // Reset active drag safely when disabled, tool changes, or view rect shrinks to zero
  useEffect(() => {
    if (!enabled || !isDrawingTool(activeTool) || canvasRect.width <= 0 || canvasRect.height <= 0) {
      cancelActiveDraw();
    }
  }, [activeTool, canvasRect.height, canvasRect.width, cancelActiveDraw, enabled]);

  useEffect(() => () => cancelActiveDraw(), [cancelActiveDraw]);

  const visibleItems = useMemo(
    () => resolveVisibleAnnotationsAtFrame(annotations, currentFrame, onionSkin),
    [annotations, currentFrame, onionSkin],
  );

  const drawingActive = enabled && isDrawingTool(activeTool);

  const finalizeActiveDraw = useCallback(
    (clientX?: number, clientY?: number) => {
      const cleanup = cleanupDragGuardsRef.current;
      cleanupDragGuardsRef.current = null;
      cleanup?.();
      const session = drawSessionRef.current;
      if (!session) return;
      const el = overlayRef.current;
      const pt =
        el && clientX !== undefined && clientY !== undefined
          ? toNormalizedCoords(clientX, clientY, el)
          : null;
      const endPt = pt ?? { x: session.currentX, y: session.currentY };
      const finalPoints =
        session.tool === "freehand" && pt ? [...session.points, pt] : session.points;
      const finalized = normalizeDrawnShape(
        session.tool,
        { x: session.startX, y: session.startY },
        endPt,
        session.tool === "freehand" ? finalPoints : undefined,
      );
      tryReleasePointerCaptureSafe(session.captureTarget, session.pointerId);
      drawSessionRef.current = null;
      setDraftShape(null);
      if (finalized) {
        onCompleteShape(finalized);
      }
    },
    [onCompleteShape],
  );

  const updateActiveDrawPoint = useCallback((clientX: number, clientY: number) => {
    const session = drawSessionRef.current;
    if (!session) return;
    const el = overlayRef.current;
    if (!el) return;
    const pt = toNormalizedCoords(clientX, clientY, el);
    if (!pt) return;

    if (session.tool === "freehand") {
      const prev = session.points[session.points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.0025) {
        session.points.push(pt);
      }
      const nextSession: ActiveDrawSession = {
        ...session,
        currentX: pt.x,
        currentY: pt.y,
      };
      drawSessionRef.current = nextSession;
      if (nextSession.points.length >= 2) {
        setDraftShape({ kind: "freehand", points: [...nextSession.points] });
      }
      return;
    }

    const nextSession: ActiveDrawSession = {
      ...session,
      currentX: pt.x,
      currentY: pt.y,
    };
    drawSessionRef.current = nextSession;
    setDraftShape(
      normalizeDrawnShape(nextSession.tool, { x: nextSession.startX, y: nextSession.startY }, pt),
    );
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!drawingActive || !isDrawingTool(activeTool)) return;
      if (!isPrimaryPointerEvent(event)) return;
      if (drawSessionRef.current !== null) return;
      const el = overlayRef.current;
      if (!el) return;
      const pt = toNormalizedCoords(event.clientX, event.clientY, el);
      if (!pt) return;

      event.preventDefault();
      event.stopPropagation();

      if (activeTool === "pin") {
        const pinShape = normalizeDrawnShape("pin", pt, pt);
        if (pinShape) onCompleteShape(pinShape);
        return;
      }

      trySetPointerCaptureSafe(event.currentTarget, event.pointerId);
      drawSessionRef.current = {
        pointerId: event.pointerId,
        tool: activeTool,
        startX: pt.x,
        startY: pt.y,
        currentX: pt.x,
        currentY: pt.y,
        points: [pt],
        captureTarget: event.currentTarget,
      };
      // Register LIFO Escape / blur / window pointer fallbacks once per drag session.
      // Escape cancels ONLY the active drag and never dismisses an existing pending draft form.
      cleanupDragGuardsRef.current?.();
      cleanupDragGuardsRef.current = attachActiveDragWindowGuards({
        onEscapeCancel: () => cancelActiveDraw(),
        onBlurCancel: () => cancelActiveDraw(),
        onPointerMove: (winEvent) => {
          const active = drawSessionRef.current;
          if (!active || active.pointerId !== winEvent.pointerId) return;
          updateActiveDrawPoint(winEvent.clientX, winEvent.clientY);
        },
        onPointerUp: (winEvent) => {
          const active = drawSessionRef.current;
          if (!active || active.pointerId !== winEvent.pointerId) return;
          finalizeActiveDraw(winEvent.clientX, winEvent.clientY);
        },
        onPointerCancel: (winEvent) => {
          const active = drawSessionRef.current;
          if (!active || active.pointerId !== winEvent.pointerId) return;
          cancelActiveDraw();
        },
      });
      setDraftShape(normalizeDrawnShape(activeTool, pt, pt, [pt]));
    },
    [
      activeTool,
      cancelActiveDraw,
      drawingActive,
      finalizeActiveDraw,
      onCompleteShape,
      updateActiveDrawPoint,
    ],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = drawSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      event.preventDefault();
      updateActiveDrawPoint(event.clientX, event.clientY);
    },
    [updateActiveDrawPoint],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = drawSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      finalizeActiveDraw(event.clientX, event.clientY);
    },
    [finalizeActiveDraw],
  );

  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = drawSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      cancelActiveDraw();
    },
    [cancelActiveDraw],
  );

  const handleLostPointerCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = drawSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      cancelActiveDraw();
    },
    [cancelActiveDraw],
  );

  if (!enabled) return null;

  const hasValidRect = canvasRect.width > 0 && canvasRect.height > 0;
  const viewBoxW = hasValidRect
    ? Math.max(200, Math.round(VIEWBOX_H * (canvasRect.width / canvasRect.height)))
    : VIEWBOX_H;
  const overlayStyle = hasValidRect
    ? {
        left: `${Math.round(canvasRect.left ?? 0)}px`,
        top: `${Math.round(canvasRect.top ?? 0)}px`,
        width: `${Math.round(canvasRect.width)}px`,
        height: `${Math.round(canvasRect.height)}px`,
      }
    : { inset: 0 };

  const activeColor = resolveColorCssVar(activeColorToken);
  const arrowColors: readonly FrameReviewColorToken[] = ["danger", "warn", "info", "ok", "accent"];

  return (
    <div
      ref={overlayRef}
      data-testid="frame-review-overlay"
      data-review-tool={activeTool}
      data-review-drawing={drawingActive ? "true" : "false"}
      data-visible-count={String(visibleItems.length)}
      style={overlayStyle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      className={`absolute z-[18] select-none overflow-hidden ${
        drawingActive ? "cursor-crosshair pointer-events-auto touch-none" : "pointer-events-none"
      }`}
    >
      <svg
        viewBox={`0 0 ${viewBoxW} ${VIEWBOX_H}`}
        preserveAspectRatio="none"
        className="block h-full w-full"
        role="img"
        aria-label="フレーム注釈オーバーレイ"
      >
        <defs>
          {arrowColors.map((tok) => (
            <marker
              key={tok}
              id={`${markerIdPrefix}-arrow-${tok}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={resolveColorCssVar(tok)} />
            </marker>
          ))}
        </defs>

        {visibleItems.map((item) => {
          const ann = item.annotation;
          const isSelected = ann.id === selectedAnnotationId && item.mode === "current";
          return (
            <g key={`${item.mode}-${ann.id}`}>
              {renderShapeGraphic({
                viewBoxW,
                shape: ann.shape,
                color: resolveColorCssVar(ann.colorToken),
                pinLabel: String(ann.pinNumber),
                isSelected,
                isOnion: item.mode === "onion",
                opacity: item.opacity,
                markerId: `${markerIdPrefix}-arrow-${ann.colorToken}`,
                testId: `frame-review-shape-${ann.id}`,
                onSelect: () => onSelectAnnotation(ann.id),
              })}
            </g>
          );
        })}

        {pendingShape &&
          renderShapeGraphic({
            viewBoxW,
            shape: pendingShape,
            color: activeColor,
            pinLabel: "+",
            isSelected: false,
            isOnion: false,
            isDraft: true,
            opacity: 0.92,
            markerId: `${markerIdPrefix}-arrow-${activeColorToken}`,
            testId: "frame-review-pending-shape",
          })}

        {draftShape &&
          renderShapeGraphic({
            viewBoxW,
            shape: draftShape,
            color: activeColor,
            pinLabel: null,
            isSelected: false,
            isOnion: false,
            isDraft: true,
            opacity: 0.85,
            markerId: `${markerIdPrefix}-arrow-${activeColorToken}`,
            testId: "frame-review-draft-shape",
          })}
      </svg>
    </div>
  );
}
