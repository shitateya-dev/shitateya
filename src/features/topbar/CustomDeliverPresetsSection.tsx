import { BookmarkPlus, CheckCircle2, Copy, Download, Trash2, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  type CustomDeliverPreset,
  exportCustomDeliverPresetsJson,
  importCustomDeliverPresetsJson,
  loadCustomDeliverPresets,
  removeCustomDeliverPreset,
  saveCustomDeliverPresets,
  validateAndCreateCustomDeliverPreset,
} from "./deliverPresetsEngine";
import type { ExportQualityPresetId, LoudnessTargetId, VideoExportFormat } from "./exportEstimator";

export interface CustomDeliverPresetsSectionProps {
  currentConfig: {
    width: number;
    height: number;
    fps: number;
    format: VideoExportFormat;
    qualityPreset: ExportQualityPresetId;
    videoBitrateKbps: number;
    includeSubtitles: boolean;
    loudnessTarget: LoudnessTargetId;
  };
  onApplyPreset: (preset: CustomDeliverPreset) => void;
}

export function CustomDeliverPresetsSection({
  currentConfig,
  onApplyPreset,
}: CustomDeliverPresetsSectionProps) {
  const [presets, setPresets] = useState<CustomDeliverPreset[]>(() => loadCustomDeliverPresets());
  const [nameDraft, setNameDraft] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState("");

  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [shareOpen]);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const commit = (next: CustomDeliverPreset[]) => {
    setPresets(next);
    saveCustomDeliverPresets(next);
  };

  const handleSave = () => {
    const res = validateAndCreateCustomDeliverPreset(
      {
        label: nameDraft,
        ...currentConfig,
      },
      presets,
    );
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    commit(res.nextPresets);
    setNameDraft("");
    setFeedback({ tone: "ok", text: `「${res.preset.label}」を保存しました。` });
  };

  const handleDelete = (preset: CustomDeliverPreset) => {
    const next = removeCustomDeliverPreset(presets, preset.id);
    commit(next);
    setFeedback({ tone: "ok", text: `「${preset.label}」を削除しました。` });
  };

  const handleExportJson = () => {
    const json = exportCustomDeliverPresetsJson(presets);
    setJsonDraft(json);
    setShareOpen(true);
    try {
      void navigator.clipboard?.writeText(json);
    } catch {
      // Clipboard optional
    }
    setFeedback({
      tone: "ok",
      text: `カスタムプリセット ${presets.length} 件を JSON として書き出しました。`,
    });
  };

  const handleImportJson = () => {
    const res = importCustomDeliverPresetsJson(jsonDraft, presets);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    commit(res.nextPresets);
    const skipNote = res.skippedCount > 0 ? `（同名・不正 ${res.skippedCount} 件はスキップ）` : "";
    setFeedback({
      tone: "ok",
      text: `${res.addedCount} 件を追加しました${skipNote}。`,
    });
  };

  return (
    <div
      data-testid="custom-deliver-presets-section"
      className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
          カスタム納品プリセット（{presets.length} 件）
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="custom-deliver-json-toggle-btn"
            onClick={() => setShareOpen((v) => !v)}
            className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[9.5px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            <Upload className="h-3 w-3" />
            <span>JSON 共有</span>
          </button>
          <button
            type="button"
            data-testid="custom-deliver-export-json-btn"
            disabled={presets.length === 0}
            onClick={handleExportJson}
            className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[9.5px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Copy className="h-3 w-3" />
            <span>書出</span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label="カスタム納品プリセット名"
          data-testid="custom-deliver-name-input"
          value={nameDraft}
          onChange={(e) => {
            setNameDraft(e.target.value);
            if (feedback?.tone === "error") setFeedback(null);
          }}
          onKeyDown={(e) => {
            if (isImeComposingStudioKey(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              handleSave();
            }
          }}
          placeholder="例: 自社広告 4K60 字幕あり"
          className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
        />
        <button
          type="button"
          data-testid="custom-deliver-save-btn"
          onClick={handleSave}
          className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>現在の設定を保存</span>
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          data-testid="custom-deliver-feedback"
          className={`flex items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[9.5px] ${
            feedback.tone === "error"
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback.tone === "ok" && <CheckCircle2 className="h-3 w-3 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {presets.length > 0 && (
        <div data-testid="custom-deliver-list" className="flex flex-wrap gap-1">
          {presets.map((preset) => (
            <div
              key={preset.id}
              data-testid="custom-deliver-item"
              className="inline-flex items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
            >
              <button
                type="button"
                data-testid="custom-deliver-apply-btn"
                onClick={() => {
                  onApplyPreset(preset);
                  setFeedback({ tone: "ok", text: `「${preset.label}」を適用しました。` });
                }}
                className="flex items-center gap-1.5 px-2 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="max-w-[160px] truncate font-medium">{preset.label}</span>
                <span className="text-[9px] text-[var(--text-muted)] tabular-nums">
                  {preset.width}×{preset.height} · {preset.fps}fps
                </span>
              </button>
              <button
                type="button"
                data-testid="custom-deliver-delete-btn"
                aria-label={`${preset.label} を削除`}
                onClick={() => handleDelete(preset)}
                className="flex h-full items-center border-l border-[var(--border-subtle)] px-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {shareOpen && (
        <div
          data-testid="custom-deliver-json-panel"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
        >
          <textarea
            aria-label="カスタム納品プリセット共有 JSON"
            data-testid="custom-deliver-json-textarea"
            rows={4}
            value={jsonDraft}
            onChange={(e) => setJsonDraft(e.target.value)}
            placeholder='{"version": 1, "presets": [...]}'
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              data-testid="custom-deliver-import-json-btn"
              onClick={handleImportJson}
              className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Download className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>JSON を読み込む</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
