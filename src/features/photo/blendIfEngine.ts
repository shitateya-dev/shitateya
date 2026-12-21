export type BlendIfChannel = "gray" | "red" | "green" | "blue";

export interface BlendIfRange {
  blackClip: number;
  blackFeather: number;
  whiteFeather: number;
  whiteClip: number;
}

export interface BlendIfConfig {
  enabled: boolean;
  channel: BlendIfChannel;
  thisLayer: BlendIfRange;
  underlyingLayer: BlendIfRange;
}

export type BlendIfPresetId =
  "remove_dark_glow" | "remove_bright_shadow" | "blend_into_highlights" | "blend_into_shadows";

export interface BlendIfChannelMeta {
  readonly id: BlendIfChannel;
  readonly label: string;
}

export const BLEND_IF_CHANNELS: readonly BlendIfChannelMeta[] = [
  { id: "gray", label: "輝度" },
  { id: "red", label: "赤" },
  { id: "green", label: "緑" },
  { id: "blue", label: "青" },
];

export interface BlendIfPresetMeta {
  readonly id: BlendIfPresetId;
  readonly label: string;
  readonly description: string;
  readonly channel: BlendIfChannel;
  readonly thisLayer: Readonly<BlendIfRange>;
  readonly underlyingLayer: Readonly<BlendIfRange>;
}

const DEFAULT_RANGE: Readonly<BlendIfRange> = {
  blackClip: 0,
  blackFeather: 0,
  whiteFeather: 255,
  whiteClip: 255,
};

export const BLEND_IF_PRESETS: readonly BlendIfPresetMeta[] = [
  {
    id: "remove_dark_glow",
    label: "暗部抜き（光・炎・煙）",
    description: "暗部抜き（光・炎・煙重ね）",
    channel: "gray",
    thisLayer: { blackClip: 15, blackFeather: 75, whiteFeather: 255, whiteClip: 255 },
    underlyingLayer: DEFAULT_RANGE,
  },
  {
    id: "remove_bright_shadow",
    label: "明部抜き（影・質感）",
    description: "明部抜き（影・紙質感重ね）",
    channel: "gray",
    thisLayer: { blackClip: 0, blackFeather: 0, whiteFeather: 180, whiteClip: 240 },
    underlyingLayer: DEFAULT_RANGE,
  },
  {
    id: "blend_into_highlights",
    label: "下層の明部へなじませる",
    description: "下の明るい部分を透かして質感・文字をなじませる",
    channel: "gray",
    thisLayer: DEFAULT_RANGE,
    underlyingLayer: { blackClip: 0, blackFeather: 0, whiteFeather: 170, whiteClip: 245 },
  },
  {
    id: "blend_into_shadows",
    label: "下層の暗部へなじませる",
    description: "下の暗い部分を透かしてハイライト側へなじませる",
    channel: "gray",
    thisLayer: DEFAULT_RANGE,
    underlyingLayer: { blackClip: 10, blackFeather: 85, whiteFeather: 255, whiteClip: 255 },
  },
];

const VALID_CHANNELS = new Set<BlendIfChannel>(["gray", "red", "green", "blue"]);

