/**
 * シネマカメラ光学・物理被写界深度・ドリーズーム連動＆AOV マルチパス合成エネルギー整合スタジオパネル。
 * - 初期折りたたみ（折りたたみ時は localStorage.setItem / removeItem 0 回、読取専用ハイドレートで隔離バナー常時可視）
 * - 親 disabled={true} 時も隔離/破損バナー＆確認モーダル表示維持（操作ボタンは両側ガードで無効化）
 * - 単一 role="alert" 排他（優先: ストレージ破損/隔離 ＞ 操作/読込エラー ＞ 入力検証エラー）＋ role="status"
 * - 確認モーダル同一バッチ 2 連打防止（WeakSet＋閉鎖までロック保持）・LIFO Escape（window keydown ゼロ）
 * - FileReader 世代管理・先行退避・自己中断 WeakSet・保護遷移中断・onload 再検査
 * - blob: 3 点検証＆try/finally＆不正 URL 非 revoke
 * - ボタン両側ガード＆IME/repeat/修飾キー非遮断（blockedKeyTargetRef）
 * 全色トークンは `src/styles/theme.css` の定義済み CSS 変数のみ使用する。
 */

import {
  Aperture,
  ChevronDown,
  ChevronRight,
  Download,
  FileUp,
  Redo2,
  ShieldAlert,
  Undo2,
  X,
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
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildAovFogProfileSvg,
  buildCinemaCameraOpticsCsv,
  buildCinemaCameraOpticsJsonPack,
  buildCinemaCameraOpticsMarkdown,
  buildOpticsFrustumDofSvg,
  CINEMA_OPTICS_PRESETS,
  CINEMA_SENSORS,
  type CinemaCameraOpticsState,
  type CinemaOpticsPresetId,
  type CinemaSensorId,
  createStateFromPreset,
  DARK_SVG_PALETTE,
  evaluateCinemaCameraOptics,
  LIGHT_SVG_PALETTE,
  OPTICS_FIELD_RANGES,
  PACK_JSON_LIMITS,
  parseCinemaCameraOpticsJsonPack,
  validateCinemaCameraOpticsInput,
} from "./cinemaCameraOpticsAovEngine";
import {
  defaultCinemaCameraOpticsStore,
  useCinemaCameraOpticsSnapshot,
} from "./cinemaCameraOpticsAovStore";

export interface CinemaCameraOpticsAovStudioPanelProps {
  readonly projectId?: string | null;
  readonly storage?: Storage | null;
  readonly defaultExpanded?: boolean;
  readonly disabled?: boolean;
}

type ConfirmAction =
  | { readonly kind: "clear-quarantine" }
  | { readonly kind: "import-json"; readonly state: CinemaCameraOpticsState };

const BLOB_REVOKE_DELAY_MS = 1500;
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

