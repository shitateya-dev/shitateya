//! 利用者シナリオ: 23.976 / 29.97 / 24fps 混在長尺での A/V 同期誤差 1 コマ未満・ドリフトゼロ（Issue #503）。
//!
//! クローズ条件 3 項目をすべて実データ（実 MP4 混在素材・実 FFmpeg MP4 書き出し・実画素輝度計測・
//! 実 48kHz PCM ビープ波形計測・`.sht` 保存再読込）で検証する:
//! 1. 23.976fps (`24000/1001`), 29.97fps (`30000/1001`), 24fps (`24/1`) の素材を混在させた作品で、
//!    採用した納品速度・仕上がり尺・各素材の撮影速度を正確に監査・確認できること。
//! 2. 冒頭・中間・終盤に配置した「白フラッシュ映像＋1kHz 音声ビープ」の A/V 同期誤差が
//!    全区間で 1 出力コマ未満かつ経過時間に比例するドリフトゼロであること（加えて 30 分長尺相当の
//!    有理数境界・音声サンプル位置・SMPTE DF/NDF タイムコードで丸め累積ゼロを検証）。
//! 3. `.sht` 保存→別インスタンス再読込・再書き出しでも、全分数 fps 情報・音楽の拍・字幕開始位置が
//!    1 ビットも移動せず、止め絵（静止区間）の前後境界フレームに別の絵が混入しないこと
//!    （および従来の整数 fps `.sht` との 100% 後方互換）。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::adapters::FfprobeFrameRateProbe;
use shitateya_core::features::timeline::domain::{
    audit_av_sync_cues, format_timecode_for_frame, AudioMixPreset, AvSyncCueSample,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, EncoderSpeed, ExportQuality,
    RationalFps, SubtitleCue, SubtitleStyle, TimecodeDisplayMode, TimelineClip, TimelineMarker,
    TimelineMarkerKind, VideoEncodingSettings, VideoExportSpec, AUDIO_SAMPLE_RATE,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_fractional_fps_503_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp scenario dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn fast_export_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        crf: Some(20),
        encoder_preset: Some(EncoderSpeed::Ultrafast),
        ..Default::default()
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save(path).expect("save png");
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png bytes")
        .to_rgba8()
}

/// 48kHz ステレオ 16-bit PCM WAV を書き出す。
/// `beep_start_sec` から `beep_duration_sec` の区間だけ 1kHz の矩形エンベロープ付きサイン波ビープを入れ、
/// それ以外は完全無音にする。
fn write_beep_wav(
    path: &Path,
    total_duration_sec: f64,
    beep_start_sec: f64,
    beep_duration_sec: f64,
) {
    let sample_rate = AUDIO_SAMPLE_RATE;
    let channels = 2_u16;
    let bits_per_sample = 16_u16;
    let total_samples = (total_duration_sec * f64::from(sample_rate)).ceil() as usize;
    let beep_start_sample = (beep_start_sec * f64::from(sample_rate)).round() as usize;
    let beep_len_samples = (beep_duration_sec * f64::from(sample_rate)).round() as usize;
    let beep_end_sample = beep_start_sample.saturating_add(beep_len_samples);

    let data_bytes = (total_samples * usize::from(channels) * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16_u32.to_le_bytes());
    buf.extend_from_slice(&1_u16.to_le_bytes());
    buf.extend_from_slice(&channels.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * u32::from(channels) * u32::from(bits_per_sample / 8);
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    let block_align = channels * (bits_per_sample / 8);
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&bits_per_sample.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..total_samples {
        let sample = if i >= beep_start_sample && i < beep_end_sample {
            let local_t = ((i - beep_start_sample) as f64) / f64::from(sample_rate);
            ((local_t * 1_000.0 * std::f64::consts::TAU).sin() * 26_000.0) as i16
        } else {
            0_i16
        };
        buf.extend_from_slice(&sample.to_le_bytes());
        buf.extend_from_slice(&sample.to_le_bytes());
    }
    fs::write(path, buf).expect("write beep wav");
}

struct SyncCueSourceSpec<'a> {
    name: &'a str,
    width: u32,
    height: u32,
    source_fps: RationalFps,
    total_frames: u64,
    bg_rgb: [u8; 3],
    flash_frame: u64,
    flash_frames: u64,
}

