/**
 * 純粋 TypeScript 側パーティクル評価器（Rust `domain/particle.rs` と完全同期）。
 *
 * ブラウザ確認プレビュー用。累積ステート・乱数消費順に一切依存せず、
 * `(seed, particleIndex, frameIndex)` の閉形式のみで各粒を算出する。
 */

export type ParticleKind = "rain" | "confetti";
export type ParticleLayerDepth = "behind" | "front";

export interface ParticleDensityOverrideSpec {
  id: string;
  startMs: number;
  endMs: number;
  density: number;
}

export interface ParticleLayerSpec {
  id: string;
  name: string;
  enabled: boolean;
  kind: ParticleKind;
  depth: ParticleLayerDepth;
  startMs: number;
  durationMs: number;
  seed: number;
  density: number;
  angleDeg: number;
  windSpeed: number;
  sizePx: number;
  speed: number;
  opacity: number;
  colorHex: string;
  densityOverrides: ParticleDensityOverrideSpec[];
}

export interface EvaluatedParticlePoint {
  index: number;
  kind: ParticleKind;
  xPx: number;
  yPx: number;
  widthPx: number;
  heightPx: number;
  rotationDeg: number;
  colorCss: string;
  opacity: number;
}

export const MAX_PARTICLE_DENSITY = 2000;
const WRAP_MARGIN = 0.15;
const WRAP_SPAN = 1.0 + 2.0 * WRAP_MARGIN;
const TAU = Math.PI * 2;
const MASK_64 = (1n << 64n) - 1n;

const CONFETTI_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [244, 63, 94],
  [251, 191, 36],
  [52, 211, 153],
  [56, 189, 248],
  [167, 139, 250],
  [251, 146, 60],
  [244, 114, 182],
  [248, 250, 252],
];

export function frameIndexForTimeMs(timeMs: number, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps));
  return Math.floor((Math.max(0, Math.round(timeMs)) * safeFps + 500) / 1000);
}

export function timeMsForFrameIndex(frameIndex: number, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps));
  return Math.floor(
    (Math.max(0, Math.round(frameIndex)) * 1000 + Math.floor(safeFps / 2)) / safeFps,
  );
}

export function particleLayerStartFrame(layer: ParticleLayerSpec, fps: number): number {
  return frameIndexForTimeMs(layer.startMs, fps);
}

export function particleLayerEndFrame(layer: ParticleLayerSpec, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps));
  const sf = particleLayerStartFrame(layer, safeFps);
  const durFrames = Math.max(1, frameIndexForTimeMs(layer.durationMs, safeFps));
  return sf + durFrames;
}

export function effectiveDensityAtMs(layer: ParticleLayerSpec, timeMs: number): number {
  let active: ParticleDensityOverrideSpec | null = null;
  for (const ov of layer.densityOverrides) {
    if (timeMs < ov.startMs || timeMs >= ov.endMs) continue;
    if (
      active === null ||
      ov.startMs > active.startMs ||
      (ov.startMs === active.startMs && ov.id >= active.id)
    ) {
      active = ov;
    }
  }
  const raw = active ? active.density : layer.density;
  return Math.max(0, Math.min(MAX_PARTICLE_DENSITY, Math.round(raw)));
}

