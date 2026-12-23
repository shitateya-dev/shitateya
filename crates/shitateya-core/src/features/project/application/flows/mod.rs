pub mod asset_links;
pub mod hub;

use crate::features::project::application::ports::{
    ClockPort, IdGeneratorPort, MediaProbePort, ProjectRepositoryPort, PsdImporterPort,
};
use crate::features::project::domain::asset_links::AssetRemap;
use crate::features::project::domain::{
    normalize_project_save_path, validate_hex_color, BlendMode, CanvasSelection, CanvasSpec,
    ColorAdjustment, ColorWheelsSpec, CropRect, Layer, LayerBrushStroke, LayerEffectEntry,
    LayerKind, LayerTransform, MediaAsset, Model3dLayerPatch, Model3dLayerSpec, ProjectDocument,
    ProjectError, ProjectHistory, ProjectProductionContext, ProjectToneCurve, ShapeLayerPatch,
    ShapeLayerSpec, TextLayerPatch, TextLayerSpec, WorkspaceMode,
};

#[derive(Debug, Clone)]
pub struct ProjectSnapshot {
    pub document: ProjectDocument,
    pub can_undo: bool,
    pub can_redo: bool,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LayerPatch {
    pub name: Option<String>,
    pub visible: Option<bool>,
    pub opacity: Option<f64>,
    pub blend_mode: Option<BlendMode>,
    pub adjustment: Option<ColorAdjustment>,
    pub locked: Option<bool>,
}

pub struct ProjectFlows<'a> {
    repository: &'a dyn ProjectRepositoryPort,
    psd_importer: &'a dyn PsdImporterPort,
    media_probe: &'a dyn MediaProbePort,
    clock: &'a dyn ClockPort,
    id_gen: &'a dyn IdGeneratorPort,
}

impl<'a> ProjectFlows<'a> {
    pub fn new(
        repository: &'a dyn ProjectRepositoryPort,
        psd_importer: &'a dyn PsdImporterPort,
        media_probe: &'a dyn MediaProbePort,
        clock: &'a dyn ClockPort,
        id_gen: &'a dyn IdGeneratorPort,
    ) -> Self {
        Self {
            repository,
            psd_importer,
            media_probe,
            clock,
            id_gen,
        }
    }

