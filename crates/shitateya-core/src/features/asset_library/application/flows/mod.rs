use crate::features::asset_library::domain::{
    extract_filename, normalize_tags, validate_entry_id, AssetLibraryClockPort, AssetLibraryEntry,
    AssetLibraryError, AssetLibraryInspectorPort, AssetLibraryKind, AssetLibraryPort,
    AssetLibraryQuery, ImportedLibraryAsset, ProjectAssetImportPort, SaveAssetToLibraryRequest,
    UpdateAssetLibraryEntryRequest, THUMBNAIL_DIMENSION_PX,
};

/// Application workflows for the Cross-Project Shared Asset Library:
/// saving portable assets + quality/style recipe cards, searching across projects,
/// inspecting recipes, editing metadata, deleting entries, and importing into projects.
pub struct AssetLibraryFlows<'a> {
    store: &'a dyn AssetLibraryPort,
    clock: &'a dyn AssetLibraryClockPort,
    inspector: Option<&'a dyn AssetLibraryInspectorPort>,
}

impl<'a> AssetLibraryFlows<'a> {
    pub fn new(store: &'a dyn AssetLibraryPort, clock: &'a dyn AssetLibraryClockPort) -> Self {
        Self {
            store,
            clock,
            inspector: None,
        }
    }

    pub fn with_inspector(mut self, inspector: &'a dyn AssetLibraryInspectorPort) -> Self {
        self.inspector = Some(inspector);
        self
    }

    /// Saves a local asset file, its companion files (`.mtl`, textures, `.bin`), an auto-generated
    /// thumbnail, optional 3D geometry specs, and the complete Quality/Style Recipe Card into the
    /// cross-project Shared Asset Library.
    pub fn save_asset(
        &self,
        request: SaveAssetToLibraryRequest,
    ) -> Result<AssetLibraryEntry, AssetLibraryError> {
        let source_path = request.source_path.trim().to_string();
        if source_path.is_empty() {
            return Err(AssetLibraryError::InvalidSpec(
                "source_path must not be empty".to_string(),
            ));
        }
        let title = request.title.trim().to_string();
        if title.is_empty() {
            return Err(AssetLibraryError::InvalidSpec(
                "title must not be empty".to_string(),
            ));
        }
        let original_filename = extract_filename(&source_path)?;
        let kind = request
            .kind
            .or_else(|| AssetLibraryKind::from_filename(&original_filename))
            .ok_or_else(|| {
                AssetLibraryError::InvalidSpec(format!(
                    "could not detect asset kind from '{original_filename}'; specify kind explicitly (model3d, image, video, audio)"
                ))
            })?;

        let recipe = request.recipe.normalized();
        recipe.validate()?;

        let geometry = if kind == AssetLibraryKind::Model3d {
            self.inspector
                .and_then(|insp| insp.inspect_3d_geometry(&source_path))
        } else {
            None
        };
        let rendered_thumbnail = if kind == AssetLibraryKind::Model3d {
            self.inspector.and_then(|insp| {
                insp.render_3d_thumbnail_png(
                    &source_path,
                    THUMBNAIL_DIMENSION_PX,
                    THUMBNAIL_DIMENSION_PX,
                )
            })
        } else {
            None
        };

        let now_iso = self.clock.now_iso8601();
        let entry_id = self.clock.generate_entry_id(&title);
        let mut used_in_projects = Vec::new();
        if let Some(proj) = request
            .source_project
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            used_in_projects.push(proj.to_string());
        }

        let draft = AssetLibraryEntry {
            id: entry_id,
            title,
            kind,
            stored_rel_path: format!("asset/{original_filename}"),
            original_filename,
            companion_rel_paths: Vec::new(),
            thumbnail_rel_path: None,
            file_size_bytes: 0,
            geometry,
            recipe,
            created_at_iso: now_iso.clone(),
            updated_at_iso: now_iso,
            used_in_projects,
        };
        draft.validate()?;

