/**
 * Auto Expression & Multilingual Lipsync Studio Panel (Issue #1375).
 *
 * Mounted collapsed at the bottom of `LipsyncEvalPanel` with minimal footprint.
 * - Frontend-only local deterministic simulation (no audio recognition or network I/O).
 * - Zero `localStorage.setItem` / `removeItem` while collapsed or hydrating.
 * - Quarantine / corruption banner & recovery confirmation modal ALWAYS visible (even when collapsed or `disabled={true}`).
 * - Strict LIFO Escape via `registerModalEscapeHandler` (zero global keydown listener).
 * - Single exclusive `role="alert"` / `role="status"` live region inside this studio scope.
 * - Strict FileReader generation management, 3-point blob URL validation, dual button guards,
 *   IME/repeat/modifier pass-through, and theme.css tokens only (zero hardcoded colors / <10px fonts).
 */

import {
  AlertTriangle,
  AudioWaveform,
  CheckCircle2,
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
  EXPRESSION_CONFIG_LIMITS,
  EXPRESSION_DOWNLOAD_FILENAMES,
  EXPRESSION_LIPSYNC_SIMULATION_NOTICE,
  EXPRESSION_MAX_LABEL_LENGTH,
  EXPRESSION_MAX_PACK_BYTES,
  EXPRESSION_MAX_SCRIPT_LENGTH,
  EXPRESSION_PRESETS,
  type ExpressionLipsyncConfig,
  type ExpressionLipsyncEvaluation,
  type ExpressionPresetId,
  type ExpressionViseme,
  evaluateExpressionLipsync,
  exportExpressionCsv,
  exportExpressionMarkdown,
  exportExpressionPackJson,
  exportExpressionSvg,
  importExpressionPackJson,
  LANGUAGE_MODE_LABELS,
  type LipsyncFps,
  type LipsyncKomaStep,
  type LipsyncLanguageMode,
  parseLipsyncPhonemes,
  utf8ByteLength,
} from "./autoExpressionLipsyncEngine";
import {
  autoExpressionLipsyncActions,
  getExpressionProjectSnapshot,
  normalizeExpressionProjectKey,
  useAutoExpressionLipsync,
} from "./autoExpressionLipsyncStore";

export interface AutoExpressionLipsyncStudioPanelProps {
  readonly projectId?: string | null;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

type ConfirmAction =
  | { readonly type: "reset" }
  | { readonly type: "import"; readonly rawJson: string; readonly label: string }
  | { readonly type: "clearQuarantine" }
  | { readonly type: "clearCorruption" };

interface ConfirmModalState {
  readonly id: number;
  readonly action: ConfirmAction;
}

type NumericField =
  | "durationSec"
  | "minVisemeHoldFrames"
  | "blinkIntervalSec"
  | "blinkDurationFrames"
  | "browEmphasisGain"
  | "headNodGain";

type InvalidFieldKey = NumericField | "scriptText" | "label";

interface DraftState {
  readonly label: string;
  readonly scriptText: string;
  readonly durationSec: string;
  readonly minVisemeHoldFrames: string;
  readonly blinkIntervalSec: string;
  readonly blinkDurationFrames: string;
  readonly browEmphasisGain: string;
  readonly headNodGain: string;
}

function configToDrafts(cfg: ExpressionLipsyncConfig): DraftState {
  return {
    label: cfg.label,
    scriptText: cfg.scriptText,
    durationSec: String(cfg.durationSec),
    minVisemeHoldFrames: String(cfg.minVisemeHoldFrames),
    blinkIntervalSec: String(cfg.blinkIntervalSec),
    blinkDurationFrames: String(cfg.blinkDurationFrames),
    browEmphasisGain: String(cfg.browEmphasisGain),
    headNodGain: String(cfg.headNodGain),
  };
}

function isValidBlobUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  if (!url.startsWith("blob:")) return false;
  if (url.length <= 5 || url.length > 2048) return false;
  for (let i = 0; i < url.length; i += 1) {
    const c = url.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return false;
  }
  return true;
}

function detectCurrentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function visemeTokenVar(viseme: ExpressionViseme): string {
  switch (viseme) {
    case "A":
      return "var(--axis-x-fg)";
    case "I":
      return "var(--accent-focus)";
    case "U":
      return "var(--tone-purple-icon)";
    case "E":
      return "var(--status-ok)";
    case "O":
      return "var(--status-warn)";
    case "BMP":
      return "var(--text-secondary)";
    case "FV":
      return "var(--tone-cyan-fg)";
    case "L":
      return "var(--axis-y-fg)";
    case "WQ":
      return "var(--badge-bonus-fg)";
    default:
      return "var(--border-default)";
  }
}

