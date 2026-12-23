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

fn has_forbidden_text_char(raw: &str) -> bool {
    raw.chars().any(|c| {
        c.is_control()
            || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}')
            || (c.is_whitespace() && !c.is_ascii_whitespace())
    })
}

fn validate_raw_text(label: &str, raw: &str) -> Result<(), TimelineError> {
    if has_forbidden_text_char(raw) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must not contain control, invisible, or non-ASCII whitespace characters"
        )));
    }
    if raw.trim().is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must not be empty"
        )));
    }
    Ok(())
}

fn validate_canonical_key(label: &str, raw: &str) -> Result<(), TimelineError> {
    validate_raw_text(label, raw)?;
    if raw != raw.trim() {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must not have leading or trailing whitespace"
        )));
    }
    Ok(())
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
    if !product.is_finite() {
        return Ok(total_frames - 1);
    }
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
            validate_canonical_key("Timesheet layer id", &layer.id)?;
            validate_raw_text("Timesheet layer name", &layer.name)?;
            if !seen_layer_ids.insert(layer.id.trim()) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Duplicate timesheet layer id '{}'",
                    layer.id
                )));
            }
            let mut seen_cell_keys = std::collections::BTreeSet::new();
            for (cell_key, asset_path) in &layer.cells {
                validate_canonical_key(&format!("Cell key on layer '{}'", layer.name), cell_key)?;
                validate_raw_text(
                    &format!("Cell asset path on layer '{}'", layer.name),
                    asset_path,
                )?;
                if !seen_cell_keys.insert(cell_key.trim()) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Duplicate cell key '{}' on layer '{}'",
                        cell_key, layer.name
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
                    validate_canonical_key(
                        &format!("Exposure cell key on layer '{}'", layer.name),
                        key,
                    )?;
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
            let mut matched_run: Option<&CelExposureRun> = None;
            for r in &layer.exposures {
                let end = r
                    .start_frame
                    .checked_add(r.duration_frames)
                    .ok_or_else(|| {
                        TimelineError::InvalidSpec("Exposure frame range overflow".to_string())
                    })?;
                if matched_run.is_none() && frame_index >= r.start_frame && frame_index < end {
                    matched_run = Some(r);
                }
            }
            if let Some(run) = matched_run {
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
        validate_raw_text("Replacement cell asset path", &new_asset_path)?;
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

pub const XDTS_HEADER_LINE: &str = "exchangeDigitalTimeSheet Save Data";
pub const XDTS_BLANK_VALUE: &str = "SYMBOL_NULL_CELL";
pub const MAX_XDTS_DURATION: u32 = 1_000_000;
pub const MAX_XDTS_FPS: u32 = 240;

/// Converts a validated `CelTimesheetSpec` into Toei XDTS v5 text
/// (`exchangeDigitalTimeSheet Save Data` header + JSON).
///
/// Explicit blank intervals (`cell_key: None`) and trailing gaps are emitted as
/// `SYMBOL_NULL_CELL`, matching the frontend `celXdtsBridge.ts` contract while
/// preserving `fps`, layer IDs/names, `hold` flags, and `cellAssets` inside
/// `header.shitateyaCelMeta` for lossless round-trip.
pub fn cel_timesheet_to_xdts_text(sheet: &CelTimesheetSpec) -> Result<String, TimelineError> {
    sheet.validate()?;
    if sheet.fps > MAX_XDTS_FPS {
        return Err(TimelineError::InvalidSpec(format!(
            "XDTS fps must be within 1..={MAX_XDTS_FPS} (got {})",
            sheet.fps
        )));
    }
    if sheet.total_frames > MAX_XDTS_DURATION {
        return Err(TimelineError::InvalidSpec(format!(
            "XDTS duration must be within 1..={MAX_XDTS_DURATION} (got {})",
            sheet.total_frames
        )));
    }
    let mut sorted_layers: Vec<&CelSheetLayer> = sheet.layers.iter().collect();
    sorted_layers.sort_by_key(|l| (l.z_order, l.id.as_str()));
    let total_frames = sheet.total_frames;

    let mut tracks = Vec::with_capacity(sorted_layers.len());
    let mut layer_names = Vec::with_capacity(sorted_layers.len());
    let mut meta_layers = Vec::with_capacity(sorted_layers.len());

    for (track_no, layer) in sorted_layers.iter().enumerate() {
        layer_names.push(layer.name.clone());
        let mut sorted_runs: Vec<&CelExposureRun> = layer.exposures.iter().collect();
        sorted_runs.sort_by_key(|r| r.start_frame);

        let mut by_frame: BTreeMap<u32, String> = BTreeMap::new();
        for (idx, run) in sorted_runs.iter().enumerate() {
            if run.start_frame >= total_frames {
                continue;
            }
            let end = run
                .start_frame
                .checked_add(run.duration_frames)
                .ok_or_else(|| {
                    TimelineError::InvalidSpec("Exposure frame range overflow".to_string())
                })?
                .min(total_frames);
            let value = match run.cell_key {
                Some(ref key) => key.clone(),
                None => XDTS_BLANK_VALUE.to_string(),
            };
            by_frame.insert(run.start_frame, value);
            if end < total_frames {
                let next_start = sorted_runs.get(idx + 1).map(|n| n.start_frame);
                if next_start.is_none_or(|ns| ns > end) {
                    by_frame.insert(end, XDTS_BLANK_VALUE.to_string());
                }
            }
        }
        if by_frame.is_empty() {
            by_frame.insert(0, XDTS_BLANK_VALUE.to_string());
        }

        let frames: Vec<serde_json::Value> = by_frame
            .into_iter()
            .map(|(frame, value)| {
                serde_json::json!({
                    "frame": frame,
                    "data": [{ "id": 0, "values": [value] }]
                })
            })
            .collect();
        tracks.push(serde_json::json!({
            "trackNo": track_no,
            "frames": frames,
        }));

        let mut hold_by_frame = serde_json::Map::new();
        for run in &layer.exposures {
            if run.hold {
                hold_by_frame.insert(run.start_frame.to_string(), serde_json::Value::Bool(true));
            }
        }
        let mut cell_assets = serde_json::Map::new();
        for (k, v) in &layer.cells {
            cell_assets.insert(k.clone(), serde_json::Value::String(v.clone()));
        }
        meta_layers.push(serde_json::json!({
            "id": layer.id,
            "name": layer.name,
            "zOrder": layer.z_order,
            "holdByFrame": hold_by_frame,
            "cellAssets": cell_assets,
        }));
    }

    let doc = serde_json::json!({
        "header": {
            "cut": "CEL_SHEET",
            "scene": "S01",
            "shitateyaCelMeta": {
                "fps": sheet.fps,
                "layers": meta_layers,
            }
        },
        "timeTables": [{
            "duration": total_frames,
            "name": "CEL_SHEET",
            "timeTableHeaders": [{ "fieldId": 0, "names": layer_names }],
            "fields": [{ "fieldId": 0, "tracks": tracks }],
        }],
        "version": 5
    });

    let body = serde_json::to_string(&doc)
        .map_err(|err| TimelineError::InvalidSpec(format!("XDTS serialization failed: {err}")))?;
    Ok(format!("{XDTS_HEADER_LINE}\n{body}"))
}

fn slug_xdts_layer_id(
    name: &str,
    index: usize,
    used: &mut std::collections::BTreeSet<String>,
) -> String {
    let base = match name.trim() {
        "背景" => "bg".to_string(),
        "体" => "body".to_string(),
        "目" => "eye".to_string(),
        "口" => "mouth".to_string(),
        _ => format!("layer_{}", index + 1),
    };
    let mut candidate = base.clone();
    let mut seq = 2usize;
    while !used.insert(candidate.clone()) {
        candidate = format!("{base}_{seq}");
        seq += 1;
    }
    candidate
}

/// Parses Toei XDTS v5 text (with or without the `exchangeDigitalTimeSheet Save Data` header)
/// into a validated `CelTimesheetSpec`.
///
/// Treats `""`, `"SYMBOL_NULL_CELL"`, and `"NULL"` as explicit blank intervals (`cell_key: None`).
/// When `header.shitateyaCelMeta` is absent, `fps` defaults to `24`.
/// Optional `cell_assets` (`layer_id -> { cell_key -> asset_path }`) supplies or overrides paths.
pub fn xdts_text_to_cel_timesheet(
    raw_text: &str,
    cell_assets: Option<&BTreeMap<String, BTreeMap<String, String>>>,
) -> Result<CelTimesheetSpec, TimelineError> {
    let stripped = raw_text.strip_prefix('\u{feff}').unwrap_or(raw_text);
    if stripped.starts_with('\u{feff}') {
        return Err(TimelineError::InvalidSpec(
            "XDTS text contains multiple leading BOM characters".to_string(),
        ));
    }
    let normalized = stripped.replace("\r\n", "\n").replace('\r', "\n");
    if normalized.trim().is_empty() {
        return Err(TimelineError::InvalidSpec("XDTS text is empty".to_string()));
    }
    let body = match normalized.split_once('\n') {
        Some((first, rest)) if first.contains(XDTS_HEADER_LINE) => {
            if has_forbidden_text_char(first) {
                return Err(TimelineError::InvalidSpec(
                    "XDTS header line contains forbidden control, invisible, or non-ASCII whitespace characters".to_string(),
                ));
            }
            if first.trim() == XDTS_HEADER_LINE {
                rest
            } else {
                normalized.as_str()
            }
        }
        None if normalized.trim() == XDTS_HEADER_LINE => "",
        _ => normalized.as_str(),
    };
    let root: serde_json::Value = serde_json::from_str(body)
        .map_err(|err| TimelineError::InvalidSpec(format!("Invalid XDTS JSON: {err}")))?;
    let root_obj = root
        .as_object()
        .ok_or_else(|| TimelineError::InvalidSpec("XDTS root must be a JSON object".to_string()))?;
    let tables = root_obj
        .get("timeTables")
        .and_then(serde_json::Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| {
            TimelineError::InvalidSpec("XDTS timeTables must be non-empty".to_string())
        })?;
    let table = tables[0].as_object().ok_or_else(|| {
        TimelineError::InvalidSpec("XDTS timeTables[0] must be an object".to_string())
    })?;
    let total_frames_u64 = table
        .get("duration")
        .and_then(serde_json::Value::as_u64)
        .filter(|&d| d > 0 && d <= u64::from(MAX_XDTS_DURATION))
        .ok_or_else(|| {
            TimelineError::InvalidSpec(
                "XDTS duration must be a positive integer within range".to_string(),
            )
        })?;
    let total_frames = total_frames_u64 as u32;

    let mut header_names: Vec<String> = Vec::new();
    if let Some(headers) = table
        .get("timeTableHeaders")
        .and_then(serde_json::Value::as_array)
    {
        for h in headers {
            if h.get("fieldId").and_then(serde_json::Value::as_i64) == Some(0) {
                if let Some(names) = h.get("names").and_then(serde_json::Value::as_array) {
                    let mut validated_names = Vec::with_capacity(names.len());
                    for v in names {
                        match v {
                            serde_json::Value::String(s) => {
                                if has_forbidden_text_char(s) {
                                    return Err(TimelineError::InvalidSpec(
                                        "XDTS header layer name contains forbidden control, invisible, or non-ASCII whitespace characters".to_string(),
                                    ));
                                }
                                validated_names.push(s.clone());
                            }
                            other => validated_names.push(other.to_string()),
                        }
                    }
                    header_names = validated_names;
                    break;
                }
            }
        }
    }

    let meta_obj = match root_obj
        .get("header")
        .and_then(serde_json::Value::as_object)
        .and_then(|h| h.get("shitateyaCelMeta"))
    {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::Object(obj)) => Some(obj),
        Some(_) => {
            return Err(TimelineError::InvalidSpec(
                "XDTS shitateyaCelMeta must be a JSON object".to_string(),
            ));
        }
    };
    let fps = match meta_obj.and_then(|m| m.get("fps")) {
        None | Some(serde_json::Value::Null) => 24,
        Some(v) => v
            .as_u64()
            .filter(|&f| f > 0 && f <= u64::from(MAX_XDTS_FPS))
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "XDTS shitateyaCelMeta.fps must be an integer within 1..={MAX_XDTS_FPS}"
                ))
            })? as u32,
    };
    let meta_layers: Vec<&serde_json::Map<String, serde_json::Value>> = meta_obj
        .and_then(|m| m.get("layers"))
        .and_then(serde_json::Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(serde_json::Value::as_object)
                .collect()
        })
        .unwrap_or_default();

    // Validate all meta_layers entries upfront so invalid/unmatched metadata never slips through.
    for ml in &meta_layers {
        match ml.get("id") {
            None | Some(serde_json::Value::Null) => {}
            Some(serde_json::Value::String(raw_id)) => {
                validate_raw_text("XDTS shitateyaCelMeta layer id", raw_id)?;
            }
            Some(_) => {
                return Err(TimelineError::InvalidSpec(
                    "XDTS shitateyaCelMeta layer id must be a string".to_string(),
                ));
            }
        }
        match ml.get("name") {
            None | Some(serde_json::Value::Null) => {}
            Some(serde_json::Value::String(raw_name)) => {
                validate_raw_text("XDTS shitateyaCelMeta layer name", raw_name)?;
            }
            Some(_) => {
                return Err(TimelineError::InvalidSpec(
                    "XDTS shitateyaCelMeta layer name must be a string".to_string(),
                ));
            }
        }
        match ml.get("zOrder") {
            None | Some(serde_json::Value::Null) => {}
            Some(v) => {
                v.as_i64()
                    .and_then(|z| i32::try_from(z).ok())
                    .ok_or_else(|| {
                        TimelineError::InvalidSpec(
                            "XDTS shitateyaCelMeta zOrder must be an integer within i32 range"
                                .to_string(),
                        )
                    })?;
            }
        }
        match ml.get("cellAssets") {
            None | Some(serde_json::Value::Null) => {}
            Some(serde_json::Value::Object(meta_cells)) => {
                let mut seen_meta_keys = std::collections::BTreeSet::new();
                for (raw_k, raw_v) in meta_cells {
                    validate_raw_text("XDTS cellAssets key", raw_k)?;
                    let raw_path = raw_v.as_str().ok_or_else(|| {
                        TimelineError::InvalidSpec(
                            "XDTS cellAssets path must be a string".to_string(),
                        )
                    })?;
                    validate_raw_text("XDTS cellAssets path", raw_path)?;
                    if !seen_meta_keys.insert(raw_k.trim()) {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Duplicate trimmed cell key '{}' in XDTS cellAssets",
                            raw_k.trim()
                        )));
                    }
                }
            }
            Some(_) => {
                return Err(TimelineError::InvalidSpec(
                    "XDTS cellAssets must be a JSON object".to_string(),
                ));
            }
        }
    }

    // Validate all external cell_assets entries upfront (outer layer_id, inner key/path, duplicates).
    if let Some(all_overrides) = cell_assets {
        for (raw_layer_id, override_map) in all_overrides {
            validate_canonical_key("cell_assets layer id", raw_layer_id)?;
            let mut seen_override_keys = std::collections::BTreeSet::new();
            for (raw_k, raw_path) in override_map {
                validate_raw_text("cell_assets key", raw_k)?;
                validate_raw_text("cell_assets path", raw_path)?;
                if !seen_override_keys.insert(raw_k.trim()) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Duplicate trimmed cell key '{}' in cell_assets for layer '{raw_layer_id}'",
                        raw_k.trim()
                    )));
                }
            }
        }
    }

    let fields = table
        .get("fields")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| TimelineError::InvalidSpec("XDTS fields must be an array".to_string()))?;

    let mut raw_tracks: Vec<&serde_json::Map<String, serde_json::Value>> = Vec::new();
    for field in fields {
        if let Some(fobj) = field.as_object() {
            if fobj.get("fieldId").and_then(serde_json::Value::as_i64) == Some(0) {
                if let Some(tr_arr) = fobj.get("tracks").and_then(serde_json::Value::as_array) {
                    for tr in tr_arr {
                        if let Some(tobj) = tr.as_object() {
                            raw_tracks.push(tobj);
                        }
                    }
                }
            }
        }
    }
    if raw_tracks.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "XDTS contains no cell tracks (fieldId 0)".to_string(),
        ));
    }

    let mut used_ids = std::collections::BTreeSet::new();
    let mut consumed_meta = std::collections::BTreeSet::new();
    let mut layers = Vec::with_capacity(raw_tracks.len());
    for (idx, raw_track) in raw_tracks.iter().enumerate() {
        let track_no = match raw_track.get("trackNo") {
            None | Some(serde_json::Value::Null) => idx,
            Some(v) => v
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| {
                    TimelineError::InvalidSpec(
                        "XDTS trackNo must be a non-negative integer within usize range"
                            .to_string(),
                    )
                })?,
        };
        let name = header_names
            .get(track_no)
            .or_else(|| header_names.get(idx))
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("セル列 {}", idx + 1));

        // Prefer unconsumed meta entry at matching track_no/idx with the same name so
        // duplicate display names never collide onto the first matching layer.
        let matched_meta_idx = [track_no, idx]
            .into_iter()
            .find(|&mi| {
                !consumed_meta.contains(&mi)
                    && meta_layers
                        .get(mi)
                        .and_then(|m| m.get("name"))
                        .and_then(serde_json::Value::as_str)
                        == Some(name.as_str())
            })
            .or_else(|| {
                meta_layers.iter().enumerate().find_map(|(mi, m)| {
                    (!consumed_meta.contains(&mi)
                        && m.get("name").and_then(serde_json::Value::as_str) == Some(name.as_str()))
                    .then_some(mi)
                })
            })
            .or_else(|| {
                [track_no, idx]
                    .into_iter()
                    .find(|&mi| !consumed_meta.contains(&mi) && mi < meta_layers.len())
            });
        let meta_layer = matched_meta_idx.and_then(|mi| {
            consumed_meta.insert(mi);
            meta_layers.get(mi).copied()
        });

        let layer_id = if let Some(mid) = meta_layer
            .and_then(|m| m.get("id"))
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if used_ids.insert(mid.to_string()) {
                mid.to_string()
            } else {
                slug_xdts_layer_id(&name, idx, &mut used_ids)
            }
        } else {
            slug_xdts_layer_id(&name, idx, &mut used_ids)
        };

        let z_order = match meta_layer.and_then(|m| m.get("zOrder")) {
            None | Some(serde_json::Value::Null) => idx as i32,
            Some(v) => v
                .as_i64()
                .and_then(|z| i32::try_from(z).ok())
                .ok_or_else(|| {
                    TimelineError::InvalidSpec(
                        "XDTS shitateyaCelMeta zOrder must be an integer within i32 range"
                            .to_string(),
                    )
                })?,
        };

        let mut cells: BTreeMap<String, String> = BTreeMap::new();
        if let Some(meta_cells) = meta_layer
            .and_then(|m| m.get("cellAssets"))
            .and_then(serde_json::Value::as_object)
        {
            for (k, v) in meta_cells {
                let path = v.as_str().ok_or_else(|| {
                    TimelineError::InvalidSpec("XDTS cellAssets path must be a string".to_string())
                })?;
                cells.insert(k.trim().to_string(), path.to_string());
            }
        }
        if let Some(override_map) = cell_assets.and_then(|m| m.get(&layer_id)) {
            for (k, v) in override_map {
                cells.insert(k.trim().to_string(), v.clone());
            }
        }

        let hold_map = meta_layer
            .and_then(|m| m.get("holdByFrame"))
            .and_then(serde_json::Value::as_object);

        let raw_frames = raw_track
            .get("frames")
            .and_then(serde_json::Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut entries: Vec<(u32, Option<String>)> = Vec::with_capacity(raw_frames.len());
        let mut seen_frames = std::collections::BTreeSet::new();
        for item in raw_frames {
            let fobj = item.as_object().ok_or_else(|| {
                TimelineError::InvalidSpec("XDTS frame entry must be an object".to_string())
            })?;
            let frame_u64 = fobj
                .get("frame")
                .and_then(serde_json::Value::as_u64)
                .ok_or_else(|| {
                    TimelineError::InvalidSpec(
                        "XDTS frame index must be a non-negative integer".to_string(),
                    )
                })?;
            if frame_u64 >= u64::from(total_frames) {
                return Err(TimelineError::InvalidSpec(format!(
                    "XDTS frame {frame_u64} out of range (0..{total_frames})"
                )));
            }
            let frame = frame_u64 as u32;
            if !seen_frames.insert(frame) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Duplicate XDTS frame {frame} on track '{name}'"
                )));
            }
            let raw_val = fobj
                .get("data")
                .and_then(serde_json::Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(serde_json::Value::as_object)
                .and_then(|d| d.get("values"))
                .and_then(serde_json::Value::as_array)
                .and_then(|vals| vals.first());
            let cell_key = match raw_val {
                None | Some(serde_json::Value::Null) => None,
                Some(serde_json::Value::String(s)) => {
                    if has_forbidden_text_char(s) {
                        return Err(TimelineError::InvalidSpec(format!(
                            "XDTS frame cell key on track '{name}' contains forbidden control, invisible, or non-ASCII whitespace characters"
                        )));
                    }
                    let trimmed = s.trim();
                    if trimmed.is_empty()
                        || trimmed == XDTS_BLANK_VALUE
                        || trimmed.eq_ignore_ascii_case("NULL")
                    {
                        None
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                Some(other) => {
                    let s = other.to_string();
                    let trimmed = s.trim();
                    if trimmed.is_empty()
                        || trimmed == XDTS_BLANK_VALUE
                        || trimmed.eq_ignore_ascii_case("NULL")
                    {
                        None
                    } else {
                        Some(trimmed.to_string())
                    }
                }
            };
            entries.push((frame, cell_key));
        }
        entries.sort_by_key(|(f, _)| *f);

        let mut exposures = Vec::new();
        if entries.is_empty() {
            exposures.push(CelExposureRun {
                start_frame: 0,
                duration_frames: total_frames,
                cell_key: None,
                hold: false,
            });
        } else {
            if entries[0].0 > 0 {
                exposures.push(CelExposureRun {
                    start_frame: 0,
                    duration_frames: entries[0].0,
                    cell_key: None,
                    hold: false,
                });
            }
            for (e_idx, (start_frame, cell_key)) in entries.iter().enumerate() {
                let next_start = entries.get(e_idx + 1).map_or(total_frames, |(nf, _)| *nf);
                let duration_frames = next_start
                    .checked_sub(*start_frame)
                    .filter(|&d| d > 0)
                    .ok_or_else(|| {
                        TimelineError::InvalidSpec(format!(
                            "Invalid XDTS exposure duration on track '{name}'"
                        ))
                    })?;
                if let Some(ref key) = cell_key {
                    if !cells.contains_key(key) {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Unknown cell key '{key}' referenced on layer '{name}'"
                        )));
                    }
                }
                let hold = hold_map
                    .and_then(|hm| hm.get(&start_frame.to_string()))
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
                exposures.push(CelExposureRun {
                    start_frame: *start_frame,
                    duration_frames,
                    cell_key: cell_key.clone(),
                    hold,
                });
            }
        }

        layers.push(CelSheetLayer {
            id: layer_id,
            name,
            z_order,
            cells,
            exposures,
        });
    }

    let spec = CelTimesheetSpec {
        fps,
        total_frames,
        layers,
    };
    spec.validate()?;
    Ok(spec)
}
