//! 利用者シナリオ: DaVinci Resolve Fairlight 水準のバックエンド音声 DSP と音量オートメーション一致検証 (Issue #70)
//!
//! 検証するクローズ条件（すべて数値・実音声で検証）:
//! 1. クリップ単位の音量オートメーションキーフレーム（`volume_keyframes`）で BGM を途中で -14 dB へ下げて戻すと、
//!    確認再生（2048 フレームチャンク・SHAU 往復）と書き出し（PCM / 実 MP4）で同一の音量カーブになること。
//! 2. 3 バンド EQ（120 Hz ローシェルフ・1.2 kHz ピーキング・6.5 kHz ハイシェルフ）＋ハイパス（`low_cut_hz`）が
//!    マルチトーン合成信号の帯域別エネルギーを期待どおりの dB だけ変化させること。
//! 3. ダイナミックレンジコンプレッサー＋-0.5 dBFS ブリックウォールリミッターが、
//!    小声・大声のダイナミックレンジを縮めつつ全サンプルのピークを厳密に `<= 1.0`（音割れゼロ）に抑えること。
//! 4. 雑音低減（ヒステリシス付きスムーズノイズゲート／下方エキスパンダー）が、
//!    発話のない雑音区間の RMS を 10 dB 以上下げつつ発話区間を明瞭に保つこと。
//! 5. 同一トラックで重なる 2 クリップの等電力（sin/cos）クロスフェードが、
//!    つなぎ目のクリック／ポップ（サンプル間段差）を防ぎつつ中間点で音量落ち込みなく滑らかにつながること。
//! 6. `.sht` の後方互換永続化・再読込、クリップ分割／削除時の DSP 追従、Undo/Redo が正しく動作すること。

use std::collections::HashMap;
use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    decode_audio_chunk_binary, encode_audio_chunk_binary, mix_audio_window, AudioCompressorSpec,
    AudioEqSpec, AudioMixPlan, AudioMixPreset, AudioNoiseReductionSpec, AudioVolumeKeyframe,
    ClipAudioDspSpec, ClipColorAdjustment, ClipPlacementMode, ClipTransform, DecodedClipAudio,
    TimelineClip, TimelineSequence, VideoExportSpec, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
    DEFAULT_PREVIEW_CHUNK_FRAMES,
};

