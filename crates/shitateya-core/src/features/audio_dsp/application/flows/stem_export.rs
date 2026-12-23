use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::features::audio_dsp::domain::{
    apply_lufs_and_true_peak_limiter, check_pcm_buffer_budget, check_riff_wav_byte_limit,
    classify_track_role, decode_wav_pcm, encode_wav_pcm, is_track_active, measure_stereo_loudness,
    mix_stem_role_pcm, ms_to_frames_checked, redact_checksheet_for_export, render_checksheet_csv,
    render_checksheet_json, render_checksheet_markdown, resample_stereo_linear,
    resolve_and_validate_filenames, validate_stem_export_config, AudioDspError, StemCheckSheet,
    StemCheckSheetFormat, StemDuckingMode, StemExportConfig, StemMixContext, StemRenderReport,
    StemRole, StemSoloPolicy, StemTrackInput, StereoPcmBuffer, STEM_CHECKSHEET_SCHEMA_VERSION,
};

/// Staged file artifact ready for 2-phase atomic commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingStemArtifact {
    pub file_name: String,
    pub target_path: PathBuf,
    pub bytes: Vec<u8>,
}

/// Outbound I/O port for pure-Rust WAV reading, output safety validation, and 2-phase atomic commit.
pub trait StemExportIoPort: Send + Sync {
    fn read_wav_file(
        &self,
        path: &Path,
        max_buffer_bytes: u64,
    ) -> Result<StereoPcmBuffer, AudioDspError>;

    fn validate_output_targets(
        &self,
        output_dir: &Path,
        input_paths: &[PathBuf],
        target_names: &[String],
    ) -> Result<Vec<PathBuf>, AudioDspError>;

    fn commit_artifacts(
        &self,
        output_dir: &Path,
        artifacts: &[PendingStemArtifact],
    ) -> Result<Vec<PathBuf>, AudioDspError>;
}

/// Input request for pure-Rust stem batch export.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StemBatchExportRequest {
    pub config: StemExportConfig,
    pub tracks: Vec<StemTrackInput>,
    pub output_dir: PathBuf,
    #[serde(skip)]
    pub inline_pcm_by_clip_id: HashMap<String, StereoPcmBuffer>,
}

/// Outcome returned after 2-phase atomic commit completes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StemBatchExportOutcome {
    pub checksheet: StemCheckSheet,
    pub written_wav_paths: Vec<PathBuf>,
    pub written_checksheet_paths: Vec<PathBuf>,
    pub rendered_wav_count: usize,
}

/// Pure application workflow orchestrating stem classification, isolation verification,
/// loudness measurement, ceiling limiting, quantized WAV readback verification,
/// check-sheet generation, and 2-phase atomic commit.
pub struct StemExportFlow<'a> {
    io: &'a dyn StemExportIoPort,
}

impl<'a> StemExportFlow<'a> {
    pub fn new(io: &'a dyn StemExportIoPort) -> Self {
        Self { io }
    }

    pub fn export_batch(
        &self,
        request: &StemBatchExportRequest,
    ) -> Result<StemBatchExportOutcome, AudioDspError> {
        self.export_batch_with_warnings(request, &[])
    }

