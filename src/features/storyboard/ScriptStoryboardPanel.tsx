import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  FileText,
  FileUp,
  Link2,
  Lock,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Unlock,
  Upload,
  Users,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";
import {
  buildScriptBeatUsageMap,
  computeScriptRevisionImpacts,
  createSampleCafeScriptText,
  type ScriptCutApplyDecision,
  type ScriptDocument,
} from "./scriptStoryboardEngine";
import {
  collectScriptSpeakers,
  exportScriptBreakdownCsv,
  exportScriptBreakdownJson,
  exportScriptBreakdownMarkdown,
  filterScriptDocumentBeats,
  planScriptBreakdownImport,
  type ScriptBeatFilterKind,
  type ScriptImportDuplicatePolicy,
} from "./scriptStoryboardExport";
import type { StoryboardCut } from "./storyboardEngine";
import type { StoryboardHighlightedScriptTarget } from "./storyboardStore";

export type ScriptEditorSubMode = "structured" | "raw";

export interface ScriptStoryboardPanelProps {
  scriptDocument: ScriptDocument | null;
  cuts: readonly StoryboardCut[];
  selectedCutId: string | null;
  bibleEntries: readonly WorldBibleEntry[];
  highlightedTarget: StoryboardHighlightedScriptTarget | null;
  onImportScriptText: (
    rawText: string,
    options?: {
      title?: string;
      bibleEntries?: readonly WorldBibleEntry[];
      replaceExisting?: boolean;
    },
  ) => void;
  onReviseScriptText: (
    rawText: string,
    options?: {
      title?: string;
      bibleEntries?: readonly WorldBibleEntry[];
    },
  ) => void;
  onEditBeatText: (sceneId: string, beatId: string, nextText: string) => void;
  onEditSceneMeta: (sceneId: string, patch: { locationName?: string; timeOfDay?: string }) => void;
  onBindLocation: (sceneId: string, bibleEntryId?: string) => void;
  onBindCharacter: (sceneId: string, speakerName: string, bibleEntryId?: string) => void;
  onAutoBindBible: (bibleEntries: readonly WorldBibleEntry[]) => void;
  onAssignBeatsToNewCut: (
    sceneId: string,
    beatIds: readonly string[],
    bibleEntries: readonly WorldBibleEntry[],
  ) => void;
  onAssignBeatsToExistingCut: (
    cutId: string,
    sceneId: string,
    beatIds: readonly string[],
    bibleEntries: readonly WorldBibleEntry[],
  ) => void;
  onUnassignBeatFromCut: (cutId: string, beatId: string) => void;
  onSetCutDialogueApproved: (cutId: string, approved: boolean) => void;
  onApplyRevisionDecisions: (
    decisions: readonly ScriptCutApplyDecision[],
    bibleEntries: readonly WorldBibleEntry[],
  ) => void;
  onSelectCut: (cutId: string) => void;
  onJumpToCutSource: (cutId: string) => void;
  onClearHighlight: () => void;
}

interface CutDecisionUiState {
  decision: "apply" | "reject";
  allowOverwriteApproved: boolean;
}

