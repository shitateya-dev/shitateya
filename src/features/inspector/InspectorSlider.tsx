import { RotateCcw } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { parseClampedNumericInput } from "./colorPresets";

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
  const editOpenedAtRef = useRef<number>(0);
  const scrubStartRef = useRef<{ x: number; startVal: number } | null>(null);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const clampValue = (n: number) => {
    const clamped = Math.max(min, Math.min(max, n));
    const rounded = Math.round(clamped / step) * step;
    return Number(rounded.toFixed(Math.max(precision, 3)));
  };

  const ratio = max > min ? (value - min) / (max - min) : 0;
  const zeroRatio = max > min ? (0 - min) / (max - min) : 0.5;
  const isModified = Math.abs(value - defaultValue) > step * 0.4;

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
    onChange(defaultValue);
    onCommit?.(defaultValue);
  };

  const handleLabelPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubStartRef.current = { x: e.clientX, startVal: value };
  };

  const handleLabelPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!scrubStartRef.current || disabled) return;
    const dx = e.clientX - scrubStartRef.current.x;
    const sensitivity = e.shiftKey ? 2.5 : e.altKey ? 0.2 : 1;
    const span = max - min;
    const next = clampValue(scrubStartRef.current.startVal + (dx / 160) * span * sensitivity);
    onChange(next);
  };

  const handleLabelPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    if (!scrubStartRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    scrubStartRef.current = null;
    onCommit?.(value);
  };

  const commitText = () => {
    setEditing(false);
    const parsed = parseClampedNumericInput(draftText, min, max, step, precision);
    if (parsed !== null) {
      onChange(parsed);
      onCommit?.(parsed);
    }
  };

  const fillLeftPct = bipolar ? Math.min(zeroRatio, ratio) * 100 : 0;
  const fillWidthPct = bipolar ? Math.abs(ratio - zeroRatio) * 100 : ratio * 100;

  return (
    <div className="group flex flex-col gap-1 py-0.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <button
          type="button"
          disabled={disabled}
          onPointerDown={handleLabelPointerDown}
          onPointerMove={handleLabelPointerMove}
          onPointerUp={handleLabelPointerUp}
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
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitText();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setEditing(false);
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
                  handleReset();
                  return;
                }
                editOpenedAtRef.current = Date.now();
                setDraftText(value.toFixed(precision));
                setEditing(true);
              }}
              onDoubleClick={handleReset}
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
          onChange={(e) => onChange(clampValue(Number.parseFloat(e.target.value)))}
          onPointerUp={() => onCommit?.(value)}
          onKeyUp={() => onCommit?.(value)}
          onDoubleClick={handleReset}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}
