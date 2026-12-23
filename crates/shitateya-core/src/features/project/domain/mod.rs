pub mod asset_links;
pub mod bible_sync;
pub mod color_adjust;
pub mod hub;
pub mod layer_specs;
pub mod production;
pub mod retouch;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use color_adjust::{HslAdjustment, HslBandAdjustment, LevelsAdjustment, LevelsChannel};
pub use hub::{
    DialogDirs, DialogKind, DiscoveredProjectFile, ProjectHubConfig, ProjectHubSnapshot,
    ProjectSourceKind, RecentProjectEntry, RegisteredFolder,
};
pub use layer_specs::{
    validate_hex_color, LayerEffectEntry, LayerEffectKind, LayerTransform,
    Model3dLayerEnvironmentPreset, Model3dLayerPatch, Model3dLayerSpec, ShapeKind, ShapeLayerPatch,
    ShapeLayerSpec, TextAlign, TextLayerPatch, TextLayerSpec,
};
pub use production::{
    can_share_settings_between, is_standalone_production, reconcile_production_context,
    ProductionDeliverableKind, ProjectProductionContext, SeriesEpisodeRecord, SeriesRecord,
};
pub use retouch::{
    BrushStrokeMode, CanvasSelection, ColorWheelOffset, ColorWheelsSpec, CurveControlPoint,
    LayerBrushStroke, ProjectToneCurve, SelectionShape, MAX_CURVE_CONTROL_POINTS,
};

pub const PROJECT_FILE_EXTENSION: &str = "sht";

/// Formats a user-facing Japanese error message for corrupted, truncated, or unreadable
/// `.sht` / `.json` project files with recovery guidance.
pub fn format_corrupt_project_file_error(path: &str, detail: &str) -> String {
    format!(
        "プロジェクトファイル '{path}' を読み込めません（破損または途中切れの可能性があります。バックアップからの復元を確認してください）: {detail}"
    )
}

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum ProjectError {
    #[error("Project not found: {0}")]
    NotFound(String),
    #[error("Layer not found: {0}")]
    LayerNotFound(String),
    #[error("Media asset not found: {0}")]
    MediaAssetNotFound(String),
    #[error("Invalid project specification: {0}")]
    InvalidSpec(String),
    #[error("Nothing to undo")]
    NothingToUndo,
    #[error("Nothing to redo")]
    NothingToRedo,
    #[error("Storage failure: {0}")]
    Storage(String),
    #[error("PSD import failure: {0}")]
    PsdImport(String),
    #[error("Media probe failure: {0}")]
    MediaProbe(String),
}

