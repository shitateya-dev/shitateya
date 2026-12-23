//! 素材ごと持ち運べるプロジェクト。
//!
//! Photo（レイヤー・素材プール）とタイムライン（クリップ・別音声）の素材参照を 1 つの一覧に集め、
//! 保存・読み込み・まとめ・つなぎ直しのどれでも、同じ付け替え表を両方へ当てる。

use std::collections::{BTreeMap, BTreeSet};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::{CoreError, ShitateyaApp, ShtProjectBundle};
use crate::features::project::application::flows::asset_links::AssetLinkFlows;
use crate::features::project::domain::asset_links::{
    group_asset_references, AssetCollectionReport, AssetReference, AssetRelinkReport,
    AssetRelinkRequest, AssetRemap, AssetUser, AssetUserKind, PortableSettingUsage,
    PortableSettingsManifest, PORTABLE_SETTINGS_MANIFEST_FILENAME,
};
use crate::features::project::domain::{ProjectDocument, ProjectError};
use crate::features::timeline::domain::media_sources::TimelineMediaUser;
use crate::features::timeline::domain::TimelineSequence;

impl ShitateyaApp {
    /// 見つからない素材と、それを使っているレイヤー・素材プール・クリップ。
    pub fn list_missing_assets(&self, project_id: &str) -> Result<Vec<AssetReference>, CoreError> {
        let references = self.asset_references(project_id)?;
        Ok(self.asset_link_flows().missing_assets(references))
    }

    /// プロジェクトが使う素材を `<プロジェクト名>_assets/` へまとめ、参照先を付け替えて保存する。
    pub fn collect_project_assets(
        &self,
        project_id: &str,
        source: &str,
    ) -> Result<AssetCollectionReport, CoreError> {
        let project_file = self.saved_project_file(project_id)?;
        let references = self.asset_references(project_id)?;
        let (remap, mut report) = self
            .asset_link_flows()
            .collect_assets(&project_file, references)?;
        if let Some(manifest) = self.build_portable_settings_manifest(project_id)? {
            let manifest_path = Path::new(&report.assets_dir)
                .join(PORTABLE_SETTINGS_MANIFEST_FILENAME)
                .to_string_lossy()
                .into_owned();
            write_settings_manifest_atomically(&manifest_path, &manifest)?;
            report.settings_manifest_path = Some(manifest_path);
            report.settings_manifest = Some(manifest);
        }
        self.apply_asset_remap(
            project_id,
            &project_file,
            &remap,
            source,
            "Project assets collected",
        )?;
        Ok(report)
    }

    /// 見つからない素材を、明示した付け替えと、指定フォルダ内の同じ名前のファイルでつなぎ直して保存する。
    pub fn relink_missing_assets(
        &self,
        project_id: &str,
        request: &AssetRelinkRequest,
        source: &str,
    ) -> Result<AssetRelinkReport, CoreError> {
        let project_file = self.saved_project_file(project_id)?;
        let document = self.project_flows().get_project(project_id)?.document;
        let recorded_sizes: BTreeMap<String, u64> = document
            .media_pool
            .iter()
            .filter(|asset| asset.file_size_bytes > 0)
            .map(|asset| (asset.path.clone(), asset.file_size_bytes))
            .collect();
        let references = self.asset_references(project_id)?;
        let (remap, report) =
            self.asset_link_flows()
                .plan_relink(references, request, &recorded_sizes)?;
        self.apply_asset_remap(
            project_id,
            &project_file,
            &remap,
            source,
            "Missing assets relinked",
        )?;
        Ok(report)
    }

    /// 読み込んだ `.sht` の相対的な記録を、開いた場所を基準に完全な場所へ戻す。
    pub(super) fn resolve_bundle_assets(
        &self,
        bundle: &mut ShtProjectBundle,
        project_file: &str,
    ) -> Result<(), CoreError> {
        let recorded = asset_paths(&bundle.document, bundle.timeline.as_ref());
        let remap = self
            .asset_link_flows()
            .resolved_remap(project_file, &recorded)?;
        remap_bundle(bundle, &remap);
        Ok(())
    }

    /// 保存する `.sht` で、プロジェクトのフォルダの中の素材を相対的な場所で記録する。
    pub(super) fn make_bundle_assets_portable(
        &self,
        bundle: &mut ShtProjectBundle,
        project_file: &str,
    ) -> Result<(), CoreError> {
        let current = asset_paths(&bundle.document, bundle.timeline.as_ref());
        let remap = self
            .asset_link_flows()
            .portable_remap(project_file, &current)?;
        remap_bundle(bundle, &remap);
        Ok(())
    }

