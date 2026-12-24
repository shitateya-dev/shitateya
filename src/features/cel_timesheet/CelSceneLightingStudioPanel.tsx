/**
 * Cel Scene Lighting & Shadow Generation Studio Panel (Issue #1365).
 *
 * Mounted collapsed-by-default at the bottom of CelPaletteStudioPanel (plain div + button aria-expanded,
 * never wrapped in native details disclosure), so quarantine/corruption role="alert" banners and confirm modals
 * remain visible and operable even when collapsed or disabled.
 */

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
  CEL_LIGHTING_LIMITS,
  CEL_LIGHTING_PART_SPECS,
  CEL_LIGHTING_PRESETS,
  CEL_LIGHTING_SINGLE_MAX_BYTES,
  type CelLightingConfig,
  type CelLightingModelResult,
  type CelLightingPartId,
  type CelLightingPresetId,
  type CelLightingSettings,
  computeCelSceneLighting,
  createDefaultLightingConfig,
  exportLightingCsv,
  exportLightingJson,
  exportLightingMarkdown,
  exportLightingSvg,
  importLightingPackJson,
  isValidHexColor,
  utf8ByteLength,
} from "./celSceneLightingEngine";
import {
  clearScopeQuarantine,
  clearTopLevelCorruption,
  commitLightingConfig,
  encodeLightingScopeKey,
  redoLightingConfig,
  undoLightingConfig,
  useCelLightingSnapshot,
} from "./celSceneLightingStore";

export interface CelSceneLightingStudioPanelProps {
  readonly projectId?: string | null;
  readonly disabled?: boolean;
  readonly defaultOpen?: boolean;
}

type ExportFormat = "json" | "csv" | "markdown" | "svg";

interface ConfirmAction {
  readonly kind: "reset" | "clear_scope_quarantine" | "clear_top_corruption";
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
}

