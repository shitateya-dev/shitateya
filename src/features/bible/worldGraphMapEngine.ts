import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  type CastingScopeLevel,
  extractTimelineCuts,
  resolveShotCastingContext,
  type ShotCastingDocument,
} from "./shotCastingEngine";
import {
  type ResolvedLinkedSample,
  resolveEntryLinkedSamples,
  WORLD_BIBLE_KIND_META,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
} from "./worldBibleEngine";

export type WorldKindPresetId = "all" | "worldbuilding" | "commercial" | "custom";

export interface WorldKindPresetMeta {
  readonly id: Exclude<WorldKindPresetId, "custom">;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly descriptionJa: string;
  readonly kinds: readonly WorldBibleEntryKind[];
  readonly mapHeadingJa: string;
  readonly graphHeadingJa: string;
}

export const WORLD_KIND_PRESETS: Record<
  Exclude<WorldKindPresetId, "custom">,
  WorldKindPresetMeta
> = {
  all: {
    id: "all",
    labelJa: "全種別",
    shortLabelJa: "全種別",
    descriptionJa: "登録されているすべての設定種別を表示します",
    kinds: WORLD_BIBLE_KIND_ORDER,
    mapHeadingJa: "舞台地図",
    graphHeadingJa: "設定・人物相関図",
  },
  worldbuilding: {
    id: "worldbuilding",
    labelJa: "物語・世界観",
    shortLabelJa: "物語・世界観",
    descriptionJa: "人物・組織・国・文化・世界のルール・場所に絞って整理します",
    kinds: ["character", "organization", "nation", "culture", "world_rule", "location"],
    mapHeadingJa: "舞台地図",
    graphHeadingJa: "人物・組織相関図",
  },
  commercial: {
    id: "commercial",
    labelJa: "広告・実写企画",
    shortLabelJa: "広告・実写",
    descriptionJa: "出演者（人物）・商品・撮影場所（場所）の3種別だけで整理します",
    kinds: ["character", "product", "location"],
    mapHeadingJa: "ロケ地図（撮影場所）",
    graphHeadingJa: "出演者・商品・撮影場所の相関図",
  },
};

export function getContextualKindShortLabel(
  kind: WorldBibleEntryKind,
  preset: WorldKindPresetId,
): string {
  if (preset === "commercial") {
    if (kind === "character") return "出演者";
    if (kind === "location") return "撮影場所";
    if (kind === "product") return "商品";
  }
  return WORLD_BIBLE_KIND_META[kind].shortLabelJa;
}

export type WorldRelationDirection = "directed" | "bidirectional";

export type WorldRelationCategory =
  "alliance" | "rivalry" | "family" | "command" | "trade" | "product_tie" | "custom";

export interface WorldRelationCategoryMeta {
  readonly category: WorldRelationCategory;
  readonly labelJa: string;
  readonly strokeColor: string;
  readonly badgeClass: string;
}

export const WORLD_RELATION_CATEGORY_ORDER: readonly WorldRelationCategory[] = [
  "alliance",
  "rivalry",
  "family",
  "command",
  "trade",
  "product_tie",
  "custom",
];

export const WORLD_RELATION_CATEGORY_META: Record<
  WorldRelationCategory,
  WorldRelationCategoryMeta
> = {
  alliance: {
    category: "alliance",
    labelJa: "協力・同盟",
    strokeColor: "#10b981",
    badgeClass: "border-emerald-500/45 bg-emerald-500/15 text-[var(--badge-main-fg)]",
  },
  rivalry: {
    category: "rivalry",
    labelJa: "対立・競合",
    strokeColor: "#f43f5e",
    badgeClass: "border-rose-500/45 bg-rose-500/15 text-[var(--badge-bonus-fg)]",
  },
  family: {
    category: "family",
    labelJa: "血縁・師弟",
    strokeColor: "#8b5cf6",
    badgeClass: "border-violet-500/45 bg-violet-500/15 text-[var(--badge-teaser-fg)]",
  },
  command: {
    category: "command",
    labelJa: "指揮・上下",
    strokeColor: "#3b82f6",
    badgeClass: "border-sky-500/45 bg-sky-500/15 text-[var(--badge-folder-def-fg)]",
  },
  trade: {
    category: "trade",
    labelJa: "取引・交流",
    strokeColor: "#06b6d4",
    badgeClass: "border-cyan-500/45 bg-cyan-500/15 text-[var(--badge-digest-fg)]",
  },
  product_tie: {
    category: "product_tie",
    labelJa: "起用・訴求・配置",
    strokeColor: "#f59e0b",
    badgeClass: "border-amber-500/50 bg-amber-500/15 text-[var(--badge-trailer-fg)]",
  },
  custom: {
    category: "custom",
    labelJa: "その他",
    strokeColor: "#64748b",
    badgeClass:
      "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]",
  },
};

export type WorldMapPinColor = "emerald" | "sky" | "amber" | "rose" | "violet";

export const WORLD_MAP_PIN_COLOR_META: Record<
  WorldMapPinColor,
  { readonly color: WorldMapPinColor; readonly labelJa: string; readonly hex: string }
> = {
  emerald: { color: "emerald", labelJa: "緑（基準）", hex: "#10b981" },
  sky: { color: "sky", labelJa: "青（都市・水辺）", hex: "#3b82f6" },
  amber: { color: "amber", labelJa: "橙（注目・収録）", hex: "#f59e0b" },
  rose: { color: "rose", labelJa: "赤（重要・対立）", hex: "#f43f5e" },
  violet: { color: "violet", labelJa: "紫（特殊・象徴）", hex: "#8b5cf6" },
};

export interface WorldGraphNodePosition {
  readonly x: number;
  readonly y: number;
}

/**
 * 設定同士の有向・双方向関係。
 * 対象記事の内容は複製せず、不変の `WorldBibleEntry.entryId` 参照のみを保持する。
 */
export interface WorldRelationEdge {
  readonly relationId: string;
  readonly sourceEntryId: string;
  readonly targetEntryId: string;
  readonly label: string;
  readonly direction: WorldRelationDirection;
  readonly category: WorldRelationCategory;
  /** 根拠となる設定記事の不変 ID（世界のルール・文化・ブランド規定・国・組織など） */
  readonly evidenceEntryId: string | null;
  readonly evidenceNote: string;
  readonly updatedAtIso: string;
}

/**
 * 人物・商品・小組織などの「所属（組織・国・文化圏・グループ）」リンク。
 * 対象記事の内容は複製せず、不変 `entryId` で紐づける。
 */
export interface WorldAffiliationLink {
  readonly affiliationId: string;
  readonly memberEntryId: string;
  readonly groupEntryId: string;
  readonly roleLabel: string;
  readonly evidenceEntryId: string | null;
  readonly evidenceNote: string;
  readonly updatedAtIso: string;
}

export interface WorldStageMapConfig {
  readonly mapTitle: string;
  readonly scaleLabel: string;
  readonly backgroundImageUrl: string | null;
  readonly backgroundImageName: string | null;
}

