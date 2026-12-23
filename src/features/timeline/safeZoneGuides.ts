/**
 * モニター＆写真ビューア向け構図ガイド・放送安全域・SNS UI 被り禁止領域の純粋ジオメトリ計算エンジン。
 *
 * 映像・写真データ自体は一切改変せず、任意の画面解像度 `(width, height)` に対する
 * ガイド線・安全枠・UI 危険ゾーン矩形と、字幕／テロップ等の被り判定を提供する。
 */

export interface GuideRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GuideLine {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly kind: "primary" | "secondary" | "diagonal" | "crosshair";
  readonly label?: string;
}

export interface GuidePoint {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export type CompositionGuideId = "rule_of_thirds" | "golden_ratio" | "center_crosshair";

export type BroadcastSafeGuideId = "broadcast_safe";

export type SnsSafeZonePresetId =
  | "tiktok_9_16"
  | "reels_9_16"
  | "shorts_9_16"
  | "youtube_16_9"
  | "instagram_4_5"
  | "x_twitter_16_9";

export type AspectMaskId = "none" | "scope_2_39" | "flat_1_85" | "square_1_1" | "portrait_4_5";

export interface AspectMaskOption {
  readonly id: AspectMaskId;
  readonly label: string;
  readonly shortLabel: string;
  readonly ratio: number | null;
}

export interface AspectMaskGeometry {
  readonly maskId: AspectMaskId;
  readonly targetRatio: number | null;
  readonly activeArea: GuideRect;
  readonly bars: readonly GuideRect[];
}

export const MIN_ASPECT_MASK_OPACITY = 0.2;
export const MAX_ASPECT_MASK_OPACITY = 1.0;
export const DEFAULT_ASPECT_MASK_OPACITY = 0.72;

export const ASPECT_MASK_OPTIONS: readonly AspectMaskOption[] = [
  { id: "none", label: "マスクなし", shortLabel: "なし", ratio: null },
  { id: "scope_2_39", label: "2.39:1 シネマスコープ", shortLabel: "2.39:1", ratio: 2.39 },
  { id: "flat_1_85", label: "1.85:1 ビスタ", shortLabel: "1.85:1", ratio: 1.85 },
  { id: "square_1_1", label: "1:1 正方形", shortLabel: "1:1", ratio: 1.0 },
  { id: "portrait_4_5", label: "4:5 縦長", shortLabel: "4:5", ratio: 0.8 },
] as const;

export type SafeZoneGuideModeId = CompositionGuideId | BroadcastSafeGuideId | SnsSafeZonePresetId;

export type GuideCategory = "composition" | "broadcast" | "sns";

export interface SafeZoneGuideOption {
  readonly id: SafeZoneGuideModeId;
  readonly category: GuideCategory;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly preferredOrientation?: "vertical" | "horizontal" | "any";
}

export interface CompositionGuideGeometry {
  readonly id: CompositionGuideId;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly lines: readonly GuideLine[];
  readonly points: readonly GuidePoint[];
}

export interface BroadcastSafeRectSpec {
  readonly id: "action_safe" | "title_safe";
  readonly ratio: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly rect: GuideRect;
}

export interface BroadcastSafeGeometry {
  readonly id: BroadcastSafeGuideId;
  readonly width: number;
  readonly height: number;
  readonly actionSafe: BroadcastSafeRectSpec;
  readonly titleSafe: BroadcastSafeRectSpec;
}

export type DangerZoneRegion = "top" | "right" | "bottom" | "left" | "corner";

export interface SnsDangerZone {
  readonly id: string;
  readonly region: DangerZoneRegion;
  readonly label: string;
  readonly description: string;
  readonly rect: GuideRect;
}

export interface SnsSafeZoneGeometry {
  readonly preset: SnsSafeZonePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly targetAspectLabel: string;
  readonly width: number;
  readonly height: number;
  readonly dangerZones: readonly SnsDangerZone[];
  readonly safeRect: GuideRect;
}

export interface DangerZoneOverlapDetail {
  readonly zoneId: string;
  readonly region: DangerZoneRegion;
  readonly label: string;
  readonly intersectionRect: GuideRect;
  readonly overlapAreaPx: number;
  readonly overlapRatioOfTarget: number;
}

export interface SafeZoneOverlapResult {
  readonly preset: SnsSafeZonePresetId;
  readonly isSafe: boolean;
  readonly withinFrame: boolean;
  readonly insideSafeRect: boolean;
  readonly overlaps: readonly DangerZoneOverlapDetail[];
  readonly totalOverlapRatio: number;
  readonly warningMessages: readonly string[];
  readonly recommendedRect: GuideRect;
}

export interface SafeZoneOverlayConfig {
  readonly visible: boolean;
  readonly activeGuides: readonly SafeZoneGuideModeId[];
  readonly opacity: number;
  readonly showLabels: boolean;
}

export interface SafeZoneOverlayGeometry {
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
  readonly isVertical: boolean;
  readonly compositionGuides: readonly CompositionGuideGeometry[];
  readonly broadcastSafe: BroadcastSafeGeometry | null;
  readonly snsZones: readonly SnsSafeZoneGeometry[];
}

/** 黄金比 φ ≈ 1.618033988749895 */
export const GOLDEN_RATIO_PHI = (1 + Math.sqrt(5)) / 2;

/** 黄金比の短分割点 1 / (1 + φ) ≈ 0.38196601125 */
export const GOLDEN_RATIO_MINOR = 1 / (1 + GOLDEN_RATIO_PHI);

/** 黄金比の長分割点 1 / φ ≈ 0.61803398875 */
export const GOLDEN_RATIO_MAJOR = 1 / GOLDEN_RATIO_PHI;

export const BROADCAST_ACTION_SAFE_RATIO = 0.9;
export const BROADCAST_TITLE_SAFE_RATIO = 0.8;

export const MIN_SAFE_ZONE_OPACITY = 0.1;
export const MAX_SAFE_ZONE_OPACITY = 1.0;
export const DEFAULT_SAFE_ZONE_OPACITY = 0.78;

export const SAFE_ZONE_GUIDE_OPTIONS: readonly SafeZoneGuideOption[] = [
  {
    id: "rule_of_thirds",
    category: "composition",
    label: "三分割線 (3×3)",
    shortLabel: "三分割",
    description: "画面を縦横3分割し、被写体や地平線の配置バランスを確認します。",
    preferredOrientation: "any",
  },
  {
    id: "golden_ratio",
    category: "composition",
    label: "黄金比格子 (φ)",
    shortLabel: "黄金比",
    description: "1:1.618（約38.2% / 61.8%）の黄金分割線で視線誘導を整えます。",
    preferredOrientation: "any",
  },
  {
    id: "center_crosshair",
    category: "composition",
    label: "中央十字・対角線",
    shortLabel: "中央",
    description: "画面中央のクロスヘアと四隅の対角線で水平・対称構図を確認します。",
    preferredOrientation: "any",
  },
  {
    id: "broadcast_safe",
    category: "broadcast",
    label: "放送安全域 (90% / 80%)",
    shortLabel: "安全域",
    description: "アクション安全域（90%）とタイトル安全域（80%）の二重枠を表示します。",
    preferredOrientation: "any",
  },
  {
    id: "tiktok_9_16",
    category: "sns",
    label: "TikTok (9:16)",
    shortLabel: "TikTok",
    description:
      "TikTok 縦型の上部タブ帯・右端アクション群・下部キャプション帯の被り領域を表示します。",
    preferredOrientation: "vertical",
  },
  {
    id: "reels_9_16",
    category: "sns",
    label: "Instagram Reels (9:16)",
    shortLabel: "Reels",
    description:
      "Instagram リール縦型の上部ヘッダー・右端操作ボタン・下部説明文帯の被り領域を表示します。",
    preferredOrientation: "vertical",
  },
  {
    id: "shorts_9_16",
    category: "sns",
    label: "YouTube Shorts (9:16)",
    shortLabel: "Shorts",
    description:
      "YouTube ショート縦型の上部バー・右端評価ボタン群・下部チャンネル帯の被り領域を表示します。",
    preferredOrientation: "vertical",
  },
  {
    id: "youtube_16_9",
    category: "sns",
    label: "YouTube (16:9)",
    shortLabel: "YouTube",
    description: "YouTube 横型動画の上部タイトル帯・下部シークバー・右下透かし領域を表示します。",
    preferredOrientation: "horizontal",
  },
  {
    id: "instagram_4_5",
    category: "sns",
    label: "Instagram フィード (4:5)",
    shortLabel: "IG 4:5",
    description:
      "Instagram 4:5 縦長フィードの上部アカウント帯と下部アクション・キャプション帯を表示します。",
    preferredOrientation: "vertical",
  },
  {
    id: "x_twitter_16_9",
    category: "sns",
    label: "X（旧 Twitter）(16:9)",
    shortLabel: "X 16:9",
    description:
      "X 横型タイムライン再生時の下部コントロール帯・右下ミュート/全画面ボタンを表示します。",
    preferredOrientation: "horizontal",
  },
] as const;

export const SNS_SAFE_ZONE_PRESET_IDS: readonly SnsSafeZonePresetId[] = [
  "tiktok_9_16",
  "reels_9_16",
  "shorts_9_16",
  "youtube_16_9",
  "instagram_4_5",
  "x_twitter_16_9",
] as const;

export const COMPOSITION_GUIDE_IDS: readonly CompositionGuideId[] = [
  "rule_of_thirds",
  "golden_ratio",
  "center_crosshair",
] as const;

interface NormalizedDangerZoneSpec {
  readonly id: string;
  readonly region: DangerZoneRegion;
  readonly label: string;
  readonly description: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface NormalizedSnsPresetSpec {
  readonly preset: SnsSafeZonePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly targetAspectLabel: string;
  readonly safeRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** 各危険ゾーンは互いに重ならない矩形として定義し、面積合算と視覚表示の一貫性を保つ。 */
  readonly dangerZones: readonly NormalizedDangerZoneSpec[];
}

const SNS_PRESET_SPECS: Readonly<Record<SnsSafeZonePresetId, NormalizedSnsPresetSpec>> = {
  tiktok_9_16: {
    preset: "tiktok_9_16",
    label: "TikTok UI 安全域",
    shortLabel: "TikTok",
    targetAspectLabel: "9:16",
    safeRect: { x: 0.055, y: 0.115, width: 0.785, height: 0.655 },
    dangerZones: [
      {
        id: "tiktok_top_tabs",
        region: "top",
        label: "上部ステータス・タブ帯",
        description: "ステータスバー・フォロー中／おすすめタブ・検索アイコン",
        x: 0,
        y: 0,
        width: 1,
        height: 0.115,
      },
      {
        id: "tiktok_right_actions",
        region: "right",
        label: "右端アクションボタン群",
        description: "プロフィール・いいね・コメント・保存・シェア・音源ディスク",
        x: 0.84,
        y: 0.42,
        width: 0.16,
        height: 0.35,
      },
      {
        id: "tiktok_bottom_caption",
        region: "bottom",
        label: "下部キャプション・音源帯",
        description: "投稿者名・本文キャプション・楽曲マーキー・ナビゲーションバー",
        x: 0,
        y: 0.77,
        width: 1,
        height: 0.23,
      },
      {
        id: "tiktok_left_edge",
        region: "left",
        label: "左端余白",
        description: "画面端のクロップ・スワイプ誤操作回避余白",
        x: 0,
        y: 0.115,
        width: 0.055,
        height: 0.655,
      },
    ],
  },
  reels_9_16: {
    preset: "reels_9_16",
    label: "Instagram Reels UI 安全域",
    shortLabel: "Reels",
    targetAspectLabel: "9:16",
    safeRect: { x: 0.055, y: 0.13, width: 0.795, height: 0.63 },
    dangerZones: [
      {
        id: "reels_top_header",
        region: "top",
        label: "上部ステータス・ヘッダー帯",
        description: "ステータスバー・リールタイトル・カメラ起動アイコン",
        x: 0,
        y: 0,
        width: 1,
        height: 0.13,
      },
      {
        id: "reels_right_actions",
        region: "right",
        label: "右端アクションボタン群",
        description: "いいね・コメント・送信・メニュー・音源ジャケット",
        x: 0.85,
        y: 0.46,
        width: 0.15,
        height: 0.3,
      },
      {
        id: "reels_bottom_caption",
        region: "bottom",
        label: "下部アカウント・キャプション帯",
        description: "アカウント名・フォローボタン・説明文・音源ピル・下部タブ",
        x: 0,
        y: 0.76,
        width: 1,
        height: 0.24,
      },
      {
        id: "reels_left_edge",
        region: "left",
        label: "左端余白",
        description: "端末ベゼルおよびフィード表示時の左右トリミング余白",
        x: 0,
        y: 0.13,
        width: 0.055,
        height: 0.63,
      },
    ],
  },
  shorts_9_16: {
    preset: "shorts_9_16",
    label: "YouTube Shorts UI 安全域",
    shortLabel: "Shorts",
    targetAspectLabel: "9:16",
    safeRect: { x: 0.055, y: 0.12, width: 0.78, height: 0.66 },
    dangerZones: [
      {
        id: "shorts_top_bar",
        region: "top",
        label: "上部ステータス・検索バー",
        description: "ステータスバー・検索・メニューアイコン",
        x: 0,
        y: 0,
        width: 1,
        height: 0.12,
      },
      {
        id: "shorts_right_actions",
        region: "right",
        label: "右端アクションボタン群",
        description: "高評価・低評価・コメント・共有・リミックス・サウンドアイコン",
        x: 0.835,
        y: 0.4,
        width: 0.165,
        height: 0.38,
      },
      {
        id: "shorts_bottom_caption",
        region: "bottom",
        label: "下部チャンネル・タイトル帯",
        description: "チャンネル名・登録ボタン・動画タイトル・進捗バー・下部ナビ",
        x: 0,
        y: 0.78,
        width: 1,
        height: 0.22,
      },
      {
        id: "shorts_left_edge",
        region: "left",
        label: "左端余白",
        description: "端末端での見切れ防止マージン",
        x: 0,
        y: 0.12,
        width: 0.055,
        height: 0.66,
      },
    ],
  },
  youtube_16_9: {
    preset: "youtube_16_9",
    label: "YouTube プレイヤー UI 安全域",
    shortLabel: "YouTube",
    targetAspectLabel: "16:9",
    safeRect: { x: 0.05, y: 0.1, width: 0.83, height: 0.74 },
    dangerZones: [
      {
        id: "youtube_top_title",
        region: "top",
        label: "上部タイトル・情報カード帯",
        description: "動画タイトル・後で見る・共有・情報カード表示エリア",
        x: 0,
        y: 0,
        width: 1,
        height: 0.1,
      },
      {
        id: "youtube_bottom_controls",
        region: "bottom",
        label: "下部シークバー・操作UI帯",
        description: "プログレスバー・再生／音量／字幕／設定／全画面コントロール",
        x: 0,
        y: 0.84,
        width: 1,
        height: 0.16,
      },
      {
        id: "youtube_bottom_right_badge",
        region: "corner",
        label: "右下チャンネル透かし・再生時間バッジ",
        description: "サムネイル再生時間ラベルおよびブランド透かし表示領域",
        x: 0.88,
        y: 0.72,
        width: 0.12,
        height: 0.12,
      },
      {
        id: "youtube_left_edge",
        region: "left",
        label: "左端余白",
        description: "プレイヤー枠およびオーバースキャン回避余白",
        x: 0,
        y: 0.1,
        width: 0.05,
        height: 0.74,
      },
      {
        id: "youtube_right_edge",
        region: "right",
        label: "右端余白",
        description: "終了画面・カード被り回避余白",
        x: 0.95,
        y: 0.1,
        width: 0.05,
        height: 0.62,
      },
    ],
  },
  instagram_4_5: {
    preset: "instagram_4_5",
    label: "Instagram フィード (4:5)",
    shortLabel: "IG 4:5",
    targetAspectLabel: "4:5",
    safeRect: { x: 0.06, y: 0.09, width: 0.88, height: 0.74 },
    dangerZones: [
      {
        id: "ig45_top_header",
        region: "top",
        label: "上部アカウント帯",
        description: "投稿者アイコン・メニューボタンが重なる領域",
        x: 0,
        y: 0,
        width: 1,
        height: 0.09,
      },
      {
        id: "ig45_bottom_caption",
        region: "bottom",
        label: "下部操作・キャプション帯",
        description: "いいね・コメント・説明文が重なる領域",
        x: 0,
        y: 0.83,
        width: 1,
        height: 0.17,
      },
      {
        id: "ig45_left_margin",
        region: "left",
        label: "左端余白",
        description: "画面端での見切れ回避余白",
        x: 0,
        y: 0.09,
        width: 0.06,
        height: 0.74,
      },
      {
        id: "ig45_right_margin",
        region: "right",
        label: "右端余白",
        description: "タグ表示・音量ボタン被り回避余白",
        x: 0.94,
        y: 0.09,
        width: 0.06,
        height: 0.74,
      },
    ],
  },
  x_twitter_16_9: {
    preset: "x_twitter_16_9",
    label: "X（旧 Twitter）(16:9)",
    shortLabel: "X 16:9",
    targetAspectLabel: "16:9",
    safeRect: { x: 0.05, y: 0.08, width: 0.9, height: 0.74 },
    dangerZones: [
      {
        id: "x_top_margin",
        region: "top",
        label: "上部余白",
        description: "再生時の上部見切れ・ヘッダー余白",
        x: 0,
        y: 0,
        width: 1,
        height: 0.08,
      },
      {
        id: "x_bottom_controls",
        region: "bottom",
        label: "下部再生バー",
        description: "シークバー・再生時間・字幕ボタン帯",
        x: 0,
        y: 0.82,
        width: 1,
        height: 0.18,
      },
      {
        id: "x_bottom_right_corner",
        region: "corner",
        label: "右下ボタン群",
        description: "ミュート・設定・全画面ボタン領域",
        x: 0.82,
        y: 0.7,
        width: 0.18,
        height: 0.12,
      },
      {
        id: "x_left_edge",
        region: "left",
        label: "左端余白",
        description: "カード枠・角丸の見切れ回避余白",
        x: 0,
        y: 0.08,
        width: 0.05,
        height: 0.74,
      },
    ],
  },
};

export function normalizeFrameDimensions(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1920;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1080;
  return { width: safeWidth, height: safeHeight };
}

export function clampSafeZoneOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return DEFAULT_SAFE_ZONE_OPACITY;
  const clamped = Math.min(MAX_SAFE_ZONE_OPACITY, Math.max(MIN_SAFE_ZONE_OPACITY, opacity));
  return Math.round(clamped * 100) / 100;
}

export function clampAspectMaskOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return DEFAULT_ASPECT_MASK_OPACITY;
  const clamped = Math.min(MAX_ASPECT_MASK_OPACITY, Math.max(MIN_ASPECT_MASK_OPACITY, opacity));
  return Math.round(clamped * 100) / 100;
}

