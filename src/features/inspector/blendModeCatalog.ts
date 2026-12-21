export type BlendModeGroupId =
  "normal" | "darken" | "lighten" | "contrast" | "comparative" | "component";

export type ProBlendModeId =
  | "normal"
  | "darken"
  | "multiply"
  | "color_burn"
  | "lighten"
  | "screen"
  | "color_dodge"
  | "add"
  | "overlay"
  | "soft_light"
  | "hard_light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

export type RgbTuple = readonly [number, number, number];

export interface BlendModeDefinition {
  readonly id: ProBlendModeId;
  readonly group: BlendModeGroupId;
  readonly label: string;
  readonly englishLabel: string;
  /** Adobe Photoshop PSD 4-character blend mode signature key */
  readonly psdKey: string;
  /** HTML Canvas 2D GlobalCompositeOperation mapping */
  readonly canvasOperation: GlobalCompositeOperation;
  /** CSS mix-blend-mode value */
  readonly cssMixBlendMode: string;
  readonly aliases?: readonly string[];
  readonly description: string;
}

export interface BlendModeGroupDefinition {
  readonly id: BlendModeGroupId;
  readonly label: string;
  readonly englishLabel: string;
  readonly modes: readonly BlendModeDefinition[];
}

export const BLEND_MODE_CATALOG: readonly BlendModeDefinition[] = [
  // 基本 (Normal)
  {
    id: "normal",
    group: "normal",
    label: "通常",
    englishLabel: "Normal",
    psdKey: "norm",
    canvasOperation: "source-over",
    cssMixBlendMode: "normal",
    description: "上のレイヤーの色をそのまま不透明度に応じて重ねる標準合成",
  },
  // 暗く (Darken)
  {
    id: "darken",
    group: "darken",
    label: "比較 (暗)",
    englishLabel: "Darken",
    psdKey: "dark",
    canvasOperation: "darken",
    cssMixBlendMode: "darken",
    description: "上下のチャンネル値を比較し、より暗い側を採用する",
  },
  {
    id: "multiply",
    group: "darken",
    label: "乗算",
    englishLabel: "Multiply",
    psdKey: "mul ",
    canvasOperation: "multiply",
    cssMixBlendMode: "multiply",
    description: "上下の色を掛け合わせて自然な影やインクの重なりを作る",
  },
  {
    id: "color_burn",
    group: "darken",
    label: "焼き込みカラー",
    englishLabel: "Color Burn",
    psdKey: "idiv",
    canvasOperation: "color-burn",
    cssMixBlendMode: "color-burn",
    aliases: ["color-burn", "colorburn"],
    description: "暗部のコントラストを強く引き締め、深い陰影を強調する",
  },
  // 明るく (Lighten)
  {
    id: "lighten",
    group: "lighten",
    label: "比較 (明)",
    englishLabel: "Lighten",
    psdKey: "lite",
    canvasOperation: "lighten",
    cssMixBlendMode: "lighten",
    description: "上下のチャンネル値を比較し、より明るい側を採用する",
  },
  {
    id: "screen",
    group: "lighten",
    label: "スクリーン",
    englishLabel: "Screen",
    psdKey: "scrn",
    canvasOperation: "screen",
    cssMixBlendMode: "screen",
    description: "黒を透過させながら光を柔らかく加算し、全体を明るくする",
  },
  {
    id: "color_dodge",
    group: "lighten",
    label: "覆い焼きカラー",
    englishLabel: "Color Dodge",
    psdKey: "div ",
    canvasOperation: "color-dodge",
    cssMixBlendMode: "color-dodge",
    aliases: ["color-dodge", "colordodge"],
    description: "ハイライトを鮮やかに発光させ、強い光の当たりを表現する",
  },
  {
    id: "add",
    group: "lighten",
    label: "加算 (覆い焼きリニア)",
    englishLabel: "Add (Linear Dodge)",
    psdKey: "lddg",
    canvasOperation: "lighter",
    cssMixBlendMode: "plus-lighter",
    aliases: ["linear_dodge", "linear-dodge", "lineardodge", "lighter"],
    description: "上下の輝度をそのまま足し合わせて強い発光・レンズフレアを作る",
  },
  // コントラスト (Contrast)
  {
    id: "overlay",
    group: "contrast",
    label: "オーバーレイ",
    englishLabel: "Overlay",
    psdKey: "over",
    canvasOperation: "overlay",
    cssMixBlendMode: "overlay",
    description: "下層の明暗を基準に暗部は乗算・明部はスクリーンでコントラストを強める",
  },
  {
    id: "soft_light",
    group: "contrast",
    label: "ソフトライト",
    englishLabel: "Soft Light",
    psdKey: "sLit",
    canvasOperation: "soft-light",
    cssMixBlendMode: "soft-light",
    aliases: ["soft-light", "softlight"],
    description: "拡散光を当てたように穏やかに明暗と立体感をなじませる",
  },
  {
    id: "hard_light",
    group: "contrast",
    label: "ハードライト",
    englishLabel: "Hard Light",
    psdKey: "hLit",
    canvasOperation: "hard-light",
    cssMixBlendMode: "hard-light",
    aliases: ["hard-light", "hardlight"],
    description: "上層の明暗を基準に強いスポットライトのような陰影を与える",
  },
  // 比較 (Comparative)
  {
    id: "difference",
    group: "comparative",
    label: "差の絶対値",
    englishLabel: "Difference",
    psdKey: "diff",
    canvasOperation: "difference",
    cssMixBlendMode: "difference",
    description: "上下の色差の絶対値を取り、位置合わせ確認や反転表現に使う",
  },
  {
    id: "exclusion",
    group: "comparative",
    label: "除外",
    englishLabel: "Exclusion",
    psdKey: "smud",
    canvasOperation: "exclusion",
    cssMixBlendMode: "exclusion",
    description: "差の絶対値よりコントラストを抑えた柔らかな補色反転を作る",
  },
  // 色彩 (Component)
  {
    id: "hue",
    group: "component",
    label: "色相",
    englishLabel: "Hue",
    psdKey: "hue ",
    canvasOperation: "hue",
    cssMixBlendMode: "hue",
    description: "下層の輝度と彩度を保ったまま上層の色相だけを移す",
  },
  {
    id: "saturation",
    group: "component",
    label: "彩度",
    englishLabel: "Saturation",
    psdKey: "sat ",
    canvasOperation: "saturation",
    cssMixBlendMode: "saturation",
    description: "下層の色相と輝度を保ったまま上層の彩度だけを移す",
  },
  {
    id: "color",
    group: "component",
    label: "カラー",
    englishLabel: "Color",
    psdKey: "colr",
    canvasOperation: "color",
    cssMixBlendMode: "color",
    description: "下層の輝度を保ったまま上層の色相と彩度で着色する",
  },
  {
    id: "luminosity",
    group: "component",
    label: "輝度",
    englishLabel: "Luminosity",
    psdKey: "lum ",
    canvasOperation: "luminosity",
    cssMixBlendMode: "luminosity",
    description: "下層の色相と彩度を保ったまま上層の明るさだけを移す",
  },
];

