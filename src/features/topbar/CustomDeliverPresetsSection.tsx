import {
  BookmarkPlus,
  CheckCircle2,
  Copy,
  Download,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  areDeliverConfigsEqual,
  computeDeliverSpecDiff,
  createDeliverHistory,
  DELIVER_PRESET_HISTORY_MAX,
  type DeliverImportConflictPolicy,
  type DeliverPresetMeta,
  type DeliverSpecConfig,
  type ExtendedDeliverPreset,
  filterExtendedDeliverPresets,
  formatDeliverPackJson,
  formatDeliverPlanCsv,
  formatDeliverPlanMarkdown,
  importDeliverPackJson,
  isBuiltInDeliverPresetId,
  isBuiltInDeliverPresetLabel,
  loadDeliverPresetMeta,
  mergeDeliverPresetsWithMeta,
  pushDeliverHistory,
  redoDeliverHistory,
  sanitizeDeliverText,
  saveDeliverPresetMeta,
  undoDeliverHistory,
} from "./customDeliverPresetStore";
import {
  type CustomDeliverPreset,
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

type DeliverShareFormat = "markdown" | "csv" | "json";

function triggerDeliverFileDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const DISABLED_CTRL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function toSyntheticPreset(label: string, config: DeliverSpecConfig): CustomDeliverPreset {
  return {
    id: `deliver_snapshot_${label}`,
    label,
    width: config.width,
    height: config.height,
    fps: config.fps,
    format: config.format,
    qualityPreset: config.qualityPreset,
    videoBitrateKbps: config.videoBitrateKbps,
    includeSubtitles: config.includeSubtitles,
    loudnessTarget: config.loudnessTarget,
    createdAtIso: "2026-01-01T00:00:00.000Z",
    isCustom: true,
  };
}

export function CustomDeliverPresetsSection({
  currentConfig,
  onApplyPreset,
}: CustomDeliverPresetsSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [presets, setPresets] = useState<CustomDeliverPreset[]>(() => loadCustomDeliverPresets());
  const [metaByLabel, setMetaByLabel] = useState<Record<string, DeliverPresetMeta>>(
    () => loadDeliverPresetMeta().metaByLabel,
  );
  const [corruptNotice, setCorruptNotice] = useState<string | null>(() => {
    const res = loadDeliverPresetMeta();
    if (res.storageCorrupt) {
      return "保存されていたメモ・お気に入り情報が破損していたため、初期状態で読み込みました。";
    }
    if (res.recoveredCorruptCount > 0) {
      return `破損していた項目 ${res.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });

  const [nameDraft, setNameDraft] = useState("");
  const [memoDraft, setMemoDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareFormat, setShareFormat] = useState<DeliverShareFormat>("json");
  const [jsonDraft, setJsonDraft] = useState("");
  const [importPolicy, setImportPolicy] = useState<DeliverImportConflictPolicy>("skip");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const [snapshotA, setSnapshotA] = useState<DeliverSpecConfig | null>(null);
  const [snapshotB, setSnapshotB] = useState<DeliverSpecConfig | null>(null);

  const [history, setHistory] = useState(() => createDeliverHistory({ currentConfig, presets }));
  const skipNextHistoryRef = useRef(false);

  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [shareOpen]);

  useEffect(() => {
    if (skipNextHistoryRef.current) {
      skipNextHistoryRef.current = false;
      return;
    }
    setHistory((prev) => pushDeliverHistory(prev, { currentConfig, presets }));
  }, [currentConfig, presets]);

  const commit = useCallback(
    (
      nextPresets: CustomDeliverPreset[],
      nextMeta: Record<string, DeliverPresetMeta> = metaByLabel,
    ) => {
      setPresets(nextPresets);
      saveCustomDeliverPresets(nextPresets);
      setMetaByLabel(nextMeta);
      saveDeliverPresetMeta(nextMeta);
    },
    [metaByLabel],
  );

  const extendedPresets = useMemo(
    () => mergeDeliverPresetsWithMeta(presets, metaByLabel),
    [presets, metaByLabel],
  );
  const customExtendedPresets = useMemo(
    () => extendedPresets.filter((p) => !p.isBuiltIn),
    [extendedPresets],
  );
  const filteredPresets = useMemo(
    () => filterExtendedDeliverPresets(extendedPresets, searchQuery),
    [extendedPresets, searchQuery],
  );

  const abDiff = useMemo(
    () => computeDeliverSpecDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    const next = undoDeliverHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    skipNextHistoryRef.current = true;
    setHistory(next);
    setPresets([...target.presets]);
    saveCustomDeliverPresets([...target.presets]);
    if (!areDeliverConfigsEqual(target.currentConfig, currentConfig)) {
      onApplyPreset(toSyntheticPreset("履歴復元", target.currentConfig));
    }
  }, [canUndo, history, currentConfig, onApplyPreset]);

  const handleRedo = useCallback(() => {
    if (!canRedo) return;
    const next = redoDeliverHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    skipNextHistoryRef.current = true;
    setHistory(next);
    setPresets([...target.presets]);
    saveCustomDeliverPresets([...target.presets]);
    if (!areDeliverConfigsEqual(target.currentConfig, currentConfig)) {
      onApplyPreset(toSyntheticPreset("履歴復元", target.currentConfig));
    }
  }, [canRedo, history, currentConfig, onApplyPreset]);

  const handleSave = () => {
    const cleanLabel = sanitizeDeliverText(nameDraft, 60);
    if (cleanLabel && isBuiltInDeliverPresetLabel(cleanLabel)) {
      setFeedback({ tone: "error", text: `既定見本「${cleanLabel}」と同名は保存できません。` });
      return;
    }
    const res = validateAndCreateCustomDeliverPreset(
      {
        label: cleanLabel || nameDraft,
        ...currentConfig,
      },
      presets,
    );
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    const key = res.preset.label.trim().toLowerCase();
    const nextMeta: Record<string, DeliverPresetMeta> = {
      ...metaByLabel,
      [key]: {
        memo: sanitizeDeliverText(memoDraft, 200),
        favorite: metaByLabel[key]?.favorite ?? false,
      },
    };
    commit(res.nextPresets, nextMeta);
    setNameDraft("");
    setMemoDraft("");
    setFeedback({ tone: "ok", text: `「${res.preset.label}」を保存しました。` });
  };

  const handleToggleFavorite = (preset: ExtendedDeliverPreset) => {
    if (preset.isBuiltIn) return;
    const key = preset.label.trim().toLowerCase();
    const cur = metaByLabel[key] ?? { memo: "", favorite: false };
    const nextMeta: Record<string, DeliverPresetMeta> = {
      ...metaByLabel,
      [key]: { ...cur, favorite: !cur.favorite },
    };
    setMetaByLabel(nextMeta);
    saveDeliverPresetMeta(nextMeta);
  };

  const handleDelete = (preset: ExtendedDeliverPreset) => {
    if (preset.isBuiltIn || isBuiltInDeliverPresetId(preset.id)) return;
    const next = removeCustomDeliverPreset(presets, preset.id);
    const key = preset.label.trim().toLowerCase();
    const nextMeta = { ...metaByLabel };
    delete nextMeta[key];
    commit(next, nextMeta);
    setFeedback({ tone: "ok", text: `「${preset.label}」を削除しました。` });
  };

  const jsonPackResult = useMemo(
    () => formatDeliverPackJson(customExtendedPresets),
    [customExtendedPresets],
  );
  const sharePreviewText = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatDeliverPlanMarkdown(currentConfig, customExtendedPresets);
    }
    if (shareFormat === "csv") {
      return formatDeliverPlanCsv(currentConfig, customExtendedPresets);
    }
    return jsonPackResult.ok ? jsonPackResult.json : "";
  }, [shareFormat, currentConfig, customExtendedPresets, jsonPackResult]);

  const handleExportJson = () => {
    if (!jsonPackResult.ok) {
      setFeedback({
        tone: "error",
        text: jsonPackResult.error ?? "書き出しできる独自プリセットがありません。",
      });
      return;
    }
    setShareFormat("json");
    setJsonDraft(jsonPackResult.json);
    setShareOpen(true);
    try {
      void navigator.clipboard?.writeText(jsonPackResult.json);
    } catch {
      // Clipboard optional
    }
    setFeedback({
      tone: "ok",
      text: `カスタムプリセット ${customExtendedPresets.length} 件を JSON として書き出しました。`,
    });
  };

  const handleCopyShare = async () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setFeedback({ tone: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreviewText);
        setFeedback({ tone: "ok", text: `${shareFormat.toUpperCase()} をコピーしました。` });
      } else {
        setFeedback({ tone: "error", text: "クリップボードへコピーできませんでした。" });
      }
    } catch {
      setFeedback({ tone: "error", text: "クリップボードへコピーできませんでした。" });
    }
  };

  const handleDownloadShare = () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setFeedback({ tone: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    if (shareFormat === "markdown") {
      triggerDeliverFileDownload(
        "deliver-specs.md",
        sharePreviewText,
        "text/markdown;charset=utf-8",
      );
    } else if (shareFormat === "csv") {
      triggerDeliverFileDownload("deliver-specs.csv", sharePreviewText, "text/csv;charset=utf-8");
    } else {
      triggerDeliverFileDownload(
        "deliver-presets-pack.json",
        sharePreviewText,
        "application/json;charset=utf-8",
      );
    }
    setFeedback({ tone: "ok", text: `${shareFormat.toUpperCase()} を書き出しました。` });
  };

  const handleImportJson = () => {
    const res = importDeliverPackJson(jsonDraft, presets, metaByLabel, importPolicy);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error ?? "取り込みに失敗しました。" });
      return;
    }
    commit(res.nextPresets, res.nextMetaByLabel);
    const { added, overwritten, renamed, skipped, rejected } = res.summary;
    setFeedback({
      tone: "ok",
      text: `追加${added}・上書き${overwritten}・別名${renamed}・スキップ${skipped}・除外${rejected}`,
    });
    setJsonDraft("");
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setJsonDraft(reader.result);
      }
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  return (
    <div
      data-testid="custom-deliver-presets-section"
      className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
          カスタム納品プリセット（独自 {presets.length} 件）
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="custom-deliver-json-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>JSON 共有</span>
          </button>
          <button
            type="button"
            data-testid="custom-deliver-export-json-btn"
            disabled={presets.length === 0}
            onClick={handleExportJson}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CTRL_CLS}`}
          >
            <Copy className="h-3 w-3" />
            <span>書出</span>
          </button>
        </div>
      </div>

      {/* Compact History & A/B Comparison Toolbar */}
      <div
        data-testid="custom-deliver-ops-toolbar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
      >
        <button
          type="button"
          data-testid="custom-deliver-undo-btn"
          disabled={!canUndo}
          onClick={handleUndo}
          className={`inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
        >
          <Undo2 className="h-2.5 w-2.5" />
          <span>戻す</span>
        </button>
        <button
          type="button"
          data-testid="custom-deliver-redo-btn"
          disabled={!canRedo}
          onClick={handleRedo}
          className={`inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
        >
          <Redo2 className="h-2.5 w-2.5" />
          <span>進む</span>
        </button>
        <span
          data-testid="custom-deliver-history-count"
          className="text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          履歴 {history.index + 1}/{DELIVER_PRESET_HISTORY_MAX}
        </span>

        <span className="mx-0.5 h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />

        <button
          type="button"
          data-testid="custom-deliver-record-a-btn"
          onClick={() => setSnapshotA({ ...currentConfig })}
          className="inline-flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          案A記録
        </button>
        <button
          type="button"
          data-testid="custom-deliver-apply-a-btn"
          disabled={!snapshotA}
          onClick={() => snapshotA && onApplyPreset(toSyntheticPreset("案A", snapshotA))}
          className={`inline-flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
        >
          案A
        </button>
        <button
          type="button"
          data-testid="custom-deliver-record-b-btn"
          onClick={() => setSnapshotB({ ...currentConfig })}
          className="inline-flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          案B記録
        </button>
        <button
          type="button"
          data-testid="custom-deliver-apply-b-btn"
          disabled={!snapshotB}
          onClick={() => snapshotB && onApplyPreset(toSyntheticPreset("案B", snapshotB))}
          className={`inline-flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CTRL_CLS}`}
        >
          案B
        </button>
        {snapshotA && snapshotB && (
          <span
            data-testid="custom-deliver-ab-diff-badge"
            className="ml-auto rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
            title={
              abDiff.fields.length > 0
                ? `差分項目: ${abDiff.fields.join(", ")}`
                : "案Aと案Bは同じ規格です"
            }
          >
            差分 {abDiff.count}項目
          </span>
        )}
      </div>

      {corruptNotice && (
        <div
          role="status"
          data-testid="custom-deliver-corrupt-notice"
          className="flex items-start justify-between gap-2 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <span>{corruptNotice}</span>
          <button
            type="button"
            aria-label="復旧通知を閉じる"
            onClick={() => setCorruptNotice(null)}
            className="shrink-0 rounded-[2px] text-[var(--tone-amber-fg)] hover:opacity-80"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Save Form (Name + Optional Memo) */}
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-[1fr_1fr_auto]">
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
          className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
        />
        <input
          type="text"
          aria-label="カスタム納品プリセットメモ"
          data-testid="custom-deliver-memo-input"
          value={memoDraft}
          onChange={(e) => setMemoDraft(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposingStudioKey(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              handleSave();
            }
          }}
          placeholder="任意メモ (用途・納品先)"
          className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
        />
        <button
          type="button"
          data-testid="custom-deliver-save-btn"
          onClick={handleSave}
          className="inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>現在の設定を保存</span>
        </button>
      </div>

      {/* Search & Count Row */}
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            type="text"
            aria-label="納品プリセット検索"
            data-testid="custom-deliver-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="名前・メモ・解像度・形式で検索"
            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-5 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
          />
        </div>
        <span
          data-testid="custom-deliver-filtered-count"
          className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          表示 {filteredPresets.length} / {extendedPresets.length} 件
        </span>
      </div>

      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          data-testid="custom-deliver-feedback"
          className={`flex items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[10px] ${
            feedback.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback.tone === "ok" && <CheckCircle2 className="h-3 w-3 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Preset Cards List (Built-in protected + Custom with star pin-first) */}
      <div
        data-testid="custom-deliver-list"
        className="flex max-h-28 flex-wrap gap-1 overflow-y-auto"
      >
        {filteredPresets.map((preset) => (
          <div
            key={preset.id}
            data-testid="custom-deliver-item"
            className="inline-flex max-w-full items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
          >
            {!preset.isBuiltIn ? (
              <button
                type="button"
                aria-label={`${preset.label} をお気に入り${preset.favorite ? "解除" : "登録"}`}
                aria-pressed={preset.favorite}
                onClick={() => handleToggleFavorite(preset)}
                className={`flex h-full items-center px-1 ${
                  preset.favorite
                    ? "text-[var(--tone-amber-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--tone-amber-fg)]"
                }`}
              >
                <Star
                  className="h-2.5 w-2.5"
                  fill={preset.favorite ? "currentColor" : "none"}
                  strokeWidth={1.7}
                />
              </button>
            ) : (
              <span className="border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] text-[var(--text-secondary)]">
                既定
              </span>
            )}
            <button
              type="button"
              data-testid="custom-deliver-apply-btn"
              title={preset.memo || `${preset.width}×${preset.height} · ${preset.fps}fps`}
              onClick={() => {
                onApplyPreset(preset);
                setFeedback({ tone: "ok", text: `「${preset.label}」を適用しました。` });
              }}
              className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="max-w-[140px] truncate font-medium">{preset.label}</span>
              <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                {preset.width}×{preset.height} · {preset.fps}fps
              </span>
            </button>
            {!preset.isBuiltIn && (
              <button
                type="button"
                data-testid="custom-deliver-delete-btn"
                aria-label={`${preset.label} を削除`}
                onClick={() => handleDelete(preset)}
                className="flex h-full items-center border-l border-[var(--border-subtle)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)]"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
        ))}
        {filteredPresets.length === 0 && (
          <p className="w-full py-1 text-center text-[10px] text-[var(--text-secondary)]">
            条件に一致する納品プリセットがありません。
          </p>
        )}
      </div>

      {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
      {shareOpen && (
        <div
          data-testid="custom-deliver-json-panel"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex gap-1">
              {(
                [
                  { id: "markdown", label: "Markdown" },
                  { id: "csv", label: "CSV" },
                  { id: "json", label: "JSON" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`custom-deliver-share-tab-${tab.id}`}
                  aria-pressed={shareFormat === tab.id}
                  onClick={() => setShareFormat(tab.id)}
                  className={`h-[22px] rounded-[2px] border px-2 text-[10px] ${
                    shareFormat === tab.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="flex gap-1">
              <button
                type="button"
                data-testid="custom-deliver-share-copy-btn"
                onClick={() => void handleCopyShare()}
                className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-2.5 w-2.5" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="custom-deliver-share-download-btn"
                onClick={handleDownloadShare}
                className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5" />
                <span>保存</span>
              </button>
            </div>
          </div>

          {shareFormat === "json" && !jsonPackResult.ok ? (
            <div
              role="status"
              data-testid="custom-deliver-share-empty-guard"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
            >
              {jsonPackResult.error}
            </div>
          ) : (
            <textarea
              readOnly
              aria-label="納品規格仕様表プレビュー"
              data-testid="custom-deliver-share-preview"
              rows={3}
              value={sharePreviewText}
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
          )}

          <div className="h-[1px] bg-[var(--border-subtle)]" />

          <div className="flex flex-wrap items-center gap-1.5">
            <label
              htmlFor="custom-deliver-import-policy"
              className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
            >
              重複時の扱い:
            </label>
            <select
              id="custom-deliver-import-policy"
              data-testid="custom-deliver-import-policy"
              value={importPolicy}
              onChange={(e) => setImportPolicy(e.target.value as DeliverImportConflictPolicy)}
              className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
            >
              <option value="skip">スキップ</option>
              <option value="overwrite">上書き</option>
              <option value="rename">別名保存</option>
            </select>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFileChange}
              className="hidden"
            />
            <button
              type="button"
              data-testid="custom-deliver-import-file-btn"
              onClick={() => fileInputRef.current?.click()}
              className="ml-auto inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Upload className="h-2.5 w-2.5" />
              <span>ファイル選択</span>
            </button>
          </div>

          <textarea
            aria-label="カスタム納品プリセット共有 JSON"
            data-testid="custom-deliver-json-textarea"
            rows={3}
            value={jsonDraft}
            onChange={(e) => setJsonDraft(e.target.value)}
            placeholder="取り込む JSON 納品プリセットパックを貼り付け"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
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
