import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Eye,
  FileText,
  Layers,
  Lock,
  Redo2,
  RotateCcw,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BibleVersionDocument } from "../bible/bibleVersionEngine";
import type { ShotCastingDocument } from "../bible/shotCastingEngine";
import type { WorldBibleContext, WorldBibleEntry } from "../bible/worldBibleEngine";
import {
  ADOPTION_VERDICT_META,
  ASPECT_VERDICT_META,
  type AspectVerdict,
  type AssetLicenseStatus,
  buildEvaluationSummaryMarkdown,
  buildExternalHandoffItemsForScene,
  buildSceneStyleReferencePack,
  buildStyleComparisonPreviewUri,
  CONSISTENCY_ASPECT_META,
  CONSISTENCY_ASPECT_ORDER,
  type CompareViewMode,
  EXTERNAL_DESTINATION_META,
  type ExternalDestinationId,
  evaluateConsistencyBenchmark,
  evaluateExternalHandoffPreflight,
  getSelectedCandidate,
  LICENSE_STATUS_META,
  resolveSceneTargetWithBibleAndCasting,
  SCENE_CATEGORY_META,
  type SceneConsistencyCategory,
  type SceneStyleTarget,
  type StyleConsistencyDocument,
} from "./styleConsistencyEngine";
import {
  applyStyleConsistencyImport,
  cloneStyleDocument,
  exportStyleConsistencyCsv,
  exportStyleConsistencyJson,
  exportStyleConsistencyMarkdown,
  filterStyleScenes,
  STYLE_CONSISTENCY_UNDO_LIMIT,
  type StyleImportDuplicatePolicy,
  type StyleSceneFilterStatus,
} from "./styleConsistencyExport";
import {
  type StyleConsistencySectionTab,
  styleConsistencyActions,
  useStyleConsistencyState,
} from "./styleConsistencyStore";

export interface StyleConsistencyPanelProps {
  readonly bibleEntries?: readonly WorldBibleEntry[];
  readonly bibleVersionDoc?: BibleVersionDocument | null;
  readonly castingDoc?: ShotCastingDocument | null;
  readonly bibleContext?: WorldBibleContext | null;
  readonly onCopyText?: (text: string, successMessage: string) => void;
}

const SECTION_TABS: readonly {
  readonly id: StyleConsistencySectionTab;
  readonly labelJa: string;
}[] = [
  { id: "compare_brief", labelJa: "場面比較・制作指示書" },
  { id: "inspect_consent", labelJa: "4観点チェック・採否＆外部同意" },
  { id: "evaluation", labelJa: "効果測定・採用範囲" },
];

const COMPARE_MODE_OPTIONS: readonly {
  readonly id: CompareViewMode;
  readonly labelJa: string;
}[] = [
  { id: "side_by_side", labelJa: "並置比較" },
  { id: "split_wipe", labelJa: "スプリット比較" },
  { id: "diff_inspect", labelJa: "差分確認" },
];

const VERDICT_OPTIONS: readonly AspectVerdict[] = [
  "unreviewed",
  "match",
  "intentional_change",
  "needs_fix",
];

