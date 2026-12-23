import type { BlendModeDto, LayerDto_Serialize, LayerTransformDto } from "../../generated/bindings";

export const LAYER_COMPS_STORAGE_PREFIX = "shitateya:layerComps:v1:";

export interface LayerCompTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  scaleY?: number;
  flipX?: boolean;
  flipY?: boolean;
}

export type LayerCompStatus = "draft" | "proposed" | "approved";

export const LAYER_COMP_STATUS_ORDER: readonly LayerCompStatus[] = [
  "draft",
  "proposed",
  "approved",
];

export const LAYER_COMP_STATUS_META: Record<
  LayerCompStatus,
  { readonly labelJa: string; readonly badgeClass: string }
> = {
  draft: {
    labelJa: "作成中",
    badgeClass: "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
  },
  proposed: {
    labelJa: "提案中",
    badgeClass:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
  },
  approved: {
    labelJa: "承認済",
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
};

export interface LayerCompSnapshot {
  layerId: string;
  layerName?: string;
  visible: boolean;
  opacity: number;
  blendMode?: BlendModeDto;
  transform?: LayerCompTransform;
}

export interface LayerComp {
  id: string;
  name: string;
  note?: string;
  status?: LayerCompStatus;
  createdAt: string;
  updatedAt: string;
  captureVisibility: boolean;
  captureOpacity: boolean;
  capturePosition: boolean;
  layers: LayerCompSnapshot[];
}

export interface LayerCompCaptureOptions {
  id?: string;
  note?: string;
  status?: LayerCompStatus;
  captureVisibility?: boolean;
  captureOpacity?: boolean;
  capturePosition?: boolean;
  now?: string;
}

export interface UpdateLayerCompOptions {
  name?: string;
  note?: string;
  status?: LayerCompStatus;
  captureVisibility?: boolean;
  captureOpacity?: boolean;
  capturePosition?: boolean;
  now?: string;
}

export interface LayerCompApplyDelta {
  layerId: string;
  layerName: string;
  visible?: boolean;
  opacity?: number;
  blendMode?: BlendModeDto;
  transform?: LayerTransformDto;
}

export interface LayerCompApplyPlan {
  compId: string;
  compName: string;
  deltas: LayerCompApplyDelta[];
  skippedDeletedLayerIds: string[];
  skippedLockedLayerIds: string[];
  untrackedNewLayerIds: string[];
}

export interface ComputeLayerCompApplyPlanOptions {
  hideNewLayers?: boolean;
}

export interface LayerCompMutationTarget {
  onToggleVisibility?: (layerId: string, visible: boolean) => void | Promise<void>;
  onSetOpacity?: (layerId: string, opacity: number) => void | Promise<void>;
  onSetBlendMode?: (layerId: string, blendMode: BlendModeDto) => void | Promise<void>;
  onUpdateTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onApplyLayerComp?: (comp: LayerComp, plan: LayerCompApplyPlan) => void | Promise<void>;
}

const VALID_BLEND_MODES = new Set<BlendModeDto>([
  "normal",
  "darken",
  "multiply",
  "color_burn",
  "linear_burn",
  "lighten",
  "screen",
  "color_dodge",
  "linear_dodge",
  "overlay",
  "soft_light",
  "hard_light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
]);

const FLOAT_EPSILON = 0.001;
let compIdSequence = 0;

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      const storage = globalThis.localStorage;
      if (
        storage &&
        typeof storage.getItem === "function" &&
        typeof storage.setItem === "function"
      ) {
        return storage;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function clampOpacity(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Number(Math.max(0, Math.min(1, value)).toFixed(4));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function roundMetric(value: number): number {
  return Number(value.toFixed(4));
}

function generateCompId(): string {
  compIdSequence += 1;
  return `comp_${Date.now().toString(36)}_${compIdSequence.toString(36)}`;
}

export function getLayerCompsStorageKey(projectId: string): string {
  return `${LAYER_COMPS_STORAGE_PREFIX}${projectId}`;
}

export function extractLayerCompTransform(
  transform: LayerTransformDto | null | undefined,
): LayerCompTransform {
  const scaleX = roundMetric(finiteOr(transform?.scaleX, 1));
  const scaleY = roundMetric(finiteOr(transform?.scaleY, scaleX));
  return {
    x: roundMetric(finiteOr(transform?.offsetX, 0)),
    y: roundMetric(finiteOr(transform?.offsetY, 0)),
    scale: scaleX,
    rotation: roundMetric(finiteOr(transform?.rotationDeg, 0)),
    scaleY,
    flipX: Boolean(transform?.flipX),
    flipY: Boolean(transform?.flipY),
  };
}

export function toLayerTransformDto(
  snapshotTransform: LayerCompTransform,
  base?: LayerTransformDto | null,
): LayerTransformDto {
  const scaleX = roundMetric(finiteOr(snapshotTransform.scale, 1));
  const scaleY = roundMetric(finiteOr(snapshotTransform.scaleY, scaleX));
  return {
    offsetX: roundMetric(finiteOr(snapshotTransform.x, 0)),
    offsetY: roundMetric(finiteOr(snapshotTransform.y, 0)),
    scaleX,
    scaleY,
    rotationDeg: roundMetric(finiteOr(snapshotTransform.rotation, 0)),
    flipX:
      snapshotTransform.flipX !== undefined
        ? Boolean(snapshotTransform.flipX)
        : Boolean(base?.flipX),
    flipY:
      snapshotTransform.flipY !== undefined
        ? Boolean(snapshotTransform.flipY)
        : Boolean(base?.flipY),
  };
}

function buildSnapshotsFromLayers(layers: readonly LayerDto_Serialize[]): LayerCompSnapshot[] {
  return layers.map((layer) => ({
    layerId: layer.id,
    layerName: layer.name,
    visible: Boolean(layer.visible),
    opacity: clampOpacity(layer.opacity),
    blendMode: layer.blendMode,
    transform: extractLayerCompTransform(layer.transform),
  }));
}

export function normalizeLayerCompStatus(raw: unknown): LayerCompStatus {
  if (raw === "proposed" || raw === "approved" || raw === "draft") {
    return raw;
  }
  return "draft";
}

function normalizeTransform(raw: unknown): LayerCompTransform | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const scale = roundMetric(finiteOr(obj.scale, 1));
  return {
    x: roundMetric(finiteOr(obj.x, 0)),
    y: roundMetric(finiteOr(obj.y, 0)),
    scale,
    rotation: roundMetric(finiteOr(obj.rotation, 0)),
    ...(typeof obj.scaleY === "number" && Number.isFinite(obj.scaleY)
      ? { scaleY: roundMetric(obj.scaleY) }
      : {}),
    ...(typeof obj.flipX === "boolean" ? { flipX: obj.flipX } : {}),
    ...(typeof obj.flipY === "boolean" ? { flipY: obj.flipY } : {}),
  };
}

function normalizeSnapshot(raw: unknown): LayerCompSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.layerId !== "string" || obj.layerId.trim().length === 0) {
    return null;
  }
  const blendMode =
    typeof obj.blendMode === "string" && VALID_BLEND_MODES.has(obj.blendMode as BlendModeDto)
      ? (obj.blendMode as BlendModeDto)
      : undefined;
  const transform = normalizeTransform(obj.transform);
  return {
    layerId: obj.layerId,
    ...(typeof obj.layerName === "string" && obj.layerName.trim().length > 0
      ? { layerName: obj.layerName.trim() }
      : {}),
    visible: obj.visible !== undefined ? Boolean(obj.visible) : true,
    opacity: clampOpacity(typeof obj.opacity === "number" ? obj.opacity : 1),
    ...(blendMode ? { blendMode } : {}),
    ...(transform ? { transform } : {}),
  };
}

