//! タイムラインが使う素材ファイルの場所（クリップと、映像と音声を分ける編集の別音声、ネスト場面内の素材・設定参照）。

use std::collections::{BTreeMap, BTreeSet};

use super::{
    compound::extract_compound_id, ClipSceneSettingRefs, CompoundClipDefinition, TimelineSequence,
    TrimPathMarkerKind,
};

/// 素材ファイルを使っているタイムライン上の箇所。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TimelineMediaUser {
    Clip {
        track_id: String,
        clip_id: String,
        name: String,
        compound_id: Option<String>,
        compound_name: Option<String>,
    },
    SeparateAudio {
        clip_id: String,
        compound_id: Option<String>,
        compound_name: Option<String>,
    },
    TrimPathMarker {
        overlay_id: String,
        name: String,
    },
    CelTimesheetCell {
        layer_id: String,
        layer_name: String,
        cell_key: String,
    },
    ImageSequenceFrame {
        track_id: String,
        clip_id: String,
        name: String,
        frame_number: u64,
        compound_id: Option<String>,
        compound_name: Option<String>,
    },
    ImageSequenceSubstitute {
        track_id: String,
        clip_id: String,
        name: String,
        compound_id: Option<String>,
        compound_name: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimelineMediaSource {
    pub path: String,
    pub user: TimelineMediaUser,
}

/// クリップ（本編または複合クリップ内）が参照する作品設定情報。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SceneSettingUsageEntry {
    pub clip_id: String,
    pub clip_name: String,
    pub compound_id: Option<String>,
    pub compound_name: Option<String>,
    pub settings: ClipSceneSettingRefs,
}

impl TimelineSequence {
    /// タイムラインが使う素材ファイルの一覧（重複を含む、トラック順・クリップ順）。
    /// 複合クリップの参照パス (`compound://...`) は除外し、循環参照を防ぎながら内包する実素材パスを所属場面つきで含める。
    pub fn media_sources(&self) -> Vec<TimelineMediaSource> {
        let mut out = Vec::new();
        let mut visited_compounds = BTreeSet::new();

        // Main timeline clips
        for track in &self.tracks {
            for clip in &track.clips {
                if clip.is_compound_clip() {
                    if let Some(cid) = extract_compound_id(&clip.source_path) {
                        self.collect_compound_media_sources(cid, &mut visited_compounds, &mut out);
                    }
                    continue;
                }
                out.push(TimelineMediaSource {
                    path: clip.source_path.clone(),
                    user: TimelineMediaUser::Clip {
                        track_id: track.id.clone(),
                        clip_id: clip.id.clone(),
                        name: clip.name.clone(),
                        compound_id: None,
                        compound_name: None,
                    },
                });
                if let Some(seq_spec) = self.clip_image_sequences.get(&clip.id) {
                    push_image_sequence_sources(
                        &mut out, &track.id, &clip.id, &clip.name, seq_spec, None, None,
                    );
                }
            }
        }

        // Main separate audio
        for edit in &self.audio_split_edits {
            if let Some(path) = edit.audio_source_path.as_ref() {
                out.push(TimelineMediaSource {
                    path: path.clone(),
                    user: TimelineMediaUser::SeparateAudio {
                        clip_id: edit.clip_id.clone(),
                        compound_id: None,
                        compound_name: None,
                    },
                });
            }
        }

        // Trim path markers
        for tp in &self.trim_paths {
            if tp.marker.kind != TrimPathMarkerKind::Image {
                continue;
            }
            if let Some(path) = tp
                .marker
                .image_path
                .as_ref()
                .filter(|path| !path.trim().is_empty())
            {
                out.push(TimelineMediaSource {
                    path: path.clone(),
                    user: TimelineMediaUser::TrimPathMarker {
                        overlay_id: tp.id.clone(),
                        name: tp.name.clone(),
                    },
                });
            }
        }

        // Cel timesheet drawing cells
        if let Some(ref sheet) = self.cel_timesheet {
            for layer in &sheet.layers {
                for (cell_key, path) in &layer.cells {
                    if !path.trim().is_empty() {
                        out.push(TimelineMediaSource {
                            path: path.clone(),
                            user: TimelineMediaUser::CelTimesheetCell {
                                layer_id: layer.id.clone(),
                                layer_name: layer.name.clone(),
                                cell_key: cell_key.clone(),
                            },
                        });
                    }
                }
            }
        }

        // Any compound definition not yet reachable from main tracks (still owned by this project).
        let all_ids: Vec<String> = self.compound_definitions.keys().cloned().collect();
        for cid in all_ids {
            self.collect_compound_media_sources(&cid, &mut visited_compounds, &mut out);
        }

        out
    }

