use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::AgentBridgeError;

/// Maximum per-axis dimension accepted when validating recipe canvas presets or arguments.
pub const MAX_RECIPE_CANVAS_DIMENSION: u32 = 16_384;
/// Maximum total pixel budget (`16_384 * 8_640 = 141_557_760`) to guard against multi-GB RGBA buffers.
pub const MAX_RECIPE_CANVAS_PIXELS: u64 = 16_384_u64 * 8_640_u64;
/// Maximum frame rate accepted when validating recipe canvas presets or arguments.
pub const MAX_RECIPE_FPS: u32 = 240;
/// Maximum timeline duration or timestamp accepted in recipe sample arguments (24 hours).
pub const MAX_RECIPE_TIME_MS: u64 = 86_400_000;
/// Maximum font size accepted in recipe sample arguments.
pub const MAX_RECIPE_FONT_SIZE: f64 = 2_000.0;
/// Maximum absolute coordinate/pan offset accepted in recipe sample arguments.
pub const MAX_RECIPE_OFFSET_ABS: f64 = 16_384.0;
/// Maximum scale/zoom multiplier accepted in recipe sample arguments.
pub const MAX_RECIPE_SCALE: f64 = 100.0;

fn is_disallowed_invisible_or_line_char(ch: char) -> bool {
    matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn is_ascii_trim_whitespace(ch: char) -> bool {
    matches!(ch, ' ' | '\t' | '\n' | '\r')
}

fn validate_identifier(field: &str, value: &str) -> Result<(), AgentBridgeError> {
    if value.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must not be empty"
        )));
    }
    if value
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || is_disallowed_invisible_or_line_char(c))
    {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} contains disallowed whitespace, control, or invisible character"
        )));
    }
    Ok(())
}

fn validate_text_field(field: &str, value: &str) -> Result<(), AgentBridgeError> {
    if value.trim().is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must not be empty or whitespace-only"
        )));
    }
    if value
        .chars()
        .any(|c| c.is_control() || is_disallowed_invisible_or_line_char(c))
    {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} contains disallowed control or invisible character"
        )));
    }
    Ok(())
}

fn validate_canvas_dimensions(
    field: &str,
    width: u32,
    height: u32,
) -> Result<(), AgentBridgeError> {
    if width == 0 || height == 0 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} dimensions must be > 0 (got {width}x{height})"
        )));
    }
    let pixels = width.checked_mul(height).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "{field} pixel count overflows u32 (got {width}x{height})"
        ))
    })?;
    if width > MAX_RECIPE_CANVAS_DIMENSION || height > MAX_RECIPE_CANVAS_DIMENSION {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} dimensions {width}x{height} exceed axis limit {MAX_RECIPE_CANVAS_DIMENSION}"
        )));
    }
    if u64::from(pixels) > MAX_RECIPE_CANVAS_PIXELS {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} pixel count {pixels} exceeds budget {MAX_RECIPE_CANVAS_PIXELS}"
        )));
    }
    Ok(())
}

fn validate_arg_string(
    field: &str,
    value: &str,
    allow_newlines: bool,
) -> Result<(), AgentBridgeError> {
    let invalid = value.chars().any(|c| {
        is_disallowed_invisible_or_line_char(c)
            || (c.is_control() && !(allow_newlines && matches!(c, '\n' | '\r')))
    });
    if invalid {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} contains disallowed control or invisible character"
        )));
    }
    Ok(())
}

fn require_finite_non_neg_zero(
    field: &str,
    num: &serde_json::Number,
) -> Result<f64, AgentBridgeError> {
    let v = num.as_f64().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("{field} is not a representable finite number"))
    })?;
    if !v.is_finite() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must be a finite number"
        )));
    }
    if v.to_bits() == (-0.0_f64).to_bits() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must not be negative zero (-0.0)"
        )));
    }
    Ok(v)
}

fn require_u64_arg(field: &str, val: &Value, min: u64, max: u64) -> Result<u64, AgentBridgeError> {
    let Some(num) = val.as_number() else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must be an integer within {min}..={max}"
        )));
    };
    let _ = require_finite_non_neg_zero(field, num)?;
    let Some(n) = num.as_u64() else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must be a non-negative integer within {min}..={max}"
        )));
    };
    if n < min || n > max {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} ({n}) must be within {min}..={max}"
        )));
    }
    Ok(n)
}

fn require_f64_arg(
    field: &str,
    val: &Value,
    min: f64,
    max: f64,
    exclusive_min: bool,
) -> Result<f64, AgentBridgeError> {
    let Some(num) = val.as_number() else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} must be a finite number"
        )));
    };
    let v = require_finite_non_neg_zero(field, num)?;
    let below_min = if exclusive_min { v <= min } else { v < min };
    if below_min || v > max {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{field} ({v}) out of allowed range"
        )));
    }
    Ok(v)
}

