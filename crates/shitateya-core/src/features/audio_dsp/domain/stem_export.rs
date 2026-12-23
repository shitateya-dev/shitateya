use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{
    build_ffmpeg_audio_filter_chain, AudioDspChain, AudioDspError, MAX_SAMPLE_RATE_HZ,
    MIN_SAMPLE_RATE_HZ,
};

pub const DEFAULT_STEM_SAMPLE_RATE_HZ: u32 = 48_000;
pub const RIFF_MAX_FILE_BYTES: u64 = 0xFFFF_FFFF;
pub const RIFF_HEADER_AFTER_RIFF_SIZE: u64 = 36;
pub const RIFF_MAX_DATA_BYTES: u64 = RIFF_MAX_FILE_BYTES - RIFF_HEADER_AFTER_RIFF_SIZE;
pub const DEFAULT_MAX_STEM_BUFFER_BYTES: u64 = 256 * 1024 * 1024;
pub const DEFAULT_FADER_CUTOFF_DB: f64 = -60.0;
pub const DEFAULT_SILENCE_PEAK_THRESHOLD: f64 = 1e-6;
pub const DEFAULT_LUFS_TOLERANCE_DB: f64 = 1.0;
pub const DEFAULT_STEM_FILENAME_TEMPLATE: &str = "{project}_{role}_{sr}hz_{bits}bit.wav";
pub const DEFAULT_CHECKSHEET_BASE_NAME: &str = "{project}_stem_checksheet";
pub const STEM_CHECKSHEET_SCHEMA_VERSION: u32 = 1;

const WAVE_FORMAT_PCM: u16 = 1;
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
const KSDATAFORMAT_SUBTYPE_PCM: [u8; 16] = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: [u8; 16] = [
    0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Exclusive individual stem role or derived delivery mix bus.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StemRole {
    Dialogue,
    Bgm,
    Sfx,
    Ambience,
    FullMix,
    MeMix,
}

impl StemRole {
    pub const INDIVIDUAL: [Self; 4] = [Self::Dialogue, Self::Bgm, Self::Sfx, Self::Ambience];
    pub const ALL: [Self; 6] = [
        Self::Dialogue,
        Self::Bgm,
        Self::Sfx,
        Self::Ambience,
        Self::FullMix,
        Self::MeMix,
    ];

    pub fn slug(self) -> &'static str {
        match self {
            Self::Dialogue => "dialogue",
            Self::Bgm => "bgm",
            Self::Sfx => "sfx",
            Self::Ambience => "ambience",
            Self::FullMix => "full_mix",
            Self::MeMix => "me_mix",
        }
    }

    pub fn display_name_ja(self) -> &'static str {
        match self {
            Self::Dialogue => "セリフ・ナレーション",
            Self::Bgm => "BGM・音楽",
            Self::Sfx => "効果音",
            Self::Ambience => "環境音",
            Self::FullMix => "全体ミックス",
            Self::MeMix => "国際版 M&E",
        }
    }

    pub fn is_individual(self) -> bool {
        matches!(
            self,
            Self::Dialogue | Self::Bgm | Self::Sfx | Self::Ambience
        )
    }
}

/// Output PCM integer bit depth for RIFF/WAVE stem files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StemBitDepth {
    Pcm16,
    Pcm24,
}

impl StemBitDepth {
    pub fn bits(self) -> u16 {
        match self {
            Self::Pcm16 => 16,
            Self::Pcm24 => 24,
        }
    }

    pub fn bytes_per_sample(self) -> usize {
        match self {
            Self::Pcm16 => 2,
            Self::Pcm24 => 3,
        }
    }

    pub fn from_bits(bits: u16) -> Result<Self, AudioDspError> {
        match bits {
            16 => Ok(Self::Pcm16),
            24 => Ok(Self::Pcm24),
            other => Err(AudioDspError::InvalidConfig(format!(
                "unsupported stem WAV bit depth: {other} (expected 16 or 24)"
            ))),
        }
    }
}

/// How track solo flags behave during stem batch export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StemSoloPolicy {
    /// Default safe delivery mode: ignore solo flags so no stem is silently muted.
    #[default]
    IgnoreSolo,
    /// Explicitly honor solo flags and exclude non-solo tracks.
    RespectSolo,
}

/// Whether automatic Dialogue->BGM ducking is baked into BGM and derived mixes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StemDuckingMode {
    #[default]
    PostDucking,
    PreDucking,
}

/// Built-in broadcast and streaming stem delivery presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StemPresetId {
    BroadcastCm,
    Program,
    WebStreaming,
    MeInternational,
}

impl StemPresetId {
    pub const ALL: [Self; 4] = [
        Self::BroadcastCm,
        Self::Program,
        Self::WebStreaming,
        Self::MeInternational,
    ];

    pub fn slug(self) -> &'static str {
        match self {
            Self::BroadcastCm => "broadcast_cm",
            Self::Program => "program",
            Self::WebStreaming => "web_streaming",
            Self::MeInternational => "me_international",
        }
    }
}

/// Delivery specification preset for stem batch export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StemDeliveryPreset {
    pub id: StemPresetId,
    pub name: String,
    pub target_lufs: f64,
    pub ceiling_dbtp: f64,
    pub lufs_tolerance_db: f64,
    pub bit_depth: StemBitDepth,
    pub sample_rate_hz: u32,
    pub roles: Vec<StemRole>,
    pub normalize_enabled: bool,
    pub limiter_enabled: bool,
}

pub fn builtin_stem_delivery_presets() -> Vec<StemDeliveryPreset> {
    StemPresetId::ALL
        .into_iter()
        .map(find_stem_delivery_preset)
        .collect()
}

pub fn find_stem_delivery_preset(id: StemPresetId) -> StemDeliveryPreset {
    match id {
        StemPresetId::BroadcastCm => StemDeliveryPreset {
            id,
            name: "放送・CM (-24 LUFS / -1.0 dBTP)".to_string(),
            target_lufs: -24.0,
            ceiling_dbtp: -1.0,
            lufs_tolerance_db: 1.0,
            bit_depth: StemBitDepth::Pcm24,
            sample_rate_hz: DEFAULT_STEM_SAMPLE_RATE_HZ,
            roles: vec![
                StemRole::Dialogue,
                StemRole::Bgm,
                StemRole::Sfx,
                StemRole::Ambience,
                StemRole::FullMix,
            ],
            normalize_enabled: true,
            limiter_enabled: true,
        },
        StemPresetId::Program => StemDeliveryPreset {
            id,
            name: "番組・ポッドキャスト (-16 LUFS / -1.0 dBTP)".to_string(),
            target_lufs: -16.0,
            ceiling_dbtp: -1.0,
            lufs_tolerance_db: 1.0,
            bit_depth: StemBitDepth::Pcm24,
            sample_rate_hz: DEFAULT_STEM_SAMPLE_RATE_HZ,
            roles: vec![
                StemRole::Dialogue,
                StemRole::Bgm,
                StemRole::Sfx,
                StemRole::Ambience,
                StemRole::FullMix,
            ],
            normalize_enabled: true,
            limiter_enabled: true,
        },
        StemPresetId::WebStreaming => StemDeliveryPreset {
            id,
            name: "YouTube・Web配信 (-14 LUFS / -1.0 dBTP)".to_string(),
            target_lufs: -14.0,
            ceiling_dbtp: -1.0,
            lufs_tolerance_db: 1.0,
            bit_depth: StemBitDepth::Pcm16,
            sample_rate_hz: DEFAULT_STEM_SAMPLE_RATE_HZ,
            roles: vec![
                StemRole::Dialogue,
                StemRole::Bgm,
                StemRole::Sfx,
                StemRole::Ambience,
                StemRole::FullMix,
            ],
            normalize_enabled: true,
            limiter_enabled: true,
        },
        StemPresetId::MeInternational => StemDeliveryPreset {
            id,
            name: "国際版 M&E パック (-24 LUFS / -2.0 dBTP)".to_string(),
            target_lufs: -24.0,
            ceiling_dbtp: -2.0,
            lufs_tolerance_db: 1.0,
            bit_depth: StemBitDepth::Pcm24,
            sample_rate_hz: DEFAULT_STEM_SAMPLE_RATE_HZ,
            roles: vec![
                StemRole::Dialogue,
                StemRole::Bgm,
                StemRole::Sfx,
                StemRole::Ambience,
                StemRole::MeMix,
                StemRole::FullMix,
            ],
            normalize_enabled: true,
            limiter_enabled: true,
        },
    }
}

/// Supported check-sheet export formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StemCheckSheetFormat {
    Json,
    Markdown,
    Csv,
}

impl StemCheckSheetFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Markdown => "md",
            Self::Csv => "csv",
        }
    }
}

/// Interleaved stereo `f32` PCM buffer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StereoPcmBuffer {
    pub sample_rate_hz: u32,
    pub samples: Vec<f32>,
}

impl StereoPcmBuffer {
    pub fn frames(&self) -> usize {
        self.samples.len() / 2
    }

    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_sample_rate(self.sample_rate_hz)?;
        if !self.samples.len().is_multiple_of(2) {
            return Err(AudioDspError::InvalidConfig(
                "stereo PCM sample count must be even".to_string(),
            ));
        }
        for (idx, &s) in self.samples.iter().enumerate() {
            if !s.is_finite() {
                return Err(AudioDspError::InvalidConfig(format!(
                    "non-finite PCM sample at index {idx}"
                )));
            }
        }
        Ok(())
    }
}

/// Time-bounded Dialogue->BGM ducking attenuation window.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StemDuckingWindow {
    pub start_ms: u64,
    pub end_ms: u64,
    pub attack_ms: u64,
    pub release_ms: u64,
    pub attenuation_db: f64,
}

impl StemDuckingWindow {
    pub fn validate(&self, idx: usize) -> Result<(), AudioDspError> {
        if self.end_ms <= self.start_ms {
            return Err(AudioDspError::InvalidConfig(format!(
                "ducking_windows[{idx}] end_ms ({}) must be greater than start_ms ({})",
                self.end_ms, self.start_ms
            )));
        }
        if !self.attenuation_db.is_finite()
            || self.attenuation_db > 0.0
            || self.attenuation_db < -120.0
        {
            return Err(AudioDspError::InvalidConfig(format!(
                "ducking_windows[{idx}] attenuation_db ({}) must be finite within -120.0..=0.0",
                self.attenuation_db
            )));
        }
        Ok(())
    }
}

