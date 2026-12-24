//! Pre-export project preflight inspection wired across `project`, `timeline`,
//! and `agent_bridge` in the Composition Root.

use std::collections::{HashMap, HashSet};

use super::{CoreError, ShitateyaApp};
use crate::features::agent_bridge::adapters::LocalAssetExistenceAdapter;
use crate::features::agent_bridge::application::flows::run_preflight_check;
use crate::features::agent_bridge::domain::preflight::MIN_VISIBLE_OPACITY;
use crate::features::agent_bridge::domain::{
    PreflightClip, PreflightFontCheck, PreflightLayer, PreflightMediaAsset, PreflightProject,
    PreflightReport, PreflightSubtitleCue, PreflightTrack, PreflightTrackKind,
};
use crate::features::project::domain::{LayerKind, MediaAssetKind, ProjectDocument};
use crate::features::timeline::domain::{TimelineSequence, TrackKind};

impl ShitateyaApp {
    /// Runs pre-export preflight inspection against a loaded project and its timeline.
    pub fn preflight_project(&self, project_id: &str) -> Result<PreflightReport, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let timeline = self.timeline_flows().get_timeline(project_id)?;
        let preflight_project = build_preflight_project(self, &snapshot.document, &timeline);
        Ok(run_preflight_check(
            &preflight_project,
            &LocalAssetExistenceAdapter,
        ))
    }
}