const SAMPLE_RATE: usize = AUDIO_SAMPLE_RATE as usize;
const CHANNELS: usize = AUDIO_CHANNELS;

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_audio_dsp_70_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("scratch dir created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

/// Writes a 48 kHz stereo 16-bit PCM WAV file directly from interleaved `f32` samples
/// (deterministic, zero external dependency).
fn write_stereo_wav_f32(path: &Path, interleaved: &[f32]) {
    let num_samples = interleaved.len();
    let data_bytes = (num_samples * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = AUDIO_SAMPLE_RATE * (CHANNELS as u32) * 2;
    let block_align = (CHANNELS as u16) * 2;

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    out.extend_from_slice(&(CHANNELS as u16).to_le_bytes());
    out.extend_from_slice(&AUDIO_SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in interleaved {
        let clamped = sample.clamp(-1.0, 1.0);
        let q = (clamped * 32767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    fs::write(path, out).expect("write wav");
}

/// Decodes an exported MP4/audio file into 48 kHz stereo interleaved `f32` PCM via `ffmpeg`.
fn decode_media_to_f32(path: &Path) -> Vec<f32> {
    let out = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path.to_str().expect("utf8 path"),
            "-vn",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_f32le",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .expect("ffmpeg decode");
    assert!(
        out.status.success(),
        "ffmpeg decode failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect()
}

fn new_audio_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn export_spec(output_path: &Path) -> VideoExportSpec {
    VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn rms_db_window(interleaved: &[f32], start_sec: f64, end_sec: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    assert!(end_frame > start_frame, "non-empty measurement window");
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let l = f64::from(interleaved[frame * CHANNELS]);
        let r = f64::from(interleaved[frame * CHANNELS + 1]);
        sum_sq += 0.5 * (l * l + r * r);
        count += 1;
    }
    let rms = (sum_sq / count as f64).sqrt();
    20.0 * rms.max(1e-9).log10()
}

fn peak_abs(interleaved: &[f32]) -> f32 {
    interleaved.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()))
}

/// Computes narrowband DFT magnitude (dB) at exact frequency `target_hz` on the left channel
/// over `[start_sec, end_sec]` with Hann windowing.
fn tone_energy_db(interleaved: &[f32], start_sec: f64, end_sec: f64, target_hz: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    let n = end_frame - start_frame;
    assert!(n > 64);

    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    let mut win_sum = 0.0_f64;
    for k in 0..n {
        let x = f64::from(interleaved[(start_frame + k) * CHANNELS]);
        let w = 0.5 * (1.0 - (2.0 * PI * k as f64 / (n - 1) as f64).cos());
        let phase = 2.0 * PI * target_hz * (k as f64) / (SAMPLE_RATE as f64);
        re += x * w * phase.cos();
        im -= x * w * phase.sin();
        win_sum += w;
    }
    let mag = 2.0 * (re * re + im * im).sqrt() / win_sum;
    20.0 * mag.max(1e-9).log10()
}

fn stitch_preview_chunks(app: &ShitateyaApp, project_id: &str, total_frames: usize) -> Vec<f32> {
    let mut stitched = Vec::with_capacity(total_frames * CHANNELS);
    let mut cursor = 0_usize;
    while cursor < total_frames {
        let take = DEFAULT_PREVIEW_CHUNK_FRAMES.min(total_frames - cursor);
        let chunk = app
            .render_timeline_audio_chunk(project_id, cursor as u64, take, None)
            .expect("render preview chunk");
        let wire = encode_audio_chunk_binary(&chunk);
        let decoded = decode_audio_chunk_binary(&wire).expect("decode SHAU chunk");
        assert_eq!(decoded.frame_count, take);
        stitched.extend_from_slice(&decoded.samples);
        cursor += take;
    }
    stitched
}

fn make_sine_pcm(duration_sec: f64, freqs: &[(f64, f64)]) -> Vec<f32> {
    let frames = (duration_sec * SAMPLE_RATE as f64).round() as usize;
    let mut out = Vec::with_capacity(frames * CHANNELS);
    for n in 0..frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let mut s = 0.0_f64;
        for &(freq, amp) in freqs {
            s += amp * (2.0 * PI * freq * t).sin();
        }
        let v = s as f32;
        out.push(v);
        out.push(v);
    }
    out
}

#[test]
fn scenario_1_volume_automation_keyframes_preview_and_export_parity() {
    let dir = ScratchDir::new("volume_kfs");
    let bgm_wav = dir.path("bgm_440.wav");
    write_stereo_wav_f32(&bgm_wav, &make_sine_pcm(5.0, &[(440.0, 0.5)]));

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "Volume Automation".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project")
        .document
        .id;

    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        new_audio_clip("clip_bgm", "BGM", &bgm_wav, 0, 5_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add bgm");

    let dsp = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, 0.0),
            AudioVolumeKeyframe::smooth(1_500, 0.0),
            AudioVolumeKeyframe::smooth(2_000, -14.0),
            AudioVolumeKeyframe::smooth(3_500, -14.0),
            AudioVolumeKeyframe::linear(4_000, 0.0),
        ],
        ..Default::default()
    };
    app.set_clip_audio_dsp(&project_id, "clip_bgm", dsp, "gui")
        .expect("set volume automation");

    // 1. Pure Rust unified mixer check (preview chunks vs export PCM must be 100% bit-identical)
    if ffmpeg_available() {
        let export_pcm = app
            .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
            .expect("export pcm");
        let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
        assert_eq!(
            preview_pcm, export_pcm.samples,
            "確認再生チャンクと書き出し前 PCM が音量オートメーション込みでビット完全一致すること"
        );

        let pre_duck_db = rms_db_window(&export_pcm.samples, 0.4, 1.2);
        let ducked_db = rms_db_window(&export_pcm.samples, 2.2, 3.2);
        let recovered_db = rms_db_window(&export_pcm.samples, 4.2, 4.8);
        let drop_db = ducked_db - pre_duck_db;
        let recovery_diff_db = (recovered_db - pre_duck_db).abs();

        assert!(
            (drop_db - (-14.0)).abs() < 0.25,
            "t=2.2..3.2s の音量低下が -14 dB であること (実測 {drop_db:.2} dB)"
        );
        assert!(
            recovery_diff_db < 0.25,
            "t=4.2..4.8s で 0 dB に復帰すること (差 {recovery_diff_db:.2} dB)"
        );

        // 2. Real FFmpeg MP4 export parity check
        let mp4 = dir.path("volume_automation.mp4");
        let outcome = app
            .export_video(&project_id, &export_spec(&mp4))
            .expect("export mp4");
        assert!(outcome.executed_ffmpeg);
        let mp4_pcm = decode_media_to_f32(&mp4);
        let mp4_pre = rms_db_window(&mp4_pcm, 0.4, 1.2);
        let mp4_duck = rms_db_window(&mp4_pcm, 2.2, 3.2);
        let mp4_rec = rms_db_window(&mp4_pcm, 4.2, 4.8);
        assert!(
            ((mp4_duck - mp4_pre) - (-14.0)).abs() < 0.8,
            "書き出した MP4 でも -14 dB ダッキングが反映されていること (実測 {:.2} dB)",
            mp4_duck - mp4_pre
        );
        assert!(
            (mp4_rec - mp4_pre).abs() < 0.8,
            "書き出した MP4 でも 4.0s 以降に 0 dB へ戻ること (実測差 {:.2} dB)",
            mp4_rec - mp4_pre
        );
    }
}

#[test]
fn scenario_2_three_band_eq_and_hpf_band_energy_shifts() {
    // Pure-Rust deterministic multi-tone test (40Hz rumble + 100Hz low + 1200Hz mid + 8000Hz high)
    let multi_tone = make_sine_pcm(
        2.0,
        &[
            (40.0, 0.15),
            (100.0, 0.20),
            (1_200.0, 0.20),
            (8_000.0, 0.20),
        ],
    );
    let mut seq = TimelineSequence::default_studio_layout("proj_eq".to_string(), 160, 90, 24);
    seq.tracks
        .iter_mut()
        .find(|t| t.id == "a_ambient")
        .unwrap()
        .clips
        .push(new_audio_clip(
            "voice_eq",
            "Voice",
            Path::new("voice.wav"),
            0,
            2_000,
        ));

    let mut decoded = HashMap::new();
    decoded.insert(
        "voice_eq".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(multi_tone)),
    );

    let dry_plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
    let dry = mix_audio_window(&dry_plan, &decoded, 0, 2 * SAMPLE_RATE);
    let dry_40 = tone_energy_db(&dry.samples, 0.4, 1.8, 40.0);
    let dry_100 = tone_energy_db(&dry.samples, 0.4, 1.8, 100.0);
    let dry_1200 = tone_energy_db(&dry.samples, 0.4, 1.8, 1_200.0);
    let dry_8000 = tone_energy_db(&dry.samples, 0.4, 1.8, 8_000.0);

    // 1. Low-shelf boost (+6 dB), mid peaking cut (-9 dB), high-shelf cut (-8 dB)
    seq.set_clip_audio_dsp(
        "voice_eq",
        ClipAudioDspSpec {
            eq: AudioEqSpec {
                enabled: true,
                low_cut_hz: None,
                low_gain_db: 6.0,
                mid_gain_db: -9.0,
                high_gain_db: -8.0,
            },
            ..Default::default()
        },
    )
    .expect("set 3-band eq");

    let eq_plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
    let wet = mix_audio_window(&eq_plan, &decoded, 0, 2 * SAMPLE_RATE);

    let delta_100 = tone_energy_db(&wet.samples, 0.4, 1.8, 100.0) - dry_100;
    let delta_1200 = tone_energy_db(&wet.samples, 0.4, 1.8, 1_200.0) - dry_1200;
    let delta_8000 = tone_energy_db(&wet.samples, 0.4, 1.8, 8_000.0) - dry_8000;

    assert!(
        delta_100 > 3.0 && delta_100 < 6.5,
        "100Hz がローシェルフ +6dB で明確に増加すること (実測 {delta_100:+.2} dB)"
    );
    assert!(
        (delta_1200 - (-9.0)).abs() < 0.6,
        "1.2kHz がピーキング -9dB で約 -9 dB 減衰すること (実測 {delta_1200:+.2} dB)"
    );
    assert!(
        delta_8000 < -4.5 && delta_8000 > -8.5,
        "8kHz がハイシェルフ -8dB で明確に減衰すること (実測 {delta_8000:+.2} dB)"
    );

    // Verify chunked preview rendering matches full rendering bit-for-bit across biquad state!
    let mut chunked = Vec::with_capacity(wet.samples.len());
    let mut cursor = 0_usize;
    while cursor < 2 * SAMPLE_RATE {
        let take = DEFAULT_PREVIEW_CHUNK_FRAMES.min(2 * SAMPLE_RATE - cursor);
        let ch = mix_audio_window(&eq_plan, &decoded, cursor as u64, take);
        chunked.extend_from_slice(&ch.samples);
        cursor += take;
    }
    assert_eq!(
        chunked, wet.samples,
        "IIR Biquad EQ 適用時も分割プレビューと一括書き出しがビット完全一致すること"
    );

    // 2. High-pass rumble filter (120 Hz HPF) cuts 40 Hz by >= 15 dB while leaving 1.2 kHz flat
    seq.set_clip_audio_dsp(
        "voice_eq",
        ClipAudioDspSpec {
            eq: AudioEqSpec {
                enabled: true,
                low_cut_hz: Some(120.0),
                low_gain_db: 0.0,
                mid_gain_db: 0.0,
                high_gain_db: 0.0,
            },
            ..Default::default()
        },
    )
    .expect("set hpf");
    let hpf_plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
    let hpf_out = mix_audio_window(&hpf_plan, &decoded, 0, 2 * SAMPLE_RATE);
    let hpf_delta_40 = tone_energy_db(&hpf_out.samples, 0.4, 1.8, 40.0) - dry_40;
    let hpf_delta_1200 = tone_energy_db(&hpf_out.samples, 0.4, 1.8, 1_200.0) - dry_1200;
    assert!(
        hpf_delta_40 <= -15.0,
        "120Hz HPF で 40Hz 低域ノイズが 15 dB 以上減衰すること (実測 {hpf_delta_40:+.2} dB)"
    );
    assert!(
        hpf_delta_1200.abs() < 0.3,
        "120Hz HPF で 1.2kHz 発話帯域がフラットに保たれること (実測 {hpf_delta_1200:+.2} dB)"
    );
}