/// Individual clip placed onto a stem source track.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StemClipInput {
    pub clip_id: String,
    pub label: String,
    pub source_path: Option<String>,
    pub source_in_ms: u64,
    pub start_ms: u64,
    pub duration_ms: Option<u64>,
    pub gain_db: f64,
    pub pan: f64,
    pub fade_in_ms: u64,
    pub fade_out_ms: u64,
}

impl Default for StemClipInput {
    fn default() -> Self {
        Self {
            clip_id: String::new(),
            label: String::new(),
            source_path: None,
            source_in_ms: 0,
            start_ms: 0,
            duration_ms: None,
            gain_db: 0.0,
            pan: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
        }
    }
}

/// Logical audio track participating in stem batch rendering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StemTrackInput {
    pub track_id: String,
    pub name: String,
    pub track_kind: Option<String>,
    pub role_override: Option<StemRole>,
    pub muted: bool,
    pub sub_bus_muted: bool,
    pub solo: bool,
    pub gain_db: f64,
    pub pan: f64,
    pub dsp_chain: Option<AudioDspChain>,
    pub clips: Vec<StemClipInput>,
}

impl Default for StemTrackInput {
    fn default() -> Self {
        Self {
            track_id: String::new(),
            name: String::new(),
            track_kind: None,
            role_override: None,
            muted: false,
            sub_bus_muted: false,
            solo: false,
            gain_db: 0.0,
            pan: 0.0,
            dsp_chain: None,
            clips: Vec::new(),
        }
    }
}

/// Complete batch export specification for pure-Rust stem rendering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StemExportConfig {
    pub project_name: String,
    pub sample_rate_hz: u32,
    pub bit_depth: StemBitDepth,
    pub roles: Vec<StemRole>,
    pub solo_policy: StemSoloPolicy,
    pub ducking_mode: StemDuckingMode,
    pub keep_ducking_when_dialogue_excluded: bool,
    pub ducking_windows: Vec<StemDuckingWindow>,
    pub normalize_enabled: bool,
    pub target_lufs: f64,
    pub lufs_tolerance_db: f64,
    pub limiter_enabled: bool,
    pub ceiling_dbtp: f64,
    pub filename_template: String,
    pub checksheet_base_name: String,
    pub checksheet_formats: Vec<StemCheckSheetFormat>,
    pub preset_id: Option<StemPresetId>,
    pub max_buffer_bytes: u64,
}

impl Default for StemExportConfig {
    fn default() -> Self {
        Self {
            project_name: "project".to_string(),
            sample_rate_hz: DEFAULT_STEM_SAMPLE_RATE_HZ,
            bit_depth: StemBitDepth::Pcm24,
            roles: vec![
                StemRole::Dialogue,
                StemRole::Bgm,
                StemRole::Sfx,
                StemRole::Ambience,
                StemRole::FullMix,
            ],
            solo_policy: StemSoloPolicy::IgnoreSolo,
            ducking_mode: StemDuckingMode::PostDucking,
            keep_ducking_when_dialogue_excluded: false,
            ducking_windows: Vec::new(),
            normalize_enabled: false,
            target_lufs: -24.0,
            lufs_tolerance_db: DEFAULT_LUFS_TOLERANCE_DB,
            limiter_enabled: true,
            ceiling_dbtp: -1.0,
            filename_template: DEFAULT_STEM_FILENAME_TEMPLATE.to_string(),
            checksheet_base_name: DEFAULT_CHECKSHEET_BASE_NAME.to_string(),
            checksheet_formats: vec![
                StemCheckSheetFormat::Json,
                StemCheckSheetFormat::Markdown,
                StemCheckSheetFormat::Csv,
            ],
            preset_id: None,
            max_buffer_bytes: DEFAULT_MAX_STEM_BUFFER_BYTES,
        }
    }
}

impl StemExportConfig {
    pub fn from_preset(project_name: impl Into<String>, preset_id: StemPresetId) -> Self {
        let preset = find_stem_delivery_preset(preset_id);
        Self {
            project_name: project_name.into(),
            sample_rate_hz: preset.sample_rate_hz,
            bit_depth: preset.bit_depth,
            roles: preset.roles,
            normalize_enabled: preset.normalize_enabled,
            target_lufs: preset.target_lufs,
            lufs_tolerance_db: preset.lufs_tolerance_db,
            limiter_enabled: preset.limiter_enabled,
            ceiling_dbtp: preset.ceiling_dbtp,
            preset_id: Some(preset_id),
            ..Self::default()
        }
    }
}

/// Result of assigning a track exclusively to one individual stem role.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackClassification {
    pub track_id: String,
    pub track_name: String,
    pub role: StemRole,
    pub manual_override: bool,
    pub ambiguous_match: bool,
    pub fallback_unclassified: bool,
    pub warnings: Vec<String>,
}

/// ITU-R BS.1770-4 stereo loudness and 4x oversampled true-peak measurements.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoudnessMeasurement {
    pub integrated_lufs: Option<f64>,
    pub ungated_k_rms_db: Option<f64>,
    pub sample_peak_dbfs: Option<f64>,
    pub true_peak_dbtp: Option<f64>,
    pub sample_peak_linear: f64,
    pub true_peak_linear: f64,
    pub gated_block_count: usize,
    pub is_silent: bool,
    pub is_short_ungated: bool,
}

/// Per-stem quality verification and loudness summary for the check sheet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StemRenderReport {
    pub role: StemRole,
    pub role_label_ja: String,
    pub file_name: String,
    pub bit_depth: u16,
    pub sample_rate_hz: u32,
    pub frames: u64,
    pub duration_sec: f64,
    pub active_track_count: usize,
    pub applied_gain_db: f64,
    pub pre_quant_lufs: Option<f64>,
    pub pre_quant_true_peak_dbtp: Option<f64>,
    pub post_quant_lufs: Option<f64>,
    pub post_quant_ungated_k_rms_db: Option<f64>,
    pub post_quant_sample_peak_dbfs: Option<f64>,
    pub post_quant_true_peak_dbtp: Option<f64>,
    pub target_lufs: Option<f64>,
    pub lufs_delta_db: Option<f64>,
    pub lufs_pass: bool,
    pub ceiling_dbtp: Option<f64>,
    pub ceiling_pass: bool,
    pub leakage_max_abs: f64,
    pub is_silent: bool,
    pub is_short_ungated: bool,
    pub warnings: Vec<String>,
    pub failure_reasons: Vec<String>,
    pub pass: bool,
}

/// Complete delivery QC sheet emitted alongside exported WAV stems.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StemCheckSheet {
    pub schema_version: u32,
    pub project_name: String,
    pub preset_id: Option<StemPresetId>,
    pub sample_rate_hz: u32,
    pub bit_depth: u16,
    pub solo_policy: StemSoloPolicy,
    pub ducking_mode: StemDuckingMode,
    pub total_frames: u64,
    pub duration_sec: f64,
    pub me_mix_linear_sum_diff: Option<f64>,
    pub full_mix_linear_sum_diff: Option<f64>,
    pub global_warnings: Vec<String>,
    pub classifications: Vec<TrackClassification>,
    pub stems: Vec<StemRenderReport>,
    pub overall_pass: bool,
}

#[inline]
pub fn normalize_neg_zero_f32(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
pub fn normalize_neg_zero_f64(v: f64) -> f64 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
pub fn validate_sample_rate(sample_rate_hz: u32) -> Result<(), AudioDspError> {
    if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
        return Err(AudioDspError::InvalidConfig(format!(
            "sample_rate_hz ({sample_rate_hz}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}"
        )));
    }
    Ok(())
}

/// Checks byte-size arithmetic and RIFF 32-bit上限 BEFORE allocating PCM or WAV buffers.
pub fn check_riff_wav_byte_limit(
    frames: u64,
    channels: u16,
    bit_depth: StemBitDepth,
) -> Result<u64, AudioDspError> {
    if frames == 0 {
        return Err(AudioDspError::InvalidConfig(
            "audio duration must be greater than 0 frames".to_string(),
        ));
    }
    if channels != 1 && channels != 2 {
        return Err(AudioDspError::InvalidConfig(format!(
            "unsupported channel count: {channels} (expected 1 or 2)"
        )));
    }
    let data_bytes = frames
        .checked_mul(u64::from(channels))
        .and_then(|s| s.checked_mul(bit_depth.bytes_per_sample() as u64))
        .ok_or_else(|| {
            AudioDspError::InvalidConfig("RIFF/WAVE data byte size overflow".to_string())
        })?;
    if data_bytes > RIFF_MAX_DATA_BYTES {
        return Err(AudioDspError::InvalidConfig(format!(
            "RIFF/WAVE data size ({data_bytes} bytes) exceeds 4 GiB RIFF limit ({RIFF_MAX_DATA_BYTES} bytes)"
        )));
    }
    Ok(data_bytes)
}

/// Checks frame count and stereo `f32` PCM buffer memory budget before allocation.
pub fn check_pcm_buffer_budget(frames: u64, max_buffer_bytes: u64) -> Result<(), AudioDspError> {
    if frames == 0 {
        return Err(AudioDspError::InvalidConfig(
            "audio duration must be greater than 0 frames".to_string(),
        ));
    }
    if max_buffer_bytes == 0 {
        return Err(AudioDspError::InvalidConfig(
            "max_buffer_bytes must be greater than 0".to_string(),
        ));
    }
    let bytes = frames
        .checked_mul(2)
        .and_then(|s| s.checked_mul(std::mem::size_of::<f32>() as u64))
        .ok_or_else(|| {
            AudioDspError::InvalidConfig("stereo PCM buffer byte size overflow".to_string())
        })?;
    if bytes > max_buffer_bytes {
        return Err(AudioDspError::InvalidConfig(format!(
            "stereo PCM buffer size ({bytes} bytes) exceeds configured budget ({max_buffer_bytes} bytes)"
        )));
    }
    Ok(())
}

/// Converts milliseconds to frames at `sample_rate_hz` with overflow protection.
pub fn ms_to_frames_checked(ms: u64, sample_rate_hz: u32) -> Result<u64, AudioDspError> {
    let numer = u128::from(ms)
        .checked_mul(u128::from(sample_rate_hz))
        .ok_or_else(|| AudioDspError::InvalidConfig("frame timestamp overflow".to_string()))?;
    let frames = (numer + 500) / 1_000;
    u64::try_from(frames)
        .map_err(|_| AudioDspError::InvalidConfig("frame count exceeds u64 range".to_string()))
}