/// Maximum stroke width accepted by `add_layer_effect` (`type: "stroke"`).
const MAX_STROKE_EFFECT_WIDTH: f64 = 256.0;

fn validate_clip_effect_intensity(
    field: &str,
    val: &Value,
    kind: Option<&str>,
) -> Result<(), AgentBridgeError> {
    let (min, max) = match kind {
        Some("border") => (0.0, 128.0),
        Some("gaussian_blur") => (0.0, 50.0),
        Some("speed") => (0.1, 8.0),
        Some("chroma_key") => (0.01, 1.0),
        _ => (0.0, 1.0),
    };
    let _ = require_f64_arg(field, val, min, max, false)?;
    Ok(())
}

fn validate_known_arg_field(
    field: &str,
    key: &str,
    val: &Value,
    tool: &str,
    parent: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    let is_stroke_effect =
        tool == "add_layer_effect" && parent.get("type").and_then(Value::as_str) == Some("stroke");
    let is_selection_tool = tool == "set_selection";
    match key {
        "width" if is_stroke_effect => {
            let _ = require_f64_arg(field, val, 0.0, MAX_STROKE_EFFECT_WIDTH, false)?;
        }
        "width" | "height" if is_selection_tool => {
            let _ = require_f64_arg(
                field,
                val,
                0.0,
                f64::from(MAX_RECIPE_CANVAS_DIMENSION),
                true,
            )?;
        }
        "width" | "height" => {
            let _ = require_u64_arg(field, val, 1, u64::from(MAX_RECIPE_CANVAS_DIMENSION))?;
        }
        "fps" => {
            let _ = require_u64_arg(field, val, 1, u64::from(MAX_RECIPE_FPS))?;
        }
        "duration_ms" | "default_image_duration_ms" => {
            let _ = require_u64_arg(field, val, 1, MAX_RECIPE_TIME_MS)?;
        }
        "start_ms" | "end_ms" | "time_ms" | "source_in_ms" => {
            let _ = require_u64_arg(field, val, 0, MAX_RECIPE_TIME_MS)?;
        }
        "font_size" => {
            let _ = require_f64_arg(field, val, 0.0, MAX_RECIPE_FONT_SIZE, true)?;
        }
        "opacity" | "background_opacity" => {
            let _ = require_f64_arg(field, val, 0.0, 1.0, false)?;
        }
        "intensity" if tool == "add_clip_effect" => {
            validate_clip_effect_intensity(field, val, parent.get("kind").and_then(Value::as_str))?;
        }
        "intensity" => {
            let _ = require_f64_arg(field, val, 0.0, 1.0, false)?;
        }
        "offset_x" | "offset_y" | "pan_x" | "pan_y" => {
            let _ = require_f64_arg(
                field,
                val,
                -MAX_RECIPE_OFFSET_ABS,
                MAX_RECIPE_OFFSET_ABS,
                false,
            )?;
        }
        "scale_x" | "scale_y" | "zoom" => {
            let _ = require_f64_arg(field, val, 0.0, MAX_RECIPE_SCALE, true)?;
        }
        _ => {}
    }
    Ok(())
}

fn validate_json_object(
    field: &str,
    map: &Map<String, Value>,
    tool: &str,
    is_top_level: bool,
) -> Result<(), AgentBridgeError> {
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort();
    for key in keys {
        let child_field = format!("{field}.{key}");
        validate_identifier(&child_field, key)?;
        let val = &map[key];
        validate_known_arg_field(&child_field, key, val, tool, map)?;
        validate_json_value(&child_field, val, tool, is_top_level && key == "srt")?;
    }

    let is_stroke_effect =
        tool == "add_layer_effect" && map.get("type").and_then(Value::as_str) == Some("stroke");
    if tool != "set_selection" && !is_stroke_effect {
        if let (Some(w_val), Some(h_val)) = (map.get("width"), map.get("height")) {
            let w = u32::try_from(require_u64_arg(
                &format!("{field}.width"),
                w_val,
                1,
                u64::from(MAX_RECIPE_CANVAS_DIMENSION),
            )?)
            .map_err(|_| {
                AgentBridgeError::InvalidRequest(format!("{field}.width overflows u32"))
            })?;
            let h = u32::try_from(require_u64_arg(
                &format!("{field}.height"),
                h_val,
                1,
                u64::from(MAX_RECIPE_CANVAS_DIMENSION),
            )?)
            .map_err(|_| {
                AgentBridgeError::InvalidRequest(format!("{field}.height overflows u32"))
            })?;
            validate_canvas_dimensions(field, w, h)?;
        }
    }

    if let (Some(start_val), Some(end_val)) = (map.get("start_ms"), map.get("end_ms")) {
        let start_ms = require_u64_arg(
            &format!("{field}.start_ms"),
            start_val,
            0,
            MAX_RECIPE_TIME_MS,
        )?;
        let end_ms = require_u64_arg(&format!("{field}.end_ms"), end_val, 0, MAX_RECIPE_TIME_MS)?;
        if end_ms <= start_ms {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{field}.end_ms ({end_ms}) must be greater than start_ms ({start_ms})"
            )));
        }
    }
    Ok(())
}