function toneBadgeClass(
  tone: "neutral" | "emerald" | "amber" | "danger" | "blue" | "purple",
): string {
  switch (tone) {
    case "emerald":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "amber":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "danger":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "blue":
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
    case "purple":
      return "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

function licenseTone(status: AssetLicenseStatus): "emerald" | "amber" | "danger" {
  if (status === "licensed") return "emerald";
  if (status === "restricted") return "amber";
  return "danger";
}

function adoptionStatusBadge(scene: SceneStyleTarget): {
  readonly labelJa: string;
  readonly tone: "neutral" | "emerald" | "amber";
} {
  if (scene.adoptionState.status === "adopted") {
    return { labelJa: "採用済み", tone: "emerald" };
  }
  if (scene.adoptionState.status === "rolled_back") {
    return { labelJa: "取消済み", tone: "amber" };
  }
  return { labelJa: "未採用", tone: "neutral" };
}

function formatDeltaSign(value: number, unit: string): string {
  if (value === 0) return `±0${unit}`;
  return `${value > 0 ? "+" : ""}${value}${unit}`;
}

interface PanelHistorySnapshot {
  readonly document: StyleConsistencyDocument;
  readonly selectedSceneKey: string;
  readonly activeSection: StyleConsistencySectionTab;
  readonly compareMode: CompareViewMode;
  readonly consentAgreed: boolean;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

export function StyleConsistencyPanel({
  bibleEntries = [],
  bibleVersionDoc = null,
  castingDoc = null,
  bibleContext = null,
  onCopyText,
}: StyleConsistencyPanelProps) {
  const state = useStyleConsistencyState();
  const [adoptionReasonInput, setAdoptionReasonInput] = useState("");
  const [copiedReport, setCopiedReport] = useState(false);

  // Scene search/status filter, dedicated Undo/Redo & 3-format export/share drawer
  const [sceneSearchQuery, setSceneSearchQuery] = useState("");
  const [sceneStatusFilter, setSceneStatusFilter] = useState<StyleSceneFilterStatus>("all");
  const [undoStack, setUndoStack] = useState<PanelHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<PanelHistorySnapshot[]>([]);
  const selfMutationPendingRef = useRef(0);
  const prevRevisionRef = useRef(state.revision);
  const prevDocRef = useRef(state.document);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeText, setExchangeText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<StyleImportDuplicatePolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const captureSnapshot = (): PanelHistorySnapshot => ({
    document: cloneStyleDocument(state.document),
    selectedSceneKey: state.selectedSceneKey,
    activeSection: state.activeSection,
    compareMode: state.compareMode,
    consentAgreed: state.consentAgreed,
  });

  const pushHistoryBeforeAction = () => {
    const snap = captureSnapshot();
    selfMutationPendingRef.current += 1;
    setUndoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), snap]);
    setRedoStack([]);
  };

  const applySnapshot = (snap: PanelHistorySnapshot) => {
    selfMutationPendingRef.current += 1;
    styleConsistencyActions.resetStore(cloneStyleDocument(snap.document));
    styleConsistencyActions.setActiveSection(snap.activeSection);
    styleConsistencyActions.selectScene(snap.selectedSceneKey);
    styleConsistencyActions.setCompareMode(snap.compareMode);
    styleConsistencyActions.setConsentAgreed(snap.consentAgreed);
  };

  useEffect(() => {
    if (prevDocRef.current !== state.document || prevRevisionRef.current !== state.revision) {
      prevDocRef.current = state.document;
      prevRevisionRef.current = state.revision;
      if (selfMutationPendingRef.current > 0) {
        selfMutationPendingRef.current -= 1;
      } else {
        setUndoStack([]);
        setRedoStack([]);
      }
    }
  }, [state.document, state.revision]);

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const target = undoStack[undoStack.length - 1];
    const current = captureSnapshot();
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), current]);
    applySnapshot(target);
    setExchangeFeedback({ kind: "ok", text: "直前の検品・採否操作を元に戻しました。" });
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const target = redoStack[redoStack.length - 1];
    const current = captureSnapshot();
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), current]);
    applySnapshot(target);
    setExchangeFeedback({ kind: "ok", text: "取り消した検品・採否操作をやり直しました。" });
  };

  // Evaluation form local state
  const [evalCategory, setEvalCategory] = useState<SceneConsistencyCategory>("character_flashback");
  const [evalSceneTitle, setEvalSceneTitle] = useState("回想場面（追加検証カット）");
  const [evalSubjectName, setEvalSubjectName] = useState("主人公 アオイ");
  const [evalAssetTitle, setEvalAssetTitle] = useState("アオイ 回想用基準シート（承認済み）");
  const [evalLicenseStatus, setEvalLicenseStatus] = useState<AssetLicenseStatus>("licensed");
  const [evalBasePrep, setEvalBasePrep] = useState(40);
  const [evalAssistPrep, setEvalAssistPrep] = useState(14);
  const [evalBaseRework, setEvalBaseRework] = useState(50);
  const [evalAssistRework, setEvalAssistRework] = useState(18);
  const [evalBaseMissed, setEvalBaseMissed] = useState(3);
  const [evalAssistMissed, setEvalAssistMissed] = useState(0);
  const [evalBaseFp, setEvalBaseFp] = useState(1);
  const [evalAssistFp, setEvalAssistFp] = useState(1);

  const resolvedScenes = useMemo(
    () =>
      state.document.scenes.map((scene) =>
        resolveSceneTargetWithBibleAndCasting(scene, {
          bibleEntries,
          bibleVersionDoc,
          castingDoc,
          context: bibleContext,
        }),
      ),
    [bibleContext, bibleEntries, bibleVersionDoc, castingDoc, state.document.scenes],
  );

  const activeScene = useMemo(
    () =>
      resolvedScenes.find((scene) => scene.sceneKey === state.selectedSceneKey) ??
      resolvedScenes[0],
    [resolvedScenes, state.selectedSceneKey],
  );

  const activeCandidate = useMemo(() => getSelectedCandidate(activeScene), [activeScene]);

  const referencePack = useMemo(
    () => buildSceneStyleReferencePack(activeScene, activeCandidate),
    [activeCandidate, activeScene],
  );

  const handoffItems = useMemo(
    () =>
      buildExternalHandoffItemsForScene(
        activeScene,
        state.document.extraExternalItems,
        state.includedExtraItemIds,
      ),
    [activeScene, state.document.extraExternalItems, state.includedExtraItemIds],
  );

  const handoffPreflight = useMemo(
    () => evaluateExternalHandoffPreflight(state.selectedDestinationId, handoffItems),
    [handoffItems, state.selectedDestinationId],
  );

  const benchmarkSummary = useMemo(
    () => evaluateConsistencyBenchmark(state.document.evaluationRecords),
    [state.document.evaluationRecords],
  );

  const refImageUri = useMemo(
    () => buildStyleComparisonPreviewUri(activeScene.referenceAsset.previewVariant),
    [activeScene.referenceAsset.previewVariant],
  );
  const candImageUri = useMemo(
    () => buildStyleComparisonPreviewUri(activeCandidate.previewVariant),
    [activeCandidate.previewVariant],
  );

  const handleExecuteHandoff = () => {
    const result = styleConsistencyActions.executeExternalHandoff({
      sceneKey: activeScene.sceneKey,
      destinationId: state.selectedDestinationId,
      items: handoffItems,
      agreedByUser: state.consentAgreed,
    });
    if (result.ok && result.exportedPackMarkdown && onCopyText) {
      onCopyText(result.exportedPackMarkdown, result.messageJa);
    }
  };

  const handleCopyEvaluationReport = () => {
    const md = buildEvaluationSummaryMarkdown(benchmarkSummary);
    onCopyText?.(md, "比較評価・採用範囲判定レポートをコピーしました");
    setCopiedReport(true);
    window.setTimeout(() => setCopiedReport(false), 2000);
  };

  const filteredScenes = useMemo(
    () => filterStyleScenes(resolvedScenes, sceneSearchQuery, sceneStatusFilter),
    [resolvedScenes, sceneSearchQuery, sceneStatusFilter],
  );
  const isSceneFiltering = sceneSearchQuery.trim().length > 0 || sceneStatusFilter !== "all";

  const handleClearSceneFilters = () => {
    setSceneSearchQuery("");
    setSceneStatusFilter("all");
  };

  const handleExportMarkdown = () => {
    setExchangeText(exportStyleConsistencyMarkdown(state.document, resolvedScenes));
    setExchangeFeedback({ kind: "ok", text: "検品レポート（Markdown）を書き出しました。" });
  };

  const handleExportCsv = () => {
    setExchangeText(exportStyleConsistencyCsv(state.document, resolvedScenes));
    setExchangeFeedback({
      kind: "ok",
      text: "一覧表（CSV・UTF-8 BOM付・数式防御済）を書き出しました。",
    });
  };

  const handleExportJson = () => {
    setExchangeText(exportStyleConsistencyJson(state.document, resolvedScenes));
    setExchangeFeedback({
      kind: "ok",
      text: "共有データ（JSON・内部識別子なし）を書き出しました。",
    });
  };

  const handleImportJson = () => {
    const res = applyStyleConsistencyImport(state.document, exchangeText, duplicatePolicy);
    if (res.error) {
      setExchangeFeedback({ kind: "error", text: res.error });
      return;
    }
    pushHistoryBeforeAction();
    styleConsistencyActions.resetStore(res.nextDocument);
    styleConsistencyActions.setActiveSection(state.activeSection);
    styleConsistencyActions.selectScene(state.selectedSceneKey);
    styleConsistencyActions.setCompareMode(state.compareMode);
    setExchangeFeedback({ kind: "ok", text: `取込完了: ${res.summary}` });
  };

  const handleSubmitEvaluation = () => {
    pushHistoryBeforeAction();
    styleConsistencyActions.addEvaluationRecord({
      category: evalCategory,
      sceneTitle: evalSceneTitle,
      subjectName: evalSubjectName,
      assetTitle: evalAssetTitle,
      licenseStatus: evalLicenseStatus,
      baselinePrepMinutes: evalBasePrep,
      assistedPrepMinutes: evalAssistPrep,
      baselineReworkMinutes: evalBaseRework,
      assistedReworkMinutes: evalAssistRework,
      baselineMissedIssues: evalBaseMissed,
      assistedMissedIssues: evalAssistMissed,
      baselineFalsePositives: evalBaseFp,
      assistedFalsePositives: evalAssistFp,
      memo: "評価パネルから記録",
    });
  };

  return (
    <div
      data-testid="style-consistency-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)] text-[var(--text-primary)]"
    >
      {/* Top Sub-Header & 3-Section Switcher */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
            見本統一支援・整合性評価
          </span>
          <span
            data-testid="style-consistency-protection-badge"
            className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
          >
            <Lock className="h-2.5 w-2.5" />
            <span>原画・承認済み保護</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={undoStack.length === 0}
              data-testid="style-undo-btn"
              onClick={handleUndo}
              title="直前の検品・採否操作を元に戻す"
              className={`flex h-[24px] items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              data-testid="style-redo-btn"
              onClick={handleRedo}
              title="取り消した検品・採否操作をやり直す"
              className={`flex h-[24px] items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span>進む</span>
            </button>
            <button
              type="button"
              data-testid="style-exchange-toggle-btn"
              aria-expanded={exchangeOpen}
              onClick={() => setExchangeOpen((v) => !v)}
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                exchangeOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              <span>書出・共有</span>
            </button>
          </div>

          <div
            role="tablist"
            aria-label="見本統一・評価セクション"
            className="flex flex-wrap items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
          >
            {SECTION_TABS.map((tab) => {
              const active = state.activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`style-consistency-tab-${tab.id}`}
                  onClick={() => styleConsistencyActions.setActiveSection(tab.id)}
                  className={`h-[24px] shrink-0 whitespace-nowrap rounded-[3px] px-2 text-[10.5px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.labelJa}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Collapsible 3-Format Export & Safe JSON Import Drawer */}
      {exchangeOpen && (
        <div
          data-testid="style-exchange-drawer"
          className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="style-export-md-btn"
                onClick={handleExportMarkdown}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>MD書出</span>
              </button>
              <button
                type="button"
                data-testid="style-export-csv-btn"
                onClick={handleExportCsv}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>CSV書出</span>
              </button>
              <button
                type="button"
                data-testid="style-export-json-btn"
                onClick={handleExportJson}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>JSON書出</span>
              </button>
              <button
                type="button"
                data-testid="style-import-json-btn"
                onClick={handleImportJson}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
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
                    data-testid={`style-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    className={`h-[20px] whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium ${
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
              data-testid="style-exchange-feedback"
              className={`block rounded-[3px] border px-2 py-1 text-[10px] ${
                exchangeFeedback.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
              }`}
            >
              {exchangeFeedback.text}
            </output>
          )}

          <textarea
            data-testid="style-exchange-textarea"
            aria-label="検品レポート共有データ（Markdown / CSV / JSON）"
            value={exchangeText}
            onChange={(e) => setExchangeText(e.currentTarget.value)}
            placeholder="書き出し結果、または取り込む JSON 共有データを貼り付け"
            rows={4}
            className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
        </div>
      )}

      {/* Inline Status / Guard Banner */}
      {state.statusBanner && (
        <div
          data-testid="style-consistency-banner"
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[10.5px] font-medium ${
            state.statusBanner.tone === "success"
              ? "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
              : state.statusBanner.tone === "danger"
                ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                : state.statusBanner.tone === "warning"
                  ? "border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]"
          }`}
        >
          <span className="min-w-0 flex-1 break-words">{state.statusBanner.message}</span>
          <button
            type="button"
            onClick={() => styleConsistencyActions.clearStatusBanner()}
            className="shrink-0 rounded-[3px] border border-current/30 px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
          >
            閉じる
          </button>
        </div>
      )}

      {/* Scene Selector Bar (visible in Compare/Brief & Inspect/Consent sections) */}
      {state.activeSection !== "evaluation" && (
        <div
          data-testid="style-consistency-scene-selector"
          className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-2"
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="font-semibold">
              対象場面を切替（採用版・カット例外で採用見本を自動絞り込み）
            </span>
            <span>
              現在:{" "}
              <strong className="text-[var(--text-primary)]">{activeScene.subjectName}</strong> ／{" "}
              {activeScene.episodeCutLabel}
            </span>
          </div>
          {/* Scene Search & Status Filter Bar */}
          <div
            data-testid="style-scene-filter-bar"
            className="mb-2 flex flex-wrap items-center gap-1.5 text-[10px]"
          >
            <div className="relative min-w-[160px] flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
              />
              <input
                type="search"
                data-testid="style-scene-search-input"
                aria-label="場面名・採用理由・評価メモを検索"
                value={sceneSearchQuery}
                onChange={(e) => setSceneSearchQuery(e.currentTarget.value)}
                placeholder="場面名・対象・採用理由・例外・メモで検索"
                className="h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
            <div className="flex shrink-0 items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
              {(
                [
                  { id: "all", label: "すべて" },
                  { id: "adopted", label: "採用済み" },
                  { id: "pending", label: "未採用" },
                  { id: "has_exceptions", label: "例外あり" },
                ] as const
              ).map((opt) => {
                const active = sceneStatusFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`style-scene-filter-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => setSceneStatusFilter(opt.id)}
                    className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <span
              data-testid="style-scene-filter-count"
              className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              表示 {filteredScenes.length} / {resolvedScenes.length} 件
            </span>
            <button
              type="button"
              disabled={!isSceneFiltering}
              data-testid="style-scene-filter-clear-btn"
              onClick={handleClearSceneFilters}
              className={`h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              解除
            </button>
          </div>

          {filteredScenes.length === 0 ? (
            <div
              data-testid="style-scene-filter-empty"
              className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--text-secondary)]"
            >
              <span>条件に一致する場面が見つかりませんでした。</span>
              <button
                type="button"
                onClick={handleClearSceneFilters}
                className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                絞り込みを解除
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {filteredScenes.map((scene) => {
                const selected = scene.sceneKey === activeScene.sceneKey;
                const statusBadge = adoptionStatusBadge(scene);
                const catMeta = SCENE_CATEGORY_META[scene.category];
                return (
                  <button
                    key={scene.sceneKey}
                    type="button"
                    data-testid={`style-scene-btn-${scene.category}`}
                    aria-pressed={selected}
                    onClick={() => styleConsistencyActions.selectScene(scene.sceneKey)}
                    className={`flex min-w-0 flex-col gap-1 rounded-[5px] border px-2.5 py-1.5 text-left transition-colors ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                          scene.subjectKind === "character" ? "purple" : "blue",
                        )}`}
                      >
                        {catMeta.shortLabelJa}
                      </span>
                      <div className="flex items-center gap-1">
                        {scene.cutExceptions.length > 0 && (
                          <span
                            className={`rounded-[3px] border px-1 py-0.5 text-[10px] font-semibold ${toneBadgeClass("amber")}`}
                          >
                            例外 {scene.cutExceptions.length}
                          </span>
                        )}
                        <span
                          data-testid={`style-scene-status-${scene.category}`}
                          className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(statusBadge.tone)}`}
                        >
                          {statusBadge.labelJa}
                        </span>
                      </div>
                    </div>
                    <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                      {scene.sceneTitle}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Main Content */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {state.activeSection === "compare_brief" && (
          <>
            {/* Active Scene Adoption & Cut Exceptions Context */}
            <div
              data-testid="style-scene-filter-context"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    data-testid="style-adopted-version-badge"
                    className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("blue")}`}
                  >
                    {activeScene.referenceAsset.adoptedVersionLabel}
                  </span>
                  <span
                    className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                      licenseTone(activeScene.referenceAsset.licenseStatus),
                    )}`}
                  >
                    {LICENSE_STATUS_META[activeScene.referenceAsset.licenseStatus].labelJa}
                  </span>
                  <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
                    {activeScene.adoptedVersionReason}
                  </span>
                </div>

                {/* Compare Mode Switcher */}
                <div
                  role="tablist"
                  aria-label="比較表示モード"
                  className="flex items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
                >
                  {COMPARE_MODE_OPTIONS.map((opt) => {
                    const active = state.compareMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`style-compare-mode-${opt.id}`}
                        onClick={() => styleConsistencyActions.setCompareMode(opt.id)}
                        className={`h-[22px] whitespace-nowrap rounded-[3px] px-2 text-[10px] font-medium transition-colors ${
                          active
                            ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.labelJa}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cut Exceptions Strip */}
              {activeScene.cutExceptions.length > 0 ? (
                <div
                  data-testid="style-cut-exceptions-list"
                  className="space-y-1 rounded-[4px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-2 text-[10.5px] text-[var(--tone-amber-fg)]"
                >
                  <div className="font-semibold">
                    このカットに適用されている例外条件（採用見本へ反映済み）
                  </div>
                  <ul className="space-y-0.5">
                    {activeScene.cutExceptions.map((ex) => (
                      <li key={`${ex.fieldLabelJa}-${ex.valueJa}`}>
                        ・<strong>{ex.fieldLabelJa}</strong>（{ex.sourceLevelJa}）: {ex.valueJa} —{" "}
                        {ex.reasonJa}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[10.5px] text-[var(--text-secondary)]">
                  このカットに個別例外はありません。採用版の基準見本をそのまま比較基準にします。
                </div>
              )}
            </div>

            {/* Visual Comparison Stage */}
            {state.compareMode === "side_by_side" && (
              <div data-testid="style-compare-side-by-side" className="grid grid-cols-2 gap-2.5">
                {/* Reference Column */}
                <div className="flex min-w-0 flex-col gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
                    >
                      <Lock className="h-2.5 w-2.5" />
                      <span>採用見本（保護）</span>
                    </span>
                    <span className="truncate text-[10px] text-[var(--text-secondary)]">
                      {activeScene.referenceAsset.protectionLevel === "original"
                        ? "原画"
                        : "承認済み見本"}
                    </span>
                  </div>
                  <div className="aspect-[16/10] w-full overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <img
                      src={refImageUri}
                      alt={activeScene.referenceAsset.displayName}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {activeScene.referenceAsset.displayName}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                      {activeScene.referenceAsset.filename}
                    </div>
                    <p className="text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                      {activeScene.referenceAsset.styleSummary}
                    </p>
                  </div>
                </div>

                {/* Candidate Column */}
                <div className="flex min-w-0 flex-col gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("purple")}`}
                    >
                      <Layers className="h-2.5 w-2.5" />
                      <span>候補層（分離保持）</span>
                    </span>
                    <span className="truncate text-[10px] text-[var(--text-secondary)]">
                      {activeCandidate.generatedByLabel}
                    </span>
                  </div>
                  <div className="aspect-[16/10] w-full overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <img
                      src={candImageUri}
                      alt={activeCandidate.displayName}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {activeCandidate.displayName}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                      {activeCandidate.filename}
                    </div>
                    <p className="text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                      {activeCandidate.styleNotes}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {state.compareMode === "split_wipe" && (
              <div
                data-testid="style-compare-split-wipe"
                className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <SplitSquareHorizontal className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>スプリット比較（左: 採用見本 ／ 右: 候補層）</span>
                  </span>
                  <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                    分割位置 {state.splitPercent}%
                  </span>
                </div>
                <div className="relative h-[220px] w-full overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] xl:h-[250px]">
                  <img
                    src={candImageUri}
                    alt={activeCandidate.displayName}
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                  <div
                    className="absolute inset-0 overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - state.splitPercent}% 0 0)` }}
                  >
                    <img
                      src={refImageUri}
                      alt={activeScene.referenceAsset.displayName}
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <div
                    className="pointer-events-none absolute inset-y-0 w-[2px] bg-[var(--accent-focus)] shadow"
                    style={{ left: `${state.splitPercent}%` }}
                  />
                </div>
                <label className="flex items-center gap-2 text-[10.5px] text-[var(--text-secondary)]">
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                  <span className="shrink-0">採用見本</span>
                  <input
                    type="range"
                    min={5}
                    max={95}
                    value={state.splitPercent}
                    data-testid="style-split-slider"
                    aria-label="採用見本と候補のスプリット境界"
                    onChange={(event) =>
                      styleConsistencyActions.setSplitPercent(Number(event.target.value))
                    }
                    className="st-range flex-1"
                  />
                  <span className="shrink-0">候補層</span>
                </label>
              </div>
            )}

            {state.compareMode === "diff_inspect" && (
              <div
                data-testid="style-compare-diff-inspect"
                className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <Eye className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>4 観点の差分ハイライト確認（意図した変化と要修正ズレを区別）</span>
                  </span>
                </div>
                <div className="relative h-[220px] w-full overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] xl:h-[250px]">
                  <img
                    src={candImageUri}
                    alt={activeCandidate.displayName}
                    className="h-full w-full object-contain"
                  />
                  {CONSISTENCY_ASPECT_ORDER.map((aspectKey, index) => {
                    const hint = activeCandidate.diffHints[aspectKey];
                    const tone =
                      hint.statusHint === "aligned"
                        ? "emerald"
                        : hint.statusHint === "intentional"
                          ? "amber"
                          : "danger";
                    return (
                      <div
                        key={aspectKey}
                        style={{ left: `${hint.markerX}%`, top: `${hint.markerY}%` }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 py-0.5 text-[10px] font-bold shadow ${toneBadgeClass(tone)}`}
                      >
                        {index + 1}. {CONSISTENCY_ASPECT_META[aspectKey].shortLabelJa}
                      </div>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {CONSISTENCY_ASPECT_ORDER.map((aspectKey, index) => {
                    const hint = activeCandidate.diffHints[aspectKey];
                    const tone =
                      hint.statusHint === "aligned"
                        ? "emerald"
                        : hint.statusHint === "intentional"
                          ? "amber"
                          : "danger";
                    const label =
                      hint.statusHint === "aligned"
                        ? "一致"
                        : hint.statusHint === "intentional"
                          ? "意図した変化"
                          : "要確認ズレ";
                    return (
                      <div
                        key={aspectKey}
                        className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[10.5px]"
                      >
                        <div className="mb-1 flex items-center justify-between gap-1">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {index + 1}. {CONSISTENCY_ASPECT_META[aspectKey].labelJa}
                          </span>
                          <span
                            className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(tone)}`}
                          >
                            {label}
                          </span>
                        </div>
                        <p className="text-[10px] leading-snug text-[var(--text-secondary)]">
                          {hint.summaryJa}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Scene-Conditional Unified Style Reference Pack */}
            <div
              data-testid="style-reference-pack-card"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    場面条件付き 統一制作指示書（スタイル参照パック）
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="style-open-consent-gate-btn"
                  onClick={() => styleConsistencyActions.setActiveSection("inspect_consent")}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-2.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  <Send className="h-3 w-3" />
                  <span>外部持ち出し同意ゲートへ</span>
                </button>
              </div>
              <pre
                data-testid="style-reference-pack-markdown"
                className="max-h-[190px] select-text overflow-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[10.5px] leading-relaxed text-[var(--text-primary)]"
              >
                {referencePack.markdown}
              </pre>
            </div>
          </>
        )}

        {state.activeSection === "inspect_consent" && (
          <>
            {/* 4-Aspect Consistency Inspection */}
            <div
              data-testid="style-four-aspects-section"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <ClipboardCheck className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>4 観点の差異チェック（{activeScene.sceneTitle}）</span>
                </span>
                <span className="text-[10px] text-[var(--text-secondary)]">
                  意図した変化を残し、不要なズレだけ修正指示できます
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {CONSISTENCY_ASPECT_ORDER.map((aspectKey) => {
                  const meta = CONSISTENCY_ASPECT_META[aspectKey];
                  const check = activeScene.aspectChecks[aspectKey];
                  const verdictMeta = ASPECT_VERDICT_META[check.verdict];
                  return (
                    <div
                      key={aspectKey}
                      data-testid={`style-aspect-card-${aspectKey}`}
                      className="space-y-1.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                          {meta.labelJa}
                        </span>
                        <span
                          className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(verdictMeta.tone)}`}
                        >
                          {verdictMeta.labelJa}
                        </span>
                      </div>
                      <select
                        aria-label={`${meta.labelJa}の判定`}
                        data-testid={`style-aspect-verdict-${aspectKey}`}
                        value={check.verdict}
                        onChange={(event) => {
                          pushHistoryBeforeAction();
                          styleConsistencyActions.updateAspectCheck({
                            sceneKey: activeScene.sceneKey,
                            aspect: aspectKey,
                            verdict: event.target.value as AspectVerdict,
                            note: check.note,
                          });
                        }}
                        className="h-[26px] w-full rounded-[4px] border px-2 text-[10.5px]"
                      >
                        {VERDICT_OPTIONS.map((v) => (
                          <option key={v} value={v}>
                            {ASPECT_VERDICT_META[v].labelJa}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label={`${meta.labelJa}の確認メモ`}
                        data-testid={`style-aspect-note-${aspectKey}`}
                        value={check.note}
                        onChange={(event) => {
                          pushHistoryBeforeAction();
                          styleConsistencyActions.updateAspectCheck({
                            sceneKey: activeScene.sceneKey,
                            aspect: aspectKey,
                            verdict: check.verdict,
                            note: event.target.value,
                          });
                        }}
                        placeholder="確認結果・修正メモを入力"
                        className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </div>
                  );
                })}
              </div>

              {/* Per-Scene Selective Adoption & Rollback + Protected Reference Guard */}
              <div
                data-testid="style-scene-adoption-controls"
                className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--tone-emerald-fg)]" />
                    <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                      場面別の選択採用・取り消し（原画・承認済み見本は上書きしません）
                    </span>
                  </div>
                  <span
                    data-testid="style-active-scene-adoption-status"
                    className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                      adoptionStatusBadge(activeScene).tone,
                    )}`}
                  >
                    この場面: {adoptionStatusBadge(activeScene).labelJa}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    data-testid="style-adoption-reason-input"
                    value={adoptionReasonInput}
                    onChange={(event) => setAdoptionReasonInput(event.target.value)}
                    placeholder="採用・取消の理由（任意・例: 回想場面の衣装例外と色調を確認済み）"
                    className="h-[28px] min-w-[180px] flex-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="style-adopt-scene-btn"
                    onClick={() => {
                      pushHistoryBeforeAction();
                      styleConsistencyActions.adoptScene({
                        sceneKey: activeScene.sceneKey,
                        candidateId: activeCandidate.candidateId,
                        reason: adoptionReasonInput,
                      });
                      setAdoptionReasonInput("");
                    }}
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>この場面のみ候補を採用</span>
                  </button>
                  <button
                    type="button"
                    data-testid="style-rollback-scene-btn"
                    disabled={activeScene.adoptionState.status !== "adopted"}
                    onClick={() => {
                      pushHistoryBeforeAction();
                      styleConsistencyActions.rollbackScene({
                        sceneKey: activeScene.sceneKey,
                        reason: adoptionReasonInput,
                      });
                      setAdoptionReasonInput("");
                    }}
                    className={`inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>この場面だけ取り消す</span>
                  </button>
                </div>

                {/* Protected Asset Immutability Reminder */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-emerald-fg)]">
                  <span>
                    保護対象: <strong>{activeScene.referenceAsset.displayName}</strong>（
                    {activeScene.referenceAsset.protectionLevel === "original"
                      ? "原画・直接上書き禁止"
                      : "承認済み見本・直接上書き禁止"}
                    ）
                  </span>
                  <button
                    type="button"
                    data-testid="style-verify-overwrite-guard-btn"
                    onClick={() =>
                      styleConsistencyActions.attemptProtectedOverwrite(activeScene.sceneKey)
                    }
                    className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    保護ロック状態を確認
                  </button>
                </div>
              </div>
            </div>

            {/* External Handoff Consent Gate */}
            <div
              data-testid="style-external-consent-gate"
              className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <ShieldAlert className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />
                  <span>外部送信・持ち出し同意ゲート（事前明示・明示同意必須）</span>
                </span>
                <span
                  data-testid="style-consent-gate-status"
                  className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                    handoffPreflight.canProceedWithConsent ? "emerald" : "danger",
                  )}`}
                >
                  {handoffPreflight.canProceedWithConsent
                    ? `送信前確認可（許可済み ${handoffPreflight.licensedCount} 件）`
                    : `送信ブロック中（未許可・制限 ${handoffPreflight.blockedItems.length} 件）`}
                </span>
              </div>

              {/* Destination Selector */}
              <div className="grid grid-cols-3 gap-1.5">
                {(Object.keys(EXTERNAL_DESTINATION_META) as ExternalDestinationId[]).map(
                  (destId) => {
                    const meta = EXTERNAL_DESTINATION_META[destId];
                    const selected = state.selectedDestinationId === destId;
                    return (
                      <button
                        key={destId}
                        type="button"
                        data-testid={`style-dest-${destId}`}
                        aria-pressed={selected}
                        onClick={() => styleConsistencyActions.setDestination(destId)}
                        className={`rounded-[4px] border px-2 py-1.5 text-left text-[10px] transition-colors ${
                          selected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <div className="truncate font-semibold text-[var(--text-primary)]">
                          {meta.labelJa}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-[var(--text-secondary)]">
                          {meta.transportLabelJa}
                        </div>
                      </button>
                    );
                  },
                )}
              </div>

              {/* Optional Extra Assets to Verify Unlicensed Blocking */}
              <div className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  追加添付の候補（未許可・社内限定素材を含めた場合の送信ブロック確認）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {state.document.extraExternalItems.map((extra) => {
                    const checked = state.includedExtraItemIds.includes(extra.itemId);
                    return (
                      <label
                        key={extra.itemId}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
                      >
                        <input
                          type="checkbox"
                          data-testid={`style-extra-item-${extra.itemId}`}
                          checked={checked}
                          onChange={() =>
                            styleConsistencyActions.toggleExtraExternalItem(extra.itemId)
                          }
                        />
                        <span>{extra.displayName}</span>
                        <span
                          className={`rounded-[3px] border px-1 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                            licenseTone(extra.licenseStatus),
                          )}`}
                        >
                          {LICENSE_STATUS_META[extra.licenseStatus].labelJa}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Pre-Disclosure List of Items to Send */}
              <div className="space-y-1">
                <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  送信先「{handoffPreflight.destinationLabelJa}」へ渡す対象ファイル・項目（
                  {handoffPreflight.items.length} 件）
                </div>
                <div className="space-y-1">
                  {handoffPreflight.items.map((item) => (
                    <div
                      key={item.itemId}
                      className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10.5px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-[var(--text-primary)]">
                          {item.displayName}
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {item.roleLabelJa} · <span className="font-mono">{item.filename}</span>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                          licenseTone(item.licenseStatus),
                        )}`}
                      >
                        {LICENSE_STATUS_META[item.licenseStatus].labelJa}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Unlicensed Block Message OR Consent Checkbox */}
              {!handoffPreflight.canProceedWithConsent && handoffPreflight.blockedSummaryJa && (
                <div
                  data-testid="style-consent-unlicensed-block"
                  className="flex items-start gap-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-2 text-[10.5px] text-[var(--btn-danger-fg)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{handoffPreflight.blockedSummaryJa}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-[10.5px] text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    data-testid="style-consent-checkbox"
                    disabled={!handoffPreflight.canProceedWithConsent}
                    checked={state.consentAgreed}
                    onChange={(event) => {
                      pushHistoryBeforeAction();
                      styleConsistencyActions.setConsentAgreed(event.target.checked);
                    }}
                  />
                  <span>
                    送信先・送信対象・利用許可ステータスを確認し、外部送信／持ち出しに明示的に同意します
                  </span>
                </label>
                <button
                  type="button"
                  data-testid="style-execute-handoff-btn"
                  onClick={handleExecuteHandoff}
                  className={`inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-[4px] px-3 text-[11px] font-semibold transition-colors ${
                    handoffPreflight.canProceedWithConsent && state.consentAgreed
                      ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                      : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>同意して外部送信を実行</span>
                </button>
              </div>

              {state.document.externalHandoffLog.length > 0 && (
                <div
                  data-testid="style-handoff-audit-log"
                  className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[10px]"
                >
                  <div className="font-semibold text-[var(--text-secondary)]">
                    直近の同意済み外部送信記録（{state.document.externalHandoffLog.length} 件）
                  </div>
                  {state.document.externalHandoffLog.slice(0, 3).map((rec) => (
                    <div
                      key={rec.id}
                      className="flex flex-wrap items-center justify-between gap-1 text-[var(--text-primary)]"
                    >
                      <span>
                        {rec.destinationLabelJa} ／ {rec.sceneTitle}（{rec.itemTitles.length} 件）
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {rec.consentedAtIso.slice(0, 16).replace("T", " ")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {state.activeSection === "evaluation" && (
          <>
            {/* Licensed-Only Evaluation Header & KPI Strip */}
            <div
              data-testid="style-evaluation-panel"
              className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <BarChart3 className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    通常制作との比較評価＆採用範囲判定
                  </span>
                  <span
                    className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
                  >
                    使用許可済み素材のみ対象（{benchmarkSummary.licensedCaseCount} 件）
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="style-copy-eval-report-btn"
                  onClick={handleCopyEvaluationReport}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedReport ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedReport ? "レポートをコピー済み" : "評価レポートをコピー"}</span>
                </button>
              </div>

              {/* 4 KPI Cards */}
              <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    見本準備時間
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--tone-emerald-fg)]">
                    -{benchmarkSummary.prepReductionPct}%
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselinePrepMinutes}分 →{" "}
                    {benchmarkSummary.totalAssistedPrepMinutes}分
                  </div>
                </div>
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    手直し時間
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--tone-emerald-fg)]">
                    -{benchmarkSummary.reworkReductionPct}%
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselineReworkMinutes}分 →{" "}
                    {benchmarkSummary.totalAssistedReworkMinutes}分
                  </div>
                </div>
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    見落とし件数
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--tone-emerald-fg)]">
                    -{benchmarkSummary.missedReductionPct}%
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselineMissedIssues}件 →{" "}
                    {benchmarkSummary.totalAssistedMissedIssues}件
                  </div>
                </div>
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    誤指摘件数
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                    {formatDeltaSign(benchmarkSummary.falsePositiveDelta, "件")}
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselineFalsePositives}件 →{" "}
                    {benchmarkSummary.totalAssistedFalsePositives}件
                  </div>
                </div>
              </div>

              {/* Adoption Scope Verdict Card */}
              <div
                data-testid="style-adoption-scope-verdict"
                className="space-y-1 rounded-[5px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    採用推奨範囲の判定結果
                  </span>
                  <span
                    className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                      ADOPTION_VERDICT_META[benchmarkSummary.overallVerdict].tone,
                    )}`}
                  >
                    総合判定: {ADOPTION_VERDICT_META[benchmarkSummary.overallVerdict].labelJa}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--text-primary)]">
                  {benchmarkSummary.recommendedScopeSummaryJa}
                </p>
              </div>

              {/* Per-Category Breakdown */}
              <div className="space-y-1.5">
                {benchmarkSummary.byCategory.map((cat) => {
                  const vMeta = ADOPTION_VERDICT_META[cat.verdict];
                  return (
                    <div
                      key={cat.category}
                      data-testid={`style-eval-cat-${cat.category}`}
                      className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10.5px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {cat.labelJa}（{cat.caseCount} 件）
                        </span>
                        <span
                          className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(vMeta.tone)}`}
                        >
                          {vMeta.labelJa}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                        <span>
                          準備: {cat.baselinePrepMinutes}→{cat.assistedPrepMinutes}分 (-
                          {cat.prepReductionPct}%)
                        </span>
                        <span>
                          手直し: {cat.baselineReworkMinutes}→{cat.assistedReworkMinutes}分 (-
                          {cat.reworkReductionPct}%)
                        </span>
                        <span>
                          見落とし: {cat.baselineMissedIssues}→{cat.assistedMissedIssues}件
                        </span>
                        <span>
                          誤指摘: {cat.baselineFalsePositives}→{cat.assistedFalsePositives}件
                        </span>
                      </div>
                      <p className="mt-1 text-[10px] text-[var(--text-secondary)]">
                        {cat.rationaleJa}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Add Evaluation Record Form (Licensed-Only Guarded) */}
            <div
              data-testid="style-add-evaluation-form"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                比較評価記録を追加（使用許可済み素材のみ受付）
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>場面カテゴリ</span>
                  <select
                    data-testid="style-eval-input-category"
                    value={evalCategory}
                    onChange={(e) => setEvalCategory(e.target.value as SceneConsistencyCategory)}
                    className="h-[26px] w-full rounded-[4px] border px-2 text-[10.5px]"
                  >
                    {(Object.keys(SCENE_CATEGORY_META) as SceneConsistencyCategory[]).map((key) => (
                      <option key={key} value={key}>
                        {SCENE_CATEGORY_META[key].labelJa}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>素材の利用許可ステータス</span>
                  <select
                    data-testid="style-eval-input-license"
                    value={evalLicenseStatus}
                    onChange={(e) => setEvalLicenseStatus(e.target.value as AssetLicenseStatus)}
                    className="h-[26px] w-full rounded-[4px] border px-2 text-[10.5px]"
                  >
                    <option value="licensed">使用許可済み（評価対象）</option>
                    <option value="restricted">社内限定（評価対象外・ブロック）</option>
                    <option value="unlicensed">未許可（評価対象外・ブロック）</option>
                  </select>
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>場面名</span>
                  <input
                    type="text"
                    value={evalSceneTitle}
                    onChange={(e) => setEvalSceneTitle(e.target.value)}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>使用見本名</span>
                  <input
                    type="text"
                    value={evalAssetTitle}
                    onChange={(e) => setEvalAssetTitle(e.target.value)}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-[10px] text-[var(--text-secondary)]">
                <label className="space-y-0.5">
                  <span>準備・通常(分)</span>
                  <input
                    type="number"
                    min={0}
                    value={evalBasePrep}
                    onChange={(e) => setEvalBasePrep(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>準備・支援(分)</span>
                  <input
                    type="number"
                    min={0}
                    value={evalAssistPrep}
                    onChange={(e) => setEvalAssistPrep(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>手直し・通常(分)</span>
                  <input
                    type="number"
                    min={0}
                    value={evalBaseRework}
                    onChange={(e) => setEvalBaseRework(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>手直し・支援(分)</span>
                  <input
                    type="number"
                    min={0}
                    value={evalAssistRework}
                    onChange={(e) => setEvalAssistRework(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>見落とし・通常</span>
                  <input
                    type="number"
                    min={0}
                    value={evalBaseMissed}
                    onChange={(e) => setEvalBaseMissed(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>見落とし・支援</span>
                  <input
                    type="number"
                    min={0}
                    value={evalAssistMissed}
                    onChange={(e) => setEvalAssistMissed(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>誤指摘・通常</span>
                  <input
                    type="number"
                    min={0}
                    value={evalBaseFp}
                    onChange={(e) => setEvalBaseFp(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
                <label className="space-y-0.5">
                  <span>誤指摘・支援</span>
                  <input
                    type="number"
                    min={0}
                    value={evalAssistFp}
                    onChange={(e) => setEvalAssistFp(Number(e.target.value))}
                    className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <input
                  type="text"
                  value={evalSubjectName}
                  onChange={(e) => setEvalSubjectName(e.target.value)}
                  aria-label="対象人物または商品名"
                  placeholder="対象人物・商品名"
                  className="h-[26px] w-[180px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  data-testid="style-eval-submit-btn"
                  onClick={handleSubmitEvaluation}
                  className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  <span>評価記録を追加して再判定</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
