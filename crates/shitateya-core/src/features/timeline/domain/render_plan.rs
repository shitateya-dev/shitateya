use serde::{Deserialize, Serialize};

use super::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, LyricsCue, TimelineError, TimelineSequence,
    TrackKind, TransitionKind, TransitionSpec, VideoExportSpec,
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
    pub transform: ClipTransform,
    pub adjustment: ClipColorAdjustment,
    pub transition_in: Option<TransitionSpec>,
    pub scaled_width: u32,
    pub scaled_height: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioClipPlan {
    pub clip_id: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub effective_base_db: f64,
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
    pub clips: Vec<AudioClipPlan>,
    pub ducking_windows: Vec<DuckingWindow>,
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
    pub include_lyrics: bool,
    pub audible_track_ids: Vec<String>,
    pub active_ducking_rule_ids: Vec<String>,
    pub video_layers: Vec<VideoLayerPlan>,
    pub audio_tracks: Vec<AudioTrackPlan>,
    pub lyrics_cues: Vec<LyricsCue>,
    pub inputs: Vec<FfmpegInputSpec>,
    pub filter_complex: String,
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
        let lyrics_cues = if spec.include_lyrics {
            collect_lyrics_cues(sequence)
        } else {
            Vec::new()
        };

        let total_duration_ms = sequence.total_duration_ms();
        let (inputs, filter_complex, has_audio_output) = build_filter_graph(
            spec.width,
            spec.height,
            spec.fps,
            total_duration_ms,
            &video_layers,
            &audio_tracks,
        );

        let audio_clip_count: usize = audio_tracks.iter().map(|t| t.clips.len()).sum();
        let summary = format!(
            "scale={}x{},fps={},preset={},audible_tracks={},ducking_rules={},lyrics={},video_clips={},audio_clips={},lyrics_cues={}",
            spec.width,
            spec.height,
            spec.fps,
            preset_key(spec.mix_preset),
            audible_track_ids.len(),
            active_ducking_rule_ids.len(),
            spec.include_lyrics,
            video_layers.len(),
            audio_clip_count,
            lyrics_cues.len()
        );

        Ok(Self {
            project_id: sequence.project_id.clone(),
            output_path: spec.output_path.clone(),
            width: spec.width,
            height: spec.height,
            fps: spec.fps,
            total_duration_ms,
            mix_preset: spec.mix_preset,
            include_lyrics: spec.include_lyrics,
            audible_track_ids,
            active_ducking_rule_ids,
            video_layers,
            audio_tracks,
            lyrics_cues,
            inputs,
            filter_complex,
            has_audio_output,
            summary,
        })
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
        if !self.include_lyrics || self.lyrics_cues.is_empty() {
            return None;
        }
        let mut out = String::new();
        for (index, cue) in self.lyrics_cues.iter().enumerate() {
            out.push_str(&format!(
                "{}\n{} --> {}\n{}\n\n",
                index + 1,
                format_srt_timestamp(cue.start_ms),
                format_srt_timestamp(cue.end_ms),
                cue.text.trim()
            ));
        }
        Some(out)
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
        if track.kind != TrackKind::Video || track.muted {
            continue;
        }
        let mut clips: Vec<_> = track.clips.iter().filter(|clip| !clip.muted).collect();
        clips.sort_by_key(|clip| clip.start_ms);

        for clip in clips {
            let scaled_width = round_even_px(
                (f64::from(out_width) * clip.transform.zoom)
                    .clamp(16.0, f64::from(out_width.saturating_mul(4))),
            );
            let scaled_height = round_even_px(
                (f64::from(out_height) * clip.transform.zoom)
                    .clamp(16.0, f64::from(out_height.saturating_mul(4))),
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
                transform: clip.transform.clone(),
                adjustment: clip.adjustment.clone(),
                transition_in: clip.transition_in.clone(),
                scaled_width,
                scaled_height,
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

        let mut clips: Vec<AudioClipPlan> = track
            .clips
            .iter()
            .filter(|clip| !clip.muted)
            .map(|clip| AudioClipPlan {
                clip_id: clip.id.clone(),
                source_path: clip.source_path.clone(),
                start_ms: clip.start_ms,
                duration_ms: clip.duration_ms,
                source_in_ms: clip.source_in_ms,
                effective_base_db: track.volume_db + clip.volume_db,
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
            clips,
            ducking_windows,
        });
    }

    plans
}

fn collect_lyrics_cues(sequence: &TimelineSequence) -> Vec<LyricsCue> {
    let mut cues: Vec<LyricsCue> = sequence
        .tracks
        .iter()
        .filter(|track| track.kind == TrackKind::Lyrics && !track.muted)
        .flat_map(|track| track.lyrics_cues.iter().cloned())
        .collect();
    cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms));
    cues
}

