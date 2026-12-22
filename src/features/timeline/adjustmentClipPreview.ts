import type {
  AdjustmentClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import {
  type AdjustmentClipSpec,
  resolveAdjustmentScopeMode,
  type TransitionStyleId,
} from "./proEditsStore";

export type AdjustmentTrackPlacement =
  | { readonly kind: "after_all" }
  | { readonly kind: "none" }
  | { readonly kind: "after_order"; readonly order: number }
  | { readonly kind: "isolated_orders"; readonly orders: readonly number[] };

/**
 * Matches Rust `vignette_angle_for_intensity` in `crates/shitateya-core/src/features/timeline/domain/pro_edits.rs`.
 * At corner distance (`dnorm = 1`), brightness multiplies by `cos^4(angle) = 1 - 0.85 * intensity`.
 */
export function vignetteAngleForIntensity(intensity: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(intensity) ? intensity : 0));
  const cornerFactor = Math.max(0.05, Math.min(1, 1 - 0.85 * clamped));
  return Math.max(0, Math.min(1.5, Math.acos(cornerFactor ** 0.25)));
}

export function isAdjustmentClipNeutral(adj: AdjustmentClipSpec): boolean {
  const c = adj.colorAdjustment;
  const colorNeutral =
    Math.abs(c.exposure) < 1e-4 &&
    Math.abs(c.contrast) < 1e-4 &&
    Math.abs(c.saturation) < 1e-4 &&
    Math.abs(c.temperature) < 1e-4;
  return (
    colorNeutral &&
    Math.abs(adj.zoom - 1.0) < 1e-3 &&
    adj.gaussianBlurSigma <= 0.01 &&
    adj.lightLeakIntensity <= 0.01 &&
    adj.rgbGlitchPx < 1.0 &&
    adj.vignetteIntensity <= 0.01 &&
    adj.flashIntensity <= 0.01 &&
    adj.transitionStyle === null
  );
}

export function isAdjustmentClipActiveAt(adj: AdjustmentClipSpec, timeMs: number): boolean {
  if (!adj.enabled || isAdjustmentClipNeutral(adj)) return false;
  return timeMs >= adj.startMs && timeMs < adj.startMs + adj.durationMs;
}

/**
 * Converts a GUI `AdjustmentClipSpec` into the serialized timeline DTO format.
 */
export function adjustmentClipSpecToDto(clip: AdjustmentClipSpec): AdjustmentClipDto_Serialize {
  return {
    id: clip.id,
    name: clip.name,
    startMs: Math.max(0, Math.round(clip.startMs)),
    durationMs: Math.max(100, Math.round(clip.durationMs)),
    enabled: clip.enabled,
    colorAdjustment: {
      exposure: clip.colorAdjustment.exposure,
      contrast: clip.colorAdjustment.contrast,
      highlights: 0,
      shadows: 0,
      saturation: clip.colorAdjustment.saturation,
      temperature: clip.colorAdjustment.temperature,
      tint: 0,
    },
    zoom: clip.zoom,
    gaussianBlurSigma: clip.gaussianBlurSigma,
    lightLeakIntensity: clip.lightLeakIntensity,
    lightLeakColorHex: clip.lightLeakColorHex,
    rgbGlitchPx: clip.rgbGlitchPx,
    vignetteIntensity: clip.vignetteIntensity,
    flashIntensity: clip.flashIntensity,
    flashColorHex: clip.flashColorHex,
    transitionStyle: clip.transitionStyle,
    targetTrackIds:
      clip.targetTrackIds && clip.targetTrackIds.length > 0 ? [...clip.targetTrackIds] : [],
    applyBelowTrackId: clip.applyBelowTrackId ?? undefined,
  };
}

/**
 * Converts a serialized timeline `AdjustmentClipDto_Serialize` back to a GUI `AdjustmentClipSpec`.
 */
