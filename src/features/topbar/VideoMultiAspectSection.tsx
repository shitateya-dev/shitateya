import { CheckCircle2, ChevronDown, ChevronRight, Download, LayoutGrid } from "lucide-react";
import { useMemo, useState } from "react";
import type {
  ExportedVideoVariantResultDto,
  VideoAspectReframeModeDto,
  VideoVariantTargetSpecDto,
} from "../../generated/bindings";
import {
  buildMultiAspectVariantTargets,
  buildVariantPreviewFilename,
  DEFAULT_MULTI_ASPECT_PRESET_IDS,
  formatVariantFileSize,
  VIDEO_MULTI_ASPECT_PRESETS,
  VIDEO_REFRAME_MODE_OPTIONS,
  type VideoMultiAspectPresetId,
} from "./videoMultiAspectPlan";

export interface VideoMultiAspectSectionProps {
  baseFileName: string;
  projectWidth: number;
  projectHeight: number;
  disabled?: boolean;
  onExportVariants: (
    variants: VideoVariantTargetSpecDto[],
  ) => Promise<ExportedVideoVariantResultDto[] | null>;
}

export function VideoMultiAspectSection({
  baseFileName,
  projectWidth,
  projectHeight,
  disabled = false,
  onExportVariants,
}: VideoMultiAspectSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedIds, setSelectedIds] = useState<VideoMultiAspectPresetId[]>([
    ...DEFAULT_MULTI_ASPECT_PRESET_IDS,
  ]);
  const [reframeMode, setReframeMode] = useState<VideoAspectReframeModeDto>("blur_fill");
  const [subtitleSafeReflow, setSubtitleSafeReflow] = useState(true);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ExportedVideoVariantResultDto[] | null>(null);

  const selectedVariants = useMemo(
    () => buildMultiAspectVariantTargets(selectedIds, reframeMode, subtitleSafeReflow),
    [reframeMode, selectedIds, subtitleSafeReflow],
  );

  const activeReframeOption = useMemo(
    () =>
      VIDEO_REFRAME_MODE_OPTIONS.find((opt) => opt.id === reframeMode) ??
      VIDEO_REFRAME_MODE_OPTIONS[0],
    [reframeMode],
  );

  const togglePreset = (presetId: VideoMultiAspectPresetId) => {
    setSelectedIds((prev) =>
      prev.includes(presetId) ? prev.filter((id) => id !== presetId) : [...prev, presetId],
    );
  };

  const handleBatchExport = async () => {
    if (disabled || running || selectedVariants.length === 0) return;
    setRunning(true);
    setResults(null);
    try {
      const exported = await onExportVariants(selectedVariants);
      if (exported && exported.length > 0) {
        setResults(exported);
      }
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      data-testid="video-multiaspect-section"
      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="video-multiaspect-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">複数縦横比へ一括書き出し（ショート・SNS展開）</span>
        </span>
        <span className="shrink-0 whitespace-nowrap font-mono text-[9.5px] text-[var(--text-secondary)]">
          16:9 / 9:16 / 1:1 / 4:5
        </span>
      </button>

      {expanded && (
        <div
          data-testid="video-multiaspect-panel"
          className="space-y-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5"
        >
          <p className="m-0 text-[10px] leading-relaxed text-[var(--text-secondary)]">
            元の作品（{projectWidth}×{projectHeight}
            ）の編集や字幕設定を一切変更せず、選択した全サイズの MP4
            を自動リフレームしてまとめて書き出します。
          </p>

          {/* Target aspect ratio checkboxes */}
          <div className="space-y-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">
              書き出す縦横比ターゲット
            </span>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {VIDEO_MULTI_ASPECT_PRESETS.map((preset) => {
                const checked = selectedIds.includes(preset.id);
                return (
                  <label
                    key={preset.id}
                    data-multiaspect-target={preset.id}
                    className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-[3px] border px-2 py-1.5 text-[10.5px] ${
                      checked
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      data-testid={`video-multiaspect-check-${preset.id}`}
                      checked={checked}
                      onChange={() => togglePreset(preset.id)}
                      className="shrink-0 accent-[var(--accent-focus)]"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="block truncate font-medium text-[var(--text-primary)]">
                        {preset.shortLabel}
                      </span>
                      <span className="block truncate font-mono text-[9.5px] text-[var(--text-secondary)] tabular-nums">
                        {preset.width}×{preset.height} · {preset.aspectLabel}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Reframe mode selector & subtitle reflow toggle */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1">
              <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                映像の収め方（自動リフレーム）
              </span>
              <select
                aria-label="複数縦横比の映像の収め方"
                data-testid="video-multiaspect-reframe-select"
                value={reframeMode}
                onChange={(e) => setReframeMode(e.target.value as VideoAspectReframeModeDto)}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              >
                {VIDEO_REFRAME_MODE_OPTIONS.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    className="bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  >
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="block text-[9.5px] leading-snug text-[var(--text-secondary)]">
                {activeReframeOption.description}
              </span>
            </label>

            <div className="flex flex-col justify-between gap-1.5">
              <label className="flex cursor-pointer items-start gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10.5px] text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  data-testid="video-multiaspect-subtitle-reflow"
                  checked={subtitleSafeReflow}
                  onChange={(e) => setSubtitleSafeReflow(e.target.checked)}
                  className="mt-0.5 shrink-0 accent-[var(--accent-focus)]"
                />
                <span className="min-w-0 leading-snug">
                  <span className="block font-medium">字幕を縦長・正方形の安全圏へ自動調整</span>
                  <span className="block text-[9.5px] text-[var(--text-secondary)]">
                    文字サイズと改行を横幅 86% の安全圏内へ自動収束させます
                  </span>
                </span>
              </label>
            </div>
          </div>

          {/* Generated filenames preview */}
          <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-medium text-[var(--text-secondary)]">
                生成されるファイル名（{selectedVariants.length} 本）
              </span>
              <span className="text-[9.5px] text-[var(--text-muted)]">選択フォルダへ一括保存</span>
            </div>
            {selectedVariants.length === 0 ? (
              <p className="m-0 text-[10px] text-[var(--status-warn)]">
                書き出す縦横比を 1 つ以上選択してください。
              </p>
            ) : (
              <ul
                data-testid="video-multiaspect-filename-list"
                className="m-0 flex list-none flex-wrap gap-1 p-0"
              >
                {selectedVariants.map((variant) => (
                  <li
                    key={variant.id}
                    data-multiaspect-filename={variant.id}
                    className="max-w-full truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-primary)]"
                  >
                    {buildVariantPreviewFilename(baseFileName, variant.outputSuffix)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Action button */}
          <div className="flex items-center justify-end">
            <button
              type="button"
              data-testid="video-multiaspect-export-btn"
              disabled={disabled || running || selectedVariants.length === 0}
              onClick={() => void handleBatchExport()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span>
                {running
                  ? "複数縦横比を書き出し中..."
                  : `選択した ${selectedVariants.length} 本を一括書き出し`}
              </span>
            </button>
          </div>

          {/* Batch completion summary */}
          {results && results.length > 0 && (
            <div
              data-testid="video-multiaspect-results"
              className="space-y-1 rounded-[3px] border border-[var(--status-ok)]/50 bg-[var(--status-ok)]/10 px-2.5 py-2 text-[10px]"
            >
              <div className="flex items-center gap-1.5 font-semibold text-[var(--status-ok)]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{results.length} 本の一括書き出しが完了しました</span>
              </div>
              <ul className="m-0 space-y-0.5 pl-5 text-[var(--text-primary)]">
                {results.map((item) => (
                  <li key={item.variantId} className="truncate tabular-nums">
                    {item.width}×{item.height} · {item.outputPath} (
                    {formatVariantFileSize(item.fileSizeBytes)})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
