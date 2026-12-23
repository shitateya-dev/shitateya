//! 素材ごと持ち運べるプロジェクト。
//!
//! Photo（レイヤー・素材プール）とタイムライン（クリップ・別音声）の素材参照を 1 つの一覧に集め、
//! 保存・読み込み・まとめ・つなぎ直しのどれでも、同じ付け替え表を両方へ当てる。

use std::collections::{BTreeMap, BTreeSet};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::{CoreError, ShitateyaApp, ShtProjectBundle};
use crate::features::project::application::flows::asset_links::{
    AssetLinkFlows, BundleProjectAssetInput,
};
use crate::features::project::application::ports::AssetFileStorePort;
use crate::features::project::domain::asset_links::{
    assets_folder_name, bundle_settings_manifest_filename, candidate_project_file_names,
    group_asset_references, is_path_inside_or_equal, is_relative_reference,
    is_safe_portable_relative_path, normalize_lexically, portable_reference, resolve_reference,
    AssetCollectionReport, AssetMove, AssetReference, AssetRelinkReport, AssetRelinkRequest,
    AssetRemap, AssetUser, AssetUserKind, BundledProjectEntry, ExtractedBundleProjectReport,
    MultiProjectBundleReport, MultiProjectBundleRequest, PortableSettingUsage,
    PortableSettingsManifest, BUNDLE_MANIFESTS_DIR_NAME, LOSSLESS_DEDUP_SAVINGS_KIND,
    PORTABLE_SETTINGS_MANIFEST_FILENAME, SHARED_ASSETS_DIR_NAME,
};
use crate::features::project::domain::{
    format_corrupt_project_file_error, ProjectDocument, ProjectError,
};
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

    /// 複数案の `.sht` プロジェクトを、内容一致で重複排除した共有素材フォルダ付きの一式ディレクトリへ
    /// 原子的に書き出す。元の `.sht` および元素材ファイルは一切変更しない。
    pub fn bundle_projects(
        &self,
        request: &MultiProjectBundleRequest,
    ) -> Result<MultiProjectBundleReport, CoreError> {
        if request.project_files.is_empty() {
            return Err(CoreError::Project(ProjectError::InvalidSpec(
                "bundle_projects requires at least one project file".to_string(),
            )));
        }
        let output_dir_abs = self.validate_clean_output_dir(&request.output_dir)?;
        let output_path = Path::new(&output_dir_abs);

        // 重複入力（シンボリックリンク経由を含む）を正規化して排除し、元 `.sht` を読み込む。
        let mut seen_inputs = BTreeSet::new();
        let mut loaded_projects: Vec<(String, ShtProjectBundle)> = Vec::new();
        for raw_project_path in &request.project_files {
            if raw_project_path.trim().is_empty() {
                return Err(CoreError::Project(ProjectError::InvalidSpec(
                    "Project file path in bundle_projects must not be empty".to_string(),
                )));
            }
            let canonical = self.asset_files.absolute_path(raw_project_path)?;
            if !self.asset_files.is_file(&canonical) {
                return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                    "Project file does not exist: {raw_project_path}"
                ))));
            }
            if is_path_inside_or_equal(output_path, Path::new(&canonical)) {
                return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                    "Output directory '{}' must not overwrite project file '{canonical}'",
                    output_dir_abs
                ))));
            }
            if !seen_inputs.insert(canonical.clone()) {
                continue;
            }
            let bundle = self.read_project_bundle_isolated(&canonical)?;
            loaded_projects.push((canonical, bundle));
        }

        // 各作品の相対参照を元 `.sht` フォルダ基準で厳密に解決し、2 パス走査用の入力を組み立てる（CWD 非依存）。
        let mut asset_inputs = Vec::with_capacity(loaded_projects.len());
        for (source_path, bundle) in &mut loaded_projects {
            resolve_bundle_assets_strict(bundle, source_path);
            let references =
                collect_asset_references_from_parts(&bundle.document, bundle.timeline.as_ref());
            let marked_non_redistributable = collect_non_redistributable_paths(&bundle.document);
            asset_inputs.push(BundleProjectAssetInput {
                source_path: source_path.clone(),
                references,
                marked_non_redistributable,
            });
        }

        let output_existed_empty = output_path.is_dir();
        let staging = create_unique_staging_dir(output_path, "shitateya-bundle-tmp")?;
        let staging_dir_str = staging.path.to_string_lossy().into_owned();
        let staging_shared_dir = staging.path.join(SHARED_ASSETS_DIR_NAME);
        let staging_shared_str = staging_shared_dir.to_string_lossy().into_owned();
        std::fs::create_dir_all(&staging_shared_dir).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!(
                "Failed to create staging shared_assets directory: {err}"
            )))
        })?;

        let explicit_excluded = resolve_explicit_excluded_paths(
            &self.asset_files,
            &request.excluded_non_redistributable_paths,
        )?;
        let outcome = self.asset_link_flows().bundle_projects_shared(
            &staging_shared_str,
            &asset_inputs,
            &explicit_excluded,
        )?;

        let excluded_path_set: BTreeSet<String> = outcome
            .excluded_non_redistributable
            .iter()
            .map(|entry| entry.path.clone())
            .collect();
        let mut used_lower_names = BTreeSet::new();
        let mut bundled_entries = Vec::with_capacity(loaded_projects.len());
        for (idx, (source_path, mut bundle)) in loaded_projects.into_iter().enumerate() {
            let remap = &outcome.project_remaps[idx];
            remap_bundle(&mut bundle, remap);
            mark_excluded_media_assets(&mut bundle.document, &excluded_path_set);
            convert_paths_under_root_to_relative(&mut bundle, &staging_dir_str);

            let file_name = Path::new(&source_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "project.sht".to_string());
            let bundled_file_name =
                choose_unique_project_filename(&file_name, &mut used_lower_names);
            let bundled_stem = Path::new(&bundled_file_name)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "project".to_string());
            let staging_project_path = staging.path.join(&bundled_file_name);

            let settings_manifest_path = if let Some(manifest) =
                build_settings_manifest_from_parts(&bundle.document, bundle.timeline.as_ref())
            {
                let manifest_file = staging
                    .path
                    .join(BUNDLE_MANIFESTS_DIR_NAME)
                    .join(bundle_settings_manifest_filename(&bundled_stem));
                let manifest_str = manifest_file.to_string_lossy().into_owned();
                write_settings_manifest_atomically(&manifest_str, &manifest)?;
                Some(rebase_path_prefix(
                    &manifest_str,
                    &staging_dir_str,
                    &output_dir_abs,
                ))
            } else {
                None
            };

            write_bundle_json_file(&staging_project_path, &bundle)?;

            let final_project_path = output_path
                .join(&bundled_file_name)
                .to_string_lossy()
                .into_owned();
            bundled_entries.push(BundledProjectEntry {
                original_path: source_path,
                bundled_project_path: final_project_path,
                project_name: bundle.document.name,
                asset_count: outcome.project_asset_counts[idx],
                missing_count: outcome.project_missing_counts[idx],
                excluded_count: outcome.project_excluded_counts[idx],
                settings_manifest_path,
            });
        }

        promote_staging_dir(staging, output_path, output_existed_empty)?;

        let final_shared_assets_dir = output_path
            .join(SHARED_ASSETS_DIR_NAME)
            .to_string_lossy()
            .into_owned();
        let copied_assets =
            rebase_asset_moves(outcome.copied_assets, &staging_dir_str, &output_dir_abs);
        let reused_assets =
            rebase_asset_moves(outcome.reused_assets, &staging_dir_str, &output_dir_abs);

        Ok(MultiProjectBundleReport {
            output_dir: output_dir_abs,
            bundled_projects: bundled_entries,
            shared_assets_dir: final_shared_assets_dir,
            unique_shared_assets: outcome.unique_shared_assets,
            total_asset_references: outcome.total_asset_references,
            deduplicated_reference_count: outcome.deduplicated_reference_count,
            naive_individual_bytes: outcome.naive_individual_bytes,
            deduplicated_shared_bytes: outcome.deduplicated_shared_bytes,
            dedup_saved_bytes: outcome.dedup_saved_bytes,
            dedup_saved_percent: outcome.dedup_saved_percent,
            savings_kind: LOSSLESS_DEDUP_SAVINGS_KIND.to_string(),
            excluded_non_redistributable: outcome.excluded_non_redistributable,
            missing: outcome.missing,
            copied_assets,
            reused_assets,
        })
    }

    /// 共有素材一式内の特定 1 案だけを、必要な素材一式（3D 付随ファイル・設定マニフェスト含む）と
    /// ともに単独フォルダへ原子的に取り出す。元の共有素材一式は一切変更しない。
    pub fn extract_bundle_project(
        &self,
        bundled_project_path: &str,
        output_dir: &str,
    ) -> Result<ExtractedBundleProjectReport, CoreError> {
        if bundled_project_path.trim().is_empty() {
            return Err(CoreError::Project(ProjectError::InvalidSpec(
                "bundled_project_path must not be empty".to_string(),
            )));
        }
        let source_abs = self.asset_files.absolute_path(bundled_project_path)?;
        if !self.asset_files.is_file(&source_abs) {
            return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                "Bundled project file does not exist: {bundled_project_path}"
            ))));
        }
        let bundle_dir = Path::new(&source_abs)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or_else(|| {
                CoreError::Project(ProjectError::InvalidSpec(format!(
                    "Cannot determine parent folder for '{source_abs}'"
                )))
            })?;
        let bundle_shared_dir = bundle_dir.join(SHARED_ASSETS_DIR_NAME);
        let bundle_manifests_dir = bundle_dir.join(BUNDLE_MANIFESTS_DIR_NAME);
        if !bundle_shared_dir.is_dir() {
            return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                "Project '{bundled_project_path}' is not inside a valid multi-project bundle (missing '{SHARED_ASSETS_DIR_NAME}/')"
            ))));
        }

        let output_dir_abs = self.validate_clean_output_dir(output_dir)?;
        let output_path = Path::new(&output_dir_abs);
        if is_path_inside_or_equal(output_path, bundle_dir)
            || is_path_inside_or_equal(bundle_dir, output_path)
        {
            return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                "Extract destination '{}' must not overlap the source bundle '{}'",
                output_dir_abs,
                bundle_dir.display()
            ))));
        }

        let mut bundle = self.read_project_bundle_isolated(&source_abs)?;
        // バンドル外へ脱出する相対パス（`../` 等）は安全のため拒否する。
        for recorded in asset_paths(&bundle.document, bundle.timeline.as_ref()) {
            if is_relative_reference(&recorded) && !is_safe_portable_relative_path(&recorded) {
                return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                    "Unsafe relative asset reference escapes bundle directory: {recorded}"
                ))));
            }
        }
        resolve_bundle_assets_strict(&mut bundle, &source_abs);

        let variant_file_name = Path::new(&source_abs)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "project.sht".to_string());
        let variant_stem = Path::new(&variant_file_name)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "project".to_string());
        let target_sht_name = format!("{variant_stem}.sht");
        let assets_folder = assets_folder_name(&variant_stem);

        let output_existed_empty = output_path.is_dir();
        let staging = create_unique_staging_dir(output_path, "shitateya-extract-tmp")?;
        let staging_dir_str = staging.path.to_string_lossy().into_owned();
        let staging_assets_dir = staging.path.join(&assets_folder);
        let staging_assets_str = staging_assets_dir.to_string_lossy().into_owned();
        std::fs::create_dir_all(&staging_assets_dir).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!(
                "Failed to create staging assets directory: {err}"
            )))
        })?;

        let input = BundleProjectAssetInput {
            source_path: source_abs.clone(),
            references: collect_asset_references_from_parts(
                &bundle.document,
                bundle.timeline.as_ref(),
            ),
            marked_non_redistributable: collect_non_redistributable_paths(&bundle.document),
        };
        let outcome = self
            .asset_link_flows()
            .extract_single_project_assets(&staging_assets_str, &input)?;

        remap_bundle(&mut bundle, &outcome.remap);
        convert_paths_under_root_to_relative(&mut bundle, &staging_dir_str);

        let bundled_manifest_src =
            bundle_manifests_dir.join(bundle_settings_manifest_filename(&variant_stem));
        let staging_manifest_dst = staging_assets_dir.join(PORTABLE_SETTINGS_MANIFEST_FILENAME);
        let settings_manifest_path = if bundled_manifest_src.is_file() {
            std::fs::copy(&bundled_manifest_src, &staging_manifest_dst).map_err(|err| {
                CoreError::Project(ProjectError::Storage(format!(
                    "Failed to copy settings manifest '{}': {err}",
                    bundled_manifest_src.display()
                )))
            })?;
            Some(rebase_path_prefix(
                &staging_manifest_dst.to_string_lossy(),
                &staging_dir_str,
                &output_dir_abs,
            ))
        } else if let Some(manifest) =
            build_settings_manifest_from_parts(&bundle.document, bundle.timeline.as_ref())
        {
            let manifest_str = staging_manifest_dst.to_string_lossy().into_owned();
            write_settings_manifest_atomically(&manifest_str, &manifest)?;
            Some(rebase_path_prefix(
                &manifest_str,
                &staging_dir_str,
                &output_dir_abs,
            ))
        } else {
            None
        };

        let staging_project_path = staging.path.join(&target_sht_name);
        write_bundle_json_file(&staging_project_path, &bundle)?;

        promote_staging_dir(staging, output_path, output_existed_empty)?;

        let final_project_path = output_path
            .join(&target_sht_name)
            .to_string_lossy()
            .into_owned();
        let final_assets_dir = output_path
            .join(&assets_folder)
            .to_string_lossy()
            .into_owned();
        let copied_assets =
            rebase_asset_moves(outcome.copied_assets, &staging_dir_str, &output_dir_abs);
        let reused_assets =
            rebase_asset_moves(outcome.reused_assets, &staging_dir_str, &output_dir_abs);

        Ok(ExtractedBundleProjectReport {
            source_project_path: source_abs,
            output_dir: output_dir_abs,
            extracted_project_path: final_project_path,
            assets_dir: final_assets_dir,
            project_name: bundle.document.name,
            copied_assets,
            reused_assets,
            extracted_bytes: outcome.extracted_bytes,
            excluded_non_redistributable: outcome.excluded_non_redistributable,
            missing: outcome.missing,
            settings_manifest_path,
        })
    }

    fn read_project_bundle_isolated(&self, path: &str) -> Result<ShtProjectBundle, CoreError> {
        let raw = self.project_flows().load_raw_bundle(path)?;
        serde_json::from_str(&raw).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format_corrupt_project_file_error(
                path,
                &err.to_string(),
            )))
        })
    }

    fn validate_clean_output_dir(&self, raw_dir: &str) -> Result<String, CoreError> {
        let trimmed = raw_dir.trim();
        if trimmed.is_empty() {
            return Err(CoreError::Project(ProjectError::InvalidSpec(
                "Output directory must not be empty".to_string(),
            )));
        }
        if trimmed.contains('\0') {
            return Err(CoreError::Project(ProjectError::InvalidSpec(
                "Output directory must not contain NUL characters".to_string(),
            )));
        }
        let abs = self.asset_files.absolute_path(trimmed)?;
        let path = Path::new(&abs);
        if path.is_file() {
            return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                "Output path '{}' already exists as a file",
                abs
            ))));
        }
        if path.is_dir() {
            let mut entries = std::fs::read_dir(path).map_err(|err| {
                CoreError::Project(ProjectError::Storage(format!(
                    "Failed to inspect output directory '{abs}': {err}"
                )))
            })?;
            if entries.next().is_some() {
                return Err(CoreError::Project(ProjectError::InvalidSpec(format!(
                    "Output directory '{abs}' is not empty; choose a new or empty directory"
                ))));
            }
        }
        Ok(abs)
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
        Ok(collect_asset_references_from_parts(
            &document,
            Some(&timeline),
        ))
    }

    fn build_portable_settings_manifest(
        &self,
        project_id: &str,
    ) -> Result<Option<PortableSettingsManifest>, CoreError> {
        let document = self.project_flows().get_project(project_id)?.document;
        let timeline = self.timeline_flows().get_timeline(project_id)?;
        Ok(build_settings_manifest_from_parts(
            &document,
            Some(&timeline),
        ))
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

fn collect_asset_references_from_parts(
    document: &ProjectDocument,
    timeline: Option<&TimelineSequence>,
) -> Vec<AssetReference> {
    let timeline_entries = timeline
        .map(TimelineSequence::media_sources)
        .unwrap_or_default()
        .into_iter()
        .map(|source| {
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
    group_asset_references(
        document
            .asset_reference_entries()
            .into_iter()
            .chain(timeline_entries),
    )
}

fn collect_non_redistributable_paths(document: &ProjectDocument) -> Vec<String> {
    document
        .media_pool
        .iter()
        .filter(|asset| asset.redistributable == Some(false))
        .map(|asset| asset.path.clone())
        .collect()
}

fn mark_excluded_media_assets(document: &mut ProjectDocument, excluded_paths: &BTreeSet<String>) {
    if excluded_paths.is_empty() {
        return;
    }
    for asset in &mut document.media_pool {
        if excluded_paths.contains(&asset.path) {
            asset.redistributable = Some(false);
        }
    }
}

fn resolve_explicit_excluded_paths(
    files: &dyn AssetFileStorePort,
    raw_paths: &[String],
) -> Result<Vec<String>, CoreError> {
    let mut resolved = Vec::with_capacity(raw_paths.len());
    for raw in raw_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        resolved.push(files.absolute_path(trimmed)?);
    }
    Ok(resolved)
}

fn build_settings_manifest_from_parts(
    document: &ProjectDocument,
    timeline: Option<&TimelineSequence>,
) -> Option<PortableSettingsManifest> {
    let entries = timeline
        .map(TimelineSequence::collect_scene_setting_refs)
        .unwrap_or_default();
    let ctx = document.production_context.as_ref();
    if ctx.is_none() && entries.is_empty() {
        return None;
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

    Some(PortableSettingsManifest {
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
    })
}

fn convert_paths_under_root_to_relative(bundle: &mut ShtProjectBundle, root_dir: &str) {
    let paths = asset_paths(&bundle.document, bundle.timeline.as_ref());
    let mut remap = AssetRemap::new();
    for path in paths {
        let rel = portable_reference(&path, root_dir);
        if rel != path {
            remap.insert(path, rel);
        }
    }
    remap_bundle(bundle, &remap);
}

fn resolve_bundle_assets_strict(bundle: &mut ShtProjectBundle, project_file: &str) {
    let base_dir = Path::new(project_file)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let recorded = asset_paths(&bundle.document, bundle.timeline.as_ref());
    let mut remap = AssetRemap::new();
    for path in recorded {
        if is_relative_reference(&path) {
            remap.insert(path.clone(), resolve_reference(&path, &base_dir));
        }
    }
    remap_bundle(bundle, &remap);
}

fn choose_unique_project_filename(file_name: &str, used_lower: &mut BTreeSet<String>) -> String {
    for candidate in candidate_project_file_names(file_name) {
        let key = candidate.to_ascii_lowercase();
        if used_lower.insert(key) {
            return candidate;
        }
    }
    unreachable!("candidate_project_file_names never ends")
}

fn write_bundle_json_file(path: &Path, bundle: &ShtProjectBundle) -> Result<(), CoreError> {
    let json = serde_json::to_vec_pretty(bundle).map_err(|err| {
        CoreError::Project(ProjectError::Storage(format!(
            "Failed to serialize bundled project '{}': {err}",
            path.display()
        )))
    })?;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!(
                "Failed to create bundled project '{}': {err}",
                path.display()
            )))
        })?;
    file.write_all(&json).map_err(|err| {
        CoreError::Project(ProjectError::Storage(format!(
            "Failed to write bundled project '{}': {err}",
            path.display()
        )))
    })?;
    file.flush().map_err(|err| {
        CoreError::Project(ProjectError::Storage(format!(
            "Failed to flush bundled project '{}': {err}",
            path.display()
        )))
    })?;
    Ok(())
}

