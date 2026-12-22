//! 素材ごと持ち運べるプロジェクトの業務手順: 保存時の記録、読み込み時の復元、
//! 素材のまとめ、見つからない素材の一覧、つなぎ直し。
//! どの素材をどこで使っているかは呼び出し側（Composition Root）が集めて渡す。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::features::project::application::ports::AssetFileStorePort;
use crate::features::project::domain::asset_links::{
    assets_folder_name, candidate_file_names, extract_gltf_companion_uris,
    extract_mtl_texture_uris, extract_obj_mtllib_uris, is_relative_reference,
    match_relink_candidate, portable_reference, resolve_reference, AmbiguousRelink,
    AssetCollectionReport, AssetMove, AssetReference, AssetRelinkReport, AssetRelinkRequest,
    AssetRemap, RelinkMatch, RelinkNeedsConfirmation,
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
            if reference.path.to_ascii_lowercase().ends_with(".gltf") {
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
            }
        }
        missing
    }

    /// プロジェクトの外にある素材を `<プロジェクト名>_assets/` へ複写し、付け替え表を返す。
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
        };
        let mut remap = AssetRemap::new();
        let mut taken_targets = BTreeSet::new();
        for reference in references {
            let source = self.files.absolute_path(&reference.path)?;
            if portable_reference(&source, &folder.dir) != source {
                report.already_inside_count += 1;
                continue;
            }
            if !self.files.is_file(&source) {
                report.missing.push(reference);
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
            self.collect_model3d_companions(
                &source,
                &target,
                &reference,
                &mut taken_targets,
                &mut report,
            )?;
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

    /// `.gltf`（`.bin`・外部テクスチャ）および `.obj`（`.mtl`・`map_Kd` テクスチャ）が
    /// 相対パスで参照している付随ファイルを、元の相対階層を保ったまままとめ先へ複写する。
    fn collect_model3d_companions(
        &self,
        source_model: &str,
        target_model: &str,
        reference: &AssetReference,
        taken_targets: &mut BTreeSet<String>,
        report: &mut AssetCollectionReport,
    ) -> Result<(), ProjectError> {
        let lower = source_model.to_ascii_lowercase();
        let source_parent = parent_dir_string(source_model);
        let target_parent = parent_dir_string(target_model);

        if lower.ends_with(".gltf") {
            let bytes = self.files.read_bytes(source_model)?;
            for rel_uri in extract_gltf_companion_uris(&bytes) {
                let comp_src = resolve_reference(&rel_uri, &source_parent);
                let comp_dst = resolve_reference(&rel_uri, &target_parent);
                self.copy_companion_file(
                    &comp_src,
                    &comp_dst,
                    reference,
                    taken_targets,
                    report,
                    true,
                )?;
            }
        } else if lower.ends_with(".obj") {
            let bytes = self.files.read_bytes(source_model)?;
            for mtl_rel in extract_obj_mtllib_uris(&bytes) {
                let mtl_src = resolve_reference(&mtl_rel, &source_parent);
                let mtl_dst = resolve_reference(&mtl_rel, &target_parent);
                if !self.files.is_file(&mtl_src) {
                    continue;
                }
                self.copy_companion_file(
                    &mtl_src,
                    &mtl_dst,
                    reference,
                    taken_targets,
                    report,
                    false,
                )?;
                if let Ok(mtl_bytes) = self.files.read_bytes(&mtl_src) {
                    let mtl_src_parent = parent_dir_string(&mtl_src);
                    let mtl_dst_parent = parent_dir_string(&mtl_dst);
                    for tex_rel in extract_mtl_texture_uris(&mtl_bytes) {
                        let tex_src_from_mtl = resolve_reference(&tex_rel, &mtl_src_parent);
                        let (tex_src, tex_dst) = if self.files.is_file(&tex_src_from_mtl) {
                            (
                                tex_src_from_mtl,
                                resolve_reference(&tex_rel, &mtl_dst_parent),
                            )
                        } else {
                            let tex_src_from_obj = resolve_reference(&tex_rel, &source_parent);
                            if self.files.is_file(&tex_src_from_obj) {
                                (
                                    tex_src_from_obj,
                                    resolve_reference(&tex_rel, &target_parent),
                                )
                            } else {
                                continue;
                            }
                        };
                        self.copy_companion_file(
                            &tex_src,
                            &tex_dst,
                            reference,
                            taken_targets,
                            report,
                            false,
                        )?;
                    }
                }
            }
        }
        Ok(())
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

fn parent_dir_string(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}