        self.store
            .save(&draft, &source_path, rendered_thumbnail.as_deref())
    }

    /// Searches library entries matching text, kind, tags, and minimum rating, ordered newest first.
    pub fn search_assets(
        &self,
        query: &AssetLibraryQuery,
    ) -> Result<Vec<AssetLibraryEntry>, AssetLibraryError> {
        let mut entries: Vec<AssetLibraryEntry> = self
            .store
            .list()?
            .into_iter()
            .filter(|entry| entry.matches_query(query))
            .collect();

        entries.sort_by(|a, b| {
            b.updated_at_iso
                .cmp(&a.updated_at_iso)
                .then_with(|| b.created_at_iso.cmp(&a.created_at_iso))
                .then_with(|| b.id.cmp(&a.id))
        });

        if let Some(limit) = query.limit {
            entries.truncate(limit);
        }
        Ok(entries)
    }

    /// Loads a single library entry (including its complete recipe card) by ID.
    pub fn get_entry(&self, entry_id: &str) -> Result<AssetLibraryEntry, AssetLibraryError> {
        validate_entry_id(entry_id)?;
        self.store
            .get(entry_id)?
            .ok_or_else(|| AssetLibraryError::NotFound(entry_id.to_string()))
    }

    /// Updates mutable title and recipe metadata fields on an existing entry in place.
    pub fn update_entry(
        &self,
        request: UpdateAssetLibraryEntryRequest,
    ) -> Result<AssetLibraryEntry, AssetLibraryError> {
        let mut entry = self.get_entry(&request.entry_id)?;

        if let Some(title) = request.title {
            let trimmed = title.trim().to_string();
            if trimmed.is_empty() {
                return Err(AssetLibraryError::InvalidSpec(
                    "title must not be empty".to_string(),
                ));
            }
            entry.title = trimmed;
        }
        if let Some(language) = request.language {
            let trimmed = language.trim().to_string();
            entry.recipe.language = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            };
        }
        if let Some(script) = request.script {
            entry.recipe.script = if script.trim().is_empty() {
                None
            } else {
                Some(script)
            };
        }
        if let Some(prompt) = request.prompt {
            let trimmed = prompt.trim().to_string();
            entry.recipe.prompt = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            };
        }
        if let Some(quality_notes) = request.quality_notes {
            entry.recipe.quality_notes = quality_notes.trim().to_string();
        }
        if let Some(style_summary) = request.style_summary {
            entry.recipe.style_summary = style_summary.trim().to_string();
        }
        if let Some(tags) = request.tags {
            entry.recipe.tags = normalize_tags(tags);
        }
        if let Some(rating) = request.rating {
            entry.recipe.rating = rating;
        }

        entry.updated_at_iso = self.clock.now_iso8601();
        entry.validate()?;
        self.store.update(&entry)
    }

    /// Permanently removes a library entry and its stored copy from disk.
    pub fn delete_entry(&self, entry_id: &str) -> Result<(), AssetLibraryError> {
        validate_entry_id(entry_id)?;
        let deleted = self.store.delete(entry_id)?;
        if !deleted {
            return Err(AssetLibraryError::NotFound(entry_id.to_string()));
        }
        Ok(())
    }

    /// Resolves the absolute filesystem path of the entry's stored primary asset file.
    pub fn resolve_asset_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<String, AssetLibraryError> {
        self.store.resolve_entry_asset_path(entry)
    }

    /// Resolves the absolute filesystem path of the entry's stored thumbnail PNG if present.
    pub fn resolve_thumbnail_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<Option<String>, AssetLibraryError> {
        self.store.resolve_entry_thumbnail_path(entry)
    }

    /// Reads the PNG thumbnail bytes for a library entry by ID.
    pub fn read_thumbnail_bytes(
        &self,
        entry_id: &str,
    ) -> Result<Option<Vec<u8>>, AssetLibraryError> {
        let entry = self.get_entry(entry_id)?;
        self.store.read_thumbnail_bytes(&entry)
    }

    /// Imports a library entry into a target project:
    /// - If the project is saved on disk, copies the asset + companions into
    ///   `<project_dir>/library_imports/<entry_id>/` so the project stays self-contained.
    /// - Otherwise references the library's own stored copy (independent of original source files).
    /// - Registers the asset into the project's MediaPool and records the project in `used_in_projects`.
    pub fn import_into_project(
        &self,
        project_id: &str,
        entry_id: &str,
        source: &str,
        project_importer: &dyn ProjectAssetImportPort,
    ) -> Result<ImportedLibraryAsset, AssetLibraryError> {
        let mut entry = self.get_entry(entry_id)?;
        let target = project_importer.project_import_target(project_id)?;

        let imported_path = if let Some(ref project_dir) = target.project_dir {
            let trimmed_dir = project_dir.trim_end_matches(['/', '\\']);
            let dest_dir = format!("{trimmed_dir}/library_imports/{}", entry.id);
            self.store.copy_entry_assets_to_dir(&entry, &dest_dir)?
        } else {
            self.store.resolve_entry_asset_path(&entry)?
        };

        let media_asset_id =
            project_importer.register_media_asset(&target.project_id, &imported_path, source)?;

        let now_iso = self.clock.now_iso8601();
        if entry.record_project_usage(&target.project_label, &now_iso) {
            entry = self.store.update(&entry)?;
        }

        Ok(ImportedLibraryAsset {
            entry,
            imported_path,
            media_asset_id,
            project_id: target.project_id,
        })
    }
}
