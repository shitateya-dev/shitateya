//! 利用者シナリオ: real-video-qa-v7 で検出された実素材音声・VFR 映像不具合 3 件の修正検証（Issue #354 / #355 / #356）
//!
//! 1. Issue #354（リバーブ・ピンポンエコーのクリップ終端後テール減衰）:
//!    - 2400ms タイムライン上で先頭 400ms に切り出した実音声バーストへホール残響（`wet_mix=0.45, decay_sec=1.5`）
//!      を設定したとき、クリップ終了直後 `0.50..0.90s` に `-45 dBFS` 以上の残響テールが残り、
//!      `0.50..0.90s > 0.90..1.40s > 1.40..2.00s` へ単調減衰すること（確認再生 PCM と書き出し MP4 の双方で一致）。
//!    - 2000ms タイムライン上で 250ms に切り出した左チャネル単発バーストへピンポン反響（`delay_ms=250, feedback=0.4`）
//!      を設定したとき、クリップ終端後の `+250ms` に右チャネル第 1 反響、`+500ms` に左チャネル第 2 反響が
//!      確認再生 PCM と書き出し MP4 の双方で観測できること。
//!
//! 2. Issue #355（映像トラック `v1` 内蔵音声による自動音量調整／ダッキング）:
//!    - `v1` に `0..1000ms` 静止画、`1000..2500ms` 440Hz 音声付き動画クリップ、`2500..4000ms` 静止画を配置し、
//!      `a_bgm` に `0..4000ms` の 220Hz BGM を置き、`trigger=v1, target=a_bgm, attenuation_db=-12.0` を設定したとき、
//!      事前点検 `ok=true`・書き出し要約 `ducking_rules=1` で一致し、確認再生 PCM と書き出し MP4 の双方で
//!      動画音声区間 `1.2..2.2s` のみ BGM が `-12 ± 2 dB` 減衰し、静止画区間は `0 dB` 基準へ戻ること。
//!
//! 3. Issue #356（スマートフォン撮影 VFR 動画の確認静止画と書き出し MP4 の 1 コマずれ解消）:
//!    - `29.964 fps` VFR 動画（フレームごとに横移動するカラーバー描画）を 30fps タイムラインへ配置したとき、
//!      `source_in_ms=0`（500ms / 1500ms / 2500ms）および途中トリム `source_in_ms=2000ms`（0ms / 500ms / 1500ms / 2500ms）
//!      の全時点で確認静止画と書き出し MP4 が同一フレームで一致（`PSNR >= 35.0 dB`、1 コマ前より明確に高一致）すること。

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    decode_audio_chunk_binary, encode_audio_chunk_binary, AudioEchoSpec, AudioMixPreset,
    AudioReverbSpec, ClipAudioDspSpec, ClipColorAdjustment, ClipPlacementMode, ClipTransform,
    DuckingRule, ExportQuality, TimelineClip, VideoEncodingSettings, VideoExportSpec,
    AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, DEFAULT_PREVIEW_CHUNK_FRAMES,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

const SAMPLE_RATE: usize = AUDIO_SAMPLE_RATE as usize;
const CHANNELS: usize = AUDIO_CHANNELS;

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa_v7_354_356_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scenario scratch dir");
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
    resolve_media_binary(MediaBinary::Ffmpeg).is_ok()
}

fn run_ffmpeg(args: &[&str]) {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out = Command::new(&ffmpeg.path)
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("run ffmpeg");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn save_solid_jpeg(path: &Path, width: u32, height: u32, rgb: [u8; 3]) {
    let img = RgbaImage::from_pixel(width, height, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    image::DynamicImage::ImageRgba8(img)
        .to_rgb8()
        .save_with_format(path, ImageFormat::Jpeg)
        .expect("save jpeg");
}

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
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&(CHANNELS as u16).to_le_bytes());
    out.extend_from_slice(&AUDIO_SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in interleaved {
        let q = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    fs::write(path, out).expect("write stereo wav");
}

fn decode_media_audio_f32(path: &Path) -> Vec<f32> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out = Command::new(&ffmpeg.path)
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
        .expect("decode mp4 audio");
    assert!(
        out.status.success(),
        "ffmpeg audio decode failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect()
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
    20.0 * (sum_sq / count as f64).sqrt().max(1e-12).log10()
}

fn channel_rms_db(interleaved: &[f32], start_sec: f64, end_sec: f64, channel: usize) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    assert!(end_frame > start_frame, "non-empty measurement window");
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let s = f64::from(interleaved[frame * CHANNELS + channel]);
        sum_sq += s * s;
        count += 1;
    }
    20.0 * (sum_sq / count as f64).sqrt().max(1e-12).log10()
}

