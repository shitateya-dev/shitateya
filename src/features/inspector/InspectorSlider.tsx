import { RotateCcw } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import {
  areSliderValuesEqual,
  createSliderInteractionController,
} from "../../app/precisionSliderController";

export interface InspectorSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  bipolar?: boolean;
  precision?: number;
  disabled?: boolean;
  onChange: (next: number) => void;
  onCommit?: (next: number) => void;
}

export function InspectorSlider({
  label,
  value,
  min,
  max,
  step = 0.01,
  defaultValue = 0,
  unit = "",
  bipolar = false,
  precision = 2,
  disabled = false,
  onChange,
  onCommit,
}: InspectorSliderProps) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const labelButtonRef = useRef<HTMLButtonElement>(null);
  const editOpenedAtRef = useRef<number>(0);
  const skipNextValueDblClickRef = useRef(false);
  const windowFallbackCleanupRef = useRef<(() => void) | null>(null);
  const rangeFallbackCleanupRef = useRef<(() => void) | null>(null);

  const cleanupWindowFallback = useCallback(() => {
    if (windowFallbackCleanupRef.current) {
      const fn = windowFallbackCleanupRef.current;
      windowFallbackCleanupRef.current = null;
      fn();
    }
  }, []);

  const cleanupRangeFallback = useCallback(() => {
    if (rangeFallbackCleanupRef.current) {
      const fn = rangeFallbackCleanupRef.current;
      rangeFallbackCleanupRef.current = null;
      fn();
    }
  }, []);

  const controllerRef = useRef<ReturnType<typeof createSliderInteractionController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createSliderInteractionController({
      min,
      max,
      step,
      precision,
      onChange,
      onCommit,
      onReleaseScrub: (pointerId, captured) => {
        cleanupWindowFallback();
        if (captured) {
          releasePointerCaptureSafely(labelButtonRef.current, pointerId);
        }
      },
      onReleaseRange: () => {
        cleanupRangeFallback();
      },
    });
  }
  controllerRef.current.updateConfig({
    min,
    max,
    step,
    precision,
    onChange,
    onCommit,
    onReleaseScrub: (pointerId, captured) => {
      cleanupWindowFallback();
      if (captured) {
        releasePointerCaptureSafely(labelButtonRef.current, pointerId);
      }
    },
    onReleaseRange: () => {
      cleanupRangeFallback();
    },
  });

  useEffect(() => {
    if (!editing) return;
    if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => {
        controllerRef.current?.cancelEdit();
        setEditing(false);
      },
    });
    return cleanupAbort;
  }, [editing]);

  useEffect(() => {
    if (!disabled) return;
    cleanupWindowFallback();
    cleanupRangeFallback();
    controllerRef.current?.dispose();
    setEditing(false);
  }, [disabled, cleanupWindowFallback, cleanupRangeFallback]);

  useEffect(() => {
    return () => {
      cleanupWindowFallback();
      cleanupRangeFallback();
      controllerRef.current?.dispose();
    };
  }, [cleanupWindowFallback, cleanupRangeFallback]);

  const ratio = max > min ? (value - min) / (max - min) : 0;
  const zeroRatio = max > min ? (0 - min) / (max - min) : 0.5;
  const isModified = Math.abs(value - defaultValue) > (step > 0 ? step * 0.4 : 1e-6);

  const formatNumber = (n: number) => {
    const fixed = n.toFixed(precision);
    if (bipolar && n > 0) {
      return `+${fixed}`;
    }
    return fixed;
  };

  const handleReset = () => {
    if (disabled) return;
    setEditing(false);
    controllerRef.current?.reset(value, defaultValue);
  };

  const handleLabelPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || e.button !== 0) return;
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    if (!ctrl.startScrub(e.pointerId, e.clientX, value, e.button, false)) return;
    const captured = trySetPointerCapture(e.currentTarget, e.pointerId);
    ctrl.setScrubCaptured(e.pointerId, captured);

    cleanupWindowFallback();
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        ctrl.moveScrub(ev.pointerId, ev.clientX, ev.shiftKey, ev.altKey);
      };
      const onWinUp = (ev: PointerEvent) => {
        ctrl.endScrub(ev.pointerId);
      };
      const onWinCancel = (ev: PointerEvent) => {
        ctrl.cancelScrub(ev.pointerId);
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      windowFallbackCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
      };
    }
  };

  const handleLabelPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    controllerRef.current?.moveScrub(e.pointerId, e.clientX, e.shiftKey, e.altKey);
  };

  const handleLabelPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    controllerRef.current?.endScrub(e.pointerId);
  };

  const handleLabelPointerCancel = (e: ReactPointerEvent<HTMLButtonElement>) => {
    controllerRef.current?.cancelScrub(e.pointerId);
  };

  const handleRangePointerDown = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (disabled || e.button !== 0) return;
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    ctrl.startRange(e.pointerId, value);
    cleanupRangeFallback();
    if (typeof window !== "undefined") {
      const onWinUp = (ev: PointerEvent) => {
        ctrl.endRange(ev.pointerId);
      };
      const onWinCancel = (ev: PointerEvent) => {
        ctrl.cancelRange(ev.pointerId, true);
      };
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      rangeFallbackCleanupRef.current = () => {
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
      };
    }
  };

  const commitText = () => {
    setEditing(false);
    controllerRef.current?.commitEdit(draftText);
  };

  const cancelTextEdit = () => {
    controllerRef.current?.cancelEdit();
    setEditing(false);
  };

  const fillLeftPct = bipolar ? Math.min(zeroRatio, ratio) * 100 : 0;
  const fillWidthPct = bipolar ? Math.abs(ratio - zeroRatio) * 100 : ratio * 100;

  return (
    <div className="group flex flex-col gap-1 py-0.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <button
          ref={labelButtonRef}
          type="button"
          disabled={disabled}
          onPointerDown={handleLabelPointerDown}
          onPointerMove={handleLabelPointerMove}
          onPointerUp={handleLabelPointerUp}
          onPointerCancel={handleLabelPointerCancel}
          onLostPointerCapture={handleLabelPointerCancel}
          onDoubleClick={handleReset}
          title={`${label}（左右ドラッグで微調整 / ダブルクリックで 0 リセット）`}
          className="cursor-ew-resize truncate border-0 bg-transparent p-0 text-left text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {label}
        </button>

        <div className="flex items-center gap-1">
          {editing ? (
            <input
              ref={inputRef}
              type="text"
              inputMode="decimal"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onBlur={commitText}
              onDoubleClick={(e) => {
                // Double-clicking right after opening resets the value to default (0)
                if (Date.now() - editOpenedAtRef.current < 400) {
                  e.preventDefault();
                  handleReset();
                }
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitText();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelTextEdit();
                }
              }}
              aria-label={`${label} 数値入力`}
              className="w-14 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1 py-0 text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
            />
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={(e) => {
                if (e.detail >= 2) {
                  skipNextValueDblClickRef.current = true;
                  handleReset();
                  return;
                }
                skipNextValueDblClickRef.current = false;
                editOpenedAtRef.current = Date.now();
                controllerRef.current?.beginEdit(value);
                setDraftText(value.toFixed(precision));
                setEditing(true);
              }}
              onDoubleClick={() => {
                if (skipNextValueDblClickRef.current) {
                  skipNextValueDblClickRef.current = false;
                  return;
                }
                handleReset();
              }}
              title="クリックで数値直接入力 (Enter 確定) / ダブルクリックで 0 リセット"
              aria-label={`${label} 数値 (${formatNumber(value)}${unit})`}
              className="min-w-[46px] rounded-[2px] border border-transparent px-1 py-0 text-right text-[11px] tabular-nums text-[var(--text-primary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {formatNumber(value)}
              {unit}
            </button>
          )}
          <button
            type="button"
            disabled={disabled || !isModified}
            onClick={handleReset}
            title={`${label}を既定値 (${defaultValue}) に戻す`}
            aria-label={`${label}をリセット`}
            className={`flex h-4 w-4 items-center justify-center rounded-[2px] border transition-opacity ${
              isModified
                ? disabled
                  ? "cursor-not-allowed border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)] opacity-100"
                  : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                : "pointer-events-none border-transparent opacity-0"
            }`}
          >
            <RotateCcw className="h-2.5 w-2.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="relative flex h-3.5 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {bipolar && (
            <span
              className="absolute top-[-3px] h-[8px] w-[1px] bg-[var(--text-muted)]"
              style={{ left: `${zeroRatio * 100}%` }}
            />
          )}
          <span
            className={`absolute top-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{
              left: `${fillLeftPct}%`,
              width: `${fillWidthPct}%`,
            }}
          />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={label}
          onPointerDown={handleRangePointerDown}
          onChange={(e) => {
            const parsed = Number.parseFloat(e.target.value);
            if (!Number.isFinite(parsed)) return;
            if (!controllerRef.current?.isRangeDragging() && areSliderValuesEqual(parsed, value)) {
              return;
            }
            controllerRef.current?.updateRange(parsed);
          }}
          onPointerUp={(e) => {
            controllerRef.current?.endRange(e.pointerId);
          }}
          onPointerCancel={(e) => {
            controllerRef.current?.cancelRange(e.pointerId, true);
          }}
          onKeyDown={(e) => {
            if (isImeComposingKeyEvent(e)) return;
            if (
              e.key === "ArrowLeft" ||
              e.key === "ArrowRight" ||
              e.key === "ArrowUp" ||
              e.key === "ArrowDown" ||
              e.key === "Home" ||
              e.key === "End" ||
              e.key === "PageUp" ||
              e.key === "PageDown"
            ) {
              controllerRef.current?.clearCancelledRange();
            }
          }}
          onKeyUp={(e) => {
            if (isImeComposingKeyEvent(e)) return;
            controllerRef.current?.handleRangeKeyUp(e.key);
          }}
          onBlur={() => {
            controllerRef.current?.clearCancelledRange();
            controllerRef.current?.flushKeyboardCommit();
          }}
          onDoubleClick={handleReset}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}
