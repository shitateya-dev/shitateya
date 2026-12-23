import { GripHorizontal, RotateCw } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  tryReleasePointerCaptureSafe,
  trySetPointerCaptureSafe,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type {
  ClipTransformDto,
  SubtitleCueDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  type ActiveMonitorDragSession,
  beginClipTransformDragSession,
  beginSubtitleVerticalDragSession,
  buildResetClipTransform,
  type ClipCornerHandleId,
  computeClipScreenBoundingBox,
  computeSubtitleScreenBox,
  evaluateClipTransformAtPlayhead,
  formatMonitorTransformHud,
  getSubtitleBaseAnchorY,
  type MonitorCanvasRect,
  type Point2D,
  stepClipTransformDragSession,
  stepSubtitleVerticalDragSession,
} from "./monitorTransformMath";
import { evaluateClipWorldTransformAtMs } from "./parentAnchorMath";

const CORNER_HANDLE_META: readonly {
  readonly id: ClipCornerHandleId;
  readonly label: string;
  readonly cursor: string;
}[] = [
  { id: "nw", label: "左上ハンドルで拡大縮小", cursor: "nwse-resize" },
  { id: "ne", label: "右上ハンドルで拡大縮小", cursor: "nesw-resize" },
  { id: "sw", label: "左下ハンドルで拡大縮小", cursor: "nesw-resize" },
  { id: "se", label: "右下ハンドルで拡大縮小", cursor: "nwse-resize" },
];

export interface MonitorTransformOverlayProps {
  readonly enabled: boolean;
  readonly canvasRect: MonitorCanvasRect;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly playheadMs: number;
  readonly timeline?: TimelineSnapshotDto_Serialize | null;
  readonly selectedClip: TimelineClipDto_Serialize | null;
  readonly activeSubtitleCues: readonly SubtitleCueDto[];
  readonly selectedSubtitleCueId?: string | null;
  readonly onPreviewClipTransform?: (transform: ClipTransformDto | null) => void;
  readonly onCommitClipTransform: (next: ClipTransformDto) => void | Promise<void>;
  readonly onPreviewSubtitleCue?: (cue: SubtitleCueDto | null) => void;
  readonly onCommitSubtitleCue: (next: SubtitleCueDto) => void | Promise<void>;
  readonly onSelectSubtitleCue?: (cueId: string) => void;
}

export interface MonitorOverlayPointerController {
  startClipDrag: (
    mode: "move" | ClipCornerHandleId | "rotate",
    pointer: Point2D,
  ) => ActiveMonitorDragSession | null;
  startSubtitleDrag: (cue: SubtitleCueDto, pointer: Point2D) => ActiveMonitorDragSession;
  moveDrag: (
    pointer: Point2D,
    modifiers?: { readonly shiftKey?: boolean; readonly altKey?: boolean },
  ) => ActiveMonitorDragSession | null;
  endDrag: () => ActiveMonitorDragSession | null;
  cancelDrag: () => ActiveMonitorDragSession | null;
  resetSelectedClip: () => ClipTransformDto | null;
  getSession: () => ActiveMonitorDragSession | null;
}

/**
 * Pure controller driving `MonitorTransformOverlay` pointerdown -> pointermove -> pointerup
 * lifecycle, shared identically between live browser interactions and headless scenario tests.
 */
