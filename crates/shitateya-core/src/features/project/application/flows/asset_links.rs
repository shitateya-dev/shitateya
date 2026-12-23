//! 素材ごと持ち運べるプロジェクトの業務手順: 保存時の記録、読み込み時の復元、
//! 素材のまとめ、見つからない素材の一覧、つなぎ直し。
//! どの素材をどこで使っているかは呼び出し側（Composition Root）が集めて渡す。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::features::project::application::ports::AssetFileStorePort;
use crate::features::project::domain::asset_links::{
    assets_folder_name, candidate_file_names, candidate_model_subdir_names, compute_dedup_savings,
    extract_gltf_companion_uris, extract_mtl_texture_uris, extract_obj_mtllib_uris,
    is_relative_reference, match_relink_candidate, portable_reference, resolve_reference,
    safe_relative_companion_subpath, AmbiguousRelink, AssetCollectionReport, AssetMove,
    AssetReference, AssetRelinkReport, AssetRelinkRequest, AssetRemap, BundleMissingAsset,
    ExcludedAssetEntry, RelinkMatch, RelinkNeedsConfirmation, PORTABLE_SETTINGS_MANIFEST_FILENAME,
};
use crate::features::project::domain::ProjectError;

/// つなぎ直しで同じ名前を探すときに読むファイル数の上限。
const RELINK_SEARCH_FILE_LIMIT: usize = 50_000;

pub struct AssetLinkFlows<'a> {
    files: &'a dyn AssetFileStorePort,
}

struct ProjectFolder {
    dir: String,
    stem: String,
}

struct ModelCompanion {
    source: String,
    rel_subpath: String,
    record_missing: bool,
}

/// 複数案バンドルへ渡す 1 作品分の解決済み素材参照と再配布不可マーク。
pub struct BundleProjectAssetInput {
    pub source_path: String,
    pub references: Vec<AssetReference>,
    pub marked_non_redistributable: Vec<String>,
}

/// 複数案共有素材バンドルの複写・重複排除・除外・集計結果。
pub struct SharedBundleCollectionOutcome {
    pub project_remaps: Vec<AssetRemap>,
    pub project_asset_counts: Vec<u32>,
    pub project_missing_counts: Vec<u32>,
    pub project_excluded_counts: Vec<u32>,
    pub unique_shared_assets: u32,
    pub total_asset_references: u32,
    pub deduplicated_reference_count: u32,
    pub naive_individual_bytes: u64,
    pub deduplicated_shared_bytes: u64,
    pub dedup_saved_bytes: u64,
    pub dedup_saved_percent: f64,
    pub excluded_non_redistributable: Vec<ExcludedAssetEntry>,
    pub missing: Vec<BundleMissingAsset>,
    pub copied_assets: Vec<AssetMove>,
    pub reused_assets: Vec<AssetMove>,
}

/// 単体取り出しの複写・除外・集計結果。
pub struct SingleExtractOutcome {
    pub remap: AssetRemap,
    pub copied_assets: Vec<AssetMove>,
    pub reused_assets: Vec<AssetMove>,
    pub extracted_bytes: u64,
    pub excluded_non_redistributable: Vec<ExcludedAssetEntry>,
    pub missing: Vec<AssetReference>,
}

#[derive(Default)]
struct RestrictedAssetIndex {
    explicit_paths: BTreeSet<String>,
    flagged_paths: BTreeSet<String>,
    model_cascade_paths: BTreeSet<String>,
    /// バイト内容比較用の実在制限ファイル `(canonical_path, size_bytes, origin_reason)`。
    content_fingerprints: Vec<(String, u64, String)>,
}

impl RestrictedAssetIndex {
    fn match_reason(
        &self,
        files: &dyn AssetFileStorePort,
        canonical_path: &str,
    ) -> Result<Option<String>, ProjectError> {
        if self.explicit_paths.contains(canonical_path) {
            return Ok(Some(
                "再配布不可として明示除外指定されたため同梱しませんでした".to_string(),
            ));
        }
        if self.flagged_paths.contains(canonical_path) {
            return Ok(Some(
                "素材の再配布不可設定（redistributable: false）のため同梱しませんでした"
                    .to_string(),
            ));
        }
        if self.model_cascade_paths.contains(canonical_path) {
            return Ok(Some(
                "再配布不可の 3D モデル本体に付随する素材のため同梱しませんでした".to_string(),
            ));
        }
        if let Some(size) = files.file_size(canonical_path) {
            for (restricted_path, restricted_size, reason) in &self.content_fingerprints {
                if *restricted_size == size
                    && files.same_content(canonical_path, restricted_path)?
                {
                    return Ok(Some(format!(
                        "{reason}（同一内容の別コピー: {restricted_path}）"
                    )));
                }
            }
        }
        Ok(None)
    }

    fn insert_content_source(
        &mut self,
        files: &dyn AssetFileStorePort,
        path: &str,
        reason: String,
    ) {
        if let Some(size) = files.file_size(path) {
            if !self
                .content_fingerprints
                .iter()
                .any(|(existing, _, _)| existing == path)
            {
                self.content_fingerprints
                    .push((path.to_string(), size, reason));
            }
        }
    }
}