export function ScriptStoryboardPanel({
  scriptDocument,
  cuts,
  selectedCutId,
  bibleEntries,
  highlightedTarget,
  onImportScriptText,
  onReviseScriptText,
  onEditBeatText,
  onEditSceneMeta,
  onBindLocation,
  onBindCharacter,
  onAutoBindBible,
  onAssignBeatsToNewCut,
  onAssignBeatsToExistingCut,
  onUnassignBeatFromCut,
  onSetCutDialogueApproved,
  onApplyRevisionDecisions,
  onSelectCut,
  onJumpToCutSource,
  onClearHighlight,
}: ScriptStoryboardPanelProps) {
  const [subMode, setSubMode] = useState<ScriptEditorSubMode>(
    scriptDocument ? "structured" : "raw",
  );
  const [draftTitle, setDraftTitle] = useState(scriptDocument?.title ?? "本編脚本");
  const [draftText, setDraftText] = useState(
    scriptDocument?.rawText ?? createSampleCafeScriptText(),
  );
  const [selectedBeatsByScene, setSelectedBeatsByScene] = useState<Record<string, string[]>>({});
  const [editingBeatKey, setEditingBeatKey] = useState<string | null>(null);
  const [editingBeatText, setEditingBeatText] = useState("");
  const [decisionMap, setDecisionMap] = useState<Record<string, CutDecisionUiState>>({});
  const [beatSearchQuery, setBeatSearchQuery] = useState("");
  const [beatKindFilter, setBeatKindFilter] = useState<ScriptBeatFilterKind>("all");
  const [beatSpeakerFilter, setBeatSpeakerFilter] = useState("");
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeText, setExchangeText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<ScriptImportDuplicatePolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!scriptDocument) return;
    setDraftTitle(scriptDocument.title);
    setDraftText(scriptDocument.rawText);
  }, [scriptDocument]);

  useEffect(() => {
    if (highlightedTarget && subMode === "raw") {
      setSubMode("structured");
    }
  }, [highlightedTarget, subMode]);

  const selectedCut = useMemo(
    () => cuts.find((c) => c.cutId === selectedCutId) ?? cuts[0] ?? null,
    [cuts, selectedCutId],
  );

  const locationBibleOptions = useMemo(() => {
    const locations = bibleEntries.filter((e) => e.kind === "location");
    const others = bibleEntries.filter((e) => e.kind !== "location");
    return [...locations, ...others];
  }, [bibleEntries]);

  const characterBibleOptions = useMemo(() => {
    const characters = bibleEntries.filter((e) => e.kind === "character");
    const others = bibleEntries.filter((e) => e.kind !== "character");
    return [...characters, ...others];
  }, [bibleEntries]);

  const bibleById = useMemo(
    () => new Map(bibleEntries.map((entry) => [entry.entryId, entry])),
    [bibleEntries],
  );

  const usageMap = useMemo(
    () => (scriptDocument ? buildScriptBeatUsageMap(scriptDocument, cuts) : {}),
    [scriptDocument, cuts],
  );

  const impactSummary = useMemo(
    () => (scriptDocument ? computeScriptRevisionImpacts(scriptDocument, cuts) : null),
    [scriptDocument, cuts],
  );

  const impactedCuts = impactSummary?.impactedCuts ?? [];
  const unusedBeats = impactSummary?.unusedBeats ?? [];

  // Synchronize default per-cut decisions whenever the set of impacted cuts changes.
  // Approved cuts ALWAYS default to "reject" (protection ON) and allowOverwriteApproved = false.
  useEffect(() => {
    setDecisionMap((prev) => {
      const next: Record<string, CutDecisionUiState> = {};
      for (const impact of impactedCuts) {
        const existing = prev[impact.cutId];
        if (existing) {
          next[impact.cutId] = existing;
        } else {
          next[impact.cutId] = {
            decision: impact.defaultSelectedForApply ? "apply" : "reject",
            allowOverwriteApproved: false,
          };
        }
      }
      return next;
    });
  }, [impactedCuts]);

  const linkedCuts = useMemo(() => {
    if (!scriptDocument) return [];
    return cuts.filter((c) => c.scriptLink?.scriptId === scriptDocument.scriptId);
  }, [cuts, scriptDocument]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        const cleanTitle = file.name.replace(/\.(txt|md|fountain)$/i, "") || "取込脚本";
        setDraftTitle(cleanTitle);
        setDraftText(reader.result);
        onImportScriptText(reader.result, {
          title: cleanTitle,
          bibleEntries,
          replaceExisting: true,
        });
        setSubMode("structured");
      }
    };
    reader.readAsText(file);
    event.target.value = "";
  };

  const handleLoadSample = () => {
    const sample = createSampleCafeScriptText();
    setDraftTitle("喫茶店と路地裏・サンプル脚本");
    setDraftText(sample);
    onImportScriptText(sample, {
      title: "喫茶店と路地裏・サンプル脚本",
      bibleEntries,
      replaceExisting: true,
    });
    setSubMode("structured");
  };

  const handleSaveRevision = () => {
    if (!draftText.trim()) return;
    onReviseScriptText(draftText, {
      title: draftTitle,
      bibleEntries,
    });
    setSubMode("structured");
  };

  const handleImportAsNew = () => {
    if (!draftText.trim()) return;
    onImportScriptText(draftText, {
      title: draftTitle,
      bibleEntries,
      replaceExisting: true,
    });
    setSubMode("structured");
  };

  const toggleBeatSelection = (sceneId: string, beatId: string) => {
    setSelectedBeatsByScene((prev) => {
      const current = prev[sceneId] ?? [];
      const exists = current.includes(beatId);
      return {
        ...prev,
        [sceneId]: exists ? current.filter((id) => id !== beatId) : [...current, beatId],
      };
    });
  };

  const clearSceneSelection = (sceneId: string) => {
    setSelectedBeatsByScene((prev) => {
      if (!prev[sceneId]?.length) return prev;
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
  };

  const setCutDecision = (cutId: string, patch: Partial<CutDecisionUiState>) => {
    setDecisionMap((prev) => {
      const current = prev[cutId] ?? { decision: "reject", allowOverwriteApproved: false };
      return {
        ...prev,
        [cutId]: {
          ...current,
          ...patch,
        },
      };
    });
  };

  const handleApplyAllDecisions = () => {
    const decisions: ScriptCutApplyDecision[] = impactedCuts.map((impact) => {
      const state = decisionMap[impact.cutId] ?? {
        decision: impact.defaultSelectedForApply ? "apply" : "reject",
        allowOverwriteApproved: false,
      };
      return {
        cutId: impact.cutId,
        decision: state.decision,
        allowOverwriteApproved: impact.isApprovedProtected ? state.allowOverwriteApproved : true,
        applyStageMeta: true,
      };
    });
    onApplyRevisionDecisions(decisions, bibleEntries);
  };

  const applySelectedCount = impactedCuts.filter((impact) => {
    const state = decisionMap[impact.cutId];
    if (!state) return impact.defaultSelectedForApply;
    if (state.decision !== "apply") return false;
    return !impact.isApprovedProtected || state.allowOverwriteApproved;
  }).length;

  const rejectSelectedCount = impactedCuts.length - applySelectedCount;
  const totalBeatsCount =
    scriptDocument?.scenes.reduce((sum, scene) => sum + scene.beats.length, 0) ?? 0;

  const availableSpeakers = useMemo(() => collectScriptSpeakers(scriptDocument), [scriptDocument]);

  const filteredResult = useMemo(
    () =>
      scriptDocument
        ? filterScriptDocumentBeats(scriptDocument, usageMap, {
            query: beatSearchQuery,
            kind: beatKindFilter,
            speaker: beatSpeakerFilter,
          })
        : null,
    [scriptDocument, usageMap, beatSearchQuery, beatKindFilter, beatSpeakerFilter],
  );

  const handleClearBeatFilters = () => {
    setBeatSearchQuery("");
    setBeatKindFilter("all");
    setBeatSpeakerFilter("");
  };

  const handleExportMarkdown = () => {
    if (!scriptDocument) {
      setExchangeFeedback({ kind: "error", text: "書き出す脚本がまだ取り込まれていません。" });
      return;
    }
    setExchangeText(exportScriptBreakdownMarkdown(scriptDocument, usageMap));
    setExchangeFeedback({ kind: "ok", text: "打ち合わせ向けの文書（Markdown）を書き出しました。" });
  };

  const handleExportCsv = () => {
    if (!scriptDocument) {
      setExchangeFeedback({ kind: "error", text: "書き出す脚本がまだ取り込まれていません。" });
      return;
    }
    setExchangeText(exportScriptBreakdownCsv(scriptDocument, usageMap));
    setExchangeFeedback({
      kind: "ok",
      text: "表計算ソフト向けの一覧表（CSV・UTF-8 BOM付・数式防御済）を書き出しました。",
    });
  };

  const handleExportJson = () => {
    if (!scriptDocument) {
      setExchangeFeedback({ kind: "error", text: "書き出す脚本がまだ取り込まれていません。" });
      return;
    }
    setExchangeText(exportScriptBreakdownJson(scriptDocument, usageMap));
    setExchangeFeedback({
      kind: "ok",
      text: "共有データ（JSON・内部識別子なし）を書き出しました。",
    });
  };

  const handleImportJson = () => {
    const plan = planScriptBreakdownImport(scriptDocument, exchangeText, duplicatePolicy);
    if (plan.error) {
      setExchangeFeedback({ kind: "error", text: plan.error });
      return;
    }
    if (plan.shouldApply && plan.rawText) {
      if (plan.mode === "revise" && scriptDocument) {
        onReviseScriptText(plan.rawText, { title: plan.title, bibleEntries });
      } else {
        onImportScriptText(plan.rawText, {
          title: plan.title,
          bibleEntries,
          replaceExisting: true,
        });
      }
      setSubMode("structured");
    }
    setExchangeFeedback({ kind: "ok", text: `取込完了: ${plan.summary}` });
  };

  return (
    <div
      data-testid="script-storyboard-panel"
      className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,text/plain,text/markdown"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Left Pane: Script Import / Structured Scenes / World Bible Binding / Beat Allocation */}
      <section
        data-testid="script-editor-pane"
        aria-label="脚本・場面構造と設定紐づけ"
        className="flex min-h-0 w-[55%] min-w-0 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-canvas)]"
      >
        {/* Left Pane Toolbar */}
        <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px]">
          <div className="flex min-w-0 items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate font-semibold text-[var(--text-primary)]">
              {scriptDocument ? scriptDocument.title : "脚本未取込"}
            </span>
            {scriptDocument && (
              <span
                data-testid="script-revision-badge"
                className="shrink-0 rounded-[2px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-1.5 py-0 text-[10px] font-bold tabular-nums text-[var(--tone-blue-fg)]"
              >
                rev.{scriptDocument.revisionNumber}
              </span>
            )}
            <div className="ml-1 flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                data-testid="script-submode-structured-btn"
                onClick={() => setSubMode("structured")}
                className={`h-[18px] rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                  subMode === "structured"
                    ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                構造化・割当
              </button>
              <button
                type="button"
                data-testid="script-submode-raw-btn"
                onClick={() => setSubMode("raw")}
                className={`h-[18px] rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                  subMode === "raw"
                    ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                原文編集・改訂
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="script-import-file-btn"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <FileUp className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>取込</span>
            </button>
            <button
              type="button"
              data-testid="script-load-sample-btn"
              onClick={handleLoadSample}
              className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Sparkles className="h-3 w-3 text-[var(--status-warn)]" />
              <span>サンプル</span>
            </button>
            {bibleEntries.length > 0 && scriptDocument && (
              <button
                type="button"
                data-testid="script-autobind-bible-btn"
                onClick={() => onAutoBindBible(bibleEntries)}
                title="場所・登場人物を既存の設定資料へ自動照合"
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Link2 className="h-3 w-3 text-[var(--status-ok)]" />
                <span>設定照合</span>
              </button>
            )}
            <button
              type="button"
              data-testid="script-exchange-toggle-btn"
              aria-expanded={exchangeOpen}
              onClick={() => setExchangeOpen((prev) => !prev)}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                exchangeOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              <span>書出・共有</span>
            </button>
          </div>
        </div>

        {/* Collapsible 3-Format Export & Safe JSON Import Drawer */}
        {exchangeOpen && (
          <div
            data-testid="script-exchange-drawer"
            className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="script-export-md-btn"
                  onClick={handleExportMarkdown}
                  className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>MD書出</span>
                </button>
                <button
                  type="button"
                  data-testid="script-export-csv-btn"
                  onClick={handleExportCsv}
                  className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>CSV書出</span>
                </button>
                <button
                  type="button"
                  data-testid="script-export-json-btn"
                  onClick={handleExportJson}
                  className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>JSON書出</span>
                </button>
                <button
                  type="button"
                  data-testid="script-import-json-btn"
                  onClick={handleImportJson}
                  className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  <span>JSON読込</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)]">重複時:</span>
                {(
                  [
                    { id: "skip", label: "スキップ" },
                    { id: "overwrite", label: "上書き" },
                    { id: "rename", label: "別名追加" },
                  ] as const
                ).map((opt) => {
                  const selected = duplicatePolicy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`script-dup-policy-${opt.id}`}
                      aria-pressed={selected}
                      onClick={() => setDuplicatePolicy(opt.id)}
                      className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                        selected
                          ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {exchangeFeedback && (
              <output
                data-testid="script-exchange-feedback"
                className={`block rounded-[2px] border px-2 py-1 text-[10px] ${
                  exchangeFeedback.kind === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
                }`}
              >
                {exchangeFeedback.text}
              </output>
            )}

            <textarea
              data-testid="script-exchange-textarea"
              aria-label="脚本分解データ（Markdown / CSV / JSON）"
              value={exchangeText}
              onChange={(e) => setExchangeText(e.currentTarget.value)}
              placeholder="書き出し結果、または読み込む JSON 共有データを貼り付け"
              rows={4}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
        )}

        {/* Highlight Banner when jumping from a Cut to Script Source */}
        {highlightedTarget && (
          <div
            data-testid="script-source-jump-banner"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-2.5 py-1 text-[10px] text-[var(--text-primary)]"
          >
            <span className="truncate font-medium">
              出典表示中:{" "}
              <strong>
                {cuts.find((c) => c.cutId === highlightedTarget.cutId)?.cutCode ?? "選択カット"}
              </strong>{" "}
              に紐づく場面・{highlightedTarget.beatIds.length}ビートを強調表示しています
            </span>
            <button
              type="button"
              onClick={onClearHighlight}
              className="flex h-[18px] items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-2.5 w-2.5" />
              解除
            </button>
          </div>
        )}

        {/* Left Pane Body */}
        {subMode === "raw" || !scriptDocument ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
            <div className="flex items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[10px]">
                <span className="shrink-0 font-semibold text-[var(--text-secondary)]">
                  脚本タイトル
                </span>
                <input
                  type="text"
                  data-testid="script-title-input"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="例: 第1話 喫茶店シーン"
                  className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>
              <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                書式: ○ 場所・時間帯 / 話者「セリフ」 / （ト書き）
              </span>
            </div>

            <textarea
              data-testid="script-raw-textarea"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={
                "○ 喫茶店・夕方\nアオイ「新しいコーヒー豆を試してみよう」\n（カウンター越しに笑顔を見せる）"
              }
              className="min-h-0 flex-1 resize-none rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            <div className="flex shrink-0 items-center justify-between gap-2">
              <span className="truncate text-[10px] text-[var(--text-secondary)]">
                {scriptDocument
                  ? `改訂保存すると rev.${scriptDocument.revisionNumber + 1} になり、割当済みカットへの差分が右ペインへ表示されます。`
                  : "テキストを解析して場面・話者・セリフ・ト書きを構造化します。"}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {scriptDocument && (
                  <button
                    type="button"
                    data-testid="script-import-new-btn"
                    onClick={handleImportAsNew}
                    className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <FileText className="h-3 w-3" />
                    <span>別脚本として新規取込</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="script-save-revision-btn"
                  disabled={!draftText.trim()}
                  onClick={scriptDocument ? handleSaveRevision : handleImportAsNew}
                  className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <RefreshCw className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>
                    {scriptDocument
                      ? `改訂を保存 (rev.${scriptDocument.revisionNumber + 1})`
                      : "場面・セリフを解析して取込"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
            {/* Compact Summary Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]">
              <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                <span>
                  全{" "}
                  <strong className="text-[var(--text-primary)]">
                    {scriptDocument.scenes.length}
                  </strong>{" "}
                  場面
                </span>
                <span>·</span>
                <span>
                  全 <strong className="text-[var(--text-primary)]">{totalBeatsCount}</strong>{" "}
                  ビート
                </span>
                <span>·</span>
                <span>
                  未使用{" "}
                  <strong
                    className={
                      unusedBeats.length > 0
                        ? "text-[var(--status-warn)]"
                        : "text-[var(--status-ok)]"
                    }
                  >
                    {unusedBeats.length}
                  </strong>{" "}
                  件
                </span>
              </div>
              <button
                type="button"
                data-testid="script-open-raw-editor-btn"
                onClick={() => setSubMode("raw")}
                className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Edit3 className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>原文を編集して改訂</span>
              </button>
            </div>

            {/* Beat Search / Kind / Speaker Filter Bar */}
            <div
              data-testid="script-beat-filter-bar"
              className="flex flex-wrap items-center gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
            >
              <div className="relative min-w-[140px] flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
                />
                <input
                  type="search"
                  data-testid="script-beat-search-input"
                  aria-label="セリフ・ト書き・場面を検索"
                  value={beatSearchQuery}
                  onChange={(e) => setBeatSearchQuery(e.currentTarget.value)}
                  placeholder="セリフ・ト書き・話者・場面で検索"
                  className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                {(
                  [
                    { id: "all", label: "すべて" },
                    { id: "dialogue", label: "セリフ" },
                    { id: "action", label: "ト書き" },
                    { id: "unused", label: "未割当" },
                  ] as const
                ).map((opt) => {
                  const selected = beatKindFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`script-beat-kind-filter-${opt.id}`}
                      aria-pressed={selected}
                      onClick={() => setBeatKindFilter(opt.id)}
                      className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors ${
                        selected
                          ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <select
                data-testid="script-beat-speaker-select"
                aria-label="話者で絞り込み"
                value={beatSpeakerFilter}
                onChange={(e) => setBeatSpeakerFilter(e.currentTarget.value)}
                className="h-[22px] max-w-[130px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
              >
                <option value="">すべての話者</option>
                {availableSpeakers.map((speaker) => (
                  <option key={speaker} value={speaker}>
                    {speaker}
                  </option>
                ))}
              </select>

              <span
                data-testid="script-beat-filter-count"
                className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                表示 {filteredResult?.matchedBeats ?? totalBeatsCount} /{" "}
                {filteredResult?.totalBeats ?? totalBeatsCount} 件
              </span>

              <button
                type="button"
                disabled={!filteredResult?.isFiltering}
                data-testid="script-beat-filter-clear-btn"
                onClick={handleClearBeatFilters}
                className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                解除
              </button>
            </div>

            {/* Scene Cards */}
            {filteredResult?.isFiltering && filteredResult.matchedBeats === 0 ? (
              <div
                data-testid="script-beat-filter-empty"
                className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-3 text-[10px] text-[var(--text-secondary)]"
              >
                <span>絞り込み条件に一致するセリフ・ト書きが見つかりませんでした。</span>
                <button
                  type="button"
                  onClick={handleClearBeatFilters}
                  className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  絞り込み条件を解除
                </button>
              </div>
            ) : (
              (
                filteredResult?.scenes ??
                scriptDocument.scenes.map((scene) => ({ scene, beats: scene.beats }))
              ).map(({ scene, beats: visibleBeats }) => {
                const selectedBeatIds = selectedBeatsByScene[scene.sceneId] ?? [];
                const isSceneHighlighted = highlightedTarget?.sceneId === scene.sceneId;
                const boundLocation = scene.locationBibleEntryId
                  ? bibleById.get(scene.locationBibleEntryId)
                  : undefined;

                return (
                  <div
                    key={scene.sceneId}
                    data-testid={`script-scene-card-${scene.sceneCode}`}
                    className={`overflow-hidden rounded-[3px] border bg-[var(--bg-panel)] ${
                      isSceneHighlighted
                        ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]/50"
                        : "border-[var(--border-default)]"
                    }`}
                  >
                    {/* Scene Heading + Location / Time / Bible Binding */}
                    <div className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-blue-fg)]">
                            {scene.sceneCode}
                          </span>
                          <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                            {scene.heading}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                          <input
                            type="text"
                            aria-label={`${scene.sceneCode} の場所`}
                            value={scene.locationName}
                            onChange={(e) =>
                              onEditSceneMeta(scene.sceneId, { locationName: e.target.value })
                            }
                            className="h-[20px] w-[112px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                            placeholder="場所"
                          />
                          <input
                            type="text"
                            aria-label={`${scene.sceneCode} の時間帯`}
                            value={scene.timeOfDay}
                            onChange={(e) =>
                              onEditSceneMeta(scene.sceneId, { timeOfDay: e.target.value })
                            }
                            className="h-[20px] w-[96px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                            placeholder="時間帯"
                          />
                        </div>
                      </div>

                      {/* World Bible Bindings Row */}
                      <div className="flex flex-wrap items-center gap-2 text-[10px]">
                        <label className="flex items-center gap-1">
                          <MapPin className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                          <span className="shrink-0 text-[var(--text-secondary)]">場所設定:</span>
                          <select
                            data-testid={`script-location-bible-select-${scene.sceneCode}`}
                            aria-label={`${scene.sceneCode} の場所設定資料`}
                            value={scene.locationBibleEntryId ?? ""}
                            onChange={(e) =>
                              onBindLocation(scene.sceneId, e.target.value || undefined)
                            }
                            className="h-[21px] max-w-[170px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                          >
                            <option value="">（未紐づけ）</option>
                            {locationBibleOptions.map((entry) => (
                              <option key={entry.entryId} value={entry.entryId}>
                                {entry.title}
                              </option>
                            ))}
                          </select>
                          {boundLocation && (
                            <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
                              設定連携済
                            </span>
                          )}
                        </label>

                        {scene.characterBindings.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Users className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                            {scene.characterBindings.map((binding) => (
                              <label
                                key={binding.speakerName}
                                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5"
                              >
                                <span className="font-semibold text-[var(--text-primary)]">
                                  {binding.speakerName}
                                </span>
                                <select
                                  data-testid={`script-char-bible-select-${scene.sceneCode}-${binding.speakerName}`}
                                  aria-label={`${binding.speakerName} の人物設定資料`}
                                  value={binding.bibleEntryId ?? ""}
                                  onChange={(e) =>
                                    onBindCharacter(
                                      scene.sceneId,
                                      binding.speakerName,
                                      e.target.value || undefined,
                                    )
                                  }
                                  className="h-[19px] max-w-[130px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)]"
                                >
                                  <option value="">（設定未紐づけ）</option>
                                  {characterBibleOptions.map((entry) => (
                                    <option key={entry.entryId} value={entry.entryId}>
                                      {entry.title}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Scene Beats List */}
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {visibleBeats.map((beat) => {
                        const assignedCuts = usageMap[beat.beatId] ?? [];
                        const isUnused = assignedCuts.length === 0;
                        const isChecked = selectedBeatIds.includes(beat.beatId);
                        const isHighlighted =
                          highlightedTarget?.sceneId === scene.sceneId &&
                          highlightedTarget.beatIds.includes(beat.beatId);
                        const isEditing = editingBeatKey === beat.beatId;
                        const speakerBible = beat.speakerBibleEntryId
                          ? bibleById.get(beat.speakerBibleEntryId)
                          : undefined;

                        return (
                          <div
                            key={beat.beatId}
                            data-testid={`script-beat-row-${beat.beatId}`}
                            className={`flex flex-col gap-1 px-2.5 py-1.5 text-[10px] transition-colors ${
                              isHighlighted
                                ? "bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                : isUnused
                                  ? "bg-[var(--status-warn)]/10"
                                  : "hover:bg-[var(--bg-hover)]/40"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 flex-1 items-start gap-1.5">
                                <input
                                  type="checkbox"
                                  aria-label={`${beat.text} を選択`}
                                  checked={isChecked}
                                  onChange={() => toggleBeatSelection(scene.sceneId, beat.beatId)}
                                  className="mt-0.5 shrink-0"
                                />
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <span
                                      className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-semibold ${
                                        beat.kind === "dialogue"
                                          ? "border border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                                          : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                      }`}
                                    >
                                      {beat.kind === "dialogue"
                                        ? beat.speakerName || "セリフ"
                                        : "ト書き"}
                                    </span>
                                    {speakerBible && (
                                      <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-0 text-[10px] font-medium text-[var(--tone-emerald-fg)]">
                                        {speakerBible.title}
                                      </span>
                                    )}
                                    {isHighlighted && (
                                      <span
                                        data-testid="script-beat-highlighted-badge"
                                        className="rounded-[2px] bg-[var(--accent-focus)] px-1 py-0 text-[10px] font-bold text-[var(--accent-on-solid)]"
                                      >
                                        出典箇所
                                      </span>
                                    )}
                                    {isUnused ? (
                                      <span
                                        data-testid={`script-beat-unused-badge-${beat.beatId}`}
                                        className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                                      >
                                        未使用
                                      </span>
                                    ) : (
                                      assignedCuts.map((ref) => (
                                        <span
                                          key={ref.cutId}
                                          className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] font-semibold text-[var(--text-primary)]"
                                        >
                                          <button
                                            type="button"
                                            data-testid={`script-beat-jump-cut-${beat.beatId}-${ref.cutId}`}
                                            title={`割当済みカット ${ref.cutCode} へ移動`}
                                            aria-label={`割当済みカット ${ref.cutCode} へ移動`}
                                            onClick={() => onSelectCut(ref.cutId)}
                                            className="inline-flex items-center gap-0.5 hover:text-[var(--accent-focus)]"
                                          >
                                            <ArrowRight className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                                            <span>{ref.cutCode}へ移動</span>
                                          </button>
                                          {ref.dialogueApproved && (
                                            <Lock className="h-2.5 w-2.5 text-[var(--status-warn)]" />
                                          )}
                                          <button
                                            type="button"
                                            title={`${ref.cutCode} との割当を解除`}
                                            aria-label={`${ref.cutCode} との割当を解除`}
                                            onClick={() =>
                                              onUnassignBeatFromCut(ref.cutId, beat.beatId)
                                            }
                                            className="ml-0.5 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                                          >
                                            ×
                                          </button>
                                        </span>
                                      ))
                                    )}
                                    {beat.revisionNumber > 1 && (
                                      <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                                        rev.{beat.revisionNumber}
                                      </span>
                                    )}
                                  </div>

                                  {isEditing ? (
                                    <div className="flex items-center gap-1 pt-0.5">
                                      <input
                                        type="text"
                                        data-testid={`script-beat-inline-input-${beat.beatId}`}
                                        value={editingBeatText}
                                        onChange={(e) => setEditingBeatText(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter" && editingBeatText.trim()) {
                                            onEditBeatText(
                                              scene.sceneId,
                                              beat.beatId,
                                              editingBeatText,
                                            );
                                            setEditingBeatKey(null);
                                          } else if (e.key === "Escape") {
                                            setEditingBeatKey(null);
                                          }
                                        }}
                                        className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        data-testid={`script-beat-inline-save-${beat.beatId}`}
                                        onClick={() => {
                                          if (editingBeatText.trim()) {
                                            onEditBeatText(
                                              scene.sceneId,
                                              beat.beatId,
                                              editingBeatText,
                                            );
                                          }
                                          setEditingBeatKey(null);
                                        }}
                                        className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)]"
                                      >
                                        <Check className="h-2.5 w-2.5" />
                                        改訂保存
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingBeatKey(null)}
                                        className="h-[22px] rounded-[2px] px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                      >
                                        取消
                                      </button>
                                    </div>
                                  ) : (
                                    <p className="break-words text-[11px] leading-snug text-[var(--text-primary)]">
                                      {beat.kind === "dialogue"
                                        ? `「${beat.text}」`
                                        : `（${beat.text}）`}
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* Quick Per-Beat Actions */}
                              {!isEditing && (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid={`script-beat-edit-btn-${beat.beatId}`}
                                    title="このセリフ・ト書きを直接改訂"
                                    onClick={() => {
                                      setEditingBeatKey(beat.beatId);
                                      setEditingBeatText(beat.text);
                                    }}
                                    className="h-[20px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                  >
                                    改訂
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`script-beat-create-cut-${beat.beatId}`}
                                    title="このビートから新規カットを作成"
                                    onClick={() =>
                                      onAssignBeatsToNewCut(
                                        scene.sceneId,
                                        [beat.beatId],
                                        bibleEntries,
                                      )
                                    }
                                    className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                  >
                                    <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                                    <span>新規カット</span>
                                  </button>
                                  {selectedCut &&
                                    (() => {
                                      const alreadyAssignedToSelected = assignedCuts.some(
                                        (ref) => ref.cutId === selectedCut.cutId,
                                      );
                                      if (alreadyAssignedToSelected) {
                                        return (
                                          <button
                                            type="button"
                                            disabled
                                            data-testid={`script-beat-assign-selected-${beat.beatId}`}
                                            title={`すでに選択中カット ${selectedCut.cutCode} へ割り当て済みです（二重割当防止）`}
                                            className="flex h-[20px] cursor-not-allowed items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                                          >
                                            <Check className="h-2.5 w-2.5" />
                                            <span>{selectedCut.cutCode} 割当済</span>
                                          </button>
                                        );
                                      }
                                      const hasOtherCutAssignment = assignedCuts.length > 0;
                                      const actionLabel = hasOtherCutAssignment
                                        ? `${selectedCut.cutCode}へ追加割当`
                                        : `${selectedCut.cutCode}へ割当`;
                                      return (
                                        <button
                                          type="button"
                                          data-testid={`script-beat-assign-selected-${beat.beatId}`}
                                          title={`現在選択中のカット ${selectedCut.cutCode} へ割り当て（割当済みカットへの移動は左の移動ボタンを使用）`}
                                          onClick={() =>
                                            onAssignBeatsToExistingCut(
                                              selectedCut.cutId,
                                              scene.sceneId,
                                              [beat.beatId],
                                              bibleEntries,
                                            )
                                          }
                                          className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)]/60 bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] enabled:hover:brightness-110"
                                        >
                                          <Plus className="h-2.5 w-2.5" />
                                          <span>{actionLabel}</span>
                                        </button>
                                      );
                                    })()}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Multi-Beat Batch Assignment Footer */}
                    {selectedBeatIds.length > 0 && (
                      <div className="flex items-center justify-between gap-2 border-t border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px]">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {scene.sceneCode} で {selectedBeatIds.length} ビート選択中
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onAssignBeatsToNewCut(scene.sceneId, selectedBeatIds, bibleEntries);
                              clearSceneSelection(scene.sceneId);
                            }}
                            className="flex h-[21px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Plus className="h-3 w-3" />
                            <span>まとめて新規カット作成</span>
                          </button>
                          {selectedCut && (
                            <button
                              type="button"
                              onClick={() => {
                                onAssignBeatsToExistingCut(
                                  selectedCut.cutId,
                                  scene.sceneId,
                                  selectedBeatIds,
                                  bibleEntries,
                                );
                                clearSceneSelection(scene.sceneId);
                              }}
                              className="h-[21px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              {selectedCut.cutCode} へ割当
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      {/* Right Pane: Revision Diffs, Per-Cut Accept/Reject, Protected Cuts, Unused Beats & Provenance */}
      <aside
        data-testid="script-impact-pane"
        aria-label="改訂差分・影響カット採否と未使用ビート"
        className="flex min-h-0 w-[45%] min-w-0 flex-col overflow-hidden bg-[var(--bg-panel)]"
      >
        <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px]">
          <span className="truncate font-semibold text-[var(--text-primary)]">
            改訂差分・カット別採否＆未使用箇所
          </span>
          <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
            <span
              data-testid="script-impact-count-pill"
              className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-bold ${
                impactedCuts.length > 0
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              影響 {impactedCuts.length}カット
            </span>
            <span
              data-testid="script-unused-count-pill"
              className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-bold ${
                unusedBeats.length > 0
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              未使用 {unusedBeats.length}件
            </span>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
          {/* Section A: Impacted Cuts & Per-Cut Accept/Reject */}
          <div data-testid="script-revision-impacts-section" className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-bold text-[var(--text-primary)]">
                1. 脚本改訂の影響を受けるカット（カット単位で採否選択）
              </h3>
              {impactedCuts.length > 0 && (
                <span className="text-[10px] text-[var(--text-muted)]">独自演出指示は自動保護</span>
              )}
            </div>

            {impactedCuts.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                  <span>未反映の脚本改訂はありません</span>
                </div>
                <p className="mt-1">
                  左ペインでセリフ・ト書き・舞台を改訂すると、影響するカットの変更前後差分と保護状態がここに一覧表示されます。
                </p>
              </div>
            ) : (
              <>
                {/* Apply Decisions Bar — kept at top of diff list so directors can confirm without scrolling */}
                <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px]">
                  <span className="text-[var(--text-primary)]">
                    反映 <strong>{applySelectedCount}</strong> 件 ／ 見送り{" "}
                    <strong>{rejectSelectedCount}</strong> 件
                  </span>
                  <button
                    type="button"
                    data-testid="script-apply-decisions-btn"
                    onClick={handleApplyAllDecisions}
                    className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2.5 text-[10px] font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <CheckCircle2 className="h-3 w-3 text-[var(--status-ok)]" />
                    <span>選択した採否を確定して反映</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {impactedCuts.map((impact) => {
                    const decisionState = decisionMap[impact.cutId] ?? {
                      decision: impact.defaultSelectedForApply ? "apply" : "reject",
                      allowOverwriteApproved: false,
                    };
                    const isApply = decisionState.decision === "apply";

                    return (
                      <div
                        key={impact.cutId}
                        data-testid={`script-impact-card-${impact.cutCode}`}
                        className={`space-y-1.5 rounded-[3px] border p-2 text-[10px] ${
                          impact.isApprovedProtected
                            ? "border-[var(--status-warn)]/60 bg-[var(--bg-surface)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        {/* Cut Impact Header */}
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectCut(impact.cutId)}
                              className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
                            >
                              {impact.cutCode}
                            </button>
                            <span className="truncate font-semibold text-[var(--text-primary)]">
                              {impact.cutTitle}
                            </span>
                            <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                              {impact.sceneCode} · rev.{impact.syncedRevision} → rev.
                              {impact.latestRevision}
                            </span>
                          </div>
                          <button
                            type="button"
                            data-testid={`script-impact-jump-source-${impact.cutCode}`}
                            onClick={() => onJumpToCutSource(impact.cutId)}
                            className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                          >
                            出典へ戻る
                          </button>
                        </div>

                        {/* Protection Badges */}
                        {(impact.isApprovedProtected || impact.hasCustomDirectionNotes) && (
                          <div className="flex flex-wrap items-center gap-1">
                            {impact.isApprovedProtected && (
                              <span
                                data-testid={`script-impact-protected-badge-${impact.cutCode}`}
                                className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-amber-fg)]"
                              >
                                <Lock className="h-2.5 w-2.5" />
                                承認済み保護（初期見送り）
                              </span>
                            )}
                            {impact.hasCustomDirectionNotes && (
                              <span
                                data-testid={`script-impact-direction-protected-badge-${impact.cutCode}`}
                                className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                              >
                                <ShieldCheck className="h-2.5 w-2.5" />
                                独自演出指示あり（上書き保護）
                              </span>
                            )}
                          </div>
                        )}

                        {/* Before vs After Diffs */}
                        <div className="space-y-1">
                          {impact.diffs.map((diff) => (
                            <div
                              key={diff.field}
                              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
                            >
                              <div className="mb-0.5 text-[10px] font-bold text-[var(--text-secondary)]">
                                {diff.labelJa}の変更
                              </div>
                              <div className="grid grid-cols-1 gap-1 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                                <div className="rounded-[2px] border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/12 px-1.5 py-0.5 text-[var(--text-secondary)] line-through">
                                  {diff.before}
                                </div>
                                <ArrowRight className="hidden h-3 w-3 shrink-0 text-[var(--text-muted)] sm:block" />
                                <div className="rounded-[2px] border border-[var(--status-ok)]/40 bg-[var(--status-ok)]/15 px-1.5 py-0.5 font-medium text-[var(--text-primary)]">
                                  {diff.after}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Preserved Direction Notes Preview */}
                        {impact.hasCustomDirectionNotes && (
                          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)]">
                            <span className="font-semibold text-[var(--status-ok)]">
                              保持される演出指示:
                            </span>{" "}
                            {impact.currentDirectionNotes}
                          </div>
                        )}

                        {/* Per-Cut Accept / Reject Toggle */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                            <button
                              type="button"
                              data-testid={`script-decision-apply-${impact.cutCode}`}
                              onClick={() => setCutDecision(impact.cutId, { decision: "apply" })}
                              className={`h-[20px] rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                                isApply
                                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              このカットへ反映
                            </button>
                            <button
                              type="button"
                              data-testid={`script-decision-reject-${impact.cutCode}`}
                              onClick={() =>
                                setCutDecision(impact.cutId, {
                                  decision: "reject",
                                  allowOverwriteApproved: false,
                                })
                              }
                              className={`h-[20px] rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                                !isApply
                                  ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              見送り（現状維持）
                            </button>
                          </div>

                          {impact.isApprovedProtected && isApply && (
                            <label className="flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-[var(--status-warn)]">
                              <input
                                type="checkbox"
                                data-testid={`script-allow-overwrite-approved-${impact.cutCode}`}
                                checked={decisionState.allowOverwriteApproved}
                                onChange={(e) =>
                                  setCutDecision(impact.cutId, {
                                    allowOverwriteApproved: e.target.checked,
                                  })
                                }
                              />
                              <span>承認済みセリフの上書きを明示許可</span>
                            </label>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Section B: Unused Script Beats */}
          <div data-testid="script-unused-beats-section" className="space-y-1.5">
            <h3 className="flex items-center gap-1 text-[10px] font-bold text-[var(--text-primary)]">
              <AlertTriangle className="h-3 w-3 text-[var(--status-warn)]" />
              <span>2. 未割当（未使用）の脚本箇所（{unusedBeats.length}件）</span>
            </h3>
            {unusedBeats.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--status-ok)]">
                すべてのセリフ・ト書きが絵コンテへ割り当てられています。
              </div>
            ) : (
              <div className="space-y-1">
                {unusedBeats.map((entry) => (
                  <div
                    key={entry.beat.beatId}
                    data-testid={`script-unused-item-${entry.beat.beatId}`}
                    className="flex items-start justify-between gap-2 rounded-[3px] border border-[var(--status-warn)]/45 bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded-[2px] bg-[var(--bg-canvas)] px-1 py-0 text-[10px] font-bold text-[var(--text-secondary)]">
                          {entry.sceneCode}
                        </span>
                        <span className="text-[10px] font-semibold text-[var(--accent-focus)]">
                          {entry.beat.kind === "dialogue"
                            ? entry.beat.speakerName || "セリフ"
                            : "ト書き"}
                        </span>
                        {entry.isNewInLatestRevision && (
                          <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0 text-[10px] font-bold text-[var(--btn-danger-fg)]">
                            新規追加
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[10px] text-[var(--text-primary)]">
                        {entry.beat.kind === "dialogue"
                          ? `「${entry.beat.text}」`
                          : `（${entry.beat.text}）`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onAssignBeatsToNewCut(entry.sceneId, [entry.beat.beatId], bibleEntries)
                      }
                      className="flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                      <span>カット作成</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section C: Linked Cuts Provenance & Approval Protection Controls */}
          <div data-testid="script-linked-cuts-section" className="space-y-1.5">
            <h3 className="text-[10px] font-bold text-[var(--text-primary)]">
              3. 割当済みカットの承認保護・出典ジャンプ（{linkedCuts.length}カット）
            </h3>
            {linkedCuts.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--text-muted)]">
                左ペインのセリフ・ト書きからカットへ割り当てると、ここで承認保護と出典ジャンプを管理できます。
              </div>
            ) : (
              <div className="space-y-1">
                {linkedCuts.map((cut) => {
                  const link = cut.scriptLink;
                  if (!link) return null;
                  const scene = scriptDocument?.scenes.find((s) => s.sceneId === link.sceneId);
                  const isApproved = Boolean(link.dialogueApproved || cut.approvedVersionId);

                  return (
                    <div
                      key={cut.cutId}
                      data-testid={`script-linked-cut-row-${cut.cutCode}`}
                      className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-[var(--text-primary)]">
                            {cut.cutCode}
                          </span>
                          <span className="truncate text-[var(--text-secondary)]">
                            {scene?.sceneCode ?? "別場面"} · {link.beatIds.length}ビート · rev.
                            {link.syncedRevision}
                          </span>
                        </div>
                        <p className="truncate text-[10px] text-[var(--text-muted)]">
                          {cut.dialogue || "（セリフなし）"}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`script-toggle-approve-${cut.cutCode}`}
                          onClick={() =>
                            onSetCutDialogueApproved(cut.cutId, !link.dialogueApproved)
                          }
                          title={
                            isApproved
                              ? "承認済みセリフ保護中（クリックでセリフ保護を切替）"
                              : "セリフを承認済み保護にする"
                          }
                          className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-semibold ${
                            isApproved
                              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {isApproved ? (
                            <Lock className="h-2.5 w-2.5" />
                          ) : (
                            <Unlock className="h-2.5 w-2.5" />
                          )}
                          <span>{isApproved ? "承認保護" : "未承認"}</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`script-jump-source-${cut.cutCode}`}
                          onClick={() => onJumpToCutSource(cut.cutId)}
                          className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          出典へ戻る
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
