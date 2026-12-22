import {
  Contrast,
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Pipette,
  RotateCcw,
  Sparkles,
  Wand2,
} from "lucide-react";
import { type MouseEvent, useEffect, useMemo, useRef } from "react";
import { InspectorSlider } from "../inspector/InspectorSlider";
import {
  applyMagicWandPreset,
  applyRefinedMaskToRgbaBuffer,
  computeMagicWandMask,
  computeMaskCoverageStats,
  isMatchingMagicWandPreset,
  MAGIC_WAND_CONTRAST_MAX,
  MAGIC_WAND_CONTRAST_MIN,
  MAGIC_WAND_EXPAND_MAX,
  MAGIC_WAND_EXPAND_MIN,
  MAGIC_WAND_FEATHER_MAX,
  MAGIC_WAND_FEATHER_MIN,
  MAGIC_WAND_PRESETS,
  MAGIC_WAND_TOLERANCE_MAX,
  MAGIC_WAND_TOLERANCE_MIN,
  type MagicWandActionMode,
  type MagicWandConfig,
  type MagicWandPresetId,
  type MagicWandSampleMode,
  refineSelectionMask,
  resetMagicWandConfig,
  samplePixelHexAtNormalizedCoords,
  sanitizeMagicWandConfig,
} from "./magicWandRefineEngine";

export interface MagicWandRefinePanelProps {
  config: MagicWandConfig;
  sampleRgba?: Uint8ClampedArray;
  sampleWidth?: number;
  sampleHeight?: number;
  hasLayers?: boolean;
  disabled?: boolean;
  canvasSeedPickActive?: boolean;
  onToggleCanvasSeedPick?: () => void;
  onChange: (next: MagicWandConfig) => void;
  onReset?: () => void;
}

const FALLBACK_SAMPLE_W = 64;
const FALLBACK_SAMPLE_H = 40;

const SAMPLE_MODE_OPTIONS: readonly {
  readonly id: MagicWandSampleMode;
  readonly label: string;
}[] = [
  { id: "seed_pixel", label: "クリック隣接選択 (マジックワンド)" },
  { id: "color_range", label: "画面全体の近似色 (色域選択)" },
] as const;

const ACTION_MODE_OPTIONS: readonly {
  readonly id: MagicWandActionMode;
  readonly label: string;
}[] = [
  { id: "remove_selected_bg", label: "選んだ背景を消す" },
  { id: "keep_selected_subject", label: "選んだ被写体を残す" },
] as const;

/**
 * Generates a lightweight deterministic studio sample (white backdrop + colored
 * subject ring with an enclosed white hole) so the live checkerboard preview
 * works even before a live viewport buffer is attached.
 */
function createFallbackStudioSample(
  width: number,
  height: number,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const outerR = Math.min(width, height) * 0.38;
  const innerR = outerR * 0.42;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= outerR && dist >= innerR) {
        rgba[idx] = 216;
        rgba[idx + 1] = 68;
        rgba[idx + 2] = 64;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 250;
        rgba[idx + 1] = 250;
        rgba[idx + 2] = 252;
        rgba[idx + 3] = 255;
      }
    }
  }

  return { rgba, width, height };
}

const FALLBACK_STUDIO_SAMPLE = createFallbackStudioSample(FALLBACK_SAMPLE_W, FALLBACK_SAMPLE_H);

const CHECKERBOARD_STYLE = {
  backgroundColor: "#2b2b2f",
  backgroundImage:
    "linear-gradient(45deg, #3c3c42 25%, transparent 25%), linear-gradient(-45deg, #3c3c42 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #3c3c42 75%), linear-gradient(-45deg, transparent 75%, #3c3c42 75%)",
  backgroundSize: "12px 12px",
  backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
} as const;

/**
 * Classic Photoshop Select & Mask / Magic Wand dark studio panel.
 * Supports master enable/bypass toggle, 4 quick presets, Magic Wand (seed pixel)
 * vs Color Range mode, remove-bg vs keep-subject action mode, tolerance slider,
 * contiguous toggle, target color swatch & seed readout, Refine Edge sliders
 * (Expand/Contract, Feather, Edge Contrast, Invert Mask), live checkerboard
 * cutout preview with selected-pixel coverage % readout, and Reset.
 */