static BUNDLE_STAGING_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_BUNDLE_STAGING_ATTEMPTS: usize = 32;

struct StagingDirGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

fn create_unique_staging_dir(target: &Path, tag: &str) -> Result<StagingDirGuard, CoreError> {
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| {
            CoreError::Project(ProjectError::InvalidSpec(format!(
                "Cannot determine parent directory for '{}'",
                target.display()
            )))
        })?;
    std::fs::create_dir_all(parent).map_err(|err| {
        CoreError::Project(ProjectError::Storage(format!(
            "Failed to create parent directory '{}': {err}",
            parent.display()
        )))
    })?;
    let dir_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("bundle");
    let pid = std::process::id();
    for _ in 0..MAX_BUNDLE_STAGING_ATTEMPTS {
        let seq = BUNDLE_STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
        let staging_path = parent.join(format!(".{dir_name}.{tag}-{pid}-{seq}"));
        match std::fs::create_dir(&staging_path) {
            Ok(()) => {
                return Ok(StagingDirGuard {
                    path: staging_path,
                    published: false,
                });
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(CoreError::Project(ProjectError::Storage(format!(
                    "Failed to create staging directory '{}': {err}",
                    staging_path.display()
                ))));
            }
        }
    }
    Err(CoreError::Project(ProjectError::Storage(
        "Failed to allocate a unique staging directory".to_string(),
    )))
}