fn side_rms_db(interleaved: &[f32], start_sec: f64, end_sec: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    assert!(end_frame > start_frame);
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let l = f64::from(interleaved[frame * CHANNELS]);
        let r = f64::from(interleaved[frame * CHANNELS + 1]);
        let side = 0.5 * (l - r);
        sum_sq += side * side;
        count += 1;
    }
    20.0 * (sum_sq / count as f64).sqrt().max(1e-12).log10()
}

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
    20.0 * mag.max(1e-12).log10()
}

fn peak_abs(interleaved: &[f32]) -> f32 {
    interleaved.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()))
}

fn make_clip(
    id: &str,
    path: &Path,
    start_ms: u32,
    duration_ms: u32,
    source_in_ms: u32,
    muted: bool,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn draft_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        ..VideoEncodingSettings::default()
    }
}

fn extract_mp4_frame_by_index(mp4_path: &Path, frame_idx: u32) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let output = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("mp4 path utf8"),
            "-vf",
            &format!("select=eq(n\\,{frame_idx})"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("extract exact mp4 frame");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "failed to extract frame #{frame_idx} from {}: {}",
        mp4_path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .expect("decode png")
        .to_rgba8()
}

fn compute_psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sq = 0.0_f64;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            let d = f64::from(pa[ch]) - f64::from(pb[ch]);
            sq += d * d;
            count += 1;
        }
    }
    let mse = sq / count.max(1) as f64;
    if mse <= 1e-12 {
        99.0
    } else {
        10.0 * (255.0_f64 * 255.0 / mse).log10()
    }
}

