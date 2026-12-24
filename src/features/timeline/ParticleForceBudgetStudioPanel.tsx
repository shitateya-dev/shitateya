/**
 * Collapsible Physical Particle Force Field & 60fps Overdraw Budget Studio Panel (Issue #1389).
 *
 * UI / A11y / Security invariants:
 * - Collapsed by default (ZERO localStorage setItem/removeItem while collapsed).
 * - Quarantine / top-level / quarantine-key corruption banner & recovery confirm modal ALWAYS visible
 *   even when parent `disabled={true}` or parent ParticleLayerPanel is collapsed
 *   (confirm/mutation buttons disabled; Cancel/Escape remain usable).
 * - Single exclusive `role="alert"` + `role="status"`.
 * - `useId()` wiring for `aria-controls`, `aria-invalid`, and `aria-describedby`.
 * - Confirm modal same-batch double-fire prevention (`WeakSet<object>` kept until close, released on close)
 *   + `disabledRef` double guard + `onCloseRef` + backdrop `onMouseDown` target check.
 * - LIFO Escape stack via `registerModalEscapeHandler` (ZERO `window.addEventListener("keydown")`).
 * - `FileReader` generation token + pre-abort `selectedFile` stash + `WeakSet<FileReader>` self-abort
 *   + synchronous `projectId` match + abort on protected transition + `onload` re-check.
 * - `blob:` 3-point validation (including `origin === "null"` strict `^blob:null\/`) + `try/finally`
 *   + never revokes invalid URL + never overwrites existing alert + unmount cleanup.
 * - Both-side button & `<select>` guards + IME/repeat/modifier non-block (`preventDefault()` never called,
 *   `blockedKeyTargetRef` + `consumeBlockedKeyClick` on both button `onClick` and `<select>` `onChange`,
 *   NO button `onKeyUp` clear, cleared on `blur` / `pointerdown`).
 * - Strictly uses `src/styles/theme.css` CSS variables (no hardcoded colors, no `<10px`, no dim opacity).
 */

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Redo2,
  ShieldAlert,
  Sparkles,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  BLEND_MODE_LABELS,
  BLEND_MODES,
  EMITTER_SHAPE_LABELS,
  EMITTER_SHAPES,
  type EmitterShape,
  evaluateParticleForceBudget,
  exportParticleForceCsv,
  exportParticleForceMarkdown,
  exportParticleForcePackJson,
  MAX_LABEL_LENGTH,
  PARTICLE_FORCE_MAX_PACK_BYTES,
  PARTICLE_VFX_SAMPLES,
  type ParticleBlendMode,
  type ParticleForceBudgetConfig,
  type ParticleSvgTheme,
  type ParticleVfxSampleId,
  renderParticleBudgetCurveSvg,
  renderParticleFieldSvg,
  VERDICT_LABELS_JA,
} from "./particleForceBudgetEngine";
import {
  particleForceBudgetActions,
  resolveParticleForceProjectKey,
  useParticleForceBudgetStore,
} from "./particleForceBudgetStore";

export interface ParticleForceBudgetStudioPanelProps {
  readonly projectId?: string | null;
  readonly disabled?: boolean;
  readonly storage?: Storage | null;
  readonly defaultOpen?: boolean;
}

type RecoveryModalKind = "scope_quarantine" | "quarantine_corrupted" | "top_level_corrupted";

const BLOB_REVOKE_GRACE_MS = 1_500;
const DISABLED_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const CONTROL_BASE_CLS =
  "w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]";

const ACTION_BTN_CLS = `inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLS}`;

function isProtectedKeyboardEvent(event: KeyboardEvent<HTMLElement>): boolean {
  if (isImeComposingStudioKey(event.nativeEvent)) return true;
  if (event.repeat) return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  return false;
}

function readActiveTheme(): ParticleSvgTheme {
  try {
    if (typeof document !== "undefined") {
      return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    }
  } catch {
    // Ignore in SSR
  }
  return "dark";
}

function isValidSameOriginBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length <= 5) return false;
  if (/\s/.test(url)) return false;
  if (!url.startsWith("blob:")) return false;
  if (url === "blob:") return false;
  try {
    if (typeof window === "undefined" || !window.location) {
      return url.startsWith("blob:null/");
    }
    const origin = window.location.origin;
    if (!origin || origin === "null") {
      return url.startsWith("blob:null/");
    }
    return url.startsWith(`blob:${origin}/`);
  } catch {
    return false;
  }
}