fn validate_json_value(
    field: &str,
    val: &Value,
    tool: &str,
    allow_newlines: bool,
) -> Result<(), AgentBridgeError> {
    match val {
        Value::Null | Value::Bool(_) => Ok(()),
        Value::Number(num) => {
            let _ = require_finite_non_neg_zero(field, num)?;
            Ok(())
        }
        Value::String(s) => validate_arg_string(field, s, allow_newlines),
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                validate_json_value(&format!("{field}[{idx}]"), item, tool, false)?;
            }
            Ok(())
        }
        Value::Object(map) => validate_json_object(field, map, tool, false),
    }
}

/// Workflow domain category for a structured Shitateya editing recipe.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditingRecipeCategory {
    Photo,
    Timeline,
    Audio,
    Subtitle,
}

impl EditingRecipeCategory {
    /// Parses a recipe category key while allowing only explicit ASCII surrounding
    /// whitespace (`' '`, `'\t'`, `'\n'`, `'\r'`) and rejecting control characters,
    /// invisible separators (`U+2028`/`U+2029`/`U+FEFF`), and non-ASCII whitespace.
    pub fn parse_key(raw: &str) -> Option<Self> {
        if raw.chars().any(|c| {
            is_disallowed_invisible_or_line_char(c)
                || (c.is_whitespace() && !c.is_ascii_whitespace())
                || (c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
        }) {
            return None;
        }
        let trimmed = raw.trim_matches(is_ascii_trim_whitespace);
        match trimmed.to_ascii_lowercase().as_str() {
            "photo" => Some(Self::Photo),
            "timeline" => Some(Self::Timeline),
            "audio" => Some(Self::Audio),
            "subtitle" => Some(Self::Subtitle),
            _ => None,
        }
    }
}

/// Recommended canvas dimensions and frame rate for a recipe.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecipeCanvasPreset {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

impl RecipeCanvasPreset {
    /// Validates canvas dimensions, pixel budget (with checked multiplication), and frame rate.
    pub fn validate(&self) -> Result<(), AgentBridgeError> {
        validate_canvas_dimensions("recommended_canvas", self.width, self.height)?;
        if self.fps == 0 || self.fps > MAX_RECIPE_FPS {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "recommended_canvas.fps ({}) must be within 1..={MAX_RECIPE_FPS}",
                self.fps
            )));
        }
        Ok(())
    }
}

/// Single ordered MCP tool invocation within an `EditingRecipe`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecipeStep {
    pub order: u32,
    pub tool: String,
    pub purpose: String,
    pub sample_arguments: Value,
}

/// Actionable, machine-readable editing blueprint returned by `get_editing_recipes`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EditingRecipe {
    pub id: String,
    pub title: String,
    pub category: EditingRecipeCategory,
    pub summary: String,
    pub recommended_canvas: RecipeCanvasPreset,
    pub tips: Vec<String>,
    pub steps: Vec<RecipeStep>,
}

impl EditingRecipe {
    /// Validates recipe metadata hygiene, canvas preset bounds, strictly increasing
    /// step orders, and JSON sample argument safety for untrusted/deserialized recipes.
    pub fn validate(&self) -> Result<(), AgentBridgeError> {
        validate_identifier("recipe.id", &self.id)?;
        validate_text_field("recipe.title", &self.title)?;
        validate_text_field("recipe.summary", &self.summary)?;
        self.recommended_canvas.validate()?;

        for (idx, tip) in self.tips.iter().enumerate() {
            validate_text_field(&format!("recipe.tips[{idx}]"), tip)?;
        }

        if self.steps.is_empty() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "recipe '{}' must contain at least one step",
                self.id
            )));
        }

        let mut prev_order: Option<u32> = None;
        for (idx, step) in self.steps.iter().enumerate() {
            let label = format!("recipe.steps[{idx}]");
            if step.order == 0 {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{label}.order must be >= 1"
                )));
            }
            if let Some(prev) = prev_order {
                if step.order <= prev {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "{label}.order ({}) must be strictly greater than previous ({prev})",
                        step.order
                    )));
                }
            }
            prev_order = Some(step.order);

            validate_identifier(&format!("{label}.tool"), &step.tool)?;
            validate_text_field(&format!("{label}.purpose"), &step.purpose)?;

            let Some(args) = step.sample_arguments.as_object() else {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{label}.sample_arguments must be a JSON object"
                )));
            };
            validate_json_object(&format!("{label}.sample_arguments"), args, &step.tool, true)?;
        }

        Ok(())
    }
}

