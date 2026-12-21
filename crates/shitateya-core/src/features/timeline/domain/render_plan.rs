use serde::{Deserialize, Serialize};

use super::subtitles::{
    build_drawtext_filter, build_drawtext_filter_with_font, export_cues_to_srt, SubtitleAnimation,
    SubtitleCue,
};
use super::{
    resolve_clip_fit_mode, AudioMixPreset, ClipColorAdjustment, ClipFitMode, ClipTransform,
    EasingKind, EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec, TimelineError,
    TimelineSequence, TrackKind, TransitionKind, TransitionSpec, VideoExportSpec,
};

const STILL_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VideoLayerPlan {
    pub track_id: String,
    pub track_order: usize,
    pub clip_id: String,
    pub source_path: String,
    pub is_still_image: bool,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub speed: f64,
    pub transform: ClipTransform,
    pub adjustment: ClipColorAdjustment,
    pub transition_in: Option<TransitionSpec>,
    pub keyframes: Vec<KeyframeSpec>,
    pub effects: Vec<EffectSpec>,
    pub scaled_width: u32,
    pub scaled_height: u32,
    #[serde(default)]
    pub fit_mode: ClipFitMode,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioClipPlan {
    pub clip_id: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub speed: f64,
    pub effective_base_db: f64,
    #[serde(default)]
    pub clip_gain_db: f64,
    #[serde(default)]
    pub fade_in_ms: u32,
    #[serde(default)]
    pub fade_out_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuckingWindow {
    pub rule_id: String,
    pub trigger_track_id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub attenuation_db: f64,
    pub attack_ms: u32,
    pub release_ms: u32,
}

impl DuckingWindow {
    /// Returns attenuation in dB (<= 0.0) contributed by this window at `time_ms`.
    pub fn attenuation_db_at(&self, time_ms: u32) -> f64 {
        if time_ms >= self.start_ms && time_ms <= self.end_ms {
            return self.attenuation_db;
        }
        let ramp_in_start = self.start_ms.saturating_sub(self.attack_ms);
        if self.attack_ms > 0 && time_ms >= ramp_in_start && time_ms < self.start_ms {
            let ratio = f64::from(time_ms - ramp_in_start) / f64::from(self.attack_ms);
            return self.attenuation_db * ratio;
        }
        let ramp_out_end = self.end_ms.saturating_add(self.release_ms);
        if self.release_ms > 0 && time_ms > self.end_ms && time_ms <= ramp_out_end {
            let ratio = 1.0 - (f64::from(time_ms - self.end_ms) / f64::from(self.release_ms));
            return self.attenuation_db * ratio;
        }
        0.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioTrackPlan {
    pub track_id: String,
    pub kind: TrackKind,
    pub volume_db: f64,
    #[serde(default)]
    pub gain_db: f64,
    #[serde(default)]
    pub pan: f64,
    pub clips: Vec<AudioClipPlan>,
    pub ducking_windows: Vec<DuckingWindow>,
}

impl AudioTrackPlan {
    pub fn effective_gain_db(&self) -> f64 {
        self.volume_db + self.gain_db
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FfmpegInputSpec {
    pub source_path: String,
    pub is_still_image: bool,
    pub source_in_ms: u32,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineRenderPlan {
    pub project_id: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub total_duration_ms: u32,
    pub mix_preset: AudioMixPreset,
    pub include_subtitles: bool,
    pub audible_track_ids: Vec<String>,
    pub active_ducking_rule_ids: Vec<String>,
    pub video_layers: Vec<VideoLayerPlan>,
    pub audio_tracks: Vec<AudioTrackPlan>,
    pub subtitle_cues: Vec<SubtitleCue>,
    pub subtitle_drawtext_filters: Vec<String>,
    pub inputs: Vec<FfmpegInputSpec>,
    pub filter_complex: String,
    pub filter_complex_with_drawtext: String,
    #[serde(default)]
    pub(crate) base_video_filters: Vec<String>,
    #[serde(default)]
    pub(crate) final_video_label: String,
    #[serde(default)]
    pub(crate) audio_filters: Vec<String>,
    pub has_audio_output: bool,
    pub summary: String,
}

impl TimelineRenderPlan {
    pub fn from_sequence(
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
    ) -> Result<Self, TimelineError> {
        spec.validate()?;

        let audible_track_ids = sequence.audible_track_ids(spec.mix_preset);
        let active_rules = sequence.active_ducking_rules(spec.mix_preset);
        let active_ducking_rule_ids: Vec<String> =
            active_rules.iter().map(|rule| rule.id.clone()).collect();

        let video_layers = collect_video_layers(sequence, spec.width, spec.height);
        let audio_tracks = collect_audio_tracks(sequence, &audible_track_ids, &active_rules);
        let subtitle_cues = if spec.include_subtitles {
            collect_subtitle_cues(sequence)
        } else {
            Vec::new()
        };
        let subtitle_drawtext_filters: Vec<String> = subtitle_cues
            .iter()
            .map(|cue| build_drawtext_filter(cue, spec.height))
            .collect();

        let total_duration_ms = sequence.total_duration_ms();
        let built = build_filter_graph(
            spec.width,
            spec.height,
            spec.fps,
            total_duration_ms,
            &video_layers,
            &audio_tracks,
            &subtitle_drawtext_filters,
        );

        let audio_clip_count: usize = audio_tracks.iter().map(|t| t.clips.len()).sum();
        let keyframe_count: usize = video_layers.iter().map(|v| v.keyframes.len()).sum();
        let effect_count: usize = video_layers.iter().map(|v| v.effects.len()).sum();

        let summary = format!(
            "scale={}x{},fps={},preset={},audible_tracks={},ducking_rules={},subtitles={},video_clips={},audio_clips={},subtitle_cues={},keyframes={},effects={}",
            spec.width,
            spec.height,
            spec.fps,
            preset_key(spec.mix_preset),
            audible_track_ids.len(),
            active_ducking_rule_ids.len(),
            spec.include_subtitles,
            video_layers.len(),
            audio_clip_count,
            subtitle_cues.len(),
            keyframe_count,
            effect_count,
        );

        Ok(Self {
            project_id: sequence.project_id.clone(),
            output_path: spec.output_path.clone(),
            width: spec.width,
            height: spec.height,
            fps: spec.fps,
            total_duration_ms,
            mix_preset: spec.mix_preset,
            include_subtitles: spec.include_subtitles,
            audible_track_ids,
            active_ducking_rule_ids,
            video_layers,
            audio_tracks,
            subtitle_cues,
            subtitle_drawtext_filters,
            inputs: built.inputs,
            filter_complex: built.filter_complex,
            filter_complex_with_drawtext: built.filter_complex_with_drawtext,
            base_video_filters: built.base_video_filters,
            final_video_label: built.final_video_label,
            audio_filters: built.audio_filters,
            has_audio_output: built.has_audio_output,
            summary,
        })
    }

    pub fn build_filter_complex_with_drawtext_font(&self, fontfile: Option<&str>) -> String {
        if self.subtitle_cues.is_empty() {
            return self.filter_complex.clone();
        }
        let filters: Vec<String> = self
            .subtitle_cues
            .iter()
            .map(|cue| build_drawtext_filter_with_font(cue, self.height, fontfile))
            .collect();
        let mut graph = self.base_video_filters.clone();
        graph.push(format!(
            "[{}]{},format=yuv420p[vout]",
            self.final_video_label,
            filters.join(",")
        ));
        graph.extend(self.audio_filters.clone());
        graph.join(";")
    }

    pub fn build_filter_complex_with_subtitle_overlays(
        &self,
        cue_input_indices: &[usize],
    ) -> String {
        if self.subtitle_cues.is_empty() || cue_input_indices.is_empty() {
            return self.filter_complex.clone();
        }
        let mut graph = self.base_video_filters.clone();
        let mut current_label = self.final_video_label.clone();

        for (idx, (cue, &input_idx)) in self
            .subtitle_cues
            .iter()
            .zip(cue_input_indices.iter())
            .enumerate()
        {
            let start_sec = f64::from(cue.start_ms) / 1_000.0;
            let end_sec = f64::from(cue.end_ms) / 1_000.0;
            let dur_sec = (end_sec - start_sec).max(0.04);
            let sub_label = format!("sub_ov_{idx}");
            let next_label = format!("v_sub_{idx}");

            match cue.style.animation {
                SubtitleAnimation::None => {
                    graph.push(format!(
                        "[{input_idx}:v]scale={}:{},format=rgba[{sub_label}]",
                        self.width, self.height
                    ));
                    graph.push(format!(
                        "[{current_label}][{sub_label}]overlay=x=0:y=0:enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=repeat:shortest=0[{next_label}]"
                    ));
                }
                SubtitleAnimation::Fade => {
                    let fade_d = 0.25_f64.min(dur_sec * 0.45);
                    let fade_out_st = (dur_sec - fade_d).max(0.0);
                    graph.push(format!(
                        "[{input_idx}:v]scale={}:{},format=rgba,loop=loop=-1:size=1:start=0,fps={},trim=duration={dur_sec:.3},setpts=PTS-STARTPTS,fade=t=in:st=0:d={fade_d:.3}:alpha=1,fade=t=out:st={fade_out_st:.3}:d={fade_d:.3}:alpha=1,setpts=PTS+{start_sec:.3}/TB[{sub_label}]",
                        self.width, self.height, self.fps
                    ));
                    graph.push(format!(
                        "[{current_label}][{sub_label}]overlay=x=0:y=0:enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass:shortest=0[{next_label}]"
                    ));
                }
                SubtitleAnimation::SlideUp => {
                    let fade_d = 0.20_f64.min(dur_sec * 0.45);
                    graph.push(format!(
                        "[{input_idx}:v]scale={}:{},format=rgba,loop=loop=-1:size=1:start=0,fps={},trim=duration={dur_sec:.3},setpts=PTS-STARTPTS,fade=t=in:st=0:d={fade_d:.3}:alpha=1,setpts=PTS+{start_sec:.3}/TB[{sub_label}]",
                        self.width, self.height, self.fps
                    ));
                    graph.push(format!(
                        "[{current_label}][{sub_label}]overlay=x=0:y='max(0,(1-(t-{start_sec:.3})/0.30))*24':enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass:shortest=0[{next_label}]"
                    ));
                }
                SubtitleAnimation::Pop => {
                    let fade_d = 0.15_f64.min(dur_sec * 0.45);
                    graph.push(format!(
                        "[{input_idx}:v]scale={}:{},format=rgba,loop=loop=-1:size=1:start=0,fps={},trim=duration={dur_sec:.3},setpts=PTS-STARTPTS,fade=t=in:st=0:d={fade_d:.3}:alpha=1,setpts=PTS+{start_sec:.3}/TB[{sub_label}]",
                        self.width, self.height, self.fps
                    ));
                    graph.push(format!(
                        "[{current_label}][{sub_label}]overlay=x=0:y='-sin(min(1,max(0,(t-{start_sec:.3})/0.22))*3.14159)*8':enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass:shortest=0[{next_label}]"
                    ));
                }
            }
            current_label = next_label;
        }

        graph.push(format!("[{current_label}]format=yuv420p[vout]"));
        graph.extend(self.audio_filters.clone());
        graph.join(";")
    }

    pub fn referenced_media_paths(&self) -> Vec<&str> {
        let mut paths = Vec::new();
        for input in &self.inputs {
            if !paths.contains(&input.source_path.as_str()) {
                paths.push(input.source_path.as_str());
            }
        }
        paths
    }

    pub fn render_srt(&self) -> Option<String> {
        if !self.include_subtitles || self.subtitle_cues.is_empty() {
            return None;
        }
        Some(export_cues_to_srt(&self.subtitle_cues))
    }
}

pub(crate) fn collect_video_layers(
    sequence: &TimelineSequence,
    out_width: u32,
    out_height: u32,
) -> Vec<VideoLayerPlan> {
    let mut layers = Vec::new();
    let mut track_order = 0usize;

    for track in &sequence.tracks {
        if track.kind != TrackKind::Video || track.muted || !track.visible {
            continue;
        }
        let mut clips: Vec<_> = track.clips.iter().filter(|clip| !clip.muted).collect();
        clips.sort_by_key(|clip| clip.start_ms);

        for clip in clips {
            let base_zoom = clip
                .evaluate_property(KeyframeProperty::Zoom, 0)
                .unwrap_or(clip.transform.zoom)
                .clamp(0.1, 10.0);
            let scaled_width = round_even_px(
                (f64::from(out_width) * base_zoom)
                    .clamp(16.0, f64::from(out_width.saturating_mul(4))),
            );
            let scaled_height = round_even_px(
                (f64::from(out_height) * base_zoom)
                    .clamp(16.0, f64::from(out_height.saturating_mul(4))),
            );
            let active_effects: Vec<EffectSpec> = clip
                .effects
                .iter()
                .filter(|eff| eff.enabled)
                .cloned()
                .collect();
            let fit_mode = resolve_clip_fit_mode(
                track.default_fit_mode,
                track_order,
                out_width,
                out_height,
                &clip.transform,
                &active_effects,
            );
            layers.push(VideoLayerPlan {
                track_id: track.id.clone(),
                track_order,
                clip_id: clip.id.clone(),
                source_path: clip.source_path.clone(),
                is_still_image: is_still_image_path(&clip.source_path),
                start_ms: clip.start_ms,
                duration_ms: clip.duration_ms,
                source_in_ms: clip.source_in_ms,
                speed: clip.effective_speed(),
                transform: clip.transform.clone(),
                adjustment: clip.adjustment.clone(),
                transition_in: clip.transition_in.clone(),
                keyframes: clip.keyframes.clone(),
                effects: active_effects,
                scaled_width,
                scaled_height,
                fit_mode,
            });
        }
        track_order += 1;
    }

    layers
}

fn collect_audio_tracks(
    sequence: &TimelineSequence,
    audible_track_ids: &[String],
    active_rules: &[&super::DuckingRule],
) -> Vec<AudioTrackPlan> {
    let mut plans = Vec::new();

    for track in &sequence.tracks {
        if !audible_track_ids.contains(&track.id) {
            continue;
        }

        let track_effective_db = track.effective_gain_db();
        let mut clips: Vec<AudioClipPlan> = track
            .clips
            .iter()
            .filter(|clip| !clip.muted)
            .map(|clip| {
                let clip_gain_db = clip.effective_audio_gain_db();
                AudioClipPlan {
                    clip_id: clip.id.clone(),
                    source_path: clip.source_path.clone(),
                    start_ms: clip.start_ms,
                    duration_ms: clip.duration_ms,
                    source_in_ms: clip.source_in_ms,
                    speed: clip.effective_speed(),
                    effective_base_db: track_effective_db + clip_gain_db,
                    clip_gain_db,
                    fade_in_ms: clip.fade_in_ms,
                    fade_out_ms: clip.fade_out_ms,
                }
            })
            .collect();
        clips.sort_by_key(|clip| clip.start_ms);

        let mut ducking_windows = Vec::new();
        for rule in active_rules {
            if rule.target_track_id != track.id {
                continue;
            }
            if let Some(trigger_track) = sequence
                .tracks
                .iter()
                .find(|candidate| candidate.id == rule.trigger_track_id)
            {
                for trigger_clip in trigger_track.clips.iter().filter(|clip| !clip.muted) {
                    ducking_windows.push(DuckingWindow {
                        rule_id: rule.id.clone(),
                        trigger_track_id: trigger_track.id.clone(),
                        start_ms: trigger_clip.start_ms,
                        end_ms: trigger_clip.end_ms(),
                        attenuation_db: rule.attenuation_db,
                        attack_ms: rule.attack_ms,
                        release_ms: rule.release_ms,
                    });
                }
            }
        }
        ducking_windows.sort_by_key(|window| window.start_ms);

        plans.push(AudioTrackPlan {
            track_id: track.id.clone(),
            kind: track.kind,
            volume_db: track.volume_db,
            gain_db: track.gain_db,
            pan: track.pan,
            clips,
            ducking_windows,
        });
    }

    plans
}

fn collect_subtitle_cues(sequence: &TimelineSequence) -> Vec<SubtitleCue> {
    let mut cues: Vec<SubtitleCue> = sequence
        .tracks
        .iter()
        .filter(|track| track.kind == TrackKind::Subtitle && !track.muted && track.visible)
        .flat_map(|track| track.subtitle_cues.iter().cloned())
        .collect();
    cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms));
    cues
}

struct BuiltFilterGraph {
    inputs: Vec<FfmpegInputSpec>,
    filter_complex: String,
    filter_complex_with_drawtext: String,
    base_video_filters: Vec<String>,
    final_video_label: String,
    audio_filters: Vec<String>,
    has_audio_output: bool,
}

fn build_filter_graph(
    width: u32,
    height: u32,
    fps: u32,
    total_duration_ms: u32,
    video_layers: &[VideoLayerPlan],
    audio_tracks: &[AudioTrackPlan],
    subtitle_drawtext_filters: &[String],
) -> BuiltFilterGraph {
    let total_sec = f64::from(total_duration_ms.max(1_000)) / 1_000.0;
    let mut inputs = Vec::new();
    let mut video_filters = Vec::new();

    video_filters.push(format!(
        "color=c=black:s={width}x{height}:r={fps}:d={total_sec:.3}[v_base]"
    ));

    let mut current_video_label = "v_base".to_string();

    for (idx, layer) in video_layers.iter().enumerate() {
        let input_idx = inputs.len();
        let source_duration_ms = if layer.is_still_image {
            layer.duration_ms
        } else {
            ((f64::from(layer.duration_ms) * layer.speed)
                .round()
                .max(100.0)) as u32
        };
        inputs.push(FfmpegInputSpec {
            source_path: layer.source_path.clone(),
            is_still_image: layer.is_still_image,
            source_in_ms: layer.source_in_ms,
            duration_ms: source_duration_ms,
        });

        let start_sec = f64::from(layer.start_ms) / 1_000.0;
        let dur_sec = f64::from(layer.duration_ms) / 1_000.0;
        let end_sec = f64::from(layer.start_ms.saturating_add(layer.duration_ms)) / 1_000.0;

        let mut chain = format!("[{input_idx}:v]fps={fps},setpts=(PTS-STARTPTS)");
        if !layer.is_still_image && (layer.speed - 1.0).abs() > 1e-3 {
            chain.push_str(&format!("/{:.4}", layer.speed));
        }
        chain.push_str(&format!(",trim=duration={dur_sec:.3}"));

        // Crop bounds: static, dynamic-position native crop, or dynamic-size/edge alpha crop mask
        let crop_x_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropX);
        let crop_y_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropY);
        let crop_w_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropWidth);
        let crop_h_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropHeight);

        let crop_x = crop_x_kfs
            .first()
            .map_or(layer.transform.crop_x, |k| k.value);
        let crop_y = crop_y_kfs
            .first()
            .map_or(layer.transform.crop_y, |k| k.value);
        let crop_w = crop_w_kfs
            .first()
            .map_or(layer.transform.crop_width, |k| k.value);
        let crop_h = crop_h_kfs
            .first()
            .map_or(layer.transform.crop_height, |k| k.value);

        let crop_size_animated = crop_w_kfs.len() >= 2 || crop_h_kfs.len() >= 2;
        let crop_pos_animated = crop_x_kfs.len() >= 2 || crop_y_kfs.len() >= 2;
        let needs_alpha_crop_mask = crop_size_animated
            || (crop_x_kfs.len() >= 2 && crop_w >= 0.999_9)
            || (crop_y_kfs.len() >= 2 && crop_h >= 0.999_9);

        if !needs_alpha_crop_mask {
            if crop_pos_animated {
                let x_expr = if crop_x_kfs.len() >= 2 {
                    let expr = build_keyframe_expr(&crop_x_kfs, "t");
                    format!("min(iw-ow,max(0,trunc(iw*({expr}))))")
                } else {
                    format!("min(iw-ow,max(0,trunc(iw*{crop_x:.6})))")
                };
                let y_expr = if crop_y_kfs.len() >= 2 {
                    let expr = build_keyframe_expr(&crop_y_kfs, "t");
                    format!("min(ih-oh,max(0,trunc(ih*({expr}))))")
                } else {
                    format!("min(ih-oh,max(0,trunc(ih*{crop_y:.6})))")
                };
                chain.push_str(&format!(
                    ",crop=w=max(2\\,trunc(iw*{crop_w:.6}/2)*2):h=max(2\\,trunc(ih*{crop_h:.6}/2)*2):x='{x_expr}':y='{y_expr}'"
                ));
            } else if crop_x > 1e-4 || crop_y > 1e-4 || crop_w < 0.999_9 || crop_h < 0.999_9 {
                chain.push_str(&format!(
                    ",crop=w=max(2\\,trunc(iw*{crop_w:.6}/2)*2):h=max(2\\,trunc(ih*{crop_h:.6}/2)*2):x=trunc(iw*{crop_x:.6}):y=trunc(ih*{crop_y:.6})"
                ));
            }
        }

        // Animated zoom via zoompan (keeps output frame size constant for downstream filters)
        let zoom_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Zoom);
        if zoom_kfs.len() >= 2 {
            let min_zoom = zoom_kfs
                .iter()
                .map(|k| k.value)
                .fold(f64::INFINITY, f64::min)
                .max(0.1);
            let zp_w =
                round_even_px((f64::from(width) * min_zoom).clamp(16.0, f64::from(width * 2)));
            let zp_h =
                round_even_px((f64::from(height) * min_zoom).clamp(16.0, f64::from(height * 2)));
            let scaled_kfs: Vec<KeyframeSpec> = zoom_kfs
                .iter()
                .map(|kf| KeyframeSpec {
                    id: kf.id.clone(),
                    property: kf.property,
                    time_ms: kf.time_ms,
                    value: (kf.value / min_zoom).clamp(1.0, 10.0),
                    easing: kf.easing,
                })
                .collect();
            let zoom_expr = build_keyframe_expr(&scaled_kfs, &format!("(on/{fps})"));
            let pre_scale = match layer.fit_mode {
                ClipFitMode::Cover => format!(
                    "scale={zp_w}:{zp_h}:force_original_aspect_ratio=increase,crop=min(iw\\,{zp_w}):min(ih\\,{zp_h})"
                ),
                ClipFitMode::Contain => {
                    format!("scale={zp_w}:{zp_h}:force_original_aspect_ratio=decrease")
                }
            };
            chain.push_str(&format!(
                ",{pre_scale},zoompan=z='{zoom_expr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={zp_w}x{zp_h}:fps={fps}"
            ));
        } else {
            match layer.fit_mode {
                ClipFitMode::Cover => {
                    chain.push_str(&format!(
                        ",scale={w}:{h}:force_original_aspect_ratio=increase,crop=min(iw\\,{w}):min(ih\\,{h})",
                        w = layer.scaled_width,
                        h = layer.scaled_height
                    ));
                }
                ClipFitMode::Contain => {
                    chain.push_str(&format!(
                        ",scale={w}:{h}:force_original_aspect_ratio=decrease",
                        w = layer.scaled_width,
                        h = layer.scaled_height
                    ));
                }
            }
        }

        if let Some(eq_filter) = build_eq_filter(&layer.adjustment) {
            chain.push(',');
            chain.push_str(&eq_filter);
        }
        if let Some(cb_filter) = build_colorbalance_filter(&layer.adjustment) {
            chain.push(',');
            chain.push_str(&cb_filter);
        }

        chain.push_str(",format=rgba");

        // Dynamic crop mask when crop_width / crop_height (or full-width crop_x/y) are keyframed
        if needs_alpha_crop_mask {
            let cx_expr = if crop_x_kfs.len() >= 2 {
                format!("min(0.99,max(0,{}))", build_keyframe_expr(&crop_x_kfs, "T"))
            } else {
                format!("{:.6}", crop_x.clamp(0.0, 0.99))
            };
            let cy_expr = if crop_y_kfs.len() >= 2 {
                format!("min(0.99,max(0,{}))", build_keyframe_expr(&crop_y_kfs, "T"))
            } else {
                format!("{:.6}", crop_y.clamp(0.0, 0.99))
            };
            let cw_expr = if crop_w_kfs.len() >= 2 {
                format!("min(1,max(0.01,{}))", build_keyframe_expr(&crop_w_kfs, "T"))
            } else {
                format!("{:.6}", crop_w.clamp(0.01, 1.0))
            };
            let ch_expr = if crop_h_kfs.len() >= 2 {
                format!("min(1,max(0.01,{}))", build_keyframe_expr(&crop_h_kfs, "T"))
            } else {
                format!("{:.6}", crop_h.clamp(0.01, 1.0))
            };
            let rgb_lbl = format!("vc_{idx}_crgb");
            let alpha_lbl = format!("vc_{idx}_ca");
            let masked_lbl = format!("vc_{idx}_cam");
            let merged_lbl = format!("vc_{idx}_cm");
            chain.push_str(&format!(",split[{rgb_lbl}][{alpha_lbl}]"));
            video_filters.push(chain);
            video_filters.push(format!(
                "[{alpha_lbl}]alphaextract,geq=lum='if(gte(X,W*({cx_expr}))*lte(X,W*(({cx_expr})+({cw_expr})))*gte(Y,H*({cy_expr}))*lte(Y,H*(({cy_expr})+({ch_expr}))),lum(X,Y),0)'[{masked_lbl}]"
            ));
            video_filters.push(format!("[{rgb_lbl}][{masked_lbl}]alphamerge[{merged_lbl}]"));
            chain = format!("[{merged_lbl}]null");
        }

        // Rotation (animated or static)
        let rot_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Rotation);
        if rot_kfs.len() >= 2 {
            let rad_kfs: Vec<KeyframeSpec> = rot_kfs
                .iter()
                .map(|kf| KeyframeSpec {
                    id: kf.id.clone(),
                    property: kf.property,
                    time_ms: kf.time_ms,
                    value: kf.value.to_radians(),
                    easing: kf.easing,
                })
                .collect();
            let rot_expr = build_keyframe_expr(&rad_kfs, "t");
            chain.push_str(&format!(",rotate='{rot_expr}':c=none"));
        } else {
            let deg = rot_kfs
                .first()
                .map_or(layer.transform.rotation_deg, |k| k.value);
            if deg.abs() > 0.05 {
                chain.push_str(&format!(",rotate={:.5}:c=none", deg.to_radians()));
            }
        }

        // Effect stack (in user-defined order)
        let mut current_clip_stream = format!("vc_pre_{idx}");
        let mut glow_counter = 0usize;
        for effect in &layer.effects {
            match effect.kind {
                EffectKind::GaussianBlur if effect.intensity > 0.01 => {
                    chain.push_str(&format!(",gblur=sigma={:.2}", effect.intensity));
                }
                EffectKind::Border if effect.intensity >= 1.0 => {
                    let px = effect.intensity.round() as u32;
                    let hex = normalize_hex_arg(effect.color_hex.as_deref(), "#ffffff");
                    chain.push_str(&format!(
                        ",pad=w=iw+{double}:h=ih+{double}:x={px}:y={px}:color={hex}",
                        double = px * 2
                    ));
                }
                EffectKind::DropShadow if effect.intensity > 0.01 => {
                    let offset = effect
                        .secondary
                        .unwrap_or(8.0)
                        .abs()
                        .clamp(2.0, 48.0)
                        .round() as u32;
                    let hex = normalize_hex_arg(effect.color_hex.as_deref(), "#000000");
                    chain.push_str(&format!(
                        ",pad=w=iw+{offset}:h=ih+{offset}:x=0:y=0:color={hex}@{:.2}",
                        effect.intensity.clamp(0.05, 1.0)
                    ));
                }
                EffectKind::Vignette if effect.intensity > 0.01 => {
                    let angle = (0.3 + effect.intensity * 1.2).clamp(0.1, 1.5);
                    chain.push_str(&format!(",vignette=angle={angle:.3}"));
                }
                EffectKind::ChromaKey => {
                    let hex = normalize_hex_arg(effect.color_hex.as_deref(), "#00ff00");
                    let blend = effect.secondary.unwrap_or(0.08).clamp(0.0, 1.0);
                    chain.push_str(&format!(
                        ",colorkey=color={hex}:similarity={:.3}:blend={blend:.3}",
                        effect.intensity.clamp(0.01, 1.0)
                    ));
                }
                EffectKind::Glow if effect.intensity > 0.01 => {
                    let radius = effect.secondary.unwrap_or(6.0).clamp(1.0, 30.0);
                    let split_a = format!("vc_{idx}_gla_{glow_counter}");
                    let split_b = format!("vc_{idx}_glb_{glow_counter}");
                    let blur_b = format!("vc_{idx}_glblur_{glow_counter}");
                    let merged = format!("vc_{idx}_glm_{glow_counter}");
                    glow_counter += 1;
                    chain.push_str(&format!(",split[{split_a}][{split_b}]"));
                    video_filters.push(chain);
                    video_filters.push(format!("[{split_b}]gblur=sigma={radius:.2}[{blur_b}]"));
                    video_filters.push(format!(
                        "[{split_a}][{blur_b}]blend=all_mode=screen:all_opacity={:.3}[{merged}]",
                        effect.intensity.clamp(0.05, 1.0)
                    ));
                    current_clip_stream = merged.clone();
                    chain = format!("[{merged}]null");
                }
                EffectKind::Speed
                | EffectKind::GaussianBlur
                | EffectKind::Border
                | EffectKind::DropShadow
                | EffectKind::Vignette
                | EffectKind::Glow => {}
            }
        }
        let _ = current_clip_stream;

        let opacity_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Opacity);
        if opacity_kfs.len() >= 2 {
            let op_expr = build_keyframe_expr(&opacity_kfs, "T");
            let rgb_lbl = format!("vc_{idx}_orgb");
            let alpha_lbl = format!("vc_{idx}_oa");
            let mod_lbl = format!("vc_{idx}_oam");
            let merged_lbl = format!("vc_{idx}_om");
            chain.push_str(&format!(",format=rgba,split[{rgb_lbl}][{alpha_lbl}]"));
            video_filters.push(chain);
            video_filters.push(format!(
                "[{alpha_lbl}]alphaextract,geq=lum='lum(X,Y)*min(1,max(0,{op_expr}))'[{mod_lbl}]"
            ));
            video_filters.push(format!("[{rgb_lbl}][{mod_lbl}]alphamerge[{merged_lbl}]"));
            chain = format!("[{merged_lbl}]null");
        } else {
            let effective_opacity = opacity_kfs
                .first()
                .map_or(layer.transform.opacity, |k| k.value)
                .clamp(0.0, 1.0);
            if effective_opacity < 0.999 {
                chain.push_str(&format!(",colorchannelmixer=aa={effective_opacity:.3}"));
            }
        }

        if let Some(ref transition) = layer.transition_in {
            let tr_sec = f64::from(transition.duration_ms) / 1_000.0;
            match transition.kind {
                TransitionKind::Fade | TransitionKind::CrossDissolve => {
                    chain.push_str(&format!(",fade=t=in:st=0:d={tr_sec:.3}:alpha=1"));
                }
                TransitionKind::DipToBlack => {
                    chain.push_str(&format!(",fade=t=in:st=0:d={tr_sec:.3}:color=black"));
                }
                TransitionKind::Slide => {}
            }
        }

        let clip_label = format!("vc{idx}");
        chain.push_str(&format!(",setpts=PTS+{start_sec:.3}/TB[{clip_label}]"));
        video_filters.push(chain);

        // Pan X / Pan Y (keyframed or static)
        let pan_x_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::PanX);
        let pan_y_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::PanY);
        let local_t = format!("(t-{start_sec:.3})");

        let base_x = if pan_x_kfs.len() >= 2 {
            let expr = build_keyframe_expr(&pan_x_kfs, &local_t);
            format!("(W-w)/2+(({expr})*W)")
        } else {
            let px = pan_x_kfs.first().map_or(layer.transform.pan_x, |k| k.value);
            format!("(W-w)/2+({px:.4}*W)")
        };
        let y_expr = if pan_y_kfs.len() >= 2 {
            let expr = build_keyframe_expr(&pan_y_kfs, &local_t);
            format!("(H-h)/2+(({expr})*H)")
        } else {
            let py = pan_y_kfs.first().map_or(layer.transform.pan_y, |k| k.value);
            format!("(H-h)/2+({py:.4}*H)")
        };

        let x_expr = match layer.transition_in {
            Some(TransitionSpec {
                kind: TransitionKind::Slide,
                duration_ms,
            }) => {
                let tr_sec = f64::from(duration_ms) / 1_000.0;
                format!(
                    "if(lt(t-{start_sec:.3},{tr_sec:.3}),W-(W-({base_x}))*(t-{start_sec:.3})/{tr_sec:.3},{base_x})"
                )
            }
            _ => base_x,
        };

        let next_label = format!("v_stage_{idx}");
        video_filters.push(format!(
            "[{current_video_label}][{clip_label}]overlay=x='{x_expr}':y='{y_expr}':enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass:shortest=0[{next_label}]"
        ));
        current_video_label = next_label;
    }

    // Audio filter graph (clip gain/fades/speed -> per-track bus gain/pan/ducking -> master amix)
    let mut audio_filters = Vec::new();
    let mut track_bus_labels = Vec::new();
    let mut clip_counter = 0usize;

    for (track_idx, track) in audio_tracks.iter().enumerate() {
        if track.clips.is_empty() {
            continue;
        }

        let mut track_clip_labels = Vec::new();
        for clip in &track.clips {
            let input_idx = inputs.len();
            let source_dur_ms = ((f64::from(clip.duration_ms) * clip.speed)
                .round()
                .max(100.0)) as u32;
            inputs.push(FfmpegInputSpec {
                source_path: clip.source_path.clone(),
                is_still_image: false,
                source_in_ms: clip.source_in_ms,
                duration_ms: source_dur_ms,
            });

            let dur_sec = f64::from(clip.duration_ms) / 1_000.0;
            let mut chain = format!(
                "[{input_idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"
            );
            if (clip.speed - 1.0).abs() > 1e-3 {
                for factor in decompose_atempo(clip.speed) {
                    chain.push_str(&format!(",atempo={factor:.4}"));
                }
            }
            chain.push_str(&format!(
                ",atrim=duration={dur_sec:.3},asetpts=PTS-STARTPTS"
            ));

            if clip.fade_in_ms > 0 {
                let fade_in_sec = (f64::from(clip.fade_in_ms) / 1_000.0)
                    .min(dur_sec)
                    .max(0.001);
                chain.push_str(&format!(",afade=t=in:st=0:d={fade_in_sec:.3}"));
            }
            if clip.fade_out_ms > 0 {
                let fade_out_sec = (f64::from(clip.fade_out_ms) / 1_000.0)
                    .min(dur_sec)
                    .max(0.001);
                let fade_out_start = (dur_sec - fade_out_sec).max(0.0);
                chain.push_str(&format!(
                    ",afade=t=out:st={fade_out_start:.3}:d={fade_out_sec:.3}"
                ));
            }
            if clip.clip_gain_db.abs() > 0.01 {
                chain.push_str(&format!(",volume={:.2}dB", clip.clip_gain_db));
            }
            if clip.start_ms > 0 {
                chain.push_str(&format!(",adelay={0}|{0}", clip.start_ms));
            }
            chain.push_str(&format!(
                ",apad=whole_dur={total_sec:.3},atrim=duration={total_sec:.3},asetpts=PTS-STARTPTS"
            ));

            let label = format!("ac{clip_counter}");
            clip_counter += 1;
            chain.push_str(&format!("[{label}]"));
            audio_filters.push(chain);
            track_clip_labels.push(label);
        }

        let track_base_label = if track_clip_labels.len() == 1 {
            track_clip_labels[0].clone()
        } else {
            let joined_clips: String = track_clip_labels
                .iter()
                .map(|label| format!("[{label}]"))
                .collect();
            let mixed_label = format!("at_mix_{track_idx}");
            audio_filters.push(format!(
                "{joined_clips}amix=inputs={}:duration=first:normalize=0,atrim=duration={total_sec:.3},asetpts=PTS-STARTPTS[{mixed_label}]",
                track_clip_labels.len()
            ));
            mixed_label
        };

        let mut track_ops = Vec::new();
        let track_gain_db = track.effective_gain_db();
        if track_gain_db.abs() > 0.01 {
            track_ops.push(format!("volume={track_gain_db:.2}dB"));
        }
        if track.pan.abs() > 1e-4 {
            track_ops.push(build_stereo_pan_filter(track.pan));
        }
        for window in &track.ducking_windows {
            track_ops.push(build_ducking_volume_filter(window));
        }

        if track_ops.is_empty() {
            track_bus_labels.push(track_base_label);
        } else {
            let track_label = format!("at{track_idx}");
            audio_filters.push(format!(
                "[{track_base_label}]{}[{track_label}]",
                track_ops.join(",")
            ));
            track_bus_labels.push(track_label);
        }
    }

    let has_audio_output = !track_bus_labels.is_empty();
    if track_bus_labels.len() == 1 {
        audio_filters.push(format!(
            "[{}]atrim=duration={total_sec:.3}[aout]",
            track_bus_labels[0]
        ));
    } else if track_bus_labels.len() > 1 {
        let joined: String = track_bus_labels
            .iter()
            .map(|label| format!("[{label}]"))
            .collect();
        audio_filters.push(format!(
            "{joined}amix=inputs={}:duration=first:normalize=0,atrim=duration={total_sec:.3}[aout]",
            track_bus_labels.len()
        ));
    }

    // Plain video output (compatible with all FFmpeg builds including without libfreetype)
    let mut plain_graph = video_filters.clone();
    plain_graph.push(format!("[{current_video_label}]format=yuv420p[vout]"));
    plain_graph.extend(audio_filters.clone());

    // Burn-in subtitle drawtext variant (used when host FFmpeg supports drawtext)
    let mut drawtext_graph = video_filters.clone();
    if subtitle_drawtext_filters.is_empty() {
        drawtext_graph.push(format!("[{current_video_label}]format=yuv420p[vout]"));
    } else {
        let chain = subtitle_drawtext_filters.join(",");
        drawtext_graph.push(format!(
            "[{current_video_label}]{chain},format=yuv420p[vout]"
        ));
    }
    drawtext_graph.extend(audio_filters.clone());

    BuiltFilterGraph {
        inputs,
        filter_complex: plain_graph.join(";"),
        filter_complex_with_drawtext: drawtext_graph.join(";"),
        base_video_filters: video_filters,
        final_video_label: current_video_label,
        audio_filters,
        has_audio_output,
    }
}