fn build_preflight_project(
    app: &ShitateyaApp,
    document: &ProjectDocument,
    timeline: &TimelineSequence,
) -> PreflightProject {
    let expanded_timeline = timeline.expanded_for_evaluation();
    let timeline = expanded_timeline.as_ref();
    let mut photo_font_cache: HashMap<(String, String), Option<PreflightFontCheck>> =
        HashMap::new();
    let mut subtitle_font_cache: HashMap<(String, String), Option<PreflightFontCheck>> =
        HashMap::new();
    let video_has_audio: HashMap<&str, bool> = document
        .media_pool
        .iter()
        .filter(|asset| asset.kind == MediaAssetKind::Video)
        .map(|asset| (asset.path.as_str(), !asset.waveform_peaks.is_empty()))
        .collect();

    let mut media_pool: Vec<PreflightMediaAsset> = document
        .media_pool
        .iter()
        .map(|asset| PreflightMediaAsset {
            id: asset.id.clone(),
            name: asset.name.clone(),
            path: asset.path.clone(),
            duration_ms: match asset.kind {
                MediaAssetKind::Video | MediaAssetKind::Audio => asset.duration_ms,
                MediaAssetKind::Image | MediaAssetKind::Psd | MediaAssetKind::Model3d => None,
            },
        })
        .collect();

    let mut known_pool_paths: HashSet<String> = media_pool.iter().map(|a| a.path.clone()).collect();
    let mut split_audio_clips: HashSet<&str> = HashSet::new();
    for edit in &timeline.audio_split_edits {
        if !edit.muted {
            split_audio_clips.insert(edit.clip_id.as_str());
        }
        if let Some(ref audio_path) = edit.audio_source_path {
            let trimmed = audio_path.trim();
            if !trimmed.is_empty() && known_pool_paths.insert(trimmed.to_string()) {
                media_pool.push(PreflightMediaAsset {
                    id: format!("audio_split:{}", edit.clip_id),
                    name: format!("Split Audio ({})", edit.clip_id),
                    path: trimmed.to_string(),
                    duration_ms: None,
                });
            }
        }
    }

    let layers: Vec<PreflightLayer> = document
        .layers
        .iter()
        .map(|layer| {
            let font_check = if layer.visible
                && layer.opacity.is_finite()
                && layer.opacity > MIN_VISIBLE_OPACITY
                && layer.kind == LayerKind::Text
            {
                layer.text_spec.as_ref().and_then(|spec| {
                    let key = (spec.font_family.clone(), spec.text.clone());
                    photo_font_cache
                        .entry(key)
                        .or_insert_with(|| {
                            app.resolve_photo_text_font(&spec.font_family, Some(&spec.text))
                                .ok()
                                .map(|res| PreflightFontCheck {
                                    requested_family: res.requested_family,
                                    resolved_family: res.resolved_family,
                                    fell_back: res.fell_back,
                                    missing_glyphs: res.missing_glyphs,
                                })
                        })
                        .clone()
                })
            } else {
                None
            };
            PreflightLayer {
                id: layer.id.clone(),
                name: layer.name.clone(),
                visible: layer.visible,
                opacity: layer.opacity,
                source_path: layer.source_path.clone(),
                font_check,
            }
        })
        .collect();

    let has_any_timeline_content = timeline
        .tracks
        .iter()
        .any(|track| !track.clips.is_empty() || !track.subtitle_cues.is_empty());

    // Pure Photo-only projects with layers and an unused default timeline should not warn
    // about missing audio tracks.
    let tracks = if !has_any_timeline_content && !layers.is_empty() {
        Vec::new()
    } else {
        timeline
            .tracks
            .iter()
            .map(|track| {
                let kind = match track.kind {
                    TrackKind::Video => PreflightTrackKind::Video,
                    TrackKind::AudioBgm => PreflightTrackKind::AudioBgm,
                    TrackKind::AudioAmbient => PreflightTrackKind::AudioAmbient,
                    TrackKind::AudioSfx => PreflightTrackKind::AudioSfx,
                    TrackKind::Subtitle => PreflightTrackKind::Subtitle,
                };
                let clips = track
                    .clips
                    .iter()
                    .map(|clip| {
                        let has_embedded_audio = kind == PreflightTrackKind::Video
                            && (video_has_audio
                                .get(clip.source_path.as_str())
                                .copied()
                                .unwrap_or(false)
                                || split_audio_clips.contains(clip.id.as_str()));
                        PreflightClip {
                            id: clip.id.clone(),
                            name: clip.name.clone(),
                            source_path: clip.source_path.clone(),
                            start_ms: clip.start_ms,
                            duration_ms: clip.duration_ms,
                            source_in_ms: clip.source_in_ms,
                            source_duration_ms: None,
                            pan_x: clip.transform.pan_x,
                            pan_y: clip.transform.pan_y,
                            zoom: clip.transform.zoom,
                            opacity: if kind == PreflightTrackKind::Video {
                                crate::features::timeline::domain::visibility::preflight_opacity(
                                    clip,
                                    timeline,
                                    MIN_VISIBLE_OPACITY,
                                )
                            } else {
                                clip.transform.opacity
                            },
                            speed: clip.effective_speed(),
                            muted: clip.muted,
                            volume_db: clip.effective_audio_gain_db(),
                            has_embedded_audio,
                        }
                    })
                    .collect();
                let subtitle_cues = track
                    .subtitle_cues
                    .iter()
                    .map(|cue| {
                        let font_check = if track.visible && kind == PreflightTrackKind::Subtitle {
                            let key = (cue.style.font_family.clone(), cue.text.clone());
                            subtitle_font_cache
                                .entry(key)
                                .or_insert_with(|| {
                                    app.resolve_subtitle_font(
                                        &cue.style.font_family,
                                        Some(&cue.text),
                                    )
                                    .ok()
                                    .map(|res| {
                                        PreflightFontCheck {
                                            requested_family: res.requested_family,
                                            resolved_family: res.resolved_family,
                                            fell_back: res.fell_back,
                                            missing_glyphs: res.missing_glyphs,
                                        }
                                    })
                                })
                                .clone()
                        } else {
                            None
                        };
                        PreflightSubtitleCue {
                            id: cue.id.clone(),
                            start_ms: cue.start_ms,
                            end_ms: cue.end_ms,
                            text: cue.text.clone(),
                            font_check,
                        }
                    })
                    .collect();

                PreflightTrack {
                    id: track.id.clone(),
                    name: track.name.clone(),
                    kind,
                    muted: track.muted,
                    solo: track.solo,
                    visible: track.visible,
                    volume_db: track.effective_gain_db(),
                    clips,
                    subtitle_cues,
                }
            })
            .collect()
    };

    PreflightProject {
        id: document.id.clone(),
        name: document.name.clone(),
        canvas_width: document.canvas.width,
        canvas_height: document.canvas.height,
        media_pool,
        layers,
        tracks,
    }
}