/// Validates config parameters, ducking windows, track gains/pans, and any attached `AudioDspChain`.
pub fn validate_stem_export_config(
    config: &StemExportConfig,
    tracks: &[StemTrackInput],
) -> Result<(), AudioDspError> {
    validate_sample_rate(config.sample_rate_hz)?;
    if config.roles.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "at least one output stem role must be selected".to_string(),
        ));
    }
    let mut seen_roles = HashSet::new();
    for &role in &config.roles {
        if !seen_roles.insert(role) {
            return Err(AudioDspError::InvalidConfig(format!(
                "duplicate output stem role requested: {}",
                role.slug()
            )));
        }
    }
    if config.checksheet_formats.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "at least one check-sheet format must be selected".to_string(),
        ));
    }
    let mut seen_formats = HashSet::new();
    for &fmt in &config.checksheet_formats {
        if !seen_formats.insert(fmt) {
            return Err(AudioDspError::InvalidConfig(format!(
                "duplicate check-sheet format requested: {}",
                fmt.extension()
            )));
        }
    }
    if !config.target_lufs.is_finite() || !(-60.0..=-1.0).contains(&config.target_lufs) {
        return Err(AudioDspError::InvalidConfig(format!(
            "target_lufs ({}) must be finite within -60.0..=-1.0",
            config.target_lufs
        )));
    }
    if !config.lufs_tolerance_db.is_finite() || !(0.0..=12.0).contains(&config.lufs_tolerance_db) {
        return Err(AudioDspError::InvalidConfig(format!(
            "lufs_tolerance_db ({}) must be finite within 0.0..=12.0",
            config.lufs_tolerance_db
        )));
    }
    if !config.ceiling_dbtp.is_finite() || !(-24.0..=0.0).contains(&config.ceiling_dbtp) {
        return Err(AudioDspError::InvalidConfig(format!(
            "ceiling_dbtp ({}) must be finite within -24.0..=0.0",
            config.ceiling_dbtp
        )));
    }
    if config.max_buffer_bytes == 0 {
        return Err(AudioDspError::InvalidConfig(
            "max_buffer_bytes must be greater than 0".to_string(),
        ));
    }
    for (idx, win) in config.ducking_windows.iter().enumerate() {
        win.validate(idx)?;
    }

    let mut seen_track_ids = HashSet::new();
    let mut seen_clip_ids = HashSet::new();
    for (t_idx, track) in tracks.iter().enumerate() {
        if track.track_id.trim().is_empty() {
            return Err(AudioDspError::InvalidConfig(format!(
                "tracks[{t_idx}].track_id must not be empty"
            )));
        }
        if !seen_track_ids.insert(track.track_id.clone()) {
            return Err(AudioDspError::InvalidConfig(format!(
                "duplicate track_id: {}",
                track.track_id
            )));
        }
        if !track.gain_db.is_finite() || track.gain_db > 48.0 {
            return Err(AudioDspError::InvalidConfig(format!(
                "tracks[{t_idx}].gain_db ({}) must be finite and <= 48.0",
                track.gain_db
            )));
        }
        if !track.pan.is_finite() || !(-1.0..=1.0).contains(&track.pan) {
            return Err(AudioDspError::InvalidConfig(format!(
                "tracks[{t_idx}].pan ({}) must be finite within -1.0..=1.0",
                track.pan
            )));
        }
        if let Some(ref chain) = track.dsp_chain {
            let plan = build_ffmpeg_audio_filter_chain(chain)?;
            if chain.sample_rate_hz != config.sample_rate_hz {
                return Err(AudioDspError::InvalidConfig(format!(
                    "tracks[{t_idx}].dsp_chain.sample_rate_hz ({}) does not match output sample_rate_hz ({})",
                    chain.sample_rate_hz, config.sample_rate_hz
                )));
            }
            if chain.enabled && plan.active_stage_count > 0 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "tracks[{t_idx}] has an active AudioDspChain ({} stage(s)); pure-Rust stem rendering rejects active DSP chains instead of silently bypassing them",
                    plan.active_stage_count
                )));
            }
        }
        for (c_idx, clip) in track.clips.iter().enumerate() {
            if clip.clip_id.trim().is_empty() {
                return Err(AudioDspError::InvalidConfig(format!(
                    "tracks[{t_idx}].clips[{c_idx}].clip_id must not be empty"
                )));
            }
            if !seen_clip_ids.insert(clip.clip_id.clone()) {
                return Err(AudioDspError::InvalidConfig(format!(
                    "duplicate clip_id: {}",
                    clip.clip_id
                )));
            }
            if !clip.gain_db.is_finite() || clip.gain_db > 48.0 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "tracks[{t_idx}].clips[{c_idx}].gain_db ({}) must be finite and <= 48.0",
                    clip.gain_db
                )));
            }
            if !clip.pan.is_finite() || !(-1.0..=1.0).contains(&clip.pan) {
                return Err(AudioDspError::InvalidConfig(format!(
                    "tracks[{t_idx}].clips[{c_idx}].pan ({}) must be finite within -1.0..=1.0",
                    clip.pan
                )));
            }
            if let Some(dur) = clip.duration_ms {
                if dur == 0 {
                    return Err(AudioDspError::InvalidConfig(format!(
                        "tracks[{t_idx}].clips[{c_idx}].duration_ms must be > 0"
                    )));
                }
            }
        }
    }

    Ok(())
}

/// Validates a single output file name (no path traversal, separators, control chars, or Windows reserved names).
pub fn validate_safe_filename(name: &str) -> Result<String, AudioDspError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "output filename must not be empty".to_string(),
        ));
    }
    if trimmed != name {
        return Err(AudioDspError::InvalidConfig(format!(
            "output filename '{name}' must not have leading or trailing whitespace"
        )));
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains("..") {
        return Err(AudioDspError::InvalidConfig(format!(
            "output filename '{name}' must not contain path traversal segments"
        )));
    }
    if trimmed.ends_with('.') {
        return Err(AudioDspError::InvalidConfig(format!(
            "output filename '{name}' must not end with '.'"
        )));
    }
    for ch in trimmed.chars() {
        if ch == '/'
            || ch == '\\'
            || ch == ':'
            || ch == '*'
            || ch == '?'
            || ch == '"'
            || ch == '<'
            || ch == '>'
            || ch == '|'
            || ch.is_control()
        {
            return Err(AudioDspError::InvalidConfig(format!(
                "output filename '{name}' contains forbidden character"
            )));
        }
    }
    let stem_upper = trimmed
        .split('.')
        .next()
        .unwrap_or(trimmed)
        .trim()
        .to_ascii_uppercase();
    if WINDOWS_RESERVED_NAMES.contains(&stem_upper.as_str()) {
        return Err(AudioDspError::InvalidConfig(format!(
            "output filename '{name}' uses a reserved Windows device name"
        )));
    }
    Ok(trimmed.to_string())
}

fn collision_fold_key(name: &str) -> String {
    name.trim()
        .chars()
        .map(|ch| match ch {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch),
            '\u{3000}' => ' ',
            other => other,
        })
        .collect::<String>()
        .to_lowercase()
}

/// Validated, collision-free output filenames for stems and check sheets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedStemFilenames {
    pub stem_files: Vec<(StemRole, String)>,
    pub checksheet_files: Vec<(StemCheckSheetFormat, String)>,
}

/// Shared immutable context passed into stem PCM rendering.
pub struct StemMixContext<'a> {
    pub role_map: &'a HashMap<String, StemRole>,
    pub clip_pcm_map: &'a HashMap<String, StereoPcmBuffer>,
    pub sample_rate_hz: u32,
    pub total_frames: u64,
    pub solo_policy: StemSoloPolicy,
    pub ducking_windows: &'a [StemDuckingWindow],
    pub max_buffer_bytes: u64,
}

/// Resolves all stem WAV filenames and check-sheet filenames and rejects any cross-file collision.
pub fn resolve_and_validate_filenames(
    config: &StemExportConfig,
) -> Result<ResolvedStemFilenames, AudioDspError> {
    let project = if config.project_name.trim().is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "project_name must not be empty".to_string(),
        ));
    } else {
        config.project_name.trim()
    };

    let mut seen_keys: HashMap<String, String> = HashMap::new();
    let mut stem_files = Vec::with_capacity(config.roles.len());
    for &role in &config.roles {
        let mut rendered = config
            .filename_template
            .replace("{project}", project)
            .replace("{role}", role.slug())
            .replace("{sr}", &config.sample_rate_hz.to_string())
            .replace("{bits}", &config.bit_depth.bits().to_string());
        if !rendered.to_ascii_lowercase().ends_with(".wav") {
            rendered.push_str(".wav");
        }
        let validated = validate_safe_filename(&rendered)?;
        let key = collision_fold_key(&validated);
        if let Some(prev) = seen_keys.insert(key, validated.clone()) {
            return Err(AudioDspError::InvalidConfig(format!(
                "output filename collision between '{prev}' and '{validated}'"
            )));
        }
        stem_files.push((role, validated));
    }

    let sheet_base = config
        .checksheet_base_name
        .replace("{project}", project)
        .replace("{sr}", &config.sample_rate_hz.to_string())
        .replace("{bits}", &config.bit_depth.bits().to_string());
    let mut sheet_files = Vec::with_capacity(config.checksheet_formats.len());
    for &fmt in &config.checksheet_formats {
        let raw_name = format!("{sheet_base}.{}", fmt.extension());
        let validated = validate_safe_filename(&raw_name)?;
        let key = collision_fold_key(&validated);
        if let Some(prev) = seen_keys.insert(key, validated.clone()) {
            return Err(AudioDspError::InvalidConfig(format!(
                "output filename collision between '{prev}' and '{validated}'"
            )));
        }
        sheet_files.push((fmt, validated));
    }

    Ok(ResolvedStemFilenames {
        stem_files,
        checksheet_files: sheet_files,
    })
}

fn contains_any_keyword(haystack: &str, keywords: &[&str]) -> bool {
    keywords.iter().any(|kw| haystack.contains(kw))
}

fn matches_word_or_cjk_token(text_lower: &str, ascii_tokens: &[&str], cjk_tokens: &[&str]) -> bool {
    if contains_any_keyword(text_lower, cjk_tokens) {
        return true;
    }
    text_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| !tok.is_empty())
        .any(|tok| ascii_tokens.contains(&tok))
}

