export type LayerDropEdge = "above" | "below";

/**
 * Computes the next bottom-to-top layer ID order after dropping `draggedId`
 * visually "above" (higher z-order) or "below" (lower z-order) `targetId`.
 *
 * `currentBottomToTopIds`: index 0 is bottom-most, last index is top-most.
 * Returns `null` when the drop produces no order change or references missing IDs.
 */
export function computeReorderedLayerIds(
  currentBottomToTopIds: readonly string[],
  draggedId: string,
  targetId: string,
  dropEdge: LayerDropEdge,
): string[] | null {
  if (!draggedId || !targetId || draggedId === targetId) {
    return null;
  }

  const visualOrder = [...currentBottomToTopIds].reverse();
  const fromIndex = visualOrder.indexOf(draggedId);
  const targetIndex = visualOrder.indexOf(targetId);
  if (fromIndex < 0 || targetIndex < 0) {
    return null;
  }

  visualOrder.splice(fromIndex, 1);
  const nextTargetIndex = visualOrder.indexOf(targetId);
  const insertIndex = dropEdge === "above" ? nextTargetIndex : nextTargetIndex + 1;
  visualOrder.splice(insertIndex, 0, draggedId);

  const nextBottomToTop = visualOrder.reverse();
  const isUnchanged = nextBottomToTop.every((id, index) => id === currentBottomToTopIds[index]);
  return isUnchanged ? null : nextBottomToTop;
}
