import { ArrowLeftRight, Lock, Settings2, Unlock, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
  type DualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { inferAspectPresetFromCanvas } from "../../app/studioTypes";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { AudioSampleRateHz } from "./exportEstimator";

export type ProjectColorSpace = "srgb" | "rec709" | "display_p3";
export type ProjectResizePolicy = "contain" | "cover" | "expand_canvas";
export type ProjectSizePresetId = "uhd_4k" | "hd_1080p" | "shorts_reels_9_16" | "square_1_1";

export interface ProjectSettingsDraft {
  width: number;
  height: number;
  fps: number;
  colorSpace: ProjectColorSpace;
  audioSampleRateHz: AudioSampleRateHz;
  resizePolicy: ProjectResizePolicy;
}

export interface ProjectSizePresetSpec {
  id: ProjectSizePresetId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  aspectLabel: string;
}

export const PROJECT_SIZE_PRESETS: readonly ProjectSizePresetSpec[] = [
  {
    id: "uhd_4k",
    label: "4K UHD (3840×2160)",
    shortLabel: "4K UHD",
    width: 3840,
    height: 2160,
    aspectLabel: "16:9",
  },
  {
    id: "hd_1080p",
    label: "1080p 横 (1920×1080)",
    shortLabel: "1080p 横",
    width: 1920,
    height: 1080,
    aspectLabel: "16:9",
  },
  {
    id: "shorts_reels_9_16",
    label: "Shorts・Reels 縦 (1080×1920)",
    shortLabel: "Shorts・Reels 縦",
    width: 1080,
    height: 1920,
    aspectLabel: "9:16",
  },
  {
    id: "square_1_1",
    label: "正方形 (1080×1080)",
    shortLabel: "正方形",
    width: 1080,
    height: 1080,
    aspectLabel: "1:1",
  },
];

export const PROJECT_FPS_OPTIONS: readonly number[] = [24, 25, 30, 60, 120];

export const PROJECT_COLOR_SPACE_OPTIONS: readonly {
  id: ProjectColorSpace;
  label: string;
  description: string;
}[] = [
  { id: "srgb", label: "sRGB", description: "Web・静止画の標準色域" },
  { id: "rec709", label: "Rec.709", description: "YouTube・放送向けの HD/4K 標準動画色域" },
  { id: "display_p3", label: "Display P3", description: "広色域ディスプレイ・最新モバイル向け" },
];

export const PROJECT_RESIZE_POLICY_OPTIONS: readonly {
  id: ProjectResizePolicy;
  label: string;
  description: string;
}[] = [
  {
    id: "contain",
    label: "余白保持 (Contain)",
    description: "既存素材を切らずに全体が収まるよう配置",
  },
  {
    id: "cover",
    label: "画面いっぱい (Cover)",
    description: "新サイズ全面を埋めるよう中央基準で拡大配置",
  },
  {
    id: "expand_canvas",
    label: "キャンバス拡張",
    description: "既存素材のピクセル倍率を保ったまま余白を拡張・トリミング",
  },
];

const MIN_DIMENSION_PX = 16;
const MAX_DIMENSION_PX = 7680;

function clampDimension(value: number, min = MIN_DIMENSION_PX, max = MAX_DIMENSION_PX): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function greatestCommonDivisor(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const tmp = x % y;
    x = y;
    y = tmp;
  }
  return Math.max(1, x);
}

/**
 * Formats a concise human-readable aspect ratio label (e.g. 16:9, 9:16, 1:1).
 */
export function formatAspectRatioLabel(width: number, height: number): string {
  const safeW = Math.max(1, Math.round(width || 1));
  const safeH = Math.max(1, Math.round(height || 1));
  const gcd = greatestCommonDivisor(safeW, safeH);
  const rw = safeW / gcd;
  const rh = safeH / gcd;
  if (rw <= 32 && rh <= 32) {
    return `${rw}:${rh}`;
  }
  return `${(safeW / safeH).toFixed(2)}:1`;
}

/**
 * Recomputes width/height when one axis changes while aspect ratio lock is enabled.
 */
export function computeAspectLockedDimensions(params: {
  changedAxis: "width" | "height";
  nextValue: number;
  aspectRatio: number;
  min?: number;
  max?: number;
}): { width: number; height: number } {
  const min = params.min ?? MIN_DIMENSION_PX;
  const max = params.max ?? MAX_DIMENSION_PX;
  const safeRatio =
    Number.isFinite(params.aspectRatio) && params.aspectRatio > 0 ? params.aspectRatio : 16 / 9;

  if (params.changedAxis === "width") {
    const width = clampDimension(params.nextValue, min, max);
    const height = clampDimension(width / safeRatio, min, max);
    return { width, height };
  }
  const height = clampDimension(params.nextValue, min, max);
  const width = clampDimension(height * safeRatio, min, max);
  return { width, height };
}