/// Deterministically classifies a track into exactly one individual stem role.
/// Priority is fail-closed for international M&E safety:
/// manual override -> dialogue (highest) -> sfx -> ambience -> bgm -> fallback(dialogue + warning).
pub fn classify_track_role(track: &StemTrackInput) -> Result<TrackClassification, AudioDspError> {
    if let Some(override_role) = track.role_override {
        if !override_role.is_individual() {
            return Err(AudioDspError::InvalidConfig(format!(
                "track '{}' role_override must be an individual stem role (dialogue/bgm/sfx/ambience), got {}",
                track.track_id,
                override_role.slug()
            )));
        }
        return Ok(TrackClassification {
            track_id: track.track_id.clone(),
            track_name: track.name.clone(),
            role: override_role,
            manual_override: true,
            ambiguous_match: false,
            fallback_unclassified: false,
            warnings: Vec::new(),
        });
    }

    let combined = format!(
        "{} {}",
        track.track_kind.as_deref().unwrap_or(""),
        track.name
    )
    .to_lowercase();

    let is_dialogue = matches_word_or_cjk_token(
        &combined,
        &[
            "dialogue",
            "dialog",
            "narration",
            "narrator",
            "voice",
            "vocal",
            "vo",
            "speech",
            "dx",
        ],
        &["セリフ", "台詞", "ナレーション", "ナレ", "ボイス", "声"],
    );
    let is_sfx = matches_word_or_cjk_token(
        &combined,
        &["sfx", "se", "foley", "fx", "soundfx"],
        &["効果音", "音効", "フォーリー"],
    );
    let is_ambience = matches_word_or_cjk_token(
        &combined,
        &["ambience", "ambient", "amb", "atmos", "room", "env"],
        &["環境音", "アンビエンス", "背景音", "環境"],
    );
    let is_bgm = matches_word_or_cjk_token(
        &combined,
        &["bgm", "music", "score", "song", "ost", "mx"],
        &["音楽", "劇伴", "楽曲"],
    );

    let match_count = [is_dialogue, is_sfx, is_ambience, is_bgm]
        .into_iter()
        .filter(|&m| m)
        .count();

    let mut warnings = Vec::new();
    let (role, ambiguous_match, fallback_unclassified) = if match_count == 0 {
        warnings.push(format!(
            "unclassified_fallback: track '{}' assigned fail-closed to dialogue to prevent M&E leak",
            track.name
        ));
        (StemRole::Dialogue, false, true)
    } else if is_dialogue {
        let ambig = match_count > 1;
        if ambig {
            warnings.push(format!(
                "ambiguous_role_match: track '{}' matched multiple roles; prioritized dialogue for M&E safety",
                track.name
            ));
        }
        (StemRole::Dialogue, ambig, false)
    } else if is_sfx {
        let ambig = match_count > 1;
        if ambig {
            warnings.push(format!(
                "ambiguous_role_match: track '{}' matched multiple roles; prioritized sfx",
                track.name
            ));
        }
        (StemRole::Sfx, ambig, false)
    } else if is_ambience {
        let ambig = match_count > 1;
        if ambig {
            warnings.push(format!(
                "ambiguous_role_match: track '{}' matched multiple roles; prioritized ambience",
                track.name
            ));
        }
        (StemRole::Ambience, ambig, false)
    } else {
        (StemRole::Bgm, false, false)
    };

    Ok(TrackClassification {
        track_id: track.track_id.clone(),
        track_name: track.name.clone(),
        role,
        manual_override: false,
        ambiguous_match,
        fallback_unclassified,
        warnings,
    })
}

/// Evaluates whether a track is active under mute-first, fader-cutoff, and solo rules.
pub fn is_track_active(
    track: &StemTrackInput,
    any_solo: bool,
    solo_policy: StemSoloPolicy,
) -> bool {
    if track.muted || track.sub_bus_muted {
        return false;
    }
    if track.gain_db <= DEFAULT_FADER_CUTOFF_DB {
        return false;
    }
    if any_solo && solo_policy == StemSoloPolicy::RespectSolo && !track.solo {
        return false;
    }
    true
}

#[inline]
fn db_to_linear_f64(db: f64) -> f64 {
    if db.is_nan() || db <= -200.0 {
        return 0.0;
    }
    10.0_f64.powf(db / 20.0)
}

#[inline]
fn linear_to_db_opt(linear: f64) -> Option<f64> {
    if !linear.is_finite() || linear <= 0.0 {
        return None;
    }
    Some(normalize_neg_zero_f64(20.0 * linear.log10()))
}

/// Linear pan gains matching `timeline::domain::audio_mix::stereo_pan_gains`.
#[inline]
pub fn linear_stereo_pan_gains(pan: f64) -> (f64, f64) {
    if !pan.is_finite() || pan.abs() <= 1e-4 {
        return (1.0, 1.0);
    }
    let clamped = pan.clamp(-1.0, 1.0);
    (
        (1.0 - clamped).clamp(0.0, 1.0),
        (1.0 + clamped).clamp(0.0, 1.0),
    )
}

/// Computes ducking gain at `time_ms` across overlapping windows using `min(gain)` (no double attenuation).
pub fn evaluate_ducking_gain(windows: &[StemDuckingWindow], time_ms: f64) -> f64 {
    if windows.is_empty() || !time_ms.is_finite() {
        return 1.0;
    }
    let mut gain = 1.0_f64;
    for win in windows {
        let target = db_to_linear_f64(win.attenuation_db);
        let t0 = win.start_ms as f64;
        let t1 = win.end_ms as f64;
        let w_gain = if time_ms >= t0 && time_ms <= t1 {
            target
        } else if win.attack_ms > 0 {
            let t_pre = (t0 - win.attack_ms as f64).max(0.0);
            if time_ms >= t_pre && time_ms < t0 {
                let frac = ((time_ms - t_pre) / (t0 - t_pre).max(1e-6)).clamp(0.0, 1.0);
                1.0 - (1.0 - target) * frac
            } else if win.release_ms > 0 {
                let t_post = t1 + win.release_ms as f64;
                if time_ms > t1 && time_ms <= t_post {
                    let frac = ((time_ms - t1) / win.release_ms as f64).clamp(0.0, 1.0);
                    target + (1.0 - target) * frac
                } else {
                    1.0
                }
            } else {
                1.0
            }
        } else if win.release_ms > 0 {
            let t_post = t1 + win.release_ms as f64;
            if time_ms > t1 && time_ms <= t_post {
                let frac = ((time_ms - t1) / win.release_ms as f64).clamp(0.0, 1.0);
                target + (1.0 - target) * frac
            } else {
                1.0
            }
        } else {
            1.0
        };
        gain = gain.min(w_gain);
    }
    gain
}

/// Linear resampler for interleaved stereo PCM from `src_rate` to `dst_rate`.
pub fn resample_stereo_linear(
    input: &[f32],
    src_rate: u32,
    dst_rate: u32,
    max_buffer_bytes: u64,
) -> Result<Vec<f32>, AudioDspError> {
    validate_sample_rate(src_rate)?;
    validate_sample_rate(dst_rate)?;
    if !input.len().is_multiple_of(2) {
        return Err(AudioDspError::InvalidConfig(
            "stereo PCM sample count must be even".to_string(),
        ));
    }
    let src_frames = input.len() / 2;
    if src_frames == 0 {
        return Ok(Vec::new());
    }
    if src_rate == dst_rate {
        check_pcm_buffer_budget(src_frames as u64, max_buffer_bytes)?;
        return Ok(input.to_vec());
    }
    let dst_frames_f64 = (src_frames as f64 * f64::from(dst_rate) / f64::from(src_rate)).round();
    if !dst_frames_f64.is_finite() || dst_frames_f64 < 1.0 {
        return Err(AudioDspError::InvalidConfig(
            "resampled frame count is invalid".to_string(),
        ));
    }
    let dst_frames = dst_frames_f64 as u64;
    check_pcm_buffer_budget(dst_frames, max_buffer_bytes)?;
    let dst_frames_usize = dst_frames as usize;
    let ratio = f64::from(src_rate) / f64::from(dst_rate);
    let max_idx = src_frames - 1;
    let mut out = vec![0.0_f32; dst_frames_usize * 2];
    for i in 0..dst_frames_usize {
        let src_pos = i as f64 * ratio;
        let idx0 = (src_pos.floor() as usize).min(max_idx);
        let idx1 = (idx0 + 1).min(max_idx);
        let frac = (src_pos - idx0 as f64) as f32;
        let l0 = input[idx0 * 2];
        let r0 = input[idx0 * 2 + 1];
        let l1 = input[idx1 * 2];
        let r1 = input[idx1 * 2 + 1];
        out[i * 2] = normalize_neg_zero_f32(l0 + (l1 - l0) * frac);
        out[i * 2 + 1] = normalize_neg_zero_f32(r0 + (r1 - r0) * frac);
    }
    Ok(out)
}

