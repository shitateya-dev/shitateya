//! Composition-Root bridge for General N-Slot Scene Composition Presets:
//! - Reverse-captures ANY existing timeline range `[start_ms, end_ms]` across all video tracks,
//!   adjustment clips, and subtitle defaults into a reusable `SceneCompositionPreset`.
//! - Instantiates ANY `SceneCompositionPreset` onto ANY timeline with swapped media assets,
//!   deterministic procedural RGBA overlay PNGs (`assets/generated_overlays/`), keyframed
//!   motion, blend modes, effects, scene-wide adjustment clips, and subtitle defaults in one
//!   atomic Undo/Redo step.
//! - Applies ANY subtitle style preset (built-in, custom, or scene preset default) as a
//!   subtitle track's default style with optional batch updates across existing cues.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use super::{CoreError, ShitateyaApp};
use crate::features::presets::adapters::render_scene_overlays_png;
use crate::features::presets::domain::{
    CubicBezierCurve, PresetColorTemplate, PresetEffectTemplate, PresetError,
    PresetKeyframeTemplate, PresetMaskShape, PresetMaskTemplate, PresetSubtitleTemplate,
    PresetTransitionStyleKey, SceneCompositionPreset, SceneOverlaySpec, SceneSlotSpec,
};
use crate::features::project::application::ports::IdGeneratorPort;
use crate::features::project::domain::{MediaAssetKind, ProjectError};
use crate::features::timeline::domain::{
    is_model3d_path, is_still_image_path, AdjustmentClip, ClipColorAdjustment, ClipFitMode,
    ClipPlacementMode, ClipTransform, EasingKind, EffectKind, EffectSpec, KeyframeProperty,
    KeyframeSpec, Model3dClipSpec, StyledTransitionSpec, SubtitleAnimation, SubtitlePosition,
    SubtitleStyle, TimelineBlendMode, TimelineClip, TimelineError, TimelineSequence, TrackKind,
    TransitionKind, TransitionSpec, TransitionStyle,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScenePresetApplicationOutcome {
    pub preset_id: String,
    pub preset_name: String,
    pub insert_at_ms: u32,
    pub duration_ms: u32,
    pub created_clip_ids: Vec<String>,
    pub created_track_ids: Vec<String>,
    pub overlay_asset_path: Option<String>,
    pub adjustment_clip_id: Option<String>,
    pub subtitle_default_applied: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleDefaultPresetOutcome {
    pub preset_id: String,
    pub preset_name: String,
    pub track_id: String,
    pub updated_cue_count: usize,
    pub style: SubtitleStyle,
}

struct ResolvedSlotMedia {
    name: String,
    source_path: String,
    is_model3d: bool,
}

impl ShitateyaApp {
    pub fn list_scene_composition_presets(&self) -> Result<Vec<SceneCompositionPreset>, CoreError> {
        Ok(self.scene_preset_flows().list_all()?)
    }

    pub fn search_scene_composition_presets(
        &self,
        text: Option<&str>,
        tag: Option<&str>,
        builtin_only: bool,
        custom_only: bool,
    ) -> Result<Vec<SceneCompositionPreset>, CoreError> {
        Ok(self
            .scene_preset_flows()
            .search(text, tag, builtin_only, custom_only)?)
    }

    pub fn get_scene_composition_preset(
        &self,
        id: &str,
    ) -> Result<SceneCompositionPreset, CoreError> {
        Ok(self.scene_preset_flows().get_preset(id)?)
    }

    pub fn save_scene_composition_preset(
        &self,
        preset: SceneCompositionPreset,
    ) -> Result<SceneCompositionPreset, CoreError> {
        Ok(self.scene_preset_flows().save_custom_preset(preset)?)
    }

    pub fn delete_scene_composition_preset(&self, id: &str) -> Result<(), CoreError> {
        Ok(self.scene_preset_flows().delete_preset(id)?)
    }

    /// Reverse-captures EVERY visual clip overlapping `[start_ms, end_ms]` across all video
    /// tracks—together with overlapping adjustment clips and subtitle track default styles—into
    /// a reusable, media-agnostic `SceneCompositionPreset` and persists it.
    #[allow(clippy::too_many_arguments)]
    pub fn capture_timeline_range_as_scene_preset(
        &self,
        project_id: &str,
        start_ms: u32,
        end_ms: u32,
        id: String,
        name: String,
        description: String,
        tags: Vec<String>,
    ) -> Result<SceneCompositionPreset, CoreError> {
        if end_ms <= start_ms {
            return Err(CoreError::Preset(PresetError::InvalidSpec(format!(
                "Capture range end_ms ({end_ms}) must be greater than start_ms ({start_ms})"
            ))));
        }

        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let scene_duration_ms = end_ms - start_ms;

        let mut slots = Vec::new();
        let mut captured_overlays: Vec<SceneOverlaySpec> = Vec::new();
        let mut video_z: u32 = 0;

        for track in &sequence.tracks {
            if track.kind != TrackKind::Video || !track.visible || track.muted {
                continue;
            }
            let mut overlapping: Vec<&TimelineClip> = track
                .clips
                .iter()
                .filter(|clip| clip.start_ms < end_ms && clip.end_ms() > start_ms)
                .collect();
            overlapping.sort_by_key(|clip| (clip.start_ms, clip.id.as_str()));

            if overlapping.is_empty() {
                continue;
            }

            let mut track_emitted_slot = false;
            for clip in overlapping {
                // Recognize procedural scene-overlay clips (e.g. 35mm film strip, cinema letterbox,
                // split dividers) and restore them into `preset.overlays` instead of capturing
                // the generated PNG as a regular user media slot.
                if let Some(raw_overlays) = sequence.clip_scene_overlays(&clip.id) {
                    for raw in raw_overlays {
                        if let Ok(spec) = serde_json::from_value::<SceneOverlaySpec>(raw.clone()) {
                            if !captured_overlays.contains(&spec) {
                                captured_overlays.push(spec);
                            }
                        }
                    }
                    continue;
                }
                if is_legacy_generated_overlay_clip(clip) {
                    continue;
                }

                let clipped_start = clip.start_ms.max(start_ms);
                let clipped_end = clip.end_ms().min(end_ms);
                let start_offset_ms = clipped_start.saturating_sub(start_ms);
                let slot_duration_ms = clipped_end.saturating_sub(clipped_start).max(1);
                let local_start_ms = clipped_start.saturating_sub(clip.start_ms);
                let local_end_ms = clipped_end.saturating_sub(clip.start_ms);
                let is_trimmed = local_start_ms > 0 || local_end_ms < clip.duration_ms;
                let base_transform = if is_trimmed {
                    clip.evaluate_transform_at(local_start_ms)
                } else {
                    clip.transform.clone()
                };
                let slot_index = slots.len() + 1;

                let is_3d =
                    sequence.clip_model3d(&clip.id).is_some() || is_model3d_path(&clip.source_path);
                let accepted_kinds = if is_3d {
                    vec!["model3d".to_string()]
                } else if is_still_image_path(&clip.source_path) {
                    vec!["image".to_string(), "video".to_string()]
                } else {
                    vec!["video".to_string(), "image".to_string()]
                };

                let fit_mode = clip.fit_mode.map(|mode| match mode {
                    ClipFitMode::Cover => "cover".to_string(),
                    ClipFitMode::Contain => "contain".to_string(),
                });

                let crop = if base_transform.crop_x > 1e-4
                    || base_transform.crop_y > 1e-4
                    || base_transform.crop_width < 0.999_9
                    || base_transform.crop_height < 0.999_9
                {
                    Some(PresetMaskTemplate {
                        shape: PresetMaskShape::Rectangle,
                        aspect_ratio: None,
                        x: base_transform.crop_x,
                        y: base_transform.crop_y,
                        width: base_transform.crop_width,
                        height: base_transform.crop_height,
                        corner_radius: 0.0,
                        feather: 0.0,
                        gradient_angle_deg: 0.0,
                        invert: false,
                        fit_cover: clip.fit_mode == Some(ClipFitMode::Cover),
                    })
                } else {
                    None
                };

                let blend_mode = match sequence.clip_blend_mode(&clip.id) {
                    TimelineBlendMode::Normal => None,
                    other => Some(timeline_blend_mode_key(other).to_string()),
                };

                let keyframes = capture_clip_keyframes(
                    clip,
                    local_start_ms,
                    local_end_ms,
                    slot_duration_ms,
                    is_trimmed,
                );

                let color_grade = if is_color_adjustment_neutral(&clip.adjustment) {
                    None
                } else {
                    Some(color_adjustment_to_template(&clip.adjustment))
                };

                let effects: Vec<PresetEffectTemplate> = clip
                    .effects
                    .iter()
                    .map(|eff| PresetEffectTemplate {
                        kind: effect_kind_key(eff.kind).to_string(),
                        enabled: eff.enabled,
                        intensity: eff.intensity,
                        color_hex: eff.color_hex.clone(),
                        secondary: eff.secondary,
                        params: BTreeMap::new(),
                    })
                    .collect();

                let (transition_in, transition_duration_ms) =
                    if let Some(styled) = sequence.styled_transition_for_clip(&clip.id) {
                        (
                            Some(styled.style.key().to_string()),
                            Some(styled.duration_ms),
                        )
                    } else if let Some(ref tr) = clip.transition_in {
                        let key = match tr.kind {
                            TransitionKind::CrossDissolve => "cross_dissolve",
                            TransitionKind::Fade => "fade",
                            TransitionKind::DipToBlack => "dip_black",
                            TransitionKind::Slide => "slide",
                        };
                        (Some(key.to_string()), Some(tr.duration_ms))
                    } else {
                        (None, None)
                    };

                slots.push(SceneSlotSpec {
                    slot_key: format!("slot_{slot_index}"),
                    label: clip.name.clone(),
                    accepted_kinds,
                    z_order: video_z,
                    start_offset_ms,
                    duration_ms: Some(slot_duration_ms),
                    fit_mode,
                    crop,
                    blend_mode,
                    pos_x: base_transform.pan_x,
                    pos_y: base_transform.pan_y,
                    scale: base_transform.zoom,
                    rotation: base_transform.rotation_deg,
                    opacity: base_transform.opacity,
                    keyframes,
                    color_grade,
                    effects,
                    transition_in,
                    transition_duration_ms,
                });
                track_emitted_slot = true;
            }

            if track_emitted_slot {
                video_z += 1;
            }
        }

        if slots.is_empty() {
            return Err(CoreError::Preset(PresetError::InvalidSpec(format!(
                "No visible video clips overlap range [{start_ms}ms, {end_ms}ms]"
            ))));
        }

        let scene_color_grade = sequence
            .adjustment_clips
            .iter()
            .find(|adj| {
                adj.enabled
                    && adj.start_ms < end_ms
                    && adj.end_ms() > start_ms
                    && !is_color_adjustment_neutral(&adj.color_adjustment)
            })
            .map(|adj| color_adjustment_to_template(&adj.color_adjustment));

        let subtitle_default = sequence
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Subtitle && t.visible && !t.muted)
            .find_map(|t| {
                t.default_subtitle_style.as_ref().or_else(|| {
                    t.subtitle_cues
                        .iter()
                        .find(|cue| cue.start_ms < end_ms && cue.end_ms > start_ms)
                        .map(|cue| &cue.style)
                })
            })
            .map(subtitle_style_to_template);

        let preset = SceneCompositionPreset {
            id,
            name,
            description,
            is_builtin: false,
            tags,
            default_duration_ms: scene_duration_ms,
            slots,
            overlays: captured_overlays,
            scene_color_grade,
            subtitle_default,
        };

        self.save_scene_composition_preset(preset)
    }

    /// Instantiates ANY built-in or custom N-slot `SceneCompositionPreset` onto the project's
    /// timeline with swapped media assets in a single atomic Undo/Redo step.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_scene_composition_preset(
        &self,
        project_id: &str,
        preset_id_or_name: &str,
        media_asset_ids: &[String],
        insert_at_ms: u32,
        duration_ms: Option<u32>,
        apply_subtitle_default: bool,
        source: &str,
    ) -> Result<(TimelineSequence, ScenePresetApplicationOutcome), CoreError> {
        let preset = self
            .scene_preset_flows()
            .resolve_preset(preset_id_or_name)?;
        preset.validate()?;

        if media_asset_ids.is_empty() {
            return Err(CoreError::Preset(PresetError::InvalidSpec(
                "At least one media_asset_id is required to instantiate a scene composition preset"
                    .to_string(),
            )));
        }

        let snapshot = self.project_flows().get_project(project_id)?;
        let resolved_media =
            resolve_slot_media_list(&snapshot.document.media_pool, media_asset_ids)?;

        let scene_duration_ms = duration_ms.unwrap_or(preset.default_duration_ms).max(1);
        let scale_timing = preset.needs_proportional_time_scaling(scene_duration_ms);
        let time_scale = if scale_timing {
            f64::from(scene_duration_ms) / f64::from(preset.default_duration_ms.max(1))
        } else {
            1.0
        };
        let before = self.timeline_flows().get_timeline(project_id)?;
        let mut sequence = before.clone();

        // Sort distinct slot z_orders ascending and map each z_order onto its own non-overlapping
        // video track so slots can freely stack and overlap in exact z_order.
        let distinct_z_orders: BTreeSet<u32> = preset.slots.iter().map(|s| s.z_order).collect();
        let mut created_track_ids = Vec::new();
        let mut z_to_track_id: BTreeMap<u32, String> = BTreeMap::new();

        // Collect existing video track IDs in compositor bottom->top order
        let existing_video_tracks: Vec<String> = sequence
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .map(|t| t.id.clone())
            .collect();

        // Check whether existing video tracks already have clips overlapping our target window;
        // find the lowest clean base index or allocate fresh video tracks above occupied ones.
        let mut next_track_cursor = 0usize;
        for &z in &distinct_z_orders {
            let slots_at_z: Vec<&SceneSlotSpec> =
                preset.slots.iter().filter(|s| s.z_order == z).collect();
            let chosen_track_id = loop {
                if next_track_cursor < existing_video_tracks.len() {
                    let candidate_id = existing_video_tracks[next_track_cursor].clone();
                    next_track_cursor += 1;
                    let has_conflict = sequence
                        .tracks
                        .iter()
                        .find(|t| t.id == candidate_id)
                        .is_some_and(|track| {
                            slots_at_z.iter().any(|slot| {
                                let (resolved_offset, dur) = slot.resolve_timing(
                                    preset.default_duration_ms,
                                    scene_duration_ms,
                                    scale_timing,
                                );
                                let start = insert_at_ms.saturating_add(resolved_offset);
                                track.has_overlap(start, dur, None)
                            })
                        });
                    if !has_conflict {
                        break candidate_id;
                    }
                } else {
                    let new_id = sequence.allocate_video_track();
                    created_track_ids.push(new_id.clone());
                    break new_id;
                }
            };
            z_to_track_id.insert(z, chosen_track_id);
        }

        // Preserve original slot index for deterministic media_asset_ids binding while placing
        // clips cleanly in z_order ascending order.
        let mut indexed_slots: Vec<(usize, &SceneSlotSpec)> =
            preset.slots.iter().enumerate().collect();
        indexed_slots.sort_by_key(|(idx, slot)| (slot.z_order, slot.start_offset_ms, *idx));

        let mut created_clip_ids = Vec::with_capacity(indexed_slots.len());
        for (slot_idx, slot) in indexed_slots {
            let media = &resolved_media[slot_idx % resolved_media.len()];
            let track_id = z_to_track_id
                .get(&slot.z_order)
                .expect("z_order mapped to track");
            let clip_id = self.id_gen.next_id("scene_clip");
            let (resolved_offset_ms, clip_duration_ms) =
                slot.resolve_timing(preset.default_duration_ms, scene_duration_ms, scale_timing);
            let clip_start_ms = insert_at_ms.saturating_add(resolved_offset_ms);

            let (crop_x, crop_y, crop_width, crop_height, crop_fit_cover) = match &slot.crop {
                Some(mask) => (
                    mask.x,
                    mask.y,
                    mask.width,
                    mask.height,
                    Some(mask.fit_cover),
                ),
                None => (0.0, 0.0, 1.0, 1.0, None),
            };
            let fit_mode = match slot.fit_mode.as_deref().map(str::trim) {
                Some("cover") => Some(ClipFitMode::Cover),
                Some("contain") => Some(ClipFitMode::Contain),
                Some("auto") | None => crop_fit_cover.map(|cover| {
                    if cover {
                        ClipFitMode::Cover
                    } else {
                        ClipFitMode::Contain
                    }
                }),
                Some(other) => {
                    return Err(CoreError::Preset(PresetError::InvalidSpec(format!(
                        "Unsupported fit_mode '{other}' in slot '{}'",
                        slot.slot_key
                    ))));
                }
            };

            let transform = ClipTransform {
                crop_x,
                crop_y,
                crop_width,
                crop_height,
                zoom: slot.scale,
                pan_x: slot.pos_x,
                pan_y: slot.pos_y,
                rotation_deg: slot.rotation,
                opacity: slot.opacity,
            };

            let adjustment = slot
                .color_grade
                .as_ref()
                .map(template_to_color_adjustment)
                .unwrap_or_default();

            let keyframes = build_slot_keyframes(&clip_id, &slot.keyframes, clip_duration_ms)?;
            let effects = build_slot_effects(&clip_id, &slot.effects)?;

            let effective_tr_dur = slot.transition_duration_ms.map(|d| {
                let scaled = if scale_timing {
                    (f64::from(d) * time_scale).round() as u32
                } else {
                    d
                };
                scaled.clamp(1, clip_duration_ms)
            });
            let (transition_in, styled_transition) =
                build_slot_transition(&clip_id, slot.transition_in.as_deref(), effective_tr_dur)?;

            let clip = TimelineClip {
                id: clip_id.clone(),
                name: format!("{} ({})", slot.label, media.name),
                source_path: media.source_path.clone(),
                start_ms: clip_start_ms,
                duration_ms: clip_duration_ms,
                source_in_ms: 0,
                transform,
                adjustment,
                transition_in,
                keyframes,
                effects,
                volume_db: 0.0,
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
                fit_mode,
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            };

            if media.is_model3d {
                sequence.add_model3d_clip(
                    track_id,
                    clip,
                    ClipPlacementMode::Exact,
                    Model3dClipSpec::default(),
                )?;
            } else {
                sequence.place_clip(track_id, clip, ClipPlacementMode::Exact)?;
            }

            if let Some(ref blend_key) = slot.blend_mode {
                let mode = TimelineBlendMode::parse_key(&blend_key.trim().to_ascii_lowercase())?;
                sequence.set_clip_blend_mode(&clip_id, mode)?;
            }
            if let Some(styled) = styled_transition {
                sequence.set_styled_transition(styled)?;
            }

            created_clip_ids.push(clip_id);
        }

        // Generate declarative procedural overlay PNG (35mm film strip, cinema letterbox, split
        // dividers) and place it on a dedicated top video track strictly above all slot tracks.
        let overlay_asset_path = if !preset.overlays.is_empty() {
            let png_bytes =
                render_scene_overlays_png(sequence.width, sequence.height, &preset.overlays)?;
            let overlay_path = write_generated_overlay_png(
                snapshot.file_path.as_deref(),
                project_id,
                &preset.id,
                sequence.width,
                sequence.height,
                &png_bytes,
            )?;
            let overlay_track_id = sequence.allocate_video_track();
            created_track_ids.push(overlay_track_id.clone());

            let overlay_clip_id = self.id_gen.next_id("scene_overlay");
            let overlay_clip = TimelineClip {
                id: overlay_clip_id.clone(),
                name: format!("{} オーバーレイ", preset.name),
                source_path: overlay_path.clone(),
                start_ms: insert_at_ms,
                duration_ms: scene_duration_ms,
                source_in_ms: 0,
                transform: ClipTransform::default(),
                adjustment: ClipColorAdjustment::default(),
                transition_in: None,
                keyframes: Vec::new(),
                effects: Vec::new(),
                volume_db: 0.0,
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: true,
                fit_mode: Some(ClipFitMode::Contain),
                start_frame: None,
                duration_frames: None,
                source_in_frame: None,
            };
            sequence.place_clip(&overlay_track_id, overlay_clip, ClipPlacementMode::Exact)?;
            let overlay_meta: Vec<serde_json::Value> = preset
                .overlays
                .iter()
                .filter_map(|spec| serde_json::to_value(spec).ok())
                .collect();
            sequence.set_clip_scene_overlays(overlay_clip_id.clone(), overlay_meta);
            created_clip_ids.push(overlay_clip_id);
            Some(overlay_path)
        } else {
            None
        };

        // Scene-wide color adjustment clip spanning [insert_at_ms, insert_at_ms + scene_duration_ms]
        let adjustment_clip_id = if let Some(ref cg) = preset.scene_color_grade {
            let adj_id = self.id_gen.next_id("scene_adj");
            let mut adj = AdjustmentClip::new(
                adj_id.clone(),
                format!("{} 全体色調", preset.name),
                insert_at_ms,
                scene_duration_ms,
            );
            adj.color_adjustment = template_to_color_adjustment(cg);
            sequence.upsert_adjustment_clip(adj)?;
            Some(adj_id)
        } else {
            None
        };

        // Optional subtitle track default style from the scene preset
        let subtitle_default_applied = if apply_subtitle_default {
            if let Some(ref sub_tpl) = preset.subtitle_default {
                let style = template_to_subtitle_style(sub_tpl)?;
                sequence.set_subtitle_track_default_style(None, style, false)?;
                true
            } else {
                false
            }
        } else {
            false
        };

        sequence.touch();
        let after = self.timeline_flows().restore_timeline(sequence)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!("Scene composition preset '{}' applied", preset.id),
        )?;

        let outcome = ScenePresetApplicationOutcome {
            preset_id: preset.id,
            preset_name: preset.name,
            insert_at_ms,
            duration_ms: scene_duration_ms,
            created_clip_ids,
            created_track_ids,
            overlay_asset_path,
            adjustment_clip_id,
            subtitle_default_applied,
        };
        Ok((after, outcome))
    }

    /// Sets the subtitle track default design & position from ANY subtitle style preset
    /// (built-in or custom `CreativePreset`, or a `SceneCompositionPreset` carrying
    /// `subtitle_default`) and optionally batch-updates existing cues on that track.
    pub fn apply_subtitle_default_preset(
        &self,
        project_id: &str,
        preset_id_or_name: &str,
        track_id: Option<&str>,
        apply_to_existing_cues: bool,
        source: &str,
    ) -> Result<(TimelineSequence, SubtitleDefaultPresetOutcome), CoreError> {
        let (resolved_id, resolved_name, template) =
            self.resolve_subtitle_template_from_any_preset(preset_id_or_name)?;
        let style = template_to_subtitle_style(&template)?;

        let before = self.timeline_flows().get_timeline(project_id)?;
        let (after, resolved_track_id, updated_cue_count) =
            self.timeline_flows().set_subtitle_track_default_style(
                project_id,
                track_id,
                style.clone(),
                apply_to_existing_cues,
            )?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!(
                "Subtitle default preset '{resolved_id}' applied to track '{resolved_track_id}'"
            ),
        )?;

        let outcome = SubtitleDefaultPresetOutcome {
            preset_id: resolved_id,
            preset_name: resolved_name,
            track_id: resolved_track_id,
            updated_cue_count,
            style,
        };
        Ok((after, outcome))
    }

    fn resolve_subtitle_template_from_any_preset(
        &self,
        preset_id_or_name: &str,
    ) -> Result<(String, String, PresetSubtitleTemplate), CoreError> {
        if let Ok(preset) = self.preset_flows().resolve_preset(preset_id_or_name) {
            if let Some(sub) = preset.subtitle_style {
                return Ok((preset.id, preset.name, sub));
            }
            return Err(CoreError::Preset(PresetError::InvalidSpec(format!(
                "Preset '{}' does not contain a subtitle_style definition",
                preset.id
            ))));
        }

        if let Ok(scene_preset) = self.scene_preset_flows().resolve_preset(preset_id_or_name) {
            if let Some(sub) = scene_preset.subtitle_default {
                return Ok((scene_preset.id, scene_preset.name, sub));
            }
            return Err(CoreError::Preset(PresetError::InvalidSpec(format!(
                "Scene composition preset '{}' does not contain a subtitle_default style",
                scene_preset.id
            ))));
        }

        Err(CoreError::Preset(PresetError::NotFound(
            preset_id_or_name.to_string(),
        )))
    }
}

