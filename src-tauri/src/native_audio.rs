//! Native OS audio output engine powered by `cpal` (Linux ALSA/PipeWire & macOS CoreAudio).
//!
//! Feeds real 48 kHz stereo PCM directly to the OS audio device without depending on
//! WebView `<audio>` / Web Audio reliability (which frequently stays silent on Linux
//! WebKitGTK). Strictly avoids panicking on headless systems with no audio device and
//! reports `device_available: false` with an explicit error instead of faking meters.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::timeline::domain::{AudioMixPreset, AUDIO_SAMPLE_RATE};

pub const NATIVE_AUDIO_SAMPLE_RATE: u32 = AUDIO_SAMPLE_RATE;
const RING_BUFFER_CAPACITY_FRAMES: usize = 48_000 * 2; // 2.0s stereo buffer
const PRODUCER_CHUNK_FRAMES: usize = 2_048;
const PRODUCER_POLL_INTERVAL: Duration = Duration::from_millis(8);
const SILENCE_DB: f32 = -96.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NativeAudioMode {
    #[default]
    Idle,
    Timeline,
    Library,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PcmMeterSnapshot {
    pub rms_left: f32,
    pub rms_right: f32,
    pub peak_left: f32,
    pub peak_right: f32,
    pub rms_db_left: f32,
    pub rms_db_right: f32,
    pub peak_db_left: f32,
    pub peak_db_right: f32,
    pub clipping: bool,
    pub active: bool,
}

impl PcmMeterSnapshot {
    pub const fn inactive() -> Self {
        Self {
            rms_left: 0.0,
            rms_right: 0.0,
            peak_left: 0.0,
            peak_right: 0.0,
            rms_db_left: SILENCE_DB,
            rms_db_right: SILENCE_DB,
            peak_db_left: SILENCE_DB,
            peak_db_right: SILENCE_DB,
            clipping: false,
            active: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StartTimelineAudioRequest {
    pub project_id: String,
    pub revision: u32,
    pub mix_preset: Option<AudioMixPreset>,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub rate: f64,
    pub volume: f32,
    pub muted: bool,
    pub loop_playback: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NativeAudioStatus {
    pub device_available: bool,
    pub device_error: Option<String>,
    pub mode: NativeAudioMode,
    pub is_playing: bool,
    pub position_ms: u32,
    pub duration_ms: u32,
    pub rate: f64,
    pub muted: bool,
    pub volume: f32,
    pub generation: u64,
    pub underrun_count: u64,
    pub active_entry_id: Option<String>,
    pub error: Option<String>,
    pub meter: PcmMeterSnapshot,
}

fn linear_to_db(linear: f32) -> f32 {
    if !linear.is_finite() || linear <= 1e-5 {
        return SILENCE_DB;
    }
    (20.0 * linear.log10()).clamp(SILENCE_DB, 12.0)
}

/// Computes real stereo RMS and peak levels directly from interleaved PCM frames.
/// Returns `inactive()` when the slice is empty or contains exact silence so UI meters
/// never animate when no sound is actually being output.
pub fn compute_pcm_meter(interleaved_stereo: &[f32]) -> PcmMeterSnapshot {
    let frames = interleaved_stereo.len() / 2;
    if frames == 0 {
        return PcmMeterSnapshot::inactive();
    }
    let mut sum_sq_l = 0.0f64;
    let mut sum_sq_r = 0.0f64;
    let mut peak_l = 0.0f32;
    let mut peak_r = 0.0f32;
    for pair in interleaved_stereo.as_chunks::<2>().0 {
        let l = if pair[0].is_finite() { pair[0] } else { 0.0 };
        let r = if pair[1].is_finite() { pair[1] } else { 0.0 };
        sum_sq_l += f64::from(l) * f64::from(l);
        sum_sq_r += f64::from(r) * f64::from(r);
        peak_l = peak_l.max(l.abs());
        peak_r = peak_r.max(r.abs());
    }
    let rms_l = (sum_sq_l / frames as f64).sqrt() as f32;
    let rms_r = (sum_sq_r / frames as f64).sqrt() as f32;
    let active = peak_l > 1e-5 || peak_r > 1e-5;
    if !active {
        return PcmMeterSnapshot::inactive();
    }
    PcmMeterSnapshot {
        rms_left: rms_l,
        rms_right: rms_r,
        peak_left: peak_l,
        peak_right: peak_r,
        rms_db_left: linear_to_db(rms_l),
        rms_db_right: linear_to_db(rms_r),
        peak_db_left: linear_to_db(peak_l),
        peak_db_right: linear_to_db(peak_r),
        clipping: peak_l > 1.0 || peak_r > 1.0,
        active: true,
    }
}

/// Bounded interleaved stereo `f32` ring buffer with deterministic zero-fill on underrun.
pub struct AudioRingBuffer {
    capacity_frames: usize,
    samples: VecDeque<f32>,
    underrun_count: u64,
}

impl AudioRingBuffer {
    pub fn new(capacity_frames: usize) -> Self {
        let cap = capacity_frames.max(256);
        Self {
            capacity_frames: cap,
            samples: VecDeque::with_capacity(cap * 2),
            underrun_count: 0,
        }
    }

    pub fn available_frames(&self) -> usize {
        self.samples.len() / 2
    }

    pub fn free_frames(&self) -> usize {
        self.capacity_frames.saturating_sub(self.available_frames())
    }

    pub fn underrun_count(&self) -> u64 {
        self.underrun_count
    }

    pub fn clear(&mut self) {
        self.samples.clear();
    }

    /// Pushes as many stereo frames as fit without overflowing. Returns frames accepted.
    pub fn push_stereo(&mut self, interleaved: &[f32]) -> usize {
        let incoming = interleaved.len() / 2;
        let accept = incoming.min(self.free_frames());
        for &s in &interleaved[..accept * 2] {
            self.samples.push_back(if s.is_finite() { s } else { 0.0 });
        }
        accept
    }

    /// Pops `frame_count` stereo frames into `out` (length `>= frame_count * 2`),
    /// zero-filling any shortfall and incrementing `underrun_count`.
    /// Returns `(frames_from_buffer, had_underrun)`.
    pub fn pop_stereo_zero_fill(&mut self, out: &mut [f32], frame_count: usize) -> (usize, bool) {
        let available = self.available_frames();
        let take = available.min(frame_count);
        for sample in out.iter_mut().take(take * 2) {
            *sample = self.samples.pop_front().unwrap_or(0.0);
        }
        let had_underrun = take < frame_count;
        if had_underrun {
            for sample in out.iter_mut().take(frame_count * 2).skip(take * 2) {
                *sample = 0.0;
            }
            self.underrun_count = self.underrun_count.saturating_add(1);
        }
        (take, had_underrun)
    }
}

struct TimelineSourceState {
    project_id: String,
    revision: u32,
    mix_preset: Option<AudioMixPreset>,
    total_frames: u64,
    next_fetch_frame: u64,
    loop_playback: bool,
}

struct LibrarySourceState {
    entry_id: String,
    pcm_interleaved: Arc<Vec<f32>>,
    total_frames: u64,
    next_fetch_frame: u64,
}

struct EngineSharedState {
    mode: NativeAudioMode,
    is_playing: bool,
    rate: f64,
    volume: f32,
    muted: bool,
    generation: u64,
    /// Exact playback position in source 48 kHz frames driven by audio output consumption.
    consumed_source_frame: f64,
    duration_frames: u64,
    ring: AudioRingBuffer,
    timeline_source: Option<TimelineSourceState>,
    library_source: Option<LibrarySourceState>,
    meter: PcmMeterSnapshot,
    error: Option<String>,
    device_available: bool,
    device_error: Option<String>,
    /// Resampling phase accumulator for device rate / playback rate conversion.
    resample_phase: f64,
    last_l: f32,
    last_r: f32,
    cur_l: f32,
    cur_r: f32,
}

impl Default for EngineSharedState {
    fn default() -> Self {
        Self {
            mode: NativeAudioMode::Idle,
            is_playing: false,
            rate: 1.0,
            volume: 1.0,
            muted: false,
            generation: 0,
            consumed_source_frame: 0.0,
            duration_frames: 0,
            ring: AudioRingBuffer::new(RING_BUFFER_CAPACITY_FRAMES),
            timeline_source: None,
            library_source: None,
            meter: PcmMeterSnapshot::inactive(),
            error: None,
            device_available: false,
            device_error: None,
            resample_phase: 1.0,
            last_l: 0.0,
            last_r: 0.0,
            cur_l: 0.0,
            cur_r: 0.0,
        }
    }
}

fn frames_to_ms(frames: u64) -> u32 {
    ((frames.saturating_mul(1_000)) / u64::from(NATIVE_AUDIO_SAMPLE_RATE)) as u32
}

fn ms_to_frames(ms: u32) -> u64 {
    (u64::from(ms).saturating_mul(u64::from(NATIVE_AUDIO_SAMPLE_RATE))) / 1_000
}

fn write_output_callback<T>(
    output: &mut [T],
    channels: usize,
    device_sample_rate: u32,
    state: &Arc<Mutex<EngineSharedState>>,
) where
    T: cpal::SizedSample + cpal::FromSample<f32>,
{
    let frame_count = output.len() / channels.max(1);
    if frame_count == 0 {
        return;
    }

    let Ok(mut guard) = state.lock() else {
        for s in output.iter_mut() {
            *s = T::from_sample(0.0);
        }
        return;
    };

    if !guard.is_playing || guard.mode == NativeAudioMode::Idle {
        guard.meter = PcmMeterSnapshot::inactive();
        for s in output.iter_mut() {
            *s = T::from_sample(0.0);
        }
        return;
    }

    let rate = guard.rate.abs().clamp(0.25, 4.0);
    let step =
        (f64::from(NATIVE_AUDIO_SAMPLE_RATE) * rate) / f64::from(device_sample_rate.max(8_000));
    let gain = if guard.muted {
        0.0
    } else {
        guard.volume.clamp(0.0, 2.0)
    };

    let mut sum_sq_l = 0.0f64;
    let mut sum_sq_r = 0.0f64;
    let mut peak_l = 0.0f32;
    let mut peak_r = 0.0f32;
    let mut had_underrun = false;
    let mut produced_source_frames = 0.0f64;

    for frame_idx in 0..frame_count {
        while guard.resample_phase >= 1.0 {
            guard.resample_phase -= 1.0;
            guard.last_l = guard.cur_l;
            guard.last_r = guard.cur_r;
            let mut next = [0.0f32; 2];
            let (got, under) = guard.ring.pop_stereo_zero_fill(&mut next, 1);
            if under {
                had_underrun = true;
            }
            if got == 1 {
                guard.cur_l = next[0];
                guard.cur_r = next[1];
                produced_source_frames += 1.0;
            } else {
                guard.cur_l = 0.0;
                guard.cur_r = 0.0;
            }
        }
        let frac = guard.resample_phase as f32;
        let out_l = (guard.last_l + (guard.cur_l - guard.last_l) * frac) * gain;
        let out_r = (guard.last_r + (guard.cur_r - guard.last_r) * frac) * gain;
        guard.resample_phase += step;

        let safe_l = if out_l.is_finite() { out_l } else { 0.0 };
        let safe_r = if out_r.is_finite() { out_r } else { 0.0 };
        sum_sq_l += f64::from(safe_l) * f64::from(safe_l);
        sum_sq_r += f64::from(safe_r) * f64::from(safe_r);
        peak_l = peak_l.max(safe_l.abs());
        peak_r = peak_r.max(safe_r.abs());

        let base = frame_idx * channels;
        if channels == 1 {
            output[base] = T::from_sample((safe_l + safe_r) * 0.5);
        } else {
            output[base] = T::from_sample(safe_l);
            output[base + 1] = T::from_sample(safe_r);
            for ch in 2..channels {
                output[base + ch] = T::from_sample(0.0);
            }
        }
    }

    if guard.rate < 0.0 {
        guard.consumed_source_frame =
            (guard.consumed_source_frame - produced_source_frames).max(0.0);
    } else {
        guard.consumed_source_frame += produced_source_frames;
        if guard.duration_frames > 0 && guard.consumed_source_frame >= guard.duration_frames as f64
        {
            let looping = guard
                .timeline_source
                .as_ref()
                .is_some_and(|t| t.loop_playback);
            if looping {
                guard.consumed_source_frame %= guard.duration_frames as f64;
            } else if guard.ring.available_frames() == 0 {
                guard.consumed_source_frame = guard.duration_frames as f64;
                guard.is_playing = false;
            }
        }
    }

    if (had_underrun && produced_source_frames == 0.0)
        || guard.muted
        || (peak_l <= 1e-5 && peak_r <= 1e-5)
    {
        guard.meter = PcmMeterSnapshot::inactive();
    } else {
        let rms_l = (sum_sq_l / frame_count as f64).sqrt() as f32;
        let rms_r = (sum_sq_r / frame_count as f64).sqrt() as f32;
        guard.meter = PcmMeterSnapshot {
            rms_left: rms_l,
            rms_right: rms_r,
            peak_left: peak_l,
            peak_right: peak_r,
            rms_db_left: linear_to_db(rms_l),
            rms_db_right: linear_to_db(rms_r),
            peak_db_left: linear_to_db(peak_l),
            peak_db_right: linear_to_db(peak_r),
            clipping: peak_l > 1.0 || peak_r > 1.0,
            active: true,
        };
    }
}

fn try_open_output_stream(
    state: Arc<Mutex<EngineSharedState>>,
) -> Result<(Stream, u32, usize), String> {
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or_else(|| {
        "OS の既定オーディオ出力デバイスが見つかりません（ヘッドレスまたは音声デバイス未接続）"
            .to_string()
    })?;
    let default_cfg = device
        .default_output_config()
        .map_err(|err| format!("オーディオ出力設定の取得に失敗しました: {err}"))?;
    let sample_format = default_cfg.sample_format();
    let config: StreamConfig = default_cfg.into();
    let sample_rate = config.sample_rate.0;
    let channels = config.channels as usize;

    let err_state = Arc::clone(&state);
    let err_fn = move |err: cpal::StreamError| {
        if let Ok(mut guard) = err_state.lock() {
            guard.device_available = false;
            guard.device_error = Some(format!("音声デバイス出力エラー: {err}"));
            guard.error = guard.device_error.clone();
            guard.is_playing = false;
            guard.meter = PcmMeterSnapshot::inactive();
        }
    };

    let stream = match sample_format {
        SampleFormat::F32 => {
            let cb_state = Arc::clone(&state);
            device.build_output_stream(
                &config,
                move |data: &mut [f32], _| {
                    write_output_callback(data, channels, sample_rate, &cb_state);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::I16 => {
            let cb_state = Arc::clone(&state);
            device.build_output_stream(
                &config,
                move |data: &mut [i16], _| {
                    write_output_callback(data, channels, sample_rate, &cb_state);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::I32 => {
            let cb_state = Arc::clone(&state);
            device.build_output_stream(
                &config,
                move |data: &mut [i32], _| {
                    write_output_callback(data, channels, sample_rate, &cb_state);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::U16 => {
            let cb_state = Arc::clone(&state);
            device.build_output_stream(
                &config,
                move |data: &mut [u16], _| {
                    write_output_callback(data, channels, sample_rate, &cb_state);
                },
                err_fn,
                None,
            )
        }
        other => {
            return Err(format!("非対応のオーディオサンプル形式です: {other:?}"));
        }
    }
    .map_err(|err| format!("オーディオ出力ストリームの作成に失敗しました: {err}"))?;

    stream
        .play()
        .map_err(|err| format!("オーディオ出力ストリームの開始に失敗しました: {err}"))?;

    Ok((stream, sample_rate, channels))
}

/// Thread-safe handle to the native OS audio output engine.
pub struct NativeAudioEngine {
    core: Arc<ShitateyaApp>,
    state: Arc<Mutex<EngineSharedState>>,
    stream: Mutex<Option<Stream>>,
    shutdown: Arc<AtomicBool>,
    decode_generation: Arc<AtomicU64>,
}

// `cpal::Stream` is `!Send` on some platforms only; on Linux ALSA & macOS CoreAudio
// `Stream` is guarded by `Mutex` and never accessed concurrently across threads.
#[allow(clippy::non_send_fields_in_send_ty)]
unsafe impl Send for NativeAudioEngine {}
unsafe impl Sync for NativeAudioEngine {}

impl NativeAudioEngine {
    /// Initializes the engine without ever panicking on headless/no-device systems.
    pub fn new(core: Arc<ShitateyaApp>) -> Self {
        let state = Arc::new(Mutex::new(EngineSharedState::default()));
        let shutdown = Arc::new(AtomicBool::new(false));
        let decode_generation = Arc::new(AtomicU64::new(0));

        let engine = Self {
            core: Arc::clone(&core),
            state: Arc::clone(&state),
            stream: Mutex::new(None),
            shutdown: Arc::clone(&shutdown),
            decode_generation,
        };

        // Do not auto-open device inside unit tests if explicitly disabled.
        if std::env::var("SHITATEYA_DISABLE_NATIVE_AUDIO").as_deref() == Ok("1") {
            if let Ok(mut guard) = state.lock() {
                guard.device_available = false;
                guard.device_error =
                    Some("環境設定によりネイティブ音声出力が無効化されています".to_string());
            }
        } else {
            engine.ensure_device_stream();
        }

        let prod_core = Arc::clone(&core);
        let prod_state = Arc::clone(&state);
        let prod_shutdown = Arc::clone(&shutdown);
        let _ = thread::Builder::new()
            .name("shitateya-native-audio-producer".to_string())
            .spawn(move || {
                producer_loop(prod_core, prod_state, prod_shutdown);
            });

        engine
    }

    fn ensure_device_stream(&self) -> bool {
        if let Ok(guard) = self.stream.lock() {
            if guard.is_some() {
                if let Ok(st) = self.state.lock() {
                    if st.device_available {
                        return true;
                    }
                }
            }
        }
        match try_open_output_stream(Arc::clone(&self.state)) {
            Ok((stream, _rate, _channels)) => {
                if let Ok(mut s_guard) = self.stream.lock() {
                    *s_guard = Some(stream);
                }
                if let Ok(mut st) = self.state.lock() {
                    st.device_available = true;
                    st.device_error = None;
                }
                true
            }
            Err(err) => {
                if let Ok(mut st) = self.state.lock() {
                    st.device_available = false;
                    st.device_error = Some(err);
                    st.meter = PcmMeterSnapshot::inactive();
                }
                false
            }
        }
    }

    pub fn status(&self) -> NativeAudioStatus {
        let Ok(guard) = self.state.lock() else {
            return NativeAudioStatus {
                device_available: false,
                device_error: Some("音声エンジン状態のロックに失敗しました".to_string()),
                mode: NativeAudioMode::Idle,
                is_playing: false,
                position_ms: 0,
                duration_ms: 0,
                rate: 1.0,
                muted: false,
                volume: 1.0,
                generation: 0,
                underrun_count: 0,
                active_entry_id: None,
                error: Some("音声エンジン状態のロックに失敗しました".to_string()),
                meter: PcmMeterSnapshot::inactive(),
            };
        };
        let pos_frames = guard.consumed_source_frame.max(0.0).round() as u64;
        let clamped_pos = if guard.duration_frames > 0 {
            pos_frames.min(guard.duration_frames)
        } else {
            pos_frames
        };
        NativeAudioStatus {
            device_available: guard.device_available,
            device_error: guard.device_error.clone(),
            mode: guard.mode,
            is_playing: guard.is_playing,
            position_ms: frames_to_ms(clamped_pos),
            duration_ms: frames_to_ms(guard.duration_frames),
            rate: guard.rate,
            muted: guard.muted,
            volume: guard.volume,
            generation: guard.generation,
            underrun_count: guard.ring.underrun_count(),
            active_entry_id: guard.library_source.as_ref().map(|l| l.entry_id.clone()),
            error: guard.error.clone(),
            meter: guard.meter,
        }
    }

    pub fn start_timeline(&self, req: StartTimelineAudioRequest) -> NativeAudioStatus {
        self.decode_generation.fetch_add(1, Ordering::AcqRel);
        let ready = if std::env::var("SHITATEYA_DISABLE_NATIVE_AUDIO").as_deref() == Ok("1") {
            false
        } else {
            self.ensure_device_stream()
        };

        let start_frame = ms_to_frames(req.start_ms);
        let total_frames = ms_to_frames(req.duration_ms).max(1);

        if let Ok(mut guard) = self.state.lock() {
            guard.generation = guard.generation.wrapping_add(1);
            guard.mode = NativeAudioMode::Timeline;
            guard.library_source = None;
            guard.ring.clear();
            guard.resample_phase = 1.0;
            guard.last_l = 0.0;
            guard.last_r = 0.0;
            guard.cur_l = 0.0;
            guard.cur_r = 0.0;
            guard.consumed_source_frame = start_frame.min(total_frames) as f64;
            guard.duration_frames = total_frames;
            guard.rate = if req.rate.is_finite() && req.rate != 0.0 {
                req.rate.clamp(-4.0, 4.0)
            } else {
                1.0
            };
            guard.volume = req.volume.clamp(0.0, 2.0);
            guard.muted = req.muted;
            guard.timeline_source = Some(TimelineSourceState {
                project_id: req.project_id,
                revision: req.revision,
                mix_preset: req.mix_preset,
                total_frames,
                next_fetch_frame: start_frame.min(total_frames),
                loop_playback: req.loop_playback,
            });
            guard.is_playing = ready && guard.rate > 0.0;
            guard.error = if ready {
                None
            } else {
                guard.device_error.clone().or_else(|| {
                    Some("音声出力デバイスが利用できないため再生できません".to_string())
                })
            };
            guard.meter = PcmMeterSnapshot::inactive();
        }
        self.status()
    }

    pub fn update_timeline_params(
        &self,
        revision: u32,
        mix_preset: Option<AudioMixPreset>,
        rate: f64,
        volume: f32,
        muted: bool,
        loop_playback: bool,
    ) -> NativeAudioStatus {
        if let Ok(mut guard) = self.state.lock() {
            guard.volume = volume.clamp(0.0, 2.0);
            guard.muted = muted;
            if muted {
                guard.meter = PcmMeterSnapshot::inactive();
            }
            if rate.is_finite() && rate != 0.0 {
                guard.rate = rate.clamp(-4.0, 4.0);
            }
            let current_frame = guard.consumed_source_frame.max(0.0).round() as u64;
            let mut flush_ring = false;
            if let Some(ref mut src) = guard.timeline_source {
                src.loop_playback = loop_playback;
                if src.revision != revision || src.mix_preset != mix_preset {
                    src.revision = revision;
                    src.mix_preset = mix_preset;
                    src.next_fetch_frame = current_frame.min(src.total_frames);
                    flush_ring = true;
                }
            }
            if flush_ring {
                guard.generation = guard.generation.wrapping_add(1);
                guard.ring.clear();
                guard.resample_phase = 1.0;
                guard.last_l = 0.0;
                guard.last_r = 0.0;
                guard.cur_l = 0.0;
                guard.cur_r = 0.0;
            }
        }
        self.status()
    }

    pub fn seek(&self, position_ms: u32) -> NativeAudioStatus {
        if let Ok(mut guard) = self.state.lock() {
            let target = ms_to_frames(position_ms).min(guard.duration_frames);
            guard.generation = guard.generation.wrapping_add(1);
            guard.consumed_source_frame = target as f64;
            guard.ring.clear();
            guard.resample_phase = 1.0;
            guard.last_l = 0.0;
            guard.last_r = 0.0;
            guard.cur_l = 0.0;
            guard.cur_r = 0.0;
            guard.meter = PcmMeterSnapshot::inactive();
            if let Some(ref mut src) = guard.timeline_source {
                src.next_fetch_frame = target;
            }
            if let Some(ref mut lib) = guard.library_source {
                lib.next_fetch_frame = target;
            }
        }
        self.status()
    }

    pub fn pause(&self) -> NativeAudioStatus {
        if let Ok(mut guard) = self.state.lock() {
            guard.is_playing = false;
            guard.meter = PcmMeterSnapshot::inactive();
        }
        self.status()
    }

    pub fn stop(&self) -> NativeAudioStatus {
        self.decode_generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut guard) = self.state.lock() {
            guard.generation = guard.generation.wrapping_add(1);
            guard.is_playing = false;
            guard.mode = NativeAudioMode::Idle;
            guard.ring.clear();
            guard.timeline_source = None;
            guard.library_source = None;
            guard.consumed_source_frame = 0.0;
            guard.duration_frames = 0;
            guard.error = None;
            guard.meter = PcmMeterSnapshot::inactive();
        }
        self.status()
    }

    /// Starts native OS playback for a registered Shared Asset Library audio entry.
    /// Uses a generation token so switching entries cancels any late decode cleanly.
    pub fn start_library_preview(&self, entry_id: String, start_ms: u32) -> NativeAudioStatus {
        let gen = self.decode_generation.fetch_add(1, Ordering::AcqRel) + 1;

        let ready = if std::env::var("SHITATEYA_DISABLE_NATIVE_AUDIO").as_deref() == Ok("1") {
            false
        } else {
            self.ensure_device_stream()
        };

        if let Ok(mut guard) = self.state.lock() {
            guard.generation = guard.generation.wrapping_add(1);
            guard.mode = NativeAudioMode::Library;
            guard.timeline_source = None;
            guard.library_source = None;
            guard.ring.clear();
            guard.is_playing = false;
            guard.consumed_source_frame = 0.0;
            guard.duration_frames = 0;
            guard.meter = PcmMeterSnapshot::inactive();
            if !ready {
                guard.error = guard.device_error.clone().or_else(|| {
                    Some("音声出力デバイスが利用できないため試聴できません".to_string())
                });
            } else {
                guard.error = None;
            }
        }
        if !ready {
            return self.status();
        }

        let (_entry, path) = match self.core.resolve_asset_library_file_by_id(&entry_id) {
            Ok(pair) => pair,
            Err(err) => {
                if self.decode_generation.load(Ordering::Acquire) == gen {
                    if let Ok(mut guard) = self.state.lock() {
                        guard.error =
                            Some(format!("共有ライブラリー音声ファイルを開けません: {err}"));
                        guard.is_playing = false;
                        guard.meter = PcmMeterSnapshot::inactive();
                    }
                }
                return self.status();
            }
        };

        let decoded = match self.core.decode_audio_file_pcm(&path.to_string_lossy()) {
            Ok(pcm) => pcm,
            Err(err) => {
                if self.decode_generation.load(Ordering::Acquire) == gen {
                    if let Ok(mut guard) = self.state.lock() {
                        guard.error = Some(err.to_string());
                        guard.is_playing = false;
                        guard.meter = PcmMeterSnapshot::inactive();
                    }
                }
                return self.status();
            }
        };

        // Ignore late decode if user switched assets or stopped playback while decoding.
        if self.decode_generation.load(Ordering::Acquire) != gen {
            return self.status();
        }

        let total_frames = (decoded.samples.len() / 2) as u64;
        if total_frames == 0 {
            if let Ok(mut guard) = self.state.lock() {
                guard.error = Some("音声ファイルに再生可能なデータがありません".to_string());
                guard.is_playing = false;
                guard.meter = PcmMeterSnapshot::inactive();
            }
            return self.status();
        }

        let start_frame = ms_to_frames(start_ms).min(total_frames);
        if let Ok(mut guard) = self.state.lock() {
            guard.generation = guard.generation.wrapping_add(1);
            guard.mode = NativeAudioMode::Library;
            guard.rate = 1.0;
            guard.muted = false;
            guard.ring.clear();
            guard.resample_phase = 1.0;
            guard.last_l = 0.0;
            guard.last_r = 0.0;
            guard.cur_l = 0.0;
            guard.cur_r = 0.0;
            guard.consumed_source_frame = start_frame as f64;
            guard.duration_frames = total_frames;
            guard.library_source = Some(LibrarySourceState {
                entry_id,
                pcm_interleaved: Arc::new(decoded.samples),
                total_frames,
                next_fetch_frame: start_frame,
            });
            guard.error = None;
            guard.is_playing = true;
        }
        self.status()
    }
}

impl Drop for NativeAudioEngine {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Release);
    }
}

fn producer_loop(
    core: Arc<ShitateyaApp>,
    state: Arc<Mutex<EngineSharedState>>,
    shutdown: Arc<AtomicBool>,
) {
    while !shutdown.load(Ordering::Acquire) {
        let task = {
            let Ok(mut guard) = state.lock() else {
                thread::sleep(PRODUCER_POLL_INTERVAL);
                continue;
            };
            if !guard.is_playing || guard.ring.free_frames() < PRODUCER_CHUNK_FRAMES {
                None
            } else {
                let gen = guard.generation;
                match guard.mode {
                    NativeAudioMode::Timeline => guard.timeline_source.as_ref().and_then(|src| {
                        if src.next_fetch_frame >= src.total_frames {
                            if src.loop_playback && src.total_frames > 0 {
                                Some(ProducerTask::Timeline {
                                    generation: gen,
                                    project_id: src.project_id.clone(),
                                    mix_preset: src.mix_preset,
                                    start_frame: 0,
                                    count: PRODUCER_CHUNK_FRAMES.min(src.total_frames as usize),
                                })
                            } else {
                                None
                            }
                        } else {
                            let rem = (src.total_frames - src.next_fetch_frame) as usize;
                            Some(ProducerTask::Timeline {
                                generation: gen,
                                project_id: src.project_id.clone(),
                                mix_preset: src.mix_preset,
                                start_frame: src.next_fetch_frame,
                                count: PRODUCER_CHUNK_FRAMES.min(rem),
                            })
                        }
                    }),
                    NativeAudioMode::Library => {
                        let st = &mut *guard;
                        if let Some(ref mut lib) = st.library_source {
                            if lib.next_fetch_frame >= lib.total_frames {
                                None
                            } else {
                                let rem = (lib.total_frames - lib.next_fetch_frame) as usize;
                                let take = PRODUCER_CHUNK_FRAMES.min(rem);
                                let start = (lib.next_fetch_frame as usize) * 2;
                                let end = start + take * 2;
                                if end <= lib.pcm_interleaved.len() {
                                    let pushed =
                                        st.ring.push_stereo(&lib.pcm_interleaved[start..end]);
                                    lib.next_fetch_frame += pushed as u64;
                                }
                                None
                            }
                        } else {
                            None
                        }
                    }
                    NativeAudioMode::Idle => None,
                }
            }
        };

        if let Some(ProducerTask::Timeline {
            generation,
            project_id,
            mix_preset,
            start_frame,
            count,
        }) = task
        {
            match core.render_timeline_audio_chunk(&project_id, start_frame, count, mix_preset) {
                Ok(chunk) => {
                    let mut should_sleep = false;
                    if let Ok(mut guard) = state.lock() {
                        if guard.generation == generation && guard.is_playing {
                            let pushed = guard.ring.push_stereo(&chunk.samples);
                            if pushed == 0 {
                                should_sleep = true;
                            } else if let Some(ref mut src) = guard.timeline_source {
                                src.next_fetch_frame = start_frame + pushed as u64;
                                if src.loop_playback
                                    && src.total_frames > 0
                                    && src.next_fetch_frame >= src.total_frames
                                {
                                    src.next_fetch_frame = 0;
                                }
                            }
                        }
                    }
                    if should_sleep {
                        thread::sleep(PRODUCER_POLL_INTERVAL);
                    }
                }
                Err(err) => {
                    if let Ok(mut guard) = state.lock() {
                        if guard.generation == generation {
                            guard.error =
                                Some(format!("タイムライン音声の生成に失敗しました: {err}"));
                            guard.is_playing = false;
                            guard.meter = PcmMeterSnapshot::inactive();
                        }
                    }
                }
            }
            continue;
        }

        thread::sleep(PRODUCER_POLL_INTERVAL);
    }
}

enum ProducerTask {
    Timeline {
        generation: u64,
        project_id: String,
        mix_preset: Option<AudioMixPreset>,
        start_frame: u64,
        count: usize,
    },
}