function parseHexRgba(hex: string): [number, number, number, number] | null {
  const t = hex.trim().replace(/^#/, "");
  if (t.length === 3) {
    const r = Number.parseInt(t.slice(0, 1), 16);
    const g = Number.parseInt(t.slice(1, 2), 16);
    const b = Number.parseInt(t.slice(2, 3), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r * 17, g * 17, b * 17, 255];
  }
  if (t.length === 6) {
    const r = Number.parseInt(t.slice(0, 2), 16);
    const g = Number.parseInt(t.slice(2, 4), 16);
    const b = Number.parseInt(t.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r, g, b, 255];
  }
  if (t.length === 8) {
    const r = Number.parseInt(t.slice(0, 2), 16);
    const g = Number.parseInt(t.slice(2, 4), 16);
    const b = Number.parseInt(t.slice(4, 6), 16);
    const a = Number.parseInt(t.slice(6, 8), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null;
    return [r, g, b, a];
  }
  return null;
}

function wrapUnit(v: number): number {
  const r = ((v % 1) + 1) % 1;
  return r >= 1 ? 0 : r;
}

function stableFnv1a64(input: string): bigint {
  const bytes = new TextEncoder().encode(input);
  let hash = 0xcbf29ce484222325n;
  for (const b of bytes) {
    hash ^= BigInt(b);
    hash = (hash * 0x00000100000001b3n) & MASK_64;
  }
  return hash;
}

function rotateLeft64(v: bigint, bits: number): bigint {
  const s = BigInt(bits);
  return ((v << s) | (v >> (64n - s))) & MASK_64;
}

function randU01(seed: bigint, particleIndex: number, lane: bigint): number {
  let x =
    (seed ^
      ((BigInt(particleIndex) * 0x9e3779b97f4a7c15n) & MASK_64) ^
      ((lane * 0xbf58476d1ce4e5b9n) & MASK_64)) &
    MASK_64;
  x = (x + 0x9e3779b97f4a7c15n) & MASK_64;
  x = ((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
  x = ((x ^ (x >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
  x = (x ^ (x >> 31n)) & MASK_64;
  return Number(x >> 11n) * (1.0 / 9007199254740992.0);
}

export function evaluateParticleLayerAtFrame(
  layer: ParticleLayerSpec,
  frameIndex: number,
  fps: number,
  width: number,
  height: number,
  scale = 1.0,
): EvaluatedParticlePoint[] {
  if (!layer.enabled || layer.durationMs <= 0 || width <= 0 || height <= 0 || layer.opacity <= 0) {
    return [];
  }
  const safeFps = Math.max(1, Math.round(fps));
  const startFrame = particleLayerStartFrame(layer, safeFps);
  const endFrame = particleLayerEndFrame(layer, safeFps);
  if (frameIndex < startFrame || frameIndex >= endFrame) {
    return [];
  }

  const timeMs = timeMsForFrameIndex(frameIndex, safeFps);
  const activeCount = effectiveDensityAtMs(layer, timeMs);
  if (activeCount <= 0) return [];

  const safeScale = Math.max(1e-3, Math.min(16, scale));
  const tSec = Math.max(0, frameIndex - startFrame) / safeFps;
  const angleRad = (layer.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const baseRgba = parseHexRgba(layer.colorHex) ?? [191, 232, 255, 255];
  const layerSalt = stableFnv1a64(layer.id);
  const seed = (BigInt(layer.seed >>> 0) ^ rotateLeft64(layerSalt, 17)) & MASK_64;

  const out: EvaluatedParticlePoint[] = [];
  for (let idx = 0; idx < activeCount; idx += 1) {
    const uX0 = randU01(seed, idx, 0x01n);
    const uY0 = randU01(seed, idx, 0x02n);
    const uSpeed = randU01(seed, idx, 0x03n);
    const uSize = randU01(seed, idx, 0x04n);
    const uPhase = randU01(seed, idx, 0x05n);
    const uSpin = randU01(seed, idx, 0x06n);
    const uColor = randU01(seed, idx, 0x07n);
    const uAlpha = randU01(seed, idx, 0x08n);

    const speedFactor = 0.75 + 0.5 * uSpeed;
    const vyNorm = layer.speed * speedFactor * cosA;
    const vxNorm = layer.speed * speedFactor * sinA + layer.windSpeed * (0.35 + 0.3 * uSpeed);
    const flutterX =
      layer.kind === "confetti" ? Math.sin(tSec * (1.8 + 1.4 * uSpin) + uPhase * TAU) * 0.035 : 0.0;

    const normX = wrapUnit(uX0 + vxNorm * tSec + flutterX) * WRAP_SPAN - WRAP_MARGIN;
    const normY = wrapUnit(uY0 + vyNorm * tSec) * WRAP_SPAN - WRAP_MARGIN;
    const alpha = Math.max(
      0,
      Math.min(1, (baseRgba[3] / 255) * layer.opacity * (0.65 + 0.35 * uAlpha)),
    );
    if (Math.round(alpha * 255) === 0) continue;

    if (layer.kind === "rain") {
      const heightPx = Math.max(2.0, layer.sizePx * safeScale * (0.75 + 0.55 * uSize));
      const widthPx = Math.max(1.0, layer.sizePx * 0.16 * safeScale * (0.85 + 0.3 * uSize));
      const rotationRad = -Math.atan2(vxNorm * width, Math.max(1e-6, vyNorm * height));
      out.push({
        index: idx,
        kind: "rain",
        xPx: normX * width,
        yPx: normY * height,
        widthPx,
        heightPx,
        rotationDeg: (rotationRad * 180) / Math.PI,
        colorCss: `rgb(${baseRgba[0]}, ${baseRgba[1]}, ${baseRgba[2]})`,
        opacity: alpha,
      });
    } else {
      const baseSize = Math.max(2.0, layer.sizePx * safeScale * (0.8 + 0.45 * uSize));
      const tumble = 0.32 + 0.68 * Math.abs(Math.cos(tSec * (2.6 + 2.0 * uSpin) + uPhase * TAU));
      const widthPx = Math.max(1.2, baseSize * tumble);
      const heightPx = Math.max(1.2, baseSize * 0.62);
      const dir = uSpin >= 0.5 ? 1.0 : -1.0;
      const rotationRad = uPhase * TAU + dir * (1.4 + 3.0 * uSpin) * tSec;
      const paletteIdx = Math.min(
        CONFETTI_PALETTE.length - 1,
        Math.floor(uColor * CONFETTI_PALETTE.length),
      );
      const [r, g, b] = CONFETTI_PALETTE[paletteIdx];
      out.push({
        index: idx,
        kind: "confetti",
        xPx: normX * width,
        yPx: normY * height,
        widthPx,
        heightPx,
        rotationDeg: (rotationRad * 180) / Math.PI,
        colorCss: `rgb(${r}, ${g}, ${b})`,
        opacity: alpha,
      });
    }
  }
  return out;
}

export function evaluateParticleLayerAtTimeMs(
  layer: ParticleLayerSpec,
  playheadMs: number,
  fps: number,
  width: number,
  height: number,
  scale = 1.0,
): EvaluatedParticlePoint[] {
  return evaluateParticleLayerAtFrame(
    layer,
    frameIndexForTimeMs(playheadMs, fps),
    fps,
    width,
    height,
    scale,
  );
}

export function isStrictParticleHexColor(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  return /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(raw.trim());
}

export function normalizeParticleHexColor(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  const six = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (six) {
    return `#${six[1].toLowerCase()}`;
  }
  const three = /^#?([0-9a-fA-F]{3})$/.exec(trimmed);
  if (three) {
    const [r, g, b] = three[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}
