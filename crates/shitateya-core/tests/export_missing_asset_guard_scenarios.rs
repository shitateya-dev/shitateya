//! 利用者シナリオ: 欠損素材や無音動画を含む作品で、書き出しが黙って成功扱いにならず、
//! 原因ファイル付きで確実に失敗し、修復後は正しく書き出せる（Issue #86・#211）

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::{CoreError, ShitateyaApp};
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{CanvasSpec, LayerKind};
use shitateya_core::features::render::domain::{ImageExportFormat, RenderError};
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, ExportQuality,
    TimelineClip, TimelineError, VideoEncodingSettings, VideoExportSpec,
};

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_export_guard_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("scratch dir");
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

fn ffmpeg_and_ffprobe_available() -> bool {
    let ffmpeg_ok = Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    let ffprobe_ok = Command::new("ffprobe")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    ffmpeg_ok && ffprobe_ok
}

fn run_ffmpeg(args: &[&str]) {
    let out = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("png parent dir");
    }
    RgbaImage::from_pixel(width, height, Rgba(rgba))
        .save_with_format(path, ImageFormat::Png)
        .expect("save png");
}

fn generate_silent_video_no_audio_stream(path: &Path, duration_sec: f64) {
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("color=c=0x2266aa:s=160x90:r=24:d={duration_sec:.3}"),
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        path.to_str().expect("utf8"),
    ]);
}

fn generate_sine_wav(path: &Path, freq_hz: u32, duration_sec: f64, amplitude: f64) {
    let expr = format!("{amplitude:.4}*sin(2*PI*{freq_hz}*t)|{amplitude:.4}*sin(2*PI*{freq_hz}*t)");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("aevalsrc=exprs={expr}:s=48000:d={duration_sec:.3}"),
        "-c:a",
        "pcm_s16le",
        path.to_str().expect("utf8"),
    ]);
}

fn has_audio_stream(media: &Path) -> bool {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "csv=p=0",
            media.to_str().expect("utf8"),
        ])
        .output()
        .expect("ffprobe runs");
    out.status.success() && !String::from_utf8_lossy(&out.stdout).trim().is_empty()
}

fn measure_mean_volume_db(media: &Path, start_sec: f64, end_sec: f64) -> f64 {
    let filter =
        format!("atrim=start={start_sec:.3}:end={end_sec:.3},asetpts=PTS-STARTPTS,volumedetect");
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(media)
        .args(["-vn", "-af", &filter, "-f", "null", "-"])
        .output()
        .expect("ffmpeg volumedetect");
    assert!(
        out.status.success(),
        "volumedetect failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stderr)
        .lines()
        .find_map(|line| {
            line.split("mean_volume:")
                .nth(1)
                .and_then(|rest| rest.trim().trim_end_matches(" dB").parse::<f64>().ok())
        })
        .unwrap_or(-120.0)
}

fn make_clip(id: &str, name: &str, source: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source.to_string_lossy().to_string(),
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

fn draft_encoding() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        ..VideoEncodingSettings::default()
    }
}

