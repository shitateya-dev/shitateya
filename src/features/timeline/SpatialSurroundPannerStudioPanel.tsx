/**
 * 3D Spatial Audio Surround Panner & ITU-R BS.775 Downmix Studio Panel (Issue 1358).
 *
 * Mounted collapsed at the bottom of `AudioMixerPanel` with minimal footprint.
 * - Frontend-only local spatial audio simulation (explicitly labeled in UI & all 4 exports).
 * - Zero `localStorage.setItem` while collapsed or during initial hydration.
 * - Quarantine / top-level corruption alert & clear-confirmation modal ALWAYS visible.
 * - Modals use `fixed inset-0` to escape `AudioMixerPanel`'s `overflow-hidden`.
 * - Strict LIFO Escape via `registerModalEscapeHandler` (no global keydown listener).
 * - Single exclusive `role="alert"` / `role="status"` live region inside this studio scope.
 * - Strict FileReader generation management, 3-point blob URL validation, dual button guards.
 */

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Speaker,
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
  evaluateSpatialPanner,
  exportSpatialCsv,
  exportSpatialMarkdown,
  exportSpatialPackJson,
  exportSpatialStageSvg,
  importSpatialPackJson,
  SPATIAL_LAYOUT_LABELS,
  SPATIAL_LFE_MUTE_DB,
  SPATIAL_MAX_PACK_BYTES,
  SPATIAL_PRESETS,
  SPATIAL_SIMULATION_NOTICE,
  SPATIAL_TRAJECTORY_LABELS,
  type SpatialChannelLayout,
  type SpatialEvaluationResult,
  type SpatialPannerConfig,
  type SpatialPresetId,
  type SpatialTrajectoryPreset,
  utf8ByteLength,
} from "./spatialSurroundPannerEngine";
import {
  getSpatialSnapshot,
  normalizeSpatialScopeKey,
  spatialSurroundPannerActions,
  useSpatialSurroundPanner,
} from "./spatialSurroundPannerStore";

