use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use crate::features::timeline::application::ports::{
    AudioClipDecoderPort, BeatDetectionPort, MotionAnalyzerPort, SourceFrameRateProbePort,
    TimelineFrameRendererPort, TimelineRepositoryPort, VideoExporterPort,
};
use crate::features::timeline::domain::{
    build_reframed_sequence_for_variant, build_variant_output_filename, export_cues_to_srt,
    export_timeline_to_edl, export_timeline_to_fcpxml, import_cues_from_srt,
    import_edl_to_timeline, import_fcpxml_to_timeline, is_subtitle_track_renderable,
    merge_interchange_sequence, mix_audio_window, AdjustmentClip, AudioMixPlan, AudioMixPreset,
    AudioSplitEdit, BeatDetectionOptions, ClipAdvancedColorSpec, ClipAudioDspSpec,
    ClipColorAdjustment, ClipDepthPlaneSpec, ClipFitMode, ClipKeyerSpec, ClipMotionTrackSpec,
    ClipMotionTrackingSpec, ClipPlacementMode, ClipPresetPatch, ClipSceneSettingRefs,
    ClipStabilizationSpec, ClipTrackMatteSpec, ClipTransform, CompoundClipDefinition,
    CompoundClipImpactSummary, CompoundClipSelectionRef, CompoundInstanceMeta,
    CreateCompoundClipSpec, CustomLutEntry, DecodedClipAudio, DepthCameraSpec, DetectedBeats,
    DuckingRule, DuplicateCompoundIndependentSpec, EffectSpec, ExportedVideoVariantResult,
    FrameRateMode, GapPolicy, ImageSequenceClipSpec, InterchangeExportOptions,
    InterchangeExportResult, InterchangeImportOptions, InterchangeImportResult, InterchangeSummary,
    KaraokeSubtitleSpec, KeyframePatch, KeyframeSpec, Model3dClipMotionPatch, Model3dClipSpec,
    MotionTrackAnalysisOptions, NestedClipPatch, ParticleLayer, PlaceCompoundReferenceSpec,
    RenderedAudioChunk, RenderedTimelineFrame, SpeedRampSpec, StabilizationAnalysisOptions,
    StyledTransitionSpec, SubtitleCue, SubtitleStyle, TimelineBlendMode, TimelineClip,
    TimelineError, TimelineFrameSpec, TimelineInterchangeFormat, TimelineMarker,
    TimelineMarkerKind, TimelineRenderPlan, TimelineSequence, TimelineTrack, TrackKind,
    TransitionSpec, TrimPathOverlay, VideoEncodingSettings, VideoExportOutcome,
    VideoExportProgress, VideoExportSpec, VideoVariantTargetSpec, MAX_PREVIEW_CHUNK_FRAMES,
};

#[derive(Debug, Clone)]
pub struct BatchClipDraft {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub duration_ms: u32,
    pub source_in_ms: u32,
}

#[derive(Debug, Clone)]
pub struct TrackStatePatch {
    pub muted: Option<bool>,
    pub solo: Option<bool>,
    pub visible: Option<bool>,
    pub volume_db: Option<f64>,
}

pub struct TimelineFlows<'a> {
    repository: &'a dyn TimelineRepositoryPort,
    exporter: &'a dyn VideoExporterPort,
    frame_renderer: &'a dyn TimelineFrameRendererPort,
    frame_rate_probe: Option<&'a dyn SourceFrameRateProbePort>,
    audio_decoder: Option<&'a dyn AudioClipDecoderPort>,
}

impl<'a> TimelineFlows<'a> {
    pub fn new(
        repository: &'a dyn TimelineRepositoryPort,
        exporter: &'a dyn VideoExporterPort,
        frame_renderer: &'a dyn TimelineFrameRendererPort,
    ) -> Self {
        Self {
            repository,
            exporter,
            frame_renderer,
            frame_rate_probe: None,
            audio_decoder: None,
        }
    }

    /// 書き出しで「素材に合わせる」「コマを混ぜる」を使うために、素材のフレームレートを調べる手段をつなぐ。
    /// つながない場合、素材のフレームレートは不明として作品のフレームレートで書き出す。
    pub fn with_frame_rate_probe(mut self, probe: &'a dyn SourceFrameRateProbePort) -> Self {
        self.frame_rate_probe = Some(probe);
        self
    }

    /// 確認再生・書き出し共通の音声デコーダをつなぐ。
    pub fn with_audio_decoder(mut self, decoder: &'a dyn AudioClipDecoderPort) -> Self {
        self.audio_decoder = Some(decoder);
        self
    }

