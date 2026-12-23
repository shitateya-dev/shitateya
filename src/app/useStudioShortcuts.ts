import { useEffect, useLayoutEffect, useRef } from "react";
import {
  getRecoveryState,
  recoveryStoreActions,
  runWithUnsavedGuard,
} from "../features/recovery/recoveryStore";
import type { StudioStateController, StudioWorkspaceMode } from "./useStudioState";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const activeModalEscapeHandlers: Array<() => void> = [];

export function registerModalEscapeHandler(onEscape: () => void): () => void {
  activeModalEscapeHandlers.push(onEscape);
  return () => {
    const idx = activeModalEscapeHandlers.lastIndexOf(onEscape);
    if (idx >= 0) {
      activeModalEscapeHandlers.splice(idx, 1);
    }
  };
}

export function hasActiveModalEscapeHandler(): boolean {
  return activeModalEscapeHandlers.length > 0;
}

export function invokeTopModalEscapeHandler(): boolean {
  const top = activeModalEscapeHandlers[activeModalEscapeHandlers.length - 1];
  if (!top) return false;
  top();
  return true;
}

export interface ShortcutKeyboardEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
  defaultPrevented?: boolean;
  target: EventTarget | null;
  preventDefault(): void;
  stopImmediatePropagation?: () => void;
}

/**
 * Checks whether a native KeyboardEvent or React SyntheticEvent belongs to an active
 * IME composition session (including Safari/WebKit/Tauri `keyCode === 229` events).
 */
export function isImeComposingKeyEvent(event: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}): boolean {
  return Boolean(
    event.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.isComposing ||
      event.nativeEvent?.keyCode === 229,
  );
}

export interface StudioShortcutOptions {
  activeStudioMode?: StudioWorkspaceMode;
  modalOpen?: boolean;
  onSelectStudioMode?: (mode: StudioWorkspaceMode) => void;
  onCloseModal?: () => boolean;
}

function isSelectTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  return target.tagName === "SELECT";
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

export function isStudioBlockingModalOpen(
  studio: Pick<StudioStateController, "exportModalOpen">,
  options?: Pick<StudioShortcutOptions, "modalOpen">,
): boolean {
  const recovery = getRecoveryState();
  return Boolean(
    recovery.pendingGuard ||
      recovery.shortcutsModalOpen ||
      studio.exportModalOpen ||
      options?.modalOpen ||
      hasActiveModalEscapeHandler(),
  );
}

function resolveEffectiveStudioMode(
  studio: Pick<StudioStateController, "workspace" | "activeStudioMode">,
  options?: Pick<StudioShortcutOptions, "activeStudioMode">,
): StudioWorkspaceMode {
  return options?.activeStudioMode ?? studio.activeStudioMode ?? studio.workspace;
}

function matchWorkspaceSwitchDigit(event: ShortcutKeyboardEventLike): StudioWorkspaceMode | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.code === "Digit1" || event.key === "1") return "photo";
  if (event.code === "Digit2" || event.key === "2") return "timeline";
  if (event.code === "Digit3" || event.key === "3") return "audio";
  if (event.code === "Digit4" || event.key === "4") return "scene3d";
  if (event.code === "Digit5" || event.key === "5") return "storyboard";
  if (event.code === "Digit6" || event.key === "6") return "bible";
  return null;
}

