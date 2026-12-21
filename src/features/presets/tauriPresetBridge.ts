import {
  type CreativePresetDto_Serialize,
  type CubicBezierCurveDto,
  commands,
  type DeletePresetInput,
  type DuplicatePresetInput_Deserialize,
  type ExportPresetJsonInput,
  type ImportPresetJsonInput_Deserialize,
  type PresetColorTemplateDto,
  type PresetEffectTemplateDto_Deserialize,
  type PresetEffectTemplateDto_Serialize,
  type PresetKeyframeTemplateDto_Deserialize,
  type PresetKeyframeTemplateDto_Serialize,
  type PresetMaskTemplateDto_Deserialize,
  type PresetMaskTemplateDto_Serialize,
  type PresetParamValueDto_Deserialize,
  type PresetParamValueDto_Serialize,
  type PresetSubtitleTemplateDto,
  type SaveCustomMacroInput_Deserialize,
} from "../../generated/bindings";
import type { CubicBezierCurve } from "./bezierMath";
import type {
  CreativePreset,
  PresetColorTemplate,
  PresetEffectTemplate,
  PresetKeyframeTemplate,
  PresetMaskTemplate,
  PresetParamValue,
  PresetSubtitleTemplate,
} from "./presetCatalog";
import type { PresetIpcBridge } from "./presetStore";

