import { getActiveStudioSessionBridge, isTauriRuntime } from "../../app/studioClient";
import {
  type AdjustmentClipDto_Serialize,
  type ApplySceneCompositionPresetInput_Deserialize,
  type ApplySceneCompositionPresetResultDto_Serialize,
  type ApplySubtitleDefaultPresetInput_Deserialize,
  type ApplySubtitleDefaultPresetResultDto_Serialize,
  type CaptureTimelineRangeAsScenePresetInput_Deserialize,
  type ClipColorAdjustmentDto,
  type CubicBezierCurveDto,
  commands,
  type EasingKindDto,
  type EffectKindDto,
  type EffectSpecDto_Serialize,
  type KeyframePropertyDto,
  type KeyframeSpecDto,
  type MediaAssetDto_Serialize,
  type PresetColorTemplateDto,
  type PresetKeyframeTemplateDto_Serialize,
  type PresetMaskTemplateDto_Serialize,
  type PresetParamValueDto_Serialize,
  type PresetSubtitleTemplateDto,
  type SceneCompositionPresetDto_Deserialize,
  type SceneCompositionPresetDto_Serialize,
  type SceneOverlaySpecDto,
  type SceneSlotSpecDto_Deserialize,
  type SceneSlotSpecDto_Serialize,
  type SubtitleAnimationDto,
  type SubtitlePositionDto,
  type SubtitleStyleDto,
  type TimelineBlendModeDto,
  type TimelineClipDto_Serialize,
  type TimelineSnapshotDto_Serialize,
  type TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { listAllPresetsFromState } from "./presetStore";

export const SCENE_PRESETS_STORAGE_KEY = "shitateya.scene_composition_presets.custom.v1";

export type SlotEntranceAnimationKind =
  "none" | "from_left" | "from_right" | "from_bottom" | "fade_in" | "pop_in";

export interface SlotPreviewRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SubtitleDefaultPresetOption {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly sourceKind: "subtitle_preset" | "scene_preset";
  readonly style: SubtitleStyleDto;
}

export interface BrowserSceneApplyContext {
  readonly timeline?: TimelineSnapshotDto_Serialize | null;
  readonly mediaPool?: readonly MediaAssetDto_Serialize[];
  readonly onTimelineUpdated?: (
    nextTimeline: TimelineSnapshotDto_Serialize,
    summary: string,
  ) => void;
}

export interface BrowserSubtitleApplyContext {
  readonly timeline?: TimelineSnapshotDto_Serialize | null;
  readonly onTimelineUpdated?: (
    nextTimeline: TimelineSnapshotDto_Serialize,
    summary: string,
  ) => void;
}

export interface ScenePresetsClient {
  readonly mode: "tauri" | "browser";
  listSceneCompositionPresets: () => Promise<SceneCompositionPresetDto_Serialize[]>;
  saveSceneCompositionPreset: (
    preset: SceneCompositionPresetDto_Deserialize,
  ) => Promise<SceneCompositionPresetDto_Serialize>;
  deleteSceneCompositionPreset: (id: string) => Promise<void>;
  captureTimelineRangeAsScenePreset: (
    input: CaptureTimelineRangeAsScenePresetInput_Deserialize,
    fallbackTimeline?: TimelineSnapshotDto_Serialize | null,
  ) => Promise<SceneCompositionPresetDto_Serialize>;
  applySceneCompositionPreset: (
    input: ApplySceneCompositionPresetInput_Deserialize,
    fallbackContext?: BrowserSceneApplyContext,
  ) => Promise<ApplySceneCompositionPresetResultDto_Serialize>;
  applySubtitleDefaultPreset: (
    input: ApplySubtitleDefaultPresetInput_Deserialize,
    fallbackContext?: BrowserSubtitleApplyContext,
  ) => Promise<ApplySubtitleDefaultPresetResultDto_Serialize>;
}

const EASE_OUT_BEZIER = { x1: 0, y1: 0, x2: 0.58, y2: 1 };
const OVERSHOOT_POP_BEZIER = { x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 };

function rectCrop(
  x: number,
  y: number,
  width: number,
  height: number,
  fitCover: boolean,
): PresetMaskTemplateDto_Serialize {
  return {
    shape: "rectangle",
    x,
    y,
    width,
    height,
    cornerRadius: 0,
    feather: 0,
    gradientAngleDeg: 0,
    invert: false,
    fitCover,
  };
}

function createStaggered3RowPreset(): SceneCompositionPresetDto_Serialize {
  const makeRow = (
    slotKey: string,
    label: string,
    zOrder: number,
    startOffsetMs: number,
    posY: number,
    entryPanX: number,
  ): SceneSlotSpecDto_Serialize => ({
    slotKey,
    label,
    acceptedKinds: ["image", "video"],
    zOrder,
    startOffsetMs,
    fitMode: "contain",
    crop: rectCrop(0, 0.3444, 1, 0.3112, false),
    posX: 0,
    posY,
    scale: 1,
    rotation: 0,
    opacity: 1,
    keyframes: [
      { property: "pan_x", normalizedTime: 0, value: entryPanX, curve: { ...EASE_OUT_BEZIER } },
      { property: "pan_x", normalizedTime: 0.25, value: 0, curve: { ...EASE_OUT_BEZIER } },
      { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
      { property: "opacity", normalizedTime: 0.22, value: 1, curve: { ...EASE_OUT_BEZIER } },
    ],
    effects: [],
  });

  return {
    id: "builtin_scene_staggered_3row_gallery",
    name: "縦3段・左右時間差フェードイン",
    description:
      "3枚の画像・動画を上下3段に並べ、左→右→左へ時間差でスライドしながらフェードインするギャラリー演出",
    isBuiltin: true,
    tags: ["scene", "gallery", "3row", "staggered", "slide", "縦3段", "時間差"],
    defaultDurationMs: 4000,
    slots: [
      makeRow("row_top", "上段（左から登場）", 0, 0, -1 / 3, -0.55),
      makeRow("row_mid", "中段（右から登場）", 1, 350, 0, 0.55),
      makeRow("row_bottom", "下段（左から登場）", 2, 700, 1 / 3, -0.55),
    ],
    overlays: [],
  };
}

function createFilmstrip2UpPreset(): SceneCompositionPresetDto_Serialize {
  return {
    id: "builtin_scene_filmstrip_2up_vertical",
    name: "映画フィルム枠・上下2分割",
    description:
      "上下に35mm映画フィルムのスプロケット穴付きフレームを重ね、中央を仕切り線で分けた2画面シネマ演出",
    isBuiltin: true,
    tags: ["scene", "filmstrip", "2up", "split", "cinema", "映画フィルム", "上下2分割"],
    defaultDurationMs: 4000,
    slots: [
      {
        slotKey: "upper_frame",
        label: "上コマ映像",
        acceptedKinds: ["video", "image"],
        zOrder: 0,
        startOffsetMs: 0,
        fitMode: "contain",
        crop: rectCrop(0, 0.31, 1, 0.38, false),
        posX: 0,
        posY: -0.19,
        scale: 1,
        rotation: 0,
        opacity: 1,
        keyframes: [],
        effects: [],
      },
      {
        slotKey: "lower_frame",
        label: "下コマ映像",
        acceptedKinds: ["video", "image"],
        zOrder: 1,
        startOffsetMs: 0,
        fitMode: "contain",
        crop: rectCrop(0, 0.31, 1, 0.38, false),
        posX: 0,
        posY: 0.19,
        scale: 1,
        rotation: 0,
        opacity: 1,
        keyframes: [],
        effects: [],
      },
    ],
    overlays: [
      {
        kind: "film_strip_frame",
        edge: "top_bottom",
        barRatio: 0.12,
        frameColorHex: "#0d0d0f",
        holeColorHex: "#f2efe9",
        holeCount: 10,
        borderPx: 2,
      },
      {
        kind: "split_divider",
        orientation: "horizontal",
        positions: [0.5],
        thicknessPx: 4,
        colorHex: "#0d0d0f",
      },
    ],
    sceneColorGrade: {
      exposure: 0.02,
      contrast: 0.24,
      highlights: -0.05,
      shadows: -0.1,
      saturation: -0.08,
      temperature: 0.08,
      tint: 0,
    },
  };
}

function createCollage4UpPreset(): SceneCompositionPresetDto_Serialize {
  const makeCard = (
    slotKey: string,
    label: string,
    acceptedKinds: string[],
    zOrder: number,
    startOffsetMs: number,
    posX: number,
    posY: number,
    entryDx: number,
    entryDy: number,
  ): SceneSlotSpecDto_Serialize => ({
    slotKey,
    label,
    acceptedKinds,
    zOrder,
    startOffsetMs,
    fitMode: "cover",
    posX,
    posY,
    scale: 0.48,
    rotation: 0,
    opacity: 1,
    keyframes: [
      {
        property: "pan_x",
        normalizedTime: 0,
        value: posX + entryDx,
        curve: { ...OVERSHOOT_POP_BEZIER },
      },
      { property: "pan_x", normalizedTime: 0.22, value: posX, curve: { ...EASE_OUT_BEZIER } },
      {
        property: "pan_y",
        normalizedTime: 0,
        value: posY + entryDy,
        curve: { ...OVERSHOOT_POP_BEZIER },
      },
      { property: "pan_y", normalizedTime: 0.22, value: posY, curve: { ...EASE_OUT_BEZIER } },
      { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
      { property: "opacity", normalizedTime: 0.18, value: 1, curve: { ...EASE_OUT_BEZIER } },
    ],
    effects: [
      {
        kind: "border",
        enabled: true,
        intensity: 4,
        colorHex: "#ffffff",
        secondary: null,
        params: {},
      },
    ],
  });

  return {
    id: "builtin_scene_collage_4up_overlap",
    name: "4枚重ねコラージュ（画像・動画混在）",
    description:
      "画像・動画を4つの重なりレイヤー（z=0..3）に少しずつ重ねて配置し、時間差で飛び出すコラージュ演出",
    isBuiltin: true,
    tags: ["scene", "collage", "4up", "overlap", "mixed", "コラージュ", "重ね配置"],
    defaultDurationMs: 4000,
    slots: [
      makeCard(
        "card_tl",
        "左上カード（画像/動画）",
        ["image", "video"],
        0,
        0,
        -0.21,
        -0.19,
        -0.18,
        -0.12,
      ),
      makeCard(
        "card_tr",
        "右上カード（動画/画像）",
        ["video", "image"],
        1,
        250,
        0.2,
        -0.17,
        0.18,
        -0.12,
      ),
      makeCard(
        "card_bl",
        "左下カード（動画/画像）",
        ["video", "image"],
        2,
        500,
        -0.19,
        0.2,
        -0.18,
        0.12,
      ),
      makeCard("card_br", "右下カード（画像/動画/3D）", ["any"], 3, 750, 0.21, 0.18, 0.18, 0.12),
    ],
    overlays: [],
  };
}

function createCinemascopeDramaticPreset(): SceneCompositionPresetDto_Serialize {
  return {
    id: "builtin_scene_cinemascope_dramatic",
    name: "シネマスコープ劇的演出（2.35:1黒帯＋既定字幕）",
    description:
      "2.35:1の上下シネマ黒帯・高コントラストな映画調グレード・細字シネマ字幕既定スタイルをまとめた1画面演出",
    isBuiltin: true,
    tags: ["scene", "cinemascope", "letterbox", "subtitle", "dramatic", "シネマ黒帯", "映画調"],
    defaultDurationMs: 5000,
    slots: [
      {
        slotKey: "hero_main",
        label: "メイン映像",
        acceptedKinds: ["video", "image", "model3d"],
        zOrder: 0,
        startOffsetMs: 0,
        fitMode: "cover",
        posX: 0,
        posY: 0,
        scale: 1,
        rotation: 0,
        opacity: 1,
        keyframes: [],
        effects: [],
      },
    ],
    overlays: [
      {
        kind: "cinema_letterbox",
        aspectRatio: 2.35,
        colorHex: "#000000",
        opacity: 1,
      },
    ],
    sceneColorGrade: {
      exposure: 0,
      contrast: 0.28,
      highlights: -0.06,
      shadows: -0.14,
      saturation: -0.1,
      temperature: 0.12,
      tint: -0.02,
    },
    subtitleDefault: {
      fontFamily: "Noto Serif JP",
      fontSize: 34,
      fontWeight: 300,
      colorHex: "#f5f2eb",
      outlineColorHex: "#0d0d0d",
      outlineWidth: 1,
      backgroundHex: "#000000",
      backgroundOpacity: 0,
      position: "bottom",
      offsetX: 0,
      offsetY: -0.04,
      letterSpacing: 2.5,
      animation: "fade",
    },
  };
}

export function getBuiltinSceneCompositionPresets(): SceneCompositionPresetDto_Serialize[] {
  return [
    createStaggered3RowPreset(),
    createFilmstrip2UpPreset(),
    createCollage4UpPreset(),
    createCinemascopeDramaticPreset(),
  ];
}

export function isBuiltinSceneCompositionPresetId(id: string): boolean {
  return getBuiltinSceneCompositionPresets().some((preset) => preset.id === id);
}

export function cloneSceneCompositionPreset(
  preset: SceneCompositionPresetDto_Serialize,
): SceneCompositionPresetDto_Serialize {
  return JSON.parse(JSON.stringify(preset)) as SceneCompositionPresetDto_Serialize;
}

export function slugifyScenePresetId(name: string, prefix = "scene_custom"): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const suffix = ascii ? ascii.slice(0, 32) : Date.now().toString(36);
  return `${prefix}_${suffix}`;
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function normalizeSlotForSerialize(
  slot: SceneSlotSpecDto_Deserialize | SceneSlotSpecDto_Serialize,
  index: number,
): SceneSlotSpecDto_Serialize {
  const slotKey = slot.slotKey.trim() || `slot_${index + 1}`;
  const label = slot.label.trim() || `スロット ${index + 1}`;
  const acceptedKinds =
    slot.acceptedKinds && slot.acceptedKinds.length > 0 ? [...slot.acceptedKinds] : ["any"];
  return {
    slotKey,
    label,
    acceptedKinds,
    zOrder: Math.max(0, Math.round(finiteOr(slot.zOrder, index))),
    startOffsetMs: Math.max(0, Math.round(finiteOr(slot.startOffsetMs, 0))),
    ...(slot.durationMs != null ? { durationMs: Math.max(100, Math.round(slot.durationMs)) } : {}),
    ...(slot.fitMode ? { fitMode: slot.fitMode } : {}),
    ...(slot.crop
      ? {
          crop: {
            shape: slot.crop.shape,
            ...(slot.crop.aspectRatio ? { aspectRatio: slot.crop.aspectRatio } : {}),
            x: finiteOr(slot.crop.x, 0),
            y: finiteOr(slot.crop.y, 0),
            width: Math.max(0.05, Math.min(1, finiteOr(slot.crop.width, 1))),
            height: Math.max(0.05, Math.min(1, finiteOr(slot.crop.height, 1))),
            cornerRadius: finiteOr(slot.crop.cornerRadius, 0),
            feather: finiteOr(slot.crop.feather, 0),
            gradientAngleDeg: finiteOr(slot.crop.gradientAngleDeg, 0),
            invert: Boolean(slot.crop.invert),
            fitCover: Boolean(slot.crop.fitCover),
          },
        }
      : {}),
    ...(slot.blendMode ? { blendMode: slot.blendMode } : {}),
    posX: finiteOr(slot.posX, 0),
    posY: finiteOr(slot.posY, 0),
    scale: Math.max(0.1, Math.min(10, finiteOr(slot.scale, 1))),
    rotation: finiteOr(slot.rotation, 0),
    opacity: Math.max(0, Math.min(1, finiteOr(slot.opacity, 1))),
    keyframes: (slot.keyframes ?? []).map((kf) => ({
      property: kf.property,
      normalizedTime: Math.max(0, Math.min(1, finiteOr(kf.normalizedTime, 0))),
      value: finiteOr(kf.value, 0),
      ...(kf.curve
        ? {
            curve: {
              x1: finiteOr(kf.curve.x1, 0.42),
              y1: finiteOr(kf.curve.y1, 0),
              x2: finiteOr(kf.curve.x2, 0.58),
              y2: finiteOr(kf.curve.y2, 1),
            },
          }
        : {}),
    })),
    ...(slot.colorGrade ? { colorGrade: { ...slot.colorGrade } } : {}),
    effects: (slot.effects ?? []).map((fx) => ({
      kind: fx.kind,
      enabled: fx.enabled ?? true,
      intensity: finiteOr(fx.intensity, 0),
      ...(fx.colorHex ? { colorHex: fx.colorHex } : {}),
      secondary: fx.secondary ?? null,
      params: fx.params ? ({ ...fx.params } as Record<string, PresetParamValueDto_Serialize>) : {},
    })),
    ...(slot.transitionIn ? { transitionIn: slot.transitionIn } : {}),
    ...(slot.transitionDurationMs != null
      ? { transitionDurationMs: Math.max(1, Math.round(slot.transitionDurationMs)) }
      : {}),
  };
}

export function validateSceneCompositionPreset(
  preset: SceneCompositionPresetDto_Deserialize | SceneCompositionPresetDto_Serialize,
): string | null {
  const id = preset.id.trim();
  if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    return "プリセットIDは半角英数字・ハイフン・アンダースコア（64文字以内）で指定してください";
  }
  if (!preset.name.trim()) {
    return "プリセット名を入力してください";
  }
  if (!Number.isFinite(preset.defaultDurationMs) || preset.defaultDurationMs < 100) {
    return "既定の尺は 0.1 秒以上で指定してください";
  }
  if (!preset.slots || preset.slots.length === 0) {
    return "スロットを1つ以上追加してください";
  }
  const keys = new Set<string>();
  for (const slot of preset.slots) {
    const key = slot.slotKey.trim();
    if (!key) return "スロットキーが空の項目があります";
    if (keys.has(key)) return `スロットキーが重複しています: ${key}`;
    keys.add(key);
    if (!slot.label.trim()) return `スロット「${key}」のラベルを入力してください`;
    if (slot.durationMs == null && slot.startOffsetMs >= preset.defaultDurationMs) {
      return `スロット「${slot.label}」の開始時間差（${slot.startOffsetMs}ms）はシーン全体の尺より短くしてください`;
    }
  }
  return null;
}

export function normalizePresetForSave(
  preset: SceneCompositionPresetDto_Deserialize,
): SceneCompositionPresetDto_Serialize {
  return {
    id: preset.id.trim(),
    name: preset.name.trim(),
    description: (preset.description ?? "").trim(),
    isBuiltin: false,
    tags: [...(preset.tags ?? ["scene", "custom"])],
    defaultDurationMs: Math.max(100, Math.round(preset.defaultDurationMs)),
    slots: preset.slots.map((slot, index) => normalizeSlotForSerialize(slot, index)),
    overlays: (preset.overlays ?? []).map((ov) => ({ ...ov })),
    ...(preset.sceneColorGrade ? { sceneColorGrade: { ...preset.sceneColorGrade } } : {}),
    ...(preset.subtitleDefault ? { subtitleDefault: { ...preset.subtitleDefault } } : {}),
  };
}

export function computeSlotPreviewRect(
  slot: Pick<SceneSlotSpecDto_Serialize, "posX" | "posY" | "scale" | "crop">,
): SlotPreviewRect {
  const scale = Math.max(0.1, Math.min(2.5, finiteOr(slot.scale, 1)));
  const cropW = slot.crop ? Math.max(0.05, Math.min(1, finiteOr(slot.crop.width, 1))) : 1;
  const cropH = slot.crop ? Math.max(0.05, Math.min(1, finiteOr(slot.crop.height, 1))) : 1;
  const width = Math.min(1, Math.max(0.08, cropW * scale));
  const height = Math.min(1, Math.max(0.08, cropH * scale));
  const centerX = 0.5 + finiteOr(slot.posX, 0);
  const centerY = 0.5 + finiteOr(slot.posY, 0);
  return {
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  };
}

export function detectSlotEntranceKind(
  slot: SceneSlotSpecDto_Serialize,
): SlotEntranceAnimationKind {
  const kfs = slot.keyframes ?? [];
  if (kfs.length === 0) return "none";

  const firstPanX = kfs.find(
    (kf) => kf.property === "pan_x" && finiteOr(kf.normalizedTime, 1) <= 0.05,
  );
  const firstPanY = kfs.find(
    (kf) => kf.property === "pan_y" && finiteOr(kf.normalizedTime, 1) <= 0.05,
  );
  const firstZoom = kfs.find(
    (kf) => kf.property === "zoom" && finiteOr(kf.normalizedTime, 1) <= 0.05,
  );
  const firstOpacity = kfs.find(
    (kf) => kf.property === "opacity" && finiteOr(kf.normalizedTime, 1) <= 0.05,
  );
  const targetX = finiteOr(slot.posX, 0);
  const targetY = finiteOr(slot.posY, 0);
  const targetScale = finiteOr(slot.scale, 1);

  if (firstZoom && finiteOr(firstZoom.value, targetScale) < targetScale - 0.05) {
    return "pop_in";
  }
  if (
    firstPanX &&
    firstPanY &&
    Math.abs(finiteOr(firstPanX.value, targetX) - targetX) > 0.04 &&
    Math.abs(finiteOr(firstPanY.value, targetY) - targetY) > 0.04
  ) {
    return "pop_in";
  }
  if (firstPanX && Math.abs(finiteOr(firstPanX.value, targetX) - targetX) > 0.04) {
    return finiteOr(firstPanX.value, targetX) < targetX ? "from_left" : "from_right";
  }
  if (firstPanY && finiteOr(firstPanY.value, targetY) > targetY + 0.04) {
    return "from_bottom";
  }
  if (firstOpacity && finiteOr(firstOpacity.value, 1) < 0.9) {
    return "fade_in";
  }
  return "none";
}

export function formatSlotEntranceArrow(kind: SlotEntranceAnimationKind): string {
  switch (kind) {
    case "from_left":
      return "→";
    case "from_right":
      return "←";
    case "from_bottom":
      return "↑";
    case "fade_in":
      return "○";
    case "pop_in":
      return "✦";
    default:
      return "";
  }
}

export function formatSlotEntranceLabelJa(kind: SlotEntranceAnimationKind): string {
  switch (kind) {
    case "from_left":
      return "左からスライド";
    case "from_right":
      return "右からスライド";
    case "from_bottom":
      return "下からスライド";
    case "fade_in":
      return "フェードイン";
    case "pop_in":
      return "ポップ登場";
    default:
      return "なし";
  }
}

export function buildSlotEntranceKeyframes(
  kind: SlotEntranceAnimationKind,
  posX: number,
  posY: number,
  scale: number,
): PresetKeyframeTemplateDto_Serialize[] {
  switch (kind) {
    case "from_left":
      return [
        { property: "pan_x", normalizedTime: 0, value: posX - 0.55, curve: { ...EASE_OUT_BEZIER } },
        { property: "pan_x", normalizedTime: 0.25, value: posX, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0.22, value: 1, curve: { ...EASE_OUT_BEZIER } },
      ];
    case "from_right":
      return [
        { property: "pan_x", normalizedTime: 0, value: posX + 0.55, curve: { ...EASE_OUT_BEZIER } },
        { property: "pan_x", normalizedTime: 0.25, value: posX, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0.22, value: 1, curve: { ...EASE_OUT_BEZIER } },
      ];
    case "from_bottom":
      return [
        { property: "pan_y", normalizedTime: 0, value: posY + 0.45, curve: { ...EASE_OUT_BEZIER } },
        { property: "pan_y", normalizedTime: 0.25, value: posY, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0.22, value: 1, curve: { ...EASE_OUT_BEZIER } },
      ];
    case "fade_in":
      return [
        { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0.24, value: 1, curve: { ...EASE_OUT_BEZIER } },
      ];
    case "pop_in":
      return [
        {
          property: "zoom",
          normalizedTime: 0,
          value: Math.max(0.15, Number((scale * 0.72).toFixed(2))),
          curve: { ...OVERSHOOT_POP_BEZIER },
        },
        { property: "zoom", normalizedTime: 0.24, value: scale, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0, value: 0, curve: { ...EASE_OUT_BEZIER } },
        { property: "opacity", normalizedTime: 0.2, value: 1, curve: { ...EASE_OUT_BEZIER } },
      ];
    default:
      return [];
  }
}

export function templateToSubtitleStyleDto(tpl: PresetSubtitleTemplateDto): SubtitleStyleDto {
  const position: SubtitlePositionDto =
    tpl.position === "top" || tpl.position === "center" || tpl.position === "bottom"
      ? tpl.position
      : "bottom";
  const animation: SubtitleAnimationDto =
    tpl.animation === "fade" ||
    tpl.animation === "slide_up" ||
    tpl.animation === "pop" ||
    tpl.animation === "typewriter"
      ? tpl.animation
      : "none";
  return {
    fontFamily: tpl.fontFamily,
    fontSize: Math.max(8, Math.round(tpl.fontSize)),
    fontWeight: Math.max(100, Math.min(900, Math.round(tpl.fontWeight))),
    colorHex: tpl.colorHex,
    outlineColorHex: tpl.outlineColorHex,
    outlineWidth: finiteOr(tpl.outlineWidth, 2),
    backgroundHex: tpl.backgroundHex,
    backgroundOpacity: finiteOr(tpl.backgroundOpacity, 0.45),
    position,
    offsetX: finiteOr(tpl.offsetX, 0),
    offsetY: finiteOr(tpl.offsetY, 0),
    letterSpacing: finiteOr(tpl.letterSpacing, 0),
    animation,
  };
}

export function listAvailableSubtitleDefaultPresets(
  scenePresets: readonly SceneCompositionPresetDto_Serialize[],
): SubtitleDefaultPresetOption[] {
  const options: SubtitleDefaultPresetOption[] = [];
  const seen = new Set<string>();

  for (const preset of listAllPresetsFromState()) {
    if (!preset.subtitle_style) continue;
    seen.add(preset.id);
    const sub = preset.subtitle_style;
    options.push({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      sourceKind: "subtitle_preset",
      style: templateToSubtitleStyleDto({
        fontFamily: sub.font_family,
        fontSize: sub.font_size,
        fontWeight: sub.font_weight,
        colorHex: sub.color_hex,
        outlineColorHex: sub.outline_color_hex,
        outlineWidth: sub.outline_width,
        backgroundHex: sub.background_hex,
        backgroundOpacity: sub.background_opacity,
        position: sub.position,
        offsetX: sub.offset_x,
        offsetY: sub.offset_y,
        letterSpacing: sub.letter_spacing,
        animation: sub.animation,
      }),
    });
  }

  for (const scenePreset of scenePresets) {
    if (!scenePreset.subtitleDefault || seen.has(scenePreset.id)) continue;
    seen.add(scenePreset.id);
    options.push({
      id: scenePreset.id,
      name: `${scenePreset.name}（シーン既定）`,
      description: scenePreset.description,
      sourceKind: "scene_preset",
      style: templateToSubtitleStyleDto(scenePreset.subtitleDefault),
    });
  }

  return options;
}

let memoryFallbackCustomPresets: SceneCompositionPresetDto_Serialize[] = [];

function hasWorkingLocalStorage(): boolean {
  try {
    return (
      typeof globalThis.localStorage !== "undefined" &&
      typeof globalThis.localStorage.getItem === "function" &&
      typeof globalThis.localStorage.setItem === "function"
    );
  } catch {
    return false;
  }
}

function readBrowserCustomScenePresets(): SceneCompositionPresetDto_Serialize[] {
  if (!hasWorkingLocalStorage()) {
    return memoryFallbackCustomPresets.map(cloneSceneCompositionPreset);
  }
  try {
    const raw = globalThis.localStorage.getItem(SCENE_PRESETS_STORAGE_KEY);
    if (!raw) return memoryFallbackCustomPresets.map(cloneSceneCompositionPreset);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: SceneCompositionPresetDto_Serialize[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as SceneCompositionPresetDto_Deserialize;
      if (
        typeof candidate.id !== "string" ||
        typeof candidate.name !== "string" ||
        !Array.isArray(candidate.slots)
      ) {
        continue;
      }
      if (isBuiltinSceneCompositionPresetId(candidate.id)) continue;
      const normalized = normalizePresetForSave(candidate);
      if (!validateSceneCompositionPreset(normalized)) {
        valid.push(normalized);
      }
    }
    valid.sort((a, b) => a.id.localeCompare(b.id));
    memoryFallbackCustomPresets = valid.map(cloneSceneCompositionPreset);
    return valid;
  } catch {
    return memoryFallbackCustomPresets.map(cloneSceneCompositionPreset);
  }
}

function writeBrowserCustomScenePresets(
  presets: readonly SceneCompositionPresetDto_Serialize[],
): void {
  memoryFallbackCustomPresets = presets.map(cloneSceneCompositionPreset);
  if (!hasWorkingLocalStorage()) {
    return;
  }
  try {
    globalThis.localStorage.setItem(SCENE_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota or private mode errors cleanly
  }
}

export function clearBrowserCustomScenePresetsStorage(): void {
  memoryFallbackCustomPresets = [];
  if (!hasWorkingLocalStorage()) {
    return;
  }
  try {
    globalThis.localStorage.removeItem(SCENE_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

function isNeutralAdjustment(adj: ClipColorAdjustmentDto | undefined | null): boolean {
  if (!adj) return true;
  return (
    Math.abs(finiteOr(adj.exposure, 0)) < 1e-4 &&
    Math.abs(finiteOr(adj.contrast, 0)) < 1e-4 &&
    Math.abs(finiteOr(adj.highlights, 0)) < 1e-4 &&
    Math.abs(finiteOr(adj.shadows, 0)) < 1e-4 &&
    Math.abs(finiteOr(adj.saturation, 0)) < 1e-4 &&
    Math.abs(finiteOr(adj.temperature, 0)) < 1e-4 &&
    Math.abs(finiteOr(adj.tint, 0)) < 1e-4
  );
}

function clipAdjustmentToTemplate(adj: ClipColorAdjustmentDto): PresetColorTemplateDto {
  return {
    exposure: finiteOr(adj.exposure, 0),
    contrast: finiteOr(adj.contrast, 0),
    highlights: finiteOr(adj.highlights, 0),
    shadows: finiteOr(adj.shadows, 0),
    saturation: finiteOr(adj.saturation, 0),
    temperature: finiteOr(adj.temperature, 0),
    tint: finiteOr(adj.tint, 0),
  };
}

function templateToClipAdjustment(tpl: PresetColorTemplateDto | undefined): ClipColorAdjustmentDto {
  return {
    exposure: finiteOr(tpl?.exposure, 0),
    contrast: finiteOr(tpl?.contrast, 0),
    highlights: finiteOr(tpl?.highlights, 0),
    shadows: finiteOr(tpl?.shadows, 0),
    saturation: finiteOr(tpl?.saturation, 0),
    temperature: finiteOr(tpl?.temperature, 0),
    tint: finiteOr(tpl?.tint, 0),
  };
}

function subtitleStyleToTemplate(style: SubtitleStyleDto): PresetSubtitleTemplateDto {
  return {
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    colorHex: style.colorHex,
    outlineColorHex: style.outlineColorHex,
    outlineWidth: finiteOr(style.outlineWidth, 2),
    backgroundHex: style.backgroundHex,
    backgroundOpacity: finiteOr(style.backgroundOpacity, 0.45),
    position: style.position,
    offsetX: finiteOr(style.offsetX, 0),
    offsetY: finiteOr(style.offsetY, 0),
    letterSpacing: finiteOr(style.letterSpacing, 0),
    animation: style.animation,
  };
}

function isStillImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|avif|bmp|gif|tiff?|psd)$/i.test(path);
}

function isModel3dPath(path: string): boolean {
  return /\.(glb|gltf|obj|fbx|stl|usdz)$/i.test(path);
}

function mapKeyframeProperty(prop: string): KeyframePropertyDto | null {
  switch (prop) {
    case "zoom":
    case "pan_x":
    case "pan_y":
    case "rotation":
    case "opacity":
    case "crop_x":
    case "crop_y":
    case "crop_width":
    case "crop_height":
    case "blur_radius":
      return prop;
    default:
      return null;
  }
}

function mapBlendMode(mode: string | undefined): TimelineBlendModeDto | undefined {
  switch (mode?.trim().toLowerCase()) {
    case "multiply":
    case "screen":
    case "add":
    case "overlay":
    case "darken":
    case "lighten":
      return mode.trim().toLowerCase() as TimelineBlendModeDto;
    case "addition":
      return "add";
    default:
      return undefined;
  }
}

function mapEffectKind(kind: string): EffectKindDto | null {
  switch (kind) {
    case "blur":
    case "gaussian_blur":
      return "gaussian_blur";
    case "glow":
    case "drop_shadow":
    case "border":
    case "vignette":
    case "speed":
    case "chroma_key":
      return kind;
    default:
      return null;
  }
}

function bezierToEasing(curve: CubicBezierCurveDto | null | undefined): EasingKindDto {
  if (!curve) return "ease_out";
  const x1 = finiteOr(curve.x1, 0.42);
  const y1 = finiteOr(curve.y1, 0);
  const x2 = finiteOr(curve.x2, 0.58);
  const y2 = finiteOr(curve.y2, 1);
  if (Math.abs(x1 - y1) < 0.05 && Math.abs(x2 - y2) < 0.05) {
    return "linear";
  }
  if (x1 >= 0.35 && x2 <= 0.65) return "ease_in_out";
  if (x1 >= 0.35) return "ease_in";
  return "ease_out";
}

function computeTimelineTotalDuration(tracks: readonly TimelineTrackDto_Serialize[]): number {
  let maxMs = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      maxMs = Math.max(maxMs, clip.startMs + clip.durationMs);
    }
    for (const cue of track.subtitleCues) {
      maxMs = Math.max(maxMs, cue.endMs);
    }
  }
  return maxMs;
}

export function createBrowserScenePresetsClient(): ScenePresetsClient {
  const listAll = (): SceneCompositionPresetDto_Serialize[] => [
    ...getBuiltinSceneCompositionPresets(),
    ...readBrowserCustomScenePresets(),
  ];

  const resolvePreset = (idOrName: string): SceneCompositionPresetDto_Serialize => {
    const query = idOrName.trim();
    const all = listAll();
    const found =
      all.find((p) => p.id === query) ??
      all.find((p) => p.name.trim() === query) ??
      all.find((p) => p.name.trim().toLowerCase() === query.toLowerCase());
    if (!found) {
      throw new Error(`シーン構成プリセットが見つかりません: ${idOrName}`);
    }
    return cloneSceneCompositionPreset(found);
  };

  return {
    mode: "browser",

    async listSceneCompositionPresets() {
      return listAll();
    },

    async saveSceneCompositionPreset(preset) {
      const normalized = normalizePresetForSave(preset);
      const validationError = validateSceneCompositionPreset(normalized);
      if (validationError) {
        throw new Error(validationError);
      }
      if (isBuiltinSceneCompositionPresetId(normalized.id)) {
        throw new Error("標準シーンプリセットは上書きできません。別名IDで保存してください。");
      }
      const existing = readBrowserCustomScenePresets().filter((p) => p.id !== normalized.id);
      existing.push(normalized);
      existing.sort((a, b) => a.id.localeCompare(b.id));
      writeBrowserCustomScenePresets(existing);
      return cloneSceneCompositionPreset(normalized);
    },

    async deleteSceneCompositionPreset(id) {
      if (isBuiltinSceneCompositionPresetId(id)) {
        throw new Error("標準シーンプリセットは削除できません。");
      }
      const existing = readBrowserCustomScenePresets();
      const next = existing.filter((p) => p.id !== id);
      if (next.length === existing.length) {
        throw new Error(`シーン構成プリセットが見つかりません: ${id}`);
      }
      writeBrowserCustomScenePresets(next);
    },

    async captureTimelineRangeAsScenePreset(input, fallbackTimeline) {
      if (input.endMs <= input.startMs) {
        throw new Error("終了時刻は開始時刻より大きくしてください。");
      }
      const bridge = getActiveStudioSessionBridge();
      const timeline = fallbackTimeline ?? (await bridge?.getTimeline()) ?? null;
      if (!timeline) {
        throw new Error("アクティブなタイムラインが見つかりません。");
      }

      const sceneDurationMs = Math.max(100, Math.round(input.endMs - input.startMs));
      const slots: SceneSlotSpecDto_Serialize[] = [];
      let videoZ = 0;

      for (const track of timeline.tracks) {
        if (track.kind !== "video" || !track.visible || track.muted) continue;
        const overlapping = track.clips
          .filter(
            (clip) => clip.startMs < input.endMs && clip.startMs + clip.durationMs > input.startMs,
          )
          .slice()
          .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
        if (overlapping.length === 0) continue;

        for (const clip of overlapping) {
          const clippedStart = Math.max(clip.startMs, input.startMs);
          const clippedEnd = Math.min(clip.startMs + clip.durationMs, input.endMs);
          const startOffsetMs = Math.max(0, Math.round(clippedStart - input.startMs));
          const durationMs = Math.max(100, Math.round(clippedEnd - clippedStart));
          const slotIndex = slots.length + 1;

          const is3d = Boolean(clip.model3d) || isModel3dPath(clip.sourcePath);
          const acceptedKinds = is3d
            ? ["model3d"]
            : isStillImagePath(clip.sourcePath)
              ? ["image", "video"]
              : ["video", "image"];

          const tr = clip.transform;
          const cropX = finiteOr(tr.cropX, 0);
          const cropY = finiteOr(tr.cropY, 0);
          const cropW = finiteOr(tr.cropWidth, 1);
          const cropH = finiteOr(tr.cropHeight, 1);
          const hasCrop = cropX > 1e-4 || cropY > 1e-4 || cropW < 0.9999 || cropH < 0.9999;

          const span = Math.max(1, clip.durationMs);
          const keyframes = (clip.keyframes ?? []).map((kf) => ({
            property: kf.property,
            normalizedTime: Math.max(0, Math.min(1, kf.timeMs / span)),
            value: finiteOr(kf.value, 0),
            curve: { ...EASE_OUT_BEZIER },
          }));

          const colorGrade = isNeutralAdjustment(clip.adjustment)
            ? undefined
            : clipAdjustmentToTemplate(clip.adjustment);

          const effects = (clip.effects ?? []).map((fx) => ({
            kind: fx.kind,
            enabled: fx.enabled,
            intensity: finiteOr(fx.intensity, 0),
            ...(fx.colorHex ? { colorHex: fx.colorHex } : {}),
            secondary: fx.secondary ?? null,
            params: {},
          }));

          slots.push({
            slotKey: `slot_${slotIndex}`,
            label: clip.name || `スロット ${slotIndex}`,
            acceptedKinds,
            zOrder: videoZ,
            startOffsetMs,
            durationMs,
            ...(hasCrop ? { crop: rectCrop(cropX, cropY, cropW, cropH, false) } : {}),
            ...(clip.blendMode && clip.blendMode !== "normal" ? { blendMode: clip.blendMode } : {}),
            posX: finiteOr(tr.panX, 0),
            posY: finiteOr(tr.panY, 0),
            scale: finiteOr(tr.zoom, 1),
            rotation: finiteOr(tr.rotationDeg, 0),
            opacity: finiteOr(tr.opacity, 1),
            keyframes,
            ...(colorGrade ? { colorGrade } : {}),
            effects,
            ...(clip.transitionIn
              ? {
                  transitionIn: clip.transitionIn.kind,
                  transitionDurationMs: clip.transitionIn.durationMs,
                }
              : {}),
          });
        }
        videoZ += 1;
      }

      if (slots.length === 0) {
        throw new Error(
          `指定区間（${(input.startMs / 1000).toFixed(1)}s〜${(input.endMs / 1000).toFixed(1)}s）に表示中の映像クリップがありません。`,
        );
      }

      const adjClip = (timeline.adjustmentClips ?? []).find(
        (adj) =>
          adj.enabled &&
          adj.startMs < input.endMs &&
          adj.startMs + adj.durationMs > input.startMs &&
          !isNeutralAdjustment(adj.colorAdjustment),
      );
      const sceneColorGrade = adjClip?.colorAdjustment
        ? clipAdjustmentToTemplate(adjClip.colorAdjustment)
        : undefined;

      let subtitleDefault: PresetSubtitleTemplateDto | undefined;
      for (const track of timeline.tracks) {
        if (track.kind !== "subtitle" || !track.visible || track.muted) continue;
        if (track.defaultSubtitleStyle) {
          subtitleDefault = subtitleStyleToTemplate(track.defaultSubtitleStyle);
          break;
        }
        const cue = track.subtitleCues.find(
          (c) => c.startMs < input.endMs && c.endMs > input.startMs,
        );
        if (cue) {
          subtitleDefault = subtitleStyleToTemplate(cue.style);
          break;
        }
      }

      return this.saveSceneCompositionPreset({
        id: input.id.trim() || slugifyScenePresetId(input.name),
        name: input.name.trim(),
        description: input.description?.trim() ?? "",
        isBuiltin: false,
        tags: input.tags && input.tags.length > 0 ? [...input.tags] : ["scene", "captured"],
        defaultDurationMs: sceneDurationMs,
        slots,
        overlays: [],
        sceneColorGrade: sceneColorGrade ?? null,
        subtitleDefault: subtitleDefault ?? null,
      });
    },

    async applySceneCompositionPreset(input, fallbackContext) {
      const preset = resolvePreset(input.presetId);
      if (!input.mediaAssetIds || input.mediaAssetIds.length === 0) {
        throw new Error("スロットへ割り当てるメディア素材を1件以上選択してください。");
      }

      const bridge = getActiveStudioSessionBridge();
      const project = await bridge?.getProject();
      const baseTimeline = fallbackContext?.timeline ?? (await bridge?.getTimeline()) ?? null;
      if (!baseTimeline) {
        throw new Error("アクティブなタイムラインが見つかりません。");
      }

      const mediaPool = fallbackContext?.mediaPool ?? project?.mediaPool ?? [];
      const mediaMap = new Map(mediaPool.map((item) => [item.id, item]));
      const resolvedMedia = input.mediaAssetIds.map((assetId, idx) => {
        const found = mediaMap.get(assetId);
        if (found) return found;
        return {
          id: assetId,
          name: assetId.split(/[\\/]/).pop() || `素材 ${idx + 1}`,
          path: assetId,
          kind: isStillImagePath(assetId) ? "image" : "video",
          width: 1920,
          height: 1080,
          durationMs: 5000,
          fps: 30,
          waveformPeaks: [],
          fileSizeBytes: 0,
          thumbnailUri: "",
        } satisfies MediaAssetDto_Serialize;
      });

      const nextTimeline: TimelineSnapshotDto_Serialize = JSON.parse(
        JSON.stringify(baseTimeline),
      ) as TimelineSnapshotDto_Serialize;
      const sceneDurationMs = Math.max(
        100,
        Math.round(input.durationMs ?? preset.defaultDurationMs),
      );
      const insertAtMs = Math.max(0, Math.round(input.insertAtMs));

      const distinctZOrders = Array.from(new Set(preset.slots.map((s) => s.zOrder))).sort(
        (a, b) => a - b,
      );
      const existingVideoTrackIds = nextTimeline.tracks
        .filter((t) => t.kind === "video")
        .map((t) => t.id);

      const createdTrackIds: string[] = [];
      const zToTrackId = new Map<number, string>();
      distinctZOrders.forEach((z, idx) => {
        const existingId = existingVideoTrackIds[idx];
        if (existingId) {
          zToTrackId.set(z, existingId);
          return;
        }
        const trackNum = nextTimeline.tracks.filter((t) => t.kind === "video").length + 1;
        const newId = `track_v${trackNum}_scene_${Date.now().toString(36)}_${idx}`;
        const newTrack: TimelineTrackDto_Serialize = {
          id: newId,
          name: `映像 V${trackNum}`,
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [],
        };
        nextTimeline.tracks.push(newTrack);
        createdTrackIds.push(newId);
        zToTrackId.set(z, newId);
      });

      const createdClipIds: string[] = [];
      const nowSuffix = Date.now().toString(36);
      preset.slots.forEach((slot, slotIdx) => {
        const media = resolvedMedia[slotIdx % resolvedMedia.length];
        const trackId = zToTrackId.get(slot.zOrder);
        const track = nextTimeline.tracks.find((t) => t.id === trackId);
        if (!track) return;

        const clipStartMs = insertAtMs + Math.max(0, Math.round(slot.startOffsetMs));
        const clipDurationMs = Math.max(
          100,
          Math.round(slot.durationMs ?? Math.max(100, sceneDurationMs - slot.startOffsetMs)),
        );
        const clipId = `clip_scene_${slot.slotKey}_${nowSuffix}_${slotIdx}`;
        const keyframes: KeyframeSpecDto[] = [];
        for (let k = 0; k < slot.keyframes.length; k += 1) {
          const kf = slot.keyframes[k];
          const prop = mapKeyframeProperty(kf.property);
          if (!prop) continue;
          keyframes.push({
            id: `kf_${clipId}_${k}`,
            timeMs: Math.round(
              Math.max(0, Math.min(1, finiteOr(kf.normalizedTime, 0))) * clipDurationMs,
            ),
            property: prop,
            value: finiteOr(kf.value, 0),
            easing: bezierToEasing(kf.curve),
          });
        }
        const effects: EffectSpecDto_Serialize[] = [];
        for (let e = 0; e < slot.effects.length; e += 1) {
          const fx = slot.effects[e];
          const kind = mapEffectKind(fx.kind);
          if (!kind) continue;
          effects.push({
            id: `fx_${clipId}_${e}`,
            kind,
            enabled: fx.enabled,
            intensity: finiteOr(fx.intensity, 0),
            colorHex: fx.colorHex ?? null,
            secondary: fx.secondary ?? null,
          });
        }

        const clip: TimelineClipDto_Serialize = {
          id: clipId,
          name: `${slot.label} · ${media.name}`,
          sourcePath: media.path,
          startMs: clipStartMs,
          durationMs: clipDurationMs,
          sourceInMs: 0,
          transform: {
            zoom: finiteOr(slot.scale, 1),
            panX: finiteOr(slot.posX, 0),
            panY: finiteOr(slot.posY, 0),
            rotationDeg: finiteOr(slot.rotation, 0),
            opacity: finiteOr(slot.opacity, 1),
            cropX: slot.crop ? finiteOr(slot.crop.x, 0) : 0,
            cropY: slot.crop ? finiteOr(slot.crop.y, 0) : 0,
            cropWidth: slot.crop ? finiteOr(slot.crop.width, 1) : 1,
            cropHeight: slot.crop ? finiteOr(slot.crop.height, 1) : 1,
          },
          adjustment: templateToClipAdjustment(slot.colorGrade),
          transitionIn:
            slot.transitionIn === "fade" ||
            slot.transitionIn === "slide" ||
            slot.transitionIn === "cross_dissolve"
              ? {
                  kind: slot.transitionIn,
                  durationMs: slot.transitionDurationMs ?? 400,
                }
              : null,
          keyframes,
          effects,
          volumeDb: 0,
          muted: false,
          ...(mapBlendMode(slot.blendMode) ? { blendMode: mapBlendMode(slot.blendMode) } : {}),
        };
        track.clips.push(clip);
        track.clips.sort((a, b) => a.startMs - b.startMs);
        createdClipIds.push(clipId);
      });

      let overlayAssetPath: string | undefined;
      if (preset.overlays.length > 0) {
        const trackNum = nextTimeline.tracks.filter((t) => t.kind === "video").length + 1;
        const overlayTrackId = `track_v${trackNum}_overlay_${nowSuffix}`;
        overlayAssetPath = `scene-overlay://${preset.id}.png`;
        const overlayClipId = `clip_overlay_${preset.id}_${nowSuffix}`;
        nextTimeline.tracks.push({
          id: overlayTrackId,
          name: `装飾フレーム (V${trackNum})`,
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [
            {
              id: overlayClipId,
              name: `${preset.name} 装飾オーバーレイ`,
              sourcePath: overlayAssetPath,
              startMs: insertAtMs,
              durationMs: sceneDurationMs,
              sourceInMs: 0,
              transform: {
                zoom: 1,
                panX: 0,
                panY: 0,
                rotationDeg: 0,
                opacity: 1,
                cropX: 0,
                cropY: 0,
                cropWidth: 1,
                cropHeight: 1,
              },
              adjustment: templateToClipAdjustment(undefined),
              transitionIn: null,
              keyframes: [],
              effects: [],
              volumeDb: 0,
              muted: true,
            },
          ],
          subtitleCues: [],
        });
        createdTrackIds.push(overlayTrackId);
        createdClipIds.push(overlayClipId);
      }

      let adjustmentClipId: string | undefined;
      if (preset.sceneColorGrade) {
        adjustmentClipId = `adj_scene_${preset.id}_${nowSuffix}`;
        const adjEntry: AdjustmentClipDto_Serialize = {
          id: adjustmentClipId,
          name: `${preset.name} 全体色調`,
          startMs: insertAtMs,
          durationMs: sceneDurationMs,
          colorAdjustment: templateToClipAdjustment(preset.sceneColorGrade),
          enabled: true,
        };
        nextTimeline.adjustmentClips = [...(nextTimeline.adjustmentClips ?? []), adjEntry];
      }

      let subtitleDefaultApplied = false;
      if ((input.applySubtitleDefault ?? true) && preset.subtitleDefault) {
        let subTrack = nextTimeline.tracks.find((t) => t.kind === "subtitle");
        if (!subTrack) {
          const subId = `track_sub_scene_${nowSuffix}`;
          subTrack = {
            id: subId,
            name: "字幕 S1",
            kind: "subtitle",
            muted: false,
            solo: false,
            visible: true,
            volumeDb: 0,
            clips: [],
            subtitleCues: [],
          };
          nextTimeline.tracks.push(subTrack);
          createdTrackIds.push(subId);
        }
        subTrack.defaultSubtitleStyle = templateToSubtitleStyleDto(preset.subtitleDefault);
        subtitleDefaultApplied = true;
      }

      nextTimeline.totalDurationMs = computeTimelineTotalDuration(nextTimeline.tracks);
      nextTimeline.revision += 1;

      const summary = `シーン構成「${preset.name}」を展開（${createdClipIds.length} クリップ）`;
      let syncedTimeline = nextTimeline;
      if (fallbackContext?.onTimelineUpdated) {
        fallbackContext.onTimelineUpdated(nextTimeline, summary);
      } else if (bridge?.replaceBrowserTimeline) {
        syncedTimeline =
          bridge.replaceBrowserTimeline(input.projectId, nextTimeline, summary) ?? nextTimeline;
      }

      return {
        timeline: syncedTimeline,
        presetId: preset.id,
        presetName: preset.name,
        insertAtMs,
        durationMs: sceneDurationMs,
        createdClipIds,
        createdTrackIds,
        ...(overlayAssetPath ? { overlayAssetPath } : {}),
        ...(adjustmentClipId ? { adjustmentClipId } : {}),
        subtitleDefaultApplied,
      };
    },

    async applySubtitleDefaultPreset(input, fallbackContext) {
      const allScenePresets = listAll();
      const options = listAvailableSubtitleDefaultPresets(allScenePresets);
      const query = input.presetId.trim();
      const matched =
        options.find((opt) => opt.id === query) ??
        options.find((opt) => opt.name.trim() === query) ??
        options.find((opt) => opt.name.trim().toLowerCase() === query.toLowerCase());
      if (!matched) {
        throw new Error(`字幕スタイルプリセットが見つかりません: ${input.presetId}`);
      }

      const bridge = getActiveStudioSessionBridge();
      const baseTimeline = fallbackContext?.timeline ?? (await bridge?.getTimeline()) ?? null;
      if (!baseTimeline) {
        throw new Error("アクティブなタイムラインが見つかりません。");
      }

      const nextTimeline: TimelineSnapshotDto_Serialize = JSON.parse(
        JSON.stringify(baseTimeline),
      ) as TimelineSnapshotDto_Serialize;

      let subTrack = input.trackId
        ? nextTimeline.tracks.find((t) => t.id === input.trackId && t.kind === "subtitle")
        : nextTimeline.tracks.find((t) => t.kind === "subtitle");

      if (!subTrack) {
        subTrack = {
          id: `track_sub_default_${Date.now().toString(36)}`,
          name: "字幕 S1",
          kind: "subtitle",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [],
        };
        nextTimeline.tracks.push(subTrack);
      }

      subTrack.defaultSubtitleStyle = { ...matched.style };
      let updatedCueCount = 0;
      if (input.applyToExistingCues) {
        subTrack.subtitleCues = subTrack.subtitleCues.map((cue) => {
          updatedCueCount += 1;
          return {
            ...cue,
            style: { ...matched.style },
          };
        });
      }

      nextTimeline.revision += 1;
      const summary = `字幕既定デザイン「${matched.name}」を設定`;
      let syncedTimeline = nextTimeline;
      if (fallbackContext?.onTimelineUpdated) {
        fallbackContext.onTimelineUpdated(nextTimeline, summary);
      } else if (bridge?.replaceBrowserTimeline) {
        syncedTimeline =
          bridge.replaceBrowserTimeline(input.projectId, nextTimeline, summary) ?? nextTimeline;
      }

      return {
        timeline: syncedTimeline,
        presetId: matched.id,
        presetName: matched.name,
        trackId: subTrack.id,
        updatedCueCount,
        style: { ...matched.style },
      };
    },
  };
}

export function createTauriScenePresetsClient(
  tauriCommands: typeof commands = commands,
): ScenePresetsClient {
  return {
    mode: "tauri",
    listSceneCompositionPresets: () => tauriCommands.listSceneCompositionPresets(),
    saveSceneCompositionPreset: (preset) => tauriCommands.saveSceneCompositionPreset({ preset }),
    deleteSceneCompositionPreset: async (id) => {
      await tauriCommands.deleteSceneCompositionPreset({ id });
    },
    captureTimelineRangeAsScenePreset: (input) =>
      tauriCommands.captureTimelineRangeAsScenePreset(input),
    applySceneCompositionPreset: (input) => tauriCommands.applySceneCompositionPreset(input),
    applySubtitleDefaultPreset: (input) => tauriCommands.applySubtitleDefaultPreset(input),
  };
}

export function createDefaultScenePresetsClient(): ScenePresetsClient {
  return isTauriRuntime() ? createTauriScenePresetsClient() : createBrowserScenePresetsClient();
}

export function formatOverlaySummaryJa(overlay: SceneOverlaySpecDto): string {
  switch (overlay.kind) {
    case "film_strip_frame":
      return overlay.edge === "left_right" ? "35mmフィルム左右枠" : "35mmフィルム上下枠";
    case "cinema_letterbox":
      return `シネマ黒帯 ${finiteOr(overlay.aspectRatio, 2.35).toFixed(2)}:1`;
    case "split_divider":
      return overlay.orientation === "vertical"
        ? `縦分割線 (${overlay.positions.length}本)`
        : `横分割線 (${overlay.positions.length}本)`;
  }
}

export function formatAcceptedKindsJa(kinds: readonly string[]): string {
  if (kinds.includes("any")) return "すべて（画像/動画/3D）";
  return kinds
    .map((k) => {
      switch (k) {
        case "image":
          return "画像";
        case "video":
          return "動画";
        case "model3d":
          return "3D";
        default:
          return k;
      }
    })
    .join(" / ");
}
