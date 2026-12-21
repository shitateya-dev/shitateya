import { FolderOpen, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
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
  const [compactPhotoTab, setCompactPhotoTab] = useState<"adjust" | "layers">("adjust");

  const isCompact = studio.density === "compact";
  const rightDockWidthClass =
    studio.density === "desktop"
      ? "w-[300px]"
      : studio.density === "laptop"
        ? "w-[280px]"
        : "w-[256px]";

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

      {/* Main Workspace Area */}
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
          <span className="text-[var(--text-muted)]">·</span>
          <span className="text-[var(--text-secondary)]">rev.{studio.project?.revision ?? 0}</span>
        </div>
      </footer>

      <ExportModal studio={studio} />
    </div>
  );
}
