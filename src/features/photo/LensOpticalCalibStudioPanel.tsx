import {
  AlertTriangle,
  Aperture,
  ChevronDown,
  ChevronRight,
  Download,
  Redo2,
  RotateCcw,
  ShieldAlert,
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
import {
  hasActiveModalEscapeHandler,
  isImeComposingKeyEvent,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import {
  ANAMORPHIC_DESQUEEZE_STEPS,
  buildDistortionGridGeometry,
  buildOpticalScopeKey,
  buildVignetteCurvePoints,
  computeLensOpticalMetrics,
  DARK_OPTICAL_SVG_PALETTE,
  exportOpticalCalibCsv,
  exportOpticalCalibJson,
  exportOpticalCalibMarkdown,
  exportOpticalCalibSvg,
  LENS_OPTICAL_MAX_PACK_BYTES,
  LENS_OPTICAL_NUMERIC_KEYS,
  LENS_OPTICAL_PARAM_SPECS,
  LENS_OPTICAL_PRESETS,
  type LensOpticalCalibConfig,
  type LensOpticalNumericKey,
  type LensOpticalPackPayload,
  type LensOpticalPresetId,
  LIGHT_OPTICAL_SVG_PALETTE,
  parseAndValidateOpticalPackJson,
  utf8ByteLength,
  validateOpticalNumericParam,
} from "./lensOpticalCalibEngine";
import {
  lensOpticalCalibActions,
  useLensOpticalScope,
  useLensOpticalStoreMeta,
} from "./lensOpticalCalibStore";

export interface LensOpticalCalibStudioPanelProps {
  scopeKey?: string;
  canvasWidth: number;
  canvasHeight: number;
  disabled?: boolean;
  defaultOpen?: boolean;
}

type ConfirmAction =
  | { readonly kind: "restore_defaults"; readonly scopeKey: string }
  | {
      readonly kind: "import_apply";
      readonly scopeKey: string;
      readonly payload: LensOpticalPackPayload;
    }
  | { readonly kind: "clear_quarantine"; readonly scopeKey: string }
  | { readonly kind: "clear_top_corruption"; readonly scopeKey: string };

interface PendingBlobEntry {
  readonly url: string;
  readonly timer: ReturnType<typeof setTimeout> | null;
}

const BLOB_REVOKE_GRACE_MS = 1000;

const DISABLED_CONTROL_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function formatNumberDraft(key: LensOpticalNumericKey, value: number): string {
  const spec = LENS_OPTICAL_PARAM_SPECS[key];
  return Number.isFinite(value) ? value.toFixed(spec.decimals) : "0";
}

function buildDraftRecord(config: LensOpticalCalibConfig): Record<LensOpticalNumericKey, string> {
  const out = {} as Record<LensOpticalNumericKey, string>;
  for (const key of LENS_OPTICAL_NUMERIC_KEYS) {
    out[key] = formatNumberDraft(key, config[key]);
  }
  return out;
}

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (url.length === 0 || !url.startsWith("blob:") || /\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function isBlockedActivationKey(ev: ReactKeyboardEvent<HTMLButtonElement>): boolean {
  if (ev.key !== "Enter" && ev.key !== " ") return false;
  return Boolean(isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey);
}

function detectLightThemeActive(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.getAttribute("data-theme") === "light";
}

function formatMetric(value: number, digits: number, suffix = ""): string {
  if (!Number.isFinite(value)) return "—";
  return `${value === 0 ? (0).toFixed(digits) : value.toFixed(digits)}${suffix}`;
}

export function LensOpticalCalibStudioPanel({
  scopeKey: rawScopeKey,
  canvasWidth,
  canvasHeight,
  disabled = false,
  defaultOpen = false,
}: LensOpticalCalibStudioPanelProps) {
  const headingId = useId();
  const modalTitleId = useId();
  const fileInputId = useId();
  const autoCropId = useId();

  const scopeKey = useMemo(
    () => buildOpticalScopeKey(rawScopeKey ?? "default", "optical-calib"),
    [rawScopeKey],
  );
  const snapshot = useLensOpticalScope(scopeKey);
  const meta = useLensOpticalStoreMeta();

  const [expanded, setExpanded] = useState(defaultOpen);
  const [drafts, setDrafts] = useState<Record<LensOpticalNumericKey, string>>(() =>
    buildDraftRecord(snapshot.config),
  );
  const [notice, setNotice] = useState<{
    readonly tone: "info" | "alert";
    readonly text: string;
  } | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortRef = useRef(false);
  const pendingBlobsRef = useRef<PendingBlobEntry[]>([]);
  const executedTokensRef = useRef(new WeakSet<ConfirmAction>());
  const skipBlurKeyRef = useRef<LensOpticalNumericKey | null>(null);
  const prevScopeKeyRef = useRef(scopeKey);
  const prevProtectedRef = useRef(meta.storageCorrupted || snapshot.quarantined);
  const confirmActionRef = useRef<ConfirmAction | null>(null);
  confirmActionRef.current = confirmAction;

  const isProtected = meta.storageCorrupted || snapshot.quarantined;
  const lockedScope = disabled || isProtected;

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    if (reader) {
      activeReaderRef.current = null;
      selfAbortRef.current = true;
      try {
        reader.abort();
      } catch {
        // Ignore abort errors from already-completed readers
      } finally {
        selfAbortRef.current = false;
      }
    }
  }, []);

  const revokeAllPendingBlobs = useCallback(() => {
    const entries = pendingBlobsRef.current;
    pendingBlobsRef.current = [];
    for (const entry of entries) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(entry.url);
        }
      } catch {
        // Ignore revoke failures
      }
    }
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortActiveReader();
      revokeAllPendingBlobs();
    };
  }, [abortActiveReader, revokeAllPendingBlobs]);

  // Scope switch: sync drafts, abort active FileReader, close body-only confirm modals
  useEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      abortActiveReader();
      setDrafts(buildDraftRecord(snapshot.config));
      setNotice(null);
      setConfirmAction((prev) =>
        prev && (prev.kind === "clear_top_corruption" || prev.kind === "clear_quarantine")
          ? prev.kind === "clear_top_corruption"
            ? prev
            : null
          : null,
      );
    } else {
      setDrafts(buildDraftRecord(snapshot.config));
    }
  }, [scopeKey, snapshot.config, abortActiveReader]);

  const lockedScopeRef = useRef(lockedScope);
  lockedScopeRef.current = lockedScope;

  // Auto-close body-only confirm modal when collapse, disabled, or protection state changes
  useEffect(() => {
    const protectedChanged = prevProtectedRef.current !== isProtected;
    prevProtectedRef.current = isProtected;

    if (!expanded || disabled || isProtected) {
      abortActiveReader();
    }
    if (!expanded) {
      setConfirmAction((prev) =>
        prev && (prev.kind === "clear_quarantine" || prev.kind === "clear_top_corruption")
          ? prev
          : null,
      );
    }
    if (protectedChanged) {
      setConfirmAction((prev) =>
        prev && (prev.kind === "restore_defaults" || prev.kind === "import_apply") ? null : prev,
      );
    }
    if (disabled) {
      setConfirmAction((prev) =>
        prev && (prev.kind === "restore_defaults" || prev.kind === "import_apply") ? null : prev,
      );
    }
  }, [expanded, disabled, isProtected, abortActiveReader]);

  // LIFO Escape handler registered ONLY while a confirm modal is visible
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  const metrics = useMemo(
    () => computeLensOpticalMetrics(snapshot.config, canvasWidth, canvasHeight),
    [snapshot.config, canvasWidth, canvasHeight],
  );
  const gridGeo = useMemo(
    () => buildDistortionGridGeometry(snapshot.config, 224, 126),
    [snapshot.config],
  );
  const curvePts = useMemo(() => {
    const aspect =
      Number.isFinite(canvasWidth) &&
      canvasWidth > 0 &&
      Number.isFinite(canvasHeight) &&
      canvasHeight > 0
        ? canvasWidth / canvasHeight
        : 16 / 9;
    return buildVignetteCurvePoints(snapshot.config, aspect, 224, 78);
  }, [snapshot.config, canvasWidth, canvasHeight]);

  const curvePathD = useMemo(
    () => curvePts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x},${p.y}`).join(" "),
    [curvePts],
  );

  // Single role="alert" source inside the entire studio panel
  const alertBannerText = useMemo(() => {
    if (meta.storageCorrupted) {
      return meta.lastError ?? "保存データが破損しているため保護モードで起動しました。";
    }
    if (snapshot.quarantined) {
      return snapshot.quarantineReason ?? "このスコープの保存データが隔離保護されています。";
    }
    if (notice?.tone === "alert") {
      return notice.text;
    }
    return null;
  }, [
    meta.storageCorrupted,
    meta.lastError,
    snapshot.quarantined,
    snapshot.quarantineReason,
    notice,
  ]);

  const guardButtonEvent = (
    ev: ReactMouseEvent<HTMLButtonElement> | ReactKeyboardEvent<HTMLButtonElement>,
    blocked: boolean,
  ): boolean => {
    if ("key" in ev && isBlockedActivationKey(ev)) {
      ev.preventDefault();
      return false;
    }
    if (blocked || ev.currentTarget.disabled) {
      return false;
    }
    return true;
  };

  const handleToggleExpanded = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (ev.currentTarget.disabled) return;
    setExpanded((prev) => !prev);
  };

  const handlePresetClick = (
    presetId: LensOpticalPresetId,
    ev: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    if (!guardButtonEvent(ev, lockedScope)) return;
    const res = lensOpticalCalibActions.applyPreset(scopeKey, presetId);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    setNotice({ tone: "info", text: `レンズ見本「${res.value.label}」を適用しました。` });
  };

  const handleDesqueezeStep = (factor: number, ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (!guardButtonEvent(ev, lockedScope)) return;
    const res = lensOpticalCalibActions.updateParam(scopeKey, "anamorphicDesqueeze", factor);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    setNotice({
      tone: "info",
      text: `アナモルフィック復元倍率を ${factor.toFixed(2)}x に設定しました。`,
    });
  };

  const handleAutoCropToggle = (ev: ChangeEvent<HTMLInputElement>) => {
    if (lockedScope) return;
    const res = lensOpticalCalibActions.updateAutoCrop(scopeKey, ev.target.checked);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    setNotice({
      tone: "info",
      text: ev.target.checked
        ? "自動安全クロップを有効にしました。"
        : "自動安全クロップを無効にしました。",
    });
  };

  const handleSliderChange = (key: LensOpticalNumericKey, ev: ChangeEvent<HTMLInputElement>) => {
    if (lockedScope) return;
    const res = lensOpticalCalibActions.updateParam(scopeKey, key, ev.target.value);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    if (notice?.tone === "alert") {
      setNotice(null);
    }
  };

  const commitDraftValue = (key: LensOpticalNumericKey) => {
    if (skipBlurKeyRef.current === key) {
      skipBlurKeyRef.current = null;
      return;
    }
    const raw = drafts[key];
    if (lockedScope) {
      setDrafts((prev) => ({
        ...prev,
        [key]: formatNumberDraft(key, snapshot.config[key]),
      }));
      return;
    }
    const numRes = validateOpticalNumericParam(key, raw);
    if (!numRes.ok) {
      setDrafts((prev) => ({
        ...prev,
        [key]: formatNumberDraft(key, snapshot.config[key]),
      }));
      // Clear stale alert on blur restoration per scenario 1
      setNotice((prev) => (prev?.tone === "alert" ? null : prev));
      return;
    }
    if (numRes.value === snapshot.config[key]) {
      setDrafts((prev) => ({
        ...prev,
        [key]: formatNumberDraft(key, snapshot.config[key]),
      }));
      setNotice((prev) => (prev?.tone === "alert" ? null : prev));
      return;
    }
    const res = lensOpticalCalibActions.updateParam(scopeKey, key, numRes.value);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      setDrafts((prev) => ({
        ...prev,
        [key]: formatNumberDraft(key, snapshot.config[key]),
      }));
      return;
    }
    setNotice((prev) => (prev?.tone === "alert" ? null : prev));
  };

  const handleNumberKeyDown = (
    key: LensOpticalNumericKey,
    ev: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (isImeComposingKeyEvent(ev)) return;
    if (ev.key === "Escape") {
      // When a modal is open, let the shared Escape handler take priority
      if (hasActiveModalEscapeHandler()) return;
      ev.preventDefault();
      skipBlurKeyRef.current = key;
      setDrafts((prev) => ({
        ...prev,
        [key]: formatNumberDraft(key, snapshot.config[key]),
      }));
      setNotice((prev) => (prev?.tone === "alert" ? null : prev));
      ev.currentTarget.blur();
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      commitDraftValue(key);
    }
  };

  const handleUndo = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (!guardButtonEvent(ev, lockedScope || snapshot.undoCount === 0)) return;
    const res = lensOpticalCalibActions.undo(scopeKey);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    setNotice({ tone: "info", text: "直前の光学補正変更を取り消しました。" });
  };

  const handleRedo = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (!guardButtonEvent(ev, lockedScope || snapshot.redoCount === 0)) return;
    const res = lensOpticalCalibActions.redo(scopeKey);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    setNotice({ tone: "info", text: "取り消した光学補正変更をやり直しました。" });
  };

  const triggerDownload = (content: string, mime: string, fileName: string): boolean => {
    if (
      typeof document === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      setNotice({ tone: "alert", text: "現在の環境ではファイル書き出しを利用できません。" });
      return false;
    }
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    let appended = false;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      if (!isValidBlobUrl(url)) {
        if (typeof url === "string" && typeof URL.revokeObjectURL === "function") {
          try {
            URL.revokeObjectURL(url);
          } catch {}
        }
        setNotice({ tone: "alert", text: "書き出し用 URL の検証に失敗しました。" });
        return false;
      }
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      appended = true;
      anchor.click();
      const createdUrl = url;
      const timer = setTimeout(() => {
        pendingBlobsRef.current = pendingBlobsRef.current.filter((e) => e.url !== createdUrl);
        try {
          if (typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(createdUrl);
          }
        } catch {}
      }, BLOB_REVOKE_GRACE_MS);
      pendingBlobsRef.current.push({ url: createdUrl, timer });
      return true;
    } catch {
      if (url && isValidBlobUrl(url) && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
      setNotice({ tone: "alert", text: "ファイルのダウンロード処理に失敗しました。" });
      return false;
    } finally {
      if (anchor && appended) {
        try {
          anchor.remove();
        } catch {
          try {
            anchor.parentNode?.removeChild(anchor);
          } catch {}
        }
      }
    }
  };

  const handleExport = (
    format: "json" | "csv" | "markdown" | "svg",
    ev: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    if (!guardButtonEvent(ev, lockedScope)) return;
    const w = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1920;
    const h = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 1080;

    if (format === "json") {
      const res = exportOpticalCalibJson(snapshot.config, w, h);
      if (!res.ok) {
        setNotice({ tone: "alert", text: res.error });
        return;
      }
      if (triggerDownload(res.value, "application/json;charset=utf-8", "lens-optical-calib.json")) {
        setNotice({ tone: "info", text: "光学プロファイル（JSON）を書き出しました。" });
      }
      return;
    }
    if (format === "csv") {
      const res = exportOpticalCalibCsv(snapshot.config, w, h);
      if (!res.ok) {
        setNotice({ tone: "alert", text: res.error });
        return;
      }
      if (triggerDownload(res.value, "text/csv;charset=utf-8", "lens-optical-calib.csv")) {
        setNotice({ tone: "info", text: "光学プロファイル（CSV）を書き出しました。" });
      }
      return;
    }
    if (format === "markdown") {
      const res = exportOpticalCalibMarkdown(snapshot.config, w, h);
      if (!res.ok) {
        setNotice({ tone: "alert", text: res.error });
        return;
      }
      if (triggerDownload(res.value, "text/markdown;charset=utf-8", "lens-optical-calib.md")) {
        setNotice({ tone: "info", text: "光学プロファイル（Markdown）を書き出しました。" });
      }
      return;
    }
    const palette = detectLightThemeActive() ? LIGHT_OPTICAL_SVG_PALETTE : DARK_OPTICAL_SVG_PALETTE;
    const res = exportOpticalCalibSvg(snapshot.config, palette, w, h);
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      return;
    }
    if (triggerDownload(res.value, "image/svg+xml;charset=utf-8", "lens-optical-calib.svg")) {
      setNotice({ tone: "info", text: "光学比較図（SVG）を書き出しました。" });
    }
  };

  const handleImportFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    const inputEl = ev.currentTarget;
    const file = inputEl.files?.[0] ?? null;
    // Always reset input value so selecting the same file triggers change again
    inputEl.value = "";
    // Always abort any active reader and bump generation BEFORE 0B / size validation
    abortActiveReader();
    const myGen = readerGenRef.current;

    if (lockedScope || !file) return;
    if (file.size <= 0) {
      setNotice({ tone: "alert", text: "空のファイル（0 B）は読み込めません。" });
      return;
    }
    if (file.size > LENS_OPTICAL_MAX_PACK_BYTES) {
      setNotice({
        tone: "alert",
        text: `ファイルサイズが上限（${LENS_OPTICAL_MAX_PACK_BYTES.toLocaleString()} B）を超えています。`,
      });
      return;
    }
    if (typeof FileReader === "undefined") {
      setNotice({ tone: "alert", text: "現在の環境ではファイル読み込みを利用できません。" });
      return;
    }

    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (myGen !== readerGenRef.current || selfAbortRef.current) return;
      activeReaderRef.current = null;
      if (lockedScopeRef.current) return;
      const result = reader.result;
      if (typeof result !== "string") {
        setNotice({ tone: "alert", text: "読込結果が文字列ではないため中止しました。" });
        return;
      }
      if (utf8ByteLength(result) > LENS_OPTICAL_MAX_PACK_BYTES) {
        setNotice({
          tone: "alert",
          text: `復号後データが上限（${LENS_OPTICAL_MAX_PACK_BYTES.toLocaleString()} B）を超えています。`,
        });
        return;
      }
      const parsed = parseAndValidateOpticalPackJson(result);
      if (!parsed.ok) {
        setNotice({ tone: "alert", text: parsed.error });
        return;
      }
      setNotice(null);
      setConfirmAction({ kind: "import_apply", scopeKey, payload: parsed.value });
    };
    reader.onerror = () => {
      if (myGen !== readerGenRef.current || selfAbortRef.current) return;
      activeReaderRef.current = null;
      setNotice({ tone: "alert", text: "ファイルの読み込み中にエラーが発生しました。" });
    };
    reader.onabort = () => {
      if (myGen !== readerGenRef.current || selfAbortRef.current) return;
      activeReaderRef.current = null;
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (myGen === readerGenRef.current) {
        activeReaderRef.current = null;
        setNotice({ tone: "alert", text: "ファイルの読み込みを開始できませんでした。" });
      }
    }
  };

  const handleConfirmExecute = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    const token = confirmActionRef.current;
    if (!token || ev.currentTarget.disabled) return;
    if (lockedScope && (token.kind === "restore_defaults" || token.kind === "import_apply")) {
      return;
    }
    if (executedTokensRef.current.has(token)) return;
    executedTokensRef.current.add(token);

    if (token.kind === "restore_defaults") {
      const res = lensOpticalCalibActions.restoreDefaults(token.scopeKey);
      if (!res.ok) {
        // Re-issue a fresh token on rollback so retry works cleanly
        setNotice({ tone: "alert", text: res.error });
        setConfirmAction({ ...token });
        return;
      }
      setConfirmAction(null);
      setNotice({ tone: "info", text: "光学レンズ設定を初期値へ戻しました。" });
      return;
    }

    if (token.kind === "import_apply") {
      const res = lensOpticalCalibActions.replaceConfig(token.scopeKey, token.payload.config);
      if (!res.ok) {
        setNotice({ tone: "alert", text: res.error });
        setConfirmAction({ ...token });
        return;
      }
      setConfirmAction(null);
      setNotice({ tone: "info", text: `「${res.value.label}」を読み込み適用しました。` });
      return;
    }

    if (token.kind === "clear_quarantine") {
      const res = lensOpticalCalibActions.clearScopeQuarantine(token.scopeKey);
      if (!res.ok) {
        setNotice({ tone: "alert", text: res.error });
        setConfirmAction({ ...token });
        return;
      }
      setConfirmAction(null);
      setNotice({ tone: "info", text: "隔離状態を解除し、このスコープを標準状態に戻しました。" });
      return;
    }

    const res = lensOpticalCalibActions.clearTopLevelCorruption();
    if (!res.ok) {
      setNotice({ tone: "alert", text: res.error });
      setConfirmAction({ ...token });
      return;
    }
    setConfirmAction(null);
    setNotice({ tone: "info", text: "破損データを解除し、標準状態で再開しました。" });
  };

  const handleConfirmCancel = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (ev.currentTarget.disabled) return;
    setConfirmAction(null);
  };

  const handleOpenClearProtectionModal = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    if (!guardButtonEvent(ev, false)) return;
    if (meta.storageCorrupted) {
      setConfirmAction({ kind: "clear_top_corruption", scopeKey });
    } else if (snapshot.quarantined) {
      setConfirmAction({ kind: "clear_quarantine", scopeKey });
    }
  };

  const redDotX = 112 + snapshot.config.redScalePct * 24;
  const blueDotX = 112 + snapshot.config.blueScalePct * 24;

  const confirmModalCopy = useMemo(() => {
    if (!confirmAction) return null;
    if (confirmAction.kind === "restore_defaults") {
      return {
        title: "初期値へ戻す確認",
        body: "現在の光学歪み・色収差・周辺光量・アナモルフィック設定を標準値（中判フラット）へ戻します。",
        confirmLabel: "初期値へ戻す",
      };
    }
    if (confirmAction.kind === "import_apply") {
      return {
        title: "プロファイル読込の確認",
        body: `「${confirmAction.payload.config.label}」を現在のスコープへ適用します。`,
        confirmLabel: "適用する",
      };
    }
    if (confirmAction.kind === "clear_quarantine") {
      return {
        title: "隔離解除の確認",
        body: "隔離されたこのスコープの保存データを破棄し、標準状態で編集を再開します。",
        confirmLabel: "隔離を解除",
      };
    }
    return {
      title: "破損保護解除の確認",
      body: "破損した保存領域を消去し、標準状態で編集を再開します。",
      confirmLabel: "保護を解除",
    };
  }, [confirmAction]);

  return (
    <div
      data-testid="lens-optical-calib-panel"
      className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-primary)]"
    >
      {/* Header Toggle (NOT wrapped in <details> so alerts & recovery modal stay visible while collapsed) */}
      <button
        type="button"
        id={headingId}
        data-testid="lens-optical-calib-toggle"
        aria-expanded={expanded}
        onClick={handleToggleExpanded}
        onKeyDown={(ev) => {
          if (isBlockedActivationKey(ev)) ev.preventDefault();
        }}
        className={`flex w-full min-w-0 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-left text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1 break-words">
          <Aperture className="h-3 w-3 shrink-0 text-[var(--tone-blue-fg)]" aria-hidden="true" />
          <span className="min-w-0 break-words">光学レンズ歪み補正スタジオ</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[10px] font-normal text-[var(--text-muted)]">
          <span>{expanded ? "閉じる" : "展開"}</span>
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
        </span>
      </button>

      {/* Single role="alert" banner kept visible even while collapsed */}
      {alertBannerText && (
        <div
          role="alert"
          data-testid="lens-optical-calib-alert"
          className="space-y-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex items-start gap-1 break-words">
            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{alertBannerText}</span>
          </div>
          {isProtected && (
            <button
              type="button"
              data-testid="lens-optical-calib-clear-protection-btn"
              onClick={handleOpenClearProtectionModal}
              onKeyDown={(ev) => {
                if (isBlockedActivationKey(ev)) ev.preventDefault();
              }}
              className={`inline-flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              {meta.storageCorrupted ? "破損保護を解除" : "隔離を解除"}
            </button>
          )}
        </div>
      )}

      {/* Exclusive info status notice */}
      {!alertBannerText && notice?.tone === "info" && (
        <div
          role="status"
          data-testid="lens-optical-calib-status"
          className="break-words rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-blue-fg)]"
        >
          {notice.text}
        </div>
      )}

      {/* Studio Body (only rendered when expanded) */}
      {expanded && (
        <div data-testid="lens-optical-calib-body" className="min-w-0 space-y-2 pt-1">
          {/* Quick History & Restore Actions */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="lens-optical-calib-undo-btn"
                disabled={lockedScope || snapshot.undoCount === 0}
                onClick={handleUndo}
                onKeyDown={(ev) => {
                  if (isBlockedActivationKey(ev)) ev.preventDefault();
                }}
                aria-label="光学補正を取り消す"
                className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="lens-optical-calib-redo-btn"
                disabled={lockedScope || snapshot.redoCount === 0}
                onClick={handleRedo}
                onKeyDown={(ev) => {
                  if (isBlockedActivationKey(ev)) ev.preventDefault();
                }}
                aria-label="光学補正をやり直す"
                className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>進む</span>
              </button>
            </div>
            <button
              type="button"
              data-testid="lens-optical-calib-restore-defaults-btn"
              disabled={lockedScope}
              onClick={(ev) => {
                if (!guardButtonEvent(ev, lockedScope)) return;
                setConfirmAction({ kind: "restore_defaults", scopeKey });
              }}
              onKeyDown={(ev) => {
                if (isBlockedActivationKey(ev)) ev.preventDefault();
              }}
              className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLASS}`}
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span>初期値へ戻す</span>
            </button>
          </div>

          {/* 6 Real Lens Presets */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              実レンズ見本（6種）
            </div>
            <div className="grid grid-cols-1 gap-1">
              {LENS_OPTICAL_PRESETS.map((preset) => {
                const active = snapshot.config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`lens-optical-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={lockedScope}
                    onClick={(ev) => handlePresetClick(preset.id, ev)}
                    onKeyDown={(ev) => {
                      if (isBlockedActivationKey(ev)) ev.preventDefault();
                    }}
                    className={`w-full min-w-0 rounded-[2px] border px-1.5 py-1 text-left text-[10px] transition-colors ${DISABLED_CONTROL_CLASS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] font-semibold"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="break-words">{preset.label}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live SVG 1: Distortion Grid Comparison */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="break-words">歪み格子比較（破線元／実線補正）</span>
              <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                {formatMetric(metrics.autoCropZoom, 3, "x")}
              </span>
            </div>
            <svg
              data-testid="lens-optical-grid-svg"
              viewBox={`0 0 ${gridGeo.viewW} ${gridGeo.viewH}`}
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label="歪み補正前後の格子比較図"
            >
              {gridGeo.baseLines.map((d) => (
                <path
                  key={`b-${d}`}
                  d={d}
                  fill="none"
                  stroke="var(--text-muted)"
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                />
              ))}
              {gridGeo.correctedLines.map((d) => (
                <path
                  key={`c-${d}`}
                  d={d}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeWidth="1.25"
                />
              ))}
              <rect
                data-testid="lens-optical-crop-rect"
                x={gridGeo.cropRect.x}
                y={gridGeo.cropRect.y}
                width={gridGeo.cropRect.width}
                height={gridGeo.cropRect.height}
                fill="none"
                stroke="var(--status-ok)"
                strokeWidth="1.35"
                strokeDasharray={snapshot.config.autoCrop ? undefined : "4 2"}
              />
            </svg>
          </div>

          {/* Live SVG 2: Lateral Chromatic Aberration Fringe Zoom */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="break-words">色収差フリンジ拡大（赤・青ズレ）</span>
              <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                {formatMetric(metrics.cornerFringePx, 2, " px")}
              </span>
            </div>
            <svg
              data-testid="lens-optical-ca-svg"
              viewBox="0 0 224 44"
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label="倍率色収差フリンジ拡大図"
            >
              <line
                x1="112"
                y1="6"
                x2="112"
                y2="38"
                stroke="var(--text-muted)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <line
                x1="16"
                y1="22"
                x2="208"
                y2="22"
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              <circle
                data-testid="lens-optical-ca-red-dot"
                cx={redDotX.toFixed(1)}
                cy="16"
                r="4.5"
                fill="var(--axis-x-fg)"
              />
              <circle
                data-testid="lens-optical-ca-blue-dot"
                cx={blueDotX.toFixed(1)}
                cy="28"
                r="4.5"
                fill="var(--axis-z-fg)"
              />
            </svg>
          </div>

          {/* Live SVG 3: Vignette Falloff Curve */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="break-words">周辺光量カーブ（中心基準 1.000）</span>
              <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                {formatMetric(metrics.cornerEvGain, 2, " EV")}
              </span>
            </div>
            <svg
              data-testid="lens-optical-vignette-svg"
              viewBox="0 0 224 78"
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
              role="img"
              aria-label="周辺光量回復カーブ図"
            >
              <line
                x1="16"
                y1="39"
                x2="208"
                y2="39"
                stroke="var(--text-muted)"
                strokeWidth="0.9"
                strokeDasharray="3 3"
              />
              <path
                data-testid="lens-optical-vignette-path"
                d={curvePathD}
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth="1.6"
              />
            </svg>
          </div>

          {/* Metrics Cards */}
          <div data-testid="lens-optical-metrics" className="grid grid-cols-2 gap-1">
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="break-words text-[10px] text-[var(--text-muted)]">最大端歪み率</div>
              <div
                data-testid="metric-max-edge-distortion"
                className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetric(metrics.maxEdgeDistortionPct, 2, "%")}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="break-words text-[10px] text-[var(--text-muted)]">自動拡大率</div>
              <div
                data-testid="metric-auto-crop-zoom"
                className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetric(metrics.autoCropZoom, 3, "x")}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="break-words text-[10px] text-[var(--text-muted)]">四隅色ずれ幅</div>
              <div
                data-testid="metric-corner-fringe-px"
                className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetric(metrics.cornerFringePx, 2, " px")}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="break-words text-[10px] text-[var(--text-muted)]">周辺回復光量</div>
              <div
                data-testid="metric-corner-ev-gain"
                className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetric(metrics.cornerEvGain, 2, " EV")}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="break-words text-[10px] text-[var(--text-muted)]">実効縦横比</div>
              <div
                data-testid="metric-effective-aspect"
                className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetric(metrics.effectiveAspectRatio, 2, ":1")}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1">
              <div className="break-words text-[10px] text-[var(--text-muted)]">逆写像収束</div>
              <div
                data-testid="metric-inverse-convergence"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {metrics.allConverged ? "収束" : "クランプ"}{" "}
                {metrics.maxInverseResidual.toExponential(1)}
              </div>
            </div>
          </div>

          {/* Anamorphic Quick Steps */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              アナモルフィック倍率
            </div>
            <div className="flex flex-wrap gap-1">
              {ANAMORPHIC_DESQUEEZE_STEPS.map((step) => {
                const isSelected = Math.abs(snapshot.config.anamorphicDesqueeze - step) < 0.005;
                return (
                  <button
                    key={step}
                    type="button"
                    data-testid={`lens-optical-desqueeze-${step.toFixed(2)}`}
                    aria-pressed={isSelected}
                    disabled={lockedScope}
                    onClick={(ev) => handleDesqueezeStep(step, ev)}
                    onKeyDown={(ev) => {
                      if (isBlockedActivationKey(ev)) ev.preventDefault();
                    }}
                    className={`h-[22px] rounded-[2px] border px-1.5 font-mono text-[10px] tabular-nums ${DISABLED_CONTROL_CLASS} ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] font-semibold"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {step === 1
                      ? "1.0x"
                      : step === 1.5
                        ? "1.5x"
                        : step === 1.8
                          ? "1.8x"
                          : step === 2
                            ? "2.0x"
                            : "1.33x"}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auto Crop Checkbox */}
          <label
            htmlFor={autoCropId}
            className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)]"
          >
            <span className="break-words">自動安全クロップ（黒縁を除去）</span>
            <input
              id={autoCropId}
              data-testid="lens-optical-autocrop-checkbox"
              type="checkbox"
              checked={snapshot.config.autoCrop}
              disabled={lockedScope}
              onChange={handleAutoCropToggle}
              className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)]"
            />
          </label>

          {/* All Numeric Optical Parameters */}
          <div className="space-y-1.5">
            {LENS_OPTICAL_NUMERIC_KEYS.map((key) => {
              const spec = LENS_OPTICAL_PARAM_SPECS[key];
              const inputId = `${headingId}-${key}`;
              return (
                <div key={key} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <label
                      htmlFor={inputId}
                      className="min-w-0 break-words text-[var(--text-secondary)]"
                    >
                      {spec.label}
                    </label>
                    <input
                      id={inputId}
                      data-testid={`lens-optical-input-${key}`}
                      type="text"
                      inputMode="decimal"
                      value={drafts[key]}
                      disabled={lockedScope}
                      onChange={(ev) => {
                        if (lockedScope) return;
                        const nextVal = ev.target.value;
                        setDrafts((prev) => ({ ...prev, [key]: nextVal }));
                      }}
                      onBlur={() => commitDraftValue(key)}
                      onKeyDown={(ev) => handleNumberKeyDown(key, ev)}
                      className={`w-[58px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_CONTROL_CLASS}`}
                    />
                  </div>
                  <input
                    type="range"
                    data-testid={`lens-optical-slider-${key}`}
                    aria-label={spec.label}
                    min={spec.min}
                    max={spec.max}
                    step={spec.step}
                    value={snapshot.config[key]}
                    disabled={lockedScope}
                    onChange={(ev) => handleSliderChange(key, ev)}
                    className="st-range w-full"
                  />
                </div>
              );
            })}
          </div>

          {/* 4-Format Exports + Strict JSON Import */}
          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              プロファイル書き出し・読込
            </div>
            <div className="grid grid-cols-2 gap-1">
              {(["json", "csv", "markdown", "svg"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`lens-optical-export-${fmt}-btn`}
                  disabled={lockedScope}
                  onClick={(ev) => handleExport(fmt, ev)}
                  onKeyDown={(ev) => {
                    if (isBlockedActivationKey(ev)) ev.preventDefault();
                  }}
                  className={`inline-flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  <span>{fmt === "markdown" ? "MD" : fmt.toUpperCase()}</span>
                </button>
              ))}
            </div>
            <div>
              <input
                ref={fileInputRef}
                id={fileInputId}
                data-testid="lens-optical-import-file-input"
                type="file"
                accept=".json,application/json"
                disabled={lockedScope}
                onChange={handleImportFileChange}
                className="hidden"
              />
              <button
                type="button"
                data-testid="lens-optical-import-btn"
                disabled={lockedScope}
                onClick={(ev) => {
                  if (!guardButtonEvent(ev, lockedScope)) return;
                  fileInputRef.current?.click();
                }}
                onKeyDown={(ev) => {
                  if (isBlockedActivationKey(ev)) ev.preventDefault();
                }}
                className={`inline-flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
              >
                <Upload className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>光学プロファイル JSON を読み込む</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal (rendered OUTSIDE collapsed body so quarantine/corruption recovery stays visible!) */}
      {confirmAction && confirmModalCopy && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={modalTitleId}
          data-testid="lens-optical-calib-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
        >
          <div className="w-full max-w-[320px] space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-[var(--text-primary)]">
            <div className="flex items-start gap-1.5">
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tone-amber-fg)]"
                aria-hidden="true"
              />
              <div id={modalTitleId} className="min-w-0 break-words text-[12px] font-semibold">
                {confirmModalCopy.title}
              </div>
            </div>
            <p className="break-words text-[11px] text-[var(--text-secondary)]">
              {confirmModalCopy.body}
            </p>
            <div className="flex flex-wrap justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="lens-optical-calib-confirm-cancel-btn"
                onClick={handleConfirmCancel}
                onKeyDown={(ev) => {
                  if (isBlockedActivationKey(ev)) ev.preventDefault();
                }}
                className={`h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="lens-optical-calib-confirm-ok-btn"
                disabled={
                  lockedScope &&
                  (confirmAction.kind === "restore_defaults" ||
                    confirmAction.kind === "import_apply")
                }
                onClick={handleConfirmExecute}
                onKeyDown={(ev) => {
                  if (isBlockedActivationKey(ev)) ev.preventDefault();
                }}
                className={`h-[26px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
              >
                {confirmModalCopy.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
