import { Lock } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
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
  ANIMATIC_CAMERA_CENTER_MAX,
  ANIMATIC_CAMERA_CENTER_MIN,
  type AnimaticCameraEvaluation,
  type AnimaticCameraMotion,
  clampCameraNumber,
  computeFrameBoxNorm,
  roundDeterministic,
} from "./animaticCameraEngine";

export type AnimaticCameraDisplayMode = "stage" | "camera";

export interface AnimaticCameraOverlayProps {
  ownerKey?: string;
  displayMode: AnimaticCameraDisplayMode;
  motion: AnimaticCameraMotion;
  evaluation: AnimaticCameraEvaluation;
  cutCode: string;
  onDragCommit: (originSnapshot: AnimaticCameraMotion, nextMotion: AnimaticCameraMotion) => void;
  onDragPreviewChange?: (previewMotion: AnimaticCameraMotion | null) => void;
  onLockedDragAttempt?: () => void;
}

type DragHandleKind = "start" | "end";

interface ActiveHandleDragState {
  readonly kind: DragHandleKind;
  readonly pointerId: number;
  readonly originMotion: AnimaticCameraMotion;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly captureTarget: Element | null;
  latestMotion: AnimaticCameraMotion;
  moved: boolean;
  cleanupAbort: (() => void) | null;
  cleanupWindow: (() => void) | null;
}

const PHASE_LABEL: Record<AnimaticCameraEvaluation["phase"], string> = {
  holdIn: "前タメ",
  move: "移動中",
  holdOut: "後タメ",
};

function buildFrameRectStyle(box: {
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  readonly rotationDeg: number;
}) {
  return {
    left: `${roundDeterministic(box.cx * 100, 3)}%`,
    top: `${roundDeterministic(box.cy * 100, 3)}%`,
    width: `${roundDeterministic(box.width * 100, 3)}%`,
    height: `${roundDeterministic(box.height * 100, 3)}%`,
    transform: `translate(-50%, -50%) rotate(${roundDeterministic(box.rotationDeg, 3)}deg)`,
  };
}

