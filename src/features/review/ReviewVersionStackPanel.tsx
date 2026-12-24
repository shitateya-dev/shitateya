import {
  AlertTriangle,
  ArrowRight,
  Download,
  GitCompare,
  Lock,
  MessageSquarePlus,
  Plus,
  Redo2,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  computeVersionCompareDiff,
  evaluateApprovalGate,
  exportReviewVersionStackCsv,
  exportReviewVersionStackEdl,
  exportReviewVersionStackJson,
  exportReviewVersionStackMarkdown,
  filterReviewNotes,
  formatReviewStackTimecode,
  formatSignedDelta,
  getUtf8ByteLength,
  parseStrictReviewTimecode,
  type ReviewApprovalStatus,
  type ReviewImportMode,
  type ReviewNoteCategory,
  type ReviewNoteSeverity,
  type ReviewNoteStatus,
  type ReviewRole,
  type ReviewThreadNote,
  type ReviewTimelineRate,
  type ReviewVersionEntry,
  RVS_APPROVAL_STATUS_LABELS,
  RVS_CATEGORY_LABELS,
  RVS_MAX_BODY_LEN,
  RVS_MAX_IMPORT_BYTES,
  RVS_MAX_META_LEN,
  RVS_MAX_NOTES,
  RVS_MAX_REPLIES_PER_NOTE,
  RVS_MAX_SUMMARY_LEN,
  RVS_MAX_VERSION_LABEL_LEN,
  RVS_MAX_VERSIONS,
  RVS_NOTE_STATUS_LABELS,
  RVS_ROLE_LABELS,
  RVS_SEVERITY_LABELS,
} from "./reviewVersionStackEngine";
import {
  getReviewVersionStackStoreSnapshot,
  reviewVersionStackActions,
  useReviewVersionStackProject,
} from "./reviewVersionStackStore";

export interface ReviewVersionStackPanelProps {
  readonly open: boolean;
  readonly projectId: string | null;
  readonly currentFrame: number;
  readonly rate: ReviewTimelineRate;
  readonly onSeekToFrame: (frameIndex: number) => void;
  /** Optional override for test harness injection of FileReader constructor. */
  readonly fileReaderFactory?: () => FileReader;
}

type ConfirmActionState =
  | { readonly kind: "delete_version"; readonly version: ReviewVersionEntry }
  | { readonly kind: "delete_note"; readonly note: ReviewThreadNote }
  | {
      readonly kind: "import_pack";
      readonly rawJson: string;
      readonly mode: ReviewImportMode;
      readonly fileName: string;
    };

const BLOB_REVOKE_GRACE_MS = 30_000;

function approvalBadgeClass(status: ReviewApprovalStatus): string {
  switch (status) {
    case "locked_master":
      return "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]";
    case "approved":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "needs_changes":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    default:
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
  }
}

