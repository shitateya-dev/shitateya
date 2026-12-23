import { Check, Layers, RotateCcw, Sparkles, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { DEFAULT_SUBTITLE_STYLE } from "../../app/studioTypes";
import type { SubtitleCueDto, SubtitleStyleDto } from "../../generated/bindings";
import {
  buildSubtitleOutlineShadow,
  evaluateKaraokeCueState,
  hexColorToRgba,
  isKaraokeSubtitleConfigActive,
  KARAOKE_MODE_OPTIONS,
  KARAOKE_STYLE_PRESETS,
  type KaraokeMode,
  type KaraokePresetId,
  type KaraokeSubtitleConfig,
  type SubtitleBroadcastStylePreset,
} from "./karaokeSubtitleEngine";

export interface KaraokeSubtitlePanelProps {
  readonly config: KaraokeSubtitleConfig;
  readonly selectedCue: SubtitleCueDto | null;
  readonly cueCount: number;
  readonly playheadMs: number;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly onSelectPreset: (presetId: KaraokePresetId) => void;
  readonly onPatchConfig: (patch: Partial<KaraokeSubtitleConfig>) => void;
  readonly onApplyToSelected: () => void;
  readonly onApplyToAll: () => void;
  readonly onReset: () => void;
}

function resolveFontFamilyCss(fontFamily: string): string {
  return fontFamily === "Sans" ? '"Noto Sans JP", "Inter", system-ui, sans-serif' : fontFamily;
}

export function isDarkHexColor(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(clean)) return false;
  const full =
    clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 70;
}

function PresetMiniSwatch({ preset }: { readonly preset: SubtitleBroadcastStylePreset }) {
  const tokens = preset.sampleText.includes("|")
    ? preset.sampleText.split("|").slice(0, 3)
    : [preset.sampleText.slice(0, 2), preset.sampleText.slice(2, 5), preset.sampleText.slice(5, 7)];
  const outlineShadow = buildSubtitleOutlineShadow(
    preset.outlineColor,
    Math.min(1.5, preset.outlineWidth * 0.35),
    null,
  );
  const activeUsesPill = preset.karaokeMode !== "off" && preset.activePillOpacity > 0.05;
  const activeShadow =
    activeUsesPill && isDarkHexColor(preset.activeHighlightColor) ? "none" : outlineShadow;

  return (
    <div
      aria-hidden="true"
      className="flex h-[28px] w-full items-center justify-center overflow-hidden rounded-[2px] bg-[#0b0d12] px-1"
    >
      <span
        className="inline-flex max-w-full items-center gap-0.5 truncate px-1.5 py-0.5 text-[10px] leading-tight"
        style={{
          fontFamily: resolveFontFamilyCss(preset.fontFamily),
          fontWeight: preset.fontWeight,
          letterSpacing: `${Math.min(0.04, preset.letterSpacingEm)}em`,
          backgroundColor:
            preset.boxBackgroundOpacity > 0.01
              ? hexColorToRgba(preset.boxBackground, preset.boxBackgroundOpacity)
              : "transparent",
          border: preset.boxBorderColor ? `1px solid ${preset.boxBorderColor}` : undefined,
          borderRadius: `${Math.min(6, preset.boxBorderRadiusPx)}px`,
        }}
      >
        <span style={{ color: preset.passedColor, textShadow: outlineShadow }}>{tokens[0]}</span>
        <span
          className="rounded-[2px] px-0.5"
          style={{
            color: preset.activeHighlightColor,
            textShadow: activeShadow,
            backgroundColor: activeUsesPill
              ? hexColorToRgba(preset.activePillColor, preset.activePillOpacity)
              : "transparent",
          }}
        >
          {tokens[1] || "強調"}
        </span>
        <span
          style={{
            color: preset.textColor,
            opacity: preset.unreachedOpacity,
            textShadow: outlineShadow,
          }}
        >
          {tokens[2] || ""}
        </span>
      </span>
    </div>
  );
}