/**
 * 舞台地図・ロケ地図上の地点ピン。
 * 場所の説明や背景見本は複製せず、不変の `locationEntryId` で単一正本を参照する。
 */
export interface WorldMapPin {
  readonly pinId: string;
  readonly locationEntryId: string;
  readonly xPercent: number;
  readonly yPercent: number;
  readonly color: WorldMapPinColor;
  readonly regionNote: string;
  readonly updatedAtIso: string;
}

export interface WorldGraphMapDocument {
  readonly version: 1;
  readonly relations: WorldRelationEdge[];
  readonly affiliations: WorldAffiliationLink[];
  readonly pins: WorldMapPin[];
  readonly nodePositions: Record<string, WorldGraphNodePosition>;
  readonly mapsByScopeKey: Record<string, WorldStageMapConfig>;
}

export interface ResolvedGraphRelation {
  readonly edge: WorldRelationEdge;
  readonly sourceEntry: WorldBibleEntry;
  readonly targetEntry: WorldBibleEntry;
  readonly evidenceEntry: WorldBibleEntry | null;
  readonly pairIndex: number;
  readonly pairTotal: number;
}

export interface ResolvedGraphAffiliation {
  readonly link: WorldAffiliationLink;
  readonly memberEntry: WorldBibleEntry;
  readonly groupEntry: WorldBibleEntry;
  readonly evidenceEntry: WorldBibleEntry | null;
}

export interface ResolvedEntryCutAppearance {
  readonly clipId: string;
  readonly clipName: string;
  readonly sceneId: string | null;
  readonly sceneTitle: string | null;
  readonly sourceLevel: CastingScopeLevel | null;
  readonly timeOfDay: string | null;
  readonly weather: string | null;
  readonly locationTitle: string | null;
}

export interface ResolvedGraphNode {
  readonly entry: WorldBibleEntry;
  readonly position: WorldGraphNodePosition;
  readonly isPinnedOnMap: boolean;
  readonly mapPinId: string | null;
  readonly affiliations: ResolvedGraphAffiliation[];
  readonly members: ResolvedGraphAffiliation[];
  readonly outgoingRelations: ResolvedGraphRelation[];
  readonly incomingRelations: ResolvedGraphRelation[];
  readonly cutAppearances: ResolvedEntryCutAppearance[];
}