fn sorted_keyframes(keyframes: &[KeyframeSpec], property: KeyframeProperty) -> Vec<KeyframeSpec> {
    let mut matched: Vec<KeyframeSpec> = keyframes
        .iter()
        .filter(|kf| kf.property == property)
        .cloned()
        .collect();
    matched.sort_by_key(|kf| kf.time_ms);
    matched
}

/// Builds a piecewise FFmpeg expression interpolating `keyframes` using `time_var` (seconds).
fn build_keyframe_expr(keyframes: &[KeyframeSpec], time_var: &str) -> String {
    if keyframes.is_empty() {
        return "0".to_string();
    }
    if keyframes.len() == 1 {
        return format!("{:.4}", keyframes[0].value);
    }

    let first = &keyframes[0];
    let last = &keyframes[keyframes.len() - 1];
    let mut expr = format!("{:.4}", last.value);

    for pair in keyframes.windows(2).rev() {
        let k0 = &pair[0];
        let k1 = &pair[1];
        let t0 = f64::from(k0.time_ms) / 1_000.0;
        let t1 = f64::from(k1.time_ms) / 1_000.0;
        let dt = (t1 - t0).max(0.001);
        let u = format!("(({time_var}-{t0:.3})/{dt:.3})");
        let easing = if k0.easing != EasingKind::Linear {
            k0.easing
        } else {
            k1.easing
        };
        let eased = match easing {
            EasingKind::Linear => u,
            EasingKind::EaseIn => format!("pow({u},2)"),
            EasingKind::EaseOut => format!("(1-pow(1-{u},2))"),
            EasingKind::EaseInOut => format!("(pow({u},2)*(3-2*{u}))"),
        };
        let seg = format!("{:.4}+({:.4})*{eased}", k0.value, k1.value - k0.value);
        expr = format!("if(lte({time_var},{t1:.3}),{seg},{expr})");
    }

    let t_first = f64::from(first.time_ms) / 1_000.0;
    format!("if(lte({time_var},{t_first:.3}),{:.4},{expr})", first.value)
}

