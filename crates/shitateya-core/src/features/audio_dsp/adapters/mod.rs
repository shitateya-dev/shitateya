mod wav_io;

use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

pub use wav_io::FsStemExportPort;

use crate::features::audio_dsp::application::ports::{
    AudioAnalysisReport, AudioAnalysisWindow, AudioProcessRequest, AudioProcessorPort,
};
use crate::features::audio_dsp::domain::{
    analyze_pcm_signal, AudioDspError, DEFAULT_SAMPLE_RATE_HZ, MAX_SAMPLE_RATE_HZ,
    MIN_SAMPLE_RATE_HZ,
};
use crate::media_binaries::{is_media_binary_available, media_command, MediaBinary};

static TEMP_AUDIO_OUT_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TEMP_ATTEMPTS: usize = 1024;

pub(super) struct TempOutputFileGuard {
    pub(super) path: PathBuf,
    armed: bool,
}

impl TempOutputFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    pub(super) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempOutputFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn reject_same_input_and_output(input: &Path, output: &Path) -> Result<(), AudioDspError> {
    if input == output {
        return Err(AudioDspError::InvalidConfig(
            "output_path must differ from input_path".to_string(),
        ));
    }
    if output.exists() {
        if let (Ok(in_canon), Ok(out_canon)) = (fs::canonicalize(input), fs::canonicalize(output)) {
            if in_canon == out_canon {
                return Err(AudioDspError::InvalidConfig(
                    "output_path must differ from input_path".to_string(),
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn reserve_temp_audio_path(output: &Path) -> Result<TempOutputFileGuard, AudioDspError> {
    let parent = match output.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = output
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("audio");
    let suffix = match output.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if !ext.is_empty() => format!(".{ext}"),
        _ => String::new(),
    };
    let pid = std::process::id();

    for _ in 0..MAX_EXCLUSIVE_TEMP_ATTEMPTS {
        let seq = TEMP_AUDIO_OUT_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}{suffix}"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => {
                drop(file);
                return Ok(TempOutputFileGuard::new(candidate));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(AudioDspError::ProcessingFailed(format!(
                    "failed to reserve temp audio output '{}': {err}",
                    candidate.display()
                )));
            }
        }
    }

    Err(AudioDspError::ProcessingFailed(format!(
        "exhausted attempts to reserve a unique temp audio output for '{}'",
        output.display()
    )))
}

/// Concrete FFmpeg-backed audio DSP processor and real waveform/spectrum analyzer.
///
/// Resolves `ffmpeg` and `ffprobe` exclusively through `crate::media_binaries`
/// (env override -> bundled sidecar -> system PATH).
#[derive(Debug, Default, Clone, Copy)]
pub struct FfmpegAudioProcessor;

impl FfmpegAudioProcessor {
    pub fn is_ffmpeg_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
    }

    fn probe_audio_stream(input_path: &Path) -> (u32, u32) {
        let Ok(mut cmd) = media_command(MediaBinary::Ffprobe) else {
            return (DEFAULT_SAMPLE_RATE_HZ, 2);
        };
        let output = cmd
            .stdin(Stdio::null())
            .args([
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=sample_rate,channels",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
            ])
            .arg(input_path)
            .output();

        let Ok(out) = output else {
            return (DEFAULT_SAMPLE_RATE_HZ, 2);
        };
        if !out.status.success() {
            return (DEFAULT_SAMPLE_RATE_HZ, 2);
        }

        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut lines = stdout.lines().map(str::trim).filter(|s| !s.is_empty());
        let sample_rate = lines
            .next()
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&sr| sr >= 8_000)
            .unwrap_or(DEFAULT_SAMPLE_RATE_HZ);
        let channels = lines
            .next()
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&ch| (1..=8).contains(&ch))
            .unwrap_or(2);
        (sample_rate, channels)
    }
}

impl AudioProcessorPort for FfmpegAudioProcessor {
    fn process_audio(&self, request: &AudioProcessRequest) -> Result<(), AudioDspError> {
        if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&request.sample_rate_hz) {
            return Err(AudioDspError::InvalidConfig(format!(
                "sample_rate_hz ({}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}",
                request.sample_rate_hz
            )));
        }

        let input = Path::new(&request.input_path);
        if !input.is_file() {
            return Err(AudioDspError::InvalidConfig(format!(
                "source audio file does not exist: {}",
                input.display()
            )));
        }

