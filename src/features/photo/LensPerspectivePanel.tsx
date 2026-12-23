import { Aperture, Eye, EyeOff, Maximize2, RotateCcw, Scan } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  type StudioDragSessionController,
  type StudioRangeSliderBinding,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import {
  applyLensPerspectivePreset,
  BARREL_DISTORTION_MAX,
  BARREL_DISTORTION_MIN,
  buildKeystoneNormalizedQuad,
  CHROMATIC_ABERRATION_MAX,
  CHROMATIC_ABERRATION_MIN,
  type CornerPinKey,
  clampBarrelDistortion,
  clampChromaticAberration,
  clampKeystone,
  clampNormalizedCoord,
  computeAutoScaleToFillFactor,
  detectActiveLensPerspectivePreset,
  hasActiveLensPerspective,
  isIdentityLensPerspectiveConfig,
  KEYSTONE_MAX,
  KEYSTONE_MIN,
  LENS_PERSPECTIVE_PRESETS,
  type LensPerspectiveConfig,
  type LensPerspectivePresetId,
  type PerspectiveCornerQuad,
  resetLensPerspectiveConfig,
  toggleLensPerspectiveEnabled,
  updateLensPerspectiveCorner,
} from "./lensPerspectiveEngine";

export interface LensPerspectivePanelProps {
  canvasWidth: number;
  canvasHeight: number;
  config: LensPerspectiveConfig;
  disabled?: boolean;
  onChange: (next: LensPerspectiveConfig) => void;
  onReset?: () => void;
}

const CORNER_META: ReadonlyArray<{
  readonly key: CornerPinKey;
  readonly label: string;
  readonly title: string;
}> = [
  { key: "tl", label: "左上", title: "左上の位置" },
  { key: "tr", label: "右上", title: "右上の位置" },
  { key: "bl", label: "左下", title: "左下の位置" },
  { key: "br", label: "右下", title: "右下の位置" },
];

function formatSignedValue(value: number, suffix = ""): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  if (rounded > 0.04) return `+${text}${suffix}`;
  if (Math.abs(rounded) < 0.05) return `0${suffix}`;
  return `${text}${suffix}`;
}

interface StudioBipolarSliderProps {
  testId: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  disabled: boolean;
  trackAccentClass?: string;
  rangeBinding: StudioRangeSliderBinding;
  onResetZero: () => void;
}

