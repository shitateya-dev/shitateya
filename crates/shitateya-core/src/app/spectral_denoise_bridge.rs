//! Composition Root bridge for pure-Rust broadcast voice restoration.
//!
//! Decodes and encodes multi-channel (1..=8ch) RIFF/WAVE files in 16-bit PCM,
//! 24-bit PCM, or 32-bit IEEE float (including `WAVE_FORMAT_EXTENSIBLE`) without
//! forcing mono-to-stereo expansion, enforces bounded pre-read sizing, strict
//! path/symlink safety, exclusive temporary staging, and atomic replacement on
//! top of `spectral_denoise::{estimate_noise_profile, restore_voice_pcm}`.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::app::CoreError;
use crate::features::audio_dsp::domain::{
    estimate_noise_profile, normalize_neg_zero_f32, normalize_neg_zero_f64, restore_voice_pcm,
    AudioDspError, VoiceRestorationConfig, MAX_RESTORE_CHANNELS, MAX_RESTORE_SAMPLES,
    MAX_SAMPLE_RATE_HZ, MIN_SAMPLE_RATE_HZ, RIFF_HEADER_AFTER_RIFF_SIZE, RIFF_MAX_DATA_BYTES,
    RIFF_MAX_FILE_BYTES,
};

const WAVE_FORMAT_PCM: u16 = 1;
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
const KSDATAFORMAT_SUBTYPE_PCM: [u8; 16] = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: [u8; 16] = [
    0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

const WAV_METADATA_SLACK_BYTES: u64 = 64 * 1024 * 1024;
const RAW_MAX_RESTORE_WAV_FILE_BYTES: u64 =
    (MAX_RESTORE_SAMPLES as u64) * 4 + WAV_METADATA_SLACK_BYTES;
/// Pre-read file-size ceiling matching `MAX_RESTORE_SAMPLES` float32 samples plus metadata slack.
pub const MAX_RESTORE_WAV_FILE_BYTES: u64 = if RAW_MAX_RESTORE_WAV_FILE_BYTES < RIFF_MAX_FILE_BYTES
{
    RAW_MAX_RESTORE_WAV_FILE_BYTES
} else {
    RIFF_MAX_FILE_BYTES
};

static TEMP_RESTORE_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;

/// Bit depth / sample encoding format for restored WAV output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestoreWavBitDepth {
    Pcm16,
    Pcm24,
    Float32,
}

impl RestoreWavBitDepth {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pcm16 => "pcm16",
            Self::Pcm24 => "pcm24",
            Self::Float32 => "float32",
        }
    }

    pub fn bytes_per_sample(self) -> usize {
        match self {
            Self::Pcm16 => 2,
            Self::Pcm24 => 3,
            Self::Float32 => 4,
        }
    }

    pub fn bits_per_sample(self) -> u16 {
        match self {
            Self::Pcm16 => 16,
            Self::Pcm24 => 24,
            Self::Float32 => 32,
        }
    }

    pub fn format_tag(self) -> u16 {
        match self {
            Self::Pcm16 | Self::Pcm24 => WAVE_FORMAT_PCM,
            Self::Float32 => WAVE_FORMAT_IEEE_FLOAT,
        }
    }

    /// Parses canonical bit depth tokens (`16`, `pcm16`, `24`, `pcm24`, `32`, `float32`).
    pub fn parse_strict(raw: &str) -> Result<Self, AudioDspError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "16" | "pcm16" => Ok(Self::Pcm16),
            "24" | "pcm24" => Ok(Self::Pcm24),
            "32" | "float32" => Ok(Self::Float32),
            other => Err(AudioDspError::InvalidConfig(format!(
                "非対応の出力ビット深度 '{other}' です（pcm16/16, pcm24/24, float32/32 のいずれかを指定してください）。"
            ))),
        }
    }
}

/// Request payload for end-to-end WAV voice restoration.
#[derive(Debug, Clone)]
pub struct RestoreVoiceAudioFileRequest {
    pub input_path: PathBuf,
    pub output_path: PathBuf,
    pub config: VoiceRestorationConfig,
    pub noise_profile_start_sec: Option<f64>,
    pub noise_profile_end_sec: Option<f64>,
    pub output_bit_depth: Option<RestoreWavBitDepth>,
    pub overwrite: bool,
}

