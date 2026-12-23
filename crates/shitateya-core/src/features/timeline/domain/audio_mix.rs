use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::audio_dsp::{
    clamp_brickwall_stereo, constant_power_pan_gains, equal_power_fade_in, equal_power_fade_out,
    evaluate_pan_keyframes, evaluate_volume_keyframes_gain, pitch_shift_stereo_pcm,
    ClipAudioDspProcessor,
};
use super::render_plan::{collect_audio_tracks, AudioClipPlan, AudioTrackPlan, DuckingWindow};
use super::voice_cleanup::{VoiceCleanupProcessor, VoiceCleanupSpec};
use super::{AudioMixPreset, TimelineRenderPlan, TimelineSequence};

pub const AUDIO_SAMPLE_RATE: u32 = 48_000;
pub const AUDIO_CHANNELS: usize = 2;
pub const DEFAULT_PREVIEW_CHUNK_FRAMES: usize = 2_048;
pub const MAX_PREVIEW_CHUNK_FRAMES: usize = 48_000 * 10;

/// Binary envelope magic (`SHAU`) for zero-copy preview PCM chunk delivery over
/// the custom `shitateya-media://` protocol.
pub const AUDIO_CHUNK_MAGIC: [u8; 4] = *b"SHAU";
pub const AUDIO_CHUNK_HEADER_BYTES: usize = 32;
pub const AUDIO_CHUNK_FLAG_CLIPPING: u32 = 1 << 0;
pub const AUDIO_CHUNK_FLAG_HAS_AUDIO: u32 = 1 << 1;

/// Pure audio mix plan derived directly from `TimelineSequence` (or `TimelineRenderPlan`).
/// Both preview playback and video export render through this exact same plan and
/// sample-mixing math so preview and export never diverge.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioMixPlan {
    pub project_id: String,
    pub revision: u32,
    pub mix_preset: AudioMixPreset,
    pub total_duration_ms: u32,
    pub audible_track_ids: Vec<String>,
    pub tracks: Vec<AudioTrackPlan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master_voice_cleanup: Option<VoiceCleanupSpec>,
    pub has_audio_output: bool,
}

impl AudioMixPlan {
    pub fn from_sequence(sequence: &TimelineSequence, mix_preset: AudioMixPreset) -> Self {
        let expanded = sequence.expanded_for_evaluation();
        let sequence = expanded.as_ref();
        let audible_track_ids = sequence.audible_track_ids(mix_preset);
        let active_rules = sequence.active_ducking_rules(mix_preset);
        let tracks = collect_audio_tracks(sequence, &audible_track_ids, &active_rules, mix_preset);
        let has_audio_output = tracks.iter().any(|track| !track.clips.is_empty());
        Self {
            project_id: sequence.project_id.clone(),
            revision: sequence.revision,
            mix_preset,
            total_duration_ms: sequence.total_duration_ms(),
            audible_track_ids,
            tracks,
            master_voice_cleanup: sequence.track_voice_cleanup("master").cloned(),
            has_audio_output,
        }
    }

    pub fn from_render_plan(plan: &TimelineRenderPlan) -> Self {
        Self {
            project_id: plan.project_id.clone(),
            revision: 0,
            mix_preset: plan.mix_preset,
            total_duration_ms: plan.total_duration_ms,
            audible_track_ids: plan.audible_track_ids.clone(),
            tracks: plan.audio_tracks.clone(),
            master_voice_cleanup: plan.master_voice_cleanup.clone(),
            has_audio_output: plan.has_audio_output,
        }
    }

    /// Total frames at 48 kHz matching export duration (`total_duration_ms.max(1000)`).
    pub fn total_frames(&self) -> u64 {
        ms_to_frames(self.total_duration_ms.max(1_000))
    }

