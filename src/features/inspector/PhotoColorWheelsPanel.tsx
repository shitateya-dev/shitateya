import { RotateCcw } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type { StudioStateController } from "../../app/useStudioState";
import {
  type ColorWheelOffsetDto,
  type ColorWheelsSpecDto,
  commands,
  type ProjectSnapshotDto_Serialize,
  type SetColorWheelsInput,
} from "../../generated/bindings";
import { photoProActions } from "../photo/photoProStore";

export type PhotoColorWheelId = "lift" | "gamma" | "gain";

export interface PhotoWheelVector {
  /** Horizontal chromatic balance in [-1, 1] (+x = warm red/yellow, -x = cool blue/cyan) */
  x: number;
  /** Vertical chromatic balance in [-1, 1] (+y = magenta, -y = green) */
  y: number;
  /** Master luma offset in [-1, 1] */
  luma: number;
}

export interface PhotoColorWheelsState {
  lift: PhotoWheelVector;
  gamma: PhotoWheelVector;
  gain: PhotoWheelVector;
}

export interface PhotoColorWheelMeta {
  id: PhotoColorWheelId;
  label: string;
  englishLabel: string;
}

export const PHOTO_COLOR_WHEEL_SPECS: readonly PhotoColorWheelMeta[] = [
  { id: "lift", label: "暗部", englishLabel: "Lift" },
  { id: "gamma", label: "中間", englishLabel: "Gamma" },
  { id: "gain", label: "明部", englishLabel: "Gain" },
];

export const ZERO_PHOTO_WHEEL_VECTOR: PhotoWheelVector = { x: 0, y: 0, luma: 0 };

const SQRT3 = Math.sqrt(3);
const SQRT3_HALF = SQRT3 / 2;
const NEUTRAL_EPSILON = 0.004;

// Calibrated 120-degree optical hue ring aligned with wheelVectorToRgbOffsetDto:
// 0deg (12h, +y) Magenta -> 60deg (2h) Red -> 120deg (4h) Yellow
// -> 180deg (6h, -y) Green -> 240deg (8h) Cyan -> 300deg (10h) Blue
const PHOTO_WHEEL_RING_GRADIENT =
  "conic-gradient(from 0deg, #d958a0 0deg, #e05555 60deg, #d4b448 120deg, #3fb97a 180deg, #38adc4 240deg, #4b8df8 300deg, #d958a0 360deg)";

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, digits = 3): number {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function createDefaultPhotoColorWheels(): PhotoColorWheelsState {
  return {
    lift: { ...ZERO_PHOTO_WHEEL_VECTOR },
    gamma: { ...ZERO_PHOTO_WHEEL_VECTOR },
    gain: { ...ZERO_PHOTO_WHEEL_VECTOR },
  };
}

export function clampPhotoWheelPoint(x: number, y: number): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const radius = Math.hypot(safeX, safeY);
  if (radius <= 1) {
    return { x: roundTo(safeX, 3), y: roundTo(safeY, 3) };
  }
  return {
    x: roundTo(safeX / radius, 3),
    y: roundTo(safeY / radius, 3),
  };
}

export function clampPhotoWheelLuma(luma: number): number {
  return roundTo(clamp(luma, -1, 1), 3);
}

export function computePhotoWheelPointFromDrag(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  paddingPx = 6,
): { x: number; y: number } {
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const usableRadius = Math.max(1, Math.min(rect.width, rect.height) / 2 - paddingPx);
  const rawX = (clientX - centerX) / usableRadius;
  const rawY = -(clientY - centerY) / usableRadius;
  return clampPhotoWheelPoint(rawX, rawY);
}

/**
 * Converts a normalized 2D wheel vector (unit disk) + luma into a zero-sum RGB offset DTO
 * bounded strictly to [-1.0, 1.0] to match Rust `ColorWheelOffset::validate`.
 */
export function wheelVectorToRgbOffsetDto(vector: PhotoWheelVector): ColorWheelOffsetDto {
  const pt = clampPhotoWheelPoint(vector.x, vector.y);
  const r = roundTo(clamp(pt.x * SQRT3_HALF + pt.y * 0.5, -1, 1), 3);
  const g = roundTo(clamp(-pt.y, -1, 1), 3);
  const b = roundTo(clamp(-pt.x * SQRT3_HALF + pt.y * 0.5, -1, 1), 3);
  return {
    r,
    g,
    b,
    luma: clampPhotoWheelLuma(vector.luma),
  };
}

