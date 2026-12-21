use crate::features::project::application::ports::{
    ClockPort, IdGeneratorPort, ProjectRepositoryPort, PsdImporterPort,
};
use crate::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, Layer, LayerKind, ProjectDocument,
    ProjectError, ProjectHistory, WorkspaceMode,
};

#[derive(Debug, Clone)]
pub struct ProjectSnapshot {
    pub document: ProjectDocument,
    pub can_undo: bool,
    pub can_redo: bool,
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
    clock: &'a dyn ClockPort,
    id_gen: &'a dyn IdGeneratorPort,
}

impl<'a> ProjectFlows<'a> {
    pub fn new(
        repository: &'a dyn ProjectRepositoryPort,
        psd_importer: &'a dyn PsdImporterPort,
        clock: &'a dyn ClockPort,
        id_gen: &'a dyn IdGeneratorPort,
    ) -> Self {
        Self {
            repository,
            psd_importer,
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

    pub fn open_project_from_path(&self, path: &str) -> Result<ProjectSnapshot, ProjectError> {
        let document = self.repository.load_document_from_path(path)?;
        document.canvas.validate()?;
        let history = ProjectHistory::new(document);
        let snapshot = snapshot_from(&history);
        self.repository.save_history(history)?;
        Ok(snapshot)
    }

    pub fn save_project_to_path(
        &self,
        project_id: &str,
        path: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let history = self.repository.load_history(project_id)?;
        self.repository
            .save_document_to_path(history.current(), path)?;
        Ok(snapshot_from(&history))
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

    pub fn add_layer(
        &self,
        project_id: &str,
        name: String,
        kind: LayerKind,
        source_path: Option<String>,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let layer = Layer {
            id: self.id_gen.next_id("layer"),
            name,
            kind,
            visible: true,
            opacity: 1.0,
            blend_mode: BlendMode::Normal,
            source_path,
            adjustment: ColorAdjustment::default(),
            locked: false,
        };
        layer.validate()?;
        self.mutate_project(project_id, |doc| {
            doc.layers.push(layer);
            Ok(())
        })
    }

    pub fn import_psd(
        &self,
        project_id: &str,
        psd_path: &str,
    ) -> Result<ProjectSnapshot, ProjectError> {
        let imported_layers = self.psd_importer.import_layers(psd_path)?;
        for layer in &imported_layers {
            layer.validate()?;
        }
        self.mutate_project(project_id, |doc| {
            doc.layers.extend(imported_layers);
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
    }
}
