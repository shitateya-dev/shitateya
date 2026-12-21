use serde::{Deserialize, Serialize};

use crate::features::audio_dsp::application::ports::{
    AudioAnalysisReport, AudioAnalysisWindow, AudioProcessRequest, AudioProcessorPort,
};
use crate::features::audio_dsp::domain::{
    build_ffmpeg_audio_filter_chain, compute_eq_frequency_response, find_audio_dsp_preset_by_slug,
    find_builtin_audio_dsp_preset, standard_log_frequency_grid, AudioDspChain, AudioDspError,
    AudioDspPreset, AudioDspPresetId, AudioFilterPlan, FrequencyResponsePoint, ParametricEq6Band,
};

/// Result of applying a non-destructive audio DSP chain to a media file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioProcessOutcome {
    pub input_path: String,
    pub output_path: String,
    pub filter_plan: AudioFilterPlan,
    pub metrics: AudioAnalysisReport,
}

/// Zero-I/O preview plan combining compiled FFmpeg filters and predicted EQ curve.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioDspPreviewPlan {
    pub filter_plan: AudioFilterPlan,
    pub eq_response_curve: Vec<FrequencyResponsePoint>,
}

/// Combined real measured audio spectrum with optional predicted EQ curve overlay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumAnalysisOutcome {
    pub analysis: AudioAnalysisReport,
    pub eq_response_curve: Option<Vec<FrequencyResponsePoint>>,
}

/// Detailed inspection of a built-in studio preset alongside its compiled plan and EQ curve.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetInspectionOutcome {
    pub preset: AudioDspPreset,
    pub preview_plan: AudioDspPreviewPlan,
}

/// Application workflows for non-destructive audio DSP processing, built-in studio
/// preset application, and real waveform/spectrum analysis.
pub struct AudioDspFlows<'a> {
    processor: &'a dyn AudioProcessorPort,
}

impl<'a> AudioDspFlows<'a> {
    pub fn new(processor: &'a dyn AudioProcessorPort) -> Self {
        Self { processor }
    }

    /// Non-destructively applies a validated `AudioDspChain` from `input_path` to a
    /// distinct `output_path` and measures the processed audio signal.
    pub fn apply_chain(
        &self,
        input_path: &str,
        output_path: &str,
        chain: &AudioDspChain,
    ) -> Result<AudioProcessOutcome, AudioDspError> {
        validate_non_destructive_paths(input_path, output_path)?;
        let filter_plan = build_ffmpeg_audio_filter_chain(chain)?;
        let request = AudioProcessRequest {
            input_path: input_path.to_string(),
            output_path: output_path.to_string(),
            filter_chain: filter_plan.filter_chain.clone(),
            sample_rate_hz: chain.sample_rate_hz,
        };
        self.processor.process_audio(&request)?;
        let metrics = self.processor.analyze_audio(output_path, None)?;

        Ok(AudioProcessOutcome {
            input_path: input_path.to_string(),
            output_path: output_path.to_string(),
            filter_plan,
            metrics,
        })
    }

    /// Applies one of the built-in studio presets non-destructively.
    pub fn apply_preset(
        &self,
        input_path: &str,
        output_path: &str,
        preset_id: AudioDspPresetId,
    ) -> Result<AudioProcessOutcome, AudioDspError> {
        let preset = find_builtin_audio_dsp_preset(preset_id);
        self.apply_chain(input_path, output_path, &preset.chain)
    }

    /// Resolves a built-in preset by slug (e.g. `"voice-clarity"`, `"podcast"`) and
    /// applies it non-destructively.
    pub fn apply_preset_by_slug(
        &self,
        input_path: &str,
        output_path: &str,
        slug: &str,
    ) -> Result<AudioProcessOutcome, AudioDspError> {
        let preset = find_audio_dsp_preset_by_slug(slug)
            .ok_or_else(|| AudioDspError::PresetNotFound(slug.to_string()))?;
        self.apply_chain(input_path, output_path, &preset.chain)
    }