interface NumericFieldSpec {
  readonly key: Exclude<keyof ParticleForceBudgetConfig, "label" | "emitterShape" | "blendMode">;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: string;
}

const NUMERIC_FIELDS: readonly NumericFieldSpec[] = [
  { key: "emitRatePerSec", label: "発生レート", min: 1, max: 10000, step: 10, unit: "粒/s" },
  { key: "lifetimeSec", label: "粒子寿命", min: 0.2, max: 15, step: 0.1, unit: "s" },
  { key: "initialSpeedPxPerSec", label: "初速", min: 0, max: 2000, step: 10, unit: "px/s" },
  { key: "coneSpreadDeg", label: "放出角幅", min: 0, max: 360, step: 5, unit: "°" },
  { key: "particleSizePx", label: "開始サイズ", min: 1, max: 400, step: 1, unit: "px" },
  { key: "endSizeScale", label: "末期倍率", min: 0, max: 3, step: 0.1, unit: "x" },
  { key: "gravityYPxPerSec2", label: "重力 Y", min: -2000, max: 2000, step: 10, unit: "px/s²" },
  { key: "windXPxPerSec2", label: "横風 X", min: -2000, max: 2000, step: 10, unit: "px/s²" },
  { key: "airDrag", label: "空気抵抗", min: 0, max: 5, step: 0.1, unit: "1/s" },
  { key: "turbulenceAmp", label: "乱流振幅", min: 0, max: 500, step: 5, unit: "px/s²" },
  { key: "previewTimeSec", label: "観測時刻", min: 0, max: 15, step: 0.1, unit: "s" },
  { key: "seed", label: "シード", min: 1, max: 999999, step: 1, unit: "整数" },
];

