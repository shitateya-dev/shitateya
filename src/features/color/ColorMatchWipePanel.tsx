import {
  Camera,
  Columns2,
  Eye,
  EyeOff,
  Pipette,
  RotateCcw,
  Rows2,
  Sparkles,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  attachActiveDragWindowGuards,
  createStudioDragSessionController,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
} from "../../app/studioCanvasPointerGuards";
import {
  analyzeShotColorStats,
  applyShotColorMatchToRgbaBuffer,
  applyWhiteBalanceToRgbaBuffer,
  buildColorMatchTestPlate,
  type ColorStatsLab,
  compositeSplitScreenWipe,
  createNeutralWhiteBalanceSolution,
  formatSignedColorDelta,
  type RgbaFrameBuffer,
  solveAutoWhiteBalanceGrayWorld,
  solveWhiteBalanceFromWhitePoint,
  type TestPlateVariant,
  type WhiteBalanceSolution,
  type WipeOrientation,
} from "./colorMatchEngine";

export type WhiteBalanceMode = "none" | "gray-world" | "white-point";

export type WipeCompareMode = "before-after" | "reference-current";

export interface ReferenceShotProfile {
  readonly id: string;
  readonly label: string;
  readonly source: "capture" | "upload" | "preset";
  readonly stats: ColorStatsLab;
  readonly previewRgba?: RgbaFrameBuffer;
}

export interface ColorMatchWipeConfig {
  readonly whiteBalance: WhiteBalanceSolution;
  /** Auto WB blend factor in [0, 1] */
  readonly whiteBalanceStrength: number;
  /** Sampled white-point sRGB pixel [0..255] */
  readonly whitePointRgb: readonly [number, number, number];
  /** Most recently applied white-balance solver */
  readonly whiteBalanceMode: WhiteBalanceMode;
  /** Registered Reference Shot for Reinhard CIE Lab color transfer */
  readonly referenceShot: ReferenceShotProfile | null;
  /** Shot color match blend factor in [0, 1] */
  readonly matchStrength: number;
  /** Whether the interactive split-screen wipe overlay is active */
  readonly wipeEnabled: boolean;
  /** Wipe divider position in [0, 100] */
  readonly wipePositionPct: number;
  /** Vertical (左右分割) or Horizontal (上下分割) */
  readonly wipeOrientation: WipeOrientation;
  /** Compare Before/After or Reference/Current */
  readonly wipeCompareMode: WipeCompareMode;
}

export interface ColorMatchWipePanelProps {
  readonly config: ColorMatchWipeConfig;
  readonly onChange: (next: ColorMatchWipeConfig) => void;
  readonly onRunAutoWb?: (
    mode: Exclude<WhiteBalanceMode, "none">,
    solution: WhiteBalanceSolution,
  ) => void;
  readonly onCaptureReference?: (reference: ReferenceShotProfile) => void;
  readonly onReset?: () => void;
  /** Optional live RGBA buffer for auto-WB analysis, reference capture, and wipe preview */
  readonly sourceImage?: RgbaFrameBuffer | null;
  readonly disabled?: boolean;
  readonly className?: string;
}

export interface AutoWbTransitionResult {
  readonly nextConfig: ColorMatchWipeConfig;
  readonly solution: WhiteBalanceSolution;
}

const PREVIEW_WIDTH = 224;
const PREVIEW_HEIGHT = 112;

interface BuiltinReferencePresetSpec {
  readonly id: string;
  readonly label: string;
  readonly variant: TestPlateVariant;
}

const BUILTIN_REFERENCE_SPECS: readonly BuiltinReferencePresetSpec[] = [
  { id: "ref-daylight", label: "昼光ニュートラル", variant: "daylight" },
  { id: "ref-golden", label: "夕景ウォーム", variant: "golden-hour" },
  { id: "ref-cinema", label: "夜景クール", variant: "cool-cinema" },
  { id: "ref-contrast", label: "スタジオ硬調", variant: "studio-contrast" },
];

let cachedBuiltinReferences: readonly ReferenceShotProfile[] | null = null;