const GROUP_META: readonly { id: BlendModeGroupId; label: string; englishLabel: string }[] = [
  { id: "normal", label: "基本", englishLabel: "Normal" },
  { id: "darken", label: "暗く", englishLabel: "Darken" },
  { id: "lighten", label: "明るく", englishLabel: "Lighten" },
  { id: "contrast", label: "コントラスト", englishLabel: "Contrast" },
  { id: "comparative", label: "比較", englishLabel: "Comparative" },
  { id: "component", label: "色彩", englishLabel: "Component" },
];

export const BLEND_MODE_GROUPS: readonly BlendModeGroupDefinition[] = GROUP_META.map((meta) => ({
  ...meta,
  modes: BLEND_MODE_CATALOG.filter((mode) => mode.group === meta.id),
}));

const BLEND_MODE_BY_ID = new Map<string, BlendModeDefinition>();
const BLEND_MODE_BY_PSD_KEY = new Map<string, BlendModeDefinition>();

for (const entry of BLEND_MODE_CATALOG) {
  BLEND_MODE_BY_ID.set(entry.id, entry);
  BLEND_MODE_BY_ID.set(entry.id.toLowerCase(), entry);
  BLEND_MODE_BY_PSD_KEY.set(entry.psdKey, entry);
  if (entry.aliases) {
    for (const alias of entry.aliases) {
      BLEND_MODE_BY_ID.set(alias.toLowerCase(), entry);
    }
  }
}

export function getBlendModeByPsdKey(psdKey: string): BlendModeDefinition | null {
  return BLEND_MODE_BY_PSD_KEY.get(psdKey) ?? null;
}

export function resolveBlendMode(modeOrKey: string): BlendModeDefinition {
  const byPsd = BLEND_MODE_BY_PSD_KEY.get(modeOrKey);
  if (byPsd) return byPsd;
  const normalized = modeOrKey.trim().toLowerCase();
  return BLEND_MODE_BY_ID.get(normalized) ?? BLEND_MODE_CATALOG[0];
}

export function mapBlendModeToCanvasOperation(
  mode: ProBlendModeId | string,
): GlobalCompositeOperation {
  return resolveBlendMode(mode).canvasOperation;
}

