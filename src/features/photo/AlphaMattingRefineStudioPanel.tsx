import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  ALPHA_MATTING_MAX_PACK_BYTES,
  ALPHA_MATTING_NUMERIC_BOUNDS,
  ALPHA_MATTING_SAMPLE_IDS,
  ALPHA_MATTING_SAMPLE_LABELS,
  ALPHA_MATTING_VIEW_MODE_LABELS,
  ALPHA_MATTING_VIEW_MODES,
  type AlphaMattingConfig,
  type AlphaMattingNumericField,
  type AlphaMattingSampleId,
  type AlphaMattingSourceInput,
  type AlphaMattingViewMode,
  evaluateAlphaMattingPreview,
  exportAlphaMattingCsv,
  exportAlphaMattingJson,
  exportAlphaMattingMarkdown,
  exportAlphaMattingSvg,
  measureUtf8Bytes,
  parseAmNumericDraft,
  roundTo,
  validateStrictAmLabel,
} from "./alphaMattingUiEngine";
import { alphaMattingActions, useAlphaMattingScope } from "./alphaMattingUiStore";

export interface AlphaMattingRefineStudioPanelProps {
  projectId?: string | null;
  layerName?: string | null;
  sourceRgba?: Uint8ClampedArray;
  sourceWidth?: number;
  sourceHeight?: number;
  disabled?: boolean;
  defaultOpen?: boolean;
}

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BTN_CLASS = `flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`;

const BTN_ACTIVE_CLASS = `flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] transition-colors ${DISABLED_CLASS}`;

const DANGER_BTN_CLASS = `flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] transition-colors hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLASS}`;

type ConfirmActionPayload =
  | { readonly kind: "reset" }
  | { readonly kind: "clear_quarantine" }
  | { readonly kind: "clear_corruption" }
  | { readonly kind: "import_json"; readonly rawJson: string; readonly sourceLabel: string };

interface ActiveConfirmState {
  readonly action: ConfirmActionPayload;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
}

interface ActiveReaderRecord {
  readonly reader: FileReader;
  readonly token: number;
  selfAborted: boolean;
}

const NUMERIC_FIELDS: readonly AlphaMattingNumericField[] = [
  "radiusPx",
  "epsilonExp",
  "iterations",
  "trimapBandWidthPx",
  "edgeShiftPct",
  "featherPx",
  "contrastBoostPct",
  "decontaminateStrengthPct",
  "wipePositionPct",
] as const;

function buildDraftMap(cfg: AlphaMattingConfig): Record<AlphaMattingNumericField, string> {
  return {
    radiusPx: String(cfg.radiusPx),
    epsilonExp: String(cfg.epsilonExp),
    iterations: String(cfg.iterations),
    trimapBandWidthPx: String(cfg.trimapBandWidthPx),
    edgeShiftPct: String(cfg.edgeShiftPct),
    featherPx: String(cfg.featherPx),
    contrastBoostPct: String(cfg.contrastBoostPct),
    decontaminateStrengthPct: String(cfg.decontaminateStrengthPct),
    wipePositionPct: String(cfg.wipePositionPct),
  };
}

function isValidBlobObjectUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (url.length === 0 || !url.startsWith("blob:")) return false;
  if (/\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function isGuardBlockedKeyEvent(ev: ReactKeyboardEvent<HTMLElement>): boolean {
  const isActivateKey = ev.key === "Enter" || ev.key === " ";
  if (!isActivateKey) return false;
  return Boolean(isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey);
}

function isRecoveryModalKind(action: ConfirmActionPayload): boolean {
  return action.kind === "clear_quarantine" || action.kind === "clear_corruption";
}

function buildProfilePolyline(values: readonly number[], width: number, height: number): string {
  if (values.length === 0) return "";
  const denom = Math.max(1, values.length - 1);
  return values
    .map((v, idx) => {
      const x = roundTo((idx / denom) * width, 2);
      const clamped = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      const y = roundTo(height - clamped * height, 2);
      return `${x},${y}`;
    })
    .join(" ");
}

export function AlphaMattingRefineStudioPanel({
  projectId = null,
  layerName = null,
  sourceRgba,
  sourceWidth,
  sourceHeight,
  disabled = false,
  defaultOpen = false,
}: AlphaMattingRefineStudioPanelProps) {
  const uid = useId();
  const snap = useAlphaMattingScope(projectId, layerName);
  const { scopeKey, config, quarantined, quarantineReason, storageCorrupted, lastError } = snap;
  const lockedScope = disabled || quarantined || storageCorrupted;

  const [open, setOpen] = useState(defaultOpen);
  const [labelDraft, setLabelDraft] = useState(config.label);
  const [drafts, setDrafts] = useState<Record<AlphaMattingNumericField, string>>(() =>
    buildDraftMap(config),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ActiveConfirmState | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<ActiveReaderRecord | null>(null);
  const readerSeqRef = useRef(0);
  const pendingUrlsRef = useRef<Set<string>>(new Set());
  const executedActionsRef = useRef<WeakSet<ConfirmActionPayload>>(new WeakSet());
  const prevScopeKeyRef = useRef(scopeKey);
  const prevOpenRef = useRef(open);
  const prevDisabledRef = useRef(disabled);

  const abortActiveReader = useCallback(() => {
    const rec = activeReaderRef.current;
    if (!rec) return;
    rec.selfAborted = true;
    activeReaderRef.current = null;
    try {
      rec.reader.abort();
    } catch {
      // Ignore already-finished FileReader abort errors
    }
  }, []);

  const revokeAllTrackedUrls = useCallback(() => {
    for (const u of pendingUrlsRef.current) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // Ignore cleanup errors
      }
    }
    pendingUrlsRef.current.clear();
  }, []);

  // Unmount cleanup: abort FileReader & revoke any remaining blob URLs
  useEffect(() => {
    return () => {
      abortActiveReader();
      revokeAllTrackedUrls();
    };
  }, [abortActiveReader, revokeAllTrackedUrls]);

  // Sync draft fields whenever config changes
  useEffect(() => {
    setDrafts(buildDraftMap(config));
    setLabelDraft(config.label);
  }, [config]);

  // Scope switch: abort active reader, reset drafts, discard pending modal, clear transient alerts
  useEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      abortActiveReader();
      setDrafts(buildDraftMap(config));
      setLabelDraft(config.label);
      setConfirmState(null);
      setLocalError(null);
      setStatusMessage(null);
      alphaMattingActions.clearError();
    }
  }, [scopeKey, config, abortActiveReader]);

  // Collapse: abort reader, close body-only confirm modal (keep quarantine/corruption modal visible!)
  useEffect(() => {
    if (prevOpenRef.current && !open) {
      abortActiveReader();
      setConfirmState((cur) => (cur && !isRecoveryModalKind(cur.action) ? null : cur));
    }
    prevOpenRef.current = open;
  }, [open, abortActiveReader]);

  // Disabled transition: abort reader & discard confirm modal
  useEffect(() => {
    if (!prevDisabledRef.current && disabled) {
      abortActiveReader();
      setConfirmState(null);
    }
    prevDisabledRef.current = disabled;
  }, [disabled, abortActiveReader]);

  // LIFO Escape handler registered ONLY while a confirmation modal is visible
  useEffect(() => {
    if (!confirmState) return;
    return registerModalEscapeHandler(() => {
      setConfirmState(null);
    });
  }, [confirmState]);

  const sourceInput: AlphaMattingSourceInput | null = useMemo(() => {
    if (
      sourceRgba instanceof Uint8ClampedArray &&
      typeof sourceWidth === "number" &&
      typeof sourceHeight === "number" &&
      Number.isInteger(sourceWidth) &&
      Number.isInteger(sourceHeight) &&
      sourceWidth > 0 &&
      sourceHeight > 0 &&
      sourceRgba.length >= sourceWidth * sourceHeight * 4
    ) {
      return { rgba: sourceRgba, width: sourceWidth, height: sourceHeight };
    }
    return null;
  }, [sourceRgba, sourceWidth, sourceHeight]);

  // Compute real 2D guided alpha matting only when expanded
  const evalResult = useMemo(() => {
    if (!open) return null;
    return evaluateAlphaMattingPreview(config, sourceInput);
  }, [open, config, sourceInput]);

  // Single unified alert priority: storage/quarantine alert > store error > local validation/reader error
  const persistentAlert = storageCorrupted
    ? (lastError ?? "保存データが破損しているため保護モード中です。明示的な解除で復旧できます。")
    : quarantined
      ? (quarantineReason ?? "このスコープの保存データは破損により隔離中です。")
      : null;
  const activeAlert = persistentAlert ?? lastError ?? localError;
  const activeStatus = activeAlert ? null : statusMessage;

  const setTransientStatus = useCallback((msg: string) => {
    alphaMattingActions.clearError();
    setLocalError(null);
    setStatusMessage(msg);
  }, []);

  const setTransientError = useCallback((msg: string) => {
    setStatusMessage(null);
    setLocalError(msg);
  }, []);

  const handleButtonKeyDown = useCallback((ev: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isGuardBlockedKeyEvent(ev)) {
      ev.preventDefault();
    }
  }, []);

  const guardInteractive = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, allowWhenLocked = false): boolean => {
      if (disabled || ev.currentTarget.disabled) return false;
      if (!allowWhenLocked && lockedScope) return false;
      return true;
    },
    [disabled, lockedScope],
  );

  const commitConfigPatch = useCallback(
    (patch: Partial<AlphaMattingConfig>, notice?: string) => {
      const next: AlphaMattingConfig = { ...config, ...patch };
      const res = alphaMattingActions.updateConfig(projectId, layerName, next);
      if (!res.ok) {
        setStatusMessage(null);
        setLocalError(res.error);
        return false;
      }
      setLocalError(null);
      if (notice) setStatusMessage(notice);
      return true;
    },
    [config, projectId, layerName],
  );

  const handleSampleSelect = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, sampleId: AlphaMattingSampleId) => {
      if (!guardInteractive(ev)) return;
      const res = alphaMattingActions.applySamplePreset(projectId, layerName, sampleId);
      if (!res.ok) {
        setTransientError(res.error);
        return;
      }
      setTransientStatus(`見本「${ALPHA_MATTING_SAMPLE_LABELS[sampleId]}」を適用しました`);
    },
    [guardInteractive, projectId, layerName, setTransientError, setTransientStatus],
  );

  const handleViewModeSelect = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, viewMode: AlphaMattingViewMode) => {
      if (!guardInteractive(ev)) return;
      commitConfigPatch(
        { viewMode },
        `表示モードを「${ALPHA_MATTING_VIEW_MODE_LABELS[viewMode]}」へ切り替えました`,
      );
    },
    [guardInteractive, commitConfigPatch],
  );

  const handleToggleSourceMode = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, useSourceImage: boolean) => {
      if (!guardInteractive(ev)) return;
      commitConfigPatch(
        { useSourceImage },
        useSourceImage
          ? "実画像サンプルを評価対象に設定しました"
          : "テストプレート見本を評価対象に設定しました",
      );
    },
    [guardInteractive, commitConfigPatch],
  );

  const handleNumericRangeChange = useCallback(
    (field: AlphaMattingNumericField, rawValue: string) => {
      if (lockedScope) return;
      const parsed = parseAmNumericDraft(field, rawValue);
      if (!parsed.ok) return;
      commitConfigPatch({ [field]: parsed.value } as Partial<AlphaMattingConfig>);
    },
    [lockedScope, commitConfigPatch],
  );

  const handleNumericDraftBlur = useCallback(
    (field: AlphaMattingNumericField) => {
      if (lockedScope) {
        setDrafts((prev) => ({ ...prev, [field]: String(config[field]) }));
        return;
      }
      const parsed = parseAmNumericDraft(field, drafts[field]);
      if (!parsed.ok) {
        // Restore previous valid value & clear only local input validation error (never persistent quarantine/corruption!)
        setDrafts((prev) => ({ ...prev, [field]: String(config[field]) }));
        setLocalError(null);
        return;
      }
      setDrafts((prev) => ({ ...prev, [field]: String(parsed.value) }));
      setLocalError(null);
      if (parsed.value !== config[field]) {
        commitConfigPatch(
          { [field]: parsed.value } as Partial<AlphaMattingConfig>,
          `${ALPHA_MATTING_NUMERIC_BOUNDS[field].label}を ${parsed.value} に更新しました`,
        );
      }
    },
    [lockedScope, drafts, config, commitConfigPatch],
  );

  const handleLabelBlur = useCallback(() => {
    if (lockedScope) {
      setLabelDraft(config.label);
      return;
    }
    const valid = validateStrictAmLabel(labelDraft);
    if (!valid.ok) {
      setLabelDraft(config.label);
      setLocalError(null);
      return;
    }
    setLabelDraft(valid.value);
    setLocalError(null);
    if (valid.value !== config.label) {
      commitConfigPatch({ label: valid.value }, "設定ラベルを更新しました");
    }
  }, [lockedScope, labelDraft, config.label, commitConfigPatch]);

  const handleUndo = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (!guardInteractive(ev)) return;
      const res = alphaMattingActions.undo(projectId, layerName);
      if (!res.ok) setTransientError(res.error);
      else setTransientStatus("直前のマット設定へ戻しました");
    },
    [guardInteractive, projectId, layerName, setTransientError, setTransientStatus],
  );

  const handleRedo = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (!guardInteractive(ev)) return;
      const res = alphaMattingActions.redo(projectId, layerName);
      if (!res.ok) setTransientError(res.error);
      else setTransientStatus("マット設定をやり直しました");
    },
    [guardInteractive, projectId, layerName, setTransientError, setTransientStatus],
  );

  const downloadContent = useCallback(
    (content: string, mimeType: string, fileName: string, label: string) => {
      let blobUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        const generated = URL.createObjectURL(blob);
        if (!isValidBlobObjectUrl(generated)) {
          setTransientError(`${label}のダウンロード用URL生成に失敗しました。`);
          return;
        }
        blobUrl = generated;
        pendingUrlsRef.current.add(blobUrl);
        anchor = document.createElement("a");
        anchor.href = blobUrl;
        anchor.download = fileName;
        if (document.body && typeof document.body.appendChild === "function") {
          document.body.appendChild(anchor);
        }
        anchor.click();
        setTransientStatus(`${label}を書き出しました`);
      } catch {
        setTransientError(`${label}の書き出しに失敗しました。`);
      } finally {
        if (anchor?.parentNode && typeof anchor.parentNode.removeChild === "function") {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore detach errors
          }
        }
        if (blobUrl) {
          pendingUrlsRef.current.delete(blobUrl);
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore revoke errors
          }
        }
      }
    },
    [setTransientError, setTransientStatus],
  );

  const handleExport = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>, format: "json" | "csv" | "md" | "svg") => {
      if (!guardInteractive(ev, true)) return;
      const currentEval = evalResult ?? evaluateAlphaMattingPreview(config, sourceInput);
      if (format === "json") {
        downloadContent(
          exportAlphaMattingJson(config),
          "application/json;charset=utf-8",
          "alpha-matting-config.json",
          "JSON",
        );
      } else if (format === "csv") {
        downloadContent(
          exportAlphaMattingCsv(config, currentEval),
          "text/csv;charset=utf-8",
          "alpha-matting-metrics.csv",
          "CSV",
        );
      } else if (format === "md") {
        downloadContent(
          exportAlphaMattingMarkdown(config, currentEval),
          "text/markdown;charset=utf-8",
          "alpha-matting-spec.md",
          "Markdown仕様書",
        );
      } else {
        downloadContent(
          exportAlphaMattingSvg(config, currentEval),
          "image/svg+xml;charset=utf-8",
          "alpha-matting-preview.svg",
          "SVG比較図",
        );
      }
    },
    [guardInteractive, evalResult, config, sourceInput, downloadContent],
  );

  const handleCopyJson = useCallback(
    async (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (!guardInteractive(ev, true)) return;
      const json = exportAlphaMattingJson(config);
      try {
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
          setTransientError(
            "クリップボード共有が利用できない環境です。ファイル書出をご利用ください。",
          );
          return;
        }
        await navigator.clipboard.writeText(json);
        setTransientStatus("設定JSONをクリップボードへコピーしました");
      } catch {
        setTransientError("クリップボードへのコピーに失敗しました。");
      }
    },
    [guardInteractive, config, setTransientError, setTransientStatus],
  );

  const handleFileChange = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const inputEl = ev.currentTarget;
      const file = inputEl.files?.[0] ?? null;
      inputEl.value = "";
      // Always abort any in-flight reader BEFORE checking 0B or max size bounds
      abortActiveReader();
      if (!file) return;
      if (disabled || lockedScope) return;
      if (file.size === 0) {
        setTransientError("空のファイル（0 B）は読み込めません。");
        return;
      }
      if (file.size > ALPHA_MATTING_MAX_PACK_BYTES) {
        setTransientError("ファイルサイズが上限（1 MiB）を超えています。");
        return;
      }

      const token = readerSeqRef.current + 1;
      readerSeqRef.current = token;
      const reader = new FileReader();
      const rec: ActiveReaderRecord = { reader, token, selfAborted: false };
      activeReaderRef.current = rec;

      reader.onload = () => {
        if (rec.selfAborted || activeReaderRef.current?.token !== token) return;
        activeReaderRef.current = null;
        const result = reader.result;
        if (typeof result !== "string") {
          setTransientError("ファイルのテキスト形式が不正です。");
          return;
        }
        if (result.length === 0 || result.replace(/^\uFEFF/, "").trim().length === 0) {
          setTransientError("空または BOM のみのファイルは読み込めません。");
          return;
        }
        if (measureUtf8Bytes(result) > ALPHA_MATTING_MAX_PACK_BYTES) {
          setTransientError("復号後の UTF-8 サイズが上限（1 MiB）を超えています。");
          return;
        }
        setConfirmState({
          action: {
            kind: "import_json",
            rawJson: result,
            sourceLabel: file.name || "選択したJSON",
          },
          title: "JSON設定の読み込み確認",
          description: `「${file.name || "選択したJSON"}」の内容で現在のマット抽出設定を置き換えます。よろしいですか？`,
          confirmLabel: "読み込んで適用",
        });
      };

      reader.onerror = () => {
        if (rec.selfAborted || activeReaderRef.current?.token !== token) return;
        activeReaderRef.current = null;
        setTransientError("JSONファイルの読み込みに失敗しました。");
      };

      reader.onabort = () => {
        if (rec.selfAborted || activeReaderRef.current?.token !== token) return;
        activeReaderRef.current = null;
        setTransientError("JSONファイルの読み込みが中断されました。");
      };

      try {
        reader.readAsText(file, "utf-8");
      } catch {
        if (activeReaderRef.current?.token === token) {
          activeReaderRef.current = null;
        }
        setTransientError("JSONファイルの読み込みを開始できませんでした。");
      }
    },
    [abortActiveReader, disabled, lockedScope, setTransientError],
  );

  const openResetConfirm = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (!guardInteractive(ev)) return;
      setConfirmState({
        action: { kind: "reset" },
        title: "設定リセットの確認",
        description: "現在のスコープのマット抽出設定を初期値へ戻します。よろしいですか？",
        confirmLabel: "初期値へ戻す",
      });
    },
    [guardInteractive],
  );

  const openQuarantineConfirm = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (!guardInteractive(ev, true)) return;
      setConfirmState({
        action: { kind: "clear_quarantine" },
        title: "スコープ隔離解除の確認",
        description:
          "このスコープの隔離済み破損データを破棄し、初期設定で保存を再開します。よろしいですか？",
        confirmLabel: "隔離を解除",
      });
    },
    [guardInteractive],
  );

  const openCorruptionConfirm = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (!guardInteractive(ev, true)) return;
      setConfirmState({
        action: { kind: "clear_corruption" },
        title: "破損データ初期化の確認",
        description:
          "破損を検知した保存領域を初期化して保護モードを解除します。元に戻せません。よろしいですか？",
        confirmLabel: "初期化して解除",
      });
    },
    [guardInteractive],
  );

  const handleConfirmExecute = useCallback(
    (ev: ReactMouseEvent<HTMLButtonElement>) => {
      if (disabled || ev.currentTarget.disabled || !confirmState) return;
      const action = confirmState.action;
      // WeakSet deduplication stops rapid double clicks even with distinct nativeEvents
      if (executedActionsRef.current.has(action)) return;
      executedActionsRef.current.add(action);

      let res: { ok: boolean; error?: string };
      if (action.kind === "reset") {
        res = alphaMattingActions.resetScope(projectId, layerName);
      } else if (action.kind === "clear_quarantine") {
        res = alphaMattingActions.clearScopeQuarantine(projectId, layerName);
      } else if (action.kind === "clear_corruption") {
        res = alphaMattingActions.clearTopLevelCorruption();
      } else {
        res = alphaMattingActions.importPackJson(projectId, layerName, action.rawJson);
      }

      if (!res.ok) {
        // Reissue a fresh action object token so retry after rollback works cleanly
        const reissued: ConfirmActionPayload = { ...action };
        setConfirmState((cur) => (cur ? { ...cur, action: reissued } : null));
        setTransientError(res.error ?? "操作に失敗しました。");
        return;
      }

      setConfirmState(null);
      if (action.kind === "reset") setTransientStatus("マット抽出設定を初期値へ戻しました");
      else if (action.kind === "clear_quarantine")
        setTransientStatus("スコープの隔離を解除しました");
      else if (action.kind === "clear_corruption") setTransientStatus("保護モードを解除しました");
      else setTransientStatus(`「${action.sourceLabel}」を取り込みました`);
    },
    [disabled, confirmState, projectId, layerName, setTransientError, setTransientStatus],
  );

  const handleConfirmCancel = useCallback((ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (ev.currentTarget.disabled) return;
    setConfirmState(null);
  }, []);

  const wipeX = evalResult ? roundTo((evalResult.width * evalResult.wipePositionPct) / 100, 2) : 24;
  const clipBeforeId = `${uid}-clip-before`;
  const clipAfterId = `${uid}-clip-after`;
  const beforePolyline = evalResult ? buildProfilePolyline(evalResult.beforeProfile, 220, 44) : "";
  const afterPolyline = evalResult ? buildProfilePolyline(evalResult.afterProfile, 220, 44) : "";

  return (
    <div
      data-testid="alpha-matting-refine-panel"
      className="mt-1.5 min-w-0 max-w-full space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-primary)]"
    >
      {/* Header Toggle (button instead of details element, so corruption/quarantine banner & confirm modal stay visible when collapsed!) */}
      <button
        type="button"
        aria-expanded={open}
        data-testid="alpha-matting-refine-toggle"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={handleButtonKeyDown}
        className="flex w-full min-w-0 items-center justify-between gap-1.5 rounded-[2px] px-1 py-1 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1 break-words">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="min-w-0 break-words">ガイド付きマット抽出・色かぶり除去</span>
        </span>
        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-secondary)]">
          {open ? "閉じる" : "開く"}
        </span>
      </button>

      {/* Single exclusive role="alert" banner kept outside collapsed body so corruption/quarantine alerts remain visible */}
      {activeAlert && (
        <div
          role="alert"
          data-testid="alpha-matting-alert"
          className="flex flex-col gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)] break-words"
        >
          <div className="flex items-start gap-1">
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{activeAlert}</span>
          </div>
          {storageCorrupted && (
            <button
              type="button"
              disabled={disabled}
              data-testid="alpha-matting-clear-corruption-btn"
              onClick={openCorruptionConfirm}
              onKeyDown={handleButtonKeyDown}
              className={DANGER_BTN_CLASS}
            >
              <span>破損データを初期化して解除</span>
            </button>
          )}
          {!storageCorrupted && quarantined && (
            <button
              type="button"
              disabled={disabled}
              data-testid="alpha-matting-clear-quarantine-btn"
              onClick={openQuarantineConfirm}
              onKeyDown={handleButtonKeyDown}
              className={DANGER_BTN_CLASS}
            >
              <span>このスコープの隔離を解除</span>
            </button>
          )}
        </div>
      )}

      {activeStatus && (
        <div
          role="status"
          aria-live="polite"
          data-testid="alpha-matting-status"
          className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)] break-words"
        >
          {activeStatus}
        </div>
      )}

      {/* Confirmation Modal (kept outside collapsed body for quarantine/corruption recovery) */}
      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${uid}-confirm-title`}
          data-testid="alpha-matting-confirm-modal"
          className="space-y-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-popover)] p-2 text-[10px] text-[var(--text-primary)]"
        >
          <div id={`${uid}-confirm-title`} className="font-semibold break-words">
            {confirmState.title}
          </div>
          <p className="text-[var(--text-secondary)] break-words">{confirmState.description}</p>
          <div className="flex flex-wrap items-center justify-end gap-1">
            <button
              type="button"
              data-testid="alpha-matting-confirm-cancel"
              onClick={handleConfirmCancel}
              onKeyDown={handleButtonKeyDown}
              className={BTN_CLASS}
            >
              <span>キャンセル</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="alpha-matting-confirm-accept"
              onClick={handleConfirmExecute}
              onKeyDown={handleButtonKeyDown}
              className={DANGER_BTN_CLASS}
            >
              <span>{confirmState.confirmLabel}</span>
            </button>
          </div>
        </div>
      )}

      {open && evalResult && (
        <div
          data-testid="alpha-matting-refine-body"
          className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] pt-1.5"
        >
          {/* Toolbar: Undo / Redo / Reset / Source toggle */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={lockedScope || snap.undoCount === 0}
                data-testid="alpha-matting-undo-btn"
                aria-label="マット抽出設定を元に戻す"
                onClick={handleUndo}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span className="tabular-nums">{snap.undoCount}</span>
              </button>
              <button
                type="button"
                disabled={lockedScope || snap.redoCount === 0}
                data-testid="alpha-matting-redo-btn"
                aria-label="マット抽出設定をやり直す"
                onClick={handleRedo}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span className="tabular-nums">{snap.redoCount}</span>
              </button>
            </div>
            <button
              type="button"
              disabled={lockedScope}
              data-testid="alpha-matting-reset-btn"
              onClick={openResetConfirm}
              onKeyDown={handleButtonKeyDown}
              className={BTN_CLASS}
            >
              <RotateCcw className="h-3 w-3 shrink-0" />
              <span>初期化</span>
            </button>
          </div>

          {/* Live Source vs Synthetic Plate switch when a valid live buffer exists */}
          {sourceInput && (
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={lockedScope}
                aria-pressed={config.useSourceImage}
                data-testid="alpha-matting-source-live"
                onClick={(ev) => handleToggleSourceMode(ev, true)}
                onKeyDown={handleButtonKeyDown}
                className={config.useSourceImage ? BTN_ACTIVE_CLASS : BTN_CLASS}
              >
                <span className="break-words">実画像バッファ</span>
              </button>
              <button
                type="button"
                disabled={lockedScope}
                aria-pressed={!config.useSourceImage}
                data-testid="alpha-matting-source-plate"
                onClick={(ev) => handleToggleSourceMode(ev, false)}
                onKeyDown={handleButtonKeyDown}
                className={!config.useSourceImage ? BTN_ACTIVE_CLASS : BTN_CLASS}
              >
                <span className="break-words">見本プレート</span>
              </button>
            </div>
          )}

          {/* Label field */}
          <label className="block space-y-0.5 text-[10px]">
            <span className="text-[var(--text-secondary)]">設定ラベル</span>
            <input
              type="text"
              disabled={lockedScope}
              value={labelDraft}
              data-testid="alpha-matting-label-input"
              aria-label="マット抽出設定ラベル"
              onChange={(e) => setLabelDraft(e.target.value)}
              onBlur={handleLabelBlur}
              className={`h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CLASS}`}
            />
          </label>

          {/* 6 Subject Samples */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              被写体見本（6種）
            </div>
            <div className="grid grid-cols-2 gap-1">
              {ALPHA_MATTING_SAMPLE_IDS.map((id) => {
                const active = config.sampleId === id && !config.useSourceImage;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={lockedScope}
                    aria-pressed={active}
                    data-testid={`alpha-matting-sample-${id}`}
                    onClick={(ev) => handleSampleSelect(ev, id)}
                    onKeyDown={handleButtonKeyDown}
                    className={`${active ? BTN_ACTIVE_CLASS : BTN_CLASS} text-left`}
                  >
                    <span className="break-words leading-tight">
                      {ALPHA_MATTING_SAMPLE_LABELS[id]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Background / View Modes */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              表示モード（6種）
            </div>
            <div className="grid grid-cols-3 gap-1">
              {ALPHA_MATTING_VIEW_MODES.map((mode) => {
                const active = config.viewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={lockedScope}
                    aria-pressed={active}
                    data-testid={`alpha-matting-view-${mode}`}
                    onClick={(ev) => handleViewModeSelect(ev, mode)}
                    onKeyDown={handleButtonKeyDown}
                    className={active ? BTN_ACTIVE_CLASS : BTN_CLASS}
                  >
                    <span className="break-words leading-tight">
                      {ALPHA_MATTING_VIEW_MODE_LABELS[mode]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-time Split Wipe Comparison SVG */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="break-words">左: 二値切り抜き / 右: 抽出・色かぶり除去後</span>
              <span className="font-mono tabular-nums">ワイプ {config.wipePositionPct}%</span>
            </div>
            <svg
              role="img"
              aria-label="ガイド付きマット抽出と二値切り抜きの前後分割比較プレビュー"
              data-testid="alpha-matting-preview-svg"
              data-view-mode={evalResult.viewMode}
              data-wipe-pct={String(evalResult.wipePositionPct)}
              data-source-kind={evalResult.sourceKind}
              viewBox={`0 0 ${evalResult.width} ${evalResult.height}`}
              className="block h-auto w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            >
              <defs>
                <clipPath id={clipBeforeId}>
                  <rect x={0} y={0} width={wipeX} height={evalResult.height} />
                </clipPath>
                <clipPath id={clipAfterId}>
                  <rect
                    x={wipeX}
                    y={0}
                    width={roundTo(evalResult.width - wipeX, 2)}
                    height={evalResult.height}
                  />
                </clipPath>
              </defs>
              <g data-testid="alpha-matting-before-group" clipPath={`url(#${clipBeforeId})`}>
                {evalResult.beforeSpans.map((s) => (
                  <rect
                    key={`b-${s.y}-${s.x}`}
                    x={s.x}
                    y={s.y}
                    width={s.w}
                    height={1}
                    fill={s.fill}
                  />
                ))}
              </g>
              <g data-testid="alpha-matting-after-group" clipPath={`url(#${clipAfterId})`}>
                {evalResult.afterSpans.map((s) => (
                  <rect
                    key={`a-${s.y}-${s.x}`}
                    x={s.x}
                    y={s.y}
                    width={s.w}
                    height={1}
                    fill={s.fill}
                  />
                ))}
              </g>
              <line
                data-testid="alpha-matting-wipe-line"
                x1={wipeX}
                y1={0}
                x2={wipeX}
                y2={evalResult.height}
                stroke="var(--accent-focus)"
                strokeWidth={0.45}
              />
            </svg>
          </div>

          {/* Edge Alpha Profile SVG */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>境界アルファ断面プロファイル</span>
              <span className="font-mono text-[var(--text-muted)] tabular-nums">
                {evalResult.sourceKind === "live_photo" ? "実画像" : "見本"}
              </span>
            </div>
            <svg
              role="img"
              aria-label="中央行のアルファ境界プロファイル曲線"
              data-testid="alpha-matting-profile-svg"
              viewBox="0 0 220 44"
              className="block h-[44px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
            >
              <polyline
                fill="none"
                stroke="var(--text-muted)"
                strokeWidth={1.2}
                strokeDasharray="3 2"
                points={beforePolyline}
              />
              <polyline
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth={1.6}
                points={afterPolyline}
              />
            </svg>
          </div>

          {/* Metrics Grid */}
          <div data-testid="alpha-matting-metrics" className="grid grid-cols-2 gap-1 text-[10px]">
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">色かぶり低減率</div>
              <div
                data-testid="metric-spill-reduction"
                className="font-mono font-semibold tabular-nums"
              >
                {evalResult.metrics.spillReductionPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">半透明境界画素</div>
              <div
                data-testid="metric-semi-pixels"
                className="font-mono font-semibold tabular-nums"
              >
                {evalResult.metrics.semiTransparentPixels} px
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">確定前景 / 背景</div>
              <div className="font-mono font-semibold tabular-nums">
                {evalResult.metrics.definiteFgPct.toFixed(1)}% /{" "}
                {evalResult.metrics.definiteBgPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">滑らかさ / PSNR</div>
              <div className="font-mono font-semibold tabular-nums">
                {evalResult.metrics.edgeSmoothnessScore.toFixed(1)} /{" "}
                {evalResult.metrics.estimatedPsnrDb !== null
                  ? `${evalResult.metrics.estimatedPsnrDb.toFixed(1)}dB`
                  : "—"}
              </div>
            </div>
          </div>

          {/* Numeric Sliders + Blur-committed Inputs */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            {NUMERIC_FIELDS.map((field) => {
              const b = ALPHA_MATTING_NUMERIC_BOUNDS[field];
              const inputId = `${uid}-${field}`;
              return (
                <div key={field} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <label
                      htmlFor={inputId}
                      className="min-w-0 text-[var(--text-secondary)] break-words"
                    >
                      {b.label}
                    </label>
                    <input
                      id={inputId}
                      type="text"
                      inputMode="decimal"
                      disabled={lockedScope}
                      value={drafts[field]}
                      data-testid={`alpha-matting-input-${field}`}
                      onChange={(e) => {
                        const v = e.target.value;
                        setDrafts((prev) => ({ ...prev, [field]: v }));
                      }}
                      onBlur={() => handleNumericDraftBlur(field)}
                      className={`h-[20px] w-[54px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CLASS}`}
                    />
                  </div>
                  <input
                    type="range"
                    disabled={lockedScope}
                    min={b.min}
                    max={b.max}
                    step={b.step}
                    value={config[field]}
                    data-testid={`alpha-matting-range-${field}`}
                    aria-label={`${b.label}スライダー`}
                    onChange={(e) => handleNumericRangeChange(field, e.target.value)}
                    className="st-range w-full"
                  />
                </div>
              );
            })}
          </div>

          {/* Export / Copy / Strict JSON Import */}
          <div className="space-y-1">
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="alpha-matting-export-json"
                onClick={(ev) => handleExport(ev, "json")}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <FileJson className="h-3 w-3 shrink-0" />
                <span>JSON 書出</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="alpha-matting-export-csv"
                onClick={(ev) => handleExport(ev, "csv")}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <FileSpreadsheet className="h-3 w-3 shrink-0" />
                <span>CSV 書出</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="alpha-matting-export-md"
                onClick={(ev) => handleExport(ev, "md")}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <FileText className="h-3 w-3 shrink-0" />
                <span>Markdown 仕様</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="alpha-matting-export-svg"
                onClick={(ev) => handleExport(ev, "svg")}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <FileCode2 className="h-3 w-3 shrink-0" />
                <span>SVG 比較図</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="alpha-matting-copy-json"
                onClick={(ev) => {
                  void handleCopyJson(ev);
                }}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <ClipboardCopy className="h-3 w-3 shrink-0" />
                <span>JSON コピー</span>
              </button>
              <button
                type="button"
                disabled={lockedScope}
                data-testid="alpha-matting-import-trigger"
                onClick={(ev) => {
                  if (!guardInteractive(ev)) return;
                  fileInputRef.current?.click();
                }}
                onKeyDown={handleButtonKeyDown}
                className={BTN_CLASS}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>JSON 読込</span>
              </button>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              disabled={lockedScope}
              data-testid="alpha-matting-file-input"
              aria-label="マット抽出設定JSONファイルを選択"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>
        </div>
      )}
    </div>
  );
}
