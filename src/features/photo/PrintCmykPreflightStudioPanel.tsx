/**
 * Print CMYK Soft-Proof & Prepress Preflight Studio Panel (Issue 1351).
 *
 * Integrated at the bottom of ScreentonePanel as a collapsed-by-default
 * <div> + <button aria-expanded> section (never wrapped in <details>), so that
 * corrupt/quarantined role="alert" banners and quarantine-clear confirm modals
 * remain visible and operable even while collapsed.
 */

import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  applyProfileSwitchTacRule,
  buildPlateLayoutGeometry,
  clonePrintConfig,
  evaluatePrintPreflight,
  exportPrintPreflightCsv,
  exportPrintPreflightJson,
  exportPrintPreflightMarkdown,
  exportPrintPreflightSvg,
  getPrintSampleSpec,
  importPrintPackJson,
  measureUtf8Bytes,
  normalizeHexColor,
  PRINT_BLEED_MAX,
  PRINT_BLEED_MIN,
  PRINT_CHART_SVG_HEIGHT,
  PRINT_CHART_SVG_WIDTH,
  PRINT_COLOR_TAC_PRESETS,
  PRINT_DPI_OPTIONS,
  PRINT_GCR_MAX,
  PRINT_GCR_MIN,
  PRINT_MONO_TAC_PRESETS,
  PRINT_PAPER_DIM_MAX,
  PRINT_PAPER_DIM_MIN,
  PRINT_PAPER_SIZE_OPTIONS,
  PRINT_PROFILE_OPTIONS,
  PRINT_PROOF_SVG_HEIGHT,
  PRINT_PROOF_SVG_WIDTH,
  PRINT_SAFE_MARGIN_MAX,
  PRINT_SAFE_MARGIN_MIN,
  PRINT_SAMPLES,
  PRINT_SINGLE_MAX_UTF8_BYTES,
  PRINT_SOURCE_PX_MAX,
  PRINT_SOURCE_PX_MIN,
  PRINT_TAC_MAX,
  PRINT_TAC_MIN,
  PRINT_VIEW_MODE_OPTIONS,
  type PrintPaperSizeId,
  type PrintPreflightConfig,
  type PrintProfileId,
  type PrintSampleId,
  type PrintTargetDpi,
  type PrintViewMode,
  resolvePatchVisualHex,
  resolveTrimDimensionsMm,
  validateJobLabel,
} from "./printCmykPreflightEngine";
import {
  buildPrintScopeKey,
  clearPrintTransientError,
  clearTopLevelCorruption,
  commitPrintConfig,
  importPrintConfig,
  redoPrintConfig,
  resetPrintConfig,
  undoPrintConfig,
  usePrintPreflightSnapshot,
} from "./printCmykPreflightStore";

export interface PrintCmykPreflightStudioPanelProps {
  readonly projectId: string | null;
  readonly disabled?: boolean;
  readonly storage?: Storage | null;
  readonly blobRevokeGraceMs?: number;
  readonly defaultOpen?: boolean;
}

interface ConfirmAction {
  readonly kind: "reinitialize" | "clear_quarantine" | "import_json";
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingConfig?: PrintPreflightConfig;
}

interface NoticeState {
  readonly tone: "error" | "info";
  readonly text: string;
  readonly source: "input" | "general" | "io";
}

interface ActiveReaderState {
  readonly reader: FileReader;
  readonly token: number;
  selfAborted: boolean;
}

interface PendingBlobRevoke {
  readonly url: string;
  readonly timerId: ReturnType<typeof setTimeout>;
}

const consumedConfirmActions = new WeakSet<ConfirmAction>();

const BTN_BASE =
  "rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors break-words disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const BTN_NEUTRAL = `${BTN_BASE} border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]`;
const BTN_ACCENT = `${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] enabled:hover:bg-[var(--bg-hover)]`;
const BTN_DANGER = `${BTN_BASE} border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)]`;
const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const SELECT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function isValidBlobUrl(candidate: unknown): candidate is string {
  if (typeof candidate !== "string") return false;
  if (candidate.length === 0 || !candidate.startsWith("blob:") || /\s/.test(candidate)) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "blob:";
  } catch {
    return false;
  }
}

function shouldIgnoreActionKeyDown(ev: KeyboardEvent<HTMLButtonElement>): boolean {
  if (ev.key !== "Enter" && ev.key !== " ") return false;
  return Boolean(isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey);
}

function createDrafts(cfg: PrintPreflightConfig) {
  return {
    jobLabel: cfg.jobLabel,
    customWidthMm: String(cfg.customWidthMm),
    customHeightMm: String(cfg.customHeightMm),
    bleedMm: String(cfg.bleedMm),
    safeMarginMm: String(cfg.safeMarginMm),
    sourceWidthPx: String(cfg.sourceWidthPx),
    sourceHeightPx: String(cfg.sourceHeightPx),
    tacLimitPct: String(cfg.tacLimitPct),
    gcrStrengthPct: String(cfg.gcrStrengthPct),
    spotCheckHex: cfg.spotCheckHex,
  };
}

