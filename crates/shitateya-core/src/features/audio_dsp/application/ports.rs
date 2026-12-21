use serde::{Deserialize, Serialize};

use crate::features::audio_dsp::domain::{AudioDspError, SpectrumBandMeasurement};

/// Parameters passed to the concrete audio processing port.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioProcessRequest {
    pub input_path: String,
    pub output_path: String,
    pub filter_chain: Option<String>,
    pub sample_rate_hz: u32,
}

/// Optional time slice (in seconds) for windowed signal & spectrum measurement.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct AudioAnalysisWindow {
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
}

/// Real measured loudness, stereo balance, and frequency-band energy report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioAnalysisReport {
    pub duration_sec: f64,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub rms_db: f64,
    pub peak_db: f64,
    pub left_rms_db: Option<f64>,
    pub right_rms_db: Option<f64>,
    pub spectrum_bands: Vec<SpectrumBandMeasurement>,
    pub dominant_frequency_hz: Option<f64>,
}

impl AudioAnalysisReport {
    pub fn band_energy_db(&self, label: &str) -> Option<f64> {
        self.spectrum_bands
            .iter()
            .find(|band| band.label.eq_ignore_ascii_case(label))
            .map(|band| band.energy_db)
    }
}

/// Outbound port abstracting real audio DSP rendering and waveform/spectrum measurement.
pub trait AudioProcessorPort: Send + Sync {
    fn process_audio(&self, request: &AudioProcessRequest) -> Result<(), AudioDspError>;

    fn analyze_audio(
        &self,
        input_path: &str,
        window: Option<AudioAnalysisWindow>,
    ) -> Result<AudioAnalysisReport, AudioDspError>;
}