export function ParticleForceBudgetStudioPanel({
  projectId = null,
  disabled = false,
  storage,
  defaultOpen = false,
}: ParticleForceBudgetStudioPanelProps) {
  const baseId = useId();
  const panelBodyId = `${baseId}-body`;
  const alertId = `${baseId}-alert`;
  const labelInputId = `${baseId}-label`;
  const sampleSelectId = `${baseId}-sample`;
  const emitterSelectId = `${baseId}-emitter`;
  const blendSelectId = `${baseId}-blend`;
  const importInputId = `${baseId}-import`;

  const snap = useParticleForceBudgetStore(projectId, storage);
  const projectKey = resolveParticleForceProjectKey(projectId);

  const [open, setOpen] = useState(defaultOpen);
  const [svgTheme, setSvgTheme] = useState<ParticleSvgTheme>(readActiveTheme);
  const [selectedSampleId, setSelectedSampleId] =
    useState<ParticleVfxSampleId>("snowfall_gentle_pass");
  const [uiAlert, setUiAlert] = useState<string | null>(null);
  const [uiStatus, setUiStatus] = useState<string | null>(null);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [modalKind, setModalKind] = useState<RecoveryModalKind | null>(null);

  const isOpenRef = useRef(open);
  const disabledRef = useRef(disabled);
  const projectKeyRef = useRef(projectKey);
  const protectedRef = useRef(
    snap.topLevelCorrupted || snap.quarantineCorrupted || snap.quarantined,
  );
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedReadersRef = useRef(new WeakSet<FileReader>());
  const confirmLockRef = useRef(new WeakSet<object>());
  const modalTokenRef = useRef<object | null>(null);
  const onCloseRef = useRef<() => void>(() => setModalKind(null));
  const pendingBlobTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  isOpenRef.current = open;
  disabledRef.current = disabled;
  projectKeyRef.current = projectKey;
  const isProtected = snap.topLevelCorrupted || snap.quarantineCorrupted || snap.quarantined;
  protectedRef.current = isProtected;
  const snapLastErrorRef = useRef<string | null>(snap.lastError);
  snapLastErrorRef.current = snap.lastError;

  const isMutateBlocked = disabled || snap.topLevelCorrupted || snap.quarantined;
  const isReadOnlyStorage = disabled || isProtected;

  // Observe light/dark theme attribute safely on client
  useEffect(() => {
    setSvgTheme(readActiveTheme());
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const obs = new MutationObserver(() => setSvgTheme(readActiveTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  // Abort active FileReader safely
  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      activeReaderRef.current = null;
      try {
        if (typeof reader.abort === "function") reader.abort();
      } catch {
        // Ignore abort errors
      }
    }
  }, []);

  // Abort FileReader whenever projectId, protection, disabled, or open state transitions
  // biome-ignore lint/correctness/useExhaustiveDependencies: abort must run on any boundary transition
  useEffect(() => {
    abortActiveReader();
  }, [projectKey, isProtected, disabled, open, abortActiveReader]);

  // Cleanup readers & pending blob URLs on unmount
  useEffect(() => {
    const timers = pendingBlobTimersRef.current;
    return () => {
      abortActiveReader();
      for (const [url, timer] of timers.entries()) {
        clearTimeout(timer);
        if (isValidSameOriginBlobUrl(url)) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures on teardown
          }
        }
      }
      timers.clear();
    };
  }, [abortActiveReader]);

  // Modal Escape registration (LIFO, zero window.addEventListener("keydown"))
  const closeModal = useCallback(() => {
    modalTokenRef.current = null;
    setModalKind(null);
  }, []);
  onCloseRef.current = closeModal;

  useEffect(() => {
    if (!modalKind) return;
    const unregister = registerModalEscapeHandler(() => {
      onCloseRef.current();
    });
    return unregister;
  }, [modalKind]);

  // Blocked key guard helpers (no preventDefault, clear on blur/pointerdown, NOT button onKeyUp)
  const handleGuardKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (isProtectedKeyboardEvent(event)) {
      blockedKeyTargetRef.current = event.currentTarget;
    } else if (blockedKeyTargetRef.current === event.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleGuardBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    if (blockedKeyTargetRef.current === event.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const handleGuardPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (blockedKeyTargetRef.current === event.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const consumeBlockedKeyClick = useCallback((target: EventTarget): boolean => {
    if (blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  }, []);

  // Evaluation & SVGs
  const evaluation = useMemo(() => evaluateParticleForceBudget(snap.config), [snap.config]);
  const fieldSvg = useMemo(
    () => (open ? renderParticleFieldSvg(snap.config, evaluation, svgTheme) : ""),
    [open, snap.config, evaluation, svgTheme],
  );
  const curveSvg = useMemo(
    () => (open ? renderParticleBudgetCurveSvg(snap.config, evaluation, svgTheme) : ""),
    [open, snap.config, evaluation, svgTheme],
  );

  // Exclusive single role="alert" message
  const activeAlert = uiAlert ?? snap.lastError;

  const setResultFeedback = useCallback(
    (res: { readonly ok: boolean; readonly error?: string }, okMessage: string) => {
      if (res.ok) {
        setUiAlert(null);
        setUiStatus(okMessage);
      } else {
        setUiStatus(null);
        setUiAlert(res.error ?? "操作を完了できませんでした。");
      }
    },
    [],
  );

  const handleToggleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    setOpen((prev) => !prev);
  };

  const handleSelectSample = (event: ChangeEvent<HTMLSelectElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined) return;
    const id = event.target.value as ParticleVfxSampleId;
    setSelectedSampleId(id);
    const res = particleForceBudgetActions.loadSample(projectId, id, storage);
    setLabelError(null);
    setResultFeedback(res, "見本プリセットを読み込みました。");
  };

  const handleEmitterChange = (event: ChangeEvent<HTMLSelectElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined) return;
    const res = particleForceBudgetActions.updateConfig(
      projectId,
      { emitterShape: event.target.value as EmitterShape },
      storage,
    );
    setResultFeedback(res, "放出形状を更新しました。");
  };

  const handleBlendChange = (event: ChangeEvent<HTMLSelectElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined) return;
    const res = particleForceBudgetActions.updateConfig(
      projectId,
      { blendMode: event.target.value as ParticleBlendMode },
      storage,
    );
    setResultFeedback(res, "合成方式を更新しました。");
  };

  const handleLabelChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined) return;
    const val = event.target.value;
    if (val.length > MAX_LABEL_LENGTH) {
      const msg = `ラベルは ${MAX_LABEL_LENGTH} 文字以内にしてください。`;
      setLabelError(msg);
      setUiAlert(msg);
      return;
    }
    setLabelError(null);
    setUiAlert(null);
    const res = particleForceBudgetActions.updateConfig(projectId, { label: val }, storage);
    if (!res.ok) setResultFeedback(res, "");
  };

  const handleNumericChange = (field: NumericFieldSpec, raw: string) => {
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined) return;
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      setUiAlert(`${field.label}に有効な数値を入力してください。`);
      return;
    }
    const res = particleForceBudgetActions.updateConfig(projectId, { [field.key]: num }, storage);
    if (!res.ok) {
      setUiAlert(res.error ?? `${field.label}の更新に失敗しました。`);
    } else {
      setUiAlert(null);
    }
  };

  const handleUndo = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined || snap.undoCount === 0) {
      return;
    }
    setResultFeedback(
      particleForceBudgetActions.undo(projectId, storage),
      "直前の操作を取り消しました。",
    );
  };

  const handleRedo = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current || snap.topLevelCorrupted || snap.quarantined || snap.redoCount === 0) {
      return;
    }
    setResultFeedback(
      particleForceBudgetActions.redo(projectId, storage),
      "操作をやり直しました。",
    );
  };

  // Safe 3-point validated Blob download helper (never overwrites existing alert, never revokes invalid URL)
  const triggerBlobDownload = useCallback(
    (content: string, mimeType: string, filename: string, label: string) => {
      if (disabledRef.current) return;
      let blobUrl: string | null = null;
      let downloaded = false;
      try {
        if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
          throw new Error("URL.createObjectURL が利用できません");
        }
        const blob = new Blob([content], { type: mimeType });
        const created = URL.createObjectURL(blob);
        if (!isValidSameOriginBlobUrl(created)) {
          // Intentionally DO NOT call revokeObjectURL on invalid / cross-origin URLs
          throw new Error("生成されたダウンロード URL が検証に失敗しました");
        }
        blobUrl = created;
        const anchor = document.createElement("a");
        anchor.href = blobUrl;
        anchor.download = filename;
        anchor.rel = "noopener";
        anchor.click();
        downloaded = true;
        setUiStatus(`${label}を書き出しました。`);
      } catch (err) {
        if (blobUrl && isValidSameOriginBlobUrl(blobUrl)) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore revoke failure
          }
          blobUrl = null;
        }
        // Preserve any existing role="alert" message (both uiAlert and store snap.lastError)!
        setUiAlert((prev) => {
          if (prev !== null || snapLastErrorRef.current !== null) return prev;
          return `${label}の書き出しに失敗しました（${err instanceof Error ? err.message : "不明"}）。`;
        });
      } finally {
        if (downloaded && blobUrl && isValidSameOriginBlobUrl(blobUrl)) {
          const urlToRevoke = blobUrl;
          const timer = setTimeout(() => {
            pendingBlobTimersRef.current.delete(urlToRevoke);
            if (isValidSameOriginBlobUrl(urlToRevoke)) {
              try {
                URL.revokeObjectURL(urlToRevoke);
              } catch {
                // Ignore
              }
            }
          }, BLOB_REVOKE_GRACE_MS);
          pendingBlobTimersRef.current.set(urlToRevoke, timer);
        }
      }
    },
    [],
  );

  const handleExportJson = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current) return;
    const res = exportParticleForcePackJson(snap.config);
    if (!res.ok) {
      setUiAlert(res.error);
      return;
    }
    triggerBlobDownload(
      res.value,
      "application/json;charset=utf-8",
      "particle-force-budget.json",
      "JSON パック",
    );
  };

  const handleExportCsv = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current) return;
    triggerBlobDownload(
      exportParticleForceCsv(snap.config, evaluation),
      "text/csv;charset=utf-8",
      "particle-force-budget.csv",
      "CSV 計測表",
    );
  };

  const handleExportMarkdown = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current) return;
    triggerBlobDownload(
      exportParticleForceMarkdown(snap.config, evaluation),
      "text/markdown;charset=utf-8",
      "particle-force-budget.md",
      "Markdown 仕様書",
    );
  };

  const handleExportSvg = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current) return;
    const svg = renderParticleFieldSvg(snap.config, evaluation, svgTheme);
    triggerBlobDownload(svg, "image/svg+xml;charset=utf-8", "particle-force-field.svg", "SVG 図");
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    // Stash selectedFile BEFORE abortActiveReader() clears any state
    const selectedFile = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!selectedFile) return;
    if (disabledRef.current || protectedRef.current) return;

    if (selectedFile.size > PARTICLE_FORCE_MAX_PACK_BYTES) {
      setUiStatus(null);
      setUiAlert(
        `読み込みファイルが上限（${PARTICLE_FORCE_MAX_PACK_BYTES.toLocaleString()} bytes）を超えています。`,
      );
      return;
    }

    abortActiveReader();
    const myGen = readerGenRef.current;
    const myProjectKey = projectKeyRef.current;
    const myProjectId = projectId;

    let reader: FileReader;
    try {
      reader = new FileReader();
    } catch {
      setUiAlert("ファイル読み込み機能を初期化できませんでした。");
      return;
    }
    activeReaderRef.current = reader;

    const isStale = () =>
      selfAbortedReadersRef.current.has(reader) ||
      activeReaderRef.current !== reader ||
      readerGenRef.current !== myGen ||
      projectKeyRef.current !== myProjectKey ||
      !isOpenRef.current ||
      disabledRef.current ||
      protectedRef.current;

    reader.onload = () => {
      if (isStale()) return;
      activeReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setUiAlert("読み込んだファイル内容がテキスト形式ではありません。");
        return;
      }
      const res = particleForceBudgetActions.importPackJson(myProjectId, reader.result, storage);
      setResultFeedback(res, "JSON パーティクルパックを読み込みました。");
    };
    reader.onerror = () => {
      if (isStale()) return;
      activeReaderRef.current = null;
      setUiAlert("ファイルの読み込み中にエラーが発生しました。");
    };
    reader.onabort = () => {
      if (isStale()) return;
      activeReaderRef.current = null;
    };

    try {
      reader.readAsText(selectedFile, "utf-8");
    } catch {
      selfAbortedReadersRef.current.add(reader);
      activeReaderRef.current = null;
      setUiAlert("ファイルの読み込み開始に失敗しました。");
    }
  };

  const openRecoveryModal = (event: MouseEvent<HTMLButtonElement>, kind: RecoveryModalKind) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    modalTokenRef.current = {};
    setModalKind(kind);
  };

  const handleConfirmRecovery = (event: MouseEvent<HTMLButtonElement>) => {
    if (consumeBlockedKeyClick(event.currentTarget)) return;
    if (disabledRef.current) return;
    const token = modalTokenRef.current;
    if (!token || confirmLockRef.current.has(token)) return;
    confirmLockRef.current.add(token);

    let res: { readonly ok: boolean; readonly error?: string };
    let okMsg: string;
    if (modalKind === "top_level_corrupted") {
      res = particleForceBudgetActions.clearTopLevelCorruption(storage);
      okMsg = "破損した保存領域を初期化復旧しました。";
    } else if (modalKind === "quarantine_corrupted") {
      res = particleForceBudgetActions.clearQuarantineCorruption(storage);
      okMsg = "破損した隔離領域のみを復旧し、通常データは保持しました。";
    } else {
      res = particleForceBudgetActions.clearScopeQuarantine(projectId, storage);
      okMsg = "この作品の隔離データを解除しました。";
    }

    if (res.ok) {
      closeModal();
      setResultFeedback(res, okMsg);
    } else {
      // Keep same-batch WeakSet lock until modal closes; re-opening creates a fresh token.
      setResultFeedback(res, "");
    }
  };

  const verdictBadgeCls =
    evaluation.verdict === "fail"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : evaluation.verdict === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  return (
    <div
      data-testid="particle-force-budget-root"
      className="min-w-0 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
    >
      {/* Always-visible corruption / quarantine banners (even when collapsed or parent disabled) */}
      {(snap.topLevelCorrupted || snap.quarantineCorrupted || snap.quarantined) && (
        <div
          data-testid="pfb-protection-banner"
          className="space-y-1 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-2 text-[10px]"
        >
          <div className="flex items-start gap-1.5 text-[var(--btn-danger-fg)]">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0 space-y-0.5">
              <p className="m-0 font-semibold">
                {snap.topLevelCorrupted
                  ? "保存領域全体が破損しています"
                  : snap.quarantineCorrupted
                    ? "隔離領域が破損しています（通常データは保持）"
                    : "この作品の保存データは隔離中です"}
              </p>
              {snap.quarantineReason && !snap.topLevelCorrupted && !snap.quarantineCorrupted && (
                <p className="m-0 break-words text-[var(--text-secondary)]">
                  理由: {snap.quarantineReason}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {snap.topLevelCorrupted && (
              <button
                type="button"
                data-testid="pfb-open-clear-top-btn"
                onClick={(e) => openRecoveryModal(e, "top_level_corrupted")}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                全体破損を解除…
              </button>
            )}
            {snap.quarantineCorrupted && !snap.topLevelCorrupted && (
              <button
                type="button"
                data-testid="pfb-open-clear-qcorrupt-btn"
                onClick={(e) => openRecoveryModal(e, "quarantine_corrupted")}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                隔離破損を解除…
              </button>
            )}
            {snap.quarantined && !snap.topLevelCorrupted && (
              <button
                type="button"
                data-testid="pfb-open-clear-scope-btn"
                onClick={(e) => openRecoveryModal(e, "scope_quarantine")}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                隔離を解除…
              </button>
            )}
          </div>
        </div>
      )}

      {/* Single exclusive role="alert" + role="status" ALWAYS visible (even when collapsed!) */}
      {activeAlert && (
        <div
          id={alertId}
          role="alert"
          data-testid="pfb-alert"
          className="mx-2.5 my-1 flex items-start justify-between gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex items-start gap-1">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="break-words">{activeAlert}</span>
          </span>
          <button
            type="button"
            aria-label="エラーを閉じる"
            onClick={() => {
              setUiAlert(null);
              particleForceBudgetActions.clearError();
            }}
            className="shrink-0 text-[var(--btn-danger-fg)] hover:opacity-80"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      {uiStatus && !activeAlert && (
        <div
          role="status"
          data-testid="pfb-status"
          className="mx-2.5 my-1 flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          <CheckCircle2 className="h-3 w-3 shrink-0" />
          <span className="break-words">{uiStatus}</span>
        </div>
      )}

      {/* Collapsible Header */}
      <button
        type="button"
        data-testid="particle-force-budget-toggle"
        aria-expanded={open}
        aria-controls={panelBodyId}
        onClick={handleToggleOpen}
        onKeyDown={handleGuardKeyDown}
        onBlur={handleGuardBlur}
        onPointerDown={handleGuardPointerDown}
        className="flex min-h-[28px] w-full min-w-0 items-center justify-between gap-1 bg-[var(--bg-surface)] px-2.5 py-1 text-left text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">物理力場・60fps描画予算</span>
        </span>
        <span
          data-testid="pfb-header-verdict"
          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${verdictBadgeCls}`}
        >
          {VERDICT_LABELS_JA[evaluation.verdict]}
        </span>
      </button>

      {/* Expanded Body */}
      {open && (
        <div
          id={panelBodyId}
          data-testid="particle-force-budget-panel"
          className="min-w-0 space-y-2.5 px-2.5 py-2 text-[10px]"
        >
          {/* Sample selector + Undo/Redo */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor={sampleSelectId} className="font-medium text-[var(--text-secondary)]">
                プロ VFX 見本
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="pfb-undo-btn"
                  disabled={isMutateBlocked || snap.undoCount === 0}
                  onClick={handleUndo}
                  onKeyDown={handleGuardKeyDown}
                  onBlur={handleGuardBlur}
                  onPointerDown={handleGuardPointerDown}
                  className={ACTION_BTN_CLS}
                  title="取り消し"
                >
                  <Undo2 className="h-3 w-3" />
                  <span>{snap.undoCount}</span>
                </button>
                <button
                  type="button"
                  data-testid="pfb-redo-btn"
                  disabled={isMutateBlocked || snap.redoCount === 0}
                  onClick={handleRedo}
                  onKeyDown={handleGuardKeyDown}
                  onBlur={handleGuardBlur}
                  onPointerDown={handleGuardPointerDown}
                  className={ACTION_BTN_CLS}
                  title="やり直し"
                >
                  <Redo2 className="h-3 w-3" />
                  <span>{snap.redoCount}</span>
                </button>
              </div>
            </div>
            <select
              id={sampleSelectId}
              data-testid="pfb-sample-select"
              value={selectedSampleId}
              disabled={isMutateBlocked}
              onChange={handleSelectSample}
              onKeyDown={handleGuardKeyDown}
              onBlur={handleGuardBlur}
              onPointerDown={handleGuardPointerDown}
              className={`${CONTROL_BASE_CLS} ${DISABLED_CLS}`}
            >
              {PARTICLE_VFX_SAMPLES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          {/* Label + Shape + Blend */}
          <div className="space-y-1.5">
            <div>
              <label
                htmlFor={labelInputId}
                className="mb-0.5 block font-medium text-[var(--text-secondary)]"
              >
                演出ラベル
              </label>
              <input
                id={labelInputId}
                data-testid="pfb-label-input"
                type="text"
                maxLength={MAX_LABEL_LENGTH}
                value={snap.config.label}
                disabled={isMutateBlocked}
                aria-invalid={labelError !== null}
                aria-describedby={labelError ? alertId : undefined}
                onChange={handleLabelChange}
                className={`${CONTROL_BASE_CLS} ${DISABLED_CLS}`}
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="min-w-0">
                <label
                  htmlFor={emitterSelectId}
                  className="mb-0.5 block text-[var(--text-secondary)]"
                >
                  放出形状
                </label>
                <select
                  id={emitterSelectId}
                  data-testid="pfb-emitter-select"
                  value={snap.config.emitterShape}
                  disabled={isMutateBlocked}
                  onChange={handleEmitterChange}
                  onKeyDown={handleGuardKeyDown}
                  onBlur={handleGuardBlur}
                  onPointerDown={handleGuardPointerDown}
                  className={`${CONTROL_BASE_CLS} ${DISABLED_CLS}`}
                >
                  {EMITTER_SHAPES.map((shape) => (
                    <option key={shape} value={shape}>
                      {EMITTER_SHAPE_LABELS[shape]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label
                  htmlFor={blendSelectId}
                  className="mb-0.5 block text-[var(--text-secondary)]"
                >
                  合成方式
                </label>
                <select
                  id={blendSelectId}
                  data-testid="pfb-blend-select"
                  value={snap.config.blendMode}
                  disabled={isMutateBlocked}
                  onChange={handleBlendChange}
                  onKeyDown={handleGuardKeyDown}
                  onBlur={handleGuardBlur}
                  onPointerDown={handleGuardPointerDown}
                  className={`${CONTROL_BASE_CLS} ${DISABLED_CLS}`}
                >
                  {BLEND_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {BLEND_MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Numeric Physics Grid */}
          <div className="grid grid-cols-2 gap-x-1.5 gap-y-1">
            {NUMERIC_FIELDS.map((field) => {
              const inputId = `${baseId}-${field.key}`;
              return (
                <div key={field.key} className="min-w-0">
                  <label
                    htmlFor={inputId}
                    className="flex items-center justify-between gap-1 text-[var(--text-secondary)]"
                  >
                    <span className="truncate">{field.label}</span>
                    <span className="shrink-0 text-[var(--text-muted)]">{field.unit}</span>
                  </label>
                  <input
                    id={inputId}
                    data-testid={`pfb-input-${field.key}`}
                    type="number"
                    min={field.min}
                    max={field.max}
                    step={field.step}
                    value={snap.config[field.key]}
                    disabled={isMutateBlocked}
                    onChange={(e) => handleNumericChange(field, e.target.value)}
                    className={`${CONTROL_BASE_CLS} font-timecode ${DISABLED_CLS}`}
                  />
                </div>
              );
            })}
          </div>

          {/* Key Quantitative Metrics */}
          <div
            data-testid="pfb-metrics-grid"
            className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div>
              <span className="block text-[var(--text-muted)]">定常同時粒子数</span>
              <span
                data-testid="pfb-metric-steady"
                className="font-timecode font-semibold text-[var(--text-primary)]"
              >
                {Math.round(evaluation.steadyActiveParticles).toLocaleString()}
              </span>
            </div>
            <div>
              <span className="block text-[var(--text-muted)]">塗り重ね倍率</span>
              <span
                data-testid="pfb-metric-overdraw"
                className="font-timecode font-semibold text-[var(--text-primary)]"
              >
                {evaluation.overdrawRatio.toFixed(2)}x
              </span>
            </div>
            <div>
              <span className="block text-[var(--text-muted)]">終端速度目安</span>
              <span
                data-testid="pfb-metric-terminal"
                className="font-timecode font-semibold text-[var(--text-primary)]"
              >
                {evaluation.terminalVelocityPxPerSec !== null
                  ? `${evaluation.terminalVelocityPxPerSec.toFixed(1)} px/s`
                  : "—"}
              </span>
            </div>
            <div>
              <span className="block text-[var(--text-muted)]">画面外離脱率</span>
              <span
                data-testid="pfb-metric-escape"
                className="font-timecode font-semibold text-[var(--text-primary)]"
              >
                {evaluation.offscreenEscapePct.toFixed(1)}%
              </span>
            </div>
          </div>

          {/* Live SVG 1: Force Field & Trajectory Snapshot */}
          <div
            data-testid="pfb-svg-field"
            className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] [&_svg]:block [&_svg]:h-auto [&_svg]:w-full"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: strictly sanitized HEX-only SVG from pure engine
            dangerouslySetInnerHTML={{ __html: fieldSvg }}
          />

          {/* Live SVG 2: Active Count Ramp Curve & Overdraw Budget Bars */}
          <div
            data-testid="pfb-svg-curve"
            className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] [&_svg]:block [&_svg]:h-auto [&_svg]:w-full"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: strictly sanitized HEX-only SVG from pure engine
            dangerouslySetInnerHTML={{ __html: curveSvg }}
          />

          {/* 3 Audit Checks */}
          <ul className="m-0 list-none space-y-1 p-0">
            {evaluation.checks.map((ch) => {
              const cls =
                ch.status === "fail"
                  ? "border-[var(--btn-danger-border)] text-[var(--btn-danger-fg)] bg-[var(--toast-error-bg)]"
                  : ch.status === "warn"
                    ? "border-[var(--tone-amber-border)] text-[var(--tone-amber-fg)] bg-[var(--toast-warn-bg)]"
                    : "border-[var(--tone-emerald-border)] text-[var(--tone-emerald-fg)] bg-[var(--toast-success-bg)]";
              return (
                <li
                  key={ch.metric}
                  data-testid={`pfb-check-${ch.metric}`}
                  className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${cls}`}
                >
                  <span className="font-semibold">
                    [{VERDICT_LABELS_JA[ch.status]}] {ch.label}:
                  </span>{" "}
                  <span className="text-[var(--text-primary)]">{ch.message}</span>
                </li>
              );
            })}
          </ul>

          {/* 4 Exports + Safe JSON File Import */}
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                data-testid="pfb-export-json-btn"
                disabled={disabled}
                onClick={handleExportJson}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className={ACTION_BTN_CLS}
              >
                <FileJson className="h-3 w-3" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="pfb-export-csv-btn"
                disabled={disabled}
                onClick={handleExportCsv}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className={ACTION_BTN_CLS}
              >
                <FileSpreadsheet className="h-3 w-3" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                data-testid="pfb-export-md-btn"
                disabled={disabled}
                onClick={handleExportMarkdown}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className={ACTION_BTN_CLS}
              >
                <FileText className="h-3 w-3" />
                <span>MD</span>
              </button>
              <button
                type="button"
                data-testid="pfb-export-svg-btn"
                disabled={disabled}
                onClick={handleExportSvg}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className={ACTION_BTN_CLS}
              >
                <ImageIcon className="h-3 w-3" />
                <span>SVG</span>
              </button>
            </div>

            <div className="flex items-center gap-1">
              <label
                htmlFor={importInputId}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${isReadOnlyStorage ? "cursor-not-allowed opacity-100" : ""}`}
              >
                <Upload className="h-3 w-3" />
                <span>JSON パック読込</span>
              </label>
              <input
                ref={fileInputRef}
                id={importInputId}
                data-testid="pfb-import-file-input"
                type="file"
                accept="application/json,.json"
                disabled={isReadOnlyStorage}
                onChange={handleImportFileChange}
                className="sr-only"
              />
              <span className="ml-auto flex items-center gap-0.5 text-[var(--text-muted)]">
                <Download className="h-3 w-3" />
                <span>上限 1 MiB</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Recovery Confirmation Modal (ALWAYS mountable even when collapsed or disabled) */}
      {modalKind && (
        <div
          data-testid="pfb-recovery-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="保存領域の復旧確認"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onCloseRef.current();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="w-full max-w-sm space-y-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-4 text-[var(--text-primary)] shadow-lg">
            <div className="flex items-start justify-between gap-2">
              <h3 className="m-0 text-[12px] font-semibold">
                {modalKind === "top_level_corrupted"
                  ? "破損した保存領域を初期化しますか？"
                  : modalKind === "quarantine_corrupted"
                    ? "破損した隔離領域のみを初期化しますか？"
                    : "この作品の隔離データを解除しますか？"}
              </h3>
              <button
                type="button"
                aria-label="閉じる"
                onClick={() => onCloseRef.current()}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="m-0 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              {modalKind === "top_level_corrupted"
                ? "破損している通常保存領域を初期化して再保存できる状態に戻します。正常な隔離データが残っている場合は保持します。"
                : modalKind === "quarantine_corrupted"
                  ? "破損している隔離領域のみを空にします。通常保存領域の全作品設定は削除されません。"
                  : "この作品の隔離済みデータを破棄し、既定値から再編集できる状態へ戻します。"}
            </p>
            {activeAlert && (
              <p className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]">
                処理に失敗しました。この確認ダイアログを閉じてから再試行してください。
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                data-testid="pfb-recovery-cancel-btn"
                onClick={() => onCloseRef.current()}
                className={ACTION_BTN_CLS}
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="pfb-recovery-confirm-btn"
                disabled={disabled}
                onClick={handleConfirmRecovery}
                onKeyDown={handleGuardKeyDown}
                onBlur={handleGuardBlur}
                onPointerDown={handleGuardPointerDown}
                className={`rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLS}`}
              >
                確定して解除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
