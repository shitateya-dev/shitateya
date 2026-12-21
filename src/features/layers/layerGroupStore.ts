import { useCallback, useSyncExternalStore } from "react";
import type { LayerDto_Serialize } from "../../generated/bindings";

export interface LayerGroupRecord {
  id: string;
  name: string;
  collapsed: boolean;
  visible: boolean;
  opacity: number;
  layerIds: string[];
}

export interface ProjectLayerGroupState {
  groups: LayerGroupRecord[];
  clippedToBelow: Record<string, boolean>;
}

export type LayerHierarchyDisplayItem =
  | {
      kind: "group";
      group: LayerGroupRecord;
      memberCount: number;
      visibleMemberCount: number;
    }
  | {
      kind: "layer";
      layer: LayerDto_Serialize;
      group: LayerGroupRecord | null;
      indented: boolean;
      clippedToBelow: boolean;
      clipBaseLayerId: string | null;
      effectivelyVisible: boolean;
    };

const EMPTY_PROJECT_STATE: ProjectLayerGroupState = Object.freeze({
  groups: [],
  clippedToBelow: {},
});

let projectStates: Record<string, ProjectLayerGroupState> = {};
let groupCounter = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Number(Math.max(0, Math.min(1, value)).toFixed(2));
}

function cloneProjectState(source: ProjectLayerGroupState): ProjectLayerGroupState {
  return {
    groups: source.groups.map((g) => ({
      ...g,
      layerIds: [...g.layerIds],
    })),
    clippedToBelow: { ...source.clippedToBelow },
  };
}

function updateProjectState(
  projectId: string,
  updater: (prev: ProjectLayerGroupState) => ProjectLayerGroupState,
): ProjectLayerGroupState {
  const prev = projectStates[projectId] ?? EMPTY_PROJECT_STATE;
  const next = updater(cloneProjectState(prev));
  projectStates = {
    ...projectStates,
    [projectId]: next,
  };
  emit();
  return next;
}

export function getProjectLayerGroupState(
  projectId: string | null | undefined,
): ProjectLayerGroupState {
  if (!projectId) return EMPTY_PROJECT_STATE;
  return projectStates[projectId] ?? EMPTY_PROJECT_STATE;
}

