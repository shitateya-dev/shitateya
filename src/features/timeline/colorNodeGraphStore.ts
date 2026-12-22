import { useSyncExternalStore } from "react";
import {
  addSerialNode,
  applyNodeTreeTemplate,
  type ColorNodeGraphSpec,
  type ColorNodeKind,
  type ColorNodeTemplateId,
  type ColorNodeTopology,
  createDefaultColorNodeGraph,
  normalizeColorNodeGraph,
  removeNode,
  resetNode,
  type SerialCustomGradeDelta,
  selectGraphNode,
  setGraphTopology,
  setNodeBypass,
  setNodeBypassByKind,
  toggleNodeBypass,
  updateSerialNodeGrade,
} from "./colorNodeGraphEngine";

export const COLOR_NODE_GRAPH_STORAGE_KEY = "shitateya.timeline.colorNodeGraph.v1";

export interface ColorNodeGraphStoreSnapshot {
  readonly graphsByKey: Readonly<Record<string, ColorNodeGraphSpec>>;
}

const DEFAULT_PROJECT_SCOPE = "default";

/**
 * Frozen module-level default graph so `resolveClipColorNodeGraph` stays
 * referentially stable across renders when no custom graph is persisted yet.
 */
export const DEFAULT_COLOR_NODE_GRAPH: ColorNodeGraphSpec = createDefaultColorNodeGraph();

export function buildColorNodeGraphKey(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): string | null {
  const cleanClip = typeof clipId === "string" ? clipId.trim() : "";
  if (!cleanClip) return null;
  const cleanProject =
    typeof projectId === "string" && projectId.trim().length > 0
      ? projectId.trim()
      : DEFAULT_PROJECT_SCOPE;
  return `${cleanProject}::${cleanClip}`;
}

export function resolveColorNodeGraphStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

function readPersistedGraphs(): Record<string, ColorNodeGraphSpec> {
  const storage = resolveColorNodeGraphStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(COLOR_NODE_GRAPH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    const rawMap =
      record.graphsByKey && typeof record.graphsByKey === "object"
        ? (record.graphsByKey as Record<string, unknown>)
        : record;
    const restored: Record<string, ColorNodeGraphSpec> = {};
    for (const [key, entry] of Object.entries(rawMap)) {
      if (!key?.includes("::")) continue;
      restored[key] = normalizeColorNodeGraph(entry);
    }
    return restored;
  } catch {
    return {};
  }
}

function writePersistedGraphs(snapshot: ColorNodeGraphStoreSnapshot): void {
  const storage = resolveColorNodeGraphStorage();
  if (!storage) return;
  try {
    storage.setItem(
      COLOR_NODE_GRAPH_STORAGE_KEY,
      JSON.stringify({ version: 1, graphsByKey: snapshot.graphsByKey }),
    );
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function clearPersistedGraphs(): void {
  const storage = resolveColorNodeGraphStorage();
  if (!storage) return;
  try {
    storage.removeItem(COLOR_NODE_GRAPH_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

let currentSnapshot: ColorNodeGraphStoreSnapshot = {
  graphsByKey: readPersistedGraphs(),
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(
  next: ColorNodeGraphStoreSnapshot,
  persist = true,
): ColorNodeGraphStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedGraphs(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getColorNodeGraphStoreSnapshot(): ColorNodeGraphStoreSnapshot {
  return currentSnapshot;
}

export function subscribeColorNodeGraphStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorNodeGraphStore(): ColorNodeGraphStoreSnapshot {
  return useSyncExternalStore(
    subscribeColorNodeGraphStore,
    getColorNodeGraphStoreSnapshot,
    getColorNodeGraphStoreSnapshot,
  );
}

export function resolveClipColorNodeGraph(
  snapshot: ColorNodeGraphStoreSnapshot,
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): ColorNodeGraphSpec {
  const key = buildColorNodeGraphKey(projectId, clipId);
  if (!key) return DEFAULT_COLOR_NODE_GRAPH;
  return snapshot.graphsByKey[key] ?? DEFAULT_COLOR_NODE_GRAPH;
}

function mutateClipGraph(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
  updater: (current: ColorNodeGraphSpec) => ColorNodeGraphSpec,
): ColorNodeGraphSpec {
  const key = buildColorNodeGraphKey(projectId, clipId);
  if (!key) return DEFAULT_COLOR_NODE_GRAPH;
  const current = currentSnapshot.graphsByKey[key] ?? DEFAULT_COLOR_NODE_GRAPH;
  const next = updater(current);
  if (next === current && Object.hasOwn(currentSnapshot.graphsByKey, key)) {
    return current;
  }
  commitSnapshot({
    graphsByKey: {
      ...currentSnapshot.graphsByKey,
      [key]: next,
    },
  });
  return next;
}

export const colorNodeGraphActions = {
  getClipGraph(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorNodeGraphSpec {
    return resolveClipColorNodeGraph(currentSnapshot, projectId, clipId);
  },

  setClipGraph(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    graph: ColorNodeGraphSpec,
  ): ColorNodeGraphSpec {
    const normalized = normalizeColorNodeGraph(graph);
    return mutateClipGraph(projectId, clipId, () => normalized);
  },

  selectNode(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nodeId: string,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) => selectGraphNode(current, nodeId));
  },

  toggleNodeBypass(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nodeId: string,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) => toggleNodeBypass(current, nodeId));
  },

  setNodeBypass(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nodeId: string,
    bypassed: boolean,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) =>
      setNodeBypass(current, nodeId, bypassed),
    );
  },

  setNodeBypassByKind(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: ColorNodeKind,
    bypassed: boolean,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) =>
      setNodeBypassByKind(current, kind, bypassed),
    );
  },

  addSerialNode(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    label?: string,
    initialDelta?: Partial<SerialCustomGradeDelta>,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) =>
      addSerialNode(current, label, initialDelta),
    );
  },

  removeNode(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nodeId: string,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) => removeNode(current, nodeId));
  },

  updateSerialNodeGrade(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nodeId: string,
    patch: Partial<SerialCustomGradeDelta>,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) =>
      updateSerialNodeGrade(current, nodeId, patch),
    );
  },

  setTopology(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    topology: ColorNodeTopology,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) => setGraphTopology(current, topology));
  },

  resetNode(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nodeId: string,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, (current) => resetNode(current, nodeId));
  },

  applyTemplate(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    templateId: ColorNodeTemplateId,
  ): ColorNodeGraphSpec {
    return mutateClipGraph(projectId, clipId, () => applyNodeTreeTemplate(templateId));
  },

  resetClipGraph(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorNodeGraphSpec {
    const key = buildColorNodeGraphKey(projectId, clipId);
    if (!key) return DEFAULT_COLOR_NODE_GRAPH;
    if (!Object.hasOwn(currentSnapshot.graphsByKey, key)) {
      return DEFAULT_COLOR_NODE_GRAPH;
    }
    const nextMap = { ...currentSnapshot.graphsByKey };
    delete nextMap[key];
    commitSnapshot({ graphsByKey: nextMap });
    return DEFAULT_COLOR_NODE_GRAPH;
  },

  hydrateFromStorage(): ColorNodeGraphStoreSnapshot {
    const restored = readPersistedGraphs();
    return commitSnapshot({ graphsByKey: restored }, false);
  },

  resetAll(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage !== false) {
      clearPersistedGraphs();
    }
    commitSnapshot({ graphsByKey: {} }, false);
  },
};