/// Validates every recipe in a catalog slice and rejects duplicate recipe IDs.
pub fn validate_editing_recipes_catalog(recipes: &[EditingRecipe]) -> Result<(), AgentBridgeError> {
    let mut seen_ids = HashSet::with_capacity(recipes.len());
    for recipe in recipes {
        recipe.validate()?;
        if !seen_ids.insert(recipe.id.as_str()) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "duplicate recipe id '{}'",
                recipe.id
            )));
        }
    }
    Ok(())
}

/// Builds the 5 canonical Shitateya editing recipes so AI agents can immediately
/// assemble Photo composites, 9:16 short videos, photo collages with Ken Burns
/// motion, multi-track audio ducking with MusicOnly variants, and styled Japanese
/// subtitles without guessing tool sequences or parameter names.
pub fn build_editing_recipes() -> Vec<EditingRecipe> {
    vec![
        recipe_photo_composite_and_psd(),
        recipe_vertical_short_video_and_pip(),
        recipe_photo_collage_ken_burns(),
        recipe_multitrack_audio_ducking_and_variants(),
        recipe_styled_japanese_subtitles(),
    ]
}

fn step(order: u32, tool: &str, purpose: &str, sample_arguments: Value) -> RecipeStep {
    RecipeStep {
        order,
        tool: tool.to_string(),
        purpose: purpose.to_string(),
        sample_arguments,
    }
}

fn recipe_photo_composite_and_psd() -> EditingRecipe {
    let project = "/path/to/photo_composite.sht";
    EditingRecipe {
        id: "photo_composite_and_psd".to_string(),
        title: "Photo 合成＆PSD 非破壊レタッチ".to_string(),
        category: EditingRecipeCategory::Photo,
        summary: "既存 PSD と写真素材を非破壊レイヤーとして取り込み、シェイプ・テキスト・変形・エフェクト・色調補正を施し、ヒストグラム検証のうえ静止画書き出しする標準レシピ".to_string(),
        recommended_canvas: RecipeCanvasPreset {
            width: 1920,
            height: 1080,
            fps: 30,
        },
        tips: vec![
            "add_layer / add_text_layer / add_shape_layer の戻り値 added_layer_id を後続の set_layer_transform や add_layer_effect に渡す".to_string(),
            "書き出し前に get_photo_histogram で白飛び・黒潰れを数値確認できる".to_string(),
            "非破壊 .sht のまま保存されるため、そのまま Shitateya GUI で開いて人間が微調整できる".to_string(),
        ],
        steps: vec![
            step(
                1,
                "create_project",
                "Photo 合成用の非破壊 .sht プロジェクトを作成",
                json!({
                    "project_path": project,
                    "name": "Hero Composite",
                    "width": 1920,
                    "height": 1080,
                    "fps": 30,
                    "background_hex": "#18191c"
                }),
            ),
            step(
                2,
                "import_psd",
                "既存 PSD ファイルのレイヤー構造を非破壊で展開",
                json!({
                    "project_path": project,
                    "psd_path": "/path/to/template.psd"
                }),
            ),
            step(
                3,
                "add_layer",
                "主役となる写真素材を画像レイヤーとして追加",
                json!({
                    "project_path": project,
                    "name": "Hero Photo",
                    "kind": "image",
                    "source_path": "/path/to/hero.png"
                }),
            ),
            step(
                4,
                "add_shape_layer",
                "テキスト視認性を高める角丸カード用ベクターシェイプを追加",
                json!({
                    "project_path": project,
                    "name": "Title Backdrop",
                    "kind": "rounded_rect",
                    "fill_hex": "#10141c",
                    "corner_radius": 20.0
                }),
            ),
            step(
                5,
                "add_text_layer",
                "見出しテキストレイヤーを縁取り付きで配置",
                json!({
                    "project_path": project,
                    "name": "Main Headline",
                    "text": "Autumn Collection",
                    "font_family": "Sans",
                    "font_size": 72.0,
                    "color_hex": "#ffffff",
                    "align": "center",
                    "outline_color_hex": "#000000",
                    "outline_width": 2.0
                }),
            ),
            step(
                6,
                "set_layer_transform",
                "レイヤーの位置・拡大率・回転を非破壊で調整",
                json!({
                    "project_path": project,
                    "layer_id": "layer_3",
                    "offset_x": 0.0,
                    "offset_y": -40.0,
                    "scale_x": 1.05,
                    "scale_y": 1.05,
                    "rotation_deg": 0.0
                }),
            ),
            step(
                7,
                "add_layer_effect",
                "立体感を出すドロップシャドウを非破壊エフェクトとして付与",
                json!({
                    "project_path": project,
                    "layer_id": "layer_4",
                    "id": "fx_card_shadow",
                    "type": "drop_shadow",
                    "offset_x": 0.0,
                    "offset_y": 12.0,
                    "blur_radius": 24.0,
                    "color_hex": "#000000",
                    "opacity": 0.45
                }),
            ),
            step(
                8,
                "apply_adjustment",
                "全体の露出・コントラスト・シャドウ・色温度を整える",
                json!({
                    "project_path": project,
                    "exposure": 0.25,
                    "contrast": 0.12,
                    "shadows": 0.2,
                    "temperature": 0.08,
                    "vignette": 0.15
                }),
            ),
            step(
                9,
                "get_photo_histogram",
                "合成後の 256 階調 RGB・輝度ヒストグラムを取得して階調バランスを検証",
                json!({
                    "project_path": project
                }),
            ),
            step(
                10,
                "export_image",
                "仕上がった合成画像を PNG として書き出し",
                json!({
                    "project_path": project,
                    "output_path": "/path/to/hero_composite.png",
                    "format": "png"
                }),
            ),
        ],
    }
}