fn resolve_slot_media_list(
    media_pool: &[crate::features::project::domain::MediaAsset],
    media_asset_ids: &[String],
) -> Result<Vec<ResolvedSlotMedia>, CoreError> {
    let mut resolved = Vec::with_capacity(media_asset_ids.len());
    for raw_id in media_asset_ids {
        let trimmed = raw_id.trim();
        if trimmed.is_empty() {
            return Err(CoreError::Preset(PresetError::InvalidSpec(
                "media_asset_ids entries must not be empty".to_string(),
            )));
        }
        if let Some(asset) = media_pool.iter().find(|a| a.id == trimmed) {
            resolved.push(ResolvedSlotMedia {
                name: asset.name.clone(),
                source_path: asset.path.clone(),
                is_model3d: asset.kind == MediaAssetKind::Model3d || is_model3d_path(&asset.path),
            });
        } else if Path::new(trimmed).is_file() {
            let name = Path::new(trimmed)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Media")
                .to_string();
            resolved.push(ResolvedSlotMedia {
                name,
                source_path: trimmed.to_string(),
                is_model3d: is_model3d_path(trimmed),
            });
        } else {
            return Err(CoreError::Project(ProjectError::MediaAssetNotFound(
                trimmed.to_string(),
            )));
        }
    }
    Ok(resolved)
}

