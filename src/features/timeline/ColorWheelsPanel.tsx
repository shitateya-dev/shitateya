import {
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Power,
  Redo2,
  RotateCcw,
  Undo2,
} from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import { ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import { isStudioBlockingModalOpen } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { ClipColorAdjustmentDto, TimelineClipDto_Serialize } from "../../generated/bindings";
import { type ColorMatchWipeConfig, ColorMatchWipePanel } from "../color/ColorMatchWipePanel";
import {
  type ColorMatchWipeState,
  clipColorMatchActions,
  createDefaultColorMatchWipeState,
  formatColorMatchBadgeLabel,
  hasActiveColorMatchWipe,
  isColorMatchWipeNonDefault,
  mergeColorMatchPanelConfig,
  resolveClipColorMatchWipe,
  useClipColorMatchStore,
} from "../color/clipColorMatchStore";
import { clipLutActions, resolveClipLutGrading, useClipLutStore } from "../color/clipLutStore";
import {
  clampLutIntensity,
  createDefaultLutGradingState,
  LutBrowserPanel,
  type LutGradingState,
} from "../color/LutBrowserPanel";
import { type ParsedLut, resolveActiveLut } from "../color/lutCubeEngine";
import type { ScopeColorGradeParams } from "../scopes/scopeMath";
import { type VideoScopeMode, VideoScopesPanel } from "../scopes/VideoScopesPanel";
import { ColorCurvesPanel } from "./ColorCurvesPanel";
import { ColorNodeGraphPanel, type ColorNodeLiveStatus } from "./ColorNodeGraphPanel";
import {
  type ColorCurveKind,
  type ColorCurvesPresetId,
  type ColorCurvesSpec,
  getColorCurvesSummaryBadge,
  hasActiveColorCurvesEffect,
} from "./colorCurvesEngine";
import {
  colorCurvesActions,
  getClipColorCurvesHistoryCounts,
  resolveClipColorCurves,
  useColorCurvesStore,
} from "./colorCurvesStore";
import {
  type ColorNodeTemplateId,
  type ColorNodeTopology,
  cloneColorNodeGraph,
  evaluateEffectiveGradeWithNodeGraph,
  getColorNodeTemplateById,
  isColorNodeGraphDefault,
  type SerialCustomGradeDelta,
  summarizeColorNodePipeline,
} from "./colorNodeGraphEngine";
import {
  colorNodeGraphActions,
  getClipColorNodeGraphHistoryCounts,
  resolveClipColorNodeGraph,
  useColorNodeGraphStore,
} from "./colorNodeGraphStore";
import {
  type ColorGradeClipboard,
  type ColorWheelId,
  type ColorWheelVector,
  clampWheelPoint,
  createColorGradeClipboard,
  deriveWheelsFromClipAdjustment,
  isClipColorAdjustmentModified,
  mapWheelsToClipAdjustment,
  resetSingleColorWheel,
  type ThreeWayColorWheels,
  ZERO_THREE_WAY_WHEELS,
} from "./colorWheelsModel";
import { FilmLookPanel } from "./FilmLookPanel";
import {
  type FilmLookPresetId,
  type FilmLookSpec,
  getFilmLookSummaryBadge,
  isFilmLookDefault,
} from "./filmLookEngine";
import { filmLookActions, resolveClipFilmLook, useFilmLookStore } from "./filmLookStore";
import { HslQualifierPanel } from "./HslQualifierPanel";
import {
  type HslQualifierConfig,
  type HslQualifierPresetId,
  isHslQualifierDefault,
  normalizeHueDeg,
} from "./hslQualifierEngine";
import { PowerGradesGalleryPanel } from "./PowerGradesGalleryPanel";
import { PowerWindowPanel } from "./PowerWindowPanel";
import {
  applyGradeRecipeToClip,
  applyGradeRecipeToTimelineTrack,
  type BatchGradeApplyResult,
  type ClipColorProContext,
  extractGradeRecipeFromClip,
  extractGradeRecipeFromClipboard,
  type GradePasteMask,
  grabStillFromClip,
  hasAnyGradePasteMaskSelected,
  type PowerGradeCategory,
  type PowerGradeStill,
  powerGradesStoreActions,
  usePowerGradesStore,
} from "./powerGradesEngine";
import {
  getPowerWindowShapeLabel,
  isPowerWindowDefault,
  type PowerWindowConfig,
  type PowerWindowPresetId,
} from "./powerWindowEngine";
import {
  proEditsStoreActions,
  resolveClipHslQualifier,
  resolveClipPowerWindow,
  useProEditsState,
} from "./proEditsStore";

export function buildClipScopeColorGrade(
  adjustment: ClipColorAdjustmentDto | null | undefined,
): ScopeColorGradeParams {
  return {
    exposure: adjustment?.exposure ?? 0,
    contrast: adjustment?.contrast ?? 0,
    saturation: adjustment?.saturation ?? 0,
    temperature: adjustment?.temperature ?? 0,
    tint: adjustment?.tint ?? 0,
  };
}

export interface ColorWheelsKeyDownEventLike {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
  readonly target: EventTarget | null;
  preventDefault(): void;
}

export interface ColorWheelsKeyDownContext {
  readonly mode: string;
  readonly exportModalOpen: boolean;
  readonly modalOpen?: boolean;
  readonly hasSelectedClip: boolean;
  readonly onToggleAllBypass: () => void;
}

export function handleColorWheelsKeyDown(
  event: ColorWheelsKeyDownEventLike,
  ctx: ColorWheelsKeyDownContext,
): boolean {
  if (event.defaultPrevented || event.repeat || ctx.exportModalOpen || ctx.modalOpen) return false;
  if (isImeComposingKeyEvent(event)) return false;
  if (ctx.mode !== "timeline" || !ctx.hasSelectedClip) return false;
  if (event.metaKey || event.ctrlKey || event.altKey || !event.shiftKey) return false;
  const target = event.target as HTMLElement | null;
  const tag = target?.tagName?.toUpperCase() ?? "";
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target?.isContentEditable ||
    target?.closest?.("[contenteditable='true']")
  ) {
    return false;
  }
  if (event.key.toLowerCase() === "d" || event.code === "KeyD") {
    event.preventDefault();
    ctx.onToggleAllBypass();
    return true;
  }
  return false;
}

export interface ColorWheelsPanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
  clipboard?: ColorGradeClipboard | null;
  onCopyClipboard?: (clipboard: ColorGradeClipboard) => void;
  initialScopesOpen?: boolean;
  initialScopeMode?: VideoScopeMode;
  initialLutOpen?: boolean;
  initialColorMatchOpen?: boolean;
  initialPowerGradesOpen?: boolean;
  initialPowerWindowOpen?: boolean;
  initialHslQualifierOpen?: boolean;
  initialNodeGraphOpen?: boolean;
  initialFilmLookOpen?: boolean;
  initialColorCurvesOpen?: boolean;
  clipLutGrading?: LutGradingState;
  customLuts?: readonly ParsedLut[];
  clipColorMatch?: ColorMatchWipeState;
  onClipLutChange?: (clipId: string, next: LutGradingState) => void;
  onImportLut?: (lut: ParsedLut) => void;
  onClipColorMatchChange?: (clipId: string, next: ColorMatchWipeState) => void;
}

interface WheelMeta {
  id: ColorWheelId;
  title: string;
  sublabel: string;
}

const WHEEL_SPECS: readonly WheelMeta[] = [
  { id: "lift", title: "暗部", sublabel: "Lift" },
  { id: "gamma", title: "中間", sublabel: "Gamma" },
  { id: "gain", title: "明部", sublabel: "Gain" },
];

const UNIFIED_PASTE_MASK_PILLS: readonly {
  readonly key: keyof GradePasteMask;
  readonly label: string;
  readonly title: string;
}[] = [
  { key: "wheels", label: "ホイール", title: "Lift / Gamma / Gain ホイールを適用・貼り付け" },
  { key: "tone", label: "トーン", title: "露出・コントラスト・彩度を適用・貼り付け" },
  {
    key: "whiteBalance",
    label: "WB",
    title: "色温度・ティント・自動ホワイトバランスを適用・貼り付け",
  },
  { key: "lut", label: "LUT", title: "3D LUT (.cube) と適用強度を適用・貼り付け" },
  {
    key: "nodes",
    label: "ノード",
    title: "カラーノード構成（直列・並列・個別バイパス）を貼り付け",
  },
  { key: "curves", label: "カーブ", title: "トーン・色相カーブ調整を貼り付け" },
] as const;

function formatUnifiedMaskSummary(mask: GradePasteMask): string {
  const active = UNIFIED_PASTE_MASK_PILLS.filter((pill) =>
    pill.key === "nodes" || pill.key === "curves" ? (mask[pill.key] ?? true) : mask[pill.key],
  ).map((pill) => pill.label);
  if (active.length === UNIFIED_PASTE_MASK_PILLS.length) return "全項目";
  if (active.length === 0) return "未選択";
  return active.join("+");
}

// Calibrated optical hue ring matching our (x=temp, y=tint) axes:
// 0deg (12h, +y) Magenta -> 90deg (3h, +x) Warm Orange -> 180deg (6h, -y) Green -> 270deg (9h, -x) Cool Blue
const COLOR_WHEEL_RING_GRADIENT =
  "conic-gradient(from 0deg, #cf569c 0deg, #d85a5a 55deg, #d89b42 105deg, #b8b848 145deg, #3fb97a 180deg, #36a4be 230deg, #4b8df8 275deg, #8b68d8 320deg, #cf569c 360deg)";

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function clampUnitRange(val: number): number | null {
  if (!Number.isFinite(val)) return null;
  return Math.max(-1, Math.min(1, val));
}

export function formatSigned(val: number, digits = 2): string {
  const safe = Number.isFinite(val) ? val : 0;
  const zeroThreshold = 0.5 * 10 ** -digits;
  if (Math.abs(safe) < zeroThreshold) {
    return (0).toFixed(digits);
  }
  const fixed = safe.toFixed(digits);
  return safe > 0 ? `+${fixed}` : fixed;
}

function adjustmentsClose(a: ClipColorAdjustmentDto, b: ClipColorAdjustmentDto): boolean {
  return (
    Math.abs((a.exposure ?? 0) - (b.exposure ?? 0)) < 0.02 &&
    Math.abs((a.contrast ?? 0) - (b.contrast ?? 0)) < 0.02 &&
    Math.abs((a.highlights ?? 0) - (b.highlights ?? 0)) < 0.02 &&
    Math.abs((a.shadows ?? 0) - (b.shadows ?? 0)) < 0.02 &&
    Math.abs((a.temperature ?? 0) - (b.temperature ?? 0)) < 0.02 &&
    Math.abs((a.tint ?? 0) - (b.tint ?? 0)) < 0.02
  );
}

interface SingleColorWheelProps {
  meta: WheelMeta;
  clipKey: string;
  vector: ColorWheelVector;
  disabled: boolean;
  onChange: (next: ColorWheelVector) => void;
  onReset: () => void;
}

