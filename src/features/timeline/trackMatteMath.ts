import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";

export const MAX_TRACK_MATTE_FEATHER_PX = 40;

export type TrackMatteMode = "alpha" | "alpha_inverted" | "luma" | "luma_inverted";

export type TrackMattePreviewViewMode = "composite" | "matte_overlay" | "split_compare";

export interface ClipTrackMatteSpec {
  matteClipId: string;
  mode: TrackMatteMode;
  hideMatteSource: boolean;
  featherPx: number;
  enabled: boolean;
}

export interface TrackMatteModeMeta {
  id: TrackMatteMode;
  label: string;
  shortLabel: string;
  description: string;
  inverted: boolean;
  usesLuma: boolean;
}

export const TRACK_MATTE_MODE_CATALOG: readonly TrackMatteModeMeta[] = [
  {
    id: "alpha",
    label: "アルファマット（内側のみ表示）",
    shortLabel: "アルファ",
    description: "動く文字や図形の不透明な内側だけに映像を見せ、半透明の縁も滑らかに残します。",
    inverted: false,
    usesLuma: false,
  },
  {
    id: "alpha_inverted",
    label: "アルファ反転（外側のみ表示）",
    shortLabel: "アルファ反転",
    description: "文字や図形の内側を抜き、外側だけに映像を見せます。半透明の縁も反転して残ります。",
    inverted: true,
    usesLuma: false,
  },
  {
    id: "luma",
    label: "ルミナンスマット（明るい部分）",
    shortLabel: "ルミナンス",
    description: "マット素材の明るい部分ほど映像を濃く表示します。",
    inverted: false,
    usesLuma: true,
  },
  {
    id: "luma_inverted",
    label: "ルミナンス反転（暗い部分）",
    shortLabel: "ルミナンス反転",
    description: "マット素材の暗い部分ほど映像を濃く表示します。",
    inverted: true,
    usesLuma: true,
  },
];

export function findTrackMatteModeMeta(mode: TrackMatteMode): TrackMatteModeMeta {
  return TRACK_MATTE_MODE_CATALOG.find((m) => m.id === mode) ?? TRACK_MATTE_MODE_CATALOG[0];
}

export function isTrackMatteInverted(mode: TrackMatteMode): boolean {
  return mode === "alpha_inverted" || mode === "luma_inverted";
}

export function isTrackMatteLuma(mode: TrackMatteMode): boolean {
  return mode === "luma" || mode === "luma_inverted";
}

export function isTrackMatteActive(spec: ClipTrackMatteSpec | null | undefined): boolean {
  return Boolean(spec?.enabled && spec.matteClipId.trim().length > 0);
}

/** Rust `raw_matte_channel_value` と同一数式（0.0..=1.0） */
export function rawMatteChannelValue(
  r: number,
  g: number,
  b: number,
  a: number,
  mode: TrackMatteMode,
): number {
  const alpha = a / 255;
  if (isTrackMatteLuma(mode)) {
    const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return Math.max(0, Math.min(1, luma * alpha));
  }
  return alpha;
}

/** Rust `matte_factor_from_channel` と同一数式（0.0..=1.0） */
export function matteFactorFromChannel(raw: number, mode: TrackMatteMode): number {
  const clamped = Math.max(0, Math.min(1, raw));
  return isTrackMatteInverted(mode) ? 1 - clamped : clamped;
}

/** 分離型ガウスぼかし（Rust `blur_scalar_field_separable` と同一数式） */
function blurScalarFieldSeparable(
  src: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  const radius = Math.max(1, Math.min(64, Math.ceil(sigma * 3)));
  const kernel = new Float32Array(radius * 2 + 1);
  const invTwoSigmaSq = 1 / (2 * sigma * sigma);
  let weightSum = 0;
  for (let k = -radius; k <= radius; k += 1) {
    const w = Math.exp(-(k * k) * invTwoSigmaSq);
    kernel[k + radius] = w;
    weightSum += w;
  }
  if (weightSum > 0) {
    for (let i = 0; i < kernel.length; i += 1) {
      kernel[i] /= weightSum;
    }
  }

  const horiz = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let ki = 0; ki < kernel.length; ki += 1) {
        const sx = Math.max(0, Math.min(width - 1, x + ki - radius));
        acc += src[rowOff + sx] * kernel[ki];
      }
      horiz[rowOff + x] = acc;
    }
  }

  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let ki = 0; ki < kernel.length; ki += 1) {
        const sy = Math.max(0, Math.min(height - 1, y + ki - radius));
        acc += horiz[sy * width + x] * kernel[ki];
      }
      out[y * width + x] = Math.max(0, Math.min(1, acc));
    }
  }
  return out;
}

/**
 * Rust `apply_track_matte_rgba` と同一の画素合成ロジック。
 * プレビューキャンバス（モニター・スタジオ）で書き出し MP4 と一致する半透明エッジ・反転を再現する。
 */