export function MagicWandRefinePanel({
  config,
  sampleRgba,
  sampleWidth,
  sampleHeight,
  hasLayers = true,
  disabled = false,
  canvasSeedPickActive = false,
  onToggleCanvasSeedPick,
  onChange,
  onReset,
}: MagicWandRefinePanelProps) {
  const safeConfig = useMemo(() => sanitizeMagicWandConfig(config), [config]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const hasCustomSample = Boolean(
    sampleRgba &&
      sampleWidth &&
      sampleHeight &&
      sampleWidth > 0 &&
      sampleHeight > 0 &&
      sampleRgba.length >= sampleWidth * sampleHeight * 4,
  );

  const previewSource = useMemo(() => {
    if (hasCustomSample && sampleRgba && sampleWidth && sampleHeight) {
      return { rgba: sampleRgba, width: sampleWidth, height: sampleHeight };
    }
    return FALLBACK_STUDIO_SAMPLE;
  }, [hasCustomSample, sampleRgba, sampleWidth, sampleHeight]);

  const previewComputation = useMemo(() => {
    const rawMask = computeMagicWandMask(
      previewSource.rgba,
      previewSource.width,
      previewSource.height,
      safeConfig,
    );
    const refinedMask = refineSelectionMask(rawMask, previewSource.width, previewSource.height, {
      expandContractPx: safeConfig.expandContractPx,
      featherPx: safeConfig.featherPx,
      edgeContrastPct: safeConfig.edgeContrastPct,
      invertMask: safeConfig.invertMask,
    });
    const outputRgba = applyRefinedMaskToRgbaBuffer(
      previewSource.rgba,
      previewSource.width,
      previewSource.height,
      safeConfig,
    );
    const coverage = computeMaskCoverageStats(refinedMask);
    const effectiveHex =
      safeConfig.sampleMode === "seed_pixel"
        ? samplePixelHexAtNormalizedCoords(
            previewSource.rgba,
            previewSource.width,
            previewSource.height,
            safeConfig.seedX,
            safeConfig.seedY,
          )
        : safeConfig.targetColorHex;

    return { outputRgba, coverage, effectiveHex };
  }, [previewSource, safeConfig]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.width = previewSource.width;
    canvas.height = previewSource.height;
    const imageData = ctx.createImageData(previewSource.width, previewSource.height);
    imageData.data.set(previewComputation.outputRgba);
    ctx.putImageData(imageData, 0, 0);
  }, [previewSource.width, previewSource.height, previewComputation.outputRgba]);

  const controlsDisabled = disabled || !safeConfig.enabled;
  const seedPickDisabled = disabled || !hasLayers;
  const effectiveSeedPickActive = hasLayers && canvasSeedPickActive;
  const seedXPct = Math.round(safeConfig.seedX * 100);
  const seedYPct = Math.round(safeConfig.seedY * 100);

  const updateConfig = (patch: Partial<MagicWandConfig>) => {
    if (disabled) return;
    onChange(sanitizeMagicWandConfig({ ...safeConfig, ...patch }));
  };

  const handleToggleMaster = () => {
    if (disabled) return;
    updateConfig({ enabled: !safeConfig.enabled });
  };

  const handleSelectPreset = (presetId: MagicWandPresetId) => {
    if (disabled) return;
    onChange(applyMagicWandPreset(presetId, safeConfig));
  };

  const handleSampleModeChange = (mode: MagicWandSampleMode) => {
    if (controlsDisabled) return;
    updateConfig({
      sampleMode: mode,
      contiguous: mode === "seed_pixel",
    });
  };

  const handleActionModeChange = (mode: MagicWandActionMode) => {
    if (controlsDisabled) return;
    updateConfig({ actionMode: mode });
  };

  const handlePreviewClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nextSeedX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const nextSeedY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const sampledHex = samplePixelHexAtNormalizedCoords(
      previewSource.rgba,
      previewSource.width,
      previewSource.height,
      nextSeedX,
      nextSeedY,
    );
    updateConfig({
      enabled: true,
      seedX: Number(nextSeedX.toFixed(3)),
      seedY: Number(nextSeedY.toFixed(3)),
      targetColorHex: sampledHex,
    });
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetMagicWandConfig());
  };

  return (
    <section
      data-testid="magic-wand-refine-panel"
      aria-label="自動選択・境界調整"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Compact Action Bar: Status + Enable/Bypass + Reset */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Wand2
            aria-hidden="true"
            className={`h-3.5 w-3.5 shrink-0 ${
              safeConfig.enabled ? "text-[var(--accent-focus)]" : "text-[var(--text-muted)]"
            }`}
          />
          <span className="truncate text-[11px] font-semibold leading-tight">選択とマスク</span>
          <span
            data-testid="magic-wand-status-badge"
            className={`shrink-0 rounded-[2px] px-1 py-0 text-[9px] font-medium ${
              safeConfig.enabled
                ? "bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {safeConfig.enabled ? "適用中" : "バイパス"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="magic-wand-master-toggle"
            aria-pressed={safeConfig.enabled}
            aria-label="自動選択マスク有効切替"
            onClick={handleToggleMaster}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
              safeConfig.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--status-warn)] bg-[rgba(217,164,65,0.14)] text-[var(--status-warn)]"
            }`}
          >
            {safeConfig.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{safeConfig.enabled ? "有効" : "無効"}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="magic-wand-reset-button"
            onClick={handleReset}
            title="自動選択・境界設定をリセット"
            aria-label="自動選択・境界設定をリセット"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!safeConfig.enabled && (
        <div
          data-testid="magic-wand-bypass-banner"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
        >
          写真をクリックするかプリセットを選ぶと切り抜きが有効になります。
        </div>
      )}

      {/* Live Checkerboard Cutout Preview + Coverage Readout */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">切り抜きプレビュー</span>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums">
            <span
              data-testid="magic-wand-coverage-readout"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0.5 text-[var(--text-primary)]"
            >
              選択率 {previewComputation.coverage.coveragePct.toFixed(1)}%
            </span>
            {previewComputation.coverage.partialPixels > 0 && (
              <span
                data-testid="magic-wand-partial-readout"
                className="text-[9px] text-[var(--text-muted)]"
              >
                半透明 {previewComputation.coverage.partialPixels}px
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="magic-wand-preview-stage"
          data-preview-source={hasCustomSample ? "live-photo" : "placeholder"}
          aria-label="プレビューをクリックして選択基準点を指定"
          title="クリックで基準点（シード座標）と基準色を取得"
          onClick={handlePreviewClick}
          style={CHECKERBOARD_STYLE}
          className="relative block h-[76px] w-full cursor-crosshair overflow-hidden rounded-[2px] border border-[var(--border-default)] p-0 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <canvas
            ref={canvasRef}
            width={previewSource.width}
            height={previewSource.height}
            data-testid="magic-wand-preview-canvas"
            className="h-full w-full object-contain"
          />
          <span
            aria-hidden="true"
            data-testid="magic-wand-seed-marker"
            style={{
              left: `${safeConfig.seedX * 100}%`,
              top: `${safeConfig.seedY * 100}%`,
            }}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-[var(--accent-focus)] p-[3px] shadow-[0_0_0_1px_rgba(0,0,0,0.7)]"
          />
        </button>

        <div className="flex items-center justify-between text-[9px] text-[var(--text-muted)]">
          <span data-testid="magic-wand-preview-source-label">
            {hasCustomSample ? "実画像連動" : "画像未読込（見本）"} ({previewSource.width}×
            {previewSource.height})
          </span>
          <span>クリックで基準点変更</span>
        </div>

        {onToggleCanvasSeedPick && (
          <button
            type="button"
            disabled={seedPickDisabled}
            data-testid="magic-wand-canvas-seed-pick-toggle"
            aria-pressed={effectiveSeedPickActive}
            title={
              hasLayers
                ? "キャンバスをクリックして色・開始点を指定"
                : "写真を読み込むと画面クリックで基準点を指定できます"
            }
            onClick={() => {
              if (!seedPickDisabled) {
                onToggleCanvasSeedPick();
              }
            }}
            className={`mt-1 flex min-h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              effectiveSeedPickActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Crosshair className="h-3 w-3 shrink-0" />
            <span>写真クリックで基準点を指定</span>
            {effectiveSeedPickActive && (
              <span
                data-testid="magic-wand-canvas-seed-pick-active-badge"
                className="shrink-0 rounded-[2px] bg-[var(--accent-focus)] px-1 py-0 text-[9px] font-semibold text-[var(--accent-on-solid)]"
              >
                指定中
              </span>
            )}
          </button>
        )}
      </div>

      {/* Quick Presets */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
          <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>クイックプリセット</span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {MAGIC_WAND_PRESETS.map((preset) => {
            const active = isMatchingMagicWandPreset(safeConfig, preset.id);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`magic-wand-preset-${preset.id}`}
                data-magic-wand-preset={preset.id}
                aria-pressed={active}
                title={preset.description}
                onClick={() => handleSelectPreset(preset.id)}
                className={`rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium leading-tight transition-colors disabled:opacity-45 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <div>{preset.label}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Core Controls: Color / Seed / Tolerance / Contiguous */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <label className="flex items-center gap-1 text-[var(--text-secondary)]">
            <Pipette className="h-3 w-3 shrink-0" />
            <input
              type="color"
              data-testid="magic-wand-color-input"
              aria-label="基準色"
              disabled={controlsDisabled}
              value={previewComputation.effectiveHex}
              onChange={(e) =>
                updateConfig({
                  targetColorHex: e.target.value,
                  sampleMode: "color_range",
                })
              }
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0 disabled:opacity-45"
            />
            <span
              data-testid="magic-wand-color-hex"
              className="font-mono text-[10px] uppercase text-[var(--text-primary)] tabular-nums"
            >
              {previewComputation.effectiveHex}
            </span>
          </label>
          <span
            data-testid="magic-wand-seed-readout"
            className="font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            X: {seedXPct}% / Y: {seedYPct}%
          </span>
        </div>

        <InspectorSlider
          label="許容値 (トレランス)"
          value={safeConfig.tolerance}
          min={MAGIC_WAND_TOLERANCE_MIN}
          max={MAGIC_WAND_TOLERANCE_MAX}
          step={1}
          defaultValue={32}
          precision={0}
          disabled={controlsDisabled}
          onChange={(tolerance) => updateConfig({ tolerance })}
        />

        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span>隣接するピクセルのみ選択</span>
          <input
            type="checkbox"
            data-testid="magic-wand-contiguous-checkbox"
            aria-label="隣接するピクセルのみ選択"
            disabled={controlsDisabled}
            checked={safeConfig.contiguous}
            onChange={(e) => updateConfig({ contiguous: e.target.checked })}
            className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:opacity-45"
          />
        </label>
      </div>

      {/* Collapsible Advanced Mode & Refine Edge Section */}
      <details
        data-testid="magic-wand-advanced-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <Contrast className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>選択方式・境界の詳細調整</span>
          </span>
          <span className="text-[9px] text-[var(--text-muted)]">開閉</span>
        </summary>

        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          {/* Sample Mode */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">選択モード</div>
            <div className="grid grid-cols-1 gap-1">
              {SAMPLE_MODE_OPTIONS.map((option) => {
                const selected = safeConfig.sampleMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={controlsDisabled}
                    data-testid={`magic-wand-sample-mode-${option.id}`}
                    aria-pressed={selected}
                    onClick={() => handleSampleModeChange(option.id)}
                    className={`h-[22px] rounded-[2px] border px-2 text-left text-[10px] font-medium transition-colors disabled:opacity-45 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Action Mode */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              マスク適用動作
            </div>
            <div className="grid grid-cols-2 gap-1">
              {ACTION_MODE_OPTIONS.map((option) => {
                const selected = safeConfig.actionMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={controlsDisabled}
                    data-testid={`magic-wand-action-mode-${option.id}`}
                    aria-pressed={selected}
                    onClick={() => handleActionModeChange(option.id)}
                    className={`h-[22px] rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <InspectorSlider
            label="拡張 / 収縮"
            value={safeConfig.expandContractPx}
            min={MAGIC_WAND_EXPAND_MIN}
            max={MAGIC_WAND_EXPAND_MAX}
            step={1}
            defaultValue={0}
            unit="px"
            bipolar={true}
            precision={0}
            disabled={controlsDisabled}
            onChange={(expandContractPx) => updateConfig({ expandContractPx })}
          />

          <InspectorSlider
            label="ぼかし (フェザー)"
            value={safeConfig.featherPx}
            min={MAGIC_WAND_FEATHER_MIN}
            max={MAGIC_WAND_FEATHER_MAX}
            step={0.5}
            defaultValue={0}
            unit="px"
            precision={1}
            disabled={controlsDisabled}
            onChange={(featherPx) => updateConfig({ featherPx })}
          />

          <InspectorSlider
            label="エッジコントラスト"
            value={safeConfig.edgeContrastPct}
            min={MAGIC_WAND_CONTRAST_MIN}
            max={MAGIC_WAND_CONTRAST_MAX}
            step={1}
            defaultValue={0}
            unit="%"
            precision={0}
            disabled={controlsDisabled}
            onChange={(edgeContrastPct) => updateConfig({ edgeContrastPct })}
          />

          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="magic-wand-invert-toggle"
            aria-pressed={safeConfig.invertMask}
            onClick={() => updateConfig({ invertMask: !safeConfig.invertMask })}
            className={`flex h-[22px] w-full items-center justify-center gap-1.5 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:opacity-45 ${
              safeConfig.invertMask
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="h-3 w-3" />
            <span>{safeConfig.invertMask ? "選択範囲を反転中" : "選択範囲を反転"}</span>
          </button>
        </div>
      </details>
    </section>
  );
}
