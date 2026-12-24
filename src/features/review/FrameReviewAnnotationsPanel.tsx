import {
  AlertTriangle,
  ArrowUpRight,
  CheckCheck,
  Circle,
  Download,
  Edit3,
  Image as ImageIcon,
  Layers,
  MapPin,
  MessageSquarePlus,
  MousePointer2,
  PenTool,
  Redo2,
  Search,
  Send,
  Square,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  exportFrameReviewCsv,
  exportFrameReviewJson,
  exportFrameReviewMarkdown,
  FRAME_REVIEW_COLOR_OPTIONS,
  FRAME_REVIEW_MAX_BODY_LEN,
  FRAME_REVIEW_MAX_META_LEN,
  FRAME_REVIEW_MAX_ONION_SKIN_RADIUS,
  FRAME_REVIEW_MAX_TITLE_LEN,
  FRAME_REVIEW_MAX_VERSION_LEN,
  FRAME_REVIEW_PRIORITY_LABELS,
  FRAME_REVIEW_SHAPE_LABELS,
  FRAME_REVIEW_STATUS_LABELS,
  FRAME_REVIEW_TOOL_LABELS,
  type FrameReviewAnnotation,
  type FrameReviewColorToken,
  type FrameReviewImportMode,
  type FrameReviewMediaSource,
  type FrameReviewPriority,
  type FrameReviewStatus,
  type FrameReviewTimelineRate,
  type FrameReviewTool,
  filterFrameReviewAnnotations,
  formatFrameRangeLabel,
  listUniqueVersionTags,
  renderAnnotatedFramePngBlob,
} from "./frameReviewEngine";
import {
  frameReviewStoreActions,
  getActiveFrameReviewBucket,
  getFrameReviewStoreSnapshot,
  useFrameReviewStore,
} from "./frameReviewStore";
import { ReviewVersionStackPanel } from "./ReviewVersionStackPanel";

export interface FrameReviewAnnotationsPanelProps {
  readonly open: boolean;
  readonly layout: "side" | "bottom" | "overlay";
  readonly projectId: string | null;
  readonly currentFrame: number;
  readonly rate: FrameReviewTimelineRate;
  readonly exportWidth: number;
  readonly exportHeight: number;
  readonly getMediaSource: () => FrameReviewMediaSource;
  readonly onSeekToFrame: (frameIndex: number) => void;
  readonly onClose: () => void;
}

const TOOL_ITEMS: readonly {
  readonly id: FrameReviewTool;
  readonly icon: typeof MousePointer2;
}[] = [
  { id: "select", icon: MousePointer2 },
  { id: "arrow", icon: ArrowUpRight },
  { id: "rect", icon: Square },
  { id: "ellipse", icon: Circle },
  { id: "freehand", icon: PenTool },
  { id: "pin", icon: MapPin },
];

function priorityBadgeClass(priority: FrameReviewPriority): string {
  switch (priority) {
    case "high":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "medium":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]";
  }
}

function statusBadgeClass(status: FrameReviewStatus): string {
  switch (status) {
    case "resolved":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "in_progress":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    default:
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
  }
}

function colorDotBgClass(token: FrameReviewColorToken): string {
  switch (token) {
    case "danger":
      return "bg-[var(--status-danger)]";
    case "warn":
      return "bg-[var(--status-warn)]";
    case "info":
      return "bg-[var(--tone-cyan-fg)]";
    case "ok":
      return "bg-[var(--status-ok)]";
    default:
      return "bg-[var(--accent-focus)]";
  }
}

function parseStrictFrameDraft(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 0) return null;
  return num;
}

const BLOB_REVOKE_GRACE_MS = 30_000;