fn export_spec(output: &Path) -> VideoExportSpec {
    VideoExportSpec {
        output_path: output.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

#[test]
fn scenario_video_export_rejects_partial_and_all_missing_assets_and_succeeds_after_restore() {
    let ws = ScratchDir::new("video_missing_assets");
    let app = ShitateyaApp::with_in_memory_presets();

    let project_id = app
        .create_project(
            "欠損素材動画テスト".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project created")
        .document
        .id;

    let missing_scene = ws.path("missing_opening.png");
    let present_scene = ws.path("present_scene.png");
    write_solid_png(&present_scene, 160, 90, [20, 180, 90, 255]);

    // 1. すべての素材が見つからない状態 -> 絶対に成功扱いせず、日本語エラー・出力ファイル未作成
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip(
            "clip_missing_1",
            "オープニング写真",
            &missing_scene,
            0,
            1_000,
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add missing clip");

    let all_missing_out = ws.path("all_missing.mp4");
    let all_missing_err = app
        .export_video_with_encoding(
            &project_id,
            &export_spec(&all_missing_out),
            &draft_encoding(),
        )
        .expect_err("すべての素材が見つからないときは書き出しが失敗すること");
    assert!(
        matches!(
            all_missing_err,
            CoreError::Timeline(TimelineError::Export(_))
        ),
        "unexpected error variant: {all_missing_err:?}"
    );
    let all_missing_msg = all_missing_err.to_string();
    assert!(
        all_missing_msg.contains("見つからない素材")
            && all_missing_msg.contains("オープニング写真")
            && all_missing_msg.contains(&missing_scene.to_string_lossy().to_string())
            && all_missing_msg.contains("作成されていません"),
        "すべての素材欠損時に素材名・場所・未作成を日本語で伝えること: {all_missing_msg}"
    );
    assert!(
        !all_missing_out.exists(),
        "失敗時に動画ファイルが作成されていてはならない"
    );

    // 2. 一部の素材だけが見つからない状態 -> 見つからない素材の名前と場所を日本語で示して失敗
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_present", "本編写真", &present_scene, 1_000, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add present clip");

    let partial_missing_out = ws.path("partial_missing.mp4");
    let partial_err = app
        .export_video_with_encoding(
            &project_id,
            &export_spec(&partial_missing_out),
            &draft_encoding(),
        )
        .expect_err("一部の素材が見つからないときは書き出しが失敗すること");
    let partial_msg = partial_err.to_string();
    assert!(
        partial_msg.contains("見つからない素材")
            && partial_msg.contains("オープニング写真")
            && partial_msg.contains(&missing_scene.to_string_lossy().to_string()),
        "一部欠損時も日本語で素材名と場所を伝えること: {partial_msg}"
    );
    assert!(
        !partial_msg.contains("本編写真"),
        "存在する素材を欠損として誤報告しないこと: {partial_msg}"
    );
    assert!(
        !partial_missing_out.exists(),
        "一部欠損で失敗したとき動画ファイルが作成されていてはならない"
    );

    // 3. 欠損クリップが非表示トラック（v2, visible=false）にのみある場合は書き出しを妨げない
    //    まず v1 の欠損クリップを復元し、v2 に欠損クリップを置いて非表示にする
    write_solid_png(&missing_scene, 160, 90, [220, 60, 40, 255]);
    let hidden_missing = ws.path("hidden_track_missing.png");
    app.add_timeline_clip(
        &project_id,
        "v2",
        make_clip(
            "clip_hidden_missing",
            "非表示の仮素材",
            &hidden_missing,
            0,
            1_000,
        ),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip on v2");
    app.timeline_flows()
        .set_track_state(
            &project_id,
            "v2",
            TrackStatePatch {
                muted: None,
                solo: None,
                visible: Some(false),
                volume_db: None,
            },
        )
        .expect("hide v2");

    if !ffmpeg_and_ffprobe_available() {
        eprintln!("SKIPPED real MP4 verification: ffmpeg/ffprobe unavailable");
        return;
    }

    // 4. 素材を復元した後は、有効な 0 バイトでない MP4 が確実に書き出される
    let recovered_out = ws.path("recovered.mp4");
    let outcome = app
        .export_video_with_encoding(&project_id, &export_spec(&recovered_out), &draft_encoding())
        .expect("素材復元後は書き出しが成功すること");
    assert!(outcome.executed_ffmpeg, "実 FFmpeg 書き出しが行われること");
    let bytes = fs::read(&recovered_out).expect("MP4 file exists");
    assert!(bytes.len() > 512, "書き出した MP4 が空でないこと");
    assert_eq!(&bytes[4..8], b"ftyp", "有効な MP4 コンテナであること");
}

#[test]
fn scenario_video_export_handles_audio_less_video_clip_alone_and_with_other_audio() {
    if !ffmpeg_and_ffprobe_available() {
        eprintln!("SKIPPED: ffmpeg/ffprobe unavailable");
        return;
    }

    let ws = ScratchDir::new("audio_less_video");
    let silent_mp4 = ws.path("screen_capture_no_audio.mp4");
    let bgm_wav = ws.path("after_voice_440hz.wav");
    generate_silent_video_no_audio_stream(&silent_mp4, 2.0);
    generate_sine_wav(&bgm_wav, 440, 1.0, 0.45);
    assert!(
        !has_audio_stream(&silent_mp4),
        "fixture must contain no audio stream"
    );

    let app = ShitateyaApp::with_in_memory_presets();
    let project_id = app
        .create_project(
            "無音動画テスト".to_string(),
            CanvasSpec {
                width: 160,
                height: 90,
                fps: 24,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project created")
        .document
        .id;

    // 1. 音のない動画素材だけで書き出しても成功する
    app.add_timeline_clip(
        &project_id,
        "v1",
        make_clip("clip_silent", "画面録画（無音）", &silent_mp4, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add silent video");

    let silent_only_out = ws.path("silent_only.mp4");
    let silent_outcome = app
        .export_video_with_encoding(
            &project_id,
            &export_spec(&silent_only_out),
            &draft_encoding(),
        )
        .expect("音のない動画素材を含む作品が書き出せること");
    assert!(silent_outcome.executed_ffmpeg);
    let silent_bytes = fs::read(&silent_only_out).expect("silent MP4 exists");
    assert!(silent_bytes.len() > 512);
    assert_eq!(&silent_bytes[4..8], b"ftyp");

    // 2. 後半 [1.0s, 2.0s) にだけ別の音を置くと、前半は無音で後半はそのまま聞こえる
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        make_clip("clip_bgm_second_half", "後半BGM", &bgm_wav, 1_000, 1_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add second-half audio");

    let mixed_out = ws.path("silent_plus_audio.mp4");
    let mixed_outcome = app
        .export_video_with_encoding(&project_id, &export_spec(&mixed_out), &draft_encoding())
        .expect("無音動画＋他音声の作品が書き出せること");
    assert!(mixed_outcome.executed_ffmpeg);
    assert!(has_audio_stream(&mixed_out));

    let first_half_db = measure_mean_volume_db(&mixed_out, 0.1, 0.85);
    let second_half_db = measure_mean_volume_db(&mixed_out, 1.15, 1.85);
    assert!(
        first_half_db < -65.0,
        "無音動画だけの前半は無音であること: {first_half_db:.1} dB"
    );
    assert!(
        second_half_db > -25.0,
        "ほかの音がある後半はそのまま聞こえること: {second_half_db:.1} dB"
    );
}

#[test]
fn scenario_photo_export_rejects_missing_visible_image_layer_without_purple_placeholder() {
    let ws = ScratchDir::new("photo_missing_layer");
    let app = ShitateyaApp::with_in_memory_presets();

    let project_id = app
        .create_project(
            "写真欠損レイヤーテスト".to_string(),
            CanvasSpec {
                width: 96,
                height: 64,
                fps: 30,
                background_hex: "#101010".to_string(),
            },
            "gui",
        )
        .expect("project created")
        .document
        .id;

    let base_photo = ws.path("base_green.png");
    let missing_photo = ws.path("deleted_subject.png");
    write_solid_png(&base_photo, 96, 64, [20, 170, 80, 255]);

    app.add_layer(
        &project_id,
        "背景写真".to_string(),
        LayerKind::Image,
        Some(base_photo.to_string_lossy().into_owned()),
        "gui",
    )
    .expect("add base layer");
    let with_missing = app
        .add_layer(
            &project_id,
            "差し替え忘れの人物".to_string(),
            LayerKind::Image,
            Some(missing_photo.to_string_lossy().into_owned()),
            "gui",
        )
        .expect("add missing image layer");
    let missing_layer_id = with_missing.document.layers[1].id.clone();

    // プレビューは編集継続のため壊れない（既存プレビュー挙動を維持）
    let preview = app
        .render_project_preview(&project_id)
        .expect("preview continues rendering with placeholder");
    assert!(preview.bytes.starts_with(b"\x89PNG"));

    // 1. 表示中の欠損画像レイヤーがある状態 -> PNG / JPEG / WebP / PSD すべてエラー・出力なし
    for (name, format) in [
        ("out.png", ImageExportFormat::Png),
        ("out.jpg", ImageExportFormat::Jpeg),
        ("out.webp", ImageExportFormat::Webp),
    ] {
        let out_path = ws.path(name);
        let err = app
            .export_project_image(&project_id, &out_path.to_string_lossy(), format)
            .expect_err("欠損画像レイヤーが表示中なら静止画書き出しは失敗すること");
        assert!(
            matches!(err, CoreError::Render(RenderError::Backend(_))),
            "unexpected error variant: {err:?}"
        );
        let msg = err.to_string();
        assert!(
            msg.contains("見つからない画像ファイル")
                && msg.contains("差し替え忘れの人物")
                && msg.contains(&missing_photo.to_string_lossy().to_string()),
            "{name}: レイヤー名とファイルパスを日本語で伝えること: {msg}"
        );
        assert!(
            !out_path.exists(),
            "{name}: 失敗時に仮の四角が写り込んだ画像が出力されていてはならない"
        );
    }

    let psd_path = ws.path("out.psd");
    let psd_err = app
        .export_project_psd(&project_id, &psd_path.to_string_lossy())
        .expect_err("欠損画像レイヤーが表示中なら PSD 書き出しも失敗すること");
    let psd_msg = psd_err.to_string();
    assert!(
        psd_msg.contains("見つからない画像ファイル")
            && psd_msg.contains("差し替え忘れの人物")
            && psd_msg.contains(&missing_photo.to_string_lossy().to_string()),
        "PSD: レイヤー名とファイルパスを日本語で伝えること: {psd_msg}"
    );
    assert!(
        !psd_path.exists(),
        "PSD 書き出し失敗時にファイルが作られていてはならない"
    );

    // 2. 欠損レイヤーを非表示（visible: false）にすれば、残りの表示レイヤーだけで正しく書き出せる
    app.update_layer(
        &project_id,
        &missing_layer_id,
        LayerPatch {
            name: None,
            visible: Some(false),
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("hide missing layer");

    let hidden_ok_png = ws.path("hidden_ok.png");
    let hidden_exported = app
        .export_project_image(
            &project_id,
            &hidden_ok_png.to_string_lossy(),
            ImageExportFormat::Png,
        )
        .expect("非表示の欠損レイヤーは書き出しを妨げないこと");
    assert!(hidden_exported.byte_size > 0);
    let hidden_img = image::open(&hidden_ok_png).expect("decode png").to_rgba8();
    assert_eq!(
        hidden_img.get_pixel(48, 32).0,
        [20, 170, 80, 255],
        "背景写真の実ピクセルが正しく書き出されること"
    );

    // 3. レイヤーを再表示して画像ファイルを復元すれば、本来の写真で書き出せる
    app.update_layer(
        &project_id,
        &missing_layer_id,
        LayerPatch {
            name: None,
            visible: Some(true),
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        "gui",
    )
    .expect("show layer again");
    write_solid_png(&missing_photo, 96, 64, [235, 190, 40, 255]);

    let restored_png = ws.path("restored.png");
    app.export_project_image(
        &project_id,
        &restored_png.to_string_lossy(),
        ImageExportFormat::Png,
    )
    .expect("画像ファイルを復元すれば書き出しが成功すること");
    let restored_img = image::open(&restored_png).expect("decode png").to_rgba8();
    assert_eq!(
        restored_img.get_pixel(48, 32).0,
        [235, 190, 40, 255],
        "復元した本来の写真のピクセルが書き出されること"
    );

    let restored_psd = ws.path("restored.psd");
    app.export_project_psd(&project_id, &restored_psd.to_string_lossy())
        .expect("画像ファイルを復元すれば PSD 書き出しも成功すること");
    assert!(restored_psd.is_file());
}