struct SharedAssetCollector {
    taken_targets: BTreeSet<String>,
    /// 大文字小文字非区別 FS（macOS/Windows）での二重計上と衝突を防ぐための索引（小文字キー → 採用済みパス）。
    taken_targets_lower: BTreeMap<String, String>,
    /// 通常ファイルの内容一致重複排除用（サイズ → 既に `shared_assets/` へ置いたファイル群）。
    flat_targets_by_size: BTreeMap<u64, Vec<String>>,
    copied_assets: Vec<AssetMove>,
    reused_assets: Vec<AssetMove>,
}

impl SharedAssetCollector {
    fn new() -> Self {
        Self {
            taken_targets: BTreeSet::new(),
            taken_targets_lower: BTreeMap::new(),
            flat_targets_by_size: BTreeMap::new(),
            copied_assets: Vec::new(),
            reused_assets: Vec::new(),
        }
    }

    fn canonical_existing_target(&self, candidate: &str) -> Option<&str> {
        self.taken_targets_lower
            .get(&candidate.to_ascii_lowercase())
            .map(String::as_str)
    }

    fn record_placed(&mut self, files: &dyn AssetFileStorePort, target: &str) -> String {
        let lower_key = target.to_ascii_lowercase();
        if let Some(existing) = self.taken_targets_lower.get(&lower_key) {
            return existing.clone();
        }
        let adopted = target.to_string();
        self.taken_targets.insert(adopted.clone());
        self.taken_targets_lower.insert(lower_key, adopted.clone());
        if let Some(size) = files.file_size(&adopted) {
            let bucket = self.flat_targets_by_size.entry(size).or_default();
            if !bucket.iter().any(|existing| existing == &adopted) {
                bucket.push(adopted.clone());
            }
        }
        adopted
    }

    fn find_content_match(
        &self,
        files: &dyn AssetFileStorePort,
        source: &str,
    ) -> Result<Option<String>, ProjectError> {
        let Some(size) = files.file_size(source) else {
            return Ok(None);
        };
        let Some(candidates) = self.flat_targets_by_size.get(&size) else {
            return Ok(None);
        };
        for target in candidates {
            if files.is_file(target) && files.same_content(source, target)? {
                return Ok(Some(target.clone()));
            }
        }
        Ok(None)
    }

    fn actual_bytes(&self, files: &dyn AssetFileStorePort) -> u64 {
        self.taken_targets
            .iter()
            .filter_map(|target| files.file_size(target))
            .sum()
    }
}

#[derive(Default)]
struct ExcludedRecorder {
    by_path: BTreeMap<String, ExcludedAssetEntry>,
}

impl ExcludedRecorder {
    fn record(&mut self, path: &str, reason: String, project_path: &str) {
        let entry = self
            .by_path
            .entry(path.to_string())
            .or_insert_with(|| ExcludedAssetEntry {
                path: path.to_string(),
                reason,
                used_by_projects: Vec::new(),
            });
        if !entry
            .used_by_projects
            .iter()
            .any(|existing| existing == project_path)
        {
            entry.used_by_projects.push(project_path.to_string());
        }
    }

    fn into_vec(self) -> Vec<ExcludedAssetEntry> {
        self.by_path.into_values().collect()
    }
}

impl<'a> AssetLinkFlows<'a> {
    pub fn new(files: &'a dyn AssetFileStorePort) -> Self {
        Self { files }
    }

    /// 保存用の付け替え表: プロジェクトのフォルダの中の素材は相対的な場所、外は完全な場所。
    pub fn portable_remap(
        &self,
        project_file: &str,
        asset_paths: &[String],
    ) -> Result<AssetRemap, ProjectError> {
        let folder = self.project_folder(project_file)?;
        let mut remap = AssetRemap::new();
        for path in asset_paths {
            let absolute = self.files.absolute_path(path)?;
            let recorded = portable_reference(&absolute, &folder.dir);
            if recorded != absolute {
                if recorded != *path {
                    remap.insert(path.clone(), recorded);
                }
            } else if is_relative_reference(path) {
                remap.insert(path.clone(), absolute);
            }
        }
        Ok(remap)
    }

    /// 読み込み用の付け替え表: 相対的な記録を、開いた場所を基準に完全な場所へ戻す。
    /// プロジェクトのフォルダ基準で見つからず、以前の版の作業場所基準で見つかるものはそちらを使う。
    pub fn resolved_remap(
        &self,
        project_file: &str,
        recorded_paths: &[String],
    ) -> Result<AssetRemap, ProjectError> {
        let folder = self.project_folder(project_file)?;
        let mut remap = AssetRemap::new();
        for recorded in recorded_paths {
            if !is_relative_reference(recorded) {
                continue;
            }
            let in_project = resolve_reference(recorded, &folder.dir);
            let chosen = if self.files.is_file(&in_project) {
                in_project
            } else {
                let legacy = self.files.absolute_path(recorded)?;
                if self.files.is_file(&legacy) {
                    legacy
                } else {
                    in_project
                }
            };
            remap.insert(recorded.clone(), chosen);
        }
        Ok(remap)
    }