function StudioBipolarSlider({
  testId,
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  disabled,
  trackAccentClass = "bg-[var(--accent-focus)]",
  rangeBinding,
  onResetZero,
}: StudioBipolarSliderProps) {
  const ratio = (value - min) / Math.max(1e-6, max - min);
  const fillLeftPct = Math.min(50, ratio * 100);
  const fillWidthPct = Math.abs(ratio * 100 - 50);

  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-value`}
          onDoubleClick={onResetZero}
          title="ダブルクリックで 0 に戻す"
          className="min-w-[44px] cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatSignedValue(value, suffix)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] bg-[var(--text-muted)]" />
          <span
            className={`absolute top-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : trackAccentClass
            }`}
            style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          {...rangeBinding}
          onDoubleClick={onResetZero}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

const SVG_WIDTH = 236;
const SVG_HEIGHT = 120;
const SVG_PAD_X = 34;
const SVG_PAD_Y = 18;
const SVG_INNER_W = SVG_WIDTH - SVG_PAD_X * 2;
const SVG_INNER_H = SVG_HEIGHT - SVG_PAD_Y * 2;

function cornersDiffer(a: PerspectiveCornerQuad, b: PerspectiveCornerQuad): boolean {
  for (const item of CORNER_META) {
    const k = item.key;
    if (Math.abs(a[k].x - b[k].x) > 1e-6 || Math.abs(a[k].y - b[k].y) > 1e-6) {
      return true;
    }
  }
  return false;
}

/**
 * Classic Photoshop / Lightroom Lens Distortion, Chromatic Aberration,
 * Vertical/Horizontal Keystone & 4-Corner Perspective Pin Dark Studio Panel.
 */
export function LensPerspectivePanel({
  canvasWidth,
  canvasHeight,
  config,
  disabled = false,
  onChange,
  onReset,
}: LensPerspectivePanelProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingCornerKeyRef = useRef<CornerPinKey | null>(null);
  const [draftCorners, setDraftCorners] = useState<PerspectiveCornerQuad | null>(null);
  const [cornerInputDrafts, setCornerInputDrafts] = useState<Record<string, string>>({});
  const skipCornerBlurRef = useRef<Record<string, boolean>>({});
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag } = sliderDrafts;

  const isActive = hasActiveLensPerspective(config);
  const isIdentity = isIdentityLensPerspectiveConfig(config);
  const activePresetId = detectActiveLensPerspectivePreset(config);
  const controlsDisabled = disabled || !config.enabled;

  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const controlsDisabledRef = useRef(controlsDisabled);
  controlsDisabledRef.current = controlsDisabled;
  const cornerPinEnabledRef = useRef(config.cornerPinEnabled);
  cornerPinEnabledRef.current = config.cornerPinEnabled;

  const displayBarrel = sliderDrafts.getValue("lens.barrelDistortion", config.barrelDistortion);
  const displayVerticalKeystone = sliderDrafts.getValue(
    "lens.verticalKeystone",
    config.verticalKeystone,
  );
  const displayHorizontalKeystone = sliderDrafts.getValue(
    "lens.horizontalKeystone",
    config.horizontalKeystone,
  );
  const displayCaRedCyan = sliderDrafts.getValue("lens.caRedCyan", config.chromaticRedCyan);
  const displayCaBlueYellow = sliderDrafts.getValue(
    "lens.caBlueYellow",
    config.chromaticBlueYellow,
  );

  const cornerDragRef = useRef<StudioDragSessionController<
    PerspectiveCornerQuad,
    PerspectiveCornerQuad
  > | null>(null);

  if (!cornerDragRef.current) {
    cornerDragRef.current = createStudioDragSessionController<
      PerspectiveCornerQuad,
      PerspectiveCornerQuad
    >({
      hasChanged: cornersDiffer,
      onCommit: (nextCorners) => {
        draggingCornerKeyRef.current = null;
        setDraftCorners(null);
        if (controlsDisabledRef.current || !cornerPinEnabledRef.current) return;
        onChangeRef.current({
          ...latestConfigRef.current,
          corners: nextCorners,
        });
      },
      onCancel: () => {
        draggingCornerKeyRef.current = null;
        setDraftCorners(null);
      },
      onRestore: () => {
        draggingCornerKeyRef.current = null;
        setDraftCorners(null);
      },
      onWindowPointerMove: (winEvent, session) => {
        const corner = draggingCornerKeyRef.current;
        if (!corner || controlsDisabledRef.current || !cornerPinEnabledRef.current) return;
        const svg = svgRef.current;
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return;
        if (rect.width <= 0 || rect.height <= 0) return;
        const localX = ((winEvent.clientX - rect.left) / rect.width) * SVG_WIDTH;
        const localY = ((winEvent.clientY - rect.top) / rect.height) * SVG_HEIGHT;
        if (!Number.isFinite(localX) || !Number.isFinite(localY)) return;
        const normX = clampNormalizedCoord((localX - SVG_PAD_X) / SVG_INNER_W);
        const normY = clampNormalizedCoord((localY - SVG_PAD_Y) / SVG_INNER_H);
        const updated = updateLensPerspectiveCorner(
          { ...latestConfigRef.current, corners: session.draft },
          corner,
          { x: normX, y: normY },
        );
        cornerDragRef.current?.update(winEvent.pointerId, updated.corners);
        setDraftCorners(updated.corners);
      },
    });
  }

  // 無効化・バイパス・四隅自由変形 OFF 時は未確定操作を破棄して元値へ戻す
  useEffect(() => {
    if (controlsDisabled) {
      cancelSliderDrag();
      cornerDragRef.current?.cancel();
      setCornerInputDrafts({});
    } else if (!config.cornerPinEnabled) {
      cornerDragRef.current?.cancel();
      setCornerInputDrafts({});
    }
  }, [cancelSliderDrag, config.cornerPinEnabled, controlsDisabled]);

  useEffect(() => {
    return () => {
      cancelSliderDrag();
      cornerDragRef.current?.dispose();
    };
  }, [cancelSliderDrag]);

  const effectiveCorners = draftCorners ?? config.corners;

  const autoScaleFactor = config.enabled
    ? computeAutoScaleToFillFactor(Math.max(64, canvasWidth), Math.max(64, canvasHeight), {
        ...config,
        barrelDistortion: displayBarrel,
        verticalKeystone: displayVerticalKeystone,
        horizontalKeystone: displayHorizontalKeystone,
      })
    : 1;
  const autoScalePct = Math.round(autoScaleFactor * 100);

  // Preview quad shows corner pin when enabled, otherwise visualizes keystone trapezoid
  const previewQuad = config.cornerPinEnabled
    ? effectiveCorners
    : buildKeystoneNormalizedQuad(displayVerticalKeystone, displayHorizontalKeystone);

  const toSvgPt = (pt: { x: number; y: number }) => ({
    x: SVG_PAD_X + pt.x * SVG_INNER_W,
    y: SVG_PAD_Y + pt.y * SVG_INNER_H,
  });

  const pTL = toSvgPt(previewQuad.tl);
  const pTR = toSvgPt(previewQuad.tr);
  const pBR = toSvgPt(previewQuad.br);
  const pBL = toSvgPt(previewQuad.bl);
  const polygonPoints = `${pTL.x.toFixed(1)},${pTL.y.toFixed(1)} ${pTR.x.toFixed(1)},${pTR.y.toFixed(1)} ${pBR.x.toFixed(1)},${pBR.y.toFixed(1)} ${pBL.x.toFixed(1)},${pBL.y.toFixed(1)}`;

  // Internal perspective grid lines (1/3 and 2/3 bilinear subdivisions)
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const quadGridLines = [1 / 3, 2 / 3].map((t) => ({
    t,
    vTop: { x: lerp(pTL.x, pTR.x, t), y: lerp(pTL.y, pTR.y, t) },
    vBot: { x: lerp(pBL.x, pBR.x, t), y: lerp(pBL.y, pBR.y, t) },
    hLeft: { x: lerp(pTL.x, pBL.x, t), y: lerp(pTL.y, pBL.y, t) },
    hRight: { x: lerp(pTR.x, pBR.x, t), y: lerp(pTR.y, pBR.y, t) },
  }));

  const handleToggleBypass = () => {
    if (disabled) return;
    onChange(toggleLensPerspectiveEnabled(config));
  };

  const handlePreset = (presetId: LensPerspectivePresetId) => {
    if (disabled) return;
    const presetMeta = LENS_PERSPECTIVE_PRESETS.find((p) => p.id === presetId);
    if (presetId === "reset") {
      const defaultPreset = applyLensPerspectivePreset("reset");
      if (
        config.enabled &&
        isIdentity &&
        config.autoScaleToFill === defaultPreset.autoScaleToFill
      ) {
        return;
      }
      if (onReset) {
        onReset();
        return;
      }
      onChange(defaultPreset);
      return;
    }
    const nextConfig = applyLensPerspectivePreset(presetId);
    if (
      config.enabled &&
      activePresetId === presetId &&
      presetMeta &&
      config.autoScaleToFill === nextConfig.autoScaleToFill
    ) {
      return;
    }
    onChange(nextConfig);
  };

  const handleReset = () => {
    if (disabled || (isIdentity && config.enabled)) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetLensPerspectiveConfig());
  };

  const handleCornerPointerDown = (corner: CornerPinKey, e: PointerEvent<SVGCircleElement>) => {
    if (controlsDisabled || !config.cornerPinEnabled) return;
    e.stopPropagation();
    const started = cornerDragRef.current?.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: config.corners,
      initialDraft: config.corners,
      target: e.currentTarget,
    });
    if (started) {
      draggingCornerKeyRef.current = corner;
      setDraftCorners(config.corners);
    }
  };

  const handleCornerPointerUp = (e: PointerEvent<Element>) => {
    cornerDragRef.current?.commit(e.pointerId);
  };

  const handleCornerPointerCancel = (e: PointerEvent<Element>) => {
    cornerDragRef.current?.cancel(e.pointerId);
  };

  const cornerFieldKey = (corner: CornerPinKey, axis: "x" | "y") => `${corner}.${axis}`;

  const commitCornerInputDraft = (corner: CornerPinKey, axis: "x" | "y") => {
    const fKey = cornerFieldKey(corner, axis);
    const raw = cornerInputDrafts[fKey];
    if (raw === undefined) return;
    setCornerInputDrafts((prev) => {
      const next = { ...prev };
      delete next[fKey];
      return next;
    });
    if (controlsDisabled || !config.cornerPinEnabled) return;
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (trimmed.length === 0 || !Number.isFinite(parsed)) return;
    const clamped = clampNormalizedCoord(parsed);
    if (Math.abs(clamped - config.corners[corner][axis]) <= 1e-6) return;
    onChange(updateLensPerspectiveCorner(config, corner, { [axis]: clamped }));
  };

  const resetSliderToZero = (
    key: keyof Pick<
      LensPerspectiveConfig,
      | "barrelDistortion"
      | "verticalKeystone"
      | "horizontalKeystone"
      | "chromaticRedCyan"
      | "chromaticBlueYellow"
    >,
  ) => {
    if (controlsDisabled) return;
    cancelSliderDrag();
    if (Math.abs(config[key]) < 1e-9) return;
    onChange({
      ...config,
      [key]: 0,
    });
  };

  const hasChromaticAdjustment =
    Math.abs(config.chromaticRedCyan) > 0.05 || Math.abs(config.chromaticBlueYellow) > 0.05;

  return (
    <section
      data-testid="lens-perspective-panel"
      aria-label="レンズ歪み・遠近補正"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Compact Top Action Bar: Status + Enable/Bypass + Single Clear Reset */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Aperture className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span
            data-testid="lens-perspective-status-badge"
            className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)]"
          >
            {!config.enabled ? "バイパス" : isActive ? "適用中" : "元のまま"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="lens-perspective-bypass-toggle"
            aria-pressed={config.enabled}
            aria-label="レンズ・遠近補正の有効切替"
            title={
              config.enabled ? "補正を一時バイパスして元画像を表示" : "レンズ・遠近補正を有効化"
            }
            onClick={handleToggleBypass}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{config.enabled ? "有効" : "バイパス"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || (isIdentity && config.enabled)}
            data-testid="lens-perspective-reset-button"
            onClick={handleReset}
            title="レンズ歪み・色収差・パース・四隅の位置合わせをすべて初期状態へ戻す"
            aria-label="レンズ・遠近補正をリセット"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!config.enabled && (
        <div
          data-testid="lens-perspective-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          非破壊バイパス中 — 元画像の画素をそのまま表示しています
        </div>
      )}

      {/* Presets Strip */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span className="font-medium">プリセット</span>
          {activePresetId === null && isActive && (
            <span className="font-mono text-[10px] text-[var(--text-muted)]">カスタム</span>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {LENS_PERSPECTIVE_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id && config.enabled;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-lens-preset={preset.id}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handlePreset(preset.id)}
                className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Core Lens Distortion & Keystone Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between text-[10px] font-medium text-[var(--text-secondary)]">
          <span>レンズ歪み補正</span>
          <span className="text-[10px] text-[var(--text-muted)]">歪曲・あおり</span>
        </div>

        <StudioBipolarSlider
          testId="lens-barrel-distortion-slider"
          label="歪曲収差（樽型 / 糸巻き）"
          value={displayBarrel}
          min={BARREL_DISTORTION_MIN}
          max={BARREL_DISTORTION_MAX}
          disabled={controlsDisabled}
          rangeBinding={sliderDrafts.bindRange(
            "lens.barrelDistortion",
            config.barrelDistortion,
            undefined,
            (v) => {
              if (controlsDisabledRef.current) return;
              onChangeRef.current({
                ...latestConfigRef.current,
                barrelDistortion: clampBarrelDistortion(v),
              });
            },
          )}
          onResetZero={() => resetSliderToZero("barrelDistortion")}
        />

        <StudioBipolarSlider
          testId="lens-vertical-keystone-slider"
          label="垂直パース（あおり補正）"
          value={displayVerticalKeystone}
          min={KEYSTONE_MIN}
          max={KEYSTONE_MAX}
          disabled={controlsDisabled}
          rangeBinding={sliderDrafts.bindRange(
            "lens.verticalKeystone",
            config.verticalKeystone,
            undefined,
            (v) => {
              if (controlsDisabledRef.current) return;
              onChangeRef.current({
                ...latestConfigRef.current,
                verticalKeystone: clampKeystone(v),
              });
            },
          )}
          onResetZero={() => resetSliderToZero("verticalKeystone")}
        />

        <StudioBipolarSlider
          testId="lens-horizontal-keystone-slider"
          label="水平パース（横あおり補正）"
          value={displayHorizontalKeystone}
          min={KEYSTONE_MIN}
          max={KEYSTONE_MAX}
          disabled={controlsDisabled}
          rangeBinding={sliderDrafts.bindRange(
            "lens.horizontalKeystone",
            config.horizontalKeystone,
            undefined,
            (v) => {
              if (controlsDisabledRef.current) return;
              onChangeRef.current({
                ...latestConfigRef.current,
                horizontalKeystone: clampKeystone(v),
              });
            },
          )}
          onResetZero={() => resetSliderToZero("horizontalKeystone")}
        />

        <button
          type="button"
          disabled={controlsDisabled || config.cornerPinEnabled}
          data-testid="lens-auto-scale-toggle"
          aria-pressed={config.autoScaleToFill && !config.cornerPinEnabled}
          onClick={() =>
            onChange({
              ...config,
              autoScaleToFill: !config.autoScaleToFill,
            })
          }
          className={`flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-left text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.autoScaleToFill && !config.cornerPinEnabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Maximize2 className="h-3 w-3 shrink-0" />
            <span className="truncate">自動拡大で余白を埋める</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums">
            {config.cornerPinEnabled
              ? "四隅優先"
              : config.autoScaleToFill
                ? `ON · ${autoScalePct}%`
                : "OFF"}
          </span>
        </button>
      </div>

      {/* Collapsible Chromatic Aberration Correction */}
      <details
        open={hasChromaticAdjustment || undefined}
        data-testid="lens-chromatic-aberration-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span>色収差補正（色フリンジ軽減）</span>
          <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
        </summary>
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          <StudioBipolarSlider
            testId="lens-ca-red-cyan-slider"
            label="色収差（赤 / シアン）"
            value={displayCaRedCyan}
            min={CHROMATIC_ABERRATION_MIN}
            max={CHROMATIC_ABERRATION_MAX}
            disabled={controlsDisabled}
            trackAccentClass="bg-[#e06c75]"
            rangeBinding={sliderDrafts.bindRange(
              "lens.caRedCyan",
              config.chromaticRedCyan,
              undefined,
              (v) => {
                if (controlsDisabledRef.current) return;
                onChangeRef.current({
                  ...latestConfigRef.current,
                  chromaticRedCyan: clampChromaticAberration(v),
                });
              },
            )}
            onResetZero={() => resetSliderToZero("chromaticRedCyan")}
          />

          <StudioBipolarSlider
            testId="lens-ca-blue-yellow-slider"
            label="色収差（青 / 黄）"
            value={displayCaBlueYellow}
            min={CHROMATIC_ABERRATION_MIN}
            max={CHROMATIC_ABERRATION_MAX}
            disabled={controlsDisabled}
            trackAccentClass="bg-[#61afef]"
            rangeBinding={sliderDrafts.bindRange(
              "lens.caBlueYellow",
              config.chromaticBlueYellow,
              undefined,
              (v) => {
                if (controlsDisabledRef.current) return;
                onChangeRef.current({
                  ...latestConfigRef.current,
                  chromaticBlueYellow: clampChromaticAberration(v),
                });
              },
            )}
            onResetZero={() => resetSliderToZero("chromaticBlueYellow")}
          />
        </div>
      </details>

      {/* Collapsible 4-Corner Perspective Alignment */}
      <details
        open={config.cornerPinEnabled || undefined}
        data-testid="lens-corner-pin-details"
        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <Scan className="h-3 w-3 shrink-0" />
            <span>四隅の位置合わせ（左上〜右下）</span>
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            {config.cornerPinEnabled ? "有効" : "開閉"}
          </span>
        </summary>

        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="lens-corner-pin-toggle"
            aria-pressed={config.cornerPinEnabled}
            onClick={() =>
              onChange({
                ...config,
                cornerPinEnabled: !config.cornerPinEnabled,
              })
            }
            className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.cornerPinEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Scan className="h-3 w-3 shrink-0" />
            <span>
              {config.cornerPinEnabled ? "四隅の自由変形を有効中" : "四隅の自由変形を有効にする"}
            </span>
          </button>

          {/* Interactive Miniature SVG Quad Preview */}
          <div className="flex items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] px-1 py-1">
            <svg
              ref={svgRef}
              data-testid="lens-corner-pin-svg-preview"
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              role="img"
              aria-label="四隅の位置合わせプレビュー"
              onPointerUp={handleCornerPointerUp}
              onPointerCancel={handleCornerPointerCancel}
              onLostPointerCapture={handleCornerPointerCancel}
              className="h-auto w-full max-w-[240px] select-none"
            >
              {/* Reference original frame */}
              <rect
                x={SVG_PAD_X}
                y={SVG_PAD_Y}
                width={SVG_INNER_W}
                height={SVG_INNER_H}
                fill="#1b1e24"
                stroke="rgba(255,255,255,0.28)"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
              {/* Transformed perspective quad */}
              <polygon
                data-testid="lens-corner-pin-polygon"
                points={polygonPoints}
                fill={
                  config.cornerPinEnabled ? "rgba(96, 165, 250, 0.22)" : "rgba(203, 213, 225, 0.14)"
                }
                stroke={config.cornerPinEnabled ? "#60a5fa" : "#cbd5e1"}
                strokeWidth="1.4"
              />
              {/* Perspective interior subdivision lines */}
              {quadGridLines.map((line) => (
                <g key={line.t} stroke="rgba(226,232,240,0.3)" strokeWidth="0.7">
                  <line x1={line.vTop.x} y1={line.vTop.y} x2={line.vBot.x} y2={line.vBot.y} />
                  <line x1={line.hLeft.x} y1={line.hLeft.y} x2={line.hRight.x} y2={line.hRight.y} />
                </g>
              ))}
              {/* Interactive corner handles */}
              {CORNER_META.map((item) => {
                const svgPt = toSvgPt(previewQuad[item.key]);
                const isRight = item.key === "tr" || item.key === "br";
                const isBottom = item.key === "bl" || item.key === "br";
                return (
                  <g key={item.key}>
                    <circle
                      data-testid={`lens-corner-handle-${item.key}`}
                      cx={svgPt.x}
                      cy={svgPt.y}
                      r={config.cornerPinEnabled ? 5 : 3.5}
                      fill={config.cornerPinEnabled ? "#60a5fa" : "#94a3b8"}
                      stroke="#ffffff"
                      strokeWidth="1.1"
                      onPointerDown={(e) => handleCornerPointerDown(item.key, e)}
                      onPointerUp={handleCornerPointerUp}
                      onPointerCancel={handleCornerPointerCancel}
                      onLostPointerCapture={handleCornerPointerCancel}
                      className={
                        config.cornerPinEnabled && !controlsDisabled
                          ? "cursor-grab active:cursor-grabbing"
                          : "cursor-default"
                      }
                    />
                    <text
                      x={svgPt.x + (isRight ? 7 : -7)}
                      y={svgPt.y + (isBottom ? 12 : -6)}
                      textAnchor={isRight ? "start" : "end"}
                      fill="#e2e8f0"
                      fontSize="10"
                    >
                      {item.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Numeric Corner Coordinates (左上 / 右上 / 左下 / 右下) */}
          <div
            data-testid="lens-corner-coordinates-grid"
            className="grid grid-cols-1 gap-1 font-mono text-[10px] tabular-nums"
          >
            {CORNER_META.map((item) => {
              const pt = effectiveCorners[item.key];
              const xKey = cornerFieldKey(item.key, "x");
              const yKey = cornerFieldKey(item.key, "y");
              const xValue = cornerInputDrafts[xKey] ?? String(pt.x);
              const yValue = cornerInputDrafts[yKey] ?? String(pt.y);
              return (
                <div
                  key={item.key}
                  title={item.title}
                  className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5"
                >
                  <span className="w-6 shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                    {item.label}
                  </span>
                  <label className="flex min-w-0 flex-1 items-center gap-0.5">
                    <span className="shrink-0 text-[var(--text-muted)]">横</span>
                    <input
                      type="number"
                      data-testid={`lens-corner-${item.key}-x`}
                      aria-label={`${item.label} 横位置`}
                      min={0}
                      max={1}
                      step={0.01}
                      value={xValue}
                      disabled={controlsDisabled || !config.cornerPinEnabled}
                      onChange={(e) => {
                        skipCornerBlurRef.current[xKey] = false;
                        const val = e.target.value;
                        setCornerInputDrafts((prev) => ({ ...prev, [xKey]: val }));
                      }}
                      onBlur={() => {
                        if (skipCornerBlurRef.current[xKey]) {
                          skipCornerBlurRef.current[xKey] = false;
                          return;
                        }
                        commitCornerInputDraft(item.key, "x");
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          skipCornerBlurRef.current[xKey] = true;
                          setCornerInputDrafts((prev) => {
                            const next = { ...prev };
                            delete next[xKey];
                            return next;
                          });
                          e.currentTarget.blur();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 flex-1 items-center gap-0.5">
                    <span className="shrink-0 text-[var(--text-muted)]">縦</span>
                    <input
                      type="number"
                      data-testid={`lens-corner-${item.key}-y`}
                      aria-label={`${item.label} 縦位置`}
                      min={0}
                      max={1}
                      step={0.01}
                      value={yValue}
                      disabled={controlsDisabled || !config.cornerPinEnabled}
                      onChange={(e) => {
                        skipCornerBlurRef.current[yKey] = false;
                        const val = e.target.value;
                        setCornerInputDrafts((prev) => ({ ...prev, [yKey]: val }));
                      }}
                      onBlur={() => {
                        if (skipCornerBlurRef.current[yKey]) {
                          skipCornerBlurRef.current[yKey] = false;
                          return;
                        }
                        commitCornerInputDraft(item.key, "y");
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          skipCornerBlurRef.current[yKey] = true;
                          setCornerInputDrafts((prev) => {
                            const next = { ...prev };
                            delete next[yKey];
                            return next;
                          });
                          e.currentTarget.blur();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </div>
      </details>
    </section>
  );
}
