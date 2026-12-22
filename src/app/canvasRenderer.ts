import { mapBlendModeToCanvasOperation } from "../features/inspector/blendModeCatalog";
import { applyKeyerToImageData, type KeyerConfig } from "../features/keying/keyerMath";
import {
  compositeTracksWithScopedAdjustments,
  listAllVideoTrackIds,
  mergeEffectiveAdjustmentClips,
} from "../features/timeline/adjustmentClipPreview";
import {
  type ClipDepthPlaneConfig,
  type DepthCameraConfig,
  evaluateDepthCameraAtMs,
  projectDepthPlaneToScreen,
} from "../features/timeline/depthCameraMath";
import { evaluateClipBlurRadiusAtPlayhead } from "../features/timeline/keyframeCurveMath";
import { evaluateClipWorldTransformAtMs } from "../features/timeline/parentAnchorMath";
import {
  isSubtitleTrackRenderable,
  resolveVisibleVisualClipsAt,
} from "../features/timeline/playbackEngine";
import type { AdjustmentClipSpec } from "../features/timeline/proEditsStore";
import {
  applyTrackMatteToRgbaBuffer,
  type ClipTrackMatteSpec,
  collectHiddenTrackMatteSourceIds,
  isTrackMatteActive,
} from "../features/timeline/trackMatteMath";
import type {
  BlendModeDto,
  ClipColorAdjustmentDto,
  ColorAdjustmentDto,
  LayerDto_Serialize,
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";
import type { HistogramBuckets } from "./studioTypes";

function clampByte(n: number): number {
  if (n <= 0) return 0;
  if (n >= 255) return 255;
  return Math.round(n);
}

function mapBlendMode(mode: BlendModeDto): GlobalCompositeOperation {
  if (mode === "linear_burn") {
    return "multiply";
  }
  return mapBlendModeToCanvasOperation(mode);
}

function drawGoldenHourStreet(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, "#243043");
  sky.addColorStop(0.55, "#6b5a5c");
  sky.addColorStop(1, "#c98b5b");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.62);

  // Warm sun glow near horizon (subtle photographic)
  const sun = ctx.createRadialGradient(w * 0.68, h * 0.48, 4, w * 0.68, h * 0.48, w * 0.34);
  sun.addColorStop(0, "rgba(255, 224, 178, 0.72)");
  sun.addColorStop(0.35, "rgba(229, 152, 92, 0.28)");
  sun.addColorStop(1, "rgba(229, 152, 92, 0)");
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);

  // Distant hills / cityscape silhouette
  ctx.fillStyle = "#2b303a";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.6);
  ctx.lineTo(w * 0.14, h * 0.49);
  ctx.lineTo(w * 0.28, h * 0.54);
  ctx.lineTo(w * 0.45, h * 0.46);
  ctx.lineTo(w * 0.61, h * 0.52);
  ctx.lineTo(w * 0.82, h * 0.44);
  ctx.lineTo(w, h * 0.51);
  ctx.lineTo(w, h * 0.66);
  ctx.lineTo(0, h * 0.66);
  ctx.closePath();
  ctx.fill();

  // Architectural building blocks on left and right
  ctx.fillStyle = "#1d2129";
  ctx.fillRect(0, h * 0.26, w * 0.19, h * 0.48);
  ctx.fillRect(w * 0.19, h * 0.36, w * 0.1, h * 0.36);
  ctx.fillRect(w * 0.81, h * 0.24, w * 0.19, h * 0.5);

  // Warm lit apartment windows
  ctx.fillStyle = "rgba(244, 202, 134, 0.62)";
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      if ((row + col) % 2 === 0) {
        ctx.fillRect(
          w * 0.03 + col * (w * 0.048),
          h * 0.31 + row * (h * 0.065),
          w * 0.025,
          h * 0.034,
        );
      }
      if ((row * 2 + col) % 3 === 0) {
        ctx.fillRect(
          w * 0.84 + col * (w * 0.045),
          h * 0.29 + row * (h * 0.068),
          w * 0.024,
          h * 0.034,
        );
      }
    }
  }

  // Wet asphalt road with warm specular reflection
  const road = ctx.createLinearGradient(0, h * 0.6, 0, h);
  road.addColorStop(0, "#24272f");
  road.addColorStop(1, "#15171c");
  ctx.fillStyle = road;
  ctx.fillRect(0, h * 0.6, w, h * 0.4);

  const refl = ctx.createLinearGradient(w * 0.42, h * 0.6, w * 0.72, h);
  refl.addColorStop(0, "rgba(218, 152, 96, 0.28)");
  refl.addColorStop(1, "rgba(218, 152, 96, 0.02)");
  ctx.fillStyle = refl;
  ctx.beginPath();
  ctx.moveTo(w * 0.48, h * 0.6);
  ctx.lineTo(w * 0.74, h * 0.6);
  ctx.lineTo(w * 0.86, h);
  ctx.lineTo(w * 0.32, h);
  ctx.closePath();
  ctx.fill();
}