function XSheetTimelineSvg({ evaluation }: { readonly evaluation: ExpressionLipsyncEvaluation }) {
  const width = 640;
  const height = 196;
  const padX = 52;
  const trackW = width - padX - 10;
  const total = Math.max(1, evaluation.frames.length);
  const cellW = trackW / total;

  const browPts = evaluation.frames
    .map(
      (fr, idx) =>
        `${(padX + (idx + 0.5) * cellW).toFixed(1)},${(116 - fr.browOffset * 16).toFixed(1)}`,
    )
    .join(" ");

  const headPts = evaluation.frames
    .map(
      (fr, idx) =>
        `${(padX + (idx + 0.5) * cellW).toFixed(1)},${(166 - (fr.headPitchDeg / 15) * 14).toFixed(1)}`,
    )
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
      role="img"
      aria-label="フレーム別マルチトラック X-Sheet タイムライン図"
      data-testid="auto-expression-xsheet-svg"
    >
      <text x="8" y="34" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        口形
      </text>
      <text x="8" y="72" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        瞬目
      </text>
      <text x="8" y="120" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        眉
      </text>
      <text x="8" y="170" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        頭傾き
      </text>

      {/* Track backgrounds */}
      <rect x={padX} y="16" width={trackW} height="28" fill="var(--meter-track-bg)" rx="1" />
      <rect x={padX} y="56" width={trackW} height="20" fill="var(--meter-track-bg)" rx="1" />
      <line
        x1={padX}
        y1="116"
        x2={padX + trackW}
        y2="116"
        stroke="var(--border-default)"
        strokeDasharray="3 3"
      />
      <line
        x1={padX}
        y1="166"
        x2={padX + trackW}
        y2="166"
        stroke="var(--border-default)"
        strokeDasharray="3 3"
      />

      {evaluation.frames.map((fr, idx) => {
        const x = padX + idx * cellW;
        const cw = Math.max(0.8, cellW - 0.5);
        return (
          <g key={`f-${fr.frameIndex}`}>
            <rect x={x} y="16" width={cw} height="28" fill={visemeTokenVar(fr.viseme)} />
            {fr.emphasis && <rect x={x} y="10" width={cw} height="4" fill="var(--status-warn)" />}
            {fr.isChatterFrame && (
              <rect x={x} y="46" width={cw} height="4" fill="var(--status-danger)" />
            )}
            {fr.blinkState !== "open" && (
              <rect
                x={x}
                y={fr.blinkState === "closed" ? 56 : 65}
                width={cw}
                height={fr.blinkState === "closed" ? 20 : 11}
                fill={
                  fr.isEmphasisBlinkCollision ? "var(--status-danger)" : "var(--tone-purple-icon)"
                }
              />
            )}
          </g>
        );
      })}

      <polyline points={browPts} fill="none" stroke="var(--status-ok)" strokeWidth="1.8" />
      <polyline points={headPts} fill="none" stroke="var(--accent-focus)" strokeWidth="1.8" />
    </svg>
  );
}

