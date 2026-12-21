use serde::{Deserialize, Serialize};

use super::pro_edits::validate_hex_color;
use super::TimelineError;

fn default_true() -> bool {
    true
}

fn default_min_beat_interval_ms() -> u32 {
    250
}

fn default_onset_sensitivity() -> f64 {
    1.5
}

fn default_beat_color_hex() -> String {
    "#38bdf8".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineMarkerKind {
    #[default]
    Manual,
    Beat,
    Section,
}

/// Named timeline marker for manual cues, auto-detected BGM beats, or sections.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimelineMarker {
    pub id: String,
    pub time_ms: u32,
    pub label: String,
    pub color_hex: String,
    #[serde(default)]
    pub kind: TimelineMarkerKind,
}

impl TimelineMarker {
    pub fn new(
        id: impl Into<String>,
        time_ms: u32,
        label: impl Into<String>,
        color_hex: impl Into<String>,
        kind: TimelineMarkerKind,
    ) -> Self {
        Self {
            id: id.into(),
            time_ms,
            label: label.into(),
            color_hex: color_hex.into(),
            kind,
        }
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "TimelineMarker id must not be empty".to_string(),
            ));
        }
        validate_hex_color("TimelineMarker color_hex", &self.color_hex)?;
        Ok(())
    }
}

/// Parameters controlling PCM onset beat detection and marker placement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BeatDetectionOptions {
    /// Offset (ms) added to each detected beat when placing markers on the timeline.
    #[serde(default)]
    pub timeline_offset_ms: u32,
    /// Optional seek offset (ms) into the source audio file.
    #[serde(default)]
    pub source_in_ms: u32,
    /// Optional maximum duration (ms) to analyze from the source audio file.
    #[serde(default)]
    pub max_duration_ms: Option<u32>,
    /// Minimum refractory interval between consecutive beats (ms; default 250ms = 240 BPM max).
    #[serde(default = "default_min_beat_interval_ms")]
    pub min_beat_interval_ms: u32,
    /// Local moving-average multiplier threshold for onset detection (default 1.5).
    #[serde(default = "default_onset_sensitivity")]
    pub sensitivity: f64,
    /// Marker color hex used when materializing beat markers (default `#38bdf8`).
    #[serde(default = "default_beat_color_hex")]
    pub marker_color_hex: String,
    /// When `true`, clears existing `Beat` markers before adding newly detected beats.
    #[serde(default = "default_true")]
    pub replace_existing_beats: bool,
}

impl Default for BeatDetectionOptions {
    fn default() -> Self {
        Self {
            timeline_offset_ms: 0,
            source_in_ms: 0,
            max_duration_ms: None,
            min_beat_interval_ms: default_min_beat_interval_ms(),
            sensitivity: default_onset_sensitivity(),
            marker_color_hex: default_beat_color_hex(),
            replace_existing_beats: true,
        }
    }
}

impl BeatDetectionOptions {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.min_beat_interval_ms < 80 || self.min_beat_interval_ms > 2_000 {
            return Err(TimelineError::InvalidSpec(
                "BeatDetectionOptions min_beat_interval_ms must be within [80, 2000]".to_string(),
            ));
        }
        if !self.sensitivity.is_finite() || !(0.5..=10.0).contains(&self.sensitivity) {
            return Err(TimelineError::InvalidSpec(
                "BeatDetectionOptions sensitivity must be finite and within [0.5, 10.0]"
                    .to_string(),
            ));
        }
        if let Some(max_dur) = self.max_duration_ms {
            if max_dur == 0 {
                return Err(TimelineError::InvalidSpec(
                    "BeatDetectionOptions max_duration_ms must be positive when set".to_string(),
                ));
            }
        }
        validate_hex_color(
            "BeatDetectionOptions marker_color_hex",
            &self.marker_color_hex,
        )?;
        Ok(())
    }
}

/// Output of BGM beat onset analysis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DetectedBeats {
    pub source_path: String,
    pub estimated_bpm: f64,
    pub beat_times_ms: Vec<u32>,
    pub analyzed_duration_ms: u32,
}