function KaraokeInlinePreview({
  config,
  previewCue,
  previewPlayheadMs,
  baseStyle,
}: {
  readonly config: KaraokeSubtitleConfig;
  readonly previewCue: Pick<SubtitleCueDto, "id" | "startMs" | "endMs" | "text">;
  readonly previewPlayheadMs: number;
  readonly baseStyle: SubtitleStyleDto;
}) {
  const evaluation = useMemo(
    () => evaluateKaraokeCueState(previewCue, previewPlayheadMs, config),
    [config, previewCue, previewPlayheadMs],
  );
  const outlineShadow = buildSubtitleOutlineShadow(
    baseStyle.outlineColorHex || "#000000",
    Math.min(2.5, (baseStyle.outlineWidth ?? 2) * 0.45),
    null,
  );
  const activeShadow =
    config.activePillOpacity > 0.5 && isDarkHexColor(config.activeHighlightColor)
      ? "none"
      : buildSubtitleOutlineShadow(
          baseStyle.outlineColorHex || "#000000",
          Math.min(2.5, (baseStyle.outlineWidth ?? 2) * 0.45),
          config.activeGlowColor,
        );
  const boxBg =
    (baseStyle.backgroundOpacity ?? 0) > 0.01
      ? hexColorToRgba(baseStyle.backgroundHex || "#000000", baseStyle.backgroundOpacity ?? 0.45)
      : "transparent";

  return (
    <div
      data-testid="karaoke-inline-preview"
      data-karaoke-mode={config.karaokeMode}
      data-karaoke-active-index={String(evaluation.activeTokenIndex)}
      className="flex min-h-[44px] w-full items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[#0c0e13] px-2 py-2"
    >
      <div
        className="inline-flex max-w-full flex-col items-center gap-0.5 px-2 py-1 text-center text-[13px] leading-snug"
        style={{
          fontFamily: resolveFontFamilyCss(baseStyle.fontFamily),
          fontWeight: config.fontWeight,
          letterSpacing: `${config.letterSpacingEm}em`,
          backgroundColor: boxBg,
          border: config.boxBorderColor ? `1px solid ${config.boxBorderColor}` : undefined,
          borderRadius: `${config.boxBorderRadiusPx}px`,
        }}
      >
        {config.karaokeMode === "off" ? (
          <span
            className="whitespace-pre-wrap"
            style={{
              color: baseStyle.colorHex || "#ffffff",
              textShadow: outlineShadow,
            }}
          >
            {evaluation.displayText}
          </span>
        ) : config.karaokeMode === "sweep" ? (
          evaluation.lines.map((line) => {
            const clipRightPct = Math.max(0, Math.min(100, (1 - line.sweepProgress) * 100));
            return (
              <span key={line.lineIndex} className="relative inline-block whitespace-pre">
                <span
                  style={{
                    color: baseStyle.colorHex || "#ffffff",
                    opacity: config.unreachedOpacity,
                    textShadow: outlineShadow,
                  }}
                >
                  {line.text}
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    color: config.activeHighlightColor,
                    textShadow: activeShadow,
                    clipPath: `inset(0 ${clipRightPct.toFixed(2)}% 0 0)`,
                  }}
                >
                  {line.text}
                </span>
              </span>
            );
          })
        ) : (
          evaluation.lines.map((line) => (
            <span
              key={line.lineIndex}
              className="inline-flex flex-wrap items-baseline justify-center"
            >
              {line.tokens.map((item) => {
                const isActive = item.phase === "active";
                const isPassed = item.phase === "passed";
                const pillBg =
                  isActive && config.activePillOpacity > 0.01
                    ? hexColorToRgba(config.activePillColor, config.activePillOpacity)
                    : "transparent";
                return (
                  <span
                    key={item.token.index}
                    data-preview-phase={item.phase}
                    className="inline-block rounded-[2px] transition-transform duration-75"
                    style={{
                      marginLeft: item.token.leadingSpace ? "0.28em" : undefined,
                      paddingInline:
                        isActive && config.activePillOpacity > 0.01 ? "3px" : undefined,
                      color: isActive
                        ? config.activeHighlightColor
                        : isPassed
                          ? config.passedColor
                          : baseStyle.colorHex || "#ffffff",
                      opacity: item.phase === "upcoming" ? config.unreachedOpacity : 1,
                      backgroundColor: pillBg,
                      textShadow: isActive ? activeShadow : outlineShadow,
                      transform:
                        isActive && config.activeScale > 1.001
                          ? `scale(${config.activeScale.toFixed(2)})`
                          : undefined,
                    }}
                  >
                    {item.token.text}
                  </span>
                );
              })}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

export function KaraokeSubtitlePanel({
  config,
  selectedCue,
  cueCount,
  playheadMs,
  busy = false,
  statusMessage = null,
  onSelectPreset,
  onPatchConfig,
  onApplyToSelected,
  onApplyToAll,
  onReset,
}: KaraokeSubtitlePanelProps) {
  const [manualPreviewPct, setManualPreviewPct] = useState<number | null>(null);
  const scrubberDrafts = useStudioRangeSliderDrafts();
  const prevCueIdRef = useRef<string | null>(selectedCue?.id ?? null);

  useEffect(() => {
    const currentId = selectedCue?.id ?? null;
    if (prevCueIdRef.current !== currentId) {
      prevCueIdRef.current = currentId;
      scrubberDrafts.cancelActive(undefined, false);
      setManualPreviewPct(null);
    }
  }, [scrubberDrafts, selectedCue?.id]);

  useEffect(() => {
    if (busy) {
      scrubberDrafts.cancelActive(undefined, false);
    }
  }, [busy, scrubberDrafts]);

  const activePreset = useMemo(
    () => KARAOKE_STYLE_PRESETS.find((item) => item.id === config.presetId) ?? null,
    [config.presetId],
  );

  const previewCue = useMemo(() => {
    if (selectedCue) {
      return selectedCue;
    }
    return {
      id: "karaoke_preview_sample",
      startMs: 0,
      endMs: 3000,
      text: activePreset?.sampleText ?? "今夜|この街で|歌おう",
      style: DEFAULT_SUBTITLE_STYLE,
    };
  }, [activePreset?.sampleText, selectedCue]);

  const cueDurationMs = Math.max(1, previewCue.endMs - previewCue.startMs);
  const liveProgressPct =
    playheadMs >= previewCue.startMs && playheadMs <= previewCue.endMs
      ? Math.round(((playheadMs - previewCue.startMs) / cueDurationMs) * 100)
      : 48;
  const committedPreviewPct = manualPreviewPct ?? liveProgressPct;
  const effectivePreviewPct = Math.max(
    0,
    Math.min(100, Math.round(scrubberDrafts.getValue("karaoke-preview", committedPreviewPct))),
  );
  const previewScrubberBinding = scrubberDrafts.bindRange(
    "karaoke-preview",
    committedPreviewPct,
    undefined,
    (nextVal) => {
      if (busy) return;
      if (Number.isFinite(nextVal)) {
        setManualPreviewPct(Math.max(0, Math.min(100, Math.round(nextVal))));
      }
    },
  );
  const previewPlayheadMs =
    previewCue.startMs + Math.round((effectivePreviewPct / 100) * cueDurationMs);

  const tokenPreview = useMemo(
    () =>
      evaluateKaraokeCueState(
        previewCue,
        previewPlayheadMs,
        config.karaokeMode === "off" ? { ...config, karaokeMode: "word" } : config,
      ).tokens,
    [config, previewCue, previewPlayheadMs],
  );

  const baseStyle: SubtitleStyleDto = selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE;
  const isActive = isKaraokeSubtitleConfigActive(config);

  return (
    <div
      data-testid="karaoke-subtitle-panel"
      className="space-y-2.5 text-[10px] text-[var(--text-primary)]"
    >
      {/* 6 Broadcast & Karaoke Style Preset Cards */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span className="flex items-center gap-1 whitespace-nowrap font-semibold">
            <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
            <span>テロップ装飾プリセット（6種）</span>
          </span>
          {activePreset && (
            <span
              data-testid="karaoke-active-preset-label"
              className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]"
            >
              {activePreset.shortLabel}
            </span>
          )}
        </div>

        <div data-testid="karaoke-preset-grid" className="grid grid-cols-2 gap-1.5">
          {KARAOKE_STYLE_PRESETS.map((preset) => {
            const selected = config.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={busy}
                data-testid={`karaoke-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => {
                  if (busy) return;
                  scrubberDrafts.cancelActive(undefined, false);
                  setManualPreviewPct(null);
                  onSelectPreset(preset.id);
                }}
                className={`flex flex-col gap-1 rounded-[3px] border p-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)]"
                }`}
              >
                <PresetMiniSwatch preset={preset} />
                <div className="flex items-center justify-between gap-0.5 px-0.5">
                  <span className="min-w-0 truncate whitespace-nowrap text-[10px] font-semibold text-[var(--text-primary)]">
                    {preset.name}
                  </span>
                  <span className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]">
                    {preset.category}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Karaoke Highlight Mode Selector */}
      <div className="space-y-1">
        <span className="block whitespace-nowrap text-[10px] font-semibold text-[var(--text-secondary)]">
          カラオケ進行方式
        </span>
        <fieldset
          aria-label="カラオケ進行方式"
          data-testid="karaoke-mode-selector"
          className="m-0 grid grid-cols-2 gap-1 border-0 p-0"
        >
          {KARAOKE_MODE_OPTIONS.map((option) => {
            const selected = config.karaokeMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={busy}
                data-testid={`karaoke-mode-${option.id}`}
                aria-pressed={selected}
                title={option.description}
                onClick={() => {
                  if (busy) return;
                  if (config.karaokeMode === option.id) return;
                  onPatchConfig({ karaokeMode: option.id as KaraokeMode });
                }}
                className={`flex h-[24px] items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)]/60 hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Live Inline Mini-Preview Bar + Interactive Scrub Slider */}
      <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span className="whitespace-nowrap font-medium">ライブ進行プレビュー</span>
          <span className="shrink-0 whitespace-nowrap font-mono text-[var(--text-muted)] tabular-nums">
            {effectivePreviewPct}%
          </span>
        </div>
        <KaraokeInlinePreview
          config={config}
          previewCue={previewCue}
          previewPlayheadMs={previewPlayheadMs}
          baseStyle={baseStyle}
        />
        <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
          <span className="shrink-0 whitespace-nowrap">再生位置</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            disabled={busy}
            aria-label="カラオケプレビュー進行位置"
            data-testid="karaoke-preview-scrubber"
            value={effectivePreviewPct}
            onPointerDown={busy ? undefined : previewScrubberBinding.onPointerDown}
            onChange={busy ? undefined : previewScrubberBinding.onChange}
            onPointerUp={previewScrubberBinding.onPointerUp}
            onPointerCancel={previewScrubberBinding.onPointerCancel}
            onLostPointerCapture={previewScrubberBinding.onLostPointerCapture}
            onKeyDown={(e) => {
              if (busy) return;
              previewScrubberBinding.onKeyDown(e);
            }}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Highlight Colors & Passed/Upcoming Contrast Controls */}
      <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-1.5">
        <div className="grid grid-cols-3 gap-1.5 text-[10px]">
          <label className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              強調文字色
            </span>
            <input
              type="color"
              disabled={busy}
              aria-label="カラオケ強調文字色"
              data-testid="karaoke-highlight-color"
              value={config.activeHighlightColor}
              onChange={(e) => {
                if (busy) return;
                onPatchConfig({ activeHighlightColor: e.target.value });
              }}
              className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              強調背景帯
            </span>
            <input
              type="color"
              disabled={busy}
              aria-label="カラオケ強調背景帯色"
              data-testid="karaoke-pill-color"
              value={config.activePillColor}
              onChange={(e) => {
                if (busy) return;
                onPatchConfig({ activePillColor: e.target.value });
              }}
              className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
              進行済み色
            </span>
            <input
              type="color"
              disabled={busy}
              aria-label="カラオケ進行済み文字色"
              data-testid="karaoke-passed-color"
              value={config.passedColor}
              onChange={(e) => {
                if (busy) return;
                onPatchConfig({ passedColor: e.target.value });
              }}
              className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        <PrecisionSlider
          label="強調背景帯の濃さ"
          value={Math.round(config.activePillOpacity * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={85}
          precision={0}
          unit="%"
          disabled={busy}
          onChange={(pct) => {
            if (busy) return;
            onPatchConfig({ activePillOpacity: pct / 100 });
          }}
        />

        <PrecisionSlider
          label="未到来テキストの濃さ"
          value={Math.round(config.unreachedOpacity * 100)}
          min={20}
          max={100}
          step={1}
          defaultValue={62}
          precision={0}
          unit="%"
          disabled={busy}
          onChange={(pct) => {
            if (busy) return;
            onPatchConfig({ unreachedOpacity: pct / 100 });
          }}
        />

        <PrecisionSlider
          label="強調語句の拡大率"
          value={Math.round(config.activeScale * 100)}
          min={100}
          max={125}
          step={1}
          defaultValue={105}
          precision={0}
          unit="%"
          disabled={busy}
          onChange={(pct) => {
            if (busy) return;
            onPatchConfig({ activeScale: pct / 100 });
          }}
        />
      </div>

      {/* Custom `|` Split Hint & Token Preview */}
      <div
        data-testid="karaoke-split-hint"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5 text-[10px]"
      >
        <div className="flex items-center justify-between gap-1 text-[var(--text-secondary)]">
          <span className="whitespace-nowrap font-medium">文節区切りプレビュー</span>
          <span className="shrink-0 whitespace-nowrap text-[var(--text-muted)] tabular-nums">
            {tokenPreview.length} ブロック
          </span>
        </div>
        <p className="leading-relaxed text-[var(--text-muted)]">
          字幕テキストに「|」を入れると任意の区切りでハイライトできます（例: 今夜|この街で|歌おう）
        </p>
        {tokenPreview.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {tokenPreview.slice(0, 12).map((item) => (
              <span
                key={item.token.index}
                className={`rounded-[2px] border px-1 py-0.5 text-[10px] leading-none ${
                  item.phase === "active"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                {item.token.text}
              </span>
            ))}
            {tokenPreview.length > 12 && (
              <span className="px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
                +{tokenPreview.length - 12}
              </span>
            )}
          </div>
        )}
      </div>

      {statusMessage && (
        <div
          role="status"
          data-testid="karaoke-status-message"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--accent-focus)]"
        >
          {statusMessage}
        </div>
      )}

      {/* Single / Batch Apply & Reset Actions */}
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={busy || !selectedCue}
            data-testid="karaoke-apply-selected-btn"
            onClick={() => {
              if (busy || !selectedCue) return;
              onApplyToSelected();
            }}
            className="flex h-[24px] min-w-[116px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Check className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
            <span>選択中の字幕へ適用</span>
          </button>
          <button
            type="button"
            disabled={busy || cueCount === 0}
            data-testid="karaoke-apply-all-btn"
            onClick={() => {
              if (busy || cueCount === 0) return;
              onApplyToAll();
            }}
            className="flex h-[24px] min-w-[116px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-1.5 text-[10px] font-medium text-[var(--accent-on-solid)] hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Layers className="h-3 w-3 shrink-0" />
            <span>全字幕へ一括適用</span>
          </button>
        </div>

        <button
          type="button"
          disabled={busy || !isActive}
          data-testid="karaoke-reset-btn"
          onClick={() => {
            if (busy || !isActive) return;
            onReset();
          }}
          className="flex h-[22px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>標準字幕へ戻す</span>
        </button>
      </div>
    </div>
  );
}

export function formatKaraokeSummaryBadge(config: KaraokeSubtitleConfig): {
  readonly label: string | null;
  readonly active: boolean;
} {
  const active = isKaraokeSubtitleConfigActive(config);
  if (!active) return { label: null, active: false };
  const preset = KARAOKE_STYLE_PRESETS.find((item) => item.id === config.presetId);
  const modeOption = KARAOKE_MODE_OPTIONS.find((item) => item.id === config.karaokeMode);
  if (preset && config.karaokeMode !== "off") {
    return { label: `${preset.shortLabel}・${modeOption?.label ?? ""}`, active: true };
  }
  if (preset) {
    return { label: preset.shortLabel, active: true };
  }
  return { label: modeOption?.label ?? "有効", active: true };
}

export const KARAOKE_PANEL_ICON = Wand2;