export function isAspectMaskId(value: unknown): value is AspectMaskId {
  return (
    value === "none" ||
    value === "scope_2_39" ||
    value === "flat_1_85" ||
    value === "square_1_1" ||
    value === "portrait_4_5"
  );
}

/**
 * 映画・SNS アスペクト比マスク（レターボックス / ピラーボックス）の遮蔽矩形を算出する。
 * フレーム比率と目標比率が一致（差 0.01 以内）または `none` のときは `bars` を空にする。
 */
export function computeAspectMaskRects(
  maskId: AspectMaskId,
  width: number,
  height: number,
): AspectMaskGeometry {
  const { width: w, height: h } = normalizeFrameDimensions(width, height);
  const option = ASPECT_MASK_OPTIONS.find((opt) => opt.id === maskId);
  const targetRatio = option?.ratio ?? null;
  if (!targetRatio || targetRatio <= 0) {
    return {
      maskId: "none",
      targetRatio: null,
      activeArea: { x: 0, y: 0, width: w, height: h },
      bars: [],
    };
  }
  const frameRatio = w / h;
  if (Math.abs(frameRatio - targetRatio) <= 0.01) {
    return {
      maskId,
      targetRatio,
      activeArea: { x: 0, y: 0, width: w, height: h },
      bars: [],
    };
  }
  if (targetRatio > frameRatio) {
    // Letterbox (top & bottom)
    const activeH = w / targetRatio;
    const barH = (h - activeH) / 2;
    return {
      maskId,
      targetRatio,
      activeArea: { x: 0, y: barH, width: w, height: activeH },
      bars: [
        { x: 0, y: 0, width: w, height: barH },
        { x: 0, y: barH + activeH, width: w, height: barH },
      ],
    };
  }
  // Pillarbox (left & right)
  const activeW = h * targetRatio;
  const barW = (w - activeW) / 2;
  return {
    maskId,
    targetRatio,
    activeArea: { x: barW, y: 0, width: activeW, height: h },
    bars: [
      { x: 0, y: 0, width: barW, height: h },
      { x: barW + activeW, y: 0, width: barW, height: h },
    ],
  };
}