/// Quantitative report returned after successful voice restoration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RestoreVoiceAudioFileReport {
    pub output_path: String,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub frames: u32,
    pub output_bit_depth: String,
    pub processed_stft_frames: u32,
    pub used_auto_noise_profile: bool,
    pub noise_profile_frames: u32,
    pub applied_hum_harmonics_hz: Vec<f64>,
    pub max_de_plosive_reduction_db: f64,
    pub max_de_esser_reduction_db: f64,
    pub input_rms_db: f64,
    pub output_rms_db: f64,
    pub peak_db: f64,
}

struct DecodedWavMultiChannel {
    sample_rate_hz: u32,
    channels: usize,
    bit_depth: RestoreWavBitDepth,
    samples: Vec<f32>,
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn invalid(msg: impl Into<String>) -> CoreError {
    CoreError::AudioDsp(AudioDspError::InvalidConfig(msg.into()))
}

fn processing(msg: impl Into<String>) -> CoreError {
    CoreError::AudioDsp(AudioDspError::ProcessingFailed(msg.into()))
}

fn is_wav_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn resolve_comparison_path(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    if let Ok(canon) = fs::canonicalize(&abs) {
        return canon;
    }
    if let (Some(parent), Some(file_name)) = (abs.parent(), abs.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            return canon_parent.join(file_name);
        }
    }
    normalize_lexical(&abs)
}

fn is_same_file_identity(input_path: &Path, output_path: &Path) -> bool {
    if resolve_comparison_path(input_path) == resolve_comparison_path(output_path) {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(mi), Ok(mo)) = (fs::metadata(input_path), fs::metadata(output_path)) {
            if mi.dev() == mo.dev() && mi.ino() == mo.ino() {
                return true;
            }
        }
    }
    false
}