#[test]
fn scenario_3_compressor_shrinks_dynamic_range_and_brickwall_limiter_prevents_clipping() {
    let dir = ScratchDir::new("comp_limiter");
    // 3.0s signal: [0..1.5s] quiet speech (-26 dBFS, amp 0.05), [1.5..3.0s] loud speech (-2 dBFS, amp 0.794)
    let frames = 3 * SAMPLE_RATE;
    let mut pcm = Vec::with_capacity(frames * CHANNELS);
    for n in 0..frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let amp = if t < 1.5 { 0.05 } else { 0.794 };
        let s = (amp * (2.0 * PI * 440.0 * t).sin()) as f32;
        pcm.push(s);
        pcm.push(s);
    }
    let wav_path = dir.path("dynamic_voice.wav");
    write_stereo_wav_f32(&wav_path, &pcm);

    let mut seq = TimelineSequence::default_studio_layout("proj_comp".to_string(), 160, 90, 24);
    seq.tracks
        .iter_mut()
        .find(|t| t.id == "a_ambient")
        .unwrap()
        .clips
        .push(new_audio_clip("voice_dyn", "Voice", &wav_path, 0, 3_000));

    let mut decoded = HashMap::new();
    decoded.insert(
        "voice_dyn".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(pcm)),
    );

    let dry = mix_audio_window(
        &AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix),
        &decoded,
        0,
        frames,
    );
    let dry_quiet = rms_db_window(&dry.samples, 0.3, 1.3);
    let dry_loud = rms_db_window(&dry.samples, 1.8, 2.8);
    let dry_range = dry_loud - dry_quiet;
    assert!(
        dry_range > 22.0,
        "入力素材のダイナミックレンジが 22 dB 超であること (実測 {dry_range:.2} dB)"
    );

    // Enable aggressive compressor + heavy +12 dB makeup gain (would clip far past 1.0 without brickwall limiter)
    let comp_dsp = ClipAudioDspSpec {
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: -20.0,
            ratio: 6.0,
            attack_ms: 5.0,
            release_ms: 80.0,
            makeup_gain_db: 12.0,
        },
        ..Default::default()
    };
    seq.set_clip_audio_dsp("voice_dyn", comp_dsp.clone())
        .expect("set compressor");

    let wet_plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
    let wet = mix_audio_window(&wet_plan, &decoded, 0, frames);
    let wet_quiet = rms_db_window(&wet.samples, 0.3, 1.3);
    let wet_loud = rms_db_window(&wet.samples, 1.8, 2.8);
    let wet_range = wet_loud - wet_quiet;
    let max_peak = peak_abs(&wet.samples);

    assert!(
        wet_range <= dry_range - 10.0,
        "コンプレッサーにより大小の音量差が 10 dB 以上縮むこと (前 {dry_range:.2} dB -> 後 {wet_range:.2} dB)"
    );
    assert!(
        max_peak <= 0.946 && !wet.master_clipping,
        "ブリックウォールリミッター (-0.5 dBFS) により音割れゼロであること (peak={max_peak:.5}, clipping={})",
        wet.master_clipping
    );

    // Real MP4 export check
    if ffmpeg_available() {
        let app = ShitateyaApp::new();
        let project_id = app
            .create_project(
                "Compressor Export".to_string(),
                CanvasSpec {
                    width: 160,
                    height: 90,
                    fps: 24,
                    background_hex: "#000000".to_string(),
                },
                "gui",
            )
            .expect("project")
            .document
            .id;
        app.add_timeline_clip(
            &project_id,
            "a_ambient",
            new_audio_clip("voice_dyn", "Voice", &wav_path, 0, 3_000),
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add clip");
        app.set_clip_audio_dsp(&project_id, "voice_dyn", comp_dsp, "gui")
            .expect("set comp");

        let mp4 = dir.path("compressed.mp4");
        app.export_video(&project_id, &export_spec(&mp4))
            .expect("export compressed mp4");
        let mp4_pcm = decode_media_to_f32(&mp4);
        let mp4_range = rms_db_window(&mp4_pcm, 1.8, 2.8) - rms_db_window(&mp4_pcm, 0.3, 1.3);
        let mp4_peak = peak_abs(&mp4_pcm);
        assert!(
            mp4_range <= dry_range - 9.0,
            "書き出した MP4 でもダイナミックレンジが縮小していること (実測 {mp4_range:.2} dB)"
        );
        assert!(
            mp4_peak <= 1.0,
            "書き出した MP4 でも音割れがないこと (peak={mp4_peak:.5})"
        );
    }
}

