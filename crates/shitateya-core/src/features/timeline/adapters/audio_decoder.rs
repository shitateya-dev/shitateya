use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, RwLock};
use std::time::UNIX_EPOCH;

use crate::features::timeline::application::ports::AudioClipDecoderPort;
use crate::features::timeline::domain::{
    audio_clip_source_duration_ms, build_clip_audio_decode_filter, format_missing_media_error,
    mix_audio_window, speed_ramp_segments_for_output, AudioClipPlan, AudioMixPlan,
    DecodedClipAudio, ReferencedMediaAsset, RenderedAudioChunk, TimelineError, AUDIO_SAMPLE_RATE,
};
use crate::media_binaries::{resolve_media_binary, MediaBinary};

const MAX_CACHED_CLIPS: usize = 64;
const MAX_CACHED_BYTES: usize = 128 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct ClipDecodeCacheKey {
    source_path: String,
    file_len: u64,
    mtime_nanos: u128,
    content_hash: String,
    source_in_ms: u32,
    duration_ms: u32,
    speed_bits: u64,
    ramp_segments: Vec<(u32, u32, u64)>,
    optional_audio_stream: bool,
}

impl ClipDecodeCacheKey {
    fn from_clip(clip: &AudioClipPlan) -> Option<Self> {
        let meta = fs::metadata(&clip.source_path).ok()?;
        if !meta.is_file() {
            return None;
        }
        let mtime_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        let content_hash = super::preview_cache_renderer::compute_file_content_fingerprint_hex(
            Path::new(&clip.source_path),
        )?;
        let ramp_segments = if clip.speed_ramp.is_some() {
            speed_ramp_segments_for_output(clip.duration_ms, clip.speed, clip.speed_ramp.as_ref())
                .into_iter()
                .map(|seg| (seg.out_start_ms, seg.out_end_ms, seg.speed.to_bits()))
                .collect()
        } else {
            Vec::new()
        };
        Some(Self {
            source_path: clip.source_path.clone(),
            file_len: meta.len(),
            mtime_nanos,
            content_hash,
            source_in_ms: clip.source_in_ms,
            duration_ms: clip.duration_ms,
            speed_bits: clip.speed.to_bits(),
            ramp_segments,
            optional_audio_stream: clip.optional_audio_stream,
        })
    }
}

#[derive(Default)]
struct DecodedClipCache {
    entries: HashMap<ClipDecodeCacheKey, Arc<DecodedClipAudio>>,
    order: VecDeque<ClipDecodeCacheKey>,
    total_bytes: usize,
}

impl DecodedClipCache {
    fn get(&mut self, key: &ClipDecodeCacheKey) -> Option<Arc<DecodedClipAudio>> {
        let hit = self.entries.get(key).cloned()?;
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
        }
        self.order.push_back(key.clone());
        Some(hit)
    }

    fn insert(&mut self, key: ClipDecodeCacheKey, audio: Arc<DecodedClipAudio>) {
        let entry_bytes = audio.samples.len() * std::mem::size_of::<f32>();
        if entry_bytes > MAX_CACHED_BYTES {
            return;
        }
        if let Some(prev) = self.entries.insert(key.clone(), audio) {
            self.total_bytes = self
                .total_bytes
                .saturating_sub(prev.samples.len() * std::mem::size_of::<f32>());
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        self.total_bytes = self.total_bytes.saturating_add(entry_bytes);
        self.order.push_back(key);

        while self.entries.len() > MAX_CACHED_CLIPS || self.total_bytes > MAX_CACHED_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&oldest) {
                self.total_bytes = self
                    .total_bytes
                    .saturating_sub(evicted.samples.len() * std::mem::size_of::<f32>());
            }
        }
    }
}

/// FFmpeg-backed audio clip decoder with bounded in-memory LRU caching.
///
/// FFmpeg is used exclusively for reading media containers, resampling to 48 kHz
/// stereo `f32`, and pitch-preserving `atempo` / speed-ramp retiming. All fades,
/// clip/track gain, pan, ducking, overlapping clip summation, and master bus
/// mixing happen in pure Rust (`domain::audio_mix`) so preview and export are
/// guaranteed to produce the exact same samples.
#[derive(Default)]
pub struct FfmpegAudioClipDecoder {
    cache: RwLock<DecodedClipCache>,
}

