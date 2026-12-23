import { clampLutIntensity, type LutGradingState } from "./LutBrowserPanel";

let sharedLutSelectionClipboard: LutGradingState | null = null;

function cloneLutSelection(state: LutGradingState): LutGradingState {
  return {
    selectedLutId: state.selectedLutId,
    intensity: clampLutIntensity(state.intensity),
    bypassed: Boolean(state.bypassed),
  };
}

export function copyLutSelectionToClipboard(state: LutGradingState): LutGradingState {
  const cloned = cloneLutSelection(state);
  sharedLutSelectionClipboard = cloned;
  return cloned;
}

export function readLutSelectionFromClipboard(): LutGradingState | null {
  return sharedLutSelectionClipboard ? cloneLutSelection(sharedLutSelectionClipboard) : null;
}

export function clearLutSelectionClipboard(): void {
  sharedLutSelectionClipboard = null;
}

export function areLutSelectionsEqual(a: LutGradingState, b: LutGradingState): boolean {
  return countLutSelectionDiff(a, b) === 0;
}

export function countLutSelectionDiff(a: LutGradingState, b: LutGradingState): number {
  let diff = 0;
  if (a.selectedLutId !== b.selectedLutId) diff += 1;
  if (Math.abs(clampLutIntensity(a.intensity) - clampLutIntensity(b.intensity)) >= 0.005) {
    diff += 1;
  }
  if (Boolean(a.bypassed) !== Boolean(b.bypassed)) diff += 1;
  return diff;
}
