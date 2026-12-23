import {
  AudioWaveform,
  BookOpen,
  Box,
  ChevronDown,
  CircleHelp,
  Clapperboard,
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  History,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Library,
  Redo2,
  Save,
  Settings2,
  SlidersHorizontal,
  Table2,
  Undo2,
} from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useRef, useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { isTauriRuntime } from "../../app/studioClient";
import { PROJECT_ASPECT_PRESETS, type ProjectAspectPreset } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import {
  shouldToggleMaximizeOnHeaderDoubleClick,
  type WindowChromeController,
  WindowControlButtons,
} from "../../app/WindowChrome";
import {
  formatTopBarSeriesSummary,
  getDeliverableBadgeClass,
} from "../project/seriesProductionModel";
import { recoveryStoreActions, runWithUnsavedGuard } from "../recovery/recoveryStore";
import { XdtsTimesheetStudioModal } from "../timesheet/XdtsTimesheetStudioModal";
import type { AudioSampleRateHz } from "./exportEstimator";
import type { ProjectColorSpace } from "./ProjectSettingsModal";
import { ShitateyaMark } from "./ShitateyaMark";

export type ProStudioMode = "photo" | "timeline" | "audio" | "scene3d" | "storyboard" | "bible";

export interface TopBarProjectSettingsSummary {
  width: number;
  height: number;
  fps: number;
  colorSpace?: ProjectColorSpace;
  audioSampleRateHz?: AudioSampleRateHz;
}

export function formatProjectResolutionBadge(params: {
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  compact?: boolean;
}): string {
  const width =
    typeof params.width === "number" && Number.isFinite(params.width) && params.width > 0
      ? Math.round(params.width)
      : 1920;
  const height =
    typeof params.height === "number" && Number.isFinite(params.height) && params.height > 0
      ? Math.round(params.height)
      : 1080;
  const fps =
    typeof params.fps === "number" && Number.isFinite(params.fps) && params.fps > 0
      ? Math.round(params.fps)
      : 30;
  return params.compact ? `${width}×${height}` : `${width}×${height} · ${fps}fps`;
}

export interface ProjectDisplayTitle {
  label: string;
  tooltip: string;
  isDirty: boolean;
}

export function formatProjectDisplayTitle(params: {
  projectName?: string | null;
  projectFilePath?: string | null;
  isDirty?: boolean;
}): ProjectDisplayTitle {
  const filePath = params.projectFilePath?.trim() || null;
  const fileName = filePath ? (filePath.split(/[\\/]/).pop() ?? filePath) : null;
  const baseLabel = fileName || params.projectName?.trim() || "Shitateya";
  const isDirty = Boolean(params.isDirty);
  const tooltipBase = filePath ?? baseLabel;
  return {
    label: baseLabel,
    tooltip: isDirty ? `${tooltipBase} (未保存)` : tooltipBase,
    isDirty,
  };
}

export function handleHeaderDoubleClick(params: {
  target: EventTarget | null;
  windowChrome?: WindowChromeController;
  tauriRuntime?: boolean;
}): boolean {
  if (!params.windowChrome) return false;
  // In Tauri runtime, drag.js natively invokes internal_toggle_maximize on data-tauri-drag-region="deep".
  if (params.tauriRuntime ?? isTauriRuntime()) return false;
  if (!shouldToggleMaximizeOnHeaderDoubleClick(params.target)) return false;
  params.windowChrome.toggleMaximizeWindow();
  return true;
}

function resolveStudioDirtyFlag(studio: StudioStateController, explicitDirty?: boolean): boolean {
  if (typeof explicitDirty === "boolean") return explicitDirty;
  const candidate = studio as StudioStateController & { isDirty?: unknown };
  return typeof candidate.isDirty === "boolean" ? candidate.isDirty : false;
}