/// Mixes tracks belonging strictly to `target_role` (or `FullMix` / `MeMix` derived buses).
pub fn mix_stem_role_pcm(
    target_role: StemRole,
    tracks: &[StemTrackInput],
    ctx: &StemMixContext<'_>,
) -> Result<(Vec<f32>, usize), AudioDspError> {
    let role_map = ctx.role_map;
    let clip_pcm_map = ctx.clip_pcm_map;
    let sample_rate_hz = ctx.sample_rate_hz;
    let total_frames = ctx.total_frames;
    let solo_policy = ctx.solo_policy;
    let ducking_windows = ctx.ducking_windows;
    let max_buffer_bytes = ctx.max_buffer_bytes;
    check_pcm_buffer_budget(total_frames, max_buffer_bytes)?;
    let total_frames_usize = usize::try_from(total_frames)
        .map_err(|_| AudioDspError::InvalidConfig("total_frames exceeds usize".to_string()))?;
    let mut out = vec![0.0_f32; total_frames_usize * 2];
    let any_solo = tracks.iter().any(|t| t.solo);
    let mut active_track_count = 0usize;

    for track in tracks {
        if !is_track_active(track, any_solo, solo_policy) {
            continue;
        }
        let assigned = match role_map.get(&track.track_id) {
            Some(&r) => r,
            None => continue,
        };
        let include = match target_role {
            StemRole::FullMix => true,
            StemRole::MeMix => assigned != StemRole::Dialogue,
            specific => assigned == specific,
        };
        if !include {
            continue;
        }
        active_track_count += 1;

        let track_gain = db_to_linear_f64(track.gain_db);
        let (t_pan_l, t_pan_r) = linear_stereo_pan_gains(track.pan);
        let apply_ducking = assigned == StemRole::Bgm && !ducking_windows.is_empty();

        for clip in &track.clips {
            if clip.gain_db <= DEFAULT_FADER_CUTOFF_DB {
                continue;
            }
            let Some(pcm) = clip_pcm_map.get(&clip.clip_id) else {
                continue;
            };
            if pcm.sample_rate_hz != sample_rate_hz {
                return Err(AudioDspError::InvalidConfig(format!(
                    "clip '{}' PCM sample rate ({}) does not match mix rate ({sample_rate_hz})",
                    clip.clip_id, pcm.sample_rate_hz
                )));
            }
            let clip_total_src_frames = pcm.frames() as u64;
            let source_in_frames = ms_to_frames_checked(clip.source_in_ms, sample_rate_hz)?;
            if source_in_frames >= clip_total_src_frames {
                continue;
            }
            let available_frames = clip_total_src_frames - source_in_frames;
            let requested_frames = match clip.duration_ms {
                Some(dur_ms) => ms_to_frames_checked(dur_ms, sample_rate_hz)?,
                None => available_frames,
            };
            let start_frame = ms_to_frames_checked(clip.start_ms, sample_rate_hz)?;
            if start_frame >= total_frames {
                continue;
            }
            let usable_frames = available_frames
                .min(requested_frames)
                .min(total_frames - start_frame);
            if usable_frames == 0 {
                continue;
            }

            let clip_gain = db_to_linear_f64(clip.gain_db);
            let (c_pan_l, c_pan_r) = linear_stereo_pan_gains(clip.pan);
            let combined_gain_l = track_gain * clip_gain * t_pan_l * c_pan_l;
            let combined_gain_r = track_gain * clip_gain * t_pan_r * c_pan_r;

            let fade_in_frames =
                ms_to_frames_checked(clip.fade_in_ms, sample_rate_hz)?.min(usable_frames);
            let fade_out_frames =
                ms_to_frames_checked(clip.fade_out_ms, sample_rate_hz)?.min(usable_frames);

            for offset in 0..usable_frames {
                let dst_frame = (start_frame + offset) as usize;
                let src_frame = (source_in_frames + offset) as usize;
                let raw_l = f64::from(pcm.samples[src_frame * 2]);
                let raw_r = f64::from(pcm.samples[src_frame * 2 + 1]);
                if !raw_l.is_finite() || !raw_r.is_finite() {
                    return Err(AudioDspError::InvalidConfig(format!(
                        "non-finite sample encountered in clip '{}'",
                        clip.clip_id
                    )));
                }
                let mut env = 1.0_f64;
                if fade_in_frames > 0 && offset < fade_in_frames {
                    env *= offset as f64 / fade_in_frames as f64;
                }
                if fade_out_frames > 0 {
                    let rem = usable_frames - 1 - offset;
                    if rem < fade_out_frames {
                        env *= rem as f64 / fade_out_frames as f64;
                    }
                }
                if apply_ducking {
                    let t_ms = dst_frame as f64 * 1_000.0 / f64::from(sample_rate_hz);
                    env *= evaluate_ducking_gain(ducking_windows, t_ms);
                }
                let l = out[dst_frame * 2] as f64 + raw_l * combined_gain_l * env;
                let r = out[dst_frame * 2 + 1] as f64 + raw_r * combined_gain_r * env;
                if !l.is_finite() || !r.is_finite() {
                    return Err(AudioDspError::ProcessingFailed(
                        "mix accumulator overflowed to non-finite value".to_string(),
                    ));
                }
                out[dst_frame * 2] = normalize_neg_zero_f32(l as f32);
                out[dst_frame * 2 + 1] = normalize_neg_zero_f32(r as f32);
            }
        }
    }

    Ok((out, active_track_count))
}

