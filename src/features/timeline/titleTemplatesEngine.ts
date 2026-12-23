import type {
  SubtitleAnimationDto,
  SubtitleCueDto,
  SubtitlePositionDto,
  TextLayerSpecDto_Deserialize,
} from "../../generated/bindings";

export type TitleTemplateCategory =
  "lower_third" | "title_card" | "callout" | "social_cta" | "kinetic_lyric";

export type TitleAnimationPreset =
  "slide_up" | "fade_scale" | "typewriter" | "pop_bounce" | "wipe_bar" | "none";

export type TitleAlignment = "left" | "center" | "right";

export type TitleVisualVariant =
  | "broadcast_bar"
  | "editorial_line"
  | "cinema_card"
  | "shorts_hook"
  | "pointer_box"
  | "step_badge"
  | "subscribe_pill"
  | "social_card"
  | "lyric_punch"
  | "karaoke_bar";

export interface TitleTemplateDefaults {
  readonly primaryText: string;
  readonly secondaryText: string;
  readonly accentColor: string;
  readonly textColor: string;
  readonly backgroundColor: string;
  readonly backgroundOpacity: number;
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly durationMs: number;
  readonly positionX: number;
  readonly positionY: number;
  readonly alignment: TitleAlignment;
  readonly animationIn: TitleAnimationPreset;
  readonly animationOut: TitleAnimationPreset;
  readonly safeAreaPaddingPct: number;
}

export interface TitleTemplateDefinition {
  readonly id: string;
  readonly name: string;
  readonly category: TitleTemplateCategory;
  readonly description: string;
  readonly visualVariant?: TitleVisualVariant;
  readonly tags?: readonly string[];
  readonly isCustom?: boolean;
  readonly defaults: TitleTemplateDefaults;
}

export type TitleTemplateOverrides = Partial<TitleTemplateDefaults> & {
  readonly typewriterRevealMs?: number | null;
};

export interface TitleAnimationCompatibility {
  readonly canInsert: boolean;
  readonly reproducible: boolean;
  readonly level: "ok" | "warning" | "error";
  readonly mappedSubtitleAnimation: SubtitleAnimationDto;
  readonly message: string | null;
}

export interface TitleTemplateCategoryMeta {
  readonly id: TitleTemplateCategory;
  readonly label: string;
  readonly shortLabel: string;
}

export interface TitleAnimationPresetMeta {
  readonly id: TitleAnimationPreset;
  readonly label: string;
}

export interface TitleTemplateFilter {
  readonly category?: TitleTemplateCategory | "all";
  readonly query?: string;
  readonly favoriteOnly?: boolean;
  readonly favoriteIds?: ReadonlySet<string> | readonly string[];
}

export interface TitleKeyframePoint {
  readonly offsetMs: number;
  readonly timeMs: number;
  readonly property: "opacity" | "pan_x" | "pan_y" | "zoom" | "crop_width";
  readonly value: number;
  readonly easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
}

export interface TitleAnimationSpec {
  readonly inPreset: TitleAnimationPreset;
  readonly outPreset: TitleAnimationPreset;
  readonly inDurationMs: number;
  readonly outDurationMs: number;
  readonly keyframes: readonly TitleKeyframePoint[];
}