    /// Returns clips whose active timeline span (including any natural spatial
    /// reverb/echo ring-out tail) overlaps `[start_frame, start_frame + frame_count)`.
    pub fn clips_overlapping_window(
        &self,
        start_frame: u64,
        frame_count: usize,
    ) -> Vec<&AudioClipPlan> {
        if frame_count == 0 {
            return Vec::new();
        }
        let end_frame = start_frame.saturating_add(frame_count as u64);
        let total_frames = self.total_frames();
        let mut overlapping = Vec::new();
        for track in &self.tracks {
            for clip in &track.clips {
                let clip_start = clip_start_frame(clip);
                let clip_body_end = clip_start.saturating_add(ms_to_frames(clip.duration_ms));
                let tail_frames = ms_to_frames(clip.audio_dsp.spatial_tail_extension_ms());
                let clip_active_end = if tail_frames > 0 {
                    clip_body_end
                        .saturating_add(tail_frames)
                        .min(total_frames.max(clip_body_end))
                } else {
                    clip_body_end
                };
                if clip_active_end <= clip_start {
                    continue;
                }
                if clip_start < end_frame && start_frame < clip_active_end {
                    overlapping.push(clip);
                }
            }
        }
        overlapping
    }
}

/// Decoded 48 kHz stereo interleaved `f32` PCM for one `AudioClipPlan`
/// (already trimmed, resampled to 48 kHz stereo, and speed/speed-ramp adjusted).
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedClipAudio {
    pub samples: Vec<f32>,
}

impl DecodedClipAudio {
    pub fn empty() -> Self {
        Self {
            samples: Vec::new(),
        }
    }

    pub fn from_interleaved(samples: Vec<f32>) -> Self {
        let usable = samples.len() - (samples.len() % AUDIO_CHANNELS);
        Self {
            samples: samples[..usable].to_vec(),
        }
    }

    pub fn frames(&self) -> usize {
        self.samples.len() / AUDIO_CHANNELS
    }
}

/// Real mixed peak telemetry for a single audio track over a rendered chunk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioTrackPeakTelemetry {
    pub track_id: String,
    pub peak_left: f32,
    pub peak_right: f32,
    pub clipping: bool,
    pub max_ducking_attenuation_db: f64,
}

/// One rendered PCM window from the unified Rust audio engine, with exact peak
/// and clipping telemetry computed directly from the mixed samples.
#[derive(Debug, Clone, PartialEq)]
pub struct RenderedAudioChunk {
    pub project_id: String,
    pub revision: u32,
    pub mix_preset: AudioMixPreset,
    pub sample_rate: u32,
    pub channels: u16,
    pub start_frame: u64,
    pub frame_count: usize,
    pub total_frames: u64,
    pub has_audio_output: bool,
    pub samples: Vec<f32>,
    pub master_peak_left: f32,
    pub master_peak_right: f32,
    pub master_clipping: bool,
    pub tracks: Vec<AudioTrackPeakTelemetry>,
}

/// Decoded header metadata from the binary `SHAU` chunk envelope.
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedBinaryAudioChunk {
    pub sample_rate: u32,
    pub channels: u16,
    pub frame_count: usize,
    pub master_peak_left: f32,
    pub master_peak_right: f32,
    pub master_clipping: bool,
    pub has_audio_output: bool,
    pub revision: u32,
    pub samples: Vec<f32>,
}

#[inline]
pub fn ms_to_frames(ms: u32) -> u64 {
    // 48_000 Hz / 1_000 ms == 48 frames per millisecond (exact integer)
    u64::from(ms) * u64::from(AUDIO_SAMPLE_RATE / 1_000)
}

#[inline]
fn clip_start_frame(clip: &AudioClipPlan) -> u64 {
    clip.start_sample_override
        .unwrap_or_else(|| ms_to_frames(clip.start_ms))
}

