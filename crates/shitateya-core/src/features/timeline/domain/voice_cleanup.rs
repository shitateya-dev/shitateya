use std::f64::consts::{FRAC_1_SQRT_2, PI};

use serde::{Deserialize, Serialize};

use super::TimelineError;

pub const MIN_VOICE_ISOLATION_PCT: f64 = 0.0;
pub const MAX_VOICE_ISOLATION_PCT: f64 = 100.0;
pub const MIN_RUMBLE_CUT_HZ: u32 = 20;
pub const MAX_RUMBLE_CUT_HZ: u32 = 220;
pub const MIN_DEESSER_FREQ_HZ: u32 = 4_000;
pub const MAX_DEESSER_FREQ_HZ: u32 = 10_000;
pub const DEFAULT_DEESSER_FREQ_HZ: u32 = 6_800;
pub const MIN_DEESSER_REDUCTION_DB: f64 = 0.0;
pub const MAX_DEESSER_REDUCTION_DB: f64 = 12.0;
pub const MIN_CLARITY_BOOST_DB: f64 = 0.0;
pub const MAX_CLARITY_BOOST_DB: f64 = 6.0;

pub const VOICE_CLEANUP_PRESET_IDS: &[&str] = &[
    "custom",
    "interview_indoor",
    "outdoor_wind",
    "narration_deess",
    "room_hum_50hz",
    "podcast_clarity",
];

/// Power-line AC hum notch mode matching Japan's 50 Hz (East) / 60 Hz (West) mains grids.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum HumRemovalMode {
    #[default]
    #[serde(rename = "off")]
    Off,
    #[serde(rename = "50hz_east_jp")]
    EastJp50Hz,
    #[serde(rename = "60hz_west_jp")]
    WestJp60Hz,
}

impl HumRemovalMode {
    pub fn fundamental_hz(self) -> Option<f64> {
        match self {
            Self::Off => None,
            Self::EastJp50Hz => Some(50.0),
            Self::WestJp60Hz => Some(60.0),
        }
    }

    pub fn parse_key(key: &str) -> Result<Self, TimelineError> {
        match key {
            "off" => Ok(Self::Off),
            "50hz_east_jp" => Ok(Self::EastJp50Hz),
            "60hz_west_jp" => Ok(Self::WestJp60Hz),
            other => Err(TimelineError::InvalidSpec(format!(
                "Invalid voice_cleanup.hum_removal_mode '{other}' (expected one of: off, 50hz_east_jp, 60hz_west_jp)"
            ))),
        }
    }
}

fn default_preset_id() -> String {
    "custom".to_string()
}

fn default_de_esser_freq_hz() -> u32 {
    DEFAULT_DEESSER_FREQ_HZ
}

/// Complete non-destructive per-track (or `"master"` bus) Fairlight Voice Cleanup specification.
///
/// Persisted in `.sht` under `TimelineSequence::track_voice_cleanup` and executed identically
/// by the unified Rust audio engine (preview playback, WAV export, and MP4 export) and mapped
/// cleanly to FFmpeg audio filters for declarative render-plan inspection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VoiceCleanupSpec {
    pub enabled: bool,
    #[serde(default = "default_preset_id")]
    pub preset_id: String,
    pub voice_isolation_pct: f64,
    pub rumble_cut_hz: u32,
    pub de_esser_reduction_db: f64,
    #[serde(default = "default_de_esser_freq_hz")]
    pub de_esser_freq_hz: u32,
    pub hum_removal_mode: HumRemovalMode,
    pub clarity_boost_db: f64,
    pub bypassed: bool,
}

impl Default for VoiceCleanupSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            preset_id: default_preset_id(),
            voice_isolation_pct: 0.0,
            rumble_cut_hz: 0,
            de_esser_reduction_db: 0.0,
            de_esser_freq_hz: DEFAULT_DEESSER_FREQ_HZ,
            hum_removal_mode: HumRemovalMode::Off,
            clarity_boost_db: 0.0,
            bypassed: false,
        }
    }
}

