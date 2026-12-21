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

export interface LayerCompSnapshot {
  layerId: string;
  visible: boolean;
  opacity: number;
  blendMode?: BlendModeDto;
  transform?: LayerCompTransform;
}

export interface LayerComp {
  id: string;
  name: string;
  note?: string;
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
  captureVisibility?: boolean;
  captureOpacity?: boolean;
  capturePosition?: boolean;
  now?: string;
}

export interface UpdateLayerCompOptions {
  name?: string;
  note?: string;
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
    visible: Boolean(layer.visible),
    opacity: clampOpacity(layer.opacity),
    blendMode: layer.blendMode,
    transform: extractLayerCompTransform(layer.transform),
  }));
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