#[derive(Debug, Clone, Copy)]
struct BiquadState {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl BiquadState {
    fn new(b0: f64, b1: f64, b2: f64, a1: f64, a2: f64) -> Self {
        Self {
            b0,
            b1,
            b2,
            a1,
            a2,
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1
            - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

/// Sample-rate adaptive ITU-R BS.1770-4 K-Weighting biquad cascade (pre-filter shelf + RLB high-pass).
fn build_k_weighting_filters(sample_rate_hz: u32) -> (BiquadState, BiquadState) {
    let fs = f64::from(sample_rate_hz);

    // Stage 1: Acoustic head-modeling high-shelf pre-filter
    let f0_shelf = 1681.974450955533_f64;
    let gain_db = 3.999843853973347_f64;
    let q_shelf = 0.7071752369554196_f64;
    let k_s = (PI * f0_shelf / fs).tan();
    let vh = 10.0_f64.powf(gain_db / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0_s = 1.0 + k_s / q_shelf + k_s * k_s;
    let shelf = BiquadState::new(
        (vh + vb * k_s / q_shelf + k_s * k_s) / a0_s,
        2.0 * (k_s * k_s - vh) / a0_s,
        (vh - vb * k_s / q_shelf + k_s * k_s) / a0_s,
        2.0 * (k_s * k_s - 1.0) / a0_s,
        (1.0 - k_s / q_shelf + k_s * k_s) / a0_s,
    );

    // Stage 2: RLB weighting high-pass filter
    let f0_hp = 38.13547087602444_f64;
    let q_hp = 0.5003270373238773_f64;
    let k_h = (PI * f0_hp / fs).tan();
    let a0_h = 1.0 + k_h / q_hp + k_h * k_h;
    let rlb = BiquadState::new(
        1.0 / a0_h,
        -2.0 / a0_h,
        1.0 / a0_h,
        2.0 * (k_h * k_h - 1.0) / a0_h,
        (1.0 - k_h / q_hp + k_h * k_h) / a0_h,
    );

    (shelf, rlb)
}

/// Generates 4-phase windowed-sinc FIR taps (12 taps per phase) normalized to unity DC gain.
fn build_4x_oversample_polyphase_taps() -> [[f64; 12]; 4] {
    const TAPS_PER_PHASE: usize = 12;
    const HALF: f64 = (TAPS_PER_PHASE as f64 - 1.0) * 0.5;
    let mut phases = [[0.0_f64; TAPS_PER_PHASE]; 4];
    for (p, phase_taps) in phases.iter_mut().enumerate() {
        if p == 0 {
            phase_taps[TAPS_PER_PHASE / 2 - 1] = 1.0;
            continue;
        }
        let frac = p as f64 / 4.0;
        let mut sum = 0.0_f64;
        for (k, tap) in phase_taps.iter_mut().enumerate() {
            let x = (k as f64 - HALF) - (frac - 0.5);
            let sinc = if x.abs() < 1e-12 {
                1.0
            } else {
                (PI * x).sin() / (PI * x)
            };
            // Blackman window over the 12-tap support for low sidelobe ripple.
            let n = (k as f64 + (1.0 - frac)) / (TAPS_PER_PHASE as f64);
            let window = 0.42 - 0.5 * (2.0 * PI * n).cos() + 0.08 * (4.0 * PI * n).cos();
            let v = sinc * window;
            *tap = v;
            sum += v;
        }
        if sum.abs() > 1e-12 {
            for tap in phase_taps.iter_mut() {
                *tap /= sum;
            }
        }
    }
    phases
}

/// Computes maximum 4x oversampled inter-sample peak across stereo interleaved samples.
pub fn measure_true_peak_4x_linear(samples: &[f32]) -> Result<f64, AudioDspError> {
    if !samples.len().is_multiple_of(2) {
        return Err(AudioDspError::InvalidConfig(
            "stereo PCM sample count must be even".to_string(),
        ));
    }
    let frames = samples.len() / 2;
    if frames == 0 {
        return Ok(0.0);
    }
    let phases = build_4x_oversample_polyphase_taps();
    const TAPS: usize = 12;
    const CENTER: isize = (TAPS as isize / 2) - 1;

    let mut max_peak = 0.0_f64;
    for ch in 0..2 {
        for n in 0..frames {
            let raw = f64::from(samples[n * 2 + ch]);
            if !raw.is_finite() {
                return Err(AudioDspError::InvalidConfig(format!(
                    "non-finite sample at frame {n} channel {ch}"
                )));
            }
            let abs_raw = raw.abs();
            if abs_raw > max_peak {
                max_peak = abs_raw;
            }
            for phase in phases.iter().skip(1) {
                let mut acc = 0.0_f64;
                for (k, &coef) in phase.iter().enumerate() {
                    let src_idx = n as isize + (k as isize - CENTER);
                    if src_idx >= 0 && (src_idx as usize) < frames {
                        acc += f64::from(samples[(src_idx as usize) * 2 + ch]) * coef;
                    }
                }
                let abs_acc = acc.abs();
                if abs_acc > max_peak {
                    max_peak = abs_acc;
                }
            }
        }
    }
    Ok(normalize_neg_zero_f64(max_peak))
}

/// Measures sample-rate adaptive ITU-R BS.1770-4 stereo integrated LUFS (`z_L + z_R`),
/// ungated K-weighted RMS, sample peak dBFS, and 4x oversampled true peak dBTP.
pub fn measure_stereo_loudness(
    samples: &[f32],
    sample_rate_hz: u32,
) -> Result<LoudnessMeasurement, AudioDspError> {
    validate_sample_rate(sample_rate_hz)?;
    if !samples.len().is_multiple_of(2) {
        return Err(AudioDspError::InvalidConfig(
            "stereo PCM sample count must be even".to_string(),
        ));
    }
    let frames = samples.len() / 2;
    if frames == 0 {
        return Ok(LoudnessMeasurement {
            integrated_lufs: None,
            ungated_k_rms_db: None,
            sample_peak_dbfs: None,
            true_peak_dbtp: None,
            sample_peak_linear: 0.0,
            true_peak_linear: 0.0,
            gated_block_count: 0,
            is_silent: true,
            is_short_ungated: false,
        });
    }

    let (mut l_shelf, mut l_rlb) = build_k_weighting_filters(sample_rate_hz);
    let (mut r_shelf, mut r_rlb) = build_k_weighting_filters(sample_rate_hz);

    let mut sample_peak = 0.0_f64;
    let mut k_sq_l = vec![0.0_f64; frames];
    let mut k_sq_r = vec![0.0_f64; frames];
    let mut total_k_sum = 0.0_f64;

    for i in 0..frames {
        let sl = f64::from(samples[i * 2]);
        let sr = f64::from(samples[i * 2 + 1]);
        if !sl.is_finite() || !sr.is_finite() {
            return Err(AudioDspError::InvalidConfig(format!(
                "non-finite sample at frame {i}"
            )));
        }
        sample_peak = sample_peak.max(sl.abs()).max(sr.abs());
        let yl = l_rlb.process(l_shelf.process(sl));
        let yr = r_rlb.process(r_shelf.process(sr));
        let sql = yl * yl;
        let sqr = yr * yr;
        k_sq_l[i] = sql;
        k_sq_r[i] = sqr;
        total_k_sum += sql + sqr;
    }

    let true_peak_linear = measure_true_peak_4x_linear(samples)?;
    let ungated_mean_power = total_k_sum / frames as f64;
    let ungated_k_rms_db = if ungated_mean_power > 0.0 && ungated_mean_power.is_finite() {
        Some(normalize_neg_zero_f64(
            -0.691 + 10.0 * ungated_mean_power.log10(),
        ))
    } else {
        None
    };

    let block_frames = ((f64::from(sample_rate_hz) * 0.4).round() as usize).max(1);
    let step_frames = ((f64::from(sample_rate_hz) * 0.1).round() as usize).max(1);

    if frames < block_frames {
        let is_digital_silence = sample_peak <= DEFAULT_SILENCE_PEAK_THRESHOLD;
        return Ok(LoudnessMeasurement {
            integrated_lufs: None,
            ungated_k_rms_db: if is_digital_silence {
                None
            } else {
                ungated_k_rms_db
            },
            sample_peak_dbfs: linear_to_db_opt(sample_peak),
            true_peak_dbtp: linear_to_db_opt(true_peak_linear),
            sample_peak_linear: normalize_neg_zero_f64(sample_peak),
            true_peak_linear,
            gated_block_count: 0,
            is_silent: is_digital_silence,
            is_short_ungated: !is_digital_silence,
        });
    }

    // Prefix sums for O(N) sliding 400 ms block mean-square power calculation.
    let mut prefix_l = Vec::with_capacity(frames + 1);
    let mut prefix_r = Vec::with_capacity(frames + 1);
    prefix_l.push(0.0_f64);
    prefix_r.push(0.0_f64);
    for i in 0..frames {
        prefix_l.push(prefix_l[i] + k_sq_l[i]);
        prefix_r.push(prefix_r[i] + k_sq_r[i]);
    }

    let mut block_powers = Vec::new();
    let mut start = 0usize;
    while start + block_frames <= frames {
        let end = start + block_frames;
        let z_l = (prefix_l[end] - prefix_l[start]) / block_frames as f64;
        let z_r = (prefix_r[end] - prefix_r[start]) / block_frames as f64;
        let z_sum = z_l + z_r;
        let block_lufs = if z_sum > 0.0 && z_sum.is_finite() {
            -0.691 + 10.0 * z_sum.log10()
        } else {
            f64::NEG_INFINITY
        };
        if block_lufs > -70.0 {
            block_powers.push(z_sum);
        }
        start += step_frames;
    }

    if block_powers.is_empty() {
        return Ok(LoudnessMeasurement {
            integrated_lufs: None,
            ungated_k_rms_db,
            sample_peak_dbfs: linear_to_db_opt(sample_peak),
            true_peak_dbtp: linear_to_db_opt(true_peak_linear),
            sample_peak_linear: normalize_neg_zero_f64(sample_peak),
            true_peak_linear,
            gated_block_count: 0,
            is_silent: true,
            is_short_ungated: false,
        });
    }

    let abs_mean_power = block_powers.iter().sum::<f64>() / block_powers.len() as f64;
    let relative_threshold_lufs = (-0.691 + 10.0 * abs_mean_power.log10()) - 10.0;
    let rel_blocks: Vec<f64> = block_powers
        .into_iter()
        .filter(|&z| (-0.691 + 10.0 * z.log10()) > relative_threshold_lufs)
        .collect();

    if rel_blocks.is_empty() {
        return Ok(LoudnessMeasurement {
            integrated_lufs: None,
            ungated_k_rms_db,
            sample_peak_dbfs: linear_to_db_opt(sample_peak),
            true_peak_dbtp: linear_to_db_opt(true_peak_linear),
            sample_peak_linear: normalize_neg_zero_f64(sample_peak),
            true_peak_linear,
            gated_block_count: 0,
            is_silent: true,
            is_short_ungated: false,
        });
    }

    let final_mean_power = rel_blocks.iter().sum::<f64>() / rel_blocks.len() as f64;
    let integrated_lufs = normalize_neg_zero_f64(-0.691 + 10.0 * final_mean_power.log10());

    Ok(LoudnessMeasurement {
        integrated_lufs: integrated_lufs.is_finite().then_some(integrated_lufs),
        ungated_k_rms_db,
        sample_peak_dbfs: linear_to_db_opt(sample_peak),
        true_peak_dbtp: linear_to_db_opt(true_peak_linear),
        sample_peak_linear: normalize_neg_zero_f64(sample_peak),
        true_peak_linear,
        gated_block_count: rel_blocks.len(),
        is_silent: sample_peak <= DEFAULT_SILENCE_PEAK_THRESHOLD,
        is_short_ungated: false,
    })
}

/// Applies optional target-LUFS gain normalization and 4x true-peak ceiling limiting.
/// Reserves a tiny headroom margin matching `bit_depth` so quantized WAV readback stays `<= ceiling_dbtp`.
pub fn apply_lufs_and_true_peak_limiter(
    samples: &mut [f32],
    sample_rate_hz: u32,
    normalize_enabled: bool,
    target_lufs: f64,
    limiter_enabled: bool,
    ceiling_dbtp: f64,
    bit_depth: StemBitDepth,
) -> Result<f64, AudioDspError> {
    if !samples.len().is_multiple_of(2) {
        return Err(AudioDspError::InvalidConfig(
            "stereo PCM sample count must be even".to_string(),
        ));
    }
    let before = measure_stereo_loudness(samples, sample_rate_hz)?;
    let mut applied_gain_db = 0.0_f64;

    if normalize_enabled && !before.is_silent && !before.is_short_ungated {
        if let Some(current_lufs) = before.integrated_lufs {
            let delta = (target_lufs - current_lufs).clamp(-48.0, 48.0);
            if delta.is_finite() && delta.abs() > 1e-6 {
                let gain = db_to_linear_f64(delta);
                for s in samples.iter_mut() {
                    let v = f64::from(*s) * gain;
                    *s = normalize_neg_zero_f32(v as f32);
                }
                applied_gain_db = delta;
            }
        }
    }

    if limiter_enabled {
        let quant_margin_db = match bit_depth {
            StemBitDepth::Pcm16 => 0.02,
            StemBitDepth::Pcm24 => 0.002,
        };
        let target_ceiling_db = (ceiling_dbtp - quant_margin_db).min(ceiling_dbtp);
        let ceiling_lin = db_to_linear_f64(target_ceiling_db).min(1.0);

        for _ in 0..8 {
            let tp = measure_true_peak_4x_linear(samples)?;
            if tp <= ceiling_lin || tp <= 0.0 {
                break;
            }
            let atten = (ceiling_lin / tp) * 0.998;
            for s in samples.iter_mut() {
                let v = (f64::from(*s) * atten).clamp(-ceiling_lin, ceiling_lin);
                *s = normalize_neg_zero_f32(v as f32);
            }
            applied_gain_db += 20.0 * atten.log10();
        }
        // Final strict sample clamp + `-0.0` normalization.
        for s in samples.iter_mut() {
            let v = f64::from(*s).clamp(-ceiling_lin, ceiling_lin);
            *s = normalize_neg_zero_f32(v as f32);
        }
    } else {
        for s in samples.iter_mut() {
            if !s.is_finite() {
                return Err(AudioDspError::InvalidConfig(
                    "non-finite sample encountered during output normalization".to_string(),
                ));
            }
            *s = normalize_neg_zero_f32(*s);
        }
    }

    Ok(normalize_neg_zero_f64(applied_gain_db))
}

/// Encodes interleaved stereo `f32` PCM to 16-bit or 24-bit signed little-endian RIFF/WAVE bytes.
pub fn encode_wav_pcm(
    samples: &[f32],
    sample_rate_hz: u32,
    bit_depth: StemBitDepth,
) -> Result<Vec<u8>, AudioDspError> {
    validate_sample_rate(sample_rate_hz)?;
    if !samples.len().is_multiple_of(2) {
        return Err(AudioDspError::InvalidConfig(
            "stereo PCM sample count must be even".to_string(),
        ));
    }
    let frames = (samples.len() / 2) as u64;
    let data_bytes = check_riff_wav_byte_limit(frames, 2, bit_depth)?;
    let total_bytes = (44 + data_bytes) as usize;
    let channels: u16 = 2;
    let block_align = channels * (bit_depth.bytes_per_sample() as u16);
    let byte_rate = sample_rate_hz * u32::from(block_align);

    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((RIFF_HEADER_AFTER_RIFF_SIZE + data_bytes) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&WAVE_FORMAT_PCM.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate_hz.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bit_depth.bits().to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_bytes as u32).to_le_bytes());

    match bit_depth {
        StemBitDepth::Pcm16 => {
            for &s in samples {
                if !s.is_finite() {
                    return Err(AudioDspError::InvalidConfig(
                        "cannot encode non-finite PCM sample to WAV".to_string(),
                    ));
                }
                let clamped = f64::from(s).clamp(-1.0, 1.0);
                let q = if clamped >= 0.0 {
                    (clamped * 32_767.0).round()
                } else {
                    (clamped * 32_768.0).round()
                }
                .clamp(-32_768.0, 32_767.0) as i16;
                out.extend_from_slice(&q.to_le_bytes());
            }
        }
        StemBitDepth::Pcm24 => {
            for &s in samples {
                if !s.is_finite() {
                    return Err(AudioDspError::InvalidConfig(
                        "cannot encode non-finite PCM sample to WAV".to_string(),
                    ));
                }
                let clamped = f64::from(s).clamp(-1.0, 1.0);
                let q = if clamped >= 0.0 {
                    (clamped * 8_388_607.0).round()
                } else {
                    (clamped * 8_388_608.0).round()
                }
                .clamp(-8_388_608.0, 8_388_607.0) as i32;
                let bytes = q.to_le_bytes();
                out.extend_from_slice(&bytes[..3]);
            }
        }
    }

    Ok(out)
}

#[derive(Debug, Clone, Copy)]
struct ParsedWavFormat {
    sample_format: u16,
    channels: u16,
    sample_rate_hz: u32,
    block_align: u16,
    bits_per_sample: u16,
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// Strictly decodes a RIFF/WAVE file into interleaved stereo `f32` PCM (`L = R = x` for mono).
/// Skips unknown chunks (`bext`, `JUNK`, `LIST`, etc.) with odd-byte padding.
/// Supports PCM 16/24-bit, IEEE Float 32-bit, and matching `WAVE_FORMAT_EXTENSIBLE (0xFFFE)`.
pub fn decode_wav_pcm(
    bytes: &[u8],
    max_buffer_bytes: u64,
) -> Result<StereoPcmBuffer, AudioDspError> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(AudioDspError::InvalidConfig(
            "invalid WAV header: expected RIFF/WAVE container".to_string(),
        ));
    }
    let riff_size = read_u32_le(bytes, 4).unwrap_or(0) as u64;
    if riff_size + 8 > bytes.len() as u64 {
        return Err(AudioDspError::InvalidConfig(
            "truncated WAV file: RIFF size exceeds file length".to_string(),
        ));
    }
    let parse_end = ((riff_size + 8) as usize).min(bytes.len());
    let mut pos = 12usize;
    let mut fmt: Option<ParsedWavFormat> = None;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= parse_end {
        let chunk_id = &bytes[pos..pos + 4];
        let chunk_size = read_u32_le(bytes, pos + 4).unwrap_or(0) as usize;
        let payload_start = pos + 8;
        let Some(payload_end) = payload_start.checked_add(chunk_size) else {
            return Err(AudioDspError::InvalidConfig(
                "WAV chunk size overflow".to_string(),
            ));
        };
        if payload_end > parse_end {
            return Err(AudioDspError::InvalidConfig(
                "truncated WAV chunk payload".to_string(),
            ));
        }
        let payload = &bytes[payload_start..payload_end];

        if chunk_id == b"fmt " {
            if payload.len() < 16 {
                return Err(AudioDspError::InvalidConfig(
                    "WAV fmt chunk is shorter than 16 bytes".to_string(),
                ));
            }
            let raw_tag = read_u16_le(payload, 0).unwrap_or(0);
            let channels = read_u16_le(payload, 2).unwrap_or(0);
            let sample_rate_hz = read_u32_le(payload, 4).unwrap_or(0);
            let _byte_rate = read_u32_le(payload, 8).unwrap_or(0);
            let block_align = read_u16_le(payload, 12).unwrap_or(0);
            let bits_per_sample = read_u16_le(payload, 14).unwrap_or(0);

            let effective_format = if raw_tag == WAVE_FORMAT_EXTENSIBLE {
                if payload.len() < 40 {
                    return Err(AudioDspError::InvalidConfig(
                        "WAVE_FORMAT_EXTENSIBLE fmt chunk must be at least 40 bytes".to_string(),
                    ));
                }
                let subformat = &payload[24..40];
                if subformat == KSDATAFORMAT_SUBTYPE_PCM {
                    WAVE_FORMAT_PCM
                } else if subformat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {
                    WAVE_FORMAT_IEEE_FLOAT
                } else {
                    return Err(AudioDspError::InvalidConfig(
                        "unsupported WAVE_FORMAT_EXTENSIBLE subformat GUID".to_string(),
                    ));
                }
            } else {
                raw_tag
            };

            validate_sample_rate(sample_rate_hz)?;
            if channels != 1 && channels != 2 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "unsupported WAV channel count: {channels} (expected mono or stereo)"
                )));
            }
            let supported_bits = matches!(
                (effective_format, bits_per_sample),
                (WAVE_FORMAT_PCM, 16 | 24) | (WAVE_FORMAT_IEEE_FLOAT, 32)
            );
            if !supported_bits {
                return Err(AudioDspError::InvalidConfig(format!(
                    "unsupported WAV format/bit-depth combination: format={effective_format}, bits={bits_per_sample}"
                )));
            }
            let expected_align = channels * (bits_per_sample / 8);
            if block_align != expected_align {
                return Err(AudioDspError::InvalidConfig(format!(
                    "inconsistent WAV block_align: got {block_align}, expected {expected_align}"
                )));
            }
            fmt = Some(ParsedWavFormat {
                sample_format: effective_format,
                channels,
                sample_rate_hz,
                block_align,
                bits_per_sample,
            });
        } else if chunk_id == b"data" {
            data_slice = Some(payload);
        }