impl VoiceCleanupSpec {
    /// Constructs one of the 5 curated Japanese Fairlight Voice Cleanup presets.
    pub fn from_preset(preset_id: &str) -> Option<Self> {
        match preset_id {
            "interview_indoor" => Some(Self {
                enabled: true,
                preset_id: "interview_indoor".to_string(),
                voice_isolation_pct: 60.0,
                rumble_cut_hz: 80,
                de_esser_reduction_db: 3.5,
                de_esser_freq_hz: 6_800,
                hum_removal_mode: HumRemovalMode::Off,
                clarity_boost_db: 2.0,
                bypassed: false,
            }),
            "outdoor_wind" => Some(Self {
                enabled: true,
                preset_id: "outdoor_wind".to_string(),
                voice_isolation_pct: 65.0,
                rumble_cut_hz: 120,
                de_esser_reduction_db: 2.5,
                de_esser_freq_hz: 7_000,
                hum_removal_mode: HumRemovalMode::Off,
                clarity_boost_db: 2.5,
                bypassed: false,
            }),
            "narration_deess" => Some(Self {
                enabled: true,
                preset_id: "narration_deess".to_string(),
                voice_isolation_pct: 30.0,
                rumble_cut_hz: 80,
                de_esser_reduction_db: 8.5,
                de_esser_freq_hz: 6_800,
                hum_removal_mode: HumRemovalMode::Off,
                clarity_boost_db: 1.5,
                bypassed: false,
            }),
            "room_hum_50hz" => Some(Self {
                enabled: true,
                preset_id: "room_hum_50hz".to_string(),
                voice_isolation_pct: 35.0,
                rumble_cut_hz: 60,
                de_esser_reduction_db: 2.0,
                de_esser_freq_hz: 6_800,
                hum_removal_mode: HumRemovalMode::EastJp50Hz,
                clarity_boost_db: 1.5,
                bypassed: false,
            }),
            "podcast_clarity" => Some(Self {
                enabled: true,
                preset_id: "podcast_clarity".to_string(),
                voice_isolation_pct: 45.0,
                rumble_cut_hz: 100,
                de_esser_reduction_db: 5.0,
                de_esser_freq_hz: 7_200,
                hum_removal_mode: HumRemovalMode::Off,
                clarity_boost_db: 4.0,
                bypassed: false,
            }),
            _ => None,
        }
    }

    pub fn is_default(&self) -> bool {
        let def = Self::default();
        self.enabled == def.enabled
            && self.bypassed == def.bypassed
            && self.preset_id == def.preset_id
            && (self.voice_isolation_pct - def.voice_isolation_pct).abs() <= 1e-6
            && self.rumble_cut_hz == def.rumble_cut_hz
            && (self.de_esser_reduction_db - def.de_esser_reduction_db).abs() <= 1e-6
            && self.de_esser_freq_hz == def.de_esser_freq_hz
            && self.hum_removal_mode == def.hum_removal_mode
            && (self.clarity_boost_db - def.clarity_boost_db).abs() <= 1e-6
    }

    /// Returns `true` when at least one Voice Cleanup filter stage is non-neutral.
    pub fn has_active_processing(&self) -> bool {
        self.rumble_cut_hz > 0
            || self.hum_removal_mode != HumRemovalMode::Off
            || finite_or(self.voice_isolation_pct, 0.0) > 0.1
            || finite_or(self.de_esser_reduction_db, 0.0) > 0.05
            || finite_or(self.clarity_boost_db, 0.0) > 0.05
    }

