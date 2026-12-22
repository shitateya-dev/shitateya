import type { MediaAssetKind, MediaPoolItem } from "../../app/studioTypes";

export type SmartBinId = "all" | "video" | "photo" | "audio" | "model3d" | "unused" | "missing";

export type AssetColorLabel =
  "none" | "red" | "orange" | "yellow" | "green" | "cyan" | "blue" | "purple";

export type AssetSortKey = "name" | "duration" | "resolution" | "kind" | "usage";

export type AssetSortDirection = "asc" | "desc";

export interface MediaAssetMetadata {
  readonly colorLabel: AssetColorLabel;
  readonly tags: readonly string[];
  readonly note: string;
}

export interface MediaPoolQuery {
  readonly smartBin: SmartBinId;
  readonly keyword: string;
  readonly colorLabel: AssetColorLabel | "all";
  readonly sortBy: AssetSortKey;
  readonly sortDirection: AssetSortDirection;
}

export interface TimelineClipRefLike {
  readonly id?: string;
  readonly name?: string | null;
  readonly sourcePath?: string | null;
  readonly assetId?: string | null;
}

export interface TimelineTrackRefLike {
  readonly clips: readonly TimelineClipRefLike[];
}

export interface SmartBinDefinition {
  readonly id: SmartBinId;
  readonly label: string;
  readonly title: string;
}

export interface AssetColorLabelDefinition {
  readonly id: AssetColorLabel;
  readonly label: string;
  readonly hex: string;
}

export const DEFAULT_MEDIA_ASSET_METADATA: MediaAssetMetadata = Object.freeze({
  colorLabel: "none",
  tags: Object.freeze([]),
  note: "",
});

export const DEFAULT_MEDIA_POOL_QUERY: MediaPoolQuery = Object.freeze({
  smartBin: "all",
  keyword: "",
  colorLabel: "all",
  sortBy: "name",
  sortDirection: "asc",
});

export const SMART_BIN_DEFINITIONS: readonly SmartBinDefinition[] = [
  { id: "all", label: "すべて", title: "すべての素材" },
  { id: "video", label: "動画", title: "動画素材のみ表示" },
  { id: "photo", label: "写真", title: "写真・画像・PSD 合成素材を表示" },
  { id: "audio", label: "音声", title: "BGM・効果音・ボイス素材を表示" },
  { id: "model3d", label: "3D", title: "3D モデル素材 (.glb / .gltf / .obj / .stl 等) を表示" },
  { id: "unused", label: "未使用", title: "現在のタイムラインで未使用の素材を表示" },
  { id: "missing", label: "リンク切れ", title: "リンク切れ・参照不可の素材を表示" },
];

export const ASSET_COLOR_LABELS: readonly AssetColorLabelDefinition[] = [
  { id: "none", label: "なし", hex: "transparent" },
  { id: "red", label: "レッド", hex: "#ef4444" },
  { id: "orange", label: "オレンジ", hex: "#f97316" },
  { id: "yellow", label: "イエロー", hex: "#eab308" },
  { id: "green", label: "グリーン", hex: "#22c55e" },
  { id: "cyan", label: "シアン", hex: "#06b6d4" },
  { id: "blue", label: "ブルー", hex: "#3b82f6" },
  { id: "purple", label: "パープル", hex: "#a855f7" },
];

export const VALID_ASSET_COLOR_LABELS: ReadonlySet<AssetColorLabel> = new Set(
  ASSET_COLOR_LABELS.map((entry) => entry.id),
);

const COLOR_LABEL_MAP: Record<AssetColorLabel, AssetColorLabelDefinition> =
  ASSET_COLOR_LABELS.reduce(
    (acc, entry) => {
      acc[entry.id] = entry;
      return acc;
    },
    {} as Record<AssetColorLabel, AssetColorLabelDefinition>,
  );