/**
 * Swaps width and height for instant landscape <-> portrait conversion.
 */
export function swapProjectDimensions(
  width: number,
  height: number,
): { width: number; height: number } {
  return {
    width: clampDimension(height),
    height: clampDimension(width),
  };
}

/**
 * Applies a quick size preset onto a project settings draft without losing non-dimension fields.
 */
export function applyProjectSizePreset(
  draft: ProjectSettingsDraft,
  presetId: ProjectSizePresetId,
): ProjectSettingsDraft {
  const preset =
    PROJECT_SIZE_PRESETS.find((item) => item.id === presetId) ?? PROJECT_SIZE_PRESETS[1];
  return {
    ...draft,
    width: preset.width,
    height: preset.height,
  };
}

export function buildInitialProjectSettings(
  studio?: StudioStateController,
  overrides?: Partial<ProjectSettingsDraft>,
): ProjectSettingsDraft {
  return {
    width: clampDimension(overrides?.width ?? studio?.project?.canvas.width ?? 1920),
    height: clampDimension(overrides?.height ?? studio?.project?.canvas.height ?? 1080),
    fps: overrides?.fps ?? studio?.timeline?.fps ?? studio?.project?.canvas.fps ?? 30,
    colorSpace: overrides?.colorSpace ?? "rec709",
    audioSampleRateHz: overrides?.audioSampleRateHz ?? 48000,
    resizePolicy: overrides?.resizePolicy ?? "contain",
  };
}

export interface ProjectSettingsModalProps {
  open: boolean;
  studio?: StudioStateController;
  initialSettings?: Partial<ProjectSettingsDraft>;
  onClose: () => void;
  onApply?: (next: ProjectSettingsDraft) => void | Promise<void>;
}