function drawPortraitSubject(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Subtle framed portrait plate centered-left
  const cx = w * 0.48;
  const baseY = h * 0.96;
  const scale = Math.min(w, h);

  // Coat shoulders
  ctx.fillStyle = "#3b434f";
  ctx.beginPath();
  ctx.ellipse(cx, baseY - scale * 0.14, scale * 0.22, scale * 0.24, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  // Scarf accent (muted terracotta)
  ctx.fillStyle = "#9e5e47";
  ctx.beginPath();
  ctx.ellipse(cx, baseY - scale * 0.31, scale * 0.1, scale * 0.055, -0.08, 0, Math.PI * 2);
  ctx.fill();

  // Head & hair silhouette
  ctx.fillStyle = "#262326";
  ctx.beginPath();
  ctx.arc(cx, baseY - scale * 0.44, scale * 0.105, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#d9b498";
  ctx.beginPath();
  ctx.ellipse(
    cx + scale * 0.01,
    baseY - scale * 0.42,
    scale * 0.072,
    scale * 0.088,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();

  // Rim light along right cheek/shoulder
  ctx.strokeStyle = "rgba(248, 206, 154, 0.55)";
  ctx.lineWidth = Math.max(2, scale * 0.008);
  ctx.beginPath();
  ctx.arc(cx + scale * 0.01, baseY - scale * 0.42, scale * 0.075, -0.8, 0.7);
  ctx.stroke();
}

function drawHarborScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  timeSec: number,
): void {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.55);
  sky.addColorStop(0, "#1d2c3f");
  sky.addColorStop(0.6, "#3a506b");
  sky.addColorStop(1, "#a67c68");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.55);

  const sea = ctx.createLinearGradient(0, h * 0.55, 0, h);
  sea.addColorStop(0, "#24394e");
  sea.addColorStop(1, "#141f2b");
  ctx.fillStyle = sea;
  ctx.fillRect(0, h * 0.55, w, h * 0.45);

  // Subtle horizontal wave shimmer moving with timeSec
  ctx.strokeStyle = "rgba(232, 186, 140, 0.35)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 10; i += 1) {
    const y = h * (0.58 + i * 0.036);
    const shift = Math.sin(timeSec * 1.4 + i) * 14;
    ctx.beginPath();
    ctx.moveTo(w * 0.34 + shift - i * 8, y);
    ctx.lineTo(w * 0.66 + shift + i * 8, y);
    ctx.stroke();
  }
}

