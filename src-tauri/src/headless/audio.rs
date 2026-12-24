//! Audio mixing, DSP, ducking, L/J split edits, and beat detection MCP tools.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde_json::{json, Map, Value};
use shitateya_core::app::{
    execute_pitch_time_stretch_file, execute_restore_voice_audio_file,
    parse_checksheet_format_strict, parse_individual_stem_role_strict,
    parse_stem_ducking_mode_strict, parse_stem_preset_strict, parse_stem_role_strict,
    parse_stem_solo_policy_strict, CoreError, PitchTimeMode, PitchTimeStretchFileRequest,
    PitchTimeWavBitDepth, ProjectStemExportOptions, RestoreVoiceAudioFileRequest,
    RestoreWavBitDepth,
};
use shitateya_core::features::agent_bridge::domain::{format_missing_id_hint, AgentBridgeError};
use shitateya_core::features::audio_dsp::domain::{
    AudioDspError, PowerLineFrequency, StemBitDepth, VoiceRestorationConfig,
    DEFAULT_PITCH_TIME_FFT_SIZE,
};
use shitateya_core::features::timeline::domain::{
    AudioPanKeyframe, AudioSplitEdit, AudioVolumeInterpolation, AudioVolumeKeyframe,
    BeatDetectionOptions, DuckingRule, AUDIO_PAN_EASINGS, AUDIO_REVERB_PRESETS, MAX_AUDIO_GAIN_DB,
    MAX_AUDIO_PAN, MAX_COMPRESSOR_ATTACK_MS, MAX_COMPRESSOR_MAKEUP_DB, MAX_COMPRESSOR_RATIO,
    MAX_COMPRESSOR_RELEASE_MS, MAX_COMPRESSOR_THRESHOLD_DB, MAX_ECHO_DELAY_MS, MAX_ECHO_FEEDBACK,
    MAX_ECHO_WET_MIX, MAX_EQ_BAND_GAIN_DB, MAX_EQ_LOW_CUT_HZ, MAX_NOISE_REDUCTION_FLOOR_DB,
    MAX_PAN_KEYFRAME_VALUE, MAX_PITCH_SEMITONES, MAX_REVERB_DAMPING, MAX_REVERB_DECAY_SEC,
    MAX_REVERB_PRE_DELAY_MS, MAX_REVERB_WET_MIX, MAX_VOLUME_KEYFRAME_DB, MIN_AUDIO_GAIN_DB,
    MIN_AUDIO_PAN, MIN_COMPRESSOR_ATTACK_MS, MIN_COMPRESSOR_MAKEUP_DB, MIN_COMPRESSOR_RATIO,
    MIN_COMPRESSOR_RELEASE_MS, MIN_COMPRESSOR_THRESHOLD_DB, MIN_ECHO_DELAY_MS, MIN_ECHO_FEEDBACK,
    MIN_ECHO_WET_MIX, MIN_EQ_BAND_GAIN_DB, MIN_EQ_LOW_CUT_HZ, MIN_NOISE_REDUCTION_FLOOR_DB,
    MIN_PAN_KEYFRAME_VALUE, MIN_PITCH_SEMITONES, MIN_REVERB_DAMPING, MIN_REVERB_DECAY_SEC,
    MIN_REVERB_PRE_DELAY_MS, MIN_REVERB_WET_MIX, MIN_VOLUME_KEYFRAME_DB,
};