export function isSnsSafeZonePresetId(id: SafeZoneGuideModeId): id is SnsSafeZonePresetId {
  return (
    id === "tiktok_9_16" ||
    id === "reels_9_16" ||
    id === "shorts_9_16" ||
    id === "youtube_16_9" ||
    id === "instagram_4_5" ||
    id === "x_twitter_16_9"
  );
}

export function isCompositionGuideId(id: SafeZoneGuideModeId): id is CompositionGuideId {
  return id === "rule_of_thirds" || id === "golden_ratio" || id === "center_crosshair";
}

export function createDefaultSafeZoneConfig(
  initialGuides: readonly SafeZoneGuideModeId[] = [],
): SafeZoneOverlayConfig {
  const deduped = Array.from(new Set(initialGuides));
  return {
    visible: true,
    activeGuides: deduped,
    opacity: DEFAULT_SAFE_ZONE_OPACITY,
    showLabels: true,
  };
}

export function toggleSafeZoneGuide(
  config: SafeZoneOverlayConfig,
  guideId: SafeZoneGuideModeId,
  options?: { readonly exclusiveSns?: boolean },
): SafeZoneOverlayConfig {
  const exclusiveSns = options?.exclusiveSns ?? true;
  const alreadyActive = config.activeGuides.includes(guideId);

  if (alreadyActive) {
    return {
      ...config,
      activeGuides: config.activeGuides.filter((id) => id !== guideId),
    };
  }

  const base =
    exclusiveSns && isSnsSafeZonePresetId(guideId)
      ? config.activeGuides.filter((id) => !isSnsSafeZonePresetId(id))
      : [...config.activeGuides];

  return {
    ...config,
    visible: true,
    activeGuides: [...base, guideId],
  };
}

