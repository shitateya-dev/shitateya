//! Application flows for Project Hub management:
//! default project save directory, registered client/team folders, recursive project
//! discovery, persistent recent projects, and separated dialog folder memory.

use std::collections::BTreeMap;

use crate::features::project::application::ports::{
    ClockPort, IdGeneratorPort, ProjectHubStorePort,
};
use crate::features::project::domain::hub::{
    merge_and_sort_discovered_projects, normalize_folder_label, resolve_project_create_path,
    sanitize_project_filename_stem, upsert_recent_project, DialogDirs, DialogKind,
    DiscoveredProjectFile, ProjectHubSnapshot, ProjectSourceKind, RegisteredFolder,
    DEFAULT_FOLDER_LABEL_JA, DEFAULT_SCAN_MAX_DEPTH, MAX_DISCOVERED_PROJECTS,
    RECENT_FOLDER_LABEL_JA,
};
use crate::features::project::domain::production::{
    add_episode_to_series, build_series_membership_context, create_series_record,
    reconcile_production_context, rename_series_episode, rename_series_record,
    reorder_series_episodes, ProductionDeliverableKind, ProjectProductionContext,
    SeriesEpisodeRecord, SeriesRecord,
};
use crate::features::project::domain::{ProjectError, PROJECT_FILE_EXTENSION};

pub struct ProjectHubFlows<'a> {
    store: &'a dyn ProjectHubStorePort,
    clock: &'a dyn ClockPort,
    id_gen: &'a dyn IdGeneratorPort,
}

impl<'a> ProjectHubFlows<'a> {
    pub fn new(
        store: &'a dyn ProjectHubStorePort,
        clock: &'a dyn ClockPort,
        id_gen: &'a dyn IdGeneratorPort,
    ) -> Self {
        Self {
            store,
            clock,
            id_gen,
        }
    }

    pub fn default_projects_dir(&self) -> Result<(String, bool), ProjectError> {
        let config = self.store.load_config()?;
        match config
            .default_projects_dir
            .as_deref()
            .map(str::trim)
            .filter(|dir| !dir.is_empty())
        {
            Some(custom) => Ok((custom.to_string(), true)),
            None => Ok((self.store.system_default_projects_dir(), false)),
        }
    }

    pub fn get_snapshot(&self) -> Result<ProjectHubSnapshot, ProjectError> {
        let config = self.store.load_config()?;
        let (default_dir, is_custom) = match config
            .default_projects_dir
            .as_deref()
            .map(str::trim)
            .filter(|dir| !dir.is_empty())
        {
            Some(custom) => (custom.to_string(), true),
            None => (self.store.system_default_projects_dir(), false),
        };

        // Ensure the default projects directory exists so even a brand-new user has a real folder.
        let _ = self.store.ensure_directory(&default_dir);

        let mut discovered: Vec<DiscoveredProjectFile> = Vec::new();
        discovered.extend(self.store.scan_project_folder(
            &default_dir,
            ProjectSourceKind::DefaultFolder,
            None,
            DEFAULT_FOLDER_LABEL_JA,
            DEFAULT_SCAN_MAX_DEPTH,
            MAX_DISCOVERED_PROJECTS,
        )?);

        for folder in &config.registered_folders {
            let remaining = MAX_DISCOVERED_PROJECTS.saturating_sub(discovered.len());
            if remaining == 0 {
                break;
            }
            if let Ok(found) = self.store.scan_project_folder(
                &folder.path,
                ProjectSourceKind::RegisteredFolder,
                Some(&folder.id),
                &folder.label,
                DEFAULT_SCAN_MAX_DEPTH,
                remaining,
            ) {
                discovered.extend(found);
            }
        }

        let mut recent_canonical_map: BTreeMap<String, String> = BTreeMap::new();
        let mut last_opened_canonical: Option<String> = None;
        let mut last_opened_project_path: Option<String> = None;

        for recent in &config.recent_projects {
            if !self.store.path_exists_file(&recent.path) {
                continue;
            }
            let canonical = self.store.canonicalize_path(&recent.path);
            if last_opened_canonical.is_none() {
                last_opened_canonical = Some(canonical.clone());
                last_opened_project_path = Some(recent.path.clone());
            }
            recent_canonical_map
                .entry(canonical)
                .or_insert_with(|| recent.last_opened_at.clone());

            if let Some(entry) = self.store.peek_project_file(
                &recent.path,
                ProjectSourceKind::Recent,
                None,
                RECENT_FOLDER_LABEL_JA,
                "",
            ) {
                discovered.push(entry);
            }
        }

        let mut projects = merge_and_sort_discovered_projects(
            discovered,
            &recent_canonical_map,
            last_opened_canonical.as_deref(),
        );
        for item in &mut projects {
            if let Some(ref mut ctx) = item.production_context {
                reconcile_production_context(ctx, &config.series);
            }
        }

        Ok(ProjectHubSnapshot {
            default_projects_dir: default_dir,
            default_projects_dir_is_custom: is_custom,
            registered_folders: config.registered_folders,
            recent_projects: config.recent_projects,
            last_opened_project_path,
            dialog_dirs: config.dialog_dirs,
            projects,
            series: config.series,
        })
    }