export function handleStudioPriorityShortcutKeyDown(
  event: ShortcutKeyboardEventLike,
  studio: StudioStateController,
  options?: StudioShortcutOptions,
): boolean {
  if (isImeComposingKeyEvent(event)) return false;
  if (event.key !== "Escape" && isEditableTarget(event.target)) return false;

  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  const recovery = getRecoveryState();

  if (event.key === "Escape") {
    if (isSelectTarget(event.target)) {
      return false;
    }
    if (isEditableTarget(event.target) && !hasActiveModalEscapeHandler()) {
      return false;
    }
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
    if (invokeTopModalEscapeHandler()) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      return true;
    }
    if (options?.modalOpen && options.onCloseModal?.()) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      return true;
    }
    if (studio.exportModalOpen) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      studio.setExportModalOpen(false);
      return true;
    }
    return false;
  }

  if (isShortcutsHelpKey(event)) {
    if (
      recovery.pendingGuard ||
      studio.exportModalOpen ||
      options?.modalOpen ||
      hasActiveModalEscapeHandler()
    ) {
      return false;
    }
    event.preventDefault();
    event.stopImmediatePropagation?.();
    recoveryStoreActions.toggleShortcutsModal();
    return true;
  }

  if (isStudioBlockingModalOpen(studio, options)) {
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
  options?: StudioShortcutOptions,
): boolean {
  if (event.defaultPrevented || isImeComposingKeyEvent(event)) return false;
  if (isEditableTarget(event.target)) return false;

  if (handleStudioPriorityShortcutKeyDown(event, studio, options)) {
    return true;
  }

  if (isStudioBlockingModalOpen(studio, options)) {
    return false;
  }

  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  const effectiveMode = resolveEffectiveStudioMode(studio, options);

  // Conflict-free 4-workspace switching across macOS / Windows / Linux: Alt+1..4
  const nextWorkspaceMode = matchWorkspaceSwitchDigit(event);
  if (nextWorkspaceMode) {
    if (options?.onSelectStudioMode) {
      event.preventDefault();
      options.onSelectStudioMode(nextWorkspaceMode);
      return true;
    }
    if (nextWorkspaceMode === "photo" || nextWorkspaceMode === "timeline") {
      event.preventDefault();
      void studio.switchWorkspace(nextWorkspaceMode);
      return true;
    }
  }

  // Undo / Redo
  if (mod && !event.altKey && key === "z") {
    event.preventDefault();
    if (event.shiftKey) {
      void studio.redo();
    } else {
      void studio.undo();
    }
    return true;
  }
  if (mod && !event.altKey && key === "y") {
    event.preventDefault();
    void studio.redo();
    return true;
  }

  // Save / Export
  if (mod && !event.shiftKey && !event.altKey && key === "s") {
    event.preventDefault();
    void studio.saveCurrentProject();
    return true;
  }
  if (mod && !event.altKey && key === "e") {
    event.preventDefault();
    studio.setExportModalOpen(true);
    return true;
  }

  // Strictly isolate Photo/Timeline shortcuts so Audio / 3D / Storyboard / World Bible workspaces
  // never trigger hidden Photo tools, zoom, or background Timeline playback/edits.
  if (
    effectiveMode === "audio" ||
    effectiveMode === "scene3d" ||
    effectiveMode === "storyboard" ||
    effectiveMode === "bible"
  ) {
    return false;
  }

  // Zoom shortcuts (Photo / Timeline only)
  if (!mod && !event.altKey && (event.key === "+" || event.key === "=")) {
    event.preventDefault();
    if (effectiveMode === "photo") {
      studio.zoomIn();
    } else {
      studio.setTimelineZoom(Math.min(4, Number((studio.timelineZoom * 1.25).toFixed(2))));
    }
    return true;
  }
  if (!mod && !event.altKey && (event.key === "-" || event.key === "_")) {
    event.preventDefault();
    if (effectiveMode === "photo") {
      studio.zoomOut();
    } else {
      studio.setTimelineZoom(Math.max(0.5, Number((studio.timelineZoom / 1.25).toFixed(2))));
    }
    return true;
  }
  if (effectiveMode === "photo" && mod && !event.altKey && !event.shiftKey && event.key === "0") {
    event.preventDefault();
    studio.zoomFit();
    return true;
  }
  if (effectiveMode === "photo" && mod && !event.altKey && !event.shiftKey && event.key === "1") {
    event.preventDefault();
    studio.zoomActual();
    return true;
  }

  // Before / After compare hold (`\`) — Photo only
  if (effectiveMode === "photo" && !mod && !event.altKey && event.key === "\\") {
    event.preventDefault();
    studio.setCompareBefore(true);
    return true;
  }

  // Dock collapse (`Tab`) — Photo only
  if (effectiveMode === "photo" && !mod && !event.altKey && event.key === "Tab") {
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
  if (event.code === "Space" && !mod && !event.altKey) {
    event.preventDefault();
    if (effectiveMode === "timeline" && !event.repeat) {
      studio.togglePlayback();
    }
    return true;
  }

  // Workspace-specific single keys (ignore modifier chords)
  if (mod || event.altKey) {
    return false;
  }

  if (effectiveMode === "photo") {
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
  } else if (effectiveMode === "timeline") {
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

export function useStudioShortcuts(
  studio: StudioStateController,
  options?: StudioShortcutOptions,
): void {
  const studioRef = useRef(studio);
  studioRef.current = studio;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Register capture-phase guards synchronously on mount so Cmd/Ctrl+O, `?`, and overlay Escape
  // run ahead of unguarded listeners registered in useEffect.
  useIsomorphicLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      handleStudioPriorityShortcutKeyDown(event, studioRef.current, optionsRef.current);
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      handleStudioShortcutKeyDown(event, studioRef.current, optionsRef.current);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "\\" && studioRef.current.compareBefore) {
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