export function setSafeZoneOpacity(
  config: SafeZoneOverlayConfig,
  opacity: number,
): SafeZoneOverlayConfig {
  return {
    ...config,
    opacity: clampSafeZoneOpacity(opacity),
  };
}

export function recommendSnsPresetForAspect(width: number, height: number): SnsSafeZonePresetId {
  const dims = normalizeFrameDimensions(width, height);
  return dims.height > dims.width ? "tiktok_9_16" : "youtube_16_9";
}

/**
 * 構図ガイド（三分割線 3×3 / 黄金比 φ 格子 / 中央十字＆対角線）の座標を算出する。
 */
export function computeCompositionGuide(
  kind: CompositionGuideId,
  width: number,
  height: number,
): CompositionGuideGeometry {
  const { width: w, height: h } = normalizeFrameDimensions(width, height);

  if (kind === "rule_of_thirds") {
    const x1 = w / 3;
    const x2 = (2 * w) / 3;
    const y1 = h / 3;
    const y2 = (2 * h) / 3;
    return {
      id: kind,
      label: "三分割線 (3×3)",
      width: w,
      height: h,
      lines: [
        { id: "thirds_v1", x1, y1: 0, x2: x1, y2: h, kind: "primary" },
        { id: "thirds_v2", x1: x2, y1: 0, x2, y2: h, kind: "primary" },
        { id: "thirds_h1", x1: 0, y1, x2: w, y2: y1, kind: "primary" },
        { id: "thirds_h2", x1: 0, y1: y2, x2: w, y2, kind: "primary" },
      ],
      points: [
        { id: "thirds_tl", x: x1, y: y1 },
        { id: "thirds_tr", x: x2, y: y1 },
        { id: "thirds_bl", x: x1, y: y2 },
        { id: "thirds_br", x: x2, y: y2 },
      ],
    };
  }

  if (kind === "golden_ratio") {
    const x1 = w * GOLDEN_RATIO_MINOR;
    const x2 = w * GOLDEN_RATIO_MAJOR;
    const y1 = h * GOLDEN_RATIO_MINOR;
    const y2 = h * GOLDEN_RATIO_MAJOR;
    return {
      id: kind,
      label: "黄金比格子 (φ)",
      width: w,
      height: h,
      lines: [
        { id: "golden_v1", x1, y1: 0, x2: x1, y2: h, kind: "primary" },
        { id: "golden_v2", x1: x2, y1: 0, x2, y2: h, kind: "primary" },
        { id: "golden_h1", x1: 0, y1, x2: w, y2: y1, kind: "primary" },
        { id: "golden_h2", x1: 0, y1: y2, x2: w, y2, kind: "primary" },
      ],
      points: [
        { id: "golden_tl", x: x1, y: y1 },
        { id: "golden_tr", x: x2, y: y1 },
        { id: "golden_bl", x: x1, y: y2 },
        { id: "golden_br", x: x2, y: y2 },
      ],
    };
  }

  const cx = w / 2;
  const cy = h / 2;
  return {
    id: kind,
    label: "中央十字・対角線",
    width: w,
    height: h,
    lines: [
      { id: "center_v", x1: cx, y1: 0, x2: cx, y2: h, kind: "crosshair" },
      { id: "center_h", x1: 0, y1: cy, x2: w, y2: cy, kind: "crosshair" },
      { id: "diag_tl_br", x1: 0, y1: 0, x2: w, y2: h, kind: "diagonal" },
      { id: "diag_tr_bl", x1: w, y1: 0, x2: 0, y2: h, kind: "diagonal" },
    ],
    points: [{ id: "center_origin", x: cx, y: cy }],
  };
}

