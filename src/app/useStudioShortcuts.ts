import { useEffect, useLayoutEffect, useRef } from "react";
import {
  getRecoveryState,
  recoveryStoreActions,
  runWithUnsavedGuard,
} from "../features/recovery/recoveryStore";
import type { StudioStateController } from "./useStudioState";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface ShortcutKeyboardEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  target: EventTarget | null;
  preventDefault(): void;
  stopImmediatePropagation?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function isShortcutsHelpKey(event: ShortcutKeyboardEventLike): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  return event.key === "?" || (event.code === "Slash" && event.shiftKey);
}

export function handleStudioPriorityShortcutKeyDown(
  event: ShortcutKeyboardEventLike,
  studio: StudioStateController,
): boolean {
  if (isEditableTarget(event.target)) return false;

  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  const recovery = getRecoveryState();

  if (event.key === "Escape") {
    if (recovery.pendingGuard) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      recoveryStoreActions.cancelUnsavedGuard();
      return true;
    }
    if (recovery.shortcutsModalOpen) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      recoveryStoreActions.setShortcutsModalOpen(false);
      return true;
    }
    return false;
  }

  if (isShortcutsHelpKey(event)) {
    if (recovery.pendingGuard) return false;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    recoveryStoreActions.toggleShortcutsModal();
    return true;
  }

  if (recovery.pendingGuard || recovery.shortcutsModalOpen) {
    return false;
  }

  // Open project (.sht) with unsaved-changes safety guard
  if (mod && !event.shiftKey && !event.altKey && key === "o") {
    event.preventDefault();
    event.stopImmediatePropagation?.();
    runWithUnsavedGuard({
      isDirty: studio.isDirty,
      kind: "open_project",
      projectName: studio.project?.name,
      onSave: () => studio.saveCurrentProject(),
      onProceed: () => studio.openExistingProject(),
    });
    return true;
  }

  return false;
}

export function handleStudioShortcutKeyDown(
  event: ShortcutKeyboardEventLike,
  studio: StudioStateController,
): boolean {
  if (event.defaultPrevented) return false;
  if (isEditableTarget(event.target)) return false;

  if (handleStudioPriorityShortcutKeyDown(event, studio)) {
    return true;
  }

  const recovery = getRecoveryState();
  if (recovery.pendingGuard || recovery.shortcutsModalOpen) {
    return false;
  }

  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();

  // Workspace switching: Ctrl+1 / Ctrl+2
  if (event.ctrlKey && !event.metaKey && event.key === "1") {
    event.preventDefault();
    void studio.switchWorkspace("photo");
    return true;
  }
  if (event.ctrlKey && !event.metaKey && event.key === "2") {
    event.preventDefault();
    void studio.switchWorkspace("timeline");
    return true;
  }

  // Undo / Redo
  if (mod && key === "z") {
    event.preventDefault();
    if (event.shiftKey) {
      void studio.redo();
    } else {
      void studio.undo();
    }
    return true;
  }
  if (mod && key === "y") {
    event.preventDefault();
    void studio.redo();
    return true;
  }

  // Save / Export
  if (mod && !event.shiftKey && key === "s") {
    event.preventDefault();
    void studio.saveCurrentProject();
    return true;
  }
  if (mod && key === "e") {
    event.preventDefault();
    studio.setExportModalOpen(true);
    return true;
  }

  // Zoom shortcuts
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    if (studio.workspace === "photo") {
      studio.zoomIn();
    } else {
      studio.setTimelineZoom(Math.min(4, Number((studio.timelineZoom * 1.25).toFixed(2))));
    }
    return true;
  }
  if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    if (studio.workspace === "photo") {
      studio.zoomOut();
    } else {
      studio.setTimelineZoom(Math.max(0.5, Number((studio.timelineZoom / 1.25).toFixed(2))));
    }
    return true;
  }
  if (mod && event.key === "0") {
    event.preventDefault();
    studio.zoomFit();
    return true;
  }
  if (mod && event.key === "1") {
    event.preventDefault();
    studio.zoomActual();
    return true;
  }

  // Before / After compare hold (`\`)
  if (event.key === "\\") {
    event.preventDefault();
    studio.setCompareBefore(true);
    return true;
  }

  // Dock collapse (`Tab`)
  if (event.key === "Tab") {
    event.preventDefault();
    studio.setDocksHidden(!studio.docksHidden);
    return true;
  }

  if (event.key === "Escape") {
    studio.setExportModalOpen(false);
    return true;
  }

  // Space: Timeline playback only (Photo temporary pan is handled exclusively by PhotoViewport
  // so holding Space never locks studio.activeTool permanently to "hand")
  if (event.code === "Space") {
    event.preventDefault();
    if (studio.workspace === "timeline" && !event.repeat) {
      studio.togglePlayback();
    }
    return true;
  }

  // Workspace-specific single keys
  if (studio.workspace === "photo") {
    if (key === "v") {
      studio.setActiveTool("select");
      return true;
    }
    if (key === "c") {
      studio.setActiveTool("crop");
      return true;
    }
    if (key === "h") {
      studio.setActiveTool("hand");
      return true;
    }
    if (key === "z") {
      studio.setActiveTool("zoom");
      return true;
    }
    if (key === "t") {
      studio.setActiveTool("text");
      return true;
    }
    if (key === "i") {
      studio.setActiveTool("eyedropper");
      return true;
    }
  } else {
    if (key === "v") {
      studio.setTimelineTool("select");
      return true;
    }
    if (key === "b") {
      studio.setTimelineTool("blade");
      return true;
    }
    if (key === "s") {
      studio.setSnapEnabled(!studio.snapEnabled);
      return true;
    }
    if (event.key === "," || event.key === "ArrowLeft") {
      event.preventDefault();
      studio.stepFrames(event.shiftKey ? -10 : -1);
      return true;
    }
    if (event.key === "." || event.key === "ArrowRight") {
      event.preventDefault();
      studio.stepFrames(event.shiftKey ? 10 : 1);
      return true;
    }
    if (event.key === "Home") {
      event.preventDefault();
      studio.setPlayheadMs(0);
      return true;
    }
    if (event.key === "End" && studio.timeline) {
      event.preventDefault();
      studio.setPlayheadMs(studio.timeline.totalDurationMs);
      return true;
    }
  }

  return false;
}

export function useStudioShortcuts(studio: StudioStateController): void {
  const studioRef = useRef(studio);
  studioRef.current = studio;

  // Register capture-phase guards synchronously on mount so Cmd/Ctrl+O, `?`, and overlay Escape
  // run ahead of unguarded listeners registered in useEffect.
  useIsomorphicLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      handleStudioPriorityShortcutKeyDown(event, studioRef.current);
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      handleStudioShortcutKeyDown(event, studioRef.current);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "\\") {
        studioRef.current.setCompareBefore(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);
}