    /// Returns `true` when Voice Cleanup is enabled, not bypassed, and has at least one active stage.
    pub fn is_effective(&self) -> bool {
        self.enabled && !self.bypassed && self.has_active_processing()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.preset_id.trim().is_empty()
            || self.preset_id.chars().count() > 64
            || has_forbidden_control_chars(&self.preset_id)
        {
            return Err(TimelineError::InvalidSpec(
                "voice_cleanup.preset_id must be non-empty, at most 64 characters, and free of control characters".to_string(),
            ));
        }
        if !self.voice_isolation_pct.is_finite()
            || !(MIN_VOICE_ISOLATION_PCT..=MAX_VOICE_ISOLATION_PCT)
                .contains(&self.voice_isolation_pct)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "voice_cleanup.voice_isolation_pct must be finite and within [{MIN_VOICE_ISOLATION_PCT}, {MAX_VOICE_ISOLATION_PCT}]"
            )));
        }
        if self.rumble_cut_hz != 0
            && !(MIN_RUMBLE_CUT_HZ..=MAX_RUMBLE_CUT_HZ).contains(&self.rumble_cut_hz)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "voice_cleanup.rumble_cut_hz must be 0 or within [{MIN_RUMBLE_CUT_HZ}, {MAX_RUMBLE_CUT_HZ}] Hz"
            )));
        }
        if !self.de_esser_reduction_db.is_finite()
            || !(MIN_DEESSER_REDUCTION_DB..=MAX_DEESSER_REDUCTION_DB)
                .contains(&self.de_esser_reduction_db)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "voice_cleanup.de_esser_reduction_db must be finite and within [{MIN_DEESSER_REDUCTION_DB}, {MAX_DEESSER_REDUCTION_DB}] dB"
            )));
        }
        if !(MIN_DEESSER_FREQ_HZ..=MAX_DEESSER_FREQ_HZ).contains(&self.de_esser_freq_hz) {
            return Err(TimelineError::InvalidSpec(format!(
                "voice_cleanup.de_esser_freq_hz must be within [{MIN_DEESSER_FREQ_HZ}, {MAX_DEESSER_FREQ_HZ}] Hz"
            )));
        }
        if !self.clarity_boost_db.is_finite()
            || !(MIN_CLARITY_BOOST_DB..=MAX_CLARITY_BOOST_DB).contains(&self.clarity_boost_db)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "voice_cleanup.clarity_boost_db must be finite and within [{MIN_CLARITY_BOOST_DB}, {MAX_CLARITY_BOOST_DB}] dB"
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceCleanupBiquadKind {
    HighPass,
    Notch,
    LowShelf,
    Peaking,
    HighShelf,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VoiceCleanupFilterStage {
    pub kind: VoiceCleanupBiquadKind,
    pub frequency_hz: f64,
    pub q: f64,
    pub gain_db: f64,
}

/// Builds the exact ordered RBJ biquad filter stages matching the frontend
/// `buildVoiceCleanupFilterStageSpecs` (Web Audio `BiquadFilterNode` bank) so
/// browser preview and Rust export produce identical frequency response.
pub fn build_voice_cleanup_filter_stages(
    spec: &VoiceCleanupSpec,
    sample_rate_hz: u32,
) -> Vec<VoiceCleanupFilterStage> {
    if !spec.is_effective() {
        return Vec::new();
    }

    let sr = f64::from(sample_rate_hz.max(8_000));
    let max_safe_freq = sr * 0.48;
    let mut stages = Vec::with_capacity(9);

    // 1. Wind / Rumble 2nd-order Butterworth High-Pass Filter (Q = 1/sqrt(2))
    let rumble_hz = f64::from(clamp_rumble_cut_hz(spec.rumble_cut_hz));
    if spec.rumble_cut_hz > 0 && rumble_hz < max_safe_freq {
        stages.push(VoiceCleanupFilterStage {
            kind: VoiceCleanupBiquadKind::HighPass,
            frequency_hz: normalize_zero_f64(rumble_hz),
            q: FRAC_1_SQRT_2,
            gain_db: 0.0,
        });
    }

    // 2. AC Power Hum Harmonic Notch Bank (fundamental + 2nd + 3rd harmonics)
    if let Some(f0) = spec.hum_removal_mode.fundamental_hz() {
        for (harmonic, q) in [(1.0, 10.0), (2.0, 14.0), (3.0, 18.0)] {
            let freq = f0 * harmonic;
            if freq < max_safe_freq {
                stages.push(VoiceCleanupFilterStage {
                    kind: VoiceCleanupBiquadKind::Notch,
                    frequency_hz: normalize_zero_f64(freq),
                    q,
                    gain_db: 0.0,
                });
            }
        }
    }

    // 3. Voice Isolation (preserves 250Hz–3.8kHz vocal formants while suppressing rumble & HF hiss)
    let iso = (finite_or(spec.voice_isolation_pct, 0.0) / 100.0).clamp(0.0, 1.0);
    if iso > 0.001 {
        stages.push(VoiceCleanupFilterStage {
            kind: VoiceCleanupBiquadKind::LowShelf,
            frequency_hz: normalize_zero_f64(210.0_f64.min(max_safe_freq)),
            q: FRAC_1_SQRT_2,
            gain_db: normalize_zero_f64((-8.0 * iso * 100.0).round() / 100.0),
        });
        stages.push(VoiceCleanupFilterStage {
            kind: VoiceCleanupBiquadKind::Peaking,
            frequency_hz: normalize_zero_f64(1_850.0_f64.min(max_safe_freq)),
            q: 1.0,
            gain_db: normalize_zero_f64((2.2 * iso * 100.0).round() / 100.0),
        });
        stages.push(VoiceCleanupFilterStage {
            kind: VoiceCleanupBiquadKind::HighShelf,
            frequency_hz: normalize_zero_f64(5_200.0_f64.min(max_safe_freq)),
            q: FRAC_1_SQRT_2,
            gain_db: normalize_zero_f64((-9.0 * iso * 100.0).round() / 100.0),
        });
    }

    // 4. De-Esser narrow high-Q bell dip targeting sibilance (4.0kHz–10.0kHz)
    let de_esser_reduction_db = finite_or(spec.de_esser_reduction_db, 0.0);
    if de_esser_reduction_db > 0.05 {
        stages.push(VoiceCleanupFilterStage {
            kind: VoiceCleanupBiquadKind::Peaking,
            frequency_hz: normalize_zero_f64(
                f64::from(clamp_de_esser_freq_hz(spec.de_esser_freq_hz)).min(max_safe_freq),
            ),
            q: 3.6,
            gain_db: normalize_zero_f64(
                -de_esser_reduction_db.clamp(0.0, MAX_DEESSER_REDUCTION_DB),
            ),
        });
    }

    // 5. Gentle Vocal Clarity presence boost around 2.8kHz
    let clarity_boost_db = finite_or(spec.clarity_boost_db, 0.0);
    if clarity_boost_db > 0.05 {
        stages.push(VoiceCleanupFilterStage {
            kind: VoiceCleanupBiquadKind::Peaking,
            frequency_hz: normalize_zero_f64(2_800.0_f64.min(max_safe_freq)),
            q: 1.35,
            gain_db: normalize_zero_f64(clarity_boost_db.clamp(0.0, MAX_CLARITY_BOOST_DB)),
        });
    }

    stages
}

/// Builds the deterministic FFmpeg audio filter list corresponding to an active `VoiceCleanupSpec`.
/// Returns an empty vector when disabled, bypassed, or all controls are neutral.
pub fn build_voice_cleanup_ffmpeg_filters(spec: &VoiceCleanupSpec) -> Vec<String> {
    if !spec.is_effective() {
        return Vec::new();
    }

    let mut filters = Vec::new();

    if spec.rumble_cut_hz > 0 {
        let clamped_rumble = clamp_rumble_cut_hz(spec.rumble_cut_hz);
        filters.push(format!("highpass=f={clamped_rumble}:poles=2"));
    }

    if let Some(f0) = spec.hum_removal_mode.fundamental_hz() {
        for (harmonic, q) in [(1.0, 10.0), (2.0, 14.0), (3.0, 18.0)] {
            let freq = (f0 * harmonic).round() as u32;
            filters.push(format!("bandreject=f={freq}:width_type=q:width={q:.1}"));
        }
    }

    let iso = (finite_or(spec.voice_isolation_pct, 0.0) / 100.0).clamp(0.0, 1.0);
    if iso > 0.001 {
        let low_cut_db = -8.0 * iso;
        let formant_db = 2.2 * iso;
        let hf_hiss_db = -9.0 * iso;
        filters.push(format!("lowshelf=f=210:t=q:w=0.7071:g={low_cut_db:.2}"));
        filters.push(format!("equalizer=f=1850:t=q:w=1.0:g={formant_db:.2}"));
        filters.push(format!("highshelf=f=5200:t=q:w=0.7071:g={hf_hiss_db:.2}"));
    }

    let de_esser_reduction_db = finite_or(spec.de_esser_reduction_db, 0.0);
    if de_esser_reduction_db > 0.05 {
        let gain_db =
            normalize_zero_f64(-de_esser_reduction_db.clamp(0.0, MAX_DEESSER_REDUCTION_DB));
        let freq_hz = clamp_de_esser_freq_hz(spec.de_esser_freq_hz);
        filters.push(format!("equalizer=f={freq_hz}:t=q:w=3.6:g={gain_db:.2}"));
    }

    let clarity_boost_db = finite_or(spec.clarity_boost_db, 0.0);
    if clarity_boost_db > 0.05 {
        let gain_db = clarity_boost_db.clamp(0.0, MAX_CLARITY_BOOST_DB);
        filters.push(format!("equalizer=f=2800:t=q:w=1.35:g={gain_db:.2}"));
    }

    filters
}

#[derive(Debug, Clone)]
struct StereoVoiceBiquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1_l: f64,
    z2_l: f64,
    z1_r: f64,
    z2_r: f64,
}