function normalizeLayerComp(raw: unknown): LayerComp | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.trim().length === 0) return null;
  if (typeof obj.name !== "string" || obj.name.trim().length === 0) return null;
  const nowFallback = new Date().toISOString();
  const createdAt =
    typeof obj.createdAt === "string" && obj.createdAt.length > 0 ? obj.createdAt : nowFallback;
  const updatedAt =
    typeof obj.updatedAt === "string" && obj.updatedAt.length > 0 ? obj.updatedAt : createdAt;
  const layers = Array.isArray(obj.layers)
    ? obj.layers
        .map((entry) => normalizeSnapshot(entry))
        .filter((entry): entry is LayerCompSnapshot => entry !== null)
    : [];

  return {
    id: obj.id,
    name: obj.name.trim(),
    ...(typeof obj.note === "string" && obj.note.trim().length > 0
      ? { note: obj.note.trim() }
      : {}),
    status: normalizeLayerCompStatus(obj.status),
    createdAt,
    updatedAt,
    captureVisibility: obj.captureVisibility !== undefined ? Boolean(obj.captureVisibility) : true,
    captureOpacity: obj.captureOpacity !== undefined ? Boolean(obj.captureOpacity) : true,
    capturePosition: obj.capturePosition !== undefined ? Boolean(obj.capturePosition) : true,
    layers,
  };
}