function drawCoffeeTablePhoto(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = "#3a2e28";
  ctx.fillRect(0, 0, w, h);

  // Wooden grain bands
  ctx.fillStyle = "rgba(28, 20, 16, 0.25)";
  for (let y = 0; y < h; y += Math.max(12, Math.floor(h / 12))) {
    ctx.fillRect(0, y, w, 4);
  }

  // Ceramic cup top-down
  const r = Math.min(w, h) * 0.22;
  ctx.fillStyle = "#d9d5ce";
  ctx.beginPath();
  ctx.arc(w * 0.52, h * 0.52, r * 1.18, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#4d3122";
  ctx.beginPath();
  ctx.arc(w * 0.52, h * 0.52, r * 0.92, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(224, 198, 166, 0.6)";
  ctx.lineWidth = Math.max(2, r * 0.08);
  ctx.beginPath();
  ctx.arc(w * 0.52, h * 0.52, r * 0.55, 0.3, 2.2);
  ctx.stroke();
}

function drawLayerVisual(
  ctx: CanvasRenderingContext2D,
  layer: LayerDto_Serialize,
  w: number,
  h: number,
  loadedImages: Map<string, HTMLImageElement>,
): void {
  if (layer.sourcePath) {
    const img = loadedImages.get(layer.sourcePath);
    if (img?.complete && img.naturalWidth > 0) {
      const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return;
    }
  }

  if (layer.kind === "text") {
    ctx.fillStyle = "rgba(244, 246, 250, 0.94)";
    const fontSize = Math.max(18, Math.round(Math.min(w, h) * 0.055));
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(layer.name, w * 0.06, h * 0.9);
    ctx.fillStyle = "rgba(230, 232, 236, 0.62)";
    ctx.font = `400 ${Math.max(11, Math.round(fontSize * 0.34))}px monospace`;
    ctx.fillText("NON-DESTRUCTIVE COMPOSITE · LINEAR F32", w * 0.06, h * 0.94);
    return;
  }

  if (layer.kind === "solid_fill") {
    ctx.fillStyle = layer.fillHex ?? "#262a33";
    ctx.fillRect(0, 0, w, h);
    return;
  }

  if (layer.kind === "adjustment") {
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "rgba(196, 152, 110, 0.24)");
    grad.addColorStop(1, "rgba(54, 72, 102, 0.26)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  if (layer.sourcePath?.includes("portrait")) {
    drawPortraitSubject(ctx, w, h);
    return;
  }
  if (layer.sourcePath?.includes("coffee")) {
    drawCoffeeTablePhoto(ctx, w, h);
    return;
  }
  if (layer.sourcePath?.includes(".psd")) {
    ctx.fillStyle = "#2f3644";
    ctx.fillRect(w * 0.14, h * 0.14, w * 0.72, h * 0.72);
    ctx.strokeStyle = "#8a63c6";
    ctx.lineWidth = 2;
    ctx.strokeRect(w * 0.14, h * 0.14, w * 0.72, h * 0.72);
    drawPortraitSubject(ctx, w, h);
    return;
  }

  drawGoldenHourStreet(ctx, w, h);
}

export function applyColorGradeToImageData(
  imageData: ImageData,
  adjustment: ColorAdjustmentDto | ClipColorAdjustmentDto,
): HistogramBuckets {
  const data = imageData.data;
  const width = imageData.width;
  const height = imageData.height;

  const exposureGain = 2 ** (adjustment.exposure ?? 0);
  const contrastFactor = 1 + (adjustment.contrast ?? 0) * 0.85;
  const highlights = adjustment.highlights ?? 0;
  const shadows = adjustment.shadows ?? 0;
  const satFactor = 1 + (adjustment.saturation ?? 0);
  const temp = (adjustment.temperature ?? 0) * 28;
  const tint = (adjustment.tint ?? 0) * 22;
  const vignette = "vignette" in adjustment ? (adjustment.vignette ?? 0) : 0;

  const rHist = new Uint32Array(256);
  const gHist = new Uint32Array(256);
  const bHist = new Uint32Array(256);
  const lumaHist = new Uint32Array(256);

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  const pixelCount = Math.max(1, width * height);

  const halfW = width * 0.5;
  const halfH = height * 0.5;

  for (let y = 0; y < height; y += 1) {
    const ny = (y - halfH) / Math.max(1, halfH);
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      let r = data[idx] * exposureGain;
      let g = data[idx + 1] * exposureGain;
      let b = data[idx + 2] * exposureGain;

      // Temperature & tint
      r += temp + tint * 0.45;
      g -= tint * 0.55;
      b -= temp - tint * 0.45;

      // Shadows / highlights tonal rolloff
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      if (shadows !== 0) {
        const shadowMask = Math.max(0, 1 - lum * 1.6);
        const lift = shadows * 62 * shadowMask;
        r += lift;
        g += lift;
        b += lift;
      }
      if (highlights !== 0) {
        const hiMask = Math.max(0, (lum - 0.45) / 0.55);
        const shift = highlights * 62 * hiMask;
        r += shift;
        g += shift;
        b += shift;
      }

      // Contrast around mid-gray
      r = (r - 128) * contrastFactor + 128;
      g = (g - 128) * contrastFactor + 128;
      b = (b - 128) * contrastFactor + 128;

      // Saturation
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = gray + (r - gray) * satFactor;
      g = gray + (g - gray) * satFactor;
      b = gray + (b - gray) * satFactor;

      // Vignette
      if (vignette !== 0) {
        const nx = (x - halfW) / Math.max(1, halfW);
        const distSq = nx * nx + ny * ny;
        const factor = Math.max(0.25, 1 - vignette * 0.55 * distSq);
        r *= factor;
        g *= factor;
        b *= factor;
      }

      const cr = clampByte(r);
      const cg = clampByte(g);
      const cb = clampByte(b);
      const cl = clampByte(0.2126 * cr + 0.7152 * cg + 0.0722 * cb);

      data[idx] = cr;
      data[idx + 1] = cg;
      data[idx + 2] = cb;

      rHist[cr] += 1;
      gHist[cg] += 1;
      bHist[cb] += 1;
      lumaHist[cl] += 1;
      sumR += cr;
      sumG += cg;
      sumB += cb;
    }
  }

  let maxCount = 1;
  for (let i = 4; i < 252; i += 1) {
    maxCount = Math.max(maxCount, rHist[i], gHist[i], bHist[i], lumaHist[i]);
  }

  return {
    r: rHist,
    g: gHist,
    b: bHist,
    luma: lumaHist,
    maxCount,
    shadowClipped: lumaHist[0] + lumaHist[1] > pixelCount * 0.015,
    highlightClipped: lumaHist[254] + lumaHist[255] > pixelCount * 0.015,
    meanRgb: [
      Math.round(sumR / pixelCount),
      Math.round(sumG / pixelCount),
      Math.round(sumB / pixelCount),
    ],
  };
}

export function renderPhotoProjectToCanvas(
  canvas: HTMLCanvasElement,
  project: ProjectSnapshotDto_Serialize,
  loadedImages: Map<string, HTMLImageElement>,
  bypassAdjustment: boolean,
): HistogramBuckets | null {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Base background
  ctx.fillStyle = project.canvas.backgroundHex || "#141518";
  ctx.fillRect(0, 0, w, h);

  for (const layer of project.layers) {
    if (!layer.visible) continue;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity ?? 1));
    ctx.globalCompositeOperation = mapBlendMode(layer.blendMode);
    drawLayerVisual(ctx, layer, w, h, loadedImages);
    ctx.restore();
  }

  const imageData = ctx.getImageData(0, 0, w, h);
  const activeAdj = bypassAdjustment
    ? {
        exposure: 0,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        sharpness: 0,
        vignette: 0,
      }
    : project.masterAdjustment;

  const histogram = applyColorGradeToImageData(imageData, activeAdj);
  ctx.putImageData(imageData, 0, 0);
  return histogram;
}