function SingleColorWheel({
  meta,
  clipKey,
  vector,
  disabled,
  onChange,
  onReset,
}: SingleColorWheelProps) {
  const wheelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    clipKey: string;
    startVector: ColorWheelVector;
    lastVector: ColorWheelVector;
  } | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const latestOnChangeRef = useRef(onChange);
  latestOnChangeRef.current = onChange;
  const latestVectorRef = useRef(vector);
  latestVectorRef.current = vector;
  const latestClipKeyRef = useRef(clipKey);
  latestClipKeyRef.current = clipKey;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const isModified =
    Math.abs(vector.x) > 0.005 || Math.abs(vector.y) > 0.005 || Math.abs(vector.luma) > 0.005;

  const clearAbortListeners = () => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelDrag = (revert: boolean) => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(wheelRef.current, active.pointerId);
    if (
      revert &&
      mountedRef.current &&
      !disabledRef.current &&
      active.clipKey === latestClipKeyRef.current &&
      (Math.abs(active.lastVector.x - active.startVector.x) > 1e-5 ||
        Math.abs(active.lastVector.y - active.startVector.y) > 1e-5 ||
        Math.abs(active.lastVector.luma - active.startVector.luma) > 1e-5)
    ) {
      latestOnChangeRef.current(active.startVector);
    }
  };
  const cancelDragRef = useRef(cancelDrag);
  cancelDragRef.current = cancelDrag;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelDragRef.current(false);
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      cancelDragRef.current(false);
    }
  }, [disabled]);

  const prevClipKeyRef = useRef(clipKey);
  useEffect(() => {
    if (prevClipKeyRef.current !== clipKey) {
      prevClipKeyRef.current = clipKey;
      cancelDragRef.current(false);
    }
  }, [clipKey]);

  const updateFromClientPos = (clientX: number, clientY: number) => {
    const el = wheelRef.current;
    const active = dragRef.current;
    if (
      !el ||
      !active ||
      disabledRef.current ||
      active.clipKey !== latestClipKeyRef.current ||
      !Number.isFinite(clientX) ||
      !Number.isFinite(clientY)
    ) {
      return;
    }
    const rect = el.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return;
    }
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = rect.width / 2 - 6;
    if (!Number.isFinite(radius) || radius <= 0) return;
    const rawX = (clientX - cx) / radius;
    const rawY = -(clientY - cy) / radius;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return;
    const clamped = clampWheelPoint(rawX, rawY);
    const nextVector: ColorWheelVector = {
      ...latestVectorRef.current,
      x: clamped.x,
      y: clamped.y,
    };
    active.lastVector = nextVector;
    latestOnChangeRef.current(nextVector);
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabledRef.current || e.button !== 0 || e.isPrimary === false || dragRef.current) return;
    const el = wheelRef.current;
    if (!el || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = el.getBoundingClientRect();
    const radius = rect.width / 2 - 6;
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      !Number.isFinite(radius) ||
      radius <= 0
    ) {
      return;
    }
    const start = { ...latestVectorRef.current };
    dragRef.current = {
      pointerId: e.pointerId,
      clipKey: latestClipKeyRef.current,
      startVector: start,
      lastVector: start,
    };
    trySetPointerCapture(e.currentTarget, e.pointerId);
    abortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelDragRef.current(true),
    });
    updateFromClientPos(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (
      !active ||
      disabledRef.current ||
      active.clipKey !== latestClipKeyRef.current ||
      !matchesActivePointerId(active.pointerId, e.pointerId)
    ) {
      return;
    }
    updateFromClientPos(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    dragRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(e.currentTarget, active.pointerId);
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    cancelDrag(true);
  };

  // Map normalized [-1, 1] vector onto 84x84 SVG space (center 42, usable radius 33)
  const center = 42;
  const maxR = 33;
  const safeX = Number.isFinite(vector.x) ? Math.max(-1, Math.min(1, vector.x)) : 0;
  const safeY = Number.isFinite(vector.y) ? Math.max(-1, Math.min(1, vector.y)) : 0;
  const safeLuma = Number.isFinite(vector.luma) ? Math.max(-1, Math.min(1, vector.luma)) : 0;
  const puckX = center + safeX * maxR;
  const puckY = center - safeY * maxR;
  const lumaRatio = (safeLuma + 1) / 2;

  return (
    <div
      data-color-wheel={meta.id}
      className={`flex flex-col items-center rounded-[3px] border px-1 py-1.5 ${
        disabled
          ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
          : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      }`}
    >
      {/* Header: Title + Individual Reset */}
      <div className="mb-1 flex w-full items-center justify-between gap-0.5 px-0.5">
        <div className="flex min-w-0 flex-col leading-tight">
          <span
            className={`text-[10px] font-semibold ${
              disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-primary)]"
            }`}
          >
            {meta.title}
          </span>
          <span
            className={`text-[10px] tracking-[0.02em] ${
              disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
            }`}
          >
            {meta.sublabel}
          </span>
        </div>
        <button
          type="button"
          disabled={disabled || !isModified}
          onClick={() => {
            if (disabled || !isModified) return;
            onReset();
          }}
          aria-label={`${meta.title} (${meta.sublabel}) ホイールをリセット`}
          title={`${meta.title} (${meta.sublabel}) をリセット`}
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
        >
          <RotateCcw className="h-2.5 w-2.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* Circular Hue Ring + Interactive Dark Reticle */}
      <div
        ref={wheelRef}
        role="application"
        aria-label={`${meta.title} (${meta.sublabel}) カラーホイール`}
        aria-disabled={disabled}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onDoubleClick={() => {
          if (disabled) return;
          onReset();
        }}
        title={`${meta.title} (${meta.sublabel}) ドラッグで色味調整・ダブルクリックでリセット`}
        className={`relative h-[80px] w-[80px] rounded-full p-[4px] ${
          disabled ? "cursor-not-allowed" : "cursor-crosshair"
        }`}
        style={{ background: COLOR_WHEEL_RING_GRADIENT }}
      >
        <div className="relative h-full w-full overflow-hidden rounded-full border border-[var(--border-default)] bg-[var(--meter-well-bg)]">
          <svg
            viewBox="0 0 84 84"
            className="pointer-events-none block h-full w-full"
            aria-hidden="true"
          >
            {/* Outer & mid concentric precision guides */}
            <circle
              cx="42"
              cy="42"
              r="34"
              fill="none"
              stroke="var(--border-default)"
              strokeWidth="1"
            />
            <circle
              cx="42"
              cy="42"
              r="17"
              fill="none"
              stroke="var(--border-default)"
              strokeWidth="0.75"
              strokeDasharray="2 2"
            />
            {/* Neutral center crosshairs */}
            <line x1="6" y1="42" x2="78" y2="42" stroke="var(--border-default)" strokeWidth="0.8" />
            <line x1="42" y1="6" x2="42" y2="78" stroke="var(--border-default)" strokeWidth="0.8" />
            {/* Center origin dot */}
            <circle cx="42" cy="42" r="1.5" fill="var(--canvas-hud-muted)" />
            {/* Active chroma displacement vector */}
            {(Math.abs(safeX) > 0.01 || Math.abs(safeY) > 0.01) && (
              <line
                x1="42"
                y1="42"
                x2={puckX}
                y2={puckY}
                stroke="var(--accent-focus)"
                strokeWidth="1.2"
              />
            )}
            {/* Draggable crosshair target puck */}
            <g transform={`translate(${puckX}, ${puckY})`}>
              <circle
                cx="0"
                cy="0"
                r="5.2"
                fill="var(--meter-well-bg)"
                stroke={isModified ? "var(--accent-focus)" : "var(--canvas-hud-muted)"}
                strokeWidth="1.4"
              />
              <line x1="-3" y1="0" x2="3" y2="0" stroke="var(--canvas-hud-fg)" strokeWidth="0.9" />
              <line x1="0" y1="-3" x2="0" y2="3" stroke="var(--canvas-hud-fg)" strokeWidth="0.9" />
            </g>
          </svg>
        </div>
      </div>

      {/* Master Luma Wheel Slider (DaVinci Resolve Style Horizontal Jog Wheel) */}
      <div className="mt-1.5 w-full space-y-0.5 px-0.5">
        <div className="relative flex h-3.5 items-center">
          <div className="pointer-events-none relative h-[4px] w-full overflow-hidden rounded-[1px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
            <span className="absolute bottom-0 left-1/2 top-0 w-[1px] bg-[var(--text-muted)]" />
            <span
              className={`absolute bottom-0 top-0 ${
                disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
              }`}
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
            value={safeLuma}
            disabled={disabled}
            aria-label={`${meta.title} (${meta.sublabel}) 輝度ホイール`}
            onChange={(e) => {
              if (disabled) return;
              const luma = clampUnitRange(Number.parseFloat(e.target.value));
              if (luma === null) return;
              onChange({
                ...latestVectorRef.current,
                luma,
              });
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (disabled) return;
              onChange({ ...latestVectorRef.current, luma: 0 });
            }}
            className="st-range absolute inset-0 h-full w-full"
          />
        </div>
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
          <span>Y</span>
          <span
            className={
              disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
            }
          >
            {formatSigned(safeLuma, 2)}
          </span>
        </div>
      </div>
    </div>
  );
}