/** Returns curated built-in Reference Shots with pre-analyzed CIE Lab distributions. */
export function getBuiltinReferenceShots(): readonly ReferenceShotProfile[] {
  if (cachedBuiltinReferences) return cachedBuiltinReferences;
  cachedBuiltinReferences = BUILTIN_REFERENCE_SPECS.map((spec) => {
    const plate = buildColorMatchTestPlate(PREVIEW_WIDTH, PREVIEW_HEIGHT, spec.variant);
    return {
      id: spec.id,
      label: spec.label,
      source: "preset",
      stats: analyzeShotColorStats(plate.data),
      previewRgba: plate,
    };
  });
  return cachedBuiltinReferences;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 255;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function createDefaultColorMatchWipeConfig(): ColorMatchWipeConfig {
  return {
    whiteBalance: createNeutralWhiteBalanceSolution(),
    whiteBalanceStrength: 1,
    whitePointRgb: [255, 255, 255],
    whiteBalanceMode: "none",
    referenceShot: null,
    matchStrength: 1,
    wipeEnabled: true,
    wipePositionPct: 50,
    wipeOrientation: "vertical",
    wipeCompareMode: "before-after",
  };
}

/**
 * Pure state transition that runs Gray-World or White-Point Auto White Balance
 * and returns the updated panel configuration alongside the solved gains.
 */
export function applyAutoWbToConfig(
  config: ColorMatchWipeConfig,
  rgba: Uint8ClampedArray,
  mode: Exclude<WhiteBalanceMode, "none">,
  whitePointRgb?: readonly [number, number, number],
): AutoWbTransitionResult {
  const sampledRgb: readonly [number, number, number] = whitePointRgb
    ? [clampByte(whitePointRgb[0]), clampByte(whitePointRgb[1]), clampByte(whitePointRgb[2])]
    : config.whitePointRgb;

  const solution =
    mode === "gray-world"
      ? solveAutoWhiteBalanceGrayWorld(rgba)
      : solveWhiteBalanceFromWhitePoint(sampledRgb[0], sampledRgb[1], sampledRgb[2]);

  const nextStrength =
    config.whiteBalanceStrength <= 0 ? 1 : clampUnit(config.whiteBalanceStrength);

  return {
    solution,
    nextConfig: {
      ...config,
      whiteBalance: solution,
      whiteBalanceStrength: nextStrength,
      whitePointRgb: sampledRgb,
      whiteBalanceMode: mode,
    },
  };
}

/** Pure state transition for registering (or clearing) a Reference Shot for CIE Lab matching. */
export function registerReferenceShotInConfig(
  config: ColorMatchWipeConfig,
  reference: ReferenceShotProfile | null,
): ColorMatchWipeConfig {
  if (!reference) {
    return {
      ...config,
      referenceShot: null,
      wipeCompareMode:
        config.wipeCompareMode === "reference-current" ? "before-after" : config.wipeCompareMode,
    };
  }
  return {
    ...config,
    referenceShot: reference,
    matchStrength: config.matchStrength <= 0 ? 1 : clampUnit(config.matchStrength),
  };
}

/** Pure state transition for updating Split-Screen Wipe position, orientation, and compare mode. */
export function updateWipeSettingsInConfig(
  config: ColorMatchWipeConfig,
  patch: Partial<
    Pick<
      ColorMatchWipeConfig,
      "wipeEnabled" | "wipePositionPct" | "wipeOrientation" | "wipeCompareMode"
    >
  >,
): ColorMatchWipeConfig {
  const nextCompareMode =
    patch.wipeCompareMode === "reference-current" && !config.referenceShot
      ? "before-after"
      : (patch.wipeCompareMode ?? config.wipeCompareMode);

  return {
    ...config,
    wipeEnabled: patch.wipeEnabled ?? config.wipeEnabled,
    wipePositionPct:
      patch.wipePositionPct !== undefined
        ? clampPct(patch.wipePositionPct)
        : clampPct(config.wipePositionPct),
    wipeOrientation: patch.wipeOrientation ?? config.wipeOrientation,
    wipeCompareMode: nextCompareMode,
  };
}

/**
 * Executes the full non-destructive Color Match pixel pipeline:
 * 1. Auto White Balance (if active and strength > 0)
 * 2. Reinhard CIE Lab Shot Color Match (if a Reference Shot is registered and strength > 0)
 */
export function applyFullColorMatchPipeline(
  sourceRgba: Uint8ClampedArray,
  config: ColorMatchWipeConfig,
): Uint8ClampedArray {
  let working = sourceRgba;
  if (config.whiteBalanceMode !== "none" && config.whiteBalanceStrength > 0) {
    working = applyWhiteBalanceToRgbaBuffer(
      working,
      config.whiteBalance,
      config.whiteBalanceStrength,
    );
  }
  if (config.referenceShot && config.matchStrength > 0) {
    working = applyShotColorMatchToRgbaBuffer(
      working,
      config.referenceShot.stats,
      config.matchStrength,
    );
  }
  if (working === sourceRgba) {
    return new Uint8ClampedArray(sourceRgba);
  }
  return working;
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

function parseHexToRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  const r = Number.parseInt(cleaned.slice(0, 2), 16);
  const g = Number.parseInt(cleaned.slice(2, 4), 16);
  const b = Number.parseInt(cleaned.slice(4, 6), 16);
  return [r, g, b];
}

function resizeRgbaNearest(
  src: RgbaFrameBuffer,
  targetWidth: number,
  targetHeight: number,
): Uint8ClampedArray {
  if (src.width === targetWidth && src.height === targetHeight) {
    return src.data;
  }
  const out = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  for (let y = 0; y < targetHeight; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y / targetHeight) * src.height));
    for (let x = 0; x < targetWidth; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x / targetWidth) * src.width));
      const srcOffset = (sy * src.width + sx) * 4;
      const dstOffset = (y * targetWidth + x) * 4;
      out[dstOffset] = src.data[srcOffset];
      out[dstOffset + 1] = src.data[srcOffset + 1];
      out[dstOffset + 2] = src.data[srcOffset + 2];
      out[dstOffset + 3] = src.data[srcOffset + 3];
    }
  }
  return out;
}

