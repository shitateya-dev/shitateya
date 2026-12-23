import { EyeOff, Grid2x2, X } from "lucide-react";
import { useEffect, useId, useMemo } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { monitorSafeZoneActions, useMonitorSafeZoneState } from "./monitorSafeZoneStore";
import {
  ASPECT_MASK_OPTIONS,
  type AspectMaskId,
  type BroadcastSafeGeometry,
  type CompositionGuideGeometry,
  checkSafeZoneOverlap,
  clampAspectMaskOpacity,
  clampSafeZoneOpacity,
  computeAspectMaskRects,
  computeSafeZoneOverlayGeometry,
  DEFAULT_SAFE_ZONE_OPACITY,
  type GuideRect,
  MAX_SAFE_ZONE_OPACITY,
  MIN_SAFE_ZONE_OPACITY,
  SAFE_ZONE_GUIDE_OPTIONS,
  type SafeZoneGuideModeId,
  type SnsSafeZoneGeometry,
} from "./safeZoneGuides";

export interface SafeZoneInspectRect {
  readonly id: string;
  readonly label?: string;
  readonly rect: GuideRect;
}

export interface SafeZoneToolbarProps {
  readonly activeGuides: readonly SafeZoneGuideModeId[];
  readonly opacity: number;
  readonly onToggleGuide: (guideId: SafeZoneGuideModeId) => void;
  readonly onOpacityChange: (opacity: number) => void;
  readonly onClearAll?: () => void;
  readonly className?: string;
}

export interface SafeZoneOverlayProps {
  readonly width: number;
  readonly height: number;
  readonly activeGuides: readonly SafeZoneGuideModeId[];
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly showLabels?: boolean;
  readonly inspectRects?: readonly SafeZoneInspectRect[];
  readonly showToolbar?: boolean;
  readonly onToggleGuide?: (guideId: SafeZoneGuideModeId) => void;
  readonly onOpacityChange?: (opacity: number) => void;
  readonly onClearAll?: () => void;
  readonly className?: string;
}

