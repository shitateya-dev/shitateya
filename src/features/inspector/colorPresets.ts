import { ZERO_COLOR_ADJUSTMENT } from "../../app/studioTypes";
import type { ColorAdjustmentDto } from "../../generated/bindings";

export type ColorGradePresetId =
  "reset" | "bright_vivid" | "cinema_warm" | "film_look" | "monochrome";

export interface ColorGradePreset {
  id: ColorGradePresetId;
  label: string;
  description: string;
  adjustment: ColorAdjustmentDto;
}

export const COLOR_GRADE_PRESETS: readonly ColorGradePreset[] = [
  {
    id: "reset",
    label: "リセット",
    description: "すべての色調パラメータを 0 に戻す",
    adjustment: { ...ZERO_COLOR_ADJUSTMENT },
  },
  {
    id: "bright_vivid",
    label: "明るく華やか",
    description: "露出とシャドウを持ち上げ、鮮やかな発色に整える",
    adjustment: {
      exposure: 0.35,
      contrast: 0.12,
      highlights: -0.08,
      shadows: 0.24,
      saturation: 0.22,
      temperature: 0.06,
      tint: 0.02,
      sharpness: 0.14,
      vignette: 0,
    },
  },
  {
    id: "cinema_warm",
    label: "シネマ暖色",
    description: "暖色寄りの色温度と引き締めたコントラスト・周辺減光",
    adjustment: {
      exposure: 0.05,
      contrast: 0.24,
      highlights: -0.18,
      shadows: 0.14,
      saturation: -0.06,
      temperature: 0.28,
      tint: 0.06,
      sharpness: 0.12,
      vignette: 0.28,
    },
  },
  {
    id: "film_look",
    label: "フィルム調",
    description: "ハイライトを抑え、シャドウを柔らかく持ち上げた落ち着いた質感",
    adjustment: {
      exposure: 0.1,
      contrast: -0.08,
      highlights: -0.22,
      shadows: 0.26,
      saturation: -0.16,
      temperature: 0.14,
      tint: -0.06,
      sharpness: 0.06,
      vignette: 0.22,
    },
  },
  {
    id: "monochrome",
    label: "モノクロ",
    description: "彩度を抜き、明暗コントラストと輪郭を際立たせる白黒表現",
    adjustment: {
      exposure: 0.05,
      contrast: 0.32,
      highlights: 0.06,
      shadows: -0.1,
      saturation: -1,
      temperature: 0,
      tint: 0,
      sharpness: 0.2,
      vignette: 0.18,
    },
  },
];

type NumericColorAdjustmentKey =
  | "exposure"
  | "contrast"
  | "highlights"
  | "shadows"
  | "saturation"
  | "temperature"
  | "tint"
  | "sharpness"
  | "vignette";

const ADJUSTMENT_KEYS: readonly NumericColorAdjustmentKey[] = [
  "exposure",
  "contrast",
  "highlights",
  "shadows",
  "saturation",
  "temperature",
  "tint",
  "sharpness",
  "vignette",
];

export function resolveColorPresetAdjustment(presetId: ColorGradePresetId): ColorAdjustmentDto {
  const found = COLOR_GRADE_PRESETS.find((preset) => preset.id === presetId);
  return found ? { ...found.adjustment } : { ...ZERO_COLOR_ADJUSTMENT };
}

export function detectActiveColorPreset(
  adjustment: ColorAdjustmentDto | null | undefined,
): ColorGradePresetId | null {
  if (!adjustment) return "reset";
  for (const preset of COLOR_GRADE_PRESETS) {
    const matched = ADJUSTMENT_KEYS.every((key) => {
      const a = adjustment[key] ?? 0;
      const b = preset.adjustment[key] ?? 0;
      return Math.abs(a - b) <= 0.005;
    });
    if (matched) return preset.id;
  }
  return null;
}

export function parseClampedNumericInput(
  rawText: string,
  min: number,
  max: number,
  step: number,
  precision: number,
): number | null {
  const normalized = rawText
    .trim()
    .replace(/[＋]/g, "+")
    .replace(/[－ー]/g, "-");
  if (normalized.length === 0) return null;
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return null;
  const clamped = Math.max(min, Math.min(max, parsed));
  const quantized = step > 0 ? Math.round(clamped / step) * step : clamped;
  return Number(quantized.toFixed(Math.max(precision, 3)));
}
