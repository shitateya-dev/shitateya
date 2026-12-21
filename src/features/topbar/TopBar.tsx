import {
  ChevronDown,
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Redo2,
  Save,
  Undo2,
} from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { PROJECT_ASPECT_PRESETS, type ProjectAspectPreset } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import { ShitateyaMark } from "./ShitateyaMark";

export interface TopBarProps {
  studio: StudioStateController;
}

export function TopBar({ studio }: TopBarProps) {
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const psdInputRef = useRef<HTMLInputElement>(null);

  const isCompact = studio.density === "compact";
  const isLaptop = studio.density === "laptop";

  const handleCreatePreset = (preset: ProjectAspectPreset) => {
    setNewMenuOpen(false);
    setFileMenuOpen(false);
    void studio.createNewProject(preset);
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

  return (
    <header className="relative z-30 flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px]">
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

      {/* Left: Brand, Project Name, File Actions, Undo/Redo */}
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="flex shrink-0 items-center gap-1.5 pr-1">
          <ShitateyaMark className="h-5 w-5 shrink-0" />
          <span className="max-w-[140px] truncate font-medium text-[var(--text-primary)]">
            {studio.project?.name ?? "Shitateya"}
          </span>
        </div>

        <span className="h-4 w-[1px] shrink-0 bg-[var(--border-default)]" />

        {isCompact ? (
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setFileMenuOpen((o) => !o);
                setNewMenuOpen(false);
                setSyncMenuOpen(false);
              }}
              className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
                  onClick={() => {
                    setFileMenuOpen(false);
                    void studio.openExistingProject();
                  }}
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
          <div className="flex items-center gap-1">
            <div className="relative">
              <button
                type="button"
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
              onClick={() => void studio.openExistingProject()}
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
              onClick={handleTriggerImportPsd}
              title="PSD ファイルをレイヤー分解して読み込む (Cmd/Ctrl+Shift+I)"
              className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Layers className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.5} />
              <span>PSD 読込</span>
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => studio.setExportModalOpen(true)}
          title="書き出し (Cmd/Ctrl+E)"
          className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        >
          <Download className="h-3.5 w-3.5 text-[var(--accent-focus)]" strokeWidth={1.6} />
          <span>書き出し</span>
        </button>

        <span className="h-4 w-[1px] shrink-0 bg-[var(--border-default)]" />

        <div className="flex items-center gap-0.5">
          <button
            type="button"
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

      {/* Center: Photo / Timeline 1-click Workspace Tabs */}
      <div
        role="tablist"
        aria-label="ワークスペース切替"
        className="flex shrink-0 items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-[2px]"
      >
        <button
          type="button"
          role="tab"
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

      {/* Right: Quiet External AI Live Sync Indicator */}
      <div className="relative flex shrink-0 items-center gap-1.5">
        <button
          type="button"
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
          <div className="absolute right-0 top-[30px] z-50 w-72 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 shadow-lg">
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
    </header>
  );
}
