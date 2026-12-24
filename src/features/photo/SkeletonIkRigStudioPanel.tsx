/**
 * 2D Skeleton Inverse Kinematics (IK) Rigging Studio Panel (Issue 1333).
 *
 * Integrated at the bottom of BoneDeformEvalPanel as a collapsed-by-default
 * <div> + <button aria-expanded> section (never wrapped in a native details element), so that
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
  addIkBone,
  buildIkAngleLimitArcs,
  buildIkBonePolygons,
  cloneIkRigConfig,
  createDefaultIkRigConfig,
  exportIkRigCsv,
  exportIkRigJson,
  exportIkRigMarkdown,
  exportIkRigSvg,
  getIkSampleSpec,
  IK_ANGLE_MAX,
  IK_ANGLE_MIN,
  IK_BONE_LENGTH_MAX,
  IK_BONE_LENGTH_MIN,
  IK_COORD_MAX,
  IK_COORD_MIN,
  IK_EASING_OPTIONS,
  IK_ITERATIONS_MAX,
  IK_ITERATIONS_MIN,
  IK_MAX_BONES,
  IK_MIN_BONES,
  IK_PCT_MAX,
  IK_PCT_MIN,
  IK_POLE_OPTIONS,
  IK_SAMPLES,
  IK_SINGLE_MAX_UTF8_BYTES,
  IK_SOLVER_OPTIONS,
  IK_STRETCH_MAX,
  IK_STRETCH_MIN,
  IK_SVG_HEIGHT,
  IK_SVG_WIDTH,
  type IkEasingId,
  type IkPoleDirection,
  type IkRigConfig,
  type IkSampleId,
  type IkSolverMode,
  importIkRigPackJson,
  measureUtf8Bytes,
  removeIkBone,
  solveSkeletonIkRig,
  updateIkBone,
  validateBoneLabel,
} from "./skeletonIkRigEngine";
import {
  buildIkScopeKey,
  clearIkQuarantineAndReinitialize,
  commitIkRigConfig,
  redoIkRig,
  undoIkRig,
  useIkRigSnapshot,
} from "./skeletonIkRigStore";

export interface SkeletonIkRigStudioPanelProps {
  readonly projectId: string | null;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

interface ConfirmAction {
  readonly kind: "reinitialize" | "clear_quarantine" | "import_json";
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingConfig?: IkRigConfig;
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

const BTN_BASE =
  "rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const BTN_NEUTRAL = `${BTN_BASE} border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]`;
const BTN_ACCENT = `${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] enabled:hover:bg-[var(--bg-hover)]`;
const BTN_DANGER = `${BTN_BASE} border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)]`;
const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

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

function isImeEvent(event: KeyboardEvent<HTMLButtonElement>): boolean {
  if (isImeComposingKeyEvent(event)) return true;
  const native = event.nativeEvent as { keyCode?: number; isComposing?: boolean } | undefined;
  return Boolean(native?.isComposing || native?.keyCode === 229);
}

function handleGuardedButtonKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  blocked: boolean,
  onActivate?: () => void,
): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  if (isImeEvent(event) || event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }
  if (blocked || event.currentTarget.disabled) {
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

function formatMetric(value: number, digits: number, suffix = ""): string {
  if (!Number.isFinite(value)) return "—";
  const safe = Object.is(value, -0) ? 0 : value;
  return `${safe.toFixed(digits)}${suffix}`;
}

export function SkeletonIkRigStudioPanel({
  projectId,
  disabled = false,
  defaultOpen = false,
}: SkeletonIkRigStudioPanelProps) {
  const idPrefix = useId();
  const scopeKey = buildIkScopeKey(projectId);
  const scopeLabel =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : "既定作品";

  // Reading snapshot performs zero localStorage.setItem calls while collapsed
  const snapshot = useIkRigSnapshot(scopeKey);
  const config = snapshot.config;
  const lockedScope = snapshot.quarantined;
  const editBlocked = disabled || lockedScope;

  const [open, setOpen] = useState<boolean>(defaultOpen);
  const [selectedBoneId, setSelectedBoneId] = useState<string | null>(config.bones[0]?.id ?? null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [jsonText, setJsonText] = useState<string>("");

  // Numeric/label draft strings for strict onChange validation & onBlur recovery
  const [targetXDraft, setTargetXDraft] = useState<string>(String(config.targetX));
  const [targetYDraft, setTargetYDraft] = useState<string>(String(config.targetY));
  const [poseBXDraft, setPoseBXDraft] = useState<string>(String(config.poseBTargetX));
  const [poseBYDraft, setPoseBYDraft] = useState<string>(String(config.poseBTargetY));
  const [iterDraft, setIterDraft] = useState<string>(String(config.maxIterations));
  const [stretchDraft, setStretchDraft] = useState<string>(String(config.maxStretchRatio));
  const [boneLabelDraft, setBoneLabelDraft] = useState<string>(config.bones[0]?.label ?? "");
  const [boneLenDraft, setBoneLenDraft] = useState<string>(String(config.bones[0]?.lengthPx ?? 60));
  const [boneFkDraft, setBoneFkDraft] = useState<string>(String(config.bones[0]?.fkAngleDeg ?? 0));
  const [boneMinDraft, setBoneMinDraft] = useState<string>(
    String(config.bones[0]?.minAngleDeg ?? -120),
  );
  const [boneMaxDraft, setBoneMaxDraft] = useState<string>(
    String(config.bones[0]?.maxAngleDeg ?? 120),
  );

  const activeReaderRef = useRef<ActiveReaderState | null>(null);
  const readerTokenSeqRef = useRef<number>(0);
  const pendingBlobsRef = useRef<Set<PendingBlobRevoke>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevScopeKeyRef = useRef<string>(scopeKey);
  const confirmActionRef = useRef<ConfirmAction | null>(confirmAction);
  confirmActionRef.current = confirmAction;

  const selectedBone = useMemo(() => {
    return config.bones.find((b) => b.id === selectedBoneId) ?? config.bones[0] ?? null;
  }, [config.bones, selectedBoneId]);

  const solution = useMemo(() => solveSkeletonIkRig(config), [config]);
  const limitArcs = useMemo(() => buildIkAngleLimitArcs(config, solution), [config, solution]);
  const bonePolygons = useMemo(() => buildIkBonePolygons(solution), [solution]);

  const abortActiveReader = useCallback(() => {
    const active = activeReaderRef.current;
    if (!active) return;
    active.selfAborted = true;
    activeReaderRef.current = null;
    try {
      active.reader.abort();
    } catch {
      // Ignore already-completed reader abort errors
    }
  }, []);

  const flushPendingBlobs = useCallback(() => {
    for (const item of pendingBlobsRef.current) {
      clearTimeout(item.timerId);
      try {
        URL.revokeObjectURL(item.url);
      } catch {
        // Ignore revoke failure during cleanup
      }
    }
    pendingBlobsRef.current.clear();
  }, []);

  // Abort reader & flush delayed blob revokes on unmount
  useEffect(() => {
    return () => {
      abortActiveReader();
      flushPendingBlobs();
    };
  }, [abortActiveReader, flushPendingBlobs]);

  // Abort reader when disabled or collapsed or quarantined
  useEffect(() => {
    if (disabled || !open || lockedScope) {
      abortActiveReader();
    }
  }, [disabled, open, lockedScope, abortActiveReader]);

  // Close body-only confirm modals on collapse; KEEP clear_quarantine modal visible!
  const handleToggleOpen = useCallback(() => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (!nextOpen) {
      abortActiveReader();
      const cur = confirmActionRef.current;
      if (cur && cur.kind !== "clear_quarantine") {
        setConfirmAction(null);
      }
    }
  }, [open, abortActiveReader]);

  // Sync drafts whenever selected config / bone changes
  useEffect(() => {
    setTargetXDraft(String(config.targetX));
    setTargetYDraft(String(config.targetY));
    setPoseBXDraft(String(config.poseBTargetX));
    setPoseBYDraft(String(config.poseBTargetY));
    setIterDraft(String(config.maxIterations));
    setStretchDraft(String(config.maxStretchRatio));
  }, [
    config.targetX,
    config.targetY,
    config.poseBTargetX,
    config.poseBTargetY,
    config.maxIterations,
    config.maxStretchRatio,
  ]);

  useEffect(() => {
    if (selectedBone) {
      setBoneLabelDraft(selectedBone.label);
      setBoneLenDraft(String(selectedBone.lengthPx));
      setBoneFkDraft(String(selectedBone.fkAngleDeg));
      setBoneMinDraft(String(selectedBone.minAngleDeg));
      setBoneMaxDraft(String(selectedBone.maxAngleDeg));
    }
  }, [selectedBone]);

  // Strict projectId isolation: never carry over notice/alert/draft/modal/reader across projects
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    abortActiveReader();
    setNotice(null);
    setInvalidField(null);
    setConfirmAction(null);
    setJsonText("");
    setTargetXDraft(String(config.targetX));
    setTargetYDraft(String(config.targetY));
    setPoseBXDraft(String(config.poseBTargetX));
    setPoseBYDraft(String(config.poseBTargetY));
    setIterDraft(String(config.maxIterations));
    setStretchDraft(String(config.maxStretchRatio));
    const firstBone = config.bones[0] ?? null;
    setSelectedBoneId(firstBone?.id ?? null);
    if (firstBone) {
      setBoneLabelDraft(firstBone.label);
      setBoneLenDraft(String(firstBone.lengthPx));
      setBoneFkDraft(String(firstBone.fkAngleDeg));
      setBoneMinDraft(String(firstBone.minAngleDeg));
      setBoneMaxDraft(String(firstBone.maxAngleDeg));
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, [scopeKey, abortActiveReader, config]);

  // Register Escape handler ONLY while confirm modal is open (LIFO)
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  const clearInvalidNotice = useCallback(
    (fieldName: string, resetDraft: () => void) => {
      resetDraft();
      if (invalidField === fieldName) {
        setInvalidField(null);
        setNotice(null);
      }
    },
    [invalidField],
  );

  const commitConfig = useCallback(
    (next: IkRigConfig, okMessage?: string): boolean => {
      if (editBlocked) return false;
      const res = commitIkRigConfig(scopeKey, next);
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error ?? "設定の保存に失敗しました。" });
        return false;
      }
      setInvalidField(null);
      if (res.changed && okMessage) {
        setNotice({ tone: "info", text: okMessage });
      }
      return true;
    },
    [editBlocked, scopeKey],
  );

  const handleApplySample = (sampleId: IkSampleId) => {
    if (editBlocked) return;
    const spec = getIkSampleSpec(sampleId);
    if (commitConfig(cloneIkRigConfig(spec.config), `見本「${spec.label}」を適用しました。`)) {
      setSelectedBoneId(spec.config.bones[0]?.id ?? null);
    }
  };

  const handleUndo = () => {
    if (editBlocked) return;
    const res = undoIkRig(scopeKey);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "元に戻せませんでした。" });
      return;
    }
    if (res.changed) {
      setInvalidField(null);
      setNotice({ tone: "info", text: "直前の状態へ戻しました。" });
    }
  };

  const handleRedo = () => {
    if (editBlocked) return;
    const res = redoIkRig(scopeKey);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "やり直せませんでした。" });
      return;
    }
    if (res.changed) {
      setInvalidField(null);
      setNotice({ tone: "info", text: "操作をやり直しました。" });
    }
  };

  const handleAddBone = () => {
    if (editBlocked) return;
    const res = addIkBone(config);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error });
      return;
    }
    if (commitConfig(res.config, "ボーンを追加しました。")) {
      setSelectedBoneId(res.addedId);
    }
  };

  const handleRemoveBone = () => {
    if (editBlocked || !selectedBone) return;
    const res = removeIkBone(config, selectedBone.id);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error });
      return;
    }
    if (commitConfig(res.config, `ボーン「${selectedBone.label}」を削除しました。`)) {
      setSelectedBoneId(res.config.bones[0]?.id ?? null);
    }
  };

  const openReinitializeConfirm = () => {
    if (editBlocked) return;
    setConfirmAction({
      kind: "reinitialize",
      title: "IKリグ設定を初期化",
      description: `作品「${scopeLabel}」のIKリグ設定を既定の見本へ戻します。よろしいですか？`,
      confirmLabel: "初期化する",
    });
  };

  const openClearQuarantineConfirm = () => {
    if (disabled || !lockedScope) return;
    setConfirmAction({
      kind: "clear_quarantine",
      title: "隔離を解除して初期化",
      description: `作品「${scopeLabel}」の破損・隔離データを解除し、既定のIKリグ設定へ復旧します。よろしいですか？`,
      confirmLabel: "解除して初期化",
    });
  };

  const closeConfirmModal = useCallback(() => {
    setConfirmAction(null);
  }, []);

  const handleConfirmModal = () => {
    const action = confirmActionRef.current;
    if (!action) return;
    if (action.kind === "clear_quarantine") {
      if (disabled) return;
    } else if (editBlocked) {
      return;
    }
    if (consumedConfirmActions.has(action)) return;
    consumedConfirmActions.add(action);

    if (action.kind === "clear_quarantine") {
      const res = clearIkQuarantineAndReinitialize(scopeKey);
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error ?? "隔離解除に失敗しました。" });
        // Re-issue a fresh action token so user can retry after rollback
        setConfirmAction({ ...action });
        return;
      }
      setConfirmAction(null);
      setInvalidField(null);
      setNotice({ tone: "info", text: "隔離を解除し、既定設定へ復旧しました。" });
      return;
    }

    if (action.kind === "reinitialize") {
      const res = commitIkRigConfig(scopeKey, createDefaultIkRigConfig());
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error ?? "初期化に失敗しました。" });
        setConfirmAction({ ...action });
        return;
      }
      setConfirmAction(null);
      setInvalidField(null);
      setNotice({ tone: "info", text: "既定のIKリグ設定へ初期化しました。" });
      return;
    }

    if (action.kind === "import_json" && action.pendingConfig) {
      const res = commitIkRigConfig(scopeKey, action.pendingConfig);
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error ?? "JSON設定の適用に失敗しました。" });
        setConfirmAction({ ...action });
        return;
      }
      setSelectedBoneId(action.pendingConfig.bones[0]?.id ?? null);
      setJsonText("");
      setConfirmAction(null);
      setInvalidField(null);
      setNotice({ tone: "info", text: "JSONパックを読み込みました。" });
    }
  };

  const handleExport = (format: "json" | "csv" | "markdown" | "svg") => {
    if (disabled) return;
    let content = "";
    let mime = "text/plain;charset=utf-8";
    let filename = "skeleton-ik-rig.txt";
    try {
      if (format === "json") {
        content = exportIkRigJson(config, scopeLabel);
        mime = "application/json;charset=utf-8";
        filename = "skeleton-ik-rig.json";
      } else if (format === "csv") {
        content = exportIkRigCsv(config, scopeLabel);
        mime = "text/csv;charset=utf-8";
        filename = "skeleton-ik-rig.csv";
      } else if (format === "markdown") {
        content = exportIkRigMarkdown(config, scopeLabel);
        mime = "text/markdown;charset=utf-8";
        filename = "skeleton-ik-rig.md";
      } else {
        content = exportIkRigSvg(config, scopeLabel);
        mime = "image/svg+xml;charset=utf-8";
        filename = "skeleton-ik-rig.svg";
      }
    } catch {
      setNotice({ tone: "error", text: "書き出しデータの生成に失敗しました。" });
      return;
    }

    let url = "";
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
    } catch {
      setNotice({ tone: "error", text: "書き出しURLの作成に失敗しました。" });
      return;
    }

    if (!isValidBlobUrl(url)) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore invalid URL revoke failure
      }
      setNotice({ tone: "error", text: "書き出しURLが不正のため中断しました。" });
      return;
    }

    let anchor: HTMLAnchorElement | null = null;
    let clickedOk = false;
    try {
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      clickedOk = true;
    } catch {
      setNotice({ tone: "error", text: "ファイルの書き出し実行に失敗しました。" });
    } finally {
      if (anchor) {
        try {
          anchor.remove();
        } catch {
          // Ignore remove error
        }
      }
      if (!clickedOk) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke error
        }
      } else {
        const entry: PendingBlobRevoke = {
          url,
          timerId: setTimeout(() => {
            pendingBlobsRef.current.delete(entry);
            try {
              URL.revokeObjectURL(entry.url);
            } catch {
              // Ignore delayed revoke error
            }
          }, BLOB_REVOKE_DELAY_MS),
        };
        pendingBlobsRef.current.add(entry);
      }
    }

    if (clickedOk) {
      setNotice({ tone: "info", text: `${filename} を書き出しました。` });
    }
  };

  const handleImportText = () => {
    if (editBlocked) return;
    const raw = jsonText;
    if (raw.length === 0) {
      setNotice({ tone: "error", text: "取り込むJSON文字列を入力してください。" });
      return;
    }
    const res = importIkRigPackJson(raw);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error });
      return;
    }
    setConfirmAction({
      kind: "import_json",
      title: "JSONパックを読み込む",
      description: `ボーン ${res.config.bones.length} 本の設定で作品「${scopeLabel}」を上書きします。よろしいですか？`,
      confirmLabel: "読み込む",
      pendingConfig: res.config,
    });
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.target;
    const file = inputEl.files?.[0] ?? null;
    // Always abort any active reader BEFORE 0B / size-limit validation!
    abortActiveReader();

    const resetInput = () => {
      try {
        inputEl.value = "";
      } catch {
        // Ignore input value reset error
      }
    };

    if (editBlocked || !file) {
      resetInput();
      return;
    }

    if (file.size === 0) {
      resetInput();
      setNotice({ tone: "error", text: "空のファイル（0 B）は読み込めません。" });
      return;
    }

    if (file.size > IK_SINGLE_MAX_UTF8_BYTES) {
      resetInput();
      setNotice({
        tone: "error",
        text: `ファイルサイズが上限（${IK_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
      });
      return;
    }

    const token = ++readerTokenSeqRef.current;
    const reader = new FileReader();
    const state: ActiveReaderState = { reader, token, selfAborted: false };
    activeReaderRef.current = state;

    reader.onload = () => {
      if (activeReaderRef.current?.token !== token || state.selfAborted) return;
      activeReaderRef.current = null;
      const result = reader.result;
      if (typeof result !== "string") {
        setNotice({ tone: "error", text: "読込結果が文字列ではないため中断しました。" });
        return;
      }
      if (measureUtf8Bytes(result) > IK_SINGLE_MAX_UTF8_BYTES) {
        setNotice({
          tone: "error",
          text: `復号後のJSONサイズが上限（${IK_SINGLE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
        });
        return;
      }
      if (result.replace(/^\uFEFF/, "").trim().length === 0) {
        setNotice({ tone: "error", text: "BOMのみまたは空のJSONファイルは読み込めません。" });
        return;
      }
      const res = importIkRigPackJson(result);
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error });
        return;
      }
      setConfirmAction({
        kind: "import_json",
        title: "ファイルからJSONパックを読み込む",
        description: `ボーン ${res.config.bones.length} 本の設定で作品「${scopeLabel}」を上書きします。よろしいですか？`,
        confirmLabel: "読み込む",
        pendingConfig: res.config,
      });
    };

    reader.onerror = () => {
      if (activeReaderRef.current?.token !== token || state.selfAborted) return;
      activeReaderRef.current = null;
      setNotice({ tone: "error", text: "ファイルの読み込みに失敗しました。" });
    };

    reader.onabort = () => {
      if (state.selfAborted || activeReaderRef.current?.token !== token) return;
      activeReaderRef.current = null;
      setNotice({ tone: "error", text: "ファイルの読み込みが外部要因で中断されました。" });
    };

    resetInput();
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (activeReaderRef.current?.token === token) {
        activeReaderRef.current = null;
      }
      setNotice({ tone: "error", text: "ファイル読込の開始に失敗しました。" });
    }
  };

  const applyBoundedNumeric = (
    field: string,
    raw: string,
    min: number,
    max: number,
    integerOnly: boolean,
    label: string,
    onValid: (num: number) => void,
    setDraft: (v: string) => void,
  ) => {
    setDraft(raw);
    const parsed = parseStrictBoundedNumber(raw, min, max, integerOnly);
    if (parsed === null) {
      setInvalidField(field);
      setNotice({
        tone: "error",
        text: `${label}は ${min}〜${max} の${integerOnly ? "整数" : "数値"}で入力してください。`,
      });
      return;
    }
    onValid(parsed);
  };

  const showQuarantineConfirm = confirmAction?.kind === "clear_quarantine";
  const showBodyConfirm = Boolean(confirmAction && confirmAction.kind !== "clear_quarantine");

  // Single role="alert" invariant across the entire studio:
  // While quarantined, the quarantine banner owns the sole role="alert".
  const noticeRole: "alert" | "status" =
    notice?.tone === "error" && !lockedScope ? "alert" : "status";

  return (
    <div
      data-testid="skeleton-ik-rig-panel"
      className="flex min-w-0 flex-col gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-primary)]"
    >
      {/* Always-accessible toggle button (no native details wrapper so quarantine banner/modal stay visible) */}
      <button
        type="button"
        data-testid="skeleton-ik-rig-toggle"
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        onClick={handleToggleOpen}
        onKeyDown={(e) => handleGuardedButtonKeyDown(e, false, handleToggleOpen)}
        className="flex w-full min-w-0 items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-left text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
      >
        <span className="min-w-0 break-words">2DスケルトンIKリギング</span>
        <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)]">
          {open ? "閉じる" : "開く"}
        </span>
      </button>

      {/* Quarantine banner is ALWAYS visible even while collapsed */}
      {lockedScope && (
        <div
          role="alert"
          data-testid="skeleton-ik-quarantine-banner"
          className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 break-words leading-snug">
            {snapshot.alertMessage ?? "保存データが破損しているため隔離中です。"}
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="skeleton-ik-quarantine-clear-btn"
            onClick={openClearQuarantineConfirm}
            onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, openClearQuarantineConfirm)}
            className={`w-full ${BTN_DANGER}`}
          >
            隔離を解除して初期化
          </button>
        </div>
      )}

      {/* Quarantine clear confirm modal stays visible & operable even while collapsed */}
      {showQuarantineConfirm && confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${idPrefix}-qconfirm-title`}
          data-testid="skeleton-ik-confirm-modal"
          className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-popover)] p-2 text-[10px]"
        >
          <div
            id={`${idPrefix}-qconfirm-title`}
            className="min-w-0 break-words font-semibold text-[var(--text-primary)]"
          >
            {confirmAction.title}
          </div>
          <p className="m-0 min-w-0 break-words text-[var(--text-secondary)]">
            {confirmAction.description}
          </p>
          <div className="flex flex-wrap justify-end gap-1">
            <button
              type="button"
              data-testid="skeleton-ik-confirm-cancel"
              onClick={closeConfirmModal}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, false, closeConfirmModal)}
              className={BTN_NEUTRAL}
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="skeleton-ik-confirm-ok"
              onClick={handleConfirmModal}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, disabled, handleConfirmModal)}
              className={BTN_DANGER}
            >
              {confirmAction.confirmLabel}
            </button>
          </div>
        </div>
      )}

      {/* Transient notice (when quarantined, rendered with role="status" to keep single role="alert") */}
      {notice && !open && lockedScope && (
        <div
          role={noticeRole}
          data-testid="skeleton-ik-notice"
          className="min-w-0 break-words rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)]"
        >
          {notice.text}
        </div>
      )}

      {open && (
        <div
          id={`${idPrefix}-body`}
          data-testid="skeleton-ik-rig-body"
          className="flex min-w-0 flex-col gap-2"
        >
          {notice && (
            <div
              role={noticeRole}
              data-testid="skeleton-ik-notice"
              className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] ${
                notice.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* Undo / Redo / Reset */}
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              data-testid="skeleton-ik-undo-btn"
              disabled={editBlocked || !snapshot.canUndo}
              onClick={handleUndo}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, editBlocked || !snapshot.canUndo, handleUndo)
              }
              className={BTN_NEUTRAL}
            >
              戻す ({snapshot.undoCount})
            </button>
            <button
              type="button"
              data-testid="skeleton-ik-redo-btn"
              disabled={editBlocked || !snapshot.canRedo}
              onClick={handleRedo}
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, editBlocked || !snapshot.canRedo, handleRedo)
              }
              className={BTN_NEUTRAL}
            >
              やり直し ({snapshot.redoCount})
            </button>
            <button
              type="button"
              data-testid="skeleton-ik-reset-btn"
              disabled={editBlocked}
              onClick={openReinitializeConfirm}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, editBlocked, openReinitializeConfirm)}
              className={BTN_DANGER}
            >
              初期化
            </button>
          </div>

          {/* 6 Character Rig Samples */}
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              リグ見本 (6種)
            </span>
            <div className="grid grid-cols-2 gap-1">
              {IK_SAMPLES.map((sample) => {
                const active = config.sampleId === sample.id;
                return (
                  <button
                    key={sample.id}
                    type="button"
                    data-testid={`skeleton-ik-sample-${sample.id}`}
                    disabled={editBlocked}
                    onClick={() => handleApplySample(sample.id)}
                    onKeyDown={(e) =>
                      handleGuardedButtonKeyDown(e, editBlocked, () => handleApplySample(sample.id))
                    }
                    className={`min-w-0 break-words leading-snug ${active ? BTN_ACCENT : BTN_NEUTRAL}`}
                  >
                    {sample.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live SVG Skeleton Preview */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
            <svg
              viewBox={`0 0 ${IK_SVG_WIDTH} ${IK_SVG_HEIGHT}`}
              data-testid="skeleton-ik-svg-preview"
              role="img"
              aria-label="2DスケルトンIKリアルタイム姿勢図"
              className="block h-auto w-full rounded-[2px] bg-[var(--bg-canvas)]"
            >
              <rect
                x="0.5"
                y="0.5"
                width={IK_SVG_WIDTH - 1}
                height={IK_SVG_HEIGHT - 1}
                fill="none"
                stroke="var(--border-subtle)"
              />
              {config.showReachCircle && (
                <circle
                  cx={config.rootX}
                  cy={config.rootY}
                  r={solution.metrics.totalChainLengthPx}
                  fill="none"
                  stroke="var(--accent-focus)"
                  strokeDasharray="4 4"
                  strokeWidth="1"
                />
              )}
              <line
                x1={config.targetX}
                y1={config.targetY}
                x2={config.poseBTargetX}
                y2={config.poseBTargetY}
                stroke="var(--text-muted)"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              {limitArcs.map((arc) => (
                <path
                  key={arc.id}
                  d={arc.d}
                  fill={arc.clamped ? "var(--btn-danger-bg)" : "var(--tone-amber-bg)"}
                  stroke={arc.clamped ? "var(--status-danger)" : "var(--status-warn)"}
                  strokeWidth="1"
                />
              ))}
              {config.showFkGhost && solution.fkJoints.length >= 2 && (
                <polyline
                  points={solution.fkJoints
                    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                    .join(" ")}
                  fill="none"
                  stroke="var(--text-muted)"
                  strokeDasharray="5 3"
                  strokeWidth="2"
                />
              )}
              {bonePolygons.map((poly) =>
                poly.points ? (
                  <polygon
                    key={poly.id}
                    points={poly.points}
                    fill={
                      poly.clamped
                        ? "var(--btn-danger-bg)"
                        : poly.locked
                          ? "var(--tone-amber-bg)"
                          : "var(--tone-blue-bg)"
                    }
                    stroke={
                      poly.clamped
                        ? "var(--status-danger)"
                        : poly.locked
                          ? "var(--status-warn)"
                          : "var(--accent-focus)"
                    }
                    strokeWidth="1.5"
                  />
                ) : null,
              )}
              {solution.joints.map((pt, idx) => {
                const jointKey =
                  idx === 0 ? "joint-root" : `joint-end-${solution.bones[idx - 1]?.id ?? "tip"}`;
                return (
                  <circle
                    key={jointKey}
                    cx={pt.x}
                    cy={pt.y}
                    r={idx === 0 ? 4.5 : 3.5}
                    fill={
                      idx === 0
                        ? "var(--status-ok)"
                        : idx === solution.joints.length - 1
                          ? "var(--accent-focus)"
                          : "var(--text-primary)"
                    }
                    stroke="var(--bg-canvas)"
                    strokeWidth="1"
                  />
                );
              })}
              <circle
                cx={solution.effectiveTarget.x}
                cy={solution.effectiveTarget.y}
                r="7"
                fill="none"
                stroke="var(--status-danger)"
                strokeWidth="1.5"
              />
              <line
                x1={solution.effectiveTarget.x - 10}
                y1={solution.effectiveTarget.y}
                x2={solution.effectiveTarget.x + 10}
                y2={solution.effectiveTarget.y}
                stroke="var(--status-danger)"
                strokeWidth="1.2"
              />
              <line
                x1={solution.effectiveTarget.x}
                y1={solution.effectiveTarget.y - 10}
                x2={solution.effectiveTarget.x}
                y2={solution.effectiveTarget.y + 10}
                stroke="var(--status-danger)"
                strokeWidth="1.2"
              />
            </svg>

            {/* Display toggles */}
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                data-testid="skeleton-ik-toggle-fk-ghost"
                disabled={editBlocked}
                onClick={() =>
                  commitConfig({ ...cloneIkRigConfig(config), showFkGhost: !config.showFkGhost })
                }
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(e, editBlocked, () =>
                    commitConfig({
                      ...cloneIkRigConfig(config),
                      showFkGhost: !config.showFkGhost,
                    }),
                  )
                }
                className={config.showFkGhost ? BTN_ACCENT : BTN_NEUTRAL}
              >
                FK比較
              </button>
              <button
                type="button"
                data-testid="skeleton-ik-toggle-limits"
                disabled={editBlocked}
                onClick={() =>
                  commitConfig({
                    ...cloneIkRigConfig(config),
                    showAngleLimits: !config.showAngleLimits,
                  })
                }
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(e, editBlocked, () =>
                    commitConfig({
                      ...cloneIkRigConfig(config),
                      showAngleLimits: !config.showAngleLimits,
                    }),
                  )
                }
                className={config.showAngleLimits ? BTN_ACCENT : BTN_NEUTRAL}
              >
                制限弧
              </button>
              <button
                type="button"
                data-testid="skeleton-ik-toggle-reach"
                disabled={editBlocked}
                onClick={() =>
                  commitConfig({
                    ...cloneIkRigConfig(config),
                    showReachCircle: !config.showReachCircle,
                  })
                }
                onKeyDown={(e) =>
                  handleGuardedButtonKeyDown(e, editBlocked, () =>
                    commitConfig({
                      ...cloneIkRigConfig(config),
                      showReachCircle: !config.showReachCircle,
                    }),
                  )
                }
                className={config.showReachCircle ? BTN_ACCENT : BTN_NEUTRAL}
              >
                到達圏
              </button>
            </div>
          </div>

          {/* Metrics Grid */}
          <div
            data-testid="skeleton-ik-metrics"
            className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] tabular-nums"
          >
            <div className="min-w-0 break-words text-[var(--text-secondary)]">
              誤差:{" "}
              <span
                data-testid="skeleton-ik-metric-error"
                className="font-semibold text-[var(--text-primary)]"
              >
                {formatMetric(solution.metrics.endEffectorErrorPx, 2, "px")}
              </span>
            </div>
            <div className="min-w-0 break-words text-[var(--text-secondary)]">
              総長:{" "}
              <span className="font-semibold text-[var(--text-primary)]">
                {formatMetric(solution.metrics.totalChainLengthPx, 1, "px")}
              </span>
            </div>
            <div className="min-w-0 break-words text-[var(--text-secondary)]">
              伸縮:{" "}
              <span
                data-testid="skeleton-ik-metric-stretch"
                className="font-semibold text-[var(--text-primary)]"
              >
                {formatMetric(solution.metrics.effectiveStretchRatio, 2, "x")}
              </span>
            </div>
            <div className="min-w-0 break-words text-[var(--text-secondary)]">
              制限ヒット:{" "}
              <span
                data-testid="skeleton-ik-metric-clamped"
                className="font-semibold text-[var(--text-primary)]"
              >
                {solution.metrics.clampedJointCount}件
              </span>
            </div>
            <div className="min-w-0 break-words text-[var(--text-secondary)]">
              反復:{" "}
              <span className="font-semibold text-[var(--text-primary)]">
                {solution.metrics.iterationsUsed}回
              </span>
            </div>
            <div className="min-w-0 break-words text-[var(--text-secondary)]">
              FK乖離:{" "}
              <span className="font-semibold text-[var(--text-primary)]">
                {formatMetric(solution.metrics.fkIkTipDeltaPx, 1, "px")}
              </span>
            </div>
          </div>

          {/* Solver & Pole Direction */}
          <div className="grid grid-cols-2 gap-1">
            <div className="flex min-w-0 flex-col gap-1">
              <label
                htmlFor={`${idPrefix}-solver`}
                className="text-[10px] text-[var(--text-secondary)]"
              >
                ソルバ
              </label>
              <select
                id={`${idPrefix}-solver`}
                data-testid="skeleton-ik-solver-select"
                disabled={editBlocked}
                value={config.solverMode}
                onChange={(e) =>
                  commitConfig({
                    ...cloneIkRigConfig(config),
                    sampleId: null,
                    solverMode: e.target.value as IkSolverMode,
                  })
                }
                className={INPUT_BASE}
              >
                {IK_SOLVER_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label
                htmlFor={`${idPrefix}-pole`}
                className="text-[10px] text-[var(--text-secondary)]"
              >
                ポール曲げ方向
              </label>
              <select
                id={`${idPrefix}-pole`}
                data-testid="skeleton-ik-pole-select"
                disabled={editBlocked}
                value={config.poleDirection}
                onChange={(e) =>
                  commitConfig({
                    ...cloneIkRigConfig(config),
                    sampleId: null,
                    poleDirection: e.target.value as IkPoleDirection,
                  })
                }
                className={INPUT_BASE}
              >
                {IK_POLE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Target & Pose B coordinates */}
          <div className="grid grid-cols-2 gap-1">
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>目標X</span>
              <input
                type="number"
                data-testid="skeleton-ik-target-x"
                disabled={editBlocked}
                value={targetXDraft}
                onChange={(e) =>
                  applyBoundedNumeric(
                    "targetX",
                    e.target.value,
                    IK_COORD_MIN,
                    IK_COORD_MAX,
                    false,
                    "目標X",
                    (num) => commitConfig({ ...cloneIkRigConfig(config), targetX: num }),
                    setTargetXDraft,
                  )
                }
                onBlur={() =>
                  clearInvalidNotice("targetX", () => setTargetXDraft(String(config.targetX)))
                }
                className={INPUT_BASE}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>目標Y</span>
              <input
                type="number"
                data-testid="skeleton-ik-target-y"
                disabled={editBlocked}
                value={targetYDraft}
                onChange={(e) =>
                  applyBoundedNumeric(
                    "targetY",
                    e.target.value,
                    IK_COORD_MIN,
                    IK_COORD_MAX,
                    false,
                    "目標Y",
                    (num) => commitConfig({ ...cloneIkRigConfig(config), targetY: num }),
                    setTargetYDraft,
                  )
                }
                onBlur={() =>
                  clearInvalidNotice("targetY", () => setTargetYDraft(String(config.targetY)))
                }
                className={INPUT_BASE}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>ポーズBX</span>
              <input
                type="number"
                data-testid="skeleton-ik-poseb-x"
                disabled={editBlocked}
                value={poseBXDraft}
                onChange={(e) =>
                  applyBoundedNumeric(
                    "poseBTargetX",
                    e.target.value,
                    IK_COORD_MIN,
                    IK_COORD_MAX,
                    false,
                    "ポーズBX",
                    (num) => commitConfig({ ...cloneIkRigConfig(config), poseBTargetX: num }),
                    setPoseBXDraft,
                  )
                }
                onBlur={() =>
                  clearInvalidNotice("poseBTargetX", () =>
                    setPoseBXDraft(String(config.poseBTargetX)),
                  )
                }
                className={INPUT_BASE}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>ポーズBY</span>
              <input
                type="number"
                data-testid="skeleton-ik-poseb-y"
                disabled={editBlocked}
                value={poseBYDraft}
                onChange={(e) =>
                  applyBoundedNumeric(
                    "poseBTargetY",
                    e.target.value,
                    IK_COORD_MIN,
                    IK_COORD_MAX,
                    false,
                    "ポーズBY",
                    (num) => commitConfig({ ...cloneIkRigConfig(config), poseBTargetY: num }),
                    setPoseBYDraft,
                  )
                }
                onBlur={() =>
                  clearInvalidNotice("poseBTargetY", () =>
                    setPoseBYDraft(String(config.poseBTargetY)),
                  )
                }
                className={INPUT_BASE}
              />
            </label>
          </div>

          {/* FK/IK Blend & Pose Morph */}
          <div className="flex min-w-0 flex-col gap-1">
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="flex justify-between gap-1">
                <span>FK/IKブレンド</span>
                <span className="font-mono text-[var(--text-primary)] tabular-nums">
                  {config.fkIkBlendPct}%
                </span>
              </span>
              <input
                type="range"
                data-testid="skeleton-ik-blend-slider"
                min={IK_PCT_MIN}
                max={IK_PCT_MAX}
                step={1}
                disabled={editBlocked}
                value={config.fkIkBlendPct}
                onChange={(e) => {
                  const val = parseStrictBoundedNumber(
                    e.target.value,
                    IK_PCT_MIN,
                    IK_PCT_MAX,
                    false,
                  );
                  if (val !== null) {
                    commitConfig({ ...cloneIkRigConfig(config), fkIkBlendPct: val });
                  }
                }}
                className="st-range w-full"
              />
            </label>

            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="flex justify-between gap-1">
                <span>ポーズ進行度</span>
                <span className="font-mono text-[var(--text-primary)] tabular-nums">
                  {config.poseMorphPct}%
                </span>
              </span>
              <input
                type="range"
                data-testid="skeleton-ik-morph-slider"
                min={IK_PCT_MIN}
                max={IK_PCT_MAX}
                step={1}
                disabled={editBlocked}
                value={config.poseMorphPct}
                onChange={(e) => {
                  const val = parseStrictBoundedNumber(
                    e.target.value,
                    IK_PCT_MIN,
                    IK_PCT_MAX,
                    false,
                  );
                  if (val !== null) {
                    commitConfig({ ...cloneIkRigConfig(config), poseMorphPct: val });
                  }
                }}
                className="st-range w-full"
              />
            </label>

            <div className="grid grid-cols-2 gap-1">
              <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>補間イージング</span>
                <select
                  data-testid="skeleton-ik-easing-select"
                  disabled={editBlocked}
                  value={config.easing}
                  onChange={(e) =>
                    commitConfig({
                      ...cloneIkRigConfig(config),
                      easing: e.target.value as IkEasingId,
                    })
                  }
                  className={INPUT_BASE}
                >
                  {IK_EASING_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>最大反復</span>
                <input
                  type="number"
                  data-testid="skeleton-ik-iterations-input"
                  disabled={editBlocked}
                  value={iterDraft}
                  onChange={(e) =>
                    applyBoundedNumeric(
                      "maxIterations",
                      e.target.value,
                      IK_ITERATIONS_MIN,
                      IK_ITERATIONS_MAX,
                      true,
                      "最大反復回数",
                      (num) => commitConfig({ ...cloneIkRigConfig(config), maxIterations: num }),
                      setIterDraft,
                    )
                  }
                  onBlur={() =>
                    clearInvalidNotice("maxIterations", () =>
                      setIterDraft(String(config.maxIterations)),
                    )
                  }
                  className={INPUT_BASE}
                />
              </label>
            </div>
          </div>

          {/* Stretch controls */}
          <div className="grid grid-cols-2 items-end gap-1">
            <button
              type="button"
              data-testid="skeleton-ik-stretch-toggle"
              disabled={editBlocked}
              onClick={() =>
                commitConfig({
                  ...cloneIkRigConfig(config),
                  allowStretch: !config.allowStretch,
                })
              }
              onKeyDown={(e) =>
                handleGuardedButtonKeyDown(e, editBlocked, () =>
                  commitConfig({
                    ...cloneIkRigConfig(config),
                    allowStretch: !config.allowStretch,
                  }),
                )
              }
              className={config.allowStretch ? BTN_ACCENT : BTN_NEUTRAL}
            >
              伸縮: {config.allowStretch ? "許可" : "無効"}
            </button>
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>最大伸縮倍率</span>
              <input
                type="number"
                step={0.1}
                data-testid="skeleton-ik-stretch-ratio"
                disabled={editBlocked}
                value={stretchDraft}
                onChange={(e) =>
                  applyBoundedNumeric(
                    "maxStretchRatio",
                    e.target.value,
                    IK_STRETCH_MIN,
                    IK_STRETCH_MAX,
                    false,
                    "最大ストレッチ倍率",
                    (num) => commitConfig({ ...cloneIkRigConfig(config), maxStretchRatio: num }),
                    setStretchDraft,
                  )
                }
                onBlur={() =>
                  clearInvalidNotice("maxStretchRatio", () =>
                    setStretchDraft(String(config.maxStretchRatio)),
                  )
                }
                className={INPUT_BASE}
              />
            </label>
          </div>

          {/* Bone Chain Editor */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="font-semibold text-[var(--text-secondary)]">
                ボーン一覧 ({config.bones.length}/{IK_MAX_BONES})
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  data-testid="skeleton-ik-bone-add"
                  disabled={editBlocked || config.bones.length >= IK_MAX_BONES}
                  onClick={handleAddBone}
                  onKeyDown={(e) =>
                    handleGuardedButtonKeyDown(
                      e,
                      editBlocked || config.bones.length >= IK_MAX_BONES,
                      handleAddBone,
                    )
                  }
                  className={BTN_ACCENT}
                >
                  追加
                </button>
                <button
                  type="button"
                  data-testid="skeleton-ik-bone-remove"
                  disabled={editBlocked || config.bones.length <= IK_MIN_BONES}
                  onClick={handleRemoveBone}
                  onKeyDown={(e) =>
                    handleGuardedButtonKeyDown(
                      e,
                      editBlocked || config.bones.length <= IK_MIN_BONES,
                      handleRemoveBone,
                    )
                  }
                  className={BTN_DANGER}
                >
                  削除
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1">
              {config.bones.map((b) => {
                const active = selectedBone?.id === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    data-testid={`skeleton-ik-bone-select-${b.id}`}
                    onClick={() => setSelectedBoneId(b.id)}
                    onKeyDown={(e) =>
                      handleGuardedButtonKeyDown(e, false, () => setSelectedBoneId(b.id))
                    }
                    className={`min-w-0 break-words leading-snug ${active ? BTN_ACCENT : BTN_NEUTRAL}`}
                  >
                    {b.label}
                    {b.locked ? " [固定]" : ""}
                  </button>
                );
              })}
            </div>

            {selectedBone && (
              <div className="flex min-w-0 flex-col gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                <div className="grid grid-cols-2 items-end gap-1">
                  <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>ラベル</span>
                    <input
                      type="text"
                      data-testid="skeleton-ik-bone-label"
                      disabled={editBlocked}
                      value={boneLabelDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setBoneLabelDraft(raw);
                        const res = validateBoneLabel(raw);
                        if (!res.ok) {
                          setInvalidField("boneLabel");
                          setNotice({ tone: "error", text: res.error });
                          return;
                        }
                        const upd = updateIkBone(config, selectedBone.id, { label: res.value });
                        if (upd.ok) commitConfig(upd.config);
                      }}
                      onBlur={() =>
                        clearInvalidNotice("boneLabel", () => setBoneLabelDraft(selectedBone.label))
                      }
                      className={INPUT_BASE}
                    />
                  </label>
                  <button
                    type="button"
                    data-testid="skeleton-ik-bone-lock"
                    disabled={editBlocked}
                    onClick={() => {
                      const upd = updateIkBone(config, selectedBone.id, {
                        locked: !selectedBone.locked,
                      });
                      if (upd.ok) commitConfig(upd.config);
                    }}
                    onKeyDown={(e) =>
                      handleGuardedButtonKeyDown(e, editBlocked, () => {
                        const upd = updateIkBone(config, selectedBone.id, {
                          locked: !selectedBone.locked,
                        });
                        if (upd.ok) commitConfig(upd.config);
                      })
                    }
                    className={selectedBone.locked ? BTN_ACCENT : BTN_NEUTRAL}
                  >
                    {selectedBone.locked ? "ロック解除" : "関節ロック"}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1">
                  <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>長さ (px)</span>
                    <input
                      type="number"
                      data-testid="skeleton-ik-bone-length"
                      disabled={editBlocked}
                      value={boneLenDraft}
                      onChange={(e) =>
                        applyBoundedNumeric(
                          "boneLen",
                          e.target.value,
                          IK_BONE_LENGTH_MIN,
                          IK_BONE_LENGTH_MAX,
                          false,
                          "ボーン長",
                          (num) => {
                            const upd = updateIkBone(config, selectedBone.id, { lengthPx: num });
                            if (upd.ok) commitConfig(upd.config);
                          },
                          setBoneLenDraft,
                        )
                      }
                      onBlur={() =>
                        clearInvalidNotice("boneLen", () =>
                          setBoneLenDraft(String(selectedBone.lengthPx)),
                        )
                      }
                      className={INPUT_BASE}
                    />
                  </label>
                  <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>FK角度 (°)</span>
                    <input
                      type="number"
                      data-testid="skeleton-ik-bone-fk"
                      disabled={editBlocked}
                      value={boneFkDraft}
                      onChange={(e) =>
                        applyBoundedNumeric(
                          "boneFk",
                          e.target.value,
                          IK_ANGLE_MIN,
                          IK_ANGLE_MAX,
                          false,
                          "FK角度",
                          (num) => {
                            const upd = updateIkBone(config, selectedBone.id, { fkAngleDeg: num });
                            if (upd.ok) commitConfig(upd.config);
                          },
                          setBoneFkDraft,
                        )
                      }
                      onBlur={() =>
                        clearInvalidNotice("boneFk", () =>
                          setBoneFkDraft(String(selectedBone.fkAngleDeg)),
                        )
                      }
                      className={INPUT_BASE}
                    />
                  </label>
                  <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>最小角度 (°)</span>
                    <input
                      type="number"
                      data-testid="skeleton-ik-bone-min"
                      disabled={editBlocked}
                      value={boneMinDraft}
                      onChange={(e) =>
                        applyBoundedNumeric(
                          "boneMin",
                          e.target.value,
                          IK_ANGLE_MIN,
                          IK_ANGLE_MAX,
                          false,
                          "最小角度",
                          (num) => {
                            const upd = updateIkBone(config, selectedBone.id, { minAngleDeg: num });
                            if (!upd.ok) {
                              setInvalidField("boneMin");
                              setNotice({ tone: "error", text: upd.error });
                              return;
                            }
                            commitConfig(upd.config);
                          },
                          setBoneMinDraft,
                        )
                      }
                      onBlur={() =>
                        clearInvalidNotice("boneMin", () =>
                          setBoneMinDraft(String(selectedBone.minAngleDeg)),
                        )
                      }
                      className={INPUT_BASE}
                    />
                  </label>
                  <label className="flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>最大角度 (°)</span>
                    <input
                      type="number"
                      data-testid="skeleton-ik-bone-max"
                      disabled={editBlocked}
                      value={boneMaxDraft}
                      onChange={(e) =>
                        applyBoundedNumeric(
                          "boneMax",
                          e.target.value,
                          IK_ANGLE_MIN,
                          IK_ANGLE_MAX,
                          false,
                          "最大角度",
                          (num) => {
                            const upd = updateIkBone(config, selectedBone.id, { maxAngleDeg: num });
                            if (!upd.ok) {
                              setInvalidField("boneMax");
                              setNotice({ tone: "error", text: upd.error });
                              return;
                            }
                            commitConfig(upd.config);
                          },
                          setBoneMaxDraft,
                        )
                      }
                      onBlur={() =>
                        clearInvalidNotice("boneMax", () =>
                          setBoneMaxDraft(String(selectedBone.maxAngleDeg)),
                        )
                      }
                      className={INPUT_BASE}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* 4-Format Export */}
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              書き出し (4形式)
            </span>
            <div className="grid grid-cols-4 gap-1">
              {(["json", "csv", "markdown", "svg"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`skeleton-ik-export-${fmt}`}
                  disabled={disabled}
                  onClick={() => handleExport(fmt)}
                  onKeyDown={(e) =>
                    handleGuardedButtonKeyDown(e, disabled, () => handleExport(fmt))
                  }
                  className={BTN_NEUTRAL}
                >
                  {fmt === "markdown" ? "MD" : fmt.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {/* Safe JSON Pack Import */}
          <div className="flex min-w-0 flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              JSONパック読込
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="IKリグJSONファイルを選択"
              data-testid="skeleton-ik-file-input"
              disabled={editBlocked}
              onChange={handleFileChange}
              className="w-full min-w-0 text-[10px] text-[var(--text-secondary)]"
            />
            <textarea
              rows={2}
              data-testid="skeleton-ik-import-textarea"
              aria-label="IKリグJSON貼り付け欄"
              placeholder="JSONパックを貼り付け"
              disabled={editBlocked}
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              className={`${INPUT_BASE} resize-none font-mono`}
            />
            <button
              type="button"
              data-testid="skeleton-ik-import-btn"
              disabled={editBlocked}
              onClick={handleImportText}
              onKeyDown={(e) => handleGuardedButtonKeyDown(e, editBlocked, handleImportText)}
              className={`w-full ${BTN_ACCENT}`}
            >
              貼り付けJSONを検証して読込
            </button>
          </div>

          {/* Body-only Confirm Modal (auto-closed on collapse) */}
          {showBodyConfirm && confirmAction && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${idPrefix}-confirm-title`}
              data-testid="skeleton-ik-confirm-modal"
              className="flex min-w-0 flex-col gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-popover)] p-2 text-[10px]"
            >
              <div
                id={`${idPrefix}-confirm-title`}
                className="min-w-0 break-words font-semibold text-[var(--text-primary)]"
              >
                {confirmAction.title}
              </div>
              <p className="m-0 min-w-0 break-words text-[var(--text-secondary)]">
                {confirmAction.description}
              </p>
              <div className="flex flex-wrap justify-end gap-1">
                <button
                  type="button"
                  data-testid="skeleton-ik-confirm-cancel"
                  onClick={closeConfirmModal}
                  onKeyDown={(e) => handleGuardedButtonKeyDown(e, false, closeConfirmModal)}
                  className={BTN_NEUTRAL}
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  disabled={editBlocked}
                  data-testid="skeleton-ik-confirm-ok"
                  onClick={handleConfirmModal}
                  onKeyDown={(e) => handleGuardedButtonKeyDown(e, editBlocked, handleConfirmModal)}
                  className={BTN_ACCENT}
                >
                  {confirmAction.confirmLabel}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