export function adjustmentClipDtoToSpec(dto: AdjustmentClipDto_Serialize): AdjustmentClipSpec {
  const targetTrackIds = Array.isArray(dto.targetTrackIds)
    ? dto.targetTrackIds.map((id) => id.trim()).filter((id) => id.length > 0)
    : [];
  const applyBelowTrackId = dto.applyBelowTrackId?.trim() || null;
  return {
    id: dto.id,
    name: dto.name,
    startMs: dto.startMs,
    durationMs: dto.durationMs,
    enabled: dto.enabled ?? true,
    colorAdjustment: {
      exposure: dto.colorAdjustment?.exposure ?? 0,
      contrast: dto.colorAdjustment?.contrast ?? 0,
      saturation: dto.colorAdjustment?.saturation ?? 0,
      temperature: dto.colorAdjustment?.temperature ?? 0,
    },
    zoom: dto.zoom ?? 1.0,
    gaussianBlurSigma: dto.gaussianBlurSigma ?? 0,
    lightLeakIntensity: dto.lightLeakIntensity ?? 0,
    lightLeakColorHex: dto.lightLeakColorHex ?? "#ff9d3b",
    rgbGlitchPx: dto.rgbGlitchPx ?? 0,
    vignetteIntensity: dto.vignetteIntensity ?? 0,
    flashIntensity: dto.flashIntensity ?? 0,
    flashColorHex: dto.flashColorHex ?? "#ffffff",
    transitionStyle: (dto.transitionStyle as TransitionStyleId | null | undefined) ?? null,
    targetTrackIds,
    applyBelowTrackId,
    scopeMode: resolveAdjustmentScopeMode({ targetTrackIds, applyBelowTrackId }),
  };
}

/**
 * Merges GUI `proEditsStore` adjustment clips with `timeline.adjustmentClips`,
 * preferring GUI edits when both contain the same adjustment clip ID.
 */
export function mergeEffectiveAdjustmentClips(
  timelineClips: readonly AdjustmentClipDto_Serialize[] | null | undefined,
  storeClips: readonly AdjustmentClipSpec[] | null | undefined,
): AdjustmentClipSpec[] {
  const byId = new Map<string, AdjustmentClipSpec>();
  if (timelineClips) {
    for (const dto of timelineClips) {
      byId.set(dto.id, adjustmentClipDtoToSpec(dto));
    }
  }
  if (storeClips) {
    for (const spec of storeClips) {
      byId.set(spec.id, spec);
    }
  }
  return [...byId.values()].sort((a, b) => a.startMs - b.startMs);
}

/**
 * Exact 1:1 port of Rust `AdjustmentClip::resolve_placement` (`pro_edits.rs`).
 * Resolves where in the bottom-to-top video track stack an adjustment clip applies.
 */
