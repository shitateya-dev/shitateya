/**
 * 3D 環境照明（IBL 5 プリセット＋回転）・環境遮蔽（SSAO）・HDR ブルーム／映画調トーン仕上げスタジオパネル。
 * - 専用 PBR 球ライブプレビュー（通常 / AO 単体 / ブルーム抽出 / 前後分割比較）
 * - 3 種トーンマッピング（ACES Filmic / Reinhard / Neutral）曲線 SVG グラフ
 * - 全色トークンは `src/styles/theme.css` の定義済み CSS 変数のみ使用する。
 */

import {
  ChevronDown,
  ChevronRight,
  Download,
  FileUp,
  Redo2,
  RotateCcw,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  buildLookDevPostCsv,
  buildLookDevPostJsonPack,
  buildLookDevPostMarkdown,
  buildLookDevReportSvg,
  computeToneCurveSvgData,
  createDefaultLookDevPostState,
  evaluateLookDevPreview,
  LOOKDEV_FIELD_RANGES,
  LOOKDEV_PREVIEW_MODES,
  measureUtf8Bytes,
  PACK_JSON_LIMITS,
  parseLookDevPostJsonPack,
  type Scene3DLookDevPostState,
  STUDIO_IBL_PRESETS,
  TONE_MAP_MODES,
  validateLookDevLabel,
} from "./scene3dLookDevPostEngine";
import {
  defaultLookDevPostStore,
  resolveLookDevProjectKey,
  useScene3DLookDevPostSnapshot,
} from "./scene3dLookDevPostStore";

export interface Scene3DLookDevPostPanelProps {
  readonly projectId?: string | null;
  readonly storage?: Storage | null;
  readonly defaultExpanded?: boolean;
  readonly disabled?: boolean;
}

type ConfirmAction =
  | { readonly kind: "import-json"; readonly state: Scene3DLookDevPostState }
  | { readonly kind: "reset-defaults" };

type NumericFieldKey =
  | "envRotationDeg"
  | "envIntensity"
  | "ssaoRadiusPx"
  | "ssaoBias"
  | "ssaoIntensity"
  | "ssaoSampleCount"
  | "ssaoBilateralBlurRadius"
  | "bloomThreshold"
  | "bloomSoftKnee"
  | "bloomIntensity"
  | "bloomRadiusPx"
  | "bloomMipLevels"
  | "exposureEv"
  | "splitPercent";

const PREVIEW_W = 192;
const PREVIEW_H = 108;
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

function isPlainActivationKey(event: ReactKeyboardEvent<HTMLElement>): boolean {
  if (isImeComposingKey(event)) return false;
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return false;
  return event.key === "Enter" || event.key === " ";
}

function readNumericValue(state: Scene3DLookDevPostState, key: NumericFieldKey): number {
  switch (key) {
    case "envRotationDeg":
      return state.envRotationDeg;
    case "envIntensity":
      return state.envIntensity;
    case "ssaoRadiusPx":
      return state.ssao.radiusPx;
    case "ssaoBias":
      return state.ssao.bias;
    case "ssaoIntensity":
      return state.ssao.intensity;
    case "ssaoSampleCount":
      return state.ssao.sampleCount;
    case "ssaoBilateralBlurRadius":
      return state.ssao.bilateralBlurRadius;
    case "bloomThreshold":
      return state.bloom.threshold;
    case "bloomSoftKnee":
      return state.bloom.softKnee;
    case "bloomIntensity":
      return state.bloom.intensity;
    case "bloomRadiusPx":
      return state.bloom.radiusPx;
    case "bloomMipLevels":
      return state.bloom.mipLevels;
    case "exposureEv":
      return state.exposureEv;
    case "splitPercent":
      return state.splitPercent;
  }
}

function applyNumericValue(
  state: Scene3DLookDevPostState,
  key: NumericFieldKey,
  value: number,
): Scene3DLookDevPostState {
  switch (key) {
    case "envRotationDeg":
      return { ...state, envRotationDeg: value };
    case "envIntensity":
      return { ...state, envIntensity: value };
    case "ssaoRadiusPx":
      return { ...state, ssao: { ...state.ssao, radiusPx: value } };
    case "ssaoBias":
      return { ...state, ssao: { ...state.ssao, bias: value } };
    case "ssaoIntensity":
      return { ...state, ssao: { ...state.ssao, intensity: value } };
    case "ssaoSampleCount":
      return { ...state, ssao: { ...state.ssao, sampleCount: value } };
    case "ssaoBilateralBlurRadius":
      return { ...state, ssao: { ...state.ssao, bilateralBlurRadius: value } };
    case "bloomThreshold":
      return { ...state, bloom: { ...state.bloom, threshold: value } };
    case "bloomSoftKnee":
      return { ...state, bloom: { ...state.bloom, softKnee: value } };
    case "bloomIntensity":
      return { ...state, bloom: { ...state.bloom, intensity: value } };
    case "bloomRadiusPx":
      return { ...state, bloom: { ...state.bloom, radiusPx: value } };
    case "bloomMipLevels":
      return { ...state, bloom: { ...state.bloom, mipLevels: value } };
    case "exposureEv":
      return { ...state, exposureEv: value };
    case "splitPercent":
      return { ...state, splitPercent: value };
  }
}

