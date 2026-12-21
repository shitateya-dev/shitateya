import { Copy, Download, FileUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  DEFAULT_SUBTITLE_STYLE,
  SUBTITLE_ANIMATION_OPTIONS,
  SUBTITLE_POSITION_OPTIONS,
} from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  SubtitleAnimationDto,
  SubtitleCueDto,
  SubtitlePositionDto,
} from "../../generated/bindings";

export interface SubtitleInspectorTabProps {
  studio: StudioStateController;
}

export function SubtitleInspectorTab({ studio }: SubtitleInspectorTabProps) {
  const [newText, setNewText] = useState("");
  const [srtPanelOpen, setSrtPanelOpen] = useState(false);
  const [srtBuffer, setSrtBuffer] = useState("");
  const [srtStatus, setSrtStatus] = useState<string | null>(null);

  const timeline = studio.timeline;
  const subtitleTrack = timeline?.tracks.find((t) => t.kind === "subtitle") ?? null;
  const cues = subtitleTrack?.subtitleCues ?? [];
  const selectedCue: SubtitleCueDto | null =
    cues.find((c) => c.id === studio.selectedSubtitleCueId) ?? cues[0] ?? null;

  const handleAddCue = () => {
    const trimmed = newText.trim();
    if (!trimmed) return;
    const startMs = Math.round(studio.playheadMs);
    const id = `cue_${Date.now().toString(36)}`;
    void studio.upsertSubtitleCue({
      id,
      startMs,
      endMs: startMs + 3500,
      text: trimmed,
      style: { ...(selectedCue?.style ?? DEFAULT_SUBTITLE_STYLE) },
    });
    setNewText("");
  };

  const updateSelectedCue = (patch: Partial<SubtitleCueDto>) => {
    if (!selectedCue) return;
    const nextStart = patch.startMs ?? selectedCue.startMs;
    const nextEnd = Math.max(nextStart + 200, patch.endMs ?? selectedCue.endMs);
    void studio.upsertSubtitleCue({
      ...selectedCue,
      ...patch,
      startMs: Math.max(0, Math.round(nextStart)),
      endMs: Math.round(nextEnd),
    });
  };

  const updateSelectedStyle = (patch: Partial<SubtitleCueDto["style"]>) => {
    if (!selectedCue) return;
    void studio.upsertSubtitleCue({
      ...selectedCue,
      style: {
        ...selectedCue.style,
        ...patch,
      },
    });
  };

  const handleExportSrt = async () => {
    const srt = await studio.exportSubtitlesSrt();
    if (srt === null) return;
    setSrtBuffer(srt);
    setSrtPanelOpen(true);
    setSrtStatus(srt.trim() ? "SRT を生成しました" : "字幕キューがまだありません");
    if (srt.trim() && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      try {
        const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${studio.project?.name ?? "subtitles"}.srt`;
        link.click();
        URL.revokeObjectURL(url);
      } catch {
        // Fallback: text stays visible in buffer for manual copy
      }
    }
  };

  const handleCopySrt = async () => {
    if (!srtBuffer) return;
    try {
      await navigator.clipboard.writeText(srtBuffer);
      setSrtStatus("クリップボードへコピーしました");
    } catch {
      setSrtStatus("テキスト欄からコピーしてください");
    }
  };

  return (
    <div className="space-y-2.5 p-2.5">
      {/* Quick Add Subtitle Cue */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span className="font-semibold">汎用字幕 (Subtitle)</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSrtPanelOpen((o) => !o)}
              title="SRT インポート / テキスト表示"
              className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <FileUp className="h-3 w-3" />
              <span>SRT</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportSrt()}
              title="SRT 形式で書き出す"
              className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Download className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>SRT 書出</span>
            </button>
          </div>
        </div>

        <div className="flex gap-1">
          <input
            type="text"
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAddCue();
            }}
            placeholder="現在時刻に字幕を追加..."
            aria-label="新規字幕テキスト"
            className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />
          <button
            type="button"
            onClick={handleAddCue}
            aria-label="字幕を追加"
            className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* SRT Import / Export Drawer */}
      {srtPanelOpen && (
        <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
            <span>SRT テキスト（読込・書出）</span>
            {srtStatus && <span className="text-[var(--accent-focus)]">{srtStatus}</span>}
          </div>
          <textarea
            rows={4}
            value={srtBuffer}
            onChange={(e) => setSrtBuffer(e.target.value)}
            placeholder={"1\n00:00:01,000 --> 00:00:04,000\n字幕テキスト"}
            aria-label="SRT 字幕データ"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={() => void handleCopySrt()}
              className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Copy className="h-3 w-3" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              disabled={!srtBuffer.trim()}
              onClick={() => {
                void studio.importSubtitlesSrt(srtBuffer, false);
                setSrtStatus("SRT を読み込みました");
              }}
              className="h-[22px] rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[#111318] hover:brightness-110 disabled:opacity-40"
            >
              SRT を読み込む
            </button>
          </div>
        </div>
      )}

      {/* Subtitle Cue List */}
      <div className="max-h-[120px] space-y-1 overflow-y-auto">
        {cues.length === 0 ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]">
            字幕はまだありません。上の入力欄から追加してください。
          </p>
        ) : (
          cues.map((cue) => {
            const active = selectedCue?.id === cue.id;
            return (
              <div
                key={cue.id}
                className={`flex items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-[11px] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    studio.setSelectedSubtitleCueId(cue.id);
                    studio.setPlayheadMs(cue.startMs);
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="text-[9px] text-[#e0a84f] tabular-nums">
                    {formatRulerLabel(cue.startMs)} – {formatRulerLabel(cue.endMs)} ·{" "}
                    {cue.style.position}
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-primary)]">{cue.text}</div>
                </button>
                <button
                  type="button"
                  aria-label={`字幕 ${cue.id} を削除`}
                  onClick={() => void studio.removeSubtitleCue(cue.id)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--status-danger)]"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Selected Cue Detailed Style & Timing Editor */}
      {selectedCue && (
        <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
            選択字幕の編集
          </div>

          <textarea
            rows={2}
            value={selectedCue.text}
            aria-label="選択字幕テキスト"
            onChange={(e) => updateSelectedCue({ text: e.target.value })}
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />

          {/* Start / End Time */}
          <div className="grid grid-cols-2 gap-1.5 text-[10px]">
            <label className="space-y-0.5">
              <span className="text-[var(--text-secondary)]">開始 (秒)</span>
              <input
                type="number"
                step={0.1}
                min={0}
                value={Number((selectedCue.startMs / 1000).toFixed(2))}
                onChange={(e) => {
                  const sec = Number.parseFloat(e.target.value);
                  if (!Number.isNaN(sec)) updateSelectedCue({ startMs: Math.round(sec * 1000) });
                }}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[var(--text-secondary)]">終了 (秒)</span>
              <input
                type="number"
                step={0.1}
                min={0.2}
                value={Number((selectedCue.endMs / 1000).toFixed(2))}
                onChange={(e) => {
                  const sec = Number.parseFloat(e.target.value);
                  if (!Number.isNaN(sec)) updateSelectedCue({ endMs: Math.round(sec * 1000) });
                }}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
              />
            </label>
          </div>

          {/* Position & Animation */}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="space-y-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">配置位置</span>
              <select
                aria-label="字幕位置"
                value={selectedCue.style.position}
                onChange={(e) =>
                  updateSelectedStyle({ position: e.target.value as SubtitlePositionDto })
                }
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
              >
                {SUBTITLE_POSITION_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">アニメーション</span>
              <select
                aria-label="字幕アニメーション"
                value={selectedCue.style.animation}
                onChange={(e) =>
                  updateSelectedStyle({ animation: e.target.value as SubtitleAnimationDto })
                }
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
              >
                {SUBTITLE_ANIMATION_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <PrecisionSlider
            label="フォントサイズ"
            value={selectedCue.style.fontSize}
            min={16}
            max={96}
            step={1}
            defaultValue={42}
            precision={0}
            unit="px"
            onChange={(fontSize) => updateSelectedStyle({ fontSize })}
          />

          {/* Colors: Text / Outline / Background */}
          <div className="grid grid-cols-3 gap-1.5 text-[10px]">
            <label className="flex flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">文字色</span>
              <input
                type="color"
                value={selectedCue.style.colorHex || "#ffffff"}
                onChange={(e) => updateSelectedStyle({ colorHex: e.target.value })}
                className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">縁取り色</span>
              <input
                type="color"
                value={selectedCue.style.outlineColorHex || "#000000"}
                onChange={(e) => updateSelectedStyle({ outlineColorHex: e.target.value })}
                className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">背景色</span>
              <input
                type="color"
                value={selectedCue.style.backgroundHex || "#000000"}
                onChange={(e) => updateSelectedStyle({ backgroundHex: e.target.value })}
                className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
              />
            </label>
          </div>

          <PrecisionSlider
            label="縁取り太さ"
            value={selectedCue.style.outlineWidth ?? 2}
            min={0}
            max={12}
            step={0.5}
            defaultValue={2}
            precision={1}
            unit="px"
            onChange={(outlineWidth) => updateSelectedStyle({ outlineWidth })}
          />

          <PrecisionSlider
            label="背景ボックス不透明度"
            value={Math.round((selectedCue.style.backgroundOpacity ?? 0.45) * 100)}
            min={0}
            max={100}
            step={1}
            defaultValue={45}
            precision={0}
            unit="%"
            onChange={(pct) => updateSelectedStyle({ backgroundOpacity: pct / 100 })}
          />
        </div>
      )}
    </div>
  );
}
