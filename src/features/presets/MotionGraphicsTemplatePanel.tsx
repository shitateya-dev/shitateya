import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Lock,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildStandaloneSvgFrame,
  clampFinite,
  computeSafeAreaLayout,
  createTemplateFromCategory,
  evaluateKineticTokens,
  evaluateResponsiveTime,
  evaluateStatCounter,
  exportCssKeyframes,
  exportMotionGraphicsCsv,
  exportMotionGraphicsMarkdown,
  formatCategoryLabelJa,
  MAX_MOGRT_PACK_BYTES,
  MAX_MOGRT_TEMPLATES,
  MOGRT_ANCHOR_OPTIONS,
  MOGRT_ASPECT_OPTIONS,
  MOGRT_CATEGORIES,
  MOGRT_COLOR_ROLE_OPTIONS,
  MOGRT_EASING_OPTIONS,
  MOGRT_TEXT_ROLE_OPTIONS,
  type MotionGraphicsAnchor,
  type MotionGraphicsAspectRatio,
  type MotionGraphicsCategory,
  type MotionGraphicsColorRole,
  type MotionGraphicsEasingId,
  type MotionGraphicsKineticUnit,
  type MotionGraphicsTemplate,
  type MotionGraphicsTextColorRole,
  parseMotionGraphicsPackJson,
  resolveColorCssVar,
  resolveTextCssVar,
  serializeMotionGraphicsPackJson,
} from "./motionGraphicsTemplateEngine";
import {
  clearMogrtActionError,
  generateUniqueMogrtTemplateId,
  mogrtStoreActions,
  selectMogrtTemplate,
  useMogrtStore,
} from "./motionGraphicsTemplateStore";

export interface MotionGraphicsTemplatePanelProps {
  projectId?: string;
  className?: string;
}

type ExportFormat = "json" | "svg" | "css" | "csv" | "markdown";

const EXPORT_FORMAT_OPTIONS: ReadonlyArray<{
  readonly id: ExportFormat;
  readonly labelJa: string;
  readonly mime: string;
  readonly ext: string;
}> = [
  { id: "json", labelJa: "JSON パック", mime: "application/json;charset=utf-8", ext: "json" },
  { id: "svg", labelJa: "SVG 画像", mime: "image/svg+xml;charset=utf-8", ext: "svg" },
  { id: "css", labelJa: "CSS アニメ", mime: "text/css;charset=utf-8", ext: "css" },
  { id: "csv", labelJa: "CSV 一覧", mime: "text/csv;charset=utf-8", ext: "csv" },
  { id: "markdown", labelJa: "Markdown 仕様", mime: "text/markdown;charset=utf-8", ext: "md" },
] as const;

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