/// 指定した正確な有理数フレームレート `source_fps`（例: 24000/1001, 30000/1001, 24/1）で、
/// `flash_frame..flash_frame+flash_frames` に純白フラッシュ＋同時 1kHz ビープを焼き込んだ
/// 実 H.264/AAC MP4 素材ファイルを高速生成する（160×90）。
fn generate_sync_cue_source_mp4(dir: &TempDir, spec: &SyncCueSourceSpec<'_>) -> PathBuf {
    let &SyncCueSourceSpec {
        name,
        width,
        height,
        source_fps,
        total_frames,
        bg_rgb,
        flash_frame,
        flash_frames,
    } = spec;
    let mp4_path = dir.path(&format!("{name}.mp4"));
    let wav_path = dir.path(&format!("{name}_beep.wav"));

    let total_sec = source_fps.frame_to_seconds_f64(total_frames);
    let flash_start_sec = source_fps.frame_to_seconds_f64(flash_frame);
    // 60ms の明確な 1kHz ビープパルスを映像フラッシュ先頭と同じ実時刻に配置
    write_beep_wav(&wav_path, total_sec + 0.05, flash_start_sec, 0.060);

    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let rate_str = source_fps.ffmpeg_rate_string();
    let mut child = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pixel_format",
            "rgb24",
            "-video_size",
            &format!("{width}x{height}"),
            "-framerate",
            &rate_str,
            "-i",
            "pipe:0",
            "-i",
            wav_path.to_str().expect("utf8 wav"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-r",
            &rate_str,
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-shortest",
            mp4_path.to_str().expect("utf8 mp4"),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn ffmpeg source mp4 generator");

    let frame_bytes = (width as usize) * (height as usize) * 3;
    let mut bg_frame = Vec::with_capacity(frame_bytes);
    for _ in 0..(width * height) {
        bg_frame.extend_from_slice(&bg_rgb);
    }
    let white_frame = vec![255_u8; frame_bytes];

    {
        let mut stdin = child.stdin.take().expect("take ffmpeg stdin");
        for f in 0..total_frames {
            let is_flash = f >= flash_frame && f < flash_frame + flash_frames;
            stdin
                .write_all(if is_flash { &white_frame } else { &bg_frame })
                .expect("write raw rgb24 frame");
        }
    }

    let output = child.wait_with_output().expect("wait source mp4 ffmpeg");
    assert!(
        output.status.success(),
        "failed to generate source mp4 {name}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    mp4_path
}

/// 書き出した MP4 から全フレームの平均輝度（0.0..=255.0）を 1 回の FFmpeg パイプ実行で計測する。
fn measure_mp4_frame_lumas(mp4_path: &Path, width: u32, height: u32) -> Vec<f64> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4"),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "pipe:1",
        ])
        .output()
        .expect("decode mp4 gray frames");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "failed to extract gray frames: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let frame_size = (width as usize) * (height as usize);
    out.stdout
        .chunks_exact(frame_size)
        .map(|chunk| {
            let sum: u64 = chunk.iter().map(|&b| u64::from(b)).sum();
            (sum as f64) / (frame_size as f64)
        })
        .collect()
}

/// 書き出した MP4 の音声トラックを 48kHz モノラル `f32le` PCM でデコードする。
fn decode_mp4_audio_mono_48k(mp4_path: &Path) -> Vec<f32> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4"),
            "-vn",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "1",
            "pipe:1",
        ])
        .output()
        .expect("decode mp4 mono pcm");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "failed to decode audio pcm: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect()
}

/// 探索ウィンドウ `[win_start_sec, win_end_sec]` 内の最初の白フラッシュフレーム先頭時刻（秒）を返す。
fn detect_video_flash_onset_sec(
    lumas: &[f64],
    output_fps: RationalFps,
    win_start_sec: f64,
    win_end_sec: f64,
) -> (u64, f64) {
    let start_idx =
        ((win_start_sec * output_fps.as_f64()).floor().max(0.0) as usize).min(lumas.len());
    let end_idx = ((win_end_sec * output_fps.as_f64()).ceil().max(0.0) as usize).min(lumas.len());
    for (idx, &luma) in lumas.iter().enumerate().take(end_idx).skip(start_idx) {
        if luma > 185.0 {
            let f = idx as u64;
            return (f, output_fps.frame_to_seconds_f64(f));
        }
    }
    panic!(
        "video flash not found in window [{win_start_sec:.2}s, {win_end_sec:.2}s] (max luma={:.1})",
        lumas[start_idx..end_idx]
            .iter()
            .copied()
            .fold(0.0_f64, f64::max)
    );
}