#[test]
fn scenario_4_noise_reduction_suppresses_quiet_floor_while_preserving_speech() {
    // 4.0s clip:
    //   [0.0..1.0s] noise floor only (~ -36 dBFS)
    //   [1.0..2.0s] speech burst (-10 dBFS) + noise
    //   [2.0..3.0s] noise-only gap (~ -36 dBFS)
    //   [3.0..4.0s] speech burst (-10 dBFS) + noise
    let frames = 4 * SAMPLE_RATE;
    let mut pcm = Vec::with_capacity(frames * CHANNELS);
    let mut rng_state: u64 = 0x1234_5678_9abc_def0;
    for n in 0..frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        // Deterministic LCG broadband noise around -36 dBFS RMS (~0.027 peak -> ~0.0156 RMS)
        rng_state = rng_state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let white = ((rng_state >> 33) as f64 / (u32::MAX as f64 / 2.0)) - 1.0;
        let noise = white * 0.025;
        let speech = if (1.0..2.0).contains(&t) || (3.0..4.0).contains(&t) {
            0.35 * (2.0 * PI * 320.0 * t).sin() + 0.15 * (2.0 * PI * 960.0 * t).sin()
        } else {
            0.0
        };
        let s = (speech + noise) as f32;
        pcm.push(s);
        pcm.push(s);
    }

    let mut seq = TimelineSequence::default_studio_layout("proj_nr".to_string(), 160, 90, 24);
    seq.tracks
        .iter_mut()
        .find(|t| t.id == "a_ambient")
        .unwrap()
        .clips
        .push(new_audio_clip(
            "noisy_voice",
            "Noisy Voice",
            Path::new("noisy.wav"),
            0,
            4_000,
        ));

    let mut decoded = HashMap::new();
    decoded.insert(
        "noisy_voice".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(pcm)),
    );

    let dry = mix_audio_window(
        &AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix),
        &decoded,
        0,
        frames,
    );
    let dry_noise_gap = rms_db_window(&dry.samples, 2.3, 2.9);
    let dry_speech_1 = rms_db_window(&dry.samples, 1.2, 1.8);
    let dry_speech_2 = rms_db_window(&dry.samples, 3.2, 3.8);

    seq.set_clip_audio_dsp(
        "noisy_voice",
        ClipAudioDspSpec {
            noise_reduction: AudioNoiseReductionSpec {
                enabled: true,
                strength: 0.75,
                floor_db: -28.0,
            },
            ..Default::default()
        },
    )
    .expect("set noise reduction");

    let wet_plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
    let wet = mix_audio_window(&wet_plan, &decoded, 0, frames);
    let wet_noise_gap = rms_db_window(&wet.samples, 2.3, 2.9);
    let wet_speech_1 = rms_db_window(&wet.samples, 1.2, 1.8);
    let wet_speech_2 = rms_db_window(&wet.samples, 3.2, 3.8);

    let noise_drop_db = dry_noise_gap - wet_noise_gap;
    assert!(
        noise_drop_db >= 10.0,
        "無発話区間の雑音が 10 dB 以上低減されること (前 {dry_noise_gap:.2} dBFS -> 後 {wet_noise_gap:.2} dBFS, 減衰 {noise_drop_db:.2} dB)"
    );
    assert!(
        (wet_speech_1 - dry_speech_1).abs() < 1.0 && (wet_speech_2 - dry_speech_2).abs() < 1.0,
        "発話区間の音量が明瞭に維持されること (区間1差 {:.2} dB, 区間2差 {:.2} dB)",
        wet_speech_1 - dry_speech_1,
        wet_speech_2 - dry_speech_2
    );

    // Chunked preview parity check
    let mut chunked = Vec::with_capacity(wet.samples.len());
    let mut cursor = 0_usize;
    while cursor < frames {
        let take = DEFAULT_PREVIEW_CHUNK_FRAMES.min(frames - cursor);
        let ch = mix_audio_window(&wet_plan, &decoded, cursor as u64, take);
        chunked.extend_from_slice(&ch.samples);
        cursor += take;
    }
    assert_eq!(chunked, wet.samples);
}

