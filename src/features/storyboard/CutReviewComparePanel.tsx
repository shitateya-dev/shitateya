import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Crosshair,
  Download,
  Edit3,
  GitCompareArrows,
  History,
  Layers,
  MapPin,
  MessageSquare,
  MessageSquarePlus,
  Redo2,
  RotateCcw,
  Search,
  Send,
  Share2,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  Upload,
  User,
  X,
} from "lucide-react";
import { type ChangeEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { formatTimecode } from "../../app/timecode";
import {
  buildCutReviewSummaryMarkdown,
  type CreateCutReviewAnnotationInput,
  CUT_ANNOTATION_STATUS_LABELS,
  CUT_VERSION_STATUS_LABELS,
  type CutAnnotationMarkup,
  type CutAnnotationMarkupKind,
  type CutReviewAnnotation,
  type CutReviewAnnotationStatus,
  type CutReviewFilterMode,
  type CutReviewJumpTarget,
  type CutReviewReply,
  type CutVersionStatus,
  type CutVersionTake,
  clampReviewLocalFrame,
  compareCutVersionReferences,
  countOutOfRangeAnnotations,
  createRevisedBoardVariantDataUrl,
  filterReviewAnnotations,
  getCutFrameCount,
  localFrameIndexToMs,
  msToLocalFrameIndex,
  normalizeAnnotationMarkup,
  type RegisterCutVersionInput,
  resolveAnnotationVisibility,
  resolveCutVersionActionKind,
  resolveNextOpenAnnotationId,
  type StoryboardSharedReferenceMaster,
} from "./cutReviewEngine";
import {
  CUT_REVIEW_UNDO_LIMIT,
  type CutReviewImportDuplicatePolicy,
  exportCutReviewCsv,
  exportCutReviewJson,
  exportCutReviewMarkdown,
  filterAnnotationsBySearch,
  planCutReviewImport,
} from "./cutReviewExport";
import {
  computeStoryboardTimelineLayout,
  type StoryboardCut,
  type StoryboardCutLayoutEntry,
} from "./storyboardEngine";

export type CutCompareDisplayMode = "side-by-side" | "split" | "flip";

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
  onEditAnnotationInstruction?: (annotationId: string, nextInstruction: string) => boolean;
  onAddAnnotationReply?: (
    annotationId: string,
    author: string,
    body: string,
  ) => CutReviewReply | null;
  onSetAnnotationStatus: (annotationId: string, status: CutReviewAnnotationStatus) => void;
  onRemoveAnnotation: (annotationId: string) => void;
  onJumpToAnnotation: (annotationId: string, fps: number) => CutReviewJumpTarget | null;
  initialCompareMode?: CutCompareDisplayMode;
}

const MAX_REVIEW_BYTES = 5 * 1024 * 1024;
const MAX_REVIEW_SHORT_LEN = 80;
const MAX_REVIEW_TITLE_LEN = 120;
const MAX_REVIEW_BODY_LEN = 1000;
const MAX_REVIEW_SEARCH_LEN = 120;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const utf8Encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function hasDisallowedControlChars(text: string, allowNewlines = false): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_REVIEW_BYTES) {
      reject(new Error("画像ファイルサイズが上限（5 MB）を超えています"));
      return;
    }
    if (file.type) {
      if (!file.type.startsWith("image/")) {
        reject(new Error("画像ファイル（PNG / JPEG / WebP / SVG 等）を選択してください"));
        return;
      }
    } else if (!IMAGE_EXT_RE.test(file.name)) {
      reject(new Error("画像形式を判別できません。拡張子付きの画像ファイルを選択してください"));
      return;
    }
    if (typeof FileReader === "undefined") {
      reject(new Error("この環境では画像ファイルを読み込めません"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("画像の読み込みに失敗しました"));
        return;
      }
      if (!reader.result.startsWith("data:image/")) {
        reject(new Error("有効な画像データとして読み込めませんでした"));
        return;
      }
      resolve(reader.result);
    };
    reader.onerror = () => reject(new Error("画像ファイルの読み込みに失敗しました"));
    reader.onabort = () => reject(new Error("画像ファイルの読み込みが中断されました"));
    try {
      reader.readAsDataURL(file);
    } catch {
      reject(new Error("画像ファイルの読み込みを開始できませんでした"));
    }
  });
}

function parseStrictCutFrameDraft(
  raw: string,
  frameCount: number,
):
  | { readonly ok: true; readonly frame: number }
  | { readonly ok: false; readonly message: string } {
  const maxFrame = Math.max(0, frameCount - 1);
  if (hasDisallowedControlChars(raw, false)) {
    return { ok: false, message: "コマ番号に制御文字が含まれています" };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `コマ番号は 0〜${maxFrame} の半角整数で入力してください`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > maxFrame) {
    return {
      ok: false,
      message: `コマ番号は 0〜${maxFrame} の範囲で指定してください`,
    };
  }
  return { ok: true, frame: value };
}

function makeDeduplicatedKeyFactory() {
  const seen = new Map<string, number>();
  return (base: string): string => {
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  };
}

function validateOptionalVersionText(raw: string, label: string, maxLen: number): string | null {
  if (raw.length === 0) return null;
  if (hasDisallowedControlChars(raw, false)) {
    return `${label}に制御文字が含まれています`;
  }
  if (raw.trim().length === 0) {
    return `${label}は空白のみにできません（未入力のままにするか文言を入力してください）`;
  }
  if (raw.length > maxLen) {
    return `${label}は ${maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）`;
  }
  return null;
}

function versionStatusBadgeClass(status: CutVersionStatus): string {
  switch (status) {
    case "approved":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "changes_requested":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "in_review":
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]";
  }
}

function annotationStatusBadgeClass(status: CutReviewAnnotationStatus): string {
  switch (status) {
    case "resolved":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "needs_attention":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "in_progress":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    default:
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
  }
}

function annotationStrokeColor(
  status: CutReviewAnnotationStatus,
  isOut: boolean,
  isFocused: boolean,
): string {
  if (isOut) return "var(--status-danger)";
  if (isFocused) return "var(--status-warn)";
  if (status === "resolved") return "var(--status-ok)";
  return "var(--accent-focus)";
}

interface AnnotationHistorySnapshot {
  readonly cutId: string;
  readonly localFrameIndex: number;
  readonly targetVersionId: string;
  readonly locationPin: { x: number; y: number };
  readonly markup?: CutAnnotationMarkup;
  readonly assignee: string;
  readonly status: CutReviewAnnotationStatus;
  readonly instruction: string;
  readonly replies: readonly { author: string; body: string }[];
}

type ReviewHistoryEntry =
  | { kind: "add"; annotationId: string; snapshot: AnnotationHistorySnapshot }
  | { kind: "remove"; annotationId: string; snapshot: AnnotationHistorySnapshot }
  | {
      kind: "edit";
      annotationId: string;
      beforeInstruction: string;
      afterInstruction: string;
    }
  | {
      kind: "status";
      annotationId: string;
      beforeStatus: CutReviewAnnotationStatus;
      afterStatus: CutReviewAnnotationStatus;
    };

