/**
 * 2D Puppet Pin & Triangular Mesh Cage Deformation Studio Panel (Issue 1313).
 *
 * Integrated at the bottom of LiquifyPanel as a collapsed-by-default <details> section.
 * Enforces zero localStorage writes/reads while collapsed and zero collisions with
 * LiquifyPanel's single-reset / forbidden-identifier / English-label contracts.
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
  clonePuppetMeshConfig,
  createDefaultPin,
  createDefaultPuppetMeshConfig,
  evaluatePuppetMeshDeform,
  exportPuppetMeshCsv,
  exportPuppetMeshJson,
  exportPuppetMeshMarkdown,
  exportPuppetMeshSvg,
  getSampleSpec,
  importPuppetMeshPackJson,
  measureUtf8Bytes,
  PUPPET_EASING_OPTIONS,
  PUPPET_GRID_MAX,
  PUPPET_GRID_MIN,
  PUPPET_MAX_PINS,
  PUPPET_MESH_SINGLE_MAX_UTF8_BYTES,
  PUPPET_OVERLAP_MAX,
  PUPPET_OVERLAP_MIN,
  PUPPET_PIN_KIND_OPTIONS,
  PUPPET_PROGRESS_MAX,
  PUPPET_PROGRESS_MIN,
  PUPPET_RADIUS_MAX,
  PUPPET_RADIUS_MIN,
  PUPPET_ROTATION_MAX,
  PUPPET_ROTATION_MIN,
  PUPPET_SAMPLES,
  PUPPET_SCALE_MAX,
  PUPPET_SCALE_MIN,
  PUPPET_STARCH_MAX,
  PUPPET_STARCH_MIN,
  type PuppetEasingId,
  type PuppetMeshConfig,
  type PuppetPin,
  type PuppetPinKind,
  type PuppetSampleId,
  sanitizeUpdatedPin,
  validatePinLabel,
} from "./puppetMeshDeformEngine";
import {
  buildPuppetScopeKey,
  clearQuarantineAndReinitialize,
  commitPuppetMeshConfig,
  redoPuppetMesh,
  undoPuppetMesh,
  usePuppetMeshSnapshot,
} from "./puppetMeshDeformStore";

export interface PuppetMeshDeformStudioPanelProps {
  readonly projectId?: string | null;
  readonly layerName?: string | null;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

interface ConfirmAction {
  readonly kind: "reinitialize" | "clear_quarantine" | "import_json";
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingConfig?: PuppetMeshConfig;
}

interface NoticeState {
  readonly tone: "error" | "info";
  readonly text: string;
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

const BLOB_REVOKE_DELAY_MS = 1000;
const consumedConfirmActions = new WeakSet<ConfirmAction>();

function isValidBlobUrl(candidate: unknown): candidate is string {
  if (typeof candidate !== "string") return false;
  if (candidate.length === 0 || !candidate.startsWith("blob:") || /\s/.test(candidate)) {
    return false;
  }
  try {
    return new URL(candidate).protocol === "blob:";
  } catch {
    return false;
  }
}

function handleGuardedButtonKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  disabled: boolean,
  onActivate?: () => void,
): void {
  if (event.key !== "Enter" && event.key !== " ") {
    return;
  }
  if (
    isImeComposingKeyEvent(event) ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  ) {
    return;
  }
  if (disabled) {
    event.preventDefault();
    return;
  }
  if (onActivate) {
    event.preventDefault();
    onActivate();
  }
}

function parseStrictBoundedNumber(
  raw: string,
  min: number,
  max: number,
  integerOnly: boolean,
): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  if (integerOnly && !Number.isInteger(num)) return null;
  if (num < min || num > max) return null;
  return Object.is(num, -0) ? 0 : num;
}

const BTN_BASE =
  "rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const BTN_NEUTRAL = `${BTN_BASE} border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]`;
const BTN_ACCENT = `${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]`;
const BTN_DANGER = `${BTN_BASE} border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]`;
const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function pinKindLabel(kind: PuppetPinKind): string {
  return PUPPET_PIN_KIND_OPTIONS.find((o) => o.id === kind)?.label ?? "位置";
}

function pinKindColorVar(kind: PuppetPinKind): string {
  switch (kind) {
    case "starch":
      return "var(--status-warn)";
    case "bend_rotate":
      return "var(--tone-purple-icon)";
    case "overlap":
      return "var(--tone-cyan-fg)";
    case "position":
      return "var(--status-ok)";
  }
}

interface StudioBodyProps {
  readonly scopeKey: string;
  readonly scopeLabel: string;
  readonly disabled: boolean;
}

function PuppetMeshDeformStudioBody({ scopeKey, scopeLabel, disabled }: StudioBodyProps) {
  const idPrefix = useId();
  const snapshot = usePuppetMeshSnapshot(scopeKey);
  const config = snapshot.config;

  const [selectedPinId, setSelectedPinId] = useState<string | null>(config.pins[0]?.id ?? null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState<string>("");
  const [colsDraft, setColsDraft] = useState<string>(String(config.gridCols));
  const [rowsDraft, setRowsDraft] = useState<string>(String(config.gridRows));
  const [jsonText, setJsonText] = useState<string>("");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const readerTokenRef = useRef(0);
  const activeReaderRef = useRef<ActiveReaderState | null>(null);
  const pendingBlobsRef = useRef<PendingBlobRevoke[]>([]);
  const prevScopeRef = useRef(scopeKey);
  const escapeUnregisterRef = useRef<(() => void) | null>(null);

  const evaluation = useMemo(() => evaluatePuppetMeshDeform(config), [config]);

  const activePin: PuppetPin | null = useMemo(() => {
    if (!selectedPinId) return config.pins[0] ?? null;
    return config.pins.find((p) => p.id === selectedPinId) ?? config.pins[0] ?? null;
  }, [config.pins, selectedPinId]);

  useEffect(() => {
    setColsDraft(String(config.gridCols));
    setRowsDraft(String(config.gridRows));
  }, [config.gridCols, config.gridRows]);

  useEffect(() => {
    setLabelDraft(activePin?.label ?? "");
  }, [activePin?.label]);

  const abortActiveReader = useCallback(() => {
    const active = activeReaderRef.current;
    if (!active) return;
    active.selfAborted = true;
    activeReaderRef.current = null;
    try {
      active.reader.abort();
    } catch {
      // Ignore abort exception if reader already completed
    }
  }, []);

  const releaseConfirmEscape = useCallback(() => {
    const unregister = escapeUnregisterRef.current;
    escapeUnregisterRef.current = null;
    unregister?.();
  }, []);

  const closeConfirmModal = useCallback(() => {
    releaseConfirmEscape();
    setConfirmAction(null);
  }, [releaseConfirmEscape]);

  const flushPendingBlobs = useCallback(() => {
    const items = pendingBlobsRef.current;
    pendingBlobsRef.current = [];
    for (const item of items) {
      clearTimeout(item.timerId);
      try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(item.url);
        }
      } catch {
        // Best-effort revoke cleanup
      }
    }
  }, []);

  // Scope transition cleanup
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      closeConfirmModal();
      setNotice(null);
      setInvalidField(null);
      setJsonText("");
      setSelectedPinId(config.pins[0]?.id ?? null);
    }
  }, [abortActiveReader, closeConfirmModal, config.pins, scopeKey]);

  // Disabled transition cleanup
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
      closeConfirmModal();
    }
  }, [abortActiveReader, closeConfirmModal, disabled]);

  // Register LIFO Escape handler strictly while confirm modal is open
  useEffect(() => {
    if (!confirmAction) {
      releaseConfirmEscape();
      return;
    }
    const unregister = registerModalEscapeHandler(() => {
      closeConfirmModal();
    });
    escapeUnregisterRef.current = unregister;
    return () => {
      releaseConfirmEscape();
    };
  }, [closeConfirmModal, confirmAction, releaseConfirmEscape]);

  // Unmount cleanup
  useEffect(() => {
    return () => {
      abortActiveReader();
      releaseConfirmEscape();
      flushPendingBlobs();
    };
  }, [abortActiveReader, flushPendingBlobs, releaseConfirmEscape]);

  const effectiveAlertMessage = notice?.tone === "error" ? notice.text : snapshot.alertMessage;
  const effectiveStatusMessage =
    !effectiveAlertMessage && notice?.tone === "info" ? notice.text : null;

  const commitConfig = (next: PuppetMeshConfig, infoText?: string): boolean => {
    if (disabled) return false;
    const res = commitPuppetMeshConfig(scopeKey, next);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "設定の更新に失敗しました。" });
      return false;
    }
    if (infoText) {
      setNotice({ tone: "info", text: infoText });
    } else if (notice?.tone === "error") {
      setNotice(null);
    }
    return true;
  };

  const handleSelectSample = (sampleId: PuppetSampleId) => {
    if (disabled || snapshot.quarantined) return;
    const spec = getSampleSpec(sampleId);
    const cloned = clonePuppetMeshConfig(spec.config);
    setInvalidField(null);
    if (commitConfig(cloned, `見本「${spec.label}」を適用しました。`)) {
      setSelectedPinId(cloned.pins[0]?.id ?? null);
    }
  };

  const handleGridDraftChange = (axis: "cols" | "rows", raw: string) => {
    if (disabled || snapshot.quarantined) return;
    if (axis === "cols") setColsDraft(raw);
    else setRowsDraft(raw);

    const parsed = parseStrictBoundedNumber(raw, PUPPET_GRID_MIN, PUPPET_GRID_MAX, true);
    const fieldKey = axis === "cols" ? "gridCols" : "gridRows";
    if (parsed === null) {
      setInvalidField(fieldKey);
      setNotice({
        tone: "error",
        text: `${axis === "cols" ? "横" : "縦"}分割数は${PUPPET_GRID_MIN}〜${PUPPET_GRID_MAX}の整数で入力してください。`,
      });
      return;
    }
    if (invalidField === fieldKey) setInvalidField(null);
    commitConfig({
      ...config,
      sampleId: null,
      gridCols: axis === "cols" ? parsed : config.gridCols,
      gridRows: axis === "rows" ? parsed : config.gridRows,
    });
  };

  const handleEasingChange = (easing: PuppetEasingId) => {
    if (disabled || snapshot.quarantined) return;
    commitConfig({ ...config, sampleId: null, easing });
  };

  const handleProgressChange = (raw: string) => {
    if (disabled || snapshot.quarantined) return;
    const parsed = parseStrictBoundedNumber(raw, PUPPET_PROGRESS_MIN, PUPPET_PROGRESS_MAX, false);
    if (parsed === null) {
      setInvalidField("progress");
      setNotice({
        tone: "error",
        text: `キーフレーム時刻は${PUPPET_PROGRESS_MIN}〜${PUPPET_PROGRESS_MAX}の数値で入力してください。`,
      });
      return;
    }
    if (invalidField === "progress") setInvalidField(null);
    commitConfig({ ...config, sampleId: null, timelineProgressPct: parsed });
  };

  const handleToggleDisplay = (
    key: "showRestMesh" | "showStarchHeatmap" | "showOverlapShading",
  ) => {
    if (disabled || snapshot.quarantined) return;
    commitConfig({ ...config, [key]: !config[key] });
  };

  const handleAddPin = () => {
    if (disabled || snapshot.quarantined) return;
    if (config.pins.length >= PUPPET_MAX_PINS) {
      setNotice({
        tone: "error",
        text: `ピンは最大${PUPPET_MAX_PINS}点まで追加できます。不要なピンを削除してください。`,
      });
      return;
    }
    const newPin = createDefaultPin(config.pins, "position");
    const nextPins = [...config.pins, newPin];
    if (
      commitConfig(
        { ...config, sampleId: null, pins: nextPins },
        `「${newPin.label}」を追加しました。`,
      )
    ) {
      setSelectedPinId(newPin.id);
    }
  };

  const handleUpdatePin = (pinId: string, patch: Partial<PuppetPin>, infoText?: string) => {
    if (disabled || snapshot.quarantined) return;
    const current = config.pins.find((p) => p.id === pinId);
    if (!current) return;
    if (current.locked && patch.locked !== false) {
      setNotice({
        tone: "error",
        text: "ロック中のピンは編集できません。ロックを解除してください。",
      });
      return;
    }
    const updated = sanitizeUpdatedPin(current, patch);
    const nextPins = config.pins.map((p) => (p.id === pinId ? updated : p));
    commitConfig({ ...config, sampleId: null, pins: nextPins }, infoText);
  };

  const handleLabelChange = (raw: string) => {
    if (!activePin || disabled || snapshot.quarantined) return;
    setLabelDraft(raw);
    if (activePin.locked) {
      setNotice({ tone: "error", text: "ロック中のピン名は変更できません。" });
      return;
    }
    const res = validatePinLabel(raw);
    if (!res.ok) {
      setInvalidField("pinLabel");
      setNotice({ tone: "error", text: res.error });
      return;
    }
    if (invalidField === "pinLabel") setInvalidField(null);
    handleUpdatePin(activePin.id, { label: res.value });
  };

  const handlePinNumberChange = (
    field:
      | "restX"
      | "restY"
      | "targetX"
      | "targetY"
      | "rotationDeg"
      | "scaleFactor"
      | "starchStrengthPct"
      | "overlapDepth"
      | "influenceRadius",
    raw: string,
    min: number,
    max: number,
    label: string,
  ) => {
    if (!activePin || disabled || snapshot.quarantined) return;
    if (activePin.locked) {
      setNotice({ tone: "error", text: "ロック中のピンは編集できません。" });
      return;
    }
    const parsed = parseStrictBoundedNumber(raw, min, max, false);
    if (parsed === null) {
      setInvalidField(field);
      setNotice({ tone: "error", text: `${label}は${min}〜${max}の数値で入力してください。` });
      return;
    }
    if (invalidField === field) setInvalidField(null);
    handleUpdatePin(activePin.id, { [field]: parsed });
  };

  const handleDeletePin = (pinId: string) => {
    if (disabled || snapshot.quarantined) return;
    const current = config.pins.find((p) => p.id === pinId);
    if (!current) return;
    if (current.locked) {
      setNotice({
        tone: "error",
        text: "ロック中のピンは削除できません。先にロックを解除してください。",
      });
      return;
    }
    const nextPins = config.pins.filter((p) => p.id !== pinId);
    if (
      commitConfig(
        { ...config, sampleId: null, pins: nextPins },
        `「${current.label}」を削除しました。`,
      )
    ) {
      setSelectedPinId(nextPins[0]?.id ?? null);
    }
  };

  const handleUndo = () => {
    if (disabled || snapshot.quarantined) return;
    const res = undoPuppetMesh(scopeKey);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "元に戻せませんでした。" });
      return;
    }
    if (res.changed) {
      setInvalidField(null);
      setNotice({ tone: "info", text: "1つ前の状態へ戻しました。" });
    }
  };

  const handleRedo = () => {
    if (disabled || snapshot.quarantined) return;
    const res = redoPuppetMesh(scopeKey);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "やり直せませんでした。" });
      return;
    }
    if (res.changed) {
      setInvalidField(null);
      setNotice({ tone: "info", text: "戻した変更をやり直しました。" });
    }
  };

  const triggerBlobExport = (
    content: string,
    mimeType: string,
    filename: string,
    formatLabel: string,
  ) => {
    if (disabled) return;
    let blobUrl: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    let scheduled = false;
    try {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        throw new Error("URL API unavailable");
      }
      const blob = new Blob([content], { type: mimeType });
      const created = URL.createObjectURL(blob);
      if (!isValidBlobUrl(created)) {
        try {
          if (typeof created === "string" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(created);
          }
        } catch {
          // Ignore invalid URL revoke error
        }
        throw new Error("Invalid blob URL");
      }
      blobUrl = created;
      anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();

      const capturedUrl = blobUrl;
      const timerId = setTimeout(() => {
        pendingBlobsRef.current = pendingBlobsRef.current.filter((p) => p.url !== capturedUrl);
        try {
          URL.revokeObjectURL(capturedUrl);
        } catch {
          // Ignore revoke failure
        }
      }, BLOB_REVOKE_DELAY_MS);
      pendingBlobsRef.current.push({ url: capturedUrl, timerId });
      scheduled = true;
      setNotice({ tone: "info", text: `${formatLabel}を書き出しました。` });
    } catch {
      if (blobUrl && !scheduled) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // Ignore revoke failure
        }
      }
      setNotice({
        tone: "error",
        text: `${formatLabel}の書き出しに失敗しました。ブラウザ環境を確認してください。`,
      });
    } finally {
      if (anchor?.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
    }
  };

  const handleExport = (format: "json" | "csv" | "md" | "svg") => {
    if (disabled) return;
    switch (format) {
      case "json":
        triggerBlobExport(
          exportPuppetMeshJson(config, scopeLabel),
          "application/json;charset=utf-8",
          "puppet-mesh-deform.json",
          "JSON 設定パック",
        );
        return;
      case "csv":
        triggerBlobExport(
          exportPuppetMeshCsv(config, scopeLabel),
          "text/csv;charset=utf-8",
          "puppet-mesh-deform.csv",
          "CSV レポート",
        );
        return;
      case "md":
        triggerBlobExport(
          exportPuppetMeshMarkdown(config, scopeLabel),
          "text/markdown;charset=utf-8",
          "puppet-mesh-deform.md",
          "Markdown レポート",
        );
        return;
      case "svg":
        triggerBlobExport(
          exportPuppetMeshSvg(config, scopeLabel),
          "image/svg+xml;charset=utf-8",
          "puppet-mesh-deform.svg",
          "SVG 比較図",
        );
        return;
    }
  };

  const processImportedText = (rawText: string) => {
    const stripped = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
    if (stripped.trim().length === 0) {
      setNotice({ tone: "error", text: "読み込んだファイルが空、または先頭記号のみです。" });
      return;
    }
    const utf8Bytes = measureUtf8Bytes(rawText);
    if (utf8Bytes > PUPPET_MESH_SINGLE_MAX_UTF8_BYTES) {
      setNotice({
        tone: "error",
        text: `JSONサイズが上限（${PUPPET_MESH_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
      });
      return;
    }
    const res = importPuppetMeshPackJson(rawText);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error });
      return;
    }
    setConfirmAction({
      kind: "import_json",
      title: "設定パックの読み込み確認",
      description: `ピン ${res.config.pins.length} 点・分割 ${res.config.gridCols}×${res.config.gridRows} の設定で現在の編集内容を置き換えますか？`,
      confirmLabel: "読み込んで適用",
      pendingConfig: res.config,
    });
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    // Always abort any in-flight reader BEFORE checking 0B or size limits
    abortActiveReader();
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled || snapshot.quarantined) return;

    if (file.size === 0) {
      setNotice({ tone: "error", text: "0 バイトの空ファイルは読み込めません。" });
      return;
    }
    if (file.size > PUPPET_MESH_SINGLE_MAX_UTF8_BYTES) {
      setNotice({
        tone: "error",
        text: `ファイルサイズが上限（${PUPPET_MESH_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
      });
      return;
    }

    const token = readerTokenRef.current + 1;
    readerTokenRef.current = token;
    const reader = new FileReader();
    const state: ActiveReaderState = { reader, token, selfAborted: false };
    activeReaderRef.current = state;

    reader.onload = () => {
      if (activeReaderRef.current?.token !== token || state.selfAborted) return;
      activeReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setNotice({ tone: "error", text: "ファイル内容を文字列として読み取れませんでした。" });
        return;
      }
      processImportedText(reader.result);
    };

    reader.onerror = () => {
      if (activeReaderRef.current?.token !== token || state.selfAborted) return;
      activeReaderRef.current = null;
      const errMsg = reader.error?.message?.trim();
      setNotice({
        tone: "error",
        text: errMsg
          ? `ファイルの読み込みに失敗しました（${errMsg}）。`
          : "ファイルの読み込みに失敗しました。",
      });
    };

    reader.onabort = () => {
      if (state.selfAborted) return;
      if (activeReaderRef.current?.token !== token) return;
      activeReaderRef.current = null;
      setNotice({ tone: "error", text: "ファイルの読み込みが外部要因により中断されました。" });
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (activeReaderRef.current?.token === token) {
        activeReaderRef.current = null;
      }
      setNotice({ tone: "error", text: "ファイルの読み込みを開始できませんでした。" });
    }
  };

  const handleImportFromTextarea = () => {
    if (disabled || snapshot.quarantined) return;
    processImportedText(jsonText);
  };

  const handleRequestReinitialize = () => {
    if (disabled || snapshot.quarantined) return;
    setConfirmAction({
      kind: "reinitialize",
      title: "スタジオの初期化確認",
      description:
        "現在のピン配置・メッシュ分割・時間軸設定を初期状態へ戻しますか？（元に戻すで復旧できます）",
      confirmLabel: "初期状態へ戻す",
    });
  };

  const handleRequestClearQuarantine = () => {
    if (disabled || !snapshot.quarantined) return;
    setConfirmAction({
      kind: "clear_quarantine",
      title: "隔離解除と復旧確認",
      description: "破損した保存データを解除し、このスタジオを初期状態で復旧しますか？",
      confirmLabel: "隔離を解除して復旧",
    });
  };

  const handleConfirmModal = () => {
    const action = confirmAction;
    if (!action || disabled) return;
    if (consumedConfirmActions.has(action)) return;
    consumedConfirmActions.add(action);
    closeConfirmModal();

    if (action.kind === "clear_quarantine") {
      const res = clearQuarantineAndReinitialize(scopeKey);
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error ?? "隔離解除に失敗しました。" });
        return;
      }
      setInvalidField(null);
      setNotice({ tone: "info", text: "隔離を解除し、初期状態へ復旧しました。" });
      return;
    }

    if (action.kind === "reinitialize") {
      const initial = createDefaultPuppetMeshConfig();
      if (commitConfig(initial, "スタジオを初期状態へ戻しました。")) {
        setInvalidField(null);
        setSelectedPinId(initial.pins[0]?.id ?? null);
      }
      return;
    }

    if (action.kind === "import_json" && action.pendingConfig) {
      if (commitConfig(action.pendingConfig, "設定パックを読み込みました。")) {
        setInvalidField(null);
        setJsonText("");
        setSelectedPinId(action.pendingConfig.pins[0]?.id ?? null);
      }
    }
  };

  const m = evaluation.metrics;
  const svgW = 240;
  const svgH = 180;
  const px = (x: number) => (Number.isFinite(x) ? (x * svgW).toFixed(1) : "0");
  const py = (y: number) => (Number.isFinite(y) ? (y * svgH).toFixed(1) : "0");

  return (
    <div
      data-testid="puppet-mesh-deform-body"
      className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
    >
      {/* Single exclusive notification area */}
      {effectiveAlertMessage ? (
        <div
          role="alert"
          data-testid="puppet-mesh-alert"
          className="break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {effectiveAlertMessage}
        </div>
      ) : effectiveStatusMessage ? (
        <div
          role="status"
          data-testid="puppet-mesh-status"
          className="break-words rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {effectiveStatusMessage}
        </div>
      ) : null}

      {/* Quarantine explicit recovery banner */}
      {snapshot.quarantined && (
        <div
          data-testid="puppet-mesh-quarantine-box"
          className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2 py-1.5"
        >
          <span className="break-words text-[10px] text-[var(--tone-amber-fg)]">
            隔離保護中のため通常編集・保存を一時停止しています。
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="puppet-mesh-clear-quarantine-btn"
            onClick={handleRequestClearQuarantine}
            onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, handleRequestClearQuarantine)}
            className={BTN_DANGER}
          >
            隔離を解除して復旧
          </button>
        </div>
      )}

      {/* Undo / Redo / Reinitialize bar */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled || snapshot.quarantined || !snapshot.canUndo}
            data-testid="puppet-mesh-undo-btn"
            onClick={handleUndo}
            onKeyDown={(e) =>
              handleGuardedButtonKeyDown(
                e,
                disabled || snapshot.quarantined || !snapshot.canUndo,
                handleUndo,
              )
            }
            className={BTN_NEUTRAL}
          >
            戻す ({snapshot.undoCount})
          </button>
          <button
            type="button"
            disabled={disabled || snapshot.quarantined || !snapshot.canRedo}
            data-testid="puppet-mesh-redo-btn"
            onClick={handleRedo}
            onKeyDown={(e) =>
              handleGuardedButtonKeyDown(
                e,
                disabled || snapshot.quarantined || !snapshot.canRedo,
                handleRedo,
              )
            }
            className={BTN_NEUTRAL}
          >
            進む ({snapshot.redoCount})
          </button>
        </div>
        <button
          type="button"
          disabled={disabled || snapshot.quarantined}
          data-testid="puppet-mesh-reinit-btn"
          onClick={handleRequestReinitialize}
          onKeyDown={(e) =>
            handleGuardedButtonKeyDown(
              e,
              disabled || snapshot.quarantined,
              handleRequestReinitialize,
            )
          }
          className={BTN_NEUTRAL}
        >
          初期状態へ戻す
        </button>
      </div>

      {/* 6 Sample Selector */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">用途別ポーズ見本</span>
          <span data-testid="puppet-mesh-active-sample" className="text-[var(--text-muted)]">
            {config.sampleId
              ? (PUPPET_SAMPLES.find((s) => s.id === config.sampleId)?.label ?? "手動調整")
              : "手動調整"}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {PUPPET_SAMPLES.map((sample) => {
            const selected = config.sampleId === sample.id;
            return (
              <button
                key={sample.id}
                type="button"
                disabled={disabled || snapshot.quarantined}
                aria-pressed={selected}
                data-testid={`puppet-mesh-sample-${sample.id}`}
                onClick={() => handleSelectSample(sample.id)}
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(e, disabled || snapshot.quarantined, () =>
                    handleSelectSample(sample.id),
                  )
                }
                className={`break-words text-left ${selected ? BTN_ACCENT : BTN_NEUTRAL}`}
              >
                {sample.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Realtime SVG Mesh Comparison Diagram */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">メッシュ変形比較図</span>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled || snapshot.quarantined}
              aria-pressed={config.showRestMesh}
              data-testid="puppet-mesh-toggle-rest"
              onClick={() => handleToggleDisplay("showRestMesh")}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, disabled || snapshot.quarantined, () =>
                  handleToggleDisplay("showRestMesh"),
                )
              }
              className={config.showRestMesh ? BTN_ACCENT : BTN_NEUTRAL}
            >
              元網目
            </button>
            <button
              type="button"
              disabled={disabled || snapshot.quarantined}
              aria-pressed={config.showStarchHeatmap}
              data-testid="puppet-mesh-toggle-starch"
              onClick={() => handleToggleDisplay("showStarchHeatmap")}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, disabled || snapshot.quarantined, () =>
                  handleToggleDisplay("showStarchHeatmap"),
                )
              }
              className={config.showStarchHeatmap ? BTN_ACCENT : BTN_NEUTRAL}
            >
              剛性図
            </button>
            <button
              type="button"
              disabled={disabled || snapshot.quarantined}
              aria-pressed={config.showOverlapShading}
              data-testid="puppet-mesh-toggle-overlap"
              onClick={() => handleToggleDisplay("showOverlapShading")}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, disabled || snapshot.quarantined, () =>
                  handleToggleDisplay("showOverlapShading"),
                )
              }
              className={config.showOverlapShading ? BTN_ACCENT : BTN_NEUTRAL}
            >
              重なり
            </button>
          </div>
        </div>
        <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
          <svg
            data-testid="puppet-mesh-svg"
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="block h-auto w-full"
            role="img"
            aria-label="パペット・メッシュ変形比較プレビュー"
          >
            <rect x="0" y="0" width={svgW} height={svgH} fill="var(--bg-canvas)" />
            {config.showRestMesh &&
              evaluation.triangles.map((tri) => {
                const a = evaluation.vertices[tri.v0];
                const b = evaluation.vertices[tri.v1];
                const c = evaluation.vertices[tri.v2];
                return (
                  <polygon
                    key={`rest-${tri.index}`}
                    points={`${px(a.restX)},${py(a.restY)} ${px(b.restX)},${py(b.restY)} ${px(c.restX)},${py(c.restY)}`}
                    fill="none"
                    stroke="var(--border-default)"
                    strokeWidth="0.7"
                    strokeDasharray="2 2"
                  />
                );
              })}
            {evaluation.sortedTriangles.map((tri) => {
              const a = evaluation.vertices[tri.v0];
              const b = evaluation.vertices[tri.v1];
              const c = evaluation.vertices[tri.v2];
              let fill = "var(--bg-surface)";
              let stroke = "var(--accent-focus)";
              if (tri.inverted) {
                fill = "var(--btn-danger-bg-hover)";
                stroke = "var(--status-danger)";
              } else if (config.showStarchHeatmap && tri.starchWeight >= 0.2) {
                fill = "var(--tone-amber-bg-strong)";
                stroke = "var(--status-warn)";
              } else if (config.showOverlapShading) {
                fill =
                  tri.overlapDepth > 20
                    ? "var(--tone-blue-bg-strong)"
                    : tri.overlapDepth < -20
                      ? "var(--bg-panel)"
                      : "var(--bg-surface)";
                stroke = tri.overlapDepth > 20 ? "var(--tone-cyan-fg)" : "var(--border-default)";
              }
              return (
                <polygon
                  key={`def-${tri.index}`}
                  data-tri-order={tri.drawOrder}
                  data-tri-depth={tri.overlapDepth}
                  points={`${px(a.x)},${py(a.y)} ${px(b.x)},${py(b.y)} ${px(c.x)},${py(c.y)}`}
                  fill={fill}
                  fillOpacity={0.78}
                  stroke={stroke}
                  strokeWidth="0.85"
                />
              );
            })}
            {evaluation.effectivePins.map((ep) => {
              const color = pinKindColorVar(ep.pin.kind);
              const isSelected = ep.pin.id === activePin?.id;
              return (
                <g key={ep.pin.id}>
                  <line
                    x1={px(ep.pin.restX)}
                    y1={py(ep.pin.restY)}
                    x2={px(ep.currentX)}
                    y2={py(ep.currentY)}
                    stroke={color}
                    strokeWidth="1.3"
                  />
                  <circle
                    cx={px(ep.pin.restX)}
                    cy={py(ep.pin.restY)}
                    r="2.4"
                    fill="var(--bg-canvas)"
                    stroke={color}
                    strokeWidth="1"
                  />
                  <circle
                    cx={px(ep.currentX)}
                    cy={py(ep.currentY)}
                    r={isSelected ? "5" : "3.8"}
                    fill={color}
                    stroke="var(--text-primary)"
                    strokeWidth={isSelected ? "1.6" : "1"}
                  />
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Deformation Quality Metrics Card */}
      <div
        data-testid="puppet-mesh-metrics"
        className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[10px]"
      >
        <div className="break-words text-[var(--text-secondary)]">
          網目:{" "}
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {m.vertexCount}点 / {m.triangleCount}面
          </span>
        </div>
        <div className="break-words text-[var(--text-secondary)]">
          最大変位:{" "}
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {m.maxDisplacementPct.toFixed(1)}%
          </span>
        </div>
        <div className="break-words text-[var(--text-secondary)]">
          平均歪み:{" "}
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {m.avgDistortionPct.toFixed(1)}%
          </span>
        </div>
        <div className="break-words text-[var(--text-secondary)]">
          面積保存:{" "}
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {m.areaRetentionPct.toFixed(1)}%
          </span>
        </div>
        <div className="break-words text-[var(--text-secondary)]">
          剛性保護:{" "}
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {m.starchProtectionPct.toFixed(1)}%
          </span>
        </div>
        <div className="break-words text-[var(--text-secondary)]">
          深度範囲:{" "}
          <span className="font-mono text-[var(--text-primary)] tabular-nums">
            {m.overlapDepthMin.toFixed(0)}〜{m.overlapDepthMax.toFixed(0)}
          </span>
        </div>
        <div
          data-testid="puppet-mesh-inverted-metric"
          className={`col-span-2 break-words rounded-[2px] border px-1.5 py-0.5 font-mono tabular-nums ${
            m.invertedTriangles > 0
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {m.invertedTriangles > 0
            ? `反転警告: ${m.invertedTriangles} 面が裏返っています`
            : "反転面なし: 0 面（正常）"}
        </div>
      </div>

      {/* Grid Density & Timeline Easing Controls */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <label
            htmlFor={`${idPrefix}-cols`}
            className="space-y-0.5 text-[10px] text-[var(--text-secondary)]"
          >
            <span>
              横分割 ({PUPPET_GRID_MIN}〜{PUPPET_GRID_MAX})
            </span>
            <input
              id={`${idPrefix}-cols`}
              type="number"
              min={PUPPET_GRID_MIN}
              max={PUPPET_GRID_MAX}
              step={1}
              value={colsDraft}
              disabled={disabled || snapshot.quarantined}
              aria-invalid={invalidField === "gridCols"}
              data-testid="puppet-mesh-grid-cols"
              onChange={(e) => handleGridDraftChange("cols", e.target.value)}
              className={INPUT_BASE}
            />
          </label>
          <label
            htmlFor={`${idPrefix}-rows`}
            className="space-y-0.5 text-[10px] text-[var(--text-secondary)]"
          >
            <span>
              縦分割 ({PUPPET_GRID_MIN}〜{PUPPET_GRID_MAX})
            </span>
            <input
              id={`${idPrefix}-rows`}
              type="number"
              min={PUPPET_GRID_MIN}
              max={PUPPET_GRID_MAX}
              step={1}
              value={rowsDraft}
              disabled={disabled || snapshot.quarantined}
              aria-invalid={invalidField === "gridRows"}
              data-testid="puppet-mesh-grid-rows"
              onChange={(e) => handleGridDraftChange("rows", e.target.value)}
              className={INPUT_BASE}
            />
          </label>
        </div>

        <label
          htmlFor={`${idPrefix}-easing`}
          className="block space-y-0.5 text-[10px] text-[var(--text-secondary)]"
        >
          <span>イージング方式</span>
          <select
            id={`${idPrefix}-easing`}
            value={config.easing}
            disabled={disabled || snapshot.quarantined}
            data-testid="puppet-mesh-easing-select"
            onChange={(e) => handleEasingChange(e.target.value as PuppetEasingId)}
            className="w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {PUPPET_EASING_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label
          htmlFor={`${idPrefix}-progress`}
          className="block space-y-0.5 text-[10px] text-[var(--text-secondary)]"
        >
          <div className="flex items-center justify-between gap-1">
            <span>キーフレーム時刻</span>
            <span className="font-mono text-[var(--text-primary)] tabular-nums">
              {config.timelineProgressPct}%（補間 {m.easedProgress.toFixed(2)}）
            </span>
          </div>
          <input
            id={`${idPrefix}-progress`}
            type="range"
            min={PUPPET_PROGRESS_MIN}
            max={PUPPET_PROGRESS_MAX}
            step={1}
            value={config.timelineProgressPct}
            disabled={disabled || snapshot.quarantined}
            aria-invalid={invalidField === "progress"}
            data-testid="puppet-mesh-progress-slider"
            onChange={(e) => handleProgressChange(e.target.value)}
            className="st-range w-full disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Puppet Pins List & Editor */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            操作ピン ({config.pins.length} / {PUPPET_MAX_PINS})
          </span>
          <button
            type="button"
            disabled={disabled || snapshot.quarantined}
            data-testid="puppet-mesh-add-pin-btn"
            onClick={handleAddPin}
            onKeyDown={(e) =>
              handleGuardedButtonKeyDown(e, disabled || snapshot.quarantined, handleAddPin)
            }
            className={BTN_ACCENT}
          >
            ピン追加
          </button>
        </div>

        <ul className="m-0 max-h-32 list-none space-y-1 overflow-y-auto p-0">
          {config.pins.map((pin) => {
            const isSelected = pin.id === activePin?.id;
            return (
              <li
                key={pin.id}
                className={`flex flex-wrap items-center justify-between gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)]"
                }`}
              >
                <button
                  type="button"
                  data-testid={`puppet-mesh-select-pin-${pin.id}`}
                  onClick={() => setSelectedPinId(pin.id)}
                  className="min-w-0 flex-1 break-words border border-transparent text-left text-[var(--text-primary)]"
                >
                  {pin.label}（{pinKindLabel(pin.kind)}）{pin.locked ? " [保護]" : ""}
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={disabled || snapshot.quarantined}
                    aria-pressed={pin.locked}
                    data-testid={`puppet-mesh-lock-pin-${pin.id}`}
                    onClick={() => handleUpdatePin(pin.id, { locked: !pin.locked })}
                    onKeyDown={(e) =>
                      handleGuardedButtonKeyDown(e, disabled || snapshot.quarantined, () =>
                        handleUpdatePin(pin.id, { locked: !pin.locked }),
                      )
                    }
                    className={pin.locked ? BTN_ACCENT : BTN_NEUTRAL}
                  >
                    {pin.locked ? "解除" : "保護"}
                  </button>
                  <button
                    type="button"
                    disabled={disabled || snapshot.quarantined || pin.locked}
                    data-testid={`puppet-mesh-del-pin-${pin.id}`}
                    onClick={() => handleDeletePin(pin.id)}
                    onKeyDown={(e) =>
                      handleGuardedButtonKeyDown(
                        e,
                        disabled || snapshot.quarantined || pin.locked,
                        () => handleDeletePin(pin.id),
                      )
                    }
                    className={BTN_DANGER}
                  >
                    削除
                  </button>
                </div>
              </li>
            );
          })}
        </ul>

        {activePin && (
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5 text-[10px]">
            <label
              htmlFor={`${idPrefix}-pin-label`}
              className="block space-y-0.5 text-[var(--text-secondary)]"
            >
              <span>ピン名</span>
              <input
                id={`${idPrefix}-pin-label`}
                type="text"
                value={labelDraft}
                disabled={disabled || snapshot.quarantined || activePin.locked}
                aria-invalid={invalidField === "pinLabel"}
                data-testid="puppet-mesh-pin-label"
                onChange={(e) => handleLabelChange(e.target.value)}
                className={INPUT_BASE}
              />
            </label>

            <label
              htmlFor={`${idPrefix}-pin-kind`}
              className="block space-y-0.5 text-[var(--text-secondary)]"
            >
              <span>ピン種別</span>
              <select
                id={`${idPrefix}-pin-kind`}
                value={activePin.kind}
                disabled={disabled || snapshot.quarantined || activePin.locked}
                data-testid="puppet-mesh-pin-kind"
                onChange={(e) =>
                  handleUpdatePin(activePin.id, { kind: e.target.value as PuppetPinKind })
                }
                className="w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {PUPPET_PIN_KIND_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label
                htmlFor={`${idPrefix}-target-x`}
                className="space-y-0.5 text-[var(--text-secondary)]"
              >
                <span>目標X (0〜1)</span>
                <input
                  id={`${idPrefix}-target-x`}
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={activePin.targetX}
                  disabled={disabled || snapshot.quarantined || activePin.locked}
                  aria-invalid={invalidField === "targetX"}
                  data-testid="puppet-mesh-pin-target-x"
                  onChange={(e) => handlePinNumberChange("targetX", e.target.value, 0, 1, "目標X")}
                  className={INPUT_BASE}
                />
              </label>
              <label
                htmlFor={`${idPrefix}-target-y`}
                className="space-y-0.5 text-[var(--text-secondary)]"
              >
                <span>目標Y (0〜1)</span>
                <input
                  id={`${idPrefix}-target-y`}
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={activePin.targetY}
                  disabled={disabled || snapshot.quarantined || activePin.locked}
                  aria-invalid={invalidField === "targetY"}
                  data-testid="puppet-mesh-pin-target-y"
                  onChange={(e) => handlePinNumberChange("targetY", e.target.value, 0, 1, "目標Y")}
                  className={INPUT_BASE}
                />
              </label>
              <label
                htmlFor={`${idPrefix}-rot`}
                className="space-y-0.5 text-[var(--text-secondary)]"
              >
                <span>回転角 (度)</span>
                <input
                  id={`${idPrefix}-rot`}
                  type="number"
                  min={PUPPET_ROTATION_MIN}
                  max={PUPPET_ROTATION_MAX}
                  step={1}
                  value={activePin.rotationDeg}
                  disabled={disabled || snapshot.quarantined || activePin.locked}
                  aria-invalid={invalidField === "rotationDeg"}
                  data-testid="puppet-mesh-pin-rotation"
                  onChange={(e) =>
                    handlePinNumberChange(
                      "rotationDeg",
                      e.target.value,
                      PUPPET_ROTATION_MIN,
                      PUPPET_ROTATION_MAX,
                      "回転角",
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label
                htmlFor={`${idPrefix}-scale`}
                className="space-y-0.5 text-[var(--text-secondary)]"
              >
                <span>倍率</span>
                <input
                  id={`${idPrefix}-scale`}
                  type="number"
                  min={PUPPET_SCALE_MIN}
                  max={PUPPET_SCALE_MAX}
                  step={0.05}
                  value={activePin.scaleFactor}
                  disabled={disabled || snapshot.quarantined || activePin.locked}
                  aria-invalid={invalidField === "scaleFactor"}
                  data-testid="puppet-mesh-pin-scale"
                  onChange={(e) =>
                    handlePinNumberChange(
                      "scaleFactor",
                      e.target.value,
                      PUPPET_SCALE_MIN,
                      PUPPET_SCALE_MAX,
                      "倍率",
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label
                htmlFor={`${idPrefix}-starch`}
                className="space-y-0.5 text-[var(--text-secondary)]"
              >
                <span>剛性強度 (%)</span>
                <input
                  id={`${idPrefix}-starch`}
                  type="number"
                  min={PUPPET_STARCH_MIN}
                  max={PUPPET_STARCH_MAX}
                  step={1}
                  value={activePin.starchStrengthPct}
                  disabled={disabled || snapshot.quarantined || activePin.locked}
                  aria-invalid={invalidField === "starchStrengthPct"}
                  data-testid="puppet-mesh-pin-starch"
                  onChange={(e) =>
                    handlePinNumberChange(
                      "starchStrengthPct",
                      e.target.value,
                      PUPPET_STARCH_MIN,
                      PUPPET_STARCH_MAX,
                      "剛性強度",
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
              <label
                htmlFor={`${idPrefix}-depth`}
                className="space-y-0.5 text-[var(--text-secondary)]"
              >
                <span>重なり深度</span>
                <input
                  id={`${idPrefix}-depth`}
                  type="number"
                  min={PUPPET_OVERLAP_MIN}
                  max={PUPPET_OVERLAP_MAX}
                  step={1}
                  value={activePin.overlapDepth}
                  disabled={disabled || snapshot.quarantined || activePin.locked}
                  aria-invalid={invalidField === "overlapDepth"}
                  data-testid="puppet-mesh-pin-depth"
                  onChange={(e) =>
                    handlePinNumberChange(
                      "overlapDepth",
                      e.target.value,
                      PUPPET_OVERLAP_MIN,
                      PUPPET_OVERLAP_MAX,
                      "重なり深度",
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>

            <label
              htmlFor={`${idPrefix}-radius`}
              className="block space-y-0.5 text-[var(--text-secondary)]"
            >
              <span>
                影響半径 ({PUPPET_RADIUS_MIN}〜{PUPPET_RADIUS_MAX})
              </span>
              <input
                id={`${idPrefix}-radius`}
                type="number"
                min={PUPPET_RADIUS_MIN}
                max={PUPPET_RADIUS_MAX}
                step={0.01}
                value={activePin.influenceRadius}
                disabled={disabled || snapshot.quarantined || activePin.locked}
                aria-invalid={invalidField === "influenceRadius"}
                data-testid="puppet-mesh-pin-radius"
                onChange={(e) =>
                  handlePinNumberChange(
                    "influenceRadius",
                    e.target.value,
                    PUPPET_RADIUS_MIN,
                    PUPPET_RADIUS_MAX,
                    "影響半径",
                  )
                }
                className={INPUT_BASE}
              />
            </label>
          </div>
        )}
      </div>

      {/* 4-Format Export & Strict JSON Import */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">
          書き出し・読み込み
        </div>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="puppet-mesh-export-json"
            onClick={() => handleExport("json")}
            onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, () => handleExport("json"))}
            className={BTN_NEUTRAL}
          >
            JSON 書出
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="puppet-mesh-export-csv"
            onClick={() => handleExport("csv")}
            onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, () => handleExport("csv"))}
            className={BTN_NEUTRAL}
          >
            CSV 書出
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="puppet-mesh-export-md"
            onClick={() => handleExport("md")}
            onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, () => handleExport("md"))}
            className={BTN_NEUTRAL}
          >
            Markdown 書出
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="puppet-mesh-export-svg"
            onClick={() => handleExport("svg")}
            onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, () => handleExport("svg"))}
            className={BTN_NEUTRAL}
          >
            SVG 書出
          </button>
        </div>

        <label
          htmlFor={`${idPrefix}-file`}
          className="block space-y-0.5 text-[10px] text-[var(--text-secondary)]"
        >
          <span>JSON ファイル読込 (上限 1 MiB)</span>
          <input
            id={`${idPrefix}-file`}
            type="file"
            accept=".json,application/json"
            disabled={disabled || snapshot.quarantined}
            data-testid="puppet-mesh-import-file"
            onChange={handleFileChange}
            className="block w-full text-[10px] text-[var(--text-secondary)] file:mr-1.5 file:rounded-[2px] file:border file:border-[var(--border-default)] file:bg-[var(--bg-panel)] file:px-1.5 file:py-0.5 file:text-[10px] file:text-[var(--text-primary)]"
          />
        </label>

        <textarea
          aria-label="JSON設定パック貼り付け欄"
          rows={2}
          value={jsonText}
          disabled={disabled || snapshot.quarantined}
          placeholder="書き出したJSON設定パックをここへ貼り付け"
          data-testid="puppet-mesh-import-textarea"
          onChange={(e) => setJsonText(e.target.value)}
          className={`${INPUT_BASE} resize-y font-mono`}
        />
        <button
          type="button"
          disabled={disabled || snapshot.quarantined}
          data-testid="puppet-mesh-import-apply-btn"
          onClick={handleImportFromTextarea}
          onKeyDown={(e) =>
            handleGuardedButtonKeyDown(
              e,
              disabled || snapshot.quarantined,
              handleImportFromTextarea,
            )
          }
          className={`w-full ${BTN_ACCENT}`}
        >
          貼り付けJSONを検証して読込
        </button>
      </div>

      {/* Confirmation Modal (LIFO Escape + WeakSet single-shot guard) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${idPrefix}-confirm-title`}
          data-testid="puppet-mesh-confirm-modal"
          className="space-y-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-popover)] p-2"
        >
          <div
            id={`${idPrefix}-confirm-title`}
            className="break-words text-[10px] font-semibold text-[var(--text-primary)]"
          >
            {confirmAction.title}
          </div>
          <p className="m-0 break-words text-[10px] text-[var(--text-secondary)]">
            {confirmAction.description}
          </p>
          <div className="flex flex-wrap justify-end gap-1">
            <button
              type="button"
              data-testid="puppet-mesh-confirm-cancel"
              onClick={closeConfirmModal}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, false, closeConfirmModal)}
              className={BTN_NEUTRAL}
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="puppet-mesh-confirm-ok"
              onClick={handleConfirmModal}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, handleConfirmModal)}
              className={confirmAction.kind === "clear_quarantine" ? BTN_DANGER : BTN_ACCENT}
            >
              {confirmAction.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Outer collapsible wrapper rendered at the bottom of LiquifyPanel.
 * When collapsed, renders zero storage reads/writes and zero inner controls.
 */
export function PuppetMeshDeformStudioPanel({
  projectId,
  layerName,
  disabled = false,
  defaultOpen = false,
}: PuppetMeshDeformStudioPanelProps) {
  const [open, setOpen] = useState<boolean>(defaultOpen);
  const scopeKey = buildPuppetScopeKey(projectId, layerName);
  const scopeLabel = layerName && layerName.trim().length > 0 ? layerName.trim() : "対象レイヤー";

  return (
    <details
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
      data-testid="puppet-mesh-deform-studio-details"
      className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      <summary
        data-testid="puppet-mesh-deform-studio-summary"
        className="flex cursor-pointer items-center justify-between gap-1 px-2 py-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <span className="break-words">パペット・メッシュ変形スタジオ</span>
        <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
          {open ? "展開中" : "折りたたみ"}
        </span>
      </summary>
      {open && (
        <PuppetMeshDeformStudioBody
          scopeKey={scopeKey}
          scopeLabel={scopeLabel}
          disabled={disabled}
        />
      )}
    </details>
  );
}