export interface ResolvedAffiliationGroupHull {
  readonly groupEntry: WorldBibleEntry;
  readonly members: ResolvedGraphAffiliation[];
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface ResolvedWorldGraphView {
  readonly nodes: ResolvedGraphNode[];
  readonly edges: ResolvedGraphRelation[];
  readonly affiliationHulls: ResolvedAffiliationGroupHull[];
  readonly hiddenByKindCount: number;
  readonly totalVisibleEntriesCount: number;
}

export interface ResolvedLocationCutCastMember {
  readonly entryId: string;
  readonly displayTitle: string;
  readonly subjectKind: "character" | "product";
  readonly costumeOrColor: string | null;
}

export interface ResolvedLocationCutAppearance {
  readonly clipId: string;
  readonly clipName: string;
  readonly orderIndex: number;
  readonly sceneId: string | null;
  readonly sceneTitle: string | null;
  readonly sourceLevel: CastingScopeLevel | null;
  readonly timeOfDay: string | null;
  readonly weather: string | null;
  readonly castMembers: ResolvedLocationCutCastMember[];
}

export interface ResolvedLocationSceneAppearance {
  readonly sceneId: string;
  readonly sceneTitle: string;
  readonly kindTag: string;
  readonly cutCount: number;
}

export interface ResolvedMapPin {
  readonly pin: WorldMapPin;
  readonly locationEntry: WorldBibleEntry;
  readonly linkedSamples: ResolvedLinkedSample[];
  readonly appearingCuts: ResolvedLocationCutAppearance[];
  readonly appearingScenes: ResolvedLocationSceneAppearance[];
  readonly relatedRelationCount: number;
}

export interface ResolvedWorldStageMapView {
  readonly mapScopeKey: string;
  readonly mapConfig: WorldStageMapConfig;
  readonly pins: ResolvedMapPin[];
  readonly unpinnedLocationEntries: WorldBibleEntry[];
  readonly totalLocationEntriesCount: number;
}

export const GRAPH_NODE_WIDTH = 186;
export const GRAPH_NODE_HEIGHT = 68;
export const GRAPH_LABEL_PILL_HEIGHT = 24;

export interface WorldGraphPillMetrics {
  readonly labelText: string;
  readonly fullPillText: string;
  readonly width: number;
  readonly height: number;
}

export interface WorldGraphEdgeLayout {
  readonly relationId: string;
  readonly pathD: string;
  readonly controlX: number;
  readonly controlY: number;
  readonly labelX: number;
  readonly labelY: number;
  readonly pillX: number;
  readonly pillY: number;
  readonly pillWidth: number;
  readonly pillHeight: number;
  readonly fullPillText: string;
}

interface BoxRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function truncateGraphPillLabel(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function computeRelationPillMetrics(
  label: string,
  hasEvidence: boolean,
): WorldGraphPillMetrics {
  const labelText = truncateGraphPillLabel(label, 14);
  const fullPillText = hasEvidence ? `根拠付 · ${labelText}` : labelText;
  const width = Math.max(92, Math.ceil(fullPillText.length * 11.4 + 22));
  return {
    labelText,
    fullPillText,
    width,
    height: GRAPH_LABEL_PILL_HEIGHT,
  };
}

function rectsIntersectWithMargin(a: BoxRect, b: BoxRect, margin = 0): boolean {
  return (
    a.x < b.x + b.width + margin &&
    a.x + a.width + margin > b.x &&
    a.y < b.y + b.height + margin &&
    a.y + a.height + margin > b.y
  );
}

function computeNodeBorderAnchor(
  centerX: number,
  centerY: number,
  dirX: number,
  dirY: number,
  dist: number,
  margin: number,
): { readonly x: number; readonly y: number } {
  const hw = GRAPH_NODE_WIDTH / 2 + margin;
  const hh = GRAPH_NODE_HEIGHT / 2 + margin;
  const scaleX = Math.abs(dirX) > 1e-6 ? hw / Math.abs(dirX) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(dirY) > 1e-6 ? hh / Math.abs(dirY) : Number.POSITIVE_INFINITY;
  const inset = Math.min(dist * 0.42, Math.min(scaleX, scaleY));
  return {
    x: centerX + dirX * inset,
    y: centerY + dirY * inset,
  };
}

function evaluateQuadBezierPoint(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): { readonly x: number; readonly y: number } {
  const mt = 1 - t;
  return {
    x: mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
    y: mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
  };
}

/**
 * すべてのノードカード外接矩形および既配置の関係ラベル札との交差を避けるように、
 * 各関係エッジの二次ベジェ曲線と説明札の配置座標を一括算出する。
 */
export function computeWorldGraphEdgeLayouts(
  edges: readonly ResolvedGraphRelation[],
  nodePositions: ReadonlyMap<string, WorldGraphNodePosition>,
): ReadonlyMap<string, WorldGraphEdgeLayout> {
  const layouts = new Map<string, WorldGraphEdgeLayout>();
  const nodeObstacles: Array<BoxRect & { readonly entryId: string }> = [];
  for (const [entryId, pos] of nodePositions) {
    nodeObstacles.push({
      entryId,
      x: pos.x,
      y: pos.y,
      width: GRAPH_NODE_WIDTH,
      height: GRAPH_NODE_HEIGHT,
    });
  }

  const placedPills: BoxRect[] = [];
  const tCandidates = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74] as const;

  for (const rel of edges) {
    const sourcePos = nodePositions.get(rel.sourceEntry.entryId);
    const targetPos = nodePositions.get(rel.targetEntry.entryId);
    if (!sourcePos || !targetPos) continue;

    const pillMetrics = computeRelationPillMetrics(rel.edge.label, rel.evidenceEntry !== null);
    const sx = sourcePos.x + GRAPH_NODE_WIDTH / 2;
    const sy = sourcePos.y + GRAPH_NODE_HEIGHT / 2;
    const tx = targetPos.x + GRAPH_NODE_WIDTH / 2;
    const ty = targetPos.y + GRAPH_NODE_HEIGHT / 2;

    const dx = tx - sx;
    const dy = ty - sy;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / dist;
    const uy = dy / dist;

    const startPt = computeNodeBorderAnchor(sx, sy, ux, uy, dist, 2);
    const endPt = computeNodeBorderAnchor(tx, ty, -ux, -uy, dist, 6);
    const x1 = startPt.x;
    const y1 = startPt.y;
    const x2 = endPt.x;
    const y2 = endPt.y;

    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const isHorizontalRow = Math.abs(dy) < 48;
    const nx = isHorizontalRow ? 0 : -uy;
    const ny = isHorizontalRow ? 1 : ux;

    const curveOffsets: number[] =
      rel.pairTotal <= 1
        ? isHorizontalRow
          ? [96, -96, 136, -136, 180, -180, 224, -224, 272, -272, 324, -324]
          : [0, 40, -40, 82, -82, 126, -126, 174, -174, 226, -226, 282, -282, 342, -342]
        : (() => {
            const base = (rel.pairIndex - (rel.pairTotal - 1) / 2) * 64;
            return [
              base,
              base + 44,
              base - 44,
              base + 92,
              base - 92,
              base + 144,
              base - 144,
              base + 200,
              base - 200,
            ];
          })();

    const scoreCandidate = (cx: number, cy: number, lx: number, ly: number, offsetCost: number) => {
      const pillX = Math.round(lx - pillMetrics.width / 2);
      const pillY = Math.round(ly - pillMetrics.height / 2);
      const pillRect: BoxRect = {
        x: pillX,
        y: pillY,
        width: pillMetrics.width,
        height: pillMetrics.height,
      };

      let hardNodeHits = 0;
      let nearNodeHits = 0;
      for (const nodeRect of nodeObstacles) {
        if (rectsIntersectWithMargin(pillRect, nodeRect, 0)) {
          hardNodeHits += 1;
        } else if (rectsIntersectWithMargin(pillRect, nodeRect, 10)) {
          nearNodeHits += 1;
        }
      }

      let hardPillHits = 0;
      let nearPillHits = 0;
      for (const otherPill of placedPills) {
        if (rectsIntersectWithMargin(pillRect, otherPill, 0)) {
          hardPillHits += 1;
        } else if (rectsIntersectWithMargin(pillRect, otherPill, 8)) {
          nearPillHits += 1;
        }
      }

      let curveCrossings = 0;
      for (const sampleT of [0.18, 0.3, 0.42, 0.58, 0.7, 0.82]) {
        const pt = evaluateQuadBezierPoint(x1, y1, cx, cy, x2, y2, sampleT);
        const ptRect: BoxRect = { x: pt.x - 3, y: pt.y - 3, width: 6, height: 6 };
        for (const nodeRect of nodeObstacles) {
          if (
            nodeRect.entryId === rel.sourceEntry.entryId ||
            nodeRect.entryId === rel.targetEntry.entryId
          ) {
            continue;
          }
          if (rectsIntersectWithMargin(ptRect, nodeRect, 4)) {
            curveCrossings += 1;
            break;
          }
        }
      }

      const outOfBounds = (pillX < 16 ? 1 : 0) + (pillY < 16 ? 1 : 0);
      const score =
        hardNodeHits * 1_000_000 +
        hardPillHits * 100_000 +
        outOfBounds * 50_000 +
        nearNodeHits * 2_000 +
        nearPillHits * 1_000 +
        curveCrossings * 300 +
        offsetCost;

      return {
        cx,
        cy,
        lx,
        ly,
        pillRect,
        hardNodeHits,
        hardPillHits,
        outOfBounds,
        score,
      };
    };

    let best: ReturnType<typeof scoreCandidate> | null = null;

    for (const offset of curveOffsets) {
      const cx = midX + nx * offset;
      const cy = midY + ny * offset;
      for (const t of tCandidates) {
        const pt = evaluateQuadBezierPoint(x1, y1, cx, cy, x2, y2, t);
        const cand = scoreCandidate(
          cx,
          cy,
          pt.x,
          pt.y,
          Math.abs(offset) * 0.65 + Math.abs(t - 0.5) * 160,
        );
        if (!best || cand.score < best.score) {
          best = cand;
        }
      }
    }

    // Fallback spiral search if dense manual placement caused all standard arc candidates to collide
    if (!best || best.hardNodeHits > 0 || best.hardPillHits > 0 || best.outOfBounds > 0) {
      for (let radius = 48; radius <= 520; radius += 36) {
        for (let step = 0; step < 16; step += 1) {
          const angle = (step * Math.PI * 2) / 16;
          const lx = midX + Math.cos(angle) * radius;
          const ly = midY + Math.sin(angle) * radius;
          const cx = 2 * lx - 0.5 * (x1 + x2);
          const cy = 2 * ly - 0.5 * (y1 + y2);
          const cand = scoreCandidate(cx, cy, lx, ly, radius * 1.2);
          if (!best || cand.score < best.score) {
            best = cand;
          }
        }
        if (best && best.hardNodeHits === 0 && best.hardPillHits === 0 && best.outOfBounds === 0) {
          break;
        }
      }
    }

    if (!best) continue;
    const chosen = best;
    placedPills.push(chosen.pillRect);
    layouts.set(rel.edge.relationId, {
      relationId: rel.edge.relationId,
      pathD: `M ${Math.round(x1)} ${Math.round(y1)} Q ${Math.round(chosen.cx)} ${Math.round(chosen.cy)} ${Math.round(x2)} ${Math.round(y2)}`,
      controlX: Math.round(chosen.cx),
      controlY: Math.round(chosen.cy),
      labelX: Math.round(chosen.lx),
      labelY: Math.round(chosen.ly),
      pillX: chosen.pillRect.x,
      pillY: chosen.pillRect.y,
      pillWidth: chosen.pillRect.width,
      pillHeight: chosen.pillRect.height,
      fullPillText: pillMetrics.fullPillText,
    });
  }

  return layouts;
}

let graphMapIdSeq = 0;

export function generateGraphMapId(prefix: "rel" | "aff" | "pin", nowMs = Date.now()): string {
  graphMapIdSeq += 1;
  const suffix = graphMapIdSeq.toString(36).padStart(3, "0");
  const stamp = Math.max(0, Math.floor(nowMs)).toString(36);
  return `${prefix}_${stamp}_${suffix}`;
}

export function resolveMapScopeKey(context?: WorldBibleContext | null): string {
  if (context?.seriesId?.trim() && context.sharedScopeId !== null) {
    return `series:${context.seriesId.trim()}`;
  }
  if (context?.projectId?.trim()) {
    return `project:${context.projectId.trim()}`;
  }
  return "project:__default__";
}

export function createDefaultStageMapConfig(): WorldStageMapConfig {
  return {
    mapTitle: "舞台地図",
    scaleLabel: "基準グリッド（自由縮尺）",
    backgroundImageUrl: null,
    backgroundImageName: null,
  };
}

export function createEmptyWorldGraphMapDocument(): WorldGraphMapDocument {
  return {
    version: 1,
    relations: [],
    affiliations: [],
    pins: [],
    nodePositions: {},
    mapsByScopeKey: {},
  };
}

export function cloneWorldGraphMapDocument(doc: WorldGraphMapDocument): WorldGraphMapDocument {
  const nodePositions: Record<string, WorldGraphNodePosition> = {};
  for (const [id, pos] of Object.entries(doc.nodePositions)) {
    nodePositions[id] = { x: pos.x, y: pos.y };
  }
  const mapsByScopeKey: Record<string, WorldStageMapConfig> = {};
  for (const [key, cfg] of Object.entries(doc.mapsByScopeKey)) {
    mapsByScopeKey[key] = { ...cfg };
  }
  return {
    version: 1,
    relations: doc.relations.map((r) => ({ ...r })),
    affiliations: doc.affiliations.map((a) => ({ ...a })),
    pins: doc.pins.map((p) => ({ ...p })),
    nodePositions,
    mapsByScopeKey,
  };
}

function clampPinPercent(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(min, Math.min(max, Math.round(value * 10) / 10));
}

function isValidRelationCategory(raw: unknown): raw is WorldRelationCategory {
  return (
    typeof raw === "string" && WORLD_RELATION_CATEGORY_ORDER.includes(raw as WorldRelationCategory)
  );
}

function isValidPinColor(raw: unknown): raw is WorldMapPinColor {
  return typeof raw === "string" && raw in WORLD_MAP_PIN_COLOR_META;
}

export function normalizeWorldGraphMapDocument(raw: unknown): WorldGraphMapDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<WorldGraphMapDocument>;
  const nowIso = new Date().toISOString();