/**
 * 放送安全域（アクション安全域 90% / タイトル安全域 80%）の二重枠矩形を算出する。
 */
export function computeBroadcastSafeZones(width: number, height: number): BroadcastSafeGeometry {
  const { width: w, height: h } = normalizeFrameDimensions(width, height);
  const actionWidth = w * BROADCAST_ACTION_SAFE_RATIO;
  const actionHeight = h * BROADCAST_ACTION_SAFE_RATIO;
  const actionMarginX = (w - actionWidth) / 2;
  const actionMarginY = (h - actionHeight) / 2;

  const titleWidth = w * BROADCAST_TITLE_SAFE_RATIO;
  const titleHeight = h * BROADCAST_TITLE_SAFE_RATIO;
  const titleMarginX = (w - titleWidth) / 2;
  const titleMarginY = (h - titleHeight) / 2;

  return {
    id: "broadcast_safe",
    width: w,
    height: h,
    actionSafe: {
      id: "action_safe",
      ratio: BROADCAST_ACTION_SAFE_RATIO,
      label: "アクション安全域 90%",
      shortLabel: "ACTION 90%",
      rect: {
        x: actionMarginX,
        y: actionMarginY,
        width: actionWidth,
        height: actionHeight,
      },
    },
    titleSafe: {
      id: "title_safe",
      ratio: BROADCAST_TITLE_SAFE_RATIO,
      label: "タイトル安全域 80%",
      shortLabel: "TITLE 80%",
      rect: {
        x: titleMarginX,
        y: titleMarginY,
        width: titleWidth,
        height: titleHeight,
      },
    },
  };
}