/// Normalizes a save destination path so projects use the standard `.sht`
/// extension unless an explicit `.sht` or backward-compatible `.json` extension
/// is already present.
pub fn normalize_project_save_path(raw_path: &str) -> Result<String, ProjectError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Project save path must not be empty".to_string(),
        ));
    }
    if trimmed.contains('\0') {
        return Err(ProjectError::InvalidSpec(
            "Project save path must not contain NUL characters".to_string(),
        ));
    }
    if trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err(ProjectError::InvalidSpec(
            "Project save path must specify a file name, not a directory".to_string(),
        ));
    }
    let file_name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let lower_name = file_name.to_ascii_lowercase();
    let stem = if lower_name.ends_with(".sht") {
        &file_name[..file_name.len() - 4]
    } else if lower_name.ends_with(".json") {
        &file_name[..file_name.len() - 5]
    } else {
        file_name
    };
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || lower_name == ".sht"
        || lower_name == ".json"
        || stem.trim().is_empty()
    {
        return Err(ProjectError::InvalidSpec(
            "Project save path must include a valid file stem".to_string(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".sht") || lower.ends_with(".json") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{trimmed}.{PROJECT_FILE_EXTENSION}"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMode {
    Photo,
    Timeline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaAssetKind {
    Image,
    Video,
    Audio,
    Psd,
    #[serde(rename = "model3d")]
    Model3d,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProbedMediaMetadata {
    pub name: String,
    pub path: String,
    pub kind: MediaAssetKind,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u32>,
    pub fps: Option<f64>,
    #[serde(default)]
    pub waveform_peaks: Vec<f64>,
    pub file_size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_alpha: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaAsset {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: MediaAssetKind,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u32>,
    pub fps: Option<f64>,
    #[serde(default)]
    pub waveform_peaks: Vec<f64>,
    #[serde(default)]
    pub file_size_bytes: u64,
    /// `None` preserves backward compatibility (allowed by default);
    /// `Some(false)` marks a redistribution-restricted original that must never be copied into bundles.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redistributable: Option<bool>,
}

impl MediaAsset {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.id.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Media asset id must not be empty".to_string(),
            ));
        }
        if self.name.trim().is_empty() || self.path.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Media asset name and path must not be empty".to_string(),
            ));
        }
        if let Some(fps) = self.fps {
            if !fps.is_finite() || fps <= 0.0 || fps > 480.0 {
                return Err(ProjectError::InvalidSpec(
                    "Media asset FPS must be finite and within (0, 480]".to_string(),
                ));
            }
        }
        for &peak in &self.waveform_peaks {
            if !peak.is_finite() || !(0.0..=1.0).contains(&peak) {
                return Err(ProjectError::InvalidSpec(
                    "Media asset waveform peaks must remain within [0.0, 1.0]".to_string(),
                ));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CanvasSpec {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub background_hex: String,
}

impl CanvasSpec {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.width == 0 || self.height == 0 {
            return Err(ProjectError::InvalidSpec(
                "Canvas width and height must be positive".to_string(),
            ));
        }
        if self.width > 16_384 || self.height > 16_384 {
            return Err(ProjectError::InvalidSpec(
                "Canvas dimensions exceed 16384px limit".to_string(),
            ));
        }
        if self.fps == 0 || self.fps > 240 {
            return Err(ProjectError::InvalidSpec(
                "Canvas FPS must be between 1 and 240".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    SoftLight,
    HardLight,
    ColorDodge,
    ColorBurn,
    #[serde(alias = "add")]
    LinearDodge,
    LinearBurn,
    Difference,
    Exclusion,
    Hue,
    Saturation,
    Color,
    Luminosity,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorAdjustment {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
    pub sharpness: f64,
    pub vignette: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub levels: Option<LevelsAdjustment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hsl: Option<HslAdjustment>,
}

impl Default for ColorAdjustment {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            tint: 0.0,
            sharpness: 0.0,
            vignette: 0.0,
            levels: None,
            hsl: None,
        }
    }
}

impl ColorAdjustment {
    pub fn validate(&self) -> Result<(), ProjectError> {
        let values = [
            ("exposure", self.exposure, -5.0, 5.0),
            ("contrast", self.contrast, -1.0, 1.0),
            ("highlights", self.highlights, -1.0, 1.0),
            ("shadows", self.shadows, -1.0, 1.0),
            ("saturation", self.saturation, -1.0, 1.0),
            ("temperature", self.temperature, -1.0, 1.0),
            ("tint", self.tint, -1.0, 1.0),
            ("sharpness", self.sharpness, 0.0, 1.0),
            ("vignette", self.vignette, -1.0, 1.0),
        ];
        for (name, val, min, max) in values {
            if !val.is_finite() || val < min || val > max {
                return Err(ProjectError::InvalidSpec(format!(
                    "{name} must be finite and within [{min}, {max}]"
                )));
            }
        }
        if let Some(ref levels) = self.levels {
            levels.validate()?;
        }
        if let Some(ref hsl) = self.hsl {
            hsl.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub rotation_deg: f64,
}

impl CropRect {
    pub fn validate_against(&self, canvas: &CanvasSpec) -> Result<(), ProjectError> {
        if self.width == 0 || self.height == 0 {
            return Err(ProjectError::InvalidSpec(
                "Crop width and height must be positive".to_string(),
            ));
        }
        if self.x.saturating_add(self.width) > canvas.width
            || self.y.saturating_add(self.height) > canvas.height
        {
            return Err(ProjectError::InvalidSpec(
                "Crop rectangle must stay within canvas bounds".to_string(),
            ));
        }
        if !self.rotation_deg.is_finite() || !(-360.0..=360.0).contains(&self.rotation_deg) {
            return Err(ProjectError::InvalidSpec(
                "Crop rotation must be between -360 and 360 degrees".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayerKind {
    Image,
    Adjustment,
    Text,
    SolidFill,
    #[serde(rename = "model3d")]
    Model3d,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Layer {
    pub id: String,
    pub name: String,
    pub kind: LayerKind,
    pub visible: bool,
    pub opacity: f64,
    pub blend_mode: BlendMode,
    pub source_path: Option<String>,
    #[serde(default, alias = "color_adjust")]
    pub adjustment: ColorAdjustment,
    pub locked: bool,
    #[serde(default)]
    pub transform: LayerTransform,
    #[serde(default)]
    pub effects: Vec<LayerEffectEntry>,
    #[serde(default)]
    pub text_spec: Option<TextLayerSpec>,
    #[serde(default)]
    pub shape_spec: Option<ShapeLayerSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model3d_spec: Option<Model3dLayerSpec>,
    #[serde(default)]
    pub brush_strokes: Vec<LayerBrushStroke>,
    #[serde(default)]
    pub mask_disabled: bool,
    #[serde(default)]
    pub mask_inverted: bool,
}

impl Layer {
    pub fn new_basic(
        id: String,
        name: String,
        kind: LayerKind,
        source_path: Option<String>,
    ) -> Self {
        Self {
            id,
            name,
            kind,
            visible: true,
            opacity: 1.0,
            blend_mode: BlendMode::Normal,
            source_path,
            adjustment: ColorAdjustment::default(),
            locked: false,
            transform: LayerTransform::default(),
            effects: Vec::new(),
            text_spec: None,
            shape_spec: None,
            fill_hex: None,
            model3d_spec: None,
            brush_strokes: Vec::new(),
            mask_disabled: false,
            mask_inverted: false,
        }
    }

    pub fn new_model3d(
        id: String,
        name: String,
        source_path: String,
        spec: Model3dLayerSpec,
    ) -> Self {
        Self {
            model3d_spec: Some(spec),
            ..Self::new_basic(id, name, LayerKind::Model3d, Some(source_path))
        }
    }

    pub fn new_text(id: String, name: String, spec: TextLayerSpec) -> Self {
        Self {
            text_spec: Some(spec),
            ..Self::new_basic(id, name, LayerKind::Text, None)
        }
    }

    pub fn new_shape(id: String, name: String, spec: ShapeLayerSpec) -> Self {
        Self {
            shape_spec: Some(spec),
            ..Self::new_basic(id, name, LayerKind::SolidFill, None)
        }
    }

    pub fn new_solid_fill(id: String, name: String, fill_hex: String) -> Self {
        Self {
            fill_hex: Some(fill_hex),
            ..Self::new_basic(id, name, LayerKind::SolidFill, None)
        }
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.name.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Layer name must not be empty".to_string(),
            ));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(ProjectError::InvalidSpec(
                "Layer opacity must be between 0.0 and 1.0".to_string(),
            ));
        }
        self.adjustment.validate()?;
        self.transform.validate()?;
        if let Some(ref text_spec) = self.text_spec {
            text_spec.validate()?;
        }
        if let Some(ref shape_spec) = self.shape_spec {
            shape_spec.validate()?;
        }
        if let Some(ref fill_hex) = self.fill_hex {
            validate_hex_color("fill_hex", fill_hex)?;
        }
        if let Some(ref model3d_spec) = self.model3d_spec {
            model3d_spec.validate()?;
        }
        if self.kind == LayerKind::Model3d {
            let has_source = self
                .source_path
                .as_deref()
                .is_some_and(|p| !p.trim().is_empty());
            if !has_source {
                return Err(ProjectError::InvalidSpec(
                    "3D model layer requires a non-empty source_path (.glb, .gltf, .obj, or .stl)"
                        .to_string(),
                ));
            }
        }
        let mut seen_effect_ids = std::collections::HashSet::with_capacity(self.effects.len());
        for effect in &self.effects {
            effect.validate()?;
            if !seen_effect_ids.insert(effect.id.as_str()) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate layer effect id '{}' on layer '{}'",
                    effect.id, self.id
                )));
            }
        }
        let mut seen_stroke_ids =
            std::collections::HashSet::with_capacity(self.brush_strokes.len());
        for stroke in &self.brush_strokes {
            stroke.validate()?;
            if !seen_stroke_ids.insert(stroke.id.as_str()) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate brush stroke id '{}' on layer '{}'",
                    stroke.id, self.id
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectDocument {
    pub id: String,
    pub name: String,
    pub revision: u32,
    pub created_at: String,
    pub updated_at: String,
    pub canvas: CanvasSpec,
    pub crop: Option<CropRect>,
    pub master_adjustment: ColorAdjustment,
    #[serde(default)]
    pub tone_curve: ProjectToneCurve,
    #[serde(default)]
    pub color_wheels: ColorWheelsSpec,
    #[serde(default)]
    pub selection: Option<CanvasSelection>,
    pub layers: Vec<Layer>,
    #[serde(default)]
    pub media_pool: Vec<MediaAsset>,
    pub active_workspace: WorkspaceMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub production_context: Option<ProjectProductionContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bible: Option<bible_sync::ProjectBibleDocument>,
}

impl ProjectDocument {
    pub fn new(
        id: String,
        name: String,
        canvas: CanvasSpec,
        timestamp: String,
    ) -> Result<Self, ProjectError> {
        if name.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Project name must not be empty".to_string(),
            ));
        }
        canvas.validate()?;
        Ok(Self {
            id,
            name: name.trim().to_string(),
            revision: 1,
            created_at: timestamp.clone(),
            updated_at: timestamp,
            canvas,
            crop: None,
            master_adjustment: ColorAdjustment::default(),
            tone_curve: ProjectToneCurve::default(),
            color_wheels: ColorWheelsSpec::default(),
            selection: None,
            layers: Vec::new(),
            media_pool: Vec::new(),
            active_workspace: WorkspaceMode::Photo,
            production_context: None,
            bible: None,
        })
    }

    pub fn rename(&mut self, new_name: &str) -> Result<(), ProjectError> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Project name must not be empty".to_string(),
            ));
        }
        self.name = trimmed.to_string();
        Ok(())
    }

    pub fn set_production_context(
        &mut self,
        context: Option<ProjectProductionContext>,
    ) -> Result<(), ProjectError> {
        if let Some(ref ctx) = context {
            ctx.validate()?;
        }
        self.production_context = context;
        Ok(())
    }

    pub fn set_bible_document(
        &mut self,
        bible: Option<bible_sync::ProjectBibleDocument>,
    ) -> Result<(), ProjectError> {
        if let Some(ref doc) = bible {
            doc.validate()?;
        }
        self.bible = bible;
        Ok(())
    }

    pub fn touch(&mut self, timestamp: String) {
        self.revision = self.revision.saturating_add(1);
        self.updated_at = timestamp;
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.id.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Project id must not be empty".to_string(),
            ));
        }
        if self.name.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Project name must not be empty".to_string(),
            ));
        }
        self.canvas.validate()?;
        self.master_adjustment.validate()?;
        self.tone_curve.validate()?;
        self.color_wheels.validate()?;
        if let Some(ref crop) = self.crop {
            crop.validate_against(&self.canvas)?;
        }
        if let Some(ref selection) = self.selection {
            selection.validate_against(&self.canvas)?;
        }
        if let Some(ref production_context) = self.production_context {
            production_context.validate()?;
        }
        if let Some(ref bible) = self.bible {
            bible.validate()?;
        }
        let mut seen_layer_ids = std::collections::HashSet::with_capacity(self.layers.len());
        for layer in &self.layers {
            if layer.id.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Layer id must not be empty".to_string(),
                ));
            }
            if !seen_layer_ids.insert(layer.id.as_str()) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate layer id in project document: {}",
                    layer.id
                )));
            }
            layer.validate()?;
        }
        let mut seen_asset_ids = std::collections::HashSet::with_capacity(self.media_pool.len());
        for asset in &self.media_pool {
            if !seen_asset_ids.insert(asset.id.as_str()) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate media asset id in project document: {}",
                    asset.id
                )));
            }
            asset.validate()?;
        }
        Ok(())
    }

    pub fn reorder_layers(&mut self, ordered_ids: &[String]) -> Result<(), ProjectError> {
        if ordered_ids.len() != self.layers.len() {
            return Err(ProjectError::InvalidSpec(
                "Layer reorder list must include every layer exactly once".to_string(),
            ));
        }
        let mut reordered = Vec::with_capacity(self.layers.len());
        for target_id in ordered_ids {
            let found = self
                .layers
                .iter()
                .find(|layer| &layer.id == target_id)
                .cloned()
                .ok_or_else(|| ProjectError::LayerNotFound(target_id.clone()))?;
            if reordered
                .iter()
                .any(|existing: &Layer| existing.id == found.id)
            {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate layer id in reorder list: {target_id}"
                )));
            }
            reordered.push(found);
        }
        self.layers = reordered;
        Ok(())
    }

    pub fn add_text_layer(
        &mut self,
        id: String,
        name: String,
        spec: TextLayerSpec,
    ) -> Result<(), ProjectError> {
        self.ensure_unique_layer_id(&id)?;
        let layer = Layer::new_text(id, name.trim().to_string(), spec);
        layer.validate()?;
        self.layers.push(layer);
        Ok(())
    }

    pub fn add_shape_layer(
        &mut self,
        id: String,
        name: String,
        spec: ShapeLayerSpec,
    ) -> Result<(), ProjectError> {
        self.add_shape_layer_at(id, name, spec, None, None)
    }

    pub fn add_shape_layer_at(
        &mut self,
        id: String,
        name: String,
        spec: ShapeLayerSpec,
        x: Option<f64>,
        y: Option<f64>,
    ) -> Result<(), ProjectError> {
        self.ensure_unique_layer_id(&id)?;
        let mut layer = Layer::new_shape(id, name.trim().to_string(), spec);
        if x.is_some() || y.is_some() {
            if let Some(ref shape_spec) = layer.shape_spec {
                apply_shape_top_left_position(
                    &mut layer.transform,
                    &self.canvas,
                    shape_spec,
                    x,
                    y,
                )?;
            }
        }
        layer.validate()?;
        self.layers.push(layer);
        Ok(())
    }

    /// Updates an existing unlocked text layer's `TextLayerSpec` in place while preserving
    /// its transform, opacity, blend mode, visibility, effects, and brush strokes.
    pub fn update_text_layer(
        &mut self,
        layer_id: &str,
        patch: TextLayerPatch,
    ) -> Result<(), ProjectError> {
        let layer = self.find_unlocked_layer_mut(layer_id, "updated")?;
        if layer.kind != LayerKind::Text && layer.text_spec.is_none() {
            return Err(ProjectError::InvalidSpec(format!(
                "Layer '{layer_id}' is not a text layer (kind: {:?}); use update_text_layer only on text layers",
                layer.kind
            )));
        }
        let current = layer.text_spec.clone().unwrap_or_default();
        let next_spec = patch.apply_to(&current)?;
        layer.text_spec = Some(next_spec);
        layer.validate()
    }

    /// Updates an existing unlocked shape layer's `ShapeLayerSpec` in place while preserving
    /// its transform, opacity, blend mode, visibility, effects, and brush strokes.
    /// When `patch.x` and/or `patch.y` are provided, updates `transform.offset_x` / `offset_y`
    /// so the shape's top-left corner sits at the requested canvas pixel coordinate.
    pub fn update_shape_layer(
        &mut self,
        layer_id: &str,
        patch: ShapeLayerPatch,
    ) -> Result<(), ProjectError> {
        let canvas = self.canvas.clone();
        let layer = self.find_unlocked_layer_mut(layer_id, "updated")?;
        let Some(current) = layer.shape_spec.clone() else {
            return Err(ProjectError::InvalidSpec(format!(
                "Layer '{layer_id}' is not a shape layer; use update_shape_layer only on shape layers"
            )));
        };
        let next_spec = patch.apply_to(&current)?;
        let mut next_transform = layer.transform.clone();
        if patch.x.is_some() || patch.y.is_some() {
            apply_shape_top_left_position(
                &mut next_transform,
                &canvas,
                &next_spec,
                patch.x,
                patch.y,
            )?;
        }
        next_transform.validate()?;
        layer.shape_spec = Some(next_spec);
        layer.transform = next_transform;
        layer.validate()
    }

    pub fn add_solid_fill_layer(
        &mut self,
        id: String,
        name: String,
        fill_hex: String,
    ) -> Result<(), ProjectError> {
        self.ensure_unique_layer_id(&id)?;
        let trimmed_hex = fill_hex.trim();
        if trimmed_hex.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Solid fill layer requires a fill color: specify 'fill_hex' as #RRGGBB or #RRGGBBAA (e.g. \"#1e293b\")"
                    .to_string(),
            ));
        }
        validate_hex_color("fill_hex", trimmed_hex)?;
        let layer = Layer::new_solid_fill(id, name.trim().to_string(), trimmed_hex.to_string());
        layer.validate()?;
        self.layers.push(layer);
        Ok(())
    }

    pub fn add_model3d_layer(
        &mut self,
        id: String,
        name: String,
        source_path: String,
        spec: Model3dLayerSpec,
    ) -> Result<(), ProjectError> {
        self.ensure_unique_layer_id(&id)?;
        let trimmed_source = source_path.trim();
        if trimmed_source.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "3D model layer requires a non-empty source_path (.glb, .gltf, .obj, or .stl)"
                    .to_string(),
            ));
        }
        let layer = Layer::new_model3d(
            id,
            name.trim().to_string(),
            trimmed_source.to_string(),
            spec,
        );
        layer.validate()?;
        self.layers.push(layer);
        Ok(())
    }

    pub fn update_model3d_layer(
        &mut self,
        layer_id: &str,
        patch: Model3dLayerPatch,
    ) -> Result<(), ProjectError> {
        let layer = self.find_unlocked_layer_mut(layer_id, "updated")?;
        if layer.kind != LayerKind::Model3d && layer.model3d_spec.is_none() {
            return Err(ProjectError::InvalidSpec(format!(
                "Layer '{layer_id}' is not a 3D model layer (kind: {:?})",
                layer.kind
            )));
        }
        let current = layer.model3d_spec.clone().unwrap_or_default();
        let next_spec = patch.apply_to(&current)?;
        layer.model3d_spec = Some(next_spec);
        layer.validate()
    }

    /// Duplicates an existing layer directly above the source in painter's order.
    /// All non-destructive specs, transforms, and effects are preserved, and the
    /// duplicated layer starts unlocked for immediate editing.
    pub fn duplicate_layer(
        &mut self,
        layer_id: &str,
        new_layer_id: String,
    ) -> Result<Layer, ProjectError> {
        self.ensure_unique_layer_id(&new_layer_id)?;
        let source_idx = self
            .layers
            .iter()
            .position(|layer| layer.id == layer_id)
            .ok_or_else(|| ProjectError::LayerNotFound(layer_id.to_string()))?;

        let mut duplicated = self.layers[source_idx].clone();
        duplicated.id = new_layer_id;
        duplicated.name = format!("{} Copy", duplicated.name);
        duplicated.locked = false;
        duplicated.validate()?;
        self.layers.insert(source_idx + 1, duplicated.clone());
        Ok(duplicated)
    }

    /// Removes a layer from the document. Locked layers are protected and fail
    /// with `ProjectError::InvalidSpec`.
    pub fn remove_layer(&mut self, layer_id: &str) -> Result<Layer, ProjectError> {
        let idx = self
            .layers
            .iter()
            .position(|layer| layer.id == layer_id)
            .ok_or_else(|| ProjectError::LayerNotFound(layer_id.to_string()))?;
        if self.layers[idx].locked {
            return Err(ProjectError::InvalidSpec(format!(
                "Layer '{layer_id}' is locked and cannot be removed"
            )));
        }
        Ok(self.layers.remove(idx))
    }

    pub fn rename_layer(&mut self, layer_id: &str, new_name: String) -> Result<(), ProjectError> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Layer name must not be empty".to_string(),
            ));
        }
        let layer = self.find_unlocked_layer_mut(layer_id, "renamed")?;
        layer.name = trimmed.to_string();
        Ok(())
    }

    pub fn set_layer_locked(&mut self, layer_id: &str, locked: bool) -> Result<(), ProjectError> {
        let layer = self
            .layers
            .iter_mut()
            .find(|item| item.id == layer_id)
            .ok_or_else(|| ProjectError::LayerNotFound(layer_id.to_string()))?;
        layer.locked = locked;
        Ok(())
    }

    pub fn set_layer_transform(
        &mut self,
        layer_id: &str,
        transform: LayerTransform,
    ) -> Result<(), ProjectError> {
        transform.validate()?;
        let layer = self.find_unlocked_layer_mut(layer_id, "transformed")?;
        layer.transform = transform;
        Ok(())
    }

    pub fn add_layer_effect(
        &mut self,
        layer_id: &str,
        effect: LayerEffectEntry,
    ) -> Result<(), ProjectError> {
        effect.validate()?;
        let layer = self.find_unlocked_layer_mut(layer_id, "modified with effects")?;
        if let Some(existing) = layer.effects.iter_mut().find(|item| item.id == effect.id) {
            *existing = effect;
        } else {
            layer.effects.push(effect);
        }
        Ok(())
    }

    pub fn remove_layer_effect(
        &mut self,
        layer_id: &str,
        effect_id: &str,
    ) -> Result<LayerEffectEntry, ProjectError> {
        let layer = self.find_unlocked_layer_mut(layer_id, "modified with effects")?;
        let idx = layer
            .effects
            .iter()
            .position(|item| item.id == effect_id)
            .ok_or_else(|| {
                ProjectError::InvalidSpec(format!(
                    "Layer effect '{effect_id}' not found on layer '{layer_id}'"
                ))
            })?;
        Ok(layer.effects.remove(idx))
    }

    pub fn set_tone_curve(&mut self, tone_curve: ProjectToneCurve) -> Result<(), ProjectError> {
        tone_curve.validate()?;
        self.tone_curve = tone_curve;
        Ok(())
    }

    pub fn set_color_wheels(&mut self, color_wheels: ColorWheelsSpec) -> Result<(), ProjectError> {
        color_wheels.validate()?;
        self.color_wheels = color_wheels;
        Ok(())
    }

    pub fn set_selection(&mut self, selection: CanvasSelection) -> Result<(), ProjectError> {
        selection.validate_against(&self.canvas)?;
        self.selection = Some(selection);
        Ok(())
    }

    pub fn clear_selection(&mut self) {
        self.selection = None;
    }

    pub fn append_layer_brush_stroke(
        &mut self,
        layer_id: &str,
        mut stroke: LayerBrushStroke,
    ) -> Result<(), ProjectError> {
        if stroke.selection.is_none() {
            stroke.selection = self.selection.clone();
        }
        stroke.validate()?;
        if let Some(ref sel) = stroke.selection {
            sel.validate_against(&self.canvas)?;
        }
        let layer = self.find_unlocked_layer_mut(layer_id, "painted or masked")?;
        if layer
            .brush_strokes
            .iter()
            .any(|existing| existing.id == stroke.id)
        {
            return Err(ProjectError::InvalidSpec(format!(
                "Duplicate brush stroke id '{}' on layer '{}'",
                stroke.id, layer_id
            )));
        }
        layer.brush_strokes.push(stroke);
        Ok(())
    }

    pub fn clear_layer_brush_strokes(&mut self, layer_id: &str) -> Result<(), ProjectError> {
        let layer = self.find_unlocked_layer_mut(layer_id, "cleared of brush strokes")?;
        layer.brush_strokes.clear();
        Ok(())
    }

    pub fn set_layer_mask_options(
        &mut self,
        layer_id: &str,
        disabled: bool,
        inverted: bool,
    ) -> Result<(), ProjectError> {
        let layer = self.find_unlocked_layer_mut(layer_id, "updated for layer mask options")?;
        layer.mask_disabled = disabled;
        layer.mask_inverted = inverted;
        Ok(())
    }

    /// Updates canvas dimensions, frame rate, and optional background color mid-edit.
    /// Existing crop and selection rectangles are clamped (or cleared if collapsed) so
    /// the document always remains valid after resizing.
    pub fn update_canvas_settings(
        &mut self,
        width: u32,
        height: u32,
        fps: u32,
        background_hex: Option<String>,
    ) -> Result<(), ProjectError> {
        if !(16..=7_680).contains(&width) || !(16..=7_680).contains(&height) {
            return Err(ProjectError::InvalidSpec(format!(
                "Canvas width and height must be between 16 and 7680 px (got {width}x{height})"
            )));
        }
        if !(1..=240).contains(&fps) {
            return Err(ProjectError::InvalidSpec(format!(
                "Canvas FPS must be between 1 and 240 (got {fps})"
            )));
        }
        let next_bg = match background_hex {
            Some(hex) => {
                let trimmed = hex.trim();
                validate_hex_color("background_hex", trimmed)?;
                trimmed.to_string()
            }
            None => self.canvas.background_hex.clone(),
        };
        let next_canvas = CanvasSpec {
            width,
            height,
            fps,
            background_hex: next_bg,
        };
        next_canvas.validate()?;
        self.canvas = next_canvas;

        if let Some(ref mut crop) = self.crop {
            if crop.x >= width || crop.y >= height {
                self.crop = None;
            } else {
                crop.width = crop.width.min(width.saturating_sub(crop.x));
                crop.height = crop.height.min(height.saturating_sub(crop.y));
                if crop.width == 0 || crop.height == 0 {
                    self.crop = None;
                }
            }
        }
        if let Some(ref mut sel) = self.selection {
            let max_w = f64::from(width);
            let max_h = f64::from(height);
            if sel.x >= max_w || sel.y >= max_h {
                self.selection = None;
            } else {
                sel.width = sel.width.min(max_w - sel.x);
                sel.height = sel.height.min(max_h - sel.y);
                if sel.width <= 0.0 || sel.height <= 0.0 {
                    self.selection = None;
                }
            }
        }
        Ok(())
    }

    fn ensure_unique_layer_id(&self, id: &str) -> Result<(), ProjectError> {
        if id.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Layer id must not be empty".to_string(),
            ));
        }
        if self.layers.iter().any(|layer| layer.id == id) {
            return Err(ProjectError::InvalidSpec(format!(
                "Duplicate layer id in project document: {id}"
            )));
        }
        Ok(())
    }

    fn find_unlocked_layer_mut(
        &mut self,
        layer_id: &str,
        action: &str,
    ) -> Result<&mut Layer, ProjectError> {
        let layer = self
            .layers
            .iter_mut()
            .find(|item| item.id == layer_id)
            .ok_or_else(|| ProjectError::LayerNotFound(layer_id.to_string()))?;
        if layer.locked {
            return Err(ProjectError::InvalidSpec(format!(
                "Layer '{layer_id}' is locked and cannot be {action}"
            )));
        }
        Ok(layer)
    }
}