    pub fn set_default_projects_dir(&self, dir: &str) -> Result<ProjectHubSnapshot, ProjectError> {
        let trimmed = dir.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Default project save directory must not be empty".to_string(),
            ));
        }
        self.store.ensure_directory(trimmed)?;
        let canonical_dir = self.store.canonicalize_path(trimmed);

        let mut config = self.store.load_config()?;
        config.default_projects_dir = Some(canonical_dir);
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn add_registered_folder(
        &self,
        path: &str,
        label: Option<&str>,
    ) -> Result<ProjectHubSnapshot, ProjectError> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Registered folder path must not be empty".to_string(),
            ));
        }
        self.store.ensure_directory(trimmed)?;
        let canonical = self.store.canonicalize_path(trimmed);
        let resolved_label = normalize_folder_label(&canonical, label);

        let mut config = self.store.load_config()?;
        if let Some(existing) = config
            .registered_folders
            .iter_mut()
            .find(|item| self.store.canonicalize_path(&item.path) == canonical)
        {
            existing.label = resolved_label;
            existing.path = canonical;
        } else {
            config.registered_folders.push(RegisteredFolder {
                id: self.id_gen.next_id("folder"),
                label: resolved_label,
                path: canonical,
                added_at: self.clock.now_iso8601(),
            });
        }
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn remove_registered_folder(
        &self,
        folder_id_or_path: &str,
    ) -> Result<ProjectHubSnapshot, ProjectError> {
        let trimmed = folder_id_or_path.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Folder id or path must not be empty".to_string(),
            ));
        }
        let target_canonical = self.store.canonicalize_path(trimmed);
        let mut config = self.store.load_config()?;
        config.registered_folders.retain(|item| {
            item.id != trimmed && self.store.canonicalize_path(&item.path) != target_canonical
        });
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn record_recent_project(
        &self,
        path: &str,
        title: &str,
    ) -> Result<ProjectHubSnapshot, ProjectError> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Recent project path must not be empty".to_string(),
            ));
        }
        let canonical = self.store.canonicalize_path(trimmed);
        let mut config = self.store.load_config()?;
        upsert_recent_project(
            &mut config.recent_projects,
            canonical.clone(),
            &canonical,
            title.to_string(),
            self.clock.now_iso8601(),
            |entry_path| self.store.canonicalize_path(entry_path),
        );
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn get_dialog_dir(&self, kind: DialogKind) -> Result<Option<String>, ProjectError> {
        let config = self.store.load_config()?;
        Ok(config.dialog_dirs.get(kind).map(str::to_string))
    }

    pub fn set_dialog_dir(&self, kind: DialogKind, dir: &str) -> Result<DialogDirs, ProjectError> {
        let trimmed = dir.trim();
        let mut config = self.store.load_config()?;
        if trimmed.is_empty() {
            config.dialog_dirs.set(kind, None);
        } else {
            config.dialog_dirs.set(kind, Some(trimmed.to_string()));
        }
        self.store.save_config(&config)?;
        Ok(config.dialog_dirs)
    }

    pub fn resolve_new_project_save_path(
        &self,
        requested_path: Option<&str>,
        project_name: &str,
    ) -> Result<String, ProjectError> {
        let (default_dir, _) = self.default_projects_dir()?;
        let (candidate, used_default_dir) =
            resolve_project_create_path(&default_dir, requested_path, project_name)?;
        if used_default_dir {
            self.store.ensure_directory(&default_dir)?;
        }

        // Only auto-disambiguate when caller omitted `requested_path` completely
        // (e.g. creating multiple unnamed/similar proposals without specifying a filename).
        let omitted_path = requested_path.map(str::trim).is_none_or(str::is_empty);
        if omitted_path && self.store.path_exists_file(&candidate) {
            let stem = sanitize_project_filename_stem(project_name);
            for suffix in 2..=999 {
                let next_name = format!("{stem}-{suffix}.{PROJECT_FILE_EXTENSION}");
                let next_candidate = crate::features::project::domain::hub::join_dir_and_filename(
                    &default_dir,
                    &next_name,
                );
                if !self.store.path_exists_file(&next_candidate) {
                    return Ok(next_candidate);
                }
            }
        }

        Ok(candidate)
    }

    pub fn create_series(
        &self,
        title: &str,
    ) -> Result<(SeriesRecord, ProjectHubSnapshot), ProjectError> {
        let mut config = self.store.load_config()?;
        let now = self.clock.now_iso8601();
        let series_id = self.next_unique_series_id(&config);
        let scope_id = format!("scope_{series_id}");
        let record = create_series_record(series_id, title, scope_id, now)?;
        config.series.push(record.clone());
        self.store.save_config(&config)?;
        let snapshot = self.get_snapshot()?;
        Ok((record, snapshot))
    }

    pub fn rename_series(
        &self,
        series_id: &str,
        new_title: &str,
    ) -> Result<ProjectHubSnapshot, ProjectError> {
        let mut config = self.store.load_config()?;
        let series = config
            .series
            .iter_mut()
            .find(|item| item.id == series_id)
            .ok_or_else(|| ProjectError::NotFound(format!("Series '{series_id}' not found")))?;
        rename_series_record(series, new_title, self.clock.now_iso8601())?;
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn add_series_episode(
        &self,
        series_id: &str,
        title: &str,
        episode_number: Option<u32>,
    ) -> Result<(SeriesEpisodeRecord, ProjectHubSnapshot), ProjectError> {
        let mut config = self.store.load_config()?;
        let episode_id = self.next_unique_episode_id(&config);
        let series = config
            .series
            .iter_mut()
            .find(|item| item.id == series_id)
            .ok_or_else(|| ProjectError::NotFound(format!("Series '{series_id}' not found")))?;
        let record = add_episode_to_series(
            series,
            episode_id,
            title,
            episode_number,
            self.clock.now_iso8601(),
        )?;
        self.store.save_config(&config)?;
        let snapshot = self.get_snapshot()?;
        Ok((record, snapshot))
    }

    pub fn rename_series_episode(
        &self,
        series_id: &str,
        episode_id: &str,
        new_title: &str,
    ) -> Result<ProjectHubSnapshot, ProjectError> {
        let mut config = self.store.load_config()?;
        let series = config
            .series
            .iter_mut()
            .find(|item| item.id == series_id)
            .ok_or_else(|| ProjectError::NotFound(format!("Series '{series_id}' not found")))?;
        rename_series_episode(series, episode_id, new_title, self.clock.now_iso8601())?;
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn reorder_series_episodes(
        &self,
        series_id: &str,
        ordered_episode_ids: &[String],
    ) -> Result<ProjectHubSnapshot, ProjectError> {
        let mut config = self.store.load_config()?;
        let series = config
            .series
            .iter_mut()
            .find(|item| item.id == series_id)
            .ok_or_else(|| ProjectError::NotFound(format!("Series '{series_id}' not found")))?;
        reorder_series_episodes(series, ordered_episode_ids, self.clock.now_iso8601())?;
        self.store.save_config(&config)?;
        self.get_snapshot()
    }

    pub fn build_project_production_context(
        &self,
        existing_uid: Option<&str>,
        series_id: Option<&str>,
        episode_id: Option<&str>,
        deliverable_kind: ProductionDeliverableKind,
        share_series_settings: bool,
    ) -> Result<Option<ProjectProductionContext>, ProjectError> {
        let Some(clean_series_id) = series_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let mut config = self.store.load_config()?;
        let series = config
            .series
            .iter()
            .find(|item| item.id == clean_series_id)
            .cloned()
            .ok_or_else(|| {
                ProjectError::NotFound(format!("Series '{clean_series_id}' not found"))
            })?;
        let generated_uid = if existing_uid.map(str::trim).is_some_and(|s| !s.is_empty()) {
            String::new()
        } else {
            config.next_production_uid_seq = config.next_production_uid_seq.saturating_add(1);
            let uid = format!("prod_{:06}", config.next_production_uid_seq);
            self.store.save_config(&config)?;
            uid
        };
        let ctx = build_series_membership_context(
            existing_uid,
            &generated_uid,
            &series,
            episode_id,
            deliverable_kind,
            share_series_settings,
        )?;
        Ok(Some(ctx))
    }

    pub fn reconcile_context(
        &self,
        ctx: &mut ProjectProductionContext,
    ) -> Result<(), ProjectError> {
        let config = self.store.load_config()?;
        reconcile_production_context(ctx, &config.series);
        Ok(())
    }

    fn next_unique_series_id(
        &self,
        config: &crate::features::project::domain::hub::ProjectHubConfig,
    ) -> String {
        loop {
            let candidate = self.id_gen.next_id("series");
            if config.series.iter().all(|item| item.id != candidate) {
                return candidate;
            }
        }
    }

    fn next_unique_episode_id(
        &self,
        config: &crate::features::project::domain::hub::ProjectHubConfig,
    ) -> String {
        loop {
            let candidate = self.id_gen.next_id("ep");
            if config
                .series
                .iter()
                .all(|series| series.episodes.iter().all(|ep| ep.id != candidate))
            {
                return candidate;
            }
        }
    }
}