export function clampBlendIfByte(value: number, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function createDefaultBlendIfRange(): BlendIfRange {
  return {
    blackClip: 0,
    blackFeather: 0,
    whiteFeather: 255,
    whiteClip: 255,
  };
}

export function createDefaultBlendIfConfig(): BlendIfConfig {
  return {
    enabled: false,
    channel: "gray",
    thisLayer: createDefaultBlendIfRange(),
    underlyingLayer: createDefaultBlendIfRange(),
  };
}

export function cloneBlendIfRange(range: Readonly<BlendIfRange>): BlendIfRange {
  return {
    blackClip: range.blackClip,
    blackFeather: range.blackFeather,
    whiteFeather: range.whiteFeather,
    whiteClip: range.whiteClip,
  };
}

export function cloneBlendIfConfig(config: Readonly<BlendIfConfig>): BlendIfConfig {
  return {
    enabled: Boolean(config.enabled),
    channel: VALID_CHANNELS.has(config.channel) ? config.channel : "gray",
    thisLayer: cloneBlendIfRange(config.thisLayer),
    underlyingLayer: cloneBlendIfRange(config.underlyingLayer),
  };
}

export function normalizeBlendIfRange(raw: unknown): BlendIfRange {
  if (!raw || typeof raw !== "object") {
    return createDefaultBlendIfRange();
  }
  const obj = raw as Record<string, unknown>;
  const blackClip = clampBlendIfByte(obj.blackClip as number, 0);
  const blackFeather = Math.max(blackClip, clampBlendIfByte(obj.blackFeather as number, blackClip));
  const whiteClip = Math.max(blackFeather, clampBlendIfByte(obj.whiteClip as number, 255));
  const whiteFeather = Math.max(
    blackFeather,
    Math.min(whiteClip, clampBlendIfByte(obj.whiteFeather as number, whiteClip)),
  );
  return {
    blackClip,
    blackFeather,
    whiteFeather,
    whiteClip,
  };
}

export function normalizeBlendIfConfig(raw: unknown): BlendIfConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultBlendIfConfig();
  }
  const obj = raw as Record<string, unknown>;
  const channel: BlendIfChannel =
    typeof obj.channel === "string" && VALID_CHANNELS.has(obj.channel as BlendIfChannel)
      ? (obj.channel as BlendIfChannel)
      : "gray";
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : false,
    channel,
    thisLayer: normalizeBlendIfRange(obj.thisLayer),
    underlyingLayer: normalizeBlendIfRange(obj.underlyingLayer),
  };
}

/**
 * Updates one stop of a Blend-If range while maintaining exact monotonic order:
 * `0 <= blackClip <= blackFeather <= whiteFeather <= whiteClip <= 255`.
 */
export function updateBlendIfRangeStop(
  range: Readonly<BlendIfRange>,
  key: keyof BlendIfRange,
  nextValue: number,
): BlendIfRange {
  const normalized = normalizeBlendIfRange(range);
  const v = clampBlendIfByte(nextValue, normalized[key]);
  let { blackClip, blackFeather, whiteFeather, whiteClip } = normalized;

  if (key === "blackClip") {
    blackClip = v;
    if (blackFeather < blackClip) blackFeather = blackClip;
    if (whiteFeather < blackFeather) whiteFeather = blackFeather;
    if (whiteClip < whiteFeather) whiteClip = whiteFeather;
  } else if (key === "blackFeather") {
    blackFeather = v;
    if (blackClip > blackFeather) blackClip = blackFeather;
    if (whiteFeather < blackFeather) whiteFeather = blackFeather;
    if (whiteClip < whiteFeather) whiteClip = whiteFeather;
  } else if (key === "whiteFeather") {
    whiteFeather = v;
    if (whiteClip < whiteFeather) whiteClip = whiteFeather;
    if (blackFeather > whiteFeather) blackFeather = whiteFeather;
    if (blackClip > blackFeather) blackClip = blackFeather;
  } else {
    whiteClip = v;
    if (whiteFeather > whiteClip) whiteFeather = whiteClip;
    if (blackFeather > whiteFeather) blackFeather = whiteFeather;
    if (blackClip > blackFeather) blackClip = blackFeather;
  }

  return { blackClip, blackFeather, whiteFeather, whiteClip };
}

export function isDefaultBlendIfRange(range: Readonly<BlendIfRange>): boolean {
  return (
    range.blackClip <= 0 &&
    range.blackFeather <= 0 &&
    range.whiteFeather >= 255 &&
    range.whiteClip >= 255
  );
}

export function isDefaultBlendIfConfig(config: Readonly<BlendIfConfig>): boolean {
  return (
    !config.enabled &&
    config.channel === "gray" &&
    isDefaultBlendIfRange(config.thisLayer) &&
    isDefaultBlendIfRange(config.underlyingLayer)
  );
}