export function AnimaticCameraOverlay({
  ownerKey,
  displayMode,
  motion,
  evaluation,
  cutCode,
  onDragCommit,
  onDragPreviewChange,
  onLockedDragAttempt,
}: AnimaticCameraOverlayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveHandleDragState | null>(null);
  const [draggingKind, setDraggingKind] = useState<DragHandleKind | null>(null);
  const [draftMotion, setDraftMotion] = useState<AnimaticCameraMotion | null>(null);

  const onDragCommitRef = useRef(onDragCommit);
  onDragCommitRef.current = onDragCommit;
  const onDragPreviewChangeRef = useRef(onDragPreviewChange);
  onDragPreviewChangeRef.current = onDragPreviewChange;

  const stopActiveDrag = useCallback((commit: boolean) => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = null;
    if (active.cleanupAbort) {
      active.cleanupAbort();
    }
    if (active.cleanupWindow) {
      active.cleanupWindow();
    }
    releasePointerCaptureSafely(active.captureTarget, active.pointerId);
    setDraggingKind(null);
    setDraftMotion(null);
    onDragPreviewChangeRef.current?.(null);
    if (commit && active.moved) {
      onDragCommitRef.current(active.originMotion, active.latestMotion);
    }
  }, []);

  useEffect(() => {
    return () => {
      stopActiveDrag(false);
    };
  }, [stopActiveDrag]);

  // Cancel active drag immediately if camera becomes locked, mode switches, or owning cut/project changes
  const lastOwnerKeyRef = useRef(ownerKey);
  useEffect(() => {
    const ownerChanged = lastOwnerKeyRef.current !== ownerKey;
    lastOwnerKeyRef.current = ownerKey;
    if ((motion.locked || displayMode !== "stage" || ownerChanged) && dragRef.current) {
      stopActiveDrag(false);
    }
  }, [motion.locked, displayMode, ownerKey, stopActiveDrag]);

  const applyPointerDelta = useCallback(
    (active: ActiveHandleDragState, clientX: number, clientY: number) => {
      const dx = (clientX - active.startClientX) / Math.max(1, active.stageWidth);
      const dy = (clientY - active.startClientY) / Math.max(1, active.stageHeight);
      if (Math.abs(dx) > 0.0005 || Math.abs(dy) > 0.0005) {
        active.moved = true;
      }
      const originKf =
        active.kind === "start" ? active.originMotion.start : active.originMotion.end;
      const nextKf = {
        ...originKf,
        cx: roundDeterministic(
          clampCameraNumber(
            originKf.cx + dx,
            ANIMATIC_CAMERA_CENTER_MIN,
            ANIMATIC_CAMERA_CENTER_MAX,
            originKf.cx,
          ),
          4,
        ),
        cy: roundDeterministic(
          clampCameraNumber(
            originKf.cy + dy,
            ANIMATIC_CAMERA_CENTER_MIN,
            ANIMATIC_CAMERA_CENTER_MAX,
            originKf.cy,
          ),
          4,
        ),
      };
      const nextMotion: AnimaticCameraMotion =
        active.kind === "start"
          ? { ...active.originMotion, start: nextKf, presetId: null }
          : { ...active.originMotion, end: nextKf, presetId: null };
      active.latestMotion = nextMotion;
      setDraftMotion(nextMotion);
      onDragPreviewChangeRef.current?.(nextMotion);
    },
    [],
  );

  const handleStartDrag = (kind: DragHandleKind, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (motion.locked) {
      event.preventDefault();
      event.stopPropagation();
      onLockedDragAttempt?.();
      return;
    }
    if (dragRef.current) return;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    event.preventDefault();
    event.stopPropagation();

    const captureTarget = event.currentTarget;
    trySetPointerCapture(captureTarget, event.pointerId);

    const active: ActiveHandleDragState = {
      kind,
      pointerId: event.pointerId,
      originMotion: motion,
      startClientX: event.clientX,
      startClientY: event.clientY,
      stageWidth: rect.width,
      stageHeight: rect.height,
      captureTarget,
      latestMotion: motion,
      moved: false,
      cleanupAbort: null,
      cleanupWindow: null,
    };
    dragRef.current = active;
    setDraggingKind(kind);
    setDraftMotion(motion);

    const handleWindowMove = (ev: PointerEvent) => {
      const current = dragRef.current;
      if (!current || !matchesActivePointerId(current.pointerId, ev.pointerId)) return;
      applyPointerDelta(current, ev.clientX, ev.clientY);
    };
    const handleWindowUp = (ev: PointerEvent) => {
      const current = dragRef.current;
      if (!current || !matchesActivePointerId(current.pointerId, ev.pointerId)) return;
      applyPointerDelta(current, ev.clientX, ev.clientY);
      stopActiveDrag(true);
    };
    const handleWindowCancel = (ev: PointerEvent) => {
      const current = dragRef.current;
      if (!current || !matchesActivePointerId(current.pointerId, ev.pointerId)) return;
      stopActiveDrag(false);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", handleWindowMove);
      window.addEventListener("pointerup", handleWindowUp);
      window.addEventListener("pointercancel", handleWindowCancel);
      active.cleanupWindow = () => {
        window.removeEventListener("pointermove", handleWindowMove);
        window.removeEventListener("pointerup", handleWindowUp);
        window.removeEventListener("pointercancel", handleWindowCancel);
      };
    }

    active.cleanupAbort = attachActiveDragAbortListeners({
      preemptModalEscape: true,
      onCancel: () => {
        stopActiveDrag(false);
      },
    });
  };

  const handleLostCapture = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = dragRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, event.pointerId)) return;
    stopActiveDrag(false);
  };

  const activeMotion = draftMotion ?? motion;
  const startBox = computeFrameBoxNorm(activeMotion.start);
  const endBox = computeFrameBoxNorm(activeMotion.end);
  const currentBox = evaluation.frameBoxNorm;

  const sx = roundDeterministic(activeMotion.start.cx * 100, 2);
  const sy = roundDeterministic(activeMotion.start.cy * 100, 2);
  const ex = roundDeterministic(activeMotion.end.cx * 100, 2);
  const ey = roundDeterministic(activeMotion.end.cy * 100, 2);
  const hasTravel = Math.hypot(ex - sx, ey - sy) > 0.6;
  const arrowMarkerId = `animatic-cam-arrow-${cutCode.replace(/[^a-zA-Z0-9_-]/g, "") || "cut"}`;

  if (displayMode === "camera") {
    return (
      <div
        data-testid="animatic-camera-overlay"
        data-camera-mode="camera"
        className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      >
        <div
          data-testid="animatic-camera-hud"
          className="absolute right-2 top-8 flex items-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--text-primary)] shadow"
        >
          <span>画角 {Math.round(evaluation.keyframe.zoom * 100)}%</span>
          <span className="text-[var(--text-secondary)]">
            ({evaluation.keyframe.cx.toFixed(2)}, {evaluation.keyframe.cy.toFixed(2)})
          </span>
          <span className="text-[var(--text-secondary)]">
            {evaluation.keyframe.rotationDeg.toFixed(1)}°
          </span>
          <span className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
            {PHASE_LABEL[evaluation.phase]}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="animatic-camera-overlay"
      data-camera-mode="stage"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
    >
      {/* Trajectory Arrow SVG */}
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        <defs>
          <marker
            id={arrowMarkerId}
            markerWidth="6"
            markerHeight="6"
            refX="5"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L6,3 L0,6 Z" fill="var(--accent-focus)" />
          </marker>
        </defs>
        {hasTravel && (
          <line
            data-testid="animatic-cam-trajectory-line"
            x1={sx}
            y1={sy}
            x2={ex}
            y2={ey}
            stroke="var(--accent-focus)"
            strokeWidth="0.6"
            strokeDasharray="1.8 1.2"
            markerEnd={`url(#${arrowMarkerId})`}
          />
        )}
      </svg>

      {/* Start Frame (Semantic Green) */}
      <div
        data-testid="animatic-cam-frame-start"
        style={buildFrameRectStyle(startBox)}
        className="pointer-events-none absolute rounded-[2px] border-2 border-[var(--status-ok)]"
      >
        <span className="absolute left-0.5 top-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--bg-panel)] px-1 text-[10px] font-semibold text-[var(--status-ok)]">
          START {Math.round(activeMotion.start.zoom * 100)}%
        </span>
      </div>

      {/* End Frame (Semantic Warning/Danger) */}
      <div
        data-testid="animatic-cam-frame-end"
        style={buildFrameRectStyle(endBox)}
        className="pointer-events-none absolute rounded-[2px] border-2 border-dashed border-[var(--status-warn)]"
      >
        <span className="absolute bottom-0.5 right-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-panel)] px-1 text-[10px] font-semibold text-[var(--status-warn)]">
          END {Math.round(activeMotion.end.zoom * 100)}%
        </span>
      </div>

      {/* Current Interpolated Frame (Focus Accent) */}
      <div
        data-testid="animatic-cam-frame-current"
        style={buildFrameRectStyle(currentBox)}
        className="pointer-events-none absolute rounded-[2px] border-2 border-[var(--accent-focus)]"
      >
        <span className="absolute bottom-0.5 left-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-1 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]">
          {PHASE_LABEL[evaluation.phase]} · {Math.round(evaluation.keyframe.zoom * 100)}%
        </span>
      </div>

      {/* Draggable Start Center Handle */}
      <button
        type="button"
        data-testid="animatic-cam-handle-start"
        aria-label={`${cutCode} 開始カメラ枠の中心をドラッグ移動${motion.locked ? "（ロック中）" : ""}`}
        aria-disabled={motion.locked}
        title={
          motion.locked
            ? "カメラロック中のため移動できません"
            : "ドラッグで開始カメラ枠の中心を移動（Esc で取消）"
        }
        style={{
          left: `${roundDeterministic(activeMotion.start.cx * 100, 3)}%`,
          top: `${roundDeterministic(activeMotion.start.cy * 100, 3)}%`,
        }}
        onPointerDown={(e) => handleStartDrag("start", e)}
        onLostPointerCapture={handleLostCapture}
        className={`pointer-events-auto absolute flex h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-[var(--status-ok)] bg-[var(--bg-panel)] text-[10px] font-bold text-[var(--status-ok)] shadow ${
          motion.locked
            ? "cursor-not-allowed"
            : draggingKind === "start"
              ? "cursor-grabbing ring-2 ring-[var(--status-ok)]"
              : "cursor-grab hover:bg-[var(--bg-hover)]"
        }`}
      >
        {motion.locked ? <Lock className="h-2.5 w-2.5" /> : "S"}
      </button>

      {/* Draggable End Center Handle */}
      <button
        type="button"
        data-testid="animatic-cam-handle-end"
        aria-label={`${cutCode} 終了カメラ枠の中心をドラッグ移動${motion.locked ? "（ロック中）" : ""}`}
        aria-disabled={motion.locked}
        title={
          motion.locked
            ? "カメラロック中のため移動できません"
            : "ドラッグで終了カメラ枠の中心を移動（Esc で取消）"
        }
        style={{
          left: `${roundDeterministic(activeMotion.end.cx * 100, 3)}%`,
          top: `${roundDeterministic(activeMotion.end.cy * 100, 3)}%`,
        }}
        onPointerDown={(e) => handleStartDrag("end", e)}
        onLostPointerCapture={handleLostCapture}
        className={`pointer-events-auto absolute flex h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-[var(--status-warn)] bg-[var(--bg-panel)] text-[10px] font-bold text-[var(--status-warn)] shadow ${
          motion.locked
            ? "cursor-not-allowed"
            : draggingKind === "end"
              ? "cursor-grabbing ring-2 ring-[var(--status-warn)]"
              : "cursor-grab hover:bg-[var(--bg-hover)]"
        }`}
      >
        {motion.locked ? <Lock className="h-2.5 w-2.5" /> : "E"}
      </button>
    </div>
  );
}