/// Issue #354 (1/2): Trimmed 400ms audio clip on a 2400ms timeline with hall reverb
/// must ring out naturally past clip end (`0.5..0.9s >= -45 dBFS`, monotonic decay,
/// stereo width preserved, bit-exact 2048-frame preview parity, and exported MP4 match).
#[test]
fn scenario_1_issue_354_reverb_tail_ring_out_past_trimmed_clip_end_preview_and_mp4() {
    if !ffmpeg_available() {
        return;
    }

    let dir = ScratchDir::new("354_reverb");
    let bg_jpg = dir.path("bg.jpg");
    save_solid_jpeg(&bg_jpg, 160, 90, [24, 30, 44]);

    // Continuous 2.0s harmonic music WAV (NO silence baked in), trimmed on timeline to 400ms!
    let src_frames = 2 * SAMPLE_RATE;
    let mut music_pcm = vec![0.0_f32; src_frames * CHANNELS];
    for n in 0..src_frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let s = (0.35 * (2.0 * PI * 330.0 * t).sin()
            + 0.22 * (2.0 * PI * 660.0 * t).sin()
            + 0.12 * (2.0 * PI * 990.0 * t).sin()) as f32;
        music_pcm[n * CHANNELS] = s;
        music_pcm[n * CHANNELS + 1] = s;
    }
    let wav_path = dir.path("music_full.wav");
    write_stereo_wav_f32(&wav_path, &music_pcm);

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "Issue 354 Reverb Tail".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "scenario",
        )
        .expect("create project")
        .document
        .id;

    // 2400ms timeline via background still photo on v1
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("bg", &bg_jpg, 0, 2_400, 0, true),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add bg");

    // 400ms trimmed audio burst with 50ms fade_out (fade must occur pre-reverb so tail rings!)
    let mut trimmed_audio = make_clip("burst_400ms", &wav_path, 0, 400, 0, false);
    trimmed_audio.fade_out_ms = 50;
    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        trimmed_audio,
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add trimmed audio");

    app.set_clip_audio_dsp(
        &project_id,
        "burst_400ms",
        ClipAudioDspSpec {
            reverb: AudioReverbSpec {
                enabled: true,
                preset: "hall".to_string(),
                wet_mix: 0.45,
                decay_sec: 1.5,
                damping: 0.35,
                pre_delay_ms: 12.0,
            },
            ..Default::default()
        },
        "scenario",
    )
    .expect("set hall reverb");

    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("render export pcm");
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "リバーブテール延長時でも 2048 フレーム分割確認再生と書き出し前 PCM がビット完全一致すること"
    );

    let mp4_path = dir.path("reverb_tail.mp4");
    let outcome = app
        .export_video_with_encoding(
            &project_id,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: 160,
                height: 90,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &draft_encoding(),
        )
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    let mp4_pcm = decode_media_audio_f32(&mp4_path);

    for (label, pcm) in [("preview", &preview_pcm), ("mp4", &mp4_pcm)] {
        let body_db = rms_db_window(pcm, 0.05, 0.35);
        let tail_early_db = rms_db_window(pcm, 0.50, 0.90);
        let tail_mid_db = rms_db_window(pcm, 0.90, 1.40);
        let tail_late_db = rms_db_window(pcm, 1.40, 2.00);
        let side_db = side_rms_db(pcm, 0.50, 0.90);
        let peak = peak_abs(pcm);

        assert!(
            body_db > -25.0,
            "{label}: クリップ内 (0.05..0.35s) に十分な原音があること ({body_db:.2} dBFS)"
        );
        assert!(
            tail_early_db >= -45.0,
            "{label}: クリップ終端直後 (0.50..0.90s) に残響テールが >= -45 dBFS で響き残ること (実測 {tail_early_db:.2} dBFS)"
        );
        assert!(
            tail_early_db > tail_mid_db + 3.0 && tail_mid_db > tail_late_db + 3.0,
            "{label}: 残響テールが単調減衰すること (0.5..0.9s={tail_early_db:.2}, 0.9..1.4s={tail_mid_db:.2}, 1.4..2.0s={tail_late_db:.2} dBFS)"
        );
        assert!(
            side_db > -55.0,
            "{label}: テール区間でステレオ広がりが保たれること (side={side_db:.2} dBFS)"
        );
        assert!(peak <= 1.0, "{label}: 音割れがないこと (peak={peak:.4})");
        eprintln!(
            "[METRICS:354:reverb:{label}] body={body_db:.2} tail_0.5_0.9={tail_early_db:.2} tail_0.9_1.4={tail_mid_db:.2} tail_1.4_2.0={tail_late_db:.2} side={side_db:.2} dBFS peak={peak:.4}"
        );
    }
}

