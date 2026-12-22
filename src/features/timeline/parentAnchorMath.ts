import type {
  ClipTransformDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { evaluateKeyframeSeries, normalizeKeyframesForProperty } from "./keyframeCurveMath";
import { normalizeBaseClipTransform } from "./monitorTransformMath";

export const MIN_ANCHOR_COORD = -2.0;
export const MAX_ANCHOR_COORD = 2.0;

export interface AnchorPreset {
  readonly id: string;
  readonly label: string;
  readonly anchorX: number;
  readonly anchorY: number;
}

export const ANCHOR_PRESETS: readonly AnchorPreset[] = [
  { id: "center", label: "中央", anchorX: 0, anchorY: 0 },
  { id: "left", label: "左端", anchorX: -0.5, anchorY: 0 },
  { id: "right", label: "右端", anchorX: 0.5, anchorY: 0 },
  { id: "top", label: "上端", anchorX: 0, anchorY: -0.5 },
  { id: "bottom", label: "下端", anchorX: 0, anchorY: 0.5 },
];

export interface Affine2D {
  readonly a: number;
  readonly b: number;
  readonly tx: number;
  readonly ty: number;
}

export interface ClipWorldTransformEvaluation {
  readonly worldTransform: ClipTransformDto;
  readonly worldMatrix: Affine2D;
  readonly worldAnchorPx: { readonly x: number; readonly y: number };
  readonly worldCenterPx: { readonly x: number; readonly y: number };
  readonly continuousRotationDeg: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly hasParent: boolean;
}

export function clampAnchorCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(MIN_ANCHOR_COORD, Math.min(MAX_ANCHOR_COORD, value));
}

export function identityAffine2D(): Affine2D {
  return { a: 1, b: 0, tx: 0, ty: 0 };
}

export function composeAffine2D(parent: Affine2D, child: Affine2D): Affine2D {
  return {
    a: parent.a * child.a - parent.b * child.b,
    b: parent.b * child.a + parent.a * child.b,
    tx: parent.a * child.tx - parent.b * child.ty + parent.tx,
    ty: parent.b * child.tx + parent.a * child.ty + parent.ty,
  };
}

export function invertAffine2D(m: Affine2D): Affine2D | null {
  const det = m.a * m.a + m.b * m.b;
  if (!Number.isFinite(det) || det <= 1e-12) return null;
  const ia = m.a / det;
  const ib = -m.b / det;
  return {
    a: ia,
    b: ib,
    tx: -(ia * m.tx - ib * m.ty),
    ty: -(ib * m.tx + ia * m.ty),
  };
}

export function transformPointAffine2D(
  m: Affine2D,
  x: number,
  y: number,
): { readonly x: number; readonly y: number } {
  return {
    x: m.a * x - m.b * y + m.tx,
    y: m.b * x + m.a * y + m.ty,
  };
}

export function localTransformToAffine2D(
  tr: {
    readonly panX?: number | null;
    readonly panY?: number | null;
    readonly zoom?: number | null;
    readonly rotationDeg?: number | null;
  },
  anchorX: number,
  anchorY: number,
  canvasW: number,
  canvasH: number,
): Affine2D {
  const cw = Math.max(1, canvasW);
  const ch = Math.max(1, canvasH);
  const zoom = Math.max(0.01, Math.min(20, tr.zoom ?? 1));
  const rad = ((tr.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const a = zoom * cos;
  const b = zoom * sin;
  const panXPx = (tr.panX ?? 0) * cw;
  const panYPx = (tr.panY ?? 0) * ch;
  const anchorXPx = anchorX * cw;
  const anchorYPx = anchorY * ch;
  return {
    a,
    b,
    tx: panXPx - a * anchorXPx + b * anchorYPx,
    ty: panYPx - b * anchorXPx - a * anchorYPx,
  };
}

export function listVideoClips(
  timeline: Pick<TimelineSnapshotDto_Serialize, "tracks"> | null | undefined,
): TimelineClipDto_Serialize[] {
  if (!timeline) return [];
  const clips: TimelineClipDto_Serialize[] = [];
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      clips.push(clip);
    }
  }
  return clips;
}

export function findVideoClipById(
  timeline: Pick<TimelineSnapshotDto_Serialize, "tracks"> | null | undefined,
  clipId: string,
): TimelineClipDto_Serialize | null {
  if (!timeline) return null;
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    const found = track.clips.find((c) => c.id === clipId);
    if (found) return found;
  }
  return null;
}