#[inline]
fn sanitize_f32(v: f32) -> f32 {
    if !v.is_finite() || v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn sanitize_f64(v: f64) -> f64 {
    if !v.is_finite() || v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
pub fn db_to_linear_gain(db: f64) -> f64 {
    if db.is_nan() {
        return 1.0;
    }
    let gain = 10_f64.powf(db / 20.0);
    if gain.is_finite() {
        gain
    } else if db.is_sign_negative() {
        0.0
    } else {
        1.0
    }
}

/// Exact stereo pan law shared with the FFmpeg pan filter (`c0 = clamp(1-pan,0,1)`, `c1 = clamp(1+pan,0,1)`).
#[inline]
pub fn stereo_pan_gains(pan: f64) -> (f64, f64) {
    if !pan.is_finite() || pan.abs() <= 1e-4 {
        return (1.0, 1.0);
    }
    let clamped = pan.clamp(-1.0, 1.0);
    (
        (1.0 - clamped).clamp(0.0, 1.0),
        (1.0 + clamped).clamp(0.0, 1.0),
    )
}

/// Continuous linear ducking gain at timestamp `time_sec`, matching the FFmpeg
/// ducking volume envelope (`1.0` outside, linear ramp in `[t_pre, t0]`,
/// constant `10^(attenuation_db/20)` in `[t0, t1]`, linear recovery in `[t1, t_post]`).
#[inline]
pub fn ducking_window_linear_gain(window: &DuckingWindow, time_sec: f64) -> f64 {
    if !time_sec.is_finite() || window.end_ms < window.start_ms {
        return 1.0;
    }
    let att_db = if window.attenuation_db.is_finite() {
        window.attenuation_db.clamp(-240.0, 20.0)
    } else {
        0.0
    };
    let linear_gain = sanitize_f64(db_to_linear_gain(att_db));
    let t0 = f64::from(window.start_ms) / 1_000.0;
    let t1 = f64::from(window.end_ms) / 1_000.0;
    if time_sec >= t0 && time_sec <= t1 {
        return linear_gain;
    }
    let attack = f64::from(window.attack_ms.max(1)) / 1_000.0;
    let t_pre = (t0 - attack).max(0.0);
    if time_sec >= t_pre && time_sec < t0 {
        return sanitize_f64(1.0 - (1.0 - linear_gain) * (time_sec - t_pre) / attack);
    }
    let release = f64::from(window.release_ms.max(1)) / 1_000.0;
    let t_post = t1 + release;
    if time_sec > t1 && time_sec <= t_post {
        return sanitize_f64(linear_gain + (1.0 - linear_gain) * (time_sec - t1) / release);
    }
    1.0
}

/// Resolves per-clip equal-power crossfade-in and crossfade-out frame durations on a single track.
///
/// Honors each clip's explicit `crossfade_in_ms` / `crossfade_out_ms`, and when two clips overlap
/// on the same track with a crossfade configured on either side of the seam, automatically pairs
/// the matching opposite equal-power curve across the overlap window so transitions stay smooth
/// with constant power (`sin^2 + cos^2 = 1`) and zero click/pop discontinuities.
fn resolve_track_crossfade_frames(clips: &[AudioClipPlan]) -> Vec<(u64, u64)> {
    let mut resolved: Vec<(u64, u64)> = clips
        .iter()
        .map(|clip| {
            let dur_frames = ms_to_frames(clip.duration_ms);
            let xfade_in = ms_to_frames(clip.audio_dsp.crossfade_in_ms).min(dur_frames);
            let xfade_out = ms_to_frames(clip.audio_dsp.crossfade_out_ms).min(dur_frames);
            (xfade_in, xfade_out)
        })
        .collect();

    for (i, clip_a) in clips.iter().enumerate() {
        let a_start = clip_start_frame(clip_a);
        let a_dur = ms_to_frames(clip_a.duration_ms);
        let a_end = a_start.saturating_add(a_dur);
        for (j, clip_b) in clips.iter().enumerate().skip(i + 1) {
            let b_start = clip_start_frame(clip_b);
            let b_dur = ms_to_frames(clip_b.duration_ms);
            let b_end = b_start.saturating_add(b_dur);
            if b_start >= a_end || a_start >= b_end {
                continue;
            }
            let overlap_frames = a_end.min(b_end).saturating_sub(a_start.max(b_start));
            if overlap_frames == 0 {
                continue;
            }
            let (out_idx, in_idx) = if a_start <= b_start { (i, j) } else { (j, i) };
            let out_req = resolved[out_idx].1;
            let in_req = resolved[in_idx].0;
            if out_req == 0 && in_req > 0 {
                let paired = in_req.min(overlap_frames);
                resolved[out_idx].1 = resolved[out_idx].1.max(paired);
            } else if in_req == 0 && out_req > 0 {
                let paired = out_req.min(overlap_frames);
                resolved[in_idx].0 = resolved[in_idx].0.max(paired);
            }
        }
    }

    resolved
}

/// Mixes `frame_count` stereo frames starting at `start_frame` (48 kHz) from
/// `plan` and `decoded_clips` (keyed by `AudioClipPlan::clip_id`).
///
/// Signal path (exact match for preview and export):
/// 1. For each audible track, sum ALL clips overlapping the window (supports unlimited
///    overlapping clips on the same track with `normalize=0`), applying per-clip DSP
///    (noise reduction -> 3-band EQ + HPF -> compressor + `-0.5 dBFS` brickwall limiter),
///    `clip_gain_db`, time-varying `volume_keyframes`, linear fades, and equal-power
///    (`sin`/`cos`) crossfades.
/// 2. Apply track gain (`volume_db + gain_db`), linear stereo pan, and active ducking
///    windows to the summed track bus.
/// 3. Sum all track buses into the master stereo buffer with `normalize=0` and NO
///    master limiter, recording real per-track and master peak & clipping (`> 1.0`) telemetry.
pub fn mix_audio_window(
    plan: &AudioMixPlan,
    decoded_clips: &HashMap<String, Arc<DecodedClipAudio>>,
    start_frame: u64,
    frame_count: usize,
) -> RenderedAudioChunk {
    let total_frames = plan.total_frames();
    let sample_len = frame_count.saturating_mul(AUDIO_CHANNELS);
    let mut master = vec![0.0_f32; sample_len];
    let mut track_telemetry = Vec::with_capacity(plan.tracks.len());

    if frame_count == 0 {
        return RenderedAudioChunk {
            project_id: plan.project_id.clone(),
            revision: plan.revision,
            mix_preset: plan.mix_preset,
            sample_rate: AUDIO_SAMPLE_RATE,
            channels: AUDIO_CHANNELS as u16,
            start_frame,
            frame_count: 0,
            total_frames,
            has_audio_output: plan.has_audio_output,
            samples: master,
            master_peak_left: 0.0,
            master_peak_right: 0.0,
            master_clipping: false,
            tracks: track_telemetry,
        };
    }

    let window_end = start_frame.saturating_add(frame_count as u64);
    let mut track_buf = vec![0.0_f32; sample_len];

    for track in &plan.tracks {
        track_buf.fill(0.0);
        let track_crossfades = resolve_track_crossfade_frames(&track.clips);

        for (clip_idx, clip) in track.clips.iter().enumerate() {
            let clip_start = clip_start_frame(clip);
            let clip_dur_frames = ms_to_frames(clip.duration_ms);
            let clip_end = clip_start.saturating_add(clip_dur_frames);
            let tail_frames = ms_to_frames(clip.audio_dsp.spatial_tail_extension_ms());
            let clip_max_end = if tail_frames > 0 {
                clip_end
                    .saturating_add(tail_frames)
                    .min(total_frames.max(clip_end))
            } else {
                clip_end
            };

            if clip_start >= window_end || clip_max_end <= start_frame {
                continue;
            }
            let Some(decoded) = decoded_clips.get(&clip.clip_id) else {
                continue;
            };
            let decoded_frames = decoded.frames() as u64;
            if decoded_frames == 0 {
                continue;
            }

            let usable_frames_u64 = clip_dur_frames.min(decoded_frames);
            let effective_clip_end = clip_start.saturating_add(usable_frames_u64);
            let effective_tail_end = if tail_frames > 0 {
                effective_clip_end
                    .saturating_add(tail_frames)
                    .min(total_frames.max(effective_clip_end))
            } else {
                effective_clip_end
            };
            let actual_tail_frames = effective_tail_end.saturating_sub(effective_clip_end);
            let tail_fade_frames = ms_to_frames(15).min(actual_tail_frames);
            let tail_fade_start_pos = actual_tail_frames.saturating_sub(tail_fade_frames);

            let mix_start = start_frame.max(clip_start);
            let mix_end = window_end.min(effective_tail_end);
            if mix_start >= mix_end {
                continue;
            }

            let clip_gain = if clip.clip_gain_db.abs() > 0.01 {
                db_to_linear_gain(clip.clip_gain_db)
            } else {
                1.0
            };

            let dur_sec = f64::from(clip.duration_ms) / 1_000.0;
            let fade_in_frames = if clip.fade_in_ms > 0 {
                let fade_in_sec = (f64::from(clip.fade_in_ms) / 1_000.0)
                    .min(dur_sec)
                    .max(0.001);
                (fade_in_sec * f64::from(AUDIO_SAMPLE_RATE)).round() as u64
            } else {
                0
            };
            let (fade_out_start_frame, fade_out_frames) = if clip.fade_out_ms > 0 {
                let fade_out_sec = (f64::from(clip.fade_out_ms) / 1_000.0)
                    .min(dur_sec)
                    .max(0.001);
                let fade_out_start_sec = (dur_sec - fade_out_sec).max(0.0);
                (
                    (fade_out_start_sec * f64::from(AUDIO_SAMPLE_RATE)).round() as u64,
                    (fade_out_sec * f64::from(AUDIO_SAMPLE_RATE)).round() as u64,
                )
            } else {
                (u64::MAX, 0)
            };

            let (xfade_in_frames, xfade_out_frames) = track_crossfades[clip_idx];
            let xfade_out_start_frame = if xfade_out_frames > 0 {
                clip_dur_frames.saturating_sub(xfade_out_frames)
            } else {
                u64::MAX
            };

            let has_fades = fade_in_frames > 0 || fade_out_frames > 0;
            let has_xfades = xfade_in_frames > 0 || xfade_out_frames > 0;
            let has_volume_kfs = !clip.audio_dsp.volume_keyframes.is_empty();
            let has_pan_kfs = !clip.audio_dsp.pan_keyframes.is_empty();
            let usable_frames = usable_frames_u64 as usize;
            let pitched_storage = if clip.audio_dsp.has_pitch_shift() {
                Some(pitch_shift_stereo_pcm(
                    &decoded.samples[..usable_frames * AUDIO_CHANNELS],
                    AUDIO_SAMPLE_RATE,
                    clip.audio_dsp.pitch_semitones,
                ))
            } else {
                None
            };
            let src_samples: &[f32] = pitched_storage.as_deref().unwrap_or(&decoded.samples);

            let eval_fade_envelope = |local_frame: u64| -> f64 {
                let mut env = 1.0;
                if has_fades {
                    if fade_in_frames > 0 && local_frame < fade_in_frames {
                        env *= local_frame as f64 / fade_in_frames as f64;
                    }
                    if fade_out_frames > 0 && local_frame >= fade_out_start_frame {
                        let into_out = local_frame - fade_out_start_frame;
                        if into_out >= fade_out_frames {
                            env = 0.0;
                        } else {
                            env *= 1.0 - (into_out as f64 / fade_out_frames as f64);
                        }
                    }
                }
                if has_xfades {
                    if xfade_in_frames > 0 && local_frame < xfade_in_frames {
                        env *= equal_power_fade_in(local_frame as f64 / xfade_in_frames as f64);
                    }
                    if xfade_out_frames > 0 && local_frame >= xfade_out_start_frame {
                        let into_out = local_frame - xfade_out_start_frame;
                        if into_out >= xfade_out_frames {
                            env = 0.0;
                        } else {
                            env *= equal_power_fade_out(into_out as f64 / xfade_out_frames as f64);
                        }
                    }
                }
                env
            };

            // Advance stateful DSP (noise reduction, 3-band EQ + HPF, compressor + limiter,
            // stereo echo, stereo reverb) from local frame 0 through `mix_start - clip_start`
            // so windowed preview chunks are bit-identical to full-clip export rendering,
            // including during reverb/echo tail ring-out past the trimmed clip end.
            let mut dsp_processor = if clip.audio_dsp.has_stateful_dsp() {
                let mut proc = ClipAudioDspProcessor::new(&clip.audio_dsp, AUDIO_SAMPLE_RATE);
                let has_spatial = proc.has_spatial_dsp();
                let warmup_end = mix_start - clip_start;
                for local_frame in 0..warmup_end {
                    if local_frame < usable_frames_u64 {
                        let src_idx = (local_frame as usize) * AUDIO_CHANNELS;
                        let in_l = f64::from(sanitize_f32(src_samples[src_idx]));
                        let in_r = f64::from(sanitize_f32(src_samples[src_idx + 1]));
                        if has_spatial {
                            let (pl, pr) = proc.process_pre_spatial_frame(in_l, in_r);
                            let fade_env = eval_fade_envelope(local_frame);
                            let _ = proc.process_spatial_frame(pl * fade_env, pr * fade_env);
                        } else {
                            let _ = proc.process_stereo_frame(in_l, in_r);
                        }
                    } else if has_spatial {
                        let _ = proc.process_spatial_frame(0.0, 0.0);
                    }
                }
                Some(proc)
            } else {
                None
            };
            let has_spatial_dsp = dsp_processor
                .as_ref()
                .is_some_and(ClipAudioDspProcessor::has_spatial_dsp);
            let enforce_post_fader_limiter = dsp_processor
                .as_ref()
                .is_some_and(ClipAudioDspProcessor::has_brickwall_limiter);

            for global_frame in mix_start..mix_end {
                let local_frame = global_frame - clip_start;
                let in_tail = local_frame >= usable_frames_u64;
                let clamped_local_frame = local_frame.min(usable_frames_u64);
                let local_sec = if has_volume_kfs || has_pan_kfs {
                    clamped_local_frame as f64 / f64::from(AUDIO_SAMPLE_RATE)
                } else {
                    0.0
                };
                let mut gain = clip_gain;
                if has_volume_kfs {
                    gain *=
                        evaluate_volume_keyframes_gain(&clip.audio_dsp.volume_keyframes, local_sec);
                }
                if in_tail && tail_fade_frames > 0 {
                    let tail_pos = local_frame - usable_frames_u64;
                    if tail_pos >= tail_fade_start_pos {
                        let into_tail_fade = tail_pos - tail_fade_start_pos;
                        gain *= (1.0 - (into_tail_fade as f64 / tail_fade_frames as f64)).max(0.0);
                    }
                }
                if !has_spatial_dsp {
                    gain *= eval_fade_envelope(local_frame);
                }
                let (pan_l, pan_r) = if has_pan_kfs {
                    constant_power_pan_gains(evaluate_pan_keyframes(
                        &clip.audio_dsp.pan_keyframes,
                        local_sec,
                    ))
                } else {
                    (1.0, 1.0)
                };
                let out_idx = ((global_frame - start_frame) as usize) * AUDIO_CHANNELS;
                if let Some(ref mut proc) = dsp_processor {
                    let (pl, pr) = if in_tail {
                        proc.process_spatial_frame(0.0, 0.0)
                    } else {
                        let src_idx = (local_frame as usize) * AUDIO_CHANNELS;
                        let in_l = f64::from(sanitize_f32(src_samples[src_idx]));
                        let in_r = f64::from(sanitize_f32(src_samples[src_idx + 1]));
                        if has_spatial_dsp {
                            // Apply clip fades prior to spatial DSP so reverb/echo tails ring out
                            // naturally even when a clip fades out at its trimmed boundary.
                            let (pre_l, pre_r) = proc.process_pre_spatial_frame(in_l, in_r);
                            let fade_env = eval_fade_envelope(local_frame);
                            proc.process_spatial_frame(pre_l * fade_env, pre_r * fade_env)
                        } else {
                            proc.process_stereo_frame(in_l, in_r)
                        }
                    };
                    let mut sl = sanitize_f64(pl * gain * pan_l);
                    let mut sr = sanitize_f64(pr * gain * pan_r);
                    if enforce_post_fader_limiter {
                        (sl, sr) = clamp_brickwall_stereo(sl, sr);
                    }
                    track_buf[out_idx] = sanitize_f32(track_buf[out_idx] + sanitize_f32(sl as f32));
                    track_buf[out_idx + 1] =
                        sanitize_f32(track_buf[out_idx + 1] + sanitize_f32(sr as f32));
                } else if has_pan_kfs {
                    let src_idx = (local_frame as usize) * AUDIO_CHANNELS;
                    let sl = sanitize_f64(f64::from(src_samples[src_idx]) * gain * pan_l);
                    let sr = sanitize_f64(f64::from(src_samples[src_idx + 1]) * gain * pan_r);
                    track_buf[out_idx] = sanitize_f32(track_buf[out_idx] + sanitize_f32(sl as f32));
                    track_buf[out_idx + 1] =
                        sanitize_f32(track_buf[out_idx + 1] + sanitize_f32(sr as f32));
                } else {
                    let src_idx = (local_frame as usize) * AUDIO_CHANNELS;
                    let gain_f32 = sanitize_f32(gain as f32);
                    let sl = sanitize_f32(sanitize_f32(src_samples[src_idx]) * gain_f32);
                    let sr = sanitize_f32(sanitize_f32(src_samples[src_idx + 1]) * gain_f32);
                    track_buf[out_idx] = sanitize_f32(track_buf[out_idx] + sl);
                    track_buf[out_idx + 1] = sanitize_f32(track_buf[out_idx + 1] + sr);
                }
            }
        }

        if let Some(ref vc_spec) = track.voice_cleanup {
            if vc_spec.is_effective() {
                let mut vc_proc = VoiceCleanupProcessor::new(vc_spec, AUDIO_SAMPLE_RATE);
                vc_proc.process_interleaved_stereo_in_place(&mut track_buf);
            }
        }

        let track_gain_db = track.effective_gain_db();
        let track_gain = if track_gain_db.abs() > 0.01 {
            db_to_linear_gain(track_gain_db)
        } else {
            1.0
        };
        let (pan_l, pan_r) = stereo_pan_gains(track.pan);
        let base_gain_l = track_gain * pan_l;
        let base_gain_r = track_gain * pan_r;
        let has_ducking = !track.ducking_windows.is_empty();

        let mut track_peak_l = 0.0_f32;
        let mut track_peak_r = 0.0_f32;
        let mut max_ducking_attenuation_db = 0.0_f64;

        for offset in 0..frame_count {
            let idx = offset * AUDIO_CHANNELS;
            let mut duck_gain = 1.0_f64;
            if has_ducking {
                let t_sec =
                    start_frame.saturating_add(offset as u64) as f64 / f64::from(AUDIO_SAMPLE_RATE);
                for window in &track.ducking_windows {
                    let g = ducking_window_linear_gain(window, t_sec);
                    let next = duck_gain * g;
                    duck_gain = if next.is_finite() { next } else { 1.0 };
                }
                if duck_gain < 0.9999 {
                    let att_db = 20.0 * duck_gain.max(1e-6).log10();
                    if att_db < max_ducking_attenuation_db {
                        max_ducking_attenuation_db = att_db;
                    }
                }
            }
            let l = sanitize_f32(
                (f64::from(sanitize_f32(track_buf[idx])) * base_gain_l * duck_gain) as f32,
            );
            let r = sanitize_f32(
                (f64::from(sanitize_f32(track_buf[idx + 1])) * base_gain_r * duck_gain) as f32,
            );
            let abs_l = l.abs();
            let abs_r = r.abs();
            if abs_l.is_finite() && abs_l > track_peak_l {
                track_peak_l = abs_l;
            }
            if abs_r.is_finite() && abs_r > track_peak_r {
                track_peak_r = abs_r;
            }
            master[idx] = sanitize_f32(master[idx] + l);
            master[idx + 1] = sanitize_f32(master[idx + 1] + r);
        }

        track_telemetry.push(AudioTrackPeakTelemetry {
            track_id: track.track_id.clone(),
            peak_left: track_peak_l,
            peak_right: track_peak_r,
            clipping: track_peak_l > 1.0 || track_peak_r > 1.0,
            max_ducking_attenuation_db,
        });
    }

    if let Some(ref master_vc) = plan.master_voice_cleanup {
        if master_vc.is_effective() {
            let mut vc_proc = VoiceCleanupProcessor::new(master_vc, AUDIO_SAMPLE_RATE);
            vc_proc.process_interleaved_stereo_in_place(&mut master);
        }
    }

    let mut master_peak_left = 0.0_f32;
    let mut master_peak_right = 0.0_f32;
    for pair in master.as_chunks_mut::<AUDIO_CHANNELS>().0 {
        let l = sanitize_f32(pair[0]);
        let r = sanitize_f32(pair[1]);
        pair[0] = l;
        pair[1] = r;
        let abs_l = l.abs();
        let abs_r = r.abs();
        if abs_l > master_peak_left {
            master_peak_left = abs_l;
        }
        if abs_r > master_peak_right {
            master_peak_right = abs_r;
        }
    }

    RenderedAudioChunk {
        project_id: plan.project_id.clone(),
        revision: plan.revision,
        mix_preset: plan.mix_preset,
        sample_rate: AUDIO_SAMPLE_RATE,
        channels: AUDIO_CHANNELS as u16,
        start_frame,
        frame_count,
        total_frames,
        has_audio_output: plan.has_audio_output,
        samples: master,
        master_peak_left,
        master_peak_right,
        master_clipping: master_peak_left > 1.0 || master_peak_right > 1.0,
        tracks: track_telemetry,
    }
}

/// Encodes a `RenderedAudioChunk` into the compact `SHAU` binary packet
/// (32-byte little-endian header + interleaved `f32le` PCM samples).
pub fn encode_audio_chunk_binary(chunk: &RenderedAudioChunk) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(AUDIO_CHUNK_HEADER_BYTES + chunk.samples.len() * 4);
    let mut flags = 0_u32;
    if chunk.master_clipping {
        flags |= AUDIO_CHUNK_FLAG_CLIPPING;
    }
    if chunk.has_audio_output {
        flags |= AUDIO_CHUNK_FLAG_HAS_AUDIO;
    }

    bytes.extend_from_slice(&AUDIO_CHUNK_MAGIC);
    bytes.extend_from_slice(&chunk.sample_rate.to_le_bytes());
    bytes.extend_from_slice(&u32::from(chunk.channels).to_le_bytes());
    bytes.extend_from_slice(&(chunk.frame_count as u32).to_le_bytes());
    bytes.extend_from_slice(&chunk.master_peak_left.to_le_bytes());
    bytes.extend_from_slice(&chunk.master_peak_right.to_le_bytes());
    bytes.extend_from_slice(&flags.to_le_bytes());
    bytes.extend_from_slice(&chunk.revision.to_le_bytes());

    for &sample in &chunk.samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    bytes
}

/// Decodes a `SHAU` binary packet back into sample data and header telemetry.
pub fn decode_audio_chunk_binary(bytes: &[u8]) -> Option<DecodedBinaryAudioChunk> {
    if bytes.len() < AUDIO_CHUNK_HEADER_BYTES || bytes[0..4] != AUDIO_CHUNK_MAGIC {
        return None;
    }
    let read_u32 = |offset: usize| -> u32 {
        u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ])
    };
    let read_f32 = |offset: usize| -> f32 {
        f32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ])
    };

    let sample_rate = read_u32(4);
    if sample_rate == 0 {
        return None;
    }
    let channels = u16::try_from(read_u32(8)).ok()?;
    if channels == 0 {
        return None;
    }
    let frame_count = read_u32(12) as usize;
    let raw_peak_left = read_f32(16);
    let raw_peak_right = read_f32(20);
    if !raw_peak_left.is_finite()
        || raw_peak_left < 0.0
        || !raw_peak_right.is_finite()
        || raw_peak_right < 0.0
    {
        return None;
    }
    let master_peak_left = sanitize_f32(raw_peak_left);
    let master_peak_right = sanitize_f32(raw_peak_right);
    let flags = read_u32(24);
    let revision = read_u32(28);

    let expected_samples = frame_count.checked_mul(usize::from(channels))?;
    let expected_payload = expected_samples.checked_mul(4)?;
    let payload_end = AUDIO_CHUNK_HEADER_BYTES.checked_add(expected_payload)?;
    let payload = bytes.get(AUDIO_CHUNK_HEADER_BYTES..payload_end)?;
    let mut samples = Vec::with_capacity(expected_samples);
    for &chunk in payload.as_chunks::<4>().0 {
        let sample = f32::from_le_bytes(chunk);
        if !sample.is_finite() {
            return None;
        }
        samples.push(sanitize_f32(sample));
    }

    Some(DecodedBinaryAudioChunk {
        sample_rate,
        channels,
        frame_count,
        master_peak_left,
        master_peak_right,
        master_clipping: (flags & AUDIO_CHUNK_FLAG_CLIPPING) != 0,
        has_audio_output: (flags & AUDIO_CHUNK_FLAG_HAS_AUDIO) != 0,
        revision,
        samples,
    })
}