fn validate_io_paths(
    input_path: &Path,
    output_path: &Path,
    overwrite: bool,
) -> Result<(), CoreError> {
    if input_path.as_os_str().is_empty() {
        return Err(invalid("入力音声パス（input_path）が空です。"));
    }
    if output_path.as_os_str().is_empty() {
        return Err(invalid("出力音声パス（output_path）が空です。"));
    }
    if !is_wav_extension(input_path) {
        return Err(invalid(format!(
            "入力ファイルは .wav 拡張子を指定してください: '{}'",
            input_path.display()
        )));
    }
    if !is_wav_extension(output_path) {
        return Err(invalid(format!(
            "出力ファイルは .wav 拡張子を指定してください: '{}'",
            output_path.display()
        )));
    }

    let input_meta = fs::metadata(input_path).map_err(|err| {
        invalid(format!(
            "入力音声ファイルが見つからないか読み取れません: '{}' ({err})",
            input_path.display()
        ))
    })?;
    if !input_meta.is_file() {
        return Err(invalid(format!(
            "入力音声パスが通常ファイルではありません: '{}'",
            input_path.display()
        )));
    }
    if input_meta.len() > MAX_RESTORE_WAV_FILE_BYTES {
        return Err(invalid(format!(
            "入力音声ファイルサイズ（{} bytes）が上限（{MAX_RESTORE_WAV_FILE_BYTES} bytes）を超えています。",
            input_meta.len()
        )));
    }

    let parent = match output_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let parent_meta = fs::metadata(parent).map_err(|err| {
        invalid(format!(
            "出力先ディレクトリが存在しません: '{}' ({err})",
            parent.display()
        ))
    })?;
    if !parent_meta.is_dir() {
        return Err(invalid(format!(
            "出力先の親パスがディレクトリではありません: '{}'",
            parent.display()
        )));
    }

    let out_sym_meta = fs::symlink_metadata(output_path).ok();
    let out_target_is_dir = fs::metadata(output_path)
        .map(|m| m.is_dir())
        .unwrap_or(false);
    if out_sym_meta.as_ref().is_some_and(|m| m.is_dir()) || out_target_is_dir {
        return Err(invalid(format!(
            "出力先パスがディレクトリです。WAV ファイルパスを指定してください: '{}'",
            output_path.display()
        )));
    }

    if is_same_file_identity(input_path, output_path) {
        return Err(invalid(
            "入力音声と同一のファイルへ上書き出力することはできません。別の出力パスを指定してください。",
        ));
    }

    // `symlink_metadata` catches regular files, valid file symlinks, and dangling symlinks.
    if out_sym_meta.is_some() && !overwrite {
        return Err(invalid(format!(
            "出力先ファイルまたはシンボリックリンクはすでに存在します（上書きする場合は overwrite/--overwrite を指定してください）: '{}'",
            output_path.display()
        )));
    }

    Ok(())
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    let s = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let s = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

#[derive(Debug, Clone, Copy)]
struct ParsedFmt {
    sample_rate_hz: u32,
    channels: usize,
    bit_depth: RestoreWavBitDepth,
    block_align: usize,
}

fn decode_wav_multichannel(bytes: &[u8]) -> Result<DecodedWavMultiChannel, CoreError> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(invalid(
            "無効な WAV ヘッダーです（RIFF/WAVE コンテナが必要です）。",
        ));
    }
    let riff_size = read_u32_le(bytes, 4).unwrap_or(0) as u64;
    if riff_size < 4 {
        return Err(invalid("破損した WAV ファイルです（RIFF サイズが不正）。"));
    }
    let total_declared = riff_size
        .checked_add(8)
        .ok_or_else(|| invalid("WAV RIFF サイズが桁あふれしています。"))?;
    if total_declared > bytes.len() as u64 {
        return Err(invalid(
            "切り詰められた WAV ファイルです（RIFF サイズがファイル長を超過）。",
        ));
    }
    let parse_end = total_declared as usize;
    let mut pos = 12usize;
    let mut fmt: Option<ParsedFmt> = None;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= parse_end {
        let chunk_id = &bytes[pos..pos + 4];
        let chunk_size = read_u32_le(bytes, pos + 4).unwrap_or(0) as usize;
        let payload_start = pos + 8;
        let payload_end = payload_start
            .checked_add(chunk_size)
            .ok_or_else(|| invalid("WAV チャンクサイズが桁あふれしています。"))?;
        if payload_end > parse_end {
            return Err(invalid("切り詰められた WAV チャンクペイロードです。"));
        }
        let payload = &bytes[payload_start..payload_end];

        if chunk_id == b"fmt " {
            if fmt.is_some() {
                return Err(invalid("WAV に複数の fmt チャンクが含まれています。"));
            }
            if payload.len() < 16 {
                return Err(invalid("WAV fmt チャンクが 16 バイト未満です。"));
            }
            let raw_tag = read_u16_le(payload, 0).unwrap_or(0);
            let channels = read_u16_le(payload, 2).unwrap_or(0) as usize;
            let sample_rate_hz = read_u32_le(payload, 4).unwrap_or(0);
            let block_align = read_u16_le(payload, 12).unwrap_or(0) as usize;
            let bits_per_sample = read_u16_le(payload, 14).unwrap_or(0);

            let effective_tag = if raw_tag == WAVE_FORMAT_EXTENSIBLE {
                if payload.len() < 40 {
                    return Err(invalid(
                        "WAVE_FORMAT_EXTENSIBLE fmt チャンクは 40 バイト以上必要です。",
                    ));
                }
                let valid_bits = read_u16_le(payload, 18).unwrap_or(0);
                if valid_bits != 0 && valid_bits != bits_per_sample {
                    return Err(invalid(format!(
                        "WAVE_FORMAT_EXTENSIBLE の valid_bits_per_sample ({valid_bits}) が bits_per_sample ({bits_per_sample}) と一致しません。"
                    )));
                }
                let subformat = &payload[24..40];
                if subformat == KSDATAFORMAT_SUBTYPE_PCM {
                    WAVE_FORMAT_PCM
                } else if subformat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {
                    WAVE_FORMAT_IEEE_FLOAT
                } else {
                    return Err(invalid(
                        "非対応の WAVE_FORMAT_EXTENSIBLE サブフォーマット GUID です。",
                    ));
                }
            } else {
                raw_tag
            };

            if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
                return Err(invalid(format!(
                    "非対応のサンプルレートです: {sample_rate_hz} Hz（{MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ} Hz）。"
                )));
            }
            if channels == 0 || channels > MAX_RESTORE_CHANNELS {
                return Err(invalid(format!(
                    "非対応のチャンネル数です: {channels}（1..={MAX_RESTORE_CHANNELS} チャンネル）。"
                )));
            }
            let bit_depth = match (effective_tag, bits_per_sample) {
                (WAVE_FORMAT_PCM, 16) => RestoreWavBitDepth::Pcm16,
                (WAVE_FORMAT_PCM, 24) => RestoreWavBitDepth::Pcm24,
                (WAVE_FORMAT_IEEE_FLOAT, 32) => RestoreWavBitDepth::Float32,
                _ => {
                    return Err(invalid(format!(
                        "非対応の WAV 形式・ビット深度です（format={effective_tag}, bits={bits_per_sample}）。"
                    )));
                }
            };
            let expected_align = channels * bit_depth.bytes_per_sample();
            if block_align != expected_align {
                return Err(invalid(format!(
                    "WAV block_align が不整合です（取得値 {block_align}, 期待値 {expected_align}）。"
                )));
            }
            fmt = Some(ParsedFmt {
                sample_rate_hz,
                channels,
                bit_depth,
                block_align,
            });
        } else if chunk_id == b"data" {
            if data_slice.is_some() {
                return Err(invalid("WAV に複数の data チャンクが含まれています。"));
            }
            data_slice = Some(payload);
        }

        // RIFF chunks are padded to an even byte boundary.
        let pad = chunk_size & 1;
        pos = match payload_end.checked_add(pad) {
            Some(next) if next <= parse_end => next,
            _ => break,
        };
    }

    let fmt = fmt.ok_or_else(|| invalid("WAV に fmt チャンクがありません。"))?;
    let data = data_slice.ok_or_else(|| invalid("WAV に data チャンクがありません。"))?;
    if data.is_empty() {
        return Err(invalid("WAV の data チャンクが空です。"));
    }
    if !data.len().is_multiple_of(fmt.block_align) {
        return Err(invalid(
            "WAV の data チャンク長が block_align の倍数ではありません。",
        ));
    }

    let frames = data.len() / fmt.block_align;
    let total_samples = frames
        .checked_mul(fmt.channels)
        .ok_or_else(|| invalid("WAV サンプル数が桁あふれしています。"))?;
    if total_samples == 0 || total_samples > MAX_RESTORE_SAMPLES {
        return Err(invalid(format!(
            "WAV サンプル数（{total_samples}）が上限（{MAX_RESTORE_SAMPLES}）を超えています。"
        )));
    }

    let bps = fmt.bit_depth.bytes_per_sample();
    let mut samples = Vec::with_capacity(total_samples);
    for idx in 0..total_samples {
        let off = idx * bps;
        let sample = match fmt.bit_depth {
            RestoreWavBitDepth::Pcm16 => {
                let raw = i16::from_le_bytes([data[off], data[off + 1]]);
                if raw >= 0 {
                    f32::from(raw) / 32_767.0
                } else {
                    f32::from(raw) / 32_768.0
                }
            }
            RestoreWavBitDepth::Pcm24 => {
                let b0 = data[off] as i32;
                let b1 = data[off + 1] as i32;
                let b2 = data[off + 2] as i8 as i32;
                let raw = (b2 << 16) | (b1 << 8) | b0;
                if raw >= 0 {
                    raw as f32 / 8_388_607.0
                } else {
                    raw as f32 / 8_388_608.0
                }
            }
            RestoreWavBitDepth::Float32 => {
                let raw =
                    f32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
                if !raw.is_finite() {
                    return Err(invalid(format!(
                        "WAV に非有限の浮動小数点サンプルが含まれています（sample index {idx}）。"
                    )));
                }
                raw
            }
        };
        samples.push(normalize_neg_zero_f32(sample));
    }

    Ok(DecodedWavMultiChannel {
        sample_rate_hz: fmt.sample_rate_hz,
        channels: fmt.channels,
        bit_depth: fmt.bit_depth,
        samples,
    })
}

