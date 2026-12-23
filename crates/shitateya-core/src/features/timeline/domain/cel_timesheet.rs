//! Pure domain model and step (non-interpolated) evaluator for cel timesheets (Issue #490).
//!
//! Zero filesystem, image, or process I/O. Rendering and MP4 export live in
//! `adapters::cel_timesheet_renderer`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::TimelineError;

/// Single exposure run on one cel layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CelExposureRun {
    /// 0-based inclusive start frame.
    pub start_frame: u32,
    /// Positive frame span (`1` = ones, `2` = twos, `3` = threes, etc.).
    pub duration_frames: u32,
    /// Referenced drawing key in `CelSheetLayer::cells`, or `None` for an empty (blank) cel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell_key: Option<String>,
    /// Marks a held drawing ("止め").
    #[serde(default)]
    pub hold: bool,
}

/// One stacked layer in a cel timesheet (e.g. 背景 / 体 / 目 / 口).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CelSheetLayer {
    pub id: String,
    pub name: String,
    /// Lower z_order renders first (background = 0, body = 1, eyes = 2, mouth = 3).
    pub z_order: i32,
    /// Shared drawing table: updating one entry immediately updates every exposure referencing it.
    #[serde(default)]
    pub cells: BTreeMap<String, String>,
    /// Non-overlapping exposure runs ordered by `start_frame`.
    #[serde(default)]
    pub exposures: Vec<CelExposureRun>,
}

/// Authoritative cel timesheet specification persisted inside `.sht`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CelTimesheetSpec {
    pub fps: u32,
    pub total_frames: u32,
    pub layers: Vec<CelSheetLayer>,
}

/// Evaluated layer hit at a single integer frame (step evaluation).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CelFrameLayerHit {
    pub layer_id: String,
    pub layer_name: String,
    pub z_order: i32,
    pub cell_key: String,
    pub asset_path: String,
}

/// Maps an output frame index under a playback speed factor to a single integer source frame.
/// Always floors to guarantee step (non-interpolated) selection with zero blending across cells.
pub fn map_output_frame_to_source_frame(
    output_frame: u32,
    speed_factor: f64,
    total_frames: u32,
) -> Result<u32, TimelineError> {
    if total_frames == 0 {
        return Err(TimelineError::InvalidSpec(
            "Timesheet total_frames must be positive".to_string(),
        ));
    }
    if !speed_factor.is_finite() || speed_factor <= 0.0 {
        return Err(TimelineError::InvalidSpec(
            "Speed factor must be a finite positive number".to_string(),
        ));
    }
    let product = f64::from(output_frame) * speed_factor;
    let nearest = product.round();
    let tol = 1e-12 * product.abs().max(1.0);
    let raw = if (nearest - product).abs() <= tol {
        nearest
    } else {
        product.floor()
    };
    let clamped = raw.clamp(0.0, f64::from(total_frames - 1)) as u32;
    Ok(clamped)
}

