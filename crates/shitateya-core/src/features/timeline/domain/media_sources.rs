//! タイムラインが使う素材ファイルの場所（クリップと、映像と音声を分ける編集の別音声）。

use std::collections::BTreeMap;

use super::{TimelineSequence, TrimPathMarkerKind};

/// 素材ファイルを使っているタイムライン上の箇所。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TimelineMediaUser {
    Clip {
        track_id: String,
        clip_id: String,
        name: String,
    },
    SeparateAudio {
        clip_id: String,
    },
    TrimPathMarker {
        overlay_id: String,
        name: String,
    },
    ImageSequenceFrame {
        track_id: String,
        clip_id: String,
        name: String,
        frame_number: u64,
    },
    ImageSequenceSubstitute {
        track_id: String,
        clip_id: String,
        name: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimelineMediaSource {
    pub path: String,
    pub user: TimelineMediaUser,
}

impl TimelineSequence {
    /// タイムラインが使う素材ファイルの一覧（重複を含む、トラック順・クリップ順）。
    /// 複合クリップの参照パス (`compound://...`) は除外し、内包する実素材パスを含める。
    pub fn media_sources(&self) -> Vec<TimelineMediaSource> {
        let clips = self.tracks.iter().flat_map(|track| {
            track
                .clips
                .iter()
                .filter(|clip| !clip.is_compound_clip())
                .map(|clip| TimelineMediaSource {
                    path: clip.source_path.clone(),
                    user: TimelineMediaUser::Clip {
                        track_id: track.id.clone(),
                        clip_id: clip.id.clone(),
                        name: clip.name.clone(),
                    },
                })
        });
        let separate_audio = self.audio_split_edits.iter().filter_map(|edit| {
            edit.audio_source_path
                .as_ref()
                .map(|path| TimelineMediaSource {
                    path: path.clone(),
                    user: TimelineMediaUser::SeparateAudio {
                        clip_id: edit.clip_id.clone(),
                    },
                })
        });
        let nested_clips = self.compound_definitions.values().flat_map(|def| {
            def.tracks.iter().flat_map(|track| {
                track
                    .clips
                    .iter()
                    .filter(|clip| !clip.is_compound_clip())
                    .map(|clip| TimelineMediaSource {
                        path: clip.source_path.clone(),
                        user: TimelineMediaUser::Clip {
                            track_id: track.id.clone(),
                            clip_id: clip.id.clone(),
                            name: clip.name.clone(),
                        },
                    })
            })
        });
        let nested_separate_audio = self.compound_definitions.values().flat_map(|def| {
            def.audio_split_edits.iter().filter_map(|edit| {
                edit.audio_source_path
                    .as_ref()
                    .map(|path| TimelineMediaSource {
                        path: path.clone(),
                        user: TimelineMediaUser::SeparateAudio {
                            clip_id: edit.clip_id.clone(),
                        },
                    })
            })
        });
        let trim_path_markers = self.trim_paths.iter().filter_map(|tp| {
            if tp.marker.kind != TrimPathMarkerKind::Image {
                return None;
            }
            tp.marker
                .image_path
                .as_ref()
                .filter(|path| !path.trim().is_empty())
                .map(|path| TimelineMediaSource {
                    path: path.clone(),
                    user: TimelineMediaUser::TrimPathMarker {
                        overlay_id: tp.id.clone(),
                        name: tp.name.clone(),
                    },
                })
        });
        let image_sequence_sources = self.tracks.iter().flat_map(|track| {
            track.clips.iter().flat_map(move |clip| {
                let mut entries = Vec::new();
                if let Some(seq_spec) = self.clip_image_sequences.get(&clip.id) {
                    for (&frame_number, path) in &seq_spec.frames {
                        if !path.trim().is_empty() {
                            entries.push(TimelineMediaSource {
                                path: path.clone(),
                                user: TimelineMediaUser::ImageSequenceFrame {
                                    track_id: track.id.clone(),
                                    clip_id: clip.id.clone(),
                                    name: clip.name.clone(),
                                    frame_number,
                                },
                            });
                        }
                    }
                    if let Some(ref sub_path) = seq_spec.substitute_path {
                        if !sub_path.trim().is_empty() {
                            entries.push(TimelineMediaSource {
                                path: sub_path.clone(),
                                user: TimelineMediaUser::ImageSequenceSubstitute {
                                    track_id: track.id.clone(),
                                    clip_id: clip.id.clone(),
                                    name: clip.name.clone(),
                                },
                            });
                        }
                    }
                }
                entries
            })
        });
        let nested_image_sequence_sources = self.compound_definitions.values().flat_map(|def| {
            def.tracks.iter().flat_map(move |track| {
                track.clips.iter().flat_map(move |clip| {
                    let mut entries = Vec::new();
                    if let Some(seq_spec) = def.clip_image_sequences.get(&clip.id) {
                        for (&frame_number, path) in &seq_spec.frames {
                            if !path.trim().is_empty() {
                                entries.push(TimelineMediaSource {
                                    path: path.clone(),
                                    user: TimelineMediaUser::ImageSequenceFrame {
                                        track_id: track.id.clone(),
                                        clip_id: clip.id.clone(),
                                        name: clip.name.clone(),
                                        frame_number,
                                    },
                                });
                            }
                        }
                        if let Some(ref sub_path) = seq_spec.substitute_path {
                            if !sub_path.trim().is_empty() {
                                entries.push(TimelineMediaSource {
                                    path: sub_path.clone(),
                                    user: TimelineMediaUser::ImageSequenceSubstitute {
                                        track_id: track.id.clone(),
                                        clip_id: clip.id.clone(),
                                        name: clip.name.clone(),
                                    },
                                });
                            }
                        }
                    }
                    entries
                })
            })
        });
        clips
            .chain(image_sequence_sources)
            .chain(separate_audio)
            .chain(trim_path_markers)
            .chain(nested_clips)
            .chain(nested_image_sequence_sources)
            .chain(nested_separate_audio)
            .collect()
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
