import {
  BookmarkPlus,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Lock,
  Magnet,
  Redo2,
  RotateCcw,
  Share2,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  BUILTIN_PRESETS,
  COLOR_TOKEN_OPTIONS,
  COMPOSITION_GUIDE_META,
  type CompositionGuideId,
  clampFinite,
  exportSharePackJson,
  exportSummaryCsv,
  exportSummaryMarkdown,
  type GoldenSpiralOrientation,
  HORIZON_ANGLE_MAX_DEG,
  HORIZON_ANGLE_MIN_DEG,
  MAX_CUSTOM_PRESETS,
  MAX_HISTORY_STEPS,
  type MangaBindingSide,
  OPACITY_MAX,
  OPACITY_MIN,
  type PerspectiveMode,
  RAY_DENSITY_MAX,
  RAY_DENSITY_MIN,
  type RulerColorTokenId,
  type RulerPresetDuplicateMode,
  SYM_CENTER_MAX,
  SYM_CENTER_MIN,
  SYM_DIVISIONS_MAX,
  SYM_DIVISIONS_MIN,
  type SymmetryMode,
  VP_MAX,
  VP_MIN,
} from "./perspectiveRulerEngine";
import { perspectiveRulerActions, usePerspectiveRulerProjectState } from "./perspectiveRulerStore";

export interface PerspectiveRulerPanelProps {
  readonly projectId: string | null;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly disabled?: boolean;
  readonly defaultShareOpen?: boolean;
  readonly storage?: Storage | null;
  readonly blobRevokeGraceMs?: number;
}

type PanelFeedback = {
  readonly tone: "ok" | "error";
  readonly message: string;
  readonly source: "preset" | "share" | "general";
} | null;

const BTN_BASE =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const BTN_ACTIVE =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const PERSPECTIVE_MODES: readonly { readonly id: PerspectiveMode; readonly label: string }[] = [
  { id: "off", label: "OFF" },
  { id: "one_point", label: "1点" },
  { id: "two_point", label: "2点" },
  { id: "three_point", label: "3点" },
];

const SPIRAL_ORIENTATIONS: readonly {
  readonly id: GoldenSpiralOrientation;
  readonly label: string;
}[] = [
  { id: "tl", label: "左上" },
  { id: "tr", label: "右上" },
  { id: "bl", label: "左下" },
  { id: "br", label: "右下" },
];