/**
 * SNS プラットフォーム別の UI 被り禁止ゾーンと中央安全領域 `safeRect` を画面解像度から算出する。
 */
export function computeSnsSafeZone(
  preset: SnsSafeZonePresetId,
  width: number,
  height: number,
): SnsSafeZoneGeometry {
  const { width: w, height: h } = normalizeFrameDimensions(width, height);
  const spec = SNS_PRESET_SPECS[preset];

  const dangerZones: SnsDangerZone[] = spec.dangerZones.map((zone) => ({
    id: zone.id,
    region: zone.region,
    label: zone.label,
    description: zone.description,
    rect: {
      x: zone.x * w,
      y: zone.y * h,
      width: zone.width * w,
      height: zone.height * h,
    },
  }));

  const safeRect: GuideRect = {
    x: spec.safeRect.x * w,
    y: spec.safeRect.y * h,
    width: spec.safeRect.width * w,
    height: spec.safeRect.height * h,
  };

  return {
    preset: spec.preset,
    label: spec.label,
    shortLabel: spec.shortLabel,
    targetAspectLabel: spec.targetAspectLabel,
    width: w,
    height: h,
    dangerZones,
    safeRect,
  };
}

/**
 * 2 つの矩形の交差矩形を求める。辺が接しているだけで面積が 0 の場合は `null` を返す。
 */