    fn asset_link_flows(&self) -> AssetLinkFlows<'_> {
        AssetLinkFlows::new(&self.asset_files)
    }

    fn asset_references(&self, project_id: &str) -> Result<Vec<AssetReference>, CoreError> {
        let document = self.project_flows().get_project(project_id)?.document;
        let timeline = self.timeline_flows().get_timeline(project_id)?;
        let timeline_entries = timeline.media_sources().into_iter().map(|source| {
            let user = match source.user {
                TimelineMediaUser::Clip {
                    track_id,
                    clip_id,
                    name,
                    compound_id,
                    compound_name,
                } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: clip_id,
                    name,
                    track_id: Some(track_id),
                    compound_id,
                    compound_name,
                },
                TimelineMediaUser::SeparateAudio {
                    clip_id,
                    compound_id,
                    compound_name,
                } => AssetUser {
                    kind: AssetUserKind::AudioSplitEdit,
                    name: clip_id.clone(),
                    id: clip_id,
                    track_id: None,
                    compound_id,
                    compound_name,
                },
                TimelineMediaUser::TrimPathMarker { overlay_id, name } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: overlay_id,
                    name,
                    track_id: None,
                    compound_id: None,
                    compound_name: None,
                },
                TimelineMediaUser::CelTimesheetCell {
                    layer_id,
                    layer_name,
                    cell_key,
                } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: format!("{layer_id}:{cell_key}"),
                    name: format!("セル {layer_name}（{cell_key}）"),
                    track_id: None,
                    compound_id: None,
                    compound_name: None,
                },
                TimelineMediaUser::ImageSequenceFrame {
                    track_id,
                    clip_id,
                    name,
                    compound_id,
                    compound_name,
                    ..
                }
                | TimelineMediaUser::ImageSequenceSubstitute {
                    track_id,
                    clip_id,
                    name,
                    compound_id,
                    compound_name,
                } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: clip_id,
                    name,
                    track_id: Some(track_id),
                    compound_id,
                    compound_name,
                },
            };
            (source.path, user)
        });
        Ok(group_asset_references(
            document
                .asset_reference_entries()
                .into_iter()
                .chain(timeline_entries),
        ))
    }

    fn build_portable_settings_manifest(
        &self,
        project_id: &str,
    ) -> Result<Option<PortableSettingsManifest>, CoreError> {
        let document = self.project_flows().get_project(project_id)?.document;
        let timeline = self.timeline_flows().get_timeline(project_id)?;
        let entries = timeline.collect_scene_setting_refs();
        let ctx = document.production_context.as_ref();
        if ctx.is_none() && entries.is_empty() {
            return Ok(None);
        }

        let mut adopted_versions = BTreeSet::new();
        let mut char_ids = BTreeSet::new();
        let mut location_ids = BTreeSet::new();
        let mut costume_ids = BTreeSet::new();
        let mut usages = Vec::with_capacity(entries.len());
        let mut cut_overrides = Vec::new();

        for entry in entries {
            if let Some(ref v) = entry.settings.setting_version {
                adopted_versions.insert(v.clone());
            }
            for cid in &entry.settings.character_ids {
                char_ids.insert(cid.clone());
            }
            if let Some(ref lid) = entry.settings.location_id {
                location_ids.insert(lid.clone());
            }
            if let Some(ref cid) = entry.settings.costume_id {
                costume_ids.insert(cid.clone());
            }
            let usage = PortableSettingUsage {
                clip_id: entry.clip_id,
                clip_name: entry.clip_name,
                compound_id: entry.compound_id,
                compound_name: entry.compound_name,
                character_ids: entry.settings.character_ids,
                location_id: entry.settings.location_id,
                costume_id: entry.settings.costume_id,
                setting_version: entry.settings.setting_version,
                costume_override: entry.settings.costume_override,
            };
            if usage.costume_override.is_some() {
                cut_overrides.push(usage.clone());
            }
            usages.push(usage);
        }

        Ok(Some(PortableSettingsManifest {
            schema_version: 1,
            production_uid: ctx.map(|c| c.production_uid.clone()),
            series_id: ctx.and_then(|c| c.series_id.clone()),
            series_title: ctx.and_then(|c| c.series_title.clone()),
            episode_id: ctx.and_then(|c| c.episode_id.clone()),
            shared_scope_id: ctx.and_then(|c| c.shared_scope_id.clone()),
            adopted_versions: adopted_versions.into_iter().collect(),
            referenced_character_ids: char_ids.into_iter().collect(),
            referenced_location_ids: location_ids.into_iter().collect(),
            referenced_costume_ids: costume_ids.into_iter().collect(),
            cut_overrides,
            usages,
        }))
    }

    fn saved_project_file(&self, project_id: &str) -> Result<String, CoreError> {
        self.project_flows()
            .get_project(project_id)?
            .file_path
            .filter(|path| !path.trim().is_empty())
            .ok_or_else(|| {
                CoreError::Project(ProjectError::InvalidSpec(
                    "Save the project to a file before collecting or relinking assets".to_string(),
                ))
            })
    }

    /// Photo とタイムラインへ同じ付け替えを当て、ライブ同期へ知らせ、プロジェクトファイルへ保存する。
    fn apply_asset_remap(
        &self,
        project_id: &str,
        project_file: &str,
        remap: &AssetRemap,
        source: &str,
        summary: &str,
    ) -> Result<(), CoreError> {
        if remap.is_empty() {
            return Ok(());
        }
        let snapshot = self.project_flows().remap_asset_paths(project_id, remap)?;
        let mut timeline = self.timeline_flows().get_timeline(project_id)?;
        if timeline.remap_media_sources(remap) > 0 {
            timeline.touch();
            self.timeline_flows().restore_timeline(timeline)?;
        }
        self.record_sync(project_id, snapshot.document.revision, source, summary)?;
        self.save_project_to_path(project_id, project_file)?;
        Ok(())
    }
}