fn recipe_vertical_short_video_and_pip() -> EditingRecipe {
    let project = "/path/to/vertical_short.sht";
    EditingRecipe {
        id: "vertical_short_video_and_pip".to_string(),
        title: "9:16 ショート動画＆PiP 重ね構成".to_string(),
        category: EditingRecipeCategory::Timeline,
        summary: "1080x1920 縦動画キャンバスに実素材をプローブ登録し、v1 へ直列連結・v2 へ PiP 重ね配置・トランジション・実フレーム目視確認を経て MP4 書き出しするレシピ".to_string(),
        recommended_canvas: RecipeCanvasPreset {
            width: 1080,
            height: 1920,
            fps: 30,
        },
        tips: vec![
            "最初に add_media_assets で実ファイルをプローブすると正確な尺（duration_ms）と解像度を把握できる".to_string(),
            "v1 の横長素材は 9:16 書き出し時に自動でカバーフィット（黒帯なし）される".to_string(),
            "export_video の前に render_timeline_frame で代表時刻の PNG を出し、PiP の位置と余白を目視確認する".to_string(),
        ],
        steps: vec![
            step(
                1,
                "create_project",
                "9:16 縦型ショート動画（1080x1920 / 30fps）の .sht を作成",
                json!({
                    "project_path": project,
                    "name": "9:16 Highlight Reel",
                    "width": 1080,
                    "height": 1920,
                    "fps": 30,
                    "background_hex": "#101216"
                }),
            ),
            step(
                2,
                "add_media_assets",
                "使用する動画・写真素材をプローブして MediaPool へ登録",
                json!({
                    "project_path": project,
                    "paths": [
                        "/path/to/scene_01.mp4",
                        "/path/to/scene_02.mp4",
                        "/path/to/reaction_pip.mp4"
                    ]
                }),
            ),
            step(
                3,
                "append_media_clips",
                "ベース映像を v1 へ衝突なしで直列連結（append）",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "placement_mode": "append",
                    "source_paths": [
                        "/path/to/scene_01.mp4",
                        "/path/to/scene_02.mp4"
                    ]
                }),
            ),
            step(
                4,
                "add_timeline_clip",
                "ワイプ／PiP 映像を上位トラック v2 へ重ね配置（overlay）",
                json!({
                    "project_path": project,
                    "track_id": "v2",
                    "placement_mode": "overlay",
                    "id": "clip_pip_reaction",
                    "name": "Reaction PiP",
                    "source_path": "/path/to/reaction_pip.mp4",
                    "start_ms": 1500,
                    "duration_ms": 4000
                }),
            ),
            step(
                5,
                "update_clip_transform",
                "PiP クリップを右上に縮小配置し、角や顔切れがないよう調整",
                json!({
                    "project_path": project,
                    "track_id": "v2",
                    "clip_id": "clip_pip_reaction",
                    "zoom": 0.38,
                    "pan_x": 0.28,
                    "pan_y": -0.26,
                    "opacity": 0.96
                }),
            ),
            step(
                6,
                "set_clip_transition",
                "PiP 登場に滑らかなクロスディゾルブを設定",
                json!({
                    "project_path": project,
                    "track_id": "v2",
                    "clip_id": "clip_pip_reaction",
                    "kind": "cross_dissolve",
                    "duration_ms": 350
                }),
            ),
            step(
                7,
                "render_timeline_frame",
                "PiP 重ね表示時刻のプレビュー PNG を出力してレイアウトを目視確認",
                json!({
                    "project_path": project,
                    "time_ms": 2500,
                    "output_path": "/path/to/preview_pip_2500ms.png",
                    "max_width": 540
                }),
            ),
            step(
                8,
                "export_video",
                "9:16 縦型 MP4 として本書き出し",
                json!({
                    "project_path": project,
                    "output_path": "/path/to/vertical_short.mp4",
                    "width": 1080,
                    "height": 1920,
                    "fps": 30,
                    "mix_preset": "full_mix",
                    "include_subtitles": true
                }),
            ),
        ],
    }
}