export interface PresetCommandsBackend {
  listPresets: () => Promise<CreativePresetDto_Serialize[]>;
  saveCustomMacro: (
    input: SaveCustomMacroInput_Deserialize,
  ) => Promise<CreativePresetDto_Serialize>;
  duplicatePreset: (
    input: DuplicatePresetInput_Deserialize,
  ) => Promise<CreativePresetDto_Serialize>;
  deletePreset: (input: DeletePresetInput) => Promise<null>;
  exportPresetJson: (input: ExportPresetJsonInput) => Promise<string>;
  importPresetJson: (
    input: ImportPresetJsonInput_Deserialize,
  ) => Promise<CreativePresetDto_Serialize>;
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function fromBezierDto(dto: CubicBezierCurveDto): CubicBezierCurve {
  return {
    x1: finiteOr(dto.x1, 0.42),
    y1: finiteOr(dto.y1, 0),
    x2: finiteOr(dto.x2, 0.58),
    y2: finiteOr(dto.y2, 1),
  };
}

function toBezierDto(curve: CubicBezierCurve): CubicBezierCurveDto {
  return {
    x1: curve.x1,
    y1: curve.y1,
    x2: curve.x2,
    y2: curve.y2,
  };
}

function fromParamValueDto(dto: PresetParamValueDto_Serialize): PresetParamValue {
  switch (dto.kind) {
    case "number":
      return { kind: "number", value: finiteOr(dto.value, 0) };
    case "range":
      return {
        kind: "range",
        value: finiteOr(dto.value, 0),
        min: finiteOr(dto.min, 0),
        max: finiteOr(dto.max, 1),
        step: dto.step ?? null,
        unit: dto.unit ?? null,
      };
    case "color_hex":
      return { kind: "color_hex", value: dto.value };
    case "text":
      return { kind: "text", value: dto.value };
    case "bool":
      return { kind: "bool", value: dto.value };
  }
}

function toParamValueDto(param: PresetParamValue): PresetParamValueDto_Deserialize {
  switch (param.kind) {
    case "number":
      return { kind: "number", value: param.value };
    case "range":
      return {
        kind: "range",
        value: param.value,
        min: param.min,
        max: param.max,
        step: param.step ?? null,
        unit: param.unit ?? null,
      };
    case "color_hex":
      return { kind: "color_hex", value: param.value };
    case "text":
      return { kind: "text", value: param.value };
    case "bool":
      return { kind: "bool", value: param.value };
  }
}

function fromParamsMapDto(
  map: Record<string, PresetParamValueDto_Serialize>,
): Record<string, PresetParamValue> {
  const out: Record<string, PresetParamValue> = {};
  for (const [key, value] of Object.entries(map)) {
    out[key] = fromParamValueDto(value);
  }
  return out;
}

function toParamsMapDto(
  map: Record<string, PresetParamValue>,
): Record<string, PresetParamValueDto_Deserialize> {
  const out: Record<string, PresetParamValueDto_Deserialize> = {};
  for (const [key, value] of Object.entries(map)) {
    out[key] = toParamValueDto(value);
  }
  return out;
}

function fromKeyframeDto(dto: PresetKeyframeTemplateDto_Serialize): PresetKeyframeTemplate {
  return {
    property: dto.property,
    normalized_time: finiteOr(dto.normalizedTime, 0),
    value: finiteOr(dto.value, 0),
    curve: dto.curve ? fromBezierDto(dto.curve) : null,
  };
}

function toKeyframeDto(kf: PresetKeyframeTemplate): PresetKeyframeTemplateDto_Deserialize {
  return {
    property: kf.property,
    normalizedTime: kf.normalized_time,
    value: kf.value,
    curve: kf.curve ? toBezierDto(kf.curve) : null,
  };
}

function fromEffectDto(dto: PresetEffectTemplateDto_Serialize): PresetEffectTemplate {
  return {
    kind: dto.kind,
    enabled: dto.enabled,
    intensity: finiteOr(dto.intensity, 0),
    color_hex: dto.colorHex ?? null,
    secondary: dto.secondary ?? null,
    params: fromParamsMapDto(dto.params ?? {}),
  };
}

function toEffectDto(fx: PresetEffectTemplate): PresetEffectTemplateDto_Deserialize {
  return {
    kind: fx.kind,
    enabled: fx.enabled,
    intensity: fx.intensity,
    colorHex: fx.color_hex ?? null,
    secondary: fx.secondary ?? null,
    params: toParamsMapDto(fx.params ?? {}),
  };
}

function fromColorGradeDto(dto: PresetColorTemplateDto): PresetColorTemplate {
  return {
    exposure: finiteOr(dto.exposure, 0),
    contrast: finiteOr(dto.contrast, 0),
    highlights: finiteOr(dto.highlights, 0),
    shadows: finiteOr(dto.shadows, 0),
    saturation: finiteOr(dto.saturation, 0),
    temperature: finiteOr(dto.temperature, 0),
    tint: finiteOr(dto.tint, 0),
  };
}

function toColorGradeDto(grade: PresetColorTemplate): PresetColorTemplateDto {
  return {
    exposure: grade.exposure,
    contrast: grade.contrast,
    highlights: grade.highlights,
    shadows: grade.shadows,
    saturation: grade.saturation,
    temperature: grade.temperature,
    tint: grade.tint,
  };
}

function fromMaskDto(dto: PresetMaskTemplateDto_Serialize): PresetMaskTemplate {
  return {
    shape: dto.shape,
    aspect_ratio: dto.aspectRatio ?? null,
    x: finiteOr(dto.x, 0),
    y: finiteOr(dto.y, 0),
    width: finiteOr(dto.width, 1),
    height: finiteOr(dto.height, 1),
    corner_radius: finiteOr(dto.cornerRadius, 0),
    feather: finiteOr(dto.feather, 0),
    gradient_angle_deg: finiteOr(dto.gradientAngleDeg, 0),
    invert: dto.invert,
    fit_cover: dto.fitCover,
  };
}

function toMaskDto(mask: PresetMaskTemplate): PresetMaskTemplateDto_Deserialize {
  return {
    shape: mask.shape,
    aspectRatio: mask.aspect_ratio ?? null,
    x: mask.x,
    y: mask.y,
    width: mask.width,
    height: mask.height,
    cornerRadius: mask.corner_radius,
    feather: mask.feather,
    gradientAngleDeg: mask.gradient_angle_deg,
    invert: mask.invert,
    fitCover: mask.fit_cover,
  };
}

function normalizeSubtitlePosition(position: string): "top" | "center" | "bottom" {
  if (position === "top" || position === "center" || position === "bottom") {
    return position;
  }
  return "bottom";
}

function fromSubtitleDto(dto: PresetSubtitleTemplateDto): PresetSubtitleTemplate {
  return {
    font_family: dto.fontFamily,
    font_size: dto.fontSize,
    font_weight: dto.fontWeight,
    color_hex: dto.colorHex,
    outline_color_hex: dto.outlineColorHex,
    outline_width: finiteOr(dto.outlineWidth, 2),
    background_hex: dto.backgroundHex,
    background_opacity: finiteOr(dto.backgroundOpacity, 0.45),
    position: normalizeSubtitlePosition(dto.position),
    offset_x: finiteOr(dto.offsetX, 0),
    offset_y: finiteOr(dto.offsetY, 0),
    letter_spacing: finiteOr(dto.letterSpacing, 0),
    animation: dto.animation,
  };
}

function toSubtitleDto(sub: PresetSubtitleTemplate): PresetSubtitleTemplateDto {
  return {
    fontFamily: sub.font_family,
    fontSize: Math.max(8, Math.round(sub.font_size)),
    fontWeight: Math.max(100, Math.min(900, Math.round(sub.font_weight))),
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
  };
}

export function fromPresetDto(dto: CreativePresetDto_Serialize): CreativePreset {
  return {
    id: dto.id,
    name: dto.name,
    category: dto.category,
    is_builtin: dto.isBuiltin,
    tags: [...dto.tags],
    description: dto.description,
    duration_ms: dto.durationMs ?? null,
    curve: fromBezierDto(dto.curve),
    parameters: fromParamsMapDto(dto.parameters ?? {}),
    keyframes: (dto.keyframes ?? []).map(fromKeyframeDto),
    effects: (dto.effects ?? []).map(fromEffectDto),
    color_grade: dto.colorGrade ? fromColorGradeDto(dto.colorGrade) : null,
    crop_mask: dto.cropMask ? fromMaskDto(dto.cropMask) : null,
    subtitle_style: dto.subtitleStyle ? fromSubtitleDto(dto.subtitleStyle) : null,
    source_preset_ids: [...(dto.sourcePresetIds ?? [])],
  };
}

export function toSaveCustomMacroInput(preset: CreativePreset): SaveCustomMacroInput_Deserialize {
  // Pass empty basePresetIds because the frontend preset already holds the full
  // decomposed parameters/keyframes/effects; passing basePresetIds would cause
  // Rust create_custom_macro to append base effects/keyframes a second time.
  return {
    macroInput: {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      category: preset.category,
      tags: [...preset.tags],
      durationMs: preset.duration_ms ?? null,
      curve: toBezierDto(preset.curve),
      parameters: toParamsMapDto(preset.parameters),
      keyframes: preset.keyframes.map(toKeyframeDto),
      effects: preset.effects.map(toEffectDto),
      colorGrade: preset.color_grade ? toColorGradeDto(preset.color_grade) : null,
      cropMask: preset.crop_mask ? toMaskDto(preset.crop_mask) : null,
      subtitleStyle: preset.subtitle_style ? toSubtitleDto(preset.subtitle_style) : null,
    },
    basePresetIds: [],
  };
}

/**
 * Connects `PresetLibraryState` directly to the Rust Tauri IPC commands
 * (`list_presets`, `save_custom_macro`, `duplicate_preset`, `delete_preset`,
 * `export_preset_json`, `import_preset_json`) so user custom macros persist in
 * `~/.local/share/shitateya/presets`.
 */
export function createTauriPresetIpcBridge(
  backend: PresetCommandsBackend = commands,
): PresetIpcBridge {
  return {
    async listPresets(): Promise<CreativePreset[]> {
      const dtos = await backend.listPresets();
      return dtos.map(fromPresetDto);
    },

    async saveCustomPreset(preset: CreativePreset): Promise<CreativePreset> {
      try {
        const saved = await backend.saveCustomMacro(toSaveCustomMacroInput(preset));
        return fromPresetDto(saved);
      } catch {
        // Updating an already-persisted custom macro overwrites cleanly via importPresetJson.
        const overwritten = await backend.importPresetJson({
          rawJson: JSON.stringify({ ...preset, is_builtin: false }),
          overrideId: preset.id,
          overwrite: true,
        });
        return fromPresetDto(overwritten);
      }
    },

    async duplicatePreset(
      sourceId: string,
      newId: string,
      newName?: string,
    ): Promise<CreativePreset> {
      const duplicated = await backend.duplicatePreset({
        sourceId,
        newId,
        newName: newName ?? null,
      });
      return fromPresetDto(duplicated);
    },

    async deletePreset(id: string): Promise<void> {
      await backend.deletePreset({ id });
    },

    async exportPresetJson(id: string): Promise<string> {
      return backend.exportPresetJson({ id });
    },

    async importPresetJson(
      rawJson: string,
      overrideId?: string,
      overwrite?: boolean,
    ): Promise<CreativePreset> {
      const imported = await backend.importPresetJson({
        rawJson,
        overrideId: overrideId ?? null,
        overwrite: overwrite ?? false,
      });
      return fromPresetDto(imported);
    },
  };
}
