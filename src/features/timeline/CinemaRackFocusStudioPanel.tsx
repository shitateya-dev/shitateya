import {
  AlertTriangle,
  Aperture,
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  Unlock,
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
  useSyncExternalStore,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  APERTURE_BLADE_OPTIONS,
  type ApertureBladeShape,
  addFocusKeyframe,
  buildBokehPolygonPoints,
  buildRackFocusCurvePath,
  CINEMA_RACK_FOCUS_PRESETS,
  type CinemaRackFocusSettings,
  clampFinite,
  DEFAULT_CLIP_DURATION_SEC,
  deleteFocusKeyframe,
  evaluateCinemaOptics,
  exportCinemaRackFocusCsv,
  exportCinemaRackFocusMarkdown,
  exportCinemaRackFocusPackJson,
  exportCinemaRackFocusSvg,
  FOCUS_EASING_OPTIONS,
  type FocusEasing,
  formatDistanceM,
  formatOpticalNumber,
  MAX_ANAMORPHIC_SQUEEZE,
  MAX_CAT_EYE_PCT,
  MAX_CLIP_DURATION_SEC,
  MAX_DISTANCE_M,
  MAX_F_STOP,
  MAX_FOCAL_LENGTH_MM,
  MAX_FOCUS_BREATHING_PCT,
  MAX_FOCUS_KEYFRAMES,
  MAX_PACK_JSON_BYTES,
  MAX_PLAYHEAD_PCT,
  MIN_ANAMORPHIC_SQUEEZE,
  MIN_CAT_EYE_PCT,
  MIN_CLIP_DURATION_SEC,
  MIN_DISTANCE_M,
  MIN_F_STOP,
  MIN_FOCAL_LENGTH_MM,
  MIN_FOCUS_BREATHING_PCT,
  MIN_PLAYHEAD_PCT,
  parseCinemaRackFocusPackJson,
  SENSOR_SPECS,
  type SensorFormatId,
  updateFocusKeyframe,
  utf8ByteLength,
  validateKeyframeLabel,
} from "./cinemaRackFocusEngine";
import { cinemaRackFocusStore, makeCinemaRackFocusScopeKey } from "./cinemaRackFocusStore";

export interface CinemaRackFocusStudioPanelProps {
  readonly projectId?: string | null;
  readonly clipId?: string | null;
  readonly clipDurationSec?: number;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

type ExportFormat = "json" | "csv" | "markdown" | "svg";

type ConfirmModalKind = "reset_scope" | "clear_keyframes" | "clear_quarantine" | "clear_global";

interface ConfirmModalState {
  readonly kind: ConfirmModalKind;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly token: object;
}

type NoticeState = {
  readonly tone: "info" | "error";
  readonly text: string;
} | null;

type NumericFieldKey =
  | "focalLengthMm"
  | "fStop"
  | "anamorphicSqueeze"
  | "catEyeVignettePct"
  | "focusBreathingPct"
  | "subjectDistanceM"
  | "playheadPct"
  | "clipDurationSec";

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const OBJECT_URL_REVOKE_DELAY_MS = 1_500;
const CONFIRM_EXECUTED_TOKENS = new WeakSet<object>();
const SELF_ABORTED_READERS = new WeakSet<FileReader>();

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (!url.startsWith("blob:") || url.length <= 5 || /\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function buildNumericDrafts(settings: CinemaRackFocusSettings): Record<NumericFieldKey, string> {
  return {
    focalLengthMm: String(settings.focalLengthMm),
    fStop: String(settings.fStop),
    anamorphicSqueeze: String(settings.anamorphicSqueeze),
    catEyeVignettePct: String(settings.catEyeVignettePct),
    focusBreathingPct: String(settings.focusBreathingPct),
    subjectDistanceM: String(settings.subjectDistanceM),
    playheadPct: String(settings.playheadPct),
    clipDurationSec: String(settings.clipDurationSec),
  };
}

function parseStrictFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : null;
}

function isBodyOnlyConfirm(kind: ConfirmModalKind): boolean {
  return kind === "reset_scope" || kind === "clear_keyframes";
}

function detectCurrentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement?.getAttribute("data-theme") === "light" ? "light" : "dark";
}

