/**
 * 32-bit Multi-Exposure Bracket HDR Merge, Mertens Fusion & Tone Compression,
 * Motion Deghosting & Halo Risk Preflight Studio Panel (Issue #1387).
 *
 * Mounted collapsed-by-default at the bottom of PhotoDetailDehazePanel.
 * Quarantine/corruption role="alert" banner and recovery modal launcher remain
 * visible outside the collapsible container even when collapsed or parent-disabled.
 */

import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildBracketWeightPathData,
  buildToneCurvePathData,
  cloneHdrConfig,
  evaluateHdrBracketMerge,
  exportHdrMergeCsv,
  exportHdrMergeJson,
  exportHdrMergeMarkdown,
  exportHdrMergeSvg,
  getHdrSampleSpec,
  HDR_AUDIT_SVG_HEIGHT,
  HDR_AUDIT_SVG_WIDTH,
  HDR_CURVE_SVG_HEIGHT,
  HDR_CURVE_SVG_WIDTH,
  HDR_EV_STEP_MAX,
  HDR_EV_STEP_MIN,
  HDR_LOCAL_CONTRAST_MAX,
  HDR_LOCAL_CONTRAST_MIN,
  HDR_PCT_MAX,
  HDR_PCT_MIN,
  HDR_SAMPLES,
  HDR_SENSOR_STOPS_MAX,
  HDR_SENSOR_STOPS_MIN,
  HDR_SINGLE_MAX_UTF8_BYTES,
  HDR_THRESHOLD_CLIP_FAIL,
  HDR_THRESHOLD_CLIP_WARN,
  HDR_THRESHOLD_CRUSH_FAIL,
  HDR_THRESHOLD_CRUSH_WARN,
  HDR_THRESHOLD_GHOST_FAIL,
  HDR_THRESHOLD_GHOST_WARN,
  HDR_THRESHOLD_HALO_FAIL,
  HDR_THRESHOLD_HALO_WARN,
  HDR_TONE_MAP_OPTIONS,
  HDR_WEIGHT_MAX,
  HDR_WEIGHT_MIN,
  HDR_WHITE_POINT_MAX,
  HDR_WHITE_POINT_MIN,
  type HdrBracketCount,
  type HdrBracketMergeConfig,
  hdrStatusLabel,
  importHdrPackJson,
  isValidHdrBracketCount,
  isValidHdrSampleId,
  isValidHdrToneMapMode,
  measureUtf8Bytes,
  validateHdrJobLabel,
} from "./hdrBracketMergeEngine";
import {
  defaultHdrBracketMergeStore,
  encodeHdrProjectTag,
  useHdrBracketMergeSnapshot,
} from "./hdrBracketMergeStore";

export interface HdrBracketMergeStudioPanelProps {
  readonly projectId?: string | null;
  readonly disabled?: boolean;
  readonly storage?: Storage | null;
  readonly blobRevokeGraceMs?: number;
  readonly defaultOpen?: boolean;
  readonly store?: typeof defaultHdrBracketMergeStore;
}

interface ConfirmAction {
  readonly kind: "reset" | "clear_quarantine" | "clear_top_level" | "import_json";
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingConfig?: HdrBracketMergeConfig;
}

interface NoticeState {
  readonly tone: "error" | "info";
  readonly text: string;
}

interface ActiveReaderEntry {
  readonly reader: FileReader;
  readonly token: number;
  readonly projectId: string | null | undefined;
}

const consumedConfirmActions = new WeakSet<ConfirmAction>();
const selfAbortedReaders = new WeakSet<FileReader>();

const BTN_BASE =
  "rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors break-words disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const BTN_NEUTRAL = `${BTN_BASE} border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]`;
const BTN_ACCENT = `${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] enabled:hover:bg-[var(--bg-hover)]`;
const BTN_DANGER = `${BTN_BASE} border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)]`;
const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const SELECT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BRACKET_STROKE_VARS = [
  "var(--tone-blue-fg)",
  "var(--tone-cyan-fg)",
  "var(--status-ok)",
  "var(--tone-amber-fg)",
  "var(--status-warn)",
] as const;

export function isValidHdrBlobUrl(candidate: unknown): candidate is string {
  if (typeof candidate !== "string") return false;
  if (candidate.length <= 5 || !candidate.startsWith("blob:") || /\s/.test(candidate)) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "blob:" && candidate.startsWith("blob:");
  } catch {
    return false;
  }
}