function severityBadgeClass(severity: ReviewNoteSeverity): string {
  switch (severity) {
    case "blocker":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "major":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

function noteStatusBadgeClass(status: ReviewNoteStatus): string {
  switch (status) {
    case "verified":
      return "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]";
    case "resolved":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "in_progress":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    default:
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
  }
}

export function ReviewVersionStackPanel({
  open,
  projectId,
  currentFrame,
  rate,
  onSeekToFrame,
  fileReaderFactory,
}: ReviewVersionStackPanelProps) {
  const view = useReviewVersionStackProject(projectId);
  const { bucket } = view;
  const { versions, notes, activeVersionId, compareBaseId, compareTargetId, past, future } = bucket;

  // Hydrate safely once mounted in browser environment
  useEffect(() => {
    if (open) {
      reviewVersionStackActions.hydrate();
    }
  }, [open]);

  // Local drafts (never persisted directly, preventing reload self-corruption on empty input)
  const [addVersionOpen, setAddVersionOpen] = useState(false);
  const [draftVersionLabel, setDraftVersionLabel] = useState("");
  const [draftVersionAuthor, setDraftVersionAuthor] = useState("監督");
  const [draftVersionRole, setDraftVersionRole] = useState<ReviewRole>("director");
  const [draftVersionSummary, setDraftVersionSummary] = useState("");

  const [draftTc, setDraftTc] = useState(() => formatReviewStackTimecode(currentFrame, rate));
  const [draftNoteAuthor, setDraftNoteAuthor] = useState("監督");
  const [draftNoteRole, setDraftNoteRole] = useState<ReviewRole>("director");
  const [draftNoteCategory, setDraftNoteCategory] = useState<ReviewNoteCategory>("direction");
  const [draftNoteSeverity, setDraftNoteSeverity] = useState<ReviewNoteSeverity>("major");
  const [draftNoteAssignee, setDraftNoteAssignee] = useState("編集担当");
  const [draftNoteBody, setDraftNoteBody] = useState("");

  const [expandedReplyId, setExpandedReplyId] = useState<string | null>(null);
  const [replyDraftById, setReplyDraftById] = useState<Record<string, string>>({});
  const [replyAuthorDraft, setReplyAuthorDraft] = useState("編集担当");
  const [replyRoleDraft, setReplyRoleDraft] = useState<ReviewRole>("editor");

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importMode, setImportMode] = useState<ReviewImportMode>("replace");
  const [importFileName, setImportFileName] = useState("貼り付けJSON");
  const [confirmState, setConfirmState] = useState<ConfirmActionState | null>(null);

  const isMountedRef = useRef(true);
  const executedConfirmsRef = useRef<WeakSet<ConfirmActionState>>(new WeakSet());
  const fileReadGenRef = useRef(0);
  const activeReaderRef = useRef<FileReader | null>(null);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const prevProjectIdRef = useRef<string | null>(projectId);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const blobCleanupsRef = useRef<Set<{ url: string; timer: ReturnType<typeof setTimeout> }>>(
    new Set(),
  );

  const abortActiveFileReader = useCallback(() => {
    fileReadGenRef.current += 1;
    const reader = activeReaderRef.current;
    if (reader) {
      activeReaderRef.current = null;
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // Ignore abort errors from already-settled readers
      }
    }
  }, []);

  const revokeAllBlobs = useCallback(() => {
    const cleanups = blobCleanupsRef.current;
    for (const entry of cleanups) {
      clearTimeout(entry.timer);
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // Ignore revoke errors
      }
    }
    cleanups.clear();
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortActiveFileReader();
      revokeAllBlobs();
    };
  }, [abortActiveFileReader, revokeAllBlobs]);

  useEffect(() => {
    if (!open) {
      abortActiveFileReader();
      setConfirmState(null);
      setImportOpen(false);
      setAddVersionOpen(false);
    }
  }, [open, abortActiveFileReader]);

  // Reset local drafts, errors/notices (unless top-level corrupt), version filter & abort pending reads on project switch
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      abortActiveFileReader();
      setAddVersionOpen(false);
      setDraftVersionLabel("");
      setDraftVersionSummary("");
      setDraftNoteBody("");
      setExpandedReplyId(null);
      setReplyDraftById({});
      setImportOpen(false);
      setImportText("");
      setImportFileName("貼り付けJSON");
      setConfirmState(null);
      reviewVersionStackActions.setFilter({ versionId: "all" });
      reviewVersionStackActions.clearNotice();
      if (!getReviewVersionStackStoreSnapshot().topLevelCorrupt) {
        reviewVersionStackActions.clearError();
      }
    }
  }, [projectId, abortActiveFileReader]);

  // LIFO Escape registration: confirm modal -> import drawer -> add version form
  useEffect(() => {
    if (!open) return;
    if (confirmState) {
      return registerModalEscapeHandler(() => setConfirmState(null));
    }
    if (importOpen) {
      return registerModalEscapeHandler(() => {
        abortActiveFileReader();
        setImportOpen(false);
      });
    }
    if (addVersionOpen) {
      return registerModalEscapeHandler(() => setAddVersionOpen(false));
    }
    return undefined;
  }, [open, confirmState, importOpen, addVersionOpen, abortActiveFileReader]);

  const activeVersion = useMemo(
    () => versions.find((v) => v.id === activeVersionId) ?? versions[versions.length - 1] ?? null,
    [versions, activeVersionId],
  );

  const activeGate = useMemo(
    () => (activeVersion ? evaluateApprovalGate(activeVersion.id, notes) : null),
    [activeVersion, notes],
  );

  const compareBase = useMemo(
    () => versions.find((v) => v.id === compareBaseId) ?? versions[0] ?? null,
    [versions, compareBaseId],
  );
  const compareTarget = useMemo(
    () => versions.find((v) => v.id === compareTargetId) ?? versions[versions.length - 1] ?? null,
    [versions, compareTargetId],
  );

  const compareDiff = useMemo(() => {
    if (!compareBase || !compareTarget) return null;
    return computeVersionCompareDiff(compareBase, compareTarget, notes);
  }, [compareBase, compareTarget, notes]);

  const filteredNotes = useMemo(() => filterReviewNotes(notes, view.filter), [notes, view.filter]);

  const versionMap = useMemo(() => {
    const map = new Map<string, ReviewVersionEntry>();
    for (const v of versions) map.set(v.id, v);
    return map;
  }, [versions]);

  const scheduleBlobDownload = useCallback((blob: Blob, filename: string): boolean => {
    if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
      reviewVersionStackActions.setError("この環境ではファイル書き出しに対応していません。");
      return false;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    let clickFailed = false;
    try {
      document.body.appendChild(link);
      link.click();
    } catch {
      clickFailed = true;
      reviewVersionStackActions.setError("ファイルダウンロードの起動に失敗しました。");
    } finally {
      try {
        if (link.parentNode) {
          link.parentNode.removeChild(link);
        }
      } catch {
        // Ignore cleanup failure
      }
      if (clickFailed) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failure
        }
      }
    }
    if (clickFailed) return false;

    const entry = {
      url,
      timer: setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failure
        }
        blobCleanupsRef.current.delete(entry);
      }, BLOB_REVOKE_GRACE_MS),
    };
    blobCleanupsRef.current.add(entry);
    return true;
  }, []);

  const handleExport = (format: "json" | "csv" | "md" | "edl") => {
    if (view.busy) return;
    reviewVersionStackActions.setBusy(true);
    try {
      let content = "";
      let mime = "application/json;charset=utf-8";
      let ext = "json";
      if (format === "json") {
        content = exportReviewVersionStackJson(versions, notes, rate);
      } else if (format === "csv") {
        content = exportReviewVersionStackCsv(versions, notes, rate);
        mime = "text/csv;charset=utf-8";
        ext = "csv";
      } else if (format === "md") {
        content = exportReviewVersionStackMarkdown(versions, notes, rate, compareDiff);
        mime = "text/markdown;charset=utf-8";
        ext = "md";
      } else {
        content = exportReviewVersionStackEdl(versions, notes, rate, {
          title: activeVersion ? `SHITATEYA ${activeVersion.versionLabel}` : "SHITATEYA REVIEW",
          versionId: view.filter.versionId,
        });
        mime = "text/plain;charset=utf-8";
        ext = "edl";
      }
      const blob = new Blob([content], { type: mime });
      const ok = scheduleBlobDownload(blob, `review-version-stack.${ext}`);
      if (ok) {
        reviewVersionStackActions.setNotice(`レビュー記録（${ext.toUpperCase()}）を書き出しました`);
      }
    } finally {
      reviewVersionStackActions.setBusy(false);
    }
  };

  const handleAddVersionSubmit = () => {
    if (view.busy) return;
    const res = reviewVersionStackActions.addVersion(
      projectId,
      {
        versionLabel: draftVersionLabel,
        author: draftVersionAuthor,
        role: draftVersionRole,
        summary: draftVersionSummary,
      },
      rate,
    );
    if (res.ok) {
      setDraftVersionLabel("");
      setDraftVersionSummary("");
      setAddVersionOpen(false);
    }
  };

  const handleAddNoteSubmit = () => {
    if (view.busy || !activeVersion) return;
    const tcRes = parseStrictReviewTimecode(draftTc, rate);
    if (!tcRes.ok || tcRes.value === undefined) {
      reviewVersionStackActions.setError(tcRes.error ?? "タイムコード形式が不正です。");
      return;
    }
    const res = reviewVersionStackActions.addNote(
      projectId,
      {
        versionId: activeVersion.id,
        frameIndex: tcRes.value,
        author: draftNoteAuthor,
        role: draftNoteRole,
        category: draftNoteCategory,
        severity: draftNoteSeverity,
        assignee: draftNoteAssignee,
        body: draftNoteBody,
      },
      rate,
    );
    if (res.ok) {
      setDraftNoteBody("");
    }
  };

  const handleReplySubmit = (note: ReviewThreadNote) => {
    if (view.busy) return;
    const body = replyDraftById[note.id] ?? "";
    const res = reviewVersionStackActions.addReply(
      projectId,
      note.id,
      replyAuthorDraft,
      replyRoleDraft,
      body,
      rate,
    );
    if (res.ok) {
      setReplyDraftById((prev) => ({ ...prev, [note.id]: "" }));
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset value so selecting the same file again re-fires onChange
    event.target.value = "";
    if (!file) return;

    abortActiveFileReader();

    if (file.size === 0) {
      reviewVersionStackActions.setError("空ファイル（0 bytes）は読み込めません。");
      return;
    }
    if (file.size > RVS_MAX_IMPORT_BYTES) {
      reviewVersionStackActions.setError(
        `ファイルサイズが上限（1 MiB / ${RVS_MAX_IMPORT_BYTES} bytes）を超えています（${file.size} bytes）。`,
      );
      return;
    }

    const gen = fileReadGenRef.current;
    const reader = fileReaderFactory ? fileReaderFactory() : new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (!isMountedRef.current || gen !== fileReadGenRef.current) return;
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (typeof reader.result !== "string") {
        reviewVersionStackActions.setError("ファイルのテキストデコードに失敗しました。");
        return;
      }
      if (!reader.result.trim()) {
        reviewVersionStackActions.setError("ファイル内容が空または空白のみです。");
        return;
      }
      const byteLen = getUtf8ByteLength(reader.result);
      if (byteLen > RVS_MAX_IMPORT_BYTES) {
        reviewVersionStackActions.setError(
          `復号後の JSON サイズが上限（1 MiB / ${RVS_MAX_IMPORT_BYTES} bytes）を超えています（${byteLen} bytes）。`,
        );
        return;
      }
      setImportText(reader.result);
      setImportFileName(file.name || "JSONファイル");
      reviewVersionStackActions.clearError();
    };

    reader.onerror = () => {
      if (!isMountedRef.current || gen !== fileReadGenRef.current) return;
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      reviewVersionStackActions.setError("ファイルの読み込み中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (selfAbortedReadersRef.current.has(reader)) return;
      if (!isMountedRef.current || gen !== fileReadGenRef.current) return;
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      reviewVersionStackActions.setError("ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      reviewVersionStackActions.setError("ファイルの読み込みを開始できませんでした。");
    }
  };

  const handleOpenImportConfirm = () => {
    if (view.busy) return;
    if (!importText.trim()) {
      reviewVersionStackActions.setError("取り込む JSON を入力またはファイル選択してください。");
      return;
    }
    setConfirmState({
      kind: "import_pack",
      rawJson: importText,
      mode: importMode,
      fileName: importFileName,
    });
  };

  const handleConfirmExecute = () => {
    if (!confirmState || view.busy || executedConfirmsRef.current.has(confirmState)) return;
    executedConfirmsRef.current.add(confirmState);
    const action = confirmState;
    if (action.kind === "delete_version") {
      reviewVersionStackActions.removeVersion(projectId, action.version.id, rate);
    } else if (action.kind === "delete_note") {
      reviewVersionStackActions.removeNote(projectId, action.note.id, rate);
    } else if (action.kind === "import_pack") {
      const res = reviewVersionStackActions.importPackJson(
        projectId,
        action.rawJson,
        action.mode,
        rate,
      );
      if (res.ok) {
        setImportText("");
        setImportFileName("貼り付けJSON");
        setImportOpen(false);
      }
    }
    setConfirmState(null);
  };

  const handleSubmitKeyGuard = (event: ReactKeyboardEvent, action: () => void) => {
    if (event.repeat) return;
    if (event.altKey) return;
    if (isImeComposingKeyEvent(event)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      action();
    }
  };

  const handleButtonKeyGuard = (event: ReactKeyboardEvent, action: () => void) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.repeat || isImeComposingKeyEvent(event)) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    action();
  };

  if (!open) return null;

  return (
    <div
      data-testid="review-version-stack-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Single role="alert" Banner */}
      {view.errorMessage && (
        <div
          data-testid="rvs-error-alert"
          role="alert"
          className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{view.errorMessage}</span>
          </div>
          <button
            type="button"
            aria-label="エラー通知を閉じる"
            onClick={() => reviewVersionStackActions.clearError()}
            className="shrink-0 rounded-[2px] p-0.5 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Non-error status notice */}
      {!view.errorMessage && view.noticeMessage && (
        <div
          data-testid="rvs-notice"
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          <span className="truncate">{view.noticeMessage}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => reviewVersionStackActions.clearNotice()}
            className="shrink-0 rounded-[2px] p-0.5 text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Toolbar: Undo/Redo + Add Version + Export/Import */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="rvs-version-add-toggle"
            aria-expanded={addVersionOpen}
            onClick={() => setAddVersionOpen((prev) => !prev)}
            className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
          >
            <Plus className="h-3 w-3 shrink-0" />
            <span>
              新版追加 ({versions.length}/{RVS_MAX_VERSIONS})
            </span>
          </button>
          <button
            type="button"
            data-testid="rvs-undo"
            disabled={past.length === 0 || view.busy}
            onClick={() => reviewVersionStackActions.undo(projectId, rate)}
            aria-label="版・承認操作を取り消す"
            title={`取り消す（${past.length}段）`}
            className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="rvs-redo"
            disabled={future.length === 0 || view.busy}
            onClick={() => reviewVersionStackActions.redo(projectId, rate)}
            aria-label="版・承認操作をやり直す"
            title={`やり直す（${future.length}段）`}
            className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
          >
            <Redo2 className="h-3 w-3" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {(["json", "csv", "md", "edl"] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              data-testid={`rvs-export-${fmt}`}
              disabled={view.busy}
              onClick={() => handleExport(fmt)}
              className="inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
            >
              {fmt === "json" && <Download className="h-2.5 w-2.5 shrink-0" />}
              <span>{fmt.toUpperCase()}</span>
            </button>
          ))}
          <button
            type="button"
            data-testid="rvs-import-toggle"
            aria-expanded={importOpen}
            onClick={() => setImportOpen((prev) => !prev)}
            className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-3 w-3 shrink-0" />
            <span>読込</span>
          </button>
        </div>
      </div>

      {/* Scrollable Main Area */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {/* Quarantine Warning */}
        {view.isQuarantined && (
          <div className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]">
            この作品は破損隔離中です（{view.quarantineReason}）。JSON 読込（置換）で復旧できます。
          </div>
        )}

        {/* Add Version Form */}
        {addVersionOpen && (
          <div
            data-testid="rvs-version-form"
            className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                新規改訂版の追加
              </span>
              <button
                type="button"
                aria-label="新版フォームを閉じる"
                onClick={() => setAddVersionOpen(false)}
                className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <input
                type="text"
                data-testid="rvs-version-label-input"
                placeholder="版番号（例: v1 初号）"
                maxLength={RVS_MAX_VERSION_LABEL_LEN}
                value={draftVersionLabel}
                onChange={(e) => setDraftVersionLabel(e.target.value)}
                onKeyDown={(e) => handleSubmitKeyGuard(e, handleAddVersionSubmit)}
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <div className="flex gap-1">
                <input
                  type="text"
                  data-testid="rvs-version-author-input"
                  placeholder="作成者"
                  maxLength={RVS_MAX_META_LEN}
                  value={draftVersionAuthor}
                  onChange={(e) => setDraftVersionAuthor(e.target.value)}
                  className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                />
                <select
                  aria-label="版作成者の役割"
                  data-testid="rvs-version-role-select"
                  value={draftVersionRole}
                  onChange={(e) => setDraftVersionRole(e.target.value as ReviewRole)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                >
                  {(Object.keys(RVS_ROLE_LABELS) as ReviewRole[]).map((role) => (
                    <option key={role} value={role}>
                      {RVS_ROLE_LABELS[role]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <textarea
              data-testid="rvs-version-summary-input"
              placeholder="変更要約（任意・最大500文字）"
              rows={2}
              maxLength={RVS_MAX_SUMMARY_LEN}
              value={draftVersionSummary}
              onChange={(e) => setDraftVersionSummary(e.target.value)}
              onKeyDown={(e) => handleSubmitKeyGuard(e, handleAddVersionSubmit)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setAddVersionOpen(false)}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="rvs-version-submit"
                disabled={view.busy}
                onClick={handleAddVersionSubmit}
                onKeyDown={(e) => handleButtonKeyGuard(e, handleAddVersionSubmit)}
                className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
              >
                版を登録
              </button>
            </div>
          </div>
        )}

        {/* JSON Import Drawer */}
        {importOpen && (
          <div
            data-testid="rvs-import-drawer"
            className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                JSON パック読込（1 MiB 上限・厳格検証）
              </span>
              <div className="flex items-center gap-1">
                <select
                  aria-label="読込方式"
                  data-testid="rvs-import-mode"
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value as ReviewImportMode)}
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                >
                  <option value="replace">置換</option>
                  <option value="merge">追加マージ</option>
                </select>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  data-testid="rvs-import-file-input"
                  onChange={handleFileChange}
                  className="sr-only"
                />
                <button
                  type="button"
                  data-testid="rvs-import-file-trigger"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  ファイル選択
                </button>
              </div>
            </div>
            <textarea
              data-testid="rvs-import-textarea"
              placeholder="書き出したレビュー版スタック JSON を貼り付け..."
              rows={3}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportFileName("貼り付けJSON");
              }}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 font-timecode text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  abortActiveFileReader();
                  setImportOpen(false);
                }}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)]"
              >
                閉じる
              </button>
              <button
                type="button"
                data-testid="rvs-import-submit"
                disabled={view.busy || !importText.trim()}
                onClick={handleOpenImportConfirm}
                className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
              >
                確認して取込
              </button>
            </div>
          </div>
        )}

        {/* Version Stack Cards */}
        {versions.length === 0 ? (
          <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
            まだ改訂版がありません。上の「新版追加」から第1版を登録すると、2版比較・タイムコード連動差し戻し・最終承認ロックゲートを開始できます。
          </div>
        ) : (
          <>
            <section aria-label="改訂版スタック" className="flex shrink-0 flex-col gap-1">
              <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--text-secondary)]">
                <span>改訂版スタック（{versions.length}）</span>
                <span className="font-timecode text-[var(--text-muted)]">
                  指摘 {notes.length}/{RVS_MAX_NOTES}
                </span>
              </div>
              <ul className="flex flex-col gap-1">
                {versions.map((ver) => {
                  const gate = evaluateApprovalGate(ver.id, notes);
                  const selected = activeVersion?.id === ver.id;
                  return (
                    <li
                      key={ver.id}
                      data-testid={`rvs-version-item-${ver.id}`}
                      data-selected={selected ? "true" : "false"}
                      className={`rounded-[3px] border p-1.5 ${
                        selected
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => reviewVersionStackActions.selectVersion(projectId, ver.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                              {ver.versionLabel}
                            </span>
                            <span
                              className={`rounded-[2px] border px-1 text-[10px] ${approvalBadgeClass(ver.approvalStatus)}`}
                            >
                              {RVS_APPROVAL_STATUS_LABELS[ver.approvalStatus]}
                            </span>
                            {gate.openBlockerCount > 0 && (
                              <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 font-timecode text-[10px] text-[var(--btn-danger-fg)]">
                                重大残 {gate.openBlockerCount}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                            <span>
                              {ver.author}（{RVS_ROLE_LABELS[ver.role]}）
                            </span>
                            <span className="font-timecode tabular-nums">
                              解決率 {gate.resolutionPercentLabel}
                            </span>
                          </div>
                          {ver.summary && (
                            <p className="mt-0.5 line-clamp-2 text-[10px] text-[var(--text-secondary)]">
                              {ver.summary}
                            </p>
                          )}
                        </button>
                        <button
                          type="button"
                          data-testid={`rvs-version-delete-${ver.id}`}
                          aria-label={`改訂版 ${ver.versionLabel} を削除`}
                          onClick={() => setConfirmState({ kind: "delete_version", version: ver })}
                          className="shrink-0 rounded-[2px] p-1 text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>

            {/* Active Version Approval Lock Gate */}
            {activeVersion && activeGate && (
              <section
                data-testid="rvs-approval-gate"
                aria-label="承認ロックゲート"
                className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                    {activeGate.canApprove ? (
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
                    )}
                    <span className="truncate">承認ゲート: {activeVersion.versionLabel}</span>
                  </div>
                  <span
                    className={`rounded-[2px] border px-1.5 text-[10px] font-semibold ${approvalBadgeClass(activeVersion.approvalStatus)}`}
                  >
                    {RVS_APPROVAL_STATUS_LABELS[activeVersion.approvalStatus]}
                  </span>
                </div>

                {!activeGate.canApprove && (
                  <div
                    data-testid="rvs-gate-lock-warning"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    ロック中: 未解決の重大指摘が {activeGate.openBlockerCount}{" "}
                    件あるため「承認済み」「最終ロック」へ変更できません。
                  </div>
                )}

                <div className="flex flex-wrap gap-1">
                  {(["in_review", "needs_changes", "approved", "locked_master"] as const).map(
                    (st) => {
                      const isCurrent = activeVersion.approvalStatus === st;
                      return (
                        <button
                          key={st}
                          type="button"
                          data-testid={`rvs-status-btn-${st}`}
                          aria-pressed={isCurrent}
                          disabled={view.busy}
                          onClick={() =>
                            reviewVersionStackActions.changeVersionApprovalStatus(
                              projectId,
                              activeVersion.id,
                              st,
                              rate,
                            )
                          }
                          className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                            isCurrent
                              ? approvalBadgeClass(st)
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          } disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]`}
                        >
                          {st === "locked_master" && <Lock className="h-2.5 w-2.5 shrink-0" />}
                          <span>{RVS_APPROVAL_STATUS_LABELS[st]}</span>
                        </button>
                      );
                    },
                  )}
                </div>
              </section>
            )}

            {/* 2-Version Compare Diff Card */}
            {compareDiff && (
              <section
                data-testid="rvs-compare-card"
                aria-label="2版比較差分"
                className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                  <GitCompare className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span>2版比較（target − base）</span>
                </div>
                <div className="flex items-center gap-1">
                  <select
                    aria-label="比較元（ベース版）"
                    data-testid="rvs-compare-base"
                    value={compareDiff.baseVersionId}
                    onChange={(e) =>
                      reviewVersionStackActions.setComparePair(
                        projectId,
                        e.target.value,
                        compareDiff.targetVersionId,
                      )
                    }
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.versionLabel}
                      </option>
                    ))}
                  </select>
                  <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <select
                    aria-label="比較先（ターゲット版）"
                    data-testid="rvs-compare-target"
                    value={compareDiff.targetVersionId}
                    onChange={(e) =>
                      reviewVersionStackActions.setComparePair(
                        projectId,
                        compareDiff.baseVersionId,
                        e.target.value,
                      )
                    }
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.versionLabel}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-1 text-[10px]">
                  <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
                    <div className="text-[var(--text-muted)]">指摘増減</div>
                    <div className="font-timecode font-semibold text-[var(--text-primary)] tabular-nums">
                      {formatSignedDelta(compareDiff.totalDelta)}
                    </div>
                  </div>
                  <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
                    <div className="text-[var(--text-muted)]">重大残</div>
                    <div className="font-timecode font-semibold text-[var(--text-primary)] tabular-nums">
                      {compareDiff.targetOpenBlockers} (
                      {formatSignedDelta(compareDiff.openBlockerDelta)})
                    </div>
                  </div>
                  <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
                    <div className="text-[var(--text-muted)]">解決率</div>
                    <div className="font-timecode font-semibold text-[var(--text-primary)] tabular-nums">
                      {compareDiff.targetResolutionLabel}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>状態変化: {compareDiff.statusTransitionLabel}</span>
                  <span className="font-timecode tabular-nums">
                    率差分 {compareDiff.resolutionDeltaLabel}
                  </span>
                </div>
              </section>
            )}

            {/* Timecode-linked Reviewer Note Form */}
            {activeVersion && (
              <section
                aria-label="タイムコード連動指摘フォーム"
                className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                    指摘を追加（{activeVersion.versionLabel}）
                  </span>
                  <button
                    type="button"
                    data-testid="rvs-note-capture-tc"
                    onClick={() => setDraftTc(formatReviewStackTimecode(currentFrame, rate))}
                    className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                  >
                    現在TC取込
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <input
                    type="text"
                    data-testid="rvs-note-tc-input"
                    aria-label="タイムコード"
                    placeholder="00:00:00:00"
                    value={draftTc}
                    onChange={(e) => setDraftTc(e.target.value)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
                  />
                  <select
                    aria-label="重要度"
                    data-testid="rvs-note-severity-select"
                    value={draftNoteSeverity}
                    onChange={(e) => setDraftNoteSeverity(e.target.value as ReviewNoteSeverity)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    <option value="blocker">重大 (blocker)</option>
                    <option value="major">主要 (major)</option>
                    <option value="minor">軽微 (minor)</option>
                  </select>
                  <select
                    aria-label="カテゴリ"
                    data-testid="rvs-note-category-select"
                    value={draftNoteCategory}
                    onChange={(e) => setDraftNoteCategory(e.target.value as ReviewNoteCategory)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {(Object.keys(RVS_CATEGORY_LABELS) as ReviewNoteCategory[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {RVS_CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="指摘者の役割"
                    data-testid="rvs-note-role-select"
                    value={draftNoteRole}
                    onChange={(e) => setDraftNoteRole(e.target.value as ReviewRole)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    {(Object.keys(RVS_ROLE_LABELS) as ReviewRole[]).map((r) => (
                      <option key={r} value={r}>
                        {RVS_ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    data-testid="rvs-note-author-input"
                    placeholder="指摘者名"
                    maxLength={RVS_MAX_META_LEN}
                    value={draftNoteAuthor}
                    onChange={(e) => setDraftNoteAuthor(e.target.value)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  />
                  <input
                    type="text"
                    data-testid="rvs-note-assignee-input"
                    placeholder="担当者名"
                    maxLength={RVS_MAX_META_LEN}
                    value={draftNoteAssignee}
                    onChange={(e) => setDraftNoteAssignee(e.target.value)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  />
                </div>
                <textarea
                  data-testid="rvs-note-body-input"
                  placeholder="差し戻し・修正依頼内容..."
                  rows={2}
                  maxLength={RVS_MAX_BODY_LEN}
                  value={draftNoteBody}
                  onChange={(e) => setDraftNoteBody(e.target.value)}
                  onKeyDown={(e) => handleSubmitKeyGuard(e, handleAddNoteSubmit)}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="rvs-note-submit"
                    disabled={view.busy}
                    onClick={handleAddNoteSubmit}
                    className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                  >
                    指摘を登録
                  </button>
                </div>
              </section>
            )}

            {/* Filters */}
            <div className="grid shrink-0 grid-cols-2 gap-1 sm:grid-cols-4">
              <select
                aria-label="版で絞り込み"
                data-testid="rvs-filter-version"
                value={view.filter.versionId}
                onChange={(e) => reviewVersionStackActions.setFilter({ versionId: e.target.value })}
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
              >
                <option value="all">全版</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.versionLabel}
                  </option>
                ))}
              </select>
              <select
                aria-label="状態で絞り込み"
                data-testid="rvs-filter-status"
                value={view.filter.status}
                onChange={(e) =>
                  reviewVersionStackActions.setFilter({
                    status: e.target.value as "all" | ReviewNoteStatus,
                  })
                }
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
              >
                <option value="all">全状態</option>
                {(Object.keys(RVS_NOTE_STATUS_LABELS) as ReviewNoteStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {RVS_NOTE_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
              <select
                aria-label="重要度で絞り込み"
                data-testid="rvs-filter-severity"
                value={view.filter.severity}
                onChange={(e) =>
                  reviewVersionStackActions.setFilter({
                    severity: e.target.value as "all" | ReviewNoteSeverity,
                  })
                }
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
              >
                <option value="all">全重要度</option>
                {(Object.keys(RVS_SEVERITY_LABELS) as ReviewNoteSeverity[]).map((sev) => (
                  <option key={sev} value={sev}>
                    {RVS_SEVERITY_LABELS[sev]}
                  </option>
                ))}
              </select>
              <select
                aria-label="役割で絞り込み"
                data-testid="rvs-filter-role"
                value={view.filter.role}
                onChange={(e) =>
                  reviewVersionStackActions.setFilter({
                    role: e.target.value as "all" | ReviewRole,
                  })
                }
                className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
              >
                <option value="all">全役割</option>
                {(Object.keys(RVS_ROLE_LABELS) as ReviewRole[]).map((r) => (
                  <option key={r} value={r}>
                    {RVS_ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>

            {/* Filtered Note List */}
            {filteredNotes.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-3 text-center text-[10px] text-[var(--text-muted)]">
                {notes.length === 0
                  ? "まだ差し戻し指摘はありません。"
                  : "絞り込み条件に一致する指摘はありません。"}
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {filteredNotes.map((note) => {
                  const ver = versionMap.get(note.versionId);
                  const tc = formatReviewStackTimecode(note.frameIndex, rate);
                  const repliesOpen = expandedReplyId === note.id;
                  return (
                    <li
                      key={note.id}
                      data-testid={`rvs-note-item-${note.id}`}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            data-testid={`rvs-note-jump-${note.id}`}
                            onClick={() => onSeekToFrame(note.frameIndex)}
                            className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 font-timecode text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                          >
                            {tc}
                          </button>
                          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            {ver?.versionLabel ?? "—"}
                          </span>
                          <span
                            className={`rounded-[2px] border px-1 text-[10px] ${severityBadgeClass(note.severity)}`}
                          >
                            {RVS_SEVERITY_LABELS[note.severity]}
                          </span>
                          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            {RVS_CATEGORY_LABELS[note.category]}
                          </span>
                        </div>
                        <span
                          className={`rounded-[2px] border px-1 text-[10px] ${noteStatusBadgeClass(note.status)}`}
                        >
                          {RVS_NOTE_STATUS_LABELS[note.status]}
                        </span>
                      </div>

                      <p className="mt-1 whitespace-pre-wrap break-words text-[10px] text-[var(--text-primary)]">
                        {note.body}
                      </p>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                        <span>
                          {note.author}（{RVS_ROLE_LABELS[note.role]}）
                        </span>
                        <span>担当: {note.assignee}</span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <select
                            aria-label="指摘ステータス変更"
                            data-testid={`rvs-note-status-${note.id}`}
                            value={note.status}
                            disabled={view.busy}
                            onChange={(e) =>
                              reviewVersionStackActions.updateNoteStatus(
                                projectId,
                                note.id,
                                e.target.value as ReviewNoteStatus,
                                rate,
                              )
                            }
                            className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                          >
                            {(Object.keys(RVS_NOTE_STATUS_LABELS) as ReviewNoteStatus[]).map(
                              (st) => (
                                <option key={st} value={st}>
                                  {RVS_NOTE_STATUS_LABELS[st]}
                                </option>
                              ),
                            )}
                          </select>
                          <select
                            aria-label="指摘重要度変更"
                            data-testid={`rvs-note-severity-change-${note.id}`}
                            value={note.severity}
                            disabled={view.busy}
                            onChange={(e) =>
                              reviewVersionStackActions.updateNoteSeverity(
                                projectId,
                                note.id,
                                e.target.value as ReviewNoteSeverity,
                                rate,
                              )
                            }
                            className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                          >
                            {(Object.keys(RVS_SEVERITY_LABELS) as ReviewNoteSeverity[]).map(
                              (sev) => (
                                <option key={sev} value={sev}>
                                  {RVS_SEVERITY_LABELS[sev]}
                                </option>
                              ),
                            )}
                          </select>
                          <button
                            type="button"
                            data-testid={`rvs-reply-toggle-${note.id}`}
                            onClick={() =>
                              setExpandedReplyId((prev) => (prev === note.id ? null : note.id))
                            }
                            className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <MessageSquarePlus className="h-2.5 w-2.5" />
                            <span>
                              返信 ({note.replies.length}/{RVS_MAX_REPLIES_PER_NOTE})
                            </span>
                          </button>
                        </div>
                        <button
                          type="button"
                          data-testid={`rvs-note-delete-${note.id}`}
                          aria-label="指摘を削除"
                          onClick={() => setConfirmState({ kind: "delete_note", note })}
                          className="rounded-[2px] p-1 text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>

                      {repliesOpen && (
                        <div className="mt-1.5 flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                          {note.replies.map((reply) => (
                            <div
                              key={reply.id}
                              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px]"
                            >
                              <div className="font-semibold text-[var(--text-primary)]">
                                {reply.author}（{RVS_ROLE_LABELS[reply.role]}）
                              </div>
                              <div className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">
                                {reply.body}
                              </div>
                            </div>
                          ))}
                          <div className="flex gap-1">
                            <input
                              type="text"
                              aria-label="返信者名"
                              value={replyAuthorDraft}
                              maxLength={RVS_MAX_META_LEN}
                              onChange={(e) => setReplyAuthorDraft(e.target.value)}
                              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)]"
                            />
                            <select
                              aria-label="返信者の役割"
                              value={replyRoleDraft}
                              onChange={(e) => setReplyRoleDraft(e.target.value as ReviewRole)}
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                            >
                              {(Object.keys(RVS_ROLE_LABELS) as ReviewRole[]).map((r) => (
                                <option key={r} value={r}>
                                  {RVS_ROLE_LABELS[r]}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              data-testid={`rvs-reply-input-${note.id}`}
                              placeholder="返信を入力..."
                              maxLength={RVS_MAX_BODY_LEN}
                              value={replyDraftById[note.id] ?? ""}
                              onChange={(e) =>
                                setReplyDraftById((prev) => ({
                                  ...prev,
                                  [note.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) =>
                                handleSubmitKeyGuard(e, () => handleReplySubmit(note))
                              }
                              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                            />
                            <button
                              type="button"
                              data-testid={`rvs-reply-submit-${note.id}`}
                              aria-label="返信を送信"
                              disabled={view.busy}
                              onClick={() => handleReplySubmit(note)}
                              className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                            >
                              <Send className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>

      {/* Confirmation Modal */}
      {confirmState && (
        <div
          data-testid="rvs-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label="操作の確認"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-[360px] flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[11px] text-[var(--text-primary)] shadow-xl">
            <div className="font-semibold">
              {confirmState.kind === "delete_version" &&
                (confirmState.version.approvalStatus === "locked_master"
                  ? `最終ロック版「${confirmState.version.versionLabel}」の削除確認`
                  : `改訂版「${confirmState.version.versionLabel}」の削除確認`)}
              {confirmState.kind === "delete_note" &&
                (confirmState.note.severity === "blocker" &&
                (confirmState.note.status === "open" || confirmState.note.status === "in_progress")
                  ? "未解決の重大指摘（blocker）の削除確認"
                  : "差し戻し指摘の削除確認")}
              {confirmState.kind === "import_pack" &&
                `JSON 読込（${confirmState.mode === "replace" ? "置換" : "追加マージ"}）の確認`}
            </div>
            <p className="break-words text-[10px] text-[var(--text-secondary)]">
              {confirmState.kind === "delete_version" &&
                `「${confirmState.version.versionLabel}」と紐づく指摘をすべて削除します。よろしいですか？（Undo で復元できます）`}
              {confirmState.kind === "delete_note" &&
                "選択した差し戻し指摘および返信スレッドを削除します。よろしいですか？（Undo で復元できます）"}
              {confirmState.kind === "import_pack" &&
                `「${confirmState.fileName}」を${
                  confirmState.mode === "replace"
                    ? "現在の作品データと置換"
                    : "現在の作品データへ追加マージ"
                }します。不正データが含まれる場合は原子的に拒否されます。`}
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="rvs-confirm-cancel"
                onClick={() => setConfirmState(null)}
                onKeyDown={(e) => handleButtonKeyGuard(e, () => setConfirmState(null))}
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="rvs-confirm-ok"
                disabled={view.busy}
                onClick={handleConfirmExecute}
                onKeyDown={(e) => handleButtonKeyGuard(e, handleConfirmExecute)}
                className="h-[24px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
              >
                実行する
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