export function createMonitorOverlayPointerController(params: {
  readonly getContext: () => {
    readonly canvasRect: MonitorCanvasRect;
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly playheadMs: number;
    readonly selectedClip: TimelineClipDto_Serialize | null;
  };
  readonly onSessionChange?: (session: ActiveMonitorDragSession | null) => void;
  readonly onPreviewClipTransform?: (transform: ClipTransformDto | null) => void;
  readonly onCommitClipTransform: (next: ClipTransformDto) => void | Promise<void>;
  readonly onPreviewSubtitleCue?: (cue: SubtitleCueDto | null) => void;
  readonly onCommitSubtitleCue: (next: SubtitleCueDto) => void | Promise<void>;
  readonly onSelectSubtitleCue?: (cueId: string) => void;
  readonly liveCommitIntervalMs?: number;
}): MonitorOverlayPointerController {
  let session: ActiveMonitorDragSession | null = null;
  let lastLiveCommitTs = 0;
  // Default to committing once on pointerup so a single drag creates one Undo entry.
  // Callers may still opt into live commits by passing a finite `liveCommitIntervalMs`.
  const liveCommitIntervalMs =
    params.liveCommitIntervalMs === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, params.liveCommitIntervalMs);

  const emitSession = (next: ActiveMonitorDragSession | null) => {
    session = next;
    params.onSessionChange?.(next);
  };

  return {
    startClipDrag(mode, pointer) {
      const ctx = params.getContext();
      if (!ctx.selectedClip) return null;
      const next = beginClipTransformDragSession({
        mode,
        clip: ctx.selectedClip,
        playheadMs: ctx.playheadMs,
        canvasRect: ctx.canvasRect,
        frameWidth: ctx.frameWidth,
        frameHeight: ctx.frameHeight,
        pointer,
      });
      lastLiveCommitTs = 0;
      emitSession(next);
      return next;
    },

    startSubtitleDrag(cue, pointer) {
      const ctx = params.getContext();
      params.onSelectSubtitleCue?.(cue.id);
      const next = beginSubtitleVerticalDragSession({
        cue,
        canvasRect: ctx.canvasRect,
        playheadMs: ctx.playheadMs,
        pointer,
      });
      lastLiveCommitTs = 0;
      emitSession(next);
      return next;
    },

    moveDrag(pointer, modifiers) {
      if (!session) return null;
      const ctx = params.getContext();
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();

      if (session.kind === "clip") {
        const next = stepClipTransformDragSession(session, {
          pointer,
          canvasRect: ctx.canvasRect,
          frameWidth: ctx.frameWidth,
          frameHeight: ctx.frameHeight,
          shiftKey: modifiers?.shiftKey,
          altKey: modifiers?.altKey,
        });
        if (!isFiniteClipTransform(next.currentTransform)) return session;
        emitSession(next);
        params.onPreviewClipTransform?.(next.currentTransform);
        if (next.hasMoved && now - lastLiveCommitTs >= liveCommitIntervalMs) {
          lastLiveCommitTs = now;
          void params.onCommitClipTransform(next.currentTransform);
        }
        return next;
      }

      const next = stepSubtitleVerticalDragSession(session, {
        pointer,
        canvasRect: ctx.canvasRect,
        altKey: modifiers?.altKey,
      });
      if (!isFiniteSubtitleOffset(next.currentCue)) return session;
      emitSession(next);
      params.onPreviewSubtitleCue?.(next.currentCue);
      if (next.hasMoved && now - lastLiveCommitTs >= liveCommitIntervalMs) {
        lastLiveCommitTs = now;
        void params.onCommitSubtitleCue(next.currentCue);
      }
      return next;
    },

    endDrag() {
      const finished = session;
      if (!finished) return null;
      emitSession(null);
      if (finished.kind === "clip") {
        params.onPreviewClipTransform?.(null);
        if (finished.hasMoved && isFiniteClipTransform(finished.currentTransform)) {
          void params.onCommitClipTransform(finished.currentTransform);
        }
      } else {
        params.onPreviewSubtitleCue?.(null);
        if (finished.hasMoved && isFiniteSubtitleOffset(finished.currentCue)) {
          void params.onCommitSubtitleCue(finished.currentCue);
        }
      }
      return finished;
    },

    cancelDrag() {
      const cancelled = session;
      if (!cancelled) return null;
      emitSession(null);
      if (cancelled.kind === "clip") {
        params.onPreviewClipTransform?.(null);
      } else {
        params.onPreviewSubtitleCue?.(null);
      }
      return cancelled;
    },

    resetSelectedClip() {
      const ctx = params.getContext();
      if (!ctx.selectedClip) return null;
      const reset = buildResetClipTransform(ctx.selectedClip.transform);
      params.onPreviewClipTransform?.(null);
      void params.onCommitClipTransform(reset);
      return reset;
    },

    getSession() {
      return session;
    },
  };
}

function isFiniteClipTransform(transform: ClipTransformDto): boolean {
  return (
    Number.isFinite(transform.panX ?? 0) &&
    Number.isFinite(transform.panY ?? 0) &&
    Number.isFinite(transform.zoom ?? 1) &&
    Number.isFinite(transform.rotationDeg ?? 0)
  );
}

function isFiniteSubtitleOffset(cue: SubtitleCueDto): boolean {
  return Number.isFinite(cue.style.offsetY ?? 0) && Number.isFinite(cue.style.offsetX ?? 0);
}

function clampSubtitleOffsetY(value: number): number {
  return Math.max(-1, Math.min(1, Math.round(value * 10000) / 10000));
}