export function resolveAdjustmentTrackPlacement(
  adj: Pick<AdjustmentClipSpec, "targetTrackIds" | "applyBelowTrackId" | "scopeMode">,
  allVideoTrackIds: readonly string[],
  renderableVideoTrackIds: readonly string[],
): AdjustmentTrackPlacement {
  const targetTrackIds = (adj.targetTrackIds ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  const belowId = adj.applyBelowTrackId?.trim() || null;

  if (targetTrackIds.length === 0 && !belowId) {
    return adj.scopeMode === "selected" ? { kind: "none" } : { kind: "after_all" };
  }
  if (renderableVideoTrackIds.length === 0) {
    return { kind: "none" };
  }

  const referenceTracks = allVideoTrackIds.length > 0 ? allVideoTrackIds : renderableVideoTrackIds;
  const cutoffLen = belowId
    ? (() => {
        const idx = referenceTracks.indexOf(belowId);
        return idx >= 0 ? idx : referenceTracks.length;
      })()
    : referenceTracks.length;
  const belowTracks = referenceTracks.slice(0, cutoffLen);

  const matchedOrders: number[] = [];
  for (let order = 0; order < renderableVideoTrackIds.length; order += 1) {
    const trackId = renderableVideoTrackIds[order];
    if (!belowTracks.includes(trackId)) continue;
    if (targetTrackIds.length > 0 && !targetTrackIds.includes(trackId)) continue;
    matchedOrders.push(order);
  }

  if (matchedOrders.length === 0) {
    return { kind: "none" };
  }
  if (matchedOrders.length === renderableVideoTrackIds.length) {
    return { kind: "after_all" };
  }
  const isPrefix = matchedOrders.every((order, index) => order === index);
  if (isPrefix) {
    return { kind: "after_order", order: matchedOrders.length - 1 };
  }
  return { kind: "isolated_orders", orders: matchedOrders };
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function clampUnit(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function rgbToYuv601Tv(r: number, g: number, b: number): [number, number, number] {
  const y = 16.0 + (65.481 * r + 128.553 * g + 24.966 * b) / 255.0;
  const u = 128.0 + (-37.797 * r - 74.203 * g + 112.0 * b) / 255.0;
  const v = 128.0 + (112.0 * r - 93.786 * g - 18.214 * b) / 255.0;
  return [y, u, v];
}

function yuv601TvToRgb(y: number, u: number, v: number): [number, number, number] {
  const cy = (y - 16.0) * 1.1643835616438356;
  const du = u - 128.0;
  const dv = v - 128.0;
  const r = cy + 1.5960267857142856 * dv;
  const g = cy - 0.39176229009491365 * du - 0.8129676472377708 * dv;
  const b = cy + 2.017232142857143 * du;
  return [clampByte(r), clampByte(g), clampByte(b)];
}

function buildVfEqLut(contrast: number, brightness: number, gamma: number): Float64Array {
  const lut = new Float64Array(256);
  const identity =
    Math.abs(contrast - 1.0) <= 1e-6 &&
    Math.abs(brightness) <= 1e-6 &&
    Math.abs(gamma - 1.0) <= 1e-6;
  if (identity) {
    for (let i = 0; i < 256; i += 1) lut[i] = i;
    return lut;
  }

  if (Math.abs(gamma - 1.0) <= 1e-6) {
    const c = Math.trunc(contrast * 4096.0);
    const b =
      Math.trunc((Math.trunc(100.0 * brightness + 100.0) * 511) / 200) - 128 - Math.trunc(c / 32);
    for (let i = 0; i < 256; i += 1) {
      const pel = ((i * c) >> 12) + b;
      lut[i] = Math.max(0, Math.min(255, pel));
    }
  } else {
    const invGamma = 1.0 / gamma;
    for (let i = 0; i < 256; i += 1) {
      const v = clampUnit((i / 255.0 - 0.5) * contrast + 0.5 + brightness, 0, 1);
      lut[i] = Math.max(0, Math.min(255, Math.round(v ** invGamma * 255.0)));
    }
  }
  return lut;
}

function applyFfmpegEqRgba(
  data: Uint8ClampedArray,
  brightness: number,
  contrast: number,
  saturation: number,
  gamma = 1.0,
): void {
  const yLut = buildVfEqLut(contrast, brightness, gamma);
  const uvLut = buildVfEqLut(saturation, 0, 1);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const [y, u, v] = rgbToYuv601Tv(data[i], data[i + 1], data[i + 2]);
    const y2 = yLut[Math.max(0, Math.min(255, Math.round(y)))];
    const u2 = uvLut[Math.max(0, Math.min(255, Math.round(u)))];
    const v2 = uvLut[Math.max(0, Math.min(255, Math.round(v)))];
    const [r, g, b] = yuv601TvToRgb(y2, u2, v2);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

interface ColorBalanceParams {
  rs: number;
  gs: number;
  bs: number;
  rm?: number;
  gm?: number;
  bm?: number;
  rh?: number;
  gh?: number;
  bh?: number;
}

function applyFfmpegColorBalanceRgba(data: Uint8ClampedArray, params: ColorBalanceParams): void {
  const A = 0.25;
  const B = 0.333;
  const SCALE = 0.7;
  const rm = params.rm ?? 0;
  const gm = params.gm ?? 0;
  const bm = params.bm ?? 0;
  const rh = params.rh ?? 0;
  const gh = params.gh ?? 0;
  const bh = params.bh ?? 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const rU8 = data[i];
    const gU8 = data[i + 1];
    const bU8 = data[i + 2];
    const maxC = Math.max(rU8, gU8, bU8);
    const minC = Math.min(rU8, gU8, bU8);
    const l = (maxC + minC) / 255.0;

    const ws = clampUnit((l - B) / -A + 0.5, 0, 1) * SCALE;
    const wm =
      clampUnit((l - B) / A + 0.5, 0, 1) * clampUnit((l + B - 1.0) / -A + 0.5, 0, 1) * SCALE;
    const wh = clampUnit((l + B - 1.0) / A + 0.5, 0, 1) * SCALE;

    const r = rU8 / 255.0 + params.rs * ws + rm * wm + rh * wh;
    const g = gU8 / 255.0 + params.gs * ws + gm * wm + gh * wh;
    const b = bU8 / 255.0 + params.bs * ws + bm * wm + bh * wh;

    data[i] = clampByte(r * 255.0);
    data[i + 1] = clampByte(g * 255.0);
    data[i + 2] = clampByte(b * 255.0);
  }
}

function hexToColorBalanceDeltas(
  hex: string | null | undefined,
  strength: number,
  fallbackHex = "#ffb347",
): [number, number, number] {
  const raw = (hex ?? fallbackHex).trim().replace(/^#/, "");
  const valid = /^[0-9a-fA-F]{6}$/.test(raw) ? raw : fallbackHex.replace(/^#/, "");
  const r = Number.parseInt(valid.slice(0, 2), 16) / 255.0;
  const g = Number.parseInt(valid.slice(2, 4), 16) / 255.0;
  const b = Number.parseInt(valid.slice(4, 6), 16) / 255.0;
  const avg = (r + g + b) / 3.0;
  return [
    clampUnit((r - avg + 0.35) * strength, -1, 1),
    clampUnit((g - avg + 0.2) * strength, -1, 1),
    clampUnit((b - avg + 0.15) * strength, -1, 1),
  ];
}

function applyFfmpegRgbaShift(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rh: number,
  bh: number,
  gv: number,
): void {
  if (width <= 0 || height <= 0) return;
  const src = new Uint8ClampedArray(data);
  const maxX = width - 1;
  const maxY = height - 1;

  for (let y = 0; y < height; y += 1) {
    const gy = Math.max(0, Math.min(maxY, y - gv));
    const rowOff = y * width;
    const gyRowOff = gy * width;
    for (let x = 0; x < width; x += 1) {
      const dstIdx = (rowOff + x) * 4;
      if (src[dstIdx + 3] === 0) continue;
      const rx = Math.max(0, Math.min(maxX, x - rh));
      const bx = Math.max(0, Math.min(maxX, x - bh));
      const rIdx = (rowOff + rx) * 4;
      const gIdx = (gyRowOff + x) * 4;
      const bIdx = (rowOff + bx) * 4;
      data[dstIdx] = src[rIdx];
      data[dstIdx + 1] = src[gIdx + 1];
      data[dstIdx + 2] = src[bIdx + 2];
    }
  }
}

/**
 * Applies the exact Rust/FFmpeg `cos^4(angle * dnorm)` vignette falloff directly in RGB,
 * preserving pixel alpha (so isolated overlay layers keep transparency).
 */
export function applyVignetteCos4ToRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
): void {
  if (width <= 0 || height <= 0 || intensity <= 0.01) return;
  const angle = vignetteAngleForIntensity(intensity);
  const x0 = width * 0.5;
  const y0 = height * 0.5;
  const dmax = Math.max(1.0, Math.hypot(x0, y0));
  const angleDivDmax = angle / dmax;
  const halfPi = Math.PI * 0.5;

  for (let y = 0; y < height; y += 1) {
    const dy = y - y0;
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = (rowOff + x) * 4;
      if (data[idx + 3] === 0) continue;
      const dx = x - x0;
      const theta = Math.min(halfPi, Math.hypot(dx, dy) * angleDivDmax);
      const c = Math.cos(theta);
      const c2 = c * c;
      const factor = c2 * c2;
      data[idx] = clampByte(data[idx] * factor);
      data[idx + 1] = clampByte(data[idx + 1] * factor);
      data[idx + 2] = clampByte(data[idx + 2] * factor);
    }
  }
}

function applyBoxBlurToRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(1, Math.min(24, Math.round(radius)));
  const temp = new Uint8ClampedArray(data.length);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let count = 0;
      const xStart = Math.max(0, x - r);
      const xEnd = Math.min(width - 1, x + r);
      for (let kx = xStart; kx <= xEnd; kx += 1) {
        const idx = (row + kx) * 4;
        sr += data[idx];
        sg += data[idx + 1];
        sb += data[idx + 2];
        sa += data[idx + 3];
        count += 1;
      }
      const outIdx = (row + x) * 4;
      temp[outIdx] = Math.round(sr / count);
      temp[outIdx + 1] = Math.round(sg / count);
      temp[outIdx + 2] = Math.round(sb / count);
      temp[outIdx + 3] = Math.round(sa / count);
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y += 1) {
    const yStart = Math.max(0, y - r);
    const yEnd = Math.min(height - 1, y + r);
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let count = 0;
      for (let ky = yStart; ky <= yEnd; ky += 1) {
        const idx = (ky * width + x) * 4;
        sr += temp[idx];
        sg += temp[idx + 1];
        sb += temp[idx + 2];
        sa += temp[idx + 3];
        count += 1;
      }
      const outIdx = (row + x) * 4;
      data[outIdx] = Math.round(sr / count);
      data[outIdx + 1] = Math.round(sg / count);
      data[outIdx + 2] = Math.round(sb / count);
      data[outIdx + 3] = Math.round(sa / count);
    }
  }
}