export function ProjectSettingsModal({
  open,
  studio,
  initialSettings,
  onClose,
  onApply,
}: ProjectSettingsModalProps) {
  const resolvedWidth = clampDimension(
    initialSettings?.width ?? studio?.project?.canvas.width ?? 1920,
  );
  const resolvedHeight = clampDimension(
    initialSettings?.height ?? studio?.project?.canvas.height ?? 1080,
  );
  const resolvedFps =
    initialSettings?.fps ?? studio?.timeline?.fps ?? studio?.project?.canvas.fps ?? 30;
  const resolvedColorSpace: ProjectColorSpace = initialSettings?.colorSpace ?? "rec709";
  const resolvedSampleRate: AudioSampleRateHz = initialSettings?.audioSampleRateHz ?? 48000;
  const resolvedResizePolicy: ProjectResizePolicy = initialSettings?.resizePolicy ?? "contain";

  const [draft, setDraft] = useState<ProjectSettingsDraft>(() => ({
    width: resolvedWidth,
    height: resolvedHeight,
    fps: resolvedFps,
    colorSpace: resolvedColorSpace,
    audioSampleRateHz: resolvedSampleRate,
    resizePolicy: resolvedResizePolicy,
  }));
  const [aspectLocked, setAspectLocked] = useState<boolean>(true);
  const [lockedRatio, setLockedRatio] = useState<number>(
    () => resolvedWidth / Math.max(1, resolvedHeight),
  );
  const [busy, setBusy] = useState(false);
  const backdropMouseDownRef = useRef(false);
  const modalRef = useRef<HTMLDivElement>(null);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const dualBackdropGuardRef = useRef<DualBackdropCloseGuard | null>(null);
  if (!dualBackdropGuardRef.current) {
    dualBackdropGuardRef.current = createDualBackdropCloseGuard({
      isBusy: () => busyRef.current,
      onClose: () => onCloseRef.current(),
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    });
  }

  useEffect(() => {
    if (!open) {
      backdropMouseDownRef.current = false;
      dualBackdropGuardRef.current?.reset();
    }
    return () => {
      backdropMouseDownRef.current = false;
      dualBackdropGuardRef.current?.reset();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current) return;
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setDraft({
      width: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps,
      colorSpace: resolvedColorSpace,
      audioSampleRateHz: resolvedSampleRate,
      resizePolicy: resolvedResizePolicy,
    });
    setLockedRatio(resolvedWidth / Math.max(1, resolvedHeight));
  }, [
    open,
    resolvedColorSpace,
    resolvedFps,
    resolvedHeight,
    resolvedResizePolicy,
    resolvedSampleRate,
    resolvedWidth,
  ]);

  const activePresetId = useMemo(
    () =>
      PROJECT_SIZE_PRESETS.find((p) => p.width === draft.width && p.height === draft.height)?.id ??
      null,
    [draft.height, draft.width],
  );

  const aspectLabel = useMemo(
    () => formatAspectRatioLabel(draft.width, draft.height),
    [draft.height, draft.width],
  );

  if (!open) {
    return null;
  }

  const handleDimensionChange = (axis: "width" | "height", rawValue: number) => {
    if (!Number.isFinite(rawValue) || rawValue <= 0) return;
    if (aspectLocked) {
      const nextDims = computeAspectLockedDimensions({
        changedAxis: axis,
        nextValue: rawValue,
        aspectRatio: lockedRatio,
      });
      setDraft((prev) => ({ ...prev, ...nextDims }));
      return;
    }
    const clamped = clampDimension(rawValue);
    setDraft((prev) => {
      const updated = axis === "width" ? { ...prev, width: clamped } : { ...prev, height: clamped };
      setLockedRatio(updated.width / Math.max(1, updated.height));
      return updated;
    });
  };

  const handleSwapDimensions = () => {
    const swapped = swapProjectDimensions(draft.width, draft.height);
    setDraft((prev) => ({ ...prev, ...swapped }));
    setLockedRatio(swapped.width / Math.max(1, swapped.height));
  };

  const handleToggleAspectLock = () => {
    setAspectLocked((prev) => {
      const next = !prev;
      if (next) {
        setLockedRatio(draft.width / Math.max(1, draft.height));
      }
      return next;
    });
  };

  const handleSelectPreset = (presetId: ProjectSizePresetId) => {
    const next = applyProjectSizePreset(draft, presetId);
    setDraft(next);
    setLockedRatio(next.width / Math.max(1, next.height));
  };

  const handleApply = async () => {
    setBusy(true);
    try {
      const normalized: ProjectSettingsDraft = {
        ...draft,
        width: clampDimension(draft.width),
        height: clampDimension(draft.height),
        fps: Math.max(1, Math.min(240, Math.round(draft.fps || 30))),
      };
      if (onApply) {
        await onApply(normalized);
      } else if (studio?.updateProjectSettings) {
        await studio.updateProjectSettings({
          width: normalized.width,
          height: normalized.height,
          fps: normalized.fps,
        });
      }
      if (studio) {
        studio.setMonitorAspectId(inferAspectPresetFromCanvas(normalized.width, normalized.height));
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const previewScale = Math.min(64 / Math.max(1, draft.width), 48 / Math.max(1, draft.height));
  const previewW = Math.max(16, Math.round(draft.width * previewScale));
  const previewH = Math.max(16, Math.round(draft.height * previewScale));

  return (
    <div
      ref={modalRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="プロジェクト設定"
      data-testid="project-settings-modal"
      onPointerDown={(event) => {
        dualBackdropGuardRef.current?.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        dualBackdropGuardRef.current?.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        dualBackdropGuardRef.current?.pointerCancel(event.pointerId);
      }}
      onMouseDown={(event) => {
        backdropMouseDownRef.current =
          event.button === 0 && event.target === event.currentTarget && !busy;
        dualBackdropGuardRef.current?.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget &&
          !busy
        ) {
          dualBackdropGuardRef.current?.mouseUp({
            button: event.button,
            isBackdropTarget: event.target === event.currentTarget,
          });
        } else {
          dualBackdropGuardRef.current?.reset();
        }
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-[520px] flex-col rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-default)] px-3.5 py-2.5">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Settings2 className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.6} />
            <span>プロジェクト設定</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-secondary)]">
              制作途中でも変更可
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-label="閉じる"
            className="flex h-6 w-6 items-center justify-center rounded-[3px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-3 overflow-y-auto p-3.5">
          {/* Quick resolution presets */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                クイック解像度プリセット
              </span>
              <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                現在 {draft.width} × {draft.height} px ({aspectLabel})
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {PROJECT_SIZE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-project-preset={preset.id}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`flex flex-col items-start rounded-[3px] border px-2 py-1.5 text-left transition-colors ${
                    activePresetId === preset.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="text-[11px] font-medium leading-tight">{preset.shortLabel}</span>
                  <span
                    className={`tabular-nums text-[10px] ${
                      activePresetId === preset.id
                        ? "text-[var(--text-secondary)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {preset.width}×{preset.height}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Custom dimensions + aspect ratio lock + swap */}
          <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
            <div className="flex items-center gap-3">
              <div className="flex h-[56px] w-[72px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                <div
                  data-testid="project-aspect-preview"
                  style={{ width: `${previewW}px`, height: `${previewH}px` }}
                  className="flex items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-medium text-[var(--text-primary)] tabular-nums"
                >
                  {aspectLabel}
                </div>
              </div>

              <div className="grid flex-1 grid-cols-[1fr_auto_1fr] items-end gap-1.5">
                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-secondary)]">幅 (px)</span>
                  <input
                    type="number"
                    aria-label="プロジェクト幅"
                    min={MIN_DIMENSION_PX}
                    max={MAX_DIMENSION_PX}
                    value={draft.width}
                    onKeyDown={(e) => {
                      if (isImeComposingStudioKey(e)) return;
                    }}
                    onChange={(e) => handleDimensionChange("width", Number(e.target.value))}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>

                <button
                  type="button"
                  data-testid="project-swap-dimensions"
                  aria-label="縦横を入れ替え"
                  title="縦横サイズを入れ替え"
                  onClick={handleSwapDimensions}
                  className="mb-0.5 flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                </button>

                <label className="block space-y-1">
                  <span className="text-[10px] text-[var(--text-secondary)]">高さ (px)</span>
                  <input
                    type="number"
                    aria-label="プロジェクト高さ"
                    min={MIN_DIMENSION_PX}
                    max={MAX_DIMENSION_PX}
                    value={draft.height}
                    onKeyDown={(e) => {
                      if (isImeComposingStudioKey(e)) return;
                    }}
                    onChange={(e) => handleDimensionChange("height", Number(e.target.value))}
                    className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
              </div>
            </div>

            <div className="mt-2 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2">
              <button
                type="button"
                data-testid="project-aspect-lock"
                aria-pressed={aspectLocked}
                onClick={handleToggleAspectLock}
                className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2 py-1 text-[10px] font-medium ${
                  aspectLocked
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {aspectLocked ? (
                  <Lock className="h-3 w-3 text-[var(--accent-focus)]" />
                ) : (
                  <Unlock className="h-3 w-3" />
                )}
                <span>縦横比ロック: {aspectLocked ? "オン" : "オフ"}</span>
              </button>
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                {draft.width > draft.height
                  ? "横型 (Landscape)"
                  : draft.height > draft.width
                    ? "縦型 (Portrait)"
                    : "正方形 (Square)"}
              </span>
            </div>
          </div>

          {/* FPS, Color Space, Audio Sample Rate */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">フレームレート (FPS)</span>
              <select
                aria-label="プロジェクトフレームレート"
                value={draft.fps}
                onChange={(e) => setDraft((prev) => ({ ...prev, fps: Number(e.target.value) }))}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              >
                {PROJECT_FPS_OPTIONS.map((fpsValue) => (
                  <option key={fpsValue} value={fpsValue}>
                    {fpsValue} fps
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">カラースペース</span>
              <select
                aria-label="カラースペース"
                value={draft.colorSpace}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    colorSpace: e.target.value as ProjectColorSpace,
                  }))
                }
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              >
                {PROJECT_COLOR_SPACE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">音声サンプルレート</span>
              <select
                aria-label="音声サンプルレート"
                value={draft.audioSampleRateHz}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    audioSampleRateHz: Number(e.target.value) as AudioSampleRateHz,
                  }))
                }
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              >
                <option value={44100}>44.1 kHz (CD / 音楽)</option>
                <option value={48000}>48 kHz (映像標準)</option>
              </select>
            </label>
          </div>

          {/* Resize placement policy */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              リサイズ時の素材配置方針
            </span>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              {PROJECT_RESIZE_POLICY_OPTIONS.map((policy) => (
                <button
                  key={policy.id}
                  type="button"
                  data-resize-policy={policy.id}
                  aria-pressed={draft.resizePolicy === policy.id}
                  onClick={() => setDraft((prev) => ({ ...prev, resizePolicy: policy.id }))}
                  className={`flex flex-col items-start rounded-[3px] border px-2.5 py-2 text-left transition-colors ${
                    draft.resizePolicy === policy.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="text-[11px] font-medium">{policy.label}</span>
                  <span
                    className={`mt-0.5 text-[10px] leading-snug ${
                      draft.resizePolicy === policy.id
                        ? "text-[var(--text-secondary)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {policy.description}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-default)] px-3.5 py-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleApply()}
            className="rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {busy ? "適用中..." : "設定を適用"}
          </button>
        </div>
      </div>
    </div>
  );
}
