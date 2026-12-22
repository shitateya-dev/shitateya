import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Columns2,
  Crosshair,
  GitCompareArrows,
  History,
  MapPin,
  MessageSquarePlus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
  User,
} from "lucide-react";
import { type ChangeEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { formatTimecode } from "../../app/timecode";
import {
  type CreateCutReviewAnnotationInput,
  CUT_ANNOTATION_STATUS_LABELS,
  CUT_VERSION_STATUS_LABELS,
  type CutReviewAnnotation,
  type CutReviewAnnotationStatus,
  type CutReviewFilterMode,
  type CutReviewJumpTarget,
  type CutVersionStatus,
  type CutVersionTake,
  compareCutVersionReferences,
  countOutOfRangeAnnotations,
  createRevisedBoardVariantDataUrl,
  filterReviewAnnotations,
  getCutFrameCount,
  localFrameIndexToMs,
  msToLocalFrameIndex,
  type RegisterCutVersionInput,
  resolveAnnotationVisibility,
  type StoryboardSharedReferenceMaster,
} from "./cutReviewEngine";
import {
  computeStoryboardTimelineLayout,
  type StoryboardCut,
  type StoryboardCutLayoutEntry,
} from "./storyboardEngine";

export type CutCompareDisplayMode = "side-by-side" | "split";

export interface CutReviewComparePanelProps {
  cuts: readonly StoryboardCut[];
  selectedCutId: string | null;
  playheadMs: number;
  fps: number;
  annotations: readonly CutReviewAnnotation[];
  sharedReferenceMaster: StoryboardSharedReferenceMaster;
  onSelectCut: (cutId: string) => void;
  onSetPlayheadMs: (timeMs: number) => void;
  onRegisterCutVersion: (cutId: string, input: RegisterCutVersionInput) => CutVersionTake | null;
  onAdoptCutVersion: (
    cutId: string,
    versionId: string,
    options?: { markApproved?: boolean },
  ) => void;
  onRollbackCutVersion: (cutId: string, targetVersionId: string, rollbackNote?: string) => void;
  onSetCutVersionStatus: (cutId: string, versionId: string, status: CutVersionStatus) => void;
  onAddAnnotation: (input: CreateCutReviewAnnotationInput) => CutReviewAnnotation | null;
  onSetAnnotationStatus: (annotationId: string, status: CutReviewAnnotationStatus) => void;
  onRemoveAnnotation: (annotationId: string) => void;
  onJumpToAnnotation: (annotationId: string, fps: number) => CutReviewJumpTarget | null;
}

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("画像の読み込みに失敗しました"));
    };
    reader.onerror = () => reject(new Error("画像ファイルの読み込みに失敗しました"));
    reader.readAsDataURL(file);
  });
}

function versionStatusBadgeClass(status: CutVersionStatus): string {
  switch (status) {
    case "approved":
      return "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 text-[var(--status-ok)]";
    case "changes_requested":
      return "border-[var(--status-danger)]/50 bg-[var(--status-danger)]/15 text-[var(--status-danger)]";
    case "in_review":
      return "border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] text-[var(--accent-focus)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]";
  }
}

function annotationStatusBadgeClass(status: CutReviewAnnotationStatus): string {
  switch (status) {
    case "resolved":
      return "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 text-[var(--status-ok)]";
    case "needs_attention":
      return "border-[var(--status-danger)]/55 bg-[var(--status-danger)]/15 text-[var(--status-danger)]";
    case "in_progress":
      return "border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15 text-[var(--status-warn)]";
    default:
      return "border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] text-[var(--accent-focus)]";
  }
}