#[derive(Debug, Clone)]
pub struct ProjectHistory {
    current: ProjectDocument,
    undo_stack: Vec<ProjectDocument>,
    redo_stack: Vec<ProjectDocument>,
    file_path: Option<String>,
}

/// Computes `transform.offset_x` / `transform.offset_y` so a shape's top-left corner sits at the
/// requested canvas pixel coordinate `(x, y)`. Omitted axes keep their current offset.
fn apply_shape_top_left_position(
    transform: &mut LayerTransform,
    canvas: &CanvasSpec,
    spec: &ShapeLayerSpec,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), ProjectError> {
    if let Some(nx) = x {
        if !nx.is_finite() || !(-32_768.0..=32_768.0).contains(&nx) {
            return Err(ProjectError::InvalidSpec(format!(
                "Shape layer x must be finite and within [-32768.0, 32768.0] (got {nx})"
            )));
        }
        let eff_w = spec.effective_width(canvas.width) * transform.scale_x;
        transform.offset_x = (nx + eff_w * 0.5) - f64::from(canvas.width) * 0.5;
    }
    if let Some(ny) = y {
        if !ny.is_finite() || !(-32_768.0..=32_768.0).contains(&ny) {
            return Err(ProjectError::InvalidSpec(format!(
                "Shape layer y must be finite and within [-32768.0, 32768.0] (got {ny})"
            )));
        }
        let eff_h = spec.effective_height(canvas.height) * transform.scale_y;
        transform.offset_y = (ny + eff_h * 0.5) - f64::from(canvas.height) * 0.5;
    }
    Ok(())
}