/// Issue #354 (2/2): Trimmed 250ms Left-only audio burst with ping-pong echo
/// (`delay_ms=250, feedback=0.4`) produces real bounced taps at `+250ms` (R) and `+500ms` (L)
/// past clip end in both preview PCM and exported MP4.
#[test]
fn scenario_2_issue_354_ping_pong_echo_taps_past_trimmed_clip_end_preview_and_mp4() {
    if !ffmpeg_available() {
        return;
    }

    let dir = ScratchDir::new("354_echo");
    let bg_jpg = dir.path("bg.jpg");
    save_solid_jpeg(&bg_jpg, 160, 90, [20, 26, 36]);

    // 250ms audio file containing a 60ms Left-channel-only burst at 0.04..0.10s
    let clip_frames = (0.250 * SAMPLE_RATE as f64).round() as usize;
    let burst_start = (0.040 * SAMPLE_RATE as f64).round() as usize;
    let burst_len = (0.060 * SAMPLE_RATE as f64).round() as usize;
    let mut pcm = vec![0.0_f32; clip_frames * CHANNELS];
    for i in 0..burst_len {
        let t = i as f64 / SAMPLE_RATE as f64;
        let env = (i as f64 / 96.0).min(1.0) * ((burst_len - 1 - i) as f64 / 96.0).min(1.0);
        let s = (0.75 * env * (2.0 * PI * 1_000.0 * t).sin()) as f32;
        pcm[(burst_start + i) * CHANNELS] = s;
        pcm[(burst_start + i) * CHANNELS + 1] = 0.0;
    }
    let wav_path = dir.path("burst_250ms_left.wav");
    write_stereo_wav_f32(&wav_path, &pcm);

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "Issue 354 PingPong Echo Tail".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "scenario",
        )
        .expect("create project")
        .document
        .id;

    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("bg", &bg_jpg, 0, 2_000, 0, true),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add bg");
    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        make_clip("echo_250ms", &wav_path, 0, 250, 0, false),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add echo clip");
    app.set_clip_audio_dsp(
        &project_id,
        "echo_250ms",
        ClipAudioDspSpec {
            echo: AudioEchoSpec {
                enabled: true,
                delay_ms: 250.0,
                feedback: 0.4,
                wet_mix: 0.6,
                ping_pong: true,
            },
            ..Default::default()
        },
        "scenario",
    )
    .expect("set ping-pong echo");

    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("render export pcm");
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "ピンポンエコーテール延長時に確認再生 PCM と書き出し前 PCM がビット完全一致すること"
    );

    let mp4_path = dir.path("ping_pong_tail.mp4");
    let outcome = app
        .export_video_with_encoding(
            &project_id,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: 160,
                height: 90,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &draft_encoding(),
        )
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    let mp4_pcm = decode_media_audio_f32(&mp4_path);

    for (label, samples) in [("preview", &preview_pcm), ("mp4", &mp4_pcm)] {
        let dry_l = channel_rms_db(samples, 0.045, 0.095, 0);
        let dry_r = channel_rms_db(samples, 0.045, 0.095, 1);
        // +250ms tap falls at 0.29..0.35s (strictly past the 0.25s trimmed clip end!)
        let tap1_l = channel_rms_db(samples, 0.295, 0.345, 0);
        let tap1_r = channel_rms_db(samples, 0.295, 0.345, 1);
        // +500ms tap falls at 0.54..0.60s (bounced back to Left!)
        let tap2_l = channel_rms_db(samples, 0.545, 0.595, 0);
        let tap2_r = channel_rms_db(samples, 0.545, 0.595, 1);

        assert!(
            dry_l > dry_r + 18.0,
            "{label}: 原音 (0.045..0.095s) が左優勢であること (L={dry_l:.2}, R={dry_r:.2})"
        );
        assert!(
            tap1_r > -25.0 && tap1_r > tap1_l + 18.0,
            "{label}: クリップ終端後の第1反響 (+250ms) が右チャネルに明瞭に現れること (L={tap1_l:.2}, R={tap1_r:.2})"
        );
        assert!(
            tap2_l > -35.0 && tap2_l > tap2_r + 18.0,
            "{label}: クリップ終端後の第2反響 (+500ms) が左チャネルへ跳ね返ること (L={tap2_l:.2}, R={tap2_r:.2})"
        );
        let tap_decay_db = tap2_l - tap1_r;
        assert!(
            (tap_decay_db - (-7.96)).abs() < 1.5,
            "{label}: feedback=0.4 による第2反響減衰が約 -8.0 dB であること (実測 {tap_decay_db:.2} dB)"
        );
        eprintln!(
            "[METRICS:354:echo:{label}] dry(L={dry_l:.2},R={dry_r:.2}) tap1@+250ms(L={tap1_l:.2},R={tap1_r:.2}) tap2@+500ms(L={tap2_l:.2},R={tap2_r:.2}) decay={tap_decay_db:.2} dB"
        );
    }
}