export interface TitleSafeBoundsPx {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface TitleCanvasCoordinates {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly orientation: "landscape" | "portrait" | "square";
  readonly normalizedX: number;
  readonly normalizedY: number;
  readonly anchorXPx: number;
  readonly anchorYPx: number;
  readonly maxBoxWidthPx: number;
  readonly safeAreaPaddingPct: number;
  readonly safeBoundsPx: TitleSafeBoundsPx;
}

export interface TitleInsertionPayload {
  readonly id: string;
  readonly templateId: string;
  readonly templateName: string;
  readonly category: TitleTemplateCategory;
  readonly visualVariant: TitleVisualVariant;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly primaryText: string;
  readonly secondaryText: string;
  readonly combinedText: string;
  readonly accentColor: string;
  readonly textColor: string;
  readonly backgroundColor: string;
  readonly backgroundOpacity: number;
  readonly resolvedSettings: TitleTemplateDefaults;
  readonly coordinates: TitleCanvasCoordinates;
  readonly animation: TitleAnimationSpec;
  readonly subtitleCue: SubtitleCueDto;
  readonly photoTextLayer: TextLayerSpecDto_Deserialize;
  readonly sanitizedWarnings: readonly string[];
}

export const MIN_TITLE_DURATION_MS = 300;
export const MAX_TITLE_DURATION_MS = 60_000;
export const MIN_TITLE_FONT_SIZE_PX = 14;
export const MAX_TITLE_FONT_SIZE_PX = 180;
export const MIN_SAFE_AREA_PADDING_PCT = 0;
export const MAX_SAFE_AREA_PADDING_PCT = 25;
export const DEFAULT_CANVAS_WIDTH = 1920;
export const DEFAULT_CANVAS_HEIGHT = 1080;
export const DEFAULT_PRIMARY_FALLBACK_TEXT = "タイトル";
export const MAX_PRIMARY_TEXT_LENGTH = 160;
export const MAX_SECONDARY_TEXT_LENGTH = 240;
export const CUSTOM_TITLE_TEMPLATES_STORAGE_KEY = "shitateya:custom-title-templates:v1";
export const FAVORITE_TITLE_TEMPLATES_STORAGE_KEY = "shitateya:favorite-title-templates:v1";
export const TITLE_TEMPLATE_EXPORT_FORMAT = "shitateya-title-templates";
export const TITLE_TEMPLATE_EXPORT_VERSION = 1;

export const TITLE_TEMPLATE_CATEGORIES: readonly TitleTemplateCategoryMeta[] = [
  { id: "lower_third", label: "ローワーサード", shortLabel: "ローワーサード" },
  { id: "title_card", label: "見出しカード", shortLabel: "見出しカード" },
  { id: "callout", label: "コールアウト", shortLabel: "コールアウト" },
  { id: "social_cta", label: "SNS", shortLabel: "SNS" },
  { id: "kinetic_lyric", label: "キネティック", shortLabel: "キネティック" },
];

export const TITLE_ANIMATION_PRESETS: readonly TitleAnimationPresetMeta[] = [
  { id: "slide_up", label: "スライドアップ" },
  { id: "fade_scale", label: "フェード＆スケール" },
  { id: "typewriter", label: "タイプライター" },
  { id: "pop_bounce", label: "ポップバウンス" },
  { id: "wipe_bar", label: "ワイプバー" },
  { id: "none", label: "なし" },
];

export const TITLE_ALIGNMENT_OPTIONS: readonly { id: TitleAlignment; label: string }[] = [
  { id: "left", label: "左揃え" },
  { id: "center", label: "中央" },
  { id: "right", label: "右揃え" },
];

export const TITLE_FONT_FAMILY_OPTIONS: readonly { id: string; label: string }[] = [
  { id: "Noto Sans JP", label: "Noto Sans JP（ゴシック）" },
  { id: "Noto Serif JP", label: "Noto Serif JP（明朝）" },
  { id: "Hiragino Kaku Gothic ProN", label: "ヒラギノ角ゴ" },
  { id: "Yu Gothic", label: "游ゴシック" },
  { id: "Inter", label: "Inter（欧文サンセリフ）" },
  { id: "monospace", label: "等幅 (Monospace)" },
];

const VALID_CATEGORIES = new Set<TitleTemplateCategory>(
  TITLE_TEMPLATE_CATEGORIES.map((item) => item.id),
);
const VALID_ANIMATIONS = new Set<TitleAnimationPreset>(
  TITLE_ANIMATION_PRESETS.map((item) => item.id),
);
const VALID_ALIGNMENTS = new Set<TitleAlignment>(TITLE_ALIGNMENT_OPTIONS.map((item) => item.id));
const VALID_VISUAL_VARIANTS = new Set<TitleVisualVariant>([
  "broadcast_bar",
  "editorial_line",
  "cinema_card",
  "shorts_hook",
  "pointer_box",
  "step_badge",
  "subscribe_pill",
  "social_card",
  "lyric_punch",
  "karaoke_bar",
]);

const DEFAULT_VARIANT_BY_CATEGORY: Record<TitleTemplateCategory, TitleVisualVariant> = {
  lower_third: "broadcast_bar",
  title_card: "cinema_card",
  callout: "pointer_box",
  social_cta: "subscribe_pill",
  kinetic_lyric: "lyric_punch",
};

export const BUILTIN_TITLE_TEMPLATES: readonly TitleTemplateDefinition[] = [
  {
    id: "builtin_lt_news_broadcast",
    name: "ニュース速報ローワーサード",
    category: "lower_third",
    description: "垂直アクセントバーと半透明プレートで話者の氏名・肩書を明瞭に表示します。",
    visualVariant: "broadcast_bar",
    tags: ["news", "broadcast", "lower third", "話者", "肩書", "テロップ", "報道"],
    defaults: {
      primaryText: "佐藤 健太",
      secondaryText: "プロダクトデザイナー / 解説MC",
      accentColor: "#e04f4f",
      textColor: "#f8fafc",
      backgroundColor: "#111622",
      backgroundOpacity: 0.88,
      fontFamily: "Noto Sans JP",
      fontSizePx: 40,
      durationMs: 4500,
      positionX: 0.14,
      positionY: 0.84,
      alignment: "left",
      animationIn: "wipe_bar",
      animationOut: "slide_up",
      safeAreaPaddingPct: 6,
    },
  },
  {
    id: "builtin_lt_editorial_speaker",
    name: "ミニマル登壇者タグ",
    category: "lower_third",
    description: "細い水平ラインと余白を活かしたドキュメンタリー・インタビュー向け肩書タグです。",
    visualVariant: "editorial_line",
    tags: ["editorial", "minimal", "speaker", "interview", "インタビュー", "登壇者"],
    defaults: {
      primaryText: "高橋 美咲",
      secondaryText: "映像ディレクター・カラーリスト",
      accentColor: "#d4a657",
      textColor: "#f3f4f6",
      backgroundColor: "#14161b",
      backgroundOpacity: 0.62,
      fontFamily: "Noto Serif JP",
      fontSizePx: 36,
      durationMs: 4000,
      positionX: 0.12,
      positionY: 0.85,
      alignment: "left",
      animationIn: "fade_scale",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 6,
    },
  },
  {
    id: "builtin_tc_cinema_chapter",
    name: "シネマ章見出しカード",
    category: "title_card",
    description: "章番号と本見出しを画面中央に端正に組むシネマティックなチャプターカードです。",
    visualVariant: "cinema_card",
    tags: ["cinema", "chapter", "title card", "章見出し", "チャプター", "オープニング"],
    defaults: {
      primaryText: "第2章 実践ワークフロー",
      secondaryText: "CHAPTER 02 — COLOR & MOTION",
      accentColor: "#4b8df8",
      textColor: "#ffffff",
      backgroundColor: "#0c0e14",
      backgroundOpacity: 0.74,
      fontFamily: "Noto Serif JP",
      fontSizePx: 64,
      durationMs: 3600,
      positionX: 0.5,
      positionY: 0.5,
      alignment: "center",
      animationIn: "fade_scale",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 8,
    },
  },
  {
    id: "builtin_tc_vertical_shorts_hook",
    name: "ショート動画フックバナー",
    category: "title_card",
    description: "冒頭2秒で視線を掴む縦型リール・YouTube Shorts向け高コントラスト見出し帯です。",
    visualVariant: "shorts_hook",
    tags: ["shorts", "reels", "tiktok", "vertical", "hook", "冒頭フック", "縦動画"],
    defaults: {
      primaryText: "編集スピードが3倍になる設定",
      secondaryText: "今すぐ試せるプロの時短ワザ",
      accentColor: "#f59e0b",
      textColor: "#ffffff",
      backgroundColor: "#18120c",
      backgroundOpacity: 0.9,
      fontFamily: "Noto Sans JP",
      fontSizePx: 54,
      durationMs: 2600,
      positionX: 0.5,
      positionY: 0.24,
      alignment: "center",
      animationIn: "pop_bounce",
      animationOut: "slide_up",
      safeAreaPaddingPct: 10,
    },
  },
  {
    id: "builtin_co_pointer_box",
    name: "ポインター注釈ボックス",
    category: "callout",
    description: "画面内のボタンや製品ディテールを指示線と枠で指し示すテクニカル注釈です。",
    visualVariant: "pointer_box",
    tags: ["pointer", "callout", "annotation", "tutorial", "解説", "吹き出し", "注釈"],
    defaults: {
      primaryText: "カラーホイールを微調整",
      secondaryText: "シャドウの青みを -4% に抑える",
      accentColor: "#38bdf8",
      textColor: "#f1f5f9",
      backgroundColor: "#101824",
      backgroundOpacity: 0.86,
      fontFamily: "Noto Sans JP",
      fontSizePx: 30,
      durationMs: 3500,
      positionX: 0.68,
      positionY: 0.34,
      alignment: "left",
      animationIn: "wipe_bar",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 6,
    },
  },
  {
    id: "builtin_co_step_badge",
    name: "ステップ番号バッジ",
    category: "callout",
    description: "手順解説やレビュー動画の工程番号を左上にすっきり示すバッジ型コールアウトです。",
    visualVariant: "step_badge",
    tags: ["step", "badge", "howto", "number", "手順", "番号", "解説"],
    defaults: {
      primaryText: "STEP 01",
      secondaryText: "素材クリップをタイムラインへ配置",
      accentColor: "#34d399",
      textColor: "#f8fafc",
      backgroundColor: "#0f1c18",
      backgroundOpacity: 0.88,
      fontFamily: "Noto Sans JP",
      fontSizePx: 32,
      durationMs: 3200,
      positionX: 0.16,
      positionY: 0.16,
      alignment: "left",
      animationIn: "pop_bounce",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 6,
    },
  },
  {
    id: "builtin_sc_youtube_subscribe",
    name: "YouTube チャンネル登録ピル",
    category: "social_cta",
    description: "動画中盤やアウトロに自然に差し込めるピル型のチャンネル登録・通知オン導線です。",
    visualVariant: "subscribe_pill",
    tags: ["youtube", "subscribe", "cta", "social", "チャンネル登録", "通知", "高評価"],
    defaults: {
      primaryText: "チャンネル登録よろしくお願いします",
      secondaryText: "ベル通知オンで最新チュートリアルをお届け",
      accentColor: "#ef4444",
      textColor: "#ffffff",
      backgroundColor: "#1a1416",
      backgroundOpacity: 0.92,
      fontFamily: "Noto Sans JP",
      fontSizePx: 30,
      durationMs: 4000,
      positionX: 0.5,
      positionY: 0.86,
      alignment: "center",
      animationIn: "pop_bounce",
      animationOut: "slide_up",
      safeAreaPaddingPct: 6,
    },
  },
  {
    id: "builtin_sc_social_handle",
    name: "SNS ハンドル・フォローカード",
    category: "social_cta",
    description: "X・Instagram・TikTok などのアカウントIDと案内文をスマートに表示するカードです。",
    visualVariant: "social_card",
    tags: ["social", "handle", "follow", "x", "instagram", "tiktok", "アカウント", "フォロー"],
    defaults: {
      primaryText: "@shitateya_studio",
      secondaryText: "制作裏話・配布プリセットを毎日更新中",
      accentColor: "#818cf8",
      textColor: "#f8fafc",
      backgroundColor: "#141626",
      backgroundOpacity: 0.88,
      fontFamily: "Inter",
      fontSizePx: 32,
      durationMs: 3800,
      positionX: 0.8,
      positionY: 0.84,
      alignment: "right",
      animationIn: "slide_up",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 6,
    },
  },
  {
    id: "builtin_kl_center_impact",
    name: "センターインパクト歌詞パンチ",
    category: "kinetic_lyric",
    description: "MVのサビや決めフレーズを大文字の迫力ある中央タイポグラフィで打ち出します。",
    visualVariant: "lyric_punch",
    tags: ["kinetic", "lyric", "mv", "punch", "impact", "歌詞", "強調", "サビ"],
    defaults: {
      primaryText: "今、世界が動き出す",
      secondaryText: "DROP THE BEAT — CHORUS",
      accentColor: "#f43f5e",
      textColor: "#ffffff",
      backgroundColor: "#0a0a0f",
      backgroundOpacity: 0.35,
      fontFamily: "Noto Sans JP",
      fontSizePx: 76,
      durationMs: 2200,
      positionX: 0.5,
      positionY: 0.5,
      alignment: "center",
      animationIn: "pop_bounce",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 8,
    },
  },
  {
    id: "builtin_kl_karaoke_highlight",
    name: "カラオケ・ハイライト字幕",
    category: "kinetic_lyric",
    description: "リズムに合わせて文字が立ち上がるタイプライター演出付きの帯型歌詞テロップです。",
    visualVariant: "karaoke_bar",
    tags: ["karaoke", "lyric", "subtitle", "typewriter", "カラオケ", "歌詞字幕", "リリック"],
    defaults: {
      primaryText: "夜明けの光を追いかけて走る",
      secondaryText: "Chasing the morning light",
      accentColor: "#22d3ee",
      textColor: "#f8fafc",
      backgroundColor: "#0e1520",
      backgroundOpacity: 0.72,
      fontFamily: "Noto Sans JP",
      fontSizePx: 44,
      durationMs: 3400,
      positionX: 0.5,
      positionY: 0.82,
      alignment: "center",
      animationIn: "typewriter",
      animationOut: "fade_scale",
      safeAreaPaddingPct: 7,
    },
  },
];

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += value[i];
    } else if (code === 10 || code === 9) {
      out += " ";
    }
  }
  return out;
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function normalizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const fullMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (fullMatch) {
    return `#${fullMatch[1].toLowerCase()}`;
  }
  return fallback;
}