const MODEL_3D_EXTENSION_RE = /\.(?:glb|gltf|obj|fbx|stl|usdz|dae|ply|3ds)(?:$|[?#])/i;
const RESOLUTION_STRING_RE = /(\d+)\s*[x×X]\s*(\d+)/;

const MEDIA_KIND_SORT_ORDER: Record<MediaAssetKind, number> = {
  video: 0,
  photo: 1,
  composite: 2,
  audio: 3,
  model3d: 4,
  transition: 5,
};

export function getAssetColorLabelDefinition(label: AssetColorLabel): AssetColorLabelDefinition {
  return COLOR_LABEL_MAP[label] ?? COLOR_LABEL_MAP.none;
}

export function normalizeMediaPath(rawPath: string | null | undefined): string {
  if (!rawPath) return "";
  return rawPath
    .trim()
    .replace(/^file:\/\//i, "")
    .replace(/\\/g, "/");
}

export function isModel3DAsset(
  asset: Pick<MediaPoolItem, "kind" | "sourcePath" | "name">,
): boolean {
  if (asset.kind === "model3d") return true;
  return MODEL_3D_EXTENSION_RE.test(asset.sourcePath) || MODEL_3D_EXTENSION_RE.test(asset.name);
}

export function toMissingAssetIdSet(
  missingAssetIds?: ReadonlySet<string> | readonly string[] | null,
): ReadonlySet<string> {
  if (!missingAssetIds) return new Set<string>();
  if (missingAssetIds instanceof Set) return missingAssetIds;
  return new Set(missingAssetIds);
}

export function isMissingMediaAsset(
  asset: Pick<MediaPoolItem, "id" | "kind" | "sourcePath" | "isMissing">,
  missingAssetIds?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  if (asset.isMissing === true) return true;
  if (asset.kind !== "transition" && asset.sourcePath.trim() === "") return true;
  const missingSet = toMissingAssetIdSet(missingAssetIds);
  if (missingSet.size === 0) return false;
  if (missingSet.has(asset.id)) return true;
  const normalized = normalizeMediaPath(asset.sourcePath);
  return normalized.length > 0 && (missingSet.has(asset.sourcePath) || missingSet.has(normalized));
}

export function parseAssetResolutionPixels(
  asset: Pick<MediaPoolItem, "width" | "height" | "resolution">,
): number {
  if (
    typeof asset.width === "number" &&
    typeof asset.height === "number" &&
    Number.isFinite(asset.width) &&
    Number.isFinite(asset.height) &&
    asset.width > 0 &&
    asset.height > 0
  ) {
    return Math.round(asset.width * asset.height);
  }
  if (asset.resolution) {
    const match = RESOLUTION_STRING_RE.exec(asset.resolution);
    if (match) {
      const width = Number.parseInt(match[1], 10);
      const height = Number.parseInt(match[2], 10);
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        return width * height;
      }
    }
  }
  return 0;
}

export function computeAssetUsageCounts(
  assets: readonly Pick<MediaPoolItem, "id" | "sourcePath">[],
  timelineTracks: readonly TimelineTrackRefLike[] | null | undefined,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const assetIdsByPath = new Map<string, string[]>();

  for (const asset of assets) {
    counts[asset.id] = 0;
    const normalizedPath = normalizeMediaPath(asset.sourcePath);
    if (normalizedPath) {
      const existing = assetIdsByPath.get(normalizedPath);
      if (existing) {
        existing.push(asset.id);
      } else {
        assetIdsByPath.set(normalizedPath, [asset.id]);
      }
    }
  }

  if (!timelineTracks || timelineTracks.length === 0) {
    return counts;
  }

  for (const track of timelineTracks) {
    for (const clip of track.clips) {
      if (clip.assetId && Object.hasOwn(counts, clip.assetId)) {
        counts[clip.assetId] += 1;
        continue;
      }
      const clipPath = normalizeMediaPath(clip.sourcePath);
      if (!clipPath) continue;
      const matchedIds = assetIdsByPath.get(clipPath);
      if (!matchedIds) continue;
      for (const assetId of matchedIds) {
        counts[assetId] += 1;
      }
    }
  }

  return counts;
}

export function matchesSmartBin(
  asset: MediaPoolItem,
  smartBin: SmartBinId,
  usageCounts: Readonly<Record<string, number>>,
  missingAssetIds?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  switch (smartBin) {
    case "all":
      return true;
    case "model3d":
      return isModel3DAsset(asset);
    case "video":
      return !isModel3DAsset(asset) && asset.kind === "video";
    case "photo":
      return !isModel3DAsset(asset) && (asset.kind === "photo" || asset.kind === "composite");
    case "audio":
      return !isModel3DAsset(asset) && asset.kind === "audio";
    case "unused":
      return (usageCounts[asset.id] ?? 0) === 0;
    case "missing":
      return isMissingMediaAsset(asset, missingAssetIds);
  }
}

export function computeSmartBinCounts(
  assets: readonly MediaPoolItem[],
  usageCounts: Readonly<Record<string, number>>,
  missingAssetIds?: ReadonlySet<string> | readonly string[] | null,
): Record<SmartBinId, number> {
  const missingSet = toMissingAssetIdSet(missingAssetIds);
  const counts: Record<SmartBinId, number> = {
    all: assets.length,
    video: 0,
    photo: 0,
    audio: 0,
    model3d: 0,
    unused: 0,
    missing: 0,
  };

  for (const asset of assets) {
    if (isModel3DAsset(asset)) {
      counts.model3d += 1;
    } else if (asset.kind === "video") {
      counts.video += 1;
    } else if (asset.kind === "photo" || asset.kind === "composite") {
      counts.photo += 1;
    } else if (asset.kind === "audio") {
      counts.audio += 1;
    }

    if ((usageCounts[asset.id] ?? 0) === 0) {
      counts.unused += 1;
    }

    if (isMissingMediaAsset(asset, missingSet)) {
      counts.missing += 1;
    }
  }

  return counts;
}

function resolveEffectiveKindRank(asset: MediaPoolItem): number {
  if (isModel3DAsset(asset)) return MEDIA_KIND_SORT_ORDER.model3d;
  return MEDIA_KIND_SORT_ORDER[asset.kind] ?? 99;
}

export function sortMediaAssetsDeterministic(
  assets: readonly MediaPoolItem[],
  sortBy: AssetSortKey,
  direction: AssetSortDirection = "asc",
  usageCounts: Readonly<Record<string, number>> = {},
): MediaPoolItem[] {
  const factor = direction === "desc" ? -1 : 1;
  return assets.slice().sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case "duration":
        cmp = (a.durationMs ?? 0) - (b.durationMs ?? 0);
        break;
      case "resolution":
        cmp = parseAssetResolutionPixels(a) - parseAssetResolutionPixels(b);
        break;
      case "kind":
        cmp = resolveEffectiveKindRank(a) - resolveEffectiveKindRank(b);
        break;
      case "usage":
        cmp = (usageCounts[a.id] ?? 0) - (usageCounts[b.id] ?? 0);
        break;
      case "name":
        cmp = a.name.localeCompare(b.name, "ja", { numeric: true, sensitivity: "base" });
        break;
    }
    if (cmp === 0) {
      cmp = a.name.localeCompare(b.name, "ja", { numeric: true, sensitivity: "base" });
    }
    if (cmp === 0) {
      cmp = a.id.localeCompare(b.id);
    }
    return cmp * factor;
  });
}