export function PrintCmykPreflightStudioPanel({
  projectId,
  disabled = false,
  storage,
  blobRevokeGraceMs = 1500,
  defaultOpen = false,
}: PrintCmykPreflightStudioPanelProps) {
  const idPrefix = useId();
  const scopeKey = useMemo(() => buildPrintScopeKey(projectId), [projectId]);
  const snap = usePrintPreflightSnapshot(scopeKey, storage);
  const { config, quarantined, alertMessage } = snap;

  // Parent-level lock (no project or parent disabled): blocks ALL controls incl. quarantine clear
  const isParentLocked = disabled || !projectId;
  // Content lock (parent lock OR quarantined): blocks normal edit/save/body-modal operations
  const isEditLocked = isParentLocked || quarantined;

  const [open, setOpen] = useState(defaultOpen);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [importText, setImportText] = useState("");
  const [drafts, setDrafts] = useState(() => createDrafts(config));

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<ActiveReaderState | null>(null);
  const readerGenRef = useRef(0);
  const pendingBlobsRef = useRef<PendingBlobRevoke[]>([]);
  const blockedKeyTargetRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const isParentLockedRef = useRef(isParentLocked);
  const isEditLockedRef = useRef(isEditLocked);
  isParentLockedRef.current = isParentLocked;
  isEditLockedRef.current = isEditLocked;

  const evaluation = useMemo(() => evaluatePrintPreflight(config), [config]);
  const layoutGeo = useMemo(() => buildPlateLayoutGeometry(config), [config]);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const active = activeReaderRef.current;
    activeReaderRef.current = null;
    if (active) {
      active.selfAborted = true;
      try {
        active.reader.abort();
      } catch {
        // ignore finished reader errors
      }
    }
  }, []);

  const revokeAllPendingBlobs = useCallback(() => {
    const list = pendingBlobsRef.current;
    pendingBlobsRef.current = [];
    for (const item of list) {
      clearTimeout(item.timerId);
      try {
        URL.revokeObjectURL(item.url);
      } catch {
        // ignore revoke failures
      }
    }
  }, []);

  // Track unmount lifecycle & clean up FileReader + pending blob URLs
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      revokeAllPendingBlobs();
    };
  }, [abortActiveReader, revokeAllPendingBlobs]);

  // Reset all drafts, transient errors, modals, and readers on project/scope switch
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      setImportText("");
      setConfirmAction(null);
      setNotice(null);
      setDrafts(createDrafts(config));
    }
  }, [abortActiveReader, config, scopeKey]);

  // Keep drafts synchronized when config changes externally (Undo/Redo/Preset/Import/Reset)
  const configSyncKey = `${scopeKey}\0${config.sampleId}\0${config.jobLabel}\0${config.profileId}\0${config.paperSize}\0${config.customWidthMm}\0${config.customHeightMm}\0${config.bleedMm}\0${config.safeMarginMm}\0${config.targetDpi}\0${config.sourceWidthPx}\0${config.sourceHeightPx}\0${config.tacLimitPct}\0${config.gcrStrengthPct}\0${config.applyTacLimit}\0${config.viewMode}\0${config.showCropMarks}\0${config.showSafeZone}\0${config.spotCheckHex}`;
  const prevConfigSyncRef = useRef(configSyncKey);
  useEffect(() => {
    if (prevConfigSyncRef.current !== configSyncKey) {
      prevConfigSyncRef.current = configSyncKey;
      setDrafts(createDrafts(config));
    }
  }, [config, configSyncKey]);

  // Abort reader & close modals when transitioning into disabled or quarantined protection
  const prevQuarantinedRef = useRef(quarantined);
  useEffect(() => {
    if (isParentLocked) {
      abortActiveReader();
      setConfirmAction(null);
      return;
    }
    if (quarantined && !prevQuarantinedRef.current) {
      abortActiveReader();
      setConfirmAction((curr) => (curr && curr.kind !== "clear_quarantine" ? null : curr));
    }
    prevQuarantinedRef.current = quarantined;
  }, [abortActiveReader, isParentLocked, quarantined]);

  // Collapse closes body-only confirm modals & aborts reader while preserving quarantine modal
  useEffect(() => {
    if (!open) {
      abortActiveReader();
      setConfirmAction((curr) => (curr && curr.kind !== "clear_quarantine" ? null : curr));
    }
  }, [abortActiveReader, open]);

  // Register modal Escape handler strictly while a visible confirm modal is open
  const modalVisible =
    confirmAction !== null &&
    !isParentLocked &&
    (confirmAction.kind === "clear_quarantine" || open);

  useEffect(() => {
    if (!modalVisible) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [modalVisible]);

  const showError = useCallback((text: string, source: NoticeState["source"] = "general") => {
    setNotice({ tone: "error", text, source });
  }, []);

  const showInfo = useCallback((text: string, source: NoticeState["source"] = "general") => {
    setNotice({ tone: "info", text, source });
  }, []);

  const consumeBlockedKeyClick = useCallback((ev: React.MouseEvent<HTMLButtonElement>) => {
    if (blockedKeyTargetRef.current === ev.currentTarget) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  }, []);

  const clearBlockedKeyTarget = useCallback((target: HTMLButtonElement | null) => {
    if (target && blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleToggleOpen = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isParentLocked || ev.currentTarget.disabled) return;
      setOpen((prev) => !prev);
    },
    [consumeBlockedKeyClick, isParentLocked],
  );

  const handleToggleKeyDown = useCallback((ev: KeyboardEvent<HTMLButtonElement>) => {
    if (shouldIgnoreActionKeyDown(ev)) {
      // Never call ev.preventDefault() (defaultPrevented === false; Ctrl+S / Alt+1 / Cmd+S preserved)
      blockedKeyTargetRef.current = ev.currentTarget;
      return;
    }
    if (blockedKeyTargetRef.current === ev.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleEditButtonKeyDown = useCallback(
    (ev: KeyboardEvent<HTMLButtonElement>) => {
      if (shouldIgnoreActionKeyDown(ev)) {
        blockedKeyTargetRef.current = ev.currentTarget;
        return;
      }
      if (blockedKeyTargetRef.current === ev.currentTarget) {
        blockedKeyTargetRef.current = null;
      }
      if (isEditLocked || ev.currentTarget.disabled) return;
    },
    [isEditLocked],
  );

  const commitPatch = useCallback(
    (next: PrintPreflightConfig, successText?: string) => {
      if (isEditLockedRef.current) return false;
      const res = commitPrintConfig(scopeKey, next, storage);
      if (!res.ok) {
        showError(res.error ?? "設定の保存に失敗しました。", "general");
        return false;
      }
      if (successText) {
        showInfo(successText, "general");
      } else {
        setNotice((curr) => (curr?.source === "input" || curr?.tone === "error" ? null : curr));
      }
      return true;
    },
    [scopeKey, showError, showInfo, storage],
  );

  const handleSelectSample = useCallback(
    (sampleId: PrintSampleId, ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked || ev.currentTarget.disabled) return;
      const spec = getPrintSampleSpec(sampleId);
      commitPatch(clonePrintConfig(spec.config), `見本「${spec.label}」を適用しました。`);
    },
    [commitPatch, consumeBlockedKeyClick, isEditLocked],
  );

  const handleProfileChange = useCallback(
    (nextProfileId: PrintProfileId) => {
      if (isEditLocked) return;
      const nextTac = applyProfileSwitchTacRule(
        config.profileId,
        nextProfileId,
        config.tacLimitPct,
      );
      commitPatch({ ...config, profileId: nextProfileId, tacLimitPct: nextTac });
    },
    [commitPatch, config, isEditLocked],
  );

  const handlePaperSizeChange = useCallback(
    (nextPaperSize: PrintPaperSizeId) => {
      if (isEditLocked) return;
      const nextTrim = resolveTrimDimensionsMm({
        paperSize: nextPaperSize,
        customWidthMm: config.customWidthMm,
        customHeightMm: config.customHeightMm,
      });
      const clampedSafe = Math.min(
        config.safeMarginMm,
        Math.max(0, Math.floor(Math.min(nextTrim.trimWidthMm, nextTrim.trimHeightMm) / 2 - 1)),
      );
      commitPatch({ ...config, paperSize: nextPaperSize, safeMarginMm: clampedSafe });
    },
    [commitPatch, config, isEditLocked],
  );

  const commitNumericField = useCallback(
    (
      field:
        | "customWidthMm"
        | "customHeightMm"
        | "bleedMm"
        | "safeMarginMm"
        | "sourceWidthPx"
        | "sourceHeightPx"
        | "tacLimitPct"
        | "gcrStrengthPct",
      rawText: string,
      min: number,
      max: number,
      label: string,
      integerOnly = false,
    ) => {
      if (isEditLocked) return;
      const trimmed = rawText.trim();
      const parsed = trimmed.length === 0 ? Number.NaN : Number(trimmed);
      if (
        !Number.isFinite(parsed) ||
        parsed < min ||
        parsed > max ||
        (integerOnly && !Number.isInteger(parsed))
      ) {
        setDrafts((prev) => ({ ...prev, [field]: String(config[field]) }));
        setNotice((curr) => (curr?.source === "input" ? null : curr));
        return;
      }
      if (field === "safeMarginMm") {
        const trim = resolveTrimDimensionsMm(config);
        if (parsed * 2 >= Math.min(trim.trimWidthMm, trim.trimHeightMm)) {
          setDrafts((prev) => ({ ...prev, safeMarginMm: String(config.safeMarginMm) }));
          showError(`${label}は仕上寸法の短辺の半分未満で指定してください。`, "input");
          return;
        }
      }
      if (field === "customWidthMm" || field === "customHeightMm") {
        const nextW = field === "customWidthMm" ? parsed : config.customWidthMm;
        const nextH = field === "customHeightMm" ? parsed : config.customHeightMm;
        if (config.paperSize === "custom" && config.safeMarginMm * 2 >= Math.min(nextW, nextH)) {
          setDrafts((prev) => ({ ...prev, [field]: String(config[field]) }));
          showError(`${label}は安全余白の2倍より大きくしてください。`, "input");
          return;
        }
      }
      commitPatch({ ...config, [field]: Object.is(parsed, -0) ? 0 : parsed });
    },
    [commitPatch, config, isEditLocked, showError],
  );

  const handleNumericChange = useCallback(
    (
      field:
        | "customWidthMm"
        | "customHeightMm"
        | "bleedMm"
        | "safeMarginMm"
        | "sourceWidthPx"
        | "sourceHeightPx"
        | "tacLimitPct"
        | "gcrStrengthPct",
      value: string,
      min: number,
      max: number,
      label: string,
      integerOnly = false,
    ) => {
      setDrafts((prev) => ({ ...prev, [field]: value }));
      const trimmed = value.trim();
      const parsed = trimmed.length === 0 ? Number.NaN : Number(trimmed);
      if (
        !Number.isFinite(parsed) ||
        parsed < min ||
        parsed > max ||
        (integerOnly && !Number.isInteger(parsed))
      ) {
        showError(
          `${label}は ${min}〜${max} の${integerOnly ? "整数" : "有限数値"}で入力してください。`,
          "input",
        );
      } else {
        setNotice((curr) => (curr?.source === "input" ? null : curr));
      }
    },
    [showError],
  );

  const handleLabelCommit = useCallback(() => {
    if (isEditLocked) return;
    const res = validateJobLabel(drafts.jobLabel);
    if (!res.ok) {
      showError(res.error, "input");
      return;
    }
    commitPatch({ ...config, jobLabel: res.value });
  }, [commitPatch, config, drafts.jobLabel, isEditLocked, showError]);

  const handleSpotHexCommit = useCallback(() => {
    if (isEditLocked) return;
    const norm = normalizeHexColor(drafts.spotCheckHex);
    if (!norm) {
      setDrafts((prev) => ({ ...prev, spotCheckHex: config.spotCheckHex }));
      setNotice((curr) => (curr?.source === "input" ? null : curr));
      return;
    }
    commitPatch({ ...config, spotCheckHex: norm });
  }, [commitPatch, config, drafts.spotCheckHex, isEditLocked]);

  const handleUndo = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked || ev.currentTarget.disabled) return;
      const res = undoPrintConfig(scopeKey, storage);
      if (!res.ok) {
        showError(res.error ?? "元に戻す操作に失敗しました。", "general");
      } else {
        setNotice(null);
      }
    },
    [consumeBlockedKeyClick, isEditLocked, scopeKey, showError, storage],
  );

  const handleRedo = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked || ev.currentTarget.disabled) return;
      const res = redoPrintConfig(scopeKey, storage);
      if (!res.ok) {
        showError(res.error ?? "やり直す操作に失敗しました。", "general");
      } else {
        setNotice(null);
      }
    },
    [consumeBlockedKeyClick, isEditLocked, scopeKey, showError, storage],
  );

  // Confirm modal openers (fresh ConfirmAction object every time so failed rollback retries cleanly)
  const openReinitializeConfirm = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked || ev.currentTarget.disabled) return;
      setConfirmAction({
        kind: "reinitialize",
        title: "設定を初期状態へ戻しますか？",
        description:
          "現在の印刷CMYKプルーフ設定を既定の商業誌カラー見本へ戻します（履歴から戻せます）。",
        confirmLabel: "初期化する",
      });
    },
    [consumeBlockedKeyClick, isEditLocked],
  );

  const openClearQuarantineConfirm = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isParentLocked || ev.currentTarget.disabled) return;
      setConfirmAction({
        kind: "clear_quarantine",
        title: "隔離を解除して初期化しますか？",
        description: snap.envelopeQuarantined
          ? "保存領域全体の破損データを削除し、既定の初期状態へ復旧します。"
          : "この作品の破損データを解除し、既定の初期状態へ復旧します（他作品は維持されます）。",
        confirmLabel: "解除して初期化",
      });
    },
    [consumeBlockedKeyClick, isParentLocked, snap.envelopeQuarantined],
  );

  const handlePrepareJsonImport = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked || ev.currentTarget.disabled) return;
      const res = importPrintPackJson(importText);
      if (!res.ok) {
        showError(res.error, "io");
        return;
      }
      setConfirmAction({
        kind: "import_json",
        title: "JSON設定を取り込みますか？",
        description: `「${res.config.jobLabel}」の設定を現在の作品へ適用します。`,
        confirmLabel: "取り込む",
        pendingConfig: res.config,
      });
    },
    [consumeBlockedKeyClick, importText, isEditLocked, showError],
  );

  const handleConfirmExecute = useCallback(
    (ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      const action = confirmAction;
      if (!action) return;
      if (ev.currentTarget.disabled) return;
      if (action.kind === "clear_quarantine") {
        if (isParentLockedRef.current) return;
      } else if (isEditLockedRef.current) {
        return;
      }
      // Single-flight WeakSet guard against double clicks across distinct nativeEvents
      if (consumedConfirmActions.has(action)) return;
      consumedConfirmActions.add(action);

      let res: { readonly ok: boolean; readonly error: string | null };
      if (action.kind === "clear_quarantine") {
        res = clearTopLevelCorruption(scopeKey, storage);
      } else if (action.kind === "reinitialize") {
        res = resetPrintConfig(scopeKey, storage);
      } else {
        if (!action.pendingConfig) {
          setConfirmAction(null);
          return;
        }
        res = importPrintConfig(scopeKey, action.pendingConfig, storage);
      }

      if (!res.ok) {
        // Re-issue a fresh ConfirmAction object so retry after rollback works cleanly
        setConfirmAction({ ...action });
        showError(res.error ?? "操作に失敗しました。", "general");
        return;
      }

      setConfirmAction(null);
      if (action.kind === "import_json") {
        setImportText("");
        showInfo("JSON設定を取り込みました。", "io");
      } else if (action.kind === "clear_quarantine") {
        showInfo("隔離を解除して初期状態へ復旧しました。", "general");
      } else {
        showInfo("設定を初期状態へ戻しました。", "general");
      }
    },
    [confirmAction, consumeBlockedKeyClick, scopeKey, showError, showInfo, storage],
  );

  const handleFileChange = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const inputEl = ev.target;
      const file = inputEl.files?.[0];
      // Always reset input value on every path (including early returns)
      inputEl.value = "";

      // ALWAYS abort any in-flight reader FIRST (bumping readerGenRef) before 0B / size checks!
      abortActiveReader();

      if (!file || isEditLockedRef.current) return;

      if (file.size === 0) {
        showError("選択されたファイルが空（0B）のため読み込めません。", "io");
        return;
      }
      if (file.size > PRINT_SINGLE_MAX_UTF8_BYTES) {
        showError(
          `ファイルサイズが上限（${PRINT_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
          "io",
        );
        return;
      }

      const token = readerGenRef.current;
      const reader = new FileReader();
      const state: ActiveReaderState = { reader, token, selfAborted: false };
      activeReaderRef.current = state;

      reader.onload = () => {
        if (readerGenRef.current !== token || activeReaderRef.current !== state) return;
        activeReaderRef.current = null;
        if (state.selfAborted || !mountedRef.current || isEditLockedRef.current) return;
        if (typeof reader.result !== "string") {
          showError("ファイル内容を文字列として読み取れませんでした。", "io");
          return;
        }
        const raw = reader.result;
        if (measureUtf8Bytes(raw) > PRINT_SINGLE_MAX_UTF8_BYTES) {
          showError("復号後のテキストが上限サイズ（1 MiB）を超えています。", "io");
          return;
        }
        const withoutBom = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
        if (withoutBom.trim().length === 0) {
          showError("ファイル内容が空（またはBOMのみ）のため読み込めません。", "io");
          return;
        }
        setImportText(raw);
        showInfo("ファイルを読み込みました。「検証して取込」を押してください。", "io");
      };

      reader.onerror = () => {
        if (readerGenRef.current !== token || activeReaderRef.current !== state) return;
        activeReaderRef.current = null;
        if (state.selfAborted || !mountedRef.current || isEditLockedRef.current) return;
        showError("ファイルの読み込みに失敗しました。", "io");
      };

      reader.onabort = () => {
        if (readerGenRef.current !== token || activeReaderRef.current !== state) return;
        activeReaderRef.current = null;
        if (state.selfAborted || !mountedRef.current || isEditLockedRef.current) return;
        showError("ファイルの読み込みが中断されました。", "io");
      };

      reader.readAsText(file, "utf-8");
    },
    [abortActiveReader, showError, showInfo],
  );

  const triggerExport = useCallback(
    (kind: "json" | "csv" | "md" | "svg", ev: React.MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked || ev.currentTarget.disabled) return;
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        showError("この環境ではファイル書き出しに対応していません。", "io");
        return;
      }

      let content = "";
      let filename = "";
      let mime = "text/plain;charset=utf-8";
      if (kind === "json") {
        content = exportPrintPreflightJson(config, scopeKey);
        filename = "print-cmyk-preflight.json";
        mime = "application/json;charset=utf-8";
      } else if (kind === "csv") {
        content = exportPrintPreflightCsv(config, scopeKey);
        filename = "print-cmyk-preflight.csv";
        mime = "text/csv;charset=utf-8";
      } else if (kind === "md") {
        content = exportPrintPreflightMarkdown(config, scopeKey);
        filename = "print-cmyk-preflight.md";
        mime = "text/markdown;charset=utf-8";
      } else {
        content = exportPrintPreflightSvg(config, scopeKey);
        filename = "print-cmyk-preflight.svg";
        mime = "image/svg+xml;charset=utf-8";
      }

      let url = "";
      let urlValid = false;
      let anchor: HTMLAnchorElement | null = null;
      let succeeded = false;
      try {
        const blob = new Blob([content], { type: mime });
        url = URL.createObjectURL(blob);
        if (!isValidBlobUrl(url)) {
          showError("安全な書き出しURLを生成できませんでした。", "io");
          return;
        }
        urlValid = true;
        anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = "noopener";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        succeeded = true;
      } catch {
        showError("ファイル書き出しに失敗しました。", "io");
      } finally {
        if (anchor) {
          try {
            anchor.remove();
          } catch {
            // ignore
          }
        }
        if (urlValid && url && !succeeded) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }
      }

      if (succeeded && url) {
        const timerId = setTimeout(() => {
          pendingBlobsRef.current = pendingBlobsRef.current.filter((e) => e.url !== url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }, blobRevokeGraceMs);
        pendingBlobsRef.current.push({ url, timerId });
        clearPrintTransientError(scopeKey, storage);
        showInfo(`「${filename}」を書き出しました。`, "io");
      }
    },
    [
      blobRevokeGraceMs,
      config,
      consumeBlockedKeyClick,
      isEditLocked,
      scopeKey,
      showError,
      showInfo,
      storage,
    ],
  );

  const tacPresets = evaluation.profile.isMonochrome
    ? PRINT_MONO_TAC_PRESETS
    : PRINT_COLOR_TAC_PRESETS;

  // Single role="alert" exclusivity inside the studio:
  // - If quarantined (and projectId present), the quarantine banner owns the sole role="alert"
  //   even while parent disabled={true} (only the clear button disables).
  // - Any secondary notice or store lastError uses role="status" when quarantined.
  const showQuarantineBanner = Boolean(projectId) && quarantined && Boolean(alertMessage);
  const effectiveNotice: NoticeState | null =
    notice ?? (snap.lastError ? { tone: "error", text: snap.lastError, source: "general" } : null);
  const showNotice =
    Boolean(projectId) && effectiveNotice !== null && effectiveNotice.text.length > 0;
  const noticeRole: "alert" | "status" =
    !showQuarantineBanner && effectiveNotice?.tone === "error" ? "alert" : "status";

  const statusBadgeClass = showQuarantineBanner
    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
    : evaluation.metrics.status === "pass"
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : evaluation.metrics.status === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";

  const statusText = showQuarantineBanner
    ? "隔離中"
    : evaluation.metrics.status === "pass"
      ? "合格"
      : evaluation.metrics.status === "warn"
        ? "警告"
        : "不合格";

  const cols = 4;
  const rows = 4;
  const g = layoutGeo.gridRect;
  const cellW = g.w / cols;
  const cellH = g.h / rows;
  const b = layoutGeo.bleedRect;
  const t = layoutGeo.trimRect;
  const s = layoutGeo.safeRect;

  return (
    <div
      data-testid="print-cmyk-preflight-panel"
      className="mt-1 flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[10px] text-[var(--text-secondary)]"
    >
      {/* Always-outside accordion header (never trapped in <details>) */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        <button
          type="button"
          data-testid="print-cmyk-preflight-toggle"
          aria-expanded={open}
          aria-controls={`${idPrefix}-body`}
          disabled={isParentLocked}
          onKeyDown={handleToggleKeyDown}
          onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
          onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
          onClick={handleToggleOpen}
          className="inline-flex min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-left text-[10px] font-semibold text-[var(--text-primary)] break-words hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <span className="shrink-0">{open ? "▾" : "▸"}</span>
          <span className="min-w-0 flex-1 break-words">印刷CMYKプルーフ・入稿プリフライト</span>
        </button>
        <span
          data-testid="print-cmyk-status-pill"
          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClass}`}
        >
          {statusText}
        </span>
      </div>

      {/* Quarantine / Corruption alert banner — ALWAYS visible even while collapsed! */}
      {showQuarantineBanner && (
        <div
          role="alert"
          data-testid="print-cmyk-quarantine-banner"
          className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-2 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          <p className="m-0 break-words">{alertMessage}</p>
          <div className="flex flex-wrap items-center justify-end gap-1">
            <button
              type="button"
              data-testid="print-cmyk-clear-quarantine-btn"
              disabled={isParentLocked}
              onKeyDown={handleToggleKeyDown}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onClick={openClearQuarantineConfirm}
              className={BTN_DANGER}
            >
              隔離を解除して初期化
            </button>
          </div>
        </div>
      )}

      {/* Single secondary / transient notice region (max 1 role="alert" total inside studio) */}
      {showNotice && effectiveNotice && (
        <div
          role={noticeRole}
          data-testid="print-cmyk-notice"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug break-words ${
            effectiveNotice.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {effectiveNotice.text}
        </div>
      )}

      {/* Quarantine confirm modal stays visible even while collapsed */}
      {modalVisible && confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={confirmAction.title}
          data-testid="print-cmyk-confirm-modal"
          className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-2 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="font-semibold break-words">{confirmAction.title}</span>
          <p className="m-0 leading-snug break-words">{confirmAction.description}</p>
          <div className="flex flex-wrap items-center justify-end gap-1">
            <button
              type="button"
              data-testid="print-cmyk-confirm-cancel-btn"
              disabled={isParentLocked}
              onKeyDown={handleToggleKeyDown}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev)) return;
                if (isParentLocked || ev.currentTarget.disabled) return;
                setConfirmAction(null);
              }}
              className={BTN_NEUTRAL}
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="print-cmyk-confirm-ok-btn"
              disabled={confirmAction.kind === "clear_quarantine" ? isParentLocked : isEditLocked}
              onKeyDown={handleToggleKeyDown}
              onClick={handleConfirmExecute}
              className={BTN_DANGER}
            >
              {confirmAction.confirmLabel}
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Studio Body */}
      {open && (
        <div id={`${idPrefix}-body`} className="flex min-w-0 flex-col gap-2 pt-1">
          {/* Toolbar: Undo / Redo / Reset */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="print-cmyk-undo-btn"
                disabled={isEditLocked || !snap.canUndo}
                onKeyDown={handleEditButtonKeyDown}
                onClick={handleUndo}
                className={BTN_NEUTRAL}
              >
                戻す ({snap.undoCount})
              </button>
              <button
                type="button"
                data-testid="print-cmyk-redo-btn"
                disabled={isEditLocked || !snap.canRedo}
                onKeyDown={handleEditButtonKeyDown}
                onClick={handleRedo}
                className={BTN_NEUTRAL}
              >
                進む ({snap.redoCount})
              </button>
            </div>
            <button
              type="button"
              data-testid="print-cmyk-reset-btn"
              disabled={isEditLocked}
              onKeyDown={handleEditButtonKeyDown}
              onClick={openReinitializeConfirm}
              className={BTN_NEUTRAL}
            >
              初期化
            </button>
          </div>

          {/* 6 Print Specification Samples */}
          <div className="flex min-w-0 flex-col gap-1">
            <span className="font-semibold text-[var(--text-primary)]">印刷規格見本（6種）</span>
            <div className="grid grid-cols-2 gap-1">
              {PRINT_SAMPLES.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  data-testid={`print-cmyk-sample-${sample.id}`}
                  disabled={isEditLocked}
                  aria-pressed={config.sampleId === sample.id}
                  title={sample.summary}
                  onKeyDown={handleEditButtonKeyDown}
                  onClick={(ev) => handleSelectSample(sample.id, ev)}
                  className={config.sampleId === sample.id ? BTN_ACCENT : BTN_NEUTRAL}
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </div>

          {/* Job Label */}
          <div className="flex min-w-0 flex-col gap-0.5">
            <label htmlFor={`${idPrefix}-label`} className="text-[10px] text-[var(--text-muted)]">
              作業ラベル
            </label>
            <div className="flex items-center gap-1">
              <input
                id={`${idPrefix}-label`}
                type="text"
                data-testid="print-cmyk-job-label-input"
                disabled={isEditLocked}
                value={drafts.jobLabel}
                onChange={(ev) => setDrafts((prev) => ({ ...prev, jobLabel: ev.target.value }))}
                onBlur={handleLabelCommit}
                onKeyDown={(ev) => {
                  if (isImeComposingKeyEvent(ev) || ev.altKey) return;
                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    handleLabelCommit();
                  }
                }}
                className={INPUT_BASE}
              />
            </div>
          </div>

          {/* Profile & View Mode */}
          <div className="grid grid-cols-2 gap-1.5">
            <label htmlFor={`${idPrefix}-profile`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">印刷プロファイル</span>
              <select
                id={`${idPrefix}-profile`}
                data-testid="print-cmyk-profile-select"
                disabled={isEditLocked}
                value={config.profileId}
                onChange={(ev) => handleProfileChange(ev.target.value as PrintProfileId)}
                className={SELECT_BASE}
              >
                {PRINT_PROFILE_OPTIONS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={`${idPrefix}-viewmode`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">分版・検査表示</span>
              <select
                id={`${idPrefix}-viewmode`}
                data-testid="print-cmyk-view-mode-select"
                disabled={isEditLocked}
                value={config.viewMode}
                onChange={(ev) =>
                  commitPatch({ ...config, viewMode: ev.target.value as PrintViewMode })
                }
                className={SELECT_BASE}
              >
                {PRINT_VIEW_MODE_OPTIONS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Live SVG 1: Crop marks + Bleed + Trim + Safe zone + Separation Proof */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--canvas-hud-muted)]">
              <span>トンボ・塗り足し比較図</span>
              <span className="tabular-nums">
                {evaluation.metrics.totalWidthMm}×{evaluation.metrics.totalHeightMm}mm
              </span>
            </div>
            <svg
              role="img"
              aria-label="印刷トンボとCMYK分版ソフトプルーフ図"
              data-testid="print-cmyk-proof-svg"
              data-view-mode={config.viewMode}
              viewBox={`0 0 ${PRINT_PROOF_SVG_WIDTH} ${PRINT_PROOF_SVG_HEIGHT}`}
              className="block h-auto w-full max-w-full rounded-[2px]"
            >
              <rect
                x="0"
                y="0"
                width={PRINT_PROOF_SVG_WIDTH}
                height={PRINT_PROOF_SVG_HEIGHT}
                fill="var(--bg-canvas)"
              />
              <rect
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                fill="var(--bg-surface)"
                stroke="var(--tone-blue-border)"
                strokeWidth="1"
                strokeDasharray="4 3"
              />
              {evaluation.patches.map((p, idx) => {
                const col = idx % cols;
                const row = Math.floor(idx / cols);
                const px = g.x + col * cellW + 1;
                const py = g.y + row * cellH + 1;
                const pw = Math.max(2, cellW - 2);
                const ph = Math.max(2, cellH - 2);
                const vis = resolvePatchVisualHex(p, config.viewMode, config.tacLimitPct);
                if (config.viewMode === "composite_proof") {
                  const half = pw / 2;
                  return (
                    <g key={p.id} data-patch-id={p.id}>
                      <rect x={px} y={py} width={half} height={ph} fill={p.inputHex} />
                      <rect x={px + half} y={py} width={half} height={ph} fill={p.proofHex} />
                      <rect
                        x={px}
                        y={py}
                        width={pw}
                        height={ph}
                        fill="none"
                        stroke={vis.alertMark ? "var(--status-warn)" : "var(--border-default)"}
                        strokeWidth={vis.alertMark ? 1.5 : 0.7}
                      />
                    </g>
                  );
                }
                return (
                  <g key={p.id} data-patch-id={p.id} data-alert={vis.alertMark ? "true" : "false"}>
                    <rect
                      x={px}
                      y={py}
                      width={pw}
                      height={ph}
                      fill={vis.fillHex}
                      stroke={vis.alertMark ? "var(--status-warn)" : "var(--border-default)"}
                      strokeWidth={vis.alertMark ? 1.5 : 0.7}
                    />
                  </g>
                );
              })}
              <rect
                x={t.x}
                y={t.y}
                width={t.w}
                height={t.h}
                fill="none"
                stroke="var(--text-primary)"
                strokeWidth="1"
              />
              {config.showSafeZone && (
                <rect
                  x={s.x}
                  y={s.y}
                  width={s.w}
                  height={s.h}
                  fill="none"
                  stroke="var(--status-ok)"
                  strokeWidth="0.9"
                  strokeDasharray="3 2"
                />
              )}
              {config.showCropMarks && (
                <path
                  d={[
                    `M ${b.x - 10} ${t.y} H ${b.x}`,
                    `M ${t.x} ${b.y - 10} V ${b.y}`,
                    `M ${b.x + b.w} ${t.y} H ${b.x + b.w + 10}`,
                    `M ${t.x + t.w} ${b.y - 10} V ${b.y}`,
                    `M ${b.x - 10} ${t.y + t.h} H ${b.x}`,
                    `M ${t.x} ${b.y + b.h} V ${b.y + b.h + 10}`,
                    `M ${b.x + b.w} ${t.y + t.h} H ${b.x + b.w + 10}`,
                    `M ${t.x + t.w} ${b.y + b.h} V ${b.y + b.h + 10}`,
                    `M ${(t.x + t.x + t.w) / 2 - 5} ${b.y - 6} H ${(t.x + t.x + t.w) / 2 + 5}`,
                    `M ${(t.x + t.x + t.w) / 2} ${b.y - 11} V ${b.y - 1}`,
                    `M ${(t.x + t.x + t.w) / 2 - 5} ${b.y + b.h + 6} H ${(t.x + t.x + t.w) / 2 + 5}`,
                    `M ${(t.x + t.x + t.w) / 2} ${b.y + b.h + 1} V ${b.y + b.h + 11}`,
                  ].join(" ")}
                  fill="none"
                  stroke="var(--text-secondary)"
                  strokeWidth="1"
                />
              )}
            </svg>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1 text-[10px]">
                <input
                  type="checkbox"
                  data-testid="print-cmyk-crop-marks-checkbox"
                  disabled={isEditLocked}
                  checked={config.showCropMarks}
                  onChange={(ev) => commitPatch({ ...config, showCropMarks: ev.target.checked })}
                />
                <span>トンボ</span>
              </label>
              <label className="inline-flex items-center gap-1 text-[10px]">
                <input
                  type="checkbox"
                  data-testid="print-cmyk-safe-zone-checkbox"
                  disabled={isEditLocked}
                  checked={config.showSafeZone}
                  onChange={(ev) => commitPatch({ ...config, showSafeZone: ev.target.checked })}
                />
                <span>安全線</span>
              </label>
              <label className="inline-flex items-center gap-1 text-[10px]">
                <input
                  type="checkbox"
                  data-testid="print-cmyk-apply-tac-checkbox"
                  disabled={isEditLocked}
                  checked={config.applyTacLimit}
                  onChange={(ev) => commitPatch({ ...config, applyTacLimit: ev.target.checked })}
                />
                <span>TAC制限適用</span>
              </label>
            </div>
          </div>

          {/* Live SVG 2: 4-Plate CMYK + TAC Bar Distribution Chart */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--canvas-hud-muted)]">
              <span>4版インキ量分布（平均 / 最大）</span>
              <span className="tabular-nums">TAC上限 {config.tacLimitPct}%</span>
            </div>
            <svg
              role="img"
              aria-label="4版CMYKおよび総インキ量分布図"
              data-testid="print-cmyk-ink-chart-svg"
              data-tac-limit={String(config.tacLimitPct)}
              viewBox={`0 0 ${PRINT_CHART_SVG_WIDTH} ${PRINT_CHART_SVG_HEIGHT}`}
              className="block h-auto w-full max-w-full rounded-[2px]"
            >
              {(
                [
                  {
                    key: "C",
                    stat: evaluation.metrics.plateStats.c,
                    maxScale: 100,
                    color: "var(--tone-cyan-fg)",
                  },
                  {
                    key: "M",
                    stat: evaluation.metrics.plateStats.m,
                    maxScale: 100,
                    color: "var(--btn-danger-fg)",
                  },
                  {
                    key: "Y",
                    stat: evaluation.metrics.plateStats.y,
                    maxScale: 100,
                    color: "var(--tone-amber-fg)",
                  },
                  {
                    key: "K",
                    stat: evaluation.metrics.plateStats.k,
                    maxScale: 100,
                    color: "var(--text-primary)",
                  },
                  {
                    key: "TAC",
                    stat: evaluation.metrics.plateStats.total,
                    maxScale: 360,
                    color:
                      evaluation.metrics.effectiveTacExceededAreaPct > 0
                        ? "var(--status-danger)"
                        : "var(--status-ok)",
                  },
                ] as const
              ).map((row, idx) => {
                const y = 12 + idx * 24;
                const barX = 42;
                const barW = 240;
                const avgW = Math.min(barW, Math.max(0, (row.stat.avgPct / row.maxScale) * barW));
                const maxW = Math.min(barW, Math.max(0, (row.stat.maxPct / row.maxScale) * barW));
                const limitX =
                  row.key === "TAC"
                    ? barX + Math.min(barW, Math.max(0, (config.tacLimitPct / row.maxScale) * barW))
                    : -1;
                return (
                  <g key={row.key}>
                    <text x="6" y={y + 11} fontSize="10" fill="var(--canvas-hud-fg)">
                      {row.key}
                    </text>
                    <rect
                      x={barX}
                      y={y + 2}
                      width={barW}
                      height="12"
                      fill="var(--meter-track-bg)"
                    />
                    <rect
                      x={barX}
                      y={y + 2}
                      width={maxW}
                      height="12"
                      fill={row.color}
                      opacity="0.2"
                    />
                    <rect x={barX} y={y + 4} width={avgW} height="8" fill={row.color} />
                    {limitX >= 0 && (
                      <line
                        x1={limitX}
                        y1={y}
                        x2={limitX}
                        y2={y + 16}
                        stroke="var(--status-danger)"
                        strokeWidth="1.5"
                        strokeDasharray="2 2"
                      />
                    )}
                    <text
                      x={barX + barW + 6}
                      y={y + 11}
                      fontSize="10"
                      fill="var(--canvas-hud-muted)"
                    >
                      {row.stat.maxPct}%
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* TAC Limit & GCR/UCR Controls */}
          <div className="grid grid-cols-2 gap-1.5">
            <label htmlFor={`${idPrefix}-tac`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">総インキ量上限 (%)</span>
              <input
                id={`${idPrefix}-tac`}
                type="number"
                data-testid="print-cmyk-tac-input"
                disabled={isEditLocked}
                value={drafts.tacLimitPct}
                onChange={(ev) =>
                  handleNumericChange(
                    "tacLimitPct",
                    ev.target.value,
                    PRINT_TAC_MIN,
                    PRINT_TAC_MAX,
                    "TAC上限",
                  )
                }
                onBlur={(ev) =>
                  commitNumericField(
                    "tacLimitPct",
                    ev.target.value,
                    PRINT_TAC_MIN,
                    PRINT_TAC_MAX,
                    "TAC上限",
                  )
                }
                className={INPUT_BASE}
              />
            </label>
            <label htmlFor={`${idPrefix}-gcr`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">GCR/UCR強度 (%)</span>
              <input
                id={`${idPrefix}-gcr`}
                type="number"
                data-testid="print-cmyk-gcr-input"
                disabled={isEditLocked}
                value={drafts.gcrStrengthPct}
                onChange={(ev) =>
                  handleNumericChange(
                    "gcrStrengthPct",
                    ev.target.value,
                    PRINT_GCR_MIN,
                    PRINT_GCR_MAX,
                    "GCR強度",
                  )
                }
                onBlur={(ev) =>
                  commitNumericField(
                    "gcrStrengthPct",
                    ev.target.value,
                    PRINT_GCR_MIN,
                    PRINT_GCR_MAX,
                    "GCR強度",
                  )
                }
                className={INPUT_BASE}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {tacPresets.map((pct) => (
              <button
                key={pct}
                type="button"
                data-testid={`print-cmyk-tac-preset-${pct}`}
                disabled={isEditLocked}
                onKeyDown={handleEditButtonKeyDown}
                onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev)) return;
                  if (isEditLocked || ev.currentTarget.disabled) return;
                  commitPatch({ ...config, tacLimitPct: pct });
                }}
                className={config.tacLimitPct === pct ? BTN_ACCENT : BTN_NEUTRAL}
              >
                {pct}%
              </button>
            ))}
          </div>

          {/* Trim / Bleed / Safe Margin / DPI */}
          <div className="grid grid-cols-2 gap-1.5">
            <label htmlFor={`${idPrefix}-paper`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">仕上寸法</span>
              <select
                id={`${idPrefix}-paper`}
                data-testid="print-cmyk-paper-select"
                disabled={isEditLocked}
                value={config.paperSize}
                onChange={(ev) => handlePaperSizeChange(ev.target.value as PrintPaperSizeId)}
                className={SELECT_BASE}
              >
                {PRINT_PAPER_SIZE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={`${idPrefix}-dpi`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">目標解像度 (DPI)</span>
              <select
                id={`${idPrefix}-dpi`}
                data-testid="print-cmyk-dpi-select"
                disabled={isEditLocked}
                value={String(config.targetDpi)}
                onChange={(ev) =>
                  commitPatch({
                    ...config,
                    targetDpi: Number(ev.target.value) as PrintTargetDpi,
                  })
                }
                className={SELECT_BASE}
              >
                {PRINT_DPI_OPTIONS.map((dpi) => (
                  <option key={dpi} value={String(dpi)}>
                    {dpi} dpi
                  </option>
                ))}
              </select>
            </label>
          </div>

          {config.paperSize === "custom" && (
            <div className="grid grid-cols-2 gap-1.5">
              <label htmlFor={`${idPrefix}-cw`} className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] text-[var(--text-muted)]">カスタム幅 (mm)</span>
                <input
                  id={`${idPrefix}-cw`}
                  type="number"
                  data-testid="print-cmyk-custom-width-input"
                  disabled={isEditLocked}
                  value={drafts.customWidthMm}
                  onChange={(ev) =>
                    handleNumericChange(
                      "customWidthMm",
                      ev.target.value,
                      PRINT_PAPER_DIM_MIN,
                      PRINT_PAPER_DIM_MAX,
                      "カスタム幅",
                    )
                  }
                  onBlur={(ev) =>
                    commitNumericField(
                      "customWidthMm",
                      ev.target.value,
                      PRINT_PAPER_DIM_MIN,
                      PRINT_PAPER_DIM_MAX,
                      "カスタム幅",
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label htmlFor={`${idPrefix}-ch`} className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] text-[var(--text-muted)]">カスタム高さ (mm)</span>
                <input
                  id={`${idPrefix}-ch`}
                  type="number"
                  data-testid="print-cmyk-custom-height-input"
                  disabled={isEditLocked}
                  value={drafts.customHeightMm}
                  onChange={(ev) =>
                    handleNumericChange(
                      "customHeightMm",
                      ev.target.value,
                      PRINT_PAPER_DIM_MIN,
                      PRINT_PAPER_DIM_MAX,
                      "カスタム高さ",
                    )
                  }
                  onBlur={(ev) =>
                    commitNumericField(
                      "customHeightMm",
                      ev.target.value,
                      PRINT_PAPER_DIM_MIN,
                      PRINT_PAPER_DIM_MAX,
                      "カスタム高さ",
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <label htmlFor={`${idPrefix}-bleed`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">塗り足し (mm)</span>
              <input
                id={`${idPrefix}-bleed`}
                type="number"
                data-testid="print-cmyk-bleed-input"
                disabled={isEditLocked}
                value={drafts.bleedMm}
                onChange={(ev) =>
                  handleNumericChange(
                    "bleedMm",
                    ev.target.value,
                    PRINT_BLEED_MIN,
                    PRINT_BLEED_MAX,
                    "塗り足し",
                  )
                }
                onBlur={(ev) =>
                  commitNumericField(
                    "bleedMm",
                    ev.target.value,
                    PRINT_BLEED_MIN,
                    PRINT_BLEED_MAX,
                    "塗り足し",
                  )
                }
                className={INPUT_BASE}
              />
            </label>
            <label htmlFor={`${idPrefix}-safe`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">安全余白 (mm)</span>
              <input
                id={`${idPrefix}-safe`}
                type="number"
                data-testid="print-cmyk-safe-margin-input"
                disabled={isEditLocked}
                value={drafts.safeMarginMm}
                onChange={(ev) =>
                  handleNumericChange(
                    "safeMarginMm",
                    ev.target.value,
                    PRINT_SAFE_MARGIN_MIN,
                    PRINT_SAFE_MARGIN_MAX,
                    "安全余白",
                  )
                }
                onBlur={(ev) =>
                  commitNumericField(
                    "safeMarginMm",
                    ev.target.value,
                    PRINT_SAFE_MARGIN_MIN,
                    PRINT_SAFE_MARGIN_MAX,
                    "安全余白",
                  )
                }
                className={INPUT_BASE}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <label htmlFor={`${idPrefix}-srcw`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">原稿幅 (px)</span>
              <input
                id={`${idPrefix}-srcw`}
                type="number"
                data-testid="print-cmyk-source-width-input"
                disabled={isEditLocked}
                value={drafts.sourceWidthPx}
                onChange={(ev) =>
                  handleNumericChange(
                    "sourceWidthPx",
                    ev.target.value,
                    PRINT_SOURCE_PX_MIN,
                    PRINT_SOURCE_PX_MAX,
                    "原稿幅",
                    true,
                  )
                }
                onBlur={(ev) =>
                  commitNumericField(
                    "sourceWidthPx",
                    ev.target.value,
                    PRINT_SOURCE_PX_MIN,
                    PRINT_SOURCE_PX_MAX,
                    "原稿幅",
                    true,
                  )
                }
                className={INPUT_BASE}
              />
            </label>
            <label htmlFor={`${idPrefix}-srch`} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">原稿高さ (px)</span>
              <input
                id={`${idPrefix}-srch`}
                type="number"
                data-testid="print-cmyk-source-height-input"
                disabled={isEditLocked}
                value={drafts.sourceHeightPx}
                onChange={(ev) =>
                  handleNumericChange(
                    "sourceHeightPx",
                    ev.target.value,
                    PRINT_SOURCE_PX_MIN,
                    PRINT_SOURCE_PX_MAX,
                    "原稿高さ",
                    true,
                  )
                }
                onBlur={(ev) =>
                  commitNumericField(
                    "sourceHeightPx",
                    ev.target.value,
                    PRINT_SOURCE_PX_MIN,
                    PRINT_SOURCE_PX_MAX,
                    "原稿高さ",
                    true,
                  )
                }
                className={INPUT_BASE}
              />
            </label>
          </div>

          {/* Spot Color Check */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex items-center justify-between gap-1">
              <label htmlFor={`${idPrefix}-spot`} className="text-[10px] text-[var(--text-muted)]">
                スポット色チェック (#RRGGBB)
              </label>
              <span className="font-mono text-[10px] tabular-nums">
                ΔE {evaluation.spotCheck.deltaE76}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <input
                id={`${idPrefix}-spot`}
                type="text"
                data-testid="print-cmyk-spot-hex-input"
                disabled={isEditLocked}
                value={drafts.spotCheckHex}
                onChange={(ev) => setDrafts((prev) => ({ ...prev, spotCheckHex: ev.target.value }))}
                onBlur={handleSpotHexCommit}
                onKeyDown={(ev) => {
                  if (isImeComposingKeyEvent(ev) || ev.altKey) return;
                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    handleSpotHexCommit();
                  }
                }}
                className={`${INPUT_BASE} font-mono`}
              />
              <span
                className="inline-block h-5 w-6 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                style={{ backgroundColor: evaluation.spotCheck.inputHex }}
                title={`元RGB ${evaluation.spotCheck.inputHex}`}
              />
              <span
                className="inline-block h-5 w-6 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                style={{ backgroundColor: evaluation.spotCheck.proofHex }}
                title={`プルーフ ${evaluation.spotCheck.proofHex}`}
              />
            </div>
            <span className="font-mono text-[10px] text-[var(--text-secondary)] tabular-nums break-words">
              C{evaluation.spotCheck.c} M{evaluation.spotCheck.m} Y{evaluation.spotCheck.y} K
              {evaluation.spotCheck.k} · TAC {evaluation.spotCheck.totalInkPct}%
              {evaluation.spotCheck.outOfGamut ? " · 色域外" : " · 色域内"}
            </span>
          </div>

          {/* Preflight Metrics Card */}
          <div
            data-testid="print-cmyk-metrics-card"
            className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[10px] tabular-nums"
          >
            <div>実効DPI: {evaluation.metrics.effectiveDpi}</div>
            <div>
              必要画素: {evaluation.metrics.requiredWidthPx}×{evaluation.metrics.requiredHeightPx}
            </div>
            <div>潜在最大TAC: {evaluation.metrics.rawMaxTotalInkPct}%</div>
            <div>実効最大TAC: {evaluation.metrics.maxTotalInkPct}%</div>
            <div>潜在超過率: {evaluation.metrics.rawTacExceededAreaPct}%</div>
            <div>色域外率: {evaluation.metrics.outOfGamutPct}%</div>
            <div>4色黒警告: {evaluation.metrics.fourColorBlackCount}件</div>
            <div>最大ΔE76: {evaluation.metrics.maxDeltaE76}</div>
          </div>

          {(evaluation.metrics.issues.length > 0 || evaluation.metrics.warnings.length > 0) && (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[10px] leading-snug break-words">
              {evaluation.metrics.issues.map((msg) => (
                <li key={msg} className="text-[var(--btn-danger-fg)] break-words">
                  ・[不合格] {msg}
                </li>
              ))}
              {evaluation.metrics.warnings.map((msg) => (
                <li key={msg} className="text-[var(--tone-amber-fg)] break-words">
                  ・[警告] {msg}
                </li>
              ))}
            </ul>
          )}

          {/* 4-Format Exports */}
          <div className="flex min-w-0 flex-col gap-1">
            <span className="font-semibold text-[var(--text-primary)]">
              入稿仕様書・設定書き出し
            </span>
            <div className="grid grid-cols-4 gap-1">
              <button
                type="button"
                data-testid="print-cmyk-export-json-btn"
                disabled={isEditLocked}
                onKeyDown={handleEditButtonKeyDown}
                onClick={(ev) => triggerExport("json", ev)}
                className={BTN_NEUTRAL}
              >
                JSON
              </button>
              <button
                type="button"
                data-testid="print-cmyk-export-csv-btn"
                disabled={isEditLocked}
                onKeyDown={handleEditButtonKeyDown}
                onClick={(ev) => triggerExport("csv", ev)}
                className={BTN_NEUTRAL}
              >
                CSV
              </button>
              <button
                type="button"
                data-testid="print-cmyk-export-md-btn"
                disabled={isEditLocked}
                onKeyDown={handleEditButtonKeyDown}
                onClick={(ev) => triggerExport("md", ev)}
                className={BTN_NEUTRAL}
              >
                MD
              </button>
              <button
                type="button"
                data-testid="print-cmyk-export-svg-btn"
                disabled={isEditLocked}
                onKeyDown={handleEditButtonKeyDown}
                onClick={(ev) => triggerExport("svg", ev)}
                className={BTN_NEUTRAL}
              >
                SVG
              </button>
            </div>
          </div>

          {/* Safe JSON Import */}
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label
                htmlFor={`${idPrefix}-import`}
                className="font-semibold text-[var(--text-primary)]"
              >
                設定JSON読込
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="print-cmyk-file-input"
                disabled={isEditLocked}
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                data-testid="print-cmyk-file-pick-btn"
                disabled={isEditLocked}
                onKeyDown={handleEditButtonKeyDown}
                onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev)) return;
                  if (isEditLocked || ev.currentTarget.disabled) return;
                  fileInputRef.current?.click();
                }}
                className={BTN_NEUTRAL}
              >
                ファイル選択
              </button>
            </div>
            <textarea
              id={`${idPrefix}-import`}
              data-testid="print-cmyk-import-textarea"
              disabled={isEditLocked}
              rows={2}
              value={importText}
              onChange={(ev) => setImportText(ev.target.value)}
              placeholder="設定JSONを貼り付け（最大 1 MiB / 深さ16）"
              className={`${INPUT_BASE} resize-y font-mono`}
            />
            <button
              type="button"
              data-testid="print-cmyk-import-apply-btn"
              disabled={isEditLocked || importText.trim().length === 0}
              onKeyDown={handleEditButtonKeyDown}
              onClick={handlePrepareJsonImport}
              className={BTN_ACCENT}
            >
              検証して取込
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