/**
 * 親子指定 `childClipId -> candidateParentId` に自己循環・相互循環・多段循環が
 * 含まれる場合、日本語の理由メッセージを返す（問題なければ `null`）。
 */
export function detectParentCycleInTimeline(
  timeline: Pick<TimelineSnapshotDto_Serialize, "tracks"> | null | undefined,
  childClipId: string,
  candidateParentId: string,
): string | null {
  if (!timeline) return null;
  if (childClipId === candidateParentId) {
    return `クリップ「${childClipId}」自身を親には指定できません（自己循環になるため反映しませんでした）。`;
  }
  const clipById = new Map<string, TimelineClipDto_Serialize>();
  for (const clip of listVideoClips(timeline)) {
    clipById.set(clip.id, clip);
  }
  const chain: string[] = [childClipId, candidateParentId];
  const visited = new Set<string>([childClipId, candidateParentId]);
  let cursor: string | null | undefined = candidateParentId;
  for (let depth = 0; depth < 64; depth += 1) {
    const nextParent: string | null | undefined = clipById.get(cursor)?.parentClipId;
    if (!nextParent) return null;
    chain.push(nextParent);
    if (nextParent === childClipId || visited.has(nextParent)) {
      return `親子関係が循環するため指定できません（循環経路: ${chain.join(" → ")}）。既存の状態は変更されていません。`;
    }
    visited.add(nextParent);
    cursor = nextParent;
  }
  return "親子階層の深さが上限（64 段）を超えるため設定できません。";
}

function collectAncestorsRootFirst(
  timeline: Pick<TimelineSnapshotDto_Serialize, "tracks">,
  clip: TimelineClipDto_Serialize,
): TimelineClipDto_Serialize[] {
  const byId = new Map<string, TimelineClipDto_Serialize>();
  for (const c of listVideoClips(timeline)) {
    byId.set(c.id, c);
  }
  const bottomUp: TimelineClipDto_Serialize[] = [];
  const visited = new Set<string>([clip.id]);
  let cursor = clip.parentClipId ?? null;
  while (cursor) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    bottomUp.push(parent);
    cursor = parent.parentClipId ?? null;
  }
  bottomUp.reverse();
  return bottomUp;
}

function evaluateRawTransformAtMs(
  clip: TimelineClipDto_Serialize,
  playheadMs: number,
): ClipTransformDto {
  const base = normalizeBaseClipTransform(clip.transform);
  const localTimeMs = Math.max(0, playheadMs - clip.startMs);
  const keyframes = clip.keyframes ?? [];
  const evalProp = (
    property:
      | "pan_x"
      | "pan_y"
      | "zoom"
      | "rotation"
      | "opacity"
      | "crop_x"
      | "crop_y"
      | "crop_width"
      | "crop_height",
    fallback: number,
  ): number => {
    const nodes = normalizeKeyframesForProperty(keyframes, property);
    if (nodes.length === 0) return fallback;
    return evaluateKeyframeSeries(nodes, localTimeMs, fallback).value;
  };
  return {
    panX: Math.max(-4, Math.min(4, evalProp("pan_x", base.panX ?? 0))),
    panY: Math.max(-4, Math.min(4, evalProp("pan_y", base.panY ?? 0))),
    zoom: Math.max(0.01, Math.min(20, evalProp("zoom", base.zoom ?? 1))),
    rotationDeg: evalProp("rotation", base.rotationDeg ?? 0),
    opacity: Math.max(0, Math.min(1, evalProp("opacity", base.opacity ?? 1))),
    cropX: Math.max(0, Math.min(0.99, evalProp("crop_x", base.cropX ?? 0))),
    cropY: Math.max(0, Math.min(0.99, evalProp("crop_y", base.cropY ?? 0))),
    cropWidth: Math.max(0.01, Math.min(1, evalProp("crop_width", base.cropWidth ?? 1))),
    cropHeight: Math.max(0.01, Math.min(1, evalProp("crop_height", base.cropHeight ?? 1))),
  };
}

/**
 * Rust `evaluate_world_transform_at_ms` と同一の 2D アフィン合成で
 * クリップのワールド変形と画面上の支点座標を評価する。
 */
