use std::path::Path;
use std::process::Command;

use crate::features::timeline::application::ports::BeatDetectionPort;
use crate::features::timeline::domain::{
    estimate_beats_from_mono_pcm, BeatDetectionOptions, DetectedBeats, TimelineError,
};
use crate::media_binaries::{is_media_binary_available, resolve_media_binary, MediaBinary};

const ANALYSIS_SAMPLE_RATE_HZ: u32 = 22_050;

/// Real audio beat detection adapter that decodes WAV/MP3/AAC/FLAC files into
/// mono `f32le` PCM via `ffmpeg` and runs short-time energy onset detection to
/// estimate BPM and beat timestamps.
#[derive(Default)]
pub struct BeatDetectionAdapter;

impl BeatDetectionAdapter {
    pub fn is_ffmpeg_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
    }
}

impl BeatDetectionPort for BeatDetectionAdapter {
    fn detect_beats(
        &self,
        audio_path: &str,
        options: &BeatDetectionOptions,
    ) -> Result<DetectedBeats, TimelineError> {
        options.validate()?;
        if audio_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Audio source path for beat detection must not be empty".to_string(),
            ));
        }
        if !Path::new(audio_path).is_file() {
            return Err(TimelineError::InvalidSpec(format!(
                "Audio source file does not exist: {audio_path}"
            )));
        }
        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
            .map_err(|err| TimelineError::Export(err.to_string()))?;

        let mut args = vec![
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
        ];
        if options.source_in_ms > 0 {
            args.push("-ss".to_string());
            args.push(format!("{:.3}", f64::from(options.source_in_ms) / 1_000.0));
        }
        if let Some(max_dur) = options.max_duration_ms {
            args.push("-t".to_string());
            args.push(format!("{:.3}", f64::from(max_dur) / 1_000.0));
        }
        args.extend([
            "-i".to_string(),
            audio_path.to_string(),
            "-vn".to_string(),
            "-ac".to_string(),
            "1".to_string(),
            "-ar".to_string(),
            ANALYSIS_SAMPLE_RATE_HZ.to_string(),
            "-f".to_string(),
            "f32le".to_string(),
            "pipe:1".to_string(),
        ]);

        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let output = Command::new(&ffmpeg.path)
            .args(&args)
            .output()
            .map_err(|err| {
                TimelineError::Export(format!(
                    "ビート検出用 ffmpeg ({}) の起動に失敗しました: {err}",
                    ffmpeg.path.display()
                ))
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(TimelineError::Export(format!(
                "ffmpeg beat PCM decoding failed ({}): {}",
                output.status,
                if stderr.is_empty() {
                    "unknown ffmpeg error"
                } else {
                    &stderr
                }
            )));
        }

        let samples: Vec<f32> = output
            .stdout
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&chunk| f32::from_le_bytes(chunk))
            .collect();

        estimate_beats_from_mono_pcm(audio_path, &samples, ANALYSIS_SAMPLE_RATE_HZ, options)
    }
}