static SETTINGS_MANIFEST_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_SETTINGS_MANIFEST_TMP_ATTEMPTS: usize = 32;

struct TempManifestGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for TempManifestGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

fn create_unique_manifest_temp(
    target: &Path,
) -> Result<(std::fs::File, TempManifestGuard), CoreError> {
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(PORTABLE_SETTINGS_MANIFEST_FILENAME);
    let pid = std::process::id();
    for _ in 0..MAX_SETTINGS_MANIFEST_TMP_ATTEMPTS {
        let seq = SETTINGS_MANIFEST_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = target.with_file_name(format!(".{file_name}.shitateya-tmp-{pid}-{seq}"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
        {
            Ok(file) => {
                return Ok((
                    file,
                    TempManifestGuard {
                        path: tmp_path,
                        published: false,
                    },
                ));
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                    "Failed to create temporary settings manifest: {err}"
                ))));
            }
        }
    }
    Err(CoreError::Project(ProjectError::InvalidSpec(
        "Failed to allocate a unique temporary settings manifest path".to_string(),
    )))
}

fn write_settings_manifest_atomically(
    manifest_path: &str,
    manifest: &PortableSettingsManifest,
) -> Result<(), CoreError> {
    let target = Path::new(manifest_path);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|err| {
            CoreError::Project(ProjectError::InvalidSpec(format!(
                "Failed to create assets directory for settings manifest: {err}"
            )))
        })?;
    }
    let json = serde_json::to_vec_pretty(manifest).map_err(|err| {
        CoreError::Project(ProjectError::InvalidSpec(format!(
            "Failed to serialize settings manifest: {err}"
        )))
    })?;
    let (mut file, mut guard) = create_unique_manifest_temp(target)?;
    file.write_all(&json).map_err(|err| {
        CoreError::Project(ProjectError::InvalidSpec(format!(
            "Failed to write temporary settings manifest: {err}"
        )))
    })?;
    file.flush().map_err(|err| {
        CoreError::Project(ProjectError::InvalidSpec(format!(
            "Failed to flush temporary settings manifest: {err}"
        )))
    })?;
    drop(file);
    std::fs::rename(&guard.path, target).map_err(|err| {
        CoreError::Project(ProjectError::InvalidSpec(format!(
            "Failed to finalize settings manifest: {err}"
        )))
    })?;
    guard.published = true;
    Ok(())
}

fn asset_paths(document: &ProjectDocument, timeline: Option<&TimelineSequence>) -> Vec<String> {
    let photo = document
        .asset_reference_entries()
        .into_iter()
        .map(|(path, _)| path);
    let video = timeline
        .map(TimelineSequence::media_sources)
        .unwrap_or_default()
        .into_iter()
        .map(|source| source.path);
    let mut paths: Vec<String> = photo
        .chain(video)
        .filter(|p| !p.trim().is_empty())
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

fn remap_bundle(bundle: &mut ShtProjectBundle, remap: &AssetRemap) {
    if remap.is_empty() {
        return;
    }
    bundle.document.remap_asset_paths(remap);
    if let Some(timeline) = bundle.timeline.as_mut() {
        timeline.remap_media_sources(remap);
    }
}