  const relations: WorldRelationEdge[] = Array.isArray(candidate.relations)
    ? candidate.relations
        .filter((item): item is WorldRelationEdge => Boolean(item && typeof item === "object"))
        .map((item) => ({
          relationId:
            typeof item.relationId === "string" && item.relationId.trim()
              ? item.relationId.trim()
              : generateGraphMapId("rel"),
          sourceEntryId: typeof item.sourceEntryId === "string" ? item.sourceEntryId.trim() : "",
          targetEntryId: typeof item.targetEntryId === "string" ? item.targetEntryId.trim() : "",
          label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : "関連",
          direction: (item.direction === "bidirectional"
            ? "bidirectional"
            : "directed") as WorldRelationDirection,
          category: isValidRelationCategory(item.category) ? item.category : "custom",
          evidenceEntryId:
            typeof item.evidenceEntryId === "string" && item.evidenceEntryId.trim()
              ? item.evidenceEntryId.trim()
              : null,
          evidenceNote: typeof item.evidenceNote === "string" ? item.evidenceNote : "",
          updatedAtIso: typeof item.updatedAtIso === "string" ? item.updatedAtIso : nowIso,
        }))
        .filter(
          (item) =>
            item.sourceEntryId.length > 0 &&
            item.targetEntryId.length > 0 &&
            item.sourceEntryId !== item.targetEntryId,
        )
    : [];

  const affiliations: WorldAffiliationLink[] = Array.isArray(candidate.affiliations)
    ? candidate.affiliations
        .filter((item): item is WorldAffiliationLink => Boolean(item && typeof item === "object"))
        .map((item) => ({
          affiliationId:
            typeof item.affiliationId === "string" && item.affiliationId.trim()
              ? item.affiliationId.trim()
              : generateGraphMapId("aff"),
          memberEntryId: typeof item.memberEntryId === "string" ? item.memberEntryId.trim() : "",
          groupEntryId: typeof item.groupEntryId === "string" ? item.groupEntryId.trim() : "",
          roleLabel: typeof item.roleLabel === "string" ? item.roleLabel.trim() : "",
          evidenceEntryId:
            typeof item.evidenceEntryId === "string" && item.evidenceEntryId.trim()
              ? item.evidenceEntryId.trim()
              : null,
          evidenceNote: typeof item.evidenceNote === "string" ? item.evidenceNote : "",
          updatedAtIso: typeof item.updatedAtIso === "string" ? item.updatedAtIso : nowIso,
        }))
        .filter(
          (item) =>
            item.memberEntryId.length > 0 &&
            item.groupEntryId.length > 0 &&
            item.memberEntryId !== item.groupEntryId,
        )
    : [];

  const seenPinLocations = new Set<string>();
  const pins: WorldMapPin[] = [];
  if (Array.isArray(candidate.pins)) {
    for (const item of candidate.pins) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<WorldMapPin>;
      const locationEntryId =
        typeof obj.locationEntryId === "string" ? obj.locationEntryId.trim() : "";
      if (!locationEntryId || seenPinLocations.has(locationEntryId)) continue;
      seenPinLocations.add(locationEntryId);
      pins.push({
        pinId:
          typeof obj.pinId === "string" && obj.pinId.trim()
            ? obj.pinId.trim()
            : generateGraphMapId("pin"),
        locationEntryId,
        xPercent: clampPinPercent(Number(obj.xPercent ?? 50), 4, 96),
        yPercent: clampPinPercent(Number(obj.yPercent ?? 50), 6, 94),
        color: isValidPinColor(obj.color) ? obj.color : "emerald",
        regionNote: typeof obj.regionNote === "string" ? obj.regionNote : "",
        updatedAtIso: typeof obj.updatedAtIso === "string" ? obj.updatedAtIso : nowIso,
      });
    }
  }

  const nodePositions: Record<string, WorldGraphNodePosition> = {};
  if (candidate.nodePositions && typeof candidate.nodePositions === "object") {
    for (const [entryId, pos] of Object.entries(candidate.nodePositions)) {
      if (!pos || typeof pos !== "object") continue;
      const x = Number(pos.x);
      const y = Number(pos.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        nodePositions[entryId] = { x: Math.round(x), y: Math.round(y) };
      }
    }
  }

  const mapsByScopeKey: Record<string, WorldStageMapConfig> = {};
  if (candidate.mapsByScopeKey && typeof candidate.mapsByScopeKey === "object") {
    for (const [key, cfg] of Object.entries(candidate.mapsByScopeKey)) {
      if (!cfg || typeof cfg !== "object") continue;
      mapsByScopeKey[key] = {
        mapTitle:
          typeof cfg.mapTitle === "string" && cfg.mapTitle.trim()
            ? cfg.mapTitle.trim()
            : "舞台地図",
        scaleLabel:
          typeof cfg.scaleLabel === "string" && cfg.scaleLabel.trim()
            ? cfg.scaleLabel.trim()
            : "基準グリッド（自由縮尺）",
        backgroundImageUrl:
          typeof cfg.backgroundImageUrl === "string" && cfg.backgroundImageUrl.trim()
            ? cfg.backgroundImageUrl.trim()
            : null,
        backgroundImageName:
          typeof cfg.backgroundImageName === "string" && cfg.backgroundImageName.trim()
            ? cfg.backgroundImageName.trim()
            : null,
      };
    }
  }

  return {
    version: 1,
    relations,
    affiliations,
    pins,
    nodePositions,
    mapsByScopeKey,
  };
}