/// Issue #355: Audio ducking with `trigger_track_id = "v1"` (video track carrying embedded
/// speech audio on a video clip flanked by still photos) ducks `a_bgm` by `-12 ± 2 dB`
/// during the video clip and recovers to `0 dB` during still photos in preview, preflight, and MP4.
#[test]
fn scenario_3_issue_355_video_track_v1_embedded_audio_triggers_bgm_ducking_preview_and_mp4() {
    if !ffmpeg_available() {
        return;
    }

    let dir = ScratchDir::new("355_ducking");
    let photo_jpg = dir.path("still_photo.jpg");
    save_solid_jpeg(&photo_jpg, 160, 90, [40, 60, 90]);

    // 1.5s video clip with embedded 440Hz "speech" audio
    let speech_mp4 = dir.path("talking_head_440hz.mp4");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "color=c=#336699:s=160x90:r=30:d=1.500",
        "-f",
        "lavfi",
        "-i",
        "aevalsrc=exprs=0.35*sin(2*PI*440*t)|0.35*sin(2*PI*440*t):s=48000:d=1.500",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        speech_mp4.to_str().expect("utf8"),
    ]);

    // 4.0s BGM WAV at 220Hz (cleanly separable in frequency from 440Hz video audio)
    let bgm_frames = 4 * SAMPLE_RATE;
    let mut bgm_pcm = vec![0.0_f32; bgm_frames * CHANNELS];
    for n in 0..bgm_frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let s = (0.40 * (2.0 * PI * 220.0 * t).sin()) as f32;
        bgm_pcm[n * CHANNELS] = s;
        bgm_pcm[n * CHANNELS + 1] = s;
    }
    let bgm_wav = dir.path("bgm_220hz.wav");
    write_stereo_wav_f32(&bgm_wav, &bgm_pcm);

    let app = ShitateyaApp::new();
    let project_id = app
        .create_project(
            "Issue 355 Video Ducking".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "scenario",
        )
        .expect("create project")
        .document
        .id;

    // v1: photo (0..1000ms) -> talking video (1000..2500ms) -> photo (2500..4000ms)
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("v_photo_before", &photo_jpg, 0, 1_000, 0, false),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add photo before");
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("v_speech", &speech_mp4, 1_000, 1_500, 0, false),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add speech video");
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("v_photo_after", &photo_jpg, 2_500, 1_500, 0, false),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add photo after");

    // a_bgm: continuous 0..4000ms
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        make_clip("bgm_main", &bgm_wav, 0, 4_000, 0, false),
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("add bgm");

    // Ducking rule triggered directly by video track v1!
    let seq = app
        .upsert_ducking_rule(
            &project_id,
            DuckingRule {
                id: "duck_bgm_on_v1".to_string(),
                trigger_track_id: "v1".to_string(),
                target_track_id: "a_bgm".to_string(),
                attenuation_db: -12.0,
                attack_ms: 80,
                release_ms: 250,
                enabled: true,
            },
            "scenario",
        )
        .expect("upsert ducking rule");

    // Domain gain queries & preflight consistency
    assert_eq!(
        seq.active_ducking_rules(AudioMixPreset::FullMix).len(),
        1,
        "v1 トリガーのダッキングルールが FullMix で有効になること"
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 500, AudioMixPreset::FullMix),
        Some(0.0),
        "静止画区間 (500ms) ではダッキングがかからないこと"
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 1_750, AudioMixPreset::FullMix),
        Some(-12.0),
        "v1 動画音声区間 (1750ms) で -12.0 dB 減衰すること"
    );
    assert_eq!(
        seq.effective_audio_gain_db("a_bgm", 3_500, AudioMixPreset::FullMix),
        Some(0.0),
        "終了後の静止画区間 (3500ms) では 0.0 dB へ戻ること"
    );

    let preflight = app.preflight_project(&project_id).expect("preflight");
    assert!(
        preflight.ok,
        "preflight must succeed cleanly: {:?}",
        preflight.issues
    );

    // Preview PCM parity
    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("export pcm");
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "v1 ダッキング有効時に確認再生 PCM と書き出し前 PCM がビット完全一致すること"
    );

    // Export MP4 & check summary + measured 220Hz BGM attenuation
    let mp4_path = dir.path("v1_ducking.mp4");
    let outcome = app
        .export_video_with_encoding(
            &project_id,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: 160,
                height: 90,
                fps: 30,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &draft_encoding(),
        )
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    assert!(
        outcome.ffmpeg_filter_summary.contains("ducking_rules=1"),
        "書き出し要約に ducking_rules=1 が反映されること: {}",
        outcome.ffmpeg_filter_summary
    );

    let mp4_pcm = decode_media_audio_f32(&mp4_path);
    for (label, pcm) in [("preview", &preview_pcm), ("mp4", &mp4_pcm)] {
        let bgm_before = tone_energy_db(pcm, 0.20, 0.80, 220.0);
        let bgm_during = tone_energy_db(pcm, 1.20, 2.20, 220.0);
        let bgm_after = tone_energy_db(pcm, 3.00, 3.80, 220.0);
        let speech_during = tone_energy_db(pcm, 1.20, 2.20, 440.0);

        let atten_db = bgm_during - bgm_before;
        let recovery_diff_db = (bgm_after - bgm_before).abs();

        assert!(
            (-14.0..=-10.0).contains(&atten_db),
            "{label}: v1 動画音声区間 (1.2..2.2s) の BGM 減衰が -12 ± 2 dB であること (実測 {atten_db:.2} dB, before={bgm_before:.2}, during={bgm_during:.2})"
        );
        assert!(
            recovery_diff_db <= 1.0,
            "{label}: v1 動画終了後 (3.0..3.8s) に BGM が元音量へ戻ること (|after - before|={recovery_diff_db:.2} dB)"
        );
        assert!(
            speech_during > -25.0,
            "{label}: v1 の内蔵 440Hz 音声自体もミックスに含まれていること ({speech_during:.2} dB)"
        );
        eprintln!(
            "[METRICS:355:ducking:{label}] bgm_before={bgm_before:.2} bgm_during={bgm_during:.2} bgm_after={bgm_after:.2} atten={atten_db:+.2} dB recovery_err={recovery_diff_db:.2} dB speech_440={speech_during:.2} dB"
        );
    }
}