function drawClipWithOptionalKeyer(
  targetCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  keyer: KeyerConfig | null | undefined,
  drawFn: (ctx: CanvasRenderingContext2D) => void,
): void {
  if (!keyer?.enabled || typeof document === "undefined") {
    drawFn(targetCtx);
    return;
  }
  const offscreen = document.createElement("canvas");
  offscreen.width = width;
  offscreen.height = height;
  const offCtx = offscreen.getContext("2d", { willReadFrequently: true });
  if (!offCtx) {
    drawFn(targetCtx);
    return;
  }
  drawFn(offCtx);
  try {
    const imgData = offCtx.getImageData(0, 0, width, height);
    const { keyed } = applyKeyerToImageData({ width, height, data: imgData.data }, keyer);
    imgData.data.set(keyed.data);
    offCtx.putImageData(imgData, 0, 0);
    targetCtx.drawImage(offscreen, 0, 0);
  } catch {
    // Fallback if canvas is cross-origin tainted
    targetCtx.drawImage(offscreen, 0, 0);
  }
}

export interface TimelineDepthCameraPreviewOverride {
  camera: DepthCameraConfig;
  clipPlanes: Record<string, ClipDepthPlaneConfig>;
}

export function renderTimelineFrameToCanvas(
  canvas: HTMLCanvasElement,
  timeline: TimelineSnapshotDto_Serialize,
  playheadMs: number,
  project: ProjectSnapshotDto_Serialize,
  loadedImages: Map<string, HTMLImageElement>,
  selectedClipId: string | null,
  adjustmentClipsOverride?: readonly AdjustmentClipSpec[] | null,
  resolveClipKeyer?: (clip: TimelineClipDto_Serialize) => KeyerConfig | null,
  clipTrackMattes?: Record<string, ClipTrackMatteSpec> | null,
  depthCameraOverride?: TimelineDepthCameraPreviewOverride | null,
): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = "#101114";
  ctx.fillRect(0, 0, w, h);

  const timeSec = playheadMs / 1000;
  // Render strictly back-to-front using the single visual clip visibility SSOT.
  const effectiveMattes: Record<string, ClipTrackMatteSpec> = clipTrackMattes ?? {};
  const hiddenMatteSourceIds = collectHiddenTrackMatteSourceIds(effectiveMattes);
  const allVisibleClips = resolveVisibleVisualClipsAt(timeline, playheadMs);
  const visibleClips = allVisibleClips.filter((entry) => !hiddenMatteSourceIds.has(entry.clip.id));
  const effectiveAdjustmentClips = mergeEffectiveAdjustmentClips(
    timeline.adjustmentClips,
    adjustmentClipsOverride,
  );
  const allVideoTrackIds = listAllVideoTrackIds(timeline);
  const previewScale = w / Math.max(1, timeline.width || w);

  const findActiveMatteClip = (matteClipId: string): TimelineClipDto_Serialize | null => {
    for (const track of timeline.tracks) {
      if (track.kind !== "video") continue;
      for (const clip of track.clips) {
        if (clip.id === matteClipId) {
          if (playheadMs >= clip.startMs && playheadMs < clip.startMs + clip.durationMs) {
            return clip;
          }
          return null;
        }
      }
    }
    return null;
  };

  let drewAnyClip = false;
  let activeClipAdjustment: ClipColorAdjustmentDto | null = null;

  const depthCameraActive = Boolean(
    depthCameraOverride?.camera.enabled &&
      visibleClips.some((entry) => depthCameraOverride.clipPlanes[entry.clip.id]?.enabled),
  );

  if (depthCameraActive && depthCameraOverride) {
    const evaluatedCam = evaluateDepthCameraAtMs(
      depthCameraOverride.camera,
      playheadMs,
      depthCameraOverride.clipPlanes,
      w,
      h,
    );
    const depthEntries = visibleClips
      .map((entry, idx) => {
        const plane = depthCameraOverride.clipPlanes[entry.clip.id];
        if (!plane?.enabled) return null;
        const projected = projectDepthPlaneToScreen(
          entry.clip.id,
          plane,
          evaluatedCam,
          w,
          h,
          previewScale,
        );
        return projected.visible ? { entry, idx, plane, projected } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => {
        if (Math.abs(b.projected.linearDepth - a.projected.linearDepth) > 1e-4) {
          return b.projected.linearDepth - a.projected.linearDepth;
        }
        return a.idx - b.idx;
      });

    for (const { entry, plane, projected } of depthEntries) {
      drewAnyClip = true;
      const activeClip = entry.clip;
      const baseOpacity = activeClip.transform.opacity ?? 1;
      const activeKeyer = resolveClipKeyer?.(activeClip) ?? null;

      drawClipWithOptionalKeyer(ctx, w, h, activeKeyer, (clipCtx) => {
        clipCtx.save();
        clipCtx.globalAlpha = Math.max(0, Math.min(1, baseOpacity));
        if (projected.blurSigmaPx > 0.15 && "filter" in clipCtx) {
          clipCtx.filter = `blur(${Math.min(24, projected.blurSigmaPx).toFixed(2)}px)`;
        }
        clipCtx.translate(projected.centerX, projected.centerY);
        if (Math.abs(plane.rotationZDeg) > 1e-3) {
          clipCtx.rotate((plane.rotationZDeg * Math.PI) / 180);
        }
        clipCtx.scale(projected.widthPx / Math.max(1, w), projected.heightPx / Math.max(1, h));
        clipCtx.translate(-w * 0.5, -h * 0.5);
        drawTimelineClipVisual(clipCtx, activeClip, w, h, timeSec, project, loadedImages);
        clipCtx.restore();
      });

      if (activeClip.id === selectedClipId || !activeClipAdjustment) {
        activeClipAdjustment = activeClip.adjustment;
      }
    }
  }

  const flatVisibleClips =
    depthCameraActive && depthCameraOverride
      ? visibleClips.filter((entry) => !depthCameraOverride.clipPlanes[entry.clip.id]?.enabled)
      : visibleClips;

  compositeTracksWithScopedAdjustments(
    canvas,
    flatVisibleClips,
    (targetCtx, { clip: activeClip }) => {
      drewAnyClip = true;

      const worldEval = evaluateClipWorldTransformAtMs(timeline, activeClip, playheadMs, w, h);
      const tr = worldEval.worldTransform;
      const zoom = tr.zoom ?? 1;
      const panX = tr.panX ?? 0;
      const panY = tr.panY ?? 0;
      const rotationDeg = tr.rotationDeg ?? 0;
      const baseOpacity = tr.opacity ?? 1;

      // Transition opacity ramp
      let transAlpha = 1;
      if (activeClip.transitionIn && activeClip.transitionIn.durationMs > 0) {
        const elapsed = playheadMs - activeClip.startMs;
        if (elapsed < activeClip.transitionIn.durationMs) {
          transAlpha = Math.max(0.15, elapsed / activeClip.transitionIn.durationMs);
        }
      }

      const activeKeyer = resolveClipKeyer?.(activeClip) ?? null;
      const activeMatte = effectiveMattes[activeClip.id] ?? null;
      const clipBlurPx = evaluateClipBlurRadiusAtPlayhead(activeClip, playheadMs) * previewScale;

      const drawSingleClip = (
        clipCtx: CanvasRenderingContext2D,
        clipToDraw: TimelineClipDto_Serialize,
        opacityMult: number,
      ) => {
        const clipEval = evaluateClipWorldTransformAtMs(timeline, clipToDraw, playheadMs, w, h);
        const ctr = clipEval.worldTransform;
        const czoom = ctr.zoom ?? 1;
        const cpanX = ctr.panX ?? 0;
        const cpanY = ctr.panY ?? 0;
        const crot = ctr.rotationDeg ?? 0;
        const copacity = ctr.opacity ?? 1;
        const cblur = evaluateClipBlurRadiusAtPlayhead(clipToDraw, playheadMs) * previewScale;

        clipCtx.save();
        clipCtx.globalAlpha = Math.max(0, Math.min(1, copacity * opacityMult));
        if (cblur > 0.05 && "filter" in clipCtx) {
          clipCtx.filter = `blur(${cblur.toFixed(2)}px)`;
        }
        const centerX = w * 0.5 + cpanX * w;
        const centerY = h * 0.5 + cpanY * h;
        clipCtx.translate(centerX, centerY);
        if (Math.abs(crot) > 1e-4) {
          clipCtx.rotate((crot * Math.PI) / 180);
        }
        clipCtx.scale(czoom, czoom);
        clipCtx.translate(-w * 0.5, -h * 0.5);

        const cx = (ctr.cropX ?? 0) * w;
        const cy = (ctr.cropY ?? 0) * h;
        const cw = (ctr.cropWidth ?? 1) * w;
        const ch = (ctr.cropHeight ?? 1) * h;
        clipCtx.beginPath();
        clipCtx.rect(cx, cy, cw, ch);
        clipCtx.clip();

        drawTimelineClipVisual(clipCtx, clipToDraw, w, h, timeSec, project, loadedImages);
        clipCtx.restore();
      };

      if (activeMatte && isTrackMatteActive(activeMatte) && typeof document !== "undefined") {
        const fillOff = document.createElement("canvas");
        fillOff.width = w;
        fillOff.height = h;
        const fillOffCtx = fillOff.getContext("2d", { willReadFrequently: true });
        if (fillOffCtx) {
          drawClipWithOptionalKeyer(fillOffCtx, w, h, activeKeyer, (clipCtx) => {
            drawSingleClip(clipCtx, activeClip, transAlpha);
          });
          let matteBytes: Uint8ClampedArray | null = null;
          const matteClip = findActiveMatteClip(activeMatte.matteClipId);
          if (matteClip) {
            const matteOff = document.createElement("canvas");
            matteOff.width = w;
            matteOff.height = h;
            const matteOffCtx = matteOff.getContext("2d", { willReadFrequently: true });
            if (matteOffCtx) {
              drawSingleClip(matteOffCtx, matteClip, 1);
              try {
                matteBytes = matteOffCtx.getImageData(0, 0, w, h).data;
              } catch {
                matteBytes = null;
              }
            }
          }
          try {
            const fillData = fillOffCtx.getImageData(0, 0, w, h);
            applyTrackMatteToRgbaBuffer(fillData.data, matteBytes, w, h, activeMatte, previewScale);
            fillOffCtx.putImageData(fillData, 0, 0);
          } catch {
            // Cross-origin tainted fallback
          }
          targetCtx.drawImage(fillOff, 0, 0);
        }
      } else {
        drawClipWithOptionalKeyer(targetCtx, w, h, activeKeyer, (clipCtx) => {
          clipCtx.save();
          clipCtx.globalAlpha = Math.max(0, Math.min(1, baseOpacity * transAlpha));
          if (clipBlurPx > 0.05 && "filter" in clipCtx) {
            clipCtx.filter = `blur(${clipBlurPx.toFixed(2)}px)`;
          }

          const centerX = w * 0.5 + panX * w;
          const centerY = h * 0.5 + panY * h;
          clipCtx.translate(centerX, centerY);
          if (Math.abs(rotationDeg) > 1e-4) {
            clipCtx.rotate((rotationDeg * Math.PI) / 180);
          }
          clipCtx.scale(zoom, zoom);
          clipCtx.translate(-w * 0.5, -h * 0.5);

          // Clip crop mask in clip local space
          const cx = (tr.cropX ?? 0) * w;
          const cy = (tr.cropY ?? 0) * h;
          const cw = (tr.cropWidth ?? 1) * w;
          const ch = (tr.cropHeight ?? 1) * h;
          clipCtx.beginPath();
          clipCtx.rect(cx, cy, cw, ch);
          clipCtx.clip();

          drawTimelineClipVisual(clipCtx, activeClip, w, h, timeSec, project, loadedImages);
          clipCtx.restore();
        });
      }

      if (activeClip.id === selectedClipId) {
        const centerX = w * 0.5 + panX * w;
        const centerY = h * 0.5 + panY * h;
        targetCtx.save();
        targetCtx.translate(centerX, centerY);
        if (Math.abs(rotationDeg) > 1e-4) {
          targetCtx.rotate((rotationDeg * Math.PI) / 180);
        }
        targetCtx.scale(zoom, zoom);
        targetCtx.translate(-w * 0.5, -h * 0.5);
        targetCtx.strokeStyle = "#4b8df8";
        targetCtx.lineWidth = 2 / Math.max(0.25, zoom);
        targetCtx.strokeRect(2, 2, w - 4, h - 4);
        targetCtx.restore();
      }

      if (activeClip.id === selectedClipId || !activeClipAdjustment) {
        activeClipAdjustment = activeClip.adjustment;
      }
    },
    {
      allVideoTrackIds,
      adjustmentClips: effectiveAdjustmentClips,
      playheadMs,
      previewScale,
    },
  );

  if (drewAnyClip && activeClipAdjustment) {
    const imgData = ctx.getImageData(0, 0, w, h);
    applyColorGradeToImageData(imgData, activeClipAdjustment);
    ctx.putImageData(imgData, 0, 0);
  } else if (!drewAnyClip) {
    ctx.fillStyle = "#636977";
    ctx.font = "500 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("プレイヘッド位置に映像クリップがありません", w / 2, h / 2);
  }

  // Render active subtitle track cues on top
  const subtitleTracks = timeline.tracks.filter(isSubtitleTrackRenderable);
  for (const track of subtitleTracks) {
    const activeCue = track.subtitleCues.find(
      (cue) => playheadMs >= cue.startMs && playheadMs < cue.endMs,
    );
    if (!activeCue) continue;
    const fontSize = Math.max(10, Math.round(Math.min(w * 0.052, h * 0.036)));
    ctx.save();
    ctx.font = `600 ${fontSize}px "Noto Sans JP", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const metrics = ctx.measureText(activeCue.text);
    const padX = 10;
    const boxW = Math.min(w - 16, metrics.width + padX * 2);
    const boxH = fontSize + 12;
    const boxY = h * 0.83 - boxH / 2;
    ctx.fillStyle = "rgba(20, 21, 24, 0.82)";
    ctx.fillRect((w - boxW) / 2, boxY, boxW, boxH);
    ctx.strokeStyle = "rgba(199, 141, 54, 0.55)";
    ctx.lineWidth = 1;
    ctx.strokeRect((w - boxW) / 2, boxY, boxW, boxH);
    ctx.fillStyle = "#f2f4f8";
    ctx.fillText(activeCue.text, w / 2, h * 0.83, w - 28);
    ctx.restore();
  }
}

function drawTimelineClipVisual(
  ctx: CanvasRenderingContext2D,
  clip: TimelineClipDto_Serialize,
  w: number,
  h: number,
  timeSec: number,
  project: ProjectSnapshotDto_Serialize,
  loadedImages: Map<string, HTMLImageElement>,
): void {
  const img = loadedImages.get(clip.sourcePath);
  if (img?.complete && img.naturalWidth > 0) {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return;
  }

  if (clip.sourcePath.includes("composite")) {
    ctx.fillStyle = project.canvas.backgroundHex || "#141518";
    ctx.fillRect(0, 0, w, h);
    for (const layer of project.layers) {
      if (!layer.visible) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity ?? 1;
      drawLayerVisual(ctx, layer, w, h, loadedImages);
      ctx.restore();
    }
    return;
  }

  if (clip.sourcePath.includes("harbor")) {
    drawHarborScene(ctx, w, h, timeSec);
    return;
  }
  if (clip.sourcePath.includes("coffee")) {
    drawCoffeeTablePhoto(ctx, w, h);
    return;
  }
  if (clip.sourcePath.includes("portrait")) {
    ctx.fillStyle = "#20242c";
    ctx.fillRect(0, 0, w, h);
    drawPortraitSubject(ctx, w, h);
    return;
  }
  drawGoldenHourStreet(ctx, w, h);
}
