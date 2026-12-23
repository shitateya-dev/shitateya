import {
  COLOR_NODE_TEMPLATES,
  type ColorNodeGraphSpec,
  type ColorNodeKind,
  type ColorNodeTopology,
  type ColorPipelineNode,
  cloneColorNodeGraph,
  cloneColorNodeGraphWithFreshIds,
  getColorNodeKindDefaultLabel,
  MAX_COLOR_PIPELINE_NODES,
  normalizeColorNodeGraph,
  normalizeSerialCustomGradeDelta,
} from "./colorNodeGraphEngine";

export const COLOR_NODE_PRESETS_STORAGE_KEY = "shitateya.colorNodePresets.v1";
export const COLOR_NODE_FAVORITES_STORAGE_KEY = "shitateya.colorNodeFavoriteIds.v1";
export const COLOR_NODE_PACK_FORMAT = "shitateya-color-node-presets";
export const COLOR_NODE_PACK_VERSION = 1;

const VALID_NODE_KINDS: ReadonlySet<string> = new Set<ColorNodeKind>([
  "primary",
  "hsl_qualifier",
  "power_window",
  "lut_film",
  "serial_custom",
]);

export interface ColorNodeCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly graph: ColorNodeGraphSpec;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ColorNodePresetState {
  readonly presets: readonly ColorNodeCustomPreset[];
  readonly favoriteIds: readonly string[];
}

export type ColorNodeDuplicateMode = "skip" | "rename" | "overwrite";

export type SaveColorNodePresetResult =
  | {
      readonly ok: true;
      readonly state: ColorNodePresetState;
      readonly preset: ColorNodeCustomPreset;
    }
  | { readonly ok: false; readonly error: string };

export type ExportColorNodePackResult =
  | {
      readonly ok: true;
      readonly json: string;
      readonly count: number;
    }
  | { readonly ok: false; readonly error: string };

export interface ImportColorNodePackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly truncatedNodes: number;
  readonly state: ColorNodePresetState;
}

let nextPresetSeq = 1;
let sharedClipboardGraph: ColorNodeGraphSpec | null = null;
const clipboardListeners = new Set<() => void>();

function generatePresetId(): string {
  const seq = nextPresetSeq;
  nextPresetSeq += 1;
  return `cng_${Date.now().toString(36)}_${seq}`;
}

export function normalizeColorNodePresetNameKey(name: string): string {
  return name.trim().toLocaleLowerCase("ja");
}

const BUILTIN_TEMPLATE_NAME_KEYS: ReadonlySet<string> = new Set(
  COLOR_NODE_TEMPLATES.flatMap((t) => [
    normalizeColorNodePresetNameKey(t.label),
    normalizeColorNodePresetNameKey(t.id),
  ]),
);

export function isBuiltinColorNodeTemplateName(name: string): boolean {
  return BUILTIN_TEMPLATE_NAME_KEYS.has(normalizeColorNodePresetNameKey(name));
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function clonePreset(preset: ColorNodeCustomPreset): ColorNodeCustomPreset {
  return {
    ...preset,
    graph: cloneColorNodeGraph(preset.graph),
  };
}

function sanitizeGraphForPreset(rawGraph: unknown): {
  graph: ColorNodeGraphSpec;
  truncatedNodes: number;
} | null {
  if (!rawGraph || typeof rawGraph !== "object" || Array.isArray(rawGraph)) {
    return null;
  }
  const obj = rawGraph as Record<string, unknown>;
  const rawNodes = obj.nodes;
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    return null;
  }

  const validRawNodes: ColorPipelineNode[] = [];
  for (const item of rawNodes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const nodeObj = item as Record<string, unknown>;
    if (typeof nodeObj.kind !== "string" || !VALID_NODE_KINDS.has(nodeObj.kind)) {
      continue;
    }
    const kind = nodeObj.kind as ColorNodeKind;
    const rawLabel = typeof nodeObj.label === "string" ? nodeObj.label.trim().slice(0, 48) : "";
    const roleHint =
      typeof nodeObj.roleHint === "string" && nodeObj.roleHint.trim().length > 0
        ? nodeObj.roleHint.trim().slice(0, 24)
        : undefined;
    validRawNodes.push({
      id: `tmp_${kind}_${validRawNodes.length + 1}`,
      kind,
      label: rawLabel || getColorNodeKindDefaultLabel(kind),
      bypassed: Boolean(nodeObj.bypassed),
      removable: kind === "serial_custom" ? true : Boolean(nodeObj.removable),
      ...(roleHint ? { roleHint } : {}),
      ...(kind === "serial_custom"
        ? { gradeDelta: normalizeSerialCustomGradeDelta(nodeObj.gradeDelta) }
        : {}),
    });
  }

  if (validRawNodes.length === 0) {
    return null;
  }

  const truncatedNodes = Math.max(0, validRawNodes.length - MAX_COLOR_PIPELINE_NODES);
  const capped = validRawNodes.slice(0, MAX_COLOR_PIPELINE_NODES);
  const topology: ColorNodeTopology = obj.topology === "parallel" ? "parallel" : "serial";
  const normalized = normalizeColorNodeGraph({
    version: 1,
    topology,
    nodes: capped,
    selectedNodeId: null,
    activeTemplateId: null,
    allBypassed: Boolean(obj.allBypassed),
  });
  return {
    graph: cloneColorNodeGraphWithFreshIds(normalized),
    truncatedNodes,
  };
}