interface NoticeState {
  readonly tone: "error" | "status";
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
  "rounded-[2px] border px-2 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";
const BTN_NEUTRAL = `${BTN_BASE} border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]`;
const BTN_ACCENT = `${BTN_BASE} border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)] enabled:hover:bg-[var(--bg-hover)]`;
const BTN_DANGER = `${BTN_BASE} border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)]`;
const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function isValidBlobUrl(candidate: unknown): candidate is string {
  if (typeof candidate !== "string") return false;
  if (candidate.length === 0 || !candidate.startsWith("blob:")) return false;
  for (let i = 0; i < candidate.length; i += 1) {
    const c = candidate.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return false;
  }
  try {
    return new URL(candidate).protocol === "blob:";
  } catch {
    return false;
  }
}

function getEventRepeat(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  return Boolean(event.repeat || ("nativeEvent" in event && event.nativeEvent?.repeat));
}

function hasModifier(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  return Boolean(event.ctrlKey || event.metaKey || event.altKey);
}

function swatchTextColor(lightness: number): string {
  return lightness >= 55 ? "var(--meter-well-bg)" : "var(--canvas-hud-fg)";
}

function statusBadgeClass(status: "pass" | "warn" | "fail"): string {
  if (status === "pass") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (status === "warn") {
    return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
  }
  return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
}

function statusLabel(status: "pass" | "warn" | "fail"): string {
  if (status === "pass") return "合格";
  if (status === "warn") return "注意";
  return "不合格（潰れ検出）";
}

function buildExportContent(
  format: ExportFormat,
  model: CelLightingModelResult,
): { text: string; mime: string; ext: string } {
  if (format === "csv") {
    return { text: exportLightingCsv(model), mime: "text/csv;charset=utf-8", ext: "csv" };
  }
  if (format === "markdown") {
    return { text: exportLightingMarkdown(model), mime: "text/markdown;charset=utf-8", ext: "md" };
  }
  if (format === "svg") {
    return { text: exportLightingSvg(model), mime: "image/svg+xml;charset=utf-8", ext: "svg" };
  }
  return { text: exportLightingJson(model), mime: "application/json;charset=utf-8", ext: "json" };
}

function MatrixSvg({ model }: { readonly model: CelLightingModelResult }) {
  const cols = [
    { x: 102, label: "基本色" },
    { x: 194, label: "変換後本色" },
    { x: 286, label: "1号影" },
    { x: 378, label: "2号影" },
    { x: 470, label: "リム光" },
  ];
  return (
    <svg
      data-testid="cel-scene-lighting-matrix-svg"
      role="img"
      aria-label="パーツ別 4 階調カラーモデル対比マトリクス図"
      viewBox="0 0 650 250"
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
    >
      <text x="12" y="20" fill="var(--text-primary)" fontSize="11" fontWeight="600">
        4階調カラーモデル対比（基本色 → 本色 / 1号影 / 2号影 / リム）
      </text>
      {cols.map((col) => (
        <text
          key={col.label}
          x={col.x + 41}
          y="38"
          textAnchor="middle"
          fill="var(--text-secondary)"
          fontSize="10"
        >
          {col.label}
        </text>
      ))}
      <text x="562" y="38" fill="var(--text-secondary)" fontSize="10">
        ΔL*1 / ΔL*2
      </text>
      {model.parts.map((part, idx) => {
        const y = 46 + idx * 33;
        const samples = [part.base, part.litBase, part.shadow1, part.shadow2, part.rimHighlight];
        return (
          <g key={part.id}>
            <text x="12" y={y + 18} fill="var(--text-primary)" fontSize="10" fontWeight="600">
              {part.label}
              {part.skinProtect ? " (保護)" : ""}
            </text>
            {samples.map((sample, cIdx) => {
              const col = cols[cIdx];
              return (
                <g key={`${part.id}-${col.label}`}>
                  <rect
                    x={col.x}
                    y={y}
                    width="82"
                    height="26"
                    rx="2"
                    fill={sample.hex}
                    stroke="var(--border-default)"
                    strokeWidth="1"
                  />
                  <text
                    x={col.x + 41}
                    y={y + 17}
                    textAnchor="middle"
                    fill={swatchTextColor(sample.lab.l)}
                    fontSize="10"
                    fontWeight="600"
                  >
                    {sample.hex}
                  </text>
                </g>
              );
            })}
            <text x="562" y={y + 17} fill="var(--text-primary)" fontSize="10">
              {part.shadow1DeltaL.toFixed(1)} / {part.shadow2DeltaL.toFixed(1)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function ScatterPlotSvg({ model }: { readonly model: CelLightingModelResult }) {
  const padL = 44;
  const padR = 20;
  const padT = 30;
  const padB = 34;
  const w = 650;
  const h = 210;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const xForHue = (deg: number) => padL + ((deg % 360) / 360) * plotW;
  const yForL = (l: number) => padT + ((100 - Math.max(0, Math.min(100, l))) / 100) * plotH;

  return (
    <svg
      data-testid="cel-scene-lighting-scatter-svg"
      role="img"
      aria-label="CIELAB 明度と色相シフトのベクトル散布プロット"
      viewBox={`0 0 ${w} ${h}`}
      className="h-auto w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
    >
      <text x="12" y="18" fill="var(--text-primary)" fontSize="11" fontWeight="600">
        CIELAB 明度（L*）＆色相シフト ベクトル図（○基本色 → ●変換後本色）
      </text>
      {[0, 25, 50, 75, 100].map((lv) => {
        const y = yForL(lv);
        return (
          <g key={`l-${lv}`}>
            <line
              x1={padL}
              y1={y}
              x2={w - padR}
              y2={y}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            <text x={padL - 6} y={y + 3} textAnchor="end" fill="var(--text-muted)" fontSize="10">
              {lv}
            </text>
          </g>
        );
      })}
      {[0, 90, 180, 270, 360].map((hd) => {
        const x = padL + (hd / 360) * plotW;
        return (
          <g key={`h-${hd}`}>
            <line
              x1={x}
              y1={padT}
              x2={x}
              y2={h - padB}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            <text x={x} y={h - 14} textAnchor="middle" fill="var(--text-muted)" fontSize="10">
              {hd}°
            </text>
          </g>
        );
      })}
      <line
        x1={padL}
        y1={yForL(4)}
        x2={w - padR}
        y2={yForL(4)}
        stroke="var(--status-danger)"
        strokeDasharray="4 3"
        strokeWidth="1"
      />
      {model.parts.map((part) => {
        const x1 = xForHue(part.base.oklch.h);
        const y1 = yForL(part.base.lab.l);
        const x2 = xForHue(part.litBase.oklch.h);
        const y2 = yForL(part.litBase.lab.l);
        const directDist = Math.abs(x2 - x1);
        return (
          <g key={`vec-${part.id}`}>
            {directDist < plotW * 0.5 && (
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="var(--text-secondary)"
                strokeWidth="1.5"
              />
            )}
            <circle
              cx={x1}
              cy={y1}
              r="5"
              fill={part.base.hex}
              stroke="var(--text-primary)"
              strokeWidth="1"
              opacity="0.7"
            />
            <circle
              cx={x2}
              cy={y2}
              r="6"
              fill={part.litBase.hex}
              stroke="var(--accent-focus)"
              strokeWidth="1.5"
            />
            <text
              x={Math.min(w - padR - 34, x2 + 8)}
              y={Math.max(padT + 10, y2 + 3)}
              fill="var(--text-primary)"
              fontSize="10"
            >
              {part.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

interface SliderDef {
  readonly key: keyof CelLightingSettings;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: string;
}

const SLIDER_DEFS: readonly SliderDef[] = [
  {
    key: "ambientKelvin",
    label: "環境光色温度",
    min: CEL_LIGHTING_LIMITS.ambientKelvin.min,
    max: CEL_LIGHTING_LIMITS.ambientKelvin.max,
    step: 100,
    unit: "K",
  },
  {
    key: "ambientTint",
    label: "緑・マゼンタ偏り",
    min: CEL_LIGHTING_LIMITS.ambientTint.min,
    max: CEL_LIGHTING_LIMITS.ambientTint.max,
    step: 1,
    unit: "",
  },
  {
    key: "ambientMixPct",
    label: "環境光強度",
    min: CEL_LIGHTING_LIMITS.ambientMixPct.min,
    max: CEL_LIGHTING_LIMITS.ambientMixPct.max,
    step: 1,
    unit: "%",
  },
  {
    key: "exposureEv",
    label: "全体露出シフト",
    min: CEL_LIGHTING_LIMITS.exposureEv.min,
    max: CEL_LIGHTING_LIMITS.exposureEv.max,
    step: 0.05,
    unit: " EV",
  },
  {
    key: "skinPreservePct",
    label: "肌色保護率",
    min: CEL_LIGHTING_LIMITS.skinPreservePct.min,
    max: CEL_LIGHTING_LIMITS.skinPreservePct.max,
    step: 1,
    unit: "%",
  },
  {
    key: "shadow1DepthPct",
    label: "1号影暗化量",
    min: CEL_LIGHTING_LIMITS.shadow1DepthPct.min,
    max: CEL_LIGHTING_LIMITS.shadow1DepthPct.max,
    step: 1,
    unit: "%",
  },
  {
    key: "shadow2ExtraPct",
    label: "2号影追加暗化",
    min: CEL_LIGHTING_LIMITS.shadow2ExtraPct.min,
    max: CEL_LIGHTING_LIMITS.shadow2ExtraPct.max,
    step: 1,
    unit: "%",
  },
  {
    key: "shadowHueShiftDeg",
    label: "影色相シフト",
    min: CEL_LIGHTING_LIMITS.shadowHueShiftDeg.min,
    max: CEL_LIGHTING_LIMITS.shadowHueShiftDeg.max,
    step: 1,
    unit: "°",
  },
  {
    key: "rimHighlightPct",
    label: "リムハイライト",
    min: CEL_LIGHTING_LIMITS.rimHighlightPct.min,
    max: CEL_LIGHTING_LIMITS.rimHighlightPct.max,
    step: 1,
    unit: "%",
  },
  {
    key: "rimKelvin",
    label: "リム光色温度",
    min: CEL_LIGHTING_LIMITS.rimKelvin.min,
    max: CEL_LIGHTING_LIMITS.rimKelvin.max,
    step: 100,
    unit: "K",
  },
];

export function CelSceneLightingStudioPanel({
  projectId,
  disabled = false,
  defaultOpen = false,
}: CelSceneLightingStudioPanelProps) {
  const snapshot = useCelLightingSnapshot(projectId);
  const scopeKey = encodeLightingScopeKey(projectId);
  const headingId = useId();
  const bodyId = useId();
  const modalTitleId = useId();

  const [open, setOpen] = useState<boolean>(defaultOpen);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("json");
  const [hexDrafts, setHexDrafts] = useState<Record<CelLightingPartId, string>>(() => ({
    ...snapshot.config.baseColors,
  }));

  const isOpenRef = useRef<boolean>(open);
  const disabledRef = useRef<boolean>(disabled);
  const isProtected = snapshot.topLevelCorrupted || snapshot.scopeQuarantined;
  const protectedRef = useRef<boolean>(isProtected);
  const activeReaderRef = useRef<ActiveReaderState | null>(null);
  const readerGenRef = useRef<number>(0);
  const pendingBlobsRef = useRef<Set<PendingBlobRevoke>>(new Set());
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  isOpenRef.current = open;
  disabledRef.current = disabled;
  protectedRef.current = isProtected;

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const current = activeReaderRef.current;
    if (current) {
      current.selfAborted = true;
      activeReaderRef.current = null;
      try {
        current.reader.abort();
      } catch {
        // Ignore abort exceptions from already-finished readers
      }
    }
  }, []);

  const revokeAllPendingBlobs = useCallback(() => {
    for (const entry of pendingBlobsRef.current) {
      clearTimeout(entry.timerId);
      if (
        isValidBlobUrl(entry.url) &&
        typeof URL !== "undefined" &&
        typeof URL.revokeObjectURL === "function"
      ) {
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // Ignore revoke failures on cleanup
        }
      }
    }
    pendingBlobsRef.current.clear();
  }, []);

  // Abort reader on unmount & revoke pending blobs
  useEffect(() => {
    return () => {
      abortActiveReader();
      revokeAllPendingBlobs();
    };
  }, [abortActiveReader, revokeAllPendingBlobs]);

  // Clear drafts / notices / abort reader on project switch
  const prevScopeRef = useRef<string>(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      setNotice(null);
      setConfirmAction(null);
      blockedKeyTargetRef.current = null;
    }
  }, [scopeKey, abortActiveReader]);

  // Sync hex drafts when config changes (e.g. preset / undo / redo / project switch)
  useEffect(() => {
    setHexDrafts({ ...snapshot.config.baseColors });
  }, [snapshot.config.baseColors]);

  // Abort in-flight reader when entering protected state (quarantine/corruption) or collapsing
  useEffect(() => {
    if (isProtected || !open) {
      abortActiveReader();
    }
  }, [isProtected, open, abortActiveReader]);

  // LIFO Escape handler for confirm modal (central shortcut stack only)
  useEffect(() => {
    if (!confirmAction) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction]);

  // Button keydown guard (IME / repeat / modifier pass-through without preventDefault)
  const guardButtonKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const isActivate = event.key === "Enter" || event.key === " ";
    if (!isActivate) return;
    if (isImeComposingKeyEvent(event) || getEventRepeat(event) || hasModifier(event)) {
      blockedKeyTargetRef.current = event.currentTarget;
    }
  }, []);

  const clearBlockedKeyTarget = useCallback(() => {
    blockedKeyTargetRef.current = null;
  }, []);

  const consumeBlockedKeyClick = useCallback((target: EventTarget | null): boolean => {
    if (blockedKeyTargetRef.current && blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  }, []);

  const model = useMemo(() => computeCelSceneLighting(snapshot.config), [snapshot.config]);
  const exportPack = useMemo(() => buildExportContent(exportFormat, model), [exportFormat, model]);

  const controlsLocked = disabled || isProtected;

  const applyCommit = useCallback(
    (next: CelLightingConfig, successText?: string) => {
      if (disabledRef.current) return;
      const res = commitLightingConfig(projectId, next);
      if (!res.ok) {
        setNotice({ tone: "error", text: res.error ?? "設定を更新できませんでした。" });
        return;
      }
      if (successText && res.changed) {
        setNotice({ tone: "status", text: successText });
      } else {
        setNotice(null);
      }
    },
    [projectId],
  );

  const handleSelectPreset = useCallback(
    (presetId: CelLightingPresetId) => {
      if (controlsLocked) return;
      const preset = CEL_LIGHTING_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      applyCommit(
        {
          presetId: preset.id,
          settings: { ...preset.settings },
          baseColors: { ...snapshot.config.baseColors },
        },
        `演出見本「${preset.label}」を適用しました。`,
      );
    },
    [controlsLocked, snapshot.config.baseColors, applyCommit],
  );

  const handleSliderChange = useCallback(
    (key: keyof CelLightingSettings, rawValue: string) => {
      if (controlsLocked) return;
      const num = Number(rawValue);
      if (!Number.isFinite(num)) {
        setNotice({ tone: "error", text: "数値が不正です。" });
        return;
      }
      applyCommit({
        presetId: "custom",
        settings: { ...snapshot.config.settings, [key]: num },
        baseColors: { ...snapshot.config.baseColors },
      });
    },
    [controlsLocked, snapshot.config, applyCommit],
  );

  const handleHexCommit = useCallback(
    (partId: CelLightingPartId) => {
      if (controlsLocked) return;
      const draft = (hexDrafts[partId] ?? "").trim();
      if (!isValidHexColor(draft)) {
        setNotice({ tone: "error", text: "基本色は #RRGGBB 形式で入力してください。" });
        return;
      }
      applyCommit(
        {
          presetId: "custom",
          settings: { ...snapshot.config.settings },
          baseColors: { ...snapshot.config.baseColors, [partId]: draft.toUpperCase() },
        },
        "基本色を更新しました。",
      );
    },
    [controlsLocked, hexDrafts, snapshot.config, applyCommit],
  );

  const handleUndo = useCallback(() => {
    if (controlsLocked) return;
    const res = undoLightingConfig(projectId);
    if (!res.ok) setNotice({ tone: "error", text: res.error ?? "元に戻せませんでした。" });
    else setNotice({ tone: "status", text: "直前の状態へ戻しました。" });
  }, [controlsLocked, projectId]);

  const handleRedo = useCallback(() => {
    if (controlsLocked) return;
    const res = redoLightingConfig(projectId);
    if (!res.ok) setNotice({ tone: "error", text: res.error ?? "やり直せませんでした。" });
    else setNotice({ tone: "status", text: "操作をやり直しました。" });
  }, [controlsLocked, projectId]);

  const handleConfirmExecute = useCallback(() => {
    if (!confirmAction || disabledRef.current) return;
    if (consumedConfirmActions.has(confirmAction)) return;
    consumedConfirmActions.add(confirmAction);

    const action = confirmAction;
    if (action.kind === "clear_top_corruption") {
      const res = clearTopLevelCorruption();
      if (!res.ok) {
        consumedConfirmActions.delete(action);
        setNotice({ tone: "error", text: res.error ?? "隔離解除に失敗しました。" });
        return;
      }
      setConfirmAction(null);
      setNotice({ tone: "status", text: "保存領域の隔離を解除し初期状態へ復旧しました。" });
      return;
    }
    if (action.kind === "clear_scope_quarantine") {
      const res = clearScopeQuarantine(projectId);
      if (!res.ok) {
        consumedConfirmActions.delete(action);
        setNotice({ tone: "error", text: res.error ?? "作品の隔離解除に失敗しました。" });
        return;
      }
      setConfirmAction(null);
      setNotice({ tone: "status", text: "この作品の隔離を解除し初期状態へ復旧しました。" });
      return;
    }
    const res = commitLightingConfig(projectId, createDefaultLightingConfig());
    if (!res.ok) {
      consumedConfirmActions.delete(action);
      setNotice({ tone: "error", text: res.error ?? "初期化に失敗しました。" });
      return;
    }
    setConfirmAction(null);
    setNotice({ tone: "status", text: "環境光カラーモデル設定を初期状態へ戻しました。" });
  }, [confirmAction, projectId]);

  const handleImportFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      // ALWAYS abort any previous reader BEFORE 0B / >1 MiB checks
      abortActiveReader();
      const inputEl = event.currentTarget;
      const file = inputEl.files?.[0] ?? null;
      inputEl.value = "";
      if (!file || disabledRef.current || protectedRef.current || !isOpenRef.current) return;

      if (file.size === 0) {
        setNotice({ tone: "error", text: "ファイルが空（0 B）のため取り込めません。" });
        return;
      }
      if (file.size > CEL_LIGHTING_SINGLE_MAX_BYTES) {
        setNotice({ tone: "error", text: "ファイルサイズが上限（1 MiB）を超えています。" });
        return;
      }

      const token = readerGenRef.current + 1;
      readerGenRef.current = token;
      const reader = new FileReader();
      const state: ActiveReaderState = { reader, token, selfAborted: false };
      activeReaderRef.current = state;

      reader.onload = () => {
        if (activeReaderRef.current?.token !== token) return;
        activeReaderRef.current = null;
        if (
          state.selfAborted ||
          !isOpenRef.current ||
          disabledRef.current ||
          protectedRef.current
        ) {
          return;
        }
        const raw = reader.result;
        if (typeof raw !== "string") {
          setNotice({ tone: "error", text: "ファイル内容を文字列として読み取れませんでした。" });
          return;
        }
        if (utf8ByteLength(raw) > CEL_LIGHTING_SINGLE_MAX_BYTES) {
          setNotice({ tone: "error", text: "取り込みデータが上限（UTF-8 1 MiB）を超えています。" });
          return;
        }
        const parsed = importLightingPackJson(raw);
        if (!parsed.ok) {
          setNotice({ tone: "error", text: parsed.error });
          return;
        }
        const res = commitLightingConfig(projectId, parsed.config);
        if (!res.ok) {
          setNotice({ tone: "error", text: res.error ?? "取り込み結果を保存できませんでした。" });
          return;
        }
        setNotice({ tone: "status", text: "環境光カラーモデルパックを取り込みました。" });
      };
      reader.onerror = () => {
        if (activeReaderRef.current?.token !== token) return;
        activeReaderRef.current = null;
        if (!state.selfAborted) {
          setNotice({ tone: "error", text: "ファイルの読み込み中にエラーが発生しました。" });
        }
      };
      reader.onabort = () => {
        if (activeReaderRef.current?.token === token) {
          activeReaderRef.current = null;
        }
        // Intentional aborts never emit a fake error alert
      };

      try {
        reader.readAsText(file, "UTF-8");
      } catch {
        if (activeReaderRef.current?.token === token) {
          activeReaderRef.current = null;
        }
        setNotice({ tone: "error", text: "ファイルの読み込みを開始できませんでした。" });
      }
    },
    [abortActiveReader, projectId],
  );

  const handleDownload = useCallback(() => {
    if (disabledRef.current || !isOpenRef.current) return;
    if (
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      setNotice({ tone: "error", text: "この環境ではファイルダウンロードを実行できません。" });
      return;
    }
    let createdUrl: string | null = null;
    try {
      const blob = new Blob([exportPack.text], { type: exportPack.mime });
      const rawUrl = URL.createObjectURL(blob);
      if (!isValidBlobUrl(rawUrl)) {
        setNotice({ tone: "error", text: "生成されたダウンロード URL が不正なため中止しました。" });
        return;
      }
      createdUrl = rawUrl;
      const anchor = document.createElement("a");
      anchor.href = rawUrl;
      anchor.download = `cel-scene-lighting-${model.config.presetId}.${exportPack.ext}`;
      anchor.click();
      setNotice({ tone: "status", text: `${exportFormat.toUpperCase()} 形式で書き出しました。` });
    } catch {
      setNotice({ tone: "error", text: "ファイルの書き出しに失敗しました。" });
    } finally {
      if (createdUrl && isValidBlobUrl(createdUrl)) {
        const urlToRevoke = createdUrl;
        const timerId = setTimeout(() => {
          for (const entry of pendingBlobsRef.current) {
            if (entry.url === urlToRevoke) {
              pendingBlobsRef.current.delete(entry);
              break;
            }
          }
          try {
            URL.revokeObjectURL(urlToRevoke);
          } catch {
            // Ignore revoke failures
          }
        }, BLOB_REVOKE_DELAY_MS);
        pendingBlobsRef.current.add({ url: urlToRevoke, timerId });
      }
    }
  }, [exportPack, exportFormat, model.config.presetId]);

  const handleCopy = useCallback(async () => {
    if (disabledRef.current) return;
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        setNotice({ tone: "error", text: "クリップボードへアクセスできません。" });
        return;
      }
      await navigator.clipboard.writeText(exportPack.text);
      setNotice({
        tone: "status",
        text: `${exportFormat.toUpperCase()} をクリップボードへコピーしました。`,
      });
    } catch {
      setNotice({ tone: "error", text: "クリップボードへのコピーに失敗しました。" });
    }
  }, [exportPack.text, exportFormat]);

  // Single exclusive role="alert": priority = topLevel/scope quarantine error > notice error
  // When healthy and no error notice, renders ZERO role="alert" elements (protects #1240 tests).
  const alertText = isProtected
    ? (snapshot.lastError ?? (notice?.tone === "error" ? notice.text : null))
    : notice?.tone === "error"
      ? notice.text
      : snapshot.lastError;
  const statusText = notice?.tone === "status" ? notice.text : null;

  return (
    <section
      data-testid="cel-scene-lighting-panel"
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px] text-[var(--text-primary)]"
    >
      {/* Header toggle (always rendered; never wrapped in native details) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          id={headingId}
          type="button"
          data-testid="cel-scene-lighting-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onKeyDown={guardButtonKeyDown}
          onKeyUp={clearBlockedKeyTarget}
          onBlur={clearBlockedKeyTarget}
          onPointerDown={clearBlockedKeyTarget}
          onClick={(e) => {
            if (consumeBlockedKeyClick(e.currentTarget)) return;
            setOpen((prev) => !prev);
          }}
          className="inline-flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span>環境光カラーモデル＆影生成スタジオ</span>
          <span className="flex shrink-0 items-center gap-1.5 text-[10px] font-medium">
            <span
              data-testid="cel-scene-lighting-badge"
              className={`rounded-[2px] border px-1.5 py-0.5 tabular-nums ${statusBadgeClass(model.audit.status)}`}
            >
              {statusLabel(model.audit.status)}
            </span>
            <span className="text-[var(--text-secondary)]">{open ? "折りたたむ" : "展開"}</span>
          </span>
        </button>
      </div>

      {/* Single exclusive role="alert" (always visible even when collapsed or disabled) */}
      {alertText && (
        <div
          role="alert"
          data-testid="cel-scene-lighting-alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 flex-1">{alertText}</span>
          {isProtected && (
            <button
              type="button"
              data-testid="cel-scene-lighting-quarantine-clear-btn"
              disabled={disabled}
              onKeyDown={guardButtonKeyDown}
              onKeyUp={clearBlockedKeyTarget}
              onBlur={clearBlockedKeyTarget}
              onPointerDown={clearBlockedKeyTarget}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget) || disabled) return;
                setConfirmAction(
                  snapshot.topLevelCorrupted
                    ? {
                        kind: "clear_top_corruption",
                        title: "保存領域の隔離を解除",
                        description:
                          "破損した保存領域と隔離データを消去し、初期状態へ復旧します。よろしいですか？",
                        confirmLabel: "隔離を解除して初期化",
                      }
                    : {
                        kind: "clear_scope_quarantine",
                        title: "作品の隔離を解除",
                        description:
                          "この作品の破損データを消去し、初期カラーモデルへ復旧します。他作品は保持されます。",
                        confirmLabel: "この作品を初期化",
                      },
                );
              }}
              className={BTN_DANGER}
            >
              隔離を解除
            </button>
          )}
        </div>
      )}

      {/* Non-error status feedback */}
      {statusText && (
        <div
          role="status"
          data-testid="cel-scene-lighting-status"
          className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {statusText}
        </div>
      )}

      {/* Body (shown only when expanded) */}
      {open && (
        <div id={bodyId} className="flex flex-col gap-2.5 pt-1">
          {/* Top toolbar: Undo/Redo/Reset */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="cel-scene-lighting-undo-btn"
                disabled={controlsLocked || !snapshot.canUndo}
                onKeyDown={guardButtonKeyDown}
                onKeyUp={clearBlockedKeyTarget}
                onBlur={clearBlockedKeyTarget}
                onPointerDown={clearBlockedKeyTarget}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleUndo();
                }}
                className={BTN_NEUTRAL}
              >
                元に戻す ({snapshot.undoCount})
              </button>
              <button
                type="button"
                data-testid="cel-scene-lighting-redo-btn"
                disabled={controlsLocked || !snapshot.canRedo}
                onKeyDown={guardButtonKeyDown}
                onKeyUp={clearBlockedKeyTarget}
                onBlur={clearBlockedKeyTarget}
                onPointerDown={clearBlockedKeyTarget}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleRedo();
                }}
                className={BTN_NEUTRAL}
              >
                やり直す ({snapshot.redoCount})
              </button>
            </div>
            <button
              type="button"
              data-testid="cel-scene-lighting-reset-btn"
              disabled={controlsLocked}
              onKeyDown={guardButtonKeyDown}
              onKeyUp={clearBlockedKeyTarget}
              onBlur={clearBlockedKeyTarget}
              onPointerDown={clearBlockedKeyTarget}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget) || controlsLocked) return;
                setConfirmAction({
                  kind: "reset",
                  title: "設定を初期状態へ戻す",
                  description:
                    "現在の環境光・影・基本色設定を昼間基準の初期状態へ戻します（元に戻すで復帰可能）。",
                  confirmLabel: "初期状態へ戻す",
                });
              }}
              className={BTN_DANGER}
            >
              初期化
            </button>
          </div>

          {/* 6 Time-of-day presets */}
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              演出時間帯見本（6種）
            </span>
            <div className="flex flex-wrap gap-1.5">
              {CEL_LIGHTING_PRESETS.map((preset) => {
                const active = snapshot.config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`cel-scene-lighting-sample-${preset.id}`}
                    aria-pressed={active}
                    disabled={controlsLocked}
                    title={preset.description}
                    onKeyDown={guardButtonKeyDown}
                    onKeyUp={clearBlockedKeyTarget}
                    onBlur={clearBlockedKeyTarget}
                    onPointerDown={clearBlockedKeyTarget}
                    onClick={(e) => {
                      if (consumeBlockedKeyClick(e.currentTarget)) return;
                      handleSelectPreset(preset.id);
                    }}
                    className={active ? BTN_ACCENT : BTN_NEUTRAL}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Audit KPI summary */}
          <div
            data-testid="cel-scene-lighting-audit-kpi"
            className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums"
          >
            <span
              className={`rounded-[2px] border px-2 py-0.5 font-semibold ${statusBadgeClass(model.audit.status)}`}
            >
              総合判定: {statusLabel(model.audit.status)}
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[var(--text-primary)]">
              最小 ΔL*1: {model.audit.minShadow1DeltaL.toFixed(1)}
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[var(--text-primary)]">
              白目-瞳 ΔL*: {model.audit.eyeContrastDeltaL.toFixed(1)}
            </span>
            <span
              data-testid="cel-scene-lighting-skin-drift"
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[var(--text-primary)]"
            >
              肌色相ずれ: {model.audit.skinHueDriftDeg.toFixed(1)}°
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[var(--text-secondary)]">
              暗部潰れ: {model.audit.darkCrushCount} / 白飛び: {model.audit.shadowBlowoutCount}
            </span>
          </div>

          {model.audit.issues.length > 0 && (
            <div className="flex flex-col gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-amber-fg)]">
              {model.audit.issues.map((issue) => (
                <div key={`${issue.code}-${issue.severity}`}>{issue.message}</div>
              ))}
            </div>
          )}

          {/* Controls grid: 10 lighting sliders */}
          <div className="grid grid-cols-1 gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 sm:grid-cols-2">
            {SLIDER_DEFS.map((def) => {
              const value = snapshot.config.settings[def.key];
              return (
                <label key={def.key} className="flex flex-col gap-1 text-[10px]">
                  <span className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
                    <span>{def.label}</span>
                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                      {def.step < 1 ? value.toFixed(2) : value}
                      {def.unit}
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid={`cel-scene-lighting-slider-${def.key}`}
                    aria-label={def.label}
                    disabled={controlsLocked}
                    min={def.min}
                    max={def.max}
                    step={def.step}
                    value={value}
                    onChange={(e) => handleSliderChange(def.key, e.target.value)}
                    className="st-range w-full"
                  />
                </label>
              );
            })}
          </div>

          {/* 6 Base colors editor */}
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              基本色指定モデル（6パーツ・#RRGGBB）
            </span>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
              {CEL_LIGHTING_PART_SPECS.map((spec) => (
                <div key={spec.id} className="flex min-w-0 flex-col gap-1">
                  <span className="text-[10px] text-[var(--text-secondary)]">
                    {spec.label}
                    {spec.skinProtect ? "（肌保護）" : ""}
                  </span>
                  <div className="flex items-center gap-1">
                    <span
                      className="h-5 w-5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                      style={{ backgroundColor: snapshot.config.baseColors[spec.id] }}
                    />
                    <input
                      type="text"
                      data-testid={`cel-scene-lighting-base-${spec.id}`}
                      aria-label={`${spec.label} 基本色 HEX`}
                      disabled={controlsLocked}
                      value={hexDrafts[spec.id] ?? ""}
                      onChange={(e) =>
                        setHexDrafts((prev) => ({ ...prev, [spec.id]: e.target.value }))
                      }
                      onBlur={() => {
                        if (
                          (hexDrafts[spec.id] ?? "").trim().toUpperCase() !==
                          snapshot.config.baseColors[spec.id].toUpperCase()
                        ) {
                          handleHexCommit(spec.id);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.key === "Enter" &&
                          !isImeComposingKeyEvent(e) &&
                          !getEventRepeat(e) &&
                          !hasModifier(e)
                        ) {
                          handleHexCommit(spec.id);
                        }
                      }}
                      className={`${INPUT_BASE} font-mono`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 2 Real-time SVGs */}
          <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            <MatrixSvg model={model} />
            <ScatterPlotSvg model={model} />
          </div>

          {/* 4-format export + JSON pack import */}
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                {(["json", "csv", "markdown", "svg"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`cel-scene-lighting-fmt-${fmt}`}
                    aria-pressed={exportFormat === fmt}
                    onKeyDown={guardButtonKeyDown}
                    onKeyUp={clearBlockedKeyTarget}
                    onBlur={clearBlockedKeyTarget}
                    onPointerDown={clearBlockedKeyTarget}
                    onClick={(e) => {
                      if (consumeBlockedKeyClick(e.currentTarget)) return;
                      setExportFormat(fmt);
                    }}
                    className={exportFormat === fmt ? BTN_ACCENT : BTN_NEUTRAL}
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="cel-scene-lighting-copy-btn"
                  disabled={disabled}
                  onKeyDown={guardButtonKeyDown}
                  onKeyUp={clearBlockedKeyTarget}
                  onBlur={clearBlockedKeyTarget}
                  onPointerDown={clearBlockedKeyTarget}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e.currentTarget)) return;
                    void handleCopy();
                  }}
                  className={BTN_NEUTRAL}
                >
                  コピー
                </button>
                <button
                  type="button"
                  data-testid="cel-scene-lighting-download-btn"
                  disabled={disabled}
                  onKeyDown={guardButtonKeyDown}
                  onKeyUp={clearBlockedKeyTarget}
                  onBlur={clearBlockedKeyTarget}
                  onPointerDown={clearBlockedKeyTarget}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e.currentTarget)) return;
                    handleDownload();
                  }}
                  className={BTN_ACCENT}
                >
                  保存
                </button>
                <button
                  type="button"
                  data-testid="cel-scene-lighting-import-btn"
                  disabled={controlsLocked}
                  onKeyDown={guardButtonKeyDown}
                  onKeyUp={clearBlockedKeyTarget}
                  onBlur={clearBlockedKeyTarget}
                  onPointerDown={clearBlockedKeyTarget}
                  onClick={(e) => {
                    if (consumeBlockedKeyClick(e.currentTarget) || controlsLocked) return;
                    fileInputRef.current?.click();
                  }}
                  className={BTN_NEUTRAL}
                >
                  JSON 読込
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  data-testid="cel-scene-lighting-import-input"
                  aria-label="環境光カラーモデルパック JSON を読み込む"
                  disabled={controlsLocked}
                  onChange={handleImportFile}
                  className="hidden"
                />
              </div>
            </div>
            <textarea
              readOnly
              aria-label="書き出しプレビュー"
              data-testid="cel-scene-lighting-export-preview"
              value={exportPack.text}
              rows={5}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)]"
            />
          </div>
        </div>
      )}

      {/* Confirm Modal (always visible even when collapsed or disabled; action button respects disabled) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={modalTitleId}
          data-testid="cel-scene-lighting-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="flex w-full max-w-[360px] flex-col gap-2.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 text-[11px] text-[var(--text-primary)]">
            <h3 id={modalTitleId} className="text-[12px] font-semibold text-[var(--text-primary)]">
              {confirmAction.title}
            </h3>
            <p className="text-[11px] text-[var(--text-secondary)]">{confirmAction.description}</p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="cel-scene-lighting-confirm-cancel"
                onKeyDown={guardButtonKeyDown}
                onKeyUp={clearBlockedKeyTarget}
                onBlur={clearBlockedKeyTarget}
                onPointerDown={clearBlockedKeyTarget}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  setConfirmAction(null);
                }}
                className={BTN_NEUTRAL}
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="cel-scene-lighting-confirm-ok"
                disabled={disabled}
                onKeyDown={guardButtonKeyDown}
                onKeyUp={clearBlockedKeyTarget}
                onBlur={clearBlockedKeyTarget}
                onPointerDown={clearBlockedKeyTarget}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleConfirmExecute();
                }}
                className={BTN_DANGER}
              >
                {confirmAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
