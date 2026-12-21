export const PHOTO_TOOL_LABEL_MAP: Readonly<Record<string, string>> = {
  select: "選択 (V)",
  move: "移動 (V)",
  marquee: "範囲選択 (R)",
  lasso: "自由なげなわ (L)",
  polygonal_lasso: "多角形なげなわ (Shift+L)",
  magic_wand: "マジックワンド (W)",
  crop: "クロップ (C)",
  heal: "スポット修復ブラシ (J)",
  healing: "スポット修復ブラシ (J)",
  clone: "コピースタンプ (S)",
  brush: "ブラシ (B)",
  mask: "マスク塗り (M)",
  eyedropper: "スポイト (I)",
  pen: "ペンツール (P)",
  text: "テキスト (T)",
  shape: "シェイプ (U)",
  hand: "手のひら (H)",
  zoom: "ズーム (Z)",
};

export function formatPhotoStatusBarToolLabel(tool: string): string {
  return PHOTO_TOOL_LABEL_MAP[tool] ?? PHOTO_TOOL_LABEL_MAP.select;
}