export function loadLayerComps(projectId: string | null | undefined): LayerComp[] {
  if (!projectId) return [];
  const storage = resolveStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(getLayerCompsStorageKey(projectId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: LayerComp[] = [];
    for (const item of parsed) {
      const normalized = normalizeLayerComp(item);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        result.push(normalized);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function saveLayerComps(
  projectId: string | null | undefined,
  comps: readonly LayerComp[],
): void {
  if (!projectId) return;
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.setItem(getLayerCompsStorageKey(projectId), JSON.stringify(comps));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function suggestNextLayerCompName(existing: readonly Pick<LayerComp, "name">[]): string {
  const usedNames = new Set(existing.map((comp) => comp.name.trim()));
  for (let i = 0; i < 26; i += 1) {
    const candidate = `案 ${String.fromCharCode(65 + i)}`;
    if (!usedNames.has(candidate)) {
      return candidate;
    }
  }
  let index = 27;
  while (usedNames.has(`案 ${index}`)) {
    index += 1;
  }
  return `案 ${index}`;
}

export function captureLayerComp(
  name: string,
  layers: readonly LayerDto_Serialize[],
  options: LayerCompCaptureOptions = {},
): LayerComp {
  const timestamp = options.now ?? new Date().toISOString();
  const safeName = name.trim() || "案 A";
  const trimmedNote = options.note?.trim();
  return {
    id: options.id?.trim() || generateCompId(),
    name: safeName,
    ...(trimmedNote ? { note: trimmedNote } : {}),
    status: normalizeLayerCompStatus(options.status),
    createdAt: timestamp,
    updatedAt: timestamp,
    captureVisibility: options.captureVisibility ?? true,
    captureOpacity: options.captureOpacity ?? true,
    capturePosition: options.capturePosition ?? true,
    layers: buildSnapshotsFromLayers(layers),
  };
}

export function updateLayerComp(
  comp: LayerComp,
  layers: readonly LayerDto_Serialize[],
  options: UpdateLayerCompOptions = {},
): LayerComp {
  const timestamp = options.now ?? new Date().toISOString();
  const trimmedName = options.name?.trim();
  const nextName = trimmedName ? trimmedName : comp.name;
  const nextNote = options.note !== undefined ? options.note.trim() : comp.note;
  return {
    ...comp,
    name: nextName,
    ...(nextNote ? { note: nextNote } : { note: undefined }),
    status:
      options.status !== undefined
        ? normalizeLayerCompStatus(options.status)
        : normalizeLayerCompStatus(comp.status),
    updatedAt: timestamp,
    captureVisibility: options.captureVisibility ?? comp.captureVisibility,
    captureOpacity: options.captureOpacity ?? comp.captureOpacity,
    capturePosition: options.capturePosition ?? comp.capturePosition,
    layers: buildSnapshotsFromLayers(layers),
  };
}

export function renameLayerComp(comp: LayerComp, nextName: string, now?: string): LayerComp {
  const trimmed = nextName.trim();
  if (!trimmed || trimmed === comp.name) return comp;
  return {
    ...comp,
    name: trimmed,
    updatedAt: now ?? new Date().toISOString(),
  };
}

export function duplicateLayerComp(
  comp: LayerComp,
  existing: readonly Pick<LayerComp, "name">[] = [],
  options: { id?: string; name?: string; now?: string } = {},
): LayerComp {
  const timestamp = options.now ?? new Date().toISOString();
  const usedNames = new Set(existing.map((item) => item.name.trim()));
  let resolvedName = options.name?.trim() || `${comp.name} のコピー`;
  if (!options.name && usedNames.has(resolvedName)) {
    let suffix = 2;
    while (usedNames.has(`${comp.name} のコピー ${suffix}`)) {
      suffix += 1;
    }
    resolvedName = `${comp.name} のコピー ${suffix}`;
  }

  return {
    ...comp,
    id: options.id?.trim() || generateCompId(),
    name: resolvedName,
    createdAt: timestamp,
    updatedAt: timestamp,
    layers: comp.layers.map((snap) => ({
      ...snap,
      ...(snap.transform ? { transform: { ...snap.transform } } : {}),
    })),
  };
}

function transformsDiffer(
  snapshotTransform: LayerCompTransform,
  currentTransform: LayerTransformDto | null | undefined,
): boolean {
  const current = extractLayerCompTransform(currentTransform);
  const targetScaleY = snapshotTransform.scaleY ?? snapshotTransform.scale;
  const currentScaleY = current.scaleY ?? current.scale;
  if (Math.abs(snapshotTransform.x - current.x) > FLOAT_EPSILON) return true;
  if (Math.abs(snapshotTransform.y - current.y) > FLOAT_EPSILON) return true;
  if (Math.abs(snapshotTransform.scale - current.scale) > FLOAT_EPSILON) return true;
  if (Math.abs(targetScaleY - currentScaleY) > FLOAT_EPSILON) return true;
  if (Math.abs(snapshotTransform.rotation - current.rotation) > FLOAT_EPSILON) return true;
  if (
    snapshotTransform.flipX !== undefined &&
    Boolean(snapshotTransform.flipX) !== Boolean(current.flipX)
  ) {
    return true;
  }
  if (
    snapshotTransform.flipY !== undefined &&
    Boolean(snapshotTransform.flipY) !== Boolean(current.flipY)
  ) {
    return true;
  }
  return false;
}

function buildLayerDelta(
  comp: Pick<LayerComp, "captureVisibility" | "captureOpacity" | "capturePosition">,
  snap: LayerCompSnapshot,
  current: LayerDto_Serialize,
): LayerCompApplyDelta | null {
  const delta: LayerCompApplyDelta = {
    layerId: current.id,
    layerName: current.name,
  };
  let changed = false;

  if (comp.captureVisibility && Boolean(current.visible) !== Boolean(snap.visible)) {
    delta.visible = Boolean(snap.visible);
    changed = true;
  }

  if (comp.captureOpacity) {
    const currentOpacity = clampOpacity(current.opacity);
    const targetOpacity = clampOpacity(snap.opacity);
    if (Math.abs(currentOpacity - targetOpacity) > FLOAT_EPSILON) {
      delta.opacity = targetOpacity;
      changed = true;
    }
    if (snap.blendMode && current.blendMode !== snap.blendMode) {
      delta.blendMode = snap.blendMode;
      changed = true;
    }
  }

  if (
    comp.capturePosition &&
    snap.transform &&
    transformsDiffer(snap.transform, current.transform)
  ) {
    delta.transform = toLayerTransformDto(snap.transform, current.transform);
    changed = true;
  }

  return changed ? delta : null;
}

export function computeLayerCompApplyPlan(
  comp: LayerComp,
  currentLayers: readonly LayerDto_Serialize[],
  options: ComputeLayerCompApplyPlanOptions = {},
): LayerCompApplyPlan {
  const currentById = new Map(currentLayers.map((layer) => [layer.id, layer]));
  const capturedIds = new Set<string>();
  const deltas: LayerCompApplyDelta[] = [];
  const skippedDeletedLayerIds: string[] = [];
  const skippedLockedLayerIds: string[] = [];
  const untrackedNewLayerIds: string[] = [];

  for (const snap of comp.layers) {
    capturedIds.add(snap.layerId);
    const current = currentById.get(snap.layerId);
    if (!current) {
      skippedDeletedLayerIds.push(snap.layerId);
      continue;
    }

    const delta = buildLayerDelta(comp, snap, current);
    if (!delta) continue;

    if (current.locked) {
      skippedLockedLayerIds.push(current.id);
      continue;
    }

    deltas.push(delta);
  }

  for (const layer of currentLayers) {
    if (capturedIds.has(layer.id)) continue;
    untrackedNewLayerIds.push(layer.id);
    if (options.hideNewLayers && comp.captureVisibility && layer.visible) {
      if (layer.locked) {
        skippedLockedLayerIds.push(layer.id);
      } else {
        deltas.push({
          layerId: layer.id,
          layerName: layer.name,
          visible: false,
        });
      }
    }
  }

  return {
    compId: comp.id,
    compName: comp.name,
    deltas,
    skippedDeletedLayerIds,
    skippedLockedLayerIds,
    untrackedNewLayerIds,
  };
}

export function countLayerCompDiffs(
  comp: LayerComp | null | undefined,
  currentLayers: readonly LayerDto_Serialize[],
): number {
  if (!comp) return 0;
  const currentById = new Map(currentLayers.map((layer) => [layer.id, layer]));
  let diffCount = 0;

  for (const snap of comp.layers) {
    const current = currentById.get(snap.layerId);
    if (!current) continue;
    if (buildLayerDelta(comp, snap, current) !== null) {
      diffCount += 1;
    }
  }

  return diffCount;
}

export function stepLayerComp(
  comps: readonly LayerComp[],
  activeCompId: string | null,
  direction: -1 | 1,
): LayerComp | null {
  if (comps.length === 0) return null;
  const currentIndex = activeCompId ? comps.findIndex((item) => item.id === activeCompId) : -1;
  if (currentIndex < 0) {
    return direction === 1 ? comps[0] : comps[comps.length - 1];
  }
  const nextIndex = (currentIndex + direction + comps.length) % comps.length;
  return comps[nextIndex] ?? null;
}

export async function applyLayerCompPlan(
  comp: LayerComp,
  currentLayers: readonly LayerDto_Serialize[],
  target: LayerCompMutationTarget,
  options?: ComputeLayerCompApplyPlanOptions,
): Promise<LayerCompApplyPlan> {
  const plan = computeLayerCompApplyPlan(comp, currentLayers, options);
  for (const delta of plan.deltas) {
    if (delta.visible !== undefined) {
      await target.onToggleVisibility?.(delta.layerId, delta.visible);
    }
    if (delta.opacity !== undefined) {
      await target.onSetOpacity?.(delta.layerId, delta.opacity);
    }
    if (delta.blendMode !== undefined) {
      await target.onSetBlendMode?.(delta.layerId, delta.blendMode);
    }
    if (delta.transform !== undefined) {
      await target.onUpdateTransform?.(delta.layerId, delta.transform);
    }
  }
  await target.onApplyLayerComp?.(comp, plan);
  return plan;
}

// ---------------------------------------------------------------------------
// 検索・承認状態・提案メモ・プレゼン順並び替え・層別構造化差分（Issue #701）
// ---------------------------------------------------------------------------

export function updateLayerCompMeta(
  comp: LayerComp,
  patch: { readonly status?: LayerCompStatus; readonly note?: string },
  now?: string,
): LayerComp {
  const nextStatus =
    patch.status !== undefined
      ? normalizeLayerCompStatus(patch.status)
      : normalizeLayerCompStatus(comp.status);
  const nextNote = patch.note !== undefined ? patch.note.trim().slice(0, 200) : comp.note;
  return {
    ...comp,
    status: nextStatus,
    ...(nextNote ? { note: nextNote } : { note: undefined }),
    updatedAt: now ?? new Date().toISOString(),
  };
}

export function moveLayerComp(
  comps: readonly LayerComp[],
  compId: string,
  direction: -1 | 1,
): LayerComp[] {
  const idx = comps.findIndex((item) => item.id === compId);
  if (idx < 0) return [...comps];
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= comps.length) return [...comps];
  const next = [...comps];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  return next;
}

export function filterLayerComps(
  comps: readonly LayerComp[],
  options: { readonly query?: string; readonly statusFilter?: "all" | LayerCompStatus },
): LayerComp[] {
  const query = (options.query ?? "").trim().toLowerCase();
  const statusFilter = options.statusFilter ?? "all";
  return comps.filter((comp) => {
    const compStatus = normalizeLayerCompStatus(comp.status);
    if (statusFilter !== "all" && compStatus !== statusFilter) {
      return false;
    }
    if (!query) return true;
    const nameLower = comp.name.toLowerCase();
    const noteLower = (comp.note ?? "").toLowerCase();
    return nameLower.includes(query) || noteLower.includes(query);
  });
}

const BLEND_MODE_LABELS_JA: Partial<Record<BlendModeDto, string>> = {
  normal: "通常",
  darken: "比較（暗）",
  multiply: "乗算",
  color_burn: "焼き込みカラー",
  linear_burn: "焼き込み（リニア）",
  lighten: "比較（明）",
  screen: "スクリーン",
  color_dodge: "覆い焼きカラー",
  linear_dodge: "覆い焼き（リニア）",
  overlay: "オーバーレイ",
  soft_light: "ソフトライト",
  hard_light: "ハードライト",
  difference: "差の絶対値",
  exclusion: "除外",
  hue: "色相",
  saturation: "彩度",
  color: "カラー",
  luminosity: "輝度",
};

function blendModeJa(mode?: BlendModeDto): string {
  if (!mode) return "通常";
  return BLEND_MODE_LABELS_JA[mode] ?? "通常";
}

export interface LayerCompStructuredDiffItem {
  readonly layerName: string;
  readonly kind: "changed" | "missing";
  readonly changes: readonly string[];
}

export interface LayerCompStructuredDiffResult {
  readonly items: readonly LayerCompStructuredDiffItem[];
  readonly changedCount: number;
  readonly missingCount: number;
}

function resolveDisplayLayerName(
  snap: LayerCompSnapshot,
  currentById: ReadonlyMap<string, LayerDto_Serialize>,
): string {
  const current = currentById.get(snap.layerId);
  if (current?.name?.trim()) return current.name.trim();
  if (snap.layerName?.trim()) return snap.layerName.trim();
  return "削除されたレイヤー";
}

function diffTwoSnapshots(
  target: LayerCompSnapshot,
  base: {
    readonly visible: boolean;
    readonly opacity: number;
    readonly blendMode?: BlendModeDto;
    readonly transform?: LayerCompTransform;
  },
  flags: Pick<LayerComp, "captureVisibility" | "captureOpacity" | "capturePosition">,
): string[] {
  const changes: string[] = [];
  if (flags.captureVisibility && Boolean(target.visible) !== Boolean(base.visible)) {
    changes.push(
      `表示: ${base.visible ? "表示" : "非表示"} → ${target.visible ? "表示" : "非表示"}`,
    );
  }
  if (flags.captureOpacity) {
    const bOp = clampOpacity(base.opacity);
    const tOp = clampOpacity(target.opacity);
    if (Math.abs(bOp - tOp) > FLOAT_EPSILON) {
      changes.push(`不透明度: ${Math.round(bOp * 100)}% → ${Math.round(tOp * 100)}%`);
    }
    if (target.blendMode && base.blendMode && target.blendMode !== base.blendMode) {
      changes.push(`合成: ${blendModeJa(base.blendMode)} → ${blendModeJa(target.blendMode)}`);
    }
  }
  if (flags.capturePosition && target.transform && base.transform) {
    const dx = Math.abs(target.transform.x - base.transform.x);
    const dy = Math.abs(target.transform.y - base.transform.y);
    const ds = Math.abs(target.transform.scale - base.transform.scale);
    const dr = Math.abs(target.transform.rotation - base.transform.rotation);
    if (dx > FLOAT_EPSILON || dy > FLOAT_EPSILON || ds > FLOAT_EPSILON || dr > FLOAT_EPSILON) {
      changes.push(
        `位置: (${Math.round(base.transform.x)}, ${Math.round(base.transform.y)}) → (${Math.round(target.transform.x)}, ${Math.round(target.transform.y)})`,
      );
    }
  }
  return changes;
}

export function computeLayerCompStructuredDiff(
  comp: LayerComp,
  currentLayers: readonly LayerDto_Serialize[],
): LayerCompStructuredDiffResult {
  const currentById = new Map(currentLayers.map((l) => [l.id, l]));
  const items: LayerCompStructuredDiffItem[] = [];
  let changedCount = 0;
  let missingCount = 0;

  for (const snap of comp.layers) {
    const current = currentById.get(snap.layerId);
    const layerName = resolveDisplayLayerName(snap, currentById);
    if (!current) {
      missingCount += 1;
      items.push({
        layerName,
        kind: "missing",
        changes: ["現在の作品に存在しないためスキップされます"],
      });
      continue;
    }
    const changes = diffTwoSnapshots(
      snap,
      {
        visible: current.visible,
        opacity: clampOpacity(current.opacity),
        blendMode: current.blendMode,
        transform: extractLayerCompTransform(current.transform),
      },
      comp,
    );
    if (changes.length > 0) {
      changedCount += 1;
      items.push({ layerName, kind: "changed", changes });
    }
  }

  return { items, changedCount, missingCount };
}

export function computeLayerCompPairDiff(
  targetComp: LayerComp,
  baseComp: LayerComp,
  currentLayers: readonly LayerDto_Serialize[],
): LayerCompStructuredDiffResult {
  const currentById = new Map(currentLayers.map((l) => [l.id, l]));
  const baseById = new Map(baseComp.layers.map((s) => [s.layerId, s]));
  const items: LayerCompStructuredDiffItem[] = [];
  let changedCount = 0;
  let missingCount = 0;

  for (const snap of targetComp.layers) {
    const layerName = resolveDisplayLayerName(snap, currentById);
    const baseSnap = baseById.get(snap.layerId);
    if (!baseSnap) {
      missingCount += 1;
      items.push({
        layerName,
        kind: "missing",
        changes: ["比較基準案に記録がないレイヤーです"],
      });
      continue;
    }
    const changes = diffTwoSnapshots(snap, baseSnap, targetComp);
    if (changes.length > 0) {
      changedCount += 1;
      items.push({ layerName, kind: "changed", changes });
    }
  }

  return { items, changedCount, missingCount };
}