/**
 * Projects a backend `ColorWheelOffsetDto` back onto the 2D unit-disk wheel vector.
 */
export function rgbOffsetDtoToWheelVector(
  offset: ColorWheelOffsetDto | null | undefined,
): PhotoWheelVector {
  if (!offset) return { ...ZERO_PHOTO_WHEEL_VECTOR };
  const r = clamp(offset.r ?? 0, -1, 1);
  const g = clamp(offset.g ?? 0, -1, 1);
  const b = clamp(offset.b ?? 0, -1, 1);
  const rawX = (r - b) / SQRT3;
  const rawY = (r + b - 2 * g) / 3;
  const pt = clampPhotoWheelPoint(rawX, rawY);
  return {
    x: pt.x,
    y: pt.y,
    luma: clampPhotoWheelLuma(offset.luma ?? 0),
  };
}

export function toColorWheelsSpecDto(wheels: PhotoColorWheelsState): ColorWheelsSpecDto {
  return {
    lift: wheelVectorToRgbOffsetDto(wheels.lift),
    gamma: wheelVectorToRgbOffsetDto(wheels.gamma),
    gain: wheelVectorToRgbOffsetDto(wheels.gain),
  };
}

export function fromColorWheelsSpecDto(
  dto: ColorWheelsSpecDto | null | undefined,
): PhotoColorWheelsState {
  if (!dto) return createDefaultPhotoColorWheels();
  return {
    lift: rgbOffsetDtoToWheelVector(dto.lift),
    gamma: rgbOffsetDtoToWheelVector(dto.gamma),
    gain: rgbOffsetDtoToWheelVector(dto.gain),
  };
}

export function toSetColorWheelsInput(
  projectId: string,
  wheels: PhotoColorWheelsState,
): SetColorWheelsInput {
  return {
    projectId,
    colorWheels: toColorWheelsSpecDto(wheels),
  };
}

export function updatePhotoColorWheel(
  wheels: PhotoColorWheelsState,
  wheelId: PhotoColorWheelId,
  patch: Partial<PhotoWheelVector>,
): PhotoColorWheelsState {
  const current = wheels[wheelId];
  const nextPoint = clampPhotoWheelPoint(patch.x ?? current.x, patch.y ?? current.y);
  const nextLuma = clampPhotoWheelLuma(patch.luma ?? current.luma);
  return {
    ...wheels,
    [wheelId]: {
      x: nextPoint.x,
      y: nextPoint.y,
      luma: nextLuma,
    },
  };
}

export function resetSinglePhotoColorWheel(
  wheels: PhotoColorWheelsState,
  wheelId: PhotoColorWheelId,
): PhotoColorWheelsState {
  return {
    ...wheels,
    [wheelId]: { ...ZERO_PHOTO_WHEEL_VECTOR },
  };
}

export function isPhotoWheelNeutral(vector: PhotoWheelVector): boolean {
  return (
    Math.abs(vector.x) <= NEUTRAL_EPSILON &&
    Math.abs(vector.y) <= NEUTRAL_EPSILON &&
    Math.abs(vector.luma) <= NEUTRAL_EPSILON
  );
}

export function isPhotoColorWheelsNeutral(wheels: PhotoColorWheelsState): boolean {
  return (
    isPhotoWheelNeutral(wheels.lift) &&
    isPhotoWheelNeutral(wheels.gamma) &&
    isPhotoWheelNeutral(wheels.gain)
  );
}

export interface PhotoColorWheelsIpcBackend {
  setColorWheels: (input: SetColorWheelsInput) => Promise<ProjectSnapshotDto_Serialize>;
}

export async function executeSetPhotoColorWheels(
  projectId: string,
  wheels: PhotoColorWheelsState,
  backend: PhotoColorWheelsIpcBackend = commands,
): Promise<ProjectSnapshotDto_Serialize | null> {
  if (!projectId) return null;
  try {
    const updated = await backend.setColorWheels(toSetColorWheelsInput(projectId, wheels));
    photoProActions.applyTauriSnapshot(updated);
    return updated;
  } catch {
    return null;
  }
}