impl CelTimesheetSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.fps == 0 || self.total_frames == 0 {
            return Err(TimelineError::InvalidSpec(
                "Timesheet fps and total_frames must be positive".to_string(),
            ));
        }
        let mut seen_layer_ids = std::collections::BTreeSet::new();
        for layer in &self.layers {
            if layer.id.trim().is_empty() || layer.name.trim().is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "Timesheet layer id and name must not be empty".to_string(),
                ));
            }
            if !seen_layer_ids.insert(layer.id.as_str()) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Duplicate timesheet layer id '{}'",
                    layer.id
                )));
            }
            for (cell_key, asset_path) in &layer.cells {
                if cell_key.trim().is_empty() || asset_path.trim().is_empty() {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Cell key and asset path must not be empty on layer '{}'",
                        layer.name
                    )));
                }
            }
            let mut occupied_end = 0u32;
            let mut runs = layer.exposures.clone();
            runs.sort_by_key(|r| r.start_frame);
            for (idx, run) in runs.iter().enumerate() {
                if run.duration_frames == 0 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Exposure duration must be positive on layer '{}'",
                        layer.name
                    )));
                }
                let end = run
                    .start_frame
                    .checked_add(run.duration_frames)
                    .ok_or_else(|| {
                        TimelineError::InvalidSpec("Exposure frame range overflow".to_string())
                    })?;
                if end > self.total_frames {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Exposure range {}..{} exceeds total_frames {} on layer '{}'",
                        run.start_frame, end, self.total_frames, layer.name
                    )));
                }
                if idx > 0 && run.start_frame < occupied_end {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Overlapping exposures detected on layer '{}'",
                        layer.name
                    )));
                }
                if let Some(ref key) = run.cell_key {
                    if !layer.cells.contains_key(key) {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Unknown cell key '{}' referenced on layer '{}'",
                            key, layer.name
                        )));
                    }
                }
                occupied_end = end;
            }
        }
        Ok(())
    }

    /// Evaluates one integer frame strictly with step selection (blank cel emits no hit).
    pub fn evaluate_frame(&self, frame_index: u32) -> Result<Vec<CelFrameLayerHit>, TimelineError> {
        if frame_index >= self.total_frames {
            return Err(TimelineError::InvalidSpec(format!(
                "Frame index {} out of range (0..{})",
                frame_index, self.total_frames
            )));
        }
        let mut sorted_layers: Vec<&CelSheetLayer> = self.layers.iter().collect();
        sorted_layers.sort_by_key(|l| (l.z_order, l.id.as_str()));

        let mut hits = Vec::new();
        for layer in sorted_layers {
            if let Some(run) = layer.exposures.iter().find(|r| {
                frame_index >= r.start_frame
                    && frame_index < r.start_frame.saturating_add(r.duration_frames)
            }) {
                if let Some(ref key) = run.cell_key {
                    let path = layer.cells.get(key).ok_or_else(|| {
                        TimelineError::InvalidSpec(format!(
                            "Unknown cell key '{}' on layer '{}'",
                            key, layer.name
                        ))
                    })?;
                    hits.push(CelFrameLayerHit {
                        layer_id: layer.id.clone(),
                        layer_name: layer.name.clone(),
                        z_order: layer.z_order,
                        cell_key: key.clone(),
                        asset_path: path.clone(),
                    });
                }
            }
        }
        Ok(hits)
    }

    /// Updates a single drawing reference in `layer.cells`. Every exposure referencing `cell_key`
    /// automatically reflects the new image immediately.
    pub fn update_cell_image(
        &mut self,
        layer_id: &str,
        cell_key: &str,
        new_asset_path: String,
    ) -> Result<(), TimelineError> {
        if new_asset_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Replacement cell asset path must not be empty".to_string(),
            ));
        }
        let matching_count = self.layers.iter().filter(|l| l.id == layer_id).count();
        if matching_count > 1 {
            return Err(TimelineError::InvalidSpec(format!(
                "Duplicate timesheet layer id '{layer_id}'"
            )));
        }
        let layer = self
            .layers
            .iter_mut()
            .find(|l| l.id == layer_id)
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!("Timesheet layer '{layer_id}' not found"))
            })?;
        if !layer.cells.contains_key(cell_key) {
            return Err(TimelineError::InvalidSpec(format!(
                "Cell key '{cell_key}' not found on layer '{layer_id}'"
            )));
        }
        layer.cells.insert(cell_key.to_string(), new_asset_path);
        Ok(())
    }

    /// Shifts a single exposure run's `start_frame` by `delta_frames` without touching any other layer.
    pub fn shift_exposure_start(
        &mut self,
        layer_id: &str,
        exposure_index: usize,
        delta_frames: i32,
    ) -> Result<(), TimelineError> {
        let mut candidate = self.clone();
        let layer = candidate
            .layers
            .iter_mut()
            .find(|l| l.id == layer_id)
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!("Timesheet layer '{layer_id}' not found"))
            })?;
        let run = layer.exposures.get_mut(exposure_index).ok_or_else(|| {
            TimelineError::InvalidSpec(format!(
                "Exposure index {exposure_index} out of range on layer '{layer_id}'"
            ))
        })?;
        let next_start = i64::from(run.start_frame) + i64::from(delta_frames);
        let next_start = u32::try_from(next_start).map_err(|_| {
            TimelineError::InvalidSpec(if next_start < 0 {
                "Shifted start_frame cannot be negative".to_string()
            } else {
                "Shifted start_frame overflows u32".to_string()
            })
        })?;
        run.start_frame = next_start;
        candidate.validate()?;
        *self = candidate;
        Ok(())
    }
}