function isImeComposingKey(event: {
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  const ne = event.nativeEvent;
  return Boolean(
    event.isComposing || ne?.isComposing || event.keyCode === 229 || ne?.keyCode === 229,
  );
}

function isBlockedActivationKey(event: ReactKeyboardEvent<HTMLElement>): boolean {
  if (event.key !== "Enter" && event.key !== " ") return false;
  return Boolean(
    isImeComposingKey(event) || event.repeat || event.altKey || event.ctrlKey || event.metaKey,
  );
}

function isValidBlobUrl(url: unknown): url is string {
  return typeof url === "string" && url.startsWith("blob:");
}

function safeFmt(value: number | null | undefined, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return (value === 0 ? 0 : value).toFixed(digits);
}

export function CinemaCameraOpticsAovStudioPanel({
  projectId,
  storage,
  defaultExpanded = false,
  disabled = false,
}: CinemaCameraOpticsAovStudioPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const modalTitleId = `${uid}-modal-title`;

  const store = defaultCinemaCameraOpticsStore;
  const snapshot = useCinemaCameraOpticsSnapshot(projectId, storage, store);
  const state = snapshot.state;
  const isProtected = snapshot.isQuarantined || snapshot.isTopLevelCorrupted;

  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [shareText, setShareText] = useState<string>("");
  const [importingFile, setImportingFile] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(expanded);
  const disabledRef = useRef<boolean>(disabled);
  const isProtectedRef = useRef<boolean>(isProtected);
  const projectIdRef = useRef<string | null | undefined>(projectId);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileReaderRef = useRef<FileReader | null>(null);
  const fileReadGenRef = useRef<number>(0);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());

  const handledConfirmEventsRef = useRef<WeakSet<object>>(new WeakSet());
  const handledConfirmActionsRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const confirmInFlightRef = useRef<boolean>(false);
  const confirmActionRef = useRef<ConfirmAction | null>(null);

  const blockedKeyTargetRef = useRef<EventTarget | null>(null);

  const blobUrlsRef = useRef<Set<string>>(new Set());
  const blobTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const revokedUrlsRef = useRef<Set<string>>(new Set());

  isOpenRef.current = expanded;
  disabledRef.current = disabled;
  isProtectedRef.current = isProtected;
  projectIdRef.current = projectId;
  confirmActionRef.current = confirmAction;

  const evaluation = useMemo(() => evaluateCinemaCameraOptics(state), [state]);

  const setOkStatus = useCallback((msg: string) => {
    setActionError(null);
    setStatusMessage(msg);
  }, []);

  const setOpError = useCallback((msg: string) => {
    setStatusMessage(null);
    setActionError(msg);
  }, []);

  const abortActiveReader = useCallback(() => {
    const reader = fileReaderRef.current;
    fileReaderRef.current = null;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // 中断例外は吸収する
      }
    }
    if (isMountedRef.current) {
      setImportingFile(false);
    }
  }, []);

  // 保護遷移・作品切替・disabled 化時に進行中 FileReader を中断し、確認モーダルを閉じる
  const prevProjectRef = useRef<string | null | undefined>(projectId);
  useEffect(() => {
    const projectChanged = prevProjectRef.current !== projectId;
    prevProjectRef.current = projectId;
    if (projectChanged) {
      fileReadGenRef.current += 1;
      abortActiveReader();
      setConfirmAction(null);
      confirmInFlightRef.current = false;
      setActionError(null);
      setValidationError(null);
      setStatusMessage(null);
    }
  }, [projectId, abortActiveReader]);

  useEffect(() => {
    if (disabled || isProtected) {
      fileReadGenRef.current += 1;
      abortActiveReader();
      if (isProtected && confirmActionRef.current?.kind === "import-json") {
        setConfirmAction(null);
        confirmInFlightRef.current = false;
      }
    }
  }, [disabled, isProtected, abortActiveReader]);

  // 確認モーダル閉鎖時にロック解除
  useEffect(() => {
    if (!confirmAction) {
      confirmInFlightRef.current = false;
    }
  }, [confirmAction]);

  // LIFO Escape 登録（window.addEventListener("keydown") ゼロ）
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  // アンマウント時クリーンアップ（FileReader 中断・Blob 即時回収）
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      fileReadGenRef.current += 1;
      abortActiveReader();
      for (const t of blobTimersRef.current) {
        clearTimeout(t);
      }
      blobTimersRef.current.clear();
      for (const url of blobUrlsRef.current) {
        if (!revokedUrlsRef.current.has(url) && isValidBlobUrl(url)) {
          revokedUrlsRef.current.add(url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // 回収例外は吸収する
          }
        }
      }
      blobUrlsRef.current.clear();
    };
  }, [abortActiveReader]);

  // ボタン IME / repeat / 修飾キー誤発動ガード（keydown で preventDefault せず非遮断とし click 側で消費）
  const handleGuardKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isBlockedActivationKey(event)) {
      blockedKeyTargetRef.current = event.currentTarget;
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleGuardKeyUp = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (blockedKeyTargetRef.current === event.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleGuardBlur = useCallback((event: { readonly currentTarget: EventTarget }) => {
    if (blockedKeyTargetRef.current === event.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleGuardPointerDown = useCallback((event: { readonly currentTarget: EventTarget }) => {
    if (blockedKeyTargetRef.current === event.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const consumeBlockedKeyClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>): boolean => {
      if (event.defaultPrevented) return true;
      if (blockedKeyTargetRef.current && blockedKeyTargetRef.current === event.currentTarget) {
        blockedKeyTargetRef.current = null;
        return true;
      }
      return false;
    },
    [],
  );

  const guardedButtonProps = {
    onKeyDown: handleGuardKeyDown,
    onKeyUp: handleGuardKeyUp,
    onBlur: handleGuardBlur,
    onPointerDown: handleGuardPointerDown,
  };

  // 単一 blob: 書き出しヘルパー（3 点検証 & try/finally）
  const downloadBlobText = useCallback(
    (content: string, filename: string, mimeType: string, successLabel: string) => {
      if (disabledRef.current) return;
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setOpError("この環境ではファイル書き出しに対応していません。");
        return;
      }
      let createdUrl: string | null = null;
      let clicked = false;
      try {
        const blob = new Blob([content], { type: mimeType });
        const rawUrl = URL.createObjectURL(blob);
        if (!isValidBlobUrl(rawUrl)) {
          setOpError("不正なダウンロード URL が生成されたため書き出しを中止しました。");
          return;
        }
        createdUrl = rawUrl;
        blobUrlsRef.current.add(createdUrl);

        const anchor = document.createElement("a");
        anchor.href = createdUrl;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        try {
          anchor.click();
          clicked = true;
        } finally {
          if (anchor.parentNode) {
            anchor.parentNode.removeChild(anchor);
          }
        }
      } catch {
        // 失敗時は成功通知を抑止し、有効な blob: URL は即時回収する
        if (createdUrl && !revokedUrlsRef.current.has(createdUrl) && isValidBlobUrl(createdUrl)) {
          revokedUrlsRef.current.add(createdUrl);
          blobUrlsRef.current.delete(createdUrl);
          try {
            URL.revokeObjectURL(createdUrl);
          } catch {
            // 回収例外は吸収
          }
        }
        setOpError("ファイルの書き出しに失敗しました。");
        return;
      }

      if (clicked && createdUrl) {
        const targetUrl = createdUrl;
        const timer = setTimeout(() => {
          blobTimersRef.current.delete(timer);
          if (!revokedUrlsRef.current.has(targetUrl) && isValidBlobUrl(targetUrl)) {
            revokedUrlsRef.current.add(targetUrl);
            blobUrlsRef.current.delete(targetUrl);
            try {
              URL.revokeObjectURL(targetUrl);
            } catch {
              // 回収例外は吸収
            }
          }
        }, BLOB_REVOKE_DELAY_MS);
        blobTimersRef.current.add(timer);
        setOkStatus(successLabel);
      }
    },
    [setOkStatus, setOpError],
  );

  // 状態更新ラッパー（相互検証＆単一範囲チェック）
  const applyValidatedState = useCallback(
    (nextCandidate: CinemaCameraOpticsState, recordHistory = true, fieldKey?: string): boolean => {
      if (disabledRef.current || isProtectedRef.current) return false;
      const checked = validateCinemaCameraOpticsInput(nextCandidate);
      if (!checked.ok) {
        setValidationError(checked.error);
        setInvalidField(fieldKey ?? null);
        setStatusMessage(null);
        return false;
      }
      setValidationError(null);
      setInvalidField(null);
      const res = store.commitMutation(projectId, () => checked.state, {
        recordHistory,
        storage,
      });
      if (!res.ok) {
        setOpError(res.error ?? "設定の保存に失敗しました。");
        return false;
      }
      setActionError(null);
      return true;
    },
    [projectId, storage, setOpError],
  );

  const handleFieldNumberChange = useCallback(
    (key: keyof typeof OPTICS_FIELD_RANGES, raw: string) => {
      if (disabledRef.current || isProtectedRef.current) return;
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        setValidationError("有限の数値を入力してください。");
        setInvalidField(key);
        setStatusMessage(null);
        return;
      }
      applyValidatedState(
        {
          ...state,
          presetId: "custom",
          [key]: num,
          updatedAt: new Date().toISOString(),
        },
        true,
        key,
      );
    },
    [state, applyValidatedState],
  );

  const handleApplyPreset = useCallback(
    (presetId: CinemaOpticsPresetId) => {
      if (disabledRef.current || isProtectedRef.current) return;
      const next = createStateFromPreset(presetId, new Date().toISOString());
      const ok = applyValidatedState(next, true);
      if (ok) {
        setOkStatus(`見本「${next.label}」を適用しました。`);
      }
    },
    [applyValidatedState, setOkStatus],
  );

  const handleImportJsonText = useCallback(
    (rawText: string) => {
      if (disabledRef.current || isProtectedRef.current) return;
      const parsed = parseCinemaCameraOpticsJsonPack(rawText);
      if (!parsed.ok) {
        setOpError(parsed.error);
        return;
      }
      setActionError(null);
      setValidationError(null);
      setConfirmAction({ kind: "import-json", state: parsed.state });
    },
    [setOpError],
  );

  const handleFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget;
      const selectedFile = input.files?.[0] ?? null;
      // 同一ファイル再選択で確実に onChange が再発火するようリセット
      input.value = "";
      if (!selectedFile) return;
      if (disabledRef.current || isProtectedRef.current || !isOpenRef.current) return;

      // 先行退避してから既存リーダーを中断（同期 projectId 照合用にも退避）
      fileReadGenRef.current += 1;
      const myGen = fileReadGenRef.current;
      const myProjectId = projectIdRef.current;
      abortActiveReader();

      if (selectedFile.size === 0) {
        setOpError("選択されたファイルが空です。");
        return;
      }
      if (selectedFile.size > PACK_JSON_LIMITS.maxBytes) {
        setOpError(
          `ファイルサイズ（${selectedFile.size} bytes）が上限（${PACK_JSON_LIMITS.maxBytes} bytes）を超過しています。`,
        );
        return;
      }
      if (typeof FileReader === "undefined") {
        setOpError("この環境ではファイル読み込みに対応していません。");
        return;
      }

      const reader = new FileReader();
      fileReaderRef.current = reader;
      setImportingFile(true);
      setActionError(null);

      reader.onload = () => {
        if (selfAbortedReadersRef.current.has(reader)) return;
        if (fileReadGenRef.current !== myGen) return;
        if (projectIdRef.current !== myProjectId) return;
        fileReaderRef.current = null;
        if (!isMountedRef.current) return;
        setImportingFile(false);
        if (disabledRef.current || isProtectedRef.current || !isOpenRef.current) return;
        if (typeof reader.result !== "string") {
          setOpError("読み込み結果が文字列ではないため中止しました。");
          return;
        }
        setShareText(reader.result);
        handleImportJsonText(reader.result);
      };

      reader.onerror = () => {
        if (selfAbortedReadersRef.current.has(reader)) return;
        if (fileReadGenRef.current !== myGen) return;
        if (projectIdRef.current !== myProjectId) return;
        fileReaderRef.current = null;
        if (!isMountedRef.current) return;
        setImportingFile(false);
        setOpError("ファイルの読み込みに失敗しました。");
      };

      reader.onabort = () => {
        if (selfAbortedReadersRef.current.has(reader)) return;
        if (fileReadGenRef.current !== myGen) return;
        if (projectIdRef.current !== myProjectId) return;
        fileReaderRef.current = null;
        if (!isMountedRef.current) return;
        setImportingFile(false);
      };

      try {
        reader.readAsText(selectedFile, "utf-8");
      } catch {
        selfAbortedReadersRef.current.add(reader);
        fileReaderRef.current = null;
        setImportingFile(false);
        setOpError("ファイルの読み込みを開始できませんでした。");
      }
    },
    [abortActiveReader, handleImportJsonText, setOpError],
  );

  const handleConfirmExecute = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(event)) return;
      if (disabledRef.current) return;
      const action = confirmActionRef.current;
      if (!action) return;
      // 同一バッチ 2 連打防止（イベント WeakSet + アクション WeakSet + ロック）
      if (
        handledConfirmEventsRef.current.has(event) ||
        handledConfirmActionsRef.current.has(action) ||
        confirmInFlightRef.current
      ) {
        return;
      }
      if (event.nativeEvent && typeof event.nativeEvent === "object") {
        if (handledConfirmEventsRef.current.has(event.nativeEvent)) return;
        handledConfirmEventsRef.current.add(event.nativeEvent);
      }
      handledConfirmEventsRef.current.add(event);
      handledConfirmActionsRef.current.add(action);
      confirmInFlightRef.current = true;

      if (action.kind === "clear-quarantine") {
        const res = store.clearProjectQuarantine(projectIdRef.current, storage);
        if (!res.ok) {
          setOpError(res.error ?? "隔離解除に失敗しました。");
          setConfirmAction(null);
          return;
        }
        setValidationError(null);
        setOkStatus("隔離を解除し、既定の光学設定で初期化しました。");
        setConfirmAction(null);
        return;
      }

      if (isProtectedRef.current) {
        setOpError("隔離中のため上書き読込できません。先に隔離を解除してください。");
        setConfirmAction(null);
        return;
      }
      const res = store.commitMutation(projectIdRef.current, () => action.state, {
        recordHistory: true,
        storage,
      });
      if (!res.ok) {
        setOpError(res.error ?? "設定の読み込みに失敗しました。");
        setConfirmAction(null);
        return;
      }
      setValidationError(null);
      setOkStatus(`JSON パック「${action.state.label}」を読み込みました。`);
      setConfirmAction(null);
    },
    [consumeBlockedKeyClick, storage, setOkStatus, setOpError],
  );

  // 単一 role="alert" 排他（優先: ストレージ破損/隔離 ＞ 操作/読込エラー ＞ 入力検証エラー）
  const activeAlertMessage = isProtected
    ? (snapshot.quarantineReason ?? "保存データが破損・隔離されています。")
    : (actionError ?? validationError ?? snapshot.lastError);

  // 2 種のインライン SVG ジオメトリ（CSS 変数のみでテーマ自動切替）
  const frustumPlot = useMemo(() => {
    const camX = 28;
    const midY = 66;
    const maxW = 280;
    const farRef = Math.max(
      evaluation.effectiveBackgroundDistanceM * 1.1,
      evaluation.effectiveCameraDistanceM * 1.3,
      evaluation.farFocusInfinite
        ? evaluation.effectiveBackgroundDistanceM
        : (evaluation.farFocusM ?? 0) * 1.05,
      10,
    );
    const toX = (m: number) =>
      Math.max(camX, Math.min(camX + maxW, camX + (Math.max(0, m) / farRef) * maxW));
    const halfRad = Math.min(Math.PI * 0.42, (evaluation.hfovDeg * Math.PI) / 360);
    const halfH = Math.min(46, Math.max(10, Math.tan(halfRad) * maxW * 0.25));
    const nearX = toX(evaluation.nearFocusM);
    const farX = evaluation.farFocusInfinite
      ? camX + maxW
      : toX(evaluation.farFocusM ?? evaluation.effectiveCameraDistanceM);
    return {
      camX,
      midY,
      endX: camX + maxW,
      halfH,
      subjX: toX(evaluation.effectiveCameraDistanceM),
      bgX: toX(evaluation.effectiveBackgroundDistanceM),
      dollyBaseX: toX(state.dollyBaseDistanceM),
      dofX: Math.min(nearX, farX),
      dofW: Math.max(2, Math.abs(farX - nearX)),
    };
  }, [evaluation, state.dollyBaseDistanceM]);

  const fogPlot = useMemo(() => {
    const gx = 28;
    const gy = 8;
    const gw = 284;
    const gh = 40;
    const maxZ = Math.max(state.zFogFarM * 1.15, evaluation.effectiveBackgroundDistanceM * 1.1, 20);
    const pts: string[] = [];
    for (let i = 0; i <= 20; i += 1) {
      const d = (maxZ * i) / 20;
      const v = evaluation.fogRangeInvalid
        ? 1
        : Math.max(
            0,
            Math.min(1, (d - state.zFogNearM) / Math.max(0.001, state.zFogFarM - state.zFogNearM)),
          ) * state.zFogDensity;
      pts.push(`${(gx + (d / maxZ) * gw).toFixed(1)},${(gy + gh - v * gh).toFixed(1)}`);
    }
    return {
      gx,
      gy,
      gw,
      gh,
      maxZ,
      points: pts.join(" "),
      focusX: gx + Math.max(0, Math.min(1, evaluation.effectiveCameraDistanceM / maxZ)) * gw,
      bgX: gx + Math.max(0, Math.min(1, evaluation.effectiveBackgroundDistanceM / maxZ)) * gw,
    };
  }, [evaluation, state.zFogDensity, state.zFogFarM, state.zFogNearM]);

  const statusToneClass =
    evaluation.auditStatus === "fail"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : evaluation.auditStatus === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  const statusLabel =
    evaluation.auditStatus === "fail"
      ? "破綻"
      : evaluation.auditStatus === "warn"
        ? "警告"
        : "整合";

  const getExportPalette = () =>
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-theme") === "light"
      ? LIGHT_SVG_PALETTE
      : DARK_SVG_PALETTE;

  const fieldInvalidProps = (key: string) => ({
    "aria-invalid": invalidField === key ? ("true" as const) : undefined,
    "aria-describedby": invalidField === key ? `${uid}-alert` : undefined,
  });

  const renderConfirmModal = () => {
    if (!confirmAction) return null;
    const isClear = confirmAction.kind === "clear-quarantine";
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={modalTitleId}
        data-testid="cinema-cam-optics-modal"
        className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
      >
        <div className="w-full max-w-sm space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[11px] text-[var(--text-primary)]">
          <div className="flex items-center justify-between gap-2">
            <h3 id={modalTitleId} className="font-semibold">
              {isClear ? "隔離解除の確認" : "光学パック読込の確認"}
            </h3>
            <button
              type="button"
              aria-label="確認ダイアログを閉じる"
              disabled={disabled}
              {...guardedButtonProps}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e) || disabledRef.current) return;
                setConfirmAction(null);
              }}
              className={`rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
            {isClear
              ? "破損・隔離された保存データを破棄し、既定の Super35 50mm T2.8 設定で初期化します。よろしいですか？"
              : `「${confirmAction.state.label}」を現在の作品へ適用します（Undo 1 手で戻せます）。よろしいですか？`}
          </p>
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              data-testid="cinema-cam-optics-modal-cancel"
              disabled={disabled}
              {...guardedButtonProps}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e) || disabledRef.current) return;
                setConfirmAction(null);
              }}
              className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="cinema-cam-optics-modal-confirm"
              disabled={disabled}
              {...guardedButtonProps}
              onClick={handleConfirmExecute}
              className={`rounded-[2px] border px-2.5 py-1 text-[10px] font-medium ${
                isClear
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              {isClear ? "隔離を解除" : "適用する"}
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <section
      data-testid="cinema-cam-optics-section"
      className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
    >
      {/* ヘッダー（初期折りたたみ） */}
      <button
        type="button"
        data-testid="cinema-cam-optics-toggle"
        aria-expanded={expanded}
        aria-controls={bodyId}
        disabled={disabled}
        {...guardedButtonProps}
        onClick={(e) => {
          if (consumeBlockedKeyClick(e) || disabledRef.current) return;
          setExpanded((v) => !v);
        }}
        className={`flex w-full min-w-0 items-center justify-between gap-1 text-left text-[10px] font-semibold text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1">
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Aperture className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="min-w-0 break-words">シネマカメラ光学・パス合成検証</span>
        </span>
        <span
          className={`shrink-0 rounded-[2px] border px-1 py-0.5 text-[10px] font-medium ${statusToneClass}`}
        >
          {statusLabel}
        </span>
      </button>

      {/* 隔離・破損バナー（折りたたみ時・親 disabled 時も常時可視） */}
      {isProtected && (
        <div
          data-testid="cinema-cam-optics-quarantine-banner"
          className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 items-center gap-1 break-words">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>隔離保護中: 破損データを上書きせず保持しています。</span>
          </span>
          <button
            type="button"
            data-testid="cinema-cam-optics-quarantine-clear"
            disabled={disabled}
            {...guardedButtonProps}
            onClick={(e) => {
              if (consumeBlockedKeyClick(e) || disabledRef.current) return;
              setConfirmAction({ kind: "clear-quarantine" });
            }}
            className={`shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
          >
            隔離解除
          </button>
        </div>
      )}

      {/* 単一 role="alert" 排他＋ role="status" */}
      {activeAlertMessage && (
        <div
          id={`${uid}-alert`}
          role="alert"
          data-testid="cinema-cam-optics-alert"
          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {activeAlertMessage}
        </div>
      )}
      {!activeAlertMessage && statusMessage && (
        <div
          role="status"
          data-testid="cinema-cam-optics-status"
          className="min-w-0 break-words rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusMessage}
        </div>
      )}

      {expanded && (
        <div id={bodyId} className="min-w-0 space-y-2 pt-1 text-[10px]">
          {/* Undo / Redo & 6 種見本 */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-[var(--text-secondary)]">撮影プリセット（6種）</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="cinema-cam-optics-undo"
                aria-label="元に戻す"
                disabled={disabled || isProtected || snapshot.undoCount === 0}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e) || disabledRef.current || isProtectedRef.current)
                    return;
                  const res = store.undo(projectId, storage);
                  if (!res.ok) setOpError(res.error ?? "Undo に失敗しました。");
                }}
                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                data-testid="cinema-cam-optics-redo"
                aria-label="やり直す"
                disabled={disabled || isProtected || snapshot.redoCount === 0}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e) || disabledRef.current || isProtectedRef.current)
                    return;
                  const res = store.redo(projectId, storage);
                  if (!res.ok) setOpError(res.error ?? "Redo に失敗しました。");
                }}
                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1">
            {CINEMA_OPTICS_PRESETS.map((preset) => {
              const active = state.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`cinema-cam-optics-preset-${preset.id}`}
                  aria-pressed={active}
                  title={preset.description}
                  disabled={disabled || isProtected}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e)) return;
                    handleApplyPreset(preset.id);
                  }}
                  className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {preset.shortLabel}
                </button>
              );
            })}
          </div>

          {/* センサー規格・光学パラメータ */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <label className="block space-y-0.5">
              <span className="text-[var(--text-secondary)]">映画用センサー規格</span>
              <select
                data-testid="cinema-cam-optics-sensor"
                value={state.sensorId}
                disabled={disabled || isProtected}
                onChange={(e) => {
                  const sensorId = e.currentTarget.value as CinemaSensorId;
                  applyValidatedState({
                    ...state,
                    presetId: "custom",
                    sensorId,
                    updatedAt: new Date().toISOString(),
                  });
                }}
                className={`w-full rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[10px] ${DISABLED_BTN_CLASS}`}
              >
                {CINEMA_SENSORS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="block space-y-0.5">
                <span className="flex justify-between gap-1 text-[var(--text-secondary)]">
                  <span>焦点距離</span>
                  <span className="font-mono tabular-nums">{state.focalLengthMm.toFixed(0)}mm</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-focal"
                  type="range"
                  min={OPTICS_FIELD_RANGES.focalLengthMm.min}
                  max={OPTICS_FIELD_RANGES.focalLengthMm.max}
                  step={1}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("focalLengthMm")}
                  value={state.focalLengthMm}
                  onChange={(e) => handleFieldNumberChange("focalLengthMm", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>

              <label className="block space-y-0.5">
                <span className="flex justify-between gap-1 text-[var(--text-secondary)]">
                  <span>絞り</span>
                  <span className="font-mono tabular-nums">f/{state.apertureFStop.toFixed(1)}</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-aperture"
                  type="range"
                  min={OPTICS_FIELD_RANGES.apertureFStop.min}
                  max={OPTICS_FIELD_RANGES.apertureFStop.max}
                  step={0.1}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("apertureFStop")}
                  value={state.apertureFStop}
                  onChange={(e) => handleFieldNumberChange("apertureFStop", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>

              <label className="block space-y-0.5">
                <span className="flex justify-between gap-1 text-[var(--text-secondary)]">
                  <span>ピント距離</span>
                  <span className="font-mono tabular-nums">{state.focusDistanceM.toFixed(1)}m</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-focus"
                  type="range"
                  min={OPTICS_FIELD_RANGES.focusDistanceM.min}
                  max={Math.min(
                    OPTICS_FIELD_RANGES.focusDistanceM.max,
                    Math.max(1, state.backgroundDistanceM - 0.5),
                  )}
                  step={0.1}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("focusDistanceM")}
                  value={state.focusDistanceM}
                  onChange={(e) => handleFieldNumberChange("focusDistanceM", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>

              <label className="block space-y-0.5">
                <span className="flex justify-between gap-1 text-[var(--text-secondary)]">
                  <span>背景距離</span>
                  <span className="font-mono tabular-nums">
                    {state.backgroundDistanceM.toFixed(1)}m
                  </span>
                </span>
                <input
                  data-testid="cinema-cam-optics-bg"
                  type="range"
                  min={OPTICS_FIELD_RANGES.backgroundDistanceM.min}
                  max={OPTICS_FIELD_RANGES.backgroundDistanceM.max}
                  step={0.5}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("backgroundDistanceM")}
                  value={state.backgroundDistanceM}
                  onChange={(e) =>
                    handleFieldNumberChange("backgroundDistanceM", e.currentTarget.value)
                  }
                  className="st-range w-full"
                />
              </label>
            </div>

            {/* ドリーズーム同期トグル */}
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <label className="flex items-center justify-between gap-1 text-[var(--text-primary)]">
                <span>ドリーズーム同期（Vertigo効果）</span>
                <input
                  data-testid="cinema-cam-optics-dolly-toggle"
                  type="checkbox"
                  disabled={disabled || isProtected}
                  checked={state.dollyZoomEnabled}
                  onChange={(e) => {
                    const checked = e.currentTarget.checked;
                    applyValidatedState({
                      ...state,
                      presetId: "custom",
                      dollyZoomEnabled: checked,
                      updatedAt: new Date().toISOString(),
                    });
                  }}
                />
              </label>
              {state.dollyZoomEnabled && (
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="block space-y-0.5">
                    <span className="flex justify-between text-[var(--text-secondary)]">
                      <span>基準焦点</span>
                      <span className="font-mono tabular-nums">
                        {state.dollyBaseFocalMm.toFixed(0)}mm
                      </span>
                    </span>
                    <input
                      data-testid="cinema-cam-optics-dolly-focal"
                      type="range"
                      min={12}
                      max={300}
                      step={1}
                      disabled={disabled || isProtected}
                      {...fieldInvalidProps("dollyBaseFocalMm")}
                      value={state.dollyBaseFocalMm}
                      onChange={(e) =>
                        handleFieldNumberChange("dollyBaseFocalMm", e.currentTarget.value)
                      }
                      className="st-range w-full"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="flex justify-between text-[var(--text-secondary)]">
                      <span>基準距離</span>
                      <span className="font-mono tabular-nums">
                        {state.dollyBaseDistanceM.toFixed(1)}m
                      </span>
                    </span>
                    <input
                      data-testid="cinema-cam-optics-dolly-dist"
                      type="range"
                      min={0.3}
                      max={Math.min(100, Math.max(1, state.backgroundDistanceM - 0.5))}
                      step={0.5}
                      disabled={disabled || isProtected}
                      {...fieldInvalidProps("dollyBaseDistanceM")}
                      value={state.dollyBaseDistanceM}
                      onChange={(e) =>
                        handleFieldNumberChange("dollyBaseDistanceM", e.currentTarget.value)
                      }
                      className="st-range w-full"
                    />
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* 光学＆ドリーズーム定量指標 */}
          <div className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] tabular-nums">
            <div>
              <span className="text-[var(--text-muted)]">画角H/V: </span>
              <span className="text-[var(--text-primary)]">
                {safeFmt(evaluation.hfovDeg, 1)}°/{safeFmt(evaluation.vfovDeg, 1)}°
              </span>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">35mm換算: </span>
              <span className="text-[var(--text-primary)]">
                {safeFmt(evaluation.equiv35mmFocalMm, 1)}mm
              </span>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">過焦点H: </span>
              <span className="text-[var(--text-primary)]">
                {safeFmt(evaluation.hyperfocalM, 2)}m
              </span>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">DoF: </span>
              <span className="text-[var(--text-primary)]">
                {evaluation.farFocusInfinite
                  ? `${safeFmt(evaluation.nearFocusM, 2)}-∞`
                  : `${safeFmt(evaluation.nearFocusM, 2)}-${safeFmt(evaluation.farFocusM, 2)}m`}
              </span>
            </div>
            {state.dollyZoomEnabled && (
              <>
                <div>
                  <span className="text-[var(--text-muted)]">同期距離: </span>
                  <span className="text-[var(--tone-amber-fg)]">
                    {safeFmt(evaluation.effectiveCameraDistanceM, 2)}m
                  </span>
                </div>
                <div>
                  <span className="text-[var(--text-muted)]">背景倍率: </span>
                  <span className="text-[var(--tone-amber-fg)]">
                    {safeFmt(evaluation.bgScaleRatio, 2)}x
                  </span>
                </div>
              </>
            )}
          </div>

          {/* ① 俯瞰カメラ視錐台＆DoF ゾーン図 */}
          <div className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>俯瞰視錐台・ピント範囲図</span>
              <span className="font-mono tabular-nums">対角 {safeFmt(evaluation.dfovDeg, 1)}°</span>
            </div>
            <svg
              viewBox="0 0 330 132"
              className="block h-auto w-full"
              role="img"
              aria-label="俯瞰カメラ視錐台と被写界深度ゾーン図"
              data-testid="cinema-cam-optics-frustum-svg"
            >
              <rect
                x="0"
                y="0"
                width="330"
                height="132"
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
              />
              <line
                x1={frustumPlot.camX}
                y1={frustumPlot.midY}
                x2={frustumPlot.endX}
                y2={frustumPlot.midY}
                stroke="var(--border-default)"
                strokeDasharray="4,3"
              />
              <polygon
                points={`${frustumPlot.camX},${frustumPlot.midY} ${frustumPlot.endX},${(frustumPlot.midY - frustumPlot.halfH).toFixed(1)} ${frustumPlot.endX},${(frustumPlot.midY + frustumPlot.halfH).toFixed(1)}`}
                fill="var(--accent-tint)"
                stroke="var(--accent-focus)"
                strokeWidth="1.2"
              />
              <rect
                x={frustumPlot.dofX}
                y={frustumPlot.midY - 34}
                width={frustumPlot.dofW}
                height="68"
                fill={
                  evaluation.auditStatus === "fail"
                    ? "var(--btn-danger-bg)"
                    : evaluation.auditStatus === "warn"
                      ? "var(--tone-amber-bg)"
                      : "var(--tone-emerald-bg)"
                }
                stroke={
                  evaluation.auditStatus === "fail"
                    ? "var(--status-danger)"
                    : evaluation.auditStatus === "warn"
                      ? "var(--status-warn)"
                      : "var(--status-ok)"
                }
                strokeDasharray="3,2"
              />
              {state.dollyZoomEnabled && (
                <line
                  x1={frustumPlot.dollyBaseX}
                  y1="16"
                  x2={frustumPlot.dollyBaseX}
                  y2="114"
                  stroke="var(--status-warn)"
                  strokeDasharray="3,2"
                />
              )}
              <line
                x1={frustumPlot.subjX}
                y1="24"
                x2={frustumPlot.subjX}
                y2="108"
                stroke="var(--status-ok)"
                strokeWidth="2"
              />
              <circle cx={frustumPlot.subjX} cy={frustumPlot.midY} r="4" fill="var(--status-ok)" />
              <line
                x1={frustumPlot.bgX}
                y1="20"
                x2={frustumPlot.bgX}
                y2="112"
                stroke="var(--tone-purple-icon)"
                strokeWidth="1.6"
              />
              <rect
                x={frustumPlot.camX - 14}
                y={frustumPlot.midY - 6}
                width="14"
                height="12"
                rx="2"
                fill="var(--accent-focus)"
              />
              <text x="8" y="14" fill="var(--text-primary)" fontSize="10">
                {evaluation.sensor.shortLabel} {state.focalLengthMm.toFixed(0)}mm
              </text>
              <text x="322" y="124" textAnchor="end" fill="var(--text-secondary)" fontSize="10">
                被写体 {safeFmt(evaluation.effectiveCameraDistanceM, 1)}m / 背景{" "}
                {safeFmt(evaluation.effectiveBackgroundDistanceM, 1)}m
              </text>
            </svg>
          </div>

          {/* AOV 重み＆Z-Depth フォグ調整 */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="font-medium text-[var(--text-primary)]">
              AOV マルチパス重み・Z-Depth フォグ
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>拡散光</span>
                  <span className="font-mono tabular-nums">
                    {state.aovDiffuseWeight.toFixed(2)}
                  </span>
                </span>
                <input
                  data-testid="cinema-cam-optics-aov-diff"
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("aovDiffuseWeight")}
                  value={state.aovDiffuseWeight}
                  onChange={(e) =>
                    handleFieldNumberChange("aovDiffuseWeight", e.currentTarget.value)
                  }
                  className="st-range w-full"
                />
              </label>
              <label className="block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>反射光</span>
                  <span className="font-mono tabular-nums">
                    {state.aovSpecularWeight.toFixed(2)}
                  </span>
                </span>
                <input
                  data-testid="cinema-cam-optics-aov-spec"
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("aovSpecularWeight")}
                  value={state.aovSpecularWeight}
                  onChange={(e) =>
                    handleFieldNumberChange("aovSpecularWeight", e.currentTarget.value)
                  }
                  className="st-range w-full"
                />
              </label>
              <label className="block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>発光</span>
                  <span className="font-mono tabular-nums">
                    {state.aovEmissionWeight.toFixed(2)}
                  </span>
                </span>
                <input
                  data-testid="cinema-cam-optics-aov-emit"
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("aovEmissionWeight")}
                  value={state.aovEmissionWeight}
                  onChange={(e) =>
                    handleFieldNumberChange("aovEmissionWeight", e.currentTarget.value)
                  }
                  className="st-range w-full"
                />
              </label>
              <label className="block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>AO 強度</span>
                  <span className="font-mono tabular-nums">{state.aovAoStrength.toFixed(2)}</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-aov-ao"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={disabled || isProtected}
                  {...fieldInvalidProps("aovAoStrength")}
                  value={state.aovAoStrength}
                  onChange={(e) => handleFieldNumberChange("aovAoStrength", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>
              <label className="block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>フォグ開始</span>
                  <span className="font-mono tabular-nums">{state.zFogNearM.toFixed(1)}m</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-fog-near"
                  type="range"
                  min={0.5}
                  max={Math.min(100, Math.max(1, state.zFogFarM - 0.5))}
                  step={0.5}
                  disabled={disabled || isProtected}
                  aria-invalid={invalidField === "zFogNearM" ? "true" : undefined}
                  aria-describedby={invalidField === "zFogNearM" ? `${uid}-alert` : undefined}
                  value={state.zFogNearM}
                  onChange={(e) => handleFieldNumberChange("zFogNearM", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>
              <label className="block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>フォグ終了</span>
                  <span className="font-mono tabular-nums">{state.zFogFarM.toFixed(1)}m</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-fog-far"
                  type="range"
                  min={1.0}
                  max={300.0}
                  step={1.0}
                  disabled={disabled || isProtected}
                  aria-invalid={invalidField === "zFogFarM" ? "true" : undefined}
                  aria-describedby={invalidField === "zFogFarM" ? `${uid}-alert` : undefined}
                  value={state.zFogFarM}
                  onChange={(e) => handleFieldNumberChange("zFogFarM", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>
              <label className="col-span-2 block space-y-0.5">
                <span className="flex justify-between text-[var(--text-secondary)]">
                  <span>フォグ密度</span>
                  <span className="font-mono tabular-nums">{state.zFogDensity.toFixed(2)}</span>
                </span>
                <input
                  data-testid="cinema-cam-optics-fog-density"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={disabled || isProtected}
                  aria-invalid={invalidField === "zFogDensity" ? "true" : undefined}
                  aria-describedby={invalidField === "zFogDensity" ? `${uid}-alert` : undefined}
                  value={state.zFogDensity}
                  onChange={(e) => handleFieldNumberChange("zFogDensity", e.currentTarget.value)}
                  className="st-range w-full"
                />
              </label>
            </div>
          </div>

          {/* ② AOV エネルギー寄与＆Z-Depth フォグ減衰図 */}
          <div className="space-y-1 overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="text-[var(--text-secondary)]">合成エネルギー＆フォグ減衰図</span>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                計 {safeFmt(evaluation.totalCompositeEnergy, 2)} / D+S{" "}
                {safeFmt(evaluation.rawWeightSum, 2)}
              </span>
            </div>
            <div className="space-y-1 text-[10px]">
              {[
                {
                  label: "Diffuse",
                  value: evaluation.diffuseEnergy,
                  cls: "bg-[var(--accent-focus)]",
                },
                {
                  label: "Specular",
                  value: evaluation.specularEnergy,
                  cls: "bg-[var(--tone-cyan-fg)]",
                },
                {
                  label: "Emission",
                  value: evaluation.emissionEnergy,
                  cls: "bg-[var(--status-warn)]",
                },
              ].map((bar) => {
                const pct = Math.max(0, Math.min(100, (bar.value / 2.5) * 100));
                return (
                  <div key={bar.label} className="flex items-center gap-1.5">
                    <span className="w-14 shrink-0 text-[var(--text-secondary)]">{bar.label}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-[1px] bg-[var(--meter-track-bg)]">
                      <div className={`h-full ${bar.cls}`} style={{ width: `${pct}%` }} />
                    </div>
                    <span className="w-8 shrink-0 text-right font-mono tabular-nums text-[var(--text-primary)]">
                      {safeFmt(bar.value, 2)}
                    </span>
                  </div>
                );
              })}
            </div>
            <svg
              viewBox="0 0 330 64"
              className="block h-auto w-full"
              role="img"
              aria-label="Z-Depth フォグ減衰プロファイル図"
              data-testid="cinema-cam-optics-aov-svg"
            >
              <rect
                x={fogPlot.gx}
                y={fogPlot.gy}
                width={fogPlot.gw}
                height={fogPlot.gh}
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
              />
              <polyline
                points={fogPlot.points}
                fill="none"
                stroke="var(--tone-purple-icon)"
                strokeWidth="2"
              />
              <line
                x1={fogPlot.focusX}
                y1={fogPlot.gy}
                x2={fogPlot.focusX}
                y2={fogPlot.gy + fogPlot.gh}
                stroke="var(--status-ok)"
                strokeDasharray="2,2"
              />
              <line
                x1={fogPlot.bgX}
                y1={fogPlot.gy}
                x2={fogPlot.bgX}
                y2={fogPlot.gy + fogPlot.gh}
                stroke="var(--status-warn)"
                strokeDasharray="2,2"
              />
              <text x={fogPlot.gx} y="60" fill="var(--text-secondary)" fontSize="10">
                被写体 {safeFmt(evaluation.fogAtFocus * 100, 0)}% / 背景{" "}
                {safeFmt(evaluation.fogAtBackground * 100, 0)}%
              </text>
              <text
                x={fogPlot.gx + fogPlot.gw}
                y="60"
                textAnchor="end"
                fill="var(--text-secondary)"
                fontSize="10"
              >
                0–{safeFmt(fogPlot.maxZ, 0)}m
              </text>
            </svg>
          </div>

          {/* 監査指摘リスト */}
          {evaluation.auditIssues.length > 0 && (
            <div
              data-testid="cinema-cam-optics-audit-issues"
              className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
            >
              {evaluation.auditIssues.map((issue) => (
                <div
                  key={issue.code}
                  className={`min-w-0 break-words ${
                    issue.level === "fail"
                      ? "text-[var(--btn-danger-fg)]"
                      : "text-[var(--tone-amber-fg)]"
                  }`}
                >
                  [{issue.level === "fail" ? "破綻" : "警告"}] {issue.message}
                </div>
              ))}
            </div>
          )}

          {/* 4 形式書き出し＆読込 */}
          <button
            type="button"
            data-testid="cinema-cam-optics-share-toggle"
            aria-expanded={shareOpen}
            disabled={disabled}
            {...guardedButtonProps}
            onClick={(e) => {
              if (consumeBlockedKeyClick(e) || disabledRef.current) return;
              setShareOpen((v) => !v);
            }}
            className={`flex w-full items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <span>仕様書き出し（JSON/CSV/MD/SVG）・読込</span>
            <span>{shareOpen ? "閉じる" : "開く"}</span>
          </button>

          {shareOpen && (
            <div
              data-testid="cinema-cam-optics-share-drawer"
              className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
            >
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="cinema-cam-optics-export-json"
                  disabled={disabled}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e)) return;
                    const json = buildCinemaCameraOpticsJsonPack(state);
                    setShareText(json);
                    downloadBlobText(
                      json,
                      "cinema-camera-optics-aov.json",
                      "application/json;charset=utf-8",
                      "JSON パックを書き出しました。",
                    );
                  }}
                  className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 py-1 text-[10px] text-[var(--tone-blue-fg)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  data-testid="cinema-cam-optics-export-csv"
                  disabled={disabled}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e)) return;
                    downloadBlobText(
                      buildCinemaCameraOpticsCsv(state, evaluation),
                      "cinema-camera-optics-aov.csv",
                      "text/csv;charset=utf-8",
                      "CSV 仕様書を書き出しました。",
                    );
                  }}
                  className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-1 text-[10px] text-[var(--tone-emerald-fg)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  data-testid="cinema-cam-optics-export-md"
                  disabled={disabled}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e)) return;
                    downloadBlobText(
                      buildCinemaCameraOpticsMarkdown(state, evaluation),
                      "cinema-camera-optics-aov.md",
                      "text/markdown;charset=utf-8",
                      "Markdown 仕様書を書き出しました。",
                    );
                  }}
                  className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 py-1 text-[10px] text-[var(--tone-purple-fg)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>Markdown</span>
                </button>
                <button
                  type="button"
                  data-testid="cinema-cam-optics-export-svg"
                  disabled={disabled}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e)) return;
                    const pal = getExportPalette();
                    downloadBlobText(
                      buildOpticsFrustumDofSvg(state, evaluation, pal),
                      "cinema-camera-frustum-dof.svg",
                      "image/svg+xml;charset=utf-8",
                      "視錐台＆DoF 図 SVG を書き出しました。",
                    );
                    downloadBlobText(
                      buildAovFogProfileSvg(state, evaluation, pal),
                      "cinema-camera-aov-fog.svg",
                      "image/svg+xml;charset=utf-8",
                      "AOV＆フォグ図 SVG を書き出しました。",
                    );
                  }}
                  className={`flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 py-1 text-[10px] text-[var(--tone-cyan-fg)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>SVG (2種)</span>
                </button>
              </div>

              <textarea
                data-testid="cinema-cam-optics-textarea"
                rows={3}
                disabled={disabled || isProtected}
                value={shareText}
                onChange={(e) => setShareText(e.currentTarget.value)}
                placeholder="JSON パックを貼り付けて読み込み"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)]"
              />

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="cinema-cam-optics-import-btn"
                  disabled={disabled || isProtected}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e)) return;
                    handleImportJsonText(shareText);
                  }}
                  className={`flex-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-1 text-[10px] font-medium text-[var(--tone-blue-fg)] ${DISABLED_BTN_CLASS}`}
                >
                  JSON 読込
                </button>
                <button
                  type="button"
                  data-testid="cinema-cam-optics-file-btn"
                  disabled={disabled || isProtected}
                  {...guardedButtonProps}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e) || disabledRef.current || isProtectedRef.current)
                      return;
                    fileInputRef.current?.click();
                  }}
                  className={`flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <FileUp className="h-3 w-3" />
                  <span>{importingFile ? "読込中" : "ファイル"}</span>
                </button>
                <input
                  ref={fileInputRef}
                  data-testid="cinema-cam-optics-file-input"
                  type="file"
                  accept="application/json,.json"
                  disabled={disabled || isProtected}
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {renderConfirmModal()}
    </section>
  );
}
