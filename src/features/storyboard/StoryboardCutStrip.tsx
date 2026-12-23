import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookmarkCheck,
  BookOpen,
  Check,
  ClipboardCopy,
  Clock,
  Copy,
  Download,
  GitCompareArrows,
  GripVertical,
  ImagePlus,
  MessageSquare,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  Volume2,
} from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import {
  type CutReviewAnnotation,
  resolveActiveCutVersion,
  resolveAnnotationVisibility,
} from "./cutReviewEngine";
import {
  type CutStripCompareSlot,
  type CutStripDensity,
  type CutStripDuplicatePolicy,
  type CutStripFilterMode,
  type CutStripHistory,
  type CutStripPreset,
  type CutStripViewSettings,
  compareStripSlots,
  createStripHistory,
  DEFAULT_STRIP_VIEW_SETTINGS,
  deleteCustomStripPreset,
  exportStripCutsCsv,
  exportStripCutsMarkdown,
  exportStripPresetPackJson,
  filterAndSortStripPresets,
  importStripPresetPackJson,
  loadStripPresets,
  MAX_STRIP_HISTORY,
  MAX_STRIP_PRESET_MEMO_LENGTH,
  MAX_STRIP_PRESET_NAME_LENGTH,
  matchesStripSettings,
  pushStripHistory,
  redoStripHistory,
  STRIP_DENSITY_LABELS,
  STRIP_FILTER_LABELS,
  STRIP_FILTER_MODES,
  sanitizeStripText,
  saveCustomStripPreset,
  saveStripPresets,
  toggleStripPresetFavorite,
  undoStripHistory,
} from "./storyboardCutStripPresetStore";
import {
  computeStoryboardTimelineLayout,
  formatShortTimestamp,
  resolveCutActiveVisual,
  type StoryboardCut,
} from "./storyboardEngine";

export interface StoryboardCutStripProps {
  cuts: readonly StoryboardCut[];
  annotations?: readonly CutReviewAnnotation[];
  impactedScriptCutIds?: ReadonlySet<string>;
  selectedCutId: string | null;
  activePlaybackCutId: string | null;
  fps: number;
  onSelectCut: (cutId: string) => void;
  onJumpToScriptSource?: (cutId: string) => void;
  onReorderCut: (fromIndex: number, toIndex: number) => void;
  onMoveCut: (cutId: string, delta: -1 | 1) => void;
  onNudgeDurationMs: (cutId: string, deltaMs: number) => void;
  onDuplicateCut: (cutId: string) => void;
  onRemoveCut: (cutId: string) => void;
  onAddPictureFirstCut: () => void;
}

export function parseStrictStoryboardDropIndex(raw: string, cutCount: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 0 || parsed >= cutCount) return null;
  return parsed;
}