/// Decomposes an arbitrary speed multiplier into chained FFmpeg `atempo` factors in `[0.5, 2.0]`.
fn decompose_atempo(speed: f64) -> Vec<f64> {
    let mut rem = speed.clamp(0.1, 8.0);
    let mut factors = Vec::new();
    while rem > 2.0 {
        factors.push(2.0);
        rem /= 2.0;
    }
    while rem < 0.5 {
        factors.push(0.5);
        rem /= 0.5;
    }
    factors.push(rem);
    factors
}

fn build_eq_filter(adj: &ClipColorAdjustment) -> Option<String> {
    let is_neutral = adj.exposure.abs() < 1e-4
        && adj.contrast.abs() < 1e-4
        && adj.highlights.abs() < 1e-4
        && adj.shadows.abs() < 1e-4
        && adj.saturation.abs() < 1e-4;
    if is_neutral {
        return None;
    }

    let brightness =
        (adj.exposure * 0.12 + adj.shadows * 0.08 - adj.highlights * 0.04).clamp(-1.0, 1.0);
    let contrast = (1.0 + adj.contrast * 0.5).clamp(0.1, 3.0);
    let saturation = (1.0 + adj.saturation).clamp(0.0, 3.0);
    let gamma = (1.0 + adj.shadows * 0.25 - adj.highlights * 0.15).clamp(0.1, 3.0);

    Some(format!(
        "eq=brightness={brightness:.3}:contrast={contrast:.3}:saturation={saturation:.3}:gamma={gamma:.3}"
    ))
}