impl ProjectHistory {
    pub fn new(initial: ProjectDocument) -> Self {
        Self {
            current: initial,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            file_path: None,
        }
    }

    pub fn with_file_path(initial: ProjectDocument, file_path: Option<String>) -> Self {
        Self {
            current: initial,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            file_path,
        }
    }

    pub fn current(&self) -> &ProjectDocument {
        &self.current
    }

    pub fn file_path(&self) -> Option<&str> {
        self.file_path.as_deref()
    }

    pub fn set_file_path(&mut self, path: Option<String>) {
        self.file_path = path;
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn commit(&mut self, next: ProjectDocument) {
        self.undo_stack.push(self.current.clone());
        self.current = next;
        self.redo_stack.clear();
    }

    pub fn undo(&mut self) -> Result<&ProjectDocument, ProjectError> {
        let previous = self.undo_stack.pop().ok_or(ProjectError::NothingToUndo)?;
        self.redo_stack.push(self.current.clone());
        self.current = previous;
        Ok(&self.current)
    }

    pub fn redo(&mut self) -> Result<&ProjectDocument, ProjectError> {
        let next = self.redo_stack.pop().ok_or(ProjectError::NothingToRedo)?;
        self.undo_stack.push(self.current.clone());
        self.current = next;
        Ok(&self.current)
    }
}