export function MotionGraphicsTemplatePanel({
  projectId = "default",
  className = "",
}: MotionGraphicsTemplatePanelProps) {
  const snap = useMogrtStore(projectId);
  const [aspect, setAspect] = useState<MotionGraphicsAspectRatio>("16:9");
  const [showSafeGuides, setShowSafeGuides] = useState(true);
  const [currentTimeSec, setCurrentTimeSec] = useState(1.2);
  const [isPlaying, setIsPlaying] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("json");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [localErrorJa, setLocalErrorJa] = useState<string | null>(null);
  const [localNoticeJa, setLocalNoticeJa] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [primaryTextDraft, setPrimaryTextDraft] = useState("");

  const isMountedRef = useRef(true);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readGenRef = useRef(0);
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number | null>(null);
  const prevProjectIdRef = useRef(projectId);

  const selectedTemplate = useMemo<MotionGraphicsTemplate | null>(() => {
    if (snap.templates.length === 0) return null;
    return snap.templates.find((t) => t.id === snap.selectedId) ?? snap.templates[0] ?? null;
  }, [snap.templates, snap.selectedId]);

  const timeEval = useMemo(() => {
    if (!selectedTemplate) {
      return evaluateResponsiveTime(
        { introSec: 0.6, outroSec: 0.5, totalDurationSec: 4.0, easing: "ease-out-cubic" },
        currentTimeSec,
      );
    }
    return evaluateResponsiveTime(selectedTemplate.timing, currentTimeSec);
  }, [selectedTemplate, currentTimeSec]);

  const layout = useMemo(() => {
    if (!selectedTemplate) {
      const dummy = createTemplateFromCategory("lower-third", 1);
      return computeSafeAreaLayout(dummy, aspect);
    }
    return computeSafeAreaLayout(selectedTemplate, aspect);
  }, [selectedTemplate, aspect]);

  const revokeAllBlobUrls = useCallback(() => {
    if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
      activeBlobUrlsRef.current.clear();
      return;
    }
    for (const url of activeBlobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revocation failure
      }
    }
    activeBlobUrlsRef.current.clear();
  }, []);

  const abortActiveFileRead = useCallback(() => {
    readGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // ignore abort error
      }
    }
  }, []);

  const stopPlayback = useCallback(() => {
    setIsPlaying(false);
    lastFrameMsRef.current = null;
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  // Unmount cleanup
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortActiveFileRead();
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      revokeAllBlobUrls();
    };
  }, [abortActiveFileRead, revokeAllBlobUrls]);

  // Project switch isolation reset
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      abortActiveFileRead();
      stopPlayback();
      setCurrentTimeSec(0);
      setDeleteConfirmId(null);
      setExportOpen(false);
      setImportOpen(false);
      setImportText("");
      setLocalErrorJa(null);
      setLocalNoticeJa(null);
    }
  }, [projectId, abortActiveFileRead, stopPlayback]);

  // Sync local text drafts when selected template or its persisted text changes
  const selectedId = selectedTemplate?.id ?? null;
  const selectedName = selectedTemplate?.name ?? "";
  const selectedPrimaryText = selectedTemplate?.primaryText ?? "";
  useEffect(() => {
    if (selectedId === null) {
      setNameDraft("");
      setPrimaryTextDraft("");
      return;
    }
    setNameDraft(selectedName);
    setPrimaryTextDraft(selectedPrimaryText);
  }, [selectedId, selectedName, selectedPrimaryText]);

  // Auto-clear delete confirm modal if target disappears (Undo / Redo / import / project switch)
  useEffect(() => {
    if (deleteConfirmId && !snap.templates.some((t) => t.id === deleteConfirmId)) {
      setDeleteConfirmId(null);
    }
  }, [deleteConfirmId, snap.templates]);

  // rAF playback loop + visibilitychange auto-pause
  useEffect(() => {
    if (!isPlaying || !selectedTemplate) {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameMsRef.current = null;
      return;
    }

    const totalDur = Math.max(0.2, selectedTemplate.timing.totalDurationSec);

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stopPlayback();
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    const tick = (nowMs: number) => {
      if (!isMountedRef.current) return;
      const prev = lastFrameMsRef.current;
      lastFrameMsRef.current = nowMs;
      const dtSec = prev === null ? 0 : Math.min(0.25, Math.max(0, (nowMs - prev) / 1000));
      setCurrentTimeSec((cur) => {
        const next = cur + dtSec;
        return next > totalDur ? 0 : next;
      });
      if (typeof requestAnimationFrame === "function") {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };

    if (typeof requestAnimationFrame === "function") {
      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameMsRef.current = null;
    };
  }, [isPlaying, selectedTemplate, stopPlayback]);

  // Close topmost overlay strictly in LIFO order: delete modal -> import drawer -> export drawer
  const closeTopOverlay = useCallback((): boolean => {
    if (deleteConfirmId !== null) {
      setDeleteConfirmId(null);
      return true;
    }
    if (importOpen) {
      abortActiveFileRead();
      setImportOpen(false);
      return true;
    }
    if (exportOpen) {
      setExportOpen(false);
      return true;
    }
    return false;
  }, [deleteConfirmId, importOpen, exportOpen, abortActiveFileRead]);

  const hasOpenOverlay = deleteConfirmId !== null || importOpen || exportOpen;

  // Register on shared repo LIFO Escape stack (works with host coordination)
  useEffect(() => {
    if (!hasOpenOverlay) return;
    return registerModalEscapeHandler(() => {
      closeTopOverlay();
    });
  }, [hasOpenOverlay, closeTopOverlay]);

  // Capture-phase Escape listener with IME / repeat / modifier guards (standalone + editable inputs)
  useEffect(() => {
    if (
      !hasOpenOverlay ||
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (
        isImeComposingKeyEvent(event) ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      if (closeTopOverlay()) {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [hasOpenOverlay, closeTopOverlay]);

  // Single role="alert" priority: corruption > local validation error > store action error
  const activeAlertJa = snap.readOnlyCacheCorrupted
    ? snap.activeAlertJa
    : (localErrorJa ?? snap.activeAlertJa);

  const exportContent = useMemo(() => {
    if (!exportOpen) return "";
    switch (exportFormat) {
      case "json":
        return serializeMotionGraphicsPackJson(snap.templates);
      case "svg":
        return selectedTemplate
          ? buildStandaloneSvgFrame(selectedTemplate, aspect, currentTimeSec, showSafeGuides)
          : "";
      case "css":
        return selectedTemplate ? exportCssKeyframes(selectedTemplate) : "";
      case "csv":
        return exportMotionGraphicsCsv(snap.templates, aspect);
      case "markdown":
        return exportMotionGraphicsMarkdown(snap.templates, aspect);
    }
  }, [
    exportOpen,
    exportFormat,
    snap.templates,
    selectedTemplate,
    aspect,
    currentTimeSec,
    showSafeGuides,
  ]);

  const handleCreateCategory = (category: MotionGraphicsCategory) => {
    setLocalErrorJa(null);
    setLocalNoticeJa(null);
    const existingIds = snap.templates.map((t) => t.id);
    const uniqueId = generateUniqueMogrtTemplateId(
      existingIds,
      `mogrt_${category.replace(/-/g, "_")}`,
    );
    const suffixNum = Number(uniqueId.split("_").pop() ?? "1") || 1;
    const base = createTemplateFromCategory(category, suffixNum);
    const nextTpl: MotionGraphicsTemplate = { ...base, id: uniqueId };
    const res = mogrtStoreActions.addTemplate(projectId, nextTpl);
    if (res.ok) {
      setCurrentTimeSec(Math.min(nextTpl.timing.introSec * 0.5, nextTpl.timing.totalDurationSec));
      setLocalNoticeJa(`${formatCategoryLabelJa(category)}を作成しました。`);
    }
  };

  const handleDuplicate = (id: string) => {
    setLocalErrorJa(null);
    setLocalNoticeJa(null);
    const uniqueId = generateUniqueMogrtTemplateId(
      snap.templates.map((t) => t.id),
      "mogrt_copy",
    );
    const res = mogrtStoreActions.duplicateTemplate(projectId, id, uniqueId);
    if (res.ok) {
      setLocalNoticeJa("テンプレートを複製しました。");
    }
  };

  const handleUpdateSelected = (
    updater: (tpl: MotionGraphicsTemplate) => MotionGraphicsTemplate,
  ) => {
    if (!selectedTemplate) return;
    setLocalErrorJa(null);
    mogrtStoreActions.updateTemplate(projectId, selectedTemplate.id, updater);
  };

  const handleConfirmDelete = () => {
    if (!deleteConfirmId) return;
    const res = mogrtStoreActions.deleteTemplate(projectId, deleteConfirmId);
    setDeleteConfirmId(null);
    if (res.ok) {
      setLocalNoticeJa("テンプレートを削除しました。");
    }
  };

  const handleDownloadExport = () => {
    const meta =
      EXPORT_FORMAT_OPTIONS.find((o) => o.id === exportFormat) ?? EXPORT_FORMAT_OPTIONS[0];
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setLocalErrorJa("この環境ではファイルダウンロードを実行できません。");
      return;
    }
    let blobUrl: string | null = null;
    try {
      const blob = new Blob([exportContent], { type: meta.mime });
      blobUrl = URL.createObjectURL(blob);
      activeBlobUrlsRef.current.add(blobUrl);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `motion-graphics.${meta.ext}`;
      if (typeof document.body?.appendChild === "function") {
        document.body.appendChild(link);
      }
      if (typeof link.click === "function") {
        link.click();
      }
      if (typeof link.remove === "function") {
        link.remove();
      }
      setLocalNoticeJa(`${meta.labelJa}を書き出しました。`);
    } catch {
      setLocalErrorJa("書き出しファイルの生成中にエラーが発生しました。");
    } finally {
      if (blobUrl) {
        try {
          if (typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(blobUrl);
          }
        } catch {
          // ignore
        }
        activeBlobUrlsRef.current.delete(blobUrl);
      }
    }
  };

  const handleApplyImportText = (raw: string) => {
    setLocalErrorJa(null);
    setLocalNoticeJa(null);
    const parsed = parseMotionGraphicsPackJson(raw);
    if (!parsed.ok) {
      setLocalErrorJa(parsed.errorJa);
      return;
    }
    const res = mogrtStoreActions.replaceTemplatesFromImport(projectId, parsed.pack.templates);
    if (res.ok) {
      setImportOpen(false);
      setImportText("");
      setLocalNoticeJa(`${parsed.pack.templates.length} 件のテンプレートを読み込みました。`);
    }
  };

  const handleFileImport = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    abortActiveFileRead();
    setLocalErrorJa(null);
    setLocalNoticeJa(null);
    if (!file) return;

    // Pre-read strict size guard (1,048,576 accepted / 1,048,577 rejected BEFORE FileReader.readAsText)
    if (file.size > MAX_MOGRT_PACK_BYTES) {
      setLocalErrorJa(
        `ファイルサイズが上限（${MAX_MOGRT_PACK_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
      );
      return;
    }
    if (file.size === 0) {
      setLocalErrorJa("選択されたファイルが空です。");
      return;
    }
    if (typeof FileReader === "undefined") {
      setLocalErrorJa("この環境ではファイル読み込みに対応していません。");
      return;
    }

    const gen = readGenRef.current;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (!isMountedRef.current || readGenRef.current !== gen) return;
      activeReaderRef.current = null;
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.trim().length === 0) {
        setLocalErrorJa("ファイル内容が空です。");
        return;
      }
      setImportText(text);
      handleApplyImportText(text);
    };
    reader.onerror = () => {
      if (!isMountedRef.current || readGenRef.current !== gen) return;
      activeReaderRef.current = null;
      setLocalErrorJa("ファイルの読み取りに失敗しました。");
    };
    reader.onabort = () => {
      if (readGenRef.current === gen) {
        activeReaderRef.current = null;
      }
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (readGenRef.current === gen) {
        activeReaderRef.current = null;
        setLocalErrorJa("ファイルの読み取りを開始できませんでした。");
      }
    }
  };

  const handleResetCorrupted = () => {
    setLocalErrorJa(null);
    const res = mogrtStoreActions.resetCorruptedProject(projectId);
    if (res.ok) {
      setLocalNoticeJa("この作品を初期状態へ復旧しました。");
    }
  };

  const editDisabled = Boolean(snap.readOnlyCacheCorrupted || selectedTemplate?.locked);
  const previewSlide = (1 - timeEval.easedProgress) * 48;
  const previewTx =
    selectedTemplate?.anchor === "top-right"
      ? previewSlide
      : layout.textAlign === "left"
        ? -previewSlide
        : 0;
  const previewTy = layout.textAlign === "center" ? previewSlide * 0.6 : 0;
  const previewOpacity = clampFinite(timeEval.rawProgress, 0, 1, 1);
  const headlineText = selectedTemplate
    ? selectedTemplate.category === "stat-counter"
      ? evaluateStatCounter(selectedTemplate.counter, timeEval.easedProgress).formatted
      : selectedTemplate.primaryText
    : "";
  const subText = selectedTemplate
    ? selectedTemplate.category === "stat-counter"
      ? `${selectedTemplate.primaryText}${selectedTemplate.secondaryText ? ` / ${selectedTemplate.secondaryText}` : ""}`
      : selectedTemplate.secondaryText
    : "";
  const previewFontSize = clampFinite(selectedTemplate?.fontSizePx ?? 38, 14, 120, 38);
  const previewSubSize = Math.max(14, Math.round(previewFontSize * 0.46));
  const textX =
    layout.textAlign === "center"
      ? layout.boxX + layout.boxW / 2
      : layout.textAlign === "right"
        ? layout.boxX + layout.boxW - 28
        : layout.boxX + 34;
  const textAnchor =
    layout.textAlign === "center" ? "middle" : layout.textAlign === "right" ? "end" : "start";

  const deleteTargetName =
    deleteConfirmId !== null
      ? (snap.templates.find((t) => t.id === deleteConfirmId)?.name ?? "")
      : "";

  return (
    <div
      data-testid="mogrt-studio-panel"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="mogrt-undo-button"
            disabled={!snap.canUndo}
            onClick={() => {
              setLocalErrorJa(null);
              mogrtStoreActions.undo(projectId);
            }}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す {snap.undoCount}</span>
          </button>
          <button
            type="button"
            data-testid="mogrt-redo-button"
            disabled={!snap.canRedo}
            onClick={() => {
              setLocalErrorJa(null);
              mogrtStoreActions.redo(projectId);
            }}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Redo2 className="h-3 w-3" />
            <span>進む {snap.redoCount}</span>
          </button>
          <span className="px-1 text-[10px] text-[var(--text-muted)] tabular-nums">
            {snap.templates.length}/{MAX_MOGRT_TEMPLATES} 件
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="mogrt-export-open-button"
            onClick={() => {
              setImportOpen(false);
              abortActiveFileRead();
              setExportOpen((v) => !v);
            }}
            className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Download className="h-3 w-3" />
            <span>書き出し</span>
          </button>
          <button
            type="button"
            data-testid="mogrt-import-open-button"
            onClick={() => {
              setExportOpen(false);
              setImportOpen((v) => !v);
            }}
            className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-3 w-3" />
            <span>読込</span>
          </button>
        </div>
      </div>

      {/* Single role="alert" banner */}
      {activeAlertJa && (
        <div
          role="alert"
          data-testid="mogrt-alert-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 flex-1 break-words">{activeAlertJa}</span>
          {snap.readOnlyCacheCorrupted ? (
            <button
              type="button"
              data-testid="mogrt-reset-corrupted-button"
              onClick={handleResetCorrupted}
              className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>初期状態に戻す</span>
            </button>
          ) : (
            <button
              type="button"
              aria-label="エラーを閉じる"
              onClick={() => {
                setLocalErrorJa(null);
                clearMogrtActionError(projectId);
              }}
              className="inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {!activeAlertJa && localNoticeJa && (
        <div
          data-testid="mogrt-notice-banner"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--toast-success-bg)] px-2.5 py-1 text-[10px] text-[var(--status-ok)]"
        >
          <span className="min-w-0 flex-1 truncate">{localNoticeJa}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setLocalNoticeJa(null)}
            className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* 6 Category Quick-Create Bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-2 py-1.5">
        <span className="mr-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          新規作成:
        </span>
        {MOGRT_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            data-testid={`mogrt-create-${cat.id}`}
            disabled={snap.readOnlyCacheCorrupted}
            onClick={() => handleCreateCategory(cat.id)}
            className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)] ${DISABLED_BTN_CLS}`}
          >
            <Plus className="h-3 w-3" />
            <span>{cat.labelJa}</span>
          </button>
        ))}
      </div>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 flex-col divide-y divide-[var(--border-default)] overflow-y-auto lg:flex-row lg:divide-x lg:divide-y-0 lg:overflow-hidden">
        {/* Left: Template List */}
        <section
          aria-label="テンプレート一覧"
          className="flex min-h-0 shrink-0 flex-col bg-[var(--bg-panel)] lg:w-[36%] lg:overflow-y-auto"
        >
          <div className="flex flex-col gap-1 p-2">
            {snap.templates.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                テンプレートがありません。上のボタンから作成してください。
              </p>
            ) : (
              snap.templates.map((tpl, idx) => {
                const isSelected = selectedTemplate?.id === tpl.id;
                const ev = evaluateResponsiveTime(tpl.timing, 0);
                return (
                  <div
                    key={tpl.id}
                    data-testid={`mogrt-item-${idx}`}
                    className={`flex flex-col gap-1 rounded-[2px] border p-2 transition-colors ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectMogrtTemplate(projectId, tpl.id)}
                      className="flex min-w-0 flex-col items-start gap-0.5 text-left"
                    >
                      <div className="flex w-full min-w-0 items-center justify-between gap-1">
                        <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                          {tpl.name}
                        </span>
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
                          {formatCategoryLabelJa(tpl.category)}
                        </span>
                      </div>
                      <span className="w-full truncate text-[10px] text-[var(--text-secondary)]">
                        {tpl.primaryText}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                        尺 {ev.totalDurationSec.toFixed(1)}秒 / 導入{" "}
                        {ev.effectiveIntroSec.toFixed(2)}秒 / 退場 {ev.effectiveOutroSec.toFixed(2)}
                        秒
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <button
                        type="button"
                        aria-label="上へ移動"
                        disabled={snap.readOnlyCacheCorrupted || idx === 0}
                        onClick={() => mogrtStoreActions.moveTemplate(projectId, tpl.id, "up")}
                        className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="下へ移動"
                        disabled={snap.readOnlyCacheCorrupted || idx === snap.templates.length - 1}
                        onClick={() => mogrtStoreActions.moveTemplate(projectId, tpl.id, "down")}
                        className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="複製"
                        disabled={snap.readOnlyCacheCorrupted}
                        onClick={() => handleDuplicate(tpl.id)}
                        className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={tpl.locked ? "ロック解除" : "ロック"}
                        data-testid={`mogrt-lock-${idx}`}
                        disabled={snap.readOnlyCacheCorrupted}
                        onClick={() => mogrtStoreActions.toggleLock(projectId, tpl.id)}
                        className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                          tpl.locked
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                        } ${DISABLED_BTN_CLS}`}
                      >
                        {tpl.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                        <span>{tpl.locked ? "保護中" : "保護"}</span>
                      </button>
                      <button
                        type="button"
                        aria-label="削除"
                        data-testid={`mogrt-delete-${idx}`}
                        disabled={snap.readOnlyCacheCorrupted || tpl.locked}
                        onClick={() => setDeleteConfirmId(tpl.id)}
                        className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLS}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Preview Canvas + Inspector */}
        <section
          aria-label="プレビューと詳細調整"
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2 lg:overflow-y-auto"
        >
          {/* Aspect Ratio + Safe Margin Controls */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {MOGRT_ASPECT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`mogrt-aspect-${opt.id.replace(":", "x")}`}
                  onClick={() => setAspect(opt.id)}
                  className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
                    aspect === opt.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.labelJa}
                </button>
              ))}
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={showSafeGuides}
                onChange={(e) => setShowSafeGuides(e.target.checked)}
              />
              <span>安全枠を表示</span>
            </label>
          </div>

          {/* Live SVG Preview Canvas (CSS variables only) */}
          <div className="flex w-full items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2">
            <svg
              data-testid="mogrt-preview-svg"
              role="img"
              aria-label="モーショングラフィックス プレビュー"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              className="max-h-[210px] w-full max-w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
            >
              {showSafeGuides && (
                <rect
                  x={layout.safeX}
                  y={layout.safeY}
                  width={layout.safeW}
                  height={layout.safeH}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeDasharray="14 10"
                  strokeWidth={3}
                />
              )}
              {selectedTemplate && (
                <g opacity={previewOpacity} transform={`translate(${previewTx}, ${previewTy})`}>
                  <rect
                    x={layout.boxX}
                    y={layout.boxY}
                    width={layout.boxW}
                    height={layout.boxH}
                    rx={12}
                    fill={resolveColorCssVar(selectedTemplate.colors.bgRole)}
                    stroke={resolveColorCssVar(selectedTemplate.colors.accentRole)}
                    strokeWidth={4}
                  />
                  <rect
                    x={layout.boxX}
                    y={layout.boxY}
                    width={14}
                    height={layout.boxH}
                    rx={4}
                    fill={resolveColorCssVar(selectedTemplate.colors.accentRole)}
                  />
                  <text
                    x={textX}
                    y={layout.boxY + layout.boxH * 0.48}
                    textAnchor={textAnchor}
                    fontSize={previewFontSize}
                    fontWeight={700}
                    fill={resolveTextCssVar(selectedTemplate.colors.textRole)}
                  >
                    {selectedTemplate.category === "kinetic-type"
                      ? evaluateKineticTokens(selectedTemplate, timeEval).map((tk) => (
                          <tspan key={`${tk.index}-${tk.token}`} fillOpacity={tk.progress}>
                            {tk.token}
                            {selectedTemplate.kineticUnit === "word" ? " " : ""}
                          </tspan>
                        ))
                      : headlineText}
                  </text>
                  <text
                    x={textX}
                    y={layout.boxY + layout.boxH * 0.78}
                    textAnchor={textAnchor}
                    fontSize={previewSubSize}
                    fill={resolveTextCssVar(selectedTemplate.colors.textRole)}
                    fillOpacity={0.86}
                  >
                    {subText}
                  </text>
                </g>
              )}
            </svg>
          </div>

          {/* Playback & Scrub Bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5">
            <button
              type="button"
              data-testid="mogrt-play-toggle"
              disabled={!selectedTemplate}
              onClick={() => setIsPlaying((p) => !p)}
              className={`inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
            >
              {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>{isPlaying ? "停止" : "再生"}</span>
            </button>
            <input
              type="range"
              aria-label="再生位置"
              data-testid="mogrt-time-scrubber"
              className="st-range min-w-[100px] flex-1"
              min={0}
              max={timeEval.totalDurationSec}
              step={0.05}
              value={Math.min(currentTimeSec, timeEval.totalDurationSec)}
              onChange={(e) => setCurrentTimeSec(Number(e.target.value))}
            />
            <span className="shrink-0 font-timecode text-[10px] text-[var(--text-secondary)]">
              {timeEval.timeSec.toFixed(2)}s / {timeEval.totalDurationSec.toFixed(2)}s
            </span>
            <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
              {timeEval.phase === "intro" ? "導入" : timeEval.phase === "outro" ? "退場" : "保持"}
            </span>
          </div>

          {/* Responsive Design - Time Summary */}
          <div className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)] tabular-nums">
            <span>実導入: {timeEval.effectiveIntroSec.toFixed(2)}秒</span>
            <span>保持: {timeEval.holdSec.toFixed(2)}秒</span>
            <span>実退場: {timeEval.effectiveOutroSec.toFixed(2)}秒</span>
            {timeEval.scale < 1 && (
              <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 text-[var(--tone-amber-fg)]">
                短尺縮小 {(timeEval.scale * 100).toFixed(0)}%
              </span>
            )}
          </div>

          {/* Template Editor Fields */}
          {selectedTemplate && (
            <div className="grid grid-cols-1 gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:grid-cols-2">
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>テンプレート名</span>
                <input
                  type="text"
                  data-testid="mogrt-name-input"
                  disabled={editDisabled}
                  value={nameDraft}
                  onChange={(e) => {
                    const nextVal = e.target.value.slice(0, 60);
                    setNameDraft(nextVal);
                    if (nextVal.trim().length > 0) {
                      handleUpdateSelected((t) => ({ ...t, name: nextVal }));
                    }
                  }}
                  onBlur={() => {
                    if (nameDraft.trim().length === 0 && selectedTemplate) {
                      setNameDraft(selectedTemplate.name);
                    }
                  }}
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>基準位置</span>
                <select
                  disabled={editDisabled}
                  value={selectedTemplate.anchor}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      anchor: e.target.value as MotionGraphicsAnchor,
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--select-border)] px-2 text-[11px]"
                >
                  {MOGRT_ANCHOR_OPTIONS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.labelJa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)] sm:col-span-2">
                <span>主文言</span>
                <input
                  type="text"
                  data-testid="mogrt-primary-text-input"
                  disabled={editDisabled}
                  value={primaryTextDraft}
                  onChange={(e) => {
                    const nextVal = e.target.value.slice(0, 120);
                    setPrimaryTextDraft(nextVal);
                    if (nextVal.trim().length > 0) {
                      handleUpdateSelected((t) => ({ ...t, primaryText: nextVal }));
                    }
                  }}
                  onBlur={() => {
                    if (primaryTextDraft.trim().length === 0 && selectedTemplate) {
                      setPrimaryTextDraft(selectedTemplate.primaryText);
                    }
                  }}
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)] sm:col-span-2">
                <span>副文言</span>
                <input
                  type="text"
                  disabled={editDisabled}
                  value={selectedTemplate.secondaryText}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      secondaryText: e.target.value.slice(0, 120),
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>全体尺（秒）</span>
                <input
                  type="number"
                  data-testid="mogrt-total-duration-input"
                  disabled={editDisabled}
                  min={0.2}
                  max={120}
                  step={0.1}
                  value={selectedTemplate.timing.totalDurationSec}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      timing: {
                        ...t.timing,
                        totalDurationSec: clampFinite(Number(e.target.value), 0.2, 120, 4),
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>イージング</span>
                <select
                  disabled={editDisabled}
                  value={selectedTemplate.timing.easing}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      timing: {
                        ...t.timing,
                        easing: e.target.value as MotionGraphicsEasingId,
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--select-border)] px-2 text-[11px]"
                >
                  {MOGRT_EASING_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.labelJa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>導入保護（秒）</span>
                <input
                  type="number"
                  data-testid="mogrt-intro-sec-input"
                  disabled={editDisabled}
                  min={0}
                  max={60}
                  step={0.1}
                  value={selectedTemplate.timing.introSec}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      timing: {
                        ...t.timing,
                        introSec: clampFinite(Number(e.target.value), 0, 60, 0.6),
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>退場保護（秒）</span>
                <input
                  type="number"
                  data-testid="mogrt-outro-sec-input"
                  disabled={editDisabled}
                  min={0}
                  max={60}
                  step={0.1}
                  value={selectedTemplate.timing.outroSec}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      timing: {
                        ...t.timing,
                        outroSec: clampFinite(Number(e.target.value), 0, 60, 0.5),
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>背景配色</span>
                <select
                  disabled={editDisabled}
                  value={selectedTemplate.colors.bgRole}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      colors: {
                        ...t.colors,
                        bgRole: e.target.value as MotionGraphicsColorRole,
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--select-border)] px-2 text-[11px]"
                >
                  {MOGRT_COLOR_ROLE_OPTIONS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.labelJa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>強調配色</span>
                <select
                  disabled={editDisabled}
                  value={selectedTemplate.colors.accentRole}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      colors: {
                        ...t.colors,
                        accentRole: e.target.value as MotionGraphicsColorRole,
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--select-border)] px-2 text-[11px]"
                >
                  {MOGRT_COLOR_ROLE_OPTIONS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.labelJa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>文字配色</span>
                <select
                  disabled={editDisabled}
                  value={selectedTemplate.colors.textRole}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      colors: {
                        ...t.colors,
                        textRole: e.target.value as MotionGraphicsTextColorRole,
                      },
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--select-border)] px-2 text-[11px]"
                >
                  {MOGRT_TEXT_ROLE_OPTIONS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.labelJa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>文字サイズ（px）</span>
                <input
                  type="number"
                  disabled={editDisabled}
                  min={14}
                  max={120}
                  value={selectedTemplate.fontSizePx}
                  onChange={(e) =>
                    handleUpdateSelected((t) => ({
                      ...t,
                      fontSizePx: clampFinite(Number(e.target.value), 14, 120, 38),
                    }))
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                />
              </label>

              {selectedTemplate.category === "kinetic-type" && (
                <>
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>分割単位</span>
                    <select
                      disabled={editDisabled}
                      value={selectedTemplate.kineticUnit}
                      onChange={(e) =>
                        handleUpdateSelected((t) => ({
                          ...t,
                          kineticUnit: e.target.value as MotionGraphicsKineticUnit,
                        }))
                      }
                      className="h-[26px] rounded-[2px] border border-[var(--select-border)] px-2 text-[11px]"
                    >
                      <option value="word">語単位</option>
                      <option value="char">文字単位</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>時間差（秒）</span>
                    <input
                      type="number"
                      disabled={editDisabled}
                      min={0}
                      max={5}
                      step={0.02}
                      value={selectedTemplate.staggerSec}
                      onChange={(e) =>
                        handleUpdateSelected((t) => ({
                          ...t,
                          staggerSec: clampFinite(Number(e.target.value), 0, 5, 0.08),
                        }))
                      }
                      className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                    />
                  </label>
                </>
              )}

              {selectedTemplate.category === "stat-counter" && (
                <>
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>開始数値</span>
                    <input
                      type="number"
                      disabled={editDisabled}
                      value={selectedTemplate.counter.startValue}
                      onChange={(e) =>
                        handleUpdateSelected((t) => ({
                          ...t,
                          counter: {
                            ...t.counter,
                            startValue: clampFinite(Number(e.target.value), -1e12, 1e12, 0),
                          },
                        }))
                      }
                      className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>終了数値</span>
                    <input
                      type="number"
                      disabled={editDisabled}
                      value={selectedTemplate.counter.endValue}
                      onChange={(e) =>
                        handleUpdateSelected((t) => ({
                          ...t,
                          counter: {
                            ...t.counter,
                            endValue: clampFinite(Number(e.target.value), -1e12, 1e12, 0),
                          },
                        }))
                      }
                      className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>小数桁</span>
                    <input
                      type="number"
                      disabled={editDisabled}
                      min={0}
                      max={4}
                      value={selectedTemplate.counter.decimals}
                      onChange={(e) =>
                        handleUpdateSelected((t) => ({
                          ...t,
                          counter: {
                            ...t.counter,
                            decimals: Math.round(clampFinite(Number(e.target.value), 0, 4, 0)),
                          },
                        }))
                      }
                      className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 self-end pb-1 text-[10px] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      disabled={editDisabled}
                      checked={selectedTemplate.counter.useGrouping}
                      onChange={(e) =>
                        handleUpdateSelected((t) => ({
                          ...t,
                          counter: { ...t.counter, useGrouping: e.target.checked },
                        }))
                      }
                    />
                    <span>カンマ区切り</span>
                  </label>
                </>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Export Drawer */}
      {exportOpen && (
        <div
          data-testid="mogrt-export-drawer"
          className="flex shrink-0 flex-col gap-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              {EXPORT_FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`mogrt-export-fmt-${opt.id}`}
                  onClick={() => setExportFormat(opt.id)}
                  className={`h-[22px] rounded-[2px] border px-2 text-[10px] ${
                    exportFormat === opt.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  {opt.labelJa}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="mogrt-export-download-button"
                onClick={handleDownloadExport}
                className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)]"
              >
                <Download className="h-3 w-3" />
                <span>保存</span>
              </button>
              <button
                type="button"
                aria-label="書き出しパネルを閉じる"
                onClick={() => setExportOpen(false)}
                className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] text-[var(--text-secondary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
          <textarea
            readOnly
            aria-label="書き出し内容プレビュー"
            value={exportContent}
            className="h-[88px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
          />
        </div>
      )}

      {/* Import Drawer */}
      {importOpen && (
        <div
          data-testid="mogrt-import-drawer"
          className="flex shrink-0 flex-col gap-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)]">
              <Upload className="h-3 w-3" />
              <span>JSON ファイルを選択</span>
              <input
                type="file"
                data-testid="mogrt-import-file-input"
                accept=".json,application/json"
                onChange={handleFileImport}
                className="sr-only"
              />
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="mogrt-import-apply-button"
                onClick={() => handleApplyImportText(importText)}
                className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)]"
              >
                反映する
              </button>
              <button
                type="button"
                aria-label="読込パネルを閉じる"
                onClick={() => {
                  abortActiveFileRead();
                  setImportOpen(false);
                }}
                className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] text-[var(--text-secondary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
          <textarea
            aria-label="JSON テキスト貼り付け"
            data-testid="mogrt-import-textarea"
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="共有用 JSON パックの内容を貼り付けてください"
            className="h-[80px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)]"
          />
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmId !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="テンプレート削除の確認"
          data-testid="mogrt-delete-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-[320px] flex-col gap-3 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 shadow-xl">
            <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
              テンプレートを削除しますか？
            </h3>
            <p className="text-[11px] text-[var(--text-secondary)]">
              「{deleteTargetName}」を削除します。やり直し（戻す）ボタンで復元できます。
            </p>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                data-testid="mogrt-delete-cancel-button"
                onClick={() => setDeleteConfirmId(null)}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="mogrt-delete-confirm-button"
                onClick={handleConfirmDelete}
                className="h-[26px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 text-[11px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                削除する
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