export interface TopBarProps {
  studio: StudioStateController;
  windowChrome?: WindowChromeController;
  projectFilePath?: string | null;
  isDirty?: boolean;
  activeStudioMode?: ProStudioMode;
  onSelectStudioMode?: (mode: ProStudioMode) => void;
  historyPanelOpen?: boolean;
  onToggleHistoryPanel?: () => void;
  historyStepCount?: number;
  historyCanUndo?: boolean;
  historyCanRedo?: boolean;
  onHistoryUndo?: () => void;
  onHistoryRedo?: () => void;
  projectSettings?: TopBarProjectSettingsSummary | null;
  onOpenProjectSettings?: () => void;
  assetLibraryOpen?: boolean;
  onOpenAssetLibrary?: () => void;
}

export function formatSyncSourceLabel(source: string): string {
  const normalized = source.trim().toLowerCase();
  if (!normalized) return "外部アシスタント";
  if (normalized.includes("mcp") || normalized.includes("cli") || normalized.includes("agent")) {
    return "外部アシスタント連携";
  }
  if (normalized === "scene-presets") return "構図プリセット";
  return source.replace(/\b(?:MCP|CLI)\b/gi, "外部連携");
}

export function TopBar({
  studio,
  windowChrome,
  projectFilePath,
  isDirty,
  activeStudioMode,
  onSelectStudioMode,
  historyPanelOpen = false,
  onToggleHistoryPanel,
  historyStepCount = 0,
  historyCanUndo = false,
  historyCanRedo = false,
  onHistoryUndo,
  onHistoryRedo,
  projectSettings = null,
  onOpenProjectSettings,
  assetLibraryOpen = false,
  onOpenAssetLibrary,
}: TopBarProps) {
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [timesheetOpen, setTimesheetOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<{
    left?: number;
    right?: number;
    top: number;
  } | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  const fileTriggerRef = useRef<HTMLButtonElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const newTriggerRef = useRef<HTMLButtonElement>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const syncTriggerRef = useRef<HTMLButtonElement>(null);
  const syncMenuRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const psdInputRef = useRef<HTMLInputElement>(null);

  const closeAllMenus = useCallback(() => {
    setNewMenuOpen(false);
    setFileMenuOpen(false);
    setSyncMenuOpen(false);
    setMenuAnchor(null);
  }, []);

  const computeFixedMenuAnchor = useCallback(
    (trigger: HTMLElement | null, menuWidth: number, alignRight = false) => {
      if (!trigger || typeof window === "undefined") {
        return alignRight ? { right: 8, top: 42 } : { left: 8, top: 42 };
      }
      const rect = trigger.getBoundingClientRect();
      const top = Math.round(rect.bottom + 4);
      if (alignRight) {
        const right = Math.max(8, Math.round(window.innerWidth - rect.right));
        return { right, top };
      }
      const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
      return {
        left: Math.max(8, Math.min(maxLeft, Math.round(rect.left))),
        top,
      };
    },
    [],
  );

  const anyMenuOpen = fileMenuOpen || newMenuOpen || syncMenuOpen;

  const isCompact = studio.density === "compact";
  const isLaptop = studio.density === "laptop";

  // Close open menus when crossing compact/desktop layout boundary so unmounted triggers never trap Escape
  const prevIsCompactRef = useRef(isCompact);
  useEffect(() => {
    if (prevIsCompactRef.current !== isCompact) {
      prevIsCompactRef.current = isCompact;
      closeAllMenus();
    }
  }, [isCompact, closeAllMenus]);

  useEffect(() => {
    if (!anyMenuOpen || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || isImeComposingStudioKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      closeAllMenus();
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      const insideAny = [
        fileTriggerRef.current,
        fileMenuRef.current,
        newTriggerRef.current,
        newMenuRef.current,
        syncTriggerRef.current,
        syncMenuRef.current,
      ].some((el) => el?.contains(target));
      if (!insideAny) {
        closeAllMenus();
      }
    };
    const handleViewportChange = (event: Event) => {
      // Ignore scrolling inside the open dropdown itself (e.g., sync event list)
      const target = event.target;
      if (
        event.type === "scroll" &&
        target instanceof Node &&
        [fileMenuRef.current, newMenuRef.current, syncMenuRef.current].some((el) =>
          el?.contains(target),
        )
      ) {
        return;
      }
      closeAllMenus();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [anyMenuOpen, closeAllMenus]);

  const resolvedDirty = resolveStudioDirtyFlag(studio, isDirty);

  const handleCreatePreset = (preset: ProjectAspectPreset) => {
    setNewMenuOpen(false);
    setFileMenuOpen(false);
    runWithUnsavedGuard({
      isDirty: resolvedDirty,
      kind: "new_project",
      projectName: studio.project?.name,
      onSave: () => studio.saveCurrentProject(),
      onProceed: () => studio.createNewProject(preset),
    });
  };

  const handleOpenProject = () => {
    setFileMenuOpen(false);
    setNewMenuOpen(false);
    runWithUnsavedGuard({
      isDirty: resolvedDirty,
      kind: "open_project",
      projectName: studio.project?.name,
      onSave: () => studio.saveCurrentProject(),
      onProceed: () => studio.openExistingProject(),
    });
  };

  const handleTriggerAddImage = () => {
    setFileMenuOpen(false);
    if (studio.clientMode === "tauri") {
      void studio.addImageViaDialog();
    } else {
      imageInputRef.current?.click();
    }
  };

  const handleTriggerImportPsd = () => {
    setFileMenuOpen(false);
    if (studio.clientMode === "tauri") {
      void studio.importPsdViaDialog();
    } else {
      psdInputRef.current?.click();
    }
  };

  const onImageFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void studio.addImageFromFile(file);
    }
    e.target.value = "";
  };

  const onPsdFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void studio.importPsdFromFile(file);
    }
    e.target.value = "";
  };

  const resolvedStudioMode: ProStudioMode = activeStudioMode ?? studio.workspace;
  const canUndo = Boolean(studio.project?.canUndo || historyCanUndo);
  const canRedo = Boolean(studio.project?.canRedo || historyCanRedo);

  const handleSelectStudioMode = (mode: ProStudioMode) => {
    setNewMenuOpen(false);
    setFileMenuOpen(false);
    setSyncMenuOpen(false);
    if (onSelectStudioMode) {
      onSelectStudioMode(mode);
    } else if (mode === "photo" || mode === "timeline") {
      void studio.switchWorkspace(mode);
    }
  };

  const handleUndoClick = () => {
    if (onHistoryUndo) {
      onHistoryUndo();
    } else {
      void studio.undo();
    }
  };

  const handleRedoClick = () => {
    if (onHistoryRedo) {
      onHistoryRedo();
    } else {
      void studio.redo();
    }
  };

  const resolutionBadgeText = formatProjectResolutionBadge({
    width: projectSettings?.width ?? studio.project?.canvas?.width ?? studio.timeline?.width,
    height: projectSettings?.height ?? studio.project?.canvas?.height ?? studio.timeline?.height,
    fps: projectSettings?.fps ?? studio.timeline?.fps ?? studio.project?.canvas?.fps,
    compact: isCompact || isLaptop,
  });

  const syncRevision = Math.max(studio.syncStatus.lastRevision, studio.project?.revision ?? 1);
  const useMacOverlayPadding = windowChrome?.config.useMacOverlayPadding ?? false;
  const showCustomWindowControls = windowChrome?.config.showCustomWindowControls ?? false;
  const resolvedFilePath = projectFilePath ?? studio.project?.filePath ?? null;
  const displayTitle = formatProjectDisplayTitle({
    projectName: studio.project?.name,
    projectFilePath: resolvedFilePath,
    isDirty: resolvedDirty,
  });
  const seriesSummary = formatTopBarSeriesSummary(studio.project?.productionContext);
  const projectNameMaxWidthClass = isCompact
    ? "max-w-[96px]"
    : isLaptop
      ? "max-w-[104px] 2xl:max-w-[168px]"
      : "max-w-[200px]";

  useEffect(() => {
    const header = headerRef.current;
    if (!header || !windowChrome) return;
    const onDblClick = (event: globalThis.MouseEvent) => {
      handleHeaderDoubleClick({ target: event.target, windowChrome });
    };
    header.addEventListener("dblclick", onDblClick);
    return () => {
      header.removeEventListener("dblclick", onDblClick);
    };
  }, [windowChrome]);

  return (
    <header
      ref={headerRef}
      data-testid="app-top-header"
      data-tauri-drag-region="deep"
      className={`relative flex w-full min-w-0 shrink-0 select-none items-center justify-between gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 text-[12px] xl:gap-2 xl:pr-2.5 ${
        anyMenuOpen ? "z-[45]" : "z-30"
      } ${isCompact ? "flex-wrap py-1" : "h-[40px]"} ${
        useMacOverlayPadding ? "pl-[76px]" : "pl-2 xl:pl-2.5"
      }`}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
        className="hidden"
        onChange={onImageFileChange}
      />
      <input
        ref={psdInputRef}
        type="file"
        accept=".psd"
        className="hidden"
        onChange={onPsdFileChange}
      />

      {/* Left: Brand, Project Name (.sht & dirty marker), File Actions, Undo/Redo */}
      <div
        className={`flex min-w-0 items-center gap-1 xl:gap-1.5 ${
          isCompact ? "order-1 shrink flex-wrap" : "shrink-0"
        }`}
      >
        <div
          data-testid="topbar-project-title"
          title={displayTitle.tooltip}
          className="flex min-w-0 shrink items-center gap-1.5 pr-0.5 sm:pr-1"
        >
          <ShitateyaMark className="h-5 w-5 shrink-0" />
          <span
            className={`${projectNameMaxWidthClass} ${
              isCompact ? "hidden sm:inline" : ""
            } truncate font-medium text-[var(--text-primary)]`}
          >
            {displayTitle.label}
          </span>
          {displayTitle.isDirty && (
            <span
              data-testid="topbar-dirty-indicator"
              title="未保存の変更あり"
              className="shrink-0 font-semibold text-[var(--status-warn)]"
            >
              *<span className="sr-only">（未保存）</span>
            </span>
          )}
        </div>

        {seriesSummary && (
          <button
            type="button"
            data-testid="topbar-series-badge"
            data-tauri-drag-region="false"
            title={seriesSummary.tooltip}
            onClick={handleOpenProject}
            className="flex h-[24px] max-w-[148px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--accent-focus)]/45 bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] sm:max-w-[240px]"
          >
            <Clapperboard className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate font-medium">{seriesSummary.seriesTitle}</span>
            {seriesSummary.episodeLabel && (
              <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">
                · {seriesSummary.episodeLabel}
              </span>
            )}
            <span
              className={`shrink-0 rounded-[2px] border px-1 py-0.2 text-[10px] font-semibold leading-tight ${getDeliverableBadgeClass(seriesSummary.deliverableKind)}`}
            >
              {seriesSummary.deliverableLabel}
            </span>
          </button>
        )}

        <span className="h-4 w-[1px] shrink-0 bg-[var(--border-default)]" />

        {isCompact ? (
          <div className="relative" data-tauri-drag-region="false">
            <button
              ref={fileTriggerRef}
              type="button"
              data-tauri-drag-region="false"
              onClick={() => {
                if (fileMenuOpen) {
                  closeAllMenus();
                } else {
                  setNewMenuOpen(false);
                  setSyncMenuOpen(false);
                  setMenuAnchor(computeFixedMenuAnchor(fileTriggerRef.current, 224, false));
                  setFileMenuOpen(true);
                }
              }}
              className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span>ファイル</span>
              <ChevronDown className="h-3 w-3 text-[var(--text-secondary)]" />
            </button>
            {fileMenuOpen && (
              <div
                ref={fileMenuRef}
                data-testid="topbar-file-menu"
                style={{ left: menuAnchor?.left ?? 8, top: menuAnchor?.top ?? 42 }}
                className="fixed z-[80] w-56 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 shadow-lg"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  新規プロジェクト
                </div>
                {PROJECT_ASPECT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleCreatePreset(preset)}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span>{preset.label}</span>
                  </button>
                ))}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={handleOpenProject}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  開く
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void studio.saveCurrentProject();
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Save className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    void studio.saveProjectAs();
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Save className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  名前を付けて保存...
                </button>
                <button
                  type="button"
                  onClick={handleTriggerAddImage}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ImagePlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  画像追加
                </button>
                <button
                  type="button"
                  onClick={handleTriggerImportPsd}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Layers className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  PSD 読込
                </button>
              </div>
            )}
          </div>
        ) : (
          <div
            className="flex shrink-0 items-center gap-0.5 xl:gap-1"
            data-tauri-drag-region="false"
          >
            <div className="relative">
              <button
                ref={newTriggerRef}
                type="button"
                data-tauri-drag-region="false"
                onClick={() => {
                  if (newMenuOpen) {
                    closeAllMenus();
                  } else {
                    setFileMenuOpen(false);
                    setSyncMenuOpen(false);
                    setMenuAnchor(computeFixedMenuAnchor(newTriggerRef.current, 208, false));
                    setNewMenuOpen(true);
                  }
                }}
                aria-label="新規プロジェクト"
                title="新規プロジェクト (16:9 / 9:16 / 1:1)"
                className="flex h-[26px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] 2xl:px-2"
              >
                <FilePlus2
                  className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                  strokeWidth={1.5}
                />
                <span className={isLaptop ? "hidden 2xl:inline" : ""}>新規</span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
              </button>
              {newMenuOpen && (
                <div
                  ref={newMenuRef}
                  data-testid="topbar-new-menu"
                  style={{ left: menuAnchor?.left ?? 8, top: menuAnchor?.top ?? 42 }}
                  className="fixed z-[80] w-52 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 shadow-lg"
                >
                  {PROJECT_ASPECT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleCreatePreset(preset)}
                      className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <span>{preset.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="topbar-open-btn"
              onClick={handleOpenProject}
              aria-label="プロジェクトを開く"
              title="プロジェクトを開く (Cmd/Ctrl+O)"
              className="flex h-[26px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] 2xl:px-2"
            >
              <FolderOpen
                className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={1.5}
              />
              <span className={isLaptop ? "hidden 2xl:inline" : ""}>開く</span>
            </button>

            <button
              type="button"
              onClick={() => void studio.saveCurrentProject()}
              aria-label="上書き保存"
              title="上書き保存 (Cmd/Ctrl+S)"
              className="flex h-[26px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] 2xl:px-2"
            >
              <Save
                className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={1.5}
              />
              <span className={isLaptop ? "hidden 2xl:inline" : ""}>保存</span>
            </button>

            <button
              type="button"
              onClick={handleTriggerAddImage}
              aria-label="画像追加"
              title="画像レイヤーを追加"
              className="flex h-[26px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] 2xl:px-2"
            >
              <ImagePlus
                className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={1.5}
              />
              <span className={isLaptop ? "hidden 2xl:inline" : ""}>画像追加</span>
            </button>

            <button
              type="button"
              data-testid="topbar-psd-import-btn"
              onClick={handleTriggerImportPsd}
              aria-label="PSD 読込"
              title="PSD ファイルをレイヤー分解して読み込む"
              className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] 2xl:px-2"
            >
              <Layers
                className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={1.5}
              />
              <span className={isLaptop ? "hidden 2xl:inline" : ""}>PSD 読込</span>
            </button>
          </div>
        )}

        <button
          type="button"
          data-tauri-drag-region="false"
          onClick={() => studio.setExportModalOpen(true)}
          title="書き出し (Cmd/Ctrl+E)"
          aria-label="書き出し"
          className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] xl:px-2"
        >
          <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span className="hidden xl:inline">書き出し</span>
        </button>

        <span className="h-4 w-[1px] shrink-0 bg-[var(--border-default)]" />

        <div className="flex shrink-0 items-center gap-0.5" data-tauri-drag-region="false">
          <button
            type="button"
            data-testid="topbar-undo-btn"
            data-tauri-drag-region="false"
            disabled={!canUndo}
            onClick={handleUndoClick}
            title="元に戻す (Cmd/Ctrl+Z)"
            aria-label="元に戻す"
            className="flex h-[26px] w-[24px] items-center justify-center rounded-[3px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] xl:w-[26px]"
          >
            <Undo2 className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
          <button
            type="button"
            data-testid="topbar-redo-btn"
            data-tauri-drag-region="false"
            disabled={!canRedo}
            onClick={handleRedoClick}
            title="やり直す (Cmd/Ctrl+Shift+Z)"
            aria-label="やり直す"
            className="flex h-[26px] w-[24px] items-center justify-center rounded-[3px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] xl:w-[26px]"
          >
            <Redo2 className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
        </div>
      </div>

      {/* Center: DaVinci Resolve-style Workspace Tabs + Presets & History Drawers */}
      <div
        data-testid="topbar-center-strip"
        className={`flex min-w-0 items-center overflow-x-auto ${
          isCompact ? "order-3 w-full pt-0.5" : "flex-1"
        }`}
        data-tauri-drag-region="false"
      >
        <div
          className={`flex shrink-0 items-center gap-1 xl:gap-1.5 ${isCompact ? "" : "mx-auto"}`}
        >
          <div
            role="tablist"
            aria-label="ワークスペース切替"
            data-testid="topbar-workspace-tablist"
            data-tauri-drag-region="false"
            className="flex shrink-0 items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-[2px]"
          >
            <button
              type="button"
              role="tab"
              data-testid="workspace-tab-photo"
              data-tauri-drag-region="false"
              aria-selected={resolvedStudioMode === "photo"}
              onClick={() => handleSelectStudioMode("photo")}
              title="Photo / Composite ワークスペース (Alt+1)"
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
                resolvedStudioMode === "photo"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>{isCompact || isLaptop ? "Photo" : "Photo / Composite"}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workspace-tab-timeline"
              data-tauri-drag-region="false"
              aria-selected={resolvedStudioMode === "timeline"}
              onClick={() => handleSelectStudioMode("timeline")}
              title="Timeline / Edit ワークスペース (Alt+2)"
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
                resolvedStudioMode === "timeline"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Film className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>{isCompact || isLaptop ? "Timeline" : "Timeline / Edit"}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workspace-tab-audio"
              data-tauri-drag-region="false"
              aria-selected={resolvedStudioMode === "audio"}
              onClick={() => handleSelectStudioMode("audio")}
              title="Audio / Fairlight 音響スタジオ (Alt+3)"
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
                resolvedStudioMode === "audio"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <AudioWaveform className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>{isCompact || isLaptop ? "Audio" : "Audio / Fairlight"}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workspace-tab-scene3d"
              data-tauri-drag-region="false"
              aria-selected={resolvedStudioMode === "scene3d"}
              onClick={() => handleSelectStudioMode("scene3d")}
              title="3D / Fusion 空間スタジオ (Alt+4)"
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
                resolvedStudioMode === "scene3d"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Box className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>{isCompact || isLaptop ? "3D" : "3D / Fusion"}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workspace-tab-storyboard"
              data-tauri-drag-region="false"
              aria-selected={resolvedStudioMode === "storyboard"}
              onClick={() => handleSelectStudioMode("storyboard")}
              title="絵コンテ / アニマティック ワークスペース (Alt+5)"
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
                resolvedStudioMode === "storyboard"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>絵コンテ</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="workspace-tab-bible"
              data-tauri-drag-region="false"
              aria-selected={resolvedStudioMode === "bible"}
              onClick={() => handleSelectStudioMode("bible")}
              title="設定資料（人物・衣装・場所・商品・ブランドの決まりと見本） (Alt+6)"
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
                resolvedStudioMode === "bible"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span>設定資料</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="topbar-asset-library-btn"
            data-tauri-drag-region="false"
            aria-pressed={Boolean(assetLibraryOpen)}
            aria-label="共有ライブラリー"
            onClick={() => {
              setNewMenuOpen(false);
              setFileMenuOpen(false);
              setSyncMenuOpen(false);
              onOpenAssetLibrary?.();
            }}
            title="共有素材ライブラリー（作品横断の3Dモデル・素材・AIレシピ）"
            className={`flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[11px] font-medium transition-colors xl:px-2 ${
              assetLibraryOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Library
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.6}
            />
            <span>共有ライブラリー</span>
          </button>

          <button
            type="button"
            data-testid="topbar-timesheet-btn"
            data-tauri-drag-region="false"
            aria-pressed={timesheetOpen}
            aria-label="タイムシート"
            onClick={() => {
              setNewMenuOpen(false);
              setFileMenuOpen(false);
              setSyncMenuOpen(false);
              setTimesheetOpen(true);
            }}
            title="タイムシートスタジオ（外部の作画環境 XDTS との往復）"
            className="flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] xl:px-2"
          >
            <Table2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.6} />
            <span className="hidden xl:inline">タイムシート</span>
          </button>

          <button
            type="button"
            data-testid="topbar-presets-toggle"
            data-tauri-drag-region="false"
            aria-pressed={Boolean(studio.presetsPanelOpen)}
            aria-label="プリセット / マクロパネルを開閉"
            onClick={() => studio.togglePresetsPanel?.()}
            title="プリセット / マクロ (Shift+P)"
            className={`flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[11px] font-medium transition-colors xl:gap-1.5 xl:px-2 ${
              studio.presetsPanelOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
            <span className="hidden xl:inline">
              {isCompact || isLaptop ? "プリセット" : "プリセット / マクロ"}
            </span>
            {!isCompact && !isLaptop && (
              <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-muted)]">
                Shift+P
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="topbar-history-toggle"
            data-tauri-drag-region="false"
            aria-pressed={Boolean(historyPanelOpen)}
            aria-label="ヒストリーパネルを開閉"
            onClick={() => onToggleHistoryPanel?.()}
            title="履歴 / スナップショット"
            className={`flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[11px] font-medium transition-colors xl:px-2 ${
              historyPanelOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <History className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
            <span className="hidden xl:inline">履歴</span>
            {historyStepCount > 0 && (
              <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                {historyStepCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Right: Project Settings Badge, AI Live Sync Indicator, Shortcuts & Custom Window Controls */}
      <div
        className={`flex shrink-0 items-center gap-1 xl:gap-1.5 ${
          isCompact ? "order-2 ml-auto" : ""
        }`}
      >
        <button
          type="button"
          data-testid="topbar-project-settings-btn"
          data-tauri-drag-region="false"
          aria-label="作品設定（解像度・FPS）を開く"
          title="作品設定（解像度・FPS・カラースペース・サンプルレート）を変更"
          onClick={() => {
            setNewMenuOpen(false);
            setFileMenuOpen(false);
            setSyncMenuOpen(false);
            onOpenProjectSettings?.();
          }}
          className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] tabular-nums text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] xl:px-2"
        >
          <Settings2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span>{resolutionBadgeText}</span>
        </button>
        <div className="relative flex shrink-0 items-center" data-tauri-drag-region="false">
          <button
            ref={syncTriggerRef}
            type="button"
            data-tauri-drag-region="false"
            onClick={() => {
              if (syncMenuOpen) {
                closeAllMenus();
              } else {
                setNewMenuOpen(false);
                setFileMenuOpen(false);
                setMenuAnchor(computeFixedMenuAnchor(syncTriggerRef.current, 288, true));
                setSyncMenuOpen(true);
              }
            }}
            aria-label="外部 AI ライブ同期状態"
            title="外部アシスタント連携のライブ同期状態"
            className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] xl:gap-1.5 xl:px-2"
          >
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                backgroundColor: studio.syncStatus.liveSyncEnabled
                  ? "var(--status-ok)"
                  : "var(--text-muted)",
              }}
            />
            <span className="whitespace-nowrap tabular-nums">
              {isCompact || isLaptop ? `rev.${syncRevision}` : `AI Sync rev.${syncRevision}`}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          </button>

          {syncMenuOpen && (
            <div
              ref={syncMenuRef}
              data-testid="topbar-sync-menu"
              data-tauri-drag-region="false"
              style={{ right: menuAnchor?.right ?? 8, top: menuAnchor?.top ?? 42 }}
              className="fixed z-[80] w-72 max-w-[calc(100vw-16px)] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 shadow-lg"
            >
              <div className="mb-2 flex items-center justify-between border-b border-[var(--border-subtle)] pb-1.5">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  外部アシスタント連携・ライブ同期
                </span>
                <span className="text-[10px] text-[var(--status-ok)] tabular-nums">
                  {studio.syncStatus.liveSyncEnabled ? "監視中" : "待機"}
                </span>
              </div>
              <div className="mb-2 max-h-36 space-y-1.5 overflow-y-auto">
                {studio.syncEvents.length === 0 ? (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    まだ外部からの同期更新はありません。
                  </p>
                ) : (
                  studio.syncEvents.map((ev) => (
                    <div
                      key={`${ev.revision}-${ev.occurredAt}`}
                      className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                        <span>{formatSyncSourceLabel(ev.source)}</span>
                        <span>rev.{ev.revision}</span>
                      </div>
                      <p className="mt-0.5 text-[var(--text-primary)]">{ev.summary}</p>
                    </div>
                  ))
                )}
              </div>
              <button
                type="button"
                disabled={!studio.project?.canUndo}
                onClick={() => {
                  setSyncMenuOpen(false);
                  void studio.undo();
                }}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
              >
                直前の外部変更を 1 クリック Undo
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          data-testid="topbar-shortcuts-btn"
          data-tauri-drag-region="false"
          aria-label="キーボードショートカット一覧"
          title="キーボードショートカット一覧 (?)"
          onClick={() => {
            setNewMenuOpen(false);
            setFileMenuOpen(false);
            setSyncMenuOpen(false);
            recoveryStoreActions.toggleShortcutsModal();
          }}
          className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <CircleHelp className="h-3.5 w-3.5" strokeWidth={1.6} />
        </button>

        {showCustomWindowControls && windowChrome && (
          <WindowControlButtons
            isMaximized={windowChrome.isMaximized}
            onMinimize={windowChrome.minimizeWindow}
            onToggleMaximize={windowChrome.toggleMaximizeWindow}
            onClose={() => {
              runWithUnsavedGuard({
                isDirty: resolvedDirty,
                kind: "close_window",
                projectName: studio.project?.name,
                onSave: () => studio.saveCurrentProject(),
                onProceed: () => windowChrome.closeWindow(),
              });
            }}
          />
        )}
      </div>
      <XdtsTimesheetStudioModal
        open={timesheetOpen}
        onClose={() => setTimesheetOpen(false)}
        fileBaseName={studio.project?.name?.trim() || "timesheet"}
      />
    </header>
  );
}