use super::args::{
    opt_array, opt_bool, opt_f64, opt_object, opt_str, opt_u32, parse_mix_preset,
    project_bundle_response, required_f64, required_str, required_u32, strict_choice,
    strict_unsigned, validate_f64_range, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute_stateless(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "restore_voice_audio" => executor.tool_restore_voice_audio(args),
        "audio_pitch_time_stretch" => executor.tool_audio_pitch_time_stretch(args),
        _ => return None,
    })
}

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "set_track_audio_mix" => executor.tool_set_track_audio_mix(project_path, args),
        "set_clip_audio_mix" => executor.tool_set_clip_audio_mix(project_path, args),
        "upsert_ducking_rule" => executor.tool_upsert_ducking_rule(project_path, args),
        "set_audio_mix_preset" => executor.tool_set_audio_mix_preset(project_path, args),
        "set_audio_split_edit" => executor.tool_set_audio_split_edit(project_path, args),
        "remove_audio_split_edit" => executor.tool_remove_audio_split_edit(project_path, args),
        "detect_audio_beats_to_markers" => {
            executor.tool_detect_audio_beats_to_markers(project_path, args)
        }
        "export_audio_stems" => executor.tool_export_audio_stems(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_restore_voice_audio(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        validate_object_keys(
            "restore_voice_audio",
            args,
            &[
                "auto_noise_floor",
                "auto_noise_percentile",
                "de_esser_attack_ms",
                "de_esser_enabled",
                "de_esser_high_hz",
                "de_esser_low_hz",
                "de_esser_max_reduction_db",
                "de_esser_ratio",
                "de_esser_release_ms",
                "de_esser_threshold_db",
                "de_plosive_attack_ms",
                "de_plosive_cutoff_hz",
                "de_plosive_enabled",
                "de_plosive_max_reduction_db",
                "de_plosive_release_ms",
                "de_plosive_threshold_db",
                "denoise_enabled",
                "fft_size",
                "hum_enabled",
                "hum_frequency_hz",
                "hum_harmonics",
                "hum_q",
                "hum_stages",
                "input_path",
                "link_stereo_gain",
                "noise_profile_end_sec",
                "noise_profile_start_sec",
                "output_bit_depth",
                "output_path",
                "overwrite",
                "reduction_db",
                "sensitivity",
                "smoothing",
                "spectral_floor_db",
            ],
        )?;
        let input_path = PathBuf::from(required_str(args, "input_path")?);
        let output_path = PathBuf::from(required_str(args, "output_path")?);
        let output_bit_depth = match opt_str(args, "output_bit_depth")? {
            Some(raw) => Some(
                RestoreWavBitDepth::parse_strict(raw)
                    .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
            ),
            None => None,
        };

        let mut config = VoiceRestorationConfig::default();
        if let Some(v) = opt_bool(args, "denoise_enabled")? {
            config.spectral_denoise.enabled = v;
        }
        if let Some(v) = opt_u32(args, "fft_size")? {
            config.spectral_denoise.fft_size = v as usize;
        }
        if let Some(v) = opt_f64(args, "reduction_db")? {
            config.spectral_denoise.reduction_db = v;
        }
        if let Some(v) = opt_f64(args, "sensitivity")? {
            config.spectral_denoise.sensitivity = v;
        }
        if let Some(v) = opt_f64(args, "smoothing")? {
            config.spectral_denoise.smoothing = v;
        }
        if let Some(v) = opt_f64(args, "spectral_floor_db")? {
            config.spectral_denoise.spectral_floor_db = v;
        }
        if let Some(v) = opt_bool(args, "auto_noise_floor")? {
            config.spectral_denoise.auto_noise_floor = v;
        }
        if let Some(v) = opt_f64(args, "auto_noise_percentile")? {
            config.spectral_denoise.auto_noise_percentile = v;
        }
        if let Some(v) = opt_bool(args, "link_stereo_gain")? {
            config.spectral_denoise.link_stereo_gain = v;
        }
        if let Some(v) = opt_bool(args, "hum_enabled")? {
            config.hum_removal.enabled = v;
        }
        if let Some(v) = opt_u32(args, "hum_frequency_hz")? {
            config.hum_removal.fundamental = match v {
                50 => PowerLineFrequency::Hz50,
                60 => PowerLineFrequency::Hz60,
                other => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "hum_frequency_hz は 50 または 60 を指定してください（指定値: {other}）。"
                    )));
                }
            };
        }
        if let Some(v) = opt_u32(args, "hum_harmonics")? {
            config.hum_removal.harmonics = u8::try_from(v).map_err(|_| {
                AgentBridgeError::InvalidRequest(format!("hum_harmonics が範囲外です: {v}"))
            })?;
        }
        if let Some(v) = opt_f64(args, "hum_q")? {
            config.hum_removal.q = v;
        }
        if let Some(v) = opt_u32(args, "hum_stages")? {
            config.hum_removal.stages = u8::try_from(v).map_err(|_| {
                AgentBridgeError::InvalidRequest(format!("hum_stages が範囲外です: {v}"))
            })?;
        }
        if let Some(v) = opt_bool(args, "de_plosive_enabled")? {
            config.de_plosive.enabled = v;
        }
        if let Some(v) = opt_f64(args, "de_plosive_cutoff_hz")? {
            config.de_plosive.cutoff_hz = v;
        }
        if let Some(v) = opt_f64(args, "de_plosive_threshold_db")? {
            config.de_plosive.threshold_db = v;
        }
        if let Some(v) = opt_f64(args, "de_plosive_max_reduction_db")? {
            config.de_plosive.max_reduction_db = v;
        }
        if let Some(v) = opt_f64(args, "de_plosive_attack_ms")? {
            config.de_plosive.attack_ms = v;
        }
        if let Some(v) = opt_f64(args, "de_plosive_release_ms")? {
            config.de_plosive.release_ms = v;
        }
        if let Some(v) = opt_bool(args, "de_esser_enabled")? {
            config.de_esser.enabled = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_low_hz")? {
            config.de_esser.low_hz = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_high_hz")? {
            config.de_esser.high_hz = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_threshold_db")? {
            config.de_esser.threshold_db = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_ratio")? {
            config.de_esser.ratio = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_max_reduction_db")? {
            config.de_esser.max_reduction_db = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_attack_ms")? {
            config.de_esser.attack_ms = v;
        }
        if let Some(v) = opt_f64(args, "de_esser_release_ms")? {
            config.de_esser.release_ms = v;
        }

        let noise_profile_start_sec = opt_f64(args, "noise_profile_start_sec")?;
        let noise_profile_end_sec = opt_f64(args, "noise_profile_end_sec")?;
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);

        let req = RestoreVoiceAudioFileRequest {
            input_path,
            output_path,
            config,
            noise_profile_start_sec,
            noise_profile_end_sec,
            output_bit_depth,
            overwrite,
        };
        let report = execute_restore_voice_audio_file(&req).map_err(|err| match err {
            CoreError::AudioDsp(AudioDspError::InvalidConfig(msg)) => {
                AgentBridgeError::InvalidRequest(msg)
            }
            other => AgentBridgeError::SyncFailure(other.to_string()),
        })?;
        Ok(json!({
            "output_path": report.output_path,
            "sample_rate_hz": report.sample_rate_hz,
            "channels": report.channels,
            "frames": report.frames,
            "output_bit_depth": report.output_bit_depth,
            "processed_stft_frames": report.processed_stft_frames,
            "used_auto_noise_profile": report.used_auto_noise_profile,
            "noise_profile_frames": report.noise_profile_frames,
            "applied_hum_harmonics_hz": report.applied_hum_harmonics_hz,
            "max_de_plosive_reduction_db": report.max_de_plosive_reduction_db,
            "max_de_esser_reduction_db": report.max_de_esser_reduction_db,
            "input_rms_db": report.input_rms_db,
            "output_rms_db": report.output_rms_db,
            "peak_db": report.peak_db,
        }))
    }

    fn tool_audio_pitch_time_stretch(
        &self,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        validate_object_keys(
            "audio_pitch_time_stretch",
            args,
            &[
                "dry_wet_mix",
                "fft_size",
                "input_path",
                "limiter_ceiling_linear",
                "mode",
                "output_bit_depth",
                "output_path",
                "overwrite",
                "pitch_semitones",
                "preserve_transients",
                "time_ratio",
                "transient_sensitivity",
            ],
        )?;
        let input_path = PathBuf::from(required_str(args, "input_path")?);
        let output_path = PathBuf::from(required_str(args, "output_path")?);
        let mode = match opt_str(args, "mode")? {
            Some(raw) => PitchTimeMode::parse_strict(raw)
                .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
            None => PitchTimeMode::Auto,
        };
        let output_bit_depth = match opt_str(args, "output_bit_depth")? {
            Some(raw) => Some(
                PitchTimeWavBitDepth::parse_strict(raw)
                    .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
            ),
            None => None,
        };
        let time_ratio = opt_f64(args, "time_ratio")?.unwrap_or(1.0);
        let pitch_semitones = opt_f64(args, "pitch_semitones")?.unwrap_or(0.0);
        let fft_size =
            opt_u32(args, "fft_size")?.unwrap_or(DEFAULT_PITCH_TIME_FFT_SIZE as u32) as usize;
        let preserve_transients = opt_bool(args, "preserve_transients")?.unwrap_or(true);
        let transient_sensitivity = opt_f64(args, "transient_sensitivity")?.unwrap_or(1.5);
        let dry_wet_mix = opt_f64(args, "dry_wet_mix")?.unwrap_or(1.0);
        let limiter_ceiling_linear = opt_f64(args, "limiter_ceiling_linear")?;
        let overwrite = opt_bool(args, "overwrite")?.unwrap_or(false);

        let req = PitchTimeStretchFileRequest {
            input_path,
            output_path,
            mode,
            time_ratio,
            pitch_semitones,
            fft_size,
            preserve_transients,
            transient_sensitivity,
            dry_wet_mix,
            limiter_ceiling_linear,
            output_bit_depth,
            overwrite,
        };
        let report = execute_pitch_time_stretch_file(&req).map_err(|err| match err {
            CoreError::AudioDsp(AudioDspError::InvalidConfig(msg)) => {
                AgentBridgeError::InvalidRequest(msg)
            }
            other => AgentBridgeError::SyncFailure(other.to_string()),
        })?;
        Ok(json!({
            "output_path": report.output_path,
            "sample_rate_hz": report.sample_rate_hz,
            "channels": report.channels,
            "input_frames": report.input_frames,
            "output_frames": report.output_frames,
            "input_duration_sec": report.input_duration_sec,
            "output_duration_sec": report.output_duration_sec,
            "actual_time_ratio": report.actual_time_ratio,
            "output_bit_depth": report.output_bit_depth,
            "requested_mode": report.requested_mode,
            "resolved_algorithm": report.resolved_algorithm,
            "mode_selection_reason": report.mode_selection_reason,
            "time_ratio": report.time_ratio,
            "pitch_semitones": report.pitch_semitones,
            "pitch_factor": report.pitch_factor,
            "processed_frames": report.processed_frames,
            "transient_resets": report.transient_resets,
            "limiter_engaged": report.limiter_engaged,
            "input_rms_db": report.input_rms_db,
            "output_rms_db": report.output_rms_db,
            "peak_linear": report.peak_linear,
            "peak_db": report.peak_db,
        }))
    }

    fn tool_set_track_audio_mix(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let existing_track = current_seq
            .tracks
            .iter()
            .find(|t| t.id == track_id)
            .ok_or_else(|| {
                let track_ids: Vec<&str> =
                    current_seq.tracks.iter().map(|t| t.id.as_str()).collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "トラック",
                    track_id,
                    &track_ids,
                    3,
                ))
            })?;
        let gain_db_opt = opt_f64(args, "gain_db")?;
        let pan_opt = opt_f64(args, "pan")?;
        let gain_db = gain_db_opt.unwrap_or(existing_track.gain_db);
        let pan = pan_opt.unwrap_or(existing_track.pan);
        validate_f64_range(
            "gain_db",
            gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        validate_f64_range("pan", pan, MIN_AUDIO_PAN, MAX_AUDIO_PAN, None)?;

        self.app
            .set_track_audio_mix(&project_id, track_id, gain_db, pan, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_audio_mix(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let audio_gain_db_opt = opt_f64(args, "audio_gain_db")?;
        let fade_in_ms_opt = opt_u32(args, "fade_in_ms")?;
        let fade_out_ms_opt = opt_u32(args, "fade_out_ms")?;
        let muted = opt_bool(args, "muted")?;
        let volume_keyframes_opt = opt_array(args, "volume_keyframes")?;
        let eq_opt = opt_object(args, "eq")?;
        let compressor_opt = opt_object(args, "compressor")?;
        let noise_reduction_opt = opt_object(args, "noise_reduction")?;
        let reverb_opt = opt_object(args, "reverb")?;
        let echo_opt = opt_object(args, "echo")?;
        let pan_keyframes_opt = opt_array(args, "pan_keyframes")?;
        let pitch_semitones_opt = opt_f64(args, "pitch_semitones")?;
        let crossfade_in_ms_opt = opt_u32(args, "crossfade_in_ms")?;
        let crossfade_out_ms_opt = opt_u32(args, "crossfade_out_ms")?;
        let crossfade_ms_opt = opt_u32(args, "crossfade_ms")?;

        if let Some(gain) = audio_gain_db_opt {
            validate_f64_range(
                "audio_gain_db",
                gain,
                MIN_AUDIO_GAIN_DB,
                MAX_AUDIO_GAIN_DB,
                Some("dB"),
            )?;
        }
        if let Some(pitch) = pitch_semitones_opt {
            validate_f64_range(
                "pitch_semitones",
                pitch,
                MIN_PITCH_SEMITONES,
                MAX_PITCH_SEMITONES,
                Some("semitones"),
            )?;
        }

        let project_id = self.ensure_loaded(project_path)?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let existing_clip = current_seq
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .find(|c| c.id == clip_id)
            .ok_or_else(|| {
                let clip_ids: Vec<&str> = current_seq
                    .tracks
                    .iter()
                    .flat_map(|t| t.clips.iter().map(|c| c.id.as_str()))
                    .collect();
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "クリップ",
                    clip_id,
                    &clip_ids,
                    3,
                ))
            })?;
        let audio_gain_db = audio_gain_db_opt.unwrap_or(existing_clip.audio_gain_db);
        validate_f64_range(
            "audio_gain_db",
            audio_gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let fade_in_ms = fade_in_ms_opt.unwrap_or(existing_clip.fade_in_ms);
        let fade_out_ms = fade_out_ms_opt.unwrap_or(existing_clip.fade_out_ms);

        let changes_dsp = [
            "volume_keyframes",
            "eq",
            "compressor",
            "noise_reduction",
            "reverb",
            "echo",
            "pan_keyframes",
            "pitch_semitones",
            "crossfade_in_ms",
            "crossfade_out_ms",
            "crossfade_ms",
        ]
        .iter()
        .any(|key| args.contains_key(*key));

        let dsp_patch = if changes_dsp {
            let mut dsp = current_seq.clip_audio_dsp(clip_id);

            if let Some(raw_kfs) = volume_keyframes_opt {
                let mut parsed_kfs = Vec::with_capacity(raw_kfs.len());
                for (idx, item) in raw_kfs.iter().enumerate() {
                    let obj = item.as_object().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "parameter 'volume_keyframes[{idx}]' must be an object"
                        ))
                    })?;
                    validate_object_keys(
                        &format!("parameter 'volume_keyframes[{idx}]'"),
                        obj,
                        &["gain_db", "interpolation", "time_ms"],
                    )?;
                    let time_ms = required_u32(obj, "time_ms")?;
                    let gain_db = required_f64(obj, "gain_db")?;
                    validate_f64_range(
                        &format!("volume_keyframes[{idx}].gain_db"),
                        gain_db,
                        MIN_VOLUME_KEYFRAME_DB,
                        MAX_VOLUME_KEYFRAME_DB,
                        Some("dB"),
                    )?;
                    let interpolation = match opt_str(obj, "interpolation")? {
                        Some(raw) => AudioVolumeInterpolation::parse_key(raw)
                            .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
                        None => AudioVolumeInterpolation::Linear,
                    };
                    parsed_kfs.push(AudioVolumeKeyframe {
                        time_ms,
                        gain_db,
                        interpolation,
                    });
                }
                dsp.volume_keyframes = parsed_kfs;
            }

            if let Some(obj) = eq_opt {
                validate_object_keys(
                    "parameter 'eq'",
                    obj,
                    &[
                        "enabled",
                        "high_gain_db",
                        "low_cut_hz",
                        "low_gain_db",
                        "mid_gain_db",
                    ],
                )?;
                let mut touched_band = false;
                if let Some(low_cut_val) = obj.get("low_cut_hz") {
                    if low_cut_val.is_null() {
                        dsp.eq.low_cut_hz = None;
                    } else if let Some(hz) = low_cut_val.as_f64() {
                        validate_f64_range(
                            "eq.low_cut_hz",
                            hz,
                            MIN_EQ_LOW_CUT_HZ,
                            MAX_EQ_LOW_CUT_HZ,
                            Some("Hz"),
                        )?;
                        dsp.eq.low_cut_hz = Some(hz);
                        touched_band = true;
                    } else {
                        return Err(AgentBridgeError::InvalidRequest(
                            "parameter 'eq.low_cut_hz' must be a number or null".to_string(),
                        ));
                    }
                }
                if let Some(v) = opt_f64(obj, "low_gain_db")? {
                    validate_f64_range(
                        "eq.low_gain_db",
                        v,
                        MIN_EQ_BAND_GAIN_DB,
                        MAX_EQ_BAND_GAIN_DB,
                        Some("dB"),
                    )?;
                    dsp.eq.low_gain_db = v;
                    touched_band = true;
                }
                if let Some(v) = opt_f64(obj, "mid_gain_db")? {
                    validate_f64_range(
                        "eq.mid_gain_db",
                        v,
                        MIN_EQ_BAND_GAIN_DB,
                        MAX_EQ_BAND_GAIN_DB,
                        Some("dB"),
                    )?;
                    dsp.eq.mid_gain_db = v;
                    touched_band = true;
                }
                if let Some(v) = opt_f64(obj, "high_gain_db")? {
                    validate_f64_range(
                        "eq.high_gain_db",
                        v,
                        MIN_EQ_BAND_GAIN_DB,
                        MAX_EQ_BAND_GAIN_DB,
                        Some("dB"),
                    )?;
                    dsp.eq.high_gain_db = v;
                    touched_band = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.eq.enabled = enabled;
                } else if touched_band {
                    dsp.eq.enabled = true;
                }
            }

            if let Some(obj) = compressor_opt {
                validate_object_keys(
                    "parameter 'compressor'",
                    obj,
                    &[
                        "attack_ms",
                        "enabled",
                        "makeup_gain_db",
                        "ratio",
                        "release_ms",
                        "threshold_db",
                    ],
                )?;
                let mut touched = false;
                if let Some(v) = opt_f64(obj, "threshold_db")? {
                    validate_f64_range(
                        "compressor.threshold_db",
                        v,
                        MIN_COMPRESSOR_THRESHOLD_DB,
                        MAX_COMPRESSOR_THRESHOLD_DB,
                        Some("dB"),
                    )?;
                    dsp.compressor.threshold_db = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "ratio")? {
                    validate_f64_range(
                        "compressor.ratio",
                        v,
                        MIN_COMPRESSOR_RATIO,
                        MAX_COMPRESSOR_RATIO,
                        None,
                    )?;
                    dsp.compressor.ratio = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "attack_ms")? {
                    validate_f64_range(
                        "compressor.attack_ms",
                        v,
                        MIN_COMPRESSOR_ATTACK_MS,
                        MAX_COMPRESSOR_ATTACK_MS,
                        Some("ms"),
                    )?;
                    dsp.compressor.attack_ms = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "release_ms")? {
                    validate_f64_range(
                        "compressor.release_ms",
                        v,
                        MIN_COMPRESSOR_RELEASE_MS,
                        MAX_COMPRESSOR_RELEASE_MS,
                        Some("ms"),
                    )?;
                    dsp.compressor.release_ms = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "makeup_gain_db")? {
                    validate_f64_range(
                        "compressor.makeup_gain_db",
                        v,
                        MIN_COMPRESSOR_MAKEUP_DB,
                        MAX_COMPRESSOR_MAKEUP_DB,
                        Some("dB"),
                    )?;
                    dsp.compressor.makeup_gain_db = v;
                    touched = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.compressor.enabled = enabled;
                } else if touched {
                    dsp.compressor.enabled = true;
                }
            }

            if let Some(obj) = noise_reduction_opt {
                validate_object_keys(
                    "parameter 'noise_reduction'",
                    obj,
                    &["enabled", "floor_db", "strength"],
                )?;
                let mut touched = false;
                if let Some(v) = opt_f64(obj, "strength")? {
                    validate_f64_range("noise_reduction.strength", v, 0.0, 1.0, None)?;
                    dsp.noise_reduction.strength = v;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "floor_db")? {
                    validate_f64_range(
                        "noise_reduction.floor_db",
                        v,
                        MIN_NOISE_REDUCTION_FLOOR_DB,
                        MAX_NOISE_REDUCTION_FLOOR_DB,
                        Some("dB"),
                    )?;
                    dsp.noise_reduction.floor_db = v;
                    touched = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.noise_reduction.enabled = enabled;
                } else if touched {
                    dsp.noise_reduction.enabled = true;
                }
            }

            if let Some(obj) = reverb_opt {
                validate_object_keys(
                    "parameter 'reverb'",
                    obj,
                    &[
                        "damping",
                        "decay_sec",
                        "enabled",
                        "pre_delay_ms",
                        "preset",
                        "wet_mix",
                    ],
                )?;
                let mut touched = false;
                if let Some(preset) = strict_choice(obj, "preset", AUDIO_REVERB_PRESETS)? {
                    dsp.reverb.preset = preset.to_string();
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "wet_mix")? {
                    validate_f64_range(
                        "reverb.wet_mix",
                        v,
                        MIN_REVERB_WET_MIX,
                        MAX_REVERB_WET_MIX,
                        None,
                    )?;
                    dsp.reverb.wet_mix = v as f32;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "decay_sec")? {
                    validate_f64_range(
                        "reverb.decay_sec",
                        v,
                        MIN_REVERB_DECAY_SEC,
                        MAX_REVERB_DECAY_SEC,
                        Some("s"),
                    )?;
                    dsp.reverb.decay_sec = v as f32;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "damping")? {
                    validate_f64_range(
                        "reverb.damping",
                        v,
                        MIN_REVERB_DAMPING,
                        MAX_REVERB_DAMPING,
                        None,
                    )?;
                    dsp.reverb.damping = v as f32;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "pre_delay_ms")? {
                    validate_f64_range(
                        "reverb.pre_delay_ms",
                        v,
                        MIN_REVERB_PRE_DELAY_MS,
                        MAX_REVERB_PRE_DELAY_MS,
                        Some("ms"),
                    )?;
                    dsp.reverb.pre_delay_ms = v as f32;
                    touched = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.reverb.enabled = enabled;
                } else if touched {
                    dsp.reverb.enabled = true;
                }
            }

            if let Some(obj) = echo_opt {
                validate_object_keys(
                    "parameter 'echo'",
                    obj,
                    &["delay_ms", "enabled", "feedback", "ping_pong", "wet_mix"],
                )?;
                let mut touched = false;
                if let Some(v) = opt_f64(obj, "delay_ms")? {
                    validate_f64_range(
                        "echo.delay_ms",
                        v,
                        MIN_ECHO_DELAY_MS,
                        MAX_ECHO_DELAY_MS,
                        Some("ms"),
                    )?;
                    dsp.echo.delay_ms = v as f32;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "feedback")? {
                    validate_f64_range(
                        "echo.feedback",
                        v,
                        MIN_ECHO_FEEDBACK,
                        MAX_ECHO_FEEDBACK,
                        None,
                    )?;
                    dsp.echo.feedback = v as f32;
                    touched = true;
                }
                if let Some(v) = opt_f64(obj, "wet_mix")? {
                    validate_f64_range(
                        "echo.wet_mix",
                        v,
                        MIN_ECHO_WET_MIX,
                        MAX_ECHO_WET_MIX,
                        None,
                    )?;
                    dsp.echo.wet_mix = v as f32;
                    touched = true;
                }
                if let Some(ping_pong) = opt_bool(obj, "ping_pong")? {
                    dsp.echo.ping_pong = ping_pong;
                    touched = true;
                }
                if let Some(enabled) = opt_bool(obj, "enabled")? {
                    dsp.echo.enabled = enabled;
                } else if touched {
                    dsp.echo.enabled = true;
                }
            }

            if let Some(raw_pan_kfs) = pan_keyframes_opt {
                let mut parsed_pan = Vec::with_capacity(raw_pan_kfs.len());
                for (idx, item) in raw_pan_kfs.iter().enumerate() {
                    let obj = item.as_object().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "parameter 'pan_keyframes[{idx}]' must be an object"
                        ))
                    })?;
                    validate_object_keys(
                        &format!("parameter 'pan_keyframes[{idx}]'"),
                        obj,
                        &["easing", "offset_ms", "pan"],
                    )?;
                    let offset_ms = strict_unsigned(obj, "offset_ms")?.ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "Missing required non-negative integer 'pan_keyframes[{idx}].offset_ms'"
                        ))
                    })?;
                    let pan = required_f64(obj, "pan")?;
                    validate_f64_range(
                        &format!("pan_keyframes[{idx}].pan"),
                        pan,
                        MIN_PAN_KEYFRAME_VALUE,
                        MAX_PAN_KEYFRAME_VALUE,
                        None,
                    )?;
                    let easing = strict_choice(obj, "easing", AUDIO_PAN_EASINGS)?
                        .unwrap_or("linear")
                        .to_string();
                    parsed_pan.push(AudioPanKeyframe {
                        offset_ms,
                        pan: pan as f32,
                        easing,
                    });
                }
                dsp.pan_keyframes = parsed_pan;
            }

            if let Some(pitch) = pitch_semitones_opt {
                dsp.pitch_semitones = pitch as f32;
            }

            if let Some(in_ms) = crossfade_in_ms_opt {
                dsp.crossfade_in_ms = in_ms;
            } else if let Some(xfade_ms) = crossfade_ms_opt {
                dsp.crossfade_in_ms = xfade_ms;
            }
            if let Some(out_ms) = crossfade_out_ms_opt {
                dsp.crossfade_out_ms = out_ms;
            }

            Some(dsp)
        } else {
            None
        };

        let changes_mix = ["audio_gain_db", "fade_in_ms", "fade_out_ms"]
            .iter()
            .any(|key| args.contains_key(*key));

        // A call that only flips `muted` must not record an unchanged gain/fade revision.
        if changes_mix || changes_dsp || muted.is_none() {
            self.app
                .set_clip_audio_mix_with_dsp(
                    &project_id,
                    clip_id,
                    audio_gain_db,
                    fade_in_ms,
                    fade_out_ms,
                    dsp_patch,
                    &self.source,
                )
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        if let Some(muted) = muted {
            self.app
                .set_clip_muted(&project_id, clip_id, muted, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_upsert_ducking_rule(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_rule = opt_object(args, "rule")?;
        if let Some(obj) = nested_rule {
            validate_object_keys(
                "parameter 'rule'",
                obj,
                &[
                    "attack_ms",
                    "attenuation_db",
                    "enabled",
                    "id",
                    "release_ms",
                    "target_track_id",
                    "trigger_track_id",
                ],
            )?;
        }
        let source_map = nested_rule.unwrap_or(args);
        let attenuation_db = required_f64(source_map, "attenuation_db")?;
        validate_f64_range("attenuation_db", attenuation_db, -48.0, -1.0, Some("dB"))?;
        let rule = DuckingRule {
            id: required_str(source_map, "id")?.to_string(),
            trigger_track_id: required_str(source_map, "trigger_track_id")?.to_string(),
            target_track_id: required_str(source_map, "target_track_id")?.to_string(),
            attenuation_db,
            attack_ms: opt_u32(source_map, "attack_ms")?.unwrap_or(80),
            release_ms: opt_u32(source_map, "release_ms")?.unwrap_or(350),
            enabled: opt_bool(source_map, "enabled")?.unwrap_or(true),
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .upsert_ducking_rule(&project_id, rule, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_audio_mix_preset(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let preset = parse_mix_preset(required_str(args, "preset")?)?;
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .set_audio_mix_preset(&project_id, preset, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_audio_split_edit(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_edit = opt_object(args, "edit")?;
        if let Some(obj) = nested_edit {
            validate_object_keys(
                "parameter 'edit'",
                obj,
                &[
                    "audio_gain_db",
                    "audio_lead_in_ms",
                    "audio_source_path",
                    "audio_trail_out_ms",
                    "clip_id",
                    "detached",
                    "detached_duration_ms",
                    "detached_start_ms",
                    "fade_in_ms",
                    "fade_out_ms",
                    "muted",
                ],
            )?;
        }
        let src = nested_edit.unwrap_or(args);
        let audio_gain_db = opt_f64(src, "audio_gain_db")?.unwrap_or(0.0);
        validate_f64_range(
            "audio_gain_db",
            audio_gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let edit = AudioSplitEdit {
            clip_id: required_str(src, "clip_id")?.to_string(),
            audio_lead_in_ms: opt_u32(src, "audio_lead_in_ms")?.unwrap_or(0),
            audio_trail_out_ms: opt_u32(src, "audio_trail_out_ms")?.unwrap_or(0),
            detached: opt_bool(src, "detached")?.unwrap_or(false),
            detached_start_ms: opt_u32(src, "detached_start_ms")?,
            detached_duration_ms: opt_u32(src, "detached_duration_ms")?,
            audio_source_path: opt_str(src, "audio_source_path")?.map(str::to_string),
            audio_gain_db,
            fade_in_ms: opt_u32(src, "fade_in_ms")?.unwrap_or(0),
            fade_out_ms: opt_u32(src, "fade_out_ms")?.unwrap_or(0),
            muted: opt_bool(src, "muted")?.unwrap_or(false),
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_audio_split_edit(&project_id, edit, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_audio_split_edit(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_audio_split_edit(&project_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_detect_audio_beats_to_markers(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let source_path = match opt_str(args, "source_path")? {
            Some(s) => s,
            None => opt_str(args, "audio_path")?.ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "Missing required string argument 'source_path'".to_string(),
                )
            })?,
        };
        if source_path.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "parameter 'source_path' must be a non-empty string".to_string(),
            ));
        }
        let defaults = BeatDetectionOptions::default();
        let timeline_offset_ms =
            opt_u32(args, "timeline_offset_ms")?.unwrap_or(defaults.timeline_offset_ms);
        let options = BeatDetectionOptions {
            timeline_offset_ms,
            source_in_ms: opt_u32(args, "source_in_ms")?.unwrap_or(defaults.source_in_ms),
            max_duration_ms: opt_u32(args, "max_duration_ms")?.or(defaults.max_duration_ms),
            min_beat_interval_ms: opt_u32(args, "min_beat_interval_ms")?
                .unwrap_or(defaults.min_beat_interval_ms),
            sensitivity: opt_f64(args, "sensitivity")?.unwrap_or(defaults.sensitivity),
            marker_color_hex: opt_str(args, "marker_color_hex")?
                .map(str::to_string)
                .unwrap_or(defaults.marker_color_hex),
            replace_existing_beats: opt_bool(args, "replace_existing_beats")?
                .unwrap_or(defaults.replace_existing_beats),
        };
        let project_id = self.ensure_loaded(project_path)?;
        let (_, detected) = self
            .app
            .detect_audio_beats_to_markers(&project_id, source_path, &options, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let shifted_beats: Vec<u32> = detected
            .beat_times_ms
            .iter()
            .map(|&t| t.saturating_add(timeline_offset_ms))
            .collect();
        let shifted_downbeats: Vec<u32> = detected
            .downbeat_times_ms
            .iter()
            .map(|&t| t.saturating_add(timeline_offset_ms))
            .collect();
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("estimated_bpm".to_string(), json!(detected.estimated_bpm));
            map.insert("beat_times_ms".to_string(), json!(shifted_beats));
            map.insert("downbeat_times_ms".to_string(), json!(shifted_downbeats));
            map.insert(
                "beat_positions_in_bar".to_string(),
                json!(detected.beat_positions_in_bar),
            );
            map.insert("bar_numbers".to_string(), json!(detected.bar_numbers));
            map.insert("detected_beats".to_string(), json!(detected));
        }
        Ok(resp)
    }

    fn tool_export_audio_stems(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let output_dir = required_str(args, "output_dir")?;
        if output_dir.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "output_dir must not be empty".to_string(),
            ));
        }
        let preset = match opt_str(args, "preset")? {
            Some(raw) => Some(
                parse_stem_preset_strict(raw)
                    .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
            ),
            None => None,
        };
        let roles = match opt_array(args, "stems")? {
            Some(arr) => {
                if arr.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "stems must not be empty".to_string(),
                    ));
                }
                let mut parsed = Vec::with_capacity(arr.len());
                for (i, item) in arr.iter().enumerate() {
                    let s = item.as_str().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "stems[{i}] must be a string, got {item}"
                        ))
                    })?;
                    let role = parse_stem_role_strict(s)
                        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
                    if parsed.contains(&role) {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "duplicate stem role '{}' in stems",
                            role.slug()
                        )));
                    }
                    parsed.push(role);
                }
                Some(parsed)
            }
            None => None,
        };
        let bit_depth = match opt_u32(args, "bit_depth")? {
            Some(bits) => {
                let b = u16::try_from(bits).map_err(|_| {
                    AgentBridgeError::InvalidRequest(format!("invalid bit_depth: {bits}"))
                })?;
                Some(
                    StemBitDepth::from_bits(b)
                        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
                )
            }
            None => None,
        };
        let sample_rate_hz = opt_u32(args, "sample_rate_hz")?;
        let solo_policy = match opt_str(args, "solo_policy")? {
            Some(raw) => Some(
                parse_stem_solo_policy_strict(raw)
                    .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
            ),
            None => None,
        };
        let ducking_mode = match opt_str(args, "ducking_mode")? {
            Some(raw) => Some(
                parse_stem_ducking_mode_strict(raw)
                    .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?,
            ),
            None => None,
        };
        let keep_ducking_when_dialogue_excluded =
            opt_bool(args, "keep_ducking_when_dialogue_excluded")?;
        let normalize_enabled = opt_bool(args, "normalize_enabled")?;
        let target_lufs = opt_f64(args, "target_lufs")?;
        let lufs_tolerance_db = opt_f64(args, "lufs_tolerance_db")?;
        let limiter_enabled = opt_bool(args, "limiter_enabled")?;
        let ceiling_dbtp = opt_f64(args, "ceiling_dbtp")?;
        let filename_template = opt_str(args, "filename_template")?.map(str::to_string);
        let checksheet_base_name = opt_str(args, "checksheet_base_name")?.map(str::to_string);
        let checksheet_formats = match opt_array(args, "checksheet_formats")? {
            Some(arr) => {
                let mut parsed = Vec::with_capacity(arr.len());
                for (i, item) in arr.iter().enumerate() {
                    let s = item.as_str().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "checksheet_formats[{i}] must be a string, got {item}"
                        ))
                    })?;
                    let fmt = parse_checksheet_format_strict(s)
                        .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
                    if parsed.contains(&fmt) {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "duplicate checksheet format '{}' in checksheet_formats",
                            fmt.extension()
                        )));
                    }
                    parsed.push(fmt);
                }
                Some(parsed)
            }
            None => None,
        };
        let mut role_overrides = BTreeMap::new();
        if let Some(obj) = opt_object(args, "role_overrides")? {
            for (track_id, val) in obj {
                let s = val.as_str().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "role_overrides['{track_id}'] must be a string, got {val}"
                    ))
                })?;
                let role = parse_individual_stem_role_strict(s)
                    .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?;
                role_overrides.insert(track_id.clone(), role);
            }
        }

        let options = ProjectStemExportOptions {
            output_dir: PathBuf::from(output_dir),
            preset,
            roles,
            bit_depth,
            sample_rate_hz,
            solo_policy,
            ducking_mode,
            keep_ducking_when_dialogue_excluded,
            normalize_enabled,
            target_lufs,
            lufs_tolerance_db,
            limiter_enabled,
            ceiling_dbtp,
            filename_template,
            checksheet_base_name,
            checksheet_formats,
            role_overrides,
        };

        let project_id = self.ensure_loaded(project_path)?;
        let outcome = self
            .app
            .export_audio_stems(&project_id, &options)
            .map_err(|err| self.map_core_error(&project_id, err))?;

        let written_wav_paths: Vec<String> = outcome
            .written_wav_paths
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        let written_checksheet_paths: Vec<String> = outcome
            .written_checksheet_paths
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "output_dir": output_dir,
            "rendered_wav_count": outcome.rendered_wav_count,
            "written_wav_paths": written_wav_paths,
            "written_checksheet_paths": written_checksheet_paths,
            "checksheet": outcome.checksheet,
        }))
    }
}