fn build_colorbalance_filter(adj: &ClipColorAdjustment) -> Option<String> {
    if adj.temperature.abs() < 1e-4 && adj.tint.abs() < 1e-4 {
        return None;
    }
    let rs = (adj.temperature * 0.25).clamp(-1.0, 1.0);
    let bs = (-adj.temperature * 0.25).clamp(-1.0, 1.0);
    let gs = (adj.tint * 0.25).clamp(-1.0, 1.0);
    Some(format!("colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}"))
}

fn build_stereo_pan_filter(pan: f64) -> String {
    let clamped = pan.clamp(-1.0, 1.0);
    let left_gain = (1.0 - clamped).clamp(0.0, 1.0);
    let right_gain = (1.0 + clamped).clamp(0.0, 1.0);
    format!("pan=stereo|c0={left_gain:.4}*c0|c1={right_gain:.4}*c1")
}

fn build_ducking_volume_filter(window: &DuckingWindow) -> String {
    let linear_gain = 10f64.powf(window.attenuation_db / 20.0);
    let t0 = f64::from(window.start_ms) / 1_000.0;
    let t1 = f64::from(window.end_ms) / 1_000.0;
    let attack = f64::from(window.attack_ms.max(1)) / 1_000.0;
    let release = f64::from(window.release_ms.max(1)) / 1_000.0;
    let t_pre = (t0 - attack).max(0.0);
    let t_post = t1 + release;

    format!(
        "volume='if(between(t,{t0:.3},{t1:.3}),{linear_gain:.4},if(between(t,{t_pre:.3},{t0:.3}),1-(1-{linear_gain:.4})*(t-{t_pre:.3})/{attack:.3},if(between(t,{t1:.3},{t_post:.3}),{linear_gain:.4}+(1-{linear_gain:.4})*(t-{t1:.3})/{release:.3},1)))':eval=frame"
    )
}

fn normalize_hex_arg(raw: Option<&str>, fallback: &str) -> String {
    let trimmed = raw.unwrap_or(fallback).trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{trimmed}")
    } else {
        fallback.to_string()
    }
}

fn is_still_image_path(path: &str) -> bool {
    path.rsplit('.')
        .next()
        .is_some_and(|ext| STILL_IMAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

fn round_even_px(value: f64) -> u32 {
    let rounded = (value.round().max(2.0)) as u32;
    if rounded.is_multiple_of(2) {
        rounded
    } else {
        rounded.saturating_add(1)
    }
}

fn preset_key(preset: AudioMixPreset) -> &'static str {
    match preset {
        AudioMixPreset::FullMix => "full_mix",
        AudioMixPreset::MusicOnly => "music_only",
        AudioMixPreset::VoiceOnly => "voice_only",
    }
}