export function evaluateClipWorldTransformAtMs(
  timeline: Pick<TimelineSnapshotDto_Serialize, "tracks"> | null | undefined,
  clip: TimelineClipDto_Serialize,
  playheadMs: number,
  canvasW: number,
  canvasH: number,
): ClipWorldTransformEvaluation {
  const cw = Math.max(1, canvasW);
  const ch = Math.max(1, canvasH);
  const ancestors = timeline ? collectAncestorsRootFirst(timeline, clip) : [];

  let world = identityAffine2D();
  let continuousRot = 0;

  for (const anc of ancestors) {
    const clampedMs = Math.max(anc.startMs, Math.min(anc.startMs + anc.durationMs, playheadMs));
    const ancLocal = evaluateRawTransformAtMs(anc, clampedMs);
    const ancMat = localTransformToAffine2D(ancLocal, anc.anchorX ?? 0, anc.anchorY ?? 0, cw, ch);
    world = composeAffine2D(world, ancMat);
    continuousRot += ancLocal.rotationDeg ?? 0;
  }

  const clampedSelfMs = Math.max(
    clip.startMs,
    Math.min(clip.startMs + clip.durationMs, playheadMs),
  );
  const selfLocal = evaluateRawTransformAtMs(clip, clampedSelfMs);
  const anchorX = clip.anchorX ?? 0;
  const anchorY = clip.anchorY ?? 0;
  const selfMat = localTransformToAffine2D(selfLocal, anchorX, anchorY, cw, ch);
  world = composeAffine2D(world, selfMat);
  continuousRot += selfLocal.rotationDeg ?? 0;

  const anchorRel = transformPointAffine2D(world, anchorX * cw, anchorY * ch);
  const worldAnchorPx = { x: cw * 0.5 + anchorRel.x, y: ch * 0.5 + anchorRel.y };
  const worldCenterPx = { x: cw * 0.5 + world.tx, y: ch * 0.5 + world.ty };

  const base = normalizeBaseClipTransform(clip.transform);
  const worldTransform: ClipTransformDto = {
    ...base,
    cropX: selfLocal.cropX,
    cropY: selfLocal.cropY,
    cropWidth: selfLocal.cropWidth,
    cropHeight: selfLocal.cropHeight,
    opacity: selfLocal.opacity,
    panX: world.tx / cw,
    panY: world.ty / ch,
    zoom: Math.max(0.01, Math.min(20, Math.hypot(world.a, world.b))),
    rotationDeg: continuousRot,
  };

  return {
    worldTransform,
    worldMatrix: world,
    worldAnchorPx,
    worldCenterPx,
    continuousRotationDeg: continuousRot,
    anchorX,
    anchorY,
    hasParent: ancestors.length > 0,
  };
}

function retargetTransformAndKeyframes(
  baseTransform: ClipTransformDto,
  keyframes: readonly KeyframeSpecDto[],
  currentLocalAtT: ClipTransformDto,
  targetLocalAtT: ClipTransformDto,
): { transform: ClipTransformDto; keyframes: KeyframeSpecDto[] } {
  const deltaPanX = (targetLocalAtT.panX ?? 0) - (currentLocalAtT.panX ?? 0);
  const deltaPanY = (targetLocalAtT.panY ?? 0) - (currentLocalAtT.panY ?? 0);
  const curZoom = currentLocalAtT.zoom ?? 1;
  const zoomRatio = Math.abs(curZoom) > 1e-6 ? (targetLocalAtT.zoom ?? 1) / curZoom : 1;
  const deltaRot = (targetLocalAtT.rotationDeg ?? 0) - (currentLocalAtT.rotationDeg ?? 0);

  const transform: ClipTransformDto = {
    ...normalizeBaseClipTransform(baseTransform),
    panX: targetLocalAtT.panX,
    panY: targetLocalAtT.panY,
    zoom: targetLocalAtT.zoom,
    rotationDeg: targetLocalAtT.rotationDeg,
  };

  const nextKeyframes: KeyframeSpecDto[] = keyframes.map((kf) => {
    const val = kf.value ?? 0;
    if (kf.property === "pan_x") {
      return { ...kf, value: Math.max(-4, Math.min(4, val + deltaPanX)) };
    }
    if (kf.property === "pan_y") {
      return { ...kf, value: Math.max(-4, Math.min(4, val + deltaPanY)) };
    }
    if (kf.property === "zoom") {
      return { ...kf, value: Math.max(0.1, Math.min(10, val * zoomRatio)) };
    }
    if (kf.property === "rotation") {
      return { ...kf, value: Math.max(-3600, Math.min(3600, val + deltaRot)) };
    }
    return { ...kf };
  });

  return { transform, keyframes: nextKeyframes };
}

