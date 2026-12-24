use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use shitateya_core::app::{
    execute_pitch_time_stretch_file, execute_restore_voice_audio_file,
    parse_checksheet_format_strict, parse_individual_stem_role_strict,
    parse_stem_ducking_mode_strict, parse_stem_preset_strict, parse_stem_role_strict,
    parse_stem_solo_policy_strict, PitchTimeMode, PitchTimeStretchFileRequest,
    PitchTimeWavBitDepth, ProjectStemExportOptions, RestoreVoiceAudioFileRequest,
    RestoreWavBitDepth,
};
use shitateya_core::features::audio_dsp::adapters::FfmpegAudioProcessor;
use shitateya_core::features::audio_dsp::application::flows::{
    AudioDspFlows, AudioProcessOutcome, SpectrumAnalysisOutcome, StemBatchExportOutcome,
};
use shitateya_core::features::audio_dsp::application::ports::{
    AudioAnalysisReport, AudioAnalysisWindow,
};
use shitateya_core::features::audio_dsp::domain::{
    builtin_audio_dsp_presets, AudioDspChain, AudioDspError, AudioDspPresetId,
    FrequencyResponsePoint, PowerLineFrequency, SpectrumBandMeasurement, StemBitDepth,
    StemDuckingMode, StemSoloPolicy, VoiceRestorationConfig, DEFAULT_PITCH_TIME_FFT_SIZE,
};
use specta::Type;
use tauri::State;

use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AppError, ExportAudioStemsInput, ExportAudioStemsResultDto, PitchTimeStretchAudioInput,
    PitchTimeStretchAudioResultDto, RestoreVoiceAudioInput, RestoreVoiceAudioResultDto,
    StemCheckSheetDto, StemRenderReportDto, StemTrackClassificationDto,
};