    /// Measures real RMS, peak, stereo balance, 8-band spectrum energy, and dominant
    /// frequency for an audio file (optionally over a time window), and optionally
    /// computes the predicted 6-band EQ response curve at matching sample rate.
    pub fn analyze_spectrum(
        &self,
        input_path: &str,
        window: Option<AudioAnalysisWindow>,
        preview_eq: Option<&ParametricEq6Band>,
    ) -> Result<SpectrumAnalysisOutcome, AudioDspError> {
        if input_path.trim().is_empty() {
            return Err(AudioDspError::InvalidConfig(
                "input_path must not be empty".to_string(),
            ));
        }
        if let Some(win) = window {
            validate_analysis_window(win)?;
        }

        let analysis = self.processor.analyze_audio(input_path, window)?;
        let eq_response_curve = match preview_eq {
            Some(eq) => {
                eq.validate(analysis.sample_rate_hz)?;
                let grid = standard_log_frequency_grid(64);
                Some(compute_eq_frequency_response(
                    eq,
                    analysis.sample_rate_hz,
                    &grid,
                ))
            }
            None => None,
        };

        Ok(SpectrumAnalysisOutcome {
            analysis,
            eq_response_curve,
        })
    }

    /// Validates an `AudioDspChain`, compiles its FFmpeg filter plan, and calculates
    /// its theoretical EQ frequency response curve without running external media I/O.
    pub fn preview_chain_plan(
        &self,
        chain: &AudioDspChain,
        curve_points: usize,
    ) -> Result<AudioDspPreviewPlan, AudioDspError> {
        let filter_plan = build_ffmpeg_audio_filter_chain(chain)?;
        let grid = standard_log_frequency_grid(curve_points);
        let eq_response_curve =
            compute_eq_frequency_response(&chain.eq, chain.sample_rate_hz, &grid);
        Ok(AudioDspPreviewPlan {
            filter_plan,
            eq_response_curve,
        })
    }

    /// Inspects a built-in studio preset together with its compiled filter chain and
    /// predicted EQ frequency response curve.
    pub fn inspect_preset(
        &self,
        preset_id: AudioDspPresetId,
        curve_points: usize,
    ) -> Result<PresetInspectionOutcome, AudioDspError> {
        let preset = find_builtin_audio_dsp_preset(preset_id);
        let preview_plan = self.preview_chain_plan(&preset.chain, curve_points)?;
        Ok(PresetInspectionOutcome {
            preset,
            preview_plan,
        })
    }
}

fn validate_non_destructive_paths(
    input_path: &str,
    output_path: &str,
) -> Result<(), AudioDspError> {
    let input = input_path.trim();
    let output = output_path.trim();
    if input.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "input_path must not be empty".to_string(),
        ));
    }
    if output.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "output_path must not be empty".to_string(),
        ));
    }
    if input == output {
        return Err(AudioDspError::InvalidConfig(
            "output_path must differ from input_path to preserve non-destructive editing"
                .to_string(),
        ));
    }
    Ok(())
}

fn validate_analysis_window(window: AudioAnalysisWindow) -> Result<(), AudioDspError> {
    if let Some(start) = window.start_sec {
        if !start.is_finite() || start < 0.0 {
            return Err(AudioDspError::InvalidConfig(format!(
                "analysis window start_sec ({start}) must be finite and >= 0"
            )));
        }
    }
    if let Some(end) = window.end_sec {
        if !end.is_finite() || end <= 0.0 {
            return Err(AudioDspError::InvalidConfig(format!(
                "analysis window end_sec ({end}) must be finite and > 0"
            )));
        }
    }
    if let (Some(start), Some(end)) = (window.start_sec, window.end_sec) {
        if end <= start {
            return Err(AudioDspError::InvalidConfig(format!(
                "analysis window end_sec ({end}) must be greater than start_sec ({start})"
            )));
        }
    }
    Ok(())
}
