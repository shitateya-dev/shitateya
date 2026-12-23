import { Aperture, Eye, EyeOff, Maximize2, RotateCcw, Scan } from "lucide-react";
import { type PointerEvent, useRef } from "react";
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
  computeAutoScaleToFillFactor,
  detectActiveLensPerspectivePreset,
  hasActiveLensPerspective,
  isIdentityLensPerspectiveConfig,
  KEYSTONE_MAX,
  KEYSTONE_MIN,
  LENS_PERSPECTIVE_PRESETS,
  type LensPerspectiveConfig,
  type LensPerspectivePresetId,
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
  onChange: (value: number) => void;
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
  onChange,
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
          onDoubleClick={() => onChange(0)}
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
          onChange={(e) => onChange(Number.parseFloat(e.target.value))}
          onDoubleClick={() => onChange(0)}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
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
  const draggingCornerRef = useRef<CornerPinKey | null>(null);

  const isActive = hasActiveLensPerspective(config);
  const isIdentity = isIdentityLensPerspectiveConfig(config);
  const activePresetId = detectActiveLensPerspectivePreset(config);
  const controlsDisabled = disabled || !config.enabled;

  const autoScaleFactor = config.enabled
    ? computeAutoScaleToFillFactor(Math.max(64, canvasWidth), Math.max(64, canvasHeight), config)
    : 1;
  const autoScalePct = Math.round(autoScaleFactor * 100);

  // Preview quad shows corner pin when enabled, otherwise visualizes keystone trapezoid
  const previewQuad = config.cornerPinEnabled
    ? config.corners
    : buildKeystoneNormalizedQuad(config.verticalKeystone, config.horizontalKeystone);

  const svgWidth = 200;
  const svgHeight = 96;
  const padX = 20;
  const padY = 12;
  const innerW = svgWidth - padX * 2;
  const innerH = svgHeight - padY * 2;

  const toSvgPt = (pt: { x: number; y: number }) => ({
    x: padX + pt.x * innerW,
    y: padY + pt.y * innerH,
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
    if (presetId === "reset" && onReset) {
      onReset();
      return;
    }
    onChange(applyLensPerspectivePreset(presetId));
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetLensPerspectiveConfig());
  };

  const handleCornerPointerDown = (corner: CornerPinKey, e: PointerEvent<SVGCircleElement>) => {
    if (controlsDisabled || !config.cornerPinEnabled) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingCornerRef.current = corner;
  };

  const handleSvgPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const corner = draggingCornerRef.current;
    if (!corner || controlsDisabled || !config.cornerPinEnabled || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const localX = ((e.clientX - rect.left) / rect.width) * svgWidth;
    const localY = ((e.clientY - rect.top) / rect.height) * svgHeight;
    const normX = (localX - padX) / innerW;
    const normY = (localY - padY) / innerH;
    onChange(updateLensPerspectiveCorner(config, corner, { x: normX, y: normY }));
  };

  const handleSvgPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (!draggingCornerRef.current) return;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    draggingCornerRef.current = null;
  };

  const handleCornerInputChange = (corner: CornerPinKey, axis: "x" | "y", rawValue: string) => {
    if (controlsDisabled || !config.cornerPinEnabled) return;
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed)) return;
    onChange(updateLensPerspectiveCorner(config, corner, { [axis]: parsed }));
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
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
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
          value={config.barrelDistortion}
          min={BARREL_DISTORTION_MIN}
          max={BARREL_DISTORTION_MAX}
          disabled={controlsDisabled}
          onChange={(v) =>
            onChange({
              ...config,
              barrelDistortion: clampBarrelDistortion(v),
            })
          }
        />

        <StudioBipolarSlider
          testId="lens-vertical-keystone-slider"
          label="垂直パース（あおり補正）"
          value={config.verticalKeystone}
          min={KEYSTONE_MIN}
          max={KEYSTONE_MAX}
          disabled={controlsDisabled}
          onChange={(v) =>
            onChange({
              ...config,
              verticalKeystone: clampKeystone(v),
            })
          }
        />

        <StudioBipolarSlider
          testId="lens-horizontal-keystone-slider"
          label="水平パース（横あおり補正）"
          value={config.horizontalKeystone}
          min={KEYSTONE_MIN}
          max={KEYSTONE_MAX}
          disabled={controlsDisabled}
          onChange={(v) =>
            onChange({
              ...config,
              horizontalKeystone: clampKeystone(v),
            })
          }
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
            value={config.chromaticRedCyan}
            min={CHROMATIC_ABERRATION_MIN}
            max={CHROMATIC_ABERRATION_MAX}
            disabled={controlsDisabled}
            trackAccentClass="bg-[#e06c75]"
            onChange={(v) =>
              onChange({
                ...config,
                chromaticRedCyan: clampChromaticAberration(v),
              })
            }
          />

          <StudioBipolarSlider
            testId="lens-ca-blue-yellow-slider"
            label="色収差（青 / 黄）"
            value={config.chromaticBlueYellow}
            min={CHROMATIC_ABERRATION_MIN}
            max={CHROMATIC_ABERRATION_MAX}
            disabled={controlsDisabled}
            trackAccentClass="bg-[#61afef]"
            onChange={(v) =>
              onChange({
                ...config,
                chromaticBlueYellow: clampChromaticAberration(v),
              })
            }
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
          <div className="flex items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] py-1">
            <svg
              ref={svgRef}
              data-testid="lens-corner-pin-svg-preview"
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              width={svgWidth}
              height={svgHeight}
              role="img"
              aria-label="四隅の位置合わせプレビュー"
              onPointerMove={handleSvgPointerMove}
              onPointerUp={handleSvgPointerUp}
              onPointerLeave={handleSvgPointerUp}
              className="select-none"
            >
              {/* Reference original frame */}
              <rect
                x={padX}
                y={padY}
                width={innerW}
                height={innerH}
                fill="#1b1e24"
                stroke="rgba(255,255,255,0.2)"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
              {/* Transformed perspective quad */}
              <polygon
                data-testid="lens-corner-pin-polygon"
                points={polygonPoints}
                fill={
                  config.cornerPinEnabled ? "rgba(86, 156, 214, 0.22)" : "rgba(180, 196, 220, 0.14)"
                }
                stroke={
                  config.cornerPinEnabled
                    ? "var(--accent-focus, #569cd6)"
                    : "rgba(230, 232, 236, 0.72)"
                }
                strokeWidth="1.4"
              />
              {/* Perspective interior subdivision lines */}
              {quadGridLines.map((line) => (
                <g key={line.t} stroke="rgba(255,255,255,0.22)" strokeWidth="0.7">
                  <line x1={line.vTop.x} y1={line.vTop.y} x2={line.vBot.x} y2={line.vBot.y} />
                  <line x1={line.hLeft.x} y1={line.hLeft.y} x2={line.hRight.x} y2={line.hRight.y} />
                </g>
              ))}
              {/* Interactive corner handles */}
              {CORNER_META.map((item) => {
                const svgPt = toSvgPt(previewQuad[item.key]);
                return (
                  <g key={item.key}>
                    <circle
                      data-testid={`lens-corner-handle-${item.key}`}
                      cx={svgPt.x}
                      cy={svgPt.y}
                      r={config.cornerPinEnabled ? 4.5 : 3}
                      fill={config.cornerPinEnabled ? "#569cd6" : "#8b949e"}
                      stroke="#ffffff"
                      strokeWidth="1"
                      onPointerDown={(e) => handleCornerPointerDown(item.key, e)}
                      className={
                        config.cornerPinEnabled && !controlsDisabled
                          ? "cursor-grab active:cursor-grabbing"
                          : "cursor-default"
                      }
                    />
                    <text
                      x={svgPt.x + (item.key === "tr" || item.key === "br" ? 6 : -18)}
                      y={svgPt.y + (item.key === "bl" || item.key === "br" ? 8 : -4)}
                      fill="rgba(230,232,236,0.75)"
                      fontSize="7"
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
            className="grid grid-cols-2 gap-1 text-[10px] font-mono tabular-nums"
          >
            {CORNER_META.map((item) => {
              const pt = config.corners[item.key];
              return (
                <div
                  key={item.key}
                  title={item.title}
                  className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5"
                >
                  <span className="shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                    {item.label}
                  </span>
                  <label className="flex min-w-0 flex-1 items-center gap-0.5">
                    <span className="text-[var(--text-muted)]">横</span>
                    <input
                      type="number"
                      data-testid={`lens-corner-${item.key}-x`}
                      aria-label={`${item.label} 横位置`}
                      min={0}
                      max={1}
                      step={0.01}
                      value={pt.x}
                      disabled={controlsDisabled || !config.cornerPinEnabled}
                      onChange={(e) => handleCornerInputChange(item.key, "x", e.target.value)}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 flex-1 items-center gap-0.5">
                    <span className="text-[var(--text-muted)]">縦</span>
                    <input
                      type="number"
                      data-testid={`lens-corner-${item.key}-y`}
                      aria-label={`${item.label} 縦位置`}
                      min={0}
                      max={1}
                      step={0.01}
                      value={pt.y}
                      disabled={controlsDisabled || !config.cornerPinEnabled}
                      onChange={(e) => handleCornerInputChange(item.key, "y", e.target.value)}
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