export function getTitleCategoryLabel(category: TitleTemplateCategory): string {
  return TITLE_TEMPLATE_CATEGORIES.find((item) => item.id === category)?.label ?? category;
}

export function getTitleAnimationLabel(preset: TitleAnimationPreset): string {
  return TITLE_ANIMATION_PRESETS.find((item) => item.id === preset)?.label ?? preset;
}

export function resolveVisualVariant(template: TitleTemplateDefinition): TitleVisualVariant {
  if (template.visualVariant && VALID_VISUAL_VARIANTS.has(template.visualVariant)) {
    return template.visualVariant;
  }
  return DEFAULT_VARIANT_BY_CATEGORY[template.category];
}

export function filterTitleTemplates(
  templates: readonly TitleTemplateDefinition[],
  filter: TitleTemplateFilter,
): TitleTemplateDefinition[] {
  const category = filter.category ?? "all";
  const normalizedQuery = (filter.query ?? "").trim().toLowerCase();
  const favSet = filter.favoriteIds
    ? filter.favoriteIds instanceof Set
      ? filter.favoriteIds
      : new Set(filter.favoriteIds)
    : null;

  const matched = templates.filter((template) => {
    if (filter.favoriteOnly && !favSet?.has(template.id)) {
      return false;
    }
    if (category !== "all" && template.category !== category) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const haystack = [
      template.name,
      template.description,
      getTitleCategoryLabel(template.category),
      template.category,
      template.defaults.primaryText,
      template.defaults.secondaryText,
      ...(template.tags ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  if (!favSet || favSet.size === 0) {
    return matched;
  }
  const favorites: TitleTemplateDefinition[] = [];
  const rest: TitleTemplateDefinition[] = [];
  for (const tpl of matched) {
    if (favSet.has(tpl.id)) favorites.push(tpl);
    else rest.push(tpl);
  }
  return [...favorites, ...rest];
}

function sanitizeTemplateDefaults(
  raw: TitleTemplateOverrides | undefined,
  base: TitleTemplateDefaults,
  warnings: string[],
): TitleTemplateDefaults {
  const merged = { ...base, ...(raw ?? {}) };

  const rawPrimary = typeof merged.primaryText === "string" ? merged.primaryText : "";
  const cleanedPrimary = stripControlChars(rawPrimary).trim().slice(0, MAX_PRIMARY_TEXT_LENGTH);
  const basePrimary = stripControlChars(base.primaryText).trim().slice(0, MAX_PRIMARY_TEXT_LENGTH);
  let primaryText = cleanedPrimary;
  if (!primaryText) {
    primaryText = basePrimary || DEFAULT_PRIMARY_FALLBACK_TEXT;
    warnings.push("主見出しが空だったため既定の文言を補完しました。");
  }

  const rawSecondary = typeof merged.secondaryText === "string" ? merged.secondaryText : "";
  const secondaryText = stripControlChars(rawSecondary).trim().slice(0, MAX_SECONDARY_TEXT_LENGTH);

  const safeAreaPaddingPct = Math.round(
    clampNumber(
      merged.safeAreaPaddingPct,
      MIN_SAFE_AREA_PADDING_PCT,
      MAX_SAFE_AREA_PADDING_PCT,
      base.safeAreaPaddingPct,
    ),
  );
  if (
    !Number.isFinite(merged.safeAreaPaddingPct) ||
    merged.safeAreaPaddingPct < MIN_SAFE_AREA_PADDING_PCT ||
    merged.safeAreaPaddingPct > MAX_SAFE_AREA_PADDING_PCT
  ) {
    warnings.push("セーフエリア余白を 0%〜25% の範囲へ補正しました。");
  }

  const safeMargin = safeAreaPaddingPct / 100;
  const clampedPosX = Number(
    clampNumber(merged.positionX, safeMargin, 1 - safeMargin, base.positionX).toFixed(4),
  );
  const clampedPosY = Number(
    clampNumber(merged.positionY, safeMargin, 1 - safeMargin, base.positionY).toFixed(4),
  );

  const durationMs = Math.round(
    clampNumber(merged.durationMs, MIN_TITLE_DURATION_MS, MAX_TITLE_DURATION_MS, base.durationMs),
  );
  if (
    !Number.isFinite(merged.durationMs) ||
    merged.durationMs < MIN_TITLE_DURATION_MS ||
    merged.durationMs > MAX_TITLE_DURATION_MS
  ) {
    warnings.push("表示時間を 0.3 秒〜60 秒（300ms〜60000ms）の範囲へ補正しました。");
  }

  const fontSizePx = Math.round(
    clampNumber(merged.fontSizePx, MIN_TITLE_FONT_SIZE_PX, MAX_TITLE_FONT_SIZE_PX, base.fontSizePx),
  );
  if (
    !Number.isFinite(merged.fontSizePx) ||
    merged.fontSizePx < MIN_TITLE_FONT_SIZE_PX ||
    merged.fontSizePx > MAX_TITLE_FONT_SIZE_PX
  ) {
    warnings.push("フォントサイズを 14px〜180px の範囲へ補正しました。");
  }

  const backgroundOpacity = Number(
    clampNumber(merged.backgroundOpacity, 0, 1, base.backgroundOpacity).toFixed(2),
  );
  if (
    !Number.isFinite(merged.backgroundOpacity) ||
    merged.backgroundOpacity < 0 ||
    merged.backgroundOpacity > 1
  ) {
    warnings.push("背景不透明度を 0.00〜1.00 の範囲へ補正しました。");
  }

  const accentColor = normalizeHexColor(
    merged.accentColor,
    normalizeHexColor(base.accentColor, "#4b8df8"),
  );
  const textColor = normalizeHexColor(
    merged.textColor,
    normalizeHexColor(base.textColor, "#ffffff"),
  );
  const backgroundColor = normalizeHexColor(
    merged.backgroundColor,
    normalizeHexColor(base.backgroundColor, "#14161c"),
  );

  const fontFamily =
    typeof merged.fontFamily === "string" && merged.fontFamily.trim().length > 0
      ? stripControlChars(merged.fontFamily).trim().slice(0, 80)
      : base.fontFamily || "Noto Sans JP";

  const alignment: TitleAlignment = VALID_ALIGNMENTS.has(merged.alignment)
    ? merged.alignment
    : base.alignment;
  const animationIn: TitleAnimationPreset = VALID_ANIMATIONS.has(merged.animationIn)
    ? merged.animationIn
    : base.animationIn;
  const animationOut: TitleAnimationPreset = VALID_ANIMATIONS.has(merged.animationOut)
    ? merged.animationOut
    : base.animationOut;

  return {
    primaryText,
    secondaryText,
    accentColor,
    textColor,
    backgroundColor,
    backgroundOpacity,
    fontFamily,
    fontSizePx,
    durationMs,
    positionX: clampedPosX,
    positionY: clampedPosY,
    alignment,
    animationIn,
    animationOut,
    safeAreaPaddingPct,
  };
}

function mapAnimationToSubtitleDto(preset: TitleAnimationPreset): SubtitleAnimationDto {
  switch (preset) {
    case "slide_up":
    case "wipe_bar":
      return "slide_up";
    case "pop_bounce":
      return "pop";
    case "fade_scale":
      return "fade";
    case "typewriter":
      return "typewriter";
    case "none":
      return "none";
  }
}

/**
 * Evaluates BEFORE inserting a title template whether the selected animation & typewriter timing
 * can be faithfully reproduced in timeline preview and final MP4 export.
 */
export function evaluateTitleAnimationCompatibility(params: {
  readonly animationIn: TitleAnimationPreset;
  readonly animationOut: TitleAnimationPreset;
  readonly durationMs: number;
  readonly typewriterRevealMs?: number | null;
}): TitleAnimationCompatibility {
  const mapped = mapAnimationToSubtitleDto(params.animationIn);
  const safeDurationMs = Math.max(1, Math.round(params.durationMs));

  if (params.animationIn === "typewriter") {
    if (params.typewriterRevealMs !== undefined && params.typewriterRevealMs !== null) {
      if (!Number.isFinite(params.typewriterRevealMs) || params.typewriterRevealMs <= 0) {
        return {
          canInsert: false,
          reproducible: false,
          level: "error",
          mappedSubtitleAnimation: mapped,
          message: "文字送り完了時間は 1ms 以上を指定してください（適用前に修正が必要です）",
        };
      }
      if (Math.round(params.typewriterRevealMs) > safeDurationMs) {
        return {
          canInsert: false,
          reproducible: false,
          level: "error",
          mappedSubtitleAnimation: mapped,
          message: `文字送り完了時間（${Math.round(params.typewriterRevealMs)}ms）が表示時間（${safeDurationMs}ms）を超えているため適用できません`,
        };
      }
    }
    if (params.animationOut !== "none") {
      return {
        canInsert: true,
        reproducible: true,
        level: "warning",
        mappedSubtitleAnimation: mapped,
        message:
          "タイプライターは 1 文字ずつ納品映像まで一致します（終了アニメーションは字幕書き出しでは省略され全文字を保持します）",
      };
    }
    return {
      canInsert: true,
      reproducible: true,
      level: "ok",
      mappedSubtitleAnimation: mapped,
      message: null,
    };
  }

  if (params.animationIn === "wipe_bar") {
    return {
      canInsert: true,
      reproducible: false,
      level: "warning",
      mappedSubtitleAnimation: mapped,
      message:
        "「ワイプバー」はタイムライン字幕の書き出しでは完全再現できないため、「スライドアップ」へ代替されます",
    };
  }

  return {
    canInsert: true,
    reproducible: true,
    level: "ok",
    mappedSubtitleAnimation: mapped,
    message: null,
  };
}

function mapPositionYToSubtitlePosition(normalizedY: number): SubtitlePositionDto {
  if (normalizedY <= 0.34) return "top";
  if (normalizedY >= 0.66) return "bottom";
  return "center";
}

function buildAnimationSpec(
  inPreset: TitleAnimationPreset,
  outPreset: TitleAnimationPreset,
  startMs: number,
  durationMs: number,
): TitleAnimationSpec {
  const maxTransitionMs = Math.floor(durationMs * 0.4);
  const inDurationMs =
    inPreset === "none"
      ? 0
      : Math.min(Math.max(120, Math.round(durationMs * 0.16)), maxTransitionMs);
  const outDurationMs =
    outPreset === "none"
      ? 0
      : Math.min(Math.max(120, Math.round(durationMs * 0.14)), maxTransitionMs);
  const keyframes: TitleKeyframePoint[] = [];

  const pushKf = (
    offsetMs: number,
    property: TitleKeyframePoint["property"],
    value: number,
    easing: TitleKeyframePoint["easing"],
  ) => {
    keyframes.push({
      offsetMs,
      timeMs: startMs + offsetMs,
      property,
      value,
      easing,
    });
  };

  if (inPreset !== "none" && inDurationMs > 0) {
    switch (inPreset) {
      case "slide_up":
        pushKf(0, "opacity", 0, "ease_out");
        pushKf(inDurationMs, "opacity", 1, "ease_out");
        pushKf(0, "pan_y", 0.08, "ease_out");
        pushKf(inDurationMs, "pan_y", 0, "ease_out");
        break;
      case "fade_scale":
        pushKf(0, "opacity", 0, "ease_out");
        pushKf(inDurationMs, "opacity", 1, "ease_out");
        pushKf(0, "zoom", 0.92, "ease_out");
        pushKf(inDurationMs, "zoom", 1, "ease_out");
        break;
      case "pop_bounce": {
        const overshootOffset = Math.round(inDurationMs * 0.72);
        pushKf(0, "opacity", 0, "ease_out");
        pushKf(inDurationMs, "opacity", 1, "ease_out");
        pushKf(0, "zoom", 0.65, "ease_out");
        pushKf(overshootOffset, "zoom", 1.08, "ease_in_out");
        pushKf(inDurationMs, "zoom", 1, "ease_out");
        break;
      }
      case "wipe_bar":
      case "typewriter":
        pushKf(0, "opacity", 1, "linear");
        pushKf(0, "crop_width", 0.1, "ease_out");
        pushKf(inDurationMs, "crop_width", 1, "ease_out");
        break;
    }
  }

  const outStartOffset = Math.max(inDurationMs, durationMs - outDurationMs);
  if (outPreset !== "none" && outDurationMs > 0) {
    switch (outPreset) {
      case "slide_up":
        pushKf(outStartOffset, "opacity", 1, "ease_in");
        pushKf(durationMs, "opacity", 0, "ease_in");
        pushKf(outStartOffset, "pan_y", 0, "ease_in");
        pushKf(durationMs, "pan_y", -0.06, "ease_in");
        break;
      case "fade_scale":
        pushKf(outStartOffset, "opacity", 1, "ease_in");
        pushKf(durationMs, "opacity", 0, "ease_in");
        pushKf(outStartOffset, "zoom", 1, "ease_in");
        pushKf(durationMs, "zoom", 0.95, "ease_in");
        break;
      case "pop_bounce":
        pushKf(outStartOffset, "opacity", 1, "ease_in");
        pushKf(durationMs, "opacity", 0, "ease_in");
        pushKf(outStartOffset, "zoom", 1, "ease_in");
        pushKf(durationMs, "zoom", 0.8, "ease_in");
        break;
      case "wipe_bar":
      case "typewriter":
        pushKf(outStartOffset, "crop_width", 1, "ease_in");
        pushKf(durationMs, "crop_width", 0.1, "ease_in");
        pushKf(durationMs, "opacity", 0, "ease_in");
        break;
    }
  }

  keyframes.sort((a, b) => a.offsetMs - b.offsetMs);

  return {
    inPreset,
    outPreset,
    inDurationMs,
    outDurationMs,
    keyframes,
  };
}

function buildDeterministicPayloadId(templateId: string, startMs: number): string {
  const safeId = templateId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "title";
  return `title_${safeId}_${startMs}`;
}

export function buildTitleInsertionPayload(
  template: TitleTemplateDefinition,
  overrides: TitleTemplateOverrides = {},
  canvasWidth = DEFAULT_CANVAS_WIDTH,
  canvasHeight = DEFAULT_CANVAS_HEIGHT,
  startMs = 0,
): TitleInsertionPayload {
  const sanitizedWarnings: string[] = [];

  const safeCanvasWidth = Math.round(clampNumber(canvasWidth, 160, 7680, DEFAULT_CANVAS_WIDTH));
  const safeCanvasHeight = Math.round(clampNumber(canvasHeight, 160, 7680, DEFAULT_CANVAS_HEIGHT));
  const safeStartMs = Number.isFinite(startMs) ? Math.max(0, Math.round(startMs)) : 0;

  const resolvedSettings = sanitizeTemplateDefaults(
    overrides,
    template.defaults,
    sanitizedWarnings,
  );

  const orientation: TitleCanvasCoordinates["orientation"] =
    safeCanvasWidth > safeCanvasHeight
      ? "landscape"
      : safeCanvasHeight > safeCanvasWidth
        ? "portrait"
        : "square";

  const horizontalMarginPx = Math.round(
    (safeCanvasWidth * resolvedSettings.safeAreaPaddingPct) / 100,
  );
  const verticalMarginPx = Math.round(
    (safeCanvasHeight * resolvedSettings.safeAreaPaddingPct) / 100,
  );
  const safeBoundsPx: TitleSafeBoundsPx = {
    left: horizontalMarginPx,
    top: verticalMarginPx,
    right: safeCanvasWidth - horizontalMarginPx,
    bottom: safeCanvasHeight - verticalMarginPx,
    width: Math.max(1, safeCanvasWidth - horizontalMarginPx * 2),
    height: Math.max(1, safeCanvasHeight - verticalMarginPx * 2),
  };

  // Portrait canvases naturally constrain horizontal span inside vertical SNS safe zones.
  const effectiveNormalizedX =
    orientation === "portrait" && resolvedSettings.alignment === "center"
      ? 0.5
      : resolvedSettings.positionX;
  const normalizedX = Number(
    clampNumber(
      effectiveNormalizedX,
      resolvedSettings.safeAreaPaddingPct / 100,
      1 - resolvedSettings.safeAreaPaddingPct / 100,
      0.5,
    ).toFixed(4),
  );
  const normalizedY = resolvedSettings.positionY;

  const anchorXPx = Math.round(
    clampNumber(
      normalizedX * safeCanvasWidth,
      safeBoundsPx.left,
      safeBoundsPx.right,
      safeBoundsPx.left,
    ),
  );
  const anchorYPx = Math.round(
    clampNumber(
      normalizedY * safeCanvasHeight,
      safeBoundsPx.top,
      safeBoundsPx.bottom,
      safeBoundsPx.top,
    ),
  );
  const maxBoxWidthPx = Math.round(
    orientation === "portrait" ? safeBoundsPx.width * 0.94 : safeBoundsPx.width * 0.78,
  );

  const endMs = safeStartMs + resolvedSettings.durationMs;
  const combinedText = resolvedSettings.secondaryText
    ? `${resolvedSettings.primaryText}\n${resolvedSettings.secondaryText}`
    : resolvedSettings.primaryText;

  const id = buildDeterministicPayloadId(template.id, safeStartMs);
  const visualVariant = resolveVisualVariant(template);
  const animation = buildAnimationSpec(
    resolvedSettings.animationIn,
    resolvedSettings.animationOut,
    safeStartMs,
    resolvedSettings.durationMs,
  );

  const subtitlePosition = mapPositionYToSubtitlePosition(normalizedY);
  const baseSubtitleY =
    subtitlePosition === "top" ? 0.16 : subtitlePosition === "bottom" ? 0.84 : 0.5;
  const offsetX = Number((normalizedX - 0.5).toFixed(4));
  const offsetY = Number((normalizedY - baseSubtitleY).toFixed(4));

  const mappedSubtitleAnimation = mapAnimationToSubtitleDto(resolvedSettings.animationIn);
  const rawTypewriterRevealMs = overrides.typewriterRevealMs;
  let validatedTypewriterRevealMs: number | undefined;
  if (
    mappedSubtitleAnimation === "typewriter" &&
    rawTypewriterRevealMs !== undefined &&
    rawTypewriterRevealMs !== null
  ) {
    if (!Number.isFinite(rawTypewriterRevealMs) || rawTypewriterRevealMs <= 0) {
      sanitizedWarnings.push("文字送り完了時間は 1ms 以上を指定してください");
    } else if (Math.round(rawTypewriterRevealMs) > resolvedSettings.durationMs) {
      sanitizedWarnings.push(
        `文字送り完了時間（${Math.round(rawTypewriterRevealMs)}ms）が表示時間（${resolvedSettings.durationMs}ms）を超えています`,
      );
    } else {
      validatedTypewriterRevealMs = Math.round(rawTypewriterRevealMs);
    }
  }

  const subtitleCue: SubtitleCueDto = {
    id,
    startMs: safeStartMs,
    endMs,
    text: combinedText,
    style: {
      fontFamily: resolvedSettings.fontFamily,
      fontSize: resolvedSettings.fontSizePx,
      fontWeight: template.category === "kinetic_lyric" ? 800 : 700,
      colorHex: resolvedSettings.textColor,
      outlineColorHex: resolvedSettings.accentColor,
      outlineWidth: template.category === "kinetic_lyric" ? 3 : 1,
      backgroundHex: resolvedSettings.backgroundColor,
      backgroundOpacity: resolvedSettings.backgroundOpacity,
      position: subtitlePosition,
      offsetX,
      offsetY,
      letterSpacing: 0,
      animation: mappedSubtitleAnimation,
      ...(validatedTypewriterRevealMs !== undefined
        ? { typewriterRevealMs: validatedTypewriterRevealMs }
        : {}),
    },
  };

  const photoTextLayer: TextLayerSpecDto_Deserialize = {
    text: combinedText,
    fontFamily: resolvedSettings.fontFamily,
    fontSize: resolvedSettings.fontSizePx,
    colorHex: resolvedSettings.textColor,
    align: resolvedSettings.alignment,
    lineHeight: resolvedSettings.secondaryText ? 1.32 : 1.15,
    outlineColorHex: resolvedSettings.accentColor,
    outlineWidth: template.category === "kinetic_lyric" ? 2 : 0,
  };

  return {
    id,
    templateId: template.id,
    templateName: template.name,
    category: template.category,
    visualVariant,
    startMs: safeStartMs,
    endMs,
    durationMs: resolvedSettings.durationMs,
    primaryText: resolvedSettings.primaryText,
    secondaryText: resolvedSettings.secondaryText,
    combinedText,
    accentColor: resolvedSettings.accentColor,
    textColor: resolvedSettings.textColor,
    backgroundColor: resolvedSettings.backgroundColor,
    backgroundOpacity: resolvedSettings.backgroundOpacity,
    resolvedSettings,
    coordinates: {
      canvasWidth: safeCanvasWidth,
      canvasHeight: safeCanvasHeight,
      orientation,
      normalizedX,
      normalizedY,
      anchorXPx,
      anchorYPx,
      maxBoxWidthPx,
      safeAreaPaddingPct: resolvedSettings.safeAreaPaddingPct,
      safeBoundsPx,
    },
    animation,
    subtitleCue,
    photoTextLayer,
    sanitizedWarnings,
  };
}

export function createCustomTemplateFromOverrides(
  baseTemplate: TitleTemplateDefinition,
  overrides: TitleTemplateOverrides,
  options?: { readonly id?: string; readonly name?: string; readonly description?: string },
): TitleTemplateDefinition {
  const warnings: string[] = [];
  const defaults = sanitizeTemplateDefaults(overrides, baseTemplate.defaults, warnings);
  const customName =
    typeof options?.name === "string" && options.name.trim().length > 0
      ? stripControlChars(options.name).trim().slice(0, 64)
      : `${baseTemplate.name} (カスタム)`;
  const customId =
    typeof options?.id === "string" && options.id.trim().length > 0
      ? options.id.trim()
      : `custom_${baseTemplate.category}_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 6)}`;
  const customDescription =
    typeof options?.description === "string" && options.description.trim().length > 0
      ? stripControlChars(options.description).trim().slice(0, 140)
      : `${baseTemplate.name} をベースに保存したマイテンプレート`;

  return {
    id: customId,
    name: customName,
    category: baseTemplate.category,
    description: customDescription,
    visualVariant: resolveVisualVariant(baseTemplate),
    tags: [...(baseTemplate.tags ?? []), "custom", "カスタム", "マイテンプレート"],
    isCustom: true,
    defaults,
  };
}

function resolveBrowserStorage(explicitStorage?: Storage | null): Storage | null {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const FALLBACK_TEMPLATE_DEFAULTS: TitleTemplateDefaults = BUILTIN_TITLE_TEMPLATES[0].defaults;

function sanitizeStoredCustomTemplate(raw: unknown): TitleTemplateDefinition | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id.trim()) return null;
  if (typeof record.name !== "string" || !record.name.trim()) return null;
  if (
    typeof record.category !== "string" ||
    !VALID_CATEGORIES.has(record.category as TitleTemplateCategory)
  ) {
    return null;
  }
  if (!record.defaults || typeof record.defaults !== "object") return null;

  const category = record.category as TitleTemplateCategory;
  const rawDefaults = record.defaults as TitleTemplateOverrides;
  const warnings: string[] = [];
  const defaults = sanitizeTemplateDefaults(rawDefaults, FALLBACK_TEMPLATE_DEFAULTS, warnings);
  const visualVariant =
    typeof record.visualVariant === "string" &&
    VALID_VISUAL_VARIANTS.has(record.visualVariant as TitleVisualVariant)
      ? (record.visualVariant as TitleVisualVariant)
      : DEFAULT_VARIANT_BY_CATEGORY[category];
  const tags = Array.isArray(record.tags)
    ? record.tags.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : ["custom", "カスタム"];

  return {
    id: record.id.trim(),
    name: stripControlChars(record.name).trim().slice(0, 64),
    category,
    description:
      typeof record.description === "string" && record.description.trim().length > 0
        ? stripControlChars(record.description).trim().slice(0, 140)
        : "保存済みのマイテンプレート",
    visualVariant,
    tags,
    isCustom: true,
    defaults,
  };
}

function loadCustomTitleTemplates(explicitStorage?: Storage | null): TitleTemplateDefinition[] {
  const storage = resolveBrowserStorage(explicitStorage);
  if (!storage) return [];

  try {
    const raw = storage.getItem(CUSTOM_TITLE_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const seen = new Set<string>();
    const results: TitleTemplateDefinition[] = [];
    for (const item of parsed) {
      const sanitized = sanitizeStoredCustomTemplate(item);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        results.push(sanitized);
      }
    }
    return results;
  } catch {
    return [];
  }
}

function writeCustomTitleTemplates(
  templates: readonly TitleTemplateDefinition[],
  explicitStorage?: Storage | null,
): void {
  const storage = resolveBrowserStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.setItem(CUSTOM_TITLE_TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // ストレージ容量超過や読み取り専用環境では例外を送出せず安全にフォールバックする
  }
}

function saveCustomTitleTemplate(
  template: TitleTemplateDefinition,
  explicitStorage?: Storage | null,
): TitleTemplateDefinition[] {
  const sanitized = sanitizeStoredCustomTemplate({ ...template, isCustom: true });
  const existing = loadCustomTitleTemplates(explicitStorage);
  if (!sanitized) return existing;

  const index = existing.findIndex((item) => item.id === sanitized.id);
  const next =
    index >= 0
      ? existing.map((item, idx) => (idx === index ? sanitized : item))
      : [sanitized, ...existing];

  writeCustomTitleTemplates(next, explicitStorage);
  return next;
}

function deleteCustomTitleTemplate(
  templateId: string,
  explicitStorage?: Storage | null,
): TitleTemplateDefinition[] {
  const existing = loadCustomTitleTemplates(explicitStorage);
  const next = existing.filter((item) => item.id !== templateId);
  writeCustomTitleTemplates(next, explicitStorage);
  return next;
}

function clearCustomTitleTemplates(explicitStorage?: Storage | null): void {
  const storage = resolveBrowserStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.removeItem(CUSTOM_TITLE_TEMPLATES_STORAGE_KEY);
  } catch {
    // Ignore restricted storage environments
  }
}

export const customTitleTemplatesStore = {
  storageKey: CUSTOM_TITLE_TEMPLATES_STORAGE_KEY,
  load: loadCustomTitleTemplates,
  save: saveCustomTitleTemplate,
  delete: deleteCustomTitleTemplate,
  remove: deleteCustomTitleTemplate,
  clear: clearCustomTitleTemplates,
};

function loadFavoriteTitleTemplateIds(explicitStorage?: Storage | null): string[] {
  const storage = resolveBrowserStorage(explicitStorage);
  if (!storage) return [];
  try {
    const raw = storage.getItem(FAVORITE_TITLE_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim().length > 0 && !seen.has(item.trim())) {
        const id = item.trim();
        seen.add(id);
        result.push(id);
      }
    }
    return result;
  } catch {
    return [];
  }
}

function saveFavoriteTitleTemplateIds(
  ids: readonly string[],
  explicitStorage?: Storage | null,
): string[] {
  const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
  const storage = resolveBrowserStorage(explicitStorage);
  if (storage) {
    try {
      storage.setItem(FAVORITE_TITLE_TEMPLATES_STORAGE_KEY, JSON.stringify(unique));
    } catch {
      // Ignore storage quota errors
    }
  }
  return unique;
}

function toggleFavoriteTitleTemplateId(
  templateId: string,
  explicitStorage?: Storage | null,
): string[] {
  const id = templateId.trim();
  const current = loadFavoriteTitleTemplateIds(explicitStorage);
  if (!id) return current;
  const next = current.includes(id) ? current.filter((item) => item !== id) : [id, ...current];
  return saveFavoriteTitleTemplateIds(next, explicitStorage);
}

function clearFavoriteTitleTemplateIds(explicitStorage?: Storage | null): void {
  const storage = resolveBrowserStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.removeItem(FAVORITE_TITLE_TEMPLATES_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export const favoriteTitleTemplatesStore = {
  storageKey: FAVORITE_TITLE_TEMPLATES_STORAGE_KEY,
  load: loadFavoriteTitleTemplateIds,
  save: saveFavoriteTitleTemplateIds,
  toggle: toggleFavoriteTitleTemplateId,
  clear: clearFavoriteTitleTemplateIds,
};

/** 存在するテンプレートのみを対象にお気に入り件数を集計（削除済み孤立 ID を除外）。 */
export function countActiveFavoriteTemplates(
  templates: readonly TitleTemplateDefinition[],
  favoriteIds: ReadonlySet<string> | readonly string[],
): number {
  const set = favoriteIds instanceof Set ? favoriteIds : new Set(favoriteIds);
  let count = 0;
  for (const tpl of templates) {
    if (set.has(tpl.id)) count += 1;
  }
  return count;
}

function buildUniqueTemplateName(baseName: string, existingNames: ReadonlySet<string>): string {
  const cleanBase = stripControlChars(baseName).trim().slice(0, 52) || "テンプレート";
  const first = `${cleanBase}（コピー）`;
  if (!existingNames.has(first)) return first;
  let seq = 2;
  while (existingNames.has(`${cleanBase}（コピー ${seq}）`)) {
    seq += 1;
  }
  return `${cleanBase}（コピー ${seq}）`;
}

function buildUniqueTemplateId(
  category: TitleTemplateCategory,
  existingIds: ReadonlySet<string>,
): string {
  let seq = 1;
  const stamp = Date.now().toString(36);
  let candidate = `custom_${category}_${stamp}_${Math.random().toString(36).slice(2, 6)}`;
  while (existingIds.has(candidate)) {
    candidate = `custom_${category}_${stamp}_${seq}`;
    seq += 1;
  }
  return candidate;
}

/** 既定またはカスタムテンプレートを非破壊複製し、一意名・一意 ID の新規カスタムテンプレートを返す。 */
export function duplicateTitleTemplate(
  source: TitleTemplateDefinition,
  existingTemplates: readonly TitleTemplateDefinition[],
  overrides?: TitleTemplateOverrides,
): TitleTemplateDefinition {
  const existingNames = new Set(existingTemplates.map((t) => t.name));
  const existingIds = new Set(existingTemplates.map((t) => t.id));
  const name = buildUniqueTemplateName(source.name, existingNames);
  const id = buildUniqueTemplateId(source.category, existingIds);
  return createCustomTemplateFromOverrides(source, overrides ?? {}, {
    id,
    name,
    description: `${source.name} を複製して作成したマイテンプレート`,
  });
}

export interface TitleTemplatesExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count: number;
  readonly error?: string;
}

/** カスタムテンプレート群をチーム共有用 JSON 文字列へ書き出す。 */
export function exportCustomTitleTemplatesJson(
  customTemplates: readonly TitleTemplateDefinition[],
): TitleTemplatesExportResult {
  const customOnly = customTemplates.filter((t) => Boolean(t.isCustom));
  if (customOnly.length === 0) {
    return {
      ok: false,
      count: 0,
      error: "書き出すマイテンプレートがまだありません。先に保存または複製してください。",
    };
  }
  const payload = {
    format: TITLE_TEMPLATE_EXPORT_FORMAT,
    version: TITLE_TEMPLATE_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    templates: customOnly,
  };
  return {
    ok: true,
    count: customOnly.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export interface TitleTemplatesImportResult {
  readonly ok: boolean;
  readonly imported: TitleTemplateDefinition[];
  readonly skippedInvalid: number;
  readonly renamedCount: number;
  readonly error?: string;
}

/** 外部 JSON からカスタムテンプレートを取り込む（ID 重複は安全にリネームし既存を保護）。 */
export function importCustomTitleTemplatesJson(
  rawJson: string,
  existingTemplates: readonly TitleTemplateDefinition[],
): TitleTemplatesImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      imported: [],
      skippedInvalid: 0,
      renamedCount: 0,
      error: "JSON テキストを入力またはファイルを選択してください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      imported: [],
      skippedInvalid: 0,
      renamedCount: 0,
      error: "JSON の形式が正しくありません。既存のマイテンプレートは保持されています。",
    };
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.templates)) {
      rawList = rec.templates;
    }
  }
  if (!rawList) {
    return {
      ok: false,
      imported: [],
      skippedInvalid: 0,
      renamedCount: 0,
      error: "テンプレート一覧が見つかりません。共有用 JSON を確認してください。",
    };
  }

  const usedIds = new Set(existingTemplates.map((t) => t.id));
  const usedNames = new Set(existingTemplates.map((t) => t.name));
  const imported: TitleTemplateDefinition[] = [];
  let skippedInvalid = 0;
  let renamedCount = 0;

  for (const rawItem of rawList) {
    const sanitized = sanitizeStoredCustomTemplate(rawItem);
    if (!sanitized) {
      skippedInvalid += 1;
      continue;
    }
    let nextId = sanitized.id;
    let nextName = sanitized.name;
    let wasRenamed = false;
    if (usedIds.has(nextId)) {
      nextId = buildUniqueTemplateId(sanitized.category, usedIds);
      wasRenamed = true;
    }
    if (usedNames.has(nextName)) {
      nextName = buildUniqueTemplateName(nextName, usedNames);
      wasRenamed = true;
    }
    usedIds.add(nextId);
    usedNames.add(nextName);
    if (wasRenamed) renamedCount += 1;
    imported.push({
      ...sanitized,
      id: nextId,
      name: nextName,
      isCustom: true,
    });
  }

  if (imported.length === 0) {
    return {
      ok: false,
      imported: [],
      skippedInvalid,
      renamedCount: 0,
      error: "有効なテンプレートが見つかりませんでした。既存のマイテンプレートは保持されています。",
    };
  }

  return {
    ok: true,
    imported,
    skippedInvalid,
    renamedCount,
  };
}