export interface UpsertRelationInput {
  readonly relationId?: string;
  readonly sourceEntryId: string;
  readonly targetEntryId: string;
  readonly label: string;
  readonly direction?: WorldRelationDirection;
  readonly category?: WorldRelationCategory;
  readonly evidenceEntryId?: string | null;
  readonly evidenceNote?: string;
  readonly nowIso?: string;
}

export function upsertWorldRelation(
  doc: WorldGraphMapDocument,
  input: UpsertRelationInput,
): { readonly document: WorldGraphMapDocument; readonly relation: WorldRelationEdge | null } {
  const sourceEntryId = input.sourceEntryId.trim();
  const targetEntryId = input.targetEntryId.trim();
  if (!sourceEntryId || !targetEntryId || sourceEntryId === targetEntryId) {
    return { document: doc, relation: null };
  }
  const nowIso = input.nowIso ?? new Date().toISOString();
  const relationId = input.relationId?.trim() || generateGraphMapId("rel");
  const nextRelation: WorldRelationEdge = {
    relationId,
    sourceEntryId,
    targetEntryId,
    label: input.label.trim() || "関連",
    direction: input.direction === "bidirectional" ? "bidirectional" : "directed",
    category: input.category ?? "custom",
    evidenceEntryId: input.evidenceEntryId?.trim() || null,
    evidenceNote: (input.evidenceNote ?? "").trim(),
    updatedAtIso: nowIso,
  };
  const existingIdx = doc.relations.findIndex((r) => r.relationId === relationId);
  const nextRelations =
    existingIdx >= 0
      ? doc.relations.map((r, idx) => (idx === existingIdx ? nextRelation : r))
      : [...doc.relations, nextRelation];

  return {
    document: { ...doc, relations: nextRelations },
    relation: nextRelation,
  };
}

export function reverseWorldRelation(
  doc: WorldGraphMapDocument,
  relationId: string,
  nowIso = new Date().toISOString(),
): WorldGraphMapDocument {
  const nextRelations = doc.relations.map((rel) =>
    rel.relationId === relationId
      ? {
          ...rel,
          sourceEntryId: rel.targetEntryId,
          targetEntryId: rel.sourceEntryId,
          updatedAtIso: nowIso,
        }
      : rel,
  );
  return { ...doc, relations: nextRelations };
}

export function removeWorldRelation(
  doc: WorldGraphMapDocument,
  relationId: string,
): WorldGraphMapDocument {
  return {
    ...doc,
    relations: doc.relations.filter((r) => r.relationId !== relationId),
  };
}

export interface UpsertAffiliationInput {
  readonly affiliationId?: string;
  readonly memberEntryId: string;
  readonly groupEntryId: string;
  readonly roleLabel?: string;
  readonly evidenceEntryId?: string | null;
  readonly evidenceNote?: string;
  readonly nowIso?: string;
}

export function upsertWorldAffiliation(
  doc: WorldGraphMapDocument,
  input: UpsertAffiliationInput,
): { readonly document: WorldGraphMapDocument; readonly affiliation: WorldAffiliationLink | null } {
  const memberEntryId = input.memberEntryId.trim();
  const groupEntryId = input.groupEntryId.trim();
  if (!memberEntryId || !groupEntryId || memberEntryId === groupEntryId) {
    return { document: doc, affiliation: null };
  }
  const nowIso = input.nowIso ?? new Date().toISOString();
  const existingByPair = doc.affiliations.find(
    (a) => a.memberEntryId === memberEntryId && a.groupEntryId === groupEntryId,
  );
  const affiliationId =
    input.affiliationId?.trim() || existingByPair?.affiliationId || generateGraphMapId("aff");
  const nextAffiliation: WorldAffiliationLink = {
    affiliationId,
    memberEntryId,
    groupEntryId,
    roleLabel: (input.roleLabel ?? "").trim(),
    evidenceEntryId: input.evidenceEntryId?.trim() || null,
    evidenceNote: (input.evidenceNote ?? "").trim(),
    updatedAtIso: nowIso,
  };
  const existingIdx = doc.affiliations.findIndex((a) => a.affiliationId === affiliationId);
  const nextAffiliations =
    existingIdx >= 0
      ? doc.affiliations.map((a, idx) => (idx === existingIdx ? nextAffiliation : a))
      : [...doc.affiliations, nextAffiliation];

  return {
    document: { ...doc, affiliations: nextAffiliations },
    affiliation: nextAffiliation,
  };
}

export function removeWorldAffiliation(
  doc: WorldGraphMapDocument,
  affiliationId: string,
): WorldGraphMapDocument {
  return {
    ...doc,
    affiliations: doc.affiliations.filter((a) => a.affiliationId !== affiliationId),
  };
}

export function setGraphNodePosition(
  doc: WorldGraphMapDocument,
  entryId: string,
  position: WorldGraphNodePosition,
): WorldGraphMapDocument {
  const cleanId = entryId.trim();
  if (!cleanId) return doc;
  return {
    ...doc,
    nodePositions: {
      ...doc.nodePositions,
      [cleanId]: {
        x: Math.round(position.x),
        y: Math.round(position.y),
      },
    },
  };
}

/**
 * 所属グループと種別を考慮して、重なりにくいデフォルト座標を計算する。
 */
