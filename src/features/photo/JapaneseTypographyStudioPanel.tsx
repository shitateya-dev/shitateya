import {
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  createDefaultTypographyConfig,
  exportTypographyCsv,
  exportTypographyHtmlRuby,
  exportTypographyMarkdown,
  exportTypographyPackJson,
  exportTypographySvg,
  importTypographyPackJson,
  type JapaneseTypographyConfig,
  JTYPO_MAX_IMPORT_BYTES,
  JTYPO_PRESETS,
  type KinsokuMode,
  layoutJapaneseTypography,
  type RubyMode,
  TYPOGRAPHY_NUMERIC_BOUNDS,
  type TypographyNumericField,
  type TypographyPresetId,
  type TypographyWritingMode,
  validateStrictTypographyText,
  validateTypographyNumericField,
} from "./japaneseTypographyEngine";
import { japaneseTypographyActions, useJapaneseTypographyProject } from "./japaneseTypographyStore";

export interface JapaneseTypographyStudioPanelProps {
  projectId?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const textEncoder = new TextEncoder();

type ConfirmActionKind =
  | { readonly kind: "reset" }
  | { readonly kind: "clear_quarantine" }
  | { readonly kind: "import_json"; readonly rawJson: string; readonly sourceLabel: string };

type NumericDrafts = Partial<Record<TypographyNumericField, string>>;
type NumericErrors = Partial<Record<TypographyNumericField, string>>;

const NUMERIC_FIELDS: readonly {
  readonly key: TypographyNumericField;
  readonly testPrefix: string;
  readonly step: number;
  readonly unit: string;
}[] = [
  { key: "rubySizeRatioPct", testPrefix: "jtypo-ruby-ratio", step: 1, unit: "%" },
  { key: "rubyOffsetPx", testPrefix: "jtypo-ruby-offset", step: 1, unit: "px" },
  { key: "yakumonoTightenPct", testPrefix: "jtypo-yakumono", step: 5, unit: "%" },
  { key: "trackingEm", testPrefix: "jtypo-tracking", step: 0.02, unit: "em" },
  { key: "lineHeightRatio", testPrefix: "jtypo-line-height", step: 0.05, unit: "×" },
  { key: "maxCharsPerLine", testPrefix: "jtypo-max-chars", step: 1, unit: "字" },
  { key: "fontSizePx", testPrefix: "jtypo-font-size", step: 1, unit: "px" },
];

export function JapaneseTypographyStudioPanel({
  projectId,
  disabled = false,
  defaultOpen = false,
}: JapaneseTypographyStudioPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const textInputId = `${uid}-text`;
  const labelInputId = `${uid}-label`;
  const fileInputId = `${uid}-file`;
  const confirmTitleId = `${uid}-confirm-title`;

  const snapshot = useJapaneseTypographyProject(projectId);
  const config = snapshot.config;

  const [open, setOpen] = useState(defaultOpen);
  const [textDraft, setTextDraft] = useState(config.text);
  const [labelDraft, setLabelDraft] = useState(config.label);
  const [numericDrafts, setNumericDrafts] = useState<NumericDrafts>({});
  const [numericErrors, setNumericErrors] = useState<NumericErrors>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmActionKind | null>(null);

  const prevProjectIdRef = useRef(snapshot.projectId);
  const confirmTokensRef = useRef<WeakSet<object>>(new WeakSet());
  const readerRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedRef = useRef(false);
  const pendingUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const active = readerRef.current;
    if (active) {
      selfAbortedRef.current = true;
      readerRef.current = null;
      try {
        active.abort();
      } catch {
        // Ignore abort error on inactive reader
      } finally {
        selfAbortedRef.current = false;
      }
    }
  }, []);

  const cleanupResources = useCallback(() => {
    abortActiveReader();
    for (const timer of pendingTimersRef.current) {
      clearTimeout(timer);
    }
    pendingTimersRef.current.clear();
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const url of pendingUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures on teardown
        }
      }
    }
    pendingUrlsRef.current.clear();
  }, [abortActiveReader]);

  // Sync drafts when project changes or config updates from store (Undo/Redo/Preset/Import)
  useEffect(() => {
    if (prevProjectIdRef.current !== snapshot.projectId) {
      prevProjectIdRef.current = snapshot.projectId;
      abortActiveReader();
      setConfirmState(null);
      setLocalError(null);
      setFeedback(null);
      setNumericDrafts({});
      setNumericErrors({});
    }
    setTextDraft(config.text);
    setLabelDraft(config.label);
  }, [snapshot.projectId, config.text, config.label, abortActiveReader]);

  // Collapse or parent disabled closes modal and cancels pending FileReader
  useEffect(() => {
    if (!open || disabled) {
      abortActiveReader();
      setConfirmState(null);
    }
  }, [open, disabled, abortActiveReader]);

  // Unmount cleanup
  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  // LIFO Escape handler ONLY while confirm modal is visible (and studio open & enabled)
  useEffect(() => {
    if (!open || disabled || !confirmState) return;
    return registerModalEscapeHandler(() => {
      setConfirmState(null);
    });
  }, [open, disabled, confirmState]);

  const effectiveConfig: JapaneseTypographyConfig = useMemo(
    () => ({
      ...config,
      text: textDraft,
      label: labelDraft,
    }),
    [config, textDraft, labelDraft],
  );

  const layout = useMemo(() => layoutJapaneseTypography(effectiveConfig), [effectiveConfig]);

  const showTransientFeedback = useCallback((msg: string) => {
    setFeedback(msg);
    const timer = setTimeout(() => {
      pendingTimersRef.current.delete(timer);
      setFeedback((cur) => (cur === msg ? null : cur));
    }, 4000);
    pendingTimersRef.current.add(timer);
  }, []);

  const guardButtonKeyDown = useCallback((e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "Enter" && e.key !== " ") {
      // Allow global shortcuts (e.g. Ctrl+S, Alt+1, Cmd+S) to pass through unimpeded
      return;
    }
    if (isImeComposingKeyEvent(e) || e.repeat || e.altKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
    }
  }, []);

  const guardEditableKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (isImeComposingKeyEvent(e)) {
        e.stopPropagation();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace" || e.key === "Escape" || e.key === "Enter") {
        e.stopPropagation();
      }
    },
    [],
  );

  const applyConfigUpdate = useCallback(
    (next: JapaneseTypographyConfig) => {
      const res = japaneseTypographyActions.updateConfig(snapshot.projectId, next);
      if (!res.ok) {
        setLocalError(res.error);
        setFeedback(null);
        return false;
      }
      setLocalError(null);
      return true;
    },
    [snapshot.projectId],
  );

  const handleTextChange = (raw: string) => {
    setTextDraft(raw);
    const res = validateStrictTypographyText(raw, "本文", 0, 4_000, true);
    if (!res.ok) {
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    // Keep empty text safe in draft & store without corrupting state
    applyConfigUpdate({ ...config, text: res.value, presetId: null });
  };

  const handleLabelChange = (raw: string) => {
    setLabelDraft(raw);
    const res = validateStrictTypographyText(raw, "ラベル", 0, 80, false);
    if (!res.ok) {
      setLocalError(res.error);
      return;
    }
    setLocalError(null);
    applyConfigUpdate({ ...config, label: res.value });
  };

  const handleNumericChange = (field: TypographyNumericField, raw: string) => {
    setNumericDrafts((prev) => ({ ...prev, [field]: raw }));
    const res = validateTypographyNumericField(field, raw);
    if (!res.ok) {
      setNumericErrors((prev) => ({ ...prev, [field]: res.error }));
      setLocalError(res.error);
      return;
    }
    setNumericErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
    setLocalError(null);
    const ok = applyConfigUpdate({
      ...config,
      [field]: res.value,
      presetId: null,
    } as JapaneseTypographyConfig);
    if (ok) {
      setNumericDrafts((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handlePresetApply = (presetId: TypographyPresetId) => {
    if (disabled || snapshot.quarantined) return;
    const res = japaneseTypographyActions.applyPreset(snapshot.projectId, presetId);
    if (!res.ok) {
      setLocalError(res.error);
      return;
    }
    setNumericDrafts({});
    setNumericErrors({});
    setLocalError(null);
    const found = JTYPO_PRESETS.find((p) => p.id === presetId);
    showTransientFeedback(`「${found?.shortLabel ?? presetId}」プリセットを適用しました。`);
  };

  const handleToggleWritingMode = (mode: TypographyWritingMode) => {
    if (disabled || snapshot.quarantined || config.writingMode === mode) return;
    applyConfigUpdate({ ...config, writingMode: mode, presetId: null });
  };

  const handleRubyMode = (mode: RubyMode) => {
    if (disabled || snapshot.quarantined || config.rubyMode === mode) return;
    applyConfigUpdate({ ...config, rubyMode: mode, presetId: null });
  };

  const handleKinsokuMode = (mode: KinsokuMode) => {
    if (disabled || snapshot.quarantined || config.kinsokuMode === mode) return;
    applyConfigUpdate({ ...config, kinsokuMode: mode, presetId: null });
  };

  const triggerDownload = useCallback(
    (content: string, filename: string, mimeType: string, label: string) => {
      if (disabled) return;
      if (
        typeof document === "undefined" ||
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof URL.revokeObjectURL !== "function"
      ) {
        setFeedback(null);
        setLocalError("この環境ではファイルの書き出しに対応していません。");
        return;
      }

      let objectUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        const createdUrl = URL.createObjectURL(blob);
        // 3-point blob: URL validation (string, startsWith("blob:"), non-empty body with no whitespace / URL protocol)
        let validBlobUrl = false;
        if (
          typeof createdUrl === "string" &&
          createdUrl.startsWith("blob:") &&
          createdUrl.length > "blob:".length &&
          !/\s/.test(createdUrl)
        ) {
          try {
            validBlobUrl = new URL(createdUrl).protocol === "blob:";
          } catch {
            validBlobUrl = false;
          }
        }
        if (!validBlobUrl) {
          if (typeof createdUrl === "string" && createdUrl.length > 0) {
            try {
              URL.revokeObjectURL(createdUrl);
            } catch {
              // Ignore revoke failure on invalid URL
            }
          }
          throw new Error("invalid_blob_url");
        }
        objectUrl = createdUrl;
        pendingUrlsRef.current.add(objectUrl);
        anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = filename;
        if (anchor.style) {
          anchor.style.display = "none";
        }
        document.body.appendChild(anchor);
        anchor.click();
        setLocalError(null);
        showTransientFeedback(`${label} の書き出しを開始しました。`);
      } catch {
        setFeedback(null);
        setLocalError(`${label} の書き出しに失敗しました。`);
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore cleanup failure
          }
        }
        if (objectUrl) {
          pendingUrlsRef.current.delete(objectUrl);
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore revoke failure
          }
        }
      }
    },
    [disabled, showTransientFeedback],
  );

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (!file || disabled) return;

    // Abort any in-flight reader before rejecting 0B / oversized files so late onload cannot win
    abortActiveReader();

    if (file.size === 0) {
      setFeedback(null);
      setLocalError("空のファイルは読み込めません。");
      return;
    }
    if (file.size > JTYPO_MAX_IMPORT_BYTES) {
      setFeedback(null);
      setLocalError(
        `ファイルサイズが上限（${JTYPO_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
      );
      return;
    }
    if (typeof FileReader === "undefined") {
      setFeedback(null);
      setLocalError("この環境ではファイル読込に対応していません。");
      return;
    }

    const myGen = readerGenRef.current;
    const reader = new FileReader();
    readerRef.current = reader;

    reader.onload = () => {
      if (myGen !== readerGenRef.current) return;
      readerRef.current = null;
      const result = reader.result;
      if (typeof result !== "string") {
        setFeedback(null);
        setLocalError("ファイル内容を文字列として読み取れませんでした。");
        return;
      }
      const strippedBom = result.startsWith("\uFEFF") ? result.slice(1) : result;
      if (strippedBom.trim().length === 0) {
        setFeedback(null);
        setLocalError("ファイル内容が空または空白のみのため読み込めません。");
        return;
      }
      const decodedBytes = textEncoder.encode(strippedBom).byteLength;
      if (decodedBytes > JTYPO_MAX_IMPORT_BYTES) {
        setFeedback(null);
        setLocalError(
          `復号後のデータサイズが上限（${JTYPO_MAX_IMPORT_BYTES.toLocaleString("ja-JP")} B）を超えています。`,
        );
        return;
      }
      const checkRes = importTypographyPackJson(strippedBom);
      if (!checkRes.ok) {
        setFeedback(null);
        setLocalError(checkRes.error);
        return;
      }
      setLocalError(null);
      setConfirmState({
        kind: "import_json",
        rawJson: strippedBom,
        sourceLabel: file.name || "選択したファイル",
      });
    };

    reader.onerror = () => {
      if (myGen !== readerGenRef.current) return;
      readerRef.current = null;
      setFeedback(null);
      setLocalError("ファイルの読み込み中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (myGen !== readerGenRef.current) return;
      readerRef.current = null;
      if (selfAbortedRef.current) return;
      setFeedback(null);
      setLocalError("ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (myGen === readerGenRef.current) {
        readerRef.current = null;
        setFeedback(null);
        setLocalError("ファイル読込の開始に失敗しました。");
      }
    }
  };

  const handleConfirmExecute = () => {
    if (!confirmState || disabled) return;
    if (confirmTokensRef.current.has(confirmState)) return;
    confirmTokensRef.current.add(confirmState);

    const action = confirmState;
    setConfirmState(null);

    if (action.kind === "reset") {
      const res = japaneseTypographyActions.resetProject(snapshot.projectId);
      if (!res.ok) {
        setLocalError(res.error);
        return;
      }
      setNumericDrafts({});
      setNumericErrors({});
      setLocalError(null);
      showTransientFeedback("日本語組版の設定を初期化しました。");
      return;
    }

    if (action.kind === "clear_quarantine") {
      const res = japaneseTypographyActions.clearProjectQuarantine(snapshot.projectId);
      if (!res.ok) {
        setLocalError(res.error);
        return;
      }
      setNumericDrafts({});
      setNumericErrors({});
      setLocalError(null);
      showTransientFeedback("作品の隔離状態を解除しました。");
      return;
    }

    if (action.kind === "import_json") {
      const res = japaneseTypographyActions.importPackJson(snapshot.projectId, action.rawJson);
      if (!res.ok) {
        setLocalError(res.error);
        return;
      }
      setNumericDrafts({});
      setNumericErrors({});
      setLocalError(null);
      showTransientFeedback(`「${action.sourceLabel}」を読み込みました。`);
    }
  };

  const alertMessage = localError ?? snapshot.lastError;
  const controlsDisabled = disabled || snapshot.quarantined || snapshot.storageCorrupted;
  const isVertical = config.writingMode === "vertical-rl";
  const safeCfgForPreview = effectiveConfig;
  const defaultPreviewFg = "var(--canvas-hud-fg)";
  const defaultPreviewAccent = "var(--accent-focus)";
  const previewFontSize = Math.max(
    14,
    Math.min(48, Number.isFinite(safeCfgForPreview.fontSizePx) ? safeCfgForPreview.fontSizePx : 28),
  );
  const previewRubySize = Math.max(
    10,
    Math.round(previewFontSize * (safeCfgForPreview.rubySizeRatioPct / 100)),
  );
  const vw = Math.max(180, layout.viewBox.width);
  const vh = Math.max(140, layout.viewBox.height);

  return (
    <div
      data-testid="jtypo-studio-root"
      className="min-w-0 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)]"
    >
      <button
        type="button"
        data-testid="jtypo-studio-toggle-btn"
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={disabled}
        onKeyDown={guardButtonKeyDown}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex w-full min-w-0 items-center justify-between gap-1.5 bg-[var(--bg-surface)] px-2.5 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="break-words">日本語縦書き・ルビ組版</span>
        </span>
        <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] font-normal text-[var(--text-secondary)]">
          {config.writingMode === "vertical-rl" ? "縦組" : "横組"}
        </span>
      </button>

      {open && (
        <div
          id={bodyId}
          data-testid="jtypo-studio-body"
          className="min-w-0 space-y-2.5 px-2.5 py-2 text-[11px] text-[var(--text-primary)]"
        >
          {/* Single studio-scoped alert region */}
          {alertMessage && (
            <div
              role="alert"
              data-testid="jtypo-error-alert"
              className="break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {alertMessage}
            </div>
          )}

          {feedback && (
            <div
              role="status"
              data-testid="jtypo-feedback"
              className="break-words rounded-[2px] border border-[var(--status-ok)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--status-ok)]"
            >
              {feedback}
            </div>
          )}

          {snapshot.quarantined && (
            <div
              data-testid="jtypo-quarantine-banner"
              className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
            >
              <div className="flex items-start gap-1">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-words">
                  この作品の保存データは破損のため隔離中です。
                  {snapshot.quarantineReason ? `（${snapshot.quarantineReason}）` : ""}
                </span>
              </div>
              <button
                type="button"
                data-testid="jtypo-clear-quarantine-btn"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() => setConfirmState({ kind: "clear_quarantine" })}
                className={`rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                隔離を解除
              </button>
            </div>
          )}

          {/* Header actions: Undo / Redo / Guide / Reset */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="jtypo-undo-btn"
              disabled={controlsDisabled || snapshot.undoCount === 0}
              aria-label="組版を元に戻す"
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                const res = japaneseTypographyActions.undo(snapshot.projectId);
                if (!res.ok) setLocalError(res.error);
              }}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              戻す
            </button>
            <button
              type="button"
              data-testid="jtypo-redo-btn"
              disabled={controlsDisabled || snapshot.redoCount === 0}
              aria-label="組版をやり直す"
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                const res = japaneseTypographyActions.redo(snapshot.projectId);
                if (!res.ok) setLocalError(res.error);
              }}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              進む
            </button>
            <button
              type="button"
              data-testid="jtypo-guide-toggle-btn"
              aria-pressed={config.showGuides}
              disabled={controlsDisabled}
              onKeyDown={guardButtonKeyDown}
              onClick={() => applyConfigUpdate({ ...config, showGuides: !config.showGuides })}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                config.showGuides
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              {config.showGuides ? (
                <Eye className="h-3 w-3 shrink-0" />
              ) : (
                <EyeOff className="h-3 w-3 shrink-0" />
              )}
              ガイド
            </button>
            <button
              type="button"
              data-testid="jtypo-reset-btn"
              disabled={controlsDisabled}
              onKeyDown={guardButtonKeyDown}
              onClick={() => setConfirmState({ kind: "reset" })}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <RotateCcw className="h-3 w-3 shrink-0" />
              組版を初期化
            </button>
          </div>

          {/* 6 Presets */}
          <div className="min-w-0 space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              代表日本語組版プリセット（6種）
            </div>
            <div className="grid grid-cols-2 gap-1">
              {JTYPO_PRESETS.map((preset) => {
                const active = config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`jtypo-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={controlsDisabled}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => handlePresetApply(preset.id)}
                    className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-left text-[10px] ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {preset.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Realtime SVG Preview */}
          <div className="min-w-0 space-y-1">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="font-semibold">組版プレビュー</span>
              <span className="tabular-nums">
                {config.writingMode === "vertical-rl" ? "縦書き右→左" : "横書き左→右"}
              </span>
            </div>
            <div className="min-w-0 overflow-x-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)] p-1.5">
              {textDraft.length === 0 ? (
                <div
                  data-testid="jtypo-empty-preview-hint"
                  className="break-words px-2 py-6 text-center text-[10px] text-[var(--canvas-hud-muted)]"
                >
                  本文が空です。下の入力欄へテキストやルビ記法（例：｜漢字《かんじ》）を入力するとプレビューを表示します。
                </div>
              ) : (
                <svg
                  data-testid="jtypo-svg-preview"
                  viewBox={`0 0 ${vw} ${vh}`}
                  role="img"
                  aria-label="日本語組版リアルタイムプレビュー"
                  className="mx-auto block h-auto max-h-[240px] w-full"
                >
                  {layout.glyphs.map((g) => {
                    const gx = g.x + g.offsetX;
                    const gy = g.y + g.offsetY;
                    const transform =
                      g.rotationDeg !== 0
                        ? `rotate(${g.rotationDeg} ${gx.toFixed(1)} ${gy.toFixed(1)})`
                        : undefined;
                    const textSize = g.isTcy
                      ? Math.max(10, Math.round(previewFontSize * 0.62))
                      : previewFontSize;
                    const rx = isVertical
                      ? g.x + previewFontSize * 0.62 + config.rubyOffsetPx
                      : g.x + (g.rubyBaseSpan - 1) * previewFontSize * 0.5;
                    const ry = isVertical
                      ? g.y + (g.rubyBaseSpan - 1) * previewFontSize * 0.5
                      : g.y - previewFontSize * 0.65 - config.rubyOffsetPx;
                    return (
                      <g key={`${g.lineIndex}-${g.colIndex}`}>
                        {config.showGuides && g.isTcy && (
                          <rect
                            data-guide="tcy"
                            x={g.x - previewFontSize * 0.48}
                            y={g.y - previewFontSize * 0.48}
                            width={previewFontSize * 0.96}
                            height={previewFontSize * 0.96}
                            fill="none"
                            stroke={defaultPreviewAccent}
                            strokeWidth={1}
                            strokeDasharray="2 2"
                          />
                        )}
                        {config.showGuides && g.isHung && (
                          <circle
                            data-guide="kinsoku"
                            cx={g.x}
                            cy={g.y}
                            r={previewFontSize * 0.48}
                            fill="none"
                            stroke={defaultPreviewAccent}
                            strokeWidth={1.2}
                          />
                        )}
                        <text
                          x={gx}
                          y={gy}
                          fill={defaultPreviewFg}
                          fontSize={textSize}
                          textAnchor="middle"
                          dominantBaseline="central"
                          transform={transform}
                        >
                          {g.glyph}
                        </text>
                        {g.rubyText &&
                          (() => {
                            const rubyChars = Array.from(g.rubyText);
                            const cyVert = g.y + (g.rubyBaseSpan - 1) * previewFontSize * 0.5;
                            const ryVertStart =
                              cyVert - ((rubyChars.length - 1) * previewRubySize * 1.04) / 2;
                            const boxW = isVertical
                              ? previewRubySize * 1.3
                              : Math.max(
                                  previewRubySize * 1.3,
                                  rubyChars.length * previewRubySize * 1.04 + 4,
                                );
                            const boxH = isVertical
                              ? Math.max(
                                  previewRubySize * 1.3,
                                  rubyChars.length * previewRubySize * 1.06 + 4,
                                )
                              : previewRubySize * 1.3;
                            const boxY = isVertical ? cyVert - boxH * 0.5 : ry - boxH * 0.5;
                            return (
                              <g>
                                {config.showGuides && (
                                  <rect
                                    data-guide="ruby"
                                    x={rx - boxW * 0.5}
                                    y={boxY}
                                    width={boxW}
                                    height={boxH}
                                    fill="none"
                                    stroke={defaultPreviewAccent}
                                    strokeWidth={0.9}
                                  />
                                )}
                                {isVertical ? (
                                  rubyChars
                                    .reduce<Array<{ ch: string; pos: number }>>((acc, ch) => {
                                      acc.push({ ch, pos: acc.length });
                                      return acc;
                                    }, [])
                                    .map((item) => (
                                      <text
                                        key={`${g.lineIndex}-${g.colIndex}-r-${item.pos}`}
                                        x={rx}
                                        y={ryVertStart + item.pos * previewRubySize * 1.04}
                                        fill={defaultPreviewAccent}
                                        fontSize={previewRubySize}
                                        textAnchor="middle"
                                        dominantBaseline="central"
                                      >
                                        {item.ch}
                                      </text>
                                    ))
                                ) : (
                                  <text
                                    x={rx}
                                    y={ry}
                                    fill={defaultPreviewAccent}
                                    fontSize={previewRubySize}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                  >
                                    {g.rubyText}
                                  </text>
                                )}
                              </g>
                            );
                          })()}
                      </g>
                    );
                  })}
                </svg>
              )}
            </div>
          </div>

          {/* Metrics Card (7 metrics) */}
          <div
            data-testid="jtypo-metrics-card"
            className="grid grid-cols-4 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px] tabular-nums"
          >
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">行数</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {layout.metrics.lineCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">文字数</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {layout.metrics.charCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">ルビ</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {layout.metrics.rubyCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">縦中横</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {layout.metrics.tcyCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">約物詰</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {layout.metrics.yakumonoTightenCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">禁則</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {layout.metrics.kinsokuAdjustmentCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[var(--text-muted)]">警告</div>
              <div
                className={`font-semibold ${
                  layout.metrics.warningCount > 0
                    ? "text-[var(--tone-amber-fg)]"
                    : "text-[var(--text-primary)]"
                }`}
              >
                {layout.metrics.warningCount}
              </div>
            </div>
          </div>

          {/* Label & Text Input */}
          <div className="min-w-0 space-y-1.5">
            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={labelInputId}
                className="block text-[10px] font-medium text-[var(--text-secondary)]"
              >
                組版ラベル
              </label>
              <input
                id={labelInputId}
                type="text"
                data-testid="jtypo-label-input"
                value={labelDraft}
                disabled={controlsDisabled}
                onKeyDown={guardEditableKeyDown}
                onChange={(e) => handleLabelChange(e.target.value)}
                className={`w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
              />
            </div>

            <div className="min-w-0 space-y-0.5">
              <label
                htmlFor={textInputId}
                className="block text-[10px] font-medium text-[var(--text-secondary)]"
              >
                本文（ルビ：`｜漢字《かんじ》` / 縦中横：`〖12〗`）
              </label>
              <textarea
                id={textInputId}
                data-testid="jtypo-text-input"
                rows={3}
                value={textDraft}
                disabled={controlsDisabled}
                onKeyDown={guardEditableKeyDown}
                onChange={(e) => handleTextChange(e.target.value)}
                className={`w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
              />
            </div>
          </div>

          {/* Writing mode / Ruby mode / Kinsoku / TCY */}
          <div className="min-w-0 space-y-1.5">
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="jtypo-mode-vertical"
                aria-pressed={config.writingMode === "vertical-rl"}
                disabled={controlsDisabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleToggleWritingMode("vertical-rl")}
                className={`rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                  config.writingMode === "vertical-rl"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                縦書き
              </button>
              <button
                type="button"
                data-testid="jtypo-mode-horizontal"
                aria-pressed={config.writingMode === "horizontal-tb"}
                disabled={controlsDisabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleToggleWritingMode("horizontal-tb")}
                className={`rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                  config.writingMode === "horizontal-tb"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                横書き
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="jtypo-ruby-group"
                aria-pressed={config.rubyMode === "group"}
                disabled={controlsDisabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleRubyMode("group")}
                className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                  config.rubyMode === "group"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                グループルビ
              </button>
              <button
                type="button"
                data-testid="jtypo-ruby-mono"
                aria-pressed={config.rubyMode === "mono"}
                disabled={controlsDisabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleRubyMode("mono")}
                className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                  config.rubyMode === "mono"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                モノルビ
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1">
              <button
                type="button"
                data-testid="jtypo-tcy-toggle"
                aria-pressed={config.tateChuYokoEnabled}
                disabled={controlsDisabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  applyConfigUpdate({
                    ...config,
                    tateChuYokoEnabled: !config.tateChuYokoEnabled,
                    presetId: null,
                  })
                }
                className={`rounded-[2px] border px-2 py-0.5 text-[10px] ${
                  config.tateChuYokoEnabled
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                縦中横 {config.tateChuYokoEnabled ? "有効" : "無効"}
              </button>
              <div className="flex items-center gap-1 text-[10px]">
                <span className="text-[var(--text-secondary)]">桁数</span>
                {([2, 3] as const).map((digits) => (
                  <button
                    key={digits}
                    type="button"
                    data-testid={`jtypo-tcy-digits-${digits}`}
                    aria-pressed={config.tateChuYokoMaxDigits === digits}
                    disabled={controlsDisabled || !config.tateChuYokoEnabled}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() =>
                      applyConfigUpdate({
                        ...config,
                        tateChuYokoMaxDigits: digits,
                        presetId: null,
                      })
                    }
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] tabular-nums ${
                      config.tateChuYokoMaxDigits === digits
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {digits}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-w-0 space-y-0.5">
              <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                JIS X 4051 禁則処理
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: "push", label: "追い出し" },
                    { id: "hang", label: "ぶら下げ" },
                    { id: "off", label: "無効" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`jtypo-kinsoku-${item.id}`}
                    aria-pressed={config.kinsokuMode === item.id}
                    disabled={controlsDisabled}
                    onKeyDown={guardButtonKeyDown}
                    onClick={() => handleKinsokuMode(item.id)}
                    className={`min-w-0 break-words rounded-[2px] border px-1 py-1 text-[10px] ${
                      config.kinsokuMode === item.id
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Sliders & numeric inputs */}
          <div className="min-w-0 space-y-1.5">
            {NUMERIC_FIELDS.map(({ key, testPrefix, step, unit }) => {
              const bound = TYPOGRAPHY_NUMERIC_BOUNDS[key];
              const currentNum = config[key] as number;
              const draftVal = numericDrafts[key] ?? String(currentNum);
              const errMsg = numericErrors[key];
              return (
                <div key={key} className="min-w-0 space-y-0.5">
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="text-[var(--text-secondary)]">{bound.label}</span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        data-testid={`${testPrefix}-number`}
                        aria-label={`${bound.label}（${unit}）`}
                        aria-invalid={errMsg ? "true" : undefined}
                        step={step}
                        value={draftVal}
                        disabled={controlsDisabled}
                        onKeyDown={guardEditableKeyDown}
                        onChange={(e) => handleNumericChange(key, e.target.value)}
                        className={`w-[58px] rounded-[2px] border bg-[var(--bg-canvas)] px-1 py-0.5 text-right text-[10px] text-[var(--text-primary)] tabular-nums focus:outline-none ${
                          errMsg
                            ? "border-[var(--btn-danger-border)]"
                            : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                        } ${DISABLED_BTN_CLASS}`}
                      />
                      <span className="w-[20px] text-[10px] text-[var(--text-muted)]">{unit}</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    data-testid={`${testPrefix}-slider`}
                    aria-label={`${bound.label}スライダー`}
                    min={bound.min}
                    max={bound.max}
                    step={step}
                    value={currentNum}
                    disabled={controlsDisabled}
                    onChange={(e) => handleNumericChange(key, e.target.value)}
                    className="st-range w-full"
                  />
                </div>
              );
            })}
          </div>

          {/* 5 Export buttons + JSON Import */}
          <div className="min-w-0 space-y-1 border-t border-[var(--border-subtle)] pt-2">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              書き出し・読み込み
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="jtypo-export-svg-btn"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  triggerDownload(
                    exportTypographySvg(effectiveConfig),
                    "japanese-typography.svg",
                    "image/svg+xml;charset=utf-8",
                    "SVG",
                  )
                }
                className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                SVG
              </button>
              <button
                type="button"
                data-testid="jtypo-export-html-btn"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  triggerDownload(
                    exportTypographyHtmlRuby(effectiveConfig),
                    "japanese-typography-ruby.html",
                    "text/html;charset=utf-8",
                    "HTMLルビ",
                  )
                }
                className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileCode2 className="h-3 w-3 shrink-0" />
                HTMLルビ
              </button>
              <button
                type="button"
                data-testid="jtypo-export-json-btn"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  triggerDownload(
                    exportTypographyPackJson(config),
                    "japanese-typography.json",
                    "application/json;charset=utf-8",
                    "JSON",
                  )
                }
                className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileJson className="h-3 w-3 shrink-0" />
                JSON
              </button>
              <button
                type="button"
                data-testid="jtypo-export-csv-btn"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  triggerDownload(
                    exportTypographyCsv(effectiveConfig),
                    "japanese-typography.csv",
                    "text/csv;charset=utf-8",
                    "CSV",
                  )
                }
                className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileSpreadsheet className="h-3 w-3 shrink-0" />
                CSV
              </button>
              <button
                type="button"
                data-testid="jtypo-export-md-btn"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  triggerDownload(
                    exportTypographyMarkdown(effectiveConfig),
                    "japanese-typography.md",
                    "text/markdown;charset=utf-8",
                    "Markdown",
                  )
                }
                className={`inline-flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileText className="h-3 w-3 shrink-0" />
                Markdown
              </button>
              <label
                htmlFor={fileInputId}
                className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${
                  disabled || snapshot.storageCorrupted ? "cursor-not-allowed opacity-100" : ""
                }`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>JSON読込</span>
              </label>
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept=".json,application/json"
                data-testid="jtypo-import-file-input"
                disabled={disabled || snapshot.storageCorrupted}
                onChange={handleImportFileChange}
                className="sr-only"
              />
            </div>
          </div>

          {/* Confirmation Modal */}
          {confirmState && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={confirmTitleId}
              data-testid="jtypo-confirm-modal"
              className="min-w-0 space-y-2 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-popover)] p-2"
            >
              <div
                id={confirmTitleId}
                className="break-words text-[11px] font-semibold text-[var(--text-primary)]"
              >
                {confirmState.kind === "reset"
                  ? "日本語組版の設定を初期化しますか？"
                  : confirmState.kind === "clear_quarantine"
                    ? "この作品の隔離状態を解除して初期化しますか？"
                    : `「${confirmState.sourceLabel}」を現在の作品へ読み込みますか？`}
              </div>
              <div className="break-words text-[10px] text-[var(--text-secondary)]">
                {confirmState.kind === "reset"
                  ? "現在の本文・書字設定が既定値に戻ります（元に戻すで復元できます）。"
                  : confirmState.kind === "clear_quarantine"
                    ? "破損として隔離されていたデータはこの作品の初期設定で置き換わります。"
                    : "現在の組版設定が読み込んだ内容に置き換わります（元に戻すで復元できます）。"}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <button
                  type="button"
                  data-testid="jtypo-confirm-cancel-btn"
                  onKeyDown={guardButtonKeyDown}
                  onClick={() => setConfirmState(null)}
                  className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-testid="jtypo-confirm-ok-btn"
                  onKeyDown={guardButtonKeyDown}
                  onClick={handleConfirmExecute}
                  className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] ${DISABLED_BTN_CLASS}`}
                >
                  実行する
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Re-export helper default factory if consumer inspects initial state
export { createDefaultTypographyConfig };
