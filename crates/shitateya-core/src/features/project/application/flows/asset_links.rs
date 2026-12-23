//! 素材ごと持ち運べるプロジェクトの業務手順: 保存時の記録、読み込み時の復元、
//! 素材のまとめ、見つからない素材の一覧、つなぎ直し。
//! どの素材をどこで使っているかは呼び出し側（Composition Root）が集めて渡す。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::features::project::application::ports::AssetFileStorePort;
use crate::features::project::domain::asset_links::{
    assets_folder_name, candidate_file_names, candidate_model_subdir_names,
    extract_gltf_companion_uris, extract_mtl_texture_uris, extract_obj_mtllib_uris,
    is_relative_reference, match_relink_candidate, portable_reference, resolve_reference,
    safe_relative_companion_subpath, AmbiguousRelink, AssetCollectionReport, AssetMove,
    AssetReference, AssetRelinkReport, AssetRelinkRequest, AssetRemap, RelinkMatch,
    RelinkNeedsConfirmation, PORTABLE_SETTINGS_MANIFEST_FILENAME,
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