fn write_generated_overlay_png(
    project_file_path: Option<&str>,
    project_id: &str,
    preset_id: &str,
    width: u32,
    height: u32,
    png_bytes: &[u8],
) -> Result<String, CoreError> {
    let base_dir: PathBuf = match project_file_path
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .and_then(|p| Path::new(p).parent())
        .filter(|dir| !dir.as_os_str().is_empty())
    {
        Some(project_dir) => project_dir.join("assets").join("generated_overlays"),
        None => std::env::temp_dir()
            .join("shitateya_generated_overlays")
            .join(sanitize_file_token(project_id)),
    };

    fs::create_dir_all(&base_dir).map_err(|err| {
        CoreError::Preset(PresetError::Storage(format!(
            "Failed to create generated overlay directory '{}': {err}",
            base_dir.display()
        )))
    })?;

    let hash = fnv1a_64(png_bytes);
    let safe_id = sanitize_file_token(preset_id);
    let file_name = format!("{safe_id}_{width}x{height}_{hash:016x}.png");
    let target = base_dir.join(file_name);

    static OVERLAY_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
    const MAX_ATTEMPTS: usize = 1024;

    struct TempOverlayGuard {
        path: PathBuf,
        armed: bool,
    }

    impl Drop for TempOverlayGuard {
        fn drop(&mut self) {
            if self.armed {
                let _ = fs::remove_file(&self.path);
            }
        }
    }

    let pid = std::process::id();
    let (mut tmp_guard, mut file) = (|| {
        for _ in 0..MAX_ATTEMPTS {
            let seq = OVERLAY_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let candidate = base_dir.join(format!(".overlay_{hash:016x}_{pid}_{seq}.tmp"));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => {
                    return Ok((
                        TempOverlayGuard {
                            path: candidate,
                            armed: true,
                        },
                        file,
                    ));
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(CoreError::Preset(PresetError::Storage(format!(
                        "Failed to reserve temp overlay PNG '{}': {err}",
                        candidate.display()
                    ))));
                }
            }
        }
        Err(CoreError::Preset(PresetError::Storage(format!(
            "Exhausted attempts to reserve temp overlay PNG for '{}'",
            target.display()
        ))))
    })()?;

    file.write_all(png_bytes)
        .and_then(|()| file.flush())
        .map_err(|err| {
            CoreError::Preset(PresetError::Storage(format!(
                "Failed to write generated overlay PNG '{}': {err}",
                tmp_guard.path.display()
            )))
        })?;
    drop(file);

    fs::rename(&tmp_guard.path, &target).map_err(|err| {
        CoreError::Preset(PresetError::Storage(format!(
            "Failed to finalize generated overlay PNG '{}': {err}",
            target.display()
        )))
    })?;
    tmp_guard.armed = false;
    Ok(target.to_string_lossy().into_owned())
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn sanitize_file_token(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "scene".to_string()
    } else {
        cleaned
    }
}