export function PerspectiveRulerPanel({
  projectId,
  canvasWidth,
  canvasHeight,
  disabled = false,
  defaultShareOpen = false,
  storage,
  blobRevokeGraceMs = 4000,
}: PerspectiveRulerPanelProps) {
  const snapshot = usePerspectiveRulerProjectState(projectId, storage);
  const { data, undoStack, redoStack, loadCorrupted } = snapshot;
  const s = data.settings;
  const isLocked = disabled || !projectId;

  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [importText, setImportText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<RulerPresetDuplicateMode>("rename");
  const [feedback, setFeedback] = useState<PanelFeedback>(null);

  const pendingBlobUrlsRef = useRef<Array<{ url: string; timer: ReturnType<typeof setTimeout> }>>(
    [],
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Clear transient drafts/errors when switching projects or becoming disabled
  useEffect(() => {
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setImportText("");
    setFeedback(null);
    if (disabled || !projectId) {
      setShareOpen(false);
    }
  }, [projectId, disabled]);

  // LIFO Escape handler for share drawer
  useEffect(() => {
    if (!shareOpen || isLocked) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [shareOpen, isLocked]);

  // Clean up any pending blob URLs and grace timers on unmount
  useEffect(() => {
    return () => {
      for (const entry of pendingBlobUrlsRef.current) {
        clearTimeout(entry.timer);
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // ignore
        }
      }
      pendingBlobUrlsRef.current = [];
    };
  }, []);

  const triggerDownload = useCallback(
    (content: string, filename: string, mimeType: string) => {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setFeedback({
          tone: "error",
          message: "この環境ではファイル出力に対応していません。",
          source: "share",
        });
        return;
      }
      try {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = "noopener";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();

        const timer = setTimeout(() => {
          pendingBlobUrlsRef.current = pendingBlobUrlsRef.current.filter((e) => e.url !== url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }, blobRevokeGraceMs);
        pendingBlobUrlsRef.current.push({ url, timer });
        setFeedback({ tone: "ok", message: `「${filename}」を書き出しました。`, source: "share" });
      } catch {
        setFeedback({
          tone: "error",
          message: "ファイル書き出しに失敗しました。",
          source: "share",
        });
      }
    },
    [blobRevokeGraceMs],
  );

  const runUpdate = useCallback(
    (fn: Parameters<typeof perspectiveRulerActions.updateSettings>[1]) => {
      if (isLocked) return;
      const res = perspectiveRulerActions.updateSettings(projectId, fn, { storage });
      if (!res.ok && res.error) {
        setFeedback({ tone: "error", message: res.error, source: "general" });
      } else {
        setFeedback(null);
      }
    },
    [isLocked, projectId, storage],
  );

  const handleSavePreset = useCallback(() => {
    if (isLocked) return;
    const res = perspectiveRulerActions.saveCustomPreset(
      projectId,
      presetNameDraft,
      presetNoteDraft,
      storage,
    );
    if (!res.ok) {
      setFeedback({
        tone: "error",
        message: res.error ?? "保存に失敗しました。",
        source: "preset",
      });
      return;
    }
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setFeedback({
      tone: "ok",
      message: res.message ?? "プリセットを保存しました。",
      source: "preset",
    });
  }, [isLocked, presetNameDraft, presetNoteDraft, projectId, storage]);

  const guardActionKeyDown = useCallback((ev: KeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingKeyEvent(ev) || ev.repeat) {
      ev.preventDefault();
    }
  }, []);

  const guardNumericInputKeyDown = useCallback((ev: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(ev)) return;
    if (ev.key === "Enter" && ev.repeat) {
      ev.preventDefault();
    }
  }, []);

  const handlePresetNameKeyDown = useCallback(
    (ev: KeyboardEvent<HTMLInputElement>) => {
      if (ev.key !== "Enter") return;
      if (isImeComposingKeyEvent(ev)) return;
      if (ev.repeat) {
        ev.preventDefault();
        return;
      }
      ev.preventDefault();
      handleSavePreset();
    },
    [handleSavePreset],
  );

  const handleImportJson = useCallback(() => {
    if (isLocked) return;
    const res = perspectiveRulerActions.importSharePackJson(
      projectId,
      importText,
      duplicateMode,
      storage,
    );
    if (!res.ok) {
      setFeedback({
        tone: "error",
        message: res.error ?? "取り込みに失敗しました。",
        source: "share",
      });
      return;
    }
    setImportText("");
    setFeedback({
      tone: "ok",
      message: res.message ?? "取り込みが完了しました。",
      source: "share",
    });
  }, [duplicateMode, importText, isLocked, projectId, storage]);

  const handleImportFile = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const file = ev.target.files?.[0];
      ev.target.value = "";
      if (!file || isLocked) return;
      const reader = new FileReader();
      reader.onload = () => {
        const raw = typeof reader.result === "string" ? reader.result : "";
        setImportText(raw);
      };
      reader.onerror = () => {
        setFeedback({
          tone: "error",
          message: "ファイルの読み込みに失敗しました。",
          source: "share",
        });
      };
      reader.readAsText(file, "utf-8");
    },
    [isLocked],
  );

  const toggleGuide = (guideId: CompositionGuideId) => {
    runUpdate((prev) => {
      const exists = prev.guides.activeGuides.includes(guideId);
      const next = exists
        ? prev.guides.activeGuides.filter((id) => id !== guideId)
        : [...prev.guides.activeGuides, guideId];
      return {
        ...prev,
        enabled: prev.enabled || !exists,
        guides: { ...prev.guides, activeGuides: next },
      };
    });
  };

  const activeVpKeys: readonly ("vp1" | "vp2" | "vp3")[] =
    s.perspective.mode === "one_point"
      ? ["vp1"]
      : s.perspective.mode === "two_point"
        ? ["vp1", "vp2"]
        : s.perspective.mode === "three_point"
          ? ["vp1", "vp2", "vp3"]
          : [];

  return (
    <div
      data-testid="photo-perspective-ruler-panel"
      className="flex flex-col gap-2 bg-[var(--bg-panel)] p-2.5 text-[10px] text-[var(--text-secondary)]"
    >
      {/* Top master toolbar */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          data-testid="persp-ruler-enabled-toggle"
          disabled={isLocked}
          aria-pressed={s.enabled}
          onClick={() => runUpdate((prev) => ({ ...prev, enabled: !prev.enabled }))}
          className={s.enabled ? BTN_ACTIVE : BTN_BASE}
        >
          <span>{s.enabled ? "有効" : "無効"}</span>
        </button>
        <button
          type="button"
          data-testid="persp-ruler-visibility-toggle"
          disabled={isLocked}
          aria-pressed={s.visible}
          aria-label="定規ガイド表示切替"
          onClick={() => runUpdate((prev) => ({ ...prev, visible: !prev.visible }))}
          className={s.visible ? BTN_ACTIVE : BTN_BASE}
        >
          {s.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
          <span>表示</span>
        </button>
        <button
          type="button"
          data-testid="persp-ruler-snap-toggle"
          disabled={isLocked}
          aria-pressed={s.snapEnabled}
          onClick={() => runUpdate((prev) => ({ ...prev, snapEnabled: !prev.snapEnabled }))}
          className={s.snapEnabled ? BTN_ACTIVE : BTN_BASE}
        >
          <Magnet className="h-3 w-3" />
          <span>吸着</span>
        </button>
        <button
          type="button"
          data-testid="persp-ruler-lock-toggle"
          disabled={isLocked}
          aria-pressed={s.locked}
          onClick={() => runUpdate((prev) => ({ ...prev, locked: !prev.locked }))}
          className={s.locked ? BTN_ACTIVE : BTN_BASE}
        >
          {s.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
          <span>{s.locked ? "ロック" : "固定"}</span>
        </button>
      </div>

      {/* History & Utility Row */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="persp-ruler-undo-btn"
            disabled={isLocked || undoStack.length === 0}
            aria-label="定規変更を元に戻す"
            onKeyDown={guardActionKeyDown}
            onClick={() => {
              const res = perspectiveRulerActions.undo(projectId, storage);
              if (!res.ok && res.error) {
                setFeedback({ tone: "error", message: res.error, source: "general" });
              }
            }}
            className={BTN_BASE}
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="persp-ruler-redo-btn"
            disabled={isLocked || redoStack.length === 0}
            aria-label="定規変更をやり直す"
            onKeyDown={guardActionKeyDown}
            onClick={() => {
              const res = perspectiveRulerActions.redo(projectId, storage);
              if (!res.ok && res.error) {
                setFeedback({ tone: "error", message: res.error, source: "general" });
              }
            }}
            className={BTN_BASE}
          >
            <Redo2 className="h-3 w-3" />
            <span>進む</span>
          </button>
          <span className="px-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
            {undoStack.length}/{MAX_HISTORY_STEPS}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="persp-ruler-share-toggle"
            disabled={isLocked}
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className={shareOpen ? BTN_ACTIVE : BTN_BASE}
          >
            <Share2 className="h-3 w-3" />
            <span>共有</span>
          </button>
          <button
            type="button"
            data-testid="persp-ruler-reset-btn"
            disabled={isLocked}
            aria-label="定規設定を初期化"
            onClick={() => {
              const res = perspectiveRulerActions.resetSettings(projectId, storage);
              if (!res.ok && res.error) {
                setFeedback({ tone: "error", message: res.error, source: "general" });
              }
            }}
            className={BTN_BASE}
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Single feedback / alert region (hidden when locked/disabled) */}
      {!isLocked && (feedback || loadCorrupted) && (
        <div
          role={feedback?.tone === "error" || loadCorrupted ? "alert" : "status"}
          data-testid="persp-ruler-feedback"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
            feedback?.tone === "error" || loadCorrupted
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback?.message ??
            "保存データが破損していたため既定設定で復旧しました（他作品には影響ありません）。"}
        </div>
      )}

      {/* Perspective Section */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1">
          <span className="font-semibold text-[var(--text-primary)]">透視定規</span>
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
            {canvasWidth}×{canvasHeight}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {PERSPECTIVE_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={`persp-ruler-mode-${m.id}`}
              disabled={isLocked}
              aria-pressed={s.perspective.mode === m.id}
              onClick={() =>
                runUpdate((prev) => ({
                  ...prev,
                  enabled: m.id === "off" ? prev.enabled : true,
                  perspective: { ...prev.perspective, mode: m.id },
                }))
              }
              className={s.perspective.mode === m.id ? BTN_ACTIVE : BTN_BASE}
            >
              {m.label}
            </button>
          ))}
        </div>

        <label className="flex flex-col gap-0.5">
          <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
            <span>アイレベル角度</span>
            <span>{s.perspective.horizonAngleDeg.toFixed(1)}°</span>
          </span>
          <input
            type="range"
            data-testid="persp-ruler-horizon-angle-slider"
            disabled={isLocked}
            min={HORIZON_ANGLE_MIN_DEG}
            max={HORIZON_ANGLE_MAX_DEG}
            step={0.5}
            value={s.perspective.horizonAngleDeg}
            onChange={(ev) =>
              runUpdate((prev) => ({
                ...prev,
                perspective: {
                  ...prev.perspective,
                  horizonAngleDeg: clampFinite(
                    Number(ev.target.value),
                    HORIZON_ANGLE_MIN_DEG,
                    HORIZON_ANGLE_MAX_DEG,
                    0,
                  ),
                },
              }))
            }
          />
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5">
            <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
              <span>放射線本数</span>
              <span>{s.perspective.rayDensity}</span>
            </span>
            <input
              type="range"
              data-testid="persp-ruler-density-slider"
              disabled={isLocked}
              min={RAY_DENSITY_MIN}
              max={RAY_DENSITY_MAX}
              step={1}
              value={s.perspective.rayDensity}
              onChange={(ev) =>
                runUpdate((prev) => ({
                  ...prev,
                  perspective: {
                    ...prev.perspective,
                    rayDensity: Math.round(
                      clampFinite(Number(ev.target.value), RAY_DENSITY_MIN, RAY_DENSITY_MAX, 12),
                    ),
                  },
                }))
              }
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
              <span>不透明度</span>
              <span>{Math.round(s.perspective.opacity * 100)}%</span>
            </span>
            <input
              type="range"
              data-testid="persp-ruler-opacity-slider"
              disabled={isLocked}
              min={OPACITY_MIN}
              max={OPACITY_MAX}
              step={0.01}
              value={s.perspective.opacity}
              onChange={(ev) =>
                runUpdate((prev) => ({
                  ...prev,
                  perspective: {
                    ...prev.perspective,
                    opacity: clampFinite(Number(ev.target.value), OPACITY_MIN, OPACITY_MAX, 0.72),
                  },
                }))
              }
            />
          </label>
        </div>

        {/* VP Coordinate Numeric Inputs */}
        {activeVpKeys.length > 0 && (
          <div className="flex flex-col gap-1 pt-0.5">
            {activeVpKeys.map((vpKey) => {
              const vp = s.perspective[vpKey];
              return (
                <div key={vpKey} className="grid grid-cols-[32px_1fr_1fr] items-center gap-1">
                  <span className="font-mono text-[10px] font-semibold text-[var(--text-muted)] uppercase">
                    {vpKey}
                  </span>
                  <input
                    type="number"
                    data-testid={`persp-ruler-${vpKey}-x`}
                    aria-label={`${vpKey.toUpperCase()} X座標`}
                    disabled={isLocked || s.locked}
                    min={VP_MIN}
                    max={VP_MAX}
                    step={0.05}
                    value={vp.x}
                    onKeyDown={guardNumericInputKeyDown}
                    onChange={(ev) => {
                      const val = Number(ev.target.value);
                      if (!Number.isFinite(val)) return;
                      runUpdate((prev) => ({
                        ...prev,
                        perspective: {
                          ...prev.perspective,
                          [vpKey]: {
                            ...prev.perspective[vpKey],
                            x: clampFinite(val, VP_MIN, VP_MAX, prev.perspective[vpKey].x),
                          },
                        },
                      }));
                    }}
                    className={INPUT_BASE}
                  />
                  <input
                    type="number"
                    data-testid={`persp-ruler-${vpKey}-y`}
                    aria-label={`${vpKey.toUpperCase()} Y座標`}
                    disabled={isLocked || s.locked}
                    min={VP_MIN}
                    max={VP_MAX}
                    step={0.05}
                    value={vp.y}
                    onKeyDown={guardNumericInputKeyDown}
                    onChange={(ev) => {
                      const val = Number(ev.target.value);
                      if (!Number.isFinite(val)) return;
                      runUpdate((prev) => ({
                        ...prev,
                        perspective: {
                          ...prev.perspective,
                          [vpKey]: {
                            ...prev.perspective[vpKey],
                            y: clampFinite(val, VP_MIN, VP_MAX, prev.perspective[vpKey].y),
                          },
                        },
                      }));
                    }}
                    className={INPUT_BASE}
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* Semantic color token selector */}
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <span className="text-[10px] text-[var(--text-muted)]">線色:</span>
          {COLOR_TOKEN_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-testid={`persp-ruler-color-${opt.id}`}
              disabled={isLocked}
              aria-pressed={s.perspective.colorToken === opt.id}
              onClick={() =>
                runUpdate((prev) => ({
                  ...prev,
                  perspective: {
                    ...prev.perspective,
                    colorToken: opt.id as RulerColorTokenId,
                  },
                }))
              }
              className={s.perspective.colorToken === opt.id ? BTN_ACTIVE : BTN_BASE}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Symmetry Ruler Section */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1">
          <span className="font-semibold text-[var(--text-primary)]">対称定規</span>
          <button
            type="button"
            data-testid="persp-ruler-sym-enabled-toggle"
            disabled={isLocked}
            aria-pressed={s.symmetry.enabled}
            onClick={() =>
              runUpdate((prev) => ({
                ...prev,
                enabled: prev.enabled || !prev.symmetry.enabled,
                symmetry: { ...prev.symmetry, enabled: !prev.symmetry.enabled },
              }))
            }
            className={s.symmetry.enabled ? BTN_ACTIVE : BTN_BASE}
          >
            {s.symmetry.enabled ? "ON" : "OFF"}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          {(
            [
              { id: "line", label: "線対称 (2本)" },
              { id: "radial", label: "放射対称" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={`persp-ruler-sym-mode-${m.id}`}
              disabled={isLocked}
              aria-pressed={s.symmetry.mode === m.id}
              onClick={() =>
                runUpdate((prev) => ({
                  ...prev,
                  enabled: true,
                  symmetry: {
                    ...prev.symmetry,
                    enabled: true,
                    mode: m.id as SymmetryMode,
                  },
                }))
              }
              className={s.symmetry.mode === m.id ? BTN_ACTIVE : BTN_BASE}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5">
            <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
              <span>基準角度</span>
              <span>{Math.round(s.symmetry.baseAngleDeg)}°</span>
            </span>
            <input
              type="range"
              data-testid="persp-ruler-sym-angle-slider"
              disabled={isLocked}
              min={0}
              max={360}
              step={1}
              value={s.symmetry.baseAngleDeg}
              onChange={(ev) =>
                runUpdate((prev) => ({
                  ...prev,
                  symmetry: {
                    ...prev.symmetry,
                    baseAngleDeg: clampFinite(Number(ev.target.value), 0, 360, 0),
                  },
                }))
              }
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
              <span>分割数</span>
              <span>{s.symmetry.divisions}</span>
            </span>
            <input
              type="range"
              data-testid="persp-ruler-sym-divisions-slider"
              disabled={isLocked || s.symmetry.mode === "line"}
              min={SYM_DIVISIONS_MIN}
              max={SYM_DIVISIONS_MAX}
              step={1}
              value={s.symmetry.divisions}
              onChange={(ev) =>
                runUpdate((prev) => ({
                  ...prev,
                  symmetry: {
                    ...prev.symmetry,
                    divisions: Math.round(
                      clampFinite(Number(ev.target.value), SYM_DIVISIONS_MIN, SYM_DIVISIONS_MAX, 8),
                    ),
                  },
                }))
              }
            />
          </label>
        </div>

        <div className="grid grid-cols-[44px_1fr_1fr] items-center gap-1">
          <span className="text-[10px] text-[var(--text-muted)]">中心</span>
          <input
            type="number"
            data-testid="persp-ruler-sym-cx"
            aria-label="対称中心 X座標"
            disabled={isLocked || s.locked}
            min={SYM_CENTER_MIN}
            max={SYM_CENTER_MAX}
            step={0.05}
            value={s.symmetry.center.x}
            onKeyDown={guardNumericInputKeyDown}
            onChange={(ev) => {
              const v = Number(ev.target.value);
              if (!Number.isFinite(v)) return;
              runUpdate((prev) => ({
                ...prev,
                symmetry: {
                  ...prev.symmetry,
                  center: {
                    ...prev.symmetry.center,
                    x: clampFinite(v, SYM_CENTER_MIN, SYM_CENTER_MAX, 0.5),
                  },
                },
              }));
            }}
            className={INPUT_BASE}
          />
          <input
            type="number"
            data-testid="persp-ruler-sym-cy"
            aria-label="対称中心 Y座標"
            disabled={isLocked || s.locked}
            min={SYM_CENTER_MIN}
            max={SYM_CENTER_MAX}
            step={0.05}
            value={s.symmetry.center.y}
            onKeyDown={guardNumericInputKeyDown}
            onChange={(ev) => {
              const v = Number(ev.target.value);
              if (!Number.isFinite(v)) return;
              runUpdate((prev) => ({
                ...prev,
                symmetry: {
                  ...prev.symmetry,
                  center: {
                    ...prev.symmetry.center,
                    y: clampFinite(v, SYM_CENTER_MIN, SYM_CENTER_MAX, 0.5),
                  },
                },
              }));
            }}
            className={INPUT_BASE}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="persp-ruler-sym-mirror-toggle"
            disabled={isLocked || s.symmetry.mode === "line"}
            aria-pressed={s.symmetry.mirror}
            onClick={() =>
              runUpdate((prev) => ({
                ...prev,
                symmetry: { ...prev.symmetry, mirror: !prev.symmetry.mirror },
              }))
            }
            className={s.symmetry.mirror ? BTN_ACTIVE : BTN_BASE}
          >
            万華鏡鏡像 {s.symmetry.mirror ? "ON" : "OFF"}
          </button>
          <button
            type="button"
            data-testid="persp-ruler-sym-preview-toggle"
            disabled={isLocked}
            aria-pressed={s.symmetry.showSamplePreview}
            onClick={() =>
              runUpdate((prev) => ({
                ...prev,
                symmetry: {
                  ...prev.symmetry,
                  showSamplePreview: !prev.symmetry.showSamplePreview,
                },
              }))
            }
            className={s.symmetry.showSamplePreview ? BTN_ACTIVE : BTN_BASE}
          >
            軌道プレビュー
          </button>
        </div>
      </div>

      {/* Composition & Manga Frame Guides */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <span className="font-semibold text-[var(--text-primary)]">構図・漫画原稿枠ガイド</span>
        <div className="flex flex-wrap gap-1">
          {COMPOSITION_GUIDE_META.map((g) => {
            const active = s.guides.activeGuides.includes(g.id);
            return (
              <button
                key={g.id}
                type="button"
                data-testid={`persp-ruler-guide-${g.id}`}
                disabled={isLocked}
                aria-pressed={active}
                onClick={() => toggleGuide(g.id)}
                className={active ? BTN_ACTIVE : BTN_BASE}
              >
                {g.label}
              </button>
            );
          })}
        </div>

        {s.guides.activeGuides.includes("golden_spiral") && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <span className="text-[10px] text-[var(--text-muted)]">螺旋向き:</span>
            {SPIRAL_ORIENTATIONS.map((ori) => (
              <button
                key={ori.id}
                type="button"
                data-testid={`persp-ruler-spiral-${ori.id}`}
                disabled={isLocked}
                aria-pressed={s.guides.spiralOrientation === ori.id}
                onClick={() =>
                  runUpdate((prev) => ({
                    ...prev,
                    guides: { ...prev.guides, spiralOrientation: ori.id },
                  }))
                }
                className={s.guides.spiralOrientation === ori.id ? BTN_ACTIVE : BTN_BASE}
              >
                {ori.label}
              </button>
            ))}
          </div>
        )}

        {(s.guides.activeGuides.includes("manga_b4") ||
          s.guides.activeGuides.includes("manga_a4")) && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <span className="text-[10px] text-[var(--text-muted)]">綴じ側（ノド）:</span>
            {(
              [
                { id: "right", label: "右綴じ" },
                { id: "left", label: "左綴じ" },
              ] as const
            ).map((side) => (
              <button
                key={side.id}
                type="button"
                data-testid={`persp-ruler-binding-${side.id}`}
                disabled={isLocked}
                aria-pressed={s.guides.mangaBindingSide === side.id}
                onClick={() =>
                  runUpdate((prev) => ({
                    ...prev,
                    guides: { ...prev.guides, mangaBindingSide: side.id as MangaBindingSide },
                  }))
                }
                className={s.guides.mangaBindingSide === side.id ? BTN_ACTIVE : BTN_BASE}
              >
                {side.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Presets Section */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1">
          <span className="font-semibold text-[var(--text-primary)]">プリセット</span>
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
            カスタム {data.customPresets.length}/{MAX_CUSTOM_PRESETS}
          </span>
        </div>

        <div className="flex flex-wrap gap-1">
          {BUILTIN_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`persp-ruler-preset-btn-${preset.id}`}
              disabled={isLocked}
              title={preset.note}
              onClick={() => {
                const res = perspectiveRulerActions.applyPreset(projectId, preset.id, storage);
                if (!res.ok && res.error) {
                  setFeedback({ tone: "error", message: res.error, source: "preset" });
                } else {
                  setFeedback({
                    tone: "ok",
                    message: `「${preset.name}」を適用しました。`,
                    source: "preset",
                  });
                }
              }}
              className={BTN_BASE}
            >
              {preset.name}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-1 pt-0.5">
          <div className="flex items-center gap-1">
            <input
              type="text"
              data-testid="persp-ruler-preset-name-input"
              disabled={isLocked}
              aria-invalid={feedback?.source === "preset" && feedback.tone === "error"}
              placeholder="カスタム名（1〜48文字）"
              value={presetNameDraft}
              onChange={(ev) => setPresetNameDraft(ev.target.value)}
              onKeyDown={handlePresetNameKeyDown}
              className={INPUT_BASE}
            />
            <button
              type="button"
              data-testid="persp-ruler-preset-save-btn"
              disabled={isLocked}
              onKeyDown={guardActionKeyDown}
              onClick={handleSavePreset}
              className={`${BTN_BASE} shrink-0`}
            >
              <BookmarkPlus className="h-3 w-3" />
              <span>保存</span>
            </button>
          </div>
          <input
            type="text"
            data-testid="persp-ruler-preset-note-input"
            disabled={isLocked}
            placeholder="任意メモ（CSV・Markdown出力に反映）"
            value={presetNoteDraft}
            onChange={(ev) => setPresetNoteDraft(ev.target.value)}
            onKeyDown={handlePresetNameKeyDown}
            className={INPUT_BASE}
          />
        </div>

        {data.customPresets.length > 0 && (
          <div className="flex flex-col gap-1">
            {data.customPresets.map((preset) => (
              <div
                key={preset.id}
                data-testid={`persp-ruler-custom-preset-${preset.id}`}
                className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
              >
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => {
                    const res = perspectiveRulerActions.applyPreset(projectId, preset.id, storage);
                    if (!res.ok && res.error) {
                      setFeedback({ tone: "error", message: res.error, source: "preset" });
                    }
                  }}
                  className="min-w-0 flex-1 text-left text-[10px] text-[var(--text-primary)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                >
                  {preset.name}
                </button>
                <button
                  type="button"
                  data-testid={`persp-ruler-delete-preset-${preset.id}`}
                  disabled={isLocked}
                  aria-label={`プリセット「${preset.name}」を削除`}
                  onKeyDown={guardActionKeyDown}
                  onClick={() => {
                    const res = perspectiveRulerActions.deleteCustomPreset(
                      projectId,
                      preset.id,
                      storage,
                    );
                    if (!res.ok && res.error) {
                      setFeedback({ tone: "error", message: res.error, source: "preset" });
                    }
                  }}
                  className={BTN_BASE}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Share / Export / Import Drawer */}
      {shareOpen && (
        <div
          data-testid="persp-ruler-share-drawer"
          className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--text-primary)]">JSON共有・サマリー出力</span>
            <button
              type="button"
              data-testid="persp-ruler-share-close-btn"
              aria-label="共有欄を閉じる"
              onClick={() => setShareOpen(false)}
              className={BTN_BASE}
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              data-testid="persp-ruler-export-json-btn"
              disabled={isLocked}
              onClick={() =>
                triggerDownload(
                  exportSharePackJson(data),
                  "perspective-ruler-pack.json",
                  "application/json;charset=utf-8",
                )
              }
              className={BTN_BASE}
            >
              <FileJson className="h-3 w-3" />
              <span>JSON出力</span>
            </button>
            <button
              type="button"
              data-testid="persp-ruler-export-md-btn"
              disabled={isLocked}
              onClick={() =>
                triggerDownload(
                  exportSummaryMarkdown(data),
                  "perspective-ruler-summary.md",
                  "text/markdown;charset=utf-8",
                )
              }
              className={BTN_BASE}
            >
              <Download className="h-3 w-3" />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              data-testid="persp-ruler-export-csv-btn"
              disabled={isLocked}
              onClick={() =>
                triggerDownload(
                  exportSummaryCsv(data),
                  "perspective-ruler-summary.csv",
                  "text/csv;charset=utf-8",
                )
              }
              className={BTN_BASE}
            >
              <Download className="h-3 w-3" />
              <span>CSV</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <label className="text-[10px] text-[var(--text-muted)]" htmlFor="persp-ruler-dup-mode">
              重複時:
            </label>
            <select
              id="persp-ruler-dup-mode"
              data-testid="persp-ruler-dup-mode-select"
              disabled={isLocked}
              value={duplicateMode}
              onChange={(ev) => setDuplicateMode(ev.target.value as RulerPresetDuplicateMode)}
              className="flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)]"
            >
              <option value="rename">別名で追加</option>
              <option value="overwrite">上書き</option>
              <option value="skip">スキップ</option>
            </select>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportFile}
            />
            <button
              type="button"
              disabled={isLocked}
              onClick={() => fileInputRef.current?.click()}
              className={BTN_BASE}
            >
              <Upload className="h-3 w-3" />
              <span>読込</span>
            </button>
          </div>

          <textarea
            data-testid="persp-ruler-import-textarea"
            disabled={isLocked}
            aria-invalid={feedback?.source === "share" && feedback.tone === "error"}
            rows={3}
            placeholder="共有JSONを貼り付け（最大 1 MiB / 深さ16 / 汚染キー拒否）"
            value={importText}
            onChange={(ev) => setImportText(ev.target.value)}
            onKeyDown={(ev) => {
              if (isImeComposingKeyEvent(ev) || ev.repeat) return;
            }}
            className={`${INPUT_BASE} resize-y font-mono`}
          />

          <button
            type="button"
            data-testid="persp-ruler-import-apply-btn"
            disabled={isLocked || importText.trim().length === 0}
            onKeyDown={guardActionKeyDown}
            onClick={handleImportJson}
            className={BTN_ACTIVE}
          >
            取り込みを検証して適用
          </button>
        </div>
      )}
    </div>
  );
}
