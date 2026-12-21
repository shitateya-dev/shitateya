use serde::{Deserialize, Serialize};

use super::{
    AudioDspChain, CompressorConfig, DelayConfig, DynamicsConfig, EqBand, LimiterConfig,
    NoiseGateConfig, NoiseReductionConfig, ParametricEq6Band, ReverbConfig, SpatialConfig,
};

/// Built-in studio audio DSP preset identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioDspPresetId {
    VoiceClarity,
    Podcast,
    CinemaWarmth,
    ClubBass,
    ConcertHall,
    LoFiRadio,
}

impl AudioDspPresetId {
    pub const ALL: [Self; 6] = [
        Self::VoiceClarity,
        Self::Podcast,
        Self::CinemaWarmth,
        Self::ClubBass,
        Self::ConcertHall,
        Self::LoFiRadio,
    ];

    pub fn slug(self) -> &'static str {
        match self {
            Self::VoiceClarity => "voice-clarity",
            Self::Podcast => "podcast",
            Self::CinemaWarmth => "cinema-warmth",
            Self::ClubBass => "club-bass",
            Self::ConcertHall => "concert-hall",
            Self::LoFiRadio => "lo-fi-radio",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::VoiceClarity => "Voice Clarity",
            Self::Podcast => "Podcast",
            Self::CinemaWarmth => "Cinema Warmth",
            Self::ClubBass => "Club Bass",
            Self::ConcertHall => "Concert Hall",
            Self::LoFiRadio => "Lo-Fi Radio",
        }
    }
}

/// Complete preset definition carrying metadata and a ready-to-apply non-destructive chain.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioDspPreset {
    pub id: AudioDspPresetId,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub chain: AudioDspChain,
}

pub fn builtin_audio_dsp_presets() -> Vec<AudioDspPreset> {
    AudioDspPresetId::ALL
        .into_iter()
        .map(find_builtin_audio_dsp_preset)
        .collect()
}

pub fn find_audio_dsp_preset_by_slug(slug: &str) -> Option<AudioDspPreset> {
    let normalized = slug.trim().to_ascii_lowercase().replace('_', "-");
    AudioDspPresetId::ALL
        .into_iter()
        .find(|id| id.slug() == normalized)
        .map(find_builtin_audio_dsp_preset)
}

pub fn find_builtin_audio_dsp_preset(id: AudioDspPresetId) -> AudioDspPreset {
    let (description, chain) = match id {
        AudioDspPresetId::VoiceClarity => (
            "Removes low rumble and vocal boxiness while lifting speech presence and air.",
            voice_clarity_chain(),
        ),
        AudioDspPresetId::Podcast => (
            "Broadcast-ready voice strip with FFT noise reduction, gate, warm low-end, and leveling compression.",
            podcast_chain(),
        ),
        AudioDspPresetId::CinemaWarmth => (
            "Lush cinematic tonal balance with rich low warmth, smooth highs, gentle glue compression, and subtle room.",
            cinema_warmth_chain(),
        ),
        AudioDspPresetId::ClubBass => (
            "High-impact low-end boost and crisp top sheen with tight dynamics control for music beds.",
            club_bass_chain(),
        ),
        AudioDspPresetId::ConcertHall => (
            "Expansive acoustic space with lush multi-tap hall reverberation and open upper harmonics.",
            concert_hall_chain(),
        ),
        AudioDspPresetId::LoFiRadio => (
            "Band-limited vintage radio texture with steep low/high cuts, mid focus, punchy compression, and slap echo.",
            lofi_radio_chain(),
        ),
    };

    AudioDspPreset {
        id,
        slug: id.slug().to_string(),
        name: id.display_name().to_string(),
        description: description.to_string(),
        chain,
    }
}

fn voice_clarity_chain() -> AudioDspChain {
    AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(90.0, 0.707, true),
                EqBand::low_shelf(140.0, -1.5, 0.707, true),
                EqBand::peak(320.0, -3.0, 1.4, true),
                EqBand::peak(1_600.0, 1.0, 1.1, true),
                EqBand::peak(3_400.0, 3.5, 1.2, true),
                EqBand::high_shelf(9_500.0, 2.0, 0.707, true),
            ],
        },
        noise_reduction: NoiseReductionConfig {
            enabled: true,
            reduction_db: 8.0,
            noise_floor_db: -48.0,
            track_noise: false,
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig {
                enabled: true,
                threshold_db: -46.0,
                ratio: 3.0,
                attack_ms: 5.0,
                release_ms: 90.0,
                range_db: -18.0,
            },
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -20.0,
                ratio: 3.0,
                attack_ms: 8.0,
                release_ms: 110.0,
                knee_db: 6.0,
                makeup_gain_db: 2.0,
                mix: 1.0,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -1.0,
                attack_ms: 5.0,
                release_ms: 50.0,
            },
        },
        ..AudioDspChain::default()
    }
}