function formatNumDraft(v: number, digits: number): string {
  return Number.isFinite(v) ? String(Number(v.toFixed(digits))) : "0";
}

function buildAllDrafts(state: Scene3DLookDevPostState): Record<NumericFieldKey, string> {
  return {
    envRotationDeg: formatNumDraft(state.envRotationDeg, 1),
    envIntensity: formatNumDraft(state.envIntensity, 2),
    ssaoRadiusPx: formatNumDraft(state.ssao.radiusPx, 1),
    ssaoBias: formatNumDraft(state.ssao.bias, 3),
    ssaoIntensity: formatNumDraft(state.ssao.intensity, 2),
    ssaoSampleCount: formatNumDraft(state.ssao.sampleCount, 0),
    ssaoBilateralBlurRadius: formatNumDraft(state.ssao.bilateralBlurRadius, 0),
    bloomThreshold: formatNumDraft(state.bloom.threshold, 2),
    bloomSoftKnee: formatNumDraft(state.bloom.softKnee, 2),
    bloomIntensity: formatNumDraft(state.bloom.intensity, 2),
    bloomRadiusPx: formatNumDraft(state.bloom.radiusPx, 1),
    bloomMipLevels: formatNumDraft(state.bloom.mipLevels, 0),
    exposureEv: formatNumDraft(state.exposureEv, 2),
    splitPercent: formatNumDraft(state.splitPercent, 0),
  };
}