    pub fn create_project(
        &self,
        name: String,
        canvas: CanvasSpec,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let project_id = self.id_gen.next_id("proj");
        let now = self.clock.now_iso8601();
        let document = ProjectDocument::new(project_id, name, canvas, now)?;
        let history = ProjectHistory::new(document);
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    pub fn get_project(&self, project_id: &str) -> Result<ProjectSnapshot, ProjectError> {
        let history = self.repository.load_history(project_id)?;
        Ok(snapshot_from(&history))
    }

    pub fn restore_document(
        &self,
        document: ProjectDocument,
        file_path: Option<String>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        document.validate()?;
        let history = ProjectHistory::with_file_path(document, file_path);
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    pub fn open_project_from_path(&self, path: &str) -> Result<ProjectSnapshot, ProjectError> {
        if path.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Project file path must not be empty".to_string(),
            ));
        }
        let document = self.repository.load_document_from_path(path)?;
        self.restore_document(document, Some(path.trim().to_string()))
    }

    pub fn save_project_to_path(
        &self,
        project_id: &str,
        path: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let normalized_path = normalize_project_save_path(path)?;
        let mut history = self.repository.load_history(project_id)?;
        history.current().validate()?;
        self.repository
            .save_document_to_path(history.current(), &normalized_path)?;
        history.set_file_path(Some(normalized_path));
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    pub fn save_raw_bundle(
        &self,
        project_id: &str,
        raw_json: &str,
        path: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let normalized_path = normalize_project_save_path(path)?;
        let mut history = self.repository.load_history(project_id)?;
        history.current().validate()?;
        self.repository
            .save_raw_bundle_to_path(raw_json, &normalized_path)?;
        history.set_file_path(Some(normalized_path));
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    pub fn load_raw_bundle(&self, path: &str) -> Result<String, ProjectError> {
        if path.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Project file path must not be empty".to_string(),
            ));
        }
        self.repository.load_raw_bundle_from_path(path.trim())
    }

    pub fn set_workspace(
        &self,
        project_id: &str,
        workspace: WorkspaceMode,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.active_workspace = workspace;
            Ok(())
        })
    }

    pub fn rename_project(
        &self,
        project_id: &str,
        new_name: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.rename(new_name))
    }

    pub fn set_production_context(
        &self,
        project_id: &str,
        context: Option<ProjectProductionContext>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.set_production_context(context))
    }

    pub fn set_bible_document(
        &self,
        project_id: &str,
        bible: Option<crate::features::project::domain::bible_sync::ProjectBibleDocument>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.set_bible_document(bible))
    }

    /// Updates the canvas dimensions, FPS, and optional background color of an existing
    /// project mid-edit, incrementing revision and recording an undoable snapshot.
    pub fn update_project_settings(
        &self,
        project_id: &str,
        width: u32,
        height: u32,
        fps: u32,
        background_hex: Option<String>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.update_canvas_settings(width, height, fps, background_hex)
        })
    }

    pub fn add_media_assets(
        &self,
        project_id: &str,
        paths: &[String],
    ) -> Result<(ProjectSnapshot, Vec<MediaAsset>), ProjectError> {
        if paths.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "At least one media file path is required".to_string(),
            ));
        }

        let mut probed_list = Vec::with_capacity(paths.len());
        for raw_path in paths {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Media file path must not be empty".to_string(),
                ));
            }
            probed_list.push(self.media_probe.probe_media(trimmed)?);
        }

        let mut registered = Vec::with_capacity(probed_list.len());
        let snapshot = self.mutate_project(project_id, |doc| {
            for probed in probed_list {
                if let Some(existing) = doc
                    .media_pool
                    .iter_mut()
                    .find(|asset| asset.path == probed.path)
                {
                    existing.name = probed.name;
                    existing.kind = probed.kind;
                    existing.width = probed.width;
                    existing.height = probed.height;
                    existing.duration_ms = probed.duration_ms;
                    existing.fps = probed.fps;
                    existing.waveform_peaks = probed.waveform_peaks;
                    existing.file_size_bytes = probed.file_size_bytes;
                    existing.validate()?;
                    registered.push(existing.clone());
                } else {
                    let asset = MediaAsset {
                        id: self.next_unique_asset_id(doc, "asset"),
                        name: probed.name,
                        path: probed.path,
                        kind: probed.kind,
                        width: probed.width,
                        height: probed.height,
                        duration_ms: probed.duration_ms,
                        fps: probed.fps,
                        waveform_peaks: probed.waveform_peaks,
                        file_size_bytes: probed.file_size_bytes,
                        redistributable: None,
                    };
                    asset.validate()?;
                    registered.push(asset.clone());
                    doc.media_pool.push(asset);
                }
            }
            Ok(())
        })?;
        Ok((snapshot, registered))
    }

    pub fn remove_media_asset(
        &self,
        project_id: &str,
        asset_id: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            let before = doc.media_pool.len();
            doc.media_pool.retain(|asset| asset.id != asset_id);
            if doc.media_pool.len() == before {
                return Err(ProjectError::MediaAssetNotFound(asset_id.to_string()));
            }
            Ok(())
        })
    }

    /// 素材の参照先（レイヤー・素材プール）を付け替える。取り消し履歴に残る。
    pub fn remap_asset_paths(
        &self,
        project_id: &str,
        remap: &AssetRemap,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.remap_asset_paths(remap);
            doc.validate()
        })
    }

    pub fn render_media_thumbnail(
        &self,
        project_id: &str,
        asset_id: &str,
        max_width: u32,
        max_height: u32,
    ) -> Result<Vec<u8>, ProjectError> {
        let history = self.repository.load_history(project_id)?;
        let asset = history
            .current()
            .media_pool
            .iter()
            .find(|item| item.id == asset_id)
            .ok_or_else(|| ProjectError::MediaAssetNotFound(asset_id.to_string()))?;
        self.media_probe
            .render_thumbnail_png(&asset.path, max_width.max(32), max_height.max(32))
    }

    pub fn add_layer(
        &self,
        project_id: &str,
        name: String,
        kind: LayerKind,
        source_path: Option<String>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        match kind {
            LayerKind::SolidFill => {
                return Err(ProjectError::InvalidSpec(
                    "Solid fill layer requires a fill color: specify 'fill_hex' as #RRGGBB or #RRGGBBAA (e.g. \"#1e293b\")"
                        .to_string(),
                ));
            }
            LayerKind::Text => {
                return Err(ProjectError::InvalidSpec(
                    "Text layer requires non-empty text content: specify 'text' (or use add_text_layer)"
                        .to_string(),
                ));
            }
            LayerKind::Image | LayerKind::Adjustment => {}
            LayerKind::Model3d => {
                let path = source_path.ok_or_else(|| {
                    ProjectError::InvalidSpec(
                        "3D model layer requires a non-empty source_path (.glb, .gltf, .obj, or .stl)"
                            .to_string(),
                    )
                })?;
                return self.add_model3d_layer(project_id, name, path, Model3dLayerSpec::default());
            }
        }
        self.mutate_project(project_id, |doc| {
            let layer = Layer::new_basic(
                self.next_unique_layer_id(doc, "layer"),
                name,
                kind,
                source_path,
            );
            layer.validate()?;
            doc.layers.push(layer);
            Ok(())
        })
    }

    pub fn add_solid_fill_layer(
        &self,
        project_id: &str,
        name: String,
        fill_hex: String,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let trimmed = fill_hex.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Solid fill layer requires a fill color: specify 'fill_hex' as #RRGGBB or #RRGGBBAA (e.g. \"#1e293b\")"
                    .to_string(),
            ));
        }
        validate_hex_color("fill_hex", trimmed)?;
        self.mutate_project(project_id, |doc| {
            let layer_id = self.next_unique_layer_id(doc, "layer");
            doc.add_solid_fill_layer(layer_id, name, trimmed.to_string())
        })
    }

    pub fn add_model3d_layer(
        &self,
        project_id: &str,
        name: String,
        source_path: String,
        spec: Model3dLayerSpec,
    ) -> Result<ProjectSnapshot, ProjectError> {
        spec.validate()?;
        self.mutate_project(project_id, |doc| {
            let layer_id = self.next_unique_layer_id(doc, "model3d_layer");
            doc.add_model3d_layer(layer_id, name, source_path, spec)
        })
    }

    pub fn update_model3d_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: Model3dLayerPatch,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.update_model3d_layer(layer_id, patch))
    }

    pub fn add_text_layer(
        &self,
        project_id: &str,
        name: String,
        spec: TextLayerSpec,
    ) -> Result<ProjectSnapshot, ProjectError> {
        spec.validate()?;
        self.mutate_project(project_id, |doc| {
            let layer_id = self.next_unique_layer_id(doc, "text_layer");
            doc.add_text_layer(layer_id, name, spec)
        })
    }

    pub fn add_shape_layer(
        &self,
        project_id: &str,
        name: String,
        spec: ShapeLayerSpec,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.add_shape_layer_at(project_id, name, spec, None, None)
    }

    pub fn add_shape_layer_at(
        &self,
        project_id: &str,
        name: String,
        spec: ShapeLayerSpec,
        x: Option<f64>,
        y: Option<f64>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        spec.validate()?;
        self.mutate_project(project_id, |doc| {
            let layer_id = self.next_unique_layer_id(doc, "shape_layer");
            doc.add_shape_layer_at(layer_id, name, spec, x, y)
        })
    }

    pub fn update_text_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: TextLayerPatch,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.update_text_layer(layer_id, patch))
    }

    pub fn update_shape_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: ShapeLayerPatch,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.update_shape_layer(layer_id, patch))
    }

    pub fn duplicate_layer(
        &self,
        project_id: &str,
        layer_id: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            let new_layer_id = self.next_unique_layer_id(doc, "layer");
            doc.duplicate_layer(layer_id, new_layer_id)?;
            Ok(())
        })
    }

    pub fn remove_layer(
        &self,
        project_id: &str,
        layer_id: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.remove_layer(layer_id)?;
            Ok(())
        })
    }

    pub fn rename_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        new_name: String,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.rename_layer(layer_id, new_name))
    }

    pub fn set_layer_locked(
        &self,
        project_id: &str,
        layer_id: &str,
        locked: bool,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.set_layer_locked(layer_id, locked))
    }

    pub fn set_layer_transform(
        &self,
        project_id: &str,
        layer_id: &str,
        transform: LayerTransform,
    ) -> Result<ProjectSnapshot, ProjectError> {
        transform.validate()?;
        self.mutate_project(project_id, |doc| {
            doc.set_layer_transform(layer_id, transform)
        })
    }

    pub fn add_layer_effect(
        &self,
        project_id: &str,
        layer_id: &str,
        effect: LayerEffectEntry,
    ) -> Result<ProjectSnapshot, ProjectError> {
        effect.validate()?;
        self.mutate_project(project_id, |doc| doc.add_layer_effect(layer_id, effect))
    }

    pub fn remove_layer_effect(
        &self,
        project_id: &str,
        layer_id: &str,
        effect_id: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.remove_layer_effect(layer_id, effect_id)?;
            Ok(())
        })
    }

    pub fn import_psd(
        &self,
        project_id: &str,
        psd_path: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let mut imported_layers = self.psd_importer.import_layers(psd_path)?;
        for layer in &imported_layers {
            layer.validate()?;
        }
        self.mutate_project(project_id, |doc| {
            for layer in &mut imported_layers {
                if doc.layers.iter().any(|existing| existing.id == layer.id) {
                    layer.id = self.next_unique_layer_id(doc, "psd_layer");
                }
                doc.layers.push(layer.clone());
            }
            Ok(())
        })
    }

    pub fn update_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: LayerPatch,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            let layer = doc
                .layers
                .iter_mut()
                .find(|item| item.id == layer_id)
                .ok_or_else(|| ProjectError::LayerNotFound(layer_id.to_string()))?;
            let has_non_lock_edit = patch.name.is_some()
                || patch.visible.is_some()
                || patch.opacity.is_some()
                || patch.blend_mode.is_some()
                || patch.adjustment.is_some();
            if layer.locked && (has_non_lock_edit || patch.locked != Some(false)) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Layer '{layer_id}' is locked and cannot be updated"
                )));
            }
            if let Some(name) = patch.name {
                layer.name = name;
            }
            if let Some(visible) = patch.visible {
                layer.visible = visible;
            }
            if let Some(opacity) = patch.opacity {
                layer.opacity = opacity;
            }
            if let Some(blend_mode) = patch.blend_mode {
                layer.blend_mode = blend_mode;
            }
            if let Some(adjustment) = patch.adjustment {
                layer.adjustment = adjustment;
            }
            if let Some(locked) = patch.locked {
                layer.locked = locked;
            }
            layer.validate()
        })
    }

    pub fn reorder_layers(
        &self,
        project_id: &str,
        ordered_layer_ids: &[String],
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.reorder_layers(ordered_layer_ids))
    }

    pub fn apply_master_adjustment(
        &self,
        project_id: &str,
        adjustment: ColorAdjustment,
    ) -> Result<ProjectSnapshot, ProjectError> {
        adjustment.validate()?;
        self.mutate_project(project_id, |doc| {
            doc.master_adjustment = adjustment;
            Ok(())
        })
    }

    pub fn apply_crop(
        &self,
        project_id: &str,
        crop: Option<CropRect>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            if let Some(ref rect) = crop {
                rect.validate_against(&doc.canvas)?;
            }
            doc.crop = crop;
            Ok(())
        })
    }

    pub fn set_tone_curve(
        &self,
        project_id: &str,
        tone_curve: ProjectToneCurve,
    ) -> Result<ProjectSnapshot, ProjectError> {
        tone_curve.validate()?;
        self.mutate_project(project_id, |doc| doc.set_tone_curve(tone_curve))
    }

    pub fn set_color_wheels(
        &self,
        project_id: &str,
        color_wheels: ColorWheelsSpec,
    ) -> Result<ProjectSnapshot, ProjectError> {
        color_wheels.validate()?;
        self.mutate_project(project_id, |doc| doc.set_color_wheels(color_wheels))
    }

    pub fn set_selection(
        &self,
        project_id: &str,
        selection: CanvasSelection,
    ) -> Result<ProjectSnapshot, ProjectError> {
        selection.validate()?;
        self.mutate_project(project_id, |doc| doc.set_selection(selection))
    }

    pub fn clear_selection(&self, project_id: &str) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.clear_selection();
            Ok(())
        })
    }

    pub fn append_layer_brush_stroke(
        &self,
        project_id: &str,
        layer_id: &str,
        stroke: LayerBrushStroke,
    ) -> Result<ProjectSnapshot, ProjectError> {
        stroke.validate()?;
        self.mutate_project(project_id, |doc| {
            doc.append_layer_brush_stroke(layer_id, stroke)
        })
    }

    pub fn clear_layer_brush_strokes(
        &self,
        project_id: &str,
        layer_id: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| doc.clear_layer_brush_strokes(layer_id))
    }

    pub fn set_layer_mask_options(
        &self,
        project_id: &str,
        layer_id: &str,
        disabled: bool,
        inverted: bool,
    ) -> Result<ProjectSnapshot, ProjectError> {
        self.mutate_project(project_id, |doc| {
            doc.set_layer_mask_options(layer_id, disabled, inverted)
        })
    }

    pub fn undo(&self, project_id: &str) -> Result<ProjectSnapshot, ProjectError> {
        let mut history = self.repository.load_history(project_id)?;
        history.undo()?;
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    pub fn redo(&self, project_id: &str) -> Result<ProjectSnapshot, ProjectError> {
        let mut history = self.repository.load_history(project_id)?;
        history.redo()?;
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    fn next_unique_layer_id(&self, doc: &ProjectDocument, prefix: &str) -> String {
        loop {
            let candidate = self.id_gen.next_id(prefix);
            if !doc.layers.iter().any(|layer| layer.id == candidate) {
                return candidate;
            }
        }
    }

    fn next_unique_asset_id(&self, doc: &ProjectDocument, prefix: &str) -> String {
        loop {
            let candidate = self.id_gen.next_id(prefix);
            if !doc.media_pool.iter().any(|asset| asset.id == candidate) {
                return candidate;
            }
        }
    }

    fn mutate_project<F>(
        &self,
        project_id: &str,
        mutate: F,
    ) -> Result<ProjectSnapshot, ProjectError>
    where
        F: FnOnce(&mut ProjectDocument) -> Result<(), ProjectError>,
    {
        let mut history = self.repository.load_history(project_id)?;
        let mut next = history.current().clone();
        mutate(&mut next)?;
        next.touch(self.clock.now_iso8601());
        history.commit(next);
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }
}

fn snapshot_from(history: &ProjectHistory) -> ProjectSnapshot {
    ProjectSnapshot {
        document: history.current().clone(),
        can_undo: history.can_undo(),
        can_redo: history.can_redo(),
        file_path: history.file_path().map(str::to_string),
    }
}