fn encode_wav_multichannel(
    samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
    bit_depth: RestoreWavBitDepth,
) -> Result<Vec<u8>, CoreError> {
    if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
        return Err(invalid(format!(
            "非対応の出力サンプルレートです: {sample_rate_hz} Hz。"
        )));
    }
    if channels == 0 || channels > MAX_RESTORE_CHANNELS {
        return Err(invalid(format!(
            "非対応の出力チャンネル数です: {channels}。"
        )));
    }
    if samples.is_empty() || !samples.len().is_multiple_of(channels) {
        return Err(invalid("出力 PCM サンプル配列の長さが不正です。"));
    }

    let bps = bit_depth.bytes_per_sample();
    let data_bytes = (samples.len() as u64)
        .checked_mul(bps as u64)
        .ok_or_else(|| invalid("出力 WAV データサイズが桁あふれしています。"))?;
    if data_bytes > RIFF_MAX_DATA_BYTES {
        return Err(invalid(
            "出力 WAV ファイルが 4 GiB RIFF 上限を超えています。",
        ));
    }
    let pad_byte = data_bytes & 1;
    let riff_payload = RIFF_HEADER_AFTER_RIFF_SIZE
        .checked_add(data_bytes)
        .and_then(|v| v.checked_add(pad_byte))
        .ok_or_else(|| invalid("出力 WAV ファイルサイズが桁あふれしています。"))?;
    if riff_payload > RIFF_MAX_FILE_BYTES - 8 {
        return Err(invalid(
            "出力 WAV ファイルが 4 GiB RIFF 上限を超えています。",
        ));
    }
    let total_bytes = (44 + data_bytes + pad_byte) as usize;
    let ch_u16 = channels as u16;
    let block_align = ch_u16 * (bps as u16);
    let byte_rate = sample_rate_hz * u32::from(block_align);

    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(riff_payload as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&bit_depth.format_tag().to_le_bytes());
    out.extend_from_slice(&ch_u16.to_le_bytes());
    out.extend_from_slice(&sample_rate_hz.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bit_depth.bits_per_sample().to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_bytes as u32).to_le_bytes());

    match bit_depth {
        RestoreWavBitDepth::Pcm16 => {
            for &s in samples {
                if !s.is_finite() {
                    return Err(invalid("非有限の PCM サンプルは WAV へ書き出せません。"));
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
        RestoreWavBitDepth::Pcm24 => {
            for &s in samples {
                if !s.is_finite() {
                    return Err(invalid("非有限の PCM サンプルは WAV へ書き出せません。"));
                }
                let clamped = f64::from(s).clamp(-1.0, 1.0);
                let q = if clamped >= 0.0 {
                    (clamped * 8_388_607.0).round()
                } else {
                    (clamped * 8_388_608.0).round()
                }
                .clamp(-8_388_608.0, 8_388_607.0) as i32;
                let le = q.to_le_bytes();
                out.extend_from_slice(&le[..3]);
            }
        }
        RestoreWavBitDepth::Float32 => {
            for &s in samples {
                if !s.is_finite() {
                    return Err(invalid("非有限の PCM サンプルは WAV へ書き出せません。"));
                }
                out.extend_from_slice(&normalize_neg_zero_f32(s).to_le_bytes());
            }
        }
    }
    if pad_byte == 1 {
        out.push(0);
    }

    Ok(out)
}

fn validate_noise_window(
    samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
    fft_size: usize,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
) -> Result<Option<&[f32]>, CoreError> {
    match (start_sec, end_sec) {
        (None, None) => Ok(None),
        (Some(_), None) | (None, Some(_)) => Err(invalid(
            "ノイズ学習区間は noise_profile_start_sec と noise_profile_end_sec の両方を対で指定してください。",
        )),
        (Some(start), Some(end)) => {
            if !start.is_finite() || !end.is_finite() {
                return Err(invalid("ノイズ学習区間の秒数は有限の数値で指定してください。"));
            }
            if start < 0.0 {
                return Err(invalid(format!(
                    "noise_profile_start_sec ({start}) は 0.0 以上で指定してください。"
                )));
            }
            if end <= start {
                return Err(invalid(format!(
                    "noise_profile_end_sec ({end}) は noise_profile_start_sec ({start}) より大きい値を指定してください。"
                )));
            }
            let frames = samples.len() / channels;
            let sr = f64::from(sample_rate_hz);
            let duration_sec = frames as f64 / sr;
            if end > duration_sec + 1e-9 {
                return Err(invalid(format!(
                    "noise_profile_end_sec ({end:.6}s) が入力音声長 ({duration_sec:.6}s) を超えています。"
                )));
            }
            let start_frame = ((start * sr).round() as usize).min(frames);
            let end_frame = ((end * sr).round() as usize).min(frames);
            if end_frame <= start_frame {
                return Err(invalid("ノイズ学習区間に有効なサンプルがありません。"));
            }
            let window_frames = end_frame - start_frame;
            if window_frames < fft_size {
                return Err(invalid(format!(
                    "ノイズ学習区間が短すぎます（{window_frames} サンプル）。fft_size ({fft_size}) 以上の区間を指定してください。"
                )));
            }
            Ok(Some(&samples[start_frame * channels..end_frame * channels]))
        }
    }
}

fn reserve_temp_path(output: &Path) -> Result<TempFileGuard, CoreError> {
    let parent = match output.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = output
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("audio");
    let suffix = match output.extension().and_then(|e| e.to_str()) {
        Some(ext) if !ext.is_empty() => format!(".{ext}"),
        _ => String::new(),
    };
    let pid = std::process::id();

    for _ in 0..MAX_EXCLUSIVE_TMP_ATTEMPTS {
        let seq = TEMP_RESTORE_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}{suffix}"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => {
                drop(file);
                return Ok(TempFileGuard::new(candidate));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(processing(format!(
                    "一時ファイルの予約に失敗しました: '{}' ({err})",
                    candidate.display()
                )));
            }
        }
    }

    Err(processing(format!(
        "一時ファイルの予約試行上限を超過しました: '{}'",
        output.display()
    )))
}