/**
 * Pure RGBA pixel pipeline applying an active `AdjustmentClipSpec` in the exact same
 * effect order as Rust `adjustment_clip_renderer.rs`.
 */
export function applyAdjustmentClipToRgbaBuffer(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  adj: AdjustmentClipSpec,
  previewScale = 1.0,
): boolean {
  if (!adj.enabled || isAdjustmentClipNeutral(adj) || width <= 0 || height <= 0) {
    return false;
  }

  // 1. Zoom (handled at canvas level when available; pure buffer fallback handles center nearest/bilinear)
  if (Math.abs(adj.zoom - 1.0) > 1e-3) {
    const src = new Uint8ClampedArray(data);
    const cx = width * 0.5;
    const cy = height * 0.5;
    const invZoom = 1.0 / Math.max(0.25, adj.zoom);
    for (let y = 0; y < height; y += 1) {
      const sy = Math.round((y - cy) * invZoom + cy);
      for (let x = 0; x < width; x += 1) {
        const sx = Math.round((x - cx) * invZoom + cx);
        const dstIdx = (y * width + x) * 4;
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
          data[dstIdx] = 0;
          data[dstIdx + 1] = 0;
          data[dstIdx + 2] = 0;
          data[dstIdx + 3] = 0;
        } else {
          const srcIdx = (sy * width + sx) * 4;
          data[dstIdx] = src[srcIdx];
          data[dstIdx + 1] = src[srcIdx + 1];
          data[dstIdx + 2] = src[srcIdx + 2];
          data[dstIdx + 3] = src[srcIdx + 3];
        }
      }
    }
  }

  // 2. Color adjustment (exposure / contrast / saturation + temperature)
  const ca = adj.colorAdjustment;
  if (
    Math.abs(ca.exposure) >= 1e-4 ||
    Math.abs(ca.contrast) >= 1e-4 ||
    Math.abs(ca.saturation) >= 1e-4
  ) {
    const brightness = clampUnit(ca.exposure * 0.12, -1, 1);
    const contrast = clampUnit(1.0 + ca.contrast * 0.5, 0.1, 3.0);
    const saturation = clampUnit(1.0 + ca.saturation, 0.0, 3.0);
    applyFfmpegEqRgba(data, brightness, contrast, saturation, 1.0);
  }
  if (Math.abs(ca.temperature) >= 1e-4) {
    const rs = clampUnit(ca.temperature * 0.25, -1, 1);
    const bs = clampUnit(-ca.temperature * 0.25, -1, 1);
    applyFfmpegColorBalanceRgba(data, { rs, gs: 0, bs });
  }

  // 3. Gaussian blur (scaled by previewScale)
  if (adj.gaussianBlurSigma > 0.01) {
    const scaledSigma = adj.gaussianBlurSigma * Math.max(0.15, previewScale);
    if (scaledSigma > 0.15) {
      applyBoxBlurToRgba(data, width, height, Math.max(1, scaledSigma * 1.4));
    }
  }

  // 4. Light leak
  if (adj.lightLeakIntensity > 0.01) {
    const [rs, gs, bs] = hexToColorBalanceDeltas(
      adj.lightLeakColorHex,
      clampUnit(0.45 * adj.lightLeakIntensity, 0.1, 0.7),
      "#ffb347",
    );
    const br = clampUnit(0.22 * adj.lightLeakIntensity, 0.05, 0.45);
    const sat = clampUnit(1.0 + 0.25 * adj.lightLeakIntensity, 1.0, 2.0);
    applyFfmpegEqRgba(data, br, 1.0, sat, 1.0);
    applyFfmpegColorBalanceRgba(data, { rs, gs, bs, rh: rs });
  }

  // 5. RGB glitch shift
  if (adj.rgbGlitchPx >= 1.0) {
    const fullShift = Math.max(1, Math.min(60, Math.round(adj.rgbGlitchPx)));
    const fullVShift = Math.max(1, Math.trunc(fullShift / 3));
    const shift = Math.round(fullShift * previewScale);
    const vshift = Math.round(fullVShift * previewScale);
    if (shift !== 0 || vshift !== 0) {
      applyFfmpegRgbaShift(data, width, height, shift, -shift, vshift);
    }
  }

  // 6. Vignette (`cos^4` exact curve matching Rust)
  if (adj.vignetteIntensity > 0.01) {
    applyVignetteCos4ToRgba(data, width, height, adj.vignetteIntensity);
  }

  // 7. Flash
  if (adj.flashIntensity > 0.01) {
    const br = clampUnit(adj.flashIntensity * 0.75, 0.05, 0.9);
    applyFfmpegEqRgba(data, br, 1.0, 1.0, 1.0);
    const hex = (adj.flashColorHex ?? "#ffffff").trim().toLowerCase();
    if (hex !== "#ffffff" && hex !== "#fff") {
      const [rs, gs, bs] = hexToColorBalanceDeltas(hex, adj.flashIntensity * 0.35, "#ffffff");
      applyFfmpegColorBalanceRgba(data, { rs, gs, bs });
    }
  }

  return true;
}

