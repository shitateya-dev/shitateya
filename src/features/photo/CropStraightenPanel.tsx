import {
  ArrowLeftRight,
  Check,
  Crop,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  RotateCcw,
  RotateCw,
  ShieldCheck,
} from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import {
  CROP_ASPECT_PRESETS,
  CROP_GUIDE_OVERLAYS,
  type CropAspectPresetId,
  type CropGuideOverlay,
  type CropStraightenConfig,
  computeEffectiveCropOutputDimensions,
  hasActiveCropStraighten,
  isIdentityCropStraightenConfig,
  resetCropStraightenConfig,
  rotateCrop90,
  STRAIGHTEN_MAX_DEG,
  STRAIGHTEN_MIN_DEG,
  selectCropAspectPreset,
  setAutoConstrainedInscribed,
  setCropGuideOverlay,
  setStraightenAngle,
  swapCropOrientation,
  toggleCropFlip,
  toggleCropStraightenEnabled,
  updateCropRect,
} from "./cropStraightenEngine";

export interface CropStraightenPanelProps {
  canvasWidth: number;
  canvasHeight: number;
  config: CropStraightenConfig;
  disabled?: boolean;
  onChange: (next: CropStraightenConfig) => void;
  onApply?: (config: CropStraightenConfig) => void;
  onReset?: () => void;
}

const STRAIGHTEN_RULER_TICKS = [-45, -30, -15, 0, 15, 30, 45] as const;
const GOLDEN_RATIO_A = 0.381966;
const GOLDEN_RATIO_B = 1 - GOLDEN_RATIO_A;

function formatStraightenDeg(angleDeg: number): string {
  const fixed = angleDeg.toFixed(1);
  if (angleDeg > 0.04) return `+${fixed}°`;
  if (Math.abs(angleDeg) < 0.05) return "0.0°";
  return `${fixed}°`;
}

function formatAspectBadge(config: CropStraightenConfig): string {
  if (config.customRatio && Number.isFinite(config.customRatio)) {
    const presetMeta = CROP_ASPECT_PRESETS.find((item) => item.id === config.aspectPreset);
    if (presetMeta?.id.includes(":")) {
      const [wPart, hPart] = presetMeta.id.split(":");
      return `${hPart}:${wPart}`;
    }
    return `${config.customRatio.toFixed(2)}:1`;
  }
  const presetMeta = CROP_ASPECT_PRESETS.find((item) => item.id === config.aspectPreset);
  return presetMeta?.label ?? "自由";
}

function GuideOverlayLines({ overlay }: { overlay: CropGuideOverlay }) {
  if (overlay === "none") return null;

  if (overlay === "thirds") {
    return (
      <g
        data-testid="crop-guide-lines-thirds"
        stroke="rgba(255, 255, 255, 0.55)"
        strokeWidth="0.75"
      >
        <line x1="33.333%" y1="0%" x2="33.333%" y2="100%" />
        <line x1="66.667%" y1="0%" x2="66.667%" y2="100%" />
        <line x1="0%" y1="33.333%" x2="100%" y2="33.333%" />
        <line x1="0%" y1="66.667%" x2="100%" y2="66.667%" />
      </g>
    );
  }

  if (overlay === "golden") {
    const a = `${(GOLDEN_RATIO_A * 100).toFixed(3)}%`;
    const b = `${(GOLDEN_RATIO_B * 100).toFixed(3)}%`;
    return (
      <g data-testid="crop-guide-lines-golden" stroke="rgba(245, 200, 96, 0.65)" strokeWidth="0.75">
        <line x1={a} y1="0%" x2={a} y2="100%" />
        <line x1={b} y1="0%" x2={b} y2="100%" />
        <line x1="0%" y1={a} x2="100%" y2={a} />
        <line x1="0%" y1={b} x2="100%" y2={b} />
      </g>
    );
  }

  if (overlay === "diagonal") {
    return (
      <g
        data-testid="crop-guide-lines-diagonal"
        stroke="rgba(255, 255, 255, 0.5)"
        strokeWidth="0.75"
      >
        <line x1="0%" y1="0%" x2="100%" y2="100%" />
        <line x1="100%" y1="0%" x2="0%" y2="100%" />
      </g>
    );
  }

  return (
    <g data-testid="crop-guide-lines-grid" stroke="rgba(255, 255, 255, 0.35)" strokeWidth="0.6">
      {[16.667, 33.333, 50, 66.667, 83.333].map((pct) => (
        <g key={pct}>
          <line x1={`${pct}%`} y1="0%" x2={`${pct}%`} y2="100%" />
          <line x1="0%" y1={`${pct}%`} x2="100%" y2={`${pct}%`} />
        </g>
      ))}
    </g>
  );
}