fn is_legacy_generated_overlay_clip(clip: &TimelineClip) -> bool {
    clip.id.starts_with("scene_overlay")
        || clip.source_path.contains("generated_overlays")
        || clip.source_path.contains("shitateya_generated_overlays")
}

/// Captures keyframes for a slot from `[local_start_ms, local_end_ms]` of `clip`, clipping and
/// re-normalizing timestamps relative to `[0..slot_duration_ms]` when the clip is partially
/// trimmed so already-finished animations never replay from the start.
fn capture_clip_keyframes(
    clip: &TimelineClip,
    local_start_ms: u32,
    local_end_ms: u32,
    slot_duration_ms: u32,
    is_trimmed: bool,
) -> Vec<PresetKeyframeTemplate> {
    if clip.keyframes.is_empty() {
        return Vec::new();
    }
    if !is_trimmed {
        let clip_span_f = f64::from(clip.duration_ms.max(1));
        return clip
            .keyframes
            .iter()
            .map(|kf| PresetKeyframeTemplate {
                property: keyframe_property_key(kf.property).to_string(),
                normalized_time: (f64::from(kf.time_ms) / clip_span_f).clamp(0.0, 1.0),
                value: kf.value,
                curve: Some(easing_to_bezier(kf.easing)),
            })
            .collect();
    }

    let mut properties: Vec<KeyframeProperty> = Vec::new();
    for kf in &clip.keyframes {
        if !properties.contains(&kf.property) {
            properties.push(kf.property);
        }
    }

    let span_f = f64::from(slot_duration_ms.max(1));
    let mut captured = Vec::new();

    for prop in properties {
        let mut points: Vec<&KeyframeSpec> = clip
            .keyframes
            .iter()
            .filter(|kf| kf.property == prop)
            .collect();
        points.sort_by_key(|kf| kf.time_ms);

        let Some(start_val) = clip.evaluate_property(prop, local_start_ms) else {
            continue;
        };
        let Some(end_val) = clip.evaluate_property(prop, local_end_ms) else {
            continue;
        };

        let inside: Vec<&KeyframeSpec> = points
            .iter()
            .copied()
            .filter(|kf| kf.time_ms >= local_start_ms && kf.time_ms <= local_end_ms)
            .collect();

        let mut segment_points: Vec<(u32, f64, EasingKind)> = Vec::new();
        let has_exact_start = inside.iter().any(|kf| kf.time_ms == local_start_ms);
        if !has_exact_start {
            let start_easing = points
                .iter()
                .rev()
                .find(|kf| kf.time_ms < local_start_ms)
                .map_or(EasingKind::Linear, |kf| kf.easing);
            segment_points.push((0, start_val, start_easing));
        }

        for kf in &inside {
            let rel_t = kf.time_ms.saturating_sub(local_start_ms);
            if let Some(existing) = segment_points.iter_mut().find(|(t, _, _)| *t == rel_t) {
                existing.1 = kf.value;
                existing.2 = kf.easing;
            } else {
                segment_points.push((rel_t, kf.value, kf.easing));
            }
        }

        let has_exact_end = inside.iter().any(|kf| kf.time_ms == local_end_ms);
        if !has_exact_end {
            let last_val = segment_points.last().map_or(start_val, |(_, val, _)| *val);
            if (end_val - last_val).abs() > 1e-6 {
                let end_easing = segment_points
                    .last()
                    .map_or(EasingKind::Linear, |(_, _, e)| *e);
                segment_points.push((slot_duration_ms, end_val, end_easing));
            }
        }

        // If the property stayed constant throughout the trimmed window (e.g. an entrance
        // animation already completed before `local_start_ms`), omit redundant keyframes—its
        // settled value is already stored in the slot's base transform.
        let min_val = segment_points
            .iter()
            .map(|(_, v, _)| *v)
            .fold(f64::INFINITY, f64::min);
        let max_val = segment_points
            .iter()
            .map(|(_, v, _)| *v)
            .fold(f64::NEG_INFINITY, f64::max);
        if (max_val - min_val).abs() <= 1e-6 {
            continue;
        }

        let prop_key = keyframe_property_key(prop);
        for (rel_t, value, easing) in segment_points {
            captured.push(PresetKeyframeTemplate {
                property: prop_key.to_string(),
                normalized_time: (f64::from(rel_t) / span_f).clamp(0.0, 1.0),
                value,
                curve: Some(easing_to_bezier(easing)),
            });
        }
    }

    captured
}