/// Issue #356: Synthetic smartphone-like VFR (`~29.964 fps`, 1/90000 timebase with jitter)
/// video clip with a frame-changing moving colored bar matches between Preview Still and
/// Exported MP4 on the EXACT SAME frame (`PSNR >= 35 dB`) at `t=500ms`, `1500ms`, and `2500ms`
/// for both untrimmed (`source_in_ms=0`) and mid-clip trimmed (`source_in_ms=2000ms`) clips.
#[test]
fn scenario_4_issue_356_vfr_video_preview_still_matches_exported_mp4_same_frame() {
    if !ffmpeg_available() {
        return;
    }

    let dir = ScratchDir::new("356_vfr");
    let width = 320_u32;
    let height = 180_u32;
    let total_src_frames = 180_usize; // ~6.0s at 29.964 fps

    // Build raw RGB24 video where a bright vertical colored bar moves 16 px every frame,
    // so a 1-frame shift causes a massive pixel difference (PSNR drops by > 10 dB).
    let raw_rgb = dir.path("moving_bar.rgb");
    let frame_bytes = (width as usize) * (height as usize) * 3;
    let mut raw_data = Vec::with_capacity(total_src_frames * frame_bytes);
    for n in 0..total_src_frames {
        let bar_x = ((n * 16) % (width as usize - 48)) + 8;
        let bar_rgb: [u8; 3] = match n % 3 {
            0 => [235, 55, 45],
            1 => [45, 220, 75],
            _ => [55, 110, 240],
        };
        for y in 0..height as usize {
            for x in 0..width as usize {
                let in_bar = x >= bar_x && x < bar_x + 40 && y >= 24 && y < (height as usize - 24);
                if in_bar {
                    raw_data.extend_from_slice(&bar_rgb);
                } else {
                    raw_data.extend_from_slice(&[28, 32, 42]);
                }
            }
        }
    }
    fs::write(&raw_rgb, &raw_data).expect("write raw rgb");

    // Encode as true VFR MP4 (~29.964 fps with smartphone-like PTS jitter on 1/90000 timescale)
    let vfr_mp4 = dir.path("smartphone_vfr_29964.mp4");
    run_ffmpeg(&[
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        &format!("{width}x{height}"),
        "-r",
        "30",
        "-i",
        raw_rgb.to_str().expect("utf8"),
        "-vf",
        "settb=1/90000,setpts='round(N*90000/29.964 + 120*sin(N*0.25))'",
        "-fps_mode",
        "vfr",
        "-enc_time_base",
        "1/90000",
        "-video_track_timescale",
        "90000",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
        vfr_mp4.to_str().expect("utf8"),
    ]);

    for (case_label, source_in_ms, check_points) in [
        (
            "untrimmed_src0",
            0_u32,
            vec![(500_u32, 15_u32), (1_500, 45), (2_500, 75)],
        ),
        (
            "trimmed_src2000",
            2_000_u32,
            vec![(0_u32, 0_u32), (500, 15), (1_500, 45), (2_500, 75)],
        ),
    ] {
        let app = ShitateyaApp::new();
        let project_id = app
            .create_project(
                format!("Issue 356 VFR {case_label}"),
                CanvasSpec {
                    width,
                    height,
                    fps: 30,
                    background_hex: "#000000".to_string(),
                },
                "scenario",
            )
            .expect("create project")
            .document
            .id;

        app.add_timeline_clip(
            &project_id,
            "v1",
            make_clip("vfr_clip", &vfr_mp4, 0, 3_000, source_in_ms, true),
            ClipPlacementMode::Exact,
            "scenario",
        )
        .expect("add vfr clip");

        let out_mp4 = dir.path(&format!("export_{case_label}.mp4"));
        let outcome = app
            .export_video_with_encoding(
                &project_id,
                &VideoExportSpec {
                    output_path: out_mp4.to_string_lossy().to_string(),
                    width,
                    height,
                    fps: 30,
                    mix_preset: AudioMixPreset::FullMix,
                    include_subtitles: false,
                },
                &VideoEncodingSettings::default(),
            )
            .expect("export vfr mp4");
        assert!(outcome.executed_ffmpeg);

        for (time_ms, frame_idx) in check_points {
            let preview_frame = app
                .render_timeline_frame(&project_id, time_ms, None)
                .expect("render preview frame");
            let preview_img =
                image::load_from_memory_with_format(&preview_frame.bytes, ImageFormat::Png)
                    .expect("decode preview png")
                    .to_rgba8();
            let export_same = extract_mp4_frame_by_index(&out_mp4, frame_idx);
            let psnr_same = compute_psnr_db(&preview_img, &export_same);

            assert!(
                psnr_same >= 35.0,
                "{case_label} t={time_ms}ms (f{frame_idx}): 確認静止画と書き出し MP4 同一フレームが PSNR >= 35 dB で一致すること (実測 {psnr_same:.2} dB)"
            );
            if frame_idx > 0 {
                let export_prev = extract_mp4_frame_by_index(&out_mp4, frame_idx - 1);
                let psnr_prev = compute_psnr_db(&preview_img, &export_prev);
                assert!(
                    psnr_same > psnr_prev + 5.0,
                    "{case_label} t={time_ms}ms (f{frame_idx}): 1コマ前 (f{}, PSNR={psnr_prev:.2} dB) ではなく同一フレーム (f{frame_idx}, PSNR={psnr_same:.2} dB) が一致すること",
                    frame_idx - 1
                );
                eprintln!(
                    "[METRICS:356:vfr:{case_label}] t={time_ms}ms f{frame_idx}: same_psnr={psnr_same:.2} dB vs prev_f{}_psnr={psnr_prev:.2} dB",
                    frame_idx - 1
                );
            } else {
                eprintln!(
                    "[METRICS:356:vfr:{case_label}] t={time_ms}ms f{frame_idx}: same_psnr={psnr_same:.2} dB"
                );
            }
        }
    }
}