export function computeAutoGraphPositions(
  entries: readonly WorldBibleEntry[],
  affiliations: readonly WorldAffiliationLink[],
): Record<string, WorldGraphNodePosition> {
  const positions: Record<string, WorldGraphNodePosition> = {};
  if (entries.length === 0) return positions;

  const entryIds = new Set(entries.map((e) => e.entryId));
  const membersByGroup = new Map<string, string[]>();
  const primaryGroupByMember = new Map<string, string>();

  for (const aff of affiliations) {
    if (!entryIds.has(aff.memberEntryId) || !entryIds.has(aff.groupEntryId)) continue;
    if (!primaryGroupByMember.has(aff.memberEntryId)) {
      primaryGroupByMember.set(aff.memberEntryId, aff.groupEntryId);
    }
    const bucket = membersByGroup.get(aff.groupEntryId) ?? [];
    if (!bucket.includes(aff.memberEntryId)) {
      bucket.push(aff.memberEntryId);
      membersByGroup.set(aff.groupEntryId, bucket);
    }
  }

  const placed = new Set<string>();
  let cursorX = 72;
  const topRowY = 92;
  let maxClusterBottomY = topRowY + GRAPH_NODE_HEIGHT;

  // 1. Place affiliated clusters first with generous corridors so group hulls and edge labels stay clear
  for (const [groupId, memberIds] of membersByGroup) {
    if (!entryIds.has(groupId)) continue;
    const unplacedMembers = memberIds.filter((memberId) => !placed.has(memberId));
    if (placed.has(groupId) && unplacedMembers.length === 0) continue;

    if (!placed.has(groupId)) {
      const cols = Math.max(1, Math.min(2, memberIds.length));
      const clusterWidth = cols * 270;
      const groupCenterX = cursorX + Math.max(0, (clusterWidth - GRAPH_NODE_WIDTH) / 2);

      positions[groupId] = { x: Math.round(groupCenterX), y: topRowY };
      placed.add(groupId);

      unplacedMembers.forEach((memberId, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const y = Math.round(topRowY + 148 + row * 136);
        positions[memberId] = {
          x: Math.round(cursorX + col * 268),
          y,
        };
        placed.add(memberId);
        maxClusterBottomY = Math.max(maxClusterBottomY, y + GRAPH_NODE_HEIGHT);
      });

      cursorX += Math.max(320, clusterWidth + 92);
    } else {
      // Group was already placed as a member of an upper group: arrange its sub-members cleanly in the next column
      const parentPos = positions[groupId];
      const subCols = Math.max(1, Math.min(2, unplacedMembers.length));
      const subBaseX = Math.max(cursorX, parentPos.x + 280);
      unplacedMembers.forEach((memberId, idx) => {
        const col = idx % subCols;
        const row = Math.floor(idx / subCols);
        const y = Math.round(parentPos.y + row * 136);
        positions[memberId] = {
          x: Math.round(subBaseX + col * 268),
          y,
        };
        placed.add(memberId);
        maxClusterBottomY = Math.max(maxClusterBottomY, y + GRAPH_NODE_HEIGHT);
      });
      cursorX = Math.max(cursorX, subBaseX + subCols * 268 + 80);
    }
  }

  // 2. Place remaining ungrouped entries in spacious rows so curved relation labels fit cleanly between cards
  const remaining = entries.filter((e) => !placed.has(e.entryId));
  const bandCols = Math.max(2, Math.min(3, Math.ceil(Math.sqrt(Math.max(1, remaining.length)))));
  const baseStartX = placed.size > 0 ? 72 : 84;
  const baseStartY = placed.size > 0 ? Math.max(430, maxClusterBottomY + 136) : 96;

  remaining.forEach((entry, idx) => {
    const col = idx % bandCols;
    const row = Math.floor(idx / bandCols);
    positions[entry.entryId] = {
      x: Math.round(baseStartX + col * 336),
      y: Math.round(baseStartY + row * 168),
    };
  });

  return positions;
}

export interface UpsertMapPinInput {
  readonly pinId?: string;
  readonly locationEntryId: string;
  readonly xPercent: number;
  readonly yPercent: number;
  readonly color?: WorldMapPinColor;
  readonly regionNote?: string;
  readonly nowIso?: string;
}

export function upsertWorldMapPin(
  doc: WorldGraphMapDocument,
  input: UpsertMapPinInput,
): { readonly document: WorldGraphMapDocument; readonly pin: WorldMapPin | null } {
  const locationEntryId = input.locationEntryId.trim();
  if (!locationEntryId) return { document: doc, pin: null };
  const nowIso = input.nowIso ?? new Date().toISOString();
  const existing = doc.pins.find(
    (p) => (input.pinId && p.pinId === input.pinId) || p.locationEntryId === locationEntryId,
  );
  const nextPin: WorldMapPin = {
    pinId: existing?.pinId ?? input.pinId?.trim() ?? generateGraphMapId("pin"),
    locationEntryId,
    xPercent: clampPinPercent(input.xPercent, 4, 96),
    yPercent: clampPinPercent(input.yPercent, 6, 94),
    color: input.color ?? existing?.color ?? "emerald",
    regionNote:
      input.regionNote !== undefined ? input.regionNote.trim() : (existing?.regionNote ?? ""),
    updatedAtIso: nowIso,
  };
  const nextPins = existing
    ? doc.pins.map((p) => (p.pinId === existing.pinId ? nextPin : p))
    : [...doc.pins, nextPin];

  return {
    document: { ...doc, pins: nextPins },
    pin: nextPin,
  };
}

export function moveWorldMapPin(
  doc: WorldGraphMapDocument,
  pinId: string,
  xPercent: number,
  yPercent: number,
  nowIso = new Date().toISOString(),
): WorldGraphMapDocument {
  return {
    ...doc,
    pins: doc.pins.map((p) =>
      p.pinId === pinId
        ? {
            ...p,
            xPercent: clampPinPercent(xPercent, 4, 96),
            yPercent: clampPinPercent(yPercent, 6, 94),
            updatedAtIso: nowIso,
          }
        : p,
    ),
  };
}

export function removeWorldMapPin(
  doc: WorldGraphMapDocument,
  pinId: string,
): WorldGraphMapDocument {
  return {
    ...doc,
    pins: doc.pins.filter((p) => p.pinId !== pinId),
  };
}

export function updateStageMapConfig(
  doc: WorldGraphMapDocument,
  mapScopeKey: string,
  patch: Partial<WorldStageMapConfig>,
): WorldGraphMapDocument {
  const current = doc.mapsByScopeKey[mapScopeKey] ?? createDefaultStageMapConfig();
  return {
    ...doc,
    mapsByScopeKey: {
      ...doc.mapsByScopeKey,
      [mapScopeKey]: {
        mapTitle:
          patch.mapTitle !== undefined ? patch.mapTitle.trim() || "舞台地図" : current.mapTitle,
        scaleLabel:
          patch.scaleLabel !== undefined
            ? patch.scaleLabel.trim() || "基準グリッド（自由縮尺）"
            : current.scaleLabel,
        backgroundImageUrl:
          patch.backgroundImageUrl !== undefined
            ? patch.backgroundImageUrl
            : current.backgroundImageUrl,
        backgroundImageName:
          patch.backgroundImageName !== undefined
            ? patch.backgroundImageName
            : current.backgroundImageName,
      },
    },
  };
}

/**
 * 任意の不変 `entryId` が登場するカット一覧を `#508` の 5 階層カスケード解決から収集する。
 */