export function filterAndSortMediaAssets(
  assets: readonly MediaPoolItem[],
  query: Partial<MediaPoolQuery>,
  metadataMap: Readonly<Record<string, MediaAssetMetadata>> = {},
  usageCounts: Readonly<Record<string, number>> = {},
  missingAssetIds?: ReadonlySet<string> | readonly string[] | null,
): MediaPoolItem[] {
  const effective: MediaPoolQuery = {
    smartBin: query.smartBin ?? DEFAULT_MEDIA_POOL_QUERY.smartBin,
    keyword: query.keyword ?? DEFAULT_MEDIA_POOL_QUERY.keyword,
    colorLabel: query.colorLabel ?? DEFAULT_MEDIA_POOL_QUERY.colorLabel,
    sortBy: query.sortBy ?? DEFAULT_MEDIA_POOL_QUERY.sortBy,
    sortDirection: query.sortDirection ?? DEFAULT_MEDIA_POOL_QUERY.sortDirection,
  };

  const missingSet = toMissingAssetIdSet(missingAssetIds);
  const tokens = effective.keyword
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const matched = assets.filter((asset) => {
    if (!matchesSmartBin(asset, effective.smartBin, usageCounts, missingSet)) {
      return false;
    }

    const meta = metadataMap[asset.id] ?? DEFAULT_MEDIA_ASSET_METADATA;
    if (effective.colorLabel !== "all" && meta.colorLabel !== effective.colorLabel) {
      return false;
    }

    if (tokens.length > 0) {
      const colorDef = getAssetColorLabelDefinition(meta.colorLabel);
      const haystack = [
        asset.name,
        asset.sourcePath,
        asset.resolution ?? "",
        meta.tags.join(" "),
        meta.note,
        meta.colorLabel !== "none" ? `${meta.colorLabel} ${colorDef.label}` : "",
      ]
        .join(" ")
        .toLowerCase();

      for (const token of tokens) {
        if (!haystack.includes(token)) {
          return false;
        }
      }
    }

    return true;
  });

  return sortMediaAssetsDeterministic(
    matched,
    effective.sortBy,
    effective.sortDirection,
    usageCounts,
  );
}