export function ColorWheelsPanel({
  studio,
  selectedClip,
  clipboard,
  onCopyClipboard,
  initialScopesOpen,
  initialScopeMode = "quad",
  initialLutOpen,
  initialColorMatchOpen,
  initialPowerGradesOpen,
  initialPowerWindowOpen,
  initialHslQualifierOpen,
  initialNodeGraphOpen,
  initialFilmLookOpen,
  initialColorCurvesOpen,
  clipLutGrading: controlledClipLutGrading,
  customLuts: controlledCustomLuts,
  clipColorMatch: controlledClipColorMatch,
  onClipLutChange,
  onImportLut,
  onClipColorMatchChange,
}: ColorWheelsPanelProps) {
  const defaultSecondaryOpen = studio.density === "desktop";
  const [internalClipboard, setInternalClipboard] = useState<ColorGradeClipboard | null>(null);
  const [wheelsByClip, setWheelsByClip] = useState<Record<string, ThreeWayColorWheels>>({});
  const [statusNote, setStatusNote] = useState<{ scopeKey: string; text: string } | null>(null);
  const [panelError, setPanelError] = useState<{ scopeKey: string; text: string } | null>(null);
  const [batchApplying, setBatchApplying] = useState(false);
  const [scopesOpen, setScopesOpen] = useState(initialScopesOpen ?? defaultSecondaryOpen);
  const [lutOpen, setLutOpen] = useState(initialLutOpen ?? defaultSecondaryOpen);
  const [colorMatchOpen, setColorMatchOpen] = useState(
    initialColorMatchOpen ?? defaultSecondaryOpen,
  );
  const [powerGradesOpen, setPowerGradesOpen] = useState(
    initialPowerGradesOpen ?? defaultSecondaryOpen,
  );
  const [powerWindowOpen, setPowerWindowOpen] = useState(initialPowerWindowOpen ?? false);
  const [hslQualifierOpen, setHslQualifierOpen] = useState(initialHslQualifierOpen ?? false);
  const [nodeGraphOpen, setNodeGraphOpen] = useState(initialNodeGraphOpen ?? false);
  const [filmLookOpen, setFilmLookOpen] = useState(initialFilmLookOpen ?? false);
  const [colorCurvesOpen, setColorCurvesOpen] = useState(initialColorCurvesOpen ?? false);
  const [powerGradesFeedback, setPowerGradesFeedback] = useState<{
    scopeKey: string;
    text: string;
  } | null>(null);
  const [powerGradesImportError, setPowerGradesImportError] = useState<{
    scopeKey: string;
    text: string;
  } | null>(null);
  const clipLutStore = useClipLutStore();
  const clipColorMatchStore = useClipColorMatchStore();
  const powerGradesStore = usePowerGradesStore();
  const proEditsState = useProEditsState();
  const colorNodeGraphStore = useColorNodeGraphStore();
  const filmLookStore = useFilmLookStore();
  const colorCurvesStore = useColorCurvesStore();
  const projectScopeId =
    typeof studio.project?.id === "string" && studio.project.id.trim().length > 0
      ? studio.project.id.trim()
      : "default";
  const selectedClipId = selectedClip?.id ?? "";
  const selectedClipTrackId = selectedClip
    ? ((studio.timeline?.tracks ?? []).find((t) => t.clips.some((c) => c.id === selectedClip.id))
        ?.id ?? "")
    : "";
  const currentScopeKey = JSON.stringify([projectScopeId, selectedClipTrackId, selectedClipId]);
  const mountedRef = useRef(true);
  const asyncTokenRef = useRef(0);
  const batchApplyingRef = useRef(false);
  const wheelCommitSeqRef = useRef<Record<string, number>>({});
  const currentScopeKeyRef = useRef(currentScopeKey);
  currentScopeKeyRef.current = currentScopeKey;
  const renderPrevScopeKeyRef = useRef(currentScopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== currentScopeKey) {
    renderPrevScopeKeyRef.current = currentScopeKey;
    scopeEpochRef.current += 1;
  }
  const projectScopeIdRef = useRef(projectScopeId);
  const prevCurrentScopeKeyRef = useRef(currentScopeKey);
  const pasteMaskHasAny = hasAnyGradePasteMaskSelected(powerGradesStore.pasteMask);
  const pasteMaskSummary = formatUnifiedMaskSummary(powerGradesStore.pasteMask);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      asyncTokenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (projectScopeIdRef.current !== projectScopeId) {
      projectScopeIdRef.current = projectScopeId;
      prevCurrentScopeKeyRef.current = currentScopeKey;
      asyncTokenRef.current += 1;
      wheelCommitSeqRef.current = {};
      setWheelsByClip({});
      setStatusNote(null);
      setPanelError(null);
      setPowerGradesFeedback(null);
      setPowerGradesImportError(null);
      return;
    }
    if (prevCurrentScopeKeyRef.current !== currentScopeKey) {
      prevCurrentScopeKeyRef.current = currentScopeKey;
      asyncTokenRef.current += 1;
      setStatusNote(null);
      setPanelError(null);
      setPowerGradesFeedback(null);
      setPowerGradesImportError(null);
    }
  }, [projectScopeId, currentScopeKey]);

  const showSuccess = (text: string, targetScopeKey = currentScopeKeyRef.current) => {
    if (!mountedRef.current) return;
    setPanelError(null);
    setStatusNote({ scopeKey: targetScopeKey, text });
  };

  const showError = (text: string, targetScopeKey = currentScopeKeyRef.current) => {
    if (!mountedRef.current) return;
    setStatusNote(null);
    setPowerGradesFeedback(null);
    setPanelError({ scopeKey: targetScopeKey, text });
  };

  const runStudioCall = async (
    task: () => unknown,
    options: {
      errorMessage: string;
      successMessage?: string;
      rollbackWheels?: ReadonlyArray<{
        clipId: string;
        prev: ThreeWayColorWheels | undefined;
        seq: number;
      }>;
    },
  ): Promise<boolean> => {
    const token = asyncTokenRef.current;
    const scopeKey = currentScopeKeyRef.current;
    const epoch = scopeEpochRef.current;
    try {
      const result = await task();
      if (result === null) {
        if (
          mountedRef.current &&
          token === asyncTokenRef.current &&
          epoch === scopeEpochRef.current
        ) {
          if (options.rollbackWheels) {
            setWheelsByClip((prev) => {
              const next = { ...prev };
              for (const item of options.rollbackWheels ?? []) {
                if ((wheelCommitSeqRef.current[item.clipId] ?? 0) !== item.seq) continue;
                if (item.prev) next[item.clipId] = item.prev;
                else delete next[item.clipId];
              }
              return next;
            });
          }
          showError(options.errorMessage, scopeKey);
        }
        return false;
      }
      if (
        options.successMessage &&
        mountedRef.current &&
        token === asyncTokenRef.current &&
        epoch === scopeEpochRef.current
      ) {
        showSuccess(options.successMessage, scopeKey);
      }
      return true;
    } catch {
      if (
        mountedRef.current &&
        token === asyncTokenRef.current &&
        epoch === scopeEpochRef.current
      ) {
        if (options.rollbackWheels) {
          setWheelsByClip((prev) => {
            const next = { ...prev };
            for (const item of options.rollbackWheels ?? []) {
              if ((wheelCommitSeqRef.current[item.clipId] ?? 0) !== item.seq) continue;
              if (item.prev) next[item.clipId] = item.prev;
              else delete next[item.clipId];
            }
            return next;
          });
        }
        showError(options.errorMessage, scopeKey);
      }
      return false;
    }
  };

  const activeClipboard = clipboard !== undefined ? clipboard : internalClipboard;
  const clipAdj: ClipColorAdjustmentDto = selectedClip?.adjustment ?? ZERO_CLIP_ADJUSTMENT;
  const activeClipNodeGraph = useMemo(
    () => resolveClipColorNodeGraph(colorNodeGraphStore, projectScopeId, selectedClip?.id),
    [colorNodeGraphStore, projectScopeId, selectedClip?.id],
  );
  const activeClipNodeSummary = useMemo(
    () => summarizeColorNodePipeline(activeClipNodeGraph),
    [activeClipNodeGraph],
  );
  const clipNodeGraphModified = Boolean(
    selectedClip && !isColorNodeGraphDefault(activeClipNodeGraph),
  );
  const effectiveClipAdj = useMemo(
    () => evaluateEffectiveGradeWithNodeGraph(clipAdj, activeClipNodeGraph),
    [clipAdj, activeClipNodeGraph],
  );
  const scopeColorGrade = useMemo(
    () => buildClipScopeColorGrade(effectiveClipAdj),
    [effectiveClipAdj],
  );
  const activeClipLutGrading: LutGradingState = useMemo(
    () =>
      selectedClip
        ? (controlledClipLutGrading ?? resolveClipLutGrading(clipLutStore, selectedClip.id))
        : createDefaultLutGradingState(),
    [selectedClip, controlledClipLutGrading, clipLutStore],
  );
  const effectiveCustomLuts = controlledCustomLuts ?? clipLutStore.customLuts;
  const activeClipLut = useMemo(
    () => resolveActiveLut(activeClipLutGrading.selectedLutId, effectiveCustomLuts),
    [activeClipLutGrading.selectedLutId, effectiveCustomLuts],
  );
  const clipLutIntensityPercent = Math.round(
    clampLutIntensity(activeClipLutGrading.intensity) * 100,
  );
  const clipLutModified = Boolean(
    selectedClip && activeClipLut && !activeClipLutGrading.bypassed && clipLutIntensityPercent > 0,
  );
  const clipLutImportError = selectedClip
    ? (clipLutStore.importErrorByClip[selectedClip.id] ?? null)
    : null;
  const activeClipColorMatch: ColorMatchWipeState = useMemo(
    () =>
      selectedClip
        ? (controlledClipColorMatch ??
          resolveClipColorMatchWipe(clipColorMatchStore, selectedClip.id))
        : createDefaultColorMatchWipeState(),
    [selectedClip, controlledClipColorMatch, clipColorMatchStore],
  );
  const clipColorMatchModified = Boolean(
    selectedClip && hasActiveColorMatchWipe(activeClipColorMatch),
  );
  const clipColorMatchNonDefault = Boolean(
    selectedClip && isColorMatchWipeNonDefault(activeClipColorMatch),
  );
  const clipColorMatchBadgeLabel = selectedClip
    ? formatColorMatchBadgeLabel(activeClipColorMatch)
    : null;
  const activeClipPowerWindow: PowerWindowConfig = useMemo(
    () => resolveClipPowerWindow(proEditsState, selectedClip?.id),
    [proEditsState, selectedClip?.id],
  );
  const clipPowerWindowActive = Boolean(selectedClip && activeClipPowerWindow.enabled);
  const clipPowerWindowModified = Boolean(
    selectedClip && !isPowerWindowDefault(activeClipPowerWindow),
  );
  const clipPowerWindowBadgeLabel = clipPowerWindowActive
    ? `${getPowerWindowShapeLabel(activeClipPowerWindow.shape)}${activeClipPowerWindow.invert ? "・反転" : ""}`
    : null;
  const activeClipHslQualifier: HslQualifierConfig = useMemo(
    () => resolveClipHslQualifier(proEditsState, selectedClip?.id),
    [proEditsState, selectedClip?.id],
  );
  const clipHslQualifierActive = Boolean(selectedClip && activeClipHslQualifier.enabled);
  const clipHslQualifierModified = Boolean(
    selectedClip && !isHslQualifierDefault(activeClipHslQualifier),
  );
  const clipHslQualifierBadgeLabel = clipHslQualifierActive
    ? `色相 ${Math.round(normalizeHueDeg(activeClipHslQualifier.hueCenterDeg))}°${activeClipHslQualifier.invert ? "・反転" : ""}`
    : null;
  const activeClipFilmLook: FilmLookSpec = useMemo(
    () => resolveClipFilmLook(filmLookStore, projectScopeId, selectedClip?.id),
    [filmLookStore, projectScopeId, selectedClip?.id],
  );
  const clipFilmLookActive = Boolean(selectedClip && activeClipFilmLook.enabled);
  const clipFilmLookModified = Boolean(selectedClip && !isFilmLookDefault(activeClipFilmLook));
  const clipFilmLookBadgeLabel = clipFilmLookActive
    ? getFilmLookSummaryBadge(activeClipFilmLook)
    : null;
  const activeClipColorCurves: ColorCurvesSpec = useMemo(
    () => resolveClipColorCurves(colorCurvesStore, projectScopeId, selectedClip?.id),
    [colorCurvesStore, projectScopeId, selectedClip?.id],
  );
  const clipColorCurvesActive = Boolean(
    selectedClip && hasActiveColorCurvesEffect(activeClipColorCurves),
  );
  const clipColorCurvesBadgeLabel = clipColorCurvesActive
    ? getColorCurvesSummaryBadge(activeClipColorCurves)
    : null;
  const scopeTargetLabel = selectedClip
    ? selectedClip.name.length > 20
      ? `${selectedClip.name.slice(0, 19)}…`
      : selectedClip.name
    : "クリップ未選択";

  // Keep wheel vectors synchronized when clip changes or adjustment is edited externally
  const activeWheels: ThreeWayColorWheels = (() => {
    if (!selectedClip) return ZERO_THREE_WAY_WHEELS;
    const cached = wheelsByClip[selectedClip.id];
    if (cached) {
      const mapped = mapWheelsToClipAdjustment(cached, clipAdj);
      if (adjustmentsClose(mapped, clipAdj)) {
        return cached;
      }
    }
    return deriveWheelsFromClipAdjustment(clipAdj);
  })();

  const visibleStatusNote = statusNote?.scopeKey === currentScopeKey ? statusNote.text : null;
  const visibleError = panelError?.scopeKey === currentScopeKey ? panelError.text : null;
  const visiblePowerGradesFeedback =
    powerGradesFeedback?.scopeKey === currentScopeKey ? powerGradesFeedback.text : null;
  const visiblePowerGradesImportError =
    powerGradesImportError?.scopeKey === currentScopeKey ? powerGradesImportError.text : null;

  const commitWheels = (nextWheels: ThreeWayColorWheels) => {
    if (!selectedClip) return;
    const clipId = selectedClip.id;
    const prevWheels = wheelsByClip[clipId];
    const seq = (wheelCommitSeqRef.current[clipId] ?? 0) + 1;
    wheelCommitSeqRef.current[clipId] = seq;
    setWheelsByClip((prev) => ({
      ...prev,
      [clipId]: nextWheels,
    }));
    const nextAdjustment = mapWheelsToClipAdjustment(nextWheels, clipAdj);
    void runStudioCall(() => studio.updateSelectedClipAdjustment(nextAdjustment), {
      errorMessage: "色調の保存に失敗しました",
      rollbackWheels: [{ clipId, prev: prevWheels, seq }],
    });
  };

  const handleWheelChange = (wheelId: ColorWheelId, nextVector: ColorWheelVector) => {
    commitWheels({
      ...activeWheels,
      [wheelId]: nextVector,
    });
  };

  const handleWheelReset = (wheelId: ColorWheelId) => {
    commitWheels(resetSingleColorWheel(activeWheels, wheelId));
  };

  const syncAdvancedColor = (clipId: string) => {
    if (!studio.syncClipAdvancedColor) return;
    void runStudioCall(() => studio.syncClipAdvancedColor?.(clipId), {
      errorMessage: "詳細色調の同期に失敗しました",
    });
  };

  const handleClipLutChange = (next: LutGradingState) => {
    if (!selectedClip) return;
    if (!controlledClipLutGrading) {
      clipLutActions.setClipLutGrading(selectedClip.id, next);
    }
    if (next.bypassed !== activeClipNodeSummary.lutBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(
        projectScopeId,
        selectedClip.id,
        "lut_film",
        next.bypassed,
      );
    }
    onClipLutChange?.(selectedClip.id, next);
    syncAdvancedColor(selectedClip.id);
  };

  const handleClipLutImport = (lut: ParsedLut) => {
    if (!controlledCustomLuts) {
      clipLutActions.addCustomLut(lut);
    }
    onImportLut?.(lut);
    if (studio.upsertCustomLut) {
      void runStudioCall(() => studio.upsertCustomLut?.(lut), {
        errorMessage: "カスタム LUT の保存に失敗しました",
      });
    }
    if (selectedClip) {
      syncAdvancedColor(selectedClip.id);
    }
  };

  const handleResetClipLut = () => {
    if (!selectedClip) return;
    const defaults = createDefaultLutGradingState();
    if (!controlledClipLutGrading) {
      clipLutActions.resetClipLutGrading(selectedClip.id);
    }
    onClipLutChange?.(selectedClip.id, defaults);
    syncAdvancedColor(selectedClip.id);
  };

  const handleClipColorMatchChange = (nextConfig: ColorMatchWipeConfig) => {
    if (!selectedClip) return;
    const merged = controlledClipColorMatch
      ? mergeColorMatchPanelConfig(activeClipColorMatch, nextConfig)
      : clipColorMatchActions.setClipColorMatchWipe(selectedClip.id, nextConfig);
    onClipColorMatchChange?.(selectedClip.id, merged);
  };

  const handleToggleClipColorMatchBypass = () => {
    if (!selectedClip) return;
    const next = controlledClipColorMatch
      ? { ...activeClipColorMatch, bypassed: !activeClipColorMatch.bypassed }
      : clipColorMatchActions.setClipColorMatchBypass(
          selectedClip.id,
          !activeClipColorMatch.bypassed,
        );
    onClipColorMatchChange?.(selectedClip.id, next);
  };

  const handleResetClipColorMatch = () => {
    if (!selectedClip) return;
    const defaults = controlledClipColorMatch
      ? createDefaultColorMatchWipeState()
      : clipColorMatchActions.resetClipColorMatchWipe(selectedClip.id);
    onClipColorMatchChange?.(selectedClip.id, defaults);
  };

  const handlePowerWindowChange = (nextConfig: PowerWindowConfig) => {
    if (!selectedClip) return;
    proEditsStoreActions.setPowerWindow(selectedClip.id, nextConfig);
    if (nextConfig.enabled && activeClipNodeSummary.powerWindowBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(
        projectScopeId,
        selectedClip.id,
        "power_window",
        false,
      );
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleApplyPowerWindowPreset = (presetId: PowerWindowPresetId) => {
    if (!selectedClip) return;
    proEditsStoreActions.applyPowerWindowPreset(selectedClip.id, presetId);
    colorNodeGraphActions.setNodeBypassByKind(
      projectScopeId,
      selectedClip.id,
      "power_window",
      false,
    );
    syncAdvancedColor(selectedClip.id);
  };

  const handleResetPowerWindow = () => {
    if (!selectedClip) return;
    proEditsStoreActions.resetPowerWindow(selectedClip.id);
    syncAdvancedColor(selectedClip.id);
  };

  const handleHslQualifierChange = (nextConfig: HslQualifierConfig) => {
    if (!selectedClip) return;
    proEditsStoreActions.setHslQualifier(selectedClip.id, nextConfig);
    if (nextConfig.enabled && activeClipNodeSummary.hslBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(
        projectScopeId,
        selectedClip.id,
        "hsl_qualifier",
        false,
      );
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleApplyHslQualifierPreset = (presetId: HslQualifierPresetId) => {
    if (!selectedClip) return;
    proEditsStoreActions.applyHslQualifierPreset(selectedClip.id, presetId);
    colorNodeGraphActions.setNodeBypassByKind(
      projectScopeId,
      selectedClip.id,
      "hsl_qualifier",
      false,
    );
    syncAdvancedColor(selectedClip.id);
  };

  const handleResetHslQualifier = () => {
    if (!selectedClip) return;
    proEditsStoreActions.resetHslQualifier(selectedClip.id);
    syncAdvancedColor(selectedClip.id);
  };

  const handleFilmLookChange = (nextSpec: FilmLookSpec) => {
    if (!selectedClip) return;
    filmLookActions.setClipFilmLook(projectScopeId, selectedClip.id, nextSpec);
    if (nextSpec.enabled && activeClipNodeSummary.lutBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(projectScopeId, selectedClip.id, "lut_film", false);
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleApplyFilmLookPreset = (presetId: FilmLookPresetId) => {
    if (!selectedClip) return;
    filmLookActions.applyPreset(projectScopeId, selectedClip.id, presetId);
    if (activeClipNodeSummary.lutBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(projectScopeId, selectedClip.id, "lut_film", false);
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleResetFilmLook = () => {
    if (!selectedClip) return;
    filmLookActions.resetClipFilmLook(projectScopeId, selectedClip.id);
    syncAdvancedColor(selectedClip.id);
  };

  const handleColorCurvesChange = (nextSpec: ColorCurvesSpec) => {
    if (!selectedClip) return;
    colorCurvesActions.setClipColorCurves(projectScopeId, selectedClip.id, nextSpec);
    if (nextSpec.enabled && activeClipNodeSummary.hslBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(
        projectScopeId,
        selectedClip.id,
        "hsl_qualifier",
        false,
      );
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleApplyColorCurvesPreset = (presetId: ColorCurvesPresetId) => {
    if (!selectedClip) return;
    colorCurvesActions.applyPreset(projectScopeId, selectedClip.id, presetId);
    if (activeClipNodeSummary.hslBypassed) {
      colorNodeGraphActions.setNodeBypassByKind(
        projectScopeId,
        selectedClip.id,
        "hsl_qualifier",
        false,
      );
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleResetColorCurveKind = (kind: ColorCurveKind) => {
    if (!selectedClip) return;
    colorCurvesActions.resetCurve(projectScopeId, selectedClip.id, kind);
    syncAdvancedColor(selectedClip.id);
  };

  const handleResetAllColorCurves = () => {
    if (!selectedClip) return;
    colorCurvesActions.resetClipColorCurves(projectScopeId, selectedClip.id);
    syncAdvancedColor(selectedClip.id);
  };

  const handleSelectColorNode = (nodeId: string) => {
    if (!selectedClip) return;
    colorNodeGraphActions.selectNode(projectScopeId, selectedClip.id, nodeId);
  };

  const handleToggleColorNodeBypass = (nodeId: string) => {
    if (!selectedClip) return;
    const nextGraph = colorNodeGraphActions.toggleNodeBypass(
      projectScopeId,
      selectedClip.id,
      nodeId,
    );
    const updatedNode = nextGraph.nodes.find((n) => n.id === nodeId);
    if (!updatedNode) return;

    if (updatedNode.kind === "hsl_qualifier") {
      proEditsStoreActions.setHslQualifier(selectedClip.id, {
        ...activeClipHslQualifier,
        enabled: !updatedNode.bypassed,
      });
    } else if (updatedNode.kind === "power_window") {
      proEditsStoreActions.setPowerWindow(selectedClip.id, {
        ...activeClipPowerWindow,
        enabled: !updatedNode.bypassed,
      });
    } else if (updatedNode.kind === "lut_film") {
      const nextLut: LutGradingState = {
        ...activeClipLutGrading,
        bypassed: updatedNode.bypassed,
      };
      if (!controlledClipLutGrading) {
        clipLutActions.setClipLutGrading(selectedClip.id, nextLut);
      }
      onClipLutChange?.(selectedClip.id, nextLut);
    }
    syncAdvancedColor(selectedClip.id);
  };

  const handleResetColorNode = (nodeId: string) => {
    if (!selectedClip) return;
    const clipId = selectedClip.id;
    const targetNode = activeClipNodeGraph.nodes.find((n) => n.id === nodeId);
    colorNodeGraphActions.resetNode(projectScopeId, clipId, nodeId);
    if (!targetNode) return;
    if (targetNode.kind === "primary") {
      const prevWheels = wheelsByClip[clipId];
      const seq = (wheelCommitSeqRef.current[clipId] ?? 0) + 1;
      wheelCommitSeqRef.current[clipId] = seq;
      setWheelsByClip((prev) => ({
        ...prev,
        [clipId]: ZERO_THREE_WAY_WHEELS,
      }));
      void runStudioCall(() => studio.updateSelectedClipAdjustment({ ...ZERO_CLIP_ADJUSTMENT }), {
        errorMessage: "プライマリ色調の初期化に失敗しました",
        rollbackWheels: [{ clipId, prev: prevWheels, seq }],
      });
    } else if (targetNode.kind === "hsl_qualifier") {
      handleResetHslQualifier();
    } else if (targetNode.kind === "power_window") {
      handleResetPowerWindow();
    } else if (targetNode.kind === "lut_film") {
      handleResetClipLut();
      handleResetFilmLook();
    }
    syncAdvancedColor(clipId);
  };

  const handleAddSerialColorNode = () => {
    if (!selectedClip) return;
    colorNodeGraphActions.addSerialNode(projectScopeId, selectedClip.id);
    syncAdvancedColor(selectedClip.id);
  };

  const handleRemoveColorNode = (nodeId: string) => {
    if (!selectedClip) return;
    colorNodeGraphActions.removeNode(projectScopeId, selectedClip.id, nodeId);
    syncAdvancedColor(selectedClip.id);
  };

  const handleSetColorNodeTopology = (topology: ColorNodeTopology) => {
    if (!selectedClip) return;
    colorNodeGraphActions.setTopology(projectScopeId, selectedClip.id, topology);
    syncAdvancedColor(selectedClip.id);
  };

  const handleUpdateSerialNodeGrade = (nodeId: string, patch: Partial<SerialCustomGradeDelta>) => {
    if (!selectedClip) return;
    colorNodeGraphActions.updateSerialNodeGrade(projectScopeId, selectedClip.id, nodeId, patch);
    syncAdvancedColor(selectedClip.id);
  };

  const handleApplyColorNodeTemplate = (templateId: ColorNodeTemplateId) => {
    if (!selectedClip) return;
    const preset = getColorNodeTemplateById(templateId);
    colorNodeGraphActions.applyTemplate(projectScopeId, selectedClip.id, templateId);

    if (preset.suggestedHslPresetId) {
      if (isHslQualifierDefault(activeClipHslQualifier)) {
        proEditsStoreActions.applyHslQualifierPreset(selectedClip.id, preset.suggestedHslPresetId);
      } else if (!activeClipHslQualifier.enabled) {
        proEditsStoreActions.setHslQualifier(selectedClip.id, {
          ...activeClipHslQualifier,
          enabled: true,
        });
      }
    } else if (templateId === "minimal_clean" && activeClipHslQualifier.enabled) {
      proEditsStoreActions.setHslQualifier(selectedClip.id, {
        ...activeClipHslQualifier,
        enabled: false,
      });
    }

    if (preset.suggestedPowerWindowPresetId) {
      if (isPowerWindowDefault(activeClipPowerWindow)) {
        proEditsStoreActions.applyPowerWindowPreset(
          selectedClip.id,
          preset.suggestedPowerWindowPresetId,
        );
      } else if (!activeClipPowerWindow.enabled) {
        proEditsStoreActions.setPowerWindow(selectedClip.id, {
          ...activeClipPowerWindow,
          enabled: true,
        });
      }
    } else if (templateId === "minimal_clean" && activeClipPowerWindow.enabled) {
      proEditsStoreActions.setPowerWindow(selectedClip.id, {
        ...activeClipPowerWindow,
        enabled: false,
      });
    }

    if (preset.suggestedLutId && !activeClipLutGrading.selectedLutId) {
      const nextLut: LutGradingState = {
        selectedLutId: preset.suggestedLutId,
        intensity: 0.65,
        bypassed: false,
      };
      if (!controlledClipLutGrading) {
        clipLutActions.setClipLutGrading(selectedClip.id, nextLut);
      }
      onClipLutChange?.(selectedClip.id, nextLut);
    }

    syncAdvancedColor(selectedClip.id);
    showSuccess(`ノード構成「${preset.label}」を適用しました`);
  };

  const handleResetAll = () => {
    if (!selectedClip) return;
    const clipId = selectedClip.id;
    const prevWheels = wheelsByClip[clipId];
    const seq = (wheelCommitSeqRef.current[clipId] ?? 0) + 1;
    wheelCommitSeqRef.current[clipId] = seq;
    setWheelsByClip((prev) => ({
      ...prev,
      [clipId]: ZERO_THREE_WAY_WHEELS,
    }));
    handleResetClipLut();
    handleResetClipColorMatch();
    handleResetPowerWindow();
    handleResetHslQualifier();
    handleResetFilmLook();
    colorCurvesActions.resetClipColorCurves(projectScopeId, clipId);
    colorNodeGraphActions.resetClipGraph(projectScopeId, clipId);
    syncAdvancedColor(clipId);
    void runStudioCall(() => studio.updateSelectedClipAdjustment({ ...ZERO_CLIP_ADJUSTMENT }), {
      errorMessage: "色調のリセットに失敗しました",
      successMessage: "色調をリセットしました",
      rollbackWheels: [{ clipId, prev: prevWheels, seq }],
    });
  };

  const nodeHistoryCounts = useMemo(
    () => getClipColorNodeGraphHistoryCounts(colorNodeGraphStore, projectScopeId, selectedClip?.id),
    [colorNodeGraphStore, projectScopeId, selectedClip?.id],
  );
  const curvesHistoryCounts = useMemo(
    () => getClipColorCurvesHistoryCounts(colorCurvesStore, projectScopeId, selectedClip?.id),
    [colorCurvesStore, projectScopeId, selectedClip?.id],
  );
  const canColorUndo = Boolean(
    selectedClip && (nodeHistoryCounts.undoCount > 0 || curvesHistoryCounts.undoCount > 0),
  );
  const canColorRedo = Boolean(
    selectedClip && (nodeHistoryCounts.redoCount > 0 || curvesHistoryCounts.redoCount > 0),
  );
  const handleToggleAllBypass = () => {
    if (!selectedClip) return;
    const next = colorNodeGraphActions.toggleAllBypassed(projectScopeId, selectedClip.id);
    syncAdvancedColor(selectedClip.id);
    showSuccess(
      next.allBypassed ? "一括バイパス中（Shift+D で復帰）" : "一括バイパスを解除しました",
    );
  };
  const handleNodeUndo = () => {
    if (!selectedClip) return;
    if (colorNodeGraphActions.undo(projectScopeId, selectedClip.id)) {
      syncAdvancedColor(selectedClip.id);
      showSuccess("カラーノード操作を元に戻しました");
    }
  };
  const handleNodeRedo = () => {
    if (!selectedClip) return;
    if (colorNodeGraphActions.redo(projectScopeId, selectedClip.id)) {
      syncAdvancedColor(selectedClip.id);
      showSuccess("カラーノード操作をやり直しました");
    }
  };
  const handleColorPanelUndo = () => {
    if (!selectedClip) return;
    if (nodeHistoryCounts.undoCount > 0) {
      handleNodeUndo();
      return;
    }
    if (colorCurvesActions.undo(projectScopeId, selectedClip.id)) {
      syncAdvancedColor(selectedClip.id);
      showSuccess("トーンカーブ操作を元に戻しました");
    }
  };
  const handleColorPanelRedo = () => {
    if (!selectedClip) return;
    if (nodeHistoryCounts.redoCount > 0) {
      handleNodeRedo();
      return;
    }
    if (colorCurvesActions.redo(projectScopeId, selectedClip.id)) {
      syncAdvancedColor(selectedClip.id);
      showSuccess("トーンカーブ操作をやり直しました");
    }
  };

  const keyDownCtxRef = useRef<{
    mode: string;
    exportModalOpen: boolean;
    hasSelectedClip: boolean;
    onToggleAllBypass: () => void;
  }>({
    mode: studio.activeStudioMode ?? studio.workspace,
    exportModalOpen: Boolean(studio.exportModalOpen),
    hasSelectedClip: Boolean(selectedClip),
    onToggleAllBypass: handleToggleAllBypass,
  });
  keyDownCtxRef.current = {
    mode: studio.activeStudioMode ?? studio.workspace,
    exportModalOpen: Boolean(studio.exportModalOpen),
    hasSelectedClip: Boolean(selectedClip),
    onToggleAllBypass: handleToggleAllBypass,
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ctx = keyDownCtxRef.current;
      handleColorWheelsKeyDown(event, {
        mode: ctx.mode,
        exportModalOpen: ctx.exportModalOpen,
        modalOpen: isStudioBlockingModalOpen({ exportModalOpen: ctx.exportModalOpen }),
        hasSelectedClip: ctx.hasSelectedClip,
        onToggleAllBypass: ctx.onToggleAllBypass,
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleCopyGrade = () => {
    if (!selectedClip) return;
    const entry = createColorGradeClipboard(
      selectedClip.id,
      selectedClip.name,
      clipAdj,
      activeWheels,
      activeClipLutGrading,
      activeClipColorMatch,
      activeClipNodeGraph,
      activeClipColorCurves,
    );
    if (onCopyClipboard) {
      onCopyClipboard(entry);
    } else {
      setInternalClipboard(entry);
    }
    showSuccess(`コピー済: ${selectedClip.name}`);
    setPowerGradesFeedback({
      scopeKey: currentScopeKeyRef.current,
      text: `「${selectedClip.name}」の色調をコピーしました`,
    });
  };

  const activeTargetTrack = useMemo(() => {
    const tracks = studio.timeline?.tracks ?? [];
    if (selectedClip) {
      const owner = tracks.find((t) => t.clips.some((c) => c.id === selectedClip.id));
      if (owner) return owner;
    }
    if (studio.selectedTrackId) {
      const sel = tracks.find((t) => t.id === studio.selectedTrackId);
      if (sel) return sel;
    }
    return tracks.find((t) => t.kind === "video") ?? null;
  }, [studio.timeline, studio.selectedTrackId, selectedClip]);

  const buildProEditsContext = (): ClipColorProContext => ({
    wheelsByClip: selectedClip
      ? { ...wheelsByClip, [selectedClip.id]: activeWheels }
      : wheelsByClip,
    lutByClip: selectedClip
      ? { ...clipLutStore.lutByClip, [selectedClip.id]: activeClipLutGrading }
      : clipLutStore.lutByClip,
    colorMatchByClip: selectedClip
      ? { ...clipColorMatchStore.colorMatchByClip, [selectedClip.id]: activeClipColorMatch }
      : clipColorMatchStore.colorMatchByClip,
  });

  const applyBatchPatchesToStudio = async (
    batch: BatchGradeApplyResult,
    successMessage: string,
  ): Promise<boolean> => {
    if (batch.patches.length === 0 || batchApplyingRef.current) return false;
    batchApplyingRef.current = true;
    if (mountedRef.current) setBatchApplying(true);
    const token = asyncTokenRef.current;
    const scopeKey = currentScopeKeyRef.current;
    const epoch = scopeEpochRef.current;
    const rollbackWheels = batch.patches.map((patch) => {
      const seq = (wheelCommitSeqRef.current[patch.clipId] ?? 0) + 1;
      wheelCommitSeqRef.current[patch.clipId] = seq;
      return {
        clipId: patch.clipId,
        prev: wheelsByClip[patch.clipId],
        seq,
      };
    });

    try {
      setWheelsByClip((prev) => {
        const next = { ...prev };
        for (const patch of batch.patches) {
          next[patch.clipId] = {
            lift: { ...patch.wheels.lift },
            gamma: { ...patch.wheels.gamma },
            gain: { ...patch.wheels.gain },
          };
        }
        return next;
      });

      for (const patch of batch.patches) {
        if (patch.lutPatch) {
          if (selectedClip && patch.clipId === selectedClip.id) {
            handleClipLutChange(patch.lutPatch);
          } else {
            clipLutActions.setClipLutGrading(patch.clipId, patch.lutPatch);
            onClipLutChange?.(patch.clipId, patch.lutPatch);
            syncAdvancedColor(patch.clipId);
          }
        }
        if (patch.colorMatchPatch) {
          if (selectedClip && patch.clipId === selectedClip.id) {
            handleClipColorMatchChange(patch.colorMatchPatch);
          } else {
            const merged = clipColorMatchActions.setClipColorMatchWipe(
              patch.clipId,
              patch.colorMatchPatch,
            );
            onClipColorMatchChange?.(patch.clipId, merged);
          }
        }
      }

      const ok = await runStudioCall(
        async () => {
          if (studio.batchUpdateClipAdjustments) {
            return await studio.batchUpdateClipAdjustments(
              batch.patches.map((p) => ({
                trackId: p.trackId,
                clipId: p.clipId,
                adjustment: p.adjustment,
              })),
            );
          }
          if (studio.updateClipAdjustment) {
            for (const patch of batch.patches) {
              const res = await studio.updateClipAdjustment(
                patch.trackId,
                patch.clipId,
                patch.adjustment,
              );
              if ((res as unknown) === null) return null;
            }
            return true;
          }
          if (selectedClip) {
            const selectedPatch = batch.patches.find((p) => p.clipId === selectedClip.id);
            if (selectedPatch) {
              return await studio.updateSelectedClipAdjustment(selectedPatch.adjustment);
            }
          }
          return true;
        },
        {
          errorMessage: "トラックへの一括色調適用に失敗しました",
          successMessage,
          rollbackWheels,
        },
      );
      if (
        ok &&
        mountedRef.current &&
        token === asyncTokenRef.current &&
        epoch === scopeEpochRef.current &&
        scopeKey === currentScopeKeyRef.current
      ) {
        setPowerGradesFeedback({ scopeKey, text: successMessage });
      }
      return ok;
    } finally {
      batchApplyingRef.current = false;
      if (mountedRef.current) setBatchApplying(false);
    }
  };

  const handleSelectivePasteGrade = () => {
    if (!selectedClip || !activeClipboard) return;
    if (activeClipboard.sourceClipId === selectedClip.id) return;
    const clipId = selectedClip.id;
    const recipe = extractGradeRecipeFromClipboard(activeClipboard);
    const applied = applyGradeRecipeToClip(
      selectedClip,
      recipe,
      powerGradesStore.pasteMask,
      buildProEditsContext(),
    );
    const wantNodes = Boolean(
      (powerGradesStore.pasteMask.nodes ?? true) && activeClipboard.nodeGraph,
    );
    const wantCurves = Boolean(
      (powerGradesStore.pasteMask.curves ?? true) && activeClipboard.colorCurves,
    );
    if (!applied.changed && !wantNodes && !wantCurves) return;
    const msg = `「${activeClipboard.sourceClipName}」を選択項目 (${pasteMaskSummary}) のみ貼り付けました`;
    let rollbackWheels:
      | ReadonlyArray<{ clipId: string; prev: ThreeWayColorWheels | undefined; seq: number }>
      | undefined;
    if (applied.changed) {
      const prevWheels = wheelsByClip[clipId];
      const seq = (wheelCommitSeqRef.current[clipId] ?? 0) + 1;
      wheelCommitSeqRef.current[clipId] = seq;
      rollbackWheels = [{ clipId, prev: prevWheels, seq }];
      setWheelsByClip((prev) => ({
        ...prev,
        [clipId]: applied.wheels,
      }));
      if (applied.lutPatch) {
        handleClipLutChange(applied.lutPatch);
      }
      if (applied.colorMatchPatch) {
        handleClipColorMatchChange(applied.colorMatchPatch);
      }
    }
    if (wantNodes && activeClipboard.nodeGraph) {
      colorNodeGraphActions.setClipGraph(projectScopeId, clipId, {
        ...cloneColorNodeGraph(activeClipboard.nodeGraph),
        allBypassed: false,
      });
    }
    if (wantCurves && activeClipboard.colorCurves) {
      colorCurvesActions.setClipColorCurves(projectScopeId, clipId, activeClipboard.colorCurves);
    }
    syncAdvancedColor(clipId);
    if (applied.changed) {
      const token = asyncTokenRef.current;
      const scopeKey = currentScopeKeyRef.current;
      const epoch = scopeEpochRef.current;
      void runStudioCall(() => studio.updateSelectedClipAdjustment(applied.adjustment), {
        errorMessage: "色調の貼り付けに失敗しました",
        successMessage: msg,
        rollbackWheels,
      }).then((ok) => {
        if (
          ok &&
          mountedRef.current &&
          token === asyncTokenRef.current &&
          epoch === scopeEpochRef.current &&
          scopeKey === currentScopeKeyRef.current
        ) {
          setPowerGradesFeedback({ scopeKey, text: msg });
        }
      });
      return;
    }
    showSuccess(msg);
    setPowerGradesFeedback({ scopeKey: currentScopeKeyRef.current, text: msg });
  };

  const handleGrabPowerGradeStill = (name: string, category: PowerGradeCategory) => {
    if (!selectedClip) return;
    const still = grabStillFromClip(name, category, selectedClip, buildProEditsContext());
    powerGradesStoreActions.addStill(still);
    setPowerGradesImportError(null);
    setPanelError(null);
    setPowerGradesFeedback({
      scopeKey: currentScopeKeyRef.current,
      text: `スチル「${still.name}」を保存しました`,
    });
  };

  const handleApplyPowerGradeStill = (still: PowerGradeStill) => {
    if (!selectedClip) return;
    const clipId = selectedClip.id;
    const applied = applyGradeRecipeToClip(
      selectedClip,
      still.recipe,
      powerGradesStore.pasteMask,
      buildProEditsContext(),
    );
    if (!applied.changed) return;
    const prevWheels = wheelsByClip[clipId];
    const seq = (wheelCommitSeqRef.current[clipId] ?? 0) + 1;
    wheelCommitSeqRef.current[clipId] = seq;
    setWheelsByClip((prev) => ({
      ...prev,
      [clipId]: applied.wheels,
    }));
    if (applied.lutPatch) {
      handleClipLutChange(applied.lutPatch);
    }
    if (applied.colorMatchPatch) {
      handleClipColorMatchChange(applied.colorMatchPatch);
    }
    const msg = `PowerGrade「${still.name}」を適用しました`;
    const token = asyncTokenRef.current;
    const scopeKey = currentScopeKeyRef.current;
    const epoch = scopeEpochRef.current;
    void runStudioCall(() => studio.updateSelectedClipAdjustment(applied.adjustment), {
      errorMessage: `PowerGrade「${still.name}」の適用に失敗しました`,
      successMessage: msg,
      rollbackWheels: [{ clipId, prev: prevWheels, seq }],
    }).then((ok) => {
      if (
        ok &&
        mountedRef.current &&
        token === asyncTokenRef.current &&
        epoch === scopeEpochRef.current &&
        scopeKey === currentScopeKeyRef.current
      ) {
        setPowerGradesFeedback({ scopeKey, text: msg });
      }
    });
  };

  const handleBatchApplyCurrentToTrack = () => {
    if (!selectedClip || !studio.timeline || !activeTargetTrack || batchApplyingRef.current) return;
    const recipe = extractGradeRecipeFromClip(selectedClip, buildProEditsContext());
    const batch = applyGradeRecipeToTimelineTrack(
      studio.timeline,
      activeTargetTrack.id,
      recipe,
      powerGradesStore.pasteMask,
      { proEdits: buildProEditsContext() },
    );
    if (batch.updatedCount === 0 || batch.patches.length === 0) return;
    const msg = `${activeTargetTrack.name} の ${batch.updatedCount} クリップへ一括適用しました`;
    void applyBatchPatchesToStudio(batch, msg);
  };

  const handleApplyStillToTrack = (still: PowerGradeStill) => {
    if (!studio.timeline || !activeTargetTrack || batchApplyingRef.current) return;
    const batch = applyGradeRecipeToTimelineTrack(
      studio.timeline,
      activeTargetTrack.id,
      still.recipe,
      powerGradesStore.pasteMask,
      { proEdits: buildProEditsContext() },
    );
    if (batch.updatedCount === 0 || batch.patches.length === 0) return;
    const msg = `${activeTargetTrack.name} の ${batch.updatedCount} クリップへ「${still.name}」を適用しました`;
    void applyBatchPatchesToStudio(batch, msg);
  };

  const handleDuplicatePowerGradeStill = (still: PowerGradeStill) => {
    const created = powerGradesStoreActions.duplicateStill(still.id);
    if (created) {
      setPanelError(null);
      setPowerGradesFeedback({
        scopeKey: currentScopeKeyRef.current,
        text: `「${created.name}」を複製しました`,
      });
    }
  };

  const handleDeletePowerGradeStill = (stillId: string) => {
    const target = powerGradesStore.stills.find((s) => s.id === stillId);
    if (!target || target.builtIn) return;
    if (powerGradesStoreActions.deleteStill(stillId)) {
      setPanelError(null);
      setPowerGradesFeedback({
        scopeKey: currentScopeKeyRef.current,
        text: `スチル「${target.name}」を削除しました`,
      });
    }
  };

  const handleImportPowerGradesJson = (rawJson: string) => {
    const result = powerGradesStoreActions.importJson(rawJson);
    if (result.ok) {
      setPowerGradesImportError(null);
      setPanelError(null);
      setPowerGradesFeedback({
        scopeKey: currentScopeKeyRef.current,
        text: `PowerGrades を読み込みました（新規 ${result.addedCount ?? result.stills.length} 件）`,
      });
      return { ok: true };
    }
    setPowerGradesFeedback(null);
    setStatusNote(null);
    setPowerGradesImportError({
      scopeKey: currentScopeKeyRef.current,
      text: result.error,
    });
    return { ok: false, error: result.error };
  };

  const customPowerGradeCount = powerGradesStore.stills.filter((s) => !s.builtIn).length;

  const isModified = isClipColorAdjustmentModified(clipAdj);
  const colorNodeLiveStatus: ColorNodeLiveStatus = {
    primaryModified: isModified,
    hslEnabled: clipHslQualifierActive,
    powerWindowEnabled: clipPowerWindowActive,
    lutActive: clipLutModified || clipFilmLookActive,
    lutTitle: activeClipLut?.title ?? clipFilmLookBadgeLabel ?? null,
  };
  const nodeGraphBadgeLabel =
    activeClipNodeGraph.topology === "parallel"
      ? `並列・${activeClipNodeSummary.totalCount}`
      : activeClipNodeSummary.bypassedCount > 0
        ? `バイパス${activeClipNodeSummary.bypassedCount}`
        : `直列・${activeClipNodeSummary.totalCount}`;

  return (
    <div
      data-testid="color-wheels-panel"
      className="flex flex-col gap-2 px-2 py-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* Active Clip Header + Unified Attribute-Aware Copy / Paste Controls */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="min-w-[120px] flex-1">
            <div className="whitespace-nowrap text-[10px] tracking-[0.04em] text-[var(--text-muted)]">
              プライマリ・カラーホイール
            </div>
            <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
              {selectedClip ? selectedClip.name : "クリップ未選択"}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="color-grade-all-bypass-btn"
              aria-pressed={activeClipNodeSummary.allBypassed}
              disabled={!selectedClip}
              onClick={handleToggleAllBypass}
              title="全ノード・全色調を一括バイパスして元映像と前後比較 (Shift+D)"
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                activeClipNodeSummary.allBypassed
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" />
              <span>{activeClipNodeSummary.allBypassed ? "比較中" : "比較"}</span>
            </button>
            <button
              type="button"
              data-testid="color-grade-undo-btn"
              aria-label="色調操作を元に戻す"
              disabled={!canColorUndo}
              onClick={handleColorPanelUndo}
              title="カラーノード・カーブ操作を元に戻す"
              className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              data-testid="color-grade-redo-btn"
              aria-label="色調操作をやり直す"
              disabled={!canColorRedo}
              onClick={handleColorPanelRedo}
              title="カラーノード・カーブ操作をやり直す"
              className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              disabled={
                !selectedClip ||
                batchApplying ||
                (!isModified &&
                  !clipLutModified &&
                  !clipColorMatchModified &&
                  !clipPowerWindowModified &&
                  !clipHslQualifierModified &&
                  !clipFilmLookModified &&
                  !clipNodeGraphModified &&
                  !clipColorCurvesActive)
              }
              onClick={handleResetAll}
              title="全ホイールと色調をリセット"
              className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>全戻し</span>
            </button>
          </div>
        </div>

        {/* Unified Copy / Paste Cut Matching Controls (Single Source of Truth) */}
        <div data-testid="color-grade-copy-paste-bar" className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="color-grade-copy-btn"
            disabled={!selectedClip}
            onClick={handleCopyGrade}
            title="選択クリップの色調レシピ（ホイール・トーン・WB・LUT・ノード・カーブ）をコピー"
            className="flex h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Copy className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            data-testid="color-grade-paste-btn"
            disabled={
              !selectedClip ||
              batchApplying ||
              !activeClipboard ||
              activeClipboard.sourceClipId === selectedClip.id ||
              !pasteMaskHasAny
            }
            onClick={handleSelectivePasteGrade}
            title={
              !activeClipboard
                ? "先に別のクリップから色調をコピーしてください"
                : selectedClip && activeClipboard.sourceClipId === selectedClip.id
                  ? "コピー元とは別のクリップを選択して貼り付けてください"
                  : `${activeClipboard.sourceClipName} の色調を選択項目 (${pasteMaskSummary}) へ貼り付け`
            }
            className={`flex h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>貼り付け</span>
          </button>
        </div>

        {/* Unified Selective Attribute Filter Pills (applies to Paste & PowerGrades) */}
        <div
          data-testid="powergrades-paste-mask"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
        >
          <div className="flex items-center justify-between gap-1 px-0.5 text-[10px] text-[var(--text-muted)]">
            <span className="whitespace-nowrap">適用・貼付対象</span>
            <span
              data-testid="powergrades-mask-summary"
              className="shrink-0 whitespace-nowrap font-mono text-[var(--text-secondary)]"
            >
              {pasteMaskSummary}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {UNIFIED_PASTE_MASK_PILLS.map((pill) => {
              const active =
                pill.key === "nodes" || pill.key === "curves"
                  ? (powerGradesStore.pasteMask[pill.key] ?? true)
                  : powerGradesStore.pasteMask[pill.key];
              return (
                <button
                  key={pill.key}
                  type="button"
                  aria-pressed={active}
                  data-testid={`powergrades-mask-${pill.key}`}
                  title={pill.title}
                  onClick={() => powerGradesStoreActions.togglePasteMaskKey(pill.key)}
                  className={`h-[22px] min-w-0 whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {visibleError && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="color-wheels-error"
            className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
          >
            {visibleError}
          </div>
        )}

        {!visibleError &&
          !visiblePowerGradesImportError &&
          (activeClipboard || visibleStatusNote) && (
            <div
              role={visibleStatusNote ? "status" : undefined}
              aria-live={visibleStatusNote ? "polite" : undefined}
              data-testid={visibleStatusNote ? "color-wheels-status" : undefined}
              className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]"
            >
              <span className="truncate">
                {visibleStatusNote ?? `クリップボード: ${activeClipboard?.sourceClipName}`}
              </span>
              {activeClipboard && (
                <span className="shrink-0 whitespace-nowrap font-timecode text-[var(--text-muted)]">
                  EV {formatSigned(activeClipboard.adjustment.exposure ?? 0)}
                </span>
              )}
            </div>
          )}
      </div>

      {/* DaVinci Resolve 3-Way Primary Wheels: Lift / Gamma / Gain */}
      <div className="grid grid-cols-3 gap-1">
        {WHEEL_SPECS.map((meta) => (
          <SingleColorWheel
            key={meta.id}
            meta={meta}
            clipKey={currentScopeKey}
            vector={activeWheels[meta.id]}
            disabled={!selectedClip || batchApplying}
            onChange={(nextVec) => handleWheelChange(meta.id, nextVec)}
            onReset={() => handleWheelReset(meta.id)}
          />
        ))}
      </div>

      {/* Live Mapped ClipColorAdjustment Telemetry */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[10px] tabular-nums">
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-muted)]">露出</span>
          <span className="font-timecode text-[var(--text-primary)]">
            {formatSigned(clipAdj.exposure ?? 0)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-muted)]">シャドウ</span>
          <span className="font-timecode text-[var(--text-primary)]">
            {formatSigned(clipAdj.shadows ?? 0)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-muted)]">ハイライト</span>
          <span className="font-timecode text-[var(--text-primary)]">
            {formatSigned(clipAdj.highlights ?? 0)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-muted)]">色温度</span>
          <span className="font-timecode text-[var(--text-primary)]">
            {formatSigned(clipAdj.temperature ?? 0)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-muted)]">ティント</span>
          <span className="font-timecode text-[var(--text-primary)]">
            {formatSigned(clipAdj.tint ?? 0)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[var(--text-muted)]">コントラスト</span>
          <span className="font-timecode text-[var(--text-primary)]">
            {formatSigned(clipAdj.contrast ?? 0)}
          </span>
        </div>
      </div>

      {/* Primary Master Fine Controls: Saturation & Contrast */}
      <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <PrecisionSlider
          label="彩度 (Sat)"
          value={clipAdj.saturation ?? 0}
          min={-1}
          max={1}
          step={0.02}
          bipolar
          precision={2}
          disabled={!selectedClip || batchApplying}
          onChange={(saturation) => {
            if (!selectedClip) return;
            const safe = clampUnitRange(saturation);
            if (safe === null) return;
            void runStudioCall(
              () => studio.updateSelectedClipAdjustment({ ...clipAdj, saturation: safe }),
              { errorMessage: "彩度の保存に失敗しました" },
            );
          }}
        />
        <PrecisionSlider
          label="コントラスト"
          value={clipAdj.contrast ?? 0}
          min={-1}
          max={1}
          step={0.02}
          bipolar
          precision={2}
          disabled={!selectedClip || batchApplying}
          onChange={(contrast) => {
            if (!selectedClip) return;
            const safe = clampUnitRange(contrast);
            if (safe === null) return;
            void runStudioCall(
              () => studio.updateSelectedClipAdjustment({ ...clipAdj, contrast: safe }),
              { errorMessage: "コントラストの保存に失敗しました" },
            );
          }}
        />
      </div>

      {/* Collapsible DaVinci Color Node Pipeline Graph Section (Default-Collapsed <details> Accordion) */}
      <details
        data-testid="timeline-color-node-graph-section"
        open={nodeGraphOpen}
        onToggle={(e) => setNodeGraphOpen(e.currentTarget.open)}
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary
          data-testid="timeline-color-node-graph-summary"
          className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2 select-none [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {nodeGraphOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">カラーノードグラフ</span>
            <span
              data-testid="timeline-color-node-graph-badge"
              className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
            >
              {nodeGraphBadgeLabel}
            </span>
            {clipNodeGraphModified && (
              <span
                aria-hidden="true"
                data-testid="timeline-color-node-graph-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {activeClipNodeSummary.bypassedCount > 0 ? "一部停止" : "接続中"}
          </span>
        </summary>

        <div className="border-t border-[var(--border-subtle)] p-1.5">
          <ColorNodeGraphPanel
            graph={activeClipNodeGraph}
            liveStatus={colorNodeLiveStatus}
            disabled={!selectedClip}
            clipScopeKey={currentScopeKey}
            onSelectNode={handleSelectColorNode}
            onToggleNodeBypass={handleToggleColorNodeBypass}
            onResetNode={handleResetColorNode}
            onAddSerialNode={handleAddSerialColorNode}
            onRemoveNode={handleRemoveColorNode}
            onSetTopology={handleSetColorNodeTopology}
            onApplyTemplate={handleApplyColorNodeTemplate}
            onUpdateSerialGrade={handleUpdateSerialNodeGrade}
            onToggleAllBypass={handleToggleAllBypass}
            canUndo={nodeHistoryCounts.undoCount > 0}
            canRedo={nodeHistoryCounts.redoCount > 0}
            onUndo={handleNodeUndo}
            onRedo={handleNodeRedo}
          />
        </div>
      </details>

      {/* Collapsible Per-Clip Selective Power Window Section (Default-Collapsed <details> Accordion) */}
      <details
        data-testid="timeline-power-window-section"
        open={powerWindowOpen}
        onToggle={(e) => setPowerWindowOpen(e.currentTarget.open)}
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary
          data-testid="timeline-power-window-summary"
          className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2 select-none [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {powerWindowOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">部分色補正ウィンドウ</span>
            {clipPowerWindowBadgeLabel && (
              <span
                data-testid="timeline-power-window-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
              >
                {clipPowerWindowBadgeLabel}
              </span>
            )}
            {clipPowerWindowActive && (
              <span
                aria-hidden="true"
                data-testid="timeline-power-window-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {clipPowerWindowActive ? "有効" : "無効"}
          </span>
        </summary>

        <div className="border-t border-[var(--border-subtle)] p-1.5">
          <PowerWindowPanel
            config={activeClipPowerWindow}
            disabled={!selectedClip}
            clipScopeKey={currentScopeKey}
            onChange={handlePowerWindowChange}
            onApplyPreset={handleApplyPowerWindowPreset}
            onReset={handleResetPowerWindow}
          />
        </div>
      </details>

      {/* Collapsible Per-Clip Secondary HSL Qualifier Section (Default-Collapsed <details> Accordion) */}
      <details
        data-testid="timeline-hsl-qualifier-section"
        open={hslQualifierOpen}
        onToggle={(e) => setHslQualifierOpen(e.currentTarget.open)}
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary
          data-testid="timeline-hsl-qualifier-summary"
          className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2 select-none [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {hslQualifierOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">特定色キー色補正</span>
            {clipHslQualifierBadgeLabel && (
              <span
                data-testid="timeline-hsl-qualifier-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
              >
                {clipHslQualifierBadgeLabel}
              </span>
            )}
            {clipHslQualifierActive && (
              <span
                aria-hidden="true"
                data-testid="timeline-hsl-qualifier-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {clipHslQualifierActive ? "有効" : "無効"}
          </span>
        </summary>

        <div className="border-t border-[var(--border-subtle)] p-1.5">
          <HslQualifierPanel
            config={activeClipHslQualifier}
            disabled={!selectedClip}
            clipScopeKey={currentScopeKey}
            onChange={handleHslQualifierChange}
            onApplyPreset={handleApplyHslQualifierPreset}
            onReset={handleResetHslQualifier}
          />
        </div>
      </details>

      {/* Collapsible Per-Clip Film Look & Halation Section (Default-Collapsed <details> Accordion) */}
      <details
        data-testid="timeline-film-look-section"
        open={filmLookOpen}
        onToggle={(e) => setFilmLookOpen(e.currentTarget.open)}
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary
          data-testid="timeline-film-look-summary"
          className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2 select-none [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {filmLookOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">フィルムルック・ハレーション</span>
            {clipFilmLookBadgeLabel && (
              <span
                data-testid="timeline-film-look-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
              >
                {clipFilmLookBadgeLabel}
              </span>
            )}
            {clipFilmLookActive && (
              <span
                aria-hidden="true"
                data-testid="timeline-film-look-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {clipFilmLookActive
              ? activeClipNodeSummary.lutBypassed
                ? "バイパス"
                : "有効"
              : "無効"}
          </span>
        </summary>

        <div className="border-t border-[var(--border-subtle)] p-1.5">
          <FilmLookPanel
            spec={activeClipFilmLook}
            disabled={!selectedClip}
            nodeBypassed={activeClipNodeSummary.lutBypassed}
            clipScopeKey={currentScopeKey}
            onChange={handleFilmLookChange}
            onApplyPreset={handleApplyFilmLookPreset}
            onReset={handleResetFilmLook}
          />
        </div>
      </details>

      {/* Collapsible Per-Clip Selective Color Curves Studio (Default-Collapsed <details> Accordion) */}
      <details
        data-testid="timeline-color-curves-section"
        open={colorCurvesOpen}
        onToggle={(e) => setColorCurvesOpen(e.currentTarget.open)}
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary
          data-testid="timeline-color-curves-summary"
          className="flex h-[28px] cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-2 select-none [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {colorCurvesOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">色相・彩度・輝度カーブ</span>
            {clipColorCurvesBadgeLabel && (
              <span
                data-testid="timeline-color-curves-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]"
              >
                {clipColorCurvesBadgeLabel}
              </span>
            )}
            {clipColorCurvesActive && (
              <span
                aria-hidden="true"
                data-testid="timeline-color-curves-active-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
            {clipColorCurvesActive
              ? activeClipNodeSummary.hslBypassed
                ? "バイパス"
                : "有効"
              : "無効"}
          </span>
        </summary>

        <div className="border-t border-[var(--border-subtle)] p-1.5">
          <ColorCurvesPanel
            spec={activeClipColorCurves}
            disabled={!selectedClip}
            nodeBypassed={activeClipNodeSummary.hslBypassed}
            clipScopeKey={currentScopeKey}
            onChange={handleColorCurvesChange}
            onApplyPreset={handleApplyColorCurvesPreset}
            onResetCurve={handleResetColorCurveKind}
            onResetAll={handleResetAllColorCurves}
            canUndo={curvesHistoryCounts.undoCount > 0}
            canRedo={curvesHistoryCounts.redoCount > 0}
            onUndo={() => {
              if (!selectedClip) return;
              if (colorCurvesActions.undo(projectScopeId, selectedClip.id)) {
                syncAdvancedColor(selectedClip.id);
                showSuccess("トーンカーブ操作を元に戻しました");
              }
            }}
            onRedo={() => {
              if (!selectedClip) return;
              if (colorCurvesActions.redo(projectScopeId, selectedClip.id)) {
                syncAdvancedColor(selectedClip.id);
                showSuccess("トーンカーブ操作をやり直しました");
              }
            }}
          />
        </div>
      </details>

      {/* Collapsible Per-Clip 3D LUT (.cube) Color Grading Section */}
      <div
        data-testid="timeline-color-lut-section"
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="flex h-[28px] items-center justify-between gap-1 bg-[var(--bg-surface)] px-2">
          <button
            type="button"
            data-testid="timeline-lut-toggle"
            aria-expanded={lutOpen}
            onClick={() => setLutOpen((o) => !o)}
            className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {lutOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="whitespace-nowrap">3D LUT (.cube)</span>
            {selectedClip && activeClipLut && (
              <span
                data-testid="timeline-lut-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
              >
                {activeClipLutGrading.bypassed ? "バイパス" : `${clipLutIntensityPercent}%`}
              </span>
            )}
            {clipLutModified && (
              <span
                aria-hidden="true"
                data-testid="timeline-lut-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>

          <button
            type="button"
            disabled={
              !selectedClip ||
              (!activeClipLut && !activeClipLutGrading.bypassed && clipLutIntensityPercent === 100)
            }
            data-testid="timeline-lut-reset-btn"
            onClick={handleResetClipLut}
            title="選択クリップの LUT 設定を初期化"
            aria-label="クリップの LUT を初期化"
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>初期化</span>
          </button>
        </div>

        {lutOpen && (
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <LutBrowserPanel
              selectedLutId={activeClipLutGrading.selectedLutId}
              intensity={activeClipLutGrading.intensity}
              bypassed={activeClipLutGrading.bypassed}
              customLuts={effectiveCustomLuts}
              importError={clipLutImportError}
              onDismissImportError={
                selectedClip
                  ? () => clipLutActions.clearClipImportError(selectedClip.id)
                  : undefined
              }
              disabled={!selectedClip}
              scopeKey={currentScopeKey}
              onChange={handleClipLutChange}
              onImportLut={handleClipLutImport}
              className="border-0 bg-transparent p-0"
            />
          </div>
        )}
      </div>

      {/* Collapsible Per-Clip Auto WB, Shot Color Match & Split-Screen Wipe Section */}
      <div
        data-testid="timeline-color-match-section"
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="bg-[var(--bg-surface)] px-2">
          <div className="flex h-[28px] items-center justify-between gap-1">
            <button
              type="button"
              data-testid="timeline-color-match-toggle"
              aria-expanded={colorMatchOpen}
              onClick={() => setColorMatchOpen((o) => !o)}
              className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {colorMatchOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="whitespace-nowrap">色合わせ・比較</span>
              {clipColorMatchModified && (
                <span
                  aria-hidden="true"
                  data-testid="timeline-color-match-modified-dot"
                  className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                />
              )}
            </button>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!selectedClip || !clipColorMatchNonDefault}
                data-testid="timeline-color-match-bypass-btn"
                aria-pressed={activeClipColorMatch.bypassed}
                onClick={handleToggleClipColorMatchBypass}
                title="選択クリップの色合わせを一時バイパス"
                className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
                  activeClipColorMatch.bypassed
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {activeClipColorMatch.bypassed ? "バイパス中" : "バイパス"}
              </button>

              <button
                type="button"
                disabled={!selectedClip || !clipColorMatchNonDefault}
                data-testid="timeline-color-match-reset-btn"
                onClick={handleResetClipColorMatch}
                title="選択クリップの色合わせと分割比較を初期化"
                aria-label="クリップの色合わせを初期化"
                className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-transparent px-1 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <RotateCcw className="h-2.5 w-2.5 shrink-0" />
                <span>初期化</span>
              </button>
            </div>
          </div>

          {clipColorMatchBadgeLabel && (
            <div className="pb-1 pl-4">
              <span
                data-testid="timeline-color-match-badge"
                className="inline-block max-w-full truncate rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
              >
                {clipColorMatchBadgeLabel}
              </span>
            </div>
          )}
        </div>

        {colorMatchOpen && (
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <ColorMatchWipePanel
              config={activeClipColorMatch}
              disabled={!selectedClip}
              scopeKey={currentScopeKey}
              onChange={handleClipColorMatchChange}
              onReset={handleResetClipColorMatch}
              className="border-0 bg-transparent p-0"
            />
          </div>
        )}
      </div>

      {/* Collapsible DaVinci PowerGrades & Color Stills Gallery */}
      <div
        data-testid="timeline-powergrades-section"
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="flex h-[28px] items-center justify-between gap-1 bg-[var(--bg-surface)] px-2">
          <button
            type="button"
            data-testid="timeline-powergrades-toggle"
            aria-expanded={powerGradesOpen}
            onClick={() => setPowerGradesOpen((o) => !o)}
            className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {powerGradesOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="whitespace-nowrap">PowerGrades</span>
            <span
              data-testid="timeline-powergrades-badge"
              className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
            >
              {powerGradesStore.stills.length}
              {customPowerGradeCount > 0 ? ` (+${customPowerGradeCount})` : ""}
            </span>
          </button>
          <span className="max-w-[96px] shrink-0 truncate font-timecode text-[10px] text-[var(--text-muted)]">
            {activeTargetTrack ? activeTargetTrack.name : "待機"}
          </span>
        </div>

        {powerGradesOpen && (
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <PowerGradesGalleryPanel
              selectedClip={selectedClip}
              trackLabel={activeTargetTrack?.name ?? null}
              trackClipCount={activeTargetTrack?.clips.length ?? 0}
              stills={powerGradesStore.stills}
              pasteMask={powerGradesStore.pasteMask}
              clipScopeKey={currentScopeKey}
              statusMessage={
                visibleError || visiblePowerGradesImportError ? null : visiblePowerGradesFeedback
              }
              importError={visiblePowerGradesImportError}
              onGrabStill={handleGrabPowerGradeStill}
              onBatchApplyCurrentToTrack={handleBatchApplyCurrentToTrack}
              onApplyStill={handleApplyPowerGradeStill}
              onApplyStillToTrack={handleApplyStillToTrack}
              onDuplicateStill={handleDuplicatePowerGradeStill}
              onDeleteStill={handleDeletePowerGradeStill}
              onImportJsonText={handleImportPowerGradesJson}
            />
          </div>
        )}
      </div>

      {/* Collapsible DaVinci Video Scopes (Live Synced with Selected Clip Grade) */}
      <div
        data-testid="timeline-color-scopes-section"
        className="overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="flex h-[28px] items-center justify-between gap-1 bg-[var(--bg-surface)] px-2">
          <button
            type="button"
            data-testid="timeline-scopes-toggle"
            aria-expanded={scopesOpen}
            onClick={() => setScopesOpen((o) => !o)}
            className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {scopesOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="whitespace-nowrap">映像計器（波形・パレード）</span>
            {isModified && (
              <span
                aria-hidden="true"
                data-testid="timeline-scopes-modified-dot"
                className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
              />
            )}
          </button>
          <span className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-muted)]">
            {selectedClip ? "LIVE" : "待機"}
          </span>
        </div>

        {scopesOpen && (
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <VideoScopesPanel
              colorGrade={scopeColorGrade}
              initialMode={initialScopeMode}
              targetLabel={scopeTargetLabel}
              compact
            />
          </div>
        )}
      </div>
    </div>
  );
}