const DEFAULT_CURVE_POINTS: u32 = 64;
const MIN_CURVE_POINTS: u32 = 2;
const MAX_CURVE_POINTS: u32 = 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioDspPresetDto {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub chain_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EvaluateAudioDspCurveInput {
    pub chain_json: String,
    pub num_points: Option<u32>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FrequencyResponsePointDto {
    pub frequency_hz: f64,
    pub magnitude_db: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioDspCurveDto {
    pub sample_rate_hz: u32,
    pub points: Vec<FrequencyResponsePointDto>,
    pub active_stage_count: u32,
    pub filter_chain: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProcessAudioDspFileInput {
    pub input_path: String,
    pub output_path: String,
    pub chain_json: Option<String>,
    pub preset_slug: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumBandMeasurementDto {
    pub label: String,
    pub low_hz: f64,
    pub high_hz: f64,
    pub center_hz: f64,
    pub energy_db: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioSpectrumAnalysisDto {
    pub duration_sec: f64,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub rms_db: f64,
    pub peak_db: f64,
    pub left_rms_db: Option<f64>,
    pub right_rms_db: Option<f64>,
    pub spectrum_bands: Vec<SpectrumBandMeasurementDto>,
    pub dominant_frequency_hz: Option<f64>,
    pub eq_response_curve: Option<Vec<FrequencyResponsePointDto>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProcessAudioDspFileResultDto {
    pub input_path: String,
    pub output_path: String,
    pub active_stage_count: u32,
    pub filter_chain: Option<String>,
    pub metrics: AudioSpectrumAnalysisDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MeasureAudioDspSpectrumInput {
    pub input_path: String,
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
    pub preview_chain_json: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub fn list_audio_dsp_presets() -> Result<Vec<AudioDspPresetDto>, AppError> {
    builtin_audio_dsp_presets()
        .into_iter()
        .map(|preset| {
            let chain_json = serde_json::to_string(&preset.chain).map_err(|err| {
                AppError::IoError(format!(
                    "Failed to serialize audio DSP preset '{}': {err}",
                    preset.slug
                ))
            })?;
            Ok(AudioDspPresetDto {
                id: preset_id_key(preset.id).to_string(),
                slug: preset.slug,
                name: preset.name,
                description: preset.description,
                chain_json,
            })
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub fn evaluate_audio_dsp_curve(
    input: EvaluateAudioDspCurveInput,
) -> Result<AudioDspCurveDto, AppError> {
    let chain = parse_audio_dsp_chain_json(&input.chain_json)?;
    let num_points = input.num_points.unwrap_or(DEFAULT_CURVE_POINTS);
    if !(MIN_CURVE_POINTS..=MAX_CURVE_POINTS).contains(&num_points) {
        return Err(AppError::InvalidInput(format!(
            "num_points ({num_points}) must be within {MIN_CURVE_POINTS}..={MAX_CURVE_POINTS}"
        )));
    }

    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);
    let plan = flows
        .preview_chain_plan(&chain, num_points as usize)
        .map_err(map_audio_dsp_error)?;

    Ok(AudioDspCurveDto {
        sample_rate_hz: chain.sample_rate_hz,
        points: plan
            .eq_response_curve
            .into_iter()
            .map(to_frequency_point_dto)
            .collect(),
        active_stage_count: u32::try_from(plan.filter_plan.active_stage_count).unwrap_or(u32::MAX),
        filter_chain: plan.filter_plan.filter_chain,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn process_audio_dsp_file(
    input: ProcessAudioDspFileInput,
) -> Result<ProcessAudioDspFileResultDto, AppError> {
    run_blocking(move || {
        let processor = FfmpegAudioProcessor;
        let flows = AudioDspFlows::new(&processor);

        let chain_raw = input
            .chain_json
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let preset_slug = input
            .preset_slug
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let outcome = if let Some(raw_json) = chain_raw {
            let chain = parse_audio_dsp_chain_json(raw_json)?;
            flows
                .apply_chain(&input.input_path, &input.output_path, &chain)
                .map_err(map_audio_dsp_error)?
        } else if let Some(slug) = preset_slug {
            flows
                .apply_preset_by_slug(&input.input_path, &input.output_path, slug)
                .map_err(map_audio_dsp_error)?
        } else {
            return Err(AppError::InvalidInput(
                "Either chain_json or preset_slug must be provided".to_string(),
            ));
        };

        Ok(to_process_result_dto(outcome))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn measure_audio_dsp_spectrum(
    input: MeasureAudioDspSpectrumInput,
) -> Result<AudioSpectrumAnalysisDto, AppError> {
    run_blocking(move || {
        let preview_chain = match input
            .preview_chain_json
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_json) => Some(parse_audio_dsp_chain_json(raw_json)?),
            None => None,
        };

        let window = if input.start_sec.is_some() || input.end_sec.is_some() {
            Some(AudioAnalysisWindow {
                start_sec: input.start_sec,
                end_sec: input.end_sec,
            })
        } else {
            None
        };

        let processor = FfmpegAudioProcessor;
        let flows = AudioDspFlows::new(&processor);
        let outcome = flows
            .analyze_spectrum(
                &input.input_path,
                window,
                preview_chain.as_ref().map(|chain| &chain.eq),
            )
            .map_err(map_audio_dsp_error)?;

        Ok(to_spectrum_analysis_dto(outcome))
    })
    .await
}

fn parse_audio_dsp_chain_json(raw_json: &str) -> Result<AudioDspChain, AppError> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "chain_json must not be empty".to_string(),
        ));
    }
    serde_json::from_str::<AudioDspChain>(trimmed)
        .map_err(|err| AppError::InvalidInput(format!("Invalid audio DSP chain JSON: {err}")))
}

fn preset_id_key(id: AudioDspPresetId) -> &'static str {
    match id {
        AudioDspPresetId::VoiceClarity => "voice_clarity",
        AudioDspPresetId::Podcast => "podcast",
        AudioDspPresetId::CinemaWarmth => "cinema_warmth",
        AudioDspPresetId::ClubBass => "club_bass",
        AudioDspPresetId::ConcertHall => "concert_hall",
        AudioDspPresetId::LoFiRadio => "lo_fi_radio",
    }
}

fn map_audio_dsp_error(err: AudioDspError) -> AppError {
    match err {
        AudioDspError::InvalidConfig(msg) => AppError::InvalidInput(msg),
        AudioDspError::PresetNotFound(msg) => AppError::NotFound(msg),
        AudioDspError::EngineUnavailable(msg) => AppError::IoError(msg),
        AudioDspError::ProcessingFailed(msg) => AppError::ExportError(msg),
    }
}

fn to_frequency_point_dto(point: FrequencyResponsePoint) -> FrequencyResponsePointDto {
    FrequencyResponsePointDto {
        frequency_hz: point.frequency_hz,
        magnitude_db: point.magnitude_db,
    }
}

fn to_spectrum_band_dto(band: SpectrumBandMeasurement) -> SpectrumBandMeasurementDto {
    SpectrumBandMeasurementDto {
        label: band.label,
        low_hz: band.low_hz,
        high_hz: band.high_hz,
        center_hz: band.center_hz,
        energy_db: band.energy_db,
    }
}

fn to_report_dto(
    report: AudioAnalysisReport,
    eq_response_curve: Option<Vec<FrequencyResponsePoint>>,
) -> AudioSpectrumAnalysisDto {
    AudioSpectrumAnalysisDto {
        duration_sec: report.duration_sec,
        sample_rate_hz: report.sample_rate_hz,
        channels: report.channels,
        rms_db: report.rms_db,
        peak_db: report.peak_db,
        left_rms_db: report.left_rms_db,
        right_rms_db: report.right_rms_db,
        spectrum_bands: report
            .spectrum_bands
            .into_iter()
            .map(to_spectrum_band_dto)
            .collect(),
        dominant_frequency_hz: report.dominant_frequency_hz,
        eq_response_curve: eq_response_curve
            .map(|curve| curve.into_iter().map(to_frequency_point_dto).collect()),
    }
}

fn to_spectrum_analysis_dto(outcome: SpectrumAnalysisOutcome) -> AudioSpectrumAnalysisDto {
    to_report_dto(outcome.analysis, outcome.eq_response_curve)
}

fn to_process_result_dto(outcome: AudioProcessOutcome) -> ProcessAudioDspFileResultDto {
    ProcessAudioDspFileResultDto {
        input_path: outcome.input_path,
        output_path: outcome.output_path,
        active_stage_count: u32::try_from(outcome.filter_plan.active_stage_count)
            .unwrap_or(u32::MAX),
        filter_chain: outcome.filter_plan.filter_chain,
        metrics: to_report_dto(outcome.metrics, None),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn export_audio_stems(
    state: State<'_, AppState>,
    input: ExportAudioStemsInput,
) -> Result<ExportAudioStemsResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let output_dir = input.output_dir.trim();
        if output_dir.is_empty() {
            return Err(AppError::InvalidInput(
                "outputDir must not be empty".to_string(),
            ));
        }
        let project_id = input.project_id.trim();
        if project_id.is_empty() {
            return Err(AppError::InvalidInput(
                "projectId must not be empty".to_string(),
            ));
        }
        let preset = input
            .preset
            .as_deref()
            .map(parse_stem_preset_strict)
            .transpose()
            .map_err(map_audio_dsp_error)?;
        let roles = match input.stems {
            Some(items) => {
                if items.is_empty() {
                    return Err(AppError::InvalidInput(
                        "stems must not be empty".to_string(),
                    ));
                }
                let mut parsed = Vec::with_capacity(items.len());
                for item in items {
                    let role = parse_stem_role_strict(&item).map_err(map_audio_dsp_error)?;
                    if parsed.contains(&role) {
                        return Err(AppError::InvalidInput(format!(
                            "duplicate stem role '{}'",
                            role.slug()
                        )));
                    }
                    parsed.push(role);
                }
                Some(parsed)
            }
            None => None,
        };
        let bit_depth = input
            .bit_depth
            .map(|b| {
                u16::try_from(b)
                    .map_err(|_| AppError::InvalidInput(format!("invalid bitDepth: {b}")))
                    .and_then(|bits| StemBitDepth::from_bits(bits).map_err(map_audio_dsp_error))
            })
            .transpose()?;
        let solo_policy = input
            .solo_policy
            .as_deref()
            .map(parse_stem_solo_policy_strict)
            .transpose()
            .map_err(map_audio_dsp_error)?;
        let ducking_mode = input
            .ducking_mode
            .as_deref()
            .map(parse_stem_ducking_mode_strict)
            .transpose()
            .map_err(map_audio_dsp_error)?;
        let checksheet_formats = match input.checksheet_formats {
            Some(items) => {
                let mut parsed = Vec::with_capacity(items.len());
                for item in items {
                    let fmt = parse_checksheet_format_strict(&item).map_err(map_audio_dsp_error)?;
                    if parsed.contains(&fmt) {
                        return Err(AppError::InvalidInput(format!(
                            "duplicate checksheet format '{}'",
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
        if let Some(map) = input.role_overrides {
            for (track_id, role_raw) in map {
                let role =
                    parse_individual_stem_role_strict(&role_raw).map_err(map_audio_dsp_error)?;
                role_overrides.insert(track_id, role);
            }
        }

        let options = ProjectStemExportOptions {
            output_dir: PathBuf::from(output_dir),
            preset,
            roles,
            bit_depth,
            sample_rate_hz: input.sample_rate_hz,
            solo_policy,
            ducking_mode,
            keep_ducking_when_dialogue_excluded: input.keep_ducking_when_dialogue_excluded,
            normalize_enabled: input.normalize_enabled,
            target_lufs: input.target_lufs,
            lufs_tolerance_db: input.lufs_tolerance_db,
            limiter_enabled: input.limiter_enabled,
            ceiling_dbtp: input.ceiling_dbtp,
            filename_template: input.filename_template,
            checksheet_base_name: input.checksheet_base_name,
            checksheet_formats,
            role_overrides,
        };

        let outcome = core
            .export_audio_stems(project_id, &options)
            .map_err(AppError::from)?;

        Ok(to_export_stems_dto(project_id, output_dir, outcome))
    })
    .await
}

fn to_export_stems_dto(
    project_id: &str,
    output_dir: &str,
    outcome: StemBatchExportOutcome,
) -> ExportAudioStemsResultDto {
    let sheet = outcome.checksheet;
    let solo_policy = match sheet.solo_policy {
        StemSoloPolicy::IgnoreSolo => "ignore_solo",
        StemSoloPolicy::RespectSolo => "respect_solo",
    };
    let ducking_mode = match sheet.ducking_mode {
        StemDuckingMode::PostDucking => "post_ducking",
        StemDuckingMode::PreDucking => "pre_ducking",
    };
    ExportAudioStemsResultDto {
        project_id: project_id.to_string(),
        output_dir: output_dir.to_string(),
        rendered_wav_count: u32::try_from(outcome.rendered_wav_count).unwrap_or(u32::MAX),
        written_wav_paths: outcome
            .written_wav_paths
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        written_checksheet_paths: outcome
            .written_checksheet_paths
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        checksheet: StemCheckSheetDto {
            schema_version: sheet.schema_version,
            project_name: sheet.project_name,
            preset_id: sheet.preset_id.map(|id| id.slug().to_string()),
            sample_rate_hz: sheet.sample_rate_hz,
            bit_depth: sheet.bit_depth,
            solo_policy: solo_policy.to_string(),
            ducking_mode: ducking_mode.to_string(),
            total_frames: sheet.total_frames as f64,
            duration_sec: sheet.duration_sec,
            me_mix_linear_sum_diff: sheet.me_mix_linear_sum_diff,
            full_mix_linear_sum_diff: sheet.full_mix_linear_sum_diff,
            global_warnings: sheet.global_warnings,
            classifications: sheet
                .classifications
                .into_iter()
                .map(|c| StemTrackClassificationDto {
                    track_id: c.track_id,
                    track_name: c.track_name,
                    role: c.role.slug().to_string(),
                    manual_override: c.manual_override,
                    ambiguous_match: c.ambiguous_match,
                    fallback_unclassified: c.fallback_unclassified,
                    warnings: c.warnings,
                })
                .collect(),
            stems: sheet
                .stems
                .into_iter()
                .map(|s| StemRenderReportDto {
                    role: s.role.slug().to_string(),
                    role_label_ja: s.role_label_ja,
                    file_name: s.file_name,
                    bit_depth: s.bit_depth,
                    sample_rate_hz: s.sample_rate_hz,
                    frames: s.frames as f64,
                    duration_sec: s.duration_sec,
                    active_track_count: u32::try_from(s.active_track_count).unwrap_or(u32::MAX),
                    applied_gain_db: s.applied_gain_db,
                    pre_quant_lufs: s.pre_quant_lufs,
                    pre_quant_true_peak_dbtp: s.pre_quant_true_peak_dbtp,
                    post_quant_lufs: s.post_quant_lufs,
                    post_quant_ungated_k_rms_db: s.post_quant_ungated_k_rms_db,
                    post_quant_sample_peak_dbfs: s.post_quant_sample_peak_dbfs,
                    post_quant_true_peak_dbtp: s.post_quant_true_peak_dbtp,
                    target_lufs: s.target_lufs,
                    lufs_delta_db: s.lufs_delta_db,
                    lufs_pass: s.lufs_pass,
                    ceiling_dbtp: s.ceiling_dbtp,
                    ceiling_pass: s.ceiling_pass,
                    leakage_max_abs: s.leakage_max_abs,
                    is_silent: s.is_silent,
                    is_short_ungated: s.is_short_ungated,
                    warnings: s.warnings,
                    failure_reasons: s.failure_reasons,
                    pass: s.pass,
                })
                .collect(),
            overall_pass: sheet.overall_pass,
        },
    }
}

#[tauri::command]
#[specta::specta]
pub async fn restore_voice_audio(
    input: RestoreVoiceAudioInput,
) -> Result<RestoreVoiceAudioResultDto, AppError> {
    run_blocking(move || {
        let output_bit_depth = match input.output_bit_depth.as_deref() {
            Some(raw) => Some(RestoreWavBitDepth::parse_strict(raw).map_err(map_audio_dsp_error)?),
            None => None,
        };

        let mut config = VoiceRestorationConfig::default();
        if let Some(v) = input.denoise_enabled {
            config.spectral_denoise.enabled = v;
        }
        if let Some(v) = input.fft_size {
            config.spectral_denoise.fft_size = v as usize;
        }
        if let Some(v) = input.reduction_db {
            config.spectral_denoise.reduction_db = v;
        }
        if let Some(v) = input.sensitivity {
            config.spectral_denoise.sensitivity = v;
        }
        if let Some(v) = input.smoothing {
            config.spectral_denoise.smoothing = v;
        }
        if let Some(v) = input.spectral_floor_db {
            config.spectral_denoise.spectral_floor_db = v;
        }
        if let Some(v) = input.auto_noise_floor {
            config.spectral_denoise.auto_noise_floor = v;
        }
        if let Some(v) = input.auto_noise_percentile {
            config.spectral_denoise.auto_noise_percentile = v;
        }
        if let Some(v) = input.link_stereo_gain {
            config.spectral_denoise.link_stereo_gain = v;
        }
        if let Some(v) = input.hum_enabled {
            config.hum_removal.enabled = v;
        }
        if let Some(v) = input.hum_frequency_hz {
            config.hum_removal.fundamental = match v {
                50 => PowerLineFrequency::Hz50,
                60 => PowerLineFrequency::Hz60,
                other => {
                    return Err(AppError::InvalidInput(format!(
                        "hum_frequency_hz は 50 または 60 を指定してください（指定値: {other}）。"
                    )));
                }
            };
        }
        if let Some(v) = input.hum_harmonics {
            config.hum_removal.harmonics = u8::try_from(v)
                .map_err(|_| AppError::InvalidInput(format!("hum_harmonics が範囲外です: {v}")))?;
        }
        if let Some(v) = input.hum_q {
            config.hum_removal.q = v;
        }
        if let Some(v) = input.hum_stages {
            config.hum_removal.stages = u8::try_from(v)
                .map_err(|_| AppError::InvalidInput(format!("hum_stages が範囲外です: {v}")))?;
        }
        if let Some(v) = input.de_plosive_enabled {
            config.de_plosive.enabled = v;
        }
        if let Some(v) = input.de_plosive_cutoff_hz {
            config.de_plosive.cutoff_hz = v;
        }
        if let Some(v) = input.de_plosive_threshold_db {
            config.de_plosive.threshold_db = v;
        }
        if let Some(v) = input.de_plosive_max_reduction_db {
            config.de_plosive.max_reduction_db = v;
        }
        if let Some(v) = input.de_plosive_attack_ms {
            config.de_plosive.attack_ms = v;
        }
        if let Some(v) = input.de_plosive_release_ms {
            config.de_plosive.release_ms = v;
        }
        if let Some(v) = input.de_esser_enabled {
            config.de_esser.enabled = v;
        }
        if let Some(v) = input.de_esser_low_hz {
            config.de_esser.low_hz = v;
        }
        if let Some(v) = input.de_esser_high_hz {
            config.de_esser.high_hz = v;
        }
        if let Some(v) = input.de_esser_threshold_db {
            config.de_esser.threshold_db = v;
        }
        if let Some(v) = input.de_esser_ratio {
            config.de_esser.ratio = v;
        }
        if let Some(v) = input.de_esser_max_reduction_db {
            config.de_esser.max_reduction_db = v;
        }
        if let Some(v) = input.de_esser_attack_ms {
            config.de_esser.attack_ms = v;
        }
        if let Some(v) = input.de_esser_release_ms {
            config.de_esser.release_ms = v;
        }

        let req = RestoreVoiceAudioFileRequest {
            input_path: PathBuf::from(input.input_path),
            output_path: PathBuf::from(input.output_path),
            config,
            noise_profile_start_sec: input.noise_profile_start_sec,
            noise_profile_end_sec: input.noise_profile_end_sec,
            output_bit_depth,
            overwrite: input.overwrite.unwrap_or(false),
        };
        let report = execute_restore_voice_audio_file(&req).map_err(|err| match err {
            shitateya_core::app::CoreError::AudioDsp(dsp_err) => map_audio_dsp_error(dsp_err),
            other => AppError::IoError(other.to_string()),
        })?;
        Ok(RestoreVoiceAudioResultDto {
            output_path: report.output_path,
            sample_rate_hz: report.sample_rate_hz,
            channels: report.channels,
            frames: report.frames,
            output_bit_depth: report.output_bit_depth,
            processed_stft_frames: report.processed_stft_frames,
            used_auto_noise_profile: report.used_auto_noise_profile,
            noise_profile_frames: report.noise_profile_frames,
            applied_hum_harmonics_hz: report.applied_hum_harmonics_hz,
            max_de_plosive_reduction_db: report.max_de_plosive_reduction_db,
            max_de_esser_reduction_db: report.max_de_esser_reduction_db,
            input_rms_db: report.input_rms_db,
            output_rms_db: report.output_rms_db,
            peak_db: report.peak_db,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn audio_pitch_time_stretch(
    input: PitchTimeStretchAudioInput,
) -> Result<PitchTimeStretchAudioResultDto, AppError> {
    run_blocking(move || {
        let mode = match input.mode.as_deref() {
            Some(raw) => PitchTimeMode::parse_strict(raw).map_err(map_audio_dsp_error)?,
            None => PitchTimeMode::Auto,
        };
        let output_bit_depth = match input.output_bit_depth.as_deref() {
            Some(raw) => {
                Some(PitchTimeWavBitDepth::parse_strict(raw).map_err(map_audio_dsp_error)?)
            }
            None => None,
        };

        let req = PitchTimeStretchFileRequest {
            input_path: PathBuf::from(input.input_path),
            output_path: PathBuf::from(input.output_path),
            mode,
            time_ratio: input.time_ratio.unwrap_or(1.0),
            pitch_semitones: input.pitch_semitones.unwrap_or(0.0),
            fft_size: input.fft_size.unwrap_or(DEFAULT_PITCH_TIME_FFT_SIZE as u32) as usize,
            preserve_transients: input.preserve_transients.unwrap_or(true),
            transient_sensitivity: input.transient_sensitivity.unwrap_or(1.5),
            dry_wet_mix: input.dry_wet_mix.unwrap_or(1.0),
            limiter_ceiling_linear: input.limiter_ceiling_linear,
            output_bit_depth,
            overwrite: input.overwrite.unwrap_or(false),
        };
        let report = execute_pitch_time_stretch_file(&req).map_err(|err| match err {
            shitateya_core::app::CoreError::AudioDsp(dsp_err) => map_audio_dsp_error(dsp_err),
            other => AppError::IoError(other.to_string()),
        })?;
        Ok(PitchTimeStretchAudioResultDto {
            output_path: report.output_path,
            sample_rate_hz: report.sample_rate_hz,
            channels: report.channels,
            input_frames: report.input_frames,
            output_frames: report.output_frames,
            input_duration_sec: report.input_duration_sec,
            output_duration_sec: report.output_duration_sec,
            actual_time_ratio: report.actual_time_ratio,
            output_bit_depth: report.output_bit_depth,
            requested_mode: report.requested_mode,
            resolved_algorithm: report.resolved_algorithm,
            mode_selection_reason: report.mode_selection_reason,
            time_ratio: report.time_ratio,
            pitch_semitones: report.pitch_semitones,
            pitch_factor: report.pitch_factor,
            processed_frames: report.processed_frames,
            transient_resets: report.transient_resets,
            limiter_engaged: report.limiter_engaged,
            input_rms_db: report.input_rms_db,
            output_rms_db: report.output_rms_db,
            peak_linear: report.peak_linear,
            peak_db: report.peak_db,
        })
    })
    .await
}