export function resolveEntryCutAppearances(
  entryId: string,
  visibleEntries: readonly WorldBibleEntry[],
  castingDocument: ShotCastingDocument,
  context: WorldBibleContext,
  timeline?: TimelineSnapshotDto_Serialize | null,
): ResolvedEntryCutAppearance[] {
  const cleanId = entryId.trim();
  if (!cleanId) return [];
  const cuts = extractTimelineCuts(timeline ?? null, castingDocument.manualCuts, context.projectId);
  if (cuts.length === 0) return [];

  const sceneById = new Map(castingDocument.scenes.map((s) => [s.sceneId, s]));
  const appearances: ResolvedEntryCutAppearance[] = [];

  for (const cut of cuts) {
    const sceneId = castingDocument.clipToSceneMap[cut.clipId] ?? null;
    const resolved = resolveShotCastingContext(
      castingDocument,
      {
        targetLevel: "cut",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId,
        sceneId,
        clipId: cut.clipId,
        seriesSharingDisabled: context.sharedScopeId === null,
      },
      visibleEntries,
    );

    const matchedLocation =
      resolved.conditions.locationEntryId.status === "value" &&
      resolved.conditions.locationEntryId.effectiveValue === cleanId;
    const matchedCast = resolved.castMembers.find(
      (m) =>
        m.entryId === cleanId &&
        !m.presence.isExcluded &&
        (m.presence.status === "value"
          ? m.presence.effectiveValue === true
          : m.hasTargetCustomization),
    );

    if (!matchedLocation && !matchedCast) continue;

    appearances.push({
      clipId: cut.clipId,
      clipName: cut.clipName,
      sceneId,
      sceneTitle: sceneId ? (sceneById.get(sceneId)?.title ?? null) : null,
      sourceLevel: matchedLocation
        ? resolved.conditions.locationEntryId.sourceLevel
        : (matchedCast?.presence.sourceLevel ?? null),
      timeOfDay:
        resolved.conditions.timeOfDay.status === "value"
          ? resolved.conditions.timeOfDay.effectiveValue
          : null,
      weather:
        resolved.conditions.weather.status === "value"
          ? resolved.conditions.weather.effectiveValue
          : null,
      locationTitle: resolved.conditions.locationDisplayLabel,
    });
  }

  return appearances;
}

/**
 * 人物・組織・国・文化・世界のルール・商品・場所の相関図ビューを単一正本からリアルタイム解決する。
 */
export function resolveWorldGraphView(options: {
  readonly document: WorldGraphMapDocument;
  readonly visibleEntries: readonly WorldBibleEntry[];
  readonly enabledKinds: readonly WorldBibleEntryKind[];
  readonly castingDocument: ShotCastingDocument;
  readonly context: WorldBibleContext;
  readonly timeline?: TimelineSnapshotDto_Serialize | null;
}): ResolvedWorldGraphView {
  const { document, visibleEntries, enabledKinds, castingDocument, context, timeline } = options;
  const enabledSet = new Set<WorldBibleEntryKind>(enabledKinds);
  const allVisibleById = new Map<string, WorldBibleEntry>(
    visibleEntries.map((entry) => [entry.entryId, entry]),
  );

  const filteredEntries = visibleEntries.filter((entry) => enabledSet.has(entry.kind));
  const filteredById = new Map<string, WorldBibleEntry>(
    filteredEntries.map((entry) => [entry.entryId, entry]),
  );

  const pinByLocationId = new Map<string, WorldMapPin>(
    document.pins.map((pin) => [pin.locationEntryId, pin]),
  );

  // Resolve affiliations whose member & group are both currently visible
  const resolvedAffiliations: ResolvedGraphAffiliation[] = [];
  for (const link of document.affiliations) {
    const memberEntry = filteredById.get(link.memberEntryId);
    const groupEntry = filteredById.get(link.groupEntryId);
    if (!memberEntry || !groupEntry) continue;
    resolvedAffiliations.push({
      link,
      memberEntry,
      groupEntry,
      evidenceEntry: link.evidenceEntryId
        ? (allVisibleById.get(link.evidenceEntryId) ?? null)
        : null,
    });
  }

  // Compute deterministic auto positions for entries without explicit user position
  const autoPositions = computeAutoGraphPositions(filteredEntries, document.affiliations);

  // Resolve directed / bidirectional relation edges between currently visible nodes
  const visibleEdgesRaw = document.relations.filter(
    (edge) => filteredById.has(edge.sourceEntryId) && filteredById.has(edge.targetEntryId),
  );
  const pairTotals = new Map<string, number>();
  const pairCounters = new Map<string, number>();
  for (const edge of visibleEdgesRaw) {
    const pairKey = [edge.sourceEntryId, edge.targetEntryId].sort().join("::");
    pairTotals.set(pairKey, (pairTotals.get(pairKey) ?? 0) + 1);
  }

  const edges: ResolvedGraphRelation[] = [];
  for (const edge of visibleEdgesRaw) {
    const sourceEntry = filteredById.get(edge.sourceEntryId);
    const targetEntry = filteredById.get(edge.targetEntryId);
    if (!sourceEntry || !targetEntry) continue;
    const pairKey = [edge.sourceEntryId, edge.targetEntryId].sort().join("::");
    const pairIndex = pairCounters.get(pairKey) ?? 0;
    pairCounters.set(pairKey, pairIndex + 1);
    edges.push({
      edge,
      sourceEntry,
      targetEntry,
      // Evidence can live in ANY visible entry (e.g. world_rule or brand_rule even when filtered out as nodes)
      evidenceEntry: edge.evidenceEntryId
        ? (allVisibleById.get(edge.evidenceEntryId) ?? null)
        : null,
      pairIndex,
      pairTotal: pairTotals.get(pairKey) ?? 1,
    });
  }

  const nodes: ResolvedGraphNode[] = filteredEntries.map((entry) => {
    const pos = document.nodePositions[entry.entryId] ??
      autoPositions[entry.entryId] ?? { x: 80, y: 80 };
    const pin = pinByLocationId.get(entry.entryId) ?? null;
    return {
      entry,
      position: pos,
      isPinnedOnMap: pin !== null,
      mapPinId: pin?.pinId ?? null,
      affiliations: resolvedAffiliations.filter((a) => a.memberEntry.entryId === entry.entryId),
      members: resolvedAffiliations.filter((a) => a.groupEntry.entryId === entry.entryId),
      outgoingRelations: edges.filter((e) => e.sourceEntry.entryId === entry.entryId),
      incomingRelations: edges.filter((e) => e.targetEntry.entryId === entry.entryId),
      cutAppearances: resolveEntryCutAppearances(
        entry.entryId,
        visibleEntries,
        castingDocument,
        context,
        timeline,
      ),
    };
  });

  const nodeById = new Map<string, ResolvedGraphNode>(nodes.map((n) => [n.entry.entryId, n]));

  // Build bounding hulls for groups that have at least one visible member
  const hullsByGroupId = new Map<string, ResolvedGraphAffiliation[]>();
  for (const aff of resolvedAffiliations) {
    const list = hullsByGroupId.get(aff.groupEntry.entryId) ?? [];
    list.push(aff);
    hullsByGroupId.set(aff.groupEntry.entryId, list);
  }

  const affiliationHulls: ResolvedAffiliationGroupHull[] = [];
  for (const [groupId, members] of hullsByGroupId) {
    const groupNode = nodeById.get(groupId);
    if (!groupNode) continue;
    const involvedNodes = [
      groupNode,
      ...members
        .map((m) => nodeById.get(m.memberEntry.entryId))
        .filter((n): n is ResolvedGraphNode => n !== undefined),
    ];
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const node of involvedNodes) {
      minX = Math.min(minX, node.position.x);
      minY = Math.min(minY, node.position.y);
      maxX = Math.max(maxX, node.position.x + GRAPH_NODE_WIDTH);
      maxY = Math.max(maxY, node.position.y + GRAPH_NODE_HEIGHT);
    }
    const padX = 20;
    const padTop = 32;
    const padBottom = 18;
    affiliationHulls.push({
      groupEntry: groupNode.entry,
      members,
      bounds: {
        x: Math.round(minX - padX),
        y: Math.round(minY - padTop),
        width: Math.round(maxX - minX + padX * 2),
        height: Math.round(maxY - minY + padTop + padBottom),
      },
    });
  }

  return {
    nodes,
    edges,
    affiliationHulls,
    hiddenByKindCount: visibleEntries.length - filteredEntries.length,
    totalVisibleEntriesCount: visibleEntries.length,
  };
}