        // RIFF chunks are word-aligned (padded to even byte boundary).
        let pad = chunk_size & 1;
        pos = match payload_end.checked_add(pad) {
            Some(next) if next <= parse_end => next,
            _ => break,
        };
    }

    let fmt =
        fmt.ok_or_else(|| AudioDspError::InvalidConfig("WAV missing fmt chunk".to_string()))?;
    let data = data_slice
        .ok_or_else(|| AudioDspError::InvalidConfig("WAV missing data chunk".to_string()))?;

    let align = fmt.block_align as usize;
    if align == 0 || !data.len().is_multiple_of(align) {
        return Err(AudioDspError::InvalidConfig(
            "WAV data chunk size is not aligned to block_align".to_string(),
        ));
    }
    let frames = data.len() / align;
    check_pcm_buffer_budget(frames as u64, max_buffer_bytes)?;

    let bytes_per_sample = (fmt.bits_per_sample / 8) as usize;
    let ch_count = fmt.channels as usize;
    let mut out = Vec::with_capacity(frames * 2);

    for f in 0..frames {
        let frame_base = f * align;
        let decode_one = |ch: usize| -> Result<f32, AudioDspError> {
            let off = frame_base + ch * bytes_per_sample;
            let val = match (fmt.sample_format, fmt.bits_per_sample) {
                (WAVE_FORMAT_PCM, 16) => {
                    let raw = i16::from_le_bytes([data[off], data[off + 1]]);
                    if raw >= 0 {
                        f32::from(raw) / 32_767.0
                    } else {
                        f32::from(raw) / 32_768.0
                    }
                }
                (WAVE_FORMAT_PCM, 24) => {
                    let b0 = data[off] as i32;
                    let b1 = data[off + 1] as i32;
                    let b2 = data[off + 2] as i8 as i32; // Sign-extend top byte
                    let raw = (b2 << 16) | (b1 << 8) | b0;
                    if raw >= 0 {
                        raw as f32 / 8_388_607.0
                    } else {
                        raw as f32 / 8_388_608.0
                    }
                }
                (WAVE_FORMAT_IEEE_FLOAT, 32) => {
                    let raw = f32::from_le_bytes([
                        data[off],
                        data[off + 1],
                        data[off + 2],
                        data[off + 3],
                    ]);
                    if !raw.is_finite() {
                        return Err(AudioDspError::InvalidConfig(format!(
                            "WAV contains non-finite float sample at frame {f}"
                        )));
                    }
                    raw
                }
                _ => {
                    return Err(AudioDspError::InvalidConfig(
                        "unsupported WAV sample encoding".to_string(),
                    ));
                }
            };
            Ok(normalize_neg_zero_f32(val))
        };

        let left = decode_one(0)?;
        let right = if ch_count == 2 {
            decode_one(1)?
        } else {
            // Dual-mono center expansion matching DAW/FFmpeg default pan law.
            left
        };
        out.push(left);
        out.push(right);
    }

    Ok(StereoPcmBuffer {
        sample_rate_hz: fmt.sample_rate_hz,
        samples: out,
    })
}

fn is_path_delimiter(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '"' | '\''
                | ','
                | ')'
                | ']'
                | ';'
                | '|'
                | '<'
                | '>'
                | '、'
                | '。'
                | '）'
                | '」'
                | '』'
                | '】'
                | '（'
                | '「'
                | '『'
                | '【'
        )
}