export function createEmptyColorNodePresetState(): ColorNodePresetState {
  return { presets: [], favoriteIds: [] };
}

export function countActiveColorNodeFavorites(state: ColorNodePresetState): number {
  const valid = new Set(state.presets.map((p) => p.id));
  const seen = new Set<string>();
  let count = 0;
  for (const id of state.favoriteIds) {
    if (valid.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

export function loadColorNodePresetState(storage?: Storage | null): ColorNodePresetState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptyColorNodePresetState();

  try {
    const rawPresets = target.getItem(COLOR_NODE_PRESETS_STORAGE_KEY);
    const parsedPresets: unknown = rawPresets ? JSON.parse(rawPresets) : [];
    const presets: ColorNodeCustomPreset[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    const now = new Date().toISOString();

    if (Array.isArray(parsedPresets)) {
      for (const item of parsedPresets) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
        if (!name || isBuiltinColorNodeTemplateName(name)) continue;
        const key = normalizeColorNodePresetNameKey(name);
        if (seenNames.has(key)) continue;
        const sanitized = sanitizeGraphForPreset(rec.graph);
        if (!sanitized) continue;
        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !seenIds.has(rawId) ? rawId : generatePresetId();
        seenIds.add(id);
        seenNames.add(key);
        presets.push({
          id,
          name,
          memo: typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "",
          graph: sanitized.graph,
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawFavs = target.getItem(COLOR_NODE_FAVORITES_STORAGE_KEY);
    const parsedFavs: unknown = rawFavs ? JSON.parse(rawFavs) : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    if (Array.isArray(parsedFavs)) {
      for (const id of parsedFavs) {
        if (typeof id === "string" && seenIds.has(id) && !seenFavs.has(id)) {
          seenFavs.add(id);
          favoriteIds.push(id);
        }
      }
    }

    return { presets, favoriteIds };
  } catch {
    return createEmptyColorNodePresetState();
  }
}

export function saveColorNodePresetState(
  state: ColorNodePresetState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set(state.presets.map((p) => p.id));
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(COLOR_NODE_PRESETS_STORAGE_KEY, JSON.stringify(state.presets));
    target.setItem(COLOR_NODE_FAVORITES_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // Ignore storage quota / restricted environment errors cleanly.
  }
}

export function saveColorNodePreset(
  state: ColorNodePresetState,
  input: {
    name: string;
    memo?: string;
    graph: ColorNodeGraphSpec;
  },
): SaveColorNodePresetResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "構成名を入力してください" };
  }
  if (isBuiltinColorNodeTemplateName(name)) {
    return { ok: false, error: `既定の構成名「${name}」は重複登録できません` };
  }
  if (input.graph.nodes.length === 0) {
    return { ok: false, error: "保存するノード構成がありません" };
  }
  const key = normalizeColorNodePresetNameKey(name);
  if (state.presets.some((p) => normalizeColorNodePresetNameKey(p.name) === key)) {
    return { ok: false, error: `同じ名前のノード構成「${name}」が既に存在します` };
  }

  const now = new Date().toISOString();
  const preset: ColorNodeCustomPreset = {
    id: generatePresetId(),
    name: name.slice(0, 64),
    memo: (input.memo ?? "").trim().slice(0, 240),
    graph: cloneColorNodeGraphWithFreshIds(input.graph),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    preset: clonePreset(preset),
    state: {
      presets: [preset, ...state.presets],
      favoriteIds: state.favoriteIds,
    },
  };
}

export function deleteColorNodePreset(
  state: ColorNodePresetState,
  presetId: string,
): ColorNodePresetState {
  // Built-in 4 templates are never stored here and cannot be deleted.
  const next = state.presets.filter((p) => p.id !== presetId);
  if (next.length === state.presets.length) return state;
  return {
    presets: next,
    favoriteIds: state.favoriteIds.filter((id) => id !== presetId),
  };
}

export function toggleColorNodePresetFavorite(
  state: ColorNodePresetState,
  presetId: string,
): ColorNodePresetState {
  if (!state.presets.some((p) => p.id === presetId)) return state;
  const exists = state.favoriteIds.includes(presetId);
  return {
    presets: state.presets,
    favoriteIds: exists
      ? state.favoriteIds.filter((id) => id !== presetId)
      : [...state.favoriteIds, presetId],
  };
}

export function filterAndSortColorNodePresets(
  state: ColorNodePresetState,
  query: string,
  favoritesOnly: boolean,
): ColorNodeCustomPreset[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLocaleLowerCase("ja");
  return state.presets
    .filter((preset) => {
      if (favoritesOnly && !favSet.has(preset.id)) return false;
      if (!q) return true;
      const topologyLabel = preset.graph.topology === "parallel" ? "並列" : "直列";
      return (
        preset.name.toLocaleLowerCase("ja").includes(q) ||
        preset.memo.toLocaleLowerCase("ja").includes(q) ||
        topologyLabel.includes(q) ||
        preset.graph.nodes.some((n) => n.label.toLocaleLowerCase("ja").includes(q))
      );
    })
    .slice()
    .sort((a, b) => {
      const af = favSet.has(a.id) ? 1 : 0;
      const bf = favSet.has(b.id) ? 1 : 0;
      if (af !== bf) return bf - af;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      return a.name.localeCompare(b.name, "ja");
    });
}

function generateUniquePresetName(baseName: string, takenKeys: ReadonlySet<string>): string {
  const clean = baseName.trim().slice(0, 56) || "ノード構成";
  let suffix = 2;
  while (
    takenKeys.has(normalizeColorNodePresetNameKey(`${clean} (${suffix})`)) ||
    isBuiltinColorNodeTemplateName(`${clean} (${suffix})`)
  ) {
    suffix += 1;
  }
  return `${clean} (${suffix})`;
}

export function exportColorNodePresetPackJson(
  presets: readonly ColorNodeCustomPreset[],
): ExportColorNodePackResult {
  if (presets.length === 0) {
    return { ok: false, error: "書き出す自作ノード構成がまだありません" };
  }
  // Explicitly strip all internal preset IDs (cng_*) and node IDs (node_*) from exported JSON.
  const payload = {
    format: COLOR_NODE_PACK_FORMAT,
    version: COLOR_NODE_PACK_VERSION,
    presets: presets.map((preset) => ({
      name: preset.name,
      memo: preset.memo,
      topology: preset.graph.topology,
      allBypassed: Boolean(preset.graph.allBypassed),
      nodes: preset.graph.nodes.map((node) => ({
        kind: node.kind,
        label: node.label,
        bypassed: Boolean(node.bypassed),
        removable: Boolean(node.removable),
        ...(node.roleHint ? { roleHint: node.roleHint } : {}),
        ...(node.kind === "serial_custom" && node.gradeDelta
          ? { gradeDelta: { ...node.gradeDelta } }
          : {}),
      })),
    })),
  };
  return {
    ok: true,
    count: presets.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export function importColorNodePresetPackJson(
  state: ColorNodePresetState,
  rawJson: string,
  duplicateMode: ColorNodeDuplicateMode,
): ImportColorNodePackResult {
  const fail = (error: string): ImportColorNodePackResult => ({
    ok: false,
    error,
    added: 0,
    overwritten: 0,
    skipped: 0,
    rejected: 0,
    truncatedNodes: 0,
    state,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) return fail("取り込む JSON データを入力してください");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return fail("JSON の形式が正しくありません");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("ノード構成パックの構造が正しくありません");
  }
  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.presets)) {
    return fail("ノード構成一覧が見つかりません");
  }

  const nextPresets = state.presets.map(clonePreset);
  const idxByName = new Map<string, number>();
  const takenKeys = new Set<string>();
  nextPresets.forEach((p, i) => {
    const k = normalizeColorNodePresetNameKey(p.name);
    idxByName.set(k, i);
    takenKeys.add(k);
  });

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let rejected = 0;
  let truncatedNodes = 0;
  const now = new Date().toISOString();

  for (const item of root.presets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      rejected += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawName = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
    if (!rawName || isBuiltinColorNodeTemplateName(rawName)) {
      rejected += 1;
      continue;
    }
    const sanitized = sanitizeGraphForPreset({
      topology: rec.topology,
      allBypassed: rec.allBypassed,
      nodes: rec.nodes,
    });
    if (!sanitized) {
      rejected += 1;
      continue;
    }
    truncatedNodes += sanitized.truncatedNodes;
    const memo = typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "";
    const key = normalizeColorNodePresetNameKey(rawName);
    const existingIdx = idxByName.get(key);

    if (existingIdx !== undefined) {
      if (duplicateMode === "skip") {
        skipped += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        const existing = nextPresets[existingIdx];
        // Preserve existing preset ID so favorite status remains intact.
        nextPresets[existingIdx] = {
          ...existing,
          memo,
          graph: sanitized.graph,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      const uniqueName = generateUniquePresetName(rawName, takenKeys);
      const uniqueKey = normalizeColorNodePresetNameKey(uniqueName);
      idxByName.set(uniqueKey, nextPresets.length);
      takenKeys.add(uniqueKey);
      nextPresets.push({
        id: generatePresetId(),
        name: uniqueName,
        memo,
        graph: sanitized.graph,
        createdAt: now,
        updatedAt: now,
      });
      added += 1;
      continue;
    }

    idxByName.set(key, nextPresets.length);
    takenKeys.add(key);
    nextPresets.push({
      id: generatePresetId(),
      name: rawName,
      memo,
      graph: sanitized.graph,
      createdAt: now,
      updatedAt: now,
    });
    added += 1;
  }

  return {
    ok: true,
    added,
    overwritten,
    skipped,
    rejected,
    truncatedNodes,
    state: {
      presets: nextPresets,
      favoriteIds: state.favoriteIds,
    },
  };
}

// ---------------------------------------------------------------------------
// Cross-clip Node Graph Clipboard (Deep-isolated)
// ---------------------------------------------------------------------------

function notifyClipboardListeners(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

export function copyColorNodeGraphToClipboard(graph: ColorNodeGraphSpec): {
  ok: true;
  topology: ColorNodeTopology;
  nodeCount: number;
} {
  sharedClipboardGraph = cloneColorNodeGraphWithFreshIds(graph);
  notifyClipboardListeners();
  return {
    ok: true,
    topology: sharedClipboardGraph.topology,
    nodeCount: sharedClipboardGraph.nodes.length,
  };
}

export function getColorNodeClipboard(): ColorNodeGraphSpec | null {
  return sharedClipboardGraph ? cloneColorNodeGraphWithFreshIds(sharedClipboardGraph) : null;
}

export function getColorNodeClipboardSummary(): {
  topology: ColorNodeTopology;
  nodeCount: number;
} | null {
  if (!sharedClipboardGraph) return null;
  return {
    topology: sharedClipboardGraph.topology,
    nodeCount: sharedClipboardGraph.nodes.length,
  };
}

export function subscribeColorNodeClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

export function clearColorNodeClipboard(): void {
  sharedClipboardGraph = null;
  notifyClipboardListeners();
}
