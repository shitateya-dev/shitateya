use serde::{Deserialize, Serialize};
use shitateya_core::features::audio_dsp::adapters::FfmpegAudioProcessor;
use shitateya_core::features::audio_dsp::application::flows::{
    AudioDspFlows, AudioProcessOutcome, SpectrumAnalysisOutcome,
};
use shitateya_core::features::audio_dsp::application::ports::{
    AudioAnalysisReport, AudioAnalysisWindow,
};
use shitateya_core::features::audio_dsp::domain::{
    builtin_audio_dsp_presets, AudioDspChain, AudioDspError, AudioDspPresetId,
    FrequencyResponsePoint, SpectrumBandMeasurement,
};
use specta::Type;

use crate::commands::run_blocking;
use crate::contracts::AppError;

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