        let output = Path::new(&request.output_path);
        reject_same_input_and_output(input, output)?;
        if let Some(parent) = output.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    AudioDspError::ProcessingFailed(format!(
                        "failed to create output directory '{}': {err}",
                        parent.display()
                    ))
                })?;
            }
        }

        let mut tmp_guard = reserve_temp_audio_path(output)?;
        let mut cmd = media_command(MediaBinary::Ffmpeg)
            .map_err(|err| AudioDspError::EngineUnavailable(err.to_string()))?;

        cmd.stdin(Stdio::null())
            .args(["-y", "-xerror", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(input)
            .arg("-vn");

        if let Some(ref filter_chain) = request.filter_chain {
            if !filter_chain.trim().is_empty() {
                cmd.args(["-af", filter_chain]);
            }
        }

        cmd.args(["-ar", &request.sample_rate_hz.to_string()]);
        append_output_codec_args(&mut cmd, output);
        cmd.arg(&tmp_guard.path);

        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let result = cmd.output().map_err(|err| {
            AudioDspError::ProcessingFailed(format!("failed to invoke ffmpeg: {err}"))
        })?;
        if !result.status.success() {
            let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
            return Err(AudioDspError::ProcessingFailed(format!(
                "ffmpeg audio processing exited with {}: {stderr}",
                result.status
            )));
        }

        fs::rename(&tmp_guard.path, output).map_err(|err| {
            AudioDspError::ProcessingFailed(format!(
                "failed to finalize audio output '{}': {err}",
                output.display()
            ))
        })?;
        tmp_guard.disarm();

        Ok(())
    }

    fn analyze_audio(
        &self,
        input_path: &str,
        window: Option<AudioAnalysisWindow>,
    ) -> Result<AudioAnalysisReport, AudioDspError> {
        if let Some(win) = window {
            win.validate()?;
        }

        let input = Path::new(input_path);
        if !input.is_file() {
            return Err(AudioDspError::InvalidConfig(format!(
                "audio file to analyze does not exist: {}",
                input.display()
            )));
        }

        let (sample_rate_hz, channels) = Self::probe_audio_stream(input);
        let mut cmd = media_command(MediaBinary::Ffmpeg)
            .map_err(|err| AudioDspError::EngineUnavailable(err.to_string()))?;

        cmd.stdin(Stdio::null())
            .args(["-hide_banner", "-loglevel", "error", "-i"])
            .arg(input)
            .arg("-vn");

        if let Some(trim_filter) = build_window_trim_filter(window) {
            cmd.args(["-af", &trim_filter]);
        }

        cmd.args([
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "-ar",
            &sample_rate_hz.to_string(),
            "-ac",
            &channels.to_string(),
            "pipe:1",
        ]);

        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let result = cmd.output().map_err(|err| {
            AudioDspError::ProcessingFailed(format!("failed to invoke ffmpeg for analysis: {err}"))
        })?;
        if !result.status.success() {
            let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
            return Err(AudioDspError::ProcessingFailed(format!(
                "ffmpeg audio analysis exited with {}: {stderr}",
                result.status
            )));
        }

        let samples: Vec<f32> = result
            .stdout
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .map(f32::from_le_bytes)
            .collect();

        let signal = analyze_pcm_signal(&samples, sample_rate_hz, channels as usize);
        Ok(AudioAnalysisReport {
            duration_sec: signal.duration_sec,
            sample_rate_hz,
            channels,
            rms_db: signal.rms_db,
            peak_db: signal.peak_db,
            left_rms_db: signal.left_rms_db,
            right_rms_db: signal.right_rms_db,
            spectrum_bands: signal.spectrum_bands,
            dominant_frequency_hz: signal.dominant_frequency_hz,
        })
    }
}

fn append_output_codec_args(cmd: &mut std::process::Command, output: &Path) {
    let ext = output
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("wav") => {
            cmd.args(["-c:a", "pcm_s16le"]);
        }
        Some("flac") => {
            cmd.args(["-c:a", "flac"]);
        }
        Some("mp3") => {
            cmd.args(["-c:a", "libmp3lame", "-b:a", "192k"]);
        }
        Some("m4a" | "aac") => {
            cmd.args(["-c:a", "aac", "-b:a", "192k"]);
        }
        _ => {}
    }
}

fn build_window_trim_filter(window: Option<AudioAnalysisWindow>) -> Option<String> {
    let win = window?;
    match (win.start_sec, win.end_sec) {
        (Some(start), Some(end)) => Some(format!(
            "atrim=start={start:.6}:end={end:.6},asetpts=PTS-STARTPTS"
        )),
        (Some(start), None) => Some(format!("atrim=start={start:.6},asetpts=PTS-STARTPTS")),
        (None, Some(end)) => Some(format!("atrim=end={end:.6},asetpts=PTS-STARTPTS")),
        (None, None) => None,
    }
}