export function computeRectIntersection(a: GuideRect, b: GuideRect): GuideRect | null {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return null;
  }
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const iw = x2 - x1;
  const ih = y2 - y1;
  if (iw <= 1e-6 || ih <= 1e-6) {
    return null;
  }
  return { x: x1, y: y1, width: iw, height: ih };
}

/**
 * 矩形 `inner` が `outer` の内側に完全に収まっているか判定する。
 */
export function isRectContainedIn(inner: GuideRect, outer: GuideRect): boolean {
  const eps = 1e-6;
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.width <= outer.x + outer.width + eps &&
    inner.y + inner.height <= outer.y + outer.height + eps
  );
}

/**
 * 対象矩形（字幕やテロップ等）を `safeRect` 内へ収める補正座標を求める。
 */
export function clampRectToSafeZone(rect: GuideRect, safeRect: GuideRect): GuideRect {
  const width = Math.max(0, Math.min(rect.width, safeRect.width));
  const height = Math.max(0, Math.min(rect.height, safeRect.height));
  const maxX = safeRect.x + safeRect.width - width;
  const maxY = safeRect.y + safeRect.height - height;
  const x = Math.min(Math.max(rect.x, safeRect.x), maxX);
  const y = Math.min(Math.max(rect.y, safeRect.y), maxY);
  return { x, y, width, height };
}

