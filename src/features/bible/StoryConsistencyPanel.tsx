import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  FileText,
  GitBranch,
  HelpCircle,
  Lock,
  Plus,
  Redo2,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import type { BibleVersionDocument } from "./bibleVersionEngine";
import { extractTimelineCuts, type ShotCastingDocument } from "./shotCastingEngine";
import {
  BENCHMARK_LICENSE_META,
  type BenchmarkLicenseStatus,
  CONSISTENCY_CATEGORY_META,
  CONSISTENCY_CATEGORY_ORDER,
  type ConsistencyFinding,
  compareSourceIntegrity,
  evaluateConsistencyBenchmark,
  getScopedComparisonRecords,
  getScopedConsistencyDrafts,
  hasConsistencyConfigured,
  runStoryConsistencyCheck,
  type SourceIntegritySnapshot,
} from "./storyConsistencyEngine";
import {
  type ConsistencyDispositionFilter,
  type ConsistencyExportFormat,
  type ConsistencyImportPolicy,
  DISPOSITION_LABEL_JA,
  exportConsistencyContent,
  filterConsistencyFindings,
  formatConsistencyImportSummary,
  planConsistencyDecisionImport,
} from "./storyConsistencyExport";
import {
  applyStoryConsistencyBenchmarkDemo,
  LICENSED_CONSISTENCY_SAMPLE_ID,
  LICENSED_CONSISTENCY_SAMPLE_TITLE,
} from "./storyConsistencyPresets";
import {
  type ConsistencyKindFilter,
  storyConsistencyActions,
  useStoryConsistencyState,
} from "./storyConsistencyStore";
import type { StoryPointPhase, StoryTimelineDocument } from "./storyTimelineEngine";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

export interface StoryConsistencyPanelProps {
  context: WorldBibleContext;
  visibleEntries: readonly WorldBibleEntry[];
  castingDocument: ShotCastingDocument;
  versionDocument: BibleVersionDocument;
  timelineDocument: StoryTimelineDocument;
  timeline: TimelineSnapshotDto_Serialize | null;
  onJumpToArticle: (entryId: string) => void;
  onJumpToCastingCut: (clipId: string, sceneId: string | null) => void;
  onJumpToVersion: (entryId: string | null) => void;
  onJumpToTimelineEvent: (
    eventId: string | null,
    phase: StoryPointPhase | null,
    clipId: string | null,
  ) => void;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]";

const EXPORT_FORMAT_META: Record<
  ConsistencyExportFormat,
  { readonly label: string; readonly ext: string; readonly mime: string }
> = {
  markdown: { label: "Markdown", ext: "md", mime: "text/markdown;charset=utf-8" },
  csv: { label: "CSV", ext: "csv", mime: "text/csv;charset=utf-8" },
  json: { label: "JSON", ext: "json", mime: "application/json;charset=utf-8" },
};

const SELECT_FIELD_CLASS =
  "mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none";