function formatSigned(val: number, digits = 2): string {
  const safe = Number.isFinite(val) ? val : 0;
  const fixed = Math.abs(safe) < 10 ** -digits / 2 ? (0).toFixed(digits) : safe.toFixed(digits);
  return safe > 10 ** -digits / 2 ? `+${fixed}` : fixed;
}

function computeTintGlowRgba(offset: ColorWheelOffsetDto): string {
  const r = Math.round(clamp(128 + (offset.r ?? 0) * 127, 0, 255));
  const g = Math.round(clamp(128 + (offset.g ?? 0) * 127, 0, 255));
  const b = Math.round(clamp(128 + (offset.b ?? 0) * 127, 0, 255));
  const intensity = Math.min(
    0.34,
    Math.max(Math.abs(offset.r ?? 0), Math.abs(offset.g ?? 0), Math.abs(offset.b ?? 0)) * 0.36,
  );
  return `rgba(${r}, ${g}, ${b}, ${intensity.toFixed(2)})`;
}

interface SinglePhotoColorWheelProps {
  meta: PhotoColorWheelMeta;
  vector: PhotoWheelVector;
  disabled: boolean;
  onChange: (next: PhotoWheelVector) => void;
  onReset: () => void;
}

function SinglePhotoColorWheel({
  meta,
  vector,
  disabled,
  onChange,
  onReset,
}: SinglePhotoColorWheelProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const isModified = !isPhotoWheelNeutral(vector);
  const rgbOffset = useMemo(() => wheelVectorToRgbOffsetDto(vector), [vector]);
  const tintGlow = useMemo(() => computeTintGlowRgba(rgbOffset), [rgbOffset]);

  const updateFromClientPos = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg || disabled) return;
    const pt = computePhotoWheelPointFromDrag(clientX, clientY, svg.getBoundingClientRect(), 5);
    onChange({
      ...vector,
      x: pt.x,
      y: pt.y,
    });
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    updateFromClientPos(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current || disabled) return;
    updateFromClientPos(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? 0.15 : 0.05;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x - step, vector.y);
      onChange({ ...vector, x: pt.x, y: pt.y });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x + step, vector.y);
      onChange({ ...vector, x: pt.x, y: pt.y });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x, vector.y + step);
      onChange({ ...vector, x: pt.x, y: pt.y });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x, vector.y - step);
      onChange({ ...vector, x: pt.x, y: pt.y });
    } else if (e.key === "0" || e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      e.stopPropagation();
      onReset();
    }
  };

  // Map normalized [-1, 1] vector onto 84x84 SVG coordinates (center 42, usable radius 32)
  const center = 42;
  const maxR = 32;
  const puckX = Number((center + vector.x * maxR).toFixed(2));
  const puckY = Number((center - vector.y * maxR).toFixed(2));
  const lumaRatio = (vector.luma + 1) / 2;

  return (
    <div
      data-photo-color-wheel={meta.id}
      className={`flex min-w-0 flex-col items-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-1 py-1.5 ${
        disabled ? "opacity-50" : ""
      }`}
    >
      {/* Wheel Header + Individual Reset */}
      <div className="mb-1 flex w-full items-center justify-between gap-0.5 px-0.5">
        <div className="flex min-w-0 items-baseline gap-0.5">
          <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
            {meta.label}
          </span>
          <span className="hidden text-[8px] tracking-[0.03em] text-[var(--text-muted)] sm:inline">
            {meta.englishLabel}
          </span>
        </div>
        <button
          type="button"
          disabled={disabled || !isModified}
          onClick={onReset}
          aria-label={`${meta.label} (${meta.englishLabel}) ホイールをリセット`}
          title={`${meta.label} (${meta.englishLabel}) をリセット`}
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
            isModified
              ? "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "pointer-events-none opacity-25"
          }`}
        >
          <RotateCcw className="h-2.5 w-2.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* Circular Hue Ring + Interactive SVG Wheel */}
      <div
        className="relative aspect-square w-full max-w-[76px] rounded-full p-[3.5px]"
        style={{ background: PHOTO_WHEEL_RING_GRADIENT }}
      >
        <div className="relative h-full w-full overflow-hidden rounded-full border border-[#0f1013] bg-[#141518]">
          <svg
            ref={svgRef}
            viewBox="0 0 84 84"
            role="application"
            tabIndex={disabled ? -1 : 0}
            data-photo-wheel-svg={meta.id}
            aria-label={`${meta.label} (${meta.englishLabel}) カラーホイール`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={onReset}
            onKeyDown={handleKeyDown}
            className={`block h-full w-full touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-focus)] ${
              disabled ? "cursor-not-allowed" : "cursor-crosshair"
            }`}
          >
            <title>{`${meta.label} (${meta.englishLabel}) ドラッグで色調調整 / ダブルクリックでリセット`}</title>
            {/* Dynamic chromatic tint backdrop */}
            <circle cx="42" cy="42" r="39" fill={tintGlow} />
            {/* Precision concentric guide rings */}
            <circle cx="42" cy="42" r="33" fill="none" stroke="#262a32" strokeWidth="1" />
            <circle
              cx="42"
              cy="42"
              r="16.5"
              fill="none"
              stroke="#242830"
              strokeWidth="0.75"
              strokeDasharray="2 2"
            />
            {/* Neutral center crosshairs */}
            <line x1="6" y1="42" x2="78" y2="42" stroke="#282c35" strokeWidth="0.8" />
            <line x1="42" y1="6" x2="42" y2="78" stroke="#282c35" strokeWidth="0.8" />
            <circle cx="42" cy="42" r="1.5" fill="#4f5666" />
            {/* Chroma displacement vector */}
            {(Math.abs(vector.x) > 0.01 || Math.abs(vector.y) > 0.01) && (
              <line
                x1="42"
                y1="42"
                x2={puckX}
                y2={puckY}
                stroke="#4b8df8"
                strokeWidth="1.2"
                strokeOpacity="0.85"
              />
            )}
            {/* Draggable crosshair puck */}
            <g data-wheel-puck={meta.id} transform={`translate(${puckX}, ${puckY})`}>
              <circle
                cx="0"
                cy="0"
                r="5.2"
                fill="#141518"
                fillOpacity="0.82"
                stroke={isModified ? "#4b8df8" : "#c4c9d4"}
                strokeWidth="1.4"
              />
              <line x1="-2.8" y1="0" x2="2.8" y2="0" stroke="#e6e8ec" strokeWidth="0.9" />
              <line x1="0" y1="-2.8" x2="0" y2="2.8" stroke="#e6e8ec" strokeWidth="0.9" />
            </g>
          </svg>
        </div>
      </div>

      {/* Master Luma Jog Slider */}
      <div className="mt-1.5 w-full space-y-0.5 px-0.5">
        <div className="relative flex h-3.5 items-center">
          <div className="pointer-events-none relative h-[4px] w-full overflow-hidden rounded-[1px] border border-[var(--border-default)] bg-[#141518]">
            <span className="absolute bottom-0 left-1/2 top-0 w-[1px] bg-[var(--text-muted)]" />
            <span
              className="absolute bottom-0 top-0 bg-[var(--accent-focus)]"
              style={{
                left: `${Math.min(0.5, lumaRatio) * 100}%`,
                width: `${Math.abs(lumaRatio - 0.5) * 100}%`,
              }}
            />
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.02}
            value={vector.luma}
            disabled={disabled}
            aria-label={`${meta.label} (${meta.englishLabel}) 輝度`}
            title="輝度オフセット（ダブルクリックで 0 に戻す）"
            onChange={(e) =>
              onChange({
                ...vector,
                luma: clampPhotoWheelLuma(Number.parseFloat(e.target.value)),
              })
            }
            onDoubleClick={() => onChange({ ...vector, luma: 0 })}
            className="st-range absolute inset-0 h-full w-full opacity-95"
          />
        </div>
        <div className="flex items-center justify-between text-[9px] text-[var(--text-muted)] tabular-nums">
          <span>Y</span>
          <span className="text-[var(--text-secondary)]">{formatSigned(vector.luma, 2)}</span>
        </div>
      </div>

      {/* Compact RGB Offset Readout */}
      <div className="mt-0.5 grid w-full grid-cols-3 gap-0.5 text-center text-[8px] tabular-nums text-[var(--text-muted)]">
        <span title={`R ${formatSigned(rgbOffset.r ?? 0, 2)}`} className="truncate text-[#e07070]">
          {formatSigned(rgbOffset.r ?? 0, 2)}
        </span>
        <span title={`G ${formatSigned(rgbOffset.g ?? 0, 2)}`} className="truncate text-[#58c488]">
          {formatSigned(rgbOffset.g ?? 0, 2)}
        </span>
        <span title={`B ${formatSigned(rgbOffset.b ?? 0, 2)}`} className="truncate text-[#6fa4fa]">
          {formatSigned(rgbOffset.b ?? 0, 2)}
        </span>
      </div>
    </div>
  );
}

export interface PhotoColorWheelsPanelProps {
  studio: StudioStateController;
  project?: ProjectSnapshotDto_Serialize | null;
  wheels?: PhotoColorWheelsState;
  onChange?: (next: PhotoColorWheelsState, dto: ColorWheelsSpecDto) => void;
  onSyncColorWheels?: (input: SetColorWheelsInput) => void | Promise<void>;
}

export function PhotoColorWheelsPanel({
  studio,
  project: projectProp,
  wheels: controlledWheels,
  onChange,
  onSyncColorWheels,
}: PhotoColorWheelsPanelProps) {
  const effectiveProject = projectProp !== undefined ? projectProp : studio.project;
  const projectKey = effectiveProject?.id ?? "__none__";
  const [localByProject, setLocalByProject] = useState<Record<string, PhotoColorWheelsState>>({});

  const activeWheels = useMemo<PhotoColorWheelsState>(() => {
    if (controlledWheels) return controlledWheels;
    const localOverride = localByProject[projectKey];
    if (localOverride) return localOverride;
    return fromColorWheelsSpecDto(effectiveProject?.colorWheels);
  }, [controlledWheels, effectiveProject?.colorWheels, localByProject, projectKey]);

  const isNeutral = isPhotoColorWheelsNeutral(activeWheels);
  const disabled = !effectiveProject;

  const commitWheels = (next: PhotoColorWheelsState) => {
    if (!controlledWheels) {
      setLocalByProject((prev) => ({
        ...prev,
        [projectKey]: next,
      }));
    }
    const dto = toColorWheelsSpecDto(next);
    onChange?.(next, dto);

    if (!effectiveProject) return;
    if (onSyncColorWheels) {
      void onSyncColorWheels(toSetColorWheelsInput(effectiveProject.id, next));
      return;
    }
    if (studio.clientMode === "tauri") {
      void executeSetPhotoColorWheels(effectiveProject.id, next);
    }
  };

  const handleWheelChange = (wheelId: PhotoColorWheelId, nextVector: PhotoWheelVector) => {
    commitWheels(updatePhotoColorWheel(activeWheels, wheelId, nextVector));
  };

  const handleWheelReset = (wheelId: PhotoColorWheelId) => {
    commitWheels(resetSinglePhotoColorWheel(activeWheels, wheelId));
  };

  const handleResetAll = () => {
    commitWheels(createDefaultPhotoColorWheels());
  };

  return (
    <div data-testid="photo-color-wheels-panel" className="space-y-2 px-2 py-2">
      {/* Status & Global Reset Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            3-way プライマリ
          </span>
          <span
            className={`rounded-[2px] px-1 py-0 text-[9px] font-medium ${
              isNeutral
                ? "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                : "border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] text-[var(--text-primary)]"
            }`}
          >
            {isNeutral ? "ニュートラル" : "調整中"}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled || isNeutral}
          onClick={handleResetAll}
          aria-label="3-way カラーホイールをすべてリセット"
          title="Lift / Gamma / Gain をすべて初期化"
          className="flex h-[20px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <RotateCcw className="h-2.5 w-2.5" />
          <span>全リセット</span>
        </button>
      </div>

      {/* 3-Way Lift / Gamma / Gain Interactive SVG Wheels */}
      <div className="grid grid-cols-3 gap-1">
        {PHOTO_COLOR_WHEEL_SPECS.map((meta) => (
          <SinglePhotoColorWheel
            key={meta.id}
            meta={meta}
            vector={activeWheels[meta.id]}
            disabled={disabled}
            onChange={(nextVec) => handleWheelChange(meta.id, nextVec)}
            onReset={() => handleWheelReset(meta.id)}
          />
        ))}
      </div>

      {/* Footer Telemetry / Sync Hint */}
      <div className="flex items-center justify-between text-[9px] text-[var(--text-muted)]">
        <span>R / G / B ＆ Y 独立補正</span>
        <span>{studio.clientMode === "tauri" ? "IPC リアルタイム同期" : "ローカルプレビュー"}</span>
      </div>
    </div>
  );
}