#[test]
fn scenario_5_equal_power_crossfade_zero_click_and_constant_power() {
    // Two overlapping clips on the same track `a_bgm`:
    //   Clip A: [0..2000ms] 440Hz sine (amp 0.6)
    //   Clip B: [1500..3500ms] 660Hz cosine (starts at peak +0.6 to maximize hard-cut click!)
    let frames_b = 2 * SAMPLE_RATE;
    let pcm_a = make_sine_pcm(2.0, &[(440.0, 0.6)]);
    let mut pcm_b = Vec::with_capacity(frames_b * CHANNELS);
    for n in 0..frames_b {
        let t = n as f64 / SAMPLE_RATE as f64;
        // Cosine starts immediately at +0.6 at t=0, creating a severe +0.6 click without crossfade
        let s = (0.6 * (2.0 * PI * 660.0 * t).cos()) as f32;
        pcm_b.push(s);
        pcm_b.push(s);
    }

    let mut seq = TimelineSequence::default_studio_layout("proj_xfade".to_string(), 160, 90, 24);
    let bgm = seq.tracks.iter_mut().find(|t| t.id == "a_bgm").unwrap();
    bgm.clips.push(new_audio_clip(
        "clip_a",
        "Clip A",
        Path::new("a.wav"),
        0,
        2_000,
    ));
    bgm.clips.push(new_audio_clip(
        "clip_b",
        "Clip B",
        Path::new("b.wav"),
        1_500,
        2_000,
    ));

    let mut decoded = HashMap::new();
    decoded.insert(
        "clip_a".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(pcm_a)),
    );
    decoded.insert(
        "clip_b".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(pcm_b)),
    );

    let total_frames = (3.5 * SAMPLE_RATE as f64) as usize;
    let hard_mix = mix_audio_window(
        &AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix),
        &decoded,
        0,
        total_frames,
    );

    // Enable equal-power crossfade on Clip B (500ms); outgoing Clip A pairs automatically!
    seq.set_clip_audio_dsp(
        "clip_b",
        ClipAudioDspSpec {
            crossfade_in_ms: 500,
            ..Default::default()
        },
    )
    .expect("set crossfade_in_ms");

    let xfade_mix = mix_audio_window(
        &AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix),
        &decoded,
        0,
        total_frames,
    );

    // Measure max sample-to-sample jump around both seam boundaries (1500ms and 2000ms)
    let max_delta_around = |samples: &[f32], center_ms: u32| -> f32 {
        let center_frame = (u64::from(center_ms) * 48) as usize;
        let lo = center_frame.saturating_sub(16);
        let hi = (center_frame + 16).min(samples.len() / CHANNELS - 1);
        let mut max_d = 0.0_f32;
        for f in lo..hi {
            let d = (samples[(f + 1) * CHANNELS] - samples[f * CHANNELS]).abs();
            if d > max_d {
                max_d = d;
            }
        }
        max_d
    };

    let hard_jump = max_delta_around(&hard_mix.samples, 1_500);
    let xfade_jump_in = max_delta_around(&xfade_mix.samples, 1_500);
    let xfade_jump_out = max_delta_around(&xfade_mix.samples, 2_000);

    assert!(
        hard_jump > 0.5,
        "クロスフェード無しでは 1500ms つなぎ目に大きな段差が出ること (hard_jump={hard_jump:.4})"
    );
    assert!(
        xfade_jump_in < 0.08 && xfade_jump_out < 0.08,
        "等電力クロスフェードによりつなぎ目のクリック段差が解消されること (in={xfade_jump_in:.4}, out={xfade_jump_out:.4})"
    );

    // Verify constant power at midpoint (1650..1850ms) vs pure Clip A (500..1000ms)
    let clip_a_rms = rms_db_window(&xfade_mix.samples, 0.5, 1.0);
    let mid_xfade_rms = rms_db_window(&xfade_mix.samples, 1.65, 1.85);
    let clip_b_rms = rms_db_window(&xfade_mix.samples, 2.5, 3.0);
    assert!(
        (mid_xfade_rms - clip_a_rms).abs() < 0.8 && (mid_xfade_rms - clip_b_rms).abs() < 0.8,
        "等電力 sin/cos 曲線によりクロスフェード中間点で音量が落ち込まないこと (A={clip_a_rms:.2}, mid={mid_xfade_rms:.2}, B={clip_b_rms:.2})"
    );
}