function worldToLocalTransform(
  parentWorld: Affine2D,
  parentContinuousRot: number,
  targetWorld: Affine2D,
  targetContinuousRot: number,
  baseTransform: ClipTransformDto,
  anchorX: number,
  anchorY: number,
  canvasW: number,
  canvasH: number,
): ClipTransformDto {
  const inv = invertAffine2D(parentWorld);
  if (!inv) {
    throw new Error("親クリップの拡大率が 0 のためローカル座標へ変換できません");
  }
  const localMat = composeAffine2D(inv, targetWorld);
  const cw = Math.max(1, canvasW);
  const ch = Math.max(1, canvasH);
  const panPx = transformPointAffine2D(localMat, anchorX * cw, anchorY * ch);
  const zoom = Math.max(0.1, Math.min(10, Math.hypot(localMat.a, localMat.b)));
  const candidateRot = targetContinuousRot - parentContinuousRot;
  const matRot = (Math.atan2(localMat.b, localMat.a) * 180) / Math.PI;
  const diff = ((((candidateRot - matRot + 180) % 360) + 360) % 360) - 180;
  const rotationDeg =
    Math.abs(diff) < 1e-3 && candidateRot >= -3600 && candidateRot <= 3600
      ? candidateRot
      : Math.max(-3600, Math.min(3600, matRot));
  return {
    ...normalizeBaseClipTransform(baseTransform),
    panX: Math.max(-4, Math.min(4, panPx.x / cw)),
    panY: Math.max(-4, Math.min(4, panPx.y / ch)),
    zoom,
    rotationDeg,
  };
}

/**
 * ブラウザ／モック実行環境向けに、親設定・連動解除時の姿勢維持ベイクを計算する。
 */
export function computeReparentOrUnparentBakedState(
  timeline: TimelineSnapshotDto_Serialize,
  clip: TimelineClipDto_Serialize,
  nextParentId: string | null,
  atTimeMs: number,
): { transform: ClipTransformDto; keyframes: KeyframeSpecDto[] } {
  const cw = Math.max(1, timeline.width || 1920);
  const ch = Math.max(1, timeline.height || 1080);
  const currentWorld = evaluateClipWorldTransformAtMs(timeline, clip, atTimeMs, cw, ch);
  const clampedSelfMs = Math.max(clip.startMs, Math.min(clip.startMs + clip.durationMs, atTimeMs));
  const curLocalDto = evaluateRawTransformAtMs(clip, clampedSelfMs);

  let parentWorld = identityAffine2D();
  let parentRot = 0;
  if (nextParentId) {
    const newParent = findVideoClipById(timeline, nextParentId);
    if (newParent) {
      const parentEval = evaluateClipWorldTransformAtMs(timeline, newParent, atTimeMs, cw, ch);
      parentWorld = parentEval.worldMatrix;
      parentRot = parentEval.continuousRotationDeg;
    }
  }

  const targetLocal = worldToLocalTransform(
    parentWorld,
    parentRot,
    currentWorld.worldMatrix,
    currentWorld.continuousRotationDeg,
    clip.transform,
    clip.anchorX ?? 0,
    clip.anchorY ?? 0,
    cw,
    ch,
  );
  return retargetTransformAndKeyframes(clip.transform, clip.keyframes, curLocalDto, targetLocal);
}

/**
 * 支点変更時に画面上の見た目を維持するローカル変形・キーフレームを計算する。
 */
export function computeCompensatedAnchorState(
  timeline: TimelineSnapshotDto_Serialize,
  clip: TimelineClipDto_Serialize,
  newAnchorX: number,
  newAnchorY: number,
  atTimeMs: number,
): { transform: ClipTransformDto; keyframes: KeyframeSpecDto[] } {
  const cw = Math.max(1, timeline.width || 1920);
  const ch = Math.max(1, timeline.height || 1080);
  const clampedSelfMs = Math.max(clip.startMs, Math.min(clip.startMs + clip.durationMs, atTimeMs));
  const curLocalDto = evaluateRawTransformAtMs(clip, clampedSelfMs);
  const oldMat = localTransformToAffine2D(
    curLocalDto,
    clip.anchorX ?? 0,
    clip.anchorY ?? 0,
    cw,
    ch,
  );
  const targetLocal = worldToLocalTransform(
    identityAffine2D(),
    0,
    oldMat,
    curLocalDto.rotationDeg ?? 0,
    clip.transform,
    newAnchorX,
    newAnchorY,
    cw,
    ch,
  );
  return retargetTransformAndKeyframes(clip.transform, clip.keyframes, curLocalDto, targetLocal);
}