fn recipe_photo_collage_ken_burns() -> EditingRecipe {
    let project = "/path/to/photo_collage.sht";
    EditingRecipe {
        id: "photo_collage_ken_burns".to_string(),
        title: "写真コラージュ＆ケン・バーンズ演出".to_string(),
        category: EditingRecipeCategory::Timeline,
        summary: "複数枚の写真を自動トラック割り当て（overlay）でコラージュ配置し、zoom/pan キーフレームと枠線・ビネットエフェクトで映画的な動きを付けるレシピ".to_string(),
        recommended_canvas: RecipeCanvasPreset {
            width: 1080,
            height: 1920,
            fps: 30,
        },
        tips: vec![
            "append_media_clips に placement_mode: \"overlay\" を指定すると、既存クリップと重なる場合に上位トラックへ自動配置される".to_string(),
            "ケン・バーンズ効果は zoom（例 1.0 → 1.15）と pan_x / pan_y を ease_in_out で補間すると自然".to_string(),
            "白枠（border）と軽いビネット（vignette）を組み合わせると写真コラージュの視認性が高まる".to_string(),
        ],
        steps: vec![
            step(
                1,
                "create_project",
                "写真コラージュ動画用のプロジェクトを作成",
                json!({
                    "project_path": project,
                    "name": "Memory Photo Collage",
                    "width": 1080,
                    "height": 1920,
                    "fps": 30
                }),
            ),
            step(
                2,
                "add_media_assets",
                "コラージュに使う写真群を MediaPool へ一括プローブ登録",
                json!({
                    "project_path": project,
                    "paths": [
                        "/path/to/bg_photo.jpg",
                        "/path/to/card_01.jpg",
                        "/path/to/card_02.jpg"
                    ]
                }),
            ),
            step(
                3,
                "add_timeline_clip",
                "背景写真を v1 へ配置",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "placement_mode": "append",
                    "id": "clip_bg_photo",
                    "name": "Background Photo",
                    "source_path": "/path/to/bg_photo.jpg",
                    "start_ms": 0,
                    "duration_ms": 6000
                }),
            ),
            step(
                4,
                "add_timeline_track",
                "複数枚重ね用の追加ビデオトラック v3 を用意",
                json!({
                    "project_path": project,
                    "id": "v3",
                    "name": "Video 3 (Collage Top)",
                    "kind": "video"
                }),
            ),
            step(
                5,
                "append_media_clips",
                "カード写真を同時刻の overlay モードで自動上位トラックへ配置",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "placement_mode": "overlay",
                    "start_ms": 1000,
                    "default_image_duration_ms": 4000,
                    "source_paths": [
                        "/path/to/card_01.jpg",
                        "/path/to/card_02.jpg"
                    ]
                }),
            ),
            step(
                6,
                "upsert_clip_keyframe",
                "背景写真にケン・バーンズ開始ズーム（1.0）を設定",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "clip_id": "clip_bg_photo",
                    "id": "kf_bg_zoom_start",
                    "property": "zoom",
                    "time_ms": 0,
                    "value": 1.0,
                    "easing": "ease_in_out"
                }),
            ),
            step(
                7,
                "upsert_clip_keyframe",
                "背景写真にケン・バーンズ終了ズーム（1.16）を設定",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "clip_id": "clip_bg_photo",
                    "id": "kf_bg_zoom_end",
                    "property": "zoom",
                    "time_ms": 6000,
                    "value": 1.16,
                    "easing": "ease_in_out"
                }),
            ),
            step(
                8,
                "upsert_clip_keyframe",
                "背景写真に緩やかな横パンを設定",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "clip_id": "clip_bg_photo",
                    "id": "kf_bg_pan_end",
                    "property": "pan_x",
                    "time_ms": 6000,
                    "value": 0.06,
                    "easing": "ease_in_out"
                }),
            ),
            step(
                9,
                "add_clip_effect",
                "背景写真にビネット効果を加えて主役写真を引き立てる",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "clip_id": "clip_bg_photo",
                    "id": "eff_bg_vignette",
                    "kind": "vignette",
                    "intensity": 0.35
                }),
            ),
            step(
                10,
                "render_timeline_frame",
                "コラージュ重なり時刻のプレビュー PNG で構図を目視確認",
                json!({
                    "project_path": project,
                    "time_ms": 2500,
                    "output_path": "/path/to/preview_collage.png",
                    "max_width": 540
                }),
            ),
            step(
                11,
                "export_video",
                "写真コラージュ動画を MP4 書き出し",
                json!({
                    "project_path": project,
                    "output_path": "/path/to/photo_collage.mp4",
                    "mix_preset": "full_mix",
                    "include_subtitles": false
                }),
            ),
        ],
    }
}