fn find_ascii_case_insensitive_from(
    haystack: &str,
    needle_lower: &str,
    from: usize,
) -> Option<usize> {
    let h_bytes = haystack.as_bytes();
    let n_bytes = needle_lower.as_bytes();
    if n_bytes.is_empty() || from >= h_bytes.len() || h_bytes.len() - from < n_bytes.len() {
        return None;
    }
    let end_limit = h_bytes.len() - n_bytes.len();
    let mut i = from;
    while i <= end_limit {
        if haystack.is_char_boundary(i)
            && h_bytes[i..i + n_bytes.len()].eq_ignore_ascii_case(n_bytes)
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn redact_prefix_case_insensitive(s: &mut String, prefix_lower: &str) {
    let mut search_from = 0usize;
    while let Some(idx) = find_ascii_case_insensitive_from(s, prefix_lower, search_from) {
        let end = s[idx..]
            .find(is_path_delimiter)
            .map(|rel| idx + rel)
            .unwrap_or(s.len());
        s.replace_range(idx..end, "[REDACTED_PATH]");
        search_from = idx + "[REDACTED_PATH]".len();
    }
}

/// Redacts Unix, macOS, Windows drive, UNC, `~/`, and `file://` (including case-insensitive
/// and percent-encoded variants) absolute paths while preserving surrounding Japanese prose.
pub fn redact_local_paths(text: &str) -> String {
    let mut s = text.to_string();
    for marker in ["file://", "file%3a%2f%2f"] {
        redact_prefix_case_insensitive(&mut s, marker);
    }
    for prefix in [
        "/users/",
        "/home/",
        "/tmp/",
        "/var/",
        "/private/",
        "/volumes/",
        "~/",
    ] {
        redact_prefix_case_insensitive(&mut s, prefix);
    }
    // Windows UNC paths (\\server\share\...)
    let mut unc_from = 0usize;
    while let Some(rel) = s[unc_from..].find("\\\\") {
        let idx = unc_from + rel;
        let end = s[idx..]
            .find(is_path_delimiter)
            .map(|r| idx + r)
            .unwrap_or(s.len());
        s.replace_range(idx..end, "[REDACTED_PATH]");
        unc_from = idx + "[REDACTED_PATH]".len();
    }
    // Windows drive paths (e.g. C:\... or C:/...)
    let mut scan = 0usize;
    while scan + 3 <= s.len() {
        let slice = &s[scan..];
        let mut chars = slice.char_indices();
        let Some((_, c0)) = chars.next() else {
            break;
        };
        let Some((_, c1)) = chars.next() else {
            break;
        };
        let Some((_, c2)) = chars.next() else {
            break;
        };
        let is_drive_start = c0.is_ascii_alphabetic()
            && c1 == ':'
            && (c2 == '\\' || c2 == '/')
            && (scan == 0
                || s[..scan]
                    .chars()
                    .last()
                    .is_some_and(|prev| !prev.is_ascii_alphanumeric()));
        if is_drive_start {
            let end = s[scan..]
                .find(is_path_delimiter)
                .map(|rel| scan + rel)
                .unwrap_or(s.len());
            s.replace_range(scan..end, "[REDACTED_PATH]");
            scan += "[REDACTED_PATH]".len();
        } else {
            scan += c0.len_utf8();
        }
    }
    s
}

fn is_csv_formula_lead(ch: char) -> bool {
    matches!(
        ch,
        '=' | '+'
            | '-'
            | '@'
            | '\t'
            | '\r'
            | '\n'
            | '\u{FF1D}'
            | '\u{FF0B}'
            | '\u{FF0D}'
            | '\u{FF20}'
    )
}

/// Escapes a text CSV cell according to RFC 4180 and defends against formula injection
/// even after leading ASCII/Unicode whitespace or fullwidth formula prefixes.
pub fn sanitize_csv_cell(raw: &str) -> String {
    let redacted = redact_local_paths(raw);
    let first_non_ws = redacted
        .chars()
        .find(|c| !c.is_whitespace() && !c.is_control());
    let first_char = redacted.chars().next();
    let needs_prefix = first_char.is_some_and(is_csv_formula_lead)
        || first_non_ws.is_some_and(is_csv_formula_lead);
    let guarded = if needs_prefix {
        format!("'{redacted}")
    } else {
        redacted
    };
    if guarded.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", guarded.replace('"', "\"\""))
    } else {
        guarded
    }
}

/// Formats a verified finite numeric value for CSV numeric columns (empty when absent).
pub fn format_csv_number(val: Option<f64>, decimals: usize) -> String {
    match val {
        Some(v) if v.is_finite() => format!("{:.*}", decimals, normalize_neg_zero_f64(v)),
        _ => String::new(),
    }
}

/// Neutralizes Markdown cell delimiters, HTML tags, control chars, and dangerous URI schemes.
pub fn sanitize_markdown_cell(raw: &str) -> String {
    let redacted = redact_local_paths(raw);
    let flattened: String = redacted
        .chars()
        .map(|c| {
            if c == '\r' || c == '\n' || c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = neutralize_dangerous_schemes(&flattened);
    collapsed
        .replace('\\', "\\\\")
        .replace('|', "\\|")
        .replace('`', "\\`")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn neutralize_dangerous_schemes(input: &str) -> String {
    // Normalize whitespace, control chars, fullwidth colons, and common HTML colon entities
    // so CommonMark/GFM link-destination decoding cannot resurrect `javascript:`/`data:`/`vbscript:`.
    let normalized = input
        .to_ascii_lowercase()
        .replace("&#58;", ":")
        .replace("&#058;", ":")
        .replace("&#x3a;", ":")
        .replace("&#x03a;", ":")
        .replace("&colon;", ":")
        .replace('：', ":");
    let compacted: String = normalized
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .collect();
    if ["javascript:", "data:", "vbscript:"]
        .iter()
        .any(|scheme| compacted.contains(scheme))
    {
        let neutered = normalized
            .replace("javascript", "js_blocked")
            .replace("vbscript", "vbs_blocked")
            .replace(':', "_")
            .replace('[', "\\[")
            .replace(']', "\\]")
            .replace('(', "\\(")
            .replace(')', "\\)");
        format!("[blocked-scheme] {neutered}")
    } else {
        input.to_string()
    }
}

/// Returns a path-redacted copy of `StemCheckSheet` safe for external delivery.
pub fn redact_checksheet_for_export(sheet: &StemCheckSheet) -> StemCheckSheet {
    let mut clean = sheet.clone();
    clean.project_name = redact_local_paths(&clean.project_name);
    clean.global_warnings = clean
        .global_warnings
        .iter()
        .map(|w| redact_local_paths(w))
        .collect();
    for cls in &mut clean.classifications {
        cls.track_id = redact_local_paths(&cls.track_id);
        cls.track_name = redact_local_paths(&cls.track_name);
        cls.warnings = cls.warnings.iter().map(|w| redact_local_paths(w)).collect();
    }
    for stem in &mut clean.stems {
        stem.file_name = redact_local_paths(&stem.file_name);
        stem.warnings = stem
            .warnings
            .iter()
            .map(|w| redact_local_paths(w))
            .collect();
        stem.failure_reasons = stem
            .failure_reasons
            .iter()
            .map(|r| redact_local_paths(r))
            .collect();
        // Guarantee strict RFC 8259 finiteness for JSON serialization.
        stem.pre_quant_lufs = stem.pre_quant_lufs.filter(|v| v.is_finite());
        stem.pre_quant_true_peak_dbtp = stem.pre_quant_true_peak_dbtp.filter(|v| v.is_finite());
        stem.post_quant_lufs = stem.post_quant_lufs.filter(|v| v.is_finite());
        stem.post_quant_ungated_k_rms_db =
            stem.post_quant_ungated_k_rms_db.filter(|v| v.is_finite());
        stem.post_quant_sample_peak_dbfs =
            stem.post_quant_sample_peak_dbfs.filter(|v| v.is_finite());
        stem.post_quant_true_peak_dbtp = stem.post_quant_true_peak_dbtp.filter(|v| v.is_finite());
        stem.target_lufs = stem.target_lufs.filter(|v| v.is_finite());
        stem.lufs_delta_db = stem.lufs_delta_db.filter(|v| v.is_finite());
        stem.ceiling_dbtp = stem.ceiling_dbtp.filter(|v| v.is_finite());
    }
    clean.me_mix_linear_sum_diff = clean.me_mix_linear_sum_diff.filter(|v| v.is_finite());
    clean.full_mix_linear_sum_diff = clean.full_mix_linear_sum_diff.filter(|v| v.is_finite());
    clean
}

/// Renders strict RFC 8259 JSON delivery check sheet (no NaN/Infinity, all local paths redacted).
pub fn render_checksheet_json(sheet: &StemCheckSheet) -> Result<String, AudioDspError> {
    let clean = redact_checksheet_for_export(sheet);
    serde_json::to_string_pretty(&clean).map_err(|err| {
        AudioDspError::ProcessingFailed(format!("failed to serialize stem check sheet JSON: {err}"))
    })
}

/// Renders UTF-8 BOM CSV delivery check sheet with RFC 4180 & formula-injection defenses.
pub fn render_checksheet_csv(sheet: &StemCheckSheet) -> String {
    let clean = redact_checksheet_for_export(sheet);
    let mut out = String::from("\u{FEFF}");
    out.push_str("role,file_name,sample_rate_hz,bit_depth,frames,duration_sec,active_tracks,post_quant_lufs,target_lufs,lufs_delta_db,lufs_pass,post_quant_sample_peak_dbfs,post_quant_true_peak_dbtp,ceiling_dbtp,ceiling_pass,leakage_max_abs,is_silent,is_short_ungated,pass,warnings,failure_reasons\r\n");
    for stem in &clean.stems {
        let mut combined_warnings = stem.warnings.clone();
        for w in &clean.global_warnings {
            combined_warnings.push(w.clone());
        }
        for cls in &clean.classifications {
            let applies = match stem.role {
                StemRole::FullMix => true,
                StemRole::MeMix => cls.role != StemRole::Dialogue,
                specific => cls.role == specific,
            };
            if applies {
                for w in &cls.warnings {
                    combined_warnings.push(w.clone());
                }
            }
        }
        let cols = [
            sanitize_csv_cell(stem.role.slug()),
            sanitize_csv_cell(&stem.file_name),
            stem.sample_rate_hz.to_string(),
            stem.bit_depth.to_string(),
            stem.frames.to_string(),
            format_csv_number(Some(stem.duration_sec), 3),
            stem.active_track_count.to_string(),
            format_csv_number(stem.post_quant_lufs, 2),
            format_csv_number(stem.target_lufs, 2),
            format_csv_number(stem.lufs_delta_db, 2),
            stem.lufs_pass.to_string(),
            format_csv_number(stem.post_quant_sample_peak_dbfs, 2),
            format_csv_number(stem.post_quant_true_peak_dbtp, 2),
            format_csv_number(stem.ceiling_dbtp, 2),
            stem.ceiling_pass.to_string(),
            format_csv_number(Some(stem.leakage_max_abs), 6),
            stem.is_silent.to_string(),
            stem.is_short_ungated.to_string(),
            stem.pass.to_string(),
            sanitize_csv_cell(&combined_warnings.join("; ")),
            sanitize_csv_cell(&stem.failure_reasons.join("; ")),
        ];
        out.push_str(&cols.join(","));
        out.push_str("\r\n");
    }
    out
}

/// Renders Markdown delivery check sheet with delimiter/HTML/control/scheme escaping.
pub fn render_checksheet_markdown(sheet: &StemCheckSheet) -> String {
    let clean = redact_checksheet_for_export(sheet);
    let mut out = String::new();
    out.push_str(&format!(
        "# 音声ステム納品チェックシート: {}\n\n",
        sanitize_markdown_cell(&clean.project_name)
    ));
    out.push_str(&format!(
        "- 総合判定: {}\n- サンプルレート: {} Hz\n- ビット深度: {} bit\n- 尺: {:.3} 秒 ({} frames)\n\n",
        if clean.overall_pass { "PASS" } else { "FAIL" },
        clean.sample_rate_hz,
        clean.bit_depth,
        clean.duration_sec,
        clean.total_frames
    ));
    if !clean.global_warnings.is_empty() {
        out.push_str("## 全体警告\n\n");
        for w in &clean.global_warnings {
            out.push_str(&format!("- {}\n", sanitize_markdown_cell(w)));
        }
        out.push('\n');
    }
    let classification_warnings: Vec<&str> = clean
        .classifications
        .iter()
        .flat_map(|c| c.warnings.iter().map(String::as_str))
        .collect();
    if !classification_warnings.is_empty() {
        out.push_str("## 分類警告\n\n");
        for w in classification_warnings {
            out.push_str(&format!("- {}\n", sanitize_markdown_cell(w)));
        }
        out.push('\n');
    }
    out.push_str(
        "| 役割 | ファイル名 | LUFS | 目標 | 差分 | dBTP | 上限 | 漏れ | 無音 | 判定 | 備考 |\n",
    );
    out.push_str(
        "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | :--- |\n",
    );
    for stem in &clean.stems {
        let fmt_opt = |v: Option<f64>| {
            v.filter(|x| x.is_finite())
                .map(|x| format!("{x:.2}"))
                .unwrap_or_else(|| "N/A".to_string())
        };
        let mut notes = stem.warnings.clone();
        notes.extend(stem.failure_reasons.clone());
        let notes_str = sanitize_markdown_cell(&notes.join(" / "));
        out.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} | {} | {:.6} | {} | {} | {} |\n",
            sanitize_markdown_cell(stem.role.slug()),
            sanitize_markdown_cell(&stem.file_name),
            fmt_opt(stem.post_quant_lufs),
            fmt_opt(stem.target_lufs),
            fmt_opt(stem.lufs_delta_db),
            fmt_opt(stem.post_quant_true_peak_dbtp),
            fmt_opt(stem.ceiling_dbtp),
            stem.leakage_max_abs,
            if stem.is_silent { "yes" } else { "no" },
            if stem.pass { "PASS" } else { "FAIL" },
            notes_str
        ));
    }
    out
}
