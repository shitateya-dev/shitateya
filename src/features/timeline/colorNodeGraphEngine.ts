import { ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import type { ClipColorAdjustmentDto } from "../../generated/bindings";

export type ColorNodeKind =
  "primary" | "hsl_qualifier" | "power_window" | "lut_film" | "serial_custom";

export type ColorNodeTopology = "serial" | "parallel";

export type ColorNodeTemplateId =
  "standard_4node" | "portrait_skin_parallel" | "cinema_teal_orange" | "minimal_clean";

export interface SerialCustomGradeDelta {
  /** Exposure offset in [-2, 2] */
  readonly exposure: number;
  /** Contrast offset in [-1, 1] */
  readonly contrast: number;
  /** Saturation offset in [-1, 1] */
  readonly saturation: number;
  /** Color temperature / warmth offset in [-1, 1] */
  readonly temperature: number;
  /** Green-magenta tint offset in [-1, 1] */
  readonly tint: number;
}

export interface ColorPipelineNode {
  readonly id: string;
  readonly kind: ColorNodeKind;
  readonly label: string;
  readonly bypassed: boolean;
  readonly removable: boolean;
  readonly gradeDelta?: SerialCustomGradeDelta;
  readonly roleHint?: string;
}

export interface ColorNodeGraphSpec {
  readonly version: 1;
  readonly topology: ColorNodeTopology;
  readonly nodes: readonly ColorPipelineNode[];
  readonly selectedNodeId: string | null;
  readonly activeTemplateId: ColorNodeTemplateId | null;
  readonly allBypassed?: boolean;
}

export interface ColorNodeTemplatePreset {
  readonly id: ColorNodeTemplateId;
  readonly label: string;
  readonly description: string;
  readonly topology: ColorNodeTopology;
  readonly suggestedHslPresetId?: "skin_protect_grade";
  readonly suggestedPowerWindowPresetId?: "face_spotlight";
  readonly suggestedLutId?: "teal-orange" | "clean-commercial";
  readonly buildNodes: () => readonly ColorPipelineNode[];
}

export interface ColorNodeLayoutCard {
  readonly node: ColorPipelineNode;
  readonly index: number;
  readonly code: string;
  readonly shortLabel: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly lane: "main" | "parallel_top" | "parallel_bottom";
}

export interface ColorNodeMixerLayout {
  readonly id: "parallel_mixer";
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
}

export interface ColorNodeLayoutEdge {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly pathD: string;
  readonly state: "active" | "parallel" | "bypassed";
}

export interface ColorNodeGraphLayout {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly inputPort: { readonly x: number; readonly y: number; readonly label: string };
  readonly outputPort: { readonly x: number; readonly y: number; readonly label: string };
  readonly cards: readonly ColorNodeLayoutCard[];
  readonly mixerNode: ColorNodeMixerLayout | null;
  readonly edges: readonly ColorNodeLayoutEdge[];
}

export interface ColorNodePipelineSummary {
  readonly totalCount: number;
  readonly activeCount: number;
  readonly bypassedCount: number;
  readonly allBypassed: boolean;
  readonly hasCustomSerial: boolean;
  readonly primaryBypassed: boolean;
  readonly hslBypassed: boolean;
  readonly powerWindowBypassed: boolean;
  readonly lutBypassed: boolean;
}

export const MAX_COLOR_PIPELINE_NODES = 8;

export const ZERO_SERIAL_CUSTOM_DELTA: SerialCustomGradeDelta = Object.freeze({
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
});

const VALID_NODE_KINDS = new Set<ColorNodeKind>([
  "primary",
  "hsl_qualifier",
  "power_window",
  "lut_film",
  "serial_custom",
]);

const VALID_TOPOLOGIES = new Set<ColorNodeTopology>(["serial", "parallel"]);

const VALID_TEMPLATE_IDS = new Set<ColorNodeTemplateId>([
  "standard_4node",
  "portrait_skin_parallel",
  "cinema_teal_orange",
  "minimal_clean",
]);

function clampFinite(value: unknown, min: number, max: number, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, digits = 3): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function getColorNodeKindDefaultLabel(kind: ColorNodeKind): string {
  switch (kind) {
    case "primary":
      return "プライマリ色調";
    case "hsl_qualifier":
      return "特定色キー";
    case "power_window":
      return "部分補正ウィンドウ";
    case "lut_film":
      return "LUT・フィルム表現";
    case "serial_custom":
      return "追加シリアル補正";
  }
}

export function getColorNodeShortCardLabel(node: ColorPipelineNode): string {
  switch (node.kind) {
    case "primary":
      return "プライマリ";
    case "hsl_qualifier":
      return node.roleHint ? `特定色(${node.roleHint})` : "特定色キー";
    case "power_window":
      return node.roleHint ? `部分(${node.roleHint})` : "部分補正";
    case "lut_film":
      return "LUT・フィルム";
    case "serial_custom": {
      if (node.roleHint) return node.roleHint.slice(0, 6);
      const compact = node.label.replace(/^追加シリアル/, "追加").trim();
      return compact.length > 7 ? `${compact.slice(0, 6)}…` : compact || "追加補正";
    }
  }
}

export function normalizeSerialCustomGradeDelta(raw: unknown): SerialCustomGradeDelta {
  if (!raw || typeof raw !== "object") {
    return { ...ZERO_SERIAL_CUSTOM_DELTA };
  }
  const obj = raw as Record<string, unknown>;
  return {
    exposure: roundTo(clampFinite(obj.exposure, -2, 2, 0), 3),
    contrast: roundTo(clampFinite(obj.contrast, -1, 1, 0), 3),
    saturation: roundTo(clampFinite(obj.saturation, -1, 1, 0), 3),
    temperature: roundTo(clampFinite(obj.temperature, -1, 1, 0), 3),
    tint: roundTo(clampFinite(obj.tint, -1, 1, 0), 3),
  };
}

export function isSerialCustomDeltaModified(
  delta: SerialCustomGradeDelta | null | undefined,
): boolean {
  if (!delta) return false;
  return (
    Math.abs(delta.exposure) > 0.004 ||
    Math.abs(delta.contrast) > 0.004 ||
    Math.abs(delta.saturation) > 0.004 ||
    Math.abs(delta.temperature) > 0.004 ||
    Math.abs(delta.tint) > 0.004
  );
}

export const COLOR_NODE_TEMPLATES: readonly ColorNodeTemplatePreset[] = [
  {
    id: "standard_4node",
    label: "標準4ノード構成",
    description: "プライマリ → 特定色キー → 部分補正 → LUT・フィルムの王道4段階構成",
    topology: "serial",
    buildNodes: () => [
      {
        id: "node_primary",
        kind: "primary",
        label: "プライマリ色調",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_hsl",
        kind: "hsl_qualifier",
        label: "特定色キー",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_window",
        kind: "power_window",
        label: "部分補正ウィンドウ",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_lut",
        kind: "lut_film",
        label: "LUT・フィルム表現",
        bypassed: false,
        removable: false,
      },
    ],
  },
  {
    id: "portrait_skin_parallel",
    label: "ポートレート肌補正（並列）",
    description: "特定色キー（肌）と部分補正（顔照明）を並列ミキサーで自然合成する人物向け構成",
    topology: "parallel",
    suggestedHslPresetId: "skin_protect_grade",
    suggestedPowerWindowPresetId: "face_spotlight",
    buildNodes: () => [
      {
        id: "node_primary",
        kind: "primary",
        label: "プライマリ色調",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_hsl",
        kind: "hsl_qualifier",
        label: "特定色キー（肌）",
        roleHint: "肌",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_window",
        kind: "power_window",
        label: "部分補正（顔照明）",
        roleHint: "顔照明",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_lut",
        kind: "lut_film",
        label: "LUT・フィルム表現",
        bypassed: false,
        removable: false,
      },
    ],
  },
  {
    id: "cinema_teal_orange",
    label: "シネマ・ティール＆オレンジ",
    description: "プライマリ後にコントラスト専用シリアルノードを重ねて映画的な陰影と発色を作る構成",
    topology: "serial",
    suggestedLutId: "teal-orange",
    buildNodes: () => [
      {
        id: "node_primary",
        kind: "primary",
        label: "プライマリ色調",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_serial_contrast",
        kind: "serial_custom",
        label: "追加シリアル（コントラスト）",
        roleHint: "コントラスト",
        bypassed: false,
        removable: true,
        gradeDelta: {
          exposure: 0.05,
          contrast: 0.22,
          saturation: 0.12,
          temperature: 0.14,
          tint: -0.04,
        },
      },
      {
        id: "node_lut",
        kind: "lut_film",
        label: "LUT・フィルム表現",
        bypassed: false,
        removable: false,
      },
    ],
  },
  {
    id: "minimal_clean",
    label: "シンプル基本構成",
    description: "プライマリとLUT・フィルムの2ノードで軽快に仕上げる最小構成",
    topology: "serial",
    suggestedLutId: "clean-commercial",
    buildNodes: () => [
      {
        id: "node_primary",
        kind: "primary",
        label: "プライマリ色調",
        bypassed: false,
        removable: false,
      },
      {
        id: "node_lut",
        kind: "lut_film",
        label: "LUT・フィルム表現",
        bypassed: false,
        removable: false,
      },
    ],
  },
];

export function getColorNodeTemplateById(templateId: ColorNodeTemplateId): ColorNodeTemplatePreset {
  return COLOR_NODE_TEMPLATES.find((tpl) => tpl.id === templateId) ?? COLOR_NODE_TEMPLATES[0];
}

export function applyNodeTreeTemplate(templateId: ColorNodeTemplateId): ColorNodeGraphSpec {
  const preset = getColorNodeTemplateById(templateId);
  const nodes = preset.buildNodes();
  return {
    version: 1,
    topology: preset.topology,
    nodes,
    selectedNodeId: nodes[0]?.id ?? null,
    activeTemplateId: preset.id,
    allBypassed: false,
  };
}

export function createDefaultColorNodeGraph(): ColorNodeGraphSpec {
  return applyNodeTreeTemplate("standard_4node");
}

export function cloneColorNodeGraph(graph: ColorNodeGraphSpec): ColorNodeGraphSpec {
  return {
    version: 1,
    topology: graph.topology,
    nodes: graph.nodes.map((node) => ({
      ...node,
      ...(node.gradeDelta ? { gradeDelta: { ...node.gradeDelta } } : {}),
    })),
    selectedNodeId: graph.selectedNodeId,
    activeTemplateId: graph.activeTemplateId,
    allBypassed: Boolean(graph.allBypassed),
  };
}

let nextClonedSerialSeq = 1;

export function cloneColorNodeGraphWithFreshIds(graph: ColorNodeGraphSpec): ColorNodeGraphSpec {
  const safe = normalizeColorNodeGraph(graph);
  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  const nodes: ColorPipelineNode[] = safe.nodes.map((node, idx) => {
    let nextId: string;
    if (node.kind === "serial_custom") {
      const seq = nextClonedSerialSeq;
      nextClonedSerialSeq += 1;
      nextId = `node_serial_${Date.now().toString(36)}_${seq}`;
    } else {
      const base =
        node.kind === "primary"
          ? "node_primary"
          : node.kind === "hsl_qualifier"
            ? "node_hsl"
            : node.kind === "power_window"
              ? "node_window"
              : "node_lut";
      nextId = usedIds.has(base) ? `${base}_${idx + 1}` : base;
    }
    usedIds.add(nextId);
    idMap.set(node.id, nextId);
    return {
      ...node,
      id: nextId,
      ...(node.gradeDelta ? { gradeDelta: { ...node.gradeDelta } } : {}),
    };
  });
  const mappedSelected =
    safe.selectedNodeId && idMap.has(safe.selectedNodeId)
      ? (idMap.get(safe.selectedNodeId) ?? null)
      : (nodes[0]?.id ?? null);
  return {
    version: 1,
    topology: safe.topology,
    nodes,
    selectedNodeId: mappedSelected,
    activeTemplateId: null,
    allBypassed: Boolean(safe.allBypassed),
  };
}

export function normalizeColorNodeGraph(raw: unknown): ColorNodeGraphSpec {
  const defaults = createDefaultColorNodeGraph();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const topology: ColorNodeTopology =
    typeof obj.topology === "string" && VALID_TOPOLOGIES.has(obj.topology as ColorNodeTopology)
      ? (obj.topology as ColorNodeTopology)
      : defaults.topology;

  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const seenIds = new Set<string>();
  const normalizedNodes: ColorPipelineNode[] = [];

  for (const item of rawNodes) {
    if (!item || typeof item !== "object") continue;
    const nodeObj = item as Record<string, unknown>;
    const kind =
      typeof nodeObj.kind === "string" && VALID_NODE_KINDS.has(nodeObj.kind as ColorNodeKind)
        ? (nodeObj.kind as ColorNodeKind)
        : null;
    if (!kind) continue;

    const rawId = typeof nodeObj.id === "string" ? nodeObj.id.trim() : "";
    const id = rawId.length > 0 ? rawId : `node_${kind}_${normalizedNodes.length + 1}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const rawLabel = typeof nodeObj.label === "string" ? nodeObj.label.trim() : "";
    const label = rawLabel.length > 0 ? rawLabel : getColorNodeKindDefaultLabel(kind);
    const bypassed = Boolean(nodeObj.bypassed);
    const removable = kind === "serial_custom" ? true : Boolean(nodeObj.removable);
    const roleHint =
      typeof nodeObj.roleHint === "string" && nodeObj.roleHint.trim().length > 0
        ? nodeObj.roleHint.trim()
        : undefined;

    const node: ColorPipelineNode = {
      id,
      kind,
      label,
      bypassed,
      removable,
      ...(roleHint ? { roleHint } : {}),
      ...(kind === "serial_custom"
        ? { gradeDelta: normalizeSerialCustomGradeDelta(nodeObj.gradeDelta) }
        : {}),
    };
    normalizedNodes.push(node);
    if (normalizedNodes.length >= MAX_COLOR_PIPELINE_NODES) break;
  }

  const finalNodes = normalizedNodes.length > 0 ? normalizedNodes : defaults.nodes;
  const rawSelected = typeof obj.selectedNodeId === "string" ? obj.selectedNodeId : null;
  const selectedNodeId =
    rawSelected && finalNodes.some((n) => n.id === rawSelected)
      ? rawSelected
      : (finalNodes[0]?.id ?? null);

  const activeTemplateId: ColorNodeTemplateId | null =
    typeof obj.activeTemplateId === "string" &&
    VALID_TEMPLATE_IDS.has(obj.activeTemplateId as ColorNodeTemplateId)
      ? (obj.activeTemplateId as ColorNodeTemplateId)
      : null;

  return {
    version: 1,
    topology,
    nodes: finalNodes,
    selectedNodeId,
    activeTemplateId,
    allBypassed: Boolean(obj.allBypassed),
  };
}

export function selectGraphNode(graph: ColorNodeGraphSpec, nodeId: string): ColorNodeGraphSpec {
  if (!graph.nodes.some((n) => n.id === nodeId) || graph.selectedNodeId === nodeId) {
    return graph;
  }
  return {
    ...graph,
    selectedNodeId: nodeId,
  };
}

export function toggleNodeBypass(graph: ColorNodeGraphSpec, nodeId: string): ColorNodeGraphSpec {
  let changed = false;
  const nextNodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    changed = true;
    return {
      ...node,
      bypassed: !node.bypassed,
    };
  });
  if (!changed) return graph;
  return {
    ...graph,
    nodes: nextNodes,
  };
}

export function setNodeBypass(
  graph: ColorNodeGraphSpec,
  nodeId: string,
  bypassed: boolean,
): ColorNodeGraphSpec {
  let changed = false;
  const nextNodes = graph.nodes.map((node) => {
    if (node.id !== nodeId || node.bypassed === bypassed) return node;
    changed = true;
    return {
      ...node,
      bypassed,
    };
  });
  if (!changed) return graph;
  return {
    ...graph,
    nodes: nextNodes,
  };
}

export function setNodeBypassByKind(
  graph: ColorNodeGraphSpec,
  kind: ColorNodeKind,
  bypassed: boolean,
): ColorNodeGraphSpec {
  let changed = false;
  const nextNodes = graph.nodes.map((node) => {
    if (node.kind !== kind || node.bypassed === bypassed) return node;
    changed = true;
    return {
      ...node,
      bypassed,
    };
  });
  if (!changed) return graph;
  return {
    ...graph,
    nodes: nextNodes,
  };
}

export function addSerialNode(
  graph: ColorNodeGraphSpec,
  label?: string,
  initialDelta?: Partial<SerialCustomGradeDelta>,
): ColorNodeGraphSpec {
  if (graph.nodes.length >= MAX_COLOR_PIPELINE_NODES) {
    return graph;
  }
  const existingSerialCount = graph.nodes.filter((n) => n.kind === "serial_custom").length;
  let seq = existingSerialCount + 1;
  let nextId = `node_serial_${seq}`;
  while (graph.nodes.some((n) => n.id === nextId)) {
    seq += 1;
    nextId = `node_serial_${seq}`;
  }

  const resolvedLabel =
    typeof label === "string" && label.trim().length > 0
      ? label.trim()
      : `追加シリアル ${existingSerialCount + 1}`;

  const newNode: ColorPipelineNode = {
    id: nextId,
    kind: "serial_custom",
    label: resolvedLabel,
    bypassed: false,
    removable: true,
    gradeDelta: normalizeSerialCustomGradeDelta({
      ...ZERO_SERIAL_CUSTOM_DELTA,
      ...initialDelta,
    }),
  };

  // Insert right before the terminal LUT/film node when present so output stage stays last.
  const lutIndex = graph.nodes.findIndex((n) => n.kind === "lut_film");
  const nextNodes =
    lutIndex >= 0
      ? [...graph.nodes.slice(0, lutIndex), newNode, ...graph.nodes.slice(lutIndex)]
      : [...graph.nodes, newNode];

  return {
    ...graph,
    nodes: nextNodes,
    selectedNodeId: newNode.id,
    activeTemplateId: null,
  };
}

export function removeNode(graph: ColorNodeGraphSpec, nodeId: string): ColorNodeGraphSpec {
  const index = graph.nodes.findIndex((n) => n.id === nodeId);
  if (index < 0) return graph;
  const target = graph.nodes[index];
  if (!target.removable || graph.nodes.length <= 1) {
    return graph;
  }

  const nextNodes = graph.nodes.filter((n) => n.id !== nodeId);
  const nextSelectedId =
    graph.selectedNodeId === nodeId
      ? (nextNodes[Math.max(0, index - 1)]?.id ?? nextNodes[0]?.id ?? null)
      : graph.selectedNodeId;

  return {
    ...graph,
    nodes: nextNodes,
    selectedNodeId: nextSelectedId,
    activeTemplateId: null,
  };
}

export function updateSerialNodeGrade(
  graph: ColorNodeGraphSpec,
  nodeId: string,
  patch: Partial<SerialCustomGradeDelta>,
): ColorNodeGraphSpec {
  let changed = false;
  const nextNodes = graph.nodes.map((node) => {
    if (node.id !== nodeId || node.kind !== "serial_custom") return node;
    changed = true;
    const current = node.gradeDelta ?? ZERO_SERIAL_CUSTOM_DELTA;
    return {
      ...node,
      gradeDelta: normalizeSerialCustomGradeDelta({
        ...current,
        ...patch,
      }),
    };
  });
  if (!changed) return graph;
  return {
    ...graph,
    nodes: nextNodes,
  };
}

export function setGraphTopology(
  graph: ColorNodeGraphSpec,
  topology: ColorNodeTopology,
): ColorNodeGraphSpec {
  if (graph.topology === topology) return graph;
  return {
    ...graph,
    topology,
    activeTemplateId: null,
  };
}

export function resetNode(graph: ColorNodeGraphSpec, nodeId: string): ColorNodeGraphSpec {
  let changed = false;
  const nextNodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    changed = true;
    if (node.kind === "serial_custom") {
      return {
        ...node,
        bypassed: false,
        gradeDelta: { ...ZERO_SERIAL_CUSTOM_DELTA },
      };
    }
    return {
      ...node,
      bypassed: false,
    };
  });
  if (!changed) return graph;
  return {
    ...graph,
    nodes: nextNodes,
  };
}

export function setAllNodesBypassed(
  graph: ColorNodeGraphSpec,
  allBypassed: boolean,
): ColorNodeGraphSpec {
  const nextFlag = Boolean(allBypassed);
  if (Boolean(graph.allBypassed) === nextFlag) return graph;
  return {
    ...graph,
    allBypassed: nextFlag,
  };
}

export function toggleAllNodesBypassed(graph: ColorNodeGraphSpec): ColorNodeGraphSpec {
  return setAllNodesBypassed(graph, !graph.allBypassed);
}

export function summarizeColorNodePipeline(graph: ColorNodeGraphSpec): ColorNodePipelineSummary {
  let bypassedCount = 0;
  let hasCustomSerial = false;
  let primaryBypassed = false;
  let hslBypassed = false;
  let powerWindowBypassed = false;
  let lutBypassed = false;
  const allBypassed = Boolean(graph.allBypassed);

  for (const node of graph.nodes) {
    if (node.bypassed) bypassedCount += 1;
    if (node.kind === "serial_custom") hasCustomSerial = true;
    if (node.kind === "primary" && node.bypassed) primaryBypassed = true;
    if (node.kind === "hsl_qualifier" && node.bypassed) hslBypassed = true;
    if (node.kind === "power_window" && node.bypassed) powerWindowBypassed = true;
    if (node.kind === "lut_film" && node.bypassed) lutBypassed = true;
  }

  return {
    totalCount: graph.nodes.length,
    activeCount: allBypassed ? 0 : graph.nodes.length - bypassedCount,
    bypassedCount: allBypassed ? graph.nodes.length : bypassedCount,
    allBypassed,
    hasCustomSerial,
    primaryBypassed: allBypassed || primaryBypassed,
    hslBypassed: allBypassed || hslBypassed,
    powerWindowBypassed: allBypassed || powerWindowBypassed,
    lutBypassed: allBypassed || lutBypassed,
  };
}

export function isColorNodeGraphDefault(graph: ColorNodeGraphSpec): boolean {
  if (graph.allBypassed) return false;
  if (graph.topology !== "serial") return false;
  if (graph.activeTemplateId !== "standard_4node") return false;
  if (graph.nodes.length !== 4) return false;
  return graph.nodes.every((node) => !node.bypassed && node.kind !== "serial_custom");
}

/**
 * Evaluates the effective primary + custom serial ClipColorAdjustmentDto
 * taking per-node bypass states and global all-bypass state into account non-destructively.
 */
export function evaluateEffectiveGradeWithNodeGraph(
  baseGrade: ClipColorAdjustmentDto | null | undefined,
  graph: ColorNodeGraphSpec | null | undefined,
): ClipColorAdjustmentDto {
  const safeBase = {
    exposure: baseGrade?.exposure ?? ZERO_CLIP_ADJUSTMENT.exposure ?? 0,
    contrast: baseGrade?.contrast ?? ZERO_CLIP_ADJUSTMENT.contrast ?? 0,
    highlights: baseGrade?.highlights ?? ZERO_CLIP_ADJUSTMENT.highlights ?? 0,
    shadows: baseGrade?.shadows ?? ZERO_CLIP_ADJUSTMENT.shadows ?? 0,
    saturation: baseGrade?.saturation ?? ZERO_CLIP_ADJUSTMENT.saturation ?? 0,
    temperature: baseGrade?.temperature ?? ZERO_CLIP_ADJUSTMENT.temperature ?? 0,
    tint: baseGrade?.tint ?? ZERO_CLIP_ADJUSTMENT.tint ?? 0,
  };

  if (!graph) {
    return safeBase;
  }

  if (graph.allBypassed) {
    return {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    };
  }

  const primaryNode = graph.nodes.find((n) => n.kind === "primary");
  const primaryActive = primaryNode ? !primaryNode.bypassed : false;

  let exposure: number = primaryActive ? safeBase.exposure : 0;
  let contrast: number = primaryActive ? safeBase.contrast : 0;
  const highlights: number = primaryActive ? safeBase.highlights : 0;
  const shadows: number = primaryActive ? safeBase.shadows : 0;
  let saturation: number = primaryActive ? safeBase.saturation : 0;
  let temperature: number = primaryActive ? safeBase.temperature : 0;
  let tint: number = primaryActive ? safeBase.tint : 0;

  for (const node of graph.nodes) {
    if (node.kind !== "serial_custom" || node.bypassed || !node.gradeDelta) {
      continue;
    }
    exposure += node.gradeDelta.exposure;
    contrast += node.gradeDelta.contrast;
    saturation += node.gradeDelta.saturation;
    temperature += node.gradeDelta.temperature;
    tint += node.gradeDelta.tint;
  }

  return {
    exposure: roundTo(clampFinite(exposure, -3, 3, 0), 3),
    contrast: roundTo(clampFinite(contrast, -1, 1, 0), 3),
    highlights: roundTo(clampFinite(highlights, -1, 1, 0), 3),
    shadows: roundTo(clampFinite(shadows, -1, 1, 0), 3),
    saturation: roundTo(clampFinite(saturation, -1, 1, 0), 3),
    temperature: roundTo(clampFinite(temperature, -1, 1, 0), 3),
    tint: roundTo(clampFinite(tint, -1, 1, 0), 3),
  };
}

function buildCubicBezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(12, Math.abs(x2 - x1) * 0.5);
  const cx1 = roundTo(x1 + dx, 1);
  const cy1 = roundTo(y1, 1);
  const cx2 = roundTo(x2 - dx, 1);
  const cy2 = roundTo(y2, 1);
  return `M ${roundTo(x1, 1)} ${roundTo(y1, 1)} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${roundTo(x2, 1)} ${roundTo(y2, 1)}`;
}

/**
 * Computes crisp DaVinci Resolve-style node card positions, parallel mixer placement,
 * and smooth cubic Bezier signal pipe paths for SVG rendering.
 */
export function computeColorNodeGraphLayout(graph: ColorNodeGraphSpec): ColorNodeGraphLayout {
  const cardW = 74;
  const cardH = 44;
  const gapX = 16;
  const inputX = 16;
  const startX = 34;

  const hslNode = graph.nodes.find((n) => n.kind === "hsl_qualifier") ?? null;
  const windowNode = graph.nodes.find((n) => n.kind === "power_window") ?? null;

  if (graph.topology === "serial" || !hslNode || !windowNode) {
    const isParallelPassThrough = graph.topology === "parallel";
    const centerY = isParallelPassThrough ? 68 : 54;
    const viewBoxHeight = isParallelPassThrough ? 136 : 108;
    const cards: ColorNodeLayoutCard[] = [];
    const edges: ColorNodeLayoutEdge[] = [];

    let cursorX = startX;
    let mixerNode: ColorNodeMixerLayout | null = null;
    const mixerW = 42;
    const mixerH = 38;
    const insertMixerBeforeIdx = isParallelPassThrough
      ? Math.max(
          1,
          graph.nodes.findIndex((n) => n.kind === "lut_film"),
        )
      : -1;

    let prevId = "input";
    let prevX = inputX + 5;
    let prevY = centerY;
    let prevBypassed = false;

    graph.nodes.forEach((node, idx) => {
      if (isParallelPassThrough && idx === insertMixerBeforeIdx && !mixerNode) {
        const mx = cursorX;
        const my = centerY - mixerH / 2;
        mixerNode = {
          id: "parallel_mixer",
          label: "並列",
          x: mx,
          y: my,
          width: mixerW,
          height: mixerH,
          cx: mx + mixerW / 2,
          cy: centerY,
        };
        edges.push({
          id: `edge_${prevId}_to_mixer`,
          fromId: prevId,
          toId: mixerNode.id,
          x1: prevX,
          y1: prevY,
          x2: mx,
          y2: centerY,
          pathD: buildCubicBezierPath(prevX, prevY, mx, centerY),
          state: prevBypassed ? "bypassed" : "parallel",
        });
        prevId = mixerNode.id;
        prevX = mx + mixerW;
        prevY = centerY;
        cursorX += mixerW + gapX;
      }

      const x = cursorX;
      const y = centerY - cardH / 2;
      const card: ColorNodeLayoutCard = {
        node,
        index: idx + 1,
        code: String(idx + 1).padStart(2, "0"),
        shortLabel: getColorNodeShortCardLabel(node),
        x,
        y,
        width: cardW,
        height: cardH,
        cx: x + cardW / 2,
        cy: centerY,
        lane: "main",
      };
      cards.push(card);

      const edgeState: ColorNodeLayoutEdge["state"] =
        node.bypassed || prevBypassed ? "bypassed" : isParallelPassThrough ? "parallel" : "active";
      edges.push({
        id: `edge_${prevId}_to_${node.id}`,
        fromId: prevId,
        toId: node.id,
        x1: prevX,
        y1: prevY,
        x2: x,
        y2: centerY,
        pathD: buildCubicBezierPath(prevX, prevY, x, centerY),
        state: edgeState,
      });

      prevId = node.id;
      prevX = x + cardW;
      prevY = centerY;
      prevBypassed = node.bypassed;
      cursorX += cardW + gapX;
    });

    if (isParallelPassThrough && !mixerNode) {
      const mx = cursorX;
      const my = centerY - mixerH / 2;
      mixerNode = {
        id: "parallel_mixer",
        label: "並列",
        x: mx,
        y: my,
        width: mixerW,
        height: mixerH,
        cx: mx + mixerW / 2,
        cy: centerY,
      };
      edges.push({
        id: `edge_${prevId}_to_mixer`,
        fromId: prevId,
        toId: mixerNode.id,
        x1: prevX,
        y1: prevY,
        x2: mx,
        y2: centerY,
        pathD: buildCubicBezierPath(prevX, prevY, mx, centerY),
        state: prevBypassed ? "bypassed" : "parallel",
      });
      prevId = mixerNode.id;
      prevX = mx + mixerW;
      prevY = centerY;
      cursorX += mixerW + gapX;
    }

    const outputX = Math.max(356, cursorX + 4);
    const viewBoxWidth = outputX + 18;
    edges.push({
      id: `edge_${prevId}_to_output`,
      fromId: prevId,
      toId: "output",
      x1: prevX,
      y1: prevY,
      x2: outputX - 5,
      y2: centerY,
      pathD: buildCubicBezierPath(prevX, prevY, outputX - 5, centerY),
      state: prevBypassed ? "bypassed" : "active",
    });

    return {
      viewBoxWidth,
      viewBoxHeight,
      inputPort: { x: inputX, y: centerY, label: "入力" },
      outputPort: { x: outputX, y: centerY, label: "出力" },
      cards,
      mixerNode,
      edges,
    };
  }

  // Parallel Branch Layout:
  // Input -> [pre-parallel trunk] -> (HSL Top || PowerWindow Bottom) -> Parallel Mixer -> [post-parallel trunk] -> Output
  const centerY = 76;
  const topY = 38;
  const bottomY = 114;
  const viewBoxHeight = 152;
  const mixerW = 42;
  const mixerH = 38;
  const branchGapX = 22;

  const indexMap = new Map<string, number>();
  graph.nodes.forEach((node, idx) => {
    indexMap.set(node.id, idx + 1);
  });

  const parallelIds = new Set<string>([hslNode.id, windowNode.id]);
  const firstParallelIdx = graph.nodes.findIndex((n) => parallelIds.has(n.id));
  const preNodes = graph.nodes.filter((n, idx) => !parallelIds.has(n.id) && idx < firstParallelIdx);
  const postNodes = graph.nodes.filter(
    (n, idx) => !parallelIds.has(n.id) && idx >= firstParallelIdx,
  );

  const cards: ColorNodeLayoutCard[] = [];
  const edges: ColorNodeLayoutEdge[] = [];

  let cursorX = startX;
  let trunkPrevId = "input";
  let trunkPrevX = inputX + 5;
  let trunkPrevY = centerY;
  let trunkBypassed = false;

  for (const node of preNodes) {
    const idx = indexMap.get(node.id) ?? cards.length + 1;
    const x = cursorX;
    const y = centerY - cardH / 2;
    cards.push({
      node,
      index: idx,
      code: String(idx).padStart(2, "0"),
      shortLabel: getColorNodeShortCardLabel(node),
      x,
      y,
      width: cardW,
      height: cardH,
      cx: x + cardW / 2,
      cy: centerY,
      lane: "main",
    });
    edges.push({
      id: `edge_${trunkPrevId}_to_${node.id}`,
      fromId: trunkPrevId,
      toId: node.id,
      x1: trunkPrevX,
      y1: trunkPrevY,
      x2: x,
      y2: centerY,
      pathD: buildCubicBezierPath(trunkPrevX, trunkPrevY, x, centerY),
      state: node.bypassed || trunkBypassed ? "bypassed" : "active",
    });
    trunkPrevId = node.id;
    trunkPrevX = x + cardW;
    trunkPrevY = centerY;
    trunkBypassed = node.bypassed;
    cursorX += cardW + branchGapX;
  }

  // Parallel Top (HSL Qualifier) & Parallel Bottom (Power Window)
  const branchX = cursorX;
  const hslIdx = indexMap.get(hslNode.id) ?? 2;
  const windowIdx = indexMap.get(windowNode.id) ?? 3;

  const hslCard: ColorNodeLayoutCard = {
    node: hslNode,
    index: hslIdx,
    code: String(hslIdx).padStart(2, "0"),
    shortLabel: getColorNodeShortCardLabel(hslNode),
    x: branchX,
    y: topY - cardH / 2,
    width: cardW,
    height: cardH,
    cx: branchX + cardW / 2,
    cy: topY,
    lane: "parallel_top",
  };

  const windowCard: ColorNodeLayoutCard = {
    node: windowNode,
    index: windowIdx,
    code: String(windowIdx).padStart(2, "0"),
    shortLabel: getColorNodeShortCardLabel(windowNode),
    x: branchX,
    y: bottomY - cardH / 2,
    width: cardW,
    height: cardH,
    cx: branchX + cardW / 2,
    cy: bottomY,
    lane: "parallel_bottom",
  };

  cards.push(hslCard, windowCard);

  edges.push({
    id: `edge_${trunkPrevId}_to_${hslNode.id}`,
    fromId: trunkPrevId,
    toId: hslNode.id,
    x1: trunkPrevX,
    y1: trunkPrevY,
    x2: branchX,
    y2: topY,
    pathD: buildCubicBezierPath(trunkPrevX, trunkPrevY, branchX, topY),
    state: hslNode.bypassed ? "bypassed" : "parallel",
  });

  edges.push({
    id: `edge_${trunkPrevId}_to_${windowNode.id}`,
    fromId: trunkPrevId,
    toId: windowNode.id,
    x1: trunkPrevX,
    y1: trunkPrevY,
    x2: branchX,
    y2: bottomY,
    pathD: buildCubicBezierPath(trunkPrevX, trunkPrevY, branchX, bottomY),
    state: windowNode.bypassed ? "bypassed" : "parallel",
  });

  // Parallel Mixer Node
  const mixerX = branchX + cardW + branchGapX;
  const mixerNode: ColorNodeMixerLayout = {
    id: "parallel_mixer",
    label: "並列",
    x: mixerX,
    y: centerY - mixerH / 2,
    width: mixerW,
    height: mixerH,
    cx: mixerX + mixerW / 2,
    cy: centerY,
  };

  edges.push({
    id: `edge_${hslNode.id}_to_mixer`,
    fromId: hslNode.id,
    toId: mixerNode.id,
    x1: branchX + cardW,
    y1: topY,
    x2: mixerX,
    y2: centerY - 7,
    pathD: buildCubicBezierPath(branchX + cardW, topY, mixerX, centerY - 7),
    state: hslNode.bypassed ? "bypassed" : "parallel",
  });

  edges.push({
    id: `edge_${windowNode.id}_to_mixer`,
    fromId: windowNode.id,
    toId: mixerNode.id,
    x1: branchX + cardW,
    y1: bottomY,
    x2: mixerX,
    y2: centerY + 7,
    pathD: buildCubicBezierPath(branchX + cardW, bottomY, mixerX, centerY + 7),
    state: windowNode.bypassed ? "bypassed" : "parallel",
  });

  trunkPrevId = mixerNode.id;
  trunkPrevX = mixerX + mixerW;
  trunkPrevY = centerY;
  const bothParallelBypassed = hslNode.bypassed && windowNode.bypassed;
  cursorX = mixerX + mixerW + gapX;

  for (const node of postNodes) {
    const idx = indexMap.get(node.id) ?? cards.length + 1;
    const x = cursorX;
    const y = centerY - cardH / 2;
    cards.push({
      node,
      index: idx,
      code: String(idx).padStart(2, "0"),
      shortLabel: getColorNodeShortCardLabel(node),
      x,
      y,
      width: cardW,
      height: cardH,
      cx: x + cardW / 2,
      cy: centerY,
      lane: "main",
    });
    edges.push({
      id: `edge_${trunkPrevId}_to_${node.id}`,
      fromId: trunkPrevId,
      toId: node.id,
      x1: trunkPrevX,
      y1: trunkPrevY,
      x2: x,
      y2: centerY,
      pathD: buildCubicBezierPath(trunkPrevX, trunkPrevY, x, centerY),
      state: node.bypassed || bothParallelBypassed ? "bypassed" : "active",
    });
    trunkPrevId = node.id;
    trunkPrevX = x + cardW;
    trunkPrevY = centerY;
    cursorX += cardW + gapX;
  }

  const outputX = Math.max(358, cursorX + 4);
  const viewBoxWidth = outputX + 18;
  edges.push({
    id: `edge_${trunkPrevId}_to_output`,
    fromId: trunkPrevId,
    toId: "output",
    x1: trunkPrevX,
    y1: trunkPrevY,
    x2: outputX - 5,
    y2: centerY,
    pathD: buildCubicBezierPath(trunkPrevX, trunkPrevY, outputX - 5, centerY),
    state: "active",
  });

  // Sort cards by original pipeline index for predictable keyboard/DOM order
  cards.sort((a, b) => a.index - b.index);

  return {
    viewBoxWidth,
    viewBoxHeight,
    inputPort: { x: inputX, y: centerY, label: "入力" },
    outputPort: { x: outputX, y: centerY, label: "出力" },
    cards,
    mixerNode,
    edges,
  };
}