/// 探索ウィンドウ `[win_start_sec, win_end_sec]` 内の 1kHz ビープ開始（立ち上がり）時刻（秒）を返す。
fn detect_audio_beep_onset_sec(samples: &[f32], win_start_sec: f64, win_end_sec: f64) -> f64 {
    let sr = f64::from(AUDIO_SAMPLE_RATE);
    let start_s = ((win_start_sec * sr).floor().max(0.0) as usize).min(samples.len());
    let end_s = ((win_end_sec * sr).ceil().max(0.0) as usize).min(samples.len());
    // 1ms（48 サンプル）窓の RMS でノイズ耐性のある立ち上がり検出を行う
    let win = 48usize;
    let mut peak_rms = 0.0_f64;
    for pos in (start_s..end_s.saturating_sub(win)).step_by(12) {
        let rms = (samples[pos..pos + win]
            .iter()
            .map(|&s| f64::from(s) * f64::from(s))
            .sum::<f64>()
            / (win as f64))
            .sqrt();
        peak_rms = peak_rms.max(rms);
    }
    assert!(
        peak_rms > 0.10,
        "audio beep not detected in window [{win_start_sec:.2}s, {win_end_sec:.2}s] (peak_rms={peak_rms:.4})"
    );
    let threshold = peak_rms * 0.35;
    for pos in (start_s..end_s.saturating_sub(win)).step_by(4) {
        let rms = (samples[pos..pos + win]
            .iter()
            .map(|&s| f64::from(s) * f64::from(s))
            .sum::<f64>()
            / (win as f64))
            .sqrt();
        if rms >= threshold {
            return (pos as f64) / sr;
        }
    }
    panic!("audio beep onset threshold not crossed in [{win_start_sec:.2}s, {win_end_sec:.2}s]");
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-vframes",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extraction");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "ffmpeg frame extraction failed for frame {frame_index}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    decode_png_rgba(&out.stdout)
}

fn center_avg_rgb(img: &RgbaImage) -> (u64, u64, u64) {
    let cx = img.width() / 2;
    let cy = img.height() / 2;
    let mut r = 0_u64;
    let mut g = 0_u64;
    let mut b = 0_u64;
    let mut n = 0_u64;
    for dy in -6..=6 {
        for dx in -6..=6 {
            let x = (cx as i32 + dx).clamp(0, img.width() as i32 - 1) as u32;
            let y = (cy as i32 + dy).clamp(0, img.height() as i32 - 1) as u32;
            let p = img.get_pixel(x, y);
            r += u64::from(p[0]);
            g += u64::from(p[1]);
            b += u64::from(p[2]);
            n += 1;
        }
    }
    (r / n, g / n, b / n)
}

fn make_video_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    start_frame: Option<u64>,
    duration_frames: Option<u64>,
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
        start_frame,
        duration_frames,
        source_in_frame: None,
    }
}