function snapshotAnnotation(ann: CutReviewAnnotation): AnnotationHistorySnapshot {
  return {
    cutId: ann.cutId,
    localFrameIndex: ann.localFrameIndex,
    targetVersionId: ann.targetVersionId,
    locationPin: { x: ann.locationPin.x, y: ann.locationPin.y },
    markup: ann.markup ? { ...ann.markup } : undefined,
    assignee: ann.assignee,
    status: ann.status,
    instruction: ann.instruction,
    replies: (ann.replies ?? []).map((r) => ({ author: r.author, body: r.body })),
  };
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
  onEditAnnotationInstruction,
  onAddAnnotationReply,
  onSetAnnotationStatus,
  onRemoveAnnotation,
  onJumpToAnnotation,
  initialCompareMode = "side-by-side",
}: CutReviewComparePanelProps) {
  const layout = useMemo(() => computeStoryboardTimelineLayout(cuts), [cuts]);
  const selectedEntry: StoryboardCutLayoutEntry | null =
    layout.entries.find((e) => e.cut.cutId === selectedCutId) ?? layout.entries[0] ?? null;
  const selectedCut = selectedEntry?.cut ?? null;
  const versions = selectedCut?.versions ?? [];

  const [compareMode, setCompareMode] = useState<CutCompareDisplayMode>(initialCompareMode);
  const [splitPercent, setSplitPercent] = useState(50);
  const [flipShowingSide, setFlipShowingSide] = useState<"left" | "right">("right");
  const [leftVersionId, setLeftVersionId] = useState<string>("");
  const [rightVersionId, setRightVersionId] = useState<string>("");
  const [filterMode, setFilterMode] = useState<CutReviewFilterMode>("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Dedicated annotation Undo/Redo with remappable IDs (handles parent re-minting IDs on restore)
  const [undoStack, setUndoStack] = useState<ReviewHistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<ReviewHistoryEntry[]>([]);
  const idAliasMapRef = useRef<Map<string, string>>(new Map());
  const selfMutationPendingRef = useRef(0);
  const prevAnnotationsRef = useRef<readonly CutReviewAnnotation[]>(annotations);

  // 3-format export & safe JSON import drawer state
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeText, setExchangeText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<CutReviewImportDuplicatePolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const resolveCurrentAnnotationId = (origId: string): string => {
    let cur = origId;
    const seen = new Set<string>();
    while (idAliasMapRef.current.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = idAliasMapRef.current.get(cur) ?? cur;
    }
    return cur;
  };

  const pushHistory = (entry: ReviewHistoryEntry) => {
    setUndoStack((prev) => [...prev.slice(-(CUT_REVIEW_UNDO_LIMIT - 1)), entry]);
    setRedoStack([]);
  };

  const markSelfMutation = () => {
    selfMutationPendingRef.current = 1;
  };

  const clearSelfMutation = () => {
    selfMutationPendingRef.current = 0;
  };

  useEffect(() => {
    if (prevAnnotationsRef.current !== annotations) {
      prevAnnotationsRef.current = annotations;
      if (selfMutationPendingRef.current > 0) {
        selfMutationPendingRef.current -= 1;
      } else {
        // External annotations replacement resets panel-local history safely
        setUndoStack([]);
        setRedoStack([]);
        idAliasMapRef.current.clear();
      }
    }
  }, [annotations]);

  // Draft annotation state (Pin / Box / Arrow)
  const [draftMarkupKind, setDraftMarkupKind] = useState<CutAnnotationMarkupKind>("pin");
  const [draftPin, setDraftPin] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.42 });
  const [draftMarkup, setDraftMarkup] = useState<CutAnnotationMarkup | undefined>(undefined);
  const [draftTargetVersionId, setDraftTargetVersionId] = useState<string>("");
  const [draftLocalFrame, setDraftLocalFrame] = useState<number>(0);
  const [draftLocalFrameText, setDraftLocalFrameText] = useState<string>("0");
  const [draftAssignee, setDraftAssignee] = useState<string>("作画・佐藤");
  const [draftInstruction, setDraftInstruction] = useState<string>("");
  const [annotationFormError, setAnnotationFormError] = useState<string | null>(null);
  const [brokenImageKeys, setBrokenImageKeys] = useState<ReadonlySet<string>>(() => new Set());
  const copyTimerRef = useRef<number | null>(null);
  const copyGenRef = useRef(0);
  const uploadGenRef = useRef(0);
  const mountedRef = useRef(true);
  const splitSliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSplitSliderDrag } = splitSliderDrafts;
  const displaySplitPercent = splitSliderDrafts.getValue("cut.splitPercent", splitPercent);
  const activeStageElementRef = useRef<HTMLElement | null>(null);
  const lastMoveEventRef = useRef<Event | null>(null);
  const draftMarkupKindRef = useRef(draftMarkupKind);
  draftMarkupKindRef.current = draftMarkupKind;
  const stageDragRef = useRef<StudioDragSessionController<
    {
      pin: { x: number; y: number };
      markup: CutAnnotationMarkup | undefined;
      targetVersionId: string;
      localFrame: number;
    },
    {
      startX: number;
      startY: number;
      versionId: string;
      pin: { x: number; y: number };
      markup: CutAnnotationMarkup | undefined;
    }
  > | null>(null);

  // Inline annotation edit & reply thread UI state
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [editingInstructionDraft, setEditingInstructionDraft] = useState<string>("");
  const [editingInstructionError, setEditingInstructionError] = useState<string | null>(null);
  const [replyOpenAnnotationId, setReplyOpenAnnotationId] = useState<string | null>(null);
  const [replyAuthorDraft, setReplyAuthorDraft] = useState<string>("作画・佐藤");
  const [replyBodyDraft, setReplyBodyDraft] = useState<string>("");
  const [replyError, setReplyError] = useState<string | null>(null);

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
  const [newVersionError, setNewVersionError] = useState<string | null>(null);
  const versionFileInputRef = useRef<HTMLInputElement>(null);

  const selectedCutFrameCount = selectedCut ? getCutFrameCount(selectedCut.durationMs, fps) : 1;
  const currentLocalTimeMs = selectedEntry
    ? Math.max(0, Math.min(selectedEntry.durationMs, playheadMs - selectedEntry.startMs))
    : 0;
  const currentLocalFrame = clampReviewLocalFrame(
    msToLocalFrameIndex(currentLocalTimeMs, fps),
    selectedCutFrameCount,
  );

  // カット切替・尺変更時に修正指示フォームの対象コマ番号を有効範囲内へ自動同期（前カットのコマ番号残留による誤登録防止）
  const prevCutIdRef = useRef<string | null>(selectedCut?.cutId ?? null);
  useEffect(() => {
    const nextCutId = selectedCut?.cutId ?? null;
    if (prevCutIdRef.current !== nextCutId) {
      prevCutIdRef.current = nextCutId;
      uploadGenRef.current += 1;
      const synced = clampReviewLocalFrame(currentLocalFrame, selectedCutFrameCount);
      setDraftLocalFrame(synced);
      setDraftLocalFrameText(String(synced));
      setDraftMarkup(undefined);
      setAnnotationFormError(null);
      setNewVersionError(null);
    } else {
      setDraftLocalFrame((prev) => {
        const clamped = clampReviewLocalFrame(prev, selectedCutFrameCount);
        if (clamped !== prev) {
          setDraftLocalFrameText(String(clamped));
        }
        return clamped;
      });
    }
  }, [selectedCut?.cutId, selectedCutFrameCount, currentLocalFrame]);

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

  const uniqueAssignees = useMemo(() => {
    const set = new Set<string>();
    for (const ann of annotations) {
      if (ann.assignee.trim()) set.add(ann.assignee.trim());
    }
    return Array.from(set);
  }, [annotations]);

  const openAnnotationCount = useMemo(
    () =>
      annotations.filter(
        (ann) =>
          ann.status === "open" || ann.status === "in_progress" || ann.status === "needs_attention",
      ).length,
    [annotations],
  );

  const filteredByModeAndAssignee = useMemo(
    () =>
      filterReviewAnnotations(annotations, cuts, fps, {
        filter: filterMode,
        selectedCutId: selectedCut?.cutId ?? null,
        assignee: assigneeFilter,
      }),
    [annotations, cuts, fps, filterMode, selectedCut?.cutId, assigneeFilter],
  );

  const filteredAnnotations = useMemo(
    () => filterAnnotationsBySearch(filteredByModeAndAssignee, cuts, searchQuery),
    [filteredByModeAndAssignee, cuts, searchQuery],
  );

  const hasActiveFilter =
    filterMode !== "all" || assigneeFilter !== "all" || searchQuery.trim().length > 0;

  const handleClearFilters = () => {
    setFilterMode("all");
    setAssigneeFilter("all");
    setSearchQuery("");
  };

  const restoreFromSnapshot = (
    origId: string,
    snap: AnnotationHistorySnapshot,
  ): CutReviewAnnotation | null => {
    const added = onAddAnnotation({
      cutId: snap.cutId,
      localFrameIndex: snap.localFrameIndex,
      targetVersionId: snap.targetVersionId,
      locationPin: { x: snap.locationPin.x, y: snap.locationPin.y },
      markup: snap.markup ? { ...snap.markup } : undefined,
      assignee: snap.assignee,
      instruction: snap.instruction,
      status: snap.status,
    });
    if (added) {
      markSelfMutation();
      if (added.annotationId !== origId) {
        idAliasMapRef.current.set(origId, added.annotationId);
      }
      if (onAddAnnotationReply) {
        for (const rep of snap.replies) {
          onAddAnnotationReply(added.annotationId, rep.author, rep.body);
        }
      }
      setFocusedAnnotationId(added.annotationId);
    } else {
      clearSelfMutation();
    }
    return added;
  };

  const handleUndoAnnotation = () => {
    if (undoStack.length === 0) return;
    const entry = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(CUT_REVIEW_UNDO_LIMIT - 1)), entry]);

    if (entry.kind === "add") {
      markSelfMutation();
      onRemoveAnnotation(resolveCurrentAnnotationId(entry.annotationId));
      setExchangeFeedback({ kind: "ok", text: "修正指示の追加を取り消しました。" });
    } else if (entry.kind === "remove") {
      const restored = restoreFromSnapshot(entry.annotationId, entry.snapshot);
      if (restored) {
        setExchangeFeedback({ kind: "ok", text: "削除した修正指示を復元しました。" });
      } else {
        setExchangeFeedback({ kind: "error", text: "削除した修正指示の復元に失敗しました。" });
      }
    } else if (entry.kind === "edit") {
      if (!onEditAnnotationInstruction) {
        clearSelfMutation();
        setExchangeFeedback({ kind: "error", text: "修正指示の文面編集を戻せませんでした。" });
        return;
      }
      const ok = onEditAnnotationInstruction(
        resolveCurrentAnnotationId(entry.annotationId),
        entry.beforeInstruction,
      );
      if (ok) {
        markSelfMutation();
        setExchangeFeedback({ kind: "ok", text: "修正指示の文面編集を戻しました。" });
      } else {
        clearSelfMutation();
        setExchangeFeedback({ kind: "error", text: "修正指示の文面編集を戻せませんでした。" });
      }
    } else if (entry.kind === "status") {
      markSelfMutation();
      onSetAnnotationStatus(resolveCurrentAnnotationId(entry.annotationId), entry.beforeStatus);
      setExchangeFeedback({ kind: "ok", text: "修正指示の対応状況を戻しました。" });
    }
  };

  const handleRedoAnnotation = () => {
    if (redoStack.length === 0) return;
    const entry = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(CUT_REVIEW_UNDO_LIMIT - 1)), entry]);

    if (entry.kind === "add") {
      const restored = restoreFromSnapshot(entry.annotationId, entry.snapshot);
      if (restored) {
        setExchangeFeedback({ kind: "ok", text: "修正指示の追加をやり直しました。" });
      } else {
        setExchangeFeedback({ kind: "error", text: "修正指示の追加をやり直せませんでした。" });
      }
    } else if (entry.kind === "remove") {
      markSelfMutation();
      onRemoveAnnotation(resolveCurrentAnnotationId(entry.annotationId));
      setExchangeFeedback({ kind: "ok", text: "修正指示の削除をやり直しました。" });
    } else if (entry.kind === "edit") {
      if (!onEditAnnotationInstruction) {
        clearSelfMutation();
        setExchangeFeedback({
          kind: "error",
          text: "修正指示の文面編集をやり直せませんでした。",
        });
        return;
      }
      const ok = onEditAnnotationInstruction(
        resolveCurrentAnnotationId(entry.annotationId),
        entry.afterInstruction,
      );
      if (ok) {
        markSelfMutation();
        setExchangeFeedback({ kind: "ok", text: "修正指示の文面編集をやり直しました。" });
      } else {
        clearSelfMutation();
        setExchangeFeedback({
          kind: "error",
          text: "修正指示の文面編集をやり直せませんでした。",
        });
      }
    } else if (entry.kind === "status") {
      markSelfMutation();
      onSetAnnotationStatus(resolveCurrentAnnotationId(entry.annotationId), entry.afterStatus);
      setExchangeFeedback({ kind: "ok", text: "修正指示の対応状況をやり直しました。" });
    }
  };

  const handleRemoveWithHistory = (ann: CutReviewAnnotation) => {
    const snap = snapshotAnnotation(ann);
    markSelfMutation();
    onRemoveAnnotation(ann.annotationId);
    pushHistory({ kind: "remove", annotationId: ann.annotationId, snapshot: snap });
  };

  const handleStatusChangeWithHistory = (
    ann: CutReviewAnnotation,
    nextStatus: CutReviewAnnotationStatus,
  ) => {
    if (ann.status === nextStatus) return;
    markSelfMutation();
    onSetAnnotationStatus(ann.annotationId, nextStatus);
    pushHistory({
      kind: "status",
      annotationId: ann.annotationId,
      beforeStatus: ann.status,
      afterStatus: nextStatus,
    });
  };

  const handleEditWithHistory = (ann: CutReviewAnnotation, nextInstruction: string): boolean => {
    if (!onEditAnnotationInstruction) {
      setEditingInstructionError("この画面では修正指示の文面を編集できません");
      return false;
    }
    if (hasDisallowedControlChars(nextInstruction, true)) {
      setEditingInstructionError("修正指示に制御文字が含まれています");
      return false;
    }
    const trimmed = nextInstruction.trim();
    if (!trimmed) {
      setEditingInstructionError("修正指示の文面を入力してください");
      return false;
    }
    if (nextInstruction.length > MAX_REVIEW_BODY_LEN) {
      setEditingInstructionError(
        `修正指示は ${MAX_REVIEW_BODY_LEN} 文字以内で入力してください（現在 ${nextInstruction.length} 文字）`,
      );
      return false;
    }
    if (trimmed === ann.instruction.trim()) {
      setEditingInstructionError(null);
      return true;
    }
    const ok = onEditAnnotationInstruction(ann.annotationId, trimmed);
    if (ok) {
      markSelfMutation();
      setEditingInstructionError(null);
      pushHistory({
        kind: "edit",
        annotationId: ann.annotationId,
        beforeInstruction: ann.instruction,
        afterInstruction: trimmed,
      });
    } else {
      clearSelfMutation();
      setEditingInstructionError("修正指示の文面を保存できませんでした");
    }
    return ok;
  };

  const handleExportMarkdown = () => {
    setExchangeText(exportCutReviewMarkdown(annotations, cuts, fps));
    setExchangeFeedback({ kind: "ok", text: "リテイク文書（Markdown）を書き出しました。" });
  };

  const handleExportCsv = () => {
    setExchangeText(exportCutReviewCsv(annotations, cuts, fps));
    setExchangeFeedback({
      kind: "ok",
      text: "一覧表（CSV・UTF-8 BOM付・数式防御済）を書き出しました。",
    });
  };

  const handleExportJson = () => {
    setExchangeText(exportCutReviewJson(annotations, cuts, fps));
    setExchangeFeedback({
      kind: "ok",
      text: "共有データ（JSON・内部識別子なし）を書き出しました。",
    });
  };

  const handleImportJson = () => {
    if (!exchangeText.trim()) {
      setExchangeFeedback({ kind: "error", text: "取り込む JSON データを入力してください。" });
      return;
    }
    if (utf8ByteLength(exchangeText) > MAX_REVIEW_BYTES) {
      setExchangeFeedback({
        kind: "error",
        text: "共有 JSON のサイズが上限（5 MB）を超えています。",
      });
      return;
    }
    if (hasDisallowedControlChars(exchangeText, true)) {
      setExchangeFeedback({
        kind: "error",
        text: "共有 JSON に制御文字が含まれています。不正な文字を取り除いてください。",
      });
      return;
    }
    const plan = planCutReviewImport(annotations, cuts, fps, exchangeText, duplicatePolicy);
    if (plan.error) {
      setExchangeFeedback({ kind: "error", text: plan.error });
      return;
    }
    let mutated = false;
    for (const action of plan.actions) {
      if (action.kind === "add") {
        const added = onAddAnnotation({
          cutId: action.cutId,
          targetVersionId: action.targetVersionId,
          localFrameIndex: action.localFrameIndex,
          locationPin: action.locationPin,
          markup: action.markup,
          assignee: action.assignee,
          status: action.status,
          instruction: action.instruction,
        });
        if (added) {
          mutated = true;
          if (onAddAnnotationReply) {
            for (const rep of action.replies) {
              onAddAnnotationReply(added.annotationId, rep.author, rep.body);
            }
          }
        }
      } else {
        onEditAnnotationInstruction?.(action.existingAnnotationId, action.instruction);
        onSetAnnotationStatus(action.existingAnnotationId, action.status);
        mutated = true;
      }
    }
    if (mutated) {
      markSelfMutation();
    } else {
      clearSelfMutation();
    }
    if (
      plan.addedCount === 0 &&
      plan.overwrittenCount === 0 &&
      plan.renamedCount === 0 &&
      plan.actions.length === 0
    ) {
      setExchangeFeedback({
        kind: "error",
        text: `有効な取り込み対象がありませんでした（${plan.summary}）。`,
      });
      return;
    }
    if (plan.actions.length > 0 && !mutated) {
      setExchangeFeedback({
        kind: "error",
        text: "取り込み先の修正指示を反映できませんでした（入力内容や対象カットをご確認ください）。",
      });
      return;
    }
    setExchangeFeedback({ kind: "ok", text: `取込完了: ${plan.summary}` });
  };

  const entryByCutId = useMemo(
    () => new Map(layout.entries.map((entry) => [entry.cut.cutId, entry])),
    [layout.entries],
  );

  const annotationIndexById = useMemo(
    () => new Map(annotations.map((ann, idx) => [ann.annotationId, idx + 1])),
    [annotations],
  );

  // カット切替・比較モード・比較版変更時は進行中ドラッグを安全に復元・破棄する
  const versionIdsKey = versions.map((v) => v.versionId).join(",");
  const prevDragScopeRef = useRef({
    cutId: selectedCut?.cutId ?? null,
    compareMode,
    leftVersionId,
    rightVersionId,
    flipShowingSide,
    versionIdsKey,
  });
  useEffect(() => {
    const prev = prevDragScopeRef.current;
    const nextCutId = selectedCut?.cutId ?? null;
    if (
      prev.cutId !== nextCutId ||
      prev.compareMode !== compareMode ||
      prev.leftVersionId !== leftVersionId ||
      prev.rightVersionId !== rightVersionId ||
      prev.flipShowingSide !== flipShowingSide ||
      prev.versionIdsKey !== versionIdsKey
    ) {
      prevDragScopeRef.current = {
        cutId: nextCutId,
        compareMode,
        leftVersionId,
        rightVersionId,
        flipShowingSide,
        versionIdsKey,
      };
      stageDragRef.current?.cancel();
      cancelSplitSliderDrag();
    }
  }, [
    cancelSplitSliderDrag,
    compareMode,
    flipShowingSide,
    leftVersionId,
    rightVersionId,
    selectedCut?.cutId,
    versionIdsKey,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyGenRef.current += 1;
      uploadGenRef.current += 1;
      stageDragRef.current?.dispose();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const readNormalizedFromRect = (clientX: number, clientY: number, el: HTMLElement | null) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x =
      Math.round(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * 1000) / 1000;
    const y =
      Math.round(Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) * 1000) / 1000;
    return { x, y };
  };

  const applyDragGeometry = (
    pointerId: number,
    pos: { x: number; y: number },
    startX: number,
    startY: number,
    versionId: string,
  ) => {
    const kind = draftMarkupKindRef.current;
    if (kind === "box") {
      const minX = Math.min(startX, pos.x);
      const minY = Math.min(startY, pos.y);
      const w = Math.abs(pos.x - startX);
      const h = Math.abs(pos.y - startY);
      const nextMarkup = normalizeAnnotationMarkup({ kind: "box", x: minX, y: minY, w, h });
      const nextPin = { x: minX, y: minY };
      stageDragRef.current?.update(pointerId, {
        startX,
        startY,
        versionId,
        pin: nextPin,
        markup: nextMarkup,
      });
      setDraftMarkup(nextMarkup);
      setDraftPin(nextPin);
    } else if (kind === "arrow") {
      const nextMarkup = normalizeAnnotationMarkup({
        kind: "arrow",
        fromX: startX,
        fromY: startY,
        toX: pos.x,
        toY: pos.y,
      });
      const nextPin = { x: startX, y: startY };
      stageDragRef.current?.update(pointerId, {
        startX,
        startY,
        versionId,
        pin: nextPin,
        markup: nextMarkup,
      });
      setDraftMarkup(nextMarkup);
      setDraftPin(nextPin);
    }
  };

  if (!stageDragRef.current) {
    stageDragRef.current = createStudioDragSessionController({
      hasChanged: () => true,
      onWindowPointerMove: (event, session) => {
        if (event === lastMoveEventRef.current) return;
        const pos = readNormalizedFromRect(
          event.clientX,
          event.clientY,
          activeStageElementRef.current,
        );
        if (!pos) return;
        applyDragGeometry(
          event.pointerId,
          pos,
          session.draft.startX,
          session.draft.startY,
          session.draft.versionId,
        );
      },
      onCommit: (draft) => {
        activeStageElementRef.current = null;
        setDraftPin(draft.pin);
        setDraftMarkup(draft.markup);
      },
      onCancel: (origin) => {
        activeStageElementRef.current = null;
        setDraftPin(origin.pin);
        setDraftMarkup(origin.markup);
        setDraftTargetVersionId(origin.targetVersionId);
        setDraftLocalFrame(origin.localFrame);
        setDraftLocalFrameText(String(origin.localFrame));
      },
      onRestore: () => {
        activeStageElementRef.current = null;
      },
    });
  }

  const handleStagePointerDown = (
    event: PointerEvent<HTMLElement>,
    targetVersion: CutVersionTake | null,
  ) => {
    if (!isPrimaryPointerEvent(event) || stageDragRef.current?.isActive()) return;
    const pos = readNormalizedFromRect(event.clientX, event.clientY, event.currentTarget);
    if (!pos || !targetVersion) return;

    if (draftMarkupKind === "pin") {
      setDraftTargetVersionId(targetVersion.versionId);
      setDraftLocalFrame(currentLocalFrame);
      setDraftLocalFrameText(String(currentLocalFrame));
      setDraftPin(pos);
      setDraftMarkup(undefined);
      return;
    }

    const originSnapshot = {
      pin: { ...draftPin },
      markup: draftMarkup,
      targetVersionId: draftTargetVersionId,
      localFrame: draftLocalFrame,
    };
    const initialMarkup =
      draftMarkupKind === "box"
        ? normalizeAnnotationMarkup({ kind: "box", x: pos.x, y: pos.y, w: 0.14, h: 0.12 })
        : normalizeAnnotationMarkup({
            kind: "arrow",
            fromX: pos.x,
            fromY: pos.y,
            toX: pos.x + 0.12,
            toY: pos.y - 0.08,
          });
    const controller = stageDragRef.current;
    if (!controller) return;
    activeStageElementRef.current = event.currentTarget;
    const started = controller.begin({
      pointerId: event.pointerId,
      button: event.button,
      origin: originSnapshot,
      initialDraft: {
        startX: pos.x,
        startY: pos.y,
        versionId: targetVersion.versionId,
        pin: pos,
        markup: initialMarkup,
      },
      target: event.currentTarget,
    });
    if (!started) {
      activeStageElementRef.current = null;
      return;
    }
    setDraftTargetVersionId(targetVersion.versionId);
    setDraftLocalFrame(currentLocalFrame);
    setDraftLocalFrameText(String(currentLocalFrame));
    setDraftPin(pos);
    setDraftMarkup(initialMarkup);
  };

  const handleStagePointerMove = (
    event: PointerEvent<HTMLElement>,
    targetVersion: CutVersionTake | null,
  ) => {
    const active = stageDragRef.current?.getActive();
    if (
      !active ||
      active.pointerId !== event.pointerId ||
      !targetVersion ||
      active.draft.versionId !== targetVersion.versionId
    ) {
      return;
    }
    const pos = readNormalizedFromRect(event.clientX, event.clientY, event.currentTarget);
    if (!pos) return;
    lastMoveEventRef.current = event.nativeEvent;
    applyDragGeometry(
      event.pointerId,
      pos,
      active.draft.startX,
      active.draft.startY,
      active.draft.versionId,
    );
  };

  const handleStagePointerUp = (event: PointerEvent<HTMLElement>) => {
    stageDragRef.current?.commit(event.pointerId);
  };

  const handleStagePointerCancel = (event: PointerEvent<HTMLElement>) => {
    stageDragRef.current?.cancel(event.pointerId);
  };

  const handleSubmitAnnotation = () => {
    if (!selectedCut) return;
    const frameParsed = parseStrictCutFrameDraft(draftLocalFrameText, selectedCutFrameCount);
    if (!frameParsed.ok) {
      setAnnotationFormError(frameParsed.message);
      return;
    }
    if (hasDisallowedControlChars(draftAssignee, false)) {
      setAnnotationFormError("担当者名に制御文字が含まれています");
      return;
    }
    if (draftAssignee.length > MAX_REVIEW_SHORT_LEN) {
      setAnnotationFormError(
        `担当者名は ${MAX_REVIEW_SHORT_LEN} 文字以内で入力してください（現在 ${draftAssignee.length} 文字）`,
      );
      return;
    }
    if (hasDisallowedControlChars(draftInstruction, true)) {
      setAnnotationFormError("修正指示内容に制御文字が含まれています");
      return;
    }
    if (!draftInstruction.trim()) {
      setAnnotationFormError("修正指示内容を入力してください");
      return;
    }
    if (draftInstruction.length > MAX_REVIEW_BODY_LEN) {
      setAnnotationFormError(
        `修正指示内容は ${MAX_REVIEW_BODY_LEN} 文字以内で入力してください（現在 ${draftInstruction.length} 文字）`,
      );
      return;
    }
    const targetVersion =
      versions.find((v) => v.versionId === draftTargetVersionId) ?? rightVersion ?? leftVersion;
    if (!targetVersion) {
      setAnnotationFormError("対象の版が見つかりませんでした");
      return;
    }

    const effectiveMarkup =
      draftMarkupKind === "pin"
        ? undefined
        : normalizeAnnotationMarkup(
            draftMarkup ??
              (draftMarkupKind === "box"
                ? { kind: "box", x: draftPin.x - 0.07, y: draftPin.y - 0.06, w: 0.14, h: 0.12 }
                : {
                    kind: "arrow",
                    fromX: draftPin.x,
                    fromY: draftPin.y,
                    toX: draftPin.x + 0.12,
                    toY: draftPin.y - 0.08,
                  }),
          );

    const added = onAddAnnotation({
      cutId: selectedCut.cutId,
      localFrameIndex: frameParsed.frame,
      targetVersionId: targetVersion.versionId,
      locationPin: draftPin,
      markup: effectiveMarkup,
      assignee: draftAssignee,
      instruction: draftInstruction,
      status: "open",
    });
    if (added) {
      markSelfMutation();
      pushHistory({
        kind: "add",
        annotationId: added.annotationId,
        snapshot: snapshotAnnotation(added),
      });
      setFocusedAnnotationId(added.annotationId);
      setDraftLocalFrame(frameParsed.frame);
      setDraftLocalFrameText(String(frameParsed.frame));
      setDraftInstruction("");
      setDraftMarkup(undefined);
      setAnnotationFormError(null);
    } else {
      clearSelfMutation();
      setAnnotationFormError("修正指示を登録できませんでした");
    }
  };

  const handleJumpClick = (annotationId: string) => {
    const target = onJumpToAnnotation(annotationId, fps);
    if (!target) return;
    setFocusedAnnotationId(annotationId);
    const targetCut = cuts.find((c) => c.cutId === target.cutId);
    if (targetCut) {
      const targetFrameCount = getCutFrameCount(targetCut.durationMs, fps);
      const clampedFrame = clampReviewLocalFrame(target.localFrameIndex, targetFrameCount);
      setDraftLocalFrame(clampedFrame);
      setDraftLocalFrameText(String(clampedFrame));
      const targetVer = targetCut.versions.find((v) => v.versionId === target.targetVersionId);
      if (targetVer) {
        if (
          targetCut.versions.length >= 2 &&
          targetCut.versions[0].versionId === targetVer.versionId
        ) {
          setLeftVersionId(targetVer.versionId);
          setRightVersionId(targetCut.versions[targetCut.versions.length - 1].versionId);
          setFlipShowingSide("left");
        } else {
          setRightVersionId(targetVer.versionId);
          setFlipShowingSide("right");
        }
      }
    }
  };

  const handleCycleOpenAnnotation = (direction: -1 | 1) => {
    const nextId = resolveNextOpenAnnotationId(annotations, focusedAnnotationId, direction);
    if (!nextId) return;
    const ann = annotations.find((a) => a.annotationId === nextId);
    if (ann) onSelectCut(ann.cutId);
    handleJumpClick(nextId);
  };

  const handleCopySummary = async () => {
    const gen = ++copyGenRef.current;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== "function"
    ) {
      setCopiedSummary(false);
      setExchangeFeedback({
        kind: "error",
        text: "この環境ではクリップボードへのコピーを利用できません。",
      });
      return;
    }
    const text = buildCutReviewSummaryMarkdown(annotations, cuts, fps);
    try {
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      setCopiedSummary(true);
      setExchangeFeedback({
        kind: "ok",
        text: "修正指示サマリーをクリップボードへコピーしました。",
      });
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!mountedRef.current || gen !== copyGenRef.current) return;
        setCopiedSummary(false);
      }, 1800);
    } catch {
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      setCopiedSummary(false);
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへのコピーに失敗しました。書出・共有から手動でコピーしてください。",
      });
    }
  };

  const handleVersionFileUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const gen = ++uploadGenRef.current;
    void readImageAsDataUrl(file)
      .then((url) => {
        if (!mountedRef.current || gen !== uploadGenRef.current) return;
        setNewVersionFileUrl(url);
        setNewVersionFileName(file.name);
        setNewVersionError(null);
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || gen !== uploadGenRef.current) return;
        setNewVersionError(
          err instanceof Error ? err.message : "画像ファイルの読み込みに失敗しました",
        );
      });
  };

  const handleClearNewVersionFile = () => {
    uploadGenRef.current += 1;
    setNewVersionFileUrl(null);
    setNewVersionFileName("");
    setNewVersionError(null);
  };

  const handleCreateNewVersion = () => {
    if (!selectedCut) return;
    const validationError =
      validateOptionalVersionText(newVersionTitle, "新版タイトル", MAX_REVIEW_TITLE_LEN) ??
      validateOptionalVersionText(newVersionSummary, "変更メモ", MAX_REVIEW_BODY_LEN) ??
      validateOptionalVersionText(newVersionSettingLabel, "参照設定版", MAX_REVIEW_SHORT_LEN) ??
      validateOptionalVersionText(newVersionScriptLabel, "参照脚本版", MAX_REVIEW_SHORT_LEN);
    if (validationError) {
      setNewVersionError(validationError);
      return;
    }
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
      uploadGenRef.current += 1;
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
      setNewVersionError(null);
    } else {
      setNewVersionError("新版の登録に失敗しました");
    }
  };

  const handleSeekLocalFrame = (frameIdx: number) => {
    if (!selectedEntry) return;
    const clampedFrame = clampReviewLocalFrame(frameIdx, selectedCutFrameCount);
    setDraftLocalFrame(clampedFrame);
    setDraftLocalFrameText(String(clampedFrame));
    onSetPlayheadMs(selectedEntry.startMs + localFrameIndexToMs(clampedFrame, fps));
  };

  const renderVersionActionControls = (
    ver: CutVersionTake | null,
    testIdPrefix: string,
    compact = false,
  ) => {
    if (!selectedCut || !ver) return null;
    const actionKind = resolveCutVersionActionKind(
      versions,
      selectedCut.activeVersionId,
      ver.versionId,
    );
    const isApproved = selectedCut.approvedVersionId === ver.versionId;

    return (
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        {actionKind === "active" ? (
          <span
            data-testid={`${testIdPrefix}-active-badge`}
            className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[var(--status-ok)]"
          >
            <CheckCircle2 className="h-3 w-3 shrink-0" />
            <span>{isApproved ? "承認・採用中" : "表示採用中"}</span>
          </span>
        ) : actionKind === "rollback" ? (
          <button
            type="button"
            data-testid={testIdPrefix}
            onClick={() => onRollbackCutVersion(selectedCut.cutId, ver.versionId)}
            className="flex h-[21px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 text-[10px] font-semibold text-[var(--tone-amber-fg)] enabled:hover:brightness-105"
          >
            <RotateCcw className="h-3 w-3" />
            <span>
              {compact
                ? `${ver.versionLabel}へ差し戻し`
                : `このカットだけ ${ver.versionLabel} へ差し戻し`}
            </span>
          </button>
        ) : (
          <button
            type="button"
            data-testid={testIdPrefix}
            onClick={() =>
              onAdoptCutVersion(selectedCut.cutId, ver.versionId, {
                markApproved: true,
              })
            }
            className="flex h-[21px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 text-[10px] font-semibold text-[var(--tone-emerald-fg)] enabled:hover:brightness-105"
          >
            <CheckCircle2 className="h-3 w-3" />
            <span>{ver.versionLabel} を採用・承認</span>
          </button>
        )}
        <select
          aria-label={`${ver.versionLabel}の確認状況`}
          data-testid={`${testIdPrefix}-status-select`}
          value={ver.status}
          onChange={(e) =>
            onSetCutVersionStatus(
              selectedCut.cutId,
              ver.versionId,
              e.target.value as CutVersionStatus,
            )
          }
          className="h-[21px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
        >
          {(Object.keys(CUT_VERSION_STATUS_LABELS) as CutVersionStatus[]).map((st) => (
            <option key={st} value={st}>
              {CUT_VERSION_STATUS_LABELS[st]}
            </option>
          ))}
        </select>
      </div>
    );
  };

  const markImageBroken = (imageKey: string) => {
    setBrokenImageKeys((prev) => {
      if (prev.has(imageKey)) return prev;
      const next = new Set(prev);
      next.add(imageKey);
      return next;
    });
  };

  const renderStageImage = (
    version: CutVersionTake,
    paneScope: "left" | "right" | "split-left" | "split-right" | "flip",
    alt: string,
  ) => {
    const imageKey = `${paneScope}:${version.versionId}:${version.mediaUrl}`;
    if (brokenImageKeys.has(imageKey)) {
      return (
        <div
          data-testid={`review-image-fallback-${paneScope}`}
          role="img"
          aria-label={`${alt} の画像を読み込めませんでした`}
          className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[var(--bg-surface)] p-3 text-center text-[11px] text-[var(--text-secondary)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
          <span className="font-semibold text-[var(--text-primary)]">
            {version.versionLabel} の画像を読み込めませんでした
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            URL または添付ファイルをご確認ください
          </span>
        </div>
      );
    }
    return (
      <img
        key={imageKey}
        src={version.mediaUrl}
        alt={alt}
        className="h-full w-full select-none object-contain"
        draggable={false}
        onError={() => markImageBroken(imageKey)}
      />
    );
  };

  const renderVersionAnnotationsOverlay = (
    version: CutVersionTake | null,
    showDraft = true,
    paneScope: "left" | "right" | "split-left" | "split-right" | "flip" = "left",
  ) => {
    if (!selectedCut || !version) return null;
    const pinsForPane = annotations.filter(
      (ann) => ann.cutId === selectedCut.cutId && ann.targetVersionId === version.versionId,
    );
    const hasDraftOnThisVersion = showDraft && draftTargetVersionId === version.versionId;
    const markerScope = `${paneScope}-${version.versionId}`;

    return (
      <>
        {/* SVG 図形注釈（囲み枠・矢印）＋ドラフトプレビュー */}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 z-[5] h-full w-full"
          aria-hidden="true"
        >
          <defs>
            <marker
              id={`rev-arrow-${markerScope}`}
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 6 3 L 0 6 z" fill="var(--status-warn)" />
            </marker>
            <marker
              id={`rev-arrow-blue-${markerScope}`}
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 6 3 L 0 6 z" fill="var(--accent-focus)" />
            </marker>
            <marker
              id={`rev-arrow-green-${markerScope}`}
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 6 3 L 0 6 z" fill="var(--status-ok)" />
            </marker>
            <marker
              id={`rev-arrow-red-${markerScope}`}
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 6 3 L 0 6 z" fill="var(--status-danger)" />
            </marker>
          </defs>
          {pinsForPane.map((ann) => {
            if (!ann.markup) return null;
            const vis = resolveAnnotationVisibility(
              ann,
              selectedCut,
              fps,
              selectedEntry ?? undefined,
            );
            const isOut = vis.state === "out_of_range";
            const isFocused = focusedAnnotationId === ann.annotationId;
            const stroke = annotationStrokeColor(ann.status, isOut, isFocused);
            if (ann.markup.kind === "box") {
              return (
                <rect
                  key={`shape_${ann.annotationId}`}
                  data-testid={`review-markup-box-${ann.annotationId}`}
                  x={ann.markup.x * 100}
                  y={ann.markup.y * 100}
                  width={ann.markup.w * 100}
                  height={ann.markup.h * 100}
                  fill={stroke}
                  fillOpacity="0.14"
                  stroke={stroke}
                  strokeWidth={isFocused ? "1.1" : "0.85"}
                  vectorEffect="non-scaling-stroke"
                />
              );
            }
            const markerId = isOut
              ? `rev-arrow-red-${markerScope}`
              : isFocused
                ? `rev-arrow-${markerScope}`
                : ann.status === "resolved"
                  ? `rev-arrow-green-${markerScope}`
                  : `rev-arrow-blue-${markerScope}`;
            return (
              <line
                key={`shape_${ann.annotationId}`}
                data-testid={`review-markup-arrow-${ann.annotationId}`}
                x1={ann.markup.fromX * 100}
                y1={ann.markup.fromY * 100}
                x2={ann.markup.toX * 100}
                y2={ann.markup.toY * 100}
                stroke={stroke}
                strokeWidth={isFocused ? "1.2" : "0.95"}
                markerEnd={`url(#${markerId})`}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}

          {hasDraftOnThisVersion && draftMarkup?.kind === "box" && (
            <rect
              data-testid="review-draft-markup-box"
              x={draftMarkup.x * 100}
              y={draftMarkup.y * 100}
              width={draftMarkup.w * 100}
              height={draftMarkup.h * 100}
              fill="var(--status-warn)"
              fillOpacity="0.16"
              stroke="var(--status-warn)"
              strokeWidth="1"
              strokeDasharray="2 1.5"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {hasDraftOnThisVersion && draftMarkup?.kind === "arrow" && (
            <line
              data-testid="review-draft-markup-arrow"
              x1={draftMarkup.fromX * 100}
              y1={draftMarkup.fromY * 100}
              x2={draftMarkup.toX * 100}
              y2={draftMarkup.toY * 100}
              stroke="var(--status-warn)"
              strokeWidth="1.1"
              strokeDasharray="2 1.5"
              markerEnd={`url(#rev-arrow-${markerScope})`}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {/* 番号ピンボタン */}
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
                  ? "border-[var(--bg-panel)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : isFocused
                    ? "scale-115 border-[var(--status-warn)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] ring-2 ring-[var(--status-warn)]/60"
                    : ann.status === "resolved"
                      ? "border-[var(--bg-panel)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                      : "border-[var(--bg-panel)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)] hover:scale-110"
              }`}
            >
              {pinNo}
            </button>
          );
        })}

        {hasDraftOnThisVersion && (
          <div
            data-testid="review-draft-pin-marker"
            style={{
              left: `${draftPin.x * 100}%`,
              top: `${draftPin.y * 100}%`,
            }}
            className="pointer-events-none absolute z-10 flex h-[20px] w-[20px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-dashed border-[var(--status-warn)] bg-[var(--tone-amber-bg)] text-[10px] font-bold text-[var(--tone-amber-fg)]"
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

  const searchError = hasDisallowedControlChars(searchQuery, false)
    ? "検索語に制御文字が含まれています。"
    : searchQuery.length > MAX_REVIEW_SEARCH_LEN
      ? `検索語は ${MAX_REVIEW_SEARCH_LEN} 文字以内で入力してください（現在 ${searchQuery.length} 文字）。`
      : null;

  const otherCutCount = Math.max(0, cuts.length - 1);
  const flipVersion = flipShowingSide === "left" ? leftVersion : rightVersion;

  return (
    <section
      data-testid="cut-review-compare-panel"
      aria-label="版比較・修正指示レビュー"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-canvas)] lg:flex-row lg:overflow-hidden"
    >
      <input
        ref={versionFileInputRef}
        data-testid="new-version-file-input"
        aria-label="新版画像ファイルを選択"
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleVersionFileUpload}
      />

      {/* Left / Center: Comparison Viewer Stage */}
      <section className="flex min-h-[320px] min-w-0 shrink-0 flex-col overflow-hidden border-b border-[var(--border-default)] lg:min-h-0 lg:flex-1 lg:shrink lg:border-r lg:border-b-0">
        {/* Stage Toolbar */}
        <div className="flex min-h-[32px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px]">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <GitCompareArrows className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate font-semibold text-[var(--text-primary)]">
              上映 #{(selectedEntry?.index ?? 0) + 1} · {selectedCut.cutCode} {selectedCut.title}
            </span>
            <span className="hidden shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] tabular-nums text-[var(--text-secondary)] xl:inline">
              全 {versions.length} 版 · 尺 {selectedCutFrameCount}f
            </span>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {/* Side-by-Side / Split / Flip Toggle */}
            <div className="flex flex-wrap items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                data-testid="compare-mode-side-by-side-btn"
                aria-pressed={compareMode === "side-by-side"}
                onClick={() => setCompareMode("side-by-side")}
                className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
                  compareMode === "side-by-side"
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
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
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>スプリット</span>
              </button>
              <button
                type="button"
                data-testid="compare-mode-flip-btn"
                aria-pressed={compareMode === "flip"}
                onClick={() => setCompareMode("flip")}
                className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
                  compareMode === "flip"
                    ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Layers className="h-3 w-3" />
                <span>交互切替</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="cut-review-open-new-version-btn"
              onClick={() =>
                setShowNewVersionForm((prev) => {
                  const next = !prev;
                  if (!next) {
                    uploadGenRef.current += 1;
                    setNewVersionError(null);
                  }
                  return next;
                })
              }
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
            role="alert"
            data-testid="cut-review-out-of-range-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-semibold">
                短縮により対象コマが範囲外となった修正指示が {outOfRangeCount}{" "}
                件あります（別コマへ移動せず保持中）
              </span>
            </div>
            <button
              type="button"
              data-testid="cut-review-filter-out-of-range-banner-btn"
              onClick={() => setFilterMode("out_of_range")}
              className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)]"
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
                aria-label="新版タイトル"
                value={newVersionTitle}
                onChange={(e) => {
                  if (newVersionError) setNewVersionError(null);
                  setNewVersionTitle(e.target.value);
                }}
                placeholder={`新版タイトル（例: v${versions.length + 1} 表情修正版）`}
                className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <input
                type="text"
                data-testid="new-version-summary-input"
                aria-label="変更メモ"
                value={newVersionSummary}
                onChange={(e) => {
                  if (newVersionError) setNewVersionError(null);
                  setNewVersionSummary(e.target.value);
                }}
                placeholder="変更メモ（例: 目線と眉を調整）"
                className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="new-version-file-btn"
                onClick={() => versionFileInputRef.current?.click()}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3" />
                <span className="max-w-[160px] truncate">
                  {newVersionFileName ? newVersionFileName : "画像読込（任意）"}
                </span>
              </button>
              {newVersionFileUrl && (
                <button
                  type="button"
                  data-testid="new-version-file-clear-btn"
                  onClick={handleClearNewVersionFile}
                  className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                  <span>画像解除</span>
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-testid="new-version-setting-label-input"
                aria-label="参照設定版"
                value={newVersionSettingLabel}
                onChange={(e) => {
                  if (newVersionError) setNewVersionError(null);
                  setNewVersionSettingLabel(e.target.value);
                }}
                placeholder="参照設定版（例: 設定 v2.0）"
                className="h-[23px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <input
                type="text"
                data-testid="new-version-script-label-input"
                aria-label="参照脚本版"
                value={newVersionScriptLabel}
                onChange={(e) => {
                  if (newVersionError) setNewVersionError(null);
                  setNewVersionScriptLabel(e.target.value);
                }}
                placeholder="参照脚本版（例: 脚本 rev.2）"
                className="h-[23px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="new-version-submit-btn"
                onClick={handleCreateNewVersion}
                className="h-[23px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                このカットへ新版を追加
              </button>
            </div>
            {newVersionError && (
              <p
                role="alert"
                data-testid="new-version-error"
                className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {newVersionError}
              </p>
            )}
          </div>
        )}

        {/* Main Comparison Canvas Area */}
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2">
          {compareMode === "side-by-side" && (
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 md:grid-cols-2">
              {[
                {
                  slot: "left" as const,
                  label: "比較A",
                  version: leftVersion,
                  selectedId: leftVersion?.versionId ?? "",
                  onSelectId: setLeftVersionId,
                  adoptTestId: "cut-review-adopt-left-btn",
                  paneTestId: "cut-review-compare-left",
                },
                {
                  slot: "right" as const,
                  label: "比較B",
                  version: rightVersion,
                  selectedId: rightVersion?.versionId ?? "",
                  onSelectId: setRightVersionId,
                  adoptTestId: "cut-review-adopt-right-btn",
                  paneTestId: "cut-review-compare-right",
                },
              ].map((pane) => {
                const ver = pane.version;
                const isActive = Boolean(ver && selectedCut.activeVersionId === ver.versionId);

                return (
                  <div
                    key={pane.slot}
                    data-testid={pane.paneTestId}
                    className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[3px] border bg-[var(--bg-panel)] ${
                      isActive ? "border-[var(--accent-focus)]" : "border-[var(--border-default)]"
                    }`}
                  >
                    {/* Pane Header */}
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <span className="shrink-0 font-semibold text-[var(--text-secondary)]">
                          {pane.label}
                        </span>
                        <select
                          aria-label={`${pane.label}の版を選択`}
                          data-testid={`compare-select-${pane.slot}`}
                          value={pane.selectedId}
                          onChange={(e) => pane.onSelectId(e.target.value)}
                          className="h-[20px] min-w-0 max-w-[150px] flex-1 truncate rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                        >
                          {versions.map((v) => (
                            <option key={v.versionId} value={v.versionId}>
                              {v.versionLabel} · {v.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        {ver && (
                          <span
                            className={`rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${versionStatusBadgeClass(ver.status)}`}
                          >
                            {CUT_VERSION_STATUS_LABELS[ver.status]}
                          </span>
                        )}
                        {isActive && (
                          <span className="rounded-[2px] bg-[var(--accent-focus)] px-1 py-0 text-[10px] font-semibold text-[var(--accent-on-solid)]">
                            採用中
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Interactive Image Stage with Pin / Box / Arrow Drag */}
                    <div className="relative flex min-h-[120px] flex-1 items-center justify-center overflow-hidden bg-[var(--bg-canvas)] p-1">
                      {ver && (
                        <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                          {renderStageImage(
                            ver,
                            pane.slot,
                            `${selectedCut.cutCode} ${ver.versionLabel}`,
                          )}
                          <button
                            type="button"
                            aria-label={`${ver.versionLabel}の画像上で修正箇所を指定`}
                            onPointerDown={(e) => handleStagePointerDown(e, ver)}
                            onPointerMove={(e) => handleStagePointerMove(e, ver)}
                            onPointerUp={handleStagePointerUp}
                            onPointerCancel={handleStagePointerCancel}
                            onLostPointerCapture={handleStagePointerCancel}
                            className="absolute inset-0 z-0 cursor-crosshair bg-transparent"
                          />
                          {renderVersionAnnotationsOverlay(ver, true, pane.slot)}
                          <span className="pointer-events-none absolute bottom-1 left-1 z-10 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]">
                            {ver.versionLabel} ·{" "}
                            {draftMarkupKind === "box"
                              ? "ドラッグで囲み枠指定"
                              : draftMarkupKind === "arrow"
                                ? "ドラッグで矢印指定"
                                : "クリックでピン指定"}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Pane Footer: Summary & Version-Order Adopt/Rollback Action */}
                    {ver && (
                      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                        <span className="min-w-0 truncate text-[var(--text-secondary)]">
                          {ver.summary || ver.mediaName}
                        </span>
                        {renderVersionActionControls(ver, pane.adoptTestId)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {compareMode === "split" && (
            <div
              data-testid="cut-review-compare-split"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-[var(--text-secondary)]">左(A):</span>
                  <select
                    aria-label="スプリット左の版を選択"
                    data-testid="split-select-left"
                    value={leftVersion?.versionId ?? ""}
                    onChange={(e) => setLeftVersionId(e.target.value)}
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {versions.map((v) => (
                      <option key={v.versionId} value={v.versionId}>
                        {v.versionLabel} · {v.title}
                      </option>
                    ))}
                  </select>
                  <span className="font-semibold text-[var(--text-secondary)]">右(B):</span>
                  <select
                    aria-label="スプリット右の版を選択"
                    data-testid="split-select-right"
                    value={rightVersion?.versionId ?? ""}
                    onChange={(e) => setRightVersionId(e.target.value)}
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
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
                    分割 {displaySplitPercent}%
                  </span>
                  <input
                    type="range"
                    aria-label="スプリット比較の分割位置"
                    min={5}
                    max={95}
                    value={displaySplitPercent}
                    {...splitSliderDrafts.bindRange(
                      "cut.splitPercent",
                      splitPercent,
                      undefined,
                      (val) => setSplitPercent(val),
                    )}
                    className="w-[100px] accent-[var(--accent-focus)]"
                  />
                </div>
              </div>

              <div className="relative flex min-h-[140px] flex-1 items-center justify-center overflow-hidden bg-[var(--bg-canvas)] p-1.5">
                {leftVersion && rightVersion && (
                  <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                    {/* 右側ベース層（比較B画像） */}
                    {renderStageImage(rightVersion, "split-right", rightVersion.versionLabel)}

                    {/* 左側クリップ層（比較A画像） */}
                    <div
                      className="pointer-events-none absolute inset-0"
                      style={{ clipPath: `inset(0 ${100 - displaySplitPercent}% 0 0)` }}
                    >
                      {renderStageImage(leftVersion, "split-left", leftVersion.versionLabel)}
                    </div>

                    {/* ステージクリック・ドラッグ受付層 */}
                    <button
                      type="button"
                      aria-label="スプリット比較上で修正箇所を指定"
                      onPointerDown={(e) => handleStagePointerDown(e, rightVersion)}
                      onPointerMove={(e) => handleStagePointerMove(e, rightVersion)}
                      onPointerUp={handleStagePointerUp}
                      onPointerCancel={handleStagePointerCancel}
                      onLostPointerCapture={handleStagePointerCancel}
                      className="absolute inset-0 z-0 cursor-crosshair bg-transparent"
                    />

                    {/* 右版注釈オーバーレイ（右領域へクリップ） */}
                    <div
                      className="pointer-events-none absolute inset-0 z-10"
                      style={{ clipPath: `inset(0 0 0 ${displaySplitPercent}%)` }}
                    >
                      {renderVersionAnnotationsOverlay(rightVersion, true, "split-right")}
                    </div>

                    {/* 左版注釈オーバーレイ（左領域へクリップ） */}
                    <div
                      className="pointer-events-none absolute inset-0 z-10"
                      style={{ clipPath: `inset(0 ${100 - displaySplitPercent}% 0 0)` }}
                    >
                      {renderVersionAnnotationsOverlay(leftVersion, false, "split-left")}
                    </div>

                    <div
                      style={{ left: `${displaySplitPercent}%` }}
                      className="pointer-events-none absolute inset-y-0 z-20 w-[2px] bg-[var(--accent-focus)] shadow"
                    />
                    <span className="pointer-events-none absolute left-2 top-2 z-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                      左: {leftVersion.versionLabel}
                    </span>
                    <span className="pointer-events-none absolute right-2 top-2 z-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                      右: {rightVersion.versionLabel}
                    </span>
                  </div>
                )}
              </div>

              {/* スプリット比較でも左版・右版それぞれの採用・差し戻しと確認状況をその場で操作可能 */}
              <div
                data-testid="cut-review-split-actions-bar"
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-[var(--text-secondary)]">
                    左({leftVersion?.versionLabel}):
                  </span>
                  {renderVersionActionControls(leftVersion, "cut-review-split-left-action", true)}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-[var(--text-secondary)]">
                    右({rightVersion?.versionLabel}):
                  </span>
                  {renderVersionActionControls(rightVersion, "cut-review-split-right-action", true)}
                </div>
              </div>
            </div>
          )}

          {compareMode === "flip" && (
            <div
              data-testid="cut-review-compare-flip"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="cut-review-flip-toggle-btn"
                    onClick={() =>
                      setFlipShowingSide((prev) => (prev === "left" ? "right" : "left"))
                    }
                    className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    <Layers className="h-3 w-3" />
                    <span>
                      表示中: {flipShowingSide === "left" ? "A" : "B"}（{flipVersion?.versionLabel}
                      ）を交互切替
                    </span>
                  </button>
                  <select
                    aria-label="交互切替Aの版"
                    value={leftVersion?.versionId ?? ""}
                    onChange={(e) => setLeftVersionId(e.target.value)}
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {versions.map((v) => (
                      <option key={v.versionId} value={v.versionId}>
                        A: {v.versionLabel}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="交互切替Bの版"
                    value={rightVersion?.versionId ?? ""}
                    onChange={(e) => setRightVersionId(e.target.value)}
                    className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {versions.map((v) => (
                      <option key={v.versionId} value={v.versionId}>
                        B: {v.versionLabel}
                      </option>
                    ))}
                  </select>
                </div>
                {renderVersionActionControls(flipVersion, "cut-review-flip-action", true)}
              </div>

              <div className="relative flex min-h-[140px] flex-1 items-center justify-center overflow-hidden bg-[var(--bg-canvas)] p-1.5">
                {flipVersion && (
                  <div className="relative aspect-video max-h-full max-w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
                    {renderStageImage(
                      flipVersion,
                      "flip",
                      `${selectedCut.cutCode} ${flipVersion.versionLabel}`,
                    )}
                    <button
                      type="button"
                      aria-label="交互切替画面上で修正箇所を指定"
                      onPointerDown={(e) => handleStagePointerDown(e, flipVersion)}
                      onPointerMove={(e) => handleStagePointerMove(e, flipVersion)}
                      onPointerUp={handleStagePointerUp}
                      onPointerCancel={handleStagePointerCancel}
                      onLostPointerCapture={handleStagePointerCancel}
                      className="absolute inset-0 z-0 cursor-crosshair bg-transparent"
                    />
                    {renderVersionAnnotationsOverlay(flipVersion, true, "flip")}
                    <span className="pointer-events-none absolute left-2 top-2 z-10 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                      {flipShowingSide === "left" ? "比較A" : "比較B"} · {flipVersion.versionLabel}{" "}
                      ({flipVersion.title})
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Frame Scrubber (-1f / +1f) + Setting/Script Version Comparison Strip */}
          <div className="shrink-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-[var(--text-primary)]">カット内コマ:</span>
                <button
                  type="button"
                  data-testid="cut-review-step-prev-frame-btn"
                  aria-label="1コマ戻す"
                  onClick={() => handleSeekLocalFrame(currentLocalFrame - 1)}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ChevronLeft className="h-3 w-3" />
                  <span>-1f</span>
                </button>
                <span
                  data-testid="cut-review-local-frame-readout"
                  className="font-timecode rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 font-semibold text-[var(--accent-focus)]"
                >
                  {currentLocalFrame}f / {selectedCutFrameCount}f
                </span>
                <button
                  type="button"
                  data-testid="cut-review-step-next-frame-btn"
                  aria-label="1コマ進める"
                  onClick={() => handleSeekLocalFrame(currentLocalFrame + 1)}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span>+1f</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
                <input
                  type="range"
                  aria-label="カット内コマ位置"
                  min={0}
                  max={Math.max(0, selectedCutFrameCount - 1)}
                  value={currentLocalFrame}
                  onChange={(e) => handleSeekLocalFrame(Number(e.target.value))}
                  className="w-[100px] accent-[var(--accent-focus)] xl:w-[150px]"
                />
                <span className="font-timecode text-[var(--text-secondary)]">
                  全体 {formatTimecode(playheadMs, fps)}
                </span>
              </div>
              <span className="text-[10px] text-[var(--text-secondary)]">
                個別差し戻し対象: <strong>{selectedCut.cutCode}</strong> のみ（他 {otherCutCount}{" "}
                カット・共通最新版は不変）
              </span>
            </div>

            {/* Setting & Script Version Comparison */}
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
                        className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                      >
                        差分あり: {referenceDiff.changedFields.join("・")}
                      </span>
                    ) : (
                      <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
                        設定・脚本の版は同一
                      </span>
                    )}
                    <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-muted)] xl:inline">
                      共通最新: {sharedReferenceMaster.latestSettingVersionLabel} /{" "}
                      {sharedReferenceMaster.latestScriptVersionLabel}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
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
                          <span className="shrink-0 rounded-[2px] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--accent-focus)]">
                            {snap.scriptVersionLabel}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[10px] text-[var(--text-secondary)]">
                          衣装: {costumeSummary}
                        </p>
                        {ctx?.scriptExcerpt && (
                          <p className="truncate text-[10px] text-[var(--text-muted)]">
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

      {/* Right Sidebar: Review Annotations Filter, Cycle, Thread & Markup Form */}
      <aside
        data-testid="cut-review-sidebar"
        aria-label="修正指示一覧と登録"
        className="flex w-full shrink-0 flex-col bg-[var(--bg-panel)] lg:min-h-0 lg:w-[370px] lg:overflow-hidden xl:w-[420px]"
      >
        {/* Filter Header */}
        <div className="flex shrink-0 flex-col gap-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-0.5">
              {(
                [
                  { id: "all", label: `すべて (${annotations.length})` },
                  { id: "active_cut", label: "選択カット" },
                  { id: "open", label: `未完了 (${openAnnotationCount})` },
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
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* キーワード検索・一致件数・一括解除・専用履歴・書出共有 */}
          <div className="flex items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]"
              />
              <input
                type="search"
                data-testid="review-search-input"
                aria-label="修正指示・返信・担当者・カットを検索"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e) || e.repeat) return;
                  if (e.key === "Escape" && searchQuery.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchQuery("");
                  }
                }}
                placeholder="指示・返信・担当・カットで検索"
                className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
            <span
              data-testid="review-filter-count"
              className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {filteredAnnotations.length}/{annotations.length}
            </span>
            <button
              type="button"
              disabled={!hasActiveFilter}
              data-testid="review-filter-clear-btn"
              onClick={handleClearFilters}
              className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              解除
            </button>
          </div>
          {searchError && (
            <p
              role="alert"
              data-testid="review-search-error"
              className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {searchError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={undoStack.length === 0}
                data-testid="review-undo-btn"
                onClick={handleUndoAnnotation}
                title="直前の修正指示操作を元に戻す"
                className="flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                disabled={redoStack.length === 0}
                data-testid="review-redo-btn"
                onClick={handleRedoAnnotation}
                title="取り消した修正指示操作をやり直す"
                className="flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" />
                <span>進む</span>
              </button>
              <button
                type="button"
                data-testid="review-exchange-toggle-btn"
                aria-expanded={exchangeOpen}
                onClick={() => setExchangeOpen((prev) => !prev)}
                className={`flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                  exchangeOpen
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-2.5 w-2.5 shrink-0" />
                <span>書出・共有</span>
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="review-prev-open-btn"
                disabled={openAnnotationCount === 0}
                onClick={() => handleCycleOpenAnnotation(-1)}
                title="前の未完了指示へ移動"
                className="flex h-[21px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                <ChevronLeft className="h-3 w-3" />
                <span>前未完</span>
              </button>
              <button
                type="button"
                data-testid="review-next-open-btn"
                disabled={openAnnotationCount === 0}
                onClick={() => handleCycleOpenAnnotation(1)}
                title="次の未完了指示へ移動"
                className="flex h-[21px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                <span>次未完</span>
                <ChevronRight className="h-3 w-3" />
              </button>
              <button
                type="button"
                data-testid="review-copy-summary-btn"
                onClick={handleCopySummary}
                title="修正指示サマリーをコピー"
                className="flex h-[21px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Copy className="h-2.5 w-2.5" />
                <span>{copiedSummary ? "済" : "要約"}</span>
              </button>
            </div>
          </div>

          {/* 担当者別絞り込み */}
          <div className="flex items-center justify-between gap-1">
            <select
              aria-label="担当者で絞り込み"
              data-testid="review-assignee-filter"
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="h-[21px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)]"
            >
              <option value="all">全担当者</option>
              {uniqueAssignees.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          {/* Collapsible 3-Format Export & Safe JSON Import Drawer */}
          {exchangeOpen && (
            <div
              data-testid="review-exchange-drawer"
              className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
            >
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="review-export-md-btn"
                  onClick={handleExportMarkdown}
                  className="flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>MD書出</span>
                </button>
                <button
                  type="button"
                  data-testid="review-export-csv-btn"
                  onClick={handleExportCsv}
                  className="flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>CSV書出</span>
                </button>
                <button
                  type="button"
                  data-testid="review-export-json-btn"
                  onClick={handleExportJson}
                  className="flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>JSON書出</span>
                </button>
                <button
                  type="button"
                  data-testid="review-import-json-btn"
                  onClick={handleImportJson}
                  className="flex h-[21px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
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
                      data-testid={`review-dup-policy-${opt.id}`}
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

              <textarea
                data-testid="review-exchange-textarea"
                aria-label="リテイク共有データ（Markdown / CSV / JSON）"
                value={exchangeText}
                onChange={(e) => {
                  if (exchangeFeedback?.kind === "error") setExchangeFeedback(null);
                  setExchangeText(e.currentTarget.value);
                }}
                placeholder="書き出し結果、または取り込む JSON を貼り付け"
                rows={4}
                className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
          )}

          {exchangeFeedback && (
            <div
              role={exchangeFeedback.kind === "error" ? "alert" : "status"}
              data-testid="review-exchange-feedback"
              className={`block rounded-[2px] border px-1.5 py-1 text-[10px] ${
                exchangeFeedback.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
              }`}
            >
              {exchangeFeedback.text}
            </div>
          )}
        </div>

        {/* Scrollable Annotation Cards */}
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
          {filteredAnnotations.length === 0 ? (
            <div className="space-y-1.5 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-center text-[10px] text-[var(--text-muted)]">
              <p>
                {hasActiveFilter
                  ? "絞り込み・検索条件に一致する修正指示がありません。"
                  : "該当する修正指示はありません。左の比較画像でピン・囲み枠・矢印を指定し、下のフォームから登録できます。"}
              </p>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  絞り込み条件を解除
                </button>
              )}
            </div>
          ) : (
            filteredAnnotations.map((ann) => {
              const entry = entryByCutId.get(ann.cutId);
              const cut = entry?.cut;
              const vis = resolveAnnotationVisibility(ann, cut, fps, entry);
              const pinNo = annotationIndexById.get(ann.annotationId) ?? 1;
              const isOut = vis.state === "out_of_range" || vis.state === "missing_cut";
              const isFocused = focusedAnnotationId === ann.annotationId;
              const isEditing = editingAnnotationId === ann.annotationId;
              const isReplyOpen = replyOpenAnnotationId === ann.annotationId;
              const replies = ann.replies ?? [];

              return (
                <div
                  key={ann.annotationId}
                  data-testid={`review-annotation-card-${ann.annotationId}`}
                  className={`space-y-1.5 rounded-[3px] border p-2 text-[10px] transition-colors ${
                    isOut
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)]"
                      : isFocused
                        ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                  }`}
                >
                  {/* Card Top Meta Row */}
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <span
                        className={`flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                          isOut
                            ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            : "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        }`}
                      >
                        {pinNo}
                      </span>
                      <span className="shrink-0 font-bold text-[var(--text-primary)]">
                        {cut?.cutCode ?? "削除済"}
                      </span>
                      {vis.screeningOrder !== null && (
                        <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                          上映 #{vis.screeningOrder}
                        </span>
                      )}
                      <span className="font-timecode shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--accent-focus)]">
                        {ann.localFrameIndex}f
                      </span>
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                        {vis.targetVersionLabel ?? "版不明"}
                      </span>
                      {ann.markup && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 text-[10px] font-semibold text-[var(--tone-purple-fg)]">
                          {ann.markup.kind === "box" ? "囲み枠" : "矢印"}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <select
                        aria-label={`指示 #${pinNo} の確認状況`}
                        value={ann.status}
                        onChange={(e) =>
                          handleStatusChangeWithHistory(
                            ann,
                            e.target.value as CutReviewAnnotationStatus,
                          )
                        }
                        className={`h-[19px] rounded-[2px] border px-1 text-[10px] font-semibold ${annotationStatusBadgeClass(ann.status)}`}
                      >
                        {(
                          Object.keys(CUT_ANNOTATION_STATUS_LABELS) as CutReviewAnnotationStatus[]
                        ).map((st) => (
                          <option key={st} value={st}>
                            {CUT_ANNOTATION_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                      {onEditAnnotationInstruction && !isEditing && (
                        <button
                          type="button"
                          data-testid={`annotation-edit-btn-${ann.annotationId}`}
                          aria-label={`指示 #${pinNo} を編集`}
                          title="指示文面を編集"
                          onClick={() => {
                            setEditingAnnotationId(ann.annotationId);
                            setEditingInstructionDraft(ann.instruction);
                            setEditingInstructionError(null);
                          }}
                          className="flex h-[19px] w-[19px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`指示 #${pinNo} を削除`}
                        onClick={() => handleRemoveWithHistory(ann)}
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
                      className="flex items-start gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)]"
                    >
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                      <span>{vis.reason}</span>
                    </div>
                  )}

                  {/* Instruction Body or Inline Editor */}
                  {isEditing ? (
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <input
                          type="text"
                          data-testid={`annotation-edit-input-${ann.annotationId}`}
                          aria-label={`指示 #${pinNo} の編集内容`}
                          value={editingInstructionDraft}
                          onChange={(e) => {
                            if (editingInstructionError) setEditingInstructionError(null);
                            setEditingInstructionDraft(e.target.value);
                          }}
                          onKeyDown={(e) => {
                            if (isImeComposingStudioKey(e) || e.repeat) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (handleEditWithHistory(ann, editingInstructionDraft)) {
                                setEditingAnnotationId(null);
                              }
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              setEditingAnnotationId(null);
                              setEditingInstructionError(null);
                            }
                          }}
                          className="h-[22px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          data-testid={`annotation-edit-save-${ann.annotationId}`}
                          disabled={!editingInstructionDraft.trim()}
                          onClick={() => {
                            if (handleEditWithHistory(ann, editingInstructionDraft)) {
                              setEditingAnnotationId(null);
                            }
                          }}
                          className="flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                        >
                          <Check className="h-3 w-3" />
                          <span>保存</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAnnotationId(null);
                            setEditingInstructionError(null);
                          }}
                          className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          aria-label="編集を取消"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                      {editingInstructionError && (
                        <p
                          role="alert"
                          data-testid={`annotation-edit-error-${ann.annotationId}`}
                          className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {editingInstructionError}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="leading-snug text-[var(--text-primary)]">{ann.instruction}</p>
                  )}

                  {/* Replies Thread */}
                  {replies.length > 0 && (
                    <div
                      data-testid={`annotation-replies-${ann.annotationId}`}
                      className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                    >
                      {(() => {
                        const nextKey = makeDeduplicatedKeyFactory();
                        return replies.map((rep) => (
                          <div key={nextKey(rep.replyId)} className="text-[10px] leading-snug">
                            <span className="font-semibold text-[var(--accent-focus)]">
                              {rep.author}:{" "}
                            </span>
                            <span className="text-[var(--text-primary)]">{rep.body}</span>
                          </div>
                        ));
                      })()}
                    </div>
                  )}

                  {/* Inline Reply Composer */}
                  {isReplyOpen && onAddAnnotationReply && (
                    <div className="space-y-1">
                      <div
                        data-testid={`annotation-reply-form-${ann.annotationId}`}
                        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                      >
                        <input
                          type="text"
                          aria-label="返信者名"
                          value={replyAuthorDraft}
                          onChange={(e) => {
                            if (replyError) setReplyError(null);
                            setReplyAuthorDraft(e.target.value);
                          }}
                          onKeyDown={(e) => {
                            if (isImeComposingStudioKey(e) || e.repeat) return;
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              setReplyOpenAnnotationId(null);
                              setReplyError(null);
                            }
                          }}
                          className="h-[21px] w-[72px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)]"
                        />
                        <input
                          type="text"
                          data-testid={`annotation-reply-input-${ann.annotationId}`}
                          aria-label="返信内容"
                          value={replyBodyDraft}
                          onChange={(e) => {
                            if (replyError) setReplyError(null);
                            setReplyBodyDraft(e.target.value);
                          }}
                          onKeyDown={(e) => {
                            if (isImeComposingStudioKey(e) || e.repeat) return;
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              setReplyOpenAnnotationId(null);
                              setReplyError(null);
                              return;
                            }
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (hasDisallowedControlChars(replyAuthorDraft, false)) {
                                setReplyError("返信者名に制御文字が含まれています");
                                return;
                              }
                              if (replyAuthorDraft.length > MAX_REVIEW_SHORT_LEN) {
                                setReplyError(
                                  `返信者名は ${MAX_REVIEW_SHORT_LEN} 文字以内で入力してください`,
                                );
                                return;
                              }
                              if (hasDisallowedControlChars(replyBodyDraft, true)) {
                                setReplyError("返信内容に制御文字が含まれています");
                                return;
                              }
                              if (!replyBodyDraft.trim()) {
                                setReplyError("返信内容を入力してください");
                                return;
                              }
                              if (replyBodyDraft.length > MAX_REVIEW_BODY_LEN) {
                                setReplyError(
                                  `返信内容は ${MAX_REVIEW_BODY_LEN} 文字以内で入力してください`,
                                );
                                return;
                              }
                              const created = onAddAnnotationReply(
                                ann.annotationId,
                                replyAuthorDraft,
                                replyBodyDraft,
                              );
                              if (created) {
                                setReplyBodyDraft("");
                                setReplyError(null);
                              } else {
                                setReplyError("返信を送信できませんでした");
                              }
                            }
                          }}
                          placeholder="対応報告や確認メモを返信..."
                          className="h-[21px] min-w-[100px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          data-testid={`annotation-reply-submit-${ann.annotationId}`}
                          disabled={!replyBodyDraft.trim()}
                          onClick={() => {
                            if (hasDisallowedControlChars(replyAuthorDraft, false)) {
                              setReplyError("返信者名に制御文字が含まれています");
                              return;
                            }
                            if (replyAuthorDraft.length > MAX_REVIEW_SHORT_LEN) {
                              setReplyError(
                                `返信者名は ${MAX_REVIEW_SHORT_LEN} 文字以内で入力してください`,
                              );
                              return;
                            }
                            if (hasDisallowedControlChars(replyBodyDraft, true)) {
                              setReplyError("返信内容に制御文字が含まれています");
                              return;
                            }
                            if (!replyBodyDraft.trim()) {
                              setReplyError("返信内容を入力してください");
                              return;
                            }
                            if (replyBodyDraft.length > MAX_REVIEW_BODY_LEN) {
                              setReplyError(
                                `返信内容は ${MAX_REVIEW_BODY_LEN} 文字以内で入力してください`,
                              );
                              return;
                            }
                            const created = onAddAnnotationReply(
                              ann.annotationId,
                              replyAuthorDraft,
                              replyBodyDraft,
                            );
                            if (created) {
                              setReplyBodyDraft("");
                              setReplyError(null);
                            } else {
                              setReplyError("返信を送信できませんでした");
                            }
                          }}
                          className="flex h-[21px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                        >
                          <Send className="h-2.5 w-2.5" />
                          <span>返信</span>
                        </button>
                      </div>
                      {replyError && (
                        <p
                          role="alert"
                          data-testid={`annotation-reply-error-${ann.annotationId}`}
                          className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {replyError}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Assignee, Pin, Reply Toggle & Jump Action */}
                  <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5 text-[10px] text-[var(--text-secondary)]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex items-center gap-0.5 truncate">
                        <User className="h-2.5 w-2.5 shrink-0" />
                        {ann.assignee}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums text-[var(--text-muted)]">
                        <MapPin className="h-2.5 w-2.5" />X{Math.round(ann.locationPin.x * 100)}% Y
                        {Math.round(ann.locationPin.y * 100)}%
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {onAddAnnotationReply && (
                        <button
                          type="button"
                          data-testid={`annotation-reply-toggle-${ann.annotationId}`}
                          onClick={() => {
                            if (isReplyOpen) {
                              setReplyOpenAnnotationId(null);
                              setReplyError(null);
                            } else {
                              setReplyAuthorDraft(ann.assignee);
                              setReplyBodyDraft("");
                              setReplyError(null);
                              setReplyOpenAnnotationId(ann.annotationId);
                            }
                          }}
                          className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <MessageSquare className="h-2.5 w-2.5" />
                          <span>返信{replies.length > 0 ? `(${replies.length})` : ""}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`annotation-jump-btn-${ann.annotationId}`}
                        onClick={() => {
                          if (cut) onSelectCut(cut.cutId);
                          handleJumpClick(ann.annotationId);
                        }}
                        className="flex h-[20px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/60 bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] enabled:hover:brightness-105"
                      >
                        <Crosshair className="h-2.5 w-2.5" />
                        <span>この場面・コマへ戻る</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* New Review Annotation Form (with Pin / Box / Arrow Selector) */}
        <div
          data-testid="cut-review-new-annotation-form"
          className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
              <MessageSquarePlus className="h-3 w-3 text-[var(--accent-focus)]" />
              {selectedCut.cutCode} へ修正指示を追加
            </span>
            <div className="flex items-center gap-0.5">
              {(
                [
                  { id: "pin", label: "ピン", icon: MapPin },
                  { id: "box", label: "囲み枠", icon: Square },
                  { id: "arrow", label: "矢印", icon: ArrowUpRight },
                ] as const
              ).map((tool) => {
                const Icon = tool.icon;
                const active = draftMarkupKind === tool.id;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    data-testid={`review-markup-tool-${tool.id}`}
                    aria-pressed={active}
                    onClick={() => {
                      setDraftMarkupKind(tool.id);
                      if (tool.id === "pin") {
                        setDraftMarkup(undefined);
                      } else if (tool.id === "box") {
                        setDraftMarkup(
                          normalizeAnnotationMarkup({
                            kind: "box",
                            x: draftPin.x - 0.08,
                            y: draftPin.y - 0.07,
                            w: 0.16,
                            h: 0.14,
                          }),
                        );
                      } else {
                        setDraftMarkup(
                          normalizeAnnotationMarkup({
                            kind: "arrow",
                            fromX: draftPin.x,
                            fromY: draftPin.y,
                            toX: draftPin.x + 0.12,
                            toY: draftPin.y - 0.08,
                          }),
                        );
                      }
                    }}
                    className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Icon className="h-2.5 w-2.5" />
                    <span>{tool.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 sm:grid-cols-[1fr_72px_1fr]">
            <select
              aria-label="対象の版"
              data-testid="annotation-form-version-select"
              value={draftTargetVersionId}
              onChange={(e) => {
                if (annotationFormError) setAnnotationFormError(null);
                setDraftTargetVersionId(e.target.value);
              }}
              className="col-span-2 h-[23px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] sm:col-span-1"
            >
              {versions.map((v) => (
                <option key={v.versionId} value={v.versionId}>
                  対象: {v.versionLabel}
                </option>
              ))}
            </select>
            <input
              type="text"
              inputMode="numeric"
              aria-label="カット内コマ番号"
              data-testid="annotation-form-frame-input"
              min={0}
              max={Math.max(0, selectedCutFrameCount - 1)}
              value={draftLocalFrameText}
              onChange={(e) => {
                if (annotationFormError) setAnnotationFormError(null);
                const nextRaw = e.target.value;
                setDraftLocalFrameText(nextRaw);
                const parsed = parseStrictCutFrameDraft(nextRaw, selectedCutFrameCount);
                if (parsed.ok) {
                  setDraftLocalFrame(parsed.frame);
                }
              }}
              title={`カット先頭からのコマ番号 (0〜${Math.max(0, selectedCutFrameCount - 1)})`}
              className="h-[23px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-center text-[10px] tabular-nums text-[var(--text-primary)]"
            />
            <input
              type="text"
              aria-label="担当者"
              data-testid="annotation-form-assignee-input"
              value={draftAssignee}
              onChange={(e) => {
                if (annotationFormError) setAnnotationFormError(null);
                setDraftAssignee(e.target.value);
              }}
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
              onChange={(e) => {
                if (annotationFormError) setAnnotationFormError(null);
                setDraftInstruction(e.target.value);
              }}
              onKeyDown={(e) => {
                if (isImeComposingStudioKey(e) || e.repeat) return;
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
              className="h-[25px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              登録
            </button>
          </div>
          {annotationFormError && (
            <p
              role="alert"
              data-testid="annotation-form-error"
              className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {annotationFormError}
            </p>
          )}
        </div>
      </aside>
    </section>
  );
}