    pub fn export_batch_with_warnings(
        &self,
        request: &StemBatchExportRequest,
        extra_warnings: &[String],
    ) -> Result<StemBatchExportOutcome, AudioDspError> {
        let cfg = &request.config;
        validate_stem_export_config(cfg, &request.tracks)?;
        let resolved = resolve_and_validate_filenames(cfg)?;
        let stem_files = resolved.stem_files;
        let sheet_files = resolved.checksheet_files;

        let mut classifications = Vec::with_capacity(request.tracks.len());
        let mut role_map = HashMap::with_capacity(request.tracks.len());
        for track in &request.tracks {
            let cls = classify_track_role(track)?;
            role_map.insert(track.track_id.clone(), cls.role);
            classifications.push(cls);
        }

        let mut input_paths = Vec::new();
        for track in &request.tracks {
            for clip in &track.clips {
                if let Some(ref src) = clip.source_path {
                    if !src.trim().is_empty() {
                        input_paths.push(PathBuf::from(src));
                    }
                }
            }
        }

        let mut all_target_names = Vec::with_capacity(stem_files.len() + sheet_files.len());
        for (_, name) in &stem_files {
            all_target_names.push(name.clone());
        }
        for (_, name) in &sheet_files {
            all_target_names.push(name.clone());
        }

        let target_paths = self.io.validate_output_targets(
            &request.output_dir,
            &input_paths,
            &all_target_names,
        )?;

        // Check active track visibility under mute-first + fader-cutoff + solo rules.
        let any_solo = request.tracks.iter().any(|t| t.solo);
        let mut global_warnings = extra_warnings.to_vec();
        if any_solo {
            match cfg.solo_policy {
                StemSoloPolicy::IgnoreSolo => global_warnings.push(
                    "solo_conflict_ignored: solo flags detected; ignored by default IgnoreSolo policy to preserve all stems".to_string(),
                ),
                StemSoloPolicy::RespectSolo => global_warnings.push(
                    "solo_policy_active: RespectSolo enabled; non-solo tracks excluded from export".to_string(),
                ),
            }
        }

        let any_active_track = request
            .tracks
            .iter()
            .any(|t| is_track_active(t, any_solo, cfg.solo_policy));
        if !any_active_track {
            return Err(AudioDspError::InvalidConfig(
                "all tracks are excluded by mute, fader cutoff, or solo policy".to_string(),
            ));
        }

        // Determine whether at least one track assigned to any requested role is active.
        let mut any_selected_role_has_active_track = false;
        for &(role, _) in &stem_files {
            let has_active = request.tracks.iter().any(|t| {
                if !is_track_active(t, any_solo, cfg.solo_policy) {
                    return false;
                }
                match role_map.get(&t.track_id).copied() {
                    Some(assigned) => match role {
                        StemRole::FullMix => true,
                        StemRole::MeMix => assigned != StemRole::Dialogue,
                        specific => assigned == specific,
                    },
                    None => false,
                }
            });
            if has_active {
                any_selected_role_has_active_track = true;
                break;
            }
        }
        if !any_selected_role_has_active_track {
            return Err(AudioDspError::InvalidConfig(
                "none of the selected output stem roles have active tracks".to_string(),
            ));
        }

        // Resolve effective ducking windows.
        let any_active_dialogue = request.tracks.iter().any(|t| {
            role_map.get(&t.track_id) == Some(&StemRole::Dialogue)
                && is_track_active(t, any_solo, cfg.solo_policy)
        });
        let effective_ducking = match cfg.ducking_mode {
            StemDuckingMode::PreDucking => Vec::new(),
            StemDuckingMode::PostDucking => {
                if !cfg.ducking_windows.is_empty() && !any_active_dialogue {
                    if cfg.keep_ducking_when_dialogue_excluded {
                        global_warnings.push(
                            "ducking_kept_without_dialogue: all dialogue tracks excluded, but ducking windows kept by explicit flag".to_string(),
                        );
                        cfg.ducking_windows.clone()
                    } else {
                        global_warnings.push(
                            "ducking_skipped_dialogue_excluded: all dialogue tracks excluded; ducking windows disabled".to_string(),
                        );
                        Vec::new()
                    }
                } else {
                    cfg.ducking_windows.clone()
                }
            }
        };

        // Pre-validate clip timeline offsets BEFORE reading/resampling WAV files from disk.
        for track in &request.tracks {
            for clip in &track.clips {
                let start_frame = ms_to_frames_checked(clip.start_ms, cfg.sample_rate_hz)?;
                check_riff_wav_byte_limit(start_frame.max(1), 2, cfg.bit_depth)?;
                check_pcm_buffer_budget(start_frame.max(1), cfg.max_buffer_bytes)?;
                if let Some(dur_ms) = clip.duration_ms {
                    let dur_frames = ms_to_frames_checked(dur_ms, cfg.sample_rate_hz)?;
                    let end_frame = start_frame.checked_add(dur_frames).ok_or_else(|| {
                        AudioDspError::InvalidConfig("timeline end frame overflow".to_string())
                    })?;
                    check_riff_wav_byte_limit(end_frame, 2, cfg.bit_depth)?;
                    check_pcm_buffer_budget(end_frame, cfg.max_buffer_bytes)?;
                }
            }
        }

        // Load & resample clips (real WAV via port or inline PCM).
        let mut clip_pcm_map: HashMap<String, StereoPcmBuffer> = HashMap::new();
        let mut total_frames: u64 = 0;
        for track in &request.tracks {
            for clip in &track.clips {
                let raw_pcm = if let Some(inline) = request.inline_pcm_by_clip_id.get(&clip.clip_id)
                {
                    inline.validate()?;
                    inline.clone()
                } else if let Some(ref src_path) = clip.source_path {
                    self.io
                        .read_wav_file(Path::new(src_path), cfg.max_buffer_bytes)?
                } else {
                    return Err(AudioDspError::InvalidConfig(format!(
                        "clip '{}' must specify either source_path or inline PCM",
                        clip.clip_id
                    )));
                };

                let resampled = resample_stereo_linear(
                    &raw_pcm.samples,
                    raw_pcm.sample_rate_hz,
                    cfg.sample_rate_hz,
                    cfg.max_buffer_bytes,
                )?;
                let buf = StereoPcmBuffer {
                    sample_rate_hz: cfg.sample_rate_hz,
                    samples: resampled,
                };
                let src_frames = buf.frames() as u64;
                let source_in_frames = ms_to_frames_checked(clip.source_in_ms, cfg.sample_rate_hz)?;
                if source_in_frames >= src_frames {
                    global_warnings.push(format!(
                        "source_overrun_clamped: clip '{}' source_in_ms ({}) exceeds decoded source length",
                        clip.clip_id, clip.source_in_ms
                    ));
                } else {
                    let avail = src_frames - source_in_frames;
                    let req = match clip.duration_ms {
                        Some(d) => ms_to_frames_checked(d, cfg.sample_rate_hz)?,
                        None => avail,
                    };
                    if let Some(d) = clip.duration_ms {
                        if req > avail {
                            global_warnings.push(format!(
                                "source_overrun_clamped: clip '{}' requested duration_ms ({d}) exceeds available source length",
                                clip.clip_id
                            ));
                        }
                    }
                    let start = ms_to_frames_checked(clip.start_ms, cfg.sample_rate_hz)?;
                    let end = start.checked_add(avail.min(req)).ok_or_else(|| {
                        AudioDspError::InvalidConfig("timeline end frame overflow".to_string())
                    })?;
                    if end > total_frames {
                        total_frames = end;
                    }
                }
                clip_pcm_map.insert(clip.clip_id.clone(), buf);
            }
        }

        // Pre-allocation RIFF 4 GiB limit and memory budget checks.
        check_riff_wav_byte_limit(total_frames, 2, cfg.bit_depth)?;
        check_pcm_buffer_budget(total_frames, cfg.max_buffer_bytes)?;

        let mix_ctx = StemMixContext {
            role_map: &role_map,
            clip_pcm_map: &clip_pcm_map,
            sample_rate_hz: cfg.sample_rate_hz,
            total_frames,
            solo_policy: cfg.solo_policy,
            ducking_windows: &effective_ducking,
            max_buffer_bytes: cfg.max_buffer_bytes,
        };

        // Always compute the 4 individual stems + reference mixes to verify zero leakage & linear sum parity.
        let mut indiv_pcms: HashMap<StemRole, (Vec<f32>, usize)> = HashMap::new();
        for role in StemRole::INDIVIDUAL {
            let mixed = mix_stem_role_pcm(role, &request.tracks, &mix_ctx)?;
            indiv_pcms.insert(role, mixed);
        }

        let (full_mix_raw, full_mix_tracks) =
            mix_stem_role_pcm(StemRole::FullMix, &request.tracks, &mix_ctx)?;
        let (me_mix_raw, me_mix_tracks) =
            mix_stem_role_pcm(StemRole::MeMix, &request.tracks, &mix_ctx)?;

        // Verify linear sum parity against individual stems.
        let full_mix_sum_diff = max_linear_sum_diff(
            &full_mix_raw,
            &[
                &indiv_pcms[&StemRole::Dialogue].0,
                &indiv_pcms[&StemRole::Bgm].0,
                &indiv_pcms[&StemRole::Sfx].0,
                &indiv_pcms[&StemRole::Ambience].0,
            ],
        );
        let me_mix_sum_diff = max_linear_sum_diff(
            &me_mix_raw,
            &[
                &indiv_pcms[&StemRole::Bgm].0,
                &indiv_pcms[&StemRole::Sfx].0,
                &indiv_pcms[&StemRole::Ambience].0,
            ],
        );

        let mut stem_reports = Vec::with_capacity(stem_files.len());
        let mut artifacts = Vec::with_capacity(stem_files.len() + sheet_files.len());
        let mut overall_pass = true;

        for (idx, (role, file_name)) in stem_files.iter().enumerate() {
            let (base_pcm, active_track_count) = match *role {
                StemRole::FullMix => (full_mix_raw.clone(), full_mix_tracks),
                StemRole::MeMix => (me_mix_raw.clone(), me_mix_tracks),
                specific => indiv_pcms[&specific].clone(),
            };

            // Compute independent reference leakage check (filtering tracks strictly by role).
            let leakage_max_abs =
                compute_independent_leakage_max_abs(*role, &base_pcm, &request.tracks, &mix_ctx)?;

            let pre_quant = measure_stereo_loudness(&base_pcm, cfg.sample_rate_hz)?;
            let mut processed_pcm = base_pcm;
            let applied_gain_db = apply_lufs_and_true_peak_limiter(
                &mut processed_pcm,
                cfg.sample_rate_hz,
                cfg.normalize_enabled,
                cfg.target_lufs,
                cfg.limiter_enabled,
                cfg.ceiling_dbtp,
                cfg.bit_depth,
            )?;

            let wav_bytes = encode_wav_pcm(&processed_pcm, cfg.sample_rate_hz, cfg.bit_depth)?;
            // Quantized WAV readback verification (never trust pre-quant f32 alone).
            let readback = decode_wav_pcm(&wav_bytes, cfg.max_buffer_bytes)?;
            let post_quant = measure_stereo_loudness(&readback.samples, readback.sample_rate_hz)?;

            let mut warnings = Vec::new();
            let mut failure_reasons = Vec::new();

            if active_track_count == 0 && any_solo && cfg.solo_policy == StemSoloPolicy::RespectSolo
            {
                warnings.push(
                    "empty_after_solo: no active tracks left for this stem under RespectSolo"
                        .to_string(),
                );
                failure_reasons.push("empty_after_solo".to_string());
            }
            if post_quant.is_short_ungated {
                warnings.push(
                    "short_signal_ungated: signal is shorter than 400 ms BS.1770 gating window; skipped infinite normalization".to_string(),
                );
            }
            if leakage_max_abs > 0.0 {
                failure_reasons.push(format!(
                    "stem_leakage_detected: max_abs={leakage_max_abs:.6}"
                ));
            }
            let ceiling_pass = if cfg.limiter_enabled {
                match post_quant.true_peak_dbtp {
                    Some(dbtp) => dbtp <= cfg.ceiling_dbtp,
                    None => true,
                }
            } else {
                true
            };
            if !ceiling_pass {
                failure_reasons.push(format!(
                    "true_peak_ceiling_exceeded: measured={:?} dBTP > ceiling={:.2} dBTP",
                    post_quant.true_peak_dbtp, cfg.ceiling_dbtp
                ));
            }

            let lufs_delta_db = if cfg.normalize_enabled {
                post_quant.integrated_lufs.map(|l| l - cfg.target_lufs)
            } else {
                None
            };
            let lufs_pass =
                if cfg.normalize_enabled && !post_quant.is_silent && !post_quant.is_short_ungated {
                    match lufs_delta_db {
                        Some(delta) => {
                            let ok = delta.abs() <= cfg.lufs_tolerance_db;
                            if !ok {
                                warnings.push(format!(
                                    "lufs_out_of_tolerance: delta={delta:.2} LU exceeds ±{:.2} LU",
                                    cfg.lufs_tolerance_db
                                ));
                                failure_reasons.push("lufs_out_of_tolerance".to_string());
                            }
                            ok
                        }
                        None => {
                            failure_reasons.push("lufs_measurement_unavailable".to_string());
                            false
                        }
                    }
                } else {
                    true
                };

            if post_quant.is_silent {
                failure_reasons.push("silent_stem_output".to_string());
            }

            let pass = failure_reasons.is_empty();
            if !pass {
                overall_pass = false;
            }

            stem_reports.push(StemRenderReport {
                role: *role,
                role_label_ja: role.display_name_ja().to_string(),
                file_name: file_name.clone(),
                bit_depth: cfg.bit_depth.bits(),
                sample_rate_hz: cfg.sample_rate_hz,
                frames: total_frames,
                duration_sec: total_frames as f64 / f64::from(cfg.sample_rate_hz),
                active_track_count,
                applied_gain_db,
                pre_quant_lufs: pre_quant.integrated_lufs,
                pre_quant_true_peak_dbtp: pre_quant.true_peak_dbtp,
                post_quant_lufs: post_quant.integrated_lufs,
                post_quant_ungated_k_rms_db: post_quant.ungated_k_rms_db,
                post_quant_sample_peak_dbfs: post_quant.sample_peak_dbfs,
                post_quant_true_peak_dbtp: post_quant.true_peak_dbtp,
                target_lufs: cfg.normalize_enabled.then_some(cfg.target_lufs),
                lufs_delta_db,
                lufs_pass,
                ceiling_dbtp: cfg.limiter_enabled.then_some(cfg.ceiling_dbtp),
                ceiling_pass,
                leakage_max_abs,
                is_silent: post_quant.is_silent,
                is_short_ungated: post_quant.is_short_ungated,
                warnings,
                failure_reasons,
                pass,
            });

            artifacts.push(PendingStemArtifact {
                file_name: file_name.clone(),
                target_path: target_paths[idx].clone(),
                bytes: wav_bytes,
            });
        }

        let checksheet = redact_checksheet_for_export(&StemCheckSheet {
            schema_version: STEM_CHECKSHEET_SCHEMA_VERSION,
            project_name: cfg.project_name.clone(),
            preset_id: cfg.preset_id,
            sample_rate_hz: cfg.sample_rate_hz,
            bit_depth: cfg.bit_depth.bits(),
            solo_policy: cfg.solo_policy,
            ducking_mode: cfg.ducking_mode,
            total_frames,
            duration_sec: total_frames as f64 / f64::from(cfg.sample_rate_hz),
            me_mix_linear_sum_diff: Some(me_mix_sum_diff),
            full_mix_linear_sum_diff: Some(full_mix_sum_diff),
            global_warnings,
            classifications,
            stems: stem_reports,
            overall_pass,
        });

        let sheet_offset = stem_files.len();
        for (i, (fmt, file_name)) in sheet_files.iter().enumerate() {
            let content = match fmt {
                StemCheckSheetFormat::Json => render_checksheet_json(&checksheet)?,
                StemCheckSheetFormat::Markdown => render_checksheet_markdown(&checksheet),
                StemCheckSheetFormat::Csv => render_checksheet_csv(&checksheet),
            };
            artifacts.push(PendingStemArtifact {
                file_name: file_name.clone(),
                target_path: target_paths[sheet_offset + i].clone(),
                bytes: content.into_bytes(),
            });
        }

        let committed_paths = self.io.commit_artifacts(&request.output_dir, &artifacts)?;
        let written_wav_paths = committed_paths[..stem_files.len()].to_vec();
        let written_checksheet_paths = committed_paths[stem_files.len()..].to_vec();

        Ok(StemBatchExportOutcome {
            checksheet,
            rendered_wav_count: written_wav_paths.len(),
            written_wav_paths,
            written_checksheet_paths,
        })
    }
}