/**
 * Classic Photoshop / Lightroom Non-Destructive Crop & Straighten Studio Panel.
 * Dark neutral studio layout featuring aspect presets, orientation swap,
 * straighten dial (-45°..+45°) with tick ruler & auto-inscribed guard,
 * 90° rotation, H/V flip, miniature guide-overlay crop frame preview,
 * live output pixel readout, bypass toggle, Apply, and Reset.
 */
export function CropStraightenPanel({
  canvasWidth,
  canvasHeight,
  config,
  disabled = false,
  onChange,
  onApply,
  onReset,
}: CropStraightenPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts();
  const [dragPreviewConfig, setDragPreviewConfig] = useState<CropStraightenConfig | null>(null);
  const latestPropsRef = useRef({ config, canvasWidth, canvasHeight, onChange });
  latestPropsRef.current = { config, canvasWidth, canvasHeight, onChange };

  const dragOriginMetaRef = useRef<{
    startClientX: number;
    startClientY: number;
    startRectX: number;
    startRectY: number;
    rectWidth: number;
    rectHeight: number;
    stageWidth: number;
    stageHeight: number;
  } | null>(null);

  const cropDragControllerRef = useRef(
    createStudioDragSessionController<CropStraightenConfig, CropStraightenConfig>({
      hasChanged: (origin, draft) =>
        Math.abs(origin.rect.x - draft.rect.x) > 1e-6 ||
        Math.abs(origin.rect.y - draft.rect.y) > 1e-6 ||
        Math.abs(origin.rect.width - draft.rect.width) > 1e-6 ||
        Math.abs(origin.rect.height - draft.rect.height) > 1e-6,
      onCommit: (draft) => {
        dragOriginMetaRef.current = null;
        setDragPreviewConfig(null);
        latestPropsRef.current.onChange(draft);
      },
      onRestore: () => {
        dragOriginMetaRef.current = null;
        setDragPreviewConfig(null);
      },
      onCancel: () => {
        dragOriginMetaRef.current = null;
        setDragPreviewConfig(null);
      },
      onWindowPointerMove: (event, session) => {
        const meta = dragOriginMetaRef.current;
        if (!meta) return;
        const { canvasWidth: cw, canvasHeight: ch } = latestPropsRef.current;
        const dxNorm = (event.clientX - meta.startClientX) / Math.max(1, meta.stageWidth);
        const dyNorm = (event.clientY - meta.startClientY) / Math.max(1, meta.stageHeight);
        const nextCfg = updateCropRect(
          session.origin,
          {
            x: meta.startRectX + dxNorm,
            y: meta.startRectY + dyNorm,
            width: meta.rectWidth,
            height: meta.rectHeight,
          },
          cw,
          ch,
        );
        cropDragControllerRef.current.update(event.pointerId, nextCfg);
        setDragPreviewConfig(nextCfg);
      },
    }),
  );

  useEffect(() => {
    const ctrl = cropDragControllerRef.current;
    return () => {
      ctrl.dispose();
    };
  }, []);

  const controlsDisabled = disabled || !config.enabled;

  useEffect(() => {
    if (controlsDisabled) {
      if (cropDragControllerRef.current.isActive()) {
        cropDragControllerRef.current.cancel();
      }
      sliderDrafts.cancelActive();
    }
  }, [controlsDisabled, sliderDrafts]);

  const draftStraightenDeg = sliderDrafts.getValue("straightenDeg", config.straightenDeg);
  const displayConfig = dragPreviewConfig
    ? dragPreviewConfig
    : Math.abs(draftStraightenDeg - config.straightenDeg) > 1e-6
      ? setStraightenAngle(config, draftStraightenDeg, canvasWidth, canvasHeight)
      : config;

  const effective = computeEffectiveCropOutputDimensions(canvasWidth, canvasHeight, displayConfig);
  const isActive = hasActiveCropStraighten(config);
  const isIdentity = isIdentityCropStraightenConfig(config);

  const straightenBinding = controlsDisabled
    ? undefined
    : sliderDrafts.bindRange("straightenDeg", config.straightenDeg, undefined, (nextDeg) => {
        if (Math.abs(nextDeg - config.straightenDeg) > 1e-6) {
          onChange(setStraightenAngle(config, nextDeg, canvasWidth, canvasHeight));
        }
      });

  // Compute preview stage box dimensions (max 210x120 px keeping oriented aspect ratio)
  const previewMaxW = 212;
  const previewMaxH = 112;
  const orientedAspect =
    effective.orientedCanvasWidth / Math.max(1, effective.orientedCanvasHeight);
  const stageW =
    orientedAspect >= previewMaxW / previewMaxH
      ? previewMaxW
      : Math.max(48, Math.round(previewMaxH * orientedAspect));
  const stageH =
    orientedAspect >= previewMaxW / previewMaxH
      ? Math.max(48, Math.round(previewMaxW / orientedAspect))
      : previewMaxH;

  const cropLeftPct = effective.effectiveRect.x * 100;
  const cropTopPct = effective.effectiveRect.y * 100;
  const cropWidthPct = effective.effectiveRect.width * 100;
  const cropHeightPct = effective.effectiveRect.height * 100;

  const angleRatio =
    (displayConfig.straightenDeg - STRAIGHTEN_MIN_DEG) / (STRAIGHTEN_MAX_DEG - STRAIGHTEN_MIN_DEG);
  const angleFillLeftPct = Math.min(50, angleRatio * 100);
  const angleFillWidthPct = Math.abs(angleRatio * 100 - 50);
  const inscribedCoveragePct = Math.round(
    effective.inscribedBounds.width * effective.inscribedBounds.height * 100,
  );
  const rotationDegrees = config.rotate90Steps * 90;

  const handleToggleBypass = () => {
    if (disabled) return;
    onChange(toggleCropStraightenEnabled(config));
  };

  const handleSelectPreset = (preset: CropAspectPresetId) => {
    if (controlsDisabled) return;
    const next = selectCropAspectPreset(config, preset, canvasWidth, canvasHeight);
    if (
      next.aspectPreset === config.aspectPreset &&
      Math.abs(next.rect.x - config.rect.x) < 1e-6 &&
      Math.abs(next.rect.y - config.rect.y) < 1e-6 &&
      Math.abs(next.rect.width - config.rect.width) < 1e-6 &&
      Math.abs(next.rect.height - config.rect.height) < 1e-6
    ) {
      return;
    }
    onChange(next);
  };

  const handleSwapOrientation = () => {
    if (controlsDisabled) return;
    onChange(swapCropOrientation(config, canvasWidth, canvasHeight));
  };

  const handleStraightenReset = () => {
    if (controlsDisabled || Math.abs(config.straightenDeg) < 1e-6) return;
    onChange(setStraightenAngle(config, 0, canvasWidth, canvasHeight));
  };

  const handleToggleAutoInscribed = () => {
    if (controlsDisabled) return;
    onChange(
      setAutoConstrainedInscribed(
        config,
        !config.autoConstrainedInscribed,
        canvasWidth,
        canvasHeight,
      ),
    );
  };

  const handleRotate90 = (direction: "cw" | "ccw") => {
    if (controlsDisabled) return;
    onChange(rotateCrop90(config, direction, canvasWidth, canvasHeight));
  };

  const handleFlip = (axis: "horizontal" | "vertical") => {
    if (controlsDisabled) return;
    onChange(toggleCropFlip(config, axis));
  };

  const handleGuideChange = (overlay: CropGuideOverlay) => {
    if (controlsDisabled || overlay === config.guideOverlay) return;
    onChange(setCropGuideOverlay(config, overlay));
  };

  const handleReset = () => {
    if (disabled || (isIdentity && !onReset)) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetCropStraightenConfig(config.guideOverlay));
  };

  const handleApply = () => {
    if (controlsDisabled || !isActive) return;
    onApply?.(config);
  };

  const handlePreviewPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (controlsDisabled) return;
    const originCfg = { ...config, rect: { ...effective.effectiveRect } };
    const started = cropDragControllerRef.current.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: originCfg,
      initialDraft: originCfg,
      target: e.currentTarget,
    });
    if (!started) return;
    dragOriginMetaRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRectX: effective.effectiveRect.x,
      startRectY: effective.effectiveRect.y,
      rectWidth: effective.effectiveRect.width,
      rectHeight: effective.effectiveRect.height,
      stageWidth: stageW,
      stageHeight: stageH,
    };
    setDragPreviewConfig(originCfg);
  };

  const handlePreviewPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const active = cropDragControllerRef.current.getActive();
    const meta = dragOriginMetaRef.current;
    if (!active || !meta || active.pointerId !== e.pointerId || controlsDisabled) return;
    const dxNorm = (e.clientX - meta.startClientX) / Math.max(1, meta.stageWidth);
    const dyNorm = (e.clientY - meta.startClientY) / Math.max(1, meta.stageHeight);
    const nextCfg = updateCropRect(
      active.origin,
      {
        x: meta.startRectX + dxNorm,
        y: meta.startRectY + dyNorm,
        width: meta.rectWidth,
        height: meta.rectHeight,
      },
      canvasWidth,
      canvasHeight,
    );
    cropDragControllerRef.current.update(e.pointerId, nextCfg);
    setDragPreviewConfig(nextCfg);
  };

  const handlePreviewPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    cropDragControllerRef.current.commit(e.pointerId);
  };

  const handlePreviewPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    cropDragControllerRef.current.cancel(e.pointerId);
  };

  return (
    <section
      data-testid="crop-straighten-panel"
      aria-label="切り抜き・傾き補正"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* Header Bar: Title + Status Badge + Enable/Bypass Toggle */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Crop className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
              <span className="truncate">切り抜き・傾き補正</span>
              <span
                data-testid="crop-straighten-status-badge"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)]"
              >
                {!config.enabled ? "バイパス" : isActive ? "適用中" : "元のまま"}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="crop-straighten-bypass-toggle"
          aria-pressed={config.enabled}
          aria-label="切り抜き・傾き補正の有効切替"
          title={config.enabled ? "切り抜きを一時バイパスして元画像を表示" : "切り抜きを有効化"}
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
      </div>

      {!config.enabled && (
        <div
          data-testid="crop-straighten-bypass-banner"
          className="rounded-[2px] border border-[var(--status-warn)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          非破壊バイパス中 — 元キャンバス（{canvasWidth} × {canvasHeight} px）を表示しています
        </div>
      )}

      {/* Miniature Interactive Crop Frame Preview + Live Output Readout */}
      <div
        data-testid="crop-straighten-preview"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>切り抜き枠プレビュー</span>
          <span
            data-testid="crop-output-dimensions"
            className="font-mono text-[10px] font-medium text-[var(--text-primary)] tabular-nums"
          >
            {effective.width} × {effective.height} px
          </span>
        </div>

        <div className="flex items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[#141517] py-2">
          <div
            data-testid="crop-preview-stage"
            style={{ width: `${stageW}px`, height: `${stageH}px` }}
            className="relative overflow-hidden border border-[#3a3d45] bg-[#1e2025]"
          >
            {/* Rotated/Flipped Miniature Photo Surface */}
            <div
              data-testid="crop-preview-surface"
              style={{
                transform: `rotate(${config.enabled ? displayConfig.straightenDeg : 0}deg) scaleX(${config.enabled && config.flipHorizontal ? -1 : 1}) scaleY(${config.enabled && config.flipVertical ? -1 : 1})`,
              }}
              className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,#2c3440_0%,#394352_48%,#252c36_100%)]"
            >
              {/* Subtle horizon line so straighten tilt is immediately legible */}
              <div className="absolute inset-x-0 top-1/2 h-[1px] bg-[rgba(255,255,255,0.18)]" />
              <div className="absolute left-1/2 top-0 bottom-0 w-[1px] bg-[rgba(255,255,255,0.12)]" />
            </div>

            {/* Interactive Crop Frame with Guide Overlay */}
            <div
              data-testid="crop-preview-frame"
              onPointerDown={handlePreviewPointerDown}
              onPointerMove={handlePreviewPointerMove}
              onPointerUp={handlePreviewPointerUp}
              onPointerCancel={handlePreviewPointerCancel}
              onLostPointerCapture={handlePreviewPointerCancel}
              style={{
                left: `${cropLeftPct}%`,
                top: `${cropTopPct}%`,
                width: `${cropWidthPct}%`,
                height: `${cropHeightPct}%`,
                boxShadow: "0 0 0 999px rgba(0, 0, 0, 0.56)",
              }}
              title="ドラッグで切り抜き枠の位置を微調整"
              className={`absolute border border-[rgba(255,255,255,0.92)] ${
                controlsDisabled ? "cursor-default" : "cursor-move"
              }`}
            >
              <svg
                aria-hidden="true"
                className="pointer-events-none h-full w-full"
                preserveAspectRatio="none"
              >
                <GuideOverlayLines overlay={config.guideOverlay} />
              </svg>
              {/* Corner L-brackets */}
              <span className="pointer-events-none absolute -top-[1px] -left-[1px] h-2 w-2 border-t-2 border-l-2 border-white" />
              <span className="pointer-events-none absolute -top-[1px] -right-[1px] h-2 w-2 border-t-2 border-r-2 border-white" />
              <span className="pointer-events-none absolute -bottom-[1px] -left-[1px] h-2 w-2 border-b-2 border-l-2 border-white" />
              <span className="pointer-events-none absolute -bottom-[1px] -right-[1px] h-2 w-2 border-b-2 border-r-2 border-white" />
            </div>
          </div>
        </div>

        {/* Active Transform Readout Badges */}
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <div className="flex flex-wrap items-center gap-1 font-mono tabular-nums">
            <span
              data-testid="crop-active-aspect-badge"
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0"
            >
              比率 {formatAspectBadge(config)}
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0">
              傾き {formatStraightenDeg(displayConfig.straightenDeg)}
            </span>
            {rotationDegrees !== 0 && (
              <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0">
                回転 {rotationDegrees}°
              </span>
            )}
            {config.flipHorizontal && (
              <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-0 text-[var(--text-primary)]">
                左右反転
              </span>
            )}
            {config.flipVertical && (
              <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-0 text-[var(--text-primary)]">
                上下反転
              </span>
            )}
          </div>
        </div>

        {/* Guide Overlay Strip */}
        <div className="grid grid-cols-5 gap-1 pt-0.5">
          {CROP_GUIDE_OVERLAYS.map((overlay) => {
            const selected = config.guideOverlay === overlay.id;
            return (
              <button
                key={overlay.id}
                type="button"
                disabled={controlsDisabled}
                data-crop-guide={overlay.id}
                aria-pressed={selected}
                onClick={() => handleGuideChange(overlay.id)}
                className={`h-[20px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {overlay.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Aspect Ratio Preset Strip + Swap Orientation */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            縦横比プリセット
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-swap-orientation-button"
            onClick={handleSwapOrientation}
            title="切り抜き比率の縦横を入れ替える"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            <span>横↔縦</span>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {CROP_ASPECT_PRESETS.map((preset) => {
            const selected = config.aspectPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={controlsDisabled}
                data-crop-aspect-preset={preset.id}
                aria-pressed={selected}
                onClick={() => handleSelectPreset(preset.id)}
                className={`h-[22px] rounded-[2px] border px-1 font-mono text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

      {/* Straighten Angle Slider (-45°..+45°) with Tick Ruler + Auto-Inscribed Toggle */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            水平傾き補正（-45°〜+45°）
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="crop-straighten-angle-value"
              onDoubleClick={handleStraightenReset}
              title="ダブルクリックで 0.0° へリセット"
              className="min-w-[46px] cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {formatStraightenDeg(displayConfig.straightenDeg)}
            </button>
            <button
              type="button"
              disabled={controlsDisabled || Math.abs(config.straightenDeg) < 0.01}
              data-testid="crop-straighten-zero-button"
              onClick={handleStraightenReset}
              title="傾きを 0° に戻す"
              aria-label="傾き角度を 0° にリセット"
              className="flex h-4 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              0°
            </button>
          </div>
        </div>

        {/* Tick Ruler + Bipolar Range Slider */}
        <div className="space-y-0.5 pt-0.5">
          <div
            data-testid="crop-straighten-ruler"
            aria-hidden="true"
            className="flex items-end justify-between px-0.5 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
          >
            {STRAIGHTEN_RULER_TICKS.map((tick) => (
              <div key={tick} className="flex flex-col items-center gap-0.5">
                <span>{tick > 0 ? `+${tick}` : `${tick}`}</span>
                <span
                  className={`w-[1px] ${
                    tick === 0
                      ? "h-2 bg-[var(--accent-focus)]"
                      : tick % 15 === 0
                        ? "h-1.5 bg-[var(--border-default)]"
                        : "h-1 bg-[var(--border-subtle)]"
                  }`}
                />
              </div>
            ))}
          </div>

          <div className="relative flex h-4 items-center">
            <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
              <span className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] bg-[var(--text-muted)]" />
              <span
                className="absolute top-0 h-[2px] bg-[var(--accent-focus)]"
                style={{
                  left: `${angleFillLeftPct}%`,
                  width: `${angleFillWidthPct}%`,
                }}
              />
            </div>
            <input
              type="range"
              data-testid="crop-straighten-angle-slider"
              aria-label="傾き補正角度"
              min={STRAIGHTEN_MIN_DEG}
              max={STRAIGHTEN_MAX_DEG}
              step={0.1}
              value={displayConfig.straightenDeg}
              disabled={controlsDisabled}
              {...straightenBinding}
              onChange={(e) => straightenBinding?.onChange(e)}
              onDoubleClick={handleStraightenReset}
              className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        {/* Auto-Inscribed Toggle */}
        <button
          type="button"
          disabled={controlsDisabled}
          data-testid="crop-auto-inscribed-toggle"
          aria-pressed={config.autoConstrainedInscribed}
          onClick={handleToggleAutoInscribed}
          className={`flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-left text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.autoConstrainedInscribed
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <ShieldCheck className="h-3 w-3 shrink-0" />
            <span className="truncate">自動内側収め（四隅の黒余白を防ぐ）</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums">
            {config.autoConstrainedInscribed ? `ON · ${inscribedCoveragePct}%` : "OFF"}
          </span>
        </button>
      </div>

      {/* Quick Transform Buttons: 90° Rotate CCW/CW & Flip H/V */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">90°回転・反転</div>
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-rotate-ccw-button"
            onClick={() => handleRotate90("ccw")}
            title="反時計回りに 90° 回転"
            className="flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3" />
            <span>左90°</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-rotate-cw-button"
            onClick={() => handleRotate90("cw")}
            title="時計回りに 90° 回転"
            className="flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCw className="h-3 w-3" />
            <span>右90°</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-flip-h-button"
            aria-pressed={config.flipHorizontal}
            onClick={() => handleFlip("horizontal")}
            title="左右反転（ミラー）"
            className={`flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border px-1 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.flipHorizontal
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="h-3 w-3" />
            <span>左右反転</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="crop-flip-v-button"
            aria-pressed={config.flipVertical}
            onClick={() => handleFlip("vertical")}
            title="上下反転"
            className={`flex h-[26px] flex-col items-center justify-center gap-0.5 rounded-[2px] border px-1 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.flipVertical
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipVertical2 className="h-3 w-3" />
            <span>上下反転</span>
          </button>
        </div>
      </div>

      {/* Footer Actions: Apply & Reset */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={controlsDisabled || !isActive}
          data-testid="crop-apply-button"
          onClick={handleApply}
          title="現在の切り抜き・傾き補正を確定"
          className="flex h-[26px] items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Check className="h-3 w-3 shrink-0" />
          <span>切り抜きを適用</span>
        </button>
        <button
          type="button"
          disabled={disabled || isIdentity}
          data-testid="crop-reset-button"
          onClick={handleReset}
          title="切り抜き・傾き・回転・反転をすべて初期状態へ戻す"
          className="flex h-[26px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span>リセット</span>
        </button>
      </div>
    </section>
  );
}