const SELECT_NAV_KEYS = new Set([
  "Enter",
  " ",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function isNavKeyForTarget(target: EventTarget | null, key: string): boolean {
  const tag =
    target && typeof target === "object" && "tagName" in target
      ? String((target as { tagName?: unknown }).tagName).toUpperCase()
      : "";
  if (tag === "SELECT") return SELECT_NAV_KEYS.has(key);
  return key === "Enter" || key === " ";
}

function isBlockedNavKeyEvent(ev: KeyboardEvent<HTMLButtonElement | HTMLSelectElement>): boolean {
  if (!isNavKeyForTarget(ev.currentTarget, ev.key)) return false;
  return Boolean(isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey);
}

function createDrafts(cfg: HdrBracketMergeConfig) {
  return {
    jobLabel: cfg.jobLabel,
    evStep: String(cfg.evStep),
    baseSensorStops: String(cfg.baseSensorStops),
    whitePointLinear: String(cfg.whitePointLinear),
    contrastWeight: String(cfg.contrastWeight),
    saturationWeight: String(cfg.saturationWeight),
    wellExposedWeight: String(cfg.wellExposedWeight),
    localContrastStrength: String(cfg.localContrastStrength),
    shadowLiftPct: String(cfg.shadowLiftPct),
    highlightRollOffPct: String(cfg.highlightRollOffPct),
    sceneMotionLevelPct: String(cfg.sceneMotionLevelPct),
    deghostStrengthPct: String(cfg.deghostStrengthPct),
  };
}

export function HdrBracketMergeStudioPanel({
  projectId = null,
  disabled = false,
  storage,
  blobRevokeGraceMs = 1500,
  defaultOpen = false,
  store = defaultHdrBracketMergeStore,
}: HdrBracketMergeStudioPanelProps) {
  const idPrefix = useId();
  const bodyId = `${idPrefix}-body`;
  const alertId = `${idPrefix}-alert`;
  const statusId = `${idPrefix}-status`;
  const jobLabelId = `${idPrefix}-job-label`;
  const evStepId = `${idPrefix}-ev-step`;
  const sensorStopsId = `${idPrefix}-sensor-stops`;
  const whitePointId = `${idPrefix}-white-point`;
  const contrastWId = `${idPrefix}-contrast-w`;
  const satWId = `${idPrefix}-sat-w`;
  const wellExpWId = `${idPrefix}-well-exp-w`;
  const localContrastId = `${idPrefix}-local-contrast`;
  const shadowLiftId = `${idPrefix}-shadow-lift`;
  const highlightRollId = `${idPrefix}-highlight-roll`;
  const motionId = `${idPrefix}-motion`;
  const deghostId = `${idPrefix}-deghost`;

  const scopeKey = useMemo(() => encodeHdrProjectTag(projectId), [projectId]);
  const snap = useHdrBracketMergeSnapshot(projectId, storage, store);
  const { config, isQuarantined, isTopLevelCorrupted, quarantineReason, lastError } = snap;

  const isProtected = isQuarantined || isTopLevelCorrupted;
  const isParentLocked = disabled;
  const isEditLocked = isParentLocked || isProtected;

  const [open, setOpen] = useState(defaultOpen);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [importText, setImportText] = useState("");
  const [drafts, setDrafts] = useState(() => createDrafts(config));

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const projectIdRef = useRef(projectId);
  const scopeKeyRef = useRef(scopeKey);
  const isProtectedRef = useRef(isProtected);
  const isParentLockedRef = useRef(isParentLocked);
  const activeReaderRef = useRef<ActiveReaderEntry | null>(null);
  const readerGenRef = useRef(0);
  const pendingTimersRef = useRef<Array<{ url: string; timerId: ReturnType<typeof setTimeout> }>>(
    [],
  );
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);
  const confirmLockRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  openRef.current = open;
  projectIdRef.current = projectId;
  scopeKeyRef.current = scopeKey;
  isProtectedRef.current = isProtected;
  isParentLockedRef.current = isParentLocked;

  const evaluation = useMemo(() => evaluateHdrBracketMerge(config), [config]);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const active = activeReaderRef.current;
    activeReaderRef.current = null;
    if (active) {
      selfAbortedReaders.add(active.reader);
      try {
        active.reader.abort();
      } catch {
        // Ignore abort errors on completed/inert FileReaders
      }
    }
  }, []);

  const revokeAllPendingBlobs = useCallback(() => {
    const items = pendingTimersRef.current;
    pendingTimersRef.current = [];
    for (const item of items) {
      clearTimeout(item.timerId);
      if (isValidHdrBlobUrl(item.url)) {
        try {
          URL.revokeObjectURL(item.url);
        } catch {
          // Ignore revoke failure during cleanup
        }
      }
    }
  }, []);

  // Track unmount lifecycle & cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      revokeAllPendingBlobs();
    };
  }, [abortActiveReader, revokeAllPendingBlobs]);

  // Protected transitions abort active FileReader & reset drafts/modal on scope switch
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      confirmLockRef.current = false;
      setConfirmAction(null);
      setImportText("");
      setNotice(null);
      setInvalidField(null);
      setDrafts(createDrafts(config));
    }
  }, [abortActiveReader, config, scopeKey]);

  useEffect(() => {
    if (!open || isParentLocked || isProtected) {
      abortActiveReader();
    }
  }, [abortActiveReader, isParentLocked, isProtected, open]);

  // Keep drafts synchronized when config changes externally (Undo/Redo/Preset/Import/Reset)
  const syncKey = `${scopeKey}|${config.sampleId}|${config.jobLabel}|${config.bracketCount}|${config.evStep}|${config.baseSensorStops}|${config.toneMapMode}|${config.whitePointLinear}|${config.contrastWeight}|${config.saturationWeight}|${config.wellExposedWeight}|${config.localContrastStrength}|${config.shadowLiftPct}|${config.highlightRollOffPct}|${config.sceneMotionLevelPct}|${config.deghostStrengthPct}`;
  const prevSyncKeyRef = useRef(syncKey);
  useEffect(() => {
    if (prevSyncKeyRef.current !== syncKey) {
      prevSyncKeyRef.current = syncKey;
      setDrafts(createDrafts(config));
    }
  }, [config, syncKey]);

  // LIFO modal Escape stack registration (never window.addEventListener("keydown"))
  useEffect(() => {
    if (!confirmAction) {
      confirmLockRef.current = false;
      return;
    }
    const unregister = registerModalEscapeHandler(() => {
      confirmLockRef.current = false;
      setConfirmAction(null);
      return true;
    });
    return () => {
      unregister();
    };
  }, [confirmAction]);

  // Keyboard guards WITHOUT preventDefault() — blocked on click/change until normal nav key/blur/pointerdown
  const handleGuardKeyDown = (ev: KeyboardEvent<HTMLButtonElement | HTMLSelectElement>) => {
    if (isBlockedNavKeyEvent(ev)) {
      blockedKeyTargetRef.current = ev.currentTarget;
      return;
    }
    if (isNavKeyForTarget(ev.currentTarget, ev.key)) {
      blockedKeyTargetRef.current = null;
    }
  };

  const handleClearKeyBlock = (
    ev:
      | FocusEvent<HTMLButtonElement | HTMLSelectElement>
      | PointerEvent<HTMLButtonElement | HTMLSelectElement>,
  ) => {
    if (blockedKeyTargetRef.current === ev.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  };

  const consumeBlockedKeyClick = (target: EventTarget | null): boolean => {
    if (target && blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  };

  const setErrorNotice = useCallback((text: string, field: string | null = null) => {
    setInvalidField(field);
    setNotice({ tone: "error", text });
  }, []);

  const setInfoNotice = useCallback((text: string) => {
    setInvalidField(null);
    setNotice({ tone: "info", text });
  }, []);

  const commitPatch = useCallback(
    (patch: Partial<HdrBracketMergeConfig>, successText?: string) => {
      if (isParentLockedRef.current || isProtectedRef.current) return;
      const next: HdrBracketMergeConfig = { ...config, ...patch };
      const res = store.commitConfig(projectIdRef.current, next, storage);
      if (!res.ok) {
        setErrorNotice(res.error ?? "設定の保存に失敗しました。");
        return;
      }
      setInvalidField(null);
      if (successText) {
        setInfoNotice(successText);
      } else {
        setNotice((prev) => (prev?.tone === "error" ? null : prev));
      }
    },
    [config, setErrorNotice, setInfoNotice, storage, store],
  );

  const commitNumericField = (
    field: keyof ReturnType<typeof createDrafts>,
    rawValue: string,
    min: number,
    max: number,
    label: string,
    configKey: keyof HdrBracketMergeConfig,
    decimals = 2,
  ) => {
    setDrafts((prev) => ({ ...prev, [field]: rawValue }));
    if (isEditLocked) return;
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
      setErrorNotice(`${label}を入力してください（${min}〜${max}）。`, field);
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < min || num > max) {
      setErrorNotice(`${label}は ${min}〜${max} の有限値で入力してください。`, field);
      return;
    }
    const factor = 10 ** decimals;
    const rounded = Math.round(num * factor) / factor;
    const normalized = rounded === 0 ? 0 : rounded;
    if (invalidField === field) setInvalidField(null);
    commitPatch({ [configKey]: normalized } as Partial<HdrBracketMergeConfig>);
  };

  const handleLabelChange = (rawValue: string) => {
    setDrafts((prev) => ({ ...prev, jobLabel: rawValue }));
    if (isEditLocked) return;
    const res = validateHdrJobLabel(rawValue);
    if (!res.ok) {
      setErrorNotice(res.error, "jobLabel");
      return;
    }
    if (invalidField === "jobLabel") setInvalidField(null);
    commitPatch({ jobLabel: res.value });
  };

  const handleSelectSample = (ev: ChangeEvent<HTMLSelectElement>) => {
    if (consumeBlockedKeyClick(ev.currentTarget)) return;
    if (isEditLocked) return;
    const id = ev.currentTarget.value;
    if (!isValidHdrSampleId(id)) return;
    const spec = getHdrSampleSpec(id);
    commitPatch(cloneHdrConfig(spec.config), `見本「${spec.label}」を適用しました。`);
  };

  const handleSelectToneMode = (ev: ChangeEvent<HTMLSelectElement>) => {
    if (consumeBlockedKeyClick(ev.currentTarget)) return;
    if (isEditLocked) return;
    const mode = ev.currentTarget.value;
    if (!isValidHdrToneMapMode(mode)) return;
    const label = HDR_TONE_MAP_OPTIONS.find((o) => o.id === mode)?.label ?? mode;
    commitPatch({ toneMapMode: mode }, `トーン圧縮方式を「${label}」へ切り替えました。`);
  };

  const handleSelectBracketCount = (ev: ChangeEvent<HTMLSelectElement>) => {
    if (consumeBlockedKeyClick(ev.currentTarget)) return;
    if (isEditLocked) return;
    const num = Number(ev.currentTarget.value);
    if (!isValidHdrBracketCount(num)) return;
    commitPatch(
      { bracketCount: num as HdrBracketCount },
      `ブラケット枚数を ${num} 枚へ変更しました。`,
    );
  };

  const handleUndo = (ev: { currentTarget: HTMLButtonElement }) => {
    if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
    const res = store.undo(projectId, storage);
    if (!res.ok) setErrorNotice(res.error ?? "元に戻せませんでした。");
    else if (res.changed) setInfoNotice("直前の HDR 合成設定へ戻しました。");
  };

  const handleRedo = (ev: { currentTarget: HTMLButtonElement }) => {
    if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
    const res = store.redo(projectId, storage);
    if (!res.ok) setErrorNotice(res.error ?? "やり直せませんでした。");
    else if (res.changed) setInfoNotice("HDR 合成設定をやり直しました。");
  };

  const openConfirmModal = (action: ConfirmAction) => {
    confirmLockRef.current = false;
    setConfirmAction(action);
  };

  const closeConfirmModal = () => {
    confirmLockRef.current = false;
    setConfirmAction(null);
  };

  const handleConfirmExecute = (ev: { currentTarget: HTMLButtonElement }) => {
    if (consumeBlockedKeyClick(ev.currentTarget)) return;
    if (isParentLocked || !confirmAction) return;
    if (confirmLockRef.current || consumedConfirmActions.has(confirmAction)) return;
    // Keep confirmLockRef held until modal closes (released in closeConfirmModal / openConfirmModal / Escape handler)
    confirmLockRef.current = true;
    consumedConfirmActions.add(confirmAction);

    const action = confirmAction;
    if (action.kind === "clear_top_level") {
      const res = store.clearTopLevelCorruption(projectId, storage);
      setConfirmAction(null);
      if (!res.ok) {
        setErrorNotice(res.error ?? "破損データの初期化に失敗しました。");
        return;
      }
      setInfoNotice("破損データを初期化して復旧しました。");
      return;
    }

    if (action.kind === "clear_quarantine") {
      const res = isTopLevelCorrupted
        ? store.clearTopLevelCorruption(projectId, storage)
        : store.clearScopeQuarantine(projectId, storage);
      setConfirmAction(null);
      if (!res.ok) {
        setErrorNotice(res.error ?? "隔離解除に失敗しました。");
        return;
      }
      setInfoNotice("隔離を解除して初期状態へ復旧しました。");
      return;
    }

    if (action.kind === "reset") {
      if (isProtected) {
        setConfirmAction(null);
        setErrorNotice("隔離・破損保護中のためリセットできません。");
        return;
      }
      const res = store.reset(projectId, storage);
      setConfirmAction(null);
      if (!res.ok) {
        setErrorNotice(res.error ?? "初期化に失敗しました。");
        return;
      }
      setInfoNotice("HDR 合成設定を既定値へ戻しました。");
      return;
    }

    if (action.kind === "import_json" && action.pendingConfig) {
      if (isProtected) {
        setConfirmAction(null);
        setErrorNotice("隔離・破損保護中のため取り込めません。");
        return;
      }
      const res = store.importConfig(projectId, action.pendingConfig, storage);
      setConfirmAction(null);
      if (!res.ok) {
        setErrorNotice(res.error ?? "JSON 取り込みの保存に失敗しました。");
        return;
      }
      setInfoNotice("HDR 合成パックを取り込みました。");
    }
  };

  // Safe blob download with 3-point validation, try/finally, never revoking invalid URLs,
  // and never overwriting an existing error alert when exporting fails cleanly.
  const triggerDownload = (content: string, mime: string, filename: string, okLabel: string) => {
    if (isEditLocked) return;
    let url: unknown;
    let validUrl: string | null = null;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      if (!isValidHdrBlobUrl(url)) {
        if (!hasActiveAlert) {
          setErrorNotice("ダウンロード URL の検証に失敗しました。");
        }
        return;
      }
      validUrl = url;
      const anchor = document.createElement("a");
      anchor.href = validUrl;
      anchor.download = filename;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
      }
      setInfoNotice(okLabel);
    } catch {
      if (!hasActiveAlert) {
        setErrorNotice(`${filename} の書き出しに失敗しました。`);
      }
    } finally {
      if (validUrl && isValidHdrBlobUrl(validUrl)) {
        const urlToRevoke = validUrl;
        const timerId = setTimeout(
          () => {
            pendingTimersRef.current = pendingTimersRef.current.filter(
              (x) => x.timerId !== timerId,
            );
            try {
              URL.revokeObjectURL(urlToRevoke);
            } catch {
              // ignore
            }
          },
          Math.max(0, blobRevokeGraceMs),
        );
        pendingTimersRef.current.push({ url: urlToRevoke, timerId });
      }
    }
  };

  const handleImportTextPreview = () => {
    if (isEditLocked) return;
    const parsed = importHdrPackJson(importText);
    if (!parsed.ok) {
      setErrorNotice(parsed.error);
      return;
    }
    openConfirmModal({
      kind: "import_json",
      title: "HDR 合成パックの上書き取り込み",
      description: `現在の設定を「${parsed.config.jobLabel}」（${parsed.config.bracketCount}枚 ±${parsed.config.evStep.toFixed(1)}EV）で上書きします。よろしいですか？`,
      confirmLabel: "取り込んで上書き",
      pendingConfig: parsed.config,
    });
  };

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    // Capture selected file BEFORE aborting active reader
    const inputEl = ev.currentTarget;
    const selectedFile = inputEl.files?.[0] ?? null;
    inputEl.value = "";
    if (!selectedFile) return;

    if (isEditLocked || !openRef.current) {
      abortActiveReader();
      return;
    }
    if (selectedFile.size === 0) {
      abortActiveReader();
      setErrorNotice("空ファイル（0 B）は読み込めません。");
      return;
    }
    if (selectedFile.size > HDR_SINGLE_MAX_UTF8_BYTES) {
      abortActiveReader();
      setErrorNotice(
        `ファイルサイズが上限（${HDR_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
      );
      return;
    }

    abortActiveReader();
    const myGen = readerGenRef.current;
    const myProjectId = projectIdRef.current;
    const reader = new FileReader();
    activeReaderRef.current = { reader, token: myGen, projectId: myProjectId };

    const isStillCurrent = () =>
      mountedRef.current &&
      openRef.current &&
      !isParentLockedRef.current &&
      !isProtectedRef.current &&
      readerGenRef.current === myGen &&
      projectIdRef.current === myProjectId &&
      activeReaderRef.current?.reader === reader;

    reader.onload = () => {
      if (selfAbortedReaders.has(reader) || !isStillCurrent()) return;
      activeReaderRef.current = null;
      const result = reader.result;
      if (typeof result !== "string") {
        setErrorNotice("ファイルの読み込み結果が文字列ではありません。");
        return;
      }
      if (result.length === 0 || measureUtf8Bytes(result) > HDR_SINGLE_MAX_UTF8_BYTES) {
        setErrorNotice("読み込み後の JSON サイズが上限を超えているか空です。");
        return;
      }
      setImportText(result);
      const parsed = importHdrPackJson(result);
      if (!parsed.ok) {
        setErrorNotice(parsed.error);
        return;
      }
      openConfirmModal({
        kind: "import_json",
        title: "ファイルから HDR 合成パックを取り込み",
        description: `「${parsed.config.jobLabel}」（${parsed.config.bracketCount}枚 ±${parsed.config.evStep.toFixed(1)}EV）で現在の設定を上書きします。よろしいですか？`,
        confirmLabel: "取り込んで上書き",
        pendingConfig: parsed.config,
      });
    };

    reader.onerror = () => {
      if (selfAbortedReaders.has(reader) || !isStillCurrent()) return;
      activeReaderRef.current = null;
      setErrorNotice("JSON ファイルの読み込み中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (selfAbortedReaders.has(reader) || !isStillCurrent()) return;
      activeReaderRef.current = null;
      setErrorNotice("JSON ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(selectedFile, "utf-8");
    } catch {
      if (activeReaderRef.current?.reader === reader) activeReaderRef.current = null;
      setErrorNotice("ファイルの読み取り開始に失敗しました。");
    }
  };

  // Exactly ONE role="alert" rendered exclusively with role="status"
  const alertText = isProtected
    ? (quarantineReason ?? "保存データが破損または隔離されています。")
    : notice?.tone === "error"
      ? notice.text
      : lastError;
  const hasActiveAlert = Boolean(alertText);
  const statusText = !hasActiveAlert && notice?.tone === "info" ? notice.text : null;

  // Live SVG geometry (using theme.css tokens only)
  const curvePlotX = 28;
  const curvePlotY = 14;
  const curvePlotW = HDR_CURVE_SVG_WIDTH - 42;
  const curvePlotH = HDR_CURVE_SVG_HEIGHT - 38;
  const curvePathD = useMemo(
    () => buildToneCurvePathData(evaluation, curvePlotX, curvePlotY, curvePlotW, curvePlotH),
    [evaluation, curvePlotW, curvePlotH],
  );

  const statusToneClass =
    evaluation.status === "pass"
      ? "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : evaluation.status === "warn"
        ? "border-[var(--status-warn)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--status-danger)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";

  const auditBars = [
    {
      key: "ghost",
      label: "ゴースト残存",
      value: evaluation.residualGhostPct,
      warn: HDR_THRESHOLD_GHOST_WARN,
      fail: HDR_THRESHOLD_GHOST_FAIL,
    },
    {
      key: "halo",
      label: "縁ハロ危険",
      value: evaluation.haloRiskPct,
      warn: HDR_THRESHOLD_HALO_WARN,
      fail: HDR_THRESHOLD_HALO_FAIL,
    },
    {
      key: "clip",
      label: "白飛び率",
      value: evaluation.highlightClipPct,
      warn: HDR_THRESHOLD_CLIP_WARN,
      fail: HDR_THRESHOLD_CLIP_FAIL,
    },
    {
      key: "crush",
      label: "暗部潰れ率",
      value: evaluation.shadowCrushPct,
      warn: HDR_THRESHOLD_CRUSH_WARN,
      fail: HDR_THRESHOLD_CRUSH_FAIL,
    },
  ] as const;

  const auditBarX = 82;
  const auditBarW = HDR_AUDIT_SVG_WIDTH - 134;

  return (
    <div
      data-testid="hdr-bracket-merge-studio"
      className="mt-2 min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[var(--text-primary)]"
    >
      {/* Header / Collapsible Trigger */}
      <div className="flex min-w-0 items-center justify-between gap-1.5">
        <button
          type="button"
          data-testid="hdr-bracket-merge-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onKeyDown={handleGuardKeyDown}
          onBlur={handleClearKeyBlock}
          onPointerDown={handleClearKeyBlock}
          onClick={(ev) => {
            if (consumeBlockedKeyClick(ev.currentTarget)) return;
            setOpen((v) => !v);
          }}
          className="flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="min-w-0 break-words">HDR ブラケット合成・トーン圧縮スタジオ</span>
          <span
            data-testid="hdr-bracket-merge-header-status"
            className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${statusToneClass}`}
          >
            {hdrStatusLabel(evaluation.status)} {evaluation.mergedDynamicRangeStops.toFixed(1)}段
          </span>
        </button>
      </div>

      {/* Always-visible single role="alert" (exclusive with role="status") */}
      {hasActiveAlert && (
        <div
          id={alertId}
          role="alert"
          data-testid="hdr-bracket-merge-alert"
          className="space-y-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <p className="break-words">{alertText}</p>
          {isProtected && (
            <button
              type="button"
              data-testid="hdr-bracket-merge-open-recovery-btn"
              onKeyDown={handleGuardKeyDown}
              onBlur={handleClearKeyBlock}
              onPointerDown={handleClearKeyBlock}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev.currentTarget)) return;
                openConfirmModal({
                  kind: isTopLevelCorrupted ? "clear_top_level" : "clear_quarantine",
                  title: isTopLevelCorrupted ? "破損データの初期化" : "隔離の解除と復旧",
                  description: isTopLevelCorrupted
                    ? "破損した保存領域を初期化し、この作品の HDR 合成設定を既定値へ戻します。よろしいですか？"
                    : "この作品の隔離状態を解除し、既定値へ復旧します。他作品のデータは変更しません。",
                  confirmLabel: isTopLevelCorrupted ? "初期化して復旧" : "隔離を解除",
                });
              }}
              className={BTN_DANGER}
            >
              {isTopLevelCorrupted ? "破損データを初期化…" : "隔離を解除…"}
            </button>
          )}
        </div>
      )}

      {!hasActiveAlert && statusText && (
        <div
          id={statusId}
          role="status"
          data-testid="hdr-bracket-merge-status"
          className="block rounded-[2px] border border-[var(--status-ok)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusText}
        </div>
      )}

      {/* Collapsible Studio Body */}
      {open && (
        <div
          id={bodyId}
          data-testid="hdr-bracket-merge-panel"
          className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] pt-2"
        >
          {/* Quick History / Reset Row */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={isEditLocked || snap.undoCount === 0}
              data-testid="hdr-undo-btn"
              onKeyDown={handleGuardKeyDown}
              onBlur={handleClearKeyBlock}
              onPointerDown={handleClearKeyBlock}
              onClick={handleUndo}
              className={BTN_NEUTRAL}
            >
              戻す ({snap.undoCount})
            </button>
            <button
              type="button"
              disabled={isEditLocked || snap.redoCount === 0}
              data-testid="hdr-redo-btn"
              onKeyDown={handleGuardKeyDown}
              onBlur={handleClearKeyBlock}
              onPointerDown={handleClearKeyBlock}
              onClick={handleRedo}
              className={BTN_NEUTRAL}
            >
              進む ({snap.redoCount})
            </button>
            <button
              type="button"
              disabled={isEditLocked}
              data-testid="hdr-reset-btn"
              onKeyDown={handleGuardKeyDown}
              onBlur={handleClearKeyBlock}
              onPointerDown={handleClearKeyBlock}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                openConfirmModal({
                  kind: "reset",
                  title: "HDR 合成設定を初期化",
                  description: "現在のパラメータを初期見本（建築内観 3枚 ±2EV ACES）へ戻します。",
                  confirmLabel: "初期化する",
                });
              }}
              className={BTN_NEUTRAL}
            >
              初期化
            </button>
          </div>

          {/* 6 Pro Presets & Job Label */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <label className="block space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>プロ合成見本（6種）</span>
              <select
                data-testid="hdr-sample-select"
                value={config.sampleId}
                disabled={isEditLocked}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onChange={handleSelectSample}
                className={SELECT_BASE}
              >
                {HDR_SAMPLES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>案件ラベル</span>
              <input
                id={jobLabelId}
                type="text"
                data-testid="hdr-job-label-input"
                value={drafts.jobLabel}
                disabled={isEditLocked}
                aria-invalid={invalidField === "jobLabel" ? true : undefined}
                aria-describedby={
                  invalidField === "jobLabel" && hasActiveAlert ? alertId : undefined
                }
                onChange={(e) => handleLabelChange(e.currentTarget.value)}
                className={INPUT_BASE}
              />
            </label>
          </div>

          {/* Bracket Exposure & Tone Map Controls */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>ブラケット枚数</span>
                <select
                  data-testid="hdr-bracket-count-select"
                  value={config.bracketCount}
                  disabled={isEditLocked}
                  onKeyDown={handleGuardKeyDown}
                  onBlur={handleClearKeyBlock}
                  onPointerDown={handleClearKeyBlock}
                  onChange={handleSelectBracketCount}
                  className={SELECT_BASE}
                >
                  <option value={3}>3 枚</option>
                  <option value={5}>5 枚</option>
                </select>
              </label>

              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>露出段差 (EV)</span>
                <input
                  id={evStepId}
                  type="number"
                  step={0.1}
                  min={HDR_EV_STEP_MIN}
                  max={HDR_EV_STEP_MAX}
                  data-testid="hdr-ev-step-input"
                  value={drafts.evStep}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "evStep" ? true : undefined}
                  aria-describedby={
                    invalidField === "evStep" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "evStep",
                      e.currentTarget.value,
                      HDR_EV_STEP_MIN,
                      HDR_EV_STEP_MAX,
                      "露出段差 (EV)",
                      "evStep",
                      2,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>基準DR (段)</span>
                <input
                  id={sensorStopsId}
                  type="number"
                  step={0.5}
                  min={HDR_SENSOR_STOPS_MIN}
                  max={HDR_SENSOR_STOPS_MAX}
                  data-testid="hdr-sensor-stops-input"
                  value={drafts.baseSensorStops}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "baseSensorStops" ? true : undefined}
                  aria-describedby={
                    invalidField === "baseSensorStops" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "baseSensorStops",
                      e.currentTarget.value,
                      HDR_SENSOR_STOPS_MIN,
                      HDR_SENSOR_STOPS_MAX,
                      "基準センサーラチチュード",
                      "baseSensorStops",
                      1,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>

              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>トーン圧縮方式</span>
                <select
                  data-testid="hdr-tonemap-select"
                  value={config.toneMapMode}
                  disabled={isEditLocked}
                  onKeyDown={handleGuardKeyDown}
                  onBlur={handleClearKeyBlock}
                  onPointerDown={handleClearKeyBlock}
                  onChange={handleSelectToneMode}
                  className={SELECT_BASE}
                >
                  {HDR_TONE_MAP_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.shortLabel}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>白点 (Reinhard)</span>
                <input
                  id={whitePointId}
                  type="number"
                  step={0.5}
                  min={HDR_WHITE_POINT_MIN}
                  max={HDR_WHITE_POINT_MAX}
                  data-testid="hdr-white-point-input"
                  value={drafts.whitePointLinear}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "whitePointLinear" ? true : undefined}
                  aria-describedby={
                    invalidField === "whitePointLinear" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "whitePointLinear",
                      e.currentTarget.value,
                      HDR_WHITE_POINT_MIN,
                      HDR_WHITE_POINT_MAX,
                      "ホワイトポイント",
                      "whitePointLinear",
                      2,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>

              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>局所コントラスト</span>
                <input
                  id={localContrastId}
                  type="number"
                  step={0.05}
                  min={HDR_LOCAL_CONTRAST_MIN}
                  max={HDR_LOCAL_CONTRAST_MAX}
                  data-testid="hdr-local-contrast-input"
                  value={drafts.localContrastStrength}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "localContrastStrength" ? true : undefined}
                  aria-describedby={
                    invalidField === "localContrastStrength" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "localContrastStrength",
                      e.currentTarget.value,
                      HDR_LOCAL_CONTRAST_MIN,
                      HDR_LOCAL_CONTRAST_MAX,
                      "局所コントラスト",
                      "localContrastStrength",
                      2,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>コント重み</span>
                <input
                  id={contrastWId}
                  type="number"
                  step={0.1}
                  min={HDR_WEIGHT_MIN}
                  max={HDR_WEIGHT_MAX}
                  data-testid="hdr-contrast-weight-input"
                  value={drafts.contrastWeight}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "contrastWeight" ? true : undefined}
                  aria-describedby={
                    invalidField === "contrastWeight" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "contrastWeight",
                      e.currentTarget.value,
                      HDR_WEIGHT_MIN,
                      HDR_WEIGHT_MAX,
                      "コントラスト重み",
                      "contrastWeight",
                      2,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>彩度重み</span>
                <input
                  id={satWId}
                  type="number"
                  step={0.1}
                  min={HDR_WEIGHT_MIN}
                  max={HDR_WEIGHT_MAX}
                  data-testid="hdr-saturation-weight-input"
                  value={drafts.saturationWeight}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "saturationWeight" ? true : undefined}
                  aria-describedby={
                    invalidField === "saturationWeight" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "saturationWeight",
                      e.currentTarget.value,
                      HDR_WEIGHT_MIN,
                      HDR_WEIGHT_MAX,
                      "彩度重み",
                      "saturationWeight",
                      2,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>露光重み</span>
                <input
                  id={wellExpWId}
                  type="number"
                  step={0.1}
                  min={HDR_WEIGHT_MIN}
                  max={HDR_WEIGHT_MAX}
                  data-testid="hdr-well-exposed-weight-input"
                  value={drafts.wellExposedWeight}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "wellExposedWeight" ? true : undefined}
                  aria-describedby={
                    invalidField === "wellExposedWeight" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "wellExposedWeight",
                      e.currentTarget.value,
                      HDR_WEIGHT_MIN,
                      HDR_WEIGHT_MAX,
                      "適正露光重み",
                      "wellExposedWeight",
                      2,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>暗部持ち上げ%</span>
                <input
                  id={shadowLiftId}
                  type="number"
                  step={5}
                  min={HDR_PCT_MIN}
                  max={HDR_PCT_MAX}
                  data-testid="hdr-shadow-lift-input"
                  value={drafts.shadowLiftPct}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "shadowLiftPct" ? true : undefined}
                  aria-describedby={
                    invalidField === "shadowLiftPct" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "shadowLiftPct",
                      e.currentTarget.value,
                      HDR_PCT_MIN,
                      HDR_PCT_MAX,
                      "シャドウ持ち上げ",
                      "shadowLiftPct",
                      0,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>明部抑え%</span>
                <input
                  id={highlightRollId}
                  type="number"
                  step={5}
                  min={HDR_PCT_MIN}
                  max={HDR_PCT_MAX}
                  data-testid="hdr-highlight-rolloff-input"
                  value={drafts.highlightRollOffPct}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "highlightRollOffPct" ? true : undefined}
                  aria-describedby={
                    invalidField === "highlightRollOffPct" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "highlightRollOffPct",
                      e.currentTarget.value,
                      HDR_PCT_MIN,
                      HDR_PCT_MAX,
                      "ハイライトロールオフ",
                      "highlightRollOffPct",
                      0,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>被写体動き量%</span>
                <input
                  id={motionId}
                  type="number"
                  step={5}
                  min={HDR_PCT_MIN}
                  max={HDR_PCT_MAX}
                  data-testid="hdr-motion-level-input"
                  value={drafts.sceneMotionLevelPct}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "sceneMotionLevelPct" ? true : undefined}
                  aria-describedby={
                    invalidField === "sceneMotionLevelPct" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "sceneMotionLevelPct",
                      e.currentTarget.value,
                      HDR_PCT_MIN,
                      HDR_PCT_MAX,
                      "被写体動き量",
                      "sceneMotionLevelPct",
                      0,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>ゴースト除去%</span>
                <input
                  id={deghostId}
                  type="number"
                  step={5}
                  min={HDR_PCT_MIN}
                  max={HDR_PCT_MAX}
                  data-testid="hdr-deghost-strength-input"
                  value={drafts.deghostStrengthPct}
                  disabled={isEditLocked}
                  aria-invalid={invalidField === "deghostStrengthPct" ? true : undefined}
                  aria-describedby={
                    invalidField === "deghostStrengthPct" && hasActiveAlert ? alertId : undefined
                  }
                  onChange={(e) =>
                    commitNumericField(
                      "deghostStrengthPct",
                      e.currentTarget.value,
                      HDR_PCT_MIN,
                      HDR_PCT_MAX,
                      "動体ゴースト除去強度",
                      "deghostStrengthPct",
                      0,
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>
          </div>

          {/* Summary Metrics */}
          <div
            data-testid="hdr-metrics-summary"
            className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[10px] tabular-nums"
          >
            <div className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">総合成 DR</div>
              <div
                data-testid="hdr-metric-dr"
                className="font-mono font-semibold text-[var(--text-primary)]"
              >
                {evaluation.mergedDynamicRangeStops.toFixed(1)} 段
              </div>
            </div>
            <div className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">ゴースト残存</div>
              <div
                data-testid="hdr-metric-ghost"
                className="font-mono font-semibold text-[var(--text-primary)]"
              >
                {evaluation.residualGhostPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">縁ハロ危険度</div>
              <div
                data-testid="hdr-metric-halo"
                className="font-mono font-semibold text-[var(--text-primary)]"
              >
                {evaluation.haloRiskPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">EV 被覆 / 欠落</div>
              <div
                data-testid="hdr-metric-ev-span"
                className="font-mono font-semibold text-[var(--text-primary)]"
              >
                {evaluation.evSpanStops.toFixed(1)}EV / {evaluation.evSpanGaps}区間
              </div>
            </div>
          </div>

          {/* SVG 1: 16 EV Tone Compression Curve & Per-Bracket Gaussian Weights */}
          <div className="min-w-0 space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              トーン圧縮カーブ＆露光重み帯（0〜16 Linear）
            </div>
            <svg
              data-testid="hdr-tone-curve-svg"
              viewBox={`0 0 ${HDR_CURVE_SVG_WIDTH} ${HDR_CURVE_SVG_HEIGHT}`}
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label="トーン圧縮カーブと各ブラケット適正露光ガウス重み帯"
            >
              <rect
                x={curvePlotX}
                y={curvePlotY}
                width={curvePlotW}
                height={curvePlotH}
                fill="var(--bg-panel)"
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              {evaluation.bracketProfiles.map((bp, idx) => (
                <path
                  key={bp.label}
                  data-testid={`hdr-bracket-weight-path-${idx}`}
                  d={buildBracketWeightPathData(bp, curvePlotX, curvePlotY, curvePlotW, curvePlotH)}
                  fill="none"
                  stroke={BRACKET_STROKE_VARS[idx % BRACKET_STROKE_VARS.length]}
                  strokeWidth="1.2"
                />
              ))}
              <path
                data-testid="hdr-tone-curve-path"
                d={curvePathD}
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth="2.2"
              />
              <text
                x={curvePlotX}
                y={HDR_CURVE_SVG_HEIGHT - 8}
                fill="var(--text-muted)"
                fontSize="10"
              >
                0
              </text>
              <text
                x={curvePlotX + curvePlotW / 2}
                y={HDR_CURVE_SVG_HEIGHT - 8}
                textAnchor="middle"
                fill="var(--text-secondary)"
                fontSize="10"
              >
                Linear Input (
                {evaluation.evOffsets.map((e) => (e > 0 ? `+${e}` : `${e}`)).join("/")})
              </text>
              <text
                x={curvePlotX + curvePlotW}
                y={HDR_CURVE_SVG_HEIGHT - 8}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
              >
                16
              </text>
            </svg>
          </div>

          {/* SVG 2: Bracket EV Coverage & Ghost / Halo / Clip / Crush Audit Bars */}
          <div className="min-w-0 space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span className="font-semibold text-[var(--text-secondary)]">品質監査バー図</span>
              <span
                data-testid="hdr-audit-verdict-badge"
                className={`rounded-[2px] border px-1.5 py-0.5 font-semibold ${statusToneClass}`}
              >
                {hdrStatusLabel(evaluation.status)}
              </span>
            </div>
            <svg
              data-testid="hdr-audit-bars-svg"
              viewBox={`0 0 ${HDR_AUDIT_SVG_WIDTH} ${HDR_AUDIT_SVG_HEIGHT}`}
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label="ゴースト残存・縁ハロ・白飛び・暗部潰れ監査バー図"
            >
              {auditBars.map((bar, idx) => {
                const y = 18 + idx * 30;
                const fillVar =
                  bar.value >= bar.fail
                    ? "var(--status-danger)"
                    : bar.value >= bar.warn
                      ? "var(--status-warn)"
                      : "var(--status-ok)";
                const fillW = Math.max(0, Math.min(auditBarW, (bar.value / 100) * auditBarW));
                const warnX = auditBarX + (bar.warn / 100) * auditBarW;
                const failX = auditBarX + (bar.fail / 100) * auditBarW;
                return (
                  <g key={bar.key}>
                    <text x="8" y={y + 11} fill="var(--text-secondary)" fontSize="10">
                      {bar.label}
                    </text>
                    <rect
                      x={auditBarX}
                      y={y + 2}
                      width={auditBarW}
                      height="11"
                      rx="2"
                      fill="var(--meter-track-bg)"
                      stroke="var(--border-default)"
                      strokeWidth="0.7"
                    />
                    <rect
                      data-testid={`hdr-audit-bar-${bar.key}`}
                      x={auditBarX}
                      y={y + 2}
                      width={fillW.toFixed(1)}
                      height="11"
                      rx="2"
                      fill={fillVar}
                    />
                    <line
                      x1={warnX.toFixed(1)}
                      y1={y}
                      x2={warnX.toFixed(1)}
                      y2={y + 15}
                      stroke="var(--status-warn)"
                      strokeWidth="1"
                      strokeDasharray="2 1"
                    />
                    <line
                      x1={failX.toFixed(1)}
                      y1={y}
                      x2={failX.toFixed(1)}
                      y2={y + 15}
                      stroke="var(--status-danger)"
                      strokeWidth="1"
                      strokeDasharray="2 1"
                    />
                    <text
                      x={HDR_AUDIT_SVG_WIDTH - 8}
                      y={y + 11}
                      textAnchor="end"
                      fill="var(--text-primary)"
                      fontSize="10"
                    >
                      {bar.value.toFixed(1)}%
                    </text>
                  </g>
                );
              })}
              <text x="8" y={HDR_AUDIT_SVG_HEIGHT - 8} fill="var(--text-muted)" fontSize="10">
                被覆 {evaluation.evSpanStops.toFixed(1)} EV（基準{" "}
                {config.baseSensorStops.toFixed(1)}段 → 合成{" "}
                {evaluation.mergedDynamicRangeStops.toFixed(1)}段）
              </text>
            </svg>
            <ul className="space-y-0.5 pl-3 text-[10px] text-[var(--text-secondary)]">
              {evaluation.reasons.map((r) => (
                <li key={r} className="list-disc break-words">
                  {r}
                </li>
              ))}
            </ul>
          </div>

          {/* 4-Format Export & Strict JSON Import */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              4 形式書き出し＆JSON 再読み込み
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={isEditLocked}
                data-testid="hdr-export-json-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                  triggerDownload(
                    exportHdrMergeJson(config, projectId ?? "default"),
                    "application/json;charset=utf-8",
                    "hdr-bracket-merge.json",
                    "JSON HDR 合成パックを書き出しました。",
                  );
                }}
                className={BTN_ACCENT}
              >
                JSON 書出
              </button>
              <button
                type="button"
                disabled={isEditLocked}
                data-testid="hdr-export-csv-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                  triggerDownload(
                    exportHdrMergeCsv(config, projectId ?? "default"),
                    "text/csv;charset=utf-8",
                    "hdr-bracket-merge.csv",
                    "CSV ブラケット計測表を書き出しました。",
                  );
                }}
                className={BTN_NEUTRAL}
              >
                CSV 書出
              </button>
              <button
                type="button"
                disabled={isEditLocked}
                data-testid="hdr-export-md-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                  triggerDownload(
                    exportHdrMergeMarkdown(config, projectId ?? "default"),
                    "text/markdown;charset=utf-8",
                    "hdr-bracket-merge.md",
                    "Markdown 合成仕様書を書き出しました。",
                  );
                }}
                className={BTN_NEUTRAL}
              >
                MD 書出
              </button>
              <button
                type="button"
                disabled={isEditLocked}
                data-testid="hdr-export-svg-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                  triggerDownload(
                    exportHdrMergeSvg(config, projectId ?? "default"),
                    "image/svg+xml;charset=utf-8",
                    "hdr-bracket-merge.svg",
                    "SVG 図版を書き出しました。",
                  );
                }}
                className={BTN_NEUTRAL}
              >
                SVG 書出
              </button>
            </div>

            <textarea
              data-testid="hdr-import-textarea"
              aria-label="HDR 合成パック JSON"
              rows={3}
              value={importText}
              disabled={isEditLocked}
              onChange={(e) => setImportText(e.currentTarget.value)}
              placeholder="取り込む HDR 合成パック JSON を貼り付け"
              className={`${INPUT_BASE} resize-y font-timecode`}
            />

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={isEditLocked || !importText.trim()}
                data-testid="hdr-import-apply-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                  handleImportTextPreview();
                }}
                className={BTN_ACCENT}
              >
                JSON を検証して取込
              </button>
              <button
                type="button"
                disabled={isEditLocked}
                data-testid="hdr-import-file-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget) || isEditLocked) return;
                  fileInputRef.current?.click();
                }}
                className={BTN_NEUTRAL}
              >
                ファイル読込
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="hdr-import-file-input"
                aria-label="HDR 合成パック JSON ファイル"
                disabled={isEditLocked}
                onChange={handleFileChange}
                className="hidden"
              />
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal (always rendered outside collapsible container) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={confirmAction.title}
          data-testid="hdr-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
        >
          <div className="w-full max-w-[320px] space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[var(--text-primary)]">
            <h3 className="text-[12px] font-semibold">{confirmAction.title}</h3>
            <p className="break-words text-[10px] text-[var(--text-secondary)]">
              {confirmAction.description}
            </p>
            <div className="flex items-center justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="hdr-confirm-cancel-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev.currentTarget)) return;
                  closeConfirmModal();
                }}
                className={BTN_NEUTRAL}
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={isParentLocked}
                data-testid="hdr-confirm-ok-btn"
                onKeyDown={handleGuardKeyDown}
                onBlur={handleClearKeyBlock}
                onPointerDown={handleClearKeyBlock}
                onClick={handleConfirmExecute}
                className={BTN_DANGER}
              >
                {confirmAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
