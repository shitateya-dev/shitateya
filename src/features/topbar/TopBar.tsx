import {
  ChevronDown,
  CircleHelp,
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Redo2,
  Save,
  SlidersHorizontal,
  Undo2,
} from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { isTauriRuntime } from "../../app/studioClient";
import { PROJECT_ASPECT_PRESETS, type ProjectAspectPreset } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import {
  shouldToggleMaximizeOnHeaderDoubleClick,
  type WindowChromeController,
  WindowControlButtons,
} from "../../app/WindowChrome";
import { recoveryStoreActions, runWithUnsavedGuard } from "../recovery/recoveryStore";
import { ShitateyaMark } from "./ShitateyaMark";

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
}

export function TopBar({ studio, windowChrome, projectFilePath, isDirty }: TopBarProps) {
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const psdInputRef = useRef<HTMLInputElement>(null);

  const isCompact = studio.density === "compact";
  const isLaptop = studio.density === "laptop";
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

  const syncRevision = Math.max(studio.syncStatus.lastRevision, studio.project?.revision ?? 1);
  const useMacOverlayPadding = windowChrome?.config.useMacOverlayPadding ?? false;
  const showCustomWindowControls = windowChrome?.config.showCustomWindowControls ?? false;
  const resolvedFilePath = projectFilePath ?? studio.project?.filePath ?? null;
  const displayTitle = formatProjectDisplayTitle({
    projectName: studio.project?.name,
    projectFilePath: resolvedFilePath,
    isDirty: resolvedDirty,
  });
  const projectNameMaxWidthClass = isCompact
    ? "max-w-[116px]"
    : isLaptop
      ? "max-w-[152px]"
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
      className={`relative z-30 flex h-[40px] shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] pr-2.5 text-[12px] ${
        useMacOverlayPadding ? "pl-[76px]" : "pl-2.5"
      }`}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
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
      <div className="flex min-w-0 items-center gap-1.5">
        <div
          data-testid="topbar-project-title"
          title={displayTitle.tooltip}
          className="flex min-w-0 shrink items-center gap-1.5 pr-1"
        >
          <ShitateyaMark className="h-5 w-5 shrink-0" />
          <span
            className={`${projectNameMaxWidthClass} truncate font-medium text-[var(--text-primary)]`}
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

        <span className="h-4 w-[1px] shrink-0 bg-[var(--border-default)]" />

        {isCompact ? (
          <div className="relative" data-tauri-drag-region="false">
            <button
              type="button"
              data-tauri-drag-region="false"
              onClick={() => {
                setFileMenuOpen((o) => !o);
                setNewMenuOpen(false);
                setSyncMenuOpen(false);
              }}
              className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span>ファイル</span>
              <ChevronDown className="h-3 w-3 text-[var(--text-secondary)]" />
            </button>
            {fileMenuOpen && (
              <div className="absolute left-0 top-[30px] z-50 w-56 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 shadow-lg">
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
          <div className="flex items-center gap-1" data-tauri-drag-region="false">
            <div className="relative">
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={() => {
                  setNewMenuOpen((o) => !o);
                  setSyncMenuOpen(false);
                }}
                title="新規プロジェクト (16:9 / 9:16 / 1:1)"
                className="flex h-[26px] items-center gap-1 rounded-[3px] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.5} />
                <span>新規</span>
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              </button>
              {newMenuOpen && (
                <div className="absolute left-0 top-[30px] z-50 w-52 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 shadow-lg">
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
              title="プロジェクトを開く (Cmd/Ctrl+O)"
              className="flex h-[26px] items-center gap-1 rounded-[3px] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.5} />
              {!isLaptop && <span>開く</span>}
            </button>

            <button
              type="button"
              onClick={() => void studio.saveCurrentProject()}
              title="上書き保存 (Cmd/Ctrl+S)"
              className="flex h-[26px] items-center gap-1 rounded-[3px] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Save className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.5} />
              {!isLaptop && <span>保存</span>}
            </button>

            <button
              type="button"
              onClick={handleTriggerAddImage}
              title="画像レイヤーを追加"
              className="flex h-[26px] items-center gap-1 rounded-[3px] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <ImagePlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.5} />
              <span>画像追加</span>
            </button>

            <button
              type="button"
              data-testid="topbar-psd-import-btn"
              onClick={handleTriggerImportPsd}
              title="PSD ファイルをレイヤー分解して読み込む"
              className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Layers className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.5} />
              <span>PSD 読込</span>
            </button>
          </div>
        )}

        <button
          type="button"
          data-tauri-drag-region="false"
          onClick={() => studio.setExportModalOpen(true)}
          title="書き出し (Cmd/Ctrl+E)"
          aria-label="書き出し"
          className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        >
          <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span className="hidden sm:inline">書き出し</span>
        </button>

        <span className="h-4 w-[1px] shrink-0 bg-[var(--border-default)]" />

        <div className="flex items-center gap-0.5" data-tauri-drag-region="false">
          <button
            type="button"
            data-tauri-drag-region="false"
            disabled={!studio.project?.canUndo}
            onClick={() => void studio.undo()}
            title="元に戻す (Cmd/Ctrl+Z)"
            aria-label="元に戻す"
            className="flex h-[26px] w-[26px] items-center justify-center rounded-[3px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
          <button
            type="button"
            data-tauri-drag-region="false"
            disabled={!studio.project?.canRedo}
            onClick={() => void studio.redo()}
            title="やり直す (Cmd/Ctrl+Shift+Z)"
            aria-label="やり直す"
            className="flex h-[26px] w-[26px] items-center justify-center rounded-[3px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
        </div>
      </div>

      {/* Center: Photo / Timeline 1-click Workspace Tabs + Presets / Macros Drawer Toggle */}
      <div className="flex shrink-0 items-center gap-1.5" data-tauri-drag-region="false">
        <div
          role="tablist"
          aria-label="ワークスペース切替"
          data-tauri-drag-region="false"
          className="flex shrink-0 items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-[2px]"
        >
          <button
            type="button"
            role="tab"
            data-tauri-drag-region="false"
            aria-selected={studio.workspace === "photo"}
            onClick={() => void studio.switchWorkspace("photo")}
            title="Photo / Composite ワークスペース (Ctrl+1)"
            className={`flex h-[24px] items-center gap-1.5 rounded-[2px] px-2.5 text-[11px] font-medium transition-colors ${
              studio.workspace === "photo"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>{isCompact ? "Photo" : "Photo / Composite"}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-tauri-drag-region="false"
            aria-selected={studio.workspace === "timeline"}
            onClick={() => void studio.switchWorkspace("timeline")}
            title="Timeline / Edit ワークスペース (Ctrl+2)"
            className={`flex h-[24px] items-center gap-1.5 rounded-[2px] px-2.5 text-[11px] font-medium transition-colors ${
              studio.workspace === "timeline"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Film className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>{isCompact ? "Timeline" : "Timeline / Edit"}</span>
          </button>
        </div>

        <button
          type="button"
          data-testid="topbar-presets-toggle"
          data-tauri-drag-region="false"
          aria-pressed={Boolean(studio.presetsPanelOpen)}
          aria-label="プリセット / マクロパネルを開閉"
          onClick={() => studio.togglePresetsPanel?.()}
          title="プリセット / マクロ (P)"
          className={`flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[3px] border px-2 text-[11px] font-medium transition-colors ${
            studio.presetsPanelOpen
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
          <span className="hidden sm:inline">
            {isCompact ? "プリセット" : "プリセット / マクロ"}
          </span>
          {!isCompact && !isLaptop && (
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[9px] text-[var(--text-muted)]">
              P
            </span>
          )}
        </button>
      </div>

      {/* Right: Quiet External AI Live Sync Indicator & Linux Custom Window Controls */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="relative flex shrink-0 items-center" data-tauri-drag-region="false">
          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={() => {
              setSyncMenuOpen((o) => !o);
              setNewMenuOpen(false);
              setFileMenuOpen(false);
            }}
            title="外部 AI (MCP / CLI) ライブ同期状態"
            className="flex h-[26px] items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor: studio.syncStatus.liveSyncEnabled
                  ? "var(--status-ok)"
                  : "var(--text-muted)",
              }}
            />
            <span className="tabular-nums">
              {isCompact ? `rev.${syncRevision}` : `AI Sync rev.${syncRevision}`}
            </span>
            <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
          </button>

          {syncMenuOpen && (
            <div
              data-tauri-drag-region="false"
              className="absolute right-0 top-[30px] z-50 w-72 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 shadow-lg"
            >
              <div className="mb-2 flex items-center justify-between border-b border-[var(--border-subtle)] pb-1.5">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  外部 AI ライブ同期 (MCP / CLI)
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
                        <span>{ev.source}</span>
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
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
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
    </header>
  );
}
