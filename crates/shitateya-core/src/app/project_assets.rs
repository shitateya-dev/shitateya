//! 素材ごと持ち運べるプロジェクト。
//!
//! Photo（レイヤー・素材プール）とタイムライン（クリップ・別音声）の素材参照を 1 つの一覧に集め、
//! 保存・読み込み・まとめ・つなぎ直しのどれでも、同じ付け替え表を両方へ当てる。

use std::collections::BTreeMap;

use super::{CoreError, ShitateyaApp, ShtProjectBundle};
use crate::features::project::application::flows::asset_links::AssetLinkFlows;
use crate::features::project::domain::asset_links::{
    group_asset_references, AssetCollectionReport, AssetReference, AssetRelinkReport,
    AssetRelinkRequest, AssetRemap, AssetUser, AssetUserKind,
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
        let (remap, report) = self
            .asset_link_flows()
            .collect_assets(&project_file, references)?;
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
                } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: clip_id,
                    name,
                    track_id: Some(track_id),
                },
                TimelineMediaUser::SeparateAudio { clip_id } => AssetUser {
                    kind: AssetUserKind::AudioSplitEdit,
                    name: clip_id.clone(),
                    id: clip_id,
                    track_id: None,
                },
                TimelineMediaUser::TrimPathMarker { overlay_id, name } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: overlay_id,
                    name,
                    track_id: None,
                },
                TimelineMediaUser::ImageSequenceFrame {
                    track_id,
                    clip_id,
                    name,
                    ..
                }
                | TimelineMediaUser::ImageSequenceSubstitute {
                    track_id,
                    clip_id,
                    name,
                } => AssetUser {
                    kind: AssetUserKind::TimelineClip,
                    id: clip_id,
                    name,
                    track_id: Some(track_id),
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
