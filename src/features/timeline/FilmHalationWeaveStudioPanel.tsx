/**
 * Physical Film Halation, Anamorphic Streak Flare, Luminance-Band Silver Halide Grain
 * & Gate Weave Safe Overscan Verification Studio Panel (Issue #1377).
 *
 * Mounted collapsed at the tail of `FilmLookPanel`.
 * - Frontend-only local optical simulation (explicitly labeled in UI & all 4 exports).
 * - Zero `localStorage.setItem` / `removeItem` during initial hydration or while collapsed.
 * - Protection banner & clear-confirmation modal remain visible when collapsed AND when parent
 *   `disabled={true}` (only the confirm button is disabled; cancel/Escape remain active).
 * - Fits cleanly inside 229px mobile inspector width with zero horizontal overflow.
 * - Single exclusive `role="alert"` (with `useId()`) / `role="status"` live region.
 * - Confirm modal double-submit lock via `WeakSet` + strict LIFO Escape via
 *   `registerModalEscapeHandler` (no global keydown listener registered on window).
 * - Dual button & `<select>` guards without calling `preventDefault()` on keydown;
 *   tracks `blockedKeyTargetRef`, consumes in `consumeBlockedKeyClick`, clears on
 *   `keyup` / `blur` / `pointerdown` / scope change / unmount / `disabled` transition.
 * - Strict `FileReader` generation management, `selectedFile` stash before `abortActiveReader()`,
 *   per-reader `WeakSet` self-abort tracking, `projectId` & protection re-check in `onload`.
 */

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Film,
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
import { isImeComposingKeyEvent, normalizeNumericDraftText } from "../../app/pointerImeGuards";
import {
  hasActiveModalEscapeHandler,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import {
  evaluateFilmHalationWeave,
  exportFilmHalationCsv,
  exportFilmHalationMarkdown,
  exportFilmHalationPackJson,
  exportFilmHalationSvg,
  FILM_GAUGE_IDS,
  FILM_GAUGE_SPECS,
  FILM_HALATION_PRESETS,
  FILM_HALATION_SIMULATION_NOTICE,
  FILM_LIMITS,
  FILM_MAX_PACK_BYTES,
  type FilmGaugeId,
  type FilmHalationPresetId,
  type FilmHalationWeaveConfig,
  type FilmHalationWeaveEvaluation,
  FLARE_TONE_OPTIONS,
  type FlareToneId,
  importFilmHalationPackJson,
  utf8ByteLength,
} from "./filmHalationWeaveEngine";
import {
  extractProjectIdFromClipScope,
  filmHalationWeaveActions,
  getFilmHalationSnapshot,
  normalizeFilmHalationScopeKey,
  useFilmHalationWeave,
} from "./filmHalationWeaveStore";

export interface FilmHalationWeaveStudioPanelProps {
  readonly scopeKey?: string;
  readonly projectId?: string;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

type ConfirmKind =
  | { readonly type: "reset" }
  | { readonly type: "import"; readonly rawJson: string; readonly label: string }
  | { readonly type: "clearQuarantine" }
  | { readonly type: "clearCorruption" };

interface ConfirmModalState {
  readonly id: number;
  readonly action: ConfirmKind;
}

type DraftField =
  | "halationThreshold"
  | "halationRadiusPx"
  | "halationStrength"
  | "halationWarmth"
  | "anamorphicFlareStrength"
  | "anamorphicStreakSpanPct"
  | "grainAmount"
  | "grainShadowWeight"
  | "grainMidtoneWeight"
  | "grainHighlightWeight"
  | "weaveAmpXPx"
  | "weaveAmpYPx"
  | "weaveRotDeg";

type DraftMap = Record<DraftField, string>;

function configToDrafts(cfg: FilmHalationWeaveConfig): DraftMap {
  return {
    halationThreshold: String(cfg.halationThreshold),
    halationRadiusPx: String(cfg.halationRadiusPx),
    halationStrength: String(cfg.halationStrength),
    halationWarmth: String(cfg.halationWarmth),
    anamorphicFlareStrength: String(cfg.anamorphicFlareStrength),
    anamorphicStreakSpanPct: String(cfg.anamorphicStreakSpanPct),
    grainAmount: String(cfg.grainAmount),
    grainShadowWeight: String(cfg.grainShadowWeight),
    grainMidtoneWeight: String(cfg.grainMidtoneWeight),
    grainHighlightWeight: String(cfg.grainHighlightWeight),
    weaveAmpXPx: String(cfg.weaveAmpXPx),
    weaveAmpYPx: String(cfg.weaveAmpYPx),
    weaveRotDeg: String(cfg.weaveRotDeg),
  };
}

const FIELD_META: Readonly<
  Record<DraftField, { readonly label: string; readonly step: number; readonly unit: string }>
> = {
  halationThreshold: { label: "ハロ閾値", step: 0.01, unit: "" },
  halationRadiusPx: { label: "拡散半径", step: 1, unit: "px" },
  halationStrength: { label: "ハロ強度", step: 0.05, unit: "" },
  halationWarmth: { label: "色相(紅→橙)", step: 0.05, unit: "" },
  anamorphicFlareStrength: { label: "フレア強度", step: 0.05, unit: "" },
  anamorphicStreakSpanPct: { label: "水平伸長", step: 1, unit: "%" },
  grainAmount: { label: "粒状量", step: 0.02, unit: "" },
  grainShadowWeight: { label: "暗部粒状", step: 0.05, unit: "" },
  grainMidtoneWeight: { label: "中間粒状", step: 0.05, unit: "" },
  grainHighlightWeight: { label: "明部粒状", step: 0.05, unit: "" },
  weaveAmpXPx: { label: "揺れX", step: 0.5, unit: "px" },
  weaveAmpYPx: { label: "揺れY", step: 0.5, unit: "px" },
  weaveRotDeg: { label: "回転揺れ", step: 0.05, unit: "°" },
};

const DRAFT_FIELDS: readonly DraftField[] = [
  "halationThreshold",
  "halationRadiusPx",
  "halationStrength",
  "halationWarmth",
  "anamorphicFlareStrength",
  "anamorphicStreakSpanPct",
  "grainAmount",
  "grainShadowWeight",
  "grainMidtoneWeight",
  "grainHighlightWeight",
  "weaveAmpXPx",
  "weaveAmpYPx",
  "weaveRotDeg",
];

const DISABLED_CONTROL_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

export function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  if (!url.startsWith("blob:")) return false;
  if (/\s/.test(url)) return false;
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function detectCurrentTheme(): "dark" | "light" {
  try {
    if (typeof document !== "undefined") {
      return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    }
  } catch {}
  return "dark";
}

function formatNum(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return "—";
  const rounded = Number(val.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function HighlightSpatialSvg({
  config,
  evaluation,
}: {
  readonly config: FilmHalationWeaveConfig;
  readonly evaluation: FilmHalationWeaveEvaluation;
}) {
  const w = 220;
  const h = 114;
  const cx = w / 2;
  const cy = 54;
  const frameW = 192;
  const frameH = 78;
  const overscan = Number.isFinite(evaluation.requiredOverscanScale)
    ? Math.max(1, evaluation.requiredOverscanScale)
    : 1;
  const safeW = frameW / overscan;
  const safeH = frameH / overscan;
  const haloR = Math.min(44, 6 + config.halationRadiusPx * 0.95);
  const haloOp = Math.min(0.7, config.halationStrength * 0.36);
  const streakHalfW = (frameW * 0.48 * config.anamorphicStreakSpanPct) / 100;
  const streakH = Math.min(10, 1.5 + config.anamorphicFlareStrength * 5);
  const streakOp = Math.min(0.85, config.anamorphicFlareStrength * 0.52);
  const flareColor =
    config.flareTone === "cobalt_blue"
      ? "var(--accent-focus)"
      : config.flareTone === "warm_amber"
        ? "var(--bezier-p2-fg)"
        : "var(--canvas-hud-fg)";
  const halColor = config.halationWarmth >= 0.55 ? "var(--status-warn)" : "var(--axis-x-fg)";

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
      role="img"
      aria-label={`ハイライト空間応答図（${FILM_GAUGE_SPECS[config.filmGauge].label}）`}
      data-testid="film-halation-spatial-svg"
    >
      <text x="8" y="12" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        空間応答・ウィーブ安全枠
      </text>
      <rect
        x={(w - frameW) / 2}
        y={cy - frameH / 2}
        width={frameW}
        height={frameH}
        fill="var(--meter-well-bg)"
        stroke="var(--canvas-hud-border)"
        strokeWidth="1"
      />
      {config.halationStrength > 0 && config.halationRadiusPx > 0 && (
        <>
          <circle cx={cx} cy={cy} r={haloR} fill={halColor} opacity={haloOp * 0.42} />
          <circle cx={cx} cy={cy} r={haloR * 0.56} fill={halColor} opacity={haloOp} />
        </>
      )}
      {config.anamorphicFlareStrength > 0 && (
        <rect
          x={cx - streakHalfW}
          y={cy - streakH / 2}
          width={streakHalfW * 2}
          height={streakH}
          rx={streakH / 2}
          fill={flareColor}
          opacity={streakOp}
        />
      )}
      <circle cx={cx} cy={cy} r="5.5" fill="var(--canvas-hud-fg)" />
      <rect
        x={cx - safeW / 2}
        y={cy - safeH / 2}
        width={safeW}
        height={safeH}
        fill="none"
        stroke="var(--status-ok)"
        strokeWidth="1.2"
        strokeDasharray="3 2"
      />
      <text x="8" y={h - 6} fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        拡大率 {formatNum(evaluation.requiredOverscanScale, 4)}x / 切落{" "}
        {formatNum(evaluation.cropLossPct, 2)}%
      </text>
    </svg>
  );
}

function GrainHalationCurveSvg({
  evaluation,
}: {
  readonly evaluation: FilmHalationWeaveEvaluation;
}) {
  const w = 220;
  const h = 104;
  const padL = 12;
  const padR = 10;
  const topY = 18;
  const chartH = 62;
  const chartW = w - padL - padR;
  const maxGrainY = Math.max(1.2, evaluation.grainPeakDensity * 1.15);
  const maxHalY = Math.max(0.8, evaluation.halationRedEnergy * 2.2);

  const grainPath = evaluation.grainSamples
    .map((s, idx) => {
      const px = padL + s.luminance * chartW;
      const py = topY + chartH - Math.min(1, s.grainDensity / maxGrainY) * chartH;
      return `${idx === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");

  const halPath = evaluation.grainSamples
    .map((s, idx) => {
      const px = padL + s.luminance * chartW;
      const py = topY + chartH - Math.min(1, s.halationContribution / maxHalY) * chartH;
      return `${idx === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
      role="img"
      aria-label="明暗別銀塩粒状感密度およびハレーション寄与曲線図"
      data-testid="film-halation-curve-svg"
    >
      <text x={padL} y="12" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        明暗別 粒状 G(L) ＆ ハロ寄与
      </text>
      <line
        x1={padL}
        y1={topY + chartH}
        x2={padL + chartW}
        y2={topY + chartH}
        stroke="var(--border-default)"
      />
      <line
        x1={padL}
        y1={topY + chartH / 2}
        x2={padL + chartW}
        y2={topY + chartH / 2}
        stroke="var(--border-subtle)"
        strokeDasharray="2 2"
      />
      {halPath && <path d={halPath} fill="none" stroke="var(--axis-x-fg)" strokeWidth="1.6" />}
      {grainPath && (
        <path d={grainPath} fill="none" stroke="var(--accent-focus)" strokeWidth="1.8" />
      )}
      <text x={padL} y={h - 6} fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        0% 暗部
      </text>
      <text
        x={padL + chartW - 56}
        y={h - 6}
        fill="var(--canvas-hud-muted)"
        fontSize="10"
        fontFamily="sans-serif"
      >
        100% 明部
      </text>
    </svg>
  );
}

export function FilmHalationWeaveStudioPanel({
  scopeKey: rawScopeKey,
  projectId: rawProjectId,
  disabled = false,
  defaultOpen = false,
}: FilmHalationWeaveStudioPanelProps) {
  const scopeKey = useMemo(() => {
    if (typeof rawScopeKey === "string" && rawScopeKey.trim().length > 0) {
      return normalizeFilmHalationScopeKey(rawScopeKey);
    }
    if (typeof rawProjectId === "string" && rawProjectId.trim().length > 0) {
      return normalizeFilmHalationScopeKey({ projectId: rawProjectId });
    }
    return "__default__";
  }, [rawScopeKey, rawProjectId]);

  const projectId = useMemo(
    () =>
      typeof rawProjectId === "string" && rawProjectId.trim().length > 0
        ? rawProjectId.trim().slice(0, 128)
        : extractProjectIdFromClipScope(rawScopeKey),
    [rawProjectId, rawScopeKey],
  );

  const store = useFilmHalationWeave(scopeKey);
  const [open, setOpen] = useState(defaultOpen);
  const [drafts, setDrafts] = useState<DraftMap>(() => configToDrafts(store.config));
  const [invalidField, setInvalidField] = useState<DraftField | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);

  const alertId = useId();
  const bodyId = useId();
  const confirmSeqRef = useRef(1);
  const executedConfirmRef = useRef<WeakSet<ConfirmKind>>(new WeakSet());
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedReaderRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const tempLinksRef = useRef<Set<HTMLAnchorElement>>(new Set());

  const isProtected = store.storageCorrupted || store.quarantined;
  const isProtectedRef = useRef(isProtected);
  isProtectedRef.current = isProtected;
  const isClearModal =
    confirmModal?.action.type === "clearQuarantine" ||
    confirmModal?.action.type === "clearCorruption";

  const evaluation = useMemo(() => evaluateFilmHalationWeave(store.config), [store.config]);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      selfAbortedReaderRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // Safely swallow abort errors from synthetic/closed readers
      }
    }
  }, []);

  const cleanupDownloads = useCallback(() => {
    for (const link of tempLinksRef.current) {
      try {
        link.remove();
      } catch {}
    }
    tempLinksRef.current.clear();
    for (const url of activeBlobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    activeBlobUrlsRef.current.clear();
  }, []);

  const clearBlockedKeyTarget = useCallback((target?: EventTarget | null) => {
    if (!target || blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      blockedKeyTargetRef.current = null;
      abortActiveReader();
      cleanupDownloads();
    };
  }, [abortActiveReader, cleanupDownloads]);

  // Reset drafts, errors, blocked keys, reader, and ALL modals on scope change
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      blockedKeyTargetRef.current = null;
      abortActiveReader();
      setConfirmModal(null);
      setInvalidField(null);
      setLocalError(null);
      setStatusMessage(null);
      setDrafts(configToDrafts(store.config));
    }
  }, [scopeKey, store.config, abortActiveReader]);

  useEffect(() => {
    setDrafts(configToDrafts(store.config));
  }, [store.config]);

  // On collapse: abort reader & close body modals; keep clear modal visible
  useEffect(() => {
    if (!open) {
      abortActiveReader();
      setConfirmModal((prev) => {
        if (!prev) return null;
        if (prev.action.type === "clearQuarantine" || prev.action.type === "clearCorruption") {
          return prev;
        }
        return null;
      });
    }
  }, [open, abortActiveReader]);

  // On disabled transition: abort reader, clear blocked key target, close body modals
  // (keep clearQuarantine / clearCorruption modal visible with confirm button disabled)
  useEffect(() => {
    if (disabled) {
      blockedKeyTargetRef.current = null;
      abortActiveReader();
      setConfirmModal((prev) => {
        if (!prev) return null;
        if (prev.action.type === "clearQuarantine" || prev.action.type === "clearCorruption") {
          return prev;
        }
        return null;
      });
    }
  }, [disabled, abortActiveReader]);

  // Sync modals when protection state flips
  useEffect(() => {
    if (isProtected) {
      abortActiveReader();
      setConfirmModal((prev) => {
        if (!prev) return null;
        if (prev.action.type === "clearQuarantine" || prev.action.type === "clearCorruption") {
          return prev;
        }
        return null;
      });
    } else {
      setConfirmModal((prev) => {
        if (!prev) return null;
        if (prev.action.type === "clearQuarantine" || prev.action.type === "clearCorruption") {
          return null;
        }
        return prev;
      });
    }
  }, [isProtected, abortActiveReader]);

  // LIFO Escape registration ONLY while modal is open (no window keydown listener)
  useEffect(() => {
    if (!confirmModal) return;
    return registerModalEscapeHandler(() => {
      setConfirmModal(null);
    });
  }, [confirmModal]);

  const showError = useCallback((msg: string, field: DraftField | null = null) => {
    setStatusMessage(null);
    setInvalidField(field);
    setLocalError(msg);
  }, []);

  const showStatus = useCallback((msg: string) => {
    setInvalidField(null);
    setLocalError(null);
    setStatusMessage(msg);
  }, []);

  const openConfirm = useCallback((action: ConfirmKind) => {
    const id = confirmSeqRef.current;
    confirmSeqRef.current += 1;
    setConfirmModal((prev) => prev ?? { id, action });
  }, []);

  const consumeBlockedKeyClick = useCallback((ev: ReactMouseEvent<HTMLButtonElement>): boolean => {
    if (blockedKeyTargetRef.current && blockedKeyTargetRef.current === ev.currentTarget) {
      blockedKeyTargetRef.current = null;
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }
    return false;
  }, []);

  // Dual guard WITHOUT calling preventDefault() on keydown
  const handleGuardedKeyDown = useCallback(
    (
      ev: ReactKeyboardEvent<HTMLButtonElement | HTMLSelectElement>,
      locked: boolean,
      keys: readonly string[],
    ) => {
      if (isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey) {
        return;
      }
      if (!keys.includes(ev.key)) return;
      if (locked || ev.currentTarget.disabled) {
        blockedKeyTargetRef.current = ev.currentTarget;
      }
    },
    [],
  );

  const commitPatch = useCallback(
    (patch: Partial<FilmHalationWeaveConfig>) => {
      if (disabled || isProtected) {
        showError(
          disabled
            ? "現在は操作が無効化されています。"
            : "保存領域が保護ロック中のため変更を保存できません。",
        );
        return;
      }
      const res = filmHalationWeaveActions.commitConfig(
        scopeKey,
        {
          ...store.config,
          ...patch,
          presetId: patch.presetId !== undefined ? patch.presetId : null,
        },
        true,
      );
      if (!res.ok) {
        showError(res.error ?? "設定の更新に失敗しました。");
      } else {
        setInvalidField(null);
        setLocalError(null);
      }
    },
    [disabled, isProtected, scopeKey, store.config, showError],
  );

  const commitNumericField = useCallback(
    (field: DraftField, rawValue: string, revertOnInvalid: boolean) => {
      if (disabled || isProtected) return;
      const lim = FILM_LIMITS[field];
      const meta = FIELD_META[field];
      const normalized = normalizeNumericDraftText(rawValue);
      const parsed = normalized.length > 0 ? Number(normalized) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed < lim.min || parsed > lim.max) {
        if (revertOnInvalid) {
          setDrafts((prev) => ({ ...prev, [field]: String(store.config[field]) }));
          setInvalidField((prev) => (prev === field ? null : prev));
          setLocalError(null);
        } else {
          showError(`${meta.label} は ${lim.min}〜${lim.max} の数値で入力してください。`, field);
        }
        return;
      }
      const nextVal = Object.is(parsed, -0) ? 0 : parsed;
      setDrafts((prev) => ({ ...prev, [field]: String(nextVal) }));
      setInvalidField((prev) => (prev === field ? null : prev));
      commitPatch({ [field]: nextVal } as Partial<FilmHalationWeaveConfig>);
    },
    [disabled, isProtected, store.config, commitPatch, showError],
  );

  const handleConfirmAction = useCallback(() => {
    if (!confirmModal) return;
    if (disabled) return;
    const action = confirmModal.action;
    if (executedConfirmRef.current.has(action)) return;
    executedConfirmRef.current.add(action);

    let res: { ok: boolean; error?: string };
    if (action.type === "reset") {
      res = filmHalationWeaveActions.resetScope(scopeKey);
    } else if (action.type === "import") {
      res = filmHalationWeaveActions.importPackJson(scopeKey, action.rawJson);
    } else if (action.type === "clearQuarantine") {
      res = filmHalationWeaveActions.clearScopeQuarantine(scopeKey);
    } else {
      res = filmHalationWeaveActions.clearTopLevelCorruption();
    }

    setConfirmModal(null);
    if (!res.ok) {
      showError(res.error ?? "操作に失敗しました。");
    } else {
      const doneMsg =
        action.type === "reset"
          ? "既定の 35mm 標準映画バランスへ戻しました。"
          : action.type === "import"
            ? `演出パック「${action.label}」を読み込みました。`
            : action.type === "clearQuarantine"
              ? "このスコープの隔離を解除し、既定設定で再開しました。"
              : "保存領域の破損状態を解除しました。";
      showStatus(doneMsg);
    }
  }, [confirmModal, disabled, scopeKey, showError, showStatus]);

  const activeAlertText =
    localError ??
    (store.storageCorrupted
      ? (store.lastError ?? "保存領域が破損しているため保護ロック中です。")
      : store.quarantined
        ? `このスコープは隔離中です（${store.quarantineReason ?? "データ破損"}）。`
        : null);

  const activeAlertRef = useRef<string | null>(activeAlertText);
  activeAlertRef.current = activeAlertText;

  const triggerDownload = useCallback(
    (content: string, mimeType: string, filename: string, successLabel: string) => {
      let url: string | null = null;
      let link: HTMLAnchorElement | null = null;
      try {
        if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
          if (!activeAlertRef.current) showError("この環境ではファイル書き出しを利用できません。");
          return;
        }
        const blob = new Blob([content], { type: mimeType });
        const created = URL.createObjectURL(blob);
        if (!isValidBlobUrl(created)) {
          // Intentionally DO NOT call revokeObjectURL for invalid URL
          if (!activeAlertRef.current) {
            showError("安全なダウンロード URL を生成できなかったため書き出しを中止しました。");
          }
          return;
        }
        url = created;
        activeBlobUrlsRef.current.add(url);
        link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.style.display = "none";
        document.body.appendChild(link);
        tempLinksRef.current.add(link);
        link.click();
        if (!activeAlertRef.current) {
          showStatus(successLabel);
        }
      } catch {
        if (!activeAlertRef.current) {
          showError("ファイルの書き出しに失敗しました。");
        }
      } finally {
        if (link) {
          try {
            link.remove();
          } catch {}
          tempLinksRef.current.delete(link);
        }
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {}
          activeBlobUrlsRef.current.delete(url);
        }
      }
    },
    [showError, showStatus],
  );

  const handleExport = useCallback(
    (format: "json" | "csv" | "md" | "svg") => {
      if (disabled) return;
      if (format === "json") {
        const text = exportFilmHalationPackJson(store.config, scopeKey);
        triggerDownload(
          text,
          "application/json;charset=utf-8",
          "film-halation-weave.json",
          "JSON 演出パックを書き出しました。",
        );
        return;
      }
      if (format === "csv") {
        const text = exportFilmHalationCsv(store.config, evaluation, scopeKey);
        triggerDownload(
          text,
          "text/csv;charset=utf-8",
          "film-halation-weave.csv",
          "CSV 計測表を書き出しました。",
        );
        return;
      }
      if (format === "md") {
        const res = exportFilmHalationMarkdown(store.config, evaluation, scopeKey);
        if (!res.ok) {
          showError(res.error);
          return;
        }
        triggerDownload(
          res.markdown,
          "text/markdown;charset=utf-8",
          "film-halation-weave-spec.md",
          "Markdown 仕様書を書き出しました。",
        );
        return;
      }
      const svg = exportFilmHalationSvg(store.config, evaluation, detectCurrentTheme());
      triggerDownload(
        svg,
        "image/svg+xml;charset=utf-8",
        "film-halation-weave.svg",
        "SVG 図版を書き出しました。",
      );
    },
    [disabled, store.config, evaluation, scopeKey, triggerDownload, showError],
  );

  const handleImportFile = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const input = ev.currentTarget;
      // Stash selectedFile & clear input.value BEFORE abortActiveReader()
      const selectedFile = input.files?.[0] ?? null;
      input.value = "";
      abortActiveReader();

      if (!selectedFile) return;
      if (disabled || isProtected || !open) {
        showError("現在は演出パックを読み込めません。");
        return;
      }
      if (selectedFile.size <= 0) {
        showError("空のファイルは読み込めません。");
        return;
      }
      if (selectedFile.size > FILM_MAX_PACK_BYTES) {
        showError(`ファイルサイズが上限（${FILM_MAX_PACK_BYTES} B）を超えています。`);
        return;
      }

      const gen = readerGenRef.current;
      const expectedScope = scopeKey;
      const expectedProject = projectId;
      const reader = new FileReader();
      activeReaderRef.current = reader;

      reader.onabort = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (selfAbortedReaderRef.current.has(reader)) return;
        if (!mountedRef.current || gen !== readerGenRef.current) return;
        showError("ファイル読み込みが中断されました。");
      };

      reader.onerror = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (selfAbortedReaderRef.current.has(reader)) return;
        if (!mountedRef.current || gen !== readerGenRef.current) return;
        showError("ファイルの読み込み中にエラーが発生しました。");
      };

      reader.onload = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (!mountedRef.current || gen !== readerGenRef.current) return;
        const latestSnap = getFilmHalationSnapshot(expectedScope);
        if (
          !openRef.current ||
          disabledRef.current ||
          scopeKeyRef.current !== expectedScope ||
          projectIdRef.current !== expectedProject ||
          isProtectedRef.current ||
          latestSnap.storageCorrupted ||
          latestSnap.quarantined
        ) {
          return;
        }
        if (typeof reader.result !== "string") {
          showError("読み込み結果が文字列ではありません。");
          return;
        }
        if (utf8ByteLength(reader.result) > FILM_MAX_PACK_BYTES) {
          showError(`JSON サイズが上限（${FILM_MAX_PACK_BYTES} B UTF-8）を超えています。`);
          return;
        }
        const parsed = importFilmHalationPackJson(reader.result);
        if (!parsed.ok) {
          showError(parsed.error);
          return;
        }
        openConfirm({
          type: "import",
          rawJson: reader.result,
          label: parsed.value.label,
        });
      };

      try {
        reader.readAsText(selectedFile, "utf-8");
      } catch {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        showError("ファイル読み込みを開始できませんでした。");
      }
    },
    [abortActiveReader, disabled, isProtected, open, scopeKey, projectId, showError, openConfirm],
  );

  const statusToneClass =
    evaluation.status === "fail"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : evaluation.status === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  return (
    <section
      aria-label="物理フィルム光学・ゲートウィーブ検証"
      data-testid="film-halation-weave-studio"
      className="min-w-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] text-[10px] text-[var(--text-primary)]"
    >
      {/* Always-visible header toggle */}
      <button
        type="button"
        data-testid="film-halation-weave-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={disabled}
        onKeyDown={(ev) => handleGuardedKeyDown(ev, disabled, ["Enter", " "])}
        onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
        onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
        onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
        onClick={(ev) => {
          if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
          setOpen((prev) => !prev);
        }}
        className={`flex min-h-[26px] w-full min-w-0 items-center justify-between gap-1 bg-[var(--bg-surface)] px-1.5 py-1 text-left text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          )}
          <Film className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate font-semibold">光学・揺れ検証</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {FILM_GAUGE_SPECS[store.config.filmGauge].shortLabel}
          </span>
          <span
            data-testid="film-halation-weave-header-status"
            className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold ${statusToneClass}`}
          >
            {evaluation.status.toUpperCase()}
          </span>
        </span>
      </button>

      {/* Always-visible corruption / quarantine banner (even collapsed or disabled={true}) */}
      {isProtected && (
        <div
          data-testid="film-halation-weave-protection-banner"
          className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            <ShieldAlert className="h-3 w-3 shrink-0" />
            <span className="break-words">
              {store.storageCorrupted
                ? "保存領域全体が破損しています。通常保存を停止中です。"
                : "このスコープは破損のため隔離中です。"}
            </span>
          </span>
          <button
            type="button"
            data-testid="film-halation-weave-clear-protection-btn"
            disabled={disabled}
            onKeyDown={(ev) => handleGuardedKeyDown(ev, disabled, ["Enter", " "])}
            onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
            onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
            onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
            onClick={(ev) => {
              if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
              openConfirm({
                type: store.storageCorrupted ? "clearCorruption" : "clearQuarantine",
              });
            }}
            className={`shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CONTROL_CLASS}`}
          >
            {store.storageCorrupted ? "破損を解除" : "隔離を解除"}
          </button>
        </div>
      )}

      {/* Single exclusive live region */}
      {activeAlertText ? (
        <div
          id={alertId}
          role="alert"
          data-testid="film-halation-weave-live-alert"
          className="break-words border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {activeAlertText}
        </div>
      ) : statusMessage ? (
        <div
          role="status"
          data-testid="film-halation-weave-live-status"
          className="break-words border-t border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusMessage}
        </div>
      ) : null}

      {/* Expandable body */}
      {open && (
        <div
          id={bodyId}
          data-testid="film-halation-weave-body"
          className="min-w-0 space-y-2 overflow-x-hidden border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)]">
            {FILM_HALATION_SIMULATION_NOTICE}
          </p>

          {/* 4 Film gauge selector */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              フィルム規格
            </div>
            <div className="grid grid-cols-2 gap-1">
              {FILM_GAUGE_IDS.map((gaugeId: FilmGaugeId) => {
                const spec = FILM_GAUGE_SPECS[gaugeId];
                const active = store.config.filmGauge === gaugeId;
                const locked = disabled || isProtected;
                return (
                  <button
                    key={gaugeId}
                    type="button"
                    data-testid={`film-halation-weave-gauge-${gaugeId}`}
                    aria-pressed={active}
                    disabled={locked}
                    onKeyDown={(ev) => handleGuardedKeyDown(ev, locked, ["Enter", " "])}
                    onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                    onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                    onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                    onClick={(ev) => {
                      if (consumeBlockedKeyClick(ev) || locked || ev.currentTarget.disabled) return;
                      commitPatch({ filmGauge: gaugeId });
                    }}
                    className={`min-w-0 truncate rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
                    } ${DISABLED_CONTROL_CLASS}`}
                  >
                    {spec.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Pro presets */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              プロ演出見本
            </div>
            <div className="grid grid-cols-2 gap-1">
              {FILM_HALATION_PRESETS.map((preset) => {
                const active = store.config.presetId === preset.id;
                const locked = disabled || isProtected;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`film-halation-weave-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={locked}
                    onKeyDown={(ev) => handleGuardedKeyDown(ev, locked, ["Enter", " "])}
                    onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                    onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                    onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                    onClick={(ev) => {
                      if (consumeBlockedKeyClick(ev) || locked || ev.currentTarget.disabled) return;
                      const res = filmHalationWeaveActions.applyPreset(
                        scopeKey,
                        preset.id as FilmHalationPresetId,
                      );
                      if (!res.ok) showError(res.error ?? "見本の適用に失敗しました。");
                      else showStatus(`見本「${preset.label}」を適用しました。`);
                    }}
                    className={`min-w-0 truncate rounded-[2px] border px-1 py-1 text-left text-[10px] ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
                    } ${DISABLED_CONTROL_CLASS}`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-time SVGs */}
          <HighlightSpatialSvg config={store.config} evaluation={evaluation} />
          <GrainHalationCurveSvg evaluation={evaluation} />

          {/* Audit Status Card */}
          <div
            data-testid="film-halation-weave-audit-card"
            className={`min-w-0 rounded-[2px] border p-1.5 text-[10px] ${statusToneClass}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
              <span className="flex items-center gap-1">
                {evaluation.status === "pass" ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                )}
                <span>判定: {evaluation.status.toUpperCase()}</span>
              </span>
              <span className="font-timecode">
                拡大 {formatNum(evaluation.requiredOverscanScale, 4)}x
              </span>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-x-1 gap-y-0.5 text-[10px]">
              <span>ハロ面積: {formatNum(evaluation.halationCoveragePct, 1)}%</span>
              <span>白飛び: {formatNum(evaluation.flareClipRiskPct, 1)}%</span>
              <span>粒状Peak: {formatNum(evaluation.grainPeakDensity, 2)}</span>
              <span>明部保護: {formatNum(evaluation.highlightRetentionPct, 1)}%</span>
            </div>
            {evaluation.warnings.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-3.5 text-[10px]">
                {evaluation.warnings.map((w) => (
                  <li key={w} className="break-words">
                    {w}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Flare tone <select> with dual guard */}
          <label className="block space-y-0.5">
            <span className="block text-[10px] text-[var(--text-secondary)]">
              アナモルフィック色調
            </span>
            <select
              aria-label="アナモルフィックフレア色調"
              data-testid="film-halation-weave-flare-tone"
              disabled={disabled || isProtected}
              value={store.config.flareTone}
              onKeyDown={(ev) =>
                handleGuardedKeyDown(ev, disabled || isProtected, [
                  "Enter",
                  " ",
                  "ArrowUp",
                  "ArrowDown",
                ])
              }
              onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onChange={(ev) => {
                if (blockedKeyTargetRef.current === ev.currentTarget) {
                  blockedKeyTargetRef.current = null;
                  return;
                }
                if (disabled || isProtected || ev.currentTarget.disabled) return;
                commitPatch({ flareTone: ev.currentTarget.value as FlareToneId });
              }}
              className={`w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 py-0.5 text-[10px] text-[var(--select-fg)] ${DISABLED_CONTROL_CLASS}`}
            >
              {FLARE_TONE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          {/* Numeric controls (single column for crisp 229px mobile fit) */}
          <div className="space-y-1">
            {DRAFT_FIELDS.map((field) => {
              const lim = FILM_LIMITS[field];
              const meta = FIELD_META[field];
              const hasInvalid = invalidField === field && Boolean(activeAlertText);
              return (
                <div key={field} className="min-w-0 space-y-0.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span className="truncate">{meta.label}</span>
                    <span className="shrink-0 font-timecode">
                      {formatNum(store.config[field], 2)}
                      {meta.unit}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1">
                    <input
                      type="range"
                      min={lim.min}
                      max={lim.max}
                      step={meta.step}
                      aria-label={`${meta.label} スライダー`}
                      disabled={disabled || isProtected}
                      value={store.config[field]}
                      onChange={(ev) =>
                        commitPatch({
                          [field]: Number(ev.currentTarget.value),
                        } as Partial<FilmHalationWeaveConfig>)
                      }
                      className="st-range min-w-0 flex-1"
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={meta.label}
                      aria-invalid={hasInvalid ? "true" : undefined}
                      aria-describedby={hasInvalid ? alertId : undefined}
                      data-testid={`film-halation-weave-input-${field}`}
                      disabled={disabled || isProtected}
                      value={drafts[field]}
                      onChange={(ev) => {
                        const val = ev.currentTarget.value;
                        setDrafts((prev) => ({ ...prev, [field]: val }));
                      }}
                      onBlur={(ev) => commitNumericField(field, ev.currentTarget.value, true)}
                      onKeyDown={(ev) => {
                        if (isImeComposingKeyEvent(ev)) return;
                        if (ev.key === "Enter") {
                          ev.preventDefault();
                          commitNumericField(field, ev.currentTarget.value, false);
                        } else if (ev.key === "Escape" && !hasActiveModalEscapeHandler()) {
                          setDrafts((prev) => ({ ...prev, [field]: String(store.config[field]) }));
                          setInvalidField((prev) => (prev === field ? null : prev));
                          setLocalError(null);
                          ev.currentTarget.blur();
                        }
                      }}
                      className={`w-[46px] shrink-0 rounded-[2px] border px-1 py-0.5 text-right font-timecode text-[10px] text-[var(--text-primary)] ${
                        hasInvalid
                          ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)]"
                      } ${DISABLED_CONTROL_CLASS}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Undo / Redo / Reset / Import */}
          <div className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] pt-1.5">
            <button
              type="button"
              data-testid="film-halation-weave-undo-btn"
              disabled={disabled || isProtected || store.undoCount === 0}
              onKeyDown={(ev) =>
                handleGuardedKeyDown(ev, disabled || isProtected || store.undoCount === 0, [
                  "Enter",
                  " ",
                ])
              }
              onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onClick={(ev) => {
                if (
                  consumeBlockedKeyClick(ev) ||
                  disabled ||
                  isProtected ||
                  ev.currentTarget.disabled
                )
                  return;
                const res = filmHalationWeaveActions.undo(scopeKey);
                if (!res.ok) showError(res.error ?? "元に戻せません。");
              }}
              className={`flex min-w-0 items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span className="truncate">戻す({store.undoCount})</span>
            </button>
            <button
              type="button"
              data-testid="film-halation-weave-redo-btn"
              disabled={disabled || isProtected || store.redoCount === 0}
              onKeyDown={(ev) =>
                handleGuardedKeyDown(ev, disabled || isProtected || store.redoCount === 0, [
                  "Enter",
                  " ",
                ])
              }
              onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onClick={(ev) => {
                if (
                  consumeBlockedKeyClick(ev) ||
                  disabled ||
                  isProtected ||
                  ev.currentTarget.disabled
                )
                  return;
                const res = filmHalationWeaveActions.redo(scopeKey);
                if (!res.ok) showError(res.error ?? "やり直せません。");
              }}
              className={`flex min-w-0 items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span className="truncate">やり直し({store.redoCount})</span>
            </button>
            <button
              type="button"
              data-testid="film-halation-weave-reset-btn"
              disabled={disabled || isProtected}
              onKeyDown={(ev) => handleGuardedKeyDown(ev, disabled || isProtected, ["Enter", " "])}
              onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onClick={(ev) => {
                if (
                  consumeBlockedKeyClick(ev) ||
                  disabled ||
                  isProtected ||
                  ev.currentTarget.disabled
                )
                  return;
                openConfirm({ type: "reset" });
              }}
              className={`flex min-w-0 items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <RotateCcw className="h-3 w-3 shrink-0" />
              <span>初期化</span>
            </button>
            <button
              type="button"
              data-testid="film-halation-weave-import-btn"
              disabled={disabled || isProtected}
              onKeyDown={(ev) => handleGuardedKeyDown(ev, disabled || isProtected, ["Enter", " "])}
              onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
              onClick={(ev) => {
                if (
                  consumeBlockedKeyClick(ev) ||
                  disabled ||
                  isProtected ||
                  ev.currentTarget.disabled
                )
                  return;
                fileInputRef.current?.click();
              }}
              className={`flex min-w-0 items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>読込</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              data-testid="film-halation-weave-file-input"
              onChange={handleImportFile}
            />
          </div>

          {/* 4-format export buttons */}
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                ["json", "JSON書出"],
                ["csv", "CSV計測表"],
                ["md", "MD仕様書"],
                ["svg", "SVG図版"],
              ] as const
            ).map(([fmt, label]) => (
              <button
                key={fmt}
                type="button"
                data-testid={`film-halation-weave-export-${fmt}`}
                disabled={disabled}
                onKeyDown={(ev) => handleGuardedKeyDown(ev, disabled, ["Enter", " "])}
                onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
                  handleExport(fmt);
                }}
                className={`flex min-w-0 items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Confirmation modal (fixed inset-0; clear modal stays visible even if parent disabled={true}) */}
      {confirmModal && (open || isClearModal) && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="film-halation-weave-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="w-full max-w-[340px] space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[11px] text-[var(--text-primary)]">
            <h3 className="font-semibold">
              {confirmModal.action.type === "reset"
                ? "光学・揺れ検証を初期化しますか？"
                : confirmModal.action.type === "import"
                  ? "演出パックを適用しますか？"
                  : confirmModal.action.type === "clearQuarantine"
                    ? "このスコープの隔離を解除しますか？"
                    : "保存領域の破損状態を解除しますか？"}
            </h3>
            <p className="text-[10px] text-[var(--text-secondary)]">
              {confirmModal.action.type === "reset"
                ? "現在の設定は履歴に残り、あとで元に戻せます。"
                : confirmModal.action.type === "import"
                  ? `「${confirmModal.action.label}」を現在のスコープへ適用します。変更前は履歴に残ります。`
                  : confirmModal.action.type === "clearQuarantine"
                    ? "隔離された破損データを破棄し、このスコープのみ既定設定で再開します。"
                    : "破損した保存領域を消去し、全スコープを既定設定で再開します。"}
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="film-halation-weave-confirm-cancel"
                onClick={() => setConfirmModal(null)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="film-halation-weave-confirm-ok"
                disabled={disabled}
                onKeyDown={(ev) => handleGuardedKeyDown(ev, disabled, ["Enter", " "])}
                onKeyUp={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onBlur={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onPointerDown={(ev) => clearBlockedKeyTarget(ev.currentTarget)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
                  handleConfirmAction();
                }}
                className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_CONTROL_CLASS}`}
              >
                確定
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
