import { FolderOpen, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isTauriRuntime } from "./app/studioClient";
import type { StudioClient } from "./app/studioTypes";
import { audioMixPresetLabel, formatTimecode } from "./app/timecode";
import { useStudioShortcuts } from "./app/useStudioShortcuts";
import { useStudioState } from "./app/useStudioState";
import {
  useDesktopWindowChrome,
  type WindowChromeController,
  WindowResizeHandles,
} from "./app/WindowChrome";
import { PhotoInspector } from "./features/inspector/PhotoInspector";
import { RgbHistogram } from "./features/inspector/RgbHistogram";
import { LayersPanel } from "./features/layers/LayersPanel";
import { PhotoOptionBar } from "./features/photo/PhotoOptionBar";
import { PhotoToolBar } from "./features/photo/PhotoToolBar";
import { PhotoViewport } from "./features/photo/PhotoViewport";
import { createTauriPhotoRetouchBridge } from "./features/photo/photoLayerCommands";
import { photoProActions } from "./features/photo/photoProStore";
import { PresetsStudioPanel } from "./features/presets/PresetsStudioPanel";
import { presetStoreActions } from "./features/presets/presetStore";
import { createTauriPresetIpcBridge } from "./features/presets/tauriPresetBridge";
import {
  AUTOSAVE_DEBOUNCE_MS,
  AUTOSAVE_INTERVAL_MS,
  formatDraftClockLabel,
  handleStudioBeforeUnload,
  recoveryStoreActions,
  useRecoveryState,
} from "./features/recovery/recoveryStore";
import { StudioOverlays } from "./features/recovery/StudioOverlays";
import { MediaPool } from "./features/timeline/MediaPool";
import { MultiTrackTimeline } from "./features/timeline/MultiTrackTimeline";
import { ProgramMonitor } from "./features/timeline/ProgramMonitor";
import { TimelineInspector } from "./features/timeline/TimelineInspector";
import { ExportModal } from "./features/topbar/ExportModal";
import { TopBar } from "./features/topbar/TopBar";

export interface AppProps {
  client?: StudioClient;
  windowChrome?: WindowChromeController;
}