fn recipe_multitrack_audio_ducking_and_variants() -> EditingRecipe {
    let project = "/path/to/multitrack_audio.sht";
    EditingRecipe {
        id: "multitrack_audio_ducking_and_variants".to_string(),
        title: "マルチトラック音声ダッキング＆音楽のみ別版書き出し".to_string(),
        category: EditingRecipeCategory::Audio,
        summary: "a_bgm・a_ambient・a_sfx を役割別トラックへ分離配置し、声が入る区間だけ BGM を自動減衰（ダッキング）した full_mix 本編と music_only 音楽のみ別版を同一プロジェクトから書き出すレシピ".to_string(),
        recommended_canvas: RecipeCanvasPreset {
            width: 1080,
            height: 1920,
            fps: 30,
        },
        tips: vec![
            "BGM は a_bgm、現場音やナレーションは a_ambient、効果音は a_sfx へ分けるとミックスプリセット切替が自動連携する".to_string(),
            "set_audio_mix_preset は非破壊のため、music_only へ切り替えてもダッキング規則は消えず full_mix へ戻せば復元される".to_string(),
            "export_video の mix_preset 引数で書き出し単位の別版（full_mix / music_only / voice_only）を直接指定することも可能".to_string(),
        ],
        steps: vec![
            step(
                1,
                "create_project",
                "マルチトラック音声編集用のプロジェクトを作成",
                json!({
                    "project_path": project,
                    "name": "Dual Mix Reel",
                    "width": 1080,
                    "height": 1920,
                    "fps": 30
                }),
            ),
            step(
                2,
                "add_media_assets",
                "映像・BGM・声・SE をプローブし波形ピークと尺を取得",
                json!({
                    "project_path": project,
                    "paths": [
                        "/path/to/main_video.mp4",
                        "/path/to/bgm.wav",
                        "/path/to/voiceover.wav",
                        "/path/to/shutter_sfx.wav"
                    ]
                }),
            ),
            step(
                3,
                "add_timeline_clip",
                "メイン映像を v1 へ配置",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "id": "clip_main_video",
                    "name": "Main Video",
                    "source_path": "/path/to/main_video.mp4",
                    "start_ms": 0,
                    "duration_ms": 12000
                }),
            ),
            step(
                4,
                "add_timeline_clip",
                "BGM を a_bgm トラックへ配置",
                json!({
                    "project_path": project,
                    "track_id": "a_bgm",
                    "id": "clip_bgm_theme",
                    "name": "BGM Theme",
                    "source_path": "/path/to/bgm.wav",
                    "start_ms": 0,
                    "duration_ms": 12000,
                    "volume_db": -2.0
                }),
            ),
            step(
                5,
                "add_timeline_clip",
                "現場音・ナレーションを a_ambient トラックへ配置",
                json!({
                    "project_path": project,
                    "track_id": "a_ambient",
                    "id": "clip_narration",
                    "name": "Narration",
                    "source_path": "/path/to/voiceover.wav",
                    "start_ms": 2000,
                    "duration_ms": 4500,
                    "volume_db": 0.0
                }),
            ),
            step(
                6,
                "add_timeline_clip",
                "効果音を a_sfx トラックへ配置",
                json!({
                    "project_path": project,
                    "track_id": "a_sfx",
                    "id": "clip_shutter",
                    "name": "Shutter Click",
                    "source_path": "/path/to/shutter_sfx.wav",
                    "start_ms": 7000,
                    "duration_ms": 600,
                    "volume_db": -3.0
                }),
            ),
            step(
                7,
                "upsert_ducking_rule",
                "a_ambient 再生時に a_bgm を -12 dB 自動減衰させるダッキング規則を追加",
                json!({
                    "project_path": project,
                    "id": "duck_bgm_for_voice",
                    "trigger_track_id": "a_ambient",
                    "target_track_id": "a_bgm",
                    "attenuation_db": -12.0,
                    "attack_ms": 80,
                    "release_ms": 350,
                    "enabled": true
                }),
            ),
            step(
                8,
                "set_audio_mix_preset",
                "本編向けに full_mix プリセットを有効化",
                json!({
                    "project_path": project,
                    "preset": "full_mix"
                }),
            ),
            step(
                9,
                "export_video",
                "声＋効果音＋BGMダッキング入りの本編 MP4（full_mix）を書き出し",
                json!({
                    "project_path": project,
                    "output_path": "/path/to/final_full_mix.mp4",
                    "mix_preset": "full_mix",
                    "include_subtitles": true
                }),
            ),
            step(
                10,
                "set_audio_mix_preset",
                "音楽のみ別版向けに music_only へ非破壊切替（現場音・SE 除外、BGM 原音量）",
                json!({
                    "project_path": project,
                    "preset": "music_only"
                }),
            ),
            step(
                11,
                "export_video",
                "SNS 共有・BGM 主体用途の音楽のみ別版 MP4（music_only）を書き出し",
                json!({
                    "project_path": project,
                    "output_path": "/path/to/final_music_only.mp4",
                    "mix_preset": "music_only",
                    "include_subtitles": false
                }),
            ),
        ],
    }
}