export function hasActiveBlendIf(config: Readonly<BlendIfConfig> | null | undefined): boolean {
  if (!config?.enabled) {
    return false;
  }
  return !isDefaultBlendIfRange(config.thisLayer) || !isDefaultBlendIfRange(config.underlyingLayer);
}

export function applyBlendIfPreset(presetId: BlendIfPresetId): BlendIfConfig {
  const preset = BLEND_IF_PRESETS.find((item) => item.id === presetId) ?? BLEND_IF_PRESETS[0];
  return {
    enabled: true,
    channel: preset.channel,
    thisLayer: cloneBlendIfRange(preset.thisLayer),
    underlyingLayer: cloneBlendIfRange(preset.underlyingLayer),
  };
}

function rangesEqual(a: Readonly<BlendIfRange>, b: Readonly<BlendIfRange>): boolean {
  return (
    a.blackClip === b.blackClip &&
    a.blackFeather === b.blackFeather &&
    a.whiteFeather === b.whiteFeather &&
    a.whiteClip === b.whiteClip
  );
}

export function detectActiveBlendIfPreset(config: Readonly<BlendIfConfig>): BlendIfPresetId | null {
  if (!config.enabled) return null;
  for (const preset of BLEND_IF_PRESETS) {
    if (
      config.channel === preset.channel &&
      rangesEqual(config.thisLayer, preset.thisLayer) &&
      rangesEqual(config.underlyingLayer, preset.underlyingLayer)
    ) {
      return preset.id;
    }
  }
  return null;
}

export function resetBlendIfConfig(): BlendIfConfig {
  return createDefaultBlendIfConfig();
}

export function toggleBlendIfEnabled(config: Readonly<BlendIfConfig>): BlendIfConfig {
  return {
    ...cloneBlendIfConfig(config),
    enabled: !config.enabled,
  };
}