struct SlotKeyframePoint {
    normalized_time: f64,
    time_ms: u32,
    value: f64,
    easing: EasingKind,
}

fn build_slot_keyframes(
    clip_id: &str,
    templates: &[PresetKeyframeTemplate],
    clip_duration_ms: u32,
) -> Result<Vec<KeyframeSpec>, CoreError> {
    // Group by property in first-seen order, sort by normalized_time, and deduplicate any
    // colliding integer `time_ms` (keeping the latest value) so ultra-short scaled clips
    // never receive duplicate timestamps on the same property.
    let mut property_order: Vec<KeyframeProperty> = Vec::new();
    let mut per_property: Vec<(KeyframeProperty, Vec<SlotKeyframePoint>)> = Vec::new();

    for kf in templates {
        let property = parse_keyframe_property(&kf.property).ok_or_else(|| {
            CoreError::Preset(PresetError::InvalidSpec(format!(
                "Unsupported keyframe property '{}' in scene slot",
                kf.property
            )))
        })?;
        let time_ms = ((kf.normalized_time * f64::from(clip_duration_ms)).round() as u32)
            .min(clip_duration_ms);
        let easing = kf.curve.map_or(EasingKind::EaseOut, bezier_to_easing);
        let point = SlotKeyframePoint {
            normalized_time: kf.normalized_time,
            time_ms,
            value: kf.value,
            easing,
        };
        if let Some(pos) = property_order.iter().position(|p| *p == property) {
            per_property[pos].1.push(point);
        } else {
            property_order.push(property);
            per_property.push((property, vec![point]));
        }
    }

    let mut specs = Vec::with_capacity(templates.len());
    for (property, mut items) in per_property {
        items.sort_by(|a, b| {
            a.normalized_time
                .partial_cmp(&b.normalized_time)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.time_ms.cmp(&b.time_ms))
        });
        let mut deduped: Vec<(u32, f64, EasingKind)> = Vec::with_capacity(items.len());
        for pt in items {
            if let Some(last) = deduped.last_mut().filter(|(t, _, _)| *t == pt.time_ms) {
                last.1 = pt.value;
                last.2 = pt.easing;
            } else {
                deduped.push((pt.time_ms, pt.value, pt.easing));
            }
        }
        for (time_ms, value, easing) in deduped {
            let idx = specs.len();
            let spec = KeyframeSpec {
                id: format!("{clip_id}_kf_{idx}"),
                property,
                time_ms,
                value,
                easing,
            };
            spec.validate()?;
            specs.push(spec);
        }
    }
    Ok(specs)
}