function formatLabChip(mean: number, std: number, signed: boolean): string {
  const meanStr = signed && mean > 0 ? `+${mean.toFixed(1)}` : mean.toFixed(1);
  return `${meanStr} ±${std.toFixed(1)}`;
}

export function ColorMatchWipePanel({
  config,
  onChange,
  onRunAutoWb,
  onCaptureReference,
  onReset,
  sourceImage = null,
  disabled = false,
  className = "",
}: ColorMatchWipePanelProps) {
  const [eyedropperArmed, setEyedropperArmed] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [draftWipePct, setDraftWipePct] = useState<number | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const configRef = useRef(config);
  const onChangeRef = useRef(onChange);
  const lastMoveEventRef = useRef<Event | null>(null);
  configRef.current = config;
  onChangeRef.current = onChange;

  const wipeDragRef = useRef<StudioDragSessionController<
    { wipeEnabled: boolean; wipePositionPct: number },
    { wipePositionPct: number }
  > | null>(null);

  const builtinReferences = useMemo(() => getBuiltinReferenceShots(), []);
  const defaultPlate = useMemo(
    () => buildColorMatchTestPlate(PREVIEW_WIDTH, PREVIEW_HEIGHT, "warm-cast"),
    [],
  );
  const activePlate = sourceImage ?? defaultPlate;

  const wbStrengthPct = Math.round(clampUnit(config.whiteBalanceStrength) * 100);
  const matchStrengthPct = Math.round(clampUnit(config.matchStrength) * 100);
  const wipePct = clampPct(config.wipePositionPct);
  const displayWipePct = draftWipePct ?? wipePct;
  const displayWipeEnabled = draftWipePct !== null ? true : config.wipeEnabled;
  const effectiveCompareMode: WipeCompareMode =
    config.wipeCompareMode === "reference-current" && config.referenceShot
      ? "reference-current"
      : "before-after";

  const tempReadout = formatSignedColorDelta(config.whiteBalance.temperatureDelta);
  const tintReadout = formatSignedColorDelta(config.whiteBalance.tintDelta);
  const wbReadoutLabel = `色温度 ${tempReadout} / 色かぶり ${tintReadout}`;

  const gradedBuffer = useMemo(
    () => applyFullColorMatchPipeline(activePlate.data, config),
    [activePlate.data, config],
  );

  // Render live interactive Split-Screen Wipe canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height, data } = activePlate;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    let leftOrBefore = data;
    if (effectiveCompareMode === "reference-current" && config.referenceShot?.previewRgba) {
      leftOrBefore = resizeRgbaNearest(config.referenceShot.previewRgba, width, height);
    }

    const composited = displayWipeEnabled
      ? compositeSplitScreenWipe(
          leftOrBefore,
          gradedBuffer,
          width,
          height,
          displayWipePct,
          config.wipeOrientation,
        )
      : gradedBuffer;

    const frame = ctx.createImageData(width, height);
    frame.data.set(composited);
    ctx.putImageData(frame, 0, 0);
  }, [
    activePlate,
    gradedBuffer,
    displayWipeEnabled,
    config.wipeOrientation,
    config.referenceShot,
    effectiveCompareMode,
    displayWipePct,
  ]);

  // スポイト待機中は非変換中 Escape / window blur / disabled で安全に解除する
  useEffect(() => {
    if (disabled && eyedropperArmed) {
      setEyedropperArmed(false);
      return;
    }
    if (!eyedropperArmed) return;
    return attachActiveDragWindowGuards({
      preemptModalEscape: false,
      onEscapeCancel: () => setEyedropperArmed(false),
      onBlurCancel: () => setEyedropperArmed(false),
    });
  }, [disabled, eyedropperArmed]);

  useEffect(() => {
    if (disabled) {
      wipeDragRef.current?.cancel();
    }
  }, [disabled]);

  useEffect(() => {
    return () => {
      wipeDragRef.current?.dispose();
    };
  }, []);

  const handleRunGrayWorld = () => {
    if (disabled) return;
    setEyedropperArmed(false);
    const { nextConfig, solution } = applyAutoWbToConfig(config, activePlate.data, "gray-world");
    onChange(nextConfig);
    onRunAutoWb?.("gray-world", solution);
  };

  const handleRunWhitePoint = (rgb: readonly [number, number, number]) => {
    if (disabled) return;
    const { nextConfig, solution } = applyAutoWbToConfig(
      config,
      activePlate.data,
      "white-point",
      rgb,
    );
    onChange(nextConfig);
    onRunAutoWb?.("white-point", solution);
  };

  const handleWhitePointChannelChange = (channelIndex: 0 | 1 | 2, rawValue: string) => {
    if (disabled) return;
    const parsed = Number.parseInt(rawValue, 10);
    const nextChannel = Number.isNaN(parsed) ? 0 : clampByte(parsed);
    const nextRgb: [number, number, number] = [
      config.whitePointRgb[0],
      config.whitePointRgb[1],
      config.whitePointRgb[2],
    ];
    nextRgb[channelIndex] = nextChannel;
    onChange({ ...config, whitePointRgb: nextRgb });
  };

  const handleWhitePointColorInput = (event: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const rgb = parseHexToRgb(event.currentTarget.value);
    if (!rgb) return;
    handleRunWhitePoint(rgb);
  };

  const handleCaptureCurrentAsReference = () => {
    if (disabled) return;
    setUploadError(null);
    const snapshot = new Uint8ClampedArray(activePlate.data);
    const captured: ReferenceShotProfile = {
      id: `capture-${Date.now()}`,
      label: "現在のフレーム（基準登録）",
      source: "capture",
      stats: analyzeShotColorStats(snapshot),
      previewRgba: {
        width: activePlate.width,
        height: activePlate.height,
        data: snapshot,
      },
    };
    onChange(registerReferenceShotInConfig(config, captured));
    onCaptureReference?.(captured);
  };

  const handleSelectBuiltinReference = (preset: ReferenceShotProfile) => {
    if (disabled) return;
    setUploadError(null);
    onChange(registerReferenceShotInConfig(config, preset));
    onCaptureReference?.(preset);
  };

  const handleUploadReferenceFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || disabled) return;

    if (typeof window === "undefined" || typeof createImageBitmap !== "function") {
      setUploadError("この環境では基準画像のデコードに対応していません。");
      return;
    }

    try {
      const bitmap = await createImageBitmap(file);
      const offscreen = document.createElement("canvas");
      offscreen.width = PREVIEW_WIDTH;
      offscreen.height = PREVIEW_HEIGHT;
      const ctx = offscreen.getContext("2d");
      if (!ctx) {
        bitmap.close();
        setUploadError("画像解析用のキャンバスを初期化できませんでした。");
        return;
      }
      ctx.drawImage(bitmap, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
      bitmap.close();

      const imgData = ctx.getImageData(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
      const uploadedRef: ReferenceShotProfile = {
        id: `upload-${Date.now()}`,
        label: file.name,
        source: "upload",
        stats: analyzeShotColorStats(imgData.data),
        previewRgba: {
          width: PREVIEW_WIDTH,
          height: PREVIEW_HEIGHT,
          data: new Uint8ClampedArray(imgData.data),
        },
      };
      setUploadError(null);
      onChange(registerReferenceShotInConfig(config, uploadedRef));
      onCaptureReference?.(uploadedRef);
    } catch {
      setUploadError("基準画像の読み込みに失敗しました。PNG / JPEG / WebP を選択してください。");
    }
  };

  const handleResetAll = () => {
    if (disabled) return;
    setEyedropperArmed(false);
    setUploadError(null);
    onChange(createDefaultColorMatchWipeConfig());
    onReset?.();
  };

  const computeWipePctFromPointer = (clientX: number, clientY: number): number | null => {
    const stage = previewStageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ratio =
      configRef.current.wipeOrientation === "vertical"
        ? (clientX - rect.left) / rect.width
        : (clientY - rect.top) / rect.height;
    return clampPct(Math.round(Math.max(0, Math.min(1, ratio)) * 100));
  };

  if (!wipeDragRef.current) {
    wipeDragRef.current = createStudioDragSessionController({
      hasChanged: (origin, draft) => draft.wipePositionPct !== origin.wipePositionPct,
      onWindowPointerMove: (event) => {
        if (event === lastMoveEventRef.current) return;
        const nextPct = computeWipePctFromPointer(event.clientX, event.clientY);
        if (nextPct === null) return;
        wipeDragRef.current?.update(event.pointerId, { wipePositionPct: nextPct });
        setDraftWipePct(nextPct);
      },
      onCommit: (draft) => {
        setDraftWipePct(null);
        onChangeRef.current(
          updateWipeSettingsInConfig(configRef.current, {
            wipeEnabled: true,
            wipePositionPct: draft.wipePositionPct,
          }),
        );
      },
      onCancel: () => {
        setDraftWipePct(null);
      },
      onRestore: () => {
        setDraftWipePct(null);
      },
    });
  }

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !isPrimaryPointerEvent(event)) return;
    const stage = previewStageRef.current;
    if (!stage) return;

    if (eyedropperArmed) {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nx = Math.max(0, Math.min(0.9999, (event.clientX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(0.9999, (event.clientY - rect.top) / rect.height));
        const px = Math.floor(nx * activePlate.width);
        const py = Math.floor(ny * activePlate.height);
        const offset = (py * activePlate.width + px) * 4;
        const sampled: readonly [number, number, number] = [
          activePlate.data[offset] ?? 255,
          activePlate.data[offset + 1] ?? 255,
          activePlate.data[offset + 2] ?? 255,
        ];
        setEyedropperArmed(false);
        handleRunWhitePoint(sampled);
      }
      return;
    }

    const controller = wipeDragRef.current;
    if (!controller || controller.isActive()) return;
    const nextPct = computeWipePctFromPointer(event.clientX, event.clientY) ?? wipePct;
    const started = controller.begin({
      pointerId: event.pointerId,
      button: event.button,
      origin: { wipeEnabled: config.wipeEnabled, wipePositionPct: wipePct },
      initialDraft: { wipePositionPct: nextPct },
      target: event.currentTarget,
    });
    if (!started) return;
    setDraftWipePct(nextPct);
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const controller = wipeDragRef.current;
    const active = controller?.getActive();
    if (!controller || !active || active.pointerId !== event.pointerId || disabled) return;
    lastMoveEventRef.current = event.nativeEvent;
    const nextPct = computeWipePctFromPointer(event.clientX, event.clientY);
    if (nextPct === null) return;
    controller.update(event.pointerId, { wipePositionPct: nextPct });
    setDraftWipePct(nextPct);
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    wipeDragRef.current?.commit(event.pointerId);
  };

  const handleStagePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    wipeDragRef.current?.cancel(event.pointerId);
  };

  const firstSideLabel = effectiveCompareMode === "reference-current" ? "基準カット" : "補正前";
  const isDirty =
    config.whiteBalanceMode !== "none" ||
    config.referenceShot !== null ||
    wipePct !== 50 ||
    config.wipeOrientation !== "vertical";

  return (
    <section
      data-testid="color-match-wipe-panel"
      aria-label="カラーマッチと分割比較ワイプパネル"
      className={`flex flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)] ${
        disabled ? "opacity-60" : ""
      } ${className}`}
    >
      {/* Studio Panel Header */}
      <div className="flex items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.75}
          />
          <h3 className="m-0 whitespace-nowrap text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            色合わせ・比較
          </h3>
          <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[9px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
            WB / Lab
          </span>
        </div>

        <button
          type="button"
          disabled={disabled || !isDirty}
          data-testid="color-match-reset-button"
          onClick={handleResetAll}
          title="自動ホワイトバランス・ショットマッチ・ワイプをすべてリセット"
          aria-label="カラーマッチをリセット"
          className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
        >
          <RotateCcw className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          リセット
        </button>
      </div>

      {/* Section 1: Interactive Split-Screen Reference Wipe Preview */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            分割比較ワイプ
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="wipe-enabled-toggle"
            aria-pressed={config.wipeEnabled}
            onClick={() =>
              onChange(updateWipeSettingsInConfig(config, { wipeEnabled: !config.wipeEnabled }))
            }
            className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              config.wipeEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            } disabled:opacity-40`}
          >
            {config.wipeEnabled ? (
              <Eye className="h-2.5 w-2.5" strokeWidth={1.8} />
            ) : (
              <EyeOff className="h-2.5 w-2.5" strokeWidth={1.8} />
            )}
            {displayWipeEnabled ? `ワイプ ${displayWipePct}%` : "ワイプ OFF"}
          </button>
        </div>

        {/* Interactive Wipe Monitor Stage */}
        <div
          ref={previewStageRef}
          data-testid="wipe-preview-stage"
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerCancel}
          onLostPointerCapture={handleStagePointerCancel}
          title={
            eyedropperArmed
              ? "画像内の白い被写体をクリックしてホワイトバランスを取得"
              : "ドラッグして分割ワイプ境界を移動"
          }
          className={`relative select-none overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${
            eyedropperArmed
              ? "cursor-crosshair ring-1 ring-[var(--accent-focus)]"
              : config.wipeOrientation === "vertical"
                ? "cursor-ew-resize"
                : "cursor-ns-resize"
          }`}
        >
          <canvas
            ref={previewCanvasRef}
            width={activePlate.width}
            height={activePlate.height}
            data-testid="wipe-preview-canvas"
            aria-label="分割比較ワイププレビュー"
            className="block h-[112px] w-full object-cover"
          />

          {/* Crisp Split Divider Overlay */}
          {displayWipeEnabled && (
            <div
              data-testid="wipe-divider-overlay"
              data-orientation={config.wipeOrientation}
              aria-hidden="true"
              style={
                config.wipeOrientation === "vertical"
                  ? { left: `${displayWipePct}%` }
                  : { top: `${displayWipePct}%` }
              }
              className={
                config.wipeOrientation === "vertical"
                  ? "pointer-events-none absolute inset-y-0 -ml-[0.5px] w-[1px] bg-[rgba(244,246,250,0.9)] shadow-[0_0_4px_rgba(0,0,0,0.9)]"
                  : "pointer-events-none absolute inset-x-0 -mt-[0.5px] h-[1px] bg-[rgba(244,246,250,0.9)] shadow-[0_0_4px_rgba(0,0,0,0.9)]"
              }
            >
              <span
                className={
                  config.wipeOrientation === "vertical"
                    ? "absolute top-1/2 -left-[7px] flex h-5 w-3.5 -translate-y-1/2 items-center justify-center rounded-[2px] border border-[rgba(255,255,255,0.65)] bg-[rgba(20,21,24,0.85)]"
                    : "absolute left-1/2 -top-[7px] flex h-3.5 w-5 -translate-x-1/2 items-center justify-center rounded-[2px] border border-[rgba(255,255,255,0.65)] bg-[rgba(20,21,24,0.85)]"
                }
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]" />
              </span>
            </div>
          )}

          {/* Side Labels */}
          <span
            data-testid="wipe-first-side-badge"
            className="pointer-events-none absolute top-1.5 left-1.5 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--canvas-hud-muted)]"
          >
            {firstSideLabel}
          </span>
          <span
            data-testid="wipe-second-side-badge"
            className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--canvas-hud-fg)]"
          >
            補正後
          </span>
        </div>

        {/* Orientation & Compare Mode Toggles (stacked into 2 crisp rows so labels never clip at 284px) */}
        <div className="grid grid-cols-1 gap-1">
          <fieldset
            aria-label="分割方向"
            className="m-0 grid min-w-0 grid-cols-2 gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            <button
              type="button"
              disabled={disabled}
              data-testid="wipe-orientation-vertical"
              aria-pressed={config.wipeOrientation === "vertical"}
              onClick={() =>
                onChange(updateWipeSettingsInConfig(config, { wipeOrientation: "vertical" }))
              }
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                config.wipeOrientation === "vertical"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Columns2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
              左右分割
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="wipe-orientation-horizontal"
              aria-pressed={config.wipeOrientation === "horizontal"}
              onClick={() =>
                onChange(updateWipeSettingsInConfig(config, { wipeOrientation: "horizontal" }))
              }
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                config.wipeOrientation === "horizontal"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Rows2 className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
              上下分割
            </button>
          </fieldset>

          <fieldset
            aria-label="比較対象"
            className="m-0 grid min-w-0 grid-cols-2 gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            <button
              type="button"
              disabled={disabled}
              data-testid="wipe-compare-before-after"
              aria-pressed={effectiveCompareMode === "before-after"}
              onClick={() =>
                onChange(updateWipeSettingsInConfig(config, { wipeCompareMode: "before-after" }))
              }
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                effectiveCompareMode === "before-after"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              補正前後
            </button>
            <button
              type="button"
              disabled={disabled || !config.referenceShot}
              data-testid="wipe-compare-reference-current"
              aria-pressed={effectiveCompareMode === "reference-current"}
              title={
                config.referenceShot
                  ? "基準カットと補正後を比較"
                  : "基準カットを登録すると比較できます"
              }
              onClick={() =>
                onChange(
                  updateWipeSettingsInConfig(config, { wipeCompareMode: "reference-current" }),
                )
              }
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                effectiveCompareMode === "reference-current"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } disabled:opacity-40`}
            >
              基準カット比較
            </button>
          </fieldset>
        </div>

        {/* Draggable Wipe Position Slider */}
        <div data-testid="wipe-position-control">
          <PrecisionSlider
            label="ワイプ位置"
            value={wipePct}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            unit="%"
            precision={0}
            disabled={disabled || !config.wipeEnabled}
            onChange={(nextPct) =>
              onChange(updateWipeSettingsInConfig(config, { wipePositionPct: nextPct }))
            }
          />
        </div>
      </div>

      {/* Section 2: Auto White Balance (Gray-World + White-Point Pick) */}
      <div
        data-testid="auto-wb-section"
        className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            自動ホワイトバランス
          </span>
          <span
            data-testid="wb-temp-tint-readout"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-timecode text-[10px] tabular-nums text-[var(--text-primary)]"
          >
            {wbReadoutLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            data-testid="auto-wb-gray-world-button"
            onClick={handleRunGrayWorld}
            className="flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <Wand2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.75} />
            自動ホワイトバランス（全体解析）
          </button>

          <button
            type="button"
            disabled={disabled}
            data-testid="wb-eyedropper-toggle"
            aria-pressed={eyedropperArmed}
            onClick={() => setEyedropperArmed((prev) => !prev)}
            title="プレビュー上の白い被写体をクリックして白点を取得"
            className={`flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-medium transition-colors ${
              eyedropperArmed
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } disabled:opacity-40`}
          >
            <Pipette className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            スポイト
          </button>
        </div>

        {/* White-Point RGB Picker & Direct Sample Input */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1">
          <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
            <span>白点</span>
            <input
              type="color"
              disabled={disabled}
              data-testid="wb-white-point-color-picker"
              aria-label="白点カラーピッカー"
              value={rgbToHex(config.whitePointRgb)}
              onChange={handleWhitePointColorInput}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
            />
          </label>

          {(["R", "G", "B"] as const).map((label, idx) => (
            <label
              key={label}
              className="flex items-center gap-0.5 text-[10px] text-[var(--text-muted)]"
            >
              <span>{label}</span>
              <input
                type="number"
                min={0}
                max={255}
                disabled={disabled}
                data-testid={`wb-white-point-${label.toLowerCase()}`}
                aria-label={`白点 ${label}`}
                value={config.whitePointRgb[idx]}
                onChange={(e) =>
                  handleWhitePointChannelChange(idx as 0 | 1 | 2, e.currentTarget.value)
                }
                className="w-10 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-right font-timecode text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
          ))}

          <button
            type="button"
            disabled={disabled}
            data-testid="wb-apply-white-point-button"
            onClick={() => handleRunWhitePoint(config.whitePointRgb)}
            className="ml-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            白点補正
          </button>
        </div>

        {/* RGB Linear Gain Readout */}
        <div
          data-testid="wb-gains-readout"
          className="flex items-center justify-between text-[9px] font-timecode tabular-nums text-[var(--text-muted)]"
        >
          <span>
            ゲイン R {config.whiteBalance.rGain.toFixed(2)} / G{" "}
            {config.whiteBalance.gGain.toFixed(2)} / B {config.whiteBalance.bGain.toFixed(2)}
          </span>
          <span>
            {config.whiteBalanceMode === "gray-world"
              ? "全体解析"
              : config.whiteBalanceMode === "white-point"
                ? "白点指定"
                : "未補正"}
          </span>
        </div>

        <div data-testid="wb-strength-control">
          <PrecisionSlider
            label="ホワイトバランス強度"
            value={wbStrengthPct}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            unit="%"
            precision={0}
            disabled={disabled || config.whiteBalanceMode === "none"}
            onChange={(nextPct) =>
              onChange({ ...config, whiteBalanceStrength: clampUnit(nextPct / 100) })
            }
          />
        </div>
      </div>

      {/* Section 3: Reinhard CIE Lab Shot-to-Shot Color Match */}
      <div
        data-testid="shot-match-section"
        className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
            ショットカラーマッチ（基準カット合わせ）
          </span>
          {config.referenceShot && (
            <button
              type="button"
              disabled={disabled}
              data-testid="shot-match-clear-reference"
              onClick={() => onChange(registerReferenceShotInConfig(config, null))}
              aria-label="基準カットを解除"
              className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[9px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-2.5 w-2.5" strokeWidth={1.8} />
              解除
            </button>
          )}
        </div>

        {/* Register / Load Reference Actions */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            data-testid="shot-match-capture-reference"
            onClick={handleCaptureCurrentAsReference}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <Camera className="h-3 w-3 text-[var(--accent-focus)]" strokeWidth={1.75} />
            現在画を基準登録
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            data-testid="shot-match-reference-file-input"
            aria-label="基準カット画像を読み込み"
            onChange={handleUploadReferenceFile}
            className="sr-only"
          />
          <button
            type="button"
            disabled={disabled}
            data-testid="shot-match-upload-reference"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <Upload className="h-3 w-3" strokeWidth={1.75} />
            画像読込
          </button>
        </div>

        {/* Built-in Reference Shot Presets */}
        <div className="grid grid-cols-2 gap-1">
          {builtinReferences.map((preset) => {
            const isSelected = config.referenceShot?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`shot-match-preset-${preset.id}`}
                aria-pressed={isSelected}
                onClick={() => handleSelectBuiltinReference(preset)}
                className={`truncate rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {uploadError && (
          <div
            role="alert"
            data-testid="shot-match-upload-error"
            className="rounded-[2px] border border-[var(--status-danger)] bg-[rgba(224,90,90,0.12)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
          >
            {uploadError}
          </div>
        )}

        {/* Reference CIE Lab Summary Chips */}
        {config.referenceShot ? (
          <div
            data-testid="shot-match-lab-summary"
            className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="truncate font-medium text-[var(--text-primary)]">
                基準: {config.referenceShot.label}
              </span>
              <span className="shrink-0 text-[9px] text-[var(--status-ok)]">CIE Lab 解析済</span>
            </div>
            <div className="grid grid-cols-3 gap-1 font-timecode text-[9px] tabular-nums">
              <span
                data-testid="ref-lab-chip-l"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-center text-[var(--text-secondary)]"
              >
                L*{" "}
                {formatLabChip(
                  config.referenceShot.stats.meanL,
                  config.referenceShot.stats.stdL,
                  false,
                )}
              </span>
              <span
                data-testid="ref-lab-chip-a"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-center text-[var(--text-secondary)]"
              >
                a*{" "}
                {formatLabChip(
                  config.referenceShot.stats.meanA,
                  config.referenceShot.stats.stdA,
                  true,
                )}
              </span>
              <span
                data-testid="ref-lab-chip-b"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-center text-[var(--text-secondary)]"
              >
                b*{" "}
                {formatLabChip(
                  config.referenceShot.stats.meanB,
                  config.referenceShot.stats.stdB,
                  true,
                )}
              </span>
            </div>
          </div>
        ) : (
          <div
            data-testid="shot-match-empty-hint"
            className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]"
          >
            基準カットを登録または選択すると、明るさと色分布（CIE Lab）を自動転写します。
          </div>
        )}

        {/* Shot Match Strength Slider */}
        <div data-testid="shot-match-strength-control">
          <PrecisionSlider
            label="カラーマッチ強度"
            value={matchStrengthPct}
            min={0}
            max={100}
            step={1}
            defaultValue={100}
            unit="%"
            precision={0}
            disabled={disabled || !config.referenceShot}
            onChange={(nextPct) => onChange({ ...config, matchStrength: clampUnit(nextPct / 100) })}
          />
        </div>
      </div>
    </section>
  );
}