export function sampleBlendIfChannelValue(
  r: number,
  g: number,
  b: number,
  channel: BlendIfChannel,
): number {
  if (channel === "red") return r;
  if (channel === "green") return g;
  if (channel === "blue") return b;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function evaluateBlendIfRangeAlpha(value: number, range: Readonly<BlendIfRange>): number {
  const bc = range.blackClip;
  const bf = Math.max(bc, range.blackFeather);
  const wc = Math.max(bf, range.whiteClip);
  const wf = Math.max(bf, Math.min(wc, range.whiteFeather));

  let blackFactor: number;
  if (bc <= 0 && bf <= 0) {
    blackFactor = 1;
  } else if (bf === bc) {
    blackFactor = value < bc ? 0 : 1;
  } else if (value <= bc) {
    blackFactor = 0;
  } else if (value >= bf) {
    blackFactor = 1;
  } else {
    blackFactor = (value - bc) / (bf - bc);
  }

  let whiteFactor: number;
  if (wf >= 255 && wc >= 255) {
    whiteFactor = 1;
  } else if (wc === wf) {
    whiteFactor = value > wc ? 0 : 1;
  } else if (value >= wc) {
    whiteFactor = 0;
  } else if (value <= wf) {
    whiteFactor = 1;
  } else {
    whiteFactor = (wc - value) / (wc - wf);
  }

  return Math.max(0, Math.min(1, blackFactor * whiteFactor));
}

/**
 * Pure per-pixel Blend-If alpha multiplier in `[0, 1]`.
 * Combines smooth linear ramps from both `thisLayer` and `underlyingLayer`.
 */
export function evaluateBlendIfAlpha(
  thisRgba: ArrayLike<number>,
  underlyingRgba: ArrayLike<number>,
  config: Readonly<BlendIfConfig>,
): number {
  if (!hasActiveBlendIf(config)) {
    return 1;
  }
  const thisValue = sampleBlendIfChannelValue(
    thisRgba[0] ?? 0,
    thisRgba[1] ?? 0,
    thisRgba[2] ?? 0,
    config.channel,
  );
  const underlyingValue = sampleBlendIfChannelValue(
    underlyingRgba[0] ?? 0,
    underlyingRgba[1] ?? 0,
    underlyingRgba[2] ?? 0,
    config.channel,
  );
  const thisAlpha = evaluateBlendIfRangeAlpha(thisValue, config.thisLayer);
  const underlyingAlpha = evaluateBlendIfRangeAlpha(underlyingValue, config.underlyingLayer);
  return Math.max(0, Math.min(1, thisAlpha * underlyingAlpha));
}

/**
 * Fast pixel pass that modulates `thisRgba` alpha using `thisLayer` and `underlyingLayer`
 * luminosity/channel Blend-If ranges.
 * Zero-cost early exit returning `thisRgba` unchanged when disabled or default `0, 0, 255, 255`.
 */
export function applyBlendIfToRgba(
  thisRgba: Uint8ClampedArray,
  underlyingRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: Readonly<BlendIfConfig>,
): Uint8ClampedArray {
  if (!hasActiveBlendIf(config) || width <= 0 || height <= 0) {
    return thisRgba;
  }

  const pixelCount = Math.min(width * height, Math.floor(thisRgba.length / 4));
  if (pixelCount <= 0) {
    return thisRgba;
  }

  const out = new Uint8ClampedArray(thisRgba);
  const channel = config.channel;
  const tRange = normalizeBlendIfRange(config.thisLayer);
  const uRange = normalizeBlendIfRange(config.underlyingLayer);
  const useThis = !isDefaultBlendIfRange(tRange);
  const useUnder = !isDefaultBlendIfRange(uRange);

  const tBc = tRange.blackClip;
  const tBf = tRange.blackFeather;
  const tWf = tRange.whiteFeather;
  const tWc = tRange.whiteClip;
  const tBlackSpan = tBf - tBc;
  const tWhiteSpan = tWc - tWf;

  const uBc = uRange.blackClip;
  const uBf = uRange.blackFeather;
  const uWf = uRange.whiteFeather;
  const uWc = uRange.whiteClip;
  const uBlackSpan = uBf - uBc;
  const uWhiteSpan = uWc - uWf;

  const underLen = underlyingRgba.length;

  for (let p = 0; p < pixelCount; p += 1) {
    const i = p * 4;
    const srcAlpha = out[i + 3];
    if (srcAlpha === 0) continue;

    let factor = 1;

    if (useThis) {
      const r = out[i];
      const g = out[i + 1];
      const b = out[i + 2];
      const tv =
        channel === "red"
          ? r
          : channel === "green"
            ? g
            : channel === "blue"
              ? b
              : 0.2126 * r + 0.7152 * g + 0.0722 * b;

      let bf = 1;
      if (tBc > 0 || tBf > 0) {
        if (tBlackSpan === 0) {
          bf = tv < tBc ? 0 : 1;
        } else if (tv <= tBc) {
          bf = 0;
        } else if (tv < tBf) {
          bf = (tv - tBc) / tBlackSpan;
        }
      }

      let wf = 1;
      if (tWf < 255 || tWc < 255) {
        if (tWhiteSpan === 0) {
          wf = tv > tWc ? 0 : 1;
        } else if (tv >= tWc) {
          wf = 0;
        } else if (tv > tWf) {
          wf = (tWc - tv) / tWhiteSpan;
        }
      }

      factor *= bf * wf;
      if (factor <= 0) {
        out[i + 3] = 0;
        continue;
      }
    }

    if (useUnder) {
      const ur = i < underLen ? underlyingRgba[i] : 0;
      const ug = i + 1 < underLen ? underlyingRgba[i + 1] : 0;
      const ub = i + 2 < underLen ? underlyingRgba[i + 2] : 0;
      const uv =
        channel === "red"
          ? ur
          : channel === "green"
            ? ug
            : channel === "blue"
              ? ub
              : 0.2126 * ur + 0.7152 * ug + 0.0722 * ub;

      let bf = 1;
      if (uBc > 0 || uBf > 0) {
        if (uBlackSpan === 0) {
          bf = uv < uBc ? 0 : 1;
        } else if (uv <= uBc) {
          bf = 0;
        } else if (uv < uBf) {
          bf = (uv - uBc) / uBlackSpan;
        }
      }

      let wf = 1;
      if (uWf < 255 || uWc < 255) {
        if (uWhiteSpan === 0) {
          wf = uv > uWc ? 0 : 1;
        } else if (uv >= uWc) {
          wf = 0;
        } else if (uv > uWf) {
          wf = (uWc - uv) / uWhiteSpan;
        }
      }

      factor *= bf * wf;
      if (factor <= 0) {
        out[i + 3] = 0;
        continue;
      }
    }

    if (factor < 1) {
      out[i + 3] = Math.max(0, Math.min(255, Math.round(srcAlpha * factor)));
    }
  }

  return out;
}

/**
 * Composites `thisRgba` over `underlyingRgba` (Porter-Duff source-over) after applying
 * the Blend-If alpha mask and optional layer opacity.
 */
export function compositeBlendIfOverUnderlying(
  thisRgba: Uint8ClampedArray,
  underlyingRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: Readonly<BlendIfConfig>,
  layerOpacity = 1,
): Uint8ClampedArray {
  const masked = applyBlendIfToRgba(thisRgba, underlyingRgba, width, height, config);
  const pixelCount = Math.min(width * height, Math.floor(masked.length / 4));
  const out = new Uint8ClampedArray(underlyingRgba.length);
  out.set(underlyingRgba);
  const opacity = Math.max(0, Math.min(1, layerOpacity));

  for (let p = 0; p < pixelCount; p += 1) {
    const i = p * 4;
    const sa = (masked[i + 3] / 255) * opacity;
    if (sa <= 0) continue;
    const da = (out[i + 3] ?? 255) / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }
    const invSa = 1 - sa;
    out[i] = Math.round((masked[i] * sa + out[i] * da * invSa) / outA);
    out[i + 1] = Math.round((masked[i + 1] * sa + out[i + 1] * da * invSa) / outA);
    out[i + 2] = Math.round((masked[i + 2] * sa + out[i + 2] * da * invSa) / outA);
    out[i + 3] = Math.round(outA * 255);
  }
  return out;
}