/// Pure DSP onset detector and BPM estimator operating on mono floating-point PCM samples.
///
/// Computes short-time RMS energy over ~23ms windows (10ms hop), extracts half-wave
/// rectified energy flux (onset strength), picks peaks exceeding an adaptive local
/// moving-average threshold with refractory gating, and estimates BPM from the
/// median inter-onset interval (IOI).
pub fn estimate_beats_from_mono_pcm(
    source_path: &str,
    samples: &[f32],
    sample_rate: u32,
    options: &BeatDetectionOptions,
) -> Result<DetectedBeats, TimelineError> {
    options.validate()?;
    if sample_rate == 0 {
        return Err(TimelineError::InvalidSpec(
            "Audio sample_rate must be positive".to_string(),
        ));
    }

    let analyzed_duration_ms =
        ((samples.len() as f64 / f64::from(sample_rate)) * 1_000.0).round() as u32;
    if samples.is_empty() {
        return Ok(DetectedBeats {
            source_path: source_path.to_string(),
            estimated_bpm: 0.0,
            beat_times_ms: Vec::new(),
            analyzed_duration_ms: 0,
        });
    }

    let hop_samples = ((f64::from(sample_rate) * 0.010).round() as usize).max(1); // ~10ms hop
    let frame_samples = ((f64::from(sample_rate) * 0.023).round() as usize).max(hop_samples);
    let num_frames = if samples.len() <= frame_samples {
        1
    } else {
        (samples.len() - frame_samples) / hop_samples + 1
    };

    let mut energies = Vec::with_capacity(num_frames);
    for frame_idx in 0..num_frames {
        let start = frame_idx * hop_samples;
        let end = (start + frame_samples).min(samples.len());
        let slice = &samples[start..end];
        let sum_sq: f64 = slice
            .iter()
            .map(|&s| {
                let v = f64::from(s);
                v * v
            })
            .sum();
        let rms = (sum_sq / (slice.len().max(1) as f64)).sqrt();
        energies.push(rms);
    }

    // Half-wave rectified energy flux (positive energy rise = percussive onset)
    let mut flux = Vec::with_capacity(num_frames);
    for idx in 0..num_frames {
        let onset = if idx == 0 {
            energies[0]
        } else {
            (energies[idx] - energies[idx - 1]).max(0.0)
        };
        flux.push(onset);
    }

    let global_max = flux.iter().copied().fold(0.0_f64, f64::max);
    if global_max < 1e-4 {
        return Ok(DetectedBeats {
            source_path: source_path.to_string(),
            estimated_bpm: 0.0,
            beat_times_ms: Vec::new(),
            analyzed_duration_ms,
        });
    }

    let local_radius: usize = 20; // +/- 200ms adaptive window
    let hop_ms = (hop_samples as f64 / f64::from(sample_rate)) * 1_000.0;
    let min_gap_frames =
        ((f64::from(options.min_beat_interval_ms) / hop_ms).round() as usize).max(1);
    let noise_floor = global_max * 0.18;

    let mut beat_times_ms = Vec::new();
    let mut last_peak_frame: Option<usize> = None;

    for idx in 0..num_frames {
        let cur = flux[idx];
        if cur < noise_floor {
            continue;
        }
        let is_local_peak = if num_frames == 1 {
            true
        } else if idx == 0 {
            cur >= flux[1]
        } else if idx + 1 == num_frames {
            cur > flux[idx - 1]
        } else {
            cur >= flux[idx - 1]
                && cur >= flux[idx + 1]
                && (cur > flux[idx - 1] || cur > flux[idx + 1])
        };
        if !is_local_peak {
            continue;
        }

        let win_start = idx.saturating_sub(local_radius);
        let win_end = (idx + local_radius + 1).min(num_frames);
        let local_mean: f64 =
            flux[win_start..win_end].iter().sum::<f64>() / ((win_end - win_start).max(1) as f64);
        let adaptive_threshold = (local_mean * options.sensitivity).max(noise_floor);

        if cur < adaptive_threshold {
            continue;
        }
        if let Some(prev) = last_peak_frame {
            if idx.saturating_sub(prev) < min_gap_frames {
                continue;
            }
        }

        last_peak_frame = Some(idx);
        let time_ms =
            ((idx * hop_samples) as f64 / f64::from(sample_rate) * 1_000.0).round() as u32;
        beat_times_ms.push(time_ms);
    }

    let estimated_bpm = estimate_bpm_from_onsets(&beat_times_ms);

    Ok(DetectedBeats {
        source_path: source_path.to_string(),
        estimated_bpm,
        beat_times_ms,
        analyzed_duration_ms,
    })
}

fn estimate_bpm_from_onsets(beat_times_ms: &[u32]) -> f64 {
    if beat_times_ms.len() < 2 {
        return 0.0;
    }
    let mut intervals_ms: Vec<u32> = beat_times_ms
        .windows(2)
        .filter_map(|w| {
            let diff = w[1].saturating_sub(w[0]);
            if (200..=2_500).contains(&diff) {
                Some(diff)
            } else {
                None
            }
        })
        .collect();

    if intervals_ms.is_empty() {
        return 0.0;
    }
    intervals_ms.sort_unstable();
    let mid = intervals_ms.len() / 2;
    let median_ms = if intervals_ms.len().is_multiple_of(2) {
        (f64::from(intervals_ms[mid - 1]) + f64::from(intervals_ms[mid])) / 2.0
    } else {
        f64::from(intervals_ms[mid])
    };
    if median_ms <= 0.0 {
        return 0.0;
    }
    let bpm = 60_000.0 / median_ms;
    (bpm * 100.0).round() / 100.0
}