    fn collect_compound_media_sources(
        &self,
        compound_id: &str,
        visited: &mut BTreeSet<String>,
        out: &mut Vec<TimelineMediaSource>,
    ) {
        if !visited.insert(compound_id.to_string()) {
            return;
        }
        let Some(def) = self.compound_definitions.get(compound_id) else {
            return;
        };
        collect_definition_media_sources(def, self, visited, out);
    }

    /// 本編および全複合クリップ（循環参照ガード付き）が参照する設定情報を収集する。
    pub fn collect_scene_setting_refs(&self) -> Vec<SceneSettingUsageEntry> {
        let mut out = Vec::new();
        let mut visited_compounds = BTreeSet::new();

        for track in &self.tracks {
            for clip in &track.clips {
                if let Some(settings) = self.clip_scene_settings.get(&clip.id) {
                    out.push(SceneSettingUsageEntry {
                        clip_id: clip.id.clone(),
                        clip_name: clip.name.clone(),
                        compound_id: None,
                        compound_name: None,
                        settings: settings.clone(),
                    });
                }
                if clip.is_compound_clip() {
                    if let Some(cid) = extract_compound_id(&clip.source_path) {
                        self.collect_compound_scene_settings(cid, &mut visited_compounds, &mut out);
                    }
                }
            }
        }

        let all_ids: Vec<String> = self.compound_definitions.keys().cloned().collect();
        for cid in all_ids {
            self.collect_compound_scene_settings(&cid, &mut visited_compounds, &mut out);
        }

        out
    }

    fn collect_compound_scene_settings(
        &self,
        compound_id: &str,
        visited: &mut BTreeSet<String>,
        out: &mut Vec<SceneSettingUsageEntry>,
    ) {
        if !visited.insert(compound_id.to_string()) {
            return;
        }
        let Some(def) = self.compound_definitions.get(compound_id) else {
            return;
        };
        for track in &def.tracks {
            for clip in &track.clips {
                if let Some(settings) = def.clip_scene_settings.get(&clip.id) {
                    out.push(SceneSettingUsageEntry {
                        clip_id: clip.id.clone(),
                        clip_name: clip.name.clone(),
                        compound_id: Some(def.id.clone()),
                        compound_name: Some(def.name.clone()),
                        settings: settings.clone(),
                    });
                }
                if clip.is_compound_clip() {
                    if let Some(nested_id) = extract_compound_id(&clip.source_path) {
                        self.collect_compound_scene_settings(nested_id, visited, out);
                    }
                }
            }
        }
    }