/**
 * 任意の配置矩形（字幕・テキスト・ロゴなど）が指定 SNS プリセットの UI 危険ゾーンと
 * 重なっていないか判定する。
 */
export function checkSafeZoneOverlap(
  rect: GuideRect,
  preset: SnsSafeZonePresetId,
  width: number,
  height: number,
): SafeZoneOverlapResult {
  const zoneGeometry = computeSnsSafeZone(preset, width, height);
  const frameRect: GuideRect = {
    x: 0,
    y: 0,
    width: zoneGeometry.width,
    height: zoneGeometry.height,
  };
  const targetArea = Math.max(0, rect.width) * Math.max(0, rect.height);
  const withinFrame = isRectContainedIn(rect, frameRect);
  const insideSafeRect = isRectContainedIn(rect, zoneGeometry.safeRect);

  const overlaps: DangerZoneOverlapDetail[] = [];
  let totalOverlapArea = 0;

  for (const zone of zoneGeometry.dangerZones) {
    const intersection = computeRectIntersection(rect, zone.rect);
    if (!intersection) continue;
    const area = intersection.width * intersection.height;
    totalOverlapArea += area;
    overlaps.push({
      zoneId: zone.id,
      region: zone.region,
      label: zone.label,
      intersectionRect: intersection,
      overlapAreaPx: area,
      overlapRatioOfTarget: targetArea > 0 ? Math.min(1, area / targetArea) : 0,
    });
  }

  const totalOverlapRatio = targetArea > 0 ? Math.min(1, totalOverlapArea / targetArea) : 0;
  const warningMessages: string[] = [];

  if (!withinFrame) {
    warningMessages.push("配置矩形が画面フレーム外にはみ出しています。");
  }
  for (const overlap of overlaps) {
    const pct = Math.max(1, Math.round(overlap.overlapRatioOfTarget * 100));
    warningMessages.push(
      `${zoneGeometry.shortLabel} の「${overlap.label}」と ${pct}% 重なっています。`,
    );
  }

  const isSafe = withinFrame && overlaps.length === 0;
  const recommendedRect = clampRectToSafeZone(rect, zoneGeometry.safeRect);

  return {
    preset,
    isSafe,
    withinFrame,
    insideSafeRect,
    overlaps,
    totalOverlapRatio,
    warningMessages,
    recommendedRect,
  };
}

/**
 * 有効なガイド一覧から、オーバーレイ描画に必要な全ジオメトリを一括算出する。
 */
export function computeSafeZoneOverlayGeometry(
  width: number,
  height: number,
  activeGuides: readonly SafeZoneGuideModeId[],
): SafeZoneOverlayGeometry {
  const dims = normalizeFrameDimensions(width, height);
  const uniqueGuides = Array.from(new Set(activeGuides));

  const compositionGuides: CompositionGuideGeometry[] = [];
  let broadcastSafe: BroadcastSafeGeometry | null = null;
  const snsZones: SnsSafeZoneGeometry[] = [];

  for (const guideId of uniqueGuides) {
    if (isCompositionGuideId(guideId)) {
      compositionGuides.push(computeCompositionGuide(guideId, dims.width, dims.height));
    } else if (guideId === "broadcast_safe") {
      broadcastSafe = computeBroadcastSafeZones(dims.width, dims.height);
    } else if (isSnsSafeZonePresetId(guideId)) {
      snsZones.push(computeSnsSafeZone(guideId, dims.width, dims.height));
    }
  }

  return {
    width: dims.width,
    height: dims.height,
    aspectRatio: dims.width / dims.height,
    isVertical: dims.height > dims.width,
    compositionGuides,
    broadcastSafe,
    snsZones,
  };
}