/**
 * Generates SVG polyline/polygon coordinates for the active Blend-If opacity curve
 * over a `[0..255]` luminosity bar.
 */
export function buildBlendIfCurveSvgPoints(
  range: Readonly<BlendIfRange>,
  width = 255,
  height = 24,
  padY = 2,
): { linePoints: string; areaPoints: string } {
  const norm = normalizeBlendIfRange(range);
  const yTop = padY;
  const yBottom = height - padY;
  const scaleX = width / 255;
  const toY = (alpha: number) => Number((yBottom - alpha * (yBottom - yTop)).toFixed(2));
  const toX = (v: number) => Number((v * scaleX).toFixed(2));

  const stops: Array<[number, number]> = [];
  const startAlpha = evaluateBlendIfRangeAlpha(0, norm);
  stops.push([0, startAlpha]);

  const criticalValues = [norm.blackClip, norm.blackFeather, norm.whiteFeather, norm.whiteClip];
  for (const v of criticalValues) {
    if (v > 0 && v < 255) {
      const leftVal = Math.max(0, v - 0.01);
      const rightVal = Math.min(255, v + 0.01);
      const aLeft = evaluateBlendIfRangeAlpha(leftVal, norm);
      const aAt = evaluateBlendIfRangeAlpha(v, norm);
      const aRight = evaluateBlendIfRangeAlpha(rightVal, norm);
      if (Math.abs(aLeft - aAt) > 0.02) {
        stops.push([v, aLeft]);
      }
      stops.push([v, aAt]);
      if (Math.abs(aRight - aAt) > 0.02) {
        stops.push([v, aRight]);
      }
    }
  }

  const endAlpha = evaluateBlendIfRangeAlpha(255, norm);
  stops.push([255, endAlpha]);

  const linePairs = stops.map(([v, a]) => `${toX(v)},${toY(a)}`);
  const linePoints = linePairs.join(" ");
  const areaPoints = `${toX(0)},${yBottom} ${linePoints} ${toX(255)},${yBottom}`;
  return { linePoints, areaPoints };
}