fn recipe_styled_japanese_subtitles() -> EditingRecipe {
    let project = "/path/to/japanese_subtitles.sht";
    EditingRecipe {
        id: "styled_japanese_subtitles".to_string(),
        title: "スタイル付き日本語字幕＆SRT 往復運用".to_string(),
        category: EditingRecipeCategory::Subtitle,
        summary: "独立字幕トラック sub_1 へ SRT 取り込みや日本語キューの縁取り・座布団・位置・アニメーションを設定し、SRT 書き出しとプレビュー確認後に焼き込み MP4 を生成するレシピ".to_string(),
        recommended_canvas: RecipeCanvasPreset {
            width: 1080,
            height: 1920,
            fps: 30,
        },
        tips: vec![
            "SRT 下書きを import_subtitles_srt で一括投入したあと、強調したい行だけ upsert_subtitle_cue で色・位置・アニメーションを上書きできる".to_string(),
            "字幕は render_timeline_frame の静止画と書き出した MP4 に同じ見た目で焼き込まれる（大きさは短い辺 1080px 基準）".to_string(),
            "9:16 縦動画では下部 UI（SNS 説明文）との干渉を避けるため、必要に応じて position: \"top\" や offset_y を調整する".to_string(),
        ],
        steps: vec![
            step(
                1,
                "create_project",
                "日本語字幕付き動画用の .sht プロジェクトを作成",
                json!({
                    "project_path": project,
                    "name": "Japanese Subtitled Reel",
                    "width": 1080,
                    "height": 1920,
                    "fps": 30
                }),
            ),
            step(
                2,
                "add_timeline_clip",
                "ベース映像を v1 へ配置",
                json!({
                    "project_path": project,
                    "track_id": "v1",
                    "id": "clip_base",
                    "name": "Base Footage",
                    "source_path": "/path/to/footage.mp4",
                    "start_ms": 0,
                    "duration_ms": 8000
                }),
            ),
            step(
                3,
                "import_subtitles_srt",
                "既存の日本語 SRT テキストを sub_1 トラックへ一括インポート",
                json!({
                    "project_path": project,
                    "track_id": "sub_1",
                    "replace_existing": true,
                    "srt": "1\n00:00:00,400 --> 00:00:03,000\n夕暮れの海辺を歩く\n\n2\n00:00:03,400 --> 00:00:06,500\n今日いちばんのハイライト！\n"
                }),
            ),
            step(
                4,
                "upsert_subtitle_cue",
                "見出し用日本語テロップを縁取り・半透明背景・SlideUp 付きで配置",
                json!({
                    "project_path": project,
                    "track_id": "sub_1",
                    "id": "cue_highlight",
                    "start_ms": 3400,
                    "end_ms": 6500,
                    "text": "今日いちばんのハイライト！",
                    "style": {
                        "font_size": 56,
                        "color_hex": "#ffea54",
                        "outline_color_hex": "#101010",
                        "outline_width": 3.0,
                        "background_hex": "#141428",
                        "background_opacity": 0.72,
                        "position": "top",
                        "animation": "slide_up"
                    }
                }),
            ),
            step(
                5,
                "export_subtitles_srt",
                "編集後の字幕トラックを標準 SRT として出力してタイムコードを検算",
                json!({
                    "project_path": project,
                    "track_id": "sub_1"
                }),
            ),
            step(
                6,
                "render_timeline_frame",
                "字幕表示中の時刻でプレビュー PNG を生成し視認性を確認",
                json!({
                    "project_path": project,
                    "time_ms": 4200,
                    "output_path": "/path/to/preview_jp_sub.png",
                    "max_width": 540
                }),
            ),
            step(
                7,
                "export_video",
                "スタイル付き日本語字幕を焼き込んだ MP4 を書き出し",
                json!({
                    "project_path": project,
                    "output_path": "/path/to/subtitled_reel.mp4",
                    "mix_preset": "full_mix",
                    "include_subtitles": true
                }),
            ),
        ],
    }
}