/// クローズ条件 1 & 2:
/// 23.976fps (`24000/1001`), 29.97fps (`30000/1001`), 24fps (`24/1`) の実 MP4 素材を混在させ、
/// 冒頭 (~1s)・中間 (~10s)・終盤 (~20s) の「白フラッシュ＋1kHz ビープ」を実 FFmpeg 書き出しで検証する。
/// 納品速度 23.976fps と 29.97fps DF の双方で、全区間の A/V 同期誤差 < 1 出力コマ＆ドリフトゼロを実証する。
#[test]
fn scenario_mixed_23_976_29_97_24fps_real_ffmpeg_av_sync_under_one_frame_and_zero_drift() {
    let dir = TempDir::new("mixed_av_sync");
    let width = 160_u32;
    let height = 90_u32;

    // 3 種の異なる撮影速度の実 MP4 素材を生成（各 7 秒・フラッシュは 2 ソースフレーム幅で pulldown 欠落を防止）
    // 冒頭素材: 23.976fps (24000/1001)、local 1.001s (frame 24) に白フラッシュ＋1kHz ビープ
    let clip_23976 = generate_sync_cue_source_mp4(
        &dir,
        &SyncCueSourceSpec {
            name: "cam_a_23976",
            width,
            height,
            source_fps: RationalFps::FPS_23_976,
            total_frames: 172,
            bg_rgb: [16, 30, 88],
            flash_frame: 24,
            flash_frames: 2,
        },
    );
    // 中間素材: 29.97fps (30000/1001)、local 3.003s (frame 90) に白フラッシュ＋1kHz ビープ
    let clip_2997 = generate_sync_cue_source_mp4(
        &dir,
        &SyncCueSourceSpec {
            name: "cam_b_2997",
            width,
            height,
            source_fps: RationalFps::FPS_29_97,
            total_frames: 215,
            bg_rgb: [18, 72, 64],
            flash_frame: 90,
            flash_frames: 2,
        },
    );
    // 終盤素材: 24fps (24/1)、local 6.000s (frame 144) に白フラッシュ＋1kHz ビープ
    let clip_24 = generate_sync_cue_source_mp4(
        &dir,
        &SyncCueSourceSpec {
            name: "draw_c_24",
            width,
            height,
            source_fps: RationalFps::FPS_24,
            total_frames: 172,
            bg_rgb: [44, 24, 86],
            flash_frame: 144,
            flash_frames: 2,
        },
    );

    // 実ファイルから ffprobe で有理数フレームレートがそのまま読み取れることを事前検証
    assert_eq!(
        FfprobeFrameRateProbe::probe_rational_frame_rate(clip_23976.to_str().unwrap()),
        Some(RationalFps::FPS_23_976)
    );
    assert_eq!(
        FfprobeFrameRateProbe::probe_rational_frame_rate(clip_2997.to_str().unwrap()),
        Some(RationalFps::FPS_29_97)
    );
    assert_eq!(
        FfprobeFrameRateProbe::probe_rational_frame_rate(clip_24.to_str().unwrap()),
        Some(RationalFps::FPS_24)
    );

    // 23.976fps と 29.97fps DF の 2 つの納品シーケンスで完全検証
    for (case_label, delivery_fps, drop_frame, seg_frames) in [
        ("delivery_23_976", RationalFps::FPS_23_976, false, 168_u64),
        ("delivery_29_97_df", RationalFps::FPS_29_97, true, 210_u64),
    ] {
        let app = ShitateyaApp::new();
        let snap = app
            .create_project(
                format!("Mixed FPS {case_label}"),
                CanvasSpec {
                    width,
                    height,
                    fps: delivery_fps.nominal_int_fps(),
                    background_hex: "#101420".to_string(),
                },
                "gui",
            )
            .expect("create project");
        let pid = snap.document.id;

        app.update_project_settings_rational(
            &pid,
            width,
            height,
            delivery_fps,
            drop_frame,
            None,
            "gui",
        )
        .expect("set rational delivery fps");

        // 冒頭 0..seg (23.976fps), 中間 seg..2*seg (29.97fps), 終盤 2*seg..3*seg (24fps)
        app.add_timeline_clip(
            &pid,
            "v1",
            make_video_clip(
                "clip_a",
                "カメラA (23.976fps)",
                &clip_23976,
                0,
                1,
                Some(0),
                Some(seg_frames),
            ),
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add clip_a");
        app.set_clip_source_fps(&pid, "clip_a", Some(RationalFps::FPS_23_976), "gui")
            .expect("set clip_a source fps");

        app.add_timeline_clip(
            &pid,
            "v1",
            make_video_clip(
                "clip_b",
                "カメラB (29.97fps)",
                &clip_2997,
                0,
                1,
                Some(seg_frames),
                Some(seg_frames),
            ),
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add clip_b");
        app.set_clip_source_fps(&pid, "clip_b", Some(RationalFps::FPS_29_97), "gui")
            .expect("set clip_b source fps");

        app.add_timeline_clip(
            &pid,
            "v1",
            make_video_clip(
                "clip_c",
                "作画C (24fps)",
                &clip_24,
                0,
                1,
                Some(seg_frames * 2),
                Some(seg_frames),
            ),
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add clip_c");
        app.set_clip_source_fps(&pid, "clip_c", Some(RationalFps::FPS_24), "gui")
            .expect("set clip_c source fps");

        // クローズ条件 1: 採用納品速度・仕上がり尺・混在撮影速度の監査を確認
        let tl = app.get_timeline(&pid).expect("get timeline");
        let audit = tl.timebase_audit();
        assert_eq!(audit.sequence_fps, delivery_fps);
        assert_eq!(audit.drop_frame_timecode, drop_frame);
        assert_eq!(audit.total_frames, seg_frames * 3);
        assert!(audit.has_mixed_frame_rates);
        assert_eq!(audit.mismatched_clip_count, 2);
        assert_eq!(audit.video_clips.len(), 3);
        assert_eq!(
            audit.video_clips[0].source_fps,
            Some(RationalFps::FPS_23_976)
        );
        assert_eq!(
            audit.video_clips[1].source_fps,
            Some(RationalFps::FPS_29_97)
        );
        assert_eq!(audit.video_clips[2].source_fps, Some(RationalFps::FPS_24));

        // 実 FFmpeg 書き出し
        let out_mp4 = dir.path(&format!("exported_{case_label}.mp4"));
        let export_spec = VideoExportSpec {
            output_path: out_mp4.to_string_lossy().to_string(),
            width,
            height,
            fps: delivery_fps.nominal_int_fps(),
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: false,
        };
        let outcome = app
            .export_video_with_encoding(&pid, &export_spec, &fast_export_encoding())
            .expect("export fractional fps mp4");
        assert!(outcome.executed_ffmpeg, "{case_label}: ffmpeg must execute");

        // 書き出し MP4 のストリーム FPS が正確な有理数レートになっていることを ffprobe で検証
        let exported_rate =
            FfprobeFrameRateProbe::probe_rational_frame_rate(out_mp4.to_str().unwrap());
        assert_eq!(
            exported_rate,
            Some(delivery_fps),
            "{case_label}: exported MP4 stream rate must match exact rational delivery fps"
        );

        // 実画素輝度と実 48kHz PCM 波形で冒頭 (~1s)・中間 (~10s)・終盤 (~20s) の A/V 同期を計測
        let lumas = measure_mp4_frame_lumas(&out_mp4, width, height);
        let pcm = decode_mp4_audio_mono_48k(&out_mp4);

        let cue_windows = [
            ("冒頭 (23.976fps素材 @ ~1s)", 0.5, 2.0, 1.0),
            ("中間 (29.97fps素材 @ ~10s)", 9.0, 11.5, 10.0),
            ("終盤 (24fps素材 @ ~20s)", 19.0, 21.0, 20.0),
        ];

        let mut samples = Vec::new();
        for (label, w_start, w_end, nominal_sec) in cue_windows {
            let (flash_f, video_sec) =
                detect_video_flash_onset_sec(&lumas, delivery_fps, w_start, w_end);
            let audio_sec = detect_audio_beep_onset_sec(&pcm, w_start, w_end);
            let diff_ms = (video_sec - audio_sec) * 1_000.0;
            let diff_frames = diff_ms.abs() / delivery_fps.frame_duration_ms_f64();
            eprintln!(
                "[{case_label}] {label}: video_frame={flash_f} ({video_sec:.4}s), audio_beep={audio_sec:.4}s, diff={diff_ms:+.2}ms ({diff_frames:.3} frames)"
            );
            samples.push(AvSyncCueSample {
                label: label.to_string(),
                nominal_time_sec: nominal_sec,
                video_flash_sec: video_sec,
                audio_beep_sec: audio_sec,
            });
        }

        let report = audit_av_sync_cues(delivery_fps, &samples);
        assert!(
            report.all_within_one_frame,
            "{case_label}: every A/V sync cue must stay under 1 output frame ({:.2}ms), got max {:.2}ms ({:.3} frames): {:?}",
            report.one_frame_ms, report.max_abs_offset_ms, report.max_abs_offset_frames, report.cues
        );
        assert!(
            report.drift_free,
            "{case_label}: A/V sync must not drift proportionally over time (end-start={:+.2}ms, slope={:+.4}ms/s): {:?}",
            report.end_minus_start_ms, report.drift_slope_ms_per_sec, report.cues
        );
    }
}

/// 30 分（1,800 秒）・1 時間（3,600 秒）相当の長尺有理数境界・音声サンプル位置・
/// SMPTE DF/NDF タイムコード変換でドリフトゼロを検証する。
#[test]
fn scenario_30min_longform_rational_timebase_zero_cumulative_drift_and_smpte_timecode() {
    // 1. 23.976fps (24000/1001) で 30 分（43,156 コマ = 1,799.964833... 秒）の検証
    let r23976 = RationalFps::FPS_23_976;
    let f_30m_23976 = 43_156_u64;
    let exact_sec_30m = r23976.frame_to_seconds_f64(f_30m_23976);
    let ms_30m = r23976.frame_to_time_ms(f_30m_23976);
    let roundtrip_f = r23976.time_ms_to_frame(ms_30m);
    assert_eq!(roundtrip_f, f_30m_23976);
    // 整数 42ms を積み上げた場合 (43156 * 42 = 1,812,552ms) は +12.59 秒ズレるが、
    // 有理数演算なら誤差 0.5ms 未満に収まる
    assert!(
        (f64::from(ms_30m) - exact_sec_30m * 1_000.0).abs() < 0.5,
        "23.976fps @ 30min ms error must be < 0.5ms"
    );
    // 23.976fps × 48kHz は 1 コマ = 2002 サンプルで完全割り切れ（誤差 0.000ms）
    let audio_sample_30m = r23976.frame_to_audio_sample(f_30m_23976, AUDIO_SAMPLE_RATE);
    assert_eq!(audio_sample_30m, f_30m_23976 * 2_002);
    let audio_sec_30m = (audio_sample_30m as f64) / f64::from(AUDIO_SAMPLE_RATE);
    assert!((exact_sec_30m - audio_sec_30m).abs() < 1e-9);

    // 2. 29.97fps (30000/1001) で 30 分（53,946 コマ = 1,799.9982 秒）の検証
    let r2997 = RationalFps::FPS_29_97;
    let f_30m_2997 = 53_946_u64;
    let exact_sec_2997 = r2997.frame_to_seconds_f64(f_30m_2997);
    let ms_2997 = r2997.frame_to_time_ms(f_30m_2997);
    assert_eq!(r2997.time_ms_to_frame(ms_2997), f_30m_2997);
    assert!((f64::from(ms_2997) - exact_sec_2997 * 1_000.0).abs() < 0.5);
    let audio_sample_2997 = r2997.frame_to_audio_sample(f_30m_2997, AUDIO_SAMPLE_RATE);
    let audio_sec_2997 = (audio_sample_2997 as f64) / f64::from(AUDIO_SAMPLE_RATE);
    // 最大誤差は 0.5 音声サンプル = 0.0104ms
    assert!((exact_sec_2997 - audio_sec_2997).abs() < 0.000_02);

    // 3. 59.94fps (60000/1001) で 1 時間（215,784 コマ = 3,599.9964 秒）の検証
    let r5994 = RationalFps::FPS_59_94;
    let f_60m_5994 = 215_784_u64;
    assert_eq!(
        r5994.time_ms_to_frame(r5994.frame_to_time_ms(f_60m_5994)),
        f_60m_5994
    );

    // 4. SMPTE Drop-Frame / Non-Drop-Frame タイムコード境界（Adobe Premiere Pro 準拠）
    assert_eq!(
        format_timecode_for_frame(1_799, r2997, TimecodeDisplayMode::DropFrame),
        "00;00;59;29"
    );
    assert_eq!(
        format_timecode_for_frame(1_800, r2997, TimecodeDisplayMode::DropFrame),
        "00;01;00;02"
    );
    assert_eq!(
        format_timecode_for_frame(17_981, r2997, TimecodeDisplayMode::DropFrame),
        "00;09;59;29"
    );
    assert_eq!(
        format_timecode_for_frame(17_982, r2997, TimecodeDisplayMode::DropFrame),
        "00;10;00;00"
    );
    assert_eq!(
        format_timecode_for_frame(53_946, r2997, TimecodeDisplayMode::DropFrame),
        "00;30;00;00"
    );
    // 23.976 は NDF コロン表記（ドロップフレーム非対応）
    assert_eq!(
        format_timecode_for_frame(1_440, r23976, TimecodeDisplayMode::DropFrame),
        "00:01:00:00"
    );

    // 5. 素材→納品フレーム変換（29.97 -> 23.976 @ 30 分）のドリフトゼロ検証
    let mapped_30m = r2997.map_source_frame_to_sequence(f_30m_2997, r23976);
    let src_t = r2997.frame_to_seconds_f64(f_30m_2997);
    let dst_t = r23976.frame_to_seconds_f64(mapped_30m);
    assert!(
        (src_t - dst_t).abs() < r23976.frame_duration_sec(),
        "30min source->sequence frame map drift exceeded 1 output frame"
    );

    // 6. 不正な分数フレームレートは拒否される
    assert!(RationalFps::new(0, 1001).is_err());
    assert!(RationalFps::new(24_000, 0).is_err());
    assert!(RationalFps::new(300, 1).is_err());
}

/// クローズ条件 3:
/// `.sht` 保存→別インスタンス再読込＆納品速度切替やり直し＆再書き出しでも、
/// 音楽の拍・字幕開始が 1ms も移動せず、止め絵（静止区間）の前後境界フレームに別の絵が混入しないこと。
/// また従来の整数 fps `.sht` とも 100% 後方互換を保つこと。
#[test]
fn scenario_save_reload_and_reexport_preserves_beats_subtitles_and_hold_still_boundaries() {
    let dir = TempDir::new("reload_hold_compat");
    let width = 160_u32;
    let height = 90_u32;

    let red_png = dir.path("before_red.png");
    let green_hold_png = dir.path("hold_green.png");
    let blue_png = dir.path("after_blue.png");
    let project_path = dir.path("mixed_23976_hold.sht");
    let out_mp4 = dir.path("reopened_hold_23976.mp4");

    write_solid_png(&red_png, width, height, [235, 36, 36, 255]);
    write_solid_png(&green_hold_png, width, height, [32, 224, 68, 255]);
    write_solid_png(&blue_png, width, height, [36, 92, 238, 255]);

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "Hold Boundary 23.976".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 24,
                background_hex: "#101018".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id;

    app.update_project_settings_rational(
        &pid,
        width,
        height,
        RationalFps::FPS_23_976,
        false,
        None,
        "gui",
    )
    .expect("set 23.976fps");

    // 0..24: 赤 / 24..48: 緑（止め絵静止区間） / 48..72: 青
    app.add_timeline_clip(
        &pid,
        "v1",
        make_video_clip(
            "c_red",
            "前カット (23.976)",
            &red_png,
            0,
            1,
            Some(0),
            Some(24),
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add red");
    app.set_clip_source_fps(&pid, "c_red", Some(RationalFps::FPS_23_976), "gui")
        .expect("set red fps");

    app.add_timeline_clip(
        &pid,
        "v1",
        make_video_clip(
            "c_hold",
            "止め絵静止 (24fps)",
            &green_hold_png,
            0,
            1,
            Some(24),
            Some(24),
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add hold");
    app.set_clip_source_fps(&pid, "c_hold", Some(RationalFps::FPS_24), "gui")
        .expect("set hold fps");

    app.add_timeline_clip(
        &pid,
        "v1",
        make_video_clip(
            "c_blue",
            "後カット (29.97)",
            &blue_png,
            0,
            1,
            Some(48),
            Some(24),
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add blue");
    app.set_clip_source_fps(&pid, "c_blue", Some(RationalFps::FPS_29_97), "gui")
        .expect("set blue fps");

    // 音楽の拍マーカーと字幕キューを配置
    let expected_beats = [500_u32, 1_500_u32, 2_500_u32];
    for (idx, beat_ms) in expected_beats.into_iter().enumerate() {
        app.add_timeline_marker(
            &pid,
            TimelineMarker {
                id: format!("beat_{idx}"),
                time_ms: beat_ms,
                label: format!("Beat {}", idx + 1),
                color_hex: "#f59e0b".to_string(),
                kind: TimelineMarkerKind::Beat,
                beat_in_bar: Some((idx % 4 + 1) as u8),
                bar_number: Some(1),
            },
            "gui",
        )
        .expect("add beat marker");
    }

    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "sub_cue_1".to_string(),
            start_ms: 410,
            end_ms: 1_125,
            text: "冒頭のセリフ開始位置を守る".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add subtitle 1");
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "sub_cue_2".to_string(),
            start_ms: 1_650,
            end_ms: 2_400,
            text: "止め絵区間でも字幕が動かない".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("add subtitle 2");

    // 迷い・やり直し: 29.97fps DF へ一度切り替えてから 23.976fps へ戻しても拍・字幕・撮影速度が壊れない
    app.update_project_settings_rational(
        &pid,
        width,
        height,
        RationalFps::FPS_29_97,
        true,
        None,
        "gui",
    )
    .expect("switch to 29.97 DF");
    app.update_project_settings_rational(
        &pid,
        width,
        height,
        RationalFps::FPS_23_976,
        false,
        None,
        "gui",
    )
    .expect("switch back to 23.976");

    // `.sht` 保存 → 別インスタンス再読込
    app.save_project_to_path(&pid, project_path.to_str().unwrap())
        .expect("save .sht");

    let reopened_app = ShitateyaApp::new();
    let reopened = reopened_app
        .open_project_from_path(project_path.to_str().unwrap(), "gui")
        .expect("reopen .sht");
    let rpid = reopened.document.id;
    let tl = reopened_app.get_timeline(&rpid).expect("reopened timeline");

    // 1. 全分数 fps 情報・クリップ撮影速度・拍・字幕が 1 ビットもずれていないこと
    assert_eq!(tl.rational_fps(), RationalFps::FPS_23_976);
    assert_eq!(tl.clip_source_fps("c_red"), Some(RationalFps::FPS_23_976));
    assert_eq!(tl.clip_source_fps("c_hold"), Some(RationalFps::FPS_24));
    assert_eq!(tl.clip_source_fps("c_blue"), Some(RationalFps::FPS_29_97));

    let reloaded_beats: Vec<u32> = tl.markers.iter().map(|m| m.time_ms).collect();
    assert_eq!(reloaded_beats, expected_beats);

    let sub_track = tl
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("sub_1 exists");
    assert_eq!(sub_track.subtitle_cues.len(), 2);
    assert_eq!(
        (
            sub_track.subtitle_cues[0].start_ms,
            sub_track.subtitle_cues[0].end_ms
        ),
        (410, 1_125)
    );
    assert_eq!(
        (
            sub_track.subtitle_cues[1].start_ms,
            sub_track.subtitle_cues[1].end_ms
        ),
        (1_650, 2_400)
    );

    // 2. 再読込後の実書き出しと静止画プレビューで、止め絵境界（23=赤, 24=緑, 47=緑, 48=青）に混入ゼロ
    let export_spec = VideoExportSpec {
        output_path: out_mp4.to_string_lossy().to_string(),
        width,
        height,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let outcome = reopened_app
        .export_video_with_encoding(&rpid, &export_spec, &fast_export_encoding())
        .expect("re-export reopened project");
    assert!(outcome.executed_ffmpeg);

    let is_red = |(r, g, b): (u64, u64, u64)| r > 170 && g < 80 && b < 80;
    let is_green = |(r, g, b): (u64, u64, u64)| g > 165 && r < 90 && b < 110;
    let is_blue = |(r, g, b): (u64, u64, u64)| b > 170 && r < 90 && g < 130;

    for (frame_idx, expected_kind) in [
        (23_u64, "red"),
        (24_u64, "green"),
        (47_u64, "green"),
        (48_u64, "blue"),
    ] {
        let still = reopened_app
            .render_timeline_frame_at_index(&rpid, frame_idx, None)
            .expect("render still");
        let still_rgb = center_avg_rgb(&decode_png_rgba(&still.bytes));
        let mp4_rgb = center_avg_rgb(&extract_mp4_frame_rgba(&out_mp4, frame_idx));

        let check = |rgb: (u64, u64, u64)| match expected_kind {
            "red" => is_red(rgb),
            "green" => is_green(rgb),
            "blue" => is_blue(rgb),
            _ => unreachable!(),
        };
        assert!(
            check(still_rgb),
            "frame {frame_idx} still expected {expected_kind}, got rgb={still_rgb:?}"
        );
        assert!(
            check(mp4_rgb),
            "frame {frame_idx} exported MP4 expected {expected_kind}, got rgb={mp4_rgb:?}"
        );
    }

    // 3. 従来の整数 fps `.sht` 後方互換（新フィールドなしのまま保存・再読込しても完全一致）
    let legacy_path = dir.path("legacy_integer_fps.sht");
    let legacy_app = ShitateyaApp::new();
    let legacy_snap = legacy_app
        .create_project(
            "Legacy 30fps".to_string(),
            CanvasSpec {
                width,
                height,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create legacy project");
    let lpid = legacy_snap.document.id;
    legacy_app
        .add_timeline_clip(
            &lpid,
            "v1",
            make_video_clip("legacy_v", "旧動画", &red_png, 250, 1_000, None, None),
            ClipPlacementMode::Exact,
            "gui",
        )
        .expect("add legacy clip");
    legacy_app
        .save_project_to_path(&lpid, legacy_path.to_str().unwrap())
        .expect("save legacy");
    let legacy_json = fs::read_to_string(&legacy_path).expect("read legacy json");
    assert!(
        !legacy_json.contains("fps_num")
            && !legacy_json.contains("fps_den")
            && !legacy_json.contains("drop_frame_timecode")
            && !legacy_json.contains("clip_source_fps"),
        "integer-fps .sht must remain 100% clean without fractional fields"
    );
    let legacy_reopener = ShitateyaApp::new();
    let legacy_reopened = legacy_reopener
        .open_project_from_path(legacy_path.to_str().unwrap(), "gui")
        .expect("reopen legacy");
    let legacy_tl = legacy_reopener
        .get_timeline(&legacy_reopened.document.id)
        .expect("get legacy timeline");
    assert_eq!(legacy_tl.rational_fps(), RationalFps::FPS_30);
    let (_, lc) = legacy_tl.find_clip("legacy_v").expect("legacy clip");
    assert_eq!((lc.start_ms, lc.duration_ms), (250, 1_000));
}
