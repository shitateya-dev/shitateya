import { Download, Film, Image as ImageIcon, Layers, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type PhotoExportFormatOption,
  PROJECT_ASPECT_PRESETS,
  type ProjectAspectPresetId,
} from "../../app/studioTypes";
import { audioMixPresetLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type { AudioMixPresetDto, ImageExportFormatDto } from "../../generated/bindings";

export interface ExportModalProps {
  studio: StudioStateController;
  initialPhotoFormat?: PhotoExportFormatOption;
}

export async function executePhotoExportAction(
  studio: Pick<StudioStateController, "exportPhotoImage" | "exportPhotoPsd">,
  format: PhotoExportFormatOption,
  safeName: string,
): Promise<boolean> {
  if (format === "psd") {
    const exported = await studio.exportPhotoPsd?.(safeName);
    return Boolean(exported);
  }
  const exported = await studio.exportPhotoImage(format, safeName);
  return Boolean(exported);
}

export function ExportModal({ studio, initialPhotoFormat = "png" }: ExportModalProps) {
  const [target, setTarget] = useState<"photo" | "video">(
    studio.workspace === "timeline" ? "video" : "photo",
  );
  const [photoFormat, setPhotoFormat] = useState<PhotoExportFormatOption>(initialPhotoFormat);
  const [videoPresetId, setVideoPresetId] = useState<ProjectAspectPresetId>(studio.monitorAspectId);
  const [videoFps, setVideoFps] = useState<number>(studio.timeline?.fps ?? 30);
  const [mixPreset, setMixPreset] = useState<AudioMixPresetDto>(
    studio.timeline?.activeMixPreset ?? "full_mix",
  );
  const [includeSubtitles, setIncludeSubtitles] = useState<boolean>(true);
  const [fileName, setFileName] = useState<string>(studio.project?.name ?? "shitateya_export");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!studio.exportModalOpen) return;
    setTarget(studio.workspace === "timeline" ? "video" : "photo");
    setVideoPresetId(studio.monitorAspectId);
    setVideoFps(studio.timeline?.fps ?? 30);
    setMixPreset(studio.timeline?.activeMixPreset ?? "full_mix");
    setFileName(studio.project?.name ?? "shitateya_export");
  }, [
    studio.exportModalOpen,
    studio.monitorAspectId,
    studio.project?.name,
    studio.timeline?.activeMixPreset,
    studio.timeline?.fps,
    studio.workspace,
  ]);

  if (!studio.exportModalOpen || !studio.project) {
    return null;
  }

  const handleRunExport = async () => {
    setBusy(true);
    try {
      const safeName = fileName.trim() || studio.project?.name || "shitateya_export";
      if (target === "photo") {
        const succeeded = await executePhotoExportAction(studio, photoFormat, safeName);
        if (!succeeded) return;
      } else {
        await studio.exportTimelineVideo({
          outputName:
            mixPreset === "music_only"
              ? `${safeName}_music_only`
              : mixPreset === "voice_only"
                ? `${safeName}_voice_only`
                : safeName,
          presetId: videoPresetId,
          fps: videoFps,
          mixPreset,
          includeSubtitles,
        });
      }
      studio.setExportModalOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="書き出し設定"
    >
      <div className="w-full max-w-[440px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-3.5 py-2.5">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Download className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.6} />
            <span>書き出し設定</span>
          </div>
          <button
            type="button"
            onClick={() => studio.setExportModalOpen(false)}
            aria-label="閉じる"
            className="flex h-6 w-6 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-3.5">
          {/* Output target switch */}
          <div className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
            <button
              type="button"
              onClick={() => setTarget("photo")}
              className={`flex items-center justify-center gap-1.5 rounded-[2px] py-1.5 text-[11px] font-medium ${
                target === "photo"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              静止画 (Photo)
            </button>
            <button
              type="button"
              onClick={() => setTarget("video")}
              className={`flex items-center justify-center gap-1.5 rounded-[2px] py-1.5 text-[11px] font-medium ${
                target === "video"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Film className="h-3.5 w-3.5" />
              動画 MP4 (Timeline)
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">出力ファイル名</span>
            <input
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </label>

          {target === "photo" ? (
            <div className="space-y-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">書き出し寸法</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {studio.project.crop?.width ?? studio.project.canvas.width} ×{" "}
                  {studio.project.crop?.height ?? studio.project.canvas.height} px
                </span>
              </div>
              <div className="space-y-1.5">
                <span className="text-[11px] text-[var(--text-secondary)]">画像フォーマット</span>
                <div className="grid grid-cols-3 gap-1">
                  {(["png", "jpeg", "webp"] as ImageExportFormatDto[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-export-format={fmt}
                      onClick={() => setPhotoFormat(fmt)}
                      className={`rounded-[3px] border py-1 text-[11px] font-medium uppercase ${
                        photoFormat === fmt
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  data-export-format="psd"
                  onClick={() => setPhotoFormat("psd")}
                  className={`flex w-full items-center justify-between rounded-[3px] border px-2.5 py-1.5 text-[11px] font-medium ${
                    photoFormat === "psd"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" />
                    PSD (レイヤー保持)
                  </span>
                  <span className="tabular-nums text-[10px] opacity-80">
                    {studio.project.layers.length} レイヤー
                  </span>
                </button>
                {photoFormat === "psd" && (
                  <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                    非表示レイヤー・不透明度・描画モード・統合プレビューを Photoshop 互換の .psd
                    として保持します。
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">解像度プリセット</span>
                <select
                  value={videoPresetId}
                  onChange={(e) => setVideoPresetId(e.target.value as ProjectAspectPresetId)}
                  className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                >
                  {PROJECT_ASPECT_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">フレームレート</span>
                  <select
                    value={videoFps}
                    onChange={(e) => setVideoFps(Number(e.target.value))}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                  >
                    <option value={24}>24 fps</option>
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </label>

                <label className="flex items-end gap-2 pb-1 text-[11px] text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={includeSubtitles}
                    onChange={(e) => setIncludeSubtitles(e.target.checked)}
                    className="accent-[var(--accent-focus)]"
                  />
                  <span>字幕を焼き込む / SRT 同梱</span>
                </label>
              </div>

              <div className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  オーディオミックスプリセット
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {(["full_mix", "music_only", "voice_only"] as AudioMixPresetDto[]).map(
                    (preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setMixPreset(preset)}
                        className={`rounded-[3px] border px-1.5 py-1.5 text-[11px] font-medium ${
                          mixPreset === preset
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {audioMixPresetLabel(preset)}
                      </button>
                    ),
                  )}
                </div>
              </div>
            </div>
          )}

          {studio.lastExportSummary && (
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
              前回出力: {studio.lastExportSummary}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-default)] px-3.5 py-2.5">
          <button
            type="button"
            onClick={() => studio.setExportModalOpen(false)}
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRunExport()}
            className="rounded-[3px] bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[#111318] hover:brightness-110 disabled:opacity-50"
          >
            {busy
              ? "書き出し中..."
              : target === "photo"
                ? photoFormat === "psd"
                  ? "PSD を書き出す"
                  : "静止画を書き出す"
                : "MP4 を書き出す"}
          </button>
        </div>
      </div>
    </div>
  );
}
