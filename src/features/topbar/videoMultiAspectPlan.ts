import type {
  VideoAspectReframeModeDto,
  VideoVariantTargetSpecDto,
} from "../../generated/bindings";

export type VideoMultiAspectPresetId =
  "youtube_16_9" | "shorts_9_16" | "sns_square_1_1" | "instagram_feed_4_5";

export interface VideoMultiAspectPreset {
  readonly id: VideoMultiAspectPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly aspectLabel: string;
  readonly width: number;
  readonly height: number;
  readonly outputSuffix: string;
  readonly defaultSelected: boolean;
}

export const VIDEO_MULTI_ASPECT_PRESETS: readonly VideoMultiAspectPreset[] = [
  {
    id: "youtube_16_9",
    label: "YouTube 横長 (1920×1080 · 16:9)",
    shortLabel: "YouTube 横長",
    aspectLabel: "16:9",
    width: 1920,
    height: 1080,
    outputSuffix: "16x9",
    defaultSelected: true,
  },
  {
    id: "shorts_9_16",
    label: "ショート / リール / TikTok (1080×1920 · 9:16)",
    shortLabel: "ショート / リール / TikTok",
    aspectLabel: "9:16",
    width: 1080,
    height: 1920,
    outputSuffix: "9x16",
    defaultSelected: true,
  },
  {
    id: "sns_square_1_1",
    label: "SNS 正方形 (1080×1080 · 1:1)",
    shortLabel: "SNS 正方形",
    aspectLabel: "1:1",
    width: 1080,
    height: 1080,
    outputSuffix: "1x1",
    defaultSelected: true,
  },
  {
    id: "instagram_feed_4_5",
    label: "Instagram フィード (1080×1350 · 4:5)",
    shortLabel: "Instagram フィード",
    aspectLabel: "4:5",
    width: 1080,
    height: 1350,
    outputSuffix: "4x5",
    defaultSelected: false,
  },
] as const;

export interface VideoReframeModeOption {
  readonly id: VideoAspectReframeModeDto;
  readonly label: string;
  readonly description: string;
}

export const VIDEO_REFRAME_MODE_OPTIONS: readonly VideoReframeModeOption[] = [
  {
    id: "blur_fill",
    label: "ぼかし背景フィット（推奨）",
    description: "本編を切り抜かず上下・左右に自然なぼかし背景を自動補完します",
  },
  {
    id: "cover_crop",
    label: "自動クロップ（余白なし）",
    description: "画面いっぱいに自動で拡大トリミングし、黒帯ゼロで仕上げます",
  },
  {
    id: "contain_letterbox",
    label: "余白フィット（黒帯）",
    description: "元の画角をそのまま全体表示し、余白を背景色で保ちます",
  },
] as const;

export const DEFAULT_MULTI_ASPECT_PRESET_IDS: readonly VideoMultiAspectPresetId[] =
  VIDEO_MULTI_ASPECT_PRESETS.filter((preset) => preset.defaultSelected).map((preset) => preset.id);

export function sanitizeVariantFilenameStem(raw: string): string {
  const withoutExt = raw.trim().replace(/\.(mp4|webm|mov)$/iu, "");
  const cleaned = withoutExt.replace(/[/\\:*?"<>|]/g, "_").replace(/^[\s._]+|[\s._]+$/g, "");
  return cleaned || "shitateya_export";
}

export function buildVariantPreviewFilename(baseName: string, outputSuffix: string): string {
  const safeBase = sanitizeVariantFilenameStem(baseName);
  const safeSuffix = outputSuffix
    .trim()
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/^[\s._]+|[\s._]+$/g, "");
  return safeSuffix ? `${safeBase}_${safeSuffix}.mp4` : `${safeBase}.mp4`;
}

export function buildMultiAspectVariantTargets(
  selectedPresetIds: readonly VideoMultiAspectPresetId[],
  reframeMode: VideoAspectReframeModeDto,
  subtitleSafeReflow: boolean,
): VideoVariantTargetSpecDto[] {
  const selectedSet = new Set(selectedPresetIds);
  return VIDEO_MULTI_ASPECT_PRESETS.filter((preset) => selectedSet.has(preset.id)).map(
    (preset) => ({
      id: preset.id,
      label: preset.label,
      width: preset.width,
      height: preset.height,
      reframeMode,
      outputSuffix: preset.outputSuffix,
      subtitleSafeReflow,
    }),
  );
}

export function formatVariantFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}