fn max_linear_sum_diff(target: &[f32], parts: &[&[f32]]) -> f64 {
    let mut max_diff = 0.0_f64;
    for (i, &actual) in target.iter().enumerate() {
        let sum: f64 = parts.iter().map(|p| f64::from(p[i])).sum();
        let diff = (f64::from(actual) - sum).abs();
        if diff > max_diff {
            max_diff = diff;
        }
    }
    max_diff
}

fn compute_independent_leakage_max_abs(
    role: StemRole,
    actual: &[f32],
    tracks: &[StemTrackInput],
    ctx: &StemMixContext<'_>,
) -> Result<f64, AudioDspError> {
    let filtered_tracks: Vec<StemTrackInput> = tracks
        .iter()
        .filter(|t| match ctx.role_map.get(&t.track_id).copied() {
            Some(assigned) => match role {
                StemRole::FullMix => true,
                StemRole::MeMix => assigned != StemRole::Dialogue,
                specific => assigned == specific,
            },
            None => false,
        })
        .cloned()
        .collect();
    let any_solo_original = tracks.iter().any(|t| t.solo);
    let subset_solo_policy = if any_solo_original && ctx.solo_policy == StemSoloPolicy::RespectSolo
    {
        StemSoloPolicy::IgnoreSolo
    } else {
        ctx.solo_policy
    };
    let subset_active: Vec<StemTrackInput> =
        if any_solo_original && ctx.solo_policy == StemSoloPolicy::RespectSolo {
            filtered_tracks
                .into_iter()
                .filter(|t| t.solo && !t.muted && !t.sub_bus_muted)
                .collect()
        } else {
            filtered_tracks
        };
    let subset_ctx = StemMixContext {
        role_map: ctx.role_map,
        clip_pcm_map: ctx.clip_pcm_map,
        sample_rate_hz: ctx.sample_rate_hz,
        total_frames: ctx.total_frames,
        solo_policy: subset_solo_policy,
        ducking_windows: ctx.ducking_windows,
        max_buffer_bytes: ctx.max_buffer_bytes,
    };
    let (reference, _) = mix_stem_role_pcm(role, &subset_active, &subset_ctx)?;
    let mut max_abs = 0.0_f64;
    for (&a, &r) in actual.iter().zip(reference.iter()) {
        let diff = (f64::from(a) - f64::from(r)).abs();
        if diff > max_abs {
            max_abs = diff;
        }
    }
    Ok(max_abs)
}
