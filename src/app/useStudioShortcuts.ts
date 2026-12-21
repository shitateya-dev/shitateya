import { useEffect } from "react";
import type { StudioStateController } from "./useStudioState";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function useStudioShortcuts(studio: StudioStateController): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;

      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      // Workspace switching: Ctrl+1 / Ctrl+2
      if (event.ctrlKey && !event.metaKey && event.key === "1") {
        event.preventDefault();
        void studio.switchWorkspace("photo");
        return;
      }
      if (event.ctrlKey && !event.metaKey && event.key === "2") {
        event.preventDefault();
        void studio.switchWorkspace("timeline");
        return;
      }

      // Undo / Redo
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          void studio.redo();
        } else {
          void studio.undo();
        }
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        void studio.redo();
        return;
      }

      // Save / Export
      if (mod && key === "s") {
        event.preventDefault();
        void studio.saveCurrentProject();
        return;
      }
      if (mod && key === "e") {
        event.preventDefault();
        studio.setExportModalOpen(true);
        return;
      }

      // Zoom shortcuts
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        if (studio.workspace === "photo") {
          studio.zoomIn();
        } else {
          studio.setTimelineZoom(Math.min(4, Number((studio.timelineZoom * 1.25).toFixed(2))));
        }
        return;
      }
      if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        if (studio.workspace === "photo") {
          studio.zoomOut();
        } else {
          studio.setTimelineZoom(Math.max(0.5, Number((studio.timelineZoom / 1.25).toFixed(2))));
        }
        return;
      }
      if (mod && event.key === "0") {
        event.preventDefault();
        studio.zoomFit();
        return;
      }
      if (mod && event.key === "1") {
        event.preventDefault();
        studio.zoomActual();
        return;
      }

      // Before / After compare hold (`\`)
      if (event.key === "\\") {
        event.preventDefault();
        studio.setCompareBefore(true);
        return;
      }

      // Dock collapse (`Tab`)
      if (event.key === "Tab") {
        event.preventDefault();
        studio.setDocksHidden(!studio.docksHidden);
        return;
      }

      if (event.key === "Escape") {
        studio.setExportModalOpen(false);
        return;
      }

      // Space: Timeline playback / Photo temporary pan
      if (event.code === "Space") {
        event.preventDefault();
        if (studio.workspace === "timeline") {
          studio.togglePlayback();
        } else {
          studio.setActiveTool("hand");
        }
        return;
      }

      // Workspace-specific single keys
      if (studio.workspace === "photo") {
        if (key === "v") {
          studio.setActiveTool("select");
        } else if (key === "c") {
          studio.setActiveTool("crop");
        } else if (key === "h") {
          studio.setActiveTool("hand");
        } else if (key === "z") {
          studio.setActiveTool("zoom");
        } else if (key === "t") {
          studio.setActiveTool("text");
        } else if (key === "i") {
          studio.setActiveTool("eyedropper");
        }
      } else {
        if (key === "v") {
          studio.setTimelineTool("select");
        } else if (key === "b") {
          studio.setTimelineTool("blade");
        } else if (key === "s") {
          studio.setSnapEnabled(!studio.snapEnabled);
        } else if (event.key === "," || event.key === "ArrowLeft") {
          event.preventDefault();
          studio.stepFrames(event.shiftKey ? -10 : -1);
        } else if (event.key === "." || event.key === "ArrowRight") {
          event.preventDefault();
          studio.stepFrames(event.shiftKey ? 10 : 1);
        } else if (event.key === "Home") {
          event.preventDefault();
          studio.setPlayheadMs(0);
        } else if (event.key === "End" && studio.timeline) {
          event.preventDefault();
          studio.setPlayheadMs(studio.timeline.totalDurationMs);
        }
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "\\") {
        studio.setCompareBefore(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [studio]);
}
