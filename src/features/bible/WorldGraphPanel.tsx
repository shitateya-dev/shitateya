import {
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Clapperboard,
  Compass,
  ExternalLink,
  LayoutGrid,
  MapPin,
  Network,
  Plus,
  RotateCcw,
  Scale,
  Sparkles,
  Trash2,
  Users,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import type { ShotCastingDocument } from "./shotCastingEngine";
import { WorldBibleKindIcon } from "./WorldBibleSidebar";
import {
  WORLD_BIBLE_KIND_META,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
} from "./worldBibleEngine";
import {
  GRAPH_NODE_HEIGHT,
  GRAPH_NODE_WIDTH,
  getContextualKindShortLabel,
  type ResolvedGraphNode,
  type ResolvedGraphRelation,
  resolveWorldGraphView,
  WORLD_KIND_PRESETS,
  WORLD_RELATION_CATEGORY_META,
  WORLD_RELATION_CATEGORY_ORDER,
  type WorldKindPresetId,
  type WorldRelationCategory,
  type WorldRelationDirection,
} from "./worldGraphMapEngine";
import {
  applyCommercialGraphMapDemo,
  applyWorldbuildingGraphMapDemo,
} from "./worldGraphMapPresets";
import { useWorldGraphMapState, worldGraphMapActions } from "./worldGraphMapStore";

export interface WorldGraphPanelProps {
  context: WorldBibleContext;
  visibleEntries: readonly WorldBibleEntry[];
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  castingDocument: ShotCastingDocument;
  timeline?: TimelineSnapshotDto_Serialize | null;
  onJumpToArticle: (entryId: string) => void;
  onJumpToMapLocation: (locationEntryId: string) => void;
  onJumpToCastingCut: (clipId: string, sceneId: string | null) => void;
  onCreateEntry: (kind: WorldBibleEntryKind) => void;
}

const PRESET_ORDER: readonly Exclude<WorldKindPresetId, "custom">[] = [
  "all",
  "worldbuilding",
  "commercial",
];

function computeEdgeGeometry(
  sourcePos: { readonly x: number; readonly y: number },
  targetPos: { readonly x: number; readonly y: number },
  pairIndex: number,
  pairTotal: number,
): {
  readonly pathD: string;
  readonly labelX: number;
  readonly labelY: number;
} {
  const sx = sourcePos.x + GRAPH_NODE_WIDTH / 2;
  const sy = sourcePos.y + GRAPH_NODE_HEIGHT / 2;
  const tx = targetPos.x + GRAPH_NODE_WIDTH / 2;
  const ty = targetPos.y + GRAPH_NODE_HEIGHT / 2;

  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / dist;
  const uy = dy / dist;

  // Offset endpoints so arrowheads land cleanly near node borders
  const startInset = Math.min(dist * 0.35, 62);
  const endInset = Math.min(dist * 0.35, 68);
  const x1 = sx + ux * startInset;
  const y1 = sy + uy * startInset;
  const x2 = tx - ux * endInset;
  const y2 = ty - uy * endInset;

  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const perpX = -uy;
  const perpY = ux;
  const isHorizontalRow = Math.abs(dy) < 48;
  let cx: number;
  let cy: number;
  if (isHorizontalRow && pairTotal <= 1) {
    // Arc cleanly into the open space below same-row cards so wide Japanese labels never overlap nodes
    cx = midX;
    cy = midY + 58;
  } else {
    const curveOffset = pairTotal <= 1 ? 18 : (pairIndex - (pairTotal - 1) / 2) * 44;
    cx = midX + perpX * curveOffset;
    cy = midY + perpY * curveOffset;
  }
  const labelX = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
  const labelY = 0.25 * y1 + 0.5 * cy + 0.25 * y2;

  return {
    pathD: `M ${Math.round(x1)} ${Math.round(y1)} Q ${Math.round(cx)} ${Math.round(cy)} ${Math.round(x2)} ${Math.round(y2)}`,
    labelX: Math.round(labelX),
    labelY: Math.round(labelY),
  };
}

function truncateLabel(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function WorldGraphPanel({
  context,
  visibleEntries,
  libraryEntries,
  castingDocument,
  timeline = null,
  onJumpToArticle,
  onJumpToMapLocation,
  onJumpToCastingCut,
  onCreateEntry,
}: WorldGraphPanelProps) {
  const graphState = useWorldGraphMapState();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [showAddRelation, setShowAddRelation] = useState(false);
  const [showAddAffiliation, setShowAddAffiliation] = useState(false);

  // New relation form state
  const [relSourceId, setRelSourceId] = useState("");
  const [relTargetId, setRelTargetId] = useState("");
  const [relLabel, setRelLabel] = useState("");
  const [relDirection, setRelDirection] = useState<WorldRelationDirection>("directed");
  const [relCategory, setRelCategory] = useState<WorldRelationCategory>("alliance");
  const [relEvidenceId, setRelEvidenceId] = useState("");
  const [relEvidenceNote, setRelEvidenceNote] = useState("");

  // New affiliation form state
  const [affMemberId, setAffMemberId] = useState("");
  const [affGroupId, setAffGroupId] = useState("");
  const [affRole, setAffRole] = useState("");
  const [affEvidenceId, setAffEvidenceId] = useState("");
  const [affEvidenceNote, setAffEvidenceNote] = useState("");

  // Drag state for nodes
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragPreviewPos, setDragPreviewPos] = useState<{
    readonly entryId: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const dragOffsetRef = useRef({ dx: 0, dy: 0 });

  const graphView = useMemo(
    () =>
      resolveWorldGraphView({
        document: graphState.document,
        visibleEntries,
        enabledKinds: graphState.enabledKinds,
        castingDocument,
        context,
        timeline,
      }),
    [
      castingDocument,
      context,
      graphState.document,
      graphState.enabledKinds,
      timeline,
      visibleEntries,
    ],
  );

  const kindCounts = useMemo(() => {
    const map = new Map<WorldBibleEntryKind, number>();
    for (const kind of WORLD_BIBLE_KIND_ORDER) {
      map.set(kind, 0);
    }
    for (const entry of visibleEntries) {
      map.set(entry.kind, (map.get(entry.kind) ?? 0) + 1);
    }
    return map;
  }, [visibleEntries]);

  const nodePosById = useMemo(() => {
    const map = new Map<string, { readonly x: number; readonly y: number }>();
    for (const node of graphView.nodes) {
      if (dragPreviewPos && dragPreviewPos.entryId === node.entry.entryId) {
        map.set(node.entry.entryId, { x: dragPreviewPos.x, y: dragPreviewPos.y });
      } else {
        map.set(node.entry.entryId, node.position);
      }
    }
    return map;
  }, [dragPreviewPos, graphView.nodes]);

  const selectedRelation: ResolvedGraphRelation | null = useMemo(() => {
    if (!graphState.selectedRelationId) return null;
    return graphView.edges.find((e) => e.edge.relationId === graphState.selectedRelationId) ?? null;
  }, [graphState.selectedRelationId, graphView.edges]);

  const selectedNode: ResolvedGraphNode | null = useMemo(() => {
    if (selectedRelation) return null;
    if (graphState.selectedNodeEntryId) {
      const exact = graphView.nodes.find((n) => n.entry.entryId === graphState.selectedNodeEntryId);
      if (exact) return exact;
    }
    return graphView.nodes[0] ?? null;
  }, [graphState.selectedNodeEntryId, graphView.nodes, selectedRelation]);

  const canvasBounds = useMemo(() => {
    let maxX = 920;
    let maxY = 580;
    for (const node of graphView.nodes) {
      const pos = nodePosById.get(node.entry.entryId) ?? node.position;
      maxX = Math.max(maxX, pos.x + GRAPH_NODE_WIDTH + 120);
      maxY = Math.max(maxY, pos.y + GRAPH_NODE_HEIGHT + 120);
    }
    return { width: maxX, height: maxY };
  }, [graphView.nodes, nodePosById]);

  const activePresetMeta =
    graphState.activePreset !== "custom" ? WORLD_KIND_PRESETS[graphState.activePreset] : null;

  const openAddRelationForm = () => {
    const first = selectedNode?.entry.entryId ?? graphView.nodes[0]?.entry.entryId ?? "";
    const second = graphView.nodes.find((n) => n.entry.entryId !== first)?.entry.entryId ?? "";
    setRelSourceId(first);
    setRelTargetId(second);
    setRelLabel("");
    setRelDirection("directed");
    setRelCategory(graphState.activePreset === "commercial" ? "product_tie" : "alliance");
    setRelEvidenceId("");
    setRelEvidenceNote("");
    setShowAddAffiliation(false);
    setShowAddRelation(true);
  };

  const openAddAffiliationForm = () => {
    const defaultMember =
      graphView.nodes.find((n) => n.entry.kind === "character")?.entry.entryId ??
      graphView.nodes[0]?.entry.entryId ??
      "";
    const defaultGroup =
      graphView.nodes.find(
        (n) =>
          n.entry.entryId !== defaultMember &&
          (n.entry.kind === "organization" || n.entry.kind === "nation"),
      )?.entry.entryId ??
      graphView.nodes.find((n) => n.entry.entryId !== defaultMember)?.entry.entryId ??
      "";
    setAffMemberId(defaultMember);
    setAffGroupId(defaultGroup);
    setAffRole("");
    setAffEvidenceId("");
    setAffEvidenceNote("");
    setShowAddRelation(false);
    setShowAddAffiliation(true);
  };

  const handleSubmitRelation = () => {
    if (!relSourceId || !relTargetId || relSourceId === relTargetId) return;
    worldGraphMapActions.upsertRelation({
      sourceEntryId: relSourceId,
      targetEntryId: relTargetId,
      label: relLabel.trim() || WORLD_RELATION_CATEGORY_META[relCategory].labelJa,
      direction: relDirection,
      category: relCategory,
      evidenceEntryId: relEvidenceId || null,
      evidenceNote: relEvidenceNote,
    });
    setShowAddRelation(false);
  };

  const handleSubmitAffiliation = () => {
    if (!affMemberId || !affGroupId || affMemberId === affGroupId) return;
    worldGraphMapActions.upsertAffiliation({
      memberEntryId: affMemberId,
      groupEntryId: affGroupId,
      roleLabel: affRole,
      evidenceEntryId: affEvidenceId || null,
      evidenceNote: affEvidenceNote,
    });
    setShowAddAffiliation(false);
  };

  const clientToSvgPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const viewW = canvasBounds.width / zoom;
    const viewH = canvasBounds.height / zoom;
    const x = pan.x + ((clientX - rect.left) / Math.max(1, rect.width)) * viewW;
    const y = pan.y + ((clientY - rect.top) / Math.max(1, rect.height)) * viewH;
    return { x, y };
  };

  const handleNodePointerDown = (
    event: React.PointerEvent<SVGGElement>,
    node: ResolvedGraphNode,
  ) => {
    event.stopPropagation();
    worldGraphMapActions.selectNode(node.entry.entryId);
    const pt = clientToSvgPoint(event.clientX, event.clientY);
    const pos = nodePosById.get(node.entry.entryId) ?? node.position;
    dragOffsetRef.current = { dx: pt.x - pos.x, dy: pt.y - pos.y };
    setDraggingNodeId(node.entry.entryId);
    setDragPreviewPos({ entryId: node.entry.entryId, x: pos.x, y: pos.y });
  };

  const handleSvgPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingNodeId) return;
    const pt = clientToSvgPoint(event.clientX, event.clientY);
    setDragPreviewPos({
      entryId: draggingNodeId,
      x: Math.max(24, Math.round(pt.x - dragOffsetRef.current.dx)),
      y: Math.max(40, Math.round(pt.y - dragOffsetRef.current.dy)),
    });
  };

  const handleSvgPointerUp = () => {
    if (draggingNodeId && dragPreviewPos) {
      worldGraphMapActions.moveNode(draggingNodeId, {
        x: dragPreviewPos.x,
        y: dragPreviewPos.y,
      });
    }
    setDraggingNodeId(null);
    setDragPreviewPos(null);
  };

  const hasAnyGraphData =
    graphState.document.relations.length > 0 || graphState.document.affiliations.length > 0;

  return (
    <section
      data-testid="world-graph-panel"
      aria-label="人物・組織相関図"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Top Filter & Preset Bar */}
      <div className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
              <Network className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>{activePresetMeta?.graphHeadingJa ?? "カスタム種別の相関図"}</span>
            </span>

            {/* Use-case Preset Switcher (Anime/Worldbuilding vs Commercial 3-kinds vs All) */}
            <fieldset
              aria-label="用途別プリセット"
              className="m-0 flex items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]"
            >
              {PRESET_ORDER.map((presetId) => {
                const meta = WORLD_KIND_PRESETS[presetId];
                const active = graphState.activePreset === presetId;
                return (
                  <button
                    key={presetId}
                    type="button"
                    data-testid={`world-graph-preset-${presetId}`}
                    aria-pressed={active}
                    title={meta.descriptionJa}
                    onClick={() => worldGraphMapActions.setKindPreset(presetId)}
                    className={`whitespace-nowrap rounded-[3px] px-2 py-0.5 font-medium transition-colors ${
                      active
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {meta.shortLabelJa}
                  </button>
                );
              })}
            </fieldset>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="world-graph-add-relation-btn"
              disabled={graphView.nodes.length < 2}
              onClick={openAddRelationForm}
              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>関係を追加</span>
            </button>
            <button
              type="button"
              data-testid="world-graph-add-affiliation-btn"
              disabled={graphView.nodes.length < 2}
              onClick={openAddAffiliationForm}
              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              <Users className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>所属を追加</span>
            </button>
            <button
              type="button"
              data-testid="world-graph-auto-layout-btn"
              disabled={graphView.nodes.length === 0}
              onClick={() =>
                worldGraphMapActions.autoLayoutNodes(graphView.nodes.map((n) => n.entry))
              }
              title="所属と種別ごとに重なりなく並べ直す"
              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              <LayoutGrid className="h-3 w-3" />
              <span>自動整列</span>
            </button>

            <div className="flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
              <button
                type="button"
                aria-label="縮小"
                onClick={() => setZoom((z) => Math.max(0.55, Math.round((z - 0.15) * 100) / 100))}
                className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ZoomOut className="h-3 w-3" />
              </button>
              <span className="px-1.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                aria-label="拡大"
                onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}
                className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="表示倍率をリセット"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="flex h-[22px] w-[22px] items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Needed Kinds Toggle Row */}
        <div data-testid="world-graph-kind-toggles" className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-[10px] font-medium text-[var(--text-secondary)]">
            表示種別:
          </span>
          {WORLD_BIBLE_KIND_ORDER.map((kind) => {
            const active = graphState.enabledKinds.includes(kind);
            const count = kindCounts.get(kind) ?? 0;
            const shortLabel = getContextualKindShortLabel(kind, graphState.activePreset);
            return (
              <button
                key={kind}
                type="button"
                data-testid={`world-graph-kind-toggle-${kind}`}
                aria-pressed={active}
                onClick={() => worldGraphMapActions.toggleKind(kind)}
                className={`inline-flex h-[21px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] opacity-65 hover:opacity-100"
                }`}
              >
                <WorldBibleKindIcon kind={kind} className="h-2.5 w-2.5 shrink-0" />
                <span>{shortLabel}</span>
                {count > 0 && <span className="tabular-nums opacity-80">{count}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Split: Interactive SVG Canvas + Right Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left/Center Graph Viewport */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
          {graphView.nodes.length === 0 ? (
            <div
              data-testid="world-graph-empty-state"
              className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
                <Network className="h-6 w-6" strokeWidth={1.6} />
              </div>
              <div className="max-w-md space-y-1.5">
                <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {visibleEntries.length === 0
                    ? "相関図は必要な作品だけで使えます"
                    : "現在の種別フィルタに該当する設定がありません"}
                </h2>
                <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {visibleEntries.length === 0
                    ? "設定資料を登録していなくても通常の編集に支障はありません。人物・組織・国・ルールや、広告の出演者・商品・撮影場所を登録すると、同じ正本からそのまま相関図に展開されます。"
                    : "上の表示種別フィルタを切り替えるか、必要な種類の設定資料を追加してください。"}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  data-testid="world-graph-demo-worldbuilding-btn"
                  onClick={() => applyWorldbuildingGraphMapDemo(context, libraryEntries)}
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>物語・世界観サンプルを読み込む</span>
                </button>
                <button
                  type="button"
                  data-testid="world-graph-demo-commercial-btn"
                  onClick={() => applyCommercialGraphMapDemo(context, libraryEntries)}
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Compass className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>広告・実写ロケ3種別サンプルを読み込む</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCreateEntry("character")}
                  className="inline-flex h-[28px] items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>人物を追加</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Optional subtle helper bar when entries exist but no relations yet */}
              {!hasAnyGraphData && (
                <div
                  data-testid="world-graph-optin-banner"
                  className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[10.5px] text-[var(--text-secondary)]"
                >
                  <span>
                    相関図と所属は任意機能です。ノードをドラッグして配置し、「関係を追加」から向きと根拠設定を結びつけられます。
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="world-graph-demo-worldbuilding-btn"
                      onClick={() => applyWorldbuildingGraphMapDemo(context, libraryEntries)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      物語サンプルを追加
                    </button>
                    <button
                      type="button"
                      data-testid="world-graph-demo-commercial-btn"
                      onClick={() => applyCommercialGraphMapDemo(context, libraryEntries)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      広告3種別サンプルを追加
                    </button>
                  </div>
                </div>
              )}

              <div className="relative min-h-0 flex-1 overflow-auto">
                <svg
                  ref={svgRef}
                  data-testid="world-graph-svg"
                  role="img"
                  aria-label="設定間のつながりを示す人物・組織相関図"
                  viewBox={`${pan.x} ${pan.y} ${Math.round(canvasBounds.width / zoom)} ${Math.round(canvasBounds.height / zoom)}`}
                  className="h-full min-h-[420px] w-full select-none"
                  onPointerMove={handleSvgPointerMove}
                  onPointerUp={handleSvgPointerUp}
                  onPointerLeave={handleSvgPointerUp}
                >
                  <title>人物・組織・設定の相関図</title>
                  <defs>
                    <pattern
                      id="world-graph-dot-grid"
                      width="28"
                      height="28"
                      patternUnits="userSpaceOnUse"
                    >
                      <circle cx="2" cy="2" r="1" fill="var(--border-default)" opacity="0.55" />
                    </pattern>
                    {WORLD_RELATION_CATEGORY_ORDER.map((category) => {
                      const meta = WORLD_RELATION_CATEGORY_META[category];
                      return (
                        <g key={category}>
                          <marker
                            id={`arrow-end-${category}`}
                            viewBox="0 0 10 10"
                            refX="8.5"
                            refY="5"
                            markerWidth="7"
                            markerHeight="7"
                            orient="auto-start-reverse"
                          >
                            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={meta.strokeColor} />
                          </marker>
                        </g>
                      );
                    })}
                  </defs>

                  <rect
                    x={pan.x - 1000}
                    y={pan.y - 1000}
                    width={canvasBounds.width + 2000}
                    height={canvasBounds.height + 2000}
                    fill="url(#world-graph-dot-grid)"
                  />

                  {/* Affiliation Group Hulls */}
                  {graphView.affiliationHulls.map((hull) => (
                    <g
                      key={hull.groupEntry.entryId}
                      data-testid={`world-graph-hull-${hull.groupEntry.entryId}`}
                    >
                      <rect
                        x={hull.bounds.x}
                        y={hull.bounds.y}
                        width={hull.bounds.width}
                        height={hull.bounds.height}
                        rx="12"
                        fill="var(--accent-tint)"
                        stroke="var(--accent-focus)"
                        strokeWidth="1.25"
                        strokeDasharray="5 4"
                        opacity="0.7"
                      />
                      <text
                        x={hull.bounds.x + 12}
                        y={hull.bounds.y + 18}
                        fill="var(--text-secondary)"
                        fontSize="11"
                        fontWeight="700"
                      >
                        所属グループ: {truncateLabel(hull.groupEntry.title, 20)}（
                        {hull.members.length}）
                      </text>
                    </g>
                  ))}

                  {/* Directed & Bidirectional Relation Edge Lines (behind nodes) */}
                  {graphView.edges.map((rel) => {
                    const sourcePos = nodePosById.get(rel.sourceEntry.entryId);
                    const targetPos = nodePosById.get(rel.targetEntry.entryId);
                    if (!sourcePos || !targetPos) return null;

                    const geom = computeEdgeGeometry(
                      sourcePos,
                      targetPos,
                      rel.pairIndex,
                      rel.pairTotal,
                    );
                    const catMeta = WORLD_RELATION_CATEGORY_META[rel.edge.category];
                    const isSelected = selectedRelation?.edge.relationId === rel.edge.relationId;

                    return (
                      <g
                        key={rel.edge.relationId}
                        data-testid={`world-graph-edge-${rel.edge.relationId}`}
                        className="cursor-pointer"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          worldGraphMapActions.selectRelation(rel.edge.relationId);
                        }}
                      >
                        {/* Wider invisible hit target for easy clicking */}
                        <path d={geom.pathD} fill="none" stroke="transparent" strokeWidth="14" />
                        <path
                          d={geom.pathD}
                          fill="none"
                          stroke={catMeta.strokeColor}
                          strokeWidth={isSelected ? 3 : 2}
                          opacity={isSelected ? 1 : 0.85}
                          markerEnd={`url(#arrow-end-${rel.edge.category})`}
                          markerStart={
                            rel.edge.direction === "bidirectional"
                              ? `url(#arrow-end-${rel.edge.category})`
                              : undefined
                          }
                        />
                      </g>
                    );
                  })}

                  {/* Entry Nodes (SSOT — live titles from WorldBibleEntry) */}
                  {graphView.nodes.map((node) => {
                    const pos = nodePosById.get(node.entry.entryId) ?? node.position;
                    const isSelected = selectedNode?.entry.entryId === node.entry.entryId;
                    const kindLabel = getContextualKindShortLabel(
                      node.entry.kind,
                      graphState.activePreset,
                    );
                    const primaryAff = node.affiliations[0];
                    const subLine = primaryAff
                      ? `所属: ${truncateLabel(primaryAff.groupEntry.title, 12)}`
                      : node.entry.disambiguationTag
                        ? truncateLabel(node.entry.disambiguationTag, 16)
                        : node.entry.summary
                          ? truncateLabel(node.entry.summary, 16)
                          : "詳細をクリックで確認";

                    return (
                      <g
                        key={node.entry.entryId}
                        data-testid={`world-graph-node-${node.entry.entryId}`}
                        transform={`translate(${pos.x}, ${pos.y})`}
                        className="cursor-grab active:cursor-grabbing"
                        onPointerDown={(e) => handleNodePointerDown(e, node)}
                      >
                        <rect
                          width={GRAPH_NODE_WIDTH}
                          height={GRAPH_NODE_HEIGHT}
                          rx="8"
                          fill="var(--bg-surface)"
                          stroke={isSelected ? "var(--accent-focus)" : "var(--border-default)"}
                          strokeWidth={isSelected ? 2.25 : 1.25}
                        />
                        {/* Kind header accent bar */}
                        <rect
                          x="1"
                          y="1"
                          width="5"
                          height={GRAPH_NODE_HEIGHT - 2}
                          rx="3"
                          fill="var(--accent-focus)"
                          opacity={isSelected ? 1 : 0.6}
                        />
                        <text
                          x="14"
                          y="19"
                          fill="var(--text-secondary)"
                          fontSize="9.5"
                          fontWeight="600"
                        >
                          {kindLabel}
                          {node.isPinnedOnMap ? " · 地図配置済" : ""}
                        </text>
                        <text
                          x="14"
                          y="38"
                          fill="var(--text-primary)"
                          fontSize="12.5"
                          fontWeight="700"
                        >
                          {truncateLabel(node.entry.title, 13)}
                        </text>
                        <text x="14" y="55" fill="var(--text-secondary)" fontSize="10">
                          {subLine}
                        </text>
                      </g>
                    );
                  })}

                  {/* Relation Label Pills (rendered above nodes so text is never clipped) */}
                  {graphView.edges.map((rel) => {
                    const sourcePos = nodePosById.get(rel.sourceEntry.entryId);
                    const targetPos = nodePosById.get(rel.targetEntry.entryId);
                    if (!sourcePos || !targetPos) return null;

                    const geom = computeEdgeGeometry(
                      sourcePos,
                      targetPos,
                      rel.pairIndex,
                      rel.pairTotal,
                    );
                    const catMeta = WORLD_RELATION_CATEGORY_META[rel.edge.category];
                    const isSelected = selectedRelation?.edge.relationId === rel.edge.relationId;
                    const labelText = truncateLabel(rel.edge.label, 14);
                    const fullPillText = rel.evidenceEntry ? `根拠付 · ${labelText}` : labelText;
                    const pillWidth = Math.max(92, Math.ceil(fullPillText.length * 11.4 + 22));

                    return (
                      <g
                        key={`pill-${rel.edge.relationId}`}
                        transform={`translate(${Math.round(geom.labelX - pillWidth / 2)}, ${Math.round(geom.labelY - 12)})`}
                        className="cursor-pointer"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          worldGraphMapActions.selectRelation(rel.edge.relationId);
                        }}
                      >
                        <rect
                          width={pillWidth}
                          height="24"
                          rx="12"
                          fill="var(--bg-surface)"
                          stroke={isSelected ? "var(--accent-focus)" : catMeta.strokeColor}
                          strokeWidth={isSelected ? 2 : 1.25}
                        />
                        <text
                          x={pillWidth / 2}
                          y="15.5"
                          textAnchor="middle"
                          fill="var(--text-primary)"
                          fontSize="10"
                          fontWeight="600"
                        >
                          {fullPillText}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </>
          )}
        </div>

        {/* Right Inspector Panel: Add Form OR Relation Inspector OR Node Inspector */}
        <aside
          data-testid="world-graph-inspector"
          aria-label="相関図の詳細と根拠設定"
          className="flex w-[320px] shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-panel)] xl:w-[356px]"
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {/* Add Relation Inline Form */}
            {showAddRelation && (
              <div
                data-testid="world-graph-add-relation-form"
                className="space-y-2.5 rounded-[6px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    新しい関係を追加
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddRelation(false)}
                    className="text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    閉じる
                  </button>
                </div>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>起点（誰から・何から）</span>
                  <select
                    data-testid="world-graph-rel-source-select"
                    value={relSourceId}
                    onChange={(e) => setRelSourceId(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    {graphView.nodes.map((n) => (
                      <option key={n.entry.entryId} value={n.entry.entryId}>
                        [{getContextualKindShortLabel(n.entry.kind, graphState.activePreset)}]{" "}
                        {n.entry.title}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>関係の向き</span>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => setRelDirection("directed")}
                      className={`flex h-[26px] items-center justify-center gap-1 rounded-[3px] border text-[10.5px] font-medium ${
                        relDirection === "directed"
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <ArrowRight className="h-3 w-3" />
                      <span>一方向（→）</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRelDirection("bidirectional")}
                      className={`flex h-[26px] items-center justify-center gap-1 rounded-[3px] border text-[10.5px] font-medium ${
                        relDirection === "bidirectional"
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                      <span>双方向（↔）</span>
                    </button>
                  </div>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>終点（誰へ・何へ）</span>
                  <select
                    data-testid="world-graph-rel-target-select"
                    value={relTargetId}
                    onChange={(e) => setRelTargetId(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    {graphView.nodes
                      .filter((n) => n.entry.entryId !== relSourceId)
                      .map((n) => (
                        <option key={n.entry.entryId} value={n.entry.entryId}>
                          [{getContextualKindShortLabel(n.entry.kind, graphState.activePreset)}]{" "}
                          {n.entry.title}
                        </option>
                      ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>関係ラベル</span>
                  <input
                    type="text"
                    data-testid="world-graph-rel-label-input"
                    value={relLabel}
                    onChange={(e) => setRelLabel(e.target.value)}
                    placeholder="例: 夜間条約をめぐり対立 / メイン訴求"
                    className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>関係区分</span>
                  <select
                    value={relCategory}
                    onChange={(e) => setRelCategory(e.target.value as WorldRelationCategory)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    {WORLD_RELATION_CATEGORY_ORDER.map((cat) => (
                      <option key={cat} value={cat}>
                        {WORLD_RELATION_CATEGORY_META[cat].labelJa}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>根拠となる設定（任意・ルール/文化/規定など）</span>
                  <select
                    data-testid="world-graph-rel-evidence-select"
                    value={relEvidenceId}
                    onChange={(e) => setRelEvidenceId(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    <option value="">根拠設定を指定しない</option>
                    {visibleEntries.map((entry) => (
                      <option key={entry.entryId} value={entry.entryId}>
                        [{WORLD_BIBLE_KIND_META[entry.kind].shortLabelJa}] {entry.title}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>根拠メモ・出典補足</span>
                  <textarea
                    rows={2}
                    value={relEvidenceNote}
                    onChange={(e) => setRelEvidenceNote(e.target.value)}
                    placeholder="例: 連邦基本法第4条により夜間荷揚げを取り締まる立場"
                    className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>

                <button
                  type="button"
                  data-testid="world-graph-rel-submit-btn"
                  disabled={!relSourceId || !relTargetId || relSourceId === relTargetId}
                  onClick={handleSubmitRelation}
                  className="flex h-[28px] w-full items-center justify-center rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  関係を保存
                </button>
              </div>
            )}

            {/* Add Affiliation Inline Form */}
            {showAddAffiliation && (
              <div
                data-testid="world-graph-add-affiliation-form"
                className="space-y-2.5 rounded-[6px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    所属グループを追加
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddAffiliation(false)}
                    className="text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    閉じる
                  </button>
                </div>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>所属する設定（人物・組織・商品など）</span>
                  <select
                    value={affMemberId}
                    onChange={(e) => setAffMemberId(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    {graphView.nodes.map((n) => (
                      <option key={n.entry.entryId} value={n.entry.entryId}>
                        [{getContextualKindShortLabel(n.entry.kind, graphState.activePreset)}]{" "}
                        {n.entry.title}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>所属先（組織・国・文化・ブランドなど）</span>
                  <select
                    value={affGroupId}
                    onChange={(e) => setAffGroupId(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    {graphView.nodes
                      .filter((n) => n.entry.entryId !== affMemberId)
                      .map((n) => (
                        <option key={n.entry.entryId} value={n.entry.entryId}>
                          [{getContextualKindShortLabel(n.entry.kind, graphState.activePreset)}]{" "}
                          {n.entry.title}
                        </option>
                      ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>役職・立場メモ</span>
                  <input
                    type="text"
                    value={affRole}
                    onChange={(e) => setAffRole(e.target.value)}
                    placeholder="例: 旧区画・若手巡察官 / 専属出演"
                    className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>

                <label className="block space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                  <span>根拠設定（任意）</span>
                  <select
                    value={affEvidenceId}
                    onChange={(e) => setAffEvidenceId(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border px-2 text-[11px]"
                  >
                    <option value="">指定しない</option>
                    {visibleEntries.map((entry) => (
                      <option key={entry.entryId} value={entry.entryId}>
                        [{WORLD_BIBLE_KIND_META[entry.kind].shortLabelJa}] {entry.title}
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  disabled={!affMemberId || !affGroupId || affMemberId === affGroupId}
                  onClick={handleSubmitAffiliation}
                  className="flex h-[28px] w-full items-center justify-center rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  所属を保存
                </button>
              </div>
            )}

            {/* Selected Relation Inspector */}
            {selectedRelation && (
              <div
                data-testid="world-graph-relation-inspector"
                className="space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1">
                    <span
                      className={`inline-flex items-center rounded-[3px] border px-1.5 py-0.5 text-[9.5px] font-semibold ${WORLD_RELATION_CATEGORY_META[selectedRelation.edge.category].badgeClass}`}
                    >
                      {WORLD_RELATION_CATEGORY_META[selectedRelation.edge.category].labelJa}
                    </span>
                    <h3 className="text-[13px] font-bold text-[var(--text-primary)]">
                      {selectedRelation.edge.label}
                    </h3>
                  </div>
                  <button
                    type="button"
                    aria-label="この関係を削除"
                    onClick={() =>
                      worldGraphMapActions.removeRelation(selectedRelation.edge.relationId)
                    }
                    className="rounded-[3px] border border-[var(--border-default)] p-1 text-[var(--text-secondary)] hover:border-rose-500/50 hover:text-[var(--badge-bonus-fg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Direction Box */}
                <div className="space-y-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
                  <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                    <span>
                      関係の向き:{" "}
                      {selectedRelation.edge.direction === "bidirectional"
                        ? "双方向（相互関係）"
                        : "一方向（起点 → 終点）"}
                    </span>
                    <button
                      type="button"
                      data-testid="world-graph-reverse-relation-btn"
                      onClick={() =>
                        worldGraphMapActions.reverseRelation(selectedRelation.edge.relationId)
                      }
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ArrowLeftRight className="h-2.5 w-2.5" />
                      <span>向きを反転</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                    <button
                      type="button"
                      onClick={() =>
                        worldGraphMapActions.selectNode(selectedRelation.sourceEntry.entryId)
                      }
                      className="truncate rounded-[3px] bg-[var(--bg-surface)] px-1.5 py-0.5 hover:text-[var(--accent-focus)]"
                    >
                      {selectedRelation.sourceEntry.title}
                    </button>
                    <span className="shrink-0 text-[var(--accent-focus)]">
                      {selectedRelation.edge.direction === "bidirectional" ? "↔" : "→"}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        worldGraphMapActions.selectNode(selectedRelation.targetEntry.entryId)
                      }
                      className="truncate rounded-[3px] bg-[var(--bg-surface)] px-1.5 py-0.5 hover:text-[var(--accent-focus)]"
                    >
                      {selectedRelation.targetEntry.title}
                    </button>
                  </div>
                </div>

                {/* Evidence Citation Card + Direct Jump */}
                <div className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                  <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-[var(--text-primary)]">
                    <Scale className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>根拠となる設定・出典</span>
                  </div>
                  {selectedRelation.evidenceEntry ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                          {selectedRelation.evidenceEntry.title}
                        </span>
                        <span
                          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[9px] font-semibold ${WORLD_BIBLE_KIND_META[selectedRelation.evidenceEntry.kind].badgeClass}`}
                        >
                          {WORLD_BIBLE_KIND_META[selectedRelation.evidenceEntry.kind].shortLabelJa}
                        </span>
                      </div>
                      {selectedRelation.evidenceEntry.summary && (
                        <p className="text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                          {selectedRelation.evidenceEntry.summary}
                        </p>
                      )}
                      <button
                        type="button"
                        data-testid="world-graph-jump-evidence-btn"
                        onClick={() =>
                          onJumpToArticle(selectedRelation.evidenceEntry?.entryId ?? "")
                        }
                        className="inline-flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                        <span>根拠設定の記事を開く</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <p className="text-[10.5px] text-[var(--text-secondary)]">
                      根拠となる設定記事はまだ紐づいていません。
                    </p>
                  )}
                  {selectedRelation.edge.evidenceNote && (
                    <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10.5px] text-[var(--text-secondary)]">
                      {selectedRelation.edge.evidenceNote}
                    </p>
                  )}
                </div>

                {/* Quick Jump to Source / Target Articles */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onJumpToArticle(selectedRelation.sourceEntry.entryId)}
                    className="inline-flex h-[26px] items-center justify-center gap-1 truncate rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <BookOpen className="h-3 w-3 shrink-0" />
                    <span className="truncate">{selectedRelation.sourceEntry.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onJumpToArticle(selectedRelation.targetEntry.entryId)}
                    className="inline-flex h-[26px] items-center justify-center gap-1 truncate rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <BookOpen className="h-3 w-3 shrink-0" />
                    <span className="truncate">{selectedRelation.targetEntry.title}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Selected Node Inspector */}
            {!selectedRelation && selectedNode && (
              <div data-testid="world-graph-node-inspector" className="space-y-3">
                <div className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <span
                        className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[9.5px] font-semibold ${WORLD_BIBLE_KIND_META[selectedNode.entry.kind].badgeClass}`}
                      >
                        <WorldBibleKindIcon kind={selectedNode.entry.kind} className="h-3 w-3" />
                        <span>
                          {getContextualKindShortLabel(
                            selectedNode.entry.kind,
                            graphState.activePreset,
                          )}
                        </span>
                      </span>
                      <h3
                        data-testid="world-graph-selected-node-title"
                        className="truncate text-[13.5px] font-bold text-[var(--text-primary)]"
                      >
                        {selectedNode.entry.title}
                      </h3>
                      {selectedNode.entry.disambiguationTag && (
                        <p className="text-[10px] text-[var(--text-secondary)]">
                          {selectedNode.entry.disambiguationTag}
                        </p>
                      )}
                    </div>
                  </div>

                  {selectedNode.entry.summary && (
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedNode.entry.summary}
                    </p>
                  )}

                  {selectedNode.entry.rules.length > 0 && (
                    <ul className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[10.5px] text-[var(--text-primary)]">
                      {selectedNode.entry.rules.slice(0, 3).map((rule) => (
                        <li key={rule} className="flex items-start gap-1.5">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]" />
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      data-testid="world-graph-jump-article-btn"
                      onClick={() => onJumpToArticle(selectedNode.entry.entryId)}
                      className="inline-flex h-[26px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>設定記事を開く</span>
                    </button>
                    {selectedNode.entry.kind === "location" && (
                      <button
                        type="button"
                        data-testid="world-graph-jump-map-btn"
                        onClick={() => onJumpToMapLocation(selectedNode.entry.entryId)}
                        className="inline-flex h-[26px] items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <MapPin className="h-3 w-3 text-[var(--accent-focus)]" />
                        <span>舞台地図で見る</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Affiliations Section */}
                <div className="space-y-1.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                      <Users className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      <span>所属・メンバー</span>
                    </span>
                    <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {selectedNode.affiliations.length + selectedNode.members.length} 件
                    </span>
                  </div>

                  {selectedNode.affiliations.length === 0 && selectedNode.members.length === 0 ? (
                    <p className="text-[10.5px] text-[var(--text-secondary)]">
                      まだ所属先の指定はありません。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedNode.affiliations.map((aff) => (
                        <div
                          key={aff.link.affiliationId}
                          className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                              <span>所属先:</span>
                              <button
                                type="button"
                                onClick={() => onJumpToArticle(aff.groupEntry.entryId)}
                                className="truncate text-[var(--accent-focus)] hover:underline"
                              >
                                {aff.groupEntry.title}
                              </button>
                            </div>
                            {aff.link.roleLabel && (
                              <p className="text-[10px] text-[var(--text-secondary)]">
                                立場: {aff.link.roleLabel}
                              </p>
                            )}
                            {aff.evidenceEntry && (
                              <button
                                type="button"
                                onClick={() => onJumpToArticle(aff.evidenceEntry?.entryId ?? "")}
                                className="mt-0.5 inline-flex items-center gap-1 text-[9.5px] text-[var(--accent-focus)] hover:underline"
                              >
                                <Scale className="h-2.5 w-2.5" />
                                <span>根拠: {aff.evidenceEntry.title}</span>
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            aria-label="所属を解除"
                            onClick={() =>
                              worldGraphMapActions.removeAffiliation(aff.link.affiliationId)
                            }
                            className="shrink-0 p-1 text-[var(--text-muted)] hover:text-[var(--badge-bonus-fg)]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}

                      {selectedNode.members.map((aff) => (
                        <div
                          key={aff.link.affiliationId}
                          className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                              <span>所属メンバー:</span>
                              <button
                                type="button"
                                onClick={() =>
                                  worldGraphMapActions.selectNode(aff.memberEntry.entryId)
                                }
                                className="truncate text-[var(--accent-focus)] hover:underline"
                              >
                                {aff.memberEntry.title}
                              </button>
                            </div>
                            {aff.link.roleLabel && (
                              <p className="text-[10px] text-[var(--text-secondary)]">
                                立場: {aff.link.roleLabel}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Relations (Outgoing & Incoming) with Evidence Jumps */}
                <div className="space-y-1.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                      <Network className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      <span>つながりと根拠設定</span>
                    </span>
                    <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {selectedNode.outgoingRelations.length +
                        selectedNode.incomingRelations.length}{" "}
                      件
                    </span>
                  </div>

                  {selectedNode.outgoingRelations.length === 0 &&
                  selectedNode.incomingRelations.length === 0 ? (
                    <p className="text-[10.5px] text-[var(--text-secondary)]">
                      まだ関係線がありません。「関係を追加」から結びつけられます。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {[...selectedNode.outgoingRelations, ...selectedNode.incomingRelations].map(
                        (rel) => {
                          const isOutgoing = rel.sourceEntry.entryId === selectedNode.entry.entryId;
                          const peer = isOutgoing ? rel.targetEntry : rel.sourceEntry;
                          const dirSymbol =
                            rel.edge.direction === "bidirectional" ? "↔" : isOutgoing ? "→" : "←";
                          return (
                            <div
                              key={rel.edge.relationId}
                              className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    worldGraphMapActions.selectRelation(rel.edge.relationId)
                                  }
                                  className="min-w-0 truncate text-left text-[11px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
                                >
                                  <span className="mr-1 text-[var(--accent-focus)]">
                                    {dirSymbol}
                                  </span>
                                  <span>{peer.title}</span>
                                  <span className="ml-1.5 font-normal text-[var(--text-secondary)]">
                                    （{rel.edge.label}）
                                  </span>
                                </button>
                              </div>
                              {rel.evidenceEntry && (
                                <button
                                  type="button"
                                  data-testid={`world-graph-inline-evidence-${rel.edge.relationId}`}
                                  onClick={() => onJumpToArticle(rel.evidenceEntry?.entryId ?? "")}
                                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                                >
                                  <Scale className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                                  <span>根拠: {rel.evidenceEntry.title}</span>
                                  <ExternalLink className="h-2.5 w-2.5 text-[var(--text-secondary)]" />
                                </button>
                              )}
                            </div>
                          );
                        },
                      )}
                    </div>
                  )}
                </div>

                {/* Cut Appearances (#508 SSOT) */}
                {selectedNode.cutAppearances.length > 0 && (
                  <div className="space-y-1.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                        <Clapperboard className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                        <span>登場カット（場面割り当て）</span>
                      </span>
                      <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                        {selectedNode.cutAppearances.length} カット
                      </span>
                    </div>
                    <div className="space-y-1">
                      {selectedNode.cutAppearances.map((cut) => (
                        <button
                          key={cut.clipId}
                          type="button"
                          onClick={() => onJumpToCastingCut(cut.clipId, cut.sceneId)}
                          className="flex w-full items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-left text-[10.5px] hover:border-[var(--accent-focus)]"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-[var(--text-primary)]">
                              {cut.clipName}
                            </p>
                            {cut.sceneTitle && (
                              <p className="truncate text-[9.5px] text-[var(--text-secondary)]">
                                {cut.sceneTitle}
                                {cut.timeOfDay ? ` · ${cut.timeOfDay}` : ""}
                              </p>
                            )}
                          </div>
                          <ExternalLink className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