    pub fn initialize_timeline(
        &self,
        project_id: String,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        let sequence = TimelineSequence::default_studio_layout(project_id, width, height, fps);
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn get_timeline(&self, project_id: &str) -> Result<TimelineSequence, TimelineError> {
        self.repository.load(project_id)
    }

    /// Updates the resolution and FPS of an existing timeline sequence mid-edit.
    pub fn update_timeline_settings(
        &self,
        project_id: &str,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.update_settings(width, height, fps)
        })
    }

    /// Updates resolution, exact rational delivery FPS, and Drop-Frame mode mid-edit.
    pub fn update_timeline_settings_rational(
        &self,
        project_id: &str,
        width: u32,
        height: u32,
        rate: crate::features::timeline::domain::RationalFps,
        drop_frame: bool,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.update_settings_rational(width, height, rate, drop_frame)
        })
    }

    /// Sets or clears the original capture frame rate for a clip in a timeline sequence.
    pub fn set_clip_source_fps(
        &self,
        project_id: &str,
        clip_id: &str,
        rate: Option<crate::features::timeline::domain::RationalFps>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_source_fps(clip_id, rate)
        })
    }

    /// Replaces the stored timeline sequence after validating all clips, keyframes,
    /// effects, ducking rules, and subtitle cues.
    pub fn restore_timeline(
        &self,
        sequence: TimelineSequence,
    ) -> Result<TimelineSequence, TimelineError> {
        if sequence.width == 0 || sequence.height == 0 || sequence.fps == 0 {
            return Err(TimelineError::InvalidSpec(
                "Timeline dimensions and FPS must be positive".to_string(),
            ));
        }
        for track in &sequence.tracks {
            track.validate()?;
        }
        for rule in &sequence.ducking_rules {
            rule.validate()?;
        }
        for adjustment in &sequence.adjustment_clips {
            adjustment.validate()?;
        }
        for trim_path in &sequence.trim_paths {
            trim_path.validate()?;
        }
        for particle in &sequence.particle_layers {
            particle.validate()?;
        }
        if let Some(ref depth_camera) = sequence.depth_camera {
            depth_camera.validate()?;
        }
        for plane in sequence.clip_depth_planes.values() {
            plane.validate()?;
        }
        for split_edit in &sequence.audio_split_edits {
            split_edit.validate()?;
        }
        for ramp in &sequence.speed_ramps {
            ramp.validate()?;
        }
        for styled in &sequence.styled_transitions {
            styled.validate()?;
        }
        for marker in &sequence.markers {
            marker.validate()?;
        }
        for (clip_id, dsp) in &sequence.clip_audio_dsp {
            if let Some((_, clip)) = sequence.find_clip(clip_id) {
                dsp.validate(clip.duration_ms)?;
            } else {
                dsp.validate(u32::MAX)?;
            }
        }
        for spec in sequence.clip_model3d.values() {
            spec.validate()?;
        }
        for spec in sequence.clip_image_sequences.values() {
            spec.validate()?;
        }
        sequence.validate_compound_clips()?;
        sequence.validate_transform_hierarchy()?;
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn add_track(
        &self,
        project_id: &str,
        id: String,
        name: String,
        kind: TrackKind,
    ) -> Result<TimelineSequence, TimelineError> {
        if id.trim().is_empty() || name.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Track id and name must not be empty".to_string(),
            ));
        }
        self.mutate_timeline(project_id, |sequence| {
            if sequence.tracks.iter().any(|t| t.id == id) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Track id already exists: {id}"
                )));
            }
            sequence.tracks.push(TimelineTrack {
                id,
                name: name.trim().to_string(),
                kind,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                gain_db: 0.0,
                pan: 0.0,
                clips: Vec::new(),
                subtitle_cues: Vec::new(),
                default_fit_mode: None,
                default_subtitle_style: None,
            });
            Ok(())
        })
    }

    pub fn set_track_state(
        &self,
        project_id: &str,
        track_id: &str,
        patch: TrackStatePatch,
    ) -> Result<TimelineSequence, TimelineError> {
        if let Some(vol) = patch.volume_db {
            if !vol.is_finite() || !(-60.0..=24.0).contains(&vol) {
                return Err(TimelineError::InvalidSpec(
                    "Track volume_db must be finite and within [-60.0, 24.0]".to_string(),
                ));
            }
        }
        self.mutate_timeline(project_id, |sequence| {
            let track = sequence
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
            if let Some(muted) = patch.muted {
                track.muted = muted;
            }
            if let Some(solo) = patch.solo {
                track.solo = solo;
            }
            if let Some(visible) = patch.visible {
                track.visible = visible;
            }
            if let Some(volume_db) = patch.volume_db {
                track.volume_db = volume_db;
            }
            Ok(())
        })
    }

    /// Updates track-level audio mixer gain (dB) and stereo pan (`-1.0..=1.0`),
    /// enforcing domain invariants and persisting the bumped timeline revision.
    pub fn set_track_audio_mix(
        &self,
        project_id: &str,
        track_id: &str,
        gain_db: f64,
        pan: f64,
    ) -> Result<TimelineSequence, TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        sequence.set_track_audio_mix(track_id, gain_db, pan)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    /// Updates clip-level audio gain (dB) and fade-in / fade-out durations (ms),
    /// validating gain range and fade window bounds before persisting the new revision.
    pub fn set_clip_audio_mix(
        &self,
        project_id: &str,
        clip_id: &str,
        audio_gain_db: f64,
        fade_in_ms: u32,
        fade_out_ms: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        sequence.set_clip_audio_mix(clip_id, audio_gain_db, fade_in_ms, fade_out_ms)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    /// Updates clip-level audio DSP & volume automation (`volume_keyframes`, 3-band EQ + HPF,
    /// compressor + brickwall limiter, noise reduction, and equal-power crossfades).
    pub fn set_clip_audio_dsp(
        &self,
        project_id: &str,
        clip_id: &str,
        dsp: ClipAudioDspSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        sequence.set_clip_audio_dsp(clip_id, dsp)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    /// Atomically updates clip-level audio gain/fades and optional DSP specification in one revision.
    pub fn set_clip_audio_mix_with_dsp(
        &self,
        project_id: &str,
        clip_id: &str,
        audio_gain_db: f64,
        fade_in_ms: u32,
        fade_out_ms: u32,
        dsp: Option<ClipAudioDspSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        sequence.set_clip_audio_mix(clip_id, audio_gain_db, fade_in_ms, fade_out_ms)?;
        if let Some(dsp) = dsp {
            sequence.set_clip_audio_dsp(clip_id, dsp)?;
        }
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    /// Sets the compositing blend mode of one video clip.
    pub fn set_clip_blend_mode(
        &self,
        project_id: &str,
        clip_id: &str,
        blend_mode: TimelineBlendMode,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_blend_mode(clip_id, blend_mode)
        })
    }

    /// Sets the anchor point (pivot) of one video clip.
    pub fn set_clip_anchor(
        &self,
        project_id: &str,
        clip_id: &str,
        anchor_x: f64,
        anchor_y: f64,
        preserve_visual_position: bool,
        at_time_ms: Option<u32>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_anchor(
                clip_id,
                anchor_x,
                anchor_y,
                preserve_visual_position,
                at_time_ms,
            )
        })
    }

    /// Assigns or clears the parent clip of one video clip, rejecting cycles with a Japanese reason.
    pub fn set_clip_parent(
        &self,
        project_id: &str,
        clip_id: &str,
        parent_clip_id: Option<String>,
        preserve_visual_pose: bool,
        at_time_ms: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_parent(clip_id, parent_clip_id, preserve_visual_pose, at_time_ms)
        })
    }

    /// Detaches a clip from its parent while preserving its exact on-screen pose at `at_time_ms`.
    pub fn unparent_clip_preserving_pose(
        &self,
        project_id: &str,
        clip_id: &str,
        at_time_ms: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.unparent_clip_preserving_pose(clip_id, at_time_ms)
        })
    }

    /// Chooses cover/contain for one clip (`None` = defer to the track and automatic rules).
    pub fn set_clip_fit_mode(
        &self,
        project_id: &str,
        clip_id: &str,
        fit_mode: Option<ClipFitMode>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_fit_mode(clip_id, fit_mode)
        })
    }

    /// Chooses the default cover/contain for a video track (`None` = automatic rules).
    pub fn set_track_default_fit_mode(
        &self,
        project_id: &str,
        track_id: &str,
        fit_mode: Option<ClipFitMode>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_track_default_fit_mode(track_id, fit_mode)
        })
    }

    /// Silences or restores only the sound of a clip (picture, gain and fades stay).
    pub fn set_clip_muted(
        &self,
        project_id: &str,
        clip_id: &str,
        muted: bool,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_muted(clip_id, muted)
        })
    }

    pub fn add_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
        placement_mode: ClipPlacementMode,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.place_clip(track_id, clip, placement_mode)?;
            Ok(())
        })
    }

    pub fn add_model3d_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
        placement_mode: ClipPlacementMode,
        spec: Model3dClipSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.add_model3d_clip(track_id, clip, placement_mode, spec)
        })
    }

    pub fn set_clip_model3d(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Model3dClipSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_model3d(clip_id, spec)
        })
    }

    pub fn update_clip_model3d_motion(
        &self,
        project_id: &str,
        clip_id: &str,
        patch: Model3dClipMotionPatch,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.update_clip_model3d_motion(clip_id, patch)
        })
    }

    pub fn append_clips_batch(
        &self,
        project_id: &str,
        track_id: &str,
        drafts: Vec<BatchClipDraft>,
        placement_mode: ClipPlacementMode,
        start_ms: Option<u32>,
    ) -> Result<TimelineSequence, TimelineError> {
        if drafts.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "At least one media clip is required".to_string(),
            ));
        }
        self.mutate_timeline(project_id, |sequence| {
            let initial_cursor = match placement_mode {
                ClipPlacementMode::Append => {
                    let tail = sequence
                        .tracks
                        .iter()
                        .find(|t| t.id == track_id)
                        .map(TimelineTrack::tail_ms)
                        .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
                    start_ms.map_or(tail, |requested| requested.max(tail))
                }
                ClipPlacementMode::Overlay | ClipPlacementMode::Exact => start_ms.unwrap_or(0),
            };

            let mut cursor = initial_cursor;
            for draft in drafts {
                let clip_start = match placement_mode {
                    ClipPlacementMode::Append => cursor,
                    ClipPlacementMode::Overlay | ClipPlacementMode::Exact => initial_cursor,
                };
                let duration_ms = draft.duration_ms;
                let clip = TimelineClip {
                    id: draft.id,
                    name: draft.name,
                    source_path: draft.source_path,
                    start_ms: clip_start,
                    duration_ms,
                    source_in_ms: draft.source_in_ms,
                    transform: ClipTransform::default(),
                    adjustment: ClipColorAdjustment::default(),
                    transition_in: None,
                    keyframes: Vec::new(),
                    effects: Vec::new(),
                    volume_db: 0.0,
                    audio_gain_db: 0.0,
                    fade_in_ms: 0,
                    fade_out_ms: 0,
                    muted: false,
                    fit_mode: None,
                    start_frame: None,
                    duration_frames: None,
                    source_in_frame: None,
                };
                sequence.place_clip(track_id, clip, placement_mode)?;
                if placement_mode == ClipPlacementMode::Append {
                    cursor = cursor.saturating_add(duration_ms);
                }
            }
            Ok(())
        })
    }

    pub fn move_clip(
        &self,
        project_id: &str,
        from_track_id: &str,
        clip_id: &str,
        to_track_id: &str,
        target_start_ms: u32,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.move_clip(from_track_id, clip_id, to_track_id, target_start_ms)
        })
    }

    pub fn move_clip_with_frame(
        &self,
        project_id: &str,
        from_track_id: &str,
        clip_id: &str,
        to_track_id: &str,
        target_start_ms: u32,
        target_start_frame: Option<u64>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.move_clip_with_frame(
                from_track_id,
                clip_id,
                to_track_id,
                target_start_ms,
                target_start_frame,
            )
        })
    }

    pub fn trim_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        start_ms: Option<u32>,
        duration_ms: Option<u32>,
        source_in_ms: Option<u32>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.trim_clip(track_id, clip_id, start_ms, duration_ms, source_in_ms)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn trim_clip_with_frames(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        start_ms: Option<u32>,
        duration_ms: Option<u32>,
        source_in_ms: Option<u32>,
        start_frame: Option<u64>,
        duration_frames: Option<u64>,
        source_in_frame: Option<u64>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.trim_clip_with_frames(
                track_id,
                clip_id,
                start_ms,
                duration_ms,
                source_in_ms,
                start_frame,
                duration_frames,
                source_in_frame,
            )
        })
    }

    pub fn split_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        split_at_ms: u32,
        right_clip_id: Option<String>,
    ) -> Result<(TimelineSequence, String), TimelineError> {
        let mut created_id = String::new();
        let sequence = self.mutate_timeline(project_id, |sequence| {
            created_id = sequence.split_clip(track_id, clip_id, split_at_ms, right_clip_id)?;
            Ok(())
        })?;
        Ok((sequence, created_id))
    }

    pub fn remove_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_clip(track_id, clip_id)
        })
    }

    pub fn update_clip_transform(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transform: ClipTransform,
    ) -> Result<TimelineSequence, TimelineError> {
        transform.validate()?;
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            clip.transform = transform;
            Ok(())
        })
    }

    pub fn update_clip_adjustment(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        adjustment: ClipColorAdjustment,
    ) -> Result<TimelineSequence, TimelineError> {
        adjustment.validate()?;
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            clip.adjustment = adjustment;
            Ok(())
        })
    }

    pub fn set_transition(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transition: Option<TransitionSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        if let Some(ref tr) = transition {
            tr.validate()?;
        }
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            clip.transition_in = transition;
            Ok(())
        })
    }

    pub fn upsert_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe: KeyframeSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        keyframe.validate()?;
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            if let Some(existing) = clip.keyframes.iter_mut().find(|kf| kf.id == keyframe.id) {
                *existing = keyframe;
            } else {
                clip.keyframes.push(keyframe);
            }
            clip.keyframes.sort_by_key(|kf| kf.time_ms);
            Ok(())
        })
    }

    /// Updates an existing keyframe's timestamp, value, and/or easing in place without deleting it.
    pub fn update_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe_id: &str,
        patch: KeyframePatch,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.update_clip_keyframe(track_id, clip_id, keyframe_id, patch)
        })
    }

    pub fn remove_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            let before = clip.keyframes.len();
            clip.keyframes.retain(|kf| kf.id != keyframe_id);
            if clip.keyframes.len() == before {
                return Err(TimelineError::KeyframeNotFound(keyframe_id.to_string()));
            }
            Ok(())
        })
    }

    /// Applies a decomposed preset patch to one video clip in a single atomic revision.
    pub fn apply_clip_preset_patch(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        patch: ClipPresetPatch,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.apply_clip_preset_patch(track_id, clip_id, patch)
        })
    }

    pub fn add_clip_effect(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        effect: EffectSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        effect.validate()?;
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            if let Some(existing) = clip.effects.iter_mut().find(|e| e.id == effect.id) {
                *existing = effect;
            } else {
                clip.effects.push(effect);
            }
            Ok(())
        })
    }

    pub fn remove_clip_effect(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        effect_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            let clip = find_clip_mut(sequence, track_id, clip_id)?;
            let before = clip.effects.len();
            clip.effects.retain(|e| e.id != effect_id);
            if clip.effects.len() == before {
                return Err(TimelineError::EffectNotFound(effect_id.to_string()));
            }
            Ok(())
        })
    }

    pub fn upsert_ducking_rule(
        &self,
        project_id: &str,
        rule: DuckingRule,
    ) -> Result<TimelineSequence, TimelineError> {
        rule.validate()?;
        self.mutate_timeline(project_id, |sequence| {
            let has_trigger = sequence
                .tracks
                .iter()
                .any(|t| t.id == rule.trigger_track_id);
            let has_target = sequence.tracks.iter().any(|t| t.id == rule.target_track_id);
            if !has_trigger {
                return Err(TimelineError::TrackNotFound(rule.trigger_track_id));
            }
            if !has_target {
                return Err(TimelineError::TrackNotFound(rule.target_track_id));
            }
            if let Some(existing) = sequence.ducking_rules.iter_mut().find(|r| r.id == rule.id) {
                *existing = rule;
            } else {
                sequence.ducking_rules.push(rule);
            }
            Ok(())
        })
    }

    pub fn set_audio_mix_preset(
        &self,
        project_id: &str,
        preset: AudioMixPreset,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.active_mix_preset = preset;
            Ok(())
        })
    }

    pub fn upsert_subtitle_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue: SubtitleCue,
    ) -> Result<TimelineSequence, TimelineError> {
        cue.validate()?;
        self.mutate_timeline(project_id, |sequence| {
            let track = sequence
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
            if track.kind != TrackKind::Subtitle {
                return Err(TimelineError::InvalidSpec(format!(
                    "Track {track_id} is not a subtitle track"
                )));
            }
            if let Some(existing) = track.subtitle_cues.iter_mut().find(|c| c.id == cue.id) {
                *existing = cue;
            } else {
                track.subtitle_cues.push(cue);
            }
            track.subtitle_cues.sort_by_key(|c| (c.start_ms, c.end_ms));
            Ok(())
        })
    }

    pub fn remove_subtitle_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            let track = sequence
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
            if track.kind != TrackKind::Subtitle {
                return Err(TimelineError::InvalidSpec(format!(
                    "Track {track_id} is not a subtitle track"
                )));
            }
            let before = track.subtitle_cues.len();
            track.subtitle_cues.retain(|c| c.id != cue_id);
            if track.subtitle_cues.len() == before {
                return Err(TimelineError::SubtitleCueNotFound(cue_id.to_string()));
            }
            Ok(())
        })
    }

    pub fn import_subtitles_srt(
        &self,
        project_id: &str,
        track_id: &str,
        raw_srt: &str,
        replace_existing: bool,
    ) -> Result<TimelineSequence, TimelineError> {
        let cues = import_cues_from_srt(raw_srt)?;
        self.mutate_timeline(project_id, |sequence| {
            let track = sequence
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
            if track.kind != TrackKind::Subtitle {
                return Err(TimelineError::InvalidSpec(format!(
                    "Track {track_id} is not a subtitle track"
                )));
            }
            let mut cues = cues;
            if let Some(ref default_style) = track.default_subtitle_style {
                for cue in &mut cues {
                    cue.style = default_style.clone();
                }
            }
            if replace_existing {
                track.subtitle_cues = cues;
            } else {
                for cue in cues {
                    if let Some(existing) = track.subtitle_cues.iter_mut().find(|c| c.id == cue.id)
                    {
                        *existing = cue;
                    } else {
                        track.subtitle_cues.push(cue);
                    }
                }
                track.subtitle_cues.sort_by_key(|c| (c.start_ms, c.end_ms));
            }
            Ok(())
        })
    }

    pub fn set_subtitle_track_default_style(
        &self,
        project_id: &str,
        track_id: Option<&str>,
        style: SubtitleStyle,
        apply_to_existing_cues: bool,
    ) -> Result<(TimelineSequence, String, usize), TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        let (resolved_track_id, updated_cues) =
            sequence.set_subtitle_track_default_style(track_id, style, apply_to_existing_cues)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, resolved_track_id, updated_cues))
    }

    pub fn export_subtitles_srt(
        &self,
        project_id: &str,
        track_id: Option<&str>,
    ) -> Result<String, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        let cues: Vec<SubtitleCue> = match track_id {
            Some(tid) => {
                let track = sequence
                    .tracks
                    .iter()
                    .find(|t| t.id == tid)
                    .ok_or_else(|| TimelineError::TrackNotFound(tid.to_string()))?;
                if track.kind != TrackKind::Subtitle {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Track {tid} is not a subtitle track"
                    )));
                }
                track.subtitle_cues.clone()
            }
            None => sequence
                .tracks
                .iter()
                .filter(|t| is_subtitle_track_renderable(t))
                .flat_map(|t| t.subtitle_cues.iter().cloned())
                .collect(),
        };
        Ok(export_cues_to_srt(&cues))
    }

    pub fn export_timeline_interchange(
        &self,
        project_id: &str,
        format: TimelineInterchangeFormat,
        options: &InterchangeExportOptions,
    ) -> Result<InterchangeExportResult, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        match format {
            TimelineInterchangeFormat::Edl => export_timeline_to_edl(&sequence, options),
            TimelineInterchangeFormat::Fcpxml => export_timeline_to_fcpxml(&sequence, options),
        }
    }

    pub fn import_timeline_interchange(
        &self,
        project_id: &str,
        format: TimelineInterchangeFormat,
        content: &str,
        options: &InterchangeImportOptions,
    ) -> Result<InterchangeImportResult, TimelineError> {
        let mut current = self.repository.load(project_id)?;
        let parsed = match format {
            TimelineInterchangeFormat::Edl => {
                import_edl_to_timeline(content, project_id, current.width, current.height, options)?
            }
            TimelineInterchangeFormat::Fcpxml => import_fcpxml_to_timeline(
                content,
                project_id,
                current.width,
                current.height,
                options,
            )?,
        };
        if !options.replace_existing {
            // Always validate fps/DF compatibility before checking for empty no-op.
            let target_rate = current.rational_fps();
            let incoming_rate = parsed.sequence.rational_fps();
            if target_rate != incoming_rate {
                return Err(TimelineError::InvalidSpec(format!(
                    "追記先のフレームレート ({}) と取り込みデータ ({}) が一致しません（全置換には replace_existing: true を指定してください）",
                    target_rate.display_label(),
                    incoming_rate.display_label()
                )));
            }
            if current.drop_frame_timecode != parsed.sequence.drop_frame_timecode {
                return Err(TimelineError::InvalidSpec(
                    "追記先のドロップフレーム設定と取り込みデータが一致しません（全置換には replace_existing: true を指定してください）"
                        .to_string(),
                ));
            }
            let has_new_tracks = parsed
                .sequence
                .tracks
                .iter()
                .any(|inc| !current.tracks.iter().any(|cur| cur.id == inc.id));
            let is_empty_import = !has_new_tracks
                && parsed.sequence.markers.is_empty()
                && parsed.summary.clip_count == 0;
            if is_empty_import {
                let mut warnings = parsed.summary.warnings;
                if warnings.is_empty() {
                    warnings.push(
                        "取り込み対象が 0 件のため既存タイムラインを変更しませんでした".to_string(),
                    );
                }
                let summary = InterchangeSummary {
                    warnings,
                    ..parsed.summary
                };
                return Ok(InterchangeImportResult {
                    sequence: current,
                    summary,
                });
            }
            let summary = merge_interchange_sequence(&mut current, parsed)?;
            current.touch();
            self.repository.save(current.clone())?;
            Ok(InterchangeImportResult {
                sequence: current,
                summary,
            })
        } else {
            let mut next = parsed.sequence;
            next.revision = current.revision.saturating_add(1);
            self.repository.save(next.clone())?;
            Ok(InterchangeImportResult {
                sequence: next,
                summary: parsed.summary,
            })
        }
    }

    pub fn render_timeline_frame(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
        background_hex: String,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        let spec = sequence.build_frame_spec(time_ms, max_width, background_hex);
        self.frame_renderer.render_frame(&spec)
    }

    pub fn build_timeline_frame_spec(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
        background_hex: String,
    ) -> Result<TimelineFrameSpec, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        Ok(sequence.build_frame_spec(time_ms, max_width, background_hex))
    }

    pub fn build_timeline_frame_spec_at_index(
        &self,
        project_id: &str,
        frame_index: u64,
        max_width: Option<u32>,
        background_hex: String,
    ) -> Result<TimelineFrameSpec, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        Ok(sequence.build_frame_spec_at_frame(frame_index, max_width, background_hex))
    }

    pub fn render_timeline_frame_at_index(
        &self,
        project_id: &str,
        frame_index: u64,
        max_width: Option<u32>,
        background_hex: String,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        let spec = sequence.build_frame_spec_at_frame(frame_index, max_width, background_hex);
        self.frame_renderer.render_frame(&spec)
    }

    /// Renders a single non-destructively reframed preview frame for `target` without
    /// modifying the stored project timeline.
    pub fn render_timeline_frame_variant(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
        background_hex: String,
        target: &VideoVariantTargetSpec,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        target.validate()?;
        let sequence = self.repository.load(project_id)?;
        let reframed = build_reframed_sequence_for_variant(&sequence, target);
        let spec = reframed.build_frame_spec(time_ms, max_width, background_hex);
        self.frame_renderer.render_frame(&spec)
    }

    /// Builds the pure `AudioMixPlan` shared by preview playback and video export.
    /// Defaults to `sequence.active_mix_preset` when `mix_preset` is `None`.
    pub fn build_audio_mix_plan(
        &self,
        project_id: &str,
        mix_preset: Option<AudioMixPreset>,
    ) -> Result<AudioMixPlan, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        let preset = mix_preset.unwrap_or(sequence.active_mix_preset);
        Ok(AudioMixPlan::from_sequence(&sequence, preset))
    }

    /// Renders a 48 kHz stereo `f32` PCM chunk starting at `start_frame` through the
    /// unified audio engine. Used by both preview chunk streaming (`strict = false`)
    /// and pre-encode export verification (`strict = true`).
    pub fn render_audio_chunk(
        &self,
        project_id: &str,
        start_frame: u64,
        frame_count: usize,
        mix_preset: Option<AudioMixPreset>,
        strict: bool,
    ) -> Result<RenderedAudioChunk, TimelineError> {
        let plan = self.build_audio_mix_plan(project_id, mix_preset)?;
        let clamped_frames = frame_count.min(MAX_PREVIEW_CHUNK_FRAMES);
        let mut decoded_clips: HashMap<String, Arc<DecodedClipAudio>> = HashMap::new();
        if let Some(decoder) = self.audio_decoder {
            for clip in plan.clips_overlapping_window(start_frame, clamped_frames) {
                if decoded_clips.contains_key(&clip.clip_id) {
                    continue;
                }
                let pcm = decoder.decode_clip_pcm(clip, strict)?;
                decoded_clips.insert(clip.clip_id.clone(), pcm);
            }
        }
        Ok(mix_audio_window(
            &plan,
            &decoded_clips,
            start_frame,
            clamped_frames,
        ))
    }

    /// Renders the full pre-encode export audio stream (`[0, total_frames)`) through
    /// the exact same unified Rust audio engine that feeds video export and preview.
    pub fn render_export_audio_pcm(
        &self,
        project_id: &str,
        mix_preset: AudioMixPreset,
    ) -> Result<RenderedAudioChunk, TimelineError> {
        let plan = self.build_audio_mix_plan(project_id, Some(mix_preset))?;
        let total_frames = plan.total_frames() as usize;
        let mut decoded_clips: HashMap<String, Arc<DecodedClipAudio>> = HashMap::new();
        if let Some(decoder) = self.audio_decoder {
            for clip in plan.clips_overlapping_window(0, total_frames) {
                if decoded_clips.contains_key(&clip.clip_id) {
                    continue;
                }
                let pcm = decoder.decode_clip_pcm(clip, true)?;
                decoded_clips.insert(clip.clip_id.clone(), pcm);
            }
        }
        Ok(mix_audio_window(&plan, &decoded_clips, 0, total_frames))
    }

    pub fn plan_video_export(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
    ) -> Result<TimelineRenderPlan, TimelineError> {
        self.plan_video_export_with_background(project_id, spec, None)
    }

    pub fn plan_video_export_with_background(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        background_hex: Option<&str>,
    ) -> Result<TimelineRenderPlan, TimelineError> {
        spec.validate()?;
        let sequence = self.repository.load(project_id)?;
        sequence.build_render_plan_in_range(spec, None, None, background_hex)
    }

    /// 既定の仕上げ（SNS 投稿向けの高画質・作品のフレームレート・音はミックスどおり）で書き出す。
    pub fn export_video(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
    ) -> Result<VideoExportOutcome, TimelineError> {
        self.export_video_with_encoding(project_id, spec, &VideoEncodingSettings::default(), None)
    }

    /// 書き出しの仕上げの指定（画質・書き出し速度・目標ビットレート・コマ数の扱い・音の大きさ）を付けて書き出す。
    ///
    /// 1. 指定と書き出し先を検査する（不正なら何も書き出さない）。
    /// 2. 作品の合成の計画を組み、コマ数の扱いが作品どおりでなければ動画素材の平均フレームレートを調べる。
    /// 3. 指定と素材から、合成するフレームレートと書き出すフレームレートを決める。
    /// 4. 合成するフレームレートが作品と違えば、その値で計画を組み直す。
    /// 5. 決めた仕上げで書き出す。指定は作品には保存しない。
    pub fn export_video_with_encoding(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        settings: &VideoEncodingSettings,
        background_hex: Option<&str>,
    ) -> Result<VideoExportOutcome, TimelineError> {
        let mut noop = |_progress: VideoExportProgress| {};
        self.export_video_with_encoding_and_progress(
            project_id,
            spec,
            settings,
            background_hex,
            &mut noop,
        )
    }

    /// 書き出しの仕上げの指定（画質・I/O 範囲・コマ数の扱い・音の大きさ）を付けて書き出し、
    /// 単調増加する進捗（0%〜100%）をコールバックへ通知する。
    pub fn export_video_with_encoding_and_progress(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        settings: &VideoEncodingSettings,
        background_hex: Option<&str>,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        spec.validate()?;
        settings.validate()?;
        let sequence = self.repository.load(project_id)?;
        self.export_sequence_with_encoding_and_progress(
            &sequence,
            spec,
            settings,
            background_hex,
            on_progress,
        )
    }

    /// 非破壊リフレームを適用した単一ターゲット（任意縦横比・収め方・字幕安全圏調整）を書き出す。
    pub fn export_video_reframed_with_encoding_and_progress(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        target: &VideoVariantTargetSpec,
        settings: &VideoEncodingSettings,
        background_hex: Option<&str>,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        spec.validate()?;
        target.validate()?;
        settings.validate()?;
        let sequence = self.repository.load(project_id)?;
        let reframed = build_reframed_sequence_for_variant(&sequence, target);
        let reframed_spec = VideoExportSpec {
            width: reframed.width,
            height: reframed.height,
            ..spec.clone()
        };
        self.export_sequence_with_encoding_and_progress(
            &reframed,
            &reframed_spec,
            settings,
            background_hex,
            on_progress,
        )
    }

    /// 元のタイムラインを一切変更せず、複数の縦横比ターゲット（16:9 / 9:16 / 1:1 / 4:5 等）へ
    /// 非破壊リフレームしながら MP4 を一括書き出しする。
    #[allow(clippy::too_many_arguments)]
    pub fn export_video_variants_with_progress(
        &self,
        project_id: &str,
        output_dir: &str,
        base_name: &str,
        fps: u32,
        mix_preset: AudioMixPreset,
        include_subtitles: bool,
        variants: &[VideoVariantTargetSpec],
        settings: &VideoEncodingSettings,
        background_hex: Option<&str>,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<Vec<ExportedVideoVariantResult>, TimelineError> {
        if output_dir.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Output directory for multi-aspect export must not be empty".to_string(),
            ));
        }
        if variants.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "At least one aspect variant must be selected for multi-aspect export".to_string(),
            ));
        }
        if fps == 0 {
            return Err(TimelineError::InvalidSpec(
                "Video export FPS must be positive".to_string(),
            ));
        }
        settings.validate()?;
        for variant in variants {
            variant.validate()?;
        }

        // Read-only load: the stored sequence is never mutated or saved back.
        let source_sequence = self.repository.load(project_id)?;
        let total = variants.len();
        let mut results = Vec::with_capacity(total);

        for (index, variant) in variants.iter().enumerate() {
            let reframed = build_reframed_sequence_for_variant(&source_sequence, variant);
            let filename = build_variant_output_filename(base_name, &variant.output_suffix);
            let output_path = Path::new(output_dir.trim())
                .join(filename)
                .to_string_lossy()
                .to_string();

            let spec = VideoExportSpec {
                output_path,
                width: reframed.width,
                height: reframed.height,
                fps,
                mix_preset,
                include_subtitles,
            };

            let label = variant.label.clone();
            let mut variant_progress = |p: VideoExportProgress| {
                let scaled = ((index * 100) + usize::from(p.percent)) / total.max(1);
                let overall_percent = u8::try_from(scaled.min(100)).unwrap_or(100);
                on_progress(VideoExportProgress {
                    percent: overall_percent,
                    stage: format!("[{}/{}] {} — {}", index + 1, total, label, p.stage),
                    eta_seconds: p.eta_seconds,
                    out_time_ms: p.out_time_ms,
                    total_duration_ms: p.total_duration_ms,
                });
            };

            let outcome = self.export_sequence_with_encoding_and_progress(
                &reframed,
                &spec,
                settings,
                background_hex,
                &mut variant_progress,
            )?;

            results.push(ExportedVideoVariantResult {
                variant_id: variant.id.clone(),
                label: variant.label.clone(),
                width: reframed.width,
                height: reframed.height,
                output_path: outcome.output_path,
                duration_ms: outcome.duration_ms,
                file_size_bytes: outcome.file_size_bytes,
            });
        }

        Ok(results)
    }

    fn export_sequence_with_encoding_and_progress(
        &self,
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
        settings: &VideoEncodingSettings,
        background_hex: Option<&str>,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        let mut plan = sequence.build_render_plan_in_range(
            spec,
            settings.range_start_ms,
            settings.range_end_ms,
            background_hex,
        )?;

        let source_fps = match settings.frame_rate_mode {
            FrameRateMode::Project => None,
            FrameRateMode::MatchSource | FrameRateMode::Blend => {
                self.highest_source_frame_rate(&plan)
            }
        };
        let encoding = settings.resolve_rational(plan.rational_fps(), source_fps);
        let target_render_rate = encoding.frame_rate.effective_render_fps();
        if target_render_rate != plan.rational_fps() {
            let render_spec = VideoExportSpec {
                fps: target_render_rate.nominal_int_fps(),
                ..spec.clone()
            };
            plan = TimelineRenderPlan::from_sequence_in_range_rational(
                sequence,
                &render_spec,
                Some(target_render_rate),
                settings.range_start_ms,
                settings.range_end_ms,
                background_hex,
            )?;
        }
        self.exporter
            .export_sequence_with_progress(sequence, &plan, &encoding, on_progress)
    }

    /// 動画素材（静止画を除く入力）の平均フレームレートのうち最も高いもの。調べる手段がなければ `None`。
    fn highest_source_frame_rate(&self, plan: &TimelineRenderPlan) -> Option<f64> {
        let probe = self.frame_rate_probe?;
        plan.inputs
            .iter()
            .filter(|input| !input.is_still_image)
            .filter_map(|input| probe.average_frame_rate(&input.source_path))
            .fold(None, |best: Option<f64>, fps| {
                Some(best.map_or(fps, |b| b.max(fps)))
            })
    }

    /// Places or updates a global adjustment clip across arbitrary cut boundaries.
    pub fn upsert_adjustment_clip(
        &self,
        project_id: &str,
        adjustment: AdjustmentClip,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.upsert_adjustment_clip(adjustment)
        })
    }

    pub fn remove_adjustment_clip(
        &self,
        project_id: &str,
        adjustment_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_adjustment_clip(adjustment_id)
        })
    }

    pub fn upsert_trim_path(
        &self,
        project_id: &str,
        overlay: TrimPathOverlay,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.upsert_trim_path(overlay))
    }

    pub fn remove_trim_path(
        &self,
        project_id: &str,
        trim_path_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_trim_path(trim_path_id)
        })
    }

    pub fn upsert_particle_layer(
        &self,
        project_id: &str,
        layer: ParticleLayer,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.upsert_particle_layer(layer))
    }

    pub fn remove_particle_layer(
        &self,
        project_id: &str,
        particle_layer_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_particle_layer(particle_layer_id)
        })
    }

    pub fn set_depth_camera(
        &self,
        project_id: &str,
        spec: Option<DepthCameraSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.set_depth_camera(spec))
    }

    pub fn set_clip_depth_plane(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<ClipDepthPlaneSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_depth_plane(clip_id, spec)
        })
    }

    /// Sets J-cut / L-cut / detached audio timing for a linked video clip.
    pub fn set_audio_split_edit(
        &self,
        project_id: &str,
        edit: AudioSplitEdit,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.set_audio_split_edit(edit))
    }

    pub fn remove_audio_split_edit(
        &self,
        project_id: &str,
        clip_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_audio_split_edit(clip_id)
        })
    }

    /// Sets a piecewise variable-speed ramp on an existing clip.
    pub fn set_clip_speed_ramp(
        &self,
        project_id: &str,
        ramp: SpeedRampSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.set_clip_speed_ramp(ramp))
    }

    pub fn remove_clip_speed_ramp(
        &self,
        project_id: &str,
        clip_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_clip_speed_ramp(clip_id)
        })
    }

    /// Attaches one of the 11 rich `TransitionStyle` entries to a video clip.
    pub fn set_styled_transition(
        &self,
        project_id: &str,
        spec: StyledTransitionSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.set_styled_transition(spec))
    }

    pub fn remove_styled_transition(
        &self,
        project_id: &str,
        clip_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.remove_styled_transition(clip_id)
        })
    }

    /// Adds a manual, beat, or section marker to the timeline.
    pub fn add_marker(
        &self,
        project_id: &str,
        marker: TimelineMarker,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.add_marker(marker))
    }

    pub fn remove_marker(
        &self,
        project_id: &str,
        marker_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.remove_marker(marker_id))
    }

    pub fn snap_to_nearest_marker(
        &self,
        project_id: &str,
        time_ms: u32,
        tolerance_ms: u32,
    ) -> Result<Option<u32>, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        Ok(sequence.snap_to_nearest_marker(time_ms, tolerance_ms))
    }

    /// Analyzes a real audio file (WAV/MP3/etc.) through `BeatDetectionPort`,
    /// materializes detected beat onsets as `TimelineMarkerKind::Beat` markers
    /// on the timeline sequence, and persists the updated revision.
    pub fn detect_audio_beats_to_markers(
        &self,
        project_id: &str,
        audio_path: &str,
        options: &BeatDetectionOptions,
        detector: &dyn BeatDetectionPort,
    ) -> Result<(TimelineSequence, DetectedBeats), TimelineError> {
        options.validate()?;
        let detected = detector.detect_beats(audio_path, options)?;
        let beat_markers: Vec<TimelineMarker> = detected
            .beat_times_ms
            .iter()
            .enumerate()
            .map(|(idx, &beat_ms)| {
                let beat_in_bar = detected
                    .beat_positions_in_bar
                    .get(idx)
                    .copied()
                    .unwrap_or(((idx % 4) + 1) as u8);
                let bar_number = detected
                    .bar_numbers
                    .get(idx)
                    .copied()
                    .unwrap_or((idx / 4 + 1) as u32);
                TimelineMarker::new_beat(
                    format!("beat_{:04}", idx + 1),
                    beat_ms.saturating_add(options.timeline_offset_ms),
                    bar_number,
                    beat_in_bar,
                    &options.marker_color_hex,
                )
            })
            .collect();

        let sequence = self.mutate_timeline(project_id, |sequence| {
            if options.replace_existing_beats {
                sequence.replace_markers_of_kind(TimelineMarkerKind::Beat, beat_markers)
            } else {
                for marker in beat_markers {
                    sequence.add_marker(marker)?;
                }
                Ok(())
            }
        })?;
        Ok((sequence, detected))
    }

    pub fn set_clip_advanced_color(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<ClipAdvancedColorSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_advanced_color(clip_id, spec)
        })
    }

    pub fn set_clip_keyer(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<ClipKeyerSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_keyer(clip_id, spec)
        })
    }

    pub fn set_clip_track_matte(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<ClipTrackMatteSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_track_matte(clip_id, spec)
        })
    }

    pub fn set_clip_motion_tracking(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<ClipMotionTrackingSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_motion_tracking(clip_id, spec)
        })
    }

    pub fn analyze_clip_stabilization(
        &self,
        project_id: &str,
        clip_id: &str,
        options: &StabilizationAnalysisOptions,
        analyzer: &dyn MotionAnalyzerPort,
    ) -> Result<(TimelineSequence, ClipStabilizationSpec), TimelineError> {
        options.validate()?;
        let snapshot = self.repository.load(project_id)?;
        let (track, clip) = snapshot
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Stabilization analysis applies to video track clips only (clip '{clip_id}')"
            )));
        }
        let stab_spec = analyzer.analyze_clip_stabilization(
            &clip.source_path,
            clip.source_in_ms,
            clip.duration_ms,
            snapshot.fps.max(1),
            snapshot.width.max(16),
            snapshot.height.max(16),
            options,
        )?;
        let updated = self.mutate_timeline(project_id, |sequence| {
            let mut next = sequence
                .clip_motion_tracking(clip_id)
                .cloned()
                .unwrap_or_default();
            next.stabilization = Some(stab_spec.clone());
            sequence.set_clip_motion_tracking(clip_id, Some(next))
        })?;
        Ok((updated, stab_spec))
    }

    pub fn analyze_clip_motion_track(
        &self,
        project_id: &str,
        clip_id: &str,
        options: &MotionTrackAnalysisOptions,
        analyzer: &dyn MotionAnalyzerPort,
    ) -> Result<(TimelineSequence, ClipMotionTrackSpec), TimelineError> {
        options.validate()?;
        let snapshot = self.repository.load(project_id)?;
        let (track, clip) = snapshot
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Motion track analysis applies to video track clips only (clip '{clip_id}')"
            )));
        }
        let track_spec = analyzer.analyze_clip_motion_track(
            &clip.source_path,
            clip.source_in_ms,
            clip.duration_ms,
            snapshot.fps.max(1),
            options,
        )?;
        let updated = self.mutate_timeline(project_id, |sequence| {
            let mut next = sequence
                .clip_motion_tracking(clip_id)
                .cloned()
                .unwrap_or_default();
            next.motion_track = Some(track_spec.clone());
            sequence.set_clip_motion_tracking(clip_id, Some(next))
        })?;
        Ok((updated, track_spec))
    }

    pub fn upsert_custom_lut(
        &self,
        project_id: &str,
        entry: CustomLutEntry,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.upsert_custom_lut(entry))
    }

    pub fn delete_custom_lut(
        &self,
        project_id: &str,
        lut_id: &str,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.delete_custom_lut(lut_id))
    }

    pub fn set_subtitle_karaoke(
        &self,
        project_id: &str,
        track_id: &str,
        cue_id: &str,
        karaoke: Option<KaraokeSubtitleSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_subtitle_karaoke(track_id, cue_id, karaoke)
        })
    }

    pub fn set_default_karaoke_subtitle(
        &self,
        project_id: &str,
        karaoke: Option<KaraokeSubtitleSpec>,
        apply_to_existing_cues: bool,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_default_karaoke_subtitle(karaoke, apply_to_existing_cues);
            Ok(())
        })
    }

    pub fn set_cel_timesheet(
        &self,
        project_id: &str,
        sheet: Option<crate::features::timeline::domain::cel_timesheet::CelTimesheetSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.set_cel_timesheet(sheet))
    }

    pub fn apply_aspect_reframe(
        &self,
        project_id: &str,
        target: &VideoVariantTargetSpec,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| sequence.apply_aspect_reframe(target))
    }

    pub fn set_track_voice_cleanup(
        &self,
        project_id: &str,
        track_id: &str,
        spec: Option<crate::features::timeline::domain::VoiceCleanupSpec>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_track_voice_cleanup(track_id, spec)
        })
    }

    /// Groups selected parent clips into a 1-level compound clip definition persisted in `.sht`.
    pub fn create_compound_clip(
        &self,
        project_id: &str,
        spec: CreateCompoundClipSpec,
    ) -> Result<(TimelineSequence, CompoundClipDefinition), TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        let definition = sequence.create_compound_clip(spec)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, definition))
    }

    /// Updates a single leaf clip inside a compound clip (e.g. swapping a logo asset path).
    pub fn update_compound_nested_clip(
        &self,
        project_id: &str,
        compound_id: &str,
        track_id: &str,
        clip_id: &str,
        patch: NestedClipPatch,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.update_compound_nested_clip(compound_id, track_id, clip_id, patch)
        })
    }

    /// Decomposes a compound proxy clip back into individual clips while keeping scene settings.
    pub fn decompose_compound_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
    ) -> Result<(TimelineSequence, Vec<CompoundClipSelectionRef>), TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        let restored = sequence.decompose_compound_clip(track_id, clip_id)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, restored))
    }

    /// Places a linked (shared-reference) proxy instance pointing to an existing compound clip.
    pub fn place_compound_clip_reference(
        &self,
        project_id: &str,
        spec: PlaceCompoundReferenceSpec,
    ) -> Result<(TimelineSequence, TimelineClip), TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        let proxy = sequence.place_compound_clip_reference(spec)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, proxy))
    }

    /// Deep-clones an existing compound clip into an independent copy (inheriting setting versions
    /// and costume overrides) and places it onto the parent timeline.
    pub fn duplicate_compound_clip_independent(
        &self,
        project_id: &str,
        spec: DuplicateCompoundIndependentSpec,
    ) -> Result<(TimelineSequence, CompoundClipDefinition, TimelineClip), TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        let (definition, proxy) = sequence.duplicate_compound_clip_independent(spec)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, definition, proxy))
    }

    /// Detaches ("Make Unique") one placed compound proxy clip from its shared definition.
    pub fn unlink_compound_clip_instance(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        new_name: Option<String>,
    ) -> Result<(TimelineSequence, CompoundClipDefinition), TimelineError> {
        let mut sequence = self.repository.load(project_id)?;
        let definition = sequence.unlink_compound_clip_instance(track_id, clip_id, new_name)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, definition))
    }

    /// Inserts a clip into an existing compound clip, rejecting cycles/2nd-level nesting safely.
    pub fn insert_clip_into_compound(
        &self,
        project_id: &str,
        compound_id: &str,
        track_id: &str,
        clip: TimelineClip,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.insert_clip_into_compound(compound_id, track_id, clip)
        })
    }

    /// Upserts a subtitle cue inside an existing compound clip definition.
    pub fn upsert_compound_nested_subtitle_cue(
        &self,
        project_id: &str,
        compound_id: &str,
        track_id: &str,
        cue: SubtitleCue,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.upsert_compound_nested_subtitle_cue(compound_id, track_id, cue)
        })
    }

    /// Sets or clears usage/episode metadata for a placed compound proxy clip.
    pub fn set_compound_instance_metadata(
        &self,
        project_id: &str,
        clip_id: &str,
        meta: Option<CompoundInstanceMeta>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_compound_instance_metadata(clip_id, meta)
        })
    }

    /// Returns impact summary (all placements and affected episodes) for a compound definition.
    pub fn inspect_compound_usages(
        &self,
        project_id: &str,
        compound_id: &str,
    ) -> Result<CompoundClipImpactSummary, TimelineError> {
        let sequence = self.repository.load(project_id)?;
        sequence.inspect_compound_usages(compound_id)
    }

    /// Sets or clears optional scene setting references (characters, location, costume) on a clip.
    pub fn set_clip_scene_settings(
        &self,
        project_id: &str,
        clip_id: &str,
        settings: Option<ClipSceneSettingRefs>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_scene_settings(clip_id, settings)
        })
    }

    /// Places a frame-accurate transparent PNG image sequence clip onto `track_id` without
    /// collapsing missing frame numbers.
    #[allow(clippy::too_many_arguments)]
    pub fn add_image_sequence_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: String,
        name: String,
        spec: ImageSequenceClipSpec,
        start_frame: u64,
        placement_mode: ClipPlacementMode,
        transform: Option<ClipTransform>,
    ) -> Result<TimelineSequence, TimelineError> {
        spec.validate()?;
        let source_path = spec
            .first_present_path()
            .ok_or_else(|| {
                TimelineError::InvalidSpec(
                    "連番PNGには少なくとも1枚のフレームが必要です".to_string(),
                )
            })?
            .to_string();
        let total_slots = spec.total_slots().max(1);
        self.mutate_timeline(project_id, |sequence| {
            let fps = sequence.fps.max(1);
            let start_ms = TimelineSequence::time_ms_for_frame_index(start_frame, fps);
            let end_ms = TimelineSequence::time_ms_for_frame_index(
                start_frame.saturating_add(total_slots),
                fps,
            );
            let duration_ms = end_ms.saturating_sub(start_ms).max(1);
            let mut clip = TimelineClip {
                id: clip_id.clone(),
                name: name.trim().to_string(),
                source_path,
                start_ms,
                duration_ms,
                source_in_ms: 0,
                transform: transform.unwrap_or_default(),
                adjustment: ClipColorAdjustment::default(),
                transition_in: None,
                keyframes: Vec::new(),
                effects: Vec::new(),
                volume_db: 0.0,
                audio_gain_db: 0.0,
                fade_in_ms: 0,
                fade_out_ms: 0,
                muted: false,
                fit_mode: Some(ClipFitMode::Contain),
                start_frame: Some(start_frame),
                duration_frames: Some(total_slots),
                source_in_frame: Some(0),
            };
            clip.sync_ms_from_frames(fps);
            sequence.place_clip(track_id, clip, placement_mode)?;
            sequence.set_clip_image_sequence(&clip_id, Some(spec))
        })
    }

    /// Updates the missing-frame handling policy (`leave_blank`, `hold_previous`, `substitute_path`)
    /// for an existing image sequence clip.
    pub fn set_clip_image_sequence_gap_policy(
        &self,
        project_id: &str,
        clip_id: &str,
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.set_clip_image_sequence_gap_policy(clip_id, gap_policy, substitute_path)
        })
    }

    /// Replaces (or fills) a single frame slot within an image sequence clip without affecting
    /// any other frame's order, position, or timing.
    pub fn replace_clip_image_sequence_frame(
        &self,
        project_id: &str,
        clip_id: &str,
        frame_number: u64,
        new_path: String,
    ) -> Result<TimelineSequence, TimelineError> {
        self.mutate_timeline(project_id, |sequence| {
            sequence.replace_clip_image_sequence_frame(clip_id, frame_number, new_path)
        })
    }

    fn mutate_timeline<F>(
        &self,
        project_id: &str,
        mutate: F,
    ) -> Result<TimelineSequence, TimelineError>
    where
        F: FnOnce(&mut TimelineSequence) -> Result<(), TimelineError>,
    {
        let mut sequence = self.repository.load(project_id)?;
        mutate(&mut sequence)?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok(sequence)
    }

    pub fn execute_idempotent_transaction(
        &self,
        project_id: &str,
        request: crate::features::timeline::domain::idempotent_tx::ExecuteIdempotentTransactionRequest,
    ) -> Result<
        (
            TimelineSequence,
            crate::features::timeline::domain::idempotent_tx::ExecuteIdempotentTransactionOutcome,
        ),
        TimelineError,
    > {
        let mut sequence = self.repository.load(project_id)?;
        let outcome =
            crate::features::timeline::domain::idempotent_tx::execute_idempotent_transaction(
                &mut sequence,
                request,
            )?;
        if !outcome.deduplicated {
            sequence.touch();
            self.repository.save(sequence.clone())?;
        }
        Ok((sequence, outcome))
    }

    pub fn undo_edit_transaction(
        &self,
        project_id: &str,
        tx_id: &str,
        force: bool,
    ) -> Result<
        (
            TimelineSequence,
            crate::features::timeline::domain::idempotent_tx::EditTransactionRecord,
        ),
        TimelineError,
    > {
        let mut sequence = self.repository.load(project_id)?;
        let record = crate::features::timeline::domain::idempotent_tx::undo_edit_transaction(
            &mut sequence,
            tx_id,
            force,
        )?;
        sequence.touch();
        self.repository.save(sequence.clone())?;
        Ok((sequence, record))
    }
}

fn find_clip_mut<'a>(
    sequence: &'a mut TimelineSequence,
    track_id: &str,
    clip_id: &str,
) -> Result<&'a mut TimelineClip, TimelineError> {
    let track = sequence
        .tracks
        .iter_mut()
        .find(|t| t.id == track_id)
        .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
    track
        .clips
        .iter_mut()
        .find(|c| c.id == clip_id)
        .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))
}