/**
 * Applies a single active `AdjustmentClipSpec` onto a 2D `<canvas>`, using fast GPU canvas
 * scaling/blur where available and pixel-accurate `ImageData` passes for color, glitch, vignette, and flash.
 */
export function applyAdjustmentClipToCanvas(
  canvas: HTMLCanvasElement,
  adj: AdjustmentClipSpec,
  previewScale = 1.0,
): boolean {
  if (!adj.enabled || isAdjustmentClipNeutral(adj) || canvas.width <= 0 || canvas.height <= 0) {
    return false;
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;

  const w = canvas.width;
  const h = canvas.height;
  const canCreateCanvas =
    typeof document !== "undefined" && typeof document.createElement === "function";

  // 1. Zoom using canvas drawImage for crisp bilinear scaling
  let handledZoom = false;
  if (Math.abs(adj.zoom - 1.0) > 1e-3 && canCreateCanvas) {
    const scratch = document.createElement("canvas");
    scratch.width = w;
    scratch.height = h;
    const sctx = scratch.getContext("2d");
    if (sctx) {
      sctx.drawImage(canvas, 0, 0);
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      const dw = w * adj.zoom;
      const dh = h * adj.zoom;
      ctx.drawImage(scratch, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
      ctx.restore();
      handledZoom = true;
    }
  }

  // 2. Native CSS canvas blur when available (much faster than CPU box blur in Chrome/WebKit)
  let handledBlur = false;
  if (adj.gaussianBlurSigma > 0.01 && canCreateCanvas && "filter" in ctx) {
    const scaledSigma = adj.gaussianBlurSigma * Math.max(0.15, previewScale);
    if (scaledSigma > 0.05) {
      const scratch = document.createElement("canvas");
      scratch.width = w;
      scratch.height = h;
      const sctx = scratch.getContext("2d");
      if (sctx) {
        sctx.drawImage(canvas, 0, 0);
        ctx.save();
        ctx.clearRect(0, 0, w, h);
        ctx.filter = `blur(${scaledSigma.toFixed(2)}px)`;
        ctx.drawImage(scratch, 0, 0);
        ctx.filter = "none";
        ctx.restore();
        handledBlur = true;
      }
    }
  }

  const remainingAdj: AdjustmentClipSpec = {
    ...adj,
    zoom: handledZoom ? 1.0 : adj.zoom,
    gaussianBlurSigma: handledBlur ? 0 : adj.gaussianBlurSigma,
  };
  if (isAdjustmentClipNeutral(remainingAdj)) {
    return handledZoom || handledBlur;
  }

  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const changed = applyAdjustmentClipToRgbaBuffer(imgData.data, w, h, remainingAdj, previewScale);
    if (changed) {
      ctx.putImageData(imgData, 0, 0);
    }
    return changed || handledZoom || handledBlur;
  } catch {
    return handledZoom || handledBlur;
  }
}

export interface ScopedAdjustmentPassPlan {
  readonly afterOrder: Map<number, AdjustmentClipSpec[]>;
  readonly isolatedByOrder: Map<number, AdjustmentClipSpec[]>;
  readonly afterAll: AdjustmentClipSpec[];
}

export function buildScopedAdjustmentPassPlan(
  adjustmentClips: readonly AdjustmentClipSpec[],
  playheadMs: number,
  allVideoTrackIds: readonly string[],
  renderableVideoTrackIds: readonly string[],
): ScopedAdjustmentPassPlan {
  const afterOrder = new Map<number, AdjustmentClipSpec[]>();
  const isolatedByOrder = new Map<number, AdjustmentClipSpec[]>();
  const afterAll: AdjustmentClipSpec[] = [];

  for (const adj of adjustmentClips) {
    if (!isAdjustmentClipActiveAt(adj, playheadMs)) continue;
    const placement = resolveAdjustmentTrackPlacement(
      adj,
      allVideoTrackIds,
      renderableVideoTrackIds,
    );
    if (placement.kind === "none") continue;
    if (placement.kind === "after_all") {
      afterAll.push(adj);
    } else if (placement.kind === "after_order") {
      const bucket = afterOrder.get(placement.order) ?? [];
      bucket.push(adj);
      afterOrder.set(placement.order, bucket);
    } else {
      for (const order of placement.orders) {
        const bucket = isolatedByOrder.get(order) ?? [];
        bucket.push(adj);
        isolatedByOrder.set(order, bucket);
      }
    }
  }

  return { afterOrder, isolatedByOrder, afterAll };
}

export function listAllVideoTrackIds(
  timeline: Pick<TimelineSnapshotDto_Serialize, "tracks">,
): string[] {
  return timeline.tracks
    .filter((track: TimelineTrackDto_Serialize) => track.kind === "video")
    .map((track) => track.id);
}

/**
 * Composites ordered video track layers onto `canvas` while evaluating track-scoped
 * `AdjustmentClipSpec` passes identically to Rust `frame_renderer.rs`:
 * - `after_order(k)` runs on the canvas immediately after track order `k` is drawn
 *   (so tracks above `k` remain completely untouched).
 * - `isolated_orders` renders each targeted track onto a transparent scratch canvas,
 *   applies the adjustment clip(s) to that isolated track only, and composites it back.
 * - `after_all` runs once after all video tracks are drawn.
 */
export function compositeTracksWithScopedAdjustments<
  TItem extends { readonly track: TimelineTrackDto_Serialize },
>(
  canvas: HTMLCanvasElement,
  orderedItems: readonly TItem[],
  drawItem: (ctx: CanvasRenderingContext2D, item: TItem) => void,
  options: {
    readonly allVideoTrackIds: readonly string[];
    readonly adjustmentClips: readonly AdjustmentClipSpec[];
    readonly playheadMs: number;
    readonly previewScale: number;
  },
): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  // Group items by track preserving bottom-to-top render order
  const trackOrderIds: string[] = [];
  const itemsByTrackOrder: TItem[][] = [];
  const trackIdToOrder = new Map<string, number>();

  for (const item of orderedItems) {
    let order = trackIdToOrder.get(item.track.id);
    if (order === undefined) {
      order = trackOrderIds.length;
      trackIdToOrder.set(item.track.id, order);
      trackOrderIds.push(item.track.id);
      itemsByTrackOrder.push([]);
    }
    itemsByTrackOrder[order].push(item);
  }

  const plan = buildScopedAdjustmentPassPlan(
    options.adjustmentClips,
    options.playheadMs,
    options.allVideoTrackIds,
    trackOrderIds,
  );

  const canCreateScratch =
    typeof document !== "undefined" && typeof document.createElement === "function";

  for (let order = 0; order < trackOrderIds.length; order += 1) {
    const items = itemsByTrackOrder[order];
    const isolatedAdjs = plan.isolatedByOrder.get(order);

    if (isolatedAdjs && isolatedAdjs.length > 0 && canCreateScratch) {
      const scratch = document.createElement("canvas");
      scratch.width = canvas.width;
      scratch.height = canvas.height;
      const sctx = scratch.getContext("2d", { willReadFrequently: true });
      if (sctx) {
        for (const item of items) {
          drawItem(sctx, item);
        }
        for (const adj of isolatedAdjs) {
          applyAdjustmentClipToCanvas(scratch, adj, options.previewScale);
        }
        ctx.drawImage(scratch, 0, 0);
      } else {
        for (const item of items) {
          drawItem(ctx, item);
        }
      }
    } else {
      for (const item of items) {
        drawItem(ctx, item);
      }
    }

    const afterOrderAdjs = plan.afterOrder.get(order);
    if (afterOrderAdjs && afterOrderAdjs.length > 0) {
      for (const adj of afterOrderAdjs) {
        applyAdjustmentClipToCanvas(canvas, adj, options.previewScale);
      }
    }
  }

  for (const adj of plan.afterAll) {
    applyAdjustmentClipToCanvas(canvas, adj, options.previewScale);
  }
}