impl StereoVoiceBiquad {
    fn from_stage(stage: &VoiceCleanupFilterStage, sample_rate_hz: f64) -> Option<Self> {
        let sr = sample_rate_hz.max(8_000.0);
        let nyquist = sr * 0.5;
        if !stage.frequency_hz.is_finite()
            || stage.frequency_hz <= 0.0
            || stage.frequency_hz >= nyquist
            || !stage.q.is_finite()
            || stage.q <= 0.0
            || !stage.gain_db.is_finite()
        {
            return None;
        }

        let w0 = 2.0 * PI * stage.frequency_hz / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * stage.q);
        let a = 10_f64.powf(stage.gain_db / 40.0);
        if !a.is_finite() || a <= 0.0 {
            return None;
        }

        let (b0, b1, b2, a0, a1, a2) = match stage.kind {
            VoiceCleanupBiquadKind::HighPass => (
                (1.0 + cos_w0) * 0.5,
                -(1.0 + cos_w0),
                (1.0 + cos_w0) * 0.5,
                1.0 + alpha,
                -2.0 * cos_w0,
                1.0 - alpha,
            ),
            VoiceCleanupBiquadKind::Notch => (
                1.0,
                -2.0 * cos_w0,
                1.0,
                1.0 + alpha,
                -2.0 * cos_w0,
                1.0 - alpha,
            ),
            VoiceCleanupBiquadKind::Peaking => (
                1.0 + alpha * a,
                -2.0 * cos_w0,
                1.0 - alpha * a,
                1.0 + alpha / a,
                -2.0 * cos_w0,
                1.0 - alpha / a,
            ),
            VoiceCleanupBiquadKind::LowShelf => {
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
                    (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
            VoiceCleanupBiquadKind::HighShelf => {
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
                    (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
        };

        if !a0.is_finite() || a0.abs() < 1e-12 {
            return None;
        }
        let inv_a0 = 1.0 / a0;
        let (nb0, nb1, nb2, na1, na2) = (
            b0 * inv_a0,
            b1 * inv_a0,
            b2 * inv_a0,
            a1 * inv_a0,
            a2 * inv_a0,
        );
        if ![nb0, nb1, nb2, na1, na2].into_iter().all(f64::is_finite) {
            return None;
        }
        Some(Self {
            b0: nb0,
            b1: nb1,
            b2: nb2,
            a1: na1,
            a2: na2,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        })
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        const MAX_INPUT_MAG: f64 = 1.0e6;
        const MAX_STATE_MAG: f64 = f32::MAX as f64;
        let l_spike = l.is_finite() && l.abs() > MAX_INPUT_MAG;
        let r_spike = r.is_finite() && r.abs() > MAX_INPUT_MAG;
        let l = sanitize_sample(l);
        let r = sanitize_sample(r);

        let out_l = if l_spike {
            self.z1_l = 0.0;
            self.z2_l = 0.0;
            0.0
        } else {
            let raw_out_l = self.b0 * l + self.z1_l;
            let next_z1_l = self.b1 * l - self.a1 * raw_out_l + self.z2_l;
            let next_z2_l = self.b2 * l - self.a2 * raw_out_l;
            if raw_out_l.is_finite()
                && next_z1_l.is_finite()
                && next_z2_l.is_finite()
                && raw_out_l.abs() <= MAX_STATE_MAG
                && next_z1_l.abs() <= MAX_STATE_MAG
                && next_z2_l.abs() <= MAX_STATE_MAG
            {
                self.z1_l = flush_denormal(next_z1_l);
                self.z2_l = flush_denormal(next_z2_l);
                normalize_zero_f64(raw_out_l)
            } else {
                self.z1_l = 0.0;
                self.z2_l = 0.0;
                0.0
            }
        };

        let out_r = if r_spike {
            self.z1_r = 0.0;
            self.z2_r = 0.0;
            0.0
        } else {
            let raw_out_r = self.b0 * r + self.z1_r;
            let next_z1_r = self.b1 * r - self.a1 * raw_out_r + self.z2_r;
            let next_z2_r = self.b2 * r - self.a2 * raw_out_r;
            if raw_out_r.is_finite()
                && next_z1_r.is_finite()
                && next_z2_r.is_finite()
                && raw_out_r.abs() <= MAX_STATE_MAG
                && next_z1_r.abs() <= MAX_STATE_MAG
                && next_z2_r.abs() <= MAX_STATE_MAG
            {
                self.z1_r = flush_denormal(next_z1_r);
                self.z2_r = flush_denormal(next_z2_r);
                normalize_zero_f64(raw_out_r)
            } else {
                self.z1_r = 0.0;
                self.z2_r = 0.0;
                0.0
            }
        };

        (out_l, out_r)
    }
}

#[inline]
fn normalize_zero_f64(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn normalize_zero_f32(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn has_forbidden_control_chars(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

#[inline]
fn clamp_rumble_cut_hz(hz: u32) -> u32 {
    if hz == 0 {
        0
    } else {
        hz.clamp(MIN_RUMBLE_CUT_HZ, MAX_RUMBLE_CUT_HZ)
    }
}

#[inline]
fn clamp_de_esser_freq_hz(hz: u32) -> u32 {
    hz.clamp(MIN_DEESSER_FREQ_HZ, MAX_DEESSER_FREQ_HZ)
}

#[inline]
fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        normalize_zero_f64(value)
    } else {
        normalize_zero_f64(fallback)
    }
}

#[inline]
fn sanitize_sample(v: f64) -> f64 {
    finite_or(v, 0.0)
}

#[inline]
fn sanitize_f32_sample(v: f64) -> f32 {
    let f = v as f32;
    if f.is_finite() {
        normalize_zero_f32(f)
    } else {
        0.0
    }
}

#[inline]
fn flush_denormal(v: f64) -> f64 {
    if !v.is_finite() || v.abs() < 1e-24 {
        0.0
    } else {
        normalize_zero_f64(v)
    }
}

/// Deterministic stereo Direct Form II Transposed cascaded RBJ biquad processor for
/// Fairlight Voice Cleanup. Shared across preview PCM streaming, WAV export, and MP4 export.
#[derive(Debug, Clone)]
pub struct VoiceCleanupProcessor {
    biquads: Vec<StereoVoiceBiquad>,
}

impl VoiceCleanupProcessor {
    pub fn new(spec: &VoiceCleanupSpec, sample_rate_hz: u32) -> Self {
        let stages = build_voice_cleanup_filter_stages(spec, sample_rate_hz);
        let sr = f64::from(sample_rate_hz.max(8_000));
        let biquads = stages
            .iter()
            .filter_map(|stage| StereoVoiceBiquad::from_stage(stage, sr))
            .collect();
        Self { biquads }
    }

    pub fn is_active(&self) -> bool {
        !self.biquads.is_empty()
    }

    #[inline]
    pub fn process_stereo_frame(&mut self, l: f64, r: f64) -> (f64, f64) {
        let mut l = sanitize_sample(l);
        let mut r = sanitize_sample(r);
        for biquad in &mut self.biquads {
            (l, r) = biquad.process_stereo(l, r);
        }
        (l, r)
    }

    /// Processes an interleaved stereo `f32` PCM buffer in place (`[L0, R0, L1, R1, ...]`).
    pub fn process_interleaved_stereo_in_place(&mut self, interleaved_stereo: &mut [f32]) {
        if self.biquads.is_empty() {
            return;
        }
        let (pairs, remainder) = interleaved_stereo.as_chunks_mut::<2>();
        for pair in pairs {
            let (out_l, out_r) = self.process_stereo_frame(f64::from(pair[0]), f64::from(pair[1]));
            pair[0] = sanitize_f32_sample(out_l);
            pair[1] = sanitize_f32_sample(out_r);
        }
        for tail in remainder {
            *tail = sanitize_f32_sample(f64::from(*tail));
        }
    }
}

/// Encodes interleaved 48 kHz (or arbitrary `sample_rate`) stereo `f32` PCM into a standard
/// 16-bit signed PCM RIFF/WAVE byte buffer suitable for writing `.wav` exports.
pub fn encode_stereo_f32_pcm_to_wav_i16_bytes(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let channels: u16 = 2;
    let bits_per_sample: u16 = 16;
    let frame_count = samples.len() / usize::from(channels);
    let sample_count = frame_count * usize::from(channels);
    let data_bytes = u32::try_from(sample_count.saturating_mul(2)).unwrap_or(u32::MAX);
    let block_align = channels * (bits_per_sample / 8);
    let safe_sample_rate = if sample_rate == 0 {
        48_000
    } else {
        sample_rate.min(u32::MAX / u32::from(block_align))
    };
    let byte_rate = safe_sample_rate * u32::from(block_align);
    let riff_size = 36_u32.saturating_add(data_bytes);

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&safe_sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());

    for &sample in &samples[..sample_count] {
        let clamped = if sample.is_finite() {
            sample.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let quantized = (clamped * 32767.0).round().clamp(-32768.0, 32767.0) as i16;
        out.extend_from_slice(&quantized.to_le_bytes());
    }
    out
}