export function mapBlendModeToCssMixBlendMode(mode: ProBlendModeId | string): string {
  return resolveBlendMode(mode).cssMixBlendMode;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function blendSeparableChannel(mode: ProBlendModeId, b: number, s: number): number {
  switch (mode) {
    case "normal":
      return s;
    case "darken":
      return Math.min(b, s);
    case "multiply":
      return b * s;
    case "color_burn":
      if (b >= 1) return 1;
      if (s <= 0) return 0;
      return 1 - Math.min(1, (1 - b) / s);
    case "lighten":
      return Math.max(b, s);
    case "screen":
      return 1 - (1 - b) * (1 - s);
    case "color_dodge":
      if (b <= 0) return 0;
      if (s >= 1) return 1;
      return Math.min(1, b / (1 - s));
    case "add":
      return Math.min(1, b + s);
    case "overlay":
      return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case "hard_light":
      return s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case "soft_light": {
      if (s <= 0.5) {
        return b - (1 - 2 * s) * b * (1 - b);
      }
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
      return b + (2 * s - 1) * (d - b);
    }
    case "difference":
      return Math.abs(b - s);
    case "exclusion":
      return b + s - 2 * b * s;
    default:
      return s;
  }
}

/**
 * W3C Compositing & Blending Level 1 / Adobe PDF Rec.601 luminance helper.
 */
function w3cLum(c: RgbTuple): number {
  return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
}

function w3cSat(c: RgbTuple): number {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
}

function w3cClipColor(r: number, g: number, b: number): [number, number, number] {
  const l = 0.3 * r + 0.59 * g + 0.11 * b;
  const n = Math.min(r, g, b);
  const x = Math.max(r, g, b);
  let nr = r;
  let ng = g;
  let nb = b;

  if (n < 0 && l !== n) {
    const scale = l / (l - n);
    nr = l + (nr - l) * scale;
    ng = l + (ng - l) * scale;
    nb = l + (nb - l) * scale;
  }
  if (x > 1 && x !== l) {
    const scale = (1 - l) / (x - l);
    nr = l + (nr - l) * scale;
    ng = l + (ng - l) * scale;
    nb = l + (nb - l) * scale;
  }
  return [clamp01(nr), clamp01(ng), clamp01(nb)];
}

function w3cSetLum(c: RgbTuple, l: number): [number, number, number] {
  const d = l - w3cLum(c);
  return w3cClipColor(c[0] + d, c[1] + d, c[2] + d);
}

function w3cSetSat(c: RgbTuple, s: number): [number, number, number] {
  const indexed: [number, number][] = [
    [0, c[0]],
    [1, c[1]],
    [2, c[2]],
  ];
  indexed.sort((a, b) => a[1] - b[1]);
  const minIdx = indexed[0][0];
  const midIdx = indexed[1][0];
  const maxIdx = indexed[2][0];
  const minVal = indexed[0][1];
  const midVal = indexed[1][1];
  const maxVal = indexed[2][1];

  const out: [number, number, number] = [0, 0, 0];
  if (maxVal > minVal) {
    out[midIdx] = ((midVal - minVal) * s) / (maxVal - minVal);
    out[maxIdx] = s;
  } else {
    out[midIdx] = 0;
    out[maxIdx] = 0;
  }
  out[minIdx] = 0;
  return out;
}

function blendNonSeparable(
  mode: "hue" | "saturation" | "color" | "luminosity",
  base: RgbTuple,
  top: RgbTuple,
): [number, number, number] {
  switch (mode) {
    case "hue":
      return w3cSetLum(w3cSetSat(top, w3cSat(base)), w3cLum(base));
    case "saturation":
      return w3cSetLum(w3cSetSat(base, w3cSat(top)), w3cLum(base));
    case "color":
      return w3cSetLum(top, w3cLum(base));
    case "luminosity":
      return w3cSetLum(base, w3cLum(top));
  }
}

/**
 * Pure RGB [0..1] Photoshop / W3C blend mode evaluator with linear opacity interpolation.
 */
export function blendRgb(
  mode: ProBlendModeId | string,
  base: RgbTuple,
  top: RgbTuple,
  opacity = 1,
): [number, number, number] {
  const resolved = resolveBlendMode(mode).id;
  const b: [number, number, number] = [clamp01(base[0]), clamp01(base[1]), clamp01(base[2])];
  const t: [number, number, number] = [clamp01(top[0]), clamp01(top[1]), clamp01(top[2])];
  const alpha = clamp01(opacity);

  if (alpha <= 0) {
    return [b[0], b[1], b[2]];
  }

  let blended: [number, number, number];
  if (
    resolved === "hue" ||
    resolved === "saturation" ||
    resolved === "color" ||
    resolved === "luminosity"
  ) {
    blended = blendNonSeparable(resolved, b, t);
  } else {
    blended = [
      blendSeparableChannel(resolved, b[0], t[0]),
      blendSeparableChannel(resolved, b[1], t[1]),
      blendSeparableChannel(resolved, b[2], t[2]),
    ];
  }

  return [
    clamp01(b[0] + (blended[0] - b[0]) * alpha),
    clamp01(b[1] + (blended[1] - b[1]) * alpha),
    clamp01(b[2] + (blended[2] - b[2]) * alpha),
  ];
}