export function CinemaRackFocusStudioPanel({
  projectId,
  clipId,
  clipDurationSec,
  disabled = false,
  defaultOpen = false,
}: CinemaRackFocusStudioPanelProps) {
  const idPrefix = useId();
  const scopeKey = useMemo(
    () => makeCinemaRackFocusScopeKey(projectId, clipId),
    [projectId, clipId],
  );
  const hasExplicitClipDuration =
    typeof clipDurationSec === "number" && Number.isFinite(clipDurationSec) && clipDurationSec > 0;
  const effectiveDefaultDuration = useMemo(() => {
    if (hasExplicitClipDuration) {
      return clampFinite(
        clipDurationSec,
        MIN_CLIP_DURATION_SEC,
        MAX_CLIP_DURATION_SEC,
        DEFAULT_CLIP_DURATION_SEC,
      );
    }
    return DEFAULT_CLIP_DURATION_SEC;
  }, [hasExplicitClipDuration, clipDurationSec]);

  const subscribe = useCallback(
    (onStoreChange: () => void) => cinemaRackFocusStore.subscribe(onStoreChange),
    [],
  );
  const getSnap = useCallback(
    () => cinemaRackFocusStore.getSnapshot(projectId, clipId),
    [projectId, clipId],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnap, getSnap);
  const settings = useMemo<CinemaRackFocusSettings>(() => {
    if (!snapshot.hasSavedScope && hasExplicitClipDuration) {
      return { ...snapshot.settings, clipDurationSec: effectiveDefaultDuration };
    }
    return snapshot.settings;
  }, [
    snapshot.hasSavedScope,
    snapshot.settings,
    hasExplicitClipDuration,
    effectiveDefaultDuration,
  ]);

  const isLocked = Boolean(disabled || snapshot.quarantined || snapshot.globalCorrupted);
  const [open, setOpen] = useState(defaultOpen);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);
  const [drafts, setDrafts] = useState<Record<NumericFieldKey, string>>(() =>
    buildNumericDrafts(settings),
  );
  const [numericErrors, setNumericErrors] = useState<Partial<Record<NumericFieldKey, string>>>({});

  // Keyframe add draft
  const [kfTimeDraft, setKfTimeDraft] = useState("50");
  const [kfDistDraft, setKfDistDraft] = useState("3.5");
  const [kfEasingDraft, setKfEasingDraft] = useState<FocusEasing>("ease_in_out");
  const [kfLabelDraft, setKfLabelDraft] = useState("");
  const [kfErrors, setKfErrors] = useState<{
    time?: string;
    dist?: string;
    label?: string;
  }>({});

  const activeReaderRef = useRef<FileReader | null>(null);
  const readSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUrlsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const prevScopeKeyRef = useRef(scopeKey);
  const prevDisabledRef = useRef(disabled);

  const abortActiveReader = useCallback(() => {
    readSeqRef.current += 1;
    const reader = activeReaderRef.current;
    if (reader) {
      activeReaderRef.current = null;
      SELF_ABORTED_READERS.add(reader);
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on already completed readers.
      }
    }
  }, []);

  const revokeAllPendingUrls = useCallback(() => {
    for (const [url, timer] of pendingUrlsRef.current.entries()) {
      clearTimeout(timer);
      try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      } catch {
        // Ignore revoke errors during cleanup.
      }
    }
    pendingUrlsRef.current.clear();
  }, []);

  // Sync drafts & clear validation errors whenever settings change.
  useEffect(() => {
    setDrafts(buildNumericDrafts(settings));
    setNumericErrors({});
    setKfErrors({});
  }, [settings]);

  // Isolate scope switches: clear drafts, notices, modals, and abort active FileReader.
  useEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      abortActiveReader();
      setNotice(null);
      setConfirmModal(null);
      setNumericErrors({});
      setKfErrors({});
      setKfTimeDraft("50");
      setKfDistDraft("3.5");
      setKfLabelDraft("");
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }, [scopeKey, abortActiveReader]);

  // Abort active FileReader if disabled becomes true.
  useEffect(() => {
    if (!prevDisabledRef.current && disabled) {
      abortActiveReader();
    }
    prevDisabledRef.current = disabled;
  }, [disabled, abortActiveReader]);

  // Cleanup on unmount: abort reader, revoke all pending blob URLs.
  useEffect(() => {
    return () => {
      abortActiveReader();
      revokeAllPendingUrls();
    };
  }, [abortActiveReader, revokeAllPendingUrls]);

  // Register Escape handler ONLY while confirmation modal is open (LIFO stack).
  useEffect(() => {
    if (!confirmModal) return;
    return registerModalEscapeHandler(() => {
      setConfirmModal(null);
    });
  }, [confirmModal]);

  const optics = useMemo(() => evaluateCinemaOptics(settings), [settings]);

  // Inline SVG geometries (always finite coordinates).
  const maxDisplayDistanceM = useMemo(() => {
    const maxKf = settings.keyframes.reduce(
      (m, kf) => Math.max(m, kf.focusDistanceM),
      settings.subjectDistanceM,
    );
    return Math.max(
      10,
      Math.min(MAX_DISTANCE_M, Math.ceil(Math.max(maxKf, optics.activeFocusDistanceM) * 1.25)),
    );
  }, [settings.keyframes, settings.subjectDistanceM, optics.activeFocusDistanceM]);

  const dofSvgData = useMemo(() => {
    const x0 = 24;
    const y0 = 10;
    const w = 244;
    const h = 86;
    const curvePath = buildRackFocusCurvePath({
      keyframes: settings.keyframes,
      fallbackDistanceM: settings.subjectDistanceM,
      clipDurationSec: settings.clipDurationSec,
      x0,
      y0,
      width: w,
      height: h,
      maxDisplayDistanceM,
    });
    const nearRatio = clampFinite(optics.nearPointM / maxDisplayDistanceM, 0, 1, 0);
    const farRatio = Number.isFinite(optics.farPointM)
      ? clampFinite(optics.farPointM / maxDisplayDistanceM, 0, 1, 1)
      : 1;
    const dofY = y0 + (1 - farRatio) * h;
    const dofH = Math.max(2, y0 + (1 - nearRatio) * h - dofY);
    const playheadX = x0 + (settings.playheadPct / 100) * w;
    const dots = settings.keyframes.map((kf) => ({
      id: kf.id,
      cx: x0 + (kf.timePct / 100) * w,
      cy: y0 + (1 - clampFinite(kf.focusDistanceM / maxDisplayDistanceM, 0, 1, 0)) * h,
      locked: kf.locked,
    }));
    return { x0, y0, w, h, curvePath, dofY, dofH, playheadX, dots };
  }, [settings, optics.nearPointM, optics.farPointM, maxDisplayDistanceM]);

  const bokehSvgData = useMemo(() => {
    const baseR = 28;
    const rxCenter =
      settings.apertureBladeShape === "anamorphic_oval"
        ? baseR / Math.max(1.25, settings.anamorphicSqueeze * 0.8)
        : baseR;
    const ryCenter = baseR;
    const centerPoints = buildBokehPolygonPoints({
      cx: 82,
      cy: 46,
      radiusX: rxCenter,
      radiusY: ryCenter,
      shape: settings.apertureBladeShape,
    });
    const cornerPoints = buildBokehPolygonPoints({
      cx: 204,
      cy: 46,
      radiusX: rxCenter * 0.72 * optics.catEyeCompression,
      radiusY: ryCenter * 0.72,
      shape: settings.apertureBladeShape,
      rotationRad: -0.38,
    });
    return { centerPoints, cornerPoints };
  }, [settings.apertureBladeShape, settings.anamorphicSqueeze, optics.catEyeCompression]);

  const handleToggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (!next) {
      abortActiveReader();
      setConfirmModal((modal) => (modal && isBodyOnlyConfirm(modal.kind) ? null : modal));
    }
  };

  // Button keyboard guard: prevent Enter/Space under IME / 229 / repeat / modifiers without blocking Ctrl+S / Alt+1 / Cmd+S.
  const handleGuardedButtonKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    action: () => void,
    options?: { readonly allowWhileQuarantined?: boolean },
  ) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (isImeComposingKeyEvent(e) || e.repeat || e.altKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      return;
    }
    const btnDisabled = Boolean(
      disabled || e.currentTarget.disabled || (!options?.allowWhileQuarantined && isLocked),
    );
    if (btnDisabled) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    action();
  };

  const applyUpdate = (nextSettings: CinemaRackFocusSettings, message?: string) => {
    if (disabled) return;
    const res = cinemaRackFocusStore.updateSettings(projectId, clipId, nextSettings, message);
    setNotice({ tone: res.ok ? "info" : "error", text: res.message });
  };

  const handleApplyPreset = (presetId: (typeof CINEMA_RACK_FOCUS_PRESETS)[number]["id"]) => {
    const preset = CINEMA_RACK_FOCUS_PRESETS.find((p) => p.id === presetId);
    if (!preset || isLocked) return;
    applyUpdate(
      {
        ...preset.settings,
        clipDurationSec: hasExplicitClipDuration
          ? effectiveDefaultDuration
          : preset.settings.clipDurationSec,
        keyframes: preset.settings.keyframes.map((kf) => ({ ...kf })),
      },
      `見本「${preset.label}」を適用しました。`,
    );
  };

  const commitNumericField = (
    field: NumericFieldKey,
    raw: string,
    min: number,
    max: number,
    label: string,
  ) => {
    if (isLocked) return;
    const parsed = parseStrictFiniteNumber(raw);
    if (parsed === null || parsed < min || parsed > max) {
      setNumericErrors((prev) => ({
        ...prev,
        [field]: `${label}は ${min}〜${max} の有限数値で入力してください。`,
      }));
      setNotice({
        tone: "error",
        text: `${label}は ${min}〜${max} の有限数値で入力してください。`,
      });
      return;
    }
    setNumericErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
    applyUpdate({ ...settings, [field]: parsed }, `${label}を更新しました。`);
  };

  const handleNumericDraftChange = (field: NumericFieldKey, next: string) => {
    setDrafts((prev) => ({ ...prev, [field]: next }));
  };

  const handleUndo = () => {
    if (isLocked) return;
    const res = cinemaRackFocusStore.undo(projectId, clipId);
    if (res.changed || !res.ok) {
      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
    }
  };

  const handleRedo = () => {
    if (isLocked) return;
    const res = cinemaRackFocusStore.redo(projectId, clipId);
    if (res.changed || !res.ok) {
      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
    }
  };

  const openConfirmModal = (kind: ConfirmModalKind) => {
    if (disabled) return;
    if (isBodyOnlyConfirm(kind) && isLocked) return;
    const token = {};
    if (kind === "reset_scope") {
      setConfirmModal({
        kind,
        title: "光学設定を既定値へ戻しますか？",
        description: "現在のレンズ設定とフォーカス送りキーフレームを既定見本へ戻します。",
        confirmLabel: "既定値へ戻す",
        token,
      });
      return;
    }
    if (kind === "clear_keyframes") {
      setConfirmModal({
        kind,
        title: "キーフレームをすべて削除しますか？",
        description: "ロック中のキーフレームを含めずに解除済みキーフレームを削除します。",
        confirmLabel: "全消去を実行",
        token,
      });
      return;
    }
    if (kind === "clear_global") {
      setConfirmModal({
        kind,
        title: "保存領域の破損状態を解除しますか？",
        description:
          "保護中の生データを破棄し、全クリップを既定値で再初期化します。この操作は取り消せません。",
        confirmLabel: "破損状態を解除",
        token,
      });
      return;
    }
    setConfirmModal({
      kind: "clear_quarantine",
      title: "このクリップの隔離を解除しますか？",
      description: "隔離中の破損データを破棄し、このクリップを既定値で再初期化します。",
      confirmLabel: "隔離を解除",
      token,
    });
  };

  const handleConfirmExecute = (modal: ConfirmModalState | null) => {
    if (!modal || disabled) return;
    if (CONFIRM_EXECUTED_TOKENS.has(modal.token)) return;
    CONFIRM_EXECUTED_TOKENS.add(modal.token);

    if (modal.kind === "clear_global") {
      const res = cinemaRackFocusStore.clearGlobalCorruption();
      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
      if (res.ok) {
        setConfirmModal(null);
      } else {
        // Issue a fresh token so the user can retry after storage recovers.
        setConfirmModal({ ...modal, token: {} });
      }
      return;
    }
    if (modal.kind === "clear_quarantine") {
      const res = cinemaRackFocusStore.clearScopeQuarantine(projectId, clipId);
      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
      if (res.ok) {
        setConfirmModal(null);
      } else {
        // Issue a fresh token so the user can retry after storage recovers.
        setConfirmModal({ ...modal, token: {} });
      }
      return;
    }
    if (modal.kind === "reset_scope") {
      const res = cinemaRackFocusStore.resetScope(projectId, clipId);
      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
      setConfirmModal(null);
      return;
    }
    if (modal.kind === "clear_keyframes") {
      const remaining = settings.keyframes.filter((kf) => kf.locked);
      const res = cinemaRackFocusStore.updateSettings(
        projectId,
        clipId,
        { ...settings, keyframes: remaining },
        remaining.length > 0
          ? `ロック中の ${remaining.length} 点を残し、他のキーフレームを削除しました。`
          : "すべてのキーフレームを削除しました。",
      );
      setNotice({ tone: res.ok ? "info" : "error", text: res.message });
      setConfirmModal(null);
    }
  };

  const handleConfirmClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (disabled || e.currentTarget.disabled) return;
    handleConfirmExecute(confirmModal);
  };

  const handleAddKeyframe = () => {
    if (isLocked) return;
    const t = parseStrictFiniteNumber(kfTimeDraft);
    const d = parseStrictFiniteNumber(kfDistDraft);
    const labelRes = validateKeyframeLabel(kfLabelDraft);
    const nextErr: { time?: string; dist?: string; label?: string } = {};
    if (t === null || t < MIN_PLAYHEAD_PCT || t > MAX_PLAYHEAD_PCT) {
      nextErr.time = "時刻は 0〜100% で入力してください。";
    }
    if (d === null || d < MIN_DISTANCE_M || d > MAX_DISTANCE_M) {
      nextErr.dist = `距離は ${MIN_DISTANCE_M}〜${MAX_DISTANCE_M}m で入力してください。`;
    }
    if (!labelRes.ok) {
      nextErr.label = labelRes.message;
    }
    if (nextErr.time || nextErr.dist || nextErr.label) {
      setKfErrors(nextErr);
      setNotice({
        tone: "error",
        text: nextErr.label ?? nextErr.time ?? nextErr.dist ?? "入力値を確認してください。",
      });
      return;
    }
    const added = addFocusKeyframe(settings.keyframes, {
      timePct: t as number,
      focusDistanceM: d as number,
      easing: kfEasingDraft,
      label: kfLabelDraft,
      locked: false,
    });
    if (!added.ok) {
      setKfErrors({ time: added.message });
      setNotice({ tone: "error", text: added.message });
      return;
    }
    setKfErrors({});
    setKfLabelDraft("");
    applyUpdate({ ...settings, keyframes: added.keyframes }, "キーフレームを追加しました。");
  };

  const handleToggleKeyframeLock = (kfId: string, nextLocked: boolean) => {
    if (isLocked) return;
    const res = updateFocusKeyframe(settings.keyframes, kfId, { locked: nextLocked });
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    applyUpdate(
      { ...settings, keyframes: res.keyframes },
      nextLocked ? "キーフレームをロックしました。" : "キーフレームのロックを解除しました。",
    );
  };

  const handleKeyframeEasingChange = (kfId: string, easing: FocusEasing) => {
    if (isLocked) return;
    const res = updateFocusKeyframe(settings.keyframes, kfId, { easing });
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    applyUpdate({ ...settings, keyframes: res.keyframes }, "イージングを更新しました。");
  };

  const handleDeleteKeyframe = (kfId: string) => {
    if (isLocked) return;
    const res = deleteFocusKeyframe(settings.keyframes, kfId);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    applyUpdate({ ...settings, keyframes: res.keyframes }, "キーフレームを削除しました。");
  };

  const handleExport = (format: ExportFormat) => {
    if (disabled) return;
    const theme = detectCurrentTheme();
    const res =
      format === "json"
        ? exportCinemaRackFocusPackJson(settings)
        : format === "csv"
          ? exportCinemaRackFocusCsv(settings)
          : format === "markdown"
            ? exportCinemaRackFocusMarkdown(settings)
            : exportCinemaRackFocusSvg(settings, theme);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    const mime =
      format === "json"
        ? "application/json;charset=utf-8"
        : format === "csv"
          ? "text/csv;charset=utf-8"
          : format === "markdown"
            ? "text/markdown;charset=utf-8"
            : "image/svg+xml;charset=utf-8";

    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      if (
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof document === "undefined"
      ) {
        setNotice({ tone: "error", text: "この環境ではファイル書き出しを利用できません。" });
        return;
      }
      const blob = new Blob([res.content], { type: mime });
      const created = URL.createObjectURL(blob);
      if (!isValidBlobUrl(created)) {
        setNotice({ tone: "error", text: "書き出し用の一時 URL 検証に失敗しました。" });
        return;
      }
      url = created;
      anchor = document.createElement("a");
      anchor.href = created;
      anchor.download = res.filename;
      if (document.body && typeof document.body.appendChild === "function") {
        document.body.appendChild(anchor);
      }
      anchor.click();
      setNotice({ tone: "info", text: `${res.filename} を書き出しました。` });
    } catch {
      setNotice({ tone: "error", text: "ファイルの書き出しに失敗しました。" });
    } finally {
      if (anchor?.parentNode && typeof anchor.parentNode.removeChild === "function") {
        anchor.parentNode.removeChild(anchor);
      }
      if (url) {
        const targetUrl = url;
        const timer = setTimeout(() => {
          pendingUrlsRef.current.delete(targetUrl);
          try {
            if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
              URL.revokeObjectURL(targetUrl);
            }
          } catch {
            // Ignore revoke failures.
          }
        }, OBJECT_URL_REVOKE_DELAY_MS);
        pendingUrlsRef.current.set(targetUrl, timer);
      }
    }
  };

  const handleImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    // Always abort any active FileReader BEFORE 0B / size-cap checks.
    abortActiveReader();
    const input = e.currentTarget;
    const file = input.files?.[0] ?? null;
    input.value = "";
    if (!file) return;
    if (isLocked) {
      setNotice({
        tone: "error",
        text: "隔離中または無効状態のため、設定ファイルを取り込めません。",
      });
      return;
    }
    if (file.size <= 0) {
      setNotice({ tone: "error", text: "ファイルが空（0 バイト）のため取り込めません。" });
      return;
    }
    if (file.size > MAX_PACK_JSON_BYTES) {
      setNotice({
        tone: "error",
        text: "ファイルサイズが上限（1 MiB）を超えているため取り込めません。",
      });
      return;
    }
    if (typeof FileReader === "undefined") {
      setNotice({ tone: "error", text: "この環境ではファイル読込を利用できません。" });
      return;
    }

    const seq = readSeqRef.current + 1;
    readSeqRef.current = seq;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (seq !== readSeqRef.current || activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setNotice({ tone: "error", text: "読み込んだデータが文字列ではありません。" });
        return;
      }
      const text = reader.result;
      if (text.length === 0 || text.replace(/\uFEFF/g, "").trim().length === 0) {
        setNotice({
          tone: "error",
          text: "ファイル内容が空または BOM のみのため取り込めません。",
        });
        return;
      }
      if (utf8ByteLength(text) > MAX_PACK_JSON_BYTES) {
        setNotice({
          tone: "error",
          text: "復号後のテキストサイズが上限（1 MiB）を超えているため取り込めません。",
        });
        return;
      }
      const parsed = parseCinemaRackFocusPackJson(text);
      if (!parsed.ok) {
        setNotice({ tone: "error", text: parsed.message });
        return;
      }
      applyUpdate(parsed.settings, "シネマ光学設定ファイルを取り込みました。");
    };

    reader.onerror = () => {
      if (seq !== readSeqRef.current || activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      setNotice({ tone: "error", text: "ファイルの読み込み中にエラーが発生しました。" });
    };

    reader.onabort = () => {
      if (SELF_ABORTED_READERS.has(reader)) {
        SELF_ABORTED_READERS.delete(reader);
        return;
      }
      if (seq !== readSeqRef.current || activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      setNotice({ tone: "error", text: "ファイルの読み込みが外部要因で中断されました。" });
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      setNotice({ tone: "error", text: "ファイル読み込みを開始できませんでした。" });
    }
  };

  // Single mutually-exclusive alert / status banner (outside collapsed body!).
  const isCorruptOrQuarantined = snapshot.globalCorrupted || snapshot.quarantined;
  const activeAlertText = isCorruptOrQuarantined
    ? ((notice?.tone === "error" ? notice.text : snapshot.errorMessage) ??
      "保存データが保護・隔離されています。")
    : notice?.tone === "error"
      ? notice.text
      : null;
  const activeStatusText = !activeAlertText && notice?.tone === "info" ? notice.text : null;

  const activePresetId = useMemo(() => {
    const found = CINEMA_RACK_FOCUS_PRESETS.find(
      (p) =>
        p.settings.sensor === settings.sensor &&
        p.settings.focalLengthMm === settings.focalLengthMm &&
        p.settings.fStop === settings.fStop &&
        p.settings.apertureBladeShape === settings.apertureBladeShape &&
        p.settings.anamorphicSqueeze === settings.anamorphicSqueeze,
    );
    return found?.id ?? null;
  }, [settings]);

  const numericControls: readonly {
    readonly key: NumericFieldKey;
    readonly label: string;
    readonly unit: string;
    readonly min: number;
    readonly max: number;
    readonly step: string;
  }[] = [
    {
      key: "focalLengthMm",
      label: "焦点距離",
      unit: "mm",
      min: MIN_FOCAL_LENGTH_MM,
      max: MAX_FOCAL_LENGTH_MM,
      step: "1",
    },
    { key: "fStop", label: "F値", unit: "", min: MIN_F_STOP, max: MAX_F_STOP, step: "0.1" },
    {
      key: "anamorphicSqueeze",
      label: "アナモ比",
      unit: "x",
      min: MIN_ANAMORPHIC_SQUEEZE,
      max: MAX_ANAMORPHIC_SQUEEZE,
      step: "0.05",
    },
    {
      key: "catEyeVignettePct",
      label: "口径食",
      unit: "%",
      min: MIN_CAT_EYE_PCT,
      max: MAX_CAT_EYE_PCT,
      step: "1",
    },
    {
      key: "focusBreathingPct",
      label: "ブリージング",
      unit: "%",
      min: MIN_FOCUS_BREATHING_PCT,
      max: MAX_FOCUS_BREATHING_PCT,
      step: "0.5",
    },
    {
      key: "subjectDistanceM",
      label: "被写体距離",
      unit: "m",
      min: MIN_DISTANCE_M,
      max: MAX_DISTANCE_M,
      step: "0.05",
    },
    {
      key: "clipDurationSec",
      label: "基準クリップ尺",
      unit: "s",
      min: MIN_CLIP_DURATION_SEC,
      max: MAX_CLIP_DURATION_SEC,
      step: "0.5",
    },
  ];

  return (
    <div
      data-testid="cinema-rack-focus-panel"
      className="min-w-0 border-t border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      <button
        type="button"
        data-testid="cinema-rack-focus-toggle"
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        disabled={disabled}
        onClick={handleToggleOpen}
        onKeyDown={(e) =>
          handleGuardedButtonKeyDown(e, handleToggleOpen, { allowWhileQuarantined: true })
        }
        className={`flex w-full min-w-0 items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Aperture className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="min-w-0 break-words">シネマ光学・フォーカス送り</span>
        </span>
        <span
          className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
            isCorruptOrQuarantined
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
          }`}
        >
          {isCorruptOrQuarantined
            ? "隔離中"
            : `${formatOpticalNumber(settings.focalLengthMm, 0)}mm f/${formatOpticalNumber(settings.fStop, 1)}`}
        </span>
      </button>

      {/* Alert/status banner and quarantine clear trigger stay OUTSIDE the collapsible body */}
      {activeAlertText && (
        <div
          role="alert"
          data-testid="cinema-rack-focus-alert"
          className="m-2 flex flex-col gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{activeAlertText}</span>
          </div>
          {isCorruptOrQuarantined && (
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                data-testid="cinema-rack-focus-clear-quarantine-btn"
                disabled={disabled}
                onClick={() =>
                  openConfirmModal(snapshot.globalCorrupted ? "clear_global" : "clear_quarantine")
                }
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(
                    e,
                    () =>
                      openConfirmModal(
                        snapshot.globalCorrupted ? "clear_global" : "clear_quarantine",
                      ),
                    { allowWhileQuarantined: true },
                  )
                }
                className={`inline-flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLASS}`}
              >
                <RotateCcw className="h-3 w-3 shrink-0" />
                <span>{snapshot.globalCorrupted ? "破損状態を解除" : "隔離を解除"}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {activeStatusText && (
        <div
          role="status"
          data-testid="cinema-rack-focus-status"
          className="m-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] break-words"
        >
          {activeStatusText}
        </div>
      )}

      {/* Confirmation modal stays outside collapsible body so quarantine clear works while collapsed */}
      {confirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${idPrefix}-confirm-title`}
          data-testid="cinema-rack-focus-confirm-modal"
          className="m-2 space-y-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-popover)] p-2.5 text-[10px] text-[var(--text-primary)]"
        >
          <p id={`${idPrefix}-confirm-title`} className="font-semibold break-words">
            {confirmModal.title}
          </p>
          <p className="text-[var(--text-secondary)] break-words">{confirmModal.description}</p>
          <div className="flex flex-wrap justify-end gap-1.5">
            <button
              type="button"
              data-testid="cinema-rack-focus-confirm-cancel"
              disabled={disabled}
              onClick={() => setConfirmModal(null)}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, () => setConfirmModal(null), {
                  allowWhileQuarantined: true,
                })
              }
              className={`min-h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="cinema-rack-focus-confirm-ok"
              disabled={disabled}
              onClick={handleConfirmClick}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, () => handleConfirmExecute(confirmModal), {
                  allowWhileQuarantined: true,
                })
              }
              className={`min-h-[26px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLASS}`}
            >
              {confirmModal.confirmLabel}
            </button>
          </div>
        </div>
      )}

      {open && (
        <div
          id={`${idPrefix}-body`}
          data-testid="cinema-rack-focus-body"
          className="min-w-0 space-y-2.5 px-2.5 py-2.5 text-[10px] text-[var(--text-primary)]"
        >
          {!clipId && (
            <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] break-words">
              クリップ未選択のため、既定の設計スコープで試算・保存しています。
            </p>
          )}

          {/* Ops bar: Undo / Redo / Reset */}
          <div className="flex flex-wrap items-center justify-between gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="cinema-rack-focus-undo-btn"
                disabled={isLocked || !snapshot.canUndo}
                onClick={handleUndo}
                onKeyDown={(e) => handleGuardedButtonKeyDown(e, handleUndo)}
                className={`inline-flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="cinema-rack-focus-redo-btn"
                disabled={isLocked || !snapshot.canRedo}
                onClick={handleRedo}
                onKeyDown={(e) => handleGuardedButtonKeyDown(e, handleRedo)}
                className={`inline-flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>やり直し</span>
              </button>
            </div>
            <button
              type="button"
              data-testid="cinema-rack-focus-reset-btn"
              disabled={isLocked}
              onClick={() => openConfirmModal("reset_scope")}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, () => openConfirmModal("reset_scope"))
              }
              className={`inline-flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
            >
              <RotateCcw className="h-3 w-3 shrink-0" />
              <span>既定に戻す</span>
            </button>
          </div>

          {/* 6 Cinema Presets */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              シネマ演出見本（6種）
            </div>
            <div className="grid grid-cols-2 gap-1">
              {CINEMA_RACK_FOCUS_PRESETS.map((preset) => {
                const active = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`cinema-rack-focus-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={isLocked}
                    title={preset.description}
                    onClick={() => handleApplyPreset(preset.id)}
                    onKeyDown={(e) =>
                      handleGuardedButtonKeyDown(e, () => handleApplyPreset(preset.id))
                    }
                    className={`min-h-[28px] min-w-0 rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium break-words ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    } ${DISABLED_CLASS}`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-time Optical Metrics */}
          <div
            data-testid="cinema-rack-focus-metrics"
            className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 tabular-nums"
          >
            <div className="min-w-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">現在ピント / 速度</div>
              <div
                data-testid="cinema-metric-focus"
                className="text-[11px] font-semibold break-words"
              >
                {formatDistanceM(optics.activeFocusDistanceM)} ·{" "}
                {formatOpticalNumber(optics.focusSpeedMps, 2)} m/s
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">過焦点距離 H</div>
              <div
                data-testid="cinema-metric-hyperfocal"
                className="text-[11px] font-semibold break-words"
              >
                {formatDistanceM(optics.hyperfocalDistanceM)}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">近点 Dn / 遠点 Df</div>
              <div
                data-testid="cinema-metric-near-far"
                className="text-[11px] font-semibold break-words"
              >
                {formatDistanceM(optics.nearPointM)} / {formatDistanceM(optics.farPointM)}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">被写界深度幅</div>
              <div
                data-testid="cinema-metric-dof"
                className="text-[11px] font-semibold break-words"
              >
                {formatDistanceM(optics.dofWidthM)}
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">錯乱円径 CoC</div>
              <div
                data-testid="cinema-metric-coc"
                className="text-[11px] font-semibold break-words"
              >
                {formatOpticalNumber(optics.subjectCocMm, 4)} mm
              </div>
            </div>
            <div className="min-w-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-1">
              <div className="text-[10px] text-[var(--text-secondary)]">画角変化率</div>
              <div
                data-testid="cinema-metric-breathing"
                className="text-[11px] font-semibold break-words"
              >
                {formatOpticalNumber(optics.fovChangePct, 2)}%
              </div>
            </div>
          </div>

          {/* Live SVG: DOF Zone & Rack Focus Curve */}
          <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>被写界深度ゾーン＆フォーカス送り曲線</span>
              <span className="tabular-nums">上限 {maxDisplayDistanceM}m</span>
            </div>
            <svg
              data-testid="cinema-rack-focus-curve-svg"
              viewBox="0 0 280 112"
              role="img"
              aria-label="被写界深度ゾーンとフォーカス送り曲線図"
              className="block h-auto w-full rounded-[2px] bg-[var(--bg-canvas)]"
            >
              <rect
                x={dofSvgData.x0}
                y={dofSvgData.y0}
                width={dofSvgData.w}
                height={dofSvgData.h}
                fill="var(--bg-panel)"
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              <rect
                x={dofSvgData.x0 + 1}
                y={dofSvgData.dofY}
                width={dofSvgData.w - 2}
                height={dofSvgData.dofH}
                fill="var(--tone-emerald-bg)"
                stroke="var(--tone-emerald-border)"
                strokeWidth="0.75"
              />
              <path
                d={dofSvgData.curvePath}
                fill="none"
                stroke="var(--accent-focus)"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <line
                x1={dofSvgData.playheadX}
                y1={dofSvgData.y0}
                x2={dofSvgData.playheadX}
                y2={dofSvgData.y0 + dofSvgData.h}
                stroke="var(--status-danger)"
                strokeWidth="1.5"
                strokeDasharray="3 2"
              />
              {dofSvgData.dots.map((dot) => (
                <circle
                  key={dot.id}
                  cx={dot.cx}
                  cy={dot.cy}
                  r="3.5"
                  fill={dot.locked ? "var(--status-warn)" : "var(--accent-focus)"}
                  stroke="var(--bg-canvas)"
                  strokeWidth="1"
                />
              ))}
              <text x="24" y="107" fill="var(--text-secondary)" fontSize="10">
                0%
              </text>
              <text x="242" y="107" fill="var(--text-secondary)" fontSize="10">
                100%
              </text>
            </svg>
          </div>

          {/* Live SVG: Aperture Blades & Cat-Eye Bokeh Preview */}
          <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>絞り羽根＆口径食ボケ玉プレビュー</span>
              <span className="tabular-nums">中央 / 四隅</span>
            </div>
            <svg
              data-testid="cinema-rack-focus-bokeh-svg"
              viewBox="0 0 280 92"
              role="img"
              aria-label="絞り羽根形状と口径食のボケ玉プレビュー図"
              className="block h-auto w-full rounded-[2px] bg-[var(--bg-canvas)]"
            >
              <polygon
                points={bokehSvgData.centerPoints}
                fill="var(--tone-blue-bg-strong)"
                stroke="var(--accent-focus)"
                strokeWidth="1.8"
              />
              <polygon
                points={bokehSvgData.cornerPoints}
                fill="var(--tone-amber-bg-strong)"
                stroke="var(--status-warn)"
                strokeWidth="1.5"
              />
              <text x="68" y="87" fill="var(--text-secondary)" fontSize="10">
                中央
              </text>
              <text x="190" y="87" fill="var(--text-secondary)" fontSize="10">
                四隅
              </text>
            </svg>
          </div>

          {/* Playhead slider */}
          <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="flex items-center justify-between gap-1">
              <label
                htmlFor={`${idPrefix}-playhead`}
                className="font-medium text-[var(--text-primary)]"
              >
                現在時刻（フォーカス送り位置）
              </label>
              <span className="tabular-nums text-[var(--text-secondary)]">
                {formatOpticalNumber(settings.playheadPct, 1)}%
              </span>
            </div>
            <input
              id={`${idPrefix}-playhead`}
              data-testid="cinema-playhead-slider"
              type="range"
              min={MIN_PLAYHEAD_PCT}
              max={MAX_PLAYHEAD_PCT}
              step={1}
              disabled={isLocked}
              value={settings.playheadPct}
              onChange={(e) => {
                const v = parseStrictFiniteNumber(e.target.value);
                if (v !== null) applyUpdate({ ...settings, playheadPct: v });
              }}
              className="w-full"
            />
          </div>

          {/* Sensor & Aperture Blade Selects */}
          <div className="grid grid-cols-1 gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <label className="space-y-0.5">
              <span className="block text-[10px] text-[var(--text-secondary)]">センサー規格</span>
              <select
                data-testid="cinema-sensor-select"
                disabled={isLocked}
                value={settings.sensor}
                onChange={(e) =>
                  applyUpdate(
                    { ...settings, sensor: e.target.value as SensorFormatId },
                    "センサー規格を変更しました。",
                  )
                }
                className={`h-[26px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CLASS}`}
              >
                {SENSOR_SPECS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-0.5">
              <span className="block text-[10px] text-[var(--text-secondary)]">絞り羽根形状</span>
              <select
                data-testid="cinema-blade-select"
                disabled={isLocked}
                value={settings.apertureBladeShape}
                onChange={(e) =>
                  applyUpdate(
                    { ...settings, apertureBladeShape: e.target.value as ApertureBladeShape },
                    "絞り羽根形状を変更しました。",
                  )
                }
                className={`h-[26px] w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CLASS}`}
              >
                {APERTURE_BLADE_OPTIONS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Numeric Optics Controls */}
          <div className="grid grid-cols-2 gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            {numericControls.map((ctrl) => {
              const err = numericErrors[ctrl.key];
              const inputId = `${idPrefix}-${ctrl.key}`;
              return (
                <div key={ctrl.key} className="min-w-0 space-y-0.5">
                  <label
                    htmlFor={inputId}
                    className="block text-[10px] text-[var(--text-secondary)] break-words"
                  >
                    {ctrl.label}
                    {ctrl.unit ? ` (${ctrl.unit})` : ""}
                  </label>
                  <input
                    id={inputId}
                    data-testid={`cinema-input-${ctrl.key}`}
                    type="number"
                    step={ctrl.step}
                    min={ctrl.min}
                    max={ctrl.max}
                    disabled={isLocked}
                    aria-invalid={Boolean(err)}
                    value={drafts[ctrl.key]}
                    onChange={(e) => handleNumericDraftChange(ctrl.key, e.target.value)}
                    onBlur={(e) =>
                      commitNumericField(ctrl.key, e.target.value, ctrl.min, ctrl.max, ctrl.label)
                    }
                    className={`h-[24px] w-full min-w-0 rounded-[2px] border px-1.5 text-[10px] tabular-nums outline-none ${
                      err
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus:border-[var(--accent-focus)]"
                    } ${DISABLED_CLASS}`}
                  />
                </div>
              );
            })}
          </div>

          {/* Focus Keyframes List & Add Form */}
          <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-semibold text-[var(--text-secondary)]">
                フォーカス送りキーフレーム ({settings.keyframes.length}/{MAX_FOCUS_KEYFRAMES})
              </span>
              <button
                type="button"
                data-testid="cinema-kf-clear-btn"
                disabled={isLocked || settings.keyframes.length === 0}
                onClick={() => openConfirmModal("clear_keyframes")}
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(e, () => openConfirmModal("clear_keyframes"))
                }
                className={`min-h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CLASS}`}
              >
                全消去
              </button>
            </div>

            <div className="space-y-1">
              {settings.keyframes.map((kf) => (
                <div
                  key={kf.id}
                  data-testid={`cinema-kf-row-${kf.id}`}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
                >
                  <div className="min-w-0 flex-1 tabular-nums break-words">
                    <span className="font-semibold text-[var(--text-primary)]">
                      {formatOpticalNumber(kf.timePct, 1)}% ·{" "}
                      {formatOpticalNumber(kf.focusDistanceM, 2)}m
                    </span>
                    {kf.label && (
                      <span className="ml-1 text-[var(--text-secondary)]">{kf.label}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <select
                      aria-label={`${kf.label || kf.id} のイージング`}
                      disabled={isLocked || kf.locked}
                      value={kf.easing}
                      onChange={(e) =>
                        handleKeyframeEasingChange(kf.id, e.target.value as FocusEasing)
                      }
                      className={`h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] ${DISABLED_CLASS}`}
                    >
                      {FOCUS_EASING_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-testid={`cinema-kf-lock-${kf.id}`}
                      aria-label={kf.locked ? "ロックを解除" : "ロック"}
                      aria-pressed={kf.locked}
                      disabled={isLocked}
                      onClick={() => handleToggleKeyframeLock(kf.id, !kf.locked)}
                      onKeyDown={(e) =>
                        handleGuardedButtonKeyDown(e, () =>
                          handleToggleKeyframeLock(kf.id, !kf.locked),
                        )
                      }
                      className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
                    >
                      {kf.locked ? (
                        <Lock className="h-3 w-3 text-[var(--status-warn)]" />
                      ) : (
                        <Unlock className="h-3 w-3 text-[var(--text-secondary)]" />
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid={`cinema-kf-delete-${kf.id}`}
                      aria-label="キーフレームを削除"
                      disabled={isLocked || kf.locked}
                      onClick={() => handleDeleteKeyframe(kf.id)}
                      onKeyDown={(e) =>
                        handleGuardedButtonKeyDown(e, () => handleDeleteKeyframe(kf.id))
                      }
                      className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLASS}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] pt-1.5">
              <input
                type="number"
                aria-label="追加キーフレーム時刻 (%)"
                data-testid="cinema-kf-add-time"
                aria-invalid={Boolean(kfErrors.time)}
                placeholder="時刻%"
                disabled={isLocked}
                value={kfTimeDraft}
                onChange={(e) => setKfTimeDraft(e.target.value)}
                className={`h-[24px] min-w-0 rounded-[2px] border px-1.5 text-[10px] tabular-nums ${
                  kfErrors.time
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                } ${DISABLED_CLASS}`}
              />
              <input
                type="number"
                step="0.05"
                aria-label="追加キーフレーム距離 (m)"
                data-testid="cinema-kf-add-dist"
                aria-invalid={Boolean(kfErrors.dist)}
                placeholder="距離m"
                disabled={isLocked}
                value={kfDistDraft}
                onChange={(e) => setKfDistDraft(e.target.value)}
                className={`h-[24px] min-w-0 rounded-[2px] border px-1.5 text-[10px] tabular-nums ${
                  kfErrors.dist
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                } ${DISABLED_CLASS}`}
              />
              <select
                aria-label="追加キーフレームのイージング"
                data-testid="cinema-kf-add-easing"
                disabled={isLocked}
                value={kfEasingDraft}
                onChange={(e) => setKfEasingDraft(e.target.value as FocusEasing)}
                className={`h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] ${DISABLED_CLASS}`}
              >
                {FOCUS_EASING_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label="追加キーフレームのラベル"
                data-testid="cinema-kf-add-label"
                aria-invalid={Boolean(kfErrors.label)}
                placeholder="ラベル（任意）"
                disabled={isLocked}
                value={kfLabelDraft}
                onChange={(e) => setKfLabelDraft(e.target.value)}
                className={`h-[24px] min-w-0 rounded-[2px] border px-1.5 text-[10px] ${
                  kfErrors.label
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                } ${DISABLED_CLASS}`}
              />
            </div>
            <button
              type="button"
              data-testid="cinema-kf-add-btn"
              disabled={isLocked || settings.keyframes.length >= MAX_FOCUS_KEYFRAMES}
              onClick={handleAddKeyframe}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, handleAddKeyframe)}
              className={`flex min-h-[26px] w-full items-center justify-center gap-1 rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_CLASS}`}
            >
              <Plus className="h-3 w-3 shrink-0" />
              <span>キーフレームを追加</span>
            </button>
          </div>

          {/* 4-Format Export & JSON Import */}
          <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              書き出し・読込
            </div>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  ["json", "JSON"],
                  ["csv", "CSV"],
                  ["markdown", "MD"],
                  ["svg", "SVG"],
                ] as const
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`cinema-export-${fmt}-btn`}
                  disabled={disabled}
                  onClick={() => handleExport(fmt)}
                  onKeyDown={(e) =>
                    handleGuardedButtonKeyDown(e, () => handleExport(fmt), {
                      allowWhileQuarantined: true,
                    })
                  }
                  className={`inline-flex min-h-[24px] items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <input
                ref={fileInputRef}
                data-testid="cinema-import-file-input"
                type="file"
                accept=".json,application/json"
                disabled={isLocked}
                onChange={handleImportFileChange}
                className="sr-only"
              />
              <button
                type="button"
                data-testid="cinema-import-btn"
                disabled={isLocked}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(e, () => fileInputRef.current?.click())
                }
                className={`inline-flex min-h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>JSON 設定ファイルを読込</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