fn build_slot_effects(
    clip_id: &str,
    templates: &[PresetEffectTemplate],
) -> Result<Vec<EffectSpec>, CoreError> {
    let mut specs = Vec::with_capacity(templates.len());
    for (idx, eff) in templates.iter().enumerate() {
        let kind = parse_effect_kind(&eff.kind).ok_or_else(|| {
            CoreError::Preset(PresetError::InvalidSpec(format!(
                "Unsupported clip effect kind '{}' in scene slot",
                eff.kind
            )))
        })?;
        let spec = EffectSpec {
            id: format!("{clip_id}_fx_{idx}"),
            kind,
            enabled: eff.enabled,
            intensity: eff.intensity,
            color_hex: eff.color_hex.clone(),
            secondary: eff.secondary,
        };
        spec.validate()?;
        specs.push(spec);
    }
    Ok(specs)
}

fn build_slot_transition(
    clip_id: &str,
    transition_in: Option<&str>,
    transition_duration_ms: Option<u32>,
) -> Result<(Option<TransitionSpec>, Option<StyledTransitionSpec>), CoreError> {
    let Some(raw) = transition_in.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((None, None));
    };
    let duration_ms = transition_duration_ms.unwrap_or(500).clamp(1, 10_000);
    let norm = raw.to_ascii_lowercase();
    if norm == "fade" {
        return Ok((
            Some(TransitionSpec {
                kind: TransitionKind::Fade,
                duration_ms,
            }),
            None,
        ));
    }
    if norm == "slide" {
        return Ok((
            Some(TransitionSpec {
                kind: TransitionKind::Slide,
                duration_ms,
            }),
            None,
        ));
    }
    let style_key = PresetTransitionStyleKey::from_preset_id(&norm).ok_or_else(|| {
        CoreError::Preset(PresetError::InvalidSpec(format!(
            "Unsupported transition_in '{raw}' in scene slot"
        )))
    })?;
    let style = match style_key {
        PresetTransitionStyleKey::CrossDissolve => TransitionStyle::CrossDissolve,
        PresetTransitionStyleKey::DipBlack => TransitionStyle::DipBlack,
        PresetTransitionStyleKey::WhiteFlash => TransitionStyle::WhiteFlash,
        PresetTransitionStyleKey::WhipZoomIn => TransitionStyle::WhipZoomIn,
        PresetTransitionStyleKey::WhipZoomOut => TransitionStyle::WhipZoomOut,
        PresetTransitionStyleKey::Spin => TransitionStyle::Spin,
        PresetTransitionStyleKey::BlurDissolve => TransitionStyle::BlurDissolve,
        PresetTransitionStyleKey::LightLeak => TransitionStyle::LightLeak,
        PresetTransitionStyleKey::GlitchRgb => TransitionStyle::GlitchRgb,
        PresetTransitionStyleKey::FilmBurn => TransitionStyle::FilmBurn,
        PresetTransitionStyleKey::AngledWipe => TransitionStyle::AngledWipe,
    };
    Ok((
        None,
        Some(StyledTransitionSpec::new(clip_id, style, duration_ms)),
    ))
}