export function useLayerGroupState(projectId: string | null | undefined): ProjectLayerGroupState {
  const getSnapshot = useCallback(() => getProjectLayerGroupState(projectId), [projectId]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function findLayerGroup(
  state: ProjectLayerGroupState,
  layerId: string,
): LayerGroupRecord | null {
  for (const group of state.groups) {
    if (group.layerIds.includes(layerId)) {
      return group;
    }
  }
  return null;
}

export function isLayerClippedToBelow(state: ProjectLayerGroupState, layerId: string): boolean {
  return Boolean(state.clippedToBelow[layerId]);
}

export function isLayerEffectivelyVisible(
  layer: Pick<LayerDto_Serialize, "id" | "visible">,
  state: ProjectLayerGroupState,
): boolean {
  if (!layer.visible) return false;
  const group = findLayerGroup(state, layer.id);
  return group ? group.visible : true;
}

/**
 * Resolves the underlying base layer ID for a layer whose clipping mask is active.
 * Walks downward through consecutive clipped layers (Photoshop clipping stack rule).
 * Returns `null` when the layer is not clipped or has no layer below it.
 */
export function resolveClippingBaseLayerId(
  layersBottomToTop: readonly Pick<LayerDto_Serialize, "id">[],
  layerId: string,
  clippedToBelow: Readonly<Record<string, boolean>>,
): string | null {
  if (!clippedToBelow[layerId]) return null;
  const startIndex = layersBottomToTop.findIndex((item) => item.id === layerId);
  if (startIndex <= 0) return null;

  for (let i = startIndex - 1; i >= 0; i -= 1) {
    const candidate = layersBottomToTop[i];
    if (!clippedToBelow[candidate.id]) {
      return candidate.id;
    }
  }
  return layersBottomToTop[0]?.id ?? null;
}

/**
 * Builds the flat display list of group headers and layer rows (top-most first)
 * for `LayersPanel`, respecting group collapse state and clipping mask indicators.
 */
export function buildLayerHierarchyDisplayItems(
  displayLayersTopFirst: readonly LayerDto_Serialize[],
  allLayersBottomToTop: readonly LayerDto_Serialize[],
  state: ProjectLayerGroupState,
  options: { isFilterActive?: boolean } = {},
): LayerHierarchyDisplayItem[] {
  const isFilterActive = Boolean(options.isFilterActive);
  const groupByLayerId = new Map<string, LayerGroupRecord>();
  for (const group of state.groups) {
    for (const lid of group.layerIds) {
      if (!groupByLayerId.has(lid)) {
        groupByLayerId.set(lid, group);
      }
    }
  }

  const allLayerIdSet = new Set(allLayersBottomToTop.map((layer) => layer.id));
  const membersByGroupId = new Map<string, LayerDto_Serialize[]>();
  for (const group of state.groups) {
    membersByGroupId.set(group.id, []);
  }
  for (const layer of displayLayersTopFirst) {
    const group = groupByLayerId.get(layer.id);
    if (group) {
      membersByGroupId.get(group.id)?.push(layer);
    }
  }

  const emittedGroupIds = new Set<string>();
  const items: LayerHierarchyDisplayItem[] = [];

  const pushLayerItem = (layer: LayerDto_Serialize, group: LayerGroupRecord | null) => {
    const clipped = isLayerClippedToBelow(state, layer.id);
    const clipBaseLayerId = clipped
      ? resolveClippingBaseLayerId(allLayersBottomToTop, layer.id, state.clippedToBelow)
      : null;
    items.push({
      kind: "layer",
      layer,
      group,
      indented: group !== null,
      clippedToBelow: clipped,
      clipBaseLayerId,
      effectivelyVisible: layer.visible && (group ? group.visible : true),
    });
  };

  // Emit empty groups at the top when no search/kind filter is active so newly created folders are immediately visible
  if (!isFilterActive) {
    for (const group of state.groups) {
      const existingMembers = group.layerIds.filter((lid) => allLayerIdSet.has(lid));
      if (existingMembers.length === 0) {
        emittedGroupIds.add(group.id);
        items.push({
          kind: "group",
          group,
          memberCount: 0,
          visibleMemberCount: 0,
        });
      }
    }
  }

  for (const layer of displayLayersTopFirst) {
    const group = groupByLayerId.get(layer.id) ?? null;
    if (!group) {
      pushLayerItem(layer, null);
      continue;
    }

    if (emittedGroupIds.has(group.id)) {
      continue;
    }
    emittedGroupIds.add(group.id);

    const visibleMembers = membersByGroupId.get(group.id) ?? [];
    const totalMembers = group.layerIds.filter((lid) => allLayerIdSet.has(lid)).length;

    items.push({
      kind: "group",
      group,
      memberCount: totalMembers,
      visibleMemberCount: visibleMembers.length,
    });

    if (!group.collapsed || isFilterActive) {
      for (const memberLayer of visibleMembers) {
        pushLayerItem(memberLayer, group);
      }
    }
  }

  return items;
}

export const layerGroupActions = {
  createGroup(
    projectId: string,
    options: { name?: string; layerIds?: readonly string[]; id?: string } = {},
  ): LayerGroupRecord {
    let created: LayerGroupRecord | null = null;
    updateProjectState(projectId, (prev) => {
      groupCounter += 1;
      const id = options.id ?? `layer_group_${groupCounter}`;
      const defaultName = `グループ ${prev.groups.length + 1}`;
      const trimmedName = options.name?.trim();
      const name = trimmedName && trimmedName.length > 0 ? trimmedName : defaultName;

      const requestedIds = Array.from(new Set(options.layerIds ?? []));
      const requestedSet = new Set(requestedIds);

      // Ensure each layer belongs to at most one group
      const cleanedGroups = prev.groups.map((group) => ({
        ...group,
        layerIds: group.layerIds.filter((lid) => !requestedSet.has(lid)),
      }));

      const nextGroup: LayerGroupRecord = {
        id,
        name,
        collapsed: false,
        visible: true,
        opacity: 1,
        layerIds: requestedIds,
      };
      created = nextGroup;

      return {
        ...prev,
        groups: [nextGroup, ...cleanedGroups],
      };
    });

    return (
      created ?? {
        id: options.id ?? `layer_group_${groupCounter}`,
        name: options.name?.trim() || "グループ 1",
        collapsed: false,
        visible: true,
        opacity: 1,
        layerIds: [],
      }
    );
  },

  removeGroup(projectId: string, groupId: string): void {
    updateProjectState(projectId, (prev) => ({
      ...prev,
      groups: prev.groups.filter((group) => group.id !== groupId),
    }));
  },

  renameGroup(projectId: string, groupId: string, nextName: string): void {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    updateProjectState(projectId, (prev) => ({
      ...prev,
      groups: prev.groups.map((group) =>
        group.id === groupId ? { ...group, name: trimmed } : group,
      ),
    }));
  },

  toggleGroupCollapsed(projectId: string, groupId: string, collapsed?: boolean): boolean {
    let nextCollapsed = false;
    updateProjectState(projectId, (prev) => ({
      ...prev,
      groups: prev.groups.map((group) => {
        if (group.id !== groupId) return group;
        nextCollapsed = collapsed !== undefined ? collapsed : !group.collapsed;
        return { ...group, collapsed: nextCollapsed };
      }),
    }));
    return nextCollapsed;
  },

  toggleGroupVisibility(projectId: string, groupId: string, visible?: boolean): boolean {
    let nextVisible = true;
    updateProjectState(projectId, (prev) => ({
      ...prev,
      groups: prev.groups.map((group) => {
        if (group.id !== groupId) return group;
        nextVisible = visible !== undefined ? visible : !group.visible;
        return { ...group, visible: nextVisible };
      }),
    }));
    return nextVisible;
  },

  setGroupOpacity(projectId: string, groupId: string, opacity: number): void {
    const clamped = clampOpacity(opacity);
    updateProjectState(projectId, (prev) => ({
      ...prev,
      groups: prev.groups.map((group) =>
        group.id === groupId ? { ...group, opacity: clamped } : group,
      ),
    }));
  },

  assignLayerToGroup(projectId: string, layerId: string, groupId: string | null): void {
    updateProjectState(projectId, (prev) => {
      const stripped = prev.groups.map((group) => ({
        ...group,
        layerIds: group.layerIds.filter((lid) => lid !== layerId),
      }));
      if (!groupId) {
        return { ...prev, groups: stripped };
      }
      return {
        ...prev,
        groups: stripped.map((group) =>
          group.id === groupId ? { ...group, layerIds: [...group.layerIds, layerId] } : group,
        ),
      };
    });
  },

  removeLayerFromGroup(projectId: string, layerId: string): void {
    layerGroupActions.assignLayerToGroup(projectId, layerId, null);
  },

  toggleClippingMask(projectId: string, layerId: string, clipped?: boolean): boolean {
    let nextClipped = false;
    updateProjectState(projectId, (prev) => {
      const current = Boolean(prev.clippedToBelow[layerId]);
      nextClipped = clipped !== undefined ? clipped : !current;
      return {
        ...prev,
        clippedToBelow: {
          ...prev.clippedToBelow,
          [layerId]: nextClipped,
        },
      };
    });
    return nextClipped;
  },

  setLayerClippedToBelow(projectId: string, layerId: string, clipped: boolean): void {
    layerGroupActions.toggleClippingMask(projectId, layerId, clipped);
  },

  serializeProjectState(projectId: string): string {
    return JSON.stringify(getProjectLayerGroupState(projectId));
  },

  hydrateProjectState(projectId: string, serializedJson: string): ProjectLayerGroupState {
    try {
      const parsed = JSON.parse(serializedJson) as Partial<ProjectLayerGroupState>;
      const safeGroups: LayerGroupRecord[] = Array.isArray(parsed.groups)
        ? parsed.groups
            .filter(
              (g): g is LayerGroupRecord =>
                typeof g === "object" &&
                g !== null &&
                typeof g.id === "string" &&
                typeof g.name === "string",
            )
            .map((g) => ({
              id: g.id,
              name: g.name,
              collapsed: Boolean(g.collapsed),
              visible: g.visible !== undefined ? Boolean(g.visible) : true,
              opacity: clampOpacity(typeof g.opacity === "number" ? g.opacity : 1),
              layerIds: Array.isArray(g.layerIds)
                ? Array.from(
                    new Set(g.layerIds.filter((id): id is string => typeof id === "string")),
                  )
                : [],
            }))
        : [];
      const safeClipped: Record<string, boolean> = {};
      if (parsed.clippedToBelow && typeof parsed.clippedToBelow === "object") {
        for (const [key, val] of Object.entries(parsed.clippedToBelow)) {
          safeClipped[key] = Boolean(val);
        }
      }
      return updateProjectState(projectId, () => ({
        groups: safeGroups,
        clippedToBelow: safeClipped,
      }));
    } catch {
      return getProjectLayerGroupState(projectId);
    }
  },

  resetLayerGroupStore(projectId?: string): void {
    if (projectId) {
      const next = { ...projectStates };
      delete next[projectId];
      projectStates = next;
    } else {
      projectStates = {};
      groupCounter = 0;
    }
    emit();
  },
};