export function StoryboardCutStrip({
  cuts,
  annotations = [],
  impactedScriptCutIds,
  selectedCutId,
  activePlaybackCutId,
  fps,
  onSelectCut,
  onJumpToScriptSource,
  onReorderCut,
  onMoveCut,
  onNudgeDurationMs,
  onDuplicateCut,
  onRemoveCut,
  onAddPictureFirstCut,
}: StoryboardCutStripProps) {
  const layout = computeStoryboardTimelineLayout(cuts);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // View preset / Undo-Redo / A-B compare / 3-format share state
  const [history, setHistory] = useState<CutStripHistory>(() =>
    createStripHistory(DEFAULT_STRIP_VIEW_SETTINGS),
  );
  const [presets, setPresets] = useState<CutStripPreset[]>(() => loadStripPresets());
  const [slotA, setSlotA] = useState<CutStripCompareSlot | null>(null);
  const [slotB, setSlotB] = useState<CutStripCompareSlot | null>(null);
  const [activeDrawer, setActiveDrawer] = useState<"none" | "compare" | "presets" | "share">(
    "none",
  );
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetSearchQuery, setPresetSearchQuery] = useState("");
  const [shareFormat, setShareFormat] = useState<"markdown" | "csv" | "json">("markdown");
  const [dupPolicy, setDupPolicy] = useState<CutStripDuplicatePolicy>("skip");
  const [importText, setImportText] = useState("");
  const [opsNotice, setOpsNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const settings = history.present;
  const updateSettings = (next: CutStripViewSettings) => {
    setHistory((prev) => pushStripHistory(prev, next));
  };

  const annCountByCut = useMemo(() => {
    const map = new Map<string, number>();
    for (const ann of annotations) {
      map.set(ann.cutId, (map.get(ann.cutId) ?? 0) + 1);
    }
    return map;
  }, [annotations]);

  const visibleEntries = useMemo(
    () =>
      layout.entries.filter((entry) =>
        matchesStripSettings(entry.cut, annCountByCut.get(entry.cut.cutId) ?? 0, settings),
      ),
    [layout.entries, annCountByCut, settings],
  );
  const visibleCuts = useMemo(() => visibleEntries.map((e) => e.cut), [visibleEntries]);
  const visibleDurationMs = useMemo(
    () => visibleEntries.reduce((acc, e) => acc + e.durationMs, 0),
    [visibleEntries],
  );

  const filteredPresets = useMemo(
    () => filterAndSortStripPresets(presets, presetSearchQuery),
    [presets, presetSearchQuery],
  );
  const compareResult = useMemo(
    () => (slotA && slotB ? compareStripSlots(slotA, slotB) : null),
    [slotA, slotB],
  );

  const specMd = useMemo(
    () => exportStripCutsMarkdown(visibleCuts, annotations, fps, presets),
    [visibleCuts, annotations, fps, presets],
  );
  const specCsv = useMemo(
    () => exportStripCutsCsv(visibleCuts, annotations, fps, presets),
    [visibleCuts, annotations, fps, presets],
  );
  const presetPack = useMemo(() => exportStripPresetPackJson(presets), [presets]);
  const activeShareText =
    shareFormat === "markdown" ? specMd : shareFormat === "csv" ? specCsv : presetPack.json;

  const persistPresets = (nextList: CutStripPreset[]) => {
    setPresets(nextList);
    saveStripPresets(nextList);
  };

  const handleSavePreset = () => {
    const res = saveCustomStripPreset(presets, {
      name: presetNameInput,
      memo: presetMemoInput,
      settings,
    });
    if (!res.saved) {
      setOpsNotice({ kind: "error", text: res.error ?? "基準を保存できませんでした" });
      return;
    }
    persistPresets(res.presets);
    setPresetNameInput("");
    setPresetMemoInput("");
    setOpsNotice({ kind: "ok", text: `表示基準「${res.saved.name}」を保存しました` });
  };

  const handleDeletePreset = (id: string, name: string) => {
    const res = deleteCustomStripPreset(presets, id);
    if (!res.deleted) {
      setOpsNotice({ kind: "error", text: res.error ?? "この基準は削除できません" });
      return;
    }
    persistPresets(res.presets);
    setOpsNotice({ kind: "ok", text: `表示基準「${name}」を削除しました` });
  };

  const handleCaptureSlot = (slot: "A" | "B") => {
    const snapshot: CutStripCompareSlot = {
      settings,
      matchedCount: visibleEntries.length,
      totalDurationMs: visibleDurationMs,
      capturedAt: new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }),
    };
    if (slot === "A") setSlotA(snapshot);
    else setSlotB(snapshot);
    setOpsNotice({ kind: "ok", text: `現在のボード条件を案 ${slot} に記憶しました` });
  };

  const handleRecallSlot = (slot: "A" | "B") => {
    const target = slot === "A" ? slotA : slotB;
    if (!target) return;
    updateSettings(target.settings);
    setOpsNotice({ kind: "ok", text: `案 ${slot} のボード条件を呼び出しました` });
  };

  const triggerDownload = (filename: string, content: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(activeShareText);
      setCopiedShare(true);
      setOpsNotice({
        kind: "ok",
        text:
          shareFormat === "json" && presetPack.customCount === 0
            ? "空の表示基準パック JSON をコピーしました（独自 0 件）"
            : "共有データをクリップボードへコピーしました",
      });
      window.setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      setOpsNotice({
        kind: "error",
        text: "コピーに失敗しました。プレビューから選択してください",
      });
    }
  };

  const handleDownloadShare = () => {
    if (shareFormat === "markdown") {
      triggerDownload("storyboard-cuts-list.md", specMd, "text/markdown;charset=utf-8");
      setOpsNotice({ kind: "ok", text: "カット進行一覧表 Markdown を保存しました" });
    } else if (shareFormat === "csv") {
      triggerDownload("storyboard-cuts-list.csv", `\uFEFF${specCsv}`, "text/csv;charset=utf-8");
      setOpsNotice({ kind: "ok", text: "カット進行一覧表 CSV を保存しました" });
    } else {
      triggerDownload(
        "storyboard-strip-presets.json",
        presetPack.json,
        "application/json;charset=utf-8",
      );
      setOpsNotice({
        kind: "ok",
        text:
          presetPack.customCount === 0
            ? "空の表示基準パック JSON を保存しました（独自 0 件）"
            : `表示基準パック JSON（独自 ${presetPack.customCount} 件）を保存しました`,
      });
    }
  };

  const handleImportPack = () => {
    const res = importStripPresetPackJson(importText, presets, dupPolicy);
    if (!res.ok) {
      setOpsNotice({ kind: "error", text: res.error ?? "取り込みに失敗しました" });
      return;
    }
    persistPresets(res.presets);
    setImportText("");
    setOpsNotice({
      kind: "ok",
      text: `取り込み完了（新規 ${res.imported} / 上書き ${res.overwritten} / 別名 ${res.renamed} / スキップ ${res.skipped}）`,
    });
  };

  const handleImportFile = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
        setOpsNotice({ kind: "ok", text: "JSON を読み込みました。「取込実行」を押してください" });
      }
    };
    reader.onerror = () =>
      setOpsNotice({ kind: "error", text: "ファイルの読み込みに失敗しました" });
    reader.readAsText(file, "utf-8");
    ev.target.value = "";
  };

  const toggleDrawer = (target: "compare" | "presets" | "share") => {
    setActiveDrawer((prev) => (prev === target ? "none" : target));
  };

  return (
    <section
      data-testid="storyboard-cut-strip"
      aria-label="絵コンテボード一覧"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-canvas)]"
    >
      {/* Strip Sub-Header + Compact Ops Bar */}
      <div
        data-testid="strip-ops-bar"
        className="flex min-h-[28px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] text-[var(--text-secondary)]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate font-semibold text-[var(--text-primary)]">絵コンテボード</span>
          <span className="shrink-0 tabular-nums">
            表示 {visibleEntries.length}/{layout.cutCount} カット · 合計{" "}
            {(visibleDurationMs / 1000).toFixed(1)}秒 (
            {Math.round((visibleDurationMs / 1000) * fps)}
            f)
          </span>
          {settings.filterMode !== "all" && (
            <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)]">
              絞込: {STRIP_FILTER_LABELS[settings.filterMode]}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="strip-undo-btn"
            disabled={history.past.length === 0}
            title="ボード表示条件を 1 手戻す"
            onClick={() => {
              setHistory((prev) => undoStripHistory(prev));
              setOpsNotice({ kind: "ok", text: "表示条件を 1 手戻しました" });
            }}
            className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="strip-redo-btn"
            disabled={history.future.length === 0}
            title="ボード表示条件をやり直す"
            onClick={() => {
              setHistory((prev) => redoStripHistory(prev));
              setOpsNotice({ kind: "ok", text: "表示条件をやり直しました" });
            }}
            className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-3 w-3" />
            <span>やり直す</span>
          </button>
          <span
            data-testid="strip-history-badge"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            履歴 {history.past.length}/{MAX_STRIP_HISTORY}
          </span>
          {compareResult && (
            <span
              data-testid="strip-compare-ops-badge"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium tabular-nums text-[var(--tone-blue-fg)]"
            >
              差分 {compareResult.diffCount}項目
            </span>
          )}
          <button
            type="button"
            data-testid="strip-compare-toggle-btn"
            aria-expanded={activeDrawer === "compare"}
            onClick={() => toggleDrawer("compare")}
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              activeDrawer === "compare"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <GitCompareArrows className="h-3 w-3" />
            <span>A/B 比較</span>
          </button>
          <button
            type="button"
            data-testid="strip-presets-toggle-btn"
            aria-expanded={activeDrawer === "presets"}
            onClick={() => toggleDrawer("presets")}
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              activeDrawer === "presets"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <BookmarkCheck className="h-3 w-3" />
            <span>表示基準 ({presets.length})</span>
          </button>
          <button
            type="button"
            data-testid="strip-share-toggle-btn"
            aria-expanded={activeDrawer === "share"}
            onClick={() => toggleDrawer("share")}
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              activeDrawer === "share"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>3形式共有</span>
          </button>
        </div>
      </div>

      {/* Floating Drawer Overlay (keeps cut cards full height even at 1366x768) */}
      {activeDrawer !== "none" && (
        <div
          data-testid={`strip-${activeDrawer}-drawer`}
          className="absolute right-2 top-[34px] z-20 flex max-h-[calc(100%-42px)] w-[430px] max-w-[calc(100%-16px)] flex-col gap-2 overflow-y-auto rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[10px] text-[var(--text-primary)] shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
            <span className="text-[11px] font-semibold text-[var(--text-primary)]">
              {activeDrawer === "compare"
                ? "ボード確認 2 案比較（A/B）"
                : activeDrawer === "presets"
                  ? "ボード表示・絞り込み基準管理"
                  : "カット一覧表・表示基準パック共有"}
            </span>
            <button
              type="button"
              onClick={() => setActiveDrawer("none")}
              className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              閉じる
            </button>
          </div>

          {opsNotice && (
            <div
              data-testid="strip-ops-notice"
              role={opsNotice.kind === "error" ? "alert" : "status"}
              className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                opsNotice.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {opsNotice.text}
            </div>
          )}

          {activeDrawer === "compare" && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span
                  data-testid="strip-compare-diff-badge"
                  className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-blue-fg)]"
                >
                  {compareResult ? `差分 ${compareResult.diffCount}項目` : "差分 0項目"}
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="strip-capture-a-btn"
                    onClick={() => handleCaptureSlot("A")}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    案 A 記録
                  </button>
                  <button
                    type="button"
                    data-testid="strip-recall-a-btn"
                    disabled={!slotA}
                    onClick={() => handleRecallSlot("A")}
                    className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    案 A 呼出
                  </button>
                  <button
                    type="button"
                    data-testid="strip-capture-b-btn"
                    onClick={() => handleCaptureSlot("B")}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    案 B 記録
                  </button>
                  <button
                    type="button"
                    data-testid="strip-recall-b-btn"
                    disabled={!slotB}
                    onClick={() => handleRecallSlot("B")}
                    className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    案 B 呼出
                  </button>
                </div>
              </div>

              {compareResult ? (
                <div className="divide-y divide-[var(--border-subtle)] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  {compareResult.items.map((item) => (
                    <div
                      key={item.key}
                      className={`flex items-center justify-between gap-2 px-2 py-1 ${
                        item.changed ? "bg-[var(--tone-blue-bg)]" : ""
                      }`}
                    >
                      <span className="font-medium text-[var(--text-primary)]">{item.label}</span>
                      <span className="tabular-nums text-[var(--text-secondary)]">
                        {item.valueA} → {item.valueB}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
                  案 A・案 B の両方を記録すると、条件差・該当カット数差・合計尺差を比較できます。
                </p>
              )}
            </div>
          )}

          {activeDrawer === "presets" && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>絞り込み条件</span>
                  <select
                    data-testid="strip-filter-mode-select"
                    value={settings.filterMode}
                    onChange={(e) =>
                      updateSettings({
                        ...settings,
                        filterMode: e.target.value as CutStripFilterMode,
                      })
                    }
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  >
                    {STRIP_FILTER_MODES.map((m) => (
                      <option key={m} value={m}>
                        {STRIP_FILTER_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>表示密度</span>
                  <select
                    data-testid="strip-density-select"
                    value={settings.density}
                    onChange={(e) =>
                      updateSettings({ ...settings, density: e.target.value as CutStripDensity })
                    }
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  >
                    <option value="comfortable">{STRIP_DENSITY_LABELS.comfortable}</option>
                    <option value="compact">{STRIP_DENSITY_LABELS.compact}</option>
                  </select>
                </label>
                <label className="col-span-2 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>カット検索語</span>
                  <input
                    type="search"
                    data-testid="strip-cut-search-input"
                    placeholder="カット番号・見出し・セリフで絞込"
                    value={settings.searchQuery}
                    onChange={(e) => updateSettings({ ...settings, searchQuery: e.target.value })}
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <input
                  type="text"
                  maxLength={MAX_STRIP_PRESET_NAME_LENGTH}
                  data-testid="strip-preset-name-input"
                  placeholder="基準名（例: 回想カット確認）"
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  className="h-[22px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                />
                <input
                  type="text"
                  maxLength={MAX_STRIP_PRESET_MEMO_LENGTH}
                  data-testid="strip-preset-memo-input"
                  placeholder="メモ（任意）"
                  value={presetMemoInput}
                  onChange={(e) => setPresetMemoInput(e.target.value)}
                  className="h-[22px] min-w-[110px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                />
                <button
                  type="button"
                  data-testid="strip-preset-save-btn"
                  onClick={handleSavePreset}
                  className="h-[22px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  保存
                </button>
              </div>

              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-secondary)]" />
                <input
                  type="search"
                  data-testid="strip-preset-search-input"
                  placeholder="基準名・メモを検索"
                  value={presetSearchQuery}
                  onChange={(e) => setPresetSearchQuery(e.target.value)}
                  className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                />
              </div>

              <div className="space-y-1.5">
                {filteredPresets.map((preset) => (
                  <div
                    key={preset.id}
                    data-testid={`strip-preset-card-${preset.id}`}
                    className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`strip-preset-fav-${preset.id}`}
                          aria-label={`${preset.name}のお気に入り切替`}
                          aria-pressed={preset.favorite}
                          onClick={() =>
                            persistPresets(toggleStripPresetFavorite(presets, preset.id))
                          }
                          className={`rounded-[2px] border p-0.5 ${
                            preset.favorite
                              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <Star
                            className="h-3 w-3"
                            fill={preset.favorite ? "currentColor" : "none"}
                          />
                        </button>
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {preset.name}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded-[2px] border px-1 text-[10px] ${
                          preset.builtin
                            ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                            : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        }`}
                      >
                        {preset.builtin ? "既定" : "独自"}
                      </span>
                    </div>
                    {preset.memo && (
                      <p className="text-[10px] text-[var(--text-secondary)]">{preset.memo}</p>
                    )}
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        {STRIP_FILTER_LABELS[preset.settings.filterMode]} /{" "}
                        {STRIP_DENSITY_LABELS[preset.settings.density]}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid={`strip-preset-apply-${preset.id}`}
                          onClick={() => {
                            updateSettings(preset.settings);
                            setOpsNotice({ kind: "ok", text: `「${preset.name}」を適用しました` });
                          }}
                          className="h-[20px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          適用
                        </button>
                        <button
                          type="button"
                          data-testid={`strip-preset-delete-${preset.id}`}
                          disabled={preset.builtin}
                          title={
                            preset.builtin
                              ? "既定の表示基準は削除保護されています"
                              : `${preset.name}を削除`
                          }
                          onClick={() => handleDeletePreset(preset.id, preset.name)}
                          className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                          <span>削除</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeDrawer === "share" && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                  {(["markdown", "csv", "json"] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-testid={`strip-share-tab-${fmt}`}
                      aria-pressed={shareFormat === fmt}
                      onClick={() => setShareFormat(fmt)}
                      className={`h-[20px] rounded-[2px] px-1.5 text-[10px] font-medium ${
                        shareFormat === fmt
                          ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {fmt === "markdown" ? "MD一覧" : fmt === "csv" ? "CSV表" : "JSON"}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="strip-share-copy-btn"
                    onClick={() => void handleCopyShare()}
                    className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    {copiedShare ? (
                      <Check className="h-3 w-3 text-[var(--status-ok)]" />
                    ) : (
                      <ClipboardCopy className="h-3 w-3" />
                    )}
                    <span>{copiedShare ? "済" : "コピー"}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="strip-share-download-btn"
                    onClick={handleDownloadShare}
                    className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>保存</span>
                  </button>
                </div>
              </div>
              {shareFormat === "json" && presetPack.warning && (
                <div
                  data-testid="strip-share-empty-warning"
                  role="status"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {presetPack.warning}
                </div>
              )}
              <pre
                data-testid="strip-share-preview"
                className="max-h-[96px] min-h-[60px] w-full overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
              >
                {activeShareText}
              </pre>
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="strip-import-policy"
                    className="text-[10px] font-medium text-[var(--text-secondary)]"
                  >
                    重複時の扱い
                  </label>
                  <select
                    id="strip-import-policy"
                    data-testid="strip-import-policy-select"
                    value={dupPolicy}
                    onChange={(e) => setDupPolicy(e.target.value as CutStripDuplicatePolicy)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き（既定は保護）</option>
                    <option value="rename">別名保存</option>
                  </select>
                </div>
                <textarea
                  data-testid="strip-share-import-textarea"
                  aria-label="取り込む表示基準パック JSON"
                  rows={2}
                  placeholder="表示基準パック JSON を貼り付けるかファイル選択"
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  className="w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                />
                <div className="flex items-center justify-end gap-1">
                  <input
                    ref={importFileRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="strip-share-file-btn"
                    onClick={() => importFileRef.current?.click()}
                    className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3" />
                    <span>JSON選択</span>
                  </button>
                  <button
                    type="button"
                    data-testid="strip-share-import-btn"
                    onClick={handleImportPack}
                    className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    取込実行
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Horizontal Scrollable Cut Cards */}
      <div
        role="listbox"
        aria-label="絵コンテカット一覧"
        className="flex min-h-0 flex-1 items-stretch gap-2.5 overflow-x-auto overflow-y-hidden p-2.5"
      >
        {visibleEntries.map((entry) => {
          const { cut, index, startMs, endMs, durationMs } = entry;
          const visual = resolveCutActiveVisual(cut);
          const activeVer = resolveActiveCutVersion(cut);
          const cutAnnotations = annotations.filter((ann) => ann.cutId === cut.cutId);
          const cutOutOfRangeCount = cutAnnotations.filter(
            (ann) => resolveAnnotationVisibility(ann, cut, fps, entry).state === "out_of_range",
          ).length;
          const isSelected = cut.cutId === selectedCutId;
          const isPlayingCut = cut.cutId === activePlaybackCutId;
          const isDragOver = dragOverIndex === index && draggingIndex !== index;

          return (
            <div
              key={cut.cutId}
              role="option"
              tabIndex={0}
              aria-selected={isSelected}
              data-testid={`storyboard-cut-card-${cut.cutCode}`}
              data-cut-id={cut.cutId}
              draggable
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || isImeComposingKeyEvent(e)) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectCut(cut.cutId);
                } else if (e.key === "ArrowLeft" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  e.preventDefault();
                  if (index > 0) onMoveCut(cut.cutId, -1);
                } else if (e.key === "ArrowRight" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  e.preventDefault();
                  if (index < layout.entries.length - 1) onMoveCut(cut.cutId, 1);
                }
              }}
              onDragStart={(e) => {
                setDraggingIndex(index);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(index));
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverIndex !== index) setDragOverIndex(index);
              }}
              onDragLeave={(e) => {
                if (
                  !e.currentTarget.contains(e.relatedTarget as Node | null) &&
                  dragOverIndex === index
                ) {
                  setDragOverIndex(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const rawFrom =
                  draggingIndex !== null && draggingIndex >= 0 && draggingIndex < cuts.length
                    ? draggingIndex
                    : parseStrictStoryboardDropIndex(
                        e.dataTransfer.getData("text/plain"),
                        cuts.length,
                      );
                if (rawFrom !== null && rawFrom !== index) {
                  onReorderCut(rawFrom, index);
                }
                setDraggingIndex(null);
                setDragOverIndex(null);
              }}
              onDragEnd={() => {
                setDraggingIndex(null);
                setDragOverIndex(null);
              }}
              onClick={() => onSelectCut(cut.cutId)}
              className={`flex shrink-0 cursor-pointer flex-col overflow-hidden rounded-[3px] border transition-colors ${
                settings.density === "compact" ? "w-[208px]" : "w-[252px]"
              } ${
                isDragOver
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] ring-1 ring-[var(--accent-focus)]"
                  : isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : isPlayingCut
                      ? "border-[var(--status-ok)] bg-[var(--bg-panel)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--accent-focus)]"
              }`}
            >
              {/* Card Header: Order, Code, Reorder Buttons */}
              <div className="flex h-[26px] shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5">
                <div className="flex min-w-0 items-center gap-1">
                  <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-[var(--text-secondary)]" />
                  <span className="shrink-0 rounded-[2px] bg-[var(--bg-canvas)] px-1 py-0 text-[10px] font-semibold tabular-nums text-[var(--text-secondary)]">
                    #{index + 1}
                  </span>
                  <span className="truncate text-[11px] font-bold text-[var(--text-primary)]">
                    {cut.cutCode}
                  </span>
                  <span
                    className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-semibold ${
                      visual.isFinalMedia
                        ? "bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
                        : "border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {visual.isFinalMedia ? "本番" : "仮絵"}
                  </span>
                  {activeVer && (
                    <span
                      data-testid={`cut-card-version-${cut.cutCode}`}
                      className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-semibold ${
                        cut.approvedVersionId === activeVer.versionId
                          ? "bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                          : "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      }`}
                    >
                      {activeVer.versionLabel}
                    </span>
                  )}
                  {cut.storyContext?.isFlashback && (
                    <span className="shrink-0 rounded-[2px] bg-[var(--tone-amber-bg-strong)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                      回想
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    data-testid={`cut-move-left-${cut.cutCode}`}
                    disabled={index === 0}
                    title="1つ前へ移動"
                    aria-label={`${cut.cutCode}を前へ移動`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveCut(cut.cutId, -1);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    data-testid={`cut-move-right-${cut.cutCode}`}
                    disabled={index === layout.entries.length - 1}
                    title="1つ後ろへ移動"
                    aria-label={`${cut.cutCode}を後ろへ移動`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveCut(cut.cutId, 1);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="カットを複製"
                    aria-label={`${cut.cutCode}を複製`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDuplicateCut(cut.cutId);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={cuts.length <= 1}
                    title="カットを削除"
                    aria-label={`${cut.cutCode}を削除`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveCut(cut.cutId);
                    }}
                    className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {/* Thumbnail + Time Range (100% theme-linked with opaque backing pills) */}
              <div
                data-testid={`cut-card-thumb-bg-${cut.cutCode}`}
                className="relative h-[108px] shrink-0 overflow-hidden bg-[var(--bg-canvas)]"
              >
                <img
                  src={visual.url}
                  alt={`${cut.cutCode} ${cut.title}`}
                  className="h-full w-full object-contain"
                />
                <span className="font-timecode absolute bottom-1 right-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow">
                  {formatShortTimestamp(startMs)}–{formatShortTimestamp(endMs)}
                </span>
                {cutOutOfRangeCount > 0 ? (
                  <span
                    data-testid={`cut-card-out-of-range-${cut.cutCode}`}
                    className="absolute left-1 top-1 overflow-hidden rounded-[2px] bg-[var(--bg-panel)] shadow"
                  >
                    <span className="inline-flex items-center gap-0.5 border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--btn-danger-fg)]">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      要確認 {cutOutOfRangeCount}
                    </span>
                  </span>
                ) : cutAnnotations.length > 0 ? (
                  <span
                    data-testid={`cut-card-annotations-${cut.cutCode}`}
                    className="absolute left-1 top-1 overflow-hidden rounded-[2px] bg-[var(--bg-panel)] shadow"
                  >
                    <span className="inline-flex items-center gap-0.5 border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                      <MessageSquare className="h-2.5 w-2.5" />
                      指示 {cutAnnotations.length}
                    </span>
                  </span>
                ) : null}
              </div>

              {/* Quick Duration Row */}
              <div className="flex shrink-0 items-center justify-between gap-1 border-y border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
                <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                  {cut.title}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    aria-label={`${cut.cutCode}を0.5秒短くする`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onNudgeDurationMs(cut.cutId, -500);
                    }}
                    className="h-[18px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    -0.5
                  </button>
                  <span
                    data-testid={`cut-card-duration-${cut.cutCode}`}
                    className="font-timecode min-w-[34px] text-center text-[10px] font-semibold text-[var(--tone-blue-fg)]"
                  >
                    {(durationMs / 1000).toFixed(1)}s
                  </span>
                  <button
                    type="button"
                    aria-label={`${cut.cutCode}を0.5秒長くする`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onNudgeDurationMs(cut.cutId, 500);
                    }}
                    className="h-[18px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    +0.5
                  </button>
                </div>
              </div>

              {/* Dialogue, Direction, Audio & Story Context Excerpt */}
              <div className="flex min-h-0 flex-1 flex-col justify-between gap-1 overflow-hidden p-2 text-[10px]">
                <div className="space-y-1 overflow-hidden">
                  <p className="truncate text-[var(--text-primary)]">
                    <span className="mr-1 text-[var(--text-secondary)]">台詞:</span>
                    {cut.dialogue.trim() || "（なし）"}
                  </p>
                  <p className="truncate text-[var(--text-secondary)]">
                    <span className="mr-1 text-[var(--text-secondary)]">指示:</span>
                    {cut.directionNotes.trim() || "（なし）"}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-1 pt-0.5 text-[10px]">
                  {cut.audioAttachment ? (
                    <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-[2px] bg-[var(--tone-emerald-bg-strong)] px-1.5 py-0.5 text-[var(--tone-emerald-fg)]">
                      <Volume2 className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{cut.audioAttachment.label}</span>
                    </span>
                  ) : (
                    <span className="text-[var(--text-secondary)]">音声なし</span>
                  )}
                  {cut.scriptLink && onJumpToScriptSource ? (
                    <button
                      type="button"
                      data-testid={`cut-card-script-source-${cut.cutCode}`}
                      title="このカットの脚本出典箇所へ戻る"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToScriptSource(cut.cutId);
                      }}
                      className={`inline-flex max-w-[116px] shrink-0 items-center gap-0.5 truncate rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold transition-colors ${
                        impactedScriptCutIds?.has(cut.cutId)
                          ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                          : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <BookOpen className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">
                        {impactedScriptCutIds?.has(cut.cutId)
                          ? "脚本改訂あり"
                          : `出典 ${sanitizeStripText(cut.storyContext?.scriptSceneId, 24) || "脚本"}`}
                      </span>
                    </button>
                  ) : cut.storyContext ? (
                    <span className="inline-flex max-w-[104px] shrink-0 items-center gap-0.5 truncate rounded-[2px] bg-[var(--tone-blue-bg)] px-1 py-0.5 text-[var(--tone-blue-fg)]">
                      <Clock className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{cut.storyContext.storyTimeLabel}</span>
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}

        {/* Empty Filter Notice */}
        {visibleEntries.length === 0 && layout.entries.length > 0 && (
          <div
            data-testid="strip-filter-empty"
            className="flex min-w-[220px] flex-col items-center justify-center gap-2 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-center text-[10px] text-[var(--text-secondary)]"
          >
            <span>現在の絞り込み条件に一致するカットはありません。</span>
            <button
              type="button"
              onClick={() => updateSettings(DEFAULT_STRIP_VIEW_SETTINGS)}
              className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              全件表示に戻す
            </button>
          </div>
        )}

        {/* Add Cut Card (Picture-First / No Script Required) */}
        <button
          type="button"
          data-testid="storyboard-add-cut-card"
          onClick={onAddPictureFirstCut}
          className="flex w-[148px] shrink-0 flex-col items-center justify-center gap-2 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-center text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ImagePlus className="h-5 w-5 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span className="font-semibold">絵からカット追加</span>
          <span className="text-[10px] leading-snug text-[var(--text-secondary)]">
            脚本なしでもすぐに新規カットを作成
          </span>
        </button>
      </div>
    </section>
  );
}