    pub fn missing_assets(&self, references: Vec<AssetReference>) -> Vec<AssetReference> {
        let mut missing = Vec::new();
        for reference in references {
            if !self.files.is_file(&reference.path) {
                missing.push(reference);
                continue;
            }
            let lower = reference.path.to_ascii_lowercase();
            if lower.ends_with(".gltf") {
                if let Ok(bytes) = self.files.read_bytes(&reference.path) {
                    let parent = parent_dir_string(&reference.path);
                    for rel_uri in extract_gltf_companion_uris(&bytes) {
                        let comp_path = resolve_reference(&rel_uri, &parent);
                        if !self.files.is_file(&comp_path)
                            && !missing.iter().any(|m: &AssetReference| m.path == comp_path)
                        {
                            missing.push(AssetReference {
                                path: comp_path,
                                used_by: reference.used_by.clone(),
                            });
                        }
                    }
                }
            } else if lower.ends_with(".obj") {
                if let Ok(bytes) = self.files.read_bytes(&reference.path) {
                    let parent = parent_dir_string(&reference.path);
                    for mtl_rel in extract_obj_mtllib_uris(&bytes) {
                        let mtl_path = resolve_reference(&mtl_rel, &parent);
                        if !self.files.is_file(&mtl_path) {
                            if !missing.iter().any(|m: &AssetReference| m.path == mtl_path) {
                                missing.push(AssetReference {
                                    path: mtl_path,
                                    used_by: reference.used_by.clone(),
                                });
                            }
                            continue;
                        }
                        if let Ok(mtl_bytes) = self.files.read_bytes(&mtl_path) {
                            let mtl_parent = parent_dir_string(&mtl_path);
                            for tex_rel in extract_mtl_texture_uris(&mtl_bytes) {
                                let tex_from_mtl = resolve_reference(&tex_rel, &mtl_parent);
                                let tex_from_obj = resolve_reference(&tex_rel, &parent);
                                if !self.files.is_file(&tex_from_mtl)
                                    && !self.files.is_file(&tex_from_obj)
                                    && !missing
                                        .iter()
                                        .any(|m: &AssetReference| m.path == tex_from_mtl)
                                {
                                    missing.push(AssetReference {
                                        path: tex_from_mtl,
                                        used_by: reference.used_by.clone(),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        missing
    }

    /// プロジェクトが使う素材を `<プロジェクト名>_assets/` へ複写し、付け替え表を返す
    /// （既に `<プロジェクト名>_assets/` 内にある素材はそのまま残し、同フォルダ外の
    /// `assets/generated_overlays/` 等も含めて可搬パッケージへ確実にまとめる）。
    /// 複写に 1 つでも失敗したら付け替え表を返さない（参照先は書き換えない）。
    pub fn collect_assets(
        &self,
        project_file: &str,
        references: Vec<AssetReference>,
    ) -> Result<(AssetRemap, AssetCollectionReport), ProjectError> {
        let folder = self.project_folder(project_file)?;
        let assets_dir = Path::new(&folder.dir).join(assets_folder_name(&folder.stem));
        let assets_dir = assets_dir.to_string_lossy().into_owned();

        let mut report = AssetCollectionReport {
            assets_dir: assets_dir.clone(),
            copied: Vec::new(),
            reused: Vec::new(),
            already_inside_count: 0,
            missing: Vec::new(),
            settings_manifest_path: None,
            settings_manifest: None,
        };
        let mut remap = AssetRemap::new();
        let mut taken_targets = BTreeSet::new();
        for reference in references {
            let source = self.files.absolute_path(&reference.path)?;
            if is_portable_settings_manifest_path(&source, &assets_dir) {
                continue;
            }
            if portable_reference(&source, &assets_dir) != source {
                report.already_inside_count += 1;
                continue;
            }
            if !self.files.is_file(&source) {
                report.missing.push(reference);
                continue;
            }
            if is_multi_file_model3d_path(&source) {
                let target = self.collect_model3d_bundle(
                    &source,
                    &assets_dir,
                    &reference,
                    &mut taken_targets,
                    &mut report,
                )?;
                remap.insert(reference.path, target);
                continue;
            }
            let (target, reuse) =
                self.choose_collection_target(&source, &assets_dir, &taken_targets)?;
            taken_targets.insert(target.clone());
            let moved = AssetMove {
                from: reference.path.clone(),
                to: target.clone(),
            };
            if reuse {
                report.reused.push(moved);
            } else {
                self.files.copy_file(&source, &target)?;
                report.copied.push(moved);
            }
            remap.insert(reference.path, target);
        }
        Ok((remap, report))
    }

    /// 複数案が参照する素材を 2 パスで事前走査（再配布不可原本と同一バイト別コピーを完全除外）したうえで、
    /// `shared_assets_dir` へサイズ＋バイト列一致で重複排除しながら集約する。
    pub fn bundle_projects_shared(
        &self,
        shared_assets_dir: &str,
        projects: &[BundleProjectAssetInput],
        explicit_excluded_paths: &[String],
    ) -> Result<SharedBundleCollectionOutcome, ProjectError> {
        let restricted = self.build_restricted_index(projects, explicit_excluded_paths)?;
        let mut collector = SharedAssetCollector::new();
        let mut excluded_recorder = ExcludedRecorder::default();
        let mut missing_all: Vec<BundleMissingAsset> = Vec::new();
        let mut project_remaps = Vec::with_capacity(projects.len());
        let mut project_asset_counts = Vec::with_capacity(projects.len());
        let mut project_missing_counts = Vec::with_capacity(projects.len());
        let mut project_excluded_counts = Vec::with_capacity(projects.len());
        let mut total_asset_references: u32 = 0;
        let mut naive_individual_bytes: u64 = 0;

        for project in projects {
            let mut remap = AssetRemap::new();
            let mut project_unique_eligible: BTreeSet<String> = BTreeSet::new();
            let mut project_unique_excluded: BTreeSet<String> = BTreeSet::new();
            let mut project_unique_missing: BTreeSet<String> = BTreeSet::new();

            for reference in &project.references {
                let source = self.files.absolute_path(&reference.path)?;
                if let Some(reason) = restricted.match_reason(self.files, &source)? {
                    excluded_recorder.record(&source, reason, &project.source_path);
                    project_unique_excluded.insert(source.clone());
                    remap.insert(reference.path.clone(), source);
                    continue;
                }
                if !self.files.is_file(&source) {
                    project_unique_missing.insert(source.clone());
                    if !missing_all
                        .iter()
                        .any(|item| item.project_path == project.source_path && item.path == source)
                    {
                        missing_all.push(BundleMissingAsset {
                            project_path: project.source_path.clone(),
                            path: source.clone(),
                            used_by: reference.used_by.clone(),
                        });
                    }
                    remap.insert(reference.path.clone(), source);
                    continue;
                }
                if is_multi_file_model3d_path(&source) {
                    let companions = self.discover_model3d_companions(&source)?;
                    let mut blocked_companions: Vec<(String, String)> = Vec::new();
                    for companion in &companions {
                        let comp_abs = self.files.absolute_path(&companion.source)?;
                        if let Some(reason) = restricted.match_reason(self.files, &comp_abs)? {
                            blocked_companions.push((comp_abs, reason));
                        }
                    }
                    if !blocked_companions.is_empty() {
                        let blocked_list: Vec<&str> =
                            blocked_companions.iter().map(|(p, _)| p.as_str()).collect();
                        for (comp_abs, comp_reason) in &blocked_companions {
                            excluded_recorder.record(
                                comp_abs,
                                comp_reason.clone(),
                                &project.source_path,
                            );
                        }
                        excluded_recorder.record(
                            &source,
                            format!(
                                "再配布不可の付随素材を含む 3D モデルのため同梱しませんでした ({})",
                                blocked_list.join(", ")
                            ),
                            &project.source_path,
                        );
                        project_unique_excluded.insert(source.clone());
                        remap.insert(reference.path.clone(), source);
                        continue;
                    }
                    project_unique_eligible.insert(source.clone());
                    for companion in &companions {
                        let comp_abs = self.files.absolute_path(&companion.source)?;
                        if self.files.is_file(&comp_abs) {
                            project_unique_eligible.insert(comp_abs);
                        } else if companion.record_missing {
                            project_unique_missing.insert(comp_abs.clone());
                            if !missing_all.iter().any(|item| {
                                item.project_path == project.source_path && item.path == comp_abs
                            }) {
                                missing_all.push(BundleMissingAsset {
                                    project_path: project.source_path.clone(),
                                    path: comp_abs,
                                    used_by: reference.used_by.clone(),
                                });
                            }
                        }
                    }
                    let target_model = self.place_shared_model3d_bundle(
                        &source,
                        &companions,
                        shared_assets_dir,
                        &mut collector,
                    )?;
                    remap.insert(reference.path.clone(), target_model);
                    continue;
                }

                project_unique_eligible.insert(source.clone());
                let target =
                    if let Some(existing) = collector.find_content_match(self.files, &source)? {
                        collector.reused_assets.push(AssetMove {
                            from: source.clone(),
                            to: existing.clone(),
                        });
                        existing
                    } else {
                        let (chosen, reuse) =
                            self.choose_shared_flat_target(&source, shared_assets_dir, &collector)?;
                        if reuse {
                            collector.reused_assets.push(AssetMove {
                                from: source.clone(),
                                to: chosen.clone(),
                            });
                            chosen
                        } else {
                            self.files.copy_file(&source, &chosen)?;
                            collector.copied_assets.push(AssetMove {
                                from: source.clone(),
                                to: chosen.clone(),
                            });
                            collector.record_placed(self.files, &chosen)
                        }
                    };
                remap.insert(reference.path.clone(), target);
            }

            let project_bytes: u64 = project_unique_eligible
                .iter()
                .filter_map(|path| self.files.file_size(path))
                .sum();
            let project_count = project_unique_eligible.len() as u32;
            total_asset_references = total_asset_references.saturating_add(project_count);
            naive_individual_bytes = naive_individual_bytes.saturating_add(project_bytes);

            project_asset_counts.push(project_count);
            project_missing_counts.push(project_unique_missing.len() as u32);
            project_excluded_counts.push(project_unique_excluded.len() as u32);
            project_remaps.push(remap);
        }

        let unique_shared_assets = collector.taken_targets.len() as u32;
        let deduplicated_shared_bytes = collector.actual_bytes(self.files);
        let deduplicated_reference_count =
            total_asset_references.saturating_sub(unique_shared_assets);
        let (dedup_saved_bytes, dedup_saved_percent) =
            compute_dedup_savings(naive_individual_bytes, deduplicated_shared_bytes);

        Ok(SharedBundleCollectionOutcome {
            project_remaps,
            project_asset_counts,
            project_missing_counts,
            project_excluded_counts,
            unique_shared_assets,
            total_asset_references,
            deduplicated_reference_count,
            naive_individual_bytes,
            deduplicated_shared_bytes,
            dedup_saved_bytes,
            dedup_saved_percent,
            excluded_non_redistributable: excluded_recorder.into_vec(),
            missing: missing_all,
            copied_assets: collector.copied_assets,
            reused_assets: collector.reused_assets,
        })
    }

    /// 共有素材一式内の 1 案について、必要な素材のみを `assets_dir` へ取り出す（再配布不可保護付き）。
    pub fn extract_single_project_assets(
        &self,
        assets_dir: &str,
        project: &BundleProjectAssetInput,
    ) -> Result<SingleExtractOutcome, ProjectError> {
        let single = std::slice::from_ref(project);
        let outcome = self.bundle_projects_shared(assets_dir, single, &[])?;
        let remap = outcome
            .project_remaps
            .into_iter()
            .next()
            .unwrap_or_default();
        let missing = outcome
            .missing
            .into_iter()
            .map(|item| AssetReference {
                path: item.path,
                used_by: item.used_by,
            })
            .collect();
        Ok(SingleExtractOutcome {
            remap,
            copied_assets: outcome.copied_assets,
            reused_assets: outcome.reused_assets,
            extracted_bytes: outcome.deduplicated_shared_bytes,
            excluded_non_redistributable: outcome.excluded_non_redistributable,
            missing,
        })
    }

    fn build_restricted_index(
        &self,
        projects: &[BundleProjectAssetInput],
        explicit_excluded_paths: &[String],
    ) -> Result<RestrictedAssetIndex, ProjectError> {
        let mut index = RestrictedAssetIndex::default();
        for raw in explicit_excluded_paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let abs = self.files.absolute_path(trimmed)?;
            index.explicit_paths.insert(abs.clone());
            index.insert_content_source(
                self.files,
                &abs,
                "再配布不可として明示除外指定されたため同梱しませんでした".to_string(),
            );
            if is_multi_file_model3d_path(&abs) && self.files.is_file(&abs) {
                for companion in self.discover_model3d_companions(&abs)? {
                    let comp_abs = self.files.absolute_path(&companion.source)?;
                    index.model_cascade_paths.insert(comp_abs.clone());
                    index.insert_content_source(
                        self.files,
                        &comp_abs,
                        "再配布不可の 3D モデル本体に付随する素材のため同梱しませんでした"
                            .to_string(),
                    );
                }
            }
        }
        for project in projects {
            for raw in &project.marked_non_redistributable {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let abs = self.files.absolute_path(trimmed)?;
                index.flagged_paths.insert(abs.clone());
                index.insert_content_source(
                    self.files,
                    &abs,
                    "素材の再配布不可設定（redistributable: false）のため同梱しませんでした"
                        .to_string(),
                );
                if is_multi_file_model3d_path(&abs) && self.files.is_file(&abs) {
                    for companion in self.discover_model3d_companions(&abs)? {
                        let comp_abs = self.files.absolute_path(&companion.source)?;
                        index.model_cascade_paths.insert(comp_abs.clone());
                        index.insert_content_source(
                            self.files,
                            &comp_abs,
                            "再配布不可の 3D モデル本体に付随する素材のため同梱しませんでした"
                                .to_string(),
                        );
                    }
                }
            }
        }
        Ok(index)
    }

    fn choose_shared_flat_target(
        &self,
        source: &str,
        shared_assets_dir: &str,
        collector: &SharedAssetCollector,
    ) -> Result<(String, bool), ProjectError> {
        let file_name = Path::new(source)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "asset".to_string());
        for name in candidate_file_names(&file_name) {
            let candidate = Path::new(shared_assets_dir)
                .join(&name)
                .to_string_lossy()
                .into_owned();
            if let Some(existing) = collector.canonical_existing_target(&candidate) {
                if self.files.is_file(existing) && self.files.same_content(source, existing)? {
                    return Ok((existing.to_string(), true));
                }
                continue;
            }
            if !self.files.is_file(&candidate) {
                return Ok((candidate, false));
            }
            if self.files.same_content(source, &candidate)? {
                return Ok((candidate, true));
            }
        }
        unreachable!("candidate_file_names never ends")
    }

    fn choose_shared_model3d_dir(
        &self,
        source_model: &str,
        file_name: &str,
        shared_assets_dir: &str,
        companions: &[ModelCompanion],
        collector: &SharedAssetCollector,
    ) -> Result<String, ProjectError> {
        let candidates = std::iter::once(shared_assets_dir.to_string()).chain(
            candidate_model_subdir_names(file_name).map(|subdir| {
                Path::new(shared_assets_dir)
                    .join(subdir)
                    .to_string_lossy()
                    .into_owned()
            }),
        );
        for candidate_dir in candidates {
            if self.files.is_file(&candidate_dir) {
                continue;
            }
            if self.shared_model3d_dir_is_reusable_or_free(
                source_model,
                file_name,
                &candidate_dir,
                companions,
                collector,
            )? {
                return Ok(candidate_dir);
            }
        }
        unreachable!("candidate_model_subdir_names never ends")
    }

    fn shared_model3d_dir_is_reusable_or_free(
        &self,
        source_model: &str,
        file_name: &str,
        candidate_dir: &str,
        companions: &[ModelCompanion],
        collector: &SharedAssetCollector,
    ) -> Result<bool, ProjectError> {
        let model_dst = Path::new(candidate_dir)
            .join(file_name)
            .to_string_lossy()
            .into_owned();
        if let Some(existing_model) = collector.canonical_existing_target(&model_dst) {
            if !self.files.is_file(existing_model)
                || !self.files.same_content(source_model, existing_model)?
            {
                return Ok(false);
            }
        } else if self.files.is_file(&model_dst)
            && !self.files.same_content(source_model, &model_dst)?
        {
            return Ok(false);
        }
        for companion in companions {
            if !self.files.is_file(&companion.source) {
                continue;
            }
            let comp_dst = resolve_reference(&companion.rel_subpath, candidate_dir);
            if let Some(existing_comp) = collector.canonical_existing_target(&comp_dst) {
                if !self.files.is_file(existing_comp)
                    || !self.files.same_content(&companion.source, existing_comp)?
                {
                    return Ok(false);
                }
            } else if self.files.is_file(&comp_dst)
                && !self.files.same_content(&companion.source, &comp_dst)?
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn place_shared_model3d_bundle(
        &self,
        source_model: &str,
        companions: &[ModelCompanion],
        shared_assets_dir: &str,
        collector: &mut SharedAssetCollector,
    ) -> Result<String, ProjectError> {
        let file_name = Path::new(source_model)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "model".to_string());
        let target_dir = self.choose_shared_model3d_dir(
            source_model,
            &file_name,
            shared_assets_dir,
            companions,
            collector,
        )?;
        let model_candidate = Path::new(&target_dir)
            .join(&file_name)
            .to_string_lossy()
            .into_owned();
        let target_model =
            if let Some(existing) = collector.canonical_existing_target(&model_candidate) {
                let adopted = existing.to_string();
                collector.reused_assets.push(AssetMove {
                    from: source_model.to_string(),
                    to: adopted.clone(),
                });
                adopted
            } else if self.files.is_file(&model_candidate)
                && self.files.same_content(source_model, &model_candidate)?
            {
                let adopted = collector.record_placed(self.files, &model_candidate);
                collector.reused_assets.push(AssetMove {
                    from: source_model.to_string(),
                    to: adopted.clone(),
                });
                adopted
            } else {
                self.files.copy_file(source_model, &model_candidate)?;
                let adopted = collector.record_placed(self.files, &model_candidate);
                collector.copied_assets.push(AssetMove {
                    from: source_model.to_string(),
                    to: adopted.clone(),
                });
                adopted
            };

        for companion in companions {
            if !self.files.is_file(&companion.source) {
                continue;
            }
            let comp_candidate = resolve_reference(&companion.rel_subpath, &target_dir);
            if let Some(existing) = collector.canonical_existing_target(&comp_candidate) {
                collector.reused_assets.push(AssetMove {
                    from: companion.source.clone(),
                    to: existing.to_string(),
                });
            } else if self.files.is_file(&comp_candidate)
                && self
                    .files
                    .same_content(&companion.source, &comp_candidate)?
            {
                let adopted = collector.record_placed(self.files, &comp_candidate);
                collector.reused_assets.push(AssetMove {
                    from: companion.source.clone(),
                    to: adopted,
                });
            } else {
                self.files.copy_file(&companion.source, &comp_candidate)?;
                let adopted = collector.record_placed(self.files, &comp_candidate);
                collector.copied_assets.push(AssetMove {
                    from: companion.source.clone(),
                    to: adopted,
                });
            }
        }
        Ok(target_model)
    }

    /// 見つからない素材を、明示した付け替えと、指定フォルダ内の同じ名前のファイルでつなぎ直す。
    /// 指示に誤りがあれば何も付け替えない。
    pub fn plan_relink(
        &self,
        references: Vec<AssetReference>,
        request: &AssetRelinkRequest,
        recorded_sizes: &BTreeMap<String, u64>,
    ) -> Result<(AssetRemap, AssetRelinkReport), ProjectError> {
        let search_dir = request
            .search_dir
            .as_deref()
            .map(str::trim)
            .filter(|dir| !dir.is_empty());
        if search_dir.is_none() && request.replacements.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Specify search_dir or replacements to relink missing assets".to_string(),
            ));
        }

        let mut remap = self.explicit_relinks(&references, &request.replacements)?;
        let mut report = AssetRelinkReport {
            relinked: remap
                .iter()
                .map(|(from, to)| AssetMove {
                    from: from.clone(),
                    to: to.clone(),
                })
                .collect(),
            ambiguous: Vec::new(),
            needs_confirmation: Vec::new(),
            still_missing: Vec::new(),
        };

        let missing: Vec<AssetReference> = self
            .missing_assets(references)
            .into_iter()
            .filter(|reference| !remap.contains_key(&reference.path))
            .collect();
        let Some(dir) = search_dir else {
            report.still_missing = missing;
            return Ok((remap, report));
        };

        let candidates = self
            .files
            .list_files(&self.files.absolute_path(dir)?, RELINK_SEARCH_FILE_LIMIT)?;
        for reference in missing {
            let expected = recorded_sizes.get(&reference.path).copied();
            match match_relink_candidate(&reference.path, &candidates, expected) {
                RelinkMatch::Unique(found) => {
                    report.relinked.push(AssetMove {
                        from: reference.path.clone(),
                        to: found.clone(),
                    });
                    remap.insert(reference.path, found);
                }
                RelinkMatch::Ambiguous(found) => {
                    report.ambiguous.push(AmbiguousRelink {
                        path: reference.path.clone(),
                        candidates: found,
                    });
                    report.still_missing.push(reference);
                }
                RelinkMatch::SizeMismatch {
                    candidate,
                    expected,
                    actual,
                } => {
                    report.needs_confirmation.push(RelinkNeedsConfirmation {
                        path: reference.path.clone(),
                        candidate,
                        expected_size_bytes: expected,
                        candidate_size_bytes: actual,
                    });
                    report.still_missing.push(reference);
                }
                RelinkMatch::NotFound => report.still_missing.push(reference),
            }
        }
        Ok((remap, report))
    }

    fn explicit_relinks(
        &self,
        references: &[AssetReference],
        replacements: &[AssetMove],
    ) -> Result<AssetRemap, ProjectError> {
        let mut remap = AssetRemap::new();
        for replacement in replacements {
            if replacement.from.trim().is_empty() || replacement.to.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Replacement 'from' and 'to' paths must not be empty".to_string(),
                ));
            }
            if is_relative_reference(&replacement.to)
                && safe_relative_companion_subpath(&replacement.to).is_none()
            {
                return Err(ProjectError::InvalidSpec(format!(
                    "Replacement path escapes base directory: {}",
                    replacement.to
                )));
            }
            if !references.iter().any(|r| r.path == replacement.from) {
                return Err(ProjectError::InvalidSpec(format!(
                    "'{}' is not used by this project",
                    replacement.from
                )));
            }
            let target = self.files.absolute_path(&replacement.to)?;
            if !self.files.is_file(&target) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Replacement file does not exist: {}",
                    replacement.to
                )));
            }
            remap.insert(replacement.from.clone(), target);
        }
        Ok(remap)
    }

    /// まとめ先の名前を決める。同じ中身のファイルが既にあれば使い直し、違う中身なら別名にする。
    fn choose_collection_target(
        &self,
        source: &str,
        assets_dir: &str,
        taken_targets: &BTreeSet<String>,
    ) -> Result<(String, bool), ProjectError> {
        let file_name = Path::new(source)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "asset".to_string());
        for name in candidate_file_names(&file_name) {
            let target = Path::new(assets_dir)
                .join(&name)
                .to_string_lossy()
                .into_owned();
            if taken_targets.contains(&target) {
                if self.files.is_file(&target) && self.files.same_content(source, &target)? {
                    return Ok((target, true));
                }
                continue;
            }
            if !self.files.is_file(&target) {
                return Ok((target, false));
            }
            if self.files.same_content(source, &target)? {
                return Ok((target, true));
            }
        }
        unreachable!("candidate_file_names never ends")
    }

    fn project_folder(&self, project_file: &str) -> Result<ProjectFolder, ProjectError> {
        if project_file.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Save the project to a file before collecting or relinking assets".to_string(),
            ));
        }
        let absolute = self.files.absolute_path(project_file)?;
        let path = Path::new(&absolute);
        let dir = path
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned())
            .unwrap_or_default();
        let stem = path
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok(ProjectFolder { dir, stem })
    }

    /// `.gltf`（`.bin`・外部テクスチャ）および `.obj`（`.mtl`・テクスチャ）を付随ファイル一式ごと
    /// 衝突のないフォルダへ複写する。本体または付随ファイルのいずれかが他モデルや既存ファイルと衝突する場合は
    /// `<assets_dir>/<モデル名>/` 等の専用サブフォルダへ隔離し、相対参照を壊さず全モデルを共存させる。
    fn collect_model3d_bundle(
        &self,
        source_model: &str,
        assets_dir: &str,
        reference: &AssetReference,
        taken_targets: &mut BTreeSet<String>,
        report: &mut AssetCollectionReport,
    ) -> Result<String, ProjectError> {
        let companions = self.discover_model3d_companions(source_model)?;
        let file_name = Path::new(source_model)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "model".to_string());
        let target_dir = self.choose_model3d_collection_dir(
            source_model,
            &file_name,
            assets_dir,
            &companions,
            taken_targets,
        )?;
        let target_model = Path::new(&target_dir)
            .join(&file_name)
            .to_string_lossy()
            .into_owned();
        taken_targets.insert(target_model.clone());
        let moved = AssetMove {
            from: reference.path.clone(),
            to: target_model.clone(),
        };
        if self.files.is_file(&target_model)
            && self.files.same_content(source_model, &target_model)?
        {
            report.reused.push(moved);
        } else {
            self.files.copy_file(source_model, &target_model)?;
            report.copied.push(moved);
        }

        for companion in &companions {
            let comp_dst = resolve_reference(&companion.rel_subpath, &target_dir);
            self.copy_companion_file(
                &companion.source,
                &comp_dst,
                reference,
                taken_targets,
                report,
                companion.record_missing,
            )?;
        }
        Ok(target_model)
    }

    fn discover_model3d_companions(
        &self,
        source_model: &str,
    ) -> Result<Vec<ModelCompanion>, ProjectError> {
        let lower = source_model.to_ascii_lowercase();
        let source_parent = parent_dir_string(source_model);
        let mut out: Vec<ModelCompanion> = Vec::new();
        let mut seen_rel: BTreeSet<String> = BTreeSet::new();

        if lower.ends_with(".gltf") {
            let bytes = self.files.read_bytes(source_model)?;
            for rel_uri in extract_gltf_companion_uris(&bytes) {
                if !seen_rel.insert(rel_uri.clone()) {
                    continue;
                }
                let comp_src = resolve_reference(&rel_uri, &source_parent);
                out.push(ModelCompanion {
                    source: comp_src,
                    rel_subpath: rel_uri,
                    record_missing: true,
                });
            }
        } else if lower.ends_with(".obj") {
            let bytes = self.files.read_bytes(source_model)?;
            for mtl_rel in extract_obj_mtllib_uris(&bytes) {
                let mtl_src = resolve_reference(&mtl_rel, &source_parent);
                if !self.files.is_file(&mtl_src) {
                    continue;
                }
                if seen_rel.insert(mtl_rel.clone()) {
                    out.push(ModelCompanion {
                        source: mtl_src.clone(),
                        rel_subpath: mtl_rel.clone(),
                        record_missing: false,
                    });
                }
                if let Ok(mtl_bytes) = self.files.read_bytes(&mtl_src) {
                    let mtl_src_parent = parent_dir_string(&mtl_src);
                    for tex_rel in extract_mtl_texture_uris(&mtl_bytes) {
                        let tex_src_from_mtl = resolve_reference(&tex_rel, &mtl_src_parent);
                        let (tex_src, rel_from_model) = if self.files.is_file(&tex_src_from_mtl) {
                            let portable = portable_reference(&tex_src_from_mtl, &source_parent);
                            let Some(safe_rel) = safe_relative_companion_subpath(&portable) else {
                                continue;
                            };
                            (tex_src_from_mtl, safe_rel)
                        } else {
                            let tex_src_from_obj = resolve_reference(&tex_rel, &source_parent);
                            if self.files.is_file(&tex_src_from_obj) {
                                (tex_src_from_obj, tex_rel)
                            } else {
                                continue;
                            }
                        };
                        if seen_rel.insert(rel_from_model.clone()) {
                            out.push(ModelCompanion {
                                source: tex_src,
                                rel_subpath: rel_from_model,
                                record_missing: false,
                            });
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    fn choose_model3d_collection_dir(
        &self,
        source_model: &str,
        file_name: &str,
        assets_dir: &str,
        companions: &[ModelCompanion],
        taken_targets: &BTreeSet<String>,
    ) -> Result<String, ProjectError> {
        let candidates = std::iter::once(assets_dir.to_string()).chain(
            candidate_model_subdir_names(file_name).map(|subdir| {
                Path::new(assets_dir)
                    .join(subdir)
                    .to_string_lossy()
                    .into_owned()
            }),
        );
        for candidate_dir in candidates {
            if self.files.is_file(&candidate_dir) {
                continue;
            }
            if self.model3d_dir_is_conflict_free(
                source_model,
                file_name,
                &candidate_dir,
                companions,
                taken_targets,
            )? {
                return Ok(candidate_dir);
            }
        }
        unreachable!("candidate_model_subdir_names never ends")
    }

    fn model3d_dir_is_conflict_free(
        &self,
        source_model: &str,
        file_name: &str,
        candidate_dir: &str,
        companions: &[ModelCompanion],
        taken_targets: &BTreeSet<String>,
    ) -> Result<bool, ProjectError> {
        let model_dst = Path::new(candidate_dir)
            .join(file_name)
            .to_string_lossy()
            .into_owned();
        if taken_targets.contains(&model_dst) {
            return Ok(false);
        }
        if self.files.is_file(&model_dst) && !self.files.same_content(source_model, &model_dst)? {
            return Ok(false);
        }
        for companion in companions {
            let comp_dst = resolve_reference(&companion.rel_subpath, candidate_dir);
            if taken_targets.contains(&comp_dst) {
                return Ok(false);
            }
            if self.files.is_file(&companion.source)
                && self.files.is_file(&comp_dst)
                && !self.files.same_content(&companion.source, &comp_dst)?
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn copy_companion_file(
        &self,
        comp_src: &str,
        comp_dst: &str,
        reference: &AssetReference,
        taken_targets: &mut BTreeSet<String>,
        report: &mut AssetCollectionReport,
        record_missing: bool,
    ) -> Result<(), ProjectError> {
        if !self.files.is_file(comp_src) {
            if record_missing && !report.missing.iter().any(|m| m.path == comp_src) {
                report.missing.push(AssetReference {
                    path: comp_src.to_string(),
                    used_by: reference.used_by.clone(),
                });
            }
            return Ok(());
        }
        if !taken_targets.insert(comp_dst.to_string()) {
            return Ok(());
        }
        let moved = AssetMove {
            from: comp_src.to_string(),
            to: comp_dst.to_string(),
        };
        if self.files.is_file(comp_dst) && self.files.same_content(comp_src, comp_dst)? {
            report.reused.push(moved);
        } else {
            self.files.copy_file(comp_src, comp_dst)?;
            report.copied.push(moved);
        }
        Ok(())
    }
}

fn is_portable_settings_manifest_path(source: &str, assets_dir: &str) -> bool {
    let manifest_path = Path::new(assets_dir).join(PORTABLE_SETTINGS_MANIFEST_FILENAME);
    Path::new(source) == manifest_path
}

fn is_multi_file_model3d_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".gltf") || lower.ends_with(".obj")
}

fn parent_dir_string(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}