impl FfmpegAudioClipDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Renders the full timeline mix for video export (`strict = true`), returning
    /// `Ok(None)` when every planned clip was an audio-less video container with no
    /// decoded audio frames so export skips muxing an empty audio track.
    pub fn render_export_mix(
        &self,
        plan: &AudioMixPlan,
    ) -> Result<Option<RenderedAudioChunk>, TimelineError> {
        let total_frames = plan.total_frames() as usize;
        let mut decoded_clips: HashMap<String, Arc<DecodedClipAudio>> = HashMap::new();
        for clip in plan.clips_overlapping_window(0, total_frames) {
            if decoded_clips.contains_key(&clip.clip_id) {
                continue;
            }
            let audio = self.decode_clip_pcm(clip, true)?;
            decoded_clips.insert(clip.clip_id.clone(), audio);
        }
        if !decoded_clips.values().any(|audio| audio.frames() > 0) {
            return Ok(None);
        }
        Ok(Some(mix_audio_window(
            plan,
            &decoded_clips,
            0,
            total_frames,
        )))
    }

    /// Renders a full or windowed `AudioMixPlan` using this decoder.
    pub fn render_plan_window(
        &self,
        plan: &AudioMixPlan,
        start_frame: u64,
        frame_count: usize,
        strict: bool,
    ) -> Result<RenderedAudioChunk, TimelineError> {
        let mut decoded_clips: HashMap<String, Arc<DecodedClipAudio>> = HashMap::new();
        for clip in plan.clips_overlapping_window(start_frame, frame_count) {
            if decoded_clips.contains_key(&clip.clip_id) {
                continue;
            }
            let audio = self.decode_clip_pcm(clip, strict)?;
            decoded_clips.insert(clip.clip_id.clone(), audio);
        }
        Ok(mix_audio_window(
            plan,
            &decoded_clips,
            start_frame,
            frame_count,
        ))
    }

    fn decode_via_ffmpeg(&self, clip: &AudioClipPlan) -> Result<DecodedClipAudio, TimelineError> {
        if !Path::new(&clip.source_path).is_file() {
            let missing = [ReferencedMediaAsset {
                clip_id: &clip.clip_id,
                clip_name: &clip.clip_name,
                source_path: &clip.source_path,
            }];
            return Err(TimelineError::Export(format_missing_media_error(&missing)));
        }
        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
            .map_err(|err| TimelineError::Export(err.to_string()))?;

        let source_dur_sec = f64::from(audio_clip_source_duration_ms(clip)) / 1_000.0;
        let filter = build_clip_audio_decode_filter(clip);

        let mut args = vec![
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
        ];
        if clip.source_in_ms > 0 {
            args.push("-ss".to_string());
            args.push(format!("{:.3}", f64::from(clip.source_in_ms) / 1_000.0));
        }
        args.extend([
            "-t".to_string(),
            format!("{source_dur_sec:.3}"),
            "-i".to_string(),
            clip.source_path.clone(),
            "-vn".to_string(),
            "-filter_complex".to_string(),
            filter,
            "-map".to_string(),
            "[clip_aout]".to_string(),
            "-ar".to_string(),
            AUDIO_SAMPLE_RATE.to_string(),
            "-ac".to_string(),
            "2".to_string(),
            "-c:a".to_string(),
            "pcm_f32le".to_string(),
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
                    "音声読み込み用 ffmpeg ({}) の起動に失敗しました: {err}",
                    ffmpeg.path.display()
                ))
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if clip.optional_audio_stream
                && is_valid_media_without_audio_stream(&clip.source_path, &stderr)
            {
                return Ok(DecodedClipAudio::empty());
            }
            return Err(TimelineError::Export(format!(
                "音声読み込みの ffmpeg が失敗しました（{}）: {}",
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
            .map(|&b| f32::from_le_bytes(b))
            .collect();

        Ok(DecodedClipAudio::from_interleaved(samples))
    }
}

/// Returns `true` when `source_path` is a valid media container (e.g. a silent
/// screen recording or generated video clip) that legitimately contains no audio
/// stream, while still returning `false` for corrupted/unreadable files.
fn is_valid_media_without_audio_stream(source_path: &str, ffmpeg_stderr: &str) -> bool {
    if let Ok(ffprobe) = resolve_media_binary(MediaBinary::Ffprobe) {
        if let Ok(output) = Command::new(&ffprobe.path)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "csv=p=0",
                source_path,
            ])
            .output()
        {
            if !output.status.success() {
                return false;
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            let streams: Vec<&str> = stdout
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect();
            return !streams.is_empty() && !streams.contains(&"audio");
        }
    }
    ffmpeg_stderr.contains("matches no streams")
        || ffmpeg_stderr.contains("does not contain any stream")
}

impl AudioClipDecoderPort for FfmpegAudioClipDecoder {
    fn decode_clip_pcm(
        &self,
        clip: &AudioClipPlan,
        strict: bool,
    ) -> Result<Arc<DecodedClipAudio>, TimelineError> {
        let cache_key = ClipDecodeCacheKey::from_clip(clip);
        if let Some(ref key) = cache_key {
            if let Ok(mut guard) = self.cache.write() {
                if let Some(hit) = guard.get(key) {
                    return Ok(hit);
                }
            }
        } else if !strict {
            return Ok(Arc::new(DecodedClipAudio::empty()));
        }

        match self.decode_via_ffmpeg(clip) {
            Ok(decoded) => {
                let shared = Arc::new(decoded);
                if let Some(key) = cache_key {
                    if let Ok(mut guard) = self.cache.write() {
                        guard.insert(key, Arc::clone(&shared));
                    }
                }
                Ok(shared)
            }
            Err(err) => {
                if strict {
                    Err(err)
                } else {
                    Ok(Arc::new(DecodedClipAudio::empty()))
                }
            }
        }
    }
}

const SUPPORTED_AUDIO_DECODE_EXTENSIONS: &[&str] = &[
    "wav", "mp3", "m4a", "aac", "ogg", "opus", "flac", "aiff", "aif", "caf", "wma", "webm", "mp4",
    "mov", "mkv",
];

/// Decodes a standalone media/audio file into 48 kHz stereo interleaved `f32` PCM
/// for native desktop audition playback (e.g. Shared Asset Library preview).
/// Rejects missing files, unsupported extensions, unreadable containers, and files
/// with no audio stream.
pub fn decode_audio_file_pcm(source_path: &str) -> Result<DecodedClipAudio, TimelineError> {
    decode_audio_file_pcm_inner(source_path, false)?.ok_or_else(|| {
        TimelineError::Export("音声ストリームが空か、音声データを含まないファイルです".to_string())
    })
}

/// Decodes a standalone media/audio file into 48 kHz stereo `f32` PCM, returning
/// `Ok(None)` when `source_path` is a valid media container without an audio stream
/// (e.g. a silent video clip), while still rejecting missing/corrupted/unsupported files.
pub fn decode_audio_file_pcm_optional(
    source_path: &str,
) -> Result<Option<DecodedClipAudio>, TimelineError> {
    decode_audio_file_pcm_inner(source_path, true)
}

fn decode_audio_file_pcm_inner(
    source_path: &str,
    allow_no_audio_stream: bool,
) -> Result<Option<DecodedClipAudio>, TimelineError> {
    let path = Path::new(source_path);
    if !path.is_file() {
        return Err(TimelineError::NotFound(format!(
            "音声ファイルが見つかりません: {}",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("unknown")
        )));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !SUPPORTED_AUDIO_DECODE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(TimelineError::Export(format!(
            "対応していない音声形式です（.{ext}）"
        )));
    }

    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
        .map_err(|err| TimelineError::Export(err.to_string()))?;

    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let output = Command::new(&ffmpeg.path)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            source_path,
            "-vn",
            "-ar",
            &AUDIO_SAMPLE_RATE.to_string(),
            "-ac",
            "2",
            "-c:a",
            "pcm_f32le",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .map_err(|err| {
            TimelineError::Export(format!("音声デコード用 ffmpeg の起動に失敗しました: {err}"))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if allow_no_audio_stream && is_valid_media_without_audio_stream(source_path, &stderr) {
            return Ok(None);
        }
        return Err(TimelineError::Export(format!(
            "音声ファイルのデコードに失敗しました: {}",
            if stderr.is_empty() {
                "再生できない形式または破損ファイルです"
            } else {
                &stderr
            }
        )));
    }

    if output.stdout.len() < 8 {
        if allow_no_audio_stream && is_valid_media_without_audio_stream(source_path, "") {
            return Ok(None);
        }
        return Err(TimelineError::Export(
            "音声ストリームが空か、音声データを含まないファイルです".to_string(),
        ));
    }

    let samples: Vec<f32> = output
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect();

    Ok(Some(DecodedClipAudio::from_interleaved(samples)))
}