export function StoryConsistencyPanel({
  context,
  visibleEntries,
  castingDocument,
  versionDocument,
  timelineDocument,
  timeline,
  onJumpToArticle,
  onJumpToCastingCut,
  onJumpToVersion,
  onJumpToTimelineEvent,
}: StoryConsistencyPanelProps) {
  const consistencyState = useStoryConsistencyState();
  const {
    document: doc,
    scopeKey,
    activeSubView,
    kindFilter,
    categoryFilter,
    selectedFindingKey,
    recheckCount,
    lastIntegritySummaryJa,
  } = consistencyState;

  const [exceptionReasonDraft, setExceptionReasonDraft] = useState("");
  const [decisionNoteDraft, setDecisionNoteDraft] = useState("");
  const [actionFeedback, setActionFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // Search & disposition filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [dispositionFilter, setDispositionFilter] = useState<ConsistencyDispositionFilter>("all");

  // Report export & JSON decision share drawer state
  const [showExchangeDrawer, setShowExchangeDrawer] = useState(false);
  const [exportFormat, setExportFormat] = useState<ConsistencyExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<ConsistencyImportPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  // Manual draft add form state
  const [showAddDraftForm, setShowAddDraftForm] = useState(false);
  const [draftCutId, setDraftCutId] = useState("");
  const [draftCutTitle, setDraftCutTitle] = useState("");
  const [draftSpeakerId, setDraftSpeakerId] = useState("");
  const [draftDialogue, setDraftDialogue] = useState("");
  const [draftActionNote, setDraftActionNote] = useState("");
  const [draftCostume, setDraftCostume] = useState("");
  const [draftSeason, setDraftSeason] = useState("");
  const [draftVisualNote, setDraftVisualNote] = useState("");

  // Evaluation comparison form state
  const [evalSampleTitle, setEvalSampleTitle] = useState(LICENSED_CONSISTENCY_SAMPLE_TITLE);
  const [evalLicenseStatus, setEvalLicenseStatus] = useState<BenchmarkLicenseStatus>("licensed");
  const [evalLicenseNote, setEvalLicenseNote] = useState(
    "使用許可済みオリジナル見本（外部送信なし・ローカル完結）",
  );
  const [evalManualMissed, setEvalManualMissed] = useState("2");
  const [evalManualFp, setEvalManualFp] = useState("1");
  const [evalManualReviewMin, setEvalManualReviewMin] = useState("22");
  const [evalManualFixMin, setEvalManualFixMin] = useState("14");
  const [evalAssistedMissed, setEvalAssistedMissed] = useState("0");
  const [evalAssistedFp, setEvalAssistedFp] = useState("1");
  const [evalAssistedReviewMin, setEvalAssistedReviewMin] = useState("8");
  const [evalAssistedFixMin, setEvalAssistedFixMin] = useState("11");
  const [evalMemo, setEvalMemo] = useState("");
  const [evalFormError, setEvalFormError] = useState<string | null>(null);

  const lastSnapshotRef = useRef<SourceIntegritySnapshot | null>(null);

  const timelineCuts = useMemo(
    () => extractTimelineCuts(timeline, castingDocument.manualCuts, context.projectId),
    [timeline, castingDocument.manualCuts, context.projectId],
  );

  const scopedDrafts = useMemo(() => getScopedConsistencyDrafts(doc, scopeKey), [doc, scopeKey]);

  const scopedRecords = useMemo(() => getScopedComparisonRecords(doc, scopeKey), [doc, scopeKey]);

  const sampleMeta = doc.sampleMetaByScope[scopeKey] ?? null;

  const isConfigured = useMemo(() => hasConsistencyConfigured(doc, scopeKey), [doc, scopeKey]);

  const characterEntries = useMemo(
    () => visibleEntries.filter((e) => e.kind === "character"),
    [visibleEntries],
  );

  const checkResult = useMemo(
    () =>
      runStoryConsistencyCheck({
        document: doc,
        scopeKey,
        context,
        visibleEntries,
        castingDoc: castingDocument,
        versionDoc: versionDocument,
        timelineDoc: timelineDocument,
        timelineCuts,
      }),
    [
      doc,
      scopeKey,
      context,
      visibleEntries,
      castingDocument,
      versionDocument,
      timelineDocument,
      timelineCuts,
    ],
  );

  const evaluationReport = useMemo(
    () => evaluateConsistencyBenchmark(scopedRecords, sampleMeta),
    [scopedRecords, sampleMeta],
  );

  const filterResult = useMemo(
    () =>
      filterConsistencyFindings(checkResult.allFindings, {
        kindFilter,
        categoryFilter,
        dispositionFilter,
        query: searchQuery,
      }),
    [checkResult.allFindings, kindFilter, categoryFilter, dispositionFilter, searchQuery],
  );

  const filteredFindings = filterResult.filtered;

  const exportPreview = useMemo(
    () => (showExchangeDrawer ? exportConsistencyContent(exportFormat, filteredFindings) : ""),
    [exportFormat, filteredFindings, showExchangeDrawer],
  );

  const selectedFinding = useMemo(() => {
    if (selectedFindingKey) {
      const exact = filteredFindings.find((f) => f.findingKey === selectedFindingKey);
      if (exact) return exact;
      const inAll = checkResult.allFindings.find((f) => f.findingKey === selectedFindingKey);
      if (inAll && filteredFindings.length === 0) return inAll;
    }
    return filteredFindings[0] ?? checkResult.allFindings[0] ?? null;
  }, [filteredFindings, checkResult.allFindings, selectedFindingKey]);

  const handleClearFilters = () => {
    setSearchQuery("");
    setDispositionFilter("all");
    storyConsistencyActions.setKindFilter("all");
    storyConsistencyActions.setCategoryFilter("all");
  };

  const handleCopyExport = async () => {
    try {
      await navigator.clipboard.writeText(exportPreview);
      setExchangeFeedback({
        tone: "ok",
        text: `${EXPORT_FORMAT_META[exportFormat].label} レポートをコピーしました。`,
      });
    } catch {
      setExchangeFeedback({
        tone: "error",
        text: "コピーに失敗しました。プレビューから選択してください。",
      });
    }
  };

  const handleDownloadExport = () => {
    const meta = EXPORT_FORMAT_META[exportFormat];
    const blob = new Blob([exportPreview], { type: meta.mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `consistency-report.${meta.ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setExchangeFeedback({
      tone: "ok",
      text: `${meta.label} ファイル（consistency-report.${meta.ext}）を保存しました。`,
    });
  };

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setImportJsonText(text);
      setExchangeFeedback({
        tone: "ok",
        text: `ファイル「${file.name}」を読み込みました。「判断を反映」を押してください。`,
      });
    } catch {
      setExchangeFeedback({
        tone: "error",
        text: "ファイルの読み込みに失敗しました。",
      });
    }
  };

  const handleRunImport = () => {
    const plan = planConsistencyDecisionImport({
      rawJson: importJsonText,
      allFindings: checkResult.allFindings,
      policy: importPolicy,
    });
    if (!plan.ok) {
      setExchangeFeedback({ tone: "error", text: plan.errorMessage });
      return;
    }
    for (const act of plan.actions) {
      if (act.type === "set_exception") {
        storyConsistencyActions.registerIntentionalException({
          findingKey: act.findingKey,
          cutTitle: act.cutTitle,
          category: act.category,
          reason: act.reason,
        });
      } else if (act.type === "set_decision") {
        if (act.replacedExisting) {
          storyConsistencyActions.removeIntentionalException(act.findingKey);
        }
        storyConsistencyActions.setFindingDecision({
          findingKey: act.findingKey,
          status: act.status,
          note: act.note,
        });
      } else {
        storyConsistencyActions.removeIntentionalException(act.findingKey);
        storyConsistencyActions.clearFindingDecision(act.findingKey);
      }
    }
    setExchangeFeedback({
      tone: "ok",
      text: formatConsistencyImportSummary(plan.stats),
    });
  };

  const handleLoadBenchmarkDemo = () => {
    applyStoryConsistencyBenchmarkDemo(context);
    setActionFeedback({
      tone: "ok",
      text: "使用許可済みの回想検証見本（4種不一致・設定不足・カット例外・比較評価）を読み込みました",
    });
  };

  const handleRecheck = () => {
    const before = lastSnapshotRef.current ?? checkResult.integritySnapshot;
    const fresh = runStoryConsistencyCheck({
      document: doc,
      scopeKey,
      context,
      visibleEntries,
      castingDoc: castingDocument,
      versionDoc: versionDocument,
      timelineDoc: timelineDocument,
      timelineCuts,
    });
    const diff = compareSourceIntegrity(before, fresh.integritySnapshot);
    lastSnapshotRef.current = fresh.integritySnapshot;
    storyConsistencyActions.markRecheckCompleted(diff.summaryJa);
    setActionFeedback({
      tone: diff.unchanged ? "ok" : "error",
      text: diff.summaryJa,
    });
  };

  const handleRegisterException = (finding: ConsistencyFinding) => {
    const res = storyConsistencyActions.registerIntentionalException({
      findingKey: finding.findingKey,
      cutTitle: finding.evidence.cutTitle,
      category: finding.category,
      reason: exceptionReasonDraft,
    });
    if (!res.ok) {
      setActionFeedback({ tone: "error", text: res.errorJa ?? "理由を入力してください" });
      return;
    }
    setExceptionReasonDraft("");
    setActionFeedback({
      tone: "ok",
      text: "意図的な例外として除外しました。再確認しても脚本や絵は変更されず除外が維持されます。",
    });
  };

  const handleRemoveException = (finding: ConsistencyFinding) => {
    storyConsistencyActions.removeIntentionalException(finding.findingKey);
    setActionFeedback({
      tone: "ok",
      text: "意図的例外を解除しました。再び検査対象として評価されます。",
    });
  };

  const handleSetDecision = (
    finding: ConsistencyFinding,
    status: "deferred" | "acknowledged_for_manual_fix",
  ) => {
    storyConsistencyActions.setFindingDecision({
      findingKey: finding.findingKey,
      status,
      note: decisionNoteDraft,
    });
    setDecisionNoteDraft("");
    setActionFeedback({
      tone: "ok",
      text:
        status === "deferred"
          ? "指摘を保留にしました（脚本や絵は変更していません）"
          : "指摘を確認済みにしました（修正は該当画面で人が行います）",
    });
  };

  const handleSaveManualDraft = () => {
    const chosenCut = timelineCuts.find((c) => c.clipId === draftCutId);
    const clipId = chosenCut?.clipId || `manual_cut_${Date.now().toString(36)}`;
    const cutTitle = draftCutTitle.trim() || chosenCut?.clipName || "";
    if (!cutTitle) {
      setActionFeedback({ tone: "error", text: "カット名を入力または選択してください" });
      return;
    }
    const speaker = characterEntries.find((c) => c.entryId === draftSpeakerId);
    storyConsistencyActions.upsertDraft({
      clipId,
      cutTitle,
      speakerEntryId: speaker?.entryId ?? null,
      speakerFallbackName: speaker?.title ?? "",
      dialogueText: draftDialogue,
      actionNote: draftActionNote,
      depictedCostume: draftCostume,
      depictedSeason: draftSeason,
      visualNote: draftVisualNote,
    });
    setShowAddDraftForm(false);
    setDraftCutId("");
    setDraftCutTitle("");
    setDraftDialogue("");
    setDraftActionNote("");
    setDraftCostume("");
    setDraftSeason("");
    setDraftVisualNote("");
    setActionFeedback({ tone: "ok", text: `検査対象カット「${cutTitle}」を保存しました` });
  };

  const handleRecordComparison = () => {
    setEvalFormError(null);
    const activeSampleId = sampleMeta?.sampleId ?? LICENSED_CONSISTENCY_SAMPLE_ID;
    const res = storyConsistencyActions.recordComparisonResult({
      sampleId: activeSampleId,
      sampleTitle: evalSampleTitle.trim() || sampleMeta?.title || LICENSED_CONSISTENCY_SAMPLE_TITLE,
      licenseStatus: evalLicenseStatus,
      licenseNote: evalLicenseNote,
      manualMissedCount: Number(evalManualMissed),
      manualFalsePositiveCount: Number(evalManualFp),
      manualReviewMinutes: Number(evalManualReviewMin),
      manualFixMinutes: Number(evalManualFixMin),
      assistedMissedCount: Number(evalAssistedMissed),
      assistedFalsePositiveCount: Number(evalAssistedFp),
      assistedReviewMinutes: Number(evalAssistedReviewMin),
      assistedFixMinutes: Number(evalAssistedFixMin),
      assistedEvidenceTraceableCount: checkResult.contradictionSuspects.length,
      assistedTotalEvaluatedFindings:
        checkResult.contradictionSuspects.length + checkResult.blockedUntraceableCount,
      directorMemo: evalMemo,
    });
    if (!res.ok) {
      setEvalFormError(res.errorJa ?? "比較評価を記録できませんでした");
      return;
    }
    setEvalMemo("");
    setActionFeedback({
      tone: "ok",
      text: "使用許可済み同一見本の比較評価を記録し、採否判定を更新しました",
    });
  };

  const verdictStyle =
    evaluationReport.verdict === "adopt"
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : evaluationReport.verdict === "conditional_adopt"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";

  return (
    <div
      data-testid="story-consistency-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Panel Sub-Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-[var(--accent-focus)]" />
            <span>セリフ・行動と設定・年表の整合性検査</span>
          </div>

          <div
            role="tablist"
            aria-label="整合性検査の表示切替"
            className="flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5 text-[10px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSubView === "findings"}
              data-testid="consistency-subtab-findings"
              onClick={() => storyConsistencyActions.setActiveSubView("findings")}
              className={`inline-flex items-center gap-1 rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeSubView === "findings"
                  ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <ShieldAlert className="h-3 w-3" />
              <span>検査・指摘一覧</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSubView === "cuts"}
              data-testid="consistency-subtab-cuts"
              onClick={() => storyConsistencyActions.setActiveSubView("cuts")}
              className={`inline-flex items-center gap-1 rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeSubView === "cuts"
                  ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FileText className="h-3 w-3" />
              <span>検査対象カット ({scopedDrafts.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSubView === "evaluation"}
              data-testid="consistency-subtab-evaluation"
              onClick={() => storyConsistencyActions.setActiveSubView("evaluation")}
              className={`inline-flex items-center gap-1 rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeSubView === "evaluation"
                  ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Scale className="h-3 w-3" />
              <span>比較評価・採否 ({scopedRecords.length})</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="consistency-integrity-badge"
            className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
          >
            <Lock className="h-3 w-3" />
            <span>非破壊・自動改変ゼロ</span>
          </span>

          {isConfigured && (
            <>
              <button
                type="button"
                data-testid="consistency-undo-btn"
                disabled={consistencyState.past.length === 0}
                onClick={() => storyConsistencyActions.undo()}
                aria-label="直前の判断を元に戻す"
                title="直前の判断・例外操作を元に戻す"
                className={`inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="consistency-redo-btn"
                disabled={consistencyState.future.length === 0}
                onClick={() => storyConsistencyActions.redo()}
                aria-label="取り消した判断をやり直す"
                title="取り消した判断・例外操作をやり直す"
                className={`inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
                <span>やり直す</span>
              </button>
              <button
                type="button"
                data-testid="consistency-exchange-toggle-btn"
                aria-expanded={showExchangeDrawer}
                onClick={() => {
                  setShowExchangeDrawer((prev) => !prev);
                  setExchangeFeedback(null);
                }}
                className={`inline-flex h-[26px] items-center gap-1 rounded-[3px] border px-2 text-[10px] font-semibold transition-colors ${
                  showExchangeDrawer
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Download className="h-3 w-3" />
                <span>レポート・共有</span>
              </button>
              <button
                type="button"
                data-testid="consistency-recheck-btn"
                onClick={handleRecheck}
                className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <RefreshCw className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>再確認{recheckCount > 0 ? ` (${recheckCount}回済)` : ""}</span>
              </button>
            </>
          )}

          <button
            type="button"
            data-testid="consistency-load-demo-btn"
            onClick={handleLoadBenchmarkDemo}
            className="inline-flex h-[26px] items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
          >
            <Sparkles className="h-3 w-3" />
            <span>検証見本を読み込む</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      {isConfigured && (
        <div
          data-testid="consistency-kpi-strip"
          className="grid shrink-0 grid-cols-2 gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] sm:grid-cols-4"
        >
          <div className="rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5">
            <div className="text-[10px] font-semibold text-[var(--btn-danger-fg)]">
              矛盾の疑い（根拠あり）
            </div>
            <div
              data-testid="consistency-count-contradictions"
              className="mt-0.5 text-[15px] font-bold tabular-nums text-[var(--btn-danger-fg)]"
            >
              {checkResult.contradictionSuspects.length} 件
            </div>
          </div>
          <div className="rounded-[4px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2.5 py-1.5">
            <div className="text-[10px] font-semibold text-[var(--tone-blue-fg)]">
              設定不足（判断保留）
            </div>
            <div
              data-testid="consistency-count-missing"
              className="mt-0.5 text-[15px] font-bold tabular-nums text-[var(--tone-blue-fg)]"
            >
              {checkResult.missingSettings.length} 件
            </div>
          </div>
          <div className="rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-1.5">
            <div className="text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
              意図的例外（除外・尊重）
            </div>
            <div
              data-testid="consistency-count-excluded"
              className="mt-0.5 text-[15px] font-bold tabular-nums text-[var(--tone-emerald-fg)]"
            >
              {checkResult.excludedByException.length} 件
            </div>
          </div>
          <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              根拠追跡可能率・不変性
            </div>
            <div
              data-testid="consistency-traceable-ratio"
              className="mt-0.5 text-[15px] font-bold tabular-nums text-[var(--text-primary)]"
            >
              {checkResult.evidenceTraceablePercent}% · 改変 0
            </div>
          </div>
        </div>
      )}

      {actionFeedback && (
        <div
          data-testid="consistency-feedback-banner"
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] font-medium ${
            actionFeedback.tone === "ok"
              ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
          }`}
        >
          <span>{actionFeedback.text}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="rounded-[2px] px-1.5 py-0.5 text-[10px] underline"
          >
            閉じる
          </button>
        </div>
      )}

      {/* Empty State for Projects Not Using Consistency Check */}
      {!isConfigured ? (
        <div
          data-testid="consistency-empty-state"
          className="flex flex-1 items-center justify-center overflow-auto p-6"
        >
          <div className="w-full max-w-2xl rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-6">
            <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--text-primary)]">
              <ShieldCheck className="h-5 w-5 text-[var(--accent-focus)]" />
              <span>セリフ・行動と設定・年表の整合性検査（任意機能）</span>
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              回想構成や複数話の映像・物語制作で、「出会う前の知識」「口調」「衣装」「季節」の食い違いを、設定資料・採用版・作中時系列年表を根拠に照合できます。設定不足と矛盾の疑いを分けて提示し、意図的例外を除外でき、再確認時も脚本や絵を指示なしで一切変更しません。
            </p>
            <p className="mt-2 text-[11px] text-[var(--text-secondary)]">
              単発動画や商品紹介など整合性検査を使わない作品では、このまま従来の編集作業をそのまま続けられます。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="consistency-empty-load-demo-btn"
                onClick={handleLoadBenchmarkDemo}
                className="inline-flex items-center gap-1.5 rounded-[4px] bg-[var(--accent-focus)] px-3.5 py-2 text-[12px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
              >
                <Sparkles className="h-4 w-4" />
                <span>使用許可済みの検証見本を読み込んで試す</span>
              </button>
              <button
                type="button"
                data-testid="consistency-empty-add-cut-btn"
                onClick={() => {
                  storyConsistencyActions.setActiveSubView("cuts");
                  setShowAddDraftForm(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-4 w-4 text-[var(--accent-focus)]" />
                <span>自分のカットを手動で追加する</span>
              </button>
            </div>
          </div>
        </div>
      ) : activeSubView === "findings" ? (
        /* SUB-VIEW 1: Findings List + Evidence & Human Decision Detail */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: `すべて (${checkResult.allFindings.length})` },
                  {
                    id: "contradiction_suspect",
                    label: `矛盾の疑い (${checkResult.contradictionSuspects.length})`,
                  },
                  {
                    id: "missing_setting",
                    label: `設定不足・保留 (${checkResult.missingSettings.length})`,
                  },
                  {
                    id: "excluded_exception",
                    label: `意図的例外 (${checkResult.excludedByException.length})`,
                  },
                ] as readonly { readonly id: ConsistencyKindFilter; readonly label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`consistency-filter-kind-${tab.id}`}
                  onClick={() => storyConsistencyActions.setKindFilter(tab.id)}
                  className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                    kindFilter === tab.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="consistency-filter-cat-all"
                onClick={() => storyConsistencyActions.setCategoryFilter("all")}
                className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                  categoryFilter === "all"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                全観点
              </button>
              {CONSISTENCY_CATEGORY_ORDER.map((cat) => {
                const meta = CONSISTENCY_CATEGORY_META[cat];
                return (
                  <button
                    key={cat}
                    type="button"
                    data-testid={`consistency-filter-cat-${cat}`}
                    onClick={() => storyConsistencyActions.setCategoryFilter(cat)}
                    className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                      categoryFilter === cat
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {meta.shortLabelJa}
                  </button>
                );
              })}
            </div>

            {/* Keyword Search + Disposition Filter Row */}
            <div
              data-testid="consistency-search-bar"
              className="flex w-full flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
            >
              <div className="relative flex min-w-[200px] max-w-[300px] flex-1 items-center">
                <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
                <input
                  type="text"
                  data-testid="consistency-search-input"
                  aria-label="指摘をキーワード検索"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="見出し・説明・カット名・設定名で検索…"
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <select
                data-testid="consistency-disposition-filter"
                aria-label="対応状況で絞り込む"
                value={dispositionFilter}
                onChange={(e) =>
                  setDispositionFilter(e.target.value as ConsistencyDispositionFilter)
                }
                className="h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="all">全対応状況</option>
                <option value="open">未対応</option>
                <option value="deferred">保留（判断待ち）</option>
                <option value="acknowledged_for_manual_fix">確認済み（手動修正予定）</option>
                <option value="intentional_exception">意図的例外（除外）</option>
              </select>

              <span
                data-testid="consistency-filter-count"
                className={`inline-flex h-[22px] items-center rounded-[3px] border px-1.5 text-[10px] font-medium tabular-nums ${
                  filterResult.isFiltering
                    ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                表示 {filterResult.filteredCount} / {filterResult.totalCount} 件
              </span>

              {filterResult.isFiltering && (
                <button
                  type="button"
                  data-testid="consistency-filter-clear-btn"
                  onClick={handleClearFilters}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3 w-3" />
                  <span>条件解除</span>
                </button>
              )}
            </div>

            {/* Collapsible Report Export & JSON Decision Share Drawer */}
            {showExchangeDrawer && (
              <div
                data-testid="consistency-exchange-drawer"
                className="grid w-full gap-2.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 lg:grid-cols-2"
              >
                {/* Export Column */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1">
                      {(["markdown", "csv", "json"] as const).map((fmt) => {
                        const active = exportFormat === fmt;
                        return (
                          <button
                            key={fmt}
                            type="button"
                            data-testid={`consistency-export-format-${fmt}`}
                            aria-pressed={active}
                            onClick={() => {
                              setExportFormat(fmt);
                              setExchangeFeedback(null);
                            }}
                            className={`h-[22px] rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                              active
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {EXPORT_FORMAT_META[fmt].label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="consistency-export-copy-btn"
                        onClick={() => void handleCopyExport()}
                        className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>コピー</span>
                      </button>
                      <button
                        type="button"
                        data-testid="consistency-export-download-btn"
                        onClick={handleDownloadExport}
                        className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Download className="h-3 w-3" />
                        <span>保存</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    data-testid="consistency-export-preview"
                    readOnly
                    aria-label="検査レポートのプレビュー"
                    rows={4}
                    value={exportPreview}
                    className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] focus:outline-none"
                  />
                </div>

                {/* JSON Decision Import Column */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <label className="inline-flex items-center gap-1.5 text-[10px] font-medium text-[var(--text-secondary)]">
                      <span>重複時の扱い</span>
                      <select
                        data-testid="consistency-import-policy"
                        value={importPolicy}
                        onChange={(e) => setImportPolicy(e.target.value as ConsistencyImportPolicy)}
                        className="h-[22px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      >
                        <option value="skip">既存判断を維持（スキップ）</option>
                        <option value="overwrite">上書き</option>
                        <option value="open_only">未対応のみ反映</option>
                      </select>
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        ref={importFileInputRef}
                        type="file"
                        accept=".json,application/json"
                        onChange={(e) => void handleImportFileChange(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        data-testid="consistency-import-file-btn"
                        onClick={() => importFileInputRef.current?.click()}
                        className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Upload className="h-3 w-3" />
                        <span>ファイル</span>
                      </button>
                      <button
                        type="button"
                        data-testid="consistency-import-submit-btn"
                        onClick={handleRunImport}
                        className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <span>判断を反映</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    data-testid="consistency-import-input"
                    aria-label="取り込む判断共有 JSON"
                    rows={4}
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    placeholder="shitateya-consistency-decisions v1 の JSON を貼り付け、または「ファイル」から選択…"
                    className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>

                {exchangeFeedback && (
                  <div
                    data-testid="consistency-exchange-feedback"
                    role={exchangeFeedback.tone === "error" ? "alert" : "status"}
                    className={`rounded-[4px] border px-2.5 py-1.5 text-[10px] font-medium lg:col-span-2 ${
                      exchangeFeedback.tone === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {exchangeFeedback.text}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Main 2-Pane Split */}
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(320px,430px)_1fr]">
            {/* Left: Findings List */}
            <div
              data-testid="consistency-findings-list"
              className="flex min-h-0 flex-col gap-1.5 overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 lg:border-r lg:border-b-0"
            >
              {filteredFindings.length === 0 ? (
                <div className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]">
                  <div>現在の絞り込み条件に該当する指摘はありません。</div>
                  {filterResult.isFiltering && (
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <X className="h-3 w-3" />
                      <span>絞り込み条件を解除</span>
                    </button>
                  )}
                </div>
              ) : (
                filteredFindings.map((finding) => {
                  const catMeta = CONSISTENCY_CATEGORY_META[finding.category];
                  const isSelected = selectedFinding?.findingKey === finding.findingKey;
                  const isExcluded = finding.disposition === "intentional_exception";
                  const isMissing = finding.kind === "missing_setting";
                  return (
                    <button
                      key={finding.findingKey}
                      type="button"
                      data-testid={`consistency-finding-item-${finding.category}`}
                      onClick={() => storyConsistencyActions.selectFinding(finding.findingKey)}
                      className={`w-full rounded-[4px] border p-2.5 text-left transition-colors ${
                        isSelected
                          ? "border-[var(--accent-focus)] bg-[var(--bg-active)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`inline-flex items-center rounded-[2px] border px-1.5 py-0.5 text-[10px] font-bold ${
                              isExcluded
                                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                                : isMissing
                                  ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                                  : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            }`}
                          >
                            {isExcluded
                              ? "意図的例外"
                              : isMissing
                                ? "設定不足（保留）"
                                : "矛盾の疑い"}
                          </span>
                          <span
                            className={`inline-flex items-center rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${catMeta.badgeClass}`}
                          >
                            {catMeta.labelJa}
                          </span>
                        </div>
                        <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                          {DISPOSITION_LABEL_JA[finding.disposition]}
                        </span>
                      </div>
                      <div className="mt-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        {finding.titleJa}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>カット: {finding.evidence.cutTitle}</span>
                        {finding.evidence.versionLabel && (
                          <span>版: {finding.evidence.versionLabel}</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Right: Selected Finding Evidence & Human Decision Detail */}
            <div
              data-testid="consistency-finding-detail"
              className="min-h-0 overflow-y-auto bg-[var(--bg-canvas)] p-3.5"
            >
              {!selectedFinding ? (
                <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-5 text-[12px] text-[var(--text-secondary)]">
                  左の一覧から指摘を選ぶと、根拠の設定・採用版・作中時点と例外判断の操作が表示されます。
                </div>
              ) : (
                <div className="mx-auto flex max-w-4xl flex-col gap-3">
                  {/* Finding Header */}
                  <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[10px] font-bold ${
                          selectedFinding.disposition === "intentional_exception"
                            ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                            : selectedFinding.kind === "missing_setting"
                              ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                              : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        }`}
                      >
                        {selectedFinding.disposition === "intentional_exception" ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : selectedFinding.kind === "missing_setting" ? (
                          <HelpCircle className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        <span>
                          {selectedFinding.disposition === "intentional_exception"
                            ? "意図的例外として除外済み"
                            : selectedFinding.kind === "missing_setting"
                              ? "設定不足（矛盾と区別して保留）"
                              : "矛盾の疑い（根拠あり）"}
                        </span>
                      </span>
                      <span
                        className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-semibold ${
                          CONSISTENCY_CATEGORY_META[selectedFinding.category].badgeClass
                        }`}
                      >
                        {CONSISTENCY_CATEGORY_META[selectedFinding.category].labelJa}
                      </span>
                      <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)]">
                        状態: {DISPOSITION_LABEL_JA[selectedFinding.disposition]}
                      </span>
                    </div>

                    <h3 className="mt-2 text-[14px] font-bold text-[var(--text-primary)]">
                      {selectedFinding.titleJa}
                    </h3>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedFinding.detailJa}
                    </p>
                  </div>

                  {/* Evidence Chain & 4-Way Jump Back */}
                  <div
                    data-testid="consistency-evidence-card"
                    className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[12px] font-bold text-[var(--text-primary)]">
                        根拠の照合元（該当カット・設定・採用版・作中時点）
                      </h4>
                      <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                        クリックで根拠画面へそのまま戻れます
                      </span>
                    </div>

                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                          該当カット（セリフ・描写の引用）
                        </div>
                        <div className="mt-1 text-[12px] font-semibold text-[var(--text-primary)]">
                          {selectedFinding.evidence.cutTitle}
                        </div>
                        <div className="mt-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px] text-[var(--text-primary)]">
                          「{selectedFinding.evidence.quotedSourceJa}」
                        </div>
                        <button
                          type="button"
                          data-testid="consistency-jump-cut-btn"
                          onClick={() =>
                            onJumpToCastingCut(
                              selectedFinding.evidence.cutId,
                              selectedFinding.evidence.sceneId,
                            )
                          }
                          className="mt-2 inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Clapperboard className="h-3 w-3 text-[var(--accent-focus)]" />
                          <span>該当カットへ戻る</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>

                      <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                          根拠の設定・採用版・作中時点
                        </div>
                        <dl className="mt-1 space-y-1 text-[11px]">
                          <div className="flex items-baseline justify-between gap-2">
                            <dt className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
                              設定資料:
                            </dt>
                            <dd className="text-right font-semibold text-[var(--text-primary)]">
                              {selectedFinding.evidence.entryTitle ?? "未登録"}
                            </dd>
                          </div>
                          <div className="flex items-baseline justify-between gap-2">
                            <dt className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
                              採用版:
                            </dt>
                            <dd className="text-right font-semibold text-[var(--text-primary)]">
                              {selectedFinding.evidence.versionLabel ?? "未設定"}
                            </dd>
                          </div>
                          <div className="flex items-baseline justify-between gap-2">
                            <dt className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
                              作中時点:
                            </dt>
                            <dd className="text-right font-semibold text-[var(--text-primary)]">
                              {selectedFinding.evidence.storyPointLabelJa ?? "未確定"}
                            </dd>
                          </div>
                        </dl>
                        <div className="mt-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px] text-[var(--text-primary)]">
                          {selectedFinding.evidence.ruleBasisJa}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {selectedFinding.evidence.entryId && (
                        <button
                          type="button"
                          data-testid="consistency-jump-article-btn"
                          onClick={() =>
                            selectedFinding.evidence.entryId &&
                            onJumpToArticle(selectedFinding.evidence.entryId)
                          }
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <BookOpen className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                          <span>根拠の設定へ</span>
                        </button>
                      )}
                      {selectedFinding.evidence.entryId && (
                        <button
                          type="button"
                          data-testid="consistency-jump-version-btn"
                          onClick={() => onJumpToVersion(selectedFinding.evidence.entryId)}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <GitBranch className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                          <span>採用版へ</span>
                        </button>
                      )}
                      {selectedFinding.evidence.eventId && (
                        <button
                          type="button"
                          data-testid="consistency-jump-timeline-btn"
                          onClick={() =>
                            onJumpToTimelineEvent(
                              selectedFinding.evidence.eventId,
                              selectedFinding.evidence.phase,
                              selectedFinding.evidence.cutId,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <CalendarClock className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                          <span>年表の時点へ</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Advisory Fix Memo (Never Auto-Applied) */}
                  <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--text-primary)]">
                      <ClipboardCheck className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      <span>修正の参考メモ（自動適用しません・人が確認して手動で直します）</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedFinding.advisoryFixMemoJa}
                    </p>
                  </div>

                  {/* Human Decision & Intentional Exception Controls */}
                  <div
                    data-testid="consistency-decision-panel"
                    className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
                  >
                    <h4 className="text-[12px] font-bold text-[var(--text-primary)]">
                      監督の判断・意図的例外の管理
                    </h4>

                    {selectedFinding.exceptionSource === "shot_casting_508" ? (
                      <div className="mt-2 rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] p-2.5 text-[11px] text-[var(--tone-emerald-fg)]">
                        <div className="font-semibold">
                          場面割り当てのカット固有例外として尊重中
                        </div>
                        <div className="mt-1">理由: {selectedFinding.exceptionReason}</div>
                        <button
                          type="button"
                          onClick={() =>
                            onJumpToCastingCut(
                              selectedFinding.evidence.cutId,
                              selectedFinding.evidence.sceneId,
                            )
                          }
                          className="mt-2 inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Clapperboard className="h-3 w-3" />
                          <span>場面割り当てで例外を確認する</span>
                        </button>
                      </div>
                    ) : selectedFinding.exceptionSource === "director_rule" ? (
                      <div className="mt-2 rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] p-2.5 text-[11px] text-[var(--tone-emerald-fg)]">
                        <div className="font-semibold">
                          意図的な例外として除外済み（再確認時も維持されます）
                        </div>
                        <div className="mt-1">除外理由: {selectedFinding.exceptionReason}</div>
                        <button
                          type="button"
                          data-testid="consistency-remove-exception-btn"
                          onClick={() => handleRemoveException(selectedFinding)}
                          className="mt-2 inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <span>意図的例外を解除して再評価対象に戻す</span>
                        </button>
                      </div>
                    ) : (
                      <div className="mt-2 space-y-2.5">
                        <div>
                          <label
                            htmlFor="consistency-exception-reason"
                            className="block text-[11px] font-semibold text-[var(--text-primary)]"
                          >
                            意図的な例外として除外する理由（演出意図など）
                          </label>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            <input
                              id="consistency-exception-reason"
                              data-testid="consistency-exception-reason-input"
                              type="text"
                              value={exceptionReasonDraft}
                              onChange={(e) => setExceptionReasonDraft(e.target.value)}
                              placeholder="例: 夢の中の回想演出として意図的に現在衣装を混ぜている"
                              className="min-w-[220px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                            />
                            <button
                              type="button"
                              data-testid="consistency-register-exception-btn"
                              onClick={() => handleRegisterException(selectedFinding)}
                              className="inline-flex items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>意図的例外として除外</span>
                            </button>
                          </div>
                        </div>

                        <div className="border-t border-[var(--border-subtle)] pt-2">
                          <label
                            htmlFor="consistency-decision-note"
                            className="block text-[11px] font-semibold text-[var(--text-primary)]"
                          >
                            保留・確認メモ（任意）
                          </label>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <input
                              id="consistency-decision-note"
                              type="text"
                              value={decisionNoteDraft}
                              onChange={(e) => setDecisionNoteDraft(e.target.value)}
                              placeholder="例: 脚本会議で言い回しを確認してから手動修正"
                              className="min-w-[220px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
                            />
                            <button
                              type="button"
                              data-testid="consistency-defer-btn"
                              onClick={() => handleSetDecision(selectedFinding, "deferred")}
                              className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--tone-amber-fg)] hover:opacity-90"
                            >
                              保留にする
                            </button>
                            <button
                              type="button"
                              data-testid="consistency-ack-btn"
                              onClick={() =>
                                handleSetDecision(selectedFinding, "acknowledged_for_manual_fix")
                              }
                              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              確認済み（手動修正予定）
                            </button>
                          </div>
                          {selectedFinding.decisionNote && (
                            <div className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
                              記録済みメモ: {selectedFinding.decisionNote}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Integrity Footer */}
                  <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text-primary)]">不変性確認: </span>
                    <span>{lastIntegritySummaryJa}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : activeSubView === "cuts" ? (
        /* SUB-VIEW 2: Inspection Cut Drafts (Read-only overview + explicit manual add) */
        <div
          data-testid="consistency-cuts-view"
          className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-3.5"
        >
          <div className="mx-auto flex max-w-5xl flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-bold text-[var(--text-primary)]">
                  検査対象のカット・セリフ・描写一覧
                </h3>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  整合性検査はこれらの内容を読み取り専用で照合します。再確認しても指示なしで書き換わりません。
                </p>
              </div>
              <button
                type="button"
                data-testid="consistency-add-draft-toggle-btn"
                onClick={() => setShowAddDraftForm((v) => !v)}
                className="inline-flex items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>検査対象カットを手動追加</span>
              </button>
            </div>

            {showAddDraftForm && (
              <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5">
                <h4 className="text-[12px] font-bold text-[var(--text-primary)]">
                  新しい検査対象カットを登録（手動入力）
                </h4>
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="consistency-draft-cut-select"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      既存カットから選択（任意）
                    </label>
                    <select
                      id="consistency-draft-cut-select"
                      value={draftCutId}
                      onChange={(e) => {
                        setDraftCutId(e.target.value);
                        const found = timelineCuts.find((c) => c.clipId === e.target.value);
                        if (found && !draftCutTitle) setDraftCutTitle(found.clipName);
                      }}
                      className={SELECT_FIELD_CLASS}
                    >
                      <option value="">新規カットとして登録</option>
                      {timelineCuts.map((c) => (
                        <option key={c.clipId} value={c.clipId}>
                          {c.clipName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-draft-cut-title"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      カット名（必須）
                    </label>
                    <input
                      id="consistency-draft-cut-title"
                      type="text"
                      value={draftCutTitle}
                      onChange={(e) => setDraftCutTitle(e.target.value)}
                      placeholder="例: C06 回想：出航前の見送り"
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-draft-speaker"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      話し手（人物設定）
                    </label>
                    <select
                      id="consistency-draft-speaker"
                      value={draftSpeakerId}
                      onChange={(e) => setDraftSpeakerId(e.target.value)}
                      className={SELECT_FIELD_CLASS}
                    >
                      <option value="">未選択</option>
                      {characterEntries.map((c) => (
                        <option key={c.entryId} value={c.entryId}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-draft-costume"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      描写上の衣装
                    </label>
                    <input
                      id="consistency-draft-costume"
                      type="text"
                      value={draftCostume}
                      onChange={(e) => setDraftCostume(e.target.value)}
                      placeholder="例: 港湾警備隊の濃紺制服"
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-draft-season"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      描写上の季節・天候
                    </label>
                    <input
                      id="consistency-draft-season"
                      type="text"
                      value={draftSeason}
                      onChange={(e) => setDraftSeason(e.target.value)}
                      placeholder="例: 秋（10月・雨上がり）"
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-draft-visual"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      映像・背景メモ
                    </label>
                    <input
                      id="consistency-draft-visual"
                      type="text"
                      value={draftVisualNote}
                      onChange={(e) => setDraftVisualNote(e.target.value)}
                      placeholder="例: 石畳に軒先灯が映る"
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="consistency-draft-dialogue"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      セリフ
                    </label>
                    <textarea
                      id="consistency-draft-dialogue"
                      rows={2}
                      value={draftDialogue}
                      onChange={(e) => setDraftDialogue(e.target.value)}
                      placeholder="例: 私は今夜も旧区画を巡回します。"
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="consistency-draft-action"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      行動・ト書き
                    </label>
                    <input
                      id="consistency-draft-action"
                      type="text"
                      value={draftActionNote}
                      onChange={(e) => setDraftActionNote(e.target.value)}
                      placeholder="例: 真鍮の合図灯を掲げて路地へ入る。"
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddDraftForm(false)}
                    className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    data-testid="consistency-save-draft-btn"
                    onClick={handleSaveManualDraft}
                    className="rounded-[3px] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                  >
                    保存して検査対象へ加える
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5">
              {scopedDrafts.map((draft) => {
                const speakerName =
                  visibleEntries.find((e) => e.entryId === draft.speakerEntryId)?.title ??
                  (draft.speakerFallbackName || "未指定");
                return (
                  <div
                    key={draft.draftId}
                    className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-[12px] text-[var(--text-primary)]">
                        {draft.cutTitle}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          話し手: {speakerName}
                        </span>
                        <button
                          type="button"
                          onClick={() => onJumpToCastingCut(draft.clipId, draft.sceneId)}
                          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          場面割り当てを開く
                        </button>
                      </div>
                    </div>
                    {draft.dialogueText && (
                      <div className="mt-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]">
                        セリフ: 「{draft.dialogueText}」
                      </div>
                    )}
                    <div className="mt-2 grid grid-cols-1 gap-1.5 text-[11px] text-[var(--text-secondary)] sm:grid-cols-3">
                      <div>衣装描写: {draft.depictedCostume || "未記入"}</div>
                      <div>季節描写: {draft.depictedSeason || "未記入"}</div>
                      <div>行動・映像: {draft.actionNote || draft.visualNote || "未記入"}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* SUB-VIEW 3: Benchmark Comparison Evaluation & Adoption Verdict */
        <div
          data-testid="consistency-evaluation-view"
          className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] p-3.5"
        >
          <div className="mx-auto flex max-w-5xl flex-col gap-3.5">
            {/* Licensed Sample Header & Verdict Banner */}
            <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-bold text-[var(--text-primary)]">
                      同一見本による比較評価と採否判定
                    </h3>
                    {sampleMeta && (
                      <span
                        data-testid="consistency-sample-license-badge"
                        className={`rounded-[2px] border px-2 py-0.5 text-[10px] font-bold ${
                          BENCHMARK_LICENSE_META[sampleMeta.licenseStatus].badgeClass
                        }`}
                      >
                        {BENCHMARK_LICENSE_META[sampleMeta.licenseStatus].labelJa}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    評価見本: {evaluationReport.sampleTitle}
                  </div>
                  {sampleMeta?.licenseNote && (
                    <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                      権利確認: {sampleMeta.licenseNote}
                    </div>
                  )}
                </div>

                <div
                  data-testid="consistency-verdict-badge"
                  className={`rounded-[4px] border px-3.5 py-2 text-center ${verdictStyle}`}
                >
                  <div className="text-[10px] font-semibold">採否判定</div>
                  <div className="text-[15px] font-bold">{evaluationReport.verdictLabelJa}</div>
                </div>
              </div>

              <div
                data-testid="consistency-verdict-reason"
                className="mt-3 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[12px] leading-relaxed text-[var(--text-primary)]"
              >
                {evaluationReport.verdictReasonJa}
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="text-[11px] font-bold text-[var(--text-primary)]">
                    採用の前提条件
                  </div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] text-[var(--text-secondary)]">
                    {evaluationReport.adoptionConditionsJa.map((cond) => (
                      <li key={cond}>{cond}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                  <div className="text-[11px] font-bold text-[var(--text-primary)]">
                    運用上の留意点
                  </div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] text-[var(--text-secondary)]">
                    {evaluationReport.cautionNotesJa.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Side-by-Side Comparison Table */}
            <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4">
              <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--text-primary)]">
                <Clock className="h-4 w-4 text-[var(--accent-focus)]" />
                <span>
                  人だけの確認 vs 整合性検査支援（使用許可済み同一見本・集計{" "}
                  {evaluationReport.eligibleRecordCount} 件）
                </span>
              </div>

              <div className="mt-2.5 overflow-x-auto">
                <table
                  data-testid="consistency-comparison-table"
                  className="w-full border-collapse text-left text-[11px]"
                >
                  <thead>
                    <tr className="border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                      <th className="px-3 py-2 font-semibold">評価指標</th>
                      <th className="px-3 py-2 font-semibold">人だけの確認（基準）</th>
                      <th className="px-3 py-2 font-semibold">整合性検査支援あり</th>
                      <th className="px-3 py-2 font-semibold">差分・効果</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[var(--text-primary)]">
                        見落とし件数
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.manualTotals.missedCount} 件
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.assistedTotals.missedCount} 件
                      </td>
                      <td className="px-3 py-2 font-semibold tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.missedDelta <= 0
                          ? `${evaluationReport.missedDelta} 件（改善）`
                          : `+${evaluationReport.missedDelta} 件（悪化）`}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[var(--text-primary)]">
                        誤指摘件数
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.manualTotals.falsePositiveCount} 件
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.assistedTotals.falsePositiveCount} 件
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.falsePositiveDelta >= 0
                          ? `+${evaluationReport.falsePositiveDelta} 件`
                          : `${evaluationReport.falsePositiveDelta} 件`}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[var(--text-primary)]">
                        確認時間
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.manualTotals.reviewMinutes} 分
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.assistedTotals.reviewMinutes} 分
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-secondary)]">
                        内訳（確認）
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[var(--text-primary)]">
                        修正時間
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.manualTotals.fixMinutes} 分
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.assistedTotals.fixMinutes} 分
                      </td>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-secondary)]">
                        内訳（手動修正）
                      </td>
                    </tr>
                    <tr className="bg-[var(--bg-surface)]">
                      <td className="px-3 py-2 font-bold text-[var(--text-primary)]">
                        修正込みの総時間
                      </td>
                      <td className="px-3 py-2 font-bold tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.manualTotals.totalMinutes} 分
                      </td>
                      <td className="px-3 py-2 font-bold tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.assistedTotals.totalMinutes} 分
                      </td>
                      <td className="px-3 py-2 font-bold tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.totalMinutesSaved >= 0
                          ? `-${evaluationReport.totalMinutesSaved} 分（${evaluationReport.timeReductionPercent}% 短縮）`
                          : `+${Math.abs(evaluationReport.totalMinutesSaved)} 分（増加）`}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[var(--text-primary)]">
                        根拠へ戻れる指摘率
                      </td>
                      <td className="px-3 py-2 text-[var(--text-secondary)]">—</td>
                      <td className="px-3 py-2 font-semibold tabular-nums text-[var(--text-primary)]">
                        {evaluationReport.evidenceTraceablePercent}%
                      </td>
                      <td className="px-3 py-2 text-[var(--text-secondary)]">
                        根拠に戻れる指摘のみ評価
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {/* Record New Benchmark Run Form */}
            <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4">
              <h4 className="text-[12px] font-bold text-[var(--text-primary)]">
                比較評価の計測結果を追加記録する（使用許可済み同一見本のみ許可）
              </h4>

              {evalFormError && (
                <div
                  data-testid="consistency-eval-error"
                  className="mt-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-2 text-[11px] font-semibold text-[var(--btn-danger-fg)]"
                >
                  {evalFormError}
                </div>
              )}

              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="consistency-eval-sample-title"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    対象見本名
                  </label>
                  <input
                    id="consistency-eval-sample-title"
                    type="text"
                    value={evalSampleTitle}
                    onChange={(e) => setEvalSampleTitle(e.target.value)}
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="consistency-eval-license-select"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    使用許可ステータス
                  </label>
                  <select
                    id="consistency-eval-license-select"
                    data-testid="consistency-eval-license-select"
                    value={evalLicenseStatus}
                    onChange={(e) => setEvalLicenseStatus(e.target.value as BenchmarkLicenseStatus)}
                    className={SELECT_FIELD_CLASS}
                  >
                    <option value="licensed">使用許可済み</option>
                    <option value="restricted">社内限定（登録不可）</option>
                    <option value="unlicensed">未許可（登録不可）</option>
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label
                    htmlFor="consistency-eval-license-note"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    権利・許諾メモ
                  </label>
                  <input
                    id="consistency-eval-license-note"
                    type="text"
                    value={evalLicenseNote}
                    onChange={(e) => setEvalLicenseNote(e.target.value)}
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="consistency-eval-manual-missed"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    人単独：見落とし（件）
                  </label>
                  <input
                    id="consistency-eval-manual-missed"
                    type="number"
                    min={0}
                    value={evalManualMissed}
                    onChange={(e) => setEvalManualMissed(e.target.value)}
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="consistency-eval-manual-fp"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    人単独：誤指摘（件）
                  </label>
                  <input
                    id="consistency-eval-manual-fp"
                    type="number"
                    min={0}
                    value={evalManualFp}
                    onChange={(e) => setEvalManualFp(e.target.value)}
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label
                      htmlFor="consistency-eval-manual-review"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      人単独：確認（分）
                    </label>
                    <input
                      id="consistency-eval-manual-review"
                      type="number"
                      min={0}
                      value={evalManualReviewMin}
                      onChange={(e) => setEvalManualReviewMin(e.target.value)}
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-eval-manual-fix"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      人単独：修正（分）
                    </label>
                    <input
                      id="consistency-eval-manual-fix"
                      type="number"
                      min={0}
                      value={evalManualFixMin}
                      onChange={(e) => setEvalManualFixMin(e.target.value)}
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="consistency-eval-assisted-missed"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    検査支援：見落とし（件）
                  </label>
                  <input
                    id="consistency-eval-assisted-missed"
                    type="number"
                    min={0}
                    value={evalAssistedMissed}
                    onChange={(e) => setEvalAssistedMissed(e.target.value)}
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="consistency-eval-assisted-fp"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    検査支援：誤指摘（件）
                  </label>
                  <input
                    id="consistency-eval-assisted-fp"
                    type="number"
                    min={0}
                    value={evalAssistedFp}
                    onChange={(e) => setEvalAssistedFp(e.target.value)}
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label
                      htmlFor="consistency-eval-assisted-review"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      検査支援：確認（分）
                    </label>
                    <input
                      id="consistency-eval-assisted-review"
                      type="number"
                      min={0}
                      value={evalAssistedReviewMin}
                      onChange={(e) => setEvalAssistedReviewMin(e.target.value)}
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="consistency-eval-assisted-fix"
                      className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                    >
                      検査支援：修正（分）
                    </label>
                    <input
                      id="consistency-eval-assisted-fix"
                      type="number"
                      min={0}
                      value={evalAssistedFixMin}
                      onChange={(e) => setEvalAssistedFixMin(e.target.value)}
                      className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)]"
                    />
                  </div>
                </div>

                <div className="sm:col-span-3">
                  <label
                    htmlFor="consistency-eval-memo"
                    className="block text-[10px] font-semibold text-[var(--text-secondary)]"
                  >
                    所見・採否メモ
                  </label>
                  <input
                    id="consistency-eval-memo"
                    type="text"
                    value={evalMemo}
                    onChange={(e) => setEvalMemo(e.target.value)}
                    placeholder="例: 回想カットの季節・衣装不一致を即座に発見できた"
                    className="mt-1 w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]"
                  />
                </div>
              </div>

              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  data-testid="consistency-record-eval-btn"
                  onClick={handleRecordComparison}
                  className="inline-flex items-center gap-1.5 rounded-[3px] bg-[var(--accent-focus)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>比較評価を記録して採否を更新</span>
                </button>
              </div>
            </div>

            {/* Recorded Runs List */}
            {scopedRecords.length > 0 && (
              <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4">
                <h4 className="text-[12px] font-bold text-[var(--text-primary)]">
                  記録済みの比較評価一覧（{scopedRecords.length} 件）
                </h4>
                <div className="mt-2 space-y-2">
                  {scopedRecords.map((rec, idx) => (
                    <div
                      key={rec.recordId}
                      className="flex flex-wrap items-start justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px]"
                    >
                      <div className="space-y-1">
                        <div className="font-semibold text-[var(--text-primary)]">
                          計測 {idx + 1}：{rec.sampleTitle}
                        </div>
                        <div className="text-[var(--text-secondary)]">
                          人単独: 見落とし {rec.manualBaseline.missedCount} 件 ／ 誤指摘{" "}
                          {rec.manualBaseline.falsePositiveCount} 件 ／ 修正込み{" "}
                          {rec.manualBaseline.totalMinutes} 分（確認{" "}
                          {rec.manualBaseline.reviewMinutes} 分＋修正{" "}
                          {rec.manualBaseline.fixMinutes} 分）
                        </div>
                        <div className="text-[var(--text-primary)]">
                          検査支援: 見落とし {rec.assistedResult.missedCount} 件 ／ 誤指摘{" "}
                          {rec.assistedResult.falsePositiveCount} 件 ／ 修正込み{" "}
                          {rec.assistedResult.totalMinutes} 分（確認{" "}
                          {rec.assistedResult.reviewMinutes} 分＋修正{" "}
                          {rec.assistedResult.fixMinutes} 分）
                        </div>
                        {rec.directorMemo && (
                          <div className="text-[var(--text-secondary)]">
                            所見: {rec.directorMemo}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => storyConsistencyActions.removeComparisonRecord(rec.recordId)}
                        title="この計測記録を削除"
                        aria-label="この計測記録を削除"
                        className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