/** 選択中テンプレートのスタイル（配色・背景・配置・フォント・サイズ）を字幕スタイルへ変換。 */
export function applyTemplateStyleToSubtitleCues(
  cues: readonly SubtitleCueDto[],
  payload: TitleInsertionPayload,
): {
  readonly cues: SubtitleCueDto[];
  readonly previousStyles: Record<string, SubtitleCueDto["style"]>;
  readonly appliedCount: number;
} {
  const sourceStyle = payload.subtitleCue.style;
  const previousStyles: Record<string, SubtitleCueDto["style"]> = {};
  const nextCues: SubtitleCueDto[] = cues.map((cue) => {
    previousStyles[cue.id] = { ...cue.style };
    return {
      ...cue,
      style: {
        ...cue.style,
        fontFamily: sourceStyle.fontFamily,
        fontSize: sourceStyle.fontSize,
        fontWeight: sourceStyle.fontWeight,
        colorHex: sourceStyle.colorHex,
        outlineColorHex: sourceStyle.outlineColorHex,
        outlineWidth: sourceStyle.outlineWidth,
        backgroundHex: sourceStyle.backgroundHex,
        backgroundOpacity: sourceStyle.backgroundOpacity,
        position: sourceStyle.position,
        offsetX: sourceStyle.offsetX,
        offsetY: sourceStyle.offsetY,
        letterSpacing: sourceStyle.letterSpacing,
        animation: sourceStyle.animation,
        typewriterRevealMs: sourceStyle.typewriterRevealMs ?? null,
      },
    };
  });
  return {
    cues: nextCues,
    previousStyles,
    appliedCount: nextCues.length,
  };
}

/** 保存済みスタイルマップで字幕の本文・時刻を変更せずにスタイルだけ復元する（Undo/Redo 用）。 */
export function restoreSubtitleCueStyles(
  cues: readonly SubtitleCueDto[],
  styleMap: Readonly<Record<string, SubtitleCueDto["style"]>>,
): {
  readonly cues: SubtitleCueDto[];
  readonly currentStyles: Record<string, SubtitleCueDto["style"]>;
  readonly restoredCount: number;
} {
  const currentStyles: Record<string, SubtitleCueDto["style"]> = {};
  let restoredCount = 0;
  const nextCues = cues.map((cue) => {
    const target = styleMap[cue.id];
    if (!target) return cue;
    currentStyles[cue.id] = { ...cue.style };
    restoredCount += 1;
    return {
      ...cue,
      style: { ...target },
    };
  });
  return { cues: nextCues, currentStyles, restoredCount };
}