fn promote_staging_dir(
    mut staging: StagingDirGuard,
    output_path: &Path,
    output_existed_empty: bool,
) -> Result<(), CoreError> {
    if output_existed_empty {
        std::fs::remove_dir(output_path).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!(
                "Output directory '{}' is no longer empty or cannot be replaced: {err}",
                output_path.display()
            )))
        })?;
    }
    if let Err(err) = std::fs::rename(&staging.path, output_path) {
        if output_existed_empty {
            let _ = std::fs::create_dir(output_path);
        }
        return Err(CoreError::Project(ProjectError::Storage(format!(
            "Failed to promote staged directory to '{}': {err}",
            output_path.display()
        ))));
    }
    staging.published = true;
    Ok(())
}

fn rebase_path_prefix(path: &str, from_root: &str, to_root: &str) -> String {
    let norm_path = normalize_lexically(Path::new(path));
    let norm_from = normalize_lexically(Path::new(from_root));
    match norm_path.strip_prefix(&norm_from) {
        Ok(rel) => Path::new(to_root).join(rel).to_string_lossy().into_owned(),
        Err(_) => path.to_string(),
    }
}

fn rebase_asset_moves(moves: Vec<AssetMove>, from_root: &str, to_root: &str) -> Vec<AssetMove> {
    moves
        .into_iter()
        .map(|mv| AssetMove {
            from: mv.from,
            to: rebase_path_prefix(&mv.to, from_root, to_root),
        })
        .collect()
}