export function App({ client, windowChrome }: AppProps) {
  const studio = useStudioState(client);
  useStudioShortcuts(studio);
  const detectedWindowChrome = useDesktopWindowChrome(isTauriRuntime());
  const activeWindowChrome = windowChrome ?? detectedWindowChrome;
  const recovery = useRecoveryState();
  const [compactPhotoTab, setCompactPhotoTab] = useState<"adjust" | "layers">("adjust");
  const wasDirtyRef = useRef(false);
  const lastSurfacedErrorRef = useRef<string | null>(null);
  const latestRecoverySnapshotRef = useRef({
    isDirty: studio.isDirty,
    project: studio.project,
    timeline: studio.timeline,
    workspace: studio.workspace,
    playheadMs: studio.playheadMs,
  });
  latestRecoverySnapshotRef.current = {
    isDirty: studio.isDirty,
    project: studio.project,
    timeline: studio.timeline,
    workspace: studio.workspace,
    playheadMs: studio.playheadMs,
  };

  // Detect any leftover autosave draft from a previous unclean shutdown on startup
  useEffect(() => {
    recoveryStoreActions.hydratePendingRecoveryDraft();
  }, []);

  // Clear autosave draft once dirty edits are cleanly saved or reset
  useEffect(() => {
    if (wasDirtyRef.current && !studio.isDirty) {
      recoveryStoreActions.clearAutosaveDraft();
    }
    wasDirtyRef.current = studio.isDirty;
  }, [studio.isDirty]);

  // Debounced autosave when dirty project/timeline edits occur
  useEffect(() => {
    if (!studio.isDirty || !studio.project) return;
    const projectSnap = studio.project;
    const timelineSnap = studio.timeline;
    const workspaceSnap = studio.workspace;
    const timer = setTimeout(() => {
      const snap = latestRecoverySnapshotRef.current;
      if (snap.isDirty) {
        recoveryStoreActions.saveAutosaveDraft({
          project: projectSnap,
          timeline: timelineSnap,
          workspace: workspaceSnap,
          playheadMs: snap.playheadMs,
        });
      }
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [studio.isDirty, studio.project, studio.timeline, studio.workspace]);

  // Periodic autosave heartbeat while unsaved edits are active
  useEffect(() => {
    if (!studio.isDirty || !studio.project) return;
    const interval = setInterval(() => {
      const snap = latestRecoverySnapshotRef.current;
      if (snap.isDirty && snap.project) {
        recoveryStoreActions.saveAutosaveDraft({
          project: snap.project,
          timeline: snap.timeline,
          workspace: snap.workspace,
          playheadMs: snap.playheadMs,
        });
      }
    }, AUTOSAVE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [studio.isDirty, studio.project]);

  // Warn before unloading when unsaved changes exist (and flush latest autosave draft)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      handleStudioBeforeUnload(event, latestRecoverySnapshotRef.current);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, []);

  // Surface full error messages to the readable top-right toast stack
  useEffect(() => {
    if (studio.lastError && studio.lastError !== lastSurfacedErrorRef.current) {
      lastSurfacedErrorRef.current = studio.lastError;
      recoveryStoreActions.pushToast({
        severity: "error",
        title: "操作エラー",
        message: studio.lastError,
        autoDismissMs: null,
      });
    } else if (!studio.lastError) {
      lastSurfacedErrorRef.current = null;
    }
  }, [studio.lastError]);

  const isCompact = studio.density === "compact";
  const rightDockWidthClass =
    studio.density === "desktop"
      ? "w-[300px]"
      : studio.density === "laptop"
        ? "w-[280px]"
        : "w-[256px]";

  // Wire Tauri IPC persistence bridges when running inside desktop Tauri runtime
  useEffect(() => {
    if (studio.clientMode === "tauri") {
      presetStoreActions.setIpcBridge(createTauriPresetIpcBridge());
      void presetStoreActions.syncFromIpcBridge();
      photoProActions.setRetouchIpcBridge(createTauriPhotoRetouchBridge());
      return () => {
        presetStoreActions.setIpcBridge(null);
        photoProActions.setRetouchIpcBridge(null);
      };
    }
    presetStoreActions.setIpcBridge(null);
    photoProActions.setRetouchIpcBridge(null);
    return undefined;
  }, [studio.clientMode]);

  // Keep Photo retouch sync context aligned with active project & selected layer
  const fallbackLayerId =
    studio.selectedLayerId ?? studio.project?.layers[studio.project.layers.length - 1]?.id ?? null;
  useEffect(() => {
    photoProActions.setRetouchSyncContext({
      enabled: studio.clientMode === "tauri",
      projectId: studio.project?.id ?? null,
      selectedLayerId: fallbackLayerId,
      canvasWidth: studio.project?.canvas.width ?? 1920,
      canvasHeight: studio.project?.canvas.height ?? 1080,
    });
  }, [
    fallbackLayerId,
    studio.clientMode,
    studio.project?.canvas.height,
    studio.project?.canvas.width,
    studio.project?.id,
  ]);

  const activePresetTargetLabel =
    studio.workspace === "photo"
      ? "適用先: Photo マスター色調 / レイヤー"
      : studio.selectedClipId
        ? "適用先: Timeline 選択クリップ / 字幕 / 音響"
        : "適用先: Timeline 先頭クリップ / 字幕 / 音響";

  return (
    <div
      data-testid="app-window-frame"
      className={`relative flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${
        activeWindowChrome.config.showOuterFrameBorder
          ? "border border-[var(--border-default)]"
          : ""
      }`}
    >
      {activeWindowChrome.config.showCustomResizeHandles && (
        <WindowResizeHandles onStartResize={activeWindowChrome.startResize} />
      )}
      <TopBar studio={studio} windowChrome={activeWindowChrome} />

      {/* Main Workspace Area + Dockable Presets & Custom Macros Drawer */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {studio.workspace === "photo" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PhotoOptionBar studio={studio} />

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <PhotoToolBar studio={studio} />
              <PhotoViewport studio={studio} />

              {/* Right Dock (RGB Histogram + Inspector + Layers) */}
              {!studio.docksHidden && (
                <aside
                  aria-label="Photo 右ドック"
                  className={`flex ${rightDockWidthClass} shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-panel)]`}
                >
                  {isCompact ? (
                    <>
                      <div className="grid h-[28px] shrink-0 grid-cols-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px]">
                        <button
                          type="button"
                          onClick={() => setCompactPhotoTab("adjust")}
                          className={`font-medium ${
                            compactPhotoTab === "adjust"
                              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          調整・クロップ
                        </button>
                        <button
                          type="button"
                          onClick={() => setCompactPhotoTab("layers")}
                          className={`font-medium ${
                            compactPhotoTab === "layers"
                              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          レイヤー ({studio.project?.layers.length ?? 0})
                        </button>
                      </div>
                      {compactPhotoTab === "adjust" ? (
                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                          <RgbHistogram histogram={studio.histogram} compact />
                          <PhotoInspector studio={studio} />
                        </div>
                      ) : (
                        <LayersPanel studio={studio} />
                      )}
                    </>
                  ) : (
                    <>
                      <RgbHistogram
                        histogram={studio.histogram}
                        compact={studio.density === "laptop"}
                      />
                      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                        <div className="flex min-h-0 flex-[52] flex-col overflow-hidden">
                          <PhotoInspector studio={studio} />
                        </div>
                        <div className="flex min-h-0 flex-[48] flex-col overflow-hidden">
                          <LayersPanel studio={studio} />
                        </div>
                      </div>
                    </>
                  )}
                </aside>
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Upper 3-Pane: Media Pool | Program Monitor | Inspector */}
            <div className="flex min-h-0 flex-[54] overflow-hidden">
              {isCompact ? (
                <>
                  {/* Compact 32px left drawer rail */}
                  <div className="flex w-[32px] shrink-0 flex-col items-center gap-1 border-r border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5">
                    <button
                      type="button"
                      aria-label="メディアプールを表示"
                      aria-pressed={studio.compactDrawer === "media"}
                      onClick={() => studio.setCompactDrawer("media")}
                      title="メディアプール"
                      className={`flex h-6 w-6 items-center justify-center rounded-[2px] ${
                        studio.compactDrawer === "media"
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="インスペクタを表示"
                      aria-pressed={studio.compactDrawer === "inspector"}
                      onClick={() => studio.setCompactDrawer("inspector")}
                      title="インスペクタ"
                      className={`flex h-6 w-6 items-center justify-center rounded-[2px] ${
                        studio.compactDrawer === "inspector"
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {studio.compactDrawer === "media" && <MediaPool studio={studio} />}
                  <ProgramMonitor studio={studio} />
                  {studio.compactDrawer === "inspector" && <TimelineInspector studio={studio} />}
                </>
              ) : (
                <>
                  <MediaPool studio={studio} />
                  <ProgramMonitor studio={studio} />
                  <TimelineInspector studio={studio} />
                </>
              )}
            </div>

            {/* Lower Multi-Track Timeline */}
            <div className="flex min-h-[210px] flex-[46] flex-col overflow-hidden">
              <MultiTrackTimeline studio={studio} />
            </div>
          </div>
        )}

        {studio.presetsPanelOpen && (
          <aside
            data-testid="presets-studio-drawer"
            aria-label="プリセット・独自マクロパネル"
            className="absolute inset-y-0 right-0 z-20 flex w-full max-w-full flex-col border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl sm:w-[min(840px,94vw)]"
          >
            <div className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
                  strokeWidth={1.6}
                />
                <span className="shrink-0 font-semibold text-[var(--text-primary)]">
                  プリセット / 独自マクロ
                </span>
                <span className="truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
                  {activePresetTargetLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0 text-[9px] text-[var(--text-muted)] sm:inline">
                  P / Esc
                </span>
                <button
                  type="button"
                  data-testid="presets-drawer-close"
                  aria-label="プリセットパネルを閉じる"
                  onClick={() => studio.setPresetsPanelOpen?.(false)}
                  className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <PresetsStudioPanel
              onApplyPreset={(preset) => void studio.applyCreativePreset?.(preset)}
              className="min-h-0 flex-1 rounded-none border-0"
            />
          </aside>
        )}
      </div>

      {/* Bottom 22px Micro Status Bar */}
      <footer className="flex h-[22px] shrink-0 items-center justify-between gap-3 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px] text-[var(--text-secondary)] tabular-nums">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden">
          {studio.workspace === "photo" ? (
            <>
              <span className="shrink-0">
                {studio.project
                  ? `${studio.project.canvas.width} × ${studio.project.canvas.height} px · Linear f32`
                  : "—"}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                ズーム: {studio.fitMode ? "Fit" : `${Math.round(studio.zoom * 100)}%`}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">ツール: {studio.activeTool}</span>
              {studio.cursorInfo && (
                <>
                  <span className="hidden shrink-0 text-[var(--text-muted)] md:inline">|</span>
                  <span className="hidden shrink-0 md:inline">
                    X:{studio.cursorInfo.x} Y:{studio.cursorInfo.y} RGBA(
                    {studio.cursorInfo.rgba.join(",")})
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span className="shrink-0">
                {studio.timeline
                  ? `${studio.timeline.width} × ${studio.timeline.height} · ${studio.timeline.fps}fps`
                  : "—"}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                総尺:{" "}
                {studio.timeline
                  ? formatTimecode(studio.timeline.totalDurationMs, studio.timeline.fps)
                  : "00:00:00:00"}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                ミックス: {audioMixPresetLabel(studio.timeline?.activeMixPreset ?? "full_mix")}
              </span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 truncate">
          <span
            className={`truncate ${
              studio.lastError ? "text-[var(--status-danger)]" : "text-[var(--text-muted)]"
            }`}
          >
            {studio.statusMessage}
          </span>
          {recovery.lastAutosavedAtIso && studio.isDirty && (
            <>
              <span className="text-[var(--text-muted)]">·</span>
              <span
                data-testid="footer-autosave-indicator"
                title={`自動保存ドラフト更新: ${formatDraftClockLabel(recovery.lastAutosavedAtIso)}`}
                className="shrink-0 text-[var(--status-ok)]"
              >
                自動保存 {formatDraftClockLabel(recovery.lastAutosavedAtIso).slice(0, 5)}
              </span>
            </>
          )}
          <span className="text-[var(--text-muted)]">·</span>
          <span className="text-[var(--text-secondary)]">rev.{studio.project?.revision ?? 0}</span>
        </div>
      </footer>

      <ExportModal studio={studio} />
      <StudioOverlays studio={studio} />
    </div>
  );
}