export function MonitorTransformOverlay({
  enabled,
  canvasRect,
  frameWidth,
  frameHeight,
  playheadMs,
  timeline = null,
  selectedClip,
  activeSubtitleCues,
  selectedSubtitleCueId = null,
  onPreviewClipTransform,
  onCommitClipTransform,
  onPreviewSubtitleCue,
  onCommitSubtitleCue,
  onSelectSubtitleCue,
}: MonitorTransformOverlayProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const resetHudTimerRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const capturedTargetRef = useRef<{
    readonly target: HTMLElement;
    readonly pointerId: number;
  } | null>(null);
  const unregisterModalEscapeRef = useRef<(() => void) | null>(null);
  const cleanupWindowListenersRef = useRef<(() => void) | null>(null);
  const [dragSession, setDragSession] = useState<ActiveMonitorDragSession | null>(null);
  const [resetHudText, setResetHudText] = useState<string | null>(null);

  const clearResetHud = useCallback(() => {
    if (resetHudTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(resetHudTimerRef.current);
      resetHudTimerRef.current = null;
    }
    setResetHudText(null);
  }, []);

  const latestPropsRef = useRef({
    canvasRect,
    frameWidth,
    frameHeight,
    playheadMs,
    selectedClip,
    onPreviewClipTransform,
    onCommitClipTransform,
    onPreviewSubtitleCue,
    onCommitSubtitleCue,
    onSelectSubtitleCue,
  });
  latestPropsRef.current = {
    canvasRect,
    frameWidth,
    frameHeight,
    playheadMs,
    selectedClip,
    onPreviewClipTransform,
    onCommitClipTransform,
    onPreviewSubtitleCue,
    onCommitSubtitleCue,
    onSelectSubtitleCue,
  };

  const controllerRef = useRef<MonitorOverlayPointerController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createMonitorOverlayPointerController({
      getContext: () => ({
        canvasRect: latestPropsRef.current.canvasRect,
        frameWidth: latestPropsRef.current.frameWidth,
        frameHeight: latestPropsRef.current.frameHeight,
        playheadMs: latestPropsRef.current.playheadMs,
        selectedClip: latestPropsRef.current.selectedClip,
      }),
      onSessionChange: setDragSession,
      onPreviewClipTransform: (tr) => latestPropsRef.current.onPreviewClipTransform?.(tr),
      onCommitClipTransform: (tr) => latestPropsRef.current.onCommitClipTransform(tr),
      onPreviewSubtitleCue: (cue) => latestPropsRef.current.onPreviewSubtitleCue?.(cue),
      onCommitSubtitleCue: (cue) => latestPropsRef.current.onCommitSubtitleCue(cue),
      onSelectSubtitleCue: (id) => latestPropsRef.current.onSelectSubtitleCue?.(id),
    });
  }

  const cleanupWindowListeners = useCallback(() => {
    unregisterModalEscapeRef.current?.();
    unregisterModalEscapeRef.current = null;
    cleanupWindowListenersRef.current?.();
    cleanupWindowListenersRef.current = null;
    const captured = capturedTargetRef.current;
    capturedTargetRef.current = null;
    if (captured) {
      tryReleasePointerCaptureSafe(captured.target, captured.pointerId);
    }
    activePointerIdRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cleanupWindowListeners();
      controllerRef.current?.cancelDrag();
      if (resetHudTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(resetHudTimerRef.current);
        resetHudTimerRef.current = null;
      }
    };
  }, [cleanupWindowListeners]);

  useEffect(() => {
    if (!enabled) {
      cleanupWindowListeners();
      controllerRef.current?.cancelDrag();
      clearResetHud();
      return;
    }
    const active = controllerRef.current?.getSession();
    if (active?.kind === "clip" && (!selectedClip || selectedClip.id !== active.clipId)) {
      cleanupWindowListeners();
      controllerRef.current?.cancelDrag();
    } else if (
      active?.kind === "subtitle" &&
      !activeSubtitleCues.some((cue) => cue.id === active.cueId)
    ) {
      cleanupWindowListeners();
      controllerRef.current?.cancelDrag();
    }
  }, [activeSubtitleCues, cleanupWindowListeners, clearResetHud, enabled, selectedClip]);

  const selectedClipId = selectedClip?.id ?? null;
  const prevSelectedClipIdRef = useRef<string | null>(selectedClipId);
  useEffect(() => {
    if (prevSelectedClipIdRef.current !== selectedClipId) {
      prevSelectedClipIdRef.current = selectedClipId;
      clearResetHud();
    }
  }, [clearResetHud, selectedClipId]);

  const toOverlayPoint = useCallback((clientX: number, clientY: number): Point2D => {
    const el = overlayRef.current;
    if (!el) return { x: clientX, y: clientY };
    const rect = el.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }, []);

  const attachWindowDragListeners = useCallback(
    (pointerId: number) => {
      if (typeof window === "undefined") return;
      cleanupWindowListeners();
      activePointerIdRef.current = pointerId;

      const handlePointerMove = (event: PointerEvent) => {
        if (activePointerIdRef.current !== null && event.pointerId !== activePointerIdRef.current) {
          return;
        }
        const point = toOverlayPoint(event.clientX, event.clientY);
        controllerRef.current?.moveDrag(point, {
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        });
      };
      const handlePointerUp = (event: PointerEvent) => {
        if (activePointerIdRef.current !== null && event.pointerId !== activePointerIdRef.current) {
          return;
        }
        cleanupWindowListeners();
        controllerRef.current?.endDrag();
      };
      const handlePointerCancel = (event: PointerEvent) => {
        if (activePointerIdRef.current !== null && event.pointerId !== activePointerIdRef.current) {
          return;
        }
        cleanupWindowListeners();
        controllerRef.current?.cancelDrag();
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        if (isImeComposingStudioKey(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        cleanupWindowListeners();
        controllerRef.current?.cancelDrag();
      };
      const handleWindowBlur = () => {
        cleanupWindowListeners();
        controllerRef.current?.cancelDrag();
      };

      unregisterModalEscapeRef.current = registerModalEscapeHandler(() => {
        cleanupWindowListeners();
        controllerRef.current?.cancelDrag();
      });

      cleanupWindowListenersRef.current = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("keydown", handleKeyDown, true);
        window.removeEventListener("blur", handleWindowBlur);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("keydown", handleKeyDown, true);
      window.addEventListener("blur", handleWindowBlur);
    },
    [cleanupWindowListeners, toOverlayPoint],
  );

  const handleDragPointerCancelOrLost = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (activePointerIdRef.current === null || event.pointerId !== activePointerIdRef.current) {
        return;
      }
      cleanupWindowListeners();
      controllerRef.current?.cancelDrag();
    },
    [cleanupWindowListeners],
  );

  const handleClipPointerDown = useCallback(
    (mode: "move" | ClipCornerHandleId | "rotate") => (event: ReactPointerEvent<HTMLElement>) => {
      if (!isPrimaryPointerEvent(event)) return;
      if (activePointerIdRef.current !== null || controllerRef.current?.getSession() !== null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      clearResetHud();
      const point = toOverlayPoint(event.clientX, event.clientY);
      const started = controllerRef.current?.startClipDrag(mode, point);
      if (started) {
        if (trySetPointerCaptureSafe(event.currentTarget, event.pointerId)) {
          capturedTargetRef.current = { target: event.currentTarget, pointerId: event.pointerId };
        }
        attachWindowDragListeners(event.pointerId);
      }
    },
    [attachWindowDragListeners, clearResetHud, toOverlayPoint],
  );

  const handleSubtitlePointerDown = useCallback(
    (cue: SubtitleCueDto) => (event: ReactPointerEvent<HTMLElement>) => {
      if (!isPrimaryPointerEvent(event)) return;
      if (activePointerIdRef.current !== null || controllerRef.current?.getSession() !== null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      clearResetHud();
      const point = toOverlayPoint(event.clientX, event.clientY);
      const started = controllerRef.current?.startSubtitleDrag(cue, point);
      if (started) {
        if (trySetPointerCaptureSafe(event.currentTarget, event.pointerId)) {
          capturedTargetRef.current = { target: event.currentTarget, pointerId: event.pointerId };
        }
        attachWindowDragListeners(event.pointerId);
      }
    },
    [attachWindowDragListeners, clearResetHud, toOverlayPoint],
  );

  const handleSubtitleKeyDown = useCallback(
    (cue: SubtitleCueDto) => (event: ReactKeyboardEvent<HTMLElement>) => {
      if (isImeComposingStudioKey(event) || event.repeat) return;
      if (activePointerIdRef.current !== null || controllerRef.current?.getSession() !== null) {
        return;
      }
      const anchorY = getSubtitleBaseAnchorY(cue.style.position);
      const rawCurrentY =
        anchorY + (Number.isFinite(cue.style.offsetY) ? (cue.style.offsetY ?? 0) : 0);
      const step = event.shiftKey ? 0.1 : 0.02;
      let nextEffectiveY: number | null = null;
      if (event.key === "ArrowUp") {
        nextEffectiveY = Math.max(0.06, Math.min(0.94, rawCurrentY - step));
      } else if (event.key === "ArrowDown") {
        nextEffectiveY = Math.max(0.06, Math.min(0.94, rawCurrentY + step));
      } else if (event.key === "Home") {
        nextEffectiveY = 0.06;
      } else if (event.key === "End") {
        nextEffectiveY = 0.94;
      }
      if (nextEffectiveY === null) return;
      event.preventDefault();
      event.stopPropagation();
      const nextOffsetY = clampSubtitleOffsetY(nextEffectiveY - anchorY);
      if (Math.abs(nextOffsetY - (cue.style.offsetY ?? 0)) < 1e-6) return;
      clearResetHud();
      latestPropsRef.current.onSelectSubtitleCue?.(cue.id);
      void latestPropsRef.current.onCommitSubtitleCue({
        ...cue,
        style: {
          ...cue.style,
          offsetY: nextOffsetY,
        },
      });
    },
    [clearResetHud],
  );

  const handleResetTransform = useCallback(() => {
    const reset = controllerRef.current?.resetSelectedClip();
    if (!reset) return;
    setResetHudText(formatMonitorTransformHud({ kind: "reset" }));
    if (typeof window !== "undefined") {
      if (resetHudTimerRef.current !== null) {
        window.clearTimeout(resetHudTimerRef.current);
      }
      resetHudTimerRef.current = window.setTimeout(() => {
        setResetHudText(null);
        resetHudTimerRef.current = null;
      }, 1500);
    }
  }, []);

  const effectiveWorldEvaluation = useMemo(() => {
    if (!selectedClip) return null;
    const hasHierarchy =
      Boolean(selectedClip.parentClipId) ||
      Math.abs(selectedClip.anchorX ?? 0) > 1e-4 ||
      Math.abs(selectedClip.anchorY ?? 0) > 1e-4;
    if (!hasHierarchy) return null;
    return evaluateClipWorldTransformAtMs(
      timeline,
      selectedClip,
      playheadMs,
      Math.max(1, canvasRect.width),
      Math.max(1, canvasRect.height),
    );
  }, [canvasRect.height, canvasRect.width, playheadMs, selectedClip, timeline]);

  const effectiveClipBox = useMemo(() => {
    if (!selectedClip) return null;
    if (dragSession?.kind === "clip" && dragSession.clipId === selectedClip.id) {
      return computeClipScreenBoundingBox(canvasRect, {
        panX: dragSession.currentTransform.panX ?? 0,
        panY: dragSession.currentTransform.panY ?? 0,
        zoom: dragSession.currentTransform.zoom ?? 1,
        rotationDeg: dragSession.currentTransform.rotationDeg ?? 0,
      });
    }
    if (effectiveWorldEvaluation) {
      return computeClipScreenBoundingBox(canvasRect, {
        panX: effectiveWorldEvaluation.worldTransform.panX ?? 0,
        panY: effectiveWorldEvaluation.worldTransform.panY ?? 0,
        zoom: effectiveWorldEvaluation.worldTransform.zoom ?? 1,
        rotationDeg: effectiveWorldEvaluation.worldTransform.rotationDeg ?? 0,
      });
    }
    const evaluated = evaluateClipTransformAtPlayhead(selectedClip, playheadMs);
    return computeClipScreenBoundingBox(canvasRect, evaluated);
  }, [canvasRect, dragSession, effectiveWorldEvaluation, playheadMs, selectedClip]);

  const subtitleBoxes = useMemo(() => {
    return activeSubtitleCues.map((cue) => {
      const effectiveCue =
        dragSession?.kind === "subtitle" && dragSession.cueId === cue.id
          ? dragSession.currentCue
          : cue;
      return {
        cue: effectiveCue,
        box: computeSubtitleScreenBox(effectiveCue, canvasRect, playheadMs),
      };
    });
  }, [activeSubtitleCues, canvasRect, dragSession, playheadMs]);

  if (!enabled || (!selectedClip && subtitleBoxes.length === 0)) {
    return null;
  }

  const rectLeft = canvasRect.left ?? 0;
  const rectTop = canvasRect.top ?? 0;
  const anchorCrosshairPoint: Point2D | null = effectiveClipBox
    ? effectiveWorldEvaluation
      ? {
          x: rectLeft + effectiveWorldEvaluation.worldAnchorPx.x,
          y: rectTop + effectiveWorldEvaluation.worldAnchorPx.y,
        }
      : {
          x: effectiveClipBox.centerX,
          y: effectiveClipBox.centerY,
        }
    : null;
  const hasCustomAnchorOrParent = Boolean(effectiveWorldEvaluation);
  const stageW = Math.max(16, rectLeft * 2 + canvasRect.width);
  const stageH = Math.max(16, rectTop * 2 + canvasRect.height);
  const centerGuideX = rectLeft + canvasRect.width * 0.5;
  const centerGuideY = rectTop + canvasRect.height * 0.5;
  const showSnapGuideX = dragSession?.kind === "clip" && dragSession.snapX;
  const showSnapGuideY =
    (dragSession?.kind === "clip" && dragSession.snapY) ||
    (dragSession?.kind === "subtitle" && dragSession.snapCenterY);
  const activeHudText = dragSession?.hudText ?? resetHudText;

  const polygonPoints = effectiveClipBox
    ? [
        effectiveClipBox.corners.nw,
        effectiveClipBox.corners.ne,
        effectiveClipBox.corners.se,
        effectiveClipBox.corners.sw,
      ]
        .map((pt) => `${pt.x},${pt.y}`)
        .join(" ")
    : "";

  return (
    <div
      ref={overlayRef}
      data-testid="monitor-transform-overlay"
      data-dragging={dragSession ? dragSession.mode : "idle"}
      data-snap-x={showSnapGuideX ? "true" : "false"}
      data-snap-y={showSnapGuideY ? "true" : "false"}
      className="pointer-events-none absolute inset-0 z-20 select-none overflow-hidden"
    >
      {/* Magnetic Center Alignment Guides (Magenta/Cyan Dashed Lines) */}
      {showSnapGuideX && (
        <div
          data-testid="monitor-snap-guide-x"
          aria-hidden="true"
          className="pointer-events-none absolute z-30 w-0 -translate-x-1/2 border-l border-dashed border-[#f472b6] shadow-[0_0_6px_rgba(244,114,182,0.85)]"
          style={{
            left: `${centerGuideX}px`,
            top: `${rectTop}px`,
            height: `${canvasRect.height}px`,
          }}
        />
      )}
      {showSnapGuideY && (
        <div
          data-testid="monitor-snap-guide-y"
          aria-hidden="true"
          className="pointer-events-none absolute z-30 h-0 -translate-y-1/2 border-t border-dashed border-[#f472b6] shadow-[0_0_6px_rgba(244,114,182,0.85)]"
          style={{
            left: `${rectLeft}px`,
            top: `${centerGuideY}px`,
            width: `${canvasRect.width}px`,
          }}
        />
      )}

      {/* Selected Visual Clip Interactive Transform Bounding Box */}
      {selectedClip && effectiveClipBox && (
        <>
          {/* Direct Body Move Drag Surface */}
          <button
            type="button"
            data-testid="monitor-transform-body"
            data-clip-id={selectedClip.id}
            aria-label={`${selectedClip.name} をドラッグして移動`}
            title={`${selectedClip.name} をドラッグして移動（Alt でスナップ解除 · ダブルクリックで中央リセット）`}
            onPointerDown={handleClipPointerDown("move")}
            onPointerCancel={handleDragPointerCancelOrLost}
            onLostPointerCapture={handleDragPointerCancelOrLost}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handleResetTransform();
            }}
            className="pointer-events-auto absolute z-10 cursor-move border-0 bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38bdf8]"
            style={{
              left: `${effectiveClipBox.left}px`,
              top: `${effectiveClipBox.top}px`,
              width: `${Math.max(24, effectiveClipBox.width)}px`,
              height: `${Math.max(24, effectiveClipBox.height)}px`,
              transform:
                effectiveClipBox.rotationDeg !== 0
                  ? `rotate(${effectiveClipBox.rotationDeg}deg)`
                  : undefined,
              transformOrigin: "center center",
            }}
          />

          {/* Crisp #38bdf8 Outline + Rotation Stem + Center Pivot SVG */}
          <svg
            aria-hidden="true"
            overflow="hidden"
            viewBox={`0 0 ${stageW} ${stageH}`}
            className="pointer-events-none absolute inset-0 z-20 h-full w-full overflow-hidden"
          >
            {/* Dark outer halo for contrast on light footage */}
            <polygon
              points={polygonPoints}
              fill="none"
              stroke="rgba(0, 0, 0, 0.55)"
              strokeWidth="3"
            />
            <polygon
              data-testid="monitor-transform-bbox"
              points={polygonPoints}
              fill="none"
              stroke="#38bdf8"
              strokeWidth="1.5"
            />
            {/* Stem connecting top-center to rotation handle */}
            <line
              x1={effectiveClipBox.rotateStemAnchor.x}
              y1={effectiveClipBox.rotateStemAnchor.y}
              x2={effectiveClipBox.rotateHandle.x}
              y2={effectiveClipBox.rotateHandle.y}
              stroke="rgba(0, 0, 0, 0.6)"
              strokeWidth="3"
            />
            <line
              data-testid="monitor-transform-rotate-stem"
              x1={effectiveClipBox.rotateStemAnchor.x}
              y1={effectiveClipBox.rotateStemAnchor.y}
              x2={effectiveClipBox.rotateHandle.x}
              y2={effectiveClipBox.rotateHandle.y}
              stroke="#38bdf8"
              strokeWidth="1.5"
            />
            {/* Center / Anchor Point Pivot Crosshair */}
            <g
              data-testid="monitor-transform-pivot-crosshair"
              data-custom-anchor={hasCustomAnchorOrParent ? "true" : "false"}
              transform={`translate(${anchorCrosshairPoint?.x ?? effectiveClipBox.centerX}, ${anchorCrosshairPoint?.y ?? effectiveClipBox.centerY})`}
            >
              <line x1="-9" y1="0" x2="9" y2="0" stroke="rgba(0,0,0,0.8)" strokeWidth="2.5" />
              <line x1="0" y1="-9" x2="0" y2="9" stroke="rgba(0,0,0,0.8)" strokeWidth="2.5" />
              <line
                x1="-8"
                y1="0"
                x2="8"
                y2="0"
                stroke={hasCustomAnchorOrParent ? "#f59e0b" : "#38bdf8"}
                strokeWidth="1.4"
              />
              <line
                x1="0"
                y1="-8"
                x2="0"
                y2="8"
                stroke={hasCustomAnchorOrParent ? "#f59e0b" : "#38bdf8"}
                strokeWidth="1.4"
              />
              <circle
                cx="0"
                cy="0"
                r={hasCustomAnchorOrParent ? "4.4" : "3.2"}
                fill={hasCustomAnchorOrParent ? "rgba(245,158,11,0.22)" : "#ffffff"}
                fillOpacity="0.9"
                stroke={hasCustomAnchorOrParent ? "#f59e0b" : "#38bdf8"}
                strokeWidth="1.5"
              />
            </g>
          </svg>

          {/* Double-click Center Pivot Target */}
          <button
            type="button"
            data-testid="monitor-transform-pivot"
            aria-label="中心ピボット（ダブルクリックで変形をリセット）"
            title="ダブルクリックで位置・拡大・回転をリセット (0, 0, 100%, 0°)"
            onPointerDown={handleClipPointerDown("move")}
            onPointerCancel={handleDragPointerCancelOrLost}
            onLostPointerCapture={handleDragPointerCancelOrLost}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handleResetTransform();
            }}
            className="pointer-events-auto absolute z-30 h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-0 bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38bdf8]"
            style={{
              left: `${anchorCrosshairPoint?.x ?? effectiveClipBox.centerX}px`,
              top: `${anchorCrosshairPoint?.y ?? effectiveClipBox.centerY}px`,
            }}
          />

          {/* 4 Corner Scale Handles (8x8 white-filled cyan-bordered squares with 24x24 hit target) */}
          {CORNER_HANDLE_META.map((handle) => {
            const pt = effectiveClipBox.corners[handle.id];
            return (
              <button
                key={handle.id}
                type="button"
                data-testid={`monitor-transform-handle-${handle.id}`}
                data-transform-handle={handle.id}
                aria-label={handle.label}
                title={`${handle.label}（ドラッグで中心基準の均等拡大縮小）`}
                onPointerDown={handleClipPointerDown(handle.id)}
                onPointerCancel={handleDragPointerCancelOrLost}
                onLostPointerCapture={handleDragPointerCancelOrLost}
                className="pointer-events-auto absolute z-30 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center border-0 bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38bdf8]"
                style={{
                  left: `${pt.x}px`,
                  top: `${pt.y}px`,
                  cursor: handle.cursor,
                }}
              >
                <span className="block h-[8px] w-[8px] rounded-[1px] border-[1.5px] border-[#38bdf8] bg-white shadow-[0_0_3px_rgba(0,0,0,0.85)] transition-transform hover:scale-125" />
              </button>
            );
          })}

          {/* Top Circular Rotation Handle */}
          <button
            type="button"
            data-testid="monitor-transform-handle-rotate"
            data-transform-handle="rotate"
            aria-label="回転ハンドル（Shift キーで15°刻みスナップ）"
            title="ドラッグで回転（Shift キーを押しながらで 15° スナップ）"
            onPointerDown={handleClipPointerDown("rotate")}
            onPointerCancel={handleDragPointerCancelOrLost}
            onLostPointerCapture={handleDragPointerCancelOrLost}
            className="pointer-events-auto absolute z-30 flex h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border-[1.5px] border-[#38bdf8] bg-[#0f172a] text-[#7dd3fc] shadow-[0_1px_4px_rgba(0,0,0,0.85)] transition-colors hover:bg-[#38bdf8] hover:text-[#0b1120] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38bdf8] active:cursor-grabbing"
            style={{
              left: `${effectiveClipBox.rotateHandle.x}px`,
              top: `${effectiveClipBox.rotateHandle.y}px`,
            }}
          >
            <RotateCw className="h-3 w-3" strokeWidth={2.2} />
          </button>
        </>
      )}

      {/* Active Subtitle Direct Vertical Drag Handles */}
      {subtitleBoxes.map(({ cue, box }) => {
        const isDraggingThis = dragSession?.kind === "subtitle" && dragSession.cueId === cue.id;
        const isSelectedSub = selectedSubtitleCueId === cue.id;
        return (
          <div
            key={cue.id}
            data-testid="monitor-subtitle-drag-handle"
            data-subtitle-cue-id={cue.id}
            data-subtitle-dragging={isDraggingThis ? "true" : "false"}
            role="slider"
            tabIndex={0}
            aria-label="字幕の上下位置をドラッグ調整"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(box.normalizedY * 100)}
            title="字幕を上下にドラッグして表示位置を直接調整（矢印キーで微調整・Alt で中央スナップ解除）"
            onPointerDown={handleSubtitlePointerDown(cue)}
            onPointerCancel={handleDragPointerCancelOrLost}
            onLostPointerCapture={handleDragPointerCancelOrLost}
            onKeyDown={handleSubtitleKeyDown(cue)}
            className={`group pointer-events-auto absolute z-25 flex cursor-ns-resize items-center justify-center rounded-[4px] border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38bdf8] ${
              isDraggingThis
                ? "border-[#38bdf8] bg-[#38bdf8]/15 shadow-[0_0_0_1px_rgba(56,189,248,0.6)]"
                : isSelectedSub
                  ? "border-dashed border-amber-300/80 bg-amber-300/5 hover:border-[#38bdf8]"
                  : "border-dashed border-transparent hover:border-[#38bdf8]/80 hover:bg-[#38bdf8]/10"
            }`}
            style={{
              left: `${box.left}px`,
              top: `${box.top}px`,
              width: `${box.width}px`,
              height: `${box.height}px`,
            }}
          >
            <span
              className={`pointer-events-none absolute -top-5 left-1/2 inline-flex -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[#38bdf8]/70 bg-[#0d1117]/90 px-1.5 py-0.5 text-[10px] text-[#7dd3fc] shadow transition-opacity ${
                isDraggingThis
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
              }`}
            >
              <GripHorizontal className="h-2.5 w-2.5" />
              <span>字幕を上下ドラッグ</span>
            </span>
          </div>
        );
      })}

      {/* Live Floating Japanese HUD Readout Badge */}
      {activeHudText && (
        <div
          data-testid="monitor-transform-hud"
          role="status"
          className="pointer-events-none absolute left-1/2 top-2.5 z-40 -translate-x-1/2 whitespace-nowrap rounded-[3px] border border-[#38bdf8]/75 bg-[#0c1118]/92 px-2 py-0.5 font-timecode text-[11px] font-medium text-[#f0f6fc] tabular-nums shadow-[0_2px_10px_rgba(0,0,0,0.65)]"
        >
          {activeHudText}
        </div>
      )}
    </div>
  );
}