fn parse_keyframe_property(raw: &str) -> Option<KeyframeProperty> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pan_x" => Some(KeyframeProperty::PanX),
        "pan_y" => Some(KeyframeProperty::PanY),
        "zoom" => Some(KeyframeProperty::Zoom),
        "rotation" => Some(KeyframeProperty::Rotation),
        "opacity" => Some(KeyframeProperty::Opacity),
        "crop_x" => Some(KeyframeProperty::CropX),
        "crop_y" => Some(KeyframeProperty::CropY),
        "crop_width" => Some(KeyframeProperty::CropWidth),
        "crop_height" => Some(KeyframeProperty::CropHeight),
        "blur_radius" => Some(KeyframeProperty::BlurRadius),
        _ => None,
    }
}

fn keyframe_property_key(prop: KeyframeProperty) -> &'static str {
    match prop {
        KeyframeProperty::PanX => "pan_x",
        KeyframeProperty::PanY => "pan_y",
        KeyframeProperty::Zoom => "zoom",
        KeyframeProperty::Rotation => "rotation",
        KeyframeProperty::Opacity => "opacity",
        KeyframeProperty::CropX => "crop_x",
        KeyframeProperty::CropY => "crop_y",
        KeyframeProperty::CropWidth => "crop_width",
        KeyframeProperty::CropHeight => "crop_height",
        KeyframeProperty::BlurRadius => "blur_radius",
    }
}

fn parse_effect_kind(raw: &str) -> Option<EffectKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "gaussian_blur" => Some(EffectKind::GaussianBlur),
        "glow" => Some(EffectKind::Glow),
        "drop_shadow" => Some(EffectKind::DropShadow),
        "border" => Some(EffectKind::Border),
        "vignette" => Some(EffectKind::Vignette),
        "speed" => Some(EffectKind::Speed),
        "chroma_key" => Some(EffectKind::ChromaKey),
        _ => None,
    }
}

fn effect_kind_key(kind: EffectKind) -> &'static str {
    match kind {
        EffectKind::GaussianBlur => "gaussian_blur",
        EffectKind::Glow => "glow",
        EffectKind::DropShadow => "drop_shadow",
        EffectKind::Border => "border",
        EffectKind::Vignette => "vignette",
        EffectKind::Speed => "speed",
        EffectKind::ChromaKey => "chroma_key",
    }
}