export function applyTrackMatteToRgbaBuffer(
  fillRgba: Uint8ClampedArray,
  matteRgba: Uint8ClampedArray | null,
  width: number,
  height: number,
  spec: ClipTrackMatteSpec,
  scale = 1,
): void {
  if (!isTrackMatteActive(spec) || width <= 0 || height <= 0) return;
  const pixelCount = width * height;
  const expectedLen = pixelCount * 4;
  if (fillRgba.length !== expectedLen) return;

  if (!matteRgba || matteRgba.length !== expectedLen) {
    if (!isTrackMatteInverted(spec.mode)) {
      fillRgba.fill(0);
    }
    return;
  }

  const safeScale = Math.max(1e-3, Math.min(16, scale));
  const featherSigma = spec.featherPx * safeScale * 0.5;
  if (featherSigma > 0.05) {
    const field = new Float32Array(pixelCount);
    for (let i = 0; i < pixelCount; i += 1) {
      const off = i * 4;
      field[i] = rawMatteChannelValue(
        matteRgba[off],
        matteRgba[off + 1],
        matteRgba[off + 2],
        matteRgba[off + 3],
        spec.mode,
      );
    }
    const blurred = blurScalarFieldSeparable(field, width, height, featherSigma);
    for (let i = 0; i < pixelCount; i += 1) {
      const off = i * 4;
      const factor = matteFactorFromChannel(blurred[i], spec.mode);
      const newA = Math.max(0, Math.min(255, Math.round(fillRgba[off + 3] * factor)));
      fillRgba[off + 3] = newA;
      if (newA === 0) {
        fillRgba[off] = 0;
        fillRgba[off + 1] = 0;
        fillRgba[off + 2] = 0;
      }
    }
    return;
  }

  for (let i = 0; i < pixelCount; i += 1) {
    const off = i * 4;
    const raw = rawMatteChannelValue(
      matteRgba[off],
      matteRgba[off + 1],
      matteRgba[off + 2],
      matteRgba[off + 3],
      spec.mode,
    );
    const factor = matteFactorFromChannel(raw, spec.mode);
    const newA = Math.max(0, Math.min(255, Math.round(fillRgba[off + 3] * factor)));
    fillRgba[off + 3] = newA;
    if (newA === 0) {
      fillRgba[off] = 0;
      fillRgba[off + 1] = 0;
      fillRgba[off + 2] = 0;
    }
  }
}

export interface TrackMatteVideoClipEntry {
  clip: TimelineClipDto_Serialize;
  trackId: string;
  trackOrder: number;
  trackLabel: string;
  displayName: string;
}

export function sanitizeClipDisplayName(
  clip: TimelineClipDto_Serialize,
  fallbackIndex: number,
): string {
  const trimmed = (clip.name || "").trim();
  if (trimmed && !/^clip_[a-z0-9_]+$/i.test(trimmed)) {
    return trimmed;
  }
  const base = (clip.sourcePath || "").split(/[\\/]/).pop() || "";
  const noExt = base.replace(/\.[^.]+$/, "").trim();
  if (noExt && !/^clip_[a-z0-9_]+$/i.test(noExt)) {
    return noExt;
  }
  return `映像素材 ${fallbackIndex + 1}`;
}

export function collectTrackMatteVideoClipEntries(
  timeline: TimelineSnapshotDto_Serialize | null | undefined,
): TrackMatteVideoClipEntry[] {
  if (!timeline) return [];
  const entries: TrackMatteVideoClipEntry[] = [];
  let videoTrackOrder = 0;
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    const trackLabel = `映像 ${videoTrackOrder + 1}`;
    for (const clip of track.clips) {
      entries.push({
        clip,
        trackId: track.id,
        trackOrder: videoTrackOrder,
        trackLabel,
        displayName: sanitizeClipDisplayName(clip, entries.length),
      });
    }
    videoTrackOrder += 1;
  }
  return entries;
}

export function collectHiddenTrackMatteSourceIds(
  clipMattes: Record<string, ClipTrackMatteSpec>,
): Set<string> {
  const hidden = new Set<string>();
  for (const spec of Object.values(clipMattes)) {
    if (isTrackMatteActive(spec) && spec.hideMatteSource) {
      hidden.add(spec.matteClipId.trim());
    }
  }
  return hidden;
}

export interface TrackMatteValidationResult {
  ok: boolean;
  error: string | null;
}

export function validateClipTrackMatteSpec(
  timeline: TimelineSnapshotDto_Serialize | null | undefined,
  ownerClipId: string,
  spec: ClipTrackMatteSpec,
  existingMattes: Record<string, ClipTrackMatteSpec>,
): TrackMatteValidationResult {
  const matteId = spec.matteClipId.trim();
  if (!matteId) {
    return { ok: false, error: "トラックマットの型にする素材を選択してください。" };
  }
  if (matteId === ownerClipId) {
    return { ok: false, error: "クリップ自身を自分のトラックマット源に指定することはできません。" };
  }
  if (
    !Number.isFinite(spec.featherPx) ||
    spec.featherPx < 0 ||
    spec.featherPx > MAX_TRACK_MATTE_FEATHER_PX
  ) {
    return {
      ok: false,
      error: `縁のぼかし幅は 0.0〜${MAX_TRACK_MATTE_FEATHER_PX}px の範囲で指定してください。`,
    };
  }

  if (timeline) {
    const findKind = (cid: string): string | null => {
      for (const track of timeline.tracks) {
        if (track.clips.some((c) => c.id === cid)) return track.kind;
      }
      return null;
    };
    const ownerKind = findKind(ownerClipId);
    if (ownerKind && ownerKind !== "video") {
      return {
        ok: false,
        error: "トラックマットは映像・画像トラックのクリップにのみ設定できます。",
      };
    }
    const matteKind = findKind(matteId);
    if (!matteKind) {
      return { ok: false, error: "選択したマット源素材がタイムラインに見つかりません。" };
    }
    if (matteKind !== "video") {
      return {
        ok: false,
        error: "音声トラックのクリップはトラックマット源に指定できません。",
      };
    }
  }

  // 循環参照（A -> B -> A）を防止
  const visited = new Set<string>([ownerClipId]);
  let cursor = matteId;
  while (cursor) {
    if (visited.has(cursor)) {
      return { ok: false, error: "トラックマットの参照が循環しているため設定できません。" };
    }
    visited.add(cursor);
    const next = existingMattes[cursor];
    if (next && isTrackMatteActive(next)) {
      cursor = next.matteClipId.trim();
    } else {
      break;
    }
  }

  return { ok: true, error: null };
}