#[test]
fn scenario_6_sht_persistence_backwards_compat_split_remove_and_undo() {
    let dir = ScratchDir::new("persist_70");
    let wav = dir.path("voice.wav");
    write_stereo_wav_f32(&wav, &make_sine_pcm(4.0, &[(440.0, 0.4)]));

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "Audio DSP Persist".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project")
        .document
        .id;
    app.add_timeline_clip(
        &project_id,
        "a_ambient",
        new_audio_clip("voice_1", "Voice 1", &wav, 0, 4_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip");

    let expected_dsp = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, 0.0),
            AudioVolumeKeyframe::smooth(1_000, -6.0),
            AudioVolumeKeyframe::linear(3_000, 0.0),
        ],
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(90.0),
            low_gain_db: -3.0,
            mid_gain_db: 2.5,
            high_gain_db: -1.5,
        },
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: -16.0,
            ratio: 3.5,
            attack_ms: 8.0,
            release_ms: 100.0,
            makeup_gain_db: 4.0,
        },
        noise_reduction: AudioNoiseReductionSpec {
            enabled: true,
            strength: 0.6,
            floor_db: -38.0,
        },
        crossfade_in_ms: 200,
        crossfade_out_ms: 300,
        ..Default::default()
    };

    app.set_clip_audio_dsp(&project_id, "voice_1", expected_dsp.clone(), "gui")
        .expect("set dsp");

    // Save & reload `.sht`
    let sht_path = dir.path("dsp_project.sht");
    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save sht");

    let reloaded = ShitateyaApp::new();
    let reopened = reloaded
        .open_project_from_path(sht_path.to_str().unwrap(), "gui")
        .expect("open sht");
    let reloaded_seq = reloaded
        .get_timeline(&reopened.document.id)
        .expect("reloaded timeline");
    assert_eq!(reloaded_seq.clip_audio_dsp("voice_1"), expected_dsp);

    // Verify legacy `.sht` without `clip_audio_dsp` deserializes cleanly
    let raw_json = fs::read_to_string(&sht_path).expect("read sht");
    let mut val: serde_json::Value = serde_json::from_str(&raw_json).expect("parse json");
    val["timeline"]
        .as_object_mut()
        .expect("timeline obj")
        .remove("clip_audio_dsp");
    let legacy_path = dir.path("legacy.sht");
    fs::write(&legacy_path, serde_json::to_string_pretty(&val).unwrap()).expect("write legacy");
    let legacy_app = ShitateyaApp::new();
    let legacy_open = legacy_app
        .open_project_from_path(legacy_path.to_str().unwrap(), "gui")
        .expect("open legacy sht");
    let legacy_seq = legacy_app
        .get_timeline(&legacy_open.document.id)
        .expect("legacy timeline");
    assert!(legacy_seq.clip_audio_dsp("voice_1").is_default());

    // Split clip at 2000ms -> keyframes split & EQ/compressor/NR inherited
    let (split_seq, right_id) = app
        .split_timeline_clip(&project_id, "a_ambient", "voice_1", 2_000, None, "gui")
        .expect("split clip");
    let left_dsp = split_seq.clip_audio_dsp("voice_1");
    let right_dsp = split_seq.clip_audio_dsp(&right_id);
    // Issue #695: boundary interpolated keyframe (-3.0 dB at 2000ms midpoint) is preserved on both halves.
    assert_eq!(left_dsp.volume_keyframes.len(), 3);
    assert_eq!(right_dsp.volume_keyframes.len(), 2);
    assert_eq!(left_dsp.volume_keyframes[2].time_ms, 2_000);
    assert_eq!(right_dsp.volume_keyframes[0].time_ms, 0);
    assert_eq!(right_dsp.volume_keyframes[1].time_ms, 1_000);
    assert!((left_dsp.volume_keyframes[2].gain_db - (-3.0)).abs() < 1e-6);
    assert!((right_dsp.volume_keyframes[0].gain_db - (-3.0)).abs() < 1e-6);
    assert_eq!(left_dsp.eq, expected_dsp.eq);
    assert_eq!(right_dsp.eq, expected_dsp.eq);
    assert_eq!(left_dsp.crossfade_out_ms, 0);
    assert_eq!(right_dsp.crossfade_in_ms, 0);

    // Undo split, then undo set_clip_audio_dsp -> returns to neutral default
    app.undo(&project_id, "gui").expect("undo split");
    assert_eq!(
        app.get_timeline(&project_id)
            .unwrap()
            .clip_audio_dsp("voice_1"),
        expected_dsp
    );
    app.undo(&project_id, "gui").expect("undo dsp");
    assert!(app
        .get_timeline(&project_id)
        .unwrap()
        .clip_audio_dsp("voice_1")
        .is_default());
    app.redo(&project_id, "gui").expect("redo dsp");
    assert_eq!(
        app.get_timeline(&project_id)
            .unwrap()
            .clip_audio_dsp("voice_1"),
        expected_dsp
    );

    // Remove clip -> cleans up clip_audio_dsp map
    let after_remove = app
        .remove_timeline_clip(&project_id, "a_ambient", "voice_1", "gui")
        .expect("remove clip");
    assert!(after_remove.clip_audio_dsp.is_empty());
}