fn podcast_chain() -> AudioDspChain {
    AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(80.0, 0.707, true),
                EqBand::low_shelf(120.0, 2.0, 0.707, true),
                EqBand::peak(350.0, -2.5, 1.5, true),
                EqBand::peak(1_200.0, 0.5, 1.0, true),
                EqBand::peak(3_200.0, 3.0, 1.2, true),
                EqBand::high_shelf(10_000.0, 1.5, 0.707, true),
            ],
        },
        noise_reduction: NoiseReductionConfig {
            enabled: true,
            reduction_db: 12.0,
            noise_floor_db: -45.0,
            track_noise: true,
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig {
                enabled: true,
                threshold_db: -42.0,
                ratio: 4.0,
                attack_ms: 4.0,
                release_ms: 120.0,
                range_db: -24.0,
            },
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -22.0,
                ratio: 4.0,
                attack_ms: 6.0,
                release_ms: 140.0,
                knee_db: 6.0,
                makeup_gain_db: 3.5,
                mix: 1.0,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -1.0,
                attack_ms: 3.0,
                release_ms: 60.0,
            },
        },
        ..AudioDspChain::default()
    }
}

fn cinema_warmth_chain() -> AudioDspChain {
    AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(40.0, 0.707, true),
                EqBand::low_shelf(110.0, 3.0, 0.707, true),
                EqBand::peak(260.0, 1.5, 0.9, true),
                EqBand::peak(1_800.0, -1.0, 1.0, true),
                EqBand::peak(4_500.0, -0.5, 1.1, true),
                EqBand::high_shelf(8_500.0, -2.0, 0.707, true),
            ],
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig::default(),
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -16.0,
                ratio: 2.2,
                attack_ms: 18.0,
                release_ms: 180.0,
                knee_db: 9.0,
                makeup_gain_db: 1.0,
                mix: 0.85,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -1.0,
                attack_ms: 5.0,
                release_ms: 80.0,
            },
        },
        spatial: SpatialConfig {
            reverb: ReverbConfig {
                enabled: true,
                room_size: 0.35,
                decay_sec: 0.9,
                pre_delay_ms: 18.0,
                damping: 0.55,
                wet_mix: 0.18,
            },
            delay: DelayConfig::default(),
        },
        ..AudioDspChain::default()
    }
}

fn club_bass_chain() -> AudioDspChain {
    AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(30.0, 0.707, true),
                EqBand::low_shelf(85.0, 6.0, 0.707, true),
                EqBand::peak(130.0, 3.0, 1.2, true),
                EqBand::peak(750.0, -2.5, 1.0, true),
                EqBand::peak(3_500.0, 1.5, 1.1, true),
                EqBand::high_shelf(10_000.0, 2.5, 0.707, true),
            ],
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig::default(),
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -14.0,
                ratio: 3.5,
                attack_ms: 12.0,
                release_ms: 95.0,
                knee_db: 4.0,
                makeup_gain_db: 2.0,
                mix: 1.0,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -0.5,
                attack_ms: 2.0,
                release_ms: 40.0,
            },
        },
        ..AudioDspChain::default()
    }
}

fn concert_hall_chain() -> AudioDspChain {
    AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(45.0, 0.707, true),
                EqBand::low_shelf(120.0, 1.0, 0.707, true),
                EqBand::peak(380.0, -1.0, 1.0, true),
                EqBand::peak(1_500.0, 0.5, 0.9, true),
                EqBand::peak(5_000.0, 1.5, 1.0, true),
                EqBand::high_shelf(11_000.0, 2.0, 0.707, true),
            ],
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig::default(),
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -18.0,
                ratio: 1.8,
                attack_ms: 25.0,
                release_ms: 240.0,
                knee_db: 10.0,
                makeup_gain_db: 0.5,
                mix: 0.7,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -1.0,
                attack_ms: 5.0,
                release_ms: 70.0,
            },
        },
        spatial: SpatialConfig {
            reverb: ReverbConfig {
                enabled: true,
                room_size: 0.85,
                decay_sec: 2.4,
                pre_delay_ms: 32.0,
                damping: 0.35,
                wet_mix: 0.45,
            },
            delay: DelayConfig::default(),
        },
        ..AudioDspChain::default()
    }
}

fn lofi_radio_chain() -> AudioDspChain {
    AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(320.0, 0.85, true),
                EqBand::low_shelf(250.0, -9.0, 0.707, true),
                EqBand::peak(600.0, 1.5, 1.2, true),
                EqBand::peak(1_500.0, 5.5, 1.4, true),
                EqBand::peak(3_800.0, -4.0, 1.0, true),
                EqBand::high_shelf(4_200.0, -12.0, 0.707, true),
            ],
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig::default(),
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -24.0,
                ratio: 6.0,
                attack_ms: 5.0,
                release_ms: 85.0,
                knee_db: 3.0,
                makeup_gain_db: 4.0,
                mix: 1.0,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -1.5,
                attack_ms: 3.0,
                release_ms: 50.0,
            },
        },
        spatial: SpatialConfig {
            reverb: ReverbConfig::default(),
            delay: DelayConfig {
                enabled: true,
                delay_ms: 95.0,
                feedback: 0.22,
                wet_mix: 0.16,
            },
        },
        ..AudioDspChain::default()
    }
}