/**
 * 舞台地図・ロケ地図の地点ピンを単一正本（#507 設定・背景見本 + #508 場面・登場カット）からリアルタイム解決する。
 */
export function resolveWorldStageMapView(options: {
  readonly document: WorldGraphMapDocument;
  readonly visibleEntries: readonly WorldBibleEntry[];
  readonly libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  readonly castingDocument: ShotCastingDocument;
  readonly context: WorldBibleContext;
  readonly timeline?: TimelineSnapshotDto_Serialize | null;
}): ResolvedWorldStageMapView {
  const { document, visibleEntries, libraryEntries, castingDocument, context, timeline } = options;
  const mapScopeKey = resolveMapScopeKey(context);
  const mapConfig = document.mapsByScopeKey[mapScopeKey] ?? createDefaultStageMapConfig();

  const visibleById = new Map<string, WorldBibleEntry>(
    visibleEntries.map((entry) => [entry.entryId, entry]),
  );
  const locationEntries = visibleEntries.filter((entry) => entry.kind === "location");
  const cuts = extractTimelineCuts(timeline ?? null, castingDocument.manualCuts, context.projectId);
  const projectScenes = context.projectId
    ? castingDocument.scenes.filter((s) => s.projectId === context.projectId)
    : castingDocument.scenes;
  const sceneById = new Map(projectScenes.map((s) => [s.sceneId, s]));

  // Pre-resolve every cut's effective casting context once (avoids O(pins * cuts) rework)
  const resolvedCuts = cuts.map((cut) => {
    const sceneId = castingDocument.clipToSceneMap[cut.clipId] ?? null;
    const resolved = resolveShotCastingContext(
      castingDocument,
      {
        targetLevel: "cut",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId,
        sceneId,
        clipId: cut.clipId,
        seriesSharingDisabled: context.sharedScopeId === null,
      },
      visibleEntries,
    );
    return { cut, sceneId, resolved };
  });

  const resolvedScenes = projectScenes.map((scene) => {
    const resolved = resolveShotCastingContext(
      castingDocument,
      {
        targetLevel: "scene",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId,
        sceneId: scene.sceneId,
        seriesSharingDisabled: context.sharedScopeId === null,
      },
      visibleEntries,
    );
    const cutCount = resolvedCuts.filter((item) => item.sceneId === scene.sceneId).length;
    return { scene, resolved, cutCount };
  });

  const pinnedLocationIds = new Set<string>();
  const pins: ResolvedMapPin[] = [];

  for (const pin of document.pins) {
    const locationEntry = visibleById.get(pin.locationEntryId);
    if (!locationEntry) continue;
    pinnedLocationIds.add(locationEntry.entryId);

    const linkedSamples = resolveEntryLinkedSamples(locationEntry, libraryEntries);

    const appearingCuts: ResolvedLocationCutAppearance[] = [];
    for (const item of resolvedCuts) {
      if (
        item.resolved.conditions.locationEntryId.status === "value" &&
        item.resolved.conditions.locationEntryId.effectiveValue === locationEntry.entryId
      ) {
        const castMembers: ResolvedLocationCutCastMember[] = item.resolved.castMembers
          .filter(
            (m) =>
              !m.presence.isExcluded &&
              (m.presence.status === "value"
                ? m.presence.effectiveValue === true
                : m.hasTargetCustomization),
          )
          .map((m) => ({
            entryId: m.entryId,
            displayTitle: m.displayTitle,
            subjectKind: m.subjectKind,
            costumeOrColor:
              m.costumeOrColor.status === "value" ? m.costumeOrColor.effectiveValue : null,
          }));

        appearingCuts.push({
          clipId: item.cut.clipId,
          clipName: item.cut.clipName,
          orderIndex: item.cut.orderIndex,
          sceneId: item.sceneId,
          sceneTitle: item.sceneId ? (sceneById.get(item.sceneId)?.title ?? null) : null,
          sourceLevel: item.resolved.conditions.locationEntryId.sourceLevel,
          timeOfDay:
            item.resolved.conditions.timeOfDay.status === "value"
              ? item.resolved.conditions.timeOfDay.effectiveValue
              : null,
          weather:
            item.resolved.conditions.weather.status === "value"
              ? item.resolved.conditions.weather.effectiveValue
              : null,
          castMembers,
        });
      }
    }

    const appearingScenes: ResolvedLocationSceneAppearance[] = [];
    for (const item of resolvedScenes) {
      if (
        item.resolved.conditions.locationEntryId.status === "value" &&
        item.resolved.conditions.locationEntryId.effectiveValue === locationEntry.entryId
      ) {
        appearingScenes.push({
          sceneId: item.scene.sceneId,
          sceneTitle: item.scene.title,
          kindTag: item.scene.kindTag,
          cutCount: item.cutCount,
        });
      }
    }

    const relatedRelationCount = document.relations.filter(
      (rel) =>
        rel.sourceEntryId === locationEntry.entryId ||
        rel.targetEntryId === locationEntry.entryId ||
        rel.evidenceEntryId === locationEntry.entryId,
    ).length;

    pins.push({
      pin,
      locationEntry,
      linkedSamples,
      appearingCuts,
      appearingScenes,
      relatedRelationCount,
    });
  }

  const unpinnedLocationEntries = locationEntries.filter(
    (entry) => !pinnedLocationIds.has(entry.entryId),
  );

  return {
    mapScopeKey,
    mapConfig,
    pins,
    unpinnedLocationEntries,
    totalLocationEntriesCount: locationEntries.length,
  };
}
