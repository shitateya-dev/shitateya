use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum ProjectError {
    #[error("Project not found: {0}")]
    NotFound(String),
    #[error("Layer not found: {0}")]
    LayerNotFound(String),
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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMode {
    Photo,
    Timeline,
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
    pub adjustment: ColorAdjustment,
    pub locked: bool,
}

impl Layer {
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
        self.adjustment.validate()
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
    pub layers: Vec<Layer>,
    pub active_workspace: WorkspaceMode,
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
            layers: Vec::new(),
            active_workspace: WorkspaceMode::Photo,
        })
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
        if let Some(ref crop) = self.crop {
            crop.validate_against(&self.canvas)?;
        }
        let mut seen_ids = std::collections::HashSet::with_capacity(self.layers.len());
        for layer in &self.layers {
            if layer.id.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Layer id must not be empty".to_string(),
                ));
            }
            if !seen_ids.insert(layer.id.as_str()) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate layer id in project document: {}",
                    layer.id
                )));
            }
            layer.validate()?;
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
}

#[derive(Debug, Clone)]
pub struct ProjectHistory {
    current: ProjectDocument,
    undo_stack: Vec<ProjectDocument>,
    redo_stack: Vec<ProjectDocument>,
}

impl ProjectHistory {
    pub fn new(initial: ProjectDocument) -> Self {
        Self {
            current: initial,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    pub fn current(&self) -> &ProjectDocument {
        &self.current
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