function ApertureDistributionSvg({
  evaluation,
}: {
  readonly evaluation: ExpressionLipsyncEvaluation;
}) {
  const width = 460;
  const height = 160;
  const dist = evaluation.visemeDistribution;
  const maxRatio = Math.max(10, ...dist.map((d) => d.ratioPct));
  const barAreaX = 8;
  const barAreaW = 220;
  const barTop = 26;
  const barH = 98;
  const slotW = barAreaW / Math.max(1, dist.length);
  const barW = Math.max(8, slotW - 4);

  const curveX = 248;
  const curveW = 200;
  const curveTop = 26;
  const curveH = 98;
  const total = Math.max(1, evaluation.frames.length);
  const curvePts = evaluation.frames
    .map((fr, idx) => {
      const x = curveX + (total === 1 ? curveW / 2 : (idx / (total - 1)) * curveW);
      const y = curveTop + (1 - fr.aperture) * curveH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
      role="img"
      aria-label="口形出現分布バーおよびフレーム別開口度エンベロープ曲線図"
      data-testid="auto-expression-aperture-svg"
    >
      <text x="10" y="16" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        口形分布 (%)
      </text>
      <text x="248" y="16" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        開口度エンベロープ (0..1)
      </text>

      {dist.map((item, idx) => {
        const x = barAreaX + idx * slotW + (slotW - barW) / 2;
        const h = Math.max(2, (item.ratioPct / maxRatio) * barH);
        const y = barTop + barH - h;
        return (
          <g key={`d-${item.viseme}`}>
            <rect x={x} y={barTop} width={barW} height={barH} fill="var(--meter-track-bg)" rx="1" />
            <rect x={x} y={y} width={barW} height={h} fill={visemeTokenVar(item.viseme)} rx="1" />
            <text
              x={x + barW / 2}
              y={height - 16}
              textAnchor="middle"
              fill="var(--canvas-hud-muted)"
              fontSize="10"
              fontFamily="sans-serif"
            >
              {item.viseme === "Rest" ? "閉" : item.viseme}
            </text>
          </g>
        );
      })}

      <rect
        x={curveX}
        y={curveTop}
        width={curveW}
        height={curveH}
        fill="var(--meter-track-bg)"
        rx="2"
      />
      <line
        x1={curveX}
        y1={curveTop + curveH * 0.5}
        x2={curveX + curveW}
        y2={curveTop + curveH * 0.5}
        stroke="var(--border-default)"
        strokeDasharray="3 3"
      />
      <polyline points={curvePts} fill="none" stroke="var(--status-warn)" strokeWidth="2" />
      <text
        x={curveX}
        y={height - 16}
        fill="var(--canvas-hud-muted)"
        fontSize="10"
        fontFamily="sans-serif"
      >
        1F
      </text>
      <text
        x={curveX + curveW}
        y={height - 16}
        textAnchor="end"
        fill="var(--canvas-hud-muted)"
        fontSize="10"
        fontFamily="sans-serif"
      >
        {total}F
      </text>
    </svg>
  );
}

export function AutoExpressionLipsyncStudioPanel({
  projectId,
  disabled = false,
  defaultOpen = false,
}: AutoExpressionLipsyncStudioPanelProps) {
  const projectKey = useMemo(() => normalizeExpressionProjectKey(projectId), [projectId]);
  const store = useAutoExpressionLipsync(projectId);
  const [open, setOpen] = useState(defaultOpen);
  const [drafts, setDrafts] = useState<DraftState>(() => configToDrafts(store.config));
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<InvalidFieldKey>>(() => new Set());
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);

  const confirmSeqRef = useRef(1);
  const executedConfirmRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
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
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const projectKeyRef = useRef(projectKey);
  projectKeyRef.current = projectKey;
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const tempLinksRef = useRef<Set<HTMLAnchorElement>>(new Set());

  const isProtected = store.storageCorrupted || store.quarantined;
  const isProtectedRef = useRef(isProtected);
  isProtectedRef.current = isProtected;
  const isClearModal =
    confirmModal?.action.type === "clearQuarantine" ||
    confirmModal?.action.type === "clearCorruption";

  const evaluation = useMemo(() => evaluateExpressionLipsync(store.config), [store.config]);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      selfAbortedReaderRef.current.add(reader);
      try {
        reader.abort();
      } catch {}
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

  const releaseBlockedKey = useCallback(() => {
    blockedKeyTargetRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const handlePointerDown = () => releaseBlockedKey();
    if (typeof window !== "undefined") {
      window.addEventListener("blur", releaseBlockedKey);
      window.addEventListener("keyup", releaseBlockedKey, true);
      window.addEventListener("pointerdown", handlePointerDown, true);
    }
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      cleanupDownloads();
      if (typeof window !== "undefined") {
        window.removeEventListener("blur", releaseBlockedKey);
        window.removeEventListener("keyup", releaseBlockedKey, true);
        window.removeEventListener("pointerdown", handlePointerDown, true);
      }
    };
  }, [abortActiveReader, cleanupDownloads, releaseBlockedKey]);

  const prevProjectKeyRef = useRef(projectKey);
  useEffect(() => {
    if (prevProjectKeyRef.current !== projectKey) {
      prevProjectKeyRef.current = projectKey;
      abortActiveReader();
      setConfirmModal(null);
      setInvalidFields(new Set());
      setLocalError(null);
      setStatusMessage(null);
      setDrafts(configToDrafts(store.config));
    }
  }, [projectKey, store.config, abortActiveReader]);

  useEffect(() => {
    setDrafts(configToDrafts(store.config));
    setInvalidFields(new Set());
  }, [store.config]);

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

  useEffect(() => {
    if (disabled) {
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

  // Register LIFO Escape handler ONLY while confirm modal is visible (zero window keydown listener)
  useEffect(() => {
    if (!confirmModal) return;
    return registerModalEscapeHandler(() => {
      setConfirmModal(null);
    });
  }, [confirmModal]);

  const showError = useCallback((msg: string) => {
    setStatusMessage(null);
    setLocalError(msg);
  }, []);

  const showStatus = useCallback((msg: string) => {
    setLocalError(null);
    setStatusMessage(msg);
  }, []);

  const markFieldInvalid = useCallback((field: InvalidFieldKey, isInvalid: boolean) => {
    setInvalidFields((prev) => {
      const next = new Set(prev);
      if (isInvalid) next.add(field);
      else next.delete(field);
      return next;
    });
  }, []);

  const openConfirm = useCallback((action: ConfirmAction) => {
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

  const handleButtonKeyDown = useCallback(
    (ev: ReactKeyboardEvent<HTMLButtonElement>, locked: boolean) => {
      // Never block IME composing, repeat, or modifier shortcuts
      if (isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey) {
        return;
      }
      if (ev.key !== "Enter" && ev.key !== " ") return;
      if (locked || ev.currentTarget.disabled) {
        blockedKeyTargetRef.current = ev.currentTarget;
        ev.stopPropagation();
      }
    },
    [],
  );

  const commitPatch = useCallback(
    (patch: Partial<ExpressionLipsyncConfig>): boolean => {
      if (disabled || isProtected) {
        showError(
          disabled
            ? "現在は操作が無効化されています。"
            : "保存領域が保護ロック中のため変更を保存できません。",
        );
        return false;
      }
      const res = autoExpressionLipsyncActions.commitConfig(
        projectId,
        {
          ...store.config,
          ...patch,
          presetId: patch.presetId !== undefined ? patch.presetId : null,
        },
        true,
      );
      if (!res.ok) {
        showError(res.error ?? "設定の更新に失敗しました。");
        return false;
      }
      setLocalError(null);
      return true;
    },
    [disabled, isProtected, projectId, store.config, showError],
  );

  const commitNumericField = useCallback(
    (field: NumericField, rawValue: string, revertOnInvalid: boolean) => {
      if (disabled || isProtected) return;
      const spec = EXPRESSION_CONFIG_LIMITS[field];
      const normalized = normalizeNumericDraftText(rawValue);
      const parsed = normalized.length > 0 ? Number(normalized) : Number.NaN;
      const requireInt = field === "minVisemeHoldFrames" || field === "blinkDurationFrames";
      const valid =
        Number.isFinite(parsed) &&
        (!requireInt || Number.isInteger(parsed)) &&
        parsed >= spec.min &&
        parsed <= spec.max;
      if (!valid) {
        markFieldInvalid(field, true);
        if (revertOnInvalid) {
          setDrafts((prev) => ({ ...prev, [field]: String(store.config[field]) }));
          showError(
            `${spec.label} は ${spec.min}〜${spec.max} の${requireInt ? "整数" : "数値"}で入力してください。`,
          );
        } else {
          showError(
            `${spec.label} は ${spec.min}〜${spec.max} の${requireInt ? "整数" : "数値"}で入力してください。`,
          );
        }
        return;
      }
      const nextVal = Object.is(parsed, -0) ? 0 : parsed;
      markFieldInvalid(field, false);
      setDrafts((prev) => ({ ...prev, [field]: String(nextVal) }));
      commitPatch({ [field]: nextVal } as Partial<ExpressionLipsyncConfig>);
    },
    [disabled, isProtected, store.config, commitPatch, showError, markFieldInvalid],
  );

  const commitScriptText = useCallback(
    (rawValue: string) => {
      if (disabled || isProtected) return;
      const trimmed = rawValue.trim();
      const len = Array.from(trimmed).length;
      const parsed = parseLipsyncPhonemes(store.config.languageMode, trimmed);
      if (len < 1 || len > EXPRESSION_MAX_SCRIPT_LENGTH || parsed.phonemeCount === 0) {
        markFieldInvalid("scriptText", true);
        showError(
          `台詞は 1〜${EXPRESSION_MAX_SCRIPT_LENGTH} 文字で、発音できる文字を含めて入力してください。`,
        );
        return;
      }
      if (!commitPatch({ scriptText: trimmed })) {
        markFieldInvalid("scriptText", true);
        return;
      }
      markFieldInvalid("scriptText", false);
    },
    [disabled, isProtected, store.config.languageMode, commitPatch, showError, markFieldInvalid],
  );

  const commitLabelText = useCallback(
    (rawValue: string) => {
      if (disabled || isProtected) return;
      const trimmed = rawValue.trim();
      const len = Array.from(trimmed).length;
      if (len < 1 || len > EXPRESSION_MAX_LABEL_LENGTH) {
        markFieldInvalid("label", true);
        showError(`ラベルは 1〜${EXPRESSION_MAX_LABEL_LENGTH} 文字で入力してください。`);
        return;
      }
      if (!commitPatch({ label: trimmed })) {
        markFieldInvalid("label", true);
        return;
      }
      markFieldInvalid("label", false);
    },
    [disabled, isProtected, commitPatch, showError, markFieldInvalid],
  );

  const handleConfirmAction = useCallback(() => {
    if (!confirmModal) return;
    if (disabled) {
      showError("現在は操作が無効化されています。");
      return;
    }
    const action = confirmModal.action;
    if (executedConfirmRef.current.has(action)) return;
    executedConfirmRef.current.add(action);

    let res: { ok: boolean; error?: string };
    if (action.type === "reset") {
      res = autoExpressionLipsyncActions.resetProject(projectId);
    } else if (action.type === "import") {
      res = autoExpressionLipsyncActions.importPackJson(projectId, action.rawJson);
    } else if (action.type === "clearQuarantine") {
      res = autoExpressionLipsyncActions.clearScopeQuarantine(projectId);
    } else {
      res = autoExpressionLipsyncActions.clearTopLevelCorruption(projectId);
    }

    setConfirmModal(null);
    if (!res.ok) {
      showError(res.error ?? "操作に失敗しました。");
    } else {
      const doneMsg =
        action.type === "reset"
          ? "既定のアニメ日本語会話見本へ戻しました。"
          : action.type === "import"
            ? `設定パック「${action.label}」を読み込みました。`
            : action.type === "clearQuarantine"
              ? "この作品の隔離を解除し、既定設定で再開しました。"
              : "保存領域の破損状態を解除しました。";
      showStatus(doneMsg);
    }
  }, [confirmModal, disabled, projectId, showError, showStatus]);

  const triggerDownload = useCallback(
    (content: string, mimeType: string, filename: string): boolean => {
      let url: string | null = null;
      let link: HTMLAnchorElement | null = null;
      try {
        if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
          showError("この環境ではファイル書き出しを利用できません。");
          return false;
        }
        const blob = new Blob([content], { type: mimeType });
        const created = URL.createObjectURL(blob);
        if (!isValidBlobUrl(created)) {
          showError("安全なダウンロード URL を生成できなかったため書き出しを中止しました。");
          return false;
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
        return true;
      } catch {
        showError("ファイルの書き出しに失敗しました。");
        return false;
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
    [showError],
  );

  const handleExport = useCallback(
    (format: "json" | "csv" | "md" | "svg") => {
      if (disabled) return;
      if (format === "json") {
        const text = exportExpressionPackJson(store.config, evaluation);
        if (
          triggerDownload(
            text,
            "application/json;charset=utf-8",
            EXPRESSION_DOWNLOAD_FILENAMES.json,
          )
        ) {
          showStatus("JSON 表情リグパックを書き出しました。");
        }
        return;
      }
      if (format === "csv") {
        const text = exportExpressionCsv(store.config, evaluation);
        if (triggerDownload(text, "text/csv;charset=utf-8", EXPRESSION_DOWNLOAD_FILENAMES.csv)) {
          showStatus("CSV X-Sheet タイムシートを書き出しました。");
        }
        return;
      }
      if (format === "md") {
        const res = exportExpressionMarkdown(store.config, evaluation);
        if (!res.ok) {
          showError(res.error);
          return;
        }
        if (
          triggerDownload(
            res.markdown,
            "text/markdown;charset=utf-8",
            EXPRESSION_DOWNLOAD_FILENAMES.md,
          )
        ) {
          showStatus("Markdown 口パク・表情演出指示書を書き出しました。");
        }
        return;
      }
      const svg = exportExpressionSvg(store.config, evaluation, detectCurrentTheme());
      if (triggerDownload(svg, "image/svg+xml;charset=utf-8", EXPRESSION_DOWNLOAD_FILENAMES.svg)) {
        showStatus("SVG タイムライン・開口度図を書き出しました。");
      }
    },
    [disabled, store.config, evaluation, triggerDownload, showError, showStatus],
  );

  const handleImportFile = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const input = ev.currentTarget;
      // Extract selectedFile BEFORE abortActiveReader()
      const selectedFile = input.files?.[0] ?? null;
      input.value = "";
      abortActiveReader();

      if (!selectedFile) return;
      if (disabled || isProtected || !open) {
        showError("現在は設定パックを読み込めません。");
        return;
      }
      if (selectedFile.size <= 0) {
        showError("空のファイルは読み込めません。");
        return;
      }
      if (selectedFile.size > EXPRESSION_MAX_PACK_BYTES) {
        showError(`ファイルサイズが上限（${EXPRESSION_MAX_PACK_BYTES} B）を超えています。`);
        return;
      }

      const gen = readerGenRef.current;
      const expectedProjectKey = projectKey;
      const expectedProjectId = projectId;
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
        if (!mountedRef.current || gen !== readerGenRef.current) return;
        showError("ファイルの読み込み中にエラーが発生しました。");
      };

      reader.onload = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (!mountedRef.current || gen !== readerGenRef.current) return;
        const latestSnap = getExpressionProjectSnapshot(expectedProjectId);
        if (
          !openRef.current ||
          disabledRef.current ||
          projectKeyRef.current !== expectedProjectKey ||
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
        if (utf8ByteLength(reader.result) > EXPRESSION_MAX_PACK_BYTES) {
          showError(`JSON サイズが上限（${EXPRESSION_MAX_PACK_BYTES} B UTF-8）を超えています。`);
          return;
        }
        const parsed = importExpressionPackJson(reader.result);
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
    [abortActiveReader, disabled, isProtected, open, projectKey, projectId, showError, openConfirm],
  );

  // Exclusive single live region inside this studio scope
  const activeAlertText =
    localError ??
    (store.storageCorrupted
      ? (store.lastError ?? "保存領域が破損しているため保護ロック中です。")
      : store.quarantined
        ? `この作品の設定は隔離中です（${store.quarantineReason ?? "データ破損"}）。`
        : null);

  const verdictBadgeClass =
    evaluation.verdict === "fail"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : evaluation.verdict === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  const alertId = "auto-expression-lipsync-alert";
  const isEditLocked = disabled || isProtected;

  return (
    <section
      aria-label="自動リップシンク音素・副次表情スタジオ"
      data-testid="auto-expression-lipsync-studio"
      className="mt-2 min-w-0 shrink-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-subbar)] text-[10px] text-[var(--text-primary)]"
    >
      {/* Always-visible header toggle */}
      <button
        type="button"
        data-testid="auto-expression-lipsync-toggle"
        aria-expanded={open}
        aria-controls="auto-expression-lipsync-body"
        disabled={disabled}
        onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
        onClick={(ev) => {
          if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
          setOpen((prev) => !prev);
        }}
        className="flex min-h-[28px] w-full flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-transparent bg-[var(--bg-surface)] px-2.5 py-1 text-left text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          )}
          <AudioWaveform className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate font-semibold">自動リップシンク音素・副次表情スタジオ</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {store.config.fps}fps / {store.config.komaStep}コマ打ち
          </span>
          <span
            data-testid="auto-expression-header-verdict"
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${verdictBadgeClass}`}
          >
            {evaluation.verdict.toUpperCase()}
          </span>
        </span>
      </button>

      {/* Always-visible corruption / quarantine banner (even when collapsed or disabled) */}
      {isProtected && (
        <div
          data-testid="auto-expression-protection-banner"
          className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">
              {store.storageCorrupted
                ? "保存領域が破損しているため保護ロック中です。"
                : "この作品の設定が破損したため隔離中です。"}
            </span>
          </span>
          <button
            type="button"
            data-testid="auto-expression-clear-protection-btn"
            disabled={disabled}
            onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
            onClick={(ev) => {
              if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
              openConfirm({
                type: store.storageCorrupted ? "clearCorruption" : "clearQuarantine",
              });
            }}
            className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
          >
            保護を解除
          </button>
        </div>
      )}

      {/* Single exclusive role="alert" OR role="status" */}
      {activeAlertText ? (
        <div
          id={alertId}
          role="alert"
          aria-live="assertive"
          data-testid="auto-expression-alert"
          className="flex items-start gap-1.5 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="min-w-0 break-words">{activeAlertText}</span>
        </div>
      ) : statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="auto-expression-status"
          className="flex items-start gap-1.5 border-t border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="min-w-0 break-words">{statusMessage}</span>
        </div>
      ) : null}

      {/* Expandable Studio Body */}
      {open && (
        <div
          id="auto-expression-lipsync-body"
          data-testid="auto-expression-lipsync-body"
          className="space-y-2.5 border-t border-[var(--border-default)] p-2.5"
        >
          {/* Simulation Notice */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
            <span>{EXPRESSION_LIPSYNC_SIMULATION_NOTICE}</span>
            <span className="font-timecode text-[var(--text-primary)]">
              総 {evaluation.totalFrames}F / 音素 {evaluation.phonemeCount} / 平均{" "}
              {evaluation.avgFramesPerPhoneme}F
            </span>
          </div>

          {/* Preset & Language selectors */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">演出見本 (6種)</span>
              <select
                data-testid="auto-expression-preset-select"
                disabled={isEditLocked}
                value={store.config.presetId ?? ""}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const val = ev.currentTarget.value as ExpressionPresetId;
                  if (!val) return;
                  const res = autoExpressionLipsyncActions.applyPreset(projectId, val);
                  if (!res.ok) showError(res.error ?? "見本を適用できませんでした。");
                  else
                    showStatus(
                      `見本「${EXPRESSION_PRESETS.find((p) => p.id === val)?.label ?? val}」を適用しました。`,
                    );
                }}
                className="h-[26px] w-full rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px]"
              >
                <option value="">カスタム設定</option>
                {EXPRESSION_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}（{p.expectedVerdict.toUpperCase()}）
                  </option>
                ))}
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">言語音素方式</span>
              <select
                data-testid="auto-expression-lang-select"
                disabled={isEditLocked}
                value={store.config.languageMode}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  commitPatch({ languageMode: ev.currentTarget.value as LipsyncLanguageMode });
                }}
                className="h-[26px] w-full rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px]"
              >
                <option value="ja_vowel_6">{LANGUAGE_MODE_LABELS.ja_vowel_6}</option>
                <option value="en_preston_blair_10">
                  {LANGUAGE_MODE_LABELS.en_preston_blair_10}
                </option>
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">フレームレート</span>
              <select
                data-testid="auto-expression-fps-select"
                disabled={isEditLocked}
                value={String(store.config.fps)}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const fps = Number(ev.currentTarget.value) === 30 ? 30 : 24;
                  commitPatch({ fps: fps as LipsyncFps });
                }}
                className="h-[26px] w-full rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px]"
              >
                <option value="24">24 fps（アニメ標準）</option>
                <option value="30">30 fps（動画・VTuber）</option>
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">コマ打ち間隔</span>
              <select
                data-testid="auto-expression-koma-select"
                disabled={isEditLocked}
                value={String(store.config.komaStep)}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const raw = Number(ev.currentTarget.value);
                  const step: LipsyncKomaStep = raw === 3 ? 3 : raw === 2 ? 2 : 1;
                  commitPatch({ komaStep: step });
                }}
                className="h-[26px] w-full rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px]"
              >
                <option value="1">1 コマ打ち（フル）</option>
                <option value="2">2 コマ打ち（リミテッド）</option>
                <option value="3">3 コマ打ち（省コマ）</option>
              </select>
            </label>
          </div>

          {/* Script & Label inputs */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-secondary)]">カット／演出ラベル</span>
              <input
                type="text"
                data-testid="auto-expression-label-input"
                disabled={isEditLocked}
                aria-invalid={invalidFields.has("label") ? "true" : undefined}
                aria-describedby={
                  invalidFields.has("label") && activeAlertText ? alertId : undefined
                }
                value={drafts.label}
                onChange={(ev) => setDrafts((prev) => ({ ...prev, label: ev.currentTarget.value }))}
                onBlur={(ev) => commitLabelText(ev.currentTarget.value)}
                onKeyDown={(ev) => {
                  if (isImeComposingKeyEvent(ev)) return;
                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    commitLabelText(ev.currentTarget.value);
                  } else if (ev.key === "Escape" && !hasActiveModalEscapeHandler()) {
                    setDrafts((prev) => ({ ...prev, label: store.config.label }));
                    markFieldInvalid("label", false);
                    setLocalError(null);
                    ev.currentTarget.blur();
                  }
                }}
                className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>

            <label className="flex min-w-0 flex-col gap-0.5 sm:col-span-2">
              <span className="text-[10px] text-[var(--text-secondary)]">
                台詞テキスト（日本語かな／英語・感嘆符で強調）
              </span>
              <input
                type="text"
                data-testid="auto-expression-script-input"
                disabled={isEditLocked}
                aria-invalid={invalidFields.has("scriptText") ? "true" : undefined}
                aria-describedby={
                  invalidFields.has("scriptText") && activeAlertText ? alertId : undefined
                }
                value={drafts.scriptText}
                onChange={(ev) =>
                  setDrafts((prev) => ({ ...prev, scriptText: ev.currentTarget.value }))
                }
                onBlur={(ev) => commitScriptText(ev.currentTarget.value)}
                onKeyDown={(ev) => {
                  if (isImeComposingKeyEvent(ev)) return;
                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    commitScriptText(ev.currentTarget.value);
                  } else if (ev.key === "Escape" && !hasActiveModalEscapeHandler()) {
                    setDrafts((prev) => ({ ...prev, scriptText: store.config.scriptText }));
                    markFieldInvalid("scriptText", false);
                    setLocalError(null);
                    ev.currentTarget.blur();
                  }
                }}
                className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] disabled:opacity-100"
              />
            </label>
          </div>

          {/* Numeric controls */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                ["durationSec", 0.1],
                ["minVisemeHoldFrames", 1],
                ["blinkIntervalSec", 0.1],
                ["blinkDurationFrames", 1],
                ["browEmphasisGain", 0.05],
                ["headNodGain", 0.05],
              ] as const
            ).map(([field, step]) => {
              const spec = EXPRESSION_CONFIG_LIMITS[field];
              const isInvalid = invalidFields.has(field);
              return (
                <label
                  key={field}
                  className="flex min-w-0 flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                >
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="truncate text-[var(--text-secondary)]">{spec.label}</span>
                    <span className="font-timecode shrink-0 text-[var(--text-primary)]">
                      {spec.min}〜{spec.max}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={spec.min}
                      max={spec.max}
                      step={step}
                      disabled={isEditLocked}
                      value={store.config[field]}
                      onChange={(ev) => {
                        const v = Number(ev.currentTarget.value);
                        if (Number.isFinite(v))
                          commitPatch({ [field]: v } as Partial<ExpressionLipsyncConfig>);
                      }}
                      className="st-range min-w-0 flex-1"
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid={`auto-expression-input-${field}`}
                      disabled={isEditLocked}
                      aria-invalid={isInvalid ? "true" : undefined}
                      aria-describedby={isInvalid && activeAlertText ? alertId : undefined}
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
                          markFieldInvalid(field, false);
                          setLocalError(null);
                          ev.currentTarget.blur();
                        }
                      }}
                      className="font-timecode w-[52px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right text-[10px] text-[var(--text-primary)] disabled:opacity-100"
                    />
                  </div>
                </label>
              );
            })}
          </div>

          {/* Blink emphasis avoidance toggle + KPI summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
            <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="auto-expression-avoid-blink-toggle"
                disabled={isEditLocked}
                checked={store.config.avoidBlinkOnEmphasis}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  commitPatch({ avoidBlinkOnEmphasis: ev.currentTarget.checked });
                }}
              />
              <span>強調母音・大開口コマのまばたきを回避</span>
            </label>
            <div className="flex flex-wrap items-center gap-2 font-timecode text-[10px]">
              <span data-testid="auto-expression-metric-changes">
                切替 {evaluation.visemeChangeCount}回 ({evaluation.visemeChangesPerSec}/s)
              </span>
              <span data-testid="auto-expression-metric-chatter">
                チャタ {evaluation.chatterTransitionCount} ({evaluation.chatterRatioPct}%)
              </span>
              <span data-testid="auto-expression-metric-blink">
                瞬目 {evaluation.blinkCoveragePct}% (衝突 {evaluation.emphasisBlinkCollisionCount})
              </span>
              <span
                data-testid="auto-expression-verdict-badge"
                className={`rounded-[2px] border px-1.5 py-0.5 font-semibold ${verdictBadgeClass}`}
              >
                {evaluation.verdict.toUpperCase()}
              </span>
            </div>
          </div>

          {/* Findings */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
            {evaluation.findings.join(" ／ ")}
          </div>

          {/* Real-time SVGs (2 charts) */}
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                フレーム別マルチトラック X-Sheet（口形・瞬目・眉・頭傾き）
              </div>
              <XSheetTimelineSvg evaluation={evaluation} />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                口形出現分布バー ＆ 開口度エンベロープ
              </div>
              <ApertureDistributionSvg evaluation={evaluation} />
            </div>
          </div>

          {/* Toolbar: Undo / Redo / Reset / Import / Export 4 formats */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="auto-expression-undo-btn"
                disabled={isEditLocked || store.undoCount === 0}
                onKeyDown={(ev) => handleButtonKeyDown(ev, isEditLocked || store.undoCount === 0)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || isEditLocked || ev.currentTarget.disabled)
                    return;
                  const res = autoExpressionLipsyncActions.undo(projectId);
                  if (!res.ok) showError(res.error ?? "元に戻せません。");
                }}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3" />
                <span>戻す({store.undoCount})</span>
              </button>
              <button
                type="button"
                data-testid="auto-expression-redo-btn"
                disabled={isEditLocked || store.redoCount === 0}
                onKeyDown={(ev) => handleButtonKeyDown(ev, isEditLocked || store.redoCount === 0)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || isEditLocked || ev.currentTarget.disabled)
                    return;
                  const res = autoExpressionLipsyncActions.redo(projectId);
                  if (!res.ok) showError(res.error ?? "やり直せません。");
                }}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3" />
                <span>やり直し({store.redoCount})</span>
              </button>
              <button
                type="button"
                data-testid="auto-expression-reset-btn"
                disabled={isEditLocked}
                onKeyDown={(ev) => handleButtonKeyDown(ev, isEditLocked)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || isEditLocked || ev.currentTarget.disabled)
                    return;
                  openConfirm({ type: "reset" });
                }}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
              >
                <RotateCcw className="h-3 w-3" />
                <span>初期化</span>
              </button>
              <button
                type="button"
                data-testid="auto-expression-import-btn"
                disabled={isEditLocked}
                onKeyDown={(ev) => handleButtonKeyDown(ev, isEditLocked)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || isEditLocked || ev.currentTarget.disabled)
                    return;
                  fileInputRef.current?.click();
                }}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
              >
                <Upload className="h-3 w-3" />
                <span>JSON 読込</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                data-testid="auto-expression-file-input"
                onChange={handleImportFile}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["json", "JSONパック"],
                  ["csv", "X-Sheet CSV"],
                  ["md", "MD指示書"],
                  ["svg", "SVG図"],
                ] as const
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`auto-expression-export-${fmt}`}
                  disabled={disabled}
                  onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
                  onClick={(ev) => {
                    if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
                    handleExport(fmt);
                  }}
                  className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <Download className="h-3 w-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Confirmation modal (ALWAYS visible for quarantine/corruption recovery) */}
      {confirmModal && (open || isClearModal) && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="auto-expression-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="w-full max-w-[360px] space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[11px] text-[var(--text-primary)]">
            <h3 className="font-semibold">
              {confirmModal.action.type === "reset"
                ? "スタジオ設定を初期化しますか？"
                : confirmModal.action.type === "import"
                  ? "設定パックを適用しますか？"
                  : confirmModal.action.type === "clearQuarantine"
                    ? "この作品の隔離を解除しますか？"
                    : "保存領域の破損状態を解除しますか？"}
            </h3>
            <p className="text-[10px] text-[var(--text-secondary)]">
              {confirmModal.action.type === "reset"
                ? "現在の設定は履歴に残り、あとで元に戻せます。"
                : confirmModal.action.type === "import"
                  ? `「${confirmModal.action.label}」を適用します。変更前は履歴に残ります。`
                  : confirmModal.action.type === "clearQuarantine"
                    ? "隔離された破損データを破棄し、この作品のみ既定設定で再開します。"
                    : "破損した保存領域を消去し、既定設定で再開します。"}
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="auto-expression-confirm-cancel"
                onClick={() => setConfirmModal(null)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="auto-expression-confirm-ok"
                disabled={disabled}
                onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
                  handleConfirmAction();
                }}
                className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:bg-[var(--tone-blue-bg-strong)] disabled:cursor-not-allowed disabled:opacity-100"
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