export interface SpatialSurroundPannerStudioPanelProps {
  readonly scopeKey?: string;
  readonly projectId?: string;
  readonly trackId?: string;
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
  | "panX"
  | "panY"
  | "elevationZ"
  | "spreadPct"
  | "centerDivergencePct"
  | "lfeSendDb"
  | "trajectoryPhase";

interface DraftMap {
  readonly panX: string;
  readonly panY: string;
  readonly elevationZ: string;
  readonly spreadPct: string;
  readonly centerDivergencePct: string;
  readonly lfeSendDb: string;
  readonly trajectoryPhase: string;
}

function configToDrafts(cfg: SpatialPannerConfig): DraftMap {
  return {
    panX: String(cfg.panX),
    panY: String(cfg.panY),
    elevationZ: String(cfg.elevationZ),
    spreadPct: String(cfg.spreadPct),
    centerDivergencePct: String(cfg.centerDivergencePct),
    lfeSendDb: String(cfg.lfeSendDb),
    trajectoryPhase: String(cfg.trajectoryPhase),
  };
}

const FIELD_LIMITS: Readonly<Record<DraftField, { min: number; max: number; label: string }>> = {
  panX: { min: -1, max: 1, label: "左右 X" },
  panY: { min: -1, max: 1, label: "前後 Y" },
  elevationZ: { min: 0, max: 1, label: "高さ Z" },
  spreadPct: { min: 0, max: 100, label: "広がり (%)" },
  centerDivergencePct: { min: 0, max: 100, label: "センター寄与 (%)" },
  lfeSendDb: { min: SPATIAL_LFE_MUTE_DB, max: 0, label: "LFE 送信 (dB)" },
  trajectoryPhase: { min: 0, max: 1, label: "移動位相" },
};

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

function formatNumberLabel(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return "—";
  const rounded = Number(val.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

const LAYOUT_OPTIONS: ReadonlyArray<SpatialChannelLayout> = [
  "stereo_2_0",
  "surround_5_1",
  "atmos_7_1_4",
];

const TRAJECTORY_OPTIONS: ReadonlyArray<SpatialTrajectoryPreset> = [
  "static_point",
  "orbit_360",
  "flyby_front_to_rear",
  "lr_pendulum",
  "height_rise",
];

function DualPlaneStageSvg({
  evaluation,
  config,
}: {
  readonly evaluation: SpatialEvaluationResult;
  readonly config: SpatialPannerConfig;
}) {
  const tdW = 148;
  const tdH = 112;
  const tdX0 = 12;
  const tdY0 = 18;
  const elW = 148;
  const elH = 112;
  const elX0 = 176;
  const elY0 = 18;

  const mapTopX = (x: number) => tdX0 + (x + 1) * 0.5 * tdW;
  const mapTopY = (y: number) => tdY0 + (1 - y) * 0.5 * tdH;
  const mapElX = (y: number) => elX0 + (y + 1) * 0.5 * elW;
  const mapElY = (z: number) => elY0 + (1 - z) * elH;

  const tdTraj =
    evaluation.trajectorySamples.length > 1
      ? evaluation.trajectorySamples
          .map(
            (p, idx) =>
              `${idx === 0 ? "M" : "L"}${mapTopX(p.x).toFixed(1)},${mapTopY(p.y).toFixed(1)}`,
          )
          .join(" ")
      : "";
  const elTraj =
    evaluation.trajectorySamples.length > 1
      ? evaluation.trajectorySamples
          .map(
            (p, idx) =>
              `${idx === 0 ? "M" : "L"}${mapElX(p.y).toFixed(1)},${mapElY(p.z).toFixed(1)}`,
          )
          .join(" ")
      : "";

  const layerColor = (layer: "bed" | "top" | "lfe") =>
    layer === "top"
      ? "var(--tone-purple-icon)"
      : layer === "lfe"
        ? "var(--status-warn)"
        : "var(--accent-focus)";

  return (
    <svg
      viewBox="0 0 336 144"
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
      role="img"
      aria-label={`3D サラウンドステージ図（${SPATIAL_LAYOUT_LABELS[config.channelLayout]}）`}
      data-testid="spatial-panner-stage-svg"
    >
      <text x={tdX0} y="12" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        俯瞰 X/Y (FRONT↑)
      </text>
      <rect
        x={tdX0}
        y={tdY0}
        width={tdW}
        height={tdH}
        rx="3"
        fill="var(--bg-panel)"
        stroke="var(--border-default)"
        strokeWidth="1"
      />
      <line
        x1={tdX0}
        y1={tdY0 + tdH / 2}
        x2={tdX0 + tdW}
        y2={tdY0 + tdH / 2}
        stroke="var(--border-subtle)"
        strokeDasharray="2 2"
      />
      <line
        x1={tdX0 + tdW / 2}
        y1={tdY0}
        x2={tdX0 + tdW / 2}
        y2={tdY0 + tdH}
        stroke="var(--border-subtle)"
        strokeDasharray="2 2"
      />
      {tdTraj && (
        <path
          d={tdTraj}
          fill="none"
          stroke="var(--tone-cyan-fg)"
          strokeWidth="1.2"
          strokeDasharray="3 2"
        />
      )}
      {evaluation.speakers.map((sp) => {
        const cx = mapTopX(sp.x);
        const cy = mapTopY(sp.y);
        const ringR = 4 + sp.linearGain * 9;
        const color = layerColor(sp.layer);
        return (
          <g key={`td-${sp.id}`}>
            <circle
              cx={cx}
              cy={cy}
              r={ringR}
              fill="none"
              stroke={color}
              strokeWidth="1.1"
              opacity={0.25 + sp.linearGain * 0.7}
            />
            <circle cx={cx} cy={cy} r="2.5" fill={color} />
            <text
              x={cx}
              y={cy - 6}
              textAnchor="middle"
              fill="var(--text-primary)"
              fontSize="10"
              fontFamily="sans-serif"
            >
              {sp.label}
            </text>
          </g>
        );
      })}
      <circle
        cx={mapTopX(evaluation.position.x)}
        cy={mapTopY(evaluation.position.y)}
        r="5"
        fill="var(--axis-x-fg)"
        stroke="var(--canvas-hud-fg)"
        strokeWidth="1.2"
      />

      <text x={elX0} y="12" fill="var(--canvas-hud-muted)" fontSize="10" fontFamily="sans-serif">
        側面 Y/Z (CEIL↑)
      </text>
      <rect
        x={elX0}
        y={elY0}
        width={elW}
        height={elH}
        rx="3"
        fill="var(--bg-panel)"
        stroke="var(--border-default)"
        strokeWidth="1"
      />
      <line
        x1={elX0}
        y1={elY0 + elH / 2}
        x2={elX0 + elW}
        y2={elY0 + elH / 2}
        stroke="var(--border-subtle)"
        strokeDasharray="2 2"
      />
      <line
        x1={elX0 + elW / 2}
        y1={elY0}
        x2={elX0 + elW / 2}
        y2={elY0 + elH}
        stroke="var(--border-subtle)"
        strokeDasharray="2 2"
      />
      {elTraj && (
        <path
          d={elTraj}
          fill="none"
          stroke="var(--tone-cyan-fg)"
          strokeWidth="1.2"
          strokeDasharray="3 2"
        />
      )}
      {evaluation.speakers.map((sp) => {
        const cx = mapElX(sp.y);
        const cy = mapElY(sp.z);
        const ringR = 3.5 + sp.linearGain * 7;
        const color = layerColor(sp.layer);
        return (
          <g key={`el-${sp.id}`}>
            <circle
              cx={cx}
              cy={cy}
              r={ringR}
              fill="none"
              stroke={color}
              strokeWidth="1"
              opacity={0.25 + sp.linearGain * 0.7}
            />
            <circle cx={cx} cy={cy} r="2.2" fill={color} />
          </g>
        );
      })}
      <circle
        cx={mapElX(evaluation.position.y)}
        cy={mapElY(evaluation.position.z)}
        r="5"
        fill="var(--axis-x-fg)"
        stroke="var(--canvas-hud-fg)"
        strokeWidth="1.2"
      />
    </svg>
  );
}

function SpeakerOutputBarsSvg({ evaluation }: { readonly evaluation: SpatialEvaluationResult }) {
  const barItems = [
    ...evaluation.speakers.map((sp) => ({
      id: sp.id,
      label: sp.label,
      db: sp.db,
      color:
        sp.layer === "top"
          ? "var(--tone-purple-icon)"
          : sp.layer === "lfe"
            ? "var(--status-warn)"
            : "var(--accent-focus)",
    })),
    {
      id: "DM_ST",
      label: "St",
      db: evaluation.stereoFolddownDeltaDb,
      color: "var(--status-ok)",
    },
    {
      id: "DM_MO",
      label: "Mo",
      db: evaluation.monoFolddownDeltaDb,
      color:
        evaluation.downmixStatus === "fail"
          ? "var(--status-danger)"
          : evaluation.downmixStatus === "warn"
            ? "var(--status-warn)"
            : "var(--status-ok)",
    },
  ];

  const width = 336;
  const height = 88;
  const padX = 8;
  const chartH = 54;
  const topY = 10;
  const slotW = (width - padX * 2) / Math.max(1, barItems.length);
  const barW = Math.max(6, slotW - 5);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
      role="img"
      aria-label="スピーカー別出力レベルおよびダウンミックス比較バー図"
      data-testid="spatial-panner-bars-svg"
    >
      {barItems.map((item, idx) => {
        const clampedDb = Math.max(-60, Math.min(6, Number.isFinite(item.db) ? item.db : -60));
        const ratio = (clampedDb + 60) / 66;
        const h = Math.max(1.5, ratio * chartH);
        const x = padX + idx * slotW + (slotW - barW) / 2;
        const y = topY + chartH - h;
        return (
          <g key={item.id}>
            <rect x={x} y={topY} width={barW} height={chartH} fill="var(--meter-track-bg)" rx="1" />
            <rect x={x} y={y} width={barW} height={h} fill={item.color} rx="1" />
            <text
              x={x + barW / 2}
              y={height - 10}
              textAnchor="middle"
              fill="var(--canvas-hud-muted)"
              fontSize="10"
              fontFamily="sans-serif"
            >
              {item.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function SpatialSurroundPannerStudioPanel({
  scopeKey: rawScopeKey,
  projectId,
  trackId,
  disabled = false,
  defaultOpen = false,
}: SpatialSurroundPannerStudioPanelProps) {
  const scopeKey = useMemo(
    () => normalizeSpatialScopeKey({ scopeKey: rawScopeKey, projectId, trackId }),
    [rawScopeKey, projectId, trackId],
  );
  const store = useSpatialSurroundPanner(scopeKey);
  const [open, setOpen] = useState(defaultOpen);
  const [drafts, setDrafts] = useState<DraftMap>(() => configToDrafts(store.config));
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);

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
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const tempLinksRef = useRef<Set<HTMLAnchorElement>>(new Set());

  const isProtected = store.storageCorrupted || store.quarantined;
  const isProtectedRef = useRef(isProtected);
  isProtectedRef.current = isProtected;
  const isClearModal =
    confirmModal?.action.type === "clearQuarantine" ||
    confirmModal?.action.type === "clearCorruption";

  const evaluation = useMemo(() => evaluateSpatialPanner(store.config), [store.config]);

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      cleanupDownloads();
    };
  }, [abortActiveReader, cleanupDownloads]);

  // Reset drafts, abort pending reader, close ALL modals on scope change
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      setConfirmModal(null);
      setLocalError(null);
      setStatusMessage(null);
      setDrafts(configToDrafts(store.config));
    }
  }, [scopeKey, store.config, abortActiveReader]);

  // Sync drafts when store config changes (preset, undo/redo, import, reset)
  useEffect(() => {
    setDrafts(configToDrafts(store.config));
  }, [store.config]);

  // Close body modals on collapse; keep clear modal visible while open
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

  // Close ALL modals & abort reader on disabled transition
  useEffect(() => {
    if (disabled) {
      abortActiveReader();
      setConfirmModal(null);
    }
  }, [disabled, abortActiveReader]);

  // Close body confirmation modal if protection status changes underneath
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

  // Register LIFO Escape handler ONLY while confirm modal is visible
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

  const handleButtonKeyDown = useCallback(
    (ev: ReactKeyboardEvent<HTMLButtonElement>, locked: boolean) => {
      // Never block IME composing, repeat, or modifier shortcuts (Ctrl+S, Alt+1, Cmd+S)
      if (isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey) {
        return;
      }
      if (ev.key !== "Enter" && ev.key !== " ") return;
      if (locked || ev.currentTarget.disabled) {
        blockedKeyTargetRef.current = ev.currentTarget;
        ev.preventDefault();
        ev.stopPropagation();
      }
    },
    [],
  );

  const commitConfigPatch = useCallback(
    (patch: Partial<SpatialPannerConfig>, nextLabel?: string) => {
      if (disabled || isProtected) {
        showError(
          disabled
            ? "現在は操作が無効化されています。"
            : "保存領域が保護ロック中のため変更を保存できません。",
        );
        return;
      }
      const res = spatialSurroundPannerActions.commitConfig(
        scopeKey,
        {
          ...store.config,
          ...patch,
          label: nextLabel ?? store.config.label,
          presetId: patch.presetId !== undefined ? patch.presetId : null,
        },
        true,
      );
      if (!res.ok) {
        showError(res.error ?? "設定の更新に失敗しました。");
      } else {
        setLocalError(null);
      }
    },
    [disabled, isProtected, scopeKey, store.config, showError],
  );

  const commitNumericField = useCallback(
    (field: DraftField, rawValue: string, revertOnInvalid: boolean) => {
      if (disabled || isProtected) return;
      const spec = FIELD_LIMITS[field];
      const normalized = normalizeNumericDraftText(rawValue);
      const parsed = normalized.length > 0 ? Number(normalized) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed < spec.min || parsed > spec.max) {
        if (revertOnInvalid) {
          setDrafts((prev) => ({ ...prev, [field]: String(store.config[field]) }));
          setLocalError(null);
        } else {
          showError(`${spec.label} は ${spec.min}〜${spec.max} の数値で入力してください。`);
        }
        return;
      }
      const nextVal = Object.is(parsed, -0) ? 0 : parsed;
      setDrafts((prev) => ({ ...prev, [field]: String(nextVal) }));
      commitConfigPatch({ [field]: nextVal } as Partial<SpatialPannerConfig>);
    },
    [disabled, isProtected, store.config, commitConfigPatch, showError],
  );

  const handleConfirmAction = useCallback(() => {
    if (!confirmModal) return;
    const action = confirmModal.action;
    if (executedConfirmRef.current.has(action)) return;
    executedConfirmRef.current.add(action);

    let res: { ok: boolean; error?: string };
    if (action.type === "reset") {
      res = spatialSurroundPannerActions.resetScope(scopeKey);
    } else if (action.type === "import") {
      res = spatialSurroundPannerActions.importPackJson(scopeKey, action.rawJson);
    } else if (action.type === "clearQuarantine") {
      res = spatialSurroundPannerActions.clearScopeQuarantine(scopeKey);
    } else {
      res = spatialSurroundPannerActions.clearTopLevelCorruption();
    }

    setConfirmModal(null);
    if (!res.ok) {
      showError(res.error ?? "操作に失敗しました。");
    } else {
      const doneMsg =
        action.type === "reset"
          ? "既定の映画台詞センター設定へ戻しました。"
          : action.type === "import"
            ? `設定パック「${action.label}」を読み込みました。`
            : action.type === "clearQuarantine"
              ? "このスコープの隔離を解除し、既定設定で再開しました。"
              : "保存領域の破損状態を解除しました。";
      showStatus(doneMsg);
    }
  }, [confirmModal, scopeKey, showError, showStatus]);

  const triggerDownload = useCallback(
    (content: string, mimeType: string, filename: string, successLabel: string) => {
      let url: string | null = null;
      let link: HTMLAnchorElement | null = null;
      try {
        if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
          showError("この環境ではファイル書き出しを利用できません。");
          return;
        }
        const blob = new Blob([content], { type: mimeType });
        const created = URL.createObjectURL(blob);
        if (!isValidBlobUrl(created)) {
          showError("安全なダウンロード URL を生成できなかったため書き出しを中止しました。");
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
        showStatus(successLabel);
      } catch {
        showError("ファイルの書き出しに失敗しました。");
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
        const text = exportSpatialPackJson(store.config, scopeKey);
        triggerDownload(
          text,
          "application/json;charset=utf-8",
          "spatial-panner.json",
          "JSON 設定パックを書き出しました。",
        );
        return;
      }
      if (format === "csv") {
        const text = exportSpatialCsv(store.config, evaluation, scopeKey);
        triggerDownload(
          text,
          "text/csv;charset=utf-8",
          "spatial-panner.csv",
          "CSV 指標一覧を書き出しました。",
        );
        return;
      }
      if (format === "md") {
        const res = exportSpatialMarkdown(store.config, evaluation, scopeKey);
        if (!res.ok) {
          showError(res.error);
          return;
        }
        triggerDownload(
          res.markdown,
          "text/markdown;charset=utf-8",
          "spatial-panner-spec.md",
          "Markdown 空間ミックス仕様書を書き出しました。",
        );
        return;
      }
      const svg = exportSpatialStageSvg(store.config, evaluation, detectCurrentTheme());
      triggerDownload(
        svg,
        "image/svg+xml;charset=utf-8",
        "spatial-panner-stage.svg",
        "SVG ステージ図を書き出しました。",
      );
    },
    [disabled, store.config, evaluation, scopeKey, triggerDownload, showError],
  );

  const handleImportFile = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const input = ev.currentTarget;
      const file = input.files?.[0] ?? null;
      input.value = "";
      // Abort ANY prior FileReader BEFORE early 0B / 1 MiB validation
      abortActiveReader();

      if (!file) return;
      if (disabled || isProtected || !open) {
        showError("現在は設定パックを読み込めません。");
        return;
      }
      if (file.size <= 0) {
        showError("空のファイルは読み込めません。");
        return;
      }
      if (file.size > SPATIAL_MAX_PACK_BYTES) {
        showError(`ファイルサイズが上限（${SPATIAL_MAX_PACK_BYTES} B）を超えています。`);
        return;
      }

      const gen = readerGenRef.current;
      const expectedScope = scopeKey;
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
        const latestSnap = getSpatialSnapshot(expectedScope);
        if (
          !openRef.current ||
          disabledRef.current ||
          scopeKeyRef.current !== expectedScope ||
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
        if (utf8ByteLength(reader.result) > SPATIAL_MAX_PACK_BYTES) {
          showError(`JSON サイズが上限（${SPATIAL_MAX_PACK_BYTES} B UTF-8）を超えています。`);
          return;
        }
        const parsed = importSpatialPackJson(reader.result);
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
        reader.readAsText(file, "utf-8");
      } catch {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        showError("ファイル読み込みを開始できませんでした。");
      }
    },
    [abortActiveReader, disabled, isProtected, open, scopeKey, showError, openConfirm],
  );

  // Exclusive single live region inside this studio scope
  const activeAlertText =
    localError ??
    (store.storageCorrupted
      ? (store.lastError ?? "保存領域が破損しているため保護ロック中です。")
      : store.quarantined
        ? `このスコープは隔離中です（${store.quarantineReason ?? "データ破損"}）。`
        : null);

  const statusToneClass =
    evaluation.downmixStatus === "fail"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : evaluation.downmixStatus === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  return (
    <section
      aria-label="空間 3D サラウンドパンナー"
      data-testid="spatial-panner-studio"
      className="shrink-0 border-t border-[var(--border-default)] bg-[var(--bg-subbar)] text-[10px] text-[var(--text-primary)]"
    >
      {/* Always-visible header toggle */}
      <button
        type="button"
        data-testid="spatial-panner-toggle"
        aria-expanded={open}
        aria-controls="spatial-panner-body"
        disabled={disabled}
        onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
        onClick={(ev) => {
          if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
          setOpen((prev) => !prev);
        }}
        className="flex h-[26px] w-full items-center justify-between gap-1.5 border border-transparent bg-[var(--bg-surface)] px-2 text-left text-[10px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          )}
          <Speaker className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate font-semibold">空間 3D サラウンドパンナー</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {SPATIAL_LAYOUT_LABELS[store.config.channelLayout]}
          </span>
          <span
            data-testid="spatial-panner-header-status"
            className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold ${statusToneClass}`}
          >
            {evaluation.downmixStatus.toUpperCase()}
          </span>
        </span>
      </button>

      {/* Always-visible corruption / quarantine banner & recovery button (even when collapsed) */}
      {isProtected && (
        <div
          data-testid="spatial-panner-protection-banner"
          className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">
              {store.storageCorrupted
                ? "保存領域全体が破損しています。通常保存を停止中です。"
                : "このスコープの設定が破損したため隔離中です。"}
            </span>
          </span>
          <button
            type="button"
            data-testid="spatial-panner-clear-protection-btn"
            disabled={disabled}
            onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
            onClick={(ev) => {
              if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
              openConfirm({
                type: store.storageCorrupted ? "clearCorruption" : "clearQuarantine",
              });
            }}
            className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
          >
            {store.storageCorrupted ? "破損を解除" : "隔離を解除"}
          </button>
        </div>
      )}

      {/* Exclusive single live region (alert OR status) */}
      {activeAlertText ? (
        <div
          role="alert"
          data-testid="spatial-panner-live-alert"
          className="border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {activeAlertText}
        </div>
      ) : statusMessage ? (
        <div
          role="status"
          data-testid="spatial-panner-live-status"
          className="border-t border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusMessage}
        </div>
      ) : null}

      {/* Expandable studio body */}
      {open && (
        <div
          id="spatial-panner-body"
          data-testid="spatial-panner-body"
          className="max-h-[46vh] space-y-2 overflow-y-auto overflow-x-hidden border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
        >
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)]">
            {SPATIAL_SIMULATION_NOTICE}
          </p>

          {/* Channel layout switcher */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">再生方式</div>
            <div className="grid grid-cols-3 gap-1">
              {LAYOUT_OPTIONS.map((layout) => {
                const active = store.config.channelLayout === layout;
                const locked = disabled || isProtected;
                return (
                  <button
                    key={layout}
                    type="button"
                    data-testid={`spatial-panner-layout-${layout}`}
                    aria-pressed={active}
                    disabled={locked}
                    onKeyDown={(ev) => handleButtonKeyDown(ev, locked)}
                    onClick={(ev) => {
                      if (consumeBlockedKeyClick(ev) || locked || ev.currentTarget.disabled) return;
                      commitConfigPatch({ channelLayout: layout });
                    }}
                    className={`rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
                    } disabled:cursor-not-allowed disabled:opacity-100`}
                  >
                    {SPATIAL_LAYOUT_LABELS[layout]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6 Pro presets */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              プロ音響見本
            </div>
            <div className="grid grid-cols-2 gap-1">
              {SPATIAL_PRESETS.map((preset) => {
                const active = store.config.presetId === preset.id;
                const locked = disabled || isProtected;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`spatial-panner-preset-${preset.id}`}
                    aria-pressed={active}
                    disabled={locked}
                    onKeyDown={(ev) => handleButtonKeyDown(ev, locked)}
                    onClick={(ev) => {
                      if (consumeBlockedKeyClick(ev) || locked || ev.currentTarget.disabled) return;
                      const res = spatialSurroundPannerActions.applyPreset(
                        scopeKey,
                        preset.id as SpatialPresetId,
                      );
                      if (!res.ok) showError(res.error ?? "見本の適用に失敗しました。");
                      else showStatus(`見本「${preset.label}」を適用しました。`);
                    }}
                    className={`truncate rounded-[2px] border px-1.5 py-1 text-left text-[10px] ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
                    } disabled:cursor-not-allowed disabled:opacity-100`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Dual-plane 3D stage SVG */}
          <DualPlaneStageSvg evaluation={evaluation} config={store.config} />

          {/* Downmix status badge & warnings */}
          <div
            data-testid="spatial-panner-downmix-card"
            className={`rounded-[2px] border p-1.5 text-[10px] ${statusToneClass}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
              <span className="flex items-center gap-1">
                {evaluation.downmixStatus === "pass" ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                )}
                <span>ダウンミックス判定: {evaluation.downmixStatus.toUpperCase()}</span>
              </span>
              <span>Σg²={formatNumberLabel(evaluation.mainEnergySum, 4)}</span>
            </div>
            <div className="mt-1 grid grid-cols-3 gap-1 text-[10px]">
              <span>St: {formatNumberLabel(evaluation.stereoFolddownDeltaDb, 1)} dB</span>
              <span>Mo: {formatNumberLabel(evaluation.monoFolddownDeltaDb, 1)} dB</span>
              <span>相関: {formatNumberLabel(evaluation.downmixPhaseCorrelation, 2)}</span>
            </div>
            {evaluation.warnings.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px]">
                {evaluation.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </div>

          {/* Speaker output bars SVG */}
          <SpeakerOutputBarsSvg evaluation={evaluation} />

          {/* Trajectory selector & phase */}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="space-y-0.5">
              <span className="block text-[10px] text-[var(--text-secondary)]">移動軌跡</span>
              <select
                aria-label="移動軌跡プリセット"
                data-testid="spatial-panner-trajectory-select"
                disabled={disabled || isProtected}
                value={store.config.trajectoryPreset}
                onChange={(ev) =>
                  commitConfigPatch({
                    trajectoryPreset: ev.currentTarget.value as SpatialTrajectoryPreset,
                  })
                }
                className="w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 py-0.5 text-[10px] text-[var(--select-fg)] disabled:opacity-100"
              >
                {TRAJECTORY_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {SPATIAL_TRAJECTORY_LABELS[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-end gap-1 pb-0.5">
              <input
                type="checkbox"
                data-testid="spatial-panner-phase-invert"
                disabled={disabled || isProtected}
                checked={store.config.phaseInvert}
                onChange={(ev) => commitConfigPatch({ phaseInvert: ev.currentTarget.checked })}
              />
              <span className="text-[10px] text-[var(--text-secondary)]">逆位相テスト</span>
            </label>
          </div>

          {/* Numeric controls */}
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ["panX", -1, 1, 0.05],
                ["panY", -1, 1, 0.05],
                ["elevationZ", 0, 1, 0.05],
                ["spreadPct", 0, 100, 1],
                ["centerDivergencePct", 0, 100, 1],
                ["lfeSendDb", SPATIAL_LFE_MUTE_DB, 0, 0.5],
                ["trajectoryPhase", 0, 1, 0.01],
              ] as const
            ).map(([field, min, max, step]) => (
              <label key={field} className="space-y-0.5">
                <span className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                  <span>{FIELD_LIMITS[field].label}</span>
                  <span>{formatNumberLabel(store.config[field], 2)}</span>
                </span>
                <div className="flex items-center gap-1">
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    aria-label={`${FIELD_LIMITS[field].label} スライダー`}
                    disabled={disabled || isProtected}
                    value={store.config[field]}
                    onChange={(ev) =>
                      commitConfigPatch({ [field]: Number(ev.currentTarget.value) })
                    }
                    className="min-w-0 flex-1"
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={FIELD_LIMITS[field].label}
                    data-testid={`spatial-panner-input-${field}`}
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
                        setLocalError(null);
                        ev.currentTarget.blur();
                      }
                    }}
                    className="w-[46px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right text-[10px] text-[var(--text-primary)] disabled:opacity-100"
                  />
                </div>
              </label>
            ))}
          </div>

          {/* Undo / Redo / Reset / Import / Export toolbar */}
          <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1.5">
            <button
              type="button"
              data-testid="spatial-panner-undo-btn"
              disabled={disabled || isProtected || store.undoCount === 0}
              onKeyDown={(ev) =>
                handleButtonKeyDown(ev, disabled || isProtected || store.undoCount === 0)
              }
              onClick={(ev) => {
                if (
                  consumeBlockedKeyClick(ev) ||
                  disabled ||
                  isProtected ||
                  ev.currentTarget.disabled
                )
                  return;
                const res = spatialSurroundPannerActions.undo(scopeKey);
                if (!res.ok) showError(res.error ?? "元に戻せません。");
              }}
              className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す({store.undoCount})</span>
            </button>
            <button
              type="button"
              data-testid="spatial-panner-redo-btn"
              disabled={disabled || isProtected || store.redoCount === 0}
              onKeyDown={(ev) =>
                handleButtonKeyDown(ev, disabled || isProtected || store.redoCount === 0)
              }
              onClick={(ev) => {
                if (
                  consumeBlockedKeyClick(ev) ||
                  disabled ||
                  isProtected ||
                  ev.currentTarget.disabled
                )
                  return;
                const res = spatialSurroundPannerActions.redo(scopeKey);
                if (!res.ok) showError(res.error ?? "やり直せません。");
              }}
              className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>やり直し({store.redoCount})</span>
            </button>
            <button
              type="button"
              data-testid="spatial-panner-reset-btn"
              disabled={disabled || isProtected}
              onKeyDown={(ev) => handleButtonKeyDown(ev, disabled || isProtected)}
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
              className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
            >
              <RotateCcw className="h-3 w-3" />
              <span>初期化</span>
            </button>
            <button
              type="button"
              data-testid="spatial-panner-import-btn"
              disabled={disabled || isProtected}
              onKeyDown={(ev) => handleButtonKeyDown(ev, disabled || isProtected)}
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
              className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
            >
              <Upload className="h-3 w-3" />
              <span>読込</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              data-testid="spatial-panner-file-input"
              onChange={handleImportFile}
            />
          </div>

          {/* 4-format export buttons */}
          <div className="grid grid-cols-4 gap-1">
            {(
              [
                ["json", "JSON"],
                ["csv", "CSV"],
                ["md", "MD仕様"],
                ["svg", "SVG図"],
              ] as const
            ).map(([fmt, label]) => (
              <button
                key={fmt}
                type="button"
                data-testid={`spatial-panner-export-${fmt}`}
                disabled={disabled}
                onKeyDown={(ev) => handleButtonKeyDown(ev, disabled)}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev) || disabled || ev.currentTarget.disabled) return;
                  handleExport(fmt);
                }}
                className="flex items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Confirmation modal (fixed inset-0 to escape AudioMixerPanel overflow-hidden) */}
      {confirmModal && (open || isClearModal) && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="spatial-panner-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="w-full max-w-[340px] space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[11px] text-[var(--text-primary)]">
            <h3 className="font-semibold">
              {confirmModal.action.type === "reset"
                ? "空間パンナーを初期化しますか？"
                : confirmModal.action.type === "import"
                  ? "設定パックを適用しますか？"
                  : confirmModal.action.type === "clearQuarantine"
                    ? "このスコープの隔離を解除しますか？"
                    : "保存領域の破損状態を解除しますか？"}
            </h3>
            <p className="text-[10px] text-[var(--text-secondary)]">
              {confirmModal.action.type === "reset"
                ? "現在の設定は履歴に残り、あとで元に戻せます。"
                : confirmModal.action.type === "import"
                  ? `「${confirmModal.action.label}」を適用します。変更前は履歴に残ります。`
                  : confirmModal.action.type === "clearQuarantine"
                    ? "隔離された破損データを破棄し、このスコープのみ既定設定で再開します。"
                    : "破損した保存領域を消去し、全スコープを既定設定で再開します。"}
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="spatial-panner-confirm-cancel"
                onClick={() => setConfirmModal(null)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="spatial-panner-confirm-ok"
                onClick={handleConfirmAction}
                className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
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