export function CutReviewComparePanel({
  cuts,
  selectedCutId,
  playheadMs,
  fps,
  annotations,
  sharedReferenceMaster,
  onSelectCut,
  onSetPlayheadMs,
  onRegisterCutVersion,
  onAdoptCutVersion,
  onRollbackCutVersion,
  onSetCutVersionStatus,
  onAddAnnotation,
  onSetAnnotationStatus,
  onRemoveAnnotation,
  onJumpToAnnotation,
}: CutReviewComparePanelProps) {
  const layout = useMemo(() => computeStoryboardTimelineLayout(cuts), [cuts]);
  const selectedEntry: StoryboardCutLayoutEntry | null =
    layout.entries.find((e) => e.cut.cutId === selectedCutId) ?? layout.entries[0] ?? null;
  const selectedCut = selectedEntry?.cut ?? null;
  const versions = selectedCut?.versions ?? [];

  const [compareMode, setCompareMode] = useState<CutCompareDisplayMode>("side-by-side");
  const [splitPercent, setSplitPercent] = useState(50);
  const [leftVersionId, setLeftVersionId] = useState<string>("");
  const [rightVersionId, setRightVersionId] = useState<string>("");
  const [filterMode, setFilterMode] = useState<CutReviewFilterMode>("all");
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);

  // Draft annotation state
  const [draftPin, setDraftPin] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.42 });
  const [draftTargetVersionId, setDraftTargetVersionId] = useState<string>("");
  const [draftLocalFrame, setDraftLocalFrame] = useState<number>(0);
  const [draftAssignee, setDraftAssignee] = useState<string>("作画・佐藤");
  const [draftInstruction, setDraftInstruction] = useState<string>("");

  // Quick new version registration drawer state
  const [showNewVersionForm, setShowNewVersionForm] = useState(false);
  const [newVersionTitle, setNewVersionTitle] = useState("");
  const [newVersionSummary, setNewVersionSummary] = useState("");
  const [newVersionSettingLabel, setNewVersionSettingLabel] = useState(
    sharedReferenceMaster.latestSettingVersionLabel,
  );
  const [newVersionScriptLabel, setNewVersionScriptLabel] = useState(
    sharedReferenceMaster.latestScriptVersionLabel,
  );
  const [newVersionFileUrl, setNewVersionFileUrl] = useState<string | null>(null);
  const [newVersionFileName, setNewVersionFileName] = useState<string>("");
  const versionFileInputRef = useRef<HTMLInputElement>(null);

  const selectedCutFrameCount = selectedCut ? getCutFrameCount(selectedCut.durationMs, fps) : 1;
  const currentLocalTimeMs = selectedEntry
    ? Math.max(0, Math.min(selectedEntry.durationMs, playheadMs - selectedEntry.startMs))
    : 0;
  const currentLocalFrame = Math.min(
    selectedCutFrameCount - 1,
    msToLocalFrameIndex(currentLocalTimeMs, fps),
  );

  // Keep left/right comparison version selections valid when cut or version list changes
  useEffect(() => {
    if (!selectedCut || selectedCut.versions.length === 0) {
      setLeftVersionId("");
      setRightVersionId("");
      setDraftTargetVersionId("");
      return;
    }
    const verList = selectedCut.versions;
    const validLeft = verList.some((v) => v.versionId === leftVersionId);
    const validRight = verList.some((v) => v.versionId === rightVersionId);
    const defaultLeft = verList[0].versionId;
    const defaultRight =
      verList.length >= 2 ? verList[verList.length - 1].versionId : verList[0].versionId;

    if (!validLeft) setLeftVersionId(defaultLeft);
    if (!validRight) setRightVersionId(defaultRight);
    if (!verList.some((v) => v.versionId === draftTargetVersionId)) {
      setDraftTargetVersionId(selectedCut.activeVersionId || defaultRight);
    }
  }, [selectedCut, leftVersionId, rightVersionId, draftTargetVersionId]);

  const leftVersion = versions.find((v) => v.versionId === leftVersionId) ?? versions[0] ?? null;
  const rightVersion =
    versions.find((v) => v.versionId === rightVersionId) ??
    versions[versions.length - 1] ??
    versions[0] ??
    null;

  const referenceDiff = useMemo(
    () => compareCutVersionReferences(leftVersion, rightVersion),
    [leftVersion, rightVersion],
  );

  const outOfRangeCount = useMemo(
    () => countOutOfRangeAnnotations(annotations, cuts, fps),
    [annotations, cuts, fps],
  );

  const filteredAnnotations = useMemo(
    () =>
      filterReviewAnnotations(annotations, cuts, fps, {
        filter: filterMode,
        selectedCutId: selectedCut?.cutId ?? null,
      }),
    [annotations, cuts, fps, filterMode, selectedCut?.cutId],
  );

  const entryByCutId = useMemo(
    () => new Map(layout.entries.map((entry) => [entry.cut.cutId, entry])),
    [layout.entries],
  );

  const annotationIndexById = useMemo(
    () => new Map(annotations.map((ann, idx) => [ann.annotationId, idx + 1])),
    [annotations],
  );

  const handleImagePinClick = (
    event: MouseEvent<HTMLElement>,
    targetVersion: CutVersionTake | null,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    setDraftPin({
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
    });
    if (targetVersion) {
      setDraftTargetVersionId(targetVersion.versionId);
    }
    setDraftLocalFrame(currentLocalFrame);
  };

  const handleSubmitAnnotation = () => {
    if (!selectedCut || !draftInstruction.trim()) return;
    const targetVersion =
      versions.find((v) => v.versionId === draftTargetVersionId) ?? rightVersion ?? leftVersion;
    if (!targetVersion) return;

    const added = onAddAnnotation({
      cutId: selectedCut.cutId,
      localFrameIndex: draftLocalFrame,
      targetVersionId: targetVersion.versionId,
      locationPin: draftPin,
      assignee: draftAssignee,
      instruction: draftInstruction,
      status: "open",
    });
    if (added) {
      setFocusedAnnotationId(added.annotationId);
      setDraftInstruction("");
    }
  };

  const handleJumpClick = (annotationId: string) => {
    const target = onJumpToAnnotation(annotationId, fps);
    if (!target) return;
    setFocusedAnnotationId(annotationId);
    const targetCut = cuts.find((c) => c.cutId === target.cutId);
    if (targetCut) {
      const targetVer = targetCut.versions.find((v) => v.versionId === target.targetVersionId);
      if (targetVer) {
        if (
          targetCut.versions.length >= 2 &&
          targetCut.versions[0].versionId === targetVer.versionId
        ) {
          setLeftVersionId(targetVer.versionId);
          setRightVersionId(targetCut.versions[targetCut.versions.length - 1].versionId);
        } else {
          setRightVersionId(targetVer.versionId);
        }
      }
    }
  };

  const handleVersionFileUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void readImageAsDataUrl(file).then((url) => {
      setNewVersionFileUrl(url);
      setNewVersionFileName(file.name);
    });
    event.target.value = "";
  };

  const handleCreateNewVersion = () => {
    if (!selectedCut) return;
    const nextNum = selectedCut.versions.length + 1;
    const versionLabel = `v${nextNum}`;
    const mediaUrl =
      newVersionFileUrl ??
      createRevisedBoardVariantDataUrl({
        cutCode: selectedCut.cutCode,
        versionLabel,
        subtitle: newVersionTitle.trim() || "作画・表情修正版",
        motif: "closeup",
        accentHex: "#67e8f9",
      });
    const added = onRegisterCutVersion(selectedCut.cutId, {
      versionLabel,
      title: newVersionTitle.trim() || `${versionLabel} 修正版`,
      mediaUrl,
      mediaName: newVersionFileName || `${selectedCut.cutCode}_${versionLabel}.svg`,
      summary: newVersionSummary.trim() || "修正指示を反映した新版を登録",
      status: "in_review",
      activate: true,
      referenceSnapshot: {
        settingVersionLabel:
          newVersionSettingLabel.trim() || sharedReferenceMaster.latestSettingVersionLabel,
        scriptVersionLabel:
          newVersionScriptLabel.trim() || sharedReferenceMaster.latestScriptVersionLabel,
        storyContextSnapshot: selectedCut.storyContext,
      },
    });
    if (added) {
      if (selectedCut.versions[0]) {
        setLeftVersionId(selectedCut.versions[0].versionId);
      }
      setRightVersionId(added.versionId);
      setDraftTargetVersionId(added.versionId);
      setShowNewVersionForm(false);
      setNewVersionTitle("");
      setNewVersionSummary("");
      setNewVersionFileUrl(null);
      setNewVersionFileName("");
    }
  };

  const handleSeekLocalFrame = (frameIdx: number) => {
    if (!selectedEntry) return;
    const clampedFrame = Math.max(0, Math.min(selectedCutFrameCount - 1, Math.floor(frameIdx)));
    setDraftLocalFrame(clampedFrame);
    onSetPlayheadMs(selectedEntry.startMs + localFrameIndexToMs(clampedFrame, fps));
  };

  const renderVersionPins = (version: CutVersionTake | null) => {
    if (!selectedCut || !version) return null;
    const pinsForPane = annotations.filter(
      (ann) => ann.cutId === selectedCut.cutId && ann.targetVersionId === version.versionId,
    );
    return (
      <>
        {pinsForPane.map((ann) => {
          const pinNo = annotationIndexById.get(ann.annotationId) ?? 1;
          const vis = resolveAnnotationVisibility(
            ann,
            selectedCut,
            fps,
            selectedEntry ?? undefined,
          );
          const isFocused = focusedAnnotationId === ann.annotationId;
          const isOut = vis.state === "out_of_range";
          return (
            <button
              key={ann.annotationId}
              type="button"
              data-testid={`review-pin-${ann.annotationId}`}
              title={`#${pinNo} ${ann.assignee} (${ann.localFrameIndex}f): ${ann.instruction}`}
              onClick={(e) => {
                e.stopPropagation();
                handleJumpClick(ann.annotationId);
              }}
              style={{
                left: `${ann.locationPin.x * 100}%`,
                top: `${ann.locationPin.y * 100}%`,
              }}
              className={`absolute z-10 flex h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 text-[10px] font-bold shadow-md transition-transform ${
                isOut
                  ? "border-white bg-[#d94646] text-white"
                  : isFocused
                    ? "scale-115 border-white bg-[#f59e0b] text-[#111318] ring-2 ring-[#f59e0b]/60"
                    : ann.status === "resolved"
                      ? "border-white bg-[#2c9f67] text-white"
                      : "border-white bg-[#2563eb] text-white hover:scale-110"
              }`}
            >
              {pinNo}
            </button>
          );
        })}
        {draftTargetVersionId === version.versionId && (
          <div
            data-testid="review-draft-pin-marker"
            style={{
              left: `${draftPin.x * 100}%`,
              top: `${draftPin.y * 100}%`,
            }}
            className="pointer-events-none absolute flex h-[20px] w-[20px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-dashed border-[#facc15] bg-[#facc15]/25 text-[9px] font-bold text-[#facc15]"
          >
            +
          </div>
        )}
      </>
    );
  };

  if (!selectedCut) {
    return (
      <div
        data-testid="cut-review-compare-panel"
        className="flex min-h-0 flex-1 items-center justify-center bg-[var(--bg-canvas)] text-[12px] text-[var(--text-muted)]"
      >
        比較するカットを下段のボードから選択してください。
      </div>
    );
  }

  const otherCutCount = Math.max(0, cuts.length - 1);

  return (
    <section
      data-testid="cut-review-compare-panel"
      aria-label="版比較・修正指示レビュー"
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]"
    >
      <input
        ref={versionFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleVersionFileUpload}
      />

      {/* Left / Center: Comparison Viewer Stage */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-[var(--border-default)]">
        {/* Stage Toolbar */}
        <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px]">
          <div className="flex min-w-0 items-center gap-1.5">
            <GitCompareArrows className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate font-semibold text-[var(--text-primary)]">
              上映 #{(selectedEntry?.index ?? 0) + 1} · {selectedCut.cutCode} {selectedCut.title}
            </span>
            <span className="hidden shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0 text-[9px] tabular-nums text-[var(--text-secondary)] xl:inline">
              全 {versions.length} 版 · 尺 {selectedCutFrameCount}f
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Side-by-Side vs Split Toggle */}
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                data-testid="compare-mode-side-by-side-btn"
                aria-pressed={compareMode === "side-by-side"}
                onClick={() => setCompareMode("side-by-side")}
                className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
                  compareMode === "side-by-side"
                    ? "bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Columns2 className="h-3 w-3" />
                <span>並べて比較</span>
              </button>
              <button
                type="button"
                data-testid="compare-mode-split-btn"
                aria-pressed={compareMode === "split"}
                onClick={() => setCompareMode("split")}
                className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
                  compareMode === "split"
                    ? "bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>スプリット</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="cut-review-open-new-version-btn"
              onClick={() => setShowNewVersionForm((prev) => !prev)}
              className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <History className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>新版を登録</span>
            </button>
          </div>
        </div>

        {/* Out-of-Range Warning Banner */}
        {outOfRangeCount > 0 && (
          <div
            data-testid="cut-review-out-of-range-banner"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--status-danger)]/45 bg-[var(--status-danger)]/12 px-2.5 py-1 text-[10px] text-[var(--text-primary)]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
              <span className="truncate font-semibold">
                短縮により対象コマが範囲外となった修正指示が {outOfRangeCount}{" "}
                件あります（別コマへ移動せず保持中）
              </span>
            </div>
            <button
              type="button"
              data-testid="cut-review-filter-out-of-range-banner-btn"
              onClick={() => setFilterMode("out_of_range")}
              className="shrink-0 rounded-[2px] border border-[var(--status-danger)]/60 bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-danger)] hover:bg-[var(--bg-hover)]"
            >
              要確認だけ表示
            </button>
          </div>
        )}

        {/* Inline New Version Registration Drawer */}
        {showNewVersionForm && (
          <div
            data-testid="cut-review-new-version-drawer"
            className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="new-version-title-input"
                value={newVersionTitle}
                onChange={(e) => setNewVersionTitle(e.target.value)}
                placeholder={`新版タイトル（例: v${versions.length + 1} 表情修正版）`}
                className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <input
                type="text"
                data-testid="new-version-summary-input"
                value={newVersionSummary}
                onChange={(e) => setNewVersionSummary(e.target.value)}
                placeholder="変更メモ（例: 目線と眉を調整）"
                className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                onClick={() => versionFileInputRef.current?.click()}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3" />
                <span>{newVersionFileName ? newVersionFileName : "画像読込（任意）"}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="new-version-setting-label-input"
                value={newVersionSettingLabel}
                onChange={(e) => setNewVersionSettingLabel(e.target.value)}
                placeholder="参照設定版（例: 設定 v2.0）"
                className="h-[23px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <input
                type="text"
                data-testid="new-version-script-label-input"
                value={newVersionScriptLabel}
                onChange={(e) => setNewVersionScriptLabel(e.target.value)}
                placeholder="参照脚本版（例: 脚本 rev.2）"
                className="h-[23px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="new-version-submit-btn"
                onClick={handleCreateNewVersion}
                className="h-[23px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                このカットへ新版を追加
              </button>
            </div>
          </div>
        )}

        {/* Main Comparison Canvas Area */}
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2">
          {compareMode === "side-by-side" ? (
            <div className="grid min-h-0 flex-1 grid-cols-2 gap-2">
              {[
                {
                  slot: "left" as const,
                  label: "比較A（修正前）",
                  version: leftVersion,
                  selectedId: leftVersion?.versionId ?? "",
                  onSelectId: setLeftVersionId,
                  adoptTestId: "cut-review-adopt-left-btn",
                  paneTestId: "cut-review-compare-left",
                },
                {
                  slot: "right" as const,
                  label: "比較B（修正後）",
                  version: rightVersion,
                  selectedId: rightVersion?.versionId ?? "",
                  onSelectId: setRightVersionId,
                  adoptTestId: "cut-review-adopt-right-btn",
                  paneTestId: "cut-review-compare-right",
                },
              ].map((pane) => {
                const ver = pane.version;
                const isActive = Boolean(ver && selectedCut.activeVersionId === ver.versionId);
                const isApproved = Boolean(ver && selectedCut.approvedVersionId === ver.versionId);
                const canRollback = Boolean(ver && !isActive && pane.slot === "left");

                return (
                  <div
                    key={pane.slot}
                    data-testid={pane.paneTestId}
                    className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[3px] border bg-[var(--bg-panel)] ${
                      isActive ? "border-[var(--accent-focus)]" : "border-[var(--border-default)]"
                    }`}
                  >
                    {/* Pane Header */}
                    <div className="flex shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                      <div className="flex min-w-0 items-center gap-1">
                        <span className="shrink-0 font-semibold text-[var(--text-secondary)]">
                          {pane.label}
                        </span>
                        <select
                          aria-label={`${pane.label}の版を選択`}
                          data-testid={`compare-select-${pane.slot}`}
                          value={pane.selectedId}
                          onChange={(e) => pane.onSelectId(e.target.value)}
                          className="h-[20px] max-w-[150px] truncate rounded-[2px] border px-1 text-[10px]"
                        >
                          {versions.map((v) => (
                            <option key={v.versionId} value={v.versionId}>
                              {v.versionLabel} · {v.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {ver && (
                          <span
                            className={`rounded-[2px] border px-1 py-0 text-[9px] font-semibold ${versionStatusBadgeClass(ver.status)}`}
                          >
                            {CUT_VERSION_STATUS_LABELS[ver.status]}
                          </span>
                        )}
                        {isActive && (
                          <span className="rounded-[2px] bg-[var(--accent-focus)] px-1 py-0 text-[9px] font-semibold text-[var(--accent-on-solid)]">
                            採用中
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Interactive Image Stage with Click-to-Pin */}
                    <div className="relative flex min-h-[120px] flex-1 items-center justify-center overflow-hidden bg-[#101218] p-1">
                      {ver && (
                        <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[2px] border border-white/10 bg-[#14171e]">
                          <img
                            src={ver.mediaUrl}
                            alt={`${selectedCut.cutCode} ${ver.versionLabel}`}
                            className="h-full w-full select-none object-contain"
                            draggable={false}
                          />
                          <button
                            type="button"
                            aria-label={`${ver.versionLabel}の画像上で修正箇所を指定`}
                            onClick={(e) => handleImagePinClick(e, ver)}
                            className="absolute inset-0 z-0 cursor-crosshair bg-transparent"
                          />
                          {renderVersionPins(ver)}
                          <span className="pointer-events-none absolute bottom-1 left-1 z-10 rounded-[2px] bg-black/75 px-1.5 py-0.5 text-[9px] text-white/90">
                            {ver.versionLabel} · クリックで修正箇所ピン指定
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Pane Footer: Summary & Single-Cut Adopt/Rollback Action */}
                    {ver && (
                      <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                        <span className="min-w-0 truncate text-[var(--text-secondary)]">
                          {ver.summary || ver.mediaName}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {isActive ? (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-[var(--status-ok)]">
                              <CheckCircle2 className="h-3 w-3" />
                              {isApproved ? "承認・採用中" : "表示採用中"}
                            </span>
                          ) : canRollback ? (
                            <button
                              type="button"
                              data-testid={pane.adoptTestId}
                              onClick={() => onRollbackCutVersion(selectedCut.cutId, ver.versionId)}
                              className="flex h-[21px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--status-warn)] bg-[var(--status-warn)]/15 px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <RotateCcw className="h-3 w-3 text-[var(--status-warn)]" />
                              <span>このカットだけ {ver.versionLabel} へ差し戻し</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              data-testid={pane.adoptTestId}
                              onClick={() =>
                                onAdoptCutVersion(selectedCut.cutId, ver.versionId, {
                                  markApproved: true,
                                })
                              }
                              className="flex h-[21px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--status-ok)] bg-[var(--status-ok)]/15 px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <CheckCircle2 className="h-3 w-3 text-[var(--status-ok)]" />
                              <span>{ver.versionLabel} を採用・承認</span>
                            </button>
                          )}
                          <select
                            aria-label={`${ver.versionLabel}の確認状況`}
                            value={ver.status}
                            onChange={(e) =>
                              onSetCutVersionStatus(
                                selectedCut.cutId,
                                ver.versionId,
                                e.target.value as CutVersionStatus,
                              )
                            }
                            className="h-[21px] rounded-[2px] border px-1 text-[9px]"
                          >
                            {(Object.keys(CUT_VERSION_STATUS_LABELS) as CutVersionStatus[]).map(
                              (st) => (
                                <option key={st} value={st}>
                                  {CUT_VERSION_STATUS_LABELS[st]}
                                </option>
                              ),
                            )}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            /* Split Wipe Comparison View */
            <div
              data-testid="cut-review-compare-split"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
            >
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold text-[var(--text-secondary)]">左(前):</span>
                  <select
                    value={leftVersion?.versionId ?? ""}
                    onChange={(e) => setLeftVersionId(e.target.value)}
                    className="h-[20px] rounded-[2px] border px-1 text-[10px]"
                  >
                    {versions.map((v) => (
                      <option key={v.versionId} value={v.versionId}>
                        {v.versionLabel} · {v.title}
                      </option>
                    ))}
                  </select>
                  <span className="font-semibold text-[var(--text-secondary)]">右(後):</span>
                  <select
                    value={rightVersion?.versionId ?? ""}
                    onChange={(e) => setRightVersionId(e.target.value)}
                    className="h-[20px] rounded-[2px] border px-1 text-[10px]"
                  >
                    {versions.map((v) => (
                      <option key={v.versionId} value={v.versionId}>
                        {v.versionLabel} · {v.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    分割 {splitPercent}%
                  </span>
                  <input
                    type="range"
                    aria-label="スプリット比較の分割位置"
                    min={5}
                    max={95}
                    value={splitPercent}
                    onChange={(e) => setSplitPercent(Number(e.target.value))}
                    className="w-[100px]"
                  />
                </div>
              </div>
              <div className="relative flex min-h-[140px] flex-1 items-center justify-center overflow-hidden bg-[#101218] p-1.5">
                {leftVersion && rightVersion && (
                  <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[2px] border border-white/15 bg-[#14171e]">
                    <img
                      src={leftVersion.mediaUrl}
                      alt={leftVersion.versionLabel}
                      className="h-full w-full select-none object-contain"
                      draggable={false}
                    />
                    <img
                      src={rightVersion.mediaUrl}
                      alt={rightVersion.versionLabel}
                      style={{ clipPath: `inset(0 0 0 ${splitPercent}%)` }}
                      className="absolute inset-0 h-full w-full select-none object-contain"
                      draggable={false}
                    />
                    <button
                      type="button"
                      aria-label="スプリット比較上で修正箇所を指定"
                      onClick={(e) => handleImagePinClick(e, rightVersion)}
                      className="absolute inset-0 z-0 cursor-crosshair bg-transparent"
                    />
                    <div
                      style={{ left: `${splitPercent}%` }}
                      className="pointer-events-none absolute inset-y-0 z-10 w-[2px] bg-[var(--accent-focus)] shadow"
                    />
                    {renderVersionPins(rightVersion)}
                    <span className="pointer-events-none absolute left-2 top-2 z-10 rounded-[2px] bg-black/75 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                      {leftVersion.versionLabel}
                    </span>
                    <span className="pointer-events-none absolute right-2 top-2 z-10 rounded-[2px] bg-black/75 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                      {rightVersion.versionLabel}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Frame Scrubber + Setting/Script Version Comparison Strip */}
          <div className="shrink-0 space-y-1.5">
            {/* Local Frame Control Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--text-primary)]">カット内コマ:</span>
                <span
                  data-testid="cut-review-local-frame-readout"
                  className="font-timecode rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 font-semibold text-[var(--accent-focus)]"
                >
                  {currentLocalFrame}f / {selectedCutFrameCount}f
                </span>
                <input
                  type="range"
                  aria-label="カット内コマ位置"
                  min={0}
                  max={Math.max(0, selectedCutFrameCount - 1)}
                  value={currentLocalFrame}
                  onChange={(e) => handleSeekLocalFrame(Number(e.target.value))}
                  className="w-[120px] xl:w-[170px]"
                />
                <span className="font-timecode text-[var(--text-secondary)]">
                  全体 {formatTimecode(playheadMs, fps)}
                </span>
              </div>
              <span className="text-[9px] text-[var(--text-secondary)]">
                個別差し戻し対象: <strong>{selectedCut.cutCode}</strong> のみ（他 {otherCutCount}{" "}
                カット・共通最新版は不変）
              </span>
            </div>

            {/* Setting & Script Version Comparison (Close Condition #4) */}
            {leftVersion && rightVersion && (
              <div
                data-testid="cut-review-reference-diff"
                className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]"
              >
                <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                    採用した設定・脚本の版比較（差し戻し時は当時の指定も一緒に復元）
                  </span>
                  <div className="flex items-center gap-1.5">
                    {referenceDiff.hasAnyDiff ? (
                      <span
                        data-testid="cut-review-reference-diff-badge"
                        className="rounded-[2px] border border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15 px-1.5 py-0 text-[9px] font-semibold text-[var(--status-warn)]"
                      >
                        差分あり: {referenceDiff.changedFields.join("・")}
                      </span>
                    ) : (
                      <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[9px] text-[var(--text-secondary)]">
                        設定・脚本の版は同一
                      </span>
                    )}
                    <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[9px] text-[var(--text-muted)] xl:inline">
                      共通最新: {sharedReferenceMaster.latestSettingVersionLabel} /{" "}
                      {sharedReferenceMaster.latestScriptVersionLabel}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {[
                    { key: "left", title: leftVersion.versionLabel, take: leftVersion },
                    { key: "right", title: rightVersion.versionLabel, take: rightVersion },
                  ].map(({ key, title, take }) => {
                    const snap = take.referenceSnapshot;
                    const ctx = snap.storyContextSnapshot;
                    const costumeSummary =
                      ctx?.characters.map((c) => `${c.name}(${c.costume})`).join(" / ") ||
                      "人物指定なし";
                    return (
                      <div
                        key={key}
                        className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {title}: {snap.settingVersionLabel}
                          </span>
                          <span className="shrink-0 rounded-[2px] bg-[var(--bg-surface)] px-1 text-[9px] text-[var(--accent-focus)]">
                            {snap.scriptVersionLabel}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[9px] text-[var(--text-secondary)]">
                          衣装: {costumeSummary}
                        </p>
                        {ctx?.scriptExcerpt && (
                          <p className="truncate text-[9px] text-[var(--text-muted)]">
                            脚本: {ctx.scriptExcerpt}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Right Sidebar: Review Annotations List & Registration Form */}
      <aside
        data-testid="cut-review-sidebar"
        aria-label="修正指示一覧と登録"
        className="flex min-h-0 w-[360px] shrink-0 flex-col overflow-hidden bg-[var(--bg-panel)] xl:w-[410px]"
      >
        {/* Filter Header */}
        <div className="flex h-[32px] shrink-0 items-center justify-between gap-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px]">
          <div className="flex items-center gap-0.5">
            {(
              [
                { id: "all", label: `すべて (${annotations.length})` },
                { id: "active_cut", label: "選択カット" },
                { id: "open", label: "未完了" },
                { id: "out_of_range", label: `要確認 (${outOfRangeCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`review-filter-${tab.id}`}
                aria-pressed={filterMode === tab.id}
                onClick={() => setFilterMode(tab.id)}
                className={`h-[21px] rounded-[2px] border px-1.5 text-[10px] font-semibold transition-colors ${
                  filterMode === tab.id
                    ? tab.id === "out_of_range" && outOfRangeCount > 0
                      ? "border-[var(--status-danger)] bg-[var(--status-danger)]/15 text-[var(--status-danger)]"
                      : "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Annotation Cards */}
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
          {filteredAnnotations.length === 0 ? (
            <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-center text-[10px] text-[var(--text-muted)]">
              該当する修正指示はありません。左の比較画像をクリックしてピンを置き、下のフォームから登録できます。
            </div>
          ) : (
            filteredAnnotations.map((ann) => {
              const entry = entryByCutId.get(ann.cutId);
              const cut = entry?.cut;
              const vis = resolveAnnotationVisibility(ann, cut, fps, entry);
              const pinNo = annotationIndexById.get(ann.annotationId) ?? 1;
              const isOut = vis.state === "out_of_range" || vis.state === "missing_cut";
              const isFocused = focusedAnnotationId === ann.annotationId;

              return (
                <div
                  key={ann.annotationId}
                  data-testid={`review-annotation-card-${ann.annotationId}`}
                  className={`space-y-1.5 rounded-[3px] border p-2 text-[10px] transition-colors ${
                    isOut
                      ? "border-[var(--status-danger)]/70 bg-[var(--status-danger)]/8"
                      : isFocused
                        ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                  }`}
                >
                  {/* Card Top Meta Row */}
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <span
                        className={`flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white ${
                          isOut ? "bg-[#d94646]" : "bg-[#2563eb]"
                        }`}
                      >
                        {pinNo}
                      </span>
                      <span className="shrink-0 font-bold text-[var(--text-primary)]">
                        {cut?.cutCode ?? "削除済"}
                      </span>
                      {vis.screeningOrder !== null && (
                        <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 text-[9px] text-[var(--text-secondary)]">
                          上映 #{vis.screeningOrder}
                        </span>
                      )}
                      <span className="font-timecode shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 text-[9px] text-[var(--accent-focus)]">
                        {ann.localFrameIndex}f
                      </span>
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[9px] text-[var(--text-secondary)]">
                        {vis.targetVersionLabel ?? "版不明"}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <select
                        aria-label={`指示 #${pinNo} の確認状況`}
                        value={ann.status}
                        onChange={(e) =>
                          onSetAnnotationStatus(
                            ann.annotationId,
                            e.target.value as CutReviewAnnotationStatus,
                          )
                        }
                        className={`h-[19px] rounded-[2px] border px-1 text-[9px] font-semibold ${annotationStatusBadgeClass(ann.status)}`}
                      >
                        {(
                          Object.keys(CUT_ANNOTATION_STATUS_LABELS) as CutReviewAnnotationStatus[]
                        ).map((st) => (
                          <option key={st} value={st}>
                            {CUT_ANNOTATION_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        aria-label={`指示 #${pinNo} を削除`}
                        onClick={() => onRemoveAnnotation(ann.annotationId)}
                        className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Out-of-Range Alert Chip */}
                  {isOut && (
                    <div
                      data-testid={`annotation-out-of-range-${ann.annotationId}`}
                      className="flex items-start gap-1 rounded-[2px] border border-[var(--status-danger)]/50 bg-[var(--status-danger)]/15 px-1.5 py-1 text-[9px] font-semibold text-[var(--status-danger)]"
                    >
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                      <span>{vis.reason}</span>
                    </div>
                  )}

                  {/* Instruction Body */}
                  <p className="leading-snug text-[var(--text-primary)]">{ann.instruction}</p>

                  {/* Assignee, Pin & Jump Action */}
                  <div className="flex items-center justify-between gap-1 pt-0.5 text-[9px] text-[var(--text-secondary)]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex items-center gap-0.5 truncate">
                        <User className="h-2.5 w-2.5 shrink-0" />
                        {ann.assignee}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums text-[var(--text-muted)]">
                        <MapPin className="h-2.5 w-2.5" />X{Math.round(ann.locationPin.x * 100)}% Y
                        {Math.round(ann.locationPin.y * 100)}%
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid={`annotation-jump-btn-${ann.annotationId}`}
                      onClick={() => {
                        if (cut) onSelectCut(cut.cutId);
                        handleJumpClick(ann.annotationId);
                      }}
                      className="flex h-[20px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/60 bg-[var(--accent-tint)] px-1.5 text-[9px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Crosshair className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                      <span>この場面・コマへ戻る</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* New Review Annotation Form */}
        <div
          data-testid="cut-review-new-annotation-form"
          className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10px]"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
              <MessageSquarePlus className="h-3 w-3 text-[var(--accent-focus)]" />
              {selectedCut.cutCode} へ修正指示を追加
            </span>
            <span
              data-testid="draft-pin-coords-badge"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0 text-[9px] tabular-nums text-[var(--text-secondary)]"
            >
              ピン X{Math.round(draftPin.x * 100)}% / Y{Math.round(draftPin.y * 100)}%
            </span>
          </div>

          <div className="grid grid-cols-[1fr_72px_1fr] gap-1">
            <select
              aria-label="対象の版"
              data-testid="annotation-form-version-select"
              value={draftTargetVersionId}
              onChange={(e) => setDraftTargetVersionId(e.target.value)}
              className="h-[23px] rounded-[2px] border px-1 text-[10px]"
            >
              {versions.map((v) => (
                <option key={v.versionId} value={v.versionId}>
                  対象: {v.versionLabel}
                </option>
              ))}
            </select>
            <input
              type="number"
              aria-label="カット内コマ番号"
              data-testid="annotation-form-frame-input"
              min={0}
              max={Math.max(0, selectedCutFrameCount - 1)}
              value={draftLocalFrame}
              onChange={(e) => setDraftLocalFrame(Math.max(0, Number(e.target.value) || 0))}
              title="カット先頭からのコマ番号 (0始まり)"
              className="h-[23px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-center text-[10px] tabular-nums text-[var(--text-primary)]"
            />
            <input
              type="text"
              aria-label="担当者"
              data-testid="annotation-form-assignee-input"
              value={draftAssignee}
              onChange={(e) => setDraftAssignee(e.target.value)}
              placeholder="担当者名"
              className="h-[23px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            />
          </div>

          <div className="flex items-center gap-1">
            <input
              type="text"
              aria-label="修正指示内容"
              data-testid="annotation-form-instruction-input"
              value={draftInstruction}
              onChange={(e) => setDraftInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmitAnnotation();
                }
              }}
              placeholder="修正箇所への具体的な指示を入力..."
              className="h-[25px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="annotation-form-submit-btn"
              disabled={!draftInstruction.trim()}
              onClick={handleSubmitAnnotation}
              className="h-[25px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              登録
            </button>
          </div>
        </div>
      </aside>
    </section>
  );
}