function CompositionGuideSvgLayer({
  guide,
  baseStroke,
  fontSize,
  showLabels,
}: {
  readonly guide: CompositionGuideGeometry;
  readonly baseStroke: number;
  readonly fontSize: number;
  readonly showLabels: boolean;
}) {
  const isGolden = guide.id === "golden_ratio";
  const isCrosshair = guide.id === "center_crosshair";
  const strokeColor = isGolden ? "#f0c451" : isCrosshair ? "#5cc8ff" : "rgba(255, 255, 255, 0.88)";
  const pointRadius = baseStroke * 3.2;
  const reticleRadius = Math.min(guide.width, guide.height) * 0.022;

  return (
    <g data-testid={`safe-zone-layer-${guide.id}`} data-guide-mode={guide.id}>
      {guide.lines.map((line) => {
        const isDiagonal = line.kind === "diagonal";
        const dashArray = isDiagonal ? `${baseStroke * 5} ${baseStroke * 5}` : undefined;
        const lineOpacity = isDiagonal ? 0.55 : 0.92;
        return (
          <g key={line.id}>
            <line
              x1={line.x1}
              y1={line.y1}
              x2={line.x2}
              y2={line.y2}
              stroke="rgba(12, 13, 16, 0.65)"
              strokeWidth={baseStroke * 2.2}
              strokeDasharray={dashArray}
              strokeOpacity={lineOpacity * 0.7}
              vectorEffect="non-scaling-stroke"
            />
            <line
              x1={line.x1}
              y1={line.y1}
              x2={line.x2}
              y2={line.y2}
              stroke={strokeColor}
              strokeWidth={baseStroke}
              strokeDasharray={dashArray}
              strokeOpacity={lineOpacity}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}

      {guide.points.map((pt) =>
        isCrosshair ? (
          <circle
            key={pt.id}
            cx={pt.x}
            cy={pt.y}
            r={reticleRadius}
            fill="none"
            stroke={strokeColor}
            strokeWidth={baseStroke * 1.1}
            vectorEffect="non-scaling-stroke"
          />
        ) : (
          <circle
            key={pt.id}
            cx={pt.x}
            cy={pt.y}
            r={pointRadius}
            fill={strokeColor}
            fillOpacity={0.9}
            stroke="rgba(12, 13, 16, 0.85)"
            strokeWidth={baseStroke * 0.9}
            vectorEffect="non-scaling-stroke"
          />
        ),
      )}

      {showLabels && isGolden && guide.points.length > 0 && (
        <text
          data-testid="safe-zone-label-golden"
          x={guide.points[0].x + fontSize * 0.45}
          y={guide.points[0].y - fontSize * 0.35}
          fill="#f0c451"
          stroke="rgba(12, 13, 16, 0.92)"
          strokeWidth={fontSize * 0.2}
          strokeLinejoin="round"
          paintOrder="stroke"
          fontSize={fontSize}
          fontWeight={600}
          fontFamily='"JetBrains Mono", "SFMono-Regular", ui-monospace, monospace'
        >
          φ 1:1.618
        </text>
      )}
    </g>
  );
}

function BroadcastSafeSvgLayer({
  broadcastSafe,
  baseStroke,
  fontSize,
  showLabels,
}: {
  readonly broadcastSafe: BroadcastSafeGeometry;
  readonly baseStroke: number;
  readonly fontSize: number;
  readonly showLabels: boolean;
}) {
  const dash = `${baseStroke * 6} ${baseStroke * 4}`;
  const { actionSafe, titleSafe } = broadcastSafe;

  return (
    <g data-testid="safe-zone-layer-broadcast_safe" data-guide-mode="broadcast_safe">
      {/* アクション安全域 90% */}
      <rect
        data-testid="broadcast-action-safe-rect"
        x={actionSafe.rect.x}
        y={actionSafe.rect.y}
        width={actionSafe.rect.width}
        height={actionSafe.rect.height}
        fill="none"
        stroke="rgba(12, 13, 16, 0.65)"
        strokeWidth={baseStroke * 2.4}
        strokeDasharray={dash}
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x={actionSafe.rect.x}
        y={actionSafe.rect.y}
        width={actionSafe.rect.width}
        height={actionSafe.rect.height}
        fill="none"
        stroke="#4b8df8"
        strokeWidth={baseStroke * 1.2}
        strokeDasharray={dash}
        vectorEffect="non-scaling-stroke"
      />

      {/* タイトル安全域 80% */}
      <rect
        data-testid="broadcast-title-safe-rect"
        x={titleSafe.rect.x}
        y={titleSafe.rect.y}
        width={titleSafe.rect.width}
        height={titleSafe.rect.height}
        fill="none"
        stroke="rgba(12, 13, 16, 0.65)"
        strokeWidth={baseStroke * 2.4}
        strokeDasharray={dash}
        vectorEffect="non-scaling-stroke"
      />
      <rect
        x={titleSafe.rect.x}
        y={titleSafe.rect.y}
        width={titleSafe.rect.width}
        height={titleSafe.rect.height}
        fill="none"
        stroke="#d9a441"
        strokeWidth={baseStroke * 1.2}
        strokeDasharray={dash}
        vectorEffect="non-scaling-stroke"
      />

      {showLabels && (
        <>
          <text
            data-testid="safe-zone-label-action"
            x={actionSafe.rect.x + fontSize * 0.55}
            y={actionSafe.rect.y + fontSize * 1.1}
            textAnchor="start"
            fill="#8cb8ff"
            stroke="rgba(12, 13, 16, 0.92)"
            strokeWidth={fontSize * 0.22}
            strokeLinejoin="round"
            paintOrder="stroke"
            fontSize={fontSize}
            fontWeight={600}
            fontFamily='"JetBrains Mono", "SFMono-Regular", ui-monospace, monospace'
          >
            ACTION 90%
          </text>
          <text
            data-testid="safe-zone-label-title"
            x={titleSafe.rect.x + fontSize * 0.55}
            y={titleSafe.rect.y + fontSize * 1.02}
            textAnchor="start"
            fill="#f0c451"
            stroke="rgba(12, 13, 16, 0.92)"
            strokeWidth={fontSize * 0.22}
            strokeLinejoin="round"
            paintOrder="stroke"
            fontSize={fontSize}
            fontWeight={600}
            fontFamily='"JetBrains Mono", "SFMono-Regular", ui-monospace, monospace'
          >
            TITLE 80%
          </text>
        </>
      )}
    </g>
  );
}

function SnsSafeZoneSvgLayer({
  zone,
  zoneIndex,
  patternId,
  baseStroke,
  fontSize,
  showLabels,
}: {
  readonly zone: SnsSafeZoneGeometry;
  readonly zoneIndex: number;
  readonly patternId: string;
  readonly baseStroke: number;
  readonly fontSize: number;
  readonly showLabels: boolean;
}) {
  const dash = `${baseStroke * 5} ${baseStroke * 4}`;
  // Place SNS safe-zone label cleanly at the top-right corner of safeRect so it never
  // collides with left-aligned Broadcast Safe labels (ACTION 90% / TITLE 80%).
  const safeLabelX = zone.safeRect.x + zone.safeRect.width - fontSize * 0.6;
  const safeLabelY = zone.safeRect.y + fontSize * 1.15 + zoneIndex * fontSize * 1.45;

  return (
    <g
      data-testid={`safe-zone-layer-${zone.preset}`}
      data-guide-mode={zone.preset}
      data-sns-preset={zone.preset}
    >
      {/* UI 被り禁止ゾーン（危険領域） */}
      {zone.dangerZones.map((dz) => {
        const showZoneLabel =
          showLabels && dz.rect.width >= fontSize * 5 && dz.rect.height >= fontSize * 2.1;
        const zoneFontSize =
          dz.region === "corner"
            ? Math.min(
                fontSize,
                Math.max(10, Math.floor(dz.rect.width / Math.max(12, dz.label.length * 0.98))),
              )
            : fontSize;
        // Keep top danger-zone notice in the upper lane strictly above the 90% Action Safe
        // dashed line (5% frame height) so text never sits on top of the broadcast guide line.
        const dangerLabelY =
          dz.region === "top"
            ? dz.rect.y + Math.min(dz.rect.height * 0.3, zoneFontSize * 1.15)
            : dz.rect.y + dz.rect.height / 2 + zoneFontSize * 0.35;

        return (
          <g key={dz.id} data-danger-zone-id={dz.id} data-danger-region={dz.region}>
            <rect
              x={dz.rect.x}
              y={dz.rect.y}
              width={dz.rect.width}
              height={dz.rect.height}
              fill={`url(#${patternId})`}
              stroke="#e05a5a"
              strokeOpacity={0.78}
              strokeWidth={baseStroke * 1.1}
              strokeDasharray={dash}
              vectorEffect="non-scaling-stroke"
            />
            {showZoneLabel && (
              <text
                data-testid={`safe-zone-danger-label-${dz.id}`}
                x={dz.rect.x + dz.rect.width / 2}
                y={dangerLabelY}
                textAnchor="middle"
                fill="#ffd3d3"
                stroke="rgba(12, 13, 16, 0.92)"
                strokeWidth={zoneFontSize * 0.22}
                strokeLinejoin="round"
                paintOrder="stroke"
                fontSize={zoneFontSize}
                fontWeight={600}
                fontFamily='"Inter", "Noto Sans JP", system-ui, sans-serif'
              >
                {dz.label}
              </text>
            )}
          </g>
        );
      })}

      {/* 安全中央領域 safeRect */}
      <rect
        data-testid={`sns-safe-rect-${zone.preset}`}
        x={zone.safeRect.x}
        y={zone.safeRect.y}
        width={zone.safeRect.width}
        height={zone.safeRect.height}
        fill="none"
        stroke="#3fb97a"
        strokeOpacity={0.85}
        strokeWidth={baseStroke * 1.3}
        strokeDasharray={dash}
        vectorEffect="non-scaling-stroke"
      />
      {showLabels && (
        <text
          data-testid={`safe-zone-label-sns-${zone.preset}`}
          x={safeLabelX}
          y={safeLabelY}
          textAnchor="end"
          fill="#6de0a3"
          stroke="rgba(12, 13, 16, 0.92)"
          strokeWidth={fontSize * 0.22}
          strokeLinejoin="round"
          paintOrder="stroke"
          fontSize={fontSize}
          fontWeight={600}
          fontFamily='"Inter", "Noto Sans JP", system-ui, sans-serif'
        >
          {zone.shortLabel} 安全域 ({zone.targetAspectLabel})
        </text>
      )}
    </g>
  );
}

/**
 * モニター・写真ビューアの上部バーやオーバーレイヘッダーに差し込めるコンパクト切替ツールバー。
 * 三分割 / 黄金比 / 中央 / 安全域 / TikTok / Reels / Shorts / YouTube と不透明度調整を提供する。
 */
export function SafeZoneToolbar({
  activeGuides,
  opacity,
  onToggleGuide,
  onOpacityChange,
  onClearAll,
  className = "",
}: SafeZoneToolbarProps) {
  const safeZoneStore = useMonitorSafeZoneState();
  const maskOpacityDrafts = useStudioRangeSliderDrafts();
  const guideOpacityDrafts = useStudioRangeSliderDrafts();
  const safeOpacity = clampSafeZoneOpacity(opacity);
  const activeSet = new Set(activeGuides);
  const activeMask = safeZoneStore.aspectMask;
  const maskOpacityPct = Math.round(clampAspectMaskOpacity(safeZoneStore.aspectMaskOpacity) * 100);
  const displayMaskOpacityPct = maskOpacityDrafts.getValue("aspectMaskOpacity", maskOpacityPct);
  const displaySafeOpacity = guideOpacityDrafts.getValue("safeOpacity", safeOpacity);
  const opacityPercent = Math.round(clampSafeZoneOpacity(displaySafeOpacity) * 100);

  useEffect(() => {
    if (activeMask === "none") {
      maskOpacityDrafts.cancelActive(undefined, true);
    }
  }, [activeMask, maskOpacityDrafts]);

  useEffect(() => {
    if (activeGuides.length === 0) {
      guideOpacityDrafts.cancelActive(undefined, true);
    }
  }, [activeGuides.length, guideOpacityDrafts]);

  return (
    <div
      role="toolbar"
      aria-label="構図ガイド・安全域切替"
      data-testid="safe-zone-toolbar"
      className={`pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-1.5 py-1 text-[10px] text-[var(--text-secondary)] shadow-sm backdrop-blur-xs ${className}`}
    >
      <span className="inline-flex items-center gap-1 pr-0.5 text-[10px] font-medium text-[var(--text-primary)]">
        <Grid2x2 className="h-3 w-3 text-[var(--accent-focus)]" />
        <span className="hidden sm:inline">ガイド</span>
      </span>

      <div className="flex flex-wrap items-center gap-0.5">
        {SAFE_ZONE_GUIDE_OPTIONS.map((option) => {
          const active = activeSet.has(option.id);
          const activeClass =
            option.category === "sns"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : option.category === "broadcast"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--accent-focus)]/70 bg-[var(--accent-tint)] text-[var(--text-primary)]";

          return (
            <button
              key={option.id}
              type="button"
              data-testid={`safe-zone-toggle-${option.id}`}
              data-guide-id={option.id}
              data-guide-category={option.category}
              aria-pressed={active}
              title={option.description}
              onClick={() => onToggleGuide(option.id)}
              className={`min-h-[22px] rounded-[2px] border px-1.5 text-[10px] leading-none transition-colors sm:h-[20px] sm:min-h-0 ${
                active
                  ? `${activeClass} font-semibold`
                  : "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {option.shortLabel}
            </button>
          );
        })}
      </div>

      <span
        className="mx-0.5 hidden h-3.5 w-[1px] bg-[var(--border-default)] sm:inline-block"
        aria-hidden="true"
      />

      <div
        className="flex min-w-0 max-w-full flex-wrap items-center gap-1"
        data-testid="safe-zone-aspect-mask-controls"
      >
        <label className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1">
          <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
            比率マスク
          </span>
          <select
            aria-label="アスペクト比マスク"
            data-testid="safe-zone-aspect-mask-select"
            value={activeMask}
            onChange={(e) => {
              const candidate = e.target.value;
              if (ASPECT_MASK_OPTIONS.some((opt) => opt.id === candidate)) {
                monitorSafeZoneActions.setAspectMask(candidate as AspectMaskId);
              }
            }}
            className="h-[22px] min-w-0 max-w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] sm:h-[20px]"
          >
            {ASPECT_MASK_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {activeMask !== "none" && (
          <label className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1">
            <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)] tabular-nums">
              遮蔽 {Math.round(displayMaskOpacityPct)}%
            </span>
            <input
              type="range"
              min={20}
              max={100}
              step={5}
              aria-label="アスペクト比マスク不透明度"
              data-testid="safe-zone-aspect-mask-opacity"
              value={displayMaskOpacityPct}
              {...maskOpacityDrafts.bindRange(
                "aspectMaskOpacity",
                maskOpacityPct,
                undefined,
                (nextPct) => {
                  if (!Number.isFinite(nextPct)) return;
                  monitorSafeZoneActions.setAspectMaskOpacity(
                    clampAspectMaskOpacity(nextPct / 100),
                  );
                },
              )}
              className="st-range w-12 max-w-full"
            />
          </label>
        )}
      </div>

      <span
        className="mx-0.5 hidden h-3.5 w-[1px] bg-[var(--border-default)] sm:inline-block"
        aria-hidden="true"
      />

      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
        <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
          不透明度
        </span>
        <input
          type="range"
          aria-label="ガイド不透明度"
          data-testid="safe-zone-opacity-slider"
          min={MIN_SAFE_ZONE_OPACITY}
          max={MAX_SAFE_ZONE_OPACITY}
          step={0.05}
          value={displaySafeOpacity}
          {...guideOpacityDrafts.bindRange("safeOpacity", safeOpacity, undefined, (next) => {
            if (!Number.isFinite(next)) return;
            onOpacityChange(clampSafeZoneOpacity(next));
          })}
          className="st-range w-14 max-w-full"
        />
        <span
          data-testid="safe-zone-opacity-value"
          className="min-w-[30px] shrink-0 whitespace-nowrap text-right font-timecode text-[10px] text-[var(--text-primary)] tabular-nums"
        >
          {opacityPercent}%
        </span>
      </div>

      {onClearAll && activeGuides.length > 0 && (
        <button
          type="button"
          data-testid="safe-zone-clear-all"
          aria-label="ガイドをすべて非表示"
          title="すべての構図・安全域ガイドをオフにする"
          onClick={onClearAll}
          className="ml-0.5 inline-flex min-h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:h-[20px] sm:min-h-0 sm:px-1"
        >
          <X className="h-2.5 w-2.5" />
          <span className="hidden md:inline">解除</span>
        </button>
      )}
    </div>
  );
}

/**
 * 映像・写真プレビュー上に重ねる非破壊 `pointer-events-none` SVG オーバーレイ。
 * プレビュー表示専用であり、書き出し結果には一切焼き込まれない。
 */
export function SafeZoneOverlay({
  width,
  height,
  activeGuides,
  opacity = DEFAULT_SAFE_ZONE_OPACITY,
  visible = true,
  showLabels = true,
  inspectRects = [],
  showToolbar = false,
  onToggleGuide,
  onOpacityChange,
  onClearAll,
  className = "",
}: SafeZoneOverlayProps) {
  const reactId = useId();
  const safeOpacity = clampSafeZoneOpacity(opacity);
  const geometry = computeSafeZoneOverlayGeometry(width, height, activeGuides);
  const patternId = `safe-zone-hatch-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const minDim = Math.min(geometry.width, geometry.height);
  const baseStroke = Math.max(1, minDim * 0.0014);
  const fontSize = Math.max(12, Math.round(minDim * 0.022));
  const hatchSize = Math.max(10, Math.round(minDim * 0.016));

  const activeSnsPresets = geometry.snsZones.map((zone) => zone.preset);
  const overlapInspections = inspectRects.map((item) => {
    const warnings = activeSnsPresets
      .map((preset) => checkSafeZoneOverlap(item.rect, preset, geometry.width, geometry.height))
      .filter((result) => !result.isSafe);
    return {
      item,
      hasWarning: warnings.length > 0,
      warnings,
    };
  });

  const safeZoneStore = useMonitorSafeZoneState();
  const aspectMaskGeometry = useMemo(
    () => computeAspectMaskRects(safeZoneStore.aspectMask, geometry.width, geometry.height),
    [safeZoneStore.aspectMask, geometry.width, geometry.height],
  );
  const aspectMaskOpacity = clampAspectMaskOpacity(safeZoneStore.aspectMaskOpacity);
  const hasSvgContent = visible && (activeGuides.length > 0 || aspectMaskGeometry.bars.length > 0);

  return (
    <div
      data-testid="safe-zone-overlay"
      data-visible={visible ? "true" : "false"}
      data-active-guides={activeGuides.join(",")}
      data-frame-size={`${geometry.width}x${geometry.height}`}
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${className}`}
    >
      {hasSvgContent && (
        <svg
          role="img"
          aria-label="構図ガイド・放送安全域・SNS UI 被り禁止領域オーバーレイ"
          data-testid="safe-zone-overlay-svg"
          viewBox={`0 0 ${geometry.width} ${geometry.height}`}
          preserveAspectRatio="xMidYMid meet"
          className="pointer-events-none block h-full w-full"
          style={{ opacity: safeOpacity }}
        >
          <title>構図ガイド・放送安全域・SNS UI 被り禁止領域オーバーレイ</title>
          <defs>
            <pattern
              id={patternId}
              width={hatchSize}
              height={hatchSize}
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width={hatchSize} height={hatchSize} fill="rgba(224, 90, 90, 0.22)" />
              <line
                x1={0}
                y1={0}
                x2={0}
                y2={hatchSize}
                stroke="rgba(224, 90, 90, 0.45)"
                strokeWidth={Math.max(1.5, hatchSize * 0.14)}
              />
            </pattern>
          </defs>

          {aspectMaskGeometry.bars.length > 0 && (
            <g
              data-testid="safe-zone-aspect-mask-layer"
              data-aspect-mask={aspectMaskGeometry.maskId}
            >
              {aspectMaskGeometry.bars.map((bar) => (
                <rect
                  key={`${bar.x}-${bar.y}-${bar.width}-${bar.height}`}
                  x={bar.x}
                  y={bar.y}
                  width={bar.width}
                  height={bar.height}
                  fill={`rgba(0, 0, 0, ${aspectMaskOpacity})`}
                />
              ))}
              <rect
                x={aspectMaskGeometry.activeArea.x}
                y={aspectMaskGeometry.activeArea.y}
                width={aspectMaskGeometry.activeArea.width}
                height={aspectMaskGeometry.activeArea.height}
                fill="none"
                stroke="rgba(12, 13, 16, 0.65)"
                strokeWidth={baseStroke * 2.2}
                vectorEffect="non-scaling-stroke"
              />
              <rect
                x={aspectMaskGeometry.activeArea.x}
                y={aspectMaskGeometry.activeArea.y}
                width={aspectMaskGeometry.activeArea.width}
                height={aspectMaskGeometry.activeArea.height}
                fill="none"
                stroke="rgba(255, 255, 255, 0.7)"
                strokeWidth={baseStroke}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}

          {geometry.snsZones.map((zone, zoneIndex) => (
            <SnsSafeZoneSvgLayer
              key={zone.preset}
              zone={zone}
              zoneIndex={zoneIndex}
              patternId={patternId}
              baseStroke={baseStroke}
              fontSize={fontSize}
              showLabels={showLabels}
            />
          ))}

          {geometry.broadcastSafe && (
            <BroadcastSafeSvgLayer
              broadcastSafe={geometry.broadcastSafe}
              baseStroke={baseStroke}
              fontSize={fontSize}
              showLabels={showLabels}
            />
          )}

          {geometry.compositionGuides.map((guide) => (
            <CompositionGuideSvgLayer
              key={guide.id}
              guide={guide}
              baseStroke={baseStroke}
              fontSize={fontSize}
              showLabels={showLabels}
            />
          ))}

          {overlapInspections.map(({ item, hasWarning }) => (
            <g
              key={item.id}
              data-testid={`safe-zone-inspect-${item.id}`}
              data-overlap-warning={hasWarning ? "true" : "false"}
            >
              <rect
                x={item.rect.x}
                y={item.rect.y}
                width={item.rect.width}
                height={item.rect.height}
                fill={hasWarning ? "rgba(224, 90, 90, 0.18)" : "rgba(63, 185, 122, 0.1)"}
                stroke={hasWarning ? "#ff6b6b" : "#3fb97a"}
                strokeWidth={baseStroke * 1.8}
                vectorEffect="non-scaling-stroke"
              />
              {showLabels && item.label && (
                <text
                  x={item.rect.x + fontSize * 0.4}
                  y={Math.max(fontSize * 1.2, item.rect.y - fontSize * 0.35)}
                  fill={hasWarning ? "#ff9b9b" : "#6de0a3"}
                  fontSize={fontSize}
                  fontWeight={700}
                  fontFamily='"Inter", "Noto Sans JP", system-ui, sans-serif'
                >
                  {hasWarning ? `⚠ UI被り警告: ${item.label}` : `安全: ${item.label}`}
                </text>
              )}
            </g>
          ))}
        </svg>
      )}

      {showToolbar && onToggleGuide && onOpacityChange && (
        <div className="pointer-events-none absolute inset-x-2 top-2 flex justify-end">
          {visible ? (
            <SafeZoneToolbar
              activeGuides={activeGuides}
              opacity={safeOpacity}
              onToggleGuide={onToggleGuide}
              onOpacityChange={onOpacityChange}
              onClearAll={onClearAll}
            />
          ) : (
            <span
              data-testid="safe-zone-hidden-pill"
              className="pointer-events-none inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]/90 px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
            >
              <EyeOff className="h-3 w-3" />
              ガイド非表示
            </span>
          )}
        </div>
      )}
    </div>
  );
}