fn write_atomic(output_path: &Path, bytes: &[u8]) -> Result<(), CoreError> {
    let mut guard = reserve_temp_path(output_path)?;
    {
        let mut file = OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&guard.path)
            .map_err(|err| processing(format!("一時ファイルを開けません: {err}")))?;
        file.write_all(bytes)
            .map_err(|err| processing(format!("一時ファイルへの書き込みに失敗しました: {err}")))?;
        file.sync_all()
            .map_err(|err| processing(format!("一時ファイルの同期に失敗しました: {err}")))?;
    }
    fs::rename(&guard.path, output_path)
        .map_err(|err| processing(format!("出力ファイルの原子置換に失敗しました: {err}")))?;
    guard.disarm();
    Ok(())
}

/// Runs pure-Rust spectral denoise, hum notch, de-plosive, and de-esser restoration on a WAV file.
pub fn execute_restore_voice_audio_file(
    req: &RestoreVoiceAudioFileRequest,
) -> Result<RestoreVoiceAudioFileReport, CoreError> {
    validate_io_paths(&req.input_path, &req.output_path, req.overwrite)?;

    let raw_bytes = fs::read(&req.input_path)
        .map_err(|err| processing(format!("入力音声ファイルを読み込めません: {err}")))?;
    let decoded = decode_wav_multichannel(&raw_bytes)?;

    req.config
        .validate(decoded.sample_rate_hz)
        .map_err(CoreError::AudioDsp)?;

    // Always validate noise window even when denoise is disabled or reduction_db == 0.0.
    let noise_slice = validate_noise_window(
        &decoded.samples,
        decoded.sample_rate_hz,
        decoded.channels,
        req.config.spectral_denoise.fft_size,
        req.noise_profile_start_sec,
        req.noise_profile_end_sec,
    )?;

    let learned_profile = if let Some(slice) = noise_slice {
        Some(
            estimate_noise_profile(
                slice,
                decoded.sample_rate_hz,
                decoded.channels,
                req.config.spectral_denoise.fft_size,
            )
            .map_err(CoreError::AudioDsp)?,
        )
    } else {
        None
    };

    let restored = restore_voice_pcm(
        &decoded.samples,
        decoded.sample_rate_hz,
        decoded.channels,
        &req.config,
        learned_profile.as_ref(),
    )
    .map_err(CoreError::AudioDsp)?;

    let out_bit_depth = req.output_bit_depth.unwrap_or(decoded.bit_depth);
    let wav_bytes = encode_wav_multichannel(
        &restored.samples,
        restored.report.sample_rate_hz,
        restored.report.channels,
        out_bit_depth,
    )?;

    // Re-check output path guards right before atomic commit.
    validate_io_paths(&req.input_path, &req.output_path, req.overwrite)?;
    write_atomic(&req.output_path, &wav_bytes)?;

    let r = restored.report;
    Ok(RestoreVoiceAudioFileReport {
        output_path: req.output_path.to_string_lossy().to_string(),
        sample_rate_hz: r.sample_rate_hz,
        channels: u32::try_from(r.channels).unwrap_or(u32::MAX),
        frames: u32::try_from(r.frames).unwrap_or(u32::MAX),
        output_bit_depth: out_bit_depth.as_str().to_string(),
        processed_stft_frames: u32::try_from(r.processed_stft_frames).unwrap_or(u32::MAX),
        used_auto_noise_profile: r.used_auto_noise_profile,
        noise_profile_frames: u32::try_from(r.noise_profile_frames).unwrap_or(u32::MAX),
        applied_hum_harmonics_hz: r
            .applied_hum_harmonics_hz
            .into_iter()
            .map(normalize_neg_zero_f64)
            .collect(),
        max_de_plosive_reduction_db: normalize_neg_zero_f64(r.max_de_plosive_reduction_db),
        max_de_esser_reduction_db: normalize_neg_zero_f64(r.max_de_esser_reduction_db),
        input_rms_db: normalize_neg_zero_f64(r.input_rms_db),
        output_rms_db: normalize_neg_zero_f64(r.output_rms_db),
        peak_db: normalize_neg_zero_f64(r.peak_db),
    })
}