export function Scene3DLookDevPostPanel({
  projectId,
  storage,
  defaultExpanded = false,
  disabled = false,
}: Scene3DLookDevPostPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const modalTitleId = `${uid}-modal-title`;
  const labelErrId = `${uid}-label-err`;

  const snapshot = useScene3DLookDevPostSnapshot(projectId, storage);
  const state = snapshot.state;

  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
  const [labelDraft, setLabelDraft] = useState<string>(state.label);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [numDrafts, setNumDrafts] = useState<Record<NumericFieldKey, string>>(() =>
    buildAllDrafts(state),
  );
  const [numErrors, setNumErrors] = useState<Partial<Record<NumericFieldKey, string>>>({});
  const [importText, setImportText] = useState<string>("");
  const [importingFile, setImportingFile] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileReaderRef = useRef<FileReader | null>(null);
  const fileReadGenRef = useRef<number>(0);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const handledConfirmEventsRef = useRef<WeakSet<object>>(new WeakSet());
  const handledConfirmActionsRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const confirmInFlightRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const blobTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const revokedUrlsRef = useRef<Set<string>>(new Set());

  const setError = useCallback((msg: string) => {
    setStatusMessage(null);
    setAlertMessage(msg);
  }, []);

  const setOk = useCallback((msg: string) => {
    setAlertMessage(null);
    setStatusMessage(msg);
  }, []);

  const clearValidationErrors = useCallback(() => {
    setLabelError(null);
    setNumErrors({});
  }, []);

  const revokeBlobUrlOnce = useCallback((url: string) => {
    if (revokedUrlsRef.current.has(url)) return;
    revokedUrlsRef.current.add(url);
    blobUrlsRef.current.delete(url);
    try {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    } catch {
      // ignore revoke error
    }
  }, []);

  const abortActiveFileReader = useCallback(() => {
    fileReadGenRef.current += 1;
    const reader = fileReaderRef.current;
    fileReaderRef.current = null;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // ignore abort error
      }
    }
    if (isMountedRef.current) {
      setImportingFile(false);
    }
  }, []);

  // マウント・アンマウント回収（FileReader / Blob URL）
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      fileReadGenRef.current += 1;
      const reader = fileReaderRef.current;
      fileReaderRef.current = null;
      if (reader) {
        selfAbortedReadersRef.current.add(reader);
        try {
          reader.abort();
        } catch {
          // ignore
        }
      }
      for (const timer of blobTimersRef.current) {
        clearTimeout(timer);
      }
      blobTimersRef.current.clear();
      for (const url of [...blobUrlsRef.current]) {
        revokeBlobUrlOnce(url);
      }
    };
  }, [revokeBlobUrlOnce]);

  // ストア状態同期（エラー中の編集欄や小数点・"-0" 入力途中の欄を上書きしない）
  useEffect(() => {
    setLabelDraft((prev) => (labelError ? prev : state.label));
    setNumDrafts((prev) => {
      const fresh = buildAllDrafts(state);
      let changed = false;
      const next: Record<NumericFieldKey, string> = { ...prev };
      for (const k of Object.keys(fresh) as NumericFieldKey[]) {
        if (numErrors[k]) continue;
        const curParsed = Number(prev[k].trim());
        const storeVal = readNumericValue(state, k);
        const keepInProgressDraft =
          prev[k].trim().length > 0 &&
          Number.isFinite(curParsed) &&
          Math.abs(curParsed - storeVal) < 1e-9;
        if (!keepInProgressDraft && prev[k] !== fresh[k]) {
          next[k] = fresh[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [state, labelError, numErrors]);

  // projectId 切替時・無効化時・折りたたみ閉鎖時は一時操作を安全にキャンセル
  const projectKey = resolveLookDevProjectKey(projectId);
  const prevProjectKeyRef = useRef<string>(projectKey);
  useEffect(() => {
    if (prevProjectKeyRef.current !== projectKey) {
      prevProjectKeyRef.current = projectKey;
      abortActiveFileReader();
      setConfirmAction(null);
      setAlertMessage(null);
      setStatusMessage(null);
      clearValidationErrors();
      setLabelDraft(state.label);
      setNumDrafts(buildAllDrafts(state));
    }
  }, [projectKey, abortActiveFileReader, clearValidationErrors, state]);

  useEffect(() => {
    if (disabled || !expanded) {
      abortActiveFileReader();
      setConfirmAction(null);
    }
  }, [disabled, expanded, abortActiveFileReader]);

  // 確認モーダル表示中のみ LIFO Escape ハンドラを登録
  useEffect(() => {
    if (!confirmAction || !expanded || disabled) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction, expanded, disabled]);

  // プレビューとトーンカーブは展開時のみ計算
  const preview = useMemo(() => {
    if (!expanded) return null;
    return evaluateLookDevPreview(state, PREVIEW_W, PREVIEW_H);
  }, [expanded, state]);

  const toneCurve = useMemo(() => {
    if (!expanded) return null;
    return computeToneCurveSvgData(state.toneMapMode, state.exposureEv, 240, 100, 12);
  }, [expanded, state.toneMapMode, state.exposureEv]);

  // キャンバス描画
  useEffect(() => {
    if (!expanded || !preview) return;
    const canvas = canvasRef.current;
    if (!canvas || typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.createImageData !== "function") return;
    const img = ctx.createImageData(preview.width, preview.height);
    img.data.set(preview.buffer);
    ctx.putImageData(img, 0, 0);
  }, [expanded, preview]);

  const commitState = useCallback(
    (
      updater: (prev: Scene3DLookDevPostState) => Scene3DLookDevPostState,
      successNotice?: string,
    ) => {
      if (disabled) return false;
      const res = defaultLookDevPostStore.commitMutation(projectId, updater, { storage });
      if (!res.ok) {
        setError(res.error ?? "設定の保存に失敗しました。");
        return false;
      }
      if (successNotice) setOk(successNotice);
      else setAlertMessage(null);
      return true;
    },
    [disabled, projectId, storage, setError, setOk],
  );

  const handleUndo = useCallback(() => {
    if (disabled) return;
    const res = defaultLookDevPostStore.undo(projectId, storage);
    if (!res.ok) {
      setError(res.error ?? "元に戻せません。");
      return;
    }
    clearValidationErrors();
    setOk("直前の操作を取り消しました。");
  }, [disabled, projectId, storage, clearValidationErrors, setError, setOk]);

  const handleRedo = useCallback(() => {
    if (disabled) return;
    const res = defaultLookDevPostStore.redo(projectId, storage);
    if (!res.ok) {
      setError(res.error ?? "やり直せません。");
      return;
    }
    clearValidationErrors();
    setOk("操作をやり直しました。");
  }, [disabled, projectId, storage, clearValidationErrors, setError, setOk]);

  const handleReleaseQuarantine = useCallback(() => {
    if (disabled) return;
    const res = defaultLookDevPostStore.releaseQuarantine(projectId, storage);
    if (!res.ok) {
      setError(res.error ?? "隔離解除に失敗しました。");
      return;
    }
    clearValidationErrors();
    setOk("この作品の隔離を解除し、既定設定へ初期化しました。");
  }, [disabled, projectId, storage, clearValidationErrors, setError, setOk]);

  const handleLabelChange = (raw: string) => {
    setLabelDraft(raw);
    const err = validateLookDevLabel(raw);
    if (err) {
      setLabelError(err);
      return;
    }
    setLabelError(null);
    commitState((prev) => ({
      ...prev,
      label: raw.trim(),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleNumericChange = (
    key: NumericFieldKey,
    raw: string,
    range: { readonly min: number; readonly max: number },
    digits: number,
    integerOnly = false,
  ) => {
    setNumDrafts((prev) => ({ ...prev, [key]: raw }));
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      setNumErrors((prev) => ({
        ...prev,
        [key]: `${range.min}〜${range.max} の数値を入力してください。`,
      }));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setNumErrors((prev) => ({ ...prev, [key]: "有効な有限数値を入力してください。" }));
      return;
    }
    if (integerOnly && !Number.isInteger(parsed)) {
      setNumErrors((prev) => ({ ...prev, [key]: "整数で入力してください。" }));
      return;
    }
    if (parsed < range.min || parsed > range.max) {
      setNumErrors((prev) => ({
        ...prev,
        [key]: `${range.min}〜${range.max} の範囲で入力してください。`,
      }));
      return;
    }
    setNumErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const ok = commitState((prev) => ({
      ...applyNumericValue(prev, key, parsed),
      updatedAt: new Date().toISOString(),
    }));
    if (!ok) {
      setNumDrafts((prev) => ({
        ...prev,
        [key]: formatNumDraft(readNumericValue(state, key), digits),
      }));
    }
  };

  const triggerDownload = useCallback(
    (content: string, filename: string, mimeType: string, label: string) => {
      if (disabled) return;
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setError("この環境ではファイル保存に対応していません。");
        return;
      }
      let url: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        const created = URL.createObjectURL(blob);
        if (typeof created !== "string" || !created.startsWith("blob:")) {
          throw new Error("invalid blob url");
        }
        url = created;
        blobUrlsRef.current.add(url);
        anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        setOk(`${label}を書き出しました。`);
      } catch {
        setError(`${label}の書き出しに失敗しました。`);
        if (url) revokeBlobUrlOnce(url);
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // ignore
          }
        }
        if (url && !revokedUrlsRef.current.has(url)) {
          const capturedUrl = url;
          const timer = setTimeout(() => {
            blobTimersRef.current.delete(timer);
            revokeBlobUrlOnce(capturedUrl);
          }, BLOB_REVOKE_DELAY_MS);
          blobTimersRef.current.add(timer);
        }
      }
    },
    [disabled, revokeBlobUrlOnce, setError, setOk],
  );

  const handleExport = (kind: "json" | "csv" | "md" | "svg") => {
    const activePreview = preview ?? evaluateLookDevPreview(state, PREVIEW_W, PREVIEW_H);
    if (kind === "json") {
      triggerDownload(
        buildLookDevPostJsonPack(state),
        "scene3d-lookdev-post-pack.json",
        "application/json;charset=utf-8",
        "JSON パック",
      );
      return;
    }
    if (kind === "csv") {
      triggerDownload(
        buildLookDevPostCsv(state, activePreview.metrics),
        "scene3d-lookdev-post-report.csv",
        "text/csv;charset=utf-8",
        "CSV レポート",
      );
      return;
    }
    if (kind === "md") {
      triggerDownload(
        buildLookDevPostMarkdown(state, activePreview.metrics),
        "scene3d-lookdev-post-report.md",
        "text/markdown;charset=utf-8",
        "Markdown レポート",
      );
      return;
    }
    triggerDownload(
      buildLookDevReportSvg(state, activePreview.metrics),
      "scene3d-lookdev-tonecurve.svg",
      "image/svg+xml;charset=utf-8",
      "SVG トーンカーブ",
    );
  };

  const handleRequestImportText = () => {
    if (disabled) return;
    const parsed = parseLookDevPostJsonPack(importText);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setAlertMessage(null);
    setConfirmAction({ kind: "import-json", state: parsed.state });
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size === 0) {
      setError("選択されたファイルが空です。");
      return;
    }
    if (file.size > PACK_JSON_LIMITS.maxBytes) {
      setError(
        `ファイルサイズ（${file.size} bytes）が上限（${PACK_JSON_LIMITS.maxBytes} bytes）を超過しています。`,
      );
      return;
    }
    abortActiveFileReader();
    const myGen = fileReadGenRef.current;
    const reader = new FileReader();
    fileReaderRef.current = reader;
    setImportingFile(true);
    setAlertMessage(null);

    reader.onabort = () => {
      if (selfAbortedReadersRef.current.has(reader)) return;
      if (!isMountedRef.current || fileReadGenRef.current !== myGen) return;
      fileReaderRef.current = null;
      setImportingFile(false);
      setError("ファイルの読み込みが中断されました。");
    };
    reader.onerror = () => {
      if (!isMountedRef.current || fileReadGenRef.current !== myGen) return;
      fileReaderRef.current = null;
      setImportingFile(false);
      setError("ファイルの読み込みに失敗しました。");
    };
    reader.onload = () => {
      if (!isMountedRef.current || fileReadGenRef.current !== myGen) return;
      fileReaderRef.current = null;
      setImportingFile(false);
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.trim().length === 0) {
        setError("ファイル内容が空です。");
        return;
      }
      const utf8Bytes = measureUtf8Bytes(text);
      if (utf8Bytes > PACK_JSON_LIMITS.maxBytes) {
        setError(
          `UTF-8 バイト長（${utf8Bytes} bytes）が上限（${PACK_JSON_LIMITS.maxBytes} bytes）を超過しています。`,
        );
        return;
      }
      const parsed = parseLookDevPostJsonPack(text);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      setImportText(text);
      setConfirmAction({ kind: "import-json", state: parsed.state });
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      fileReaderRef.current = null;
      setImportingFile(false);
      setError("ファイルの読み込みを開始できませんでした。");
    }
  };

  const handleConfirmExecute = (event?: { readonly nativeEvent?: object } | object) => {
    const token =
      event && typeof event === "object"
        ? ((event as { readonly nativeEvent?: object }).nativeEvent ?? event)
        : null;
    if (token && handledConfirmEventsRef.current.has(token)) return;
    if (confirmInFlightRef.current || !confirmAction || disabled) return;
    if (handledConfirmActionsRef.current.has(confirmAction)) return;
    if (token) handledConfirmEventsRef.current.add(token);
    handledConfirmActionsRef.current.add(confirmAction);
    confirmInFlightRef.current = true;
    try {
      if (confirmAction.kind === "import-json") {
        const nextImported = confirmAction.state;
        const ok = commitState(
          () => ({ ...nextImported, updatedAt: new Date().toISOString() }),
          `ルック設定「${nextImported.label}」を取り込みました。`,
        );
        if (ok) {
          clearValidationErrors();
          setLabelDraft(nextImported.label);
          setNumDrafts(buildAllDrafts(nextImported));
        }
      } else {
        const defaults = createDefaultLookDevPostState();
        const ok = commitState(
          () => ({ ...defaults, updatedAt: new Date().toISOString() }),
          "ルック仕上げ設定を既定値へ戻しました。",
        );
        if (ok) {
          clearValidationErrors();
          setLabelDraft(defaults.label);
          setNumDrafts(buildAllDrafts(defaults));
        }
      }
      setConfirmAction(null);
    } finally {
      confirmInFlightRef.current = false;
    }
  };

  // 単一 role="alert" 契約: 隔離状態または通常エラーのいずれか 1 件のみを描画
  const activeAlertText = snapshot.loadCorrupted
    ? (snapshot.quarantineReason ??
      "保存データが破損しているため、安全のためこの作品を隔離しました。")
    : alertMessage;

  const isLocked = disabled || snapshot.loadCorrupted;

  const renderRangeRow = (
    key: NumericFieldKey,
    label: string,
    range: { readonly min: number; readonly max: number },
    step: number,
    digits: number,
    unit = "",
    integerOnly = false,
    rowDisabled = false,
  ) => {
    const err = numErrors[key];
    const errId = `${uid}-${key}-err`;
    const inputId = `${uid}-${key}`;
    const value = readNumericValue(state, key);
    const effectiveDisabled = isLocked || rowDisabled;
    return (
      <div className="space-y-0.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <label htmlFor={inputId} className="min-w-0 break-words text-[var(--text-secondary)]">
            {label}
          </label>
          <div className="flex shrink-0 items-center gap-1">
            <input
              id={inputId}
              type="text"
              inputMode={integerOnly ? "numeric" : "decimal"}
              value={numDrafts[key]}
              disabled={effectiveDisabled}
              aria-invalid={err ? "true" : undefined}
              aria-describedby={err ? errId : undefined}
              data-testid={`scene3d-lookdev-input-${key}`}
              onChange={(e) => handleNumericChange(key, e.target.value, range, digits, integerOnly)}
              className={`h-[18px] w-14 rounded-[2px] border bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:outline-none ${DISABLED_BTN_CLASS} ${
                err
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            {unit && <span className="text-[10px] text-[var(--text-muted)]">{unit}</span>}
          </div>
        </div>
        <input
          type="range"
          min={range.min}
          max={range.max}
          step={step}
          value={value}
          disabled={effectiveDisabled}
          aria-label={`${label}スライダー`}
          data-testid={`scene3d-lookdev-slider-${key}`}
          onChange={(e) => handleNumericChange(key, e.target.value, range, digits, integerOnly)}
          className="st-range w-full"
        />
        {err && (
          <div
            id={errId}
            className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
          >
            {err}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="scene3d-lookdev-post-panel"
      className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="scene3d-lookdev-toggle"
        aria-expanded={expanded}
        aria-controls={bodyId}
        disabled={disabled}
        onClick={() => setExpanded((v) => !v)}
        className={`flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1">
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="min-w-0 break-words text-left">環境照明・SSAO・ブルーム仕上げ</span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0" />
        )}
      </button>

      {expanded && (
        <div
          id={bodyId}
          data-testid="scene3d-lookdev-body"
          className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] p-2"
        >
          <p className="text-[10px] leading-tight text-[var(--text-muted)]">
            専用 PBR 球プレビュー上で IBL
            回転・SSAO・ブルーム・トーン仕上げを即時比較できます（メイン 3D
            ビューポート描画本体は変更しません）。
          </p>

          {/* 単一 role="alert" 表示域 */}
          {activeAlertText && (
            <div
              role="alert"
              data-testid="scene3d-lookdev-alert"
              className="space-y-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              <div className="min-w-0 break-words leading-snug">{activeAlertText}</div>
              {snapshot.loadCorrupted && (
                <button
                  type="button"
                  data-testid="scene3d-lookdev-release-quarantine"
                  disabled={disabled}
                  onClick={handleReleaseQuarantine}
                  className={`rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  隔離を解除して初期化
                </button>
              )}
            </div>
          )}

          {statusMessage && !activeAlertText && (
            <div
              role="status"
              data-testid="scene3d-lookdev-status"
              className="min-w-0 break-words rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              {statusMessage}
            </div>
          )}

          {/* プリセット名＋Undo/Redo/Reset */}
          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <input
                type="text"
                aria-label="ルック仕上げプリセット名"
                aria-invalid={labelError ? "true" : undefined}
                aria-describedby={labelError ? labelErrId : undefined}
                data-testid="scene3d-lookdev-label-input"
                value={labelDraft}
                disabled={isLocked}
                onChange={(e) => handleLabelChange(e.target.value)}
                className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:outline-none ${DISABLED_BTN_CLASS} ${
                  labelError
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
              <button
                type="button"
                aria-label="元に戻す"
                data-testid="scene3d-lookdev-undo"
                disabled={isLocked || snapshot.undoCount === 0}
                onClick={handleUndo}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    if (!isPlainActivationKey(e)) return;
                    e.preventDefault();
                    handleUndo();
                  }
                }}
                className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="やり直す"
                data-testid="scene3d-lookdev-redo"
                disabled={isLocked || snapshot.redoCount === 0}
                onClick={handleRedo}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    if (!isPlainActivationKey(e)) return;
                    e.preventDefault();
                    handleRedo();
                  }
                }}
                className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="既定値へリセット"
                data-testid="scene3d-lookdev-reset-btn"
                disabled={isLocked}
                onClick={() => setConfirmAction({ kind: "reset-defaults" })}
                className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
            {labelError && (
              <div
                id={labelErrId}
                className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {labelError}
              </div>
            )}
          </div>

          {/* プレビューモード切替 & ライブ PBR 球キャンバス */}
          <div className="space-y-1.5">
            <div className="grid grid-cols-4 gap-1">
              {LOOKDEV_PREVIEW_MODES.map((m) => {
                const active = state.previewMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    disabled={isLocked}
                    title={m.description}
                    data-testid={`scene3d-lookdev-preview-${m.id}`}
                    onClick={() =>
                      commitState((prev) => ({
                        ...prev,
                        previewMode: m.id,
                        updatedAt: new Date().toISOString(),
                      }))
                    }
                    className={`min-w-0 break-words rounded-[2px] border px-1 py-0.5 text-center text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {m.shortLabel}
                  </button>
                );
              })}
            </div>

            <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)]">
              <canvas
                ref={canvasRef}
                width={PREVIEW_W}
                height={PREVIEW_H}
                data-testid="scene3d-lookdev-canvas"
                className="block h-auto w-full"
              />
              {state.previewMode === "split_wipe" && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 w-[1px] bg-[var(--accent-focus)]"
                  style={{ left: `${state.splitPercent}%` }}
                />
              )}
            </div>

            {state.previewMode === "split_wipe" &&
              renderRangeRow(
                "splitPercent",
                "前後分割位置",
                LOOKDEV_FIELD_RANGES.splitPercent,
                1,
                0,
                "%",
              )}

            {preview && (
              <div
                data-testid="scene3d-lookdev-metrics"
                className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                <span>
                  輝度: {preview.metrics.beforeMeanLuminance.toFixed(2)}→
                  {preview.metrics.afterMeanLuminance.toFixed(2)}
                </span>
                <span>Peak: {preview.metrics.peakHdrLuminance.toFixed(2)}</span>
                <span>AO: {preview.metrics.meanAo.toFixed(2)}</span>
                <span>発光: {preview.metrics.bloomActivePct.toFixed(1)}%</span>
              </div>
            )}
          </div>

          {/* 5 種 IBL プリセット＋回転＋強度 */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <span className="block text-[10px] font-semibold text-[var(--text-primary)]">
              スタジオ環境照明 (IBL 5種)
            </span>
            <div className="grid grid-cols-3 gap-1">
              {STUDIO_IBL_PRESETS.map((preset) => {
                const active = state.envPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    disabled={isLocked}
                    title={preset.description}
                    data-testid={`scene3d-lookdev-ibl-${preset.id}`}
                    onClick={() =>
                      commitState((prev) => ({
                        ...prev,
                        envPreset: preset.id,
                        updatedAt: new Date().toISOString(),
                      }))
                    }
                    className={`min-w-0 break-words rounded-[2px] border px-1 py-0.5 text-center text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {preset.shortLabel}
                  </button>
                );
              })}
            </div>
            {renderRangeRow(
              "envRotationDeg",
              "水平回転",
              LOOKDEV_FIELD_RANGES.envRotationDeg,
              1,
              0,
              "°",
            )}
            {renderRangeRow("envIntensity", "IBL 強度", LOOKDEV_FIELD_RANGES.envIntensity, 0.05, 2)}
          </div>

          {/* SSAO */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                環境遮蔽 (SSAO)
              </span>
              <label className="flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={state.ssao.enabled}
                  disabled={isLocked}
                  data-testid="scene3d-lookdev-ssao-enabled"
                  onChange={(e) =>
                    commitState((prev) => ({
                      ...prev,
                      ssao: { ...prev.ssao, enabled: e.target.checked },
                      updatedAt: new Date().toISOString(),
                    }))
                  }
                />
                <span>有効</span>
              </label>
            </div>
            {renderRangeRow(
              "ssaoRadiusPx",
              "半径",
              LOOKDEV_FIELD_RANGES.ssaoRadiusPx,
              0.5,
              1,
              "px",
              false,
              !state.ssao.enabled,
            )}
            {renderRangeRow(
              "ssaoBias",
              "バイアス",
              LOOKDEV_FIELD_RANGES.ssaoBias,
              0.005,
              3,
              "",
              false,
              !state.ssao.enabled,
            )}
            {renderRangeRow(
              "ssaoIntensity",
              "強さ (power)",
              LOOKDEV_FIELD_RANGES.ssaoIntensity,
              0.1,
              1,
              "",
              false,
              !state.ssao.enabled,
            )}
            {renderRangeRow(
              "ssaoSampleCount",
              "サンプル数",
              LOOKDEV_FIELD_RANGES.ssaoSampleCount,
              1,
              0,
              "",
              true,
              !state.ssao.enabled,
            )}
            {renderRangeRow(
              "ssaoBilateralBlurRadius",
              "平滑化半径",
              LOOKDEV_FIELD_RANGES.ssaoBilateralBlurRadius,
              1,
              0,
              "px",
              true,
              !state.ssao.enabled,
            )}
          </div>

          {/* HDR ブルーム */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                HDR 発光ブルーム
              </span>
              <label className="flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={state.bloom.enabled}
                  disabled={isLocked}
                  data-testid="scene3d-lookdev-bloom-enabled"
                  onChange={(e) =>
                    commitState((prev) => ({
                      ...prev,
                      bloom: { ...prev.bloom, enabled: e.target.checked },
                      updatedAt: new Date().toISOString(),
                    }))
                  }
                />
                <span>有効</span>
              </label>
            </div>
            {renderRangeRow(
              "bloomThreshold",
              "しきい値",
              LOOKDEV_FIELD_RANGES.bloomThreshold,
              0.05,
              2,
              "",
              false,
              !state.bloom.enabled,
            )}
            {renderRangeRow(
              "bloomSoftKnee",
              "ソフトニー",
              LOOKDEV_FIELD_RANGES.bloomSoftKnee,
              0.05,
              2,
              "",
              false,
              !state.bloom.enabled,
            )}
            {renderRangeRow(
              "bloomIntensity",
              "強度",
              LOOKDEV_FIELD_RANGES.bloomIntensity,
              0.05,
              2,
              "",
              false,
              !state.bloom.enabled,
            )}
            {renderRangeRow(
              "bloomRadiusPx",
              "広がり半径",
              LOOKDEV_FIELD_RANGES.bloomRadiusPx,
              0.5,
              1,
              "px",
              false,
              !state.bloom.enabled,
            )}
            {renderRangeRow(
              "bloomMipLevels",
              "段数 (mip)",
              LOOKDEV_FIELD_RANGES.bloomMipLevels,
              1,
              0,
              "",
              true,
              !state.bloom.enabled,
            )}
          </div>

          {/* トーンマッピング & トーンカーブ SVG */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <span className="block text-[10px] font-semibold text-[var(--text-primary)]">
              トーン仕上げ＆露出補正
            </span>
            <div className="grid grid-cols-3 gap-1">
              {TONE_MAP_MODES.map((m) => {
                const active = state.toneMapMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    disabled={isLocked}
                    title={m.description}
                    data-testid={`scene3d-lookdev-tonemap-${m.id}`}
                    onClick={() =>
                      commitState((prev) => ({
                        ...prev,
                        toneMapMode: m.id,
                        updatedAt: new Date().toISOString(),
                      }))
                    }
                    className={`min-w-0 break-words rounded-[2px] border px-1 py-0.5 text-center text-[10px] font-medium ${DISABLED_BTN_CLASS} ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {m.shortLabel}
                  </button>
                );
              })}
            </div>
            {renderRangeRow(
              "exposureEv",
              "露出補正",
              LOOKDEV_FIELD_RANGES.exposureEv,
              0.1,
              2,
              "EV",
            )}

            {toneCurve && (
              <div className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-1">
                <svg
                  viewBox={`0 0 ${toneCurve.width} ${toneCurve.height}`}
                  role="img"
                  aria-label="トーンマッピング比較カーブ"
                  data-testid="scene3d-lookdev-tonecurve-svg"
                  className="block h-auto w-full"
                >
                  <rect
                    x={toneCurve.padding}
                    y={toneCurve.padding}
                    width={toneCurve.width - toneCurve.padding * 2}
                    height={toneCurve.height - toneCurve.padding * 2}
                    fill="var(--bg-panel)"
                    stroke="var(--border-default)"
                    strokeWidth={1}
                  />
                  <path
                    d={toneCurve.acesPathD}
                    fill="none"
                    stroke="var(--axis-z-fg)"
                    strokeWidth={1.2}
                    strokeDasharray="3,2"
                  />
                  <path
                    d={toneCurve.reinhardPathD}
                    fill="none"
                    stroke="var(--axis-y-fg)"
                    strokeWidth={1.2}
                    strokeDasharray="3,2"
                  />
                  <path
                    d={toneCurve.neutralPathD}
                    fill="none"
                    stroke="var(--bezier-p2-fg)"
                    strokeWidth={1.2}
                    strokeDasharray="3,2"
                  />
                  <path
                    d={toneCurve.activeExposedPathD}
                    fill="none"
                    stroke="var(--text-primary)"
                    strokeWidth={2}
                  />
                </svg>
              </div>
            )}
          </div>

          {/* 書き出し & 厳格 JSON 読込 */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <span className="block text-[10px] font-semibold text-[var(--text-primary)]">
              ルック設定の書き出し・読込
            </span>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="scene3d-lookdev-export-json"
                onClick={() => handleExport("json")}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="scene3d-lookdev-export-csv"
                onClick={() => handleExport("csv")}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="scene3d-lookdev-export-md"
                onClick={() => handleExport("md")}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>Markdown</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="scene3d-lookdev-export-svg"
                onClick={() => handleExport("svg")}
                className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>SVG</span>
              </button>
            </div>

            <div className="flex items-center gap-1">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                aria-label="ルック仕上げ JSON ファイルを選択"
                data-testid="scene3d-lookdev-file-input"
                className="hidden"
                onChange={handleFileChange}
              />
              <button
                type="button"
                disabled={isLocked || importingFile}
                data-testid="scene3d-lookdev-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className={`flex h-[22px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileUp className="h-3 w-3 shrink-0" />
                <span>{importingFile ? "読込中..." : "JSON ファイル読込"}</span>
              </button>
            </div>

            <textarea
              rows={3}
              value={importText}
              disabled={isLocked}
              aria-label="取り込むルック仕上げ JSON"
              placeholder="ルック仕上げ JSON パックを貼り付け"
              data-testid="scene3d-lookdev-import-textarea"
              onChange={(e) => setImportText(e.target.value)}
              className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
            />
            <button
              type="button"
              disabled={isLocked || importText.trim().length === 0}
              data-testid="scene3d-lookdev-import-btn"
              onClick={handleRequestImportText}
              className={`flex h-[22px] w-full items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              貼り付けた JSON を検証して適用
            </button>
          </div>

          {/* 確認モーダル */}
          {confirmAction && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={modalTitleId}
              data-testid="scene3d-lookdev-confirm-modal"
              className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
            >
              <div className="w-full max-w-xs space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[10px] text-[var(--text-primary)]">
                <div className="flex items-center justify-between gap-2">
                  <span id={modalTitleId} className="font-semibold">
                    {confirmAction.kind === "import-json"
                      ? "ルック設定を取り込みますか？"
                      : "既定値へリセットしますか？"}
                  </span>
                  <button
                    type="button"
                    aria-label="確認ダイアログを閉じる"
                    onClick={() => setConfirmAction(null)}
                    className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <p className="text-[10px] leading-snug text-[var(--text-secondary)]">
                  {confirmAction.kind === "import-json"
                    ? `「${confirmAction.state.label}」を現在の作品に適用します。Undo 1 回で直前の設定へ戻せます。`
                    : "現在の作品の環境照明・SSAO・ブルーム・トーン設定を既定値に戻します。"}
                </p>
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    data-testid="scene3d-lookdev-confirm-cancel"
                    onClick={() => setConfirmAction(null)}
                    className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    data-testid="scene3d-lookdev-confirm-ok"
                    onClick={(e) => handleConfirmExecute(e)}
                    className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                  >
                    適用する
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
