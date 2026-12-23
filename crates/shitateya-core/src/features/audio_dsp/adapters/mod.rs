use std::fs;
use std::path::Path;
use std::process::Stdio;

use crate::features::audio_dsp::application::ports::{
    AudioAnalysisReport, AudioAnalysisWindow, AudioProcessRequest, AudioProcessorPort,
};
use crate::features::audio_dsp::domain::{
    analyze_pcm_signal, AudioDspError, DEFAULT_SAMPLE_RATE_HZ, MAX_SAMPLE_RATE_HZ,
    MIN_SAMPLE_RATE_HZ,
};
use crate::media_binaries::{is_media_binary_available, media_command, MediaBinary};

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

        let mut cmd = media_command(MediaBinary::Ffmpeg)
            .map_err(|err| AudioDspError::EngineUnavailable(err.to_string()))?;

        cmd.stdin(Stdio::null())
            .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(input)
            .arg("-vn");

        if let Some(ref filter_chain) = request.filter_chain {
            if !filter_chain.trim().is_empty() {
                cmd.args(["-af", filter_chain]);
            }
        }

        cmd.args(["-ar", &request.sample_rate_hz.to_string()]);
        append_output_codec_args(&mut cmd, output);
        cmd.arg(output);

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
