import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Plus,
  Redo2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  XCircle,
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
  clampFinite,
  evaluatePseFlashQc,
  exportPseCertificateMarkdown,
  exportPsePackJson,
  exportPseReportCsv,
  exportPseTimelineSvg,
  formatTimecode,
  PSE_ALLOWED_FPS,
  PSE_MAX_FRAMES,
  PSE_MAX_PACK_BYTES,
  PSE_MIN_FRAMES,
  PSE_NUMERIC_BOUNDS,
  PSE_PROFILES,
  PSE_SAMPLE_DEFINITIONS,
  type PseFps,
  type PseFrameEntry,
  type PseOverallStatus,
  type PseProfileId,
  type PseSampleId,
  type PseViolationType,
  roundTo,
  validatePseLabel,
  validatePseNumericField,
} from "./pseFlashQcEngine";
import { pseFlashQcActions, usePseFlashQcProject } from "./pseFlashQcStore";

export interface PseFlashQcStudioPanelProps {
  projectId?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const textEncoder = new TextEncoder();

type ConfirmAction =
  | { readonly kind: "reset" }
  | { readonly kind: "clear_quarantine"; readonly isTopLevel: boolean }
  | { readonly kind: "import_json"; readonly rawJson: string; readonly sourceLabel: string };

function statusLabelJa(status: PseOverallStatus): string {
  if (status === "pass") return "合格";
  if (status === "warn") return "要修正";
  return "不合格";
}

function statusBadgeClass(status: PseOverallStatus): string {
  if (status === "pass") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (status === "warn") {
    return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
  }
  return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
}

function violationTypeLabel(t: PseViolationType): string {
  switch (t) {
    case "luminance_flash":
      return "輝度点滅";
    case "red_flash":
      return "飽和赤";
    case "continuous_strobe":
      return "連続ストロボ";
    case "spatial_stripe":
      return "空間縞模様";
  }
}

function isSafeBlobUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (!url.startsWith("blob:") || url.length <= 5 || /\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

export function PseFlashQcStudioPanel({
  projectId,
  disabled = false,
  defaultOpen = false,
}: PseFlashQcStudioPanelProps) {
  const uid = useId();
  const bodyId = `${uid}-body`;
  const labelInputId = `${uid}-label`;
  const fpsSelectId = `${uid}-fps`;
  const fileInputId = `${uid}-file`;
  const confirmTitleId = `${uid}-confirm-title`;

  const snapshot = usePseFlashQcProject(projectId);
  const config = snapshot.config;

  const [open, setOpen] = useState(defaultOpen);
  const [labelDraft, setLabelDraft] = useState(config.label);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [strengthDraft, setStrengthDraft] = useState(
    String(config.mitigation.mitigationStrengthPct),
  );
  const [maxDeltaDraft, setMaxDeltaDraft] = useState(String(config.mitigation.maxLuminanceDelta));
  const [redDesatDraft, setRedDesatDraft] = useState(String(config.mitigation.redDesaturatePct));
  const [numericErrors, setNumericErrors] = useState<Record<string, string>>({});
  const [frameErrors, setFrameErrors] = useState<Record<string, string>>({});
  const [frameDraft, setFrameDraft] = useState({
    frameIndex: String(
      config.frames.length > 0 ? config.frames[config.frames.length - 1].frameIndex + 1 : 0,
    ),
    luminance: "0.85",
    redNorm: "0.85",
    greenNorm: "0.85",
    blueNorm: "0.85",
    affectedAreaPct: "40",
    stripePairs: "0",
    stripeContrastPct: "0",
  });
  const [jsonText, setJsonText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmAction | null>(null);

  const prevScopeRef = useRef(snapshot.scopeKey);
  const confirmTokensRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const readerRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedRef = useRef(false);
  const pendingUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isQuarantineLocked = snapshot.quarantined || snapshot.storageCorrupted;
  const isActionLocked = disabled || isQuarantineLocked;

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const active = readerRef.current;
    if (active) {
      selfAbortedRef.current = true;
      readerRef.current = null;
      try {
        active.abort();
      } catch {
        // Ignore abort on already finalized reader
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
          // Ignore teardown revoke errors
        }
      }
    }
    pendingUrlsRef.current.clear();
  }, [abortActiveReader]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cleanupResources();
    };
  }, [cleanupResources]);

  // Abort reader if parent locks/disables panel
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
    }
  }, [disabled, abortActiveReader]);

  // Sync drafts on scope switch or store updates
  useEffect(() => {
    if (prevScopeRef.current !== snapshot.scopeKey) {
      prevScopeRef.current = snapshot.scopeKey;
      abortActiveReader();
      setConfirmState(null);
      setLocalError(null);
      setFeedback(null);
      setLabelError(null);
      setNumericErrors({});
      setFrameErrors({});
      setJsonText("");
    }
    setLabelDraft(config.label);
    setLabelError(null);
    setNumericErrors({});
    setFrameErrors({});
    setStrengthDraft(String(config.mitigation.mitigationStrengthPct));
    setMaxDeltaDraft(String(config.mitigation.maxLuminanceDelta));
    setRedDesatDraft(String(config.mitigation.redDesaturatePct));
    const nextIdx =
      config.frames.length > 0
        ? Math.min(599, config.frames[config.frames.length - 1].frameIndex + 1)
        : 0;
    setFrameDraft((prev) => ({ ...prev, frameIndex: String(nextIdx) }));
  }, [snapshot.scopeKey, config, abortActiveReader]);

  // Register LIFO Escape handler ONLY while confirmation modal is open
  useEffect(() => {
    if (!confirmState) return;
    return registerModalEscapeHandler(() => {
      setConfirmState(null);
    });
  }, [confirmState]);

  const evaluation = useMemo(() => evaluatePseFlashQc(config), [config]);

  const handleToggleOpen = () => {
    if (disabled) return;
    setOpen((prev) => {
      const next = !prev;
      if (!next) {
        abortActiveReader();
        setConfirmState(null);
      }
      return next;
    });
  };

  const guardButtonKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>, locked = false) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (
        isImeComposingKeyEvent(e) ||
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        locked ||
        e.currentTarget.disabled
      ) {
        e.preventDefault();
      }
    },
    [],
  );

  const showError = useCallback((msg: string) => {
    setFeedback(null);
    setLocalError(msg);
  }, []);

  const showInfo = useCallback((msg: string) => {
    setLocalError(null);
    setFeedback(msg);
  }, []);

  const applyMutationResult = useCallback(
    (res: { readonly ok: boolean; readonly error?: string }, okMsg: string) => {
      if (!res.ok) {
        showError(res.error ?? "操作を完了できませんでした。");
        return false;
      }
      showInfo(okMsg);
      return true;
    },
    [showError, showInfo],
  );

  const handleSelectProfile = (profileId: PseProfileId) => {
    if (isActionLocked) return;
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      profileId,
    }));
    const meta = PSE_PROFILES.find((p) => p.id === profileId);
    applyMutationResult(res, `基準を「${meta?.shortLabel ?? profileId}」に切り替えました。`);
  };

  const handleSelectSample = (sampleId: PseSampleId) => {
    if (isActionLocked) return;
    const res = pseFlashQcActions.applySample(snapshot.scopeKey, sampleId);
    const meta = PSE_SAMPLE_DEFINITIONS.find((s) => s.id === sampleId);
    applyMutationResult(res, `シーン見本「${meta?.label ?? sampleId}」を読み込みました。`);
  };

  const handleChangeFps = (e: ChangeEvent<HTMLSelectElement>) => {
    if (isActionLocked) return;
    const val = Number(e.target.value);
    if (!(PSE_ALLOWED_FPS as readonly number[]).includes(val)) {
      showError("対応していないフレームレートです。");
      return;
    }
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      fps: val as PseFps,
    }));
    applyMutationResult(res, `フレームレートを ${val} fps に設定しました。`);
  };

  const handleCommitLabel = () => {
    if (isActionLocked) return;
    const valid = validatePseLabel(labelDraft);
    if (!valid.ok) {
      setLabelError(valid.error);
      showError(valid.error);
      return;
    }
    setLabelError(null);
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      label: valid.value,
    }));
    applyMutationResult(res, "検査ラベルを更新しました。");
  };

  const handleToggleMitigation = () => {
    if (isActionLocked) return;
    const nextEnabled = !config.mitigation.mitigationEnabled;
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      mitigation: {
        ...prev.mitigation,
        mitigationEnabled: nextEnabled,
      },
    }));
    applyMutationResult(
      res,
      nextEnabled ? "自動パカパカ軽減を有効化しました。" : "自動パカパカ軽減を無効化しました。",
    );
  };

  const handleCommitMitigationNumeric = (
    field: "mitigationStrengthPct" | "maxLuminanceDelta" | "redDesaturatePct",
    rawStr: string,
  ) => {
    if (isActionLocked) return;
    const parsed = rawStr.trim() === "" ? Number.NaN : Number(rawStr);
    const valid = validatePseNumericField(field, parsed);
    if (!valid.ok) {
      setNumericErrors((prev) => ({ ...prev, [field]: valid.error }));
      showError(valid.error);
      return;
    }
    setNumericErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      mitigation: {
        ...prev.mitigation,
        [field]: valid.value,
      },
    }));
    applyMutationResult(res, "軽減パラメータを更新しました。");
  };

  const handleAddFrame = () => {
    if (isActionLocked) return;
    if (config.frames.length >= PSE_MAX_FRAMES) {
      showError(`フレーム数は最大 ${PSE_MAX_FRAMES} 件までです。`);
      return;
    }
    const fields = [
      "frameIndex",
      "luminance",
      "redNorm",
      "greenNorm",
      "blueNorm",
      "affectedAreaPct",
      "stripePairs",
      "stripeContrastPct",
    ] as const;
    const parsedValues: Record<string, number> = {};
    const nextFrameErrs: Record<string, string> = {};
    let firstErr: string | null = null;
    for (const f of fields) {
      const raw = frameDraft[f].trim() === "" ? Number.NaN : Number(frameDraft[f]);
      const valid = validatePseNumericField(f, raw);
      if (!valid.ok) {
        nextFrameErrs[f] = valid.error;
        if (!firstErr) firstErr = valid.error;
      } else {
        parsedValues[f] = valid.value;
      }
    }
    if (firstErr) {
      setFrameErrors(nextFrameErrs);
      showError(`フレーム追加エラー: ${firstErr}`);
      return;
    }
    setFrameErrors({});
    const entry: PseFrameEntry = {
      frameIndex: parsedValues.frameIndex,
      luminance: parsedValues.luminance,
      redNorm: parsedValues.redNorm,
      greenNorm: parsedValues.greenNorm,
      blueNorm: parsedValues.blueNorm,
      affectedAreaPct: parsedValues.affectedAreaPct,
      stripePairs: parsedValues.stripePairs,
      stripeContrastPct: parsedValues.stripeContrastPct,
    };
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      sampleId: "custom",
      frames: [...prev.frames, entry],
    }));
    applyMutationResult(res, `フレーム #${entry.frameIndex} を追加しました。`);
  };

  const handleUpdateFrameField = (
    frameIndex: number,
    field: "luminance" | "affectedAreaPct" | "stripePairs" | "stripeContrastPct",
    rawStr: string,
  ) => {
    if (isActionLocked) return;
    const num = rawStr.trim() === "" ? Number.NaN : Number(rawStr);
    const valid = validatePseNumericField(field, num);
    if (!valid.ok) {
      showError(`フレーム #${frameIndex}: ${valid.error}`);
      return;
    }
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      sampleId: "custom",
      frames: prev.frames.map((f) =>
        f.frameIndex === frameIndex
          ? {
              ...f,
              [field]: valid.value,
              ...(field === "luminance"
                ? { redNorm: valid.value, greenNorm: valid.value, blueNorm: valid.value }
                : {}),
            }
          : f,
      ),
    }));
    applyMutationResult(res, `フレーム #${frameIndex} を更新しました。`);
  };

  const handleDeleteFrame = (frameIndex: number) => {
    if (isActionLocked) return;
    if (config.frames.length <= PSE_MIN_FRAMES) {
      showError(`フレームは最低 ${PSE_MIN_FRAMES} 件必要です。`);
      return;
    }
    const res = pseFlashQcActions.updateConfig(snapshot.scopeKey, (prev) => ({
      ...prev,
      sampleId: "custom",
      frames: prev.frames.filter((f) => f.frameIndex !== frameIndex),
    }));
    applyMutationResult(res, `フレーム #${frameIndex} を削除しました。`);
  };

  const handleUndo = () => {
    if (isActionLocked) return;
    const res = pseFlashQcActions.undo(snapshot.scopeKey);
    applyMutationResult(res, "1 つ前の検査状態へ戻しました。");
  };

  const handleRedo = () => {
    if (isActionLocked) return;
    const res = pseFlashQcActions.redo(snapshot.scopeKey);
    applyMutationResult(res, "検査状態をやり直しました。");
  };

  const triggerDownload = useCallback(
    (content: string, mime: string, filename: string, label: string) => {
      if (
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof document === "undefined"
      ) {
        showError("この環境ではファイル書き出しを実行できません。");
        return;
      }
      let url: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      let scheduledRevoke = false;
      try {
        const blob = new Blob([content], { type: mime });
        url = URL.createObjectURL(blob);
        if (!isSafeBlobUrl(url)) {
          throw new Error("不正なダウンロード URL が生成されました。");
        }
        anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        const createdUrl = url;
        pendingUrlsRef.current.add(createdUrl);
        const timer = setTimeout(() => {
          pendingTimersRef.current.delete(timer);
          if (pendingUrlsRef.current.delete(createdUrl)) {
            try {
              URL.revokeObjectURL(createdUrl);
            } catch {
              // ignore
            }
          }
        }, 1_000);
        pendingTimersRef.current.add(timer);
        scheduledRevoke = true;
        showInfo(`${label}の書き出しを開始しました。`);
      } catch {
        showError(`${label}の書き出しに失敗しました。`);
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // ignore
          }
        }
        if (url && !scheduledRevoke) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }
      }
    },
    [showError, showInfo],
  );

  const handleExportFormat = (fmt: "json" | "csv" | "md" | "svg") => {
    if (isActionLocked) return;
    if (fmt === "json") {
      const res = exportPsePackJson(config);
      if (!res.ok) {
        showError(res.error);
        return;
      }
      setJsonText(res.value);
      triggerDownload(
        res.value,
        "application/json;charset=utf-8",
        "pse-flash-qc-pack.json",
        "JSON 設定パック",
      );
      return;
    }
    if (fmt === "csv") {
      const csv = exportPseReportCsv(config, evaluation);
      triggerDownload(csv, "text/csv;charset=utf-8", "pse-flash-qc-report.csv", "CSV 検査一覧");
      return;
    }
    if (fmt === "md") {
      const md = exportPseCertificateMarkdown(config, evaluation);
      triggerDownload(
        md,
        "text/markdown;charset=utf-8",
        "pse-flash-qc-certificate.md",
        "Markdown 適合証書",
      );
      return;
    }
    const svg = exportPseTimelineSvg(config, evaluation);
    triggerDownload(
      svg,
      "image/svg+xml;charset=utf-8",
      "pse-flash-qc-timeline.svg",
      "SVG タイムライン図",
    );
  };

  const handleRequestImportText = () => {
    if (isActionLocked) return;
    const raw = jsonText;
    if (raw.trim().length === 0) {
      showError("読み込む JSON テキストを入力してください。");
      return;
    }
    if (textEncoder.encode(raw).byteLength > PSE_MAX_PACK_BYTES) {
      showError("JSON テキストが上限（1 MiB）を超えています。");
      return;
    }
    setConfirmState({ kind: "import_json", rawJson: raw, sourceLabel: "貼り付け JSON" });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    // Always abort any active FileReader BEFORE 0B / size-limit validation
    abortActiveReader();
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || isActionLocked) return;

    if (file.size <= 0) {
      showError("空のファイル（0 バイト）は読み込めません。");
      return;
    }
    if (file.size > PSE_MAX_PACK_BYTES) {
      showError("ファイルサイズが上限（1 MiB）を超えています。");
      return;
    }
    if (typeof FileReader === "undefined") {
      showError("この環境ではファイル読み込みに対応していません。");
      return;
    }

    const gen = readerGenRef.current;
    const reader = new FileReader();
    readerRef.current = reader;

    reader.onload = () => {
      if (gen !== readerGenRef.current) return;
      readerRef.current = null;
      if (typeof reader.result !== "string") {
        showError("ファイル内容を文字列として復号できませんでした。");
        return;
      }
      const text = reader.result;
      if (textEncoder.encode(text).byteLength > PSE_MAX_PACK_BYTES) {
        showError("復号後のファイルサイズが上限（1 MiB）を超えています。");
        return;
      }
      const strippedBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
      if (strippedBom.trim().length === 0) {
        showError("ファイル内容が空（または BOM・空白のみ）です。");
        return;
      }
      setJsonText(text);
      setConfirmState({ kind: "import_json", rawJson: text, sourceLabel: file.name });
    };

    reader.onerror = () => {
      if (gen !== readerGenRef.current) return;
      readerRef.current = null;
      showError("ファイルの読み込みに失敗しました。");
    };

    reader.onabort = () => {
      if (selfAbortedRef.current || gen !== readerGenRef.current) return;
      readerRef.current = null;
      showError("ファイル読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (gen === readerGenRef.current) {
        readerRef.current = null;
        showError("ファイルの読み込みを開始できませんでした。");
      }
    }
  };

  const handleConfirmExecute = () => {
    const action = confirmState;
    if (!action) return;
    if (confirmTokensRef.current.has(action)) return;
    confirmTokensRef.current.add(action);

    if (action.kind === "clear_quarantine") {
      if (disabled) {
        setConfirmState(null);
        return;
      }
      const res = pseFlashQcActions.clearQuarantine(snapshot.scopeKey);
      setConfirmState(null);
      if (!res.ok) {
        showError(res.error);
      } else {
        showInfo(
          action.isTopLevel
            ? "破損状態を解除し、全作品を初期化しました。"
            : "隔離状態を解除し、この作品を初期化しました。",
        );
      }
      return;
    }

    if (isActionLocked) {
      setConfirmState(null);
      return;
    }

    if (action.kind === "reset") {
      const res = pseFlashQcActions.resetScope(snapshot.scopeKey);
      setConfirmState(null);
      applyMutationResult(res, "光点滅検査データを初期状態に戻しました。");
      return;
    }

    if (action.kind === "import_json") {
      const res = pseFlashQcActions.importPack(snapshot.scopeKey, action.rawJson);
      setConfirmState(null);
      applyMutationResult(res, `「${action.sourceLabel}」を取り込みました。`);
    }
  };

  // Single role="alert" invariant across entire panel (including collapsed banner)
  const alertMessage =
    localError ??
    (snapshot.storageCorrupted
      ? (snapshot.lastError ?? "保存領域が破損しているため通常書き込みを停止しています。")
      : snapshot.quarantined
        ? `この作品の検査データは破損により隔離されています（${snapshot.quarantineReason ?? "詳細不明"}）。`
        : snapshot.lastError);

  const statusMessage = !alertMessage ? feedback : null;

  // Timeline SVG geometry
  const svgW = 640;
  const svgH = 176;
  const padL = 34;
  const padR = 14;
  const padT = 18;
  const padB = 26;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const tlBefore = evaluation.before.timeline;
  const tlAfter = evaluation.after.timeline;
  const minIdx = tlBefore[0]?.frameIndex ?? 0;
  const maxIdx = Math.max(minIdx + 1, tlBefore[tlBefore.length - 1]?.frameIndex ?? minIdx + 1);
  const maxRateAxis = Math.max(
    evaluation.profile.maxFlashRateHz + 2,
    evaluation.before.maxFlashRateHz,
    evaluation.after.maxFlashRateHz,
    4,
  );
  const xOf = (idx: number) => roundTo(padL + ((idx - minIdx) / (maxIdx - minIdx)) * plotW, 2);
  const yLum = (lum: number) => roundTo(padT + (1 - clampFinite(lum, 0, 1, 0)) * plotH, 2);
  const yRate = (rate: number) =>
    roundTo(padT + (1 - clampFinite(rate / maxRateAxis, 0, 1, 0)) * plotH, 2);
  const beforePoints = tlBefore.map((p) => `${xOf(p.frameIndex)},${yLum(p.luminance)}`).join(" ");
  const afterPoints = tlAfter.map((p) => `${xOf(p.frameIndex)},${yLum(p.luminance)}`).join(" ");
  const limitY = yRate(evaluation.profile.maxFlashRateHz);
  const barW = Math.max(2, roundTo(plotW / Math.max(1, tlBefore.length) - 1, 2));

  return (
    <div
      data-testid="pse-flash-qc-panel"
      className="min-w-0 space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
    >
      {/* Toggle button (always visible; alert and confirm modal stay outside collapsible body) */}
      <button
        type="button"
        data-testid="pse-flash-qc-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={disabled}
        onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
        onClick={handleToggleOpen}
        className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="break-words">光点滅（パカパカ）安全検査スタジオ</span>
        </span>
        <span
          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClass(evaluation.after.overallStatus)}`}
        >
          {statusLabelJa(evaluation.after.overallStatus)}
        </span>
      </button>

      {/* Single alert / exclusive status outside collapsible body so visible even when collapsed */}
      {alertMessage && (
        <div
          role="alert"
          data-testid="pse-flash-qc-alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 flex-1 items-start gap-1.5 break-words">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{alertMessage}</span>
          </span>
          {isQuarantineLocked && (
            <button
              type="button"
              data-testid="pse-clear-quarantine-btn"
              disabled={disabled}
              onKeyDown={(e) => guardButtonKeyDown(e, disabled)}
              onClick={() =>
                setConfirmState({
                  kind: "clear_quarantine",
                  isTopLevel: snapshot.storageCorrupted,
                })
              }
              className={`shrink-0 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              隔離を解除
            </button>
          )}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          data-testid="pse-flash-qc-status"
          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--toast-info-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-blue-fg)] break-words"
        >
          {statusMessage}
        </div>
      )}

      {/* Confirmation Modal (outside collapsible body so visible & operable when collapsed) */}
      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={confirmTitleId}
          data-testid="pse-confirm-modal"
          className="space-y-2 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--bg-popover)] p-2.5 text-[11px] text-[var(--text-primary)]"
        >
          <div id={confirmTitleId} className="font-semibold text-[var(--tone-amber-fg)]">
            {confirmState.kind === "reset"
              ? "検査データの初期化確認"
              : confirmState.kind === "clear_quarantine"
                ? confirmState.isTopLevel
                  ? "保存領域破損の解除確認（全作品初期化）"
                  : "作品隔離の解除確認"
                : "設定パック JSON の上書き確認"}
          </div>
          <p className="text-[10px] leading-relaxed text-[var(--text-secondary)] break-words">
            {confirmState.kind === "reset"
              ? "現在の作品のフレーム列・基準設定・軽減設定を初期状態へ戻します。"
              : confirmState.kind === "clear_quarantine"
                ? confirmState.isTopLevel
                  ? "トップレベル破損を解除すると、全作品データが初期化されます。元に戻せません。"
                  : "隔離されているこの作品の破損データを破棄し、初期状態で再開します。他作品は保持されます。"
                : `「${confirmState.sourceLabel}」の内容で現在の作品設定を上書きします。`}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              data-testid="pse-confirm-cancel-btn"
              onKeyDown={(e) => guardButtonKeyDown(e)}
              onClick={() => setConfirmState(null)}
              className={`h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="pse-confirm-ok-btn"
              disabled={confirmState.kind === "clear_quarantine" ? disabled : isActionLocked}
              onKeyDown={(e) =>
                guardButtonKeyDown(
                  e,
                  confirmState.kind === "clear_quarantine" ? disabled : isActionLocked,
                )
              }
              onClick={handleConfirmExecute}
              className={`h-[24px] rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
            >
              確定する
            </button>
          </div>
        </div>
      )}

      {/* Expanded Studio Body */}
      {open && (
        <div id={bodyId} data-testid="pse-flash-qc-body" className="min-w-0 space-y-2.5 pt-1">
          {/* Toolbar: Undo / Redo / Reset / FPS */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="pse-undo-btn"
                disabled={isActionLocked || snapshot.undoCount === 0}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked || snapshot.undoCount === 0)}
                onClick={handleUndo}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="pse-redo-btn"
                disabled={isActionLocked || snapshot.redoCount === 0}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked || snapshot.redoCount === 0)}
                onClick={handleRedo}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>やり直し</span>
              </button>
              <span className="px-1 text-[10px] text-[var(--text-secondary)] tabular-nums">
                履歴 {snapshot.undoCount}/50
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <label htmlFor={fpsSelectId} className="text-[10px] text-[var(--text-secondary)]">
                FPS
              </label>
              <select
                id={fpsSelectId}
                data-testid="pse-fps-select"
                value={config.fps}
                disabled={isActionLocked}
                onChange={handleChangeFps}
                className={`h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] ${DISABLED_BTN_CLASS}`}
              >
                {PSE_ALLOWED_FPS.map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="pse-reset-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={() => setConfirmState({ kind: "reset" })}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <RotateCcw className="h-3 w-3 shrink-0" />
                <span>検査データを初期化</span>
              </button>
            </div>
          </div>

          {/* Label editor */}
          <div className="flex flex-wrap items-end gap-1.5">
            <div className="min-w-[140px] flex-1 space-y-0.5">
              <label
                htmlFor={labelInputId}
                className="block text-[10px] text-[var(--text-secondary)]"
              >
                対象カット／ラベル
              </label>
              <input
                id={labelInputId}
                type="text"
                data-testid="pse-label-input"
                value={labelDraft}
                disabled={isActionLocked}
                aria-invalid={labelError ? "true" : undefined}
                onChange={(e) => setLabelDraft(e.target.value)}
                onBlur={handleCommitLabel}
                className="h-[26px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)]"
              />
            </div>
            <button
              type="button"
              data-testid="pse-label-apply-btn"
              disabled={isActionLocked}
              onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
              onClick={handleCommitLabel}
              className={`h-[26px] shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              ラベル反映
            </button>
          </div>

          {/* 3 Standard Profiles */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              放送・配信安全基準（3 規格）
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              {PSE_PROFILES.map((profile) => {
                const active = config.profileId === profile.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    data-testid={`pse-profile-${profile.id}`}
                    aria-pressed={active}
                    disabled={isActionLocked}
                    onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                    onClick={() => handleSelectProfile(profile.id)}
                    className={`min-w-0 rounded-[3px] border p-2 text-left ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    <div className="text-[11px] font-semibold text-[var(--text-primary)] break-words">
                      {profile.shortLabel}
                    </div>
                    <div className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)] break-words">
                      上限 {profile.maxFlashRateHz}Hz・面積 {profile.minAffectedAreaPct}%
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Sample Scenes */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              代表シーン見本（6 種）
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {PSE_SAMPLE_DEFINITIONS.map((sample) => {
                const active = config.sampleId === sample.id;
                return (
                  <button
                    key={sample.id}
                    type="button"
                    data-testid={`pse-preset-${sample.id}`}
                    aria-pressed={active}
                    disabled={isActionLocked}
                    onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                    onClick={() => handleSelectSample(sample.id)}
                    className={`min-w-0 rounded-[3px] border px-2 py-1.5 text-left ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    <div className="text-[10px] font-semibold text-[var(--text-primary)] break-words">
                      {sample.label}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Before vs After Comparison KPI Cards */}
          <div
            data-testid="pse-comparison-cards"
            className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
          >
            <div className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-secondary)]">合否遷移</div>
              <div
                data-testid="pse-status-transition"
                className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]"
              >
                <span
                  className={`rounded-[2px] border px-1 text-[10px] ${statusBadgeClass(evaluation.before.overallStatus)}`}
                >
                  {statusLabelJa(evaluation.before.overallStatus)}
                </span>
                <span>→</span>
                <span
                  className={`rounded-[2px] border px-1 text-[10px] ${statusBadgeClass(evaluation.after.overallStatus)}`}
                >
                  {statusLabelJa(evaluation.after.overallStatus)}
                </span>
              </div>
            </div>
            <div className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-secondary)]">最大フラッシュ率</div>
              <div className="mt-0.5 text-[11px] font-semibold text-[var(--text-primary)] tabular-nums break-words">
                {evaluation.before.maxFlashRateHz} → {evaluation.after.maxFlashRateHz} Hz
              </div>
            </div>
            <div className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-secondary)]">違反件数（fail）</div>
              <div className="mt-0.5 text-[11px] font-semibold text-[var(--text-primary)] tabular-nums break-words">
                {evaluation.before.failCount} → {evaluation.after.failCount} 件
              </div>
            </div>
            <div className="min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
              <div className="text-[10px] text-[var(--text-secondary)]">ピーク赤遷移スコア</div>
              <div className="mt-0.5 text-[11px] font-semibold text-[var(--text-primary)] tabular-nums break-words">
                {evaluation.before.peakRedScore} → {evaluation.after.peakRedScore}
              </div>
            </div>
          </div>

          {/* Automatic Mitigation Controls */}
          <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                自動パカパカ軽減シミュレータ
              </span>
              <button
                type="button"
                data-testid="pse-mitigation-toggle"
                aria-pressed={config.mitigation.mitigationEnabled}
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={handleToggleMitigation}
                className={`h-[24px] rounded-[3px] border px-2.5 text-[10px] font-semibold ${
                  config.mitigation.mitigationEnabled
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                {config.mitigation.mitigationEnabled ? "自動軽減: 有効" : "自動軽減: 無効"}
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>軽減強度 (0–100%)</span>
                <input
                  type="number"
                  data-testid="pse-mitigation-strength"
                  min={PSE_NUMERIC_BOUNDS.mitigationStrengthPct.min}
                  max={PSE_NUMERIC_BOUNDS.mitigationStrengthPct.max}
                  value={strengthDraft}
                  disabled={isActionLocked}
                  aria-invalid={numericErrors.mitigationStrengthPct ? "true" : undefined}
                  onChange={(e) => setStrengthDraft(e.target.value)}
                  onBlur={() =>
                    handleCommitMitigationNumeric("mitigationStrengthPct", strengthDraft)
                  }
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>許容 ΔL 上限 (0.05–0.30)</span>
                <input
                  type="number"
                  data-testid="pse-max-delta"
                  step={0.01}
                  min={PSE_NUMERIC_BOUNDS.maxLuminanceDelta.min}
                  max={PSE_NUMERIC_BOUNDS.maxLuminanceDelta.max}
                  value={maxDeltaDraft}
                  disabled={isActionLocked}
                  aria-invalid={numericErrors.maxLuminanceDelta ? "true" : undefined}
                  onChange={(e) => setMaxDeltaDraft(e.target.value)}
                  onBlur={() => handleCommitMitigationNumeric("maxLuminanceDelta", maxDeltaDraft)}
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>赤彩度減衰 (0–100%)</span>
                <input
                  type="number"
                  data-testid="pse-red-desat"
                  min={PSE_NUMERIC_BOUNDS.redDesaturatePct.min}
                  max={PSE_NUMERIC_BOUNDS.redDesaturatePct.max}
                  value={redDesatDraft}
                  disabled={isActionLocked}
                  aria-invalid={numericErrors.redDesaturatePct ? "true" : undefined}
                  onChange={(e) => setRedDesatDraft(e.target.value)}
                  onBlur={() => handleCommitMitigationNumeric("redDesaturatePct", redDesatDraft)}
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* Realtime SVG Timeline */}
          <div className="space-y-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--text-primary)]">
                輝度変動＆1秒窓フラッシュ密度タイムライン
              </span>
              <span className="tabular-nums">
                灰: 適用前 / 緑: 適用後 / 赤破線: 上限 {evaluation.profile.maxFlashRateHz}Hz
              </span>
            </div>
            <svg
              data-testid="pse-timeline-svg"
              viewBox={`0 0 ${svgW} ${svgH}`}
              role="img"
              aria-label="輝度変動とフラッシュ密度タイムライン図"
              className="block h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
            >
              {evaluation.before.violations
                .filter((v) => v.severity === "fail")
                .map((v) => {
                  const vx = xOf(v.startFrame);
                  const rw = Math.max(4, roundTo(xOf(v.endFrame) - vx, 2));
                  return (
                    <rect
                      key={v.id}
                      x={vx}
                      y={padT}
                      width={rw}
                      height={plotH}
                      fill="var(--status-danger)"
                      fillOpacity={0.18}
                    />
                  );
                })}
              {tlBefore.map((p) => {
                const by = yRate(p.flashRateHz);
                const bh = Math.max(0, roundTo(padT + plotH - by, 2));
                const fill = p.isViolation
                  ? "var(--status-danger)"
                  : p.isWarning
                    ? "var(--status-warn)"
                    : "var(--accent-focus)";
                return (
                  <rect
                    key={p.frameIndex}
                    x={roundTo(xOf(p.frameIndex) - barW / 2, 2)}
                    y={by}
                    width={barW}
                    height={bh}
                    fill={fill}
                    fillOpacity={0.38}
                  />
                );
              })}
              <line
                x1={padL}
                y1={limitY}
                x2={padL + plotW}
                y2={limitY}
                stroke="var(--status-danger)"
                strokeWidth={1.5}
                strokeDasharray="5,4"
              />
              <polyline
                fill="none"
                stroke="var(--text-secondary)"
                strokeWidth={1.5}
                points={beforePoints}
              />
              <polyline
                fill="none"
                stroke="var(--status-ok)"
                strokeWidth={2}
                points={afterPoints}
              />
              <text x={padL} y={svgH - 8} fill="var(--text-secondary)" fontSize={10}>
                {formatTimecode(minIdx, config.fps)}
              </text>
              <text
                x={padL + plotW}
                y={svgH - 8}
                textAnchor="end"
                fill="var(--text-secondary)"
                fontSize={10}
              >
                {formatTimecode(maxIdx, config.fps)}
              </text>
              <text x={6} y={padT + 10} fill="var(--text-secondary)" fontSize={10}>
                1.0
              </text>
              <text x={6} y={padT + plotH} fill="var(--text-secondary)" fontSize={10}>
                0.0
              </text>
            </svg>
          </div>

          {/* Violations List (After evaluation) */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              違反・警戒タイムコード一覧（適用後: {evaluation.after.violations.length} 件 / 適用前:{" "}
              {evaluation.before.violations.length} 件）
            </div>
            {evaluation.after.violations.length === 0 ? (
              <div
                data-testid="pse-violations-empty"
                className="flex items-center gap-1.5 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-2 text-[10px] text-[var(--tone-emerald-fg)]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>適用後の基準違反・警戒は検出されませんでした。</span>
              </div>
            ) : (
              <ul
                data-testid="pse-violations-list"
                className="m-0 max-h-[160px] list-none space-y-1 overflow-y-auto p-0"
              >
                {evaluation.after.violations.map((v) => (
                  <li
                    key={v.id}
                    data-pse-violation-type={v.type}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px]"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-[2px] border px-1 py-0 font-semibold ${
                            v.severity === "fail"
                              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          }`}
                        >
                          {v.severity === "fail" ? (
                            <XCircle className="h-2.5 w-2.5 shrink-0" />
                          ) : (
                            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                          )}
                          {v.severity === "fail" ? "違反" : "警戒"}
                        </span>
                        <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[var(--text-secondary)]">
                          {violationTypeLabel(v.type)}
                        </span>
                        <span className="font-mono text-[var(--accent-focus)] tabular-nums">
                          {v.startTimecode} – {v.endTimecode}
                        </span>
                      </div>
                      <div className="text-[var(--text-primary)] break-words">{v.message}</div>
                    </div>
                    <span className="shrink-0 font-mono text-[var(--text-secondary)] tabular-nums">
                      面積 {v.maxAffectedAreaPct}%
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Frame Editor (Add / Edit / Delete) */}
          <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              カスタムフレーム列編集（{config.frames.length}/{PSE_MAX_FRAMES} 件）
            </div>
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-5">
              <label className="text-[10px] text-[var(--text-secondary)]">
                <span>Frame#</span>
                <input
                  type="number"
                  data-testid="pse-add-frame-index"
                  value={frameDraft.frameIndex}
                  disabled={isActionLocked}
                  aria-invalid={frameErrors.frameIndex ? "true" : undefined}
                  onChange={(e) => setFrameDraft((p) => ({ ...p, frameIndex: e.target.value }))}
                  className="mt-0.5 h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="text-[10px] text-[var(--text-secondary)]">
                <span>輝度(0-1)</span>
                <input
                  type="number"
                  step={0.05}
                  data-testid="pse-add-frame-lum"
                  value={frameDraft.luminance}
                  disabled={isActionLocked}
                  aria-invalid={frameErrors.luminance ? "true" : undefined}
                  onChange={(e) =>
                    setFrameDraft((p) => ({
                      ...p,
                      luminance: e.target.value,
                      redNorm: e.target.value,
                      greenNorm: e.target.value,
                      blueNorm: e.target.value,
                    }))
                  }
                  className="mt-0.5 h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="text-[10px] text-[var(--text-secondary)]">
                <span>面積%</span>
                <input
                  type="number"
                  data-testid="pse-add-frame-area"
                  value={frameDraft.affectedAreaPct}
                  disabled={isActionLocked}
                  aria-invalid={frameErrors.affectedAreaPct ? "true" : undefined}
                  onChange={(e) =>
                    setFrameDraft((p) => ({ ...p, affectedAreaPct: e.target.value }))
                  }
                  className="mt-0.5 h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="text-[10px] text-[var(--text-secondary)]">
                <span>縞対数</span>
                <input
                  type="number"
                  data-testid="pse-add-frame-stripe"
                  value={frameDraft.stripePairs}
                  disabled={isActionLocked}
                  aria-invalid={frameErrors.stripePairs ? "true" : undefined}
                  onChange={(e) => setFrameDraft((p) => ({ ...p, stripePairs: e.target.value }))}
                  className="mt-0.5 h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <div className="flex items-end">
                <button
                  type="button"
                  data-testid="pse-add-frame-btn"
                  disabled={isActionLocked}
                  onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                  onClick={handleAddFrame}
                  className={`inline-flex h-[22px] w-full items-center justify-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] ${DISABLED_BTN_CLASS}`}
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span>追加</span>
                </button>
              </div>
            </div>
            <div className="max-h-[120px] space-y-1 overflow-y-auto pt-1">
              {config.frames.slice(0, 12).map((f) => (
                <div
                  key={f.frameIndex}
                  className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
                >
                  <span className="font-mono text-[var(--text-secondary)] tabular-nums">
                    #{f.frameIndex} ({formatTimecode(f.frameIndex, config.fps)})
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                    <span className="text-[var(--text-primary)]">L:{f.luminance}</span>
                    <span className="text-[var(--text-secondary)]">面積:{f.affectedAreaPct}%</span>
                    <button
                      type="button"
                      data-testid={`pse-del-frame-${f.frameIndex}`}
                      aria-label={`フレーム ${f.frameIndex} を削除`}
                      disabled={isActionLocked || config.frames.length <= PSE_MIN_FRAMES}
                      onKeyDown={(e) =>
                        guardButtonKeyDown(
                          e,
                          isActionLocked || config.frames.length <= PSE_MIN_FRAMES,
                        )
                      }
                      onClick={() => handleDeleteFrame(f.frameIndex)}
                      className={`inline-flex h-[20px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              ))}
              {config.frames.length > 12 && (
                <div className="text-right text-[10px] text-[var(--text-secondary)]">
                  ほか {config.frames.length - 12} フレーム（先頭 12 件を表示）
                </div>
              )}
            </div>
            {/* Suppress unused warning for update helper by exposing quick adjust button */}
            {config.frames[0] && (
              <button
                type="button"
                data-testid="pse-bump-first-lum-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={() =>
                  handleUpdateFrameField(
                    config.frames[0].frameIndex,
                    "luminance",
                    String(roundTo(config.frames[0].luminance >= 0.8 ? 0.1 : 0.9, 2)),
                  )
                }
                className={`inline-flex h-[22px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                先頭フレーム輝度トグル (#{config.frames[0].frameIndex})
              </button>
            )}
          </div>

          {/* 4-format Export & JSON Import */}
          <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              適合証書・データ書き出し（4 形式）＆ 設定パック読込
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="pse-export-json-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={() => handleExportFormat("json")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileJson className="h-3 w-3 shrink-0" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="pse-export-csv-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={() => handleExportFormat("csv")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileSpreadsheet className="h-3 w-3 shrink-0" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                data-testid="pse-export-md-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={() => handleExportFormat("md")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileText className="h-3 w-3 shrink-0" />
                <span>適合証書 MD</span>
              </button>
              <button
                type="button"
                data-testid="pse-export-svg-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={() => handleExportFormat("svg")}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileCode2 className="h-3 w-3 shrink-0" />
                <span>SVG 図</span>
              </button>
              <button
                type="button"
                data-testid="pse-import-text-btn"
                disabled={isActionLocked}
                onKeyDown={(e) => guardButtonKeyDown(e, isActionLocked)}
                onClick={handleRequestImportText}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] ${DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>JSON 読込</span>
              </button>
              <label
                htmlFor={fileInputId}
                className={`inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] ${isActionLocked ? "cursor-not-allowed" : "cursor-pointer hover:bg-[var(--bg-hover)]"}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>ファイル選択</span>
              </label>
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept=".json,application/json"
                data-testid="pse-import-file-input"
                disabled={isActionLocked}
                onChange={handleFileChange}
                className="sr-only"
              />
            </div>
            <textarea
              data-testid="pse-json-textarea"
              aria-label="光点滅検査設定パック JSON"
              rows={2}
              value={jsonText}
              disabled={isActionLocked}
              onChange={(e) => setJsonText(e.target.value)}
              placeholder="設定パック JSON を貼り付け（上限 1 MiB・深さ 16・要素 10,000）"
              className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