fn build_filter_graph(
    width: u32,
    height: u32,
    fps: u32,
    total_duration_ms: u32,
    video_layers: &[VideoLayerPlan],
    audio_tracks: &[AudioTrackPlan],
) -> (Vec<FfmpegInputSpec>, String, bool) {
    let total_sec = f64::from(total_duration_ms.max(1_000)) / 1_000.0;
    let mut inputs = Vec::new();
    let mut filters = Vec::new();

    // Base black canvas at target resolution and framerate
    filters.push(format!(
        "color=c=black:s={width}x{height}:r={fps}:d={total_sec:.3}[v_base]"
    ));

    let mut current_video_label = "v_base".to_string();

    for (idx, layer) in video_layers.iter().enumerate() {
        let input_idx = inputs.len();
        inputs.push(FfmpegInputSpec {
            source_path: layer.source_path.clone(),
            is_still_image: layer.is_still_image,
            source_in_ms: layer.source_in_ms,
            duration_ms: layer.duration_ms,
        });

        let start_sec = f64::from(layer.start_ms) / 1_000.0;
        let end_sec = f64::from(layer.start_ms.saturating_add(layer.duration_ms)) / 1_000.0;

        let mut chain = format!("[{input_idx}:v]fps={fps},setpts=PTS-STARTPTS");

        if requires_crop(&layer.transform) {
            chain.push_str(&format!(
                ",crop=w=max(2\\,trunc(iw*{cw:.6}/2)*2):h=max(2\\,trunc(ih*{ch:.6}/2)*2):x=trunc(iw*{cx:.6}):y=trunc(ih*{cy:.6})",
                cw = layer.transform.crop_width,
                ch = layer.transform.crop_height,
                cx = layer.transform.crop_x,
                cy = layer.transform.crop_y
            ));
        }

        chain.push_str(&format!(
            ",scale={w}:{h}:force_original_aspect_ratio=decrease",
            w = layer.scaled_width,
            h = layer.scaled_height
        ));

        if let Some(eq_filter) = build_eq_filter(&layer.adjustment) {
            chain.push(',');
            chain.push_str(&eq_filter);
        }
        if let Some(cb_filter) = build_colorbalance_filter(&layer.adjustment) {
            chain.push(',');
            chain.push_str(&cb_filter);
        }

        chain.push_str(",format=rgba");
        if layer.transform.opacity < 0.999 {
            chain.push_str(&format!(
                ",colorchannelmixer=aa={:.3}",
                layer.transform.opacity
            ));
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
        filters.push(chain);

        let base_x = format!("(W-w)/2+({:.4}*W)", layer.transform.pan_x);
        let y_expr = format!("(H-h)/2+({:.4}*H)", layer.transform.pan_y);
        let x_expr = match layer.transition_in {
            Some(TransitionSpec {
                kind: TransitionKind::Slide,
                duration_ms,
            }) => {
                let tr_sec = f64::from(duration_ms) / 1_000.0;
                format!(
                    "if(lt(t-{start_sec:.3}\\,{tr_sec:.3})\\,W-(W-({base_x}))*(t-{start_sec:.3})/{tr_sec:.3}\\,{base_x})"
                )
            }
            _ => base_x,
        };

        let next_label = format!("v_stage_{idx}");
        filters.push(format!(
            "[{current_video_label}][{clip_label}]overlay=x='{x_expr}':y='{y_expr}':enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass:shortest=0[{next_label}]"
        ));
        current_video_label = next_label;
    }

    filters.push(format!("[{current_video_label}]format=yuv420p[vout]"));

    // Audio filter graph (multi-track mix + active ducking envelopes)
    let mut audio_labels = Vec::new();
    for track in audio_tracks {
        for clip in &track.clips {
            let input_idx = inputs.len();
            inputs.push(FfmpegInputSpec {
                source_path: clip.source_path.clone(),
                is_still_image: false,
                source_in_ms: clip.source_in_ms,
                duration_ms: clip.duration_ms,
            });

            let mut chain = format!(
                "[{input_idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"
            );
            if clip.effective_base_db.abs() > 0.01 {
                chain.push_str(&format!(",volume={:.2}dB", clip.effective_base_db));
            }
            if clip.start_ms > 0 {
                chain.push_str(&format!(",adelay={0}|{0}", clip.start_ms));
            }
            chain.push_str(&format!(",apad=whole_dur={total_sec:.3}"));

            for window in &track.ducking_windows {
                chain.push(',');
                chain.push_str(&build_ducking_volume_filter(window));
            }

            let label = format!("ac{}", audio_labels.len());
            chain.push_str(&format!("[{label}]"));
            filters.push(chain);
            audio_labels.push(label);
        }
    }

    let has_audio_output = !audio_labels.is_empty();
    if audio_labels.len() == 1 {
        filters.push(format!(
            "[{}]atrim=duration={total_sec:.3}[aout]",
            audio_labels[0]
        ));
    } else if audio_labels.len() > 1 {
        let joined: String = audio_labels
            .iter()
            .map(|label| format!("[{label}]"))
            .collect();
        filters.push(format!(
            "{joined}amix=inputs={}:duration=first:normalize=0,atrim=duration={total_sec:.3}[aout]",
            audio_labels.len()
        ));
    }

    (inputs, filters.join(";"), has_audio_output)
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

fn requires_crop(transform: &ClipTransform) -> bool {
    transform.crop_x > 1e-4
        || transform.crop_y > 1e-4
        || transform.crop_width < 0.999_9
        || transform.crop_height < 0.999_9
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

fn format_srt_timestamp(ms: u32) -> String {
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02},{millis:03}")
}