fn timeline_blend_mode_key(mode: TimelineBlendMode) -> &'static str {
    match mode {
        TimelineBlendMode::Normal => "normal",
        TimelineBlendMode::Multiply => "multiply",
        TimelineBlendMode::Screen => "screen",
        TimelineBlendMode::Add => "add",
        TimelineBlendMode::Overlay => "overlay",
        TimelineBlendMode::Darken => "darken",
        TimelineBlendMode::Lighten => "lighten",
    }
}

fn bezier_to_easing(curve: CubicBezierCurve) -> EasingKind {
    if (curve.x1 - curve.y1).abs() < 1e-6 && (curve.x2 - curve.y2).abs() < 1e-6 {
        EasingKind::Linear
    } else if curve == CubicBezierCurve::EASE_IN {
        EasingKind::EaseIn
    } else if curve == CubicBezierCurve::EASE_OUT {
        EasingKind::EaseOut
    } else if curve == CubicBezierCurve::EASE_IN_OUT {
        EasingKind::EaseInOut
    } else {
        EasingKind::CubicBezier {
            x1: curve.x1.clamp(0.0, 1.0),
            y1: curve.y1.clamp(-2.5, 3.5),
            x2: curve.x2.clamp(0.0, 1.0),
            y2: curve.y2.clamp(-2.5, 3.5),
        }
    }
}

fn easing_to_bezier(easing: EasingKind) -> CubicBezierCurve {
    match easing {
        EasingKind::Linear => CubicBezierCurve::LINEAR,
        EasingKind::EaseIn => CubicBezierCurve::EASE_IN,
        EasingKind::EaseOut => CubicBezierCurve::EASE_OUT,
        EasingKind::EaseInOut => CubicBezierCurve::EASE_IN_OUT,
        EasingKind::Hold => CubicBezierCurve::LINEAR,
        EasingKind::CubicBezier { x1, y1, x2, y2 } => CubicBezierCurve::new(x1, y1, x2, y2),
    }
}

fn template_to_color_adjustment(cg: &PresetColorTemplate) -> ClipColorAdjustment {
    ClipColorAdjustment {
        exposure: cg.exposure,
        contrast: cg.contrast,
        highlights: cg.highlights,
        shadows: cg.shadows,
        saturation: cg.saturation,
        temperature: cg.temperature,
        tint: cg.tint,
    }
}

fn color_adjustment_to_template(adj: &ClipColorAdjustment) -> PresetColorTemplate {
    PresetColorTemplate {
        exposure: adj.exposure,
        contrast: adj.contrast,
        highlights: adj.highlights,
        shadows: adj.shadows,
        saturation: adj.saturation,
        temperature: adj.temperature,
        tint: adj.tint,
    }
}

fn is_color_adjustment_neutral(adj: &ClipColorAdjustment) -> bool {
    adj.exposure.abs() < 1e-4
        && adj.contrast.abs() < 1e-4
        && adj.highlights.abs() < 1e-4
        && adj.shadows.abs() < 1e-4
        && adj.saturation.abs() < 1e-4
        && adj.temperature.abs() < 1e-4
        && adj.tint.abs() < 1e-4
}

fn template_to_subtitle_style(tpl: &PresetSubtitleTemplate) -> Result<SubtitleStyle, CoreError> {
    let position = match tpl.position.trim().to_ascii_lowercase().as_str() {
        "top" => SubtitlePosition::Top,
        "center" => SubtitlePosition::Center,
        "bottom" => SubtitlePosition::Bottom,
        other => {
            return Err(CoreError::Timeline(TimelineError::InvalidSpec(format!(
                "Invalid subtitle position '{other}'"
            ))));
        }
    };
    let animation = match tpl.animation.trim().to_ascii_lowercase().as_str() {
        "" | "none" => SubtitleAnimation::None,
        "fade" => SubtitleAnimation::Fade,
        "slide_up" => SubtitleAnimation::SlideUp,
        "pop" => SubtitleAnimation::Pop,
        "typewriter" => SubtitleAnimation::Typewriter,
        other => {
            return Err(CoreError::Timeline(TimelineError::InvalidSpec(format!(
                "Invalid subtitle animation '{other}'"
            ))));
        }
    };
    let style = SubtitleStyle {
        font_family: tpl.font_family.clone(),
        font_size: tpl.font_size,
        font_weight: tpl.font_weight,
        color_hex: tpl.color_hex.clone(),
        outline_color_hex: tpl.outline_color_hex.clone(),
        outline_width: tpl.outline_width,
        background_hex: tpl.background_hex.clone(),
        background_opacity: tpl.background_opacity,
        position,
        offset_x: tpl.offset_x,
        offset_y: tpl.offset_y,
        letter_spacing: tpl.letter_spacing,
        animation,
        typewriter_reveal_ms: None,
    };
    style.validate()?;
    Ok(style)
}

fn subtitle_style_to_template(style: &SubtitleStyle) -> PresetSubtitleTemplate {
    let position = match style.position {
        SubtitlePosition::Top => "top",
        SubtitlePosition::Center => "center",
        SubtitlePosition::Bottom => "bottom",
    };
    let animation = match style.animation {
        SubtitleAnimation::None => "none",
        SubtitleAnimation::Fade => "fade",
        SubtitleAnimation::SlideUp => "slide_up",
        SubtitleAnimation::Pop => "pop",
        SubtitleAnimation::Typewriter => "typewriter",
    };
    PresetSubtitleTemplate {
        font_family: style.font_family.clone(),
        font_size: style.font_size,
        font_weight: style.font_weight,
        color_hex: style.color_hex.clone(),
        outline_color_hex: style.outline_color_hex.clone(),
        outline_width: style.outline_width,
        background_hex: style.background_hex.clone(),
        background_opacity: style.background_opacity,
        position: position.to_string(),
        offset_x: style.offset_x,
        offset_y: style.offset_y,
        letter_spacing: style.letter_spacing,
        animation: animation.to_string(),
    }
}