export function FrameReviewAnnotationsPanel({
  open,
  layout,
  projectId,
  currentFrame,
  rate,
  exportWidth,
  exportHeight,
  getMediaSource,
  onSeekToFrame,
  onClose,
}: FrameReviewAnnotationsPanelProps) {
  const store = useFrameReviewStore();
  const bucket = getActiveFrameReviewBucket(store, projectId);
  const { annotations, past, future } = bucket;

  const [activeTab, setActiveTab] = useState<"annotations" | "versions">("annotations");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftAuthor, setDraftAuthor] = useState(store.defaultAuthor);
  const [draftAssignee, setDraftAssignee] = useState(store.defaultAssignee);
  const [draftPriority, setDraftPriority] = useState<FrameReviewPriority>(store.defaultPriority);
  const [draftVersion, setDraftVersion] = useState(store.defaultVersionTag);
  const [draftStartFrame, setDraftStartFrame] = useState(String(currentFrame));
  const [draftEndFrame, setDraftEndFrame] = useState(String(currentFrame));

  const [replyDraftById, setReplyDraftById] = useState<Record<string, string>>({});
  const [expandedReplyId, setExpandedReplyId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importMode, setImportMode] = useState<FrameReviewImportMode>("replace");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editAssignee, setEditAssignee] = useState("");
  const [editVersion, setEditVersion] = useState("");
  const [editPriority, setEditPriority] = useState<FrameReviewPriority>("medium");

  // Track created blob URLs & revoke timers for deterministic cleanup on unmount
  const isMountedRef = useRef(true);
  const submitLockRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const lastInitializedPendingShapeRef = useRef<typeof store.pendingShape>(null);
  const blobCleanupsRef = useRef<Set<{ url: string; timer: ReturnType<typeof setTimeout> }>>(
    new Set(),
  );
  const prevProjectIdRef = useRef<string | null>(projectId);

  const scheduleBlobDownload = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    const entry = {
      url,
      timer: setTimeout(() => {
        URL.revokeObjectURL(url);
        blobCleanupsRef.current.delete(entry);
      }, BLOB_REVOKE_GRACE_MS),
    };
    blobCleanupsRef.current.add(entry);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const cleanups = blobCleanupsRef.current;
    return () => {
      isMountedRef.current = false;
      for (const entry of cleanups) {
        clearTimeout(entry.timer);
        URL.revokeObjectURL(entry.url);
      }
      cleanups.clear();
    };
  }, []);

  // Reset local drafts whenever the active project changes so nothing leaks across projects
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setDraftTitle("");
      setDraftBody("");
      setReplyDraftById({});
      setExpandedReplyId(null);
      setImportOpen(false);
      setImportText("");
      setConfirmDeleteId(null);
      setEditingId(null);
      lastInitializedPendingShapeRef.current = null;
    }
  }, [projectId]);

  // Initialize draft fields ONLY when a new pending shape is created — never overwrite user edits on playhead seek
  useEffect(() => {
    if (!store.pendingShape) {
      lastInitializedPendingShapeRef.current = null;
      return;
    }
    if (lastInitializedPendingShapeRef.current === store.pendingShape) {
      return;
    }
    lastInitializedPendingShapeRef.current = store.pendingShape;
    const latest = getFrameReviewStoreSnapshot();
    const f = latest.pendingStartFrame ?? currentFrame;
    setDraftStartFrame(String(f));
    setDraftEndFrame(String(f));
    setDraftAuthor(latest.defaultAuthor);
    setDraftAssignee(latest.defaultAssignee);
    setDraftVersion(latest.defaultVersionTag);
    setDraftPriority(latest.defaultPriority);
  }, [currentFrame, store.pendingShape]);

  // LIFO Escape handling: pending draft -> edit form -> import drawer -> delete confirm -> panel close (overlay layout)
  useEffect(() => {
    if (!open) return;
    if (activeTab === "annotations") {
      if (store.pendingShape) {
        return registerModalEscapeHandler(() => {
          frameReviewStoreActions.setPendingShape(null, null);
        });
      }
      if (editingId) {
        return registerModalEscapeHandler(() => setEditingId(null));
      }
      if (importOpen) {
        return registerModalEscapeHandler(() => setImportOpen(false));
      }
      if (confirmDeleteId) {
        return registerModalEscapeHandler(() => setConfirmDeleteId(null));
      }
    }
    if (layout === "overlay") {
      return registerModalEscapeHandler(() => onCloseRef.current());
    }
    return undefined;
  }, [activeTab, confirmDeleteId, editingId, importOpen, layout, open, store.pendingShape]);

  const versionTags = useMemo(() => listUniqueVersionTags(annotations), [annotations]);
  const filteredAnnotations = useMemo(
    () => filterFrameReviewAnnotations(annotations, store.filter),
    [annotations, store.filter],
  );
  const unresolvedFilteredIds = useMemo(
    () => filteredAnnotations.filter((a) => a.status !== "resolved").map((a) => a.id),
    [filteredAnnotations],
  );

  const handleCreateSubmit = () => {
    const latest = getFrameReviewStoreSnapshot();
    if (!latest.pendingShape || latest.busy || submitLockRef.current) return;
    const startFrame = parseStrictFrameDraft(draftStartFrame);
    const endFrame = parseStrictFrameDraft(draftEndFrame);
    if (startFrame === null || endFrame === null) {
      frameReviewStoreActions.setError("フレーム番号は 0 以上の半角整数で入力してください。");
      return;
    }
    if (startFrame > endFrame) {
      frameReviewStoreActions.setError("開始フレームは終了フレーム以下で指定してください。");
      return;
    }
    submitLockRef.current = true;
    try {
      const res = frameReviewStoreActions.addAnnotation(
        {
          startFrame,
          endFrame,
          shape: latest.pendingShape,
          colorToken: latest.activeColorToken,
          title: draftTitle,
          body: draftBody,
          author: draftAuthor,
          assignee: draftAssignee,
          priority: draftPriority,
          versionTag: draftVersion,
        },
        rate,
        projectId,
      );
      if (res.ok) {
        setDraftTitle("");
        setDraftBody("");
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  const handleStartEdit = (ann: FrameReviewAnnotation) => {
    setEditingId(ann.id);
    setEditTitle(ann.title);
    setEditBody(ann.body);
    setEditAssignee(ann.assignee);
    setEditVersion(ann.versionTag);
    setEditPriority(ann.priority);
  };

  const handleSaveEdit = (annId: string) => {
    const res = frameReviewStoreActions.updateAnnotationContent(
      annId,
      {
        title: editTitle,
        body: editBody,
        assignee: editAssignee,
        versionTag: editVersion,
        priority: editPriority,
      },
      rate,
      projectId,
    );
    if (res.ok) {
      setEditingId(null);
    }
  };

  const handleExportPng = async () => {
    if (getFrameReviewStoreSnapshot().busy) return;
    frameReviewStoreActions.setBusy(true);
    try {
      const res = await renderAnnotatedFramePngBlob({
        mediaSource: getMediaSource(),
        width: exportWidth,
        height: exportHeight,
        currentFrame,
        rate,
        annotations,
      });
      if (!isMountedRef.current) return;
      if (!res.ok || !res.value) {
        frameReviewStoreActions.setError(res.error ?? "PNG 書き出しに失敗しました。");
        return;
      }
      scheduleBlobDownload(res.value, `frame-review-${currentFrame}F.png`);
      frameReviewStoreActions.setNotice(`フレーム ${currentFrame}F の注釈画像を書き出しました`);
    } finally {
      frameReviewStoreActions.setBusy(false);
    }
  };

  const handleExportSheet = (format: "json" | "md" | "csv") => {
    if (store.busy) return;
    frameReviewStoreActions.setBusy(true);
    try {
      let content = "";
      let mime = "application/json;charset=utf-8";
      let ext = "json";
      if (format === "json") {
        content = exportFrameReviewJson(annotations, bucket.nextPinNumber, rate);
      } else if (format === "md") {
        content = exportFrameReviewMarkdown(annotations, rate);
        mime = "text/markdown;charset=utf-8";
        ext = "md";
      } else {
        content = exportFrameReviewCsv(annotations, rate);
        mime = "text/csv;charset=utf-8";
        ext = "csv";
      }
      const blob = new Blob([content], { type: mime });
      scheduleBlobDownload(blob, `frame-review-sheet.${ext}`);
      frameReviewStoreActions.setNotice(`確認シート（${ext.toUpperCase()}）を書き出しました`);
    } finally {
      frameReviewStoreActions.setBusy(false);
    }
  };

  const handleImportSubmit = () => {
    if (getFrameReviewStoreSnapshot().busy || submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      const res = frameReviewStoreActions.importPackJson(importText, importMode, rate, projectId);
      if (res.ok) {
        setImportText("");
        setImportOpen(false);
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  const handleReplySubmit = (ann: FrameReviewAnnotation) => {
    if (store.busy) return;
    const raw = replyDraftById[ann.id] ?? "";
    const res = frameReviewStoreActions.addReply(ann.id, store.defaultAuthor, raw, rate, projectId);
    if (res.ok) {
      setReplyDraftById((prev) => ({ ...prev, [ann.id]: "" }));
    }
  };

  const handleFormEnterGuard = (event: ReactKeyboardEvent, action: () => void) => {
    if (event.repeat) return;
    if (isImeComposingKeyEvent(event)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      action();
    }
  };

  if (!open) return null;

  const containerClass =
    layout === "overlay"
      ? "fixed inset-2 z-[60] flex flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xl"
      : layout === "side"
        ? "flex w-[336px] shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-surface)]"
        : "flex max-h-[212px] shrink-0 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-surface)]";

  return (
    <aside
      data-testid="frame-review-panel"
      data-frame-review-layout={layout}
      aria-label="フレーム注釈レビュー"
      className={containerClass}
    >
      {/* Header */}
      <div className="flex h-[32px] shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
            注釈レビュー
          </span>
          <span
            data-testid="frame-review-total-count"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 font-timecode text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            {annotations.length}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {activeTab === "annotations" && (
            <>
              <button
                type="button"
                data-testid="frame-review-undo"
                disabled={past.length === 0 || store.busy}
                onClick={() => frameReviewStoreActions.undo(rate, projectId)}
                aria-label="注釈を取り消す"
                title={`取り消す（${past.length}段）`}
                className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
              >
                <Undo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                data-testid="frame-review-redo"
                disabled={future.length === 0 || store.busy}
                onClick={() => frameReviewStoreActions.redo(rate, projectId)}
                aria-label="注釈をやり直す"
                title={`やり直す（${future.length}段）`}
                className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
              >
                <Redo2 className="h-3 w-3" />
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="frame-review-close"
            onClick={onClose}
            aria-label="注釈レビューを閉じる"
            className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mode Switch Tabs: Annotations (default) | Version Stack & Approval Gate */}
      <div
        role="tablist"
        aria-label="レビューモード切替"
        className="flex shrink-0 items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1"
      >
        <button
          type="button"
          role="tab"
          data-testid="review-tab-annotations"
          aria-selected={activeTab === "annotations"}
          onClick={() => setActiveTab("annotations")}
          className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
            activeTab === "annotations"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          注釈
        </button>
        <button
          type="button"
          role="tab"
          data-testid="review-tab-versions"
          aria-selected={activeTab === "versions"}
          onClick={() => setActiveTab("versions")}
          className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
            activeTab === "versions"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          版・承認
        </button>
      </div>

      {activeTab === "versions" ? (
        <ReviewVersionStackPanel
          open={open}
          projectId={projectId}
          currentFrame={currentFrame}
          rate={rate}
          onSeekToFrame={onSeekToFrame}
        />
      ) : (
        <>
          {/* Single role="alert" Banner for Frame Review errors */}
          {store.errorMessage && (
            <div
              data-testid="frame-review-error-alert"
              role="alert"
              className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
            >
              <div className="flex min-w-0 items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-words">{store.errorMessage}</span>
              </div>
              <button
                type="button"
                aria-label="エラー通知を閉じる"
                onClick={() => frameReviewStoreActions.clearError()}
                className="shrink-0 rounded-[2px] p-0.5 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Non-error status feedback */}
          {!store.errorMessage && store.noticeMessage && (
            <div
              data-testid="frame-review-notice"
              role="status"
              className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              <span className="truncate">{store.noticeMessage}</span>
              <button
                type="button"
                aria-label="通知を閉じる"
                onClick={() => frameReviewStoreActions.clearNotice()}
                className="shrink-0 rounded-[2px] p-0.5 text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Drawing Tools + Color + Onion Skin */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
            <div
              className="flex flex-wrap items-center gap-1"
              role="toolbar"
              aria-label="注釈描画ツール"
            >
              {TOOL_ITEMS.map(({ id, icon: Icon }) => {
                const active = store.activeTool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`frame-review-tool-${id}`}
                    aria-pressed={active}
                    title={FRAME_REVIEW_TOOL_LABELS[id]}
                    onClick={() => frameReviewStoreActions.setActiveTool(id)}
                    className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="h-3 w-3 shrink-0" />
                    <span>{FRAME_REVIEW_TOOL_LABELS[id]}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <fieldset className="m-0 flex items-center gap-1 border-0 p-0" aria-label="注釈色">
                {FRAME_REVIEW_COLOR_OPTIONS.map((opt) => {
                  const active = store.activeColorToken === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`frame-review-color-${opt.id}`}
                      aria-label={`注釈色: ${opt.label}`}
                      aria-pressed={active}
                      title={opt.label}
                      onClick={() => frameReviewStoreActions.setActiveColorToken(opt.id)}
                      className={`flex h-[18px] w-[18px] items-center justify-center rounded-full border ${
                        active
                          ? "border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                          : "border-[var(--border-default)]"
                      }`}
                    >
                      <span className={`h-2.5 w-2.5 rounded-full ${colorDotBgClass(opt.id)}`} />
                    </button>
                  );
                })}
              </fieldset>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="frame-review-onion-toggle"
                  aria-pressed={store.onionSkin.enabled}
                  onClick={() =>
                    frameReviewStoreActions.setOnionSkin({ enabled: !store.onionSkin.enabled })
                  }
                  title="前後フレームの薄い残像を表示"
                  className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                    store.onionSkin.enabled
                      ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] font-semibold text-[var(--tone-purple-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Layers className="h-3 w-3 shrink-0" />
                  <span>残像</span>
                </button>
                <select
                  aria-label="残像フレーム幅"
                  data-testid="frame-review-onion-radius"
                  value={String(store.onionSkin.radiusFrames)}
                  onChange={(e) =>
                    frameReviewStoreActions.setOnionSkin({ radiusFrames: Number(e.target.value) })
                  }
                  className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                >
                  {Array.from({ length: FRAME_REVIEW_MAX_ONION_SKIN_RADIUS }, (_, i) => i + 1).map(
                    (n) => (
                      <option key={n} value={String(n)}>
                        ±{n}F
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
            {/* Pending New Annotation Form */}
            {store.pendingShape && (
              <div
                data-testid="frame-review-draft-form"
                className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    新規注釈（{FRAME_REVIEW_SHAPE_LABELS[store.pendingShape.kind]}）
                  </span>
                  <button
                    type="button"
                    aria-label="新規作成をキャンセル"
                    onClick={() => frameReviewStoreActions.setPendingShape(null, null)}
                    className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>開始フレーム</span>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      data-testid="frame-review-draft-start-frame"
                      value={draftStartFrame}
                      onChange={(e) => setDraftStartFrame(e.target.value)}
                      className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>終了フレーム</span>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      data-testid="frame-review-draft-end-frame"
                      value={draftEndFrame}
                      onChange={(e) => setDraftEndFrame(e.target.value)}
                      className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)]"
                    />
                  </label>
                </div>
                <input
                  type="text"
                  data-testid="frame-review-draft-title"
                  placeholder="修正タイトル（必須）"
                  maxLength={FRAME_REVIEW_MAX_TITLE_LEN}
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onKeyDown={(e) => handleFormEnterGuard(e, handleCreateSubmit)}
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <textarea
                  data-testid="frame-review-draft-body"
                  placeholder="修正内容・差し戻し理由（必須）"
                  maxLength={FRAME_REVIEW_MAX_BODY_LEN}
                  rows={2}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  onKeyDown={(e) => handleFormEnterGuard(e, handleCreateSubmit)}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    data-testid="frame-review-draft-author"
                    placeholder="作成者"
                    maxLength={FRAME_REVIEW_MAX_META_LEN}
                    value={draftAuthor}
                    onChange={(e) => setDraftAuthor(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  />
                  <input
                    type="text"
                    data-testid="frame-review-draft-assignee"
                    placeholder="担当者"
                    maxLength={FRAME_REVIEW_MAX_META_LEN}
                    value={draftAssignee}
                    onChange={(e) => setDraftAssignee(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  />
                  <select
                    aria-label="優先度"
                    data-testid="frame-review-draft-priority"
                    value={draftPriority}
                    onChange={(e) => setDraftPriority(e.target.value as FrameReviewPriority)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
                  >
                    <option value="high">優先度: 高</option>
                    <option value="medium">優先度: 中</option>
                    <option value="low">優先度: 低</option>
                  </select>
                  <input
                    type="text"
                    data-testid="frame-review-draft-version"
                    placeholder="版タグ（例: v1）"
                    maxLength={FRAME_REVIEW_MAX_VERSION_LEN}
                    value={draftVersion}
                    onChange={(e) => setDraftVersion(e.target.value)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                  />
                </div>
                <div className="flex items-center justify-end gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => frameReviewStoreActions.setPendingShape(null, null)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    破棄
                  </button>
                  <button
                    type="button"
                    data-testid="frame-review-draft-submit"
                    disabled={store.busy}
                    onClick={handleCreateSubmit}
                    className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                  >
                    注釈を保存
                  </button>
                </div>
              </div>
            )}

            {/* Filter & Bulk Resolve & Export Row */}
            <div className="flex shrink-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <div className="relative min-w-[110px] flex-1">
                  <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="search"
                    data-testid="frame-review-search"
                    placeholder="注釈を検索..."
                    value={store.filter.query}
                    onChange={(e) => frameReviewStoreActions.setFilter({ query: e.target.value })}
                    className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-6 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                </div>
                <select
                  aria-label="状態で絞り込み"
                  data-testid="frame-review-filter-status"
                  value={store.filter.status}
                  onChange={(e) =>
                    frameReviewStoreActions.setFilter({
                      status: e.target.value as "all" | FrameReviewStatus,
                    })
                  }
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                >
                  <option value="all">全状態</option>
                  <option value="open">未対応</option>
                  <option value="in_progress">対応中</option>
                  <option value="resolved">解決済み</option>
                </select>
                <select
                  aria-label="版で絞り込み"
                  data-testid="frame-review-filter-version"
                  value={store.filter.versionTag}
                  onChange={(e) =>
                    frameReviewStoreActions.setFilter({ versionTag: e.target.value })
                  }
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                >
                  <option value="all">全版</option>
                  {versionTags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="frame-review-bulk-resolve"
                  disabled={unresolvedFilteredIds.length === 0 || store.busy}
                  onClick={() =>
                    frameReviewStoreActions.bulkResolve(unresolvedFilteredIds, rate, projectId)
                  }
                  className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                >
                  <CheckCheck className="h-3 w-3 shrink-0" />
                  <span>一括解決 ({unresolvedFilteredIds.length})</span>
                </button>
                <button
                  type="button"
                  data-testid="frame-review-export-png"
                  disabled={store.busy}
                  onClick={() => void handleExportPng()}
                  className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                >
                  <ImageIcon className="h-3 w-3 shrink-0" />
                  <span>PNG</span>
                </button>
                <button
                  type="button"
                  data-testid="frame-review-export-json"
                  disabled={store.busy}
                  onClick={() => handleExportSheet("json")}
                  className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  data-testid="frame-review-export-md"
                  disabled={store.busy}
                  onClick={() => handleExportSheet("md")}
                  className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                >
                  <span>MD</span>
                </button>
                <button
                  type="button"
                  data-testid="frame-review-export-csv"
                  disabled={store.busy}
                  onClick={() => handleExportSheet("csv")}
                  className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                >
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  data-testid="frame-review-import-toggle"
                  aria-expanded={importOpen}
                  onClick={() => setImportOpen((prev) => !prev)}
                  className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>取込</span>
                </button>
              </div>
            </div>

            {/* JSON Import Drawer */}
            {importOpen && (
              <div
                data-testid="frame-review-import-drawer"
                className="flex shrink-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                    JSON パック再取り込み（1 MiB 上限・原子検証）
                  </span>
                  <select
                    aria-label="取り込み方式"
                    data-testid="frame-review-import-mode"
                    value={importMode}
                    onChange={(e) => setImportMode(e.target.value as FrameReviewImportMode)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    <option value="replace">置換</option>
                    <option value="merge">追加マージ</option>
                  </select>
                </div>
                <textarea
                  data-testid="frame-review-import-textarea"
                  placeholder="書き出したフレーム注釈パック JSON を貼り付け..."
                  rows={3}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setImportOpen(false)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)]"
                  >
                    閉じる
                  </button>
                  <button
                    type="button"
                    data-testid="frame-review-import-submit"
                    disabled={store.busy || !importText.trim()}
                    onClick={handleImportSubmit}
                    className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                  >
                    検証して取り込む
                  </button>
                </div>
              </div>
            )}

            {/* Annotation List */}
            {filteredAnnotations.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
                {annotations.length === 0
                  ? "上のツール（矢印・矩形・楕円・手描き・番号ピン）を選び、プレビュー画面上でドラッグまたはクリックして注釈を追加してください。"
                  : "現在の絞り込み条件に一致する注釈はありません。"}
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {filteredAnnotations.map((ann) => {
                  const isSelected = ann.id === store.selectedAnnotationId;
                  const isRepliesExpanded = expandedReplyId === ann.id;
                  return (
                    <li
                      key={ann.id}
                      data-testid={`frame-review-item-${ann.id}`}
                      data-selected={isSelected ? "true" : "false"}
                      className={`rounded-[3px] border p-2 transition-colors ${
                        isSelected
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)]"
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`frame-review-jump-${ann.id}`}
                        onClick={() => {
                          frameReviewStoreActions.setSelectedAnnotationId(ann.id);
                          onSeekToFrame(ann.startFrame);
                        }}
                        className="flex w-full items-start gap-1.5 text-left"
                      >
                        <span
                          className={`mt-0.5 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold text-[var(--canvas-hud-fg)] ${colorDotBgClass(ann.colorToken)}`}
                        >
                          {ann.pinNumber}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                              {ann.title}
                            </span>
                            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 font-timecode text-[10px] text-[var(--text-secondary)]">
                              {ann.versionTag}
                            </span>
                            <span
                              className={`rounded-[2px] border px-1 text-[10px] ${priorityBadgeClass(ann.priority)}`}
                            >
                              {FRAME_REVIEW_PRIORITY_LABELS[ann.priority]}
                            </span>
                            <span
                              className={`rounded-[2px] border px-1 text-[10px] ${statusBadgeClass(ann.status)}`}
                            >
                              {FRAME_REVIEW_STATUS_LABELS[ann.status]}
                            </span>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[10px] text-[var(--text-secondary)]">
                            {ann.body}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-2 font-timecode text-[10px] text-[var(--text-muted)]">
                            <span>{formatFrameRangeLabel(ann.startFrame, ann.endFrame, rate)}</span>
                            <span>{FRAME_REVIEW_SHAPE_LABELS[ann.shape.kind]}</span>
                            <span>{ann.assignee}</span>
                          </div>
                        </div>
                      </button>

                      {/* Row Controls */}
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                        <div className="flex items-center gap-1">
                          <select
                            aria-label={`注釈 #${ann.pinNumber} の対応状態`}
                            data-testid={`frame-review-status-${ann.id}`}
                            value={ann.status}
                            disabled={store.busy}
                            onChange={(e) =>
                              frameReviewStoreActions.updateAnnotationStatus(
                                ann.id,
                                e.target.value as FrameReviewStatus,
                                rate,
                                projectId,
                              )
                            }
                            className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] disabled:cursor-not-allowed disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                          >
                            <option value="open">未対応</option>
                            <option value="in_progress">対応中</option>
                            <option value="resolved">解決済み</option>
                          </select>
                          <button
                            type="button"
                            data-testid={`frame-review-edit-toggle-${ann.id}`}
                            aria-label={`注釈 #${ann.pinNumber} を編集`}
                            onClick={() =>
                              editingId === ann.id ? setEditingId(null) : handleStartEdit(ann)
                            }
                            className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>編集</span>
                          </button>
                          <button
                            type="button"
                            data-testid={`frame-review-reply-toggle-${ann.id}`}
                            onClick={() =>
                              setExpandedReplyId((prev) => (prev === ann.id ? null : ann.id))
                            }
                            className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            <MessageSquarePlus className="h-3 w-3" />
                            <span>返信 ({ann.replies.length})</span>
                          </button>
                        </div>
                        {confirmDeleteId === ann.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)]"
                            >
                              戻す
                            </button>
                            <button
                              type="button"
                              data-testid={`frame-review-delete-confirm-${ann.id}`}
                              disabled={store.busy}
                              onClick={() => {
                                frameReviewStoreActions.removeAnnotation(ann.id, rate, projectId);
                                setConfirmDeleteId(null);
                              }}
                              className="h-[22px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                            >
                              削除確定
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            data-testid={`frame-review-delete-${ann.id}`}
                            aria-label={`注釈 #${ann.pinNumber} を削除`}
                            onClick={() => setConfirmDeleteId(ann.id)}
                            className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      {/* Inline Content Edit Form */}
                      {editingId === ann.id && (
                        <div
                          data-testid={`frame-review-edit-form-${ann.id}`}
                          className="mt-1.5 flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5"
                        >
                          <input
                            type="text"
                            data-testid={`frame-review-edit-title-${ann.id}`}
                            maxLength={FRAME_REVIEW_MAX_TITLE_LEN}
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                          />
                          <textarea
                            data-testid={`frame-review-edit-body-${ann.id}`}
                            rows={2}
                            maxLength={FRAME_REVIEW_MAX_BODY_LEN}
                            value={editBody}
                            onChange={(e) => setEditBody(e.target.value)}
                            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)]"
                          />
                          <div className="grid grid-cols-3 gap-1">
                            <input
                              type="text"
                              aria-label="担当者"
                              maxLength={FRAME_REVIEW_MAX_META_LEN}
                              value={editAssignee}
                              onChange={(e) => setEditAssignee(e.target.value)}
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)]"
                            />
                            <input
                              type="text"
                              aria-label="版タグ"
                              maxLength={FRAME_REVIEW_MAX_VERSION_LEN}
                              value={editVersion}
                              onChange={(e) => setEditVersion(e.target.value)}
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)]"
                            />
                            <select
                              aria-label="優先度"
                              value={editPriority}
                              onChange={(e) =>
                                setEditPriority(e.target.value as FrameReviewPriority)
                              }
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                            >
                              <option value="high">高</option>
                              <option value="medium">中</option>
                              <option value="low">低</option>
                            </select>
                          </div>
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)]"
                            >
                              キャンセル
                            </button>
                            <button
                              type="button"
                              data-testid={`frame-review-edit-save-${ann.id}`}
                              disabled={store.busy}
                              onClick={() => handleSaveEdit(ann.id)}
                              className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
                            >
                              更新
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Thread Replies */}
                      {isRepliesExpanded && (
                        <div className="mt-1.5 flex flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                          {ann.replies.map((reply) => (
                            <div
                              key={reply.id}
                              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
                            >
                              <div className="font-semibold text-[var(--text-primary)]">
                                {reply.author}
                              </div>
                              <div className="whitespace-pre-wrap text-[var(--text-secondary)]">
                                {reply.body}
                              </div>
                            </div>
                          ))}
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              data-testid={`frame-review-reply-input-${ann.id}`}
                              placeholder="返信を入力..."
                              maxLength={FRAME_REVIEW_MAX_BODY_LEN}
                              value={replyDraftById[ann.id] ?? ""}
                              onChange={(e) =>
                                setReplyDraftById((prev) => ({ ...prev, [ann.id]: e.target.value }))
                              }
                              onKeyDown={(e) =>
                                handleFormEnterGuard(e, () => handleReplySubmit(ann))
                              }
                              className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)]"
                            />
                            <button
                              type="button"
                              data-testid={`frame-review-reply-submit-${ann.id}`}
                              disabled={store.busy}
                              onClick={() => handleReplySubmit(ann)}
                              aria-label="返信を送信"
                              className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]"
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
          </div>
        </>
      )}
    </aside>
  );
}