    /// 付け替え表に載っている素材の場所を書き換え、書き換えた箇所の数を返す。
    pub fn remap_media_sources(&mut self, remap: &BTreeMap<String, String>) -> usize {
        let mut changed = 0;
        for clip in self
            .tracks
            .iter_mut()
            .flat_map(|track| track.clips.iter_mut())
        {
            if let Some(next) = remap.get(&clip.source_path) {
                clip.source_path = next.clone();
                changed += 1;
            }
        }
        for edit in &mut self.audio_split_edits {
            if let Some(next) = edit.audio_source_path.as_ref().and_then(|p| remap.get(p)) {
                edit.audio_source_path = Some(next.clone());
                changed += 1;
            }
        }
        for def in self.compound_definitions.values_mut() {
            for clip in def
                .tracks
                .iter_mut()
                .flat_map(|track| track.clips.iter_mut())
            {
                if let Some(next) = remap.get(&clip.source_path) {
                    clip.source_path = next.clone();
                    changed += 1;
                }
            }
            for edit in &mut def.audio_split_edits {
                if let Some(next) = edit.audio_source_path.as_ref().and_then(|p| remap.get(p)) {
                    edit.audio_source_path = Some(next.clone());
                    changed += 1;
                }
            }
        }
        for tp in &mut self.trim_paths {
            if let Some(next) = tp.marker.image_path.as_ref().and_then(|p| remap.get(p)) {
                tp.marker.image_path = Some(next.clone());
                changed += 1;
            }
        }
        if let Some(ref mut sheet) = self.cel_timesheet {
            for layer in &mut sheet.layers {
                for path in layer.cells.values_mut() {
                    if let Some(next) = remap.get(path) {
                        *path = next.clone();
                        changed += 1;
                    }
                }
            }
        }
        for seq_spec in self.clip_image_sequences.values_mut() {
            changed += seq_spec.remap_paths(remap);
        }
        for def in self.compound_definitions.values_mut() {
            for seq_spec in def.clip_image_sequences.values_mut() {
                changed += seq_spec.remap_paths(remap);
            }
        }
        changed
    }
}

fn collect_definition_media_sources(
    def: &CompoundClipDefinition,
    sequence: &TimelineSequence,
    visited: &mut BTreeSet<String>,
    out: &mut Vec<TimelineMediaSource>,
) {
    let cid = Some(def.id.clone());
    let cname = Some(def.name.clone());
    for track in &def.tracks {
        for clip in &track.clips {
            if clip.is_compound_clip() {
                if let Some(nested_id) = extract_compound_id(&clip.source_path) {
                    sequence.collect_compound_media_sources(nested_id, visited, out);
                }
                continue;
            }
            out.push(TimelineMediaSource {
                path: clip.source_path.clone(),
                user: TimelineMediaUser::Clip {
                    track_id: track.id.clone(),
                    clip_id: clip.id.clone(),
                    name: clip.name.clone(),
                    compound_id: cid.clone(),
                    compound_name: cname.clone(),
                },
            });
            if let Some(seq_spec) = def.clip_image_sequences.get(&clip.id) {
                push_image_sequence_sources(
                    out,
                    &track.id,
                    &clip.id,
                    &clip.name,
                    seq_spec,
                    cid.as_deref(),
                    cname.as_deref(),
                );
            }
        }
    }
    for edit in &def.audio_split_edits {
        if let Some(path) = edit.audio_source_path.as_ref() {
            out.push(TimelineMediaSource {
                path: path.clone(),
                user: TimelineMediaUser::SeparateAudio {
                    clip_id: edit.clip_id.clone(),
                    compound_id: cid.clone(),
                    compound_name: cname.clone(),
                },
            });
        }
    }
}

fn push_image_sequence_sources(
    out: &mut Vec<TimelineMediaSource>,
    track_id: &str,
    clip_id: &str,
    clip_name: &str,
    seq_spec: &super::ImageSequenceClipSpec,
    compound_id: Option<&str>,
    compound_name: Option<&str>,
) {
    for (&frame_number, path) in &seq_spec.frames {
        if !path.trim().is_empty() {
            out.push(TimelineMediaSource {
                path: path.clone(),
                user: TimelineMediaUser::ImageSequenceFrame {
                    track_id: track_id.to_string(),
                    clip_id: clip_id.to_string(),
                    name: clip_name.to_string(),
                    frame_number,
                    compound_id: compound_id.map(str::to_string),
                    compound_name: compound_name.map(str::to_string),
                },
            });
        }
    }
    if let Some(ref sub_path) = seq_spec.substitute_path {
        if !sub_path.trim().is_empty() {
            out.push(TimelineMediaSource {
                path: sub_path.clone(),
                user: TimelineMediaUser::ImageSequenceSubstitute {
                    track_id: track_id.to_string(),
                    clip_id: clip_id.to_string(),
                    name: clip_name.to_string(),
                    compound_id: compound_id.map(str::to_string),
                    compound_name: compound_name.map(str::to_string),
                },
            });
        }
    }
}
