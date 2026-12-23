import {
  ArrowLeftRight,
  Copy,
  Download,
  Lock,
  Redo2,
  Search,
  Settings2,
  Share2,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
  type DualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { inferAspectPresetFromCanvas } from "../../app/studioTypes";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { AudioSampleRateHz } from "./exportEstimator";
import {
  type CustomProjectPreset,
  countProjectSettingsDiff,
  createProjectSettingsHistory,
  deleteCustomProjectPreset,
  exportProjectSettingsCsv,
  exportProjectSettingsJson,
  exportProjectSettingsMarkdown,
  filterAndSortProjectPresets,
  importProjectSettingsJson,
  loadProjectPresetsFromStorage,
  PROJECT_SETTINGS_HISTORY_LIMIT,
  type ProjectSettingsAbSlot,
  type ProjectSettingsDupPolicy,
  type ProjectSettingsHistoryState,
  pushProjectSettingsHistory,
  redoProjectSettingsHistory,
  saveCustomProjectPreset,
  saveProjectPresetsToStorage,
  toggleCustomProjectPresetFavorite,
  undoProjectSettingsHistory,
} from "./projectSettingsPresetStore";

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

  const appliedSettings = useMemo<ProjectSettingsDraft>(
    () => ({
      width: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps,
      colorSpace: resolvedColorSpace,
      audioSampleRateHz: resolvedSampleRate,
      resizePolicy: resolvedResizePolicy,
    }),
    [
      resolvedColorSpace,
      resolvedFps,
      resolvedHeight,
      resolvedResizePolicy,
      resolvedSampleRate,
      resolvedWidth,
    ],
  );
  const [historyState, setHistoryState] = useState<ProjectSettingsHistoryState>(() =>
    createProjectSettingsHistory(appliedSettings),
  );
  const applyingHistoryRef = useRef(false);
  const [abSlot, setAbSlot] = useState<ProjectSettingsAbSlot>("a");
  const [slotA, setSlotA] = useState<ProjectSettingsDraft | null>(null);
  const [slotB, setSlotB] = useState<ProjectSettingsDraft | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [presets, setPresets] = useState<readonly CustomProjectPreset[]>(
    () => loadProjectPresetsFromStorage().presets,
  );
  const [presetName, setPresetName] = useState("");
  const [presetMemo, setPresetMemo] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [presetFavOnly, setPresetFavOnly] = useState(false);
  const [shareText, setShareText] = useState("");
  const [dupPolicy, setDupPolicy] = useState<ProjectSettingsDupPolicy>("skip");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(() =>
    loadProjectPresetsFromStorage().recovered
      ? { tone: "warn", text: "保存データが壊れていたため独自規格一覧を初期状態へ復旧しました。" }
      : null,
  );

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
    setDraft(appliedSettings);
    setLockedRatio(appliedSettings.width / Math.max(1, appliedSettings.height));
    setHistoryState(createProjectSettingsHistory(appliedSettings));
    setAbSlot("a");
    setSlotA(null);
    setSlotB(null);
  }, [appliedSettings, open]);

  useEffect(() => {
    if (!open) return;
    if (applyingHistoryRef.current) {
      applyingHistoryRef.current = false;
      return;
    }
    setHistoryState((prev) =>
      pushProjectSettingsHistory(prev, draft, PROJECT_SETTINGS_HISTORY_LIMIT),
    );
  }, [draft, open]);

  const appliedDiffCount = useMemo(
    () => countProjectSettingsDiff(appliedSettings, draft),
    [appliedSettings, draft],
  );
  const abDiffCount = useMemo(() => {
    if (!slotA || !slotB) return null;
    return countProjectSettingsDiff(abSlot === "a" ? draft : slotA, abSlot === "b" ? draft : slotB);
  }, [abSlot, draft, slotA, slotB]);
  const filteredPresets = useMemo(
    () =>
      filterAndSortProjectPresets(presets, { query: presetSearch, favoriteOnly: presetFavOnly }),
    [presetFavOnly, presetSearch, presets],
  );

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
      <div className="flex max-h-[90vh] w-full max-w-[600px] flex-col rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl">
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
        <div data-testid="project-settings-body" className="space-y-3 overflow-y-auto p-3.5">
          {/* Compact 1-row Ops Toolbar: Undo/Redo + A/B Compare + Applied Diff + Share Drawer Toggle */}
          <div
            data-testid="project-settings-ops-toolbar"
            className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5"
          >
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="project-settings-undo-btn"
                disabled={historyState.past.length === 0 || busy}
                onClick={() => {
                  const res = undoProjectSettingsHistory(historyState);
                  if (!res) return;
                  applyingHistoryRef.current = true;
                  setHistoryState(res.history);
                  setDraft(res.value);
                  setLockedRatio(res.value.width / Math.max(1, res.value.height));
                }}
                className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="project-settings-redo-btn"
                disabled={historyState.future.length === 0 || busy}
                onClick={() => {
                  const res = redoProjectSettingsHistory(historyState);
                  if (!res) return;
                  applyingHistoryRef.current = true;
                  setHistoryState(res.history);
                  setDraft(res.value);
                  setLockedRatio(res.value.width / Math.max(1, res.value.height));
                }}
                className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>進む</span>
              </button>
              <button
                type="button"
                data-testid="project-settings-ab-a"
                aria-pressed={abSlot === "a"}
                onClick={() => {
                  if (abSlot === "a") {
                    setSlotA({ ...draft });
                    setFeedback({ tone: "ok", text: "現在の設定を案Aへ記録しました。" });
                    return;
                  }
                  setSlotB({ ...draft });
                  setAbSlot("a");
                  if (slotA) {
                    applyingHistoryRef.current = true;
                    setDraft({ ...slotA });
                  }
                }}
                className={`h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  abSlot === "a"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                案A
              </button>
              <button
                type="button"
                data-testid="project-settings-ab-b"
                aria-pressed={abSlot === "b"}
                onClick={() => {
                  if (abSlot === "b") {
                    setSlotB({ ...draft });
                    setFeedback({ tone: "ok", text: "現在の設定を案Bへ記録しました。" });
                    return;
                  }
                  setSlotA({ ...draft });
                  if (!slotB) {
                    setSlotB({ ...draft });
                    setAbSlot("b");
                    setFeedback({
                      tone: "ok",
                      text: "案A・案Bを記録しました。条件を変更して比較できます。",
                    });
                    return;
                  }
                  setAbSlot("b");
                  applyingHistoryRef.current = true;
                  setDraft({ ...slotB });
                }}
                className={`h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                  abSlot === "b"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {slotB ? "案B" : "案B作成"}
              </button>
              <span
                data-testid="project-settings-diff-badge"
                className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                  appliedDiffCount > 0
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                }`}
              >
                {appliedDiffCount > 0 ? `差分 ${appliedDiffCount}` : "未変更"}
                {abDiffCount !== null ? `・案差 ${abDiffCount}` : ""}
              </span>
            </div>
            <button
              type="button"
              data-testid="project-settings-drawer-toggle"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((prev) => !prev)}
              className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                drawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              <span>独自規格・共有</span>
            </button>
          </div>

          {feedback && (
            <output
              data-testid="project-settings-feedback"
              className={`block rounded-[3px] border px-2.5 py-1.5 text-[10px] ${
                feedback.tone === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {feedback.text}
            </output>
          )}

          {drawerOpen && (
            <section
              data-testid="project-settings-drawer"
              className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  data-testid="project-preset-name-input"
                  aria-label="独自規格名"
                  placeholder="プリセット名"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  className="h-[24px] min-w-[120px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <input
                  type="text"
                  data-testid="project-preset-memo-input"
                  aria-label="独自規格メモ"
                  placeholder="用途メモ（任意）"
                  value={presetMemo}
                  onChange={(e) => setPresetMemo(e.target.value)}
                  className="h-[24px] min-w-[140px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="project-preset-save-btn"
                  onClick={() => {
                    const res = saveCustomProjectPreset(presets, {
                      name: presetName,
                      memo: presetMemo,
                      settings: draft,
                    });
                    setFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
                    if (!res.ok) return;
                    setPresets(res.nextPresets);
                    saveProjectPresetsToStorage(res.nextPresets);
                    setPresetName("");
                    setPresetMemo("");
                  }}
                  className="h-[24px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  保存
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="relative min-w-[150px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    data-testid="project-preset-search-input"
                    aria-label="独自規格検索"
                    placeholder="名前・メモで検索"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    className="h-[22px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  data-testid="project-preset-fav-filter-btn"
                  aria-pressed={presetFavOnly}
                  onClick={() => setPresetFavOnly((prev) => !prev)}
                  className={`inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                    presetFavOnly
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Star className="h-2.5 w-2.5 shrink-0" />
                  <span>のみ</span>
                </button>
                <span
                  data-testid="project-preset-count"
                  className="shrink-0 whitespace-nowrap font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
                >
                  表示 {filteredPresets.length} / {presets.length} 件
                </span>
                {(presetSearch.length > 0 || presetFavOnly) && (
                  <button
                    type="button"
                    data-testid="project-preset-filter-clear-btn"
                    onClick={() => {
                      setPresetSearch("");
                      setPresetFavOnly(false);
                    }}
                    className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    解除
                  </button>
                )}
              </div>

              {filteredPresets.length === 0 ? (
                <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-center text-[10px] text-[var(--text-muted)]">
                  {presets.length === 0
                    ? "保存済みの独自規格はまだありません。"
                    : "条件に一致する規格はありません。"}
                </div>
              ) : (
                <ul className="m-0 grid max-h-[110px] list-none grid-cols-1 gap-1 overflow-y-auto p-0 sm:grid-cols-2">
                  {filteredPresets.map((p) => (
                    <li
                      key={p.id}
                      data-testid="project-preset-row"
                      className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1"
                    >
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          aria-label={p.favorite ? "お気に入り解除" : "お気に入り登録"}
                          aria-pressed={p.favorite}
                          onClick={() => {
                            const next = toggleCustomProjectPresetFavorite(presets, p.id);
                            setPresets(next);
                            saveProjectPresetsToStorage(next);
                          }}
                          className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border ${
                            p.favorite
                              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
                          }`}
                        >
                          <Star className="h-2.5 w-2.5" />
                        </button>
                        <div className="min-w-0">
                          <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                            {p.name}
                          </div>
                          <div className="truncate text-[10px] text-[var(--text-muted)]">
                            {p.settings.width}×{p.settings.height}・{p.settings.fps}fps
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setDraft({ ...p.settings });
                            setLockedRatio(p.settings.width / Math.max(1, p.settings.height));
                            setFeedback({
                              tone: "ok",
                              text: `独自規格「${p.name}」を適用しました。`,
                            });
                          }}
                          className="h-[18px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                        >
                          適用
                        </button>
                        <button
                          type="button"
                          aria-label={`${p.name}を削除`}
                          onClick={() => {
                            const next = deleteCustomProjectPreset(presets, p.id);
                            setPresets(next);
                            saveProjectPresetsToStorage(next);
                            setFeedback({
                              tone: "ok",
                              text: `独自規格「${p.name}」を削除しました。`,
                            });
                          }}
                          className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="project-export-md-btn"
                    onClick={() => {
                      setShareText(exportProjectSettingsMarkdown(draft, presets));
                      setFeedback({
                        tone: "ok",
                        text: "制作仕様書（Markdown・内部識別子と絶対パスなし）を書き出しました。",
                      });
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>MD書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="project-export-csv-btn"
                    onClick={() => {
                      setShareText(exportProjectSettingsCsv(draft, presets));
                      setFeedback({
                        tone: "ok",
                        text: "規格一覧表（CSV・UTF-8 BOM および数式対策付き）を書き出しました。",
                      });
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>CSV書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="project-export-json-btn"
                    onClick={() => {
                      const res = exportProjectSettingsJson(draft, presets);
                      setFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
                      if (res.ok) setShareText(res.json);
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>JSON書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="project-import-json-btn"
                    onClick={() => {
                      const res = importProjectSettingsJson(presets, shareText, dupPolicy);
                      setFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
                      if (!res.ok) return;
                      setPresets(res.nextPresets);
                      saveProjectPresetsToStorage(res.nextPresets);
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5 shrink-0" />
                    <span>JSON読込</span>
                  </button>
                  <button
                    type="button"
                    data-testid="project-copy-share-btn"
                    disabled={!shareText}
                    onClick={() => {
                      void navigator.clipboard?.writeText(shareText);
                      setFeedback({
                        tone: "ok",
                        text: "プレビュー内容をクリップボードへコピーしました。",
                      });
                    }}
                    className="inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Copy className="h-2.5 w-2.5 shrink-0" />
                    <span>コピー</span>
                  </button>
                </div>
                <div className="flex items-center gap-1 text-[10px]">
                  <span className="shrink-0 text-[var(--text-muted)]">重複時:</span>
                  {(
                    [
                      { key: "skip", label: "スキップ" },
                      { key: "overwrite", label: "上書き" },
                      { key: "rename", label: "別名保存" },
                    ] as const
                  ).map((item) => {
                    const active = dupPolicy === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-testid={`project-dup-${item.key}`}
                        aria-pressed={active}
                        onClick={() => setDupPolicy(item.key)}
                        className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <textarea
                data-testid="project-share-textarea"
                aria-label="作品規格共有テキスト"
                rows={3}
                value={shareText}
                onChange={(e) => setShareText(e.target.value)}
                placeholder="書き出した仕様書・共有パック、または受け取ったJSONをここへ貼り付け"
                className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </section>
          )}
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
